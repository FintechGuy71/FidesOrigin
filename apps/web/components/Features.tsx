import DeferredImg from "@/components/DeferredImg";

/* 三层防护的三幅面板插画（重绘后的位图，public/illustrations/）。 */
const CAPABILITY_ART = [
  "/illustrations/art-capability-risk-intelligence.jpg",
  "/illustrations/art-capability-policy-engine.jpg",
  "/illustrations/art-capability-audit-ledger.jpg",
];
import type { Dict } from "@/i18n/dictionaries/en";

/* ================================================================
   FEATURES — 三层机构级防护
   ================================================================
   v1：三行「左文右图」卡片，图片是三张 47KB 的位图，懒加载占位。
   位图与文案之间没有对应关系 —— 换一张图也说得通。

   v2：三幅代码绘制的仪器图，各自画的正是该能力在讲的那件事：
   风险情报画四路情报源汇聚与命中，策略引擎画四道闸门与放行/隔离分叉，
   审计合规画 Merkle 证明路径与收据台账。全部内联 SVG，零网络请求。
   ================================================================ */

type Feature = {
  number: string;
  title: string;
  subtitle: string;
  description: string;
  tags: string[];
  caption: string;
};

export default function Features({ d }: { d: Dict["home"]["features"] }) {
  const features: Feature[] = [
    { number: "01", title: d.f1Title, subtitle: d.f1Sub, description: d.f1Desc, tags: ["OFAC", "UKSL", "OpenSanctions", "Scam Sniffer"], caption: d.radarCaption },
    { number: "02", title: d.f2Title, subtitle: d.f2Sub, description: d.f2Desc, tags: ["KYC/AML", "Tx Limits", "Timelock"], caption: d.policyCaption },
    { number: "03", title: d.f3Title, subtitle: d.f3Sub, description: d.f3Desc, tags: ["Receipts", "Merkle Proofs", "Final State"], caption: d.shieldCaption },
  ];

  return (
    <section id="features" className="home-section fx-ink features-section">
      <div className="home-shell">
        <header className="home-head home-head--ink">
          <p className="fx-eyebrow">{d.caption}</p>
          <h2 className="fx-h2">{d.title}</h2>
          <p className="fx-lead">{d.body}</p>
        </header>

        <div className="capability-list">
          {features.map((feature, index) => (
            <article className="capability-row" key={feature.number}>
              <div className="capability-copy">
                <span className="fx-index">{feature.number}</span>
                <h3>{feature.title}</h3>
                <p className="capability-subtitle">{feature.subtitle}</p>
                <p className="capability-description">{feature.description}</p>
                <ul>
                  {feature.tags.map((tag) => (
                    <li key={tag}>{tag}</li>
                  ))}
                </ul>
              </div>
              <figure className="capability-visual">
                <figcaption className="capability-art-caption">
                  <span>{feature.caption}</span>
                  <span aria-hidden="true">{feature.number}</span>
                </figcaption>
                <div className="capability-art-frame">
                  <DeferredImg src={CAPABILITY_ART[index]} alt={feature.caption} />
                </div>
              </figure>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
