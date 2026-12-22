(function () {
  "use strict";

  const PLAYERS = ["Alvin", "Howard", "Bruce", "Ike"];
  const PRESETS = [
    { id: "all", label: "全部", game: "ALL", server: "ALL", receiver: "ALL", type: "ALL" },
    { id: "alvin-recv-bruce", label: "Alvin 接 Bruce", game: "ALL", server: "Bruce", receiver: "Alvin", type: "ALL" },
    { id: "bruce-recv-alvin", label: "Bruce 接 Alvin", game: "ALL", server: "Alvin", receiver: "Bruce", type: "ALL" },
    { id: "alvin-bh", label: "Alvin 反手發球", game: "ALL", server: "Alvin", receiver: "ALL", type: "反手發球" },
    { id: "game5", label: "第 5 局", game: "5", server: "ALL", receiver: "ALL", type: "ALL" }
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
    selectedId: null
  };

  let ytPlayer = null;
  let ytReady = false;
  let pendingSeekSec = null;
  let currentVideoId = "";
  let lastSeek = null;
  let resizeTimer = null;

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
    return (team || []).join("/");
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
    const typeLabel = data.match_type === "doubles" ? "雙打" : data.match_type;
    els.meta.textContent = [
      typeLabel,
      (data.summary && data.summary.total_games ? data.summary.total_games : data.games.length) + " 局",
      (data.summary && data.summary.total_rallies ? data.summary.total_rallies : data.rallies.length) + " 回合",
      data.duration_str,
      teamLabel(data.team_a) + " VS " + teamLabel(data.team_b)
    ].join(" · ");
  }

  function renderBanner(rally) {
    if (!rally) {
      els.banner.textContent = "目前條件沒有符合的回合";
      return;
    }
    els.banner.textContent = [
      "第 " + rally.game_num + " 局",
      "第 " + rally.rally_in_game + " 球",
      "發球 " + (rally.serve_time_str || formatClock(rally.start_sec)),
      "起播 " + (rally.yt_time_str || formatClock(getSeekSec(rally))),
      rally.server + " → " + rally.receiver,
      rally.serve_type,
      rally.score_before + " → " + rally.score_after
    ].join(" · ");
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

  function renderTimeline(list) {
    const svg = els.timeline;
    const wrap = svg.parentElement;
    const containerWidth = Math.max(280, Math.floor((wrap && wrap.clientWidth) || 320));
    const minPerRally = 14;
    const width = Math.max(containerWidth, 32 + list.length * minPerRally);
    const height = 88;
    const padX = 16;
    const inner = width - padX * 2;
    const spanInfo = timelineSpan(list);
    const ns = "http://www.w3.org/2000/svg";
    const hits = [];

    svg.setAttribute("viewBox", "0 0 " + width + " " + height);
    svg.setAttribute("width", String(width));
    svg.setAttribute("height", String(height));
    svg.style.width = width + "px";
    while (svg.firstChild) svg.removeChild(svg.firstChild);

    const track = document.createElementNS(ns, "rect");
    track.setAttribute("x", String(padX));
    track.setAttribute("y", "46");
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
        band.setAttribute("y", "10");
        band.setAttribute("width", String(w));
        band.setAttribute("height", "16");
        band.setAttribute("rx", "4");
        band.setAttribute("fill", g.game_num % 2 ? "#e7eef5" : "#dce6ef");
        svg.appendChild(band);

        if (w >= 28) {
          const label = document.createElementNS(ns, "text");
          label.setAttribute("x", String(bandX + 4));
          label.setAttribute("y", "22");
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
      bar.setAttribute("y", String(49 - barH / 2));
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
      svg.appendChild(group);
    });

    svg._hits = hits;
    if (wrap && selectedCx != null) {
      const target = selectedCx - wrap.clientWidth / 2;
      wrap.scrollLeft = Math.max(0, target);
    }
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
    const point = event.changedTouches ? event.changedTouches[0] : event;
    if (!point) return;
    const hit = nearestTimelineRally(point.clientX);
    if (hit) selectRally(hit.id, true);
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
      return '<article class="game-card">' +
        "<h3>第 " + g.game_num + " 局</h3>" +
        '<p class="score">' + esc(g.final_score_str) + "</p>" +
        "<p>" + esc(g.winner) + " 勝</p>" +
        "<p>" + g.n_rallies + " 回合 · " + formatClock(g.start_sec) + "–" + formatClock(g.end_sec) + "</p>" +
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
        "<td>" + esc(rally.serve_type) + "</td>" +
        "<td>" + esc(rally.score_before) + " → " + esc(rally.score_after) + "</td>" +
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
        "<p>推論比分：" + esc(rally.score_before) + " → " + esc(rally.score_after) +
          " · 得分方 " + esc(rally.point_winner) +
          " · 信心 " + esc(rally.score_confidence) + "</p>" +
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
    els.count.textContent = "符合條件：" + list.length + " 球";
    renderPresets();
    renderBanner(rally);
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

  function selectRally(rallyId, shouldSeek) {
    state.selectedId = rallyId;
    render(shouldSeek);
  }

  function seekToRally(rally) {
    const sec = getSeekSec(rally);
    lastSeek = {
      rally_id: rally.rally_id,
      sec: sec,
      requestedPlay: true,
      applied: false
    };
    if (ytReady && ytPlayer && typeof ytPlayer.seekTo === "function") {
      ytPlayer.seekTo(sec, true);
      if (typeof ytPlayer.playVideo === "function") ytPlayer.playVideo();
      lastSeek.applied = true;
      pendingSeekSec = null;
    } else {
      pendingSeekSec = sec;
    }
  }

  function applyPendingSeek() {
    if (pendingSeekSec == null || !ytReady || !ytPlayer) return;
    ytPlayer.seekTo(pendingSeekSec, true);
    if (typeof ytPlayer.playVideo === "function") ytPlayer.playVideo();
    if (lastSeek) lastSeek.applied = true;
    pendingSeekSec = null;
  }

  function onPlayerReady() {
    ytReady = true;
    applyPendingSeek();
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
        onReady: onPlayerReady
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
    state.data = data;
    state.originalJson = JSON.stringify(data);
    state.selectedId = data.rallies.length ? data.rallies[0].rally_id : null;
    state.game = "ALL";
    state.server = "ALL";
    state.receiver = "ALL";
    state.type = "ALL";
    populateFilters();
    renderHeader();
    render(false);
    ensurePlayer(data.video_id);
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
      if (btn) selectRally(Number(btn.getAttribute("data-id")), true);
    });

    els.tbody.addEventListener("click", function (event) {
      const playBtn = event.target.closest("[data-play]");
      if (playBtn) {
        selectRally(Number(playBtn.getAttribute("data-play")), true);
        return;
      }
      const row = event.target.closest("tr[data-id]");
      if (row) selectRally(Number(row.getAttribute("data-id")), true);
    });

    els.prev.addEventListener("click", function () {
      const list = getFiltered();
      const index = list.findIndex(function (r) { return r.rally_id === state.selectedId; });
      if (index > 0) selectRally(list[index - 1].rally_id, true);
    });

    els.next.addEventListener("click", function () {
      const list = getFiltered();
      const index = list.findIndex(function (r) { return r.rally_id === state.selectedId; });
      if (index >= 0 && index + 1 < list.length) selectRally(list[index + 1].rally_id, true);
    });

    els.replay.addEventListener("click", function () {
      const rally = selectedRally();
      if (rally) seekToRally(rally);
    });

    els.timeline.addEventListener("click", onTimelinePointer);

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
  }

  async function init() {
    cacheElements();
    bindEvents();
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
    getPendingSeek: function () { return pendingSeekSec; }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
