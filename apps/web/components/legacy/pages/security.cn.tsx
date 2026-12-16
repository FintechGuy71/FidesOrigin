import Link from "next/link";
import Image from "@/components/ArtImage";

export default function ContentSecurityCN() {
  return (
    <>
      <section className="sec-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" subject="security-review" lang="cn" priority />
        <div className="reveal">
          <p className="micro">安全</p>
          <h1 className="display">工程审查，<span>公开证据</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "margin": "20px auto 0" }}><a href="https://github.com/FintechGuy71/FidesOrigin/blob/main/docs/audit-history/FINAL_REPORT_2026-07-27.md">2026 年 7 月的报告</a>记录了三轮内部工程审查。下列数字按轮次统计，涵盖代码、配置和文档等方面的问题。</p>
        </div>
        <div className="audit-stats reveal">
          <div className="audit-stat">
            <div className="num">3</div>
            <div className="label">内部审查轮次</div>
          </div>
          <div className="audit-stat">
            <div className="num">158</div>
            <div className="label">第一轮发现项</div>
          </div>
          <div className="audit-stat">
            <div className="num">117+</div>
            <div className="label">第二轮发现项</div>
          </div>
          <div className="audit-stat">
            <div className="num">28+</div>
            <div className="label">第三轮发现项</div>
          </div>
        </div>
      </div>
    </section>

    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">2026 年 7 月 · 内部审查</p>
          <h2 className="h2 section-title">审查范围与处理示例</h2>
          <p><Link href="/cn/changelog" prefetch={false}>v3.1.0 发布记录</Link>中的 53 项按该版本的修复范围单独统计，不与下列数字相加。这些内部审查不构成第三方认证。</p>
        </div>

        <div className="audit-card reveal">
          <div className="audit-card-header">
            <h3>第一轮 · 智能合约</h3>
            <span className="audit-badge badge-success">已完成</span>
          </div>
          <p style={{ "color": "var(--text-secondary)", "fontSize": "0.875rem", "marginBottom": "16px" }}>团队检查了合约权限、存储和异常处理，共记录 158 项问题。</p>
          <ul className="audit-list">
            <li><span className="severity sev-critical">严重</span> BaseFacet 中的 Diamond Storage 冲突 — 迁移至 Diamond Storage 模式后解决</li>
            <li><span className="severity sev-high">高危</span> claimFunds 溢出 panic — 修复时间戳计算中的溢出问题</li>
            <li><span className="severity sev-high">高危</span> postTransferHook 访问控制 — 恢复正确的权限检查</li>
            <li><span className="severity sev-medium">中危</span> DiamondCut 提案取消 — 新增 cancelDiamondCutProposal()</li>
            <li><span className="severity sev-medium">中危</span> CompliantStableCoin 静默失败 — 移除 OPERATOR_ROLE 依赖</li>
          </ul>
        </div>

        <div className="audit-card reveal">
          <div className="audit-card-header">
            <h3>第二轮 · 应用与基础设施</h3>
            <span className="audit-badge badge-success">已完成</span>
          </div>
          <p style={{ "color": "var(--text-secondary)", "fontSize": "0.875rem", "marginBottom": "16px" }}>团队检查了网站、后端及基础设施，记录了至少 117 项问题。</p>
          <ul className="audit-list">
            <li><span className="severity sev-high">高危</span> CacheService.get() 崩溃 — 移除无效的 .decode() 调用</li>
            <li><span className="severity sev-high">高危</span> JWT 令牌类型校验 — 新增类型验证</li>
            <li><span className="severity sev-medium">中危</span> ContextVar 单例修复 — 改用模块级实例</li>
            <li><span className="severity sev-medium">中危</span> 登录响应校验 — 修复 Pydantic schema</li>
            <li><span className="severity sev-medium">中危</span> WebSocket 预认证 — 新增连接数限制</li>
          </ul>
        </div>

        <div className="audit-card reveal">
          <div className="audit-card-header">
            <h3>第三轮 · 工程实践</h3>
            <span className="audit-badge badge-success">已完成</span>
          </div>
          <p style={{ "color": "var(--text-secondary)", "fontSize": "0.875rem", "marginBottom": "16px" }}>团队参考行业机构发布的公开指南，记录了至少 28 项问题。这些机构并未执行本次审查。</p>
          <ul className="audit-list">
            <li><span className="severity sev-medium">中危</span> K8s Role 权限 — 收紧为仅允许获取特定 Secret</li>
            <li><span className="severity sev-medium">中危</span> 容器镜像版本锁定 — 新增 BASE_IMAGE build-arg</li>
            <li><span className="severity sev-low">低危</span> CI 审计严格性 — 移除 pnpm audit 中的 || true</li>
            <li><span className="severity sev-low">低危</span> Git 清理 — 将部署产物加入 .gitignore</li>
            <li><span className="severity sev-low">低危</span> CSP nonce 生成 — 改为按请求生成，替代硬编码</li>
          </ul>
        </div>
      </div>
    </section>

    <section className="section">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">安全特性</p>
          <h2 className="h2 section-title">纵深防御</h2>
        </div>
        <div className="security-grid">
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" /></svg>
            </div>
            <h3>基于角色的治理</h3>
            <p>合约管理采用明确的角色，并在已实现的路径中使用时间锁操作。集成前请核对已部署的角色持有者与各操作的延迟。</p>
          </div>
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" /></svg>
            </div>
            <h3>按操作设置时间锁</h3>
            <p>敏感操作定义各自的延迟与紧急路径。请以当前合约为准，不要假设所有操作使用同一个延迟。</p>
          </div>
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
            </div>
            <h3>公开验证与监控</h3>
            <p>可通过验证中心、公开统计和发布证据检查当前状态。监控覆盖范围与告警时机取决于实际部署配置。</p>
          </div>
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
            </div>
            <h3>可检查源码</h3>
            <p>合约源码和部署记录可供查阅。请在对应的区块浏览器中核对编译器设置和验证状态。</p>
          </div>
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4m0 5c0 2.21-3.582 4-8 4s-8-1.79-8-4" /></svg>
            </div>
            <h3>升级边界</h3>
            <p>Diamond 与代理组件具有明确的升级路径和存储约束。可升级性本身会引入风险，需要经过测试的治理流程。</p>
          </div>
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>
            </div>
            <h3>最小权限访问</h3>
            <p>OpenZeppelin AccessControl 用于分离权限，但管理密钥仍是安全关键。应实施最小权限并审查角色分配。</p>
          </div>
        </div>
      </div>
    </section>
    </>
  );
}
