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
import { Play, Zap } from 'lucide-react';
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
  fmtGB,
  fmtMs,
  fmtPct,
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

/** Reusable dotted-underline term with a plain-English hover/focus tooltip. */
export function HintTerm({
  as = 'span',
  hint,
  children,
  className,
}: {
  as?: 'dt' | 'span';
  hint: string;
  children: ReactNode;
  className?: string;
}) {
  const trigger = (
    <span
      tabIndex={0}
      title={hint}
      className={cn(
        'cursor-help border-b border-dotted border-zinc-500 transition-colors hover:border-sky-400 hover:text-zinc-100 focus:border-sky-400 focus:outline-none',
        className,
      )}
    >
      {children}
    </span>
  );
  const bubble = (
    <span
      role="tooltip"
      className="pointer-events-none invisible absolute bottom-full left-0 z-30 mb-1.5 w-64 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-left font-sans text-[11px] leading-relaxed font-normal tracking-normal text-zinc-200 opacity-0 transition-opacity group-hover/hint:visible group-hover/hint:opacity-100 group-focus-within/hint:visible group-focus-within/hint:opacity-100"
    >
      {hint}
    </span>
  );
  if (as === 'dt') {
    return (
      <dt className="group/hint relative inline-flex items-baseline">
        {trigger}
        {bubble}
      </dt>
    );
  }
  return (
    <span className="group/hint relative inline-flex items-baseline">
      {trigger}
      {bubble}
    </span>
  );
}

const MISSIONS = [
  {
    step: '1',
    lead: 'Inject a backward NTP step on Snowflake:',
    body: 'Set Clock event → Step back 2 s (B), then cycle Rollback policy across Trust clock (reissued duplicates), Wait (2 s stall), Refuse (loud errors for retry), and Logical (B runs 2 s ahead of A/C).',
  },
  {
    step: '2',
    lead: 'Watch UUIDv4 thrash a B-tree buffer pool:',
    body: 'Click UUIDv4 primary key at 2B rows to see ~90% cache misses and ~320 MB/s of dirtied pages + WAL full-page images, then flip Scheme to UUIDv7 or Snowflake to watch random reads drop to 0.',
  },
  {
    step: '3',
    lead: 'Break causal order with skew, then guard HLC:',
    body: 'Raise Clock skew to 250 ms to watch Causal pairs inverted climb, switch to HLC (inversions drop to 0%, unlike TrueTime’s commit wait), then trigger +1 h for 10 min with guard None vs 500 ms.',
  },
];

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
    p.scheme === 'uuidv4'
      ? 'n/a (random)'
      : p.scheme === 'sequence'
        ? 'n/a (no clock)'
        : p.scheme === 'hlc'
          ? 'built in (logical)'
          : null;
  const isHlc = p.scheme === 'hlc';

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2.5">
        <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-zinc-200">
          <Play className="size-3.5 text-sky-400 opacity-80" /> Try this in 60 seconds
        </p>
        <ol className="space-y-1 text-xs leading-snug text-zinc-400">
          {MISSIONS.map((m) => (
            <li key={m.step} className="flex gap-2">
              <span className="font-mono tabular-nums text-sky-400">{m.step}.</span>
              <span>
                <span className="font-medium text-zinc-200">{m.lead}</span> {m.body}
              </span>
            </li>
          ))}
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
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
              <ControlField help="ID minting strategy: local bit-packed (Snowflake/HLC), 128-bit UUID, or central DB counter.">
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
              </ControlField>

              <ControlField help="Wall-clock gap between fastest (B) and slowest (C) node; widens cross-node causal inversions.">
                <Slider
                  label="Clock skew between nodes"
                  value={stepIndex(SKEW_STEPS, p.skewMs)}
                  min={0}
                  max={SKEW_STEPS.length - 1}
                  onChange={(i) => set('skewMs', SKEW_STEPS[i])}
                  format={(i) => fmtMs(SKEW_STEPS[i])}
                />
              </ControlField>

              <ControlField help="Fault injected at t = 4 s: NTP backward step, leap-second repeat, or a rogue +1 h jump on B.">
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
              </ControlField>

              <ControlField help="Action when now < last_ms: reissue old times, pause, reject for retry, or hold max(last, now).">
                {rollbackNa ? (
                  <NotApplicable label="Rollback policy" text={rollbackNa} />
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
              </ControlField>
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-3 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2.5">
                <Group label="Generators">
                  <ControlField help="Total pods minting IDs; higher N boosts random worker-ID collision odds and lowers per-pod rate.">
                    <Slider
                      label="Generators N"
                      value={stepIndex(N_STEPS, p.N)}
                      min={0}
                      max={N_STEPS.length - 1}
                      onChange={(i) => set('N', N_STEPS[i])}
                      format={(i) => N_STEPS[i].toLocaleString()}
                    />
                  </ControlField>

                  <ControlField help="How each pod claims a worker ID: unique TTL lease, static file, random boot pick, or cloned VM.">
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
                  </ControlField>

                  <ControlField help="Bits reserved for node ID in Snowflake/HLC (10 bits = 1,024 slots before guaranteed overlap).">
                    <Slider
                      label="Worker-id bits"
                      value={stepIndex(WORKER_BITS_STEPS, p.workerBits)}
                      min={0}
                      max={WORKER_BITS_STEPS.length - 1}
                      onChange={(i) => set('workerBits', WORKER_BITS_STEPS[i])}
                      format={(i) => `${WORKER_BITS_STEPS[i]} (max ${2 ** WORKER_BITS_STEPS[i]})`}
                    />
                  </ControlField>

                  <ControlField help="Per-ms counter width per node (12 bits = 4,096 IDs/ms/pod before waiting for the next tick).">
                    <Slider
                      label="Sequence bits"
                      value={stepIndex(SEQ_BITS_STEPS, p.seqBits)}
                      min={0}
                      max={SEQ_BITS_STEPS.length - 1}
                      onChange={(i) => set('seqBits', SEQ_BITS_STEPS[i])}
                      format={(i) => `${SEQ_BITS_STEPS[i]} (${(2 ** SEQ_BITS_STEPS[i]).toLocaleString()}/ms)`}
                    />
                  </ControlField>

                  <ControlField help="RFC 9562 counter inside UUIDv7 so IDs stay strictly increasing within a millisecond or short step.">
                    <Toggle label="UUIDv7 monotonic counter" checked={p.v7Counter} onChange={(v) => set('v7Counter', v)} />
                  </ControlField>

                  <ControlField help="Monotonic ticks only forward; wall-clock subtraction turns negative on a step back or leap second.">
                    <Segmented<DurationClock>
                      label="Elapsed time measured with"
                      value={p.durationClock}
                      onChange={(v) => set('durationClock', v)}
                      options={[
                        { value: 'monotonic', label: 'Monotonic' },
                        { value: 'wall', label: 'Wall clock' },
                      ]}
                    />
                  </ControlField>
                </Group>

                <Group label="Clocks & ordering">
                  <ControlField help="Leap-second handling: hard 1 s repeat (NTP), 24 h gradual smear, or half-and-half mixed fleet.">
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
                  </ControlField>

                  <ControlField help="Average delay between Event A and dependent Event B (e.g., order created → payment captured).">
                    <Slider
                      label="Mean causal follow-up gap G"
                      value={stepIndex(GAP_STEPS, p.gapMs)}
                      min={0}
                      max={GAP_STEPS.length - 1}
                      onChange={(i) => set('gapMs', GAP_STEPS[i])}
                      format={(i) => fmtMs(GAP_STEPS[i])}
                    />
                  </ControlField>

                  {isHlc ? (
                    <>
                      <ControlField help="Attaches caller’s HLC to RPCs/messages so replies always sort strictly after what triggered them.">
                        <Toggle label="Propagate HLC in requests" checked={p.propagate} onChange={(v) => set('propagate', v)} />
                      </ControlField>
                      <ControlField help="Max drift allowed before a node self-terminates rather than dragging the whole cluster forward.">
                        <Segmented<string>
                          label="HLC max-offset guard"
                          value={String(p.guardMs)}
                          onChange={(v) => set('guardMs', Number(v))}
                          options={GUARD_STEPS.map((g) => ({ value: String(g), label: g === 0 ? 'None' : `${g} ms` }))}
                        />
                      </ControlField>
                    </>
                  ) : (
                    <ControlField help="Switch Scheme to HLC to toggle message-header propagation and max-offset self-termination.">
                      <NotApplicable label="HLC propagation / max-offset guard" text="HLC only" />
                    </ControlField>
                  )}
                </Group>

                <Group label="Sequence & index">
                  <ControlField help="Network round-trip time to the central DB sequence (0.5 ms same-AZ vs 80 ms cross-region).">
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
                  </ControlField>

                  <ControlField help="Hi/lo batch fetched per DB call: multiplies throughput, but burns IDs on crash and reorders across pods.">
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
                  </ControlField>

                  <ControlField help="Max concurrent in-flight nextval calls open to the central sequence database.">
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
                  </ControlField>

                  <ControlField help="Total rows in the primary-key table; sets B-tree index size and when random keys spill out of RAM.">
                    <Slider
                      label="Rows in table"
                      value={stepIndex(ROWS_STEPS, p.rows)}
                      min={0}
                      max={ROWS_STEPS.length - 1}
                      onChange={(i) => set('rows', ROWS_STEPS[i])}
                      format={(i) => fmtRows(ROWS_STEPS[i])}
                    />
                  </ControlField>

                  <ControlField help="RAM available to hold B-tree pages; once the index exceeds this, random UUIDv4 inserts read from disk.">
                    <Slider
                      label="Buffer pool for this index"
                      value={stepIndex(BUFFER_STEPS, p.bufferGB)}
                      min={0}
                      max={BUFFER_STEPS.length - 1}
                      onChange={(i) => set('bufferGB', BUFFER_STEPS[i])}
                      format={(i) => `${BUFFER_STEPS[i]} GB`}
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

function ControlField({ help, children }: { help: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      {children}
      <p className="max-w-[260px] text-[10px] leading-snug text-zinc-500">{help}</p>
    </div>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="mb-1.5 text-[11px] font-medium text-zinc-400">{label}</p>
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">{children}</div>
    </div>
  );
}

function NotApplicable({ label, text }: { label: string; text: string }) {
  return (
    <span className="text-xs text-zinc-500">
      {label}: <span className="font-mono text-zinc-400">{text}</span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Panel (spec §2.7): derived readouts + id timestamp vs real time + index cost by scheme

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
  const usesWorker = p.scheme === 'snowflake' || p.scheme === 'hlc';
  const ioMBs = m.idx.writeMBs + m.idx.fpwMBs;
  const hitPct = (1 - m.idx.missRate) * 100;
  const ioAmpLabel = m.idx.ioAmp >= 100 ? `${m.idx.ioAmp.toFixed(0)}×` : `${m.idx.ioAmp.toFixed(1)}×`;
  const workerSlots = 2 ** p.workerBits;

  return (
    <div className="space-y-3">
      <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            className="text-[11px] text-zinc-400"
            hint="Birthday-bound probability that at least two generators share the same worker ID and collide whenever they mint in the same millisecond."
          >
            Worker-ID collision risk
          </HintTerm>
          <dd
            className={cn(
              'mt-0.5 font-mono text-sm font-medium tabular-nums',
              !usesWorker ? 'text-zinc-400' : m.collProb > 0 ? 'text-rose-300' : 'text-emerald-300',
            )}
          >
            {usesWorker ? fmtPct(m.collProb) : 'n/a'}
          </dd>
          <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
            {usesWorker
              ? `${p.N.toLocaleString()} pods across ${workerSlots.toLocaleString()} slots (${p.assignment})`
              : 'UUIDs and central DB sequences do not assign worker IDs'}
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            className="text-[11px] text-zinc-400"
            hint="Ratio of dirty 8 KB B-tree page writes to raw key bytes inserted (before Postgres WAL full-page images double the total MB/s)."
          >
            B-tree write amplification
          </HintTerm>
          <dd
            className={cn(
              'mt-0.5 font-mono text-sm font-medium tabular-nums',
              ioMBs > 200 ? 'text-rose-300' : ioMBs > 50 ? 'text-amber-300' : 'text-emerald-300',
            )}
          >
            {ioAmpLabel} <span className="text-xs font-normal text-zinc-400">({fmtRate(ioMBs)} MB/s)</span>
          </dd>
          <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
            {fmtRate(m.idx.writeMBs)} MB/s dirty pages + {fmtRate(m.idx.fpwMBs)} MB/s WAL full-page images
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            className="text-[11px] text-zinc-400"
            hint="Share of primary-key inserts that find their target B-tree leaf page already in RAM instead of triggering a random disk read."
          >
            Buffer pool hit rate
          </HintTerm>
          <dd
            className={cn(
              'mt-0.5 font-mono text-sm font-medium tabular-nums',
              m.idx.missRate > 0.5 ? 'text-rose-300' : m.idx.missRate > 0.1 ? 'text-amber-300' : 'text-emerald-300',
            )}
          >
            {hitPct.toFixed(0)}%{' '}
            <span className="text-xs font-normal text-zinc-400">({fmtRate(m.idx.readIOPS)} reads/s)</span>
          </dd>
          <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
            {p.bufferGB} GB RAM vs {fmtGB(m.idx.indexGB)} GB index ({(m.idx.fill * 100).toFixed(0)}% leaf fill)
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            className="text-[11px] text-zinc-400"
            hint="Max time span over which a causally later event on another pod can receive a smaller ID (clock skew for timestamped IDs, or cached block lifetime for hi/lo sequences)."
          >
            Inversion window
          </HintTerm>
          <dd
            className={cn(
              'mt-0.5 font-mono text-sm font-medium tabular-nums',
              p.scheme === 'uuidv4'
                ? 'text-zinc-400'
                : m.pInv === 0
                  ? 'text-emerald-300'
                  : m.pInv < 0.05
                    ? 'text-amber-300'
                    : 'text-rose-300',
            )}
          >
            {p.scheme === 'uuidv4' ? 'Unordered' : p.scheme === 'hlc' && p.propagate ? '0 ms (propagated)' : fmtMs(m.window)}
          </dd>
          <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
            vs {fmtMs(p.gapMs)} mean causal follow-up gap G ({fmtPct(m.pInv)} pairs inverted)
          </p>
        </div>
      </dl>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-[11px] font-medium text-zinc-300">Id timestamp minus real time, 12 s window</p>
            <span
              className={cn(
                'font-mono text-[10px] tabular-nums',
                clipped ? 'text-amber-300' : 'text-zinc-500',
              )}
            >
              {clipped
                ? `Ceiling hit: clipped at ±${TS_CAP} s (actual ${p.event === 'jump' ? '+3,600 s' : 'exceeds cap'})`
                : `Display cap: ±${TS_CAP} s · event at t = ${EVENT_AT} s`}
            </span>
          </div>
          <p className="mb-1 text-[10px] text-zinc-500">
            {hasTs ? (
              <>
                Flat line at 0 s = synced with UTC · dip below 0 = behind real time
                {reissued && <span className="text-rose-300"> · shaded rose: timestamps reissued (duplicates)</span>}
                {stallNote && <span className="text-amber-300"> · gap in line: generator stalled / refusing</span>}
              </>
            ) : (
              <span className="text-amber-300">
                {p.scheme === 'uuidv4' ? 'UUIDv4 carries no timestamp' : 'A sequence value carries no timestamp'}: lines show
                node clock offsets only
              </span>
            )}
          </p>
          <div className="h-44">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={points} margin={{ top: 6, right: 8, bottom: 0, left: -8 }}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="t" type="number" domain={[0, WINDOW_S]} ticks={[0, 2, 4, 6, 8, 10, 12]} stroke={AXIS} fontSize={10} />
                <YAxis
                  domain={[-TS_CAP, TS_CAP]}
                  stroke={AXIS}
                  fontSize={10}
                  tickFormatter={(v: number) => (clipped && Math.abs(v) === TS_CAP ? `${v > 0 ? '+' : '−'}${TS_CAP}+` : `${v}`)}
                />
                <Tooltip
                  contentStyle={TOOLTIP}
                  labelFormatter={(v) => `t = ${Number(v).toFixed(1)} s`}
                  formatter={(v, name) => [
                    fmtDur(Math.abs(Number(v))) + (Number(v) < 0 ? ' behind' : ' ahead'),
                    `Generator ${String(name).toUpperCase()}`,
                  ]}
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
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-[11px] font-medium text-zinc-300">
              Index cost by scheme at {fmtRows(p.rows)} rows, {fmtRate(m.qps)} ids/s, {p.bufferGB} GB buffer
            </p>
            <span className="font-mono text-[10px] tabular-nums text-zinc-500">
              Append baseline: {fmtRate(m.seqWriteMBs)} MB/s · caps: {fmtRate(K.WRITE_MAX)} MB/s, {fmtRate(K.READ_MAX / 1000)}k reads/s
            </span>
          </div>
          <p className="mb-1 text-[10px] text-zinc-500">
            Page writes + WAL full-page images (MB/s) and random disk reads (thousands/s); selected scheme highlighted
          </p>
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
                {ioMBs > m.seqWriteMBs * 2 && (
                  <ReferenceLine y={m.seqWriteMBs} stroke={EMERALD} strokeDasharray="3 3" />
                )}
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
