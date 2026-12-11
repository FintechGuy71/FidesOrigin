import { Diamond, Hex, Node, Path, Rings, Scene, Ticks } from "./primitives";

/* ═══════════════════════════════════════════════════════════════════
   SECTION ART — 首页区块级插画：流程节点、验证印章、客群徽记
   ═══════════════════════════════════════════════════════════════════
   v2：节点与徽记各画各的，线宽、元素数量、视觉重量都不一致 ——
       徽记里同时有虚线环、48 等分刻度、两层圆、主体、底色块与节点，
       缩到 176px 后细线互相打架，整组读起来「乱」。
   v3：统一成一套规格 —— 外框一律「实线环 + 24 等分粗刻度」，
       主体只用 1–2 个几何记号，线宽统一走 -bold 变体（1.75 单位），
       去掉虚线环与一切压字的小节点。三枚徽记因此读成一个家族。
   ═══════════════════════════════════════════════════════════════════ */

/* ── 流程节点 ─────────────────────────────────────────────────────
   四个节点各画「一段职责」而不是一个记号：情报源是扫描弧 + 命中点，
   策略引擎是闸门 + 规则条，合规引擎是六边形 + 对勾，链上执行是箭头 + 回执。
   viewBox 120，容器 7rem（112px），刻度环 r=52 + majorLen 10 = 62 < 60 的一半，
   四边都不被裁。 */
export function FlowNodeArt({ index }: { index: number }) {
  const c = 60;
  return (
    <Scene viewBox="0 0 120 120" tone="ink" className="flow-node-art">
      <Rings cx={c} cy={c} radii={[48]} className="fio-art-line-soft" />
      <Ticks cx={c} cy={c} r={48} count={36} len={4} majorEvery={9} majorLen={10} />
      <Rings cx={c} cy={c} radii={[34]} className="fio-art-accent-soft" />

      {index === 0 ? (
        <>
          <Path d="M60 24A36 36 0 0 1 96 60" className="fio-art-accent-bold" />
          <Path d="M60 60L88 40" className="fio-art-accent-soft" />
          <Node x={88} y={40} r={3.4} tone="accent" />
          <Node x={44} y={76} r={3} tone="dim" />
          <Node x={74} y={80} r={3} tone="dim" />
        </>
      ) : null}

      {index === 1 ? (
        <>
          <Diamond cx={c} cy={c} r={20} className="fio-art-surface-bold" />
          <Node x={c} y={c} r={3.4} tone="accent" />
          <Path d="M30 92H90" className="fio-art-line-bold" />
          <Path d="M30 100H70" className="fio-art-line-soft" />
        </>
      ) : null}

      {index === 2 ? (
        <>
          <Hex cx={c} cy={c} r={22} className="fio-art-surface-bold" />
          <Path d="M50 61L57 68L71 52" className="fio-art-accent-bold" />
        </>
      ) : null}

      {index === 3 ? (
        <>
          <Path d="M32 60H88M74 46L88 60L74 74" className="fio-art-accent-bold" />
          <Path d="M40 88H80" className="fio-art-line-bold" />
          <Path d="M40 96H64" className="fio-art-line-soft" />
        </>
      ) : null}
    </Scene>
  );
}

/* ── 验证印章 ─────────────────────────────────────────────────────
   v2 同时有两条外环、一条虚线环、72 等分刻度、两圈环形文字、
   双层六边形与一个节点 —— 208px 下刻度与文字互相干扰。
   v3 只留：一条外环 + 一圈环形文字 + 一圈粗刻度 + 一枚粗六边形与对勾。 */
export function SealArt({ id = "fio-seal", text = "FIDESORIGIN · SEPOLIA VERIFIED DEPLOYMENT · " }: { id?: string; text?: string }) {
  const c = 120;
  const pathId = id + "-path";
  return (
    <Scene viewBox="0 0 240 240" tone="ink" className="seal-art">
      <defs>
        <path id={pathId} d={"M" + c + " " + (c - 96) + "A96 96 0 1 1 " + (c - 0.01) + " " + (c - 96)} />
      </defs>

      <Rings cx={c} cy={c} radii={[114]} className="fio-art-line-soft" />
      <Ticks cx={c} cy={c} r={74} count={36} len={5} majorEvery={9} majorLen={11} />

      <g className="fio-art-spin">
        <text className="fio-art-text" letterSpacing="4.2">
          <textPath href={"#" + pathId} startOffset="0%">{text}</textPath>
        </text>
      </g>

      <Hex cx={c} cy={c} r={46} className="fio-art-surface-bold" />
      <Path d={"M" + (c - 18) + " " + (c + 3) + "L" + (c - 5) + " " + (c + 16) + "L" + (c + 20) + " " + (c - 13)} className="fio-art-accent-bold" />
    </Scene>
  );
}

/* ── 客群徽记 ─────────────────────────────────────────────────────
   三枚共用外框：实线环 r=52 + 24 等分粗刻度（r=46）。
   主体各 2 个几何记号，线宽统一 -bold。 */

export function StablecoinEmblem() {
  const c = 60;
  return (
    <Scene viewBox="0 0 120 120" tone="paper" className="segment-emblem">
      <Rings cx={c} cy={c} radii={[52]} className="fio-art-line-soft" />
      <Ticks cx={c} cy={c} r={46} count={24} len={5} majorEvery={6} majorLen={10} />
      {/* 代币：描边圆 + 暂停记号 —— 稳定币最关键的动作是冻结 */}
      <circle className="fio-art-line-bold" cx={c} cy={c} r={24} />
      <Path d="M52 47V73M68 47V73" className="fio-art-accent-bold" />
      {/* 冻结闸：压在主体右下 */}
      <path className="fio-art-wash-warn" d="M78 78h26v26h-26z" />
      <Path d="M78 78h26v26h-26z" className="fio-art-warn-bold" />
    </Scene>
  );
}

export function RwaEmblem() {
  const c = 60;
  return (
    <Scene viewBox="0 0 120 120" tone="paper" className="segment-emblem">
      <Rings cx={c} cy={c} radii={[52]} className="fio-art-line-soft" />
      <Ticks cx={c} cy={c} r={46} count={24} len={5} majorEvery={6} majorLen={10} />
      {/* 资产凭证：一张契约 */}
      <path className="fio-art-surface-bold" d="M30 26h46v64h-46z" />
      <Path d="M40 42h26M40 56h26M40 70h16" className="fio-art-line-soft" />
      {/* 白名单闸门 */}
      <Diamond cx={90} cy={c} r={14} className="fio-art-surface-bold" />
      <Node x={90} y={c} r={3.2} tone="accent" />
    </Scene>
  );
}

export function AgentEmblem() {
  const c = 60;
  return (
    <Scene viewBox="0 0 120 120" tone="paper" className="segment-emblem">
      <Rings cx={c} cy={c} radii={[52]} className="fio-art-line-soft" />
      <Ticks cx={c} cy={c} r={46} count={24} len={5} majorEvery={6} majorLen={10} />
      {/* 代理：六边形 + 策略边界 */}
      <Rings cx={c} cy={c} radii={[34]} className="fio-art-accent-soft" />
      <Hex cx={c} cy={c} r={20} className="fio-art-surface-bold" />
      <Node x={c} y={c} r={3.6} tone="accent" />
      <Node x={c - 34} y={c} r={3} tone="dim" />
      <Node x={c + 34} y={c} r={3} tone="warn" />
    </Scene>
  );
}
