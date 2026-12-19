import { DocsEndpoints } from "./docs-endpoints";
import Link from "next/link";

export default function ContentDocsApiJP() {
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
        <li><Link href="/jp/docs" prefetch={false}>概要</Link></li>
        <li><Link href="/jp/docs/api" className="active" prefetch={false}>API リファレンス</Link></li>
        <li><Link href="/jp/docs/sdk" prefetch={false}>SDK</Link></li>
      </ul>
      <div className="docs-sidebar-title">リソース</div>
      <ul className="docs-nav-tree">
        <li><Link href="/jp/blog" prefetch={false}>ブログ</Link></li>
        <li><a href="https://github.com/FintechGuy71/FidesOrigin" target="_blank" rel="noopener">GitHub</a></li>
        <li><Link href="/jp/verification" prefetch={false}>公開検証</Link></li>
      </ul>
    </aside>


    <div className="docs-content">
      <h1>API リファレンス <span className="docs-version">REST API v1</span></h1>
      <p className="docs-lead">アドレス照会、オフチェーンの記録と Sepolia の索引データの比較、リスクルールの管理に使用します。</p>

      <h2>ベース URL</h2>
      <div className="docs-base-url">
        <code>https://api.fidesorigin.com/v1</code>
      </div>

      <h2>認証</h2>
      <p>認証が必要な照会には読み取り用キーを申請してください。ルールの変更には別途書き込み用キーが必要です。次のいずれかのヘッダーをサーバー側で設定し、ブラウザーのコードにはキーを含めないでください。 <Link href="/jp/contact" prefetch={false}>アクセス申請</Link></p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Header（Bearer）</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>Authorization: Bearer YOUR_API_KEY</code></pre>
      </div>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Header（X-API-Key）</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>X-API-Key: YOUR_API_KEY</code></pre>
      </div>

      <DocsEndpoints lang="jp" />

      <h2>Guard 連携（オンチェーン）</h2>
      <p><strong>PreTransactionGuard</strong> は REST エンドポイントではなく、コントラクト呼び出しによる読み取り専用のアドレスおよびトランザクションインテント評価を提供します。対応するクエリには<Link href="/jp/docs/sdk#guard" prefetch={false}>オンチェーン SDK</Link> を使用します。読み取り専用の結果は送金を実行せず、未統合パスを保護するものでもありません。トランザクション内部で呼び出す場合、実行コストと認可は呼び出しコンテキストに依存します。</p>

      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Solidity — Guard インターフェース抜粋</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>interface IPreTransactionGuard &#123;
{"\n    "}enum Action &#123; ALLOW, WARN, BLOCK &#125;
{"\n"}
{"\n    "}struct RiskAssessment &#123;
{"\n        "}Action action;
{"\n        "}uint256 riskScore;
{"\n        "}uint256 confidence;
{"\n        "}string reason;
{"\n        "}uint256 assessmentTime;
{"\n    "}&#125;
{"\n"}
{"\n    "}struct TransactionIntent &#123;
{"\n        "}address from;
{"\n        "}address to;
{"\n        "}uint256 value;
{"\n        "}address token;
{"\n        "}bytes data;
{"\n        "}uint256 chainId;
{"\n    "}&#125;
{"\n"}
{"\n    "}function assessAddress(address addr) external view returns (RiskAssessment memory);
{"\n    "}function assessTransaction(TransactionIntent calldata intent) external view returns (RiskAssessment memory);
{"\n    "}function assessBatch(address[] calldata addrs) external view returns (RiskAssessment[] memory);
{"\n    "}function currentMerkleRoot() external view returns (bytes32);
{"\n"}&#125;</code></pre>
      </div>
      <p className="docs-note"><code>apps/contracts/contracts/interfaces/IPreTransactionGuard.sol</code> からのインターフェース抜粋です。Guard の評価と下流の実行制御は、個別に設計する統合上の判断です。</p>

      <h2>エラーコード</h2>
      <div className="docs-table-wrap" tabIndex={0}>
        <table className="docs-table">
          <thead>
            <tr><th>コード</th><th>ステータス</th><th>説明</th></tr>
          </thead>
          <tbody>
            <tr><td><code>400</code></td><td>Bad Request</td><td>無効なリクエストパラメータ</td></tr>
            <tr><td><code>401</code></td><td>Unauthorized</td><td>API キーがないか無効</td></tr>
            <tr><td><code>403</code></td><td>Forbidden</td><td>状態変更リクエストの CSRF オリジンが許可されていません</td></tr>
            <tr><td><code>404</code></td><td>Not Found</td><td>アドレスまたはリソースが見つからない</td></tr>
            <tr><td><code>429</code></td><td>Rate Limited</td><td>全体または個別のリクエスト上限に達しました</td></tr>
            <tr><td><code>500</code></td><td>Server Error</td><td>内部サーバーエラー</td></tr>
            <tr><td><code>502</code></td><td>Bad Gateway</td><td>バックエンドプロキシが利用不可</td></tr>
          </tbody>
        </table>
      </div>

      <h2>レート制限</h2>
      <p>ゲートウェイ全体の既定の上限は IP アドレスごとに毎分 60 件です。次の公開 API には個別の上限もあり、各 API につき IP アドレスごとに毎分 20 件です。</p>
      <ul>
        <li><code>/public/stats</code></li>
        <li><code>/public/onchain-profiles</code></li>
        <li><code>/public/risk-check</code></li>
      </ul>
    </div>
  </div>
    </>
  );
}
