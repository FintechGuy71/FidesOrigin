import type { Metric } from "web-vitals";

const METRICS = new Set(["CLS", "FCP", "INP", "LCP", "TTFB"]);
const RATINGS = new Set(["good", "needs-improvement", "poor"]);

export function isRumHost(hostname: string): boolean {
  return process.env.NEXT_PUBLIC_RUM_ENABLED === "true" || hostname === "fidesorigin.com" || hostname === "www.fidesorigin.com";
}

export function buildRumPayload(metric: Metric, pageUrl: URL) {
  if (!METRICS.has(metric.name) || !RATINGS.has(metric.rating) || !Number.isFinite(metric.value) || metric.value < 0) return null;
  const path = (pageUrl.pathname || "/").slice(0, 200);
  const value = metric.name === "CLS" ? Number(metric.value.toFixed(4)) : Math.round(metric.value);
  return {
    domain: process.env.NEXT_PUBLIC_RUM_DOMAIN || "fidesorigin.com",
    name: "Web Vitals",
    url: `${pageUrl.origin}${path}`,
    interactive: false,
    props: {
      metric: metric.name,
      value,
      rating: metric.rating,
      navigation: metric.navigationType || "unknown",
      path,
    },
  };
}

export function sendRumMetric(metric: Metric): boolean {
  if (typeof window === "undefined") return false;
  const payload = buildRumPayload(metric, new URL(window.location.href));
  if (!payload) return false;
  const body = JSON.stringify(payload);
  const endpoint = process.env.NEXT_PUBLIC_RUM_ENDPOINT || "https://plausible.io/api/event";
  if (typeof navigator.sendBeacon === "function") {
    try {
      if (navigator.sendBeacon(endpoint, new Blob([body], { type: "application/json" }))) return true;
    } catch {
      // Fall through to fetch when a beacon cannot be queued.
    }
  }
  if (typeof fetch === "function") {
    void fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      credentials: "omit",
      keepalive: true,
    }).catch(() => {
      // Analytics must never break the page or trigger an automatic retry.
    });
    return true;
  }
  return false;
}
