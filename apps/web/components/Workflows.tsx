import { StudioImage } from "@/components/art/Studio";
import type { Dict } from "@/i18n/dictionaries/en";
import { receipts, shortHash } from "@/components/art/auditEvidence";
import { DIAMOND_FACET_COUNT } from "@/lib/deployment";

export default function Workflows({ d }: { d: Dict["home"]["workflows"] }) {
  const nodes = [d.flowNode1, d.flowNode2, d.flowNode3, d.flowNode4];
  // The receipt is an example from the dated evidence links in Features.
  const readouts = [
    "4 SOURCES",
    "4 GATES",
    `${DIAMOND_FACET_COUNT} FACETS`,
    shortHash(receipts[0].tx),
  ];

  return (
    <section id="capabilities" className="home-section workflow-section">
      <div className="home-shell">
        <header className="home-head">
          <p className="fx-eyebrow">{d.caption}</p>
          <h2 className="fx-h2">{d.title}</h2>
          <p className="fx-lead">{d.body}</p>
        </header>

        <div className="workflow-ledger">
          <StudioImage subject="relay" />
          <ol className="workflow-flow">
            {nodes.map((node, index) => (
              <li key={node}>
                <span>{node}</span>
                <small>{readouts[index]}</small>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
