import ContactPage, { type ContactCopy } from '../ContactPage';

const copy: ContactCopy = {
  label: '联系我们',
  heading: ['聊聊你的', '接入需求'],
  lead: '想预约演示或评估技术方案？请告诉我们你正在考虑的资产类型、接入方式和部署环境。',
  form: {
    name: '姓名',
    nameExample: '张明',
    email: '工作邮箱',
    company: '公司名称',
    companyExample: '公司或团队名称',
    useCase: '应用场景',
    choose: '请选择应用场景',
    stablecoin: '稳定币发行',
    rwa: '真实世界资产代币化（RWA）',
    wallet: '智能钱包',
    defi: 'DeFi 协议',
    other: '其他',
    message: '留言',
    prompt: '简单介绍你的项目，以及需要满足的合规要求。',
    send: '发送留言',
    sending: '正在发送…',
    success: '留言已收到。',
    draft: '已收到之前的留言，后续修改尚未发送。',
    receipt: '回执编号',
    invalid: '请检查填写的内容后重新提交。',
    rateLimit: '提交次数过多，请稍后再试。',
    server: '服务暂时不可用，请稍后再试。',
    timeout: '请求超时，系统未自动重发。请稍后再试。',
    network: '网络连接异常，系统未自动重发。请检查网络后再试。',
    fallback: '也可以发邮件至',
    emailUs: '如需通过邮件联系，请发送至',
  },
  scope: '评估范围',
  guide: '留言中可以说明这三点',
  points: [
    [
      '资产与接入方式',
      '说明涉及的代币、钱包或协议，以及需要覆盖的铸造、转账、用户操作、管理或升级调用。',
    ],
    ['策略与数据来源', '列出策略依据、名单来源、更新频率，以及数据不可用时希望如何处理。'],
    ['证据与部署限制', '说明需要保留的交易回执、审计记录，以及对测试覆盖范围和部署环境的要求。'],
  ],
  review: '团队可以协助评估技术适配性与接入范围。法律、许可和生产服务承诺需另行审查并达成协议。',
  technical: '技术资料',
  resources: '查看源码与部署信息',
  githubText: '查看合约源码、SDK 和技术文档。',
  githubLink: '前往 GitHub',
  docs: '开发文档',
  docsText: '了解 API、SDK 和当前的 Sepolia 测试网部署。',
  docsLink: '阅读文档',
  email: '电子邮件',
  emailText: '合作、媒体与一般咨询均可通过邮件联系。',
};

export default function ContentContactCN() {
  return <ContactPage lang="cn" copy={copy} />;
}
