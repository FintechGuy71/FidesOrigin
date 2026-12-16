import Link from "next/link";
import Image from "@/components/ArtImage";

export default function ContentUseCasesStablecoinComplianceJP() {
  return (
    <>
      <section className="uc-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" subject="use-case-stablecoin" lang="jp" priority />
        <div className="reveal">
          <p className="micro">ユースケース</p>
          <h1 className="display">ステーブルコイン<br /><span>実行制御</span></h1>
          <p className="lead" style={{ "maxWidth": "700px", "marginTop": "20px" }}>対象となるミント、バーン、移転パスに、トークンレベルの上限、KYC 状態、リスクエンジンフックを設定します。レビュー済みの義務を、有効な制御、データソース、保持する証拠にマッピングします。</p>
        </div>
      </div>
    </section>

    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="uc-grid">
          <div className="reveal">
            <h2 className="h2">課題</h2>
            <p className="body-sm" style={{ "marginTop": "16px" }}>ステーブルコインの制御は、トークンコントラクト、身元プロバイダー、リスクデータソース、運用プロセスにまたがります。適用される義務と、各義務の証拠を提供するコンポーネントを特定する必要があります。</p>
            <p className="body-sm" style={{ "marginTop": "16px" }}>オンチェーンフックは対象呼び出しで設定済みポリシーを実行できます。制裁リストの適用範囲、リザーブ管理、トラベルルールのデータ交換、発行者認可には、別個の統合と法的レビューが必要です。</p>

            <h2 className="h2" style={{ "marginTop": "48px" }}>ソリューション</h2>
            <ul className="uc-checklist" style={{ "marginTop": "16px" }}>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 対象となる移転、ミント、バーンのパスで設定済み制御を呼び出し</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> エンジンとローカルポリシーの独立したスイッチと明示的な無効状態</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 該当パスでの取引上限、1日の上限、受取人 KYC の確認</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> データソースと更新責任者を明示したリスクレジストリ統合</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 独立したレビューを支えるイベントと取引レシート</li>
            </ul>
          </div>
          <div className="reveal">
            <div className="uc-code fio-ticks">
              <div className="uc-code-header">
                <span>CompliantStableCoin.sol</span>
                <span>Solidity ^0.8.20</span>
              </div>
              <pre tabIndex={0}><span className="comment">// Source-aligned constructor excerpt</span>
{"\n"}<span className="kw">contract</span> <span className="type">MyStableCoin</span> <span className="kw">is</span> <span className="type">CompliantStableCoin</span> &#123;
{"\n"}
{"\n    "}<span className="kw">constructor</span>(<span className="kw">address</span> engine)
{"\n        "}<span className="type">CompliantStableCoin</span>(
{"\n            "}<span className="str">"MyStable"</span>,
{"\n            "}<span className="str">"MST"</span>,
{"\n            "}engine
{"\n        "}) &#123;&#125;
{"\n"}
{"\n    "}<span className="comment">// Base: 6 decimals; role-controlled mint and burn</span>
{"\n    "}<span className="comment">// Engine and local-policy switches are independent</span>
{"\n"}&#125;</pre>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">統合スコープ</p>
          <h2 className="h2 section-title">トークン制御と運用上の境界</h2>
        </div>
        <div className="uc-features">
          <div className="uc-feature reveal">
            <h3>MiCA 義務のマッピング</h3>
            <p>リザーブ証拠の要件をトークンポリシーやスクリーニングフックとは別に記録し、管轄区域に応じた法的・運用レビューを行います。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>香港要件のマッピング</h3>
            <p>レビュー済みの発行者義務を技術的制御と運用証拠にマッピングします。ライセンスと発行者プロセスはトークンコントラクト外に残ります。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>制裁データ統合</h3>
            <p>対象呼び出しにレジストリベースのアドレススクリーニングを設定し、データソース、更新責任者、データが利用できないまたは古い場合の扱いを明示します。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>トラベルルール統合の境界</h3>
            <p>送付人・受取人データの交換と VASP デューデリジェンスには別個のプロセスが必要です。トークンフックだけでトラベルルールは実装されません。</p>
          </div>
        </div>
      </div>
    </section>

    <section className="section">
      <div className="container">
        <div className="cta-section reveal">
          <h2 className="h1">ステーブルコイン統合を評価</h2>
          <p>トークンソース、有効なポリシースイッチ、データソース、発行モデルに必要なオフチェーン証拠を確認してください。</p>
          <div className="cta-buttons">
            <a href="https://github.com/FintechGuy71/FidesOrigin/blob/main/apps/contracts/contracts/examples/CompliantStableCoin.sol" target="_blank" rel="noreferrer" className="btn btn-primary">コントラクトソースを確認</a>
            <Link href="/jp/contact" className="btn btn-secondary" prefetch={false}>技術チームに相談</Link>
          </div>
        </div>
      </div>
    </section>
    </>
  );
}
