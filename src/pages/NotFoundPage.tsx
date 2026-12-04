import { Link } from 'react-router-dom';

export function NotFoundPage() {
  return (
    <div className="mx-auto max-w-2xl px-8 py-16">
      <p className="font-mono text-xs text-zinc-500">404</p>
      <h1 className="mt-1 text-xl font-semibold text-zinc-100">No such page</h1>
      <p className="mt-2 text-sm text-zinc-400">
        If this is a new chapter, check that its id is registered in{' '}
        <code className="font-mono text-zinc-300">src/chapters/registry.ts</code>.
      </p>
      <Link to="/" className="mt-4 inline-block text-sm text-sky-400 hover:text-sky-300">
        Back to index
      </Link>
    </div>
  );
}
