import { DocsEndpoints } from "./docs-endpoints";
import Link from "next/link";

export default function ContentDocsApiCN() {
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
        <li><Link href="/cn/docs/api" className="active" prefetch={false}>API 参考</Link></li>
        <li><Link href="/cn/docs/sdk" prefetch={false}>SDK</Link></li>
      </ul>
      <div className="docs-sidebar-title">资源</div>
      <ul className="docs-nav-tree">
        <li><Link href="/cn/blog" prefetch={false}>博客</Link></li>
        <li><a href="https://github.com/FintechGuy71/FidesOrigin" target="_blank" rel="noopener">GitHub</a></li>
        <li><Link href="/cn/verification" prefetch={false}>公开验证</Link></li>
      </ul>
    </aside>


    <div className="docs-content">
      <h1>API 参考 <span className="docs-version">REST API v1</span></h1>
      <p className="docs-lead">筛查地址，区分链下记录与 Sepolia 索引档案，并管理风险规则。</p>

      <h2>基础 URL</h2>
      <div className="docs-base-url">
        <code>https://api.fidesorigin.com/v1</code>
      </div>

      <h2>认证</h2>
      <p>需鉴权的筛查接口使用只读密钥。请联系团队申请访问权限，修改规则需要单独的写入密钥。仅在服务端设置以下任一请求头，切勿将密钥放入浏览器代码。 <Link href="/cn/contact" prefetch={false}>申请访问</Link></p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Header（Bearer）</span>
          <button className="docs-code-copy" aria-label="复制代码">复制</button>
        </div>
        <pre tabIndex={0}><code>Authorization: Bearer YOUR_API_KEY</code></pre>
      </div>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Header（X-API-Key）</span>
          <button className="docs-code-copy" aria-label="复制代码">复制</button>
        </div>
        <pre tabIndex={0}><code>X-API-Key: YOUR_API_KEY</code></pre>
      </div>

      <DocsEndpoints lang="cn" />

      <h2>Guard 集成（链上）</h2>
      <p><strong>PreTransactionGuard</strong> 通过合约调用提供只读的地址与交易意图评估，而非 REST 端点。支持的查询请使用<Link href="/cn/docs/sdk#guard" prefetch={false}>链上 SDK</Link>。只读结果不会执行转账，也无法保护未集成的路径。若在交易内部调用，执行成本与授权取决于调用上下文。</p>

      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Solidity — Guard 接口节选</span>
          <button className="docs-code-copy" aria-label="复制代码">复制</button>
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
      <p className="docs-note">接口节选自 <code>apps/contracts/contracts/interfaces/IPreTransactionGuard.sol</code>。Guard 评估与后续执行控制是需要分别设计的集成决策。</p>

      <h2>错误码</h2>
      <div className="docs-table-wrap" tabIndex={0}>
        <table className="docs-table">
          <thead>
            <tr>
              <th>代码</th>
              <th>状态</th>
              <th>描述</th>
            </tr>
          </thead>
          <tbody>
            <tr><td><code>400</code></td><td>Bad Request</td><td>请求参数无效</td></tr>
            <tr><td><code>401</code></td><td>Unauthorized</td><td>缺少或无效的 API 密钥</td></tr>
            <tr><td><code>403</code></td><td>Forbidden</td><td>状态变更请求的 CSRF 来源不被允许</td></tr>
            <tr><td><code>404</code></td><td>Not Found</td><td>地址或资源未找到</td></tr>
            <tr><td><code>429</code></td><td>Rate Limited</td><td>已达到全局或单个接口的请求上限</td></tr>
            <tr><td><code>500</code></td><td>Server Error</td><td>内部服务器错误</td></tr>
            <tr><td><code>502</code></td><td>Bad Gateway</td><td>后端代理不可用</td></tr>
          </tbody>
        </table>
      </div>

      <h2>速率限制</h2>
      <p>网关默认对每个 IP 每分钟合计限流 60 次。以下三个公开接口还各自设有独立上限，每个 IP 访问每个接口每分钟最多 20 次。</p>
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
