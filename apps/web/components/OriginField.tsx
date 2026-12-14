"use client";

import Image from "next/image";
import { useEffect, useRef } from "react";
import { HeroFieldArt } from "@/components/art/HeroFieldArt";
import type { Locale } from "@/i18n/locales";

// Project the moving signals using the same orthographic camera as the glass.
// Coordinates are in thousandths of the square stage. Positive y points down.
const project = (u: number, v: number, y: number) => [500 + (u - v), y + (u + v) * 0.46] as const;

const feeds = [
  [0, 827, 149, 776],
  [0, 843, 192, 774],
  [0, 808, 165, 750],
  [1000, 832, 793, 761],
  [1000, 803, 827, 745],
  [1000, 863, 758, 780],
];
const vias = [
  [245, 361],
  [325, 398],
  [457, 458],
  [609, 429],
  [660, 405],
  [748, 362],
];

export default function OriginField({ lang }: { lang: Locale }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const interval = 1000 / (navigator.hardwareConcurrency <= 4 ? 20 : 30);
    let visible = false;
    let raf = 0;
    let last = 0;
    let time = 0;
    let illumination = 0;
    let target = 0;
    let pointer = [500, 500];

    // Cache one additive light texture. No gradient allocations during animation.
    const texture = document.createElement("canvas");
    texture.width = texture.height = 64;
    const brush = texture.getContext("2d");
    if (!brush) return;
    const colors = getComputedStyle(canvas);
    const glow = brush.createRadialGradient(32, 32, 0, 32, 32, 32);
    glow.addColorStop(0, colors.getPropertyValue("--spark-core").trim());
    glow.addColorStop(0.12, colors.getPropertyValue("--spark-light").trim());
    glow.addColorStop(0.3, colors.getPropertyValue("--spark-halo").trim());
    glow.addColorStop(1, colors.getPropertyValue("--spark-fade").trim());
    brush.fillStyle = glow;
    brush.fillRect(0, 0, 64, 64);
    const spark = (x: number, y: number, radius: number, strength: number) => {
      ctx.globalAlpha = strength;
      ctx.drawImage(texture, x - radius, y - radius, radius * 2, radius * 2);
    };

    const draw = () => {
      ctx.clearRect(0, 0, 1000, 1000);
      ctx.globalCompositeOperation = "lighter";
      feeds.forEach(([x, y, dx, dy], i) => {
        const t = (time * 0.25 + i * 0.387) % 1;
        const f = i < 3 ? t : 1 - t;
        spark(x + f * (dx - x), y + f * (dy - y), 13, Math.sin(Math.PI * t) * 0.85);
      });
      vias.forEach(([x, y], i) => {
        const t = (time * 0.32 + i * 0.417) % 1;
        spark(x, y + 129 * t, 17, Math.sin(Math.PI * t) ** 2);
      });

      // A single wave sweeps the etched array. Only nearby points light up.
      const phase = ((time * 0.16) % 1) * 840 - 360;
      illumination += (target - illumination) * 0.12;
      for (let i = -11; i <= 11; i++) {
        for (let j = -11; j <= 11; j++) {
          const [x, y] = project(i * 14, j * 14, 272);
          const distance = Math.abs(x - 500 + (y - 272) * 0.6 - phase);
          const pulse = Math.max(0, 1 - distance / 52) * 0.73;
          const hover = illumination * Math.max(0, 1 - Math.hypot(pointer[0] - x, pointer[1] - y) / 120);
          const light = Math.max(pulse, hover);
          if (light > 0.06) spark(x, y, 10 + light * 5, light);
        }
      }
      ctx.globalAlpha = 1;
    };
    const tick = (now: number) => {
      if (now - last >= interval - 1) {
        time += Math.min(now - last, 64) / 1000;
        last = now;
        draw();
      }
      raf = requestAnimationFrame(tick);
    };
    const sync = () => {
      cancelAnimationFrame(raf);
      if (motion.matches) {
        time = 0;
        illumination = 0;
        draw();
      } else if (visible && !document.hidden) {
        last = performance.now();
        raf = requestAnimationFrame(tick);
      }
    };
    const resize = () => {
      const w = Math.ceil(canvas.clientWidth * Math.min(devicePixelRatio, 2));
      canvas.width = canvas.height = Math.max(1, w);
      ctx.setTransform(w / 1000, 0, 0, w / 1000, 0, 0);
      draw();
    };
    const move = (e: PointerEvent) => {
      if (motion.matches || e.pointerType !== "mouse") return;
      const box = canvas.getBoundingClientRect();
      pointer = [((e.clientX - box.left) * 1000) / box.width, ((e.clientY - box.top) * 1000) / box.height];
      target = 1;
    };
    const leave = () => {
      target = 0;
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    });
    const resizer = new ResizeObserver(resize);
    resize();
    observer.observe(canvas);
    resizer.observe(canvas);
    motion.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerleave", leave);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      resizer.disconnect();
      motion.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerleave", leave);
    };
  }, []);

  return (
    <div className="origin-field" aria-hidden="true">
      <Image src="/optics/engine.avif" width={1254} height={1254} priority alt="" draggable={false} />
      <canvas ref={ref} className="origin-field-canvas" />
      <HeroFieldArt lang={lang} />
    </div>
  );
}
