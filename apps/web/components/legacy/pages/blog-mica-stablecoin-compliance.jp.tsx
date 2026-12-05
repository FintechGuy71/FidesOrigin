/* Auto-generated from public/jp/blog/mica-stablecoin-compliance.html — do not edit by hand. */
import BlogNav from "../BlogNav";

const PAGE_CSS = `
.blog-article { padding: 140px 0 60px; }
    .blog-article .container { max-width: 800px; }
    .blog-article h1 { font-size: clamp(1.8rem, 4vw, 2.5rem); font-weight: 700; line-height: 1.2; margin-bottom: 16px; }
    .blog-meta { display: flex; align-items: center; gap: 16px; margin-bottom: 32px; color: var(--text-muted); font-size: 0.875rem; }
    .blog-meta .tag { background: var(--accent-dim); color: var(--accent); padding: 2px 10px; border-radius: 4px; font-size: 0.75rem; font-weight: 600; }
    .blog-content h2 { font-size: 1.4rem; font-weight: 600; margin: 48px 0 20px; padding-bottom: 12px; border-bottom: 1px solid var(--border); }
    .blog-content h3 { font-size: 1.1rem; font-weight: 600; margin: 32px 0 12px; color: var(--accent); }
    .blog-content p { color: var(--text-secondary); line-height: 1.8; margin-bottom: 20px; }
    .blog-content ul, .blog-content ol { color: var(--text-secondary); line-height: 1.8; margin-bottom: 20px; padding-left: 24px; }
    .blog-content li { margin-bottom: 8px; }
    .blog-content code { font-family: var(--font-mono); font-size: 0.85em; background: var(--bg-elevated); padding: 2px 6px; border-radius: 4px; color: var(--accent); }
    .blog-content pre { background: var(--bg-elevated); border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 20px; overflow-x: auto; font-family: var(--font-mono); font-size: 0.8rem; line-height: 1.7; color: var(--text-secondary); margin: 20px 0; }
    .blog-content blockquote { border-left: 1px solid var(--accent); padding-left: 20px; margin: 24px 0; color: var(--text-secondary); font-style: normal; }
    .blog-content .source-link { display: inline-flex; align-items: center; min-height: 44px; max-width: 100%; color: var(--accent); text-decoration: underline; text-underline-offset: 3px; overflow-wrap: anywhere; }
`;

export default function ContentBlogMicaStablecoinComplianceJP() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />

    <article className="blog-article">
      <div className="container">
        <div className="reveal">
          <p className="micro">ブログ · 規制</p>
          <h1>MiCA の<br />ステーブルコイン<br />規制</h1>
          <div className="blog-meta">
            <span>2026年7月</span>
            <span className="tag">規制</span>
            <span>6分で読めます</span>
          </div>
        </div>

        <div className="blog-content reveal">
          <p>欧州規則（EU）2023/1114、いわゆる暗号資産市場規制（MiCA）は、資産参照トークン（ART）と電子マネートークン（EMT）に異なる制度を設けています。アーキテクチャより先に分類を行う必要があります。ART は EMT ではなく、他の価値・権利またはその組み合わせを参照して安定した価値を維持しようとするものです。EMT は単一の法定通貨を参照します。適用除外やその他の金融サービス法も確認してください。</p>

          <h2>ART と EMT の義務は同一ではない</h2>

          <p>すべてのステーブルコインに同じ認可、リザーブ、償還ルールを当てはめる1つのチェックリストは誤解を招きます。</p>

          <ul>
            <li><strong>ART：</strong>対象発行者は適切な認可を取得し、ガバナンス、開示、自己資本、常時維持するリザーブ資産などに対応します。第39条は恒久的な償還権を定め、発行者の詳細なポリシーに基づき、参照資産の市場価値に相当する資金または参照資産の交付で償還します。一律の額面償還ではありません。</li>
            <li><strong>EMT：</strong>発行者は認可を受けた信用機関または電子マネー機関である必要があります。資金受領時の額面発行、保有者の請求に応じた随時・額面償還、ホワイトペーパー、資金保全、投資などの義務が適用されます。</li>
            <li><strong>継続的監督：</strong>ガバナンス、報告、復旧・償還計画、重要性評価により追加要件が生じる場合があります。ESMA、EBA、各国主管当局の役割は異なります。</li>
          </ul>

          <h2>MiCA を指定技術スタックに置き換えない</h2>

          <p>法的義務には証拠に裏付けられた実装が必要ですが、ここで概説する規定は、特定のベンダー、オラクル、移転スクリーニング方式を一律に指定するものではありません。</p>

          <ol>
            <li><strong>一律のオンチェーンスクリーニング規則ではない：</strong>MiCA がすべてのトークン移転に決定論的なオンチェーンスクリーニングを求めると説明しないでください。AML/CFT、制限措置管理、情報伝達義務には個別の法的・運用分析が必要です。</li>
            <li><strong>指定されたリザーブ証明製品ではない：</strong>Chainlink Proof of Reserve や日次オンチェーンアテステーションを MiCA の一律要件として説明しないでください。リザーブ構成、評価、カストディ、報告、保証には、トークン分類と適用規則に適した証拠が必要です。</li>
            <li><strong>一般的な発行者 CASP ライセンスではない：</strong>ART・EMT 発行を「CASP ライセンスが必要」という一文に還元しないでください。発行者の地位、活動、トークン分類、主管当局が認可経路を決定します。</li>
          </ol>

          <h2>適合ラベルではなく証拠アーキテクチャを設計する</h2>

          <p>有効な実装は、レビュー済みの各義務を責任者、制御、独立レビュー可能な証拠にマッピングします。</p>

          <ul>
            <li><strong>分類・認可記録：</strong>法的分析、事業者の許可、ホワイトペーパーの版、監督当局とのやり取りをトークンコントラクト外に保持します。</li>
            <li><strong>リザーブ・償還証拠：</strong>トークン供給量をカストディ、銀行、評価、会計、保証記録と照合し、償還ポリシー、請求、決済記録、例外、復旧・償還計画を保持します。</li>
            <li><strong>トークン制御証拠：</strong>実際の対象入口、ロール、ポリシー版、スイッチ状態、リスクデータ来歴、テスト結果を明示します。イベントとレシートは保護された運用記録を補完しますが、置き換えるものではありません。</li>
          </ul>

          <h2>ソースに沿った FidesOrigin の範囲</h2>

          <p>CompliantStableCoin のソースは、<code>_update</code> の対象移転チェック、独立したミント・バーンフック、ロール管理、ローカル上限・受取人 KYC 設定、独立したエンジンとローカルポリシーのスイッチを実装しています。移転後フックは非ブロッキングです。これらはレビュー済み統合を支援できますが、リザーブ会計、償還運用、MiCA 認可パッケージを構成するものではありません。</p>

          <pre tabIndex={0}><code>// Source-aligned constructor excerpt
{"\n"}constructor(
{"\n    "}string memory name,
{"\n    "}string memory symbol,
{"\n    "}address _complianceEngine
{"\n"}) ERC20(name, symbol) &#123;
{"\n    "}if (_complianceEngine == address(0)) revert InvalidAddress();
{"\n    "}complianceEngine = IAssetCompliance(_complianceEngine);
{"\n    "}// Role grants and default policy continue in source.
{"\n"}&#125;</code></pre>

          <blockquote>FidesOrigin はレビュー済みトークンポリシーの実行と証拠入力の生成を支援できますが、資産分類、認可取得、リザーブ資産の証明、MiCA 適合の認証を行うものではありません。</blockquote>

          <h2>実務的なレビュー手順</h2>

          <p>法律顧問による ART／EMT 分類と義務マトリクスから開始し、発行者・サービスプロバイダーの役割、リザーブ・償還プロセスを確認します。その後、実際に実装されている技術的制御だけを設定・テストし、オンチェーンとオフチェーンの証拠を独立に照合します。EBA・ESMA の最新資料と登録簿も継続的に確認してください。</p>

          <h2>一次資料</h2>
          <ul>
            <li><a href="https://eur-lex.europa.eu/eli/reg/2023/1114/oj/eng" target="_blank" rel="noreferrer" className="source-link">EUR-Lex：欧州規則（EU）2023/1114（MiCA）</a></li>
            <li><a href="https://eur-lex.europa.eu/EN/legal-content/summary/european-crypto-assets-regulation-mica.html" target="_blank" rel="noreferrer" className="source-link">EUR-Lex：欧州暗号資産規制の概要</a></li>
            <li><a href="https://www.eba.europa.eu/regulation-and-policy/asset-referenced-and-e-money-tokens-mica" target="_blank" rel="noreferrer" className="source-link">EBA：MiCA の資産参照トークン・電子マネートークン</a></li>
            <li><a href="https://www.esma.europa.eu/esmas-activities/digital-finance-and-innovation/markets-crypto-assets-regulation-mica" target="_blank" rel="noreferrer" className="source-link">ESMA：MiCA 実施措置と登録簿</a></li>
          </ul>

        </div>

      </div>
    </article>
  
      <BlogNav locale="jp" back="ブログに戻る" prevLabel="前の記事" nextLabel="次の記事" prev={ { href: "/blog/hong-kong-stablecoin-license", title: "" } } next={ { href: "/blog/why-on-chain-compliance", title: "なぜオンチェーンか：API ベースコンプライアンスの終焉" } } />
    </>
  );
}
