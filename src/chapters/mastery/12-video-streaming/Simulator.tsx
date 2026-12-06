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
import { AlertTriangle, Compass, Info, Zap } from 'lucide-react';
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
  finite,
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

function fmtMin(m: number): string {
  const v = Math.max(0, finite(m));
  if (v >= K.WAIT_CAP_MIN) return '>24 h (saturated)';
  if (v < 1) return `${(v * 60).toFixed(0)} s`;
  if (v < 120) return `${v.toFixed(v < 10 ? 1 : 0)} min`;
  return `${(v / 60).toFixed(1)} h`;
}

function fmtPct(f: number, digits = 1): string {
  const v = Math.max(0, finite(f)) * 100;
  if (v === 0) return '0%';
  if (v < 0.1) return '<0.1%';
  return `${v.toFixed(v < 10 ? digits : 0)}%`;
}

const fmtNum = (x: number, d = 1) => finite(x).toFixed(d);
const fmtGbps = (v: number) => `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} Gbps`;

export function HintTerm({
  children,
  hint,
  as = 'span',
  className,
}: {
  children: ReactNode;
  hint: string;
  as?: 'dt' | 'span';
  className?: string;
}) {
  const Tag = as;
  return (
    <Tag
      tabIndex={0}
      className={cn(
        'group/hint relative inline-flex cursor-help items-center gap-1 border-b border-dotted border-zinc-500/80 text-zinc-200 focus:outline-none focus:ring-1 focus:ring-sky-400/60',
        className,
      )}
    >
      <span>{children}</span>
      <Info className="size-3.5 shrink-0 text-zinc-500 opacity-70" aria-hidden="true" />
      <span
        role="tooltip"
        className="pointer-events-none absolute bottom-full left-0 z-30 mb-1.5 hidden w-64 max-w-[calc(100vw-3rem)] rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-left font-sans text-[11px] font-normal leading-relaxed text-zinc-200 group-hover/hint:block group-focus-within/hint:block"
      >
        {hint}
      </span>
    </Tag>
  );
}

function ControlField({ hint, children }: { hint: string; children: ReactNode }) {
  return (
    <div className="flex min-w-[180px] flex-col gap-0.5">
      <div>{children}</div>
      <p className="max-w-[260px] text-[10px] leading-snug text-zinc-500">{hint}</p>
    </div>
  );
}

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
      <div className="rounded-lg border border-sky-500/25 bg-sky-500/5 px-3 py-2.5">
        <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-sky-300">
          <Compass className="size-3.5 opacity-70" /> Try this in 60 seconds
        </p>
        <ol className="space-y-1 text-xs leading-relaxed text-zinc-300">
          <li>
            <span className="font-mono text-sky-300">1.</span> Click{' '}
            <span className="font-medium text-zinc-100">Feature films, whole-file encodes on spot</span>, check the rework bar,
            then flip <span className="font-medium text-zinc-100">Task granularity</span> to{' '}
            <span className="font-medium text-zinc-100">Chunked</span> to watch wasted spot time collapse.
          </li>
          <li>
            <span className="font-mono text-sky-300">2.</span> Open{' '}
            <span className="font-medium text-zinc-100">Advanced → Top rungs (≥ 1080p)</span> on the 7-rung ladder and switch to{' '}
            <span className="font-medium text-zinc-100">Only for hot videos</span> to see daily TB added and compute drop on
            long-tail catalogs.
          </li>
          <li>
            <span className="font-mono text-sky-300">3.</span> Click{' '}
            <span className="font-medium text-zinc-100">Top rung on mobile networks</span>, compare{' '}
            <span className="font-medium text-zinc-100">Fixed → Throughput → Buffer-based</span> ABR, then set{' '}
            <span className="font-medium text-zinc-100">Network dip</span> to <span className="font-mono">30 s to 20%</span> in
            Advanced.
          </li>
        </ol>
      </div>

      <div>
        <p className="mb-2 flex items-center gap-1.5 text-xs text-zinc-400">
          <Zap className="size-3.5 text-amber-400 opacity-70" /> Failure presets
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
          <div className="space-y-3">
            <div className="flex flex-wrap items-start gap-x-6 gap-y-2.5">
              <ControlField hint="Toggle between creator ingest/transcoding and viewer ABR/CDN delivery.">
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
              </ControlField>
              {ing ? (
                <>
                  <ControlField hint="Average uploaded video duration; longer sources amplify whole-file spot reclaim risk.">
                    <NumSeg label="Mean source length (min)" value={p.D} options={D_STEPS} onChange={(v) => set('D', v)} />
                  </ControlField>
                  <ControlField hint="Output resolutions to encode; 1440p + 2160p add over 70% of total encode compute.">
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
                  </ControlField>
                  <ControlField hint="Whole file runs one long task per rung; Chunked splits at GOP keyframes for parallel spot work.">
                    <Segmented<Granularity>
                      label="Task granularity"
                      value={p.granularity}
                      onChange={(v) => set('granularity', v)}
                      options={[
                        { value: 'whole', label: 'Whole file per rung' },
                        { value: 'chunked', label: 'Chunked' },
                      ]}
                    />
                  </ControlField>
                  <ControlField hint="Fraction of spot workers preempted per hour; unprotected tasks restart from zero.">
                    <StepSlider
                      label="Spot reclaim rate"
                      value={p.reclaim}
                      steps={RECLAIM_STEPS}
                      onChange={(v) => set('reclaim', v)}
                      format={(v) => `${v}% of workers/h`}
                      disabled={p.pricing === 'onDemand'}
                      disabledText="on-demand"
                    />
                  </ControlField>
                </>
              ) : (
                <>
                  <ControlField hint="Simultaneous active streams; drives total egress Gbps and CDN/appliance spend.">
                    <StepSlider label="Concurrent viewers" value={p.V} steps={V_STEPS} onChange={(v) => set('V', v)} format={(v) => fmtRate(v)} />
                  </ControlField>
                  <ControlField hint="Fixed pins max quality; Throughput tracks recent speed; Buffer adapts directly to buffer fill.">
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
                  </ControlField>
                  <ControlField hint="Typical viewer download speed; real users spread widely around this median (lognormal).">
                    <StepSlider
                      label="Median viewer bandwidth"
                      value={p.medianMbps}
                      steps={BW_STEPS}
                      onChange={(v) => set('medianMbps', v)}
                      format={(v) => `${v} Mbps`}
                    />
                  </ControlField>
                  <ControlField hint="Open Connect-style boxes inside ISPs: off-peak prefill for the head vs. on-demand pull-through.">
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
                  </ControlField>
                  <ControlField hint="Higher α means a few viral titles get most views, raising ISP and CDN cache hit ratios.">
                    <StepSlider
                      label="Popularity skew (Zipf α)"
                      value={p.alpha}
                      steps={ALPHA_STEPS}
                      onChange={(v) => set('alpha', v)}
                      format={(v) => v.toFixed(1)}
                    />
                  </ControlField>
                </>
              )}
            </div>

            <details className="group">
              <summary className="cursor-pointer text-xs text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-3 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2.5">
                <Group label="Upload (Ingest view)">
                  <ControlField hint="Single PUT restarts from byte 0 on any drop; Resumable retries only the active part.">
                    <Segmented<UploadMode>
                      label="Upload mode"
                      value={p.uploadMode}
                      onChange={(v) => set('uploadMode', v)}
                      options={[
                        { value: 'single', label: 'Single PUT (restart on failure)' },
                        { value: 'resumable', label: 'Resumable parts' },
                      ]}
                    />
                  </ControlField>
                  <ControlField hint="Size of each multipart chunk; too small can exceed S3's 10,000-part limit on long files.">
                    {p.uploadMode === 'single' ? (
                      <NotApplicable label="Part size" text="n/a (single PUT)" />
                    ) : (
                      <NumSeg label="Part size (MiB)" value={p.partMiB} options={PART_STEPS} onChange={(v) => set('partMiB', v)} />
                    )}
                  </ControlField>
                  <ControlField hint="Creator mobile or broadband upload speed; sets raw transfer time before retries.">
                    <NumSeg label="Uplink (Mbps)" value={p.uplink} options={UPLINK_STEPS} onChange={(v) => set('uplink', v)} />
                  </ControlField>
                  <ControlField hint="How often the upload connection drops per hour (cell handoffs, flaky Wi-Fi).">
                    <StepSlider label="Connection drops per hour" value={p.drops} steps={DROP_STEPS} onChange={(v) => set('drops', v)} format={(v) => String(v)} />
                  </ControlField>
                </Group>

                <Group label="Transcoding (Ingest view)">
                  <ControlField hint="Total encode worker pool; once demand exceeds W, queues grow without bound.">
                    <StepSlider label="Encode workers W" value={p.W} steps={W_STEPS} onChange={(v) => set('W', v)} format={(v) => fmtRate(v)} />
                  </ControlField>
                  <ControlField hint="Duration of each GOP chunk: short chunks pay 2 s startup tax; long chunks risk spot reclaims.">
                    {p.granularity === 'whole' ? (
                      <NotApplicable label="Chunk length" text="n/a (whole file)" />
                    ) : (
                      <NumSeg label="Chunk length (s)" value={p.chunkS} options={CHUNK_STEPS} onChange={(v) => set('chunkS', v)} />
                    )}
                  </ControlField>
                  <ControlField hint="Let tasks finish during the 2-minute EC2 interruption warning instead of killing them immediately.">
                    <Toggle label="Drain on 2-min notice" checked={p.drain} onChange={(v) => set('drain', v)} />
                  </ControlField>
                  <ControlField hint="Put the 360p fast-start rung in a dedicated priority queue so videos play fast during spikes.">
                    <Toggle label="Fast-start rung first (priority lane)" checked={p.priority} onChange={(v) => set('priority', v)} />
                  </ControlField>
                  <ControlField hint="Encode ≥1080p upfront for every upload, or lazily only when videos cross a view threshold.">
                    <Segmented<TopRungs>
                      label="Top rungs (≥ 1080p)"
                      value={p.topRungs}
                      onChange={(v) => set('topRungs', v)}
                      options={[
                        { value: 'every', label: 'Encode for every upload' },
                        { value: 'hot', label: 'Only for hot videos' },
                      ]}
                    />
                  </ControlField>
                  <ControlField hint="Share of uploaded videos that get enough views to trigger lazy ≥1080p encoding.">
                    {p.topRungs === 'every' ? (
                      <NotApplicable label="Hot share" text="n/a (every upload)" />
                    ) : (
                      <NumSeg label="Hot share (%)" value={p.hotShare} options={HOT_STEPS} onChange={(v) => set('hotShare', v)} />
                    )}
                  </ControlField>
                  <ControlField hint="Write-once keys + atomic manifest swap prevents players fetching mixed segments across retries.">
                    <Segmented<Outputs>
                      label="Outputs"
                      value={p.outputs}
                      onChange={(v) => set('outputs', v)}
                      options={[
                        { value: 'writeOnce', label: 'Write-once keys + atomic manifest' },
                        { value: 'inPlace', label: 'Overwrite in place + append to playlist' },
                      ]}
                    />
                  </ControlField>
                </Group>

                <Group label="Delivery (Delivery view)">
                  <ControlField hint="Total active video titles; larger libraries grow storage and stretch cache coverage.">
                    <NumSeg label="Catalog titles N" value={p.N} options={N_STEPS} onChange={(v) => set('N', v)} format={(v) => fmtRate(v)} />
                  </ControlField>
                  <ControlField hint="Share of the catalog that fits on embedded ISP cache appliances.">
                    <StepSlider
                      label="ISP cache capacity"
                      value={p.ispPct}
                      steps={ISPPCT_STEPS}
                      onChange={(v) => set('ispPct', v)}
                      format={(v) => `${v}% of catalog`}
                      disabled={p.isp === 'off'}
                      disabledText="off"
                    />
                  </ControlField>
                  <ControlField hint="Share of viewers connected to ISPs that host your embedded cache appliances.">
                    <StepSlider
                      label="Viewers behind embedded ISPs"
                      value={p.coverage}
                      steps={COV_STEPS}
                      onChange={(v) => set('coverage', v)}
                      format={(v) => `${v}%`}
                      disabled={p.isp === 'off'}
                      disabledText="off"
                    />
                  </ControlField>
                  <ControlField hint="Share of the catalog held at CDN edge PoPs (hit ratio solved via M11 Che math).">
                    <StepSlider label="CDN edge capacity" value={p.cdnPct} steps={CDNPCT_STEPS} onChange={(v) => set('cdnPct', v)} format={(v) => `${v}% of catalog`} />
                  </ControlField>
                  <ControlField hint="Seconds of video buffered ahead in the player to absorb temporary bandwidth drops.">
                    <NumSeg label="Player buffer target (s)" value={p.bufferS} options={BUF_STEPS} onChange={(v) => set('bufferS', v)} />
                  </ControlField>
                  <ControlField hint="Simulated sudden mobile throughput drop (duration and remaining speed fraction).">
                    <Segmented<DipId>
                      label="Network dip"
                      value={p.dip}
                      onChange={(v) => set('dip', v)}
                      options={(Object.keys(DIP) as DipId[]).map((k) => ({ value: k, label: DIP[k].label }))}
                    />
                  </ControlField>
                </Group>

                <Group label="Cost (both views)">
                  <ControlField hint="Committed bulk CDN egress rate; high-volume contracts drop to fractions of a cent per GB.">
                    <NumSeg label="CDN egress $/GB" value={p.egress} options={EGRESS_STEPS} onChange={(v) => set('egress', v)} format={(v) => `$${v}`} />
                  </ControlField>
                  <ControlField hint="Spot instances cost ~3× less than on-demand but introduce hourly preemption reclaims.">
                    <Segmented<Pricing>
                      label="Worker pricing"
                      value={p.pricing}
                      onChange={(v) => set('pricing', v)}
                      options={[
                        { value: 'spot', label: 'Spot' },
                        { value: 'onDemand', label: 'On-demand' },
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
const GRID = '#27272a';
const AXIS = '#52525b';
const TOOLTIP = { background: '#09090b', border: '1px solid #27272a', fontSize: 11 };

interface Seg {
  label: string;
  value: number;
  className: string;
  text: string;
}

function StackBar({ title, subtitle, segs }: { title: string; subtitle: string; segs: Seg[] }) {
  const pct = (v: number) => `${(Math.max(v, 0) * 100).toFixed(1)}%`;
  return (
    <div>
      <p className="text-[11px] font-medium text-zinc-300">{title}</p>
      <p className="mb-1.5 text-[10px] text-zinc-500">{subtitle}</p>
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
    <div className="rounded-md border border-zinc-800/80 bg-zinc-900/40 px-2.5 py-2">
      <HintTerm as="dt" hint={hint} className="text-[11px] font-medium text-zinc-300">
        {label}
      </HintTerm>
      <dd className={cn('mt-1 font-mono text-xs font-medium tabular-nums', toneClass)}>{value}</dd>
      <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">{subtitle}</p>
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
  const chunkCeilingHit = ing && chunkData.some((pt) => pt.ready >= K.WAIT_CAP_MIN);
  const originOffload = 1 - m.del.originGbps / Math.max(m.del.totalGbps, 1e-9);
  const savedTbDay = Math.max(0, m.ing.fullTBday - m.ing.TBday);

  return (
    <div className="space-y-3">
      {ing ? (
        <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <ReadoutCard
            label="Rework vs. overhead"
            hint="Busy worker time split between spot-preemption restarts ((e^(θL)−1)/θ) and the 2 s per-task scheduling/startup tax."
            value={`${fmtPct(m.ing.reworkPct, 0)} / ${fmtPct(m.ing.overheadPct, 0)}`}
            subtitle="Spot restart loss vs. per-task startup tax."
            tone={m.ing.waste < 0.05 ? 'ok' : m.ing.waste < 0.2 ? 'warn' : 'bad'}
          />
          <ReadoutCard
            label="Fleet load (ρ)"
            hint="Demand in worker-min/min divided by active encode workers W. Above 100%, tasks pile up indefinitely."
            value={m.ing.rho >= 1 ? '>100% (saturated)' : fmtPct(m.ing.rho, 0)}
            subtitle={`${fmtRate(m.ing.demand)} worker-min/min across ${fmtRate(m.ing.Weff)} workers.`}
            tone={m.ing.rho < 0.7 ? 'ok' : m.ing.rho < 1 ? 'warn' : 'bad'}
          />
          <ReadoutCard
            label="Fast-start vs. full"
            hint="Time until 360p is playable in the priority lane compared to when all non-lazy rungs finish."
            value={`${fmtMin(m.ing.ttpFast)} / ${fmtMin(m.ing.ttpAll)}`}
            subtitle="360p first-playable vs. all baseline rungs ready."
            tone={m.ing.ttpFast < 2 ? 'ok' : m.ing.ttpFast < 30 ? 'warn' : 'bad'}
          />
          <ReadoutCard
            label="Lazy top-rung savings"
            hint="Daily rendition storage avoided by encoding ≥1080p rungs only once a video crosses the popularity threshold."
            value={p.topRungs === 'hot' ? `${fmtNum(savedTbDay, 0)} TB/day saved` : '0 TB/day (eager)'}
            subtitle={p.topRungs === 'hot' ? `Only ${p.hotShare}% of uploads trigger ≥1080p.` : 'Every upload encodes all rungs upfront.'}
            tone={p.topRungs === 'hot' && savedTbDay > 0 ? 'ok' : 'neutral'}
          />
        </dl>
      ) : (
        <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <ReadoutCard
            label="Rebuffer ratio"
            hint="Mean fraction of playback spent stalled across 9 lognormal viewer-bandwidth quantiles, including the network dip."
            value={fmtPct(m.del.rebuffer, 1)}
            subtitle="Average stall share; >2% triggers viewer abandonment."
            tone={m.del.rebuffer < 0.005 ? 'ok' : m.del.rebuffer < 0.02 ? 'warn' : 'bad'}
          />
          <ReadoutCard
            label="Startup p90"
            hint="Approximate 90th-percentile time-to-first-frame: blended cache TTFB plus downloading the first 4 s segment."
            value={`${fmtNum(m.del.startupP90)} s`}
            subtitle="90th-percentile time to first video frame."
            tone={m.del.startupP90 < 2 ? 'ok' : m.del.startupP90 < 5 ? 'warn' : 'bad'}
          />
          <ReadoutCard
            label="Origin offload"
            hint="Share of viewer video throughput served by ISP caches, CDN edges, or Origin Shield instead of hitting object storage (M11 Che math)."
            value={fmtPct(originOffload, 1)}
            subtitle={`${fmtGbps(m.del.originGbps)} hits origin out of ${fmtGbps(m.del.totalGbps)}.`}
            tone={originOffload >= 0.99 ? 'ok' : originOffload >= 0.95 ? 'warn' : 'bad'}
          />
          <ReadoutCard
            label="Unit delivery cost"
            hint="Self-built CDN egress + ISP appliances + catalog storage per 1,000 viewer-minutes watched."
            value={`$${fmtNum(m.del.per1k, 3)} / 1k min`}
            subtitle="Compare against ~$1.00 / 1,000 min managed list price."
            tone="neutral"
          />
        </dl>
      )}

      <div className="space-y-2 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
        {ing ? (
          <StackBar
            title="Fleet time breakdown"
            subtitle="How total worker-minutes split across useful encoding, per-task startup overhead, spot reclaim rework, and idle headroom."
            segs={[
              { label: 'useful encode', value: wb.useful, className: 'bg-emerald-500/70', text: 'text-emerald-300' },
              { label: 'overhead', value: wb.overhead, className: 'bg-amber-500/70', text: 'text-amber-300' },
              { label: 'rework lost to reclaims', value: wb.rework, className: 'bg-rose-500/80', text: 'text-rose-300' },
              { label: 'idle', value: wb.idle, className: 'bg-zinc-600/50', text: 'text-zinc-400' },
            ]}
          />
        ) : (
          <StackBar
            title="Where viewer bytes are served"
            subtitle="Traffic split between ISP-embedded appliances, CDN edge cache hits, and remaining shield/origin traffic (reusing M11 Che math)."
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
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-[11px] font-medium text-zinc-300">Chunk length: time to all rungs vs work wasted</p>
              <span className="font-mono text-[10px] tabular-nums text-zinc-500">ceiling: 1,440 min (24 h cap)</span>
            </div>
            <p className="mb-1 text-[10px] text-zinc-500">
              U-shape trade-off: tiny chunks (4 s) burn CPU on 2 s startup overhead; whole-file tasks lose hours to spot reclaims. sky = all rungs ready · amber = work wasted (%) · dashed = current setting.
            </p>
            {chunkCeilingHit && (
              <p className="mb-1.5 flex items-center gap-1.5 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-300">
                <AlertTriangle className="size-3.5 shrink-0 opacity-70" />
                Chart ceiling hit: at least one chunk setting is clamped at 1,440 min (24 h) because spot rework or arrival rate saturates the worker pool.
              </p>
            )}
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
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-[11px] font-medium text-zinc-300">Rebuffer ratio vs median bandwidth, by ABR policy</p>
              <span className="font-mono text-[10px] tabular-nums text-zinc-500">ceiling: 100% stall · SLA target &lt; 2%</span>
            </div>
            <p className="mb-1 text-[10px] text-zinc-500">
              ladder top {m.del.topMbps} Mbps · buffer {p.bufferS} s · dip {DIP[p.dip].label} · log x · dashed line = current median bandwidth.
            </p>
            {m.del.rebuffer >= 0.02 && (
              <p className="mb-1.5 flex items-center gap-1.5 rounded border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-300">
                <AlertTriangle className="size-3.5 shrink-0 opacity-70" />
                Above 2% rebuffer threshold ({fmtPct(m.del.rebuffer, 1)}): viewers abandon streams; switch to Buffer-based ABR or raise buffer target.
              </p>
            )}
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
