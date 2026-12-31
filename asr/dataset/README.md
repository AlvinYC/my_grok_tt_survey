# ASR 資料集版本

`20261229-05` 的 53 則片段是 v1 基準，來自標準 Whisper（faster-whisper medium）切段與辨識。基準資料就是目前的 `asr/data/clips.json`。目前基準裡還沒有任何 `in_dataset` 音框；訓練資料集從第一次匯入標註頁匯出檔開始累積。

## 命名

- 片段 id：`20261229-05_0001`
- ASR 音框：`<clip>_s01`
- 手動音框：`<clip>_m01`
- 音框 id 在修訂之間保持不變。新的手動音框使用下一個尚未使用的 `_mNN`。

## 目錄

```
asr/dataset/
  README.md
  batches.json
  revisions/<video_code>/<clip_id>/<clip_id>.r001.json
  releases/ds-vNNN.json
```

每一則片段各自保存、只追加不覆寫。`r001`、`r002`… 依序增加。一份修訂保存該則**目前完整**的資料集音框（只有 `in_dataset` 音框），欄位為 `id`、`source`、相對 `start`／`end`、`abs_start`／`abs_end`、`text`、`draft_text`、`speaker`，以及修訂號、上一版、批次 id、`imported_at`、來源匯出檔名。移出音框會寫入一份不含該框的新修訂；空清單表示這則不再提供訓練資料。

每一次成功匯入標註頁匯出檔，就是一個批次 `b-YYYYMMDD-HHMM`，記錄在 `batches.json`，並列出哪些片段寫了新修訂。同一份匯出再匯入一次不會新增修訂。

`releases/ds-vNNN.json` 記錄該次建置用了每一則的哪一版修訂、數量、各說話者數量、總秒數與建立時間，方便重現。`metadata.jsonl` 每一列含 `speaker`。切出來的 wav 不進儲存庫。

## 標註頁匯出

頁面匯出 `schema_version: 4`，只包含這次有變更的片段（`add`／`update`／`remove`）。每一則附上變更後完整的資料集音框清單，每個音框可有 `speaker`；頂層 `new_speakers` 列出新名字。移出的音框仍列出且 `action` 為 `remove`，方便匯入器寫出完整修訂。沒有變更的 `keep` 音框不會單獨讓整則被匯出。匯入器仍接受舊的 schema v3 匯出檔，此時 `speaker` 視為空白。

## 工具

在儲存庫根目錄執行。工具只用 Python 3 標準庫；建置音檔時需要 `ffmpeg`／`ffprobe`。

匯入匯出檔，寫入下一版修訂，並依最新修訂更新 `asr/data/clips.json` 的 `in_dataset`、`dataset_text` 與 `dataset_speaker`：

```
python3 asr/tools/import_export.py path/to/asr_labels_20261229-05_YYYYMMDD-HHMM.json
```

從原影片音訊切出最新修訂的音框，產生 Hugging Face `audiofolder` 格式的 Whisper 微調資料。預設左右各留 0.2 秒並夾在音檔範圍內，輸出 16 kHz 單聲道 16-bit wav。超過 30 秒的音框會拒絕。同一片段的音框不會同時出現在 train 與 validation。

```
python3 asr/tools/build_dataset.py --audio /path/to/original.wav --out /tmp/asr-ds --video-code 20261229-05 --val-ratio 0.1 --seed 0
python3 asr/tools/build_dataset.py --out /tmp/asr-ds --dry-run
```

`--dry-run` 只印出清單計畫，不切音檔，也不寫入 `releases/`。

自我檢查（使用暫存目錄，不改動正式資料）：

```
python3 asr/tools/self_check.py
```
