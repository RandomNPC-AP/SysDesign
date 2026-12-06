import { useCallback, useMemo, useState, type ReactNode } from 'react';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Compass, ExternalLink, Zap } from 'lucide-react';
import { ArchitectureCanvas, type CanvasSimState } from '@/components/lab';
import { Segmented, SelectInput, Slider, Toggle } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import {
  CDC_LAG_STEPS,
  DEFAULT_PARAMS,
  INITIAL_CANVAS,
  INVALIDATION_LABEL,
  K,
  PRESETS,
  PROTECTION_LABEL,
  QPS_CONTROL,
  TTL_STEPS,
  edgesFor,
  fmtMs,
  fmtRate,
  fmtSeconds,
  groupsFor,
  makeModel,
  nodesFor,
  simulateFrom,
  type FailurePreset,
  type Invalidation,
  type Model,
  type Protection,
  type SimParams,
} from './sim';

const CONTROLS = {
  qps: { ...QPS_CONTROL, unit: 'reads/s' },
  nodeFailure: true,
} as const;

const XFETCH_SUPPLEMENT = 'https://blog.cloudflare.com/sometimes-i-cache/';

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
  const Tag = as;
  return (
    <Tag
      tabIndex={0}
      title={hint}
      className={cn(
        'group relative inline-block cursor-help border-b border-dotted border-zinc-500/80 text-zinc-200 outline-none focus-visible:border-sky-400 focus-visible:text-sky-200',
        className,
      )}
    >
      {term}
      <span
        role="tooltip"
        className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-1.5 w-64 -translate-x-1/2 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-left font-sans text-[11px] font-normal leading-snug tracking-normal text-zinc-200 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
      >
        {hint}
      </span>
    </Tag>
  );
}

function ControlField({
  helper,
  children,
  className,
}: {
  helper: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col gap-0.5', className)}>
      <div>{children}</div>
      <p className="max-w-[260px] text-[11px] leading-snug text-zinc-500">{helper}</p>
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

  const setNodes = (n: number) => {
    setParams((p) => ({ ...p, nodes: n }));
    setCanvas((c) => ({ ...c, failedNodeIds: c.failedNodeIds.filter((id) => Number(id.slice(1)) <= n) }));
    setActivePreset(null);
  };

  const applyPreset = (preset: FailurePreset) => {
    setParams({ ...DEFAULT_PARAMS, ...preset.params });
    setCanvas(preset.state);
    setActivePreset(preset.id);
  };

  const model = useMemo(() => makeModel(params), [params]);
  const simulate = useMemo(() => simulateFrom(model), [model]);
  const nodes = useMemo(() => nodesFor(params.nodes), [params.nodes]);
  const edges = useMemo(() => edgesFor(params.nodes, params.invalidation), [params.nodes, params.invalidation]);
  const groups = useMemo(() => groupsFor(params.nodes), [params.nodes]);
  const panel = useCallback((state: CanvasSimState) => <Panel m={model(state)} />, [model]);

  const p = params;
  const ttlIndex = Math.max(0, TTL_STEPS.indexOf(p.ttlS as (typeof TTL_STEPS)[number]));
  const cdcIndex = p.cdcPaused
    ? CDC_LAG_STEPS.length
    : Math.max(0, CDC_LAG_STEPS.indexOf(p.cdcLagMs as (typeof CDC_LAG_STEPS)[number]));

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2.5 text-xs">
        <p className="mb-1.5 flex items-center gap-1.5 font-medium text-zinc-100">
          <Compass className="size-3.5 text-sky-400" />
          Try this in 60 seconds
        </p>
        <ol className="space-y-1 text-zinc-400">
          <li>
            <span className="font-mono text-sky-400 tabular-nums">1.</span> Click{' '}
            <strong className="text-zinc-200">Midnight TTL cliff</strong> or{' '}
            <strong className="text-zinc-200">Cache node reboot</strong> with protection on{' '}
            <strong className="text-zinc-200">None</strong> to watch DB demand blow past{' '}
            <span className="font-mono text-zinc-300 tabular-nums">C_db</span> as slower queries widen the herd.
          </li>
          <li>
            <span className="font-mono text-sky-400 tabular-nums">2.</span> Switch protection to{' '}
            <strong className="text-zinc-200">Lease (global)</strong> or{' '}
            <strong className="text-zinc-200">Lease + SWR</strong>, then raise{' '}
            <strong className="text-zinc-200">TTL jitter</strong> to{' '}
            <span className="font-mono text-zinc-300 tabular-nums">20–30%</span> (or test{' '}
            <strong className="text-zinc-200">XFetch</strong> in Advanced) to flatten peak DB load.
          </li>
          <li>
            <span className="font-mono text-sky-400 tabular-nums">3.</span> Click{' '}
            <strong className="text-zinc-200">Stale price after write</strong> to see{' '}
            <strong className="text-zinc-200">Delete on write</strong> pin stale reads for up to{' '}
            <span className="font-mono text-zinc-300 tabular-nums">1 h</span>, then switch to{' '}
            <strong className="text-zinc-200">Delete + lease</strong> and{' '}
            <strong className="text-zinc-200">CDC + versioned set</strong>.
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
        title="Stampede Lab"
        description={
          <>
            Clients → app fleet → sharded cache → primary DB, with a writer and an optional CDC invalidator. Events fire
            at t = <span className="font-mono tabular-nums">{K.T_EVENT} s</span> of a{' '}
            <span className="font-mono tabular-nums">{K.T_END} s</span> timeline. Failed cache node = restarted empty;
            its keys re-route to survivors cold. Timeouts are counted as errors; clients do not retry (retry storms are
            taught in Replication II).
          </>
        }
        nodes={nodes}
        edges={edges}
        groups={groups}
        height={560}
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
          <div className="space-y-3">
            <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
              <ControlField helper="How long an entry stays cached before expiring; shorter = fresher reads, more DB refills.">
                <Slider
                  label="TTL"
                  value={ttlIndex}
                  min={0}
                  max={TTL_STEPS.length - 1}
                  onChange={(i) => set('ttlS', TTL_STEPS[i])}
                  format={(i) => fmtSeconds(TTL_STEPS[i])}
                />
              </ControlField>
              <ControlField helper="Randomizes each key’s expiry by ±j/2 so keys loaded together do not expire in one spike.">
                <Slider
                  label="TTL jitter"
                  value={Math.round(p.jitter * 100)}
                  min={0}
                  max={50}
                  onChange={(v) => set('jitter', v / 100)}
                  format={(v) => `${v}%`}
                />
              </ControlField>
              <ControlField
                className="max-w-full"
                helper="Limits how many callers query the DB when a hot key misses at the same time."
              >
                <Segmented<Protection>
                  label="Stampede protection"
                  value={p.protection}
                  onChange={(v) => set('protection', v)}
                  options={(['none', 'singleflight', 'lease', 'swr'] as const).map((v) => ({
                    value: v,
                    label: PROTECTION_LABEL[v],
                  }))}
                />
              </ControlField>
              <ControlField helper="How writes clear or update cached keys; each step closes a stale-read race.">
                <SelectInput<Invalidation>
                  label="Invalidation"
                  value={p.invalidation}
                  onChange={(v) => set('invalidation', v)}
                  options={(['ttl', 'update', 'delete', 'deleteLease', 'cdc'] as const).map((v) => ({
                    value: v,
                    label: INVALIDATION_LABEL[v],
                  }))}
                />
              </ControlField>
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 grid gap-x-6 gap-y-3 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-3 sm:grid-cols-2 lg:grid-cols-3">
                <ControlField helper="Traffic concentration: 0 = even reads across all keys; 1.1+ = a few celebrity keys dominate.">
                  <Slider
                    label="Key skew (Zipf s)"
                    value={p.zipfS}
                    min={0}
                    max={1.5}
                    step={0.05}
                    onChange={(v) => set('zipfS', Math.round(v * 100) / 100)}
                    format={(v) => v.toFixed(2)}
                  />
                </ControlField>
                <ControlField helper="Share of the keyspace that fits in cache RAM; keys outside this slice always hit the DB.">
                  <Slider
                    label="Cache holds top % of keys"
                    value={Math.round(p.cacheFit * 100)}
                    min={1}
                    max={100}
                    onChange={(v) => set('cacheFit', v / 100)}
                    format={(v) => `${v}%`}
                  />
                </ControlField>
                <ControlField helper="Expires all warm keys together (spread only by jitter) to simulate a synchronized warm-up cliff.">
                  <Toggle
                    label={`Mass-expiry event at t = ${K.T_EVENT} s`}
                    checked={p.massExpiry}
                    onChange={(v) => set('massExpiry', v)}
                  />
                </ControlField>
                <ControlField helper="Max queries/s the primary DB handles before latency spikes and reads time out.">
                  <Slider
                    label="DB capacity C_db"
                    value={p.cDb}
                    min={2_000}
                    max={200_000}
                    step={1_000}
                    onChange={(v) => set('cDb', v)}
                    format={(v) => `${fmtRate(v)}/s`}
                  />
                </ControlField>
                <ControlField helper="Idle DB query time; slower fills widen both the stampede herd (1 + λ·L) and race window.">
                  <Slider
                    label="DB query time L0"
                    value={p.l0Ms}
                    min={1}
                    max={200}
                    onChange={(v) => set('l0Ms', v)}
                    format={(v) => `${v} ms`}
                  />
                </ControlField>
                <ControlField helper="DB write rate; consumes DB capacity and drives invalidations and stale-read races.">
                  <Slider
                    label="Write QPS W"
                    value={p.writeQps}
                    min={0}
                    max={20_000}
                    step={100}
                    onChange={(v) => set('writeQps', v)}
                    format={(v) => `${fmtRate(v)}/s`}
                  />
                </ControlField>
                <ControlField helper="App server count; sets the cap for per-host single-flight (up to H fills) and L1 refresh load.">
                  <Slider label="App hosts H" value={p.hosts} min={2} max={500} onChange={(v) => set('hosts', v)} />
                </ControlField>
                <ControlField helper="Caches hot keys inside each app host’s RAM to protect a single overloaded cache shard.">
                  <Toggle label="Per-host L1 cache" checked={p.l1} onChange={(v) => set('l1', v)} />
                </ControlField>
                <ControlField helper="Lifetime of each host’s L1 entry; caps cache-tier reads at ≤ H/T1 but adds ≤ T1 staleness.">
                  <Slider
                    label="L1 TTL T1"
                    value={Math.round(p.t1S * 10)}
                    min={1}
                    max={100}
                    onChange={(v) => set('t1S', v / 10)}
                    format={(v) => fmtSeconds(v / 10)}
                    disabled={!p.l1}
                    disabledText="off"
                  />
                </ControlField>
                <ControlField helper="Cache shard count; failing one loses 1/N of cached keys (adding shards never splits one hot key).">
                  <Slider label="Cache nodes N" value={p.nodes} min={2} max={8} onChange={setNodes} />
                </ControlField>
                <ControlField helper="Max ops/s one cache shard can serve before a celebrity key saturates its command thread.">
                  <Slider
                    label="Cache node capacity"
                    value={p.cCache}
                    min={25_000}
                    max={500_000}
                    step={5_000}
                    onChange={(v) => set('cCache', v)}
                    format={(v) => `${fmtRate(v)}/s`}
                  />
                </ControlField>
                <ControlField helper="Lock-free early refresh: readers probabilistically recompute hot keys just before expiry.">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <Toggle
                      label="Probabilistic early refresh (XFetch)"
                      checked={p.xfetch}
                      onChange={(v) => set('xfetch', v)}
                    />
                    <a
                      href={XFETCH_SUPPLEMENT}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-sky-300 hover:text-sky-200"
                    >
                      Cloudflare: Sometimes I cache <ExternalLink className="size-3.5 opacity-70" />
                    </a>
                  </div>
                </ControlField>
                <ControlField helper="XFetch eagerness: higher β triggers early refreshes sooner (more DB work, lower miss risk).">
                  <Slider
                    label="β"
                    value={Math.round(p.beta * 10)}
                    min={5}
                    max={40}
                    onChange={(v) => set('beta', v / 10)}
                    format={(v) => (v / 10).toFixed(1)}
                    disabled={!p.xfetch}
                    disabledText="off"
                  />
                </ControlField>
                <ControlField helper="Extra grace window past soft TTL where stale values are served while 1 background fill runs.">
                  <Slider
                    label="SWR stale window S"
                    value={p.swrS}
                    min={1}
                    max={600}
                    onChange={(v) => set('swrS', v)}
                    format={(v) => fmtSeconds(v)}
                    disabled={p.protection !== 'swr'}
                    disabledText="Lease + SWR only"
                  />
                </ControlField>
                <ControlField helper="Share of app-path SET/DEL calls that fail silently, leaving old values cached until TTL.">
                  <Slider
                    label="Cache write/delete failure rate"
                    value={Math.round(p.pf * 10_000)}
                    min={0}
                    max={100}
                    onChange={(v) => set('pf', v / 10_000)}
                    format={(v) => `${(v / 100).toFixed(2)}%`}
                    disabled={p.invalidation === 'ttl' || p.invalidation === 'cdc'}
                    disabledText="app-path modes only"
                  />
                </ControlField>
                <ControlField helper="Overlap window where two writers commit as A→B in the DB but update the cache as B→A.">
                  <Slider
                    label="Update reorder window δ"
                    value={p.deltaMs}
                    min={0}
                    max={50}
                    onChange={(v) => set('deltaMs', v)}
                    format={(v) => `${v} ms`}
                    disabled={p.invalidation !== 'update'}
                    disabledText="Update on write only"
                  />
                </ControlField>
                <ControlField helper="Delay from DB commit to binlog invalidation; pausing CDC leaves TTL as the only staleness bound.">
                  <Slider
                    label="CDC lag d"
                    value={cdcIndex}
                    min={0}
                    max={CDC_LAG_STEPS.length}
                    onChange={(i) =>
                      i >= CDC_LAG_STEPS.length
                        ? set('cdcPaused', true)
                        : setParams((prev) => ({ ...prev, cdcPaused: false, cdcLagMs: CDC_LAG_STEPS[i] }))
                    }
                    format={(i) => (i >= CDC_LAG_STEPS.length ? 'Paused' : fmtSeconds(CDC_LAG_STEPS[i] / 1000))}
                    disabled={p.invalidation !== 'cdc'}
                    disabledText="CDC only"
                  />
                </ControlField>
              </div>
            </details>
          </div>
        }
        renderPanel={panel}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------

function Panel({ m }: { m: Model }) {
  const p = m.params;
  const data = m.timeline.map((x) => ({ ...x, hitPct: Math.round(x.hit * 1000) / 10 }));
  const yMax = Math.max(p.cDb * 1.2, ...data.map((d) => d.demand)) * 1.05;
  const peakRatio = m.peakDemand / Math.max(1, p.cDb);
  const chartCapped = m.peakDemand >= 50 * p.cDb;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <span className="text-zinc-400">
          Timeline (<span className="font-mono tabular-nums">{K.T_END} s</span>): DB demand vs. capacity &amp; hit ratio
        </span>
        <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
          <span className="rounded border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 text-rose-300">
            DB ceiling C_db: {fmtRate(p.cDb)}/s
          </span>
          <span className="rounded border border-zinc-800 bg-zinc-900/60 px-1.5 py-0.5 text-zinc-400">
            Timeout cap: {K.L_CEIL_MS / 1000} s
          </span>
          <span
            className={cn(
              'rounded border px-1.5 py-0.5',
              peakRatio >= 1
                ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                : peakRatio >= 0.7
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                  : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
            )}
          >
            {peakRatio >= 1
              ? `Peak ${chartCapped ? '≥50×' : `${peakRatio.toFixed(1)}×`} C_db${chartCapped ? ' (series capped)' : ''}`
              : `Peak ${Math.round(peakRatio * 100)}% of C_db`}
          </span>
        </div>
      </div>

      <div className="h-52">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: -4 }}>
            <CartesianGrid stroke="#27272a" vertical={false} />
            <XAxis
              dataKey="t"
              type="number"
              domain={[0, K.T_END]}
              ticks={[0, 10, 30, 60, 90, 120]}
              tickFormatter={(v: number) => `${v}s`}
              stroke="#52525b"
              fontSize={10}
            />
            <YAxis
              yAxisId="q"
              domain={[0, Math.ceil(yMax)]}
              stroke="#52525b"
              fontSize={10}
              tickFormatter={(v: number) => fmtRate(v)}
            />
            <YAxis
              yAxisId="h"
              orientation="right"
              domain={[0, 100]}
              stroke="#52525b"
              fontSize={10}
              tickFormatter={(v: number) => `${v}%`}
            />
            <Tooltip
              contentStyle={{ background: '#09090b', border: '1px solid #27272a', fontSize: 11 }}
              labelFormatter={(v) => `t = ${v} s`}
              formatter={(v, name) =>
                name === 'Hit ratio' ? [`${Number(v).toFixed(1)}%`, name] : [`${fmtRate(Number(v))}/s`, name]
              }
            />
            <ReferenceLine
              yAxisId="q"
              y={p.cDb}
              stroke="#fb7185"
              strokeDasharray="6 4"
              label={{
                value: `C_db ceiling (${fmtRate(p.cDb)}/s)`,
                fill: '#fb7185',
                fontSize: 10,
                position: 'insideTopLeft',
              }}
            />
            <ReferenceLine
              yAxisId="q"
              x={K.T_EVENT}
              stroke="#a1a1aa"
              strokeDasharray="2 3"
              label={{ value: `t=${K.T_EVENT}s event`, fill: '#a1a1aa', fontSize: 10, position: 'insideTopRight' }}
            />
            <Area
              yAxisId="q"
              type="monotone"
              dataKey="errors"
              name="Errors"
              stroke="#fb7185"
              fill="#fb7185"
              fillOpacity={0.2}
              isAnimationActive={false}
            />
            <Line
              yAxisId="q"
              type="monotone"
              dataKey="demand"
              name="DB demand"
              stroke="#38bdf8"
              strokeWidth={1.5}
              dot={false}
              isAnimationActive={false}
            />
            <Line
              yAxisId="q"
              type="monotone"
              dataKey="served"
              name="DB served"
              stroke="#34d399"
              strokeWidth={1.5}
              dot={false}
              isAnimationActive={false}
            />
            <Line
              yAxisId="h"
              type="monotone"
              dataKey="hitPct"
              name="Hit ratio"
              stroke="#a1a1aa"
              strokeWidth={1}
              dot={false}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      <p className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-zinc-500">
        <Legend color="bg-sky-400" label="DB demand (misses × herd + writes)" />
        <Legend color="bg-emerald-400" label="DB served (capped at C_db)" />
        <Legend color="bg-rose-400/60" label="Errors/s (DB or shard timeouts)" />
        <Legend color="bg-zinc-400" label="Hit ratio (right axis)" />
      </p>

      <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-md border border-zinc-800 bg-zinc-900/40 px-2.5 py-2">
          <HintTerm
            as="dt"
            term="Read p99"
            hint="99th-percentile steady-state read latency. Once blocking misses exceed 1% of reads, the p99 tail jumps from ~1 ms cache hits to the DB fill time."
            className="text-[11px] text-zinc-400"
          />
          <dd className="mt-0.5 font-mono text-xs font-medium text-zinc-100 tabular-nums">{fmtMs(m.p99Ms)}</dd>
          <p className="mt-0.5 text-[11px] leading-snug text-zinc-500">
            Cache hit is <span className="font-mono tabular-nums">{K.HIT_MS} ms</span>; jumps to DB fill time once
            blocking misses hit <span className="font-mono tabular-nums">≥1%</span>.
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-900/40 px-2.5 py-2">
          <HintTerm
            as="dt"
            term="DB fill time (L)"
            hint="Time a cache miss spends querying the primary DB: L0 / (1 − ρ), capped at the 2 s client timeout. Larger L directly multiplies the stampede herd (1 + λ·L)."
            className="text-[11px] text-zinc-400"
          />
          <dd className="mt-0.5 font-mono text-xs font-medium text-zinc-100 tabular-nums">
            {fmtMs(m.steadyL * 1000)}
            {m.peakL > m.steadyL * 1.05 ? ` (peak ${fmtMs(m.peakL * 1000)})` : ''}
          </dd>
          <p className="mt-0.5 text-[11px] leading-snug text-zinc-500">
            Base <span className="font-mono tabular-nums">{p.l0Ms} ms</span> query stretched by DB load; higher{' '}
            <span className="font-mono">L</span> widens every herd.
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-900/40 px-2.5 py-2">
          <HintTerm
            as="dt"
            term="Per-host L1"
            hint="In-process RAM cache on each app host. Caps traffic reaching the remote cache tier for any single hot key to at most H / T1 req/s, at the cost of ≤ T1 staleness."
            className="text-[11px] text-zinc-400"
          />
          <dd className="mt-0.5 font-mono text-xs font-medium text-zinc-100 tabular-nums">
            {p.l1 ? `On (${fmtSeconds(p.t1S)})` : 'Off'}
          </dd>
          <p className="mt-0.5 text-[11px] leading-snug text-zinc-500">
            {p.l1 ? (
              <>
                Caps remote cache reads/key at <span className="font-mono tabular-nums">≤{fmtRate(p.hosts / p.t1S)}/s</span>{' '}
                (adds <span className="font-mono tabular-nums">≤{fmtSeconds(p.t1S)}</span> staleness).
              </>
            ) : (
              'Every read goes to the remote cache tier; enable under Advanced to absorb hot keys.'
            )}
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-900/40 px-2.5 py-2">
          <HintTerm
            as="dt"
            term="Blocking misses"
            hint="Fraction of steady-state reads that miss both L1 and the remote cache and must wait synchronously on a primary DB fetch."
            className="text-[11px] text-zinc-400"
          />
          <dd className="mt-0.5 font-mono text-xs font-medium text-zinc-100 tabular-nums">
            {(m.blockingMissFrac * 100).toFixed(1)}%
          </dd>
          <p className="mt-0.5 text-[11px] leading-snug text-zinc-500">
            Steady-state share of reads waiting synchronously on a primary DB query.
          </p>
        </div>
      </dl>

      <p className="text-[11px] leading-relaxed text-zinc-500">
        Indicative constants: <span className="font-mono tabular-nums">{K.KEYS.toLocaleString()}</span> keys in{' '}
        <span className="font-mono tabular-nums">{K.BUCKETS}</span> log-spaced popularity buckets (top{' '}
        <span className="font-mono tabular-nums">{K.TOP}</span> tracked individually), cache hit{' '}
        <span className="font-mono tabular-nums">{K.HIT_MS} ms</span>, DB latency ={' '}
        <span className="font-mono tabular-nums">
          L0 / (1 − min(ρ, {K.RHO_CAP})) ≤ {K.L_CEIL_MS / 1000} s
        </span>{' '}
        client timeout, duplicate fills capped at{' '}
        <span className="font-mono tabular-nums">{K.DUP_CAP.toLocaleString()}</span> per miss, lease losers poll every{' '}
        <span className="font-mono tabular-nums">{K.LEASE_POLL_MS} ms</span>. Stale reads are a steady-state analytical
        model, not part of the timeline. Seeded (mulberry32): same settings, same result.
      </p>
    </div>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn('inline-block h-0.5 w-3', color)} />
      {label}
    </span>
  );
}
