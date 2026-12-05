/* Auto-generated from public/jp/blog/travel-rule-on-chain.html — do not edit by hand. */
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

export default function ContentBlogTravelRuleOnChainJP() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />

      <article className="blog-article">
        <div className="container">
          <div className="reveal">
            <p className="micro">ブログ · 規制</p>
            <h1>トラベルルール<br className="jp-title-mobile-break" />の設計</h1>
            <div className="blog-meta">
              <span>2026年8月</span>
              <span className="tag">規制</span>
              <span>5分で読めます</span>
            </div>
          </div>

          <div className="blog-content reveal">
            <p>FATF 勧告16と仮想資産ガイダンスは、対象となる VASP およびその他の義務主体に、指定された送付人・受取人情報の取得、保持、伝達を求めます。管轄区域は特定の仮想資産移転に最大1,000米ドル／ユーロのデミニミス閾値を採用できますが、これは世界的な一律免除ではありません。実施、監督、記録保持義務は管轄区域ごとに異なります。</p>

            <p>適用範囲内の EU 移転では、欧州規則（EU）2023/1113、いわゆる資金移動規則（TFR）が、暗号資産サービスプロバイダー（CASP）が関与する場合の情報要件を定めます。域内の少額暗号資産移転も含まれ、自己ホスト型アドレスには別の規定があります。MiCA と TFR は別の法制度であり、同一の義務として扱うべきではありません。</p>

            <h2>移転フックより先に法的適用範囲を確認する</h2>

            <p>トラベルルールは主として、義務主体間の情報・カウンターパーティプロセスです。トークンコントラクトだけで法的適用範囲を判断することはできません。統合レビューでは、少なくとも次の3つを区別する必要があります。</p>

            <ul>
              <li><strong>必要情報：</strong>適用される枠組みが定める送付人・受取人のフィールド、検証義務、例外を特定します。</li>
              <li><strong>安全な交換：</strong>要求に従い、移転前または移転と同時に適切なチャネルで情報を伝達します。EU 規則は、個人情報を公開台帳のペイロードに直接埋め込むことを求めていません。</li>
              <li><strong>ガバナンスと記録：</strong>カウンターパーティデューデリジェンス、情報不足時の対応、アクセス制御、保持期間、データ保護責任を定義します。</li>
            </ul>

            <h2>API のみのワークフローに必要な明示的制御</h2>

            <p>二者間 API メッセージだけに依存するワークフローでも、ブロックチェーン決済と自己ホスト型ウォレットを処理する必要があります。設計上の問いは具体的です。</p>

            <ol>
              <li><strong>実行順序：</strong>承認、情報交換、決済のタイミングを定義します。一律の確定時間を想定せず、実際のサービスとネットワークの遅延を測定します。</li>
              <li><strong>ウォレットとカウンターパーティの境界：</strong>VASP または CASP が関与する場面、適用される自己ホスト型ウォレット規則、所有・管理証拠の扱いを特定します。</li>
              <li><strong>証拠の完全性：</strong>アクセス制御と完全性対策でオフチェーン記録を保護します。チェーンイベントは必要記録を補完できますが、自動的に置き換えるものではありません。</li>
            </ol>

            <h2>多層的な制御パターン</h2>

            <p>オンチェーン制御は、不要な個人データを公開せず、レビュー済みポリシーを実行する場合に有効です。</p>

            <ul>
              <li><strong>適格性アテステーション：</strong>発行者、有効期限、失効、ウォレット帰属のセマンティクスを明示し、レビュー済みの主張を参照します。</li>
              <li><strong>対象呼び出しのポリシーチェック：</strong>統合が実際にカバーするトークンまたはルーターのパスで設定済みルールを評価し、直接呼び出し、代替入口、無効化スイッチ、依存先不可用をテストします。</li>
              <li><strong>証拠参照：</strong>イベントと取引レシートをポリシーバージョンと保護されたオフチェーン記録に関連付け、身分証明書やトラベルルールのペイロードは公開しません。</li>
            </ul>

            <blockquote>オンチェーン制御は対象となる移転ポリシーを実行できますが、それだけでトラベルルールの情報交換やその他の法的義務を満たすものではありません。</blockquote>

            <h2>FidesOrigin 統合の評価</h2>

            <p>実装済みのインターフェースから確認します。CompliantStableCoin のソースは <code>_update</code> に対象移転ロジックを定義し、独立したミント・バーンフック、ローカルポリシー設定、エンジン有効化スイッチを提供します。設定済みレジストリ、データソース、ポリシーロール、移転後フックが失敗しても移転をブロックしない動作をレビューします。</p>

            <p>イベントとレシートは統合の証拠入力になります。VASP メッセージング、カウンターパーティデューデリジェンス、個人データ処理、管轄区域ごとの報告は別個の作業です。デプロイをコンプライアンス対応と説明する前に、これらの境界を文書化してください。</p>

            <h2>一次資料</h2>
            <ul>
              <li><a href="https://www.fatf-gafi.org/content/dam/fatf/documents/recommendations/Updated-Guidance-VA-VASP.pdf" target="_blank" rel="noreferrer" className="source-link">FATF：仮想資産・VASP のリスクベースアプローチに関する更新ガイダンス</a></li>
              <li><a href="https://www.fatf-gafi.org/en/publications/Fatfrecommendations/update-Recommendation-16-payment-transparency-june-2025.html" target="_blank" rel="noreferrer" className="source-link">FATF：2025年6月の勧告16改正（遵守期限は2030年）</a></li>
              <li><a href="https://eur-lex.europa.eu/eli/reg/2023/1113/oj/eng" target="_blank" rel="noreferrer" className="source-link">欧州連合：規則（EU）2023/1113（TFR）</a></li>
            </ul>

          </div>

        </div>
      </article>
      <BlogNav locale="jp" back="ブログに戻る" prevLabel="前の記事" nextLabel="次の記事"  next={ { href: "/blog/ofac-sanctions-screening-blockchain", title: "" } } />
    </>
  );
}
