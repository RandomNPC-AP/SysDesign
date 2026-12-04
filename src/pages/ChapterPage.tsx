import { Suspense } from 'react';
import { useParams } from 'react-router-dom';
import { Check } from 'lucide-react';
import { getBook, getChapter, getChapterComponent } from '@/chapters/registry';
import { useProgress } from '@/lib/progress';
import { cn } from '@/lib/cn';
import { NotFoundPage } from './NotFoundPage';

export function ChapterPage() {
  const { chapterId = '' } = useParams();
  const meta = getChapter(chapterId);
  const { isComplete, toggle } = useProgress();

  if (!meta) return <NotFoundPage />;

  const Chapter = getChapterComponent(meta);
  const complete = isComplete(meta.id);

  return (
    <article className="mx-auto max-w-5xl px-8 py-8">
      <header className="mb-8 flex items-start justify-between gap-6 border-b border-zinc-800 pb-6">
        <div>
          <p className="font-mono text-xs text-zinc-500">
            {getBook(meta.book).label} · Ch {meta.number}
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-zinc-50">{meta.title}</h1>
          {meta.summary && <p className="mt-2 text-sm text-zinc-400">{meta.summary}</p>}
        </div>
        <button
          type="button"
          onClick={() => toggle(meta.id)}
          aria-pressed={complete}
          className={cn(
            'flex shrink-0 items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors',
            complete
              ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300'
              : 'border-zinc-700 text-zinc-300 hover:border-zinc-500',
          )}
        >
          <Check className="size-3.5" />
          {complete ? 'Completed' : 'Mark complete'}
        </button>
      </header>

      <Suspense fallback={<p className="text-sm text-zinc-500">Loading chapter…</p>}>
        <Chapter />
      </Suspense>
    </article>
  );
}
