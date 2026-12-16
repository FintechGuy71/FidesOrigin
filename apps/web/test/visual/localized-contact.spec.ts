import { expect, test } from '@playwright/test';

const receiptId = '6caa7cb7-67d6-42c1-9468-95b98742eb21';

for (const [prefix, example, wallet, button, limit, confirmation] of [
  [
    '',
    'design examples',
    'not deployed on Sepolia',
    'Send Message',
    'Too many submissions',
    'Message sent!',
  ],
  ['/cn', '设计示例', '未在 Sepolia 部署', '发送留言', '提交次数过多', '留言已收到'],
  ['/tw', '設計範例', '未部署於 Sepolia', '送出留言', '送出次數過多', '我們已收到你的留言'],
  [
    '/jp',
    '設計例',
    'Sepolia にもデプロイされていません',
    '送信する',
    '送信回数が上限',
    'お問い合わせを受け付けました',
  ],
]) {
  test(`integration scenarios and contact feedback stay localized in ${prefix || 'English'}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const posts: unknown[] = [];
    await page.route('**/api/v1/contact', (route) => {
      posts.push(route.request().postDataJSON());
      return posts.length === 1
        ? route.fulfill({ status: 429, json: { success: false } })
        : route.fulfill({
            json: { success: true, message: 'Accepted', receiptId, receiptScope: 'stored' },
          });
    });

    await page.goto(prefix + '/case-studies');
    await expect(page.locator('.case-studies-hero')).toContainText(example);
    const card = page.locator('.case-study-card').filter({ hasText: 'CompliantSmartWallet' });
    await expect(card).toContainText('ERC-4337');
    await expect(card).toContainText(wallet);
    await expect(card.locator('a[href$="/use-cases/smart-wallet"]')).toHaveAttribute(
      'href',
      prefix + '/use-cases/smart-wallet'
    );
    await expect(page.locator('.scenario-figure')).toHaveCount(3);
    await page.locator('.cta-buttons a[href$="/contact"]').click();
    await expect(page).toHaveURL(prefix + '/contact');
    await expect(page.locator('main a[href$="/docs"]')).toHaveAttribute('href', prefix + '/docs');

    const form = page.locator('#contactForm');
    const submit = form.getByRole('button', { name: button, exact: true });
    await form.locator('#name').fill('Local test');
    await form.locator('#email').fill('test@example.org');
    await form.locator('#use-case').selectOption('smart-wallet');
    await form.locator('#message').fill('Local form test');
    await submit.click();
    await expect(form.getByRole('alert')).toContainText(limit);
    await expect(form.locator('#message')).toHaveValue('Local form test');
    expect(posts).toHaveLength(1);

    await submit.click();
    await expect(form.getByRole('status')).toContainText(confirmation);
    await expect(form.getByRole('status')).toContainText(receiptId);
    await expect(form.getByRole('alert')).toHaveCount(0);
    await expect(form.locator('#message')).toHaveValue('');
    expect(posts).toHaveLength(2);
    for (const body of posts) expect(body).toMatchObject({ use_case: 'smart-wallet', website: '' });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    ).toBeLessThanOrEqual(1);
  });
}
