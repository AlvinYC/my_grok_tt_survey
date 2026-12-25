#!/usr/bin/env python3
"""V4 Pure-Vision Serve Detector (Ball-Verified + Offline Deuce Change-Point).

Zero hardcoded match paths or player names. Works on any doubles match with
cached 5fps pose tracks and a video file.

Pipeline per game:
  Stage 1: Unconstrained diagonal (left-near, right-far) stance segmentation
           (allows skipped turns & order re-adjustments; merges brief <7s ABA flickers).
  Stage 2: Fast targeted classical ball-flight & table-bounce verification
           (reuses track_ball_trajectories.py auto table ROI + net_x, parallelized
           with multiprocessing) to:
             (a) confirm true serves vs shadow swings / stance prep / paddle passes,
             (b) lock L/R serving direction directly from ball flight across net_x.
  Stage 3: Per-game offline Deuce change-point split ("先切 Deuce 前後，再各自校準"):
             - Detect Deuce onset k* from tail 1->1->1 alternation (with optional
               asr_deuce_anchor override).
             - Pre-Deuce (i < k*): baseline 2 serves/turn, tolerating 3 (lets) and 0
               (skipped/adjustment turns); never blindly backfills empty turns.
             - Post-Deuce (i >= k*): baseline 1 serve/turn, tolerating genuine lets
               only when strongly ball-confirmed and >= 5.5s apart.
"""

import argparse
import json
import math
import multiprocessing as mp
import os
import sys
import time
import numpy as np

# Ensure sibling module track_ball_trajectories can be imported regardless of cwd
_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

import track_ball_trajectories as tbt


# ==============================================================================
# Default Hyperparameters
# ==============================================================================
POSE_PREFILTER_THRESH = 0.57   # Pre-filter before ball verification (excludes mid-rally noise)
SINGLES_PREFILTER_THRESH = 0.52 # Slightly wider prefilter for singles (2-player calm/crouch)
NMS_SEC = 5.0                  # Minimum separation between strong/DB serve candidates (sec)
WEAK_NMS_SEC = 6.5             # Wider separation for moderate non-DB candidates (blocks rally continuations)
CONTINUATION_NMS_SEC = 6.5     # Suppression window after a calm high-pose serve (blocks mid-rally continuations)
CALM_STRONG_POSE = 0.78        # Calm-start-first protection: strong pose threshold
CALM_STRONG_CALM = 0.55        # Calm-start-first protection: calm pre-window threshold

# Acceptance thresholds (pose + ball combined)
BALL_CONF_STRONG = 0.60        # Clear ball flight + bounce/return confirmation
BALL_CONF_ANY = 0.32           # Real ball flight / bounce / return observed
POSE_MIN_WITH_BALL = 0.60      # Serve calm->react pose gate (blocks mid-rally p=0.50-0.59)
POSE_MIN_NODB_WEAK_BALL = 0.66 # Stricter pose gate when DB=0 and ball_conf < BALL_CONF_STRONG
POSE_STRONG_FALLBACK = 0.68    # High pose + strong ready crouch when ball occluded
CROUCH_MIN_WITH_BALL = 0.16    # Ready posture gate (blocks 02:19 paddle pass cr=0.12)
CROUCH_MIN_FALLBACK = 0.45     # Strong ready posture required if ball not observed
BOUNDARY_MARGIN_SEC = 0.6      # Reject weak boundary-edge peaks from adjacent rallies
BOUNDARY_POSE_MIN = 0.70
GAME_START_GATE_SEC = 3.0      # Opening-of-game ready-stance gate (blocks between-game walk-in ghosts)
GAME_START_POSE_MIN = 0.75
GAME_START_CALM_MIN = 0.60

# Direction DP weights
# Physics: ONLY double-bounce shots (own-side + opp-side bounce) are guaranteed to be
# the serve rather than the return shot (94%+ exact serve direction vs ~50% for non-DB).
BALL_DB_DIR_W = 1.6            # Primary evidence: double-bounce serve flight direction
POSE_DIR_W = 1.0               # Secondary evidence: pose L/R score
ALT_BONUS = 0.22               # Weak doubles prior: consecutive turns alternate ends
SKIP_SAME_END_PEN = 0.06       # Small penalty for skipped turn (same end twice)
EMPTY_SEG_FACTOR = 0.4

# Deuce change-point model
REG_P = {0: 0.03, 1: 0.07, 2: 0.72, 3: 0.15, 4: 0.03}
DEU_P = {0: 0.02, 1: 0.90, 2: 0.07, 3: 0.01, 4: 0.005}
MIN_TAIL_TURNS = 2
PRIOR_W = 0.35
POST_DEUCE_LET_SEP = 5.5
POST_DEUCE_LET_BALL_CONF = 0.72
POST_DEUCE_LET_POSE = 0.62


def mmss(t):
    t = max(0.0, float(t))
    return f"{int(t // 60):02d}:{t % 60:04.1f}"


# ==============================================================================
# Pose Series & Serve Scoring (Resolution-Aware, Player-Agnostic)
# ==============================================================================
def build_states(team_l, team_r, order_idx):
    L0, L1 = team_l
    R0, R1 = team_r
    if order_idx == 0:
        return [
            (L0, R0, "L", L0, R0, L1, R1),
            (R0, L1, "R", L1, R0, R1, L0),
            (L1, R1, "L", L1, R1, L0, R0),
            (R1, L0, "R", L0, R1, R0, L1),
        ]
    return [
        (L0, R1, "L", L0, R1, L1, R0),
        (R1, L1, "R", L1, R1, R0, L0),
        (L1, R0, "L", L1, R0, L0, R1),
        (R0, L0, "R", L0, R0, R1, L1),
    ]


def infer_initial_teams(frames, net_x=640.0):
    """Infer (team_l, team_r) from early frames if not stored in track JSON."""
    xs = {}
    n_check = max(10, min(len(frames), int(len(frames) * 0.25)))
    for fr in frames[:n_check]:
        for p, d in fr.get("p", {}).items():
            if d is None:
                continue
            x1, _, x2, _ = d["box"]
            xs.setdefault(p, []).append(0.5 * (x1 + x2))
    med = {p: float(np.median(v)) for p, v in xs.items() if v}
    left = sorted([p for p, x in med.items() if x < net_x])
    right = sorted([p for p, x in med.items() if x >= net_x])
    if len(left) != 2 or len(right) != 2:
        ordered = [p for p, _ in sorted(med.items(), key=lambda kv: kv[1])]
        left, right = ordered[:2], ordered[2:4]
    return left, right


def extract_series(frames, times, players):
    N = len(frames)
    S = {}
    for player in players:
        cx = np.full(N, np.nan)
        y2 = np.full(N, np.nan)
        w = np.full(N, np.nan)
        h = np.full(N, np.nan)
        tx = np.full(N, np.nan)
        ty = np.full(N, np.nan)
        lw = np.full((N, 2), np.nan)
        rw = np.full((N, 2), np.nan)
        lean = np.full(N, np.nan)
        aspect = np.full(N, np.nan)
        present = np.zeros(N, dtype=bool)
        for i, fr in enumerate(frames):
            d = fr["p"].get(player)
            if d is None:
                continue
            present[i] = True
            x1, y1, x2, yb = d["box"]
            bw, bh = max(1.0, x2 - x1), max(1.0, yb - y1)
            cx[i] = 0.5 * (x1 + x2)
            y2[i] = yb
            w[i] = bw
            h[i] = bh
            aspect[i] = bw / bh
            k = np.array(d["kpts"], dtype=np.float64)
            shs = [k[j, :2] for j in (5, 6) if k[j, 2] > 0.25]
            hps = [k[j, :2] for j in (11, 12) if k[j, 2] > 0.25]
            if shs and hps:
                sm = np.mean(shs, axis=0)
                hm = np.mean(hps, axis=0)
                tx[i], ty[i] = 0.5 * (sm[0] + hm[0]), 0.5 * (sm[1] + hm[1])
                dy = max(8.0, hm[1] - sm[1])
                lean[i] = abs(sm[0] - hm[0]) / dy
            else:
                tx[i], ty[i] = cx[i], y1 + 0.35 * bh
            if k[9, 2] > 0.20:
                lw[i] = k[9, :2]
            if k[10, 2] > 0.20:
                rw[i] = k[10, :2]
        S[player] = {
            "cx": cx, "y2": y2, "w": w, "h": h, "tx": tx, "ty": ty,
            "lw": lw, "rw": rw, "lean": lean, "aspect": aspect, "present": present,
        }

    def speed_1d(x, y):
        v = np.full(N, np.nan)
        for i in range(1, N):
            if not np.isnan(x[i]) and not np.isnan(x[i - 1]):
                v[i] = math.hypot(x[i] - x[i - 1], y[i] - y[i - 1]) / max(times[i] - times[i - 1], 1e-3)
            elif i >= 2 and not np.isnan(x[i]) and not np.isnan(x[i - 2]):
                v[i] = math.hypot(x[i] - x[i - 2], y[i] - y[i - 2]) / max(times[i] - times[i - 2], 1e-3)
        return v

    torso_spd = {p: np.nan_to_num(speed_1d(S[p]["tx"], S[p]["ty"]), nan=0.0) for p in players}
    wrist_spd = {}
    for p in players:
        s = S[p]
        vl = speed_1d(s["lw"][:, 0] - s["tx"], s["lw"][:, 1] - s["ty"])
        vr = speed_1d(s["rw"][:, 0] - s["tx"], s["rw"][:, 1] - s["ty"])
        vla = speed_1d(s["lw"][:, 0], s["lw"][:, 1])
        vra = speed_1d(s["rw"][:, 0], s["rw"][:, 1])
        out = np.zeros(N)
        for i in range(N):
            vals = [val for val in (vl[i], vr[i], 0.7 * vla[i], 0.7 * vra[i]) if not np.isnan(val)]
            out[i] = max(vals) if vals else 0.0
        wrist_spd[p] = out
    return S, torso_spd, wrist_spd


def _geom_table_x(geom, scale_x=1.0):
    if geom is not None:
        if "table_box" in geom and geom["table_box"] is not None:
            return float(geom["table_box"][0]), float(geom["table_box"][2])
        if "table_x1" in geom and "table_x2" in geom:
            return float(geom["table_x1"]), float(geom["table_x2"])
        if "x1" in geom and "x2" in geom:
            return float(geom["x1"]), float(geom["x2"])
    return 440.0 * scale_x, 960.0 * scale_x


def crouch_score(S, p, i):
    vals = []
    for j in range(max(0, i - 2), i + 1):
        if not S[p]["present"][j]:
            continue
        sc, w_sum = 0.0, 0.0
        if not np.isnan(S[p]["lean"][j]):
            sc += 0.65 * np.clip((S[p]["lean"][j] - 0.14) / 0.36, 0.0, 1.0)
            w_sum += 0.65
        if not np.isnan(S[p]["aspect"][j]):
            sc += 0.35 * np.clip((S[p]["aspect"][j] - 0.30) / 0.22, 0.0, 1.0)
            w_sum += 0.35
        if w_sum > 0:
            vals.append(sc / w_sum)
    return float(np.mean(vals)) if vals else 0.35


def compute_serve_scores(S, torso_spd, wrist_spd, times, turn, scale_x=1.0, scale_y=1.0, geom=None):
    N = len(times)
    srv, rcv = turn["server"], turn["receiver"]
    sp, rp = turn["srv_partner"], turn["rcv_partner"]
    side = turn["side"]
    i0, i1 = max(0, turn["i_start"]), min(N - 1, turn["i_end"])
    scores = np.zeros(N, dtype=np.float64)
    details = {}

    if geom is not None:
        tx1, tx2 = _geom_table_x(geom, scale_x=scale_x)
        wt = max(1.0, float(tx2 - tx1))
        ln_x1_hi, ln_x2_hi = tx1 - 0.45 * wt, tx1 + 0.15 * wt
        ln_x1_lo, ln_x2_lo = tx1 - 0.52 * wt, tx1 + 0.22 * wt
        rf_x1_hi, rf_x2_hi = tx2 - 0.30 * wt, tx2 + 0.26 * wt
        rf_x1_lo, rf_x2_lo = tx2 - 0.38 * wt, tx2 + 0.34 * wt
    else:
        ln_x1_hi, ln_x2_hi = 200.0 * scale_x, 510.0 * scale_x
        ln_x1_lo, ln_x2_lo = 150.0 * scale_x, 550.0 * scale_x
        rf_x1_hi, rf_x2_hi = 800.0 * scale_x, 1080.0 * scale_x
        rf_x1_lo, rf_x2_lo = 760.0 * scale_x, 1140.0 * scale_x

    def in_ln(p, idx):
        if not S[p]["present"][idx]:
            return 0.0
        cx = S[p]["cx"][idx]
        y2 = S[p]["y2"][idx] / scale_y
        if ln_x1_hi <= cx <= ln_x2_hi and 560 <= y2 <= 720:
            return 1.0
        if ln_x1_lo <= cx <= ln_x2_lo and 535 <= y2 <= 720:
            return 0.5
        return 0.0

    def in_rf(p, idx):
        if not S[p]["present"][idx]:
            return 0.0
        cx = S[p]["cx"][idx]
        y2 = S[p]["y2"][idx] / scale_y
        if rf_x1_hi <= cx <= rf_x2_hi and 425 <= y2 <= 575:
            return 1.0
        if rf_x1_lo <= cx <= rf_x2_lo and 415 <= y2 <= 595:
            return 0.5
        return 0.0

    sp_scale = 0.5 * (scale_x + scale_y)

    for i in range(i0, i1 + 1):
        f_srv = in_ln(srv, i) if side == "L" else in_rf(srv, i)
        f_rcv = in_rf(rcv, i) if side == "L" else in_ln(rcv, i)
        if f_srv == 0.0:
            f_srv = max([in_ln(srv, j) if side == "L" else in_rf(srv, j)
                         for j in (i - 1, i + 1) if 0 <= j < N] + [0.0]) * 0.85
        if f_rcv == 0.0:
            f_rcv = max([in_rf(rcv, j) if side == "L" else in_ln(rcv, j)
                         for j in (i - 1, i + 1) if 0 <= j < N] + [0.0]) * 0.85
        if f_srv < 0.4 or f_rcv < 0.4:
            continue

        formation = 0.5 * (f_srv + f_rcv)
        pre_sl = slice(max(0, i - 5), max(1, i))
        srv_pre_v = float(np.median(torso_spd[srv][pre_sl])) / sp_scale
        rcv_pre_v = float(np.median(torso_spd[rcv][pre_sl])) / sp_scale
        sp_pre_v = (float(np.median(torso_spd[sp][pre_sl])) / sp_scale) if np.any(S[sp]["present"][pre_sl]) else 30.0
        rp_pre_v = (float(np.median(torso_spd[rp][pre_sl])) / sp_scale) if np.any(S[rp]["present"][pre_sl]) else 30.0
        max_non_srv_v = max(rcv_pre_v, 0.85 * sp_pre_v, 0.85 * rp_pre_v)
        all4_calm = (
            0.35 * math.exp(-srv_pre_v / 55.0)
            + 0.35 * math.exp(-rcv_pre_v / 45.0)
            + 0.30 * math.exp(-max_non_srv_v / 60.0)
        )
        c_rcv = crouch_score(S, rcv, i)
        c_rp = crouch_score(S, rp, i)
        c_srv = crouch_score(S, srv, i)
        crouch = 0.50 * c_rcv + 0.20 * c_rp + 0.30 * c_srv

        w_sl = slice(max(0, i - 1), min(N, i + 3))
        srv_imp = min(1.0, (float(np.max(wrist_spd[srv][w_sl])) / sp_scale) / 210.0)

        react_sl = slice(min(N - 1, i + 2), min(N, i + 10))
        rcv_react_v = (float(np.max(torso_spd[rcv][react_sl])) / sp_scale) if i + 2 < N else 0.0
        rcv_react_w = (float(np.max(wrist_spd[rcv][react_sl])) / sp_scale) if i + 2 < N else 0.0
        rally_sl = slice(min(N - 1, i + 3), min(N, i + 12))
        rally_act = max(
            (float(np.percentile(torso_spd[rcv][rally_sl], 75)) / sp_scale) if i + 3 < N else 0.0,
            (float(np.percentile(torso_spd[srv][rally_sl], 75)) / sp_scale) if i + 3 < N else 0.0,
        )
        react = (
            0.45 * min(1.0, rcv_react_v / 150.0)
            + 0.30 * min(1.0, rcv_react_w / 220.0)
            + 0.25 * min(1.0, rally_act / 100.0)
        )
        calm_to_react = (
            1.0 if (rcv_pre_v < 50.0 and rcv_react_v > rcv_pre_v + 30.0)
            else (0.75 if rcv_react_v > rcv_pre_v + 15.0 else 0.45)
        )
        base = 0.28 * all4_calm + 0.26 * crouch + 0.18 * srv_imp + 0.28 * react
        score = formation * base * (0.75 + 0.25 * calm_to_react)
        if c_rcv < 0.18 and c_rp < 0.22:
            score *= 0.45
        if c_srv < 0.15:
            score *= 0.72
        scores[i] = score
        details[i] = {
            "formation": round(formation, 3),
            "all4_calm": round(all4_calm, 3),
            "crouch": round(crouch, 3),
            "srv_imp": round(srv_imp, 3),
            "react": round(react, 3),
        }
    return scores, details


def find_peaks(scores, fps, i0, i1, min_sep_sec=5.0, thresh=0.45):
    min_sep_f = int(round(min_sep_sec * fps))
    cands = []
    for i in range(i0, i1 + 1):
        if scores[i] < thresh:
            continue
        lo, hi = max(i0, i - 3), min(i1, i + 3)
        if scores[i] >= np.max(scores[lo:hi + 1]) - 1e-9:
            cands.append((float(scores[i]), i))
    cands.sort(reverse=True)
    picked = []
    for sc, idx in cands:
        if all(abs(idx - p_idx) >= min_sep_f for _, p_idx in picked):
            picked.append((sc, idx))
    picked.sort(key=lambda x: x[1])
    return picked


# ==============================================================================
# Stage 1: Unconstrained Diagonal Stance Segmentation
# ==============================================================================
def stance_emissions(S, team_l, team_r, scale_y=1.0):
    N = len(S[team_l[0]]["cx"])
    states = []
    for oi in (0, 1):
        for st in build_states(team_l, team_r, oi):
            states.append(st)
    L0, L1 = team_l
    R0, R1 = team_r
    E = np.zeros((N, len(states)))
    for i in range(N):
        p0, p1 = S[L0]["present"][i], S[L1]["present"][i]
        ln = {L0: 0.0, L1: 0.0}
        if p0 and p1:
            y0, y1 = S[L0]["y2"][i] / scale_y, S[L1]["y2"][i] / scale_y
            diff = np.clip((y0 - y1) / 80.0, -1.5, 1.5)
            if max(y0, y1) < 550.0:
                diff *= 0.2
            ln[L0], ln[L1] = diff, -diff
        elif p0:
            val = np.clip((S[L0]["y2"][i] / scale_y - 570.0) / 50.0, -1.0, 1.3)
            ln[L0], ln[L1] = val, -0.8 * val
        elif p1:
            val = np.clip((S[L1]["y2"][i] / scale_y - 570.0) / 50.0, -1.0, 1.3)
            ln[L1], ln[L0] = val, -0.8 * val

        q0, q1 = S[R0]["present"][i], S[R1]["present"][i]
        rf = {R0: 0.0, R1: 0.0}
        if q0 and q1:
            y0, y1 = S[R0]["y2"][i] / scale_y, S[R1]["y2"][i] / scale_y
            diff = np.clip((y1 - y0) / 60.0, -1.5, 1.5)
            if min(y0, y1) > 550.0:
                diff *= 0.15
            rf[R0], rf[R1] = diff, -diff
        elif q0:
            rf[R0] = np.clip((550.0 - S[R0]["y2"][i] / scale_y) / 50.0, -1.0, 1.0)
        elif q1:
            rf[R1] = np.clip((550.0 - S[R1]["y2"][i] / scale_y) / 50.0, -1.0, 1.0)

        for s_idx, st in enumerate(states):
            E[i, s_idx] = ln[st[3]] + rf[st[4]]

    diags = []
    for st in states:
        d = (st[3], st[4])
        if d not in diags:
            diags.append(d)
    ED = np.stack([
        E[:, [idx for idx, st in enumerate(states) if (st[3], st[4]) == d][0]]
        for d in diags
    ], axis=1)
    return diags, ED


def free_segments(E, fps, pen=18.0, min_dwell_sec=5.0):
    """Unconstrained segment DP over the 4 diagonal stance states."""
    N, K = E.shape
    md = int(round(min_dwell_sec * fps))
    NEG = -1e18
    pref = np.vstack([np.zeros(K), np.cumsum(E, axis=0)])
    dp = np.full((N + 1, K), NEG)
    bp_s = np.zeros((N + 1, K), int)
    bp_p = np.full((N + 1, K), -1, int)
    for t in range(1, N + 1):
        for k in range(K):
            bestv = pref[t, k]
            bs = 0
            bprev = -1
            s_hi = t - 1 if t == N else t - md
            for s in range(1, max(1, s_hi + 1)):
                vals = dp[s].copy()
                vals[k] = NEG
                j = int(np.argmax(vals))
                v = vals[j] - pen + pref[t, k] - pref[s, k]
                if v > bestv:
                    bestv = v
                    bs = s
                    bprev = j
            dp[t, k] = bestv
            bp_s[t, k] = bs
            bp_p[t, k] = bprev
    k = int(np.argmax(dp[N]))
    t = N
    segs = []
    while t > 0:
        s = bp_s[t, k]
        segs.append([s, t, k])
        p = bp_p[t, k]
        t = s
        k = p
    return segs[::-1]


def merge_aba_flickers(segs, times, max_flicker_sec=7.0):
    """Absorb brief <7s ABA flickers whose neighbors share the same diagonal & swap side."""
    changed = True
    segs = [list(x) for x in segs]
    while changed and len(segs) > 1:
        changed = False
        for i in range(1, len(segs) - 1):
            s, t, d, post = segs[i]
            dur = times[t - 1] - times[s]
            a, c = segs[i - 1], segs[i + 1]
            if dur < max_flicker_sec and a[2] == c[2] and a[3] == c[3] == post:
                segs[i - 1:i + 2] = [[a[0], c[1], a[2], a[3]]]
                changed = True
                break
    return [tuple(x) for x in segs]


# ==============================================================================
# Stage 2: Fast Classical Ball-Flight & Table-Bounce Verification
# ==============================================================================
_WORKER_CTX = None
_WORKER_VIDEO = None
_WORKER_DUR = 0.0


def _init_ball_worker(video_path, video_meta, geom):
    global _WORKER_CTX, _WORKER_VIDEO, _WORKER_DUR
    _WORKER_VIDEO = video_path
    _WORKER_DUR = float(video_meta["duration_sec"])
    _WORKER_CTX = tbt.TrackerContext(video_meta["width"], video_meta["height"], video_meta["fps"], geom)


def _verify_one_candidate(job):
    """Verify a single pose candidate t_cand via classical ball tracking on a short clip."""
    cand_id, t_cand = job
    ctx = _WORKER_CTX
    video_path = _WORKER_VIDEO

    pre_sec = 0.35
    post_sec = 1.55
    t0 = max(0.0, t_cand - pre_sec)
    t1 = min(_WORKER_DUR, t_cand + post_sec)
    frames, times, fps, _ = tbt.extract_clip(video_path, t0, t1, ctx=ctx)

    empty = {
        "cand_id": cand_id,
        "has_shot": False,
        "ball_dir": 0,           # +1 = L->R (L serves), -1 = R->L (R serves), 0 = unknown
        "ball_conf": 0.0,
        "shot_score": 0.0,
        "crosses_net": False,
        "n_obs": 0,
        "span_x_norm": 0.0,
        "vx_abs": 0.0,
        "n_bounces": 0,
        "has_srv_bounce": False,
        "has_rcv_bounce": False,
        "has_double_bounce": False,
        "has_return": False,
        "t_net_rel": None,
        "t_start_rel": None,
        "n_shots_lr": 0,
        "n_shots_rl": 0,
    }
    if len(frames) < 10:
        return empty

    cands = tbt.detect_ball_candidates(ctx, frames)
    n_f = len(frames)
    shots_lr = tbt.extract_unidirectional_shots(ctx, cands, times, +1, 0, n_f - 1)
    shots_rl = tbt.extract_unidirectional_shots(ctx, cands, times, -1, 0, n_f - 1)
    all_shots = shots_lr + shots_rl
    if not all_shots:
        return empty

    table_w = max(1.0, float(ctx.TX2 - ctx.TX1))

    # Evaluate each shot as a potential serve starting near t_cand
    evaluated = []
    for sh in all_shots:
        t_start_abs = float(times[int(sh["t_start"])])
        t_end_abs = float(times[min(n_f - 1, int(sh["t_end"]))])
        t_net_idx = max(0, min(n_f - 1, int(round(sh["t_net"]))))
        t_net_abs = float(times[t_net_idx])
        t_start_rel = t_start_abs - t_cand
        t_net_rel = t_net_abs - t_cand

        # Must occur in the serve window around t_cand
        if t_net_rel < -0.20 or t_net_rel > 1.25:
            continue
        if t_start_rel > 0.90:
            continue

        b_fs = tbt.find_shot_bounces(ctx, sh, cands, is_serve=True)
        has_srv_b = False
        has_rcv_b = False
        p_map = {t: i for (t, i, _) in sh["path"]}
        for bf in b_fs:
            if bf in p_map:
                bx = cands[bf][p_map[bf]]["x"]
                if sh["dir_x"] > 0:
                    if bx < ctx.NET_X + ctx.NET_M10:
                        has_srv_b = True
                    else:
                        has_rcv_b = True
                else:
                    if bx > ctx.NET_X - ctx.NET_M10:
                        has_srv_b = True
                    else:
                        has_rcv_b = True

        span_x = abs(sh["x_end"] - sh["x_start"])
        span_x_norm = span_x / table_w
        dt_sec = max(1e-3, t_end_abs - t_start_abs)
        vx_abs = (span_x / dt_sec) / max(1e-3, ctx.scale_px)  # normalized px/sec at 720p

        # Check for an opposite-direction return shot after this shot crosses the net
        opp_shots = shots_rl if sh["dir_x"] > 0 else shots_lr
        has_return = False
        for osh in opp_shots:
            o_net_idx = max(0, min(n_f - 1, int(round(osh["t_net"]))))
            o_net_abs = float(times[o_net_idx])
            dt_ret = o_net_abs - t_net_abs
            if 0.20 <= dt_ret <= 1.35 and (osh["crosses_net"] or osh["score"] >= 10.0):
                has_return = True
                break

        # Compute serve-likeness confidence in [0, 1]
        conf = 0.0
        if sh["crosses_net"]:
            conf += 0.34
        elif span_x_norm >= 0.35:
            conf += 0.16
        conf += 0.22 * min(1.0, max(0.0, (sh["score"] - 8.0) / 18.0))
        if has_srv_b and has_rcv_b:
            conf += 0.26
        elif has_srv_b or has_rcv_b:
            conf += 0.14
        if has_return:
            conf += 0.24
        if sh["n_obs"] >= 8:
            conf += 0.06
        # Penalize shots that start too late (likely a return, not the serve)
        if t_net_rel > 0.85:
            conf -= 0.12
        # Penalize very slow / short non-serve lob passes if there is no return & no double bounce
        if (not has_return) and (not (has_srv_b and has_rcv_b)) and vx_abs < 320.0:
            conf -= 0.22
        conf = float(np.clip(conf, 0.0, 1.0))

        evaluated.append({
            "sh": sh,
            "conf": conf,
            "t_net_rel": t_net_rel,
            "t_start_rel": t_start_rel,
            "span_x_norm": span_x_norm,
            "vx_abs": vx_abs,
            "n_bounces": len(b_fs),
            "has_srv_bounce": has_srv_b,
            "has_rcv_bounce": has_rcv_b,
            "has_double_bounce": bool(has_srv_b and has_rcv_b),
            "has_return": has_return,
        })

    if not evaluated:
        empty["n_shots_lr"] = len(shots_lr)
        empty["n_shots_rl"] = len(shots_rl)
        return empty

    # Prefer the earliest strong serve shot (so we pick the serve, not the return!)
    # If an earlier shot has conf >= 0.45 and crosses_net, prefer it over a later shot
    # that starts >= 0.35s later.
    evaluated.sort(key=lambda e: e["t_net_rel"])
    best = evaluated[0]
    for e in evaluated[1:]:
        # Only replace best with a later shot if best is weak or e is much stronger
        # AND not clearly a return of best (opposite dir >= 0.25s later).
        is_opp_return = (
            e["sh"]["dir_x"] != best["sh"]["dir_x"]
            and (e["t_net_rel"] - best["t_net_rel"]) >= 0.22
            and best["conf"] >= 0.45
        )
        if is_opp_return:
            continue
        if e["conf"] > best["conf"] + 0.08 or (best["conf"] < 0.45 and e["conf"] > best["conf"]):
            best = e

    sh = best["sh"]
    return {
        "cand_id": cand_id,
        "has_shot": True,
        "ball_dir": int(sh["dir_x"]),
        "ball_conf": round(best["conf"], 3),
        "shot_score": round(float(sh["score"]), 2),
        "crosses_net": bool(sh["crosses_net"]),
        "n_obs": int(sh["n_obs"]),
        "span_x_norm": round(best["span_x_norm"], 3),
        "vx_abs": round(best["vx_abs"], 1),
        "n_bounces": int(best["n_bounces"]),
        "has_srv_bounce": bool(best["has_srv_bounce"]),
        "has_rcv_bounce": bool(best["has_rcv_bounce"]),
        "has_double_bounce": bool(best["has_double_bounce"]),
        "has_return": bool(best["has_return"]),
        "t_net_rel": round(best["t_net_rel"], 3),
        "t_start_rel": round(best["t_start_rel"], 3),
        "n_shots_lr": len(shots_lr),
        "n_shots_rl": len(shots_rl),
    }


def verify_candidates_batch(video_path, video_meta, geom, jobs, workers=6):
    if not jobs:
        return {}
    n_workers = max(1, min(workers, len(jobs)))
    if n_workers == 1:
        _init_ball_worker(video_path, video_meta, geom)
        res = [_verify_one_candidate(j) for j in jobs]
    else:
        with mp.Pool(
            processes=n_workers,
            initializer=_init_ball_worker,
            initargs=(video_path, video_meta, geom),
        ) as pool:
            res = pool.map(_verify_one_candidate, jobs)
    return {r["cand_id"]: r for r in res}


# ==============================================================================
# Stage 2b: Serve Acceptance & Ball-Locked Direction DP
# ==============================================================================
def det_at(det, i):
    for j in (i, i - 1, i + 1, i - 2, i + 2):
        if j in det:
            return det[j]
    return {}


def gather_segment_candidates(S, ts, ws, times, fps, s, e, ln, rf, team_l, team_r, scale_x=1.0, scale_y=1.0, geom=None):
    ds = {}
    for srv, rcv, side in ((ln, rf, "L"), (rf, ln, "R")):
        sp = [p for p in team_l if p != (srv if side == "L" else rcv)][0]
        rp = [p for p in team_r if p != (rcv if side == "L" else srv)][0]
        turn = dict(server=srv, receiver=rcv, side=side, srv_partner=sp, rcv_partner=rp, i_start=s, i_end=e - 1)
        sc, det = compute_serve_scores(S, ts, ws, times, turn, scale_x=scale_x, scale_y=scale_y, geom=geom)
        ds[side] = dict(server=srv, receiver=rcv, sc=sc, det=det)

    raw = []
    for side in ("L", "R"):
        for p, i in find_peaks(ds[side]["sc"], fps, s, e - 1, min_sep_sec=NMS_SEC, thresh=POSE_PREFILTER_THRESH):
            raw.append(dict(i=int(i), t=float(times[i]), side_peak=side, peak=float(p)))
    raw.sort(key=lambda c: -c["peak"])
    kept = []
    for c in raw:
        if all(abs(c["t"] - k["t"]) >= NMS_SEC for k in kept):
            kept.append(c)
    kept.sort(key=lambda c: c["t"])

    for c in kept:
        i = c["i"]
        c["score_L"] = float(max(ds["L"]["sc"][max(s, i - 2):min(e, i + 3)]))
        c["score_R"] = float(max(ds["R"]["sc"][max(s, i - 2):min(e, i + 3)]))
        c["pose_score"] = max(c["score_L"], c["score_R"])
        side = "L" if c["score_L"] >= c["score_R"] else "R"
        d = det_at(ds[side]["det"], i)
        c["crouch"] = float(d.get("crouch", 0.0))
        c["calm"] = float(d.get("all4_calm", 0.0))
        c["pose_side"] = side
    return kept


def decide_acceptance(cand, seg_t_start=0.0, seg_t_end=1e9, game_t_start=None):
    """Combine pose score + ball verification into a clean accept/reject decision (shared singles & doubles)."""
    ps = cand["pose_score"]
    cr = cand["crouch"]
    calm = float(cand.get("calm", 1.0))
    b = cand["ball"]
    bc = b["ball_conf"]
    has_ret = b["has_return"]
    has_db = b["has_double_bounce"]

    # Opening-of-game ready-stance gate (eliminates between-game walk-in ghosts)
    if game_t_start is not None and (cand["t"] - game_t_start) < GAME_START_GATE_SEC:
        if ps < GAME_START_POSE_MIN or calm < GAME_START_CALM_MIN:
            return False, "rejected_game_start"

    # Reject weak segment-boundary peaks (bleed-over from previous/next rally)
    near_edge = (cand["t"] - seg_t_start <= BOUNDARY_MARGIN_SEC) or (seg_t_end - cand["t"] <= BOUNDARY_MARGIN_SEC)
    if near_edge and ps < BOUNDARY_POSE_MIN:
        return False, "rejected_edge"

    # Case 1: Ball-verified serve (double-bounce, rally return, or clear net-crossing ball flight)
    if ps >= POSE_MIN_WITH_BALL and cr >= CROUCH_MIN_WITH_BALL and bc >= BALL_CONF_ANY:
        # Guard against slow paddle passes with no return & no double bounce & low crouch
        if (not has_ret) and (not has_db) and cr < 0.22 and b["vx_abs"] < 350.0:
            return False, "rejected_pass"
        # Stricter DB=0 weak-ball gate: without double-bounce and without strong ball_conf,
        # require higher pose score to exclude end-of-rally pickup/return ghosts
        if (not has_db) and (bc < BALL_CONF_STRONG) and (ps < POSE_MIN_NODB_WEAK_BALL):
            return False, "rejected_nodb_weak"
        kind = "ball_strong" if (bc >= BALL_CONF_STRONG or has_db or has_ret) else "ball_med"
        return True, kind

    # Case 2: Strong ball double-bounce/return rescues slightly lower-crouch real serves
    # (e.g. fast upright serve like G5 post-swap Ike cr=0.14)
    if ps >= 0.66 and bc >= BALL_CONF_STRONG and (has_db or has_ret) and cr >= 0.13:
        return True, "ball_strong_lowcr"

    # Case 3: Pose-only fallback when ball was completely occluded/missed by classical tracker
    if ps >= POSE_STRONG_FALLBACK and cr >= CROUCH_MIN_FALLBACK:
        return True, "pose_fallback"

    return False, "rejected"


def nms_serves_calm_first(items):
    """Universal Calm-Start-First NMS + mid-rally continuation suppression.

    items: list of (seg_idx, cand_dict) for accepted candidates in one game.
    Physics: a true serve begins from a calm ready stance BEFORE the rally ball flies;
    a later high-motion hit within 4-6.5s with flying-ball signal is a mid-rally continuation
    and MUST NEVER overwrite an earlier calm strong serve.
    """
    ordered = sorted(items, key=lambda x: x[1]["t"])
    kept = []  # list of [seg_idx, cand_dict]

    def is_calm_strong(c):
        return (c["pose_score"] >= CALM_STRONG_POSE) and (float(c.get("calm", 1.0)) >= CALM_STRONG_CALM)

    def prio(c):
        return c["pose_score"] + 0.35 * c["ball"]["ball_conf"]

    for si, c in ordered:
        c_cs = is_calm_strong(c)
        c_mod_nodb = (c["pose_score"] < 0.66) and (not c["ball"]["has_double_bounce"])
        replaced = False
        dropped = False
        for idx_k in range(len(kept) - 1, -1, -1):
            ksi, k = kept[idx_k]
            dt = c["t"] - k["t"]
            if dt > max(NMS_SEC, WEAK_NMS_SEC, CONTINUATION_NMS_SEC):
                break
            k_cs = is_calm_strong(k)
            if k_cs and (not c_cs) and (not c["ball"]["has_double_bounce"]):
                min_sep = CONTINUATION_NMS_SEC
            elif c_mod_nodb and (si == ksi):
                min_sep = WEAK_NMS_SEC
            else:
                min_sep = NMS_SEC
            if dt < min_sep:
                # Calm-Start-First protection: earlier calm strong serve ALWAYS beats later continuation
                if k_cs:
                    c["accepted"] = False
                    c["accept_kind"] = "rejected_continuation_nms"
                    dropped = True
                    break
                # Otherwise, compare combined priority (e.g. weak pre-serve fidget vs real serve)
                if prio(c) > prio(k):
                    k["accepted"] = False
                    k["accept_kind"] = "rejected_cross_nms"
                    kept[idx_k] = [si, c]
                    replaced = True
                    break
                else:
                    c["accepted"] = False
                    c["accept_kind"] = "rejected_cross_nms"
                    dropped = True
                    break
        if (not dropped) and (not replaced):
            kept.append([si, c])
    return [c for _, c in kept]


SWAP_ANCHOR_BONUS = 2.2        # ITTF 5th-game 5-pt swap server continuity prior


def assign_directions_v4(segs, anchor_idx=None, anchor_side=None):
    """DP over stance segments: lock L/R serving end using ball_dir (primary) + pose + weak alt prior."""
    n = len(segs)
    if n == 0:
        return []
    NEG = -1e18
    dp = np.full((n, 2), NEG)
    bp = np.zeros((n, 2), int)

    def emis(seg, d):
        side = "L" if d == 0 else "R"
        target_dir = +1 if d == 0 else -1
        acc = [c for c in seg["events"] if c["accepted"]]
        if not acc:
            return 0.0
        pose_ev = POSE_DIR_W * float(np.mean([c[f"score_{side}"] for c in acc]))
        # ONLY double-bounce shots vote on ball_dir (94%+ exact serve direction;
        # non-DB shots are ~50% return shots flying in the opposite direction).
        ball_ev = 0.0
        n_db = 0
        for c in acc:
            b = c["ball"]
            if b["has_double_bounce"] and b["ball_dir"] != 0 and c["pose_score"] >= 0.66:
                n_db += 1
                ball_ev += BALL_DB_DIR_W if (b["ball_dir"] == target_dir) else -BALL_DB_DIR_W
        if n_db > 0:
            ball_ev /= n_db
        bonus = 0.0
        if anchor_idx is not None and anchor_side is not None and seg is segs[anchor_idx]:
            bonus = SWAP_ANCHOR_BONUS if side == anchor_side else -SWAP_ANCHOR_BONUS
        return pose_ev + ball_ev + bonus

    def alt(seg_prev, seg, dprev, d):
        w = 1.0 if (seg_prev["n_acc"] > 0 and seg["n_acc"] > 0) else EMPTY_SEG_FACTOR
        if dprev != d:
            return ALT_BONUS * w
        return -SKIP_SAME_END_PEN * w

    for d in (0, 1):
        dp[0, d] = emis(segs[0], d)
    for k in range(1, n):
        for d in (0, 1):
            for dprev in (0, 1):
                v = dp[k - 1, dprev] + alt(segs[k - 1], segs[k], dprev, d) + emis(segs[k], d)
                if v > dp[k, d]:
                    dp[k, d] = v
                    bp[k, d] = dprev

    d = int(np.argmax(dp[n - 1]))
    path = [d]
    for k in range(n - 1, 0, -1):
        d = int(bp[k, d])
        path.append(d)
    return ["L" if x == 0 else "R" for x in path[::-1]]


# ==============================================================================
# Stage 3: Per-Game Offline Deuce Change-Point Split & Two-Phase Calibration
# ==============================================================================
def p_of(table, c):
    return table.get(c, 0.005)


def cum_prior_ll(c_before):
    mu, sd = 20.8, 2.2
    return -0.5 * ((c_before - mu) / sd) ** 2


def build_runs(events):
    runs = []
    for ev in events:
        if runs and runs[-1]["server"] == ev["server"] and runs[-1]["seg"] == ev["seg"]:
            r = runs[-1]
            r["count"] += 1
            r["t_last"] = ev["t"]
            r["events"].append(ev)
        else:
            runs.append({
                "server": ev["server"],
                "side": ev["side"],
                "receiver": ev["receiver"],
                "seg": ev["seg"],
                "count": 1,
                "t_first": ev["t"],
                "t_last": ev["t"],
                "events": [ev],
            })
    return runs


def detect_deuce(runs, asr_deuce_anchor=None):
    n = len(runs)
    counts = [r["count"] for r in runs]
    ll_nodeuce = sum(math.log(p_of(REG_P, c)) for c in counts)
    best = None
    table = []
    for k in range(1, n - MIN_TAIL_TURNS + 1):
        tail = counts[k:]
        if len(tail) < MIN_TAIL_TURNS:
            continue
        ll = sum(math.log(p_of(REG_P, c)) for c in counts[:k]) + sum(math.log(p_of(DEU_P, c)) for c in tail)
        c_before = sum(counts[:k])
        prior = PRIOR_W * cum_prior_ll(c_before)
        frac1 = sum(1 for c in tail if c == 1) / len(tail)
        rec = dict(k=k, ll=ll, prior=prior, total=ll + prior, tail_len=len(tail), frac1=round(frac1, 2), c_before=c_before)
        table.append(rec)
        if frac1 < 0.75:
            continue
        if best is None or rec["total"] > best["total"]:
            best = rec

    res = {"ll_no_deuce": round(ll_nodeuce, 2)}
    if best is not None and best["ll"] > ll_nodeuce:
        k = best["k"]
        res.update(
            deuce=True,
            turn_k=k + 1,
            turn_idx0=k,
            t_onset=runs[k]["t_first"],
            tail_len=best["tail_len"],
            ll_best=round(best["ll"], 2),
            gain=round(best["ll"] - ll_nodeuce, 2),
            serves_before=best["c_before"],
        )
    else:
        res.update(deuce=False, turn_idx0=n)

    if asr_deuce_anchor is not None:
        ks = [j for j, r in enumerate(runs) if r["t_first"] >= asr_deuce_anchor - 3.0]
        if ks:
            res.update(
                asr_override=True,
                deuce=True,
                turn_k=ks[0] + 1,
                turn_idx0=ks[0],
                t_onset=runs[ks[0]]["t_first"],
            )
    res["candidates"] = [
        dict(turn=r["k"] + 1, total=round(r["total"], 2), ll=round(r["ll"], 2),
             tail_len=r["tail_len"], frac1=r["frac1"], c_before=r["c_before"])
        for r in sorted(table, key=lambda r: -r["total"])[:4]
    ]
    return res


def calibrate_two_phase(runs, deuce_info):
    """Two-phase calibration after Deuce split:
      - Pre-Deuce (idx < k*): keep all verified serves (baseline 2, tolerating 3 lets & 0 skips).
        Never blindly backfill fake serves. If >2 serves and one is pose-only fallback (no ball),
        prune unconfirmed extras above 2.
      - Post-Deuce (idx >= k*): baseline 1 serve/turn. Only keep a 2nd serve if it is >= 5.5s away
        AND strongly ball-confirmed (genuine let).
    """
    k_star = deuce_info["turn_idx0"] if deuce_info["deuce"] else len(runs)
    final_events = []
    pruned = []

    for idx, r in enumerate(runs):
        evs = list(r["events"])
        phase = "post_deuce" if idx >= k_star else "pre_deuce"
        if phase == "pre_deuce":
            if len(evs) > 2:
                # Keep all ball-confirmed serves; prune weak pose-only extras above 2
                ball_ok = [e for e in evs if e["ball"]["ball_conf"] >= BALL_CONF_ANY]
                if len(ball_ok) >= 2:
                    kept = ball_ok
                    for e in evs:
                        if e not in kept:
                            pruned.append((e["t"], "pre_deuce_unconfirmed_extra"))
                    evs = kept
                else:
                    evs_sorted = sorted(evs, key=lambda e: -(e["ball"]["ball_conf"] + 0.5 * e["pose_score"]))
                    kept = sorted(evs_sorted[:2], key=lambda e: e["t"])
                    for e in evs:
                        if e not in kept:
                            pruned.append((e["t"], "pre_deuce_excess_pruned"))
                    evs = kept
        else:
            if len(evs) > 1:
                evs_sorted = sorted(evs, key=lambda e: -(e["ball"]["ball_conf"] + 0.5 * e["pose_score"]))
                best = evs_sorted[0]
                kept = [best]
                for other in evs_sorted[1:]:
                    if (
                        abs(other["t"] - best["t"]) >= POST_DEUCE_LET_SEP
                        and other["ball"]["ball_conf"] >= POST_DEUCE_LET_BALL_CONF
                        and other["pose_score"] >= POST_DEUCE_LET_POSE
                        and (other["ball"]["has_return"] or other["ball"]["has_double_bounce"])
                    ):
                        kept.append(other)
                    else:
                        pruned.append((other["t"], "post_deuce_cap1"))
                evs = sorted(kept, key=lambda e: e["t"])

        for e in evs:
            e["phase"] = phase
            final_events.append(e)

    final_events.sort(key=lambda e: e["t"])
    final_runs = build_runs(final_events)
    return final_events, final_runs, pruned


# ==============================================================================
# Full Match Runner
# ==============================================================================
def detect_match_serves_v4(
    video_path,
    game_configs,
    workers=6,
    table_roi=None,
    net_x=None,
    verbose=True,
):
    """Run V4 serve detection across all games of a match.

    game_configs: list of dicts, each with:
      - game: int (1-based)
      - track_path: str (5fps pose track JSON)
      - team_l_init: optional [p0, p1]
      - team_r_init: optional [p0, p1]
      - mid_swap_sec: optional float
      - asr_deuce_anchor: optional float
    """
    t0_all = time.time()
    video_meta = tbt.probe_video(video_path)
    W, H = video_meta["width"], video_meta["height"]
    scale_x, scale_y = W / 1280.0, H / 720.0

    t0_geom = time.time()
    geom = tbt.detect_table_geometry(video_path, table_roi=table_roi, net_x=net_x)
    t_geom = time.time() - t0_geom

    # Pass 1: Stage 1 stance segmentation + pose candidate gathering across all games
    t0_s1 = time.time()
    game_stage1 = []
    ball_jobs = []
    job_counter = 0

    for gcfg in game_configs:
        gnum = gcfg["game"]
        tr = json.load(open(gcfg["track_path"]))
        frames = tr["frames"]
        times = np.array([f["t"] for f in frames], dtype=np.float64)
        fps = float(tr.get("fps", 5.0))
        track_net_x = float(tr.get("net_x", geom["net_x"]))

        tl = gcfg.get("team_l_init") or tr.get("team_l_init")
        tr_ = gcfg.get("team_r_init") or tr.get("team_r_init")
        if not tl or not tr_:
            tl, tr_ = infer_initial_teams(frames, net_x=track_net_x)
        swap = gcfg.get("mid_swap_sec")
        if swap is None:
            swap = tr.get("mid_swap_sec")

        players = list(tl) + list(tr_)
        S, ts, ws = extract_series(frames, times, players)

        parts = [(0, len(frames), tl, tr_, False)]
        if swap is not None:
            si = int(np.searchsorted(times, float(swap)))
            parts = [(0, si, tl, tr_, False), (si, len(frames), tr_, tl, True)]

        raw_segs = []
        diags_map = {}
        for a, b, tL, tR, post in parts:
            if b <= a:
                continue
            diags, ED = stance_emissions(S, tL, tR, scale_y=scale_y)
            diags_map[post] = (diags, tL, tR)
            for s, e, k in free_segments(ED[a:b], fps):
                raw_segs.append((a + s, a + e, diags[k], post))
        raw_segs = merge_aba_flickers(raw_segs, times, max_flicker_sec=7.0)

        segs = []
        for s, e, (ln, rf), post in raw_segs:
            _, tL, tR = diags_map[post]
            evs = gather_segment_candidates(
                S, ts, ws, times, fps, s, e, ln, rf, tL, tR, scale_x=scale_x, scale_y=scale_y, geom=geom
            )
            for c in evs:
                cid = f"g{gnum}_c{job_counter}"
                job_counter += 1
                c["cand_id"] = cid
                ball_jobs.append((cid, c["t"]))
            segs.append({
                "s": int(s), "e": int(e),
                "t_start": float(times[s]), "t_end": float(times[e - 1]),
                "ln": ln, "rf": rf, "post_swap": post,
                "team_l": list(tL), "team_r": list(tR),
                "events": evs,
            })

        game_stage1.append({
            "game": gnum,
            "fps": fps,
            "times": times,
            "swap": swap,
            "team_l_init": list(tl),
            "team_r_init": list(tr_),
            "asr_deuce_anchor": gcfg.get("asr_deuce_anchor"),
            "segs": segs,
        })
    t_s1 = time.time() - t0_s1

    # Pass 2: Parallel classical ball verification for all candidates across the match
    t0_ball = time.time()
    ball_results = verify_candidates_batch(video_path, video_meta, geom, ball_jobs, workers=workers)
    t_ball = time.time() - t0_ball

    # Pass 3: Acceptance, ball-locked direction DP, Deuce change-point, two-phase calibration
    t0_s3 = time.time()
    games_out = {}
    total_serves = 0

    for gdata in game_stage1:
        gnum = gdata["game"]
        segs = gdata["segs"]

        game_t0 = float(gdata["times"][0]) if len(gdata["times"]) > 0 else 0.0
        for sg in segs:
            for c in sg["events"]:
                c["ball"] = ball_results[c["cand_id"]]
                acc, kind = decide_acceptance(
                    c, seg_t_start=sg["t_start"], seg_t_end=sg["t_end"], game_t_start=game_t0
                )
                c["accepted"] = acc
                c["accept_kind"] = kind
            sg["n_acc"] = sum(1 for c in sg["events"] if c["accepted"])

        # Universal Calm-Start-First NMS across all segments in the game
        all_acc = [(si, c) for si, sg in enumerate(segs) for c in sg["events"] if c["accepted"]]
        nms_serves_calm_first(all_acc)
        for sg in segs:
            sg["n_acc"] = sum(1 for c in sg["events"] if c["accepted"])

        # Direction DP separately for pre-swap and post-swap segments, with ITTF
        # 5-point mid-game swap server continuity prior when a swap exists.
        dirs = [None] * len(segs)
        pre_idxs = [i for i, sg in enumerate(segs) if not sg["post_swap"]]
        post_idxs = [i for i, sg in enumerate(segs) if sg["post_swap"]]

        pre_anchor_idx, pre_anchor_side = None, None
        post_anchor_idx, post_anchor_side = None, None

        if pre_idxs and post_idxs:
            pre_nonempty = [k for k, i in enumerate(pre_idxs) if segs[i]["n_acc"] > 0]
            post_nonempty = [k for k, i in enumerate(post_idxs) if segs[i]["n_acc"] > 0]
            if pre_nonempty and post_nonempty:
                lp_k, fp_k = pre_nonempty[-1], post_nonempty[0]
                lp_seg, fp_seg = segs[pre_idxs[lp_k]], segs[post_idxs[fp_k]]
                # ITTF doubles 5-pt swap geometry: if swap occurs mid-turn (n_acc == 1),
                # teams change ends AND receivers swap while the same server finishes their
                # remaining serve -> {ln_pre, rf_pre} ∩ {ln_post, rf_post} uniquely identifies
                # the split-turn server!
                common = {lp_seg["ln"], lp_seg["rf"]} & {fp_seg["ln"], fp_seg["rf"]}
                if lp_seg["n_acc"] == 1 and len(common) == 1:
                    split_srv = next(iter(common))
                    pre_anchor_idx = lp_k
                    pre_anchor_side = "L" if lp_seg["ln"] == split_srv else "R"
                    post_anchor_idx = fp_k
                    post_anchor_side = "L" if fp_seg["ln"] == split_srv else "R"

        if pre_idxs:
            pre_dirs = assign_directions_v4(
                [segs[i] for i in pre_idxs],
                anchor_idx=pre_anchor_idx,
                anchor_side=pre_anchor_side,
            )
            for i, dd in zip(pre_idxs, pre_dirs):
                dirs[i] = dd

        if post_idxs:
            # Clean-boundary swap (n_acc >= 2): opposite team from last pre-swap server serves next
            if post_anchor_idx is None and pre_idxs:
                pre_nonempty = [i for i in pre_idxs if segs[i]["n_acc"] > 0]
                post_nonempty = [k for k, i in enumerate(post_idxs) if segs[i]["n_acc"] > 0]
                if pre_nonempty and post_nonempty:
                    lp_i = pre_nonempty[-1]
                    lp_seg = segs[lp_i]
                    last_srv = lp_seg["ln"] if dirs[lp_i] == "L" else lp_seg["rf"]
                    last_team = set(lp_seg["team_l"] if last_srv in lp_seg["team_l"] else lp_seg["team_r"])
                    fp_k = post_nonempty[0]
                    fp_seg = segs[post_idxs[fp_k]]
                    post_anchor_idx = fp_k
                    post_anchor_side = "L" if fp_seg["ln"] not in last_team else "R"

            post_dirs = assign_directions_v4(
                [segs[i] for i in post_idxs],
                anchor_idx=post_anchor_idx,
                anchor_side=post_anchor_side,
            )
            for i, dd in zip(post_idxs, post_dirs):
                dirs[i] = dd

        raw_events = []
        for i, sg in enumerate(segs):
            sg["dir"] = dirs[i]
            sg["server"] = sg["ln"] if dirs[i] == "L" else sg["rf"]
            sg["receiver"] = sg["rf"] if dirs[i] == "L" else sg["ln"]
            for c in sg["events"]:
                if c["accepted"]:
                    raw_events.append({
                        "t": c["t"],
                        "server": sg["server"],
                        "receiver": sg["receiver"],
                        "side": sg["dir"],
                        "seg": i,
                        "pose_score": round(c["pose_score"], 3),
                        "crouch": round(c["crouch"], 3),
                        "accept_kind": c["accept_kind"],
                        "ball": c["ball"],
                    })
        raw_events.sort(key=lambda e: e["t"])
        raw_runs = build_runs(raw_events)
        deuce_info = detect_deuce(raw_runs, asr_deuce_anchor=gdata["asr_deuce_anchor"])
        final_events, final_runs, pruned = calibrate_two_phase(raw_runs, deuce_info)

        # Build V3-compatible serves list
        serves_list = []
        for idx_s, ev in enumerate(final_events, 1):
            serves_list.append({
                "serve_idx": idx_s,
                "t_serve": round(ev["t"], 2),
                "mmss": mmss(ev["t"]),
                "time_str": mmss(ev["t"]),
                "server": ev["server"],
                "receiver": ev["receiver"],
                "side": ev["side"],
                "phase": ev["phase"],
                "pose_score": ev["pose_score"],
                "ball_conf": ev["ball"]["ball_conf"],
                "ball_dir": ev["ball"]["ball_dir"],
                "accept_kind": ev["accept_kind"],
                "has_return": ev["ball"]["has_return"],
                "has_double_bounce": ev["ball"]["has_double_bounce"],
            })

        total_serves += len(serves_list)
        games_out[str(gnum)] = {
            "game": gnum,
            "team_l_init": gdata["team_l_init"],
            "team_r_init": gdata["team_r_init"],
            "mid_swap_sec": gdata["swap"],
            "is_deuce": bool(deuce_info["deuce"]),
            "deuce_info": deuce_info,
            "n_serves": len(serves_list),
            "runs": [
                {
                    "server": r["server"],
                    "side": r["side"],
                    "count": r["count"],
                    "t_first": round(r["t_first"], 2),
                    "t_last": round(r["t_last"], 2),
                }
                for r in final_runs
            ],
            "raw_runs_str": "->".join(f"{r['count']}{r['server']}" for r in raw_runs),
            "final_runs_str": "->".join(f"{r['count']}{r['server']}" for r in final_runs),
            "pruned": pruned,
            "serves": serves_list,
            "segments": [
                {
                    "seg_idx": i + 1,
                    "t_start": round(sg["t_start"], 2),
                    "t_end": round(sg["t_end"], 2),
                    "ln": sg["ln"],
                    "rf": sg["rf"],
                    "post_swap": sg["post_swap"],
                    "dir": sg["dir"],
                    "server": sg["server"],
                    "n_acc": sg["n_acc"],
                    "candidates": [
                        {
                            "t": round(c["t"], 2),
                            "pose": round(c["pose_score"], 3),
                            "sL": round(c["score_L"], 3),
                            "sR": round(c["score_R"], 3),
                            "cr": round(c["crouch"], 3),
                            "acc": c["accepted"],
                            "kind": c["accept_kind"],
                            "b_conf": c["ball"]["ball_conf"],
                            "b_dir": c["ball"]["ball_dir"],
                            "b_sc": c["ball"]["shot_score"],
                            "b_net": c["ball"]["crosses_net"],
                            "b_db": c["ball"]["has_double_bounce"],
                            "b_ret": c["ball"]["has_return"],
                            "b_vx": c["ball"]["vx_abs"],
                        }
                        for c in sg["events"]
                    ],
                }
                for i, sg in enumerate(segs)
            ],
        }

        if verbose:
            gd = games_out[str(gnum)]
            print(f"\n===== G{gnum} | segs={len(segs)} | serves={gd['n_serves']} | deuce={gd['is_deuce']}"
                  + (f" (turn {deuce_info['turn_k']} @ {mmss(deuce_info['t_onset'])}, gain=+{deuce_info['gain']})" if deuce_info["deuce"] else ""))
            for sg in gd["segments"]:
                evs_str = " ".join(
                    f"{'*' if c['acc'] else 'x'}{mmss(c['t'])}(p={c['pose']:.2f},cr={c['cr']:.2f},b={c['b_conf']:.2f},d={'L' if c['b_dir']==1 else ('R' if c['b_dir']==-1 else '?')}"
                    f"{',DB' if c['b_db'] else ''}{',RET' if c['b_ret'] else ''})"
                    for c in sg["candidates"]
                )
                print(f"  S{sg['seg_idx']:02d} [{mmss(sg['t_start'])}-{mmss(sg['t_end'])}] LN={sg['ln']:7s} RF={sg['rf']:7s} dir={sg['dir']} srv={sg['server']:7s} n={sg['n_acc']}{' SWAP' if sg['post_swap'] else ''} | {evs_str}")
            print(f"  RAW_RUNS  : {gd['raw_runs_str']}")
            print(f"  FINAL_RUNS: {gd['final_runs_str']}")
            if pruned:
                print(f"  PRUNED    : {[(mmss(t), r) for t, r in pruned]}")

    t_s3 = time.time() - t0_s3
    t_total = time.time() - t0_all

    return {
        "algo": "v4_ball_verified_deuce",
        "video_path": video_path,
        "video_meta": video_meta,
        "table_geometry": {
            "table_box": [geom["table_x1"], geom["table_y_top"], geom["table_x2"], geom["table_y_bot"]],
            "net_x": geom["net_x"],
            "method": geom.get("method", "auto"),
        },
        "total_serves": total_serves,
        "n_candidates_verified": len(ball_jobs),
        "timings_sec": {
            "table_geometry": round(t_geom, 2),
            "stage1_pose_seg": round(t_s1, 2),
            "stage2_ball_verify": round(t_ball, 2),
            "stage3_deuce_calib": round(t_s3, 2),
            "total": round(t_total, 2),
        },
        "games": games_out,
    }


# ==============================================================================
# Singles V4.1 Universal Pipeline (Shared Physics + Error-Isolated Turn-Run DP)
# ==============================================================================
def compute_singles_serve_scores(S, torso_spd, wrist_spd, times, pL, pR, side, i0, i1, geom, scale_x=1.0, scale_y=1.0):
    """Universal singles serve pose score using relative table-width serve zones."""
    N = len(times)
    srv, rcv = (pL, pR) if side == "L" else (pR, pL)
    scores = np.zeros(N, dtype=np.float64)
    details = {}

    tx1, tx2 = _geom_table_x(geom, scale_x=scale_x)
    wt = max(1.0, float(tx2 - tx1))
    sp_scale = 0.5 * (scale_x + scale_y)

    # Table-relative horizontal serve zones (server near endline; receiver allowed slightly deeper)
    srv_l_hi = (tx1 - 0.30 * wt, tx1 + 0.20 * wt)
    srv_l_lo = (tx1 - 0.34 * wt, tx1 + 0.25 * wt)
    srv_r_hi = (tx2 - 0.20 * wt, tx2 + 0.30 * wt)
    srv_r_lo = (tx2 - 0.25 * wt, tx2 + 0.34 * wt)

    rcv_l_hi = srv_l_hi
    rcv_l_lo = srv_l_lo
    rcv_r_hi = srv_r_hi
    rcv_r_lo = srv_r_lo

    def in_zone(p, idx, hi_rng, lo_rng):
        if not S[p]["present"][idx]:
            return 0.0
        cx = S[p]["cx"][idx]
        y2 = S[p]["y2"][idx] / scale_y
        if hi_rng[0] <= cx <= hi_rng[1] and 490 <= y2 <= 720:
            return 1.0
        if lo_rng[0] <= cx <= lo_rng[1] and 465 <= y2 <= 720:
            return 0.5
        return 0.0

    s_hi, s_lo = (srv_l_hi, srv_l_lo) if side == "L" else (srv_r_hi, srv_r_lo)
    r_hi, r_lo = (rcv_r_hi, rcv_r_lo) if side == "L" else (rcv_l_hi, rcv_l_lo)

    for i in range(i0, i1 + 1):
        f_srv = in_zone(srv, i, s_hi, s_lo)
        f_rcv = in_zone(rcv, i, r_hi, r_lo)
        if f_srv == 0.0:
            f_srv = max([in_zone(srv, j, s_hi, s_lo) for j in (i - 1, i + 1) if 0 <= j < N] + [0.0]) * 0.85
        if f_rcv == 0.0:
            f_rcv = max([in_zone(rcv, j, r_hi, r_lo) for j in (i - 1, i + 1) if 0 <= j < N] + [0.0]) * 0.85
        if f_srv < 0.4 or f_rcv < 0.4:
            continue

        formation = 0.5 * (f_srv + f_rcv)
        pre_sl = slice(max(0, i - 5), max(1, i))
        srv_pre_v = float(np.median(torso_spd[srv][pre_sl])) / sp_scale
        rcv_pre_v = float(np.median(torso_spd[rcv][pre_sl])) / sp_scale
        calm = 0.45 * math.exp(-srv_pre_v / 55.0) + 0.55 * math.exp(-rcv_pre_v / 45.0)

        c_rcv = crouch_score(S, rcv, i)
        c_srv = crouch_score(S, srv, i)
        crouch = 0.65 * c_rcv + 0.35 * c_srv

        w_sl = slice(max(0, i - 1), min(N, i + 3))
        srv_imp = min(1.0, (float(np.max(wrist_spd[srv][w_sl])) / sp_scale) / 210.0)

        react_sl = slice(min(N - 1, i + 2), min(N, i + 10))
        rcv_react_v = (float(np.max(torso_spd[rcv][react_sl])) / sp_scale) if i + 2 < N else 0.0
        rcv_react_w = (float(np.max(wrist_spd[rcv][react_sl])) / sp_scale) if i + 2 < N else 0.0
        rally_sl = slice(min(N - 1, i + 3), min(N, i + 12))
        rally_act = max(
            (float(np.percentile(torso_spd[rcv][rally_sl], 75)) / sp_scale) if i + 3 < N else 0.0,
            (float(np.percentile(torso_spd[srv][rally_sl], 75)) / sp_scale) if i + 3 < N else 0.0,
        )
        react = (
            0.45 * min(1.0, rcv_react_v / 150.0)
            + 0.30 * min(1.0, rcv_react_w / 220.0)
            + 0.25 * min(1.0, rally_act / 100.0)
        )
        calm_to_react = (
            1.0 if (rcv_pre_v < 50.0 and rcv_react_v > rcv_pre_v + 30.0)
            else (0.75 if rcv_react_v > rcv_pre_v + 15.0 else 0.45)
        )
        base = 0.28 * calm + 0.26 * crouch + 0.18 * srv_imp + 0.28 * react
        score = formation * base * (0.75 + 0.25 * calm_to_react)
        if c_rcv < 0.18:
            score *= 0.50
        if c_srv < 0.15:
            score *= 0.72
        scores[i] = score
        details[i] = {
            "formation": round(formation, 3),
            "calm": round(calm, 3),
            "crouch": round(crouch, 3),
            "srv_imp": round(srv_imp, 3),
            "react": round(react, 3),
        }
    return scores, details


def assign_singles_servers_dp(events, players, deuce_start_idx=None):
    """Error-Isolated Turn-Run DP (防骨牌發球輪狀態機) + Balanced Deuce Split.

    State = (player_idx in {0, 1}, run_idx in {0:run1, 1:run2, 2:run3}).
    - Pre-Deuce: normal 2-serve turn gives +2.0/serve; isolated 1-serve (miss) or
      3-serve (ghost/let) turn pays a small finite penalty (-0.6), and switching
      server immediately resets run_idx=0 so a single error NEVER cascades!
    - Post-Deuce (i >= deuce_start_idx): normal 1-serve alternation gives +2.0/serve
      (balanced with Pre-Deuce — never higher, so DP never enters Deuce prematurely!).
    - Uses ONLY raw visual evidence (score_L, score_R, ball_dir, has_double_bounce).
    """
    n = len(events)
    if n == 0:
        return [], 0.0
    p0, p1 = players[0], players[1]
    NEG = -1e18
    dp = np.full((n, 2, 3), NEG)
    bp = np.zeros((n, 2, 3, 2), dtype=int)

    def emis(ev, p_idx):
        p_name = p0 if p_idx == 0 else p1
        side = "L" if ev["pL"] == p_name else "R"
        target_dir = +1 if side == "L" else -1
        pose_s = ev["score_L"] if side == "L" else ev["score_R"]
        opp_s = ev["score_R"] if side == "L" else ev["score_L"]
        e = 2.5 * (pose_s - opp_s)
        b = ev["ball"]
        if b["has_double_bounce"] and b["ball_dir"] != 0:
            e += 3.5 if b["ball_dir"] == target_dir else -3.5
        elif b["ball_conf"] >= 0.50 and b["ball_dir"] != 0:
            e += 0.6 if b["ball_dir"] == target_dir else -0.6
        return e

    for p in (0, 1):
        dp[0, p, 0] = emis(events[0], p)

    for i in range(1, n):
        is_deuce = (deuce_start_idx is not None and i >= deuce_start_idx)
        at_deuce_boundary = (deuce_start_idx is not None and i == deuce_start_idx)
        for p in (0, 1):
            em = emis(events[i], p)
            # Continue same server: r_prev -> r_prev + 1
            for r_prev in (0, 1):
                r_new = r_prev + 1
                if is_deuce:
                    # In Deuce, repeating same server is rare (only genuine let)
                    trans = -2.5 if r_new == 1 else -6.0
                else:
                    # Pre-Deuce: 1->2 is standard (+2.0), 2->3 is isolated 3-serve turn (-0.6)
                    trans = 2.0 if r_new == 1 else -0.6
                v = dp[i - 1, p, r_prev] + trans + em
                if v > dp[i, p, r_new]:
                    dp[i, p, r_new] = v
                    bp[i, p, r_new] = [p, r_prev]

            # Switch server: (1 - p, r_prev) -> (p, 0)  [immediate reset to run_len=1!]
            p_prev = 1 - p
            for r_prev in (0, 1, 2):
                if at_deuce_boundary:
                    # Clean entry into Deuce after a completed Pre-Deuce turn
                    trans = {0: -0.6, 1: 2.0, 2: 1.4}[r_prev]
                elif is_deuce:
                    # Post-Deuce: 1-serve alternation (+2.0, balanced with Pre-Deuce!)
                    trans = {0: 2.0, 1: 0.5, 2: -1.0}[r_prev]
                else:
                    # Pre-Deuce: switch after 2 serves (+2.0), after 1 (-0.6 isolated miss), after 3 (+1.4 isolated extra)
                    trans = {0: -0.6, 1: 2.0, 2: 1.4}[r_prev]
                v = dp[i - 1, p_prev, r_prev] + trans + em
                if v > dp[i, p, 0]:
                    dp[i, p, 0] = v
                    bp[i, p, 0] = [p_prev, r_prev]

    best_p, best_r, best_v = 0, 0, NEG
    for p in (0, 1):
        for r in (0, 1, 2):
            if dp[n - 1, p, r] > best_v:
                best_v = dp[n - 1, p, r]
                best_p, best_r = p, r

    path = []
    cur_p, cur_r = best_p, best_r
    for i in range(n - 1, -1, -1):
        path.append((p0 if cur_p == 0 else p1, cur_r + 1))
        if i > 0:
            cur_p, cur_r = int(bp[i, cur_p, cur_r, 0]), int(bp[i, cur_p, cur_r, 1])
    path.reverse()
    return path, float(best_v)


def detect_match_serves_singles_v4(
    video_path,
    game_configs,
    players,
    workers=6,
    table_roi=None,
    net_x=None,
    verbose=True,
):
    """Run V4.1 universal pure-vision serve detection on a singles match.

    game_configs: list of dicts with:
      - game: int (1-based)
      - frames: list of {"f", "t", "p": {name: {box, kpts, conf}}, "pL": str, "pR": str, "post_swap": bool}
        (OR track_path: str JSON with "frames", "fps", "pL_init", "pR_init", "mid_swap_sec")
      - start_sec, end_sec, mid_swap_sec (optional)
    """
    t0_all = time.time()
    video_meta = tbt.probe_video(video_path)
    W, H = video_meta["width"], video_meta["height"]
    scale_x, scale_y = W / 1280.0, H / 720.0

    t0_geom = time.time()
    geom = tbt.detect_table_geometry(video_path, table_roi=table_roi, net_x=net_x)
    t_geom = time.time() - t0_geom

    t0_s1 = time.time()
    game_stage1 = []
    ball_jobs = []
    job_counter = 0

    for gcfg in game_configs:
        gnum = gcfg["game"]
        if "frames" in gcfg:
            frames = gcfg["frames"]
            fps = float(gcfg.get("fps", 5.0))
        else:
            tr = json.load(open(gcfg["track_path"]))
            frames = tr["frames"]
            fps = float(tr.get("fps", 5.0))

        times = np.array([fr["t"] for fr in frames], dtype=np.float64)
        swap = gcfg.get("mid_swap_sec")
        S, ts, ws = extract_series(frames, times, players)

        parts = []
        if swap is not None:
            si = int(np.searchsorted(times, float(swap)))
            if si > 0:
                parts.append((0, si, frames[0]["pL"], frames[0]["pR"], False))
            if si < len(frames):
                parts.append((si, len(frames), frames[si]["pL"], frames[si]["pR"], True))
        else:
            parts.append((0, len(frames), frames[0]["pL"], frames[0]["pR"], False))

        cands = []
        for a, b, pL, pR, post in parts:
            if b <= a:
                continue
            scL, detL = compute_singles_serve_scores(
                S, ts, ws, times, pL, pR, "L", a, b - 1, geom, scale_x=scale_x, scale_y=scale_y
            )
            scR, detR = compute_singles_serve_scores(
                S, ts, ws, times, pL, pR, "R", a, b - 1, geom, scale_x=scale_x, scale_y=scale_y
            )
            raw_pks = []
            for side, sc in (("L", scL), ("R", scR)):
                for pk, idx in find_peaks(sc, fps, a, b - 1, min_sep_sec=4.5, thresh=SINGLES_PREFILTER_THRESH):
                    raw_pks.append({"i": int(idx), "t": float(times[idx]), "side_peak": side, "peak": float(pk)})
            raw_pks.sort(key=lambda c: -c["peak"])
            kept_pks = []
            for c in raw_pks:
                if all(abs(c["t"] - k["t"]) >= 4.5 for k in kept_pks):
                    kept_pks.append(c)
            kept_pks.sort(key=lambda c: c["t"])

            for c in kept_pks:
                i = c["i"]
                c["score_L"] = float(max(scL[max(a, i - 2):min(b, i + 3)]))
                c["score_R"] = float(max(scR[max(a, i - 2):min(b, i + 3)]))
                c["pose_score"] = max(c["score_L"], c["score_R"])
                side = "L" if c["score_L"] >= c["score_R"] else "R"
                d = det_at(detL if side == "L" else detR, i)
                c["crouch"] = float(d.get("crouch", 0.0))
                c["calm"] = float(d.get("calm", 0.0))
                c["pose_side"] = side
                c["pL"] = pL
                c["pR"] = pR
                c["post_swap"] = post
                cid = f"g{gnum}_c{job_counter}"
                job_counter += 1
                c["cand_id"] = cid
                ball_jobs.append((cid, c["t"]))
                cands.append(c)

        game_stage1.append({
            "game": gnum,
            "start_sec": float(gcfg.get("start_sec", times[0] if len(times) else 0.0)),
            "end_sec": float(gcfg.get("end_sec", times[-1] if len(times) else 0.0)),
            "mid_swap_sec": swap,
            "cands": cands,
        })
    t_s1 = time.time() - t0_s1

    t0_ball = time.time()
    ball_results = verify_candidates_batch(video_path, video_meta, geom, ball_jobs, workers=workers)
    t_ball = time.time() - t0_ball

    t0_s3 = time.time()
    games_out = {}
    total_serves = 0

    for gdata in game_stage1:
        gnum = gdata["game"]
        cands = gdata["cands"]
        for c in cands:
            c["ball"] = ball_results[c["cand_id"]]
            acc, kind = decide_acceptance(
                c,
                seg_t_start=gdata["start_sec"],
                seg_t_end=gdata["end_sec"],
                game_t_start=gdata["start_sec"],
            )
            c["accepted"] = acc
            c["accept_kind"] = kind

        acc = nms_serves_calm_first([(0, c) for c in cands if c["accepted"]])

        # Balanced Offline Tail Deuce Split with Error-Isolated Turn-Run DP
        best_path, best_ll = assign_singles_servers_dp(acc, players, deuce_start_idx=None)
        best_deuce_k = None
        if len(acc) >= 22:
            best_total = best_ll
            for k in range(18, len(acc) - 1):
                p_k, ll_k = assign_singles_servers_dp(acc, players, deuce_start_idx=k)
                # Weak universal ITTF 10-10 (=20 serves) prior, same as doubles detect_deuce
                tot_k = ll_k + PRIOR_W * cum_prior_ll(k)
                if tot_k > best_total + 2.5 and ll_k > best_ll + 1.5:
                    best_total = tot_k
                    best_path = p_k
                    best_deuce_k = k

        serves_out = []
        runs = []
        for idx, (c, (srv, _)) in enumerate(zip(acc, best_path)):
            rcv = players[1] if srv == players[0] else players[0]
            side = "L" if c["pL"] == srv else "R"
            is_deuce_r = (best_deuce_k is not None and idx >= best_deuce_k)
            if runs and runs[-1]["server"] == srv:
                runs[-1]["count"] += 1
                runs[-1]["t_last"] = round(c["t"], 3)
            else:
                runs.append({"server": srv, "side": side, "count": 1, "t_first": round(c["t"], 3), "t_last": round(c["t"], 3)})
            serves_out.append({
                "serve_idx": idx + 1,
                "t_serve": round(c["t"], 3),
                "mmss": mmss(c["t"]),
                "server": srv,
                "receiver": rcv,
                "side": side,
                "phase": "post_deuce" if is_deuce_r else "pre_deuce",
                "post_swap": bool(c["post_swap"]),
                "pose_score": round(c["pose_score"], 3),
                "score_L": round(c["score_L"], 3),
                "score_R": round(c["score_R"], 3),
                "crouch": round(c["crouch"], 3),
                "calm": round(c["calm"], 3),
                "ball_conf": round(c["ball"]["ball_conf"], 3),
                "ball_dir": int(c["ball"]["ball_dir"]),
                "accept_kind": c["accept_kind"],
                "has_return": bool(c["ball"]["has_return"]),
                "has_double_bounce": bool(c["ball"]["has_double_bounce"]),
            })

        runs_str = "->".join(f"{r['count']}{r['server']}" for r in runs)
        total_serves += len(serves_out)
        if verbose:
            d_str = f"DEUCE@{best_deuce_k + 1}" if best_deuce_k is not None else "no-deuce"
            print(f"[V4.1 Singles G{gnum}] {len(serves_out):2d} serves | {d_str} | {runs_str}")

        games_out[str(gnum)] = {
            "game": gnum,
            "start_sec": round(gdata["start_sec"], 1),
            "end_sec": round(gdata["end_sec"], 1),
            "mid_swap_sec": gdata["mid_swap_sec"],
            "is_deuce": best_deuce_k is not None,
            "deuce_start_rally": (best_deuce_k + 1) if best_deuce_k is not None else None,
            "n_serves": len(serves_out),
            "runs": runs,
            "final_runs_str": runs_str,
            "serves": serves_out,
        }

    t_s3 = time.time() - t0_s3
    t_total = time.time() - t0_all
    return {
        "version": "v4.1_universal_singles",
        "mode": "singles",
        "video_path": os.path.abspath(video_path),
        "video_meta": video_meta,
        "table_geometry": {
            "table_box": [round(float(x), 3) for x in [geom.get("x1", 0), geom.get("y_top", 0), geom.get("x2", 0), geom.get("y_bot", 0)]],
            "net_x": round(float(geom["net_x"]), 3),
            "method": geom.get("method", "unknown"),
        },
        "total_serves": total_serves,
        "n_candidates_verified": len(ball_jobs),
        "timings_sec": {
            "table_geom": round(t_geom, 2),
            "stage1_pose": round(t_s1, 2),
            "stage2_ball_verify": round(t_ball, 2),
            "stage3_dp_deuce": round(t_s3, 2),
            "total": round(t_total, 2),
        },
        "games": games_out,
    }

def main():
    ap = argparse.ArgumentParser(description="V4 Pure-Vision Serve Detector (Ball-Verified + Deuce Change-Point)")
    ap.add_argument("--video", required=True, help="Path to video.mp4")
    ap.add_argument("--tracks", nargs="+", required=True, help="5fps pose track JSON paths (in game order G1, G2, ...)")
    ap.add_argument("--output", required=True, help="Output JSON path")
    ap.add_argument("--workers", type=int, default=6, help="Multiprocessing workers for ball verification")
    ap.add_argument("--team-l-g1", nargs=2, default=None, help="Optional G1 initial left team [p0 p1]")
    ap.add_argument("--team-r-g1", nargs=2, default=None, help="Optional G1 initial right team [p0 p1]")
    ap.add_argument("--quiet", action="store_true")
    args = ap.parse_args()

    game_configs = []
    for idx, tp in enumerate(args.tracks, 1):
        cfg = {"game": idx, "track_path": tp}
        if idx == 1 and args.team_l_g1 and args.team_r_g1:
            cfg["team_l_init"] = args.team_l_g1
            cfg["team_r_init"] = args.team_r_g1
        game_configs.append(cfg)

    res = detect_match_serves_v4(
        video_path=args.video,
        game_configs=game_configs,
        workers=args.workers,
        verbose=not args.quiet,
    )
    os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
    with open(args.output, "w") as f:
        json.dump(res, f, indent=2, ensure_ascii=False)
    print(f"\nSaved V4 serves to {args.output} | total_serves={res['total_serves']} | "
          f"candidates={res['n_candidates_verified']} | ball_verify={res['timings_sec']['stage2_ball_verify']}s | "
          f"total={res['timings_sec']['total']}s")


if __name__ == "__main__":
    main()
