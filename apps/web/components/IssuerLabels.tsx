'use client';

import { localize, type Locale } from '@/i18n/locales';
import Link from 'next/link';
import { useState, useEffect, useRef } from 'react';
import { etherscanAddress } from '@/lib/deployment';
import { checkIssuer, issuerRegistry, type IssuerSummary } from '@/lib/issuer-labels';
import { useHydrationReady } from '@/lib/useHydrationReady';
import { isScreeningAddress } from '@/lib/risk-check';
import { useScreeningExpiry } from '@/lib/useScreeningExpiry';

const labels = {
  cn: {
    privacy:
      '仅在点击查询后向本站网关发送下方地址。仅查询 Ethereum 主网上的 USDT 和 USDC，用于人工复核，不代表制裁认定或交易许可。',
    submit: '查询发行方标签',
    address: 'Ethereum 主网地址',
    pending: '正在核验链上证明…',
    invalid: '请填写完整的 Ethereum 地址。',
    clear: '未命中正式标签，不代表地址安全。',
    restricted: '发行方限制',
    review: '证明匹配 · 建议复核',
    transaction: '查看限制交易',
    state: '状态回读',
    title: 'Ethereum 主网 · 发行方限制',
    scope: 'USDT 与 USDC 分别计数。同一地址可能有两个标签。仅供复核，不代表制裁认定或交易许可。',
    active: '正式限制标签',
    addresses: '去重地址',
    unavailable: '暂时无法确认有效的链上版本。已过期或未经确认的标签不可用。',
    registry: '查看 Sepolia 注册表',
    sourceBlock: '主网区块',
  },
  tw: {
    privacy:
      '僅在點選查詢後向本站閘道傳送下方地址。僅查詢 Ethereum 主網上的 USDT 和 USDC，用於人工複核，不代表制裁認定或交易許可。',
    submit: '查詢發行方標籤',
    address: 'Ethereum 主網地址',
    pending: '正在核驗鏈上證明…',
    invalid: '請填寫完整的 Ethereum 地址。',
    clear: '未命中正式標籤，不代表地址安全。',
    restricted: '發行方限制',
    review: '證明相符 · 建議複核',
    transaction: '查看限制交易',
    state: '狀態回讀',
    title: 'Ethereum 主網 · 發行方限制',
    scope: 'USDT 與 USDC 分別計數。同一地址可能有兩個標籤。僅供複核，不代表制裁認定或交易許可。',
    active: '正式限制標籤',
    addresses: '不重複地址',
    unavailable: '暫時無法確認有效的鏈上版本。已過期或未經確認的標籤無法使用。',
    registry: '查看 Sepolia 登錄檔',
    sourceBlock: '主網區塊',
  },
  en: {
    privacy:
      'Submitting sends the address below to our gateway to check USDT and USDC on Ethereum mainnet. Results are for review only and do not establish sanctions or authorize transfers.',
    submit: 'Check issuer labels',
    address: 'Ethereum mainnet address',
    pending: 'Verifying proof…',
    invalid: 'Enter a complete Ethereum address.',
    clear: 'No verified label was found. This does not prove the address is safe.',
    restricted: 'Issuer restriction',
    review: 'Proof matched · Review recommended',
    transaction: 'View restriction transaction',
    state: 'State read',
    title: 'Ethereum mainnet issuer restrictions',
    scope:
      'USDT and USDC are counted separately. One address can carry two labels. These labels prompt review and do not establish sanctions or authorize transfers.',
    active: 'Verified restriction labels',
    addresses: 'Unique addresses',
    unavailable:
      'No current on-chain version could be confirmed. Expired or unconfirmed labels are unavailable.',
    registry: 'View Sepolia registry',
    sourceBlock: 'Mainnet block',
  },
  jp: {
    privacy:
      '検索時のみ下記のアドレスを当サイトのゲートウェイに送信し、Ethereum メインネットの USDT と USDC を確認します。制裁対象の認定や取引の許可を示すものではありません。',
    submit: '発行者ラベルを検索',
    address: 'Ethereum メインネットのアドレス',
    pending: '証明を検証中…',
    invalid: 'Ethereum アドレスをすべて入力してください。',
    clear: '確認済みラベルはありません。アドレスの安全性は保証されません。',
    restricted: '発行者による制限',
    review: '証明一致 · 要確認',
    transaction: '制限トランザクションを表示',
    state: '状態の確認',
    title: 'Ethereum メインネットの発行者制限',
    scope:
      'USDT と USDC は別々に集計するため、同じアドレスに 2 件のラベルが付く場合があります。要確認の情報であり、制裁対象の認定や取引の許可を示すものではありません。',
    active: '確認済み制限ラベル',
    addresses: '重複を除くアドレス',
    unavailable:
      '有効なオンチェーン版を確認できません。期限切れまたは未確認のラベルは利用できません。',
    registry: 'Sepolia 登録簿を表示',
    sourceBlock: 'メインネットのブロック',
  },
};

function Registry({ lang, summary }: { lang: Locale; summary: IssuerSummary }) {
  const d = labels[lang];
  return (
    <>
      <p>
        {d.sourceBlock} #{summary.block}
      </p>
      <a
        className="inline-block py-2 underline"
        href={etherscanAddress(issuerRegistry) + '#readContract'}
        rel="noreferrer"
        target="_blank"
      >
        {d.registry} · #{summary.anchorBlock} ↗
      </a>
      <code style={{ display: 'block', overflowWrap: 'anywhere' }}>{summary.root}</code>
    </>
  );
}

export function IssuerCounts({ lang, summary }: { lang: Locale; summary: IssuerSummary | null }) {
  const expired = useScreeningExpiry(summary);
  const d = labels[lang];
  const rows =
    summary && !expired ? [summary.usdt, summary.usdc, summary.addresses, summary.active] : null;
  return (
    <div id="issuer-labels" className="intelligence-breakdown intelligence-archive">
      <div>
        <h3>{d.title}</h3>
        <p>{d.scope}</p>
        {summary && !expired ? (
          <Registry lang={lang} summary={summary} />
        ) : (
          <p role="status">{d.unavailable}</p>
        )}
        <Link
          className="inline-block py-2 underline"
          prefetch={false}
          href={localize('/address-check', lang) + '#issuer-restrictions'}
        >
          {d.submit} →
        </Link>
      </div>
      <dl>
        {['USDT', 'USDC', d.addresses, d.active].map((label, i) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{rows?.[i].toLocaleString('en-US') ?? '—'}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

type Result = Awaited<ReturnType<typeof checkIssuer>>;
export function IssuerLookup({ lang }: { lang: Locale }) {
  const d = labels[lang];
  const ready = useHydrationReady();
  const request = useRef<AbortController | null>(null);
  const [value, setValue] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [notice, setNotice] = useState<'pending' | 'invalid' | 'unavailable' | null>(null);
  const expired = useScreeningExpiry(result?.summary);
  const panel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (location.hash === '#issuer-restrictions' && panel.current) panel.current.open = true;
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, []);
  function reset() {
    request.current?.abort();
    request.current = null;
    setResult(null);
    setNotice(null);
  }
  async function submit() {
    if (!ready || request.current) return;
    reset();
    const address = value.trim().toLowerCase();
    if (!isScreeningAddress(address)) return setNotice('invalid');
    const controller = new AbortController();
    request.current = controller;
    setNotice('pending');
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const checked = await checkIssuer(address, controller.signal);
      if (controller.signal.aborted) return;
      setResult(checked);
      setNotice(null);
    } catch {
      if (request.current === controller) setNotice('unavailable');
    } finally {
      clearTimeout(timer);
      if (request.current === controller) {
        if (controller.signal.aborted) setNotice('unavailable');
        request.current = null;
      }
    }
  }
  return (
    <details className="intelligence-method" id="issuer-restrictions" ref={panel}>
      <summary>{d.title}</summary>
      <p className="mb-4" id="issuer-privacy">
        {d.privacy}
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        className="form-group mb-4 flex flex-wrap gap-3"
      >
        <input
          className="min-w-0 flex-auto px-3 py-3 font-mono"
          type="search"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          value={value}
          disabled={!ready}
          aria-label={d.address}
          placeholder={d.address}
          aria-describedby="issuer-privacy"
          onChange={(event) => {
            reset();
            setValue(event.target.value);
          }}
        />
        <button
          type="submit"
          disabled={!ready || notice === 'pending'}
          className="fio-btn fio-btn-primary"
        >
          {d.submit}
        </button>
      </form>
      <div role="status" aria-live="polite" className="break-words">
        {notice && d[notice]}
        {result &&
          (expired ? (
            d.unavailable
          ) : (
            <>
              <code style={{ overflowWrap: 'anywhere' }}>{result.address}</code>
              {!result.labels.length && <p>{d.clear}</p>}
              {result.labels.map((label) => (
                <div key={label.asset} className="my-3">
                  <strong>
                    {label.asset} · {d.restricted}
                  </strong>
                  <p>{d.review}</p>
                  <a
                    className="inline-block py-2 underline"
                    href={'https://etherscan.io/tx/' + label.tx}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {d.transaction} ↗
                  </a>{' '}
                  · #{label.block} / {label.idx}
                  <p>
                    {d.state} #{label.state_block}
                  </p>
                </div>
              ))}
              <Registry lang={lang} summary={result.summary} />
            </>
          ))}
      </div>
    </details>
  );
}
