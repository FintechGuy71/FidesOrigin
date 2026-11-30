import { postTelemetry } from "@/lib/telemetry-transport";

const KINDS = new Set(["runtime", "unhandledrejection", "resource"]);

export function buildErrorPayload(kind: string, pageUrl: URL) {
  if (!KINDS.has(kind)) return null;
  const path = (pageUrl.pathname || "/").slice(0, 200);
  return {
    domain: process.env.NEXT_PUBLIC_RUM_DOMAIN || "fidesorigin.com",
    name: "Client Error",
    url: `${pageUrl.origin}${path}`,
    interactive: false,
    props: { kind, path },
  };
}

export function sendClientError(kind: string) {
  if (!isProductionHost(window.location.hostname)) return false;
  const payload = buildErrorPayload(kind, new URL(window.location.href));
  if (!payload) return false;
  const body = JSON.stringify(payload);
  const endpoint = process.env.NEXT_PUBLIC_RUM_ENDPOINT || "https://plausible.io/api/event";
  return postTelemetry(endpoint, body);
}

function isProductionHost(hostname: string) {
  return process.env.NEXT_PUBLIC_RUM_ENABLED === "true" || hostname === "fidesorigin.com" || hostname === "www.fidesorigin.com";
}
