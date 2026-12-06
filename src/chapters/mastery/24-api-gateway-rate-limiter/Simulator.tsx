import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { Area, CartesianGrid, ComposedChart, Legend, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Target, Zap } from 'lucide-react';
import { ArchitectureCanvas, type CanvasSimState } from '@/components/lab';
import { Segmented, SelectInput, Slider, Toggle } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import {
  ALGO_LABEL,
  BG_STEPS,
  BURST_STEPS,
  CB_STEPS,
  DEFAULT_PARAMS,
  GROUPS,
  INITIAL_CANVAS,
  K,
  L_STEPS,
  PARTITION_EDGES,
  PRESETS,
  QPS_CONTROL,
  S_STEPS,
  SHARDCAP_STEPS,
  SHARD_STEPS,
  TIMEOUT_STEPS,
  W_STEPS,
  chartSeries,
  edgesFor,
  fmtPct,
  fmtRate,
  makeRunner,
  nodesFor,
  scoreboard,
  toResult,
  type Algo,
  type Alloc,
  type CfgCache,
  type Change,
  type FailMode,
  type FailurePreset,
  type Params,
  type Pattern,
  type Placement,
  type Rollout,
  type Run,
  type SplitKey,
} from './sim';

const CONTROLS = {
  qps: { ...QPS_CONTROL, unit: 'req/s' },
  nodeFailure: true,
  partition: { label: 'Partition eu & ap from us-east (t = 40 s)', severs: PARTITION_EDGES },
};
const EDGES = edgesFor();

const stepIndex = (steps: readonly number[], v: number) => {
  const i = steps.indexOf(v);
  return i >= 0 ? i : 0;
};

export function HintTerm({
  as = 'span',
  hint,
  children,
  className,
  align = 'left',
}: {
  as?: 'dt' | 'span';
  hint: string;
  children: ReactNode;
  className?: string;
  align?: 'left' | 'right';
}) {
  const inner = (
    <span
      tabIndex={0}
      title={hint}
      className={cn(
        'group/hint relative inline-flex cursor-help items-center border-b border-dotted border-zinc-600 focus:outline-none focus-visible:border-sky-400',
        as === 'span' && className,
      )}
    >
      {children}
      <span
        role="tooltip"
        className={cn(
          'pointer-events-none absolute top-full z-30 mt-1.5 hidden w-60 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-left font-sans text-[11px] font-normal leading-snug tracking-normal text-zinc-200 normal-case group-hover/hint:block group-focus-within/hint:block',
          align === 'right' ? 'right-0' : 'left-0',
        )}
      >
        {hint}
      </span>
    </span>
  );

  if (as === 'dt') {
    return <dt className={className}>{inner}</dt>;
  }
  return inner;
}

function ControlField({ help, children }: { help: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <div>{children}</div>
      <p className="max-w-[260px] text-[10px] leading-snug text-zinc-500">{help}</p>
    </div>
  );
}

function StepSlider({
  label,
  value,
  steps,
  onChange,
  format,
  disabled,
  disabledText,
}: {
  label: string;
  value: number;
  steps: readonly number[];
  onChange: (v: number) => void;
  format: (v: number) => string;
  disabled?: boolean;
  disabledText?: string;
}) {
  return (
    <Slider
      label={label}
      value={stepIndex(steps, value)}
      min={0}
      max={steps.length - 1}
      onChange={(i) => onChange(steps[i])}
      format={(i) => format(steps[i])}
      disabled={disabled}
      disabledText={disabledText}
    />
  );
}

export function Simulator() {
  const [params, setParams] = useState<Params>(DEFAULT_PARAMS);
  const [canvas, setCanvas] = useState<CanvasSimState>(INITIAL_CANVAS);
  const [activePreset, setActivePreset] = useState<string | null>(null);

  const set = <Key extends keyof Params>(key: Key, value: Params[Key]) => {
    setParams((p) => ({ ...p, [key]: value }));
    setActivePreset(null);
  };

  const applyPreset = (preset: FailurePreset) => {
    setParams({ ...DEFAULT_PARAMS, ...preset.params });
    setCanvas(preset.state);
    setActivePreset(preset.id);
  };

  const runner = useMemo(() => makeRunner(params), [params]);
  const simulate = useCallback((s: CanvasSimState) => toResult(runner(s)), [runner]);
  const current = runner(canvas);
  const nodes = useMemo(() => nodesFor(current), [current]);
  const panel = useCallback((s: CanvasSimState) => <Panel r={runner(s)} />, [runner]);

  const p = params;
  const active = PRESETS.find((pr) => pr.id === activePreset);
  const isLocal = p.placement === 'local';
  const isRegional = p.placement === 'regional';

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2.5">
        <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-zinc-200">
          <Target className="size-3.5 text-sky-400" /> Try this in 60 seconds
        </p>
        <ol className="space-y-1 text-xs leading-snug text-zinc-400">
          <li className="flex gap-2">
            <span className="font-mono text-[11px] tabular-nums text-sky-400">01</span>
            <span>
              Click <span className="text-zinc-200">Fixed window at the boundary</span>, then switch <span className="text-zinc-200">Algorithm</span> to{' '}
              <span className="text-zinc-200">Sliding-window counter</span> or <span className="text-zinc-200">Token bucket (GCRA)</span> to watch Worst window drop from{' '}
              <span className="font-mono tabular-nums text-zinc-200">2.0×</span> to <span className="font-mono tabular-nums text-emerald-300">1.0×</span>.
            </span>
          </li>
          <li className="flex gap-2">
            <span className="font-mono text-[11px] tabular-nums text-sky-400">02</span>
            <span>
              Toggle <span className="text-zinc-200">Placement</span> across <span className="text-zinc-200">Central store</span>, <span className="text-zinc-200">Regional stores</span>, and{' '}
              <span className="text-zinc-200">Local + async sync</span> to trade <span className="font-mono tabular-nums text-zinc-200">75–160 ms</span> cross-region RTT against overshoot % and false rejections.
            </span>
          </li>
          <li className="flex gap-2">
            <span className="font-mono text-[11px] tabular-nums text-sky-400">03</span>
            <span>
              Click <span className="text-zinc-200">Limiter store</span> on the diagram (or pick <span className="text-zinc-200">Partition</span>) and flip{' '}
              <span className="text-zinc-200">On limiter failure</span> between <span className="text-zinc-200">Fail open</span> and{' '}
              <span className="text-zinc-200">Fail closed</span> to compare unchecked overshoot against innocent tenants getting <span className="font-mono tabular-nums text-zinc-200">429</span>.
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
        title="Global Limiter Lab"
        description={
          <>
            One hot tenant (plan limit L over a window W) plus aggregate background tenants send requests to three regions of 10
            gateways each; every gateway asks the limiter before routing to a shared backend. Simulated for 120 s in 100 ms steps
            (a fluid model, not a discrete-event simulation). Clicked failures and the partition take effect at t = 40 s and last
            for the rest of the run; config changes happen at t = 60 s. Background tenants run at 50% of their own limits. Within
            a region traffic is spread evenly over gateways; RTTs (us-east to eu-west 75 ms, to ap-northeast 160 ms) and shard
            capacity are indicative. Overshoot and false rejections are measured against an ideal global sliding log per aligned
            window, so boundary bursts show up only in the worst-window metric.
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
            <div className="flex flex-wrap items-start gap-x-6 gap-y-2.5">
              <ControlField
                help={
                  isLocal
                    ? 'Local + async mode uses an aggregator-computed drop ratio instead of a per-request store algorithm.'
                    : 'Counts requests inside one counter: fixed windows allow 2× boundary spikes; sliding-window counter or GCRA smooths them.'
                }
              >
                {isLocal ? (
                  <NotApplicable label="Algorithm" text="drop ratio" />
                ) : (
                  <SelectInput<Algo>
                    label="Algorithm"
                    value={p.algo}
                    onChange={(v) => set('algo', v)}
                    options={(Object.keys(ALGO_LABEL) as Algo[]).map((a) => ({ value: a, label: ALGO_LABEL[a] }))}
                  />
                )}
              </ControlField>

              <ControlField help="Where counters live—drives cross-region RTT, hot-key load, and multi-region overshoot far more than algorithm choice.">
                <Segmented<Placement>
                  label="Placement"
                  value={p.placement}
                  onChange={(v) => set('placement', v)}
                  options={[
                    { value: 'central', label: 'Central store (us-east)' },
                    { value: 'regional', label: 'Regional stores' },
                    { value: 'local', label: 'Local + async sync' },
                  ]}
                />
              </ControlField>

              <ControlField help="Steady stream, twin bursts straddling a window boundary (:59 and :00), or a 10× spike at t = 30 s for 5 s.">
                <Segmented<Pattern>
                  label="Traffic pattern"
                  value={p.pattern}
                  onChange={(v) => set('pattern', v)}
                  options={[
                    { value: 'steady', label: 'Steady' },
                    { value: 'burst', label: 'Boundary bursts' },
                    { value: 'spike', label: 'Spike ×10 (t = 30 s, 5 s)' },
                  ]}
                />
              </ControlField>

              <ControlField help="Behavior when the limiter times out or is unreachable: admit unchecked (fail open) or reject with 429 (fail closed).">
                <Segmented<FailMode>
                  label="On limiter failure"
                  value={p.failMode}
                  onChange={(v) => set('failMode', v)}
                  options={[
                    { value: 'open', label: 'Fail open' },
                    { value: 'closed', label: 'Fail closed' },
                  ]}
                />
              </ControlField>
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-3 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2.5">
                <Group label="Limits & algorithm">
                  <ControlField help="Hot tenant’s contracted global rate limit across all regions.">
                    <StepSlider label="Plan limit L" value={p.L} steps={L_STEPS} onChange={(v) => set('L', v)} format={(v) => `${fmtRate(v)}/s`} />
                  </ControlField>
                  <ControlField help="Window length for window-based algorithms; longer fixed windows amplify :00 reset waves.">
                    <StepSlider label="Window W" value={p.W} steps={W_STEPS} onChange={(v) => set('W', v)} format={(v) => `${v} s`} />
                  </ControlField>
                  <ControlField help="Max instantaneous burst allowed by the token bucket, expressed as seconds of L.">
                    <StepSlider
                      label="Token bucket burst"
                      value={p.burstS}
                      steps={BURST_STEPS}
                      onChange={(v) => set('burstS', v)}
                      format={(v) => `${v} s of L`}
                      disabled={p.algo !== 'token' || isLocal}
                      disabledText="n/a"
                    />
                  </ControlField>
                  <ControlField help="How L is divided across 3 regional stores: Full L (up to 3× overshoot), static L÷3, or rebalanced shares.">
                    {isRegional ? (
                      <Segmented<Alloc>
                        label="Regional allocation"
                        value={p.alloc}
                        onChange={(v) => set('alloc', v)}
                        options={[
                          { value: 'full', label: 'Full L per region' },
                          { value: 'third', label: 'L ÷ 3 static' },
                          { value: 'prop', label: 'Proportional (rebalance 10 s)' },
                        ]}
                      />
                    ) : (
                      <NotApplicable label="Regional allocation" text="n/a" />
                    )}
                  </ControlField>
                  <ControlField help="How often gateways report counts and pull new drop ratios—longer S increases spike overshoot.">
                    <StepSlider
                      label="Sync interval S"
                      value={p.S}
                      steps={S_STEPS}
                      onChange={(v) => set('S', v)}
                      format={(v) => `${v} s`}
                      disabled={!isLocal}
                      disabledText="n/a"
                    />
                  </ControlField>
                  <ControlField help="Caps each gateway locally at 2× fair share to contain spikes before the next async sync arrives.">
                    {isLocal ? (
                      <Toggle label="Local backstop (2 × fair share per gateway)" checked={p.backstop} onChange={(v) => set('backstop', v)} />
                    ) : (
                      <NotApplicable label="Local backstop" text="n/a" />
                    )}
                  </ControlField>
                  <ControlField help="Returns 429 locally until window end once a key is throttled, keeping abusive retries off Redis.">
                    {isLocal ? (
                      <NotApplicable label="Cache over-limit decision" text="n/a" />
                    ) : (
                      <Toggle label="Cache “over limit until window end” at gateway" checked={p.cacheOver} onChange={(v) => set('cacheOver', v)} />
                    )}
                  </ControlField>
                </Group>
                <Group label="Fleet & store">
                  <ControlField help="Traffic share landing in us-east / eu-west / ap-northeast; skewed traffic breaks static L÷3 splits.">
                    <Segmented<SplitKey>
                      label="Region split (us/eu/ap)"
                      value={p.split}
                      onChange={(v) => set('split', v)}
                      options={[
                        { value: '60-30-10', label: '60/30/10' },
                        { value: '34-33-33', label: '34/33/33' },
                        { value: '90-5-5', label: '90/5/5' },
                      ]}
                    />
                  </ControlField>
                  <ControlField help="Combined traffic from innocent tenants sharing the same Redis shards and backend.">
                    <StepSlider label="Other tenants B_bg" value={p.Bbg} steps={BG_STEPS} onChange={(v) => set('Bbg', v)} format={(v) => `${fmtRate(v)}/s`} />
                  </ControlField>
                  <ControlField help="Max req/s the upstream backend sustains before M23 load shedding must protect it.">
                    <StepSlider label="Backend capacity C_b" value={p.Cb} steps={CB_STEPS} onChange={(v) => set('Cb', v)} format={(v) => `${fmtRate(v)}/s`} />
                  </ControlField>
                  <ControlField help="Total Redis shards; spreads background tenants, but one hot tenant’s key still pins one shard.">
                    <StepSlider label="Store shards" value={p.shards} steps={SHARD_STEPS} onChange={(v) => set('shards', v)} format={(v) => String(v)} />
                  </ControlField>
                  <ControlField help="Ops/sec ceiling of a single Redis shard before queueing latency spikes and checks time out.">
                    <StepSlider label="Shard capacity" value={p.shardCap} steps={SHARDCAP_STEPS} onChange={(v) => set('shardCap', v)} format={(v) => `${fmtRate(v)} ops/s`} />
                  </ControlField>
                  <ControlField help="How long a gateway waits for the limiter before failing the check (must stay well below request deadline).">
                    <StepSlider
                      label="Limiter timeout"
                      value={p.timeoutMs}
                      steps={TIMEOUT_STEPS}
                      onChange={(v) => set('timeoutMs', v)}
                      format={(v) => `${v} ms`}
                      disabled={isLocal}
                      disabledText="n/a"
                    />
                  </ControlField>
                </Group>
                <Group label="Control plane">
                  <ControlField help="Push a limit update at t = 60 s: double the plan safely, or ship a 1% typo that breaks traffic.">
                    <Segmented<Change>
                      label="Config change at t = 60 s"
                      value={p.change}
                      onChange={(v) => set('change', v)}
                      options={[
                        { value: 'none', label: 'None' },
                        { value: 'raise', label: 'Raise L ×2' },
                        { value: 'bad', label: 'Bad push (L × 0.01)' },
                      ]}
                    />
                  </ControlField>
                  <ControlField help="Ship globally at once, or canary us-east first and auto-rollback if rejections cross 20%.">
                    {p.change === 'none' ? (
                      <NotApplicable label="Rollout" text="n/a" />
                    ) : (
                      <Segmented<Rollout>
                        label="Rollout"
                        value={p.rollout}
                        onChange={(v) => set('rollout', v)}
                        options={[
                          { value: 'all', label: 'All regions at once' },
                          { value: 'staged', label: 'Staged + auto-rollback' },
                        ]}
                      />
                    )}
                  </ControlField>
                  <ControlField help="Keep last-known-good config if the control plane dies (static stability) vs. expiring after 30 s.">
                    <Segmented<CfgCache>
                      label="Gateway config cache"
                      value={p.cfgCache}
                      onChange={(v) => set('cfgCache', v)}
                      options={[
                        { value: 'keep', label: 'Keep last known good' },
                        { value: 'expire', label: 'Expire after 30 s' },
                      ]}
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
      <div className="flex flex-wrap items-start gap-x-6 gap-y-2.5">{children}</div>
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
const ZINC = '#a1a1aa';
const GRID = '#27272a';
const AXIS = '#52525b';
const TOOLTIP = { background: '#09090b', border: '1px solid #27272a', fontSize: 11 };

function Panel({ r }: { r: Run }) {
  const data = useMemo(() => chartSeries(r), [r]);
  const board = useMemo(() => scoreboard(r), [r]);
  const fx = (x: number) => (x >= 100 ? '>100×' : `${x.toFixed(2)}×`);

  let peakAdm = 0;
  let peakOffered = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i].adm > peakAdm) peakAdm = data[i].adm;
    if (data[i].offered > peakOffered) peakOffered = data[i].offered;
  }
  const worstLatMs = r.p.placement === 'local' ? 0 : Math.max(r.lat[0], r.lat[1], r.lat[2]);
  const ceilingBreached = r.worst > 1.2 || r.overPct > 0.05 || r.uncounted > 1;

  return (
    <div className="space-y-3">
      <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            className="text-[11px] text-zinc-400"
            hint="Peak requests admitted in any rolling W-second span divided by L·W. Values near 2.0× mean a fixed window let a full limit through just before and just after a boundary."
          >
            Worst {r.p.W} s window
          </HintTerm>
          <dd className={cn('mt-0.5 font-mono text-sm font-medium tabular-nums', r.worst > 1.2 ? 'text-rose-300' : 'text-emerald-300')}>
            {fx(r.worst)} limit
          </dd>
          <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
            {r.worst > 1.2 ? 'Boundary burst or sync lag exceeded the W-second ceiling.' : 'Rolling admission stayed within the W-second ceiling.'}
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            className="text-[11px] text-zinc-400"
            hint="Percentage of extra hot-tenant requests admitted above an ideal global sliding log across aligned windows, plus total excess requests."
          >
            Overshoot vs. ideal
          </HintTerm>
          <dd
            className={cn(
              'mt-0.5 font-mono text-sm font-medium tabular-nums',
              r.overPct <= 0.05 ? 'text-emerald-300' : r.overPct <= 0.25 ? 'text-amber-300' : 'text-rose-300',
            )}
          >
            {fmtPct(r.overPct, 0)} <span className="text-xs text-zinc-400">({fmtRate(r.overPlan)} reqs)</span>
          </dd>
          <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
            {r.uncounted > 1
              ? `${fmtRate(r.uncounted)} unchecked admits bypassed counters (fail-open).`
              : r.overPct > 0.05
                ? 'Regional duplication or async lag admitted above plan.'
                : 'Tightly tracked the ideal global ceiling.'}
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            className="text-[11px] text-zinc-400"
            hint="Hot-tenant requests rejected below plan (e.g. static L÷3 shares under skew) plus innocent background tenants hit with 429 during fail-closed or a bad config push."
          >
            False rejections
          </HintTerm>
          <dd
            className={cn(
              'mt-0.5 font-mono text-sm font-medium tabular-nums',
              r.falsePct < 0.01 && r.innocentPeak < 1 ? 'text-emerald-300' : r.innocentPeak >= 1 ? 'text-rose-300' : 'text-amber-300',
            )}
          >
            {fmtPct(r.falsePct, 0)} <span className="text-xs text-zinc-400">· {fmtRate(r.innocentPeak)}/s others</span>
          </dd>
          <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
            {r.innocentPeak >= 1
              ? 'Collateral damage: innocent tenants received 429s.'
              : r.falsePct >= 0.01
                ? 'Busy region ran dry while quieter regions had spare quota.'
                : 'No under-limit traffic or innocent tenants wrongly blocked.'}
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            align="right"
            className="text-[11px] text-zinc-400"
            hint="Hot shard utilisation ρ (ops/sec ÷ shard capacity) and worst regional latency added by checking the limiter before routing upstream."
          >
            Hot shard &amp; RTT
          </HintTerm>
          <dd
            className={cn(
              'mt-0.5 font-mono text-sm font-medium tabular-nums',
              r.rhoLate > 1 || worstLatMs > 50 ? 'text-rose-300' : r.rhoLate >= 0.8 || worstLatMs > 5 ? 'text-amber-300' : 'text-emerald-300',
            )}
          >
            ρ {r.rhoLate.toFixed(2)}{' '}
            <span className="text-xs text-zinc-400">
              · {r.p.placement === 'local' ? '0 ms' : `${worstLatMs >= 10 ? worstLatMs.toFixed(0) : worstLatMs.toFixed(1)} ms max`}
            </span>
          </dd>
          <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
            {r.rhoLate > 1
              ? 'Hot key saturated its Redis shard; checks are timing out.'
              : r.p.placement === 'local'
                ? 'Local in-memory decision adds ~0 ms to the request path.'
                : worstLatMs > 50
                  ? 'Remote regions pay ocean-crossing RTT on every API call.'
                  : 'Regional store checks stay fast with healthy shard headroom.'}
          </p>
        </div>
      </dl>

      <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-[11px] font-medium text-zinc-300">Hot tenant over time</p>
            <p className="text-[10px] text-zinc-500">
              amber offered · sky admitted · emerald dashed ideal · zinc dashed ceiling · rose area fail-open unchecked admits · vertical marks at t = 30 s (spike), 40 s (fault), 60 s (config)
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] tabular-nums">
            <span className="rounded border border-zinc-800 bg-zinc-900/60 px-1.5 py-0.5 text-zinc-300">
              Ceiling: {fmtRate(r.p.L)}/s
            </span>
            <span className="rounded border border-zinc-800 bg-zinc-900/60 px-1.5 py-0.5 text-zinc-400">
              Peak offered: {fmtRate(peakOffered)}/s
            </span>
            <span
              className={cn(
                'rounded border px-1.5 py-0.5',
                r.uncounted > 1
                  ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                  : ceilingBreached
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                    : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
              )}
            >
              {r.uncounted > 1
                ? `Fail-open breach · peak ${fmtRate(peakAdm)}/s`
                : ceilingBreached
                  ? `Above ceiling · peak ${fmtRate(peakAdm)}/s`
                  : `Holding ceiling · peak ${fmtRate(peakAdm)}/s`}
            </span>
          </div>
        </div>

        <div className="mt-1.5 h-60">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data} margin={{ top: 6, right: 8, bottom: 0, left: -4 }}>
              <CartesianGrid stroke={GRID} vertical={false} />
              <XAxis dataKey="t" type="number" domain={[0, K.T_SIM]} ticks={[0, 30, 40, 60, 90, 120]} stroke={AXIS} fontSize={10} tickFormatter={(v: number) => `${v}s`} />
              <YAxis stroke={AXIS} fontSize={10} tickFormatter={(v: number) => fmtRate(v)} />
              <Tooltip contentStyle={TOOLTIP} formatter={(v, name) => [fmtRate(Number(v)), String(name)]} labelFormatter={(v) => `t = ${v} s`} />
              <Legend wrapperStyle={{ fontSize: 10 }} />
              <ReferenceLine x={30} stroke="#52525b" strokeDasharray="2 3" />
              <ReferenceLine x={40} stroke="#52525b" strokeDasharray="2 3" />
              <ReferenceLine x={60} stroke="#52525b" strokeDasharray="2 3" />
              <Area dataKey="unch" name="Unchecked admits" stroke={ROSE} fill={ROSE} fillOpacity={0.25} isAnimationActive={false} />
              <Line dataKey="offered" name="Offered" stroke={AMBER} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <Line dataKey="adm" name="Admitted" stroke={SKY} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <Line dataKey="ideal" name="Ideal" stroke={EMERALD} strokeDasharray="4 3" dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <Line dataKey="limit" name="Plan ceiling" stroke={ZINC} strokeDasharray="2 3" dot={false} strokeWidth={1} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        {r.utilPeak > 1 && (
          <p className="mt-1.5 font-mono text-[10px] tabular-nums text-rose-300/90">
            Backend ceiling exceeded: peak fleet load hit {(r.utilPeak * 100).toFixed(0)}% of C_b ({fmtRate(r.p.Cb)}/s) — M23 load shedding must protect upstream capacity.
          </p>
        )}
      </div>

      <div className="overflow-x-auto rounded-md border border-zinc-800 bg-zinc-950/50">
        <div className="px-3 pt-2 pb-1">
          <p className="text-[11px] font-medium text-zinc-300">Algorithm scoreboard</p>
          <p className="text-[10px] text-zinc-500">
            Same placement, traffic, and failures rerun across every algorithm (highlighted row is active). Hover any column header for its definition.
          </p>
        </div>
        <table className="w-full text-left font-mono text-[11px] tabular-nums">
          <thead className="border-b border-zinc-800 text-zinc-500">
            <tr>
              <th className="px-3 py-1.5 font-medium">Algorithm</th>
              <th className="px-3 py-1.5 font-medium">
                <HintTerm as="span" hint="Highest admitted count in any rolling W-second window ÷ (L·W). Catches the 2× fixed-window boundary burst.">
                  Worst window
                </HintTerm>
              </th>
              <th className="px-3 py-1.5 font-medium">
                <HintTerm as="span" hint="Total requests admitted above an ideal global sliding log across aligned windows.">
                  Overshoot
                </HintTerm>
              </th>
              <th className="px-3 py-1.5 font-medium">
                <HintTerm as="span" hint="Share of allowable hot-tenant requests wrongly rejected with 429.">
                  False rej.
                </HintTerm>
              </th>
              <th className="px-3 py-1.5 font-medium">
                <HintTerm as="span" hint="Store operations required per incoming request (including rejected requests unless over-limit caching is on).">
                  Ops / check
                </HintTerm>
              </th>
              <th className="px-3 py-1.5 font-medium">
                <HintTerm as="span" align="right" hint="Memory footprint per active tenant key in the limiter store.">
                  State per key
                </HintTerm>
              </th>
            </tr>
          </thead>
          <tbody>
            {board.map((b) => (
              <tr key={b.id} className={cn('border-b border-zinc-800/60 last:border-0', b.id === r.p.algo && 'bg-sky-500/5')}>
                <td className="px-3 py-1.5 font-sans text-zinc-200">{b.label}</td>
                <td className={cn('px-3 py-1.5', b.worst > 1.2 ? 'text-rose-300' : 'text-emerald-300')}>{fx(b.worst)}</td>
                <td className="px-3 py-1.5 text-zinc-300">{fmtPct(b.overPct, 0)}</td>
                <td className="px-3 py-1.5 text-zinc-300">{fmtPct(b.falsePct, 0)}</td>
                <td className="px-3 py-1.5 text-zinc-300">{b.ops}</td>
                <td className="px-3 py-1.5 font-sans text-zinc-400">{b.state}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
