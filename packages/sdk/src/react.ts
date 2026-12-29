/**
 * FidesOrigin React Hooks
 * React hooks for risk assessment and batch operations
 */

import { useState, useCallback, useEffect, useRef } from 'react';
import type { Chain } from './types';
import { FidesOriginClient } from './client';
import type { BatchRiskCheckResult, ClientOptions, RiskCheckResult } from './types';
import { FidesOriginError } from './error';

import { normalizeRiskLevel, riskFlags } from './risk-mapper';

export interface UseRiskCheckByOptionsState {
  /** Risk assessment result */
  data: RiskCheckResult | null;
  /** Loading state */
  loading: boolean;
  /** Error state */
  error: FidesOriginError | null;
}

export interface UseRiskCheckByOptionsActions {
  /** Execute risk check */
  check: (address: string, chain: Chain) => Promise<void>;
  /** Reset state */
  reset: () => void;
  /** Refetch current address */
  refetch: () => Promise<void>;
}

export interface UseRiskCheckByOptionsResult extends UseRiskCheckByOptionsState, UseRiskCheckByOptionsActions {}

// [P2 Fix] Deep-equal comparison for options, avoiding JSON.stringify quirks
function isOptionsEqual(a: ClientOptions, b: ClientOptions): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;

  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;

  for (const k of keysA) {
    if (!keysB.includes(k)) return false;
    const valA = (a as any)[k];
    const valB = (b as any)[k];
    if (typeof valA === 'object' && typeof valB === 'object' && valA !== null && valB !== null) {
      if (!isOptionsEqual(valA, valB)) return false;
    } else if (valA !== valB) {
      return false;
    }
  }
  return true;
}

const CHAIN_TO_CHAIN_ID: Record<Chain, number> = {
  ethereum: 1,
  sepolia: 11155111,
  polygon: 137,
  bsc: 56,
  arbitrum: 42161,
  optimism: 10,
  base: 8453,
  bitcoin: 0,   // Not EVM — will throw
  solana: 0,    // Not EVM — will throw
};

function resolveChainId(chain: Chain): number {
  const id = CHAIN_TO_CHAIN_ID[chain];
  if (id === 0) {
    throw new FidesOriginError(
      `Chain '${chain}' is not supported by the EVM risk check API`,
      'INVALID_CHAIN_ID'
    );
  }
  return id;
}

/**
 * Run a single check on demand through your application's same-origin proxy.
 * @example
 * ```tsx
 * import { useRiskCheckByOptions } from '@fintechguy71/fidesorigin-sdk/react';
 *
 * function Inspect({ address, origin }: { address: string; origin: string }) {
 *   const { loading, error, check, data } = useRiskCheckByOptions({ baseUrl: origin });
 *   return <button disabled={loading} onClick={() => check(address, 'sepolia')}>
 *     {error?.message ?? data?.screening?.action ?? 'Check'}
 *   </button>;
 * }
 * ```
 */
export function useRiskCheckByOptions(options: ClientOptions = {}): UseRiskCheckByOptionsResult {
  const clientRef = useRef<FidesOriginClient | null>(null);
  const optionsRef = useRef(options);
  const [state, setState] = useState<UseRiskCheckByOptionsState>({
    data: null,
    loading: false,
    error: null,
  });
  // [P0-1] 卸载后不再 setState
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Re-create client when options change
  useEffect(() => {
    if (!clientRef.current || !isOptionsEqual(optionsRef.current, options)) {
      clientRef.current = new FidesOriginClient(options);
      optionsRef.current = options;
    }
  }, [options]);

  // Current query parameters for refetch
  const queryRef = useRef<{ address: string; chain: Chain } | null>(null);
  const requestIdRef = useRef(0);

  const check = useCallback(async (address: string, chain: Chain) => {
    const requestId = ++requestIdRef.current;
    setState((prev) => ({ ...prev, loading: true, error: null }));
    queryRef.current = { address, chain };

    try {
      const result = await clientRef.current!.checkRisk({ address, chainId: resolveChainId(chain) });
      // [High Fix] Discard stale responses from earlier requests
      if (requestId !== requestIdRef.current) return;
      // [P0-1] 组件已卸载 → 不再 setState
      if (!mountedRef.current) return;
      setState({ data: result, loading: false, error: null });
    } catch (err) {
      if (requestId !== requestIdRef.current) return;
      // [P0-1] 组件已卸载 → 不再 setState
      if (!mountedRef.current) return;
      const error = err instanceof FidesOriginError
        ? err
        : new FidesOriginError(
            err instanceof Error ? err.message : 'Unknown error',
            'UNKNOWN'
          );
      setState((prev) => ({ ...prev, loading: false, error }));
    }
  }, []);

  const reset = useCallback(() => {
    if (mountedRef.current) setState({ data: null, loading: false, error: null });
    queryRef.current = null;
  }, []);

  const refetch = useCallback(async () => {
    if (queryRef.current) {
      await check(queryRef.current.address, queryRef.current.chain);
    }
  }, [check]);

  return {
    ...state,
    check,
    reset,
    refetch,
  };
}

export interface UseBatchRiskCheckByOptionsState {
  /** Risk assessment results */
  data: RiskCheckResult[];
  summary?: BatchRiskCheckResult['summary'];
  /** Loading state */
  loading: boolean;
  /** Error state */
  error: FidesOriginError | null;
  /** Failed address checks */
  errors: NonNullable<BatchRiskCheckResult['errors']>;
}

export interface UseBatchRiskCheckByOptionsActions {
  /** Execute batch risk check */
  check: (addresses: string[], chainId: string | number) => Promise<void>;
  /** Reset state */
  reset: () => void;
}

export interface UseBatchRiskCheckByOptionsResult extends UseBatchRiskCheckByOptionsState, UseBatchRiskCheckByOptionsActions {}

/**
 * Check one batch per chain. The same-origin server proxy signs the request.
 *
 * @param options - SDK client options
 * @returns Batch risk check state and actions
 *
 * @example
 * ```tsx
 * import { useBatchRiskCheckByOptions } from '@fintechguy71/fidesorigin-sdk/react';
 *
 * function InspectBatch({ addresses, origin }: { addresses: string[]; origin: string }) {
 *   const { loading, error, check, errors } = useBatchRiskCheckByOptions({ baseUrl: origin });
 *   return <button disabled={loading} onClick={() => check(addresses, 11155111)}>
 *     {error?.message ?? (errors?.length ? 'Review errors' : 'Check batch')}
 *   </button>;
 * }
 * ```
 */
export function useBatchRiskCheckByOptions(options: ClientOptions = {}): UseBatchRiskCheckByOptionsResult {
  const clientRef = useRef<FidesOriginClient | null>(null);
  const optionsRef = useRef(options);
  const [state, setState] = useState<UseBatchRiskCheckByOptionsState>({
    data: [],
    loading: false,
    error: null,
    errors: [],
  });
  // [P0-1] 卸载后不再 setState
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Re-create client when options change
  useEffect(() => {
    if (!clientRef.current || !isOptionsEqual(optionsRef.current, options)) {
      clientRef.current = new FidesOriginClient(options);
      optionsRef.current = options;
    }
  }, [options]);

  const requestIdRef = useRef(0);

  const check = useCallback(async (addresses: string[], chainId: string | number) => {
    const requestId = ++requestIdRef.current;
    setState({ data: [], loading: true, error: null, errors: [] });

    try {
      const result = await clientRef.current!.batchCheckRisk({ addresses, chainId });
      // [High Fix] Discard stale responses from earlier requests
      if (requestId !== requestIdRef.current) return;
      // [P0-1] 组件已卸载 → 不再 setState
      if (!mountedRef.current) return;
      const messages = new Map(result.errors?.map(error => [error.index, error.error]));
      setState({
        summary: result.summary,
        data: result.results.map((row) => ({
          ...row,
          overallScore: row.risk_score ?? row.overallScore ?? 0,
          overallLevel: normalizeRiskLevel(row.risk_level ?? row.overallLevel),
          scores: row.scores ?? [],
          flags: riskFlags(row),
          addressType: row.addressType ?? 'unknown',
          timestamp: row.screening?.evaluated_at ?? row.timestamp,
          relatedEntities: row.relatedEntities ?? [],
        })),
        loading: false,
        error: null,
        errors: result.results.flatMap(({ address, index, error_code, record_scope, evaluation_status }) => {
          if (!error_code) return [];
          return [{ address, index, error: messages.get(index) ?? error_code, error_code, record_scope, evaluation_status }];
        }),
      });
    } catch (err) {
      if (requestId !== requestIdRef.current) return;
      // [P0-1] 组件已卸载 → 不再 setState
      if (!mountedRef.current) return;
      const error = err instanceof FidesOriginError
        ? err
        : new FidesOriginError(
            err instanceof Error ? err.message : 'Unknown error',
            'UNKNOWN'
          );
      setState((prev) => ({ ...prev, loading: false, error }));
    }
  }, []);

  const reset = useCallback(() => {
    if (mountedRef.current) setState({ data: [], loading: false, error: null, errors: [] });
  }, []);

  return {
    ...state,
    check,
    reset,
  };
}

export interface UseComplianceCheckByOptionsState {
  /** Compliance check results */
  data: RiskCheckResult | null;
  /** Loading state */
  loading: boolean;
  /** Error state */
  error: FidesOriginError | null;
}

export interface UseComplianceCheckByOptionsActions {
  /** Execute compliance check */
  check: (address: string, chain: Chain) => Promise<void>;
  /** Reset state */
  reset: () => void;
}

export interface UseComplianceCheckByOptionsResult extends UseComplianceCheckByOptionsState, UseComplianceCheckByOptionsActions {}

/**
 * useComplianceCheckByOptions - React hook for compliance checking
 *
 * @param options - SDK client options
 * @returns Compliance check state and actions
 */
export function useComplianceCheckByOptions(options: ClientOptions = {}): UseComplianceCheckByOptionsResult {
  const clientRef = useRef<FidesOriginClient | null>(null);
  const optionsRef = useRef(options);
  const [state, setState] = useState<UseComplianceCheckByOptionsState>({
    data: null,
    loading: false,
    error: null,
  });
  // [P0-1] 卸载后不再 setState
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Re-create client when options change
  useEffect(() => {
    if (!clientRef.current || !isOptionsEqual(optionsRef.current, options)) {
      clientRef.current = new FidesOriginClient(options);
      optionsRef.current = options;
    }
  }, [options]);

  const requestIdRef = useRef(0);

  const check = useCallback(async (address: string, chain: Chain) => {
    const requestId = ++requestIdRef.current;
    setState((prev) => ({ ...prev, loading: true, error: null }));

    try {
      const result = await clientRef.current!.checkRisk({ address, chainId: resolveChainId(chain) });
      // [High Fix] Discard stale responses from earlier requests
      if (requestId !== requestIdRef.current) return;
      // [P0-1] 组件已卸载 → 不再 setState
      if (!mountedRef.current) return;
      setState({ data: result, loading: false, error: null });
    } catch (err) {
      if (requestId !== requestIdRef.current) return;
      // [P0-1] 组件已卸载 → 不再 setState
      if (!mountedRef.current) return;
      const error = err instanceof FidesOriginError
        ? err
        : new FidesOriginError(
            err instanceof Error ? err.message : 'Unknown error',
            'UNKNOWN'
          );
      setState((prev) => ({ ...prev, loading: false, error }));
    }
  }, []);

  const reset = useCallback(() => {
    if (mountedRef.current) setState({ data: null, loading: false, error: null });
  }, []);

  return {
    ...state,
    check,
    reset,
  };
}

export default useRiskCheckByOptions;
