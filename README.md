# 桌球單場深度分析

這是一個零建置的靜態網站，用來瀏覽桌球單場的電腦視覺、骨架與語音辨識交叉分析結果。網站可直接部署到 GitHub Pages，並以手機優先、桌面也好用的介面，依局數、發球方、接發球方與發球方式篩選回合，再同步跳轉 YouTube 影片。

目前收錄比賽：

- `20261217-10`：Alvin/Howard VS Bruce/Ike（YouTube：`kNCGdS3Kb8I`，5 局、101 回合；V3 純視覺發球點偵測 + V3 通用正反手生物力學分類）
- `20261222-10`：Bruce/Vincent VS Alvin/Eric（YouTube：`9lLJznIKcGE`，3 局、62 回合；V3 純視覺發球點偵測 + V3 通用正反手生物力學分類）
- `20261224-01`：Alvin VS Ike（單打；YouTube：`XEylHYNo0h0`，5 局、109 回合；V4.1 單雙打通用防骨牌發球偵測 + V4.1 四角落通用物理正反手分類）

球員名稱、發球／接發球選單、快速預設與頁尾說明會依目前選取的比賽動態產生。

版面配置、記分板寬度與 RWD 斷點見 [docs/UI_LAYOUT_SPEC.md](docs/UI_LAYOUT_SPEC.md)。之後若更新 UI layout，請在同一個 PR 同步更新 `docs/UI_LAYOUT_SPEC.md`。

## 本機預覽

在專案根目錄啟動任一靜態伺服器，例如：

```bash
python3 -m http.server 8000
```

然後開啟 [http://localhost:8000/](http://localhost:8000/)。請使用 HTTP 伺服器預覽，不要直接用 `file://` 開啟，否則瀏覽器會擋下 JSON 讀取。

## 啟用 GitHub Pages

1. 將此儲存庫推到 GitHub。
2. 開啟 **Settings → Pages**。
3. 在 **Build and deployment** 選擇 **Deploy from a branch**。
4. Branch 選 `main`，資料夾選 `/ (root)`，然後儲存。
5. 稍候片刻後，專案網站會出現在：

   `https://alvinyc.github.io/my_grok_tt_survey/`

本站所有資源都使用相對路徑（例如 `./styles.css`、`./app.js`、`./data/matches.json`），因此在上述專案子路徑下也能正確載入。根目錄的 `.nojekyll` 用來避免 GitHub Pages 以 Jekyll 處理靜態檔。

## 之後如何新增比賽

1. 把新的分析 JSON 放到 `data/`，檔名建議使用比賽代碼，例如 `data/20270101-03.json`。
2. 在 `data/matches.json` 陣列新增一筆資料，例如：

```json
{
  "id": "20270101-03",
  "file": "./data/20270101-03.json",
  "title": "20270101-03 Alvin/Howard VS Bruce/Ike",
  "video_id": "YOUTUBE_VIDEO_ID",
  "match_type": "doubles",
  "duration_str": "20:00",
  "team_a": ["Alvin", "Howard"],
  "team_b": ["Bruce", "Ike"]
}
```

3. 提交並推到 `main`。GitHub Pages 會自動更新，頁首的比賽選單就會出現新場次。

分析 JSON 至少需要包含 `video_id`、`games`、`rallies`。每一回合建議提供 `yt_start_sec`（或 `yt_seek_sec`）；若沒有，播放器會改用發球時間減 2 秒，且不會小於 0。

若該場比賽有球軌跡資料，可另放 `data/<比賽代碼>-trajectories.json`，並在 `data/matches.json` 加上 `"trajectories": "./data/<比賽代碼>-trajectories.json"`。沒有軌跡檔的比賽會自動隱藏「球軌跡」開關，不影響原本的播放與篩選。球軌跡 JSON 可用下方的追蹤腳本從比賽影片產生。

## 產生球軌跡 JSON

`scripts/detect_serves_v4.py` 是 V4.1 單雙打通用發球偵測腳本，輸出可供本站載入的回合分析 JSON。

`scripts/classify_fhbh_v4.py` 是 V4.1 四角落通用物理正反手分類腳本，以快取骨架與球軌跡判斷發球為正手或反手，可搭配 `scripts/detect_serves_v4.py` 與 `scripts/track_ball_trajectories.py` 使用。

`scripts/track_ball_trajectories.py` 是通用、與特定比賽無關的桌球軌跡擷取 CLI。它用 100% 純古典電腦視覺加上物理引導的動態規劃（DP）追球：畫面差分、連通元件、物理約束 DP，以及雙向擊球串接。全程零深度學習，只需要 `numpy` 與 `opencv-python`。

```bash
pip install numpy opencv-python
```

必要參數：

- `--video`：比賽影片（`.mp4`、`.mov` 等）
- `--analysis`：回合 JSON（分析檔或最小回合清單）
- `--output`：輸出的正規化軌跡 JSON

`--analysis` 可以是本站既有的分析 JSON（例如 `data/20261217-10.json`），也可以是最小物件。`rallies` 每一筆至少要有 `t_serve`（秒）；`server_side`（`"L"` / `"R"`）與 `game_num` 可省略。缺少 `server_side` 時，腳本會同時嘗試兩個方向並保留較佳串接。

```json
{
  "match_code": "20261217-10",
  "rallies": [
    {"rally_id": 1, "t_serve": 31.23, "server_side": "L", "game_num": 1}
  ]
}
```

腳本會從影片抽約 21 張均勻間隔影格做成中位背景，再用 HSV 顏色分割與輪廓評分找出前景主桌（桌面範圍與球網 `net_x`），並以梯度微調外緣、桌裙底邊與球網。偵測失敗時會退回正規化參考幾何。像素、速度、重力與影格數門檻都依桌面幾何從 720p @ 29.97 fps 參考縮放，因此 720p / 1080p、30 / 60 fps 可用同一套程式。

可選參數：

- `--table-roi x1,y1,x2,y2`：手動指定桌面工作框（正規化 0..1 或像素）
- `--net-x`：手動指定球網 x（正規化 0..1 或像素）
- `--save-table-debug table_debug.jpg`：把偵測到的桌面／球網疊圖存成 JPG
- `--rally-ids 32,84`：只追指定回合，方便抽測
- `--workers N`：平行行程數（預設 `min(6, cpu_count)`）

對任意比賽產生 GitHub Pages 畫布疊層可用的軌跡檔：

```bash
python3 scripts/track_ball_trajectories.py \
  --video /path/to/match.mp4 \
  --analysis data/<match_code>.json \
  --output data/<match_code>-trajectories.json \
  --save-table-debug table_debug.jpg
```

以現有場次為例：

```bash
python3 scripts/track_ball_trajectories.py \
  --video /path/to/20261217-10.mp4 \
  --analysis data/20261217-10.json \
  --output data/20261217-10-trajectories.json
```

輸出檔放到 `data/<比賽代碼>-trajectories.json` 後，在 `data/matches.json` 加上 `"trajectories"` 欄位即可讓網站載入疊層。

## 功能摘要

- 依局數、發球方、接發球方、發球方式篩選，並提供快速預設條件
- 置中的 YouTube 內嵌播放器，支援上一球、重播此球、下一球
- 可開關的即時透明球軌跡疊層：依擊球方向繪製青色／金色彗星尾跡、桌面彈跳漣漪與擊球標記，並與影片時間同步
- 播放器右上角的轉播風格計分板：顯示局數與當局比數，並可隱藏／顯示
- 影片下方的全部分局分段列：依各局時長比例排列，點選即可從該局開始播放
- 與篩選同步的時間軸：正手發球為藍條、反手發球為橘條，播放時有即時移動的播放頭，下方另有可點選回合標籤
- 各球員正手／反手發球次數與比例，以及各局摘要
- 回合列表與一鍵播放
- 可收合的比分校正面板，用來修正低信心比分並匯出更新後 JSON
