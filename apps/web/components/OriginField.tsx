"use client";

import { useEffect, useRef, useState } from "react";
import { HeroFieldArt } from "@/components/art/HeroFieldArt";
import type { Locale } from "@/i18n/locales";

const controls = {
  en: ["Play assembly", "Pause", "Resume", "Replay", "Animation unavailable"],
  cn: ["播放拆解", "暂停", "继续", "重播", "动画暂时不可用"],
  tw: ["播放拆解", "暫停", "繼續", "重播", "動畫暫時無法播放"],
  jp: ["分解を見る", "一時停止", "再開", "もう一度", "動画を再生できません"],
};
const poster = "/studio/engine.avif";
const sizes = "/studio/engine-840.avif 840w, " + poster + " 1344w";
const slot = "(max-width: 800px) 100vw, (max-width: 1560px) 58vw, 920px";

// Start the static first frame as soon as its image arrives, independently of
// React hydration. Only the animation controller needs the application bundle.
const firstFrame = `(() => {
  const canvas = document.currentScript.previousElementSibling;
  const image = canvas.querySelector("img");
  const context = canvas.getContext("2d");
  if (!context || !image) return;
  const draw = () => {
    if (canvas.isConnected && image.naturalWidth) {
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
    }
  };
  if (image.complete) draw();
  else image.addEventListener("load", draw, { once: true });
})();`;

export default function OriginField({ lang }: { lang: Locale }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const playback = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<"idle" | "playing" | "paused" | "ended" | "error">("idle");
  const [play, pause, resume, replay, error] = controls[lang];

  useEffect(() => {
    const canvas = ref.current;
    const film = playback.current;
    const still = image.current;
    if (!canvas || !film || !still) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      canvas.dataset.fallback = '';
      setState("error");
      return;
    }
    let disposed = false;
    let frame = 0;
    const paint = () => {
      if (film.readyState >= 2 && !film.ended && !film.error) {
        ctx.drawImage(film, 0, 0, canvas.width, canvas.height);
      } else if (still.complete && still.naturalWidth) {
        ctx.drawImage(still, 0, 0, canvas.width, canvas.height);
      }
    };
    const update = () => {
      paint();
      if (!film.paused && !film.ended && !film.error) frame = requestAnimationFrame(update);
    };
    const start = () => {
      cancelAnimationFrame(frame);
      setState("playing");
      update();
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      paint();
      setState(film.error ? "error" : film.ended ? "ended" : "paused");
    };
    const fail = () => {
      cancelAnimationFrame(frame);
      paint();
      setState("error");
    };
    const hide = () => { if (document.hidden) film.pause(); };
    const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) film.pause();
    });
    observer?.observe(canvas);
    document.addEventListener("visibilitychange", hide);
    film.addEventListener("playing", start);
    film.addEventListener("pause", stop);
    film.addEventListener("ended", stop);
    film.addEventListener("error", fail);
    // The native poster remains visible while the canvas waits for decoding.
    const drawPoster = () => {
      const ready = () => { if (!disposed) paint(); };
      void still.decode().then(ready, ready);
    };
    still.addEventListener("load", drawPoster);
    if (still.complete && still.naturalWidth) drawPoster();
    return () => {
      disposed = true;
      still.removeEventListener("load", drawPoster);
      cancelAnimationFrame(frame);
      observer?.disconnect();
      document.removeEventListener("visibilitychange", hide);
      film.removeEventListener("playing", start);
      film.removeEventListener("pause", stop);
      film.removeEventListener("ended", stop);
      film.removeEventListener("error", fail);
      film.pause();
    };
  }, []);

  const toggle = () => {
    const film = playback.current;
    if (!film) return;
    if (!film.paused) return film.pause();
    // Request the 120-frame studio sequence only on an explicit play gesture.
    if (!film.src) film.src = film.canPlayType('video/mp4; codecs="avc1.640020"') ? "/studio/mechanism.mp4" : "/studio/mechanism.webm";
    film.play().catch((reason) => { if (reason.name !== "AbortError") setState("error"); });
  };

  return (
    <div className="origin-field">
      <div className="origin-stage">
        <canvas ref={ref} className="origin-field-canvas" width="1344" height="1056" aria-hidden="true">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img ref={image} className="origin-static" src={poster} srcSet={sizes} sizes={slot}
            width="1344" height="1056" fetchPriority="high" alt="" />
        </canvas>
        <script dangerouslySetInnerHTML={{ __html: firstFrame }} />
      </div>
      <video muted playsInline hidden preload="none" ref={playback} aria-hidden="true" />
      <div className="origin-key">
        <HeroFieldArt lang={lang} />
        <button className="origin-play" type="button" onClick={toggle} disabled={state === "error"}>
          <svg viewBox="0 0 20 20" aria-hidden="true" fill="currentColor">
            <path d={state === "playing" ? "M5 4h3v12H5zm7 0h3v12h-3z" : "M5 3.5v13l11-6.5Z"} />
          </svg>
          {state === "idle" ? play : state === "playing" ? pause : state === "paused" ? resume : state === "ended" ? replay : error}
        </button>
      </div>
    </div>
  );
}
