import Link from 'next/link';
import { localize, type Locale } from '@/i18n/locales';
import { StudioImage } from '@/components/art/Studio';

const content = {
  en: {
    eyebrow: 'Pricing',
    title: 'Simple, transparent ',
    accent: 'pricing',
    intro:
      'Try the integration on Sepolia for free. Paid pilot estimates cover support and configuration. Mainnet access is outside the scope of these plans.',
    tier: ['Starter', 'Growth', 'Enterprise'],
    month: '/month',
    custom: 'Custom',
    pilot: 'Pilot',
    purpose: [
      'Explore the public API',
      'Evaluate a custom policy with support',
      'Discuss an integration with your team',
    ],
    action: ['Start free', 'Discuss a pilot', 'Contact us'],
    included: 'Included',
    missing: 'Not included',
    compare: 'Compare',
    heading: 'Feature comparison',
    feature: 'Feature',
    usage: 'Monthly API calls',
    network: 'Network',
    support: 'Support',
    supportTypes: ['Community', 'Priority email', 'By agreement'],
    features: ['Risk screening', 'Custom policies', 'Quarantine vault', 'Dedicated infrastructure'],
    terms:
      'The public service is in evaluation. Prices and usage figures are indicative. Confirm scope and availability with us before a pilot. Submitting an inquiry does not start a subscription.',
  },
  cn: {
    eyebrow: '方案',
    title: '简单透明的',
    accent: '定价',
    intro:
      '可在 Sepolia 测试网上免费验证集成。付费试点的参考价涵盖配置与支持服务，所有方案均不含主网部署。',
    tier: ['入门版', '成长版', '企业版'],
    month: '/月',
    custom: '按需评估',
    pilot: '试点',
    purpose: ['体验公开接口', '在技术支持下验证自定义策略', '讨论团队的集成需求'],
    action: ['免费开始', '咨询试点', '联系我们'],
    included: '包含',
    missing: '不含',
    compare: '对比',
    heading: '功能对比',
    feature: '功能',
    usage: '每月 API 调用次数',
    network: '网络',
    support: '技术支持',
    supportTypes: ['社区', '优先邮件支持', '双方商定'],
    features: ['风险筛查', '自定义策略', '隔离金库', '专属基础设施'],
    terms:
      '产品目前处于评估阶段。报价与用量仅供参考，试点范围和可用性需另行确认。提交咨询不会开通订阅或产生费用。',
  },
  tw: {
    eyebrow: '方案',
    title: '簡單透明的',
    accent: '定價',
    intro:
      '您可以在 Sepolia 測試網免費驗證整合。付費試行方案的參考價涵蓋設定與技術支援，各方案均不含主網部署。',
    tier: ['入門版', '成長版', '企業版'],
    month: '/月',
    custom: '另行評估',
    pilot: '試行',
    purpose: ['試用公開 API', '在技術支援下驗證自訂策略', '討論團隊的整合需求'],
    action: ['免費開始', '洽詢試行方案', '聯絡我們'],
    included: '包含',
    missing: '不含',
    compare: '比較',
    heading: '功能比較',
    feature: '功能',
    usage: '每月 API 呼叫次數',
    network: '網路',
    support: '技術支援',
    supportTypes: ['社群', '優先電子郵件支援', '雙方議定'],
    features: ['風險篩查', '自訂策略', '隔離金庫', '專屬基礎設施'],
    terms:
      '產品目前處於評估階段。報價與用量僅供參考，試行範圍及可用性需另行確認。提交洽詢不會啟用訂閱或產生費用。',
  },
  jp: {
    eyebrow: '料金',
    title: 'シンプルで透明な',
    accent: '料金体系',
    intro:
      'Sepolia テストネットで無料の接続検証ができます。有償の試験導入では設定と技術支援に費用がかかります。メインネットへの展開は全プランで対象外です。',
    tier: ['Starter', 'Growth', 'Enterprise'],
    month: '/月',
    custom: '個別見積',
    pilot: '試験導入',
    purpose: [
      '公開 API の試用',
      '技術支援を受けながら独自ポリシーを検証',
      'チームの導入要件を相談',
    ],
    action: ['無料で始める', '試験導入を相談', 'お問い合わせ'],
    included: '対象',
    missing: '対象外',
    compare: '比較',
    heading: '機能の比較',
    feature: '機能',
    usage: '月間 API 呼び出し数',
    network: 'ネットワーク',
    support: 'サポート',
    supportTypes: ['コミュニティ', '優先メール対応', '個別相談'],
    features: ['リスク照会', '独自ポリシー', '隔離保管庫', '専用インフラ'],
    terms:
      '現在は評価段階です。料金と利用枠は目安です。試験導入の範囲と提供状況は事前にご確認ください。お問い合わせで契約や課金が発生することはありません。',
  },
};

const tiers = [
  { price: '$0', requests: '1,000', features: [true, false, false, false] },
  { price: '$499', requests: '100,000', features: [true, true, true, false] },
  { price: null, requests: null, features: [true, true, true, true] },
];

export default function EvaluationPlans({ lang }: { lang: Locale }) {
  const d = content[lang];
  return (
    <>
      <section className="pricing-hero fio-page-hero">
        <div className="container">
          <div className="page-study">
            <StudioImage subject="plans" compact priority />
          </div>
          <div className="reveal">
            <p className="micro">{d.eyebrow}</p>
            <h1 className="display">
              {d.title}
              <wbr />
              <span>{d.accent}</span>
            </h1>
            <p className="lead" style={{ maxWidth: 670, margin: '20px auto 0' }}>
              {d.intro}
            </p>
          </div>
        </div>
      </section>
      <section className="section" style={{ paddingTop: 0 }}>
        <div className="container">
          <div className="pricing-grid">
            {tiers.map((plan, i) => (
              <div
                key={d.tier[i]}
                className={i === 1 ? 'pricing-card featured reveal' : 'pricing-card reveal'}
                data-plan-label={i === 1 ? d.pilot : undefined}
              >
                <h2 className="pricing-name">{d.tier[i]}</h2>
                <p className="pricing-desc">{d.purpose[i]}</p>
                <div className="pricing-price">
                  {plan.price ?? d.custom}
                  {plan.price && <span>{d.month}</span>}
                </div>
                <ul className="pricing-features">
                  <li>
                    Sepolia · {d.usage} {plan.requests ?? d.custom}
                  </li>
                  <li>{d.supportTypes[i]}</li>
                  {d.features.map((feature, j) => (
                    <li key={feature} className={plan.features[j] ? undefined : 'missing'}>
                      <svg
                        aria-hidden="true"
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                        strokeWidth="2"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d={plan.features[j] ? 'M5 13l4 4L19 7' : 'M6 18L18 6M6 6l12 12'}
                        />
                      </svg>
                      <span>
                        {!plan.features[j] && d.missing + ' · '}
                        {feature}
                      </span>
                    </li>
                  ))}
                </ul>
                <Link
                  href={localize(i === 0 ? '/docs' : '/contact', lang)}
                  className={
                    i === 1 ? 'btn btn-primary pricing-cta' : 'btn btn-secondary pricing-cta'
                  }
                  prefetch={false}
                >
                  {d.action[i]}
                </Link>
              </div>
            ))}
          </div>
          <div className="pricing-note reveal">
            <p>{d.terms}</p>
            <p>
              <Link href={localize('/docs/sdk', lang)} prefetch={false}>
                SDK
              </Link>{' '}
              ·{' '}
              <Link href={localize('/docs/api', lang)} prefetch={false}>
                REST API
              </Link>{' '}
              · <a href="https://github.com/FintechGuy71/FidesOrigin/blob/main/LICENSE">BUSL-1.1</a>
            </p>
          </div>
        </div>
      </section>
      <section className="section bg-secondary">
        <div className="container">
          <div className="reveal section-intro">
            <p className="micro">{d.compare}</p>
            <h2 className="h2 section-title">{d.heading}</h2>
          </div>
          <div
            className="compare-table-wrap reveal"
            tabIndex={0}
            role="region"
            aria-label={d.heading}
          >
            <table className="compare-table">
              <thead>
                <tr>
                  <th scope="col">{d.feature}</th>
                  {d.tier.map((name) => (
                    <th scope="col" key={name}>
                      {name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">{d.usage}</th>
                  {tiers.map((p, i) => (
                    <td key={d.tier[i]}>{p.requests ?? d.custom}</td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">{d.network}</th>
                  {d.tier.map((name) => (
                    <td key={name}>Sepolia</td>
                  ))}
                </tr>
                {d.features.map((name, i) => (
                  <tr key={name}>
                    <th scope="row">{name}</th>
                    {tiers.map((p, j) => (
                      <td key={d.tier[j]}>{p.features[i] ? d.included : d.missing}</td>
                    ))}
                  </tr>
                ))}
                <tr>
                  <th scope="row">{d.support}</th>
                  {d.supportTypes.map((name) => (
                    <td key={name}>{name}</td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </>
  );
}
