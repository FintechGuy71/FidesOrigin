'use client';

import { useEffect, useState, useRef } from 'react';
import { useHydrationReady } from '@/lib/useHydrationReady';
import type { Dict } from '@/i18n/dictionaries/en';
// [AUDIT FIX 2026-09-17 R1-019] 端点配置收口到共享模块（原三处口径不一）
import { PUBLIC_RISK_CHECK_URL } from '@/lib/risk-check';
import { getRiskBadgeKind } from '@/lib/risk-presentation';

/* ================================================================
   ADDRESS CHECK — real address risk check (all locales).
   Faithful React port of legacy address-check.js: layered fallback
   backend API -> subgraph -> local JSON cache -> "not in database".
   ================================================================ */

const AC_CSS = `
.ac-hero { padding: 140px 0 60px; text-align: center; }
.ac-hero h1 { font-size: clamp(1.8rem, 4vw, 2.5rem); margin-bottom: 12px; }
.ac-hero p.lead { color: var(--text-secondary); max-width: 500px; margin: 0 auto; }
.ac-stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; margin-bottom: 32px; }
/* subgraph 未返回数据时整块占位但不可见：留出最终高度，数据到达时零位移。 */
.ac-stats[data-pending] .ac-stat-box { visibility: hidden; }
.ac-sources { margin-top: 16px; text-align: center; font-family: var(--font-mono); font-size: 0.6875rem; letter-spacing: 0.2em; color: var(--text-muted); }
@media (max-width: 600px) { .ac-sources { letter-spacing: 0.06em; font-size: 0.625rem; } }
@media (max-width: 600px) { .ac-stats { grid-template-columns: repeat(2, 1fr); } }
.ac-stat-box { background: var(--bg-card); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 20px; text-align: center; }
.ac-stat-box .num { font-size: 1.5rem; font-weight: 700; color: var(--accent); }
.ac-stat-box .label { font-size: 0.8rem; color: var(--text-secondary); margin-top: 4px; }
.ac-search { background: var(--bg-card); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 24px; margin-bottom: 24px; }
/* font-family 走 var(--font-mono)：硬编码 'JetBrains Mono' 绕过了 next/font
   注入变量与 CJK 回退栈（JetBrains Mono 只加载 latin 子集）。 */
.ac-search input { width: 100%; padding: 14px 18px; background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius-md); color: var(--text); font-size: 1rem; font-family: var(--font-mono); }
.ac-search input:focus { outline: none; border-color: var(--accent); }
/* 仅改 border-color 不足以作为焦点指示（WCAG 2.4.7），补金色焦点环 */
.ac-search input:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--bg), 0 0 0 4px var(--accent); }
/* 原为 color: #0a0a0a（孤儿 styles.css 的遗留值），与全站 --bg 系按钮不一致 */
.ac-search button { width: 100%; margin-top: 12px; padding: 14px; background: var(--p-sun); color: var(--p-black); border: 1px solid var(--p-black); border-radius: var(--radius-md); font-size: 1rem; font-weight: 600; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 8px; transition: background-color 0.2s, color 0.2s; }
.ac-search button:hover:not(:disabled) { background: var(--p-black); color: var(--p-sun); }
.ac-search button:disabled { opacity: 0.6; cursor: not-allowed; }
.ac-search button:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--bg), 0 0 0 4px var(--accent); }
/* 基础态 display:none 是不可达分支：JSX 恒以 "ac-result show" 渲染 */
.ac-result { background: var(--bg-card); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 24px; }
.risk-badge { display: inline-flex; align-items: center; gap: 6px; padding: 6px 16px; border-radius: 20px; font-weight: 600; font-size: 0.9rem; }
/* 语义色走 --*-dim 令牌：原先硬编码 rgba(...) 与 --danger/--success 不同值 */
.risk-black { background: var(--danger-dim); color: var(--danger); }
.risk-grey { background: var(--bg-elevated); color: var(--text); }
.risk-safe { background: var(--success-dim); color: var(--success); }
.detail-row { display: flex; justify-content: space-between; padding: 12px 0; border-bottom: 1px solid var(--border); }
.detail-row:last-child { border-bottom: none; }
.detail-label { color: var(--text-secondary); }
.detail-value { font-family: var(--font-mono); word-break: break-all; }
@media (max-width: 600px) { .detail-row { flex-direction: column; gap: 4px; } }
.spinner { /* 半透明白 + 实色白顶：加载圈必须在金色按钮上可读，无对应令牌，刻意保留字面值 */ width: 18px; height: 18px; border: 2px solid rgba(255,255,255,0.3); border-top-color: white; border-radius: 50%; animation: ac-spin 0.8s linear infinite; display: inline-block; }
/* ⚠ 不能命名为 spin：Tailwind v4 内置同名关键帧，同名后者覆盖前者。
   本块经 <style precedence="legacy-page"> 注入，位置晚于全部外链 CSS，
   会静默覆盖 Tailwind 的 spin（含 transform 关键帧）。 */
@keyframes ac-spin { to { transform: rotate(360deg); } }
/* z-index 改用 --z-toast(300)：原裸数字 1000 高于 --z-modal(500)，
   toast 会盖住任何模态框。基础 display:none 同样是不可达分支。 */
.toast { position: fixed; top: 80px; left: 50%; transform: translateX(-50%); padding: 12px 20px; border-radius: var(--radius-md); font-size: 0.9rem; z-index: var(--z-toast); max-width: 90%; }
.toast-error { background: var(--danger-dim); color: var(--danger); border: 1px solid var(--danger-dim); }
.toast-info { background: var(--warning-dim); color: var(--warning); border: 1px solid var(--warning-dim); }
`;

// 公开只读风险查询端点（apps/api 的 SCOPE.PUBLIC 通道，免 key，CORS+双限流保护）
// 端点定义见 @/lib/risk-check（[AUDIT FIX 2026-09-17 R1-019] 单一真源）
// [H-6 Fix] Subgraph URL from runtime config — no hardcoded URLs
/* [AUDIT FIX R2-032] window.FIDESORIGIN_SUBGRAPH_URL 此前全站无任何注入点，
   空串兜底导致 subgraph 统计与兜底查询永久失效（统计恒显示 "--"）。
   现改为三级回退：运行时注入 > 构建期 env > 已部署的 Studio 端点
   （与 public/admin/admin.js 同源）。CSP connect-src 已允许 api.studio.thegraph.com。
   [AUDIT FIX R2-031] window as any → 具名可选属性的精确断言。 */
const SUBGRAPH_URL =
  (typeof window !== 'undefined' &&
    (window as unknown as { FIDESORIGIN_SUBGRAPH_URL?: string }).FIDESORIGIN_SUBGRAPH_URL) ||
  process.env.NEXT_PUBLIC_SUBGRAPH_URL ||
  'https://api.studio.thegraph.com/query/1749664/fidesorigin-sepolia/version/latest';

type D = Dict['addressCheck'];

/* [AUDIT FIX R2-031] 取代两处 any：
   · fetchBackendRisk 的返回（公开 risk-check 端点的 JSON 形状）
   · fetchSubgraphRisk 的返回（subgraph riskProfile 实体） */
type RiskFactor = { name?: string; type?: string; severity?: string };
type BackendRiskResponse = {
  risk_score?: number;
  risk_level?: string;
  risk_factors?: RiskFactor[];
  tags?: string[];
};
type SubgraphRiskProfile = {
  id: string;
  riskScore: number;
  tier: string;
  isSanctioned: boolean;
  tags?: string[];
};

type Result = {
  badgeClass: 'risk-black' | 'risk-grey' | 'risk-safe';
  badgeIcon: 'high' | 'medium' | 'low' | null;
  badgeText: string;
  address: string;
  score: string;
  tier: string;
  source: string;
  tags: string;
  entity: string;
};

/* 风险徽章图标。原先用 ⚠️ / ⚡ / ✅ 三个 emoji 前缀，它们由平台 emoji 字体渲染，
   完全不受 color 影响——徽章的 --danger / --success 语义色因此对图标失效，且
   Windows / Linux / macOS 三套字形各不相同。改用与全站一致的 Heroicons 描边图标，
   stroke 走 currentColor，语义色恢复生效；文字本身不再带前缀。 */
const BADGE_ICONS = {
  high: 'M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z',
  medium: 'M13 10V3L4 14h7v7l9-11h-7z',
  low: 'M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z',
} as const;

function BadgeIcon({ kind }: { kind: 'high' | 'medium' | 'low' }) {
  return (
    <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d={BADGE_ICONS[kind]} />
    </svg>
  );
}

export default function AddressCheck({ dict }: { dict: D }) {
  const [stats, setStats] = useState<{ total: string; allowed: string; black: string; grey: string }>({
    total: '--',
    allowed: '--',
    black: '--',
    grey: '--',
  });
  const [input, setInput] = useState('');
  const ready = useHydrationReady();
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [toast, setToast] = useState<{ message: string; type: 'error' | 'info' } | null>(null);

  /* [AUDIT FIX 2026-09-17 R1-016] toast 定时器句柄：原实现不保存句柄，
     连续两次 toast 时第一个定时器会提前清掉第二条；卸载后仍触发 setState。 */
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queryInFlight = useRef(false);

  const showToast = (message: string, type: 'error' | 'info' = 'error') => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ message, type });
    toastTimer.current = setTimeout(() => setToast(null), 5000);
  };

  useEffect(() => {
    return () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  // Auxiliary stats are independent of the shared hydration-ready control gate.
  useEffect(() => {
    loadStatsFromSubgraph();
  }, []);

  const fetchBackendRisk = async (address: string): Promise<BackendRiskResponse | null> => {
    const url = `${PUBLIC_RISK_CHECK_URL}?address=${encodeURIComponent(address)}&chainId=11155111`;
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as BackendRiskResponse;
    } catch {
      return null;
    }
  };

  const loadStatsFromSubgraph = async () => {
    if (!SUBGRAPH_URL) return;
    try {
      const query = `query {
        protocolStats(id: "stats") {
          totalComplianceChecks
          totalAllowed
          totalBlocked
          totalFlagged
          totalHeld
        }
        sanctionedAddresses(where: {isActive: true}) { id }
      }`;
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);
      const res = await fetch(SUBGRAPH_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      const data = await res.json();
      if (data.data && data.data.protocolStats) {
        const s = data.data.protocolStats;
        /* 三张卡片必须同属一个总体：totalComplianceChecks 的拆分。
           原先 black = totalBlocked + totalSanctioned 把「注册表里活跃制裁地址数」
           （实测 132，对应链上 145 个档案）与「筛查结果」相加，页面读起来变成
           「4 次筛查里拦了 132 个」—— 本文件下方注释自己写的「混用就是虚假陈述」。
           totalBlocked 实测为 0，totalSanctioned 132 是注册表规模，不是筛查结果。 */
        const total = Number(s.totalComplianceChecks || 0);
        const allowed = Number(s.totalAllowed || 0);
        const black = Number(s.totalBlocked || 0);
        const grey = Number(s.totalFlagged || 0) + Number(s.totalHeld || 0);
        setStats({
          total: total.toLocaleString(),
          allowed: allowed.toLocaleString(),
          black: black.toLocaleString(),
          grey: grey.toLocaleString(),
        });
      }
    } catch {
      /* stats stay at -- */
    }
  };

  const fetchSubgraphRisk = async (address: string): Promise<SubgraphRiskProfile | null> => {
    if (!SUBGRAPH_URL) return null;
    // [MEDIUM-4 FIX] GraphQL variables instead of string interpolation
    const query = `query GetRiskProfile($id: String!) {
      riskProfile(id: $id) { id riskScore tier isSanctioned tags }
    }`;
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(SUBGRAPH_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, variables: { id: address.toLowerCase() } }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      const data = await res.json();
      if (data.data && data.data.riskProfile) return data.data.riskProfile as SubgraphRiskProfile;
    } catch {
      /* fall through */
    }
    return null;
  };

  const checkAddress = async () => {
    /* [AUDIT FIX 2026-09-17 R1-017] 重入守卫：按钮有 disabled={loading}，但
       输入框 Enter（onKeyDown）不检查 loading → 可并发发起查询，慢的旧响应
       后到会覆盖新结果。 */
    if (queryInFlight.current) return;
    const value = input.trim().toLowerCase();

    if (!value || !value.match(/^0x[a-f0-9]{40}$/)) {
      setResult({
        badgeClass: 'risk-grey',
        badgeIcon: null,
        badgeText: dict.invalidAddress,
        address: '-',
        score: '-',
        tier: '-',
        source: '-',
        tags: '-',
        entity: '-',
      });
      return;
    }

    queryInFlight.current = true;
    setLoading(true);
    setResult({
      badgeClass: 'risk-grey',
      badgeIcon: null,
      badgeText: dict.checking,
      address: value,
      score: '-',
      tier: '-',
      source: '-',
      tags: '-',
      entity: '-',
    });

    try {
      const apiData = await fetchBackendRisk(value);
      let subgraphData: SubgraphRiskProfile | null = null;

      if (!apiData) {
        subgraphData = await fetchSubgraphRisk(value);
        if (!subgraphData) showToast(dict.backendUnavailable, 'info');
      }

      if (apiData) {
        const score = apiData.risk_score ?? 0;
        const level = String(apiData.risk_level || dict.unknown).toUpperCase();
        const kind = getRiskBadgeKind(level, score);
        const factors = Array.isArray(apiData.risk_factors) ? apiData.risk_factors : [];
        const tags = Array.isArray(apiData.tags) ? apiData.tags : [];
        setResult({
          badgeClass: kind === 'high' ? 'risk-black' : kind === 'low' ? 'risk-safe' : 'risk-grey',
          badgeIcon: kind === 'unknown' ? null : kind,
          badgeText:
            kind === 'high'
              ? dict.highRisk
              : kind === 'medium'
                ? dict.mediumRisk
                : kind === 'low'
                  ? dict.lowRisk
                  : dict.unavailable,
          address: value,
          score: String(score),
          tier: level,
          source: dict.backendSource,
          tags: tags.join(', ') || '-',
          entity: factors.map((f: RiskFactor) => f.name || f.type).join(', ') || '-',
        });
      } else if (subgraphData) {
        const tier = subgraphData.tier;
        const kind = getRiskBadgeKind(tier, subgraphData.riskScore, subgraphData.isSanctioned);
        const tags = Array.isArray(subgraphData.tags) ? subgraphData.tags : [];
        setResult({
          badgeClass: kind === 'high' ? 'risk-black' : kind === 'low' ? 'risk-safe' : 'risk-grey',
          badgeIcon: kind === 'unknown' ? null : kind,
          badgeText:
            kind === 'high'
              ? `${dict.highRisk} - ${subgraphData.isSanctioned ? dict.sanctioned : tier}`
              : kind === 'medium'
                ? dict.mediumRisk
                : kind === 'low'
                  ? dict.lowRisk
                  : dict.unavailable,
          address: value,
          score: String(subgraphData.riskScore),
          tier,
          source: dict.subgraphSource,
          tags: tags.join(', ') || '-',
          entity: subgraphData.isSanctioned ? dict.sanctioned : '-',
        });
      } else {
        setResult({
          badgeClass: 'risk-grey',
          badgeIcon: null,
          badgeText: dict.unavailable,
          address: value,
          score: '-',
          tier: dict.unknown,
          source: '-',
          tags: '-',
          entity: '-',
        });
      }
    } catch (error) {
      console.error('Address risk query failed:', error);
      setResult({
        badgeClass: 'risk-grey',
        badgeIcon: null,
        badgeText: dict.unavailable,
        address: value,
        score: '-',
        tier: dict.unknown,
        source: '-',
        tags: '-',
        entity: '-',
      });
    } finally {
      queryInFlight.current = false;
      setLoading(false);
    }
  };

  return (
    <>
      <style
        precedence="legacy-page"
        dangerouslySetInnerHTML={{ __html: '@layer legacy{' + AC_CSS + '}' }}
      />
      <section className="ac-hero fio-page-hero">
        <div className="container">
          <p className="micro">{dict.micro}</p>
          {/* 强调词取 title 的结尾一段，与 RWA / Smart Wallet 等页「领域 + 能力」的
              重音规则一致。用后缀定位而不是另设 titleMain：拉丁语种需要在强调词
              前保留一个空格、CJK 不需要，而手写的尾随空格太容易在编辑中丢失。 */}
          <h1 className="display">{dict.title.slice(0, dict.title.length - dict.titleAccent.length)}<span>{dict.titleAccent}</span></h1>
          <p className="lead">{dict.lead}</p>
        </div>
      </section>

      <section className="section" style={{ paddingTop: '0' }}>
        <div className="container" style={{ maxWidth: '800px' }}>
          {/* 统计卡在 subgraph 返回数据前用 visibility:hidden 占位：既不摆 "--" 空壳，
              又占住最终高度，数据到达时零位移。条件渲染会把下方内容整体推开，
              /address-check 的 CLS 会从 0 冲到 0.248（预算 ≤0.1），实测必挂。
              Graph Studio 托管端点对本项目长期返回 429（间隔 6s 连续 5 次全部 429），
              所以线上多数时候这里就是一段留白；subgraph 恢复时计数就地出现。
              不加重试：向已被限流的第三方多发请求只会让所有访问者更慢。
              也不拿 /api/v1/public/stats 顶替：那是风险库记录数（5,348），与
              「筛查次数 / 拦截 / 标记」语义不同，混用就是虚假陈述。 */}
          <div className="ac-stats" data-pending={stats.total === '--' ? '' : undefined}>
            <div className="ac-stat-box">
              <div className="num">{stats.total}</div>
              <div className="label">{dict.totalLabel}</div>
            </div>
            <div className="ac-stat-box">
              <div className="num">{stats.allowed}</div>
              <div className="label">{dict.allowedLabel}</div>
            </div>
            <div className="ac-stat-box">
              <div className="num">{stats.black}</div>
              <div className="label">{dict.blackLabel}</div>
            </div>
            <div className="ac-stat-box">
              <div className="num">{stats.grey}</div>
              <div className="label">{dict.greyLabel}</div>
            </div>
          </div>

          {/* [R11-M9] 数据源背书带：工具页信任前置 */}
          <div className="ac-sources">
            DATA SOURCES · OFAC · UKSL · OPENSANCTIONS · SCAM SNIFFER
          </div>

          <div className="ac-search" aria-busy={!ready}>
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') checkAddress();
              }}
              placeholder={dict.placeholder}
              /* placeholder 不是可靠的可访问名称：聚焦即消失，读屏可能只播报
                 "编辑框"。这是核心功能入口，必须有真正的 aria-label。 */
              aria-label={dict.placeholder}
              maxLength={42}
              autoComplete="off"
              spellCheck={false}
              autoCorrect="off"
              disabled={!ready}
            />
            <button type="button" onClick={checkAddress} disabled={!ready || loading}>
              <span>
                {loading && <span className="spinner" aria-hidden="true"></span>}{' '}
                {loading ? dict.checking : dict.checkBtn}
              </span>
            </button>
          </div>

          {result && (
            <div className="ac-result show">
              <div style={{ textAlign: 'center', marginBottom: '20px' }}>
                <div className={`risk-badge ${result.badgeClass}`}>
                  {result.badgeIcon && <BadgeIcon kind={result.badgeIcon} />}
                  {result.badgeText}
                </div>
              </div>
              <div className="detail-row">
                <span className="detail-label">{dict.addressLabel}</span>
                <span className="detail-value">{result.address}</span>
              </div>
              <div className="detail-row">
                <span className="detail-label">{dict.scoreLabel}</span>
                <span className="detail-value">{result.score}</span>
              </div>
              <div className="detail-row">
                <span className="detail-label">{dict.tierLabel}</span>
                <span className="detail-value">{result.tier}</span>
              </div>
              <div className="detail-row">
                <span className="detail-label">{dict.sourceLabel}</span>
                <span className="detail-value">{result.source}</span>
              </div>
              <div className="detail-row">
                <span className="detail-label">{dict.tagsLabel}</span>
                <span className="detail-value">{result.tags}</span>
              </div>
              <div className="detail-row">
                <span className="detail-label">{dict.entityLabel}</span>
                <span className="detail-value">{result.entity}</span>
              </div>
            </div>
          )}

          {/* [AUDIT FIX R2-015] 钱包合规面板挂载点。
              public/wallet-connect.js（仅在 wallet:true 页面加载）按 id 操作
              compliance-panel / compliance-result / compliance-status /
              compliance-details / wallet-status 五个节点，但此前全站没有任何
              组件渲染它们——el()/show()/setText() 对 null 静默跳过，
              连接钱包后链上合规查询结果没有任何 UI 承载，核心功能静默残废。
              样式已由 css/legacy.css 的 .compliance-panel/.compliance-result/
              .status-badge/.compliance-row 提供（基础态 display:none，
              由脚本在连接成功后显示）。 */}
          {/* wallet-connect.js 的 show() 会把本节点 display 置为 flex，
              故 inline 固定为纵向列布局，避免标题/结果横排。 */}
          <div
            className="compliance-panel"
            id="compliance-panel"
            aria-live="polite"
            style={{ flexDirection: 'column', gap: '12px' }}
          >
            <h2>{dict.walletPanelTitle}</h2>
            {/* wallet-status：连接被拒/失败时的文案承载（setText 写入），
                平时为空不占视觉空间 */}
            <p
              id="wallet-status"
              role="status"
              style={{ fontSize: '0.85rem', color: 'var(--danger)' }}
            ></p>
            <div className="compliance-result" id="compliance-result" style={{ display: 'none' }}>
              <div id="compliance-status"></div>
              <div id="compliance-details" style={{ marginTop: '12px' }}></div>
            </div>
          </div>
        </div>
      </section>

      {toast && (
        <div className={`toast toast-${toast.type} show`} role="status">
          {toast.message}
        </div>
      )}
    </>
  );
}
