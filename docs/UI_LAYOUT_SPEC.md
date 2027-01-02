# 桌球單場深度分析｜版面配置與記分板規格書（UI Layout Spec）

- 適用網站：https://alvinyc.github.io/my_grok_tt_survey/
- 依據版本：`AlvinYC/my_grok_tt_survey` 本次更新（頁尾新增「語音辨識標記」文字連結，連到相對路徑 `./asr/`。分析資料仍為 `20261224-01` 的 `serve_algo` `v4.1_universal_serve_v41_4corner_fhbh`：V4.1 單雙打通用防骨牌發球偵測 + V4.1 四角落通用物理正反手分類；109 回合：G1 26 / G2 20 / G3 19 / G4 24 / G5 20。資源參數 `?v=20261231b`）
- 線上 `index.html` 的資源版本參數與本次程式相同（`?v=20261231b`），線上 `trajectory.js` 以 `trajWidthScale`（預設 `0.30`）動態調整軌跡線寬
- 後續備忘（V4.2）：若未來球員發球後恢復極快、動作極緊湊，固定 `+0.35s` 發球後視窗仍可能吃到第三板回擊；V4.2 可改為動態接觸結束截斷，優先使用球軌跡第一次落點 `t_bounce_1`，缺值時再退回持拍手腕峰值速度的減速／反向幀。
- 撰寫日期：2026-12-31（台北時間）
- 原則：本文件所有數值、class、斷點、公式都直接取自目前程式原始碼；若日後修改程式，請同步更新本文件。

---

## 目錄

1. 檔案結構
2. 整體版面架構與 RWD 斷點
3. 記分板規格與寬度規定（重點）
4. 影片舞台與球軌跡透明 Canvas 疊層
5. 播放器工具列、分局分段列、回合資訊列與播放控制
6. 篩選條件
7. 回合時間軸與回合標籤
8. 發球統計摘要與各局摘要
9. 回合列表與比分校正
10. 頁首、頁尾與錯誤提示
11. 設計系統（Design Tokens）
12. 資料契約（Data Contracts）
13. 附錄：記分板寬度演進（PR #6、#7）
14. 語音辨識標註頁（`asr/`）

---

## 1. 檔案結構

| 檔案 | 用途 |
|---|---|
| `index.html` | 頁面結構（零建置靜態頁）。頁尾「語音辨識標記」連到 `./asr/` |
| `styles.css` | 全部樣式與 RWD |
| `asr/` | 語音辨識標註頁（相對路徑 `./asr/`，線上 `https://alvinyc.github.io/my_grok_tt_survey/asr/`）。首頁頁尾「語音辨識標記」連到此路徑；詳見第 14 節 |
| `app.js` | 資料載入、篩選、YouTube 播放器、計分板、時間軸、統計、列表、校正 |
| `trajectory.js` | 球軌跡與骨架透明 canvas 疊層，對外暴露 `window.TTTrajectory` |
| `data/matches.json` | 比賽清單（目前 3 場：`20261217-10`、`20261222-10`、`20261224-01`） |
| `data/<比賽代碼>.json` | 單場分析資料（目前 `20261217-10.json`、`20261222-10.json`、`20261224-01.json`） |
| `data/<比賽代碼>-trajectories.json` | 單場球軌跡資料（目前 `20261217-10-trajectories.json`、`20261222-10-trajectories.json`、`20261224-01-trajectories.json`） |
| `data/<比賽代碼>-skeletons.json` | 單場骨架疊層資料（目前 `20261217-10-skeletons.json`、`20261222-10-skeletons.json`、`20261224-01-skeletons.json`） |
| `scripts/detect_serves_v4.py` | V4.1 單雙打通用發球偵測 CLI（產生回合分析 JSON） |
| `scripts/classify_fhbh_v4.py` | V4.1 四角落通用物理正反手分類 CLI |
| `scripts/track_ball_trajectories.py` | 通用軌跡擷取 CLI（產生軌跡 JSON） |
| `favicon.svg`、`.nojekyll`、`README.md` | 圖示、停用 Jekyll、說明文件 |
| `asr/index.html`、`asr/styles.css`、`asr/app.js` | 語音辨識標註頁（獨立於首頁與分析頁；詳見第 14 節） |
| `asr/data/clips.json` | 標註片段清單（目前 1 部影片、53 則） |
| `asr/data/audio/<video_code>/*.mp3` | 各片段音檔（目前 `asr/data/audio/20261229-05/` 共 53 個） |

載入順序：`styles.css` → `trajectory.js` → `app.js`（`trajectory.js` 必須先於 `app.js`）。

---

## 2. 整體版面架構與 RWD 斷點

### 2.1 頁面寬度

- `.wrap`：`width: min(1120px, calc(100% - 24px))`、`margin: 0 auto` → 內容最大寬 **1120px**，兩側至少各留 12px。
- `html, body`：`max-width: 100%`、`overflow-x: hidden`，避免手機橫向捲動。
- `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`。
- `main.wrap`：`display: grid; gap: 16px; padding: 16px 0 32px`，子元素皆 `min-width: 0; max-width: 100%`。

### 2.2 由上到下的區塊順序

1. **頁首** `header.site-header`：左為品牌文字（eyebrow「桌球單場深度分析」、`h1#page-title` 比賽標題、`#match-meta` 比賽資訊），右為「選擇比賽」下拉選單 `#match-select`。
2. **篩選條件** `section.card.filter-card`：標題＋「符合條件：N 球」徽章、快速預設 chips、4 個下拉選單、重設按鈕。
3. **影片區** `section.player-section` > `.player-shell`（置中，`max-width: 860px`）：
   1. `.player-frame`：YouTube 播放器 `#yt-player` ＋ 軌跡 canvas `#traj-canvas` ＋ 計分板 `aside#scoreboard`
   2. `.player-toolbar`：「目前播放：第 N 局」＋「顯示骨架」多選上拉選單、「球軌跡 0.30」「隱藏落球點」「隱藏計分板」按鈕
   3. `.game-chapters`：全部分局分段列
   4. `#rally-banner`：目前選取回合資訊列
   5. `.player-controls`：上一球／重播此球／下一球
   6. `.player-note`：操作說明文字
4. **回合時間軸** `section.card.timeline-card`：標題列右側「回合條 0.4×」播放速度控制＋SVG 時間軸（含局區塊與回合條上方的標示列）＋橫向捲動回合標籤。
5. **發球統計摘要** `section.card`：各球員統計卡＋「各局摘要」卡片。
6. **回合列表** `section.card`：表格。
7. **比分校正（選用）** `details.card.calib-drawer`：預設收合。
8. **頁尾** `footer.site-footer`：資料來源說明 `#footer-note`，其下另有「語音辨識標記」文字連結 `p.footer-asr > a[href="./asr/"]`。

### 2.3 RWD 斷點

預設（手機優先）為單欄排列；三個斷點如下：

| 斷點 | 影響 |
|---|---|
| `max-width: 640px`（手機） | 記分板 `top/right: 8px`、`transform: scale(0.78)`、`max-width: calc(100% - 16px)`；記分板欄寬改 28px／32px；列內距 3px 6px、`column-gap: 5px`、`min-height: 24px`；字級：標題 10px、隊名 12px、局數 14px、比數 15px。`.player-toolbar` 改直向堆疊；骨架多選外層 `.skeleton-wrap`、軌跡寬度按鈕外層 `.traj-width-wrap` 與另外兩個開關按鈕 `flex: 1 1 0`、`min-width: 0`、內距 `6px 4px`、字級 12px、按鈕區間距 6px，讓 375–390px 寬度仍能顯示「顯示骨架」「球軌跡 0.30」「隱藏落球點」「隱藏計分板」（必要時換行，且「顯示骨架」緊接在軌跡寬度控制左側）；骨架與軌跡上拉面板寬 `min(196px, calc(100vw - 24px))`，向上展開且不造成橫向捲動；隱藏 `.game-chapters-hint` 與 `.game-chapter-range`；`.game-chapter` `min-height: 44px`；時間軸球數 `.timeline-rally-num` 字級 9px；回合時間軸標題列改為「回合時間軸」與右側「回合條 0.4×」同一列，圖例換到下一列，速度上拉面板寬 `min(228px, calc(100vw - 24px))` 且不造成橫向捲動。 |
| 基礎（< 760px） | 頁首單欄；`.filter-grid` 2 欄；統計卡與各局卡單欄；`.player-shell` 內距 12px。頁尾「語音辨識標記」維持 13px 文字連結。 |
| `min-width: 760px`（平板以上） | `.header-inner` 兩欄 `1fr minmax(300px, 420px)`（`align-items: end`）；`.filter-grid` 4 欄；`.stats-players` 2 欄；`.game-cards` 5 欄；`.player-shell` 內距 16px。 |
| `min-width: 980px`（桌機） | `.stats-players` 4 欄。 |

注意：記分板手機規則用的是 `max-width: 640px`，與版面斷點 760px 不同；641–759px 之間記分板仍是桌機樣式。

---

## 3. 記分板規格與寬度規定（重點）

### 3.1 定位與層級

- 元素：`aside.scoreboard#scoreboard`，放在 `.player-frame` 內、YouTube iframe 與軌跡 canvas 之上。
- `position: absolute; top: 10px; right: 10px;`（手機 ≤640px：`top: 8px; right: 8px`）。
- `z-index: 5`（軌跡 canvas 為 `z-index: 4`），因此記分板永遠蓋在軌跡線上方。
- `pointer-events: none`：不攔截 YouTube 播放器的點擊。
- `transform-origin: top right`：手機縮放時以右上角為基準，維持貼齊右上。
- 隱藏：加上 `.is-hidden` → `display: none`。

### 3.2 外觀結構

轉播風格深藍底＋金色邊框：

- 背景 `linear-gradient(180deg, #163056 0%, #0d1c36 100%)`，邊框 `1px solid #d4b15a`，`border-radius: 4px`，`overflow: hidden`。
- 陰影：`inset 0 1px 0 rgba(255,232,170,.28)`、`inset 0 -1px 0 rgba(0,0,0,.35)`、`0 8px 18px rgba(0,0,0,.35)`。
- 文字色 `#f4f7fb`。

由上到下、由左到右：

| 區塊 | 內容 | 樣式 |
|---|---|---|
| 標題列 `.scoreboard-header` | `{match_code} · 第 {N} 局`，例如「20261217-10 · 第 3 局」；`match_code` 缺時用比賽 `id` | 11px、粗體 700、字色 `#f3e2b0`、背景 `linear-gradient(180deg,#1d3d6b,#13284a)`、內距 `4px 8px 3px`、單行超長以 `…` 截斷 |
| 第 1 列 `.scoreboard-row#scoreboard-row-a` | 隊伍色塊（A 隊黃色 `#f0d000`，10×10px）＋ A 隊隊名 ＋ 發球點 | 列 `min-height: 28px`、內距 `4px 8px` |
| 第 2 列 `.scoreboard-row#scoreboard-row-b` | 隊伍色塊（B 隊淺藍 `#4fc3f7`）＋ B 隊隊名 ＋ 發球點 | 兩列之間 `1px` 淡白分隔線 |
| 局數欄 `.scoreboard-games` | 上 A 隊、下 B 隊已勝局數 | 欄寬 **34px**、深色底 `#081426`、白字 16px、粗體 800 |
| 比數欄 `.scoreboard-points` | 上 A 隊、下 B 隊當局小分 | 欄寬 **38px**、金色漸層 `#f3d56a → #e0b53a → #c99622`、深棕字 `#1a1408`、17px、粗體 800 |

- **隊名格式**：`team_a` / `team_b` 陣列以 `/` 連接後，再把 `/` 換成 ` / `（前後各一空白），例如「Alvin / Howard」「Bruce / Ike」。單打時陣列只有一人（`team_a.length === 1 && team_b.length === 1`），直接顯示該人名，例如「Alvin」「Ike」，不會出現尾隨 `/` 或 `undefined`。
- **隊名樣式**：13px、粗體 750、單行、超出以 `…` 截斷（`white-space: nowrap; overflow: hidden; text-overflow: ellipsis`）。
- **列內排列**：`grid-template-columns: 10px minmax(0, 1fr) 12px; column-gap: 6px`＝色塊 10px｜隊名（可伸縮）｜發球點槽 12px。

### 3.3 發球方指示

- 每列右側保留一個 7×7px 圓形發球點 `.scoreboard-serve`：`#ffe27a`，外圈 `0 0 0 2px rgba(255,226,122,.22)`。
- 預設 `visibility: hidden; opacity: 0`；發球方該列加上 `.is-active` → `visibility: visible; opacity: 1`。
- 判斷：`live.server` 屬於 `team_a` → 亮 A 列；屬於 `team_b` → 亮 B 列（`playerOnTeam`）。
- **關鍵規定**：未發球的一方發球點只是「隱藏但仍佔位」（`visibility`），不是移除（早期版本用 `hidden` 屬性會讓元素不佔空間，造成換發球時寬度跳動，已在 PR #6 修正）。

### 3.4 比分與局數的資料來源

- 當局小分 `scoreAtTime(t)`：找出 t 所在局；回合開始前或進行中顯示該回合 `score_before`；回合結束後顯示 `score_after`；該局最後一球之後沿用最後的 `score_after`。
- 已勝局數 `gamesWonAtTime(t)`：累計「之前各局」以及「當局已結束時的當局」的勝方；當局結束條件為 t ≥ 該局最後一球 `end_sec` 或 t ≥ `game.end_sec`。
- **無比分錨點**：純視覺單打（例如 `20261224-01`）的 `score_before`、`score_after`、`final_score_team_a`、`final_score_team_b`、`final_score_str`、`winner` 可能為 `null`。記分板局數欄與比數欄此時顯示 `—`，不顯示 `null`、`NaN` 或誤導的 `0`。回合資訊列、回合列表、各局摘要與比分校正同樣把缺值顯示為 `—`。
- 目前局 `gameAtTime(t)`：t 早於第一局開始 → 第一局；落在兩局之間 → 前一局；超過最後一局 → 最後一局。
- 標題列的局數同步顯示目前局。

### 3.5 自動適應寬度（Auto-Fit Width）規定

目前實作**完全以 CSS 內容寬度計算，沒有 JavaScript 測量、沒有 CSS 變數、沒有 `ch` 單位決定隊名寬度**。

| 選擇器 | 規則 | 作用 |
|---|---|---|
| `.scoreboard` | `width: max-content; max-width: calc(100% - 20px);` | 記分板寬度＝內容自然寬度，上限為播放器寬度減 20px |
| `.scoreboard-header` | `width: 0; min-width: 100%;` | 標題文字**不參與**寬度計算，只撐滿由下方內容決定的寬度；過長以 `…` 截斷 |
| `.scoreboard-body` | `display: grid; grid-template-columns: minmax(0, max-content) 34px 38px; width: max-content; max-width: 100%;` | 隊名欄依內容取最大寬；局數欄固定 34px、比數欄固定 38px |
| `.scoreboard-side` | `display: grid; min-width: 0;` | 兩列共用同一欄寬，因此隊名欄＝兩隊隊名中較寬者 |
| `.scoreboard-names` | `min-width: 0;`（無固定寬） | 隊名单行顯示，寬度由文字本身決定 |
| `.scoreboard-col span` | `min-width: 2ch; font-variant-numeric: tabular-nums; font-feature-settings: "tnum" 1;` | 數字使用等寬數字，個位數與兩位數不會改變欄寬 |

**寬度公式（桌機／平板，> 640px）**

記分板內容寬 ≈ 隊名欄寬 ＋ 固定附加寬度；固定附加寬度組成：

- 列左內距 8 ＋ 色塊 10 ＋ 間距 6 ＋ 間距 6 ＋ 發球點槽 12 ＋ 列右內距 8 ＝ **50px**
- 局數欄 **34px** ＋ 比數欄 **38px** ＝ **72px**
- 合計固定附加寬度 ＝ **122px**（不含左右各 1px 邊框）

**寬度公式（手機，≤ 640px）**

- 列左內距 6 ＋ 色塊 10 ＋ 間距 5 ＋ 間距 5 ＋ 發球點槽 12 ＋ 列右內距 6 ＝ **44px**
- 局數欄 **28px** ＋ 比數欄 **32px** ＝ **60px**
- 合計固定附加寬度 ＝ **104px**（不含邊框），之後整體再以 `scale(0.78)` 縮小顯示（視覺寬度 ≈ 版面寬度 × 0.78）。

因此：

```
記分板寬度 = min( 較寬隊伍的隊名文字寬 + 固定附加寬度 + 邊框 , 播放器寬度 - 邊距 )
隊名欄寬   = max(A 隊隊名寬, B 隊隊名寬)
```

- **最小寬度**：目前沒有設定 `min-width`，短隊名時記分板會自然變窄。
- **最大寬度**：桌機 `calc(100% - 20px)`、手機 `calc(100% - 16px)`；超過時隊名以 `…` 截斷（隊名欄 `minmax(0, max-content)` 允許縮小到 0）。
- 隊名寬度由實際字型渲染決定（字型堆疊見第 11 節），因此不同裝置的實際像素值可能略有差異，但同一場比賽在同一裝置上固定不變。

### 3.6 零抖動（Zero Jitter）規定

播放過程中記分板寬度必須保持不變，目前由以下機制保證：

1. **發球點保留槽位**：兩列的發球點都固定佔 12px 欄位，以 `visibility` 切換顯示，換發球不會改變寬度。
2. **固定數字欄寬**：局數欄、比數欄為固定 px 欄寬，且數字使用 tabular-nums，分數從 9 變 10 不會撐寬。
3. **隊名不變**：隊名只在載入比賽時寫入一次（`team_a`、`team_b`），播放中不會改變。
4. **標題不參與寬度**：標題列 `width: 0; min-width: 100%`，局數從 1 變到 10 或比賽代碼長度不同都不會影響寬度。
5. **隱藏／顯示**：隱藏使用 `display: none`，重新顯示時依相同內容重新排版，寬度一致。

### 3.7 換邊顯示規則

- 記分板**不隨換邊交換上下列**：A 隊（`team_a`）永遠在上列、B 隊（`team_b`）永遠在下列，與畫面左右位置無關。
- `app.js` 沒有讀取 `team_a_side`、`team_b_side`、`team_a_side_after_swap`、`mid_swap_sec` 來調整記分板列順序。
- 換邊資訊只出現在其他地方：回合資訊列在 `post_swap === true` 時加上「換邊後」；回合列表的發球方式欄加上「 · 換邊後」；各局摘要在有 `mid_swap_sec` 時顯示「5 分換邊 mm:ss」。

### 3.8 顯示／隱藏

- 按鈕 `#btn-scoreboard-toggle`（`.btn.btn-ghost.scoreboard-toggle`），位於播放器工具列右側。
- 預設顯示（`state.scoreboardVisible = true`）。
- 顯示中文字「隱藏計分板」、`aria-pressed="true"`；隱藏時文字「顯示計分板」、`aria-pressed="false"`。
- 按鈕樣式：`min-height: 36px; padding: 6px 12px; font-size: 13px`。

### 3.9 手機與桌機差異摘要

| 項目 | 桌機／平板（> 640px） | 手機（≤ 640px） |
|---|---|---|
| 位置 | `top: 10px; right: 10px` | `top: 8px; right: 8px` |
| 寬度 | `max-content`，上限 `100% - 20px` | `max-content`，上限 `100% - 16px` |
| 縮放 | 無 | `scale(0.78)`，原點右上 |
| 局數欄／比數欄 | 34px／38px | 28px／32px |
| 列內距／間距 | `4px 8px`／`6px` | `3px 6px`／`5px` |
| 列最小高度 | 28px | 24px |
| 字級（標題／隊名／局數／比數） | 11／13／16／17px | 10／12／14／15px |
| 固定附加寬度（不含邊框） | 122px | 104px |

---

## 4. 影片舞台與球軌跡透明 Canvas 疊層

### 4.1 影片容器

- `.player-shell`：`width: 100%; max-width: 860px; margin: 0 auto`，白底卡片、`border-radius: 16px`、內距 12px（≥760px 為 16px）、`overflow: visible`，讓軌跡寬度上拉面板可以浮出卡片。
- `.player-frame`：`position: relative; width: 100%; aspect-ratio: 16 / 9; background: #0b1220; border-radius: 12px; overflow: hidden`。
- `#yt-player` 與其 iframe：`position: absolute; inset: 0; width: 100%; height: 100%`。
- YouTube IFrame API 由 `https://www.youtube.com/iframe_api` 動態載入；建立播放器時 `width/height: "100%"`，`playerVars`：`playsinline: 1, rel: 0, modestbranding: 1, enablejsapi: 1, origin: window.location.origin`。
- 切換比賽時若播放器已就緒，使用 `loadVideoById`，並重新載入該場 `trajectories` 檔，讓軌跡疊層與編號落球點對應新比賽。軌跡載入完成後會重繪時間軸標示列，並載入該場 `localStorage` 手動標示。

### 4.2 Canvas 疊層

- `<canvas id="traj-canvas" class="traj-canvas" aria-hidden="true">`：`position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; z-index: 4`。
- 關閉或無資料時加 `.is-off` → `visibility: hidden`。
- **DPR 適配**：`dpr = clamp(window.devicePixelRatio, 1, 3)`；canvas 像素尺寸 ＝ `round(cssW × dpr) × round(cssH × dpr)`，繪圖座標以 `setTransform(dpr, 0, 0, dpr, 0, 0)` 換算成 CSS px。尺寸變化小於 0.5px 且 DPR 不變時不重設。
- **尺寸來源**：以 `.player-frame` 的 `getBoundingClientRect()` 為準。
- **重新計算時機**：`ResizeObserver` 觀察 `.player-frame`，另監聽 `window.resize`，每幀繪製前也會檢查。
- **座標**：軌跡點 x、y 為 0..1 正規化座標，繪製時 `x × cssW`、`y × cssH`，因此影片比例與尺寸改變時自動對齊。

### 4.3 時間同步與 60fps 插值

- 以 `requestAnimationFrame` 連續繪製（跟隨螢幕更新率，通常 60fps）。
- YouTube 時間最多每 `POLL_MS = 90` ms 讀取一次；兩次讀取之間以 `ytTime + 經過牆鐘時間 × 播放速率` 推估。
- 重新同步條件：強制同步、任一方非播放中、播放速率改變、播放狀態改變、或推估與實際差距 > `DRIFT_SEC = 0.12` 秒。
- 跳轉保護：跳轉後 1600 ms 內，若播放器回報時間與目標相差 > 1.25 秒，暫以跳轉目標時間為準。
- 軌跡點之間以 **Catmull-Rom 曲線**插值；相鄰點時間差 > `GAP_SEC = 0.35` 秒視為斷軌，不連線。
- 顯示範圍：`t0 - 0.02 ≤ t ≤ t1 + TRAIL_SEC`。

### 4.4 彗星拖尾

| 參數 | 值 |
|---|---|
| 拖尾長度 `TRAIL_SEC` | 0.6 秒 |
| 取樣步距 | 1/90 秒 |
| `L→R`（`dir = 1`） | 青色 `#38e8ff`，光暈 `rgba(56,232,255,.42)` |
| `R→L`（`dir = -1`） | 金黃色 `#ffd24c`，光暈 `rgba(255,210,76,.42)` |
| `trajWidthScale` | 預設 `0.30`；範圍 `0–1`，`1.00` 為導入 2/3 縮放前的原始線寬，`0.00` 隱藏軌跡 |
| 淡出係數 fade | `max(0, 1 - age / 0.6)`，fade ≤ 0.02 不畫 |

每一段拖尾由三層線組成（皆 `lineCap/lineJoin: round`）。繪製時 `scale = trajWidthScale`：

1. 外光暈：`lineWidth = width + 7.2 × scale`（預設約 2.16px），顏色 `rgba(rgb, 0.18 + fade × 0.34)`
2. 核心線：`width = (1.8 + fade × 5.4) × scale`（預設約 0.54–2.16px），顏色 `rgba(rgb, 0.42 + fade × 0.55)`
3. 內白芯：`lineWidth = max(1.2 × scale, width × 0.36)`，顏色 `rgba(255,255,255, 0.22 + fade × 0.62)`

球頭：半徑 `max(4.2, cssW × 0.0075) × scale`；徑向光暈半徑為球頭半徑 × 3.1（中心白 → 方向色 → 透明）；中心白點半徑 ＝ 球頭半徑 × 0.72。`trajWidthScale <= 0` 時完全不繪製拖尾、光暈與球頭。

### 4.5 落點波紋與擊球脈衝

**落點波紋（bounces）**
- 顯示 `MARKER_SEC = 0.6` 秒，顏色依該點方向（青／金）。
- `base = max(8, cssW × 0.014)`；外橢圓半徑 ＝ `base + age × max(22, cssW × 0.034)`，縱向半徑 × 0.62。
- 內橢圓：外半徑 × 0.62／× 0.38。
- 線寬 `2.4 × scale`（預設約 0.72px）；中心點半徑 `max(2.6, base × 0.3) × scale`。
- 波紋擴散半徑本身不乘 `scale`，只有線寬與中心點隨 `trajWidthScale` 改變。`trajWidthScale <= 0` 時不繪製落點波紋。

**擊球脈衝（hits）**
- 顯示 `HIT_SEC = 0.5` 秒。
- 脈衝係數 `pulse = 1 + sin(min(1, age / 0.18) × π) × 0.4`。
- 半徑 ＝ `max(8, cssW × 0.013) × pulse`（不乘 `scale`）。
- 外圈紅色 `rgba(255,92,92,…)`，線寬 `2.4 × scale`；內圈白色，半徑 × 0.55，線寬 `1.6 × scale`；中心白點半徑 `2.6 × scale`。`trajWidthScale <= 0` 時不繪製擊球脈衝。

**繪製順序**：落點波紋 → 彗星拖尾與球頭 → 擊球脈衝 → 預先標繪的編號落球點（畫在最上層，讓貼平白點與旁邊的順序數字在拖尾經過時仍清楚可讀）。

### 4.6 預先標繪編號落球點

每一回合的 `bounces: [[t, x, y, dir], ...]` 依時間排序；第 1 下落點標 `1`、第 2 下標 `2`，依此類推（單回合最多約 8 點）。觀看該回合時，所有貼平白點與旁邊的順序數字從開始觀看就全部畫上，並在整個落球點視窗內保持顯示，讓觀眾看到球軌跡依序朝 `1`、`2`、`3`…前進。

**顯示視窗（回合依 `t0` 排序）**

對回合 `i`：

```
BOUNCE_LINGER_SEC = 5.0
bounceStart(i)    = Math.max(i > 0 ? rallies[i - 1].t1 + TRAIL_SEC : 0, rallies[i].t0 - 2.0)
markerStart       = bounceStart(i)
lingerEnd         = (rallies[i].t1 || rallies[i].t0 || 0) + BOUNCE_LINGER_SEC
markerEnd         = i + 1 < rallies.length ? Math.min(lingerEnd, bounceStart(i + 1)) : lingerEnd
```

- 跳到發球前約 2 秒時，即使球尚未落地，也立刻顯示該回合全部編號落球點。
- `bounceStart(i)` 不會早於上一回合的 `t1 + TRAIL_SEC`，因此開始時間仍與先前預先標繪相同。
- 回合 `i`（有落球點時）的編號落球點顯示視窗為 `[bounceStart(i), min(t1(i) + 5.0, bounceStart(i + 1))]`；最後一回合為 `[bounceStart(i), t1(i) + 5.0]`。
- 計算下一輪截斷時刻時使用**緊鄰的下一回合 `i + 1`**，不論該回合是否有落球點。零落球回合（`bounces.length === 0`）仍會以自己的 `bounceStart(i + 1)` 截斷上一輪標記，因此例如 `20261222-10` 的無落球回合不會讓更早一輪的編號落球點整段卡住。
- 回合結束後最多再停留 `BOUNCE_LINGER_SEC = 5.0` 秒（`t1 + 5.0`）。若下一回合的 `bounceStart` 更早，則在該時刻提前結束。
- 顯示條件：`t >= markerStart && t < markerEnd`。當 `t >= win.end`（含超過 `t1 + 5.0`，或進入零落球回合且上一輪視窗已結束）時，`findBounceRallyIndex(t)` 回傳 `-1`，桌面清空。
- 球軌跡曲線本身仍只在 `[t0 - 0.02, t1 + TRAIL_SEC]` 繪製；只有編號落球點會在回合結束後最多再停留 5 秒。

**外觀**

- 座標：每一顆貼平白點都畫在正規化落點的精確位置 `(bx * cssW, by * cssH)`，不因重疊而把圓點本身推離落點。
- 水平半軸：`rx = Math.max(4.25, Math.min(6.25, overlay.cssW * 0.00675))` px（先前圓半徑 `clamp(cssW * 0.0135, 8.5, 12.5)` 所對應直徑的一半）。
- 透視貼平：以水平橢圓 `ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2)` 繪製，`ry = rx * 0.42`，讓圓點在側向俯視的球桌平面上呈現貼平、停在桌面的效果。
- 尚未到達（`t < bt`）：實心不透明白 `#ffffff`，並加清晰的深色接地陰影 `shadowColor: rgba(0, 0, 0, 0.45)`、`shadowBlur: 2.5`、`shadowOffsetY: 1`，讓實心白點在深藍桌面與亮反光上都立刻可辨。
- 已到達（`t >= bt`）：同樣實心不透明白 `#ffffff`，並保留同一組深色接地陰影；外加同一平面上的淡白光暈橢圓（半軸 `rx + 1.6`、`ry + 0.85`，描邊 `rgba(255, 255, 255, 0.55)`、`lineWidth: 1.1`）作為已到達提示；同時既有落點波紋在 `t >= bt` 播放。
- 順序數字：`1`、`2`、`3`… 寫在白點旁邊，不寫在點內。字型為緊湊粗體無襯線 `fontPx = Math.max(9.5, Math.min(12, Math.round(rx * 2.0)))`（約 10–12px）。尚未到達與已到達都用實心白 `#ffffff`；先以 `strokeStyle: rgba(11, 18, 32, 0.85)`、`lineWidth: 2.4`、`lineJoin: "round"` 描邊，再 `fillText`，讓數字在桌面任何位置都清楚，不必再加粗框或圓圈。

**進度提示（不隱藏任何點）**

- 尚未到達（`t < bt`）：實心不透明白點 `#ffffff`，旁邊數字 `#ffffff`。
- 已到達（`t >= bt`）：白點維持實心不透明白 `#ffffff` 並加貼平淡白光暈橢圓，旁邊數字維持 `#ffffff`。

**標籤避讓（圓點本身不位移）**

- 預設標籤錨點在白點右上側：`(x + rx + 4, y - ry - 2)`，`textAlign: "left"`、`textBaseline: "bottom"`。
- 若候選標籤與同一回合其他白點或已放置標籤重疊，依序測試右上、右下、左上、左下、正上、正下，取第一個不重疊的位置；若全部重疊，則取淨空最大的位置，並讓數字緊貼自己的白點。
- 候選位置也會避開畫布邊緣（距邊至少 1px）；圓點座標始終維持原始落點，不做推擠。

**獨立開關 `#btn-bounces-toggle`**

- 緊接在 `#traj-width-wrap`／`#btn-traj-toggle` 右側、`#btn-scoreboard-toggle` 左側。
- HTML 初始 `hidden`；軌跡資料載入且至少一個回合有 `bounces` 時顯示，沒有落球資料則隱藏。
- **預設開啟**：文字「隱藏落球點」、`aria-pressed="true"`；關閉後文字「顯示落球點」、`aria-pressed="false"`。
- 開啟樣式與球軌跡按鈕相同：背景 `#e8fbff`、邊框 `#1aa7c4`、字色 `#0b5f73`；關閉為中性 ghost 樣式。
- 球軌跡寬度 `trajWidthScale > 0` 時繪製彗星拖尾、球頭、落點波紋與擊球脈衝。
- `bouncesEnabled` 只控制預先標繪的貼平編號落球點，與軌跡寬度滑桿互相獨立。
- canvas 在 `(軌跡資料可用 && trajWidthScale > 0) || (落球資料可用 && bouncesEnabled) || (至少勾選一名骨架球員 && 目前比賽有 skeletons 路徑)` 時保持可見並跑 RAF；三者都關或沒有資料時才加 `.is-off` 並停止 RAF。骨架繪製不受軌跡寬度或落球點開關影響。
- `window.TTTrajectory` 對外方法：`setBouncesEnabled(bool)`、`isBouncesEnabled()`、`hasBounces()`、`bounceStart(index)`、`bounceMarkerWindow(index)`、`findBounceRallyIndex(t)`。

### 4.7 球軌跡寬度上拉滑桿

- 外層 `#traj-width-wrap.traj-width-wrap`：`position: relative`，HTML 初始 `hidden`。內含按鈕 `#btn-traj-toggle` 與上拉面板 `#traj-width-panel`。
- 按鈕位於「隱藏落球點」左側。載入軌跡檔後：至少一個回合有 `pts` → 可用。頁面載入預設 `trajWidthScale = 0.30`，按鈕文字「球軌跡 0.30」、`aria-pressed="true"`、`aria-expanded="false"`、`aria-controls="traj-width-panel"`、`aria-haspopup="dialog"`。
- 寬度大於 0 時按鈕文字為「球軌跡」加上兩位小數（例如「球軌跡 1.00」「球軌跡 0.30」）；`0` 時文字「球軌跡 關」、`aria-pressed="false"`。`aria-label` 同步為「球軌跡寬度 0.30」或「球軌跡寬度 0（隱藏）」。
- 比賽沒有 `trajectories` 欄位、載入失敗或全部回合都沒有點 → `#traj-width-wrap` 隱藏。
- 寬度大於 0 或面板開啟時按鈕樣式：背景 `#e8fbff`、邊框 `#1aa7c4`、字色 `#0b5f73`。
- 點擊按鈕切換上拉面板開／關。點擊面板與按鈕以外的區域，或按下 `Escape`，會關閉面板。
- 面板 `#traj-width-panel`：`position: absolute; bottom: calc(100% + 8px); left: 0; z-index: 40`，寬 `196px`、上限 `min(196px, calc(100vw - 24px))`，深色底 `#122033`、圓角 12px，向上浮在工具列與影片上方，不推動版面。`.player-shell`、`.player-toolbar`、`.player-toolbar-actions` 皆 `overflow: visible`，避免裁切。
- 面板內容：標題「軌跡寬度」、數值讀數 `#traj-width-value`（預設 `0.30`，或 `0（隱藏）`）、`<input type="range" id="traj-width-slider" min="0" max="1" step="0.01" value="0.30">`、底部 `0`／`1` 標籤。滑桿 `aria-valuemin="0"`、`aria-valuemax="1"`、`aria-valuenow`、`aria-valuetext`（0 時為「0（隱藏）」）。
- `input` 事件即時呼叫 `TTTrajectory.setWidthScale(value)`，同步更新拖尾線寬、光暈、球頭大小，以及波紋／擊球脈衝線寬。`trajWidthScale <= 0` 時略過全部軌跡繪製；若落球點開關仍開啟，編號落球點繼續顯示。
- 只把軌跡寬度調成 0 時，若落球點仍開啟，canvas 與 RAF 繼續運作。
- 球軌跡寬度為 0 且落球點也關閉，或沒有軌跡資料時，才停止動畫迴圈並清空／隱藏 canvas。
- 切換比賽時保留目前滑桿數值。
- `window.TTTrajectory` 對外方法：`setWidthScale(value)`、`getWidthScale()`、`setEnabled(bool)`（`false` 等同寬度 0；`true` 在目前寬度為 0 時回到 `0.30`）、`isEnabled()`。

### 4.8 骨架疊層與「顯示骨架」多選上拉選單

- 外層 `#skeleton-wrap.skeleton-wrap`：`position: relative`，HTML 初始 `hidden`。內含按鈕 `#btn-skeleton-toggle` 與上拉面板 `#skeleton-panel`。位於播放器工具列，緊接在 `#traj-width-wrap`／`#btn-traj-toggle` **左側**。由左到右為：「顯示骨架」、「球軌跡 0.30」、「隱藏落球點」、「隱藏計分板」。
- 按鈕高度／字級與軌跡寬度、落球點按鈕相同：`min-height: 36px; padding: 6px 12px; font-size: 13px`（≤640px 為內距 `6px 4px`、字級 12px）。
- 目前比賽在 `data/matches.json` 有 `skeletons` 路徑時顯示；沒有該欄位則隱藏並停用，不報錯。
- **每次重新整理與切換比賽預設不選任何球員**，不寫入 `localStorage`。0 人勾選時文字「顯示骨架」、`aria-pressed="false"`；至少一人勾選時 `aria-pressed="true"`。按鈕文字規則：0 人「顯示骨架」；1 人「骨架 <Name>」；2–3 人「骨架 (<N>)」；4 人全選「骨架 全部」。有勾選或選單開啟時樣式與其他工具列開關相同：背景 `#e8fbff`、邊框 `#1aa7c4`、字色 `#0b5f73`。
- 點擊按鈕開啟上拉多選選單，列出目前比賽骨架 JSON 的球員（`players`）。雙打為 4 人，單打為 2 人。JSON 尚未載入時先用該場 `team_a`＋`team_b` 名單，載入後改以 JSON `players` 為準。每列是核取方塊＋色票＋姓名，色票等於該球員骨架色：`players[0] #4ade80`、`players[1] #38bdf8`、`players[2] #fbbf24`、`players[3] #f472b6`。單打 `20261224-01` 只列出 Alvin（`#4ade80`）與 Ike（`#38bdf8`）。面板另有精簡「全選」「清除」按鈕。切換比賽時重設為 0 人勾選，並依新比賽重建球員清單。
- 面板視覺與球軌跡寬度上拉面板一致：`position: absolute; bottom: calc(100% + 8px); left: 0; z-index: 45`，寬 `196px`、上限 `min(196px, calc(100vw - 24px))`，深色底 `#122033`、圓角 12px，向上浮在工具列與影片上方。`.player-shell`、`.player-toolbar`、`.player-toolbar-actions` 皆 `overflow: visible`。桌機 1280×800 與手機 390×844 皆完整可見、不裁切、不造成橫向溢出。
- 點擊面板與按鈕以外區域、再次點擊按鈕、或按下 `Escape` 會關閉選單。勾選核取方塊或按「全選」「清除」不會關閉選單。選單不攔截影片播放、時間軸點擊或其他控制。
- 延遲載入：使用者第一次勾選任一球員（或開啟選單以讀取球員名單）時，才 `fetch` 目前比賽的 `data/<match>-skeletons.json`；成功後依比賽代碼快取。切換比賽會重設為 0 人勾選，並改列新比賽球員。載入失敗時 `console.warn`，疊層不畫骨架，不拋出未捕捉錯誤。缺少資料時不崩潰。
- 骨架畫在既有 `#traj-canvas` 上，時間來源與軌跡／落球點相同，皆為 `overlayTime()`。
- **時間同步**：只在 `findBounceRallyIndex(t) >= 0` 時繪製骨架，與該回合編號落球點使用同一套 `bounceMarkerWindow(index)`／`findBounceRallyIndex(t)`。顯示區間為 `[bounceStart(i), min(t1 + 5.0, bounceStart(i+1)))`（最後一回合結束於 `t1 + 5.0`），結束時刻不含在內，與落球點消失時刻相同。`findBounceRallyIndex(t) === -1` 時不畫任何骨架。隱藏落球點不會關閉骨架；軌跡寬度為 0 仍可畫骨架。
- 作用中的落球回合以軌跡 `id` 對上骨架回合 `id`；對不上時改找 `[win_start, win_end]` 包含目前時間的骨架回合。只畫目前勾選的球員。
- 骨架取樣 5.0 fps。渲染時（通常 60fps）對夾住目前時間的兩幀做關鍵點線性插值；最大間隔門檻 `0.28` 秒。任一夾住幀的關鍵點為 `[-1, -1]` 則不畫該點。間隔大於門檻、或時間落在該回合幀列之外超過 0.20 秒時不插值、不繪製。相鄰幀以球員索引 `p` 配對。
- 座標：JSON 內為 `scale`（目前 1000）正規化整數。畫布座標 `canvas_x = x / scale * cssW`、`canvas_y = y / scale * cssH`，與軌跡疊層使用的 CSS 像素座標系相同（canvas 已 `setTransform(dpr, …)`）。`x = -1, y = -1` 的關鍵點略過，碰到該點的骨頭也不畫。
- 骨頭：`(5,6) (5,7) (7,9) (6,8) (8,10) (11,12) (5,11) (6,12) (11,13) (13,15) (12,14) (14,16)`，頭部 `(0,1) (0,2) (1,3) (2,4)`。
- 顏色：每位球員用自己的骨架色畫骨頭與關節，取代舊版發球者／其他人配色。線寬隨 canvas 寬度適度縮放，避免蓋住球。
- 繪製順序：骨架先畫，再畫軌跡、擊球與編號落球點，讓球與落點維持在上層。
- `window.TTTrajectory` 對外方法：`setSkeletonMatch({ matchCode, url, players })`、`setSelectedSkeletonPlayers(list)`、`getSelectedSkeletonPlayers()`、`getSkeletonPlayers()`、`ensureSkeletonPlayersLoaded()`、`setSkeletonEnabled(bool)`、`isSkeletonEnabled()`、`hasSkeletons()`、`isSkeletonLoaded()`。

---

## 5. 播放器工具列、分局分段列、回合資訊列與播放控制

### 5.1 工具列 `.player-toolbar`

- `display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-top: 10px; overflow: visible`。
- 左側 `#chapter-now`：「目前播放：第 N 局」，13px、粗體 750、`--accent` 綠。
- 右側由左到右：「顯示骨架」多選上拉選單、「球軌跡 0.30」上拉寬度按鈕、「隱藏落球點」、「隱藏計分板」。
- ≤640px：改直向，按鈕區寬 100%，`.skeleton-wrap`、`.traj-width-wrap` 與兩個開關按鈕 `flex: 1 1 0`、`min-width: 0`、內距 `6px 4px`、字級 12px，間距 6px。若換行，「顯示骨架」仍緊接在軌跡寬度控制之前。骨架與軌跡上拉面板在 390×844 仍向上展開，且不造成水平溢出。

### 5.2 全部分局分段列 `.game-chapters`

- 外框：`margin-top: 8px; padding: 10px`、`border-radius: 12px`、背景 `#f7fafc`。
- 標題列：「全部分局分段列」＋提示「點選任一局即可從該局開始播放」（≤640px 隱藏提示）。
- 軌道：`display: flex; gap: 4px; min-height: 52px`。
- 每局按鈕 `.game-chapter`：`flex: 1 1 0`，`flex-grow = max(1, duration_sec)` → **寬度依各局時長比例**。
- 內容：`第 N 局` ＋ `mm:ss–mm:ss`（≤640px 隱藏時間範圍）。
- 目前局 `.is-active`：綠框＋內框、背景 `#eef8f3`。
- 進度填色 `.game-chapter-fill`：已播完 100%，進行中 `(t - start) / (end - start)`，顏色 `rgba(15,122,90,.16)`。
- 點選行為 `jumpToGame`：若局數篩選不是「全部」且不是該局，改為該局；跳到該局中符合篩選的第一球（沒有則該局第一球）的起播時間；抑制自動跟隨 900 ms。

### 5.3 回合資訊列 `#rally-banner`

格式：`第 G 局 · 第 R 球 · 發球 mm:ss · 起播 mm:ss · 發球方 → 接發球方 · 發球方式 · 比分前 → 比分後`，有 `turn` 時加 ` · 第 T 輪發球`，`post_swap === true` 時加 ` · 換邊後`。沒有符合回合時顯示「目前條件沒有符合的回合」。未選取前初始文字「尚未選取回合」。

### 5.4 播放控制 `.player-controls`

- `grid-template-columns: 1fr 1.2fr 1fr; gap: 8px; margin-top: 10px`。
- 「上一球」「重播此球」（`.btn-primary` 綠底白字）「下一球」。
- 上一球／下一球在篩選結果中移動；位於第一球時上一球停用、最後一球時下一球停用、未選取時重播停用（`opacity: .45`）。
- **上一球／下一球、回合標籤、回合列表與分局分段列**屬於一般導覽：一律以正常 `1.0×` 播放（`setPlaybackRate(1)`），並清除任何進行中的慢速鎖定。
- **重播此球**與點選回合條使用同一套慢速重播：跳到目前選取回合的起播時間，並以設定的 `barPlaybackRate` 慢速播放（預設 `0.40×`；設為 `1.00×` 時維持正常 `1×`）。重複按下會再次跳到該回合起播時間並重新鎖定慢速。播放離開該回合的 `endSec` 後，自動回到 `1×`。
- **起播時間** `getSeekSec`：優先 `yt_seek_sec`，其次 `yt_start_sec`，都沒有時用 `serve_sec`（或 `start_sec`）減 2 秒，且不小於 0。
- 跳轉後自動播放（`seekTo(sec, true)` ＋ `playVideo()`）。

### 5.5 播放跟隨

- 播放中每 180 ms 更新計分板、分段列、播放頭，並讓選取回合跟隨播放位置。同時檢查回合條慢速鎖定：若已離開該回合的慢速視窗，自動回到 `1×`。
- 目前回合 `rallyAtTime`：取 `t + 0.05 ≥ 起播時間` 的最後一球。
- 手動跳轉後 900 ms 內不自動跟隨。
- 若目前播放的回合不在篩選結果中，不改變選取。

---

## 6. 篩選條件

- 標題列：左「篩選條件」，右 `#match-count`「符合條件：N 球」（`--accent`、粗體 800、不換行）。
- 快速預設 `.preset-row`（可換行，間距 8px），chips 高 ≥40px、膠囊圓角 999px；啟用中 `.active` 為綠底淺綠。預設依目前比賽動態產生：
  - 一律包含「全部」
  - 若 Alvin 在本場且對隊有對手（例如 Bruce）：`Alvin 接 <opp1>`、`<opp1> 接 Alvin`、`Alvin 反手發球`
  - 否則：`<team_a[0]> 接 <team_b[0]>`、`<team_b[0]> 接 <team_a[0]>`、`<firstPlayerWithBH> 反手發球`
  - 最後一顆為 `第 <lastGameNum> 局`
  - `20261217-10` 選取時維持原本 5 顆：全部、Alvin 接 Bruce、Bruce 接 Alvin、Alvin 反手發球、第 5 局
  - `20261222-10` 選取時為：全部、Alvin 接 Bruce、Bruce 接 Alvin、Alvin 反手發球、第 3 局
  - `20261224-01` 選取時為：全部、Alvin 接 Ike、Ike 接 Alvin、Alvin 反手發球、第 5 局
- 下拉選單 `.filter-grid`：局數、發球方、接發球方、發球方式；< 760px 2 欄、≥ 760px 4 欄，間距 10px。選單高 ≥44px、字級 16px。
  - 局數：全部＋各局「第 N 局」
  - 發球方／接發球方：全部＋目前比賽球員。球員清單由 `[...(match.team_a || []), ...(match.team_b || [])]` 依序去重產生（`20261217-10`：Alvin、Howard、Bruce、Ike；`20261222-10`：Bruce、Vincent、Alvin、Eric；`20261224-01`：Alvin、Ike）
  - 發球方式：全部、正手發球、反手發球
- 「重設篩選」按鈕還原四項為全部。
- 以 `#match-select` 切換比賽時，四項篩選重設為全部，並重新載入計分板、分局分段列、球軌跡疊層與編號落球點。
- 篩選改變後重新渲染時間軸、標籤、統計、列表；若目前選取不在結果中，改選結果第一球（不自動跳轉）。

---

## 7. 回合時間軸與回合標籤

### 7.0 回合條播放速度控制

- 位置：回合時間軸標題列右側 `.bar-speed-wrap#bar-speed-wrap`，與「回合時間軸」標題、正手／反手圖例同一列對齊。`.timeline-card` 與標題列 `overflow: visible`，避免上拉面板被裁切。
- 觸發鈕 `#btn-bar-speed`：精簡顯示目前設定，預設「回合條 0.4×」；設為 `1` 時顯示「回合條 1.0×」。`aria-expanded`、`aria-controls="bar-speed-panel"`、`aria-haspopup="dialog"`、`aria-label` 例如「回合條播放速度 0.40」。
- 點擊按鈕開啟上拉速度面板 `#bar-speed-panel`，視覺樣式與球軌跡寬度上拉面板一致：深色底 `#122033`、圓角 12px、`z-index: 50`、向上展開。面板靠右對齊按鈕，寬 `228px`、上限 `min(228px, calc(100vw - 24px))`，桌機與 390×844 手機皆不裁切、不造成橫向溢出。
- 面板內容：
  - 標題「回合條播放速度」與即時讀數 `#bar-speed-value`，例如 `0.40×`；設為 `1` 時為 `1.00×（正常）`。
  - 滑桿 `#bar-speed-slider`：`min="0.25"`、`max="1.00"`、`step="0.05"`、預設 `0.40`。`aria-valuemin="0.25"`、`aria-valuemax="1.00"`、`aria-valuenow`、`aria-valuetext`。
  - 快速預設：`0.25×`、`0.4×`、`0.5×`、`0.75×`、`1×`；目前值相符的預設加上 `.is-active`。
- 點擊面板與按鈕以外區域、再次點擊觸發鈕、或按下 `Escape`，都會關閉面板。
- 調整速度時立即更新按鈕文字與讀數。若當下正在回合條或「重播此球」的慢速重播：新速度 `< 1` 會立刻套用到播放器；改成 `1.0` 則解除慢速鎖定並回到 `1×`。
- 切換比賽時保留使用者選擇的 `barPlaybackRate`（預設仍為 `0.40`），但會清除慢速鎖定並回到 `1×`。
- 狀態檢查：`document.documentElement` 提供 `data-bar-playback-rate`、`data-requested-playback-rate`、`data-slow-mo-armed`；鎖定中另有 `data-slow-mo-rally-id`、`data-slow-mo-start-sec`、`data-slow-mo-end-sec`。`window.__ttApp` 提供 `getBarPlaybackRate()`、`setBarPlaybackRate()`、`getRequestedPlaybackRate()`、`getPlayerPlaybackRate()`、`getSlowMoLock()`、`getRallySlowMoWindow(rallyId)`。

### 7.1 SVG 時間軸 `#timeline-svg`

- 外框 `.timeline-svg-wrap`：可橫向捲動、`overflow-y: hidden`、背景 `#f7fafc`、圓角 12px、`padding-bottom: 2px`，避免球數標籤被底邊或橫向捲軸裁切。
- 高度固定 **154px**（原 124px，上方加高以容納標示列：最長向下箭頭 26px，加上播放頭讀數與少量頂部留白，避免裁切）。
- 由上到下垂直幾何：
  - 播放頭時間讀數：y 2、高 13
  - **標示列**：箭頭／空心圓的共同水平基線 `y = 44`；最長箭頭向上長到 `y = 18`（26px）。基線緊貼局區塊與回合條上方。
  - 播放頭倒三角：y 46 → 54，尖端對準局區塊上緣
  - 各局底帶：y 54、高 16
  - 基準軌道：y 92、高 6
  - 回合條中心：y 95（一般高 26、選取高 34）
  - 球數標籤基線：y 128
- 寬度：未篩選時 ＝ `max(容器寬, 32 + 回合數 × 14)`；任一篩選啟用時先取 `max(容器寬, 32 + 回合數 × 18)`，再依相鄰符合回合的最短時間差加寬，使相鄰球數中心距至少 16px（容器寬 ≤420px 時 15px）：`neededInner = minLabelGapPx × span / minConsecutiveGapSec`，最終寬度 ＝ `max(前述寬度, ceil(padX × 2 + neededInner))`。容器寬至少 280px。這樣 Alvin 連續兩次發球、或 Vincent 連續發球時，序號仍可分開閱讀。
- 左右留白 `padX = 18`，讓最左 `1` 與最右 `101`／`63` 等標籤不會貼齊 SVG 邊緣。
- 時間範圍：
  - 篩選特定局：該局 `start_sec`～`end_sec`
  - 全部：符合回合最早 `start_sec` 前 8 秒～最晚 `end_sec` 後 8 秒（限制在 0～影片長度）
- 全部局時畫各局底帶：y 54、高 16，奇數局 `#e7eef5`、偶數局 `#dce6ef`；帶寬 ≥52px 顯示「第N局」，≥28px 顯示「GN」。局名基線 y 66。
- 基準軌道：y 92、高 6、`#cfd9e3`。
- 每球一條直條：正手發球 `#1d6fe8`、反手發球 `#e86a17`；一般寬 5、高 26；選取中寬 8、高 34 並加 `#14202b` 2px 外框。直條垂直中心 y 95。時間軸只繪製目前篩選結果中的回合，不符合的回合不會以淡化方式留在軸上。
- 球數標籤 `.timeline-rally-num`：SVG `<text>`，放在對應直條正下方，`text-anchor: middle`、基線 `y = 128`、字重 700、填色 `#3d4d5c`、`font-variant-numeric: tabular-nums`、`pointer-events: none`、`user-select: none`。桌機字級 **10px**；容器寬 ≤420px 或視窗 ≤640px 時為 **9px**。標籤水平位置預設對齊直條中心 `cx`，再以 `clampTimelineLabelX` 限制在 `[half+2, width-half-2]`，避免左右裁切。點擊仍由 SVG 依最近直條選取回合，標籤本身不攔截點擊。
- 未篩選模式（`state.game === "ALL" && state.server === "ALL" && state.receiver === "ALL" && state.type === "ALL"`）：
  - 全場回合依 `data.rallies` 順序給 1-based 全場序號 `1…N`（`20261217-10` 為 `1…101`，`20261222-10` 為 `1…63`，`20261224-01` 為 `1…109`）。
  - 只在兩種直條下方顯示該全場序號：每一局的第一球（`rally_in_game === 1`），以及最後一局的最後一球（全場最後一筆）。若最後一局只有一球，該球只顯示一次。
  - 其餘直條不加球數。例如 `20261217-10`：G1 第一球 `1`、G2 第一球 `25`、G3 第一球 `44`、G4 第一球 `64`、G5 第一球 `86`、最後一球 `101`；`20261222-10`：G1 第一球 `1`、G2 第一球 `27`、G3 第一球 `48`、最後一球 `63`；`20261224-01`：G1 第一球 `1`、G2 第一球 `27`、G3 第一球 `47`、G4 第一球 `66`、G5 第一球 `90`、最後一球 `109`。
- 篩選模式（局數、發球方、接發球方、發球方式任一項不是「全部」）：
  - 每一顆目前畫出的符合條件直條下方，依時間順序標 1-based 篩選序號 `1, 2, 3, …, K`。
  - 例如 `20261217-10` 篩選 Alvin 發球 → `1…28`；篩選第 2 局 → `1…19`。`20261222-10` 篩選 Vincent 發球 → `1…12`；再加反手發球 → 3 顆橘色直條標 `1, 2, 3`。
- 紅色播放頭：`#e23d3d` 2px 直線（y 16 到底部上方 8px）、倒三角（y 46 到局區塊上緣 y 54）、上方 38×13 紅色時間讀數（白字 10px，y 2）；播放時間超出範圍時隱藏。播放頭可穿過標示列與球數標籤，但不改變標示或標籤內容。`pointer-events: none`。
- 點擊／觸控回合條（藍橘條），或按下「重播此球」：選取對應回合（重播此球則沿用目前選取回合），跳到該回合既有起播時間，並啟動該回合的慢速重播。兩者共用同一套 `armSlowMoForRally`＋`seekToRally` 流程。
  - 若 `barPlaybackRate < 1`（預設 `0.40`），呼叫 `ytPlayer.setPlaybackRate(barPlaybackRate)`，並在可用時呼叫 `window.TTTrajectory.notifyPlayer()`，讓軌跡時鐘立刻跟上新速度。`setPlaybackRate` 包在 `try/catch`，直接傳入設定值（例如 `0.4`）；即使 `getAvailablePlaybackRates` 未列出該值，仍直接傳入，由播放器自行夾限。
  - 若 `barPlaybackRate >= 1`（`1.0`），以正常 `1.0×` 播放，不進入慢速。
  - 重複點同一條回合條、改點另一條、或重複按「重播此球」：都會重新跳到該回合起播時間，並重新鎖定該回合的慢速重播，方便反覆細看同一回合。
  - 慢速結束時間 `endSec`：若軌跡資料 `window.TTTrajectory.getRallies()` 能以回合 id 或最接近的 `t0` 對上，且 `t1 > t0`，則用 `t1 + 0.8`；若有下一回合，再上限為 `nextRallyStart - 0.3`，讓最後一擊與球的飛行仍以慢速看完。若軌跡 `t1` 缺失或長度為 0：有下一回合時用 `Math.min(nextRallyStart - 0.5, rallyStart + 8.0)`，最後一回合用 `rallyStart + 8.0`。
  - 播放頭輪詢時：若 `currentTime >= endSec`，或 `currentTime < startSec - 2.0`（使用者拖離該回合），解除慢速鎖定並恢復 `1×`。
  - YouTube 在 seek 後可能從緩衝切到播放並重設速度；若仍在 `[startSec - 2.0, endSec)` 內進入播放狀態，會重新套用 `barPlaybackRate`。
- 選取回合會自動捲到容器中央。
- 視窗縮放後 120 ms 重新繪製。
- 圖例：「正手發球」藍點、「反手發球」橘點。

### 7.1.1 標示列：自動金箭頭與手動紅箭頭

- 位置：`#timeline-svg` 內、局區塊與回合條（藍橘條）正上方的獨立標示列。每一顆目前畫出的回合條，標示水平對齊該直條中心 `x`。
- 所有向下箭頭的箭頭尖端都落在同一條水平基線 `y = 44`，三種長度由基線向上生長，方便直接比較：
  - 第 1 級（`0.3cm`）：總高 `11px`
  - 第 2 級（`0.5cm`）：總高 `19px`
  - 第 3 級（`0.7cm`）：總高 `26px`
- 落球次數來源：`window.TTTrajectory.getRallies()` 各回合的 `bounces.length`。以 `state.data.rallies` 的 `rally_id` 對軌跡 `id`（或 `rally_id`）；若 id 對不上，才用 `start_sec` 與軌跡 `t0` 的時間差備援，且距離須 ≤ 2 秒。軌跡尚未載入、沒有對應回合或沒有 `bounces` 時，落球次數視為 0。
- 軌跡檔非同步載入：初次 `render(false)` 之後才完成 `loadTrajectories(entry)`。載入完成（成功或失敗）後會再繪一次時間軸，因此重新整理或切換比賽後，自動金箭頭會立刻出現。
- **自動標示**（金色 `#fbbf24`，向下箭頭 `↓`）：
  - `bounces >= 8` → 第 3 級 `26px`／`0.7cm`
  - `6 <= bounces <= 7` → 第 2 級 `19px`／`0.5cm`
  - `4 <= bounces <= 5` → 第 1 級 `11px`／`0.3cm`
  - `bounces < 4` → 不畫自動箭頭；若也未手動標示，改畫空心圓
- **手動標示**（同一基線）：
  - 預設（未手動標示且落球 `< 4`）：小空心圓 `○`，`r="2.6"`、`fill="none"`、描邊 `rgba(148, 163, 184, 0.75)`，hover／focus 時加深。
  - 點擊空心圓，或點擊既有金色自動箭頭：開啟該回合手動標示，改畫紅色 `#ef4444`、高 `26px`（`0.7cm`，與第 3 級同長）向下箭頭。
  - 再點一次紅色箭頭：關閉手動標示。若該回合落球 `>= 4`，恢復金色自動箭頭；否則恢復空心圓。
- 互動：每個標示包在可點擊 SVG `g.timeline-highlight` 內，並加上透明 hit rect（`fill="transparent"`、`cursor: pointer`），方便桌機與手機 `390×844` 單局篩選時點擊。點擊標示會 `stopPropagation()`，只切換標示，不會觸發回合條慢速跳轉。
- 無障礙：`role="button"`、`tabindex="0"`、`aria-pressed`、`<title>` 與 `aria-label`（含局內球序、落球次數、是否已手動標示）。`Enter`／空白鍵也可切換。
- **保存**：依比賽寫入 `localStorage`，鍵名 `tt_manual_highlights_v1:<matchId>`，值為回合 id 的 JSON 陣列；讀寫包在 `try/catch`。切換比賽載入該場已存手動標示；重新整理頁面後仍保留。
- 控制列**不新增**匯出鈕或其他按鈕。跨裝置匯出／同步列為後續迭代，本次只把這個待處理問題記在本規格中。

### 7.2 回合標籤 `#rally-chips`

- 橫向捲動，間距 8px。
- 每顆：色點（正手藍／反手橘）＋ `G{局} #{局內球序} {起播 mm:ss}`。
- 點選即選取並跳轉；選取中的標籤自動捲到中央。

---

## 8. 發球統計摘要與各局摘要

### 8.1 球員統計卡 `.stats-players`

- 欄數：< 760px 1 欄、≥ 760px 2 欄、≥ 980px 4 欄，間距 10px。單打 2 人時 `#stats-players` 帶 `data-players="2"`，≥ 980px 改為 2 欄，避免兩張卡被拉成四欄寬度。
- 依目前比賽球員清單順序顯示統計卡（雙打通常 4 張，單打 2 張）。`20261217-10` 為 Alvin、Howard、Bruce、Ike；`20261222-10` 為 Bruce、Vincent、Alvin、Eric；`20261224-01` 為 Alvin、Ike。
- 每張卡：球員名、「發球 N 次」、正手列（藍條）、反手列（橘條），格式「次數（比例%）」。
- 長條列 `grid-template-columns: 72px 1fr auto`，長條高 10px、膠囊圓角。
- 資料來源：四項篩選皆為「全部」時用 `summary.serve_stats_by_player`；只要有任一篩選，就以篩選結果重新計算。

### 8.2 各局摘要 `.game-cards`

- ≥ 760px 5 欄，以下單欄。
- 每局卡：「第 N 局」、最終比分（1.2rem 粗體）、「勝方 勝」、「N 回合 · mm:ss–mm:ss」，有 `mid_swap_sec` 時加「5 分換邊 mm:ss(.d)」。`final_score_str` 或 `winner` 為 `null` 時該列顯示 `—`。

---

## 9. 回合列表與比分校正

### 9.1 回合列表

- `.table-wrap`：`max-height: min(70vh, 640px)`，可雙向捲動。
- 欄位：局數、球序、時間、發球方、接發球方、發球方式、比分、播放。
- 時間欄顯示 `serve_time_str`，沒有時用 `yt_time_str`。
- 發球方式欄在 `post_swap === true` 時加「 · 換邊後」。
- 比分欄：`score_before → score_after`；缺值時顯示 `— → —`。
- 選取列 `tr.selected` 背景 `#eef6ff`；點列或「播放」按鈕即選取並跳轉。
- 無結果時顯示一列「目前條件沒有符合的回合」。
- 儲存格 `white-space: nowrap`。

### 9.2 比分校正（選用）

- `<details>` 預設收合，標題「比分校正（選用）」。
- 顯示目前選取回合、推論比分、得分方、信心。
- 按鈕：「得分方改為 A 隊」「得分方改為 B 隊」「匯出更新後 JSON」「還原原始比分」。
- 修改後重算該局所有回合 `score_before/score_after` 與最終比分，並標記 `score_source = "manual_override"`、`score_confidence = "high"`。
- 匯出檔名 `{match_code}-calibrated.json`；只改瀏覽器暫存，不覆寫網站原始檔。

---

## 10. 頁首、頁尾與錯誤提示

- 頁首：白底、下框線、`padding: 16px 0 18px`；eyebrow 12px 綠色大寫間距；`h1` 字級 `clamp(1.25rem, 4vw, 1.7rem)`。
- 比賽資訊列格式：`雙打或單打 · N 局 · N 回合 · 片長 · A隊 VS B隊 · 演算法名稱`，以「 · 」分隔。`match_type === "doubles"` 顯示「雙打」，`match_type === "singles"` 顯示「單打」。
- 演算法名稱對照：
  - `v4.1_universal_serve_v41_4corner_fhbh` → 「V4.1 單雙打通用防骨牌發球偵測 + V4.1 四角落通用物理正反手分類」
  - `v4.1_universal_serve_v4_physics_fhbh` → 「V4.1 單雙打通用防骨牌發球偵測 + V4 手臂與轉腰物理正反手分類」
  - `v4_ball_verified_deuce_v4_physics_fhbh` → 「V4 球軌跡驗證＋單局 Deuce 轉折點偵測 + V4 手臂與轉腰物理正反手分類」
  - `v4_ball_verified_deuce_v3_universal_fhbh` → 「V4 球軌跡驗證＋單局 Deuce 轉折點偵測 + V3 通用正反手生物力學分類」
  - `v3_pure_vision_serve_v3_universal_fhbh` → 「V3 純視覺發球點偵測 + V3 通用正反手生物力學分類」
  - `v3_pure_vision_serve_v2_skeleton_fhbh` → 「V3 純視覺發球點偵測 + V2 骨架正反手分類」
  - `v2_pure_skeleton` → 「V2 純骨架發球分析」
- 頁尾 `#footer-note`：「資料來源為電腦視覺、骨架與語音辨識交叉分析結果。球員名稱僅顯示 {目前比賽球員，以頓號分隔}。」例如 `20261217-10` 為「Alvin、Howard、Bruce、Ike」，`20261222-10` 為「Bruce、Vincent、Alvin、Eric」，`20261224-01` 為「Alvin、Ike」。`app.js` 只改寫 `#footer-note` 的文字，不碰下方連結。
- 頁尾「語音辨識標記」：`p.footer-asr` 內的純文字連結 `<a href="./asr/">語音辨識標記</a>`。`.site-footer` 為 `padding: 8px 0 28px`、字色 `--muted`、字級 13px；`.footer-asr` 為 `margin: 6px 0 0`。連結維持 `--muted`、底線、`text-underline-offset: 2px`；hover 與 `:focus-visible` 改為 `--accent`。手機與桌機同一樣式，不另做按鈕或獨立斷點。
- 載入失敗：在 `main` 前插入 `.error-banner`（背景 `#fdecea`、字色 `--danger`）。

---

## 11. 設計系統（Design Tokens）

### 11.1 CSS 變數（`:root`）

| 變數 | 值 | 用途 |
|---|---|---|
| `--bg` | `#eef3f7` | 頁面背景 |
| `--surface` | `#ffffff` | 卡片、頁首 |
| `--ink` | `#14202b` | 主要文字 |
| `--muted` | `#5c6b78` | 次要文字 |
| `--line` | `#d5dee6` | 一般框線 |
| `--line-strong` | `#b7c4d0` | 按鈕、選單框線 |
| `--fh` / `--fh-soft` | `#1d6fe8` / `#dbe8fb` | 正手發球 |
| `--bh` / `--bh-soft` | `#e86a17` / `#fde6d4` | 反手發球 |
| `--accent` / `--accent-soft` | `#0f7a5a` / `#d8f0e6` | 主色、啟用狀態 |
| `--danger` | `#b42318` | 錯誤 |
| `--shadow` | `0 10px 30px rgba(20,32,43,.08)` | 卡片陰影 |
| `--radius` | `16px` | 卡片圓角 |
| `--tap` | `44px` | 最小觸控高度 |

### 11.2 字型與元件

- 字型：`"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`；`line-height: 1.5`。
- `.card`：白底、1px `--line` 框、圓角 16px、陰影、內距 16px。
- `.btn`：最小高 44px、圓角 12px、內距 `8px 14px`、15px、粗體 650。
- 記分板專用色：見第 3.2 節；軌跡專用色：見第 4.4、4.5 節。

### 11.3 資源快取參數

- `styles.css?v=20261231b`、`trajectory.js?v=20261231b`、`app.js?v=20261231b`。
- JSON 皆以 `fetch(path, { cache: "no-store" })` 讀取。
- 修改前端樣式或腳本時應同步更新 `?v=` 參數，避免手機瀏覽器沿用舊快取。

---

## 12. 資料契約（Data Contracts）

### 12.1 `data/matches.json`（陣列）

| 欄位 | 說明 |
|---|---|
| `id` | 比賽代碼 |
| `file` | 分析 JSON 路徑（相對路徑） |
| `trajectories` | 軌跡 JSON 路徑（選填；沒有則不顯示軌跡開關） |
| `skeletons` | 骨架 JSON 路徑（選填；沒有則隱藏或停用「顯示骨架」多選選單，不報錯）。目前 `20261217-10` 為 `data/20261217-10-skeletons.json`，`20261222-10` 為 `data/20261222-10-skeletons.json`，`20261224-01` 為 `data/20261224-01-skeletons.json` |
| `title` | 選單與標題文字 |
| `video_id` | YouTube 影片 ID |
| `match_type` | `doubles` 顯示「雙打」；`singles` 顯示「單打」 |
| `duration_str` | 片長 |
| `team_a` / `team_b` | 隊伍成員陣列；前端依此產生球員清單、統計卡、篩選選單與頁尾。雙打各 2 人，單打各 1 人 |

目前陣列含三筆：`20261217-10`（Alvin/Howard VS Bruce/Ike，雙打）、`20261222-10`（Bruce/Vincent VS Alvin/Eric，雙打）與 `20261224-01`（Alvin VS Ike，單打）。

### 12.2 `data/<比賽代碼>.json`

- 頂層：`match_code, video_id, video_url, title, serve_algo, match_type, duration_sec, duration_str, team_a, team_b, summary, games, rallies, asr_score_anchors`。
- `games[]` 前端使用：`game_num, start_sec, end_sec, duration_sec, mid_swap_sec, n_rallies, final_score_team_a, final_score_team_b, final_score_str, winner`。
- `rallies[]` 前端使用：`rally_id, game_num, rally_in_game, turn, post_swap, start_sec, end_sec, yt_seek_sec, yt_start_sec, yt_time_str, serve_time_str, server, receiver, serve_type, score_before, score_after, point_winner, score_confidence`。
- 最少必要：`video_id`、`games`、`rallies`。

### 12.3 `data/<比賽代碼>-trajectories.json`

- 頂層：`match_code, version, video_width, video_height, fps, summary, rallies`。
- `rallies[]`：`id, g, t0, t1, shots, direct_pct, pts, bounces, hits`。
- `pts[]`：`[t, x, y, dir, observed]`，共 5 欄；`dir`：`1` ＝ L→R（青）、`-1` ＝ R→L（金）；`observed`：`1` 直接偵測、`0` 補間（前端目前不區分繪製）。
- `bounces[]`：`[t, x, y, dir]`。
- `hits[]`：`[t, x, y]`。
- x、y 為 0..1 正規化座標，t 為影片秒數。
- 目前 `20261217-10`：101 回合中 95 回合有軌跡，無軌跡回合為 R30、R34、R48、R69、R76、R97。
- 目前 `20261222-10`：62 回合中 56 回合有軌跡，無軌跡回合為 R1、R5、R11、R33、R51、R60。
- 目前 `20261224-01`：109 回合中 80 回合有軌跡。自動金箭頭：4–5 落球 20 回合、6–7 落球 9 回合、`>=8` 落球 2 回合（Rally 73，9 次落球；Rally 96，10 次落球）。

### 12.4 `data/<比賽代碼>-skeletons.json`

- 頂層：`match_code, version, video_width, video_height, scale, fps, keypoint_format, missing_keypoint, players, person_format, rallies`。
- `version` 目前為 `2`；`keypoint_format` 為 `coco17`；`missing_keypoint` 為 `[-1, -1]`；`scale` 目前為 `1000`；`fps` 為 `5.0`（約每 0.200 秒一幀，最大間隔 0.201 秒）。
- `players`：該場球員姓名。雙打 4 人：`20261217-10` 為 `["Alvin", "Howard", "Bruce", "Ike"]`；`20261222-10` 為 `["Bruce", "Vincent", "Alvin", "Eric"]`。單打 2 人：`20261224-01` 為 `["Alvin", "Ike"]`。
- `person_format`：`"[p, x0, y0, ..., x16, y16]"`。
- `rallies[]` 依 `id` 排序，只含有落球點的回合：`id, g, t0, t1, win_start, win_end, frames`。`id` 與軌跡檔 `rallies[].id` 相同。`win_start`／`win_end` 等於該回合編號落球點視窗 `[bounceStart(i), min(t1 + 5.0, bounceStart(i + 1))]`（最後一回合為 `t1 + 5.0`）。
- `frames[]`：`[t, [Person, ...]]`。`t` 為影片秒數（三位小數），同一回合內依 `t` 排序。幀大約從 `win_start + 0.03` 秒到 `win_end`（誤差 0.2 秒內）。每幀最多 4 人，同一 `p` 最多一筆。
- `Person`：長度 35 的整數陣列 `[p, x0, y0, x1, y1, ..., x16, y16]`。`p` 為頂層 `players` 的索引（雙打 0..3，單打 0..1），**不是**舊版發球旗標。關鍵點 `k` 的座標在索引 `1+2k`（x）與 `2+2k`（y）。
- 畫布換算：`canvas_x = x / scale * canvas.width`，`canvas_y = y / scale * canvas.height`。信心低於 0.25 的點存成 `x = -1, y = -1`。
- COCO-17 順序：0 鼻、1 左眼、2 右眼、3 左耳、4 右耳、5 左肩、6 右肩、7 左肘、8 右肘、9 左腕、10 右腕、11 左髖、12 右髖、13 左膝、14 右膝、15 左踝、16 右踝。
- 目前 `20261217-10`：95 個有落球視窗的回合、4085 幀、5.0 fps、球員人次 Alvin 3607／Howard 3577／Bruce 3447／Ike 3743、約 1969 KB。
- 目前 `20261222-10`：52 個有落球視窗的回合、2142 幀、5.0 fps、球員人次 Bruce 1852／Vincent 1928／Alvin 1961／Eric 2031、約 1064 KB。
- 目前 `20261224-01`：76 個有落球視窗的回合、3246 幀、5.0 fps、球員人次 Alvin 2957／Ike 2900、約 833 KB。

---

## 13. 附錄：記分板寬度演進（PR #6、#7）

| 版本 | 寬度規則 | 問題／改善 |
|---|---|---|
| PR #2 初版 | `min-width: 196px; max-width: min(268px, 100% - 20px)`；發球點用 `hidden` 屬性 | 換發球時發球點出現／消失會改變寬度 |
| PR #6 | 桌機固定 `228px`、手機固定 `196px`；發球點改保留槽位並以 `visibility` 切換；列改 grid；數字欄 tabular-nums | 寬度穩定，但固定寬度不會隨隊名長短調整 |
| PR #7（現行） | `width: max-content`，上限桌機 `100% - 20px`、手機 `100% - 16px`；標題 `width: 0; min-width: 100%`；隊名欄 `minmax(0, max-content)` | 寬度依兩隊中較長隊名自動決定，同時保留零抖動 |

---

## 14. 語音辨識標註頁（`asr/`）

- 網址：`https://alvinyc.github.io/my_grok_tt_survey/asr/`（本機預覽為 `/asr/`）。
- 進入點：首頁頁尾 `p.footer-asr` 內的純文字連結 `<a href="./asr/">語音辨識標記</a>`（見第 10 節）。本頁不修改 `index.html`、`styles.css`、`app.js`、`trajectory.js` 或分析用 `data/`。
- 資源：`asr/styles.css?v=20270102d`、`asr/player.js?v=20270102d`、`asr/waveform.js?v=20270102d`、`asr/app.js?v=20270102d`；解鎖後才以 `fetch("./data/clips.json?v=20270102d", { cache: "no-store" })` 與 `fetch("./data/speakers.json?v=20270102d", { cache: "no-store" })` 讀取片段清單與說話者名單。音檔路徑取自 clips 的 `audio` 欄（相對 `asr/`），並加上同一 `?v=20270102d`。
- `clips.json` 目前為 `schema_version: 3`。`asr_runs` 列出辨識批次；目前只有 `asr-v1`（faster-whisper medium、共用 VAD）。片段完整 id 為 `asr-v1/20261229-05_0001`，批次內 `clip_id` 仍是 `20261229-05_0001`。`gold_boxes` 是依絕對時間保存的金標音框，目前為空。每則可有 `segments: [{ id, start, end, source, draft_text, avg_logprob, no_speech_prob }]`，`start`／`end` 是相對該則音檔起點的秒數。`asr/data/speakers.json` 提供 47 人名單、別名、各影片球員，以及特殊值「未知」「多人」。`20261229-05` 的球員為 Jeff、Alvin、秋瑋、Cano。
- 之後新增影片：在 `asr/data/clips.json` 的 `videos` 與 `clips` 增加項目（含該片 `youtube_id`），並放入 `asr/data/audio/<video_code>/`。`videos.length > 1` 時頁首顯示 `#video-select`；只有 1 部影片時 `#video-picker` 保持 `hidden`。`asr_runs.length > 1` 時顯示 `#run-select`。目前 `20261229-05` 的 `youtube_id` 為 `PMRB9eDLV44`。

### 14.0 密碼閘門

- 頁面載入時先顯示 `#gate` 密碼表單，隱藏 `#header-actions` 與 `#workspace`。未解鎖前不讀取 `clips.json`，也不載入音檔。YouTube IFrame API 與 iframe 要等到影片面板第一次展開才載入。
- 表單 `#gate-form`：標題「請輸入密碼」、密碼欄 `#gate-password`、送出鈕「進入標註」。按 Enter 或點按鈕都會送出。
- 前端以 `crypto.subtle.digest("SHA-256")` 計算輸入的 hex，並與 `asr/app.js` 內的 SHA-256 hex 常數比對。儲存庫只保存雜湊，不保存明文。
- 比對失敗時顯示 `#gate-error`：「密碼不正確，請再試一次。」
- 成功後把解鎖旗標寫入 `sessionStorage`，鍵名 `asr_label_unlocked_v1`，值為 `1`。同一瀏覽階段重新整理不必再輸入。關閉分頁或瀏覽器後需重新輸入。
- 標註寫入 `localStorage` 鍵 `asr_label_v5:<video_code>:<clip_id>`，其中 `clip_id` 是含批次的完整 id，例如 `asr-v1/20261229-05_0001`。若只有舊鍵 `asr_label_v4:...`（舊片段 id `20261229-05_0001`）、`asr_label_v3:...`、`asr_label_v2:...` 或 `asr_label_v1:...`，載入時會遷移到 v5，不刪除舊資料。v2 音框若曾為 `confirmed`，遷移後成為待加入；其餘成為忽略，並保留文字修改。舊資料沒有音框說話者時，該欄留空。密碼閘門不會清除這些資料。
- 閘門卡片 `.gate` 寬 `min(420px, calc(100% - 24px))`，iPhone、iPad、Mac 共用同一表單。

### 14.1 版面與斷點

iPhone、iPad、macOS 同等對待。預設（寬度 < 760px，例如 390×844）為單欄逐步標註：上方片段摘要／篩選／跳到片段，下方編輯區。`min-width: 760px` 起改為雙欄：左 `#clip-list` 片段清單、右編輯區。此雙欄適用 iPad 直向（約 820×1180）、iPad 橫向（約 1180×820）與 Mac 桌機（約 1440×900）。

| 斷點 | 版面 |
|---|---|
| 基礎（< 760px） | `.workspace` 單欄；`.progress-grid` 為 `display: none`；顯示 `.phone-step`、`.phone-jump` 與可捲動 `.clip-list`（`max-height: 240px`）；`.shortcut-hint` 隱藏；`.nav-row` 以 `position: sticky; bottom: 0` 固定在編輯區底部。YouTube 面板在編輯區頂端；收合時只顯示精簡標題列 `.yt-toggle`（含本則時間）。展開後 `.yt-frame` 寬 100%、`aspect-ratio: 16 / 9`、`playsinline` |
| `min-width: 760px` | `.workspace` 寬 `min(1280px, calc(100% - 32px))`、雙欄 `minmax(260px, 320px) minmax(0, 1fr)`；左右欄 `max-height: calc(100dvh - 132px)` 可各自捲動；顯示片段清單、兩欄進度卡與快捷鍵提示；隱藏手機跳轉列。YouTube 面板位於右側編輯欄頂端；收合標題列保持精簡，展開後畫面同樣 16:9 |
| `min-width: 1100px` | 雙欄改 `minmax(300px, 380px) minmax(0, 1fr)`；`.progress-grid` 改 4 欄 |

觸控目標最小高度 `--tap: 44px`。輸入框字級 16px。

### 14.2 標註操作

- 本頁目標是標出關鍵語音（例如人名「阿強」、精彩喊聲），不是全文轉寫。每個音框只有三種狀態：忽略（預設，波形上方無圖示）、已在資料集（與目前片段絕對時間重疊的 `gold_boxes`，波形上方綠色資料庫圖示）、待加入（使用者按「確認加入資料集」且文字非空白，波形上方藍色＋圖示）。金標音框即使沒有對應的 ASR 音框也會畫出。ASR 音框若與金標 IoU>0.5，會合併成同一個金標框，不重複顯示。已在資料集的金標若改文字、範圍或說話者，會變成待加入（匯出 `action: update`，沿用同一 `box_id`）。確認尚未入庫的 ASR／手動音框會匯出 `action: add`，正式 `box_id` 在匯入資料集時才編號。「移出資料集」會在波形上方顯示刪除線標記，直到匯出。
- 清單每一列顯示已在資料集與待加入的音框數量圖示；沒有這類音框時不顯示。預覽分兩行：第一行是標註文字，第二行以與波形相同的小名牌樣式顯示說話者。列尾是播放／暫停鈕，同一時間只播一段音檔；若播的是目前這則，會與編輯區播放狀態同步。
- 波形上的 ASR 音框畫成黃色區塊，手動音框畫成藍色區塊。音框文字顯示在波形下方對齊該框，說話者以小名牌顯示在文字下方，過窄時截斷，點一下或 hover 可看全文。拖曳空白處產生待新增區間，按「新增音框」才寫入手動音框，id 使用下一個尚未使用的 `<clip>_mNN`。ASR 與手動音框都可拖邊緣調整；「刪除音框」刪除目前選取的音框。波形上方有圖例：無圖示＝忽略；資料庫＝已在資料集；＋＝待加入；刪除線＝待移出。
- 波形下方每個音框各有一個標註卡：唯讀 ASR 原稿、「帶入原稿」、可編輯文字、說話者選擇、「確認加入資料集」、「改回忽略」，以及已在資料集時的「移出資料集」。說話者選擇先顯示本片球員快捷鈕，再開啟可搜尋的全部名單；別名會對到正式名字，也可選「未知」「多人」，或新增名單沒有的名字。上次使用的說話者可一鍵沿用。待加入音框可以不填說話者。在波形選取某個音框後，只有該音框的標註卡可編輯，並捲動到可見位置；其他標註卡改為灰底且停用，但仍可閱讀。點灰底卡片會改選該音框，不會改到原本的文字。按「清除選取」、`Esc`、點波形空白處，或切換片段後，所有標註卡恢復可編輯。
- schema v1 的整則 `text` 不會丟棄，會顯示在「舊版整則標註」，可用「移到目前音框」寫入目前音框。例如 `20261229-05_0025` 的「阿強好球」目前沒有 ASR 音框，仍會顯示這段舊文字。
- 說話者改在每個音框標註。編輯區底部不再顯示整則「說話者（選填）」與「備註（選填）」。舊的本機存檔若仍含這兩欄，載入時忽略，不會中斷。舊匯出檔若帶有這兩欄，匯入時同樣忽略。
- 播放／重播、循環、速度 `1×`／`0.75×`／`0.5×`。主要播放介面是 `#wave-canvas` 波形：`asr/waveform.js` 用 Web Audio API 解碼目前 mp3 並在前端計算峰值，畫布高 120px、全寬，下方時間尺以秒標示。播放時以 `requestAnimationFrame` 移動紅色播放頭，並顯示目前秒數。有選取音框或待新增區間時，「播放」只播該範圍，到終點停止；循環開啟則重播該範圍。無選取時播放整段。波形 `touch-action: none`，選取時不捲動頁面。
- YouTube 區塊 `#yt-card` 預設收合。標題列 `#btn-yt-toggle` 顯示「影片」、本則 `start_mmss`–結束時間，以及「展開／收合」。展開／收合寫入 `sessionStorage` 鍵 `asr_yt_panel_expanded_v1`。第一次展開才由 `asr/player.js` 載入 YouTube IFrame Player API 並建立 iframe；之後收合只隱藏 `#yt-panel` 並暫停影片，播放器保持存活。片段 `start_sec`／`end_sec` 等於 YouTube 時間。「影片播放」或快捷鍵 `V` 會先展開面板，再跳到預捲位置並播放。無選取時預捲起點為 `max(0, start_sec - 預捲秒數)`；有波形選取時改為 `max(0, start_sec + 選取起點 - 預捲秒數)`。預捲預設 3 秒，可用 `#preroll-sec` 調整（0–15）。「倒退 5 秒」「快轉 5 秒」移動播放頭。顯示目前影片時間；播放頭落在本則 `[start_sec, end_sec)` 時 `.yt-card` 加上 `.is-in-clip`。切換片段只 cue 到該則預捲位置，不自動播放。影片面板展開時，選取或拖曳音框會把 YouTube cue 到 `clip.start_sec + 音框 start - 預捲秒數`；影片若正在播放則跳轉後繼續播，否則只定位不自動播放。播放片段音檔會暫停影片，播放影片會暫停音檔。影片播到其他片段時顯示該則並可用「跳到此則」切換編輯器。播放器下方提供 `#yt-open-link`，連到 `https://www.youtube.com/watch?v=<youtube_id>&t=<秒>s`，方便在 YouTube 對照目前位置。
- 篩選為「全部」「有待加入」「已在資料集」。進度摘要顯示待加入與已在資料集的音框數。
- 編輯寫入 `localStorage`，鍵名 `asr_label_v5:<video_code>:<clip_id>`。新名字另存在 `asr_new_speakers_v1`，上次說話者存在 `asr_last_speaker_v1`。
- 待加入但文字空白時，編輯區顯示提示；按「匯出」會先顯示數量摘要，並提示有多少待加入音框尚未標說話者。若有問題可前往修正或仍要匯出。

### 14.3 匯出與匯入

- 按鈕 `#btn-import` 文字「匯入」，在 `#btn-export`「匯出」左側。匯入使用隱藏的 `#import-file`（`accept=".json,application/json"`），iPhone／iPad 可從「檔案」選擇，Mac 使用系統檔案選擇器。
- 匯入接受標註頁匯出的 schema v3、v4 或 v5。v3／v4 會先換成絕對時間的 v5 音框。會檢查 `video_code`、片段 id，以及絕對時間是否有效。
- 匯入只還原與這些音框重疊的目前批次片段到 `localStorage` 鍵 `asr_label_v5:<video_code>:<clip_id>`，其他片段不動。還原內容包含音框文字、說話者、待加入／移出狀態，以及 `new_speakers`。
- 若某則在此瀏覽器已有不同的本機編輯，會列出衝突片段，每則可選「以檔案覆寫」或「保留本機」，也可取消整次匯入。完成後顯示還原的則數與音框數。
- 匯入後尚未同步回資料集的變更仍算有變更，下次匯出會再次包含這些片段。

- 按鈕 `#btn-export` 文字「匯出」。
- 檔名 `asr_labels_<video_code>_<YYYYMMDD-HHMM>.json`。
- 內容：`{ schema_version: 5, exported_at, video_code, asr_run, new_speakers, boxes: [{ box_id, temp_id, video_code, asr_run, clip_id, source, abs_start, abs_end, text, speaker, draft_text, action }] }`。只匯出 `add`／`update`／`remove` 的音框。已入庫金標使用穩定 `box_id`；尚未編號的新音框使用 `temp_id`。`abs_start`／`abs_end` 是原影片秒數。`exported_at` 為含時區偏移的 ISO 時間。匯出前摘要顯示新增／更新／移出數量，以及尚未標說話者的待加入音框數。資料集修訂與建置見 `asr/dataset/README.md`。
- 下載流程：以 Blob 建立檔案。iPhone／iPad（含 iPadOS 桌面 UA）優先使用 Web Share API 分享 `File`；其餘瀏覽器使用 `<a download>`。若仍無法下載，改顯示 JSON 供複製。

### 14.4 鍵盤快捷鍵

在雙欄版面顯示提示。未在輸入框時：空白鍵播放／暫停片段音檔（有選取時只播該區間）；`Esc` 清除波形選取並恢復所有標註卡可編輯；`V` 展開影片面板並從預捲位置播放；`J`／左／上為上一則；`K`／右／下為下一則。任何時候 `⌘/Ctrl+Enter` 儲存並下一則。若匯出對話框開啟，`Escape` 先關閉對話框。YouTube iframe 設 `tabindex="-1"`，避免搶走這些快捷鍵。
