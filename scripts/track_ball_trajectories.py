#!/usr/bin/env python3
"""
track_ball_trajectories.py - universal, match-agnostic table-tennis ball trajectory extractor.

100% pure-classical computer vision (frame differencing + connected components +
physics-constrained dynamic programming + bidirectional shot chaining).
ZERO deep learning. Single self-contained file (only numpy + OpenCV).

Pipeline
--------
1. Read width / height / fps / duration from --video with OpenCV.
2. Build a clean median background from ~21 evenly spaced frames and detect the
   foreground main table (surface bounding box + net x) with HSV colour
   segmentation + contour scoring (+ gradient refinement of the outer table
   edges, the apron bottom and the net).  Optional manual overrides:
   --table-roi and --net-x.  Falls back to a normalized reference geometry if
   detection fails.
3. Every pixel / velocity / gravity / frame-count threshold of the tracker is
   derived from the table geometry and scaled from the 720p @ 29.97 fps
   reference (scale_px = height / 720, scale_dt = 29.97 / fps), so 720p, 1080p,
   30 fps and 60 fps videos are handled by the same code.
4. For every rally in --analysis (t_serve, server_side, ...) the ball is tracked
   from t_serve - pre_sec to min(t_serve + post_sec, next_t_serve - 0.5 s).
5. Writes the normalized trajectory JSON consumed by the GitHub Pages
   trajectory overlay (trajectory.js).

Input (--analysis) - JSON object (or a bare list of rallies):
    {
      "match_code": "optional, defaults to the video file stem",
      "duration_sec": optional,
      "rallies": [
        {"rally_id": 1, "t_serve": 31.23, "server_side": "L", "game_num": 1},
        ...
      ]
    }
  Accepted alternative key names:
    serve time : t_serve | t_serve_sec | serve_sec | serve_time | t_start | start_sec
    rally id   : rally_id | id | rally | index   (default: 1-based position)
    server side: server_side | serve_side | side  ("L"/"R", "left"/"right", "A"/"B")
                 (missing -> both directions are tried and the better chain kept)
    game       : game_num | game | set | g       (default 1)

Output (--output):
    {"match_code", "version", "video_width", "video_height", "fps",
     "table_geometry", "summary",
     "rallies": [{"id", "g", "t0", "t1", "shots", "direct_pct",
                  "pts": [[t, x, y, dir, observed], ...],
                  "bounces": [[t, x, y, dir], ...],
                  "hits": [[t, x, y], ...]}, ...]}
    x, y are normalized to 0..1 of the video width / height; dir = +1 (left->right)
    or -1 (right->left); observed = 1 if directly detected, 0 if interpolated.

CLI example:
    python track_ball_trajectories.py --video match.mp4 --analysis analysis.json \
        --output match-trajectories.json --save-table-debug table_debug.jpg

Python API:
    geom = detect_table_geometry(video_path)
    res  = track_rally(video_path, t_serve, server_side, ctx)
    out  = track_match(video_path, analysis_path_or_dict, output_path)
"""
import os

os.environ.setdefault("OMP_NUM_THREADS", "1")

import sys
import json
import math
import time
import argparse
import traceback
from multiprocessing import Pool

import cv2
import numpy as np

cv2.setNumThreads(1)

VERSION = "classical_universal_v1"
REF_H = 720.0
REF_W = 1280.0
REF_FPS = 29.97
GUARD_SEC = 0.5

# Reference table working-box of the original 1280x720 tracker (used ONLY to
# express the fallback geometry in normalized coordinates and for reporting).
_REF_BOX = (488.0, 408.0, 966.0, 488.0)
_REF_NET = 717.0


# --------------------------------------------------------------------------------------
# Video probing / background
# --------------------------------------------------------------------------------------
def probe_video(video_path):
    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        raise FileNotFoundError(f"cannot open video: {video_path}")
    w = int(round(cap.get(cv2.CAP_PROP_FRAME_WIDTH)))
    h = int(round(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)))
    fps = float(cap.get(cv2.CAP_PROP_FPS))
    n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    cap.release()
    if w <= 0 or h <= 0:
        raise RuntimeError(f"invalid video size {w}x{h}: {video_path}")
    if not (fps and math.isfinite(fps) and fps > 1.0):
        fps = REF_FPS
    dur = n / fps if n > 0 else 0.0
    return {"width": w, "height": h, "fps": fps, "frame_count": n, "duration_sec": dur}


def sample_median_background(video_path, n_samples=21):
    """Median of ~n_samples evenly spaced frames (removes moving players/ball)."""
    cap = cv2.VideoCapture(video_path)
    n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    frames = []
    if n > 0:
        idx = np.linspace(0.02 * n, 0.98 * n, n_samples).astype(int)
        for i in idx:
            cap.set(cv2.CAP_PROP_POS_FRAMES, int(i))
            ok, f = cap.read()
            if ok and f is not None:
                frames.append(f)
    else:  # unknown length: walk through sequentially, subsample later
        k = 0
        buf = []
        while True:
            ok, f = cap.read()
            if not ok:
                break
            if k % 30 == 0:
                buf.append(f)
            k += 1
        if buf:
            sel = np.linspace(0, len(buf) - 1, min(n_samples, len(buf))).astype(int)
            frames = [buf[i] for i in sel]
    cap.release()
    if not frames:
        raise RuntimeError(f"could not read frames from {video_path}")
    bg = np.median(np.stack(frames, axis=0), axis=0).astype(np.uint8)
    return bg, len(frames)


# --------------------------------------------------------------------------------------
# Table geometry detection (pure classical)
# --------------------------------------------------------------------------------------
def _odd(v, lo=3):
    v = max(lo, int(round(v)))
    return v if v % 2 == 1 else v + 1


def _table_colour_candidates(bg):
    """Connected components of plausible table-surface colours (blue / green / dark slate)."""
    Hf, Wf = bg.shape[:2]
    sp = Hf / REF_H
    hsv = cv2.cvtColor(bg, cv2.COLOR_BGR2HSV)
    Hh, S, V = [hsv[..., i].astype(int) for i in range(3)]
    k_open = np.ones((_odd(3 * sp), _odd(3 * sp)), np.uint8)
    k_close = np.ones((_odd(5 * sp), _odd(9 * sp)), np.uint8)
    masks = {
        "blue": (Hh >= 85) & (Hh <= 180) & (S >= 4) & (V >= 35),
        "green": (Hh >= 35) & (Hh < 85) & (S >= 35) & (V >= 30),
        "slate": (S < 45) & (V >= 35) & (V <= 125),
    }
    out = []
    for name, m in masks.items():
        mm = cv2.morphologyEx(m.astype(np.uint8) * 255, cv2.MORPH_OPEN, k_open)
        mm = cv2.morphologyEx(mm, cv2.MORPH_CLOSE, k_close)
        n, lab, st, _ = cv2.connectedComponentsWithStats(mm)
        for i in range(1, n):
            x, y, w, h, a = [int(v) for v in st[i]]
            if a < 0.004 * Wf * Hf or a > 0.30 * Wf * Hf:
                continue
            comp = lab == i
            cov = comp[:, x:x + w].sum(1)
            rows = np.where(cov > 0.5 * cov.max())[0]
            if len(rows) < 3:
                continue
            s_top, s_bot = int(rows.min()), int(rows.max())
            xs = np.where(comp[s_top:s_bot + 1].any(0))[0]
            sx1, sx2 = int(xs.min()), int(xs.max())
            sw, sh = sx2 - sx1, s_bot - s_top
            if sw < 0.12 * Wf or sh < 3:
                continue
            aspect = sw / float(max(1, sh))
            if aspect < 2.5 or aspect > 16:
                continue
            cx = (sx1 + sx2) / 2.0 / Wf
            cy = (s_top + s_bot) / 2.0 / Hf
            if not (0.2 <= cx <= 0.8) or cy < 0.3:
                continue
            fill = float(comp[s_top:s_bot + 1, sx1:sx2 + 1].mean())
            # large, wide, low (foreground) and well filled components win
            score = a * (0.4 + cy) * min(aspect, 8.0) / 8.0 * fill
            out.append(dict(colour=name, comp=comp, sx1=sx1, sx2=sx2, s_top=s_top, s_bot=s_bot,
                            sw=sw, sh=sh, aspect=aspect, cx=cx, cy=cy, fill=fill,
                            score=float(score), area=a))
    return out


def _refine_table_edges(bg, c):
    """Refine outer left/right table edges, apron bottom and net from image gradients."""
    Hf, Wf = bg.shape[:2]
    g = cv2.cvtColor(bg, cv2.COLOR_BGR2GRAY).astype(np.float32)
    sx1, sx2, st, sb, sw, sh = c["sx1"], c["sx2"], c["s_top"], c["s_bot"], c["sw"], c["sh"]
    comp = c["comp"]
    gx = np.abs(cv2.Sobel(g, cv2.CV_32F, 1, 0, ksize=3))
    gy = np.abs(cv2.Sobel(g, cv2.CV_32F, 0, 1, ksize=3))

    # outer side edges: strongest vertical edge in the apron band just below the surface
    l0, l1 = sb, min(Hf - 1, sb + int(round(0.35 * sh)))
    prof = gx[l0:l1 + 1].mean(0)
    win = max(4, int(0.08 * sw))
    lo, hi = max(0, sx1 - win), min(Wf - 1, sx1 + win // 2)
    left = lo + int(np.argmax(prof[lo:hi + 1])) if hi > lo else sx1
    if prof[left] < 40.0:
        left = sx1
    lo, hi = max(0, sx2 - win // 2), min(Wf - 1, sx2 + win)
    right = lo + int(np.argmax(prof[lo:hi + 1])) if hi > lo else sx2
    if prof[right] < 40.0:
        right = sx2
    if right - left < 0.5 * sw:
        left, right = sx1, sx2

    # apron bottom: per column, lowest strong horizontal edge within the apron zone
    bottoms = []
    y0 = max(0, sb - int(0.2 * sh))
    y1 = min(Hf - 2, sb + int(0.8 * sh))
    for x in range(left + int(0.05 * sw), right - int(0.05 * sw), max(1, int(round(10 * Hf / REF_H)))):
        seg = gy[y0:y1 + 1, x]
        if len(seg) < 3 or seg.max() <= 0:
            continue
        pk = [y0 + k for k in range(1, len(seg) - 1)
              if seg[k] >= seg[k - 1] and seg[k] >= seg[k + 1] and seg[k] > 0.3 * seg.max()]
        pk = [y for y in pk if y <= sb + 0.45 * sh]
        if pk:
            bottoms.append(pk[-1])
    apron_bot = float(np.median(bottoms)) if len(bottoms) >= 5 else float(sb + 0.3 * sh)

    # net: narrow vertical structure of the component rising above the surface back edge
    cb1 = int(sx1 + 0.30 * sw)
    cb2 = int(sx1 + 0.70 * sw)
    # Walk upward from the back edge; rows right at the back edge may still be wide
    # (surface), so allow a short run of non-narrow rows before giving up.
    net_top = st
    yy = st - 1
    min_w = max(1.0, 0.01 * sw)
    gap = 0
    max_gap = max(2, int(round(0.12 * sh)))
    limit = max(0, st - int(round(1.5 * sh)))
    while yy >= limit:
        xs = np.where(comp[yy, cb1:cb2])[0]
        narrow = len(xs) >= min_w and (xs.max() - xs.min()) < 0.15 * sw
        if narrow:
            net_top = yy
            gap = 0
        else:
            gap += 1
            if gap > max_gap:
                break
        yy -= 1
    # net x: centre of the net column in the rows above the back edge
    net_x = None
    net_src = "table_midpoint"
    if st - net_top >= max(3, int(0.15 * sh)):
        narrow_rows = []
        for y in range(int(net_top), st):
            xr = np.where(comp[y, cb1:cb2])[0]
            if len(xr) >= min_w and (xr.max() - xr.min()) < 0.15 * sw:
                narrow_rows.append(y)
        if narrow_rows:
            xs = np.where(comp[narrow_rows][:, cb1:cb2].any(0))[0]
            if len(xs):
                net_x = cb1 + 0.5 * (xs.min() + xs.max())
                net_src = "net_column"
    if net_x is None:
        net_x = 0.5 * (left + right)
    # The colour blob above the back edge usually covers only part of the (thin,
    # semi-transparent) net, so its centre is biased. The net stands on the table
    # centre line, so use the midpoint of the outer table edges; keep the blob
    # centre only as a diagnostic.
    net_col = float(net_x) if net_src == "net_column" else None
    net_x = 0.5 * (left + right)
    net_src = "table_midpoint"
    return dict(left=float(left), right=float(right), apron_bot=float(apron_bot),
                net_top=float(net_top), net_x=float(net_x), net_src=net_src, net_column_x=net_col)


def _working_box_from_edges(e, sw, sh):
    """Convert detected outer table edges to the tracker's table working box.
    Margins are expressed relative to the detected table size (calibrated on the
    720p reference: pad ~1.6% of width sideways, ~15% of surface height below the
    apron, top = net top + ~13% of surface height)."""
    pad_x = 0.016 * sw
    x1 = e["left"] - pad_x
    x2 = e["right"] + pad_x
    y_bot = e["apron_bot"] + 0.15 * sh
    y_top = e["net_top"] + 0.13 * sh
    if y_top > y_bot - 0.5 * sh:
        y_top = y_bot - 1.7 * sh
    return float(x1), float(y_top), float(x2), float(y_bot)


def _parse_roi(roi, W, H):
    vals = [float(v) for v in (roi.split(",") if isinstance(roi, str) else roi)]
    if len(vals) != 4:
        raise ValueError("--table-roi must be x1,y1,x2,y2")
    if max(vals) <= 1.0:  # normalized
        vals = [vals[0] * W, vals[1] * H, vals[2] * W, vals[3] * H]
    x1, y1, x2, y2 = vals
    if x2 < x1:
        x1, x2 = x2, x1
    if y2 < y1:
        y1, y2 = y2, y1
    return x1, y1, x2, y2


def _parse_x(v, W):
    v = float(v)
    return v * W if 0.0 <= v <= 1.0 else v


def fallback_table_geometry(W, H):
    x1, y1, x2, y2 = _REF_BOX
    return {
        "table_x1": x1 / REF_W * W, "table_y_top": y1 / REF_H * H,
        "table_x2": x2 / REF_W * W, "table_y_bot": y2 / REF_H * H,
        "net_x": _REF_NET / REF_W * W,
    }


def detect_table_geometry(video_path, table_roi=None, net_x=None, debug_path=None,
                          n_samples=21, background=None, verbose=True):
    """Detect the foreground main table with pure-classical CV.

    Returns dict with pixel keys table_x1, table_y_top, table_x2, table_y_bot, net_x,
    plus method/details. table_roi / net_x are optional manual overrides
    (normalized 0..1 or pixels)."""
    info = probe_video(video_path)
    W, H = info["width"], info["height"]
    geom = {"video_width": W, "video_height": H}
    bg = background
    details = {}
    if table_roi is not None:
        x1, y1, x2, y2 = _parse_roi(table_roi, W, H)
        geom.update(table_x1=x1, table_y_top=y1, table_x2=x2, table_y_bot=y2,
                    net_x=0.5 * (x1 + x2))
        geom["method"] = "manual_roi"
        detected = None
    else:
        detected = None
        try:
            if bg is None:
                bg, nbg = sample_median_background(video_path, n_samples)
                details["background_frames"] = nbg
            cands = _table_colour_candidates(bg)
            if cands:
                best = max(cands, key=lambda c: c["score"])
                e = _refine_table_edges(bg, best)
                x1, y1, x2, y2 = _working_box_from_edges(e, best["sw"], best["sh"])
                geom.update(table_x1=x1, table_y_top=y1, table_x2=x2, table_y_bot=y2, net_x=e["net_x"])
                geom["method"] = "auto_" + best["colour"]
                details.update(
                    colour=best["colour"],
                    surface_bbox=[best["sx1"], best["s_top"], best["sx2"], best["s_bot"]],
                    outer_left=round(e["left"], 1), outer_right=round(e["right"], 1),
                    apron_bottom=round(e["apron_bot"], 1), net_top=round(e["net_top"], 1),
                    net_source=e["net_src"],
                    net_column_x=(round(e["net_column_x"], 1) if e.get("net_column_x") is not None else None),
                    score=round(best["score"], 1),
                    n_candidates=len(cands))
                detected = best
        except Exception as ex:  # detection must never crash the tracking
            details["error"] = f"{type(ex).__name__}: {ex}"
        ok = (detected is not None and geom["table_x2"] - geom["table_x1"] > 0.1 * W
              and geom["table_y_bot"] > geom["table_y_top"])
        if not ok:
            geom.update(fallback_table_geometry(W, H))
            geom["method"] = "fallback_normalized"
    if net_x is not None:
        geom["net_x"] = _parse_x(net_x, W)
        details["net_source"] = "manual"
    # clamp to frame
    geom["table_x1"] = float(np.clip(geom["table_x1"], 0, W - 1))
    geom["table_x2"] = float(np.clip(geom["table_x2"], 0, W - 1))
    geom["table_y_top"] = float(np.clip(geom["table_y_top"], 0, H - 1))
    geom["table_y_bot"] = float(np.clip(geom["table_y_bot"], 0, H - 1))
    geom["net_x"] = float(np.clip(geom["net_x"], geom["table_x1"], geom["table_x2"]))
    geom["details"] = details
    geom["normalized"] = {
        "table_x1": round(geom["table_x1"] / W, 4), "table_y_top": round(geom["table_y_top"] / H, 4),
        "table_x2": round(geom["table_x2"] / W, 4), "table_y_bot": round(geom["table_y_bot"] / H, 4),
        "net_x": round(geom["net_x"] / W, 4),
    }
    if verbose:
        print(f"[table] method={geom['method']} x1={geom['table_x1']:.1f} x2={geom['table_x2']:.1f} "
              f"y_top={geom['table_y_top']:.1f} y_bot={geom['table_y_bot']:.1f} net_x={geom['net_x']:.1f} "
              f"{details}")
    if debug_path:
        if bg is None:
            bg, _ = sample_median_background(video_path, n_samples)
        save_table_debug(bg, geom, debug_path)
    geom["_background"] = bg
    return geom


def save_table_debug(bg, geom, path):
    vis = bg.copy()
    H, W = vis.shape[:2]
    sp = H / REF_H
    th = max(1, int(round(2 * sp)))
    d = geom.get("details", {})
    if "surface_bbox" in d:
        sx1, st, sx2, sb = d["surface_bbox"]
        cv2.rectangle(vis, (int(sx1), int(st)), (int(sx2), int(sb)), (255, 255, 0), th)
        cv2.putText(vis, "colour surface", (int(sx1), int(st) - 6), cv2.FONT_HERSHEY_SIMPLEX,
                    0.5 * sp, (255, 255, 0), th, cv2.LINE_AA)
    x1, y1 = int(round(geom["table_x1"])), int(round(geom["table_y_top"]))
    x2, y2 = int(round(geom["table_x2"])), int(round(geom["table_y_bot"]))
    cv2.rectangle(vis, (x1, y1), (x2, y2), (0, 255, 0), th)
    nx = int(round(geom["net_x"]))
    cv2.line(vis, (nx, max(0, y1 - int(30 * sp))), (nx, min(H - 1, y2 + int(10 * sp))), (0, 0, 255), th)
    label = (f"{geom['method']}  box=({geom['table_x1']:.0f},{geom['table_y_top']:.0f})-"
             f"({geom['table_x2']:.0f},{geom['table_y_bot']:.0f})  net_x={geom['net_x']:.0f}")
    cv2.putText(vis, label, (int(10 * sp), int(30 * sp)), cv2.FONT_HERSHEY_SIMPLEX, 0.7 * sp,
                (0, 255, 0), th, cv2.LINE_AA)
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    cv2.imwrite(path, vis)
    return path


# --------------------------------------------------------------------------------------
# Tracker context: all thresholds derived from geometry + resolution + fps
# --------------------------------------------------------------------------------------
class TrackerContext:
    def __init__(self, width, height, fps, geom):
        W, H = int(width), int(height)
        self.W, self.H, self.fps = W, H, float(fps)
        sp = H / REF_H                  # pixel scale
        sdt = REF_FPS / float(fps)      # time-per-frame scale (velocity per frame)
        if abs(sdt - 1.0) < 2e-3:       # 29.97 vs 30000/1001 -> treat as reference
            sdt = 1.0
        if abs(sp - 1.0) < 1e-9:
            sp = 1.0
        fs = 1.0 / sdt                  # frame-count scale
        self.scale_px, self.scale_dt, self.frame_scale = sp, sdt, fs
        px = lambda v: v * sp
        ri = lambda v: int(round(v))  # already in current-video pixels

        TX1, TY1 = float(geom["table_x1"]), float(geom["table_y_top"])
        TX2, TY2 = float(geom["table_x2"]), float(geom["table_y_bot"])
        self.TX1, self.TY1, self.TX2, self.TY2 = TX1, TY1, TX2, TY2
        self.NET_X = float(geom["net_x"])

        # search ROI around the table (margins calibrated on the 720p reference)
        self.ROI_X1 = max(0, ri(TX1 - px(338)))
        self.ROI_X2 = min(W, ri(TX2 + px(219)))
        self.ROI_Y1 = max(0, ri(TY1 - px(298)))
        self.ROI_Y2 = min(H, ri(TY2 + px(67)))
        if self.ROI_X2 - self.ROI_X1 < 16 or self.ROI_Y2 - self.ROI_Y1 < 16:
            self.ROI_X1, self.ROI_Y1, self.ROI_X2, self.ROI_Y2 = 0, 0, W, H

        # table-air zone & under-table exclusion
        self.AIR_X1, self.AIR_X2 = ri(TX1 - px(18)), ri(TX2 + px(14))
        self.AIR_Y1, self.AIR_Y2 = ri(TY1 - px(233)), ri(TY2)
        self.UNDER_Y = ri(TY2 + px(1))
        self.UNDER_X1, self.UNDER_X2 = ri(TX1 + px(2)), ri(TX2 - px(1))
        self.UNDER_Y_EXCL = TY2 + px(1)

        # candidate gate (ROI inset by 10/5 px)
        self.GX1, self.GX2 = self.ROI_X1 + px(10), self.ROI_X2 - px(10)
        self.GY1, self.GY2 = self.ROI_Y1 + px(5), self.ROI_Y2 - px(15)

        # blob geometry
        self.BLUR_K = _odd(31 * sp)
        self.AREA_MIN = max(2.0, 3 * sp * sp)
        self.AREA_MAX = 380 * sp * sp
        self.MAXD_MAX = 72 * sp
        self.MIND_MAX = 16 * sp
        self.DUP_D2 = 25.0 * sp * sp
        self.SIZE_LO, self.SIZE_HI = 5 * sp * sp, 180 * sp * sp

        # velocities (px / frame)
        vs = sp * sdt
        self.VX_MIN, self.VX_MAX = 5.0 * vs, 138.0 * vs
        self.VX_MIN_LONG = 10.0 * vs
        self.VY_MAX = 65.0 * vs
        self.TOL_V = 6.2 * vs
        self.TOL_VY_ADD = 3.0 * vs
        self.BOUNCE_VY_MAX = 28.0 * vs
        self.SERVE_VY = 0.2 * vs
        self.SERVE_VY_UP = 2.5 * vs
        self.BOUNCE_VY = 0.25 * vs
        self.G_PX = 1.75 * sp * sdt * sdt
        self.DRAG = 0.985 ** sdt
        self.ERR_COEF = 0.12 / vs
        self.EXT_COST = 2.5 * sp

        # frame counts
        self.DT_MAX = max(2, int(round(4 * fs)))
        self.DT_LIST = tuple(range(1, self.DT_MAX + 1))
        self.DT_LONG = 3 * fs
        self.CLAIM_DT = 12.0 * fs
        self.HIT_DT_MIN, self.HIT_DT_MAX = 7.0 * fs, 68.0 * fs
        self.HIT_GAP_MAX = 12 * fs
        self.HIT_EXT_MAX = 7.0 * fs
        self.SERVE_TRIM_BACK = 6 * fs
        self.SERVE_WIN_PRE, self.SERVE_WIN_POST = 15 * fs, 28 * fs
        self.BOUNCE_MERGE = 4 * fs

        # pixel distances
        self.NET_CROSS = px(20)
        self.NET_M10, self.NET_M15 = px(10), px(15)
        self.HIT_NET_MARGIN = px(35)
        self.SPAN_NOCROSS, self.SPAN_CROSS = px(140), px(170)
        self.SPAN_COEF = 0.012 / sp
        self.HIT_MAX_DIST = px(38)
        self.B_YMARGIN = px(6)
        self.HX1, self.HX2 = W - px(1190), W - px(50)
        self.HY1, self.HY2 = px(80), H - px(160)

    def gap_pen(self, dt):
        r = dt / self.frame_scale
        if r <= 1.5:
            return 0.0
        if r <= 2.5:
            return 0.42
        if r <= 3.5:
            return 0.95
        return 1.55

    def summary(self):
        return {"scale_px": round(self.scale_px, 4), "scale_dt": round(self.scale_dt, 4),
                "roi": [self.ROI_X1, self.ROI_Y1, self.ROI_X2, self.ROI_Y2],
                "g_px_per_frame2": round(self.G_PX, 4)}
def extract_clip(video_path, t_start, t_end, ctx=None):
    cap = cv2.VideoCapture(video_path)
    fps = cap.get(cv2.CAP_PROP_FPS)
    f_start = max(0, int(round(t_start * fps)))
    f_end = int(round(t_end * fps))
    cap.set(cv2.CAP_PROP_POS_FRAMES, f_start)
    frames = []
    times = []
    for fi in range(f_start, f_end + 1):
        ret, frame = cap.read()
        if not ret:
            break
        if ctx is not None:
            frame = frame[ctx.ROI_Y1:ctx.ROI_Y2, ctx.ROI_X1:ctx.ROI_X2].copy()
        frames.append(frame)
        times.append(fi / fps)
    cap.release()
    return frames, np.array(times, dtype=np.float64), fps, f_start


def detect_ball_candidates(ctx, frames):
    """Fast pure-classical multi-signal candidate detector (ROI-only, lazy BGR->V/S)."""
    n = len(frames)
    roi_bgrs = list(frames) if frames[0].shape[:2] == (ctx.ROI_Y2 - ctx.ROI_Y1, ctx.ROI_X2 - ctx.ROI_X1)         else [f[ctx.ROI_Y1:ctx.ROI_Y2, ctx.ROI_X1:ctx.ROI_X2] for f in frames]
    roi_grays = [cv2.cvtColor(b, cv2.COLOR_BGR2GRAY) for b in roi_bgrs]
    step = max(1, n // 27)
    roi_bg = np.median(np.stack(roi_grays[::step], axis=0), axis=0).astype(np.uint8)

    rh, rw = ctx.ROI_Y2 - ctx.ROI_Y1, ctx.ROI_X2 - ctx.ROI_X1
    R_X1, R_Y1 = ctx.ROI_X1, ctx.ROI_Y1
    table_air_mask = np.zeros((rh, rw), dtype=bool)
    table_air_mask[max(0, ctx.AIR_Y1 - R_Y1):min(rh, ctx.AIR_Y2 - R_Y1),
                   max(0, ctx.AIR_X1 - R_X1):min(rw, ctx.AIR_X2 - R_X1)] = True

    # Under-table exclusion mask (ball cannot fly through/under the solid tabletop!)
    under_table_mask = np.zeros((rh, rw), dtype=bool)
    under_table_mask[max(0, ctx.UNDER_Y - R_Y1):rh,
                     max(0, ctx.UNDER_X1 - R_X1):min(rw, ctx.UNDER_X2 - R_X1)] = True

    all_cands = [[] for _ in range(n)]

    for t in range(n):
        roi_g = roi_grays[t]
        roi_bgr = roi_bgrs[t]
        bg_pos = cv2.subtract(roi_g, roi_bg)

        if 0 < t < n - 1:
            g_prev = roi_grays[t - 1]
            g_next = roi_grays[t + 1]
            d3 = np.minimum(cv2.absdiff(roi_g, g_prev), cv2.absdiff(roi_g, g_next))
            d3_pos = np.minimum(cv2.subtract(roi_g, g_prev), cv2.subtract(roi_g, g_next))
        else:
            d3 = cv2.absdiff(roi_g, roi_bg)
            d3_pos = bg_pos

        d3_blur = cv2.boxFilter(d3.astype(np.float32), -1, (ctx.BLUR_K, ctx.BLUR_K))

        cands_t = []
        seen_pts = []

        valid_area = ~under_table_mask
        masks = [
            ((d3_pos >= 12) & valid_area),
            ((d3 >= 15) & (roi_g >= 105) & valid_area),
            ((d3 >= 9) & table_air_mask & (roi_g >= 120)),
            ((bg_pos >= 22) & (d3 >= 6) & valid_area),
        ]

        for mask_bool in masks:
            mask = mask_bool.astype(np.uint8) * 255
            num_labels, labels, stats, centroids = cv2.connectedComponentsWithStats(mask, connectivity=8)
            for lbl in range(1, num_labels):
                area = int(stats[lbl, cv2.CC_STAT_AREA])
                if area < ctx.AREA_MIN or area > ctx.AREA_MAX:
                    continue
                bw = int(stats[lbl, cv2.CC_STAT_WIDTH])
                bh = int(stats[lbl, cv2.CC_STAT_HEIGHT])
                max_d = max(bw, bh)
                min_d = max(1, min(bw, bh))
                if max_d > ctx.MAXD_MAX:
                    continue
                aspect = max_d / min_d
                if aspect > 8.5 or (aspect > 4.0 and min_d > ctx.MIND_MAX):
                    continue

                cx_roi, cy_roi = float(centroids[lbl][0]), float(centroids[lbl][1])
                cx, cy = cx_roi + ctx.ROI_X1, cy_roi + ctx.ROI_Y1
                if (ctx.UNDER_X1 <= cx <= ctx.UNDER_X2) and (cy > ctx.UNDER_Y_EXCL):
                    continue

                dup = False
                for sx, sy in seen_pts:
                    if (cx - sx) ** 2 + (cy - sy) ** 2 < ctx.DUP_D2:
                        dup = True
                        break
                if dup:
                    continue

                x0 = int(stats[lbl, cv2.CC_STAT_LEFT])
                y0 = int(stats[lbl, cv2.CC_STAT_TOP])
                comp_mask = (labels[y0:y0+bh, x0:x0+bw] == lbl)
                patch = roi_bgr[y0:y0+bh, x0:x0+bw][comp_mask]
                cmax = np.max(patch, axis=1).astype(np.float32)
                cmin = np.min(patch, axis=1).astype(np.float32)
                v_max = float(np.max(cmax))
                if v_max < 108.0:
                    continue
                s_vals = np.where(cmax > 0, (cmax - cmin) / np.maximum(1.0, cmax) * 255.0, 0.0)
                s_mean = float(np.mean(s_vals))
                if s_mean > 155.0 and v_max < 175.0:
                    continue

                d3_peak = float(np.max(d3[y0:y0+bh, x0:x0+bw][comp_mask]))
                ix = int(np.clip(round(cx_roi), 0, rw - 1))
                iy = int(np.clip(round(cy_roi), 0, rh - 1))
                local_motion = float(d3_blur[iy, ix])
                iso_score = max(0.15, 1.0 - local_motion / 15.0)

                white_score = min(1.0, (v_max - 95.0) / 145.0) * max(0.2, 1.0 - s_mean / 220.0)
                motion_score = min(1.0, d3_peak / 42.0)
                size_score = 1.0 if ctx.SIZE_LO <= area <= ctx.SIZE_HI else 0.70
                quality = 0.35 * white_score + 0.30 * motion_score + 0.25 * iso_score + 0.10 * size_score

                in_table_air = (ctx.AIR_X1 <= cx <= ctx.AIR_X2) and (ctx.AIR_Y1 <= cy <= ctx.AIR_Y2)
                seen_pts.append((cx, cy))
                cands_t.append({
                    "x": cx, "y": cy, "area": area, "bw": bw, "bh": bh,
                    "v_max": v_max, "s_mean": s_mean, "d3_peak": d3_peak,
                    "local_motion": local_motion, "iso": iso_score,
                    "q": quality, "in_table_air": in_table_air,
                })

        table_c = sorted([c for c in cands_t if c["in_table_air"]], key=lambda c: c["q"], reverse=True)[:22]
        other_c = sorted([c for c in cands_t if not c["in_table_air"]], key=lambda c: c["q"], reverse=True)[:15]
        all_cands[t] = table_c + other_c

    return all_cands


def trim_outer_body_tails(ctx, path, cands, dir_x):
    core_idx = [k for k, (t, i, _) in enumerate(path) if cands[t][i]["in_table_air"]]
    if not core_idx:
        return path
    c_lo, c_hi = core_idx[0], core_idx[-1]

    start_k = c_lo
    for k in range(c_lo - 1, -1, -1):
        t_cur, i_cur, _ = path[k]
        t_nxt, i_nxt, _ = path[k + 1]
        c_cur = cands[t_cur][i_cur]
        dt = t_nxt - t_cur
        if dt >= 3 or (not c_cur["in_table_air"] and c_cur["iso"] < 0.45 and dt >= 2):
            break
        if c_lo - k > 9:
            break
        start_k = k

    end_k = c_hi
    for k in range(c_hi + 1, len(path)):
        t_prv, i_prv, _ = path[k - 1]
        t_cur, i_cur, _ = path[k]
        c_cur = cands[t_cur][i_cur]
        dt = t_cur - t_prv
        if dt >= 3 or (not c_cur["in_table_air"] and c_cur["iso"] < 0.45 and dt >= 2):
            break
        if k - c_hi > 9:
            break
        end_k = k

    return path[start_k:end_k + 1]


def extract_unidirectional_shots(ctx, cands, times, dir_x, t_lo_idx, t_hi_idx):
    all_edges = []
    for t1 in range(t_lo_idx, t_hi_idx):
        for i1, c1 in enumerate(cands[t1]):
            x1, y1 = c1["x"], c1["y"]
            if x1 < ctx.GX1 or x1 > ctx.GX2 or y1 < ctx.GY1 or y1 > ctx.GY2:
                continue
            for dt in ctx.DT_LIST:
                t2 = t1 + dt
                if t2 > t_hi_idx:
                    break
                for i2, c2 in enumerate(cands[t2]):
                    x2, y2 = c2["x"], c2["y"]
                    if x2 < ctx.GX1 or x2 > ctx.GX2 or y2 < ctx.GY1 or y2 > ctx.GY2:
                        continue
                    dx = x2 - x1
                    fwd_dx = dx * dir_x
                    if fwd_dx < ctx.VX_MIN * dt or fwd_dx > ctx.VX_MAX * dt:
                        continue
                    if dt >= ctx.DT_LONG and fwd_dx < ctx.VX_MIN_LONG * dt:
                        continue
                    dy = y2 - y1
                    if abs(dy) > ctx.VY_MAX * dt:
                        continue
                    all_edges.append((t1, i1, t2, i2, dx / dt, dy / dt, dt))

    all_edges.sort(key=lambda e: (e[2], e[0]))

    dp, parent, meta, ending_at = {}, {}, {}, {}

    for e in all_edges:
        t1, i1, t2, i2, vx, vy, dt = e
        key = (t1, i1, t2, i2)
        c1, c2 = cands[t1][i1], cands[t2][i2]
        gap_pen = ctx.gap_pen(dt)
        air_bonus = 0.45 if c2["in_table_air"] else (-0.22 if c2["iso"] < 0.50 else 0.0)
        best_s = c1["q"] + c2["q"] + air_bonus - gap_pen
        best_p = None
        is_b = False

        prevs = ending_at.get((t1, i1))
        if prevs:
            x1, y1 = c1["x"], c1["y"]
            on_table = (ctx.TX1 <= x1 <= ctx.TX2) and (ctx.TY1 <= y1 <= ctx.TY2)
            for prev in prevs:
                pt1, pi1, pt2, pi2, pvx, pvy, pdt = prev
                pkey = (pt1, pi1, pt2, pi2)
                ps = dp[pkey]

                dt_mid = 0.5 * (pdt + dt)
                vx_pred = pvx * (ctx.DRAG ** dt_mid)
                vy_pred = pvy + ctx.G_PX * dt_mid
                err_vx = abs(vx - vx_pred)
                err_vy = abs(vy - vy_pred)

                tol_vx = max(ctx.TOL_V, 0.16 * abs(pvx))
                tol_vy = max(ctx.TOL_V, 0.14 * abs(pvy) + ctx.TOL_VY_ADD)

                trans_score = -1e9
                bounce_flag = False

                if err_vx <= tol_vx and err_vy <= tol_vy:
                    trans_score = 1.80 - ctx.ERR_COEF * err_vx - ctx.ERR_COEF * err_vy - gap_pen
                elif on_table and pvy > 0.2 and vy < -0.2:
                    vx_ratio = (vx * dir_x) / max(1.0, pvx * dir_x)
                    if 0.42 <= vx_ratio <= 1.32 and abs(vy) <= max(ctx.BOUNCE_VY_MAX, abs(pvy) * 1.70):
                        trans_score = 1.65 - 0.45 * abs(vx_ratio - 0.88) - gap_pen
                        bounce_flag = True

                if trans_score > -1e8:
                    cand_s = ps + c2["q"] + air_bonus + trans_score
                    if cand_s > best_s:
                        best_s = cand_s
                        best_p = pkey
                        is_b = bounce_flag

        dp[key] = best_s
        parent[key] = best_p
        meta[key] = (vx, vy, dt, is_b)
        ending_at.setdefault((t2, i2), []).append(e)

    sorted_keys = sorted(dp.keys(), key=lambda k: dp[k], reverse=True)
    visited_edges = set()
    claimed_net_times = []
    shots = []

    for key in sorted_keys:
        if dp[key] < 6.5:
            break
        if key in visited_edges:
            continue
        path = []
        cur = key
        overlap_visited = False
        while cur is not None:
            if cur in visited_edges:
                overlap_visited = True
                break
            visited_edges.add(cur)
            t1, i1, t2, i2 = cur
            vx, vy, dt, is_b = meta[cur]
            path.append((t2, i2, is_b))
            if parent[cur] is None:
                path.append((t1, i1, False))
            cur = parent[cur]
        if overlap_visited or len(path) < 4:
            continue
        path.reverse()

        xs = [cands[t][i]["x"] for (t, i, _) in path]
        ts = [t for (t, _, _) in path]
        span_x = (xs[-1] - xs[0]) * dir_x
        n_table_air = sum(1 for (t, i, _) in path if cands[t][i]["in_table_air"])
        crosses_net = (min(xs) < ctx.NET_X - ctx.NET_CROSS) and (max(xs) > ctx.NET_X + ctx.NET_CROSS)

        if not crosses_net:
            if span_x < ctx.SPAN_NOCROSS or n_table_air < 3:
                continue
            t_net = float(np.median(ts))
        else:
            if span_x < ctx.SPAN_CROSS or n_table_air < 3:
                continue
            t_net = ts[0]
            for k in range(len(path) - 1):
                if (xs[k] - ctx.NET_X) * (xs[k+1] - ctx.NET_X) <= 0:
                    denom = (xs[k+1] - xs[k])
                    u = (ctx.NET_X - xs[k]) / denom if abs(denom) > 1e-6 else 0.5
                    t_net = ts[k] + u * (ts[k+1] - ts[k])
                    break

        if any(abs(t_net - ct) < ctx.CLAIM_DT for ct in claimed_net_times):
            continue

        path = trim_outer_body_tails(ctx, path, cands, dir_x)
        if len(path) < 4:
            continue

        xs2 = [cands[t][i]["x"] for (t, i, _) in path]
        ts2 = [t for (t, _, _) in path]
        total = dp[key] + ctx.SPAN_COEF * ((xs2[-1] - xs2[0]) * dir_x) + (4.0 if crosses_net else 0.0)
        claimed_net_times.append(t_net)
        shots.append({
            "dir_x": dir_x,
            "path": path,
            "score": total,
            "t_net": t_net,
            "t_start": ts2[0],
            "t_end": ts2[-1],
            "x_start": xs2[0],
            "y_start": cands[ts2[0]][path[0][1]]["y"],
            "x_end": xs2[-1],
            "y_end": cands[ts2[-1]][path[-1][1]]["y"],
            "n_obs": len(path),
            "crosses_net": crosses_net,
        })

    shots.sort(key=lambda s: s["t_net"])
    return shots


def eval_shot_at(ctx, shot, cands, t_query):
    p = shot["path"]
    ts = [pt[0] for pt in p]
    xs = [cands[pt[0]][pt[1]]["x"] for pt in p]
    ys = [cands[pt[0]][pt[1]]["y"] for pt in p]

    if ts[0] <= t_query <= ts[-1]:
        for k in range(len(ts) - 1):
            if ts[k] <= t_query <= ts[k + 1]:
                u = (t_query - ts[k]) / max(1e-6, ts[k + 1] - ts[k])
                return xs[k] + u * (xs[k + 1] - xs[k]), ys[k] + u * (ys[k + 1] - ys[k])
        return xs[-1], ys[-1]
    elif t_query > ts[-1]:
        m = min(3, len(ts))
        dt_e = max(1, ts[-1] - ts[-m])
        vx = (xs[-1] - xs[-m]) / dt_e
        vy = (ys[-1] - ys[-m]) / dt_e + 0.5 * ctx.G_PX * dt_e
        dt = t_query - ts[-1]
        return xs[-1] + vx * dt, ys[-1] + vy * dt + 0.5 * ctx.G_PX * dt * dt
    else:
        m = min(3, len(ts))
        dt_s = max(1, ts[m - 1] - ts[0])
        vx = (xs[m - 1] - xs[0]) / dt_s
        vy = (ys[m - 1] - ys[0]) / dt_s - 0.5 * ctx.G_PX * dt_s
        dt = t_query - ts[0]
        return xs[0] + vx * dt, ys[0] + vy * dt + 0.5 * ctx.G_PX * dt * dt


def find_interior_hit_intersection(s1, s2, cands, ctx, max_dist=None):
    if max_dist is None:
        max_dist = ctx.HIT_MAX_DIST
    dt_net = s2["t_net"] - s1["t_net"]
    if dt_net < ctx.HIT_DT_MIN or dt_net > ctx.HIT_DT_MAX:
        return None

    t_lo = max(s1["t_net"] + 2.0, min(s1["t_end"], s2["t_start"]) - 6.0)
    t_hi = min(s2["t_net"] - 2.0, max(s1["t_end"], s2["t_start"]) + 6.0)
    if t_hi < t_lo:
        t_lo = s1["t_net"] + 2.0
        t_hi = s2["t_net"] - 2.0
    if t_hi < t_lo:
        return None

    gap = s2["t_start"] - s1["t_end"]
    if gap > ctx.HIT_GAP_MAX:
        return None

    best = None
    n_steps = int(round((t_hi - t_lo) * 4)) + 1
    for si in range(n_steps):
        th = t_lo + 0.25 * si
        x1, y1 = eval_shot_at(ctx, s1, cands, th)
        x2, y2 = eval_shot_at(ctx, s2, cands, th)
        hx, hy = 0.5 * (x1 + x2), 0.5 * (y1 + y2)

        if s1["dir_x"] > 0 and hx < ctx.NET_X + ctx.HIT_NET_MARGIN:
            continue
        if s1["dir_x"] < 0 and hx > ctx.NET_X - ctx.HIT_NET_MARGIN:
            continue
        if hx < ctx.HX1 or hx > ctx.HX2 or hy < ctx.HY1 or hy > ctx.HY2:
            continue

        ext1 = max(0.0, th - s1["t_end"])
        ext2 = max(0.0, s2["t_start"] - th)
        if ext1 > ctx.HIT_EXT_MAX or ext2 > ctx.HIT_EXT_MAX:
            continue

        dist = math.hypot(x1 - x2, y1 - y2)
        cost = dist + ctx.EXT_COST * (ext1 + ext2)
        if best is None or cost < best[4]:
            best = (th, hx, hy, dist, cost)

    if best is None or best[3] > max_dist:
        return None
    return best[:4]


def trim_serve_pre_b1(ctx, shot, cands, server_side):
    """Trim Shot 1 (serve) cleanly before Bounce 1 so it never grabs server's head/glasses."""
    p = shot["path"]
    b1_k = None
    for k in range(1, len(p) - 1):
        t0, i0, _ = p[k - 1]
        t1, i1, _ = p[k]
        t2, i2, _ = p[k + 1]
        x1, y1 = cands[t1][i1]["x"], cands[t1][i1]["y"]
        vy_in = (y1 - cands[t0][i0]["y"]) / max(1, t1 - t0)
        vy_out = (cands[t2][i2]["y"] - y1) / max(1, t2 - t1)
        on_srv_tbl = ((ctx.TX1 <= x1 <= ctx.NET_X + ctx.NET_M10) if server_side == "L" else (ctx.NET_X - ctx.NET_M10 <= x1 <= ctx.TX2))
        if on_srv_tbl and (ctx.TY1 - ctx.B_YMARGIN <= y1 <= ctx.TY2) and vy_in > ctx.SERVE_VY and vy_out < -ctx.SERVE_VY:
            b1_k = k
            break
    if b1_k is None:
        return shot
    t_b1 = p[b1_k][0]
    start_k = b1_k
    for k in range(b1_k - 1, -1, -1):
        t_cur, i_cur, _ = p[k]
        t_nxt, i_nxt, _ = p[k + 1]
        c_cur = cands[t_cur][i_cur]
        c_nxt = cands[t_nxt][i_nxt]
        dt = t_nxt - t_cur
        if t_b1 - t_cur > ctx.SERVE_TRIM_BACK:
            break
        if dt >= 2 and not c_cur["in_table_air"]:
            break
        if not c_cur["in_table_air"] and c_cur["iso"] < 0.45:
            break
        vy = (c_nxt["y"] - c_cur["y"]) / max(1, dt)
        if vy < -ctx.SERVE_VY_UP:
            break
        start_k = k
    ns = dict(shot)
    ns["path"] = p[start_k:]
    ns["t_start"] = ns["path"][0][0]
    ns["x_start"] = cands[ns["t_start"]][ns["path"][0][1]]["x"]
    ns["y_start"] = cands[ns["t_start"]][ns["path"][0][1]]["y"]
    ns["n_obs"] = len(ns["path"])
    return ns


def chain_rally_shots(ctx, shots_lr, shots_rl, cands, times, t_serve, server_side):
    serve_dir = 1.0 if server_side == "L" else -1.0
    all_shots = [s for s in (shots_lr + shots_rl) if s["n_obs"] >= (5 if s["crosses_net"] else 6)]
    all_shots.sort(key=lambda s: s["t_net"])

    t_serve_idx = int(np.searchsorted(times, t_serve))
    serve_cands = []
    for idx, s in enumerate(all_shots):
        if s["dir_x"] != serve_dir or not s["crosses_net"]:
            continue
        if -ctx.SERVE_WIN_PRE <= (s["t_start"] - t_serve_idx) <= ctx.SERVE_WIN_POST:
            serve_cands.append(idx)

    if not serve_cands:
        return [], []

    n_s = len(all_shots)
    adj = {i: [] for i in range(n_s)}
    for i in range(n_s):
        for j in range(i + 1, n_s):
            if all_shots[i]["dir_x"] == all_shots[j]["dir_x"]:
                continue
            hit = find_interior_hit_intersection(all_shots[i], all_shots[j], cands, ctx)
            if hit is not None:
                adj[i].append((j, hit))

    memo = {}
    def solve(i):
        if i in memo:
            return memo[i]
        best_sc = all_shots[i]["score"]
        best_next = None
        best_hit = None
        for j, hit in adj[i]:
            sub_sc, _, _ = solve(j)
            link_bonus = 10.0 - ctx.ERR_COEF * hit[3]
            tot = all_shots[i]["score"] + link_bonus + sub_sc
            if tot > best_sc:
                best_sc = tot
                best_next = j
                best_hit = hit
        memo[i] = (best_sc, best_next, best_hit)
        return memo[i]

    best_start = None
    best_total = -1e9
    for sc_idx in serve_cands:
        sc, _, _ = solve(sc_idx)
        sc -= 0.15 * abs(all_shots[sc_idx]["t_start"] - t_serve_idx)
        if sc > best_total:
            best_total = sc
            best_start = sc_idx

    chain, hits = [], []
    cur = best_start
    while cur is not None:
        chain.append(all_shots[cur])
        _, nxt, hit = memo[cur]
        if hit is not None:
            hits.append(hit)
        cur = nxt

    trimmed_chain = []
    for k, sh in enumerate(chain):
        p = list(sh["path"])
        if k > 0:
            th_prev = hits[k - 1][0]
            p = [pt for pt in p if pt[0] >= math.floor(th_prev)]
        if k < len(hits):
            th_next = hits[k][0]
            p = [pt for pt in p if pt[0] <= math.ceil(th_next)]
        if not p:
            p = list(sh["path"])
        ns = dict(sh)
        ns["path"] = p
        ns["t_start"] = p[0][0]
        ns["t_end"] = p[-1][0]
        ns["x_start"] = cands[p[0][0]][p[0][1]]["x"]
        ns["y_start"] = cands[p[0][0]][p[0][1]]["y"]
        ns["x_end"] = cands[p[-1][0]][p[-1][1]]["x"]
        ns["y_end"] = cands[p[-1][0]][p[-1][1]]["y"]
        ns["n_obs"] = len(p)
        if k == 0:
            ns = trim_serve_pre_b1(ctx, ns, cands, server_side)
        trimmed_chain.append(ns)

    return trimmed_chain, hits


def find_shot_bounces(ctx, shot, cands, is_serve=False):
    """Find table bounces (vy: + -> -) within a single shot."""
    p = shot["path"]
    b_indices = []
    for k in range(1, len(p) - 1):
        t0, i0, _ = p[k - 1]
        t1, i1, _ = p[k]
        t2, i2, _ = p[k + 1]
        x1, y1 = cands[t1][i1]["x"], cands[t1][i1]["y"]
        vy_in = (y1 - cands[t0][i0]["y"]) / max(1, t1 - t0)
        vy_out = (cands[t2][i2]["y"] - y1) / max(1, t2 - t1)
        on_table = (ctx.TX1 <= x1 <= ctx.TX2) and (ctx.TY1 - ctx.B_YMARGIN <= y1 <= ctx.TY2)
        if on_table and vy_in > ctx.BOUNCE_VY and vy_out < -ctx.BOUNCE_VY:
            b_indices.append(k)
    merged = []
    for k in b_indices:
        if merged and p[k][0] - p[merged[-1]][0] <= ctx.BOUNCE_MERGE:
            if cands[p[k][0]][p[k][1]]["y"] > cands[p[merged[-1]][0]][p[merged[-1]][1]]["y"]:
                merged[-1] = k
        else:
            merged.append(k)
    # Filter to physically valid bounces: serve has <= 1 on server half + <= 1 on receiver half;
    # normal shots have <= 1 on receiver half (the opponent's half of the table).
    dir_x = shot["dir_x"]
    if is_serve:
        b_srv = [k for k in merged if (cands[p[k][0]][p[k][1]]["x"] < ctx.NET_X + ctx.NET_M10 if dir_x > 0 else cands[p[k][0]][p[k][1]]["x"] > ctx.NET_X - ctx.NET_M10)]
        b_rcv = [k for k in merged if (cands[p[k][0]][p[k][1]]["x"] >= ctx.NET_X - ctx.NET_M10 if dir_x > 0 else cands[p[k][0]][p[k][1]]["x"] <= ctx.NET_X + ctx.NET_M10)]
        res = []
        if b_srv:
            res.append(p[max(b_srv, key=lambda k: cands[p[k][0]][p[k][1]]["y"])][0])
        if b_rcv:
            res.append(p[max(b_rcv, key=lambda k: cands[p[k][0]][p[k][1]]["y"])][0])
        return sorted(list(set(res)))
    else:
        b_rcv = [k for k in merged if (cands[p[k][0]][p[k][1]]["x"] >= ctx.NET_X - ctx.NET_M15 if dir_x > 0 else cands[p[k][0]][p[k][1]]["x"] <= ctx.NET_X + ctx.NET_M15)]
        if b_rcv:
            best_k = max(b_rcv, key=lambda k: cands[p[k][0]][p[k][1]]["y"])
            return [p[best_k][0]]
        return []


def build_dense_rally(ctx, chain, hits, cands, times):
    """
    Build a continuous per-frame dense rally trajectory with:
    - Exact observed positions
    - Piecewise ballistic/parabolic interpolation across short miss gaps & racket-hit vertices
    - Shot index, direction, bounce events, and racket-hit events!
    """
    dense = {}  # frame_idx -> dict(x, y, observed, shot_idx, dir_x)
    bounces = []
    hit_events = []

    for k, sh in enumerate(chain):
        p = sh["path"]
        obs_map = {t: (cands[t][i]["x"], cands[t][i]["y"]) for (t, i, _) in p}
        b_fs = find_shot_bounces(ctx, sh, cands, is_serve=(k == 0))

        # Anchor points for this shot: optional previous hit -> observed points -> optional next hit
        anchors = []
        if k > 0:
            th, hx, hy, hd = hits[k - 1]
            anchors.append((th, hx, hy, False))
        for (t, i, _) in p:
            anchors.append((float(t), cands[t][i]["x"], cands[t][i]["y"], True))
        if k < len(hits):
            th, hx, hy, hd = hits[k]
            anchors.append((th, hx, hy, False))
            hit_events.append({
                "after_shot": k + 1,
                "frame": float(th),
                "frame_int": int(round(th)),
                "time_sec": float(times[min(len(times)-1, max(0, int(round(th))))]),
                "x": float(hx),
                "y": float(hy),
                "err_px": float(hd),
                "side": "R" if sh["dir_x"] > 0 else "L",
            })

        anchors.sort(key=lambda a: a[0])

        # Determine integer frame span owned by this shot
        f_lo = int(math.ceil(hits[k - 1][0])) if k > 0 else p[0][0]
        f_hi = int(math.floor(hits[k][0])) if k < len(hits) else p[-1][0]
        f_lo = min(f_lo, p[0][0]) if k == 0 else f_lo
        f_hi = max(f_hi, p[-1][0]) if k == len(chain) - 1 else f_hi

        for f in range(f_lo, f_hi + 1):
            if f in obs_map:
                x, y = obs_map[f]
                obs = True
            else:
                # Find bracketing anchors
                left = [a for a in anchors if a[0] <= f]
                right = [a for a in anchors if a[0] >= f]
                if left and right:
                    t1, x1, y1, _ = left[-1]
                    t2, x2, y2, _ = right[0]
                    if abs(t2 - t1) < 1e-6:
                        x, y = x1, y1
                    else:
                        u = (f - t1) / (t2 - t1)
                        x = x1 + u * (x2 - x1)
                        # Gravity-aware parabolic interpolation between (t1, y1) and (t2, y2)!
                        # y(t) = y1 + (y2-y1)*u - 0.5*G_PX*(t2-t1)^2 * u*(1-u)
                        dt_seg = t2 - t1
                        if any(t1 < bf < t2 for bf in b_fs):
                            y = y1 + u * (y2 - y1)
                        else:
                            y = y1 + u * (y2 - y1) - 0.5 * ctx.G_PX * (dt_seg ** 2) * u * (1.0 - u)
                elif left:
                    x, y = left[-1][1], left[-1][2]
                else:
                    x, y = right[0][1], right[0][2]
                obs = False

            dense[f] = {
                "x": float(x),
                "y": float(y),
                "observed": obs,
                "shot_idx": k + 1,
                "dir_x": sh["dir_x"],
                "time_sec": float(times[f]),
            }

        for bf in b_fs:
            if bf in dense:
                bounces.append({
                    "shot_idx": k + 1,
                    "frame": int(bf),
                    "time_sec": float(times[bf]),
                    "x": dense[bf]["x"],
                    "y": dense[bf]["y"],
                    "dir_x": sh["dir_x"],
                })

    return dense, bounces, hit_events

# --------------------------------------------------------------------------------------
# Analysis JSON loading (standard analysis.json + minimal rally lists)
# --------------------------------------------------------------------------------------
_T_KEYS = ("t_serve", "t_serve_sec", "serve_sec", "serve_time", "serve_time_sec", "t_start", "start_sec")
_ID_KEYS = ("rally_id", "id", "rally", "index")
_SIDE_KEYS = ("server_side", "serve_side", "side", "server_side_lr")
_GAME_KEYS = ("game_num", "game", "set", "g")


def _first(d, keys, default=None):
    for k in keys:
        if k in d and d[k] is not None:
            return d[k]
    return default


def _norm_side(v):
    if v is None:
        return None
    s = str(v).strip().lower()
    if s in ("l", "left", "a", "team_a", "near_left", "0", "+1"):
        return "L"
    if s in ("r", "right", "b", "team_b", "near_right", "1", "-1"):
        return "R"
    return None


def load_analysis(analysis, video_path=None):
    """Load rallies from a path or an already parsed dict/list.
    Returns (match_code, rallies list of dict(id, g, t_serve, server_side), raw)."""
    if isinstance(analysis, (str, os.PathLike)):
        with open(analysis, "r", encoding="utf-8") as f:
            raw = json.load(f)
    else:
        raw = analysis
    match_code = None
    if isinstance(raw, dict):
        match_code = raw.get("match_code") or raw.get("match_id") or raw.get("match")
        rallies = raw.get("rallies")
        if rallies is None:
            for k in ("points", "rally_list", "serves"):
                if isinstance(raw.get(k), list):
                    rallies = raw[k]
                    break
    elif isinstance(raw, list):
        rallies = raw
    else:
        rallies = None
    if not isinstance(rallies, list) or not rallies:
        raise ValueError("analysis JSON must contain a non-empty 'rallies' list")
    out = []
    for i, r in enumerate(rallies):
        if not isinstance(r, dict):
            continue
        t = _first(r, _T_KEYS)
        if t is None:
            continue
        try:
            t = float(t)
        except (TypeError, ValueError):
            continue
        if not math.isfinite(t):
            continue
        rid = _first(r, _ID_KEYS, i + 1)
        try:
            rid = int(rid)
        except (TypeError, ValueError):
            rid = i + 1
        g = _first(r, _GAME_KEYS, 1)
        try:
            g = int(g)
        except (TypeError, ValueError):
            g = 1
        out.append({"id": rid, "g": g, "t_serve": t, "server_side": _norm_side(_first(r, _SIDE_KEYS))})
    if not out:
        raise ValueError("no rally with a serve time (t_serve / t_serve_sec / start_sec) found")
    out.sort(key=lambda r: r["t_serve"])
    if not match_code and video_path:
        match_code = os.path.splitext(os.path.basename(str(video_path)))[0]
    return match_code or "match", out, raw


# --------------------------------------------------------------------------------------
# Rally tracking
# --------------------------------------------------------------------------------------
def _chain_score(chain, hits):
    return sum(s["score"] for s in chain) + 5.0 * len(hits)


def track_rally(video_path, t_serve, server_side=None, ctx=None, pre_sec=0.4, post_sec=7.5,
                t_end=None, geom=None, video_info=None):
    """Track one rally. Returns dict with chain, dense, bounces, hits, times, timing."""
    if ctx is None:
        info = video_info or probe_video(video_path)
        if geom is None:
            geom = detect_table_geometry(video_path, verbose=False)
        ctx = TrackerContext(info["width"], info["height"], info["fps"], geom)
    t_start = max(0.0, float(t_serve) - float(pre_sec))
    if t_end is None:
        t_end = float(t_serve) + float(post_sec)
    t0 = time.perf_counter()
    frames, times, fps, f0 = extract_clip(video_path, t_start, t_end, ctx)
    if len(frames) < 5:
        raise RuntimeError(f"clip too short ({len(frames)} frames)")
    cands = detect_ball_candidates(ctx, frames)
    t_c = time.perf_counter()
    shots_lr = extract_unidirectional_shots(ctx, cands, times, +1.0, 0, len(frames) - 1)
    shots_rl = extract_unidirectional_shots(ctx, cands, times, -1.0, 0, len(frames) - 1)
    if server_side in ("L", "R"):
        chain, hits = chain_rally_shots(ctx, shots_lr, shots_rl, cands, times, t_serve, server_side)
        side_used = server_side
    else:  # unknown server side: try both serve directions, keep the better chain
        cL, hL = chain_rally_shots(ctx, shots_lr, shots_rl, cands, times, t_serve, "L")
        cR, hR = chain_rally_shots(ctx, shots_lr, shots_rl, cands, times, t_serve, "R")
        if _chain_score(cR, hR) > _chain_score(cL, hL):
            chain, hits, side_used = cR, hR, "R"
        else:
            chain, hits, side_used = cL, hL, "L"
    dense, bounces, hit_events = build_dense_rally(ctx, chain, hits, cands, times)
    t1 = time.perf_counter()
    return {"chain": chain, "hits_raw": hits, "dense": dense, "bounces": bounces,
            "hit_events": hit_events, "times": times, "cands": cands, "server_side": side_used,
            "clip": [t_start, t_end], "clip_frames": len(frames),
            "cpu_sec": t1 - t0, "cand_sec": t_c - t0}


def _normalize_result(res, W, H):
    dense = res["dense"]
    times = res["times"]
    pts, seen_t, clamped = [], set(), 0
    for f in sorted(dense.keys()):
        v = dense[f]
        t = round(float(times[f]), 3)
        if t in seen_t:
            continue
        x, y = float(v["x"]) / W, float(v["y"]) / H
        if not (math.isfinite(x) and math.isfinite(y)):
            continue
        cx, cy = min(1.0, max(0.0, x)), min(1.0, max(0.0, y))
        clamped += (cx != x) + (cy != y)
        seen_t.add(t)
        pts.append([t, round(cx, 4), round(cy, 4), 1 if v["dir_x"] > 0 else -1, 1 if v["observed"] else 0])
    pts.sort(key=lambda p: p[0])
    bnc = []
    for b in sorted(res["bounces"], key=lambda b: b["time_sec"]):
        x, y = float(b["x"]) / W, float(b["y"]) / H
        if math.isfinite(x) and math.isfinite(y):
            bnc.append([round(float(b["time_sec"]), 3), round(min(1, max(0, x)), 4),
                        round(min(1, max(0, y)), 4), 1 if b["dir_x"] > 0 else -1])
    hts = []
    for h in sorted(res["hit_events"], key=lambda h: h["time_sec"]):
        x, y = float(h["x"]) / W, float(h["y"]) / H
        if math.isfinite(x) and math.isfinite(y):
            hts.append([round(float(h["time_sec"]), 3), round(min(1, max(0, x)), 4),
                        round(min(1, max(0, y)), 4)])
    return pts, bnc, hts, clamped


_WORKER_CTX = None


def _init_worker(ctx):
    global _WORKER_CTX
    _WORKER_CTX = ctx
    cv2.setNumThreads(1)


def _track_job(job):
    video_path, rid, game, t_serve, side, t_start, t_end, pre_sec = job
    ctx = _WORKER_CTX
    t0 = time.perf_counter()
    base = {"id": rid, "g": game, "t_serve": t_serve, "server_side": side,
            "clip": [round(t_start, 3), round(t_end, 3)]}
    try:
        res = track_rally(video_path, t_serve, side, ctx=ctx, pre_sec=t_serve - t_start,
                          t_end=t_end)
        pts, bnc, hts, clamped = _normalize_result(res, ctx.W, ctx.H)
        n_obs = sum(p[4] for p in pts)
        base.update(ok=True, shots=len(res["chain"]), n_pts=len(pts), n_obs=n_obs, clamped=clamped,
                    direct_pct=round(100.0 * n_obs / len(pts), 1) if pts else 0.0,
                    t0=pts[0][0] if pts else None, t1=pts[-1][0] if pts else None,
                    pts=pts, bounces=bnc, hits=hts, server_side_used=res["server_side"],
                    clip_frames=res["clip_frames"])
    except Exception as e:
        base.update(ok=False, error=f"{type(e).__name__}: {e}", trace=traceback.format_exc()[-800:],
                    shots=0, pts=[], bounces=[], hits=[], n_pts=0, n_obs=0, direct_pct=0.0,
                    t0=None, t1=None, clamped=0)
    base["cpu_sec"] = round(time.perf_counter() - t0, 2)
    return base


def track_match(video_path, analysis, output_path=None, workers=None, post_sec=7.5, pre_sec=0.4,
                rally_ids=None, table_roi=None, net_x=None, save_table_debug_path=None,
                match_code=None, log_path=None, verbose=True):
    """Track every rally of a match and (optionally) write the normalized trajectory JSON.

    analysis: path to JSON or parsed dict/list. rally_ids: iterable of rally ids to keep.
    Returns the output dict (same schema as the written JSON)."""
    info = probe_video(video_path)
    W, H, fps = info["width"], info["height"], info["fps"]
    code, rallies, raw = load_analysis(analysis, video_path)
    if match_code:
        code = match_code
    dur = info["duration_sec"] or (float(raw.get("duration_sec")) if isinstance(raw, dict) and raw.get("duration_sec") else 1e9)

    geom = detect_table_geometry(video_path, table_roi=table_roi, net_x=net_x,
                                 debug_path=save_table_debug_path, verbose=verbose)
    bg = geom.pop("_background", None)
    ctx = TrackerContext(W, H, fps, geom)

    jobs = []
    for i, r in enumerate(rallies):
        ts = r["t_serve"]
        nxt = rallies[i + 1]["t_serve"] if i + 1 < len(rallies) else dur
        t_end = min(ts + post_sec, nxt - GUARD_SEC)
        jobs.append((video_path, r["id"], r["g"], ts, r["server_side"], max(0.0, ts - pre_sec),
                     max(t_end, ts + 0.2), pre_sec))
    if rally_ids:
        want = set(int(x) for x in rally_ids)
        jobs = [j for j in jobs if j[1] in want]
        missing = want - set(j[1] for j in jobs)
        if missing and verbose:
            print(f"[warn] rally ids not found in analysis: {sorted(missing)}")
    if not jobs:
        raise ValueError("no rallies selected")

    if workers is None or workers <= 0:
        workers = min(6, os.cpu_count() or 1)
    workers = max(1, min(int(workers), len(jobs)))
    wall0 = time.perf_counter()
    if workers == 1:
        _init_worker(ctx)
        results = [_track_job(j) for j in jobs]
    else:
        with Pool(workers, initializer=_init_worker, initargs=(ctx,)) as pool:
            results = pool.map(_track_job, jobs)
    wall = time.perf_counter() - wall0
    results.sort(key=lambda x: (x["t_serve"], x["id"]))

    out_rallies = []
    for x in results:
        if x["pts"]:
            t0, t1 = x["t0"], x["t1"]
        else:  # untracked rally: degenerate interval at its serve time
            t0 = t1 = round(x["t_serve"], 3)
        out_rallies.append({
            "id": x["id"], "g": x["g"], "t0": t0, "t1": t1,
            "shots": x["shots"], "direct_pct": x["direct_pct"],
            "pts": x["pts"], "bounces": x["bounces"], "hits": x["hits"],
        })

    tot_pts = sum(x["n_pts"] for x in results)
    tot_obs = sum(x["n_obs"] for x in results)
    summary = {
        "total_rallies": len(results),
        "tracked_rallies": sum(1 for x in results if x["shots"] >= 1 and x["pts"]),
        "total_shots": sum(x["shots"] for x in results),
        "total_bounces": sum(len(x["bounces"]) for x in results),
        "total_hits": sum(len(x["hits"]) for x in results),
        "total_points": tot_pts,
        "direct_rate_pct": round(100.0 * tot_obs / tot_pts, 1) if tot_pts else 0.0,
        "cpu_wall_sec": round(wall, 2),
    }
    table_geometry = {
        "method": geom["method"],
        "table_x1": round(geom["table_x1"], 1), "table_x2": round(geom["table_x2"], 1),
        "table_y_top": round(geom["table_y_top"], 1), "table_y_bot": round(geom["table_y_bot"], 1),
        "net_x": round(geom["net_x"], 1),
        "normalized": geom["normalized"],
        "details": geom.get("details", {}),
    }
    out = {
        "match_code": code, "version": VERSION,
        "video_width": W, "video_height": H, "fps": round(fps, 3),
        "table_geometry": table_geometry,
        "summary": summary, "rallies": out_rallies,
    }
    if output_path:
        os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
        with open(output_path, "w", encoding="utf-8") as f:
            json.dump(out, f, separators=(",", ":"), allow_nan=False)
    if log_path:
        log = {"video": os.path.abspath(video_path), "video_info": info, "workers": workers,
               "post_sec": post_sec, "pre_sec": pre_sec, "guard_sec": GUARD_SEC,
               "table_geometry": table_geometry, "scaling": ctx.summary(), "wall_sec": round(wall, 2),
               "failures": [{k: x.get(k) for k in ("id", "error", "trace")} for x in results if not x["ok"]],
               "rallies": [{k: x.get(k) for k in ("ok", "id", "g", "t_serve", "server_side", "server_side_used",
                                                  "clip", "clip_frames", "shots", "n_pts", "n_obs",
                                                  "direct_pct", "t0", "t1", "clamped", "cpu_sec", "error")}
                           for x in results]}
        with open(log_path, "w", encoding="utf-8") as f:
            json.dump(log, f, indent=1, ensure_ascii=False)
    if verbose:
        print(json.dumps(summary))
        print(f"workers={workers} post_sec={post_sec} pre_sec={pre_sec} "
              f"failures={sum(1 for x in results if not x['ok'])}"
              + (f" size_bytes={os.path.getsize(output_path)}" if output_path else ""))
        for x in results:
            print(f"R{x['id']:3d} G{x['g']} {x['server_side']} shots={x['shots']} pts={x['n_pts']} "
                  f"obs={x['n_obs']} direct={x['direct_pct']} b={len(x['bounces'])} h={len(x['hits'])} "
                  f"t={x['t0']}..{x['t1']} clip_end={x['clip'][1]} cpu={x['cpu_sec']}s"
                  + ("" if x["ok"] else f" ERROR {x['error']}"))
    out["_results"] = results
    return out


# --------------------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------------------
def _parse_ids(s):
    if not s:
        return None
    ids = []
    for tok in s.replace(" ", "").split(","):
        if not tok:
            continue
        if tok.upper().startswith("R"):
            tok = tok[1:]
        ids.append(int(tok))
    return ids


def build_arg_parser():
    p = argparse.ArgumentParser(
        prog="track_ball_trajectories.py",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        description=(
            "Universal pure-classical (zero deep learning) table-tennis ball trajectory extractor.\n"
            "Tracks every rally listed in --analysis inside --video and writes the normalized\n"
            "trajectory JSON used by the GitHub Pages trajectory overlay."),
        epilog=(
            "Examples:\n"
            "  # any match: video + rally JSON (analysis.json or a minimal rally list)\n"
            "  python track_ball_trajectories.py --video match.mp4 --analysis analysis.json \\\n"
            "      --output match-trajectories.json\n\n"
            "  # quick subset test with table-detection debug image\n"
            "  python track_ball_trajectories.py --video match.mp4 --analysis analysis.json \\\n"
            "      --output subset.json --rally-ids 32,84 --save-table-debug table_debug.jpg\n\n"
            "  # manual table override (normalized 0..1 or pixels)\n"
            "  python track_ball_trajectories.py --video match.mp4 --analysis analysis.json \\\n"
            "      --output out.json --table-roi 0.38,0.56,0.76,0.68 --net-x 0.56\n\n"
            "--analysis format: {\"match_code\": optional, \"rallies\": [{\"rally_id\": 1,\n"
            "  \"t_serve\": 31.23, \"server_side\": \"L\", \"game_num\": 1}, ...]}\n"
            "  alternatives: t_serve_sec / start_sec, id / rally_id; server_side optional.\n"))
    p.add_argument("--video", required=True, help="input match video (.mp4, .mov, ...)")
    p.add_argument("--analysis", required=True, help="rally JSON (analysis.json schema or minimal rally list)")
    p.add_argument("--output", required=True, help="output normalized trajectories JSON")
    p.add_argument("--workers", type=int, default=min(6, os.cpu_count() or 1),
                   help="parallel worker processes (default: min(6, cpu_count) = %(default)s)")
    p.add_argument("--post-sec", type=float, default=7.5,
                   help="max seconds tracked after each t_serve (default: 7.5)")
    p.add_argument("--pre-sec", type=float, default=0.4,
                   help="seconds before t_serve where tracking starts (default: 0.4)")
    p.add_argument("--rally-ids", default=None,
                   help="optional comma-separated rally ids for subset testing, e.g. 32,84")
    p.add_argument("--table-roi", default=None,
                   help="optional manual table working box x1,y1,x2,y2 (normalized 0..1 or pixels)")
    p.add_argument("--net-x", default=None, help="optional manual net x position (normalized 0..1 or pixels)")
    p.add_argument("--save-table-debug", default=None,
                   help="optional JPG path to save the detected table/net overlay")
    p.add_argument("--match-code", default=None,
                   help="override match_code written to the output (default: analysis match_code or video stem)")
    p.add_argument("--log", default=None, help="optional path for a detailed per-rally log JSON")
    p.add_argument("--quiet", action="store_true", help="only print the summary line")
    return p


def main(argv=None):
    args = build_arg_parser().parse_args(argv)
    out = track_match(args.video, args.analysis, args.output, workers=args.workers,
                      post_sec=args.post_sec, pre_sec=args.pre_sec,
                      rally_ids=_parse_ids(args.rally_ids), table_roi=args.table_roi,
                      net_x=args.net_x, save_table_debug_path=args.save_table_debug,
                      match_code=args.match_code, log_path=args.log, verbose=not args.quiet)
    if args.quiet:
        print(json.dumps(out["summary"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
