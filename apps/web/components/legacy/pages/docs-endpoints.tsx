const messages = {
  en: {
    copy: 'Copy',
    request: 'Example request',
    response: 'Example response',
    excerpt: 'Example response fields',
    public: 'Public data',
    protected: 'Authenticated requests',
    admin: 'Administrator dashboard',
    intro:
      'These public endpoints require no API key. The examples use fictional data to show the response format.',
    stats:
      'Earlier releases counted every database row. With sepolia-tagged-v1, risk_addresses_total counts each Sepolia address once, ignoring case. A record must be CONFIRMED, have a score above 0 and at most 100 and a known risk level, and carry matching source and category tags. Unmatched lookups and static fallback tags do not qualify.',
    statsNotes:
      'The sources field counts stored tags. A sanctions-related tag alone does not confirm a sanctions match. Community fraud reports count independently. Lists may have changed since import, and one address can match several lists. Add sanctions_addresses and phishing_addresses, then subtract overlap_addresses. risk_addresses_high counts HIGH or CRITICAL addresses in that union. blocked_today counts HIGH or CRITICAL events since midnight UTC.',
    profiles:
      'Number of Sepolia RiskRegistry profiles indexed by the subgraph. Indexing can lag the latest block.',
    lookup:
      'Supply an address. The optional lang parameter (en, cn, tw, jp) localizes built-in factor descriptions. UNKNOWN means there is insufficient evidence to assign a risk level. A score of zero does not clear a transfer.',
    network:
      'For a single lookup, use chain=sepolia or chainId=11155111. Omit both to use Sepolia. Conflicting values return 400. The optional amount is reserved.',
    detail: 'Retrieve the address record and its available risk evidence.',
    query: 'Pass address as a query parameter to retrieve the same risk detail.',
    batch:
      'Submit 1–100 addresses and an optional numeric chainId (default 11155111). Check errors and failed for rejected entries. UNKNOWN may also indicate an incomplete assessment.',
    rules:
      'List rules with limit (1–100, default 50) and offset (a multiple of limit). Filter by category or rule_type.',
    create:
      'Rule changes require write access. Use a registered strategy and its condition object. The gateway rejects legacy conditions and actions arrays.',
    edit: 'Update an existing rule by its numeric ID.',
    remove: 'Remove a rule by its numeric ID.',
    dashboard:
      'Requires an administrator session or admin JWT. The /monitor/stats alias returns the same dashboard metrics. Use /public/stats for public figures.',
    stream: 'Public WebSocket streaming is not enabled on the hosted gateway.',
  },
  cn: {
    copy: '复制',
    request: '请求示例',
    response: '响应示例',
    excerpt: '响应示例节选',
    public: '公开数据',
    protected: '需密钥的接口',
    admin: '管理员看板',
    intro: '以下公开接口无需密钥。示例使用虚构数据说明返回格式。',
    stats:
      '旧版统计数据库全表行数。采用 sepolia-tagged-v1 后，risk_addresses_total 仅统计 Sepolia 地址，统一转为小写后去重。记录须为 CONFIRMED、评分大于零且不超过 100、风险等级已知，且来源与类别标签相符。未命中查询和仅带静态备用来源标签的记录均不计入。',
    statsNotes:
      'sources 汇总库内标签。制裁相关标签不能单独证明制裁命中，社区诈骗来源独立计入。同一地址可能出现在多份名单中，名单也可能在导入后更新。总数等于带制裁相关标签的地址数加上钓鱼地址数，再减去两类重叠地址数。risk_addresses_high 统计其中评级为 HIGH 或 CRITICAL 的地址。blocked_today 统计自 UTC 零点以来这两级的风险事件数。',
    profiles: '子图已索引的 Sepolia RiskRegistry 链上档案数。索引进度可能滞后于最新区块。',
    lookup:
      '传入 address 查询地址。可用 lang（en、cn、tw、jp）指定内置风险因子说明的语言。UNKNOWN 表示证据不足，无法确定风险等级。零分不代表转账获准。',
    network:
      '单地址查询可传 chain=sepolia 或 chainId=11155111，省略时默认使用 Sepolia。两者冲突时返回 400。amount 是预留参数。',
    detail: '获取地址记录及现有风险依据。',
    query: '通过查询参数 address 获取相同的风险详情。',
    batch:
      '每批提交 1 至 100 个地址。chainId 为可选数字，默认 11155111。请检查 errors 和 failed 中的无效项。评估未完成时也可能返回 UNKNOWN。',
    rules:
      '通过 limit（1 至 100，默认 50）和 offset（limit 的整数倍）分页。可按 category 或 rule_type 筛选。',
    create:
      '修改规则需要写入权限。请使用已注册的策略及对应的 condition 对象。网关会拒绝旧版 conditions 和 actions 数组。',
    edit: '按数字 ID 更新规则。',
    remove: '按数字 ID 删除规则。',
    dashboard:
      '需要管理员会话或管理员 JWT。别名 /monitor/stats 返回同一组看板指标。公开数据请使用 /public/stats。',
    stream: '公网网关未开放 WebSocket 流式连接。',
  },
  tw: {
    copy: '複製',
    request: '請求範例',
    response: '回應範例',
    excerpt: '回應範例節錄',
    public: '公開資料',
    protected: '需金鑰的介面',
    admin: '管理員儀表板',
    intro: '以下公開介面無需金鑰。範例使用虛構資料說明回應格式。',
    stats:
      '舊版統計資料表的所有紀錄。採用 sepolia-tagged-v1 後，risk_addresses_total 僅計算 Sepolia 地址，統一轉為小寫後排除重複項目。紀錄須為 CONFIRMED、評分大於零且不超過 100、風險等級已知，且來源與類別標籤相符。查無相符資料的查詢及僅帶有靜態備援來源標籤的紀錄均不列入。',
    statsNotes:
      'sources 彙整資料庫中的標籤。單憑制裁相關標籤無法確認制裁命中，社群詐騙通報獨立計入。同一地址可能出現在多份名單中，名單也可能在匯入後更新。總數為帶有制裁相關標籤的地址數加上釣魚地址數，再扣除兩類重複的地址數。risk_addresses_high 計算其中評級為 HIGH 或 CRITICAL 的地址。blocked_today 統計自 UTC 零時以來這兩級的風險事件數。',
    profiles: '子圖已索引的 Sepolia RiskRegistry 鏈上檔案數。索引進度可能落後於最新區塊。',
    lookup:
      '傳入 address 查詢地址。可用 lang（en、cn、tw、jp）指定內建風險因子說明的語言。UNKNOWN 表示證據不足，無法確定風險等級。零分不代表轉帳獲准。',
    network:
      '單一地址查詢可傳入 chain=sepolia 或 chainId=11155111，省略時預設使用 Sepolia。兩者衝突時回傳 400。amount 為預留參數。',
    detail: '取得地址紀錄及現有風險依據。',
    query: '透過查詢參數 address 取得相同的風險詳情。',
    batch:
      '每批送出 1 至 100 個地址。chainId 為選填數字，預設 11155111。請檢查 errors 和 failed 中的無效項目。評估未完成時也可能回傳 UNKNOWN。',
    rules:
      '以 limit（1 至 100，預設 50）和 offset（limit 的整數倍）分頁。可依 category 或 rule_type 篩選。',
    create:
      '修改規則需要寫入權限。請使用已註冊的策略及對應的 condition 物件。閘道會拒絕舊版 conditions 和 actions 陣列。',
    edit: '依數字 ID 更新規則。',
    remove: '依數字 ID 刪除規則。',
    dashboard:
      '需要管理員工作階段或管理員 JWT。別名 /monitor/stats 回傳相同的儀表板指標。公開資料請使用 /public/stats。',
    stream: '公開閘道未開放 WebSocket 串流。',
  },
  jp: {
    copy: 'コピー',
    request: 'リクエスト例',
    response: 'レスポンス例',
    excerpt: 'レスポンス例の抜粋',
    public: '公開データ',
    protected: 'API キーが必要なリクエスト',
    admin: '管理者ダッシュボード',
    intro:
      '以下の公開 API はキーなしで利用できます。レスポンスの形式を架空のデータで示します。',
    stats:
      '旧版ではデータベースの全行を集計していました。sepolia-tagged-v1 の risk_addresses_total は、Sepolia のアドレスを小文字に統一し、重複を除いて集計します。対象は CONFIRMED で、スコアが 0 を超え 100 以下で、リスク区分が判明し、情報源と分類のタグが一致する記録です。該当情報のない照会や静的な予備データのみの記録は含みません。',
    statsNotes:
      'sources は保存されたタグの集計です。制裁関連タグだけで制裁対象と確定することはできません。詐欺の通報は別途集計します。複数のリストに同じアドレスが載ることがあり、取り込み後にリストが更新される場合もあります。制裁関連タグとフィッシングの件数を足し、両方に該当する件数を引くと総数になります。risk_addresses_high はこのうち HIGH または CRITICAL のアドレス数、blocked_today は UTC 0 時以降の両区分のリスクイベント数です。',
    profiles:
      'サブグラフが索引化した Sepolia RiskRegistry のプロファイル数です。最新ブロックの反映には時間がかかる場合があります。',
    lookup:
      'address でアドレスを指定します。lang（en、cn、tw、jp）で組み込みリスク要因の説明言語を選択できます。UNKNOWN はリスクを判定する証拠が不足している状態です。スコアが 0 でも送金が承認されたとは限りません。',
    network:
      '単一アドレスの照会には chain=sepolia または chainId=11155111 を指定します。省略時は Sepolia、両者の指定が矛盾する場合は 400 が返ります。amount は予約済みです。',
    detail: 'アドレスの記録とリスク評価の根拠を取得します。',
    query: 'クエリパラメーター address で同じ評価の詳細を取得します。',
    batch:
      '1 回に 1～100 件のアドレスを送信します。chainId は省略可能な数値で、既定値は 11155111 です。無効な入力は errors と failed で確認します。評価が完了しなかった場合も UNKNOWN が返ることがあります。',
    rules:
      'limit（1～100、既定値 50）と offset（limit の倍数）でページを指定します。category と rule_type で絞り込めます。',
    create:
      '変更には書き込み権限が必要です。登録済みの戦略と対応する condition オブジェクトを指定します。旧形式の conditions と actions 配列は受け付けません。',
    edit: '数値 ID でルールを更新します。',
    remove: '数値 ID でルールを削除します。',
    dashboard:
      '管理者セッションまたは管理者 JWT が必要です。別名 /monitor/stats でも同じ指標を取得できます。公開統計には /public/stats を使います。',
    stream: '公開ゲートウェイでは WebSocket ストリーミングを提供していません。',
  },
};

const risk = {
  address: '0x0000000000000000000000000000000000000001',
  chain: 'sepolia',
  risk_score: 0,
  risk_level: 'UNKNOWN',
  risk_factors: [],
  known_address: false,
};

type Example = { label: string; value: object };

function Endpoint({
  method = 'GET',
  path,
  description,
  notes,
  examples = [],
  copy,
}: {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  description: string;
  notes?: string;
  examples?: Example[];
  copy?: string;
}) {
  return (
    <div className="docs-endpoint">
      <div className="docs-endpoint-header">
        <span className={`docs-method ${method.toLowerCase()}`}>{method}</span>
        <code className="docs-endpoint-path">{path}</code>
      </div>
      <p>{description}</p>
      {notes && <p>{notes}</p>}
      {examples.map(({ label, value }) => (
        <div className="docs-code-block" key={label}>
          <div className="docs-code-header">
            <span>{label} · JSON</span>
            <button className="docs-code-copy" aria-label={copy}>
              {copy}
            </button>
          </div>
          <pre tabIndex={0}>
            <code>{JSON.stringify(value, null, 2)}</code>
          </pre>
        </div>
      ))}
    </div>
  );
}

export function DocsEndpoints({ lang }: { lang: keyof typeof messages }) {
  const t = messages[lang];
  return (
    <>
      <h2 id="public">{t.public}</h2>
      <p>{t.intro}</p>
      <Endpoint
        path="/public/stats"
        description={t.stats}
        notes={t.statsNotes}
        copy={t.copy}
        examples={[
          {
            label: t.response,
            value: {
              methodology: 'sepolia-tagged-v1',
              risk_addresses_total: 24,
              risk_addresses_high: 4,
              sanctions_addresses: 4,
              phishing_addresses: 22,
              overlap_addresses: 2,
              sources: { ofac: 3, uksl: 1, opensanctions: 4, scam_sniffer: 22 },
              monitored_transactions: 8,
              blocked_today: 1,
              generated_at: '2026-01-01T12:00:00Z',
            },
          },
        ]}
      />
      <Endpoint
        path="/public/onchain-profiles"
        description={t.profiles}
        copy={t.copy}
        examples={[{ label: t.response, value: { onchain_profiles_total: 3 } }]}
      />
      <p>{t.network}</p>
      <Endpoint
        path="/public/risk-check"
        description={t.lookup}
        copy={t.copy}
        examples={[{ label: t.excerpt, value: risk }]}
      />
      <h2>{t.protected}</h2>
      <Endpoint path="/address/{address}/risk" description={t.detail} />
      <Endpoint path="/risk/check" description={t.query} />
      <Endpoint
        method="POST"
        path="/risk/batch-check"
        description={t.batch}
        copy={t.copy}
        examples={[
          { label: t.request, value: { chainId: 11155111, addresses: [risk.address] } },
          {
            label: t.response,
            value: {
              results: [risk],
              summary: { total: 1, highRisk: 0, mediumRisk: 0, lowRisk: 0, unknownRisk: 1 },
            },
          },
        ]}
      />
      <Endpoint path="/rules" description={t.rules} />
      <Endpoint method="POST" path="/rules" description={t.create} />
      <Endpoint method="PATCH" path="/rules/{id}" description={t.edit} />
      <Endpoint method="DELETE" path="/rules/{id}" description={t.remove} />
      <h2>{t.admin}</h2>
      <Endpoint path="/dashboard/stats" description={t.dashboard} />
      <p className="docs-note">{t.stream}</p>
    </>
  );
}
