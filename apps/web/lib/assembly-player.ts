export type AssemblyState = 'idle' | 'loading' | 'playing' | 'paused' | 'ended' | 'error';

// Let the poster and its callouts settle before requesting the full film.
// Returning to the viewport resumes only playback that visibility suspended.
export function observeAssembly(
  film: HTMLVideoElement,
  show: (state: AssemblyState | 'intro') => void
) {
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const connection = (
    navigator as Navigator & {
      connection?: EventTarget & { saveData?: boolean; effectiveType?: string };
    }
  ).connection;
  let inView = typeof IntersectionObserver === 'undefined';
  let state: AssemblyState | 'intro' = 'idle';
  let pending: 'intro' | 'resume' | null = null;
  let manualPause = false;
  let timer = 0;
  const display = (next: typeof state) => {
    state = next;
    show(next);
  };
  const player = assemblyPlayer(film, display);
  function sync() {
    window.clearTimeout(timer);
    if (document.hidden || !inView) {
      if (state === 'intro') display('idle');
      if (state === 'playing' || state === 'loading') {
        pending = 'resume';
        player.pause();
      }
    } else if (pending === 'resume') {
      pending = null;
      player.start();
    } else if (pending === 'intro' && document.readyState === 'complete') {
      display('intro');
      // Five 800ms traces staggered by 300ms, then a 400ms hold.
      timer = window.setTimeout(() => {
        pending = null;
        player.start();
      }, 2400);
    }
  }
  let automatic: boolean | undefined;
  function preference() {
    const allowed =
      !motion.matches && !connection?.saveData && !connection?.effectiveType?.includes('2g');
    // Network change events also fire for bandwidth fluctuations.
    if (allowed === automatic) return;
    automatic = allowed;
    film.loop = allowed;
    if (!film.loop) {
      pending = null;
      player.pause();
      if (state === 'intro' || state === 'idle') display('idle');
    } else if (!manualPause && (state === 'idle' || state === 'paused')) {
      pending = state === 'paused' ? 'resume' : 'intro';
    }
    sync();
  }
  const observer = inView
    ? null
    : new IntersectionObserver(([entry]) => {
        inView = entry.isIntersecting;
        sync();
      });
  observer?.observe(film);
  film.muted = true;
  preference();
  motion.addEventListener('change', preference);
  connection?.addEventListener?.('change', preference);
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('load', sync);
  return {
    toggle() {
      window.clearTimeout(timer);
      pending = null;
      manualPause = state === 'intro' || state === 'loading' || state === 'playing';
      if (state === 'intro') display('idle');
      else player.toggle();
    },
    dispose() {
      window.clearTimeout(timer);
      observer?.disconnect();
      motion.removeEventListener('change', preference);
      connection?.removeEventListener?.('change', preference);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('load', sync);
      player.dispose();
    },
  };
}

export function assemblyPlayer(film: HTMLVideoElement, show: (state: AssemblyState) => void) {
  let active = false;
  let playing = false;
  let playFrom = 0;
  let lastPlayingTime = 0;
  let disposed = false;
  let timer = 0;
  let generation = 0;
  let buffered = '';
  let recovery: AbortController | undefined;
  let formats: string[] = [];

  function stopWork() {
    ++generation;
    window.clearTimeout(timer);
    recovery?.abort();
    recovery = undefined;
  }

  function release() {
    stopWork();
    film.removeAttribute('src');
    film.load();
    if (buffered) URL.revokeObjectURL(buffered);
    buffered = '';
  }

  function nextFormat() {
    if (!active || disposed) return;
    release();
    const format = formats.shift();
    if (!format) {
      active = false;
      return show('error');
    }
    film.src = '/studio/mechanism.' + format;
    play();
  }

  function play(keepFrame = false) {
    const request = ++generation;
    playFrom = film.ended ? 0 : film.currentTime;
    lastPlayingTime = playFrom;
    playing = false;
    if (!keepFrame) show('loading');
    watch();
    void film.play().catch((reason) => {
      if (!active || generation !== request || reason.name === 'AbortError') return;
      // Some power-saving policies require a second, synchronous tap.
      if (reason.name === 'NotAllowedError') {
        active = false;
        stopWork();
        show('idle');
      } else nextFormat();
    });
  }

  // WebKit can stop advancing even with the entire clip buffered. Recover
  // once per format. Healthy players stream directly, including those that
  // only accept HTTP media. Cancellation invalidates all pending callbacks.
  async function recover(position = film.currentTime) {
    const url = film.src;
    stopWork();
    const controller = new AbortController();
    recovery = controller;
    film.pause();
    show('loading');
    timer = window.setTimeout(nextFormat, 30000);
    try {
      const response = await fetch(url, {
        mode: 'same-origin',
        cache: 'force-cache',
        redirect: 'error',
        signal: controller.signal,
      });
      if (response.status !== 200) throw new Error('Incomplete movie');
      const movie = await response.blob();
      if (!movie.size || !['video/mp4', 'video/webm'].includes(movie.type))
        throw new Error('Invalid movie');
      if (recovery !== controller) return;
      buffered = URL.createObjectURL(movie);
      recovery = undefined;
      film.src = buffered;
      film.currentTime = position;
      play();
    } catch {
      if (recovery === controller) nextFormat();
    }
  }

  // WebKit can advance at HAVE_CURRENT_DATA even when no future frame is ready.
  function advancing(from: number) {
    // Across the native loop boundary the clock advances back to zero.
    const delta = film.currentTime - from;
    return (
      (delta > 0.02 || (film.loop && delta < -0.02)) && film.readyState >= film.HAVE_CURRENT_DATA
    );
  }

  function watch() {
    if (!active || recovery) return;
    window.clearTimeout(timer);
    const time = film.currentTime;
    const deadline = performance.now() + 30000;
    const check = () => {
      if (!active || film.ended || recovery) return;
      if (advancing(time)) return watch();
      // The last bytes can arrive without a second canplaythrough event.
      const ranges = film.buffered;
      const end = ranges.length && ranges.end(ranges.length - 1);
      if (end > 0 && end >= film.duration - 0.05) {
        if (buffered) nextFormat();
        else void recover();
      } else if (performance.now() >= deadline) nextFormat();
      else timer = window.setTimeout(check, 750);
    };
    timer = window.setTimeout(check, 750);
  }

  function pause() {
    if (!active) return;
    active = false;
    const ready = playing && !recovery && film.readyState >= 2 && !film.error;
    stopWork();
    film.pause();
    if (!ready) release();
    show(ready ? 'paused' : 'idle');
  }

  function start() {
    if (active || disposed) return;
    active = true;
    if (film.src && !film.error) return play();
    formats = [];
    if (film.canPlayType('video/mp4; codecs="avc1.64001f"')) formats.push('mp4');
    if (film.canPlayType('video/webm; codecs="vp9"')) formats.push('webm');
    nextFormat();
  }

  const started = () => {
    if (!active || recovery || film.paused || film.ended || film.error) return;
    playing = true;
    show('playing');
    watch();
  };
  // On resume, WebKit may emit timeupdate but defer playing until the clip ends.
  // A stale event at the paused position must not dismiss the loading control.
  const progressed = () => {
    if (!film.paused && !film.seeking) lastPlayingTime = film.currentTime;
    if (!playing && !film.seeking && advancing(playFrom)) started();
  };
  const ended = () => {
    if (!active || !film.ended) return;
    active = false;
    stopWork();
    show('ended');
  };
  const failed = () => {
    if (film.error && !recovery) nextFormat();
  };
  const seeking = () => {
    if (!active || recovery || buffered || !playing || !film.loop || film.paused) return;
    // Linux WebKit can seek to zero halfway through a streamed loop.
    // Finish from the last good frame using the same one-shot stall recovery.
    if (film.currentTime < 0.1 && lastPlayingTime > 1 && lastPlayingTime < film.duration - 1)
      void recover(lastPlayingTime);
  };
  const interrupted = () => {
    if (!active || recovery || !film.paused || film.ended || film.error) return;
    // WebKit on Windows can emit pause just before OR after the loop seek
    // finishes. Only resume an actual wrap. User pauses already cleared active.
    if (playing && film.loop && lastPlayingTime > film.duration - 1 && film.currentTime < 0.1)
      play(true);
    else pause();
  };
  film.addEventListener('playing', started);
  film.addEventListener('timeupdate', progressed);
  film.addEventListener('seeking', seeking);
  film.addEventListener('pause', interrupted);
  film.addEventListener('waiting', watch);
  film.addEventListener('canplaythrough', watch);
  film.addEventListener('ended', ended);
  film.addEventListener('error', failed);
  return {
    start,
    toggle: () => (active ? pause() : start()),
    pause,
    dispose() {
      active = false;
      disposed = true;
      film.removeEventListener('playing', started);
      film.removeEventListener('timeupdate', progressed);
      film.removeEventListener('seeking', seeking);
      film.removeEventListener('pause', interrupted);
      film.removeEventListener('waiting', watch);
      film.removeEventListener('canplaythrough', watch);
      film.removeEventListener('ended', ended);
      film.removeEventListener('error', failed);
      release();
    },
  };
}
