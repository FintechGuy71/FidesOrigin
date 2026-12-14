import { useId, type ReactNode } from "react";

/* ═══════════════════════════════════════════════════════════════════
   ART PRIMITIVES — 代码绘制插画的图元库
   ═══════════════════════════════════════════════════════════════════
   16 幅站内插画最终仍由本库的图元绘制（v3 曾改用位图，v4 改回图版）；
   此外首页 hero 的仪器层与背景网格（HeroFieldArt）、流程节点 / 客群徽记 /
   验证印章（SectionArt）也走这里。
   颜色一律走 class（fio-art-*），因此同一份 JSX 在 ink / paper 两种
   表面上自动换色 —— 见 css/fio-art.css 的令牌定义。

   坐标系约定：每个场景自带 viewBox，SVG 用 preserveAspectRatio="meet"
   等比缩放，因此图元坐标与容器像素尺寸无关，只与构图有关。
   ═══════════════════════════════════════════════════════════════════ */

export type ArtTone = "node" | "dim" | "accent" | "ok" | "warn" | "risk";

const NODE_CLASS: Record<ArtTone, string> = {
  node: "fio-art-node",
  dim: "fio-art-node-dim",
  accent: "fio-art-node-accent",
  ok: "fio-art-node-ok",
  warn: "fio-art-node-warn",
  risk: "fio-art-node-risk",
};

const HALO_CLASS: Record<ArtTone, string> = {
  node: "fio-art-halo",
  dim: "fio-art-halo",
  accent: "fio-art-halo",
  ok: "fio-art-halo-ok",
  warn: "fio-art-halo-warn",
  risk: "fio-art-halo-risk",
};

const STROKE_CLASS: Record<ArtTone, string> = {
  node: "fio-art-line",
  dim: "fio-art-line-soft",
  accent: "fio-art-accent",
  ok: "fio-art-ok",
  warn: "fio-art-warn",
  risk: "fio-art-risk",
};

/** 极坐标：角度从 12 点方向顺时针计（度）。 */
export function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const a = ((deg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

/* 坐标精度：一位小数。最大 viewBox 是 1000 单位，容器最宽约 700px，
   一位小数相当于 0.07px —— 肉眼不可分辨，却能让 700 多个刻度坐标
   少掉近千字节的 gzip 载荷。 */
const num = (n: number) => (Math.round(n * 10) / 10).toString();

/* ── 场景容器 ───────────────────────────────────────────────────── */

export function Scene({
  viewBox,
  children,
  tone = "ink",
  label,
  className = "",
  fit = "meet",
  style,
}: {
  viewBox: string;
  children: ReactNode;
  tone?: "ink" | "paper";
  /** 传入即为有意义的图（role=img）；不传即纯装饰（aria-hidden）。 */
  label?: string;
  className?: string;
  fit?: "meet" | "slice";
  /** 图版在窄屏把主图下移居中，位移量按图版高度给（--plate-shift）。 */
  style?: Record<string, string>;
}) {
  const material = useId().replace(/:/g, "");
  const plate = className.includes("fio-plate");
  const paint = plate ? { ...style, "--plate-reflection": "url(#" + material + ")" } : style;
  return (
    <div className={`fio-art ${className}`.trim()} data-tone={tone} style={paint} {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>
      <svg viewBox={viewBox} preserveAspectRatio={`xMidYMid ${fit}`} aria-hidden="true" focusable="false">
        {children}
        {plate && (
          <defs>
            <linearGradient id={material} x1="0%" y1="0%" x2="78%" y2="100%">
              <stop stopColor="var(--plate-light)" />
              <stop offset=".46" stopColor="var(--plate-half)" />
              <stop offset=".48" stopColor="var(--plate-edge)" />
              <stop offset="1" stopColor="var(--plate-shadow)" />
            </linearGradient>
          </defs>
        )}
      </svg>
    </div>
  );
}

/* ── 网格与刻度 ─────────────────────────────────────────────────── */

export function Grid({
  width,
  height,
  step = 40,
  className = "fio-art-grid",
}: {
  width: number;
  height: number;
  step?: number;
  className?: string;
}) {
  /* 整张网格合成一条 path：一条 800×740 / step 40 的网格原本是 36 个
     <line>，标签开销比几何本身还大。 */
  const d: string[] = [];
  for (let x = step; x < width; x += step) d.push("M" + x + " 0V" + height);
  for (let y = step; y < height; y += step) d.push("M0 " + y + "H" + width);
  return <path className={className} d={d.join("")} />;
}

export function Rings({
  cx,
  cy,
  radii,
  className = "fio-art-line-soft",
}: {
  cx: number;
  cy: number;
  radii: number[];
  className?: string;
}) {
  return (
    <g className={className}>
      {radii.map((r) => (
        <circle key={r} cx={cx} cy={cy} r={r} />
      ))}
    </g>
  );
}

/** 径向刻度环：count 根等分短线，majorEvery 的整数倍加长。 */
export function Ticks({
  cx,
  cy,
  r,
  count = 72,
  len = 6,
  majorEvery = 6,
  majorLen = 14,
  from = 0,
  to = 360,
  className = "fio-art-line",
}: {
  cx: number;
  cy: number;
  r: number;
  count?: number;
  len?: number;
  majorEvery?: number;
  majorLen?: number;
  from?: number;
  to?: number;
  className?: string;
}) {
  /* 整圈刻度合成一条 path：Hero 的 180 等分刻度环原本是 180 个 <line>，
     是首页 HTML 里最大的单块标记。 */
  const d: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const deg = from + ((to - from) * i) / count;
    const length = i % majorEvery === 0 ? majorLen : len;
    const [x1, y1] = polar(cx, cy, r, deg);
    const [x2, y2] = polar(cx, cy, r + length, deg);
    d.push("M" + num(x1) + " " + num(y1) + "L" + num(x2) + " " + num(y2));
  }
  return <path className={className} d={d.join("")} />;
}

/** 十字准星：中心留空 gap，避免与核心图形打架。 */
export function Cross({
  cx,
  cy,
  r,
  gap = 0,
  className = "fio-art-line",
}: {
  cx: number;
  cy: number;
  r: number;
  gap?: number;
  className?: string;
}) {
  return (
    <g className={className}>
      <line x1={cx - r} y1={cy} x2={cx - gap} y2={cy} />
      <line x1={cx + gap} y1={cy} x2={cx + r} y2={cy} />
      <line x1={cx} y1={cy - r} x2={cx} y2={cy - gap} />
      <line x1={cx} y1={cy + gap} x2={cx} y2={cy + r} />
    </g>
  );
}

/** 四角定位标记。 */
export function Brackets({
  x,
  y,
  width,
  height,
  len = 14,
  className = "fio-art-accent",
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  len?: number;
  className?: string;
}) {
  const d = [
    `M${x} ${y + len}V${y}H${x + len}`,
    `M${x + width - len} ${y}H${x + width}V${y + len}`,
    `M${x + width} ${y + height - len}V${y + height}H${x + width - len}`,
    `M${x + len} ${y + height}H${x}V${y + height - len}`,
  ].join("");
  return <path className={className} d={d} />;
}

/** 圆弧：from/to 为从 12 点方向顺时针的度数。 */
export function Arc({
  cx,
  cy,
  r,
  from,
  to,
  className = "fio-art-line",
}: {
  cx: number;
  cy: number;
  r: number;
  from: number;
  to: number;
  className?: string;
}) {
  const [x1, y1] = polar(cx, cy, r, from);
  const [x2, y2] = polar(cx, cy, r, to);
  const large = Math.abs(to - from) > 180 ? 1 : 0;
  const sweep = to > from ? 1 : 0;
  return (
    <path className={className} d={`M${num(x1)} ${num(y1)}A${r} ${r} 0 ${large} ${sweep} ${num(x2)} ${num(y2)}`} />
  );
}

/* ── 形状 ───────────────────────────────────────────────────────── */

export function Orbit({
  cx,
  cy,
  rx,
  ry,
  rotate = 0,
  gaps = [],
  className = "fio-art-dash",
}: {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  rotate?: number;
  /** Ellipse parameter angles occupied by observation markers, in degrees. */
  gaps?: readonly number[];
  className?: string;
}) {
  const transform = `rotate(${rotate} ${cx} ${cy})`;
  if (!gaps.length) return <ellipse className={className} cx={cx} cy={cy} rx={rx} ry={ry} transform={transform} />;
  const stops = [...gaps].sort((a, b) => a - b).map(deg => {
    const t = deg * Math.PI / 180;
    // Leave the same physical clearance on the short and long axes.
    const dt = 5 / Math.hypot(rx * Math.sin(t), ry * Math.cos(t));
    return { start: t - dt, end: t + dt };
  });
  const point = (t: number) => `${num(cx + rx * Math.cos(t))} ${num(cy + ry * Math.sin(t))}`;
  const d = stops.map(({ end }, i) => {
    const to = stops[i + 1]?.start ?? stops[0].start + 2 * Math.PI;
    return `M${point(end)}A${rx} ${ry} 0 ${to - end > Math.PI ? 1 : 0} 1 ${point(to)}`;
  }).join("");
  return <path className={className} d={d} transform={transform} />;
}

export function Diamond({ cx, cy, r, className = "fio-art-surface-line" }: { cx: number; cy: number; r: number; className?: string }) {
  return <path className={className} d={`M${cx} ${cy - r}L${cx + r} ${cy}L${cx} ${cy + r}L${cx - r} ${cy}Z`} />;
}

export function Hex({ cx, cy, r, className = "fio-art-surface-line" }: { cx: number; cy: number; r: number; className?: string }) {
  const points = Array.from({ length: 6 }, (_, i) => {
    const [x, y] = polar(cx, cy, r, i * 60);
    return `${num(x)} ${num(y)}`;
  }).join("L");
  return <path className={className} d={`M${points}Z`} />;
}

/* 插画里的矩形一律方角：全站只有「方」与「圆」两种形状。圆角矩形会让
   发丝线围合的仪器面板看起来像被磨过。Bar 原先带 rx，11 处调用传了
   2–3 单位 —— 实测在首页与案例页渲染成 2.1–2.3px 的可见圆角（其余页面
   因缩放只有 0.6–0.9px，但同一批资产不该有两种行为）。这里直接去掉 rx：
   让「画不出圆角矩形」成为结构约束，而不是靠调用方自觉。 */
export function Bar({
  x,
  y,
  width,
  height,
  className = "fio-art-surface-line",
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  className?: string;
}) {
  return <rect className={className} x={x} y={y} width={width} height={height} />;
}

export function Path({ d, className = "fio-art-line" }: { d: string; className?: string }) {
  return <path className={className} d={d} />;
}

/* ── 节点与标注 ─────────────────────────────────────────────────── */

export function Node({
  x,
  y,
  r = 2.5,
  tone = "node",
  halo = false,
  pulse = false,
}: {
  x: number;
  y: number;
  r?: number;
  tone?: ArtTone;
  halo?: boolean;
  pulse?: boolean;
}) {
  const dots = (
    <>
      {halo ? <circle className={HALO_CLASS[tone]} cx={x} cy={y} r={num(r * 4.2)} /> : null}
      {/* 护圈：与图版底面同色、比节点描边宽一倍，把节点描边压在底下的那条线**遮掉**。
          没有它时，节点描边的外半圈（r → r+1px）叠在 40%/50% 的线上，实测 13.012:1，
          比强调色 10.445:1 还亮。强调节点是实心的，本身就盖住线，不需要护圈。 */}
      {tone === "node" || tone === "dim" ? <circle className="fio-art-node-guard" cx={x} cy={y} r={r} /> : null}
      <circle className={NODE_CLASS[tone]} cx={x} cy={y} r={r} />
    </>
  );
  /* 不带脉冲的节点不需要 <g> 包裹 —— 全站几十个节点，省掉的是几十个标签。 */
  return pulse ? <g className="fio-art-pulse">{dots}</g> : dots;
}

/** 描边节点：空心圆点，用于「未激活 / 待判定」状态。 */
export function Ring({
  x,
  y,
  r = 3,
  tone = "node",
  className,
}: {
  x: number;
  y: number;
  r?: number;
  tone?: ArtTone;
  className?: string;
}) {
  return <circle className={className ?? STROKE_CLASS[tone]} cx={x} cy={y} r={r} />;
}

export function Label({
  x,
  y,
  children,
  anchor = "start",
  className = "fio-art-text",
  rotate,
}: {
  x: number;
  y: number;
  children: ReactNode;
  anchor?: "start" | "middle" | "end";
  className?: string;
  /** 绕 (x, y) 顺时针旋转的度数。环形标注必须沿切线排布：水平排布时
      字宽会横跨相邻两环（TIMELOCK 字宽 76 单位，而它与下一环只隔 38）。 */
  rotate?: number;
}) {
  const text = (
    <text className={className} x={x} y={y} textAnchor={anchor}>
      {children}
    </text>
  );
  return rotate === undefined ? text : <g transform={`rotate(${rotate} ${x} ${y})`}>{text}</g>;
}

/** 折线连接：给一串点，返回 path 的 d。 */
export function polyline(points: Array<[number, number]>, close = false): string {
  const d = points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${num(x)} ${num(y)}`).join("");
  return close ? `${d}Z` : d;
}

/** 数据包：沿任意路径行进的短虚线段。 */
export function Packet({ d, speed = "normal", delay = 0 }: { d: string; speed?: "slow" | "normal" | "fast"; delay?: 0 | 1 | 2 }) {
  const speedClass = speed === "slow" ? "fio-art-packet-slow" : speed === "fast" ? "fio-art-packet-fast" : "fio-art-packet";
  const delayClass = delay === 1 ? " fio-art-packet-delay" : delay === 2 ? " fio-art-packet-delay-2" : "";
  return <path className={`fio-art-accent ${speedClass}${delayClass}`} d={d} />;
}
