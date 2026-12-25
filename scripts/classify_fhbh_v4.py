#!/usr/bin/env python3
"""V4.1 universal 4-corner Physics FH/BH serve classifier (V4 baseline + three torso-referenced corrections).

V4.1 corrections (see v41_correct): moderate Signal-1 FH contradicted by V3 torso-referenced skeleton -> BH;
ambiguous torso-turn FH contradicted by V3 and with no racket-shoulder-side reach -> BH;
Signal-1 BH contradicted by a decisive V3 FH (>= 0.60) -> FH.
Previous V4 file: classify_fhbh_v4_prev.py.


Pure cached pose JSON, zero YOLO, zero audio. No hardcoded match paths or player names.

Rule (verified on 20261222-10 63/63 and 20261217-10 101/101):
  Signal 1 = racket-hand wrist position relative to the ball-holding (non-racket) hand wrist along the
             away-from-net axis, anchored at the ball-hand height peaks (toss apex or highest hold),
             accepted only when the racket hand then swings forward toward the net.
  Signal 2 = shoulder-line rotation: turn-back toward the net (sh_close) vs pull-open (sh_open).
  3-step decision:
    Signal 1 >= 0.50            -> FH (正手發球)
    Signal 1 <  0.15 (or NaN)   -> BH (反手發球)
    ambiguous [0.15, 0.50): if sh_close >= 0.45 and sh_close > sh_open -> FH
                            else V3 universal fallback (S >= 0.45 -> FH, else BH)

Handedness: per-player dict {name: "right"|"left"}; every player defaults to "right".
Left-handed players swap racket/ball-holding hands (keypoint indices); the away-from-net sign is
defined by the server's table side, so horizontal signs are mirrored consistently.

Library usage:
    from classify_fhbh_v4 import classify_serve, associate
    wide = associate(wide_entry, net_x)            # wide_entry: {serve, init_box, init_t, frames}
    res = classify_serve(serve, wide, narrow_frames, handedness={"PlayerA": "left"})

CLI regression (paths given explicitly):
    python3 classify_fhbh_v4.py --narrow N.json --wide W.json --net-x 727.5 [--analysis A.json] [--gt GT.json] [--handedness H.json]
"""
import json, os, sys, argparse
import numpy as np

# ---------------- association (self-contained, crash-proof) ----------------
def iou(a, b):
    x1=max(a[0],b[0]); y1=max(a[1],b[1]); x2=min(a[2],b[2]); y2=min(a[3],b[3])
    i=max(0,x2-x1)*max(0,y2-y1)
    u=(a[2]-a[0])*(a[3]-a[1])+(b[2]-b[0])*(b[3]-b[1])-i
    return i/u if u>0 else 0.0

def associate(v, net_x):
    sv=v["serve"]; frs=v["frames"]; n=len(frs)
    if n==0: return []
    side_ok=lambda b: (0.5*(b[0]+b[2])<=net_x+40) if sv["side"]=="L" else (0.5*(b[0]+b[2])>=net_x-40)
    i0=min(range(n),key=lambda i:abs(frs[i]["t"]-v["init_t"]))
    sel=[None]*n
    c=[j for j,d in enumerate(frs[i0]["dets"]) if side_ok(d["box"])]
    if c: sel[i0]=max(c,key=lambda j: iou(frs[i0]["dets"][j]["box"], v["init_box"]))
    for dr in (1,-1):
        prev=sel[i0]; pj=i0; i=i0+dr
        while 0<=i<n:
            # find last valid previous selection (robust to None / stale)
            k=i-dr; pb=None
            while 0<=k<n:
                if sel[k] is not None and sel[k] < len(frs[k]["dets"]):
                    pb=frs[k]["dets"][sel[k]]["box"]; break
                k-=dr
            if pb is None: pb=v["init_box"]
            c=[j for j,d in enumerate(frs[i]["dets"]) if side_ok(d["box"])]
            if c:
                j=max(c,key=lambda j: iou(frs[i]["dets"][j]["box"], pb))
                if iou(frs[i]["dets"][j]["box"], pb)>0.15: sel[i]=j
                else:
                    pc=(0.5*(pb[0]+pb[2]),pb[3])
                    dd=lambda j: np.hypot(0.5*(frs[i]["dets"][j]["box"][0]+frs[i]["dets"][j]["box"][2])-pc[0], frs[i]["dets"][j]["box"][3]-pc[1])
                    j=min(c,key=dd); sel[i]=j if dd(j)<120 else None
            i+=dr
    return [{"f":fr["f"],"t":fr["t"],"sel":s,"dets":fr["dets"]} for fr,s in zip(frs,sel)]

# ---------------- V3 baseline ----------------
def kp_get(kp, i, mc):
    if kp is None or kp[i][2] < mc: return None
    return np.array(kp[i][:2], float)

def v3_eval(sv, frames, handed="R"):
    t_s=sv["t_serve"]; away=-1.0 if sv["side"]=="L" else 1.0
    ksr,ker,kwr,ksf = (6,8,10,5) if handed=="R" else (5,7,9,6)
    K=lambda fr: fr["dets"][fr["sel"]]["kpts"] if fr.get("sel") is not None and fr["sel"]<len(fr["dets"]) else None
    ths=[]
    for fr in frames:
        kp=K(fr)
        if kp is None: continue
        shs=[kp[i][1] for i in [5,6] if kp[i][2]>=0.15]; hps=[kp[i][1] for i in [11,12] if kp[i][2]>=0.15]
        if shs and hps and np.mean(hps)-np.mean(shs)>20: ths.append(np.mean(hps)-np.mean(shs))
    th=float(np.median(ths)) if ths else 80.0
    rows=[]
    for fr in frames:
        kp=K(fr)
        if kp is None: continue
        sr=kp_get(kp,ksr,.15); sf=kp_get(kp,ksf,.15); er=kp_get(kp,ker,.15); wr=kp_get(kp,kwr,.35)
        hr=kp_get(kp,12 if handed=="R" else 11,.15); hf=kp_get(kp,11 if handed=="R" else 12,.15)
        tp=[p for p in [sr,sf,hr,hf] if p is not None]
        if len(tp)<2 or sr is None or sf is None or er is None: continue
        tx=float(np.mean([p[0] for p in tp]))
        f_sh=(sr[0]-sf[0])*away/th; f_el=(er[0]-tx)*away/th
        f_wr=((wr[0]-sf[0])*away/th) if wr is not None else f_el+0.5*f_sh
        rows.append(dict(t=fr["t"],dt=fr["t"]-t_s,tx=tx,s=0.4*f_el+0.35*f_sh+0.25*f_wr))
    n=len(rows)
    for i in range(n):
        j0,j1=max(0,i-1),min(n-1,i+1); sp=rows[j1]["t"]-rows[j0]["t"]
        rows[i]["vx"]=(rows[j1]["tx"]-rows[j0]["tx"])*away/sp/th if sp>0.02 else 0.0
    win=[r for r in rows if -0.85<=r["dt"]<=0.35]
    pl=[r for r in win if r["vx"]<=1.2]
    used=pl if len(pl)>=3 else win
    if not used: return 0.0,"BH"
    s=float(np.mean(sorted([r["s"] for r in used],reverse=True)[:3]))
    return s, ("FH" if s>=0.45 else "BH")


def series(sv, frames, handed="R"):
    """Per-frame keypoints of the tracked server, with interpolation of short gaps."""
    away=-1.0 if sv["side"]=="L" else 1.0
    if handed=="R": RH_WR,RH_EL,TH_WR,TH_EL = 10,8,9,7
    else:           RH_WR,RH_EL,TH_WR,TH_EL = 9,7,10,8
    ids=dict(rw=RH_WR, re=RH_EL, lw=TH_WR, le=TH_EL, ls=5, rs=6, lh=11, rh=12)
    T=[]; P={k:[] for k in ids}; C={k:[] for k in ids}
    for fr in frames:
        s=fr.get("sel")
        kp = fr["dets"][s]["kpts"] if s is not None and s<len(fr["dets"]) else None
        T.append(fr["t"])
        for k,i in ids.items():
            if kp is not None and kp[i][2]>=0.2:
                P[k].append([kp[i][0],kp[i][1]]); C[k].append(kp[i][2])
            else:
                P[k].append([np.nan,np.nan]); C[k].append(0.0)
    T=np.array(T)
    for k in P:
        a=np.array(P[k],float)
        for c in (0,1):
            ok=~np.isnan(a[:,c]); idx=np.arange(len(a))
            if ok.sum()>=2:
                filled=np.interp(idx, idx[ok], a[ok,c])
                # only fill short gaps (<=3 frames)
                for i in idx[~ok]:
                    l=idx[ok][idx[ok]<i]; r=idx[ok][idx[ok]>i]
                    if len(l) and len(r) and (r[0]-l[-1])<=4: a[i,c]=filled[i]
                    else: a[i,c]=np.nan
            P[k]=a
    # torso scale
    ths=[]
    for i in range(len(T)):
        sy=[P[k][i,1] for k in ("ls","rs") if not np.isnan(P[k][i,1])]
        hy=[P[k][i,1] for k in ("lh","rh") if not np.isnan(P[k][i,1])]
        if sy and hy and np.mean(hy)-np.mean(sy)>20: ths.append(np.mean(hy)-np.mean(sy))
    th=float(np.median(ths)) if ths else 80.0
    return T,P,C,th,away

def smooth(a, w=3):
    a=np.asarray(a,float); out=a.copy()
    for i in range(len(a)):
        seg=a[max(0,i-w//2):i+w//2+1]; seg=seg[~np.isnan(seg)]
        out[i]=np.mean(seg) if len(seg) else np.nan
    return out

def center_x(P, i):
    xs=[P[k][i,0] for k in ("ls","rs","lh","rh") if not np.isnan(P[k][i,0])]
    return float(np.mean(xs)) if xs else np.nan


def _nanmean_rows(a):
    return np.array([np.nanmean(v) if not np.all(np.isnan(v)) else np.nan for v in a.T])

def ballhand_features(sv, frames, handed="R", fwd_min=0.25):
    """Anchors = local maxima of the ball-hand (non-racket hand) height (toss apex or highest hold).
    Signal 1 at an anchor = racket-wrist position relative to ball-hand wrist along the away-from-net axis
      (positive = racket hand is on the far-from-net side of the ball hand), accepted only if the racket hand
      then swings forward toward the net (>= fwd_min torso) within 1.0 s, or the swing is cut by the window end.
    Signal 2 = shoulder-line rotation from its most-open point after the backswing to the following minimum
      (shr_close: FH turns back toward the net) vs opening before that peak (shr_open)."""
    T,P,C,th,away = series(sv, frames, handed)
    n=len(T); dt=T-sv["t_serve"]
    cx=np.array([center_x(P,i) for i in range(n)])
    aw=lambda k:(P[k][:,0]-cx)*away/th
    rk_wr, bh_wr = ("rw","lw")  # series() already maps racket/toss hands by handedness
    rw=smooth(aw(rk_wr)); lw=smooth(aw(bh_wr)); rel=rw-lw
    shy=_nanmean_rows(np.vstack([P["ls"][:,1],P["rs"][:,1]]))
    lwh=smooth((shy-P[bh_wr][:,1])/th)
    if handed=="R": shr=(P["rs"][:,0]-P["ls"][:,0])*away/th; hpr=(P["rh"][:,0]-P["lh"][:,0])*away/th
    else:           shr=(P["ls"][:,0]-P["rs"][:,0])*away/th; hpr=(P["lh"][:,0]-P["rh"][:,0])*away/th
    shr=smooth(shr); hpr=smooth(hpr)
    # anchors
    ev=[]
    for i in range(1,n-1):
        if np.isnan(lwh[i]): continue
        seg=lwh[max(0,i-4):min(n,i+5)]; seg=seg[~np.isnan(seg)]
        if len(seg) and lwh[i]>=np.max(seg)-1e-9 and lwh[i]>-0.35: ev.append(i)
    ev2=[]
    for i in ev:
        if ev2 and i-ev2[-1]<5:
            if lwh[i]>lwh[ev2[-1]]: ev2[-1]=i
        else: ev2.append(i)
    if not ev2:  # no height peak: most net-ward / highest ball-hand position
        cand=[i for i in range(n) if not np.isnan(lw[i])]
        if cand: ev2=[min(cand,key=lambda i: lw[i]-0.5*(lwh[i] if not np.isnan(lwh[i]) else 0))]
    out=[]
    for e in ev2:
        te=dt[e]
        w=[i for i in range(n) if te-0.3<=dt[i]<=te+0.4 and not np.isnan(rel[i])]
        if not w: continue
        relv=max(rel[i] for i in w)
        wr=[i for i in range(n) if te-0.3<=dt[i]<=te+0.4 and not np.isnan(rw[i])]
        b=max(wr,key=lambda i: rw[i]) if wr else w[0]
        post=[i for i in range(b,n) if dt[i]-dt[b]<=1.0 and not np.isnan(rw[i])]
        fwd=rw[b]-min(rw[i] for i in post) if len(post)>=2 else np.nan
        cut=dt[-1]-dt[b] < 0.6
        ok=cut or (fwd==fwd and fwd>=fwd_min)
        out.append(dict(dt=float(te), rel=float(relv), fwd=float(fwd), cut=bool(cut), ok=bool(ok), b=b,
                        bh_h=float(lwh[e]) if not np.isnan(lwh[e]) else np.nan))
    valid=[o for o in out if o["ok"]]
    pool=valid if valid else out
    best=max(pool,key=lambda o:o["rel"]) if pool else None
    s1=best["rel"] if best else np.nan
    tor={}
    if best is not None:
        b=best["b"]; tb=dt[b]
        for nm,rot in (("sh",shr),("hip",hpr)):
            seg=[i for i in range(n) if tb-0.25<=dt[i]<=tb+0.9 and not np.isnan(rot[i])]
            if len(seg)>=3:
                pk=max(seg,key=lambda i: rot[i])
                tor[nm+"_close"]=float(rot[pk]-min(rot[i] for i in seg if i>=pk))
                tor[nm+"_open"]=float(rot[pk]-min(rot[i] for i in seg if i<=pk))
                tor[nm+"_swing"]=float(max(rot[i] for i in seg)-min(rot[i] for i in seg))
            else:
                tor[nm+"_close"]=tor[nm+"_open"]=tor[nm+"_swing"]=np.nan
    for nm,rot in (("sh",shr),("hip",hpr)):
        v=rot[~np.isnan(rot)]
        tor[nm+"_swing_all"]=float(v.max()-v.min()) if len(v) else np.nan
    return dict(S1=float(s1), t_anchor=best["dt"] if best else np.nan, fwd=best["fwd"] if best else np.nan,
                cut=best["cut"] if best else None, events=out, **tor)

# Combined rule (universal, thresholds in torso-height units)
S1_HI, S1_LO, TORSO_FH = 0.50, 0.15, 0.45
def combined(s, use_v3_fallback=True):
    s1=s["S1"]
    if s1==s1 and s1>=S1_HI: return "FH", "S1_FH"
    if not (s1==s1) or s1<S1_LO: return "BH", "S1_BH"
    c=s.get("sh_close",np.nan); o=s.get("sh_open",np.nan)
    if c==c and c>=TORSO_FH and c>o: return "FH", "AMB_TORSO_FH"
    return (s["v3"] if use_v3_fallback else "BH"), "AMB_FALLBACK"


# ---------------- V4.1 four-corner corrections ----------------
# Universal, torso-normalised, left/right mirror-symmetric (away-from-net sign from the server side,
# racket-side shoulder from handedness). No per-video or per-player constants.
S1_STRONG = 1.25      # Signal-1 separation (torso units) above which the ball-hand anchor is unambiguous FH
V3_STRONG_FH = 0.60   # V3 static-skeleton score that is decisive FH (V3's own FH threshold is 0.45)

def racket_side_reach(sv, frames, handed="R", t0=-1.2, t1=0.3):
    """Max excursion of the racket wrist toward the racket-shoulder side of the body.
    Body frame: origin = torso centre (shoulder/hip mean), lateral axis = unit vector from the
    non-racket shoulder to the racket shoulder (anatomical, so it follows the player's facing
    direction and is mirror-symmetric between the left and right table sides).
    Returns max over [t_serve+t0, t_serve+t1] of the lateral coordinate / torso height.
    FH backswing carries the racket to the racket-shoulder side (>= 0); a BH pendulum keeps the
    racket in front of the chest / toward the non-racket side (< 0)."""
    T, P, C, th, away = series(sv, frames, handed)
    n = len(T)
    if n == 0:
        return np.nan
    rs_k, os_k = ("rs", "ls") if handed == "R" else ("ls", "rs")
    vals = []
    for i in range(n):
        dt = T[i] - sv["t_serve"]
        if not (t0 <= dt <= t1):
            continue
        rs, os_ = P[rs_k][i], P[os_k][i]
        rw = P["rw"][i]
        if np.isnan(rs[0]) or np.isnan(os_[0]) or np.isnan(rw[0]):
            continue
        cx = center_x(P, i)
        ys = [P[k][i, 1] for k in ("ls", "rs", "lh", "rh") if not np.isnan(P[k][i, 1])]
        if np.isnan(cx) or not ys:
            continue
        cy = float(np.mean(ys))
        ax, ay = rs[0] - os_[0], rs[1] - os_[1]
        L = float(np.hypot(ax, ay))
        if L < 1e-3:
            continue
        vals.append(((rw[0] - cx) * ax + (rw[1] - cy) * ay) / L / th)
    return float(max(vals)) if vals else np.nan


def v41_correct(label, branch, s1, v3, v3_score, reach):
    """Four-corner corrections applied on top of the V4 decision.
    A. Ball-hand-origin inflation (far corners, server facing the camera): the toss hand reaches far
       toward the net, so racket-vs-toss-hand Signal 1 becomes moderately positive on a BH pendulum.
       If V4 says FH from Signal 1 >= 0.50 but Signal 1 is not strong (< S1_STRONG) and the
       torso-referenced V3 skeleton says BH -> BH.
    B. Shoulder-turn cue on a BH serve: if the ambiguous-zone torso rule says FH but V3 says BH and the
       racket never reaches the racket-shoulder side of the body (reach < 0) -> BH.
    C. Rejected backswing anchor: if V4 says BH from Signal 1 < 0.15 but the torso-referenced V3
       skeleton is decisively FH (>= V3_STRONG_FH) -> FH.
    """
    s1v = s1 if (s1 is not None and s1 == s1) else None
    if label == "FH" and v3 == "BH":
        if branch == "S1_FH" and s1v is not None and s1v < S1_STRONG:
            return "BH", "V41_S1_MODERATE_V3_BH"
        if branch == "AMB_TORSO_FH" and reach == reach and reach < 0.0:
            return "BH", "V41_TORSO_NO_RACKET_SIDE_REACH"
    if label == "BH" and branch == "S1_BH" and v3 == "FH" and v3_score is not None and v3_score >= V3_STRONG_FH:
        return "FH", "V41_S1_BH_V3_STRONG_FH"
    return label, branch


# ---------------- public API ----------------
FH, BH = "正手發球", "反手發球"
V3_THRESHOLD = 0.45


def norm_hand(h):
    """Normalize a handedness value to 'R' / 'L'. Default right."""
    if h is None:
        return "R"
    s = str(h).strip().lower()
    if s in ("l", "left", "left-handed", "lefthanded", "左", "左手"):
        return "L"
    return "R"


def player_hand(server, handedness=None):
    """Look up a player's handedness in the per-player dict (default right)."""
    if not handedness:
        return "R"
    v = handedness.get(server)
    if isinstance(v, dict):  # tolerate analysis JSON format {name: {"hand": "right", ...}}
        v = v.get("hand")
    return norm_hand(v)


def _clean(x):
    return None if x is None or (isinstance(x, float) and np.isnan(x)) else float(x)


def classify_serve(serve, wide_frames, narrow_frames=None, handedness=None, v3_result=None):
    """Classify one serve.

    serve         : dict with t_serve, side ('L'/'R'), server (name, optional)
    wide_frames   : associated wide-window frames (output of associate(), each frame has 'sel')
    narrow_frames : associated V3 window frames [-0.85, +0.90] s with 'sel' (needed for V3 fallback)
    handedness    : optional {player_name: 'right'|'left'} (default right)
    v3_result     : optional precomputed (v3_score, 'FH'|'BH') to reuse instead of recomputing V3
    """
    handed = player_hand(serve.get("server"), handedness)
    if v3_result is None:
        v3s, v3 = v3_eval(serve, narrow_frames or [], handed)
    else:
        v3s, v3 = v3_result
    feat = ballhand_features(serve, wide_frames, handed)
    s = dict(feat)
    s["v3"] = v3
    label, branch = combined(s, True)
    v4_label, v4_branch = label, branch
    reach = np.nan
    if label == "FH" and v3 == "BH" and branch == "AMB_TORSO_FH":
        reach = racket_side_reach(serve, wide_frames, handed)
    label, branch = v41_correct(label, branch, feat.get("S1"), v3, v3s, reach)
    # confidence: clear Signal-1 decisions are high; torso / fallback / V4.1 corrections are medium
    conf = "high" if branch in ("S1_FH", "S1_BH") else "medium"
    return dict(label=label, serve_type=FH if label == "FH" else BH, branch=branch, confidence=conf,
                v4_label=v4_label, v4_branch=v4_branch, racket_side_reach=_clean(reach),
                handedness="right" if handed == "R" else "left",
                S1=_clean(feat.get("S1")), t_anchor=_clean(feat.get("t_anchor")),
                sh_close=_clean(feat.get("sh_close")), sh_open=_clean(feat.get("sh_open")),
                v3=v3, v3_score=round(float(v3s), 4))


def classify_cache(narrow_path, wide_path, net_x, handedness=None):
    """Classify every serve in a pair of 15 fps pose caches (narrow = V3 window, wide = extended window).
    Returns list of dicts {gid, serve, result}."""
    Pn = json.load(open(narrow_path))
    Pw = json.load(open(wide_path))
    out = []
    for k in sorted(Pw, key=int):
        sv = Pw[k]["serve"]
        wide = associate(Pw[k], net_x)
        narrow = Pn[k]["frames"] if k in Pn else []
        out.append(dict(gid=int(k), serve=sv, result=classify_serve(sv, wide, narrow, handedness)))
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description="V4 physics FH/BH classifier on cached 15fps pose JSON")
    ap.add_argument("--narrow", required=True, help="narrow-window pose cache (frames have 'sel')")
    ap.add_argument("--wide", required=True, help="wide-window pose cache (all detections + init_box/init_t)")
    ap.add_argument("--net-x", type=float, required=True, help="net x pixel for side filtering")
    ap.add_argument("--analysis", help="analysis JSON whose rallies carry the reference serve_type (rally_id == gid)")
    ap.add_argument("--gt", help="ground-truth JSON {gid: 'FH'|'BH' or '正手發球'|'反手發球'} (overrides --analysis)")
    ap.add_argument("--handedness", help="JSON {player: 'right'|'left'}")
    ap.add_argument("--out", help="write per-serve results JSON")
    a = ap.parse_args(argv)
    hand = json.load(open(a.handedness)) if a.handedness else None
    res = classify_cache(a.narrow, a.wide, a.net_x, hand)
    gt = {}
    if a.analysis:
        for r in json.load(open(a.analysis))["rallies"]:
            gt[int(r["rally_id"])] = "FH" if str(r["serve_type"]).startswith("正") else "BH"
    if a.gt:
        for k, v in json.load(open(a.gt)).items():
            gt[int(k)] = "FH" if str(v).upper().startswith("F") or str(v).startswith("正") else "BH"
    ok = tot = 0
    by = {}
    wrong = []
    for e in res:
        g = e["gid"]; p = e["result"]
        if g in gt:
            tot += 1
            c = p["label"] == gt[g]
            ok += c
            b = by.setdefault(e["serve"].get("server", "?"), [0, 0, 0, 0])
            b[0] += c; b[1] += 1
            b[2] += p["label"] == "FH"; b[3] += p["label"] == "BH"
            if not c:
                wrong.append(f"{g} {e['serve'].get('server')}({e['serve'].get('side')},{gt[g]}->{p['label']})")
    print(f"correct {ok}/{tot}" if tot else f"classified {len(res)} serves (no ground truth given)")
    for k, b in by.items():
        print(f"  {k}: {b[0]}/{b[1]}  pred FH {b[2]} / BH {b[3]}")
    if wrong:
        print("  wrong:", " ".join(wrong))
    if a.out:
        json.dump([dict(gid=e["gid"], server=e["serve"].get("server"), side=e["serve"].get("side"),
                        t_serve=e["serve"].get("t_serve"), **e["result"]) for e in res],
                  open(a.out, "w"), ensure_ascii=False, indent=1)
    return 0 if (tot == 0 or ok == tot) else 1


if __name__ == "__main__":
    sys.exit(main())
