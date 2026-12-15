import { StudioImage } from "@/components/art/Studio";
import Link from "next/link";

export default function ContentPricingJP() {
  return (
    <>
      <section className="pricing-hero fio-page-hero">
      <div className="container">
          <div className="page-study"><StudioImage subject="plans" compact priority /></div>
        <div className="reveal">
          <p className="micro">料金</p>
          <h1 className="display">シンプルで透明な<wbr /><span>料金体系</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "margin": "20px auto 0" }}>無料で始められ、成長に合わせてスケール。隠れた費用も長期契約もありません。</p>
        </div>
      </div>
    </section>

    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="pricing-grid">

          <div className="pricing-card reveal">
            <div className="pricing-name">Starter</div>
            <div className="pricing-desc">開発者や小規模プロジェクト向け</div>
            <div className="pricing-price">$0<span>/月</span></div>
            <ul className="pricing-features">
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> API コール 1,000 回/月</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Sepolia テストネットアクセス</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> コミュニティサポート</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 基本的なリスクスクリーニング</li>
              <li className="missing"><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg> メインネットデプロイ</li>
              <li className="missing"><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg> カスタムポリシー</li>
            </ul>
            <Link href="/jp/docs" className="btn btn-secondary pricing-cta" prefetch={false}>無料で開始</Link>
          </div>

          <div className="pricing-card featured reveal" data-plan-label="人気プラン">
            <div className="pricing-name">Growth</div>
            <div className="pricing-desc">成長中のプロトコルやステーブルコイン発行者向け</div>
            <div className="pricing-price">$499<span>/月</span></div>
            <ul className="pricing-features">
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> API コール 100,000 回/月</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> Sepolia テストネット</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 優先メールサポート</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> カスタムリスクポリシー</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 隔離ボールト</li>
              <li className="missing"><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg> 専有インフラ</li>
            </ul>
            <Link href="/jp#contact" className="btn btn-primary pricing-cta" prefetch={false}>始める</Link>
          </div>

          <div className="pricing-card reveal">
            <div className="pricing-name">Enterprise</div>
            <div className="pricing-desc">機関投資家や大規模導入向け</div>
            <div className="pricing-price">個別見積</div>
            <ul className="pricing-features">
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> API コール無制限</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> カスタムネットワーク評価</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 専任サポートオプション</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> カスタムサポート契約</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> カスタムコントラクト開発</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> オンプレミスオプション</li>
            </ul>
            <Link href="/jp#contact" className="btn btn-secondary pricing-cta" prefetch={false}>営業に問い合わせ</Link>
          </div>
        </div>

        <div className="pricing-note reveal">
          <p>すべてのプランに <Link href="/jp/docs/sdk" prefetch={false}>SDK</Link>、<Link href="/jp/docs/api" prefetch={false}>REST API</Link>、<a href="https://github.com/FintechGuy71/FidesOrigin" rel="noopener noreferrer">オープンソースコントラクト</a> へのアクセスが含まれます。カスタムソリューションが必要ですか？<a href="mailto:contact@fidesorigin.com">お問い合わせください</a>。</p>
        </div>
      </div>
    </section>

    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">比較</p>
          <h2 className="h2 section-title">機能比較</h2>
        </div>
        <div className="compare-table-wrap reveal" tabIndex={0} role="region" aria-label="料金プラン比較">
          <table className="compare-table">
            <thead>
              <tr>
                <th>機能</th>
                <th>Starter</th>
                <th>Growth</th>
                <th>Enterprise</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>月間 API コール数</td><td>1,000</td><td>100,000</td><td>無制限</td></tr>
              <tr><td>ネットワーク</td><td>Sepolia</td><td>Sepolia</td><td>個別評価</td></tr>
              <tr><td>リスクスクリーニング</td><td className="check">✓</td><td className="check">✓</td><td className="check">✓</td></tr>
              <tr><td>隔離ボールト</td><td className="dash">—</td><td className="check">✓</td><td className="check">✓</td></tr>
              <tr><td>カスタムポリシー</td><td className="dash">—</td><td className="check">✓</td><td className="check">✓</td></tr>
              <tr><td>Subgraph アクセス</td><td className="check">✓</td><td className="check">✓</td><td className="check">✓</td></tr>
              <tr><td>サポート</td><td>コミュニティ</td><td>優先メール</td><td>専任サポートオプション</td></tr>
              <tr><td>サポート契約</td><td className="dash">—</td><td className="dash">—</td><td>個別条件</td></tr>
              <tr><td>監査レポート</td><td className="dash">—</td><td className="check">✓</td><td className="check">✓</td></tr>
              <tr><td>カスタム開発</td><td className="dash">—</td><td className="dash">—</td><td className="check">✓</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>
    </>
  );
}
