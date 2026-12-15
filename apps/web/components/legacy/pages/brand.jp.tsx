/* Interface palette and original designer assets */
import { StudioImage } from "@/components/art/Studio";
import { siteMetrics } from "@/i18n/metrics.generated";
import { SWATCHES } from "./brand.palette";

export default function ContentBrandJP() {
  return (
    <>
      <section className="brand-hero fio-page-hero">
        <div className="container">
          <p className="micro">ブランド</p>
          <h1 className="display" style={{ fontSize: "clamp(2rem, 4.5vw, 3.2rem)" }}>
            FidesOrigin <span>ブランドアセット</span>
          </h1>
          <p className="lead" style={{ maxWidth: "640px", marginTop: "20px" }}>
            温かみのあるグレーの背景と墨色の文字に、製品図の金属に合わせた銅色を添えています。
          </p>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 0 }}>
        <div className="container">
          <div className="brand-grid">
            {/* Logo */}
            <div className="brand-panel">
              <h2>ロゴ</h2>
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
                <a href="/brand/logo-dark-icon.png" download>アイコン PNG</a>
                <a href="/brand/logo-dark-icon.svg" download>Icon SVG</a>
                <a href="/brand/logo-dark-full.png" download>フル PNG</a>
                <a href="/brand/logo-dark-stacked.png" download>スタック PNG</a>
              </div>
            </div>

            {/* Palette */}
            <div className="brand-panel">
              <h2>パレット</h2>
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
              <h2>タイポグラフィ</h2>
              <div className="type-row">
                <div style={{ fontFamily: "var(--font-sans)", fontSize: "1.6rem", fontWeight: 500, color: "var(--text)" }}>
                  Inter — ディスプレイと本文
                </div>
                <div className="spec">見出しと UI · 流体タイプスケール · 400/500/600</div>
              </div>
              <div className="type-row">
                <div style={{ fontFamily: "var(--font-sans)", fontSize: "1rem", color: "var(--text)" }}>
                  Hiragino / Noto — 日本語システムスタック
                </div>
                <div className="spec">ローカライズ本文 · 明示的な日本語フォールバック</div>
              </div>
              <div className="type-row">
                <div style={{ fontFamily: "var(--font-mono)", fontSize: "0.85rem", color: "var(--text)" }}>
                  System Mono — {siteMetrics.riskAddresses} レコード · HTTP 200
                </div>
                <div className="spec">指標 · ラベル · タビュラー数字 · 検証済みライブデータ</div>
              </div>
            </div>

            {/* Motif */}
            <div className="brand-panel">
              <h2>取引経路</h2>
              <div className="brand-study"><StudioImage subject="relay" compact /></div>
              <p style={{ fontSize: "0.85rem", color: "var(--text-secondary)", marginTop: "16px", lineHeight: 1.7 }}>
                銅線はリスク情報からポリシーエンジン、コンプライアンスエンジンを経て実行へと至る流れを表します。
              </p>
              <div className="brand-download">
                <a href="/brand/og-image-jp.jpg" download>OG カード JPG</a>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
