(function () {
  "use strict";

  let PLAYERS = [];
  let PRESETS = [
    { id: "all", label: "全部", game: "ALL", server: "ALL", receiver: "ALL", type: "ALL" }
  ];

  const state = {
    matches: [],
    matchId: "",
    data: null,
    originalJson: "",
    game: "ALL",
    server: "ALL",
    receiver: "ALL",
    type: "ALL",
    selectedId: null,
    scoreboardVisible: true,
    playbackSec: 0,
    playingGameNum: 1,
    trajVisible: true,
    trajWidthScale: 0.30,
    trajWidthOpen: false,
    bouncesVisible: true,
    skeletonPlayers: [],
    skeletonSelected: [],
    skeletonMenuOpen: false,
    barPlaybackRate: 0.40,
    barSpeedOpen: false,
    requestedPlaybackRate: 1,
    slowMoLock: null,
    manualHighlightIds: {}
  };

  const MANUAL_HIGHLIGHT_KEY_PREFIX = "tt_manual_highlights_v1:";
  const TIMELINE_HEIGHT = 154;
  const HIGHLIGHT_TOP = 18;
  const HIGHLIGHT_BASELINE = 44;
  const HIGHLIGHT_ARROW_HEIGHT = { 1: 11, 2: 19, 3: 26 };
  const HIGHLIGHT_GOLD = "#fbbf24";
  const HIGHLIGHT_RED = "#ef4444";
  const GAME_BAND_Y = 54;
  const TRACK_Y = 92;
  const BAR_CENTER_Y = 95;
  const RALLY_LABEL_Y = 128;
  const PLAYHEAD_LINE_Y1 = 16;
  const PLAYHEAD_MARKER_TOP = 46;

  let ytPlayer = null;
  let ytReady = false;
  let pendingSeekSec = null;
  let currentVideoId = "";
  let lastSeek = null;
  let resizeTimer = null;
  let playheadTimer = null;
  let suppressFollowUntil = 0;
  let lastFollowRallyId = null;
  let lastSeekAt = 0;

  const els = {};

  function $(id) {
    return document.getElementById(id);
  }

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function teamLabel(team) {
    return (team || []).filter(Boolean).join("/");
  }

  function matchTypeLabel(type) {
    if (type === "doubles") return "雙打";
    if (type === "singles") return "單打";
    return type || "";
  }

  function hasScoreValue(value) {
    return value != null && String(value).trim() !== "";
  }

  function formatScoreValue(value) {
    return hasScoreValue(value) ? String(value) : "—";
  }

  function formatScorePair(before, after) {
    return formatScoreValue(before) + " → " + formatScoreValue(after);
  }

  function uniquePlayers(list) {
    const seen = {};
    const out = [];
    (list || []).forEach(function (name) {
      if (!name || seen[name]) return;
      seen[name] = true;
      out.push(name);
    });
    return out;
  }

  function matchTeams(data, entry) {
    return {
      teamA: (data && data.team_a) || (entry && entry.team_a) || [],
      teamB: (data && data.team_b) || (entry && entry.team_b) || []
    };
  }

  function derivePlayers(data, entry) {
    const teams = matchTeams(data, entry);
    return uniquePlayers([].concat(teams.teamA, teams.teamB));
  }

  function lastGameNum(data) {
    const games = (data && data.games) || [];
    if (games.length) return games[games.length - 1].game_num;
    if (data && data.summary && data.summary.total_games) return data.summary.total_games;
    return 1;
  }

  function firstPlayerWithBH(data, players) {
    const stats = data && data.summary && data.summary.serve_stats_by_player;
    if (stats) {
      for (let i = 0; i < players.length; i += 1) {
        const st = stats[players[i]];
        if (st && Number(st.backhand) > 0) return players[i];
      }
    }
    const rallies = (data && data.rallies) || [];
    for (let i = 0; i < players.length; i += 1) {
      const name = players[i];
      if (rallies.some(function (r) { return r.server === name && r.serve_type === "反手發球"; })) {
        return name;
      }
    }
    return players[0] || "";
  }

  function buildPresets(data, entry) {
    const teams = matchTeams(data, entry);
    const players = derivePlayers(data, entry);
    const presets = [
      { id: "all", label: "全部", game: "ALL", server: "ALL", receiver: "ALL", type: "ALL" }
    ];
    let featured = "";
    let opponent = "";
    if (players.indexOf("Alvin") !== -1) {
      featured = "Alvin";
      opponent = teams.teamA.indexOf("Alvin") !== -1 ? (teams.teamB[0] || "") : (teams.teamA[0] || "");
    } else if (teams.teamA[0] && teams.teamB[0]) {
      featured = teams.teamA[0];
      opponent = teams.teamB[0];
    }
    if (featured && opponent && featured !== opponent) {
      presets.push({
        id: "featured-recv-opp",
        label: featured + " 接 " + opponent,
        game: "ALL",
        server: opponent,
        receiver: featured,
        type: "ALL"
      });
      presets.push({
        id: "opp-recv-featured",
        label: opponent + " 接 " + featured,
        game: "ALL",
        server: featured,
        receiver: opponent,
        type: "ALL"
      });
    }
    const bhPlayer = players.indexOf("Alvin") !== -1 ? "Alvin" : firstPlayerWithBH(data, players);
    if (bhPlayer) {
      presets.push({
        id: "bh-serve",
        label: bhPlayer + " 反手發球",
        game: "ALL",
        server: bhPlayer,
        receiver: "ALL",
        type: "反手發球"
      });
    }
    const last = lastGameNum(data);
    if (last) {
      presets.push({
        id: "game" + last,
        label: "第 " + last + " 局",
        game: String(last),
        server: "ALL",
        receiver: "ALL",
        type: "ALL"
      });
    }
    return presets;
  }

  function renderFooter() {
    if (!els.footerNote) return;
    const names = PLAYERS.length ? PLAYERS.join("、") : "";
    els.footerNote.textContent = "資料來源為電腦視覺、骨架與語音辨識交叉分析結果。球員名稱僅顯示 " + names + "。";
  }

  function chapterSignature(games) {
    return (games || []).map(function (game) {
      return [game.game_num, game.start_sec, game.end_sec, game.duration_sec].join(":");
    }).join("|");
  }

  function serveAlgoLabel(data) {
    const algo = (data && (data.serve_algo || (data.summary && data.summary.serve_algo))) || "";
    if (algo === "v4.1_universal_serve_v41_4corner_fhbh") {
      return "V4.1 單雙打通用防骨牌發球偵測 + V4.1 四角落通用物理正反手分類";
    }
    if (algo === "v4.1_universal_serve_v4_physics_fhbh") {
      return "V4.1 單雙打通用防骨牌發球偵測 + V4 手臂與轉腰物理正反手分類";
    }
    if (algo === "v4_ball_verified_deuce_v4_physics_fhbh") {
      return "V4 球軌跡驗證＋單局 Deuce 轉折點偵測 + V4 手臂與轉腰物理正反手分類";
    }
    if (algo === "v4_ball_verified_deuce_v3_universal_fhbh") {
      return "V4 球軌跡驗證＋單局 Deuce 轉折點偵測 + V3 通用正反手生物力學分類";
    }
    if (algo === "v3_pure_vision_serve_v3_universal_fhbh") {
      return "V3 純視覺發球點偵測 + V3 通用正反手生物力學分類";
    }
    if (algo === "v3_pure_vision_serve_v2_skeleton_fhbh") {
      return "V3 純視覺發球點偵測 + V2 骨架正反手分類";
    }
    if (algo === "v2_pure_skeleton") return "V2 純骨架發球分析";
    return algo;
  }

  function formatSwapClock(sec) {
    const n = Number(sec);
    if (!isFinite(n)) return "";
    const m = Math.floor(n / 60);
    const s = n - m * 60;
    const whole = Math.floor(s);
    const tenth = Math.round((s - whole) * 10);
    if (tenth) {
      return String(m).padStart(2, "0") + ":" + String(whole).padStart(2, "0") + "." + tenth;
    }
    return String(m).padStart(2, "0") + ":" + String(whole).padStart(2, "0");
  }

  function formatClock(sec) {
    const total = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
  }

  function getSeekSec(rally) {
    if (!rally) return 0;
    if (typeof rally.yt_seek_sec === "number") return Math.max(0, rally.yt_seek_sec);
    if (typeof rally.yt_start_sec === "number") return Math.max(0, rally.yt_start_sec);
    const serve = typeof rally.serve_sec === "number" ? rally.serve_sec : rally.start_sec;
    return Math.max(0, Number(serve) - 2);
  }

  function clampBarPlaybackRate(value) {
    const n = Number(value);
    if (!isFinite(n)) return 0.40;
    const stepped = Math.round(n / 0.05) * 0.05;
    return Math.max(0.25, Math.min(1, Math.round(stepped * 100) / 100));
  }

  function formatBarRateTwo(value) {
    return clampBarPlaybackRate(value).toFixed(2);
  }

  function formatBarRateButton(value) {
    const n = clampBarPlaybackRate(value);
    if (Math.abs(n - 1) < 0.001) return "1.0";
    const tenths = Math.round(n * 10) / 10;
    if (Math.abs(n - tenths) < 0.001) return n.toFixed(1);
    return n.toFixed(2);
  }

  function barRateValueText(value) {
    const text = formatBarRateTwo(value) + "×";
    return clampBarPlaybackRate(value) >= 1 ? (text + "（正常）") : text;
  }

  function findRallyById(rallyId) {
    if (!state.data || !state.data.rallies) return null;
    return state.data.rallies.find(function (r) { return r.rally_id === rallyId; }) || null;
  }

  function nextMatchRally(rally) {
    const rallies = (state.data && state.data.rallies) || [];
    for (let i = 0; i < rallies.length; i += 1) {
      if (rallies[i].rally_id === rally.rally_id) return rallies[i + 1] || null;
    }
    return null;
  }

  function findTrajectoryRally(rally) {
    if (!rally || !window.TTTrajectory || typeof window.TTTrajectory.getRallies !== "function") return null;
    const list = window.TTTrajectory.getRallies() || [];
    if (!list.length) return null;
    const id = rally.rally_id;
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (item && (item.id === id || item.rally_id === id)) return item;
    }
    const stamp = Number(rally.start_sec);
    let best = null;
    let bestDist = Infinity;
    for (let i = 0; i < list.length; i += 1) {
      const t0 = Number(list[i] && list[i].t0);
      if (!isFinite(t0) || !isFinite(stamp)) continue;
      const dist = Math.abs(t0 - stamp);
      if (dist < bestDist) {
        best = list[i];
        bestDist = dist;
      }
    }
    return best;
  }

  function findTrajectoryRallyForBounces(rally) {
    if (!rally || !window.TTTrajectory || typeof window.TTTrajectory.getRallies !== "function") return null;
    const list = window.TTTrajectory.getRallies() || [];
    if (!list.length) return null;
    const id = rally.rally_id;
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (item && (item.id === id || item.rally_id === id)) return item;
    }
    const stamp = Number(rally.start_sec);
    if (!isFinite(stamp)) return null;
    let best = null;
    let bestDist = Infinity;
    for (let i = 0; i < list.length; i += 1) {
      const t0 = Number(list[i] && list[i].t0);
      if (!isFinite(t0)) continue;
      const dist = Math.abs(t0 - stamp);
      if (dist < bestDist) {
        best = list[i];
        bestDist = dist;
      }
    }
    return bestDist <= 2 ? best : null;
  }

  function rallyBounceCount(rally) {
    const traj = findTrajectoryRallyForBounces(rally);
    if (!traj || !Array.isArray(traj.bounces)) return 0;
    return traj.bounces.length;
  }

  function autoHighlightTier(bounceCount) {
    const n = Number(bounceCount) || 0;
    if (n >= 8) return 3;
    if (n >= 6) return 2;
    if (n >= 4) return 1;
    return 0;
  }

  function manualHighlightStorageKey(matchId) {
    return MANUAL_HIGHLIGHT_KEY_PREFIX + String(matchId || "");
  }

  function loadManualHighlights(matchId) {
    state.manualHighlightIds = {};
    if (!matchId) return;
    try {
      const raw = window.localStorage.getItem(manualHighlightStorageKey(matchId));
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      parsed.forEach(function (id) {
        const rallyId = Number(id);
        if (isFinite(rallyId)) state.manualHighlightIds[rallyId] = true;
      });
    } catch (err) {
      state.manualHighlightIds = {};
    }
  }

  function saveManualHighlights() {
    if (!state.matchId) return;
    const ids = Object.keys(state.manualHighlightIds)
      .filter(function (id) { return state.manualHighlightIds[id]; })
      .map(function (id) { return Number(id); })
      .filter(function (id) { return isFinite(id); })
      .sort(function (a, b) { return a - b; });
    try {
      window.localStorage.setItem(manualHighlightStorageKey(state.matchId), JSON.stringify(ids));
    } catch (err) {
      // Ignore quota / private-mode failures; in-memory highlights still work.
    }
  }

  function isManuallyHighlighted(rallyId) {
    return !!state.manualHighlightIds[Number(rallyId)];
  }

  function toggleManualHighlight(rallyId) {
    const id = Number(rallyId);
    if (!isFinite(id)) return;
    if (state.manualHighlightIds[id]) delete state.manualHighlightIds[id];
    else state.manualHighlightIds[id] = true;
    saveManualHighlights();
    if (state.data) renderTimeline(getFiltered(), { preserveScroll: true });
  }

  function highlightHitWidth(hits, index) {
    const cx = hits[index].cx;
    let left = 12;
    let right = 12;
    if (index > 0) left = Math.max(5, (cx - hits[index - 1].cx) / 2);
    if (index < hits.length - 1) right = Math.max(5, (hits[index + 1].cx - cx) / 2);
    return Math.max(10, Math.min(24, left + right - 0.4));
  }

  function highlightArrowPoints(cx, baseline, height) {
    const headH = Math.max(5, Math.min(8, Math.round(height * 0.42)));
    const headW = height >= 19 ? 8 : 7;
    const shaftHalf = 1.15;
    const top = baseline - height;
    const headTop = baseline - headH;
    return [
      [cx - shaftHalf, top],
      [cx + shaftHalf, top],
      [cx + shaftHalf, headTop],
      [cx + headW / 2, headTop],
      [cx, baseline],
      [cx - headW / 2, headTop],
      [cx - shaftHalf, headTop]
    ].map(function (pt) { return pt[0] + "," + pt[1]; }).join(" ");
  }

  function highlightAriaLabel(rally, bounceCount, manual, tier) {
    const num = matchRallyNumber(rally);
    const parts = ["第" + rally.game_num + "局第" + rally.rally_in_game + "球"];
    if (num) parts.push("全場第" + num + "球");
    parts.push("落球 " + bounceCount + " 次");
    if (manual) parts.push("已手動標記，點擊取消紅色 0.7cm 箭頭");
    else if (tier) parts.push("自動標示 " + (tier === 3 ? "0.7cm" : tier === 2 ? "0.5cm" : "0.3cm") + " 金箭頭，點擊改為手動紅色標記");
    else parts.push("未標記，點擊加上紅色 0.7cm 箭頭");
    return parts.join("，");
  }

  function appendTimelineHighlights(svg, list, hits) {
    const ns = "http://www.w3.org/2000/svg";
    list.forEach(function (rally, index) {
      const hit = hits[index];
      if (!hit) return;
      const cx = hit.cx;
      const bounceCount = rallyBounceCount(rally);
      const tier = autoHighlightTier(bounceCount);
      const manual = isManuallyHighlighted(rally.rally_id);
      const kind = manual ? "manual" : (tier ? "auto" : "dot");
      const arrowH = manual ? HIGHLIGHT_ARROW_HEIGHT[3] : (tier ? HIGHLIGHT_ARROW_HEIGHT[tier] : 0);
      const hitW = highlightHitWidth(hits, index);
      const label = highlightAriaLabel(rally, bounceCount, manual, tier);

      const group = document.createElementNS(ns, "g");
      group.setAttribute("class", "timeline-highlight");
      group.setAttribute("data-rally-id", String(rally.rally_id));
      group.setAttribute("data-highlight-kind", kind);
      group.setAttribute("data-tier", String(manual ? 3 : tier));
      group.setAttribute("data-bounces", String(bounceCount));
      group.setAttribute("data-arrow-height", String(arrowH));
      group.setAttribute("role", "button");
      group.setAttribute("tabindex", "0");
      group.setAttribute("aria-pressed", manual ? "true" : "false");
      group.setAttribute("aria-label", label);

      const title = document.createElementNS(ns, "title");
      title.textContent = label;
      group.appendChild(title);

      const hitRect = document.createElementNS(ns, "rect");
      hitRect.setAttribute("class", "timeline-highlight-hit");
      hitRect.setAttribute("x", String(cx - hitW / 2));
      hitRect.setAttribute("y", String(HIGHLIGHT_TOP - 2));
      hitRect.setAttribute("width", String(hitW));
      hitRect.setAttribute("height", String(HIGHLIGHT_BASELINE - HIGHLIGHT_TOP + 6));
      hitRect.setAttribute("fill", "transparent");
      group.appendChild(hitRect);

      if (kind === "dot") {
        const dot = document.createElementNS(ns, "circle");
        dot.setAttribute("class", "timeline-highlight-dot");
        dot.setAttribute("cx", String(cx));
        dot.setAttribute("cy", String(HIGHLIGHT_BASELINE - 2.6));
        dot.setAttribute("r", "2.6");
        dot.setAttribute("fill", "none");
        group.appendChild(dot);
      } else {
        const arrow = document.createElementNS(ns, "polygon");
        arrow.setAttribute("class", "timeline-highlight-arrow");
        arrow.setAttribute("points", highlightArrowPoints(cx, HIGHLIGHT_BASELINE, arrowH));
        arrow.setAttribute("fill", manual ? HIGHLIGHT_RED : HIGHLIGHT_GOLD);
        group.appendChild(arrow);
      }

      group.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        toggleManualHighlight(rally.rally_id);
      });
      group.addEventListener("pointerdown", function (event) {
        event.stopPropagation();
      });
      svg.appendChild(group);
    });
  }

  function rallySlowMoWindow(rally) {
    const startSec = getSeekSec(rally);
    const rallyStart = Number(rally.start_sec);
    const startBase = isFinite(rallyStart) ? rallyStart : startSec;
    const next = nextMatchRally(rally);
    const nextStart = next ? Number(next.start_sec) : NaN;
    const hasNext = isFinite(nextStart);
    const traj = findTrajectoryRally(rally);
    const t0 = traj ? Number(traj.t0) : NaN;
    const t1 = traj ? Number(traj.t1) : NaN;
    let endSec;
    if (traj && isFinite(t0) && isFinite(t1) && t1 > t0) {
      endSec = t1 + 0.8;
      if (hasNext) endSec = Math.min(endSec, nextStart - 0.3);
    } else if (hasNext) {
      endSec = Math.min(nextStart - 0.5, startBase + 8.0);
    } else {
      endSec = startBase + 8.0;
    }
    if (!(endSec > startSec)) endSec = startSec + 0.5;
    return { startSec: startSec, endSec: endSec };
  }

  function notifyTrajectoryPlayer() {
    if (window.TTTrajectory && typeof window.TTTrajectory.notifyPlayer === "function") {
      window.TTTrajectory.notifyPlayer();
    }
  }

  function syncSlowMoInspection() {
    const root = document.documentElement;
    root.setAttribute("data-bar-playback-rate", formatBarRateTwo(state.barPlaybackRate));
    root.setAttribute("data-requested-playback-rate", Number(state.requestedPlaybackRate).toFixed(2));
    root.setAttribute("data-slow-mo-armed", state.slowMoLock ? "true" : "false");
    if (state.slowMoLock) {
      root.setAttribute("data-slow-mo-rally-id", String(state.slowMoLock.rallyId));
      root.setAttribute("data-slow-mo-start-sec", String(state.slowMoLock.startSec));
      root.setAttribute("data-slow-mo-end-sec", String(state.slowMoLock.endSec));
    } else {
      root.removeAttribute("data-slow-mo-rally-id");
      root.removeAttribute("data-slow-mo-start-sec");
      root.removeAttribute("data-slow-mo-end-sec");
    }
  }

  function applyPlayerPlaybackRateNow(rate) {
    if (!(ytReady && ytPlayer && typeof ytPlayer.setPlaybackRate === "function")) return;
    try {
      ytPlayer.setPlaybackRate(rate);
    } catch (err) {
      /* YouTube may snap or reject a rate in some environments. */
    }
  }

  function setPlayerPlaybackRate(rate) {
    const next = Number(rate);
    const safe = isFinite(next) && next > 0 ? next : 1;
    state.requestedPlaybackRate = safe;
    applyPlayerPlaybackRateNow(safe);
    setTimeout(function () {
      if (Math.abs(Number(state.requestedPlaybackRate) - safe) < 0.001) {
        applyPlayerPlaybackRateNow(safe);
        notifyTrajectoryPlayer();
      }
    }, 280);
    notifyTrajectoryPlayer();
    syncSlowMoInspection();
  }

  function restoreNormalPlayback() {
    state.slowMoLock = null;
    setPlayerPlaybackRate(1);
  }

  function armSlowMoForRally(rally) {
    if (!rally || state.barPlaybackRate >= 1) {
      restoreNormalPlayback();
      return;
    }
    const win = rallySlowMoWindow(rally);
    state.slowMoLock = {
      rallyId: rally.rally_id,
      startSec: win.startSec,
      endSec: win.endSec
    };
    setPlayerPlaybackRate(state.barPlaybackRate);
  }

  function syncSlowMoPlayback(sec) {
    const lock = state.slowMoLock;
    if (!lock) return;
    const t = Number(sec);
    if (!isFinite(t)) return;
    if (t >= lock.endSec || t < lock.startSec - 2.0) {
      restoreNormalPlayback();
      return;
    }
    if (state.barPlaybackRate < 1 && Math.abs(Number(state.requestedPlaybackRate) - state.barPlaybackRate) > 0.001) {
      setPlayerPlaybackRate(state.barPlaybackRate);
    }
  }

  function reapplySlowMoIfNeeded() {
    const lock = state.slowMoLock;
    if (!lock || state.barPlaybackRate >= 1) return;
    const t = currentPlaybackSec();
    if (t >= lock.startSec - 2.0 && t < lock.endSec) {
      setPlayerPlaybackRate(state.barPlaybackRate);
    }
  }

  function getFiltered() {
    if (!state.data) return [];
    return state.data.rallies.filter(function (r) {
      return (state.game === "ALL" || String(r.game_num) === state.game) &&
        (state.server === "ALL" || r.server === state.server) &&
        (state.receiver === "ALL" || r.receiver === state.receiver) &&
        (state.type === "ALL" || r.serve_type === state.type);
    });
  }

  function selectedRally() {
    const list = getFiltered();
    return list.find(function (r) { return r.rally_id === state.selectedId; }) || null;
  }

  function playerOnTeam(player, team) {
    return (team || []).indexOf(player) !== -1;
  }

  function setServeIndicator(el, active) {
    if (!el) return;
    el.classList.toggle("is-active", !!active);
    el.setAttribute("aria-hidden", active ? "false" : "true");
  }

  function parseScore(score) {
    if (!hasScoreValue(score)) return null;
    const parts = String(score).split("-");
    const a = parseInt(parts[0], 10);
    const b = parseInt(parts[1], 10);
    if (!isFinite(a) || !isFinite(b)) return null;
    return {
      a: Math.max(0, a),
      b: Math.max(0, b)
    };
  }

  function formatScoreboardNumber(value) {
    return value == null || !isFinite(Number(value)) ? "—" : String(value);
  }

  function gameRallies(gameNum) {
    if (!state.data) return [];
    return state.data.rallies.filter(function (r) { return r.game_num === gameNum; });
  }

  function gameByNum(gameNum) {
    if (!state.data) return null;
    return state.data.games.find(function (g) { return g.game_num === gameNum; }) || null;
  }

  function gameAtTime(sec) {
    if (!state.data || !state.data.games.length) return null;
    const t = Number(sec) || 0;
    const games = state.data.games;
    if (t < games[0].start_sec) return games[0];
    for (let i = 0; i < games.length; i += 1) {
      const game = games[i];
      const next = games[i + 1];
      if (t <= game.end_sec) return game;
      if (next && t < next.start_sec) return game;
    }
    return games[games.length - 1];
  }

  function rallyAtTime(sec) {
    if (!state.data || !state.data.rallies.length) return null;
    const t = Number(sec) || 0;
    const rallies = state.data.rallies;
    let current = rallies[0];
    for (let i = 0; i < rallies.length; i += 1) {
      if (t + 0.05 >= getSeekSec(rallies[i])) current = rallies[i];
      else break;
    }
    return current;
  }

  function gameIsComplete(game, sec) {
    if (!game) return false;
    const rallies = gameRallies(game.game_num);
    const last = rallies[rallies.length - 1];
    if (last && sec >= last.end_sec) return true;
    return sec >= game.end_sec;
  }

  function gamesWonAtTime(sec) {
    const current = gameAtTime(sec);
    let a = 0;
    let b = 0;
    if (!state.data || !current) return { a: a, b: b, game: current };
    state.data.games.forEach(function (game) {
      const prior = game.game_num < current.game_num;
      const finishedCurrent = game.game_num === current.game_num && gameIsComplete(game, sec);
      if (!prior && !finishedCurrent) return;
      if (game.final_score_team_a == null || game.final_score_team_b == null) return;
      const scoreA = Number(game.final_score_team_a);
      const scoreB = Number(game.final_score_team_b);
      if (!isFinite(scoreA) || !isFinite(scoreB)) return;
      if (scoreA > scoreB) a += 1;
      else if (scoreB > scoreA) b += 1;
    });
    const known = state.data.games.some(function (game) {
      return game.final_score_team_a != null && game.final_score_team_b != null &&
        isFinite(Number(game.final_score_team_a)) && isFinite(Number(game.final_score_team_b));
    });
    return { a: known ? a : null, b: known ? b : null, game: current };
  }

  function scoreAtTime(sec) {
    const game = gameAtTime(sec);
    const empty = { a: null, b: null, server: "", game: game };
    if (!game) return empty;
    const rallies = gameRallies(game.game_num);
    if (!rallies.length) return empty;
    let points = null;
    let server = rallies[0].server;
    for (let i = 0; i < rallies.length; i += 1) {
      const rally = rallies[i];
      server = rally.server;
      if (sec < rally.start_sec) {
        points = parseScore(rally.score_before);
        return { a: points ? points.a : null, b: points ? points.b : null, server: server, game: game };
      }
      if (sec <= rally.end_sec) {
        points = parseScore(rally.score_before);
        return { a: points ? points.a : null, b: points ? points.b : null, server: server, game: game };
      }
      points = parseScore(rally.score_after);
    }
    const nextGame = gameByNum(game.game_num + 1);
    if (nextGame) {
      const nextRallies = gameRallies(nextGame.game_num);
      if (nextRallies.length && sec >= nextGame.start_sec) {
        return scoreAtTime(Math.max(sec, nextRallies[0].start_sec));
      }
    }
    return { a: points ? points.a : null, b: points ? points.b : null, server: server, game: game };
  }

  function readPlayerTime() {
    if (!(ytReady && ytPlayer && typeof ytPlayer.getCurrentTime === "function")) return null;
    try {
      const t = ytPlayer.getCurrentTime();
      if (typeof t === "number" && isFinite(t)) return Math.max(0, t);
    } catch (err) {
      return null;
    }
    return null;
  }

  function currentPlaybackSec() {
    const playerTime = readPlayerTime();
    if (lastSeek && lastSeek.applied && Date.now() - lastSeekAt < 1600) {
      if (playerTime == null || Math.abs(playerTime - lastSeek.sec) > 1.25) {
        return lastSeek.sec;
      }
    }
    if (playerTime != null) return playerTime;
    if (pendingSeekSec != null) return pendingSeekSec;
    if (typeof state.playbackSec === "number") return state.playbackSec;
    const rally = selectedRally();
    if (rally) return getSeekSec(rally);
    return 0;
  }

  function fillSelect(select, options) {
    select.innerHTML = options.map(function (opt) {
      return '<option value="' + esc(opt.v) + '">' + esc(opt.l) + "</option>";
    }).join("");
  }

  function syncSelects() {
    els.game.value = state.game;
    els.server.value = state.server;
    els.receiver.value = state.receiver;
    els.type.value = state.type;
  }

  function currentPresetId() {
    const hit = PRESETS.find(function (p) {
      return p.game === state.game && p.server === state.server &&
        p.receiver === state.receiver && p.type === state.type;
    });
    return hit ? hit.id : "";
  }

  function renderPresets() {
    const active = currentPresetId();
    els.presets.innerHTML = PRESETS.map(function (p) {
      return '<button type="button" class="chip' + (p.id === active ? " active" : "") +
        '" data-preset="' + esc(p.id) + '">' + esc(p.label) + "</button>";
    }).join("");
  }

  function applyPreset(id) {
    const preset = PRESETS.find(function (p) { return p.id === id; });
    if (!preset) return;
    state.game = preset.game;
    state.server = preset.server;
    state.receiver = preset.receiver;
    state.type = preset.type;
    syncSelects();
    render(false);
  }

  function resetFilters() {
    state.game = "ALL";
    state.server = "ALL";
    state.receiver = "ALL";
    state.type = "ALL";
    syncSelects();
    render(false);
  }

  function populateFilters() {
    const games = state.data.games || [];
    fillSelect(els.game, [{ v: "ALL", l: "全部" }].concat(games.map(function (g) {
      return { v: String(g.game_num), l: "第 " + g.game_num + " 局" };
    })));
    fillSelect(els.server, [{ v: "ALL", l: "全部" }].concat(PLAYERS.map(function (p) {
      return { v: p, l: p };
    })));
    fillSelect(els.receiver, [{ v: "ALL", l: "全部" }].concat(PLAYERS.map(function (p) {
      return { v: p, l: p };
    })));
    fillSelect(els.type, [
      { v: "ALL", l: "全部" },
      { v: "正手發球", l: "正手發球" },
      { v: "反手發球", l: "反手發球" }
    ]);
    syncSelects();
  }

  function renderHeader() {
    const data = state.data;
    document.title = data.title + "｜桌球單場深度分析";
    els.title.textContent = data.title;
    const typeLabel = matchTypeLabel(data.match_type);
    const metaParts = [
      typeLabel,
      (data.summary && data.summary.total_games ? data.summary.total_games : data.games.length) + " 局",
      (data.summary && data.summary.total_rallies ? data.summary.total_rallies : data.rallies.length) + " 回合",
      data.duration_str,
      teamLabel(data.team_a) + " VS " + teamLabel(data.team_b)
    ];
    const algoLabel = serveAlgoLabel(data);
    if (algoLabel) metaParts.push(algoLabel);
    els.meta.textContent = metaParts.join(" · ");
  }

  function renderBanner(rally) {
    if (!rally) {
      els.banner.textContent = "目前條件沒有符合的回合";
      return;
    }
    const bannerParts = [
      "第 " + rally.game_num + " 局",
      "第 " + rally.rally_in_game + " 球",
      "發球 " + (rally.serve_time_str || formatClock(rally.start_sec)),
      "起播 " + (rally.yt_time_str || formatClock(getSeekSec(rally))),
      rally.server + " → " + rally.receiver,
      rally.serve_type,
      formatScorePair(rally.score_before, rally.score_after)
    ];
    if (typeof rally.turn === "number") bannerParts.push("第 " + rally.turn + " 輪發球");
    if (rally.post_swap === true) bannerParts.push("換邊後");
    els.banner.textContent = bannerParts.join(" · ");
  }

  function renderScoreboard(sec) {
    if (!state.data || !els.scoreboard) return;
    const t = typeof sec === "number" ? sec : currentPlaybackSec();
    const won = gamesWonAtTime(t);
    const live = scoreAtTime(t);
    const game = live.game || won.game;
    const matchCode = state.data.match_code || state.matchId || "";
    els.scoreboardHeader.textContent = matchCode + " · 第 " + (game ? game.game_num : 1) + " 局";
    els.scoreboardNamesA.textContent = teamLabel(state.data.team_a).replace(/\//g, " / ") || "—";
    els.scoreboardNamesB.textContent = teamLabel(state.data.team_b).replace(/\//g, " / ") || "—";
    els.scoreboardGamesA.textContent = formatScoreboardNumber(won.a);
    els.scoreboardGamesB.textContent = formatScoreboardNumber(won.b);
    els.scoreboardPointsA.textContent = formatScoreboardNumber(live.a);
    els.scoreboardPointsB.textContent = formatScoreboardNumber(live.b);

    const servingA = playerOnTeam(live.server, state.data.team_a);
    const servingB = playerOnTeam(live.server, state.data.team_b);
    setServeIndicator(els.scoreboardServeA, servingA);
    setServeIndicator(els.scoreboardServeB, servingB);
    els.scoreboard.classList.toggle("is-hidden", !state.scoreboardVisible);
    if (els.scoreboardToggle) {
      els.scoreboardToggle.textContent = state.scoreboardVisible ? "隱藏計分板" : "顯示計分板";
      els.scoreboardToggle.setAttribute("aria-pressed", state.scoreboardVisible ? "true" : "false");
    }
    if (game) state.playingGameNum = game.game_num;
  }

  function chapterGrow(game) {
    return Math.max(1, Number(game.duration_sec) || (game.end_sec - game.start_sec) || 1);
  }

  function renderGameChapters(sec) {
    if (!state.data || !els.chapterTrack) return;
    const t = typeof sec === "number" ? sec : currentPlaybackSec();
    const current = gameAtTime(t);
    const currentNum = current ? current.game_num : 1;
    state.playingGameNum = currentNum;
    if (els.chapterNow) {
      els.chapterNow.textContent = "目前播放：第 " + currentNum + " 局";
    }

    const games = state.data.games || [];
    const sig = chapterSignature(games);
    if (els.chapterTrack.getAttribute("data-sig") !== sig) {
      els.chapterTrack.innerHTML = games.map(function (game) {
        return '<button type="button" class="game-chapter" role="listitem" data-game="' + game.game_num +
          '" style="flex-grow:' + chapterGrow(game) + '">' +
          '<span class="game-chapter-fill"></span>' +
          '<span class="game-chapter-label">第 ' + game.game_num + " 局</span>" +
          '<span class="game-chapter-range">' + formatClock(game.start_sec) + "–" + formatClock(game.end_sec) + "</span>" +
          "</button>";
      }).join("");
      els.chapterTrack.setAttribute("data-sig", sig);
    }

    games.forEach(function (game) {
      const btn = els.chapterTrack.querySelector('[data-game="' + game.game_num + '"]');
      if (!btn) return;
      btn.style.flexGrow = String(chapterGrow(game));
      btn.classList.toggle("is-active", game.game_num === currentNum);
      btn.setAttribute("aria-current", game.game_num === currentNum ? "true" : "false");
      btn.setAttribute("aria-label", "第 " + game.game_num + " 局 " + formatClock(game.start_sec) + " 至 " + formatClock(game.end_sec));
      const fill = btn.querySelector(".game-chapter-fill");
      if (!fill) return;
      let pct = 0;
      if (t >= game.end_sec) pct = 100;
      else if (t > game.start_sec) {
        pct = ((t - game.start_sec) / Math.max(1, game.end_sec - game.start_sec)) * 100;
      }
      fill.style.width = Math.max(0, Math.min(100, pct)) + "%";
    });
  }

  function jumpToGame(gameNum) {
    if (!state.data) return;
    const game = gameByNum(gameNum);
    const rallies = gameRallies(gameNum);
    if (!game || !rallies.length) return;

    if (state.game !== "ALL" && state.game !== String(gameNum)) {
      state.game = String(gameNum);
      syncSelects();
    }

    const filteredInGame = getFiltered().filter(function (r) { return r.game_num === gameNum; });
    const target = filteredInGame[0] || rallies[0];
    const seekSec = getSeekSec(target);
    state.playbackSec = seekSec;
    suppressFollowUntil = Date.now() + 900;
    lastFollowRallyId = target.rally_id;

    restoreNormalPlayback();
    if (getFiltered().some(function (r) { return r.rally_id === target.rally_id; })) {
      state.selectedId = target.rally_id;
      render(false);
    } else {
      render(false);
    }
    seekToSec(seekSec, target.rally_id);
    updateLivePlayback(seekSec, true);
  }

  function isTimelineUnfiltered() {
    return state.game === "ALL" && state.server === "ALL" &&
      state.receiver === "ALL" && state.type === "ALL";
  }

  function matchRallyNumber(rally) {
    const rallies = (state.data && state.data.rallies) || [];
    for (let i = 0; i < rallies.length; i += 1) {
      if (rallies[i].rally_id === rally.rally_id) return i + 1;
    }
    return 0;
  }

  function timelineRallyLabel(rally, filteredIndex) {
    if (!isTimelineUnfiltered()) return String(filteredIndex);
    const matchIndex = matchRallyNumber(rally);
    const total = ((state.data && state.data.rallies) || []).length;
    const firstOfGame = Number(rally.rally_in_game) === 1;
    const lastOfMatch = matchIndex === total && total > 0;
    if (firstOfGame || lastOfMatch) return String(matchIndex);
    return "";
  }

  function clampTimelineLabelX(cx, text, width, fontPx) {
    const half = Math.max(4, String(text).length * fontPx * 0.36);
    return Math.max(half + 2, Math.min(width - half - 2, cx));
  }

  function minConsecutiveGapSec(list) {
    let minGap = Infinity;
    for (let i = 1; i < list.length; i += 1) {
      const gap = Number(list[i].start_sec) - Number(list[i - 1].start_sec);
      if (gap > 0 && gap < minGap) minGap = gap;
    }
    return minGap === Infinity ? 1 : minGap;
  }

  function timelineSpan(list) {
    let tMin = 0;
    let tMax = state.data.duration_sec || 1;
    if (state.game !== "ALL") {
      const game = state.data.games.find(function (g) { return String(g.game_num) === state.game; });
      if (game) {
        tMin = game.start_sec;
        tMax = game.end_sec;
      }
    } else if (list.length) {
      tMin = Math.min.apply(null, list.map(function (r) { return r.start_sec; }));
      tMax = Math.max.apply(null, list.map(function (r) { return r.end_sec || r.start_sec; }));
      tMin = Math.max(0, tMin - 8);
      tMax = Math.min(state.data.duration_sec || tMax, tMax + 8);
    }
    if (tMax <= tMin) tMax = tMin + 1;
    return { tMin: tMin, tMax: tMax, span: tMax - tMin };
  }

  function renderTimeline(list, options) {
    const svg = els.timeline;
    const wrap = svg.parentElement;
    const preserveScroll = !!(options && options.preserveScroll);
    const prevScroll = wrap ? wrap.scrollLeft : 0;
    const containerWidth = Math.max(280, Math.floor((wrap && wrap.clientWidth) || 320));
    const unfiltered = isTimelineUnfiltered();
    const minPerRally = unfiltered ? 14 : 18;
    const height = TIMELINE_HEIGHT;
    const padX = 18;
    const labelFontPx = containerWidth <= 420 ? 9 : 10;
    const spanInfo = timelineSpan(list);
    let width = Math.max(containerWidth, 32 + list.length * minPerRally);
    if (!unfiltered && list.length > 1) {
      const minLabelGapPx = labelFontPx <= 9 ? 15 : 16;
      const neededInner = minLabelGapPx * (spanInfo.span / minConsecutiveGapSec(list));
      width = Math.max(width, Math.ceil(padX * 2 + neededInner));
    }
    const inner = width - padX * 2;
    const ns = "http://www.w3.org/2000/svg";
    const hits = [];

    svg.setAttribute("viewBox", "0 0 " + width + " " + height);
    svg.setAttribute("width", String(width));
    svg.setAttribute("height", String(height));
    svg.style.width = width + "px";
    while (svg.firstChild) svg.removeChild(svg.firstChild);

    const track = document.createElementNS(ns, "rect");
    track.setAttribute("x", String(padX));
    track.setAttribute("y", String(TRACK_Y));
    track.setAttribute("width", String(inner));
    track.setAttribute("height", "6");
    track.setAttribute("rx", "3");
    track.setAttribute("fill", "#cfd9e3");
    svg.appendChild(track);

    if (state.game === "ALL") {
      state.data.games.forEach(function (g) {
        const x = padX + inner * ((g.start_sec - spanInfo.tMin) / spanInfo.span);
        const w = Math.max(2, inner * ((g.end_sec - g.start_sec) / spanInfo.span));
        const bandX = Math.max(padX, x);
        const band = document.createElementNS(ns, "rect");
        band.setAttribute("x", String(bandX));
        band.setAttribute("y", String(GAME_BAND_Y));
        band.setAttribute("width", String(w));
        band.setAttribute("height", "16");
        band.setAttribute("rx", "4");
        band.setAttribute("fill", g.game_num % 2 ? "#e7eef5" : "#dce6ef");
        svg.appendChild(band);

        if (w >= 28) {
          const label = document.createElementNS(ns, "text");
          label.setAttribute("x", String(bandX + 4));
          label.setAttribute("y", String(GAME_BAND_Y + 12));
          label.setAttribute("fill", "#5c6b78");
          label.setAttribute("font-size", "11");
          label.textContent = w >= 52 ? ("第" + g.game_num + "局") : ("G" + g.game_num);
          svg.appendChild(label);
        }
      });
    }

    let selectedCx = null;
    list.forEach(function (rally) {
      const ratio = Math.min(1, Math.max(0, (rally.start_sec - spanInfo.tMin) / spanInfo.span));
      const cx = padX + inner * ratio;
      const selected = rally.rally_id === state.selectedId;
      const isBh = rally.serve_type === "反手發球";
      const barW = selected ? 8 : 5;
      const barH = selected ? 34 : 26;
      hits.push({ id: rally.rally_id, cx: cx });
      if (selected) selectedCx = cx;

      const group = document.createElementNS(ns, "g");
      group.setAttribute("class", "timeline-bar");
      group.setAttribute("data-id", String(rally.rally_id));
      group.style.cursor = "pointer";

      const bar = document.createElementNS(ns, "rect");
      bar.setAttribute("x", String(cx - barW / 2));
      bar.setAttribute("y", String(BAR_CENTER_Y - barH / 2));
      bar.setAttribute("width", String(barW));
      bar.setAttribute("height", String(barH));
      bar.setAttribute("rx", "2");
      bar.setAttribute("fill", isBh ? "#e86a17" : "#1d6fe8");
      if (selected) {
        bar.setAttribute("stroke", "#14202b");
        bar.setAttribute("stroke-width", "2");
      }
      group.appendChild(bar);

      const title = document.createElementNS(ns, "title");
      title.textContent = "第" + rally.game_num + "局 #" + rally.rally_in_game + " " +
        (rally.yt_time_str || "") + " " + rally.server + " → " + rally.receiver + " " + rally.serve_type;
      group.appendChild(title);

      const labelText = timelineRallyLabel(rally, hits.length);
      if (labelText) {
        const num = document.createElementNS(ns, "text");
        num.setAttribute("class", "timeline-rally-num");
        num.setAttribute("x", String(clampTimelineLabelX(cx, labelText, width, labelFontPx)));
        num.setAttribute("y", String(RALLY_LABEL_Y));
        num.setAttribute("text-anchor", "middle");
        num.setAttribute("fill", "#3d4d5c");
        num.setAttribute("font-size", String(labelFontPx));
        num.setAttribute("font-weight", "700");
        num.textContent = labelText;
        group.appendChild(num);
      }
      svg.appendChild(group);
    });

    appendTimelineHighlights(svg, list, hits);

    svg._hits = hits;
    svg._layout = {
      tMin: spanInfo.tMin,
      tMax: spanInfo.tMax,
      span: spanInfo.span,
      padX: padX,
      inner: inner,
      width: width,
      height: height
    };
    drawPlayhead(svg, currentPlaybackSec());
    if (wrap && preserveScroll) {
      wrap.scrollLeft = prevScroll;
    } else if (wrap && selectedCx != null) {
      const target = selectedCx - wrap.clientWidth / 2;
      wrap.scrollLeft = Math.max(0, target);
    }
  }

  function drawPlayhead(svg, sec) {
    if (!svg || !svg._layout) return;
    const layout = svg._layout;
    const ns = "http://www.w3.org/2000/svg";
    let group = svg.querySelector(".timeline-playhead");
    const t = Number(sec) || 0;
    const inRange = t >= layout.tMin && t <= layout.tMax;
    if (!inRange) {
      if (group) group.setAttribute("visibility", "hidden");
      return;
    }
    const ratio = Math.min(1, Math.max(0, (t - layout.tMin) / layout.span));
    const x = layout.padX + layout.inner * ratio;
    if (!group) {
      group = document.createElementNS(ns, "g");
      group.setAttribute("class", "timeline-playhead");
      const line = document.createElementNS(ns, "line");
      line.setAttribute("class", "playhead-line");
      line.setAttribute("y1", String(PLAYHEAD_LINE_Y1));
      line.setAttribute("y2", String(layout.height - 8));
      line.setAttribute("stroke", "#e23d3d");
      line.setAttribute("stroke-width", "2");
      group.appendChild(line);
      const marker = document.createElementNS(ns, "polygon");
      marker.setAttribute("class", "playhead-marker");
      marker.setAttribute("fill", "#e23d3d");
      group.appendChild(marker);
      const readoutBg = document.createElementNS(ns, "rect");
      readoutBg.setAttribute("class", "playhead-readout-bg");
      readoutBg.setAttribute("rx", "4");
      readoutBg.setAttribute("fill", "#e23d3d");
      group.appendChild(readoutBg);
      const readout = document.createElementNS(ns, "text");
      readout.setAttribute("class", "playhead-readout");
      readout.setAttribute("fill", "#ffffff");
      readout.setAttribute("font-size", "10");
      readout.setAttribute("font-weight", "700");
      readout.setAttribute("text-anchor", "middle");
      group.appendChild(readout);
      svg.appendChild(group);
    }
    group.setAttribute("visibility", "visible");
    const line = group.querySelector(".playhead-line");
    const marker = group.querySelector(".playhead-marker");
    const readoutBg = group.querySelector(".playhead-readout-bg");
    const readout = group.querySelector(".playhead-readout");
    line.setAttribute("x1", String(x));
    line.setAttribute("x2", String(x));
    marker.setAttribute("points", (x - 5) + "," + PLAYHEAD_MARKER_TOP + " " + (x + 5) + "," + PLAYHEAD_MARKER_TOP + " " + x + "," + GAME_BAND_Y);
    const label = formatClock(t);
    const boxW = 38;
    const boxX = Math.max(2, Math.min(layout.width - boxW - 2, x - boxW / 2));
    readoutBg.setAttribute("x", String(boxX));
    readoutBg.setAttribute("y", "2");
    readoutBg.setAttribute("width", String(boxW));
    readoutBg.setAttribute("height", "13");
    readout.setAttribute("x", String(boxX + boxW / 2));
    readout.setAttribute("y", "12");
    readout.textContent = label;
  }

  function updatePlayhead(sec) {
    drawPlayhead(els.timeline, typeof sec === "number" ? sec : currentPlaybackSec());
  }

  function nearestTimelineRally(clientX) {
    const svg = els.timeline;
    const hits = svg._hits || [];
    if (!hits.length) return null;
    const rect = svg.getBoundingClientRect();
    const viewWidth = svg.viewBox && svg.viewBox.baseVal ? svg.viewBox.baseVal.width : rect.width;
    const x = (clientX - rect.left) * (viewWidth / Math.max(1, rect.width));
    let best = hits[0];
    let bestDist = Math.abs(hits[0].cx - x);
    for (let i = 1; i < hits.length; i += 1) {
      const dist = Math.abs(hits[i].cx - x);
      if (dist < bestDist) {
        best = hits[i];
        bestDist = dist;
      }
    }
    return best;
  }

  function onTimelinePointer(event) {
    const target = event.target;
    if (target && target.closest && target.closest(".timeline-highlight")) return;
    const point = event.changedTouches ? event.changedTouches[0] : event;
    if (!point) return;
    const hit = nearestTimelineRally(point.clientX);
    if (hit) selectRallyFromBar(hit.id);
  }

  function renderChips(list) {
    els.chips.innerHTML = list.map(function (rally) {
      const active = rally.rally_id === state.selectedId ? " active" : "";
      const tone = rally.serve_type === "反手發球" ? "bh" : "fh";
      return '<button type="button" class="rally-chip' + active + '" data-id="' + rally.rally_id + '">' +
        '<i class="chip-dot ' + tone + '"></i>G' + rally.game_num + " #" + rally.rally_in_game +
        " " + esc(rally.yt_time_str || formatClock(getSeekSec(rally))) + "</button>";
    }).join("");

    const activeChip = els.chips.querySelector(".rally-chip.active");
    if (activeChip) {
      const left = activeChip.offsetLeft - (els.chips.clientWidth - activeChip.offsetWidth) / 2;
      els.chips.scrollLeft = Math.max(0, left);
    }
  }

  function computeServeStats(rallies) {
    const stats = {};
    PLAYERS.forEach(function (name) {
      stats[name] = { total: 0, forehand: 0, backhand: 0 };
    });
    rallies.forEach(function (r) {
      if (!stats[r.server]) stats[r.server] = { total: 0, forehand: 0, backhand: 0 };
      stats[r.server].total += 1;
      if (r.serve_type === "正手發球") stats[r.server].forehand += 1;
      if (r.serve_type === "反手發球") stats[r.server].backhand += 1;
    });
    PLAYERS.forEach(function (name) {
      const st = stats[name];
      st.forehand_pct = st.total ? Math.round((st.forehand / st.total) * 1000) / 10 : 0;
      st.backhand_pct = st.total ? Math.round((st.backhand / st.total) * 1000) / 10 : 0;
    });
    return stats;
  }

  function renderStats() {
    const official = state.data.summary && state.data.summary.serve_stats_by_player;
    const filtered = computeServeStats(getFiltered());
    const useFiltered = !(state.game === "ALL" && state.server === "ALL" &&
      state.receiver === "ALL" && state.type === "ALL");
    const source = useFiltered ? filtered : (official || filtered);

    if (els.stats) els.stats.setAttribute("data-players", String(PLAYERS.length || 0));
    els.stats.innerHTML = PLAYERS.map(function (name) {
      const st = source[name] || { total: 0, forehand: 0, backhand: 0, forehand_pct: 0, backhand_pct: 0 };
      return '<article class="stat-card">' +
        "<h3>" + esc(name) + "</h3>" +
        "<p>發球 " + st.total + " 次</p>" +
        '<div class="bar-row"><span>正手</span><div class="bar-track"><div class="bar-fill fh" style="width:' +
        st.forehand_pct + '%"></div></div><span>' + st.forehand + "（" + st.forehand_pct + "%）</span></div>" +
        '<div class="bar-row"><span>反手</span><div class="bar-track"><div class="bar-fill bh" style="width:' +
        st.backhand_pct + '%"></div></div><span>' + st.backhand + "（" + st.backhand_pct + "%）</span></div>" +
        "</article>";
    }).join("");

    els.games.innerHTML = state.data.games.map(function (g) {
      const swapNote = typeof g.mid_swap_sec === "number"
        ? "<p>5 分換邊 " + esc(formatSwapClock(g.mid_swap_sec)) + "</p>"
        : "";
      const scoreText = hasScoreValue(g.final_score_str) ? esc(g.final_score_str) : "—";
      const winnerText = hasScoreValue(g.winner) ? (esc(g.winner) + " 勝") : "—";
      return '<article class="game-card">' +
        "<h3>第 " + g.game_num + " 局</h3>" +
        '<p class="score">' + scoreText + "</p>" +
        "<p>" + winnerText + "</p>" +
        "<p>" + g.n_rallies + " 回合 · " + formatClock(g.start_sec) + "–" + formatClock(g.end_sec) + "</p>" +
        swapNote +
        "</article>";
    }).join("");
  }

  function renderTable(list) {
    if (!list.length) {
      els.tbody.innerHTML = '<tr><td colspan="8">目前條件沒有符合的回合</td></tr>';
      return;
    }
    els.tbody.innerHTML = list.map(function (rally) {
      const selected = rally.rally_id === state.selectedId ? " selected" : "";
      return '<tr class="' + selected.trim() + '" data-id="' + rally.rally_id + '">' +
        "<td>第 " + rally.game_num + " 局</td>" +
        "<td>#" + rally.rally_in_game + "</td>" +
        "<td>" + esc(rally.serve_time_str || rally.yt_time_str) + "</td>" +
        "<td>" + esc(rally.server) + "</td>" +
        "<td>" + esc(rally.receiver) + "</td>" +
        "<td>" + esc(rally.serve_type) + (rally.post_swap === true ? " · 換邊後" : "") + "</td>" +
        "<td>" + esc(formatScorePair(rally.score_before, rally.score_after)) + "</td>" +
        '<td><button type="button" class="btn play-btn" data-play="' + rally.rally_id + '">播放</button></td>' +
        "</tr>";
    }).join("");
  }

  function recalcGameScore(gameNum) {
    const teamA = teamLabel(state.data.team_a);
    const teamB = teamLabel(state.data.team_b);
    const rallies = state.data.rallies.filter(function (r) { return r.game_num === gameNum; });
    let a = 0;
    let b = 0;
    rallies.forEach(function (r) {
      r.score_before = a + "-" + b;
      if (r.point_winner === teamA) a += 1;
      else b += 1;
      r.score_after = a + "-" + b;
    });
    const game = state.data.games.find(function (g) { return g.game_num === gameNum; });
    if (game) {
      game.final_score_team_a = a;
      game.final_score_team_b = b;
      game.final_score_str = a + "-" + b;
      game.winner = a > b ? teamA : teamB;
    }
  }

  function renderCalibration() {
    const rally = selectedRally();
    if (!rally) {
      els.calib.innerHTML = "<p>請先選取一球再進行校正。</p>";
      return;
    }
    const teamA = teamLabel(state.data.team_a);
    const teamB = teamLabel(state.data.team_b);
    els.calib.innerHTML =
      '<div class="calib-grid">' +
        "<p>目前選取：第 " + rally.game_num + " 局第 " + rally.rally_in_game + " 球 · " +
          esc(rally.server) + " → " + esc(rally.receiver) + "</p>" +
        "<p>推論比分：" + esc(formatScorePair(rally.score_before, rally.score_after)) +
          " · 得分方 " + esc(formatScoreValue(rally.point_winner)) +
          " · 信心 " + esc(formatScoreValue(rally.score_confidence)) + "</p>" +
        '<div class="calib-actions">' +
          '<button type="button" class="btn" id="btn-winner-a">得分方改為 ' + esc(teamA) + "</button>" +
          '<button type="button" class="btn" id="btn-winner-b">得分方改為 ' + esc(teamB) + "</button>" +
          '<button type="button" class="btn btn-primary" id="btn-export">匯出更新後 JSON</button>' +
          '<button type="button" class="btn btn-ghost" id="btn-restore">還原原始比分</button>' +
        "</div>" +
      "</div>";

    $("btn-winner-a").onclick = function () { setWinner(teamA); };
    $("btn-winner-b").onclick = function () { setWinner(teamB); };
    $("btn-export").onclick = exportJson;
    $("btn-restore").onclick = restoreOriginal;
  }

  function setWinner(winner) {
    const rally = selectedRally();
    if (!rally) return;
    rally.point_winner = winner;
    rally.score_source = "manual_override";
    rally.score_confidence = "high";
    recalcGameScore(rally.game_num);
    render(false);
  }

  function exportJson() {
    const blob = new Blob([JSON.stringify(state.data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = state.data.match_code + "-calibrated.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function restoreOriginal() {
    if (!state.originalJson) return;
    state.data = JSON.parse(state.originalJson);
    populateFilters();
    render(false);
  }

  function updateControls(list) {
    const index = list.findIndex(function (r) { return r.rally_id === state.selectedId; });
    els.prev.disabled = index <= 0;
    els.next.disabled = index < 0 || index >= list.length - 1;
    els.replay.disabled = index < 0;
  }

  function render(shouldSeek) {
    if (!state.data) return;
    const list = getFiltered();
    if (!list.find(function (r) { return r.rally_id === state.selectedId; })) {
      state.selectedId = list.length ? list[0].rally_id : null;
    }
    const rally = selectedRally();
    const t = currentPlaybackSec();
    els.count.textContent = "符合條件：" + list.length + " 球";
    renderPresets();
    renderBanner(rally);
    renderScoreboard(t);
    renderGameChapters(t);
    renderTimeline(list);
    requestAnimationFrame(function () {
      if (state.data) renderTimeline(getFiltered());
    });
    renderChips(list);
    renderStats();
    renderTable(list);
    renderCalibration();
    updateControls(list);
    if (shouldSeek && rally) seekToRally(rally);
  }

  function followPlaybackRally(sec, forceFollow) {
    if (!forceFollow && Date.now() < suppressFollowUntil) return;
    const rally = rallyAtTime(sec);
    if (!rally) return;
    const list = getFiltered();
    const visible = list.find(function (r) { return r.rally_id === rally.rally_id; });
    if (!visible) return;
    if (state.selectedId === rally.rally_id) {
      lastFollowRallyId = rally.rally_id;
      return;
    }
    lastFollowRallyId = rally.rally_id;
    state.selectedId = rally.rally_id;
    render(false);
  }

  function updateLivePlayback(sec, forceFollow) {
    const t = typeof sec === "number" ? sec : currentPlaybackSec();
    state.playbackSec = t;
    syncSlowMoPlayback(t);
    renderScoreboard(t);
    renderGameChapters(t);
    updatePlayhead(t);
    if (forceFollow || Date.now() >= suppressFollowUntil) followPlaybackRally(t, forceFollow);
  }

  function stopPlayheadLoop() {
    if (playheadTimer) {
      clearInterval(playheadTimer);
      playheadTimer = null;
    }
  }

  function startPlayheadLoop() {
    stopPlayheadLoop();
    updateLivePlayback();
    playheadTimer = setInterval(function () {
      updateLivePlayback();
    }, 180);
  }

  function onPlayerStateChange(event) {
    const YTState = window.YT && window.YT.PlayerState ? window.YT.PlayerState : {};
    const playing = event && (event.data === YTState.PLAYING || event.data === 1);
    const buffering = event && (event.data === YTState.BUFFERING || event.data === 3);
    updateLivePlayback();
    if (playing) reapplySlowMoIfNeeded();
    if (window.TTTrajectory) window.TTTrajectory.notifyPlayer();
    if (playing || buffering) startPlayheadLoop();
    else stopPlayheadLoop();
  }

  function selectRally(rallyId, shouldSeek) {
    state.selectedId = rallyId;
    render(shouldSeek);
  }

  function selectRallyNormal(rallyId, shouldSeek) {
    restoreNormalPlayback();
    selectRally(rallyId, shouldSeek);
  }

  function replayRallySlowMo(rally) {
    if (!rally) return;
    state.selectedId = rally.rally_id;
    render(false);
    armSlowMoForRally(rally);
    seekToRally(rally);
  }

  function selectRallyFromBar(rallyId) {
    replayRallySlowMo(findRallyById(rallyId));
  }

  function seekToSec(sec, rallyId) {
    const target = Math.max(0, Number(sec) || 0);
    lastSeek = {
      rally_id: rallyId == null ? state.selectedId : rallyId,
      sec: target,
      requestedPlay: true,
      applied: false
    };
    state.playbackSec = target;
    suppressFollowUntil = Date.now() + 900;
    lastSeekAt = Date.now();
    if (ytReady && ytPlayer && typeof ytPlayer.seekTo === "function") {
      ytPlayer.seekTo(target, true);
      if (typeof ytPlayer.playVideo === "function") ytPlayer.playVideo();
      lastSeek.applied = true;
      pendingSeekSec = null;
    } else {
      pendingSeekSec = target;
    }
    if (window.TTTrajectory) window.TTTrajectory.notifyPlayer();
    updateLivePlayback(target, false);
  }

  function seekToRally(rally) {
    seekToSec(getSeekSec(rally), rally.rally_id);
  }

  function applyPendingSeek() {
    if (pendingSeekSec == null || !ytReady || !ytPlayer) return;
    ytPlayer.seekTo(pendingSeekSec, true);
    if (typeof ytPlayer.playVideo === "function") ytPlayer.playVideo();
    if (lastSeek) lastSeek.applied = true;
    pendingSeekSec = null;
    reapplySlowMoIfNeeded();
    if (!state.slowMoLock) setPlayerPlaybackRate(state.requestedPlaybackRate || 1);
    updateLivePlayback();
  }

  function onPlayerReady() {
    ytReady = true;
    applyPendingSeek();
    reapplySlowMoIfNeeded();
    if (!state.slowMoLock) setPlayerPlaybackRate(1);
    updateLivePlayback();
    if (window.TTTrajectory) window.TTTrajectory.notifyPlayer();
  }

  function ensurePlayer(videoId) {
    if (!videoId) return;
    if (!window.YT || typeof window.YT.Player !== "function") {
      currentVideoId = videoId;
      return;
    }
    if (ytPlayer && typeof ytPlayer.loadVideoById === "function" && ytReady) {
      if (currentVideoId !== videoId) {
        ytPlayer.loadVideoById(videoId);
        currentVideoId = videoId;
      }
      return;
    }
    if (ytPlayer) return;
    ytPlayer = new window.YT.Player("yt-player", {
      videoId: videoId,
      width: "100%",
      height: "100%",
      playerVars: {
        playsinline: 1,
        rel: 0,
        modestbranding: 1,
        enablejsapi: 1,
        origin: window.location.origin
      },
      events: {
        onReady: onPlayerReady,
        onStateChange: onPlayerStateChange
      }
    });
    currentVideoId = videoId;
  }

  function loadYouTubeApi() {
    window.onYouTubeIframeAPIReady = function () {
      if (state.data) ensurePlayer(state.data.video_id);
    };
    if (window.YT && window.YT.Player) {
      window.onYouTubeIframeAPIReady();
      return;
    }
    const tag = document.createElement("script");
    tag.src = "https://www.youtube.com/iframe_api";
    tag.async = true;
    document.head.appendChild(tag);
  }

  async function fetchJson(path) {
    const response = await fetch(path, { cache: "no-store" });
    if (!response.ok) {
      throw new Error("無法載入 " + path + "（HTTP " + response.status + "）");
    }
    return response.json();
  }

  function showError(message) {
    const existing = document.querySelector(".error-banner");
    if (existing) existing.remove();
    const banner = document.createElement("div");
    banner.className = "error-banner wrap";
    banner.textContent = message;
    document.body.insertBefore(banner, document.querySelector("main"));
  }

  async function loadMatch(matchId) {
    const entry = state.matches.find(function (m) { return m.id === matchId; }) || state.matches[0];
    if (!entry) throw new Error("比賽清單是空的");
    const file = entry.file && entry.file.charAt(0) === "/" ? "." + entry.file : (entry.file || ("./data/" + entry.id + ".json"));
    const data = await fetchJson(file);
    state.matchId = entry.id;
    loadManualHighlights(entry.id);
    state.data = data;
    state.originalJson = JSON.stringify(data);
    state.selectedId = data.rallies.length ? data.rallies[0].rally_id : null;
    state.game = "ALL";
    state.server = "ALL";
    state.receiver = "ALL";
    state.type = "ALL";
    state.playbackSec = 0;
    state.playingGameNum = data.games && data.games.length ? data.games[0].game_num : 1;
    lastFollowRallyId = state.selectedId;
    lastSeek = null;
    pendingSeekSec = null;
    restoreNormalPlayback();
    closeBarSpeedPanel();
    PLAYERS = derivePlayers(data, entry);
    PRESETS = buildPresets(data, entry);
    populateFilters();
    renderHeader();
    renderFooter();
    if (els.chapterTrack) {
      els.chapterTrack.innerHTML = "";
      els.chapterTrack.removeAttribute("data-sig");
    }
    render(false);
    ensurePlayer(data.video_id);
    loadTrajectories(entry);
    loadSkeletons(entry);
    closeSkeletonPanel();
    resetSkeletonSelection();
  }

  function skeletonUrl(entry) {
    if (!entry || !entry.skeletons) return "";
    const path = String(entry.skeletons);
    if (path.charAt(0) === "/") return "." + path;
    if (path.charAt(0) === ".") return path;
    return "./" + path;
  }

  const SKELETON_PLAYER_COLORS = ["#4ade80", "#38bdf8", "#fbbf24", "#f472b6"];

  function skeletonButtonText(selected, players) {
    const names = selected || [];
    const all = players || [];
    if (!names.length) return "顯示骨架";
    if (all.length && names.length === all.length) return "骨架 全部";
    if (names.length === 1) return "骨架 " + names[0];
    return "骨架 (" + names.length + ")";
  }

  function currentSkeletonPlayers() {
    if (window.TTTrajectory && window.TTTrajectory.getSkeletonPlayers) {
      const names = window.TTTrajectory.getSkeletonPlayers();
      if (names && names.length) return names;
    }
    return state.skeletonPlayers.length ? state.skeletonPlayers.slice() : PLAYERS.slice();
  }

  function currentSelectedSkeletonPlayers() {
    if (window.TTTrajectory && window.TTTrajectory.getSelectedSkeletonPlayers) {
      return window.TTTrajectory.getSelectedSkeletonPlayers() || [];
    }
    return state.skeletonSelected.slice();
  }

  function renderSkeletonPlayerList() {
    const list = els.skeletonPlayerList;
    if (!list) return;
    const players = currentSkeletonPlayers();
    const selected = {};
    currentSelectedSkeletonPlayers().forEach(function (name) { selected[name] = true; });
    const colors = (window.TTTrajectory && window.TTTrajectory.getSkeletonPlayerColors)
      ? window.TTTrajectory.getSkeletonPlayerColors()
      : SKELETON_PLAYER_COLORS;
    list.innerHTML = "";
    players.forEach(function (name, index) {
      const label = document.createElement("label");
      label.className = "skeleton-player-option";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.value = name;
      input.checked = !!selected[name];
      input.setAttribute("data-player-index", String(index));
      const swatch = document.createElement("span");
      swatch.className = "skeleton-swatch";
      swatch.style.background = colors[index] || SKELETON_PLAYER_COLORS[index] || "#4ade80";
      swatch.setAttribute("aria-hidden", "true");
      const text = document.createElement("span");
      text.textContent = name;
      label.appendChild(input);
      label.appendChild(swatch);
      label.appendChild(text);
      list.appendChild(label);
    });
  }

  function syncSkeletonUi() {
    const wrap = els.skeletonWrap;
    const btn = els.skeletonToggle;
    const available = !!(window.TTTrajectory && window.TTTrajectory.hasSkeletons && window.TTTrajectory.hasSkeletons());
    const players = currentSkeletonPlayers();
    const selected = currentSelectedSkeletonPlayers();
    state.skeletonPlayers = players.slice();
    state.skeletonSelected = selected.slice();
    if (wrap) wrap.hidden = !available;
    if (btn) {
      btn.hidden = !available;
      btn.disabled = !available;
      const text = available ? skeletonButtonText(selected, players) : "顯示骨架";
      btn.textContent = text;
      btn.setAttribute("aria-pressed", selected.length ? "true" : "false");
      btn.setAttribute("aria-expanded", state.skeletonMenuOpen && available ? "true" : "false");
      btn.setAttribute("aria-label", text);
    }
    renderSkeletonPlayerList();
  }

  function setSkeletonPanelOpen(open) {
    const panel = els.skeletonPanel;
    const btn = els.skeletonToggle;
    const wrap = els.skeletonWrap;
    const canOpen = !!(open && wrap && !wrap.hidden && panel && btn && !btn.disabled);
    state.skeletonMenuOpen = canOpen;
    if (panel) panel.hidden = !canOpen;
    if (btn) btn.setAttribute("aria-expanded", canOpen ? "true" : "false");
    if (canOpen) {
      closeTrajWidthPanel();
      closeBarSpeedPanel();
      renderSkeletonPlayerList();
      if (window.TTTrajectory && window.TTTrajectory.ensureSkeletonPlayersLoaded) {
        window.TTTrajectory.ensureSkeletonPlayersLoaded().then(function () {
          if (state.skeletonMenuOpen) syncSkeletonUi();
        }).catch(function () {});
      }
    }
  }

  function closeSkeletonPanel() {
    setSkeletonPanelOpen(false);
  }

  function applySkeletonSelection(names) {
    if (window.TTTrajectory && window.TTTrajectory.setSelectedSkeletonPlayers) {
      window.TTTrajectory.setSelectedSkeletonPlayers(names || []);
    }
    state.skeletonSelected = currentSelectedSkeletonPlayers();
    syncSkeletonUi();
  }

  function resetSkeletonSelection() {
    applySkeletonSelection([]);
    closeSkeletonPanel();
  }

  function loadSkeletons(entry) {
    if (!window.TTTrajectory || typeof window.TTTrajectory.setSkeletonMatch !== "function") return;
    const url = skeletonUrl(entry);
    const players = PLAYERS.slice();
    state.skeletonPlayers = players;
    state.skeletonSelected = [];
    window.TTTrajectory.setSkeletonMatch({
      matchCode: entry && entry.id ? entry.id : "",
      url: url,
      players: players
    });
    syncSkeletonUi();
  }

  function trajectoryUrl(entry) {
    if (!entry) return "";
    if (entry.trajectories) {
      return entry.trajectories.charAt(0) === "/" ? "." + entry.trajectories : entry.trajectories;
    }
    return "";
  }

  function loadTrajectories(entry) {
    if (!window.TTTrajectory) return;
    const url = trajectoryUrl(entry);
    window.TTTrajectory.load(url).then(function (available) {
      if (entry && state.matchId && entry.id !== state.matchId) return;
      if (window.TTTrajectory.setWidthScale) {
        window.TTTrajectory.setWidthScale(state.trajWidthScale);
      }
      state.trajVisible = !!(available && state.trajWidthScale > 0);
      state.bouncesVisible = !!(window.TTTrajectory.hasBounces && window.TTTrajectory.hasBounces());
      syncTrajWidthUi();
      if (!available) closeTrajWidthPanel();
      if (state.data) renderTimeline(getFiltered());
    }).catch(function () {
      if (entry && state.matchId && entry.id !== state.matchId) return;
      state.trajVisible = false;
      state.bouncesVisible = false;
      closeTrajWidthPanel();
      if (state.data) renderTimeline(getFiltered());
    });
  }

  function formatTrajWidth(value) {
    const n = Math.max(0, Math.min(1, Number(value) || 0));
    return (Math.round(n * 100) / 100).toFixed(2);
  }

  function trajWidthValueText(value) {
    const text = formatTrajWidth(value);
    return Number(text) <= 0 ? "0（隱藏）" : text;
  }

  function syncTrajWidthUi() {
    const scale = window.TTTrajectory && window.TTTrajectory.getWidthScale
      ? window.TTTrajectory.getWidthScale()
      : state.trajWidthScale;
    state.trajWidthScale = Number(scale);
    state.trajVisible = !!(window.TTTrajectory && window.TTTrajectory.isEnabled && window.TTTrajectory.isEnabled());
    const text = formatTrajWidth(state.trajWidthScale);
    const valueText = trajWidthValueText(state.trajWidthScale);
    if (els.trajWidthSlider) {
      els.trajWidthSlider.value = text;
      els.trajWidthSlider.setAttribute("aria-valuenow", text);
      els.trajWidthSlider.setAttribute("aria-valuetext", valueText);
    }
    if (els.trajWidthValue) els.trajWidthValue.textContent = valueText;
  }

  function setTrajWidthPanelOpen(open) {
    const panel = els.trajWidthPanel;
    const btn = els.trajToggle;
    const wrap = els.trajWidthWrap;
    const canOpen = !!(open && wrap && !wrap.hidden && panel && btn);
    state.trajWidthOpen = canOpen;
    if (panel) panel.hidden = !canOpen;
    if (btn) btn.setAttribute("aria-expanded", canOpen ? "true" : "false");
    if (canOpen) {
      closeSkeletonPanel();
      if (els.trajWidthSlider) els.trajWidthSlider.focus();
    }
  }

  function closeTrajWidthPanel() {
    setTrajWidthPanelOpen(false);
  }

  function applyTrajWidthScale(value) {
    const next = window.TTTrajectory && window.TTTrajectory.setWidthScale
      ? window.TTTrajectory.setWidthScale(value)
      : Math.max(0, Math.min(1, Number(value) || 0));
    state.trajWidthScale = next;
    syncTrajWidthUi();
  }

  function syncBarSpeedUi() {
    const rate = clampBarPlaybackRate(state.barPlaybackRate);
    state.barPlaybackRate = rate;
    const two = formatBarRateTwo(rate);
    const buttonText = "回合條 " + formatBarRateButton(rate) + "×";
    const valueText = barRateValueText(rate);
    if (els.barSpeedToggle) {
      els.barSpeedToggle.textContent = buttonText;
      els.barSpeedToggle.setAttribute("aria-label", "回合條播放速度 " + two);
    }
    if (els.barSpeedSlider) {
      els.barSpeedSlider.value = two;
      els.barSpeedSlider.setAttribute("aria-valuenow", two);
      els.barSpeedSlider.setAttribute("aria-valuetext", valueText);
    }
    if (els.barSpeedValue) els.barSpeedValue.textContent = valueText;
    if (els.barSpeedPresets) {
      const buttons = els.barSpeedPresets.querySelectorAll("[data-rate]");
      for (let i = 0; i < buttons.length; i += 1) {
        const preset = clampBarPlaybackRate(buttons[i].getAttribute("data-rate"));
        buttons[i].classList.toggle("is-active", Math.abs(preset - rate) < 0.001);
      }
    }
    syncSlowMoInspection();
  }

  function setBarSpeedPanelOpen(open) {
    const panel = els.barSpeedPanel;
    const btn = els.barSpeedToggle;
    const canOpen = !!(open && panel && btn);
    state.barSpeedOpen = canOpen;
    if (panel) panel.hidden = !canOpen;
    if (btn) btn.setAttribute("aria-expanded", canOpen ? "true" : "false");
    if (canOpen) {
      closeTrajWidthPanel();
      closeSkeletonPanel();
      if (els.barSpeedSlider) els.barSpeedSlider.focus();
    }
  }

  function closeBarSpeedPanel() {
    setBarSpeedPanelOpen(false);
  }

  function applyBarPlaybackRate(value) {
    state.barPlaybackRate = clampBarPlaybackRate(value);
    syncBarSpeedUi();
    if (state.slowMoLock) {
      if (state.barPlaybackRate >= 1) restoreNormalPlayback();
      else setPlayerPlaybackRate(state.barPlaybackRate);
    }
  }

  function bindEvents() {
    els.matchSelect.addEventListener("change", function () {
      loadMatch(els.matchSelect.value).catch(function (err) {
        showError(err.message);
      });
    });

    ["game", "server", "receiver", "type"].forEach(function (key) {
      els[key].addEventListener("change", function () {
        state.game = els.game.value;
        state.server = els.server.value;
        state.receiver = els.receiver.value;
        state.type = els.type.value;
        render(false);
      });
    });

    els.presets.addEventListener("click", function (event) {
      const btn = event.target.closest("[data-preset]");
      if (btn) applyPreset(btn.getAttribute("data-preset"));
    });

    els.reset.addEventListener("click", resetFilters);

    els.chips.addEventListener("click", function (event) {
      const btn = event.target.closest("[data-id]");
      if (btn) selectRallyNormal(Number(btn.getAttribute("data-id")), true);
    });

    els.tbody.addEventListener("click", function (event) {
      const playBtn = event.target.closest("[data-play]");
      if (playBtn) {
        selectRallyNormal(Number(playBtn.getAttribute("data-play")), true);
        return;
      }
      const row = event.target.closest("tr[data-id]");
      if (row) selectRallyNormal(Number(row.getAttribute("data-id")), true);
    });

    els.prev.addEventListener("click", function () {
      const list = getFiltered();
      const index = list.findIndex(function (r) { return r.rally_id === state.selectedId; });
      if (index > 0) selectRallyNormal(list[index - 1].rally_id, true);
    });

    els.next.addEventListener("click", function () {
      const list = getFiltered();
      const index = list.findIndex(function (r) { return r.rally_id === state.selectedId; });
      if (index >= 0 && index + 1 < list.length) selectRallyNormal(list[index + 1].rally_id, true);
    });

    els.replay.addEventListener("click", function () {
      replayRallySlowMo(selectedRally());
    });

    els.timeline.addEventListener("click", onTimelinePointer);
    els.timeline.addEventListener("keydown", function (event) {
      const group = event.target && event.target.closest ? event.target.closest(".timeline-highlight") : null;
      if (!group) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      toggleManualHighlight(Number(group.getAttribute("data-rally-id")));
    });

    els.chapterTrack.addEventListener("click", function (event) {
      const btn = event.target.closest("[data-game]");
      if (btn) jumpToGame(Number(btn.getAttribute("data-game")));
    });

    els.scoreboardToggle.addEventListener("click", function () {
      state.scoreboardVisible = !state.scoreboardVisible;
      renderScoreboard();
    });

    if (els.trajToggle) {
      els.trajToggle.addEventListener("click", function (event) {
        event.stopPropagation();
        if (!state.trajWidthOpen) {
          closeBarSpeedPanel();
          closeSkeletonPanel();
        }
        setTrajWidthPanelOpen(!state.trajWidthOpen);
      });
    }

    if (els.trajWidthPanel) {
      els.trajWidthPanel.addEventListener("click", function (event) {
        event.stopPropagation();
      });
      els.trajWidthPanel.addEventListener("pointerdown", function (event) {
        event.stopPropagation();
      });
    }

    if (els.trajWidthSlider) {
      els.trajWidthSlider.addEventListener("input", function () {
        applyTrajWidthScale(els.trajWidthSlider.value);
      });
    }

    if (els.barSpeedToggle) {
      els.barSpeedToggle.addEventListener("click", function (event) {
        event.stopPropagation();
        setBarSpeedPanelOpen(!state.barSpeedOpen);
      });
    }

    if (els.barSpeedPanel) {
      els.barSpeedPanel.addEventListener("click", function (event) {
        event.stopPropagation();
      });
      els.barSpeedPanel.addEventListener("pointerdown", function (event) {
        event.stopPropagation();
      });
    }

    if (els.barSpeedSlider) {
      els.barSpeedSlider.addEventListener("input", function () {
        applyBarPlaybackRate(els.barSpeedSlider.value);
      });
    }

    if (els.barSpeedPresets) {
      els.barSpeedPresets.addEventListener("click", function (event) {
        const btn = event.target.closest("[data-rate]");
        if (btn) applyBarPlaybackRate(btn.getAttribute("data-rate"));
      });
    }

    document.addEventListener("click", function (event) {
      if (state.trajWidthOpen) {
        const wrap = els.trajWidthWrap;
        if (!(wrap && wrap.contains(event.target))) closeTrajWidthPanel();
      }
      if (state.barSpeedOpen) {
        const wrap = els.barSpeedWrap;
        if (!(wrap && wrap.contains(event.target))) closeBarSpeedPanel();
      }
      if (state.skeletonMenuOpen) {
        const wrap = els.skeletonWrap;
        if (!(wrap && wrap.contains(event.target))) closeSkeletonPanel();
      }
    });

    document.addEventListener("keydown", function (event) {
      if (event.key !== "Escape") return;
      if (state.trajWidthOpen) {
        closeTrajWidthPanel();
        if (els.trajToggle) els.trajToggle.focus();
      }
      if (state.barSpeedOpen) {
        closeBarSpeedPanel();
        if (els.barSpeedToggle) els.barSpeedToggle.focus();
      }
      if (state.skeletonMenuOpen) {
        closeSkeletonPanel();
        if (els.skeletonToggle) els.skeletonToggle.focus();
      }
    });

    if (els.bouncesToggle) {
      els.bouncesToggle.addEventListener("click", function () {
        state.bouncesVisible = window.TTTrajectory && window.TTTrajectory.isBouncesEnabled
          ? window.TTTrajectory.isBouncesEnabled()
          : false;
      });
    }

    if (els.skeletonToggle) {
      els.skeletonToggle.addEventListener("click", function (event) {
        event.stopPropagation();
        if (!state.skeletonMenuOpen) {
          closeTrajWidthPanel();
          closeBarSpeedPanel();
        }
        setSkeletonPanelOpen(!state.skeletonMenuOpen);
      });
    }

    if (els.skeletonPanel) {
      els.skeletonPanel.addEventListener("click", function (event) {
        event.stopPropagation();
      });
      els.skeletonPanel.addEventListener("pointerdown", function (event) {
        event.stopPropagation();
      });
    }

    if (els.skeletonPlayerList) {
      els.skeletonPlayerList.addEventListener("change", function (event) {
        const input = event.target;
        if (!input || input.type !== "checkbox") return;
        const selected = [];
        const boxes = els.skeletonPlayerList.querySelectorAll("input[type='checkbox']");
        for (let i = 0; i < boxes.length; i += 1) {
          if (boxes[i].checked) selected.push(boxes[i].value);
        }
        applySkeletonSelection(selected);
      });
    }

    if (els.skeletonSelectAll) {
      els.skeletonSelectAll.addEventListener("click", function (event) {
        event.stopPropagation();
        applySkeletonSelection(currentSkeletonPlayers());
      });
    }

    if (els.skeletonClear) {
      els.skeletonClear.addEventListener("click", function (event) {
        event.stopPropagation();
        applySkeletonSelection([]);
      });
    }

    window.addEventListener("resize", function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        if (state.data) renderTimeline(getFiltered());
      }, 120);
    });
  }

  function cacheElements() {
    els.title = $("page-title");
    els.meta = $("match-meta");
    els.matchSelect = $("match-select");
    els.count = $("match-count");
    els.presets = $("preset-row");
    els.game = $("f-game");
    els.server = $("f-server");
    els.receiver = $("f-receiver");
    els.type = $("f-type");
    els.reset = $("btn-reset");
    els.banner = $("rally-banner");
    els.prev = $("btn-prev");
    els.replay = $("btn-replay");
    els.next = $("btn-next");
    els.timeline = $("timeline-svg");
    els.chips = $("rally-chips");
    els.stats = $("stats-players");
    els.games = $("game-cards");
    els.tbody = $("rally-tbody");
    els.calib = $("calib-body");
    els.scoreboard = $("scoreboard");
    els.scoreboardHeader = $("scoreboard-header");
    els.scoreboardNamesA = $("scoreboard-names-a");
    els.scoreboardNamesB = $("scoreboard-names-b");
    els.scoreboardServeA = $("scoreboard-serve-a");
    els.scoreboardServeB = $("scoreboard-serve-b");
    els.scoreboardGamesA = $("scoreboard-games-a");
    els.scoreboardGamesB = $("scoreboard-games-b");
    els.scoreboardPointsA = $("scoreboard-points-a");
    els.scoreboardPointsB = $("scoreboard-points-b");
    els.scoreboardToggle = $("btn-scoreboard-toggle");
    els.trajToggle = $("btn-traj-toggle");
    els.trajWidthWrap = $("traj-width-wrap");
    els.trajWidthPanel = $("traj-width-panel");
    els.trajWidthSlider = $("traj-width-slider");
    els.trajWidthValue = $("traj-width-value");
    els.bouncesToggle = $("btn-bounces-toggle");
    els.skeletonToggle = $("btn-skeleton-toggle");
    els.skeletonWrap = $("skeleton-wrap");
    els.skeletonPanel = $("skeleton-panel");
    els.skeletonPlayerList = $("skeleton-player-list");
    els.skeletonSelectAll = $("btn-skeleton-all");
    els.skeletonClear = $("btn-skeleton-clear");
    els.barSpeedWrap = $("bar-speed-wrap");
    els.barSpeedToggle = $("btn-bar-speed");
    els.barSpeedPanel = $("bar-speed-panel");
    els.barSpeedSlider = $("bar-speed-slider");
    els.barSpeedValue = $("bar-speed-value");
    els.barSpeedPresets = els.barSpeedPanel ? els.barSpeedPanel.querySelector(".bar-speed-presets") : null;
    els.trajCanvas = $("traj-canvas");
    els.playerFrame = $("player-frame");
    els.chapterNow = $("chapter-now");
    els.chapterTrack = $("game-chapters-track");
    els.footerNote = $("footer-note");
  }

  async function init() {
    cacheElements();
    bindEvents();
    syncTrajWidthUi();
    syncBarSpeedUi();
    syncSlowMoInspection();
    syncSkeletonUi();
    if (window.TTTrajectory && els.trajCanvas && els.playerFrame) {
      window.TTTrajectory.init({
        canvas: els.trajCanvas,
        frame: els.playerFrame,
        toggle: els.trajToggle,
        widthWrap: els.trajWidthWrap,
        bounceToggle: els.bouncesToggle,
        skeletonToggle: els.skeletonToggle,
        skeletonWrap: els.skeletonWrap,
        onSkeletonData: function () { syncSkeletonUi(); },
        getPlayer: function () { return ytPlayer; },
        isPlayerReady: function () { return ytReady; },
        getFallbackTime: currentPlaybackSec,
        getLastSeek: function () {
          if (!lastSeek) return null;
          return {
            rally_id: lastSeek.rally_id,
            sec: lastSeek.sec,
            applied: lastSeek.applied,
            at: lastSeekAt
          };
        }
      });
    }
    loadYouTubeApi();
    try {
      state.matches = await fetchJson("./data/matches.json");
      if (!Array.isArray(state.matches) || !state.matches.length) {
        throw new Error("data/matches.json 必須是非空白陣列");
      }
      els.matchSelect.innerHTML = state.matches.map(function (m) {
        return '<option value="' + esc(m.id) + '">' + esc(m.title || m.id) + "</option>";
      }).join("");
      await loadMatch(state.matches[0].id);
    } catch (err) {
      els.title.textContent = "資料載入失敗";
      els.meta.textContent = err.message;
      showError(err.message);
    }
  }

  window.__ttApp = {
    getState: function () { return state; },
    getFiltered: getFiltered,
    getSeekSec: getSeekSec,
    getLastSeek: function () { return lastSeek; },
    isPlayerReady: function () { return ytReady; },
    getPendingSeek: function () { return pendingSeekSec; },
    getPlaybackSec: currentPlaybackSec,
    scoreAtTime: scoreAtTime,
    gamesWonAtTime: gamesWonAtTime,
    gameAtTime: gameAtTime,
    rallyAtTime: rallyAtTime,
    jumpToGame: jumpToGame,
    updateLivePlayback: updateLivePlayback,
    seekToSec: seekToSec,
    pauseVideo: function () {
      if (ytReady && ytPlayer && typeof ytPlayer.pauseVideo === "function") ytPlayer.pauseVideo();
    },
    getPlayerState: function () {
      if (!(ytReady && ytPlayer && typeof ytPlayer.getPlayerState === "function")) return null;
      try { return ytPlayer.getPlayerState(); } catch (err) { return null; }
    },
    getTrajectory: function () { return window.TTTrajectory || null; },
    getBarPlaybackRate: function () { return state.barPlaybackRate; },
    setBarPlaybackRate: applyBarPlaybackRate,
    getRequestedPlaybackRate: function () { return state.requestedPlaybackRate; },
    getPlayerPlaybackRate: function () {
      if (ytReady && ytPlayer && typeof ytPlayer.getPlaybackRate === "function") {
        try {
          const rate = ytPlayer.getPlaybackRate();
          if (typeof rate === "number" && isFinite(rate)) return rate;
        } catch (err) {
          return state.requestedPlaybackRate;
        }
      }
      return state.requestedPlaybackRate;
    },
    getSlowMoLock: function () { return state.slowMoLock; },
    getRallySlowMoWindow: function (rallyId) {
      const rally = findRallyById(rallyId);
      return rally ? rallySlowMoWindow(rally) : null;
    },
    selectRallyFromBar: selectRallyFromBar,
    restoreNormalPlayback: restoreNormalPlayback,
    syncSlowMoPlayback: syncSlowMoPlayback
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
