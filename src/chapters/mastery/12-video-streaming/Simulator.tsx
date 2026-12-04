import { useCallback, useMemo, useState, type ReactNode } from 'react';
import {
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
import { Segmented, Slider, Toggle } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import {
  ALPHA_STEPS,
  BUF_STEPS,
  BW_STEPS,
  CDNPCT_STEPS,
  CHUNK_STEPS,
  COV_STEPS,
  DEFAULT_PARAMS,
  DIP,
  DROP_STEPS,
  D_STEPS,
  EGRESS_STEPS,
  GROUPS,
  HOT_STEPS,
  INITIAL_CANVAS,
  ISPPCT_STEPS,
  K,
  N_STEPS,
  PARTITION,
  PART_STEPS,
  PRESETS,
  QPS_CONTROL,
  RECLAIM_STEPS,
  UPLINK_STEPS,
  V_STEPS,
  W_STEPS,
  bwSweep,
  bytesBar,
  chunkSweep,
  currentChunkLabel,
  edgesFor,
  fmtRate,
  makeModel,
  nodesFor,
  toResult,
  workerBar,
  type Abr,
  type DipId,
  type FailurePreset,
  type Granularity,
  type IspMode,
  type LadderId,
  type Model,
  type Outputs,
  type Pricing,
  type SimParams,
  type TopRungs,
  type UploadMode,
  type View,
} from './sim';

const CONTROLS_INGEST = { qps: { ...QPS_CONTROL, unit: 'uploads/min' }, nodeFailure: true, partition: PARTITION };
const CONTROLS_DELIVERY = { nodeFailure: true, partition: PARTITION };
const EDGES = edgesFor();

const stepIndex = (steps: readonly number[], v: number) => {
  const i = steps.indexOf(v);
  return i >= 0 ? i : 0;
};

function NumSeg({
  label,
  value,
  options,
  onChange,
  format,
}: {
  label: string;
  value: number;
  options: readonly number[];
  onChange: (v: number) => void;
  format?: (v: number) => string;
}) {
  return (
    <Segmented<string>
      label={label}
      value={String(value)}
      onChange={(v) => onChange(Number(v))}
      options={options.map((o) => ({ value: String(o), label: format ? format(o) : String(o) }))}
    />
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
  const [params, setParams] = useState<SimParams>(DEFAULT_PARAMS);
  const [canvas, setCanvas] = useState<CanvasSimState>(INITIAL_CANVAS);
  const [view, setView] = useState<View>('ingest');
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
  const ing = view === 'ingest';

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
        title="Upload-to-Play Lab"
        description={
          <>
            Uploads arrive as a Poisson stream; preemptions are Poisson per worker; a preempted task restarts from zero unless it
            is inside the notice window with drain on; all chunks of one rung cost the same. Viewers watch titles from the head
            with the full ladder; bandwidth per viewer is lognormal with a fixed dip pattern. Delivery hit ratios reuse the M11
            Che solver. Queue waits are Sakasegawa and Cobham approximations; prices, speeds and bitrates are indicative. The
            ladder chosen in Ingest is the ladder the Delivery view switches across; the qps slider (uploads/min) applies to
            Ingest only.
          </>
        }
        nodes={nodes}
        edges={EDGES}
        groups={GROUPS}
        height={440}
        controls={ing ? CONTROLS_INGEST : CONTROLS_DELIVERY}
        simulate={simulate}
        state={canvas}
        onStateChange={(s) => {
          setCanvas(s);
          setActivePreset(null);
        }}
        onReset={() => {
          setParams(DEFAULT_PARAMS);
          setView('ingest');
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
                  { value: 'ingest', label: 'Ingest' },
                  { value: 'delivery', label: 'Delivery' },
                ]}
              />
              {ing ? (
                <>
                  <NumSeg label="Mean source length (min)" value={p.D} options={D_STEPS} onChange={(v) => set('D', v)} />
                  <Segmented<LadderId>
                    label="Rendition ladder"
                    value={p.ladder}
                    onChange={(v) => set('ladder', v)}
                    options={[
                      { value: '4', label: '4 rungs (≤ 720p)' },
                      { value: '5', label: '5 rungs (≤ 1080p)' },
                      { value: '7', label: '7 rungs (≤ 2160p)' },
                    ]}
                  />
                  <Segmented<Granularity>
                    label="Task granularity"
                    value={p.granularity}
                    onChange={(v) => set('granularity', v)}
                    options={[
                      { value: 'whole', label: 'Whole file per rung' },
                      { value: 'chunked', label: 'Chunked' },
                    ]}
                  />
                  <StepSlider
                    label="Spot reclaim rate"
                    value={p.reclaim}
                    steps={RECLAIM_STEPS}
                    onChange={(v) => set('reclaim', v)}
                    format={(v) => `${v}% of workers/h`}
                    disabled={p.pricing === 'onDemand'}
                    disabledText="on-demand"
                  />
                </>
              ) : (
                <>
                  <StepSlider label="Concurrent viewers" value={p.V} steps={V_STEPS} onChange={(v) => set('V', v)} format={(v) => fmtRate(v)} />
                  <Segmented<Abr>
                    label="ABR policy"
                    value={p.abr}
                    onChange={(v) => set('abr', v)}
                    options={[
                      { value: 'fixed', label: 'Fixed top rung' },
                      { value: 'throughput', label: 'Throughput-based' },
                      { value: 'buffer', label: 'Buffer-based' },
                    ]}
                  />
                  <StepSlider
                    label="Median viewer bandwidth"
                    value={p.medianMbps}
                    steps={BW_STEPS}
                    onChange={(v) => set('medianMbps', v)}
                    format={(v) => `${v} Mbps`}
                  />
                  <Segmented<IspMode>
                    label="ISP-embedded caches"
                    value={p.isp}
                    onChange={(v) => set('isp', v)}
                    options={[
                      { value: 'off', label: 'Off' },
                      { value: 'prefill', label: 'On, off-peak prefill' },
                      { value: 'pull', label: 'On, pull-through' },
                    ]}
                  />
                  <StepSlider
                    label="Popularity skew (Zipf α)"
                    value={p.alpha}
                    steps={ALPHA_STEPS}
                    onChange={(v) => set('alpha', v)}
                    format={(v) => v.toFixed(1)}
                  />
                </>
              )}
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-2 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
                <Group label="Upload (Ingest view)">
                  <Segmented<UploadMode>
                    label="Upload mode"
                    value={p.uploadMode}
                    onChange={(v) => set('uploadMode', v)}
                    options={[
                      { value: 'single', label: 'Single PUT (restart on failure)' },
                      { value: 'resumable', label: 'Resumable parts' },
                    ]}
                  />
                  {p.uploadMode === 'single' ? (
                    <NotApplicable label="Part size" text="n/a (single PUT)" />
                  ) : (
                    <NumSeg label="Part size (MiB)" value={p.partMiB} options={PART_STEPS} onChange={(v) => set('partMiB', v)} />
                  )}
                  <NumSeg label="Uplink (Mbps)" value={p.uplink} options={UPLINK_STEPS} onChange={(v) => set('uplink', v)} />
                  <StepSlider label="Connection drops per hour" value={p.drops} steps={DROP_STEPS} onChange={(v) => set('drops', v)} format={(v) => String(v)} />
                </Group>
                <Group label="Transcoding (Ingest view)">
                  <StepSlider label="Encode workers W" value={p.W} steps={W_STEPS} onChange={(v) => set('W', v)} format={(v) => fmtRate(v)} />
                  {p.granularity === 'whole' ? (
                    <NotApplicable label="Chunk length" text="n/a (whole file)" />
                  ) : (
                    <NumSeg label="Chunk length (s)" value={p.chunkS} options={CHUNK_STEPS} onChange={(v) => set('chunkS', v)} />
                  )}
                  <Toggle label="Drain on 2-min notice" checked={p.drain} onChange={(v) => set('drain', v)} />
                  <Toggle label="Fast-start rung first (priority lane)" checked={p.priority} onChange={(v) => set('priority', v)} />
                  <Segmented<TopRungs>
                    label="Top rungs (≥ 1080p)"
                    value={p.topRungs}
                    onChange={(v) => set('topRungs', v)}
                    options={[
                      { value: 'every', label: 'Encode for every upload' },
                      { value: 'hot', label: 'Only for hot videos' },
                    ]}
                  />
                  {p.topRungs === 'every' ? (
                    <NotApplicable label="Hot share" text="n/a (every upload)" />
                  ) : (
                    <NumSeg label="Hot share (%)" value={p.hotShare} options={HOT_STEPS} onChange={(v) => set('hotShare', v)} />
                  )}
                  <Segmented<Outputs>
                    label="Outputs"
                    value={p.outputs}
                    onChange={(v) => set('outputs', v)}
                    options={[
                      { value: 'writeOnce', label: 'Write-once keys + atomic manifest' },
                      { value: 'inPlace', label: 'Overwrite in place + append to playlist' },
                    ]}
                  />
                </Group>
                <Group label="Delivery (Delivery view)">
                  <NumSeg label="Catalog titles N" value={p.N} options={N_STEPS} onChange={(v) => set('N', v)} format={(v) => fmtRate(v)} />
                  <StepSlider
                    label="ISP cache capacity"
                    value={p.ispPct}
                    steps={ISPPCT_STEPS}
                    onChange={(v) => set('ispPct', v)}
                    format={(v) => `${v}% of catalog`}
                    disabled={p.isp === 'off'}
                    disabledText="off"
                  />
                  <StepSlider
                    label="Viewers behind embedded ISPs"
                    value={p.coverage}
                    steps={COV_STEPS}
                    onChange={(v) => set('coverage', v)}
                    format={(v) => `${v}%`}
                    disabled={p.isp === 'off'}
                    disabledText="off"
                  />
                  <StepSlider label="CDN edge capacity" value={p.cdnPct} steps={CDNPCT_STEPS} onChange={(v) => set('cdnPct', v)} format={(v) => `${v}% of catalog`} />
                  <NumSeg label="Player buffer target (s)" value={p.bufferS} options={BUF_STEPS} onChange={(v) => set('bufferS', v)} />
                  <Segmented<DipId>
                    label="Network dip"
                    value={p.dip}
                    onChange={(v) => set('dip', v)}
                    options={(Object.keys(DIP) as DipId[]).map((k) => ({ value: k, label: DIP[k].label }))}
                  />
                </Group>
                <Group label="Cost (both views)">
                  <NumSeg label="CDN egress $/GB" value={p.egress} options={EGRESS_STEPS} onChange={(v) => set('egress', v)} format={(v) => `$${v}`} />
                  <Segmented<Pricing>
                    label="Worker pricing"
                    value={p.pricing}
                    onChange={(v) => set('pricing', v)}
                    options={[
                      { value: 'spot', label: 'Spot' },
                      { value: 'onDemand', label: 'On-demand' },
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
const GRID = '#27272a';
const AXIS = '#52525b';
const TOOLTIP = { background: '#09090b', border: '1px solid #27272a', fontSize: 11 };

interface Seg {
  label: string;
  value: number;
  className: string;
  text: string;
}

function StackBar({ title, segs }: { title: string; segs: Seg[] }) {
  const pct = (v: number) => `${(Math.max(v, 0) * 100).toFixed(1)}%`;
  return (
    <div>
      <p className="mb-1 text-[11px] text-zinc-400">{title}</p>
      <div className="flex h-5 w-full overflow-hidden rounded border border-zinc-800 bg-zinc-800/40">
        {segs.map((s) => (
          <div key={s.label} style={{ width: pct(s.value) }} className={s.className} title={s.label} />
        ))}
      </div>
      <div className="mt-1 flex flex-wrap gap-x-4 font-mono text-[10px] tabular-nums">
        {segs.map((s) => (
          <span key={s.label} className={s.text}>
            {s.label} {pct(s.value)}
          </span>
        ))}
      </div>
    </div>
  );
}

function Panel({ m, s, view }: { m: Model; s: CanvasSimState; view: View }) {
  const p = m.params;
  const ing = view === 'ingest';
  const wb = useMemo(() => workerBar(m.ing), [m.ing]);
  const bb = useMemo(() => bytesBar(m.del), [m.del]);
  const chunkData = useMemo(() => (ing ? chunkSweep(p, s) : []), [ing, p, s]);
  const bwData = useMemo(() => (!ing ? bwSweep(p, m.del) : []), [ing, p, m.del]);

  return (
    <div className="space-y-3">
      <div className="space-y-2 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
        {ing ? (
          <StackBar
            title="Fleet time"
            segs={[
              { label: 'useful encode', value: wb.useful, className: 'bg-emerald-500/70', text: 'text-emerald-300' },
              { label: 'overhead', value: wb.overhead, className: 'bg-amber-500/70', text: 'text-amber-300' },
              { label: 'rework lost to reclaims', value: wb.rework, className: 'bg-rose-500/80', text: 'text-rose-300' },
              { label: 'idle', value: wb.idle, className: 'bg-zinc-600/50', text: 'text-zinc-400' },
            ]}
          />
        ) : (
          <StackBar
            title="Where bytes are served"
            segs={[
              { label: 'ISP caches', value: bb.isp, className: 'bg-emerald-500/70', text: 'text-emerald-300' },
              { label: 'CDN hit', value: bb.cdn, className: 'bg-sky-500/70', text: 'text-sky-300' },
              { label: 'shield / origin', value: bb.origin, className: 'bg-amber-500/70', text: 'text-amber-300' },
            ]}
          />
        )}
      </div>

      <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
        {ing ? (
          <>
            <p className="text-[11px] font-medium text-zinc-300">Chunk length: time to all rungs vs work wasted</p>
            <p className="mb-1 text-[10px] text-zinc-500">
              sky = all rungs ready (min, capped at 24 h) · amber = work wasted (%) · dashed line = current setting
            </p>
            <div className="h-48">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chunkData} margin={{ top: 6, right: 8, bottom: 0, left: -4 }}>
                  <CartesianGrid stroke={GRID} vertical={false} />
                  <XAxis dataKey="label" stroke={AXIS} fontSize={10} />
                  <YAxis yAxisId="l" stroke={AXIS} fontSize={10} tickFormatter={(v: number) => fmtRate(v)} />
                  <YAxis yAxisId="r" orientation="right" stroke={AXIS} fontSize={10} domain={[0, 100]} tickFormatter={(v: number) => `${v}%`} />
                  <Tooltip contentStyle={TOOLTIP} />
                  <Legend wrapperStyle={{ fontSize: 10 }} />
                  <ReferenceLine yAxisId="l" x={currentChunkLabel(p)} stroke={SKY} strokeDasharray="4 3" />
                  <Line yAxisId="l" dataKey="ready" name="All rungs ready (min)" stroke={SKY} dot strokeWidth={1.5} isAnimationActive={false} />
                  <Line yAxisId="r" dataKey="waste" name="Work wasted (%)" stroke={AMBER} dot strokeWidth={1.5} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </>
        ) : (
          <>
            <p className="text-[11px] font-medium text-zinc-300">Rebuffer ratio vs median bandwidth, by ABR policy</p>
            <p className="mb-1 text-[10px] text-zinc-500">
              ladder top {m.del.topMbps} Mbps · buffer {p.bufferS} s · dip {DIP[p.dip].label} · log x
            </p>
            <div className="h-48">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={bwData} margin={{ top: 6, right: 8, bottom: 0, left: -4 }}>
                  <CartesianGrid stroke={GRID} vertical={false} />
                  <XAxis dataKey="bw" scale="log" type="number" domain={[1, 25]} ticks={[...BW_STEPS]} stroke={AXIS} fontSize={10} tickFormatter={(v: number) => `${v}`} />
                  <YAxis stroke={AXIS} fontSize={10} domain={[0, 100]} tickFormatter={(v: number) => `${v}%`} />
                  <Tooltip contentStyle={TOOLTIP} labelFormatter={(v) => `median ${v} Mbps`} formatter={(v, name) => [`${Number(v).toFixed(1)}%`, String(name)]} />
                  <Legend wrapperStyle={{ fontSize: 10 }} />
                  <ReferenceLine x={p.medianMbps} stroke={SKY} strokeDasharray="4 3" />
                  <Line dataKey="fixed" name="Fixed top rung" stroke={ROSE} dot={false} strokeWidth={1.5} isAnimationActive={false} />
                  <Line dataKey="throughput" name="Throughput-based" stroke={AMBER} dot={false} strokeWidth={1.5} isAnimationActive={false} />
                  <Line dataKey="buffer" name="Buffer-based" stroke={EMERALD} dot={false} strokeWidth={1.5} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </>
        )}
      </div>

      <p className="text-[11px] leading-relaxed text-zinc-500">
        Indicative; verify against current docs. Encode speed {K.SPEED_FACTOR} worker-min per source-min per 1080p-equivalent; task
        overhead {K.TASK_OVERHEAD_S} s; spot notice {K.NOTICE_MIN} min; {K.ON_DEMAND_FLOOR * 100}% on-demand floor; segment {K.SEG_S} s; bandwidth lognormal σ {K.SIGMA_BW}; ISP appliances ${K.OCA_MONTH}/month per {K.OCA_GBPS} Gbps.
        Queue waits use a Sakasegawa/Cobham approximation (exact M/M/c differs at small W). ISP prefill assumes a perfect popularity forecast, so it is an upper bound.
      </p>
    </div>
  );
}
