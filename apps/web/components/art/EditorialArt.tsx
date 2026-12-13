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
          （约 3.6:1），全部 non-scaling-stroke —— 注意 vector-effect 不可继承，
          挂在 <g> 上的 class 必须给子元素补一条规则。

   v6.1（62 分复评后的必修项）：
       · 两条同级的线**不允许重合或交叠**。图形与图形相交会叠出 10.0:1 的亮点，
         比强调色（9.2:1）还亮；连接件与图形相交叠出 8.1:1，仍在强调色之下。
         因此：汇聚线必须落在环上**互不相同的点**，证明路径必须止于方框**边缘**
         而不是穿过方框，强调弧必须画在辐条**之后**。
       · 每幅的内容盒统一居中：800×740 的图版内容落在 y 190–668 附近（中心 430），
         800×470 的封面落在 y 155–435 附近（中心 295），三幅能力图版共基线 234–490。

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
      <g className="capability-secondary">
        <Label x={48} y={106} className="fio-art-text-dim">{caption}</Label>
      </g>
      {children}
    </Scene>
  );
}

/* ── 01 信任台账：一条竖脊 + 四道行线，每行左名右地址 ──────────────
   主导形体：竖向节点列。地址取自 deployments.json，可在 Sepolia Etherscan 核对。
   行距四段一律 120 —— 此前最后一段（DEPLOYED）只有 78，节奏断在收尾处。 */
function AboutTrust() {
  const rows: Array<[string, string]> = [
    ["RISK REGISTRY", RISK_REGISTRY_ADDRESS],
    ["MERKLE REGISTRY", MERKLE_RISK_REGISTRY_ADDRESS],
    ["POLICY ENGINE", POLICY_ENGINE_ADDRESS],
    ["COMPLIANCE ENGINE", COMPLIANCE_ENGINE_ADDRESS],
  ];
  /* 行距 112 而不是 120：五行的内容盒高 4g+34.8，g=120 时是 515，垂直居中后
     底边距只剩 6.8%（13 幅里最紧）。g=112 时内容盒 483，居中后底边距 9.3%。 */
  const top = 215;
  const gap = 112;
  const foot = top + gap * 4;
  return (
    <Fig w={800} h={740} title="TRUST LEDGER" caption="SEPOLIA · CHAIN 11155111">
      <Path d={`M124 ${top}V${foot}`} className="fio-art-figure" />
      {rows.map(([name, address], index) => {
        const y = top + gap * index;
        return (
          <g key={name}>
            <Path d={`M124 ${y}H684`} className="fio-art-link" />
            <Node x={124} y={y} r={6} tone="node" />
            <Label x={160} y={y - 16} className="fio-art-text-dim">{name}</Label>
            <Label x={684} y={y - 16} anchor="end" className="fio-art-text fio-art-hash">{abbreviateAddress(address)}</Label>
          </g>
        );
      })}
      <Path d={`M124 ${foot}H684`} className="fio-art-accent" />
      <Node x={124} y={foot} r={8} tone="accent" />
      {/* DEPLOYED 与其余四行一样放在自己的线上方 16 单位：放在线下方时，窄屏 24 单位
          字号的大写字母顶部会压到强调线（实测墨迹顶 672.7，线在 674）。 */}
      <Label x={160} y={foot - 16} className="fio-art-text-accent">DEPLOYED</Label>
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
  const y0 = 196;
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
    <Fig w={800} h={740} title="STABLECOIN CONTROLS" caption="RESERVE · FREEZE">
      <Rings cx={cx} cy={cy} radii={[r]} className="fio-art-figure" />
      <Ticks cx={cx} cy={cy} r={r + 7} count={120} len={5} majorEvery={10} majorLen={12} className="fio-art-figure" />
      <Arc cx={cx} cy={cy} r={r - 26} from={-130} to={130} className="fio-art-link" />
      <Arc cx={cx} cy={cy} r={r - 26} from={-130} to={42} className="fio-art-accent" />
      <Label x={cx} y={cy - 30} anchor="middle" className="fio-art-text-lg">RESERVE</Label>
      {/* 开关画成「一条线 + 一枚 r=8 点」，用 figure 而不是强调色：这一幅的强调色
          只留给 reserve 读数弧。此前开关也是强调色，是 17 幅里唯一有两处独立强调
          焦点的一幅。 */}
      <Path d={`M${cx - 70} ${cy + 40}H${cx + 36}`} className="fio-art-figure" />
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
    <Fig w={800} h={740} title="RWA CONTROLS" caption="WHITELIST · JURISDICTION">
      <Path d={`M132 ${y}H330M470 ${y}H668`} className="fio-art-link" />
      <Path d="M340 220V640" className="fio-art-figure" />
      <Path d="M460 220V640" className="fio-art-figure" />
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

/* ── 05 智能钱包：四段流水线，守卫那一段是强调色 ───────────────────
   主导形体：一排四枚菱形。焦点环与相邻菱形的净空从 4 单位（实测 2.9px）
   拉到 16 单位：环 r=96→92、菱形 r=80→72。标签上下净空同时拉平到 48/47 单位。 */
function WalletControls() {
  const y = 430;
  /* 菱形 r=64、焦点环 r=80、间距 160：r=72 / r=92 / 间距 180 时占宽 85.96%，
     是 13 幅里最宽的一幅。收到 76% 后回到共同宽度带；焦点环与相邻菱形的净空
     仍有 16 单位（r=80+64=144，间距 160）。 */
  const nodes = [
    { x: 160, label: "BUNDLER", sub: "ACCEPT" },
    { x: 320, label: "ENTRYPOINT", sub: "VERIFY" },
    { x: 480, label: "GUARD", sub: "CHECK" },
    { x: 640, label: "EXECUTE", sub: "FINAL" },
  ];
  return (
    <Fig w={800} h={740} title="WALLET CONTROLS" caption="USEROP · GUARD">
      {/* 连接线在焦点环（r=80，400–560）两端收住：整条穿过时，环与线在两点相叠出
          8.918:1，读作一个不存在的节点。 */}
      <Path d={`M160 ${y}H400M560 ${y}H640`} className="fio-art-link" />
      <Rings cx={480} cy={y} radii={[80]} className="fio-art-figure" />
      {nodes.map((node, index) => (
        <g key={node.label}>
          <Diamond cx={node.x} cy={y} r={64} className="fio-art-figure-surface" />
          <Node x={node.x} y={y} r={index === 2 ? 8 : 6} tone={index === 2 ? "accent" : "node"} />
          <Label x={node.x} y={y - 150} anchor="middle" className="fio-art-text">{node.label}</Label>
          <g className="capability-secondary">
            <Label x={node.x} y={y + 156} anchor="middle" className="fio-art-text-dim">{node.sub}</Label>
          </g>
        </g>
      ))}
    </Fig>
  );
}

/* ── 06 旅行规则：两端 VASP + 一条往返消息 ─────────────────────────
   主导形体：两个圆 + 中间一条线。中点放静态强调节点：缩略图里文字全隐藏。 */
function TravelRule() {
  const y = 310;
  return (
    <Fig w={800} h={470} title="TRAVEL RULE" caption="ON-CHAIN MESSAGING">
      {/* 两环从 170/630 收到 180/620：占宽从 79.48% 收到 77%，
          13 幅的占宽带因此收在 62.3–77%（极差 14.7pp）。 */}
      <Rings cx={180} cy={y} radii={[88]} className="fio-art-figure" />
      <Rings cx={620} cy={y} radii={[88]} className="fio-art-figure" />
      <Node x={180} y={y} r={6} tone="node" />
      <Node x={620} y={y} r={6} tone="node" />
      {/* 整条消息线用强调色：这条线就是这一幅的主体（两端 VASP 之间传递的那条消息），
          而只靠一枚 r=8 节点时，缩略图（0.30 倍）里强调像素只有 18px；
          中段 120 单位时实测也只有 47px。整条 272 单位后是 106px。 */}
      <Path d={`M268 ${y}H532`} className="fio-art-accent" />
      <Label x={180} y={y - 110} anchor="middle" className="fio-art-text">ORIGINATOR</Label>
      <Label x={620} y={y - 110} anchor="middle" className="fio-art-text">BENEFICIARY</Label>
      <g className="capability-secondary">
        <Label x={400} y={y - 24} anchor="middle" className="fio-art-text-dim">PAYMENT REQUEST</Label>
      </g>
      <Label x={400} y={y + 35} anchor="middle" className="fio-art-text-accent">COMPLIANCE ACK</Label>
    </Fig>
  );
}

/* ── 07 OFAC 筛查：一个地址扇出到四份名单，一份命中 ─────────────────
   主导形体：扇形。强调色落在**命中的那份名单的框**上，不只是文字 —— 缩略图里
   文字全隐藏，只落在文字上的强调色实测为 0 像素。
   四条扇线从源节点**边缘上互不相同的点**出发：四条线若汇聚到同一点，
   节点盖不住的那一段会叠成 10.9:1 的亮点，比强调色还亮。 */
function OfacScreening() {
  /* 源节点与名单框整体右移 11：内容盒中心原为 389.1（左右边距 10.00% / 12.52%），
     居中后是 400.1。 */
  const sx = 111;
  const sy = 295;
  const sr = 10;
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
    <Fig w={800} h={470} title="OFAC SCREENING" caption="SCREENING SCOPE">
      {/* 强调线最后画（顺序 1、2、3、0）：0.30 倍缩略图下四条扇线在源节点附近相距
          不到 1px，link（40% 白）画在强调线之上会把它洗亮到 11.528:1。 */}
      {[1, 2, 3, 0].map((index) => {
        const [name, ty] = lists[index];
        const dx = bx - sx;
        const dy = ty - sy;
        const len = Math.hypot(dx, dy);
        const x1 = sx + (dx / len) * sr;
        const y1 = sy + (dy / len) * sr;
        return (
          <g key={name}>
            <Path d={`M${n1(x1)} ${n1(y1)}L${bx} ${ty}`} className={index === 0 ? "fio-art-accent" : "fio-art-link"} />
            {/* 命中项用 accent-surface（实心 + 强调色描边）：只描边会得到空心框，
                命中项反而比三个未命中项轻。 */}
            <Bar x={bx} y={ty - 20} width={246} height={40} className={index === 0 ? "fio-art-accent-surface" : "fio-art-figure-surface"} />
            <Label x={bx + 20} y={ty + 3} className={index === 0 ? "fio-art-text-accent" : "fio-art-text-dim"}>{name}</Label>
          </g>
        );
      })}
      <Node x={sx} y={sy} r={sr} tone="node" />
      <Label x={sx} y={sy - 34} anchor="middle" className="fio-art-text">ADDRESS</Label>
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
      {radii.map((r) => (
        <Path key={r} d={`M${cx - r} ${cy}A${r} ${r} 0 0 1 ${cx + r} ${cy}`} className="fio-art-figure" />
      ))}
      <Path d={`M${cx} ${cy}L${n1(nx)} ${n1(ny)}`} className="fio-art-accent" />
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
      <Bar x={140} y={352} width={180} height={64} className="fio-art-figure-surface" />
      <Label x={230} y={387} anchor="middle" className="fio-art-text">ART</Label>
      <Bar x={480} y={352} width={180} height={64} className="fio-art-figure-surface" />
      <Label x={570} y={387} anchor="middle" className="fio-art-text">EMT</Label>
      {/* 整条分叉画成一条强调路径，并画在方框之后：原先主干是强调色、分叉是 figure，
          两者在 (400,292) 相接，figure 的 50% 白盖在强调色上叠出 13.127:1，比强调色
          本身（10.445:1）还亮。合成一条路径后接点处是纯强调色，两条竖段的末端盖住
          方框顶边而不是被方框的描边盖住。缩略图强调像素也从 46px 提到约 200px。 */}
      <Path d="M400 202V292M400 292H230V352M400 292H570V352" className="fio-art-accent" />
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
    <Fig w={800} h={470} title="ON-CHAIN CONTROL" caption="EXECUTION · EVIDENCE">
      <Bar x={120} y={190} width={560} height={210} className="fio-art-figure-surface" />
      <g className="capability-secondary">
        <Label x={148} y={229} className="fio-art-text-dim">ON-CHAIN BOUNDARY</Label>
      </g>
      {nodes.map((node, index) => (
        <g key={node.label}>
          {/* POLICY 的环用强调色，且四环半径从 26 放大到 44：r=26 的环周长只有 163 单位，
              缩略图里强调像素实测 76px；r=44 的周长是 276 单位，约 104px。
              相邻环心距 120，r=44 时环间净空仍有 32 单位，容器两侧各留 56 单位。 */}
          <Rings cx={node.x} cy={295} radii={[44]} className={index === 0 ? "fio-art-accent" : "fio-art-figure"} />
          <Node x={node.x} y={295} r={index === 0 ? 8 : 6} tone={index === 0 ? "accent" : "node"} />
          <Label x={node.x} y={359} anchor="middle" className="fio-art-text">{node.label}</Label>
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
          <Bar x={cx - half} y={cy - half} width={half * 2} height={half * 2} className="fio-art-figure" />
          <Label x={cx} y={cy - half + 38} anchor="middle" className="fio-art-text-dim">{name}</Label>
        </g>
      ))}
      <Node x={cx} y={cy} r={8} tone="accent" />
    </Fig>
  );
}

/* ── 12 场景·RWA：三方三角 ───────────────────────────────────────── */
function ScenarioRwa() {
  /* 底边从 360 放宽到 460、整体左移 11：占宽从 52.32% 回到 66%，
     内容盒中心从 409.4（右偏 9.4）回到 400。 */
  const pts: Array<[number, number, string, number]> = [
    [389, 254, "SENDER", -34],
    [159, 594, "GATE", 44],
    [619, 594, "RECEIVER", 44],
  ];
  return (
    <Fig w={800} h={740} title="THREE-PARTY TRANSFER" caption="SENDER · GATE · RECEIVER">
      <Path d="M389 254L159 594L619 594Z" className="fio-art-figure" />
      {pts.map(([x, y, label, dy], index) => (
        <g key={label}>
          <Node x={x} y={y} r={index === 1 ? 8 : 6} tone={index === 1 ? "accent" : "node"} />
          <Label x={x} y={y + dy} anchor="middle" className="fio-art-text">{label}</Label>
        </g>
      ))}
    </Fig>
  );
}

/* ── 13 场景·智能钱包：一圈签名者 ───────────────────────────────────
   主导形体：圆 + 辐条 + 阈值弧。阈值弧必须画在辐条**之后**：0° 辐条正好是弧的
   对称轴，画在弧之前会把弧顶洗成 #77E1FB（强调色被 40% 的连接件盖住）。 */
function ScenarioWallet() {
  /* 环半径从 180 放大到 244：占宽从 46.52% 回到 62.5%，底边距保持 9.2%，
     内容中心与另外两幅场景图版对齐到 425。 */
  const cx = 400;
  const cy = 425;
  const r = 244;
  const degrees = [0, 90, 180, 270];
  return (
    <Fig w={800} h={740} title="SIGNER RING" caption="USEROP · THRESHOLD">
      <Rings cx={cx} cy={cy} radii={[r]} className="fio-art-figure" />
      {degrees.map((deg) => {
        const [x, y] = polar(cx, cy, r, deg);
        return <Path key={deg} d={`M${cx} ${cy}L${n1(x)} ${n1(y)}`} className="fio-art-link" />;
      })}
      <Arc cx={cx} cy={cy} r={130} from={-45} to={45} className="fio-art-accent" />
      {degrees.map((deg) => {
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
