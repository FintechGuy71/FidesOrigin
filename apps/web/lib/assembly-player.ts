export type AssemblyState = 'idle' | 'loading' | 'playing' | 'paused' | 'ended' | 'error';

export function assemblyPlayer(film: HTMLVideoElement, show: (state: AssemblyState) => void) {
  let active = false;
  let playing = false;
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

  function play() {
    const request = ++generation;
    playing = false;
    show('loading');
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
  async function recover() {
    const position = film.currentTime;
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

  function watch() {
    if (!active || recovery) return;
    window.clearTimeout(timer);
    const time = film.currentTime;
    const deadline = performance.now() + 30000;
    const check = () => {
      if (!active || film.ended || recovery) return;
      // WebKit can report only the current frame while playback is advancing.
      // Future decoded frames are not required to prove forward progress.
      if (film.currentTime > time + 0.02 && film.readyState >= film.HAVE_CURRENT_DATA)
        return watch();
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

  function toggle() {
    if (active) return pause();
    active = true;
    if (film.src && !film.error) return play();
    formats = [];
    if (film.canPlayType('video/mp4; codecs="avc1.64001f"')) formats.push('mp4');
    if (film.canPlayType('video/webm; codecs="vp9"')) formats.push('webm');
    nextFormat();
  }

  const started = () => {
    if (!active || recovery || film.paused) return;
    playing = true;
    show('playing');
    watch();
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
  const interrupted = () => {
    if (!recovery && film.paused && !film.ended && !film.error) pause();
  };
  film.addEventListener('playing', started);
  film.addEventListener('pause', interrupted);
  film.addEventListener('waiting', watch);
  film.addEventListener('canplaythrough', watch);
  film.addEventListener('ended', ended);
  film.addEventListener('error', failed);
  return {
    toggle,
    pause,
    dispose() {
      active = false;
      disposed = true;
      film.removeEventListener('playing', started);
      film.removeEventListener('pause', interrupted);
      film.removeEventListener('waiting', watch);
      film.removeEventListener('canplaythrough', watch);
      film.removeEventListener('ended', ended);
      film.removeEventListener('error', failed);
      release();
    },
  };
}
