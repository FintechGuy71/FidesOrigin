'use client';

import { useEffect, useRef, useState } from 'react';
import { SEPOLIA_CHAIN_ID } from '@/lib/deployment';
import { observeAssembly, type AssemblyState } from '@/lib/assembly-player';
import { HeroFieldArt } from '@/components/art/HeroFieldArt';
import { AssemblyGuides } from '@/components/art/AssemblyGuides';
import type { Locale } from '@/i18n/locales';

const cancel = { en: 'Cancel load', cn: '取消加载', tw: '取消載入', jp: '読み込みを中止' };
const controls = {
  en: ['Play assembly', 'Pause', 'Resume', 'Replay', 'Retry animation'],
  cn: ['播放拆解', '暂停', '继续', '重播', '重新加载动画'],
  tw: ['播放拆解', '暫停', '繼續', '重播', '重新載入動畫'],
  jp: ['分解を見る', '一時停止', '再開', 'もう一度', '動画を再読み込み'],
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
  const player = useRef<ReturnType<typeof observeAssembly> | null>(null);
  const [state, setState] = useState<AssemblyState | 'intro' | null>(null);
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
    const assembly = observeAssembly(film, setState);
    player.current = assembly;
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
      player.current = null;
      assembly.dispose();
    };
  }, []);

  const toggle = () => player.current?.toggle();
  const moving = state === 'playing' || state === 'paused';
  const running = state === 'playing' || state === 'intro';
  const label =
    state &&
    {
      intro: pause,
      idle: play,
      loading: cancel[lang],
      playing: pause,
      paused: resume,
      ended: replay,
      error,
    }[state];
  return (
    <div className="origin-field" data-motion={state}>
      <div className="origin-annotation">
        <span className="origin-network">
          Sepolia · {SEPOLIA_CHAIN_ID} · {example[lang]}
          <strong> · {transfer[lang]}</strong>
        </span>
        <span className="origin-outcome">
          <a href="#transfer-limit">
            {allowed[lang][0]}
            <br />
            50 ≤ 1M <b>{allowed[lang][1]}</b>
          </a>
        </span>
        <AssemblyGuides
          video={playback}
          playing={state === 'playing'}
          paused={state === 'paused'}
        />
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
      </div>
      {label && (
        <button
          className="origin-play"
          type="button"
          aria-label={label}
          title={label}
          onClick={toggle}
        >
          <svg viewBox="0 0 32 32" aria-hidden="true" fill="none" stroke="currentColor">
            <circle cx="16" cy="16" r="14" opacity=".42" />
            <circle
              className="origin-dial"
              cx="16"
              cy="16"
              r="14"
              pathLength="1"
              strokeDasharray=".22 1"
            />
            <path
              stroke="none"
              fill="currentColor"
              d={
                state === 'loading'
                  ? 'M12 12h8v8h-8z'
                  : running
                    ? 'M12.5 11h2v10h-2zm5 0h2v10h-2z'
                    : 'M13 10.5v11l9-5.5Z'
              }
            />
          </svg>
        </button>
      )}
    </div>
  );
}
