import { StudioImage } from "@/components/art/Studio";
import { ReleaseHistory, ReleaseVersions, type ReleaseNotes } from "../ReleaseHistory";

const notes: ReleaseNotes = {
  "v3.3.5": [
    "官網驗收歸檔",
    "保存瀏覽器驗收、效能測試與正式環境監控紀錄。合約部署地址及 ABI 維持不變。",
  ],
  "v3.3.4": [
    "公開驗證",
    "推出四語驗證中心，分別顯示資料庫紀錄與鏈上檔案數量。此版本的 450 項合約測試全部通過。",
  ],
  "v3.3.3": [
    "子圖部署",
    "解決造成子圖部署失敗的相依套件相容性問題。",
  ],
  "v3.3.2": [
    "系統驗證",
    "調整每日檢查、官網統計方式與建置驗證。",
  ],
  "v3.3.1": [
    "SDK 發布",
    "REST SDK 套件升至 v0.3.2，解決版本號衝突。",
  ],
  "v3.3.0": [
    "資料同步",
    "新增登錄檔與 Merkle 根更新後的回讀檢查，支援中斷工作復原。",
  ],
  "v3.2.0": [
    "執行時驗證",
    "逐批核對實際更新量、略過的紀錄及寫入後仍有差異的地址。",
  ],
  "v3.1.1": [
    "英國制裁資料",
    "將英國資料來源移轉至英國制裁名單（UKSL）。",
  ],
  "v3.1.0": [
    "Sepolia 合約發布",
    "8 月的版本記錄了合約、API 閘道和資料流程中的 53 項修正。統計範圍與 7 月內部工程審查不同。",
    "此版本的 449 項合約測試全部通過，其中包括 15 項新增回歸測試。",
  ],
  "v2.8.0": [
    "錢包與多語言支援",
    "加入 Sepolia 錢包連線功能，改進地址查詢，新增 15 個翻譯頁面。",
  ],
  "v2.7.0-A+": [
    "網站與子圖",
    "網站支援四種語言，子圖 v0.0.4 新增 Guard 實體。此版本通過了 391 項合約測試。",
  ],
  "v2.1.0": [
    "Guard 架構",
    "引入 PreTransactionGuard，支援交易前的唯讀檢查。",
  ],
  "v2.0.0": [
    "錢包策略",
    "引入依錢包設定的規則、QuarantineVault 與 CompliantStableCoin（fUSD）。",
  ],
  "v1.0.0": [
    "首次發布",
    "加入 OFAC 名單查核與可程式化策略。",
  ],
};

export default function ContentChangelogTW() {
  return (
    <>
      <section className="cl-hero fio-page-hero">
        <div className="container">
          <div className="page-study"><StudioImage subject="release" compact priority /></div>
          <div className="reveal">
            <p className="micro">更新日誌</p>
            <h1 className="display">協議的<span>演進</span></h1>
            <p className="lead" style={{ maxWidth: "600px", margin: "20px auto" }}>官網驗證資料、Sepolia 合約與 REST SDK 各自維護版本號。測試數量依各版本發布時的紀錄列出。</p>
            <ReleaseVersions candidate="候選版" />
          </div>
        </div>
      </section>
      <section className="section" style={{ paddingTop: 0 }}>
        <div className="container">
          <ReleaseHistory notes={notes} />
        </div>
      </section>
    </>
  );
}
