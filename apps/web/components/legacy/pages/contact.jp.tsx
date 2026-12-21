import ContactPage, { type ContactCopy } from '../ContactPage';

const copy: ContactCopy = {
  label: 'お問い合わせ',
  heading: ['連携について', 'ご相談ください'],
  lead: 'デモのご希望や技術的なご相談を承ります。検討中の資産、連携方法、導入環境をお知らせください。',
  form: {
    name: 'お名前',
    nameExample: '山田 太郎',
    email: '勤務先のメールアドレス',
    company: '会社名',
    companyExample: '会社名またはチーム名',
    useCase: '用途',
    choose: '用途を選択してください',
    stablecoin: 'ステーブルコインの発行',
    rwa: '実物資産のトークン化（RWA）',
    wallet: 'スマートウォレット',
    defi: 'DeFi プロトコル',
    other: 'その他',
    message: 'お問い合わせ内容',
    prompt: 'プロジェクトの概要やコンプライアンス上の要件をご記入ください。',
    send: '送信する',
    sending: '送信中…',
    success: 'お問い合わせを受け付けました。',
    draft: '先ほどのお問い合わせを受け付けました。その後の変更は送信されていません。',
    receipt: '受付番号',
    invalid: '入力内容をご確認のうえ、もう一度送信してください。',
    rateLimit: '送信回数が上限に達しました。時間をおいてお試しください。',
    server: '現在サービスをご利用いただけません。時間をおいてお試しください。',
    timeout: '通信がタイムアウトしました。自動再送は行っていません。時間をおいてお試しください。',
    network: '通信に失敗しました。自動再送は行っていません。接続をご確認ください。',
    fallback: 'メールでのお問い合わせ先',
    emailUs: 'メールでのお問い合わせも受け付けています。',
  },
  scope: '検討の範囲',
  guide: 'ご相談の際にお知らせいただきたいこと',
  points: [
    [
      '対象資産と連携方法',
      '対象のトークン、ウォレット、プロトコルと、発行、送金、ユーザー操作、管理、アップグレードなど対象とする呼び出しをお知らせください。',
    ],
    [
      'ポリシーとデータソース',
      '判定に使う情報や参照リスト、更新頻度、データを取得できない場合の処理方法をご記入ください。',
    ],
    [
      '必要な記録と導入条件',
      '取引のレシートや監査証跡、テストの範囲、導入環境の制約などをお聞かせください。',
    ],
  ],
  review:
    '技術的な適合性と連携範囲を確認します。法務、ライセンス、本番サービスの提供条件については、別途審査と合意が必要です。',
  technical: '技術資料',
  resources: 'ソースコードとデプロイ情報',
  githubText: 'コントラクトのソースコード、SDK、ドキュメントをご覧いただけます。',
  githubLink: 'GitHub で見る',
  docs: 'ドキュメント',
  docsText: 'API、SDK、現在の Sepolia テストネットへのデプロイ状況をご確認ください。',
  docsLink: '資料を読む',
  email: 'メール',
  emailText: '提携や取材のご依頼、一般的なご質問も承ります。',
};

export default function ContentContactJP() {
  return <ContactPage lang="jp" copy={copy} />;
}
