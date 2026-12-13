import type { ReactNode } from "react";
import { Arc, Bar, Diamond, Label, Node, Path, Rings, Scene, Ticks, polar } from "./primitives";

/* 800 × 600. All three plates use the same side margins and evidence baseline. */
const W = 800;
const H = 600;

/* 三笔交易是 2026-12-12 写入 Sepolia 的真实收据；Merkle 根 0x62c7…0c53 是
   2026-12-10 的链上更新（tx 0x02cafd11…1b88，区块 12309982）。两者日期不同，
   因此正文只说「可在 Etherscan 上核对」，不写统一的同步日期。 */
const RECEIPTS: Array<[string, string]> = [
  ["0x2a2c…4da4", "12322502"],
  ["0xef1a…20cc", "12322503"],
  ["0xed4a…c108", "12322504"],
];
const MERKLE_ROOT = "0x62c7…0c53";

/** 坐标精度：一位小数。 */
const n1 = (v: number) => (Math.round(v * 10) / 10).toString();

function Fig({ title, caption, children }: { title: string; caption: string; children: ReactNode }) {
  return (
    <Scene viewBox={`0 0 ${W} ${H}`} tone="ink" className="capability-art fio-plate">
      <Label x={48} y={78} className="fio-art-text">{title}</Label>
      <Label x={48} y={110} className="fio-art-text-dim">{caption}</Label>
      <g transform="translate(0 -16)">{children}</g>
    </Scene>
  );
}

/* Route each source to a distinct point on the input ring. */
export function RiskIntelligenceArt() {
  const cx = 430;
  const cy = 360;
  const gx = 654;
  const r = 62;
  const sources: Array<[string, number, number]> = [
    ["OFAC", 238, 315],
    ["UKSL", 320, 285],
    ["OPENSANCTIONS", 401, 255],
    ["SCAM SNIFFER", 482, 225],
  ];
  return (
    <Fig title="RISK INTELLIGENCE" caption="OFF-CHAIN SOURCES · SCORE EXAMPLE">
      {/* 标签左对齐到 x=48（与眉标同一条左轨），节点在 x=220：窄屏下标注放大到
          17 单位时 OPENSANCTIONS 会涨到 150 单位，节点再靠左就会压到标签。 */}
      {sources.map(([name, y, deg]) => {
        const [tx, ty] = polar(cx, cy, r, deg);
        const ux = (cx - tx) / r;
        const uy = (cy - ty) / r;
        const c1x = 220 + (tx - 220) * 0.45;
        return (
          <g key={name}>
            <Label x={48} y={y + 4} className="fio-art-text-dim">{name}</Label>
            <Path
              d={`M228 ${y}C${n1(c1x)} ${y} ${n1(tx - ux * 60)} ${n1(ty - uy * 60)} ${n1(tx)} ${n1(ty)}`}
              className="fio-art-link"
            />
            <Node x={220} y={y} r={6} tone="node" />
          </g>
        );
      })}
      <Rings cx={cx} cy={cy} radii={[r]} className="fio-art-figure" />
      <Ticks cx={cx} cy={cy} r={44} count={36} len={4} majorEvery={9} majorLen={10} className="fio-art-figure" />
      <Node x={cx} y={cy} r={6} tone="node" />
      <Path d={`M${cx + r} ${cy}H${gx - 97}`} className="fio-art-link" />
      <Rings cx={gx} cy={cy} radii={[97]} className="fio-art-figure" />
      <Arc cx={gx} cy={cy} r={81} from={62} to={120} className="fio-art-link" />
      <Arc cx={gx} cy={cy} r={81} from={-120} to={58} className="fio-art-accent" />
      <Label x={gx} y={cy + 6} anchor="middle" className="fio-art-text-lg">SCORE</Label>
    </Fig>
  );
}

/* Connect at the edges of each filled gate, never behind its surface. */
export function PolicyEngineArt() {
  const gates: Array<[string, number]> = [
    ["KYC TIER", 130],
    ["TX LIMIT", 270],
    ["GEO-FENCE", 410],
    ["TIMELOCK", 550],
  ];
  const y = 362;
  return (
    <Fig title="POLICY ENGINE" caption="COMPILED RULES">
      {/* 三幅能力图版共用左轨 x=48 与右轨 x=751：此前 cap-1 是 48–750、cap-2 是 84–749.5、
          cap-3 是 84–716，三幅并排时没有共同横向度量。 */}
      <Path d={`M48 ${y}H84M176 ${y}H224M316 ${y}H364M456 ${y}H504`} className="fio-art-link" />
      <Path d="M569.2 335.2L640 236H683M569.3 388.7L640 486H683" className="fio-art-link" />
      {gates.map(([name, x]) => (
        <g key={name}>
          <Diamond cx={x} cy={y} r={46} className="fio-art-figure-surface" />
          <Node x={x} y={y} r={x === 550 ? 8 : 6} tone={x === 550 ? "accent" : "node"} />
          <Label x={x === 550 ? x - 12 : x} y={y - 76} anchor="middle" className="fio-art-text">{name}</Label>
        </g>
      ))}
      <Label x={698} y={240} className="fio-art-text">ALLOW</Label>
      <Label x={698} y={490} className="fio-art-text">DENY</Label>
    </Fig>
  );
}

/* ── 03 审计合规：Merkle 证明路径 + 三笔真实收据 ────────────────────
   主导形体：证明路径。叶子与中间节点用结构性标签，不印哈希 —— 真实证据
   （收据、区块、Merkle 根）放在下方，都可在 Sepolia Etherscan 上核对。
   强调路径止于方框**边缘**：此前它的竖段直接穿过 NODE A 方框，被方框的实心
   填充切断 28.7px —— 线在框的两侧都露出来，读作「被切断」而不是「经过节点」。 */
export function AuditLedgerArt() {
  /* 四个叶子铺满 48–751（与 cap-1 / cap-2 共用左右轨）：叶子框宽 112、间距 85，
     4×112 + 3×85 = 703，48 + 703 = 751。此前是 84–716，比另两幅窄 35 单位。 */
  const mids: Array<[number, string]> = [[202, "NODE A"], [596, "NODE B"]];
  const leaves: Array<[number, string]> = [[104, "LEAF 01"], [301, "LEAF 02"], [498, "LEAF 03"], [695, "LEAF 04"]];
  return (
    <Fig title="AUDIT SHIELD" caption="MERKLE PROOF EXAMPLE">
      {/* NODE B 必须也有通往 ROOT 的边：只有左侧一条入边时，{LEAF 03, LEAF 04, NODE B}
          与 {LEAF 01, LEAF 02, NODE A, ROOT} 是两个不连通分量，NODE B 读作孤儿。
          两条入边对称落在 ROOT 底边的 x=380 / x=420，互不重合。 */}
      <Path d="M301 350V338H224V324M498 350V338H695V350M596 338V324M596 292V276H420V264" className="fio-art-link" />
      <Bar x={330} y={232} width={140} height={32} className="fio-art-figure-surface" />
      <Label x={400} y={253} anchor="middle" className="fio-art-text">ROOT</Label>
      {mids.map(([x, name]) => (
        <g key={name}>
          <Bar x={x - 62} y={292} width={124} height={32} className="fio-art-figure-surface" />
          <Label x={x} y={313} anchor="middle" className="fio-art-text-dim">{name}</Label>
        </g>
      ))}
      {leaves.map(([x, name], index) => (
        <g key={name}>
          <Bar x={x - 56} y={350} width={112} height={32} className={index === 0 ? "fio-art-accent-surface" : "fio-art-figure-surface"} />
          <Label x={x} y={371} anchor="middle" className={index === 0 ? "fio-art-text-accent" : "fio-art-text-dim"}>{name}</Label>
        </g>
      ))}
      {/* 强调路径必须画在方框之后：它的三个端点都落在方框边缘上，画在之前会被方框
          的 50% 白描边盖住，叠出 11.626 / 10.533 / 10.657:1 —— 比面板强调色 9.243:1
          还亮。画在之后是强调色盖住方框边，接点处是纯强调色。 */}
      <Path d="M104 350V338H180V324M202 292V276H380V264" className="fio-art-accent" />
      <Label x={50} y={422} className="fio-art-text-dim">RISK RECEIPTS</Label>
      <Label x={50} y={458} className="fio-art-text fio-art-hash">12 DEC 2026</Label>
      {RECEIPTS.map(([tx, block], index) => {
        const y = 414 + index * 34;
        return (
          <g key={tx}>
            <Label x={354} y={y + 4} className="fio-art-text fio-art-hash">{tx}</Label>
            <Label x={750} y={y + 4} anchor="end" className="fio-art-text fio-art-hash">BLOCK {block}</Label>
          </g>
        );
      })}
      <Path d="M50 506H750" className="fio-art-link" />
      <Label x={50} y={538} className="fio-art-text-dim">MERKLE ROOT · 10 DEC 2026</Label>
      <Label x={750} y={538} anchor="end" className="fio-art-text fio-art-hash">{MERKLE_ROOT}</Label>
    </Fig>
  );
}

export function CapabilityArt({ variant }: { variant: 1 | 2 | 3 }) {
  if (variant === 1) return <RiskIntelligenceArt />;
  if (variant === 2) return <PolicyEngineArt />;
  return <AuditLedgerArt />;
}
