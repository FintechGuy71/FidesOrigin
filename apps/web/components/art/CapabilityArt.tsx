import type { ReactNode } from "react";
import { Arc, Bar, Diamond, Label, Node, Path, Rings, Scene, Ticks } from "./primitives";

/* ═══════════════════════════════════════════════════════════════════
   CAPABILITY ART — 首页三层防护的三幅图版
   ═══════════════════════════════════════════════════════════════════
   v6：与 EditorialArt 统一到同一套语言。v5 的问题与内页图版相同 —— 网格、
       四角角标、标题条、数据表、页脚条五层装饰家具压在内容上，而 13 幅内页
       图版重做后已经没有这些家具，两套语言并存在同一站点上就是风格冲突。

       新语言（与 EditorialArt 完全一致）：
       1. 去掉一切装饰家具，画面只剩眉标 + 图形。
       2. 每幅只有一个主导形体：情报源汇聚成环 / 四道闸门分叉 / Merkle 证明路径。
       3. 强调色只落在最有意义的那一处。
       4. 线只有两级：图形本体 .fio-art-figure（约 5:1）与连接件 .fio-art-link
          （约 3.6:1），全部 non-scaling-stroke，线宽只有 1px 与强调色 1.5px。

   统一规格：800×600（4:3，与 .capability-art-frame 一致）。
   ═══════════════════════════════════════════════════════════════════ */

const W = 800;
const H = 600;

/* 2026-12-12 同步任务真实写入 Sepolia 的三笔交易与 Merkle 根，可在 Etherscan 核对。 */
const RECEIPTS: Array<[string, string]> = [
  ["0x2a2c…4da4", "12322502"],
  ["0xef1a…20cc", "12322503"],
  ["0xed4a…c108", "12322504"],
];
const MERKLE_ROOT = "0x62c7…0c53";

function Fig({ title, caption, children }: { title: string; caption: string; children: ReactNode }) {
  return (
    <Scene viewBox={`0 0 ${W} ${H}`} tone="ink" className="capability-art fio-plate">
      <Label x={48} y={78} className="fio-art-text">{title}</Label>
      <g className="capability-secondary">
        <Label x={48} y={106} className="fio-art-text-dim">{caption}</Label>
      </g>
      {children}
    </Scene>
  );
}

/* ── 01 风险情报：四路情报源汇聚成环，再输出一个风险分 ─────────────
   主导形体：汇聚。各情报源的记录数是每日同步的产物，站点侧没有稳定来源，
   因此不印数字 —— 此前这里的四个数与同步任务实测相差一个数量级。 */
export function RiskIntelligenceArt() {
  const sources: Array<[string, number]> = [
    ["OFAC", 210],
    ["UKSL", 280],
    ["OPENSANCTIONS", 350],
    ["SCAM SNIFFER", 420],
  ];
  const cx = 400;
  const cy = 315;
  const gx = 660;
  return (
    <Fig title="RISK INTELLIGENCE" caption="OFF-CHAIN SOURCES">
      {sources.map(([name, y]) => (
        <g key={name}>
          <Path d={`M120 ${y}C220 ${y} 260 ${cy} ${cx - 70} ${cy}`} className="fio-art-link" />
          <Node x={120} y={y} r={6} tone="node" />
          <Label x={120} y={y - 22} className="fio-art-text-dim">{name}</Label>
        </g>
      ))}
      <Rings cx={cx} cy={cy} radii={[70]} className="fio-art-figure" />
      <Ticks cx={cx} cy={cy} r={74} count={36} len={4} majorEvery={9} majorLen={9} className="fio-art-figure" />
      <Node x={cx} y={cy} r={6} tone="node" />
      <Path d={`M${cx + 70} ${cy}H${gx - 80}`} className="fio-art-link" />
      <Rings cx={gx} cy={cy} radii={[80]} className="fio-art-figure" />
      <Arc cx={gx} cy={cy} r={66} from={-120} to={120} className="fio-art-link" />
      <Arc cx={gx} cy={cy} r={66} from={-120} to={58} className="fio-art-accent" />
      <Label x={gx} y={cy + 4} anchor="middle" className="fio-art-text">SCORE</Label>
    </Fig>
  );
}

/* ── 02 策略引擎：四道闸门，然后放行 / 拒绝分叉 ─────────────────────
   主导形体：分叉。 */
export function PolicyEngineArt() {
  const gates: Array<[string, number]> = [
    ["KYC TIER", 130],
    ["TX LIMIT", 270],
    ["GEO-FENCE", 410],
    ["TIMELOCK", 550],
  ];
  const y = 330;
  return (
    <Fig title="POLICY ENGINE" caption="COMPILED RULES">
      <Path d={`M90 ${y}H550`} className="fio-art-link" />
      {gates.map(([name, x]) => (
        <g key={name}>
          <Diamond cx={x} cy={y} r={34} className="fio-art-figure-surface" />
          <Node x={x} y={y} r={6} tone="node" />
          <Label x={x} y={y - 52} anchor="middle" className="fio-art-text">{name}</Label>
        </g>
      ))}
      <Path d={`M550 ${y}L610 ${y - 70}H700`} className="fio-art-figure" />
      <Path d={`M550 ${y}L610 ${y + 70}H700`} className="fio-art-figure" />
      <Node x={550} y={y} r={8} tone="accent" />
      <Label x={706} y={y - 64} className="fio-art-text">ALLOW</Label>
      <Label x={706} y={y + 76} className="fio-art-text">DENY</Label>
    </Fig>
  );
}

/* ── 03 审计合规：Merkle 证明路径 + 三笔真实收据 ────────────────────
   主导形体：证明路径。叶子与中间节点用结构性标签，不印哈希 —— 真实证据
   （收据、区块、Merkle 根）放在下方，都可在 Sepolia Etherscan 上核对。 */
export function AuditLedgerArt() {
  const mids: Array<[number, string]> = [[250, "NODE A"], [550, "NODE B"]];
  const leaves: Array<[number, string]> = [[140, "LEAF 01"], [320, "LEAF 02"], [480, "LEAF 03"], [660, "LEAF 04"]];
  return (
    <Fig title="AUDIT SHIELD" caption="RECEIPTS · FINAL STATE">
      <Path d="M140 400V350H250V300M320 400V350H250M480 400V350H550M660 400V350H550V300" className="fio-art-link" />
      <Path d="M140 400V350H250V300V240H400V200" className="fio-art-accent" />
      <Bar x={330} y={176} width={140} height={36} className="fio-art-figure-surface" />
      <Label x={400} y={198} anchor="middle" className="fio-art-text">ROOT</Label>
      {mids.map(([x, name]) => (
        <g key={name}>
          <Bar x={x - 62} y={282} width={124} height={34} className="fio-art-figure-surface" />
          <Label x={x} y={303} anchor="middle" className="fio-art-text-dim">{name}</Label>
        </g>
      ))}
      {leaves.map(([x, name], index) => (
        <g key={name}>
          <Bar x={x - 56} y={382} width={112} height={34} className={index === 0 ? "fio-art-accent-surface" : "fio-art-figure-surface"} />
          <Label x={x} y={403} anchor="middle" className={index === 0 ? "fio-art-text-accent" : "fio-art-text-dim"}>{name}</Label>
        </g>
      ))}
      {RECEIPTS.map(([tx, block], index) => {
        const y = 470 + index * 32;
        return (
          <g key={tx}>
            <Node x={140} y={y} r={4} tone="node" />
            <Label x={164} y={y + 4} className="fio-art-text fio-art-hash">{tx}</Label>
            <Label x={660} y={y + 4} anchor="end" className="fio-art-text fio-art-hash">{block}</Label>
          </g>
        );
      })}
      <Path d="M140 556H660" className="fio-art-link" />
      <Label x={140} y={580} className="fio-art-text-dim">MERKLE ROOT</Label>
      <Label x={660} y={580} anchor="end" className="fio-art-text fio-art-hash">{MERKLE_ROOT}</Label>
    </Fig>
  );
}

export function CapabilityArt({ variant }: { variant: 1 | 2 | 3 }) {
  if (variant === 1) return <RiskIntelligenceArt />;
  if (variant === 2) return <PolicyEngineArt />;
  return <AuditLedgerArt />;
}
