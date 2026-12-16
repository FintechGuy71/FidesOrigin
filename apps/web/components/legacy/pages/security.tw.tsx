import Link from "next/link";
import Image from "@/components/ArtImage";

export default function ContentSecurityTW() {
  return (
    <>
      <section className="sec-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" subject="security-review" lang="tw" priority />
        <div className="reveal">
          <p className="micro">安全</p>
          <h1 className="display">工程審查，<span>公開證據</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "margin": "20px auto 0" }}><a href="https://github.com/FintechGuy71/FidesOrigin/blob/main/docs/audit-history/FINAL_REPORT_2026-07-27.md">2026 年 7 月的報告</a>記錄了三輪內部工程審查。以下數字按輪次統計，涵蓋程式碼、設定及文件等方面的問題。</p>
        </div>
        <div className="audit-stats reveal">
          <div className="audit-stat">
            <div className="num">3</div>
            <div className="label">內部審查輪次</div>
          </div>
          <div className="audit-stat">
            <div className="num">158</div>
            <div className="label">第一輪發現項</div>
          </div>
          <div className="audit-stat">
            <div className="num">117+</div>
            <div className="label">第二輪發現項</div>
          </div>
          <div className="audit-stat">
            <div className="num">28+</div>
            <div className="label">第三輪發現項</div>
          </div>
        </div>
      </div>
    </section>

    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">2026 年 7 月 · 內部審查</p>
          <h2 className="h2 section-title">審查範圍與處理範例</h2>
          <p><Link href="/tw/changelog" prefetch={false}>v3.1.0 發布紀錄</Link>中的 53 項依該版本的修正範圍另行統計，不與以下數字相加。這些內部審查不構成第三方認證。</p>
        </div>

        <div className="audit-card reveal">
          <div className="audit-card-header">
            <h3>第一輪 · 智慧合約</h3>
            <span className="audit-badge badge-success">已完成</span>
          </div>
          <p style={{ "color": "var(--text-secondary)", "fontSize": "0.875rem", "marginBottom": "16px" }}>團隊檢查了合約權限、儲存及例外處理，共記錄 158 項問題。</p>
          <ul className="audit-list">
            <li><span className="severity sev-critical">嚴重</span> BaseFacet 中的 Diamond Storage 衝突 — 透過遷移至 Diamond Storage 模式解決</li>
            <li><span className="severity sev-high">高</span> claimFunds 溢位異常 — 修復時間戳計算中的溢位</li>
            <li><span className="severity sev-high">高</span> postTransferHook 存取控制 — 恢復正確的權限檢查</li>
            <li><span className="severity sev-medium">中</span> DiamondCut 提案取消 — 新增 cancelDiamondCutProposal()</li>
            <li><span className="severity sev-medium">中</span> CompliantStableCoin 無聲失敗 — 移除 OPERATOR_ROLE 依賴</li>
          </ul>
        </div>

        <div className="audit-card reveal">
          <div className="audit-card-header">
            <h3>第二輪 · 應用與基礎設施</h3>
            <span className="audit-badge badge-success">已完成</span>
          </div>
          <p style={{ "color": "var(--text-secondary)", "fontSize": "0.875rem", "marginBottom": "16px" }}>團隊檢查了網站、後端及基礎設施，記錄了至少 117 項問題。</p>
          <ul className="audit-list">
            <li><span className="severity sev-high">高</span> CacheService.get() 崩潰 — 移除無效的 .decode() 呼叫</li>
            <li><span className="severity sev-high">高</span> JWT token 類型驗證 — 新增類型校驗</li>
            <li><span className="severity sev-medium">中</span> ContextVar 單例修復 — 改為模組層級實例</li>
            <li><span className="severity sev-medium">中</span> 登入回應驗證 — 修復 Pydantic schema</li>
            <li><span className="severity sev-medium">中</span> WebSocket 驗證前連線 — 新增連線數量限制</li>
          </ul>
        </div>

        <div className="audit-card reveal">
          <div className="audit-card-header">
            <h3>第三輪 · 工程實務</h3>
            <span className="audit-badge badge-success">已完成</span>
          </div>
          <p style={{ "color": "var(--text-secondary)", "fontSize": "0.875rem", "marginBottom": "16px" }}>團隊參考業界機構發布的公開指引，記錄了至少 28 項問題。這些機構並未執行本次審查。</p>
          <ul className="audit-list">
            <li><span className="severity sev-medium">中</span> K8s Role 權限 — 限縮為僅可讀取特定 Secret</li>
            <li><span className="severity sev-medium">中</span> 容器映像版本固定 — 新增 BASE_IMAGE build-arg</li>
            <li><span className="severity sev-low">低</span> CI 審計嚴格性 — 移除 pnpm audit 後的 || true</li>
            <li><span className="severity sev-low">低</span> Git 清理 — 將部署產物加入 .gitignore</li>
            <li><span className="severity sev-low">低</span> CSP nonce 產生 — 改為每請求隨機產生，不再寫死</li>
          </ul>
        </div>
      </div>
    </section>

    <section className="section">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">安全功能</p>
          <h2 className="h2 section-title">縱深防禦</h2>
        </div>
        <div className="security-grid">
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" /></svg>
            </div>
            <h3>基於角色的治理</h3>
            <p>合約管理採用明確的角色，並在已實作的路徑中使用時間鎖操作。整合前請核對已部署的角色持有者與各操作的延遲。</p>
          </div>
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" /></svg>
            </div>
            <h3>按操作設定時間鎖</h3>
            <p>敏感操作定義各自的延遲與緊急路徑。請以目前合約為準，不要假設所有操作使用同一個延遲。</p>
          </div>
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
            </div>
            <h3>公開驗證與監控</h3>
            <p>可透過驗證中心、公開統計與發布證據檢查目前狀態。監控覆蓋範圍與告警時機取決於實際部署配置。</p>
          </div>
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
            </div>
            <h3>可檢查源碼</h3>
            <p>可查閱合約原始碼與部署紀錄。請在對應的區塊瀏覽器中核對編譯器設定及驗證狀態。</p>
          </div>
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4m0 5c0 2.21-3.582 4-8 4s-8-1.79-8-4" /></svg>
            </div>
            <h3>升級邊界</h3>
            <p>Diamond 與代理組件具有明確的升級路徑與儲存約束。可升級性本身會引入風險，需要經過測試的治理流程。</p>
          </div>
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>
            </div>
            <h3>最小權限存取</h3>
            <p>OpenZeppelin AccessControl 用於分離權限，但管理金鑰仍是安全關鍵。應實施最小權限並審查角色分配。</p>
          </div>
        </div>
      </div>
    </section>
    </>
  );
}
