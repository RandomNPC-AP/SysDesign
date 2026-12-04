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
import { Zap } from 'lucide-react';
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
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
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
              <SelectInput<Admission>
                label="Admission"
                value={p.admission}
                onChange={(v) => set('admission', v)}
                options={(Object.keys(ADMISSION_LABEL) as Admission[]).map((a) => ({ value: a, label: ADMISSION_LABEL[a] }))}
              />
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
              <Segmented<string>
                label="Dependency timeout T_d"
                value={String(p.Td)}
                onChange={(v) => set('Td', Number(v))}
                options={TD_STEPS.map((t) => ({ value: String(t), label: t === 30 ? 'Off (30 s)' : t >= 1 ? `${t} s` : `${t * 1000} ms` }))}
              />
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-2 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
                <Group label="Service & dependency">
                  <StepSlider label="Workers c (fleet-wide)" value={p.c} steps={C_STEPS} onChange={(v) => set('c', v)} format={(v) => String(v)} />
                  <StepSlider label="CPU time per request S0" value={p.S0ms} steps={S0_STEPS} onChange={(v) => set('S0ms', v)} format={(v) => `${v} ms`} />
                  <StepSlider label="Cache hit ratio H0" value={p.H0} steps={H0_STEPS} onChange={(v) => set('H0', v)} format={(v) => v.toFixed(2)} />
                  <StepSlider label="Dependency base latency D0" value={p.D0ms} steps={D0_STEPS} onChange={(v) => set('D0ms', v)} format={(v) => `${v} ms`} />
                  <StepSlider label="Dependency capacity C_d" value={p.Cd} steps={CD_STEPS} onChange={(v) => set('Cd', v)} format={(v) => `${fmtRate(v)} calls/s`} />
                  <StepSlider label="Client timeout T_c" value={p.Tc} steps={TC_STEPS} onChange={(v) => set('Tc', v)} format={(v) => `${v} s`} />
                  {p.trigger === 'slowdown' || none ? (
                    <StepSlider
                      label="Trigger magnitude"
                      value={p.slowMs}
                      steps={SLOW_STEPS}
                      onChange={(v) => set('slowMs', v)}
                      format={(v) => `+${v} ms`}
                      disabled={none}
                      disabledText="n/a"
                    />
                  ) : p.trigger === 'surge' ? (
                    <StepSlider label="Trigger magnitude" value={p.surgeX} steps={SURGE_STEPS} onChange={(v) => set('surgeX', v)} format={(v) => `×${v}`} />
                  ) : (
                    <StepSlider label="Trigger magnitude" value={p.flushTo} steps={FLUSH_STEPS} onChange={(v) => set('flushTo', v)} format={(v) => `H → ${v}`} />
                  )}
                  <StepSlider
                    label="Trigger duration"
                    value={p.dur}
                    steps={DUR_STEPS}
                    onChange={(v) => set('dur', v)}
                    format={(v) => `${v} s`}
                    disabled={none}
                    disabledText="n/a"
                  />
                </Group>
                <Group label="Admission & resilience">
                  <StepSlider
                    label="Fixed limit L (in-flight incl. queue)"
                    value={p.Lfixed}
                    steps={LFIXED_STEPS}
                    onChange={(v) => set('Lfixed', v)}
                    format={(v) => String(v)}
                    disabled={p.admission !== 'fixed'}
                    disabledText="n/a"
                  />
                  <Segmented<Algo>
                    label="Adaptive algorithm"
                    value={p.algo}
                    onChange={(v) => set('algo', v)}
                    options={[
                      { value: 'gradient', label: 'Gradient' },
                      { value: 'aimd', label: 'AIMD' },
                    ]}
                  />
                  <StepSlider
                    label="Adaptive floor Lmin"
                    value={p.Lmin}
                    steps={LMIN_STEPS}
                    onChange={(v) => set('Lmin', v)}
                    format={(v) => String(v)}
                    disabled={p.admission !== 'adaptive'}
                    disabledText="n/a"
                  />
                  {p.admission === 'codel' ? (
                    <NotApplicable label="Deadline propagation" text="CoDel drops" />
                  ) : (
                    <Toggle label="Deadline propagation (drop expired before work)" checked={p.deadline} onChange={(v) => set('deadline', v)} />
                  )}
                  <Toggle label="Criticality-aware shedding" checked={p.criticality} onChange={(v) => set('criticality', v)} />
                  <StepSlider
                    label="Critical share κ"
                    value={p.kappa}
                    steps={KAPPA_STEPS}
                    onChange={(v) => set('kappa', v)}
                    format={(v) => `${v * 100}%`}
                    disabled={!p.criticality}
                    disabledText="n/a"
                  />
                  <Toggle label="Circuit breaker (50% errors / 5 s → open 10 s, fallback on miss)" checked={p.breaker} onChange={(v) => set('breaker', v)} />
                  <StepSlider
                    label="Retry budget (% of first attempts)"
                    value={p.budgetPct}
                    steps={BUDGET_STEPS}
                    onChange={(v) => set('budgetPct', v)}
                    format={(v) => `${v}%`}
                    disabled={p.retries !== 'budget'}
                    disabledText="n/a"
                  />
                </Group>
                <Group label="Observability">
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
                  <Segmented<Sampling>
                    label="Trace sampling"
                    value={p.sampling}
                    onChange={(v) => set('sampling', v)}
                    options={[
                      { value: 'head', label: 'Head 1%' },
                      { value: 'tail', label: 'Tail (errors + slow + 1%)' },
                    ]}
                  />
                  <StepSlider label="CPU cores (fleet)" value={p.cores} steps={CORES_STEPS} onChange={(v) => set('cores', v)} format={(v) => String(v)} />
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

function NotApplicable({ label, text }: { label: string; text: string }) {
  return (
    <span className="text-zinc-500">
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

  return (
    <div className="space-y-3">
      <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
        <p className="text-[11px] font-medium text-zinc-300">Load over time</p>
        <p className="mb-1 text-[10px] text-zinc-500">
          amber offered · sky throughput · emerald goodput · dashed capacity μ · rose queue (right axis) · shaded = trigger window
        </p>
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
        <p className="text-[11px] font-medium text-zinc-300">The knee: latency vs utilisation</p>
        <p className="mb-1 text-[10px] text-zinc-500">
          mean latency h + Wq (Sakasegawa M/M/c), clamped at 60 s · sky dot = baseline ρ · amber dot = ρ during the trigger
          {knee.trigCapped ? ' (> 1: no steady state)' : ''}
        </p>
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
          <p className="mb-1 text-[11px] font-medium text-zinc-300">RED (service, {hasTrig ? 'trigger window' : 'whole run'})</p>
          <table className="w-full font-mono text-[11px] tabular-nums text-zinc-300">
            <tbody>
              <tr><td className="text-zinc-500">Rate</td><td className="text-right">{fmtRate(off / span)}/s offered</td></tr>
              <tr><td className="text-zinc-500">Errors</td><td className="text-right">{fmtPct(badFrac, 0)} bad</td></tr>
              <tr><td className="text-zinc-500">Duration</td><td className="text-right">p99 {fmtSec(r.p99)} (ok only)</td></tr>
            </tbody>
          </table>
        </div>
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <p className="mb-1 text-[11px] font-medium text-zinc-300">USE (worker pool, end of trigger)</p>
          <table className="w-full font-mono text-[11px] tabular-nums text-zinc-300">
            <tbody>
              <tr><td className="text-zinc-500">Utilisation</td><td className="text-right">{(busy * 100).toFixed(0)}% busy</td></tr>
              <tr><td className="text-zinc-500">Saturation</td><td className="text-right">queue {fmtRate(s.q[i])} · wait {fmtSec(qWait)}</td></tr>
              <tr><td className="text-zinc-500">Errors</td><td className="text-right">{fmtRate(rejects / span)}/s rejects + drops</td></tr>
            </tbody>
          </table>
        </div>
      </div>
      <p className="text-[11px] leading-relaxed text-zinc-500">
        Traces of failing requests kept: head 1% ≈ {fmtRate(r.headKept)} · tail ≈ {fmtRate(r.tailKept)} · tail collector buffer ≈ {fmtRate(r.spans)} spans
        ({K.SPANS_PER_TRACE} spans/trace, {K.DECISION_WAIT_S} s decision wait){p.sampling === 'tail' ? ' (selected: tail)' : ' (selected: head)'}. Indicative; verify against current docs.
      </p>
    </div>
  );
}

function lookup(pts: { rho: number; pooled: number }[], rho: number): number {
  let best = pts[0];
  for (const q of pts) if (Math.abs(q.rho - rho) < Math.abs(best.rho - rho)) best = q;
  return best.pooled;
}
