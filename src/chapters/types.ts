import type { ComponentType } from 'react';

export type BookId = 'ddia' | 'alex-xu' | 'ai-eng' | 'mastery';

export interface Book {
  id: BookId;
  /** Short label shown in the sidebar group header. */
  label: string;
  /** Full title, shown on the home page. */
  title: string;
}

export interface ChapterMeta {
  /** Globally unique, URL-safe. Convention: `<book>-<NN>-<slug>`, e.g. `ddia-05-replication`. */
  id: string;
  book: BookId;
  /** Chapter number within the book; drives sidebar ordering. */
  number: number;
  title: string;
  /** One line, shown under the title on the chapter page and on the home page. */
  summary?: string;
  tags?: string[];
  /** Lazy loader for the chapter module. The module must `export default` a component. */
  load: () => Promise<{ default: ComponentType }>;
}
