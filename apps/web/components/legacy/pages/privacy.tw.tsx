export default function ContentPrivacyTW() {
  return (
    <>
      <div className="legal-page">
    <div className="container">
      <h1>隱私政策</h1>
      <p className="last-updated">更新於 2026 年 12 月 16 日</p>

      <section className="legal-section">
        <h2>1. 概述</h2>
        <p>FidesOrigin 提供網站、鏈下地址篩查服務及 Sepolia 測試網智慧合約。本政策說明各項服務如何處理資料。</p>
      </section>

      <section className="legal-section">
        <h2>2. 我們收集的信息</h2>
        <p><strong>地址篩查</strong> 您送出公開查詢時，瀏覽器會透過 /api/v1/public/risk-check 的請求網址傳送地址與網路。後端可讀取公開的鏈上資料，在鏈下建立或更新該網路的地址紀錄，並快取風險評分、等級與因素。服務日誌可能包含請求資訊。查詢不會發起鏈上交易。</p>
        <p><strong>聯絡表單</strong> 為了回覆您的問題，我們會儲存透過 /api/v1/contact 提交的姓名、工作信箱、留言，以及您選填的公司與使用情境。紀錄另含提交時間和伺服器可見的 IP 位址。</p>
        <p><strong>帳號與存取控制</strong> 我們在管理員登入時處理使用者名稱和密碼，並處理工作階段權杖、受限介面的 API 金鑰與登入嘗試紀錄。我們依據請求的 IP 位址控制存取頻率，防止濫用。</p>
        <p><strong>錢包與網路</strong> 連接錢包後，網站會讀取公開地址與網路，以查詢合約，必要時會提示您切換至 Sepolia。查詢無需交易簽章或私鑰。公開的區塊鏈紀錄獨立於本服務，仍可在鏈上查閱。</p>
        <p><strong>Web Vitals 與可靠性</strong> Plausible 接收效能指標名稱、數值、評級、頁面路徑和導覽類型。用戶端錯誤事件記錄錯誤類別與頁面路徑。這些分析事件不包含待查地址、表單內容、查詢字串、錯誤訊息、堆疊、失敗資源網址、永久使用者識別碼或效能項目詳情。</p>
      </section>

      <section className="legal-section">
        <h2>3. 我們如何使用信息</h2>
        <ul>
          <li>提供和改進我們的服務</li>
          <li>響應支持請求</li>
          <li>分析網站使用模式</li>
          <li>遵守法律義務</li>
        </ul>
      </section>

      <section className="legal-section">
        <h2>4. Cookie</h2>
        <p>我們使用必要的 Cookie 維持管理員的登入狀態並驗證請求。工作階段權杖使用 HttpOnly Cookie。停用 Cookie 可能影響登入。瀏覽器還會在本次工作階段中快取上次驗證的公開統計值。我們不使用廣告追蹤 Cookie。</p>
      </section>

      <section className="legal-section">
        <h2>5. 第三方服務</h2>
        <ul>
          <li>Vercel 託管網站與 API 閘道，Render 託管後端服務。</li>
          <li>Plausible 處理效能和可靠性事件。</li>
          <li>The Graph 索引鏈上資料，RPC 服務商處理鏈上讀取請求。在地址查詢頁，若公開 API 無法傳回可用結果，瀏覽器可能直接將該地址傳送給 The Graph，查詢公開的 Sepolia 檔案。</li>
          <li>啟用後，Resend 和 Webhook 服務可發送諮詢通知，內容可能包括聯絡資訊、留言和 IP 位址。風險警示也可能包含待查地址及風險指標。</li>
        </ul>
      </section>

      <section className="legal-section">
        <h2>6. 數據安全</h2>
        <p>我們透過存取控制保護已儲存的諮詢紀錄和受限服務。請勿在公開查詢或聯絡表單中提交私鑰或 API 金鑰。</p>
      </section>

      <section className="legal-section">
        <h2>7. 您的權利</h2>
        <p>根據您所在的司法管轄區，您可能有權訪問、更正或刪除您的個人數據。請聯繫 <a href="mailto:privacy@fidesorigin.com">privacy@fidesorigin.com</a>。</p>
      </section>

      <section className="legal-section">
        <h2>8. 政策變更</h2>
        <p>我們可能會不時更新本政策。變更將發布在此頁面上，並更新日期。</p>
      </section>

      <section className="legal-section">
        <h2>9. 聯繫我們</h2>
        <p>隱私相關問題請聯繫 <a href="mailto:privacy@fidesorigin.com">privacy@fidesorigin.com</a>。</p>
      </section>
    </div>
  </div>
    </>
  );
}
