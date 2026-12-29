# 出勤手帳

## GitHub Pages 與 Google Apps Script

雲端版的入口沿用 GitHub Pages。Apps Script 以部署者身分管理私有 Drive 檔案、合約與課表。學生可在合約聘期內及結束後六個月內，以合約對應學號登入。Excel 排班與文字版課表、合約解析在瀏覽器透過 WebAssembly 執行。

1. 以擁有後端的 Google 帳戶登入 clasp，開啟 Apps Script API，將 `apps-script/` 內的兩份程式與 manifest 上傳至私人獨立指令碼專案。
2. 在本機執行 `python apps-script-export.py`，將 `private/apps-script-import.json` 上傳到部署者私人 Drive。在指令碼屬性設定 `IMPORT_FILE_ID` 和 `INITIAL_TA_PASSWORD`。從編輯器執行 `initializeAttendance` 並授權，完成後匯入檔移至垃圾桶，初始密碼屬性會被移除。不需要 Google OAuth Client。
3. 以網頁應用程式部署，執行身分選部署者，存取設定選「所有人」。每項私人資料操作會另外驗證系統登入身分與權限。把回傳的完整 `https://script.google.com/macros/s/.../exec` 設為 GitHub Actions 變數 `BACKEND_URL` 並重新執行 Pages 發布。若學校帳戶禁止此部署模式，需由管理者允許或使用其他獲授權帳戶。
4. 助教上傳校方文字版合約 PDF 時填入學號與健保狀態。PDF 原檔存於私有 Drive，系統擷取姓名、聘期、計畫、工時與薪資，依月份建立名冊與合約。合約 PDF 沒有學號欄，需由助教核對輸入。跨月合約工時按各月工作日比例分配。
5. 從 Pages 登入，驗證課表、個別與整批 Excel。學期到期的課表會停止顯示，原始 PDF 移到 Drive 垃圾桶。Google 的每日觸發器清理逾期資料，存取學生資料時也會檢查合約效期。

### LINE 簽署通知設定

在 Apps Script 專案的「專案設定 → 指令碼屬性」新增 `LINE_CHANNEL_ACCESS_TOKEN` 與 `LINE_GROUP_ID`。兩個值僅儲存在指令碼屬性，不放入 GitHub 或網頁設定。LINE 官方帳號須已加入對應群組。首次使用 `UrlFetchApp` 時，部署者需授權外部連線權限。助教可在選定月份勾選簽署紀錄、批次改狀態，預覽並編輯訊息後將一則群組通知送給 LINE；只有 API 接受請求時才更新通知時間與次數。

### 每日出勤表繳交進度郵件

在 Apps Script「專案設定 → 指令碼屬性」設定 `PROGRESS_EMAIL` 為助教收件地址。從編輯器執行一次 `installDailyProgressEmail` 並授權寄信權限；程式會建立臺灣時間每天上午 9 點的觸發器，重複執行不會建立第二個觸發器。郵件統計當月合約學生的已提交、已退回待修改與尚未提交人數，並列出待處理名單。Apps Script 的定時觸發器可能在上午 9 點至 10 點間執行。

以下為既有本機版本與 Python 主機部署說明。

大學工讀生與助教共用的繁體中文出勤系統。前端可部署到 GitHub Pages，Python 後端負責驗證身分、儲存課表和產生 Excel。前後端也可在同一台主機上運行。

## 在這個工作區使用

在本目錄用 PowerShell 執行 `./start.ps1`，開啟 [本機工作區](http://127.0.0.1:8080/)。本機的 `private/` 已備妥使用者提供的名冊、合約與校曆，助教登入資料依委託設定。私有設定與 SQLite 資料庫均排除在 Git 與 Docker 映像之外。

1. 助教上傳合約 PDF，輸入對應學號與健保狀態。合約清單可查看所有合約的聘期、計畫、工時和金額，也可刪除整份合約；跨月合約刪除時會一併移除各月資料。
2. 合約聘期內及結束後六個月內，學生輸入學號即可登入並管理課表。學號本身可被他人得知，這種登入方式無法證明使用者身分；若涉及敏感資料，應改用更強的驗證方式。
3. 學生可匯入校務系統的單頁文字版 PDF（5 MB 以內）。重新匯入會取代原課表；匯入原檔僅開放本人及助教下載。
4. 月份選單可選一月至十二月；名單與整批出勤表依所選月份的有效合約篩選。單表下載 Excel，多表下載 ZIP。缺少課表或排不進合約時數時，畫面會列出原因。

所有學期日期採台灣時間。2 月 1 日至 7 月 31 日，以及 9 月 1 日至次年 1 月 31 日，各有一張有效課表。8 月為兩學期間空檔，暫停儲存課表。後端在學期結束後的午夜、程序啟動及 API 存取時清除過期課表與原 PDF。

## 本機後端設定

本機 Python 後端可在 `private/settings.json` 或環境變數設定 `TA_USERNAME`、`TA_PASSWORD_HASH`、`FRONTEND_ORIGIN`。正式 Pages 版不需要 SMTP 或 Google OAuth Client。

## 部署到 GitHub Pages 與後端

1. 準備有 HTTPS 與持久儲存空間的 Python 3.12 主機。傳送本機 `private/config.json`、`private/settings.json` 到其私有資料目錄。要沿用已匯入的課表，請於本機服務停止時連同 SQLite 資料庫和可能存在的 WAL、SHM 檔一起轉移。此目錄只開放給後端服務使用。
2. 在該主機從此儲存庫建置及啟動後端。以下以 Docker 與同機 HTTPS 反向代理為例。將 `/srv/attendance-data` 換成實際私有目錄，再將代理導向 8080 埠。

   ```sh
   docker build -t attendance .
   docker run -d --restart unless-stopped --name attendance -p 127.0.0.1:8080:8080 -v /srv/attendance-data:/data attendance
   ```

   直接執行 Python 也可使用 `python -m pip install -r requirements.txt` 及 `python run.py`。預設監聽 127.0.0.1:8080，代管平台可透過 `HOST`、`PORT` 覆寫。
3. 在 GitHub 儲存庫 Settings → Pages 將 Source 設為 **GitHub Actions**。在 Settings → Secrets and variables → Actions → Variables 建立 `BACKEND_URL`，填入已上線的後端 HTTPS 網址。後端的 `FRONTEND_ORIGIN` 和 Google 的授權來源都要填入 Pages 來源。
4. 推送至 main，或在 Actions 手動執行 **Publish attendance portal**。工作流程只上傳 `web/`。若尚未填寫 `BACKEND_URL`，前端會顯示等待連接後端；補上變數後重新執行發布流程即可。使用 Actions 回傳的 Pages 網址進行 學號登入與產表驗收。[GitHub Pages 說明](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages)

## 資料與出表規則

`config.json` 收錄各學號、姓名、計畫、聘期、薪級、金額、健保選項與校曆放假日。更換學年度時，由主機管理者依新合約、健保資料與校曆更新私有設定。程式使用已移除範例個資的 Excel 列印範本，保留工作時間、金額、備註與三方簽名欄。

產出的日期和時段由系統依資料預排。簽名前請依實際出勤核對；若有異動，可在 Excel 修正後列印。系統不會代簽。

## 驗證

```sh
python -m unittest discover -s tests -v
```
