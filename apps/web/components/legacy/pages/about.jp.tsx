import Image from "@/components/ArtImage";

export default function ContentAboutJP() {
  return (
    <>
      <section className="about-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" src="/art/about-trust.webp" alt="" width={1024} height={900} priority />
        <div className="reveal">
          <p className="micro">私たちについて</p>
          <h1 className="display">オンチェーンで <span>信頼を構築</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "margin": "20px auto 0" }}>コンプライアンスは、サードパーティ API が管理するブラックボックスではなく、プログラマブルで決定論的、かつ透明であるべきだと私たちは考えます。</p>
        </div>
      </div>
    </section>

    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="about-mission reveal">
          <h2>私たちのミッション</h2>
          <p>オンチェーンコンプライアンスを、インターネットにおける SSL のように Web3 の基盤にすること。すべての取引がスクリーニングされ、すべてのポリシーが決定論的であり、すべてのルールが監査可能であること——分散性を犠牲にすることなく。</p>
        </div>

        <div className="stats-grid reveal">
          <div className="stat-item">
            <div className="num">3</div>
            <div className="label">セキュリティ監査ラウンド</div>
          </div>
          <div className="stat-item">
            <div className="num">300+</div>
            <div className="label">指摘事項を解決済み</div>
          </div>
          <div className="stat-item">
            <div className="num">4</div>
            <div className="label">対応言語</div>
          </div>
          <div className="stat-item">
            <div className="num">0</div>
            <div className="label">重大な依存関係の問題</div>
          </div>
        </div>
      </div>
    </section>

    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">バリュー</p>
          <h2 className="h2 section-title">私たちが大切にすること</h2>
        </div>
        <div className="values-grid">
          <div className="value-card reveal">
            <h3>信頼より決定論</h3>
            <p>コンプライアンスルールは、どの取引に対しても毎回同じように実行されるべきです。隠れたロジックも手動の例外処理もありません。</p>
          </div>
          <div className="value-card reveal">
            <h3>不透明より透明性</h3>
            <p>すべてのポリシー、リスクプロファイル、スクリーニング判定はオンチェーンに記録され、誰でも監査できます。規制当局は検証でき、ユーザーは信頼できます。</p>
          </div>
          <div className="value-card reveal">
            <h3>管理より分散化</h3>
            <p>私たちはユーザーの秘密鍵を預かりません。ポリシーは、明示的なプロトコルロールと検証可能なオンチェーンルールによって実行されます。</p>
          </div>
        </div>
      </div>
    </section>

    <section className="section">
      <div className="container">
        <div className="cta-section reveal">
          <h2 className="h1">オンチェーンコンプライアンスの未来を、私たちと共に</h2>
          <p>私たちのビジョンに共感してくださるビルダーを常に歓迎しています。</p>
          <div className="cta-buttons">
            <a href="mailto:contact@fidesorigin.com" className="btn btn-primary">お問い合わせ</a>
            <a href="https://github.com/FintechGuy71/FidesOrigin" className="btn btn-secondary" rel="noopener noreferrer">GitHub</a>
          </div>
        </div>
      </div>
    </section>
    </>
  );
}
