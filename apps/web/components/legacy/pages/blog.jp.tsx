import Link from "next/link";
import Image from "@/components/ArtImage";

export default function ContentBlogJP() {
  return (
    <>
      <section className="blog-hero fio-page-hero">
      <div className="glow glow-1"></div>
      <div className="container blog-hero-content">
        <div className="reveal">
          <p className="micro">ブログ</p>
          <h1 className="display fio-jp-blog-title">プログラマブルな<br /><span>オンチェーン<br />コンプライアンス</span><br className="jp-title-mobile-break" />の洞察</h1>
          <p className="lead" style={{ "maxWidth": "600px", "marginTop": "20px" }}>リスクエンジン、DeFi 規制、決定論的コンプライアンスのアーキテクチャを深掘りします。</p>
        </div>
      </div>
    </section>

    <div className="hr-fade"></div>

    <section className="section" style={{ "paddingTop": "60px" }}>
      <div className="container">
        <div className="reveal">
          <Link href="/jp/blog/travel-rule-on-chain" className="blog-card" prefetch={false}>
            <Image className="blog-thumb" src="/art/travel-rule-on-chain.webp" alt="" loading="lazy" />
            <div>
              <div style={{ "marginBottom": "8px" }}>
                <span className="tag">規制</span>
                <span className="date">2026年8月</span>
              </div>
              <h2>トラベルルールの設計</h2>
              <p>管轄区域ごとのトラベルルール義務を、安全な VASP 情報交換、オンチェーン移転制御、レビュー可能な証拠にマッピングします。</p>
            </div>
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 5l7 7-7 7" /></svg>
          </Link>
        </div>

        <div className="reveal" style={{ "marginTop": "16px" }}>
          <Link href="/jp/blog/why-on-chain-compliance" className="blog-card" prefetch={false}>
            <Image className="blog-thumb" src="/art/why-on-chain-compliance.webp" alt="" loading="lazy" />
            <div>
              <div style={{ "marginBottom": "8px" }}>
                <span className="tag">カテゴリー定義</span>
                <span className="date">2026年6月</span>
              </div>
              <h2>オンチェーン制御の境界</h2>
              <p>実行保証、オフチェーン証拠、測定可能な信頼性、明示的な障害境界をソースに沿って整理します。</p>
            </div>
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 5l7 7-7 7" /></svg>
          </Link>
        </div>
        <div className="reveal" style={{ "marginTop": "16px" }}>
          <Link href="/jp/blog/ofac-sanctions-screening-blockchain" className="blog-card" prefetch={false}>
            <Image className="blog-thumb" src="/art/ofac-sanctions-screening-blockchain.webp" alt="" loading="lazy" />
            <div>
              <div style={{ "marginBottom": "8px" }}>
                <span className="tag">コンプライアンス</span>
                <span className="date">2026年7月</span>
              </div>
              <h2>OFAC スクリーニング制御</h2>
              <p>OFAC リストの照合、所有権デューデリジェンス、ソースガバナンス、境界を明示したオンチェーン実行制御を組み合わせます。</p>
            </div>
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 5l7 7-7 7" /></svg>
          </Link>
        </div>
        <div className="reveal" style={{ "marginTop": "16px" }}>
          <Link href="/jp/blog/hong-kong-stablecoin-license" className="blog-card" prefetch={false}>
            <Image className="blog-thumb" src="/art/hong-kong-stablecoin-license.webp" alt="" loading="lazy" />
            <div>
              <div style={{ "marginBottom": "8px" }}>
                <span className="tag">規制</span>
                <span className="date">2026年7月</span>
              </div>
              <h2>香港のステーブルコイン規制</h2>
              <p>香港のステーブルコイン条例、リザーブ・償還義務、運用証拠を、境界を明示したオンチェーン制御にマッピングします。</p>
            </div>
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 5l7 7-7 7" /></svg>
          </Link>
        </div>
        <div className="reveal" style={{ "marginTop": "16px" }}>
          <Link href="/jp/blog/mica-stablecoin-compliance" className="blog-card" prefetch={false}>
            <Image className="blog-thumb" src="/art/mica-stablecoin-compliance.webp" alt="" loading="lazy" />
            <div>
              <div style={{ "marginBottom": "8px" }}>
                <span className="tag">規制</span>
                <span className="date">2026年7月</span>
              </div>
              <h2>MiCA ステーブルコイン規制</h2>
              <p>ART と EMT の義務、リザーブ・償還証拠、オンチェーントークン制御の実際の範囲を区別します。</p>
            </div>
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 5l7 7-7 7" /></svg>
          </Link>
        </div>
      </div>
    </section>
    </>
  );
}
