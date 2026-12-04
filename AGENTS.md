# System Design Lab — agent guide

Single source of truth for every agent working in this repo. `CLAUDE.md` contains only `@AGENTS.md`;
put all rules, conventions and component contracts **here**, never in `CLAUDE.md`.

Personal, local-first study lab for system design. Each chapter of a book becomes an interactive page:
diagrams you can break, trade-off tables, flawed design docs to review, and exercises. No backend; all
state lives in `localStorage`.

Stack: React 19 · TypeScript 7 (strict) · Vite 8 · Tailwind CSS 4 · lucide-react · Recharts 3 · react-router 7.

```
npm run dev        # dev server (http://localhost:5173)
npm run build      # tsc -b && vite build — must pass before any change is done
npm run typecheck  # tsc -b only
```

Note: the root `tsconfig.json` has `files: []` and only references the app/node configs, so a bare
`npx tsc --noEmit` checks nothing. Use `npm run typecheck` or `npx tsc --noEmit -p tsconfig.app.json`.

## Folder structure

```
AGENTS.md                  this file: the only agent-memory file
CLAUDE.md                  one line: @AGENTS.md
content/<slug>/spec.md     chapter specs (from /new-chapter-spec); the build input for a chapter
index.html
vite.config.ts             '@' → src/
src/
  main.tsx                 BrowserRouter + root
  App.tsx                  layout: Sidebar + routes (/ = Mission Control, /chapter/:chapterId, *)
  index.css                Tailwind import, theme tokens, edge animation
  chapters/
    types.ts               BookId, Book, ChapterMeta
    registry.ts            books[] and chapters[] — the only place chapters are registered
    <book>/<NN>-<slug>/    one folder per chapter
      index.tsx            default-exported page component
      data.tsx             chapter content: matrix rows, RFC + flaws, exercises, readings
      canvas.ts | sim.ts   simulator nodes/edges and the pure simulate() model
      Simulator.tsx        (large simulators only) presets + controls wrapper around ArchitectureCanvas
  components/
    lab/                   the 4 reusable interactive primitives + index.ts barrel
    layout/Sidebar.tsx     "Roadmap / Overview" link to /, then book-grouped nav with completion checkboxes
    ui/Section.tsx         Section (h2 + lede) and Prose wrappers for chapter pages
    ui/Tabs.tsx            chapter-level tabs (panels stay mounted, active tab persisted)
    ui/controls.tsx        Segmented, Slider, Toggle, SelectInput: compact simulator inputs
  data/
    roadmap.ts             typed ROADMAP.md metadata (B1–B2, M01–M24): tier, type, pairs, blind spots,
                           3-lens lines, exact /new-chapter-spec command. Static only: no built/completed flags
  lib/
    storage.ts             usePersistentState(key, initial): localStorage, cross-tab synced
    progress.ts            useProgress(): chapter completion (sdlab:progress:v1)
    roadmapStatus.ts       useRoadmapStatus(): derived isBuilt / isCompleted / nextUp for roadmap modules
    cn.ts                  className joiner
  pages/                   HomePage (Mission Control at /), ChapterPage (lazy-loads + Suspense), NotFoundPage
```

### Landing page (`/`) and roadmap data

`src/pages/HomePage.tsx` is **Mission Control**: tier progress (built vs completed), a Continue / Next Up
button, the study loop and lens legend, a blind-spot filter, `Primitive → Case Study` paired cards for
Baseline / Tier 1 / Tier 2 (built cards link to the chapter; planned cards copy their `/new-chapter-spec`
command), a collapsed pre-interview cheat sheet, and the source-canon footer. The sidebar's
"Roadmap / Overview" link returns to it from any chapter.

- **Zero-drift rule.** `src/data/roadmap.ts` holds only what `ROADMAP.md` says. Never store built or
  completed flags there. `isBuilt` = the module's `slug` is registered in `src/chapters/registry.ts`;
  `isCompleted` = `useProgress()` (`sdlab:progress:v1`). Both come from `useRoadmapStatus()`.
- **Next Up** = first built-but-incomplete module in roadmap order (B1, B2, M01…M24); if every built
  module is complete, the last built one.
- **When `ROADMAP.md` changes** (titles, lenses, commands, coverage map), update `src/data/roadmap.ts` to
  match. Building a chapter needs no edit there: registering it flips the card to Built.
- The `mastery-00-roadmap` briefer chapter reads its module structure from the same file; only its
  one-line `focus` summaries are local.

Reference chapters:
- `ddia/05-replication` (Replication I: single-leader): small chapter, one page of Sections, all four
  primitives in their simplest form.
- `ddia/06-replication` (Replication II: multi-leader & leaderless): large chapter, tabs, a
  parameterised simulator with failure presets and an Advanced drawer. Copy this shape for big chapters.

The two replication chapters are deliberately split: Ch 5 owns single-leader anomalies (lag,
read-your-writes, monotonic reads, split brain, LWW on wall clocks); Ch 6 uses single-leader only as a
baseline. Don't duplicate content across them.

## Adding a chapter

1. Create `src/chapters/<book>/<NN>-<slug>/index.tsx` with a **default export** component. Book folders:
   `ddia`, `alex-xu`, `ai-eng`, `mastery` (the Phased Mastery Track in `ROADMAP.md`; chapter id = spec slug,
   e.g. `mastery-01-partitioning`). Zero-pad `NN`.
2. Append to `chapters` in `src/chapters/registry.ts`:
   ```ts
   {
     id: 'alex-xu-04-rate-limiter',   // `<book>-<NN>-<slug>`, globally unique, used in the URL
     book: 'alex-xu',
     number: 4,
     title: 'Design a Rate Limiter',
     summary: 'One line.',
     load: () => import('./alex-xu/04-rate-limiter'),
   },
   ```
3. That's it: sidebar, home page, routing, completion tracking, and code-splitting are derived from the
   registry. Don't add routes in `App.tsx`.

Chapter page conventions:
- Don't render the chapter title; `ChapterPage` renders title, book, number, summary and the complete toggle.
- Structure with `<Section title lede>`; wrap reading text in `<Prose>`.
- Long chapters use `<Tabs>` for progressive disclosure (e.g. Core & Simulator · Cloud & AI Map ·
  Design Doc Critique · Interview Drills · Real-World Blogs). Never a wall of text.
- Put large data (nodes, edges, flaws, exercises, matrix rows) in sibling `data.tsx` / `sim.ts` files.
- Prefix every exercise id, `DesignDocCritique.storageKey` and `Tabs.storageKey` with the chapter id:
  they key `localStorage`.
- When a chapter has a spec in `content/<slug>/spec.md`, render all of it: no dropped flaws, cloud
  quirks, or links. Record any deliberate deviation in the spec.
- To add a new book, add an entry to `books` in `registry.ts` and extend `BookId` in `types.ts`.

### Simulator pattern (large simulators)

- **Parameters** beyond qps / failures / partition live in chapter state. Build `simulate` with a
  module-level factory memoized on the params: `useMemo(() => makeSimulate(params), [params])`.
  Keep `simulate` pure and deterministic; use a seeded PRNG (mulberry32) for any Monte Carlo.
- **Controls:** ≤ 5 primary controls visible; everything else in a collapsible `<details>` "Advanced"
  drawer, passed through `extraControls`.
- **Failure presets:** one-click buttons above the canvas that set both the canvas state (controlled
  mode: `state` + `onStateChange`) and the chapter params, resetting everything else to defaults.
- **Finite-values rule:** metric values, edge labels and Recharts series must never contain `Infinity`
  or `NaN`. Clamp unbounded quantities to a ceiling and display it as a label (e.g. `>5s (saturated)`);
  pass numbers through a `finite()` guard. Guard divisions by zero.
- **Explain why:** every failure the model produces gets an `events` entry saying what happened and why.

## Design system rules

- **Dark only.** Background `zinc-950`; panels `bg-zinc-900/40` with `border-zinc-800`, `rounded-lg`.
  Text: `zinc-100` headings, `zinc-300` body, `zinc-400/500` secondary.
- **Semantic color only.** `sky` = interactive / selected / flowing traffic. `emerald` = healthy /
  correct / best. `amber` = degraded / warning / presets. `rose` = down / wrong / critical. `violet` =
  Staff-level. Never use color decoratively.
- **Numbers are mono.** Metrics, units, counts, ids: `font-mono tabular-nums`.
- **Density over decoration.** Text sizes `text-xs`/`text-sm`; headings `text-lg` (section) and `text-2xl`
  (page) at most. No hero sections, gradients, shadows, emoji, illustrations, or marketing copy.
- **Every word earns its place.** Ledes are one sentence saying what to do. Labels say what the thing is
  ("Replication lag"), not what it means to you ("Your data freshness!").
- **Honest content.** Mark approximate figures as indicative. Exercises need a defensible reference answer.
- **Icons:** lucide-react, `size-3.5` inline, `opacity-70` when decorative.
- Respect `prefers-reduced-motion` for any new animation.
- Use the `@/` alias for imports outside the current folder. Import lab primitives from `@/components/lab`.

## Lab component props

All exported from `@/components/lab`. These are the exact TypeScript contracts; update this section in
the same change whenever a contract changes.

### `<ArchitectureCanvas />`

Node-and-edge diagram with load slider, click-to-fail nodes, and a partition toggle. Defaults: a failed
node is `down`; edges touching a down node or listed in `partition.severs` are `severed`; nodes with
`capacityQps` show utilisation = qps / capacityQps and degrade at 80%. `simulate` overrides any of it
(except that a user-failed node stays down). Opposite-direction edge pairs (`a→b`, `b→a`) are drawn side
by side with labels on each side.

```ts
type NodeKind = 'client' | 'lb' | 'service' | 'cache' | 'db' | 'queue' | 'storage' | 'external';
// 'critical' = alive but dangerous (e.g. a 2nd leader in split brain): rose, NOT struck through,
// and edges touching it are not severed.
type NodeHealth = 'healthy' | 'degraded' | 'critical' | 'down';
type EdgeState = 'active' | 'idle' | 'severed';
type MetricTone = 'neutral' | 'ok' | 'warn' | 'bad';

interface CanvasNode {
  id: string;
  label: string;
  kind: NodeKind;
  x: number;              // centre, % of width (0–100)
  y: number;              // centre, % of height (0–100)
  sublabel?: string;
  capacityQps?: number;
  failable?: boolean;     // default true
}
interface CanvasEdge { id: string; from: string; to: string; label?: string; async?: boolean }

/** Decorative dashed region / AZ box behind nodes. Top-left corner and size, all % of canvas. */
interface CanvasGroup { id: string; label: string; x: number; y: number; w: number; h: number }

interface CanvasSimState { qps: number; failedNodeIds: string[]; partitioned: boolean }
interface NodeStatus { health: NodeHealth; utilization?: number; note?: string }
interface EdgeStatus { state: EdgeState; label?: string }
interface CanvasMetric {
  label: string;
  value: string;
  tone?: MetricTone;
  hint?: string;          // tooltip; the label gets a dotted underline
}

interface SimulationResult {
  nodes?: Record<string, Partial<NodeStatus>>;
  edges?: Record<string, Partial<EdgeStatus>>;
  metrics?: CanvasMetric[];
  events?: string[];
}
interface ResolvedSimulation {
  nodes: Record<string, NodeStatus>;
  edges: Record<string, EdgeStatus>;
  metrics: CanvasMetric[];
  events: string[];
}

interface ArchitectureCanvasControls {
  qps?: { min: number; max: number; initial: number; step?: number; unit?: string }; // unit default 'QPS'
  nodeFailure?: boolean;
  partition?: { label?: string; severs: string[] };   // edge ids
}

interface ArchitectureCanvasProps {
  title?: string;
  description?: ReactNode;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  controls?: ArchitectureCanvasControls;
  height?: number;                                     // px, default 360
  simulate?: (state: CanvasSimState) => SimulationResult;   // pure; module scope or memoized factory
  renderPanel?: (state: CanvasSimState, sim: ResolvedSimulation) => ReactNode;  // e.g. a Recharts chart
  groups?: CanvasGroup[];
  /** Chapter-owned controls under the built-in control bar (mode switches, Advanced drawer). */
  extraControls?: ReactNode;
  /** Controlled mode: pass both to drive qps / failures / partition from outside (failure presets). */
  state?: CanvasSimState;
  onStateChange?: (state: CanvasSimState) => void;
  /** Called after the built-in Reset resets canvas state; reset chapter-level params here. */
  onReset?: () => void;
}
```

### `<TradeoffMatrix />`

Filter by provider (and by `category` when options have 2+ categories), sort by any column, best numeric
value per column highlighted among visible rows, expandable `notes` rows.

```ts
type Provider = 'aws' | 'azure' | 'gcp' | 'oss';
type CriterionKind = 'text' | 'number' | 'boolean' | 'rating';  // rating = integer 1–5
type CellValue = string | number | boolean | null;               // null renders '—'

interface TradeoffCriterion {
  key: string;            // key into option.values
  label: string;
  kind?: CriterionKind;   // default 'text'
  unit?: string;
  higherIsBetter?: boolean; // number/rating; default true
  description?: string;   // header tooltip
}
interface TradeoffOption {
  id: string;
  name: string;
  provider: Provider;
  category?: string;
  values: Record<string, CellValue>;
  notes?: ReactNode;
}
interface TradeoffMatrixProps {
  title?: string;
  description?: ReactNode;
  criteria: TradeoffCriterion[];
  options: TradeoffOption[];
  defaultProviders?: Provider[];  // default all four
  footnote?: ReactNode;
}
```

### `<DesignDocCritique />`

Split pane: an RFC on the left, review comments on the right. The user clicks sentences; clicking a flaw
segment reveals its comment, clicking a plain segment counts as a miss. Toolbar: Hints (dotted underline
on flaws), Reveal all, Reset. Found/revealed state persists at `sdlab:critique:<storageKey ?? doc.title>`.

Write the doc so flawed sentences don't stand out: split surrounding prose into plain-string segments
of similar length so every sentence is an equally plausible click target.

```ts
type FlawSeverity = 'critical' | 'major' | 'minor';
type DocSegment = string | { text: string; flawId: string };
type DocBlock =
  | { type: 'p'; content: DocSegment[] }
  | { type: 'list'; items: DocSegment[][] }
  | { type: 'code'; code: string; flawId?: string };

interface DocSection { heading: string; blocks: DocBlock[] }
interface DesignDoc {
  title: string;
  author: string;
  status?: string;
  date?: string;
  reviewers?: string[];
  sections: DocSection[];
}
interface DesignFlaw {
  id: string;
  title: string;
  severity: FlawSeverity;
  category?: string;
  comment: ReactNode;     // the senior reviewer's comment
  fix?: ReactNode;        // collapsible "Suggested fix"
  reviewer?: string;      // default 'Staff reviewer'
}
interface DesignDocCritiqueProps {
  doc: DesignDoc;
  flaws: DesignFlaw[];
  storageKey?: string;
}
```

### `<ExerciseCard />`

One card per exercise; `kind` selects the variant. Answers persist at `sdlab:exercise:<id>`.
- `mcq`: multi-select automatically when more than one option is `correct`. Explanations show on submit.
- `estimate`: validated on every keystroke. The parser accepts `2.5M`, `40k`, `1e9`, `1,200`, `$12,442`,
  `2.97%` (k/m/b/g/t suffixes; `$`, `%`, commas, underscores and spaces are stripped).
  `tolerance` is a **multiplicative factor**, not a percentage (default 2): `ok` when
  `answer / tol ≤ value ≤ answer × tol`, `close` ("right ballpark") within `tol²`, otherwise `off`.
- `defend`: free text with word count, collapsible Staff rubric with self-assessment checkboxes (each
  line can contrast a mid-level answer with the Staff signal), and an optional collapsible model answer.

```ts
type Difficulty = 'warmup' | 'core' | 'staff';

interface ExerciseBase {
  id: string;             // globally unique; prefix with chapter id
  title: string;
  prompt: ReactNode;
  difficulty?: Difficulty;
}

interface McqOption { id: string; text: ReactNode; correct?: boolean; explanation?: ReactNode }
interface MultipleChoiceExercise extends ExerciseBase { kind: 'mcq'; options: McqOption[] }

interface EstimateInput {
  id: string;
  label: string;
  unit?: string;
  answer: number;
  tolerance?: number;     // multiplicative factor, default 2
  hint?: ReactNode;       // shown once the user's value is wrong
}
interface EstimationExercise extends ExerciseBase {
  kind: 'estimate';
  givens?: ReactNode[];
  inputs: EstimateInput[];
  solution?: ReactNode;
}

interface RubricItem {
  criterion: string;
  signal: ReactNode;      // what a Staff-level answer demonstrates
  midLevel?: ReactNode;   // typical mid-level answer, shown for contrast
  redFlag?: ReactNode;
}
interface DefendExercise extends ExerciseBase {
  kind: 'defend';
  rubric: RubricItem[];
  modelAnswer?: ReactNode;
  minWords?: number;      // default 80
}

type Exercise = MultipleChoiceExercise | EstimationExercise | DefendExercise;

interface ExerciseCardProps {
  exercise: Exercise;
  onComplete?: (exerciseId: string, passed: boolean) => void;
}
```

## UI building blocks (`src/components/ui/`)

```ts
// Section.tsx
function Section(props: { title: string; lede?: ReactNode; children: ReactNode }): JSX.Element;
function Prose(props: { children: ReactNode }): JSX.Element;

// Tabs.tsx: panels stay mounted (hidden when inactive) so simulator/exercise state survives
// tab switches. Active tab persists at sdlab:tab:<storageKey>.
interface TabDef { id: string; label: string; content: ReactNode }
function Tabs(props: { tabs: TabDef[]; storageKey: string }): JSX.Element;

// controls.tsx: compact labelled inputs for ArchitectureCanvas.extraControls
function Segmented<T extends string>(props: {
  label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void;
}): JSX.Element;
function Slider(props: {
  label: string; value: number; min: number; max: number; step?: number;
  format?: (v: number) => ReactNode; onChange: (v: number) => void;
  disabled?: boolean; disabledText?: string;   // e.g. 'LOCAL_QUORUM' when a mode overrides the value
}): JSX.Element;
function Toggle(props: { label: string; checked: boolean; onChange: (v: boolean) => void }): JSX.Element;
function SelectInput<T extends string>(props: {
  label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void;
}): JSX.Element;
```

## Persistence

Everything goes through `usePersistentState` in `src/lib/storage.ts`; never call `localStorage` directly.
Keys are prefixed `sdlab:`. Current keys: `progress:v1`, `critique:<key>`, `exercise:<id>`, `tab:<key>`, `sidebar:hidden`.
If you change a stored shape incompatibly, bump the key's version suffix rather than migrating.
