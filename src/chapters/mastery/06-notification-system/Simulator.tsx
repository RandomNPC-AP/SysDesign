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
import { Compass, Zap } from 'lucide-react';
import { ArchitectureCanvas, type CanvasSimState, type MetricTone } from '@/components/lab';
import { Segmented, Slider, Toggle } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import {
  ATTEMPT_STEPS,
  AUDIENCE_STEPS,
  BACKOFF_STEPS,
  CRASH_STEPS,
  DEFAULT_PARAMS,
  DUP_STEPS,
  E_STEPS,
  GAP_STEPS,
  INITIAL_CANVAS,
  K,
  M_STEPS,
  PRESETS,
  QPS_CONTROL,
  QUOTA_STEPS,
  RESERVE_STEPS,
  SEND_STEPS,
  TTL_MKT_STEPS,
  TTL_OTP_STEPS,
  VIS_STEPS,
  WINDOW_STEPS,
  edgesFor,
  fmtCount,
  fmtDur,
  fmtPct,
  fmtRate,
  fmtWindow,
  latencySeries,
  makeModel,
  nodesFor,
  otpTone,
  quotaSplit,
  toResult,
  type Dedup,
  type FailurePreset,
  type Model,
  type Retry,
  type SimParams,
  type Topology,
} from './sim';

const CONTROLS = { qps: { ...QPS_CONTROL, unit: 'OTP/s' }, nodeFailure: true };
const EDGES = edgesFor();

const stepIndex = (steps: readonly number[], v: number) => {
  const i = steps.indexOf(v);
  return i >= 0 ? i : 0;
};

export interface HintTermProps {
  label: ReactNode;
  hint: string;
  as?: 'dt' | 'span';
  className?: string;
}

/** Inline or definition-term label with a plain-English hover/focus tooltip and native title fallback. */
export function HintTerm({ label, hint, as = 'span', className }: HintTermProps) {
  const Tag = as;
  return (
    <Tag
      tabIndex={0}
      title={hint}
      aria-label={typeof label === 'string' ? `${label}: ${hint}` : hint}
      className={cn(
        'group/hint relative inline-flex cursor-help items-center border-b border-dotted border-zinc-600 focus:outline-none focus-visible:border-sky-400',
        className,
      )}
    >
      {label}
      <span
        role="tooltip"
        className="pointer-events-none invisible absolute bottom-full left-0 z-30 mb-1.5 w-64 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-left font-sans text-[11px] font-normal leading-snug text-zinc-200 opacity-0 transition-opacity group-hover/hint:visible group-hover/hint:opacity-100 group-focus-visible/hint:visible group-focus-visible/hint:opacity-100 motion-reduce:transition-none"
      >
        {hint}
      </span>
    </Tag>
  );
}

function ControlField({ helper, children }: { helper: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      {children}
      <span className="max-w-[260px] text-[10px] leading-snug text-zinc-500">{helper}</span>
    </div>
  );
}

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

  const model = useMemo(() => makeModel(params), [params]);
  const simulate = useCallback((s: CanvasSimState) => toResult(model(s)), [model]);
  const current = model(canvas);
  const nodes = useMemo(() => nodesFor(current), [current]);
  const panel = useCallback((s: CanvasSimState) => <Panel m={model(s)} s={s} />, [model]);

  const p = params;
  const active = PRESETS.find((pr) => pr.id === activePreset);
  const reserveOff = p.topology !== 'reserve';

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2.5 text-xs">
        <p className="mb-1.5 flex items-center gap-1.5 font-medium text-zinc-100">
          <Compass className="size-3.5 text-sky-400" />
          Try this in 60 seconds
        </p>
        <ol className="list-decimal space-y-1 pl-4 text-[11px] leading-snug text-zinc-300">
          <li>
            Click <span className="font-medium text-amber-300">Super Bowl blast, one queue</span> — watch 4M pushes trap
            OTPs behind a <span className="font-mono tabular-nums text-zinc-100">~395 s</span> FIFO wall, more than 6×
            past their <span className="font-mono tabular-nums text-zinc-100">60 s</span> TTL.
          </li>
          <li>
            Switch <span className="font-medium text-zinc-100">Topology</span> from{' '}
            <span className="font-medium text-zinc-100">Shared FIFO</span> to{' '}
            <span className="font-medium text-zinc-100">Priority lanes</span>, then{' '}
            <span className="font-medium text-zinc-100">Lanes + quota reservation</span> — see why separate queues alone
            still leak 429s onto OTP calls until a token bucket reserves quota.
          </li>
          <li>
            Click <span className="font-medium text-amber-300">Lanes, shared quota</span>, open{' '}
            <span className="font-medium text-zinc-100">Advanced → Retry on 429</span>, and compare{' '}
            <span className="font-medium text-zinc-100">Immediate</span> vs{' '}
            <span className="font-medium text-zinc-100">Exp backoff / Honor Retry-After</span> (then try{' '}
            <span className="font-medium text-amber-300">Retry chain outlives the lease</span> to trigger the
            visibility-timeout fork-bomb).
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
        title="Notification Lab"
        description={
          <>
            An auth service emits OTPs at a steady rate while a campaign scheduler enqueues one blast of N users at E/s
            from t = 0. Both pass the notification API into one shared FIFO or two lanes, then send workers call one push
            provider that accepts at most Q messages/s and answers 429 above it, rejecting uniformly at random across
            callers. Marketing senders always have work during the blast; send latency is constant; backoff delays use
            their upper bound (no jitter), so latencies are conservative. One provider, one blast; SMS and email are not
            simulated. Click APNs / FCM to take the provider down.
          </>
        }
        nodes={nodes}
        edges={EDGES}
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
              <ControlField helper="Total users targeted by one scheduled marketing blast (0 = OTP traffic only).">
                <Slider
                  label="Blast audience N"
                  value={stepIndex(AUDIENCE_STEPS, p.audience)}
                  min={0}
                  max={AUDIENCE_STEPS.length - 1}
                  onChange={(i) => set('audience', AUDIENCE_STEPS[i])}
                  format={(i) => fmtCount(AUDIENCE_STEPS[i])}
                />
              </ControlField>
              <ControlField helper="Hard accepted msgs/s cap at APNs/FCM; excess attempts get HTTP 429.">
                <Slider
                  label="Provider quota Q"
                  value={stepIndex(QUOTA_STEPS, p.quota)}
                  min={0}
                  max={QUOTA_STEPS.length - 1}
                  onChange={(i) => set('quota', QUOTA_STEPS[i])}
                  format={(i) => `${fmtRate(QUOTA_STEPS[i])} msgs/s`}
                />
              </ControlField>
              <ControlField helper="How OTPs and campaigns share queues and the provider's send quota.">
                <Segmented<Topology>
                  label="Topology"
                  value={p.topology}
                  onChange={(v) => set('topology', v)}
                  options={[
                    { value: 'shared', label: 'Shared FIFO' },
                    { value: 'lanes', label: 'Priority lanes' },
                    { value: 'reserve', label: 'Lanes + quota reservation' },
                  ]}
                />
              </ControlField>
              <ControlField helper="UUID only catches queue retries; derived keys catch upstream re-triggers.">
                <Segmented<Dedup>
                  label="Dedup key"
                  value={p.dedup}
                  onChange={(v) => set('dedup', v)}
                  options={[
                    { value: 'off', label: 'Off' },
                    { value: 'uuid', label: 'Per-enqueue UUID' },
                    { value: 'derived', label: 'Derived from event' },
                  ]}
                />
              </ControlField>
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-3 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2.5">
                <Group label="Senders & quota">
                  <ControlField helper="How fast the scheduler dumps jobs into the queue; faster builds a taller FIFO wall.">
                    <Slider
                      label="Blast enqueue rate E"
                      value={stepIndex(E_STEPS, p.enqueueRate)}
                      min={0}
                      max={E_STEPS.length - 1}
                      onChange={(i) => set('enqueueRate', E_STEPS[i])}
                      format={(i) => `${fmtRate(E_STEPS[i])} msgs/s`}
                    />
                  </ControlField>
                  <ControlField helper="Simultaneous in-flight campaign calls; concurrency above Q only creates 429s.">
                    <Slider
                      label="Marketing sender concurrency M"
                      value={stepIndex(M_STEPS, p.senders)}
                      min={0}
                      max={M_STEPS.length - 1}
                      onChange={(i) => set('senders', M_STEPS[i])}
                      format={(i) => `${M_STEPS[i].toLocaleString()} in flight`}
                    />
                  </ControlField>
                  <ControlField helper="Round-trip time per provider call; sets raw attempt rate S = M / s.">
                    <Slider
                      label="Send latency s"
                      value={stepIndex(SEND_STEPS, p.sendMs)}
                      min={0}
                      max={SEND_STEPS.length - 1}
                      onChange={(i) => set('sendMs', SEND_STEPS[i])}
                      format={(i) => `${SEND_STEPS[i]} ms`}
                    />
                  </ControlField>
                  <ControlField helper="Share of quota held exclusively for OTPs; campaigns are capped at Q − reserve.">
                    <Slider
                      label="OTP reserve R"
                      value={stepIndex(RESERVE_STEPS, p.reservePct)}
                      min={0}
                      max={RESERVE_STEPS.length - 1}
                      onChange={(i) => set('reservePct', RESERVE_STEPS[i])}
                      format={(i) => `${RESERVE_STEPS[i]}% of Q`}
                      disabled={reserveOff}
                      disabledText={p.topology === 'shared' ? 'n/a (shared)' : 'no limiter'}
                    />
                  </ControlField>
                </Group>
                <Group label="Retries & at-least-once">
                  <ControlField helper="How workers wait after a 429: immediate hammers quota; Retry-After pauses 30 s.">
                    <Segmented<Retry>
                      label="Retry on 429"
                      value={p.retry}
                      onChange={(v) => set('retry', v)}
                      options={[
                        { value: 'immediate', label: 'Immediate' },
                        { value: 'backoff', label: 'Exp backoff' },
                        { value: 'retryafter', label: 'Honor Retry-After' },
                      ]}
                    />
                  </ControlField>
                  <ControlField helper="Total provider attempts per message before giving up to the DLQ.">
                    <Slider
                      label="Max attempts n"
                      value={stepIndex(ATTEMPT_STEPS, p.maxAttempts)}
                      min={0}
                      max={ATTEMPT_STEPS.length - 1}
                      onChange={(i) => set('maxAttempts', ATTEMPT_STEPS[i])}
                      format={(i) => String(ATTEMPT_STEPS[i])}
                    />
                  </ControlField>
                  <ControlField helper="Initial wait before doubling on each 429 retry (capped at 30 s).">
                    <Slider
                      label="Backoff base b"
                      value={stepIndex(BACKOFF_STEPS, p.backoffMs)}
                      min={0}
                      max={BACKOFF_STEPS.length - 1}
                      onChange={(i) => set('backoffMs', BACKOFF_STEPS[i])}
                      format={(i) => `${BACKOFF_STEPS[i]} ms`}
                      disabled={p.retry !== 'backoff'}
                      disabledText={p.retry === 'immediate' ? 'no delay' : `Retry-After ${K.RA_S} s`}
                    />
                  </ControlField>
                  <ControlField helper="Queue lease duration before an unacked message reappears to another worker.">
                    <Slider
                      label="Visibility timeout V"
                      value={stepIndex(VIS_STEPS, p.visibilityS)}
                      min={0}
                      max={VIS_STEPS.length - 1}
                      onChange={(i) => set('visibilityS', VIS_STEPS[i])}
                      format={(i) => `${VIS_STEPS[i]} s`}
                    />
                  </ControlField>
                  <ControlField helper="Workers renew the lease while retrying so a second worker won't fork a copy.">
                    <Toggle label="Heartbeat extends lease" checked={p.heartbeat} onChange={(v) => set('heartbeat', v)} />
                  </ControlField>
                  <ControlField helper="Share of events re-sent by callers (API timeouts or double-clicked sends).">
                    <Slider
                      label="Upstream duplicate rate u"
                      value={stepIndex(DUP_STEPS, p.upstreamDupPct)}
                      min={0}
                      max={DUP_STEPS.length - 1}
                      onChange={(i) => set('upstreamDupPct', DUP_STEPS[i])}
                      format={(i) => `${DUP_STEPS[i]}%`}
                    />
                  </ControlField>
                  <ControlField helper="Time between the original event and a caller re-trigger; must be ≤ dedup window.">
                    <Slider
                      label="Upstream duplicate gap g_u"
                      value={stepIndex(GAP_STEPS, p.upstreamGapS)}
                      min={0}
                      max={GAP_STEPS.length - 1}
                      onChange={(i) => set('upstreamGapS', GAP_STEPS[i])}
                      format={(i) => fmtDur(GAP_STEPS[i])}
                    />
                  </ControlField>
                  <ControlField helper="How long sent keys stay in Redis/DB; duplicates arriving after this slip through.">
                    <Slider
                      label="Dedup window W_d"
                      value={stepIndex(WINDOW_STEPS, p.dedupWindowS)}
                      min={0}
                      max={WINDOW_STEPS.length - 1}
                      onChange={(i) => set('dedupWindowS', WINDOW_STEPS[i])}
                      format={(i) => fmtWindow(WINDOW_STEPS[i])}
                      disabled={p.dedup === 'off'}
                      disabledText="no dedup"
                    />
                  </ControlField>
                  <ControlField helper="Workers dying mid-job; half die after provider accept (irreducible dup floor).">
                    <Slider
                      label="Worker crash rate c"
                      value={stepIndex(CRASH_STEPS, p.crashPct)}
                      min={0}
                      max={CRASH_STEPS.length - 1}
                      onChange={(i) => set('crashPct', CRASH_STEPS[i])}
                      format={(i) => `${CRASH_STEPS[i]}%`}
                    />
                  </ControlField>
                </Group>
                <Group label="Freshness">
                  <ControlField helper="Seconds until a login code expires and becomes useless to the user.">
                    <Slider
                      label="OTP TTL"
                      value={stepIndex(TTL_OTP_STEPS, p.ttlOtpS)}
                      min={0}
                      max={TTL_OTP_STEPS.length - 1}
                      onChange={(i) => set('ttlOtpS', TTL_OTP_STEPS[i])}
                      format={(i) => `${TTL_OTP_STEPS[i]} s`}
                    />
                  </ControlField>
                  <ControlField helper="Drop campaign pushes queued longer than this instead of sending stale alerts.">
                    <Slider
                      label="Campaign staleness TTL"
                      value={stepIndex(TTL_MKT_STEPS, p.ttlMktS)}
                      min={0}
                      max={TTL_MKT_STEPS.length - 1}
                      onChange={(i) => set('ttlMktS', TTL_MKT_STEPS[i])}
                      format={(i) => (TTL_MKT_STEPS[i] === 0 ? 'off' : fmtDur(TTL_MKT_STEPS[i]))}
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

// ---------------------------------------------------------------------------
// Panel (spec §2.7): live readout breakdown + OTP latency + quota split per topology

const SKY = '#38bdf8';
const EMERALD = '#34d399';
const AMBER = '#f59e0b';
const ROSE = '#fb7185';
const GRID = '#27272a';
const AXIS = '#52525b';
const TOOLTIP = { background: '#09090b', border: '1px solid #27272a', fontSize: 11 };

const TONE_VALUE: Record<MetricTone, string> = {
  neutral: 'text-zinc-100',
  ok: 'text-emerald-300',
  warn: 'text-amber-300',
  bad: 'text-rose-300',
};

interface ReadoutItem {
  label: string;
  value: string;
  tone: MetricTone;
  hint: string;
  subtitle: string;
}

function Panel({ m, s }: { m: Model; s: CanvasSimState }) {
  const p = m.params;
  const { points, cap, horizon } = useMemo(() => latencySeries(m), [m]);
  const bars = useMemo(() => quotaSplit(p, s), [p, s]);
  const clipped = points.some((d) => d.over);
  const shared = p.topology === 'shared';
  const N = p.audience;
  const blastLabel = N === 0 ? 'no blast' : m.tBlastSaturated ? '>7 d (never finishes)' : fmtDur(m.tBlast);
  const maxBarAttempts = Math.max(...bars.map((b) => b.otp + b.campaign + b.rejected));
  const quotaExceededInChart = !m.failed && maxBarAttempts > p.quota * 1.01;

  const readouts: ReadoutItem[] = [
    {
      label: 'OTP p99',
      value: m.otpFailed ? `failed (>${p.maxAttempts} attempts)` : fmtDur(m.otpP99),
      tone: otpTone(m),
      hint: 'Worst-case OTP wait in a shared queue plus the send/retry chain needed for 99% of OTPs to succeed.',
      subtitle: m.otpFailed
        ? `Exceeds ${p.maxAttempts} retries under 429 load`
        : m.otpP99 >= p.ttlOtpS
          ? `Misses ${p.ttlOtpS} s TTL — users click resend`
          : `Well inside the ${p.ttlOtpS} s login deadline`,
    },
    {
      label: 'OTPs expired / failed',
      value: `${fmtPct(m.otpExp)} · ${fmtCount(m.otpExpCount)}`,
      tone: m.otpExp < 0.001 ? 'ok' : m.otpExp < 0.01 ? 'warn' : 'bad',
      hint: 'Share and count of login codes expiring past TTL from shared-queue wait or long 429 retry chains.',
      subtitle: m.otpExp < 0.001 ? 'Login codes arrive while still valid' : 'Codes arrive dead after their TTL',
    },
    {
      label: 'Blast duration',
      value: N === 0 ? 'no blast' : blastLabel,
      tone: N === 0 ? 'neutral' : m.tBlast < 600 ? 'ok' : m.tBlast < 3600 ? 'warn' : 'bad',
      hint: 'Total time for all N campaign pushes at remaining provider quota: N ÷ campaign accepted rate.',
      subtitle:
        N === 0
          ? 'No active campaign scheduled'
          : `Last user gets push at +${blastLabel} (${fmtRate(m.Gm)}/s)`,
    },
    {
      label: 'Provider 429 rate',
      value: `${fmtPct(m.rejRate)} · ${m.amplifClamped ? '>1000' : m.amplif.toFixed(1)}×`,
      tone: m.rejRate < 0.01 ? 'ok' : m.rejRate < 0.2 ? 'warn' : 'bad',
      hint: 'Fraction of calls throttled with HTTP 429; each delivered push burns 1 ÷ p attempts on average.',
      subtitle:
        m.rejRate < 0.01
          ? 'Calls stay inside quota Q with no wasted retries'
          : `${m.amplifClamped ? '>1000' : m.amplif.toFixed(1)}× total attempts burned per accepted push`,
    },
    {
      label: 'Queue ahead of OTP',
      value: shared ? `${fmtCount(m.bPeak)} msgs · ${fmtDur(m.wPk)}` : '0 (own lane)',
      tone: !shared ? 'ok' : m.wPk >= p.ttlOtpS ? 'bad' : m.bPeak > 0 ? 'warn' : 'ok',
      hint: 'Peak campaign messages queued ahead of an OTP on a shared FIFO (B_peak ÷ provider goodput G).',
      subtitle: shared
        ? m.bPeak > 0
          ? 'Head-of-line wall traps OTPs behind the blast'
          : 'No backlog built at current enqueue rate'
        : 'Dedicated OTP queue avoids campaign backlog',
    },
    {
      label: 'Duplicate sends / blast',
      value: `${fmtCount(m.dupCount)} (${fmtPct(m.dupRate)})`,
      tone: m.dupRate <= m.dupFloor + 1e-12 ? 'ok' : m.dupRate < 0.01 ? 'warn' : 'bad',
      hint: 'Upstream re-triggers + crash redeliveries + concurrent lease copies + irreducible crash-after-accept floor.',
      subtitle:
        m.leaseRun
          ? `Lease overrun forks up to ${m.forkMax} concurrent copies`
          : m.dupRate <= m.dupFloor + 1e-12
            ? `At irreducible post-send crash floor (${fmtPct(m.dupFloor)})`
            : `Above ${fmtPct(m.dupFloor)} floor (check key type / window)`,
    },
    {
      label: 'Dropped as stale',
      value: p.ttlMktS > 0 ? fmtCount(m.staleDrop * N) : 'off',
      tone: m.staleDrop > 0 ? 'warn' : 'neutral',
      hint: 'Campaign pushes deliberately discarded because they would arrive past the staleness TTL.',
      subtitle:
        p.ttlMktS === 0
          ? 'No staleness cutoff — late promos still send'
          : m.staleDrop > 0
            ? `${fmtPct(m.staleDrop)} skipped rather than sent past ${fmtDur(p.ttlMktS)}`
            : `Blast finishes inside ${fmtDur(p.ttlMktS)} staleness TTL`,
    },
    {
      label: 'Provider goodput',
      value: `${fmtRate(m.accepted)}/s / ${fmtRate(p.quota)}/s`,
      tone: m.failed ? 'bad' : 'ok',
      hint: 'Useful messages accepted by APNs/FCM per second (OTP + campaign) out of hard quota Q.',
      subtitle: m.failed
        ? 'Provider down — fail OTP over to SMS, pause campaigns'
        : `${fmtRate(m.otpAccepted)}/s OTP + ${fmtRate(Math.max(m.accepted - m.otpAccepted, 0))}/s campaign accepted`,
    },
  ];

  return (
    <div className="space-y-3">
      <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {readouts.map((r) => (
          <div key={r.label} className="rounded-md border border-zinc-800 bg-zinc-950/50 px-2.5 py-2">
            <HintTerm as="dt" label={r.label} hint={r.hint} className="text-[11px] text-zinc-400" />
            <dd className={cn('mt-0.5 font-mono text-xs font-medium tabular-nums', TONE_VALUE[r.tone])}>{r.value}</dd>
            <dd className="mt-0.5 text-[10px] leading-snug text-zinc-500">{r.subtitle}</dd>
          </div>
        ))}
      </dl>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <p className="text-[11px] font-medium text-zinc-300">OTP latency during the blast window</p>
            <span
              className={cn(
                'rounded border px-1.5 py-0.5 font-mono text-[10px] tabular-nums',
                m.otpFailed || m.otpP99 >= p.ttlOtpS
                  ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                  : 'border-zinc-800 bg-zinc-900/60 text-zinc-400',
              )}
            >
              TTL ceiling: {p.ttlOtpS} s
            </span>
          </div>
          <p className="mt-0.5 mb-1 text-[10px] text-zinc-500">
            {shared
              ? `Triangular queue wait peaking at ${fmtDur(m.wPk)} + ${fmtDur(m.baseLatency)} of send/retry attempts`
              : `Dedicated OTP lane: flat at ${m.otpFailed ? 'failed' : fmtDur(m.otpP99)}`}
            {clipped && (
              <span className="text-amber-300">
                {' '}
                · chart ceiling capped at &gt;{fmtDur(cap)} (actual peak {fmtDur(m.otpP99)})
              </span>
            )}
          </p>
          <div className="h-44">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={points} margin={{ top: 6, right: 8, bottom: 0, left: -8 }}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis
                  dataKey="t"
                  type="number"
                  domain={[0, horizon]}
                  stroke={AXIS}
                  fontSize={10}
                  tickFormatter={(v: number) => fmtDur(v)}
                  tickCount={5}
                />
                <YAxis domain={[0, cap]} stroke={AXIS} fontSize={10} tickFormatter={(v: number) => `${Math.round(v)}`} />
                <Tooltip
                  contentStyle={TOOLTIP}
                  labelFormatter={(v) => `t = ${fmtDur(Number(v))}`}
                  formatter={(v) => [fmtDur(Number(v)), 'OTP latency']}
                />
                <ReferenceLine y={p.ttlOtpS} stroke={ROSE} strokeDasharray="4 3" />
                <Line
                  dataKey="ms"
                  stroke={m.otpFailed || m.otpP99 >= p.ttlOtpS ? ROSE : SKY}
                  dot={false}
                  strokeWidth={1.5}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="text-[10px] text-zinc-600">
            x: time in blast window · y: seconds (capped at 2× TTL = {fmtDur(cap)}) · red dashed: OTP TTL ({p.ttlOtpS} s)
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <p className="text-[11px] font-medium text-zinc-300">Provider quota split, all three topologies</p>
            <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-amber-300">
              Quota ceiling Q: {fmtRate(p.quota)}/s
            </span>
          </div>
          <p className="mt-0.5 mb-1 text-[10px] text-zinc-500">
            Same parameters across all three designs: lanes without a reservation still spill 429s onto OTPs
            {quotaExceededInChart && (
              <span className="text-amber-300"> · stack above dashed Q = wasted 429 retries</span>
            )}
          </p>
          <div className="h-44">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={bars} margin={{ top: 6, right: 8, bottom: 0, left: -8 }}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="topology" stroke={AXIS} fontSize={10} />
                <YAxis stroke={AXIS} fontSize={10} tickFormatter={(v: number) => fmtRate(v)} />
                <Tooltip
                  cursor={{ fill: '#27272a55' }}
                  contentStyle={TOOLTIP}
                  formatter={(v, name) => [`${fmtRate(Number(v))}/s`, String(name)]}
                />
                <Legend wrapperStyle={{ fontSize: 10 }} />
                {!m.failed && <ReferenceLine y={p.quota} stroke={AMBER} strokeDasharray="4 3" />}
                <Bar dataKey="otp" name="OTP accepted" stackId="q" fill={EMERALD} fillOpacity={0.8} isAnimationActive={false} />
                <Bar dataKey="campaign" name="Campaign accepted" stackId="q" fill={SKY} fillOpacity={0.8} isAnimationActive={false} />
                <Bar dataKey="rejected" name="429-rejected attempts" stackId="q" fill={ROSE} fillOpacity={0.8} isAnimationActive={false} />
                <Bar dataKey="unused" name="Unused quota" stackId="q" fill="#52525b" fillOpacity={0.6} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <p className="text-[10px] text-zinc-600">
            x: topology · y: calls/s · amber dashed: hard provider quota ceiling Q ({fmtRate(p.quota)}/s)
          </p>
        </div>
      </div>

      <p className="text-[11px] leading-relaxed text-zinc-500">
        Indicative; verify against current vendor docs. Closed-form over one blast window, not an event-driven queueing
        simulation. The provider is a hard accepted-messages/s quota that answers 429 above it; real providers also
        throttle per device, per connection and per token, and may escalate penalties. Retry-After wait = {K.RA_S} s,
        backoff capped at {K.BACKOFF_CAP_S} s; rejection probability is solved by {K.ITER} fixed-point iterations. Counts
        cap at &gt;10B, times at &gt;7 d, amplification at &gt;1000×. With no blast the OTP window is 60 s. Send-time dedup
        is written after a successful send.
      </p>
    </div>
  );
}
