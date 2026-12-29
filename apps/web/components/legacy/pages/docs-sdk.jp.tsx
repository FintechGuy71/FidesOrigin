import deployments from "../../../../../packages/config/deployments.json";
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
        <li><Link href="/jp/verification" prefetch={false}>公開検証</Link></li>
      </ul>
    </aside>


    <div className="docs-content">
<h1>SDK <span className="docs-version">REST SDK v0.6.1 · API ガイド</span></h1>
<p className="docs-note">導入前にパッケージのバージョンと提供元を確認してください。<code>issuerScreening</code> で検証済みの発行者制限に該当すると、リスクスコアは最低 75 となり、審査が必要です。旧版の真偽値だけで送金を承認しないでください。Ethereum メインネットで USDC、USDT または資産未指定の照会を行い、発行者の証拠が不足している場合は審査が必要です。集計を使う前に各インデックスの評価状態を確認してください。</p>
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
      <p className="docs-note"><a href="https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-npm-registry" target="_blank" rel="noreferrer">GitHub Packages</a> · 必要なパッケージを読み取れる個人用アクセストークン（classic、read:packages 権限）を環境変数 GH_PACKAGES_TOKEN に設定します。ユーザーの .npmrc に以下を追加してから npm でインストールします。トークンはリポジトリに含めないでください。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>~/.npmrc</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>@fintechguy71:registry=https://npm.pkg.github.com
{"\n"}//npm.pkg.github.com/:_authToken=$&#123;GH_PACKAGES_TOKEN&#125;</code></pre>
      </div>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>npm</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>npm install @fintechguy71/fidesorigin-sdk@0.6.1 --save-exact</code></pre>
      </div>

      <h2>クイックスタート</h2>

      <h3>サーバー側での初期化</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>import &#123; FidesOriginClient &#125; from '@fintechguy71/fidesorigin-sdk';
{"\n"}
{"\n"}const apiKey = process.env.FIDESORIGIN_API_KEY;
{"\n"}if (!apiKey) throw new Error("Missing FIDESORIGIN_API_KEY");
{"\n"}const fides = new FidesOriginClient(&#123;
{"\n  "}baseUrl: 'https://fidesorigin.com',
{"\n  "}apiKey,
{"\n  "}timeoutMs: 30000
{"\n"}&#125;);</code></pre>
      </div>
      <p className="docs-note">照会には FidesOrigin の読み取り用キーを使用します。GitHub トークンはインストール専用です。ブラウザーでは SDK に API キーを渡せません。 <Link href="/jp/docs/api" prefetch={false}>REST API</Link></p>

      <h3>アドレスリスクをチェック</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>const result = await fides.checkRisk(&#123;
{"\n  "}address: '0x0000000000000000000000000000000000000001',
{"\n  "}chainId: 11155111,
{"\n  "}asset: 'native',
{"\n  "}operation: 'transfer'
{"\n"}&#125;);
{"\n"}
{"\n"}console.log(result.screening?.action, result.screening?.reason_codes);
{"\n"}console.log(result.risk_level); // UNKNOWN, LOW, MEDIUM, HIGH, CRITICAL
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
{"\n    "}'0x0000000000000000000000000000000000000001',
{"\n    "}'0x0000000000000000000000000000000000000002'
{"\n  "}],
{"\n  "}chainId: 11155111
{"\n"}&#125;);
{"\n"}
{"\n"}for (const row of batch.results) &#123;
{"\n  "}console.log(row.index, row.evaluation_status, row.record_scope, row.error_code);
{"\n"}&#125;
{"\n"}console.log(batch.summary, batch.failed);
{"\n"}
{"\n"}const eth = await fides.checkRisk(&#123;
{"\n  "}address: '0x0000000000000000000000000000000000000001',
{"\n  "}chainId: 1, operation: 'screen'
{"\n"}&#125;);
{"\n"}console.log(eth.issuer_screening?.status, eth.screening?.action);</code></pre>
      </div>

      <h3>WebSocket ストリーミング</h3>
      <p className="docs-note"><strong>セルフホスト専用：</strong>公開 REST ゲートウェイは WebSocket ストリーミングを提供していません。個別に検証したバックエンド URL の設定が必要です。デフォルトの公開 <code>baseUrl</code> ではストリーミング接続を確立できません。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>const streamKey = process.env.SELF_HOSTED_API_KEY;
{"\n"}if (!streamKey) throw new Error("Missing SELF_HOSTED_API_KEY");
{"\n"}const backend = new FidesOriginClient(&#123;
{"\n  "}baseUrl: 'https://your-backend.example',
{"\n  "}apiKey: streamKey
{"\n"}&#125;);
{"\n"}const ws = backend.createWebSocket(&#123;
{"\n  "}addresses: ['0x0000000000000000000000000000000000000001'],
{"\n  "}subscriptions: ['risk_alert', 'compliance_alert']
{"\n"}&#125;);
{"\n"}ws.on('risk_alert', event =&gt; console.log(event));
{"\n"}ws.on('compliance_alert', event =&gt; console.log(event));
{"\n"}await ws.connect();</code></pre>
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

            <tr><td><code>listRules(options?)</code></td><td>Promise&lt;RuleListResponse&gt;</td><td>コンプライアンスルールをページネーションで一覧</td></tr>
            <tr><td><code>createRule(req)</code></td><td>Promise&lt;Rule&gt;</td><td>新しいコンプライアンスルールを作成</td></tr>
            <tr><td><code>updateRule(id, req)</code></td><td>Promise&lt;Rule&gt;</td><td>既存のルールを更新</td></tr>
            <tr><td><code>deleteRule(id)</code></td><td>Promise&lt;void&gt;</td><td>コンプライアンスルールを削除</td></tr>
            <tr><td><code>createWebSocket(config?)</code></td><td>FidesOriginWebSocket</td><td>リアルタイム WebSocket 接続を作成</td></tr>
          </tbody>
        </table>
      </div>


<h2 id="on-chain-sdk">On-Chain SDK <span className="docs-version">v0.3.3 · API ガイド</span></h2>
      <p><code>precheckIssuerTransfer</code> は Sepolia のレジストリで発行者の証拠を検証します。この読み取り結果で送金を承認することはできません。</p>
      <p>コントラクトと直接連携するには、上記の GitHub Packages レジストリ設定で On-Chain SDK を使用します。読み取り専用の <code>eth_call</code> クエリ自体にトランザクション手数料は不要です。状態変更トランザクション内で view 関数を呼び出す場合は、そのトランザクション内でガスを消費します。</p>

      <h3>インストール</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>npm</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>npm install @fintechguy71/on-chain-sdk@0.3.3 ethers@6 --save-exact</code></pre>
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
{"\n  "}merkleRiskRegistry: '{deployments.networks.sepolia.current.MerkleRiskRegistry}',
{"\n  "}policyEngine: '0xCA12BB2daD2a6D429277823366D8C88a490EDDeA'
{"\n"}&#125;;
{"\n"}
{"\n"}const sdk = new FidesOriginSDK(addresses, provider);</code></pre>
      </div>

      <h3 id="guard">送金検証と Guard の境界</h3>
      <p><code>validateTransfer</code> は <code>complianceEngine</code> に設定したコントラクトを照会し、<strong>PreTransactionGuard</strong> を自動でデプロイまたは有効化するものではありません。選択したターゲットが <strong>GuardedComplianceEngine</strong> またはその他の互換統合を経由する場合にのみ、Guard が評価に参加します。</p>
      <p className="docs-note">RPC プロバイダーのみを使う場合は <code>precheckTransfer</code> を利用します。SDK はプロファイルと上限を読み取りますが、PolicyEngine のルールフックは実行しません。どちらかのプロファイルがない場合、既定の結果は BLOCK です。事前確認で送金は行われません。Sepolia で <code>validateTransfer</code> と <code>wouldTransferSucceed</code> を呼び出せるのは、送金元または <code>OPERATOR_ROLE</code> を持つアカウントです。</p>

      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript — 読み取り専用評価</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>import &#123; Decision &#125; from '@fintechguy71/on-chain-sdk';
{"\n"}
{"\n"}// 例のアドレスを確認対象のアドレスに置き換えてください。
{"\n"}const sender = '0x0000000000000000000000000000000000000001';
{"\n"}const recipient = '0x0000000000000000000000000000000000000002';
{"\n"}const asset = '{deployments.networks.sepolia.current.CompliantStableCoin}';
{"\n"}const amount = 1_000_000n; // 1 fUSD (Sepolia, 6 decimals)
{"\n"}
{"\n"}const precheck = await sdk.precheckTransfer(sender, recipient, amount, asset);
{"\n"}console.log(Decision[precheck.decision], precheck.reason);
{"\n"}console.log(precheck.unknownProfile, precheck.policyHooksEvaluated);
{"\n"}
{"\n"}// ALLOW または FLAG の場合のみ true。トランザクションシミュレーションではありません。
{"\n"}const allowedOrFlagged = precheck.decision === Decision.ALLOW || precheck.decision === Decision.FLAG;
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
{"\n"}const check = await sdk.getSanctionStatus(sender);
{"\n"}console.log(check.status, check.quality, check.scope, check.blockHash);
{"\n"}if (check.status === 'unknown') throw new Error(check.reasonCode);
{"\n"}const tier = await sdk.getRiskTier(sender);
{"\n"}const tags = await sdk.getTags(sender);</code></pre>
      </div>
      <p className="docs-note">証明が無効または未提示の場合、リストへの掲載は確認できないことがあります。100点だけで制裁リストへの掲載は確定しません。対象範囲とブロックを確認してください。この結果は送金を承認しません。</p>

      <h3>イベントリスナー</h3>
      <p className="docs-note">Sepolia エンジンは送金後のフックで <code>TransferRecorded</code> を発行します。<code>success</code> が示すのは送金の成否のみで、コンプライアンス判定は含まれません。SDK はプロファイル更新から制裁対象の通知を生成します。監視の終了時に <code>stopListening()</code> を呼び出します。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="コードをコピー">コピー</button>
        </div>
        <pre tabIndex={0}><code>const unsubscribe = sdk.onTransferRecorded((asset, from, to, amount, success) =&gt; &#123;
{"\n  "}console.log(&#123; asset, from, to, amount, success &#125;);
{"\n"}&#125;);
{"\n"}
{"\n"}const unsubSanction = sdk.onSanctionAdded((account, reason) =&gt; &#123;
{"\n  "}console.log(&#123; account, reason &#125;);
{"\n"}&#125;);
{"\n"}
{"\n"}function stopListening() &#123;
{"\n  "}unsubscribe();
{"\n  "}unsubSanction();
{"\n"}&#125;</code></pre>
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
        <pre tabIndex={0}><code>import type &#123; FidesOriginClient, Rule &#125; from '@fintechguy71/fidesorigin-sdk';
{"\n"}type RiskCheckResult = Awaited&lt;ReturnType&lt;FidesOriginClient['checkRisk']&gt;&gt;;
{"\n"}type RiskFactor = RiskCheckResult['risk_factors'][number];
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
      <p className="docs-note">例のドメインを自社のバックエンドに置き換えてください。利用者とアドレスを検証し、chain を含む GET /api/v1/address/&#123;address&#125;/risk のみを転送します。読み取り用キーはサーバー側で追加します。</p>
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
