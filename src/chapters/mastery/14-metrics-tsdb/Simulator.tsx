import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Zap } from 'lucide-react';
import { ArchitectureCanvas, type CanvasSimState } from '@/components/lab';
import { Segmented, Slider, Toggle } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import {
  CHURN_STEPS,
  DEFAULT_PARAMS,
  GROUPS,
  INITIAL_CANVAS,
  INTERVAL_STEPS,
  KS_STEPS,
  LABEL_TEXT,
  LIMIT_STEPS,
  MATCHED_STEPS,
  MEM_STEPS,
  N_STEPS,
  P_STEPS,
  PRESETS,
  QPS_CONTROL,
  RANGE_STEPS,
  RAW_STEPS,
  RULEINT_STEPS,
  RULES_STEPS,
  SHARD_STEPS,
  SPR_STEPS,
  S_STEPS,
  costRows,
  edgesFor,
  fmtN,
  fmtRange,
  fmtUsd,
  makeRunner,
  memSegments,
  nodesFor,
  toResult,
  type FailurePreset,
  type LabelKey,
  type Mode,
  type Params,
  type Run,
} from './sim';

const CONTROLS = { qps: { ...QPS_CONTROL, unit: 'targets' }, nodeFailure: true };
const EDGES = edgesFor();

const stepIndex = (steps: readonly number[], v: number) => {
  const i = steps.findIndex((s) => Math.abs(s - v) < 1e-9);
  return i >= 0 ? i : 0;
};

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
  const groups = useMemo(() => GROUPS(params.RF), [params.RF]);
  const panel = useCallback((s: CanvasSimState) => <Panel r={runner(s)} />, [runner]);

  const p = params;
  const active = PRESETS.find((pr) => pr.id === activePreset);
  const noLabel = p.label === 'none';
  const NA_LABEL = 'n/a (no label)';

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
                activePreset === pr.id ? 'border-amber-500/60 bg-amber-500/10' : 'border-zinc-800 bg-zinc-900/40 hover:border-zinc-600',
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
        title="Metrics Pipeline Lab"
        description={
          <>
            One tenant. Series are spread evenly across ingesters by hashing the full label set; replication is zone-aware (each zone holds one replica of every series); the head holds up
            to 3 h of series; stored blocks are deduplicated to one copy; numbers are steady state, not a scrape-by-scrape simulation. The load slider counts targets, not requests.
            Failing an ingester zone removes that replica set (series do not move); failing the compactor stops dedup and downsampling; failing the ruler stops alerting. Every constant
            (bytes per series, ingest and scan rates, per-series query overhead, RAM price) is indicative; verify against current docs.
          </>
        }
        nodes={nodes}
        edges={EDGES}
        groups={groups}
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
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <StepSlider label="Series per target" value={p.S} steps={S_STEPS} onChange={(v) => set('S', v)} format={(v) => fmtN(v)} />
              <Segmented<LabelKey>
                label="High-cardinality label"
                value={p.label}
                onChange={(v) => set('label', v)}
                options={(Object.keys(LABEL_TEXT) as LabelKey[]).map((l) => ({ value: l, label: LABEL_TEXT[l] }))}
              />
              <Segmented<string>
                label="Scrape interval"
                value={String(p.interval)}
                onChange={(v) => set('interval', Number(v))}
                options={INTERVAL_STEPS.map((s) => ({ value: String(s), label: `${s} s` }))}
              />
              <StepSlider label="Ingesters" value={p.n} steps={N_STEPS} onChange={(v) => set('n', v)} format={(v) => String(v)} />
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-2 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
                <Group label="Ingest & memory">
                  <StepSlider label="Series per target carrying the label k" value={p.k} steps={KS_STEPS} onChange={(v) => set('k', v)} format={(v) => String(v)} disabled={noLabel} disabledText={NA_LABEL} />
                  <StepSlider label="Targets carrying the label p" value={p.pPct} steps={P_STEPS} onChange={(v) => set('pPct', v)} format={(v) => `${v}%`} disabled={noLabel} disabledText={NA_LABEL} />
                  {noLabel ? (
                    <NotApplicable label="Drop the label at the collector" text={NA_LABEL} />
                  ) : (
                    <Toggle label="Drop the label at the collector (relabel)" checked={p.dropLabel} onChange={(v) => set('dropLabel', v)} />
                  )}
                  <StepSlider label="Series churn (restarts per target per day) c" value={p.churn} steps={CHURN_STEPS} onChange={(v) => set('churn', v)} format={(v) => String(v)} />
                  <Segmented<string>
                    label="Replication factor"
                    value={String(p.RF)}
                    onChange={(v) => set('RF', Number(v) as 1 | 3)}
                    options={[
                      { value: '1', label: '1' },
                      { value: '3', label: '3' },
                    ]}
                  />
                  <Segmented<string>
                    label="Memory per ingester"
                    value={String(p.memGB)}
                    onChange={(v) => set('memGB', Number(v))}
                    options={MEM_STEPS.map((m) => ({ value: String(m), label: `${m} GB` }))}
                  />
                  <Segmented<string>
                    label="Per-tenant series limit"
                    value={String(p.limit)}
                    onChange={(v) => set('limit', Number(v))}
                    options={LIMIT_STEPS.map((l) => ({ value: String(l), label: l === 0 ? 'off' : `${l / 1e6} M` }))}
                  />
                  <Segmented<Mode>
                    label="Collection"
                    value={p.mode}
                    onChange={(v) => set('mode', v)}
                    options={[
                      { value: 'pull', label: 'Pull (scrape)' },
                      { value: 'push', label: 'Push (agent)' },
                    ]}
                  />
                </Group>
                <Group label="Storage & retention">
                  <Segmented<string>
                    label="Raw retention"
                    value={String(p.rawDays)}
                    onChange={(v) => set('rawDays', Number(v))}
                    options={RAW_STEPS.map((d) => ({ value: String(d), label: `${d} d` }))}
                  />
                  <Toggle label="Downsampling (5 m for 180 d, 1 h for 395 d)" checked={p.ds} onChange={(v) => set('ds', v)} />
                </Group>
                <Group label="Query & alerting">
                  <Segmented<string>
                    label="Dashboard query range"
                    value={String(p.rangeD)}
                    onChange={(v) => set('rangeD', Number(v))}
                    options={RANGE_STEPS.map((d) => ({ value: String(d), label: fmtRange(d) }))}
                  />
                  <StepSlider label="Series matched by the query" value={p.matched} steps={MATCHED_STEPS} onChange={(v) => set('matched', v)} format={(v) => fmtN(v)} />
                  <Segmented<string>
                    label="Query shards"
                    value={String(p.shards)}
                    onChange={(v) => set('shards', Number(v))}
                    options={SHARD_STEPS.map((s) => ({ value: String(s), label: String(s) }))}
                  />
                  <StepSlider label="Alert rules" value={p.rules} steps={RULES_STEPS} onChange={(v) => set('rules', v)} format={(v) => fmtN(v)} />
                  <StepSlider label="Series read per rule" value={p.spr} steps={SPR_STEPS} onChange={(v) => set('spr', v)} format={(v) => fmtN(v)} />
                  <Segmented<string>
                    label="Rule interval"
                    value={String(p.ruleInt)}
                    onChange={(v) => set('ruleInt', Number(v))}
                    options={RULEINT_STEPS.map((s) => ({ value: String(s), label: `${s} s` }))}
                  />
                  <Segmented<string>
                    label="Ruler shards"
                    value={String(p.rulerShards)}
                    onChange={(v) => set('rulerShards', Number(v))}
                    options={SHARD_STEPS.map((s) => ({ value: String(s), label: String(s) }))}
                  />
                  <Toggle label="External meta-monitoring" checked={p.meta} onChange={(v) => set('meta', v)} />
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
const GRID = '#27272a';
const AXIS = '#52525b';
const TOOLTIP = { background: '#09090b', border: '1px solid #27272a', fontSize: 11 };

function Panel({ r }: { r: Run }) {
  const seg = useMemo(() => memSegments(r), [r]);
  const cost = useMemo(() => costRows(r), [r]);
  const cap = Math.max(seg.capGB, 1e-9);
  const total = seg.base + seg.extra + seg.churn;
  const scale = Math.max(total + seg.rejected, cap) * 1.02;
  const w = (gb: number) => `${Math.min(100, (gb / scale) * 100)}%`;
  // Segments past capacity are drawn rose.
  const over = (start: number, len: number) => Math.max(0, Math.min(len, start + len - cap));
  const parts: Array<{ key: string; label: string; gb: number; color: string; start: number }> = [
    { key: 'base', label: 'base series', gb: seg.base, color: 'bg-sky-500/70', start: 0 },
    { key: 'extra', label: 'label explosion', gb: seg.extra, color: 'bg-amber-500/70', start: seg.base },
    { key: 'churn', label: 'churned (lingering)', gb: seg.churn, color: 'bg-violet-500/60', start: seg.base + seg.extra },
  ];

  return (
    <div className="space-y-3">
      <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
        <p className="text-[11px] font-medium text-zinc-300">Memory per ring (RF {r.p.RF})</p>
        <p className="mb-2 text-[10px] text-zinc-500">
          Replicated head series vs total ingester memory ({seg.capGB.toFixed(0)} GB). Tick = 70% target, line = 100%; the part past 100% is rose, the striped segment was rejected by the limit.
        </p>
        <div className="relative h-5 overflow-hidden rounded-sm bg-zinc-800/60">
          <div className="absolute inset-y-0 left-0 flex" style={{ width: w(total) }}>
            {parts.map((s) => (
              <div key={s.key} className="relative h-full" style={{ width: total > 0 ? `${(s.gb / total) * 100}%` : '0%' }}>
                <div className={cn('absolute inset-0', s.color)} />
                {over(s.start, s.gb) > 0 && <div className="absolute inset-y-0 right-0 bg-rose-500/80" style={{ width: `${(over(s.start, s.gb) / Math.max(s.gb, 1e-9)) * 100}%` }} />}
              </div>
            ))}
          </div>
          {seg.rejected > 0 && (
            <div
              className="absolute inset-y-0 border-l border-dashed border-zinc-500 bg-[repeating-linear-gradient(45deg,transparent,transparent_3px,rgba(161,161,170,0.35)_3px,rgba(161,161,170,0.35)_6px)]"
              style={{ left: w(total), width: w(seg.rejected) }}
            />
          )}
          <div className="absolute inset-y-0 w-px bg-zinc-400/60" style={{ left: w(cap * 0.7) }} />
          <div className="absolute inset-y-0 w-0.5 bg-zinc-100/80" style={{ left: w(cap) }} />
        </div>
        <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-[10px] text-zinc-400">
          {parts.map((s) => (
            <span key={s.key} className="flex items-center gap-1">
              <span className={cn('inline-block size-2 rounded-sm', s.color)} />
              {s.label} <span className="font-mono tabular-nums text-zinc-300">{s.gb.toFixed(1)} GB</span>
            </span>
          ))}
          {seg.rejected > 0 && (
            <span>
              rejected <span className="font-mono tabular-nums text-zinc-300">{seg.rejected.toFixed(1)} GB</span>
            </span>
          )}
        </div>
      </div>

      <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
        <p className="text-[11px] font-medium text-zinc-300">Monthly cost by option (log scale)</p>
        <p className="mb-1 text-[10px] text-zinc-500">Indicative list prices; people cost excluded from self-hosted. CloudWatch is billed on head series; AMP and GMP on samples.</p>
        <div className="h-36">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={cost} layout="vertical" margin={{ top: 4, right: 16, bottom: 0, left: 8 }}>
              <CartesianGrid stroke={GRID} horizontal={false} />
              <XAxis type="number" scale="log" domain={[1, 'auto']} allowDataOverflow stroke={AXIS} fontSize={10} tickFormatter={(v: number) => fmtUsd(v)} />
              <YAxis type="category" dataKey="name" stroke={AXIS} fontSize={10} width={76} />
              <Tooltip contentStyle={TOOLTIP} formatter={(v) => [fmtUsd(Number(v)), 'per month']} cursor={{ fill: 'rgba(255,255,255,0.04)' }} />
              <Bar dataKey="usd" fill={SKY} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}
