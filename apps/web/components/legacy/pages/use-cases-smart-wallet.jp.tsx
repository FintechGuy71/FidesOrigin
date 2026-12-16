import Link from "next/link";
import Image from "@/components/ArtImage";

export default function ContentUseCasesSmartWalletJP() {
  return (
    <>
      <section className="uc-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" subject="use-case-smart-wallet" lang="jp" priority />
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
            <p className="body-sm" style={{ "marginTop": "16px" }}>リポジトリの例示ウォレットは ERC-4337 アカウント検証の実装ではありません。EntryPoint アダプター、セッションキー、委任権限には、別個のソース、セキュリティレビュー、テストが必要です。 現在の Sepolia デプロイ一覧に、このサンプルウォレットのアドレスはありません。</p>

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
            <Link href="/jp/contact" className="btn btn-secondary" prefetch={false}>技術チームに相談</Link>
          </div>
        </div>
      </div>
    </section>
    </>
  );
}
