import deployments from "../../../../../packages/config/deployments.json";
import Link from "next/link";
import { WEBSITE_REACT_EXAMPLE } from "./docs-sdk-react-example";

export default function ContentDocsSdkCN() {
  return (
    <>
<div className="docs-layout">
    <button className="docs-sidebar-toggle" id="sidebarToggle" aria-expanded="false">
      <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
      文档菜单
      <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 9l6 6 6-6" /></svg>
    </button>
    <aside className="docs-sidebar" id="docsSidebar">
      <div className="docs-sidebar-title">文档</div>
      <ul className="docs-nav-tree">
        <li><Link href="/cn/docs" prefetch={false}>概览</Link></li>
        <li><Link href="/cn/docs/api" prefetch={false}>API 参考</Link></li>
        <li><Link href="/cn/docs/sdk" className="active" prefetch={false}>SDK</Link></li>
      </ul>
      <div className="docs-sidebar-title">资源</div>
      <ul className="docs-nav-tree">
        <li><Link href="/cn/blog" prefetch={false}>博客</Link></li>
        <li><a href="https://github.com/FintechGuy71/FidesOrigin" target="_blank" rel="noopener">GitHub</a></li>
        <li><Link href="/cn/verification" prefetch={false}>公开验证</Link></li>
      </ul>
    </aside>


    <div className="docs-content">
<h1>SDK <span className="docs-version">REST SDK v0.6.1 · 接口指南</span></h1>
<p className="docs-note">接入前请核实软件包的版本和来源。<code>issuerScreening</code> 命中经验证的发行方限制时，风险评分至少为 75，需复核。旧版布尔查询不能用来放行交易。在以太坊主网查询 USDC、USDT 或不指定资产时，发行方证据缺失需复核。使用批量汇总前，请按索引逐项检查评估状态。</p>
      <p className="docs-lead">用于 REST API 集成、只读链上查询和显式配置合约控制的 JavaScript SDK。</p>

      <h2>Packages</h2>
      {/* ⚠ 原为 style={{ gridTemplateColumns: "1fr 1fr" }}：未分层内联样式恒胜任何
          @layer 内声明，把 legacy.css 的 @media (max-width:600px)
          {.docs-cards{grid-template-columns:1fr}} 直接击穿 —— 移动端仍是两列，
          卡片被压到约 160px 宽。.docs-cards 的基线本就是 repeat(2,1fr)，
          这里无需重复声明。 */}
      <div className="docs-cards">
        <a href="#rest-sdk" className="docs-card">
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
          </div>
          <h3>REST SDK</h3>
          <p>API 客户端、风险检查、规则管理、WebSocket 流式传输。</p>
        </a>
        <a href="#on-chain-sdk" className="docs-card">
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" /></svg>
          </div>
          <h3>On-Chain SDK</h3>
          <p>直接合约查询、显式 Guard 集成，以及兼容的事件监听。</p>
        </a>
      </div>

      <h2 id="rest-sdk">安装</h2>
      <p className="docs-note"><a href="https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-npm-registry" target="_blank" rel="noreferrer">GitHub Packages</a> · 先将具备 read:packages 权限且能读取所需包的 GitHub 个人访问令牌（classic）设为环境变量 GH_PACKAGES_TOKEN。把以下配置加入用户目录的 .npmrc 文件，再用 npm 安装。不要将令牌提交到仓库。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>~/.npmrc</span>
          <button className="docs-code-copy" aria-label="复制代码">复制</button>
        </div>
        <pre tabIndex={0}><code>@fintechguy71:registry=https://npm.pkg.github.com
{"\n"}//npm.pkg.github.com/:_authToken=$&#123;GH_PACKAGES_TOKEN&#125;</code></pre>
      </div>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>npm</span>
          <button className="docs-code-copy" aria-label="复制代码">复制</button>
        </div>
        <pre tabIndex={0}><code>npm install @fintechguy71/fidesorigin-sdk@0.6.1 --save-exact</code></pre>
      </div>

      <h2>快速开始</h2>

      <h3>服务端初始化</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="复制代码">复制</button>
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
      <p className="docs-note">筛查请求使用 FidesOrigin 只读密钥。GitHub 令牌仅用于安装。SDK 禁止在浏览器中传入任何 API 密钥。 <Link href="/cn/docs/api" prefetch={false}>REST API</Link></p>

      <h3>检查地址风险</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="复制代码">复制</button>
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
{"\n"}console.log(result.risk_factors); // 风险标记数组</code></pre>
      </div>

      <h3>批量风险检查</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="复制代码">复制</button>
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

      <h3>WebSocket 流式传输</h3>
      <p className="docs-note"><strong>仅限自托管：</strong>公网 REST 网关不提供 WebSocket 流式连接。必须配置单独验证过的后端地址；默认公网 <code>baseUrl</code> 不会建立流式连接。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="复制代码">复制</button>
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

      <h2>核心 API</h2>
      <div className="docs-table-wrap" tabIndex={0}>
        <table className="docs-table">
          <thead>
            <tr><th>方法</th><th>返回</th><th>描述</th></tr>
          </thead>
          <tbody>
            <tr><td><code>checkRisk(input)</code></td><td>Promise&lt;RiskCheckResult&gt;</td><td>单地址风险评估</td></tr>
            <tr><td><code>batchCheckRisk(input)</code></td><td>Promise&lt;BatchRiskCheckResult&gt;</td><td>批量地址筛查</td></tr>
            <tr><td><code>getAddressRisk(address)</code></td><td>Promise&lt;AddressRisk&gt;</td><td>获取地址的最新风险快照</td></tr>

            <tr><td><code>listRules(options?)</code></td><td>Promise&lt;RuleListResponse&gt;</td><td>分页列出合规规则</td></tr>
            <tr><td><code>createRule(req)</code></td><td>Promise&lt;Rule&gt;</td><td>创建新的合规规则</td></tr>
            <tr><td><code>updateRule(id, req)</code></td><td>Promise&lt;Rule&gt;</td><td>更新已有规则</td></tr>
            <tr><td><code>deleteRule(id)</code></td><td>Promise&lt;void&gt;</td><td>删除合规规则</td></tr>
            <tr><td><code>createWebSocket(config?)</code></td><td>FidesOriginWebSocket</td><td>创建实时 WebSocket 连接</td></tr>
          </tbody>
        </table>
      </div>


<h2 id="on-chain-sdk">On-Chain SDK <span className="docs-version">v0.3.3 · 接口指南</span></h2>
      <p><code>precheckIssuerTransfer</code> 通过 Sepolia 注册表核验发行方证据。只读结果不能授权转账。</p>
      <p>如需直接与合约交互，请使用 On-Chain SDK，并沿用上述 GitHub Packages 注册表配置。只读 <code>eth_call</code> 查询本身不要求支付交易手续费。若在状态变更交易中调用 view 函数，仍会在该交易内消耗 gas。</p>

      <h3>安装</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>npm</span>
          <button className="docs-code-copy" aria-label="复制代码">复制</button>
        </div>
        <pre tabIndex={0}><code>npm install @fintechguy71/on-chain-sdk@0.3.3 ethers@6 --save-exact</code></pre>
      </div>

      <h3>初始化 On-Chain SDK</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="复制代码">复制</button>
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

      <h3 id="guard">转账验证与 Guard 边界</h3>
      <p><code>validateTransfer</code> 查询配置为 <code>complianceEngine</code> 的合约，不会自动部署或启用 <strong>PreTransactionGuard</strong>。只有所选目标经由 <strong>GuardedComplianceEngine</strong> 或其他兼容集成路由时，Guard 才会参与。</p>
      <p className="docs-note">仅有 RPC 提供方时，请使用 <code>precheckTransfer</code>。SDK 读取档案和限额，不执行 PolicyEngine 规则钩子。任一方缺少档案时，预检默认返回 BLOCK。预检不会执行转账。在 Sepolia 上，<code>validateTransfer</code> 和 <code>wouldTransferSucceed</code> 只允许发送方或持有 <code>OPERATOR_ROLE</code> 的账户调用。</p>

      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript — 只读评估</span>
          <button className="docs-code-copy" aria-label="复制代码">复制</button>
        </div>
        <pre tabIndex={0}><code>import &#123; Decision &#125; from '@fintechguy71/on-chain-sdk';
{"\n"}
{"\n"}// 请将示例账户替换为待预检的地址。
{"\n"}const sender = '0x0000000000000000000000000000000000000001';
{"\n"}const recipient = '0x0000000000000000000000000000000000000002';
{"\n"}const asset = '{deployments.networks.sepolia.current.CompliantStableCoin}';
{"\n"}const amount = 1_000_000n; // 1 fUSD (Sepolia, 6 decimals)
{"\n"}
{"\n"}const precheck = await sdk.precheckTransfer(sender, recipient, amount, asset);
{"\n"}console.log(Decision[precheck.decision], precheck.reason);
{"\n"}console.log(precheck.unknownProfile, precheck.policyHooksEvaluated);
{"\n"}
{"\n"}// 仅 ALLOW 或 FLAG 时为 true；这不是交易模拟。
{"\n"}const allowedOrFlagged = precheck.decision === Decision.ALLOW || precheck.decision === Decision.FLAG;
{"\n"}console.log('ALLOW 或 FLAG 评估:', allowedOrFlagged);</code></pre>
      </div>

      <h3>风险档案查询（只读）</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="复制代码">复制</button>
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
      <p className="docs-note">证明无效或缺失时，名单状态仍可能未知。单独的 100 分不能证明被列入制裁名单。请核对适用范围和区块。本结果不授予转账权限。</p>

      <h3>事件监听</h3>
      <p className="docs-note">Sepolia 引擎在转账后钩子中发出 <code>TransferRecorded</code> 事件。<code>success</code> 仅表示底层转账是否成功，不代表合规结论。SDK 从档案更新中提取制裁通知。结束监听时调用 <code>stopListening()</code>。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="复制代码">复制</button>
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

      <h2>Solidity 集成</h2>
      <p>使用以下与源码一致的继承示例，无需假设存在可公开安装的合约包。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Solidity ^0.8.20</span>
          <button className="docs-code-copy" aria-label="复制代码">复制</button>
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
      <p className="docs-note"><strong>源码准备：</strong>将 <code>apps/contracts/contracts/examples/CompliantStableCoin.sol</code> 及其依赖复制到 Hardhat 项目。工作区合约包为私有包，不是公开 npm 依赖。请传入实现 <code>IAssetCompliance</code> 的非零 <code>engine</code> 地址；发行方策略应通过授权的合约接口单独配置。</p>

      <h2>类型</h2>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>TypeScript</span>
          <button className="docs-code-copy" aria-label="复制代码">复制</button>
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
      <p className="docs-note">将示例域名替换为自己的后端地址。后端验证访客身份与地址格式后，仅转发带有 chain 参数的 GET /api/v1/address/&#123;address&#125;/risk 请求，并在服务端添加只读密钥。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>React</span>
          <button className="docs-code-copy" aria-label="复制代码">复制</button>
        </div>
        <pre tabIndex={0}><code>{WEBSITE_REACT_EXAMPLE}</code></pre>
      </div>
    </div>
  </div>
    </>
  );
}
