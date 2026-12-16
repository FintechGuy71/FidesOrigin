import Link from "next/link";
import Image from "@/components/ArtImage";

export default function ContentAboutJP() {
  return (
    <>
      <section className="about-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" subject="about-trust" lang="jp" priority />
        <div className="reveal">
          <p className="micro">私たちについて</p>
          <h1 className="display">オンチェーンで <span>信頼を構築</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "margin": "20px auto 0" }}>FidesOrigin はオフチェーンのアドレス照会と、Sepolia テストネットでのオンチェーンルールの検証を支援します。</p>
        </div>
      </div>
    </section>

    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="about-mission reveal">
          <h2>私たちのミッション</h2>
          <p>開発者が判定の根拠となるデータやルールを確認できるよう、コントラクトのアドレス、テスト記録、<Link href="/jp/security" prefetch={false}>社内レビューの範囲</Link>を公開しています。</p>
        </div>

        <div className="stats-grid reveal">
          <div className="stat-item">
            <div className="num">3</div>
            <div className="label">2026年7月の社内レビュー</div>
          </div>
          <div className="stat-item">
            <div className="num">1</div>
            <div className="label">公開テストネット</div>
          </div>
          <div className="stat-item">
            <div className="num">4</div>
            <div className="label">サイトの対応言語</div>
          </div>
          <div className="stat-item">
            <div className="num">4</div>
            <div className="label">上図のコントラクト</div>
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
            <h3>再現できる判定</h3>
            <p>入力、コントラクトの状態、ポリシーのバージョンが同じなら、同じルールから同じ結果が得られるようにします。</p>
          </div>
          <div className="value-card reveal">
            <h3>検証できる根拠</h3>
            <p>照会 API はオフチェーンの記録を参照します。Sepolia に公開されたプロファイルは誰でもレジストリで確認できます。</p>
          </div>
          <div className="value-card reveal">
            <h3>秘密鍵の管理</h3>
            <p>利用者が自分の秘密鍵を管理します。コントラクトのロールによってポリシーを更新できる権限を定めます。</p>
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
