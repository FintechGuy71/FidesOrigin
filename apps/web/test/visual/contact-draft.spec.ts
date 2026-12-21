import { expect, test, type Route } from '@playwright/test';

for (const [prefix, unsent] of [
  ['', 'Your recent edits have not been sent'],
  ['/cn', '后续修改尚未发送'],
  ['/tw', '後續修改尚未送出'],
  ['/jp', 'その後の変更は送信されていません'],
]) {
  test(`${prefix}/contact preserves edits made while waiting for the receipt`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const posts: Route[] = [];
    await page.route('**/v1/contact', (route) => {
      posts.push(route);
    });
    await page.goto(prefix + '/contact');
    const form = page.locator('#contactForm');
    const send = form.locator('button[type=submit]');
    const message = form.locator('#message');
    await form.locator('#name').fill('Local test');
    await form.locator('#email').fill('test@example.org');
    await form.locator('#use-case').selectOption('stablecoin');
    await message.fill('First message');
    await send.click();
    await expect.poll(() => posts.length).toBe(1);
    expect(posts[0].request().postDataJSON()).toMatchObject({ message: 'First message' });
    await message.fill('New draft');
    await form.locator('#use-case').selectOption('smart-wallet');
    await posts[0].fulfill({
      json: { success: true, receiptScope: 'stored', receiptId: 'test-id' },
    });
    await expect(form.getByRole('status')).toContainText('test-id');
    await expect(message).toHaveValue('New draft');
    await expect(form.locator('#use-case')).toHaveValue('smart-wallet');
    await expect(form.getByRole('status')).toContainText(unsent);
    expect(posts).toHaveLength(1);
    await send.click();
    await expect.poll(() => posts.length).toBe(2);
    expect(posts[1].request().postDataJSON()).toMatchObject({
      message: 'New draft',
      use_case: 'smart-wallet',
    });
    await posts[1].fulfill({ json: { success: true } });
    await expect(message).toHaveValue('');
    await expect(form.getByRole('status')).not.toContainText(unsent);
  });
}
