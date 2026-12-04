import { useMemo } from 'react';
import { getChapter } from '@/chapters/registry';
import { allModules, type RoadmapModule } from '@/data/roadmap';
import { useProgress } from './progress';

/** Built = the module's slug is registered as a chapter. Never stored; always derived. */
export function isBuilt(m: RoadmapModule): boolean {
  return getChapter(m.slug) !== undefined;
}

export interface RoadmapStatus {
  isBuilt: (m: RoadmapModule) => boolean;
  /** From the localStorage progress store (`sdlab:progress:v1`). */
  isCompleted: (m: RoadmapModule) => boolean;
  /** First built-but-incomplete module in roadmap order; else the latest built one; else null. */
  nextUp: { module: RoadmapModule; reason: 'continue' | 'review' } | null;
}

export function useRoadmapStatus(): RoadmapStatus {
  const { isComplete } = useProgress();

  return useMemo(() => {
    const isCompleted = (m: RoadmapModule) => isComplete(m.slug);
    const built = allModules.filter(isBuilt);
    const pending = built.find((m) => !isCompleted(m));
    const nextUp = pending
      ? { module: pending, reason: 'continue' as const }
      : built.length
        ? { module: built[built.length - 1], reason: 'review' as const }
        : null;
    return { isBuilt, isCompleted, nextUp };
  }, [isComplete]);
}
