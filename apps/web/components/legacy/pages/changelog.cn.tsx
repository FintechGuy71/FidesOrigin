import { StudioImage } from "@/components/art/Studio";
import { ReleaseHistory, ReleaseVersions, type ReleaseNotes } from "../ReleaseHistory";

const notes: ReleaseNotes = {
  "v3.3.5": [
    "官网验收归档",
    "归档浏览器验收、性能测试与生产监控证据。合约部署地址和 ABI 保持不变。",
  ],
  "v3.3.4": [
    "公开验证",
    "上线四语验证中心，分别展示数据库记录与链上档案数量。该版本的 450 项合约测试全部通过。",
  ],
  "v3.3.3": [
    "子图部署",
    "解决导致子图部署失败的依赖兼容问题。",
  ],
  "v3.3.2": [
    "系统验证",
    "调整每日检查、官网统计口径和构建验证。",
  ],
  "v3.3.1": [
    "SDK 发布",
    "REST SDK 软件包升至 v0.3.2，解决版本号冲突。",
  ],
  "v3.3.0": [
    "数据同步",
    "新增注册表和 Merkle 根更新后的回读校验，支持中断任务恢复。",
  ],
  "v3.2.0": [
    "运行时验证",
    "按批次核对实际更新量、跳过的记录和写入后仍有差异的地址。",
  ],
  "v3.1.1": [
    "英国制裁数据",
    "将英国数据源迁移至英国制裁名单（UKSL）。",
  ],
  "v3.1.0": [
    "Sepolia 合约发布",
    "8 月的版本记录了合约、API 网关和数据流程的 53 项修复。统计范围与 7 月内部工程审查不同。",
    "该版本的 449 项合约测试全部通过，其中包括 15 项新增回归测试。",
  ],
  "v2.8.0": [
    "钱包和多语言支持",
    "增加 Sepolia 钱包连接，改进地址查询，新增 15 个翻译页面。",
  ],
  "v2.7.0-A+": [
    "网站与子图",
    "网站支持四种语言，子图 v0.0.4 添加 Guard 实体。该版本通过了 391 项合约测试。",
  ],
  "v2.1.0": [
    "Guard 架构",
    "引入 PreTransactionGuard，支持交易前的只读检查。",
  ],
  "v2.0.0": [
    "钱包策略",
    "引入按钱包设置的规则、QuarantineVault 和 CompliantStableCoin（fUSD）。",
  ],
  "v1.0.0": [
    "首次发布",
    "加入 OFAC 名单核查和可编程策略。",
  ],
};

export default function ContentChangelogCN() {
  return (
    <>
      <section className="cl-hero fio-page-hero">
        <div className="container">
          <div className="page-study"><StudioImage subject="release" compact priority /></div>
          <div className="reveal">
            <p className="micro">更新日志</p>
            <h1 className="display">协议<span>演进</span></h1>
            <p className="lead" style={{ maxWidth: "600px", margin: "20px auto" }}>官网证据包、Sepolia 合约和 REST SDK 各自维护版本号。测试数量对应下方各次发布时的记录。</p>
            <ReleaseVersions candidate="候选版" />
          </div>
        </div>
      </section>
      <section className="section" style={{ paddingTop: 0 }}>
        <div className="container">
          <ReleaseHistory notes={notes} />
        </div>
      </section>
    </>
  );
}
