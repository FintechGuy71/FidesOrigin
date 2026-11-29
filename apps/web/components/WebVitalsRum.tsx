"use client";

import { useEffect } from "react";
import { onCLS, onFCP, onINP, onLCP, onTTFB, type Metric } from "web-vitals";
import { isRumHost, sendRumMetric } from "@/lib/rum";
import { sendClientError } from "@/lib/error-rum";

export default function WebVitalsRum() {
  useEffect(() => {
    if (!isRumHost(window.location.hostname)) return;
    let active = true;
    const report = (metric: Metric) => {
      if (active) sendRumMetric(metric);
    };
    for (const observe of [onCLS, onFCP, onINP, onLCP, onTTFB]) {
      try {
        observe(report);
      } catch {
        // Unsupported browser APIs degrade to no telemetry without affecting the page.
      }
    }
    const onError = (event: Event) => {
      const target = event.target;
      if (target && target !== window) {
        const source = target instanceof HTMLScriptElement || target instanceof HTMLImageElement ? target.src : target instanceof HTMLLinkElement ? target.href : "";
        if (!source) return;
        try { if (new URL(source).origin !== window.location.origin) return; } catch { return; }
        sendClientError("resource");
      } else sendClientError("runtime");
    };
    const onRejection = () => sendClientError("unhandledrejection");
    window.addEventListener("error", onError, true);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      active = false;
      window.removeEventListener("error", onError, true);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);
  return null;
}
