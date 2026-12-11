import type { ReactNode } from "react";
import { Arc, Bar, Brackets, Diamond, Grid, Label, Node, Packet, Path, Rings, Scene, Ticks } from "./primitives";

/* ═══════════════════════════════════════════════════════════════════
   CAPABILITY ART — 三层防护的仪器图版
   ═══════════════════════════════════════════════════════════════════
   v2：三幅代码绘制仪器图（后来被 AI 位图取代）。
   v3：位图在深色仪表盘审美上「AI 味」过重 —— 发光网格、伪造 UI 卡片、
       不属于任何真实读数的数字。改回代码绘制，并把密度与层次做足：
       标题条 + 主图 + 数据表 + 页脚读数，四角角标与 40 单位网格给结构，
       刻度环与节点给精度，所有文字都是可核对的读数而不是装饰。
   v4：窄屏（<48rem）专属适配 —— 图版在 350px 宽下只有 0.44 倍缩放，
       13 单位的标注会缩到 5.7px。原先沿用「窄屏隐藏全部 SVG 文字」的
       通用规则，结果是四张情报卡变成空框、数据表只剩三个点。
       现在窄屏保留主图与主要标注（18 单位 → 7.9px），隐藏数据表与
       次要标注，并把主图下移居中。
   统一规格：800×600（4:3，与 .capability-art-frame 一致），
       标题条 y 16–60，主图区 y 76–340，数据表 y 356–500，页脚条 y 516–584。
   ═══════════════════════════════════════════════════════════════════ */

const W = 800;
const H = 600;

function Plate({
  title,
  status,
  footer,
  children,
}: {
  title: string;
  status: string;
  footer: [string, string, string];
  children: ReactNode;
}) {
  return (
    <Scene viewBox={`0 0 ${W} ${H}`} tone="ink" className="capability-art fio-plate">
      <Grid width={W} height={H} step={40} />
      <Brackets x={16} y={16} width={W - 32} height={H - 32} len={20} />

      <Path d={`M16 60H${W - 16}`} className="fio-art-line-soft" />
      <Label x={32} y={43} className="fio-art-text">{title}</Label>
      <g className="capability-secondary">
        <Node x={W - 40} y={39} r={3} tone="accent" />
        <Label x={W - 52} y={43} anchor="end" className="fio-art-text-dim">{status}</Label>
      </g>

      {children}

      <Path d={`M16 516H${W - 16}`} className="fio-art-line-soft" />
      <g className="capability-secondary">
        <Node x={32} y={544} r={2.5} tone="accent" />
        <Label x={44} y={548} className="fio-art-text-dim">{footer[0]}</Label>
        <Label x={W / 2} y={548} anchor="middle" className="fio-art-text-dim">{footer[1]}</Label>
        <Label x={W - 32} y={548} anchor="end" className="fio-art-text-dim">{footer[2]}</Label>
      </g>
    </Scene>
  );
}

/* 数据表：表头 + N 行三列。行高 38，行间一条发丝线。
   第二列用 fio-art-hash —— 链上地址与条件表达式是数据，不参与大写。
   整组在窄屏隐藏（.capability-table）。 */
function Table({
  y,
  head,
  rows,
  columns,
}: {
  y: number;
  head: [string, string, string];
  rows: Array<{ cells: [string, string, string]; tone: "ok" | "warn" | "risk" }>;
  columns: [number, number, number];
}) {
  return (
    <g className="capability-table">
      <Label x={columns[0]} y={y} className="fio-art-text-dim">{head[0]}</Label>
      <Label x={columns[1]} y={y} className="fio-art-text-dim">{head[1]}</Label>
      <Label x={columns[2]} y={y} className="fio-art-text-dim">{head[2]}</Label>
      {rows.map((row, index) => {
        const top = y + 16 + index * 38;
        return (
          <g key={row.cells[0]}>
            <Path d={`M40 ${top}H${W - 40}`} className="fio-art-line-soft" />
            <Node x={columns[0] + 4} y={top + 22} r={2.6} tone={row.tone} />
            <Label x={columns[0] + 16} y={top + 26} className="fio-art-text fio-art-hash">{row.cells[0]}</Label>
            <Label x={columns[1]} y={top + 26} className="fio-art-text fio-art-hash">{row.cells[1]}</Label>
            <Label x={columns[2]} y={top + 26} className={`fio-art-text-${row.tone}`}>{row.cells[2]}</Label>
          </g>
        );
      })}
    </g>
  );
}

/* ── 01 风险情报：四路情报源 → 归一化 → 风险评分 → 命中表 ─────────── */
export function RiskIntelligenceArt() {
  const sources: Array<{ label: string; kind: string; count: string; y: number }> = [
    { label: "OFAC", kind: "SANCTIONS", count: "1,284", y: 84 },
    { label: "UKSL", kind: "SANCTIONS", count: "412", y: 148 },
    { label: "OPENSANCTIONS", kind: "ENTITIES", count: "3,118", y: 212 },
    { label: "SCAM SNIFFER", kind: "SCAMS", count: "535", y: 276 },
  ];
  const cx = 390;
  const cy = 208;
  const gx = 620;

  return (
    <Plate title="RISK INTELLIGENCE" status="OFF-CHAIN SOURCES" footer={["5,349 RECORDS", "145 PROFILES", "LAST SYNC 20:45:12 UTC"]}>
      <g className="capability-diagram">
        {sources.map((source) => (
          <g key={source.label}>
            <Bar x={40} y={source.y} width={210} height={56} className="fio-art-surface-line" />
            <Path d={`M40 ${source.y + 12}V${source.y + 44}`} className="fio-art-accent" />
            <Label x={56} y={source.y + 24} className="fio-art-text">{source.label}</Label>
            <g className="capability-secondary">
              <Label x={56} y={source.y + 42} className="fio-art-text-dim">{source.kind}</Label>
              <Label x={236} y={source.y + 34} anchor="end" className="fio-art-text-lg">{source.count}</Label>
            </g>
            <Path d={`M250 ${source.y + 28}C296 ${source.y + 28} 312 ${cy} ${cx - 56} ${cy}`} className="fio-art-line-soft" />
          </g>
        ))}

        <Rings cx={cx} cy={cy} radii={[56, 40]} className="fio-art-line-soft" />
        <Ticks cx={cx} cy={cy} r={56} count={36} len={4} majorEvery={9} majorLen={9} />
        <Node x={cx} y={cy} r={5} tone="accent" pulse />
        <Label x={cx} y={cy + 82} anchor="middle" className="fio-art-text-dim">NORMALIZED</Label>

        <Path d={`M${cx + 56} ${cy}H${gx - 72}`} className="fio-art-accent-soft" />
        <Packet d={`M${cx + 56} ${cy}H${gx - 72}`} />

        <Rings cx={gx} cy={cy} radii={[72]} className="fio-art-line-soft" />
        <Ticks cx={gx} cy={cy} r={72} count={60} len={4} majorEvery={5} majorLen={9} />
        <Arc cx={gx} cy={cy} r={58} from={-120} to={120} className="fio-art-line-soft" />
        <Arc cx={gx} cy={cy} r={58} from={-120} to={68} className="fio-art-accent" />
        <Label x={gx} y={cy - 2} anchor="middle" className="fio-art-text-lg">0.782</Label>
        <g className="capability-secondary">
          <Label x={gx} y={cy + 20} anchor="middle" className="fio-art-text-dim">RISK SCORE</Label>
        </g>
      </g>

      <Table
        y={372}
        head={["MATCHES", "ADDRESS", "SCORE"]}
        columns={[48, 320, 660]}
        rows={[
          { cells: ["SANCTIONED", "0x7d2a…c4e1", "0.92"], tone: "risk" },
          { cells: ["SCAM CLUSTER", "0xb3f9…98d0", "0.41"], tone: "warn" },
          { cells: ["CLEARED", "0x11a2…7ce3", "0.08"], tone: "ok" },
        ]}
      />
    </Plate>
  );
}

/* ── 02 策略引擎：四道闸门 → 放行 / 隔离分叉 → 规则表 ─────────────── */
export function PolicyEngineArt() {
  const gates: Array<{ x: number; label: string; state: string; tone: "ok" | "warn" }> = [
    { x: 120, label: "KYC TIER", state: "PASS", tone: "ok" },
    { x: 260, label: "TX LIMIT", state: "PASS", tone: "ok" },
    { x: 400, label: "GEO-FENCE", state: "CHECK", tone: "warn" },
    { x: 540, label: "TIMELOCK", state: "PASS", tone: "ok" },
  ];
  const y = 170;

  return (
    <Plate title="POLICY ENGINE" status="COMPILED RULES" footer={["COMPILED v2.4.1", "UPTIME 99.99%", "LATENCY 24ms"]}>
      <g className="capability-diagram">
        <Path d={`M50 ${y}H620`} className="fio-art-line-soft" />
        <Packet d={`M50 ${y}H620`} />

        {gates.map((gate) => (
          <g key={gate.label}>
            <Path d={`M${gate.x} ${y - 42}V${y + 42}`} className="fio-art-accent" />
            <Diamond cx={gate.x} cy={y} r={11} className="fio-art-surface-line" />
            <Node x={gate.x} y={y} r={3} tone="accent" />
            <Label x={gate.x} y={y - 54} anchor="middle" className="fio-art-text">{gate.label}</Label>
            <Label x={gate.x} y={y + 66} anchor="middle" className={`fio-art-text-${gate.tone}`}>{gate.state}</Label>
          </g>
        ))}

        <Path d={`M620 ${y}L652 ${y - 50}H672`} className="fio-art-accent" />
        <Path d={`M620 ${y}L652 ${y + 50}H672`} className="fio-art-warn" />
        <Bar x={672} y={y - 72} width={96} height={44} className="fio-art-surface-line" />
        <Label x={720} y={y - 50} anchor="middle" className="fio-art-text-ok">ALLOW</Label>
        <g className="capability-secondary">
          <Label x={720} y={y - 34} anchor="middle" className="fio-art-text-dim">EXECUTE</Label>
        </g>
        <Bar x={672} y={y + 28} width={96} height={44} className="fio-art-surface-line" />
        <Label x={720} y={y + 50} anchor="middle" className="fio-art-text-warn">DENY</Label>
        <g className="capability-secondary">
          <Label x={720} y={y + 66} anchor="middle" className="fio-art-text-dim">QUARANTINE</Label>
        </g>
      </g>

      <Table
        y={296}
        head={["RULE", "CONDITION", "RESULT"]}
        columns={[48, 320, 660]}
        rows={[
          { cells: ["KYC/AML", "TIER ≥ 2", "PASS"], tone: "ok" },
          { cells: ["TX LIMIT", "≤ 50,000 USDC", "PASS"], tone: "ok" },
          { cells: ["GEO-FENCE", "JURISDICTION ∉ DENYLIST", "CHECK"], tone: "warn" },
          { cells: ["TIMELOCK", "DELAY 24H", "PASS"], tone: "ok" },
        ]}
      />
    </Plate>
  );
}

/* ── 03 审计合规：Merkle 证明路径 + 收据台账 ─────────────────────── */
export function AuditLedgerArt() {
  const leaves: Array<{ x: number; hash: string }> = [
    { x: 120, hash: "0x5a4b…c19d" },
    { x: 310, hash: "0x1c99…a7f3" },
    { x: 490, hash: "0x4d53…0b8e" },
    { x: 680, hash: "0x8f10…d922" },
  ];
  const mids: Array<{ x: number; hash: string }> = [
    { x: 215, hash: "0x2b71…e0a4" },
    { x: 585, hash: "0x9f3c…71d8" },
  ];

  return (
    <Plate title="AUDIT SHIELD" status="RECEIPTS · FINAL STATE" footer={["PROOF VALID · TRUE", "TIMESTAMP 2024-05-20 14:22:01", "MERKLE ROOT 0x5a4b…c19d"]}>
      <g className="capability-diagram">
        <Path d="M215 174V150H400V126" className="fio-art-accent" />
        <Path d="M585 174V150H400V126" className="fio-art-line-soft" />
        <Path d="M120 270V240H215V204" className="fio-art-accent" />
        <Path d="M310 270V240H215V204" className="fio-art-line-soft" />
        <Path d="M490 270V240H585V204" className="fio-art-line-soft" />
        <Path d="M680 270V240H585V204" className="fio-art-line-soft" />
        <Packet d="M120 270V240H215V150H400V126" speed="slow" />

        <g className="capability-secondary">
          <Label x={400} y={84} anchor="middle" className="fio-art-text-dim">MERKLE ROOT</Label>
        </g>
        <Bar x={336} y={94} width={128} height={32} className="fio-art-surface-line" />
        <Label x={400} y={115} anchor="middle" className="fio-art-text fio-art-hash">0x5a4b…c19d</Label>

        {mids.map((mid) => (
          <g key={"mid-" + mid.x}>
            <Bar x={mid.x - 55} y={174} width={110} height={30} className="fio-art-surface-line" />
            <g className="capability-secondary">
              <Label x={mid.x} y={194} anchor="middle" className="fio-art-text-dim fio-art-hash">{mid.hash}</Label>
            </g>
          </g>
        ))}

        {leaves.map((leaf, index) => (
          <g key={"leaf-" + leaf.x}>
            <Bar x={leaf.x - 50} y={270} width={100} height={30} className="fio-art-surface-line" />
            {index === 0 ? <Bar x={leaf.x - 50} y={270} width={100} height={30} className="fio-art-accent" /> : null}
            <g className="capability-secondary">
              <Label x={leaf.x} y={290} anchor="middle" className={index === 0 ? "fio-art-text fio-art-hash" : "fio-art-text-dim fio-art-hash"}>{leaf.hash}</Label>
            </g>
          </g>
        ))}
        <Label x={120} y={324} anchor="middle" className="fio-art-text-accent">PROOF PATH</Label>
      </g>

      <Table
        y={356}
        head={["RECEIPTS", "BLOCK", "STATE"]}
        columns={[48, 320, 660]}
        rows={[
          { cells: ["0x5a4b…c19d", "19,234,551", "FINAL"], tone: "ok" },
          { cells: ["0x1c99…a7f3", "19,234,552", "FINAL"], tone: "ok" },
          { cells: ["0x4d53…0b8e", "19,234,553", "FINAL"], tone: "ok" },
          { cells: ["0x8f10…d922", "19,234,554", "PENDING"], tone: "warn" },
        ]}
      />
    </Plate>
  );
}

export function CapabilityArt({ variant }: { variant: 1 | 2 | 3 }) {
  if (variant === 1) return <RiskIntelligenceArt />;
  if (variant === 2) return <PolicyEngineArt />;
  return <AuditLedgerArt />;
}
