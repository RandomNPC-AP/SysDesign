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
  fmtRate,
  fmtWindow,
  latencySeries,
  makeModel,
  nodesFor,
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
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <Slider
                label="Blast audience N"
                value={stepIndex(AUDIENCE_STEPS, p.audience)}
                min={0}
                max={AUDIENCE_STEPS.length - 1}
                onChange={(i) => set('audience', AUDIENCE_STEPS[i])}
                format={(i) => fmtCount(AUDIENCE_STEPS[i])}
              />
              <Slider
                label="Provider quota Q"
                value={stepIndex(QUOTA_STEPS, p.quota)}
                min={0}
                max={QUOTA_STEPS.length - 1}
                onChange={(i) => set('quota', QUOTA_STEPS[i])}
                format={(i) => `${fmtRate(QUOTA_STEPS[i])} msgs/s`}
              />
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
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-2 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
                <Group label="Senders & quota">
                  <Slider
                    label="Blast enqueue rate E"
                    value={stepIndex(E_STEPS, p.enqueueRate)}
                    min={0}
                    max={E_STEPS.length - 1}
                    onChange={(i) => set('enqueueRate', E_STEPS[i])}
                    format={(i) => `${fmtRate(E_STEPS[i])} msgs/s`}
                  />
                  <Slider
                    label="Marketing sender concurrency M"
                    value={stepIndex(M_STEPS, p.senders)}
                    min={0}
                    max={M_STEPS.length - 1}
                    onChange={(i) => set('senders', M_STEPS[i])}
                    format={(i) => `${M_STEPS[i].toLocaleString()} in flight`}
                  />
                  <Slider
                    label="Send latency s"
                    value={stepIndex(SEND_STEPS, p.sendMs)}
                    min={0}
                    max={SEND_STEPS.length - 1}
                    onChange={(i) => set('sendMs', SEND_STEPS[i])}
                    format={(i) => `${SEND_STEPS[i]} ms`}
                  />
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
                </Group>
                <Group label="Retries & at-least-once">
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
                  <Slider
                    label="Max attempts n"
                    value={stepIndex(ATTEMPT_STEPS, p.maxAttempts)}
                    min={0}
                    max={ATTEMPT_STEPS.length - 1}
                    onChange={(i) => set('maxAttempts', ATTEMPT_STEPS[i])}
                    format={(i) => String(ATTEMPT_STEPS[i])}
                  />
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
                  <Slider
                    label="Visibility timeout V"
                    value={stepIndex(VIS_STEPS, p.visibilityS)}
                    min={0}
                    max={VIS_STEPS.length - 1}
                    onChange={(i) => set('visibilityS', VIS_STEPS[i])}
                    format={(i) => `${VIS_STEPS[i]} s`}
                  />
                  <Toggle label="Heartbeat extends lease" checked={p.heartbeat} onChange={(v) => set('heartbeat', v)} />
                  <Slider
                    label="Upstream duplicate rate u"
                    value={stepIndex(DUP_STEPS, p.upstreamDupPct)}
                    min={0}
                    max={DUP_STEPS.length - 1}
                    onChange={(i) => set('upstreamDupPct', DUP_STEPS[i])}
                    format={(i) => `${DUP_STEPS[i]}%`}
                  />
                  <Slider
                    label="Upstream duplicate gap g_u"
                    value={stepIndex(GAP_STEPS, p.upstreamGapS)}
                    min={0}
                    max={GAP_STEPS.length - 1}
                    onChange={(i) => set('upstreamGapS', GAP_STEPS[i])}
                    format={(i) => fmtDur(GAP_STEPS[i])}
                  />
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
                  <Slider
                    label="Worker crash rate c"
                    value={stepIndex(CRASH_STEPS, p.crashPct)}
                    min={0}
                    max={CRASH_STEPS.length - 1}
                    onChange={(i) => set('crashPct', CRASH_STEPS[i])}
                    format={(i) => `${CRASH_STEPS[i]}%`}
                  />
                </Group>
                <Group label="Freshness">
                  <Slider
                    label="OTP TTL"
                    value={stepIndex(TTL_OTP_STEPS, p.ttlOtpS)}
                    min={0}
                    max={TTL_OTP_STEPS.length - 1}
                    onChange={(i) => set('ttlOtpS', TTL_OTP_STEPS[i])}
                    format={(i) => `${TTL_OTP_STEPS[i]} s`}
                  />
                  <Slider
                    label="Campaign staleness TTL"
                    value={stepIndex(TTL_MKT_STEPS, p.ttlMktS)}
                    min={0}
                    max={TTL_MKT_STEPS.length - 1}
                    onChange={(i) => set('ttlMktS', TTL_MKT_STEPS[i])}
                    format={(i) => (TTL_MKT_STEPS[i] === 0 ? 'off' : fmtDur(TTL_MKT_STEPS[i]))}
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

// ---------------------------------------------------------------------------
// Panel (spec §2.7): OTP latency over the blast window + quota split per topology

const SKY = '#38bdf8';
const EMERALD = '#34d399';
const ROSE = '#fb7185';
const GRID = '#27272a';
const AXIS = '#52525b';
const TOOLTIP = { background: '#09090b', border: '1px solid #27272a', fontSize: 11 };

function Panel({ m, s }: { m: Model; s: CanvasSimState }) {
  const p = m.params;
  const { points, cap, horizon } = useMemo(() => latencySeries(m), [m]);
  const bars = useMemo(() => quotaSplit(p, s), [p, s]);
  const clipped = points.some((d) => d.over);

  return (
    <div className="space-y-3">
      <div className="grid gap-3 lg:grid-cols-2">
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <p className="text-[11px] font-medium text-zinc-300">OTP latency during the blast window</p>
          <p className="mb-1 text-[10px] text-zinc-500">
            {p.topology === 'shared'
              ? `triangular queue wait peaking at ${fmtDur(m.wPk)} + ${fmtDur(m.baseLatency)} of attempts`
              : `own lane: flat at ${m.otpFailed ? 'failed' : fmtDur(m.otpP99)}`}
            {clipped && <span className="text-amber-300"> · y clamped at &gt;{fmtDur(cap)}</span>}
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
                <Line dataKey="ms" stroke={m.otpFailed || m.otpP99 >= p.ttlOtpS ? ROSE : SKY} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="text-[10px] text-zinc-600">x: time in the window · y: seconds · dashed: OTP TTL ({p.ttlOtpS} s)</p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <p className="text-[11px] font-medium text-zinc-300">Provider quota split, all three topologies</p>
          <p className="mb-1 text-[10px] text-zinc-500">
            Same params, each topology: lanes without a reservation still feed 429s to OTP calls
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
                <Bar dataKey="otp" name="OTP accepted" stackId="q" fill={EMERALD} fillOpacity={0.8} isAnimationActive={false} />
                <Bar dataKey="campaign" name="Campaign accepted" stackId="q" fill={SKY} fillOpacity={0.8} isAnimationActive={false} />
                <Bar dataKey="rejected" name="429-rejected attempts" stackId="q" fill={ROSE} fillOpacity={0.8} isAnimationActive={false} />
                <Bar dataKey="unused" name="Unused quota" stackId="q" fill="#52525b" fillOpacity={0.6} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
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
