/** Minimal telemetry delivery without third-party cookies or credentialed beacons. */
export function postTelemetry(endpoint: string, body: string): boolean {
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
  // Legacy fallback is restricted to a same-origin endpoint: sendBeacon otherwise
  // uses credentials mode "include" and can trigger a credentialed CORS preflight.
  if (typeof navigator.sendBeacon === "function" && new URL(endpoint, window.location.href).origin === window.location.origin) {
    try {
      return navigator.sendBeacon(endpoint, new Blob([body], { type: "application/json" }));
    } catch {
      return false;
    }
  }
  return false;
}
