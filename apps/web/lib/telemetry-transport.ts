/** Minimal telemetry delivery without third-party cookies or credentialed beacons.
 *
 * The body is JSON but the Content-Type must stay text/plain. Only
 * application/x-www-form-urlencoded, multipart/form-data and text/plain are
 * CORS-safelisted, so application/json forces a preflight OPTIONS that the
 * Plausible event endpoint does not answer with usable CORS headers — in
 * production the POST was then rejected with "No 'Access-Control-Allow-Origin'
 * header is present" and every page view logged two console errors.
 * text/plain keeps the POST a simple request, so no preflight is ever sent.
 * The same-origin sendBeacon fallback below is unaffected: it never crosses an
 * origin boundary, so its JSON blob type is not a CORS concern.
 */
export function postTelemetry(endpoint: string, body: string): boolean {
  if (typeof fetch === "function") {
    void fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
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
