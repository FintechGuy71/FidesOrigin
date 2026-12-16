import { renderToStaticMarkup } from 'react-dom/server';
import { fireEvent, render, waitFor } from '@testing-library/react';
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
    expect(status.textContent).toContain(registry);
    expect(status.textContent).toContain(database);
    expect(status.textContent).toContain('operator note');
    expect(status.textContent).not.toContain('OFAC SDN match');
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
