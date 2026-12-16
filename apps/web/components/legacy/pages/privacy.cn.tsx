export default function ContentPrivacyCN() {
  return (
    <>
      <div className="legal-page">
    <div className="container">
      <h1>隐私政策</h1>
      <p className="last-updated">更新于 2026 年 12 月 16 日</p>

      <section className="legal-section">
        <h2>1. 概述</h2>
        <p>FidesOrigin 提供网站、链下地址筛查服务和 Sepolia 测试网智能合约。本政策说明这些服务如何处理数据。</p>
      </section>

      <section className="legal-section">
        <h2>2. 我们收集的信息</h2>
        <p><strong>地址筛查</strong> 提交公开查询时，浏览器会通过 /api/v1/public/risk-check 的请求网址发送地址及网络。后端可读取公开链上数据，在链下创建或更新相应网络中的地址记录，并缓存风险评分、等级和因素。服务日志可能包含请求信息。查询不会发起链上交易。</p>
        <p><strong>联系表单</strong> 我们会保存通过 /api/v1/contact 提交的姓名、工作邮箱、留言，以及您选填的公司和使用场景，以便回复。记录还包括提交时间和服务端可见的 IP 地址。</p>
        <p><strong>账号和访问控制</strong> 我们在管理员登录时处理用户名和密码，并处理会话令牌、受限接口的 API 密钥和登录尝试记录。我们根据请求的 IP 地址控制访问频率，防止滥用。</p>
        <p><strong>钱包和网络</strong> 您连接钱包后，网站会读取公开地址及网络，以查询合约，必要时会提示您切换至 Sepolia。查询无需交易签名或私钥。公开的区块链记录独立于本服务，仍可在链上查阅。</p>
        <p><strong>Web Vitals 与可靠性</strong> Plausible 接收性能指标名称、数值、评级、页面路径和导航类型。客户端错误事件记录错误类别和页面路径。这些分析事件不包含待查地址、表单内容、查询字符串、错误消息、堆栈、失败资源网址、持久用户标识或性能条目详情。</p>
      </section>

      <section className="legal-section">
        <h2>3. 我们如何使用信息</h2>
        <ul>
          <li>提供和改进我们的服务</li>
          <li>响应支持请求</li>
          <li>分析网站使用模式</li>
          <li>遵守法律义务</li>
        </ul>
      </section>

      <section className="legal-section">
        <h2>4. Cookie</h2>
        <p>我们使用必要的 Cookie 维持管理员会话并验证请求。会话令牌使用 HttpOnly Cookie。禁用 Cookie 可能影响登录。浏览器还会在本次会话中缓存上次核实的公开统计值。我们不使用广告跟踪 Cookie。</p>
      </section>

      <section className="legal-section">
        <h2>5. 第三方服务</h2>
        <ul>
          <li>Vercel 托管网站和 API 网关，Render 托管后端服务。</li>
          <li>Plausible 处理性能和可靠性事件。</li>
          <li>The Graph 索引链上数据，RPC 服务商处理链上读取请求。在地址查询页，若公开 API 无法返回可用结果，浏览器可能直接向 The Graph 发送该地址，查询其公开的 Sepolia 档案。</li>
          <li>启用后，Resend 和 Webhook 服务可发送咨询通知，内容可能包括联系方式、留言和 IP 地址。配置的风险告警还可能包含待查地址及风险指标。</li>
        </ul>
      </section>

      <section className="legal-section">
        <h2>6. 数据安全</h2>
        <p>我们通过访问控制保护已保存的咨询记录和受限服务。请勿在公开查询或联系表单中提交私钥或 API 密钥。</p>
      </section>

      <section className="legal-section">
        <h2>7. 您的权利</h2>
        <p>根据您所在的司法管辖区，您可能有权访问、更正或删除您的个人数据。请联系 <a href="mailto:privacy@fidesorigin.com">privacy@fidesorigin.com</a>。</p>
      </section>

      <section className="legal-section">
        <h2>8. 政策变更</h2>
        <p>我们可能会不时更新本政策。变更将发布在此页面上，并更新日期。</p>
      </section>

      <section className="legal-section">
        <h2>9. 联系我们</h2>
        <p>隐私相关问题请联系 <a href="mailto:privacy@fidesorigin.com">privacy@fidesorigin.com</a>。</p>
      </section>
    </div>
  </div>
    </>
  );
}
