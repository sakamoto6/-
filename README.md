# 出勤手帳

## GitHub Pages 與 Google Apps Script

雲端版的入口沿用 GitHub Pages。Apps Script 以部署者身分管理私有 Drive 檔案、學生帳戶綁定、課表與寄信。學生僅需授權 Google 登入；簽名提醒由部署者授權的 MailApp 寄出。Excel 排班與文字版課表解析沿用本機 Python 程式，在已登入者的瀏覽器透過 WebAssembly 執行。

1. 以擁有後端的 Google 帳戶登入 clasp，開啟 Apps Script API，將 `apps-script/` 內的兩份程式與 manifest 上傳至私人獨立指令碼專案。
2. 在 Google Cloud 建立 Web OAuth Client，把 Pages 的來源 `https://sakamoto6.github.io` 加入授權 JavaScript 來源。在指令碼屬性填入 `GOOGLE_CLIENT_ID`。
3. 在本機執行 `python apps-script-export.py`，將 `private/apps-script-import.json` 上傳到部署者私人 Drive。在指令碼屬性設定 `IMPORT_FILE_ID` 和 `INITIAL_TA_PASSWORD`。從編輯器執行 `initializeAttendance` 並授權，完成後匯入檔移至垃圾桶，初始密碼屬性會被移除。
4. 以網頁應用程式部署，執行身分選部署者，存取設定選「所有人」。每項私人資料操作會另外驗證系統登入身分與權限。把回傳的完整 `https://script.google.com/macros/s/.../exec` 設為 GitHub Actions 變數 `BACKEND_URL` 並重新執行 Pages 發布。若學校帳戶禁止此部署模式，需由管理者允許或使用其他獲授權帳戶。
5. 從 Pages 登入，驗證課表、個別與整批 Excel；先寄一封至指定測試信箱，再啟用全體提醒。學期到期的課表會停止顯示，原始 PDF 移到 Drive 垃圾桶。Google 的每日觸發器清理逾期資料，存取學生資料時也會檢查效期。

以下為既有本機版本與 Python 主機部署說明。

大學工讀生與助教共用的繁體中文出勤系統。前端可部署到 GitHub Pages，Python 後端負責驗證身分、儲存課表、寄信和產生 Excel。前後端也可在同一台主機上運行。

## 在這個工作區使用

在本目錄用 PowerShell 執行 `./start.ps1`，開啟 [本機工作區](http://127.0.0.1:8080/)。本機的 `private/` 已備妥使用者提供的名冊、合約與校曆，助教登入資料依委託設定。私有設定與 SQLite 資料庫均排除在 Git 與 Docker 映像之外。

1. 助教登入後，在學生卡片按「新增信箱」，填入學生實際用於 Google 登入的電子郵件。
2. 學生按「使用 Google 帳戶登入」，再輸入學號。第一次通過核對後，後端把該學號綁定 Google 的帳戶識別碼。往後編輯提醒信箱會保留此綁定。
3. 學生可匯入校務系統的單頁文字版 PDF（5 MB 以內），或在七天、十四節的表格點選有課時段。儲存會取代原課表；匯入原檔僅開放本人及助教下載。
4. 「本學期全部」可一次產生本學期有合約學生的所有表單，也可按月份或個人產生。單表下載 Excel，多表下載 ZIP。缺少課表或排不進合約時數時，畫面會列出原因。
5. 助教可個別或全體寄送簽名提醒。寄信結果會分列 SMTP 接受的收件人、缺少信箱及失敗的學生。

所有學期日期採台灣時間。2 月 1 日至 7 月 31 日，以及 9 月 1 日至次年 1 月 31 日，各有一張有效課表。8 月為兩學期間空檔，暫停儲存課表。後端在學期結束後的午夜、程序啟動及 API 存取時清除過期課表與原 PDF。

## 連接 Google 與電子郵件

在 Google Cloud 建立 **Web application** 的 OAuth 用戶端，於 Authorized JavaScript origins 加入使用者實際造訪的來源，例如 `http://localhost:8080` 或 `https://你的帳號.github.io`。本機測試使用 localhost 時，瀏覽器也應開啟該主機名稱。依 Google 專案的同意畫面設定，加入測試使用者或發布登入應用程式。[Google 設定說明](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid)

以下欄位可設為後端環境變數，或寫入私有 `settings.json`。環境變數優先，修改後重新啟動後端。

| 設定 | 值 |
| --- | --- |
| `GOOGLE_CLIENT_ID` | Web OAuth 用戶端 ID |
| `SMTP_HOST`、`SMTP_PORT` | 實際寄件伺服器與連接埠 |
| `SMTP_SECURITY` | `starttls`（預設 587）或 `ssl`（預設 465） |
| `SMTP_FROM` | 寄件服務授權的寄件地址 |
| `SMTP_USER`、`SMTP_PASSWORD` | 寄件服務要求的帳號與密碼或應用程式密碼 |
| `TA_USERNAME`、`TA_PASSWORD_HASH` | 助教帳號與 Werkzeug 密碼雜湊 |
| `FRONTEND_ORIGIN` | Pages 的 HTTPS 來源，僅含通訊協定與網域 |
| `ATTENDANCE_DATA` | 可寫的私有資料目錄，預設專案下的 `private` |

設定正式環境密碼時，在已安裝相依套件的 Python 環境執行以下指令，再將結果寫入私有設定。

```sh
python -c "from getpass import getpass; from werkzeug.security import generate_password_hash; print(generate_password_hash(getpass()))"
```

## 部署到 GitHub Pages 與後端

1. 準備有 HTTPS 與持久儲存空間的 Python 3.12 主機。傳送本機 `private/config.json`、`private/settings.json` 到其私有資料目錄。要沿用已匯入的課表，請於本機服務停止時連同 SQLite 資料庫和可能存在的 WAL、SHM 檔一起轉移。此目錄只開放給後端服務使用。
2. 在該主機從此儲存庫建置及啟動後端。以下以 Docker 與同機 HTTPS 反向代理為例。將 `/srv/attendance-data` 換成實際私有目錄，再將代理導向 8080 埠。

   ```sh
   docker build -t attendance .
   docker run -d --restart unless-stopped --name attendance -p 127.0.0.1:8080:8080 -v /srv/attendance-data:/data attendance
   ```

   直接執行 Python 也可使用 `python -m pip install -r requirements.txt` 及 `python run.py`。預設監聽 127.0.0.1:8080，代管平台可透過 `HOST`、`PORT` 覆寫。
3. 在 GitHub 儲存庫 Settings → Pages 將 Source 設為 **GitHub Actions**。在 Settings → Secrets and variables → Actions → Variables 建立 `BACKEND_URL`，填入已上線的後端 HTTPS 網址。後端的 `FRONTEND_ORIGIN` 和 Google 的授權來源都要填入 Pages 來源。
4. 推送至 main，或在 Actions 手動執行 **Publish attendance portal**。工作流程只上傳 `web/`。若尚未填寫 `BACKEND_URL`，前端會顯示等待連接後端；補上變數後重新執行發布流程即可。使用 Actions 回傳的 Pages 網址進行 Google 登入與實際寄件驗收。[GitHub Pages 說明](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages)

## 資料與出表規則

`config.json` 收錄各學號、姓名、計畫、聘期、薪級、金額、健保選項與校曆放假日。更換學年度時，由主機管理者依新合約、健保資料與校曆更新私有設定。程式使用已移除範例個資的 Excel 列印範本，保留工作時間、金額、備註與三方簽名欄。

產出的日期和時段由系統依資料預排。簽名前請依實際出勤核對；若有異動，可在 Excel 修正後列印。系統不會代簽。

## 驗證

```sh
python -m unittest discover -s tests -v
```
