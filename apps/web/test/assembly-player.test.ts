import { afterEach, describe, expect, it, vi } from 'vitest';
import { assemblyPlayer } from '@/lib/assembly-player';

function stalledFilm(end = () => 5) {
  vi.useFakeTimers();
  const film = document.createElement('video');
  const play = vi.fn(async () => {});
  Object.defineProperties(film, {
    paused: { value: false, configurable: true },
    readyState: { value: 2 },
    duration: { value: 5 },
    buffered: { value: { length: 1, end } },
    canPlayType: { value: () => 'probably' },
    load: { value: vi.fn() },
    play: { value: play },
    pause: { value: vi.fn() },
  });
  const revoke = vi.fn();
  const create = vi.fn(() => 'blob:test-clip');
  vi.stubGlobal('URL', { createObjectURL: create, revokeObjectURL: revoke });
  const show = vi.fn();
  const player = assemblyPlayer(film, show);
  player.toggle();
  film.currentTime = 0.31;
  film.dispatchEvent(new Event('playing'));
  film.dispatchEvent(new Event('waiting'));
  return { film, player, play, show, revoke, create };
}

describe('assembly playback recovery', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('recovers from a buffered stall at the same position and releases the clip on disposal', async () => {
    const fetch = vi.fn(
      async () => new Response('movie', { headers: { 'content-type': 'video/mp4' } })
    );
    vi.stubGlobal('fetch', fetch);
    const { film, player, play, create, revoke } = stalledFilm();
    expect(fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(800);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(
      expect.stringMatching(/\/studio\/mechanism\.mp4$/),
      expect.objectContaining({ mode: 'same-origin', redirect: 'error' })
    );
    expect(create).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledTimes(2);
    expect(film.src).toBe('blob:test-clip');
    expect(film.currentTime).toBeCloseTo(0.31);
    player.dispose();
    expect(revoke).toHaveBeenCalledWith('blob:test-clip');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the native source when a loop crosses the end of the clip', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { film, player, play } = stalledFilm();
    film.loop = true;
    film.currentTime = 4.8;
    film.dispatchEvent(new Event('timeupdate'));
    await vi.advanceTimersByTimeAsync(750);
    film.currentTime = 0;
    film.dispatchEvent(new Event('seeking'));
    film.currentTime = 0.55;
    await vi.advanceTimersByTimeAsync(750);
    expect(fetch).not.toHaveBeenCalled();
    expect(play).toHaveBeenCalledTimes(1);
    player.dispose();
  });

  it('finishes a loop from the last frame when WebKit seeks back halfway through', async () => {
    const fetch = vi.fn(
      async () => new Response('movie', { headers: { 'content-type': 'video/mp4' } })
    );
    vi.stubGlobal('fetch', fetch);
    const { film, player, play } = stalledFilm();
    film.loop = true;
    film.currentTime = 2.45;
    film.dispatchEvent(new Event('timeupdate'));
    film.currentTime = 0;
    film.dispatchEvent(new Event('seeking'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(film.src).toBe('blob:test-clip');
    expect(film.currentTime).toBeCloseTo(2.45);
    film.dispatchEvent(new Event('playing'));
    film.currentTime = 0;
    film.dispatchEvent(new Event('seeking'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledTimes(2);
    player.dispose();
  });

  it('ignores a late loop seek after the user pauses mid-clip', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { film, player, show } = stalledFilm();
    film.loop = true;
    film.currentTime = 2.45;
    film.dispatchEvent(new Event('timeupdate'));
    player.pause();
    film.currentTime = 0;
    film.dispatchEvent(new Event('seeking'));
    expect(fetch).not.toHaveBeenCalled();
    expect(show).toHaveBeenLastCalledWith('paused');
    player.dispose();
  });

  it.each([true, false])('resumes a native loop pause at zero (seeking=%s)', (seeking) => {
    const { film, player, play } = stalledFilm();
    film.loop = true;
    film.currentTime = 4.9;
    film.dispatchEvent(new Event('timeupdate'));
    Object.defineProperties(film, {
      paused: { value: true },
      seeking: { value: seeking },
    });
    film.currentTime = 0.001;
    film.dispatchEvent(new Event('timeupdate'));
    film.dispatchEvent(new Event('pause'));
    expect(play).toHaveBeenCalledTimes(2);
    player.dispose();
  });

  it('keeps native playback while frames advance even at HAVE_CURRENT_DATA', async () => {
    const fetch = vi.fn(
      async () => new Response('movie', { headers: { 'content-type': 'video/mp4' } })
    );
    vi.stubGlobal('fetch', fetch);
    const { film, player } = stalledFilm();
    for (let tick = 1; tick <= 3; tick++) {
      film.currentTime = 0.31 + tick * 0.5;
      await vi.advanceTimersByTimeAsync(750);
    }
    expect(fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(750);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(film.currentTime).toBeCloseTo(1.81);
    player.dispose();
  });

  it('restores pause on real progress when WebKit resumes without a playing event', () => {
    const { film, player, show } = stalledFilm();
    player.toggle();
    expect(show).toHaveBeenLastCalledWith('paused');
    player.toggle();
    film.dispatchEvent(new Event('waiting'));
    film.dispatchEvent(new Event('timeupdate'));
    expect(show).toHaveBeenLastCalledWith('loading');
    film.currentTime = 0.56;
    film.dispatchEvent(new Event('timeupdate'));
    expect(show).toHaveBeenLastCalledWith('playing');
    player.toggle();
    expect(show).toHaveBeenLastCalledWith('paused');
    film.currentTime = 0.9;
    film.dispatchEvent(new Event('timeupdate'));
    expect(show).toHaveBeenLastCalledWith('paused');
    player.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rechecks buffer progress after waiting without needing another canplay event', async () => {
    const fetch = vi.fn(
      async () => new Response('movie', { headers: { 'content-type': 'video/mp4' } })
    );
    vi.stubGlobal('fetch', fetch);
    let end = 0.31;
    const { film, player } = stalledFilm(() => end);
    await vi.advanceTimersByTimeAsync(800);
    expect(fetch).not.toHaveBeenCalled();
    end = 5;
    film.dispatchEvent(new Event('progress'));
    await vi.advanceTimersByTimeAsync(800);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(film.src).toBe('blob:test-clip');
    player.dispose();
  });

  it('aborts pending recovery and ignores a late body after the user cancels', async () => {
    let finish!: (response: Response) => void;
    const request = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const fetch = vi.fn((_url: string, _options: RequestInit) => request);
    vi.stubGlobal('fetch', fetch);
    const { film, player, play, show, create } = stalledFilm();
    await vi.advanceTimersByTimeAsync(800);
    expect(fetch).toHaveBeenCalledTimes(1);
    player.pause();
    expect(fetch.mock.calls[0][1].signal?.aborted).toBe(true);
    finish(new Response('movie', { headers: { 'content-type': 'video/mp4' } }));
    film.dispatchEvent(new Event('error'));
    await vi.advanceTimersByTimeAsync(31000);
    expect(show).toHaveBeenLastCalledWith('idle');
    expect(play).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
    player.dispose();
  });

  it('never loops between formats if every decoder stalls', async () => {
    const fetch = vi.fn(
      async () => new Response('movie', { headers: { 'content-type': 'video/mp4' } })
    );
    vi.stubGlobal('fetch', fetch);
    const { player, play, show, revoke } = stalledFilm();
    await vi.advanceTimersByTimeAsync(65000);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenNthCalledWith(
      1,
      expect.stringMatching(/\/studio\/mechanism\.mp4$/),
      expect.anything()
    );
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      expect.stringMatching(/\/studio\/mechanism\.webm$/),
      expect.anything()
    );
    expect(play).toHaveBeenCalledTimes(4);
    expect(revoke).toHaveBeenCalledTimes(2);
    expect(show).toHaveBeenLastCalledWith('error');
    expect(vi.getTimerCount()).toBe(0);
    player.dispose();
  });
});
