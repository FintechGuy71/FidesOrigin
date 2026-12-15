/* Interface palette and original designer assets */
import { StudioImage } from "@/components/art/Studio";
import { siteMetrics } from "@/i18n/metrics.generated";
import { SWATCHES } from "./brand.palette";

export default function ContentBrandEN() {
  return (
    <>
      <section className="brand-hero fio-page-hero">
        <div className="container">
          <p className="micro">Brand</p>
          <h1 className="display" style={{ fontSize: "clamp(2rem, 4.5vw, 3.2rem)" }}>
            FidesOrigin <span>brand assets</span>
          </h1>
          <p className="lead" style={{ maxWidth: "640px", marginTop: "20px" }}>
            Warm grey paper, graphite type and copper details carry the visual language of the product illustrations.
          </p>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 0 }}>
        <div className="container">
          <div className="brand-grid">
            {/* Logo */}
            <div className="brand-panel">
              <h2>Logo</h2>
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
                <a href="/brand/logo-dark-icon.png" download>Icon PNG</a>
                <a href="/brand/logo-dark-icon.svg" download>Icon SVG</a>
                <a href="/brand/logo-dark-full.png" download>Full PNG</a>
                <a href="/brand/logo-dark-stacked.png" download>Stacked PNG</a>
              </div>
            </div>

            {/* Palette */}
            <div className="brand-panel">
              <h2>Palette</h2>
              <div className="swatch-grid">
                {SWATCHES.map((s) => (
                  <div className="swatch" key={s.token}>
                    <div className="chip" style={{ background: "var(" + s.token + ")" }} />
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
              <h2>Typography</h2>
              <div className="type-row">
                <div style={{ fontFamily: "var(--font-display)", fontSize: "1.6rem", fontWeight: 400, color: "var(--text)" }}>
                  Instrument Serif — Display
                </div>
                <div className="spec">Headlines · display scale · 400</div>
              </div>
              <div className="type-row">
                <div style={{ fontFamily: "var(--font-sans)", fontSize: "1rem", fontWeight: 500, color: "var(--text)" }}>
                  Inter — UI & Body
                </div>
                <div className="spec">Interface & body copy · fluid type scale · 400/500/600</div>
              </div>
              <div className="type-row">
                <div style={{ fontFamily: "var(--font-sans)", fontSize: "1rem", color: "var(--text)" }}>
                  PingFang / Noto — CJK System Stack
                </div>
                <div className="spec">Localized text · explicit Chinese / Japanese fallbacks</div>
              </div>
              <div className="type-row">
                <div style={{ fontFamily: "var(--font-mono)", fontSize: "0.85rem", color: "var(--text)" }}>
                  System Mono — {siteMetrics.riskAddresses} records · HTTP 200
                </div>
                <div className="spec">Metrics · labels · tabular numerals · verified live data</div>
              </div>
            </div>

            {/* Motif */}
            <div className="brand-panel">
              <h2>Transaction path</h2>
              <div className="brand-study"><StudioImage subject="relay" compact /></div>
              <p style={{ fontSize: "0.85rem", color: "var(--text-secondary)", marginTop: "16px", lineHeight: 1.7 }}>
                Copper traces carry a transaction through four stages, from risk intelligence to contract execution.
              </p>
              <div className="brand-download">
                <a href="/brand/og-image.jpg" download>OG Card JPG</a>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
