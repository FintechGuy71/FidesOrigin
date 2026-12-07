import type { Dict } from "@/i18n/dictionaries/en";

/* ================================================================
   JOURNEY — 四步接入路径
   ================================================================
   v1：四张卡片在移动端横向滚动（tabindex=0 以便键盘滚动），
   桌面端四列等宽，卡片之间没有任何关联。

   v2：一条贯穿的时间轴，四枚节点落在轴上，节点下挂内容；
   引言面板改用墨色 + 展示衬线，作为整段的收束。
   保留 tabindex=0 —— core-flows.spec.ts 断言这个滚动区可聚焦。
   ================================================================ */

export default function Testimonials({ d }: { d: Dict["home"]["journey"] }) {
  const steps = [
    { number: "01", title: d.j1Title, description: d.j1Desc, detail: d.j1Detail },
    { number: "02", title: d.j2Title, description: d.j2Desc, detail: d.j2Detail },
    { number: "03", title: d.j3Title, description: d.j3Desc, detail: d.j3Detail },
    { number: "04", title: d.j4Title, description: d.j4Desc, detail: d.j4Detail },
  ];

  return (
    <section className="home-section fx-paper fx-paper-2 journey-section">
      <div className="home-shell">
        <header className="home-head">
          <p className="fx-eyebrow">{d.caption}</p>
          <h2 className="fx-h2">{d.title}</h2>
          <p className="fx-lead">{d.body}</p>
        </header>

        <ol className="journey-track" aria-label={d.title} tabIndex={0}>
          {steps.map((step) => (
            <li key={step.number}>
              <span className="fx-index">{step.number}</span>
              <h3>{step.title}</h3>
              <p>{step.description}</p>
              <small>{step.detail}</small>
            </li>
          ))}
        </ol>

        <figure className="journey-quote">
          <blockquote>“{d.quote}”</blockquote>
          <figcaption>
            <strong>{d.quoteName}</strong>
            <span>{d.quoteRole}</span>
          </figcaption>
        </figure>
      </div>
    </section>
  );
}
