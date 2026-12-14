import Image from "@/components/ArtImage";

export default function ContentAboutCN() {
  return (
    <>
      <section className="about-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" src="/art/about-trust.webp" alt="" width={1024} height={900} priority />
        <div className="reveal">
          <p className="micro">关于我们</p>
          <h1 className="display">构建<span>链上</span>信任</h1>
          <p className="lead" style={{ "maxWidth": "600px", "margin": "20px auto 0" }}>我们相信，合规应当可编程、确定性且透明，而非由第三方 API 控制的黑箱。</p>
        </div>
      </div>
    </section>

    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="about-mission reveal">
          <h2>我们的使命</h2>
          <p>让链上合规成为 Web3 的基础能力，正如 SSL 之于互联网。每笔交易都应经过筛查，每项策略都应确定性执行，每条规则都应可审计——且不牺牲去中心化。</p>
        </div>

        <div className="stats-grid reveal">
          <div className="stat-item">
            <div className="num">3</div>
            <div className="label">安全审计轮次</div>
          </div>
          <div className="stat-item">
            <div className="num">300+</div>
            <div className="label">发现问题已解决</div>
          </div>
          <div className="stat-item">
            <div className="num">4</div>
            <div className="label">产品语言</div>
          </div>
          <div className="stat-item">
            <div className="num">0</div>
            <div className="label">严重依赖问题</div>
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
            <h3>确定性优先于信任</h3>
            <p>合规规则应对每笔交易以相同方式执行，没有隐藏逻辑，也没有人工例外。</p>
          </div>
          <div className="value-card reveal">
            <h3>透明优先于黑箱</h3>
            <p>所有策略、风险画像与筛查决策均上链且可公开审计。监管方可验证，用户可信赖。</p>
          </div>
          <div className="value-card reveal">
            <h3>去中心化优先于管控</h3>
            <p>我们不托管用户私钥。策略通过明确的协议角色与可验证的链上规则执行。</p>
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
