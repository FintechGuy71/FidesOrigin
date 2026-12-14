import Image from "@/components/ArtImage";

export default function ContentSecurityJP() {
  return (
    <>
      <section className="sec-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" src="/art/security-review.webp" alt="" width={1024} height={900} priority />
        <div className="reveal">
          <p className="micro">セキュリティ</p>
          <h1 className="display"><span className="security-title-main">レビュー記録、</span><span>公開証拠</span></h1>
          <p className="lead" style={{ "maxWidth": "600px", "margin": "20px auto 0" }}>範囲ごとに指摘事項を追跡した、文書化された 3 回のエンジニアリングレビュー。レポートと現在のテスト証拠を確認してください。いかなるレビューもすべてのリスクを排除するものではありません。</p>
        </div>
        <div className="audit-stats reveal">
          <div className="audit-stat">
            <div className="num">3</div>
            <div className="label">レビュー回数</div>
          </div>
          <div className="audit-stat">
            <div className="num">300+</div>
            <div className="label">対応済み指摘事項</div>
          </div>
          <div className="audit-stat">
            <div className="num">450</div>
            <div className="label">コントラクトテスト</div>
          </div>
          <div className="audit-stat">
            <div className="num">0</div>
            <div className="label">重大指摘の未解決</div>
          </div>
        </div>
      </div>
    </section>

    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">エンジニアリングレビュー記録</p>
          <h2 className="h2 section-title">範囲を定めたエンジニアリングレビュー</h2>
        </div>

        <div className="audit-card reveal">
          <div className="audit-card-header">
            <h3>第 1 回——エンジニアリングレビュー</h3>
            <span className="audit-badge badge-success">完了</span>
          </div>
          <p style={{ "color": "var(--text-secondary)", "fontSize": "0.875rem", "marginBottom": "16px" }}>アクセス制御、ストレージ、経済的な障害経路を対象としたスマートコントラクトレビュー。この範囲で 158 件の指摘事項を記録しました。</p>
          <ul className="audit-list">
            <li><span className="severity sev-critical">重大</span> BaseFacet における Diamond Storage の衝突 — Diamond Storage パターンへの移行により解決</li>
            <li><span className="severity sev-high">高</span> claimFunds のオーバーフローパニック — タイムスタンプ計算のオーバーフローを修正</li>
            <li><span className="severity sev-high">高</span> postTransferHook のアクセス制御 — 適切な権限チェックを復元</li>
            <li><span className="severity sev-medium">中</span> DiamondCut 提案のキャンセル — cancelDiamondCutProposal() を追加</li>
            <li><span className="severity sev-medium">中</span> CompliantStableCoin のサイレント失敗 — OPERATOR_ROLE への依存を解消</li>
          </ul>
        </div>

        <div className="audit-card reveal">
          <div className="audit-card-header">
            <h3>第 2 回——エンジニアリングレビュー</h3>
            <span className="audit-badge badge-success">完了</span>
          </div>
          <p style={{ "color": "var(--text-secondary)", "fontSize": "0.875rem", "marginBottom": "16px" }}>フロントエンド、バックエンド、インフラストラクチャのレビュー。この範囲で 117 件以上の指摘事項を解決済みとして記録しました。</p>
          <ul className="audit-list">
            <li><span className="severity sev-high">高</span> CacheService.get() のクラッシュ — 無効な .decode() 呼び出しを削除</li>
            <li><span className="severity sev-high">高</span> JWT トークンの型検証 — 型チェックを追加</li>
            <li><span className="severity sev-medium">中</span> ContextVar シングルトンの修正 — モジュールレベルのインスタンスに変更</li>
            <li><span className="severity sev-medium">中</span> ログインレスポンスの検証 — Pydantic スキーマを修正</li>
            <li><span className="severity sev-medium">中</span> WebSocket の事前認証 — 接続数の制限を追加</li>
          </ul>
        </div>

        <div className="audit-card reveal">
          <div className="audit-card-header">
            <h3>第 3 回——ベストプラクティスレビュー</h3>
            <span className="audit-badge badge-success">完了</span>
          </div>
          <p style={{ "color": "var(--text-secondary)", "fontSize": "0.875rem", "marginBottom": "16px" }}>CertiK、OpenZeppelin、Stripe、CNCF、NIST が公開するガイダンスにチェックをマッピングしました。これらの組織が本レビューを実施したわけではありません。この範囲で 28 件以上の指摘事項を解決しました。</p>
          <ul className="audit-list">
            <li><span className="severity sev-medium">中</span> K8s Role の権限 — 特定の Secret 取得のみに制限</li>
            <li><span className="severity sev-medium">中</span> コンテナイメージの固定 — BASE_IMAGE build-arg を追加</li>
            <li><span className="severity sev-low">低</span> CI 監査の厳格化 — pnpm audit から || true を削除</li>
            <li><span className="severity sev-low">低</span> Git の整理 — デプロイ成果物を .gitignore に追加</li>
            <li><span className="severity sev-low">低</span> CSP nonce の生成 — ハードコードではなくリクエスト単位で生成</li>
          </ul>
        </div>
      </div>
    </section>

    <section className="section">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">セキュリティ機能</p>
          <h2 className="h2 section-title">多層防御</h2>
        </div>
        <div className="security-grid">
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" /></svg>
            </div>
            <h3>ロールベースのガバナンス</h3>
            <p>コントラクト管理には明示的なロールが使われ、実装済みの経路ではタイムロック付き操作が使われます。統合前に、デプロイ済みのロール保持者と操作ごとの遅延を確認してください。</p>
          </div>
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" /></svg>
            </div>
            <h3>操作ごとのタイムロック</h3>
            <p>機微操作には、それぞれの遅延と緊急経路が定義されています。すべての操作に共通の遅延があると仮定せず、現在のコントラクトで値を確認してください。</p>
          </div>
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
            </div>
            <h3>公開検証とモニタリング</h3>
            <p>検証センター、公開統計、リリース証拠で現在の状態を確認できます。監視範囲とアラートのタイミングは、設定されたデプロイによって異なります。</p>
          </div>
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
            </div>
            <h3>検査可能なソース</h3>
            <p>コントラクトのソースコードとデプロイ参照は公開されています。該当するブロックエクスプローラーでコンパイラ設定と検証ステータスを確認してください。</p>
          </div>
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4m0 5c0 2.21-3.582 4-8 4s-8-1.79-8-4" /></svg>
            </div>
            <h3>アップグレード境界</h3>
            <p>Diamond とプロキシベースのコンポーネントには、明示的なアップグレード経路とストレージ上の考慮事項があります。アップグレード可能性自体がリスクを伴うため、テスト済みのガバナンスが必要です。</p>
          </div>
          <div className="security-item reveal">
            <div className="security-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>
            </div>
            <h3>最小権限アクセス</h3>
            <p>OpenZeppelin AccessControl は権限を分離しますが、管理者キーは依然としてセキュリティ上重要です。最小権限を適用し、ロール割り当てを確認してください。</p>
          </div>
        </div>
      </div>
    </section>
    </>
  );
}
