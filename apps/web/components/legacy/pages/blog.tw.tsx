import Link from "next/link";
import Image from "@/components/ArtImage";

export default function ContentBlogTW() {
  return (
    <>
      <section className="blog-hero fio-page-hero">
      <div className="glow glow-1"></div>
      <div className="container blog-hero-content">
        <div className="reveal">
          <p className="micro">部落格</p>
          <h1 className="display">可編程<br /><span>鏈上合規洞察</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "marginTop": "20px" }}>風險引擎、DeFi 監管與確定性合規架構的深度解析。</p>
        </div>
      </div>
    </section>

    <div className="hr-fade"></div>

    <section className="section" style={{ "paddingTop": "60px" }}>
      <div className="container">
        <div className="reveal">
          <Link href="/tw/blog/travel-rule-on-chain" className="blog-card" prefetch={false}>
            <Image className="blog-thumb" src="/art/travel-rule-on-chain.webp" alt="" loading="lazy" />
            <div>
              <div style={{ "marginBottom": "8px" }}>
                <span className="tag">監管</span>
                <span className="date">2026 年 8 月</span>
              </div>
              <h2>旅行規則架構</h2>
              <p>將因司法轄區而異的旅行規則義務映射到安全的 VASP 資訊交換、鏈上轉帳控制與可審查證據。</p>
            </div>
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 5l7 7-7 7" /></svg>
          </Link>
        </div>

        <div className="reveal" style={{ "marginTop": "16px" }}>
          <Link href="/tw/blog/why-on-chain-compliance" className="blog-card" prefetch={false}>
            <Image className="blog-thumb" src="/art/why-on-chain-compliance.webp" alt="" loading="lazy" />
            <div>
              <div style={{ "marginBottom": "8px" }}>
                <span className="tag">概念定義</span>
                <span className="date">2026 年 6 月</span>
              </div>
              <h2>鏈上控制邊界</h2>
              <p>與原始碼一致的架構：執行保證、鏈下證據、可測量可靠性與明確的失敗邊界。</p>
            </div>
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 5l7 7-7 7" /></svg>
          </Link>
        </div>
        <div className="reveal" style={{ "marginTop": "16px" }}>
          <Link href="/tw/blog/ofac-sanctions-screening-blockchain" className="blog-card" prefetch={false}>
            <Image className="blog-thumb" src="/art/ofac-sanctions-screening-blockchain.webp" alt="" loading="lazy" />
            <div>
              <div style={{ "marginBottom": "8px" }}>
                <span className="tag">合規</span>
                <span className="date">2026 年 7 月</span>
              </div>
              <h2>OFAC 制裁篩查</h2>
              <p>結合 OFAC 名單篩查、所有權盡職調查、來源治理與有邊界的鏈上執行控制。</p>
            </div>
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 5l7 7-7 7" /></svg>
          </Link>
        </div>
        <div className="reveal" style={{ "marginTop": "16px" }}>
          <Link href="/tw/blog/hong-kong-stablecoin-license" className="blog-card" prefetch={false}>
            <Image className="blog-thumb" src="/art/hong-kong-stablecoin-license.webp" alt="" loading="lazy" />
            <div>
              <div style={{ "marginBottom": "8px" }}>
                <span className="tag">監管</span>
                <span className="date">2026 年 7 月</span>
              </div>
              <h2>中國香港穩定幣牌照</h2>
              <p>將中國香港《穩定幣條例》、儲備與贖回義務及營運證據映射到有明確邊界的鏈上控制。</p>
            </div>
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 5l7 7-7 7" /></svg>
          </Link>
        </div>
        <div className="reveal" style={{ "marginTop": "16px" }}>
          <Link href="/tw/blog/mica-stablecoin-compliance" className="blog-card" prefetch={false}>
            <Image className="blog-thumb" src="/art/mica-stablecoin-compliance.webp" alt="" loading="lazy" />
            <div>
              <div style={{ "marginBottom": "8px" }}>
                <span className="tag">監管</span>
                <span className="date">2026 年 7 月</span>
              </div>
              <h2>MiCA 穩定幣監管</h2>
              <p>區分 ART 與 EMT 義務、儲備與贖回證據，以及鏈上代幣控制的實際範圍。</p>
            </div>
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 5l7 7-7 7" /></svg>
          </Link>
        </div>
      </div>
    </section>
    </>
  );
}
