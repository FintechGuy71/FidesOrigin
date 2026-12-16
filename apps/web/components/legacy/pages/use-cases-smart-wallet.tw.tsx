import Link from "next/link";
import Image from "@/components/ArtImage";

export default function ContentUseCasesSmartWalletTW() {
  return (
    <>
      <section className="uc-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" subject="use-case-smart-wallet" lang="tw" priority />
        <div className="reveal">
          <p className="micro">應用場景</p>
          <h1 className="display">智能錢包<br /><span>執行控制</span></h1>
          <p className="lead" style={{ "maxWidth": "700px", "marginTop": "20px" }}>將策略檢查應用於範例錢包的直接執行與簽章中繼執行路徑。覆蓋範圍由已實作的入口、已啟用的鉤子與本地策略決定，而非假定的 ERC-4337 整合。</p>
        </div>
      </div>
    </section>

    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="uc-grid">
          <div className="reveal">
            <h2 className="h2">挑戰</h2>
            <p className="body-sm" style={{ "marginTop": "16px" }}>智能錢包可提供擁有者直接呼叫、簽章中繼執行與批次操作。每個已實作的入口都需要明確的策略路徑與失敗行為。</p>
            <p className="body-sm" style={{ "marginTop": "16px" }}>儲存庫中的範例錢包並非 ERC-4337 帳戶驗證實作。EntryPoint 轉接器、Session Key 與委派權限需要獨立原始碼、安全審查與測試。 此範例錢包在目前的 Sepolia 部署清單中沒有合約地址。</p>

            <h2 className="h2" style={{ "marginTop": "48px" }}>解決方案</h2>
            <ul className="uc-checklist" style={{ "marginTop": "16px" }}>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 透過結構化 Operation 輸入執行直接與簽章中繼操作</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 由擁有者控制目標白名單、價值限額與每日代幣限額</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 前置執行鉤子失敗會阻止適用操作；後置鉤子失敗不會回滾操作</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 範例錢包的合規引擎變更採用兩天時間鎖</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 明確的合規開關與針對部署的覆蓋測試</li>
            </ul>
          </div>
          <div className="reveal">
            <div className="uc-code fio-ticks">
              <div className="uc-code-header">
                <span>CompliantSmartWalletBase.sol</span>
                <span>Solidity ^0.8.20</span>
              </div>
              <pre tabIndex={0}><span className="comment">// Source-aligned execution excerpt; not ERC-4337 validation</span>
{"\n"}<span className="kw">function</span> <span className="func">execute</span>(
{"\n    "}<span className="type">IWalletCompliance.Operation</span> <span className="kw">calldata</span> op
{"\n"}) <span className="kw">external</span> <span className="func">onlyOwner</span> <span className="func">compliantOp</span>(op) <span className="func">notEmergency</span> <span className="func">nonReentrant</span>
{"\n    "}<span className="kw">returns</span> (<span className="kw">bytes memory</span>) &#123;
{"\n        "}<span className="kw">return</span> <span className="func">_executeOperation</span>(op);
{"\n    "}&#125;</pre>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">已實作範例</p>
          <h2 className="h2 section-title">執行路徑與整合邊界</h2>
        </div>
        <div className="uc-features">
          <div className="uc-feature reveal">
            <h3>直接與簽章執行</h3>
            <p>範例原始碼提供擁有者執行與 EIP-191 簽章中繼執行。防重放設計包括鏈 ID、錢包地址、nonce、salt 與截止時間。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>結構化操作控制</h3>
            <p>Operation 輸入包含目標、原生幣價值、代幣、代幣數量與 calldata。具體檢查哪些欄位及呼叫語義由已配置的引擎決定。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>擁有者策略邊界</h3>
            <p>範例支援目標白名單及交易或每日限額。合規啟用開關與營運角色需要明確治理。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>ERC-4337 與委派邊界</h3>
            <p>此處不宣稱實作 EntryPoint 驗證或 Session Key。這些能力需要單獨實作與獨立測試。</p>
          </div>
        </div>
      </div>
    </section>

    <section className="section">
      <div className="container">
        <div className="cta-section reveal">
          <h2 className="h1">評估智能錢包整合</h2>
          <p>檢視範例原始碼，並測試部署所需的執行路徑、角色、開關與證據。</p>
          <div className="cta-buttons">
            <a href="https://github.com/FintechGuy71/FidesOrigin/blob/main/apps/contracts/contracts/examples/CompliantSmartWalletBase.sol" target="_blank" rel="noreferrer" className="btn btn-primary">檢視合約原始碼</a>
            <Link href="/tw/contact" className="btn btn-secondary" prefetch={false}>聯繫技術團隊</Link>
          </div>
        </div>
      </div>
    </section>
    </>
  );
}
