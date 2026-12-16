import type { Locale } from "@/i18n/locales";

const stages = {
  en: ["Risk data", "Policy", "Execution"],
  cn: ["风险数据", "策略评估", "链上执行"],
  tw: ["風險資料", "策略評估", "鏈上執行"],
  jp: ["リスク情報", "ポリシー", "実行"],
};

export function HeroFieldArt({ lang }: { lang: Locale }) {
  return (
    <div className="hero-field-art" role="img" aria-label={stages[lang].join(" → ")}>
      <svg aria-hidden="true">
        {[33, 67].map(x => (
          <svg key={x} x={`${x - 3.5}%`} y="0" width="7%" height="100%" viewBox="0 0 22 20">
            <path d="M1 10h19m-5-5 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        ))}
        {stages[lang].map((text, index) => (
          <text key={text} x={`${15 + index * 35}%`} y="1.64em" textAnchor="middle">{text}</text>
        ))}
      </svg>
      <span aria-hidden="true">{stages[lang].join(" → ")}</span>
    </div>
  );
}
