import ContactPage, { type ContactCopy } from '../ContactPage';

const copy: ContactCopy = {
  label: '聯絡我們',
  heading: ['談談你的', '整合需求'],
  lead: '想預約示範或評估技術方案嗎？請告訴我們你正在考慮的資產類型、整合方式與部署環境。',
  form: {
    name: '姓名',
    nameExample: '陳怡安',
    email: '工作信箱',
    company: '公司名稱',
    companyExample: '公司或團隊名稱',
    useCase: '應用情境',
    choose: '請選擇應用情境',
    stablecoin: '穩定幣發行',
    rwa: '實體資產代幣化（RWA）',
    wallet: '智慧錢包',
    defi: 'DeFi 協議',
    other: '其他',
    message: '留言',
    prompt: '請簡述你的專案和需要滿足的合規要求。',
    send: '送出留言',
    sending: '傳送中…',
    success: '我們已收到你的留言。',
    draft: '已收到先前的留言，後續修改尚未送出。',
    receipt: '收件編號',
    invalid: '請檢查填寫的內容後重新送出。',
    rateLimit: '送出次數過多，請稍後再試。',
    server: '服務暫時無法使用，請稍後再試。',
    timeout: '請求逾時，系統未自動重送。請稍後再試。',
    network: '網路連線異常，系統未自動重送。請確認連線後再試。',
    fallback: '也可以寄信至',
    emailUs: '如需透過電子郵件聯絡，請寄至',
  },
  scope: '評估範圍',
  guide: '留言中可以說明這三點',
  points: [
    [
      '資產與整合方式',
      '說明涉及的代幣、錢包或協議，並列出需要涵蓋的鑄造、轉帳、使用者操作、管理或升級呼叫。',
    ],
    ['策略與資料來源', '列出策略依據、名單來源、更新頻率，以及資料無法取得時的處理方式。'],
    ['佐證與部署限制', '說明需要保留的交易收據、稽核紀錄，以及對測試涵蓋範圍和部署環境的要求。'],
  ],
  review:
    '團隊可協助評估技術適用性與整合範圍。法律、授權和正式環境的服務承諾需另行審查並達成協議。',
  technical: '技術資料',
  resources: '查看原始碼與部署資訊',
  githubText: '檢視合約原始碼、SDK 與技術文件。',
  githubLink: '前往 GitHub',
  docs: '開發文件',
  docsText: '瞭解 API、SDK 與目前的 Sepolia 測試網部署。',
  docsLink: '閱讀文件',
  email: '電子郵件',
  emailText: '如有合作、媒體或一般問題，歡迎來信。',
};

export default function ContentContactTW() {
  return <ContactPage lang="tw" copy={copy} />;
}
