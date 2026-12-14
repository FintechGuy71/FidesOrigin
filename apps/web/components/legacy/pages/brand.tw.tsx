/* Interface palette and original designer assets */
import { siteMetrics } from "@/i18n/metrics.generated";

const SWATCHES = [
  { name: "Cool Paper", hex: "#f4f7fb", token: "--fio-ink" },
  { name: "Paper White", hex: "#ffffff", token: "--fio-surface" },
  { name: "Action Blue", hex: "#225ee5", token: "--action" },
  { name: "Sky Data", hex: "#deebff", token: "--fio-steel" },
  { name: "Lavender Data", hex: "#e6eafd", token: "--p-cream" },
  { name: "Night Ink", hex: "#040916", token: "--p-black" },
  { name: "Data Green", hex: "#006743", token: "--fio-success" },
  { name: "Risk Red", hex: "#ba1d27", token: "--fio-danger" },
];

export default function ContentBrandTW() {
  return (
    <>
      <section className="brand-hero fio-page-hero">
        <div className="container">
          <p className="micro">品牌</p>
          <h1 className="display" style={{ fontSize: "clamp(2rem, 4.5vw, 3.2rem)" }}>
            FidesOrigin <span>品牌資產</span>
          </h1>
          <p className="lead" style={{ maxWidth: "640px", marginTop: "20px" }}>
            機構級產品視覺體系——深墨介面、冷色閱讀表面、藍色行動點與精確的資料介面。
            原始設計師 Logo 文件已固定，不得重繪或改色。
          </p>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 0 }}>
        <div className="container">
          <div className="brand-grid">
            {/* Logo */}
            <div className="brand-panel">
              <h2>標識</h2>
              <div className="brand-logo-row">
                <div className="brand-logo-cell">
                  <picture><source srcSet="/brand/logo-dark-icon.webp" type="image/webp" /><img src="/brand/logo-dark-icon.png" loading="lazy" alt="FidesOrigin icon" width={56} height={56}  /></picture>
                  <div className="lbl">ICON</div>
                </div>
                <div className="brand-logo-cell">
                  <picture><source srcSet="/brand/logo-dark-full.webp" type="image/webp" /><img src="/brand/logo-dark-full.png" loading="lazy" alt="FidesOrigin full logo" height={40} width={160} style={{ objectFit: "contain" }}  /></picture>
                  <div className="lbl">FULL · LIGHT BG</div>
                </div>
              </div>
              <div className="brand-download">
                <a href="/brand/logo-dark-icon.png" download>圖標 PNG</a>
                <a href="/brand/logo-dark-icon.svg" download>Icon SVG</a>
                <a href="/brand/logo-dark-full.png" download>完整 PNG</a>
                <a href="/brand/logo-dark-stacked.png" download>堆疊 PNG</a>
              </div>
            </div>

            {/* Palette */}
            <div className="brand-panel">
              <h2>色板</h2>
              <div className="swatch-grid">
                {SWATCHES.map((s) => (
                  <div className="swatch" key={s.token}>
                    <div className="chip" style={{ background: s.hex }} />
                    <div className="meta">
                      <div className="name">{s.name}</div>
                      <div className="hex">{s.hex}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Typography */}
            <div className="brand-panel">
              <h2>字體</h2>
              <div className="type-row">
                <div style={{ fontFamily: "var(--font-sans)", fontSize: "1.6rem", fontWeight: 500, color: "var(--text)" }}>
                  Inter — 展示與正文
                </div>
                <div className="spec">標題與介面 · 流式字號 · 400/500/600</div>
              </div>
              <div className="type-row">
                <div style={{ fontFamily: "var(--font-sans)", fontSize: "1rem", color: "var(--text)" }}>
                  PingFang / Noto — 中文系統字體堆疊
                </div>
                <div className="spec">本地化正文 · 顯式中文回退</div>
              </div>
              <div className="type-row">
                <div style={{ fontFamily: "var(--font-mono)", fontSize: "0.85rem", color: "var(--text)" }}>
                  System Mono — {siteMetrics.riskAddresses} 筆記錄 · HTTP 200
                </div>
                <div className="spec">指標 · 標籤 · 等寬數字 · 已驗證即時資料</div>
              </div>
            </div>

            {/* Motif */}
            <div className="brand-panel">
              <h2>母題 — 驗證網絡</h2>
              <div className="motif-demo" />
              <p style={{ fontSize: "0.85rem", color: "var(--text-secondary)", marginTop: "16px", lineHeight: 1.7 }}>
                精確規則、功能色區與驗證網絡——每個圖形元素都承載證據，無意義不裝飾。
              </p>
              <div className="brand-download">
                <a href="/brand/og-image.jpg" download>OG 卡 JPG</a>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
