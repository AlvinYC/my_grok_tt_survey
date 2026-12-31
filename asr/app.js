(function () {
  "use strict";

  var CACHE_V = "20261231b";
  var STORAGE_PREFIX = "asr_label_v1:";
  var PREFS_KEY = "asr_label_prefs_v1";
  var UNLOCK_KEY = "asr_label_unlocked_v1";
  var PASSWORD_HASH = "5cd38f85f66bc64702320d8cb9cb702914e210fc4756e158660976cc9df664c0";
  var STATUSES = [
    { id: "draft", label: "草稿" },
    { id: "confirmed", label: "已確認" },
    { id: "unclear", label: "聽不清" },
    { id: "no_speech", label: "無人聲" }
  ];
  var FILTERS = [{ id: "all", label: "全部" }].concat(STATUSES, [{ id: "edited", label: "已編輯" }]);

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
    exportBtn: document.getElementById("btn-export"),
    progressSummary: document.getElementById("progress-summary"),
    progressGrid: document.getElementById("progress-grid"),
    filters: document.getElementById("status-filters"),
    phoneStep: document.getElementById("phone-step"),
    clipJump: document.getElementById("clip-jump"),
    clipList: document.getElementById("clip-list"),
    clipIdLine: document.getElementById("clip-id-line"),
    editedBadge: document.getElementById("edited-badge"),
    clipMeta: document.getElementById("clip-meta"),
    audio: document.getElementById("clip-audio"),
    playBtn: document.getElementById("btn-play"),
    replayBtn: document.getElementById("btn-replay"),
    loopBtn: document.getElementById("btn-loop"),
    audioStatus: document.getElementById("audio-status"),
    draftText: document.getElementById("draft-text"),
    useDraftBtn: document.getElementById("btn-use-draft"),
    text: document.getElementById("field-text"),
    statusGrid: document.getElementById("status-grid"),
    speaker: document.getElementById("field-speaker"),
    notes: document.getElementById("field-notes"),
    validation: document.getElementById("validation-hint"),
    saveLine: document.getElementById("save-line"),
    prevBtn: document.getElementById("btn-prev"),
    nextBtn: document.getElementById("btn-next"),
    modal: document.getElementById("export-modal"),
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
    labels: {}
  };

  function storageKey(videoCode, clipId) {
    return STORAGE_PREFIX + videoCode + ":" + clipId;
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
    state.clipId = prefs.clipId || "";
  }

  function savePrefs() {
    writeJson(PREFS_KEY, {
      loop: state.loop,
      rate: state.rate,
      filter: state.filter,
      videoCode: state.videoCode,
      clipId: state.clipId
    });
  }

  function originalClip(clipId) {
    return (state.dataset.clips || []).find(function (clip) {
      return clip.id === clipId;
    });
  }

  function currentLabel(clip) {
    var saved = state.labels[storageKey(clip.video_code, clip.id)];
    if (saved) {
      return {
        text: saved.text == null ? "" : String(saved.text),
        status: saved.status || clip.status || "draft",
        speaker: saved.speaker == null ? "" : String(saved.speaker),
        notes: saved.notes == null ? "" : String(saved.notes)
      };
    }
    return {
      text: clip.text == null ? "" : String(clip.text),
      status: clip.status || "draft",
      speaker: clip.speaker == null ? "" : String(clip.speaker),
      notes: clip.notes == null ? "" : String(clip.notes)
    };
  }

  function isEdited(clip, label) {
    var current = label || currentLabel(clip);
    return (
      current.text !== (clip.text == null ? "" : String(clip.text)) ||
      current.status !== (clip.status || "draft") ||
      current.speaker !== (clip.speaker == null ? "" : String(clip.speaker)) ||
      current.notes !== (clip.notes == null ? "" : String(clip.notes))
    );
  }

  function persistClip(clip, label) {
    var key = storageKey(clip.video_code, clip.id);
    if (isEdited(clip, label)) {
      var payload = {
        text: label.text,
        status: label.status,
        speaker: label.speaker,
        notes: label.notes,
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
      if (saved) state.labels[key] = saved;
    });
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
      return clip.video_code === state.videoCode;
    });
  }

  function filteredClips() {
    return clipsForVideo().filter(function (clip) {
      var label = currentLabel(clip);
      if (state.filter === "all") return true;
      if (state.filter === "edited") return isEdited(clip, label);
      return label.status === state.filter;
    });
  }

  function currentClip() {
    return originalClip(state.clipId) || filteredClips()[0] || clipsForVideo()[0] || null;
  }

  function statusLabel(id) {
    var found = STATUSES.find(function (item) { return item.id === id; });
    return found ? found.label : id;
  }

  function counts() {
    var result = { draft: 0, confirmed: 0, unclear: 0, no_speech: 0, edited: 0, total: 0 };
    clipsForVideo().forEach(function (clip) {
      var label = currentLabel(clip);
      result.total += 1;
      if (result[label.status] != null) result[label.status] += 1;
      if (isEdited(clip, label)) result.edited += 1;
    });
    return result;
  }

  function clipIssues(clip, label) {
    var current = label || currentLabel(clip);
    var issues = [];
    var text = (current.text || "").trim();
    if (current.status === "no_speech" && text) {
      issues.push("狀態為「無人聲」時，標註文字必須留空。");
    }
    if (current.status === "confirmed" && !text) {
      issues.push("狀態為「已確認」時，標註文字不可空白。");
    }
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
      "草稿 " + c.draft + " · 已確認 " + c.confirmed + " · 聽不清 " + c.unclear +
      " · 無人聲 " + c.no_speech + " · 已編輯 " + c.edited + " / " + c.total;
    els.progressGrid.innerHTML = "";
    STATUSES.concat([{ id: "edited", label: "已編輯" }]).forEach(function (item) {
      var card = document.createElement("div");
      card.className = "progress-card";
      card.innerHTML = "<strong>" + c[item.id] + "</strong><span>" + item.label + "</span>";
      els.progressGrid.appendChild(card);
    });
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
      option.textContent = (i + 1) + ". " + clip.start_mmss + " · " + statusLabel(currentLabel(clip).status);
      els.clipJump.appendChild(option);
    });
    if (state.clipId) els.clipJump.value = state.clipId;

    els.clipList.innerHTML = "";
    list.forEach(function (clip) {
      var label = currentLabel(clip);
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "clip-item" + (clip.id === state.clipId ? " is-active" : "");
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", clip.id === state.clipId ? "true" : "false");
      var preview = (label.text || clip.draft_text || "（無文字）").trim() || "（無文字）";
      btn.innerHTML =
        '<span class="clip-time">' + clip.start_mmss + "</span>" +
        '<span class="clip-preview">' + preview.replace(/</g, "&lt;") + "</span>" +
        '<span class="clip-flags"><i class="dot ' + label.status + '"></i>' +
        (isEdited(clip, label) ? '<span class="edited-dot">已編輯</span>' : "") +
        "</span>";
      btn.addEventListener("click", function () {
        selectClip(clip.id, true);
      });
      els.clipList.appendChild(btn);
    });
  }

  function renderStatusButtons(active) {
    els.statusGrid.innerHTML = "";
    STATUSES.forEach(function (item) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "status-btn" + (active === item.id ? " is-active" : "");
      btn.dataset.status = item.id;
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-checked", active === item.id ? "true" : "false");
      btn.textContent = item.label;
      btn.addEventListener("click", function () {
        updateCurrent({ status: item.id });
      });
      els.statusGrid.appendChild(btn);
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
      '<span class="meta-chip">' + statusLabel(label.status) + "</span>";
    els.draftText.textContent = clip.draft_text ? clip.draft_text : "（原稿空白）";
    if (els.text.value !== label.text) els.text.value = label.text;
    if (els.speaker.value !== label.speaker) els.speaker.value = label.speaker;
    if (els.notes.value !== label.notes) els.notes.value = label.notes;
    renderStatusButtons(label.status);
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
    els.audio.pause();
    els.audio.setAttribute("data-clip-id", clip.id);
    els.audio.src = src;
    els.audio.loop = state.loop;
    els.audio.playbackRate = state.rate;
    els.playBtn.textContent = "播放";
    els.audioStatus.textContent = "已載入 " + clip.start_mmss + " 的音檔";
  }

  function render() {
    var videoList = videos();
    els.videoPicker.hidden = videoList.length <= 1;
    els.meta.textContent = "影片 " + state.videoCode + " · 共 " + clipsForVideo().length + " 則片段";
    renderFilters();
    renderProgress();
    renderClipList();
    renderEditor();
    savePrefs();
  }

  function selectClip(clipId, stopAudio) {
    if (stopAudio) els.audio.pause();
    state.clipId = clipId;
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
    return {
      text: els.text.value,
      status: currentLabel(currentClip()).status,
      speaker: els.speaker.value,
      notes: els.notes.value
    };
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
      els.audio.playbackRate = state.rate;
      var playPromise = els.audio.play();
      if (playPromise && playPromise.catch) {
        playPromise.catch(function () {
          els.audioStatus.textContent = "無法播放，請再按一次播放。";
        });
      }
    } else {
      els.audio.pause();
    }
  }

  function replay() {
    els.audio.currentTime = 0;
    els.audio.playbackRate = state.rate;
    var playPromise = els.audio.play();
    if (playPromise && playPromise.catch) {
      playPromise.catch(function () {
        els.audioStatus.textContent = "無法播放，請再按一次重播。";
      });
    }
  }

  function buildExportPayload() {
    var now = new Date();
    return {
      schema_version: 1,
      exported_at: isoWithOffset(now),
      clips: clipsForVideo().map(function (clip) {
        var label = currentLabel(clip);
        return {
          id: clip.id,
          video_code: clip.video_code,
          text: label.text,
          status: label.status,
          speaker: label.speaker,
          notes: label.notes,
          edited: isEdited(clip, label)
        };
      })
    };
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

  function startExport() {
    var clip = currentClip();
    if (clip) persistClip(clip, collectEditorLabel());
    var issues = exportIssues();
    var payload = buildExportPayload();
    var jsonText = JSON.stringify(payload, null, 2);
    var filename = "asr_labels_" + state.videoCode + "_" + stampForFilename(new Date()) + ".json";

    if (!issues.length) {
      shareOrDownload(filename, jsonText);
      return;
    }

    els.modal.hidden = false;
    els.modalBody.innerHTML = "<p>匯出前發現 " + issues.length + " 筆需要確認的標註：</p>";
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
    els.playBtn.addEventListener("click", togglePlay);
    els.replayBtn.addEventListener("click", replay);
    els.loopBtn.addEventListener("click", function () {
      state.loop = !state.loop;
      els.audio.loop = state.loop;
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
    els.useDraftBtn.addEventListener("click", function () {
      var clip = currentClip();
      if (!clip) return;
      els.text.value = clip.draft_text || "";
      updateCurrent({ text: els.text.value, speaker: els.speaker.value, notes: els.notes.value });
    });
    els.text.addEventListener("input", function () {
      updateCurrent({ text: els.text.value, speaker: els.speaker.value, notes: els.notes.value });
    });
    els.speaker.addEventListener("input", function () {
      updateCurrent({ text: els.text.value, speaker: els.speaker.value, notes: els.notes.value });
    });
    els.notes.addEventListener("input", function () {
      updateCurrent({ text: els.text.value, speaker: els.speaker.value, notes: els.notes.value });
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
    els.audio.addEventListener("play", function () {
      els.playBtn.textContent = "暫停";
      els.audioStatus.textContent = "播放中 · " + state.rate + "×" + (state.loop ? " · 循環" : "");
    });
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
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        saveAndNext();
        return;
      }
      if (isTypingTarget(event.target)) return;
      if (event.key === " " || event.code === "Space") {
        event.preventDefault();
        togglePlay();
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
    bindEvents();
    try {
      var response = await fetch("./data/clips.json?v=" + CACHE_V, { cache: "no-store" });
      if (!response.ok) throw new Error("HTTP " + response.status);
      state.dataset = await response.json();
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
    loadStoredLabels();
    var available = clipsForVideo();
    if (!available.some(function (clip) { return clip.id === state.clipId; })) {
      state.clipId = available[0] ? available[0].id : "";
    }
    els.workspace.hidden = false;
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
    counts: counts,
    isUnlocked: isUnlocked
  };

  init();
})();
