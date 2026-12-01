/* Auto-generated from public/jp/blog/why-on-chain-compliance.html — do not edit by hand. */
import Link from "next/link";
import BlogNav from "../BlogNav";

const PAGE_CSS = `
.blog-hero {
      position: relative;
      padding: 160px 0 40px;
      overflow: hidden;
    }
    .blog-hero .glow {
      position: absolute;
      border-radius: 50%;
      filter: blur(100px);
      opacity: 0.08;
      pointer-events: none;
    }
    .blog-hero .glow-1 {
      width: 400px; height: 400px;
      background: var(--accent);
      top: -100px; right: -100px;
    }
    .blog-hero-content {
      position: relative;
      z-index: var(--z-content);
    }
    .blog-hero .display {
      font-size: clamp(2rem, 4.5vw, 3.2rem);
      font-weight: 700;
      line-height: 1.1;
      letter-spacing: -0.03em;
    }
    .blog-hero .display span {
      background: linear-gradient(135deg, var(--gold-bright) 0%, var(--fio-gold-2) 55%, var(--gold) 100%);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      background-clip: text;
    }
    .hr-fade {
      height: 1px;
      background: linear-gradient(90deg, transparent, var(--fio-border-light), transparent);
      margin: 0 auto;
      max-width: 800px;
    }
    .article {
      font-size: 1rem;
      line-height: 1.75;
      color: var(--text-secondary);
    }
    .article p { margin-bottom: 1.5rem; }
    .article h2 {
      color: var(--text);
      font-size: 1.5rem;
      font-weight: 600;
      margin-top: 2.5rem;
      margin-bottom: 1rem;
      letter-spacing: -0.02em;
    }
    .article h3 {
      color: var(--text);
      font-size: 1.125rem;
      font-weight: 600;
      margin-top: 2rem;
      margin-bottom: 0.75rem;
      letter-spacing: -0.01em;
    }
    .article ul { margin-bottom: 1.5rem; padding-left: 1.5rem; }
    .article ul li { margin-bottom: 0.5rem; }
    .article a { color: var(--accent); text-decoration: none; }
    .article a:hover { text-decoration: underline; }
    .article blockquote {
      border-left: 2px solid var(--accent);
      padding-left: 1.25rem;
      margin: 1.5rem 0;
      color: var(--text);
      font-weight: 500;
    }
    .article strong { color: var(--text); font-weight: 600; }
    .article em { color: var(--accent); font-style: italic; }
    .article .callout {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 1.25rem 1.5rem;
      margin: 1.5rem 0;
    }
    .article .callout p:last-child { margin-bottom: 0; }
    .blog-code-block {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      overflow: hidden;
      margin: 1.5rem 0;
    }
    .blog-code-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0.5rem 1rem;
      background: var(--bg-elevated);
      border-bottom: 1px solid var(--border);
      font-size: 0.8rem;
      color: var(--text-muted);
      font-family: var(--font-mono);
    }
    .blog-code-body {
      padding: 1rem;
      overflow-x: auto;
    }
    .blog-code-body pre {
      font-family: var(--font-mono);
      font-size: 0.8rem;
      line-height: 1.7;
      color: var(--text-secondary);
      margin: 0;
    }
    .tk-keyword { color: var(--code-kw); }
    .tk-type { color: var(--code-type); }
    .tk-func { color: var(--code-func); }
    .tk-comment { color: var(--code-comment); }
    .tk-string { color: var(--code-str); }
    .blog-cta {
      text-align: center;
      padding: 80px 40px;
    }
    .blog-cta .btn-primary {
      background: var(--accent);
      color: var(--bg);
      box-shadow: none;
    }
    .blog-cta .btn-primary:hover {
      background: var(--gold);
      transform: translateY(-1px);
    }
    @media (max-width: 600px) {
      .blog-hero { padding: 120px 0 30px; }
      .blog-code-body pre { white-space: pre-wrap; word-break: break-all; }
    }
`;

export default function ContentBlogWhyOnChainComplianceJP() {
  return (
    <>
      <style precedence="legacy-page" dangerouslySetInnerHTML={{ __html: "@layer legacy{" + PAGE_CSS + "}" }} />


    <section className="blog-hero fio-page-hero">
      <div className="glow glow-1"></div>
      <div className="container blog-hero-content">
        <div className="reveal">
          <p className="micro">Blog — 2026年6月 ·  · 約 3 分で読了</p>
          <h1 className="display">なぜオンチェーンか：<br /><span>API ベースコンプライアンスの終焉</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "marginTop": "20px" }}>今、暗号通貨のコンプライアンスに取り組む全員が、同じアーキテクチャ的誤りを犯している。彼らは間違ったことをやっている。そして、彼ら自身もそれを知っている。</p>
        </div>
      </div>
    </section>

    <div className="hr-fade"></div>


    <article className="article container" style={{ "maxWidth": "720px", "paddingTop": "60px", "paddingBottom": "60px" }}>
      <p>誰も大声で言いたがらない事実がある。今日の暗号通貨コンプライアンスの主要スタックはすべて、根本的に破綻した前提の上に構築されている。トランザクションを実行すると、それは中央集権的な API にヒットし、その API はバージニア州のどこかにあるデータベースを確認し、それから——うまくいけば、いつか——送金をブロックすべきかどうかを伝える。</p>

      <p>一秒考えてみろ。ブロックチェーンの約束は<em>非中央集権化、透明性、検閲抵抗</em>だ。そして、あなたのコンプライアンス・ソリューションはバージニア州の中央集権的 API である。</p>

      <p>それはフィーチャーではない。あなたが金を払って買っているバグだ。</p>

      <p>これらのシステムを構築している人々が愚かだと言っているわけではない。Chainalysis、Elliptic、TRM——彼らには優秀なエンジニアと良いデータがある。だが、彼らは間違った問題を間違ったアーキテクチャで解こうとしている。Web2 のコンプライアンスを Web3 のインフラにボルトで止めようとしている。その結果は、両方の世界の最悪を継承したフランケンシュタインだ。</p>

      <h2>API モデルは間違っている</h2>

      <p>API モデルが間違っている理由を具体的に説明しよう。手を振るだけでは役に立たない。</p>

      <p><strong>レイテンシー。</strong> API コールごとに、トランザクションフローにミリ秒、時に数秒が追加される。DeFi において、それは永遠だ。MEV ボットはあなたのコンプライアンス API が応答するのを待たない。DEX でトークンをスワップしようとしているユーザーも同様だ。その遅延は面倒なだけではない——経済的に破壊的だ。即時のファイナリティのために構築されたシステムに、バージニア州アシュバーンの誰かがデータベースの行を調べるのを待つように求めている。</p>

      <p><strong>単一障害点。</strong> API がダウンしたらどうなる？ コンプライアンス・プロバイダーが停止したら？ 彼らの DNS が失敗したら？ レート制限が発動したら？ 私はそれを目の当たりりにした——大手取引所は、KYT プロバイダーの API がダウンしたため、出金を停止しなければならなかった。コンプライアンス・スタック全体は、SLA に包まれた単一障害点だった。SLA はライブの時に役に立たない。</p>

      <p><strong>信頼の仮定。</strong> API が正しい答えを返すことを信頼しなければならない。データベースが最新であることを。プロバイダーが侵害されていないことを。転送中に応答が改竄されていないことを。トラストレスネスが全てのポイントである世界で、あなたは完全にサードパーティを信頼する必要があるコンプライアンス・システムを構築した。それはコンプライアンスについてすらトラストレスではない——<em>特に</em>コンプライアンスについて信頼しているのだ。</p>

      <p><strong>迂回経路。</strong> API チェックはトランザクションの<em>周り</em>で行われ、トランザクションの<em>内側</em>ではない。API が「ブロック」と言っても、フロントエンドは単に……ブロックしないこともできる。スマートコントラクトは知らない。ブロックチェーンは知らない。コンプライアンス・チェックはルールではなく提案だ。決意のある行為者はそれを完全に迂回できる。私たちはこれを何度も見てきた——制裁スクリーニングが、ユーザーフェイシング UI にのみ適用され、基礎となるスマートコントラクトには適用されない。それは茶番劇だ。</p>

      <p>Chainalysis KYT は代表的な例だ。動作はこうだ：トランザクションがバックエンドにヒットし、バックエンドが Chainalysis を呼び出し、Chainalysis が応答し、バックエンドがどうするかを決定する。ブロックチェーンが最後に知る。コンプライアンス・レイヤーは、保護すべきシステムの外にいる門番だ。</p>

      <p>そして Chainlink Functions もある。生の API よりは良いが、まだ間違っている。オラクル・モデルを押し付ける：リクエストを行い、オラクルネットワークがデータを取得し、オラクルがオンチェーンで返す。だが今、あなたはオラクルのガスを支払い、オラクルのレイテンシーを待ち、オラクルネットワークのセキュリティ・モデルを信頼している。改善だが、それでもラウンドトリップだ。コンプライアンス・チェックは実行環境にネイティブではない。訪問者だ。</p>

      <h2>適切なパターン：オンチェーン・ネイティブ実行</h2>

      <p>統合されたトークンやプロトコルでは、リスクデータとポリシー評価がトランザクションの実行コンテキストを共有でき、実行経路で個別のオフチェーン API リクエストを省けます。ただし、ブロック確定時間、データ更新の遅延、上流データソースの評価は依然として必要です。</p>

      <p>統合コントラクトが受取人を確認し、ポリシー評価に不合格になれば、送金をリバートする、または定義された制御フローへ進めます。これらの結果は同一のアトミックなトランザクションに含まれ、同じチェーン状態に基づいて独立に再現できます。</p>

      <p>重要なのは五つの工程特性です。</p>

      <p><strong>1. 決定論的な実行。</strong>同じチェーン状態とトランザクション入力は同じ結果を生みます。リスクデータはブロック間で更新され得るため、統合側は鮮度と更新ポリシーを定義し、プロファイルが永久に不変だと想定してはいけません。</p>

      <p><strong>2. 独立したオフチェーン要求なし。</strong>統合コントラクトは実行中に HTTP 要求を送らず、利用可能なオンチェーン状態を読み取ります。ガス、ブロック確定、RPC の可用性、オラクル同期は、性能と信頼性のモデルに含める必要があります。</p>

      <p><strong>3. 明示的な実行境界。</strong>正しく統合された呼び出しでは、チェック不合格がリバートをもたらします。この保護は実際にポリシーを呼び出す入口にのみ適用され、他の入口や未統合コントラクトは個別のレビューが必要です。</p>

      <p><strong>4. 検証可能な実行証拠。</strong>トランザクションのレシートと実装されたイベントは監査可能な呼び出し記録を提供しますが、法的分析、組織統制、ソースデータのレビュー、独立したセキュリティ評価を代替しません。</p>

      <p><strong>5. コントラクトレベルの統合。</strong>トークン、ウォレット、その他のプロトコルは共通のレジストリとポリシーインターフェースを呼び出せます。統合には、アクセス制御、アップグレード、故障モード、カバレッジのテストが必要です。</p>

      <div className="callout">
        <p><strong>例え：</strong>API スクリーニングは独立したサービスでチェックを行い、統合されたオンチェーン実行はトランザクション内のデータベース制約に似ています。この例えは実行境界を説明するもので、あらゆるシステム経路が自動的に保護されるという意味ではありません。</p>
      </div>

      <p>これは外部スクリーニングへの依存から実行層の制御への移行です。その価値は、正しい統合、データの鮮度、明示的な障害処理に依存します。</p>

      <h2>FidesOrigin の実装</h2>

      <p>FidesOrigin はこの原則に基づいて構築されている。リスクデータはチェーンに同期される。ポリシー・エンジンはスマートコントラクトだ。評価は転送フック内で行われる。</p>

      <p>実際にどう見えるかを示そう。ステーブルコインがある。すべての転送を制裁リストとリスク・プロファイルに照らしてスクリーニングしたい。コンプライアンス・コントラクトを継承する。<code>_update</code> フックをオーバーライドする。そのフック内で、オンチェーン・リスク・エンジンを呼び出す。転送がポリシーに違反すれば、リバートする。以上だ。</p>

      <div className="blog-code-block">
        <div className="blog-code-header">
          <span>CompliantStableCoin.sol</span>
          <span>Solidity 0.8.26</span>
        </div>
        <div className="blog-code-body">
<pre tabIndex={0}><span className="tk-comment">// ステーブルコインはオンチェーン・リスク・スクリーニングを継承</span>
{"\n"}<span className="tk-keyword">contract</span> <span className="tk-type">CompliantStableCoin</span> <span className="tk-keyword">is</span> <span className="tk-type">ERC20</span>, <span className="tk-type">IFidesCompliance</span> &#123;
{"\n"}
{"\n    "}<span className="tk-keyword">function</span> <span className="tk-func">_update</span>(
{"\n        "}<span className="tk-keyword">address</span> from, <span className="tk-keyword">address</span> to,
{"\n        "}<span className="tk-keyword">uint256</span> amount
{"\n    "}) <span className="tk-keyword">internal override</span> &#123;
{"\n        "}<span className="tk-comment">// 転送実行前に評価</span>
{"\n        "}(<span className="tk-keyword">bool</span> allowed, <span className="tk-keyword">uint256</span> risk) =
{"\n            "}fides.<span className="tk-func">evaluateTransaction</span>(
{"\n                "}from, to, amount, <span className="tk-keyword">address</span>(<span className="tk-keyword">this</span>)
{"\n            "});
{"\n"}
{"\n        "}<span className="tk-keyword">if</span> (!allowed)
{"\n            "}<span className="tk-keyword">revert</span> <span className="tk-func">ComplianceViolation</span>(from, to, risk);
{"\n"}
{"\n        "}<span className="tk-keyword">super</span>.<span className="tk-func">_update</span>(from, to, amount);
{"\n    "}&#125;
{"\n"}&#125;</pre>
        </div>
      </div>

      <p>API キーはない。レート制限はない。サービス依存はない。コンプライアンス・ロジックは転送自体と同じ実行コンテキスト内にある。トランザクションは有効か、そうでないかだ。「たぶん」はない。</p>

      <p>データ層は、対応するソースを定期的に更新します。同期はバックグラウンド処理であり、トランザクション実行中のオフチェーン要求ではありません。統合トランザクションは現在のオンチェーン状態を読み取り、その証拠の鮮度は直近の確認済み更新に依存します。</p>

      <p>これは<em>問う</em>ことと<em>知る</em>ことの違いだ。API モデルは問う。オンチェーン・モデルは知る。</p>

      <h2>カテゴリーの定義：オンチェーンリスクエンフォースメント</h2>

      <p>これには新しい名前が必要だ。「コンプライアンス API」は間違っている。「オラクルベース・コンプライアンス」も間違っている。私たちが構築しているものは<em>オンチェーンリスクエンフォースメント</em>だ。</p>

      <p>リスク・スクリーニングではなく、リスク・エンフォースメントだ。スクリーニングは、何かを見て決定することだ。エンフォースメントは、システム自身が決定することだ。スクリーニングはオプションだ。エンフォースメントは必須だ。</p>

      <p>オンチェーンであり、オフチェーンではない。ハイブリッドでもない。ブリッジでもない。エンフォースメント・ロジックは、それが統制するトランザクションと同じレイヤーで実行される。リスクデータはコンセンサス・データだ。ポリシー実行はコンセンサス実行だ。結果はコンセンサス的事実だ。</p>

      <p>これは新しいカテゴリーだ。コンプライアンス API 全体を完全に置き換えるわけではない——調査ツール、フォレンジック分析、レポーティングのニーズは常に存在する。だが、転送ポリシーのリアルタイム執行において、API は間違ったツールだ。四角い穴に丸い杭を打ち込むようなものだ。その穴は日々大きくなっている。</p>

      <p>重要なプラットフォーム——ステーブルコイン発行体、スマートコントラクト・ウォレット、RWA トークン化、エージェンティック・ペイメント・レール——は、コアリスク・コントロールを外部 API に依存することを許容できない。KYT 応答を待つ間、すべての転送を停止するステーブルコインはステーブルコインではない。それは手順が増えた銀行 API だ。コンプライアンスをサードパーティ・サービスに委任するスマートウォレットはスマートウォレットではない。バックドアのあるフロントエンドだ。</p>

      <p>未来は、自身のルールを執行するコントラクトだ。自身のトランザクションをスクリーニングするプロトコルだ。許可を求めないウォレット——既に答えを知っているからだ。</p>

      <p>FidesOrigin は、統合トランザクション向けに、決定論的な実行、検証可能な証拠、明示的な適用範囲を備え、対象となる実行経路で独立したオフチェーン要求を必要としないオンチェーン・リスク・エンジンを構築します。</p>

      <p>次世代のオンチェーン・ファイナンスを構築しているなら、コンプライアンス・ベンダーは必要ない。コンプライアンス・プロトコルが必要だ。</p>

      <p>暗号通貨コンプライアンスの API 時代は終わりを告げている。エンフォースメントの時代が始まっている。</p>
    </article>

    <div className="hr-fade"></div>


    <section className="blog-cta">
      <div className="container" style={{ "maxWidth": "600px" }}>
        <h2 className="h2" style={{ "marginBottom": "16px" }}>オンチェーンリスクエンフォースメントで構築</h2>
        <p className="lead" style={{ "marginBottom": "32px" }}>FidesOrigin は、ステーブルコイン、スマートウォレット、RWA プラットフォーム、エージェンティック・ペイメント・レールのためのネイティブ・オンチェーン・リスク・エンジンだ。</p>
        <div style={{ "display": "flex", "gap": "12px", "justifyContent": "center", "flexWrap": "wrap" }}>
          <Link href="/jp" className="btn btn-primary" prefetch={false}>
            FidesOrigin を探る
            <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 12l5-5-5-5" /></svg>
          </Link>
          <a href="mailto:contact@fidesorigin.com" className="btn btn-secondary">お問い合わせ</a>
        </div>
      </div>
    </section>

      <BlogNav locale="jp" back="ブログに戻る" prevLabel="前の記事" nextLabel="次の記事" prev={ { href: "/blog/mica-stablecoin-compliance", title: "" } }  />
    </>
  );
}
