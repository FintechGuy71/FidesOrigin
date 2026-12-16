import Link from "next/link";
import Image from "@/components/ArtImage";

export default function ContentUseCasesStablecoinComplianceCN() {
  return (
    <>
      <section className="uc-hero fio-page-hero fio-art-hero">
      <div className="container">
        <Image className="editorial-hero-art" subject="use-case-stablecoin" lang="cn" priority />
        <div className="reveal">
          <p className="micro">应用场景</p>
          <h1 className="display">稳定币<br /><span>执行控制</span></h1>
          <p className="lead" style={{ "maxWidth": "700px", "marginTop": "20px" }}>为覆盖的铸造、销毁与转账路径配置代币级限额、KYC 状态和风险引擎钩子。将经审查的义务映射到已启用的控制、数据来源与留存的证据。</p>
        </div>
      </div>
    </section>

    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container">
        <div className="uc-grid">
          <div className="reveal">
            <h2 className="h2">挑战</h2>
            <p className="body-sm" style={{ "marginTop": "16px" }}>稳定币控制跨越代币合约、身份提供方、风险数据源和运营流程。团队必须确定适用义务，以及每项义务由哪个组件提供证据。</p>
            <p className="body-sm" style={{ "marginTop": "16px" }}>链上钩子可以在覆盖的调用中执行已配置策略。制裁名单覆盖、储备管理、旅行规则数据交换和发行方授权仍需独立集成与法律审查。</p>

            <h2 className="h2" style={{ "marginTop": "48px" }}>解决方案</h2>
            <ul className="uc-checklist" style={{ "marginTop": "16px" }}>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 覆盖的转账、铸造和销毁路径调用已配置的控制</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 引擎与本地策略独立开关，并明确停用状态</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 在适用路径执行交易限额、日限额和接收方 KYC 检查</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 风险注册表集成，明确数据来源与更新责任人</li>
              <li><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> 用于独立审查的事件与交易回执</li>
            </ul>
          </div>
          <div className="reveal">
            <div className="uc-code fio-ticks">
              <div className="uc-code-header">
                <span>CompliantStableCoin.sol</span>
                <span>Solidity ^0.8.20</span>
              </div>
              <pre tabIndex={0}><span className="comment">// Source-aligned constructor excerpt</span>
{"\n"}<span className="kw">contract</span> <span className="type">MyStableCoin</span> <span className="kw">is</span> <span className="type">CompliantStableCoin</span> &#123;
{"\n"}
{"\n    "}<span className="kw">constructor</span>(<span className="kw">address</span> engine)
{"\n        "}<span className="type">CompliantStableCoin</span>(
{"\n            "}<span className="str">"MyStable"</span>,
{"\n            "}<span className="str">"MST"</span>,
{"\n            "}engine
{"\n        "}) &#123;&#125;
{"\n"}
{"\n    "}<span className="comment">// Base: 6 decimals; role-controlled mint and burn</span>
{"\n    "}<span className="comment">// Engine and local-policy switches are independent</span>
{"\n"}&#125;</pre>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">集成范围</p>
          <h2 className="h2 section-title">代币控制与运营边界</h2>
        </div>
        <div className="uc-features">
          <div className="uc-feature reveal">
            <h3>MiCA 义务映射</h3>
            <p>将储备证据要求与代币策略和筛查钩子分别记录，并完成针对具体司法辖区的法律与运营审查。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>中国香港要求映射</h3>
            <p>将经审查的发行方义务映射为技术控制与运营证据。许可和发行方流程仍在代币合约之外。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>制裁数据集成</h3>
            <p>为覆盖的调用配置基于注册表的地址筛查，明确数据来源、更新责任人及数据不可用或过期时的处理方式。</p>
          </div>
          <div className="uc-feature reveal">
            <h3>旅行规则集成边界</h3>
            <p>汇款人与收款人数据交换及 VASP 尽职调查需要独立流程。代币钩子本身并不实现旅行规则。</p>
          </div>
        </div>
      </div>
    </section>

    <section className="section">
      <div className="container">
        <div className="cta-section reveal">
          <h2 className="h1">评估稳定币集成</h2>
          <p>核对代币源码、已启用的策略开关、数据来源，以及发行模式所需的链下证据。</p>
          <div className="cta-buttons">
            <a href="https://github.com/FintechGuy71/FidesOrigin/blob/main/apps/contracts/contracts/examples/CompliantStableCoin.sol" target="_blank" rel="noreferrer" className="btn btn-primary">查看合约源码</a>
            <Link href="/cn/contact" className="btn btn-secondary" prefetch={false}>联系技术团队</Link>
          </div>
        </div>
      </div>
    </section>
    </>
  );
}
