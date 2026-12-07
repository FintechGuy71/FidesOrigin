import { Arc, Brackets, Cross, Node, Orbit, Rings, Scene, Ticks, polar } from "./primitives";

/* ═══════════════════════════════════════════════════════════════════
   HERO FIELD — 首页 Hero 的仪器场
   ═══════════════════════════════════════════════════════════════════
   画在 canvas 粒子地球「之上」的仪器层：刻度环、轨道、准星、定位角标与
   读数。两者共用同一个正方形容器与同一个圆心（viewBox 中心 = 容器中心
   = 地球中心），因此环与地球严格同心。

   地球半径 = 容器边长 × 0.39，在 1000 单位的 viewBox 里即 390。
   轨道上的观测点坐标由椭圆参数方程 + 旋转矩阵实算得出，不是手摆的。
   ═══════════════════════════════════════════════════════════════════ */

const C = 500;

export function HeroFieldArt() {
  const degreeLabels = [0, 90, 180, 270];
  return (
    <Scene viewBox="0 0 1000 1000" tone="ink" className="hero-field-art">
      {/* 地球内部的虚线纬圈：极淡，只为给粒子球一个「被测量」的参照 */}
      <Rings cx={C} cy={C} radii={[300, 200, 110]} className="fio-art-dash-fine" />

      {/* 外圈：虚线基准环 + 180 等分刻度（每 30° 加长）+ 实线外环 */}
      <Rings cx={C} cy={C} radii={[430]} className="fio-art-dash-fine" />
      {/* 刻度外缘收到 442、外环放到 478，中间留出 36 单位的环形带 ——
          四个方位读数（字框高 20.4）就排在这条带里，不再压任何环线。 */}
      <Ticks cx={C} cy={C} r={430} count={180} len={5} majorEvery={15} majorLen={12} />
      <Rings cx={C} cy={C} radii={[478]} className="fio-art-line-soft" />

      {/* 缓慢旋转的扫描弧：给静态刻度环一个「正在读数」的状态 */}
      <g className="fio-art-orbit-fast">
        <Arc cx={C} cy={C} r={478} from={0} to={34} className="fio-art-accent" />
        <Arc cx={C} cy={C} r={430} from={0} to={34} className="fio-art-accent-soft" />
      </g>
      <g className="fio-art-orbit-rev">
        <Arc cx={C} cy={C} r={478} from={180} to={208} className="fio-art-accent-soft" />
      </g>

      {/* 方位读数：0°/180° 水平排布；90°/270° 沿切线竖排 —— 水平排布时
          字宽 46.9 单位会横跨刻度环（442）与外环（478）。 */}
      {degreeLabels.map((deg) => {
        const [x, y] = polar(C, C, 460, deg);
        const rotate = deg === 90 ? 90 : deg === 270 ? -90 : 0;
        return (
          <text
            key={deg}
            className="fio-art-text-dim"
            x={x}
            y={y}
            textAnchor="middle"
            dominantBaseline="middle"
            {...(rotate ? { transform: "rotate(" + rotate + " " + x + " " + y + ")" } : {})}
          >
            {String(deg).padStart(3, "0")}°
          </text>
        );
      })}

      {/* 两条倾斜轨道 + 轨道上的观测点 */}
      <Orbit cx={C} cy={C} rx={455} ry={140} rotate={-18} />
      <Orbit cx={C} cy={C} rx={455} ry={140} rotate={24} className="fio-art-dash-fine" />
      <Node x={921} y={414} r={3} tone="accent" halo pulse />
      <Node x={129} y={282} r={2.5} tone="accent" />
      <Node x={108} y={678} r={2.5} tone="dim" />

      {/* 准星：只画在地球之外，中心留空。臂在读数带前收住（442），带外
          再留一小段索引标记（484–496）—— 原来一条臂直贯 490，正好从
          000°/090°/180°/270° 四个读数中间穿过。 */}
      <Cross cx={C} cy={C} r={442} gap={330} className="fio-art-line-soft" />
      <Cross cx={C} cy={C} r={496} gap={484} className="fio-art-line-soft" />

      {/* 四角定位标记。角上的文字读数由 OriginField 的 HTML 承担 ——
          那里是本地化文案，也能在窄屏下保持可读字号。 */}
      <Brackets x={24} y={24} width={952} height={952} len={24} />
    </Scene>
  );
}

/* ═══════════════════════════════════════════════════════════════════
   HERO BACKDROP — 整个 Hero 区块的底图
   ═══════════════════════════════════════════════════════════════════
   极淡的大尺度网格 + 贯穿版心的地平线 + 交点十字。它不表达任何数据，
   只负责把「一块深色背景」变成「一张有结构的图纸」。
   ═══════════════════════════════════════════════════════════════════ */

export function HeroBackdrop() {
  const columns = [200, 500, 800, 1100, 1400];
  const rows = [225, 450, 675];
  return (
    <Scene viewBox="0 0 1600 900" tone="ink" className="hero-backdrop" fit="slice">
      <g className="fio-art-grid">
        {Array.from({ length: 15 }, (_, i) => (i + 1) * 100).map((x) => (
          <line key={"v" + x} x1={x} y1={0} x2={x} y2={900} />
        ))}
        {Array.from({ length: 8 }, (_, i) => (i + 1) * 100).map((y) => (
          <line key={"h" + y} x1={0} y1={y} x2={1600} y2={y} />
        ))}
      </g>
      <line className="fio-art-line-soft" x1={0} y1={675} x2={1600} y2={675} />
      {columns.flatMap((x) =>
        rows.map((y) => (
          <path
            key={x + "-" + y}
            className="fio-art-accent-soft"
            d={"M" + (x - 6) + " " + y + "H" + (x + 6) + "M" + x + " " + (y - 6) + "V" + (y + 6)}
          />
        )),
      )}
    </Scene>
  );
}
