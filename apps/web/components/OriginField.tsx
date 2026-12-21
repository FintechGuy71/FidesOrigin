'use client';

import { useEffect, useRef, useState } from 'react';
import { SEPOLIA_CHAIN_ID } from '@/lib/deployment';
import { HeroFieldArt } from '@/components/art/HeroFieldArt';
import type { Locale } from '@/i18n/locales';

const controls = {
  en: ['Play assembly', 'Pause', 'Resume', 'Replay', 'Animation unavailable'],
  cn: ['播放拆解', '暂停', '继续', '重播', '动画暂时不可用'],
  tw: ['播放拆解', '暫停', '繼續', '重播', '動畫暫時無法播放'],
  jp: ['分解を見る', '一時停止', '再開', 'もう一度', '動画を再生できません'],
};
const example = { en: 'Example', cn: '示例', tw: '範例', jp: '例' };
const transfer = { en: 'Send 50', cn: '转出 50 枚', tw: '轉出 50 枚', jp: '50 枚を送金' };
const allowed = {
  en: ['Tokens', 'Pass'],
  cn: ['代币数量', '已放行'],
  tw: ['代幣數量', '已放行'],
  jp: ['トークン', '許可'],
};
const poster = '/studio/engine.avif';
const sizes = '/studio/engine-840.avif 840w, ' + poster + ' 1344w';
const slot = '(max-width: 800px) 100vw, (max-width: 1560px) 60vw, 920px';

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
  const [state, setState] = useState<'idle' | 'playing' | 'paused' | 'ended' | 'error'>('idle');
  const [play, pause, resume, replay, error] = controls[lang];

  useEffect(() => {
    const canvas = ref.current;
    const film = playback.current;
    const still = image.current;
    if (!canvas || !film || !still) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) canvas.dataset.fallback = '';
    let disposed = false;
    // Some native players advance the clock without exposing pixels from a
    // hidden video to drawImage. Let the browser composite the movie directly.
    const start = () => setState('playing');
    const stop = () => {
      setState(
        film.error ? 'error' : film.ended ? 'ended' : film.readyState >= 2 ? 'paused' : 'idle'
      );
    };
    const fail = () => setState('error');
    const hide = () => {
      if (document.hidden) film.pause();
    };
    const observer =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(([entry]) => {
            if (!entry.isIntersecting) film.pause();
          });
    observer?.observe(canvas);
    document.addEventListener('visibilitychange', hide);
    film.addEventListener('playing', start);
    film.addEventListener('pause', stop);
    film.addEventListener('ended', stop);
    film.addEventListener('error', fail);
    // Also cover client-side navigation, where the inline script may not run.
    const drawPoster = () => {
      const ready = () => {
        if (!disposed && still.naturalWidth)
          ctx?.drawImage(still, 0, 0, canvas.width, canvas.height);
      };
      if (typeof still.decode === 'function') void still.decode().then(ready, ready);
      else ready();
    };
    still.addEventListener('load', drawPoster);
    if (still.complete && still.naturalWidth) drawPoster();
    return () => {
      disposed = true;
      still.removeEventListener('load', drawPoster);
      observer?.disconnect();
      document.removeEventListener('visibilitychange', hide);
      film.removeEventListener('playing', start);
      film.removeEventListener('pause', stop);
      film.removeEventListener('ended', stop);
      film.removeEventListener('error', fail);
      film.pause();
    };
  }, []);

  const toggle = () => {
    const film = playback.current;
    if (!film) return;
    if (!film.paused) return film.pause();
    // Request the 120-frame studio sequence only on an explicit play gesture.
    if (!film.src)
      film.src = film.canPlayType('video/mp4; codecs="avc1.64001f"')
        ? '/studio/mechanism.mp4'
        : '/studio/mechanism.webm';
    film.play().catch((reason) => {
      if (reason.name !== 'AbortError') setState('error');
    });
  };

  const moving = state === 'playing' || state === 'paused';
  return (
    <div className="origin-field">
      <div className="origin-annotation">
        <span className="origin-network">
          Sepolia · {SEPOLIA_CHAIN_ID} · {example[lang]}
          <strong> · {transfer[lang]}</strong>
        </span>
        {!moving && (
          <span className="origin-outcome">
            <a href="#transfer-limit">
              {allowed[lang][0]}
              <br />
              50 ≤ 1M <b>{allowed[lang][1]}</b>
            </a>
          </span>
        )}
        <svg viewBox="0 0 838 658" aria-hidden="true" visibility={moving ? 'hidden' : 'visible'}>
          <path d="M101 76V103H175L248 176" />
          <circle cx="248" cy="176" r="6" />
          <path d="M711 300L769 358V414" />
          <circle cx="711" cy="300" r="6" />
          <g className="origin-leads">
            <path d="M304 533L268 569H183V601 M435 506L355 586V601 M592 434L528 498V601" />
          </g>
          <g className="origin-leads-small">
            <path d="M304 533L264 573H161V601 M435 506L419 522V601 M592 434V527L667 602" />
          </g>
          <circle cx="304" cy="533" r="6" />
          <circle cx="435" cy="506" r="6" />
          <circle cx="592" cy="434" r="6" />
        </svg>
      </div>
      <div className="origin-stage" data-moving={moving || undefined}>
        <link
          rel="preload"
          as="image"
          type="image/avif"
          imageSrcSet={sizes}
          imageSizes={slot}
          fetchPriority="high"
        />
        <canvas
          ref={ref}
          className="origin-field-canvas"
          width="1344"
          height="1056"
          aria-hidden="true"
        >
          <picture>
            <source type="image/avif" srcSet={sizes} sizes={slot} />
            <img
              ref={image}
              className="origin-static"
              src="/studio/engine-840.jpg"
              width="840"
              height="660"
              fetchPriority="high"
              alt=""
            />
          </picture>
        </canvas>
        <script dangerouslySetInnerHTML={{ __html: firstFrame }} />
        <video
          className="origin-film"
          muted
          playsInline
          preload="none"
          ref={playback}
          aria-hidden="true"
        />
      </div>
      <div className="origin-key">
        <HeroFieldArt lang={lang} />
        <button className="origin-play" type="button" onClick={toggle} disabled={state === 'error'}>
          <svg viewBox="0 0 20 20" aria-hidden="true" fill="currentColor">
            <path d={state === 'playing' ? 'M5 4h3v12H5zm7 0h3v12h-3z' : 'M5 3.5v13l11-6.5Z'} />
          </svg>
          {state === 'idle'
            ? play
            : state === 'playing'
              ? pause
              : state === 'paused'
                ? resume
                : state === 'ended'
                  ? replay
                  : error}
        </button>
      </div>
    </div>
  );
}
