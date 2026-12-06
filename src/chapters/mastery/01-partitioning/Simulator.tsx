import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Compass, Minus, Plus, Zap } from 'lucide-react';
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

function zipfRegime(s: number): string {
  if (s <= 0) return 'uniform — every key gets equal traffic';
  if (s < 0.65) return 'mild skew — popular keys are slightly busier';
  if (s <= 1.0) return 'typical web skew — top keys take a heavy share';
  return 'heavy / celebrity skew — a few keys dominate traffic';
}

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
      <div className="rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-xs">
        <p className="mb-1.5 flex items-center gap-1.5 font-medium text-zinc-200">
          <Compass className="size-3.5 text-sky-400 opacity-80" /> Try this in 60 seconds
        </p>
        <ol className="space-y-1 text-[11px] leading-snug text-zinc-400">
          <li>
            <span className="font-mono text-zinc-500">1.</span> Click <strong className="text-zinc-200">Celebrity like-counter</strong>, then toggle <strong className="text-zinc-200">Salt hot keys</strong> — watch <em>Hottest shard</em> drop while <em>Read amplification</em> climbs.
          </li>
          <li>
            <span className="font-mono text-zinc-500">2.</span> Click <strong className="text-zinc-200">Resize the mod-N cache</strong> (~89% moved), switch <strong className="text-zinc-200">Placement → Consistent hash</strong>, then click <strong className="font-mono text-zinc-200">+1</strong> — watch <em>Keys moved</em> plunge to ~10%.
          </li>
          <li>
            <span className="font-mono text-zinc-500">3.</span> Click <strong className="text-zinc-200">The &apos;now&apos; partition</strong> — notice <em>Range-scan fan-out</em> stays <span className="font-mono text-zinc-200">1</span> shard while 100% of writes pin <span className="font-mono text-zinc-200">s8</span>.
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
        title="Shard Ring Lab"
        description={
          <>
            Clients → router → up to 12 shards; the router reads a versioned partition map. Click any shard to simulate
            a crash (it drops out of the ownership map, as in a cache tier or after failover). Hover any dotted metric
            or readout label for a plain-English explanation. Replicas are out of scope (see B2); this shows
            primary-ownership load only.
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
          <div className="space-y-3">
            <div className="grid gap-3 md:grid-cols-2">
              <ControlField helper="Rule that assigns every key to a shard. Switch schemes after changing N to compare how much data moves.">
                <Segmented<Scheme>
                  label="Placement"
                  value={p.scheme}
                  onChange={(v) => set('scheme', v)}
                  options={(['mod', 'range', 'ch', 'fixed'] as const).map((v) => ({
                    value: v,
                    label: SCHEME_LABEL[v],
                  }))}
                />
              </ControlField>

              <ControlField helper="Active shards in the cluster. Stepping +1 or −1 triggers a resize so you can measure keys moved and rebalance time.">
                <div className="flex flex-wrap items-center gap-2">
                  <Slider label="Nodes N" value={p.nodeCount} min={MIN_N} max={MAX_N} onChange={setN} />
                  <StepButton
                    label="Remove a node"
                    onClick={() => setN(p.nodeCount - 1)}
                    disabled={p.nodeCount <= MIN_N}
                  >
                    <Minus className="size-3.5" />1
                  </StepButton>
                  <StepButton label="Add a node" onClick={() => setN(p.nodeCount + 1)} disabled={p.nodeCount >= MAX_N}>
                    <Plus className="size-3.5" />1
                  </StepButton>
                </div>
              </ControlField>

              <ControlField
                helper={
                  <>
                    How concentrated traffic is on top keys:{' '}
                    <span className="text-zinc-400">{zipfRegime(p.zipfS)}</span>.
                  </>
                }
              >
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

              <ControlField helper="How the system reacts to a hot shard: Split moves quiet neighbor keys away; Salt spreads hot keys across k sub-keys.">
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
              </ControlField>
            </div>

            <details className="group">
              <summary className="cursor-pointer text-xs text-zinc-400 select-none hover:text-zinc-200">
                Advanced parameters (vnodes, key patterns, whale tenant, salting, rebalance, indexes, bounded loads)
              </summary>
              <div className="mt-2 grid gap-3 rounded-md border border-zinc-800 bg-zinc-950/50 p-3 md:grid-cols-2 lg:grid-cols-3">
                <ControlField helper="Tokens each server places on the hash ring. Low V (e.g. 1) creates lumpy arcs and big failover spikes; 128+ smooths ownership.">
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
                </ControlField>

                <ControlField helper="Fixed number of virtual buckets chosen up front. Scaling reassigns whole buckets to new nodes instead of re-hashing keys.">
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
                </ControlField>

                <ControlField helper="Random IDs land across all ranges; Time-ordered keys always sort highest and hammer the newest (last) shard.">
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
                </ControlField>

                <ControlField helper="Entity id spreads traffic across 1M items; tenant_id puts all of one customer’s data on one shard (creating whale-tenant risk).">
                  <Segmented<PartitionKey>
                    label="Partition key"
                    value={p.partitionKey}
                    onChange={(v) => set('partitionKey', v)}
                    options={[
                      { value: 'entity', label: 'Entity id' },
                      { value: 'tenant', label: 'tenant_id' },
                    ]}
                  />
                </ControlField>

                <ControlField helper="Share of total cluster QPS generated by your single largest customer when sharding by tenant_id.">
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
                </ControlField>

                <ControlField helper="Percentage of ops that are writes (vs. reads). Drives time-range append heat, global-index load, and write-salting savings.">
                  <Slider
                    label="Write fraction"
                    value={Math.round(p.writeFraction * 100)}
                    min={0}
                    max={100}
                    onChange={(v) => set('writeFraction', v / 100)}
                    format={(v) => `${v}%`}
                  />
                </ControlField>

                <ControlField helper="Number of sub-keys a hot key is split into. Divides hot writes by k, but multiplies full reads by up to k.">
                  <Slider
                    label="Salt factor k"
                    value={p.saltK}
                    min={2}
                    max={32}
                    onChange={(v) => set('saltK', v)}
                    disabled={p.mitigation !== 'salt'}
                    disabledText="salt only"
                  />
                </ControlField>

                <ControlField helper="Percent of a salted whale tenant’s reads that must query across all k sub-keys instead of reading one sub-key.">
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
                </ControlField>

                <ControlField helper="Max ops/s one shard handles cleanly. Above 80% latency rises (degraded); above 100% requests throttle.">
                  <Slider
                    label="Shard capacity C"
                    value={p.capacity}
                    min={5_000}
                    max={100_000}
                    step={5_000}
                    onChange={(v) => set('capacity', v)}
                    format={(v) => `${fmtRate(v)}/s`}
                  />
                </ControlField>

                <ControlField helper="Total data stored across all shards. Larger datasets mean more GB copied and longer rebalance windows.">
                  <Slider
                    label="Dataset size D"
                    value={p.datasetGB}
                    min={100}
                    max={50_000}
                    step={100}
                    onChange={(v) => set('datasetGB', v)}
                    format={(v) => fmtBytesGB(v)}
                  />
                </ControlField>

                <ControlField helper="Bandwidth cap per rebalance stream. Higher speeds finish faster but consume more shard capacity (migration tax).">
                  <Slider
                    label="Migration throttle"
                    value={p.throttleMBs}
                    min={25}
                    max={1_000}
                    step={25}
                    onChange={(v) => set('throttleMBs', v)}
                    format={(v) => `${v} MB/s`}
                  />
                </ControlField>

                <ControlField helper="Seconds routers keep using the previous shard map after a resize, causing temporary redirects for moved keys.">
                  <Slider
                    label="Routing-map propagation"
                    value={p.propS}
                    min={0}
                    max={60}
                    onChange={(v) => set('propS', v)}
                    format={(v) => `${v} s`}
                  />
                </ControlField>

                <ControlField helper="Local indexes live on each shard (zero write amp, N-shard scatter-gather reads). Global indexes are a separate partitioned table (1-shard reads, async write + hot-attribute risk).">
                  <Segmented<IndexMode>
                    label="Secondary index"
                    value={p.index}
                    onChange={(v) => set('index', v)}
                    options={[
                      { value: 'local', label: 'Local (per shard)' },
                      { value: 'global', label: 'Global (by attribute)' },
                    ]}
                  />
                </ControlField>

                <ControlField
                  className="md:col-span-2"
                  helper="Caps every node at c × mean load and overflows excess keys clockwise on the ring. Works only for caches or stateless tiers where any node can serve any key."
                >
                  {p.scheme === 'ch' ? (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                      <Toggle
                        label="Bounded-load routing (stateless / cache tier only)"
                        checked={p.boundedLoad}
                        onChange={(v) => set('boundedLoad', v)}
                      />
                      <Slider
                        label="Cap multiplier c"
                        value={Math.round(p.boundedC * 100)}
                        min={110}
                        max={200}
                        step={5}
                        onChange={(v) => set('boundedC', v / 100)}
                        format={(v) => `${(v / 100).toFixed(2)}×`}
                        disabled={!p.boundedLoad}
                        disabledText="off"
                      />
                    </div>
                  ) : (
                    <NotApplicable label="Bounded-load routing" text="consistent hash only" />
                  )}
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

function ControlField({
  helper,
  className,
  children,
}: {
  helper: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn('space-y-1', className)}>
      <div>{children}</div>
      <p className="text-[11px] leading-snug text-zinc-500">{helper}</p>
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
    <span className="text-xs text-zinc-500">
      {label}: <span className="font-mono text-zinc-600">{text}</span>
    </span>
  );
}

export function HintTerm({
  label,
  hint,
  as = 'span',
}: {
  label: string;
  hint: string;
  as?: 'dt' | 'span';
}) {
  if (as === 'dt') {
    return (
      <dt
        title={hint}
        className="cursor-help font-sans text-zinc-500 underline decoration-zinc-700 decoration-dotted underline-offset-2"
      >
        {label}
      </dt>
    );
  }
  return (
    <span
      title={hint}
      className="cursor-help text-zinc-200 underline decoration-zinc-600 decoration-dotted underline-offset-2"
    >
      {label}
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
        <div>
          <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2 text-[11px]">
            <span className="font-medium text-zinc-300">Per-shard request load (ops/s)</span>
            <span className="text-zinc-500">
              Dashed lines: <span className="font-mono text-amber-400">0.8 C</span> = warning ·{' '}
              <span className="font-mono text-rose-400">C</span> = capacity ceiling (throttling above)
            </span>
          </div>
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
        </div>
      )}

      <OwnershipStrip m={m} />

      <div className="grid gap-2 text-[11px] md:grid-cols-2">
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <p className="font-medium text-zinc-300">
            Rebalance{' '}
            {reb.hypothetical ? `(hypothetical +1 node: ${reb.from} → ${reb.to})` : `(${reb.from} → ${reb.to})`}
          </p>
          <p className="mb-1.5 text-[11px] text-zinc-500">
            Data-movement blast radius and live-traffic impact when resizing the cluster.
          </p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 font-mono text-zinc-400 tabular-nums">
            <HintTerm
              as="dt"
              label="Keys moved"
              hint="Fraction and total GB of the dataset whose owning shard changes during this resize."
            />
            <dd>
              {fmtPct(reb.movedFrac)} · {fmtBytesGB(reb.movedGB)}{' '}
              <span className="text-zinc-600">({reb.closedForm})</span>
            </dd>
            <HintTerm
              as="dt"
              label="Streams × throttle"
              hint="Parallel copy streams multiplied by the per-stream bandwidth limit, giving estimated copy duration."
            />
            <dd>
              {reb.streams} × {p.throttleMBs} MB/s → {fmtDuration(reb.seconds, reb.capped)}
            </dd>
            <HintTerm
              as="dt"
              label="Nodes touched"
              hint="How many shards must send or receive data during this resize (the operational blast radius)."
            />
            <dd>
              {reb.touched.length}{' '}
              {reb.touched.length > 0 && (
                <span className="text-zinc-600">({reb.touched.map((n) => `s${n}`).join(', ')})</span>
              )}
            </dd>
            <HintTerm
              as="dt"
              label="Migration tax"
              hint="Fraction of participating shards’ CPU/IO eaten by background copying while still serving live traffic."
            />
            <dd>
              {fmtPct(m.migrationTax, 0)} of touched shards’ capacity · hottest util during rebalance{' '}
              <span
                className={
                  m.utilDuringRebalance >= 1 ? 'text-rose-300' : m.utilDuringRebalance >= 0.8 ? 'text-amber-300' : ''
                }
              >
                {fmtPct(m.utilDuringRebalance, 0, true)}
              </span>
            </dd>
            <HintTerm
              as="dt"
              label="Stale-map redirects"
              hint="Requests per second that hit the previous shard owner before routers finish loading the new map version."
            />
            <dd>{reb.hypothetical ? '—' : `~${fmtRate(m.redirects)}/s for ${p.propS} s`}</dd>
          </dl>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <p className="font-medium text-zinc-300">
            Secondary index ({p.index === 'local' ? 'local, per shard' : 'global, by attribute'})
          </p>
          <p className="mb-1.5 text-[11px] text-zinc-500">
            {p.index === 'local'
              ? 'Each shard indexes its own rows: zero extra write cost, but queries fan out to every shard.'
              : 'A separate partitioned table keyed by the indexed column: 1-shard reads, but async writes and hot-attribute risk.'}
          </p>
          {p.index === 'local' ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 font-mono text-zinc-400 tabular-nums">
              <HintTerm
                as="dt"
                label="Query fan-out"
                hint="Number of shards a secondary-index query must contact and merge."
              />
              <dd>{m.localIndexFanout} shards</dd>
              <HintTerm
                as="dt"
                label="P(sees ≥ 1 shard’s p99)"
                hint="Probability that a scatter-gather query waits on at least one slow (99th-percentile) shard — rises rapidly with N."
              />
              <dd>
                {fmtPct(m.pSlowShard)}{' '}
                <span className="text-zinc-600">(1 − 0.99^{m.localIndexFanout}; B2’s W-of-N tail)</span>
              </dd>
              <HintTerm
                as="dt"
                label="Write amplification"
                hint="Extra network writes needed per row update to keep the secondary index current."
              />
              <dd>none (index lives with the row)</dd>
            </dl>
          ) : (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 font-mono text-zinc-400 tabular-nums">
              <HintTerm
                as="dt"
                label="Query fan-out"
                hint="Number of index partitions contacted when querying by the indexed attribute."
              />
              <dd>1 index partition</dd>
              <HintTerm
                as="dt"
                label="Write amplification"
                hint="Extra asynchronous cross-shard write required whenever an indexed column changes."
              />
              <dd>+1 partitioned write per indexed update (async)</dd>
              <HintTerm
                as="dt"
                label="Hottest index partition"
                hint="Write QPS hitting the single busiest global-index partition (driven by the most common attribute value)."
              />
              <dd className={m.globalIndexHotLoad >= C ? 'text-rose-300' : ''}>
                {fmtRate(m.globalIndexHotLoad)}/s writes{' '}
                <span className="text-zinc-600">(writes × top attribute share {fmtPct(m.topShare)})</span>
              </dd>
            </dl>
          )}
          <p
            className="mt-1.5 text-zinc-500"
            title="Number of shards an ordered range query (such as a time window) must scan."
          >
            <span className="cursor-help underline decoration-zinc-700 decoration-dotted underline-offset-2">
              Range-scan fan-out
            </span>
            : <span className="font-mono text-zinc-300">{m.rangeFanout}</span>{' '}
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
        <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2 text-[11px] text-zinc-500">
          <span>
            Ring ownership (0 → 1), {m.params.vnodes} vnode{m.params.vnodes === 1 ? '' : 's'} per node · min{' '}
            <span className="font-mono text-zinc-300">{fmtPct(m.ownershipMin)}</span> · max{' '}
            <span className="font-mono text-zinc-300">{fmtPct(m.ownershipMax)}</span>
          </span>
          <span>Each bar is one token arc (hover to inspect owner); wide min–max gap = lumpy ring.</span>
        </div>
        <svg
          className="h-4 w-full"
          viewBox="0 0 1000 16"
          preserveAspectRatio="none"
          role="img"
          aria-label="Ring ownership"
        >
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
    <div className="space-y-0.5">
      <p className="font-mono text-[11px] text-zinc-500 tabular-nums">
        <span className="font-sans">Keyspace ownership: </span>
        {alive.map((r) => (
          <span key={r.id} className="mr-3 whitespace-nowrap">
            {r.id} <span className="text-zinc-300">{fmtPct(r.share)}</span>
          </span>
        ))}
      </p>
      <p className="text-[11px] text-zinc-500">
        Share of the keyspace assigned to each live shard — even keyspace ownership does not stop a single hot key from
        overloading its shard.
      </p>
    </div>
  );
}
