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
    for (const [i, record] of [...receipts, rootUpdate].entries()) {
      const link = links.nth(i);
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute("href", "https://eth-sepolia.blockscout.com/tx/" + record.tx);
      await expect(link).toContainText("#" + record.block);
      await expect(link).toContainText(shortHash("root" in record ? record.root : record.tx));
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
