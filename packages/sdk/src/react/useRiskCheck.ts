import { useState, useEffect, useCallback, useRef } from 'react';
import {
  AddressRisk,
  BatchRiskCheckResponse,
  RiskCheckOptions,
  ApiError,
  UseRiskCheckOptions,
  UseRiskCheckReturn,
  ClientOptions,
  FidesOriginClient
} from '../types';
// The class is only needed to build a client; the public type of a client
// instance is the structural interface from ../types.
import { FidesOriginClient as FidesOriginClientImpl } from '../client';
import { FidesOriginError } from '../error';

/**
 * Merge an external AbortSignal with the hook's own cancellation signal.
 * Aborting either one aborts the merged signal.
 */
function combineSignals(...signals: (AbortSignal | undefined | null)[]): AbortSignal {
  const controller = new AbortController();
  const abort = (reason?: unknown) => {
    if (!controller.signal.aborted) {
      controller.abort(reason);
    }
  };
  for (const sig of signals) {
    if (!sig) continue;
    if (sig.aborted) {
      abort((sig as { reason?: unknown }).reason);
      break;
    }
    sig.addEventListener('abort', () => abort((sig as { reason?: unknown }).reason), { once: true });
  }
  return controller.signal;
}

/** Normalize any thrown value into the documented `ApiError` shape. */
function toApiError(error: unknown): ApiError {
  if (error instanceof FidesOriginError) {
    return {
      code: error.code,
      message: error.message,
      details: error.context ? { context: error.context } : undefined,
      status: error.status,
    };
  }
  const apiError = error as ApiError;
  return {
    code: apiError?.code || 'UNKNOWN_ERROR',
    message: apiError?.message || 'An error occurred',
    details: apiError?.details,
    status: apiError?.status,
  };
}

/**
 * Shallow comparison of plain client options — used to avoid rebuilding the
 * client when the caller passes a fresh object literal on every render.
 */
function isSameClientOptions(a: ClientOptions | undefined, b: ClientOptions | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => (a as Record<string, unknown>)[key] === (b as Record<string, unknown>)[key]);
}

/**
 * React Hook for risk assessment
 *
 * Provides reactive risk checking with polling support
 *
 * @example
 * ```tsx
 * import type { FidesOriginClient } from '@fintechguy71/fidesorigin-sdk';
 * import { useRiskCheck } from '@fintechguy71/fidesorigin-sdk/react';
 *
 * function RiskIndicator({ address, client }: { address: string; client: FidesOriginClient }) {
 *   const { data, loading, error, refetch } = useRiskCheck(address, {
 *     client, chain: 'sepolia', operation: 'screen',
 *     pollInterval: 30000 // Refresh every 30 seconds
 *   });
 *
 *   if (loading) return <span>Checking</span>;
 *   if (error) return <span>{error.message}</span>;
 *   if (!data) return null;
 *
 *   return (
 *     <div className={`risk-${data.risk.level}`}>
 *       Risk Level: {data.risk.level}
 *       <button onClick={refetch}>Refresh</button>
 *     </div>
 *   );
 * }
 * ```
 */
export function useRiskCheck(
  address: string | null | undefined,
  options: UseRiskCheckOptions & RiskCheckOptions = {}
): UseRiskCheckReturn {
  const {
    client,
    options: clientOptions,
    pollInterval = 0,
    enabled = true,
    signal,
    chain,
    asset,
    operation,
  } = options;

  const [state, setState] = useState<{
    loading: boolean;
    error: ApiError | null;
    data: AddressRisk | null;
  }>({
    loading: false,
    error: null,
    data: null
  });

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const signalRef = useRef<AbortSignal | undefined>(signal);
  signalRef.current = signal;

  // [P2-10] client 为可选：未传入时用 options 构造；构造失败不会在渲染期抛错，
  // 而是以 hook 错误状态暴露。
  const [activeClient, setActiveClient] = useState<FidesOriginClient | null>(client ?? null);
  const [clientError, setClientError] = useState<ApiError | null>(null);
  const clientOptionsRef = useRef<ClientOptions | undefined>(undefined);

  useEffect(() => {
    if (client) {
      clientOptionsRef.current = undefined;
      setActiveClient((previous) => (previous === client ? previous : client));
      setClientError(null);
      return;
    }
    if (clientOptionsRef.current && isSameClientOptions(clientOptionsRef.current, clientOptions)) {
      return;
    }
    clientOptionsRef.current = clientOptions;
    try {
      setActiveClient(new FidesOriginClientImpl(clientOptions ?? {}));
      setClientError(null);
    } catch (error) {
      setActiveClient(null);
      setClientError(toApiError(error));
    }
  }, [client, clientOptions]);

  // [P0-1] 卸载后不再 setState
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchRisk = useCallback(async () => {
    if (!address || !enabled || !activeClient) return;

    // Cancel previous request
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;
    // [P2-9] 外部 signal 与内部取消信号合并，两者任一触发都会真正取消请求
    const requestSignal = combineSignals(signalRef.current, controller.signal);

    setState({ data: null, loading: true, error: null });

    // [AUDIT FIX 2026-09-18 R3-M15] 请求令牌 + abort 检查：address 快速切换时
    // 旧响应后到会覆盖新 address 的状态。
    try {
      const result = await activeClient.getAddressRisk(address, {
        signal: requestSignal,
        chain,
        asset,
        operation,
      });
      // 已被更新的请求取代 / 组件已卸载 → 不再写入状态
      if (requestSignal.aborted || !mountedRef.current) return;

      setState({
        loading: false,
        error: null,
        data: result
      });
    } catch (err) {
      if (requestSignal.aborted || !mountedRef.current) return;
      const error = toApiError(err);

      setState({
        loading: false,
        error,
        data: null
      });
    }
  }, [address, activeClient, enabled, chain, asset, operation]);

  const clear = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }

    if (mountedRef.current) {
      setState({
        loading: false,
        error: null,
        data: null
      });
    }
  }, []);

  // Initial fetch
  useEffect(() => {
    if (enabled && address) {
      void fetchRisk();
    } else {
      clear();
    }

    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, [address, enabled, fetchRisk, clear]);

  // 串行轮询：上一轮结束后才安排下一轮，避免慢请求在 setInterval 中叠加。
  useEffect(() => {
    let active = true;
    const poll = async () => {
      await fetchRisk();
      if (active) pollTimerRef.current = setTimeout(poll, pollInterval);
    };
    if (pollInterval > 0 && enabled && address) {
      pollTimerRef.current = setTimeout(poll, pollInterval);
    }

    return () => {
      active = false;
      if (pollTimerRef.current) {
        clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [pollInterval, enabled, address, fetchRisk]);

  return {
    loading: state.loading,
    error: state.error ?? clientError,
    data: state.data,
    refetch: fetchRisk,
    clear
  };
}

/**
 * React Hook for batch risk assessment
 *
 * @example
 * ```tsx
 * import type { FidesOriginClient } from '@fintechguy71/fidesorigin-sdk';
 * import { useBatchRiskCheck } from '@fintechguy71/fidesorigin-sdk/react';
 *
 * function RiskList({ addresses, client }: { addresses: string[]; client: FidesOriginClient }) {
 *   const { data, loading, error } = useBatchRiskCheck(addresses, {
 *     client, chain: 'sepolia', operation: 'screen',
 *   });
 *
 *   if (loading) return <span>Checking</span>;
 *   if (error) return <span>{error.message}</span>;
 *
 *   return (
 *     <ul>
 *       {data?.results.map((risk, position) => (
 *         <li key={risk.index ?? position}>
 *           {risk.address}: {risk.errorCode ?? risk.risk.level}
 *         </li>
 *       ))}
 *     </ul>
 *   );
 * }
 * ```
 */
export function useBatchRiskCheck(
  addresses: string[],
  options: UseRiskCheckOptions & RiskCheckOptions & { detailed?: boolean }
): {
  loading: boolean;
  error: ApiError | null;
  data: (BatchRiskCheckResponse & { failed: string[] }) | null;
  refetch: () => Promise<void>;
} {
  const { client, options: clientOptions, chain, asset, operation, detailed, signal, enabled = true } = options;
  const currentRequest = useRef<AbortController | null>(null);

  // [R4] addresses 是数组：调用方传内联字面量（最常见写法）时每次渲染都是新引用，
  // 直接进 useCallback 依赖会让 fetchRisk 每次渲染换身份 → 下面的 effect 重跑 →
  // fetchRisk() → setState → 重渲染 → 无限请求循环（与单地址 hook 的 P2-4 同类，
  // 单地址版已改为稳定基元，批量版此前未同步）。改为按内容派生稳定键，
  // 数组本体走 ref。
  const addressKey = addresses.join(',');
  const addressesRef = useRef(addresses);
  addressesRef.current = addresses;

  const [state, setState] = useState<{
    loading: boolean;
    error: ApiError | null;
    data: (BatchRiskCheckResponse & { failed: string[] }) | null;
  }>({
    loading: false,
    error: null,
    data: null
  });

  const mountedRef = useRef(true);
  const [activeClient, setActiveClient] = useState<FidesOriginClient | null>(client ?? null);
  const [clientError, setClientError] = useState<ApiError | null>(null);
  const clientOptionsRef = useRef<ClientOptions | undefined>(undefined);

  useEffect(() => {
    if (client) {
      clientOptionsRef.current = undefined;
      setActiveClient((previous) => (previous === client ? previous : client));
      setClientError(null);
      return;
    }
    if (clientOptionsRef.current && isSameClientOptions(clientOptionsRef.current, clientOptions)) {
      return;
    }
    clientOptionsRef.current = clientOptions;
    try {
      setActiveClient(new FidesOriginClientImpl(clientOptions ?? {}));
      setClientError(null);
    } catch (error) {
      setActiveClient(null);
      setClientError(toApiError(error));
    }
  }, [client, clientOptions]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchRisk = useCallback(async () => {
    const currentAddresses = addressesRef.current;
    currentRequest.current?.abort();
    if (!activeClient || !enabled || !currentAddresses.length) {
      setState({ data: null, loading: false, error: null });
      return;
    }
    const controller = new AbortController();
    currentRequest.current = controller;
    const requestSignal = combineSignals(signal, controller.signal);
    setState({ data: null, loading: true, error: null });

    try {
      const result = await activeClient.checkBatchAddresses({
        addresses: currentAddresses,
        chain,
        asset,
        operation,
        detailed,
        signal: requestSignal,
      });

      if (requestSignal.aborted || !mountedRef.current) return;

      setState({
        loading: false,
        error: null,
        data: {
          ...result,
          failed: result.failed || []
        }
      });
    } catch (err) {
      if (requestSignal.aborted || !mountedRef.current) return;
      const error = toApiError(err);
      setState({
        loading: false,
        error,
        data: null
      });
    }
  }, [activeClient, addressKey, chain, asset, operation, detailed, signal, enabled]);

  useEffect(() => {
    void fetchRisk();
    return () => currentRequest.current?.abort();
  }, [fetchRisk]);

  return {
    loading: state.loading,
    error: state.error ?? clientError,
    data: state.data,
    refetch: fetchRisk
  };
}

/**
 * React Hook for risk level display
 *
 * Returns human-readable labels and colors for risk levels
 */
export function useRiskDisplay() {
  const getColor = useCallback((level: string): string => {
    const colors: Record<string, string> = {
      low: '#10B981',
      medium: '#F59E0B',
      high: '#EF4444',
      critical: '#7C2D12'
    };
    return colors[level] || '#6B7280';
  }, []);

  const getLabel = useCallback((level: string): string => {
    const labels: Record<string, string> = {
      low: 'Low Risk',
      medium: 'Medium Risk',
      high: 'High Risk',
      critical: 'Critical Risk'
    };
    return labels[level] || 'Unknown';
  }, []);

  const getIcon = useCallback((level: string): string => {
    const icons: Record<string, string> = {
      low: '✓',
      medium: '⚠',
      high: '⚠',
      critical: '✕'
    };
    return icons[level] || '?';
  }, []);

  return { getColor, getLabel, getIcon };
}

// Re-export types
export * from '../types';
