/* Auto-generated from public/jp/use-cases/rwa-tokenization.html — do not edit by hand. */
import Image from "@/components/ArtImage";
import Link from "next/link";

const PAGE_CSS = `
.uc-hero { padding: 140px 0 60px; }
    .uc-hero .display { font-size: clamp(2rem, 4.5vw, 3.2rem); }
    .uc-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 64px;
      align-items: center;
      margin-top: 48px;
    }
    /* .uc-code / .uc-code-header / .uc-code pre / .uc-code .{comment,kw,type,func,str,num}
       已上移到 css/legacy.css（共享）：case-studies.en.tsx 用同一套类名却
       没有 PAGE_CSS，导致该页代码块零样式。此处不再重复定义。 */
    .uc-features {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 20px;
      margin-top: 48px;
    }
    .uc-feature {
      padding: 24px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
    }
    .uc-feature h3 { font-size: 1rem; font-weight: 600; margin-bottom: 8px; }
    .uc-feature p { font-size: 0.875rem; color: var(--text-secondary); line-height: 1.6; }
    .uc-checklist { list-style: none; padding: 0; }
    .uc-checklist li {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      padding: 12px 0;
      border-bottom: 1px solid var(--fio-border-hairline);
      font-size: 0.9rem;
      color: var(--text-secondary);
    }
    .uc-checklist svg { width: 20px; height: 20px; color: var(--success); flex-shrink: 0; margin-top: 2px; }
    .reg-card {
      padding: 24px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      margin-bottom: 16px;
    }
    .reg-card h3 { font-size: 1rem; font-weight: 600; margin-bottom: 8px; color: var(--accent); }
    .reg-card p { font-size: 0.875rem; color: var(--text-secondary); line-height: 1.6; }
    @media (max-width: 900px) {
      .uc-grid { grid-template-columns: 1fr; }
      .uc-features { grid-template-columns: 1fr; }
    }
`;

export default function ContentUseCasesRwaTokenizationJP() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />


    <section className="uc-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" src="/art/use-case-rwa.webp" alt="" width={1024} height={900} priority />
        <div className="reveal">
          <p className="micro">ユースケース</p>
          <h1 className="display">RWA <span>移転制御</span></h1>
          <p className="lead" style={{ "maxWidth": "700px", "marginTop": "20px" }}>資格、管轄区域、移転の制御を明示するトークン化資産の統合を設計します。法的義務を、実際のアテステーションプロバイダー、ポリシーレジストリ、対象となるコントラクト呼び出しにマッピングします。</p>
        </div>
      </div>
    </section>


    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="uc-grid">
          <div className="reveal">
            <h2 className="h2">課題</h2>
            <p className="body-sm" style={{ "marginTop": "16px" }}>トークン化チームは、資産と移転ごとに適用される法的・投資家ルールを特定する必要があります。技術設計では、ルールの責任者、資格証拠のソース、更新プロセスを明確にする必要があります。</p>
            <p className="body-sm" style={{ "marginTop": "16px" }}>オンチェーンレジストリは承認済みルールを検査可能にしますが、それだけで投資家適格性、居住地、法的コンプライアンスを証明するものではありません。プロバイダー、失効、データ保護、デプロイガバナンスも統合の一部です。</p>

            <h2 className="h2" style={{ "marginTop": "48px" }}>ソリューション</h2>
            <ul className="uc-checklist" style={{ "marginTop": "16px" }}>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 資産ごとのポリシー識別子とバージョン管理された管轄区域ルール</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 対象となるトークン呼び出しでの資格証拠の確認</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 証明の発行、有効期限、失効、障害時の動作を明示</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> ロールベースのポリシー管理とレビュー済みのアップグレード経路</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 独立したレビューのための取引レシートとポリシー参照</li>
            </ul>
          </div>
          <div className="reveal">
            <div className="uc-code fio-ticks">
              <div className="uc-code-header">
                <span>RWAToken.sol</span>
                <span>例示インターフェース</span>
              </div>
              <pre tabIndex={0}><span className="comment">// Illustrative policy checks for covered token transfers</span>
{"\n"}<span className="kw">contract</span> <span className="type">RWAToken</span> <span className="kw">is</span> <span className="type">CompliantERC20</span> &#123;
{"\n"}
{"\n    "}<span className="kw">constructor</span>()
{"\n        "}<span className="type">CompliantERC20</span>(
{"\n            "}<span className="str">"Real Estate Token"</span>,
{"\n            "}<span className="str">"RET"</span>,
{"\n            "}<span className="num">18</span>,
{"\n            "}<span className="num">1_000_000</span> * <span className="num">1e18</span>
{"\n        "})
{"\n    "}&#123;&#125;
{"\n"}
{"\n    "}<span className="kw">function</span> <span className="func">_beforeTokenTransfer</span>(
{"\n        "}<span className="kw">address</span> from,
{"\n        "}<span className="kw">address</span> to,
{"\n        "}<span className="kw">uint256</span> amount
{"\n    "}) <span className="kw">internal override</span> &#123;
{"\n        "}<span className="comment">// Verify accredited investor status</span>
{"\n        "}<span className="kw">require</span>(
{"\n            "}fides.<span className="func">isAccredited</span>(to),
{"\n            "}<span className="str">"Recipient not accredited"</span>
{"\n        "});
{"\n"}
{"\n        "}<span className="comment">// Enforce jurisdiction restrictions</span>
{"\n        "}<span className="kw">require</span>(
{"\n            "}fides.<span className="func">isJurisdictionAllowed</span>(to),
{"\n            "}<span className="str">"Jurisdiction restricted"</span>
{"\n        "});
{"\n"}
{"\n        "}<span className="kw">super</span>.<span className="func">_beforeTokenTransfer</span>(from, to, amount);
{"\n    "}&#125;
{"\n"}&#125;</pre>
            </div>
          </div>
        </div>
      </div>
    </section>


    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">ポリシーマッピング</p>
          <h2 className="h2 section-title">義務を技術的制御にマッピング</h2>
        </div>
        <div className="uc-features">
          <div className="uc-feature reveal">
            <h3>投資家資格ルール</h3>
            <p>アテステーションインターフェースでレビュー済みの資格判定を表現します。法的基準とプロバイダーのプロセスはコントラクト外に残ります。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>管轄区域ごとのポリシー</h3>
            <p>資産と管轄区域ごとにレビュー済みの移転制限を割り当て、更新が保留中および将来の移転に与える影響をテストします。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>開示・報告インターフェース</h3>
            <p>必要なイベント、レシート、オフチェーンレポートを定義します。公開証明だけでは報告義務を満たせない場合があります。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>法的レビューの境界</h3>
            <p>Reg D、Reg S、MiCA、MAS、スイス DLT などの枠組みには、管轄区域ごとの分析が必要です。技術的制御だけでコンプライアンスが成立するわけではありません。</p>
          </div>
        </div>

        <div style={{ "marginTop": "48px" }}>
          <div className="reg-card reveal">
            <h3>資格証明のライフサイクル</h3>
            <p>発行、検証、有効期限、失効のセマンティクスを明示したアテステーションプロバイダーを統合します。対象呼び出しで証明を検証し、統合が使用するプロバイダーとレジストリのバージョンを記録します。</p>
          </div>
          <div className="reg-card reveal">
            <h3>管轄区域とメタデータの境界</h3>
            <p>明示的に必要とされない限り、居住・身元データを公開ペイロードに含めないようにします。メタデータ漏えいを評価し、ルール変更が既存保有者と保留中の移転に与える影響を定義します。</p>
          </div>
          <div className="reg-card reveal">
            <h3>KYC プロバイダー統合</h3>
            <p>プロバイダーはレジストリに資格証拠を書き込む、または参照できますが、ウォレットの帰属と証明の有効性は確認が必要です。直接呼び出し、代替エントリポイント、データ不可用は個別にテストします。</p>
          </div>
        </div>
      </div>
    </section>


    <section className="section">
      <div className="container">
        <div className="cta-section reveal">
          <h2 className="h1">RWA 統合を評価</h2>
          <p>テストネットコントラクト、アテステーションインターフェース、資産と管轄区域に必要なポリシー証拠を確認してください。</p>
          <div className="cta-buttons">
            <Link href="/jp/docs" className="btn btn-primary" prefetch={false}>ドキュメントを読む</Link>
            <a href="mailto:contact@fidesorigin.com" className="btn btn-secondary">営業に問い合わせ</a>
          </div>
        </div>
      </div>
    </section>

    </>
  );
}
