import { Diamond, Hex, Node, Path, Rings, Scene, Ticks } from "./primitives";

/* ═══════════════════════════════════════════════════════════════════
   SECTION ART — 首页区块级插画：流程节点、验证印章、客群徽记
   ═══════════════════════════════════════════════════════════════════
   v2：节点与徽记各画各的，线宽、元素数量、视觉重量都不一致。
   v3：统一成「实线环 + 24 等分粗刻度 + 1–2 个主体记号」。
   v4：这一版仍然太弱 —— 176px 的发丝线徽记在浅色纸上读不出重量，
       印章也还是线框。改成实心墨色印记：徽记是「墨色圆盘 + 亮色主体」，
       印章是「整枚墨色印章 + 文字环 + 粗对勾」。浅色纸面上它们成了
       整栏的视觉锚点，而不是一圈细线。
   ═══════════════════════════════════════════════════════════════════ */

/* ── 流程节点 ─────────────────────────────────────────────────────
   四个节点各画「一段职责」而不是一个记号。viewBox 120，容器 7rem（112px），
   刻度环 r=48 + majorLen 10 = 58 < 60，四边都不被裁。 */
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
   整枚墨色实心：文字环、刻度环与粗对勾都落在墨底上。 */
export function SealArt({ id = "fio-seal", text = "FIDESORIGIN · SEPOLIA VERIFIED DEPLOYMENT · " }: { id?: string; text?: string }) {
  const c = 120;
  const pathId = id + "-path";
  return (
    <Scene viewBox="0 0 240 240" tone="ink" className="seal-art">
      <defs>
        <path id={pathId} d={"M" + c + " " + (c - 92) + "A92 92 0 1 1 " + (c - 0.01) + " " + (c - 92)} />
      </defs>

      <circle className="fio-art-disc" cx={c} cy={c} r={114} />
      <Rings cx={c} cy={c} radii={[66]} className="fio-art-on-disc-soft" />
      <Ticks cx={c} cy={c} r={66} count={36} len={5} majorEvery={9} majorLen={11} className="fio-art-on-disc-soft" />

      <g className="fio-art-spin">
        <text className="fio-art-on-disc-text" letterSpacing="4.2">
          <textPath href={"#" + pathId} startOffset="0%">{text}</textPath>
        </text>
      </g>

      <Path d={"M" + (c - 26) + " " + (c + 4) + "L" + (c - 8) + " " + (c + 22) + "L" + (c + 28) + " " + (c - 20)} className="fio-art-on-disc-accent" />
    </Scene>
  );
}

/* ── 客群徽记 ─────────────────────────────────────────────────────
   三枚共用「墨色圆盘 r=54 + 内环 r=44 + 24 等分刻度」，
   主体是亮色几何记号，线宽统一 1.75–2 单位。 */

export function StablecoinEmblem() {
  const c = 60;
  return (
    <Scene viewBox="0 0 120 120" tone="paper" className="segment-emblem">
      <circle className="fio-art-disc" cx={c} cy={c} r={54} />
      <Rings cx={c} cy={c} radii={[44]} className="fio-art-on-disc-soft" />
      <Ticks cx={c} cy={c} r={44} count={24} len={4} majorEvery={6} majorLen={8} className="fio-art-on-disc-soft" />
      {/* 代币 + 暂停记号：稳定币最关键的动作是冻结 */}
      <circle className="fio-art-on-disc" cx={c} cy={c} r={22} />
      <Path d="M52 48V72M68 48V72" className="fio-art-on-disc-accent" />
      {/* 冻结闸：压在圆盘右下 */}
      <path className="fio-art-on-disc-warn-fill" d="M74 74h22v22h-22z" />
      <Path d="M74 74h22v22h-22z" className="fio-art-on-disc-warn" />
    </Scene>
  );
}

export function RwaEmblem() {
  const c = 60;
  return (
    <Scene viewBox="0 0 120 120" tone="paper" className="segment-emblem">
      <circle className="fio-art-disc" cx={c} cy={c} r={54} />
      <Rings cx={c} cy={c} radii={[44]} className="fio-art-on-disc-soft" />
      <Ticks cx={c} cy={c} r={44} count={24} len={4} majorEvery={6} majorLen={8} className="fio-art-on-disc-soft" />
      {/* 资产凭证：一张契约 */}
      <path className="fio-art-on-disc" d="M32 26h40v58h-40z" />
      <Path d="M40 40h24M40 52h24M40 64h14" className="fio-art-on-disc-soft" />
      {/* 白名单闸门 */}
      <Diamond cx={86} cy={c} r={13} className="fio-art-on-disc-accent" />
      <circle className="fio-art-on-disc-accent-fill" cx={86} cy={c} r={3.2} />
    </Scene>
  );
}

export function AgentEmblem() {
  const c = 60;
  return (
    <Scene viewBox="0 0 120 120" tone="paper" className="segment-emblem">
      <circle className="fio-art-disc" cx={c} cy={c} r={54} />
      <Rings cx={c} cy={c} radii={[44]} className="fio-art-on-disc-soft" />
      <Ticks cx={c} cy={c} r={44} count={24} len={4} majorEvery={6} majorLen={8} className="fio-art-on-disc-soft" />
      {/* 代理：六边形 + 策略边界 */}
      <Rings cx={c} cy={c} radii={[30]} className="fio-art-on-disc-accent-soft" />
      <Hex cx={c} cy={c} r={18} className="fio-art-on-disc" />
      <circle className="fio-art-on-disc-accent-fill" cx={c} cy={c} r={3.6} />
      <circle className="fio-art-on-disc-soft-fill" cx={c - 30} cy={c} r={3} />
      <circle className="fio-art-on-disc-warn-fill" cx={c + 30} cy={c} r={3} />
    </Scene>
  );
}
