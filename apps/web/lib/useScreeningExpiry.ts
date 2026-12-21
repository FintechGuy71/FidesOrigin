'use client';

import { useLayoutEffect, useState } from 'react';

type TimedEvidence = {
  expires_at?: string | null;
  expiresAt?: string | null;
  quality?: string | null;
};

/** A result that has expired must stay expired, even if the device clock moves back. */
export function useScreeningExpiry(screening?: TimedEvidence | null, lookupId?: symbol) {
  const expiresAt = screening?.expires_at ?? screening?.expiresAt;
  const deadline = expiresAt == null ? null : Date.parse(expiresAt);
  // Summaries expire per release. Separate address lookups can share a release
  // deadline, so remember a lookup token without retaining the address.
  const identity = lookupId ?? deadline;
  const [expired, setExpired] = useState<typeof identity>();

  // Capture the monotonic budget before the verdict becomes visible.
  useLayoutEffect(() => {
    if (deadline === null || !Number.isFinite(deadline) || identity === expired) return;
    // A clock correction cannot extend the lifetime accepted at receipt.
    const elapsedDeadline = performance.now() + (deadline - Date.now());
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      clearTimeout(timer);
      const remaining = Math.min(deadline - Date.now(), elapsedDeadline - performance.now());
      if (!(remaining > 0)) {
        setExpired(identity);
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
  }, [deadline, expired, identity]);

  return (
    screening?.quality === 'stale' ||
    (deadline !== null && (identity === expired || !(deadline > Date.now())))
  );
}
