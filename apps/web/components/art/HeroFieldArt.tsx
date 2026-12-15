import type { Locale } from "@/i18n/locales";

const stages = {
  en: ["Risk data", "Policy", "Execution"],
  cn: ["风险数据", "策略评估", "链上执行"],
  tw: ["風險資料", "策略評估", "鏈上執行"],
  jp: ["リスク情報", "ポリシー", "実行"],
};

export function HeroFieldArt({ lang }: { lang: Locale }) {
  return (
    <div className="hero-field-art" aria-hidden="true">
      <svg viewBox="0 0 350 36">
        <path d="M98 18h30m94 0h30" stroke="currentColor" />
        {stages[lang].map((text, index) => (
          <text key={text} x={47 + index * 128} y="23" textAnchor="middle">{text}</text>
        ))}
      </svg>
    </div>
  );
}
