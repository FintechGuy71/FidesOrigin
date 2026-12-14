"use client";

import { useEffect, useRef } from "react";
import { HeroFieldArt } from "@/components/art/HeroFieldArt";
import { opticalRenderer } from "@/lib/optical-scene";
import type { Locale } from "@/i18n/locales";

export default function OriginField({ lang }: { lang: Locale }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx || typeof Path2D === "undefined" || !window.ResizeObserver || !window.IntersectionObserver) {
      canvas.dataset.static = "";
      return;
    }
    const render = opticalRenderer(ctx);
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const touch = matchMedia("(pointer: coarse)");
    const slow = navigator.hardwareConcurrency <= 4;
    let visible = false;
    let frame = 0;
    let last = 0;
    let elapsed = 0;
    let x = 0,
      y = 0,
      tx = 0,
      ty = 0;
    function draw() {
      if (motion.matches) render(0, 0, 0);
      else render(elapsed, x, y);
    }
    function tick(now: number) {
      const interval = 1000 / (slow ? 16 : touch.matches ? 20 : 30);
      if (now - last >= interval - 1) {
        const dt = Math.min(80, now - last);
        last = now;
        elapsed += dt / 1000;
        const ease = 1 - Math.exp(-dt / 238);
        x += (tx - x) * ease;
        y += (ty - y) * ease;
        draw();
      }
      frame = requestAnimationFrame(tick);
    }
    const sync = () => {
      cancelAnimationFrame(frame);
      if (motion.matches) draw();
      else if (visible && !document.hidden) {
        last = performance.now();
        frame = requestAnimationFrame(tick);
      }
    };
    const resize = () => {
      const width = Math.min(slow ? 900 : 1460, Math.ceil(canvas.clientWidth * Math.min(devicePixelRatio, 2)));
      if (width <= 0) return;
      canvas.width = canvas.height = width;
      ctx.setTransform(width / 1000, 0, 0, width / 1000, 0, 0);
      draw();
    };
    const move = (event: PointerEvent) => {
      if (motion.matches || event.pointerType === "touch") return;
      const box = canvas.getBoundingClientRect();
      tx = ((event.clientX - box.left) / box.width) * 2 - 1;
      ty = ((event.clientY - box.top) / box.height) * 2 - 1;
    };
    const leave = () => {
      tx = ty = 0;
    };
    const view = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    });
    const resizer = new ResizeObserver(resize);
    resize();
    canvas.dataset.painted = "";
    resizer.observe(canvas);
    view.observe(canvas);
    motion.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerleave", leave);
    return () => {
      cancelAnimationFrame(frame);
      resizer.disconnect();
      view.disconnect();
      motion.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerleave", leave);
    };
  }, []);
  return (
    <div className="origin-field" aria-hidden="true">
      <noscript>
        <span className="origin-static" />
      </noscript>
      <canvas ref={ref} className="origin-field-canvas" />
      <div className="origin-preview">
        <i />
        <i />
        <i />
      </div>
      <HeroFieldArt lang={lang} />
    </div>
  );
}
