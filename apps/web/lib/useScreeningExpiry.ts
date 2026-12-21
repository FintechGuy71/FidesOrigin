'use client';

import { useLayoutEffect, useState } from 'react';

type TimedEvidence = {
  expires_at?: string | null;
  expiresAt?: string | null;
  quality?: string | null;
};

/** A result that has expired must stay expired, even if the device clock moves back. */
export function useScreeningExpiry(screening?: TimedEvidence | null) {
  // Store only the deadline. An old address must not be retained after a new lookup.
  const [expired, setExpired] = useState<number>();
  const expiresAt = screening?.expires_at ?? screening?.expiresAt;
  const deadline = expiresAt == null ? null : Date.parse(expiresAt);

  // Capture the monotonic budget before the verdict becomes visible.
  useLayoutEffect(() => {
    if (deadline === null || !Number.isFinite(deadline) || deadline === expired) return;
    // A clock correction cannot extend the lifetime accepted at receipt.
    const elapsedDeadline = performance.now() + (deadline - Date.now());
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      clearTimeout(timer);
      const remaining = Math.min(deadline - Date.now(), elapsedDeadline - performance.now());
      if (!(remaining > 0)) {
        setExpired(deadline);
        return;
      }
      // Reconcile wall-clock changes while the page is open as well as on resume.
      timer = setTimeout(check, Math.min(remaining, 60_000));
    };
    check();
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pageshow', check);
    window.addEventListener('focus', check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pageshow', check);
      window.removeEventListener('focus', check);
    };
  }, [deadline, expired]);

  return (
    screening?.quality === 'stale' ||
    (deadline !== null && (deadline === expired || !(deadline > Date.now())))
  );
}
