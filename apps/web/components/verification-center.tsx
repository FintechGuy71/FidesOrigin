'use client';

import { useEffect, useRef } from 'react';
import { StudioImage } from '@/components/art/StudioImage';
import PublicationStatus, { EvidenceTime } from '@/components/PublicationStatus';
import HeroScreen from '@/components/HeroScreen';
import type { Dict } from '@/i18n/dictionaries/en';
import type { Locale } from '@/i18n/locales';
import {
  EVIDENCE_DATE,
  PUBLIC_EVIDENCE_FILENAME,
  PUBLIC_EVIDENCE_PATH,
  PUBLIC_EVIDENCE_SHA256,
} from '@/lib/verification-release.mjs';
import {
  COMPLIANCE_ENGINE_ADDRESS,
  MERKLE_RISK_REGISTRY_ADDRESS,
  POLICY_ENGINE_ADDRESS,
  EVIDENCE_VERSION,
  RELEASE_EVIDENCE_URL,
  RELEASE_URL,
  RISK_REGISTRY_ADDRESS,
  SEPOLIA_CHAIN_ID,
  etherscanAddress,
} from '@/lib/deployment';
import { useLiveMetrics } from '@/lib/live-metrics';
import PublicEvidence from './PublicEvidence';
import addressSnapshot from '../public/studio/intelligence-snapshot.json';
import feedSnapshot from '../public/studio/feed-snapshot.json';

type Props = {
  d: Dict['verification'];
  hero: Dict['home']['hero'];
  lang: Locale;
};

function ExternalIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path strokeLinecap="round" strokeLinejoin="round" d="M7 17L17 7M17 7H7M17 7v10" />
    </svg>
  );
}

export default function VerificationCenter({ d, hero, lang }: Props) {
  const metrics = useLiveMetrics();
  const { release } = metrics;
  const summary =
    release &&
    JSON.stringify(
      {
        network: 'sepolia',
        methodology: metrics.methodology,
        data_version: release.version,
        block_number: release.blockNumber,
        root: release.root,
        evidence_at: metrics.evidenceAt,
        expires_at: metrics.expiresAt,
        generated_at: metrics.generatedAt,
      },
      null,
      2
    );
  const methodRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    function showMethod() {
      const method = methodRef.current;
      if (method && window.location.hash === '#' + method.id) method.open = true;
    }
    showMethod();
    window.addEventListener('hashchange', showMethod);
    // The floating scroll control occupies the same right edge as the counts.
    const observer = new IntersectionObserver(([entry]) => {
      entry.target.toggleAttribute('data-in-view', entry.isIntersecting);
    });
    if (methodRef.current) observer.observe(methodRef.current);
    return () => {
      observer.disconnect();
      window.removeEventListener('hashchange', showMethod);
    };
  }, []);
  const contracts = [
    { name: 'RiskRegistry', address: RISK_REGISTRY_ADDRESS, role: d.riskRegistryRole },
    {
      name: 'MerkleRiskRegistry',
      address: MERKLE_RISK_REGISTRY_ADDRESS,
      role: d.merkleRegistryRole,
    },
    { name: 'PolicyEngine', address: POLICY_ENGINE_ADDRESS, role: d.policyEngineRole },
    { name: 'ComplianceEngine', address: COMPLIANCE_ENGINE_ADDRESS, role: d.complianceEngineRole },
  ];

  return (
    <>
      <section
        className="section fio-page-hero verification-hero"
        style={{ paddingTop: '140px', paddingBottom: '64px' }}
      >
        <div className="container">
          <div className="page-study">
            <StudioImage subject="record" compact priority />
          </div>
          <div className="reveal mx-auto max-w-4xl text-center">
            <p className="micro">{d.micro}</p>
            <h1 className="display" style={{ fontSize: 'clamp(2.2rem, 5vw, 4rem)' }}>
              {/* 拉丁语种需要在强调词前留一个空格；CJK 的 title 以全角顿号结尾，
                  标点本身已含间距，再加空格就是双重空隙（实测日文 H1 顿号后多出
                  约 40px）。同仓库 AddressCheck.tsx:384 的注释已点明这个坑。 */}
              <span className="verification-title-main">{d.title}</span>
              {lang === 'en' ? ' ' : null}
              <span>{d.titleAccent}</span>
            </h1>
            <p className="lead mx-auto mt-6 max-w-3xl">{d.lead}</p>
          </div>
        </div>
      </section>

      <section className="section bg-secondary" style={{ paddingTop: '72px' }}>
        <div className="container">
          <div className="verification-panels grid gap-10 lg:grid-cols-2">
            <div className="reveal">
              <h2 className="h2">{d.liveTitle}</h2>
              <p
                className="mt-4 text-base leading-relaxed"
                style={{ color: 'var(--text-secondary)' }}
              >
                {d.liveBody}
              </p>
              <div
                className="mt-8 grid grid-cols-2 gap-px border"
                style={{ borderColor: 'var(--border)', background: 'var(--border)' }}
              >
                {[
                  {
                    value: metrics.riskAddresses,
                    label: d.intelligenceLabel,
                    source: d.sourcePublicApi,
                  },
                  {
                    value: metrics.onchainProfiles,
                    label: d.profilesLabel,
                    source: d.sourceSubgraph,
                  },
                ].map((item) => (
                  <div
                    key={item.label}
                    className="min-w-0 p-5 sm:p-7"
                    style={{ background: 'var(--bg-card)' }}
                  >
                    <div
                      data-risk-total={item.label === d.intelligenceLabel ? '' : undefined}
                      className="fio-num text-3xl font-semibold sm:text-4xl"
                      style={{ color: 'var(--accent)' }}
                    >
                      {item.value}
                    </div>
                    <div className="mt-3 text-sm font-medium">{item.label}</div>
                    <div
                      className="mt-2 break-words font-mono text-xs"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {item.source}
                    </div>
                  </div>
                ))}
              </div>
              <PublicationStatus
                metrics={metrics}
                d={hero}
                className="verification-status flex flex-wrap items-center gap-x-3 gap-y-1 border border-t-0 px-5 py-3 font-mono text-xs"
              />
            </div>

            <div className="reveal">
              <h2 className="h2">{d.queryTitle}</h2>
              <p
                className="mt-4 text-base leading-relaxed"
                style={{ color: 'var(--text-secondary)' }}
              >
                {d.queryBody}
              </p>
              <HeroScreen d={hero.screen} lang={lang} />
            </div>
          </div>
          <details ref={methodRef} id="intelligence-method" className="intelligence-method">
            <summary>{d.countTitle}</summary>
            <div className="intelligence-breakdown">
              <div>
                <p>{d.countBody}</p>
                <p>{d.sourceNote}</p>
                <p data-release-expiry>
                  {d.expiryLabel} <EvidenceTime value={metrics.expiresAt} />
                </p>
                <code>{metrics.methodology}</code>
              </div>
              <div>
                <dl data-release-counts="">
                  {[
                    ['OFAC', metrics.sources.ofac],
                    ['UKSL', metrics.sources.uksl],
                    ['OpenSanctions', metrics.sources.opensanctions],
                    [d.uniqueLabel, metrics.riskAddresses],
                  ].map(([name, amount]) => (
                    <div key={name}>
                      <dt>{name}</dt>
                      <dd>{amount}</dd>
                    </div>
                  ))}
                </dl>
                {metrics.officialListAddresses != null &&
                  metrics.reviewRequiredAddresses != null && (
                    <dl data-review-counts="" className="mt-5">
                      <div>
                        <dt>{d.officialLabel}</dt>
                        <dd>{metrics.officialListAddresses}</dd>
                      </div>
                      <div>
                        <dt>{d.reviewLabel}</dt>
                        <dd>{metrics.reviewRequiredAddresses}</dd>
                      </div>
                    </dl>
                  )}
              </div>
            </div>
            {release && summary && (
              <div className="intelligence-breakdown intelligence-release">
                <div>
                  <p>
                    {d.versionLabel}
                    <span data-release-version="">{release.version}</span>
                  </p>
                  <a
                    className="underline"
                    href={`https://sepolia.etherscan.io/block/${release.blockNumber}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {d.blockLabel} #{release.blockNumber}
                  </a>
                </div>
                <div>
                  <p>
                    {d.rootLabel}
                    <span data-release-root="">{release.root}</span>
                  </p>
                  <a
                    className="underline"
                    data-release-download=""
                    download={`fidesorigin-sepolia-${release.blockNumber}.json`}
                    href={`data:application/json;charset=utf-8,${encodeURIComponent(summary)}`}
                  >
                    {d.releaseDownload}
                  </a>
                </div>
              </div>
            )}
            <div className="intelligence-breakdown intelligence-archive">
              <div>
                <h3>Scam Sniffer · {d.archiveTitle}</h3>
                <p>{d.archiveNote}</p>
                <div className="flex flex-wrap gap-x-5">
                  <a
                    className="py-3 underline"
                    target="_blank"
                    rel="noopener noreferrer"
                    href="https://github.com/scamsniffer/scam-database#phishing-domain-list"
                  >
                    {d.archivePolicy}
                  </a>
                  <a
                    className="py-3 underline"
                    target="_blank"
                    rel="noopener noreferrer"
                    href="https://github.com/scamsniffer/scam-database/blob/main/blacklist/address.json"
                  >
                    {d.archiveFile}
                  </a>
                </div>
              </div>
              <dl>
                <div data-archive-updated="">
                  <dt>{d.archiveUpdated}</dt>
                  <dd>
                    <EvidenceTime value={metrics.archive.updatedAt} />
                  </dd>
                </div>
                <div data-archive-checked="">
                  <dt>{d.archiveChecked}</dt>
                  <dd>
                    {metrics.archive.checkedAt ? (
                      <EvidenceTime value={metrics.archive.checkedAt} />
                    ) : (
                      d.archiveUnavailable
                    )}
                  </dd>
                </div>
                <div>
                  <dt>{d.archiveCount}</dt>
                  <dd data-archive-count="">{metrics.archive.addressCount}</dd>
                </div>
              </dl>
            </div>
            <div className="mt-2 flex flex-wrap gap-x-5">
              <a
                className="py-3 underline"
                target="_blank"
                rel="noopener noreferrer"
                href="https://fidesorigin.com/api/v1/public/stats"
              >
                {d.databaseLink}
              </a>
              <a
                className="py-3 underline"
                target="_blank"
                rel="noopener noreferrer"
                href="https://fidesorigin.com/api/v1/public/onchain-profiles"
              >
                {d.registryLink}
              </a>
            </div>
            {metrics.riskUnion && (
              <div className="intelligence-history" data-risk-union>
                <h3>{{ cn: '风险地址去重', tw: '風險地址去重', en: 'Unique risk addresses', jp: 'リスクアドレスの重複除外' }[lang]}</h3>
                <p>{{ cn: '按 EVM 地址去重，筛查名单 + 主网发行方限制地址 − 重叠地址',
                  tw: '按 EVM 地址去重，篩查名單 + 主網發行方限制地址 − 重疊地址',
                  en: 'Count each EVM address once. Screening list + restricted Ethereum addresses − shared addresses',
                  jp: 'EVM アドレスで重複を除外。審査リスト + メインネットの発行者制限対象 − 重複アドレス' }[lang]}</p>
                <p className="fio-num">
                  {metrics.riskAddresses} + {metrics.riskUnion.issuer_addresses.toLocaleString('en-US')} − {metrics.riskUnion.overlap.toLocaleString('en-US')} = <strong>{metrics.riskUnion.total.toLocaleString('en-US')}</strong>
                  {' · '}Ethereum #{metrics.riskUnion.issuer_block}
                </p>
              </div>
            )}
            <PublicEvidence lang={lang} details={methodRef} />
            <div className="intelligence-history">
              <h3>{d.historicLabel}</h3>
              <a href="/studio/intelligence-snapshot.json">
                <span className="underline">{d.auditLink}</span>
                <span>
                  {addressSnapshot.evidence_at.slice(0, 10)} UTC · #
                  {addressSnapshot.sync.block_number} · {addressSnapshot.sync.version.slice(0, 12)}…
                </span>
              </a>
              <a href="/studio/feed-snapshot.json">
                <span className="underline">{d.snapshotLink}</span>
                <span>
                  {feedSnapshot.observedAt.slice(0, 10)} UTC · {d.rootLabel}{' '}
                  {feedSnapshot.sanctions.root.slice(0, 14)}…
                </span>
              </a>
            </div>
          </details>
        </div>
      </section>

      <section className="section">
        <div className="container">
          <div className="reveal mx-auto mb-12 max-w-3xl text-center">
            <h2 className="h2">{d.contractsTitle}</h2>
            <p className="lead mt-5">{d.contractsBody}</p>
            <p
              className="mt-4 font-mono text-xs"
              style={{ color: 'var(--text-muted)' }}
              data-chain-id={SEPOLIA_CHAIN_ID}
            >
              {d.network}
            </p>
          </div>
          <div className="grid gap-5 md:grid-cols-2">
            {contracts.map((contract) => (
              <a
                key={contract.name}
                href={etherscanAddress(contract.address)}
                target="_blank"
                rel="noopener noreferrer"
                className="reveal group flex min-h-44 flex-col justify-between border p-6 transition-colors sm:p-7"
                style={{ borderColor: 'var(--border)', background: 'var(--bg-card)' }}
              >
                <div>
                  <div className="flex items-center justify-between gap-4">
                    <h3 className="text-lg font-semibold">{contract.name}</h3>
                    <span style={{ color: 'var(--accent)' }}>
                      <ExternalIcon />
                    </span>
                  </div>
                  <p className="mt-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
                    {contract.role}
                  </p>
                </div>
                <code
                  className="mt-6 break-all font-mono text-xs leading-relaxed"
                  style={{ color: 'var(--text-muted)', textWrap: 'balance' }}
                >
                  {contract.address}
                </code>
              </a>
            ))}
          </div>
        </div>
      </section>

      <section className="section bg-secondary">
        <div className="container">
          <div
            className="reveal mx-auto max-w-4xl border p-7 text-center sm:p-12"
            style={{ borderColor: 'var(--border)', background: 'var(--bg-card)' }}
          >
            <h2 className="h2">{d.evidenceTitle}</h2>
            <p className="lead mx-auto mt-5 max-w-2xl">
              {d.evidenceBody
                .replace('{version}', EVIDENCE_VERSION)
                .replace('{date}', EVIDENCE_DATE)}
            </p>
            <div className="mt-8 flex flex-col flex-wrap justify-center gap-3 sm:flex-row">
              <a
                href={PUBLIC_EVIDENCE_PATH}
                download={PUBLIC_EVIDENCE_FILENAME}
                aria-describedby="public-evidence-note"
                className="btn btn-primary"
                style={{ justifyContent: 'center' }}
              >
                {d.downloadEvidence}
                <span aria-hidden="true">↓</span>
              </a>
              <a
                href={RELEASE_EVIDENCE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-secondary"
                style={{ justifyContent: 'center' }}
              >
                {d.githubEvidence}
                <ExternalIcon />
              </a>
            </div>
            <p
              id="public-evidence-note"
              className="mx-auto mt-6 max-w-2xl text-sm leading-relaxed"
              style={{ color: 'var(--text-muted)' }}
            >
              {d.evidenceNote}{' '}
              <a
                href={RELEASE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-4"
              >
                {d.releaseNotes}
              </a>
            </p>
            <div className="mt-4 text-xs" style={{ color: 'var(--text-secondary)' }}>
              <span>{d.publicChecksum} · SHA-256</span>
              <code className="mt-1 block select-all break-all" data-public-evidence-hash="">
                {PUBLIC_EVIDENCE_SHA256}
              </code>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
