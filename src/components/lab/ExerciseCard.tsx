import { type ReactNode } from 'react';
import { Calculator, Check, CircleDot, RotateCcw, Shield, X } from 'lucide-react';
import { usePersistentState } from '@/lib/storage';
import { cn } from '@/lib/cn';

// ---------------------------------------------------------------------------
// Public types

export type Difficulty = 'warmup' | 'core' | 'staff';

interface ExerciseBase {
  /** Globally unique: answers persist in localStorage under `sdlab:exercise:<id>`. */
  id: string;
  title: string;
  prompt: ReactNode;
  difficulty?: Difficulty;
}

export interface McqOption {
  id: string;
  text: ReactNode;
  correct?: boolean;
  /** Shown after submitting, next to this option. */
  explanation?: ReactNode;
}

/** Scenario-based multiple choice. If more than one option is correct, it becomes multi-select. */
export interface MultipleChoiceExercise extends ExerciseBase {
  kind: 'mcq';
  options: McqOption[];
}

export interface EstimateInput {
  id: string;
  label: string;
  /** Unit the user should answer in, e.g. "MB/s". Shown beside the input. */
  unit?: string;
  answer: number;
  /** Accepted multiplicative error either side. Default 2 (i.e. answer/2 … answer×2). */
  tolerance?: number;
  hint?: ReactNode;
}

/** Back-of-the-envelope estimation, validated as you type. Accepts 2.5M, 40k, 1e9, 1,200. */
export interface EstimationExercise extends ExerciseBase {
  kind: 'estimate';
  /** Assumptions given to the user, rendered as a list. */
  givens?: ReactNode[];
  inputs: EstimateInput[];
  /** Worked solution, revealed on demand. */
  solution?: ReactNode;
}

export interface RubricItem {
  criterion: string;
  /** What a Staff-level answer demonstrates for this criterion. */
  signal: ReactNode;
  /** What a typical mid-level answer says, for contrast. */
  midLevel?: ReactNode;
  /** What a weak answer looks like. */
  redFlag?: ReactNode;
}

/** Free-form "defend your architecture" prompt, self-assessed against a rubric. */
export interface DefendExercise extends ExerciseBase {
  kind: 'defend';
  rubric: RubricItem[];
  modelAnswer?: ReactNode;
  /** Suggested minimum length before checking the rubric. Default 80. */
  minWords?: number;
}

export type Exercise = MultipleChoiceExercise | EstimationExercise | DefendExercise;

export interface ExerciseCardProps {
  exercise: Exercise;
  /** Fired when the user submits an MCQ, gets every estimate in range, or self-scores a defence. */
  onComplete?: (exerciseId: string, passed: boolean) => void;
}

// ---------------------------------------------------------------------------

const DIFFICULTY: Record<Difficulty, string> = {
  warmup: 'text-zinc-400 border-zinc-700',
  core: 'text-sky-300 border-sky-500/40',
  staff: 'text-violet-300 border-violet-500/40',
};

const KIND_META = {
  mcq: { icon: CircleDot, label: 'Scenario' },
  estimate: { icon: Calculator, label: 'Estimation' },
  defend: { icon: Shield, label: 'Defend your architecture' },
} as const;

export function ExerciseCard({ exercise, onComplete }: ExerciseCardProps) {
  const meta = KIND_META[exercise.kind];
  const Icon = meta.icon;

  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/40">
      <div className="border-b border-zinc-800 px-4 py-3">
        <div className="flex items-center gap-2 text-[11px] text-zinc-500">
          <Icon className="size-3.5" />
          <span>{meta.label}</span>
          {exercise.difficulty && (
            <span className={cn('rounded border px-1 py-px text-[10px]', DIFFICULTY[exercise.difficulty])}>
              {exercise.difficulty}
            </span>
          )}
        </div>
        <h3 className="mt-1 text-sm font-semibold text-zinc-100">{exercise.title}</h3>
        <div className="mt-2 text-sm leading-relaxed text-zinc-300">{exercise.prompt}</div>
      </div>
      <div className="px-4 py-3">
        {exercise.kind === 'mcq' && <Mcq exercise={exercise} onComplete={onComplete} />}
        {exercise.kind === 'estimate' && <Estimate exercise={exercise} onComplete={onComplete} />}
        {exercise.kind === 'defend' && <Defend exercise={exercise} onComplete={onComplete} />}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Multiple choice

function Mcq({
  exercise,
  onComplete,
}: {
  exercise: MultipleChoiceExercise;
  onComplete?: ExerciseCardProps['onComplete'];
}) {
  const [s, setS] = usePersistentState<{ selected: string[]; submitted: boolean }>(`exercise:${exercise.id}`, {
    selected: [],
    submitted: false,
  });
  const correctIds = exercise.options.filter((o) => o.correct).map((o) => o.id);
  const multi = correctIds.length > 1;
  const passed =
    s.selected.length === correctIds.length && correctIds.every((id) => s.selected.includes(id));

  const choose = (id: string) => {
    if (s.submitted) return;
    setS((prev) => ({
      ...prev,
      selected: multi
        ? prev.selected.includes(id)
          ? prev.selected.filter((x) => x !== id)
          : [...prev.selected, id]
        : [id],
    }));
  };

  const submit = () => {
    setS((prev) => ({ ...prev, submitted: true }));
    onComplete?.(exercise.id, passed);
  };

  return (
    <div className="space-y-2">
      {multi && <p className="text-[11px] text-zinc-500">Select all that apply.</p>}
      {exercise.options.map((o) => {
        const chosen = s.selected.includes(o.id);
        const showResult = s.submitted && (chosen || o.correct);
        return (
          <div key={o.id}>
            <button
              type="button"
              onClick={() => choose(o.id)}
              disabled={s.submitted}
              className={cn(
                'flex w-full items-start gap-2 rounded-md border px-3 py-2 text-left text-sm transition-colors',
                !s.submitted && (chosen ? 'border-sky-500/60 bg-sky-500/10' : 'border-zinc-800 hover:border-zinc-600'),
                s.submitted && o.correct && 'border-emerald-500/60 bg-emerald-500/10',
                s.submitted && chosen && !o.correct && 'border-rose-500/60 bg-rose-500/10',
                s.submitted && !chosen && !o.correct && 'border-zinc-800 opacity-60',
              )}
            >
              <span
                className={cn(
                  'mt-0.5 grid size-4 shrink-0 place-items-center border text-[10px]',
                  multi ? 'rounded-sm' : 'rounded-full',
                  chosen ? 'border-sky-400 bg-sky-400 text-zinc-950' : 'border-zinc-600',
                )}
              >
                {chosen && <Check className="size-3" strokeWidth={3} />}
              </span>
              <span className="flex-1 text-zinc-200">{o.text}</span>
              {showResult &&
                (o.correct ? (
                  <Check className="size-4 shrink-0 text-emerald-400" />
                ) : (
                  <X className="size-4 shrink-0 text-rose-400" />
                ))}
            </button>
            {showResult && o.explanation && (
              <p className="mt-1 ml-9 text-xs leading-relaxed text-zinc-400">{o.explanation}</p>
            )}
          </div>
        );
      })}
      <div className="flex items-center gap-3 pt-1">
        {!s.submitted ? (
          <PrimaryButton onClick={submit} disabled={s.selected.length === 0}>
            Submit
          </PrimaryButton>
        ) : (
          <>
            <span className={cn('text-xs font-medium', passed ? 'text-emerald-400' : 'text-rose-400')}>
              {passed ? 'Correct.' : 'Not quite. Read the explanations above.'}
            </span>
            <ResetButton onClick={() => setS({ selected: [], submitted: false })} />
          </>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Estimation

type Verdict = { status: 'empty' | 'invalid' | 'ok' | 'close' | 'off'; ratio?: number; parsed?: number };

function Estimate({
  exercise,
  onComplete,
}: {
  exercise: EstimationExercise;
  onComplete?: ExerciseCardProps['onComplete'];
}) {
  const [s, setS] = usePersistentState<{ values: Record<string, string>; showSolution: boolean }>(
    `exercise:${exercise.id}`,
    { values: {}, showSolution: false },
  );

  const verdicts = Object.fromEntries(
    exercise.inputs.map((input) => [input.id, judge(s.values[input.id] ?? '', input)]),
  ) as Record<string, Verdict>;
  const allOk = exercise.inputs.every((i) => verdicts[i.id].status === 'ok');

  const setValue = (id: string, raw: string) => {
    setS((prev) => ({ ...prev, values: { ...prev.values, [id]: raw } }));
    const nextAllOk = exercise.inputs.every(
      (i) => judge(i.id === id ? raw : (s.values[i.id] ?? ''), i).status === 'ok',
    );
    if (nextAllOk && !allOk) onComplete?.(exercise.id, true);
  };

  return (
    <div className="space-y-3">
      {exercise.givens && exercise.givens.length > 0 && (
        <ul className="space-y-0.5 rounded-md bg-zinc-950/60 px-3 py-2 font-mono text-xs text-zinc-400">
          {exercise.givens.map((g, i) => (
            <li key={i}>· {g}</li>
          ))}
        </ul>
      )}

      {exercise.inputs.map((input) => {
        const v = verdicts[input.id];
        const tol = input.tolerance ?? 2;
        return (
          <div key={input.id}>
            <label className="flex flex-wrap items-center gap-3 text-sm">
              <span className="min-w-48 flex-1 text-zinc-300">{input.label}</span>
              <span className="flex items-center gap-2">
                <input
                  type="text"
                  inputMode="decimal"
                  value={s.values[input.id] ?? ''}
                  onChange={(e) => setValue(input.id, e.target.value)}
                  placeholder="e.g. 2.5M"
                  className={cn(
                    'w-32 rounded border bg-zinc-950 px-2 py-1 text-right font-mono text-sm text-zinc-100 outline-none placeholder:text-zinc-700',
                    v.status === 'ok' && 'border-emerald-500/70',
                    v.status === 'close' && 'border-amber-500/70',
                    (v.status === 'off' || v.status === 'invalid') && 'border-rose-500/70',
                    v.status === 'empty' && 'border-zinc-700 focus:border-sky-500',
                  )}
                />
                <span className="w-16 text-xs text-zinc-500">{input.unit}</span>
              </span>
            </label>
            <p className="mt-1 text-right text-[11px] text-zinc-500">
              {v.status === 'invalid' && <span className="text-rose-400">Can't parse that number</span>}
              {v.parsed !== undefined && v.ratio !== undefined && (
                <>
                  <span className="font-mono">= {formatNumber(v.parsed)}</span>
                  {' · '}
                  {v.status === 'ok' && <span className="text-emerald-400">within {tol}× of reference</span>}
                  {v.status === 'close' && (
                    <span className="text-amber-400">
                      {v.ratio > 1 ? 'high' : 'low'} by {formatRatio(v.ratio)}, right ballpark
                    </span>
                  )}
                  {v.status === 'off' && (
                    <span className="text-rose-400">
                      too {v.ratio > 1 ? 'high' : 'low'} by {formatRatio(v.ratio)}
                    </span>
                  )}
                </>
              )}
            </p>
            {input.hint && v.status !== 'ok' && v.status !== 'empty' && (
              <p className="mt-0.5 text-right text-[11px] text-zinc-500">Hint: {input.hint}</p>
            )}
          </div>
        );
      })}

      <div className="flex items-center gap-3 border-t border-zinc-800 pt-3">
        {allOk && <span className="text-xs font-medium text-emerald-400">All estimates in range.</span>}
        {exercise.solution && (
          <button
            type="button"
            onClick={() => setS((prev) => ({ ...prev, showSolution: !prev.showSolution }))}
            className="text-xs text-zinc-400 hover:text-zinc-100"
          >
            {s.showSolution ? 'Hide' : 'Show'} worked solution
          </button>
        )}
        <span className="ml-auto">
          <ResetButton onClick={() => setS({ values: {}, showSolution: false })} />
        </span>
      </div>
      {s.showSolution && exercise.solution && (
        <div className="rounded-md bg-zinc-950/60 px-3 py-2 text-xs leading-relaxed text-zinc-300">
          {exercise.solution}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Defend your architecture

function Defend({
  exercise,
  onComplete,
}: {
  exercise: DefendExercise;
  onComplete?: ExerciseCardProps['onComplete'];
}) {
  const [s, setS] = usePersistentState<{ text: string; covered: string[] }>(`exercise:${exercise.id}`, {
    text: '',
    covered: [],
  });
  const minWords = exercise.minWords ?? 80;
  const words = s.text.trim() ? s.text.trim().split(/\s+/).length : 0;
  const ready = words >= minWords;

  const toggle = (criterion: string) => {
    const covered = s.covered.includes(criterion)
      ? s.covered.filter((c) => c !== criterion)
      : [...s.covered, criterion];
    setS((prev) => ({ ...prev, covered }));
    if (covered.length === exercise.rubric.length) onComplete?.(exercise.id, true);
  };

  return (
    <div className="space-y-3">
      <textarea
        value={s.text}
        onChange={(e) => setS((prev) => ({ ...prev, text: e.target.value }))}
        rows={8}
        placeholder="State your design, the trade-offs you're accepting, and what you'd monitor…"
        className="w-full resize-y rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm leading-relaxed text-zinc-200 outline-none placeholder:text-zinc-600 focus:border-sky-500"
      />
      <p className="text-right font-mono text-[11px] text-zinc-500">
        <span className={ready ? 'text-emerald-400' : undefined}>{words}</span> / {minWords} words
      </p>

      <details className="group rounded-md border border-zinc-800">
        <summary className="flex cursor-pointer items-center gap-2 px-3 py-2 text-xs text-zinc-300 select-none hover:text-zinc-100">
          Staff-level rubric
          <span className="font-mono text-zinc-500">
            {s.covered.length}/{exercise.rubric.length} covered
          </span>
          {!ready && <span className="text-zinc-600">· write your answer first</span>}
        </summary>
        <ul className="divide-y divide-zinc-800 border-t border-zinc-800">
          {exercise.rubric.map((r) => {
            const on = s.covered.includes(r.criterion);
            return (
              <li key={r.criterion} className="flex gap-3 px-3 py-2 text-xs">
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() => toggle(r.criterion)}
                  aria-label={`I covered: ${r.criterion}`}
                  className="mt-0.5 accent-emerald-500"
                />
                <div className="space-y-1">
                  <p className="font-medium text-zinc-100">{r.criterion}</p>
                  {r.midLevel && (
                    <p className="leading-relaxed text-zinc-500">
                      <span className="text-zinc-400">Mid-level: </span>
                      {r.midLevel}
                    </p>
                  )}
                  <p className="leading-relaxed text-zinc-400">
                    <span className="text-emerald-400/80">Staff signal: </span>
                    {r.signal}
                  </p>
                  {r.redFlag && (
                    <p className="leading-relaxed text-zinc-500">
                      <span className="text-rose-400/80">Red flag: </span>
                      {r.redFlag}
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </details>

      {exercise.modelAnswer && (
        <details className="rounded-md border border-zinc-800">
          <summary className="cursor-pointer px-3 py-2 text-xs text-zinc-300 select-none hover:text-zinc-100">
            Model answer
          </summary>
          <div className="border-t border-zinc-800 px-3 py-2 text-xs leading-relaxed text-zinc-300">
            {exercise.modelAnswer}
          </div>
        </details>
      )}

      <div className="flex justify-end">
        <ResetButton onClick={() => setS({ text: '', covered: [] })} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shared bits

function PrimaryButton({
  children,
  onClick,
  disabled,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="rounded-md bg-sky-600 px-3 py-1 text-xs font-medium text-white transition-colors hover:bg-sky-500 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
    >
      {children}
    </button>
  );
}

function ResetButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-200">
      <RotateCcw className="size-3" /> Reset
    </button>
  );
}

const SUFFIX: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9, g: 1e9, t: 1e12 };

/** Parses "2.5M", "40k", "1e9", "1,200", "3 B", "$12k", "2.97%". Returns null if unparseable. */
export function parseQuantity(raw: string): number | null {
  const cleaned = raw.replace(/[,_\s$%]/g, '').toLowerCase();
  const match = /^(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)([kmbgt])?$/.exec(cleaned);
  if (!match) return null;
  const n = Number(match[1]) * (match[2] ? SUFFIX[match[2]] : 1);
  return Number.isFinite(n) ? n : null;
}

function judge(raw: string, input: EstimateInput): Verdict {
  if (!raw.trim()) return { status: 'empty' };
  const parsed = parseQuantity(raw);
  if (parsed === null || parsed <= 0) return { status: 'invalid' };
  const tol = input.tolerance ?? 2;
  const ratio = parsed / input.answer;
  const spread = Math.max(ratio, 1 / ratio);
  if (spread <= tol) return { status: 'ok', ratio, parsed };
  if (spread <= tol * tol) return { status: 'close', ratio, parsed };
  return { status: 'off', ratio, parsed };
}

function formatRatio(ratio: number): string {
  const r = Math.max(ratio, 1 / ratio);
  return `${r < 10 ? r.toFixed(1) : Math.round(r)}×`;
}

function formatNumber(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1e12) return `${+(n / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${+(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${+(n / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${+(n / 1e3).toFixed(2)}k`;
  return `${+n.toFixed(3)}`;
}
