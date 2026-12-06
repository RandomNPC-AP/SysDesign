import { useCallback, useMemo, useState, type ReactNode } from 'react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceDot,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AlertTriangle, Compass, Zap } from 'lucide-react';
import { ArchitectureCanvas, type CanvasSimState } from '@/components/lab';
import { Segmented, SelectInput, Slider, Toggle } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import {
  ADMISSION_LABEL,
  BUDGET_STEPS,
  CD_STEPS,
  CORES_STEPS,
  C_STEPS,
  D0_STEPS,
  DEFAULT_PARAMS,
  DUR_STEPS,
  FLUSH_STEPS,
  GROUPS,
  H0_STEPS,
  INITIAL_CANVAS,
  K,
  KAPPA_STEPS,
  LFIXED_STEPS,
  LMIN_STEPS,
  PRESETS,
  QPS_CONTROL,
  S0_STEPS,
  SLOW_STEPS,
  SURGE_STEPS,
  TC_STEPS,
  TD_STEPS,
  edgesFor,
  fmtPct,
  fmtRate,
  fmtSec,
  kneeSeries,
  loadSeries,
  makeRunner,
  nodesFor,
  toResult,
  type Admission,
  type Algo,
  type FailurePreset,
  type Retries,
  type Run,
  type Sampling,
  type SimParams,
  type Trigger,
} from './sim';

const CONTROLS = { qps: { ...QPS_CONTROL, unit: 'req/s' }, nodeFailure: false };
const EDGES = edgesFor();

const stepIndex = (steps: readonly number[], v: number) => {
  const i = steps.indexOf(v);
  return i >= 0 ? i : 0;
};

export function HintTerm({
  children,
  hint,
  as = 'span',
  className,
}: {
  children: ReactNode;
  hint: string;
  as?: 'dt' | 'span';
  className?: string;
}) {
  const Tag = as;
  return (
    <Tag
      title={hint}
      tabIndex={0}
      className={cn(
        'cursor-help border-b border-dotted border-zinc-600 transition-colors hover:border-zinc-400 focus:border-sky-400 focus:outline-none',
        className,
      )}
    >
      {children}
    </Tag>
  );
}

function ControlField({ help, children }: { help: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      {children}
      <p className="max-w-[260px] text-[10px] leading-snug text-zinc-500">{help}</p>
    </div>
  );
}

function StepSlider({
  label,
  value,
  steps,
  onChange,
  format,
  disabled,
  disabledText,
}: {
  label: string;
  value: number;
  steps: readonly number[];
  onChange: (v: number) => void;
  format: (v: number) => string;
  disabled?: boolean;
  disabledText?: string;
}) {
  return (
    <Slider
      label={label}
      value={stepIndex(steps, value)}
      min={0}
      max={steps.length - 1}
      onChange={(i) => onChange(steps[i])}
      format={(i) => format(steps[i])}
      disabled={disabled}
      disabledText={disabledText}
    />
  );
}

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

  const runner = useMemo(() => makeRunner(params), [params]);
  const simulate = useCallback((s: CanvasSimState) => toResult(runner(s)), [runner]);
  const current = runner(canvas);
  const nodes = useMemo(() => nodesFor(current), [current]);
  const panel = useCallback((s: CanvasSimState) => <Panel r={runner(s)} />, [runner]);

  const p = params;
  const active = PRESETS.find((pr) => pr.id === activePreset);
  const none = p.trigger === 'none';

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-sky-500/30 bg-sky-950/20 px-3 py-2.5 text-xs">
        <p className="flex items-center gap-1.5 font-medium text-sky-300">
          <Compass className="size-3.5 opacity-80" /> Try this in 60 seconds
        </p>
        <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[11px] leading-relaxed text-zinc-300">
          <li>
            Click <span className="font-medium text-amber-300">Blocked threads</span> (30 s dependency slowdown + unbounded FIFO + 3 retries) — watch{' '}
            <span className="text-emerald-300">goodput</span> stay collapsed <em>after</em> the shaded trigger ends while CPU stays idle.
          </li>
          <li>
            Switch <span className="font-medium text-zinc-100">Admission</span> to <span className="font-mono text-zinc-100">CoDel + adaptive LIFO</span> (or{' '}
            <span className="font-mono text-zinc-100">Adaptive limit</span>), set <span className="font-mono text-zinc-100">T_d = 250 ms</span>,{' '}
            <span className="font-mono text-zinc-100">10% budget</span>, and toggle <span className="font-medium text-zinc-100">Criticality-aware shedding</span> in Advanced — watch P0 goodput recover.
          </li>
          <li>
            Set <span className="font-mono text-zinc-100">T_d = 2 s</span> (above <span className="font-mono text-zinc-100">T_c = 1 s</span>) during a slowdown — observe{' '}
            <span className="font-medium text-rose-300">timeout inversion</span> driving wasted work up while a circuit breaker never trips.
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
        {active && <p className="mt-2 text-[11px] leading-snug text-amber-300/90">{active.incident}</p>}
      </div>

      <ArchitectureCanvas
        title="Overload Lab"
        description={
          <>
            One service with a fleet-wide worker pool, a cache and one dependency, simulated for 240 s in 100 ms steps (a fluid
            mean-value model, not a discrete-event simulation: percentiles come from a cohort histogram and CoDel’s 5 ms timeout
            is floored at one step). The trigger starts at t = 30 s. Every request hits the cache or makes one dependency call;
            dependency latency is exponential around a load-dependent mean; clients time out at T_c and may retry, spread over
            the next second (jitter is assumed; retry tuning is B2); the cache is refilled only by requests that finish in time.
            All constants are indicative.
          </>
        }
        nodes={nodes}
        edges={EDGES}
        groups={GROUPS}
        height={400}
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
              <ControlField help="Injects a temporary fault at t = 30 s so you can test whether goodput recovers once it stops.">
                <Segmented<Trigger>
                  label="Trigger (t = 30 s)"
                  value={p.trigger}
                  onChange={(v) => set('trigger', v)}
                  options={[
                    { value: 'none', label: 'None' },
                    { value: 'slowdown', label: 'Dependency slowdown' },
                    { value: 'surge', label: 'Traffic surge ×2' },
                    { value: 'flush', label: 'Cache flush' },
                  ]}
                />
              </ControlField>
              <ControlField help="How excess requests are handled once workers fill up: queue forever, hard cap, CoDel+LIFO, or adaptive cap.">
                <SelectInput<Admission>
                  label="Admission"
                  value={p.admission}
                  onChange={(v) => set('admission', v)}
                  options={(Object.keys(ADMISSION_LABEL) as Admission[]).map((a) => ({ value: a, label: ADMISSION_LABEL[a] }))}
                />
              </ControlField>
              <ControlField help="Client retry rule on timeout/error (jitter assumed; B2 covers backoff): off, 3× per request, or 10% fleet cap.">
                <Segmented<Retries>
                  label="Retries"
                  value={p.retries}
                  onChange={(v) => set('retries', v)}
                  options={[
                    { value: 'none', label: 'None' },
                    { value: 'three', label: '3 retries' },
                    { value: 'budget', label: '3 retries, 10% budget' },
                  ]}
                />
              </ControlField>
              <ControlField help="Max time a worker waits on the dependency; if T_d ≥ client timeout T_c, workers finish responses nobody reads.">
                <Segmented<string>
                  label="Dependency timeout T_d"
                  value={String(p.Td)}
                  onChange={(v) => set('Td', Number(v))}
                  options={TD_STEPS.map((t) => ({ value: String(t), label: t === 30 ? 'Off (30 s)' : t >= 1 ? `${t} s` : `${t * 1000} ms` }))}
                />
              </ControlField>
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-3 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2.5">
                <Group label="Service & dependency">
                  <ControlField help="Total concurrent worker slots (threads/connections); capacity μ = c ÷ hold time.">
                    <StepSlider label="Workers c (fleet-wide)" value={p.c} steps={C_STEPS} onChange={(v) => set('c', v)} format={(v) => String(v)} />
                  </ControlField>
                  <ControlField help="Local CPU work per request; threads blocked waiting on I/O use no CPU.">
                    <StepSlider label="CPU time per request S0" value={p.S0ms} steps={S0_STEPS} onChange={(v) => set('S0ms', v)} format={(v) => `${v} ms`} />
                  </ControlField>
                  <ControlField help="Baseline fraction served from cache without calling the downstream dependency.">
                    <StepSlider label="Cache hit ratio H0" value={p.H0} steps={H0_STEPS} onChange={(v) => set('H0', v)} format={(v) => v.toFixed(2)} />
                  </ControlField>
                  <ControlField help="Healthy downstream latency before queueing inside the dependency drives it up.">
                    <StepSlider label="Dependency base latency D0" value={p.D0ms} steps={D0_STEPS} onChange={(v) => set('D0ms', v)} format={(v) => `${v} ms`} />
                  </ControlField>
                  <ControlField help="Max calls/s the dependency handles before its latency climbs as D0 ÷ (1 − ρ_d).">
                    <StepSlider label="Dependency capacity C_d" value={p.Cd} steps={CD_STEPS} onChange={(v) => set('Cd', v)} format={(v) => `${fmtRate(v)} calls/s`} />
                  </ControlField>
                  <ControlField help="Edge deadline after which callers abandon the request; slower completions are pure waste.">
                    <StepSlider label="Client timeout T_c" value={p.Tc} steps={TC_STEPS} onChange={(v) => set('Tc', v)} format={(v) => `${v} s`} />
                  </ControlField>
                  {p.trigger === 'slowdown' || none ? (
                    <ControlField help="Extra latency injected into every dependency call during the fault window.">
                      <StepSlider
                        label="Trigger magnitude"
                        value={p.slowMs}
                        steps={SLOW_STEPS}
                        onChange={(v) => set('slowMs', v)}
                        format={(v) => `+${v} ms`}
                        disabled={none}
                        disabledText="n/a"
                      />
                    </ControlField>
                  ) : p.trigger === 'surge' ? (
                    <ControlField help="Multiplier applied to incoming first-attempt traffic during the fault window.">
                      <StepSlider label="Trigger magnitude" value={p.surgeX} steps={SURGE_STEPS} onChange={(v) => set('surgeX', v)} format={(v) => `×${v}`} />
                    </ControlField>
                  ) : (
                    <ControlField help="Cache hit ratio right after the flush; only in-time completions refill it.">
                      <StepSlider label="Trigger magnitude" value={p.flushTo} steps={FLUSH_STEPS} onChange={(v) => set('flushTo', v)} format={(v) => `H → ${v}`} />
                    </ControlField>
                  )}
                  <ControlField help="Seconds the fault stays active before ending—watch whether overload outlives it.">
                    <StepSlider
                      label="Trigger duration"
                      value={p.dur}
                      steps={DUR_STEPS}
                      onChange={(v) => set('dur', v)}
                      format={(v) => `${v} s`}
                      disabled={none}
                      disabledText="n/a"
                    />
                  </ControlField>
                </Group>
                <Group label="Admission & resilience">
                  <ControlField help="Hard cap on active + queued requests (excess gets fast 503); breaks whenever hold time shifts.">
                    <StepSlider
                      label="Fixed limit L (in-flight incl. queue)"
                      value={p.Lfixed}
                      steps={LFIXED_STEPS}
                      onChange={(v) => set('Lfixed', v)}
                      format={(v) => String(v)}
                      disabled={p.admission !== 'fixed'}
                      disabledText="n/a"
                    />
                  </ControlField>
                  <ControlField help="Gradient scales L by (minRTT+B)/sampleRTT + √L; AIMD grows linearly and halves on latency spikes.">
                    <Segmented<Algo>
                      label="Adaptive algorithm"
                      value={p.algo}
                      onChange={(v) => set('algo', v)}
                      options={[
                        { value: 'gradient', label: 'Gradient' },
                        { value: 'aimd', label: 'AIMD' },
                      ]}
                    />
                  </ControlField>
                  <ControlField help="Lower bound (e.g. CPU core count) so adaptive shedding never throttles concurrency to zero.">
                    <StepSlider
                      label="Adaptive floor Lmin"
                      value={p.Lmin}
                      steps={LMIN_STEPS}
                      onChange={(v) => set('Lmin', v)}
                      format={(v) => String(v)}
                      disabled={p.admission !== 'adaptive'}
                      disabledText="n/a"
                    />
                  </ControlField>
                  {p.admission === 'codel' ? (
                    <ControlField help="CoDel already drops requests queued longer than 100 ms once a queue is standing.">
                      <NotApplicable label="Deadline propagation" text="CoDel drops" />
                    </ControlField>
                  ) : (
                    <ControlField help="Drops queued requests whose T_c deadline already passed before assigning a worker.">
                      <Toggle label="Deadline propagation (drop expired before work)" checked={p.deadline} onChange={(v) => set('deadline', v)} />
                    </ControlField>
                  )}
                  <ControlField help="Sheds low-priority traffic first so critical requests (P0) keep succeeding under overload.">
                    <Toggle label="Criticality-aware shedding" checked={p.criticality} onChange={(v) => set('criticality', v)} />
                  </ControlField>
                  <ControlField help="Fraction of incoming requests marked critical (e.g. checkout) and protected ahead of bulk traffic.">
                    <StepSlider
                      label="Critical share κ"
                      value={p.kappa}
                      steps={KAPPA_STEPS}
                      onChange={(v) => set('kappa', v)}
                      format={(v) => `${v * 100}%`}
                      disabled={!p.criticality}
                      disabledText="n/a"
                    />
                  </ControlField>
                  <ControlField help="Trips open for 10 s when ≥ 50% of calls fail in 5 s; needs a short T_d to count slow calls as errors.">
                    <Toggle label="Circuit breaker (50% errors / 5 s → open 10 s, fallback on miss)" checked={p.breaker} onChange={(v) => set('breaker', v)} />
                  </ControlField>
                  <ControlField help="Caps fleet retries to a % of original attempts so retries cannot lock the system in a storm.">
                    <StepSlider
                      label="Retry budget (% of first attempts)"
                      value={p.budgetPct}
                      steps={BUDGET_STEPS}
                      onChange={(v) => set('budgetPct', v)}
                      format={(v) => `${v}%`}
                      disabled={p.retries !== 'budget'}
                      disabledText="n/a"
                    />
                  </ControlField>
                </Group>
                <Group label="Observability">
                  <ControlField help="Allowed monthly error budget = 1 − SLO (e.g. 99.9% permits 0.1% bad requests over 30 days).">
                    <Segmented<string>
                      label="SLO target"
                      value={String(p.slo)}
                      onChange={(v) => set('slo', Number(v))}
                      options={[
                        { value: '0.99', label: '99%' },
                        { value: '0.999', label: '99.9%' },
                        { value: '0.9999', label: '99.99%' },
                      ]}
                    />
                  </ControlField>
                  <ControlField help="Head decides at entry (keeps 1%); Tail buffers 30 s to keep 100% of errors and slow traces + 1% baseline.">
                    <Segmented<Sampling>
                      label="Trace sampling"
                      value={p.sampling}
                      onChange={(v) => set('sampling', v)}
                      options={[
                        { value: 'head', label: 'Head 1%' },
                        { value: 'tail', label: 'Tail (errors + slow + 1%)' },
                      ]}
                    />
                  </ControlField>
                  <ControlField help="Total CPU cores across the fleet; determines whether the naive 80% CPU alert fires.">
                    <StepSlider label="CPU cores (fleet)" value={p.cores} steps={CORES_STEPS} onChange={(v) => set('cores', v)} format={(v) => String(v)} />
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

function NotApplicable({ label, text }: { label: string; text: string }) {
  return (
    <span className="text-xs text-zinc-500">
      {label}: <span className="font-mono text-zinc-600">{text}</span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Panel (spec §2.7)

const SKY = '#38bdf8';
const EMERALD = '#34d399';
const AMBER = '#fbbf24';
const ROSE = '#fb7185';
const ZINC = '#a1a1aa';
const GRID = '#27272a';
const AXIS = '#52525b';
const TOOLTIP = { background: '#09090b', border: '1px solid #27272a', fontSize: 11 };

function Panel({ r }: { r: Run }) {
  const p = r.p;
  const data = useMemo(() => loadSeries(r), [r]);
  const knee = useMemo(() => kneeSeries(r), [r]);
  const i = r.snap;
  const s = r.s;
  const trigEnd = Math.min(r.trigEnd, K.T_SIM);
  const hasTrig = p.trigger !== 'none';

  // RED / USE over the trigger window (whole run when there is no trigger)
  const w0 = hasTrig ? K.T_TRIG : 0;
  const w1 = hasTrig ? Math.round(trigEnd) : K.T_SIM;
  let off = 0;
  let good = 0;
  let rejects = 0;
  for (let k = w0; k < w1; k++) {
    off += s.offered[k];
    good += s.good[k];
    rejects += s.shed[k];
  }
  const span = Math.max(w1 - w0, 1);
  const badFrac = off > 0 ? Math.max(0, 1 - good / off) : 0;
  const busy = Math.min(1, (s.thr[i] * s.hold[i]) / p.c);
  const qWait = s.q[i] / Math.max(s.mu[i], 1e-9);
  const rateCapped = r.offeredPeak >= K.RATE_MAX;

  return (
    <div className="space-y-3">
      <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-[11px] font-medium text-zinc-300">Load over time</p>
          <span className="font-mono text-[10px] tabular-nums text-zinc-500">
            Queue ceiling: {fmtRate(K.Q_CAP)} · Rate ceiling: {fmtRate(K.RATE_MAX)}/s
          </span>
        </div>
        <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
          Gap between <span className="text-sky-300">Throughput</span> and <span className="text-emerald-300">Goodput</span> is wasted work for timed-out clients; collapse continuing past the shaded box is a metastable failure.
        </p>
        <p className="mb-1 text-[10px] text-zinc-500">
          amber offered · sky throughput · emerald goodput · dashed capacity μ · rose queue (right axis) · shaded = trigger window
        </p>
        {(r.oom || rateCapped) && (
          <p className="mb-1.5 flex items-center gap-1.5 rounded border border-rose-500/30 bg-rose-950/30 px-2 py-1 text-[10px] text-rose-300">
            <AlertTriangle className="size-3.5 shrink-0 opacity-80" />
            <span className="font-mono tabular-nums">
              Ceiling hit:{' '}
              {r.oom ? `queue clamped at ${fmtRate(K.Q_CAP)} (OOM crash in production)` : ''}
              {r.oom && rateCapped ? ' · ' : ''}
              {rateCapped ? `offered rate clamped at >10M/s` : ''}
            </span>
          </p>
        )}
        <div className="h-56">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 6, right: 4, bottom: 0, left: -4 }}>
              <CartesianGrid stroke={GRID} vertical={false} />
              <XAxis dataKey="t" type="number" domain={[0, K.T_SIM]} ticks={[0, 30, 60, 120, 180, 240]} stroke={AXIS} fontSize={10} tickFormatter={(v: number) => `${v}s`} />
              <YAxis yAxisId="l" stroke={AXIS} fontSize={10} tickFormatter={(v: number) => fmtRate(v)} />
              <YAxis yAxisId="r" orientation="right" stroke={AXIS} fontSize={10} tickFormatter={(v: number) => fmtRate(v)} width={44} />
              <Tooltip contentStyle={TOOLTIP} formatter={(v, name) => [fmtRate(Number(v)), String(name)]} labelFormatter={(v) => `t = ${v} s`} />
              <Legend wrapperStyle={{ fontSize: 10 }} />
              {hasTrig && <ReferenceArea yAxisId="l" x1={K.T_TRIG} x2={trigEnd} fill="#71717a" fillOpacity={0.18} />}
              <Line yAxisId="l" dataKey="offered" name="Offered" stroke={AMBER} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <Line yAxisId="l" dataKey="thr" name="Throughput" stroke={SKY} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <Line yAxisId="l" dataKey="good" name="Goodput" stroke={EMERALD} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <Line yAxisId="l" dataKey="mu" name="Capacity μ" stroke={ZINC} strokeDasharray="4 3" dot={false} strokeWidth={1} isAnimationActive={false} />
              <Line yAxisId="r" dataKey="q" name="Queue" stroke={ROSE} dot={false} strokeWidth={1} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-[11px] font-medium text-zinc-300">The knee: latency vs utilisation</p>
          <span className="font-mono text-[10px] tabular-nums text-zinc-500">Y-axis ceiling: 60 s (log scale) · X clamped at ρ = 0.99</span>
        </div>
        <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
          Pooling {p.c} workers delays the knee compared to a single worker, but once utilisation crosses the knee, small load increases cause 10×–100× queueing wait spikes.
        </p>
        <p className="mb-1 text-[10px] text-zinc-500">
          mean latency h + Wq (Sakasegawa M/M/c) · sky dot = baseline ρ · amber dot = ρ during the trigger
        </p>
        {knee.trigCapped && (
          <p className="mb-1.5 flex items-center gap-1.5 rounded border border-amber-500/30 bg-amber-950/30 px-2 py-1 text-[10px] text-amber-300">
            <AlertTriangle className="size-3.5 shrink-0 opacity-80" />
            <span className="font-mono tabular-nums">
              Ceiling hit: trigger ρ &gt; 1.0 (pinned at 0.99) — arrivals exceed capacity so no steady-state latency exists and the queue grows without bound.
            </span>
          </p>
        )}
        <div className="h-44">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={knee.pts} margin={{ top: 6, right: 8, bottom: 0, left: -4 }}>
              <CartesianGrid stroke={GRID} vertical={false} />
              <XAxis dataKey="rho" type="number" domain={[0, 1]} ticks={[0, 0.25, 0.5, 0.75, 0.99]} stroke={AXIS} fontSize={10} />
              <YAxis scale="log" domain={[1, 60000]} allowDataOverflow stroke={AXIS} fontSize={10} tickFormatter={(v: number) => (v >= 1000 ? `${v / 1000}s` : `${v}ms`)} />
              <Tooltip contentStyle={TOOLTIP} labelFormatter={(v) => `ρ = ${v}`} formatter={(v, name) => [`${Number(v).toFixed(0)} ms`, String(name)]} />
              <Legend wrapperStyle={{ fontSize: 10 }} />
              <Line dataKey="pooled" name={`c = ${p.c} (pooled)`} stroke={EMERALD} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <Line dataKey="single" name="c = 1" stroke={ROSE} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <ReferenceDot x={Number(knee.base.toFixed(3))} y={Math.max(1, Math.min(60000, r.h0 * 1000))} r={4} fill={SKY} stroke="none" />
              {hasTrig && (
                <ReferenceDot
                  x={Number(knee.trig.toFixed(3))}
                  y={Math.max(1, Math.min(60000, lookup(knee.pts, knee.trig)))}
                  r={4}
                  fill={AMBER}
                  stroke="none"
                />
              )}
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="grid gap-2 md:grid-cols-2">
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <p className="text-[11px] font-medium text-zinc-300">RED (service, {hasTrig ? 'trigger window' : 'whole run'})</p>
          <p className="mb-1.5 text-[10px] text-zinc-500">User-visible symptoms measured at the load balancer — page on these via SLO burn rates.</p>
          <dl className="space-y-1 font-mono text-[11px] tabular-nums text-zinc-300">
            <div className="flex items-baseline justify-between gap-2">
              <HintTerm as="dt" className="text-zinc-500" hint="Average offered requests per second (first attempts + retries) entering the load balancer over the window.">
                Rate
              </HintTerm>
              <dd>{fmtRate(off / span)}/s offered</dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <HintTerm as="dt" className="text-zinc-500" hint="Share of offered attempts that failed, timed out past T_c, or were fast-rejected (503) at the edge.">
                Errors
              </HintTerm>
              <dd>{fmtPct(badFrac, 0)} bad</dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <HintTerm as="dt" className="text-zinc-500" hint="99th-percentile latency of successful responses only—fast 503 rejections are excluded so shedding cannot mask slowness.">
                Duration
              </HintTerm>
              <dd>p99 {fmtSec(r.p99)} (ok only)</dd>
            </div>
          </dl>
        </div>
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <p className="text-[11px] font-medium text-zinc-300">USE (worker pool, end of trigger)</p>
          <p className="mb-1.5 text-[10px] text-zinc-500">Resource bottlenecks inside the service — use on dashboards to diagnose why RED degraded.</p>
          <dl className="space-y-1 font-mono text-[11px] tabular-nums text-zinc-300">
            <div className="flex items-baseline justify-between gap-2">
              <HintTerm as="dt" className="text-zinc-500" hint="Fraction of worker slots currently occupied (busy = throughput × hold ÷ workers). Can be 100% while CPU is near 0%.">
                Utilisation
              </HintTerm>
              <dd>{(busy * 100).toFixed(0)}% busy</dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <HintTerm as="dt" className="text-zinc-500" hint="Requests waiting in the admission queue and estimated drain wait (queue ÷ capacity μ). Wait > T_c means every queued request is stale.">
                Saturation
              </HintTerm>
              <dd>queue {fmtRate(s.q[i])} · wait {fmtSec(qWait)}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <HintTerm as="dt" className="text-zinc-500" hint="Requests fast-rejected (503) or dropped by CoDel/deadline checks per second to keep goodput alive.">
                Errors
              </HintTerm>
              <dd>{fmtRate(rejects / span)}/s rejects + drops</dd>
            </div>
          </dl>
        </div>
      </div>

      <p className="text-[11px] leading-relaxed text-zinc-500">
        Traces of failing requests kept:{' '}
        <HintTerm as="span" className="font-mono tabular-nums text-zinc-400" hint="Head sampling decides at request entry before latency or status is known, discarding 99% of incident traces.">
          head 1% ≈ {fmtRate(r.headKept)}
        </HintTerm>{' '}
        ·{' '}
        <HintTerm as="span" className="font-mono tabular-nums text-zinc-400" hint="Tail sampling inspects finished traces and retains 100% of error and slow traces, plus a 1% baseline sample.">
          tail ≈ {fmtRate(r.tailKept)}
        </HintTerm>{' '}
        ·{' '}
        <HintTerm as="span" className="font-mono tabular-nums text-zinc-400" hint="In-memory spans held by the tail-sampling collector tier while waiting for all spans of each trace to arrive (all spans for one trace_id must land on the same collector).">
          tail collector buffer ≈ {fmtRate(r.spans)} spans
        </HintTerm>{' '}
        (<span className="font-mono tabular-nums">{K.SPANS_PER_TRACE}</span> spans/trace,{' '}
        <HintTerm as="span" className="font-mono tabular-nums text-zinc-400" hint="OTel tail-sampling decision_wait window: how long the collector holds spans before deciding whether to keep or drop the trace.">
          {K.DECISION_WAIT_S} s decision wait
        </HintTerm>
        ){p.sampling === 'tail' ? ' (selected: tail)' : ' (selected: head)'}. Indicative; verify against current docs.
      </p>
    </div>
  );
}

function lookup(pts: { rho: number; pooled: number }[], rho: number): number {
  let best = pts[0];
  for (const q of pts) if (Math.abs(q.rho - rho) < Math.abs(best.rho - rho)) best = q;
  return best.pooled;
}
