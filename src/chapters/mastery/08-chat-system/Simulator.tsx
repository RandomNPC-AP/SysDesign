import { useCallback, useMemo, useState, type ReactNode } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Zap } from 'lucide-react';
import { ArchitectureCanvas, type CanvasSimState } from '@/components/lab';
import { Segmented, Slider } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import {
  AUTH_STEPS,
  BATCH_STEPS,
  BOOT_STEPS,
  DEFAULT_PARAMS,
  DRAIN_STEPS,
  GRACE_STEPS,
  GROUPS,
  G_STEPS,
  H_STEPS,
  INITIAL_CANVAS,
  JITTER_STEPS,
  K,
  KMAX_STEPS,
  MSG_STEPS,
  N_STEPS,
  PCAP_STEPS,
  PHI_STEPS,
  PRESETS,
  QPS_CONTROL,
  STATUS_STEPS,
  T_STEPS,
  V_STEPS,
  attemptSeries,
  edgesFor,
  fmtDur,
  fmtRate,
  makeModel,
  nodesFor,
  presenceBars,
  toResult,
  type EventKind,
  type FailurePreset,
  type LbAlgo,
  type MaxLife,
  type Model,
  type Policy,
  type PresenceMode,
  type SimParams,
} from './sim';

const CONTROLS = { qps: { ...QPS_CONTROL, unit: 'conns' }, nodeFailure: true };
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
  const panel = useCallback((s: CanvasSimState) => <Panel m={model(s)} />, [model]);

  const p = params;
  const active = PRESETS.find((pr) => pr.id === activePreset);
  const deploy = p.event === 'hard' || p.event === 'drain';
  const scale = p.event === 'scale';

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
        title="Gateway Fleet Lab"
        description={
          <>
            Clients connect through an L4 load balancer to a gateway fleet (drawn as two groups of existing pods and one group
            of fresh or replacement pods). Each reconnect passes auth, then a full bootstrap or a cheap resume from the
            resume store; gateways subscribe to channel servers (one owner per channel assigns seq and appends to the log)
            and publish status to presence. One event at a time; reconnect admission is limited by the tightest of handshake
            capacity on the target gateways, auth and bootstrap; overload wastes work on timed-out attempts; every user is a
            member of the largest channel up to its size; a deploy uses surge, so G pods stay live during a wave. Clicking a
            gateway group kills one pod of it (C ÷ G clients disconnect at t = 0) and combines with any event. A 1-second
            step model over 900 s, not a packet-level simulation.
          </>
        }
        nodes={nodes}
        edges={EDGES}
        groups={GROUPS}
        height={440}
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
              <Segmented<EventKind>
                label="Event"
                value={p.event}
                onChange={(v) => set('event', v)}
                options={[
                  { value: 'none', label: 'None' },
                  { value: 'hard', label: 'Deploy (hard kill)' },
                  { value: 'drain', label: 'Deploy (drain)' },
                  { value: 'zone', label: 'Zone loss' },
                  { value: 'scale', label: 'Scale out +50%' },
                ]}
              />
              {p.event === 'drain' ? (
                <span className="text-zinc-500">
                  Reconnect policy: <span className="font-mono text-zinc-600">server-paced (retries use jittered backoff)</span>
                </span>
              ) : (
                <Segmented<Policy>
                  label="Reconnect policy"
                  value={p.policy}
                  onChange={(v) => set('policy', v)}
                  options={[
                    { value: 'immediate', label: 'Immediate' },
                    { value: 'fixed', label: 'Fixed 2 s' },
                    { value: 'jitter', label: 'Backoff + full jitter' },
                  ]}
                />
              )}
              <Segmented<PresenceMode>
                label="Presence fan-out"
                value={p.presence}
                onChange={(v) => set('presence', v)}
                options={[
                  { value: 'broadcast', label: 'Broadcast to members' },
                  { value: 'visible', label: 'Visible only (≤ V)' },
                  { value: 'off', label: 'Off above T members' },
                ]}
              />
              <Slider
                label="Largest channel size N"
                value={stepIndex(N_STEPS, p.channelN)}
                min={0}
                max={N_STEPS.length - 1}
                onChange={(i) => set('channelN', N_STEPS[i])}
                format={(i) => fmtRate(N_STEPS[i])}
              />
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-2 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
                <Group label="Fleet & load balancer">
                  <Slider
                    label="Gateways G"
                    value={stepIndex(G_STEPS, p.G)}
                    min={0}
                    max={G_STEPS.length - 1}
                    onChange={(i) => set('G', G_STEPS[i])}
                    format={(i) => String(G_STEPS[i])}
                  />
                  <Slider
                    label="Max connections per pod Kmax"
                    value={stepIndex(KMAX_STEPS, p.Kmax)}
                    min={0}
                    max={KMAX_STEPS.length - 1}
                    onChange={(i) => set('Kmax', KMAX_STEPS[i])}
                    format={(i) => fmtRate(KMAX_STEPS[i])}
                  />
                  <Slider
                    label="TLS + token handshakes per pod H"
                    value={stepIndex(H_STEPS, p.H)}
                    min={0}
                    max={H_STEPS.length - 1}
                    onChange={(i) => set('H', H_STEPS[i])}
                    format={(i) => `${fmtRate(H_STEPS[i])}/s`}
                  />
                  <Segmented<LbAlgo>
                    label="LB algorithm"
                    value={p.lb}
                    onChange={(v) => set('lb', v)}
                    options={[
                      { value: 'rr', label: 'Round robin' },
                      { value: 'least', label: 'Least connections' },
                    ]}
                  />
                  <Slider
                    label="Deploy batch b"
                    value={stepIndex(BATCH_STEPS, p.batchPct)}
                    min={0}
                    max={BATCH_STEPS.length - 1}
                    onChange={(i) => set('batchPct', BATCH_STEPS[i])}
                    format={(i) => `${BATCH_STEPS[i]}%`}
                    disabled={!deploy}
                    disabledText="n/a (no deploy)"
                  />
                  <Slider
                    label="Drain window T_d"
                    value={stepIndex(DRAIN_STEPS, p.drainS)}
                    min={0}
                    max={DRAIN_STEPS.length - 1}
                    onChange={(i) => set('drainS', DRAIN_STEPS[i])}
                    format={(i) => `${DRAIN_STEPS[i]} s`}
                    disabled={p.event !== 'drain'}
                    disabledText="n/a (not drain)"
                  />
                  {scale ? (
                    <Segmented<MaxLife>
                      label="Max connection lifetime"
                      value={p.maxLife}
                      onChange={(v) => set('maxLife', v)}
                      options={[
                        { value: 'none', label: 'None' },
                        { value: '30m', label: '30 min (randomized)' },
                        { value: '2h', label: '2 h (randomized)' },
                      ]}
                    />
                  ) : (
                    <NotApplicable label="Max connection lifetime" text="n/a (scale-out only)" />
                  )}
                </Group>
                <Group label="Connect path">
                  <Slider
                    label="Auth capacity A"
                    value={stepIndex(AUTH_STEPS, p.authCap)}
                    min={0}
                    max={AUTH_STEPS.length - 1}
                    onChange={(i) => set('authCap', AUTH_STEPS[i])}
                    format={(i) => `${fmtRate(AUTH_STEPS[i])}/s`}
                  />
                  <Slider
                    label="Full bootstrap capacity Bcap"
                    value={stepIndex(BOOT_STEPS, p.bootCap)}
                    min={0}
                    max={BOOT_STEPS.length - 1}
                    onChange={(i) => set('bootCap', BOOT_STEPS[i])}
                    format={(i) => `${fmtRate(BOOT_STEPS[i])}/s`}
                  />
                  <Segmented<'off' | 'on'>
                    label="Session resume"
                    value={p.resume ? 'on' : 'off'}
                    onChange={(v) => set('resume', v === 'on')}
                    options={[
                      { value: 'off', label: 'Off (state in gateway)' },
                      { value: 'on', label: 'On (external store)' },
                    ]}
                  />
                  <Slider
                    label="Jitter window J"
                    value={stepIndex(JITTER_STEPS, p.jitterS)}
                    min={0}
                    max={JITTER_STEPS.length - 1}
                    onChange={(i) => set('jitterS', JITTER_STEPS[i])}
                    format={(i) => `${JITTER_STEPS[i]} s`}
                    disabled={p.policy !== 'jitter' && p.event !== 'drain'}
                    disabledText="n/a (no jitter)"
                  />
                </Group>
                <Group label="Presence & messages">
                  <Slider
                    label="Status changes per user per hour p"
                    value={stepIndex(STATUS_STEPS, p.statusPerHour)}
                    min={0}
                    max={STATUS_STEPS.length - 1}
                    onChange={(i) => set('statusPerHour', STATUS_STEPS[i])}
                    format={(i) => String(STATUS_STEPS[i])}
                  />
                  <Slider
                    label="Online fraction of a channel φ"
                    value={stepIndex(PHI_STEPS, p.phi)}
                    min={0}
                    max={PHI_STEPS.length - 1}
                    onChange={(i) => set('phi', PHI_STEPS[i])}
                    format={(i) => String(PHI_STEPS[i])}
                  />
                  <Slider
                    label="Visible cap V"
                    value={stepIndex(V_STEPS, p.V)}
                    min={0}
                    max={V_STEPS.length - 1}
                    onChange={(i) => set('V', V_STEPS[i])}
                    format={(i) => String(V_STEPS[i])}
                    disabled={p.presence !== 'visible'}
                    disabledText="n/a (not visible-only)"
                  />
                  <Slider
                    label="Size threshold T"
                    value={stepIndex(T_STEPS, p.T)}
                    min={0}
                    max={T_STEPS.length - 1}
                    onChange={(i) => set('T', T_STEPS[i])}
                    format={(i) => fmtRate(T_STEPS[i])}
                    disabled={p.presence !== 'off'}
                    disabledText="n/a (not off-above-T)"
                  />
                  <Slider
                    label="Presence grace period"
                    value={stepIndex(GRACE_STEPS, p.graceS)}
                    min={0}
                    max={GRACE_STEPS.length - 1}
                    onChange={(i) => set('graceS', GRACE_STEPS[i])}
                    format={(i) => `${GRACE_STEPS[i]} s`}
                  />
                  <Slider
                    label="Presence capacity Pcap"
                    value={stepIndex(PCAP_STEPS, p.presenceCap)}
                    min={0}
                    max={PCAP_STEPS.length - 1}
                    onChange={(i) => set('presenceCap', PCAP_STEPS[i])}
                    format={(i) => `${fmtRate(PCAP_STEPS[i])}/s`}
                  />
                  <Slider
                    label="Messages per user per minute m"
                    value={stepIndex(MSG_STEPS, p.msgsPerMin)}
                    min={0}
                    max={MSG_STEPS.length - 1}
                    onChange={(i) => set('msgsPerMin', MSG_STEPS[i])}
                    format={(i) => String(MSG_STEPS[i])}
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
// Panel (spec §2.7): reconnect attempts over time + presence deliveries by channel size

const SKY = '#38bdf8';
const EMERALD = '#34d399';
const AMBER = '#fbbf24';
const ROSE = '#fb7185';
const GRID = '#27272a';
const AXIS = '#52525b';
const TOOLTIP = { background: '#09090b', border: '1px solid #27272a', fontSize: 11 };

function Panel({ m }: { m: Model }) {
  const p = m.params;
  const series = useMemo(() => attemptSeries(m), [m]);
  const bars = useMemo(() => presenceBars(p, m.C), [p, m.C]);
  const quiet = m.Dtotal === 0 && m.overflow === 0;
  const yMax = Math.max(1, m.Aeff * 1.2, ...series.map((d) => d.offered));

  return (
    <div className="space-y-3">
      <div className="grid gap-3 lg:grid-cols-2">
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <p className="text-[11px] font-medium text-zinc-300">Reconnect attempts per second over 15 min</p>
          <p className="mb-1 text-[10px] text-zinc-500">
            {quiet ? (
              'no reconnects: pick an event or click a gateway'
            ) : (
              <>
                admission {fmtRate(m.Aeff)}/s · peak offered {fmtRate(m.peakOffered)}/s · ρ end {m.rhoEnd >= 1000 ? '>1000' : m.rhoEnd.toFixed(2)}
                {m.metastable && <span className="text-rose-300"> · metastable: not recovered</span>}
              </>
            )}
          </p>
          <div className="h-44">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={series} margin={{ top: 6, right: 8, bottom: 0, left: -8 }}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="t" type="number" domain={[0, K.T_MAX]} ticks={[0, 150, 300, 450, 600, 750, 900]} stroke={AXIS} fontSize={10} />
                <YAxis domain={[0, Math.ceil(yMax)]} stroke={AXIS} fontSize={10} tickFormatter={(v: number) => fmtRate(v)} />
                <Tooltip
                  contentStyle={TOOLTIP}
                  labelFormatter={(v) => `t = ${fmtDur(Number(v))}`}
                  formatter={(v, name) => [`${fmtRate(Number(v))}/s`, String(name)]}
                />
                <Legend wrapperStyle={{ fontSize: 10 }} />
                {m.Aeff > 0 && <ReferenceLine y={m.Aeff} stroke={SKY} strokeDasharray="4 3" />}
                <Area dataKey="offered" name="Offered" stroke={AMBER} fill={AMBER} fillOpacity={0.15} dot={false} strokeWidth={1.5} isAnimationActive={false} />
                <Area dataKey="served" name="Served (useful)" stroke={EMERALD} fill={EMERALD} fillOpacity={0.2} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <p className="text-[10px] text-zinc-600">x: seconds since the event · dashed sky line: admission capacity A_eff</p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <p className="text-[11px] font-medium text-zinc-300">Presence deliveries per status change, by channel size</p>
          <p className="mb-1 text-[10px] text-zinc-500">
            φ = {p.phi}, V = {p.V}, T = {fmtRate(p.T)} · log scale · current N = {fmtRate(p.channelN)}
            {bars.some((b) => b.current) ? ' outlined in sky' : ' (not one of the plotted sizes)'}
          </p>
          <div className="h-44">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={bars} margin={{ top: 6, right: 8, bottom: 0, left: -8 }}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="label" stroke={AXIS} fontSize={10} />
                <YAxis scale="log" domain={[1, 'auto']} allowDataOverflow stroke={AXIS} fontSize={10} tickFormatter={(v: number) => fmtRate(v)} />
                <Tooltip
                  cursor={{ fill: '#27272a55' }}
                  contentStyle={TOOLTIP}
                  formatter={(v, name) => [fmtRate(Number(v)), String(name)]}
                  labelFormatter={(v) => `${v} members`}
                />
                <Legend wrapperStyle={{ fontSize: 10 }} />
                <Bar dataKey="broadcast" name="Broadcast" fill={ROSE} fillOpacity={0.7} isAnimationActive={false}>
                  {bars.map((b) => (
                    <Cell key={b.n} stroke={b.current ? SKY : 'none'} strokeWidth={2} />
                  ))}
                </Bar>
                <Bar dataKey="visible" name="Visible only" fill={EMERALD} fillOpacity={0.7} isAnimationActive={false}>
                  {bars.map((b) => (
                    <Cell key={b.n} stroke={b.current ? SKY : 'none'} strokeWidth={2} />
                  ))}
                </Bar>
                <Bar dataKey="off" name="Off above T" fill={AMBER} fillOpacity={0.7} isAnimationActive={false}>
                  {bars.map((b) => (
                    <Cell key={b.n} stroke={b.current ? SKY : 'none'} strokeWidth={2} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <p className="text-[10px] text-zinc-600">y floor is 1 delivery (log axis); a bar at 1 means 0 or 1</p>
        </div>
      </div>

      <p className="text-[11px] leading-relaxed text-zinc-500">
        Indicative; verify against current docs. 1-second time-step model of one reconnect event over {K.T_MAX} s plus
        closed-form presence and rebalance maths; not a packet-level simulation. Useful work under overload u = 1 / (1 + {K.KAPPA}
        (ρ − 1)), floored at {K.U_MIN * 100}%. A resume costs {K.RESUME_COST * 100}% of a full bootstrap and {K.RESUME_MISS * 100}% of
        resumes fall back to a full boot. Backoff cap {K.BACKOFF_CAP} s; deploy waves {K.WAVE_GAP} s apart; natural socket life{' '}
        {K.SESSION_LIFE / 3600} h. The resume store is assumed multi-zone. Caps: rates &gt;1T/s, utilisation &gt;1000%, recovery
        &gt;15 min.
      </p>
    </div>
  );
}
