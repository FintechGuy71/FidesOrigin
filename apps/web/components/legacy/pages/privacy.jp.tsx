export default function ContentPrivacyJP() {
  return (
    <>
      <div className="legal-page">
    <div className="container">
      <h1>プライバシーポリシー</h1>
      <p className="last-updated">2026年12月16日 更新</p>

      <section className="legal-section">
        <h2>1. 概要</h2>
        <p>FidesOrigin はウェブサイト、オフチェーンのアドレス照会サービス、Sepolia テストネット上のスマートコントラクトを提供しています。本ポリシーでは各サービスでのデータの取り扱いを説明します。</p>
      </section>

      <section className="legal-section">
        <h2>2. 収集する情報</h2>
        <p><strong>アドレス照会</strong> 公開照会では、ブラウザから /api/v1/public/risk-check のリクエスト URL にアドレスとネットワークを含めて送信します。サーバーは公開されたオンチェーンデータを参照し、ネットワークごとにアドレスの記録をオフチェーンで作成または更新して、リスクスコア、レベル、要因をキャッシュすることがあります。リクエスト情報がログに残る場合があります。照会でトランザクションが送信されることはありません。</p>
        <p><strong>お問い合わせ</strong> ご返信のため、/api/v1/contact に送信された氏名、勤務先のメールアドレス、メッセージと、任意で入力された会社名・用途を保存します。送信日時とサーバーが受け取った IP アドレスも記録します。</p>
        <p><strong>認証とアクセス管理</strong> 管理者のログイン時にユーザー名とパスワードを処理します。また、セッショントークン、制限付き API の API キー、ログイン試行履歴を扱います。不正利用を防ぐため、IP アドレスごとにリクエスト数を制限します。</p>
        <p><strong>ウォレット接続</strong> 接続するとコントラクト照会のために公開アドレスとネットワークを読み取ります。Sepolia への切り替えをお願いする場合があります。照会には取引の署名も秘密鍵も不要です。公開されたブロックチェーンの記録は、本サービスとは別に引き続き閲覧できます。</p>
        <p><strong>Web Vitals と信頼性</strong> Plausible に指標名、値、評価、ページのパス、ナビゲーションの種類を送信します。クライアントエラーではエラー種別とページのパスを記録します。これらの分析イベントには、照会アドレス、フォーム内容、クエリ文字列、エラーメッセージ、スタック、読み込みに失敗した URL、永続的なユーザー識別子、性能測定の詳細データを含めません。</p>
      </section>

      <section className="legal-section">
        <h2>3. 情報の利用方法</h2>
        <ul>
          <li>サービスの提供と改善</li>
          <li>サポートリクエストへの対応</li>
          <li>ウェブサイト使用パターンの分析</li>
          <li>法的義務の遵守</li>
        </ul>
      </section>

      <section className="legal-section">
        <h2>4. Cookie</h2>
        <p>管理者のセッションとリクエストの検証には必要な Cookie を使用します。セッショントークンは HttpOnly Cookie に保存します。Cookie を無効にするとログインに影響する場合があります。ブラウザは直近に確認した公開統計値をセッションストレージにも保存します。広告用の追跡 Cookie は使いません。</p>
      </section>

      <section className="legal-section">
        <h2>5. 第三者サービス</h2>
        <ul>
          <li>Vercel はウェブサイトと API ゲートウェイを、Render はバックエンドをホストします。</li>
          <li>Plausible はパフォーマンスや信頼性のデータを処理します。</li>
          <li>The Graph はオンチェーンデータを索引化し、RPC 事業者はブロックチェーンへの照会を処理します。アドレス照会ページでは、公開 API から有効な結果が返らない場合、ブラウザがアドレスを The Graph に直接送信し、公開されている Sepolia の登録情報を取得することがあります。</li>
          <li>有効にした場合、Resend や Webhook サービスを通じてお問い合わせを通知します。連絡先、メッセージ、IP アドレスが通知に含まれることがあります。リスクの通知には対象のアドレスや指標も含まれる場合があります。</li>
        </ul>
      </section>

      <section className="legal-section">
        <h2>6. データセキュリティ</h2>
        <p>お問い合わせの記録や制限付きサービスにはアクセス制御を設けています。公開照会やお問い合わせフォームには秘密鍵や API キーを入力しないでください。</p>
      </section>

      <section className="legal-section">
        <h2>7. ユーザーの権利</h2>
        <p>管轄区域によっては、個人データへのアクセス、訂正、削除の権利がある場合があります。<a href="mailto:privacy@fidesorigin.com">privacy@fidesorigin.com</a> までご連絡ください。</p>
      </section>

      <section className="legal-section">
        <h2>8. ポリシーの変更</h2>
        <p>本ポリシーは随時更新される場合があります。変更は更新日付と共に本ページに掲載されます。</p>
      </section>

      <section className="legal-section">
        <h2>9. お問い合わせ</h2>
        <p>プライバシーに関するご質問は <a href="mailto:privacy@fidesorigin.com">privacy@fidesorigin.com</a> まで。</p>
      </section>
    </div>
  </div>
    </>
  );
}
