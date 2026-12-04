import { useCallback, useMemo, useState } from 'react';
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
import { ExternalLink, Zap } from 'lucide-react';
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
            Clients → app fleet → sharded cache → primary DB, with a writer and an optional CDC invalidator. Events fire at
            t = {K.T_EVENT} s of a {K.T_END} s timeline. Failed cache node = restarted empty; its keys re-route to
            survivors cold. Timeouts are counted as errors; clients do not retry (retry storms are taught in Replication
            II).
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
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <Slider
                label="TTL"
                value={ttlIndex}
                min={0}
                max={TTL_STEPS.length - 1}
                onChange={(i) => set('ttlS', TTL_STEPS[i])}
                format={(i) => fmtSeconds(TTL_STEPS[i])}
              />
              <Slider
                label="TTL jitter"
                value={Math.round(p.jitter * 100)}
                min={0}
                max={50}
                onChange={(v) => set('jitter', v / 100)}
                format={(v) => `${v}%`}
              />
              <Segmented<Protection>
                label="Stampede protection"
                value={p.protection}
                onChange={(v) => set('protection', v)}
                options={(['none', 'singleflight', 'lease', 'swr'] as const).map((v) => ({
                  value: v,
                  label: PROTECTION_LABEL[v],
                }))}
              />
              <SelectInput<Invalidation>
                label="Invalidation"
                value={p.invalidation}
                onChange={(v) => set('invalidation', v)}
                options={(['ttl', 'update', 'delete', 'deleteLease', 'cdc'] as const).map((v) => ({
                  value: v,
                  label: INVALIDATION_LABEL[v],
                }))}
              />
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 flex flex-wrap items-center gap-x-6 gap-y-2 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
                <Slider
                  label="Key skew (Zipf s)"
                  value={p.zipfS}
                  min={0}
                  max={1.5}
                  step={0.05}
                  onChange={(v) => set('zipfS', Math.round(v * 100) / 100)}
                  format={(v) => v.toFixed(2)}
                />
                <Slider
                  label="Cache holds top % of keys"
                  value={Math.round(p.cacheFit * 100)}
                  min={1}
                  max={100}
                  onChange={(v) => set('cacheFit', v / 100)}
                  format={(v) => `${v}%`}
                />
                <Toggle
                  label={`Mass-expiry event at t = ${K.T_EVENT} s`}
                  checked={p.massExpiry}
                  onChange={(v) => set('massExpiry', v)}
                />
                <Slider
                  label="DB capacity C_db"
                  value={p.cDb}
                  min={2_000}
                  max={200_000}
                  step={1_000}
                  onChange={(v) => set('cDb', v)}
                  format={(v) => `${fmtRate(v)}/s`}
                />
                <Slider
                  label="DB query time L0"
                  value={p.l0Ms}
                  min={1}
                  max={200}
                  onChange={(v) => set('l0Ms', v)}
                  format={(v) => `${v} ms`}
                />
                <Slider
                  label="Write QPS W"
                  value={p.writeQps}
                  min={0}
                  max={20_000}
                  step={100}
                  onChange={(v) => set('writeQps', v)}
                  format={(v) => `${fmtRate(v)}/s`}
                />
                <Slider label="App hosts H" value={p.hosts} min={2} max={500} onChange={(v) => set('hosts', v)} />
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <Toggle label="Per-host L1 cache" checked={p.l1} onChange={(v) => set('l1', v)} />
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
                </div>
                <Slider label="Cache nodes N" value={p.nodes} min={2} max={8} onChange={setNodes} />
                <Slider
                  label="Cache node capacity"
                  value={p.cCache}
                  min={25_000}
                  max={500_000}
                  step={5_000}
                  onChange={(v) => set('cCache', v)}
                  format={(v) => `${fmtRate(v)}/s`}
                />
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <Toggle
                    label="Probabilistic early refresh (XFetch)"
                    checked={p.xfetch}
                    onChange={(v) => set('xfetch', v)}
                  />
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
                  <a
                    href={XFETCH_SUPPLEMENT}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-sky-300 hover:text-sky-200"
                  >
                    Cloudflare: Sometimes I cache <ExternalLink className="size-3 opacity-70" />
                  </a>
                </div>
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
  return (
    <div className="space-y-2">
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
              label={{ value: 'C_db', fill: '#fb7185', fontSize: 10, position: 'insideTopLeft' }}
            />
            <ReferenceLine yAxisId="q" x={K.T_EVENT} stroke="#a1a1aa" strokeDasharray="2 3" />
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
        <Legend color="bg-sky-400" label="DB demand" />
        <Legend color="bg-emerald-400" label="DB served" />
        <Legend color="bg-rose-400/60" label="Errors/s (timeouts)" />
        <Legend color="bg-zinc-400" label="Hit ratio (right axis)" />
      </p>
      <p className="font-mono text-[11px] text-zinc-400 tabular-nums">
        p99 {fmtMs(m.p99Ms)} · fill time {fmtMs(m.steadyL * 1000)}
        {m.peakL > m.steadyL * 1.05 ? ` (peak ${fmtMs(m.peakL * 1000)})` : ''} · L1 {p.l1 ? `on (${fmtSeconds(p.t1S)})` : 'off'}
        {' · '}blocking misses {(m.blockingMissFrac * 100).toFixed(1)}%
      </p>
      <p className="text-[11px] leading-relaxed text-zinc-500">
        Indicative constants: {K.KEYS.toLocaleString()} keys in {K.BUCKETS} log-spaced popularity buckets (top {K.TOP}{' '}
        tracked individually), cache hit {K.HIT_MS} ms, DB latency = L0 / (1 − min(ρ, {K.RHO_CAP})) ≤{' '}
        {K.L_CEIL_MS / 1000} s client timeout, duplicate fills capped at {K.DUP_CAP.toLocaleString()} per miss, lease
        losers poll every {K.LEASE_POLL_MS} ms. Stale reads are a steady-state analytical model, not part of the
        timeline. Seeded (mulberry32): same settings, same result.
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
