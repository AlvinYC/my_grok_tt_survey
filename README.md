# 桌球單場深度分析

這是一個零建置的靜態網站，用來瀏覽桌球單場的電腦視覺、骨架與語音辨識交叉分析結果。網站可直接部署到 GitHub Pages，並以手機優先、桌面也好用的介面，依局數、發球方、接發球方與發球方式篩選回合，再同步跳轉 YouTube 影片。

目前收錄比賽：

- `20261217-10`：Alvin/Howard VS Bruce/Ike（YouTube：`kNCGdS3Kb8I`，5 局、101 回合；V3 純視覺發球點偵測 + V3 通用正反手生物力學分類）

球員名稱只顯示 `Alvin`、`Howard`、`Bruce`、`Ike`。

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

若該場比賽有球軌跡資料，可另放 `data/<比賽代碼>-trajectories.json`，並在 `data/matches.json` 加上 `"trajectories": "./data/<比賽代碼>-trajectories.json"`。沒有軌跡檔的比賽會自動隱藏「球軌跡」開關，不影響原本的播放與篩選。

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
