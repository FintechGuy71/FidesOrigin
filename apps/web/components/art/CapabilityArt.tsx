import { Arc, Bar, Brackets, Cross, Diamond, Grid, Label, Node, Packet, Path, Ring, Rings, Scene, Ticks, polar } from "./primitives";

/* ═══════════════════════════════════════════════════════════════════
   CAPABILITY ART — 首页三个能力场景（640 × 480）
   ═══════════════════════════════════════════════════════════════════
   01 风险情报：多源汇聚 → 归一化核心 → 节点星座，两处命中被标记。
   02 策略引擎：KYC → 限额 → 地域 → 时锁四道闸门，末端分叉为放行 / 隔离。
   03 审计合规：Merkle 证明路径 + 收据台账，证明可独立复核。
   ═══════════════════════════════════════════════════════════════════ */

const W = 640;
const H = 480;
const VIEWBOX = "0 0 640 480";

/* ── 01 风险情报 ─────────────────────────────────────────────────── */

const CLUSTER: Array<[number, number]> = [
  [150, 150], [205, 118], [252, 176], [302, 138], [360, 166],
  [412, 128], [456, 186], [418, 262], [470, 302], [382, 322],
  [300, 302], [240, 332], [188, 272], [262, 222],
];
const CLUSTER_LINKS: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8],
  [8, 9], [9, 10], [10, 11], [11, 12], [12, 0], [2, 13], [13, 4], [13, 10], [6, 8],
];
const FLAGGED = new Set([6, 11]);
/* 下面两路情报源原先从 x=0 就开始上扬，会横穿自己的标签：OPEN·SANCTIONS
   标签宽 95 单位，路径在 x=109 处已升到 y=260，而标签字框底在 265。
   改成先平走一段、再收束到核心，标签与路径之间留 7 单位。 */
const FEEDS: Array<{ d: string; label: string; y: number }> = [
  { d: "M0 92C120 92 200 198 266 232", label: "OFAC", y: 84 },
  { d: "M0 182C100 182 190 218 266 238", label: "UKSL", y: 174 },
  { d: "M0 272H156C206 272 236 250 266 242", label: "OPEN·SANCTIONS", y: 262 },
  { d: "M0 362H140C200 362 236 290 266 248", label: "SCAM·SNIFFER", y: 352 },
];

export function RiskIntelligenceArt({ label }: { label?: string }) {
  const [sx, sy] = polar(320, 240, 200, 40);
  const sweep = "M320 240L320 40A200 200 0 0 1 " + sx.toFixed(1) + " " + sy.toFixed(1) + "Z";
  return (
    <Scene viewBox={VIEWBOX} tone="ink" label={label}>
      <Grid width={W} height={H} step={40} />
      <Rings cx={320} cy={240} radii={[200, 150, 100]} className="fio-art-line-soft" />
      <Rings cx={320} cy={240} radii={[52]} className="fio-art-line" />
      <Ticks cx={320} cy={240} r={200} count={120} len={4} majorEvery={10} majorLen={11} />
      <Cross cx={320} cy={240} r={216} gap={18} className="fio-art-line-soft" />

      {/* 扫描扇面：绕视口中心旋转，因此与刻度环严格同心 */}
      <g className="fio-art-orbit-sweep">
        <path className="fio-art-wash-2" d={sweep} />
        <Arc cx={320} cy={240} r={200} from={0} to={40} className="fio-art-accent" />
      </g>

      {/* 四路情报源汇聚到归一化核心 */}
      {FEEDS.map((feed, index) => (
        <g key={feed.label}>
          <Path d={feed.d} className="fio-art-line-soft" />
          <Packet d={feed.d} speed={index % 2 === 0 ? "normal" : "slow"} delay={(index % 3) as 0 | 1 | 2} />
          <Label x={14} y={feed.y} className="fio-art-text-dim">{feed.label}</Label>
          <Node x={6} y={feed.y - 3} r={2} tone="dim" />
        </g>
      ))}

      {/* 节点星座：命中项用暖色 + 光环标出 */}
      <g className="fio-art-line-soft">
        {CLUSTER_LINKS.map(([a, b]) => (
          <line key={a + "-" + b} x1={CLUSTER[a][0]} y1={CLUSTER[a][1]} x2={CLUSTER[b][0]} y2={CLUSTER[b][1]} />
        ))}
      </g>
      {CLUSTER.map(([x, y], index) => (
        <Node
          key={index}
          x={x}
          y={y}
          r={FLAGGED.has(index) ? 3.4 : 2.2}
          tone={FLAGGED.has(index) ? "warn" : "node"}
          halo={FLAGGED.has(index)}
          pulse={FLAGGED.has(index)}
        />
      ))}

      {/* 归一化核心 */}
      <circle className="fio-art-wash" cx={320} cy={240} r={52} />
      <Rings cx={320} cy={240} radii={[30]} className="fio-art-accent-soft" />
      <Node x={320} y={240} r={5} tone="accent" halo pulse />

      <Brackets x={14} y={14} width={612} height={452} len={18} />
      <Label x={34} y={40} className="fio-art-text-accent">RISK RADAR</Label>
      <Label x={606} y={40} anchor="end">4 SOURCES · 1 LEDGER</Label>
      <Label x={34} y={452} className="fio-art-text-dim">NORMALIZED · MERKLE</Label>
      <Label x={606} y={452} anchor="end" className="fio-art-text-warn">2 FLAGGED</Label>
    </Scene>
  );
}

/* ── 02 策略引擎 ─────────────────────────────────────────────────── */

const GATES = [
  { x: 110, label: "KYC" },
  { x: 230, label: "LIMIT" },
  { x: 350, label: "GEO" },
  { x: 470, label: "TIMELOCK" },
];
const LANE_Y = 250;
const FORK_X = 560;

export function PolicyEngineArt({ label }: { label?: string }) {
  const mainLane = "M0 " + LANE_Y + "H" + FORK_X;
  const execute = "M" + FORK_X + " " + LANE_Y + "H640";
  const quarantine = "M" + FORK_X + " " + LANE_Y + "C604 " + LANE_Y + " 592 384 640 384";
  return (
    <Scene viewBox={VIEWBOX} tone="ink" label={label}>
      <Grid width={W} height={H} step={40} />

      {/* 规则链：闸门之上的串联结构 */}
      <Path d={"M110 124H470"} className="fio-art-line-soft" />
      {GATES.map((gate) => (
        <g key={gate.label}>
          <Path d={"M" + gate.x + " 124V" + (LANE_Y - 22)} className="fio-art-line-soft" />
          <Ring x={gate.x} y={124} r={3} tone="node" />
          <Label x={gate.x} y={108} anchor="middle" className="fio-art-text-dim">{gate.label}</Label>
        </g>
      ))}

      {/* 主交易通道 */}
      <Path d={mainLane} className="fio-art-line" />
      <Packet d={mainLane} speed="fast" />
      <Bar x={20} y={LANE_Y - 9} width={18} height={18} className="fio-art-surface-line" />
      <Label x={29} y={LANE_Y - 18} anchor="middle" className="fio-art-text-dim">TX</Label>

      {/* 四道闸门 */}
      {GATES.map((gate, index) => (
        <g key={gate.label}>
          {/* 闸门线原先下探到 LANE_Y+58，正好从序号「01」–「04」中间穿过。
              收在菱形下顶点（LANE_Y+20），序号下移到 LANE_Y+46。 */}
          <Path d={"M" + gate.x + " " + (LANE_Y - 58) + "V" + (LANE_Y + 20)} className="fio-art-line-soft" />
          <Diamond cx={gate.x} cy={LANE_Y} r={20} className="fio-art-surface-line" />
          <Diamond cx={gate.x} cy={LANE_Y} r={11} className="fio-art-accent-soft" />
          <Node x={gate.x} y={LANE_Y} r={2.6} tone="accent" />
          <Label x={gate.x} y={LANE_Y + 46} anchor="middle" className="fio-art-text-dim">
            {"0" + (index + 1)}
          </Label>
        </g>
      ))}

      {/* 末端分叉：放行 / 隔离 */}
      <Diamond cx={FORK_X} cy={LANE_Y} r={9} className="fio-art-accent" />
      <Path d={execute} className="fio-art-ok" />
      <Packet d={execute} speed="normal" delay={1} />
      <Node x={626} y={LANE_Y} r={4} tone="ok" halo pulse />
      <Label x={626} y={LANE_Y - 18} anchor="end" className="fio-art-text-ok">EXECUTE</Label>

      <Path d={quarantine} className="fio-art-warn" />
      <Packet d={quarantine} speed="slow" delay={2} />
      <Node x={626} y={384} r={4} tone="warn" halo />
      {/* 标签原先右缘在 626，隔离曲线在 y=355–369 处正好走到 x=610–617，
          两者相距不到 2 单位。整体左移并略上提。 */}
      <Label x={592} y={358} anchor="end" className="fio-art-text-warn">QUARANTINE</Label>

      <Brackets x={14} y={14} width={612} height={452} len={18} />
      <Label x={34} y={40} className="fio-art-text-accent">POLICY CHAIN</Label>
      <Label x={606} y={40} anchor="end">4 RULES · DETERMINISTIC</Label>
      <Label x={34} y={452} className="fio-art-text-dim">COMPILED TO ON-CHAIN EXECUTION</Label>
    </Scene>
  );
}

/* ── 03 审计合规 ─────────────────────────────────────────────────── */

const TREE = {
  root: [320, 78] as [number, number],
  parents: [[200, 162], [440, 162]] as Array<[number, number]>,
  leaves: [[110, 246], [290, 246], [350, 246], [530, 246]] as Array<[number, number]>,
};
const RECEIPTS = [
  { hash: "0x9f3a…c41e", block: "#18,402,911" },
  { hash: "0x4b7d…02af", block: "#18,402,912" },
  { hash: "0xe1c6…77b3", block: "#18,402,913" },
  { hash: "0x7a29…d905", block: "#18,402,914" },
];

function edge(a: [number, number], b: [number, number]) {
  return "M" + a[0] + " " + a[1] + "L" + b[0] + " " + b[1];
}

export function AuditLedgerArt({ label }: { label?: string }) {
  /* 一条 Merkle 证明真正需要的是三样东西：待证叶子、它同层的兄弟、
     以及路径上每一层的兄弟。
     原来的画法把「证明路径」和「兄弟」混在同一组 softEdges 里，只标了一个
     SIBLING（还是最右边那个与证明无关的叶子），另两个真正的兄弟没有标注 ——
     整张图读起来像没画完。现在按证明语义分三档亮度：证明路径 / 兄弟 / 无关。 */
  const proofEdges = [
    edge(TREE.leaves[0], TREE.parents[0]),
    edge(TREE.parents[0], TREE.root),
  ];
  const siblingEdges = [
    edge(TREE.leaves[1], TREE.parents[0]),
    edge(TREE.parents[1], TREE.root),
  ];
  const softEdges = [
    edge(TREE.leaves[2], TREE.parents[1]),
    edge(TREE.leaves[3], TREE.parents[1]),
  ];
  return (
    <Scene viewBox={VIEWBOX} tone="ink" label={label}>
      <Grid width={W} height={H} step={40} />

      {/* Merkle 树：证明路径 → 兄弟 → 无关，三档亮度 */}
      {softEdges.map((d) => (
        <Path key={d} d={d} className="fio-art-line-soft" />
      ))}
      {siblingEdges.map((d) => (
        <Path key={d} d={d} className="fio-art-accent-soft" />
      ))}
      {proofEdges.map((d) => (
        <Path key={d} d={d} className="fio-art-accent" />
      ))}

      <Node x={TREE.root[0]} y={TREE.root[1]} r={6} tone="accent" halo pulse />
      <Ring x={TREE.parents[0][0]} y={TREE.parents[0][1]} r={5} tone="accent" />
      <Ring x={TREE.parents[1][0]} y={TREE.parents[1][1]} r={5} tone="accent" />
      <Node x={TREE.leaves[0][0]} y={TREE.leaves[0][1]} r={4.2} tone="accent" halo />
      <Node x={TREE.leaves[1][0]} y={TREE.leaves[1][1]} r={3.8} tone="accent" />
      {TREE.leaves.slice(2).map(([x, y]) => (
        <Node key={x} x={x} y={y} r={3.4} tone="dim" />
      ))}

      <Label x={320} y={54} anchor="middle" className="fio-art-text-accent">MERKLE ROOT</Label>
      <Label x={110} y={274} anchor="middle" className="fio-art-text-accent">PROOF</Label>
      {/* 两个兄弟：叶子层一个、分支层一个。分支层那个标在节点右侧，
          因为上方是它通向根的连线，标在上面会压线。 */}
      <Label x={290} y={274} anchor="middle" className="fio-art-text-dim">SIBLING</Label>
      <Label x={456} y={166} anchor="start" className="fio-art-text-dim">SIBLING</Label>

      {/* 证明 → 收据的落地线 */}
      <Path d="M110 282V312H90" className="fio-art-accent-soft" />

      {/* 收据台账 */}
      {RECEIPTS.map((receipt, index) => {
        const y = 312 + index * 34;
        return (
          <g key={receipt.hash}>
            <Bar x={90} y={y} width={460} height={26} className={index === 0 ? "fio-art-surface-line" : "fio-art-surface-line"} />
            <circle className={index === 0 ? "fio-art-node-accent" : "fio-art-node-dim"} cx={106} cy={y + 13} r={2.4} />
            <Label x={120} y={y + 17} className={index === 0 ? "fio-art-text-accent fio-art-hash" : "fio-art-text-dim fio-art-hash"}>{receipt.hash}</Label>
            <Label x={536} y={y + 17} anchor="end" className="fio-art-text-dim">{receipt.block}</Label>
          </g>
        );
      })}

      <Brackets x={14} y={14} width={612} height={452} len={18} />
      <Label x={34} y={40} className="fio-art-text-accent">AUDIT SHIELD</Label>
      <Label x={606} y={40} anchor="end">RECEIPTS · FINAL STATE</Label>
      <Label x={34} y={452} className="fio-art-text-dim">INDEPENDENTLY VERIFIABLE</Label>
    </Scene>
  );
}

/* ── 分发 ───────────────────────────────────────────────────────── */

export function CapabilityArt({ variant, label }: { variant: 1 | 2 | 3; label?: string }) {
  if (variant === 1) return <RiskIntelligenceArt label={label} />;
  if (variant === 2) return <PolicyEngineArt label={label} />;
  return <AuditLedgerArt label={label} />;
}
