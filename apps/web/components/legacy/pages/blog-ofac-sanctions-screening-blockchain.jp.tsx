/* Auto-generated from public/jp/blog/ofac-sanctions-screening-blockchain.html — do not edit by hand. */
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
    .blog-content blockquote { border-left: 1px solid var(--accent); padding-left: 20px; margin: 24px 0; color: var(--text-secondary); font-style: normal; }
    .blog-content .source-link { display: inline-flex; align-items: center; min-height: 44px; max-width: 100%; color: var(--accent); text-decoration: underline; text-underline-offset: 3px; overflow-wrap: anywhere; }
`;

export default function ContentBlogOfacSanctionsScreeningBlockchainJP() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />

    <article className="blog-article">
      <div className="container">
        <div className="reveal">
          <p className="micro">ブログ · 制裁</p>
          <h1>OFAC<br />スクリーニング<br />制御</h1>
          <div className="blog-meta">
            <span>2026年7月</span>
            <span className="tag">コンプライアンス</span>
            <span>6分で読めます</span>
          </div>
        </div>

        <div className="blog-content reveal">
          <p>OFAC 制裁義務は、米国人およびその他の米国管轄下にある主体に適用されます。その他の主体も、個別の制裁プログラムによる制限や制裁リスクに直面する場合があり、独自の法的分析が必要です。デジタル通貨取引によってこれらの義務が消えることはありません。したがって、世界中のすべてのプロトコルに同一の義務があると主張するのではなく、管轄権、制裁プログラム、主体、取引の分析から統合を開始する必要があります。</p>

          <h2>制裁リストはリスクの全体ではない</h2>

          <p>OFAC の仮想通貨ガイダンスは、SDN リスト、その他の OFAC 制裁リスト、顧客デューデリジェンス、取引スクリーニング、リスクベースの再スクリーニングを説明しています。次の境界が重要です。</p>

          <ul>
            <li><strong>リストは動的：</strong>識別子、氏名、公表されたデジタル通貨アドレスは更新されます。ソース版または取得時刻を記録し、更新と過去の遡及確認の手順を定義します。</li>
            <li><strong>ブロック対象は記載主体だけではない：</strong>OFAC の 50% ルールでは、1人以上のブロック対象者が直接・間接、単独・合計で50%以上を所有する事業体は、個別に記載されていなくてもブロック対象となります。</li>
            <li><strong>ウォレット照合は完全な本人判断ではない：</strong>潜在的な一致、所有権、顧客情報、取引背景を調査します。公表アドレス集合に一致しないことは、主体や取引が認可されていることの証明にはなりません。</li>
          </ul>

          <h2>多層的なスクリーニングワークフローを設計する</h2>

          <ol>
            <li><strong>範囲と責任：</strong>適切な法律顧問と、適用制裁プログラム、禁止・許可行為、責任主体、エスカレーション経路を特定します。</li>
            <li><strong>ソースと照合のガバナンス：</strong>リストソース、取得・更新責任者、あいまい・識別子照合、誤検知調査、リスクベースの再スクリーニングを記録します。</li>
            <li><strong>判断と対応：</strong>取引を許可、拒否、ブロック、エスカレーション、報告する条件を定義します。財産のブロック、取引拒否、技術的な資金隔離は、相互に代替できる法的結果ではありません。</li>
            <li><strong>証拠とレビュー：</strong>データスナップショット、判断理由、レビュー担当者の操作、関連する顧客・所有権証拠、事実関係に応じたライセンス・除外・報告記録を保持します。</li>
          </ol>

          <h2>オンチェーン制御の役割と限界</h2>

          <p>トークンまたはルーターは、対象となるコントラクト呼び出しで設定済みのアドレスポリシー判断を実行できます。ただし、統合の境界を明示する必要があります。</p>

          <ul>
            <li><strong>適用範囲：</strong>実際の入口、直接呼び出し、代替ルーター、バッチパス、スイッチ状態、依存先不可用をテストし、すべての取引パスをカバーすると主張しないでください。</li>
            <li><strong>判断の来歴：</strong>イベントまたはレシートを、レジストリ版、ポリシー版、ソース時刻、保護されたオフチェーン案件記録に関連付けます。</li>
            <li><strong>運用制御：</strong>所有権調査、顧客デューデリジェンス、ブロックチェーン分析、案件レビュー、報告、ライセンス手続きを適切な運用システムに保持します。</li>
          </ul>

          <h2>ソースに沿った FidesOrigin の境界</h2>

          <p>FidesOrigin のレジストリ・ポリシーインターフェースは、設定済みのアドレスリスクと制裁フラグを表現できます。CompliantStableCoin のソースは、ローカルポリシーとエンジンのスイッチに応じて、対象となる移転、ミント、バーンのパスで制御を呼び出します。これらのコンポーネントは、OFAC リストの来歴を自律的に証明したり、50% ルールの所有権を判断したり、常に最新の Chainlink Functions 統合を確立したりするものではありません。</p>

          <blockquote>FidesOrigin は設定済みアドレスポリシー判断の実行と証拠入力の保持を支援できますが、OFAC 管轄権の成立、すべてのブロック対象者の特定、制裁コンプライアンスを保証するものではありません。</blockquote>

          <h2>実務的なレビュー手順</h2>

          <p>法律顧問による適用性マトリクスから開始し、データソースと更新責任者を棚卸しし、真の一致と誤検知をテストします。対象実行パスと無効状態を検証し、エスカレーション、報告、記録保持の手順を文書化します。リスト、所有権、製品、制裁プログラムが変化した場合は統合を再評価してください。</p>

          <h2>一次資料</h2>
          <ul>
            <li><a href="https://ofac.treasury.gov/media/913571/download" target="_blank" rel="noreferrer" className="source-link">OFAC：仮想通貨業界向け制裁コンプライアンスガイダンス</a></li>
            <li><a href="https://ofac.treasury.gov/faqs/topic/1626" target="_blank" rel="noreferrer" className="source-link">OFAC：仮想通貨に関する質問（FAQ 560 を含む）</a></li>
            <li><a href="https://ofac.treasury.gov/faqs/all-faqs" target="_blank" rel="noreferrer" className="source-link">OFAC：FAQ と 50% ルールガイダンス</a></li>
          </ul>

        </div>

      </div>
    </article>
  
      <BlogNav locale="jp" back="ブログに戻る" prevLabel="前の記事" nextLabel="次の記事" prev={ { href: "/blog/travel-rule-on-chain", title: "" } } next={ { href: "/blog/hong-kong-stablecoin-license", title: "" } } />
    </>
  );
}
