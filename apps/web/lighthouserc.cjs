const routes = ["/", "/docs", "/verification", "/address-check"];
const base = process.env.LHCI_BASE_URL || "http://127.0.0.1:8310";
const desktop = process.env.LHCI_FORM_FACTOR === "desktop";

module.exports = {
  ci: {
    collect: {
      url: routes.map(route => `${base}${route}`),
      startServerCommand: "node test/visual/static-server.mjs",
      startServerReadyPattern: "visual static server on",
      startServerReadyTimeout: 15000,
      numberOfRuns: Number(process.env.LHCI_RUNS || 3),
      settings: {
        preset: desktop ? "desktop" : undefined,
        onlyCategories: ["performance", "accessibility", "best-practices", "seo"],
        maxWaitForLoad: 60000,
        blockedUrlPatterns: ["https://plausible.io/*", "https://api.studio.thegraph.com/*"],
        chromeFlags: "--no-sandbox --disable-dev-shm-usage",
      },
    },
    assert: {
      assertions: {
        "categories:performance": ["error", { aggregationMethod: "median-run", minScore: desktop ? 0.9 : 0.8 }],
        "categories:accessibility": ["error", { aggregationMethod: "median-run", minScore: 1 }],
        "categories:best-practices": ["error", { aggregationMethod: "median-run", minScore: 1 }],
        "categories:seo": ["error", { aggregationMethod: "median-run", minScore: 1 }],
        "first-contentful-paint": ["error", { aggregationMethod: "median", maxNumericValue: desktop ? 1000 : 1800 }],
        "largest-contentful-paint": ["error", { aggregationMethod: "median", maxNumericValue: desktop ? 1200 : 2500 }],
        "total-blocking-time": ["error", { aggregationMethod: "median", maxNumericValue: desktop ? 100 : 200 }],
        "cumulative-layout-shift": ["error", { aggregationMethod: "pessimistic", maxNumericValue: 0.1 }],
        "resource-summary:script:size": "off",
        "total-byte-weight": ["error", { aggregationMethod: "median", maxNumericValue: 400000 }],
        "resource-summary:third-party:count": ["error", { aggregationMethod: "median", maxNumericValue: 0 }],
      },
    },
    upload: { target: "filesystem", outputDir: process.env.LHCI_OUTPUT_DIR || `./test-results/lighthouse-${desktop ? "desktop" : "mobile"}` },
  },
};
