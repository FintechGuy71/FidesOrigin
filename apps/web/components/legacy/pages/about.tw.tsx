import Link from "next/link";
import Image from "@/components/ArtImage";

export default function ContentAboutTW() {
  return (
    <>
      <section className="about-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" subject="about-trust" lang="tw" priority />
        <div className="reveal">
          <p className="micro">關於我們</p>
          <h1 className="display">在鏈上建立<span>信任</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "margin": "20px auto 0" }}>FidesOrigin 提供鏈下地址篩查，讓團隊能在 Sepolia 測試網上驗證鏈上規則。</p>
        </div>
      </div>
    </section>

    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="about-mission reveal">
          <h2>我們的使命</h2>
          <p>開發者應能追溯一次篩查採用了哪些資料、執行了哪條規則。我們公開合約地址、測試紀錄與<Link href="/tw/security" prefetch={false}>內部工程審查範圍</Link>。</p>
        </div>

        <div className="stats-grid reveal">
          <div className="stat-item">
            <div className="num">3</div>
            <div className="label">2026 年 7 月內部審查</div>
          </div>
          <div className="stat-item">
            <div className="num">1</div>
            <div className="label">公開測試網</div>
          </div>
          <div className="stat-item">
            <div className="num">4</div>
            <div className="label">網站語言</div>
          </div>
          <div className="stat-item">
            <div className="num">4</div>
            <div className="label">上圖所示合約</div>
          </div>
        </div>
      </div>
    </section>

    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">核心價值</p>
          <h2 className="h2 section-title">我們的信念</h2>
        </div>
        <div className="values-grid">
          <div className="value-card reveal">
            <h3>可重現的檢查</h3>
            <p>輸入、合約狀態及策略版本相同時，同一條規則應給出相同結果。</p>
          </div>
          <div className="value-card reveal">
            <h3>可追溯的證據</h3>
            <p>篩查 API 會讀取鏈下紀錄。任何人都能透過登錄檔核對已發布至 Sepolia 的資料。</p>
          </div>
          <div className="value-card reveal">
            <h3>使用者保管私鑰</h3>
            <p>使用者自行保管私鑰，合約中的角色權限決定誰能更新策略。</p>
          </div>
        </div>
      </div>
    </section>

    <section className="section">
      <div className="container">
        <div className="cta-section reveal">
          <h2 className="h1">與我們共建鏈上合規的未來</h2>
          <p>我們持續尋找與我們擁有相同願景的建設者。</p>
          <div className="cta-buttons">
            <a href="mailto:contact@fidesorigin.com" className="btn btn-primary">與我們聯繫</a>
            <a href="https://github.com/FintechGuy71/FidesOrigin" className="btn btn-secondary" rel="noopener noreferrer">GitHub</a>
          </div>
        </div>
      </div>
    </section>
    </>
  );
}
