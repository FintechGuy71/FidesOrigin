import { StudioImage } from "@/components/art/Studio";
import Link from "next/link";

export default function ContentDocsJP() {
  return (
    <>
<div className="docs-layout">
    <button className="docs-sidebar-toggle" id="sidebarToggle" aria-expanded="false">
      <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
      ドキュメントメニュー
      <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 9l6 6 6-6" /></svg>
    </button>
    <aside className="docs-sidebar" id="docsSidebar">
      <div className="docs-sidebar-title">ドキュメント</div>
      <ul className="docs-nav-tree">
        <li><Link href="/jp/docs" className="active" prefetch={false}>概要</Link></li>
        <li><Link href="/jp/docs/api" prefetch={false}>API リファレンス</Link></li>
        <li><Link href="/jp/docs/sdk" prefetch={false}>SDK</Link></li>
        <li><Link href="/jp/demo" prefetch={false}>デモ</Link></li>
      </ul>
      <div className="docs-sidebar-title">リソース</div>
      <ul className="docs-nav-tree">
        <li><Link href="/jp/blog" prefetch={false}>ブログ</Link></li>
        <li><a href="https://github.com/FintechGuy71/FidesOrigin" target="_blank" rel="noopener">GitHub</a></li>
        <li><Link href="/jp/verification" prefetch={false}>公開検証</Link></li>
      </ul>
    </aside>


    <div className="docs-content">
      <div className="docs-study"><StudioImage subject="manual" compact priority /></div>
      <h1>ドキュメント <span className="docs-version">Sepolia デプロイ v3.1.0</span></h1>
      <p className="docs-lead">明示的なオンチェーンリスクチェックの統合、現在の Sepolia デプロイの確認、各制御の実行境界の理解に必要な情報をまとめています。</p>

      <div className="docs-cards">
        <Link href="/jp/docs/api" className="docs-card" prefetch={false}>
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
          </div>
          <h2>API リファレンス</h2>
          <p>REST API では、単一・一括のアドレス照会、公開統計の取得、ルール管理が可能です。</p>
        </Link>
        <Link href="/jp/docs/sdk" className="docs-card" prefetch={false}>
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" /></svg>
          </div>
          <h2>SDK</h2>
          <p>ウォレット統合、アドレススクリーニング、Guard 統合、イベント購読用 JavaScript SDK。</p>
        </Link>
        <Link href="/jp/demo" className="docs-card" prefetch={false}>
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" /><path strokeLinecap="round" strokeLinejoin="round" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
          </div>
          <h2>デモ</h2>
          <p>公開 API でアドレスを照会し、リスクスコアと根拠を確認できます。</p>
        </Link>
        <a href="https://github.com/FintechGuy71/FidesOrigin" className="docs-card" target="_blank" rel="noopener">
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" /></svg>
          </div>
          <h2>GitHub</h2>
          <p>ソースコード、イシュー、コントリビューション。</p>
        </a>
      </div>

      <h2>クイックスタート</h2>

      <h3>1. アドレスをチェック</h3>
      <p className="docs-note">サーバー側でアドレスと読み取り用のキーを指定します。キーなしで試す場合は<Link href="/jp/docs/api#public" prefetch={false}>公開 API をご利用ください</Link>。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>cURL</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>curl https://fidesorigin.com/api/v1/address/0x.../risk \
{"\n  "}-H "X-API-Key: YOUR_API_KEY"</code></pre>
      </div>

      <h3>2. SDK をインストール</h3>
      <p className="docs-note">SDK は GitHub Packages で配布されています。インストールコマンドを実行する前に、<Link href="/jp/docs/sdk#rest-sdk" prefetch={false}>SDK インストールガイド</Link>でレジストリとアクセストークンを設定してください。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Shell</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>npm install @fintechguy71/fidesorigin-sdk@0.6.1 --save-exact</code></pre>
      </div>

      <h3>3. Solidity 統合</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Solidity ^0.8.20</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>import "./CompliantStableCoin.sol";
{"\n"}
{"\n"}contract MyToken is CompliantStableCoin &#123;
{"\n    "}constructor(address engine) CompliantStableCoin("MyToken", "MTK", engine) &#123;&#125;
{"\n"}&#125;</code></pre>
      </div>
      <p className="docs-note"><strong>ソースの準備：</strong><code>apps/contracts/contracts/examples/CompliantStableCoin.sol</code> を依存関係とともに Hardhat プロジェクトへコピーしてください。ワークスペースのコントラクトパッケージは非公開であり、公開 npm 依存関係ではありません。<code>IAssetCompliance</code> を実装した非ゼロの <code>engine</code> アドレスを渡してください。</p>

      <h2>主要概念</h2>
      <div className="docs-concept-grid">
        <div className="docs-concept">
          <h3>オンチェーンのリスク制御</h3>
          <p>リスクチェックは統合されたコントラクト呼び出し内で実行され、外部インターフェースだけに依存しません。決定論的で、独立に検証できます。</p>
        </div>
        <div className="docs-concept">
          <h3>トランザクション前 Guard</h3>
          <p>Guard は読み取り専用呼び出しでアドレスとトランザクションインテントを評価します。ブロック／警告のしきい値は設定可能で、返された評価をどう実行に反映するかは統合側が決定します。ガスと認可は呼び出しコンテキストに依存します。</p>
        </div>
        <div className="docs-concept">
          <h3>リスクティア</h3>
          <p>5 レベル：UNKNOWN、LOW、MEDIUM、HIGH、CRITICAL。統合側がティアとスコアを設定済みのアクションへマッピングし、Guard はブロック／警告のしきい値を適用します。</p>
        </div>
        <div className="docs-concept">
          <h3>ポリシー・エンジン</h3>
          <p>アセットごとに設定可能なルール：最大取引金額、日次制限、制裁アドレスのブロック、KYC 要件、クールダウン期間。</p>
        </div>
        <div className="docs-concept">
          <h3>隔離ボールト</h3>
          <p>統合パス上の送金は、設定された制御フローに従ってレビュー対象のエスクローに置くことができます。</p>
        </div>
        <div className="docs-concept">
          <h3>コンプライアンスルール</h3>
          <p>権限のある担当者は REST API で登録済みのリスク判定ルールを設定できます。オンチェーンの送金ポリシーは別途設定します。</p>
        </div>
      </div>

      <h2>Sepolia テストネット<wbr />コントラクト</h2>
      <p>Sepolia テストネット（chainId: 11155111）でプロトコルとやり取りできます。</p>
      <p className="docs-note"><strong>レジストリ v3.1.0：</strong>Sepolia はテストネットです。統合前に現在のレジストリとコントラクトインターフェースを確認してください。過去のアドレスは相互に代替できません。</p>
      <div className="docs-table-wrap" tabIndex={0}>
        <table className="docs-table docs-contract-table">
          <thead>
            <tr>
              <th>コントラクト</th>
              <th>アドレス</th>
              <th>タイプ</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td data-label="コントラクト">RiskRegistry (Proxy)</td>
              <td data-label="アドレス"><code className="copyable" data-copy="0x953f985f38f94d6159c0600d1f15D543895cE896" title="Click to copy">0x953f985f38f94d6159c0600d1f15D543895cE896</code></td>
              <td data-label="タイプ">UUPS プロキシ</td>
            </tr>
            <tr>
              <td data-label="コントラクト">PolicyEngine (Proxy)</td>
              <td data-label="アドレス"><code className="copyable" data-copy="0xCA12BB2daD2a6D429277823366D8C88a490EDDeA" title="Click to copy">0xCA12BB2daD2a6D429277823366D8C88a490EDDeA</code></td>
              <td data-label="タイプ">UUPS プロキシ</td>
            </tr>
            <tr>
              <td data-label="コントラクト">ComplianceEngine (Diamond)</td>
              <td data-label="アドレス"><code className="copyable" data-copy="0xdF36A8b16F064308eeDE21A740FAc4e87b724F0E" title="Click to copy">0xdF36A8b16F064308eeDE21A740FAc4e87b724F0E</code></td>
              <td data-label="タイプ">Diamond (EIP-2535)</td>
            </tr>
            <tr>
              <td data-label="コントラクト">QuarantineVault</td>
              <td data-label="アドレス"><code className="copyable" data-copy="0xa5Db586Fd93F49582405803eaB99C147267EfCbE" title="Click to copy">0xa5Db586Fd93F49582405803eaB99C147267EfCbE</code></td>
              <td data-label="タイプ">直接デプロイ</td>
            </tr>
            <tr>
              <td data-label="コントラクト">FidesCompliance (Proxy)</td>
              <td data-label="アドレス"><code className="copyable" data-copy="0x2625eA99A0E7D419b8051C4f2B3cC0b5d78d79D5" title="Click to copy">0x2625eA99A0E7D419b8051C4f2B3cC0b5d78d79D5</code></td>
              <td data-label="タイプ">UUPS プロキシ</td>
            </tr>
            <tr>
              <td data-label="コントラクト">CompliantStableCoin (fUSD)</td>
              <td data-label="アドレス"><code className="copyable" data-copy="0x2245A8FCf6aca017327eA8950Ba510e9596595E9" title="Click to copy">0x2245A8FCf6aca017327eA8950Ba510e9596595E9</code></td>
              <td data-label="タイプ">直接デプロイ</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>アーキテクチャ概要</h2>
      <div style={{ "background": "var(--bg-card)", "border": "1px solid var(--border)", "borderRadius": "0", "padding": "8px" }}>
        <div className="docs-arch-item">
          <div className="docs-arch-icon"><svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" /></svg></div>
          <div>
            <h3>RiskRegistry</h3>
            <p>Sepolia のサブグラフが索引化したオンチェーンのプロファイル数は <code>onchain_profiles_total</code> で確認できます。オフチェーンの <code>risk_addresses_total</code> は直近の Sepolia 審査データに含まれるアドレスを、要確認のものも含めて重複なく集計します。過去のリストと該当情報のない照会は除外します。 <Link href="/jp/verification" prefetch={false}>公開検証</Link></p>
          </div>
        </div>
        <div className="docs-arch-item">
          <div className="docs-arch-icon"><svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg></div>
          <div>
            <h3>ComplianceEngine</h3>
            <p><code>0xdF36...4F0E</code> の Diamond（EIP-2535）。ポリシー評価、転送フック、ホールド管理、隔離のオーケストレーションを提供します。</p>
          </div>
        </div>
        <div className="docs-arch-item">
          <div className="docs-arch-icon"><svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" /></svg></div>
          <div>
            <h3>PreTransactionGuard</h3>
            <p>設定可能なしきい値による読み取り専用リスク評価を提供します。GuardedComplianceEngine は評価結果をフォールバックエンジンと組み合わせられます。実際の統合でガス、認可、失敗時の動作を測定してください。</p>
          </div>
        </div>
        <div className="docs-arch-item">
          <div className="docs-arch-icon"><svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg></div>
          <div>
            <h3>CompliantStableCoin</h3>
            <p>組み込みコンプライアンス・フックを持つ ERC20 の例。独自のトークンに継承します。Sepolia の fUSD：<code>0x2245...95E9</code>。</p>
          </div>
        </div>
        <div className="docs-arch-item">
          <div className="docs-arch-icon"><svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" /></svg></div>
          <div>
            <h3>Subgraph</h3>
            <p>リアルタイム・クエリと分析のためのオンチェーン・イベントのインデックス。</p>
          </div>
        </div>
      </div>
    </div>
  </div>
    </>
  );
}
