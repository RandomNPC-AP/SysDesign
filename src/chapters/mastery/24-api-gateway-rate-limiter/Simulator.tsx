import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { Area, CartesianGrid, ComposedChart, Legend, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Zap } from 'lucide-react';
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
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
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
              <Segmented<FailMode>
                label="On limiter failure"
                value={p.failMode}
                onChange={(v) => set('failMode', v)}
                options={[
                  { value: 'open', label: 'Fail open' },
                  { value: 'closed', label: 'Fail closed' },
                ]}
              />
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-2 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
                <Group label="Limits & algorithm">
                  <StepSlider label="Plan limit L" value={p.L} steps={L_STEPS} onChange={(v) => set('L', v)} format={(v) => `${fmtRate(v)}/s`} />
                  <StepSlider label="Window W" value={p.W} steps={W_STEPS} onChange={(v) => set('W', v)} format={(v) => `${v} s`} />
                  <StepSlider
                    label="Token bucket burst"
                    value={p.burstS}
                    steps={BURST_STEPS}
                    onChange={(v) => set('burstS', v)}
                    format={(v) => `${v} s of L`}
                    disabled={p.algo !== 'token' || isLocal}
                    disabledText="n/a"
                  />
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
                  <StepSlider
                    label="Sync interval S"
                    value={p.S}
                    steps={S_STEPS}
                    onChange={(v) => set('S', v)}
                    format={(v) => `${v} s`}
                    disabled={!isLocal}
                    disabledText="n/a"
                  />
                  {isLocal ? (
                    <Toggle label="Local backstop (2 × fair share per gateway)" checked={p.backstop} onChange={(v) => set('backstop', v)} />
                  ) : (
                    <NotApplicable label="Local backstop" text="n/a" />
                  )}
                  {isLocal ? (
                    <NotApplicable label="Cache over-limit decision" text="n/a" />
                  ) : (
                    <Toggle label="Cache “over limit until window end” at gateway" checked={p.cacheOver} onChange={(v) => set('cacheOver', v)} />
                  )}
                </Group>
                <Group label="Fleet & store">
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
                  <StepSlider label="Other tenants B_bg" value={p.Bbg} steps={BG_STEPS} onChange={(v) => set('Bbg', v)} format={(v) => `${fmtRate(v)}/s`} />
                  <StepSlider label="Backend capacity C_b" value={p.Cb} steps={CB_STEPS} onChange={(v) => set('Cb', v)} format={(v) => `${fmtRate(v)}/s`} />
                  <StepSlider label="Store shards" value={p.shards} steps={SHARD_STEPS} onChange={(v) => set('shards', v)} format={(v) => String(v)} />
                  <StepSlider label="Shard capacity" value={p.shardCap} steps={SHARDCAP_STEPS} onChange={(v) => set('shardCap', v)} format={(v) => `${fmtRate(v)} ops/s`} />
                  <StepSlider
                    label="Limiter timeout"
                    value={p.timeoutMs}
                    steps={TIMEOUT_STEPS}
                    onChange={(v) => set('timeoutMs', v)}
                    format={(v) => `${v} ms`}
                    disabled={isLocal}
                    disabledText="n/a"
                  />
                </Group>
                <Group label="Control plane">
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
                  <Segmented<CfgCache>
                    label="Gateway config cache"
                    value={p.cfgCache}
                    onChange={(v) => set('cfgCache', v)}
                    options={[
                      { value: 'keep', label: 'Keep last known good' },
                      { value: 'expire', label: 'Expire after 30 s' },
                    ]}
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
const ZINC = '#a1a1aa';
const GRID = '#27272a';
const AXIS = '#52525b';
const TOOLTIP = { background: '#09090b', border: '1px solid #27272a', fontSize: 11 };

function Panel({ r }: { r: Run }) {
  const data = useMemo(() => chartSeries(r), [r]);
  const board = useMemo(() => scoreboard(r), [r]);
  const fx = (x: number) => (x >= 100 ? '>100×' : `${x.toFixed(2)}×`);
  return (
    <div className="space-y-3">
      <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
        <p className="text-[11px] font-medium text-zinc-300">Hot tenant over time</p>
        <p className="mb-1 text-[10px] text-zinc-500">
          amber offered · sky admitted · emerald dashed ideal · zinc dashed limit · rose area fail-open unchecked admits · lines at t = 30
          (spike), 40 (failures), 60 (config)
        </p>
        <div className="h-60">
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
              <Line dataKey="limit" name="Limit" stroke={ZINC} strokeDasharray="2 3" dot={false} strokeWidth={1} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="overflow-x-auto rounded-md border border-zinc-800 bg-zinc-950/50">
        <p className="px-3 pt-2 text-[11px] font-medium text-zinc-300">Algorithm scoreboard</p>
        <p className="px-3 pb-1 text-[10px] text-zinc-500">The current placement and traffic, rerun with each algorithm.</p>
        <table className="w-full text-left font-mono text-[11px] tabular-nums">
          <thead className="border-b border-zinc-800 text-zinc-500">
            <tr>
              <th className="px-3 py-1 font-medium">Algorithm</th>
              <th className="px-3 py-1 font-medium">Worst window</th>
              <th className="px-3 py-1 font-medium">Overshoot</th>
              <th className="px-3 py-1 font-medium">False rej.</th>
              <th className="px-3 py-1 font-medium">Ops / check</th>
              <th className="px-3 py-1 font-medium">State per key</th>
            </tr>
          </thead>
          <tbody>
            {board.map((b) => (
              <tr key={b.id} className={cn('border-b border-zinc-800/60 last:border-0', b.id === r.p.algo && 'bg-sky-500/5')}>
                <td className="px-3 py-1 font-sans text-zinc-200">{b.label}</td>
                <td className={cn('px-3 py-1', b.worst > 1.2 ? 'text-rose-300' : 'text-emerald-300')}>{fx(b.worst)}</td>
                <td className="px-3 py-1 text-zinc-300">{fmtPct(b.overPct, 0)}</td>
                <td className="px-3 py-1 text-zinc-300">{fmtPct(b.falsePct, 0)}</td>
                <td className="px-3 py-1 text-zinc-300">{b.ops}</td>
                <td className="px-3 py-1 font-sans text-zinc-400">{b.state}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
