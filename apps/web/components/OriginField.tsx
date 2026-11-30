"use client";

import Image from "@/components/ArtImage";
import { useEffect, useRef } from "react";

type Point3 = { x: number; y: number; z: number };
type Route = { from: [number, number]; to: [number, number]; color: "sun" | "sky" };
type Rotation = { cosAngle: number; sinAngle: number; cosTilt: number; sinTilt: number };

const ROUTES: Route[] = [
  { from: [1.29, 103.85], to: [22.32, 114.17], color: "sun" },
  { from: [51.51, -0.13], to: [40.71, -74.0], color: "sky" },
  { from: [35.68, 139.69], to: [1.29, 103.85], color: "sun" },
  { from: [50.11, 8.68], to: [22.32, 114.17], color: "sky" },
];

function latLon(lat: number, lon: number): Point3 {
  const p = (lat * Math.PI) / 180;
  const t = (lon * Math.PI) / 180;
  return { x: Math.cos(p) * Math.cos(t), y: Math.sin(p), z: Math.cos(p) * Math.sin(t) };
}

function rotate(point: Point3, { cosAngle, sinAngle, cosTilt, sinTilt }: Rotation): Point3 {
  const x = point.x * cosAngle - point.z * sinAngle;
  const z = point.x * sinAngle + point.z * cosAngle;
  return { x, y: point.y * cosTilt - z * sinTilt, z: point.y * sinTilt + z * cosTilt };
}

function routePoint(route: Route, progress: number): Point3 {
  const a = latLon(...route.from);
  const b = latLon(...route.to);
  const dot = Math.max(-1, Math.min(1, a.x * b.x + a.y * b.y + a.z * b.z));
  const omega = Math.acos(dot);
  const sinOmega = Math.sin(omega) || 1;
  const u = Math.sin((1 - progress) * omega) / sinOmega;
  const v = Math.sin(progress * omega) / sinOmega;
  const lift = 1 + Math.sin(progress * Math.PI) * 0.24;
  return { x: (a.x * u + b.x * v) * lift, y: (a.y * u + b.y * v) * lift, z: (a.z * u + b.z * v) * lift };
}

// The route geometry never changes; only its shared rotation changes per frame.
const ROUTE_PATHS = ROUTES.map(route => Array.from({ length: 73 }, (_, step) => routePoint(route, step / 72)));

export default function OriginField({ label, detail }: { label: string; detail: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const frame = frameRef.current;
    if (!canvas || !frame) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const styles = getComputedStyle(document.documentElement);
    const white = styles.getPropertyValue("--p-white").trim();
    const sun = styles.getPropertyValue("--p-sun").trim();
    const sky = styles.getPropertyValue("--p-sky").trim();
    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    let reduced = motionQuery.matches;
    const lowPower = (navigator.hardwareConcurrency ?? 8) <= 4;
    const frameInterval = 1000 / (lowPower ? 24 : 30);
    let width = 0;
    let height = 0;
    let projectionRadius = 0;
    let raf = 0;
    let lastFrame = 0;
    let inView = true;
    const initialAngle = -0.5;
    let pointerX = 0;
    let pointerY = 0;
    const started = performance.now();

    const points: Point3[] = [];
    const count = lowPower ? 640 : 1100;
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < count; i += 1) {
      const y = 1 - (i / (count - 1)) * 2;
      const radius = Math.sqrt(1 - y * y);
      const theta = golden * i;
      points.push({ x: Math.cos(theta) * radius, y, z: Math.sin(theta) * radius });
    }

    const resize = () => {
      const rect = frame.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 1.6);
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      projectionRadius = Math.min(width, height) * (width < 640 ? 0.37 : 0.39);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const project = (point: Point3) => {
      const perspective = 2.8 / (3.25 - point.z);
      return {
        x: width * 0.5 + point.x * projectionRadius * perspective,
        y: height * 0.49 - point.y * projectionRadius * perspective,
        z: point.z,
        scale: perspective,
      };
    };

    const draw = (now: number) => {
      ctx.clearRect(0, 0, width, height);
      const elapsed = reduced ? 0 : (now - started) / 1000;
      const currentAngle = initialAngle + elapsed * 0.055 + pointerX * 0.16;
      const tilt = -0.18 + pointerY * 0.08;
      const rotation = { cosAngle: Math.cos(currentAngle), sinAngle: Math.sin(currentAngle), cosTilt: Math.cos(tilt), sinTilt: Math.sin(tilt) };
      const rotated = points.map(point => project(rotate(point, rotation)));

      for (const point of rotated) {
        const front = point.z > 0;
        ctx.globalAlpha = front ? 0.24 + point.z * 0.6 : 0.055 + (point.z + 1) * 0.045;
        ctx.fillStyle = white;
        const size = (front ? 0.65 + point.z * 0.65 : 0.5) * point.scale;
        ctx.beginPath();
        ctx.arc(point.x, point.y, Math.max(0.3, size), 0, Math.PI * 2);
        ctx.fill();
      }

      ROUTES.forEach((route, routeIndex) => {
        const path = ROUTE_PATHS[routeIndex];
        ctx.beginPath();
        let drawing = false;
        for (const basePoint of path) {
          const point = project(rotate(basePoint, rotation));
          if (point.z < -0.18) {
            drawing = false;
            continue;
          }
          if (!drawing) ctx.moveTo(point.x, point.y);
          else ctx.lineTo(point.x, point.y);
          drawing = true;
        }
        ctx.globalAlpha = 0.82;
        ctx.strokeStyle = route.color === "sun" ? sun : sky;
        ctx.lineWidth = 1.15;
        ctx.stroke();

        for (const basePoint of [path[0], path[path.length - 1]]) {
          const point = project(rotate(basePoint, rotation));
          if (point.z < -0.1) continue;
          const pulse = reduced ? 0 : Math.sin(elapsed * 2 + routeIndex) * 1.2;
          ctx.globalAlpha = 0.2;
          ctx.fillStyle = route.color === "sun" ? sun : sky;
          ctx.beginPath();
          ctx.arc(point.x, point.y, 8 + pulse, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
          ctx.beginPath();
          ctx.arc(point.x, point.y, 2.8, 0, Math.PI * 2);
          ctx.fill();
        }

        const travel = reduced ? 0.55 : (elapsed * 0.09 + routeIndex * 0.23) % 1;
        const packet = project(rotate(routePoint(route, travel), rotation));
        if (packet.z > -0.1) {
          ctx.globalAlpha = 1;
          ctx.fillStyle = white;
          ctx.beginPath();
          ctx.arc(packet.x, packet.y, 2.1, 0, Math.PI * 2);
          ctx.fill();
        }
      });
      ctx.globalAlpha = 1;
    };

    const loop = (now: number) => {
      if (inView && !document.hidden && now - lastFrame >= frameInterval) {
        draw(now);
        lastFrame = now;
      }
      raf = requestAnimationFrame(loop);
    };
    const startAnimation = () => {
      cancelAnimationFrame(raf);
      lastFrame = 0;
      if (reduced) draw(performance.now());
      else raf = requestAnimationFrame(loop);
    };
    const onMotionChange = () => { reduced = motionQuery.matches; startAnimation(); };
    const onPointer = (event: PointerEvent) => {
      const rect = frame.getBoundingClientRect();
      pointerX = ((event.clientX - rect.left) / rect.width - 0.5) * 2;
      pointerY = ((event.clientY - rect.top) / rect.height - 0.5) * 2;
    };
    const onLeave = () => { pointerX = 0; pointerY = 0; };
    const observer = new IntersectionObserver(entries => { inView = entries[0].isIntersecting; });
    const resizeObserver = new ResizeObserver(() => { resize(); draw(performance.now()); });

    resize();
    observer.observe(frame);
    resizeObserver.observe(frame);
    motionQuery.addEventListener("change", onMotionChange);
    frame.addEventListener("pointermove", onPointer, { passive: true });
    frame.addEventListener("pointerleave", onLeave);
    startAnimation();

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      resizeObserver.disconnect();
      motionQuery.removeEventListener("change", onMotionChange);
      frame.removeEventListener("pointermove", onPointer);
      frame.removeEventListener("pointerleave", onLeave);
    };
  }, []);

  return (
    <div ref={frameRef} className="origin-field">
      <link
        rel="preload"
        as="image"
        href="/art/v2/hero-network-1280.avif"
        type="image/avif"
        imageSrcSet="/art/v2/hero-network-960.avif 960w, /art/v2/hero-network-1280.avif 1280w, /art/v2/hero-network-1600.avif 1600w, /art/v2/hero-network-2048.avif 2048w"
        imageSizes="(min-width: 1360px) 610px, (min-width: 960px) 54vw, 100vw"
      />
      <Image
        src="/art/hero-network-1200.webp"
        alt=""
        fill
        priority
        sizes="(min-width: 1360px) 610px, (min-width: 960px) 54vw, 100vw"
        className="origin-field-art"
      />
      <canvas ref={canvasRef} aria-hidden="true" className="origin-field-canvas" />
      <div className="origin-field-top">
        <span>{label}</span>
        <span className="origin-field-cross" aria-hidden="true">+</span>
      </div>
      <div className="origin-field-axis origin-field-axis-x" aria-hidden="true" />
      <div className="origin-field-axis origin-field-axis-y" aria-hidden="true" />
      <div className="origin-field-bottom">
        <span>{detail}</span>
        <span>11155111</span>
      </div>
    </div>
  );
}
