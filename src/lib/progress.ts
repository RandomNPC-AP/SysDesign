import { useCallback } from 'react';
import { usePersistentState } from './storage';

type ProgressMap = Record<string, boolean>;

/** Chapter completion, keyed by chapter id. Stored at `sdlab:progress:v1`. */
export function useProgress() {
  const [progress, setProgress] = usePersistentState<ProgressMap>('progress:v1', {});

  const isComplete = useCallback((id: string) => progress[id] === true, [progress]);

  const toggle = useCallback(
    (id: string) =>
      setProgress((prev) => {
        const next = { ...prev };
        if (next[id]) delete next[id];
        else next[id] = true;
        return next;
      }),
    [setProgress],
  );

  return { isComplete, toggle };
}
