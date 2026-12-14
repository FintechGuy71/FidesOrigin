import Link from "next/link";
import Image from "@/components/ArtImage";

export default function ContentBlogCN() {
  return (
    <>
      <section className="blog-hero fio-page-hero">
      <div className="glow glow-1"></div>
      <div className="container blog-hero-content">
        <div className="reveal">
          <p className="micro">博客</p>
          <h1 className="display">可编程<br /><span>链上合规洞察</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "marginTop": "20px" }}>风险引擎、DeFi 监管与确定性合规架构的深度解析。</p>
        </div>
      </div>
    </section>

    <div className="hr-fade"></div>

    <section className="section" style={{ "paddingTop": "60px" }}>
      <div className="container">
        <div className="reveal">
          <Link href="/cn/blog/travel-rule-on-chain" className="blog-card" prefetch={false}>
            <Image className="blog-thumb" src="/art/travel-rule-on-chain.webp" alt="" loading="lazy" />
            <div>
              <div style={{ "marginBottom": "8px" }}>
                <span className="tag">监管</span>
                <span className="date">2026 年 8 月</span>
              </div>
              <h2>旅行规则架构</h2>
              <p>将因司法辖区而异的旅行规则义务映射到安全的 VASP 信息交换、链上转账控制与可审查证据。</p>
            </div>
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 5l7 7-7 7" /></svg>
          </Link>
        </div>

        <div className="reveal" style={{ "marginTop": "16px" }}>
          <Link href="/cn/blog/why-on-chain-compliance" className="blog-card" prefetch={false}>
            <Image className="blog-thumb" src="/art/why-on-chain-compliance.webp" alt="" loading="lazy" />
            <div>
              <div style={{ "marginBottom": "8px" }}>
                <span className="tag">概念定义</span>
                <span className="date">2026 年 6 月</span>
              </div>
              <h2>链上控制边界</h2>
              <p>与源码一致的架构：执行保证、链下证据、可测量可靠性与明确的失败边界。</p>
            </div>
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 5l7 7-7 7" /></svg>
          </Link>
        </div>
        <div className="reveal" style={{ "marginTop": "16px" }}>
          <Link href="/cn/blog/ofac-sanctions-screening-blockchain" className="blog-card" prefetch={false}>
            <Image className="blog-thumb" src="/art/ofac-sanctions-screening-blockchain.webp" alt="" loading="lazy" />
            <div>
              <div style={{ "marginBottom": "8px" }}>
                <span className="tag">合规</span>
                <span className="date">2026 年 7 月</span>
              </div>
              <h2>OFAC 制裁筛查</h2>
              <p>结合 OFAC 名单筛查、所有权尽职调查、来源治理与有边界的链上执行控制。</p>
            </div>
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 5l7 7-7 7" /></svg>
          </Link>
        </div>
        <div className="reveal" style={{ "marginTop": "16px" }}>
          <Link href="/cn/blog/hong-kong-stablecoin-license" className="blog-card" prefetch={false}>
            <Image className="blog-thumb" src="/art/hong-kong-stablecoin-license.webp" alt="" loading="lazy" />
            <div>
              <div style={{ "marginBottom": "8px" }}>
                <span className="tag">监管</span>
                <span className="date">2026 年 7 月</span>
              </div>
              <h2>中国香港稳定币牌照</h2>
              <p>将中国香港《稳定币条例》、储备与赎回义务及运营证据映射到有明确边界的链上控制。</p>
            </div>
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 5l7 7-7 7" /></svg>
          </Link>
        </div>
        <div className="reveal" style={{ "marginTop": "16px" }}>
          <Link href="/cn/blog/mica-stablecoin-compliance" className="blog-card" prefetch={false}>
            <Image className="blog-thumb" src="/art/mica-stablecoin-compliance.webp" alt="" loading="lazy" />
            <div>
              <div style={{ "marginBottom": "8px" }}>
                <span className="tag">监管</span>
                <span className="date">2026 年 7 月</span>
              </div>
              <h2>MiCA 稳定币监管</h2>
              <p>区分 ART 与 EMT 义务、储备与赎回证据，以及链上代币控制的实际范围。</p>
            </div>
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 5l7 7-7 7" /></svg>
          </Link>
        </div>
      </div>
    </section>
    </>
  );
}
