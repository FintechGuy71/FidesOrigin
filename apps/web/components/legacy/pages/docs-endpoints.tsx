import historical from '@/public/studio/intelligence-snapshot.json';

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
      'These public endpoints require no API key. The examples show response formats. For current counts, request /public/stats.',
    stats:
      'In sepolia-attributed-v2, risk_addresses_total counts distinct addresses in the last activated Sepolia release. It includes candidates for review and excludes pending removals, unmatched lookups and historical lists. An entry alone does not establish a sanctions match.',
    statsNotes:
      'Source counts can overlap. risk_addresses_high counts published members scoring 80 or above. blocked_today counts HIGH and CRITICAL events since midnight UTC. Check evidence_at and expires_at to assess the release. generated_at dates the API response. The separate archive reports when Scam Sniffer changed the file and when we checked it. A null checked_at means the check could not be confirmed. official_list_addresses counts distinct official matches. review_required_addresses counts the rest. The groups add up to risk_addresses_total. sanctions_addresses is the legacy total. Check data_version, block_number and root against the release.',
    profiles:
      'Number of Sepolia RiskRegistry profiles indexed by the subgraph. Indexing can lag the latest block.',
    lookup:
      'Supply an address. The optional lang parameter (en, cn, tw, jp) localizes built-in factor descriptions. UNKNOWN means there is insufficient evidence to assign a risk level. A score of zero does not clear a transfer. record_scope is historical_only only when the result contains no current evidence beyond the discontinued Scam Sniffer archive; such a hit adds no risk points. For a separate issuer check, append &chain=sepolia&operation=screen&include_issuer=true to the public address query and omit asset. This leaves the Sepolia decision unchanged.',
    network:
      'For a single lookup, use chain=sepolia or chainId=11155111. Omit both to use Sepolia. Conflicting values return 400. The optional amount is reserved.',
    detail:
      'Retrieve the address record, its record_scope and its available risk evidence. NOT_STORED means no risk record backs the response. A completed no-match can still have live scope.',
    query: 'Pass address as a query parameter to retrieve the same risk detail.',
    batch:
      'Submit 1–100 addresses. The optional numeric chainId defaults to 11155111. Check errors and failed for rejected entries. Read evaluation_status before using a score. completed means the check ran. invalid means bad input. unavailable means the check failed or timed out. Both errors have record_scope set to unavailable. A zero placeholder grants no approval.',
    rules:
      'Use page (starting at 1) and page_size (1–100, default 20), or limit (default 50) and offset (a multiple of limit). Filter by category or rule_type. Use active_only=false to include disabled rules or status=inactive for disabled rules only.',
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
    intro: '以下公开接口无需密钥。示例用于说明返回格式，最新统计请查询 /public/stats。',
    stats:
      '采用 sepolia-attributed-v2 后，risk_addresses_total 统计最近生效的 Sepolia 筛查数据中的去重地址，含待复核地址，排除待移除地址、未命中查询和历史名单。收录本身不能证明已受制裁。',
    statsNotes:
      '来源计数可重叠。risk_addresses_high 统计已列入名单且评分至少为 80 的地址，blocked_today 统计 UTC 零点以来的 HIGH 和 CRITICAL 事件。请根据 evidence_at 和 expires_at 判断数据时效，generated_at 仅表示接口生成响应的时间。archive 单独记录 Scam Sniffer 文件的修改时间与本站核验时间，checked_at 为空表示未能核验。 official_list_addresses 为去重后的官方名单命中数，review_required_addresses 为其余需复核的地址数。两者相加等于 risk_addresses_total，旧字段 sanctions_addresses 也返回这一总数。可用 data_version、block_number 和 root 核对发布版本。',
    profiles: '子图已索引的 Sepolia RiskRegistry 链上档案数。索引进度可能滞后于最新区块。',
    lookup:
      '传入 address 查询地址。可用 lang（en、cn、tw、jp）指定内置风险因子说明的语言。UNKNOWN 表示证据不足，无法确定风险等级。零分不代表转账获准。仅当结果除已停更的 Scam Sniffer 档案外没有当前证据时，record_scope 才为 historical_only；档案命中本身不增加风险分。公开地址查询可追加 &chain=sepolia&operation=screen&include_issuer=true，并省略 asset，单独获取发行方结果。Sepolia 决策保持不变。',
    network:
      '单地址查询可传 chain=sepolia 或 chainId=11155111，省略时默认使用 Sepolia。两者冲突时返回 400。amount 是预留参数。',
    detail:
      '获取地址记录、record_scope 及现有风险依据。 NOT_STORED 表示本次响应没有可展示的入库风险记录。有效查询未命中时，范围仍可为 live。',
    query: '通过查询参数 address 获取相同的风险详情。',
    batch:
      '每批提交 1 至 100 个地址。chainId 为可选数字，默认 11155111。请检查 errors 和 failed 中的无效项。先读取 evaluation_status。completed 表示已完成评估，invalid 表示输入无效，unavailable 表示超时或评估失败。后两者的 record_scope 均为 unavailable，占位的零分不代表通过。',
    rules:
      '使用 page（从 1 开始）和 page_size（1 至 100，默认 20），或用 limit（默认 50）和 offset（limit 的整数倍）分页。可按 category 或 rule_type 筛选。active_only=false 包含停用规则，status=inactive 仅查停用规则。',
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
    intro: '以下公開介面無需金鑰。範例用於說明回應格式，最新統計請查詢 /public/stats。',
    stats:
      '採用 sepolia-attributed-v2 後，risk_addresses_total 計算最近生效的 Sepolia 篩查資料中不重複的地址，含待複核的地址，排除待移除的地址、查無相符資料的查詢及歷史名單。收錄本身無法證明已受制裁。',
    statsNotes:
      '各來源的計數可能重疊。risk_addresses_high 計算已列入名單且評分至少為 80 的地址，blocked_today 統計自 UTC 零時以來的 HIGH 和 CRITICAL 事件。請依 evidence_at 和 expires_at 判斷資料時效，generated_at 僅表示 API 產生回應的時間。archive 另列 Scam Sniffer 檔案的修改時間與本站查核時間，checked_at 為空表示未能查核。 official_list_addresses 為去重後的官方名單命中數，review_required_addresses 為其餘須查核的地址數。兩者相加等於 risk_addresses_total，舊欄位 sanctions_addresses 也回傳這個總數。可用 data_version、block_number 和 root 核對發布版本。',
    profiles: '子圖已索引的 Sepolia RiskRegistry 鏈上檔案數。索引進度可能落後於最新區塊。',
    lookup:
      '傳入 address 查詢地址。可用 lang（en、cn、tw、jp）指定內建風險因子說明的語言。UNKNOWN 表示證據不足，無法確定風險等級。零分不代表轉帳獲准。僅當結果除已停更的 Scam Sniffer 檔案外沒有目前證據時，record_scope 才為 historical_only；檔案命中本身不增加風險分數。公開地址查詢可附加 &chain=sepolia&operation=screen&include_issuer=true，並省略 asset，單獨取得發行方結果。Sepolia 決策保持不變。',
    network:
      '單一地址查詢可傳入 chain=sepolia 或 chainId=11155111，省略時預設使用 Sepolia。兩者衝突時回傳 400。amount 為預留參數。',
    detail:
      '取得地址紀錄、record_scope 及現有風險依據。 NOT_STORED 表示本次回應沒有可顯示的入庫風險紀錄。有效查詢未命中時，範圍仍可為 live。',
    query: '透過查詢參數 address 取得相同的風險詳情。',
    batch:
      '每批送出 1 至 100 個地址。chainId 為選填數字，預設 11155111。請檢查 errors 和 failed 中的無效項目。先讀取 evaluation_status。completed 表示已完成評估，invalid 表示輸入無效，unavailable 表示逾時或評估失敗。後兩者的 record_scope 均為 unavailable，暫列的零分不代表通過。',
    rules:
      '使用 page（從 1 開始）和 page_size（1 至 100，預設 20），或用 limit（預設 50）和 offset（limit 的整數倍）分頁。可依 category 或 rule_type 篩選。active_only=false 包含停用規則，status=inactive 僅查停用規則。',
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
      '以下の公開 API はキーなしで利用できます。応答形式の例を示します。最新の集計は /public/stats で確認してください。',
    stats:
      'sepolia-attributed-v2 では、直近の Sepolia 審査データに含まれるアドレスを重複なく集計し、risk_addresses_total で返します。要確認のアドレスも含め、削除待ちのアドレス、該当情報のない照会、過去のリストは除外します。掲載だけでは制裁対象と確定できません。',
    statsNotes:
      '情報源の間でアドレスが重複することがあります。risk_addresses_high は掲載済みでスコアが 80 以上のアドレス数、blocked_today は UTC 0 時以降の HIGH と CRITICAL のイベント数です。データの有効期間は evidence_at と expires_at で確認します。generated_at は応答の生成時刻です。archive には Scam Sniffer のファイルの更新時刻と当サイトの確認時刻を別々に示します。checked_at が null の場合は未確認です。 official_list_addresses は公式リストと一致した重複のない件数、review_required_addresses はその他の要確認件数です。合計は risk_addresses_total と一致し、旧項目 sanctions_addresses も同じ合計を返します。data_version、block_number、root で公開版を照合できます。',
    profiles:
      'サブグラフが索引化した Sepolia RiskRegistry のプロファイル数です。最新ブロックの反映には時間がかかる場合があります。',
    lookup:
      'address でアドレスを指定します。lang（en、cn、tw、jp）で組み込みリスク要因の説明言語を選択できます。UNKNOWN はリスクを判定する証拠が不足している状態です。スコアが 0 でも送金が承認されたとは限りません。更新停止した Scam Sniffer アーカイブ以外に現在の証拠がない場合だけ record_scope は historical_only になり、アーカイブの一致だけではスコアに加算されません。公開アドレス照会で &chain=sepolia&operation=screen&include_issuer=true を追加し、asset を省略すると、Sepolia の判定は変わらず、発行者の結果が別に返ります。',
    network:
      '単一アドレスの照会には chain=sepolia または chainId=11155111 を指定します。省略時は Sepolia、両者の指定が矛盾する場合は 400 が返ります。amount は予約済みです。',
    detail:
      'アドレスの記録、record_scope、リスク評価の根拠を取得します。 NOT_STORED は表示可能なリスク記録が保存されていないことを示します。照会が完了して該当がない場合も live になり得ます。',
    query: 'クエリパラメーター address で同じ評価の詳細を取得します。',
    batch:
      '1 回に 1～100 件のアドレスを送信します。省略可能な数値 chainId の既定値は 11155111 です。無効な項目は errors と failed で確認します。まず evaluation_status を確認します。completed は評価完了、invalid は入力エラー、unavailable はタイムアウトまたは評価失敗です。後者の 2 件では record_scope も unavailable となり、仮の 0 点は承認を意味しません。',
    rules:
      'page（1 から）と page_size（1～100、既定値 20）、または limit（既定値 50）と offset（limit の倍数）でページを指定します。category と rule_type で絞り込めます。active_only=false で無効なルールも含め、status=inactive で無効なルールのみ取得します。',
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
  record_scope: 'live',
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
              methodology: 'sepolia-attributed-v2',
              risk_addresses_total: 144,
              official_list_addresses:
                historical.risk_addresses_total - historical.sync.review_required,
              review_required_addresses: historical.sync.review_required,
              data_version: historical.sync.version,
              block_number: historical.sync.block_number,
              root: '0x' + historical.sync.sanctions_merkle_root_hex,
              risk_addresses_high: 144,
              sanctions_addresses: 144,
              phishing_addresses: 0,
              overlap_addresses: 0,
              sources: { ofac: 127, uksl: 6, opensanctions: 144, scam_sniffer: 0 },
              archive: {
                source: 'scam_sniffer',
                status: 'historical',
                address_count: 2530,
                updated_at: '2024-02-28T16:32:49Z',
                checked_at: '2026-12-17T14:24:30.648Z',
                sha256: 'f98357d00bce95aaedcd0585449571b868da8775b5af36bca3284464265d5226',
              },
              evidence_at: '2026-12-17T14:24:32.958Z',
              expires_at: '2026-12-18T16:24:26.898Z',
              monitored_transactions: 0,
              blocked_today: 0,
              generated_at: '2026-12-18T12:35:28.449287+00:00',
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
              results: [{ ...risk, index: 0, evaluation_status: 'completed', error_code: null }],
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
