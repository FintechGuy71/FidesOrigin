import { chromium, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import stats from "../test/visual/public-stats.json" with { type: "json" };
import screeningTotals from "../test/visual/protocol-stats.json" with { type: "json" };
import { mockIntelligence } from "../test/visual/chain-intelligence-fixture.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const out = path.join(root, "out");
const base = process.env.UI_BASE_URL || "http://127.0.0.1:8310";
const selfHosted = !process.env.UI_BASE_URL;
if (selfHosted) {
  process.env.VISUAL_AUDIT_MODE = "true";
  await import("../test/visual/static-server.mjs");
}
const fullPage = process.env.UI_FULL_PAGE === "true";
const checkA11y = process.env.UI_A11Y === "true";
const evidence = path.resolve(process.env.UI_EVIDENCE_DIR || path.join(root, "test-results/all-routes"));
fs.mkdirSync(evidence, { recursive: true });

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const target = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(target) : [target];
  });
}

const htmlFiles = walk(out).filter(file => file.endsWith(".html") || file === path.join(out, "intelligence"));
const requestedRoutes = new Set((process.env.ROUTE_FILTER || "").split(",").map(value => value.trim()).filter(Boolean).map(value => value.startsWith("/") ? value : `/${value}`));
const routes = htmlFiles.map(file => {
  const relative = path.relative(out, file).replaceAll("\\", "/");
  if (relative === "index.html") return "/";
  if (relative === "intelligence") return "/intelligence";
  if (relative.endsWith("/index.html")) return `/${relative.slice(0, -"index.html".length)}`;
  return `/${relative.slice(0, -".html".length)}`;
}).sort().filter(route => !requestedRoutes.size || requestedRoutes.has(route));

const dashboardStats = {
  today_blocked: { value: 12, change: 4 },
  risk_addresses: {
    value: 144, change: null, methodology: "sepolia-attributed-v2", release_status: "current",
    data_version: "1".repeat(64), block_number: 100, root: "0x" + "2".repeat(64),
    evidence_at: new Date(Date.now() - 60_000).toISOString(),
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  },
  compliance_rate: { value: null, change: null }, monitored_transactions: { value: 1200, change: 8 },
  risk_trend: [{ time: "10:00", score: 18 }, { time: "11:00", score: 42 }],
};

async function mockNetwork(page) {
  await mockIntelligence(page);
  await page.route("**/api/v1/public/stats*", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...stats, generated_at: new Date().toISOString() }) }));
  await page.route("**/api/v1/auth/me", route => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.route("**/api/v1/dashboard/stats", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ stats: dashboardStats }) }));
  await page.route("**/api/v1/dashboard/events", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ events: [] }) }));
  await page.route("**/api/v1/public/onchain-profiles*", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ onchain_profiles_total: 1 }) }));
  await page.route("https://api.studio.thegraph.com/**", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: { protocolStats: screeningTotals, riskProfiles: [{ id: `0x${"1".repeat(40)}` }] } }) }));
  // Isolate analytics before page code runs: no third-party preflight, beacon, or
  // keepalive request can stall a real-host navigation or outlive a closed page.
  await page.addInitScript(() => {
    const nativeFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const value = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (new URL(value, window.location.href).hostname === "plausible.io") return Promise.resolve(new Response("ok", { status: 202 }));
      return nativeFetch(input, init);
    };
    if (navigator.sendBeacon) navigator.sendBeacon = () => true;
  });
}

function targetExists(href) {
  const url = new URL(href, "https://fidesorigin.local");
  const pathname = decodeURIComponent(url.pathname);
  if (pathname === "/") return fs.existsSync(path.join(out, "index.html"));
  // 品牌资产、下载文件与其他静态资源直接按文件存在性验证。
  if (fs.existsSync(path.join(out, pathname.slice(1)))) return true;
  const candidates = pathname.endsWith("/")
    ? [path.join(out, pathname.slice(1), "index.html")]
    : [path.join(out, `${pathname.slice(1)}.html`), path.join(out, pathname.slice(1), "index.html")];
  return candidates.some(candidate => fs.existsSync(candidate));
}

const browser = await chromium.launch({ headless: true });
const report = { generatedAt: new Date().toISOString(), base, routes: routes.length, viewports: 2, checks: [], failures: [] };

try {
  for (const viewport of [{ name: "desktop", width: 1440, height: 900 }, { name: "mobile", width: 390, height: 844 }]) {
    // Reuse real-host connections per viewport to avoid bursts of fresh TLS sessions.
    // Local audit routes keep isolated contexts for deterministic state.
    const sharedContext = selfHosted ? null : await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, reducedMotion: "reduce", deviceScaleFactor: 1 });
    for (const route of routes) {
      const name = `${viewport.name}-${route === "/" ? "home" : route.replaceAll("/", "_").replace(/^_/, "")}`;
      const context = sharedContext ?? await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, reducedMotion: "reduce", deviceScaleFactor: 1 });
      const page = await context.newPage();
      await mockNetwork(page);
      const errors = [];
      page.on("pageerror", error => errors.push(`page: ${error.message}`));
      page.on("console", message => {
        const expectedNotFoundMessage = route === "/404" && message.text() === "Failed to load resource: the server responded with a status of 404 ()" && message.location().url === `${base}${route}`;
        if (message.type() === "error" && !expectedNotFoundMessage) errors.push(`console: ${message.text()}`);
      });
      page.on("response", response => {
        const expectedNotFound = route === "/404" && response.status() === 404 && response.url() === `${base}${route}`;
        if (response.status() >= 400 && !expectedNotFound) errors.push(`http ${response.status()}: ${response.url()}`);
      });
      page.on("requestfailed", request => errors.push(`request: ${request.url()} ${request.failure()?.errorText || "failed"}`));
      const check = { name, route, viewport: viewport.name, screenshot: "", errors: [], badLinks: [], a11y: [], overflow: 0, mainCount: 0, h1Visible: false, navigationRetries: 0, navigationRetryReason: "" };
      try {
        // Real hosts may keep telemetry or third-party connections open indefinitely.
        // Assert actual page readiness instead of treating networkidle as a proxy for UI health.
        let response;
        try {
          response = await page.goto(`${base}${route}`, { waitUntil: selfHosted ? "networkidle" : "domcontentloaded", timeout: selfHosted ? 30_000 : 60_000 });
        } catch (error) {
          // One bounded navigation retry is allowed for transient transport failures.
          // Assertions, accessibility violations, and HTTP errors are never retried or hidden.
          check.navigationRetries = 1;
          check.navigationRetryReason = error.message.split("\n")[0];
          await page.waitForTimeout(1000);
          response = await page.goto(`${base}${route}`, { waitUntil: selfHosted ? "networkidle" : "domcontentloaded", timeout: selfHosted ? 30_000 : 60_000 });
        }
        const expectedStatus = !selfHosted && route === "/404" ? 404 : 200;
        if (!response || response.status() !== expectedStatus) errors.push(`navigation: ${response?.status() ?? "no response"} (expected ${expectedStatus})`);
        await page.locator("h1:visible").first().waitFor({ state: "visible", timeout: 15_000 });
        await page.evaluate(() => document.fonts.ready);
        if (route.endsWith("/address-check")) {
          const totals = page.locator(".ac-summary .num");
          await expect(totals).toHaveText(["12", "9", "1", "2"]);
          check.screeningTotals = await totals.allTextContents();
        }
        check.mainCount = await page.locator('main, [role="main"]').count();
        check.h1Visible = (await page.locator("h1:visible").count()) > 0;
        check.overflow = await page.evaluate(() => Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, document.body.scrollWidth - window.innerWidth));
        const links = await page.locator("a[href]").evaluateAll(items => items.map(item => item.getAttribute("href") || ""));
        for (const href of links) {
          if (!href || href === "#" || href.startsWith("javascript:")) check.badLinks.push(href || "empty");
          if (href.startsWith("#") && !(await page.locator(href).count())) check.badLinks.push(`missing anchor ${href}`);
          if ((href.startsWith("/") || href.startsWith("./")) && !targetExists(href)) check.badLinks.push(`missing target ${href}`);
        }
        if (checkA11y) {
          const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
          check.a11y = result.violations.map(violation => ({ id: violation.id, impact: violation.impact, nodes: violation.nodes.map(node => ({ target: node.target, summary: node.failureSummary })) }));
        }
        if (fullPage) {
          // Exercise deferred artwork before capturing the complete page; the
          // production initial viewport still avoids those image requests.
          await page.evaluate(async () => {
            const step = Math.max(320, window.innerHeight * 0.75);
            for (let y = 0; y < document.body.scrollHeight; y += step) {
              window.scrollTo(0, y);
              await new Promise(resolve => setTimeout(resolve, 60));
            }
            await Promise.all(Array.from(document.images).map(image => image.complete
              ? Promise.resolve()
              : new Promise(resolve => { image.addEventListener("load", resolve, { once: true }); image.addEventListener("error", resolve, { once: true }); })));
            window.scrollTo(0, 0);
          });
          await page.waitForTimeout(100);
        }
        const screenshotPath = path.join(evidence, `${name}.jpg`);
        await page.screenshot({ path: screenshotPath, type: "jpeg", quality: 65, fullPage });
        check.screenshot = path.basename(screenshotPath);
        // A 200 response does not imply a usable image. Check deferred renders
        // after taking the screenshot so initial-viewport loading stays realistic.
        check.artwork = await page.locator("img.origin-static, img.studio-image").evaluateAll(images =>
          Promise.all(images.map(async image => {
            image.loading = "eager";
            let timer;
            try {
              await Promise.race([
                image.decode(),
                new Promise((_, reject) => { timer = setTimeout(reject, 20_000); }),
              ]);
              if (image.complete && image.naturalWidth && image.naturalHeight) {
                return { path: new URL(image.currentSrc).pathname, decoded: true };
              }
            } catch {
              // Attribute errors to the selected picture candidate.
            } finally {
              clearTimeout(timer);
            }
            return { path: new URL(image.currentSrc || image.src).pathname, decoded: false };
          }))
        );
        for (const item of check.artwork) {
          if (!item.decoded) errors.push(`Cannot decode artwork: ${item.path}`);
        }
      } catch (error) {
        errors.push(`exception: ${error.message}`);
      }
      check.errors = errors;
      if (check.mainCount !== 1) check.failures = [...(check.failures || []), `main count ${check.mainCount}`];
      if (!check.h1Visible) check.failures = [...(check.failures || []), "no visible h1"];
      if (check.overflow > 1) check.failures = [...(check.failures || []), `overflow ${check.overflow}`];
      if (check.badLinks.length) check.failures = [...(check.failures || []), `${check.badLinks.length} bad links`];
      if (check.a11y.length) check.failures = [...(check.failures || []), `${check.a11y.length} accessibility violations`];
      if (errors.length) check.failures = [...(check.failures || []), `${errors.length} runtime errors`];
      report.checks.push(check);
      if (check.failures?.length) report.failures.push({ name, failures: check.failures, errors, badLinks: check.badLinks, a11y: check.a11y });
      console.log(`${check.failures?.length ? "FAIL" : "PASS"} ${name}`);
      if (check.failures?.length && process.env.AUDIT_VERBOSE === "true") {
        console.log(JSON.stringify({ name, failures: check.failures, errors, badLinks: check.badLinks, a11y: check.a11y }, null, 2));
      }
      if (selfHosted) await context.close();
      else {
        await page.close();
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
    if (sharedContext) await sharedContext.close();
  }
} finally {
  await browser.close();
}

fs.writeFileSync(path.join(evidence, "report.json"), JSON.stringify(report, null, 2));
console.log(`\n${report.checks.length} route/view checks; ${report.failures.length} failures. Report: ${path.join(evidence, "report.json")}`);
if (selfHosted) process.exit(report.failures.length ? 1 : 0);
if (report.failures.length) process.exit(1);
