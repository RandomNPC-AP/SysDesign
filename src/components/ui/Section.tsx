import type { ReactNode } from 'react';

/** Standard chapter section: a heading, optional one-line lede, then content. */
export function Section({
  title,
  lede,
  children,
}: {
  title: string;
  lede?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="mb-12">
      <h2 className="text-lg font-semibold text-zinc-100">{title}</h2>
      {lede && <p className="mt-1 mb-4 text-sm text-zinc-400">{lede}</p>}
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  );
}

/** Prose block with comfortable reading defaults. */
export function Prose({ children }: { children: ReactNode }) {
  return (
    <div className="max-w-3xl space-y-3 text-sm leading-relaxed text-zinc-300 [&_code]:font-mono [&_code]:text-zinc-100 [&_strong]:text-zinc-100">
      {children}
    </div>
  );
}
