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
import { ArchitectureCanvas, type CanvasSimState } from '@/components/lab';
import { Segmented, Slider, Toggle } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import {
  DEFAULT_PARAMS,
  INITIAL_CANVAS,
  K,
  K_STEPS,
  NG_STEPS,
  PARTITION,
  PRESETS,
  QPS_CONTROL,
  THROTTLE_STEPS,
  detectorFrontier,
  edgesFor,
  fmtPct,
  fmtPerHour,
  fmtRate,
  fmtTB,
  makeModel,
  nodesFor,
  throttleFrontier,
  toResult,
  type FailurePreset,
  type Model,
  type OnSuspicion,
  type SimParams,
  type StreamPath,
  type Tokens,
} from './sim';

const CONTROLS = {
  qps: { ...QPS_CONTROL, unit: 'ops/s' },
  nodeFailure: true,
  partition: PARTITION,
};

const stepIndex = (steps: readonly number[], v: number) => {
  const i = steps.indexOf(v);
  return i >= 0 ? i : 0;
};

/**
 * Reusable inline/readout jargon tooltip. Uses phrasing-only inner spans so it is valid
 * inside `<p>`, `<td>`, and `<dt>` elements without external popover dependencies.
 */
export function HintTerm({
  term,
  hint,
  as = 'span',
  className,
}: {
  term: string;
  hint: string;
  as?: 'dt' | 'span';
  className?: string;
}) {
  const trigger = (extraClass?: string) => (
    <span
      tabIndex={0}
      title={hint}
      className={cn(
        'group relative inline-flex cursor-help items-center border-b border-dotted border-zinc-500 text-inherit outline-none focus-visible:border-sky-400',
        extraClass,
      )}
    >
      {term}
      <span
        role="tooltip"
        className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-1.5 w-64 -translate-x-1/2 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-left font-sans text-[11px] leading-snug font-normal tracking-normal whitespace-normal text-zinc-200 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
      >
        {hint}
      </span>
    </span>
  );

  if (as === 'dt') {
    return <dt className={cn('text-[11px] font-medium text-zinc-400', className)}>{trigger()}</dt>;
  }
  return trigger(className);
}

function ControlField({ helper, children }: { helper: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      {children}
      <p className="max-w-[260px] text-[10px] leading-snug text-zinc-500">{helper}</p>
    </div>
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

  const model = useMemo(() => makeModel(params), [params]);
  const simulate = useCallback((s: CanvasSimState) => toResult(model(s)), [model]);
  const current = model(canvas);
  const nodes = useMemo(() => nodesFor(current), [current]);
  const edges = useMemo(() => edgesFor(current), [current]);
  const panel = useCallback((s: CanvasSimState) => <Panel m={model(s)} state={s} />, [model]);

  const p = params;
  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-sky-500/30 bg-sky-500/5 px-3 py-2.5 text-xs">
        <p className="flex items-center gap-1.5 font-medium text-sky-300">
          <Compass className="size-3.5" /> Try this in 60 seconds
        </p>
        <ol className="mt-1.5 space-y-1 text-[11px] leading-relaxed text-zinc-300">
          <li>
            <span className="font-mono text-sky-400">1.</span> Click{' '}
            <strong className="text-zinc-100">12-second GC pause</strong> (<span className="font-mono">Φ = 5</span>,
            Auto-evict → <span className="font-mono">128/h</span> false suspicions, saturated re-replication). Switch{' '}
            <strong className="text-zinc-100">On suspicion</strong> to{' '}
            <strong className="text-zinc-100">Route around</strong> to zero out data churn, then open{' '}
            <strong className="text-zinc-100">Advanced</strong> and toggle{' '}
            <strong className="text-zinc-100">Local health awareness</strong> or raise{' '}
            <span className="font-mono">Φ</span> past <span className="font-mono">6</span>.
          </li>
          <li>
            <span className="font-mono text-sky-400">2.</span> Click{' '}
            <strong className="text-zinc-100">Unthrottled bootstrap</strong> (<span className="font-mono">n9</span>{' '}
            joins in <span className="font-mono">≈20 min</span>, pushing <strong className="text-zinc-100">Client p99</strong>{' '}
            into <span className="font-mono">&gt;100 ms</span> saturation). Drag{' '}
            <strong className="text-zinc-100">Stream throttle per donor</strong> down to{' '}
            <span className="font-mono">25–50 MB/s</span> and watch <strong className="text-zinc-100">Client p99</strong>{' '}
            recover as <strong className="text-zinc-100">Time to join n9</strong> stretches into hours.
          </li>
          <li>
            <span className="font-mono text-sky-400">3.</span> Click{' '}
            <strong className="text-zinc-100">Replace a 16 TB node</strong> (<span className="font-mono">≈3.7 d</span>{' '}
            at RF−1 with 1 token, row-by-row), then open <strong className="text-zinc-100">Advanced</strong> and switch
            to <strong className="text-zinc-100">16 vnodes</strong> +{' '}
            <strong className="text-zinc-100">Zero-copy</strong> at <span className="font-mono">200 MB/s</span>—or
            bump <strong className="text-zinc-100">Gossip cluster size N_g</strong> to{' '}
            <span className="font-mono">2,000</span> and compare <span className="font-mono">f = 1</span> vs{' '}
            <span className="font-mono">f = 4</span>.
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
        title="Gossip Ring Lab"
        description={
          <>
            Clients → token-aware coordinator → an 8-node ring across three AZs. RF = 3, one replica per AZ, QUORUM reads
            and writes (each client op touches 2 replicas). Hints, read repair and quorum math are B2 and appear only as
            event text. Click n1–n8 to kill a node; replacement streaming starts at once.
          </>
        }
        nodes={nodes}
        edges={edges}
        height={520}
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
            <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
              <ControlField helper="Suspicion cutoff: higher Φ waits longer before marking a quiet peer dead (Φ=8 ≈ 18.4 s at 1 s ticks).">
                <Slider
                  label="Phi threshold Φ"
                  value={p.phi}
                  min={1}
                  max={16}
                  step={0.5}
                  onChange={(v) => set('phi', v)}
                  format={(v) => v.toFixed(1)}
                />
              </ControlField>
              <ControlField helper="Route around only skips the peer and hints writes; Auto-evict starts streaming terabytes to new owners.">
                <Segmented<OnSuspicion>
                  label="On suspicion"
                  value={p.onSuspicion}
                  onChange={(v) => set('onSuspicion', v)}
                  options={[
                    { value: 'route', label: 'Route around' },
                    { value: 'evict', label: 'Auto-evict & re-replicate' },
                  ]}
                />
              </ControlField>
              <ControlField helper="Max MB/s each donor streams during join or replace; faster copies eat donor capacity and raise client p99.">
                <Slider
                  label="Stream throttle per donor"
                  value={stepIndex(THROTTLE_STEPS, p.throttle)}
                  min={0}
                  max={THROTTLE_STEPS.length - 1}
                  onChange={(i) => set('throttle', THROTTLE_STEPS[i])}
                  format={(i) => `${THROTTLE_STEPS[i]} MB/s`}
                />
              </ControlField>
              <ControlField helper="Bootstrap a 9th node into the ring so donors stream ranges while still serving client traffic.">
                <Toggle label="Add node n9" checked={p.joining} onChange={(v) => set('joining', v)} />
              </ControlField>
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-3 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2.5">
                <Group label="Failure detector & gossip">
                  <ControlField helper="Total ring size used for gossip rounds, false-suspicion scaling, and digest bandwidth (canvas stays 8 nodes).">
                    <Slider
                      label="Gossip cluster size N_g"
                      value={stepIndex(NG_STEPS, p.ng)}
                      min={0}
                      max={NG_STEPS.length - 1}
                      onChange={(i) => set('ng', NG_STEPS[i])}
                      format={(i) => `${NG_STEPS[i].toLocaleString()} (math only; canvas shows 8)`}
                    />
                  </ControlField>
                  <ControlField helper="Random peers each node gossips with per tick; higher f spreads news faster but scales digest traffic linearly.">
                    <Slider label="Gossip fan-out f" value={p.fanout} min={1} max={8} onChange={(v) => set('fanout', v)} />
                  </ControlField>
                  <ControlField helper="Seconds between gossip ticks; stretches both Φ conviction silence T and total convergence time.">
                    <Slider
                      label="Gossip / heartbeat interval I"
                      value={p.interval}
                      min={0.2}
                      max={5}
                      step={0.1}
                      onChange={(v) => set('interval', Math.round(v * 10) / 10)}
                      format={(v) => `${v.toFixed(1)} s`}
                    />
                  </ControlField>
                  <ControlField helper="Standard deviation of network arrival delay; noisy cross-AZ links trigger false deaths if Φ is too low.">
                    <Slider
                      label="Heartbeat jitter σ"
                      value={p.jitterMs}
                      min={10}
                      max={1000}
                      step={10}
                      onChange={(v) => set('jitterMs', v)}
                      format={(v) => `${v} ms`}
                    />
                  </ControlField>
                  <ControlField helper="Stop-the-world GC or VM stall duration; if L + I exceeds T, every stall triggers a false suspicion.">
                    <Slider
                      label="Pause length L"
                      value={p.pauseS}
                      min={0}
                      max={30}
                      step={0.5}
                      onChange={(v) => set('pauseS', v)}
                      format={(v) => `${v.toFixed(1)} s`}
                    />
                  </ControlField>
                  <ControlField helper="Average number of L-second stalls each host experiences per hour.">
                    <Slider
                      label="Pause rate λ"
                      value={p.pauseRate}
                      min={0}
                      max={30}
                      onChange={(v) => set('pauseRate', v)}
                      format={(v) => `${v}/node-h`}
                    />
                  </ControlField>
                  <ControlField helper="Stops a waking paused node from falsely accusing every healthy peer it monitors (Lifeguard / pause guard).">
                    <Toggle
                      label="Local health awareness (Lifeguard)"
                      checked={p.localHealth}
                      onChange={(v) => set('localHealth', v)}
                    />
                  </ControlField>
                </Group>
                <Group label="Placement & streaming">
                  <ControlField helper="1 token uses 2–3 donors (slow rebuild); 16 vnodes enlist every peer (fast rebuild, wider RF−1 overlap set).">
                    <Segmented<Tokens>
                      label="Tokens per node"
                      value={p.tokens}
                      onChange={(v) => set('tokens', v)}
                      options={[
                        { value: '1', label: '1 token' },
                        { value: '16', label: '16 vnodes' },
                      ]}
                    />
                  </ControlField>
                  <ControlField helper="Row-by-row deserializes every row (50 MB/s cap, 2.5× donor cost); zero-copy copies whole SSTables at 1× cost.">
                    <Segmented<StreamPath>
                      label="Streaming path"
                      value={p.path}
                      onChange={(v) => set('path', v)}
                      options={[
                        { value: 'row', label: 'Row-by-row' },
                        { value: 'zero', label: 'Zero-copy (whole SSTable)' },
                      ]}
                    />
                  </ControlField>
                  <ControlField helper="Total replicated data stored on each host; denser nodes directly lengthen join and RF−1 replace windows.">
                    <Slider
                      label="Data per node D"
                      value={p.dataTB}
                      min={0.25}
                      max={20}
                      step={0.25}
                      onChange={(v) => set('dataTB', v)}
                      format={(v) => `${v} TB`}
                    />
                  </ControlField>
                  <ControlField helper="Healthy replica-ops/s ceiling per node before queueing explodes (before subtracting donor streaming tax).">
                    <Slider
                      label="Node capacity C"
                      value={p.capacity}
                      min={10_000}
                      max={200_000}
                      step={5_000}
                      onChange={(v) => set('capacity', v)}
                      format={(v) => `${(v / 1000).toFixed(0)}k ops/s`}
                    />
                  </ControlField>
                  <ControlField helper="Total disk/NIC I/O headroom per node; streaming tax is (stream MB/s × path cost) ÷ B_io.">
                    <Slider
                      label="Node I/O budget B_io"
                      value={p.ioBudget}
                      min={200}
                      max={4000}
                      step={100}
                      onChange={(v) => set('ioBudget', v)}
                      format={(v) => `${v} MB/s`}
                    />
                  </ControlField>
                  <ControlField helper="Annual host hardware failure probability; drives the chance a second overlapping peer dies mid-rebuild.">
                    <Slider
                      label="Annual node failure rate"
                      value={Math.round(p.afr * 100)}
                      min={1}
                      max={20}
                      onChange={(v) => set('afr', v / 100)}
                      format={(v) => `${v}%`}
                    />
                  </ControlField>
                </Group>
                <Group label="Anti-entropy">
                  <ControlField helper="Tree depth d creates 2^d leaves per primary range; deeper trees shrink leaf size and cut repair overstreaming.">
                    <Slider
                      label="Merkle tree depth d"
                      value={p.merkleDepth}
                      min={8}
                      max={20}
                      onChange={(v) => set('merkleDepth', v)}
                    />
                  </ControlField>
                  <ControlField helper="Number of 1 KB out-of-sync keys in one range; scattered mismatches dirty many leaves at once.">
                    <Slider
                      label="Divergent keys per range k"
                      value={stepIndex(K_STEPS, p.divergentKeys)}
                      min={0}
                      max={K_STEPS.length - 1}
                      onChange={(i) => set('divergentKeys', K_STEPS[i])}
                      format={(i) => K_STEPS[i].toLocaleString()}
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
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Panel: live mechanics readouts + two frontier charts (spec §2.7) + indicative constants

const SKY = '#38bdf8';
const ROSE = '#fb7185';
const AMBER = '#fbbf24';
const GRID = '#27272a';
const AXIS = '#52525b';
const TOOLTIP = { background: '#09090b', border: '1px solid #27272a', fontSize: 11 };

function Panel({ m, state }: { m: Model; state: CanvasSimState }) {
  const p = m.params;
  const det = useMemo(() => detectorFrontier(p), [p]);
  const thr = useMemo(() => throttleFrontier(p, state), [p, state]);

  const activeDonors = m.rows.filter((r) => r.serving && r.streamMBs > 0);
  const maxDonorTax = activeDonors.reduce((acc, r) => Math.max(acc, r.taxFrac), 0);
  const minEffCap = p.capacity * (1 - maxDonorTax);
  const rowCapped = p.path === 'row' && p.throttle > K.ROW_STREAM_CEIL;

  return (
    <div className="space-y-3">
      <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            term="Conviction silence T"
            hint="Seconds a peer must stay silent before Cassandra’s exponential phi detector convicts it: T = Φ · I · ln 10. Real failure detection also adds gossip rounds."
          />
          <dd className="mt-0.5 font-mono text-sm font-medium text-zinc-100 tabular-nums">
            {m.det.T.toFixed(1)} s
          </dd>
          <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
            Φ={p.phi.toFixed(1)} × {p.interval.toFixed(1)} s × ln 10 ·{' '}
            {m.det.stall ? (
              <span className="text-rose-400">below L+I ({(p.pauseS + p.interval).toFixed(1)} s)</span>
            ) : (
              <span>clears L+I ({(p.pauseS + p.interval).toFixed(1)} s)</span>
            )}
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            term="Donor streaming tax"
            hint="Share of a donor node’s I/O and CPU capacity consumed by outbound bootstrap or replace streams: (stream MB/s × path cost) ÷ B_io. Directly reduces headroom for client ops."
          />
          <dd
            className={cn(
              'mt-0.5 font-mono text-sm font-medium tabular-nums',
              maxDonorTax === 0 ? 'text-zinc-100' : maxDonorTax >= 0.4 ? 'text-rose-400' : 'text-amber-300',
            )}
          >
            {activeDonors.length === 0 ? '0% (idle)' : fmtPct(maxDonorTax)}
          </dd>
          <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
            {activeDonors.length === 0
              ? `Full ${fmtRate(p.capacity)} ops/s available per node`
              : `${activeDonors.length} donors · ${fmtRate(minEffCap)} ops/s left (${p.path === 'zero' ? '1× zero-copy' : '2.5× row'})`}
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            term="Merkle leaf size"
            hint="Bytes covered by a single leaf hash in one primary token range (D/RF ÷ 2^d). One divergent 1 KB row inside a leaf forces streaming the entire leaf."
          />
          <dd className="mt-0.5 font-mono text-sm font-medium text-zinc-100 tabular-nums">
            {fmtTB(m.merk.leafBytes / 1e12)}
          </dd>
          <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
            2^{p.merkleDepth} = {m.merk.leaves.toLocaleString()} leaves ·{' '}
            {m.merk.treeMB < 1 ? `${Math.round(m.merk.treeMB * 1000)} KB` : `${m.merk.treeMB.toFixed(1)} MB`} RAM/tree
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            term="RF−1 overlap set"
            hint="Number of surviving peers sharing at least one token range with a dead node. If any peer in this set fails before rebuild completes, some keys drop to 1 copy and lose QUORUM."
          />
          <dd className="mt-0.5 font-mono text-sm font-medium text-zinc-100 tabular-nums">
            {m.overlapSet} {m.overlapSet === 1 ? 'peer' : 'peers'}
          </dd>
          <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
            {p.tokens === '16'
              ? '16 vnodes: fast parallel rebuild, all peers overlap'
              : '1 token: slower rebuild, only immediate neighbors overlap'}
          </p>
        </div>
      </dl>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <p className="text-[11px] font-medium text-zinc-300">Detector frontier: Φ vs detection time and false suspicions</p>
          <Legend left="time until all know (s)" right="false suspicions/h (log)" />
          <div className="h-44">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={det} margin={{ top: 6, right: 0, bottom: 0, left: -12 }}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="phi" type="number" domain={[1, 16]} ticks={[1, 4, 8, 12, 16]} stroke={AXIS} fontSize={10} />
                <YAxis yAxisId="l" stroke={AXIS} fontSize={10} tickFormatter={(v: number) => `${Math.round(v)}`} />
                <YAxis
                  yAxisId="r"
                  orientation="right"
                  scale="log"
                  domain={[0.01, 1e6]}
                  ticks={[0.01, 1, 100, 1e4, 1e6]}
                  allowDataOverflow
                  stroke={AXIS}
                  fontSize={10}
                  tickFormatter={(v: number) => (v >= 1000 ? `${v / 1000}k` : String(v))}
                />
                <Tooltip
                  contentStyle={TOOLTIP}
                  labelFormatter={(v) => `Φ = ${v}`}
                  formatter={(v, name) =>
                    name === 'allKnow'
                      ? [`${Number(v).toFixed(1)} s`, 'time until all know']
                      : [fmtPerHour(Number(v) <= 0.01 ? 0 : Number(v), Number(v) >= K.RATE_CEIL), 'false suspicions']
                  }
                />
                <ReferenceLine yAxisId="l" x={p.phi} stroke={AMBER} strokeDasharray="4 3" />
                <Line yAxisId="l" dataKey="allKnow" stroke={SKY} dot={false} strokeWidth={1.5} isAnimationActive={false} />
                <Line yAxisId="r" dataKey="falseH" stroke={ROSE} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="mt-1 text-[10px] leading-snug text-zinc-500">
            Ceilings: false suspicions clamped to <span className="font-mono">0.01/h–1M/h</span> on the log axis. When
            pauses (<span className="font-mono">L &gt; 0</span>) are set, the red curve drops off a cliff once{' '}
            <span className="font-mono">T &gt; L + I</span>.
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <p className="text-[11px] font-medium text-zinc-300">
            Throttle frontier: time to {thr.what} vs client p99
            {thr.hypothetical && <span className="text-zinc-500"> (if you added a node now)</span>}
          </p>
          <Legend left={`time to ${thr.what} (h, ≤720)`} right="client p99 (ms, ≤115)" />
          <div className="h-44">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={thr.points} margin={{ top: 6, right: 0, bottom: 0, left: -12 }}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="throttle" stroke={AXIS} fontSize={10} tickFormatter={(v: string) => `${v}`} />
                <YAxis yAxisId="l" stroke={AXIS} fontSize={10} tickFormatter={(v: number) => `${Math.round(v)}`} />
                <YAxis
                  yAxisId="r"
                  orientation="right"
                  domain={[0, K.P99_CEIL_MS]}
                  stroke={AXIS}
                  fontSize={10}
                  tickFormatter={(v: number) => `${Math.round(v)}`}
                />
                <Tooltip
                  contentStyle={TOOLTIP}
                  labelFormatter={(v) => `${v} MB/s per stream`}
                  formatter={(v, name) =>
                    name === 'hours'
                      ? [Number(v) >= 720 ? '>30 d' : `${Number(v).toFixed(1)} h`, `time to ${thr.what}`]
                      : [Number(v) >= K.P99_CEIL_MS ? '>100 ms (saturated)' : `${Number(v).toFixed(1)} ms`, 'client p99']
                  }
                />
                <ReferenceLine yAxisId="l" x={String(p.throttle)} stroke={AMBER} strokeDasharray="4 3" />
                <Line yAxisId="l" dataKey="hours" stroke={SKY} dot={{ r: 2 }} strokeWidth={1.5} isAnimationActive={false} />
                <Line yAxisId="r" dataKey="p99" stroke={ROSE} dot={{ r: 2 }} strokeWidth={1.5} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="mt-1 text-[10px] leading-snug text-zinc-500">
            Ceilings: duration clamped at <span className="font-mono">720 h (30 d)</span>, p99 at{' '}
            <span className="font-mono">{K.P99_CEIL_MS} ms (saturated)</span>.{' '}
            {rowCapped ? (
              <span className="text-amber-400">
                Row-by-row path flattens above {K.ROW_STREAM_CEIL} MB/s—switch to Zero-copy in Advanced to unlock higher
                stops.
              </span>
            ) : (
              <span>x-axis: per-stream throttle in MB/s (log stops); row-by-row caps at {K.ROW_STREAM_CEIL} MB/s.</span>
            )}
          </p>
        </div>
      </div>

      <p className="text-[11px] leading-relaxed text-zinc-500">
        Indicative constants; verify against current docs. Replica service time {K.BASE_MS} ms, p99 ≈ {K.P99_FACTOR} ×
        M/M/1 mean, utilisation clamped at {K.RHO_CAP} (ceiling ≈ {K.P99_CEIL_MS} ms). Row-by-row streams cap at{' '}
        {K.ROW_STREAM_CEIL} MB/s and cost {K.PATH_COST.row}× per MB on the donor; zero-copy costs {K.PATH_COST.zero}×.
        A joining or replacement node absorbs ≤ {K.JOIN_INGEST_CAP.toLocaleString()} MB/s. Gossip digest{' '}
        {K.STATE_BYTES} B per endpoint; average row {K.ROW_BYTES.toLocaleString()} B. Detection uses Cassandra’s
        exponential φ (T = Φ · I · ln 10); gossip rounds use the push estimate log₁₊f N + ln N / f (push-pull and SWIM
        piggybacking converge faster). Closed-form and deterministic: same settings, same result.
      </p>
    </div>
  );
}

function Legend({ left, right }: { left: string; right: string }) {
  return (
    <p className="mb-1 flex gap-3 text-[10px] text-zinc-500">
      <span className="flex items-center gap-1">
        <span className="inline-block h-0.5 w-3 bg-sky-400" /> {left}
      </span>
      <span className="flex items-center gap-1">
        <span className="inline-block h-0.5 w-3 bg-rose-400" /> {right}
      </span>
      <span className="flex items-center gap-1">
        <span className="inline-block h-0 w-3 border-t border-dashed border-amber-400" /> current
      </span>
    </p>
  );
}
