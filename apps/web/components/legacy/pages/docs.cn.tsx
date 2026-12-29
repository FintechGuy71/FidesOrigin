import { StudioImage } from "@/components/art/Studio";
import Link from "next/link";

export default function ContentDocsCN() {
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
        <li><Link href="/cn/docs" className="active" prefetch={false}>概览</Link></li>
        <li><Link href="/cn/docs/api" prefetch={false}>API 参考</Link></li>
        <li><Link href="/cn/docs/sdk" prefetch={false}>SDK</Link></li>
        <li><Link href="/cn/demo" prefetch={false}>Demo</Link></li>
      </ul>
      <div className="docs-sidebar-title">资源</div>
      <ul className="docs-nav-tree">
        <li><Link href="/cn/blog" prefetch={false}>博客</Link></li>
        <li><a href="https://github.com/FintechGuy71/FidesOrigin" target="_blank" rel="noopener">GitHub</a></li>
        <li><Link href="/cn/verification" prefetch={false}>公开验证</Link></li>
      </ul>
    </aside>

    

    
    <div className="docs-content">
      <div className="docs-study"><StudioImage subject="manual" compact priority /></div>
      <h1>文档 <span className="docs-version">Sepolia 部署 v3.1.0</span></h1>
      <p className="docs-lead">集成明确的链上风险检查，查阅当前 Sepolia 部署，并理解每项控制的执行边界。</p>

      <div className="docs-cards">
        <Link href="/cn/docs/api" className="docs-card" prefetch={false}>
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
          </div>
          <h2>API 参考</h2>
          <p>通过 REST 接口查询单个或批量地址风险、读取公开统计并管理规则。</p>
        </Link>
        <Link href="/cn/docs/sdk" className="docs-card" prefetch={false}>
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" /></svg>
          </div>
          <h2>SDK</h2>
          <p>用于钱包集成、地址筛查、Guard 集成和事件订阅的 JavaScript SDK。</p>
        </Link>
        <Link href="/cn/demo" className="docs-card" prefetch={false}>
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" /><path strokeLinecap="round" strokeLinejoin="round" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
          </div>
          <h2>Demo</h2>
          <p>通过公开 API 筛查地址，查看风险分数和依据。</p>
        </Link>
        <a href="https://github.com/FintechGuy71/FidesOrigin" className="docs-card" target="_blank" rel="noopener">
          <div className="docs-card-icon">
            <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" /></svg>
          </div>
          <h2>GitHub</h2>
          <p>源代码、问题和贡献。</p>
        </a>
      </div>

      <h2>快速开始</h2>

      <h3>1. 检查地址</h3>
      <p className="docs-note">请在服务端填写完整地址和只读密钥。无密钥时可试用<Link href="/cn/docs/api#public" prefetch={false}>公开接口</Link>。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>cURL</span>
          <button className="docs-code-copy" aria-label="复制代码">复制</button>
        </div>
        <pre tabIndex={0}><code>curl https://fidesorigin.com/api/v1/address/0x.../risk \
{"\n  "}-H "X-API-Key: YOUR_API_KEY"</code></pre>
      </div>

      <h3>2. 安装 SDK</h3>
      <p className="docs-note">SDK 通过 GitHub Packages 分发。运行安装命令前，请在 <Link href="/cn/docs/sdk#rest-sdk" prefetch={false}>SDK 安装指南</Link>中配置注册表与访问令牌。</p>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Shell</span>
          <button className="docs-code-copy" aria-label="复制代码">复制</button>
        </div>
        <pre tabIndex={0}><code>npm install @fintechguy71/fidesorigin-sdk@0.6.1 --save-exact</code></pre>
      </div>

      <h3>3. Solidity 集成</h3>
      <div className="docs-code-block">
        <div className="docs-code-header">
          <span>Solidity ^0.8.20</span>
          <button className="docs-code-copy" aria-label="复制代码">复制</button>
        </div>
        <pre tabIndex={0}><code>import "./CompliantStableCoin.sol";
{"\n"}
{"\n"}contract MyToken is CompliantStableCoin &#123;
{"\n    "}constructor(address engine) CompliantStableCoin("MyToken", "MTK", engine) &#123;&#125;
{"\n"}&#125;</code></pre>
      </div>
      <p className="docs-note"><strong>源码准备：</strong>将 <code>apps/contracts/contracts/examples/CompliantStableCoin.sol</code> 及其依赖复制到 Hardhat 项目。工作区合约包为私有包，不是公开 npm 依赖。请传入实现 <code>IAssetCompliance</code> 的非零 <code>engine</code> 地址。</p>

      <h2>核心概念</h2>
      <div className="docs-concept-grid">
        <div className="docs-concept">
          <h3>链上风险执行</h3>
          <p>风险检查在集成的合约调用中执行，而非仅停留在外部界面。结果具有确定性，并可独立验证。</p>
        </div>
        <div className="docs-concept">
          <h3>交易前 Guard</h3>
          <p>Guard 通过只读调用评估地址与交易意图。阻止与警告阈值可配置；集成方决定如何执行返回的评估结果。gas 与授权取决于调用上下文。</p>
        </div>
        <div className="docs-concept">
          <h3>风险等级</h3>
          <p>五个级别：UNKNOWN、LOW、MEDIUM、HIGH、CRITICAL。集成方将等级与评分映射到配置的操作；Guard 应用阻止与警告阈值。</p>
        </div>
        <div className="docs-concept">
          <h3>策略引擎</h3>
          <p>每个资产可配置规则：最大交易金额、日限额、制裁地址拦截、KYC 要求、冷却期。</p>
        </div>
        <div className="docs-concept">
          <h3>隔离金库</h3>
          <p>集成路径中的转账可按所配置的控制流程进入托管，等待审核。</p>
        </div>
        <div className="docs-concept">
          <h3>合规规则</h3>
          <p>授权人员可通过 REST API 配置已注册的风险策略。链上转账策略需另行配置。</p>
        </div>
      </div>

      <h2>Sepolia 测试网合约</h2>
      <p>在 Sepolia 测试网（chainId: 11155111）上与协议交互。</p>
      <p className="docs-note"><strong>注册表 v3.1.0：</strong>Sepolia 为测试网。集成前请核对当前注册表与合约接口；历史地址不可互换使用。</p>
      <div className="docs-table-wrap" tabIndex={0}>
        <table className="docs-table docs-contract-table">
          <thead>
            <tr>
              <th>合约</th>
              <th>地址</th>
              <th>类型</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td data-label="合约">RiskRegistry (Proxy)</td>
              <td data-label="地址"><code className="copyable" data-copy="0x953f985f38f94d6159c0600d1f15D543895cE896" title="Click to copy">0x953f985f38f94d6159c0600d1f15D543895cE896</code></td>
              <td data-label="类型">UUPS Proxy</td>
            </tr>
            <tr>
              <td data-label="合约">PolicyEngine (Proxy)</td>
              <td data-label="地址"><code className="copyable" data-copy="0xCA12BB2daD2a6D429277823366D8C88a490EDDeA" title="Click to copy">0xCA12BB2daD2a6D429277823366D8C88a490EDDeA</code></td>
              <td data-label="类型">UUPS Proxy</td>
            </tr>
            <tr>
              <td data-label="合约">ComplianceEngine (Diamond)</td>
              <td data-label="地址"><code className="copyable" data-copy="0xdF36A8b16F064308eeDE21A740FAc4e87b724F0E" title="Click to copy">0xdF36A8b16F064308eeDE21A740FAc4e87b724F0E</code></td>
              <td data-label="类型">Diamond (EIP-2535)</td>
            </tr>
            <tr>
              <td data-label="合约">QuarantineVault</td>
              <td data-label="地址"><code className="copyable" data-copy="0xa5Db586Fd93F49582405803eaB99C147267EfCbE" title="Click to copy">0xa5Db586Fd93F49582405803eaB99C147267EfCbE</code></td>
              <td data-label="类型">Direct Deploy</td>
            </tr>
            <tr>
              <td data-label="合约">FidesCompliance (Proxy)</td>
              <td data-label="地址"><code className="copyable" data-copy="0x2625eA99A0E7D419b8051C4f2B3cC0b5d78d79D5" title="Click to copy">0x2625eA99A0E7D419b8051C4f2B3cC0b5d78d79D5</code></td>
              <td data-label="类型">UUPS Proxy</td>
            </tr>
            <tr>
              <td data-label="合约">CompliantStableCoin (fUSD)</td>
              <td data-label="地址"><code className="copyable" data-copy="0x2245A8FCf6aca017327eA8950Ba510e9596595E9" title="Click to copy">0x2245A8FCf6aca017327eA8950Ba510e9596595E9</code></td>
              <td data-label="类型">Direct Deploy</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>架构概览</h2>
      <div style={{ "background": "var(--bg-card)", "border": "1px solid var(--border)", "borderRadius": "0", "padding": "8px" }}>
        <div className="docs-arch-item">
          <div className="docs-arch-icon"><svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" /></svg></div>
          <div>
            <h3>RiskRegistry</h3>
            <p>Sepolia 子图以 <code>onchain_profiles_total</code> 统计已索引的链上风险档案。链下指标 <code>risk_addresses_total</code> 统计最近一期 Sepolia 筛查数据中的去重地址，含待复核地址，不计入历史名单和未命中的查询。 <Link href="/cn/verification" prefetch={false}>公开验证</Link></p>
          </div>
        </div>
        <div className="docs-arch-item">
          <div className="docs-arch-icon"><svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg></div>
          <div>
            <h3>ComplianceEngine</h3>
            <p>位于 <code>0xdF36...4F0E</code> 的 Diamond（EIP-2535），提供策略评估、转账钩子、保留管理与隔离编排。</p>
          </div>
        </div>
        <div className="docs-arch-item">
          <div className="docs-arch-icon"><svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" /></svg></div>
          <div>
            <h3>PreTransactionGuard</h3>
            <p>提供阈值可配置的只读风险评估。GuardedComplianceEngine 可将评估结果与后备引擎结合。请在实际集成中测量 gas、授权和失败行为。</p>
          </div>
        </div>
        <div className="docs-arch-item">
          <div className="docs-arch-icon"><svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg></div>
          <div>
            <h3>CompliantStableCoin</h3>
            <p>内置合规钩子的 ERC20 示例。继承用于您自己的代币。Sepolia 上的 fUSD 位于 <code>0x2245...95E9</code>。</p>
          </div>
        </div>
        <div className="docs-arch-item">
          <div className="docs-arch-icon"><svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" /></svg></div>
          <div>
            <h3>Subgraph</h3>
            <p>索引链上事件，用于实时查询和分析。</p>
          </div>
        </div>
      </div>
    </div>
  </div>
    </>
  );
}
