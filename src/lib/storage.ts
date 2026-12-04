import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react';

/** All keys are namespaced so the lab never collides with other localhost apps. */
export const STORAGE_PREFIX = 'sdlab:';

const listeners = new Map<string, Set<() => void>>();

function emit(key: string) {
  listeners.get(key)?.forEach((fn) => fn());
}

function subscribe(key: string, fn: () => void) {
  let set = listeners.get(key);
  if (!set) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(fn);

  // Keep multiple open tabs in sync.
  const onStorage = (e: StorageEvent) => {
    if (e.key === key) fn();
  };
  window.addEventListener('storage', onStorage);

  return () => {
    set.delete(fn);
    window.removeEventListener('storage', onStorage);
  };
}

function readRaw(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * localStorage-backed state shared by every component that uses the same key.
 * `key` is automatically prefixed with `sdlab:`. Values must be JSON-serialisable.
 */
export function usePersistentState<T>(
  key: string,
  initial: T,
): [T, (next: T | ((prev: T) => T)) => void] {
  const fullKey = STORAGE_PREFIX + key;

  const sub = useCallback((fn: () => void) => subscribe(fullKey, fn), [fullKey]);
  const raw = useSyncExternalStore(
    sub,
    () => readRaw(fullKey),
    () => null,
  );

  // Keep the first `initial` so callers can pass inline literals without churn.
  const initialRef = useRef(initial);

  // Parse once per stored string so the returned value is referentially stable.
  const value = useMemo(() => parse(raw, initialRef.current), [raw]);

  const setValue = useCallback(
    (next: T | ((prev: T) => T)) => {
      const prev = parse(readRaw(fullKey), initialRef.current);
      const resolved = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
      try {
        window.localStorage.setItem(fullKey, JSON.stringify(resolved));
      } catch {
        // Storage full or disabled: the UI still works, it just won't persist.
      }
      emit(fullKey);
    },
    [fullKey],
  );

  return [value, setValue];
}

function parse<T>(raw: string | null, fallback: T): T {
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
