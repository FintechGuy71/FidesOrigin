import { test, expect } from "@playwright/test";

// Give each locale its own browser context and navigation budget on slow runners.
for (const locale of ["cn", "tw", "jp"]) {
  test(`localized headings never leave a character on its own line (${locale})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("**/api/v1/public/**", route => route.abort());
    for (const route of ["verification", "pricing", "security", "docs", "blog/why-on-chain-compliance"]) {
      await page.goto(`/${locale}/${route}`);
      await page.evaluate(() => document.fonts.ready);
      for (const width of [320, 375, 390, 1280, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(async () => {
          // WebKit can still interpolate a nested span's font after the viewport changes.
          await new Promise(resolve => requestAnimationFrame(resolve));
          const headings = document.querySelectorAll("main h1, main h2");
          const transitions = Array.from(headings).flatMap(heading =>
            heading.getAnimations({ subtree: true }).filter(animation => animation instanceof CSSTransition)
          );
          await Promise.allSettled(transitions.map(transition => transition.finished));
          await document.fonts.ready;
        });
        const orphans = await page.locator("main h1, main h2").evaluateAll(headings => headings.flatMap(heading => {
          // A range over the whole heading also measures each wrapping span twice.
          const text = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
          const em = parseFloat(getComputedStyle(heading).fontSize);
          const range = document.createRange();
          let lineTop = -Infinity;
          let lastLine = "";
          for (let node = text.nextNode(); node; node = text.nextNode()) {
            let offset = 0;
            for (const character of node.textContent ?? "") {
              range.setStart(node, offset);
              offset += character.length;
              range.setEnd(node, offset);
              const rect = range.getBoundingClientRect();
              if (!rect.width) continue;
              if (Math.abs(rect.top - lineTop) > em / 2) {
                lineTop = rect.top;
                lastLine = "";
              }
              lastLine += character;
            }
          }
          return Array.from(lastLine.trim()).length === 1 ? [heading.textContent] : [];
        }));
        expect.soft(orphans, `/${locale}/${route} at ${width}px`).toEqual([]);
      }
    }
  });
}

test("verification query and public metrics align with room around their controls", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/v1/public/**", route => route.abort());
  for (const prefix of ["", "/cn", "/tw", "/jp"]) {
    await page.goto(prefix + "/verification");
    await page.evaluate(() => document.fonts.ready);
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const panel = page.locator(".bg-secondary .origin-screen");
      await expect(panel.getByRole("textbox")).toBeEnabled();
      const padding = await panel.evaluate(element => {
        const box = element.getBoundingClientRect();
        const form = element.querySelector("form")!.getBoundingClientRect();
        return Math.min(form.x - box.x, box.right - form.right);
      });
      expect.soft(padding, prefix + " at " + width).toBeGreaterThanOrEqual(16);
      if (width >= 1024) {
        // Measure both sides in the same layout pass as the columns reflow.
        await expect.poll(() => panel.evaluate(element => {
          const metrics = document.querySelector("[data-metrics-status]")!.getBoundingClientRect();
          return Math.abs(metrics.bottom - element.getBoundingClientRect().bottom);
        }), prefix + "/verification").toBeLessThan(2);
      }
    }
  }
});

test("verification query controls remain inside their panel", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.route("**/api/v1/public/stats*", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ risk_addresses_total: 5348, risk_addresses_high: 132, generated_at: "2026-11-28T10:00:00+00:00" }) }));
  await page.route("**/api/v1/public/onchain-profiles*", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ onchain_profiles_total: 0 }) }));
  await page.goto("/verification", { waitUntil: "domcontentloaded" });
  const panel = page.locator(".bg-secondary .origin-screen");
  const button = panel.getByRole("button", { name: "Screen", exact: true });
  await expect(button).toBeEnabled();
  const panelBox = await panel.boundingBox();
  const buttonBox = await button.boundingBox();
  expect(panelBox).not.toBeNull();
  expect(buttonBox).not.toBeNull();
  expect(buttonBox!.x).toBeGreaterThanOrEqual(panelBox!.x);
  expect(buttonBox!.x + buttonBox!.width).toBeLessThanOrEqual(panelBox!.x + panelBox!.width + 1);
  const formDirection = await panel.locator("form").evaluate(form => getComputedStyle(form).gridTemplateColumns.split(" ").length);
  expect(formDirection).toBe(1);
});


test("demo tabs and contact form have space below the hero", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const url of ["/demo", "/cn/demo", "/tw/demo", "/jp/demo", "/contact"]) {
    await page.goto(url);
    for (const width of [375, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const gap = await page.locator(".demo-tabs, .contact-form").evaluate(element =>
        element.getBoundingClientRect().top - document.querySelector("main section")!.getBoundingClientRect().bottom
      );
      expect.soft(gap, url + " at " + width).toBeGreaterThanOrEqual(24);
    }
  }
});

test("demo keeps the full address visible on phones and the submit button in the desktop viewport", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const prefix of ["", "/cn", "/tw", "/jp"]) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(prefix + "/demo");
    await page.evaluate(() => document.fonts.ready);
    const panel = page.getByRole("tabpanel");
    await expect.soft(panel.getByRole("button")).toBeInViewport({ ratio: 1 });
    for (const tab of await page.getByRole("tab").all()) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await tab.click();
      const field = panel.getByRole("textbox");
      await expect(field).toHaveValue(/^0x[0-9a-f]{40}$/i);
      await expect.poll(() => panel.evaluate(element => {
        const field = element.querySelector("textarea")!.getBoundingClientRect();
        const button = element.querySelector("button")!.getBoundingClientRect();
        return field.right < button.left && Math.abs(field.top - button.top) < 2
          && Math.abs(field.bottom - button.bottom) < 2;
      }), prefix + "/demo").toBe(true);
      for (const width of [320, 375, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await expect.poll(() => field.evaluate(node =>
          node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight
        ), `${prefix}/demo at ${width}px`).toBe(true);
      }
      const replacement = "0x" + "7a".repeat(20);
      await field.fill(replacement);
      await expect(field).toHaveValue(replacement);
      expect.soft(await field.evaluate(node => node.scrollLeft + node.scrollTop), prefix).toBe(0);
    }
  }
});

test("mobile contact and release illustrations stay legible above the page title", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ["/contact", "/changelog", "/cn/changelog", "/tw/changelog", "/jp/changelog"]) {
    await page.goto(path);
    await page.evaluate(() => document.fonts.ready);
    const image = await page.locator("main img").first().boundingBox();
    const title = await page.getByRole("heading", { level: 1 }).boundingBox();
    expect.soft(image!.width, path).toBeGreaterThanOrEqual(130);
    expect.soft(image!.y + image!.height, path).toBeLessThanOrEqual(title!.y);
  }
});

test("Japanese regulatory article headings keep the topic on two lines", async ({ page }) => {
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    for (const article of ["hong-kong-stablecoin-license", "mica-stablecoin-compliance", "ofac-sanctions-screening-blockchain"]) {
      await page.goto("/jp/blog/" + article);
      await page.evaluate(() => document.fonts.ready);
      const lines = await page.getByRole("heading", { level: 1 }).evaluate(title =>
        Math.round(title.getBoundingClientRect().height / parseFloat(getComputedStyle(title).lineHeight))
      );
      expect.soft(lines, article + " at " + width).toBe(2);
    }
  }
});

test("security review metrics fill the hero in two rows on phones and one on desktop", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const prefix of ["", "/cn", "/tw", "/jp"]) {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(prefix + "/security");
    await page.evaluate(() => document.fonts.ready);
    const cells = await page.locator(".audit-stat").evaluateAll(items => items.map(item => {
      const { x, y } = item.getBoundingClientRect();
      return { x, y };
    }));
    expect(cells).toHaveLength(4);
    expect.soft(cells[0].y).toBe(cells[1].y);
    expect.soft(cells[2].y).toBe(cells[3].y);
    expect.soft(cells[0].x).toBe(cells[2].x);
    expect.soft(cells[1].x).toBeGreaterThan(cells[0].x);
    await page.setViewportSize({ width: 1280, height: 900 });
    const stats = await page.locator(".audit-stats").boundingBox();
    const figure = await page.locator(".art-picture").boundingBox();
    expect.soft(Math.abs(stats!.x + stats!.width - figure!.x - figure!.width)).toBeLessThan(2);
  }
});

test("standalone admin login renders the original logo and complete form", async ({ page }) => {
  await page.route("**/api/v1/auth/me", route => route.fulfill({ status: 401, contentType: "application/json", body: "{}" }));
  await page.goto("/admin/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "管理员登录" })).toBeVisible();
  const logo = page.getByRole("img", { name: "FidesOrigin" });
  await expect(logo).toHaveAttribute("src", "/brand/logo-icon-56.png");
  await expect(page.getByLabel("用户名", { exact: true })).toBeVisible();
  await expect(page.getByLabel("密码", { exact: true })).toBeVisible();
  const button = page.getByRole("button", { name: "登录", exact: true });
  await expect(button).toBeVisible();
  expect(await button.evaluate(node => getComputedStyle(node).backgroundColor)).toBe("rgb(255, 177, 147)");
});
