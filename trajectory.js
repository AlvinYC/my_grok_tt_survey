(function () {
  "use strict";

  const TRAIL_SEC = 0.6;
  const MARKER_SEC = 0.6;
  const HIT_SEC = 0.5;
  const GAP_SEC = 0.35;
  const DRIFT_SEC = 0.12;
  const POLL_MS = 90;
  const COLOR_LR = { core: "#38e8ff", glow: "rgba(56, 232, 255, 0.42)", rgb: "56, 232, 255" };
  const COLOR_RL = { core: "#ffd24c", glow: "rgba(255, 210, 76, 0.42)", rgb: "255, 210, 76" };
  const DEFAULT_WIDTH_SCALE = 0.30;
  const BOUNCE_LINGER_SEC = 5.0;

  const overlay = {
    canvas: null,
    ctx: null,
    frame: null,
    toggle: null,
    rallies: [],
    available: false,
    enabled: true,
    widthScale: DEFAULT_WIDTH_SCALE,
    widthWrap: null,
    bouncesAvailable: false,
    bouncesEnabled: true,
    bounceToggle: null,
    skeletonToggle: null,
    skeletonWrap: null,
    skeletonEnabled: false,
    skeletonSourceAvailable: false,
    skeletonMatchCode: "",
    skeletonUrl: "",
    skeletonData: null,
    skeletonLoadToken: 0,
    skeletonCache: {},
    skeletonActiveIdx: 0,
    skeletonPlayers: [],
    skeletonSelected: {},
    skeletonFallbackPlayers: [],
    cssW: 0,
    cssH: 0,
    dpr: 1,
    raf: 0,
    loadToken: 0,
    activeIdx: 0,
    previewTime: null,
    lastPollAt: 0,
    resizeObserver: null,
    clock: {
      ytTime: 0,
      wall: 0,
      rate: 1,
      playing: false,
      state: -1
    },
    hooks: {
      getPlayer: function () { return null; },
      isPlayerReady: function () { return false; },
      getFallbackTime: function () { return 0; },
      getLastSeek: function () { return null; },
      onSkeletonData: null
    }
  };

  function colorForDir(dir) {
    return dir === -1 ? COLOR_RL : COLOR_LR;
  }

  function clampWidthScale(value) {
    const n = Number(value);
    if (!isFinite(n)) return DEFAULT_WIDTH_SCALE;
    return Math.max(0, Math.min(1, Math.round(n * 100) / 100));
  }

  function strokeScale() {
    return overlay.widthScale > 0 ? overlay.widthScale : 0;
  }

  function trajectoryVisible() {
    return overlay.available && overlay.widthScale > 0;
  }

  function formatWidthScale(value) {
    return clampWidthScale(value).toFixed(2);
  }

  function catmull(p0, p1, p2, p3, t) {
    const t2 = t * t;
    const t3 = t2 * t;
    return 0.5 * (
      (2 * p1) +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3
    );
  }

  function readPlayerSnapshot() {
    const player = overlay.hooks.getPlayer();
    if (!(overlay.hooks.isPlayerReady() && player)) return null;
    try {
      const t = typeof player.getCurrentTime === "function" ? player.getCurrentTime() : null;
      if (typeof t !== "number" || !isFinite(t)) return null;
      const rate = typeof player.getPlaybackRate === "function" ? (player.getPlaybackRate() || 1) : 1;
      const state = typeof player.getPlayerState === "function" ? player.getPlayerState() : -1;
      return {
        t: Math.max(0, t),
        rate: typeof rate === "number" && isFinite(rate) && rate > 0 ? rate : 1,
        state: state,
        playing: state === 1
      };
    } catch (err) {
      return null;
    }
  }

  function estimatedTime(now) {
    const clock = overlay.clock;
    if (!clock.playing) return clock.ytTime;
    return clock.ytTime + ((now - clock.wall) / 1000) * clock.rate;
  }

  function applyClock(time, rate, playing, state, now) {
    overlay.clock.ytTime = time;
    overlay.clock.wall = now;
    overlay.clock.rate = rate;
    overlay.clock.playing = playing;
    overlay.clock.state = state;
  }

  function syncClock(force) {
    const now = performance.now();
    const snap = readPlayerSnapshot();
    const lastSeek = overlay.hooks.getLastSeek();
    if (lastSeek && lastSeek.applied && Date.now() - (lastSeek.at || 0) < 1600) {
      if (!snap || Math.abs(snap.t - lastSeek.sec) > 1.25) {
        applyClock(lastSeek.sec, snap ? snap.rate : overlay.clock.rate, !!(snap && snap.playing), snap ? snap.state : overlay.clock.state, now);
        return overlay.clock.ytTime;
      }
    }
    if (!snap) {
      const fallback = overlay.hooks.getFallbackTime();
      if (typeof fallback === "number" && isFinite(fallback)) {
        applyClock(Math.max(0, fallback), 1, false, -1, now);
      }
      return overlay.clock.ytTime;
    }
    const estimated = estimatedTime(now);
    const drift = Math.abs(estimated - snap.t);
    const shouldResync = force ||
      !overlay.clock.playing ||
      !snap.playing ||
      snap.rate !== overlay.clock.rate ||
      snap.state !== overlay.clock.state ||
      drift > DRIFT_SEC;
    if (shouldResync) {
      applyClock(snap.t, snap.rate, snap.playing, snap.state, now);
    }
    return estimatedTime(now);
  }

  function overlayTime() {
    if (typeof overlay.previewTime === "number" && isFinite(overlay.previewTime)) {
      return overlay.previewTime;
    }
    const now = performance.now();
    if (now - overlay.lastPollAt >= POLL_MS) {
      overlay.lastPollAt = now;
      return syncClock(false);
    }
    return estimatedTime(now);
  }

  function findRallyIndex(t) {
    const rallies = overlay.rallies;
    if (!rallies.length) return -1;
    let idx = overlay.activeIdx;
    if (idx < 0 || idx >= rallies.length) idx = 0;
    while (idx > 0 && rallies[idx].t0 - 0.02 > t) idx -= 1;
    while (idx + 1 < rallies.length && rallies[idx + 1].t0 - 0.02 <= t) idx += 1;
    overlay.activeIdx = idx;
    const rally = rallies[idx];
    if (!rally || !rally.pts || !rally.pts.length) return -1;
    if (t < rally.t0 - 0.02) return -1;
    if (t > rally.t1 + TRAIL_SEC) return -1;
    return idx;
  }

  function lastIndexAtOrBefore(pts, t) {
    let lo = 0;
    let hi = pts.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (pts[mid][0] <= t) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }

  function interpolateAt(pts, t) {
    if (!pts.length) return null;
    if (t <= pts[0][0]) {
      return { t: pts[0][0], x: pts[0][1], y: pts[0][2], dir: pts[0][3] };
    }
    const last = pts[pts.length - 1];
    if (t >= last[0]) {
      return { t: last[0], x: last[1], y: last[2], dir: last[3] };
    }
    const i = lastIndexAtOrBefore(pts, t);
    if (i < 0 || i >= pts.length - 1) return null;
    const a = pts[i];
    const b = pts[i + 1];
    const dt = b[0] - a[0];
    if (dt <= 0 || dt > GAP_SEC) return null;
    const u = (t - a[0]) / dt;
    const prev = i > 0 && (a[0] - pts[i - 1][0]) <= GAP_SEC ? pts[i - 1] : a;
    const next = i + 2 < pts.length && (pts[i + 2][0] - b[0]) <= GAP_SEC ? pts[i + 2] : b;
    return {
      t: t,
      x: catmull(prev[1], a[1], b[1], next[1], u),
      y: catmull(prev[2], a[2], b[2], next[2], u),
      dir: u < 0.5 ? a[3] : b[3]
    };
  }

  function collectTrail(pts, now) {
    const samples = [];
    if (!pts.length) return samples;
    const startT = Math.max(pts[0][0], now - TRAIL_SEC);
    const endT = Math.min(pts[pts.length - 1][0], now);
    if (endT < pts[0][0] - 0.001) return samples;
    const step = 1 / 90;
    for (let t = startT; t < endT - 0.0005; t += step) {
      const sample = interpolateAt(pts, t);
      if (!sample) {
        if (samples.length) samples.push({ gap: true });
        continue;
      }
      if (samples.length && samples[samples.length - 1].gap) {
        samples.length = 0;
      }
      samples.push(sample);
    }
    const head = interpolateAt(pts, Math.max(pts[0][0], endT));
    if (head) {
      if (samples.length && samples[samples.length - 1].gap) samples.length = 0;
      if (!samples.length || Math.abs(samples[samples.length - 1].t - head.t) > 0.0005) {
        samples.push(head);
      } else {
        samples[samples.length - 1] = head;
      }
    }
    return samples.filter(function (sample) { return !sample.gap; });
  }

  function toCanvas(pt) {
    return {
      x: pt.x * overlay.cssW,
      y: pt.y * overlay.cssH
    };
  }

  function drawComet(ctx, samples, now) {
    if (samples.length < 2) {
      if (samples.length === 1) drawBallHead(ctx, samples[0], 1);
      return;
    }
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (let i = 1; i < samples.length; i += 1) {
      const a = samples[i - 1];
      const b = samples[i];
      if (b.t - a.t > GAP_SEC) continue;
      const age = Math.max(0, now - b.t);
      const fade = Math.max(0, 1 - age / TRAIL_SEC);
      if (fade <= 0.02) continue;
      const pa = toCanvas(a);
      const pb = toCanvas(b);
      const color = colorForDir(b.dir);
      const scale = strokeScale();
      const width = (1.8 + fade * 5.4) * scale;
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.strokeStyle = "rgba(" + color.rgb + ", " + (0.18 + fade * 0.34) + ")";
      ctx.lineWidth = width + 7.2 * scale;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.strokeStyle = "rgba(" + color.rgb + ", " + (0.42 + fade * 0.55) + ")";
      ctx.lineWidth = width;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.strokeStyle = "rgba(255, 255, 255, " + (0.22 + fade * 0.62) + ")";
      ctx.lineWidth = Math.max(1.2 * scale, width * 0.36);
      ctx.stroke();
    }
    const head = samples[samples.length - 1];
    const headFade = Math.max(0.25, 1 - Math.max(0, now - head.t) / TRAIL_SEC);
    drawBallHead(ctx, head, headFade);
  }

  function drawBallHead(ctx, pt, fade) {
    const p = toCanvas(pt);
    const color = colorForDir(pt.dir);
    const radius = Math.max(4.2, overlay.cssW * 0.0075) * strokeScale();
    const glow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, radius * 3.1);
    glow.addColorStop(0, "rgba(255, 255, 255, " + (0.95 * fade) + ")");
    glow.addColorStop(0.28, "rgba(" + color.rgb + ", " + (0.9 * fade) + ")");
    glow.addColorStop(1, "rgba(" + color.rgb + ", 0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius * 3.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(255, 255, 255, " + (0.96 * fade) + ")";
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius * 0.72, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawBounce(ctx, bounce, now) {
    const age = now - bounce[0];
    if (age < 0 || age > MARKER_SEC) return;
    const fade = 1 - age / MARKER_SEC;
    const p = toCanvas({ x: bounce[1], y: bounce[2] });
    const color = colorForDir(bounce[3]);
    const base = Math.max(8, overlay.cssW * 0.014);
    const radius = base + age * Math.max(22, overlay.cssW * 0.034);
    const scale = strokeScale();
    ctx.lineWidth = 2.4 * scale;
    ctx.strokeStyle = "rgba(" + color.rgb + ", " + (0.92 * fade) + ")";
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, radius, radius * 0.62, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = "rgba(" + color.rgb + ", " + (0.5 * fade) + ")";
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, radius * 0.62, radius * 0.38, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "rgba(" + color.rgb + ", " + (0.34 * fade) + ")";
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(2.6, base * 0.3) * scale, 0, Math.PI * 2);
    ctx.fill();
  }

  function bounceDotRx() {
    return Math.max(4.25, Math.min(6.25, overlay.cssW * 0.00675));
  }

  function bounceDotRy(rx) {
    return rx * 0.42;
  }

  function bounceLabelFontPx(rx) {
    return Math.max(9.5, Math.min(12, Math.round(rx * 2.0)));
  }

  function bounceStart(index) {
    const rallies = overlay.rallies;
    const rally = rallies[index];
    if (!rally) return 0;
    const prevEnd = index > 0 ? ((rallies[index - 1] && rallies[index - 1].t1) || 0) + TRAIL_SEC : 0;
    return Math.max(prevEnd, (rally.t0 || 0) - 2.0);
  }

  function bounceMarkerWindow(index) {
    const rallies = overlay.rallies;
    const rally = rallies[index];
    if (!rally) return null;
    const start = bounceStart(index);
    const lingerEnd = (rally.t1 || rally.t0 || 0) + BOUNCE_LINGER_SEC;
    let end = lingerEnd;
    if (index + 1 < rallies.length) {
      end = Math.min(lingerEnd, bounceStart(index + 1));
    }
    return {
      start: start,
      end: end
    };
  }

  function findBounceRallyIndex(t) {
    const rallies = overlay.rallies;
    if (!rallies.length) return -1;
    for (let i = 0; i < rallies.length; i += 1) {
      const rally = rallies[i];
      if (!rally || !Array.isArray(rally.bounces) || !rally.bounces.length) continue;
      const win = bounceMarkerWindow(i);
      if (!win || t < win.start || t >= win.end) continue;
      return i;
    }
    return -1;
  }

  function bounceLabelCandidates(marker, rx, ry) {
    const x = marker.x;
    const y = marker.y;
    return [
      { x: x + rx + 4, y: y - ry - 2, align: "left", baseline: "bottom" },
      { x: x + rx + 4, y: y + ry + 2, align: "left", baseline: "top" },
      { x: x - rx - 4, y: y - ry - 2, align: "right", baseline: "bottom" },
      { x: x - rx - 4, y: y + ry + 2, align: "right", baseline: "top" },
      { x: x, y: y - ry - 2, align: "center", baseline: "bottom" },
      { x: x, y: y + ry + 2, align: "center", baseline: "top" }
    ];
  }

  function bounceLabelBox(candidate, textW, fontPx) {
    const pad = 1.4;
    let left;
    if (candidate.align === "left") left = candidate.x;
    else if (candidate.align === "right") left = candidate.x - textW;
    else left = candidate.x - textW / 2;
    let top;
    if (candidate.baseline === "bottom") top = candidate.y - fontPx;
    else if (candidate.baseline === "top") top = candidate.y;
    else top = candidate.y - fontPx / 2;
    return {
      left: left - pad,
      top: top - pad,
      right: left + textW + pad,
      bottom: top + fontPx + pad
    };
  }

  function bounceDotBox(marker, rx, ry) {
    return {
      left: marker.x - rx,
      top: marker.y - ry,
      right: marker.x + rx,
      bottom: marker.y + ry
    };
  }

  function boxesOverlap(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  function boxClearance(a, b) {
    const gapX = Math.max(0, Math.max(a.left - b.right, b.left - a.right));
    const gapY = Math.max(0, Math.max(a.top - b.bottom, b.top - a.bottom));
    if (gapX === 0 && gapY === 0) {
      const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      return -Math.min(overlapX, overlapY);
    }
    return Math.hypot(gapX, gapY);
  }

  function labelFitsCanvas(box) {
    return box.left >= 1 && box.top >= 1 && box.right <= overlay.cssW - 1 && box.bottom <= overlay.cssH - 1;
  }

  function layoutBounceMarkers(ctx, bounces, rx, ry, fontPx) {
    const markers = [];
    for (let i = 0; i < bounces.length; i += 1) {
      const bounce = bounces[i];
      markers.push({
        x: bounce[1] * overlay.cssW,
        y: bounce[2] * overlay.cssH,
        t: bounce[0],
        n: i + 1
      });
    }
    ctx.save();
    ctx.font = "700 " + fontPx + "px \"Noto Sans TC\", \"PingFang TC\", \"Microsoft JhengHei\", sans-serif";
    const placedLabels = [];
    const dotBoxes = markers.map(function (marker) {
      return bounceDotBox(marker, rx, ry);
    });
    for (let i = 0; i < markers.length; i += 1) {
      const marker = markers[i];
      const textW = Math.max(fontPx * 0.62, ctx.measureText(String(marker.n)).width);
      const candidates = bounceLabelCandidates(marker, rx, ry);
      let chosen = null;
      let fallback = null;
      let fallbackClearance = -Infinity;
      for (let c = 0; c < candidates.length; c += 1) {
        const candidate = candidates[c];
        const box = bounceLabelBox(candidate, textW, fontPx);
        let clearance = Infinity;
        let blocked = !labelFitsCanvas(box);
        for (let d = 0; d < dotBoxes.length; d += 1) {
          const gap = boxClearance(box, dotBoxes[d]);
          if (gap < clearance) clearance = gap;
          if (boxesOverlap(box, dotBoxes[d])) blocked = true;
        }
        for (let p = 0; p < placedLabels.length; p += 1) {
          const gap = boxClearance(box, placedLabels[p]);
          if (gap < clearance) clearance = gap;
          if (boxesOverlap(box, placedLabels[p])) blocked = true;
        }
        if (!blocked) {
          chosen = { candidate: candidate, box: box };
          break;
        }
        if (clearance > fallbackClearance) {
          fallbackClearance = clearance;
          fallback = { candidate: candidate, box: box };
        }
      }
      const placed = chosen || fallback || {
        candidate: candidates[0],
        box: bounceLabelBox(candidates[0], textW, fontPx)
      };
      marker.labelX = placed.candidate.x;
      marker.labelY = placed.candidate.y;
      marker.labelAlign = placed.candidate.align;
      marker.labelBaseline = placed.candidate.baseline;
      placedLabels.push(placed.box);
    }
    ctx.restore();
    return markers;
  }

  function drawNumberedBounceDot(ctx, marker, now, rx, ry) {
    const reached = now >= marker.t;
    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
    ctx.shadowBlur = 2.5;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 1;
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.ellipse(marker.x, marker.y, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    if (reached) {
      ctx.beginPath();
      ctx.ellipse(marker.x, marker.y, rx + 1.6, ry + 0.85, 0, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawNumberedBounceLabel(ctx, marker, fontPx) {
    ctx.save();
    ctx.font = "700 " + fontPx + "px \"Noto Sans TC\", \"PingFang TC\", \"Microsoft JhengHei\", sans-serif";
    ctx.textAlign = marker.labelAlign;
    ctx.textBaseline = marker.labelBaseline;
    ctx.lineJoin = "round";
    ctx.miterLimit = 2;
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = "rgba(11, 18, 32, 0.85)";
    ctx.strokeText(String(marker.n), marker.labelX, marker.labelY);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(String(marker.n), marker.labelX, marker.labelY);
    ctx.restore();
  }

  function drawNumberedBounces(ctx, bounces, now) {
    if (!bounces || !bounces.length) return;
    const rx = bounceDotRx();
    const ry = bounceDotRy(rx);
    const fontPx = bounceLabelFontPx(rx);
    const markers = layoutBounceMarkers(ctx, bounces, rx, ry, fontPx);
    for (let i = 0; i < markers.length; i += 1) {
      drawNumberedBounceDot(ctx, markers[i], now, rx, ry);
    }
    for (let i = 0; i < markers.length; i += 1) {
      drawNumberedBounceLabel(ctx, markers[i], fontPx);
    }
  }

  const SKELETON_MAX_GAP_SEC = 0.28;
  const SKELETON_PLAYER_COLORS = ["#4ade80", "#38bdf8", "#fbbf24", "#f472b6"];
  const SKELETON_BONES = [
    [5, 6], [5, 7], [7, 9], [6, 8], [8, 10],
    [11, 12], [5, 11], [6, 12],
    [11, 13], [13, 15], [12, 14], [14, 16],
    [0, 1], [0, 2], [1, 3], [2, 4]
  ];

  function skeletonScale() {
    const data = overlay.skeletonData;
    const scale = data && Number(data.scale);
    return isFinite(scale) && scale > 0 ? scale : 1000;
  }

  function skeletonKeyValid(person, k) {
    if (!person || person.length < 35) return false;
    const x = person[1 + 2 * k];
    const y = person[2 + 2 * k];
    return typeof x === "number" && typeof y === "number" && x !== -1 && y !== -1 && isFinite(x) && isFinite(y);
  }

  function skeletonToCanvas(x, y) {
    const scale = skeletonScale();
    return {
      x: (x / scale) * overlay.cssW,
      y: (y / scale) * overlay.cssH
    };
  }

  function lastSkeletonFrameAtOrBefore(frames, t) {
    let lo = 0;
    let hi = frames.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (frames[mid] && frames[mid][0] <= t) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }

  function skeletonPlayerNames() {
    const data = overlay.skeletonData;
    if (data && Array.isArray(data.players) && data.players.length) {
      return data.players.slice();
    }
    const cached = overlay.skeletonMatchCode && overlay.skeletonCache[overlay.skeletonMatchCode];
    if (cached && cached.data && Array.isArray(cached.data.players) && cached.data.players.length) {
      return cached.data.players.slice();
    }
    return Array.isArray(overlay.skeletonFallbackPlayers) ? overlay.skeletonFallbackPlayers.slice() : [];
  }

  function selectedSkeletonCount() {
    const selected = overlay.skeletonSelected || {};
    let n = 0;
    const names = skeletonPlayerNames();
    if (names.length) {
      for (let i = 0; i < names.length; i += 1) {
        if (selected[i] || selected[names[i]]) n += 1;
      }
      return n;
    }
    for (const key in selected) {
      if (Object.prototype.hasOwnProperty.call(selected, key) && selected[key]) n += 1;
    }
    return n;
  }

  function skeletonDrawingEnabled() {
    return !!(overlay.skeletonSourceAvailable && selectedSkeletonCount() > 0);
  }

  function isSkeletonPlayerSelected(playerIndex, playerName) {
    const selected = overlay.skeletonSelected || {};
    if (selected[playerIndex]) return true;
    if (playerName && selected[playerName]) return true;
    return false;
  }

  function findSkeletonRallyById(id) {
    const data = overlay.skeletonData;
    const rallies = data && Array.isArray(data.rallies) ? data.rallies : [];
    if (id == null || !rallies.length) return null;
    for (let i = 0; i < rallies.length; i += 1) {
      const rally = rallies[i];
      if (rally && rally.id === id) return rally;
    }
    return null;
  }

  function findSkeletonRallyByWindow(t) {
    const data = overlay.skeletonData;
    const rallies = data && Array.isArray(data.rallies) ? data.rallies : [];
    for (let i = 0; i < rallies.length; i += 1) {
      const rally = rallies[i];
      if (!rally) continue;
      const start = Number(rally.win_start);
      const end = Number(rally.win_end);
      if (!isFinite(start) || !isFinite(end)) continue;
      if (t >= start && t < end) return rally;
    }
    return null;
  }

  function findSkeletonRally(t) {
    const bounceIdx = findBounceRallyIndex(t);
    if (bounceIdx < 0) return null;
    const bounceRally = overlay.rallies[bounceIdx];
    const byId = bounceRally ? findSkeletonRallyById(bounceRally.id) : null;
    if (byId) return byId;
    return findSkeletonRallyByWindow(t);
  }

  function copySkeletonPerson(person) {
    return person ? person.slice() : null;
  }

  function personByPlayerIndex(people, playerIndex) {
    const list = Array.isArray(people) ? people : [];
    for (let i = 0; i < list.length; i += 1) {
      const person = list[i];
      if (person && person.length >= 35 && person[0] === playerIndex) return person;
    }
    return null;
  }

  function interpolateSkeletonPerson(a, b, u) {
    const out = [a[0]];
    for (let k = 0; k < 17; k += 1) {
      const aOk = skeletonKeyValid(a, k);
      const bOk = skeletonKeyValid(b, k);
      if (aOk && bOk) {
        const ax = a[1 + 2 * k];
        const ay = a[2 + 2 * k];
        const bx = b[1 + 2 * k];
        const by = b[2 + 2 * k];
        out.push(ax + (bx - ax) * u, ay + (by - ay) * u);
      } else {
        out.push(-1, -1);
      }
    }
    return out;
  }

  function peopleForSkeletonTime(frames, t) {
    if (!frames || !frames.length) return [];
    const firstT = frames[0] && frames[0][0];
    const lastT = frames[frames.length - 1] && frames[frames.length - 1][0];
    if (!isFinite(firstT) || !isFinite(lastT)) return [];
    if (t < firstT) {
      if (firstT - t > 0.20) return [];
      const src = Array.isArray(frames[0][1]) ? frames[0][1] : [];
      return src.map(copySkeletonPerson).filter(Boolean);
    }
    if (t > lastT) {
      if (t - lastT > 0.20) return [];
      const last = frames[frames.length - 1];
      const src = last && Array.isArray(last[1]) ? last[1] : [];
      return src.map(copySkeletonPerson).filter(Boolean);
    }
    const i = lastSkeletonFrameAtOrBefore(frames, t);
    if (i < 0) return [];
    const a = frames[i];
    if (!a) return [];
    if (Math.abs(t - a[0]) < 1e-6 || i + 1 >= frames.length) {
      const src = Array.isArray(a[1]) ? a[1] : [];
      return src.map(copySkeletonPerson).filter(Boolean);
    }
    const b = frames[i + 1];
    if (!b) {
      const src = Array.isArray(a[1]) ? a[1] : [];
      return src.map(copySkeletonPerson).filter(Boolean);
    }
    const gap = b[0] - a[0];
    if (!(gap > 0) || gap > SKELETON_MAX_GAP_SEC) return [];
    const u = (t - a[0]) / gap;
    const people = [];
    const names = skeletonPlayerNames();
    const count = Math.max(4, names.length);
    for (let p = 0; p < count; p += 1) {
      const pa = personByPlayerIndex(a[1], p);
      const pb = personByPlayerIndex(b[1], p);
      if (pa && pb) people.push(interpolateSkeletonPerson(pa, pb, u));
    }
    return people;
  }

  function skeletonColorForPlayer(playerIndex) {
    if (playerIndex >= 0 && playerIndex < SKELETON_PLAYER_COLORS.length) {
      return SKELETON_PLAYER_COLORS[playerIndex];
    }
    return SKELETON_PLAYER_COLORS[0];
  }

  function drawSkeletonPerson(ctx, person) {
    if (!person || person.length < 35) return;
    const playerIndex = person[0];
    if (typeof playerIndex !== "number" || playerIndex < 0) return;
    const names = skeletonPlayerNames();
    const playerName = names[playerIndex] || "";
    if (!isSkeletonPlayerSelected(playerIndex, playerName)) return;
    const color = skeletonColorForPlayer(playerIndex);
    const lineW = Math.max(1.6, Math.min(2.8, overlay.cssW * 0.0028));
    const jointR = Math.max(1.7, Math.min(3.0, overlay.cssW * 0.0031));
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = lineW;
    for (let i = 0; i < SKELETON_BONES.length; i += 1) {
      const a = SKELETON_BONES[i][0];
      const b = SKELETON_BONES[i][1];
      if (!skeletonKeyValid(person, a) || !skeletonKeyValid(person, b)) continue;
      const pa = skeletonToCanvas(person[1 + 2 * a], person[2 + 2 * a]);
      const pb = skeletonToCanvas(person[1 + 2 * b], person[2 + 2 * b]);
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
    }
    for (let k = 0; k < 17; k += 1) {
      if (!skeletonKeyValid(person, k)) continue;
      const p = skeletonToCanvas(person[1 + 2 * k], person[2 + 2 * k]);
      ctx.beginPath();
      ctx.arc(p.x, p.y, jointR, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawSkeletons(ctx, t) {
    if (!skeletonDrawingEnabled() || !overlay.skeletonData) return;
    if (Number(overlay.skeletonData.version) !== 2) return;
    const bounceIdx = findBounceRallyIndex(t);
    if (bounceIdx < 0) return;
    const rally = findSkeletonRally(t);
    if (!rally) return;
    const frames = Array.isArray(rally.frames) ? rally.frames : [];
    const people = peopleForSkeletonTime(frames, t);
    if (!people.length) return;
    for (let i = 0; i < people.length; i += 1) {
      drawSkeletonPerson(ctx, people[i]);
    }
  }

  function overlayActive() {
    return trajectoryVisible() ||
      (overlay.bouncesAvailable && overlay.bouncesEnabled) ||
      skeletonDrawingEnabled();
  }

  function drawHit(ctx, hit, now) {
    const age = now - hit[0];
    if (age < 0 || age > HIT_SEC) return;
    const fade = 1 - age / HIT_SEC;
    const p = toCanvas({ x: hit[1], y: hit[2] });
    const pulse = 1 + Math.sin(Math.min(1, age / 0.18) * Math.PI) * 0.4;
    const radius = Math.max(8, overlay.cssW * 0.013) * pulse;
    const scale = strokeScale();
    ctx.lineWidth = 2.4 * scale;
    ctx.strokeStyle = "rgba(255, 92, 92, " + (0.95 * fade) + ")";
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = "rgba(255, 255, 255, " + (0.92 * fade) + ")";
    ctx.lineWidth = 1.6 * scale;
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius * 0.55, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "rgba(255, 255, 255, " + (0.96 * fade) + ")";
    ctx.beginPath();
    ctx.arc(p.x, p.y, 2.6 * scale, 0, Math.PI * 2);
    ctx.fill();
  }

  function clearCanvas() {
    if (!overlay.ctx) return;
    overlay.ctx.clearRect(0, 0, overlay.cssW, overlay.cssH);
  }

  function resizeCanvas() {
    if (!overlay.canvas || !overlay.frame) return false;
    const rect = overlay.frame.getBoundingClientRect();
    const cssW = Math.max(1, rect.width);
    const cssH = Math.max(1, rect.height);
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 3));
    if (Math.abs(cssW - overlay.cssW) < 0.5 && Math.abs(cssH - overlay.cssH) < 0.5 && dpr === overlay.dpr) {
      return false;
    }
    overlay.cssW = cssW;
    overlay.cssH = cssH;
    overlay.dpr = dpr;
    overlay.canvas.width = Math.max(1, Math.round(cssW * dpr));
    overlay.canvas.height = Math.max(1, Math.round(cssH * dpr));
    overlay.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return true;
  }

  function drawFrame() {
    if (!overlay.ctx) return;
    resizeCanvas();
    clearCanvas();
    if (!overlayActive()) return;
    const t = overlayTime();
    const ctx = overlay.ctx;
    if (skeletonDrawingEnabled()) drawSkeletons(ctx, t);
    if (trajectoryVisible()) {
      const idx = findRallyIndex(t);
      if (idx >= 0) {
        const rally = overlay.rallies[idx];
        const bounces = rally.bounces || [];
        const hits = rally.hits || [];
        for (let i = 0; i < bounces.length; i += 1) drawBounce(ctx, bounces[i], t);
        drawComet(ctx, collectTrail(rally.pts, t), t);
        for (let i = 0; i < hits.length; i += 1) drawHit(ctx, hits[i], t);
      }
    }
    if (overlay.bouncesEnabled) {
      const bounceIdx = findBounceRallyIndex(t);
      if (bounceIdx >= 0) {
        drawNumberedBounces(ctx, overlay.rallies[bounceIdx].bounces || [], t);
      }
    }
  }

  function loop() {
    overlay.raf = 0;
    if (!overlayActive()) {
      clearCanvas();
      return;
    }
    drawFrame();
    overlay.raf = window.requestAnimationFrame(loop);
  }

  function startLoop() {
    if (overlay.raf || !overlayActive()) return;
    overlay.raf = window.requestAnimationFrame(loop);
  }

  function stopLoop() {
    if (overlay.raf) {
      window.cancelAnimationFrame(overlay.raf);
      overlay.raf = 0;
    }
  }

  function updateToggle() {
    const btn = overlay.toggle;
    const bounceBtn = overlay.bounceToggle;
    const canvas = overlay.canvas;
    if (canvas) canvas.classList.toggle("is-off", !overlayActive());
    overlay.enabled = trajectoryVisible();
    if (overlay.widthWrap) overlay.widthWrap.hidden = !overlay.available;
    if (btn) {
      if (!overlay.available) {
        btn.hidden = true;
        btn.setAttribute("aria-pressed", "false");
        btn.setAttribute("aria-expanded", "false");
      } else {
        btn.hidden = false;
        const shown = overlay.widthScale > 0;
        const label = shown ? ("球軌跡 " + formatWidthScale(overlay.widthScale)) : "球軌跡 關";
        btn.setAttribute("aria-pressed", shown ? "true" : "false");
        btn.setAttribute("aria-label", shown ? ("球軌跡寬度 " + formatWidthScale(overlay.widthScale)) : "球軌跡寬度 0（隱藏）");
        btn.textContent = label;
      }
    }
    if (bounceBtn) {
      if (!overlay.bouncesAvailable) {
        bounceBtn.hidden = true;
        bounceBtn.setAttribute("aria-pressed", "false");
      } else {
        bounceBtn.hidden = false;
        bounceBtn.setAttribute("aria-pressed", overlay.bouncesEnabled ? "true" : "false");
        bounceBtn.textContent = overlay.bouncesEnabled ? "隱藏落球點" : "顯示落球點";
      }
    }
    const skeletonBtn = overlay.skeletonToggle;
    const skeletonWrap = overlay.skeletonWrap;
    overlay.skeletonEnabled = skeletonDrawingEnabled();
    if (skeletonWrap) skeletonWrap.hidden = !overlay.skeletonSourceAvailable;
    if (skeletonBtn) {
      if (!overlay.skeletonSourceAvailable) {
        skeletonBtn.hidden = true;
        skeletonBtn.disabled = true;
        skeletonBtn.setAttribute("aria-pressed", "false");
        skeletonBtn.setAttribute("aria-expanded", "false");
        skeletonBtn.textContent = "顯示骨架";
      } else {
        skeletonBtn.hidden = false;
        skeletonBtn.disabled = false;
        skeletonBtn.setAttribute("aria-pressed", overlay.skeletonEnabled ? "true" : "false");
      }
    }
  }

  function syncOverlayPlayback() {
    updateToggle();
    if (overlayActive()) {
      syncClock(true);
      startLoop();
      drawFrame();
    } else {
      overlay.previewTime = null;
      stopLoop();
      clearCanvas();
    }
  }

  function setEnabled(enabled) {
    setWidthScale(enabled ? (overlay.widthScale > 0 ? overlay.widthScale : DEFAULT_WIDTH_SCALE) : 0);
  }

  function setWidthScale(value) {
    overlay.widthScale = clampWidthScale(value);
    overlay.enabled = trajectoryVisible();
    syncOverlayPlayback();
    return overlay.widthScale;
  }

  function setBouncesEnabled(enabled) {
    overlay.bouncesEnabled = !!enabled && overlay.bouncesAvailable;
    syncOverlayPlayback();
  }

  function resetData() {
    overlay.rallies = [];
    overlay.available = false;
    overlay.enabled = false;
    overlay.bouncesAvailable = false;
    overlay.bouncesEnabled = false;
    overlay.activeIdx = 0;
    overlay.previewTime = null;
    stopLoop();
    clearCanvas();
    updateToggle();
    if (overlayActive()) startLoop();
  }

  function resolveSkeletonUrl(url) {
    if (!url) return "";
    const path = String(url);
    if (path.charAt(0) === "/") return "." + path;
    if (path.charAt(0) === ".") return path;
    return "./" + path;
  }

  function applySkeletonData(matchCode, data) {
    if (overlay.skeletonMatchCode !== matchCode) return;
    overlay.skeletonData = data || null;
    overlay.skeletonActiveIdx = 0;
    if (data && Array.isArray(data.players)) overlay.skeletonPlayers = data.players.slice();
    updateToggle();
    syncOverlayPlayback();
    if (typeof overlay.hooks.onSkeletonData === "function") {
      overlay.hooks.onSkeletonData(overlay.skeletonPlayers.slice());
    }
  }

  function resetSkeletonSelection() {
    overlay.skeletonSelected = {};
    overlay.skeletonEnabled = false;
  }

  function normalizeSkeletonSelection(selection) {
    const names = skeletonPlayerNames();
    const next = {};
    if (!selection) return next;
    if (Array.isArray(selection)) {
      for (let i = 0; i < selection.length; i += 1) {
        const item = selection[i];
        if (typeof item === "number" && item >= 0) next[item] = true;
        else if (typeof item === "string" && item) {
          const idx = names.indexOf(item);
          if (idx >= 0) next[idx] = true;
          else next[item] = true;
        }
      }
      return next;
    }
    if (typeof selection === "object") {
      for (const key in selection) {
        if (!Object.prototype.hasOwnProperty.call(selection, key) || !selection[key]) continue;
        const asNum = Number(key);
        if (String(asNum) === String(key) && asNum >= 0) next[asNum] = true;
        else {
          const idx = names.indexOf(key);
          if (idx >= 0) next[idx] = true;
          else next[key] = true;
        }
      }
    }
    return next;
  }

  async function loadSkeletonsForCurrentMatch() {
    const matchCode = overlay.skeletonMatchCode;
    const url = overlay.skeletonUrl;
    if (!overlay.skeletonSourceAvailable || !matchCode || !url) {
      overlay.skeletonData = null;
      updateToggle();
      return false;
    }
    const cached = overlay.skeletonCache[matchCode];
    if (cached && cached.data) {
      applySkeletonData(matchCode, cached.data);
      return true;
    }
    const token = ++overlay.skeletonLoadToken;
    try {
      const response = await fetch(resolveSkeletonUrl(url), { cache: "no-store" });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const data = await response.json();
      if (token !== overlay.skeletonLoadToken || overlay.skeletonMatchCode !== matchCode) return false;
      if (!data || !Array.isArray(data.rallies)) throw new Error("invalid skeleton json");
      overlay.skeletonCache[matchCode] = { data: data };
      applySkeletonData(matchCode, data);
      return true;
    } catch (err) {
      if (token !== overlay.skeletonLoadToken || overlay.skeletonMatchCode !== matchCode) return false;
      console.warn("無法載入骨架資料", matchCode, err);
      overlay.skeletonData = null;
      updateToggle();
      syncOverlayPlayback();
      return false;
    }
  }

  function setSkeletonMatch(options) {
    const opts = options || {};
    overlay.skeletonMatchCode = opts.matchCode || "";
    overlay.skeletonUrl = opts.url || "";
    overlay.skeletonSourceAvailable = !!(opts.url && opts.matchCode);
    overlay.skeletonData = null;
    overlay.skeletonActiveIdx = 0;
    overlay.skeletonLoadToken += 1;
    overlay.skeletonFallbackPlayers = Array.isArray(opts.players) ? opts.players.slice() : [];
    overlay.skeletonPlayers = overlay.skeletonFallbackPlayers.slice();
    resetSkeletonSelection();
    const cached = overlay.skeletonMatchCode && overlay.skeletonCache[overlay.skeletonMatchCode];
    if (cached && cached.data && Array.isArray(cached.data.players)) {
      overlay.skeletonPlayers = cached.data.players.slice();
    }
    updateToggle();
    syncOverlayPlayback();
  }

  function setSkeletonEnabled(enabled) {
    if (!enabled) {
      resetSkeletonSelection();
      updateToggle();
      syncOverlayPlayback();
      return false;
    }
    const names = skeletonPlayerNames();
    const all = [];
    for (let i = 0; i < Math.max(names.length, 4); i += 1) all.push(i);
    return setSelectedSkeletonPlayers(all).length > 0;
  }

  function setSelectedSkeletonPlayers(selection) {
    overlay.skeletonSelected = normalizeSkeletonSelection(selection);
    overlay.skeletonEnabled = skeletonDrawingEnabled();
    updateToggle();
    if (overlay.skeletonEnabled) {
      loadSkeletonsForCurrentMatch();
    } else {
      syncOverlayPlayback();
    }
    return getSelectedSkeletonPlayers();
  }

  function getSelectedSkeletonPlayers() {
    const names = skeletonPlayerNames();
    const out = [];
    const selected = overlay.skeletonSelected || {};
    if (names.length) {
      for (let i = 0; i < names.length; i += 1) {
        if (selected[i] || selected[names[i]]) out.push(names[i]);
      }
      return out;
    }
    for (const key in selected) {
      if (Object.prototype.hasOwnProperty.call(selected, key) && selected[key]) out.push(key);
    }
    return out;
  }

  function ensureSkeletonPlayersLoaded() {
    if (!overlay.skeletonSourceAvailable) return Promise.resolve([]);
    return loadSkeletonsForCurrentMatch().then(function () {
      return skeletonPlayerNames();
    });
  }

  async function load(url) {
    const token = ++overlay.loadToken;
    resetData();
    if (!url) return false;
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) return false;
      const data = await response.json();
      if (token !== overlay.loadToken) return false;
      const rallies = Array.isArray(data && data.rallies) ? data.rallies.slice() : [];
      rallies.sort(function (a, b) { return (a.t0 || 0) - (b.t0 || 0); });
      overlay.rallies = rallies;
      overlay.available = rallies.some(function (rally) {
        return rally && Array.isArray(rally.pts) && rally.pts.length;
      });
      overlay.bouncesAvailable = rallies.some(function (rally) {
        return rally && Array.isArray(rally.bounces) && rally.bounces.length;
      });
      overlay.enabled = trajectoryVisible();
      overlay.bouncesEnabled = overlay.bouncesAvailable;
      updateToggle();
      if (overlayActive()) {
        resizeCanvas();
        syncClock(true);
        startLoop();
      }
      return overlay.available;
    } catch (err) {
      if (token !== overlay.loadToken) return false;
      resetData();
      return false;
    }
  }

  function notifyPlayer() {
    overlay.previewTime = null;
    overlay.lastPollAt = 0;
    syncClock(true);
    if (overlayActive()) {
      startLoop();
      drawFrame();
    }
  }

  function previewAt(sec) {
    overlay.previewTime = Math.max(0, Number(sec) || 0);
    if (overlayActive()) {
      startLoop();
      drawFrame();
    }
    return overlay.previewTime;
  }

  function canvasHasInk() {
    if (!overlay.canvas || !overlay.ctx) return false;
    const w = overlay.canvas.width;
    const h = overlay.canvas.height;
    if (!w || !h) return false;
    const sample = overlay.ctx.getImageData(0, 0, w, h).data;
    for (let i = 3; i < sample.length; i += 16) {
      if (sample[i] > 12) return true;
    }
    return false;
  }

  function bindResize() {
    if (overlay.resizeObserver || !overlay.frame) return;
    if (typeof ResizeObserver === "function") {
      overlay.resizeObserver = new ResizeObserver(function () {
        resizeCanvas();
        if (overlayActive()) drawFrame();
      });
      overlay.resizeObserver.observe(overlay.frame);
    }
    window.addEventListener("resize", function () {
      resizeCanvas();
      if (overlayActive()) drawFrame();
    });
  }

  function init(options) {
    overlay.canvas = options.canvas;
    overlay.frame = options.frame;
    overlay.toggle = options.toggle;
    overlay.widthWrap = options.widthWrap || (options.toggle && options.toggle.parentElement) || null;
    overlay.bounceToggle = options.bounceToggle || null;
    overlay.skeletonToggle = options.skeletonToggle || null;
    overlay.skeletonWrap = options.skeletonWrap || (options.skeletonToggle && options.skeletonToggle.parentElement) || null;
    overlay.ctx = overlay.canvas ? overlay.canvas.getContext("2d") : null;
    overlay.hooks.getPlayer = options.getPlayer || overlay.hooks.getPlayer;
    overlay.hooks.isPlayerReady = options.isPlayerReady || overlay.hooks.isPlayerReady;
    overlay.hooks.getFallbackTime = options.getFallbackTime || overlay.hooks.getFallbackTime;
    overlay.hooks.getLastSeek = options.getLastSeek || overlay.hooks.getLastSeek;
    overlay.hooks.onSkeletonData = options.onSkeletonData || overlay.hooks.onSkeletonData;
    if (overlay.bounceToggle) {
      overlay.bounceToggle.addEventListener("click", function () {
        setBouncesEnabled(!overlay.bouncesEnabled);
      });
    }
    bindResize();
    resizeCanvas();
    updateToggle();
  }

  window.TTTrajectory = {
    init: init,
    load: load,
    setEnabled: setEnabled,
    setWidthScale: setWidthScale,
    getWidthScale: function () { return overlay.widthScale; },
    isEnabled: function () { return trajectoryVisible(); },
    isAvailable: function () { return overlay.available; },
    setBouncesEnabled: setBouncesEnabled,
    isBouncesEnabled: function () { return overlay.bouncesEnabled; },
    hasBounces: function () { return overlay.bouncesAvailable; },
    setSkeletonMatch: setSkeletonMatch,
    setSkeletonEnabled: setSkeletonEnabled,
    isSkeletonEnabled: function () { return skeletonDrawingEnabled(); },
    hasSkeletons: function () { return overlay.skeletonSourceAvailable; },
    isSkeletonLoaded: function () { return !!(overlay.skeletonData && overlay.skeletonData.rallies && overlay.skeletonData.rallies.length); },
    getSkeletonPlayers: function () { return skeletonPlayerNames(); },
    getSelectedSkeletonPlayers: getSelectedSkeletonPlayers,
    setSelectedSkeletonPlayers: setSelectedSkeletonPlayers,
    ensureSkeletonPlayersLoaded: ensureSkeletonPlayersLoaded,
    getSkeletonPlayerColors: function () { return SKELETON_PLAYER_COLORS.slice(); },
    bounceStart: bounceStart,
    bounceMarkerWindow: bounceMarkerWindow,
    findBounceRallyIndex: findBounceRallyIndex,
    notifyPlayer: notifyPlayer,
    previewAt: previewAt,
    getTime: overlayTime,
    getRallyIndex: function () { return overlay.activeIdx; },
    findRallyIndex: findRallyIndex,
    canvasHasInk: canvasHasInk,
    getCanvasSize: function () {
      return {
        cssW: overlay.cssW,
        cssH: overlay.cssH,
        dpr: overlay.dpr,
        pixelW: overlay.canvas ? overlay.canvas.width : 0,
        pixelH: overlay.canvas ? overlay.canvas.height : 0
      };
    },
    getRallies: function () { return overlay.rallies; }
  };
})();
