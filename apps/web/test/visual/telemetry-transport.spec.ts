import { test, expect } from "@playwright/test";
import type { Metric } from "web-vitals";
import { sendRumMetric } from "../../lib/rum";
import { sendClientError } from "../../lib/error-rum";
import { postTelemetry } from "../../lib/telemetry-transport";

test("telemetry uses credential-free keepalive fetch and never a third-party beacon", () => {
  const keys = ["window", "navigator", "fetch"] as const;
  const originals = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const requests: RequestInit[] = [];
  let beacons = 0;
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: new URL("https://fidesorigin.com/docs") } });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { sendBeacon: () => { beacons += 1; return true; } } });
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    value: async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init) requests.push(init);
      return new Response("ok", { status: 202 });
    },
  });
  try {
    const metric = { name: "LCP", value: 1000, rating: "good", navigationType: "navigate" } as Metric;
    expect(sendRumMetric(metric)).toBe(true);
    expect(sendClientError("runtime")).toBe(true);
    expect(requests.map(request => ({ credentials: request.credentials, keepalive: request.keepalive }))).toEqual([
      { credentials: "omit", keepalive: true },
      { credentials: "omit", keepalive: true },
    ]);
    expect(beacons).toBe(0);
    Reflect.deleteProperty(globalThis, "fetch");
    expect(postTelemetry("https://plausible.io/api/event", "{}")).toBe(false);
    expect(beacons).toBe(0);
    expect(postTelemetry("/api/telemetry", "{}")).toBe(true);
    expect(beacons).toBe(1);
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
