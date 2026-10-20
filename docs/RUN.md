# 伺服器啟動指南

本指南說明目前原始碼的本機開發啟動方式，可用啟動檔一併開啟前後端，也可手動分開運行。這不是正式部署程序；完整維運請參閱 [Operations](OPERATIONS.md)。

> **現有預覽服務：不要直接停止或重啟。** 目前舊程序仍把帳號、邀請碼及訊息等資料放在記憶體，沒有受支援的一致性匯出工具。切換前必須有另行審查的匯出／匯入方案，或由擁有人明確接受記憶體資料遺失。以下命令只適用於已確認沒有舊程序衝突的本機環境；不是重啟既有服務的授權。詳見 [受控切換計畫](STORAGE_DESIGN.md#existing-live-memory-only-process-controlled-cutover-plan)。

## 一鍵啟動檔

完成下方 Node.js／依賴安裝準備後：

- **Windows：** 雙擊本目錄的 [run.bat](run.bat)，分別開啟後端與前端兩個命令視窗。停止時在**兩個視窗**各按 `Ctrl+C`；其中一個退出不會自動停止另一個。
- **Linux（目前主機）：** 在終端執行 `./docs/run.sh`（或雙擊後選「在終端執行」，取決於桌面設定）。需 Bash 4.3+ 與 `setsid`；`Ctrl+C` 或任一服務退出會停止本次啟動的兩個服務，不影響既有程序。
- 頁面：`http://127.0.0.1:5173/`；管理頁：`http://127.0.0.1:5173/admin`。

兩個啟動檔都會依自身位置尋找專案，不要求目前工作目錄。啟動前檢查 Node/npm、必要依賴與 `3000`／`5173` 埠號；被占用就拒絕啟動，**不殺程序、不自動安裝、不重啟既有服務**。預檢後仍可能有其他程序搶占埠號，請查看服務輸出；沒有自動重試或切換埠號。啟動使用既有後端 `node server.js` 與前端 `npm run dev`，只支援本機 `HOST=127.0.0.1`、`PORT=3000` 與現有前端代理；其他環境設定沿用呼叫端，不自動載入 `.env`；可用下方 `--env-file` 明確載入私有設定。啟動檔會使用既有／預設資料目錄，並非自動建立隔離資料；不得與其他後端共用資料目錄，也不會匯入舊記憶體資料。

Linux 可由任意目錄執行完整路徑：

```sh
/home/spi/chat/docs/run.sh
```

### 使用 Tailnet／自訂來源

直接雙擊或無參數執行只使用本機來源預設值。透過 Tailnet 網址開啟時，必須明確載入包含該 **完整 HTTPS origin（含埠號）** 的私有設定，否則 API 會回覆 `Origin not allowed`。不會自動猜測、讀取主機私有檔或放寬來源。

Linux（此主機既有設定）：

```sh
./docs/run.sh --env-file /home/spi/.config/chat/preview.env
```

Windows（換成你自己的檔案）：

```bat
docs\run.bat --env-file "C:\private\chat-server.env"
```

設定檔示意（不是 shell 腳本；勿提交真實憑證）：

```dotenv
CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173,https://your-host.your-tailnet.ts.net:8443
```

啟動檔以 Node 原生 `--env-file` 載入，不執行檔案內容；相對檔案路徑以呼叫端目前目錄解析，後端設定內的相對路徑仍以 `chat-server/` 為基準。已存在的呼叫端環境變數優先於檔案；若有舊的 `CORS_ORIGINS`，需先修正／取消該變數。預檢會列出允許的瀏覽器 origins 並驗證設定，不輸出憑證。**不要用 `*`、關閉驗證或改寫代理 Origin。** 這些命令不會取代正在運行的程序；埠被占用仍拒絕啟動。

## 1. 啟動前準備

- 專案路徑：此機器為 `/home/spi/chat`；其他機器請換成實際 checkout 路徑。
- Node.js 與 npm：鎖定的 Vite 要求 Node `20.19+` 或 `22.12+`；`better-sqlite3` 12.4.1 支援 Node 20、22、23、24 系列。選用符合兩者的版本，例如 Node 22.12+（22 系列）或 24.x。
- 後端依賴原生 SQLite 模組；若平台沒有適用的預編譯套件，安裝環境需有 Python、make 與 C/C++ 編譯工具。
- 確認 `3000`（後端）與 `5173`（前端）未被其他服務佔用。若已被佔用，先辨識程序，不要終止舊預覽來騰出埠號。
- 資料目錄必須可寫且不是符號連結；不要讓兩個後端共用同一資料根目錄。

可先在終端查看版本：

```sh
node --version
npm --version
```

## 2. 安裝依賴

首次設定，或鎖定檔更新後，在專案根目錄執行：

```sh
cd /home/spi/chat
npm ci --prefix chat-server
npm ci --prefix chat-ui
```

前後端各有自己的 `package.json` 與鎖定檔；根目錄沒有統一的啟動命令。安裝依賴本身不會啟動服務。

## 3. 啟動後端（終端 A）

確認本指南開頭的舊程序限制已處理，再執行：

```sh
cd /home/spi/chat/chat-server
npm start
```

`npm start` 執行 `node server.js`。預設監聽 `http://127.0.0.1:3000`，終端會輸出 `Server running on port 3000`。保持終端運行。

目前原始碼會將已提交的資料存入 `/home/spi/chat/data/identity.sqlite` 與 `chat.sqlite`，附件在 `data/uploads/`；這不代表既有記憶體程序已自動遷移。新資料根目錄首次啟動會建立資料庫，既有根目錄若損壞或資料庫缺一不可當作空白重新建立。

## 4. 啟動前端（終端 B）

```sh
cd /home/spi/chat/chat-ui
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

`--strictPort` 讓埠被佔用時明確失敗，避免 Vite 自動換埠後與後端允許來源不符。保持兩個終端都運行。

| 用途 | 位址 |
| --- | --- |
| 一般使用者介面 | `http://127.0.0.1:5173/` |
| 管理員介面 | `http://127.0.0.1:5173/admin` |
| 後端存活檢查 | `http://127.0.0.1:3000/healthz` |

請使用前端網址操作網站；Vite 將 `/api` 與 `/socket.io` 代理到後端。`/healthz` 不在 Vite 代理範圍內，請直接連後端。一般註冊需要有效邀請碼；管理員登入則需要本機提供的管理員憑證。

## 5. 確認後端存活

另開終端，在專案根目錄執行：

```sh
cd /home/spi/chat
node scripts/check-health.cjs
```

成功時輸出 `chat backend live` 並回傳結束碼 0；失敗時輸出 `chat backend health check failed` 並回傳 1。此檢查有三秒逾時，只證明程序能回應，不代表資料庫、備份、登入或外部存取都正常。

## 6. 常用環境設定

設定契約見 [runtime-config.js](../chat-server/runtime-config.js)；更多生命週期參數見 [Operations](OPERATIONS.md#local-development)。

| 變數 | 預設與用途 |
| --- | --- |
| `HOST` | `127.0.0.1`；只允許此值或 `::1`。前端代理預設為 IPv4，通常保留預設。 |
| `PORT` | `3000`；整數 1–65535。更改後須同步處理前端代理，不能只換後端埠。 |
| `CHAT_DATA_DIR` | 專案根目錄的 `data/`；建議自訂時使用絕對路徑。不得共用正在使用的根目錄。 |
| `CORS_ORIGINS` | 預設允許 localhost／127.0.0.1 的 5173、4173 HTTP 來源；自訂值用逗號分隔完整 HTTP(S) origin，不含路徑或結尾斜線，不能用 `*`。 |
| `ADMIN_AUTH_PATH` | 預設 `chat-server/admin-auth.json`；本機管理員雜湊憑證檔，權限應為 `0600`，不可提交或貼到文件。 |
| `ADMIN_USERNAME`、`ADMIN_PASSWORD` | 必須一起提供；首次配置時優先於雜湊檔。已有持久化管理員紀錄時，改環境變數不會輪替密碼。 |
| `CHAT_HEALTH_URL` | 僅供健康檢查腳本，預設 `http://127.0.0.1:3000/healthz`；自訂後端埠時同步設定。 |

沒有可用的管理員憑證來源時，管理員登入停用。不要在文件、Git 或聊天內留下實際密碼。Node 不會自動載入 `.env`；如需載入已準備好的私有設定檔，**以此取代終端 A 的 `npm start`，不要再開第二個後端**：

```sh
cd /home/spi/chat/chat-server
node --env-file=/absolute/private/chat-server.env server.js
```

請把範例路徑換成實際私有檔案。既有 Tailnet 預覽另需精確的 HTTPS origin 設定，不能直接套用本機預設；先讀 [Tailnet 操作說明](OPERATIONS.md#existing-tailscale-setup)。本指南不修改 Tailscale 或公開網路設定。

## 7. 停止與常見問題

對依本指南啟動、且可安全停止的程序，在各自終端按 `Ctrl+C`。目前持久化版本重新啟動會使使用者／管理員登入及中斷上傳狀態失效，但保留已提交紀錄；**舊記憶體程序不適用，仍不可直接停止**。

| 現象 | 處理方式 |
| --- | --- |
| `EADDRINUSE` 或 Vite 埠號被佔用 | 辨識既有服務；不要殺程序或重啟舊預覽。 |
| `npm ci` 原生模組安裝失敗 | 核對 Node 支援版本與原生編譯工具；保留鎖定檔，不以刪除鎖定檔迴避問題。 |
| 網頁開得了但 API／即時訊息失敗 | 確認兩個終端仍在執行、後端健康檢查通過，並使用前端的 5173 網址。 |
| `Origin not allowed` | 以 `--env-file` 明確載入包含瀏覽器完整 origin 的私有設定；核對預檢 origins 與呼叫端覆寫值。已運行的程序不會自動套用。 |
| `401` 或重啟後需要重新登入 | 重新登入；重新啟動不保留 bearer session。 |
| `Data root locked` | 確認是否已有後端或還原程序使用根目錄；不要任意刪 `.writer-lock`。 |
| 資料庫不完整、損壞或儲存提交失敗 | 保留原始資料與恢復點，查容量／權限並參照 [備份與還原](OPERATIONS.md#durable-maintenance-and-recovery-not-activated-on-current-preview)；不要刪資料庫或改用空白根目錄掩蓋錯誤。 |

## 文件核對範圍

命令、路徑、設定與介面已對照目前的套件 scripts、鎖定檔、[後端](../chat-server/server.js)、[設定](../chat-server/runtime-config.js)、[資料儲存](../chat-server/storage.js)、[Vite 配置](../chat-ui/vite.config.js) 及 [健康檢查](../scripts/check-health.cjs)。啟動檔經 Bash／Node 語法檢查及隔離 stub 啟動／停止與錯誤路徑驗證；未啟動／重啟實際服務、未安裝套件、未執行應用程式測試套件，也未部署。此 Linux 主機沒有 `cmd.exe`，Windows 雙擊執行仍待實機驗證。
