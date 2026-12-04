import { useEffect, useState } from 'react';
import { call } from './api';

export interface Async<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
}

/** Loads a resolver result, re-running when `key` changes and ignoring stale responses. */
export function useResolver<T>(name: string, payload: Record<string, unknown> | undefined, key: string, enabled = true): Async<T> & { reload: () => void } {
  const [state, setState] = useState<Async<T>>({ data: null, error: null, loading: enabled });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setState((s) => ({ ...s, loading: true, error: null }));
    call<T>(name, payload)
      .then((data) => !cancelled && setState({ data, error: null, loading: false }))
      .catch((e: unknown) => !cancelled && setState({ data: null, error: e instanceof Error ? e.message : String(e), loading: false }));
    return () => {
      cancelled = true;
    };
    // `key` encodes the payload; including `payload` itself would refetch on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, key, enabled, nonce]);

  return { ...state, reload: () => setNonce((n) => n + 1) };
}
