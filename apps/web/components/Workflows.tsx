import { Fragment } from "react";
import { FlowNodeArt } from "@/components/art/SectionArt";
import type { Dict } from "@/i18n/dictionaries/en";
import { siteMetrics } from "@/i18n/metrics.generated";
import { DIAMOND_FACET_COUNT } from "@/lib/deployment";

/* ================================================================
   WORKFLOWS — 风险数据 → 引擎 → 链上动作
   ================================================================
   v1：三张描边卡片 + 一个深色「账本」面板，四节点用 32×12 的小箭头连接。
   整段没有一条贯穿的线，读者看不出这是一个流水线。

   v2：顶部一条贯穿的发丝线，线上三个节点，节点下挂内容 ——
   步骤本身就是刻度；底部墨色面板里，四个流程节点各带一枚仪器徽记，
   节点之间的连接线由 CSS 画在网格间隙上。
   ================================================================ */

/* 流程标题是「词项 → 词项 → 词项」。把每个词项连同它后面的箭头绑成不可拆的整体，
   只允许在词项之间断行：默认的 CJK 断行会在词项内部任意位置断开，实测
   「风险数据 → 引 / 擎 → 链上执行」把「引擎」劈成两行，日文 390 宽下末行只剩
   孤字「ン」。词项之间的空格留在 span 之外，是唯一的断点。 */
const FLOW_ARROW = "\u2192";

function FlowTitle({ title }: { title: string }) {
  const terms = title.split(FLOW_ARROW).map(part => part.trim()).filter(Boolean);
  if (terms.length < 2) return <h2 className="fx-h2">{title}</h2>;
  return (
    <h2 className="fx-h2 fx-h2--flow">
      {terms.map((term, index) => (
        <Fragment key={term + "-" + index}>
          <span className="fx-flow-term">{index < terms.length - 1 ? term + " " + FLOW_ARROW : term}</span>
          {index < terms.length - 1 ? " " : null}
        </Fragment>
      ))}
    </h2>
  );
}

export default function Workflows({ d }: { d: Dict["home"]["workflows"] }) {
  const steps = [
    { number: "001", label: d.step1Label, sub: d.step1Sub },
    { number: "002", label: d.step2Label, sub: d.step2Sub },
    { number: "003", label: d.step3Label, sub: d.step3Sub },
  ];
  const nodes = [d.flowNode1, d.flowNode2, d.flowNode3, d.flowNode4];
  /* 每个节点挂一条读数，且每条都必须可核对：情报记录数来自构建期拉取的真实指标，
     闸门数与 facet 数来自图版与 deployments.json，收据是 2026-12-12 同步任务
     真实写入 Sepolia 的交易（可在 Etherscan 上验证）。此前这里印着编造的
     记录数、24ms 延迟与不存在的收据哈希。 */
  const readouts = [
    `${siteMetrics.riskAddresses} RECORDS`,
    "4 GATES",
    `${DIAMOND_FACET_COUNT} FACETS`,
    "0x2a2c…4da4",
  ];

  return (
    <section id="capabilities" className="home-section fx-paper workflow-section">
      <div className="home-shell">
        <header className="home-head">
          <p className="fx-eyebrow">{d.caption}</p>
          <FlowTitle title={d.title} />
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
                <small>{readouts[index]}</small>
              </li>
            ))}
          </ol>
          <div className="workflow-ledger-foot">
            <span>PIPELINE · 4 STAGES</span>
            <span>SEPOLIA · 11155111</span>
            <span>FINAL STATE VERIFIED</span>
          </div>
        </div>
      </div>
    </section>
  );
}
