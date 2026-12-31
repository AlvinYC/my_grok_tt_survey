(function () {
  "use strict";

  var canvas = null;
  var ctx = null;
  var audio = null;
  var peaks = [];
  var duration = 0;
  var selection = null;
  var drag = null;
  var rafId = 0;
  var audioCtx = null;
  var loadToken = 0;
  var onChange = null;
  var cssWidth = 0;
  var cssHeight = 120;
  var rulerH = 18;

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

  function pointerX(event) {
    var rect = canvas.getBoundingClientRect();
    var point = event.touches && event.touches[0] ? event.touches[0] : event;
    return point.clientX - rect.left;
  }

  function draw() {
    if (!ctx) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 3);
    var width = canvas.clientWidth;
    var height = canvas.clientHeight;
    cssWidth = width;
    cssHeight = height;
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

    if (selection) {
      var x1 = timeToX(selection.start);
      var x2 = timeToX(selection.end);
      ctx.fillStyle = "rgba(15, 122, 90, 0.18)";
      ctx.fillRect(x1, waveTop, Math.max(1, x2 - x1), waveBottom - waveTop);
      ctx.fillStyle = "#0f7a5a";
      ctx.fillRect(x1 - 1, waveTop, 2, waveBottom - waveTop);
      ctx.fillRect(x2 - 1, waveTop, 2, waveBottom - waveTop);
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
  }

  function tick() {
    draw();
    if (audio && !audio.paused) {
      rafId = window.requestAnimationFrame(tick);
    } else {
      rafId = 0;
    }
  }

  function startTicker() {
    if (!rafId) rafId = window.requestAnimationFrame(tick);
  }

  function emit() {
    if (typeof onChange === "function") onChange(getSelection());
    draw();
  }

  function getSelection() {
    if (!selection) return null;
    return { start: selection.start, end: selection.end };
  }

  function setSelection(start, end) {
    var a = clamp(Math.min(start, end), 0, duration || 0);
    var b = clamp(Math.max(start, end), 0, duration || 0);
    if (b - a < 0.04) {
      selection = null;
    } else {
      selection = { start: a, end: b };
    }
    emit();
  }

  function clearSelection() {
    selection = null;
    emit();
  }

  function nearEdge(x) {
    if (!selection) return null;
    var startX = timeToX(selection.start);
    var endX = timeToX(selection.end);
    if (Math.abs(x - startX) <= 12) return "start";
    if (Math.abs(x - endX) <= 12) return "end";
    return null;
  }

  function onPointerDown(event) {
    if (!duration) return;
    event.preventDefault();
    canvas.setPointerCapture && canvas.setPointerCapture(event.pointerId);
    var x = pointerX(event);
    var edge = nearEdge(x);
    drag = {
      mode: edge || "maybe",
      startX: x,
      origin: xToTime(x),
      moved: false
    };
  }

  function onPointerMove(event) {
    if (!drag) return;
    event.preventDefault();
    var x = pointerX(event);
    if (Math.abs(x - drag.startX) > 5) drag.moved = true;
    if (drag.mode === "start" && selection) {
      setSelection(xToTime(x), selection.end);
    } else if (drag.mode === "end" && selection) {
      setSelection(selection.start, xToTime(x));
    } else if (drag.moved) {
      drag.mode = "select";
      setSelection(drag.origin, xToTime(x));
    }
  }

  function onPointerUp(event) {
    if (!drag) return;
    event.preventDefault();
    var x = pointerX(event);
    if (!drag.moved && drag.mode === "maybe") {
      if (audio) audio.currentTime = xToTime(x);
      draw();
    } else if (drag.mode === "select" || drag.mode === "start" || drag.mode === "end") {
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
    selection = null;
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
    audio = options.audio;
    onChange = options.onChange || null;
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
    getSelection: getSelection,
    clearSelection: clearSelection,
    getDuration: function () { return duration; },
    formatSec: formatSec
  };
})();
