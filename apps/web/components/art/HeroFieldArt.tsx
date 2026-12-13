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

/* 两个读数都来自 metrics.generated.ts 的同一次拉取，日期直接取自 generatedAt，
   不写死 —— 此前图上只有数字没有时间戳，读者无从判断 5,348 / 145 是哪一天的快照。 */
const snapshot = siteMetrics.generatedAt.slice(0, 10);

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

      {/* 外圈：基准环 + 120 等分刻度（每 30° 加长）+ 实线外环。
          刻度从 180 减到 120：线宽提到 2px 之后，180 等分在 0.64 倍缩放下
          间距只有 9.6px、占空比 21%，读起来是一圈实心带；120 等分回到 14% 占空比。
          基准环从 430 退到 414：它原本与刻度内端同半径，两条轨道椭圆穿过时
          会在同一点叠出三层（基环 40% + 轨道 50% + 刻度 50% = 11.843:1，
          比强调色 9.755:1 还亮）。分开之后每一处最多两层。 */}
      <Rings cx={C} cy={C} radii={[414]} className="fio-art-link" />
      {/* 刻度外缘收到 439、外环放到 478，中间留出 39 单位的环形带 ——
          四个方位读数就排在这条带里，两侧净空各 13 单位（8px）。 */}
      <Ticks cx={C} cy={C} r={430} count={120} len={4} majorEvery={10} majorLen={9} className="fio-art-figure" />
      <Rings cx={C} cy={C} radii={[478]} className="fio-art-figure" />

      {/* 缓慢旋转的扫描弧：给静态刻度环一个「正在读数」的状态 */}
      <g className="fio-art-orbit-fast">
        <Arc cx={C} cy={C} r={478} from={0} to={34} className="fio-art-accent" />
        <Arc cx={C} cy={C} r={414} from={0} to={34} className="fio-art-accent-soft" />
      </g>
      <g className="fio-art-orbit-rev">
        <Arc cx={C} cy={C} r={478} from={180} to={208} className="fio-art-accent-soft" />
      </g>

      {/* 方位读数：0°/180° 水平排布；90°/270° 沿切线竖排 —— 水平排布时
          字宽 46.9 单位会横跨刻度环（442）与外环（478）。 */}
      {degreeLabels.map((deg) => {
        const [x, y] = polar(C, C, 459, deg);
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
      {/* 两条轨道都用 link：轨道与刻度环（figure）相交时，figure×figure 会叠出
          10.09:1，高于强调色 9.755:1。倾角取 -16 / 24 而不是 -18 / 24：原倾角下
          轨道①正好穿过 210° 经线与 r=200 环的交点，三条 link 叠出 10.921:1；
          穷举 -32…-12 × 12…34 的全部整数倾角，只有 63 组零三层交点，-16/24 是
          离原值最近的一组（只差 2°）。 */}
      <Orbit cx={C} cy={C} rx={455} ry={140} rotate={-16} className="fio-art-link" />
      <Orbit cx={C} cy={C} rx={455} ry={140} rotate={24} className="fio-art-link" />
      {/* 观测点坐标由椭圆参数方程 + 旋转矩阵实算（轨道① 倾角 -16 下的 t=23° / t=150°，
          轨道② 倾角 24 下的 t=203°），不是手摆的。三点都落在基准环 414 与刻度环 430
          之间的 16 单位环形带里，不压任何一条线。 */}
      <Node x={917.7} y={437.2} r={3} tone="accent" halo pulse />
      <Node x={139.6} y={279.7} r={2.5} tone="accent" />
      <Node x={140.5} y={675.9} r={2.5} tone="dim" />

      {/* 准星：只画在地球之外，中心留空。臂从地球边缘（390）起、在读数带前收住
          （442），带外再留一小段索引标记（482–490）—— 原来一条臂直贯 490，正好从
          000°/090°/180°/270° 四个读数中间穿过。索引标记原先伸到 496，离方框边缘只有
          4 单位；角标读数带就贴在方框外侧，实测文字与标记只隔 2.2px，所以收到 490。
          臂的起点必须是 390：经线从 r=70 画到 390，臂若从 330 起，四条轴在 r 330–390
          重合，两条 40% 的线叠出 6.149:1，而 30° 处的单条经线只有 3.865:1 ——
          同一幅图里同一种线出现两种亮度。 */}
      <Cross cx={C} cy={C} r={422} gap={390} className="fio-art-link" />
      <Cross cx={C} cy={C} r={490} gap={482} className="fio-art-link" />

      {/* 四角定位标记 + 角上读数。角标内侧原本是空的：外环 478、角点在 672，
          四个角各留出一块三角空白。读数填进去，仪器场才是一张「满」的图。
          四个读数必须都是可核对的：链身份来自 deployments.json，情报记录数与链上
          档案数来自 metrics.generated.ts（构建期拉取的真实值），SNAPSHOT 是这两个
          数的拉取日期。此前这里印着编造的区块高度、经纬度与冻结的同步时间。 */}
      <Brackets x={24} y={24} width={952} height={952} len={24} className="fio-art-figure" />
      {/* 四角读数整体必须落在外环（r=478）之外：文字包围盒离圆心最近的那个角要 > 479。
          原先放在 y=92/116，CHAIN 11155111（152 单位）在 y=116 的可用宽度只有 137，
          末尾两位数压在环上；把日期接在 RECORDS 后面更长（223 单位），直接穿过环。
          68/92 与 908/932 之后 CHAIN 11155111 距外环实测只有 3.61px，再移到
          60/84 与 916/940。实测四块的净空：CHAIN 11155111 **14.4 单位（9.2px）**、
          SEPOLIA 52.8、RECORDS 53.2、5,348 49.7、PROFILES 31.2、145 67.3、
          SNAPSHOT 31.2、2026-12-07 34.0 —— 单位是 viewBox 单位。 */}
      <Label x={72} y={60} className="fio-art-text-dim">SEPOLIA</Label>
      <Label x={72} y={84} className="fio-art-text-dim">CHAIN 11155111</Label>
      <Label x={928} y={60} anchor="end" className="fio-art-text-dim">RECORDS</Label>
      <Label x={928} y={84} anchor="end" className="fio-art-text-dim">{siteMetrics.riskAddresses}</Label>
      <Label x={72} y={916} className="fio-art-text-dim">PROFILES</Label>
      <Label x={72} y={940} className="fio-art-text-dim">{siteMetrics.onchainProfiles}</Label>
      <Label x={928} y={916} anchor="end" className="fio-art-text-dim">SNAPSHOT</Label>
      <Label x={928} y={940} anchor="end" className="fio-art-text-dim">{snapshot}</Label>
    </Scene>
  );
}

/* ═══════════════════════════════════════════════════════════════════
   HERO BACKDROP — 已删除，不要加回来
   ═══════════════════════════════════════════════════════════════════
   v5 的 HeroBackdrop 是一层极淡的大尺度网格 + 一条贯穿版心的地平线。它经历了
   两次删减：先是 5×3 的交点十字（底图用 fit="slice" 把 1600×900 的 viewBox 铺进
   任意宽高的容器，列位置随视口漂移，实测 1024 / 1440 / 1920 下各有一个十字落在
   左栏主标题的包围盒内），然后是剩下的网格与地平线本身 —— 实测网格只有
   1.055:1、地平线 1.134:1，比 hero 自己的颗粒（1.245:1）还淡。

   也就是说这层底纹在屏幕上本来就近乎不可见，却要占一份装饰发丝线的对比度
   预算。提到 ≥1.5:1 之后它会变成正文背后的一张真网格，与指定的参考（Linear 的
   「几乎无装饰」、Adyen 的近黑画布）相反；删掉则画面不变而门槛消失。
   ═══════════════════════════════════════════════════════════════════ */
