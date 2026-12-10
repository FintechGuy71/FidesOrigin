import type { ReactNode } from "react";
import { Bar, Brackets, Cross, Diamond, Grid, Hex, Label, Node, Packet, Path, Ring, Rings, Scene, Ticks, polar } from "./primitives";

/* ═══════════════════════════════════════════════════════════════════
   EDITORIAL ART — 内页 13 幅编辑插画
   ═══════════════════════════════════════════════════════════════════
   替换 public/art/ 下的全部位图。竖版 800×740（对应 2048×1900），
   横版 800×470（对应 1536×900），与原图比例一致，因此既有布局不用改。

   每一幅都表达该页面真正在讲的那件事，而不是通用装饰：
   牌照页画储备金柱，Travel Rule 页画两端钱包之间的报文，
   OFAC 页画名单与交易流的命中，MiCA 页画欧盟星环与合规清单。
   ═══════════════════════════════════════════════════════════════════ */

const PORTRAIT = "0 0 800 740";
const LANDSCAPE = "0 0 800 470";
const PW = 800;
const PH = 740;
const LW = 800;
const LH = 470;

function Frame({ width, height, title, meta, children }: { width: number; height: number; title: string; meta: string; children: ReactNode }) {
  return (
    <>
      <Grid width={width} height={height} step={40} />
      <Brackets x={18} y={18} width={width - 36} height={height - 36} len={22} />
      <Label x={42} y={54} className="fio-art-text-accent">{title}</Label>
      <Label x={width - 42} y={54} anchor="end" className="fio-art-text-dim">{meta}</Label>
      {children}
    </>
  );
}

function Check({ x, y, s = 7, className = "fio-art-accent" }: { x: number; y: number; s?: number; className?: string }) {
  return (
    <path
      className={className}
      d={"M" + (x - s) + " " + y + "L" + (x - s * 0.25) + " " + (y + s * 0.7) + "L" + (x + s) + " " + (y - s * 0.7)}
    />
  );
}

function Doc({ x, y, w, h, lines = 4 }: { x: number; y: number; w: number; h: number; lines?: number }) {
  const rows = [];
  for (let i = 0; i < lines; i += 1) {
    const ly = y + 28 + i * 20;
    rows.push(<Path key={i} d={"M" + (x + 18) + " " + ly + "H" + (x + w - (i === lines - 1 ? 62 : 18))} className="fio-art-line-soft" />);
  }
  return (
    <g>
      <path className="fio-art-surface-line" d={"M" + x + " " + y + "h" + w + "v" + h + "h" + -w + "z"} />
      {rows}
    </g>
  );
}

/* ── 竖版 ───────────────────────────────────────────────────────── */

function AboutTrust() {
  const blocks = [
    { hash: "0x9f3a…c41e", state: "VERIFIED" },
    { hash: "0x4b7d…02af", state: "VERIFIED" },
    { hash: "0xe1c6…77b3", state: "VERIFIED" },
    { hash: "0x7a29…d905", state: "VERIFIED" },
  ];
  return (
    <Scene viewBox={PORTRAIT} tone="ink" className="editorial-art">
      <Frame width={PW} height={PH} title="TRUST LEDGER" meta="SEPOLIA · BUSL-1.1">
        {/* 顶部印章 */}
        <Rings cx={400} cy={170} radii={[92, 76]} className="fio-art-line-soft" />
        <Ticks cx={400} cy={170} r={76} count={48} len={4} majorEvery={8} majorLen={10} />
        <Hex cx={400} cy={170} r={50} className="fio-art-surface-line" />
        <Check x={400} y={172} s={18} />
        <Node x={400} y={120} r={3} tone="accent" />

        {/* 链式台账：每一块都带哈希与校验点 */}
        <Path d="M400 262V622" className="fio-art-line-soft" />
        {blocks.map((block, index) => {
          const y = 280 + index * 88;
          return (
            <g key={block.hash}>
              <Bar x={190} y={y} width={420} height={60} className="fio-art-surface-line" />
              <circle className="fio-art-node-accent" cx={400} cy={y} r={3} />
              <Label x={216} y={y + 36} className="fio-art-text fio-art-hash">{block.hash}</Label>
              <Label x={584} y={y + 36} anchor="end" className="fio-art-text-ok">{block.state}</Label>
              {/* 对勾原先在 x=560，正落在 VERIFIED 的字框（502–584）里，
                  渲染出来像「VERIF✓ED」。移到字框左缘外侧。窄屏标注放大到
                  24 单位后字框左缘外扩到 463，由 .fio-art-ledger-check 在
                  fio-art.css 里同步左移，避免又压回 V 上。 */}
              <Check x={486} y={y + 30} s={6} className="fio-art-ok fio-art-ledger-check" />
            </g>
          );
        })}
        <Label x={42} y={PH - 42} className="fio-art-text-dim">FINAL-STATE READBACK · MERKLE PROOFS</Label>
      </Frame>
    </Scene>
  );
}

function SecurityReview() {
  const cells = [];
  const cols = 6;
  const rows = 5;
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const x = 140 + col * 90;
      const y = 150 + row * 82;
      const index = row * cols + col;
      const flagged = index === 7 || index === 16;
      const done = !flagged && index % 3 !== 2;
      cells.push(
        <g key={index}>
          <Bar x={x} y={y} width={74} height={62} className={flagged ? "fio-art-wash-warn" : done ? "fio-art-wash" : "fio-art-surface-line"} />
          {flagged ? <Node x={x + 37} y={y + 31} r={4} tone="warn" halo /> : null}
          {done ? <Check x={x + 37} y={y + 32} s={9} /> : null}
          {!done && !flagged ? <Ring x={x + 37} y={y + 31} r={5} tone="dim" /> : null}
        </g>,
      );
    }
  }
  return (
    <Scene viewBox={PORTRAIT} tone="ink" className="editorial-art">
      <Frame width={PW} height={PH} title="SECURITY REVIEW" meta="AUDIT MATRIX">
        {cells}
        {/* 审查放大镜：落在被标记的单元上。
            [AUDIT FIX 2026-12-10] 原先圆心在 (497, 317)，正好是 index 16 那个
            琥珀格的左上角（x=500, y=314），偏了 (-40, -28)，放大镜没有对准它
            要标注的单元。改为该格中心 (537, 345)：x = 140 + 4*90 + 37，
            y = 150 + 2*82 + 31。 */}
        <g className="fio-art-pulse-slow">
          <Rings cx={537} cy={345} radii={[70]} className="fio-art-accent" />
          <Cross cx={537} cy={345} r={88} gap={70} className="fio-art-accent-soft" />
        </g>
        {/* 底部盾牌：靠右摆放。左下角微标签宽 319 单位，盾牌原先居中时
            两者在 x=348–361 重叠；右移 160、上移 12 后既让开标签，
            盾尖也回到边框线（y=722）之内。 */}
        <path className="fio-art-surface-line" d="M560 584l52 20v46c0 34-22 58-52 70-30-12-52-36-52-70v-46z" />
        <Check x={560} y={638} s={14} />
        <Label x={42} y={PH - 42} className="fio-art-text-dim">30 CHECKS · 2 FINDINGS · 0 CRITICAL</Label>
      </Frame>
    </Scene>
  );
}

function UseCaseStablecoin() {
  const c = 400;
  const cy = 330;
  return (
    <Scene viewBox={PORTRAIT} tone="ink" className="editorial-art">
      <Frame width={PW} height={PH} title="STABLECOIN CONTROLS" meta="RESERVE · FREEZE">
        <Rings cx={c} cy={cy} radii={[230, 200]} className="fio-art-line-soft" />
        <Ticks cx={c} cy={cy} r={200} count={72} len={6} majorEvery={6} majorLen={16} />
        <circle className="fio-art-surface-line" cx={c} cy={cy} r={158} />
        <Rings cx={c} cy={cy} radii={[124]} className="fio-art-accent-soft" />
        <Path d={"M" + (c - 26) + " " + (cy - 62) + "V" + (cy + 62) + "M" + (c + 26) + " " + (cy - 62) + "V" + (cy + 62) + "M" + (c - 48) + " " + (cy - 24) + "H" + (c + 48) + "M" + (c - 48) + " " + (cy + 24) + "H" + (c + 48)} className="fio-art-accent" />

        {/* 冻结闸：横贯币面，终止于币面之外的冻结开关。
            开关原先在 cx=620，正好压在外环 r=230 上，FREEZE 标签也被
            外环与刻度环横穿；闸线还越过菱形多出 44 单位。整体外移到 676。 */}
        <Path d={"M120 " + cy + "H660"} className="fio-art-line-soft" />
        <Diamond cx={676} cy={cy} r={16} className="fio-art-surface-line" />
        <Node x={676} y={cy} r={3} tone="warn" halo pulse />
        <Label x={676} y={cy - 28} anchor="middle" className="fio-art-text-warn">FREEZE</Label>

        {/* 储备证明 */}
        {[0, 1, 2].map((i) => (
          <g key={i}>
            <Bar x={150} y={600 + i * 34} width={500} height={24} className="fio-art-surface-line" />
            <circle className="fio-art-node-accent" cx={168} cy={612 + i * 34} r={2.4} />
            <Label x={184} y={617 + i * 34} className="fio-art-text-dim">{"ATTESTATION 0" + (i + 1)}</Label>
            <Label x={634} y={617 + i * 34} anchor="end" className="fio-art-text-ok">{"100%"}</Label>
          </g>
        ))}
      </Frame>
    </Scene>
  );
}

function UseCaseRwa() {
  return (
    <Scene viewBox={PORTRAIT} tone="ink" className="editorial-art">
      <Frame width={PW} height={PH} title="RWA TOKENIZATION" meta="WHITELIST · TRANSFER">
        <Doc x={110} y={200} w={220} h={330} lines={7} />
        <Label x={220} y={186} anchor="middle" className="fio-art-text-dim">DEED</Label>

        {/* 白名单闸门 */}
        <Path d="M430 170V560" className="fio-art-accent" />
        <Diamond cx={430} cy={365} r={30} className="fio-art-surface-line" />
        <Diamond cx={430} cy={365} r={17} className="fio-art-accent-soft" />
        <Node x={430} y={365} r={3} tone="accent" />
        <Label x={430} y={142} anchor="middle" className="fio-art-text-accent">WHITELIST GATE</Label>
        {[0, 1, 2].map((i) => (
          <g key={i}>
            <Bar x={386} y={440 + i * 40} width={88} height={28} className="fio-art-surface-line" />
            <Check x={404} y={455 + i * 40} s={6} />
            {/* 白名单闸线在 x=430，标签原先从 424 起笔，线正好贴住「K」的左缘。
                右移到线的另一侧（444），与线留 14 单位。 */}
            <Label x={444} y={459 + i * 40} className="fio-art-text-dim">{"K" + (i + 1)}</Label>
          </g>
        ))}

        {/* 通过闸门的转移 */}
        <Path d="M330 365H400" className="fio-art-accent-soft" />
        <Packet d="M330 365H400" speed="fast" />
        <Path d="M460 365H540" className="fio-art-accent-soft" />
        <Packet d="M460 365H540" speed="normal" delay={1} />

        {/* 资产代币 */}
        <circle className="fio-art-surface-line" cx={620} cy={365} r={84} />
        <Rings cx={620} cy={365} radii={[62]} className="fio-art-accent-soft" />
        <Ticks cx={620} cy={365} r={84} count={36} len={4} majorEvery={6} majorLen={9} />
        <Hex cx={620} cy={365} r={30} className="fio-art-surface-line" />
        <Node x={620} y={365} r={4} tone="accent" halo pulse />
        <Label x={620} y={480} anchor="middle" className="fio-art-text">TOKEN</Label>
        <Label x={42} y={PH - 42} className="fio-art-text-dim">EVERY TRANSFER CHECKS INVESTOR + JURISDICTION</Label>
      </Frame>
    </Scene>
  );
}

function UseCaseSmartWallet() {
  const c = 400;
  const cy = 320;
  const checks: Array<[number, number]> = [polar(c, cy, 260, 40), polar(c, cy, 260, 160), polar(c, cy, 260, 280)];
  return (
    <Scene viewBox={PORTRAIT} tone="ink" className="editorial-art">
      <Frame width={PW} height={PH} title="SMART WALLET" meta="POLICY BOUNDS">
        <Rings cx={c} cy={cy} radii={[260]} className="fio-art-dash-fine" />
        <Rings cx={c} cy={cy} radii={[210]} className="fio-art-line-soft" />
        <Ticks cx={c} cy={cy} r={260} count={72} len={5} majorEvery={6} majorLen={13} />
        {checks.map(([x, y], i) => (
          <g key={i}>
            <Node x={x} y={y} r={5} tone="ok" halo />
            <Check x={x} y={y} s={5} className="fio-art-ok" />
          </g>
        ))}
        {/* 钱包本体：256×200 直角矩形。全站只剩方与圆两种形状，圆角矩形
            是第三种，改为直角后与页面上的仪器面板同族。包围盒与原圆角
            版本一致（x c-148…c+108，y cy-100…cy+100），右侧卡口与内部
            线条的落点都不用动。 */}
        <path className="fio-art-surface-line" d={"M" + (c - 148) + " " + (cy - 100) + "h256v200h-256z"} />
        <Path d={"M" + (c + 108) + " " + (cy - 24) + "h58v48h-58"} className="fio-art-accent" />
        <Node x={c + 136} y={cy} r={5} tone="accent" />
        <Path d={"M" + (c - 96) + " " + (cy - 44) + "h120M" + (c - 96) + " " + (cy - 16) + "h76M" + (c - 96) + " " + (cy + 12) + "h96"} className="fio-art-line-soft" />
        <Hex cx={c - 60} cy={cy + 54} r={20} className="fio-art-accent-soft" />
        <Node x={c - 60} y={cy + 54} r={3} tone="accent" />

        {/* 隔离通道：通道线终止于隔离箱左缘（原先伸到 660，横穿
            QUARANTINE 的前三个字母）。箱宽 110→130→168：桌面 15 单位字框
            约 101 单位，窄屏 24 单位字框约 139 单位，两种字号下两侧都留
            14 单位左右；箱体中心保持 675，标注锚点不动。 */}
        <Path d={"M" + c + " " + (cy + 118) + "V" + (cy + 200) + "H591"} className="fio-art-warn" />
        <Packet d={"M" + c + " " + (cy + 118) + "V" + (cy + 200) + "H591"} speed="slow" />
        <Bar x={591} y={cy + 176} width={168} height={48} className="fio-art-wash-warn" />
        <Path d={"M591 " + (cy + 176) + "h168v48h-168z"} className="fio-art-warn" />
        <Label x={675} y={cy + 205} anchor="middle" className="fio-art-text-warn">QUARANTINE</Label>
        <Label x={42} y={PH - 42} className="fio-art-text-dim">PRE-EXECUTION SCREENING · DETERMINISTIC BOUNDS</Label>
      </Frame>
    </Scene>
  );
}

/* ── 横版 ───────────────────────────────────────────────────────── */

function TravelRule() {
  const cy = 235;
  const path = "M210 " + cy + "H590";
  return (
    <Scene viewBox={LANDSCAPE} tone="ink" className="editorial-art">
      <Frame width={LW} height={LH} title="TRAVEL RULE" meta="ON-CHAIN MESSAGING">
        {/* 两端钱包：150×110 直角矩形（原先是 10 单位圆角）。包围盒不变
            （x 70…220 / 580…730），节点与连线落点都不用动。 */}
        <path className="fio-art-surface-line" d={"M70 " + (cy - 55) + "h150v110h-150z"} />
        <path className="fio-art-surface-line" d={"M580 " + (cy - 55) + "h150v110h-150z"} />
        <Node x={145} y={cy} r={4} tone="node" />
        <Node x={655} y={cy} r={4} tone="node" />
        <Label x={145} y={cy + 84} anchor="middle" className="fio-art-text-dim">ORIGINATOR</Label>
        <Label x={655} y={cy + 84} anchor="middle" className="fio-art-text-dim">BENEFICIARY</Label>

        {/* 报文通道 + 合规检查点 */}
        <Path d={path} className="fio-art-line" />
        <Packet d={path} speed="fast" />
        <Diamond cx={400} cy={cy} r={26} className="fio-art-surface-line" />
        <Diamond cx={400} cy={cy} r={14} className="fio-art-accent-soft" />
        <Node x={400} y={cy} r={3} tone="accent" halo pulse />
        {/* 标签原先在 cy-44，正好压在「REQUIRED DATA → 检查点」的连接线上。
            移到菱形下方。 */}
        <Label x={400} y={cy + 50} anchor="middle" className="fio-art-text-accent">CHECKPOINT</Label>

        {/* 随行报文 */}
        <path className="fio-art-surface-line" d={"M330 " + (cy - 118) + "h140v52h-140z"} />
        <Path d={"M346 " + (cy - 100) + "h108M346 " + (cy - 84) + "h72"} className="fio-art-line-soft" />
        <Path d={"M400 " + (cy - 66) + "V" + (cy - 26)} className="fio-art-accent-soft" />
        <Label x={400} y={cy - 130} anchor="middle" className="fio-art-text-dim">REQUIRED DATA</Label>
        <Label x={42} y={LH - 34} className="fio-art-text-dim">ORIGINATOR · BENEFICIARY · ACCOUNT · AMOUNT</Label>
      </Frame>
    </Scene>
  );
}

function OfacScreening() {
  const rows = [0, 1, 2, 3, 4, 5];
  const txs: Array<{ x: number; hit: boolean }> = [
    { x: 420, hit: false }, { x: 500, hit: false }, { x: 580, hit: true },
    { x: 660, hit: false }, { x: 730, hit: false },
  ];
  return (
    <Scene viewBox={LANDSCAPE} tone="ink" className="editorial-art">
      <Frame width={LW} height={LH} title="SANCTIONS SCREENING" meta="OFAC SDN · SYNCED">
        {/* 名单 */}
        {rows.map((i) => (
          <g key={i}>
            <Bar x={60} y={110 + i * 44} width={230} height={30} className={i === 2 ? "fio-art-wash-warn" : "fio-art-surface-line"} />
            <circle className={i === 2 ? "fio-art-node-warn" : "fio-art-node-dim"} cx={78} cy={125 + i * 44} r={2.6} />
            <Label x={94} y={130 + i * 44} className={i === 2 ? "fio-art-text-warn" : "fio-art-text-dim"}>{"SDN-" + (1400 + i * 37)}</Label>
          </g>
        ))}

        {/* 扫描栅 */}
        <Path d="M330 96V390" className="fio-art-accent" />
        <Label x={330} y={84} anchor="middle" className="fio-art-text-accent">SCREEN</Label>

        {/* 交易流 */}
        <Path d="M380 243H760" className="fio-art-line" />
        <Packet d="M380 243H760" speed="normal" />
        {txs.map((tx) => (
          <Node key={tx.x} x={tx.x} y={243} r={tx.hit ? 5 : 3.4} tone={tx.hit ? "warn" : "node"} halo={tx.hit} pulse={tx.hit} />
        ))}
        {/* 命中连线 */}
        <Path d="M580 243L290 198" className="fio-art-warn" />
        <Label x={580} y={286} anchor="middle" className="fio-art-text-warn">MATCH</Label>
        <Label x={42} y={LH - 34} className="fio-art-text-dim">EVERY TRANSACTION SCREENED BEFORE EXECUTION</Label>
      </Frame>
    </Scene>
  );
}

function HongKongLicense() {
  const bars = [0.42, 0.55, 0.68, 0.82, 1];
  return (
    <Scene viewBox={LANDSCAPE} tone="ink" className="editorial-art">
      <Frame width={LW} height={LH} title="LICENSING" meta="HK STABLECOIN ORDINANCE">
        <Doc x={70} y={96} w={250} h={280} lines={7} />
        <Rings cx={262} cy={322} radii={[38, 28]} className="fio-art-accent-soft" />
        <Check x={262} y={324} s={11} />
        <Label x={195} y={84} anchor="middle" className="fio-art-text-dim">LICENSE</Label>

        {/* 储备金 */}
        <Path d="M400 380H760" className="fio-art-line" />
        {bars.map((value, i) => {
          const height = 220 * value;
          const x = 420 + i * 68;
          return (
            <g key={i}>
              <Bar x={x} y={380 - height} width={44} height={height} className={i === bars.length - 1 ? "fio-art-wash-2" : "fio-art-surface-line"} />
              {i === bars.length - 1 ? <Path d={"M" + x + " " + (380 - height) + "h44v" + height + "h-44z"} className="fio-art-accent" /> : null}
              <Label x={x + 22} y={398} anchor="middle" className="fio-art-text-dim">{"Q" + (i + 1)}</Label>
            </g>
          );
        })}
        <Path d="M400 160H760" className="fio-art-dash-fine" />
        <Label x={760} y={150} anchor="end" className="fio-art-text-accent">RESERVE 100%</Label>
        <Label x={42} y={LH - 34} className="fio-art-text-dim">DAILY SANCTIONS SYNC · AUDIT-READY EVIDENCE</Label>
      </Frame>
    </Scene>
  );
}

function MicaCompliance() {
  const stars = Array.from({ length: 12 }, (_, i) => polar(200, 235, 118, i * 30));
  const items = ["WHITE PAPER", "RESERVE ATTESTATION", "REDEMPTION RIGHTS", "CONFLICT OF INTEREST"];
  return (
    <Scene viewBox={LANDSCAPE} tone="ink" className="editorial-art">
      <Frame width={LW} height={LH} title="MiCA ALIGNMENT" meta="EU · STABLECOIN">
        <Rings cx={200} cy={235} radii={[150, 96]} className="fio-art-line-soft" />
        {stars.map(([x, y], i) => (
          <Diamond key={i} cx={x} cy={y} r={11} className="fio-art-accent-soft" />
        ))}
        <Hex cx={200} cy={235} r={52} className="fio-art-surface-line" />
        <Path d={"M200 " + (235 - 24) + "V" + (235 + 24) + "M" + (200 - 18) + " " + (235 - 8) + "H" + (200 + 18) + "M" + (200 - 18) + " " + (235 + 8) + "H" + (200 + 18)} className="fio-art-accent" />

        {items.map((item, i) => (
          <g key={item}>
            <Bar x={420} y={120 + i * 62} width={330} height={44} className="fio-art-surface-line" />
            <circle className="fio-art-node-accent" cx={448} cy={142 + i * 62} r={3} />
            <Check x={448} y={143 + i * 62} s={6} />
            <Label x={470} y={147 + i * 62} className="fio-art-text">{item}</Label>
          </g>
        ))}
        <Label x={42} y={LH - 34} className="fio-art-text-dim">ISSUER OBLIGATIONS · CONTINUOUS EVIDENCE</Label>
      </Frame>
    </Scene>
  );
}

function WhyOnChain() {
  const fuzzy: Array<[number, number]> = [[70, 130], [130, 190], [90, 260], [160, 300], [120, 360], [200, 150], [210, 250]];
  const blocks = [0, 1, 2, 3];
  return (
    <Scene viewBox={LANDSCAPE} tone="ink" className="editorial-art">
      <Frame width={LW} height={LH} title="WHY ON-CHAIN" meta="OFF-CHAIN → ON-CHAIN">
        {/* 链下：不确定的散点 */}
        {fuzzy.map(([x, y], i) => (
          <Node key={i} x={x} y={y} r={3} tone="dim" />
        ))}
        <Path d="M70 130L130 190L90 260L160 300L120 360M200 150L130 190M210 250L160 300" className="fio-art-dash" />
        <Label x={140} y={96} anchor="middle" className="fio-art-text-dim">OFF-CHAIN · TRUST ME</Label>

        {/* 桥接闸 */}
        <Path d="M300 90V390" className="fio-art-accent" />
        <Diamond cx={300} cy={235} r={24} className="fio-art-surface-line" />
        <Node x={300} y={235} r={3} tone="accent" halo pulse />
        <Path d="M230 235H276" className="fio-art-accent-soft" />
        <Packet d="M230 235H276" speed="fast" />
        <Path d="M324 235H370" className="fio-art-accent-soft" />
        <Packet d="M324 235H370" speed="normal" delay={1} />

        {/* 链上：确定的区块序列 */}
        <Path d="M380 235H740" className="fio-art-line" />
        {blocks.map((i) => {
          const x = 400 + i * 92;
          return (
            <g key={i}>
              <Bar x={x} y={205} width={68} height={60} className="fio-art-surface-line" />
              <Check x={x + 34} y={236} s={8} />
              <Label x={x + 34} y={292} anchor="middle" className="fio-art-text-dim">{"#" + (18 + i)}</Label>
            </g>
          );
        })}
        <Label x={560} y={96} anchor="middle" className="fio-art-text-accent">ON-CHAIN · VERIFY ME</Label>
        <Label x={42} y={LH - 34} className="fio-art-text-dim">DETERMINISTIC EXECUTION · INDEPENDENTLY VERIFIABLE</Label>
      </Frame>
    </Scene>
  );
}

function ScenarioStablecoin() {
  const cy = 200;
  const gates = [180, 320, 460];
  const main = "M60 " + cy + "H560";
  const quarantine = "M320 " + cy + "C360 " + cy + " 350 340 420 340";
  return (
    <Scene viewBox={LANDSCAPE} tone="ink" className="editorial-art">
      <Frame width={LW} height={LH} title="STABLECOIN SCENARIO" meta="SCREEN · FREEZE · SETTLE">
        <Path d={main} className="fio-art-line" />
        <Packet d={main} speed="fast" />
        {gates.map((x, i) => (
          <g key={x}>
            <Path d={"M" + x + " " + (cy - 52) + "V" + (cy + 52)} className="fio-art-line-soft" />
            <Diamond cx={x} cy={cy} r={18} className="fio-art-surface-line" />
            <Node x={x} y={cy} r={2.6} tone="accent" />
            <Label x={x} y={cy - 64} anchor="middle" className="fio-art-text-dim">{["SCREEN", "LIMIT", "SETTLE"][i]}</Label>
          </g>
        ))}
        <Node x={720} y={cy} r={5} tone="ok" halo pulse />
        <Path d={"M560 " + cy + "H720"} className="fio-art-ok" />
        <Label x={720} y={cy - 24} anchor="middle" className="fio-art-text-ok">CLEARED</Label>

        <Path d={quarantine} className="fio-art-warn" />
        <Packet d={quarantine} speed="slow" delay={2} />
        <Bar x={420} y={312} width={220} height={56} className="fio-art-wash-warn" />
        <Path d={"M420 312h220v56h-220z"} className="fio-art-warn" />
        <Label x={530} y={345} anchor="middle" className="fio-art-text-warn">FROZEN · QUARANTINED</Label>
        <Label x={42} y={LH - 34} className="fio-art-text-dim">EMBEDDED AML · FREEZE CONTROLS · RESERVE ATTESTATION</Label>
      </Frame>
    </Scene>
  );
}

function ScenarioRwa() {
  const investors: Array<[number, number]> = [[90, 140], [90, 235], [90, 330]];
  return (
    <Scene viewBox={LANDSCAPE} tone="ink" className="editorial-art">
      <Frame width={LW} height={LH} title="RWA SCENARIO" meta="WHITELIST · ACCREDITATION">
        {investors.map(([x, y], i) => (
          <g key={i}>
            <Hex cx={x} cy={y} r={22} className="fio-art-surface-line" />
            <Node x={x} y={y} r={3} tone="node" />
            <Label x={x} y={y + 44} anchor="middle" className="fio-art-text-dim">{"INV " + (i + 1)}</Label>
            <Path d={"M" + (x + 24) + " " + y + "H250"} className="fio-art-line-soft" />
          </g>
        ))}

        {/* 白名单矩阵 */}
        <Path d="M250 90V380" className="fio-art-accent" />
        <Diamond cx={250} cy={235} r={26} className="fio-art-surface-line" />
        <Node x={250} y={235} r={3} tone="accent" halo pulse />
        <Label x={250} y={76} anchor="middle" className="fio-art-text-accent">WHITELIST</Label>
        {[0, 1, 2].map((row) =>
          [0, 1, 2].map((col) => (
            <Bar key={row + "-" + col} x={310 + col * 46} y={130 + row * 46} width={36} height={36} className={(row + col) % 3 === 0 ? "fio-art-wash-2" : "fio-art-surface-line"} />
          )),
        )}
        <Label x={380} y={118} anchor="middle" className="fio-art-text-dim">ACCREDITATION</Label>

        <Path d="M470 235H560" className="fio-art-accent-soft" />
        <Packet d="M470 235H560" speed="normal" />
        <circle className="fio-art-surface-line" cx={650} cy={235} r={78} />
        <Rings cx={650} cy={235} radii={[56]} className="fio-art-accent-soft" />
        <Ticks cx={650} cy={235} r={78} count={36} len={4} majorEvery={6} majorLen={9} />
        <Hex cx={650} cy={235} r={26} className="fio-art-surface-line" />
        <Node x={650} y={235} r={4} tone="accent" halo pulse />
        <Label x={650} y={342} anchor="middle" className="fio-art-text">ASSET TOKEN</Label>
        <Label x={42} y={LH - 34} className="fio-art-text-dim">COMPLIANCE ENCODED INTO THE ASSET ITSELF</Label>
      </Frame>
    </Scene>
  );
}

function ScenarioWallet() {
  const c = 400;
  const cy = 215;
  /* offset：标注中心到本环的径向距离。水平排布时字宽会横跨相邻两环，
     所以改成沿切线排布；offset 按各环间隙分别取，保证字框离本环与
     下一环都至少 7 单位。 */
  const rings = [
    { r: 150, label: "TX LIMIT", deg: 20, offset: 28 },
    { r: 112, label: "DAILY CAP", deg: 200, offset: 15.5 },
    { r: 74, label: "TIMELOCK", deg: 110, offset: 15.5 },
  ];
  return (
    <Scene viewBox={LANDSCAPE} tone="ink" className="editorial-art">
      <Frame width={LW} height={LH} title="WALLET SCENARIO" meta="AGENT BOUNDS">
        {rings.map((ring) => {
          const [x, y] = polar(c, cy, ring.r + ring.offset, ring.deg);
          /* 下半圈倒转 180°，否则字是倒的。 */
          const rotate = ring.deg > 90 && ring.deg < 270 ? ring.deg - 180 : ring.deg;
          return (
            <g key={ring.label}>
              <Rings cx={c} cy={cy} radii={[ring.r]} className="fio-art-line-soft" />
              <Label x={x} y={y} anchor="middle" className="fio-art-text-dim" rotate={rotate}>{ring.label}</Label>
            </g>
          );
        })}
        <Ticks cx={c} cy={cy} r={150} count={72} len={4} majorEvery={6} majorLen={10} />
        <g className="fio-art-orbit-sweep">
          <Path d={"M" + c + " " + (cy - 150) + "A150 150 0 0 1 " + (c + 106).toFixed(1) + " " + (cy - 106).toFixed(1)} className="fio-art-accent" />
        </g>
        <Hex cx={c} cy={cy} r={34} className="fio-art-surface-line" />
        <Node x={c} y={cy} r={4} tone="accent" halo pulse />
        <Label x={c} y={cy + 58} anchor="middle" className="fio-art-text">AGENT</Label>

        {/* 越界交易被拦在边界外 */}
        {/* REJECTED 原先在 (700, cy-156)，与右上角 meta「AGENT BOUNDS」
            （653–758, y 41–57）重叠 44×9 单位。整组下移并把标签放到节点左侧。 */}
        <Path d={"M620 " + (cy - 90) + "L690 " + (cy - 118)} className="fio-art-warn" />
        <Node x={690} y={cy - 118} r={4} tone="warn" halo />
        <Label x={664} y={cy - 120} anchor="end" className="fio-art-text-warn">REJECTED</Label>
        <Path d={"M180 " + (cy + 90) + "L110 " + (cy + 150)} className="fio-art-ok" />
        <Node x={110} y={cy + 150} r={4} tone="ok" halo />
        <Label x={100} y={cy + 156} anchor="end" className="fio-art-text-ok">EXECUTED</Label>
        <Label x={42} y={LH - 34} className="fio-art-text-dim">PRE-EXECUTION SCREENING · FULL AGENT AUDIT TRAIL</Label>
      </Frame>
    </Scene>
  );
}

/* ── 分发 ───────────────────────────────────────────────────────── */

const SCENES: Record<string, () => ReactNode> = {
  "about-trust": AboutTrust,
  "security-review": SecurityReview,
  "use-case-stablecoin": UseCaseStablecoin,
  "use-case-rwa": UseCaseRwa,
  "use-case-smart-wallet": UseCaseSmartWallet,
  "travel-rule-on-chain": TravelRule,
  "ofac-sanctions-screening-blockchain": OfacScreening,
  "hong-kong-stablecoin-license": HongKongLicense,
  "mica-stablecoin-compliance": MicaCompliance,
  "why-on-chain-compliance": WhyOnChain,
  "scenario-stablecoin-controls": ScenarioStablecoin,
  "scenario-rwa-controls": ScenarioRwa,
  "scenario-wallet-controls": ScenarioWallet,
};

export const EDITORIAL_SLUGS = Object.keys(SCENES);

export function EditorialArt({ slug }: { slug: string }) {
  const Art = SCENES[slug];
  return Art ? <Art /> : null;
}
