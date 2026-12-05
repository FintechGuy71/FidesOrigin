/* Auto-generated from public/jp/blog/hong-kong-stablecoin-license.html — do not edit by hand. */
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

export default function ContentBlogHongKongStablecoinLicenseJP() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />

    <article className="blog-article">
      <div className="container">
        <div className="reveal">
          <p className="micro">ブログ · 規制</p>
          <h1>香港の<br />ステーブルコイン<br />規制</h1>
          <div className="blog-meta">
            <span>2026年7月</span>
            <span className="tag">規制</span>
            <span>6分で読めます</span>
          </div>
        </div>

        <div className="blog-content reveal">
          <p>香港のステーブルコイン条例（第656章）は2025年8月1日に施行され、規制対象となるステーブルコイン活動のライセンス制度を確立しました。香港金融管理局（HKMA）は2026年4月10日に最初の発行者ライセンスを付与しました。現在のライセンス状況は、製品発表や技術統合から推測せず、HKMA の登録簿で確認する必要があります。</p>

          <h2>規制の適用範囲から確認する</h2>

          <p>この制度は、香港での法定通貨参照ステーブルコインの発行や、香港ドル参照ステーブルコインの国外発行を含む、特定の規制対象活動をカバーします。流通、マーケティング、その他の活動は、条例と最新の HKMA 資料に基づき個別に分析します。ソフトウェアプロバイダーは、発行者がそのコントラクトを使用するだけでライセンス主体になるわけではありません。</p>

          <p>ライセンスと継続的監督の枠組みは、トークン移転だけに限定されません。</p>

          <ul>
            <li><strong>認可とガバナンス：</strong>申請者またはライセンス保有者が、法定基準、財務資源、所有権、経営陣、リスク管理に責任を負います。</li>
            <li><strong>リザーブと償還：</strong>指定ステーブルコインはリザーブ資産による完全な裏付けと、適切な分別・リスク管理が必要です。保有者は額面での償還権を持ち、Monetary Authority の別段の同意がない限り、有効な償還請求は通常1営業日以内に処理されます。</li>
            <li><strong>運用と保証：</strong>開示、監査、報告、AML/CFT 管理、インシデント対応、記録保持は引き続き運用上の責任です。</li>
          </ul>

          <h2>運用証拠とトークン制御を分ける</h2>

          <p>公開台帳は一部の証拠を提供できますが、すべてのライセンス要件を証明できるわけではありません。</p>

          <ol>
            <li><strong>リザーブ証拠：</strong>オンチェーン供給量をカストディアン、銀行、評価、独立保証の記録と照合します。トークン残高だけでは、リザーブ資産の存在、所有権、品質、分別状態を証明できません。</li>
            <li><strong>償還証拠：</strong>請求キュー、承認、手数料、決済記録、例外、必要な同意を保持します。移転イベントは、償還プロセスがサービス義務を果たしたことを示しません。</li>
            <li><strong>AML/CFT 証拠：</strong>本人確認、モニタリング、調査、エスカレーション、報告の手順を記録します。「すべてのウォレットを継続監視する」「すべての疑わしい取引報告を自動化する」という表現に義務を還元しないでください。</li>
          </ol>

          <h2>FidesOrigin が担う領域</h2>

          <p>FidesOrigin は、レビュー済みの統合内で技術的制御と証拠入力を提供できます。CompliantStableCoin のソースは、<code>_update</code> の対象移転チェック、独立したミント・バーンフック、ロール管理、ローカル上限・受取人 KYC 設定、独立したエンジンとローカルポリシーのスイッチを定義しています。</p>

          <ul>
            <li><strong>対象実行パス：</strong>普遍的なカバレッジを主張せず、実際のトークン入口、スイッチ状態、ロール、障害時の動作をテストします。</li>
            <li><strong>リスクデータガバナンス：</strong>設定済みレジストリ、来歴、更新責任者、鮮度、データ不可用時の動作を記録します。ソースは常に最新の Chainlink Functions 統合を示すものではありません。</li>
            <li><strong>証拠出力：</strong>イベントと取引レシートを保護されたコンプライアンス記録への入力として使用します。移転後フックは非ブロッキングであり、別個の隔離コンポーネントはすべての疑わしい移転に対する一律の処理ではありません。</li>
          </ul>

          <blockquote>デプロイは技術的制御と証拠入力を提供できますが、それだけで HKMA ライセンスの取得、リザーブ裏付けの成立、法的コンプライアンスの認証を行うものではありません。</blockquote>

          <h2>実務的なレビュー手順</h2>

          <p>法律顧問による適用範囲のレビューと義務マトリクスから開始します。各義務を責任者、技術的・運用的制御、独立レビュー用の保持証拠にマッピングします。その後、デプロイ設定、ロール割当、スイッチ状態、照合手順、インシデント対応、HKMA の最新登録簿を確認します。</p>

          <h2>一次資料</h2>
          <ul>
            <li><a href="https://www.hkma.gov.hk/eng/news-and-media/press-releases/2025/07/20250729-4/" target="_blank" rel="noreferrer" className="source-link">HKMA：ステーブルコイン発行者規制制度の実施</a></li>
            <li><a href="https://www.hkma.gov.hk/media/eng/doc/key-functions/ifc/stablecoin-issuers/Guideline_on_supervision_of_licensed_stablecoin_issuers_eng.pdf" target="_blank" rel="noreferrer" className="source-link">HKMA：ライセンス保有ステーブルコイン発行者の監督ガイドライン</a></li>
            <li><a href="https://www.hkma.gov.hk/media/eng/doc/key-functions/ifc/stablecoin-issuers/Explanatory_Notes_on_Licensing_of_Stablecoin_Issuers_eng.pdf" target="_blank" rel="noreferrer" className="source-link">HKMA：ステーブルコイン発行者ライセンスの説明書</a></li>
            <li><a href="https://www.hkma.gov.hk/eng/news-and-media/press-releases/2026/04/20260410-4/" target="_blank" rel="noreferrer" className="source-link">HKMA：2026年4月10日の最初のステーブルコイン発行者ライセンス付与</a></li>
            <li><a href="https://www.hkma.gov.hk/eng/key-functions/international-financial-centre/stablecoin-issuers/" target="_blank" rel="noreferrer" className="source-link">HKMA：規制制度とライセンス保有発行者の登録簿</a></li>
          </ul>

        </div>

      </div>
    </article>
  
      <BlogNav locale="jp" back="ブログに戻る" prevLabel="前の記事" nextLabel="次の記事" prev={ { href: "/blog/ofac-sanctions-screening-blockchain", title: "" } } next={ { href: "/blog/mica-stablecoin-compliance", title: "" } } />
    </>
  );
}
