import { useMemo, useState } from 'react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Zap } from 'lucide-react';
import { ArchitectureCanvas, type CanvasSimState } from '@/components/lab';
import { Segmented, SelectInput, Slider, Toggle } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import {
  DEFAULT_PARAMS,
  GROUPS,
  INITIAL_CANVAS,
  K,
  PRESETS,
  QPS_CONTROL,
  edgesFor,
  fmtPct,
  makeSimulate,
  nodesFor,
  stalenessCurve,
  type Arbiter,
  type FailurePreset,
  type QuorumScope,
  type ReplicaId,
  type Resolution,
  type SimParams,
  type Topology,
} from './sim';

const TOPOLOGY_LABEL: Record<Topology, string> = {
  sl: 'Single-leader',
  ml: 'Multi-leader',
  ll: 'Leaderless',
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

  const simulate = useMemo(() => makeSimulate(params), [params]);
  const nodes = useMemo(() => nodesFor(params.topology), [params.topology]);
  const { edges, crossRegion } = useMemo(() => edgesFor(params.topology), [params.topology]);
  const controls = useMemo(
    () => ({
      qps: { ...QPS_CONTROL, unit: 'QPS' },
      nodeFailure: true,
      partition: { label: 'Region partition', severs: crossRegion },
    }),
    [crossRegion],
  );

  const t = params.topology;

  return (
    <div className="space-y-3">
      <div>
        <p className="mb-2 flex items-center gap-1.5 text-xs text-zinc-400">
          <Zap className="size-3.5 text-amber-400" /> Failure presets
        </p>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => applyPreset(p)}
              aria-pressed={activePreset === p.id}
              className={cn(
                'rounded-md border px-3 py-2 text-left transition-colors',
                activePreset === p.id
                  ? 'border-amber-500/60 bg-amber-500/10'
                  : 'border-zinc-800 bg-zinc-900/40 hover:border-zinc-600',
              )}
            >
              <span className="block text-xs font-medium text-zinc-100">{p.label}</span>
              <span className="mt-0.5 block text-[11px] leading-snug text-zinc-500">{p.blurb}</span>
            </button>
          ))}
        </div>
      </div>

      <ArchitectureCanvas
        title="Topology Switchboard"
        description="Same five replicas, same failures, three replication topologies. Click a node to fail it."
        nodes={nodes}
        edges={edges}
        groups={GROUPS}
        height={440}
        controls={controls}
        simulate={simulate}
        state={canvas}
        onStateChange={(s) => {
          setCanvas(s);
          setActivePreset(null);
        }}
        onReset={() => {
          setParams((p) => ({ ...DEFAULT_PARAMS, topology: p.topology }));
          setActivePreset(null);
        }}
        extraControls={
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <Segmented<Topology>
                label="Topology"
                value={t}
                onChange={(v) => set('topology', v)}
                options={(['sl', 'ml', 'll'] as const).map((v) => ({ value: v, label: TOPOLOGY_LABEL[v] }))}
              />
              {t === 'sl' && (
                <Segmented<Arbiter>
                  label="Failover arbiter"
                  value={params.arbiter}
                  onChange={(v) => set('arbiter', v)}
                  options={[
                    { value: 'quorum', label: 'Quorum (etcd/Raft)' },
                    { value: 'naive', label: 'Naive per-region heartbeat' },
                  ]}
                />
              )}
              {t === 'ml' && (
                <Segmented<Resolution>
                  label="Conflict resolution"
                  value={params.resolution}
                  onChange={(v) => set('resolution', v)}
                  options={[
                    { value: 'lww', label: 'LWW' },
                    { value: 'siblings', label: 'Siblings (version vectors)' },
                    { value: 'crdt', label: 'CRDT counter' },
                  ]}
                />
              )}
              {t === 'll' && (
                <>
                  <Slider
                    label="W"
                    value={params.w}
                    min={1}
                    max={5}
                    onChange={(v) => set('w', v)}
                    disabled={params.scope === 'local'}
                    disabledText="LOCAL_QUORUM"
                  />
                  <Slider
                    label="R"
                    value={params.r}
                    min={1}
                    max={5}
                    onChange={(v) => set('r', v)}
                    disabled={params.scope === 'local'}
                    disabledText="LOCAL_QUORUM"
                  />
                </>
              )}
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">
                Advanced ({TOPOLOGY_LABEL[t].toLowerCase()} parameters)
              </summary>
              <div className="mt-2 flex flex-wrap items-center gap-x-6 gap-y-2 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
                <Slider
                  label="Write fraction"
                  value={Math.round(params.writeFraction * 100)}
                  min={5}
                  max={80}
                  onChange={(v) => set('writeFraction', v / 100)}
                  format={(v) => `${v}%`}
                />
                <Slider
                  label="Cross-region RTT"
                  value={params.rttMs}
                  min={20}
                  max={250}
                  step={5}
                  onChange={(v) => set('rttMs', v)}
                  format={(v) => `${v} ms`}
                />
                {(t === 'ml' || t === 'll') && (
                  <Slider
                    label="Hot-key share h"
                    value={Math.round(params.hotKeyShare * 100)}
                    min={0}
                    max={20}
                    onChange={(v) => set('hotKeyShare', v / 100)}
                    format={(v) => `${v}%`}
                  />
                )}
                {(t === 'sl' || t === 'ml') && (
                  <Slider
                    label="Partition duration"
                    value={params.partitionDurationS}
                    min={5}
                    max={600}
                    step={1}
                    onChange={(v) => set('partitionDurationS', v)}
                    format={(v) => `${v} s`}
                  />
                )}
                {t === 'sl' && (
                  <>
                    <Slider
                      label="Detection timeout T_d"
                      value={params.detectionTimeoutS}
                      min={1}
                      max={60}
                      onChange={(v) => set('detectionTimeoutS', v)}
                      format={(v) => `${v} s`}
                    />
                    <Toggle label="Semi-sync follower (r2)" checked={params.semiSync} onChange={(v) => set('semiSync', v)} />
                  </>
                )}
                {t === 'ml' && (
                  <>
                    <Slider
                      label="Clock skew s"
                      value={params.clockSkewMs}
                      min={0}
                      max={500}
                      step={5}
                      onChange={(v) => set('clockSkewMs', v)}
                      format={(v) => `${v} ms`}
                    />
                    <Toggle label="Sticky home region" checked={params.sticky} onChange={(v) => set('sticky', v)} />
                    <span className="text-zinc-500">
                      Key space K = <span className="font-mono text-zinc-300">1,000,000</span> (fixed)
                    </span>
                  </>
                )}
                {t === 'll' && (
                  <>
                    <Segmented<QuorumScope>
                      label="Quorum scope"
                      value={params.scope}
                      onChange={(v) => set('scope', v)}
                      options={[
                        { value: 'global', label: 'Global (N=5)' },
                        { value: 'local', label: 'Local (LOCAL_QUORUM)' },
                      ]}
                    />
                    <Toggle
                      label="Sloppy quorum + hinted handoff"
                      checked={params.sloppy}
                      onChange={(v) => set('sloppy', v)}
                    />
                    <SelectInput<'none' | ReplicaId>
                      label="Slow replica (GC pause)"
                      value={params.slowReplica ?? 'none'}
                      onChange={(v) => set('slowReplica', v === 'none' ? null : v)}
                      options={[
                        { value: 'none', label: 'none' },
                        ...(['r1', 'r2', 'r3', 'r4', 'r5'] as const).map((r) => ({ value: r, label: r })),
                      ]}
                    />
                    <Toggle label="Anti-entropy repair" checked={params.antiEntropy} onChange={(v) => set('antiEntropy', v)} />
                  </>
                )}
              </div>
            </details>
          </div>
        }
        renderPanel={(state) => (t === 'll' ? <StalenessPanel state={state} params={params} /> : <ConstantsNote />)}
      />
    </div>
  );
}

function StalenessPanel({ state, params }: { state: CanvasSimState; params: SimParams }) {
  const curve = useMemo(() => stalenessCurve(state, params), [state, params]);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-[11px] text-zinc-500">{curve.label}</p>
        <p className="font-mono text-[11px] text-zinc-400">
          t=0: {fmtPct(curve.at.t0)} · 10 ms: {fmtPct(curve.at.t10)} · 100 ms: {fmtPct(curve.at.t100)}
        </p>
      </div>
      <div className="h-36">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={curve.points} margin={{ top: 4, right: 8, bottom: 0, left: -8 }}>
            <CartesianGrid stroke="#27272a" vertical={false} />
            <XAxis
              dataKey="t"
              type="number"
              domain={[0, 500]}
              tickFormatter={(v: number) => `${v} ms`}
              stroke="#52525b"
              fontSize={10}
            />
            <YAxis
              domain={[0, 1]}
              stroke="#52525b"
              fontSize={10}
              tickFormatter={(v: number) => `${Math.round(v * 100)}%`}
            />
            <Tooltip
              contentStyle={{ background: '#09090b', border: '1px solid #27272a', fontSize: 11 }}
              labelFormatter={(v) => `t = ${v} ms`}
              formatter={(v) => [fmtPct(Number(v)), 'P_stale']}
            />
            <Line type="monotone" dataKey="pStale" stroke="#38bdf8" strokeWidth={1.5} dot={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <ConstantsNote />
    </div>
  );
}

function ConstantsNote() {
  return (
    <p className="text-[11px] leading-relaxed text-zinc-500">
      Indicative constants: local RTT {K.LOCAL_RTT_MS} ms · service {K.SERVICE_MS} ms · tail mean {K.TAIL_MEAN_MS} ms
      (slow replica {K.SLOW_TAIL_MEAN_MS} ms) · apply capacity {K.APPLY_CAP_WPS.toLocaleString()} writes/s · election{' '}
      {K.ELECTION_MS / 1000} s · client DNS cache {K.DNS_CLIENT_STALE_S} s · EU share {K.EU_SHARE * 100}% · lag ceiling{' '}
      {K.LAG_CEILING_MS / 1000} s. Leaderless latency: seeded Monte Carlo, {K.MC_SAMPLES.toLocaleString()} samples.
    </p>
  );
}
