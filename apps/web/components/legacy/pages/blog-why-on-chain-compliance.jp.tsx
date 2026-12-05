/* Auto-generated from public/jp/blog/why-on-chain-compliance.html — do not edit by hand. */
import Link from "next/link";
import BlogNav from "../BlogNav";

const PAGE_CSS = `
.blog-hero {
      position: relative;
      padding: 160px 0 40px;
      overflow: hidden;
    }
    .blog-hero .glow {
      position: absolute;
      border-radius: 50%;
      filter: blur(100px);
      opacity: 0.08;
      pointer-events: none;
    }
    .blog-hero .glow-1 {
      width: 400px; height: 400px;
      background: var(--accent);
      top: -100px; right: -100px;
    }
    .blog-hero-content {
      position: relative;
      z-index: var(--z-content);
    }
    .blog-hero .display {
      font-size: clamp(2rem, 4.5vw, 3.2rem);
      font-weight: 700;
      line-height: 1.1;
      letter-spacing: -0.03em;
    }
    .blog-hero .display span {
      background: linear-gradient(135deg, var(--gold-bright) 0%, var(--fio-gold-2) 55%, var(--gold) 100%);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      background-clip: text;
    }
    .hr-fade {
      height: 1px;
      background: linear-gradient(90deg, transparent, var(--fio-border-light), transparent);
      margin: 0 auto;
      max-width: 800px;
    }
    .article {
      font-size: 1rem;
      line-height: 1.75;
      color: var(--text-secondary);
    }
    .article p { margin-bottom: 1.5rem; }
    .article h2 {
      color: var(--text);
      font-size: 1.5rem;
      font-weight: 600;
      margin-top: 2.5rem;
      margin-bottom: 1rem;
      letter-spacing: -0.02em;
    }
    .article h3 {
      color: var(--text);
      font-size: 1.125rem;
      font-weight: 600;
      margin-top: 2rem;
      margin-bottom: 0.75rem;
      letter-spacing: -0.01em;
    }
    .article ul { margin-bottom: 1.5rem; padding-left: 1.5rem; }
    .article ul li { margin-bottom: 0.5rem; }
    .article a { color: var(--accent); text-decoration: none; }
    .article a:hover { text-decoration: underline; }
    .article blockquote {
      border-left: 2px solid var(--accent);
      padding-left: 1.25rem;
      margin: 1.5rem 0;
      color: var(--text);
      font-weight: 500;
    }
    .article strong { color: var(--text); font-weight: 600; }
    .article em { color: var(--accent); font-style: italic; }
    .article .callout {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 1.25rem 1.5rem;
      margin: 1.5rem 0;
    }
    .article .callout p:last-child { margin-bottom: 0; }
    .blog-code-block {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      overflow: hidden;
      margin: 1.5rem 0;
    }
    .blog-code-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0.5rem 1rem;
      background: var(--bg-elevated);
      border-bottom: 1px solid var(--border);
      font-size: 0.8rem;
      color: var(--text-muted);
      font-family: var(--font-mono);
    }
    .blog-code-body {
      padding: 1rem;
      overflow-x: auto;
    }
    .blog-code-body pre {
      font-family: var(--font-mono);
      font-size: 0.8rem;
      line-height: 1.7;
      color: var(--text-secondary);
      margin: 0;
    }
    .tk-keyword { color: var(--code-kw); }
    .tk-type { color: var(--code-type); }
    .tk-func { color: var(--code-func); }
    .tk-comment { color: var(--code-comment); }
    .tk-string { color: var(--code-str); }
    .blog-cta {
      text-align: center;
      padding: 80px 40px;
    }
    .blog-cta .btn-primary {
      background: var(--accent);
      color: var(--bg);
      box-shadow: none;
    }
    .blog-cta .btn-primary:hover {
      background: var(--gold);
      transform: translateY(-1px);
    }
    @media (max-width: 600px) {
      .blog-hero { padding: 120px 0 30px; }
      .blog-code-body pre { white-space: pre-wrap; word-break: break-all; }
    }
    .article ul, .article ol { color: var(--text-secondary); line-height: 1.8; margin: 0 0 24px; padding-left: 24px; }
    .article li { margin-bottom: 10px; }
    .article .source-link { display: inline-flex; align-items: center; min-height: 44px; max-width: 100%; color: var(--accent); text-decoration: underline; text-underline-offset: 3px; overflow-wrap: anywhere; }
`;

export default function ContentBlogWhyOnChainComplianceJP() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />


    <section className="blog-hero fio-page-hero">
      <div className="glow glow-1"></div>
      <div className="container blog-hero-content">
        <div className="reveal">
          <p className="micro">ブログ — 2026年6月 · アーキテクチャ · 6分</p>
          <h1 className="display">オンチェーン<br /><span>制御の境界</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "marginTop": "20px" }}>オンチェーン実行とオフチェーンサービスは、コンプライアンスシステムの異なる課題を解決します。各層の保証、証拠、障害時の動作を明示する必要があります。</p>
        </div>
      </div>
    </section>

    <div className="hr-fade"></div>


    <article className="article container" style={{ "maxWidth": "720px", "paddingTop": "60px", "paddingBottom": "60px" }}>
      <p>コンプライアンスアーキテクチャは、外部 API とスマートコントラクトの二者択一として語られがちですが、この枠組みは実際の設計作業を隠します。身元、所有権、分析、調査、報告、取引実行には異なる信頼・証拠要件があります。堅牢なシステムは各責任を明示的な層に割り当て、層間の連携を記録します。</p>

      <h2>判断の境界から確認する</h2>

      <p>外部サービスは顧客記録、所有権データ、ブロックチェーン分析、アナリストレビューで判断を補強できます。コントラクトは、実際にフックを呼び出すパスで設定済みポリシーを実行できます。一方の能力が他方を自動的に提供することはありません。</p>

      <ul>
        <li><strong>オフチェーンサービス：</strong>身元・所有権証拠、動的分析、案件処理、報告、許可・認可対応を管理します。</li>
        <li><strong>オンチェーン制御：</strong>利用可能なチェーン状態を読み、対象実行パスでアトミックな成功・リバートのセマンティクスにより決定論的ルールを適用します。</li>
        <li><strong>証拠システム：</strong>ソース版、ポリシー版、取引レシート、保護された運用記録を関連付け、不要な個人データを公開しません。</li>
      </ul>

      <h2>スローガンではなく信頼性を測定する</h2>

      <p>高速性、可用性、信頼性はアーキテクチャによって自動的に得られるものではありません。完全なパスに測定・障害モデルを構築します。</p>

      <ol>
        <li><strong>遅延：</strong>サービス呼び出し、キュー、RPC アクセス、gas、ブロック確定、データ同期を測定し、想定した API 遅延や確定時間で観測を代替しません。</li>
        <li><strong>可用性：</strong>タイムアウト、冪等性、レート制限、サーキットブレーカー、リトライ責任、手動レビュー、依存先障害時に許可・拒否・キュー・ブロックのいずれを行うかを定義します。</li>
        <li><strong>信頼とガバナンス：</strong>ソース来歴、更新ロール、アクセス制御、アップグレード、スイッチ状態、監査アクセス、判断再現に必要なチェーン状態を記録します。</li>
      </ol>

      <h2>オンチェーン制御が保証できること</h2>

      <p>同一のチェーン状態と入力に対し、決定論的なコントラクトロジックは同一の実行結果を生成します。統合トークンまたはルーターがポリシーフックを呼び出す場合、不合格のチェックはその呼び出しをリバートでき、レシートや実装済みイベントが公開実行証拠を提供します。</p>

      <p>この保証には境界があります。現実の身元、受益所有権、法的認可、ソース完全性、データ鮮度、未統合入口、無効スイッチ、オフチェーン報告をそれだけで示すものではありません。</p>

      <div className="callout">
        <p><strong>境界：</strong>コントラクトは対象パスでどのロジックが実行されたかを証明できますが、すべての現実事実を証明したり、未統合パスを保護したりすることはできません。</p>
      </div>

      <h2>多層リファレンスアーキテクチャ</h2>

      <ul>
        <li><strong>ソース層：</strong>権威あるリスト、顧客・所有権記録、分析、アテステーションとその来歴。</li>
        <li><strong>判断層：</strong>レビュー済みルール、案件判断、ポリシー版、更新ロール、レジストリ同期。</li>
        <li><strong>実行層：</strong>設定済みポリシーを実際に呼び出すトークン、ウォレット、ルーターの入口。</li>
        <li><strong>証拠層：</strong>レシート、実装済みイベント、ソース時刻、レビュー操作、保護された運用記録。</li>
      </ul>

      <h2>ソースに沿った FidesOrigin の実装</h2>

      <p>CompliantStableCoin のソースは、<code>_update</code> 内でゼロアドレス以外の移転に <code>_checkCompliance</code> を呼び出します。ミント・バーンには別のフックがあり、ローカルポリシーとエンジンフックには独立したスイッチがあります。移転後フックは非ブロッキングです。以下の抜粋は、架空の継承インターフェースではなく、これらのセマンティクスを保持します。</p>

      <div className="blog-code-block">
        <div className="blog-code-header">
          <span>CompliantStableCoin.sol</span>
          <span>Solidity ^0.8.20</span>
        </div>
        <div className="blog-code-body">
<pre tabIndex={0}><span className="tk-comment">// Source-aligned execution excerpt</span>
{"\n"}<span className="tk-keyword">function</span> <span className="tk-func">_update</span>(
{"\n    "}<span className="tk-keyword">address</span> from,
{"\n    "}<span className="tk-keyword">address</span> to,
{"\n    "}<span className="tk-keyword">uint256</span> amount
{"\n"}) <span className="tk-keyword">internal virtual override</span> &#123;
{"\n    "}<span className="tk-keyword">if</span> (from != <span className="tk-keyword">address</span>(0) &amp;&amp; to != <span className="tk-keyword">address</span>(0)) &#123;
{"\n        "}<span className="tk-func">_checkCompliance</span>(from, to, amount);
{"\n    "}&#125;
{"\n    "}<span className="tk-keyword">super</span>.<span className="tk-func">_update</span>(from, to, amount);
{"\n    "}<span className="tk-comment">// Daily accounting and a non-blocking post-hook follow.</span>
{"\n"}&#125;</pre>
        </div>
      </div>

      <p>対象実行パスは利用可能なチェーン状態を読むことで、コントラクト実行中の HTTP 要求を回避できます。ただし、設定済みレジストリ、上流更新プロセス、RPC・ネットワーク状態、有効なポリシー状態への依存は残り、テストと監視が必要です。</p>

      <h2>レビューチェックリスト</h2>

      <p>すべての入口と無効状態を棚卸しし、ロール、アップグレード、データ来歴、鮮度、障害時の動作を検証します。実行前後のフック結果を独立にテストし、身元、所有権、調査、報告の保護されたオフチェーン証拠を保持します。デプロイに適した法的・セキュリティレビューを受けてください。</p>

      <h2>実装リファレンス</h2>
      <ul>
        <li><a href="https://github.com/FintechGuy71/FidesOrigin/blob/main/apps/contracts/contracts/examples/CompliantStableCoin.sol" target="_blank" rel="noreferrer" className="source-link">CompliantStableCoin.sol——トークン統合ソース</a></li>
        <li><a href="https://github.com/FintechGuy71/FidesOrigin/blob/main/apps/contracts/contracts/FidesCompliance.sol" target="_blank" rel="noreferrer" className="source-link">FidesCompliance.sol——プログラマブルコンプライアンスソース</a></li>
      </ul>
</article>

    <div className="hr-fade"></div>


    <section className="blog-cta">
      <div className="container" style={{ "maxWidth": "600px" }}>
        <h2 className="h2" style={{ "marginBottom": "16px" }}>実行境界をレビュー</h2>
        <p className="lead" style={{ "marginBottom": "32px" }}>実際のコントラクトインターフェースを確認し、デプロイ前に対象呼び出し、ロール、スイッチ、運用証拠を整理します。</p>
        <div style={{ "display": "flex", "gap": "12px", "justifyContent": "center", "flexWrap": "wrap" }}>
          <Link href="/jp/docs" className="btn btn-primary" prefetch={false}>統合ドキュメントを読む</Link>
          <a href="mailto:contact@fidesorigin.com" className="btn btn-secondary">技術チームに相談</a>
        </div>
      </div>
    </section>

      <BlogNav locale="jp" back="ブログに戻る" prevLabel="前の記事" nextLabel="次の記事" prev={ { href: "/blog/mica-stablecoin-compliance", title: "" } }  />
    </>
  );
}
