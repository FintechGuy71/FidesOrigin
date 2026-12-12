/* Auto-generated from public/jp/docs/sdk.html — do not edit by hand. */
import Link from "next/link";
import { WEBSITE_REACT_EXAMPLE } from "./docs-sdk-react-example";

export default function ContentDocsSdkJP() {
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
        <li><Link href="/jp/docs/api" prefetch={false}>API リファレンス</Link></li>
        <li><Link href="/jp/docs/sdk" className="active" prefetch={false}>SDK</Link></li>
      </ul>
      <div className="docs-sidebar-title">リソース</div>
      <ul className="docs-nav-tree">
        <li><Link href="/jp/blog" prefetch={false}>ブログ</Link></li>
        <li><a href="https://github.com/FintechGuy71/FidesOrigin" target="_blank" rel="noopener">GitHub</a></li>
        <li><Link href="/admin/dashboard" prefetch={false}>ダッシュボード</Link></li>
      </ul>
    </aside>


    <div className="docs-content">
      <h1>SDK <span className="docs-version">REST SDK v0.3.5</span></h1>
      <p className="docs-lead">REST API 統合、読み取り専用オンチェーンクエリ、明示的に設定するコントラクト制御のための JavaScript SDK。</p>

      <h2>Packages</h2>
      {/* ⚠ 元は style={{ gridTemplateColumns: "1fr 1fr" }}：レイヤー未所属のインライン
          スタイルは @layer 内の宣言に常に優先し、legacy.css の @media (max-width:600px)
          {.docs-cards{grid-template-columns:1fr}} を打ち破ってしまう —— モバイルでも
          2 列のまま、カードが約 160px 幅に潰れる。.docs-cards のベースラインは元々
          repeat(2,1fr) のため、ここで再宣言する必要はない。 */}
      <div className="docs-cards">
        <a href="#rest-sdk" className="docs-card">
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
          </div>
          <h3>REST SDK</h3>
          <p>API クライアント、リスクチェック、ルール管理、WebSocket ストリーミング。</p>
        </a>
        <a href="#on-chain-sdk" className="docs-card">
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" /></svg>
          </div>
          <h3>On-Chain SDK</h3>
          <p>直接のコントラクトクエリ、明示的な Guard 統合、互換イベントリスナー。</p>
        </a>
      </div>

      <h2 id="rest-sdk">インストール</h2>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>npm</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>npm install @fintechguy71/fidesorigin-sdk</code></pre>
      </div>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>yarn</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>yarn add @fintechguy71/fidesorigin-sdk</code></pre>
      </div>
      <p className="docs-note"><strong>パッケージの提供元:</strong> SDK は <strong>GitHub Packages</strong> に公開されています。インストール前に <code>.npmrc</code> へ <code>@fintechguy71:registry=https://npm.pkg.github.com</code> を追加し、GitHub トークンで認証すれば、上記コマンドでインストールできます。公共 npmjs.org へのミラーは次のステップです。</p>

      <h2>クイックスタート</h2>

      <h3>クライアントを初期化</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>import &#123; FidesOriginClient &#125; from '@fintechguy71/fidesorigin-sdk';
{"\n"}
{"\n"}const fides = new FidesOriginClient(&#123;
{"\n  "}baseUrl: 'https://fidesorigin.com',
{"\n  "}apiKey: 'YOUR_API_KEY',
{"\n  "}timeout: 30000
{"\n"}&#125;);</code></pre>
      </div>
      <p className="docs-note"><strong>注意：</strong>ブラウザ環境では公開 API キー（プレフィックス <code>pk_</code>）のみ使用できます。セキュリティ上、シークレットキーは厳格に禁止されます。</p>

      <h3>アドレスリスクをチェック</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>const result = await fides.checkRisk(&#123;
{"\n  "}address: '0x742d35Cc6634C0532925a3b844Bc9e7595f8dEee',
{"\n  "}chainId: 1  // または 'ethereum'、'sepolia'、11155111
{"\n"}&#125;);
{"\n"}
{"\n"}console.log(result.risk_level);   // 'low' | 'medium' | 'high' | 'critical'
{"\n"}console.log(result.risk_score);   // 0-100
{"\n"}console.log(result.risk_factors); // リスクフラグの配列</code></pre>
      </div>

      <h3>バッチリスクチェック</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>const batch = await fides.batchCheckRisk(&#123;
{"\n  "}addresses: [
{"\n    "}'0x742d35Cc6634C0532925a3b844Bc9e7595f8dEee',
{"\n    "}'0xdAC17F958D2ee523a2206206994597C13D831ec7'
{"\n  "}],
{"\n  "}chainId: 1
{"\n"}&#125;);
{"\n"}
{"\n"}console.log(batch.summary); // &#123; total, highRisk, mediumRisk, lowRisk &#125;</code></pre>
      </div>

      <h3>WebSocket ストリーミング</h3>
      <p className="docs-note"><strong>セルフホスト専用：</strong>公開 REST ゲートウェイは WebSocket ストリーミングを提供していません。個別に検証したバックエンド URL の設定が必要です。デフォルトの公開 <code>baseUrl</code> ではストリーミング接続を確立できません。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>const ws = fides.createWebSocket(&#123;
{"\n  "}url: 'wss://your-verified-backend/api/v1/monitor/stream',
{"\n  "}autoReconnect: true,
{"\n  "}reconnectInterval: 3000
{"\n"}&#125;);
{"\n"}
{"\n"}await ws.connect();
{"\n"}ws.subscribe(['risk.update', 'alert.new', 'rule.match']);
{"\n"}
{"\n"}ws.on('risk.update', (msg) =&gt; &#123;
{"\n  "}console.log('リスク更新:', msg.data.address, msg.data.risk);
{"\n"}&#125;);
{"\n"}
{"\n"}ws.on('alert.new', (msg) =&gt; &#123;
{"\n  "}console.log('新規アラート:', msg.data);
{"\n"}&#125;);</code></pre>
      </div>

      <h2>コア API</h2>
      <div className="docs-table-wrap" tabIndex={0}>
        <table className="docs-table">
          <thead>
            <tr><th>メソッド</th><th>戻り値</th><th>説明</th></tr>
          </thead>
          <tbody>
            <tr><td><code>checkRisk(input)</code></td><td>Promise&lt;RiskCheckResult&gt;</td><td>単一アドレスのリスク評価</td></tr>
            <tr><td><code>batchCheckRisk(input)</code></td><td>Promise&lt;BatchRiskCheckResult&gt;</td><td>アドレスの一括スクリーニング</td></tr>
            <tr><td><code>getAddressRisk(address)</code></td><td>Promise&lt;AddressRisk&gt;</td><td>アドレスの最新リスクスナップショットを取得</td></tr>
            <tr><td><code>getDashboardStats()</code></td><td>Promise&lt;DashboardStats&gt;</td><td>グローバルなコンプライアンス統計</td></tr>
            <tr><td><code>listRules(options?)</code></td><td>Promise&lt;RuleListResponse&gt;</td><td>コンプライアンスルールをページネーションで一覧</td></tr>
            <tr><td><code>createRule(req)</code></td><td>Promise&lt;Rule&gt;</td><td>新しいコンプライアンスルールを作成</td></tr>
            <tr><td><code>updateRule(id, req)</code></td><td>Promise&lt;Rule&gt;</td><td>既存のルールを更新</td></tr>
            <tr><td><code>deleteRule(id)</code></td><td>Promise&lt;void&gt;</td><td>コンプライアンスルールを削除</td></tr>
            <tr><td><code>createWebSocket(config?)</code></td><td>FidesOriginWebSocket</td><td>リアルタイム WebSocket 接続を作成</td></tr>
          </tbody>
        </table>
      </div>


      <h2 id="on-chain-sdk">On-Chain SDK <span className="docs-version">v0.1.0</span></h2>
      <p>コントラクトと直接連携するには、上記の GitHub Packages レジストリ設定で On-Chain SDK を使用します。読み取り専用の <code>eth_call</code> クエリ自体にトランザクション手数料は不要です。状態変更トランザクション内で view 関数を呼び出す場合は、そのトランザクション内でガスを消費します。</p>

      <h3>インストール</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>npm</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>npm install @fintechguy71/on-chain-sdk</code></pre>
      </div>

      <h3>On-Chain SDK の初期化</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>import &#123; FidesOriginSDK &#125; from '@fintechguy71/on-chain-sdk';
{"\n"}
{"\n"}import &#123; JsonRpcProvider &#125; from 'ethers';
{"\n"}
{"\n"}const provider = new JsonRpcProvider('https://ethereum-sepolia-rpc.publicnode.com');
{"\n"}
{"\n"}const addresses = &#123;
{"\n  "}complianceEngine: '0xdF36A8b16F064308eeDE21A740FAc4e87b724F0E',
{"\n  "}riskRegistry: '0x953f985f38f94d6159c0600d1f15D543895cE896',
{"\n  "}policyEngine: '0xCA12BB2daD2a6D429277823366D8C88a490EDDeA'
{"\n"}&#125;;
{"\n"}
{"\n"}const sdk = new FidesOriginSDK(addresses, provider);</code></pre>
      </div>

      <h3 id="guard">送金検証と Guard の境界</h3>
      <p><code>validateTransfer</code> は <code>complianceEngine</code> に設定したコントラクトを照会し、<strong>PreTransactionGuard</strong> を自動でデプロイまたは有効化するものではありません。選択したターゲットが <strong>GuardedComplianceEngine</strong> またはその他の互換統合を経由する場合にのみ、Guard が評価に参加します。</p>
      <p className="docs-note">読み取り専用の判定は送金を実行せず、後続トランザクションの成功を証明するものでもありません。ターゲットは view 関数でも呼び出し元を認可する場合があります。呼び出し元のコンテキスト、フォールバック動作、実行パスを確認し、実際の統合でガスを測定してください。</p>

      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript — 読み取り専用評価</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>import &#123; Decision &#125; from '@fintechguy71/on-chain-sdk';
{"\n"}
{"\n"}// サンプルアカウントを置き換え、ターゲットの呼び出し元認可を確認してください。
{"\n"}const sender = '0x0000000000000000000000000000000000000001';
{"\n"}const recipient = '0x0000000000000000000000000000000000000002';
{"\n"}const asset = '0x34c76eE51f3A063365279f510dA9503dF809D374';
{"\n"}const amount = 1_000_000n; // 基本単位。アセットの小数精度を使用してください。
{"\n"}
{"\n"}const validation = await sdk.validateTransfer(sender, recipient, amount, asset);
{"\n"}
{"\n"}if (validation.decision === Decision.BLOCK) &#123;
{"\n  "}console.warn('BLOCK 判定:', validation.reason);
{"\n"}&#125; else if (validation.decision === Decision.FLAG) &#123;
{"\n  "}console.warn('FLAG 判定:', validation.reason);
{"\n"}&#125;
{"\n"}
{"\n"}// ALLOW または FLAG の場合のみ true。トランザクションシミュレーションではありません。
{"\n"}const allowedOrFlagged = await sdk.wouldTransferSucceed(sender, recipient, amount, asset);
{"\n"}console.log('ALLOW または FLAG の評価:', allowedOrFlagged);</code></pre>
      </div>

      <h3>リスクプロファイル照会（読み取り専用）</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>const profile = await sdk.getRiskProfile(sender);
{"\n"}console.log(profile.riskScore, profile.tier, profile.isSanctioned);
{"\n"}
{"\n"}const sanctioned = await sdk.isSanctioned(sender);
{"\n"}const tier = await sdk.getRiskTier(sender);
{"\n"}const tags = await sdk.getTags(sender);</code></pre>
      </div>

      <h3>イベントリスナー</h3>
      <p className="docs-note">読み取り専用クエリはイベントを発行しません。これらのリスナーに依存する前に、統合された状態変更パスでターゲットデプロイが互換イベントシグネチャを発行することを確認してください。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>// 送金検証イベントを監視
{"\n"}const unsubscribe = sdk.onTransferValidated((asset, from, to, amount, decision, reason) =&gt; &#123;
{"\n  "}console.log(`Transfer $&#123;decision === Decision.ALLOW ? 'allowed' : 'blocked'&#125;: $&#123;reason&#125;`);
{"\n"}&#125;);
{"\n"}
{"\n"}// 制裁追加イベントを監視
{"\n"}const unsubSanction = sdk.onSanctionAdded((account, reason) =&gt; &#123;
{"\n  "}console.log('制裁追加:', account, reason);
{"\n"}&#125;);
{"\n"}
{"\n"}// クリーンアップ
{"\n"}unsubscribe();
{"\n"}unsubSanction();
{"\n"}sdk.removeAllListeners();</code></pre>
      </div>

      <h2>Solidity 統合</h2>
      <p>以下はソースに一致した継承例です。公開インストール可能なコントラクトパッケージを前提としません。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Solidity ^0.8.20</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>// SPDX-License-Identifier: MIT
{"\n"}pragma solidity ^0.8.20;
{"\n"}
{"\n"}import "./CompliantStableCoin.sol";
{"\n"}
{"\n"}contract MyStableCoin is CompliantStableCoin &#123;
{"\n    "}constructor(address engine)
{"\n        "}CompliantStableCoin("MyStableCoin", "MSC", engine)
{"\n    "}&#123;&#125;
{"\n"}&#125;</code></pre>
      </div>
      <p className="docs-note"><strong>ソースの準備：</strong><code>apps/contracts/contracts/examples/CompliantStableCoin.sol</code> を依存関係とともに Hardhat プロジェクトへコピーしてください。ワークスペースのコントラクトパッケージは非公開であり、公開 npm 依存関係ではありません。<code>IAssetCompliance</code> を実装した非ゼロの <code>engine</code> アドレスを渡し、発行者ポリシーは権限のあるコントラクトインターフェースから個別に設定してください。</p>

      <h2>型</h2>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>interface RiskCheckResult &#123;
{"\n  "}address: string;
{"\n  "}chain: string;
{"\n  "}risk_score: number;
{"\n  "}risk_level: 'low' | 'medium' | 'high' | 'critical';
{"\n  "}risk_factors: RiskFactor[];
{"\n  "}scores?: RiskScore[];
{"\n  "}addressType?: 'wallet' | 'contract' | 'exchange' | 'mixer' | 'unknown';
{"\n  "}timestamp?: string;
{"\n  "}relatedEntities?: Entity[];
{"\n  "}transactionStats?: TransactionStats;
{"\n"}&#125;
{"\n"}
{"\n"}interface RiskFactor &#123;
{"\n  "}name: string;
{"\n  "}category: string;
{"\n  "}severity: string;
{"\n  "}description?: string;
{"\n"}&#125;
{"\n"}
{"\n"}interface RiskScore &#123;
{"\n  "}score: number;
{"\n  "}level: string;
{"\n  "}confidence: number;
{"\n"}&#125;
{"\n"}
{"\n"}interface Rule &#123;
{"\n  "}id: string;
{"\n  "}name: string;
{"\n  "}description?: string;
{"\n  "}status: 'active' | 'inactive' | 'draft';
{"\n  "}priority: number;
{"\n  "}conditions: RuleCondition[];
{"\n  "}actions: RuleAction[];
{"\n  "}createdAt: string;
{"\n  "}updatedAt: string;
{"\n"}&#125;
{"\n"}
{"\n"}interface RuleCondition &#123;
{"\n  "}field: string;
{"\n  "}operator: 'equals' | 'not_equals' | 'greater_than' | 'less_than' | 'contains' | 'in';
{"\n  "}value: unknown;
{"\n"}&#125;
{"\n"}
{"\n"}interface RuleAction &#123;
{"\n  "}type: 'flag' | 'block' | 'review' | 'allow';
{"\n  "}params?: Record&lt;string, unknown&gt;;
{"\n"}&#125;
{"\n"}
{"\n"}// On-Chain SDK types
{"\n"}enum Decision &#123; ALLOW = 0, BLOCK = 1, FLAG = 2, HOLD = 3 &#125;
{"\n"}enum RiskTier &#123; UNKNOWN = 0, LOW = 1, MEDIUM = 2, HIGH = 3, CRITICAL = 4 &#125;
{"\n"}
{"\n"}interface TransferValidation &#123;
{"\n  "}decision: Decision;
{"\n  "}reason: string;
{"\n"}&#125;</code></pre>
      </div>

      <h2>React Hook</h2>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>React</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>{WEBSITE_REACT_EXAMPLE}</code></pre>
      </div>
    </div>
  </div>
    </>
  );
}
