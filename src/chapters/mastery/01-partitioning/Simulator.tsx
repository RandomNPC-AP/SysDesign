import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Minus, Plus, Zap } from 'lucide-react';
import { ArchitectureCanvas, type CanvasSimState } from '@/components/lab';
import { Segmented, SelectInput, Slider, Toggle } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import {
  DEFAULT_PARAMS,
  GROUPS,
  INITIAL_CANVAS,
  K,
  MAX_N,
  MIN_N,
  PRESETS,
  QPS_CONTROL,
  SCHEME_LABEL,
  VNODE_STEPS,
  edgesFor,
  fmtBytesGB,
  fmtDuration,
  fmtPct,
  fmtRate,
  makeModel,
  nodesFor,
  simulateFrom,
  type FailurePreset,
  type IndexMode,
  type KeyPattern,
  type Mitigation,
  type Model,
  type PartitionCount,
  type PartitionKey,
  type Scheme,
  type SimParams,
} from './sim';

const CONTROLS = {
  qps: { ...QPS_CONTROL, unit: 'ops/s' },
  nodeFailure: true,
} as const;

export function Simulator() {
  const [params, setParams] = useState<SimParams>(DEFAULT_PARAMS);
  const [canvas, setCanvas] = useState<CanvasSimState>(INITIAL_CANVAS);
  const [activePreset, setActivePreset] = useState<string | null>(null);

  const set = <Key extends keyof SimParams>(key: Key, value: SimParams[Key]) => {
    setParams((p) => ({ ...p, [key]: value }));
    setActivePreset(null);
  };

  const setN = (n: number) => {
    const next = Math.min(MAX_N, Math.max(MIN_N, n));
    setParams((p) => (next === p.nodeCount ? p : { ...p, prevN: p.nodeCount, nodeCount: next, epoch: p.epoch + 1 }));
    setCanvas((c) => ({ ...c, failedNodeIds: c.failedNodeIds.filter((id) => Number(id.slice(1)) <= next) }));
    setActivePreset(null);
  };

  const applyPreset = (preset: FailurePreset) => {
    setParams({ ...DEFAULT_PARAMS, ...preset.params });
    setCanvas(preset.state);
    setActivePreset(preset.id);
  };

  const model = useMemo(() => makeModel(params), [params]);
  const simulate = useMemo(() => simulateFrom(model), [model]);
  const nodes = useMemo(() => nodesFor(params.nodeCount), [params.nodeCount]);
  const edges = useMemo(() => edgesFor(params.nodeCount), [params.nodeCount]);
  const panel = useCallback((state: CanvasSimState) => <Panel m={model(state)} />, [model]);

  const p = params;
  const vIndex = Math.max(0, VNODE_STEPS.indexOf(p.vnodes as (typeof VNODE_STEPS)[number]));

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
        title="Shard Ring Lab"
        description={
          <>
            Clients → router → up to 12 shards; the router reads a versioned partition map. Click a shard to fail it: a
            failed shard is removed from the ownership map (cache-tier semantics, or ownership after failover). Replicas
            are out of scope (see B2); this shows primary-ownership load only.
          </>
        }
        nodes={nodes}
        edges={edges}
        groups={GROUPS}
        height={480}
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
                label="Placement"
                value={p.scheme}
                onChange={(v) => set('scheme', v)}
                options={(['mod', 'range', 'ch', 'fixed'] as const).map((v) => ({ value: v, label: SCHEME_LABEL[v] }))}
              />
              <div className="flex items-center gap-2">
                <Slider label="Nodes N" value={p.nodeCount} min={MIN_N} max={MAX_N} onChange={setN} />
                <StepButton label="Remove a node" onClick={() => setN(p.nodeCount - 1)} disabled={p.nodeCount <= MIN_N}>
                  <Minus className="size-3.5" />1
                </StepButton>
                <StepButton label="Add a node" onClick={() => setN(p.nodeCount + 1)} disabled={p.nodeCount >= MAX_N}>
                  <Plus className="size-3.5" />1
                </StepButton>
              </div>
              <Slider
                label="Key skew (Zipf s)"
                value={p.zipfS}
                min={0}
                max={1.5}
                step={0.05}
                onChange={(v) => set('zipfS', Math.round(v * 100) / 100)}
                format={(v) => v.toFixed(2)}
              />
              <Segmented<Mitigation>
                label="Hot-key mitigation"
                value={p.mitigation}
                onChange={(v) => set('mitigation', v)}
                options={[
                  { value: 'none', label: 'None' },
                  { value: 'split', label: 'Split hot partition' },
                  { value: 'salt', label: 'Salt hot keys' },
                ]}
              />
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 flex flex-wrap items-center gap-x-6 gap-y-2 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
                <Slider
                  label="Virtual nodes V"
                  value={vIndex}
                  min={0}
                  max={VNODE_STEPS.length - 1}
                  onChange={(i) => set('vnodes', VNODE_STEPS[i])}
                  format={(i) => VNODE_STEPS[i]}
                  disabled={p.scheme !== 'ch'}
                  disabledText="consistent hash only"
                />
                {p.scheme === 'fixed' ? (
                  <SelectInput<PartitionCount>
                    label="Logical partitions P"
                    value={p.partitions}
                    onChange={(v) => set('partitions', v)}
                    options={(['64', '256', '1024'] as const).map((v) => ({ value: v, label: v }))}
                  />
                ) : (
                  <NotApplicable label="Logical partitions P" text="fixed partitions only" />
                )}
                {p.scheme === 'range' ? (
                  <Segmented<KeyPattern>
                    label="Key pattern"
                    value={p.keyPattern}
                    onChange={(v) => set('keyPattern', v)}
                    options={[
                      { value: 'random', label: 'Random ids' },
                      { value: 'time', label: 'Time-ordered' },
                    ]}
                  />
                ) : (
                  <NotApplicable label="Key pattern" text="n/a (hashed)" />
                )}
                <Segmented<PartitionKey>
                  label="Partition key"
                  value={p.partitionKey}
                  onChange={(v) => set('partitionKey', v)}
                  options={[
                    { value: 'entity', label: 'Entity id' },
                    { value: 'tenant', label: 'tenant_id' },
                  ]}
                />
                <Slider
                  label="Whale tenant share"
                  value={Math.round(p.whaleShare * 100)}
                  min={1}
                  max={60}
                  onChange={(v) => set('whaleShare', v / 100)}
                  format={(v) => `${v}%`}
                  disabled={p.partitionKey !== 'tenant'}
                  disabledText="tenant_id only"
                />
                <Slider
                  label="Write fraction"
                  value={Math.round(p.writeFraction * 100)}
                  min={0}
                  max={100}
                  onChange={(v) => set('writeFraction', v / 100)}
                  format={(v) => `${v}%`}
                />
                <Slider
                  label="Salt factor k"
                  value={p.saltK}
                  min={2}
                  max={32}
                  onChange={(v) => set('saltK', v)}
                  disabled={p.mitigation !== 'salt'}
                  disabledText="salt only"
                />
                <Slider
                  label="Tenant-wide query share"
                  value={Math.round(p.tenantWideShare * 100)}
                  min={0}
                  max={50}
                  onChange={(v) => set('tenantWideShare', v / 100)}
                  format={(v) => `${v}%`}
                  disabled={p.mitigation !== 'salt' || p.partitionKey !== 'tenant'}
                  disabledText="salt + tenant_id"
                />
                <Slider
                  label="Shard capacity C"
                  value={p.capacity}
                  min={5_000}
                  max={100_000}
                  step={5_000}
                  onChange={(v) => set('capacity', v)}
                  format={(v) => `${fmtRate(v)}/s`}
                />
                <Slider
                  label="Dataset size D"
                  value={p.datasetGB}
                  min={100}
                  max={50_000}
                  step={100}
                  onChange={(v) => set('datasetGB', v)}
                  format={(v) => fmtBytesGB(v)}
                />
                <Slider
                  label="Migration throttle"
                  value={p.throttleMBs}
                  min={25}
                  max={1_000}
                  step={25}
                  onChange={(v) => set('throttleMBs', v)}
                  format={(v) => `${v} MB/s`}
                />
                <Slider
                  label="Routing-map propagation"
                  value={p.propS}
                  min={0}
                  max={60}
                  onChange={(v) => set('propS', v)}
                  format={(v) => `${v} s`}
                />
                <Segmented<IndexMode>
                  label="Secondary index"
                  value={p.index}
                  onChange={(v) => set('index', v)}
                  options={[
                    { value: 'local', label: 'Local (per shard)' },
                    { value: 'global', label: 'Global (by attribute)' },
                  ]}
                />
                {p.scheme === 'ch' ? (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <Toggle
                      label="Bounded-load routing (stateless / cache tier only)"
                      checked={p.boundedLoad}
                      onChange={(v) => set('boundedLoad', v)}
                    />
                    <Slider
                      label="c"
                      value={Math.round(p.boundedC * 100)}
                      min={110}
                      max={200}
                      step={5}
                      onChange={(v) => set('boundedC', v / 100)}
                      format={(v) => (v / 100).toFixed(2)}
                      disabled={!p.boundedLoad}
                      disabledText="off"
                    />
                  </div>
                ) : (
                  <NotApplicable label="Bounded-load routing" text="consistent hash only" />
                )}
              </div>
            </details>
          </div>
        }
        renderPanel={panel}
      />
    </div>
  );
}

function StepButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className="flex items-center rounded border border-zinc-700 px-1.5 py-0.5 font-mono text-zinc-300 tabular-nums hover:border-zinc-500 disabled:opacity-40"
    >
      {children}
    </button>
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
// Panel: load per shard, ownership strip, rebalance + index readouts

const HEALTH_FILL = { healthy: '#34d399', degraded: '#fbbf24', critical: '#fb7185', down: '#52525b' } as const;

function Panel({ m }: { m: Model }) {
  const p = m.params;
  const C = p.capacity;
  const data = m.rows
    .filter((r) => !r.failed)
    .map((r) => ({ id: r.id, load: Math.min(r.load, 10 * C), health: r.health }));
  const yMax = Math.max(C * 1.1, ...data.map((d) => d.load)) * 1.05;
  const reb = m.rebalance;

  return (
    <div className="space-y-3">
      {m.noCapacity ? (
        <p className="text-xs text-rose-300">All shards down: no owner for any key.</p>
      ) : (
        <div className="h-44">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: -4 }}>
              <CartesianGrid stroke="#27272a" vertical={false} />
              <XAxis dataKey="id" stroke="#52525b" fontSize={10} />
              <YAxis
                domain={[0, Math.ceil(yMax)]}
                stroke="#52525b"
                fontSize={10}
                tickFormatter={(v: number) => fmtRate(v)}
              />
              <Tooltip
                cursor={{ fill: '#27272a55' }}
                contentStyle={{ background: '#09090b', border: '1px solid #27272a', fontSize: 11 }}
                formatter={(v) => [`${fmtRate(Number(v))}/s (${fmtPct(Number(v) / C, 0, true)})`, 'load']}
              />
              <ReferenceLine
                y={0.8 * C}
                stroke="#fbbf24"
                strokeDasharray="3 3"
                label={{ value: '0.8 C', fill: '#fbbf24', fontSize: 10, position: 'right' }}
              />
              <ReferenceLine
                y={C}
                stroke="#fb7185"
                strokeDasharray="6 4"
                label={{ value: 'C', fill: '#fb7185', fontSize: 10, position: 'right' }}
              />
              <Bar dataKey="load" isAnimationActive={false}>
                {data.map((d) => (
                  <Cell key={d.id} fill={HEALTH_FILL[d.health]} fillOpacity={0.8} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}

      <OwnershipStrip m={m} />

      <div className="grid gap-2 text-[11px] md:grid-cols-2">
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <p className="mb-1 font-medium text-zinc-300">
            Rebalance {reb.hypothetical ? `(hypothetical +1 node: ${reb.from} → ${reb.to})` : `(${reb.from} → ${reb.to})`}
          </p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 font-mono text-zinc-400 tabular-nums">
            <dt className="font-sans text-zinc-500">Keys moved</dt>
            <dd>
              {fmtPct(reb.movedFrac)} · {fmtBytesGB(reb.movedGB)} <span className="text-zinc-600">({reb.closedForm})</span>
            </dd>
            <dt className="font-sans text-zinc-500">Streams × throttle</dt>
            <dd>
              {reb.streams} × {p.throttleMBs} MB/s → {fmtDuration(reb.seconds, reb.capped)}
            </dd>
            <dt className="font-sans text-zinc-500">Nodes touched</dt>
            <dd>
              {reb.touched.length} {reb.touched.length > 0 && <span className="text-zinc-600">({reb.touched.map((n) => `s${n}`).join(', ')})</span>}
            </dd>
            <dt className="font-sans text-zinc-500">Migration tax</dt>
            <dd>
              {fmtPct(m.migrationTax, 0)} of touched shards’ capacity · hottest util during rebalance{' '}
              <span className={m.utilDuringRebalance >= 1 ? 'text-rose-300' : m.utilDuringRebalance >= 0.8 ? 'text-amber-300' : ''}>
                {fmtPct(m.utilDuringRebalance, 0, true)}
              </span>
            </dd>
            <dt className="font-sans text-zinc-500">Stale-map redirects</dt>
            <dd>
              {reb.hypothetical ? '—' : `~${fmtRate(m.redirects)}/s for ${p.propS} s`}
            </dd>
          </dl>
        </div>
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <p className="mb-1 font-medium text-zinc-300">
            Secondary index ({p.index === 'local' ? 'local, per shard' : 'global, by attribute'})
          </p>
          {p.index === 'local' ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 font-mono text-zinc-400 tabular-nums">
              <dt className="font-sans text-zinc-500">Query fan-out</dt>
              <dd>{m.localIndexFanout} shards</dd>
              <dt className="font-sans text-zinc-500">P(sees ≥ 1 shard’s p99)</dt>
              <dd>
                {fmtPct(m.pSlowShard)} <span className="text-zinc-600">(1 − 0.99^{m.localIndexFanout}; B2’s W-of-N tail)</span>
              </dd>
              <dt className="font-sans text-zinc-500">Write amplification</dt>
              <dd>none (index lives with the row)</dd>
            </dl>
          ) : (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 font-mono text-zinc-400 tabular-nums">
              <dt className="font-sans text-zinc-500">Query fan-out</dt>
              <dd>1 index partition</dd>
              <dt className="font-sans text-zinc-500">Write amplification</dt>
              <dd>+1 partitioned write per indexed update (async)</dd>
              <dt className="font-sans text-zinc-500">Hottest index partition</dt>
              <dd className={m.globalIndexHotLoad >= C ? 'text-rose-300' : ''}>
                {fmtRate(m.globalIndexHotLoad)}/s writes{' '}
                <span className="text-zinc-600">
                  (writes × top attribute share {fmtPct(m.topShare)})
                </span>
              </dd>
            </dl>
          )}
          <p className="mt-1 text-zinc-500">
            Range-scan fan-out: <span className="font-mono text-zinc-300">{m.rangeFanout}</span>{' '}
            {p.scheme === 'range' ? 'shard (scan stays inside one range)' : 'shards (hashing scatters ranges)'}
          </p>
        </div>
      </div>

      <p className="text-[11px] leading-relaxed text-zinc-500">
        Indicative constants: {K.KEYS.toLocaleString()} keys ({K.TENANTS.toLocaleString()} tenants in tenant_id mode),
        top {K.TOP} keys tracked individually, shard service time {K.BASE_MS} ms, latency = {K.BASE_MS} ms / (1 − min(ρ,{' '}
        {K.RHO_CAP})) ≤ {K.LAT_CEIL_MS} ms, hot key = load &gt; {K.HOT_TAU} × C, {K.SAMPLE.toLocaleString()} sampled keys
        for “keys moved”, rebalance time capped at 7 d. Seeded (mulberry32): same settings, same result.
      </p>
    </div>
  );
}

function OwnershipStrip({ m }: { m: Model }) {
  const alive = m.rows.filter((r) => !r.failed);
  if (alive.length === 0) return null;
  if (m.arcs) {
    // Alternate two shades per owner so arc boundaries and sizes are visible; hover names the owner.
    const order = new Map(alive.map((r, i) => [r.n, i]));
    return (
      <div>
        <p className="mb-1 text-[11px] text-zinc-500">
          Ring ownership (0 → 1), {m.params.vnodes} vnode{m.params.vnodes === 1 ? '' : 's'} per node · min{' '}
          <span className="font-mono text-zinc-300">{fmtPct(m.ownershipMin)}</span> · max{' '}
          <span className="font-mono text-zinc-300">{fmtPct(m.ownershipMax)}</span>
        </p>
        <svg className="h-4 w-full" viewBox="0 0 1000 16" preserveAspectRatio="none" role="img" aria-label="Ring ownership">
          {m.arcs.map((a, i) => (
            <rect
              key={i}
              x={a.start * 1000}
              y={0}
              width={Math.max(0.5, (a.end - a.start) * 1000)}
              height={16}
              className={(order.get(a.owner) ?? 0) % 2 === 0 ? 'fill-sky-500/70' : 'fill-sky-200/30'}
            >
              <title>{`s${a.owner}: ${fmtPct(a.end - a.start, 2)}`}</title>
            </rect>
          ))}
        </svg>
        {m.params.vnodes <= 4 && (
          <div className="relative mt-0.5 h-3">
            {m.arcs
              .filter((a) => a.end - a.start > 0.05)
              .map((a, i) => (
                <span
                  key={i}
                  className="absolute -translate-x-1/2 font-mono text-[9px] text-zinc-500"
                  style={{ left: `${((a.start + a.end) / 2) * 100}%` }}
                >
                  s{a.owner}
                </span>
              ))}
          </div>
        )}
      </div>
    );
  }
  return (
    <p className="font-mono text-[11px] text-zinc-500 tabular-nums">
      <span className="font-sans">Ownership: </span>
      {alive.map((r) => (
        <span key={r.id} className="mr-3 whitespace-nowrap">
          {r.id} <span className="text-zinc-300">{fmtPct(r.share)}</span>
        </span>
      ))}
    </p>
  );
}
