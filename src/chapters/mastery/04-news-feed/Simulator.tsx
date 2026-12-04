import { useCallback, useMemo, useState, type ReactNode } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Zap } from 'lucide-react';
import { ArchitectureCanvas, type CanvasSimState } from '@/components/lab';
import { Segmented, Slider, Toggle } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import {
  CAND_STEPS,
  DEFAULT_PARAMS,
  FMAX_STEPS,
  INITIAL_CANVAS,
  K,
  K_STEPS,
  MERGE_STEPS,
  PERWORKER_STEPS,
  PRESETS,
  QPS_CONTROL,
  READ_STEPS,
  STORE_STEPS,
  T_STEPS,
  USER_STEPS,
  WORKER_STEPS,
  burstDrain,
  edgesFor,
  fmtFollowers,
  fmtRate,
  fmtS,
  makeModel,
  nodesFor,
  thresholdFrontier,
  toResult,
  type Entry,
  type FailurePreset,
  type Mode,
  type Model,
  type SimParams,
} from './sim';

const CONTROLS = { qps: { ...QPS_CONTROL, unit: 'posts/s' }, nodeFailure: true };
const EDGES = edgesFor();

const stepIndex = (steps: readonly number[], v: number) => {
  const i = steps.indexOf(v);
  return i >= 0 ? i : 0;
};

export function Simulator() {
  const [params, setParams] = useState<SimParams>(DEFAULT_PARAMS);
  const [canvas, setCanvas] = useState<CanvasSimState>(INITIAL_CANVAS);
  const [activePreset, setActivePreset] = useState<string | null>(null);

  const set = <Key extends keyof SimParams>(key: Key, value: SimParams[Key]) => {
    setParams((p) => ({ ...p, [key]: value }));
    setActivePreset(null);
  };

  const applyPreset = (preset: FailurePreset) => {
    setParams({ ...DEFAULT_PARAMS, ...preset.params });
    setCanvas(preset.state);
    setActivePreset(preset.id);
  };

  const model = useMemo(() => makeModel(params), [params]);
  const simulate = useCallback((s: CanvasSimState) => toResult(model(s)), [model]);
  const current = model(canvas);
  const nodes = useMemo(() => nodesFor(current), [current]);
  const panel = useCallback((s: CanvasSimState) => <Panel m={model(s)} state={s} />, [model]);

  const p = params;
  const tDisabledText = p.mode === 'push' ? 'n/a (push)' : p.mode === 'pull' ? 'n/a (pull)' : undefined;

  return (
    <div className="space-y-3">
      <div>
        <p className="mb-2 flex items-center gap-1.5 text-xs text-zinc-400">
          <Zap className="size-3.5 text-amber-400" /> Failure presets
        </p>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {PRESETS.map((pr) => (
            <button
              key={pr.id}
              type="button"
              onClick={() => applyPreset(pr)}
              aria-pressed={activePreset === pr.id}
              className={cn(
                'rounded-md border px-3 py-2 text-left transition-colors',
                activePreset === pr.id
                  ? 'border-amber-500/60 bg-amber-500/10'
                  : 'border-zinc-800 bg-zinc-900/40 hover:border-zinc-600',
              )}
            >
              <span className="block text-xs font-medium text-zinc-100">{pr.label}</span>
              <span className="mt-0.5 block text-[11px] leading-snug text-zinc-500">{pr.blurb}</span>
            </button>
          ))}
        </div>
      </div>

      <ArchitectureCanvas
        title="Fan-out Lab"
        description={
          <>
            Publish path: authors → post service → fan-out queue → workers → timeline cache (follower lists from the
            social graph). Read path: readers → feed service → timeline cache + post store + graph → ranker. Followers
            per account follow a truncated Pareto; every account posts at the same average rate (real celebrities post
            more, which makes push worse than shown); timelines hold post ids ordered by time, ranked at read; a page is
            20 posts. Click Post store, Fan-out workers, Social graph, Timeline cache or Ranker to fail it.
          </>
        }
        nodes={nodes}
        edges={EDGES}
        height={440}
        controls={CONTROLS}
        simulate={simulate}
        state={canvas}
        onStateChange={(s) => {
          setCanvas(s);
          setActivePreset(null);
        }}
        onReset={() => {
          setParams(DEFAULT_PARAMS);
          setActivePreset(null);
        }}
        extraControls={
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <Segmented<Mode>
                label="Fan-out mode"
                value={p.mode}
                onChange={(v) => set('mode', v)}
                options={[
                  { value: 'push', label: 'Push' },
                  { value: 'pull', label: 'Pull' },
                  { value: 'hybrid', label: 'Hybrid' },
                ]}
              />
              <Slider
                label="Celebrity threshold T"
                value={stepIndex(T_STEPS, p.threshold)}
                min={0}
                max={T_STEPS.length - 1}
                onChange={(i) => set('threshold', T_STEPS[i])}
                format={(i) => `${fmtFollowers(T_STEPS[i])} followers`}
                disabled={p.mode !== 'hybrid'}
                disabledText={tDisabledText}
              />
              <Slider
                label="Fan-out workers"
                value={stepIndex(WORKER_STEPS, p.workers)}
                min={0}
                max={WORKER_STEPS.length - 1}
                onChange={(i) => set('workers', WORKER_STEPS[i])}
                format={(i) => String(WORKER_STEPS[i])}
              />
              <Toggle label="Largest account posts now" checked={p.megaPost} onChange={(v) => set('megaPost', v)} />
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-2 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
                <Group label="Population and graph">
                  <Slider
                    label="Users U (MAU)"
                    value={stepIndex(USER_STEPS, p.users)}
                    min={0}
                    max={USER_STEPS.length - 1}
                    onChange={(i) => set('users', USER_STEPS[i])}
                    format={(i) => fmtRate(USER_STEPS[i])}
                  />
                  <Slider
                    label="Active fraction a"
                    value={p.activeFrac}
                    min={0.05}
                    max={1}
                    step={0.05}
                    onChange={(v) => set('activeFrac', Math.round(v * 100) / 100)}
                    format={(v) => v.toFixed(2)}
                  />
                  <Toggle label="Cache active users only" checked={p.activeOnly} onChange={(v) => set('activeOnly', v)} />
                  <Slider
                    label="Mean follows m"
                    value={p.follows}
                    min={20}
                    max={1000}
                    step={10}
                    onChange={(v) => set('follows', v)}
                  />
                  <Slider
                    label="Follower skew α"
                    value={p.alpha}
                    min={1.05}
                    max={2.5}
                    step={0.05}
                    onChange={(v) => set('alpha', Math.round(v * 100) / 100)}
                    format={(v) => v.toFixed(2)}
                  />
                  <Slider
                    label="Largest account F_max"
                    value={stepIndex(FMAX_STEPS, p.fMax)}
                    min={0}
                    max={FMAX_STEPS.length - 1}
                    onChange={(i) => set('fMax', FMAX_STEPS[i])}
                    format={(i) => fmtFollowers(FMAX_STEPS[i])}
                  />
                </Group>
                <Group label="Timeline cache">
                  <Slider
                    label="Timeline length K"
                    value={stepIndex(K_STEPS, p.timelineLen)}
                    min={0}
                    max={K_STEPS.length - 1}
                    onChange={(i) => set('timelineLen', K_STEPS[i])}
                    format={(i) => String(K_STEPS[i])}
                  />
                  <Segmented<Entry>
                    label="Timeline entry"
                    value={p.entry}
                    onChange={(v) => set('entry', v)}
                    options={[
                      { value: 'ids', label: 'IDs only' },
                      { value: 'hydrated', label: 'Hydrated' },
                    ]}
                  />
                </Group>
                <Group label="Fan-out pipeline">
                  <Toggle label="Separate lane for large fan-outs" checked={p.lane} onChange={(v) => set('lane', v)} />
                  <Slider
                    label="Writes/s per worker"
                    value={stepIndex(PERWORKER_STEPS, p.perWorker)}
                    min={0}
                    max={PERWORKER_STEPS.length - 1}
                    onChange={(i) => set('perWorker', PERWORKER_STEPS[i])}
                    format={(i) => fmtRate(PERWORKER_STEPS[i])}
                  />
                </Group>
                <Group label="Read path">
                  <Slider
                    label="Feed reads/s R"
                    value={stepIndex(READ_STEPS, p.reads)}
                    min={0}
                    max={READ_STEPS.length - 1}
                    onChange={(i) => set('reads', READ_STEPS[i])}
                    format={(i) => fmtRate(READ_STEPS[i])}
                  />
                  <Slider
                    label="Post-store capacity S"
                    value={stepIndex(STORE_STEPS, p.storeCap)}
                    min={0}
                    max={STORE_STEPS.length - 1}
                    onChange={(i) => set('storeCap', STORE_STEPS[i])}
                    format={(i) => `${fmtRate(STORE_STEPS[i])} item reads/s`}
                  />
                  <Slider
                    label="Cold-read fraction c"
                    value={p.coldPct}
                    min={0}
                    max={20}
                    step={0.5}
                    onChange={(v) => set('coldPct', v)}
                    format={(v) => `${v.toFixed(1)}%`}
                  />
                  <Slider
                    label="Merge cap"
                    value={stepIndex(MERGE_STEPS, p.mergeCap)}
                    min={0}
                    max={MERGE_STEPS.length - 1}
                    onChange={(i) => set('mergeCap', MERGE_STEPS[i])}
                    format={(i) => `${MERGE_STEPS[i]} sources`}
                  />
                  <Slider
                    label="Ranking candidates C"
                    value={stepIndex(CAND_STEPS, p.candidates)}
                    min={0}
                    max={CAND_STEPS.length - 1}
                    onChange={(i) => set('candidates', CAND_STEPS[i])}
                    format={(i) => String(CAND_STEPS[i])}
                  />
                </Group>
              </div>
            </details>
          </div>
        }
        renderPanel={panel}
      />
    </div>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="mb-1 text-[11px] text-zinc-500">{label}</p>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Panel: threshold frontier + burst drain (spec §2.7)

const SKY = '#38bdf8';
const ROSE = '#fb7185';
const EMERALD = '#34d399';
const AMBER = '#fbbf24';
const GRID = '#27272a';
const AXIS = '#52525b';
const TOOLTIP = { background: '#09090b', border: '1px solid #27272a', fontSize: 11 };

function Panel({ m, state }: { m: Model; state: CanvasSimState }) {
  const p = m.params;
  const frontier = useMemo(() => thresholdFrontier(p, state), [p, state]);
  const drain = useMemo(() => burstDrain(m), [m]);
  const maxT = Math.max(2_000, p.fMax);
  const slo = 5;

  return (
    <div className="space-y-3">
      <div className="grid gap-3 lg:grid-cols-2">
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <p className="text-[11px] font-medium text-zinc-300">
            Threshold frontier: fan-out writes vs read p99
            {p.mode !== 'hybrid' && <span className="text-zinc-500"> (if you switched to hybrid)</span>}
          </p>
          <Legend
            items={[
              { cls: 'bg-sky-400', label: 'fan-out writes/s' },
              { cls: 'bg-rose-400', label: 'read p99 (ms, ≤1,000)' },
              { cls: 'border-t border-dashed border-amber-400 h-0', label: 'current T' },
            ]}
          />
          <div className="h-44">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={frontier} margin={{ top: 6, right: 0, bottom: 0, left: -4 }}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis
                  dataKey="T"
                  type="number"
                  scale="log"
                  domain={[1000, maxT]}
                  allowDataOverflow
                  stroke={AXIS}
                  fontSize={10}
                  tickFormatter={(v: number) => fmtFollowers(v)}
                  ticks={[1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9].filter((t) => t <= maxT)}
                />
                <YAxis yAxisId="l" stroke={AXIS} fontSize={10} tickFormatter={(v: number) => fmtRate(v)} />
                <YAxis yAxisId="r" orientation="right" domain={[0, 1000]} stroke={AXIS} fontSize={10} />
                <Tooltip
                  contentStyle={TOOLTIP}
                  labelFormatter={(v) => `T = ${fmtFollowers(Number(v))} followers`}
                  formatter={(v, name) =>
                    name === 'writes'
                      ? [`${fmtRate(Number(v))}/s`, 'fan-out writes']
                      : [Number(v) >= 1000 ? '≥1 s' : `${Math.round(Number(v))} ms`, 'read p99']
                  }
                />
                {p.mode === 'hybrid' && (
                  <ReferenceLine yAxisId="l" x={p.threshold} stroke={AMBER} strokeDasharray="4 3" />
                )}
                <Line yAxisId="l" dataKey="writes" stroke={SKY} dot={false} strokeWidth={1.5} isAnimationActive={false} />
                <Line yAxisId="r" dataKey="p99" stroke={ROSE} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="text-[10px] text-zinc-600">x: celebrity threshold T, log scale (1k → F_max)</p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <p className="text-[11px] font-medium text-zinc-300">
            Burst drain: normal-post lag after the largest account posts
            {drain.hypothetical && <span className="text-zinc-500"> (if this account were pushed)</span>}
            {drain.neverDrains && <span className="text-rose-300"> (never drains)</span>}
          </p>
          <Legend
            items={[
              { cls: 'bg-sky-400', label: 'one FIFO queue' },
              { cls: 'bg-emerald-400', label: 'separate lane' },
              { cls: 'border-t border-dashed border-amber-400 h-0', label: `${slo} s freshness SLO` },
            ]}
          />
          <div className="h-44">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={drain.points} margin={{ top: 6, right: 0, bottom: 0, left: -12 }}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis
                  dataKey="t"
                  type="number"
                  domain={[0, 'dataMax']}
                  stroke={AXIS}
                  fontSize={10}
                  tickFormatter={(v: number) => `${Math.round(v)}`}
                />
                <YAxis stroke={AXIS} fontSize={10} domain={[0, 'auto']} tickFormatter={(v: number) => `${Math.round(v)}`} />
                <Tooltip
                  contentStyle={TOOLTIP}
                  labelFormatter={(v) => `${Number(v).toFixed(0)} s after the post`}
                  formatter={(v, name) => [fmtS(Number(v)), name === 'fifo' ? 'FIFO lag' : 'lane lag']}
                />
                <ReferenceLine y={slo} stroke={AMBER} strokeDasharray="4 3" />
                <Line dataKey="fifo" stroke={SKY} dot={false} strokeWidth={1.5} isAnimationActive={false} />
                <Line dataKey="lane" stroke={EMERALD} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="text-[10px] text-zinc-600">x: seconds after the post · y: lag p99 of a normal post (s)</p>
        </div>
      </div>

      <p className="text-[11px] leading-relaxed text-zinc-500">
        Indicative constants; verify against current docs. Page {K.PAGE} posts; {fmtRate(K.FANOUT_PAGE)} follower ids per
        fan-out job; {K.REPLICAS} cache replicas; {K.ID_ENTRY_B} B per id entry, {K.HYDRATED_ENTRY_B.toLocaleString()} B
        hydrated; RAM ≈ ${K.RAM_USD_GB_MO}/GB-month. Cache fetch {K.MU_CACHE_MS} ms, store read {K.MU_STORE_MS} ms mean,
        p99 ≈ μ·(ln k + {K.P99_ADD}) for the slowest of k calls, store utilisation clamped at {K.RHO_CAP}. Read p99 sums
        stage p99s, so it is conservative. The lane is strict priority for normal posts; real fair queues land between
        the two lines. Caps: lag &gt;1 h, read &gt;5 s, memory &gt;100 PB. Closed-form and deterministic.
      </p>
    </div>
  );
}

function Legend({ items }: { items: { cls: string; label: string }[] }) {
  return (
    <p className="mb-1 flex flex-wrap gap-3 text-[10px] text-zinc-500">
      {items.map((i) => (
        <span key={i.label} className="flex items-center gap-1">
          <span className={cn('inline-block w-3', i.cls.includes('border') ? i.cls : `h-0.5 ${i.cls}`)} /> {i.label}
        </span>
      ))}
    </p>
  );
}
