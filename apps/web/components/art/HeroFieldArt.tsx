import { siteMetrics } from "@/i18n/metrics.generated";
import { Arc, Brackets, Cross, Label, Node, Orbit, Rings, Scene, Ticks, polar } from "./primitives";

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
      {/* 地球内部的虚线纬圈 + 每 30° 一条经线：给粒子球一个「被测量」的参照。
          球面原本只有三圈虚线，粒子之间大片空着；经线补上之后整块球面读作雷达盘。 */}
      <Rings cx={C} cy={C} radii={[300, 200, 110]} className="fio-art-link" />
      <path
        className="fio-art-link"
        d={Array.from({ length: 12 }, (_, i) => {
          const [x1, y1] = polar(C, C, 70, i * 30);
          const [x2, y2] = polar(C, C, 390, i * 30);
          return "M" + x1.toFixed(1) + " " + y1.toFixed(1) + "L" + x2.toFixed(1) + " " + y2.toFixed(1);
        }).join("")}
      />

      {/* 外圈：虚线基准环 + 180 等分刻度（每 30° 加长）+ 实线外环 */}
      <Rings cx={C} cy={C} radii={[430]} className="fio-art-link" />
      {/* 刻度外缘收到 442、外环放到 478，中间留出 36 单位的环形带 ——
          四个方位读数（字框高 20.4）就排在这条带里，不再压任何环线。 */}
      <Ticks cx={C} cy={C} r={430} count={180} len={5} majorEvery={15} majorLen={12} className="fio-art-figure" />
      <Rings cx={C} cy={C} radii={[478]} className="fio-art-figure" />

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
      <Orbit cx={C} cy={C} rx={455} ry={140} rotate={-18} className="fio-art-figure" />
      <Orbit cx={C} cy={C} rx={455} ry={140} rotate={24} className="fio-art-link" />
      <Node x={921} y={414} r={3} tone="accent" halo pulse />
      <Node x={129} y={282} r={2.5} tone="accent" />
      <Node x={108} y={678} r={2.5} tone="dim" />

      {/* 准星：只画在地球之外，中心留空。臂在读数带前收住（442），带外
          再留一小段索引标记（482–490）—— 原来一条臂直贯 490，正好从
          000°/090°/180°/270° 四个读数中间穿过。索引标记原先伸到 496，
          离方框边缘只有 4 单位；角标读数带就贴在方框外侧，实测文字与
          标记只隔 2.2px，所以收到 490（离边缘 10 单位）。 */}
      <Cross cx={C} cy={C} r={442} gap={330} className="fio-art-link" />
      <Cross cx={C} cy={C} r={490} gap={482} className="fio-art-link" />

      {/* 四角定位标记 + 角上读数。角标内侧原本是空的：外环 478、角点在 672，
          四个角各留出一块三角空白。读数填进去，仪器场才是一张「满」的图。
          四个读数必须都是可核对的：链身份来自 deployments.json，情报记录数与链上
          档案数来自 metrics.generated.ts（构建期拉取的真实值），FIELD 1000 UNITS
          是本图自己的坐标系。此前这里印着编造的区块高度、经纬度与冻结的同步时间。 */}
      <Brackets x={24} y={24} width={952} height={952} len={24} className="fio-art-figure" />
      <Label x={72} y={92} className="fio-art-text-dim">SEPOLIA</Label>
      <Label x={72} y={116} className="fio-art-text-dim">CHAIN 11155111</Label>
      <Label x={928} y={92} anchor="end" className="fio-art-text-dim">RECORDS</Label>
      <Label x={928} y={116} anchor="end" className="fio-art-text-dim">{siteMetrics.riskAddresses}</Label>
      <Label x={72} y={908} className="fio-art-text-dim">PROFILES</Label>
      <Label x={72} y={932} className="fio-art-text-dim">{siteMetrics.onchainProfiles}</Label>
      <Label x={928} y={908} anchor="end" className="fio-art-text-dim">FIELD</Label>
      <Label x={928} y={932} anchor="end" className="fio-art-text-dim">1000 UNITS</Label>
    </Scene>
  );
}

/* ═══════════════════════════════════════════════════════════════════
   HERO BACKDROP — 整个 Hero 区块的底图
   ═══════════════════════════════════════════════════════════════════
   极淡的大尺度网格 + 贯穿版心的地平线。它不表达任何数据，只负责把
   「一块深色背景」变成「一张有结构的图纸」。

   曾经还有一层 5×3 的交点十字。底图用 fit="slice" 把 1600×900 的 viewBox
   铺进任意宽高的容器，列位置随视口漂移 —— 实测 1024 / 1440 / 1920 下各有
   一个十字落在左栏主标题的包围盒内（标题 x 分别是 33–478 / 62–676 /
   312–916，十字在 100 / 284 / 523），十字贴在标题字形上。底纹是装饰，不能
   压正文，所以整层去掉，只留网格与地平线。
   ═══════════════════════════════════════════════════════════════════ */

export function HeroBackdrop() {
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
    </Scene>
  );
}
