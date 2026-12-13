import type { ReactNode } from "react";
import {
  COMPLIANCE_ENGINE_ADDRESS,
  MERKLE_RISK_REGISTRY_ADDRESS,
  POLICY_ENGINE_ADDRESS,
  RISK_REGISTRY_ADDRESS,
  abbreviateAddress,
} from "@/lib/deployment";
import { Arc, Bar, Diamond, Label, Node, Path, Rings, Scene, Ticks, polar } from "./primitives";

/* Each plate has a distinct silhouette at thumbnail size. Evidence labels
   stay visible on narrow screens, secondary details can be hidden. */
export const EDITORIAL_SLUGS = [
  "about-trust",
  "security-review",
  "use-case-stablecoin",
  "use-case-rwa",
  "use-case-smart-wallet",
  "travel-rule-on-chain",
  "ofac-sanctions-screening-blockchain",
  "hong-kong-stablecoin-license",
  "mica-stablecoin-compliance",
  "why-on-chain-compliance",
  "scenario-stablecoin-controls",
  "scenario-rwa-controls",
  "scenario-wallet-controls",
];

/** 坐标精度：一位小数。最大 viewBox 800 单位，一位小数相当于 0.07px。 */
const n1 = (v: number) => (Math.round(v * 10) / 10).toString();

function Fig({
  w,
  h,
  title,
  caption,
  children,
}: {
  w: number;
  h: number;
  title: string;
  caption: string;
  children: ReactNode;
}) {
  return (
    <Scene viewBox={`0 0 ${w} ${h}`} tone="ink" className="editorial-plate fio-plate">
      <Label x={48} y={78} className="fio-art-text">{title}</Label>
      <Label x={48} y={h === 740 ? 118 : 110} className="fio-art-text-dim">{caption}</Label>
      {children}
    </Scene>
  );
}

/* All four addresses come from the same Sepolia deployment record. */
function AboutTrust() {
  const rows: Array<[string, string]> = [
    ["RISK REGISTRY", RISK_REGISTRY_ADDRESS],
    ["MERKLE REGISTRY", MERKLE_RISK_REGISTRY_ADDRESS],
    ["POLICY ENGINE", POLICY_ENGINE_ADDRESS],
    ["COMPLIANCE ENGINE", COMPLIANCE_ENGINE_ADDRESS],
  ];
  const top = 215;
  const gap = 112;
  const foot = top + gap * 4;
  return (
    <Fig w={800} h={740} title="TRUST LEDGER" caption="SEPOLIA · CHAIN 11155111">
      {rows.map(([name, address], index) => {
        const y = top + gap * index;
        return (
          <g key={name}>
            <Path d={`M124 ${y + 7}V${y + gap - (index === rows.length - 1 ? 9 : 7)}`} className="fio-art-figure" />
            <Path d={`M131 ${y}H684`} className="fio-art-link" />
            <Node x={124} y={y} r={6} tone="node" />
            <Label x={160} y={y - 16} className="fio-art-text-dim">{name}</Label>
            <Label x={684} y={y - 16} anchor="end" className="fio-art-text fio-art-hash">{abbreviateAddress(address)}</Label>
          </g>
        );
      })}
      <Path d={`M133 ${foot}H348`} className="fio-art-accent" />
      <Node x={124} y={foot} r={8} tone="accent" />
      <Label x={160} y={foot - 16} className="fio-art-text-accent">ALL FOUR DEPLOYED</Label>
    </Fig>
  );
}

/* Example only. The grid is not a count of audit findings. */
function SecurityReview() {
  const cols = 5;
  const rows = 4;
  const cell = 92;
  const gap = 32;
  const x0 = (800 - (cols * cell + (cols - 1) * gap)) / 2;
  const y0 = 198;
  const flagged = new Set(["3-1"]);
  const cells = [];
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const x = x0 + c * (cell + gap);
      const y = y0 + r * (cell + gap);
      const hot = flagged.has(c + "-" + r);
      cells.push(
        <g key={c + "-" + r}>
          <Bar x={x} y={y} width={cell} height={cell} className="fio-art-link" />
          {hot ? (
            <Path d={`M${x + 26} ${y + 46}H${x + 66}`} className="fio-art-accent" />
          ) : (
            <Path d={`M${x + 28} ${y + 48}L${x + 40} ${y + 60}L${x + 64} ${y + 32}`} className="fio-art-figure" />
          )}
        </g>,
      );
    }
  }
  return (
    <Fig w={800} h={740} title="SECURITY REVIEW" caption="EXAMPLE MATRIX · DASH = PENDING">
      {cells}
    </Fig>
  );
}

/* ── 03 稳定币控制：一只大表盘 + 一枚冻结开关 ─────────────────────
   主导形体：单个大圆。刻度起点内缩到 r+7 —— 起点压在环半径上时，120 处
   刻度与环叠加出 7.88:1 / 5.09:1 交替的亮点；r+4 时两者净空只有 2 单位
   （实测 1.48 CSS px），1× 屏上读作一条粗带。 */
function StablecoinControls() {
  /* 表盘半径从 170 放大到 230：整圆在 800×740 的画幅里被画高卡死，r=170 时占宽只有
     47.3%，是 13 幅里最窄的三幅之一。r=230 时占宽 62.3%，回到 13 幅的共同宽度带
     （63–78%）。冻结开关因此移进表盘内部，不再占掉表盘下方的高度。 */
  const cx = 400;
  const cy = 420;
  const r = 230;
  return (
    <Fig w={800} h={740} title="STABLECOIN CONTROLS" caption="RESERVE · FREEZE EXAMPLE">
      <Rings cx={cx} cy={cy} radii={[r]} className="fio-art-figure" />
      <Ticks cx={cx} cy={cy} r={r + 7} count={120} len={5} majorEvery={10} majorLen={12} className="fio-art-figure" />
      <Arc cx={cx} cy={cy} r={r - 26} from={44} to={130} className="fio-art-link" />
      <Arc cx={cx} cy={cy} r={r - 26} from={-130} to={42} className="fio-art-accent" />
      <Label x={cx} y={cy - 30} anchor="middle" className="fio-art-text-lg">RESERVE</Label>
      {/* 开关画成「一条线 + 一枚 r=8 点」，用 figure 而不是强调色：这一幅的强调色
          只留给 reserve 读数弧。此前开关也是强调色，是 17 幅里唯一有两处独立强调
          焦点的一幅。 */}
      <Path d={`M${cx - 70} ${cy + 40}H${cx + 27}`} className="fio-art-figure" />
      <Node x={cx + 36} y={cy + 40} r={8} tone="node" />
      <g className="capability-secondary">
        <Label x={cx} y={cy + 80} anchor="middle" className="fio-art-text-dim">FREEZE SWITCH</Label>
      </g>
    </Fig>
  );
}

/* ── 04 RWA 控制：一道闸门 —— 两根立柱 + 一条穿过的线 ─────────────
   主导形体：两根竖线夹一道缺口。报文不再用强调色（强调色只留给 GATE 节点），
   避免「连接件比主导形体亮 2.31 倍」与强调色散落四处。
   报文线在立柱前 10 单位收住：此前只留 2 单位，实测不到 1.5px，读作「贴上了」。 */
function RwaControls() {
  const y = 430;
  return (
    <Fig w={800} h={740} title="RWA CONTROLS" caption="TRANSFER ELIGIBILITY">
      <Path d={`M140 ${y}H330M470 ${y}H660`} className="fio-art-link" />
      <Path d="M310 235H340V602H310" className="fio-art-figure" />
      <Path d="M490 235H460V602H490" className="fio-art-figure" />
      <Label x={290} y={240} anchor="end" className="fio-art-text-dim">WHITELIST</Label>
      <Label x={510} y={240} className="fio-art-text-dim">JURISDICTION</Label>
      <Node x={132} y={y} r={6} tone="node" />
      <Node x={400} y={y} r={8} tone="accent" />
      <Node x={668} y={y} r={6} tone="node" />
      <Label x={132} y={y - 30} anchor="middle" className="fio-art-text">SENDER</Label>
      <Label x={400} y={y - 30} anchor="middle" className="fio-art-text">GATE</Label>
      <Label x={668} y={y - 30} anchor="middle" className="fio-art-text">RECEIVER</Label>
      <g className="capability-secondary">
        <Label x={132} y={y + 50} anchor="middle" className="fio-art-text-dim">ELIGIBLE</Label>
        <Label x={400} y={y + 50} anchor="middle" className="fio-art-text-dim">CHECK</Label>
        <Label x={668} y={y + 50} anchor="middle" className="fio-art-text-dim">ELIGIBLE</Label>
      </g>
    </Fig>
  );
}

/* Put the guard between the request and execution stages. The staggered
   path meets the straight edges of each diamond and the guard's outer rim. */
function WalletControls() {
  const nodes = [
    { x: 154, y: 344, label: "BUNDLER", sub: "ACCEPT" },
    { x: 318, y: 508, label: "ENTRYPOINT", sub: "VERIFY" },
    { x: 482, y: 344, label: "GUARD", sub: "CHECK" },
    { x: 646, y: 508, label: "EXECUTE", sub: "FINAL" },
  ];
  return (
    <Fig w={800} h={740} title="WALLET CONTROLS" caption="USEROP · GUARD">
      <Path d="M186 376L286 476M350 476L425.4 400.6M538.6 400.6L614 476" className="fio-art-link" />
      <Rings cx={482} cy={344} radii={[80]} className="fio-art-figure" />
      {nodes.map(({ x, y, label, sub }, index) => {
        const dy = index % 2 ? 112 : -144;
        return (
          <g key={label}>
            <Diamond cx={x} cy={y} r={64} className="fio-art-figure-surface" />
            <Node x={x} y={y} r={index === 2 ? 8 : 6} tone={index === 2 ? "accent" : "node"} />
            <Label x={x} y={y + dy} anchor="middle" className="fio-art-text">{label}</Label>
            <g className="capability-secondary">
              <Label x={x} y={y + dy + 32} anchor="middle" className="fio-art-text-dim">{sub}</Label>
            </g>
          </g>
        );
      })}
    </Fig>
  );
}

/* Each direction carries a different message. */
function TravelRule() {
  const y = 304;
  return (
    <Fig w={800} h={470} title="TRAVEL RULE" caption="ON-CHAIN MESSAGING">
      <Rings cx={180} cy={y} radii={[100]} className="fio-art-figure" />
      <Rings cx={620} cy={y} radii={[100]} className="fio-art-figure" />
      {[180, 620].map(x => (
        <g key={x}>
          <Node x={x} y={y - 20} r={6} tone="node" />
          <Label x={x} y={y + 28} anchor="middle" className="fio-art-text-dim">VASP</Label>
        </g>
      ))}
      <Path d="M294 280H506L491 267M506 280L491 293" className="fio-art-figure" />
      <Path d="M506 328H294L309 315M294 328L309 341" className="fio-art-accent" />
      <Label x={180} y={y - 124} anchor="middle" className="fio-art-text">ORIGINATOR</Label>
      <Label x={620} y={y - 124} anchor="middle" className="fio-art-text">BENEFICIARY</Label>
      <Label x={400} y={y - 56} anchor="middle" className="fio-art-text-dim">PAYMENT REQUEST</Label>
      <Label x={400} y={y + 60} anchor="middle" className="fio-art-text-accent">COMPLIANCE ACK</Label>
    </Fig>
  );
}

/* ── 07 OFAC 筛查：一个地址扇出到四项示例条件 ─────────────────
   主导形体：扇形。强调色落在**命中的那份名单的框**上，不只是文字 —— 缩略图里
   文字全隐藏，只落在文字上的强调色实测为 0 像素。
   四条扇线从源节点**边缘上互不相同的点**出发：四条线若汇聚到同一点，
   节点盖不住的那一段会叠成 10.9:1 的亮点，比强调色还亮。 */
function OfacScreening() {
  /* 源节点与名单框整体右移 11：内容盒中心原为 389.1（左右边距 10.00% / 12.52%），
     居中后是 400.1。 */
  const sx = 111;
  const sy = 295;
  const sr = 17;
  const bx = 459;
  /* 标签用文章正文实际列出的四项（SDN List / other OFAC sanctions lists /
     50 Percent Rule ownership / risk-based re-screening），不再写产品自己的
     数据源名 —— 那四个名字在这篇文章里没有出处。 */
  const lists: Array<[string, number]> = [
    ["SDN LIST", 180],
    ["OTHER OFAC LISTS", 257],
    ["OWNERSHIP RULE", 334],
    ["RE-SCREENING", 411],
  ];
  return (
    <Fig w={800} h={470} title="OFAC SCREENING" caption="SDN MATCH EXAMPLE">
      {/* 强调线最后画（顺序 1、2、3、0）：0.30 倍缩略图下四条扇线在源节点附近相距
          不到 1px，link（40% 白）画在强调线之上会把它洗亮到 11.528:1。 */}
      {[1, 2, 3, 0].map((index) => {
        const [name, ty] = lists[index];
        const [x1, y1] = polar(sx, sy, sr + 1, [28, 69, 111, 152][index]);
        return (
          <g key={name}>
            <Path d={`M${n1(x1)} ${n1(y1)}Q235 ${ty} ${bx} ${ty}`} className={index === 0 ? "fio-art-accent" : "fio-art-link"} />
            {/* 命中项用 accent-surface（实心 + 强调色描边）：只描边会得到空心框，
                命中项反而比三个未命中项轻。 */}
            <Bar x={bx} y={ty - 20} width={246} height={40} className={index === 0 ? "fio-art-accent-surface" : "fio-art-figure-surface"} />
            <Label x={bx + 20} y={ty + 3} className={index === 0 ? "fio-art-text-accent" : "fio-art-text-dim"}>{name}</Label>
          </g>
        );
      })}
      <Node x={sx} y={sy} r={sr} tone="node" />
      <Label x={sx} y={sy - 78} anchor="middle" className="fio-art-text screening-input">ADDRESS</Label>
    </Fig>
  );
}

/* ── 08 香港稳定币牌照：六道同心弧的监管雷达 ───────────────────────
   主导形体：半圆雷达。整圆方案在这块 800×470 的画幅里最多只能占 39% 的宽度
   （半径被 470 的画高卡死），是 13 幅里唯一「图形比留白小」的一幅；改成上半圆后
   半径放到 290，占宽 72.5%，轮廓也与稳定币表盘的整圆明确不同。
   图注用正文引用的《稳定币条例》条号（Cap. 656，2025-08-01 生效）而不是计数 ——
   「4 项」「6 项」在正文里都没有出处。 */
function HongKongLicense() {
  const cx = 400;
  const cy = 424;
  const radii = [44, 88, 132, 176, 220, 264];
  const [nx, ny] = polar(cx, cy, 264, 45);
  return (
    <Fig w={800} h={470} title="HK STABLECOIN LICENSE" caption="HKMA · CAP. 656">
      {radii.map((r, i) => {
        const outer = i === radii.length - 1;
        const [sx, sy] = polar(cx, cy, i ? radii[i - 1] + 6 : 8, 45);
        const [ex, ey] = polar(cx, cy, r - (outer ? 9 : 6), 45);
        return (
          <g key={r}>
            <Arc cx={cx} cy={cy} r={r} from={-90} to={outer ? 43 : 90} className="fio-art-figure" />
            {outer && <Arc cx={cx} cy={cy} r={r} from={47} to={90} className="fio-art-figure" />}
            <Path d={`M${n1(sx)} ${n1(sy)}L${n1(ex)} ${n1(ey)}`} className="fio-art-accent" />
          </g>
        );
      })}
      <Node x={cx} y={cy} r={6} tone="node" />
      <Node x={nx} y={ny} r={8} tone="accent" />
    </Fig>
  );
}

/* ── 09 MiCA：一根主干分出两类资产 ─────────────────────────────────
   主导形体：分叉。 */
function MicaCompliance() {
  return (
    <Fig w={800} h={470} title="MiCA CONTROLS" caption="TOKEN CLASSIFICATION">
      <Bar x={101} y={326} width={258} height={94} className="fio-art-figure-surface" />
      <Label x={230} y={362} anchor="middle" className="fio-art-text">ART</Label>
      <Label x={230} y={394} anchor="middle" className="fio-art-text-dim">ASSET-REFERENCED</Label>
      <Bar x={441} y={326} width={258} height={94} className="fio-art-figure-surface" />
      <Label x={570} y={362} anchor="middle" className="fio-art-text">EMT</Label>
      <Label x={570} y={394} anchor="middle" className="fio-art-text-dim">E-MONEY</Label>
      <Path d="M400 210V268" className="fio-art-accent" />
      <Path d="M230 326V268H570V326" className="fio-art-link" />
      <Node x={400} y={202} r={6} tone="node" />
      <Label x={400} y={182} anchor="middle" className="fio-art-text">ASSET</Label>
    </Fig>
  );
}

/* ── 10 为什么上链：一道边界，边界内四枚控制 ────────────────────────
   主导形体：容器 + 内部节点。强调色落在第一枚控制点上（POLICY）—— 之前画在
   容器顶边一段，与四个控制点没有任何对应关系，且与边框整条重合会留下残边。 */
function WhyOnChain() {
  const nodes = [
    { x: 220, label: "POLICY" },
    { x: 340, label: "EVIDENCE" },
    { x: 460, label: "READBACK" },
    { x: 580, label: "MERKLE" },
  ];
  return (
    <Fig w={800} h={470} title="ON-CHAIN CONTROL" caption="POLICY AND EVIDENCE CONTROLS">
      <Bar x={120} y={167} width={560} height={254} className="fio-art-figure-surface" />
      <g className="capability-secondary">
        <Label x={148} y={211} className="fio-art-text-dim">ON-CHAIN BOUNDARY</Label>
      </g>
      <Path d="M220 242V231H580V242M340 231V242M460 231V242" className="fio-art-link" />
      {nodes.map((node, index) => (
        <g key={node.label}>
          {/* POLICY 的环用强调色，且四环半径从 26 放大到 44：r=26 的环周长只有 163 单位，
              缩略图里强调像素实测 76px；r=44 的周长是 276 单位，约 104px。
              相邻环心距 120，r=44 时环间净空仍有 32 单位，容器两侧各留 56 单位。 */}
          <Rings cx={node.x} cy={295} radii={[44]} className={index === 0 ? "fio-art-accent" : "fio-art-figure"} />
          <Node x={node.x} y={295} r={index === 0 ? 8 : 6} tone={index === 0 ? "accent" : "node"} />
          <Label x={node.x} y={377} anchor="middle" className="fio-art-text">{node.label}</Label>
        </g>
      ))}
    </Fig>
  );
}

/* ── 11 场景·稳定币：三层嵌套金库 ──────────────────────────────────
   案例页的三幅与用例页的三幅此前是同一组件（13 个槽位只产出 10 幅画面）。
   三层标签取自本页正文实际出现的三个词：reserve controls、Policy and source
   inputs、final-state evidence —— 此前三层方框没有任何图内标注，读者无从知道
   这三个框各自代表什么。 */
function ScenarioStablecoin() {
  /* 三层半边长从 180/120/60 放大到 252/168/84：占宽从 45.36%（13 幅最窄）
     回到 63%，同时把底边距保持在 9.2%。 */
  const cx = 400;
  const cy = 425;
  const layers: Array<[number, string]> = [
    [252, "RESERVE"],
    [168, "POLICY"],
    [84, "EVIDENCE"],
  ];
  return (
    <Fig w={800} h={740} title="RESERVE VAULT" caption="CUSTODY · ATTESTATION">
      {layers.map(([half, name]) => (
        <g key={half}>
          <Bar x={cx - half} y={cy - half} width={half * 2} height={half * 2} className={half === 168 ? "fio-art-link" : "fio-art-figure"} />
          <Label x={cx} y={half === 168 ? cy + half - 36 : cy - half + 42} anchor="middle" className="fio-art-text-dim">{name}</Label>
        </g>
      ))}
      <Node x={cx} y={cy} r={8} tone="accent" />
    </Fig>
  );
}

/* A decision must be routed through the gate. No direct transfer edge. */
function ScenarioRwa() {
  const pts: Array<[number, number, string, number]> = [
    [162, 586, "SENDER", 54],
    [400, 260, "GATE", -72],
    [638, 586, "RECEIVER", 54],
  ];
  return (
    <Fig w={800} h={740} title="THREE-PARTY TRANSFER" caption="ELIGIBILITY CHECK">
      <Path d="M167 579L365 308L346 315M365 308L364 328" className="fio-art-figure" />
      <Path d="M435 308L624 567L605 560M624 567L623 547" className="fio-art-figure" />
      <Rings cx={400} cy={260} radii={[45]} className="fio-art-accent" />
      {pts.map(([x, y, label, dy], index) => (
        <g key={label}>
          <Node x={x} y={y} r={index === 1 ? 8 : 6} tone={index === 1 ? "accent" : "node"} />
          <Label x={x} y={y + dy} anchor="middle" className="fio-art-text">{label}</Label>
        </g>
      ))}
    </Fig>
  );
}

/* Break the ring at its signers. The highlighted arc sits between spokes. */
function ScenarioWallet() {
  /* 环半径从 180 放大到 244：占宽从 46.52% 回到 62.5%，底边距保持 9.2%，
     内容中心与另外两幅场景图版对齐到 425。 */
  const cx = 400;
  const cy = 425;
  const r = 244;
  const degrees = [0, 90, 180, 270];
  return (
    <Fig w={800} h={740} title="SIGNER RING" caption="THRESHOLD EXAMPLE · ONE OF FOUR">
      {degrees.map((deg) => {
        const [x, y] = polar(cx, cy, r, deg);
        const [sx, sy] = polar(cx, cy, 8, deg);
        const [ex, ey] = polar(cx, cy, r - (deg === 0 ? 9 : 7), deg);
        return (
          <g key={deg}>
            {deg !== 0 && <Arc cx={cx} cy={cy} r={r} from={deg + 8} to={deg + 82} className="fio-art-figure" />}
            <Path d={`M${n1(sx)} ${n1(sy)}L${n1(ex)} ${n1(ey)}`} className="fio-art-link" />
            <Node x={x} y={y} r={deg === 0 ? 8 : 6} tone={deg === 0 ? "accent" : "node"} />
          </g>
        );
      })}
      <Arc cx={cx} cy={cy} r={r} from={8} to={82} className="fio-art-accent" />
      <Node x={cx} y={cy} r={6} tone="node" />
    </Fig>
  );
}

/* ── slug → 场景 ────────────────────────────────────────────────── */
const SCENES: Record<string, () => ReactNode> = {
  "about-trust": AboutTrust,
  "security-review": SecurityReview,
  "use-case-stablecoin": StablecoinControls,
  "use-case-rwa": RwaControls,
  "use-case-smart-wallet": WalletControls,
  "travel-rule-on-chain": TravelRule,
  "ofac-sanctions-screening-blockchain": OfacScreening,
  "hong-kong-stablecoin-license": HongKongLicense,
  "mica-stablecoin-compliance": MicaCompliance,
  "why-on-chain-compliance": WhyOnChain,
  "scenario-stablecoin-controls": ScenarioStablecoin,
  "scenario-rwa-controls": ScenarioRwa,
  "scenario-wallet-controls": ScenarioWallet,
};

export function EditorialArt({ slug }: { slug: string }) {
  const Scene = SCENES[slug];
  return Scene ? <Scene /> : null;
}
