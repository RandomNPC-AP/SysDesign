import { useCallback, useMemo, useState, type ReactNode } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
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
import { Segmented, SelectInput, Slider, Toggle } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import {
  ALPHA_STEPS,
  CAP_STEPS,
  DEFAULT_PARAMS,
  DISK_STEPS,
  DNS_STEPS,
  EDGE_STEPS,
  GROUPS,
  INITIAL_CANVAS,
  K,
  M_STEPS,
  OBJ_STEPS,
  PARTITION,
  PB_STEPS,
  PRESETS,
  P_STEPS,
  QPS_CONTROL,
  REPAIR_STEPS,
  SCHEMES,
  SHIELD_STEPS,
  TTL_LABEL,
  TTL_STEPS,
  cacheSweep,
  edgesFor,
  fmtRate,
  makeModel,
  nodesFor,
  purgeWaterfall,
  schemeBars,
  toResult,
  waterfall,
  type CacheKey,
  type FailurePreset,
  type Hosting,
  type Model,
  type OriginType,
  type Purge,
  type PurgeType,
  type Routing,
  type Scheme,
  type SimParams,
  type View,
  type Waterfall,
} from './sim';

const CONTROLS_DELIVERY = { qps: { ...QPS_CONTROL, unit: 'req/s' }, nodeFailure: true, partition: PARTITION };
const CONTROLS_DURABILITY = { nodeFailure: true, partition: PARTITION };
const EDGES = edgesFor();

const stepIndex = (steps: readonly number[], v: number) => {
  const i = steps.indexOf(v);
  return i >= 0 ? i : 0;
};

export function Simulator() {
  const [params, setParams] = useState<SimParams>(DEFAULT_PARAMS);
  const [canvas, setCanvas] = useState<CanvasSimState>(INITIAL_CANVAS);
  const [view, setView] = useState<View>('delivery');
  const [activePreset, setActivePreset] = useState<string | null>(null);

  const set = <Key extends keyof SimParams>(key: Key, value: SimParams[Key]) => {
    setParams((p) => ({ ...p, [key]: value }));
    setActivePreset(null);
  };

  const applyPreset = (preset: FailurePreset) => {
    setParams({ ...DEFAULT_PARAMS, ...preset.params });
    setCanvas(preset.state);
    setView(preset.view);
    setActivePreset(preset.id);
  };

  const model = useMemo(() => makeModel(params), [params]);
  const simulate = useCallback((s: CanvasSimState) => toResult(model(s), view), [model, view]);
  const current = model(canvas);
  const nodes = useMemo(() => nodesFor(current), [current]);
  const panel = useCallback((s: CanvasSimState) => <Panel m={model(s)} s={s} view={view} />, [model, view]);

  const p = params;
  const active = PRESETS.find((pr) => pr.id === activePreset);
  const delivery = view === 'delivery';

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
        title="Edge & Origin Lab"
        description={
          <>
            Users in three regions reach edge PoP fleets (one node per region stands for P identical PoPs) through GeoDNS or
            anycast; misses go to an origin shield near the origin, then to an object store whose fragments live in three
            AZs. Requests are independent over a Zipf catalog with the same popularity in every region; hit ratios come from
            the Che approximation for LRU plus a TTL bound; RTTs and prices are indicative. A steady-state closed form, not a
            trace-driven cache simulation. Failing an AZ in the Delivery view affects origin availability through the
            selected redundancy scheme.
          </>
        }
        nodes={nodes}
        edges={EDGES}
        groups={GROUPS}
        height={420}
        controls={delivery ? CONTROLS_DELIVERY : CONTROLS_DURABILITY}
        simulate={simulate}
        state={canvas}
        onStateChange={(s) => {
          setCanvas(s);
          setActivePreset(null);
        }}
        onReset={() => {
          setParams(DEFAULT_PARAMS);
          setView('delivery');
          setActivePreset(null);
        }}
        extraControls={
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <Segmented<View>
                label="View"
                value={view}
                onChange={(v) => {
                  setView(v);
                  setActivePreset(null);
                }}
                options={[
                  { value: 'delivery', label: 'Delivery' },
                  { value: 'durability', label: 'Durability' },
                ]}
              />
              {delivery ? (
                <>
                  <Slider
                    label="Edge cache size per PoP"
                    value={stepIndex(EDGE_STEPS, p.edgePct)}
                    min={0}
                    max={EDGE_STEPS.length - 1}
                    onChange={(i) => set('edgePct', EDGE_STEPS[i])}
                    format={(i) => `${EDGE_STEPS[i]}% of catalog`}
                  />
                  <Toggle label="Origin shield" checked={p.shield} onChange={(v) => set('shield', v)} />
                  <Segmented<Routing>
                    label="Edge routing"
                    value={p.routing}
                    onChange={(v) => set('routing', v)}
                    options={[
                      { value: 'geodns', label: 'GeoDNS' },
                      { value: 'anycast', label: 'Anycast' },
                    ]}
                  />
                  <SelectInput<Purge>
                    label="Purge event"
                    value={p.purge}
                    onChange={(v) => set('purge', v)}
                    options={[
                      { value: 'none', label: 'None' },
                      { value: 'one', label: 'One URL' },
                      { value: 'tag', label: 'Tag (1% of objects)' },
                      { value: 'all', label: 'Purge all (/*)' },
                    ]}
                  />
                </>
              ) : (
                <>
                  <Slider
                    label="Stored data (logical)"
                    value={stepIndex(PB_STEPS, p.storedPB)}
                    min={0}
                    max={PB_STEPS.length - 1}
                    onChange={(i) => set('storedPB', PB_STEPS[i])}
                    format={(i) => `${PB_STEPS[i]} PB`}
                  />
                  <SelectInput<Scheme>
                    label="Redundancy scheme"
                    value={p.scheme}
                    onChange={(v) => set('scheme', v)}
                    options={(Object.keys(SCHEMES) as Scheme[]).map((s) => ({ value: s, label: SCHEMES[s].label }))}
                  />
                  <Segmented<'8' | '20' | '30'>
                    label="Disk size (TB)"
                    value={String(p.diskTB) as '8' | '20' | '30'}
                    onChange={(v) => set('diskTB', Number(v))}
                    options={DISK_STEPS.map((d) => ({ value: String(d) as '8' | '20' | '30', label: String(d) }))}
                  />
                  <Slider
                    label="Repair bandwidth (cluster)"
                    value={stepIndex(REPAIR_STEPS, p.repairGBs)}
                    min={0}
                    max={REPAIR_STEPS.length - 1}
                    onChange={(i) => set('repairGBs', REPAIR_STEPS[i])}
                    format={(i) => `${REPAIR_STEPS[i]} GB/s`}
                  />
                </>
              )}
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-2 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
                <Group label="Catalog & cache">
                  <Segmented<'200000' | '2000000' | '20000000'>
                    label="Catalog size M"
                    value={String(p.M) as '200000' | '2000000' | '20000000'}
                    onChange={(v) => set('M', Number(v))}
                    options={M_STEPS.map((x) => ({ value: String(x) as '200000' | '2000000' | '20000000', label: fmtRate(x) }))}
                  />
                  <Slider
                    label="Zipf α"
                    value={stepIndex(ALPHA_STEPS, p.alpha)}
                    min={0}
                    max={ALPHA_STEPS.length - 1}
                    onChange={(i) => set('alpha', ALPHA_STEPS[i])}
                    format={(i) => ALPHA_STEPS[i].toFixed(1)}
                  />
                  <Segmented<'1' | '10' | '40'>
                    label="PoPs per region P"
                    value={String(p.P) as '1' | '10' | '40'}
                    onChange={(v) => set('P', Number(v))}
                    options={P_STEPS.map((x) => ({ value: String(x) as '1' | '10' | '40', label: String(x) }))}
                  />
                  <Segmented<'300' | '3600' | '86400' | '604800'>
                    label="Edge TTL"
                    value={String(p.ttlS) as '300' | '3600' | '86400' | '604800'}
                    onChange={(v) => set('ttlS', Number(v))}
                    options={TTL_STEPS.map((x) => ({ value: String(x) as '300' | '3600' | '86400' | '604800', label: TTL_LABEL[x] }))}
                  />
                  <Slider
                    label="Shield size"
                    value={stepIndex(SHIELD_STEPS, p.shieldPct)}
                    min={0}
                    max={SHIELD_STEPS.length - 1}
                    onChange={(i) => set('shieldPct', SHIELD_STEPS[i])}
                    format={(i) => `${SHIELD_STEPS[i]}% of catalog`}
                    disabled={!p.shield}
                    disabledText="off"
                  />
                  <Segmented<'20' | '200' | '2000'>
                    label="Mean object size (KB)"
                    value={String(p.objKB) as '20' | '200' | '2000'}
                    onChange={(v) => set('objKB', Number(v))}
                    options={OBJ_STEPS.map((x) => ({ value: String(x) as '20' | '200' | '2000', label: fmtRate(x) }))}
                  />
                  <Segmented<CacheKey>
                    label="Cache key"
                    value={p.cacheKey}
                    onChange={(v) => set('cacheKey', v)}
                    options={[
                      { value: 'normalised', label: 'Normalised' },
                      { value: 'signature', label: 'Includes signature/query' },
                    ]}
                  />
                </Group>
                <Group label="Purge & fill">
                  {p.purge === 'none' ? (
                    <NotApplicable label="Purge type" text="n/a (no purge)" />
                  ) : (
                    <Segmented<PurgeType>
                      label="Purge type"
                      value={p.purgeType}
                      onChange={(v) => set('purgeType', v)}
                      options={[
                        { value: 'hard', label: 'Hard (delete)' },
                        { value: 'soft', label: 'Soft (mark stale, revalidate)' },
                      ]}
                    />
                  )}
                  <Toggle label="Request collapsing" checked={p.collapsing} onChange={(v) => set('collapsing', v)} />
                  <Toggle label="Serve stale on origin error" checked={p.staleOnError} onChange={(v) => set('staleOnError', v)} />
                </Group>
                <Group label="Origin">
                  <SelectInput<OriginType>
                    label="Origin type"
                    value={p.originType}
                    onChange={(v) => set('originType', v)}
                    options={[
                      { value: 's3One', label: 'S3, one prefix (11,000 GET/s)' },
                      { value: 's3Hashed', label: 'S3, 8 hashed prefixes (88,000 GET/s)' },
                      { value: 'fleet', label: 'App origin fleet (60,000 req/s)' },
                    ]}
                  />
                  <Segmented<Hosting>
                    label="Origin hosting"
                    value={p.hosting}
                    onChange={(v) => set('hosting', v)}
                    options={[
                      { value: 'same', label: 'Same cloud as CDN ($0/GB)' },
                      { value: 'other', label: 'Other cloud / on-prem ($0.09/GB)' },
                    ]}
                  />
                  {!delivery && (
                    <Segmented<'temporary' | 'permanent'>
                      label="AZ failure type"
                      value={p.azPermanent ? 'permanent' : 'temporary'}
                      onChange={(v) => set('azPermanent', v === 'permanent')}
                      options={[
                        { value: 'temporary', label: 'Temporary outage' },
                        { value: 'permanent', label: 'Permanent loss' },
                      ]}
                    />
                  )}
                </Group>
                <Group label="Routing">
                  <Slider
                    label="DNS TTL"
                    value={stepIndex(DNS_STEPS, p.dnsTtl)}
                    min={0}
                    max={DNS_STEPS.length - 1}
                    onChange={(i) => set('dnsTtl', DNS_STEPS[i])}
                    format={(i) => `${DNS_STEPS[i]} s`}
                    disabled={p.routing !== 'geodns'}
                    disabledText="n/a (anycast)"
                  />
                  <Slider
                    label="Edge capacity per region"
                    value={stepIndex(CAP_STEPS, p.edgeCap)}
                    min={0}
                    max={CAP_STEPS.length - 1}
                    onChange={(i) => set('edgeCap', CAP_STEPS[i])}
                    format={(i) => `${fmtRate(CAP_STEPS[i])} req/s`}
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
// Panel (spec §2.7)

const SKY = '#38bdf8';
const EMERALD = '#34d399';
const AMBER = '#fbbf24';
const ROSE = '#fb7185';
const GRID = '#27272a';
const AXIS = '#52525b';
const TOOLTIP = { background: '#09090b', border: '1px solid #27272a', fontSize: 11 };

function WaterfallBar({ title, w }: { title: string; w: Waterfall }) {
  const pct = (v: number) => `${(Math.max(v, 0) * 100).toFixed(1)}%`;
  return (
    <div>
      <p className="mb-1 text-[11px] text-zinc-400">{title}</p>
      <div className="flex h-5 w-full overflow-hidden rounded border border-zinc-800 bg-zinc-800/40">
        <div style={{ width: pct(w.edge) }} className="bg-emerald-500/70" title="edge hits" />
        <div style={{ width: pct(w.shield) }} className="bg-sky-500/70" title="shield hits" />
        <div style={{ width: pct(w.origin) }} className="bg-amber-500/70" title="origin fetches" />
        <div style={{ width: pct(w.err) }} className="bg-rose-500/80" title="errors" />
      </div>
      <div className="mt-1 flex flex-wrap gap-x-4 font-mono text-[10px] tabular-nums">
        <span className="text-emerald-300">edge {pct(w.edge)}</span>
        <span className="text-sky-300">shield {pct(w.shield)}</span>
        <span className="text-amber-300">origin {pct(w.origin)}</span>
        <span className="text-rose-300">errors {pct(w.err)}</span>
      </div>
    </div>
  );
}

function Panel({ m, s, view }: { m: Model; s: CanvasSimState; view: View }) {
  const p = m.params;
  const wf = useMemo(() => waterfall(m), [m]);
  const pwf = useMemo(() => purgeWaterfall(m), [m]);
  const sweepData = useMemo(() => (view === 'delivery' ? cacheSweep(p, s) : []), [p, s, view]);
  const bars = useMemo(() => (view === 'durability' ? schemeBars(p) : []), [p, view]);

  return (
    <div className="space-y-3">
      <div className="space-y-2 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
        <p className="text-[11px] font-medium text-zinc-300">Where requests are served</p>
        <WaterfallBar title="Steady state" w={wf} />
        {pwf && <WaterfallBar title="First second after the purge" w={pwf} />}
      </div>

      <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
        {view === 'delivery' ? (
          <>
            <p className="text-[11px] font-medium text-zinc-300">Origin req/s vs edge cache size</p>
            <p className="mb-1 text-[10px] text-zinc-500">log axes, y floor 1 · amber line = origin capacity · sky line = current size</p>
            <div className="h-48">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={sweepData} margin={{ top: 6, right: 8, bottom: 0, left: -4 }}>
                  <CartesianGrid stroke={GRID} vertical={false} />
                  <XAxis dataKey="pct" scale="log" type="number" domain={[0.5, 100]} ticks={[0.5, 1, 5, 20, 100]} stroke={AXIS} fontSize={10} tickFormatter={(v: number) => `${v}%`} />
                  <YAxis scale="log" domain={[1, 'auto']} allowDataOverflow stroke={AXIS} fontSize={10} tickFormatter={(v: number) => fmtRate(v)} />
                  <Tooltip contentStyle={TOOLTIP} labelFormatter={(v) => `edge cache ${v}% of catalog`} formatter={(v, name) => [`${fmtRate(Number(v))}/s`, String(name)]} />
                  <Legend wrapperStyle={{ fontSize: 10 }} />
                  <ReferenceLine y={m.cap} stroke={AMBER} strokeDasharray="4 3" />
                  <ReferenceLine x={p.edgePct} stroke={SKY} strokeDasharray="4 3" />
                  <Line dataKey="withShield" name="Origin req/s (shield on)" stroke={EMERALD} dot={false} strokeWidth={1.5} isAnimationActive={false} />
                  <Line dataKey="noShield" name="Origin req/s (shield off)" stroke={ROSE} dot={false} strokeWidth={1.5} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </>
        ) : (
          <>
            <p className="text-[11px] font-medium text-zinc-300">Raw storage and disk-repair time by scheme</p>
            <p className="mb-1 text-[10px] text-zinc-500">
              {fmtRate(p.storedPB)} PB logical · {p.diskTB} TB disks · {p.repairGBs} GB/s repair · log axis, floor 1
            </p>
            <div className="h-48">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={bars} margin={{ top: 6, right: 8, bottom: 0, left: -4 }}>
                  <CartesianGrid stroke={GRID} vertical={false} />
                  <XAxis dataKey="label" stroke={AXIS} fontSize={10} />
                  <YAxis scale="log" domain={[1, 'auto']} allowDataOverflow stroke={AXIS} fontSize={10} tickFormatter={(v: number) => fmtRate(v)} />
                  <Tooltip cursor={{ fill: '#27272a55' }} contentStyle={TOOLTIP} formatter={(v, name) => [fmtRate(Number(v)), String(name)]} />
                  <Legend wrapperStyle={{ fontSize: 10 }} />
                  <Bar dataKey="rawPB" name="Raw PB" fill={SKY} fillOpacity={0.7} isAnimationActive={false} />
                  <Bar dataKey="repairH" name="Disk repair (h)" fill={AMBER} fillOpacity={0.7} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </>
        )}
      </div>

      <p className="text-[11px] leading-relaxed text-zinc-500">
        Indicative; verify against current docs. LRU hit ratio from the Che approximation over {m.bins.n.length} geometric
        popularity bins, bounded by λT/(1 + λT) for the TTL. RTT client→edge {K.RTT_CLIENT_EDGE} ms; origin service {K.ORIGIN_MS} ms
        at low load; BGP convergence {K.BGP_CONV_S} s; health-check detection {K.HC_DETECT_S} s; CDN ${K.CDN_PER_GB}/GB; monthly cost uses
        {' '}{K.AVG_TO_PEAK * 100}% of the slider rate. All regions share one popularity distribution.
      </p>
    </div>
  );
}
