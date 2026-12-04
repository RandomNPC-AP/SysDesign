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
  fmtPerHour,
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
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <Slider
                label="Phi threshold Φ"
                value={p.phi}
                min={1}
                max={16}
                step={0.5}
                onChange={(v) => set('phi', v)}
                format={(v) => v.toFixed(1)}
              />
              <Segmented<OnSuspicion>
                label="On suspicion"
                value={p.onSuspicion}
                onChange={(v) => set('onSuspicion', v)}
                options={[
                  { value: 'route', label: 'Route around' },
                  { value: 'evict', label: 'Auto-evict & re-replicate' },
                ]}
              />
              <Slider
                label="Stream throttle per donor"
                value={stepIndex(THROTTLE_STEPS, p.throttle)}
                min={0}
                max={THROTTLE_STEPS.length - 1}
                onChange={(i) => set('throttle', THROTTLE_STEPS[i])}
                format={(i) => `${THROTTLE_STEPS[i]} MB/s`}
              />
              <Toggle label="Add node n9" checked={p.joining} onChange={(v) => set('joining', v)} />
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-2 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
                <Group label="Failure detector & gossip">
                  <Slider
                    label="Gossip cluster size N_g"
                    value={stepIndex(NG_STEPS, p.ng)}
                    min={0}
                    max={NG_STEPS.length - 1}
                    onChange={(i) => set('ng', NG_STEPS[i])}
                    format={(i) => `${NG_STEPS[i].toLocaleString()} (math only; canvas shows 8)`}
                  />
                  <Slider label="Gossip fan-out f" value={p.fanout} min={1} max={8} onChange={(v) => set('fanout', v)} />
                  <Slider
                    label="Gossip / heartbeat interval I"
                    value={p.interval}
                    min={0.2}
                    max={5}
                    step={0.1}
                    onChange={(v) => set('interval', Math.round(v * 10) / 10)}
                    format={(v) => `${v.toFixed(1)} s`}
                  />
                  <Slider
                    label="Heartbeat jitter σ"
                    value={p.jitterMs}
                    min={10}
                    max={1000}
                    step={10}
                    onChange={(v) => set('jitterMs', v)}
                    format={(v) => `${v} ms`}
                  />
                  <Slider
                    label="Pause length L"
                    value={p.pauseS}
                    min={0}
                    max={30}
                    step={0.5}
                    onChange={(v) => set('pauseS', v)}
                    format={(v) => `${v.toFixed(1)} s`}
                  />
                  <Slider
                    label="Pause rate λ"
                    value={p.pauseRate}
                    min={0}
                    max={30}
                    onChange={(v) => set('pauseRate', v)}
                    format={(v) => `${v}/node-h`}
                  />
                  <Toggle
                    label="Local health awareness (Lifeguard)"
                    checked={p.localHealth}
                    onChange={(v) => set('localHealth', v)}
                  />
                </Group>
                <Group label="Placement & streaming">
                  <Segmented<Tokens>
                    label="Tokens per node"
                    value={p.tokens}
                    onChange={(v) => set('tokens', v)}
                    options={[
                      { value: '1', label: '1 token' },
                      { value: '16', label: '16 vnodes' },
                    ]}
                  />
                  <Segmented<StreamPath>
                    label="Streaming path"
                    value={p.path}
                    onChange={(v) => set('path', v)}
                    options={[
                      { value: 'row', label: 'Row-by-row' },
                      { value: 'zero', label: 'Zero-copy (whole SSTable)' },
                    ]}
                  />
                  <Slider
                    label="Data per node D"
                    value={p.dataTB}
                    min={0.25}
                    max={20}
                    step={0.25}
                    onChange={(v) => set('dataTB', v)}
                    format={(v) => `${v} TB`}
                  />
                  <Slider
                    label="Node capacity C"
                    value={p.capacity}
                    min={10_000}
                    max={200_000}
                    step={5_000}
                    onChange={(v) => set('capacity', v)}
                    format={(v) => `${(v / 1000).toFixed(0)}k ops/s`}
                  />
                  <Slider
                    label="Node I/O budget B_io"
                    value={p.ioBudget}
                    min={200}
                    max={4000}
                    step={100}
                    onChange={(v) => set('ioBudget', v)}
                    format={(v) => `${v} MB/s`}
                  />
                  <Slider
                    label="Annual node failure rate"
                    value={Math.round(p.afr * 100)}
                    min={1}
                    max={20}
                    onChange={(v) => set('afr', v / 100)}
                    format={(v) => `${v}%`}
                  />
                </Group>
                <Group label="Anti-entropy">
                  <Slider
                    label="Merkle tree depth d"
                    value={p.merkleDepth}
                    min={8}
                    max={20}
                    onChange={(v) => set('merkleDepth', v)}
                  />
                  <Slider
                    label="Divergent keys per range k"
                    value={stepIndex(K_STEPS, p.divergentKeys)}
                    min={0}
                    max={K_STEPS.length - 1}
                    onChange={(i) => set('divergentKeys', K_STEPS[i])}
                    format={(i) => K_STEPS[i].toLocaleString()}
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
// Panel: two frontier charts (spec §2.7) + indicative constants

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

  return (
    <div className="space-y-3">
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
          <p className="text-[10px] text-zinc-600">x: per-stream throttle, MB/s (log stops)</p>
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
