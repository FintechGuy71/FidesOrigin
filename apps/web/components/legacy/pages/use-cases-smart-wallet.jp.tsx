/* Auto-generated from public/jp/use-cases/smart-wallet.html — do not edit by hand. */
import Image from "@/components/ArtImage";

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
       已上移到 css/legacy.css（共享）：这套类名跨 4 个 use-cases 家族 +
       case-studies 共用，原先每个页面各写一份且数值不一致
       （#5c6370 对比度仅 3.23:1、#c678dd 紫色破坏金色体系、缺 .str/.num）。
       此处不再重复定义。 */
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
    @media (max-width: 900px) {
      .uc-grid { grid-template-columns: 1fr; }
      .uc-features { grid-template-columns: 1fr; }
    }
`;

export default function ContentUseCasesSmartWalletJP() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />

    <section className="uc-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" src="/art/use-case-smart-wallet.webp" alt="" width={1024} height={900} priority />
        <div className="reveal">
          <p className="micro">ユースケース</p>
          <h1 className="display">スマートウォレット<br /><span>実行制御</span></h1>
          <p className="lead" style={{ "maxWidth": "700px", "marginTop": "20px" }}>例示ウォレットの直接実行パスと署名リレー実行パスにポリシーチェックを適用します。適用範囲は、想定した ERC-4337 統合ではなく、実装済みの入口、有効なフック、ローカルポリシーで決まります。</p>
        </div>
      </div>
    </section>

    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="uc-grid">
          <div className="reveal">
            <h2 className="h2">課題</h2>
            <p className="body-sm" style={{ "marginTop": "16px" }}>スマートウォレットは、所有者の直接呼び出し、署名リレー実行、バッチ操作を提供できます。実装された各入口に、明示的なポリシーパスと障害時の動作が必要です。</p>
            <p className="body-sm" style={{ "marginTop": "16px" }}>リポジトリの例示ウォレットは ERC-4337 アカウント検証の実装ではありません。EntryPoint アダプター、セッションキー、委任権限には、別個のソース、セキュリティレビュー、テストが必要です。</p>

            <h2 className="h2" style={{ "marginTop": "48px" }}>ソリューション</h2>
            <ul className="uc-checklist" style={{ "marginTop": "16px" }}>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 構造化された Operation 入力による直接・署名リレー実行</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 所有者が管理するターゲット許可リスト、価値上限、1日のトークン上限</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 実行前フックの失敗は対象操作を阻止、実行後フックの失敗は操作を巻き戻さない</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 例示ウォレットのコンプライアンスエンジン変更に2日間のタイムロック</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 明示的なコンプライアンススイッチとデプロイごとの適用範囲テスト</li>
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
          <p className="micro">実装済みの例</p>
          <h2 className="h2 section-title">実行パスと統合の境界</h2>
        </div>
        <div className="uc-features">
          <div className="uc-feature reveal">
            <h3>直接実行と署名実行</h3>
            <p>例示ソースは所有者実行と EIP-191 署名リレー実行を提供します。リプレイ防止にはチェーン ID、ウォレットアドレス、nonce、salt、期限を含みます。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>構造化された操作制御</h3>
            <p>Operation 入力にはターゲット、value、トークン、トークン数量、calldata が含まれます。検査するフィールドと呼び出しセマンティクスは設定済みエンジンが決定します。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>所有者ポリシーの境界</h3>
            <p>例ではターゲット許可リスト、取引・1日の上限をサポートします。コンプライアンス有効化スイッチと運用ロールには明示的なガバナンスが必要です。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>ERC-4337 と委任の境界</h3>
            <p>EntryPoint 検証やセッションキーの実装はここでは主張しません。これらには別個の実装と独立したテストが必要です。</p>
          </div>
        </div>
      </div>
    </section>

    <section className="section">
      <div className="container">
        <div className="cta-section reveal">
          <h2 className="h1">スマートウォレット統合を評価</h2>
          <p>例示ソースを確認し、デプロイに必要な実行パス、ロール、スイッチ、証拠をテストしてください。</p>
          <div className="cta-buttons">
            <a href="https://github.com/FintechGuy71/FidesOrigin/blob/main/apps/contracts/contracts/examples/CompliantSmartWalletBase.sol" target="_blank" rel="noreferrer" className="btn btn-primary">コントラクトソースを確認</a>
            <a href="mailto:contact@fidesorigin.com" className="btn btn-secondary">技術チームに相談</a>
          </div>
        </div>
      </div>
    </section>

    </>
  );
}
