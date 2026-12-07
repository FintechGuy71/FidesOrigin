import { FlowNodeArt } from "@/components/art/SectionArt";
import type { Dict } from "@/i18n/dictionaries/en";

/* ================================================================
   WORKFLOWS — 风险数据 → 引擎 → 链上动作
   ================================================================
   v1：三张描边卡片 + 一个深色「账本」面板，四节点用 32×12 的小箭头连接。
   整段没有一条贯穿的线，读者看不出这是一个流水线。

   v2：顶部一条贯穿的发丝线，线上三个节点，节点下挂内容 ——
   步骤本身就是刻度；底部墨色面板里，四个流程节点各带一枚仪器徽记，
   节点之间的连接线由 CSS 画在网格间隙上。
   ================================================================ */

export default function Workflows({ d }: { d: Dict["home"]["workflows"] }) {
  const steps = [
    { number: "001", label: d.step1Label, sub: d.step1Sub },
    { number: "002", label: d.step2Label, sub: d.step2Sub },
    { number: "003", label: d.step3Label, sub: d.step3Sub },
  ];
  const nodes = [d.flowNode1, d.flowNode2, d.flowNode3, d.flowNode4];

  return (
    <section id="capabilities" className="home-section fx-paper workflow-section">
      <div className="home-shell">
        <header className="home-head">
          <p className="fx-eyebrow">{d.caption}</p>
          <h2 className="fx-h2">{d.title}</h2>
          <p className="fx-lead">{d.body}</p>
        </header>

        <ol className="workflow-steps">
          {steps.map((step) => (
            <li key={step.number}>
              <span className="fx-index">{step.number}</span>
              <h3>{step.label}</h3>
              <p>{step.sub}</p>
            </li>
          ))}
        </ol>

        <div className="workflow-ledger">
          <div className="workflow-ledger-head">
            <span>{d.flowLabel}</span>
            <strong>
              <i aria-hidden="true" />
              {d.flowLive}
            </strong>
          </div>
          <ol className="workflow-flow">
            {nodes.map((node, index) => (
              <li key={node}>
                <FlowNodeArt index={index} />
                <span>{node}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
