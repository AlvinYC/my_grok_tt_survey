# ASR 資料集版本

`20261229-05` 的 53 則片段是 `asr-v1` 工作清單，來自 faster-whisper medium 與共用 VAD。金標音框不再綁定片段編號，而是錨在原影片的絕對時間。

## 命名

- 辨識批次：`asr-v1`、之後的 `asr-v2`
- 片段 id：在批次內仍是 `20261229-05_0001`，完整鍵為 `asr-v1/20261229-05_0001`
- ASR 音框：`<clip>_s01`
- 手動音框：`<clip>_m01`
- 金標音框：`<video_code>_b0001`、`_b0002`… 依建立順序編號，之後不重編

## 目錄

```
asr/dataset/
  README.md
  batches.json
  boxes/<video_code>/<box_id>/<box_id>.r001.json
  releases/ds-vNNN.json
```

每個金標音框各自保存、只追加不覆寫。一份修訂包含 `box_id`、`video_code`、`abs_start`、`abs_end`、`text`、`speaker`、`draft_text`、`origin`（`asr_run`、`clip_id`、`source`、`segment_id`）、修訂號、上一版、批次 id、`imported_at`、來源匯出檔名，以及移出時的 `removed`。移出會寫入一份 `removed: true` 的新修訂。

每一次成功匯入，就是一個批次 `b-YYYYMMDD-HHMM`，記錄在 `batches.json`，並列出寫入的音框修訂。同一份匯出再匯入一次不會新增修訂。

`clips.json` 以 `asr_runs` 保存各辨識批次，片段依 `asr_run` 分開。之後新增 `asr-v2` 只需再加一批片段。`gold_boxes` 由最新未移出的音框修訂產生，標註頁用絕對時間把金標疊到目前批次的片段上。

## 標註頁匯出

頁面匯出 `schema_version: 5`。每一筆是一個有變更的金標音框或新音框：`box_id` 或 `temp_id`、`video_code`、`asr_run`、`clip_id`、`source`、`abs_start`、`abs_end`、`text`、`speaker`、`draft_text`、`action`（`add`／`update`／`remove`）。匯入器仍接受 v3／v4，並用片段 `start_sec` 換成絕對時間。

## 工具

在儲存庫根目錄執行。工具只用 Python 3 標準庫；建置音檔時需要 `ffmpeg`／`ffprobe`。

```
python3 asr/tools/import_export.py path/to/asr_labels_20261229-05_YYYYMMDD-HHMM.json
python3 asr/tools/build_dataset.py --audio /path/to/original.wav --out /tmp/asr-ds --video-code 20261229-05 --val-ratio 0.1 --seed 0
python3 asr/tools/build_dataset.py --out /tmp/asr-ds --dry-run
python3 asr/tools/compare_run.py --run asr-v1
python3 asr/tools/self_check.py
```

`build_dataset.py` 使用每個 `box_id` 最新且未移出的修訂。`metadata.jsonl` 以 `box_id` 為鍵。切分依 30 秒時間窗，同一窗的相鄰音框不會拆到 train 與 validation 兩邊。`compare_run.py` 列出金標文字與該辨識批次重疊 ASR 文字的 CER，以及關鍵詞命中／未命中。
