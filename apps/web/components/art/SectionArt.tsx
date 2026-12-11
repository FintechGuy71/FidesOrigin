import { Diamond, Hex, Node, Path, Rings, Scene, Ticks } from "./primitives";

/* ═══════════════════════════════════════════════════════════════════
   SECTION ART — 首页区块级插画：流程节点、验证印章、客群徽章
   ═══════════════════════════════════════════════════════════════════ */

/* ── 流程节点 ─────────────────────────────────────────────────────
   每个节点一张 64×64 的小图，由 CSS 负责排成四列并画出连接线 ——
   不用一张大 SVG 铺满整行，因为那需要 preserveAspectRatio="none"，
   会把圆压成椭圆。 */
export function FlowNodeArt({ index }: { index: number }) {
  /* viewBox 从 64 改到 72：原先外圈刻度 r=28 + majorLen 6 = 34，
     在 64 单位的画布里是 32±34，四边都被视口裁掉一圈。 */
  const c = 36;
  return (
    <Scene viewBox="0 0 72 72" tone="ink" className="flow-node-art">
      <Rings cx={c} cy={c} radii={[30]} className="fio-art-line-soft" />
      <Rings cx={c} cy={c} radii={[22]} className="fio-art-accent-soft" />
      <Ticks cx={c} cy={c} r={29} count={36} len={3} majorEvery={9} majorLen={6} />
      {/* 每个节点一个不同的几何记号，暗示四段不同职责。
          四个记号统一用 fio-art-accent：原先 02 / 03 用 -soft（50% 透明度），
          一排四个节点里有两个比另两个淡，重量不一致。
          中心不再放脉冲节点 —— 它的光环半径是节点半径的 4.2 倍，
          会把整个记号罩住，这正是 02 / 03 看起来发灰的原因。 */}
      {index === 0 ? <Path d="M22 50L36 22L50 50" className="fio-art-accent" /> : null}
      {index === 1 ? <Diamond cx={c} cy={c} r={14} className="fio-art-accent" /> : null}
      {index === 2 ? <Hex cx={c} cy={c} r={14} className="fio-art-accent" /> : null}
      {index === 3 ? <Path d="M20 36H52M44 27L52 36L44 45" className="fio-art-accent" /> : null}
    </Scene>
  );
}

/* ── 验证印章 ─────────────────────────────────────────────────────
   外圈文字沿圆形路径排布并缓慢旋转；内层是六边形 + 对勾。
   id 必须由调用方给出 —— 同一页面出现两枚印章时路径 id 不能重复。 */
export function SealArt({ id = "fio-seal", text = "FIDESORIGIN · SEPOLIA VERIFIED DEPLOYMENT · " }: { id?: string; text?: string }) {
  const c = 120;
  const pathId = id + "-path";
  const arcId = id + "-arc";
  return (
    <Scene viewBox="0 0 240 240" tone="ink" className="seal-art">
      <defs>
        <path id={pathId} d={"M" + c + " " + (c - 96) + "A96 96 0 1 1 " + (c - 0.01) + " " + (c - 96)} />
        <path id={arcId} d={"M" + c + " " + (c - 78) + "A78 78 0 1 1 " + (c - 0.01) + " " + (c - 78)} />
      </defs>

      <Rings cx={c} cy={c} radii={[112, 104]} className="fio-art-line-soft" />
      <Rings cx={c} cy={c} radii={[86]} className="fio-art-dash-fine" />
      <Ticks cx={c} cy={c} r={86} count={72} len={4} majorEvery={6} majorLen={9} />

      <g className="fio-art-spin">
        <text className="fio-art-text" letterSpacing="4.2">
          <textPath href={"#" + pathId} startOffset="0%">{text}</textPath>
        </text>
      </g>
      <text className="fio-art-text-dim" letterSpacing="3">
        <textPath href={"#" + arcId} startOffset="6%">FINAL STATE · READBACK · MERKLE</textPath>
      </text>

      <Hex cx={c} cy={c} r={44} className="fio-art-surface-line" />
      <Hex cx={c} cy={c} r={34} className="fio-art-accent-soft" />
      <Path d={"M" + (c - 16) + " " + (c + 2) + "L" + (c - 4) + " " + (c + 14) + "L" + (c + 18) + " " + (c - 12)} className="fio-art-accent" />
      <Node x={c} y={c - 44} r={2.6} tone="accent" />
    </Scene>
  );
}

/* ── 客群徽章 ───────────────────────────────────────────────────── */

/* 三枚徽记共用的外框：虚线基准环 r=52 + 48 等分刻度 r=44。
   此前只有 01 / 03 有刻度环，02 没有，三枚读不成一个家族。 */

export function StablecoinEmblem() {
  const c = 60;
  return (
    <Scene viewBox="0 0 120 120" tone="paper" className="segment-emblem">
      <Rings cx={c} cy={c} radii={[52]} className="fio-art-dash-fine" />
      <Ticks cx={c} cy={c} r={44} count={48} len={3} majorEvery={8} majorLen={7} />
      <circle className="fio-art-surface-line" cx={c} cy={c} r={38} />
      <Rings cx={c} cy={c} radii={[28]} className="fio-art-accent-soft" />
      {/* 币面：两道竖线 + 两横，抽象的货币记号。
          主体从 14×30 放大到 36×40 —— 徽记放大到 176px 后它才立得住。 */}
      <Path d="M50 40V80M70 40V80M42 52H78M42 68H78" className="fio-art-accent" />
      {/* 右下的冻结闸：稳定币最关键的一个动作，故意压在外框上 */}
      <path className="fio-art-wash-warn" d="M82 82h28v28h-28z" />
      <Path d="M82 82h28v28h-28z" className="fio-art-warn" />
      <Node x={96} y={96} r={3.4} tone="warn" />
    </Scene>
  );
}

export function RwaEmblem() {
  const c = 60;
  return (
    <Scene viewBox="0 0 120 120" tone="paper" className="segment-emblem">
      <Rings cx={c} cy={c} radii={[52]} className="fio-art-dash-fine" />
      <Ticks cx={c} cy={c} r={44} count={48} len={3} majorEvery={8} majorLen={7} />
      {/* 资产凭证：一张契约（x 20–68，给右侧闸门留出 4 单位间隙 ——
          原先契约右缘在 74、菱形左顶点在 73，两者其实已经重叠）。 */}
      <path className="fio-art-surface-line" d="M20 22h48v68h-48z" />
      <Path d="M30 40h28M30 56h28M30 72h18" className="fio-art-line-soft" />
      {/* 白名单闸门：转移必须先过这一关 */}
      <Path d="M84 26V94" className="fio-art-accent" />
      <Diamond cx={84} cy={c} r={12} className="fio-art-surface-line" />
      <Node x={84} y={c} r={3} tone="accent" />
      {/* 通过闸门的转移，终点正好落在外框上。
          光晕不能用 Node 的 halo：它的半径是 r × 4.2 = 14.3，112 + 14.3 = 126.3
          超出 120 的 viewBox，右侧被裁成一条直边。改用 r=7 的手写光晕，
          右缘落在 119，仍在框内。 */}
      <Path d="M96 60H112" className="fio-art-accent-soft" />
      <circle className="fio-art-halo-ok" cx={112} cy={c} r={7} />
      <Node x={112} y={c} r={3.4} tone="ok" />
    </Scene>
  );
}

export function AgentEmblem() {
  const c = 60;
  const satellites: Array<[number, number]> = [[c, c - 34], [c + 34, c], [c, c + 34], [c - 34, c]];
  return (
    <Scene viewBox="0 0 120 120" tone="paper" className="segment-emblem">
      <Rings cx={c} cy={c} radii={[52]} className="fio-art-dash-fine" />
      <Ticks cx={c} cy={c} r={44} count={48} len={3} majorEvery={8} majorLen={7} />
      {/* 策略边界：代理只能在环内行动 */}
      <Rings cx={c} cy={c} radii={[38]} className="fio-art-accent-soft" />
      {satellites.map(([x, y]) => (
        <Path key={x + "-" + y} d={"M" + c + " " + c + "L" + x + " " + y} className="fio-art-line-soft" />
      ))}
      {satellites.map(([x, y], index) => (
        <Node key={x + "-" + y} x={x} y={y} r={3.6} tone={index === 1 ? "warn" : "node"} halo={index === 1} />
      ))}
      <Hex cx={c} cy={c} r={17} className="fio-art-surface-line" />
      <Node x={c} y={c} r={4.2} tone="accent" pulse />
    </Scene>
  );
}
