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
import { Compass, Zap } from 'lucide-react';
import {
  ArchitectureCanvas,
  type CanvasSimState,
  type MetricTone,
  type ResolvedSimulation,
} from '@/components/lab';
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
  fmtCount,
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

// ---------------------------------------------------------------------------
// Reusable inline/readout term tooltip

export interface HintTermProps {
  term: ReactNode;
  hint: string;
  as?: 'dt' | 'span';
  className?: string;
}

export function HintTerm({ term, hint, as = 'span', className }: HintTermProps) {
  const trigger = (
    <span
      tabIndex={0}
      title={hint}
      className={cn(
        'group relative inline-flex cursor-help items-center border-b border-dotted border-zinc-500/80 text-inherit outline-none focus-visible:border-sky-400 focus-visible:text-sky-200',
        className,
      )}
    >
      <span>{term}</span>
      <span
        role="tooltip"
        className="pointer-events-none invisible absolute bottom-full left-0 z-30 mb-1.5 w-60 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-left font-sans text-[11px] font-normal leading-snug text-zinc-200 opacity-0 transition-opacity group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100"
      >
        {hint}
      </span>
    </span>
  );

  if (as === 'dt') {
    return <dt className="text-[11px] font-medium text-zinc-400">{trigger}</dt>;
  }
  return trigger;
}

function ControlField({ hint, children }: { hint: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      {children}
      <p className="max-w-[260px] text-[10px] leading-snug text-zinc-500">{hint}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------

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
  const panel = useCallback(
    (s: CanvasSimState, sim: ResolvedSimulation) => <Panel m={model(s)} state={s} sim={sim} />,
    [model],
  );

  const p = params;
  const tDisabledText = p.mode === 'push' ? 'n/a (push)' : p.mode === 'pull' ? 'n/a (pull)' : undefined;

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-sky-500/25 bg-sky-500/5 px-3 py-2.5 text-xs">
        <p className="mb-1.5 flex items-center gap-1.5 font-medium text-sky-300">
          <Compass className="size-3.5 opacity-80" /> Try this in 60 seconds
        </p>
        <ol className="space-y-1 text-[11px] leading-relaxed text-zinc-300">
          <li>
            <span className="mr-1.5 font-mono tabular-nums text-sky-400">1.</span>
            Switch to <strong>Push</strong> and toggle <strong>Largest account posts now</strong> — watch normal-post
            fan-out lag spike past <span className="font-mono tabular-nums text-zinc-100">60 s</span> from head-of-line
            blocking, then turn on <strong>Separate lane</strong> in Advanced.
          </li>
          <li>
            <span className="mr-1.5 font-mono tabular-nums text-sky-400">2.</span>
            Switch to <strong>Hybrid</strong> and sweep <strong>Celebrity threshold T</strong> from{' '}
            <span className="font-mono tabular-nums text-zinc-100">1k</span> to{' '}
            <span className="font-mono tabular-nums text-zinc-100">100M</span> — watch fan-out writes/s fall and read
            p99 climb along the threshold frontier chart below.
          </li>
          <li>
            <span className="mr-1.5 font-mono tabular-nums text-sky-400">3.</span>
            Open <strong>Advanced</strong>, flip <strong>Timeline entry</strong> to <strong>Hydrated</strong>, and turn
            off <strong>Cache active users only</strong> — watch RAM jump past{' '}
            <span className="font-mono tabular-nums text-zinc-100">1,000 TB</span> and deleted-post exposure turn
            non-zero.
          </li>
        </ol>
      </div>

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
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-start gap-x-6 gap-y-2.5">
              <ControlField hint="When feeds are assembled: write time (Push), read time (Pull), or split by follower count (Hybrid).">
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
              </ControlField>
              <ControlField hint="Accounts above T followers are pulled on read instead of pushed. Lower T cuts writes but raises read fan-in.">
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
              </ControlField>
              <ControlField hint="Consumers writing post IDs into timeline caches. If demand beats total capacity, backlog grows forever.">
                <Slider
                  label="Fan-out workers"
                  value={stepIndex(WORKER_STEPS, p.workers)}
                  min={0}
                  max={WORKER_STEPS.length - 1}
                  onChange={(i) => set('workers', WORKER_STEPS[i])}
                  format={(i) => String(WORKER_STEPS[i])}
                />
              </ControlField>
              <ControlField hint="Simulates one mega-post from your biggest account (F_max) entering the fan-out queue right now.">
                <Toggle label="Largest account posts now" checked={p.megaPost} onChange={(v) => set('megaPost', v)} />
              </ControlField>
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-3 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2.5">
                <Group label="Population and graph">
                  <ControlField hint="Total registered monthly accounts; scales cached timeline count and celebrity head size.">
                    <Slider
                      label="Users U (MAU)"
                      value={stepIndex(USER_STEPS, p.users)}
                      min={0}
                      max={USER_STEPS.length - 1}
                      onChange={(i) => set('users', USER_STEPS[i])}
                      format={(i) => fmtRate(USER_STEPS[i])}
                    />
                  </ControlField>
                  <ControlField hint="Share of users who opened the app recently (e.g. last 30 days) and actively read feeds.">
                    <Slider
                      label="Active fraction a"
                      value={p.activeFrac}
                      min={0.05}
                      max={1}
                      step={0.05}
                      onChange={(v) => set('activeFrac', Math.round(v * 100) / 100)}
                      format={(v) => v.toFixed(2)}
                    />
                  </ControlField>
                  <ControlField hint="Skip caching timelines for dormant users; saves RAM at the cost of a rebuild if they return.">
                    <Toggle label="Cache active users only" checked={p.activeOnly} onChange={(v) => set('activeOnly', v)} />
                  </ControlField>
                  <ControlField hint="Average accounts followed per user (= average followers). Scales both push writes and pull fan-in.">
                    <Slider
                      label="Mean follows m"
                      value={p.follows}
                      min={20}
                      max={1000}
                      step={10}
                      onChange={(v) => set('follows', v)}
                    />
                  </ControlField>
                  <ControlField hint="Pareto tail skew: lower α (near 1.05) concentrates more total follows onto the top celebrities.">
                    <Slider
                      label="Follower skew α"
                      value={p.alpha}
                      min={1.05}
                      max={2.5}
                      step={0.05}
                      onChange={(v) => set('alpha', Math.round(v * 100) / 100)}
                      format={(v) => v.toFixed(2)}
                    />
                  </ControlField>
                  <ControlField hint="Followers on the single largest account; sets worst-case burst size if pushed or hot-key QPS if pulled.">
                    <Slider
                      label="Largest account F_max"
                      value={stepIndex(FMAX_STEPS, p.fMax)}
                      min={0}
                      max={FMAX_STEPS.length - 1}
                      onChange={(i) => set('fMax', FMAX_STEPS[i])}
                      format={(i) => fmtFollowers(FMAX_STEPS[i])}
                    />
                  </ControlField>
                </Group>
                <Group label="Timeline cache">
                  <ControlField hint="Max recent posts retained in each cached timeline before older entries are trimmed on write.">
                    <Slider
                      label="Timeline length K"
                      value={stepIndex(K_STEPS, p.timelineLen)}
                      min={0}
                      max={K_STEPS.length - 1}
                      onChange={(i) => set('timelineLen', K_STEPS[i])}
                      format={(i) => String(K_STEPS[i])}
                    />
                  </ControlField>
                  <ControlField hint="IDs only (64 B) hydrates bodies on read; Hydrated (1,064 B) copies full post text into every cache.">
                    <Segmented<Entry>
                      label="Timeline entry"
                      value={p.entry}
                      onChange={(v) => set('entry', v)}
                      options={[
                        { value: 'ids', label: 'IDs only' },
                        { value: 'hydrated', label: 'Hydrated' },
                      ]}
                    />
                  </ControlField>
                </Group>
                <Group label="Fan-out pipeline">
                  <ControlField hint="Routes mega-posts to a separate lane using spare capacity so normal posts avoid head-of-line blocking.">
                    <Toggle label="Separate lane for large fan-outs" checked={p.lane} onChange={(v) => set('lane', v)} />
                  </ControlField>
                  <ControlField hint="Timeline cache inserts one worker sustains per second (I/O-bound on pipelined Redis/Valkey writes).">
                    <Slider
                      label="Writes/s per worker"
                      value={stepIndex(PERWORKER_STEPS, p.perWorker)}
                      min={0}
                      max={PERWORKER_STEPS.length - 1}
                      onChange={(i) => set('perWorker', PERWORKER_STEPS[i])}
                      format={(i) => fmtRate(PERWORKER_STEPS[i])}
                    />
                  </ControlField>
                </Group>
                <Group label="Read path">
                  <ControlField hint="Home-feed loads per second across all readers; drives celebrity pulls, hydration, and cold rebuilds.">
                    <Slider
                      label="Feed reads/s R"
                      value={stepIndex(READ_STEPS, p.reads)}
                      min={0}
                      max={READ_STEPS.length - 1}
                      onChange={(i) => set('reads', READ_STEPS[i])}
                      format={(i) => fmtRate(READ_STEPS[i])}
                    />
                  </ControlField>
                  <ControlField hint="Maximum item reads/s the post store sustains before queueing latency hits saturation (>1 s).">
                    <Slider
                      label="Post-store capacity S"
                      value={stepIndex(STORE_STEPS, p.storeCap)}
                      min={0}
                      max={STORE_STEPS.length - 1}
                      onChange={(i) => set('storeCap', STORE_STEPS[i])}
                      format={(i) => `${fmtRate(STORE_STEPS[i])} item reads/s`}
                    />
                  </ControlField>
                  <ControlField hint="Share of reads missing the timeline cache (returning users or evictions) that trigger a full pull rebuild.">
                    <Slider
                      label="Cold-read fraction c"
                      value={p.coldPct}
                      min={0}
                      max={20}
                      step={0.5}
                      onChange={(v) => set('coldPct', v)}
                      format={(v) => `${v.toFixed(1)}%`}
                    />
                  </ControlField>
                  <ControlField hint="Hard limit on followees merged per read. Bounds p99 latency, but silently drops accounts beyond the cap.">
                    <Slider
                      label="Merge cap"
                      value={stepIndex(MERGE_STEPS, p.mergeCap)}
                      min={0}
                      max={MERGE_STEPS.length - 1}
                      onChange={(i) => set('mergeCap', MERGE_STEPS[i])}
                      format={(i) => `${MERGE_STEPS[i]} sources`}
                    />
                  </ControlField>
                  <ControlField hint="Candidate posts scored by the ML ranker per feed read; more candidates lift relevance and CPU latency.">
                    <Slider
                      label="Ranking candidates C"
                      value={stepIndex(CAND_STEPS, p.candidates)}
                      min={0}
                      max={CAND_STEPS.length - 1}
                      onChange={(i) => set('candidates', CAND_STEPS[i])}
                      format={(i) => String(CAND_STEPS[i])}
                    />
                  </ControlField>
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
      <p className="mb-1.5 text-[11px] font-medium text-zinc-400">{label}</p>
      <div className="flex flex-wrap items-start gap-x-6 gap-y-2.5">{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Panel: readout subtitles + threshold frontier + burst drain (spec §2.7)

const SKY = '#38bdf8';
const ROSE = '#fb7185';
const EMERALD = '#34d399';
const AMBER = '#fbbf24';
const GRID = '#27272a';
const AXIS = '#52525b';
const TOOLTIP = { background: '#09090b', border: '1px solid #27272a', fontSize: 11 };

const TONE_CLS: Record<MetricTone, string> = {
  neutral: 'text-zinc-100',
  ok: 'text-emerald-300',
  warn: 'text-amber-300',
  bad: 'text-rose-300',
};

function readoutSubtitle(label: string, m: Model): string {
  const p = m.params;
  switch (label) {
    case 'Fan-out writes':
      if (p.mode === 'pull') return 'Pull mode skips write-time fan-out completely.';
      if (m.workersStalled) return 'Workers or social graph down — writes stalled.';
      if (m.rhoF >= 1) return 'Demand exceeds worker capacity — backlog growing.';
      return `${Math.round((1 - m.s) * 100)}% of follow edges pushed to ${Math.round(m.cacheFrac * 100)}% cached users.`;
    case 'Fan-out lag p99':
      if (p.mode === 'pull') return 'No fan-out queue on the publish path.';
      if (m.burstActive && !p.lane) return 'Head-of-line blocked behind the largest account’s burst.';
      if (m.burstActive && p.lane) return 'Protected by separate lane while celebrity drains.';
      if (m.normalLag <= 5) return 'Within the 5 s consumer-lag freshness target.';
      return 'Above 5 s freshness SLO — add workers or lower T.';
    case 'Largest-account post':
      if (!m.megaPushed) return 'Above threshold T — merged on read, zero write burst.';
      if (p.megaPost && p.lane) return 'Draining on spare worker capacity in the separate lane.';
      if (p.megaPost) return 'Draining through the shared FIFO queue.';
      return 'Estimated drain time if this account posted now.';
    case 'Timeline cache':
      if (p.mode === 'pull') return 'No precomputed timelines kept in RAM.';
      return `${fmtRate(m.timelinesCached)} timelines × ${p.timelineLen} ${p.entry === 'ids' ? 'IDs (64 B)' : 'hydrated (1,064 B)'} × ${K.REPLICAS} replicas.`;
    case 'Read fan-in':
      if (m.coverage < 1) return `Merge cap (${p.mergeCap}) truncates followed accounts.`;
      if (p.mode === 'push' && !m.failed.timelines) return 'Single precomputed timeline lookup per feed read.';
      if (p.mode === 'pull') return 'Every read merges all followed author timelines.';
      return '1 cached timeline merged with pulled celebrity sources.';
    case 'Post store':
      if (m.failed.posts) return 'Post store failed — hydration and celebrity pulls down.';
      if (m.saturated) return 'At ≥98% utilisation — queueing latency exploding.';
      return `${fmtRate(m.L)} item reads/s against ${fmtRate(p.storeCap)}/s capacity.`;
    case 'Read p99':
      if (m.unavailable) return 'Required read dependency is down.';
      if (m.saturated) return 'Post store saturated — read tail clipped above 1 s.';
      if (m.cEff >= 0.01 && p.mode !== 'pull') return `Dominated by cold-cache rebuild (${m.rebuildK} followees).`;
      return `Gather + ${m.failed.ranker ? 'chronological fallback' : `${fmtCount(p.candidates)}-item rank`} + ${m.hydrate > 0 ? '20-post hydrate' : 'no hydrate'}.`;
    case 'Deleted-post exposure':
      if (m.exposure === 0) return 'IDs-only hydration drops deleted posts immediately.';
      return 'Hydrated copies stay visible until delete fan-out finishes.';
    default:
      return '';
  }
}

function Panel({ m, state, sim }: { m: Model; state: CanvasSimState; sim: ResolvedSimulation }) {
  const p = m.params;
  const frontier = useMemo(() => thresholdFrontier(p, state), [p, state]);
  const drain = useMemo(() => burstDrain(m), [m]);
  const maxT = Math.max(2_000, p.fMax);
  const slo = 5;
  const frontierClipped = frontier.some((pt) => pt.p99 >= 1000);
  const drainClipped = drain.points.some((pt) => pt.fifo >= K.LAG_CEIL_S || pt.lane >= K.LAG_CEIL_S);

  return (
    <div className="space-y-3">
      <div>
        <p className="mb-1.5 text-[11px] font-medium text-zinc-400">
          Readouts explained <span className="font-normal text-zinc-500">(hover or focus any label for the formula)</span>
        </p>
        <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {sim.metrics.map((metric) => (
            <div key={metric.label} className="rounded-md border border-zinc-800 bg-zinc-950/60 px-2.5 py-2">
              <HintTerm as="dt" term={metric.label} hint={metric.hint ?? metric.label} />
              <dd className={cn('mt-0.5 font-mono text-xs font-medium tabular-nums', TONE_CLS[metric.tone ?? 'neutral'])}>
                {metric.value}
              </dd>
              <p className="mt-1 text-[10px] leading-snug text-zinc-500">{readoutSubtitle(metric.label, m)}</p>
            </div>
          ))}
        </dl>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-medium text-zinc-300">
              Threshold frontier: fan-out writes vs read p99
              {p.mode !== 'hybrid' && <span className="text-zinc-500"> (if you switched to hybrid)</span>}
            </p>
            {frontierClipped && (
              <span className="rounded border border-rose-500/40 bg-rose-500/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-rose-300">
                p99 capped at 1,000 ms (≥1 s saturated)
              </span>
            )}
          </div>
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
          <p className="text-[10px] text-zinc-500">
            x: celebrity threshold T, log scale (1k → F_max) · right-axis ceiling: 1,000 ms (flat line at top = post store saturated).
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-medium text-zinc-300">
              Burst drain: normal-post lag after the largest account posts
              {drain.hypothetical && <span className="text-zinc-500"> (if this account were pushed)</span>}
              {drain.neverDrains && <span className="text-rose-300"> (never drains)</span>}
            </p>
            {drainClipped && (
              <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-amber-300">
                Lag capped at 3,600 s (&gt;1 h)
              </span>
            )}
          </div>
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
          <p className="text-[10px] text-zinc-500">
            x: seconds after the post · y: normal-post lag p99 (s), ceiling 3,600 s (&gt;1 h) · dashed line = 5 s freshness SLO.
          </p>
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
