'use client';

import { useEffect, useRef, useState } from 'react';
import type { Locale } from '@/i18n/locales';
import {
  ScreeningConflict,
  fetchPublicRisk,
  isScreeningAddress,
  SCREENING_TIMEOUT_MS,
  type PublicRisk,
} from './risk-check';
import { useScreeningExpiry } from './useScreeningExpiry';

type Query =
  | { kind: 'idle' | 'invalid' | 'error' | 'timeout' | 'expired' | 'ambiguous' }
  | { kind: 'checking'; delayed: boolean }
  | { kind: 'done'; lookupId: symbol; result: PublicRisk; unconfirmed: boolean };

type Fallback = (address: string, signal: AbortSignal) => Promise<PublicRisk | null>;

/** One request per form. The time budget covers the response body and any index fallback. */
export function useScreeningQuery(lang: Locale, fallback?: Fallback) {
  const [state, setState] = useState<Query>({ kind: 'idle' });
  const active = useRef<AbortController | null>(null);
  const accepted = state.kind === 'done' ? state : undefined;
  const expired = useScreeningExpiry(accepted?.result.screening, accepted?.lookupId);
  const issuerExpired = useScreeningExpiry(accepted?.result.issuer, accepted?.lookupId);

  useEffect(() => () => active.current?.abort(), []);

  const reset = () => {
    active.current?.abort();
    setState({ kind: 'idle' });
  };

  const submit = async (input: string) => {
    if (active.current) return;
    const address = input.trim();
    if (!isScreeningAddress(address)) {
      setState({ kind: 'invalid' });
      return;
    }

    const controller = new AbortController();
    const lookupId = Symbol();
    const { signal } = controller;
    active.current = controller;
    setState({ kind: 'checking', delayed: false });
    const hint = setTimeout(() => setState({ kind: 'checking', delayed: true }), 8_000);
    const deadline = setTimeout(() => {
      controller.abort();
      setState({ kind: 'timeout' });
    }, SCREENING_TIMEOUT_MS);

    function release() {
      clearTimeout(hint);
      clearTimeout(deadline);
      if (active.current === controller) active.current = null;
    }
    signal.addEventListener('abort', release, { once: true });
    try {
      const api = await fetchPublicRisk(address, lang, signal);
      if (signal.aborted) return;
      const result = api ?? (await fallback?.(address, signal));
      // A cancelled request can settle after the next lookup has already completed.
      if (signal.aborted) return;
      // All display surfaces share the same composite rating. Keep the
      // original screening record intact for its source and list decision.
      const view = result?.issuer ? { ...result, ...result.issuer.rating } : result;
      setState(
        view ? { kind: 'done', lookupId, result: view, unconfirmed: !api } : { kind: 'error' }
      );
    } catch (error) {
      if (!signal.aborted) {
        setState({ kind: error instanceof ScreeningConflict ? 'ambiguous' : 'error' });
      }
    } finally {
      signal.removeEventListener('abort', release);
      release();
    }
  };

  const query: Query = expired || issuerExpired ? { kind: 'expired' } : state;
  const notice =
    query.kind === 'checking' && query.delayed
      ? ('delayed' as const)
      : query.kind === 'expired' || query.kind === 'timeout' || query.kind === 'ambiguous'
        ? query.kind
        : null;
  return { query, submit, reset, notice, pending: query.kind === 'checking' };
}
