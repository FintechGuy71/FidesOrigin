import Link from "next/link";
import Image from "@/components/ArtImage";

export default function ContentAboutCN() {
  return (
    <>
      <section className="about-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" subject="about-trust" lang="cn" priority />
        <div className="reveal">
          <p className="micro">关于我们</p>
          <h1 className="display">构建<span>链上</span>信任</h1>
          <p className="lead" style={{ "maxWidth": "600px", "margin": "20px auto 0" }}>FidesOrigin 提供链下地址筛查，并支持团队在 Sepolia 测试网上验证链上规则。</p>
        </div>
      </div>
    </section>

    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="about-mission reveal">
          <h2>我们的使命</h2>
          <p>开发者应当能追溯一次筛查用到了哪些数据、执行了哪条规则。我们公开合约地址、测试记录和<Link href="/cn/security" prefetch={false}>内部工程审查范围</Link>。</p>
        </div>

        <div className="stats-grid reveal">
          <div className="stat-item">
            <div className="num">3</div>
            <div className="label">2026 年 7 月内部审查</div>
          </div>
          <div className="stat-item">
            <div className="num">1</div>
            <div className="label">公开测试网</div>
          </div>
          <div className="stat-item">
            <div className="num">4</div>
            <div className="label">网站语言</div>
          </div>
          <div className="stat-item">
            <div className="num">4</div>
            <div className="label">上图所示合约</div>
          </div>
        </div>
      </div>
    </section>

    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">价值观</p>
          <h2 className="h2 section-title">我们的理念</h2>
        </div>
        <div className="values-grid">
          <div className="value-card reveal">
            <h3>可复现的检查</h3>
            <p>输入、合约状态和策略版本相同时，同一条规则应给出相同结果。</p>
          </div>
          <div className="value-card reveal">
            <h3>可追溯的证据</h3>
            <p>筛查 API 会读取链下记录。对于已发布到 Sepolia 的档案，任何人都可以通过注册表核对。</p>
          </div>
          <div className="value-card reveal">
            <h3>私钥由用户保管</h3>
            <p>用户自行保管私钥，合约中的角色权限决定谁可以更新策略。</p>
          </div>
        </div>
      </div>
    </section>

    <section className="section">
      <div className="container">
        <div className="cta-section reveal">
          <h2 className="h1">与我们共建链上合规的未来</h2>
          <p>我们始终期待与我们愿景一致的构建者加入。</p>
          <div className="cta-buttons">
            <a href="mailto:contact@fidesorigin.com" className="btn btn-primary">联系我们</a>
            <a href="https://github.com/FintechGuy71/FidesOrigin" className="btn btn-secondary" rel="noopener noreferrer">GitHub</a>
          </div>
        </div>
      </div>
    </section>
    </>
  );
}
