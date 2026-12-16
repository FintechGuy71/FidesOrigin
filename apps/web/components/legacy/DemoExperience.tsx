"use client";

import { StudioImage } from "@/components/art/StudioImage";
import { useState } from "react";
import { useHydrationReady } from "@/lib/useHydrationReady";
import type { Dict } from "@/i18n/dictionaries/en";
// [AUDIT FIX 2026-09-17 R1-019] 端点配置收口到共享模块（原三处口径不一）
import { PUBLIC_RISK_CHECK_URL } from "@/lib/risk-check";

// Both demo tabs query the same public risk endpoint for Sepolia.

const DEMO_CSS = `
.demo-hero { padding: 140px 0 60px; text-align: center; }
.demo-hero .display { font-size: clamp(2rem, 4.5vw, 3.2rem); }
.demo-card {
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: 32px;
}
.demo-card label { display: block; font-size: 1.1rem; font-weight: 500; margin-bottom: 8px; }
.demo-card p { color: var(--text-secondary); font-size: .875rem; margin-bottom: 16px; }
.demo-input {
  display: block;
  width: 100%;
  padding: 12px 16px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 0.875rem;
  line-height: 1.5;
  overflow-wrap: anywhere;
  resize: vertical;
  margin-bottom: 12px;
}
@media (max-width: 35rem) {
  .demo-input { min-height: calc(3em + 26px); padding-inline: 12px; }
}
.demo-input:focus { outline: none; border-color: var(--accent); }
.demo-input:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--bg), 0 0 0 4px var(--accent); }
.demo-btn {
  width: 100%;
  padding: 12px;
  background: var(--p-sun);
  color: var(--p-black);
  border: 1px solid var(--p-black);
  border-radius: var(--radius-md);
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.2s, color 0.2s;
}
.demo-btn:hover { background: var(--p-black); color: var(--p-sun); }
.demo-btn:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--bg), 0 0 0 4px var(--accent); }
/* 基础态 display:none 是不可达分支：JSX 恒以 "demo-result safe/warning/danger" 渲染 */
.demo-result {
  margin-top: 16px;
  padding: 16px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  font-family: var(--font-mono);
  font-size: 0.8rem;
}
.demo-result.safe { border-color: var(--success); }
.demo-result.warning { border-color: var(--warning); }
.demo-result.danger { border-color: var(--danger); }
/* flex-wrap: 三个页签在 375px 视口需约 430px（JP 文案更长），
   溢出后被 body{overflow-x:hidden} 裁掉，第三个页签不可见不可点。 */
.demo-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 24px;
}
/* padding 8px 16px + 行高 ≈ 40px，低于 44×44 触控目标下限 */
.demo-tab {
  padding: 12px 16px;
  min-height: 44px;
  background: transparent;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text-secondary);
  cursor: pointer;
  transition: all 0.2s;
}
.demo-tab:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--bg), 0 0 0 4px var(--accent); }
.demo-tab.active { background: var(--accent-dim); color: var(--accent); border-color: var(--accent); }
@media (min-width: 50rem) {
  .demo-card {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    column-gap: 1rem;
    align-items: start;
  }
  .demo-card :is(label, p, .demo-result) { grid-column: 1 / -1; }
  .demo-card .demo-input { margin-bottom: 0; min-width: 0; }
  .demo-btn { width: auto; padding-inline: 1.5rem; align-self: stretch; }
}
`;

const SAMPLE_ADDRESS = "0x0330070fd38ec3bb94f58fa55d40368271e9e54a"; // OFAC 在册制裁地址（链上 sanctioned=true，演示即出真实 HIGH 结果）

// 公开只读风险查询端点（apps/api SCOPE.PUBLIC，免 key）
// 端点定义见 @/lib/risk-check（[AUDIT FIX 2026-09-17 R1-019] 单一真源）

type D = Dict["demo"];

// A single address can wrap visually, while pasted line breaks stay out of the query.
function DemoAddress({ label, value, onChange }: {
  label: string;
  value: string;
  onChange: (address: string) => void;
}) {
  return (
    <textarea
      id="demo-address"
      rows={1}
      className="demo-input"
      placeholder="0x..."
      spellCheck={false}
      autoCapitalize="none"
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value.replace(/[\r\n]/g, ""))}
    />
  );
}

type RiskApiResponse = {
  risk_score?: number;
  risk_level?: string;
  risk_factors?: { name?: string; type?: string; severity?: string }[];
  tags?: string[];
  transactions_count?: number;
  last_updated_at?: string | null;
};

async function fetchRisk(address: string): Promise<RiskApiResponse | null> {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(
      `${PUBLIC_RISK_CHECK_URL}?address=${encodeURIComponent(address)}&chainId=11155111`,
      { headers: { Accept: "application/json" }, signal: controller.signal }
    );
    clearTimeout(timeoutId);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as RiskApiResponse;
  } catch {
    return null;
  }
}

type ScreenState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "done"; address: string; safe: boolean; score: number; level: string; flags: string; date: string }
  | { kind: "error" };

type RiskState =
  | { kind: "idle" }
  | { kind: "analyzing" }
  | { kind: "done"; score: number; tier: string; factors: string[]; txs: number; updated: string }
  | { kind: "error" };

export default function DemoExperience({ dict }: { dict: D }) {
  const ready = useHydrationReady();
  const [activeTab, setActiveTab] = useState("screen");
  const [screenAddress, setScreenAddress] = useState(SAMPLE_ADDRESS);
  const [riskAddress, setRiskAddress] = useState(SAMPLE_ADDRESS);
  const [screen, setScreen] = useState<ScreenState>({ kind: "idle" });
  const [risk, setRisk] = useState<RiskState>({ kind: "idle" });
  /* CJK 标签以全角标点收尾，ASCII 冒号 + 空格会造成双重空隙 —— 与验证中心
     同一类问题。组件只接 dict、没有语种信号，这里按标签首字符是否落在 CJK
     区段决定标点形态（四语标签：Risk Score / 风险评分 / 風險評分 / リスクスコア）。 */
  const first = dict.riskScoreLabel.charCodeAt(0);
  const cjk = first > 0x2e80;
  /* 日文列表符号是片假名中点「・」，中文是间隔号「·」—— 两者不可混用。 */
  const ja = first >= 0x3040 && first <= 0x30ff;
  const colon = cjk ? "：" : ": ";
  const bullet = ja ? "・" : cjk ? "·" : "• ";

  const runScreen = async () => {
    // [AUDIT FIX 2026-09-18 R3-M4] 重入守卫（与 AddressCheck 同口径）
    if (screen.kind === "checking") return;
    const address = screenAddress.trim().toLowerCase();
    setScreen({ kind: "checking" });
    const data = await fetchRisk(address);
    if (!data) {
      setScreen({ kind: "error" });
      return;
    }
    const score = data.risk_score ?? 0;
    const level = data.risk_level || "UNKNOWN";
    const sanctioned = (data.tags || []).length > 0 || level === "CRITICAL";
    const safe = !(sanctioned || level === "HIGH" || level === "CRITICAL" || score >= 80); // [FIX 2026-10-02] 兜底阈值对齐链上 HIGH≥80 + CRITICAL 兜底
    setScreen({
      kind: "done",
      address,
      safe,
      score,
      level,
      flags: (data.tags || []).join(", ") || dict.sanctionsNone,
      /* [AUDIT FIX 2026-09-17 R1-020] API 未返回更新时间时原实现用**当天日期**
         填充「Last updated」，虚报数据新鲜度。缺失时显示占位符。 */
      date: (data.last_updated_at || "").slice(0, 10) || "—",
    });
  };

  const runRisk = async () => {
    // [AUDIT FIX 2026-09-18 R3-M4] 重入守卫
    if (risk.kind === "analyzing") return;
    const address = riskAddress.trim().toLowerCase();
    setRisk({ kind: "analyzing" });
    const data = await fetchRisk(address);
    if (!data) {
      setRisk({ kind: "error" });
      return;
    }
    const score = data.risk_score ?? 0;
    const factors = (data.risk_factors || [])
      .map((f) => f.name || f.type || "")
      .filter(Boolean);
    setRisk({
      kind: "done",
      score,
      tier: data.risk_level || "UNKNOWN",
      factors,
      txs: data.transactions_count ?? 0,
      updated: (data.last_updated_at || "").slice(0, 10),
    });
  };

  /* [AUDIT FIX R2-055] 原 tabs 有三个（screen/risk/policy），但：
     ① role="tab"/aria-selected 不切换任何内容——两块面板恒并排显示，
        是"假 tablist"（向读屏承诺了 tab 语义却无对应交互）；
     ② policy tab 根本没有对应面板。
     改为真实 tab：screen/risk 两个面板按 activeTab 切换显示，移除无内容的
     policy tab，并补标准键盘导航（←/→ 切换、Home/End 跳首尾）。
     dict.tabPolicy 键保留（四语言字典结构对齐），此处不再消费。 */
  const tabs = [
    { id: "screen", label: dict.tabScreen },
    { id: "risk", label: dict.tabRisk },
  ];

  const onTabKeyDown = (e: React.KeyboardEvent) => {
    const idx = tabs.findIndex((t) => t.id === activeTab);
    let next = -1;
    if (e.key === "ArrowRight") next = (idx + 1) % tabs.length;
    else if (e.key === "ArrowLeft") next = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    if (next >= 0) {
      e.preventDefault();
      setActiveTab(tabs[next].id);
      document.getElementById(`demo-tab-${tabs[next].id}`)?.focus();
    }
  };

  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + DEMO_CSS + "}" }} />
      {/* Hero */}
      <section className="demo-hero fio-page-hero">
        <div className="container">
          <div className="page-study"><StudioImage subject="testnet" compact priority /></div>
          <div className="reveal">
            <p className="micro">{dict.micro}</p>
            <h1 className="display">
              {dict.titlePre} <span>{dict.titleEm}</span>
            </h1>
            <p className="lead" style={{ maxWidth: "600px", margin: "20px auto 0" }}>
              {dict.lead}
            </p>
          </div>
        </div>
      </section>

      {/* Demo controls stay disabled until React owns their state and handlers. */}
      <fieldset disabled={!ready} aria-busy={!ready} style={{ display: "contents" }}>
      <section className="section form-section">
        <div className="container demo-container">
          <div className="demo-tabs reveal" role="tablist" aria-label={dict.howTitle} onKeyDown={onTabKeyDown}>
            {tabs.map((t) => (
              <button
                key={t.id}
                id={`demo-tab-${t.id}`}
                className={`demo-tab${activeTab === t.id ? " active" : ""}`}
                role="tab"
                type="button"
                aria-selected={activeTab === t.id}
                aria-controls={`demo-panel-${t.id}`}
                tabIndex={activeTab === t.id ? 0 : -1}
                onClick={() => setActiveTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>

          {/* Address Screening */}
          {activeTab === "screen" && (
            <div
              className="demo-card reveal"
              id="demo-panel-screen"
              role="tabpanel"
              aria-labelledby="demo-tab-screen"
            >
              <label htmlFor="demo-address">{dict.addressLabel}</label>
              <p>{dict.screenDesc}</p>
              <DemoAddress label={dict.screenAddressLabel} value={screenAddress} onChange={setScreenAddress} />
              <button className="demo-btn" onClick={runScreen}>
                {dict.screenBtn}
              </button>
              {screen.kind !== "idle" && (
                <div
                  role="status"
                  aria-live="polite"
                  className={`demo-result show${
                    screen.kind === "done" ? (screen.safe ? " safe" : " danger") : ""
                  }`}
                >
                  {screen.kind === "checking" && dict.checking}
                  {screen.kind === "error" && (
                    <span style={{ color: "var(--warning)" }}>{dict.unavailable}</span>
                  )}
                  {screen.kind === "done" && screen.safe && (
                    <>
                      <span style={{ color: "var(--success)" }}>{dict.compliant}</span>
                      <br />
                      {dict.addressLabel}{colon}<span style={{ overflowWrap: "anywhere" }}>{screen.address}</span>
                      <br />
                      {dict.riskScoreLabel}{colon}{dict.tierLow} ({screen.score}/100)
                      <br />
                      {dict.sanctionsLabel}{colon}{dict.sanctionsNone}
                      <br />
                      {dict.lastUpdatedLabel}{colon}{screen.date}
                    </>
                  )}
                  {screen.kind === "done" && !screen.safe && (
                    <>
                      <span style={{ color: "var(--danger)" }}>{dict.highRiskResult}</span>
                      <br />
                      {dict.addressLabel}{colon}<span style={{ overflowWrap: "anywhere" }}>{screen.address}</span>
                      <br />
                      {dict.riskScoreLabel}{colon}{dict.tierHigh} ({screen.score}/100)
                      <br />
                      {dict.flagsLabel}{colon}{screen.flags}
                      <br />
                      {dict.actionLabel}{colon}{dict.actionBlocked}
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Risk Score */}
          {activeTab === "risk" && (
            <div
              className="demo-card reveal"
              id="demo-panel-risk"
              role="tabpanel"
              aria-labelledby="demo-tab-risk"
            >
              <label htmlFor="demo-address">{dict.addressLabel}</label>
              <p>{dict.riskDesc}</p>
              <DemoAddress label={dict.riskAddressLabel} value={riskAddress} onChange={setRiskAddress} />
              <button className="demo-btn" onClick={runRisk}>
                {dict.riskBtn}
              </button>
              {risk.kind !== "idle" && (
                <div
                  role="status"
                  aria-live="polite"
                  className={`demo-result show${
                    risk.kind === "done"
                      ? risk.score < 30
                        ? " safe"
                        : risk.score < 70
                          ? " warning"
                          : " danger"
                      : ""
                  }`}
                >
                  {risk.kind === "analyzing" && dict.analyzing}
                  {risk.kind === "error" && (
                    <span style={{ color: "var(--warning)" }}>{dict.unavailable}</span>
                  )}
                  {risk.kind === "done" && (
                    <>
                      {dict.riskScoreLabel}{colon}
                      <span
                        style={{
                          color:
                            risk.score < 30
                              ? "var(--success)"
                              : risk.score < 70
                                ? "var(--warning)"
                                : "var(--danger)",
                          fontWeight: 600,
                        }}
                      >
                        {risk.score}/100 ({risk.tier})
                      </span>
                      <br />
                      <br />
                      {dict.breakdownLabel}{cjk ? "：" : ":"}
                      <br />
                      {bullet}{dict.sanctionsLabel}{colon}{risk.factors.length > 0 ? risk.factors.join(", ") : dict.clean}
                      <br />
                      {bullet}{dict.txLabel}{colon}{risk.txs}
                      <br />{bullet}{dict.lastUpdatedLabel}{colon}{risk.updated || "-"}
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </section>
      </fieldset>

      {/* How It Works */}
      <section className="section bg-secondary">
        <div className="container">
          <div className="reveal section-intro">
            <p className="micro">{dict.howMicro}</p>
            <h2 className="h2 section-title">{dict.howTitle}</h2>
          </div>
          <div className="steps">
            <div className="step reveal">
              <div className="step-number">1</div>
              <h3>{dict.step1Title}</h3>
              <p>{dict.step1Desc}</p>
            </div>
            <div className="step-arrow">→</div>
            <div className="step reveal">
              <div className="step-number">2</div>
              <h3>{dict.step2Title}</h3>
              <p>{dict.step2Desc}</p>
            </div>
            <div className="step-arrow">→</div>
            <div className="step reveal">
              <div className="step-number">3</div>
              <h3>{dict.step3Title}</h3>
              <p>{dict.step3Desc}</p>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
