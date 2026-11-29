"use client";

import { useEffect } from "react";
import { onCLS, onFCP, onINP, onLCP, onTTFB, type Metric } from "web-vitals";
import { isRumHost, sendRumMetric } from "@/lib/rum";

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
    return () => { active = false; };
  }, []);
  return null;
}
