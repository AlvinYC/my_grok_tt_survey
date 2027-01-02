(function () {
  "use strict";

  var canvas = null;
  var labelsEl = null;
  var iconsEl = null;
  var ctx = null;
  var audio = null;
  var peaks = [];
  var duration = 0;
  var segments = [];
  var activeId = "";
  var pending = null;
  var drag = null;
  var rafId = 0;
  var audioCtx = null;
  var loadToken = 0;
  var onChange = null;
  var onSelect = null;
  var onEdit = null;
  var cssWidth = 0;
  var rulerH = 18;
  var labelH = 22;

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function formatSec(sec) {
    var value = Math.max(0, sec || 0);
    var whole = Math.floor(value);
    var frac = Math.round((value - whole) * 10);
    if (frac === 10) {
      whole += 1;
      frac = 0;
    }
    return whole + "." + frac + "s";
  }

  function ensureContext() {
    var Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    if (!audioCtx) audioCtx = new Ctor();
    if (audioCtx.state === "suspended") audioCtx.resume();
    return audioCtx;
  }

  function computePeaks(buffer, count) {
    var channel = buffer.getChannelData(0);
    var block = Math.max(1, Math.floor(channel.length / count));
    var out = [];
    for (var i = 0; i < count; i += 1) {
      var start = i * block;
      var end = Math.min(channel.length, start + block);
      var peak = 0;
      for (var j = start; j < end; j += 1) {
        var v = Math.abs(channel[j]);
        if (v > peak) peak = v;
      }
      out.push(peak);
    }
    return out;
  }

  function timeToX(time) {
    if (!duration) return 0;
    return (clamp(time, 0, duration) / duration) * cssWidth;
  }

  function xToTime(x) {
    if (!cssWidth || !duration) return 0;
    return clamp(x / cssWidth, 0, 1) * duration;
  }

  function pointerPos(event) {
    var rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function findSegment(id) {
    return segments.find(function (item) { return item.id === id; }) || null;
  }

  function hitSegment(x) {
    var time = xToTime(x);
    var hits = segments.filter(function (item) {
      return time >= item.start && time <= item.end;
    });
    if (!hits.length) return null;
    hits.sort(function (a, b) { return (a.end - a.start) - (b.end - b.start); });
    return hits[0];
  }

  function nearEdge(x) {
    var best = null;
    segments.forEach(function (item) {
      var startX = timeToX(item.start);
      var endX = timeToX(item.end);
      if (Math.abs(x - startX) <= 12) best = { id: item.id, edge: "start" };
      if (Math.abs(x - endX) <= 12) best = { id: item.id, edge: "end" };
    });
    if (!best && pending) {
      if (Math.abs(x - timeToX(pending.start)) <= 12) best = { id: "", edge: "pending-start" };
      if (Math.abs(x - timeToX(pending.end)) <= 12) best = { id: "", edge: "pending-end" };
    }
    return best;
  }

  function activeRange() {
    var active = findSegment(activeId);
    if (active) return { start: active.start, end: active.end, id: active.id };
    if (pending) return { start: pending.start, end: pending.end, id: "" };
    return null;
  }

  function renderLabels() {
    if (!labelsEl) return;
    labelsEl.innerHTML = "";
    segments.forEach(function (item) {
      var x1 = timeToX(item.start);
      var x2 = timeToX(item.end);
      var width = Math.max(28, x2 - x1);
      var label = document.createElement("button");
      label.type = "button";
      label.className = "wave-seg-label" + (item.id === activeId ? " is-active" : "") + (item.source === "manual" ? " is-manual" : "");
      label.style.left = x1 + "px";
      label.style.width = width + "px";
      var text = item.text || item.draft_text || "（空白）";
      label.textContent = "";
      var textSpan = document.createElement("span");
      textSpan.className = "wave-seg-text";
      textSpan.textContent = text;
      label.appendChild(textSpan);
      if (item.speaker) {
        var tag = document.createElement("span");
        tag.className = "wave-speaker-tag";
        tag.textContent = item.speaker;
        label.appendChild(tag);
      }
      if (item.action === "remove") label.style.textDecoration = "line-through";
      label.title = text + (item.speaker ? " · " + item.speaker : "");
      label.addEventListener("click", function (event) {
        event.stopPropagation();
        setActive(item.id);
      });
      labelsEl.appendChild(label);
    });
  }

  function draw() {
    if (!ctx) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 3);
    var width = canvas.clientWidth;
    var height = canvas.clientHeight;
    cssWidth = width;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "#f4f8fb";
    ctx.fillRect(0, 0, width, height);

    var waveTop = 4;
    var waveBottom = height - rulerH;
    var mid = (waveTop + waveBottom) / 2;
    var amp = (waveBottom - waveTop) / 2 - 2;

    segments.forEach(function (item) {
      var x1 = timeToX(item.start);
      var x2 = timeToX(item.end);
      ctx.fillStyle = item.source === "manual" ? "rgba(29, 111, 232, 0.18)" : "rgba(234, 179, 8, 0.28)";
      ctx.fillRect(x1, waveTop, Math.max(2, x2 - x1), waveBottom - waveTop);
      ctx.strokeStyle = item.id === activeId ? "#0f7a5a" : (item.source === "manual" ? "#1d6fe8" : "#ca8a04");
      ctx.lineWidth = item.id === activeId ? 2 : 1;
      ctx.strokeRect(x1, waveTop, Math.max(2, x2 - x1), waveBottom - waveTop);
    });

    if (pending) {
      var px1 = timeToX(pending.start);
      var px2 = timeToX(pending.end);
      ctx.fillStyle = "rgba(15, 122, 90, 0.16)";
      ctx.fillRect(px1, waveTop, Math.max(1, px2 - px1), waveBottom - waveTop);
    }

    ctx.strokeStyle = "#1d6f8a";
    ctx.lineWidth = 1;
    ctx.beginPath();
    var n = peaks.length || 1;
    for (var i = 0; i < n; i += 1) {
      var x = (i + 0.5) * (width / n);
      var peak = peaks[i] || 0;
      ctx.moveTo(x, mid - peak * amp);
      ctx.lineTo(x, mid + peak * amp);
    }
    ctx.stroke();

    var playX = timeToX(audio ? audio.currentTime : 0);
    ctx.strokeStyle = "#e23d3d";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(playX, 0);
    ctx.lineTo(playX, height);
    ctx.stroke();

    ctx.fillStyle = "#5c6b78";
    ctx.font = "11px sans-serif";
    ctx.textBaseline = "bottom";
    var step = duration > 8 ? 1 : 0.5;
    for (var t = 0; t <= duration + 0.001; t += step) {
      var tx = timeToX(t);
      ctx.fillRect(tx, height - rulerH, 1, 4);
      ctx.fillText(String(Math.round(t * 10) / 10), Math.min(width - 18, tx + 2), height - 2);
    }
    renderLabels();
    renderIcons();
  }

  function renderIcons() {
    if (!iconsEl) return;
    iconsEl.innerHTML = "";
    segments.forEach(function (item) {
      var kind = item.action === "remove" ? "remove" : item.state;
      if (kind !== "in_dataset" && kind !== "ready" && kind !== "remove") return;
      var x1 = timeToX(item.start);
      var x2 = timeToX(item.end);
      var icon = document.createElement("span");
      icon.className = "wave-icon " + kind;
      icon.style.left = Math.max(0, (x1 + x2) / 2 - 9) + "px";
      icon.textContent = kind === "in_dataset" ? "▣" : (kind === "ready" ? "+" : "−");
      icon.title = kind === "in_dataset" ? "已在資料集" : (kind === "ready" ? "待加入" : "待移出");
      iconsEl.appendChild(icon);
    });
  }

  function tick() {
    draw();
    if (audio && !audio.paused) rafId = window.requestAnimationFrame(tick);
    else rafId = 0;
  }

  function startTicker() {
    if (!rafId) rafId = window.requestAnimationFrame(tick);
  }

  function emit() {
    if (typeof onChange === "function") onChange(activeRange());
    draw();
  }

  function setActive(id, silent) {
    activeId = id || "";
    pending = null;
    if (!silent && typeof onSelect === "function") onSelect(activeId);
    emit();
  }

  function setSegments(list) {
    segments = (list || []).map(function (item) {
      return {
        id: item.id,
        start: Number(item.start) || 0,
        end: Number(item.end) || 0,
        source: item.source || "asr",
        text: item.text || "",
        draft_text: item.draft_text || "",
        state: item.state || "ignore",
        action: item.action || "",
        speaker: item.speaker || ""
      };
    });
    if (activeId && !findSegment(activeId)) activeId = "";
    draw();
  }

  function setSelection(start, end) {
    var a = clamp(Math.min(start, end), 0, duration || 0);
    var b = clamp(Math.max(start, end), 0, duration || 0);
    pending = b - a < 0.04 ? null : { start: a, end: b };
    activeId = "";
    emit();
  }

  function clearSelection() {
    pending = null;
    activeId = "";
    emit();
    if (typeof onSelect === "function") onSelect("");
  }

  function onPointerDown(event) {
    if (!duration) return;
    event.preventDefault();
    canvas.setPointerCapture && canvas.setPointerCapture(event.pointerId);
    var pos = pointerPos(event);
    var edge = nearEdge(pos.x);
    drag = {
      mode: edge ? edge.edge : "maybe",
      id: edge ? edge.id : "",
      startX: pos.x,
      origin: xToTime(pos.x),
      moved: false
    };
  }

  function onPointerMove(event) {
    if (!drag) return;
    event.preventDefault();
    var x = pointerPos(event).x;
    if (Math.abs(x - drag.startX) > 5) drag.moved = true;
    var time = xToTime(x);
    if (drag.mode === "start" || drag.mode === "end") {
      var seg = findSegment(drag.id);
      if (!seg) return;
      if (drag.mode === "start") seg.start = clamp(Math.min(time, seg.end - 0.04), 0, duration);
      else seg.end = clamp(Math.max(time, seg.start + 0.04), 0, duration);
      if (typeof onEdit === "function") onEdit(seg.id, seg.start, seg.end, false);
      draw();
    } else if (drag.mode === "pending-start" && pending) {
      pending.start = clamp(Math.min(time, pending.end - 0.04), 0, duration);
      draw();
    } else if (drag.mode === "pending-end" && pending) {
      pending.end = clamp(Math.max(time, pending.start + 0.04), 0, duration);
      draw();
    } else if (drag.moved) {
      drag.mode = "select";
      setSelection(drag.origin, time);
    }
  }

  function onPointerUp(event) {
    if (!drag) return;
    event.preventDefault();
    var x = pointerPos(event).x;
    if (!drag.moved && drag.mode === "maybe") {
      var hit = hitSegment(x);
      if (hit) setActive(hit.id);
      else {
        activeId = "";
        pending = null;
        if (audio) audio.currentTime = xToTime(x);
        draw();
        if (typeof onSelect === "function") onSelect("");
      }
    } else if (drag.mode === "start" || drag.mode === "end") {
      var seg = findSegment(drag.id);
      if (seg && typeof onEdit === "function") onEdit(seg.id, seg.start, seg.end, true);
      emit();
    } else if (drag.mode === "select" || drag.mode === "pending-start" || drag.mode === "pending-end") {
      emit();
    }
    drag = null;
  }

  function bindCanvas() {
    canvas.style.touchAction = "none";
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("resize", draw);
  }

  async function load(url) {
    var token = ++loadToken;
    peaks = [];
    duration = audio && isFinite(audio.duration) ? audio.duration : 0;
    pending = null;
    draw();
    var context = ensureContext();
    if (!context) throw new Error("Web Audio unavailable");
    var response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error("audio fetch failed");
    var raw = await response.arrayBuffer();
    var buffer = await context.decodeAudioData(raw.slice(0));
    if (token !== loadToken) return;
    duration = buffer.duration;
    var count = Math.max(80, Math.floor((canvas.clientWidth || 320) * 1.5));
    peaks = computePeaks(buffer, count);
    emit();
  }

  function mount(options) {
    canvas = options.canvas;
    labelsEl = options.labelsEl || null;
    iconsEl = options.iconsEl || null;
    audio = options.audio;
    onChange = options.onChange || null;
    onSelect = options.onSelect || null;
    onEdit = options.onEdit || null;
    ctx = canvas.getContext("2d");
    bindCanvas();
    audio.addEventListener("play", startTicker);
    audio.addEventListener("seeked", draw);
    audio.addEventListener("timeupdate", draw);
    audio.addEventListener("loadedmetadata", function () {
      if (isFinite(audio.duration)) duration = audio.duration;
      draw();
    });
    draw();
  }

  window.AsrWaveform = {
    mount: mount,
    load: load,
    draw: draw,
    startTicker: startTicker,
    setSegments: setSegments,
    setActive: setActive,
    getActiveId: function () { return activeId; },
    getSelection: activeRange,
    getPending: function () { return pending ? { start: pending.start, end: pending.end } : null; },
    setSelection: setSelection,
    clearSelection: clearSelection,
    getDuration: function () { return duration; },
    formatSec: formatSec
  };
})();
