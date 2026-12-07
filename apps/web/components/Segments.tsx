import { AgentEmblem, RwaEmblem, StablecoinEmblem } from "@/components/art/SectionArt";
import type { Dict } from "@/i18n/dictionaries/en";

/* ================================================================
   SEGMENTS — 三类受监管主体
   ================================================================
   v1：三张等宽卡片，编号 + 标题 + 描述 + 列表，四段文字堆叠，没有视觉锚点。

   v2：每类主体先给一枚徽记（稳定币的冻结闸、RWA 的白名单闸、代理的策略边界），
   再给编号与文案；徽记本身就说明了「这类客户最关键的那个动作」。
   ================================================================ */

export default function Segments({ d }: { d: Dict["home"]["segments"] }) {
  const segments = [
    { number: "S.01", title: d.s1Title, description: d.s1Desc, points: d.s1Points, emblem: <StablecoinEmblem /> },
    { number: "S.02", title: d.s2Title, description: d.s2Desc, points: d.s2Points, emblem: <RwaEmblem /> },
    { number: "S.03", title: d.s3Title, description: d.s3Desc, points: d.s3Points, emblem: <AgentEmblem /> },
  ];

  return (
    <section id="segments" className="home-section fx-paper fx-paper-2 segments-section">
      <div className="home-shell">
        <header className="home-head">
          <p className="fx-eyebrow">{d.caption}</p>
          <h2 className="fx-h2">{d.title}</h2>
          <p className="fx-lead">{d.body}</p>
        </header>

        <div className="segment-index">
          {segments.map((segment) => (
            <article key={segment.number}>
              <div className="segment-emblem">{segment.emblem}</div>
              <span className="fx-index">{segment.number}</span>
              <h3>{segment.title}</h3>
              <p>{segment.description}</p>
              <ul>
                {segment.points.map((point) => (
                  <li key={point}>{point}</li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
