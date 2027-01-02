(function () {
  "use strict";

  var CACHE_V = "20270102c";
  var STORAGE_PREFIX = "asr_label_v5:";
  var STORAGE_PREFIX_V4 = "asr_label_v4:";
  var STORAGE_PREFIX_V3 = "asr_label_v3:";
  var STORAGE_PREFIX_V2 = "asr_label_v2:";
  var STORAGE_PREFIX_V1 = "asr_label_v1:";
  var NEW_SPEAKERS_KEY = "asr_new_speakers_v1";
  var LAST_SPEAKER_KEY = "asr_last_speaker_v1";
  var PREFS_KEY = "asr_label_prefs_v1";
  var UNLOCK_KEY = "asr_label_unlocked_v1";
  var YT_PANEL_KEY = "asr_yt_panel_expanded_v1";
  var PASSWORD_HASH = "5cd38f85f66bc64702320d8cb9cb702914e210fc4756e158660976cc9df664c0";
  var FILTERS = [
    { id: "all", label: "全部" },
    { id: "ready", label: "有待加入" },
    { id: "in_dataset", label: "已在資料集" }
  ];

  var els = {
    meta: document.getElementById("page-meta"),
    error: document.getElementById("error-banner"),
    gate: document.getElementById("gate"),
    gateForm: document.getElementById("gate-form"),
    gatePassword: document.getElementById("gate-password"),
    gateError: document.getElementById("gate-error"),
    headerActions: document.getElementById("header-actions"),
    workspace: document.getElementById("workspace"),
    videoPicker: document.getElementById("video-picker"),
    videoSelect: document.getElementById("video-select"),
    runPicker: document.getElementById("run-picker"),
    runSelect: document.getElementById("run-select"),
    exportBtn: document.getElementById("btn-export"),
    importBtn: document.getElementById("btn-import"),
    importFile: document.getElementById("import-file"),
    progressSummary: document.getElementById("progress-summary"),
    progressGrid: document.getElementById("progress-grid"),
    filters: document.getElementById("status-filters"),
    phoneStep: document.getElementById("phone-step"),
    clipJump: document.getElementById("clip-jump"),
    clipList: document.getElementById("clip-list"),
    clipIdLine: document.getElementById("clip-id-line"),
    editedBadge: document.getElementById("edited-badge"),
    clipMeta: document.getElementById("clip-meta"),
    ytCard: document.getElementById("yt-card"),
    ytToggle: document.getElementById("btn-yt-toggle"),
    ytToggleTime: document.getElementById("yt-toggle-time"),
    ytToggleAction: document.getElementById("yt-toggle-action"),
    ytPanel: document.getElementById("yt-panel"),
    videoPlayBtn: document.getElementById("btn-video-play"),
    videoBackBtn: document.getElementById("btn-video-back"),
    videoFwdBtn: document.getElementById("btn-video-fwd"),
    prerollInput: document.getElementById("preroll-sec"),
    ytTime: document.getElementById("yt-time"),
    ytRange: document.getElementById("yt-range"),
    ytFollow: document.getElementById("yt-follow"),
    ytFollowText: document.getElementById("yt-follow-text"),
    jumpPlayheadBtn: document.getElementById("btn-jump-playhead"),
    ytStatus: document.getElementById("yt-status"),
    ytOpenLink: document.getElementById("yt-open-link"),
    waveCanvas: document.getElementById("wave-canvas"),
    waveTime: document.getElementById("wave-time"),
    waveSelection: document.getElementById("wave-selection"),
    waveLabels: document.getElementById("wave-labels"),
    waveIcons: document.getElementById("wave-icons"),
    addSegmentBtn: document.getElementById("btn-add-segment"),
    deleteSegmentBtn: document.getElementById("btn-delete-segment"),
    clearSelectionBtn: document.getElementById("btn-clear-selection"),
    legacyBlock: document.getElementById("legacy-block"),
    legacyText: document.getElementById("legacy-text"),
    legacyToSegmentBtn: document.getElementById("btn-legacy-to-segment"),
    segmentEditors: document.getElementById("segment-editors"),
    speakerPicker: document.getElementById("speaker-picker"),
    speakerPickerBody: document.getElementById("speaker-picker-body"),
    listAudio: document.getElementById("list-audio"),
    audio: document.getElementById("clip-audio"),
    playBtn: document.getElementById("btn-play"),
    replayBtn: document.getElementById("btn-replay"),
    loopBtn: document.getElementById("btn-loop"),
    audioStatus: document.getElementById("audio-status"),
    speaker: document.getElementById("field-speaker"),
    notes: document.getElementById("field-notes"),
    validation: document.getElementById("validation-hint"),
    saveLine: document.getElementById("save-line"),
    prevBtn: document.getElementById("btn-prev"),
    nextBtn: document.getElementById("btn-next"),
    modal: document.getElementById("export-modal"),
    modalTitle: document.getElementById("export-modal-title"),
    modalBody: document.getElementById("export-modal-body"),
    modalActions: document.getElementById("export-modal-actions")
  };

  var state = {
    dataset: null,
    videoCode: "",
    filter: "all",
    clipId: "",
    loop: false,
    rate: 1,
    preroll: 3,
    labels: {},
    ytMountedId: "",
    ytMountingId: "",
    lastCuedClipId: "",
    playheadClipId: "",
    ytExpanded: false,
    listPlayingId: "",
    activeSegmentId: "",
    speakers: null,
    newSpeakers: [],
    lastSpeaker: "",
    speakerPickerSegmentId: "",
    asrRun: ""
  };

  function storageKey(videoCode, clipId) {
    return STORAGE_PREFIX + videoCode + ":" + clipId;
  }

  function storageKeyV1(videoCode, clipId) {
    return STORAGE_PREFIX_V1 + videoCode + ":" + clipId;
  }

  function storageKeyV2(videoCode, clipId) {
    return STORAGE_PREFIX_V2 + videoCode + ":" + clipId;
  }

  function storageKeyV3(videoCode, clipId) {
    return STORAGE_PREFIX_V3 + videoCode + ":" + clipId;
  }

  function storageKeyV4(videoCode, clipId) {
    return STORAGE_PREFIX_V4 + videoCode + ":" + clipId;
  }

  function readJson(key) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (err) {
      return null;
    }
  }

  function writeJson(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }

  function loadPrefs() {
    var prefs = readJson(PREFS_KEY) || {};
    state.loop = !!prefs.loop;
    state.rate = prefs.rate === 0.75 || prefs.rate === 0.5 ? prefs.rate : 1;
    state.filter = prefs.filter || "all";
    state.videoCode = prefs.videoCode || "";
    state.asrRun = prefs.asrRun || "";
    state.clipId = prefs.clipId || "";
    var preroll = Number(prefs.preroll);
    state.preroll = isFinite(preroll) ? Math.min(15, Math.max(0, preroll)) : 3;
  }

  function savePrefs() {
    writeJson(PREFS_KEY, {
      loop: state.loop,
      rate: state.rate,
      filter: state.filter,
      videoCode: state.videoCode,
      asrRun: state.asrRun,
      clipId: state.clipId,
      preroll: state.preroll
    });
  }

  function originalClip(clipId) {
    return (state.dataset.clips || []).find(function (clip) {
      return clip.id === clipId;
    });
  }

  function nextManualId(clip, segments) {
    var max = 0;
    var rawId = clip.clip_id || clip.id;
    var pattern = new RegExp("^" + rawId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "_m(\\d+)$");
    function consider(id) {
      var match = pattern.exec(id || "");
      if (match) max = Math.max(max, Number(match[1]));
    }
    (clip.segments || []).forEach(function (seg) { consider(seg.id); });
    (segments || []).forEach(function (seg) { consider(seg.id); });
    var raw = clip.clip_id || clip.id;
    return raw + "_m" + String(max + 1).padStart(2, "0");
  }

  function intervalIou(a0, a1, b0, b1) {
    var overlap = Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
    var union = (a1 - a0) + (b1 - b0) - overlap;
    return union > 0 ? overlap / union : 0;
  }

  function goldBoxesForVideo() {
    return ((state.dataset && state.dataset.gold_boxes) || []).filter(function (box) {
      return box.video_code === state.videoCode;
    });
  }

  function overlayGoldBoxes(clip, segments) {
    var clipStart = Number(clip.start_sec) || 0;
    var clipEnd = Number(clip.end_sec) || clipStart;
    goldBoxesForVideo().forEach(function (box) {
      var absStart = Number(box.abs_start) || 0;
      var absEnd = Number(box.abs_end) || 0;
      if (absEnd <= clipStart || absStart >= clipEnd) return;
      var relStart = Math.max(0, absStart - clipStart);
      var relEnd = Math.min(clipEnd - clipStart, absEnd - clipStart);
      var best = null;
      var bestIou = 0;
      segments.forEach(function (seg) {
        if (seg.box_id) return;
        var score = intervalIou(seg.start, seg.end, relStart, relEnd);
        if (score > bestIou) {
          bestIou = score;
          best = seg;
        }
      });
      if (best && bestIou > 0.5) {
        best.linked_segment_id = best.id;
        best.id = box.box_id;
        best.box_id = box.box_id;
        best.gold = true;
        best.start = relStart;
        best.end = relEnd;
        best.origin_start = relStart;
        best.origin_end = relEnd;
        best.text = box.text || best.text;
        best.speaker = box.speaker || "";
        best.dataset_text = box.text || "";
        best.dataset_speaker = box.speaker || "";
        best.state = "in_dataset";
        best.was_in_dataset = true;
        best.action = "";
      } else {
        segments.push({
          id: box.box_id,
          box_id: box.box_id,
          source: "gold",
          start: relStart,
          end: relEnd,
          draft_text: box.draft_text || "",
          text: box.text || "",
          state: "in_dataset",
          action: "",
          dataset_text: box.text || "",
          origin_start: relStart,
          origin_end: relEnd,
          was_in_dataset: true,
          speaker: box.speaker || "",
          dataset_speaker: box.speaker || "",
          gold: true
        });
      }
    });
    return segments;
  }

  function defaultSegments(clip) {
    var segments = (clip.segments || []).map(function (seg) {
      var inDataset = seg.in_dataset === true;
      var datasetText = seg.dataset_text == null ? (seg.draft_text || "") : String(seg.dataset_text);
      return {
        id: seg.id,
        source: seg.source || "asr",
        start: Number(seg.start) || 0,
        end: Number(seg.end) || 0,
        draft_text: seg.draft_text == null ? "" : String(seg.draft_text),
        text: inDataset ? datasetText : (seg.draft_text == null ? "" : String(seg.draft_text)),
        state: inDataset ? "in_dataset" : "ignore",
        action: "",
        dataset_text: inDataset ? datasetText : "",
        origin_start: Number(seg.start) || 0,
        origin_end: Number(seg.end) || 0,
        was_in_dataset: inDataset,
        speaker: inDataset ? String(seg.dataset_speaker || seg.speaker || "") : String(seg.speaker || ""),
        dataset_speaker: inDataset ? String(seg.dataset_speaker || seg.speaker || "") : "",
        box_id: seg.box_id || "",
        gold: false
      };
    });
    return overlayGoldBoxes(clip, segments);
  }

  function normalizeSegment(seg) {
    var stateName = seg.state;
    if (!stateName) {
      if (seg.status === "confirmed") stateName = "ready";
      else if (seg.in_dataset) stateName = "in_dataset";
      else stateName = "ignore";
    }
    return {
      id: seg.id,
      source: seg.source || "asr",
      start: Number(seg.start) || 0,
      end: Number(seg.end) || 0,
      draft_text: seg.draft_text == null ? "" : String(seg.draft_text),
      text: seg.text == null ? "" : String(seg.text),
      state: stateName,
      action: seg.action || "",
      dataset_text: seg.dataset_text == null ? "" : String(seg.dataset_text),
      origin_start: seg.origin_start == null ? Number(seg.start) || 0 : Number(seg.origin_start),
      origin_end: seg.origin_end == null ? Number(seg.end) || 0 : Number(seg.origin_end),
      was_in_dataset: !!seg.was_in_dataset || stateName === "in_dataset" || seg.action === "remove",
      speaker: seg.speaker == null ? "" : String(seg.speaker),
      dataset_speaker: seg.dataset_speaker == null ? "" : String(seg.dataset_speaker),
      box_id: seg.box_id || "",
      linked_segment_id: seg.linked_segment_id || "",
      gold: !!seg.gold
    };
  }

  function migrateV1(clip, saved) {
    var status = saved.status || clip.status || "draft";
    if (status === "confirmed") status = "done";
    return {
      status: status,
      speaker: saved.speaker == null ? "" : String(saved.speaker),
      notes: saved.notes == null ? "" : String(saved.notes),
      legacy_text: saved.text == null ? (clip.text || "") : String(saved.text),
      segments: defaultSegments(clip),
      migrated_from: "v1"
    };
  }

  function baseLabel(clip) {
    return {
      status: clip.status === "confirmed" ? "done" : (clip.status || "draft"),
      speaker: clip.speaker == null ? "" : String(clip.speaker),
      notes: clip.notes == null ? "" : String(clip.notes),
      legacy_text: clip.text == null ? "" : String(clip.text),
      segments: defaultSegments(clip)
    };
  }

  function currentLabel(clip) {
    var saved = state.labels[storageKey(clip.video_code, clip.id)];
    var base = baseLabel(clip);
    if (!saved) return base;
    return {
      status: saved.status || base.status,
      speaker: saved.speaker == null ? base.speaker : String(saved.speaker),
      notes: saved.notes == null ? base.notes : String(saved.notes),
      legacy_text: saved.legacy_text == null ? base.legacy_text : String(saved.legacy_text),
      segments: Array.isArray(saved.segments) ? mergeSavedSegments(base.segments, saved.segments) : base.segments
    };
  }

  function mergeSavedSegments(baseSegments, savedSegments) {
    var saved = (savedSegments || []).map(normalizeSegment);
    var used = {};
    var merged = (baseSegments || []).map(function (base) {
      var match = null;
      saved.forEach(function (item) {
        if (match) return;
        if (item.id === base.id || item.box_id === base.box_id || item.id === base.linked_segment_id) match = item;
      });
      if (!match) return base;
      used[match.id] = true;
      return {
        id: base.id,
        box_id: base.box_id || match.box_id || "",
        linked_segment_id: base.linked_segment_id || match.linked_segment_id || "",
        source: match.source || base.source,
        start: match.start,
        end: match.end,
        draft_text: match.draft_text || base.draft_text,
        text: match.text,
        state: match.state,
        action: match.action || "",
        dataset_text: base.dataset_text,
        dataset_speaker: base.dataset_speaker,
        origin_start: base.origin_start,
        origin_end: base.origin_end,
        was_in_dataset: base.was_in_dataset || match.was_in_dataset,
        speaker: match.speaker,
        gold: base.gold || match.gold
      };
    });
    saved.forEach(function (item) {
      if (!used[item.id] && (item.source === "manual" || item.gold)) merged.push(item);
    });
    return merged;
  }

  function segmentSignature(segments) {
    return JSON.stringify((segments || []).map(function (seg) {
      return [seg.id, seg.box_id || "", seg.source, seg.start, seg.end, seg.text, seg.state, seg.action || "", seg.speaker || ""];
    }));
  }

  function isEdited(clip, label) {
    var current = label || currentLabel(clip);
    var base = baseLabel(clip);
    return (
      current.status !== base.status ||
      current.speaker !== base.speaker ||
      current.notes !== base.notes ||
      current.legacy_text !== base.legacy_text ||
      segmentSignature(current.segments) !== segmentSignature(base.segments)
    );
  }

  function persistClip(clip, label) {
    var key = storageKey(clip.video_code, clip.id);
    if (isEdited(clip, label)) {
      var payload = {
        status: label.status,
        speaker: label.speaker,
        notes: label.notes,
        legacy_text: label.legacy_text,
        segments: label.segments,
        saved_at: new Date().toISOString()
      };
      state.labels[key] = payload;
      writeJson(key, payload);
    } else {
      delete state.labels[key];
      localStorage.removeItem(key);
    }
  }

  function loadStoredLabels() {
    state.labels = {};
    (state.dataset.clips || []).forEach(function (clip) {
      var key = storageKey(clip.video_code, clip.id);
      var saved = readJson(key);
      if (saved) {
        state.labels[key] = saved;
        return;
      }
      var v4 = readJson(storageKeyV4(clip.video_code, clip.id)) || readJson(storageKeyV4(clip.video_code, clip.clip_id || clip.id));
      if (v4) {
        var migratedV4 = {
          status: v4.status,
          speaker: v4.speaker,
          notes: v4.notes,
          legacy_text: v4.legacy_text,
          segments: (v4.segments || []).map(normalizeSegment),
          migrated_from: "v4"
        };
        state.labels[key] = migratedV4;
        writeJson(key, migratedV4);
        return;
      }
      var v3 = readJson(storageKeyV3(clip.video_code, clip.id)) || readJson(storageKeyV3(clip.video_code, clip.clip_id || clip.id));
      if (v3) {
        var migratedV3 = {
          status: v3.status,
          speaker: v3.speaker,
          notes: v3.notes,
          legacy_text: v3.legacy_text,
          segments: (v3.segments || []).map(normalizeSegment),
          migrated_from: "v3"
        };
        state.labels[key] = migratedV3;
        writeJson(key, migratedV3);
        return;
      }
      var v2 = readJson(storageKeyV2(clip.video_code, clip.id)) || readJson(storageKeyV2(clip.video_code, clip.clip_id || clip.id));
      if (v2) {
        var migratedV2 = {
          status: v2.status,
          speaker: v2.speaker,
          notes: v2.notes,
          legacy_text: v2.legacy_text,
          segments: (v2.segments || []).map(normalizeSegment),
          migrated_from: "v2"
        };
        state.labels[key] = migratedV2;
        writeJson(key, migratedV2);
        return;
      }
      var legacy = readJson(storageKeyV1(clip.video_code, clip.id)) || readJson(storageKeyV1(clip.video_code, clip.clip_id || clip.id));
      if (legacy) {
        var migrated = migrateV1(clip, legacy);
        migrated.segments = (migrated.segments || []).map(normalizeSegment);
        state.labels[key] = migrated;
        writeJson(key, migrated);
      }
    });
  }

  function previewText(clip, label) {
    var parts = (label.segments || []).filter(function (seg) {
      return (seg.state === "in_dataset" || seg.state === "ready") && seg.action !== "remove" && (seg.text || "").trim();
    }).map(function (seg) { return seg.text.trim(); });
    if (parts.length) return parts.join(" ");
    return (label.legacy_text || clip.draft_text || "").trim() || "（無文字）";
  }

  function videos() {
    if (state.dataset.videos && state.dataset.videos.length) return state.dataset.videos;
    var codes = [];
    (state.dataset.clips || []).forEach(function (clip) {
      if (codes.indexOf(clip.video_code) === -1) codes.push(clip.video_code);
    });
    return codes.map(function (code) {
      return { video_code: code };
    });
  }

  function clipsForVideo() {
    return (state.dataset.clips || []).filter(function (clip) {
      if (clip.video_code !== state.videoCode) return false;
      if (state.asrRun && clip.asr_run && clip.asr_run !== state.asrRun) return false;
      return true;
    });
  }

  function asrRuns() {
    return (state.dataset && state.dataset.asr_runs) || [];
  }

  function filteredClips() {
    return clipsForVideo().filter(function (clip) {
      var label = currentLabel(clip);
      if (state.filter === "all") return true;
      return (label.segments || []).some(function (seg) {
        if (state.filter === "ready") return seg.state === "ready" && seg.action !== "remove";
        if (state.filter === "in_dataset") return seg.state === "in_dataset" || seg.action === "remove";
        return false;
      });
    });
  }

  function currentClip() {
    return originalClip(state.clipId) || filteredClips()[0] || clipsForVideo()[0] || null;
  }

  function segmentCounts(label) {
    var result = { in_dataset: 0, ready: 0, remove: 0 };
    (label.segments || []).forEach(function (seg) {
      if (seg.action === "remove") result.remove += 1;
      else if (seg.state === "ready") result.ready += 1;
      else if (seg.state === "in_dataset") result.in_dataset += 1;
    });
    return result;
  }

  function counts() {
    var result = { ready: 0, in_dataset: 0, total: 0 };
    clipsForVideo().forEach(function (clip) {
      var c = segmentCounts(currentLabel(clip));
      result.total += 1;
      result.ready += c.ready;
      result.in_dataset += c.in_dataset;
    });
    return result;
  }

  function clipIssues(clip, label) {
    var current = label || currentLabel(clip);
    var issues = [];
    (current.segments || []).forEach(function (seg) {
      if (seg.state === "ready" && !(seg.text || "").trim()) {
        issues.push(seg.id + " 待加入資料集，但文字是空的。");
      }
    });
    return issues;
  }

  function pad(n) {
    return String(n).padStart(2, "0");
  }

  function isoWithOffset(date) {
    var tzo = -date.getTimezoneOffset();
    var sign = tzo >= 0 ? "+" : "-";
    var abs = Math.abs(tzo);
    return (
      date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) +
      "T" + pad(date.getHours()) + ":" + pad(date.getMinutes()) + ":" + pad(date.getSeconds()) +
      sign + pad(Math.floor(abs / 60)) + ":" + pad(abs % 60)
    );
  }

  function stampForFilename(date) {
    return (
      date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate()) +
      "-" + pad(date.getHours()) + pad(date.getMinutes())
    );
  }

  function isAppleTouchDevice() {
    var ua = navigator.userAgent || "";
    if (/iP(hone|ad|od)/.test(ua)) return true;
    return navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  }

  function isTypingTarget(target) {
    if (!target) return false;
    var tag = (target.tagName || "").toLowerCase();
    return tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable;
  }

  function showError(message) {
    els.error.hidden = false;
    els.error.textContent = message;
  }

  function renderFilters() {
    els.filters.innerHTML = "";
    FILTERS.forEach(function (item) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "filter-chip" + (state.filter === item.id ? " is-active" : "");
      btn.textContent = item.label;
      btn.addEventListener("click", function () {
        state.filter = item.id;
        var list = filteredClips();
        if (!list.some(function (clip) { return clip.id === state.clipId; })) {
          state.clipId = list[0] ? list[0].id : (clipsForVideo()[0] && clipsForVideo()[0].id) || "";
        }
        savePrefs();
        render();
      });
      els.filters.appendChild(btn);
    });
  }

  function renderProgress() {
    var c = counts();
    els.progressSummary.textContent =
      "待加入 " + c.ready + " · 已在資料集 " + c.in_dataset + " / " + c.total + " 則";
    els.progressGrid.innerHTML = "";
    [
      { id: "ready", label: "待加入音框" },
      { id: "in_dataset", label: "已在資料集" }
    ].forEach(function (item) {
      var card = document.createElement("div");
      card.className = "progress-card";
      card.innerHTML = "<strong>" + c[item.id] + "</strong><span>" + item.label + "</span>";
      els.progressGrid.appendChild(card);
    });
  }

  function isClipPlaying(clipId) {
    if (clipId === state.clipId && els.audio && !els.audio.paused) return true;
    return state.listPlayingId === clipId && els.listAudio && !els.listAudio.paused;
  }

  function stopListAudio() {
    if (els.listAudio) els.listAudio.pause();
    state.listPlayingId = "";
  }

  function toggleListPlay(clip) {
    pauseVideo();
    if (clip.id === state.clipId) {
      stopListAudio();
      togglePlay();
      renderClipList();
      return;
    }
    if (state.listPlayingId === clip.id && !els.listAudio.paused) {
      els.listAudio.pause();
      state.listPlayingId = "";
      renderClipList();
      return;
    }
    els.audio.pause();
    state.listPlayingId = clip.id;
    els.listAudio.src = "./" + clip.audio + "?v=" + CACHE_V;
    els.listAudio.playbackRate = state.rate;
    var playPromise = els.listAudio.play();
    if (playPromise && playPromise.catch) {
      playPromise.catch(function () {
        state.listPlayingId = "";
      });
    }
    renderClipList();
  }

  function syncWaveSegments(label) {
    if (!window.AsrWaveform) return;
    window.AsrWaveform.setSegments(label.segments || []);
    if (state.activeSegmentId) window.AsrWaveform.setActive(state.activeSegmentId, true);
  }

  function cueBoxOnVideo(startRel) {
    var clip = currentClip();
    if (!clip || !state.ytExpanded || !window.AsrYtPlayer || !window.AsrYtPlayer.isReady()) return;
    var abs = Math.max(0, (clip.start_sec || 0) + (startRel || 0) - state.preroll);
    if (window.AsrYtPlayer.isPlaying()) window.AsrYtPlayer.playFrom(abs);
    else window.AsrYtPlayer.cueTo(abs);
  }

  function renderLegacy(clip, label) {
    var text = (label.legacy_text || "").trim();
    els.legacyBlock.hidden = !text;
    els.legacyText.textContent = text || "—";
  }

  function markReadyIfDatasetChanged(seg) {
    if (seg.state !== "in_dataset" && seg.action !== "remove") return;
    var textChanged = (seg.text || "") !== (seg.dataset_text || "");
    var rangeChanged = seg.start !== seg.origin_start || seg.end !== seg.origin_end;
    var speakerChanged = (seg.speaker || "") !== (seg.dataset_speaker || "");
    if (textChanged || rangeChanged || speakerChanged) {
      seg.state = "ready";
      seg.action = "";
    }
  }

  function speakerRoster() {
    return (state.speakers && state.speakers.speakers) || [];
  }

  function speakerAliases() {
    return (state.speakers && state.speakers.aliases) || {};
  }

  function speakerSpecials() {
    return (state.speakers && state.speakers.special) || ["未知", "多人"];
  }

  function videoPlayers() {
    var map = (state.speakers && state.speakers.video_players) || {};
    return map[state.videoCode] || [];
  }

  function resolveSpeaker(name) {
    var raw = String(name || "").trim();
    if (!raw) return "";
    var aliases = speakerAliases();
    if (aliases[raw]) return aliases[raw];
    var lower = raw.toLowerCase();
    var aliasKeys = Object.keys(aliases);
    for (var i = 0; i < aliasKeys.length; i += 1) {
      if (aliasKeys[i].toLowerCase() === lower) return aliases[aliasKeys[i]];
    }
    var roster = speakerRoster().concat(speakerSpecials()).concat(state.newSpeakers || []);
    for (var j = 0; j < roster.length; j += 1) {
      if (String(roster[j]).toLowerCase() === lower) return roster[j];
    }
    return raw;
  }

  function isKnownSpeaker(name) {
    var resolved = resolveSpeaker(name);
    if (!resolved) return true;
    return speakerRoster().indexOf(resolved) !== -1 || speakerSpecials().indexOf(resolved) !== -1;
  }

  function rememberSpeaker(name) {
    var resolved = resolveSpeaker(name);
    if (!resolved) return;
    state.lastSpeaker = resolved;
    localStorage.setItem(LAST_SPEAKER_KEY, resolved);
    if (!isKnownSpeaker(resolved) && state.newSpeakers.indexOf(resolved) === -1) {
      state.newSpeakers.push(resolved);
      writeJson(NEW_SPEAKERS_KEY, state.newSpeakers);
    }
  }

  function loadSpeakerPrefs() {
    state.newSpeakers = readJson(NEW_SPEAKERS_KEY) || [];
    if (!Array.isArray(state.newSpeakers)) state.newSpeakers = [];
    state.lastSpeaker = localStorage.getItem(LAST_SPEAKER_KEY) || "";
  }

  function applySpeaker(clip, segmentId, name) {
    var current = currentLabel(clip);
    var target = current.segments.find(function (item) { return item.id === segmentId; });
    if (!target) return;
    target.speaker = resolveSpeaker(name);
    rememberSpeaker(target.speaker);
    markReadyIfDatasetChanged(target);
    persistClip(clip, current);
    closeSpeakerPicker();
    render();
  }

  function closeSpeakerPicker() {
    state.speakerPickerSegmentId = "";
    if (els.speakerPicker) els.speakerPicker.hidden = true;
  }

  function openSpeakerPicker(clip, segmentId) {
    state.speakerPickerSegmentId = segmentId;
    renderSpeakerPicker(clip, segmentId);
    if (els.speakerPicker) els.speakerPicker.hidden = false;
  }

  function renderSpeakerPicker(clip, segmentId) {
    if (!els.speakerPickerBody) return;
    var label = currentLabel(clip);
    var seg = label.segments.find(function (item) { return item.id === segmentId; });
    var current = seg ? (seg.speaker || "") : "";
    els.speakerPickerBody.innerHTML = "";
    var title = document.createElement("p");
    title.className = "save-line";
    title.textContent = "選擇說話者" + (current ? "（目前：" + current + "）" : "");
    els.speakerPickerBody.appendChild(title);

    function addChipRow(names, className) {
      var row = document.createElement("div");
      row.className = "speaker-chips";
      names.forEach(function (name) {
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "speaker-chip" + (className ? " " + className : "") + (current === name ? " is-active" : "");
        btn.textContent = name;
        btn.addEventListener("click", function () { applySpeaker(clip, segmentId, name); });
        row.appendChild(btn);
      });
      els.speakerPickerBody.appendChild(row);
    }

    var quick = videoPlayers().slice();
    if (state.lastSpeaker && quick.indexOf(state.lastSpeaker) === -1) quick.unshift(state.lastSpeaker);
    addChipRow(quick, "is-player");
    addChipRow(speakerSpecials(), "is-special");

    var search = document.createElement("input");
    search.type = "search";
    search.className = "speaker-search";
    search.placeholder = "搜尋全部名單或別名";
    search.setAttribute("aria-label", "搜尋說話者");
    els.speakerPickerBody.appendChild(search);

    var list = document.createElement("div");
    list.className = "speaker-roster";
    els.speakerPickerBody.appendChild(list);

    function drawRoster(query) {
      list.innerHTML = "";
      var q = String(query || "").trim().toLowerCase();
      var names = speakerRoster().concat(state.newSpeakers || []);
      names.forEach(function (name) {
        var aliasHit = Object.keys(speakerAliases()).some(function (alias) {
          return speakerAliases()[alias] === name && alias.toLowerCase().indexOf(q) !== -1;
        });
        if (q && name.toLowerCase().indexOf(q) === -1 && !aliasHit) return;
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "speaker-option" + (current === name ? " is-active" : "");
        btn.textContent = name + (state.newSpeakers.indexOf(name) !== -1 ? "（新）" : "");
        btn.addEventListener("click", function () { applySpeaker(clip, segmentId, name); });
        list.appendChild(btn);
      });
    }
    drawRoster("");
    search.addEventListener("input", function () { drawRoster(search.value); });

    var addRow = document.createElement("div");
    addRow.className = "speaker-add";
    var addInput = document.createElement("input");
    addInput.type = "text";
    addInput.placeholder = "新增名單沒有的名字";
    var addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "btn btn-primary";
    addBtn.textContent = "加入";
    addBtn.addEventListener("click", function () {
      if (!addInput.value.trim()) return;
      applySpeaker(clip, segmentId, addInput.value);
    });
    addRow.appendChild(addInput);
    addRow.appendChild(addBtn);
    els.speakerPickerBody.appendChild(addRow);
  }

  function renderSegmentEditors(clip, label) {
    els.segmentEditors.innerHTML = "";
    if (!(label.segments || []).length) {
      var empty = document.createElement("p");
      empty.className = "save-line";
      empty.textContent = "這則目前沒有音框。可在波形上拖曳後按「新增音框」。";
      els.segmentEditors.appendChild(empty);
      return;
    }
    label.segments.forEach(function (seg, index) {
      var card = document.createElement("article");
      card.className = "segment-card" + editorCardClass(seg.id);
      card.dataset.segmentId = seg.id;
      card.innerHTML =
        '<div class="field-head"><span>音框 ' + (index + 1) + " · " + (seg.source === "manual" ? "手動" : "ASR") +
        " · " + window.AsrWaveform.formatSec(seg.start) + "–" + window.AsrWaveform.formatSec(seg.end) +
        '</span><button type="button" class="btn btn-ghost btn-small seg-draft">帶入原稿</button></div>' +
        '<p class="draft-text">' + ((seg.draft_text || "（原稿空白）").replace(/</g, "&lt;")) + "</p>" +
        '<textarea rows="2" placeholder="此音框的標註文字"></textarea>' +
        '<div class="speaker-inline"></div>' +
        '<div class="segment-status"></div>';
      var area = card.querySelector("textarea");
      area.value = seg.text || "";
      area.addEventListener("focus", function () {
        if (editorLocked(seg.id)) {
          area.blur();
          focusSegment(seg.id, false);
          return;
        }
        focusSegment(seg.id, false);
      });
      area.addEventListener("input", function () {
        var current = currentLabel(clip);
        var target = current.segments.find(function (item) { return item.id === seg.id; });
        if (!target) return;
        target.text = area.value;
        markReadyIfDatasetChanged(target);
        persistClip(clip, current);
        if (window.AsrWaveform) window.AsrWaveform.setSegments(current.segments);
        els.saveLine.textContent = "已自動儲存 " + new Date().toLocaleTimeString("zh-TW", { hour12: false });
      });
      card.querySelector(".seg-draft").addEventListener("click", function () {
        area.value = seg.draft_text || "";
        area.dispatchEvent(new Event("input"));
      });
      var speakerRow = card.querySelector(".speaker-inline");
      var speakerBtn = document.createElement("button");
      speakerBtn.type = "button";
      speakerBtn.className = "btn btn-ghost speaker-open";
      speakerBtn.textContent = seg.speaker ? ("說話者：" + seg.speaker) : "選擇說話者";
      speakerBtn.addEventListener("click", function (event) {
        event.stopPropagation();
        openSpeakerPicker(clip, seg.id);
      });
      speakerRow.appendChild(speakerBtn);
      videoPlayers().forEach(function (name) {
        var chip = document.createElement("button");
        chip.type = "button";
        chip.className = "speaker-chip is-player" + (seg.speaker === name ? " is-active" : "");
        chip.textContent = name;
        chip.addEventListener("click", function (event) {
          event.stopPropagation();
          applySpeaker(clip, seg.id, name);
        });
        speakerRow.appendChild(chip);
      });
      if (state.lastSpeaker) {
        var reuse = document.createElement("button");
        reuse.type = "button";
        reuse.className = "btn btn-ghost btn-small";
        reuse.textContent = "沿用 " + state.lastSpeaker;
        reuse.addEventListener("click", function (event) {
          event.stopPropagation();
          applySpeaker(clip, seg.id, state.lastSpeaker);
        });
        speakerRow.appendChild(reuse);
      }
      var statusRow = card.querySelector(".segment-status");
      var stateText = document.createElement("p");
      stateText.className = "save-line";
      stateText.textContent = seg.action === "remove" ? "待移出資料集" : (seg.state === "ready" ? "待加入資料集" : (seg.state === "in_dataset" ? "已在資料集" : "忽略"));
      statusRow.appendChild(stateText);
      function addAction(labelText, handler) {
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-ghost btn-small";
        btn.textContent = labelText;
        btn.addEventListener("click", function (event) {
          event.stopPropagation();
          handler();
        });
        statusRow.appendChild(btn);
      }
      if (seg.state !== "ready" || seg.action === "remove") {
        addAction("確認加入資料集", function () {
          var current = currentLabel(clip);
          var target = current.segments.find(function (entry) { return entry.id === seg.id; });
          if (!target) return;
          if (!(target.text || "").trim()) {
            els.validation.hidden = false;
            els.validation.textContent = "確認加入資料集前，音框文字不可空白。";
            return;
          }
          target.state = "ready";
          target.action = "";
          persistClip(clip, current);
          render();
        });
      }
      if (seg.state === "ready") {
        addAction("改回忽略", function () {
          var current = currentLabel(clip);
          var target = current.segments.find(function (entry) { return entry.id === seg.id; });
          if (!target) return;
          if (target.was_in_dataset) {
            target.state = "in_dataset";
            target.action = "";
            target.text = target.dataset_text || target.text;
            target.start = target.origin_start;
            target.end = target.origin_end;
            target.speaker = target.dataset_speaker || "";
          } else {
            target.state = "ignore";
            target.action = "";
          }
          persistClip(clip, current);
          render();
        });
      }
      if (seg.state === "in_dataset" || seg.action === "remove") {
        addAction(seg.action === "remove" ? "取消移出" : "移出資料集", function () {
          var current = currentLabel(clip);
          var target = current.segments.find(function (entry) { return entry.id === seg.id; });
          if (!target) return;
          if (target.action === "remove") {
            target.action = "";
            target.state = "in_dataset";
          } else {
            target.action = "remove";
            target.state = "in_dataset";
          }
          persistClip(clip, current);
          render();
        });
      }
      card.addEventListener("click", function (event) {
        if (editorLocked(seg.id)) {
          event.preventDefault();
          focusSegment(seg.id, false);
          return;
        }
        focusSegment(seg.id, false);
      });
      els.segmentEditors.appendChild(card);
    });
    syncEditorLock();
  }

  function editorLocked(segmentId) {
    return !!state.activeSegmentId && state.activeSegmentId !== segmentId;
  }

  function editorCardClass(segmentId) {
    if (!state.activeSegmentId) return "";
    return segmentId === state.activeSegmentId ? " is-active" : " is-locked";
  }

  function syncEditorLock() {
    Array.prototype.forEach.call(els.segmentEditors.querySelectorAll(".segment-card"), function (card) {
      var locked = editorLocked(card.dataset.segmentId);
      card.classList.toggle("is-active", !!state.activeSegmentId && card.dataset.segmentId === state.activeSegmentId);
      card.classList.toggle("is-locked", locked);
      Array.prototype.forEach.call(card.querySelectorAll("textarea, button, input"), function (control) {
        control.disabled = locked;
      });
    });
  }

  function focusSegment(segmentId, cueVideo) {
    state.activeSegmentId = segmentId || "";
    if (window.AsrWaveform) window.AsrWaveform.setActive(state.activeSegmentId, true);
    syncEditorLock();
    if (state.activeSegmentId) {
      var activeCard = els.segmentEditors.querySelector('.segment-card[data-segment-id="' + state.activeSegmentId + '"]');
      if (activeCard && activeCard.scrollIntoView) activeCard.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
    var clip = currentClip();
    if (!clip) return;
    var seg = currentLabel(clip).segments.find(function (item) { return item.id === state.activeSegmentId; });
    if (seg) {
      seekAudio(seg.start);
      syncLoopMode();
      updateWaveUi();
      if (cueVideo !== false) cueBoxOnVideo(seg.start);
    }
  }

  function renderClipList() {
    var list = filteredClips();
    var all = clipsForVideo();
    var index = list.findIndex(function (clip) { return clip.id === state.clipId; });
    els.phoneStep.textContent = list.length
      ? "第 " + (index + 1) + " / " + list.length + " 則（本片共 " + all.length + " 則）"
      : "目前篩選沒有片段";

    els.clipJump.innerHTML = "";
    list.forEach(function (clip, i) {
      var option = document.createElement("option");
      option.value = clip.id;
      option.textContent = (i + 1) + ". " + clip.start_mmss;
      els.clipJump.appendChild(option);
    });
    if (state.clipId) els.clipJump.value = state.clipId;

    els.clipList.innerHTML = "";
    list.forEach(function (clip) {
      var label = currentLabel(clip);
      var row = document.createElement("div");
      row.className = "clip-item" + (clip.id === state.clipId ? " is-active" : "");
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", clip.id === state.clipId ? "true" : "false");
      var preview = previewText(clip, label).replace(/</g, "&lt;");
      var playing = isClipPlaying(clip.id);
      var countsForClip = segmentCounts(label);
      var countHtml = '<span class="clip-counts">';
      if (countsForClip.in_dataset) countHtml += '<span class="clip-count in_dataset" title="已在資料集">▣' + countsForClip.in_dataset + "</span>";
      if (countsForClip.ready) countHtml += '<span class="clip-count ready" title="待加入">+' + countsForClip.ready + "</span>";
      countHtml += "</span>";
      var speakers = [];
      (label.segments || []).forEach(function (seg) {
        if (seg.action !== "remove" && seg.speaker && speakers.indexOf(seg.speaker) === -1) {
          speakers.push(seg.speaker);
        }
      });
      var speakerHtml = speakers.length
        ? '<span class="wave-speaker-tag clip-speaker-tag">' + speakers.join("／").replace(/</g, "&lt;") + "</span>"
        : "";
      row.innerHTML =
        '<span class="clip-time">' + clip.start_mmss + "</span>" +
        '<span class="clip-preview"><span class="clip-preview-text">' + preview + "</span>" + speakerHtml + "</span>" +
        countHtml +
        '<button type="button" class="clip-play" aria-label="' + (playing ? "暫停" : "播放") + '">' +
        (playing ? "暫停" : "播放") + "</button>";
      row.addEventListener("click", function (event) {
        if (event.target.closest(".clip-play")) return;
        selectClip(clip.id, true);
      });
      row.querySelector(".clip-play").addEventListener("click", function (event) {
        event.stopPropagation();
        toggleListPlay(clip);
      });
      els.clipList.appendChild(row);
    });
  }

  function renderEditor() {
    var clip = currentClip();
    if (!clip) {
      els.clipIdLine.textContent = "沒有可標註的片段";
      return;
    }
    var label = currentLabel(clip);
    var duration = Math.max(0, (clip.end_sec || 0) - (clip.start_sec || 0));
    els.clipIdLine.textContent = clip.id;
    els.editedBadge.hidden = !isEdited(clip, label);
    els.clipMeta.innerHTML =
      '<span class="meta-chip">開始 ' + clip.start_mmss + "</span>" +
      '<span class="meta-chip">長度 ' + duration.toFixed(1) + " 秒</span>" +
      '<span class="meta-chip">音框 ' + (label.segments || []).length + "</span>";
    if (els.speaker.value !== label.speaker) els.speaker.value = label.speaker;
    if (els.notes.value !== label.notes) els.notes.value = label.notes;
    renderLegacy(clip, label);
    renderSegmentEditors(clip, label);
    syncWaveSegments(label);
    var issues = clipIssues(clip, label);
    els.validation.hidden = issues.length === 0;
    els.validation.textContent = issues.join(" ");
    els.loopBtn.setAttribute("aria-pressed", state.loop ? "true" : "false");
    els.loopBtn.textContent = state.loop ? "循環：開" : "循環：關";
    Array.prototype.forEach.call(document.querySelectorAll(".speed-btn"), function (btn) {
      btn.classList.toggle("is-active", Number(btn.dataset.rate) === state.rate);
    });
    var list = filteredClips();
    var index = list.findIndex(function (item) { return item.id === clip.id; });
    els.prevBtn.disabled = index <= 0;
    els.nextBtn.disabled = index < 0 || index >= list.length - 1;
    loadAudio(clip);
  }

  function loadAudio(clip) {
    var src = "./" + clip.audio + "?v=" + CACHE_V;
    if (els.audio.getAttribute("data-clip-id") === clip.id) {
      els.audio.loop = state.loop;
      els.audio.playbackRate = state.rate;
      return;
    }
    stopListAudio();
    els.audio.pause();
    els.audio.setAttribute("data-clip-id", clip.id);
    els.audio.src = src;
    els.audio.loop = state.loop && !(window.AsrWaveform && window.AsrWaveform.getSelection());
    els.audio.playbackRate = state.rate;
    els.playBtn.textContent = "播放";
    els.audioStatus.textContent = "已載入 " + clip.start_mmss + " 的音檔";
    loadWaveform(src);
  }

  function currentSelection() {
    return window.AsrWaveform ? window.AsrWaveform.getSelection() : null;
  }

  function seekAudio(sec) {
    var target = Math.max(0, sec || 0);
    try {
      els.audio.currentTime = target;
    } catch (err) {
      /* Some browsers reject seeks before the media is fully seekable. */
    }
  }

  function syncLoopMode() {
    els.audio.loop = state.loop && !currentSelection();
  }

  function updateWaveUi() {
    if (!els.waveTime) return;
    var duration = els.audio.duration && isFinite(els.audio.duration) ? els.audio.duration : (window.AsrWaveform ? window.AsrWaveform.getDuration() : 0);
    var now = els.audio.currentTime || 0;
    els.waveTime.textContent = (window.AsrWaveform ? window.AsrWaveform.formatSec(now) : now.toFixed(1) + "s") +
      " / " + (window.AsrWaveform ? window.AsrWaveform.formatSec(duration) : duration.toFixed(1) + "s");
    var sel = currentSelection();
    var pending = window.AsrWaveform && window.AsrWaveform.getPending();
    if (sel) {
      els.waveSelection.textContent = "音框 " + window.AsrWaveform.formatSec(sel.start) + "–" + window.AsrWaveform.formatSec(sel.end);
      els.clearSelectionBtn.hidden = false;
    } else {
      els.waveSelection.textContent = "未選取音框";
      els.clearSelectionBtn.hidden = true;
    }
    els.addSegmentBtn.hidden = !pending;
    els.deleteSegmentBtn.hidden = !(window.AsrWaveform && window.AsrWaveform.getActiveId());
  }

  function loadWaveform(src) {
    if (!window.AsrWaveform) return;
    window.AsrWaveform.load(src).then(function () {
      var clip = currentClip();
      if (clip) syncWaveSegments(currentLabel(clip));
      updateWaveUi();
    }).catch(function () {
      els.waveSelection.textContent = "波形載入失敗";
    });
  }

  function enforceRegion() {
    var sel = currentSelection();
    if (!sel || els.audio.paused) return;
    if (els.audio.currentTime >= sel.end - 0.02) {
      if (state.loop) {
        seekAudio(sel.start);
      } else {
        els.audio.pause();
        seekAudio(sel.end);
      }
    }
    updateWaveUi();
  }

  function currentVideoMeta() {
    return videos().find(function (video) {
      return video.video_code === state.videoCode;
    }) || null;
  }

  function formatVideoTime(sec) {
    var total = Math.max(0, Math.floor(sec || 0));
    var mm = String(Math.floor(total / 60)).padStart(2, "0");
    var ss = String(total % 60).padStart(2, "0");
    return mm + ":" + ss;
  }

  function prerollStart(clip) {
    return Math.max(0, (clip && clip.start_sec ? clip.start_sec : 0) - state.preroll);
  }

  function clipAtTime(sec) {
    var list = clipsForVideo();
    for (var i = 0; i < list.length; i += 1) {
      var clip = list[i];
      if (sec >= clip.start_sec && sec < clip.end_sec) return clip;
    }
    return null;
  }

  function pauseVideo() {
    if (window.AsrYtPlayer) window.AsrYtPlayer.pause();
  }

  function cueCurrentClip() {
    var clip = currentClip();
    if (!clip || !window.AsrYtPlayer || !window.AsrYtPlayer.isReady()) return;
    window.AsrYtPlayer.cueTo(prerollStart(clip));
    state.lastCuedClipId = clip.id;
  }

  function readYtPanelExpanded() {
    try {
      return sessionStorage.getItem(YT_PANEL_KEY) === "1";
    } catch (err) {
      return false;
    }
  }

  function saveYtPanelExpanded(expanded) {
    try {
      sessionStorage.setItem(YT_PANEL_KEY, expanded ? "1" : "0");
    } catch (err) {
      /* sessionStorage may be unavailable. */
    }
  }

  function updateYtToggleLabel() {
    var clip = currentClip();
    var start = clip ? clip.start_mmss : "00:00";
    var end = clip ? formatVideoTime(clip.end_sec) : "00:00";
    els.ytToggleTime.textContent = "本則 " + start + "–" + end;
    els.ytToggleAction.textContent = state.ytExpanded ? "收合" : "展開";
    els.ytToggle.setAttribute("aria-expanded", state.ytExpanded ? "true" : "false");
    els.ytCard.classList.toggle("is-collapsed", !state.ytExpanded);
    els.ytPanel.hidden = !state.ytExpanded;
  }

  function setYtPanelExpanded(expanded, persist) {
    state.ytExpanded = !!expanded;
    if (!state.ytExpanded) pauseVideo();
    updateYtToggleLabel();
    if (persist !== false) saveYtPanelExpanded(state.ytExpanded);
    if (state.ytExpanded) {
      ensurePlayer();
      if (window.AsrYtPlayer && window.AsrYtPlayer.fit) {
        window.setTimeout(function () { window.AsrYtPlayer.fit(); }, 50);
      }
    }
  }

  function playVideoFromPreroll() {
    var clip = currentClip();
    if (!clip) return;
    els.audio.pause();
    setYtPanelExpanded(true);
    var sel = currentSelection();
    var start = sel ? Math.max(0, (clip.start_sec || 0) + sel.start - state.preroll) : prerollStart(clip);
    function startPlay() {
      if (!window.AsrYtPlayer || !window.AsrYtPlayer.isReady()) return false;
      window.AsrYtPlayer.playFrom(start);
      state.lastCuedClipId = clip.id;
      return true;
    }
    if (startPlay()) return;
    var tries = 0;
    var timer = window.setInterval(function () {
      tries += 1;
      if (startPlay() || tries > 80) window.clearInterval(timer);
    }, 100);
  }

  function updatePlayheadUi(sec, playing) {
    var clip = currentClip();
    var time = typeof sec === "number" ? sec : (window.AsrYtPlayer ? window.AsrYtPlayer.getTime() : 0);
    els.ytTime.textContent = "影片時間 " + formatVideoTime(time);
    var inRange = !!(clip && time >= clip.start_sec && time < clip.end_sec);
    els.ytCard.classList.toggle("is-in-clip", inRange);
    if (!clip) {
      els.ytRange.textContent = "尚未選取片段";
    } else if (inRange) {
      els.ytRange.textContent = "播放頭在本則片段內（" + formatVideoTime(clip.start_sec) + "–" + formatVideoTime(clip.end_sec) + "）";
    } else {
      els.ytRange.textContent = "尚未進入本則片段（" + formatVideoTime(clip.start_sec) + "–" + formatVideoTime(clip.end_sec) + "）";
    }
    var meta = currentVideoMeta();
    if (meta && meta.youtube_id && els.ytOpenLink) {
      els.ytOpenLink.href = "https://www.youtube.com/watch?v=" + encodeURIComponent(meta.youtube_id) + "&t=" + Math.floor(time) + "s";
    }
    var atClip = clipAtTime(time);
    state.playheadClipId = atClip ? atClip.id : "";
    if (playing && atClip && clip && atClip.id !== clip.id) {
      els.ytFollow.hidden = false;
      els.ytFollowText.textContent = "播放位置在 " + atClip.id + "（" + atClip.start_mmss + "）";
    } else {
      els.ytFollow.hidden = true;
    }
  }

  function ensurePlayer() {
    updateYtToggleLabel();
    if (!state.ytExpanded) return;
    var meta = currentVideoMeta();
    var youtubeId = meta && meta.youtube_id ? String(meta.youtube_id) : "";
    els.prerollInput.value = String(state.preroll);
    if (!youtubeId) {
      els.ytStatus.textContent = "這部影片沒有 YouTube ID，無法顯示畫面。";
      return;
    }
    if (!window.AsrYtPlayer) {
      els.ytStatus.textContent = "播放器程式尚未載入。";
      return;
    }
    if (state.ytMountedId === youtubeId && window.AsrYtPlayer.isReady()) {
      if (state.lastCuedClipId !== state.clipId) cueCurrentClip();
      return;
    }
    if (state.ytMountingId === youtubeId) return;
    state.ytMountingId = youtubeId;
    els.ytStatus.textContent = "正在載入 YouTube 播放器…";
    window.AsrYtPlayer.onTime(updatePlayheadUi);
    window.AsrYtPlayer.onState(function (playerState, errorCode) {
      if (playerState === -2) {
        els.ytStatus.textContent = "YouTube 播放器發生錯誤（" + errorCode + "）。可用下方連結在 YouTube 開啟。";
        return;
      }
      if (playerState === 1) els.audio.pause();
      updatePlayheadUi(window.AsrYtPlayer.getTime(), playerState === 1);
    });
    window.AsrYtPlayer.mount(youtubeId, "yt-player").then(function () {
      state.ytMountedId = youtubeId;
      state.ytMountingId = "";
      els.ytStatus.textContent = "影片已就緒，可按「影片播放」查看前後畫面。";
      cueCurrentClip();
      if (window.AsrYtPlayer.fit) window.AsrYtPlayer.fit();
      updatePlayheadUi(window.AsrYtPlayer.getTime(), false);
    }).catch(function () {
      state.ytMountingId = "";
      els.ytStatus.textContent = "YouTube 播放器載入失敗。";
    });
  }

  function render() {
    var videoList = videos();
    els.videoPicker.hidden = videoList.length <= 1;
    var runs = asrRuns();
    if (els.runPicker && els.runSelect) {
      els.runPicker.hidden = runs.length <= 1;
      if (els.runSelect.options.length !== runs.length) {
        els.runSelect.innerHTML = "";
        runs.forEach(function (run) {
          var option = document.createElement("option");
          option.value = run.id;
          option.textContent = run.id;
          els.runSelect.appendChild(option);
        });
      }
      if (state.asrRun) els.runSelect.value = state.asrRun;
    }
    els.meta.textContent = "影片 " + state.videoCode + " · " + (state.asrRun || "asr-v1") + " · 共 " + clipsForVideo().length + " 則片段";
    renderFilters();
    renderProgress();
    renderClipList();
    renderEditor();
    updateYtToggleLabel();
    if (state.ytExpanded || state.ytMountedId) ensurePlayer();
    savePrefs();
  }

  function selectClip(clipId, stopAudio) {
    if (stopAudio) els.audio.pause();
    state.clipId = clipId;
    state.activeSegmentId = "";
    render();
  }

  function moveClip(delta) {
    var list = filteredClips();
    var index = list.findIndex(function (clip) { return clip.id === state.clipId; });
    var next = list[index + delta];
    if (next) selectClip(next.id, true);
  }

  function updateCurrent(patch) {
    var clip = currentClip();
    if (!clip) return;
    var label = currentLabel(clip);
    Object.keys(patch).forEach(function (key) {
      label[key] = patch[key];
    });
    persistClip(clip, label);
    els.saveLine.textContent = "已自動儲存 " + new Date().toLocaleTimeString("zh-TW", { hour12: false });
    render();
  }

  function collectEditorLabel() {
    var label = currentLabel(currentClip());
    label.speaker = els.speaker.value;
    label.notes = els.notes.value;
    return label;
  }

  function saveAndNext() {
    var clip = currentClip();
    if (!clip) return;
    persistClip(clip, collectEditorLabel());
    moveClip(1);
  }

  function togglePlay() {
    if (!els.audio.src) return;
    if (els.audio.paused) {
      stopListAudio();
      pauseVideo();
      var sel = currentSelection();
      if (sel && (els.audio.currentTime < sel.start || els.audio.currentTime >= sel.end - 0.02)) {
        seekAudio(sel.start);
      }
      els.audio.playbackRate = state.rate;
      syncLoopMode();
      var playPromise = els.audio.play();
      if (playPromise && playPromise.then) {
        playPromise.then(function () {
          var active = currentSelection();
          if (active && (els.audio.currentTime < active.start || els.audio.currentTime >= active.end - 0.02)) {
            seekAudio(active.start);
          }
        }).catch(function () {
          els.audioStatus.textContent = "無法播放，請再按一次播放。";
        });
      }
    } else {
      els.audio.pause();
    }
  }

  function replay() {
    pauseVideo();
    var sel = currentSelection();
    seekAudio(sel ? sel.start : 0);
    syncLoopMode();
    els.audio.playbackRate = state.rate;
    var playPromise = els.audio.play();
    if (playPromise && playPromise.catch) {
      playPromise.catch(function () {
        els.audioStatus.textContent = "無法播放，請再按一次重播。";
      });
    }
  }

  function exportAction(seg) {
    if (seg.action === "remove") return "remove";
    if (seg.state === "ready") return seg.was_in_dataset ? "update" : "add";
    return "keep";
  }

  function clipHasExportChanges(label) {
    return (label.segments || []).some(function (seg) {
      var action = exportAction(seg);
      return action === "add" || action === "update" || action === "remove";
    });
  }

  function buildExportPayload() {
    var now = new Date();
    var boxes = [];
    clipsForVideo().forEach(function (clip) {
      var label = currentLabel(clip);
      (label.segments || []).forEach(function (seg) {
        var action = exportAction(seg);
        if (action !== "add" && action !== "update" && action !== "remove") return;
        var boxId = seg.box_id || (seg.gold ? seg.id : "");
        boxes.push({
          box_id: boxId,
          temp_id: boxId ? "" : seg.id,
          video_code: clip.video_code,
          asr_run: clip.asr_run || state.asrRun || "asr-v1",
          clip_id: clip.clip_id || clip.id,
          source: seg.source === "gold" ? "manual" : (seg.source || "asr"),
          abs_start: (clip.start_sec || 0) + seg.start,
          abs_end: (clip.start_sec || 0) + seg.end,
          text: seg.text || "",
          speaker: seg.speaker || "",
          draft_text: seg.draft_text || "",
          action: action
        });
      });
    });
    var newSpeakers = [];
    boxes.forEach(function (box) {
      if (box.action === "remove") return;
      var name = resolveSpeaker(box.speaker);
      if (name && !isKnownSpeaker(name) && newSpeakers.indexOf(name) === -1) newSpeakers.push(name);
    });
    return {
      schema_version: 5,
      exported_at: isoWithOffset(now),
      video_code: state.videoCode,
      asr_run: state.asrRun || "asr-v1",
      new_speakers: newSpeakers,
      boxes: boxes
    };
  }

  function exportSummary(payload) {
    var countsOut = { add: 0, update: 0, remove: 0 };
    var missingSpeaker = 0;
    (payload.boxes || []).forEach(function (box) {
      if (countsOut[box.action] != null) countsOut[box.action] += 1;
      if ((box.action === "add" || box.action === "update") && !(box.speaker || "").trim()) missingSpeaker += 1;
    });
    return "將匯出 " + (payload.boxes || []).length + " 個音框變更：新增 " +
      countsOut.add + "、更新 " + countsOut.update + "、移出 " + countsOut.remove + "。" +
      (missingSpeaker ? "其中 " + missingSpeaker + " 個待加入音框尚未標說話者。" : "") +
      ((payload.new_speakers || []).length ? "新名字：" + payload.new_speakers.join("、") + "。" : "");
  }

  function exportIssues() {
    var issues = [];
    clipsForVideo().forEach(function (clip) {
      clipIssues(clip).forEach(function (message) {
        issues.push({ id: clip.id, message: message });
      });
    });
    return issues;
  }

  function triggerDownload(blob, filename) {
    var url = URL.createObjectURL(blob);
    var link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }

  function closeModal() {
    els.modal.hidden = true;
    els.modalBody.innerHTML = "";
    els.modalActions.innerHTML = "";
  }

  function addModalButton(label, className, onClick) {
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn " + (className || "");
    btn.textContent = label;
    btn.addEventListener("click", onClick);
    els.modalActions.appendChild(btn);
  }

  function showCopyFallback(jsonText, filename) {
    els.modal.hidden = false;
    els.modalBody.innerHTML =
      "<p>若無法直接下載，請複製以下 JSON，存成 <strong>" + filename + "</strong> 後再交給助理。</p>";
    var area = document.createElement("textarea");
    area.readOnly = true;
    area.value = jsonText;
    els.modalBody.appendChild(area);
    els.modalActions.innerHTML = "";
    addModalButton("複製 JSON", "btn-primary", function () {
      area.select();
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(jsonText);
      } else {
        document.execCommand("copy");
      }
    });
    addModalButton("關閉", "btn-ghost", closeModal);
  }

  async function shareOrDownload(filename, jsonText) {
    var blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
    var file = null;
    try {
      file = new File([blob], filename, { type: "application/json" });
    } catch (err) {
      file = null;
    }

    if (isAppleTouchDevice()) {
      if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: filename });
          return;
        } catch (err) {
          if (err && err.name === "AbortError") return;
        }
      }
      triggerDownload(blob, filename);
      showCopyFallback(jsonText, filename);
      return;
    }

    triggerDownload(blob, filename);
  }

  function clipDurationSec(clip) {
    return Math.max(0, (clip.end_sec || 0) - (clip.start_sec || 0));
  }

  function isManualBoxId(clipId, boxId) {
    return new RegExp("^" + clipId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "_m\\d+$").test(boxId || "");
  }

  function findClipByAnyId(clipId, asrRun) {
    var found = null;
    (state.dataset.clips || []).forEach(function (clip) {
      if (found) return;
      if (clip.id !== clipId && clip.clip_id !== clipId) return;
      if (asrRun && clip.asr_run && clip.asr_run !== asrRun) return;
      found = clip;
    });
    return found;
  }

  function convertImportToV5(doc) {
    var schema = Number(doc.schema_version);
    if (schema === 5) {
      return {
        schema_version: 5,
        video_code: doc.video_code || state.videoCode,
        asr_run: doc.asr_run || state.asrRun || "asr-v1",
        new_speakers: doc.new_speakers || [],
        boxes: doc.boxes || []
      };
    }
    if (schema !== 3 && schema !== 4) throw new Error("只接受 schema_version 3、4 或 5 的匯出檔。");
    if (!Array.isArray(doc.clips)) throw new Error("匯出檔缺少 clips 清單。");
    var boxes = [];
    doc.clips.forEach(function (clipExport) {
      var clip = findClipByAnyId(clipExport.id, clipExport.asr_run || "asr-v1");
      if (!clip) throw new Error("找不到片段 " + clipExport.id + "。");
      (clipExport.segments || []).forEach(function (seg) {
        if (["add", "update", "remove"].indexOf(seg.action) === -1) return;
        boxes.push({
          box_id: seg.box_id || "",
          temp_id: seg.id || "",
          video_code: clip.video_code,
          asr_run: clip.asr_run || "asr-v1",
          clip_id: clip.clip_id || clip.id,
          source: seg.source || "asr",
          abs_start: seg.abs_start == null ? (clip.start_sec || 0) + Number(seg.start || 0) : Number(seg.abs_start),
          abs_end: seg.abs_end == null ? (clip.start_sec || 0) + Number(seg.end || 0) : Number(seg.abs_end),
          text: seg.text || "",
          speaker: seg.speaker || "",
          draft_text: seg.draft_text || "",
          action: seg.action
        });
      });
    });
    return {
      schema_version: 5,
      video_code: state.videoCode,
      asr_run: "asr-v1",
      new_speakers: doc.new_speakers || [],
      boxes: boxes
    };
  }

  function validateImportDoc(doc) {
    if (!doc || typeof doc !== "object") throw new Error("檔案不是有效的 JSON 物件。");
    var converted = convertImportToV5(doc);
    if (converted.video_code && converted.video_code !== state.videoCode) {
      throw new Error("匯出檔的 video_code 與目前影片不符。");
    }
    converted.boxes.forEach(function (box) {
      if (["add", "update", "remove"].indexOf(box.action) === -1) throw new Error("音框 action 無效。");
      if (!(Number(box.abs_end) > Number(box.abs_start))) throw new Error("音框時間無效。");
      var clip = findClipByAnyId(box.clip_id, box.asr_run);
      if (!clip && box.clip_id) throw new Error("找不到片段 " + box.clip_id + "。");
    });
    return converted;
  }

  function labelFromExportClip(clip, clipExport) {
    var base = baseLabel(clip);
    var byId = {};
    var order = [];
    base.segments.forEach(function (seg) {
      byId[seg.id] = seg;
      order.push(seg.id);
    });
    (clipExport.segments || []).forEach(function (seg) {
      var existing = byId[seg.id];
      var restored = existing ? {
        id: existing.id,
        source: existing.source,
        start: existing.start,
        end: existing.end,
        draft_text: existing.draft_text,
        text: existing.text,
        state: existing.state,
        action: existing.action,
        dataset_text: existing.dataset_text,
        origin_start: existing.origin_start,
        origin_end: existing.origin_end,
        was_in_dataset: existing.was_in_dataset,
        speaker: existing.speaker,
        dataset_speaker: existing.dataset_speaker
      } : {
        id: seg.id,
        source: seg.source || "manual",
        start: Number(seg.start) || 0,
        end: Number(seg.end) || 0,
        draft_text: seg.draft_text || "",
        text: "",
        state: "ignore",
        action: "",
        dataset_text: "",
        origin_start: Number(seg.start) || 0,
        origin_end: Number(seg.end) || 0,
        was_in_dataset: false,
        speaker: "",
        dataset_speaker: ""
      };
      restored.start = Number(seg.start) || 0;
      restored.end = Number(seg.end) || 0;
      restored.text = seg.text == null ? "" : String(seg.text);
      restored.draft_text = seg.draft_text == null ? restored.draft_text : String(seg.draft_text);
      restored.speaker = seg.speaker == null ? "" : String(seg.speaker);
      restored.source = seg.source || restored.source;
      if (seg.action === "remove") {
        restored.state = "in_dataset";
        restored.action = "remove";
        restored.was_in_dataset = true;
      } else if (seg.action === "update" || (seg.state === "ready" && (seg.action === "update" || restored.was_in_dataset))) {
        restored.state = "ready";
        restored.action = "";
        restored.was_in_dataset = true;
      } else if (seg.action === "add" || seg.state === "ready") {
        restored.state = "ready";
        restored.action = "";
        restored.was_in_dataset = !!restored.was_in_dataset;
      } else {
        restored.state = "in_dataset";
        restored.action = "";
        restored.was_in_dataset = true;
        restored.dataset_text = restored.dataset_text || restored.text;
        restored.dataset_speaker = restored.dataset_speaker || restored.speaker;
        restored.origin_start = restored.was_in_dataset && existing ? existing.origin_start : restored.start;
        restored.origin_end = restored.was_in_dataset && existing ? existing.origin_end : restored.end;
      }
      if (!existing) order.push(seg.id);
      byId[seg.id] = restored;
    });
    base.segments = order.map(function (id) { return byId[id]; });
    return base;
  }

  function clipsOverlappingBox(box) {
    return clipsForVideo().filter(function (clip) {
      return !(Number(box.abs_end) <= Number(clip.start_sec) || Number(box.abs_start) >= Number(clip.end_sec));
    });
  }

  function applyBoxToLabel(clip, label, box) {
    var relStart = Math.max(0, Number(box.abs_start) - (clip.start_sec || 0));
    var relEnd = Math.min(clipDurationSec(clip), Number(box.abs_end) - (clip.start_sec || 0));
    var target = null;
    label.segments.forEach(function (seg) {
      if (target) return;
      if (box.box_id && (seg.box_id === box.box_id || seg.id === box.box_id)) target = seg;
      else if (box.temp_id && (seg.id === box.temp_id || seg.linked_segment_id === box.temp_id)) target = seg;
    });
    if (!target) {
      target = {
        id: box.box_id || box.temp_id,
        box_id: box.box_id || "",
        source: box.source || "manual",
        start: relStart,
        end: relEnd,
        draft_text: box.draft_text || "",
        text: box.text || "",
        state: "ready",
        action: "",
        dataset_text: "",
        dataset_speaker: "",
        origin_start: relStart,
        origin_end: relEnd,
        was_in_dataset: false,
        speaker: box.speaker || "",
        gold: !!box.box_id
      };
      label.segments.push(target);
    }
    target.start = relStart;
    target.end = relEnd;
    target.text = box.text || "";
    target.speaker = box.speaker || "";
    target.draft_text = box.draft_text || target.draft_text;
    if (box.action === "remove") {
      target.state = "in_dataset";
      target.action = "remove";
      target.was_in_dataset = true;
    } else {
      target.state = "ready";
      target.action = "";
      target.was_in_dataset = box.action === "update" || !!target.box_id;
    }
  }

  function importConflictIds(doc) {
    var conflicts = [];
    var seen = {};
    (doc.boxes || []).forEach(function (box) {
      clipsOverlappingBox(box).forEach(function (clip) {
        if (seen[clip.id]) return;
        var key = storageKey(clip.video_code, clip.id);
        if (!state.labels[key]) return;
        seen[clip.id] = true;
        conflicts.push(clip.id);
      });
    });
    return conflicts;
  }

  function applyImportDoc(doc, choices) {
    var restoredClips = {};
    var restoredBoxes = 0;
    (doc.boxes || []).forEach(function (box) {
      clipsOverlappingBox(box).forEach(function (clip) {
        if (choices && choices[clip.id] === "local") return;
        var label = currentLabel(clip);
        applyBoxToLabel(clip, label, box);
        persistClip(clip, label);
        restoredClips[clip.id] = true;
      });
      restoredBoxes += 1;
    });
    (doc.new_speakers || []).forEach(function (name) {
      var resolved = resolveSpeaker(name);
      if (resolved && state.newSpeakers.indexOf(resolved) === -1 && !isKnownSpeaker(resolved)) {
        state.newSpeakers.push(resolved);
      }
    });
    writeJson(NEW_SPEAKERS_KEY, state.newSpeakers);
    render();
    return { clips: Object.keys(restoredClips).length, boxes: restoredBoxes };
  }

  function showImportSummary(result) {
    els.modal.hidden = false;
    if (els.modalTitle) els.modalTitle.textContent = "匯入標註";
    els.modalBody.innerHTML = "<p>已匯入 " + result.clips + " 則、" + result.boxes + " 個音框。這些變更仍會出現在下次匯出。</p>";
    els.modalActions.innerHTML = "";
    addModalButton("關閉", "btn-primary", closeModal);
  }

  function showImportConflicts(doc, conflicts) {
    els.modal.hidden = false;
    if (els.modalTitle) els.modalTitle.textContent = "匯入衝突";
    els.modalBody.innerHTML = "<p>這些片段在此瀏覽器已有不同的本機編輯：</p>";
    var wrap = document.createElement("div");
    wrap.className = "import-conflict";
    conflicts.forEach(function (clipId) {
      var row = document.createElement("div");
      row.className = "import-conflict-row";
      row.innerHTML = "<strong>" + clipId + "</strong>" +
        '<label><input type="radio" name="conflict-' + clipId + '" value="file" checked /> 以檔案覆寫</label>' +
        '<label><input type="radio" name="conflict-' + clipId + '" value="local" /> 保留本機</label>';
      wrap.appendChild(row);
    });
    els.modalBody.appendChild(wrap);
    els.modalActions.innerHTML = "";
    addModalButton("套用選擇", "btn-primary", function () {
      var choices = {};
      conflicts.forEach(function (clipId) {
        var picked = els.modalBody.querySelector('input[name="conflict-' + clipId + '"]:checked');
        choices[clipId] = picked ? picked.value : "file";
      });
      closeModal();
      showImportSummary(applyImportDoc(doc, choices));
    });
    addModalButton("取消", "btn-ghost", closeModal);
  }

  function importExportDoc(doc) {
    doc = validateImportDoc(doc);
    var conflicts = importConflictIds(doc);
    if (conflicts.length) {
      showImportConflicts(doc, conflicts);
      return { pending: true, conflicts: conflicts };
    }
    var result = applyImportDoc(doc, {});
    showImportSummary(result);
    return result;
  }

  function readImportFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        importExportDoc(JSON.parse(String(reader.result || "")));
      } catch (err) {
        els.modal.hidden = false;
        if (els.modalTitle) els.modalTitle.textContent = "匯入標註";
        els.modalBody.innerHTML = "<p>匯入失敗：" + String(err.message || err) + "</p>";
        els.modalActions.innerHTML = "";
        addModalButton("關閉", "btn-primary", closeModal);
      }
    };
    reader.onerror = function () {
      showError("無法讀取匯入檔。");
    };
    reader.readAsText(file);
  }

  function startExport() {
    var clip = currentClip();
    if (clip) persistClip(clip, collectEditorLabel());
    var issues = exportIssues();
    var payload = buildExportPayload();
    var jsonText = JSON.stringify(payload, null, 2);
    var filename = "asr_labels_" + state.videoCode + "_" + stampForFilename(new Date()) + ".json";

    els.modal.hidden = false;
    if (els.modalTitle) els.modalTitle.textContent = "匯出標註";
    els.modalBody.innerHTML = "<p>" + exportSummary(payload) + "</p>";
    if (!issues.length) {
      els.modalActions.innerHTML = "";
      addModalButton("下載", "btn-primary", function () {
        closeModal();
        shareOrDownload(filename, jsonText);
      });
      addModalButton("取消", "btn-ghost", closeModal);
      return;
    }
    els.modalBody.innerHTML += "<p>匯出前發現 " + issues.length + " 筆需要確認的標註：</p>";
    var list = document.createElement("ul");
    list.className = "issue-list";
    issues.forEach(function (issue) {
      var item = document.createElement("li");
      item.textContent = issue.id + "：" + issue.message;
      list.appendChild(item);
    });
    els.modalBody.appendChild(list);
    els.modalActions.innerHTML = "";
    addModalButton("前往修正", "btn-primary", function () {
      closeModal();
      state.filter = "all";
      selectClip(issues[0].id, true);
    });
    addModalButton("仍要匯出", "", function () {
      closeModal();
      shareOrDownload(filename, jsonText);
    });
    addModalButton("取消", "btn-ghost", closeModal);
  }

  function bindEvents() {
    els.exportBtn.addEventListener("click", startExport);
    els.importBtn.addEventListener("click", function () {
      els.importFile.value = "";
      els.importFile.click();
    });
    els.importFile.addEventListener("change", function () {
      readImportFile(els.importFile.files && els.importFile.files[0]);
    });
    var speakerClose = document.getElementById("btn-speaker-close");
    if (speakerClose) speakerClose.addEventListener("click", closeSpeakerPicker);
    if (els.speakerPicker) {
      els.speakerPicker.addEventListener("click", function (event) {
        if (event.target === els.speakerPicker) closeSpeakerPicker();
      });
    }
    els.playBtn.addEventListener("click", togglePlay);
    els.replayBtn.addEventListener("click", replay);
    els.ytToggle.addEventListener("click", function () {
      setYtPanelExpanded(!state.ytExpanded);
    });
    els.videoPlayBtn.addEventListener("click", playVideoFromPreroll);
    els.videoBackBtn.addEventListener("click", function () {
      if (window.AsrYtPlayer) window.AsrYtPlayer.seekBy(-5);
    });
    els.videoFwdBtn.addEventListener("click", function () {
      if (window.AsrYtPlayer) window.AsrYtPlayer.seekBy(5);
    });
    els.prerollInput.addEventListener("change", function () {
      var value = Number(els.prerollInput.value);
      state.preroll = isFinite(value) ? Math.min(15, Math.max(0, value)) : 3;
      els.prerollInput.value = String(state.preroll);
      savePrefs();
      cueCurrentClip();
    });
    els.jumpPlayheadBtn.addEventListener("click", function () {
      if (state.playheadClipId) selectClip(state.playheadClipId, true);
    });
    els.loopBtn.addEventListener("click", function () {
      state.loop = !state.loop;
      syncLoopMode();
      savePrefs();
      renderEditor();
    });
    Array.prototype.forEach.call(document.querySelectorAll(".speed-btn"), function (btn) {
      btn.addEventListener("click", function () {
        state.rate = Number(btn.dataset.rate);
        els.audio.playbackRate = state.rate;
        savePrefs();
        renderEditor();
      });
    });
    els.speaker.addEventListener("input", function () {
      updateCurrent({ speaker: els.speaker.value, notes: els.notes.value });
    });
    els.notes.addEventListener("input", function () {
      updateCurrent({ speaker: els.speaker.value, notes: els.notes.value });
    });
    els.addSegmentBtn.addEventListener("click", function () {
      var clip = currentClip();
      var pending = window.AsrWaveform && window.AsrWaveform.getPending();
      if (!clip || !pending) return;
      var label = currentLabel(clip);
      var id = nextManualId(clip, label.segments);
      label.segments.push({
        id: id,
        source: "manual",
        start: pending.start,
        end: pending.end,
        draft_text: "",
        text: "",
        state: "ignore",
        action: "",
        dataset_text: "",
        origin_start: pending.start,
        origin_end: pending.end,
        was_in_dataset: false,
        speaker: "",
        dataset_speaker: ""
      });
      persistClip(clip, label);
      state.activeSegmentId = id;
      render();
    });
    els.deleteSegmentBtn.addEventListener("click", function () {
      var clip = currentClip();
      var active = window.AsrWaveform && window.AsrWaveform.getActiveId();
      if (!clip || !active) return;
      var label = currentLabel(clip);
      label.segments = label.segments.filter(function (seg) { return seg.id !== active; });
      persistClip(clip, label);
      state.activeSegmentId = "";
      render();
    });
    els.legacyToSegmentBtn.addEventListener("click", function () {
      var clip = currentClip();
      if (!clip || !state.activeSegmentId) return;
      var label = currentLabel(clip);
      var seg = label.segments.find(function (item) { return item.id === state.activeSegmentId; });
      if (!seg) return;
      seg.text = label.legacy_text || "";
      markReadyIfDatasetChanged(seg);
      persistClip(clip, label);
      render();
    });
    els.listAudio.addEventListener("ended", function () {
      state.listPlayingId = "";
      renderClipList();
    });
    els.listAudio.addEventListener("pause", function () {
      if (els.listAudio.ended) return;
      renderClipList();
    });
    els.prevBtn.addEventListener("click", function () { moveClip(-1); });
    els.nextBtn.addEventListener("click", function () { moveClip(1); });
    els.clipJump.addEventListener("change", function () {
      selectClip(els.clipJump.value, true);
    });
    els.videoSelect.addEventListener("change", function () {
      state.videoCode = els.videoSelect.value;
      state.clipId = (clipsForVideo()[0] && clipsForVideo()[0].id) || "";
      render();
    });
    if (els.runSelect) {
      els.runSelect.addEventListener("change", function () {
        state.asrRun = els.runSelect.value;
        state.clipId = (clipsForVideo()[0] && clipsForVideo()[0].id) || "";
        loadStoredLabels();
        render();
      });
    }
    els.clearSelectionBtn.addEventListener("click", function () {
      if (window.AsrWaveform) window.AsrWaveform.clearSelection();
      focusSegment("", false);
      syncLoopMode();
      updateWaveUi();
    });
    els.audio.addEventListener("play", function () {
      els.playBtn.textContent = "暫停";
      els.audioStatus.textContent = "播放中 · " + state.rate + "×" + (state.loop ? " · 循環" : "");
      if (window.AsrWaveform) window.AsrWaveform.startTicker();
    });
    els.audio.addEventListener("timeupdate", enforceRegion);
    els.audio.addEventListener("pause", function () {
      els.playBtn.textContent = "播放";
      if (!els.audio.ended) els.audioStatus.textContent = "已暫停";
    });
    els.audio.addEventListener("ended", function () {
      els.playBtn.textContent = "播放";
      els.audioStatus.textContent = "播放結束";
    });
    els.audio.addEventListener("error", function () {
      els.audioStatus.textContent = "音檔載入失敗";
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && !els.modal.hidden) {
        closeModal();
        return;
      }
      if (event.key === "Escape" && els.speakerPicker && !els.speakerPicker.hidden) {
        closeSpeakerPicker();
        return;
      }
      if (event.key === "Escape" && (currentSelection() || state.activeSegmentId)) {
        if (window.AsrWaveform) window.AsrWaveform.clearSelection();
        focusSegment("", false);
        syncLoopMode();
        updateWaveUi();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        saveAndNext();
        return;
      }
      if (isTypingTarget(event.target)) return;
      if (event.key === " " || event.code === "Space") {
        event.preventDefault();
        togglePlay();
      } else if (event.key === "v" || event.key === "V") {
        event.preventDefault();
        playVideoFromPreroll();
      } else if (event.key === "ArrowLeft" || event.key === "ArrowUp" || event.key === "j" || event.key === "J") {
        event.preventDefault();
        moveClip(-1);
      } else if (event.key === "ArrowRight" || event.key === "ArrowDown" || event.key === "k" || event.key === "K") {
        event.preventDefault();
        moveClip(1);
      }
    });
  }

  function bytesToHex(buffer) {
    return Array.prototype.map.call(new Uint8Array(buffer), function (byte) {
      return byte.toString(16).padStart(2, "0");
    }).join("");
  }

  async function sha256Hex(text) {
    var data = new TextEncoder().encode(text);
    var digest = await crypto.subtle.digest("SHA-256", data);
    return bytesToHex(digest);
  }

  function isUnlocked() {
    try {
      return sessionStorage.getItem(UNLOCK_KEY) === "1";
    } catch (err) {
      return false;
    }
  }

  function markUnlocked() {
    try {
      sessionStorage.setItem(UNLOCK_KEY, "1");
    } catch (err) {
      /* sessionStorage may be unavailable; the current page can still unlock. */
    }
  }

  function showGate() {
    els.gate.hidden = false;
    els.headerActions.hidden = true;
    els.workspace.hidden = true;
    els.meta.textContent = "請先輸入密碼";
    els.gatePassword.focus();
  }

  function hideGate() {
    els.gate.hidden = true;
    els.headerActions.hidden = false;
    els.gateError.hidden = true;
    els.gatePassword.value = "";
  }

  async function tryUnlock(event) {
    if (event) event.preventDefault();
    els.gateError.hidden = true;
    if (!window.crypto || !crypto.subtle) {
      els.gateError.hidden = false;
      els.gateError.textContent = "此瀏覽器無法驗證密碼，請改用較新的瀏覽器並以 HTTPS 開啟。";
      return;
    }
    var hash = await sha256Hex(els.gatePassword.value);
    if (hash !== PASSWORD_HASH) {
      els.gateError.hidden = false;
      els.gateError.textContent = "密碼不正確，請再試一次。";
      els.gatePassword.focus();
      els.gatePassword.select();
      return;
    }
    markUnlocked();
    hideGate();
    await startApp();
  }

  function bindGate() {
    els.gateForm.addEventListener("submit", function (event) {
      tryUnlock(event);
    });
  }

  async function startApp() {
    loadPrefs();
    loadSpeakerPrefs();
    bindEvents();
    try {
      var response = await fetch("./data/clips.json?v=" + CACHE_V, { cache: "no-store" });
      if (!response.ok) throw new Error("HTTP " + response.status);
      state.dataset = await response.json();
      var speakerResponse = await fetch("./data/speakers.json?v=" + CACHE_V, { cache: "no-store" });
      if (!speakerResponse.ok) throw new Error("HTTP " + speakerResponse.status);
      state.speakers = await speakerResponse.json();
    } catch (err) {
      showError("無法載入片段資料。請用本機伺服器開啟，不要直接使用檔案路徑。");
      return;
    }

    var videoList = videos();
    els.videoSelect.innerHTML = "";
    videoList.forEach(function (video) {
      var option = document.createElement("option");
      option.value = video.video_code;
      option.textContent = video.video_code;
      els.videoSelect.appendChild(option);
    });
    if (!videoList.some(function (video) { return video.video_code === state.videoCode; })) {
      state.videoCode = videoList[0] ? videoList[0].video_code : "";
    }
    els.videoSelect.value = state.videoCode;
    var runs = asrRuns();
    if (!runs.some(function (run) { return run.id === state.asrRun; })) {
      state.asrRun = runs[0] ? runs[0].id : "asr-v1";
    }
    loadStoredLabels();
    var available = clipsForVideo();
    if (!available.some(function (clip) { return clip.id === state.clipId; })) {
      state.clipId = available[0] ? available[0].id : "";
    }
    els.workspace.hidden = false;
    state.ytExpanded = readYtPanelExpanded();
    updateYtToggleLabel();
    if (window.AsrWaveform) {
      window.AsrWaveform.mount({
        canvas: els.waveCanvas,
        labelsEl: els.waveLabels,
        iconsEl: els.waveIcons,
        audio: els.audio,
        onChange: function (range) {
          syncLoopMode();
          updateWaveUi();
          if (range) cueBoxOnVideo(range.start);
        },
        onSelect: function (segmentId) {
          state.activeSegmentId = segmentId || "";
          focusSegment(state.activeSegmentId, true);
        },
        onEdit: function (segmentId, start, end, done) {
          var clip = currentClip();
          if (!clip) return;
          var label = currentLabel(clip);
          var seg = label.segments.find(function (item) { return item.id === segmentId; });
          if (!seg) return;
          seg.start = start;
          seg.end = end;
          markReadyIfDatasetChanged(seg);
          if (done) persistClip(clip, label);
          cueBoxOnVideo(start);
          updateWaveUi();
        }
      });
    }
    render();
  }

  async function init() {
    bindGate();
    if (isUnlocked()) {
      hideGate();
      await startApp();
      return;
    }
    showGate();
  }

  window.__asrLabeler = {
    getState: function () { return state; },
    buildExportPayload: buildExportPayload,
    importExportDoc: importExportDoc,
    counts: counts,
    isUnlocked: isUnlocked
  };

  init();
})();
