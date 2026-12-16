import { expect, test } from '@playwright/test';
import deployments from '../../../../packages/config/deployments.json';

for (const prefix of ['', '/cn', '/tw', '/jp']) {
  test(`documentation identifies data sources and working examples in ${prefix || 'English'}`, async ({
    page,
  }) => {
    await page.goto(`${prefix}/docs`);
    const docs = page.locator('.docs-content');
    const registry = docs
      .locator('.docs-arch-item')
      .filter({ has: page.getByRole('heading', { name: 'RiskRegistry', exact: true }) });
    expect(await registry.innerText()).toContain('onchain_profiles_total');
    expect(await registry.innerText()).toContain('risk_addresses_total');
    expect(await docs.innerText()).toMatch(/GitHub Packages[\s\S]+npm install @fintechguy71/);
    await expect(page.locator(`.docs-sidebar a[href="${prefix}/verification"]`)).toHaveCount(1);

    await page.goto(`${prefix}/docs/api`);
    const paths = await docs.locator('.docs-endpoint-path').allTextContents();
    expect(paths).toEqual(
      expect.arrayContaining([
        '/public/stats',
        '/public/onchain-profiles',
        '/public/risk-check',
        '/risk/batch-check',
      ])
    );
    expect(paths).not.toContain('/address/search');
    const batch = docs.locator('.docs-endpoint').filter({ hasText: '/risk/batch-check' });
    const examples = await batch.locator('pre').allTextContents();
    const request = JSON.parse(examples[0]);
    const response = JSON.parse(examples[1]);
    expect(request.addresses).toHaveLength(response.summary.total);
    expect(response.results).toHaveLength(response.summary.total);
    expect(response.results[0]).toMatchObject({ known_address: false, risk_level: 'UNKNOWN' });

    await page.goto(`${prefix}/docs/sdk`);
    const code = await docs.locator('pre').allTextContents();
    expect(code.join('\n')).toContain(deployments.networks.sepolia.current.CompliantStableCoin);
    expect(code.at(-1)).toContain("from '@fintechguy71/fidesorigin-sdk/react'");
    expect(code.at(-1)).not.toMatch(/apiKey|https:\/\/fidesorigin\.com/);
    expect(await docs.innerText()).toMatch(/read:packages[\s\S]+npm install @fintechguy71/);

    await page.goto(`${prefix}/use-cases/rwa-tokenization`);
    const source = await page.locator('.uc-code pre').innerText();
    expect(source).toContain('super._update(');
    expect(source).not.toMatch(/CompliantERC20|_beforeTokenTransfer/);
    await expect(page.locator(`.cta-buttons a[href="${prefix}/contact"]`)).toHaveCount(1);
  });
}
