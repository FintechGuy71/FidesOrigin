import { expect, test } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { receipts, rootUpdate, shortHash } from "../../components/art/auditEvidence";

const routes = [
  ["/", "hero", "cap-1", "cap-2", "cap-3"],
  ["/about", "about-trust"],
  ["/security", "security-review"],
  ["/use-cases/stablecoin-compliance", "use-case-stablecoin"],
  ["/use-cases/rwa-tokenization", "use-case-rwa"],
  ["/use-cases/smart-wallet", "use-case-smart-wallet"],
  ["/case-studies", "scenario-stablecoin-controls", "scenario-rwa-controls", "scenario-wallet-controls"],
  ...[
    "travel-rule-on-chain", "ofac-sanctions-screening-blockchain", "hong-kong-stablecoin-license",
    "mica-stablecoin-compliance", "why-on-chain-compliance",
  ].map(slug => ["/blog/" + slug, slug]),
];

test("studio examples connect each localized decision to its inputs and rule", async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const comparison = "/studio/address-comparison.json";
  const eligibility = "/studio/jurisdiction-example.json";
  const addresses = await (await request.get(comparison)).json();
  const rule = await (await request.get(eligibility)).json();
  expect(addresses.example).toBe(true);
  expect(addresses.method).toBe("https://ofac.treasury.gov/faqs/594");
  for (const value of [addresses.input, addresses.candidate]) expect(value).toMatch(/^0x[0-9a-f]{40}$/i);
  expect(addresses.input.slice(0, -1)).toBe(addresses.candidate.slice(0, -1));
  expect(addresses.input.toLowerCase()).not.toBe(addresses.candidate.toLowerCase());
  expect(addresses.exactMatch).toBe(false);
  expect(rule.example).toBe(true);
  expect(rule.interfaceSource).toMatch(/use-cases-rwa-tokenization\.en\.tsx#L58-L68$/);
  expect(rule.recipient.accredited).toBe(true);
  expect(rule.allowedJurisdictions).not.toContain(rule.recipient.jurisdiction);
  expect(rule.transferAllowed).toBe(false);
  for (const prefix of ["", "/cn", "/tw", "/jp"]) {
    await page.goto(prefix || "/");
    const limit = page.locator(".origin-field a[href='#transfer-limit']");
    await limit.focus();
    await expect(limit).toBeFocused();
    await limit.press("Enter");
    const target = page.locator("#transfer-limit");
    await expect(target).toBeInViewport();
    await expect(target).toContainText("50 ≤ 1M");
    await expect(target.locator('a[href$="CompliantStableCoin.sol#L286-L297"]')).toBeVisible();

    await page.goto(prefix + "/blog/ofac-sanctions-screening-blockchain");
    const plate = page.locator(".fio-plate");
    await expect(plate.locator(`a[href="${addresses.method}"]`)).toBeVisible();
    const link = plate.locator(`a[href="${comparison}"]`);
    for (const value of [addresses.input, addresses.candidate]) {
      await expect(link).toContainText(value.slice(0, 6) + "…" + value.slice(-4));
    }
    await page.goto(prefix + "/use-cases/rwa-tokenization");
    await expect(plate.locator(`a[href="${rule.interfaceSource}"]`)).toBeVisible();
    await expect(plate.locator(`a[href="${eligibility}"]`)).toBeVisible();
  }
});

test("feed counts are dated and keep phishing separate from the sanctions tree", async ({ page, request }) => {
  // This test covers the historical fallback. The live source labels use the active release.
  await page.clock.setFixedTime(new Date("2030-01-01T00:00:00Z"));
  await page.route("**/api/v1/public/stats*", route => route.abort());
  const link = "/studio/feed-snapshot.json";
  const snapshot = await (await request.get(link)).json();
  const proof = await (await request.get("/studio/merkle-proof.json")).json();
  expect(snapshot.observedAt.slice(0, 10)).toBe("2026-12-16");
  expect(snapshot.sanctions.unique).toBe(proof.treeSize);
  expect(snapshot.sanctions.root).toBe(proof.root);
  expect(snapshot.phishing.includedInSanctionsTree).toBe(false);
  await page.setViewportSize({ width: 320, height: 740 });
  for (const path of ["/", "/cn", "/tw", "/jp"]) {
    await page.goto(path);
    const source = page.locator(`.studio-summary a[href="${link}"]`);
    await expect(source).toBeVisible();
    await expect(source).toContainText("2026");
    expect(await source.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    const notes = page.locator(".studio-key").filter({ has: source }).locator(".studio-note");
    const { ofac, uksl, openSanctions } = snapshot.sanctions.sources;
    const counts = [ofac, uksl, openSanctions, snapshot.phishing.scamSniffer];
    await expect(notes).toHaveCount(4);
    for (const [index, value] of counts.entries()) {
      await expect(notes.nth(index).locator("small")).toContainText(String(value));
    }
  }
});

test("zoomed hero preserves Chinese and Japanese words at narrow widths", async ({ page }) => {
  for (const [path, width, sample, stage] of [
    ["/cn", 390, "示例", "链上执行"],
    ["/tw", 390, "範例", "鏈上執行"],
    ["/jp", 320, "例", "ポリシー"],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(path);
    await page.evaluate(async () => {
      document.documentElement.style.fontSize = "200%";
      await document.fonts.ready;
    });
    for (const [selector, word] of [[".origin-network", sample], [".hero-field-art > span", stage]]) {
      const label = page.locator(selector);
      await expect(label).toBeVisible();
      const lines = await label.evaluate((element, text) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode();
        while (node && !node.textContent?.includes(text)) node = walker.nextNode();
        if (!node) return 0;
        const offset = node.textContent!.indexOf(text);
        const range = document.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + text.length);
        return new Set(Array.from(range.getClientRects(), rect => Math.round(rect.top))).size;
      }, word);
      expect.soft(lines, word).toBe(1);
    }
  }
});

test("localized studio captions match the page language and fit narrow plates", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const captions = [
    ["security", "审查矩阵", "審查矩陣", "レビュー項目"],
    ["use-cases/rwa-tokenization", "资格审核", "資格審核", "適格性"],
    ["use-cases/stablecoin-compliance", "发行", "發行", "発行"],
    ["use-cases/smart-wallet", "钱包", "錢包", "ウォレット"],
    ["blog/why-on-chain-compliance", "执行", "執行", "実行"],
  ];
  for (const [route, ...labels] of captions) {
    for (const [index, locale] of ["cn", "tw", "jp"].entries()) {
      const url = `/${locale}/${route}`;
      await page.goto(url);
      await page.evaluate(() => document.fonts.ready);
      const pair = await page.locator(".studio-key text").evaluateAll(nodes => nodes.map(node => {
        const { left, right } = node.getBoundingClientRect();
        return { text: node.textContent, left, right };
      }));
      expect(pair, url).toHaveLength(2);
      expect.soft(pair[0].text, url).toBe(labels[index]);
      expect.soft(pair[1].text, url).toMatch(/[\p{Script=Han}\p{Script=Katakana}]/u);
      expect.soft(pair[1].left - pair[0].right, url).toBeGreaterThan(8);
      expect.soft(pair[1].right, url).toBeLessThanOrEqual(320);
    }
  }
});

test("mobile audit evidence can be read and verified outside the SVG in every locale", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/v1/public/**", route => route.abort());
  for (const url of ["/", "/cn", "/tw", "/jp"]) {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    const links = page.locator(".capability-source a");
    await expect(links).toHaveCount(4);
    if (process.env.PLATE_EVIDENCE_DIR) {
      const locale = url.slice(1) || "en";
      await page.locator(".capability-source").screenshot({
        path: path.join(process.env.PLATE_EVIDENCE_DIR, "sources", locale + ".png"),
        animations: "disabled",
      });
    }
    await expect(page.locator("#risk-receipts dt").last()).toContainText(shortHash(rootUpdate.root));
    for (const [i, record] of [...receipts, rootUpdate].entries()) {
      const link = links.nth(i);
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute("href", "https://eth-sepolia.blockscout.com/tx/" + record.tx);
      await expect(link).toContainText("#" + record.block);
      await expect(link).toContainText(shortHash(record.tx));
      const bounds = await link.evaluate(a => {
        const rect = a.getBoundingClientRect();
        return { left: rect.left, right: rect.right, font: parseFloat(getComputedStyle(a).fontSize) };
      });
      expect(bounds.left).toBeGreaterThanOrEqual(0);
      expect(bounds.right).toBeLessThanOrEqual(320);
      expect(bounds.font).toBeGreaterThanOrEqual(14);
    }
  }
});

for (const width of [1440, 390, 320]) {
  test(`17 illustrations at ${width}px keep their labels inside the plate and clear of paths`, async ({ page }, info) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const root = process.env.PLATE_EVIDENCE_DIR || info.outputPath("plates");
    const dest = width === 1440 ? root : path.join(root, String(width));
    await mkdir(dest, { recursive: true });
    const manifest = [];
    // The static export already contains its timestamped metrics.
    await page.route("**/api/v1/public/**", route => route.abort());
    for (const [url, ...names] of routes) {
      const response = await page.goto(url, { waitUntil: "domcontentloaded" });
      expect(response?.ok()).toBeTruthy();
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const frames = page.locator(".hero-field-art, .fio-plate");
      await expect(frames).toHaveCount(names.length);
      for (const [i, name] of names.entries()) {
        const frame = frames.nth(i);
        await frame.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
        await expect(frame).toBeVisible();
        await expect(frame.locator("svg").first()).toBeVisible();
        if (name !== "hero") {
          const picture = frame.locator("img");
          // WebKit can change currentSrc after a lazy image enters the viewport.
          await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
          await picture.evaluate((img: HTMLImageElement) => img.decode());
        }
        const geometry = await frame.evaluate(el => {
          const box = el.getBoundingClientRect();
          const labels = Array.from(el.querySelectorAll("text")).map(node => {
            const r = node.getBoundingClientRect();
            return { text: node.textContent, x: r.left - box.left, y: r.top - box.top, width: r.width, height: r.height };
          }).filter(r => r.width && r.height);
          const collisions = new Set<string>();
          for (const [j, a] of labels.entries()) {
            for (const b of labels.slice(j + 1)) {
              if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) {
                collisions.add(`${a.text} / ${b.text}`);
              }
            }
          }
          // Sample actual outlines. A containing circle or rectangle can share a
          // bounding box with a label without crossing the text.
          for (const shape of el.querySelectorAll<SVGGeometryElement>("path, circle, rect, line, ellipse")) {
            const matrix = shape.getScreenCTM();
            if (!matrix || !labels.length) continue;
            const len = shape.getTotalLength();
            const step = 0.75 / Math.hypot(matrix.a, matrix.b);
            for (let d = 0; d <= len; d += step) {
              const p = shape.getPointAtLength(d).matrixTransform(matrix);
              const x = p.x - box.left, y = p.y - box.top;
              for (const a of labels) {
                if (x >= a.x && x <= a.x + a.width && y >= a.y && y <= a.y + a.height) {
                  collisions.add(`${a.text} / ${shape.tagName}`);
                }
              }
            }
          }
          return { width: box.width, height: box.height, labels, collisions: [...collisions] };
        });
        expect(geometry.width).toBeGreaterThan(100);
        const visible = geometry.labels.map(label => label.text);
        if (name !== "hero" || width === 1440) expect(visible.length, name).toBeGreaterThan(0);
        if (name === "travel-rule-on-chain") {
          expect(visible).toEqual(expect.arrayContaining(["PAYMENT REQUEST", "COMPLIANCE ACK"]));
        }
        if (name === "cap-3") {
          expect(visible).toEqual(expect.arrayContaining(["12 DEC 2026", "MERKLE ROOT · 10 DEC 2026"]));
        }
        if (name === "security-review") expect(visible.some(label => label?.includes("EXAMPLE"))).toBe(true);
        for (const label of geometry.labels) {
          expect.soft(label.x, name + " " + label.text).toBeGreaterThanOrEqual(-1);
          expect.soft(label.y, name + " " + label.text).toBeGreaterThanOrEqual(-1);
          expect.soft(label.x + label.width, name + " " + label.text).toBeLessThanOrEqual(geometry.width + 1);
          expect.soft(label.y + label.height, name + " " + label.text).toBeLessThanOrEqual(geometry.height + 1);
        }
        expect.soft(geometry.collisions, name + " label collisions").toEqual([]);
        await frame.screenshot({ path: path.join(dest, name + ".png"), animations: "disabled", type: "png" });
        manifest.push({ name, url, ...geometry });
      }
    }
    expect(manifest).toHaveLength(17);
    await writeFile(path.join(dest, "measures.json"), JSON.stringify(manifest, null, 2));
  });
}
