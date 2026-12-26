import { renderToStaticMarkup } from 'react-dom/server';
import { fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ScreeningEvidence from '@/components/ScreeningEvidence';
import HeroScreen from '@/components/HeroScreen';
import AddressCheck from '@/components/legacy/AddressCheck';
import DemoExperience from '@/components/legacy/DemoExperience';
import { getDictionary } from '@/i18n/dictionaries';
import type { Screening } from '@/lib/risk-check';

// Only the screen result is under test. The page router has no context in jsdom.
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const screening: Screening = {
  chain: 'sepolia',
  operation: 'screen',
  asset: null,
  list_status: 'unknown',
  quality: 'unavailable',
  action: 'review',
  transaction_authorized: false,
  data_version: null,
  policy_version: 'policy-1',
  evidence_at: null,
  read_at: '2026-12-17T01:00:00Z',
  sources: [],
  reason_codes: [],
};

afterEach(() => vi.unstubAllGlobals());

function evidenceValue(result: HTMLElement, label: string) {
  const term = within(result).getByText(label, { selector: 'details dt' });
  const value = term.nextElementSibling;
  expect(value?.tagName).toBe('DD');
  return value!;
}

describe.each([
  [
    'en',
    'Registry risk flag',
    'Database risk tag',
    'OFAC SDN coverage is incomplete',
    'List status unverified',
  ],
  ['cn', '注册表风险标记', '数据库风险标签', 'OFAC SDN 名单覆盖不完整', '名单状态未核实'],
  ['tw', '登錄檔風險標記', '資料庫風險標籤', 'OFAC SDN 名單涵蓋不完整', '名單狀態未核實'],
  [
    'jp',
    'レジストリのリスクフラグ',
    'データベースのリスクタグ',
    'OFAC SDN リストの取得が不完全',
    'リスト未確認',
  ],
] as const)('screening signals in %s', (lang, registry, database, coverage, unknown) => {
  const historical = {
    en: 'Historical risk tag (cannot confirm list membership)',
    cn: '历史风险标签（不能证明已列入名单）',
    tw: '歷史風險標籤（無法證明已列入名單）',
    jp: '過去のリスクタグ（リスト掲載の証拠にはなりません）',
  }[lang];

  it('presents a zero-score archive match as a review on the compact and full result', async () => {
    const address = '0x' + '34'.repeat(20);
    const dict = getDictionary(lang);
    const response = {
      address,
      chain: 'sepolia',
      risk_level: 'UNKNOWN',
      risk_score: 0,
      known_address: true,
      tags: ['scam', 'SCAM_SNIFFER'],
      risk_factors: [],
      screening: {
        ...screening,
        action: 'review',
        quality: 'valid',
        list_status: 'no_match',
        community_scope: 'historical_only',
        community_listed: true,
        reason_codes: ['scam_sniffer_historical'],
      },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        Response.json(url.includes('risk-check') ? response : { data: { protocolStats: null } })
      )
    );
    const home = render(<HeroScreen lang={lang} d={dict.home.hero.screen} />, {
      container: document.createElement('div'),
    });
    fireEvent.change(home.getByRole('textbox'), { target: { value: address } });
    fireEvent.submit(home.getByRole('textbox').closest('form')!);
    const checker = render(<AddressCheck lang={lang} dict={dict.addressCheck} />, {
      container: document.createElement('div'),
    });
    fireEvent.change(checker.getByRole('textbox'), { target: { value: address } });
    fireEvent.click(checker.getByRole('button', { name: dict.addressCheck.checkBtn }));
    const note = {
      en: 'Scam Sniffer archive',
      cn: 'Scam Sniffer 历史记录',
      tw: 'Scam Sniffer 歷史紀錄',
      jp: 'Scam Sniffer の過去の記録',
    }[lang];
    const full = checker.container.querySelector<HTMLElement>('.ac-result')!;
    for (const result of [home.getByRole('status'), full]) {
      await waitFor(() => expect(result?.textContent).toContain('UNKNOWN'));
      expect(result?.textContent).toContain(note);
      expect(result?.textContent).toContain(
        { en: 'Review required', cn: '需要复核', tw: '需要複核', jp: '要確認' }[lang]
      );
      expect(result?.textContent).not.toContain(dict.addressCheck.notInDatabase);
      expect(result.textContent).not.toMatch(/SCAM_SNIFFER|\bscam\b(?! Sniffer)/);
      // Only the collapsed Sepolia evidence may report a scoped non-match.
      const verdict = result.cloneNode(true) as HTMLElement;
      if (result === full) {
        const status = evidenceValue(verdict, 'Sepolia');
        expect(status.closest('details')?.open).toBe(false);
        expect(status.textContent).toBe(
          {
            en: 'No match in the stated scope · Current',
            cn: '指定范围内未命中 · 有效',
            tw: '指定範圍內未命中 · 有效',
            jp: '対象範囲内に一致なし · 有効',
          }[lang]
        );
        status.remove();
      }
      expect(verdict.textContent).not.toMatch(/No match|未命中|一致なし/);
    }
  });

  it('shows only the historical meaning of a stored tag on the compact home screen', async () => {
    const address = '0x' + '11'.repeat(20);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          address,
          chain: 'sepolia',
          risk_level: 'UNKNOWN',
          risk_score: 0,
          known_address: true,
          tags: ['sanctioned'],
          risk_factors: [],
          screening: {
            ...screening,
            degraded: true,
            reason_codes: ['no_confirmed_version'],
          },
        })
      )
    );
    const home = render(<HeroScreen lang={lang} d={getDictionary(lang).home.hero.screen} />, {
      container: document.createElement('div'),
    });
    fireEvent.change(home.getByRole('textbox'), { target: { value: address } });
    fireEvent.submit(home.getByRole('textbox').closest('form')!);
    const result = home.getByRole('status');
    await waitFor(() => expect(result.textContent).toContain(historical));
    expect(result.textContent).toContain(unknown);
    expect(result.textContent).not.toContain('sanctioned');
  });

  it('keeps the database fallback block and shows one historical warning on both result pages', async () => {
    const dict = getDictionary(lang);
    const address = '0x0330070fd38ec3bb94f58fa55d40368271e9e54a';
    // Mirrors the stored address and unavailable RPC in test_versioned_screening.py.
    const response = {
      address,
      chain: 'sepolia',
      risk_score: 100,
      risk_level: 'CRITICAL',
      known_address: true,
      tags: ['sanctioned', 'OFAC_SDN_ADVANCED', 'STATIC_SNAPSHOT', 'customer-note'],
      risk_factors: [{ name: 'database_risk_signal', score: 100 }],
      screening: {
        ...screening,
        address,
        action: 'block',
        degraded: true,
        registry_flag: null,
        known_address: true,
        triggered_rule_ids: [],
        reason_codes: [
          'no_confirmed_version',
          'rpc_unavailable',
          'database_tag_fallback',
          'high_risk_score',
        ],
      },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        Response.json(url.includes('risk-check') ? response : { data: { protocolStats: null } })
      )
    );
    const demo = render(<DemoExperience lang={lang} dict={dict.demo} />, {
      container: document.createElement('div'),
    });
    fireEvent.click(demo.getByRole('button', { name: dict.demo.screenBtn }));
    const checker = render(<AddressCheck lang={lang} dict={dict.addressCheck} />, {
      container: document.createElement('div'),
    });
    fireEvent.change(checker.getByRole('textbox'), { target: { value: address } });
    fireEvent.click(checker.getByRole('button', { name: dict.addressCheck.checkBtn }));
    for (const result of [
      demo.getByRole('status'),
      checker.container.querySelector('.ac-result'),
    ]) {
      await waitFor(() => expect(result?.textContent).toContain('database_tag_fallback'));
      const text = result?.textContent ?? '';
      expect(text).toContain(unknown);
      expect(text).toContain({ en: 'Block', cn: '阻止', tw: '阻止', jp: '拒否' }[lang]);
      expect(text).toContain('CRITICAL');
      expect(text).toContain('100');
      expect(text).toContain(database);
      expect(text).toContain('customer-note');
      expect(text).not.toMatch(/sanctioned|OFAC_SDN_ADVANCED|STATIC_SNAPSHOT/i);
      expect(text.split(historical)).toHaveLength(2);
    }
  });

  it('does not convert an old source tag into a second source of a verified list match', async () => {
    const dict = getDictionary(lang).demo;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          address: '0x0330070fd38ec3bb94f58fa55d40368271e9e54a',
          chain: 'sepolia',
          risk_level: 'CRITICAL',
          risk_score: 100,
          known_address: true,
          tags: ['OFAC_SDN_ADVANCED'],
          risk_factors: [{ name: 'registry_risk_signal' }],
          screening: {
            ...screening,
            list_status: 'match',
            quality: 'valid',
            action: 'block',
            registry_flag: true,
            sources: ['hmt'],
            reason_codes: ['registry_risk_signal'],
          },
        })
      )
    );
    const view = render(<DemoExperience lang={lang} dict={dict} />, {
      container: document.createElement('div'),
    });
    fireEvent.click(view.getByRole('button', { name: dict.screenBtn }));
    const result = view.getByRole('status');
    await waitFor(() => expect(result.textContent).toContain(historical));
    const source = { en: 'Sources', cn: '来源', tw: '來源', jp: '情報源' }[lang];
    expect(evidenceValue(result, source).textContent).toBe('hmt');
    expect(result.textContent).toContain(registry);
    expect(result.textContent).not.toContain('OFAC');
  });

  it('keeps a database signal visible on the home page and checker when no tags were supplied', async () => {
    const dict = getDictionary(lang);
    const address = '0x' + '42'.repeat(20);
    const response = {
      address,
      chain: 'sepolia',
      risk_level: 'UNKNOWN',
      risk_score: 0,
      known_address: false,
      tags: [],
      risk_factors: [{ name: 'database_risk_signal', description: 'OFAC SDN match' }],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        Response.json(url.includes('risk-check') ? response : { data: { protocolStats: null } })
      )
    );
    const home = render(<HeroScreen lang={lang} d={dict.home.hero.screen} />, {
      container: document.createElement('div'),
    });
    fireEvent.change(home.getByRole('textbox'), { target: { value: address } });
    fireEvent.submit(home.getByRole('textbox').closest('form')!);
    await waitFor(() => expect(home.getByRole('status').textContent).toContain('UNKNOWN'));
    expect(home.getByRole('status').textContent).toContain(database);

    const checker = render(<AddressCheck lang={lang} dict={dict.addressCheck} />, {
      container: document.createElement('div'),
    });
    fireEvent.change(checker.getByRole('textbox'), { target: { value: address } });
    fireEvent.click(checker.getByRole('button', { name: dict.addressCheck.checkBtn }));
    const result = checker.container.querySelector('.ac-result');
    await waitFor(() => expect(result?.textContent).toContain(database));
    const content = result?.textContent;
    expect(content).not.toContain(dict.addressCheck.notInDatabase);
    expect(content).not.toContain('OFAC SDN match');
  });

  it('labels registry and database factors in both demo tabs, retaining custom evidence', async () => {
    const dict = getDictionary(lang).demo;
    const response = {
      address: '0x0330070fd38ec3bb94f58fa55d40368271e9e54a',
      chain: 'sepolia',
      risk_level: 'HIGH',
      risk_score: 95,
      known_address: true,
      screening,
      tags: ['registry_risk_signal', 'database_risk_signal'],
      risk_factors: [
        { name: 'registry_risk_signal', description: 'OFAC SDN match' },
        { type: 'database_risk_signal', description: 'OFAC SDN match' },
        { name: 'OFAC SDN' },
        { name: 'custom', description: 'operator note' },
      ],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(response)));
    const view = render(<DemoExperience lang={lang} dict={dict} />, {
      container: document.createElement('div'),
    });
    fireEvent.click(view.getByRole('button', { name: dict.screenBtn }));
    const status = view.getByRole('status');
    await waitFor(() => expect(status.textContent).toContain('95/100'));
    expect(status.textContent).toContain(registry);
    expect(status.textContent).toContain(database);
    fireEvent.click(view.getByRole('tab', { name: dict.tabRisk }));
    const details = view.getByRole('status');
    expect(view.getByRole('tabpanel').contains(details)).toBe(true);
    expect(details.textContent).toContain(registry);
    expect(details.textContent).toContain(database);
    expect(details.textContent).toContain('operator note');
    expect(details.textContent).toContain(historical);
    expect(details.textContent).not.toContain('OFAC SDN');
  });

  it.each([true, false])('keeps signals distinct from a list match (compact=%s)', (compact) => {
    for (const [code, text] of [
      ['registry_risk_signal', registry],
      ['database_tag_fallback', database],
      ['ofac_coverage_unavailable', coverage],
    ]) {
      const output = renderToStaticMarkup(
        <ScreeningEvidence
          lang={lang}
          compact={compact}
          screening={{ ...screening, reason_codes: [code] }}
        />
      );
      expect(output).toContain(unknown);
      expect(output).toContain(text);
      if (!compact) expect(output).toContain(code);
    }
  });
});
