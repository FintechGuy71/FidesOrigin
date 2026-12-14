import type { Locale } from "@/i18n/locales";
import { Node, Scene } from "./primitives";

const labels: Record<Locale, string[]> = {
  en: ["Risk data", "Policy", "Execution"],
  cn: ["风险数据", "策略评估", "链上执行"],
  tw: ["風險資料", "策略評估", "鏈上執行"],
  jp: ["リスク情報", "ポリシー", "オンチェーン実行"],
};

/** Leaders are registered to the optical planes, independent of live counts. */
export function HeroFieldArt({ lang }: { lang: Locale }) {
  const [data, policy, execution] = labels[lang];
  return (
    <Scene viewBox="0 0 1000 1000" tone="ink" className="hero-field-art">
      <path d="M703 212l81-81h147M277 436l-80-80H60M790 681l60-60h131" />
      <Node x={703} y={212} r={4} tone="dim" />
      <Node x={277} y={436} r={4} tone="dim" />
      <Node x={790} y={681} r={4} tone="dim" />
      <text x={928} y={112} textAnchor="end">
        {data}
      </text>
      <text x={62} y={337}>
        {policy}
      </text>
      <text x={979} y={602} textAnchor="end">
        {execution}
      </text>
    </Scene>
  );
}
