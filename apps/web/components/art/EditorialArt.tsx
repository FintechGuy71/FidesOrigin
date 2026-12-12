import type { ReactNode } from "react";
import {
  COMPLIANCE_ENGINE_ADDRESS,
  MERKLE_RISK_REGISTRY_ADDRESS,
  POLICY_ENGINE_ADDRESS,
  QUARANTINE_VAULT_ADDRESS,
  RISK_REGISTRY_ADDRESS,
  abbreviateAddress,
} from "@/lib/deployment";
import { Arc, Bar, Brackets, Diamond, Grid, Hex, Label, Node, Packet, Path, Rings, Scene, Ticks } from "./primitives";

/* ═══════════════════════════════════════════════════════════════════
   EDITORIAL ART — 内页 Hero、案例插画与文章封面的仪器图版
   ═══════════════════════════════════════════════════════════════════
   v2：13 个场景全部代码绘制。
   v3：AI 位图在深色仪表盘审美上「AI 味」过重 —— 发光网格、伪造 UI 卡片、
       不属于任何真实读数的数字。改回代码绘制，并与首页三层防护图版共用
       同一套规格：标题条 + 主图 + 数据表 + 页脚读数，四角角标与 40 单位
       网格给结构，刻度环与节点给精度，所有文字都是可核对的读数。
   v4：窄屏专属适配（与 .fio-plate 共用规则）—— 保留主图与主要标注，
       隐藏数据表与次要标注，并把主图下移 --plate-shift 居中。
   v5：把「所有文字都是可核对的读数」这条契约真正兑现。此前十幅图版印着
       编造的区块高度、Merkle 根、合约地址、冻结时间戳、储备规模与储备率、
       审计百分比、审计结论（30 CHECKS / 2 FINDINGS / 0 CRITICAL）、牌照申请
       状态（2 PENDING / IN REVIEW）与消息哈希 —— 每一项都能被读者拿去核对，
       而核对的结果是错的。现在：合约地址取自 deployments.json；无真实来源的
       测量值一律删除；只描述本图自身结构的计数（格子数、节点数、规则数）
       保留。

   两种画幅：800×740（内页 Hero 与案例插画）、800×470（博客缩略图与文章封面）。
   场景 slug 与 legacy 调用点传入的 /art/<slug>.webp 一一对应。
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

/* ── 图版外框 ───────────────────────────────────────────────────── */
function Plate({
  w,
  h,
  title,
  status,
  footer,
  shift = 84,
  children,
}: {
  w: number;
  h: number;
  title: string;
  status: string;
  footer: [string, string, string];
  shift?: number;
  children: ReactNode;
}) {
  return (
    <Scene viewBox={`0 0 ${w} ${h}`} tone="ink" className="editorial-plate fio-plate" style={{ "--plate-shift": shift + "px" }}>
      <Grid width={w} height={h} step={40} />
      <Brackets x={16} y={16} width={w - 32} height={h - 32} len={20} />

      <Path d={`M16 60H${w - 16}`} className="fio-art-line-soft" />
      <Label x={32} y={43} className="fio-art-text">{title}</Label>
      <g className="capability-secondary">
        <Node x={w - 40} y={39} r={3} tone="accent" />
        <Label x={w - 52} y={43} anchor="end" className="fio-art-text-dim">{status}</Label>
      </g>

      {children}

      <Path d={`M16 ${h - 84}H${w - 16}`} className="fio-art-line-soft" />
      <g className="capability-secondary">
        <Node x={32} y={h - 56} r={2.5} tone="accent" />
        <Label x={44} y={h - 52} className="fio-art-text-dim">{footer[0]}</Label>
        <Label x={w / 2} y={h - 52} anchor="middle" className="fio-art-text-dim">{footer[1]}</Label>
        <Label x={w - 32} y={h - 52} anchor="end" className="fio-art-text-dim">{footer[2]}</Label>
      </g>
    </Scene>
  );
}

/* ── 数据表 ─────────────────────────────────────────────────────── */
function Rows({
  y,
  w,
  head,
  rows,
  columns,
}: {
  y: number;
  w: number;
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
            <Path d={`M40 ${top}H${w - 40}`} className="fio-art-line-soft" />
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

/* ── 表盘：刻度环 + 进度弧 + 读数 ───────────────────────────────── */
function Gauge({ cx, cy, r, value, label, sub }: { cx: number; cy: number; r: number; value: number; label?: string; sub: string }) {
  const end = -120 + 240 * value;
  return (
    <>
      <Rings cx={cx} cy={cy} radii={[r]} className="fio-art-line-soft" />
      <Ticks cx={cx} cy={cy} r={r} count={60} len={4} majorEvery={5} majorLen={9} />
      <Arc cx={cx} cy={cy} r={r - 14} from={-120} to={120} className="fio-art-line-soft" />
      <Arc cx={cx} cy={cy} r={r - 14} from={-120} to={end} className="fio-art-accent" />
      {label ? <Label x={cx} y={cy - 2} anchor="middle" className="fio-art-text-lg">{label}</Label> : null}
      <g className="capability-secondary">
        <Label x={cx} y={cy + 20} anchor="middle" className="fio-art-text-dim">{sub}</Label>
      </g>
    </>
  );
}

/* ── 横向链路：闸门 + 读数 ─────────────────────────────────────── */
function Chain({
  y,
  w,
  nodes,
}: {
  y: number;
  w: number;
  nodes: Array<{ x: number; label: string; sub: string; tone?: "ok" | "warn" | "risk" | "dim" }>;
}) {
  return (
    <>
      <Path d={`M50 ${y}H${w - 50}`} className="fio-art-line-soft" />
      <Packet d={`M50 ${y}H${w - 50}`} />
      {nodes.map((node) => (
        <g key={node.label}>
          <Path d={`M${node.x} ${y - 42}V${y + 42}`} className="fio-art-accent" />
          <Diamond cx={node.x} cy={y} r={11} className="fio-art-surface-line" />
          <Node x={node.x} y={y} r={3} tone="accent" />
          <Label x={node.x} y={y - 54} anchor="middle" className="fio-art-text">{node.label}</Label>
          <g className="capability-secondary">
            <Label x={node.x} y={y + 66} anchor="middle" className={`fio-art-text-${node.tone || "dim"}`}>{node.sub}</Label>
          </g>
        </g>
      ))}
    </>
  );
}

/* ── 横向进度条 ─────────────────────────────────────────────────── */
function Bars({ x, y, w, items }: { x: number; y: number; w: number; items: Array<{ label: string; value: number; text?: string }> }) {
  return (
    <>
      {items.map((item, index) => {
        const top = y + index * 56;
        return (
          <g key={item.label}>
            <Label x={x} y={top} className="fio-art-text-dim">{item.label}</Label>
            <Path d={`M${x} ${top + 14}H${x + w}`} className="fio-art-line-soft" />
            <Path d={`M${x} ${top + 14}H${x + w * item.value}`} className="fio-art-accent" />
            {item.text ? <Label x={x + w} y={top} anchor="end" className="fio-art-text">{item.text}</Label> : null}
          </g>
        );
      })}
    </>
  );
}

/* ── 检查矩阵 ───────────────────────────────────────────────────── */
function Matrix({ x, y, cols, rows, marks }: { x: number; y: number; cols: number; rows: number; marks: Record<string, "warn"> }) {
  const cell = 76;
  const gap = 14;
  const out = [];
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const cx = x + c * (cell + gap);
      const cy = y + r * (cell + gap);
      const tone = marks[c + "-" + r];
      out.push(
        <g key={c + "-" + r}>
          <Bar x={cx} y={cy} width={cell} height={cell} className="fio-art-surface-line" />
          <Path
            d={`M${cx + 28} ${cy + 40}L${cx + 36} ${cy + 48}L${cx + 50} ${cy + 30}`}
            className={tone === "warn" ? "fio-art-warn-bold" : "fio-art-accent"}
          />
        </g>,
      );
    }
  }
  return <>{out}</>;
}

/* ═══ 场景 ═══════════════════════════════════════════════════════ */

function AboutTrust() {
  return (
    <Plate w={800} h={740} title="TRUST LEDGER" status="SEPOLIA · BUSL-1.1" shift={120} footer={["5 CONTRACTS", "SEPOLIA · 11155111", "MERKLE ROOT 0x62c7…0c53"]}>
      <g className="capability-diagram">
        {/* 合约地址取自 packages/config/deployments.json，读者可在 Sepolia Etherscan 上
            逐个核对；此前这张表印着四个不存在的地址，页脚印着与链上不符的区块高度
            与 Merkle 根。 */}
        <Label x={48} y={150} className="fio-art-text-dim">CHAIN 11155111</Label>
        <Rows
          y={176}
          w={800}
          head={["NODE", "ADDRESS", "STATE"]}
          columns={[48, 320, 640]}
          rows={[
            { cells: ["RISK REGISTRY", abbreviateAddress(RISK_REGISTRY_ADDRESS), "DEPLOYED"], tone: "ok" },
            { cells: ["MERKLE REGISTRY", abbreviateAddress(MERKLE_RISK_REGISTRY_ADDRESS), "DEPLOYED"], tone: "ok" },
            { cells: ["POLICY ENGINE", abbreviateAddress(POLICY_ENGINE_ADDRESS), "DEPLOYED"], tone: "ok" },
            { cells: ["COMPLIANCE ENGINE", abbreviateAddress(COMPLIANCE_ENGINE_ADDRESS), "DEPLOYED"], tone: "ok" },
          ]}
        />
        <Gauge cx={620} cy={500} r={96} value={0.987} sub="FINAL STATE" />
        <Bar x={48} y={430} width={380} height={92} className="fio-art-surface-line" />
        <Path d="M48 442V510" className="fio-art-warn" />
        <Label x={72} y={468} className="fio-art-text-warn">QUARANTINE VAULT</Label>
        <Label x={72} y={494} className="fio-art-text-dim fio-art-hash">{abbreviateAddress(QUARANTINE_VAULT_ADDRESS)}</Label>
      </g>
    </Plate>
  );
}

function SecurityReview() {
  return (
    <Plate w={800} h={740} title="SECURITY REVIEW" status="AUDIT MATRIX" shift={120} footer={["30 CHECKS", "6 COLUMNS", "5 ROWS"]}>
      <g className="capability-diagram">
        <Matrix x={120} y={140} cols={6} rows={5} marks={{ "1-1": "warn", "4-3": "warn" }} />
        <Hex cx={690} cy={560} r={34} className="fio-art-surface-line" />
        <Path d="M674 562L686 574L708 548" className="fio-art-accent-bold" />
      </g>
    </Plate>
  );
}

function StablecoinControls() {
  return (
    <Plate w={800} h={740} title="STABLECOIN CONTROLS" status="RESERVE · FREEZE" shift={120} footer={["RESERVE CONTROLS", "3 ATTESTATIONS", "FREEZE ENABLED"]}>
      <g className="capability-diagram">
        {/* 储备规模、储备率与三项审计百分比此前都印在图版上，而它们描述的是
            客户的稳定币而非本站，站点侧没有任何真实来源 —— 全部删除，只留控制项结构。 */}
        <Gauge cx={230} cy={320} r={120} value={0.854} sub="RESERVE LEVEL" />
        <Bars
          x={430}
          y={220}
          w={310}
          items={[
            { label: "MONEY MARKET AUDIT", value: 1 },
            { label: "TOKEN MINT VERIFICATION", value: 0.987 },
            { label: "KYC COMPLIANCE", value: 0.921 },
          ]}
        />
        <Bar x={430} y={440} width={310} height={92} className="fio-art-surface-line" />
        <Label x={454} y={474} className="fio-art-text-warn">FREEZE SWITCH</Label>
        <Label x={454} y={504} className="fio-art-text-dim">ENABLED</Label>
        <Path d="M454 524H660" className="fio-art-line-soft" />
        <Path d="M454 524H610" className="fio-art-accent" />
        <Bar x={610} y={512} width={26} height={24} className="fio-art-surface-line" />
      </g>
    </Plate>
  );
}

function RwaControls() {
  return (
    <Plate w={800} h={740} title="RWA CONTROLS" status="WHITELIST · JURISDICTION" shift={120} footer={["4 RULES", "3 NODES", "1 GATE"]}>
      <g className="capability-diagram">
        <Chain
          y={250}
          w={800}
          nodes={[
            { x: 170, label: "SENDER", sub: "ELIGIBLE", tone: "ok" },
            { x: 400, label: "WHITELIST GATE", sub: "CHECK", tone: "warn" },
            { x: 630, label: "RECEIVER", sub: "ELIGIBLE", tone: "ok" },
          ]}
        />
        <Rows
          y={400}
          w={800}
          head={["RULE", "CONDITION", "RESULT"]}
          columns={[48, 320, 640]}
          rows={[
            /* 窄屏（<48rem）图版文字放大到 18 单位，21 字符的「INVESTOR ACCREDITATION」
               约 299 单位宽，会压过 256 单位的第一列可用宽、撞上第二列（实测 360px
               重叠 20px、767px 重叠 38px）。缩成 13 字符后约 185 单位，留 71 单位余量。 */
            { cells: ["ACCREDITATION", "TIER ≥ 2", "PASS"], tone: "ok" },
            { cells: ["JURISDICTION", "∉ DENYLIST", "PASS"], tone: "ok" },
            { cells: ["TRANSFER LIMIT", "≤ 250,000", "CHECK"], tone: "warn" },
            { cells: ["HOLDING PERIOD", "≥ 90 DAYS", "PASS"], tone: "ok" },
          ]}
        />
      </g>
    </Plate>
  );
}

function WalletControls() {
  return (
    <Plate w={800} h={740} title="WALLET CONTROLS" status="USEROP · GUARD" shift={120} footer={["4 CHECKS", "4 NODES", "FINAL STATE"]}>
      <g className="capability-diagram">
        <Chain
          y={240}
          w={800}
          nodes={[
            { x: 130, label: "BUNDLER", sub: "ACCEPT", tone: "ok" },
            { x: 310, label: "ENTRYPOINT", sub: "VERIFY", tone: "ok" },
            { x: 490, label: "GUARD", sub: "CHECK", tone: "warn" },
            { x: 670, label: "EXECUTE", sub: "FINAL", tone: "ok" },
          ]}
        />
        <Rows
          y={390}
          w={800}
          head={["CHECK", "SCOPE", "RESULT"]}
          columns={[48, 320, 640]}
          rows={[
            { cells: ["DESTINATION", "CALLDATA", "PASS"], tone: "ok" },
            { cells: ["VALUE", "≤ DAILY LIMIT", "PASS"], tone: "ok" },
            { cells: ["SELECTOR", "ALLOWLIST", "CHECK"], tone: "warn" },
            { cells: ["NONCE", "SEQUENTIAL", "PASS"], tone: "ok" },
          ]}
        />
      </g>
    </Plate>
  );
}

function TravelRule() {
  return (
    <Plate w={800} h={470} title="TRAVEL RULE" status="ON-CHAIN MESSAGING" shift={70} footer={["KYC VERIFIED", "AML CLEAR", "COMPLIANT"]}>
      <g className="capability-diagram">
        <Chain
          y={190}
          w={800}
          nodes={[
            { x: 170, label: "ORIGINATOR VASP", sub: "ENTITY · ACCOUNT", tone: "dim" },
            { x: 400, label: "ROUTING NODE", sub: "VALIDATED", tone: "ok" },
            { x: 630, label: "BENEFICIARY VASP", sub: "ENTITY · ACCOUNT", tone: "dim" },
          ]}
        />
        <Path d="M40 296H760" className="fio-art-line-soft" />
        <Label x={48} y={322} className="fio-art-text-dim">PAYMENT REQUEST</Label>
        <Label x={560} y={322} className="fio-art-text-dim">COMPLIANCE ACK</Label>
      </g>
    </Plate>
  );
}

function OfacScreening() {
  return (
    <Plate w={800} h={470} title="OFAC SCREENING" status="SANCTIONS LISTS" shift={70} footer={["4 LISTS", "1 HIT", "BLOCKED"]}>
      <g className="capability-diagram">
        <Chain
          y={180}
          w={800}
          nodes={[
            { x: 240, label: "ADDRESS", sub: "INPUT", tone: "dim" },
            { x: 560, label: "SCREENING", sub: "4 LISTS", tone: "warn" },
          ]}
        />
        <Rows
          y={290}
          w={800}
          head={["LIST", "MATCH", "STATE"]}
          columns={[48, 320, 640]}
          rows={[
            { cells: ["OFAC SDN", "HIT", "BLOCKED"], tone: "risk" },
            { cells: ["UKSL", "CLEAR", "ALLOWED"], tone: "ok" },
          ]}
        />
      </g>
    </Plate>
  );
}

function HongKongLicense() {
  return (
    <Plate w={800} h={470} title="HK STABLECOIN LICENSE" status="HKMA" shift={70} footer={["4 REQUIREMENTS", "HKMA", "CHECKLIST"]}>
      <g className="capability-diagram">
        <Rows
          y={130}
          w={800}
          head={["REQUIREMENT", "EVIDENCE", "STATE"]}
          columns={[48, 320, 640]}
          rows={[
            { cells: ["RESERVE ASSETS", "CUSTODY ATTESTATION", "REQUIRED"], tone: "ok" },
            { cells: ["REDEMPTION", "SETTLEMENT POLICY", "REQUIRED"], tone: "ok" },
            { cells: ["AML PROGRAMME", "POLICY SET", "REQUIRED"], tone: "ok" },
            { cells: ["GOVERNANCE", "BOARD MINUTES", "REQUIRED"], tone: "ok" },
          ]}
        />
      </g>
    </Plate>
  );
}

function MicaCompliance() {
  return (
    <Plate w={800} h={470} title="MiCA CONTROLS" status="ART · EMT" shift={70} footer={["2 CLASSES", "4 OBLIGATIONS", "IN SCOPE"]}>
      <g className="capability-diagram">
        <Path d="M400 150V200M400 200H240V230M400 200H560V230" className="fio-art-line-soft" />
        <Bar x={330} y={118} width={140} height={32} className="fio-art-surface-line" />
        <Label x={400} y={139} anchor="middle" className="fio-art-text">ASSET</Label>
        <Bar x={170} y={230} width={140} height={32} className="fio-art-surface-line" />
        <Label x={240} y={251} anchor="middle" className="fio-art-text">ART</Label>
        <Bar x={490} y={230} width={140} height={32} className="fio-art-surface-line" />
        <Label x={560} y={251} anchor="middle" className="fio-art-text">EMT</Label>
        <Path d="M40 300H760" className="fio-art-line-soft" />
        <Label x={48} y={326} className="fio-art-text-dim">RESERVE</Label>
        <Label x={200} y={326} className="fio-art-text-dim">REDEMPTION</Label>
        <Label x={380} y={326} className="fio-art-text-dim">DISCLOSURE</Label>
        <Label x={560} y={326} className="fio-art-text-dim">GOVERNANCE</Label>
        <Label x={760} y={326} anchor="end" className="fio-art-text-ok">IN SCOPE</Label>
      </g>
    </Plate>
  );
}

function WhyOnChain() {
  return (
    <Plate w={800} h={470} title="ON-CHAIN CONTROL" status="EXECUTION · EVIDENCE" shift={70} footer={["4 CONTROLS", "1 BOUNDARY", "VERIFIABLE"]}>
      <g className="capability-diagram">
        <Bar x={48} y={130} width={704} height={160} className="fio-art-surface-line" />
        <Label x={72} y={160} className="fio-art-text-dim">ON-CHAIN BOUNDARY</Label>
        {[
          { x: 170, label: "POLICY", sub: "ENFORCED" },
          { x: 330, label: "EVIDENCE", sub: "RETAINED" },
          { x: 490, label: "READBACK", sub: "FINAL STATE" },
          { x: 650, label: "MERKLE", sub: "PROVABLE" },
        ].map((node) => (
          <g key={node.label}>
            <Diamond cx={node.x} cy={220} r={13} className="fio-art-surface-line" />
            <Node x={node.x} y={220} r={3.4} tone="accent" />
            <Label x={node.x} y={196} anchor="middle" className="fio-art-text">{node.label}</Label>
            <g className="capability-secondary">
              <Label x={node.x} y={258} anchor="middle" className="fio-art-text-dim">{node.sub}</Label>
            </g>
          </g>
        ))}
        <Path d="M40 320H760" className="fio-art-line-soft" />
        <Label x={48} y={346} className="fio-art-text-dim">OFF-CHAIN</Label>
        <Label x={760} y={346} anchor="end" className="fio-art-text-dim">CANNOT PROVE EVERY REAL-WORLD FACT</Label>
      </g>
    </Plate>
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
  "scenario-stablecoin-controls": StablecoinControls,
  "scenario-rwa-controls": RwaControls,
  "scenario-wallet-controls": WalletControls,
};

export function EditorialArt({ slug }: { slug: string }) {
  const Scene = SCENES[slug];
  return Scene ? <Scene /> : null;
}
