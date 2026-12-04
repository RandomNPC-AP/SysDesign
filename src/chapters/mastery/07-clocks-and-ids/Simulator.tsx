import { useCallback, useMemo, useState, type ReactNode } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ReferenceArea,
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
  BLOCK_STEPS,
  BUFFER_STEPS,
  DEFAULT_PARAMS,
  EVENT_AT,
  GAP_STEPS,
  GROUPS,
  GUARD_STEPS,
  INITIAL_CANVAS,
  K,
  N_STEPS,
  POOL_STEPS,
  PRESETS,
  QPS_CONTROL,
  ROWS_STEPS,
  RTT_STEPS,
  SEQ_BITS_STEPS,
  SKEW_STEPS,
  TS_CAP,
  WINDOW_S,
  WORKER_BITS_STEPS,
  edgesFor,
  fmtDur,
  fmtMs,
  fmtRate,
  fmtRows,
  indexByScheme,
  makeModel,
  nodesFor,
  toResult,
  tsSeries,
  type Assignment,
  type ClockEvent,
  type DurationClock,
  type FailurePreset,
  type Model,
  type Rollback,
  type Scheme,
  type SimParams,
  type TimeSource,
} from './sim';

const CONTROLS = { qps: { ...QPS_CONTROL, unit: 'ids/s' }, nodeFailure: true };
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
  const panel = useCallback((s: CanvasSimState) => <Panel m={model(s)} />, [model]);

  const p = params;
  const active = PRESETS.find((pr) => pr.id === activePreset);
  const isSeq = p.scheme === 'sequence';
  const rollbackNa =
    p.scheme === 'uuidv4' ? 'n/a (random)' : p.scheme === 'sequence' ? 'n/a (no clock)' : p.scheme === 'hlc' ? 'built in (logical)' : null;
  const isHlc = p.scheme === 'hlc';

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
        title="ID Lab"
        description={
          <>
            Clients reach N generators through a load balancer; each generator has its own clock fed by a time source and
            inserts ids into a B-tree primary-key index, while an event consumer orders events by id. A central sequence is
            used only for the DB sequence scheme. Offsets are deterministic (A = 0, B = +skew/2, C = −skew/2; with N &gt; 3
            the same spread applies), traffic is spread evenly over N, one clock event fires at a time on B unless it says
            “all” (a leap second), inserts are single-row, the index is a Postgres-like B-tree with 8 KB pages and a 5-minute
            checkpoint. Click a generator or the sequence to fail it (each generator stands for a third of the fleet).
          </>
        }
        nodes={nodes}
        edges={EDGES}
        groups={GROUPS}
        height={420}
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
              <Segmented<Scheme>
                label="Scheme"
                value={p.scheme}
                onChange={(v) => set('scheme', v)}
                options={[
                  { value: 'snowflake', label: 'Snowflake' },
                  { value: 'uuidv4', label: 'UUIDv4' },
                  { value: 'uuidv7', label: 'UUIDv7' },
                  { value: 'sequence', label: 'DB sequence' },
                  { value: 'hlc', label: 'HLC' },
                ]}
              />
              <Slider
                label="Clock skew between nodes"
                value={stepIndex(SKEW_STEPS, p.skewMs)}
                min={0}
                max={SKEW_STEPS.length - 1}
                onChange={(i) => set('skewMs', SKEW_STEPS[i])}
                format={(i) => fmtMs(SKEW_STEPS[i])}
              />
              <Segmented<ClockEvent>
                label="Clock event"
                value={p.event}
                onChange={(v) => set('event', v)}
                options={[
                  { value: 'none', label: 'None' },
                  { value: 'stepBack', label: 'Step back 2 s (B)' },
                  { value: 'leap', label: 'Leap second (all)' },
                  { value: 'jump', label: '+1 h for 10 min (B)' },
                ]}
              />
              {rollbackNa ? (
                <span className="text-zinc-500">
                  Rollback policy: <span className="font-mono text-zinc-600">{rollbackNa}</span>
                </span>
              ) : (
                <Segmented<Rollback>
                  label="Rollback policy"
                  value={p.rollback}
                  onChange={(v) => set('rollback', v)}
                  options={[
                    { value: 'trust', label: 'Trust clock' },
                    { value: 'wait', label: 'Wait' },
                    { value: 'refuse', label: 'Refuse' },
                    { value: 'logical', label: 'Logical (max(last, now))' },
                  ]}
                />
              )}
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-2 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
                <Group label="Generators">
                  <Slider
                    label="Generators N"
                    value={stepIndex(N_STEPS, p.N)}
                    min={0}
                    max={N_STEPS.length - 1}
                    onChange={(i) => set('N', N_STEPS[i])}
                    format={(i) => N_STEPS[i].toLocaleString()}
                  />
                  <Segmented<Assignment>
                    label="Worker-id assignment"
                    value={p.assignment}
                    onChange={(v) => set('assignment', v)}
                    options={[
                      { value: 'static', label: 'Static config' },
                      { value: 'lease', label: 'Lease (etcd/ZK)' },
                      { value: 'random', label: 'Random at start' },
                      { value: 'cloned', label: 'Cloned image' },
                    ]}
                  />
                  <Slider
                    label="Worker-id bits"
                    value={stepIndex(WORKER_BITS_STEPS, p.workerBits)}
                    min={0}
                    max={WORKER_BITS_STEPS.length - 1}
                    onChange={(i) => set('workerBits', WORKER_BITS_STEPS[i])}
                    format={(i) => `${WORKER_BITS_STEPS[i]} (max ${2 ** WORKER_BITS_STEPS[i]})`}
                  />
                  <Slider
                    label="Sequence bits"
                    value={stepIndex(SEQ_BITS_STEPS, p.seqBits)}
                    min={0}
                    max={SEQ_BITS_STEPS.length - 1}
                    onChange={(i) => set('seqBits', SEQ_BITS_STEPS[i])}
                    format={(i) => `${SEQ_BITS_STEPS[i]} (${(2 ** SEQ_BITS_STEPS[i]).toLocaleString()}/ms)`}
                  />
                  <Toggle label="UUIDv7 monotonic counter" checked={p.v7Counter} onChange={(v) => set('v7Counter', v)} />
                  <Segmented<DurationClock>
                    label="Elapsed time measured with"
                    value={p.durationClock}
                    onChange={(v) => set('durationClock', v)}
                    options={[
                      { value: 'monotonic', label: 'Monotonic' },
                      { value: 'wall', label: 'Wall clock' },
                    ]}
                  />
                </Group>
                <Group label="Clocks & ordering">
                  <Segmented<TimeSource>
                    label="Time source"
                    value={p.timeSource}
                    onChange={(v) => set('timeSource', v)}
                    options={[
                      { value: 'ntp', label: 'NTP (steps)' },
                      { value: 'smeared', label: 'Leap-smeared' },
                      { value: 'mixed', label: 'Mixed fleet' },
                    ]}
                  />
                  <Slider
                    label="Mean causal follow-up gap G"
                    value={stepIndex(GAP_STEPS, p.gapMs)}
                    min={0}
                    max={GAP_STEPS.length - 1}
                    onChange={(i) => set('gapMs', GAP_STEPS[i])}
                    format={(i) => fmtMs(GAP_STEPS[i])}
                  />
                  {isHlc ? (
                    <>
                      <Toggle label="Propagate HLC in requests" checked={p.propagate} onChange={(v) => set('propagate', v)} />
                      <Segmented<string>
                        label="HLC max-offset guard"
                        value={String(p.guardMs)}
                        onChange={(v) => set('guardMs', Number(v))}
                        options={GUARD_STEPS.map((g) => ({ value: String(g), label: g === 0 ? 'None' : `${g} ms` }))}
                      />
                    </>
                  ) : (
                    <NotApplicable label="HLC propagation / max-offset guard" text="HLC only" />
                  )}
                </Group>
                <Group label="Sequence & index">
                  <Slider
                    label="Sequence RTT"
                    value={stepIndex(RTT_STEPS, p.rttMs)}
                    min={0}
                    max={RTT_STEPS.length - 1}
                    onChange={(i) => set('rttMs', RTT_STEPS[i])}
                    format={(i) => fmtMs(RTT_STEPS[i])}
                    disabled={!isSeq}
                    disabledText="n/a (not sequence)"
                  />
                  <Slider
                    label="Block size B"
                    value={stepIndex(BLOCK_STEPS, p.block)}
                    min={0}
                    max={BLOCK_STEPS.length - 1}
                    onChange={(i) => set('block', BLOCK_STEPS[i])}
                    format={(i) => BLOCK_STEPS[i].toLocaleString()}
                    disabled={!isSeq}
                    disabledText="n/a (not sequence)"
                  />
                  <Slider
                    label="Connection pool to sequence"
                    value={stepIndex(POOL_STEPS, p.pool)}
                    min={0}
                    max={POOL_STEPS.length - 1}
                    onChange={(i) => set('pool', POOL_STEPS[i])}
                    format={(i) => String(POOL_STEPS[i])}
                    disabled={!isSeq}
                    disabledText="n/a (not sequence)"
                  />
                  <Slider
                    label="Rows in table"
                    value={stepIndex(ROWS_STEPS, p.rows)}
                    min={0}
                    max={ROWS_STEPS.length - 1}
                    onChange={(i) => set('rows', ROWS_STEPS[i])}
                    format={(i) => fmtRows(ROWS_STEPS[i])}
                  />
                  <Slider
                    label="Buffer pool for this index"
                    value={stepIndex(BUFFER_STEPS, p.bufferGB)}
                    min={0}
                    max={BUFFER_STEPS.length - 1}
                    onChange={(i) => set('bufferGB', BUFFER_STEPS[i])}
                    format={(i) => `${BUFFER_STEPS[i]} GB`}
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

function NotApplicable({ label, text }: { label: string; text: string }) {
  return (
    <span className="text-zinc-500">
      {label}: <span className="font-mono text-zinc-600">{text}</span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Panel (spec §2.7): id timestamp vs real time + index cost by scheme

const SKY = '#38bdf8';
const EMERALD = '#34d399';
const AMBER = '#fbbf24';
const ROSE = '#fb7185';
const VIOLET = '#a78bfa';
const GRID = '#27272a';
const AXIS = '#52525b';
const TOOLTIP = { background: '#09090b', border: '1px solid #27272a', fontSize: 11 };

function Panel({ m }: { m: Model }) {
  const p = m.params;
  const { points, clipped, reissued } = useMemo(() => tsSeries(m), [m]);
  const bars = useMemo(() => indexByScheme(p, m.qps), [p, m.qps]);
  const hasTs = p.scheme !== 'uuidv4' && p.scheme !== 'sequence';
  const stallNote = p.event !== 'none' && m.stallS > 0 && p.scheme !== 'hlc';

  return (
    <div className="space-y-3">
      <div className="grid gap-3 lg:grid-cols-2">
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <p className="text-[11px] font-medium text-zinc-300">Id timestamp minus real time, 12 s window</p>
          <p className="mb-1 text-[10px] text-zinc-500">
            {hasTs ? (
              <>
                event fires on B at t = {EVENT_AT} s
                {reissued && <span className="text-rose-300"> · shaded: timestamps reissued</span>}
                {stallNote && <span className="text-amber-300"> · gap in the line: no ids issued</span>}
                {clipped && <span className="text-amber-300"> · axis broken: clipped at ±{TS_CAP} s (real value {p.event === 'jump' ? '+3600 s' : 'larger'})</span>}
              </>
            ) : (
              <span className="text-amber-300">{p.scheme === 'uuidv4' ? 'UUIDv4 carries no timestamp' : 'A sequence value carries no timestamp'}: lines show node clock offsets only</span>
            )}
          </p>
          <div className="h-44">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={points} margin={{ top: 6, right: 8, bottom: 0, left: -8 }}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="t" type="number" domain={[0, WINDOW_S]} ticks={[0, 2, 4, 6, 8, 10, 12]} stroke={AXIS} fontSize={10} />
                <YAxis domain={[-TS_CAP, TS_CAP]} stroke={AXIS} fontSize={10} tickFormatter={(v: number) => (clipped && Math.abs(v) === TS_CAP ? `${v > 0 ? '+' : '−'}${TS_CAP}+` : `${v}`)} />
                <Tooltip
                  contentStyle={TOOLTIP}
                  labelFormatter={(v) => `t = ${Number(v).toFixed(1)} s`}
                  formatter={(v, name) => [fmtDur(Math.abs(Number(v))) + (Number(v) < 0 ? ' behind' : ' ahead'), `Generator ${String(name).toUpperCase()}`]}
                />
                <ReferenceLine x={EVENT_AT} stroke={AMBER} strokeDasharray="4 3" />
                {reissued && <ReferenceArea x1={reissued[0]} x2={reissued[1]} fill={ROSE} fillOpacity={0.12} />}
                <Line dataKey="a" stroke={EMERALD} dot={false} strokeWidth={1.5} isAnimationActive={false} connectNulls={false} />
                <Line dataKey="b" stroke={SKY} dot={false} strokeWidth={1.5} isAnimationActive={false} connectNulls={false} />
                <Line dataKey="c" stroke={VIOLET} dot={false} strokeWidth={1.5} isAnimationActive={false} connectNulls={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="text-[10px] text-zinc-600">x: seconds · y: seconds ahead (+) or behind (−) real time · green A, sky B, violet C</p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <p className="text-[11px] font-medium text-zinc-300">
            Index cost by scheme at {fmtRows(p.rows)} rows, {fmtRate(m.qps)} ids/s, {p.bufferGB} GB buffer
          </p>
          <p className="mb-1 text-[10px] text-zinc-500">Page writes + WAL full-page images (MB/s) and reads (thousands/s); current scheme in sky</p>
          <div className="h-44">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={bars} margin={{ top: 6, right: 8, bottom: 0, left: -8 }}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="scheme" stroke={AXIS} fontSize={10} />
                <YAxis stroke={AXIS} fontSize={10} tickFormatter={(v: number) => fmtRate(v)} />
                <Tooltip
                  cursor={{ fill: '#27272a55' }}
                  contentStyle={TOOLTIP}
                  formatter={(v, name) => [fmtRate(Number(v)), String(name)]}
                />
                <Legend wrapperStyle={{ fontSize: 10 }} />
                <Bar dataKey="io" name="Write + WAL MB/s" isAnimationActive={false}>
                  {bars.map((b) => (
                    <Cell key={b.id} fill={b.id === p.scheme ? SKY : '#52525b'} fillOpacity={0.85} />
                  ))}
                </Bar>
                <Bar dataKey="reads" name="Reads k/s" isAnimationActive={false}>
                  {bars.map((b) => (
                    <Cell key={b.id} fill={b.id === p.scheme ? ROSE : '#71717a'} fillOpacity={0.55} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      <p className="text-[11px] leading-relaxed text-zinc-500">
        Indicative; verify against current docs. Closed-form model of one steady state plus one clock event, not a
        time-stepped clock simulation. Postgres-like B-tree: {K.PAGE_B / 1024} KB pages, {K.CHECKPOINT_S} s checkpoint,
        12 B entry overhead, fill 90% (append) vs 69% (random). A sequence sustains at most{' '}
        {fmtRate(K.SEQ_MAX_NEXTVAL)} nextval/s; {K.DB_SERVICE_MS} ms server time per call. Step back {K.STEP_BACK_S} s, leap{' '}
        {K.LEAP_S} s, jump +1 h for 10 min. HLC logical counter is 16 bits. In-flight request duration{' '}
        {K.REQ_LATENCY_S * 1000} ms. Caps: counts &gt;1T, times &gt;30 d, utilisation &gt;1000%.
      </p>
    </div>
  );
}
