import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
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
import { Compass, Zap } from 'lucide-react';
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
  fmtDur,
  fmtMs,
  fmtPct,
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

/**
 * Reusable dotted-underline term with a fixed-position dark tooltip.
 * Safe inside overflow-x-auto tables and <dl> readouts; supports hover and keyboard focus.
 */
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
  const [pos, setPos] = useState<{ top: number; left: number; below: boolean } | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  const show = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const below = rect.top < 110;
    const maxLeft = typeof window !== 'undefined' ? window.innerWidth - 280 : rect.left;
    const left = Math.max(12, Math.min(rect.left, maxLeft));
    setPos({ top: below ? rect.bottom + 6 : rect.top - 6, left, below });
  };

  const hide = () => setPos(null);

  const sharedProps = {
    tabIndex: 0,
    onMouseEnter: show,
    onMouseLeave: hide,
    onFocus: show,
    onBlur: hide,
    'aria-label': `${typeof children === 'string' ? children : 'Term'}: ${hint}`,
    className: cn(
      'inline cursor-help border-b border-dotted border-zinc-500/80 transition-colors hover:border-sky-400 hover:text-zinc-100 focus:border-sky-400 focus:outline-none',
      className,
    ),
  };

  const tooltip = pos && (
    <span
      role="tooltip"
      style={{
        position: 'fixed',
        top: pos.top,
        left: pos.left,
        transform: pos.below ? 'translateY(0)' : 'translateY(-100%)',
      }}
      className="pointer-events-none z-50 block w-64 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-left text-[11px] font-normal leading-relaxed text-zinc-200"
    >
      {hint}
    </span>
  );

  if (as === 'dt') {
    return (
      <dt
        ref={(el) => {
          triggerRef.current = el;
        }}
        {...sharedProps}
      >
        {children}
        {tooltip}
      </dt>
    );
  }

  return (
    <span
      ref={(el) => {
        triggerRef.current = el;
      }}
      {...sharedProps}
    >
      {children}
      {tooltip}
    </span>
  );
}

function ControlField({ helper, children, className }: { helper: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('min-w-[180px] flex-1 basis-[210px] rounded-md border border-zinc-800/80 bg-zinc-900/30 px-2.5 py-2', className)}>
      <div>{children}</div>
      <p className="mt-1 text-[11px] leading-snug text-zinc-500">{helper}</p>
    </div>
  );
}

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
      <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 px-3.5 py-2.5">
        <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-zinc-200">
          <Compass className="size-3.5 text-sky-400" /> Try this in 60 seconds
        </p>
        <ol className="space-y-1 text-xs leading-relaxed text-zinc-400">
          <li className="flex gap-2">
            <span className="font-mono text-[11px] tabular-nums text-sky-400">1.</span>
            <span>
              <span className="text-zinc-200">Purge blast radius:</span> Click{' '}
              <span className="text-amber-300">Purge everything on deploy</span> to blow past the{' '}
              <span className="font-mono tabular-nums text-zinc-200">60k/s</span> origin cap, then toggle{' '}
              <span className="text-zinc-200">Origin shield</span> + <span className="text-zinc-200">Request collapsing</span> (or{' '}
              <span className="text-zinc-200">Soft</span> / <span className="text-zinc-200">Tag</span> purge) and watch peak origin QPS collapse.
            </span>
          </li>
          <li className="flex gap-2">
            <span className="font-mono text-[11px] tabular-nums text-sky-400">2.</span>
            <span>
              <span className="text-zinc-200">Edge failover &amp; gray failure:</span> Click{' '}
              <span className="text-amber-300">Edge PoP dark behind a 1-hour DNS TTL</span> to see millions of failed EU requests, then switch{' '}
              <span className="text-zinc-200">Edge routing</span> to <span className="text-zinc-200">Anycast</span>—or click{' '}
              <span className="text-zinc-200">Cut Edge EU</span> to trigger a gray failure and test <span className="text-zinc-200">Serve stale on origin error</span>.
            </span>
          </li>
          <li className="flex gap-2">
            <span className="font-mono text-[11px] tabular-nums text-sky-400">3.</span>
            <span>
              <span className="text-zinc-200">Erasure-coding geometry:</span> Click{' '}
              <span className="text-amber-300">RS(10,4) striped over three AZs</span> to watch losing AZ a make{' '}
              <span className="font-mono tabular-nums text-zinc-200">67%</span> of stripes unreadable (<span className="font-mono tabular-nums">5 &gt; m = 4</span>), then compare{' '}
              <span className="text-zinc-200">RS(6,3)</span> (<span className="font-mono tabular-nums">1.5×</span>, AZ-safe) vs.{' '}
              <span className="text-zinc-200">3× replication</span> (<span className="font-mono tabular-nums">3.0×</span>, fast disk repair).
            </span>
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
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-stretch gap-2">
              <ControlField helper="Switch between live CDN routing & purges vs. object-store erasure coding & AZ survival.">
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
              </ControlField>
              {delivery ? (
                <>
                  <ControlField helper="Share of the catalog each edge PoP fits in cache before LRU evicts colder objects.">
                    <Slider
                      label="Edge cache size per PoP"
                      value={stepIndex(EDGE_STEPS, p.edgePct)}
                      min={0}
                      max={EDGE_STEPS.length - 1}
                      onChange={(i) => set('edgePct', EDGE_STEPS[i])}
                      format={(i) => `${EDGE_STEPS[i]}% of catalog`}
                    />
                  </ControlField>
                  <ControlField helper="Central mid-tier cache near origin that collapses duplicate misses across all global PoPs.">
                    <Toggle label="Origin shield" checked={p.shield} onChange={(v) => set('shield', v)} />
                  </ControlField>
                  <ControlField helper="GeoDNS fails over on resolver TTL; Anycast withdraws BGP routes in seconds (~20% suboptimal paths).">
                    <Segmented<Routing>
                      label="Edge routing"
                      value={p.routing}
                      onChange={(v) => set('routing', v)}
                      options={[
                        { value: 'geodns', label: 'GeoDNS' },
                        { value: 'anycast', label: 'Anycast' },
                      ]}
                    />
                  </ControlField>
                  <ControlField helper="Invalidate one object, a 1% tag group, or everything (/*) to measure the origin refill spike.">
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
                  </ControlField>
                </>
              ) : (
                <>
                  <ControlField helper="Unique user data before replication or parity overhead; drives raw disk cost and AZ rebuild volume.">
                    <Slider
                      label="Stored data (logical)"
                      value={stepIndex(PB_STEPS, p.storedPB)}
                      min={0}
                      max={PB_STEPS.length - 1}
                      onChange={(i) => set('storedPB', PB_STEPS[i])}
                      format={(i) => `${PB_STEPS[i]} PB`}
                    />
                  </ControlField>
                  <ControlField helper="Sets disk overhead and parity count m; an AZ outage stays readable only when fragments/AZ ≤ m.">
                    <SelectInput<Scheme>
                      label="Redundancy scheme"
                      value={p.scheme}
                      onChange={(v) => set('scheme', v)}
                      options={(Object.keys(SCHEMES) as Scheme[]).map((s) => ({ value: s, label: SCHEMES[s].label }))}
                    />
                  </ControlField>
                  <ControlField helper="Size of one failed drive; larger drives multiply erasure-coded repair reads (k × disk size).">
                    <Segmented<'8' | '20' | '30'>
                      label="Disk size (TB)"
                      value={String(p.diskTB) as '8' | '20' | '30'}
                      onChange={(v) => set('diskTB', Number(v))}
                      options={DISK_STEPS.map((d) => ({ value: String(d) as '8' | '20' | '30', label: String(d) }))}
                    />
                  </ControlField>
                  <ControlField helper="Background cluster throughput reserved for rebuilding lost fragments without hurting live reads.">
                    <Slider
                      label="Repair bandwidth (cluster)"
                      value={stepIndex(REPAIR_STEPS, p.repairGBs)}
                      min={0}
                      max={REPAIR_STEPS.length - 1}
                      onChange={(i) => set('repairGBs', REPAIR_STEPS[i])}
                      format={(i) => `${REPAIR_STEPS[i]} GB/s`}
                    />
                  </ControlField>
                </>
              )}
            </div>

            <details className="group">
              <summary className="cursor-pointer text-xs text-zinc-400 select-none hover:text-zinc-200">
                Advanced parameters (catalog, purge behavior, origin limits, routing)
              </summary>
              <div className="mt-2 space-y-3 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2.5">
                <Group label="Catalog & cache">
                  <ControlField helper="Total unique objects in the bucket; larger catalogs dilute per-PoP cache residency.">
                    <Segmented<'200000' | '2000000' | '20000000'>
                      label="Catalog size M"
                      value={String(p.M) as '200000' | '2000000' | '20000000'}
                      onChange={(v) => set('M', Number(v))}
                      options={M_STEPS.map((x) => ({ value: String(x) as '200000' | '2000000' | '20000000', label: fmtRate(x) }))}
                    />
                  </ControlField>
                  <ControlField helper="Popularity skew: higher α means a tiny slice of hot objects absorbs almost all requests.">
                    <Slider
                      label="Zipf α"
                      value={stepIndex(ALPHA_STEPS, p.alpha)}
                      min={0}
                      max={ALPHA_STEPS.length - 1}
                      onChange={(i) => set('alpha', ALPHA_STEPS[i])}
                      format={(i) => ALPHA_STEPS[i].toFixed(1)}
                    />
                  </ControlField>
                  <ControlField helper="Independent edge PoPs per continent; more PoPs lower RTT but multiply unshielded misses.">
                    <Segmented<'1' | '10' | '40'>
                      label="PoPs per region P"
                      value={String(p.P) as '1' | '10' | '40'}
                      onChange={(v) => set('P', Number(v))}
                      options={P_STEPS.map((x) => ({ value: String(x) as '1' | '10' | '40', label: String(x) }))}
                    />
                  </ControlField>
                  <ControlField helper="Max lifetime before re-fetching; short TTLs expire long-tail items before their next hit.">
                    <Segmented<'300' | '3600' | '86400' | '604800'>
                      label="Edge TTL"
                      value={String(p.ttlS) as '300' | '3600' | '86400' | '604800'}
                      onChange={(v) => set('ttlS', Number(v))}
                      options={TTL_STEPS.map((x) => ({ value: String(x) as '300' | '3600' | '86400' | '604800', label: TTL_LABEL[x] }))}
                    />
                  </ControlField>
                  <ControlField helper="Fraction of the catalog held by the regional shield across all merged edge misses.">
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
                  </ControlField>
                  <ControlField helper="Average payload size per object; scales egress Gbps and monthly bandwidth spend.">
                    <Segmented<'20' | '200' | '2000'>
                      label="Mean object size (KB)"
                      value={String(p.objKB) as '20' | '200' | '2000'}
                      onChange={(v) => set('objKB', Number(v))}
                      options={OBJ_STEPS.map((x) => ({ value: String(x) as '20' | '200' | '2000', label: fmtRate(x) }))}
                    />
                  </ControlField>
                  <ControlField helper="Normalised ignores auth/tracking params; including signatures makes every URL a 0%-hit miss.">
                    <Segmented<CacheKey>
                      label="Cache key"
                      value={p.cacheKey}
                      onChange={(v) => set('cacheKey', v)}
                      options={[
                        { value: 'normalised', label: 'Normalised' },
                        { value: 'signature', label: 'Includes signature/query' },
                      ]}
                    />
                  </ControlField>
                </Group>
                <Group label="Purge & fill">
                  {p.purge === 'none' ? (
                    <ControlField helper="Select a Purge event above to compare Hard deletion vs. Soft stale revalidation.">
                      <NotApplicable label="Purge type" text="n/a (no purge)" />
                    </ControlField>
                  ) : (
                    <ControlField helper="Hard deletes cached copies immediately; Soft serves stale while revalidating via 304.">
                      <Segmented<PurgeType>
                        label="Purge type"
                        value={p.purgeType}
                        onChange={(v) => set('purgeType', v)}
                        options={[
                          { value: 'hard', label: 'Hard (delete)' },
                          { value: 'soft', label: 'Soft (mark stale, revalidate)' },
                        ]}
                      />
                    </ControlField>
                  )}
                  <ControlField helper="Merges simultaneous cache misses for the same key into 1 upstream fetch (stops 1 + λ·L herds).">
                    <Toggle label="Request collapsing" checked={p.collapsing} onChange={(v) => set('collapsing', v)} />
                  </ControlField>
                  <ControlField helper="Serves expired-but-resident copies during origin 5xx or edge gray failures instead of errors.">
                    <Toggle label="Serve stale on origin error" checked={p.staleOnError} onChange={(v) => set('staleOnError', v)} />
                  </ControlField>
                </Group>
                <Group label="Origin">
                  <ControlField helper="Sets origin req/s ceiling: one S3 prefix caps near 11k GET/s before returning 503 Slow Down.">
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
                  </ControlField>
                  <ControlField helper="Same-cloud origin fetches are typically $0/GB; cross-cloud or on-prem pays internet egress.">
                    <Segmented<Hosting>
                      label="Origin hosting"
                      value={p.hosting}
                      onChange={(v) => set('hosting', v)}
                      options={[
                        { value: 'same', label: 'Same cloud as CDN ($0/GB)' },
                        { value: 'other', label: 'Other cloud / on-prem ($0.09/GB)' },
                      ]}
                    />
                  </ControlField>
                  {!delivery && (
                    <ControlField helper="Temporary outages heal when the AZ returns; permanent loss requires full cross-AZ rebuilds.">
                      <Segmented<'temporary' | 'permanent'>
                        label="AZ failure type"
                        value={p.azPermanent ? 'permanent' : 'temporary'}
                        onChange={(v) => set('azPermanent', v === 'permanent')}
                        options={[
                          { value: 'temporary', label: 'Temporary outage' },
                          { value: 'permanent', label: 'Permanent loss' },
                        ]}
                      />
                    </ControlField>
                  )}
                </Group>
                <Group label="Routing">
                  <ControlField helper="How long recursive DNS resolvers cache edge IPs under GeoDNS; directly bounds failover lag.">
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
                  </ControlField>
                  <ControlField helper="Max req/s each continental edge fleet absorbs before shedding traffic rerouted from a dark neighbor.">
                    <Slider
                      label="Edge capacity per region"
                      value={stepIndex(CAP_STEPS, p.edgeCap)}
                      min={0}
                      max={CAP_STEPS.length - 1}
                      onChange={(i) => set('edgeCap', CAP_STEPS[i])}
                      format={(i) => `${fmtRate(CAP_STEPS[i])} req/s`}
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
      <div className="flex flex-wrap items-stretch gap-2">{children}</div>
    </div>
  );
}

function NotApplicable({ label, text }: { label: string; text: string }) {
  return (
    <span className="text-xs text-zinc-500">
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

const ORIGIN_LABEL: Record<OriginType, string> = {
  s3One: 'S3 single prefix',
  s3Hashed: 'S3 8 hashed prefixes',
  fleet: 'App origin fleet',
};

function ReadoutCard({
  label,
  hint,
  value,
  subtitle,
  tone = 'neutral',
}: {
  label: string;
  hint: string;
  value: string;
  subtitle: string;
  tone?: 'neutral' | 'ok' | 'warn' | 'bad';
}) {
  const toneClass =
    tone === 'ok'
      ? 'text-emerald-300'
      : tone === 'warn'
        ? 'text-amber-300'
        : tone === 'bad'
          ? 'text-rose-300'
          : 'text-zinc-100';

  return (
    <div className="rounded-md border border-zinc-800 bg-zinc-950/60 px-2.5 py-2">
      <HintTerm as="dt" hint={hint} className="text-[11px] text-zinc-400">
        {label}
      </HintTerm>
      <dd className={cn('mt-0.5 font-mono text-xs font-medium tabular-nums', toneClass)}>{value}</dd>
      <dd className="mt-0.5 text-[10px] leading-snug text-zinc-500">{subtitle}</dd>
    </div>
  );
}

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

  const maxFragsPerAz = Math.max(...m.dur.info.cases.flatMap((c) => c.frags));
  const azSafe = maxFragsPerAz <= m.dur.info.m;
  const overOriginCap = m.originRps > m.cap;
  const purgeOverCap = p.purge !== 'none' && m.originPeak > m.cap;

  return (
    <div className="space-y-3">
      <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {view === 'delivery' ? (
          <>
            <ReadoutCard
              label="Tiered offload"
              hint="Origin share = (1 − H_edge) × (1 − H_shield). Turning on an Origin Shield multiplies offload by collapsing duplicate misses from every PoP."
              value={`${fmtPct(m.offload)} (${fmtRate(m.originRps)}/s origin)`}
              subtitle={
                m.shieldOn
                  ? `Edge ${fmtPct(m.Hall)} × Shield ${fmtPct(m.Hs)} merged across ${3 * p.P} PoPs`
                  : `Shield off — all ${3 * p.P} PoPs miss directly to origin`
              }
              tone={m.offload >= 0.95 ? 'ok' : m.offload >= 0.8 ? 'warn' : 'bad'}
            />
            <ReadoutCard
              label="Origin ceiling check"
              hint="Steady origin req/s compared to your origin limit (S3 single prefix = 11k GET/s, 8 hashed prefixes = 88k GET/s, app fleet = 60k/s)."
              value={`${fmtPct(m.rhoO)} of ${fmtRate(m.cap)}/s`}
              subtitle={
                overOriginCap
                  ? `Breaching ${ORIGIN_LABEL[p.originType]} ceiling — ${fmtPct(m.originErr)} errors`
                  : `${fmtRate(Math.max(m.cap - m.originRps, 0))}/s headroom left on ${ORIGIN_LABEL[p.originType]}`
              }
              tone={m.rhoO < 0.7 ? 'ok' : m.rhoO < 1 ? 'warn' : 'bad'}
            />
            <ReadoutCard
              label="Purge peak vs. cap"
              hint="First-second origin fetch spike right after invalidation. Soft purge revalidates cheaply (~20% cost); request collapsing prevents 1 + λ·L concurrent herds."
              value={p.purge === 'none' ? 'No active purge' : `${fmtRate(m.originPeak)}/s (${fmtPct(m.originPeak / m.cap)})`}
              subtitle={
                p.purge === 'none'
                  ? 'Select Tag or Purge all (/*) to stress origin refill'
                  : m.overloadS > 0
                    ? `Over origin cap for ${fmtDur(m.overloadS)} (${p.purgeType} purge)`
                    : `Absorbed within cap (${fmtRate(m.fetches60)} fetches in 60 s)`
              }
              tone={p.purge === 'none' ? 'neutral' : purgeOverCap ? 'bad' : m.originPeak > 0.7 * m.cap ? 'warn' : 'ok'}
            />
            <ReadoutCard
              label="Worst-region TTFB p95"
              hint="95th-percentile Time to First Byte for the slowest continent, combining edge hits, shield hits, origin fetches, and any failover reroute penalty."
              value={m.noEdge ? 'No edge alive' : fmtMs(m.worstTtfb)}
              subtitle={
                m.euGray
                  ? `EU gray failure: ${fmtPct(m.euErr)} EU misses failing`
                  : m.failedRegions.length > 0
                    ? `${p.routing === 'geodns' ? 'GeoDNS' : 'Anycast'} failover: ${fmtDur(m.windowMean)} mean`
                    : `${p.routing === 'anycast' ? 'Anycast (~20% suboptimal)' : 'GeoDNS (resolver-mapped)'}`
              }
              tone={m.noEdge || m.worstTtfb >= 300 ? 'bad' : m.worstTtfb >= 100 ? 'warn' : 'ok'}
            />
          </>
        ) : (
          <>
            <ReadoutCard
              label="Storage multiplier"
              hint="Raw disk footprint = logical PB × (k + m) / k. Replication is 3.0×; RS(6,3) is 1.5×; RS(10,4) is 1.4×."
              value={`${fmtRate(m.dur.raw)} PB raw (${m.dur.info.overhead.toFixed(2)}×)`}
              subtitle={`For ${fmtRate(p.storedPB)} PB logical · saves ${fmtRate(Math.max(p.storedPB * 3 - m.dur.raw, 0))} PB vs. 3×`}
              tone="neutral"
            />
            <ReadoutCard
              label="AZ-fault geometry"
              hint="A stripe survives losing an entire Availability Zone only when the maximum fragments placed in any single AZ is ≤ m (the parity count)."
              value={`Max ${maxFragsPerAz} frags/AZ vs. m = ${m.dur.info.m}`}
              subtitle={
                azSafe
                  ? `Survives 1 full AZ loss (${m.dur.info.m - maxFragsPerAz} spare parity left)`
                  : `Breaks on 1-AZ loss (${maxFragsPerAz} > m = ${m.dur.info.m})`
              }
              tone={azSafe ? 'ok' : 'bad'}
            />
            <ReadoutCard
              label="Degraded-read share"
              hint="When fragments are down, any read hitting a missing data chunk must fetch k surviving chunks across AZs to reconstruct via parity math."
              value={fmtPct(m.dur.degraded)}
              subtitle={
                m.dur.failedAZ === 0
                  ? 'Click an AZ node to simulate degraded reads'
                  : m.dur.avail < 1
                    ? `${fmtPct(1 - m.dur.avail)} of objects completely unreadable`
                    : 'Reads reconstructing from cross-AZ parity'
              }
              tone={m.dur.avail < 1 ? 'bad' : m.dur.degraded === 0 ? 'ok' : 'warn'}
            />
            <ReadoutCard
              label="Single-disk repair"
              hint="Rebuilding one dead drive reads k × disk size across surviving hosts for erasure coding (vs. 1× disk size for replication)."
              value={`${m.dur.diskRepairTB} TB read · ${fmtDur(m.dur.diskRepairS)}`}
              subtitle={`At ${p.repairGBs} GB/s repair budget (${p.diskTB} TB drive)`}
              tone={m.dur.diskRepairS < 3600 ? 'ok' : m.dur.diskRepairS < 43_200 ? 'warn' : 'bad'}
            />
          </>
        )}
      </dl>

      <div className="space-y-2 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-[11px] font-medium text-zinc-300">Where requests are served</p>
          <p className="text-[10px] text-zinc-500">
            Green = answered at edge · Sky = absorbed by shield · Amber = hit origin · Rose = failed
          </p>
        </div>
        <WaterfallBar title="Steady state" w={wf} />
        {pwf && <WaterfallBar title="First second after the purge" w={pwf} />}
      </div>

      <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
        {view === 'delivery' ? (
          <>
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-[11px] font-medium text-zinc-300">Origin req/s vs edge cache size</p>
                <p className="text-[10px] text-zinc-500">
                  Gap between rose (no shield) and emerald (shield on) shows misses collapsed by the shield · log axes, y floor 1
                </p>
              </div>
              <span
                className={cn(
                  'rounded border px-2 py-0.5 font-mono text-[10px] tabular-nums',
                  overOriginCap
                    ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                    : m.rhoO > 0.7
                      ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                      : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
                )}
              >
                Ceiling: {fmtRate(m.cap)}/s ({ORIGIN_LABEL[p.originType]}) · Now: {fmtRate(m.originRps)}/s
              </span>
            </div>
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
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-[11px] font-medium text-zinc-300">Raw storage and disk-repair time by scheme</p>
                <p className="text-[10px] text-zinc-500">
                  {fmtRate(p.storedPB)} PB logical · {p.diskTB} TB disks · {p.repairGBs} GB/s repair · cheaper raw storage trades off k× longer disk repair · log axis
                </p>
              </div>
              <span
                className={cn(
                  'rounded border px-2 py-0.5 font-mono text-[10px] tabular-nums',
                  azSafe
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                    : 'border-rose-500/40 bg-rose-500/10 text-rose-300',
                )}
              >
                AZ rule (frags/AZ ≤ m): {maxFragsPerAz} {azSafe ? '≤' : '>'} {m.dur.info.m} ({azSafe ? 'AZ-safe' : 'AZ loss breaks reads'})
              </span>
            </div>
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
