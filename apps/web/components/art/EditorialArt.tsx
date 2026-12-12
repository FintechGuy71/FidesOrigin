import type { ReactNode } from "react";
import {
  COMPLIANCE_ENGINE_ADDRESS,
  MERKLE_RISK_REGISTRY_ADDRESS,
  POLICY_ENGINE_ADDRESS,
  RISK_REGISTRY_ADDRESS,
  abbreviateAddress,
} from "@/lib/deployment";
import { Arc, Bar, Diamond, Label, Node, Path, Rings, Scene, Ticks, polar } from "./primitives";

/* ═══════════════════════════════════════════════════════════════════
   EDITORIAL ART — 内页 Hero、案例插画与文章封面的图版
   ═══════════════════════════════════════════════════════════════════
   v6：整体重做。v5 的问题不是读数错，而是**每幅都长一样** —— 13 幅共用
       「网格 + 四角角标 + 标题条 + 数据表 + 页脚条」一个模板，装饰家具比内容还重，
       13 幅缩略图并排时完全无法区分。

       新语言（参考 Adyen 的「单一强调色压在近黑画布」、Linear 的「发丝线边框、
       几乎无装饰、视觉趣味来自一丝不苟的网格与字体」、Stripe 的「产品即主角」）：

       1. 去掉一切装饰家具 —— 没有网格、没有角标、没有标题分隔线、没有页脚条。
       2. 每幅只有一个主导形体，13 幅互不相同；缩略图（0.30 倍、文字全隐藏）
          下必须靠轮廓就能认出是哪一幅。
       3. 强调色只落在最有意义的那一处，且必须落在**图形**上 —— 只落在文字上，
          缩略图里强调像素实测为 0。
       4. 线只有两级：图形本体 .fio-art-figure（约 5:1）与连接件 .fio-art-link
          （约 3.6:1）。分隔线不再使用 .fio-art-line-soft（实测 1.09–1.18:1，
          等于把语义画在看不见的线上）。线宽只有 1px 与强调色 1.5px 两档，
          全部 non-scaling-stroke —— 注意 vector-effect 不可继承，挂在 <g> 上的
          class 必须给子元素补一条规则。

   两种画幅：800×740（内页 Hero 与案例插画）、800×470（博客缩略图与文章封面）。
   ═══════════════════════════════════════════════════════════════════ */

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
      <g className="capability-secondary">
        <Label x={48} y={106} className="fio-art-text-dim">{caption}</Label>
      </g>
      {children}
    </Scene>
  );
}

/* ── 01 信任台账：一条竖脊 + 四道行线，每行左名右地址 ──────────────
   主导形体：竖向节点列。地址取自 deployments.json，可在 Sepolia Etherscan 核对。 */
function AboutTrust() {
  const rows: Array<[string, string]> = [
    ["RISK REGISTRY", RISK_REGISTRY_ADDRESS],
    ["MERKLE REGISTRY", MERKLE_RISK_REGISTRY_ADDRESS],
    ["POLICY ENGINE", POLICY_ENGINE_ADDRESS],
    ["COMPLIANCE ENGINE", COMPLIANCE_ENGINE_ADDRESS],
  ];
  const top = 190;
  const gap = 124;
  const foot = top + gap * 3 + 78;
  return (
    <Fig w={800} h={740} title="TRUST LEDGER" caption="SEPOLIA · CHAIN 11155111">
      <Path d={`M120 ${top}V${foot}`} className="fio-art-figure" />
      {rows.map(([name, address], index) => {
        const y = top + gap * index;
        return (
          <g key={name}>
            <Path d={`M120 ${y}H680`} className="fio-art-link" />
            <Node x={120} y={y} r={6} tone="node" />
            <Label x={156} y={y - 16} className="fio-art-text-dim">{name}</Label>
            <Label x={680} y={y - 16} anchor="end" className="fio-art-text fio-art-hash">{abbreviateAddress(address)}</Label>
          </g>
        );
      })}
      <Path d={`M120 ${foot}H680`} className="fio-art-accent" />
      <Node x={120} y={foot} r={8} tone="accent" />
      <Label x={156} y={foot + 26} className="fio-art-text-accent">DEPLOYED</Label>
    </Fig>
  );
}

/* ── 02 安全审查：6×5 审计矩阵，两格待复核 ─────────────────────────
   主导形体：规则的点阵场。两格用短横而不是 ✓ —— 若也用 ✓，读者会读成
   「30 项全通过」。格子与对勾同走 figure，避免「内细节比主导形体亮」的层级倒置。 */
function SecurityReview() {
  const cols = 6;
  const rows = 5;
  const cell = 76;
  const gap = 22;
  const x0 = (800 - (cols * cell + (cols - 1) * gap)) / 2;
  const y0 = 190;
  const flagged = new Set(["1-1", "4-3"]);
  const cells = [];
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const x = x0 + c * (cell + gap);
      const y = y0 + r * (cell + gap);
      const hot = flagged.has(c + "-" + r);
      cells.push(
        <g key={c + "-" + r}>
          <Bar x={x} y={y} width={cell} height={cell} className="fio-art-figure" />
          {hot ? (
            <Path d={`M${x + 24} ${y + 38}H${x + 52}`} className="fio-art-accent" />
          ) : (
            <Path d={`M${x + 26} ${y + 40}L${x + 35} ${y + 49}L${x + 52} ${y + 28}`} className="fio-art-figure" />
          )}
        </g>,
      );
    }
  }
  return (
    <Fig w={800} h={740} title="SECURITY REVIEW" caption="AUDIT MATRIX · 6 × 5">
      {cells}
    </Fig>
  );
}

/* ── 03 稳定币控制：一只大表盘 + 一枚冻结开关 ─────────────────────
   主导形体：单个大圆。刻度起点内缩到 r+4 —— 起点压在环半径上时，120 处
   刻度与环叠加出 7.88:1 / 5.09:1 交替的亮点。 */
function StablecoinControls() {
  const cx = 400;
  const cy = 360;
  const r = 170;
  return (
    <Fig w={800} h={740} title="STABLECOIN CONTROLS" caption="RESERVE · FREEZE">
      <Rings cx={cx} cy={cy} radii={[r]} className="fio-art-figure" />
      <Ticks cx={cx} cy={cy} r={r + 4} count={120} len={5} majorEvery={10} majorLen={12} className="fio-art-figure" />
      <Arc cx={cx} cy={cy} r={r - 26} from={-130} to={130} className="fio-art-link" />
      <Arc cx={cx} cy={cy} r={r - 26} from={-130} to={42} className="fio-art-accent" />
      <Label x={cx} y={cy + 6} anchor="middle" className="fio-art-text-lg">RESERVE</Label>
      {/* 开关画成「一条强调线 + 一枚 r=8 强调点」：全组强调色只有这两种词汇，
          此前这里是一块 34×24 的实心青块，是 13 幅里最重的笔触。 */}
      <Path d={`M${cx - 70} 602H${cx + 36}`} className="fio-art-accent" />
      <Node x={cx + 36} y={602} r={8} tone="accent" />
      <g className="capability-secondary">
        <Label x={cx} y={652} anchor="middle" className="fio-art-text-dim">FREEZE SWITCH</Label>
      </g>
    </Fig>
  );
}

/* ── 04 RWA 控制：一道闸门 —— 两根立柱 + 一条穿过的线 ─────────────
   主导形体：两根竖线夹一道缺口。报文不再用强调色（强调色只留给 GATE 节点），
   避免「连接件比主导形体亮 2.31 倍」与强调色散落四处。 */
function RwaControls() {
  const y = 410;
  return (
    <Fig w={800} h={740} title="RWA CONTROLS" caption="WHITELIST · JURISDICTION">
      <Path d={`M120 ${y}H340M460 ${y}H680`} className="fio-art-link" />
      <Path d="M340 200V620" className="fio-art-figure" />
      <Path d="M460 200V620" className="fio-art-figure" />
      <Node x={120} y={y} r={6} tone="node" />
      <Node x={400} y={y} r={8} tone="accent" />
      <Node x={680} y={y} r={6} tone="node" />
      <Label x={120} y={y - 30} anchor="middle" className="fio-art-text">SENDER</Label>
      <Label x={400} y={y - 30} anchor="middle" className="fio-art-text">GATE</Label>
      <Label x={680} y={y - 30} anchor="middle" className="fio-art-text">RECEIVER</Label>
      <g className="capability-secondary">
        <Label x={120} y={y + 50} anchor="middle" className="fio-art-text-dim">ELIGIBLE</Label>
        <Label x={400} y={y + 50} anchor="middle" className="fio-art-text-dim">CHECK</Label>
        <Label x={680} y={y + 50} anchor="middle" className="fio-art-text-dim">ELIGIBLE</Label>
      </g>
    </Fig>
  );
}

/* ── 05 智能钱包：四段流水线，守卫那一段是强调色 ───────────────────
   主导形体：一排四枚菱形。焦点环上下到标签的净空拉平（6 单位），此前上 5.5px /
   下 15px 差 2.7 倍。 */
function WalletControls() {
  const y = 420;
  const nodes = [
    { x: 130, label: "BUNDLER", sub: "ACCEPT" },
    { x: 310, label: "ENTRYPOINT", sub: "VERIFY" },
    { x: 490, label: "GUARD", sub: "CHECK" },
    { x: 670, label: "EXECUTE", sub: "FINAL" },
  ];
  return (
    <Fig w={800} h={740} title="WALLET CONTROLS" caption="USEROP · GUARD">
      <Path d={`M130 ${y}H670`} className="fio-art-link" />
      <Rings cx={490} cy={y} radii={[128]} className="fio-art-figure" />
      {nodes.map((node, index) => (
        <g key={node.label}>
          <Diamond cx={node.x} cy={y} r={80} className="fio-art-figure-surface" />
          <Node x={node.x} y={y} r={index === 2 ? 8 : 6} tone={index === 2 ? "accent" : "node"} />
          {/* y-142：焦点环 r=128 顶边在 y-128，标签基线必须再让出字帽高度（约 11 单位）。 */}
          <Label x={node.x} y={y - 142} anchor="middle" className="fio-art-text">{node.label}</Label>
          <g className="capability-secondary">
            <Label x={node.x} y={y + 152} anchor="middle" className="fio-art-text-dim">{node.sub}</Label>
          </g>
        </g>
      ))}
    </Fig>
  );
}

/* ── 06 旅行规则：两端 VASP + 一条往返消息 ─────────────────────────
   主导形体：两个圆 + 中间一条线。中点放静态强调节点：缩略图里文字全隐藏。 */
function TravelRule() {
  const y = 290;
  return (
    <Fig w={800} h={470} title="TRAVEL RULE" caption="ON-CHAIN MESSAGING">
      <Rings cx={170} cy={y} radii={[88]} className="fio-art-figure" />
      <Rings cx={630} cy={y} radii={[88]} className="fio-art-figure" />
      <Node x={170} y={y} r={6} tone="node" />
      <Node x={630} y={y} r={6} tone="node" />
      <Path d={`M258 ${y}H542`} className="fio-art-link" />
      <Node x={400} y={y} r={8} tone="accent" />
      <Label x={170} y={y - 110} anchor="middle" className="fio-art-text">ORIGINATOR</Label>
      <Label x={630} y={y - 110} anchor="middle" className="fio-art-text">BENEFICIARY</Label>
      <g className="capability-secondary">
        <Label x={400} y={y - 24} anchor="middle" className="fio-art-text-dim">PAYMENT REQUEST</Label>
      </g>
      <Label x={400} y={y + 35} anchor="middle" className="fio-art-text-accent">COMPLIANCE ACK</Label>
    </Fig>
  );
}

/* ── 07 OFAC 筛查：一个地址扇出到四份名单，一份命中 ─────────────────
   主导形体：扇形。强调色落在**命中的那份名单的框**上，不只是文字 —— 缩略图里
   文字全隐藏，只落在文字上的强调色实测为 0 像素。 */
function OfacScreening() {
  const cy = 285;
  /* 标签用文章正文实际列出的四项（SDN List / other OFAC sanctions lists /
     50 Percent Rule ownership / risk-based re-screening），不再写产品自己的
     数据源名 —— 那四个名字在这篇文章里没有出处。 */
  const lists: Array<[string, number]> = [
    ["SDN LIST", 170],
    ["OTHER OFAC LISTS", 247],
    ["OWNERSHIP RULE", 324],
    ["RE-SCREENING", 401],
  ];
  return (
    <Fig w={800} h={470} title="OFAC SCREENING" caption="SCREENING SCOPE">
      {lists.map(([name, ty], index) => (
        <g key={name}>
          <Path d={`M100 ${cy}L448 ${ty}`} className={index === 0 ? "fio-art-accent" : "fio-art-link"} />
          {/* 命中项用 accent-surface（实心 + 强调色描边）：只描边会得到空心框，
              命中项反而比三个未命中项轻。 */}
          <Bar x={448} y={ty - 20} width={252} height={40} className={index === 0 ? "fio-art-accent-surface" : "fio-art-figure-surface"} />
          <Label x={468} y={ty + 3} className={index === 0 ? "fio-art-text-accent" : "fio-art-text-dim"}>{name}</Label>
        </g>
      ))}
      <Node x={100} y={cy} r={6} tone="node" />
      <Label x={100} y={cy - 34} className="fio-art-text">ADDRESS</Label>
    </Fig>
  );
}

/* ── 08 香港稳定币牌照：六环监管雷达 ───────────────────────────────
   主导形体：同心环。图注用正文引用的《稳定币条例》条号（Cap. 656，2025-08-01
   生效）而不是计数 —— 「4 项」「6 项」在正文里都没有出处。 */
function HongKongLicense() {
  const cx = 400;
  const cy = 290;
  const radii = [30, 52, 74, 96, 118, 140];
  const [nx, ny] = polar(cx, cy, 140, 45);
  return (
    <Fig w={800} h={470} title="HK STABLECOIN LICENSE" caption="HKMA · CAP. 656">
      {radii.map((r) => (
        <Rings key={r} cx={cx} cy={cy} radii={[r]} className="fio-art-figure" />
      ))}
      <Path d={`M${cx} ${cy}L${nx} ${ny}`} className="fio-art-accent" />
      <Node x={cx} y={cy} r={6} tone="node" />
      <Node x={nx} y={ny} r={8} tone="accent" />
    </Fig>
  );
}

/* ── 09 MiCA：一根主干分出两类资产 ─────────────────────────────────
   主导形体：分叉。 */
function MicaCompliance() {
  return (
    <Fig w={800} h={470} title="MiCA CONTROLS" caption="ART · EMT">
      <Path d="M400 180V270" className="fio-art-accent" />
      <Path d="M400 270H230V330M400 270H570V330" className="fio-art-figure" />
      <Node x={400} y={180} r={6} tone="node" />
      <Label x={400} y={160} anchor="middle" className="fio-art-text">ASSET</Label>
      <Bar x={140} y={330} width={180} height={64} className="fio-art-figure-surface" />
      <Label x={230} y={365} anchor="middle" className="fio-art-text">ART</Label>
      <Bar x={480} y={330} width={180} height={64} className="fio-art-figure-surface" />
      <Label x={570} y={365} anchor="middle" className="fio-art-text">EMT</Label>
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
    <Fig w={800} h={470} title="ON-CHAIN CONTROL" caption="EXECUTION · EVIDENCE">
      <Bar x={120} y={175} width={560} height={210} className="fio-art-figure-surface" />
      <g className="capability-secondary">
        <Label x={148} y={214} className="fio-art-text-dim">ON-CHAIN BOUNDARY</Label>
      </g>
      {nodes.map((node, index) => (
        <g key={node.label}>
          <Rings cx={node.x} cy={280} radii={[26]} className="fio-art-figure" />
          <Node x={node.x} y={280} r={index === 0 ? 8 : 6} tone={index === 0 ? "accent" : "node"} />
          <Label x={node.x} y={344} anchor="middle" className="fio-art-text">{node.label}</Label>
        </g>
      ))}
    </Fig>
  );
}

/* ── 11 场景·稳定币：三层嵌套金库 ──────────────────────────────────
   案例页的三幅与用例页的三幅此前是同一组件（13 个槽位只产出 10 幅画面）。 */
function ScenarioStablecoin() {
  const cx = 400;
  const cy = 410;
  return (
    <Fig w={800} h={740} title="RESERVE VAULT" caption="CUSTODY · ATTESTATION">
      {[180, 120, 60].map((half) => (
        <Bar key={half} x={cx - half} y={cy - half} width={half * 2} height={half * 2} className="fio-art-figure" />
      ))}
      <Node x={cx} y={cy} r={8} tone="accent" />
    </Fig>
  );
}

/* ── 12 场景·RWA：三方三角 ───────────────────────────────────────── */
function ScenarioRwa() {
  const pts: Array<[number, number, string, number]> = [
    [400, 230, "SENDER", -34],
    [220, 570, "GATE", 44],
    [580, 570, "RECEIVER", 44],
  ];
  return (
    <Fig w={800} h={740} title="THREE-PARTY TRANSFER" caption="SENDER · GATE · RECEIVER">
      <Path d="M400 230L220 570L580 570Z" className="fio-art-figure" />
      {pts.map(([x, y, label, dy], index) => (
        <g key={label}>
          <Node x={x} y={y} r={index === 1 ? 8 : 6} tone={index === 1 ? "accent" : "node"} />
          <Label x={x} y={y + dy} anchor="middle" className="fio-art-text">{label}</Label>
        </g>
      ))}
    </Fig>
  );
}

/* ── 13 场景·智能钱包：一圈签名者 ─────────────────────────────────── */
function ScenarioWallet() {
  const cx = 400;
  const cy = 410;
  const r = 180;
  return (
    <Fig w={800} h={740} title="SIGNER RING" caption="USEROP · THRESHOLD">
      <Rings cx={cx} cy={cy} radii={[r]} className="fio-art-figure" />
      {[0, 90, 180, 270].map((deg) => {
        const [x, y] = polar(cx, cy, r, deg);
        return <Node key={deg} x={x} y={y} r={deg === 0 ? 8 : 6} tone={deg === 0 ? "accent" : "node"} />;
      })}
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
