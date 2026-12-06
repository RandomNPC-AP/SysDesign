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
import { Compass, Zap } from 'lucide-react';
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
  fmtPct,
  fmtRate,
  fmtRatio,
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
  const Tag = as;
  return (
    <Tag
      tabIndex={0}
      title={hint}
      className={cn(
        'group/hint relative inline-flex cursor-help items-center border-b border-dotted border-zinc-600 transition-colors hover:border-sky-400 focus-visible:border-sky-400 focus-visible:outline-none',
        className,
      )}
    >
      {children}
      <span
        role="tooltip"
        className="pointer-events-none invisible absolute bottom-full left-0 z-30 mb-1.5 w-64 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-left font-sans text-[11px] font-normal leading-snug text-zinc-200 opacity-0 transition-opacity group-hover/hint:visible group-hover/hint:opacity-100 group-focus-within/hint:visible group-focus-within/hint:opacity-100"
      >
        {hint}
      </span>
    </Tag>
  );
}

function ControlField({ hint, children }: { hint: string; children: ReactNode }) {
  return (
    <div className="flex max-w-[340px] flex-col gap-0.5">
      <div>{children}</div>
      <p className="text-[10px] leading-snug text-zinc-500">{hint}</p>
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
  const panel = useCallback((s: CanvasSimState) => <Panel m={model(s)} />, [model]);

  const p = params;
  const active = PRESETS.find((pr) => pr.id === activePreset);
  const deploy = p.event === 'hard' || p.event === 'drain';
  const scale = p.event === 'scale';

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2.5 text-xs">
        <p className="flex items-center gap-1.5 font-medium text-zinc-100">
          <Compass className="size-3.5 text-sky-400" /> Try this in 60 seconds
        </p>
        <ol className="mt-1.5 space-y-1 text-[11px] leading-snug text-zinc-400">
          <li>
            <span className="font-mono tabular-nums text-zinc-500">1. </span>
            <strong className="text-zinc-200">Trigger a metastable storm:</strong> click{' '}
            <span className="text-amber-300">Rolling deploy, no drain</span> (hard kill + immediate reconnect + full
            boot) and watch offered reconnects stay pinned above the dashed sky admission ceiling for all 15 min.
          </li>
          <li>
            <span className="font-mono tabular-nums text-zinc-500">2. </span>
            <strong className="text-zinc-200">Tame the wave:</strong> switch <span className="text-zinc-200">Event</span>{' '}
            to <span className="text-sky-300">Deploy (drain)</span>, open <span className="text-zinc-200">Advanced</span>{' '}
            to turn <span className="text-sky-300">Session resume On</span> and{' '}
            <span className="text-sky-300">LB = Round robin</span>, and watch offered load stay under capacity with near-zero
            wasted attempts.
          </li>
          <li>
            <span className="font-mono tabular-nums text-zinc-500">3. </span>
            <strong className="text-zinc-200">Break and cap presence:</strong> click{' '}
            <span className="text-amber-300">#all-company presence storm</span> (50k broadcast), then switch{' '}
            <span className="text-zinc-200">Presence fan-out</span> to{' '}
            <span className="text-emerald-300">Visible only (≤ V)</span> and raise grace period to{' '}
            <span className="font-mono tabular-nums text-zinc-200">30 s</span>.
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
          <div className="space-y-3">
            <div className="flex flex-wrap items-start gap-x-6 gap-y-2.5">
              <ControlField hint="Disruption to inject: hard-kill or paced-drain deploy, losing 1 of 3 AZs, or adding 50% new pods.">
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
              </ControlField>

              <ControlField hint="When disconnected clients retry: all in second 0, synchronized 2 s waves, or spread randomly with jitter.">
                {p.event === 'drain' ? (
                  <span className="text-xs text-zinc-500">
                    Reconnect policy:{' '}
                    <span className="font-mono text-zinc-400">server-paced (retries use jittered backoff)</span>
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
              </ControlField>

              <ControlField hint="Who receives each online/offline event: everyone in the channel (O(N²)), only users on screen (≤ V), or off above T.">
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
              </ControlField>

              <ControlField hint="Member count of the biggest channel (e.g. #all-company); sets the blast radius of presence broadcasts.">
                <Slider
                  label="Largest channel size N"
                  value={stepIndex(N_STEPS, p.channelN)}
                  min={0}
                  max={N_STEPS.length - 1}
                  onChange={(i) => set('channelN', N_STEPS[i])}
                  format={(i) => fmtRate(N_STEPS[i])}
                />
              </ControlField>
            </div>

            <details className="group">
              <summary className="cursor-pointer text-xs text-zinc-500 select-none hover:text-zinc-200">
                Advanced (fleet sizing, connect path, presence &amp; message rates)
              </summary>
              <div className="mt-2 space-y-3 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2.5">
                <Group label="Fleet & load balancer">
                  <ControlField hint="Total gateway pods before any failure; splits total online connections C across G pods.">
                    <Slider
                      label="Gateways G"
                      value={stepIndex(G_STEPS, p.G)}
                      min={0}
                      max={G_STEPS.length - 1}
                      onChange={(i) => set('G', G_STEPS[i])}
                      format={(i) => String(G_STEPS[i])}
                    />
                  </ControlField>
                  <ControlField hint="Hard socket ceiling per gateway pod (RAM / file descriptors); excess clients are refused.">
                    <Slider
                      label="Max connections per pod Kmax"
                      value={stepIndex(KMAX_STEPS, p.Kmax)}
                      min={0}
                      max={KMAX_STEPS.length - 1}
                      onChange={(i) => set('Kmax', KMAX_STEPS[i])}
                      format={(i) => fmtRate(KMAX_STEPS[i])}
                    />
                  </ControlField>
                  <ControlField hint="New TLS + token handshakes one pod can accept per second before CPU/accept queues saturate.">
                    <Slider
                      label="TLS + token handshakes per pod H"
                      value={stepIndex(H_STEPS, p.H)}
                      min={0}
                      max={H_STEPS.length - 1}
                      onChange={(i) => set('H', H_STEPS[i])}
                      format={(i) => `${fmtRate(H_STEPS[i])}/s`}
                    />
                  </ControlField>
                  <ControlField hint="How L4 LB places new sockets: spread across all live pods (RR) or funnelled onto empty fresh pods (Least).">
                    <Segmented<LbAlgo>
                      label="LB algorithm"
                      value={p.lb}
                      onChange={(v) => set('lb', v)}
                      options={[
                        { value: 'rr', label: 'Round robin' },
                        { value: 'least', label: 'Least connections' },
                      ]}
                    />
                  </ControlField>
                  <ControlField hint="Share of gateway pods replaced per deploy wave; smaller batches shrink each reconnect spike.">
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
                  </ControlField>
                  <ControlField hint="Seconds over which draining pods stagger server-sent reconnect frames before exiting.">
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
                  </ControlField>
                  <ControlField hint="Caps how long sockets stay pinned to old pods after scale-out, forcing a gradual, jittered reshuffle.">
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
                  </ControlField>
                </Group>

                <Group label="Connect path">
                  <ControlField hint="Max token verifications/s the auth tier can process before timing out reconnects.">
                    <Slider
                      label="Auth capacity A"
                      value={stepIndex(AUTH_STEPS, p.authCap)}
                      min={0}
                      max={AUTH_STEPS.length - 1}
                      onChange={(i) => set('authCap', AUTH_STEPS[i])}
                      format={(i) => `${fmtRate(AUTH_STEPS[i])}/s`}
                    />
                  </ControlField>
                  <ControlField hint="Max full cold bootstraps/s (channels, unreads, presence snapshot) the backend can serve.">
                    <Slider
                      label="Full bootstrap capacity Bcap"
                      value={stepIndex(BOOT_STEPS, p.bootCap)}
                      min={0}
                      max={BOOT_STEPS.length - 1}
                      onChange={(i) => set('bootCap', BOOT_STEPS[i])}
                      format={(i) => `${fmtRate(BOOT_STEPS[i])}/s`}
                    />
                  </ControlField>
                  <ControlField hint="Off = every reconnect reloads full state; On = 95% resume via cheap cursor delta (~20× lighter).">
                    <Segmented<'off' | 'on'>
                      label="Session resume"
                      value={p.resume ? 'on' : 'off'}
                      onChange={(v) => set('resume', v === 'on')}
                      options={[
                        { value: 'off', label: 'Off (state in gateway)' },
                        { value: 'on', label: 'On (external store)' },
                      ]}
                    />
                  </ControlField>
                  <ControlField hint="Initial random spread window (seconds) for jittered reconnects; wider flattens the first-second spike.">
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
                  </ControlField>
                </Group>

                <Group label="Presence & messages">
                  <ControlField hint="How often an average user toggles online/away/active per hour in steady state.">
                    <Slider
                      label="Status changes per user per hour p"
                      value={stepIndex(STATUS_STEPS, p.statusPerHour)}
                      min={0}
                      max={STATUS_STEPS.length - 1}
                      onChange={(i) => set('statusPerHour', STATUS_STEPS[i])}
                      format={(i) => String(STATUS_STEPS[i])}
                    />
                  </ControlField>
                  <ControlField hint="Fraction of the largest channel currently online (e.g. 0.3 = 30% of N receive broadcasts).">
                    <Slider
                      label="Online fraction of a channel φ"
                      value={stepIndex(PHI_STEPS, p.phi)}
                      min={0}
                      max={PHI_STEPS.length - 1}
                      onChange={(i) => set('phi', PHI_STEPS[i])}
                      format={(i) => String(PHI_STEPS[i])}
                    />
                  </ControlField>
                  <ControlField hint="Max users visible on screen per client; caps fan-out per status change in Visible-only mode.">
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
                  </ControlField>
                  <ControlField hint="Channel size above which live presence push shuts off completely (lazy counts on view instead).">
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
                  </ControlField>
                  <ControlField hint="Delay before broadcasting 'offline'; clients that reconnect within this window emit zero flaps.">
                    <Slider
                      label="Presence grace period"
                      value={stepIndex(GRACE_STEPS, p.graceS)}
                      min={0}
                      max={GRACE_STEPS.length - 1}
                      onChange={(i) => set('graceS', GRACE_STEPS[i])}
                      format={(i) => `${GRACE_STEPS[i]} s`}
                    />
                  </ControlField>
                  <ControlField hint="Max presence deliveries/s the presence fan-out tier can push before saturating.">
                    <Slider
                      label="Presence capacity Pcap"
                      value={stepIndex(PCAP_STEPS, p.presenceCap)}
                      min={0}
                      max={PCAP_STEPS.length - 1}
                      onChange={(i) => set('presenceCap', PCAP_STEPS[i])}
                      format={(i) => `${fmtRate(PCAP_STEPS[i])}/s`}
                    />
                  </ControlField>
                  <ControlField hint="Chat messages sent per user per minute; drives cursor-replay backlog during reconnect outages.">
                    <Slider
                      label="Messages per user per minute m"
                      value={stepIndex(MSG_STEPS, p.msgsPerMin)}
                      min={0}
                      max={MSG_STEPS.length - 1}
                      onChange={(i) => set('msgsPerMin', MSG_STEPS[i])}
                      format={(i) => String(MSG_STEPS[i])}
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
// Panel (spec §2.7): readout summary + reconnect attempts over time + presence deliveries by channel size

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
  const stageName = m.stage === 'handshake' ? `handshakes (${m.targets} target pods)` : m.stage;
  const peakTone = quiet ? 'text-zinc-300' : m.peakRho <= 0.8 ? 'text-emerald-300' : m.peakRho <= 1 ? 'text-amber-300' : 'text-rose-300';
  const presTone = m.presenceUtil <= 0.7 ? 'text-emerald-300' : m.presenceUtil <= 1 ? 'text-amber-300' : 'text-rose-300';
  const fleetTone = m.overflow > 0 || m.gwUtil >= 1 ? 'text-rose-300' : m.gwUtil >= 0.7 ? 'text-amber-300' : 'text-emerald-300';

  return (
    <div className="space-y-3">
      <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            hint="Effective reconnect admission ceiling A_eff = min(target pods × H, auth capacity A, bootstrap capacity ÷ costPer). Whichever stage is smallest caps the whole connect path."
            className="text-[11px] font-medium text-zinc-400"
          >
            Admission ceiling (A_eff)
          </HintTerm>
          <dd className="mt-0.5 font-mono text-xs tabular-nums text-sky-300">
            {fmtRate(m.Aeff)}/s · {m.Glive === 0 ? 'no live pods' : stageName}
          </dd>
          <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
            Effective cost per reconnect: <span className="font-mono tabular-nums text-zinc-400">{(m.costPer * 100).toFixed(1)}%</span> of a full boot
            {p.resume ? ' (resume on).' : ' (resume off).'}
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            hint="Peak load ratio ρ = peak offered reconnects/s ÷ A_eff. Above 1.0, timed-out attempts waste capacity so useful goodput drops to u = 1 / (1 + κ(ρ − 1))."
            className="text-[11px] font-medium text-zinc-400"
          >
            Peak pressure (ρ) &amp; useful work
          </HintTerm>
          <dd className={cn('mt-0.5 font-mono text-xs tabular-nums', peakTone)}>
            {quiet ? 'steady (ρ = 0)' : `ρ ${fmtRatio(m.peakRho)} · ${(m.uPeak * 100).toFixed(0)}% useful`}
          </dd>
          <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
            {quiet
              ? 'No active disconnect wave; pick an event or click a gateway group.'
              : m.metastable
                ? 'Metastable: retry loop holds ρ > 1 after the trigger ends.'
                : m.peakRho > 1
                  ? `Timed-out retries burned ${fmtRate(m.wasted)} wasted attempts.`
                  : 'Stays below 1.0 ceiling — reconnects complete cleanly.'}
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            hint="Fan-out recipients f per status change in the largest channel, driving both steady-state presence and storm flaps (offline + online) against Pcap."
            className="text-[11px] font-medium text-zinc-400"
          >
            Presence fan-out &amp; grace
          </HintTerm>
          <dd className={cn('mt-0.5 font-mono text-xs tabular-nums', presTone)}>
            {fmtRate(m.f)} recipients/change · {fmtPct(m.presenceUtil)} Pcap
          </dd>
          <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
            {p.graceS > 0 && m.Dtotal > 0
              ? `${p.graceS} s grace suppressed ${fmtPct(m.fracGrace)} of reconnect flaps.`
              : `Steady ${fmtRate(m.steady)}/s + storm ${fmtRate(m.stormRate)}/s vs ${fmtRate(p.presenceCap)}/s cap.`}
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            hint="Time for 99.9% of dropped sockets to reconnect within the 900 s simulation window, plus total wasted retry attempts."
            className="text-[11px] font-medium text-zinc-400"
          >
            Recovery horizon
          </HintTerm>
          <dd className={cn('mt-0.5 font-mono text-xs tabular-nums', quiet ? 'text-zinc-300' : m.Trec === null ? 'text-rose-300' : m.Trec < 60 ? 'text-emerald-300' : 'text-amber-300')}>
            {m.Dtotal === 0 ? 'no reconnects' : m.Trec === null ? '>15 min (not recovered)' : fmtDur(m.Trec)}
          </dd>
          <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
            {m.Dtotal === 0
              ? 'Zero dropped sockets to recover.'
              : `${fmtRate(m.Dtotal)} dropped sockets${m.waves > 0 ? ` across ${m.waves} deploy waves` : ''}.`}
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            hint="Messages missed during each client's brief outage and replayed via per-device cursors, compared against expensive full-state bootstraps."
            className="text-[11px] font-medium text-zinc-400"
          >
            Cursor replay vs full boots
          </HintTerm>
          <dd className="mt-0.5 font-mono text-xs tabular-nums text-zinc-200">
            {m.Dtotal === 0 ? 'none' : `${fmtRate(m.replayMsgs)} msgs · ${fmtRate(m.fullBoots)} full`}
          </dd>
          <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
            {m.Dtotal === 0
              ? 'Live push active; no reconnect delta needed.'
              : `${fmtRate(m.resumes)} cheap resumes; avg outage ${fmtDur(m.meanOutage)}.`}
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            hint="Live sockets per surviving pod vs Kmax (overflow clients retry forever), plus scale-out rebalance duration when adding +50% pods."
            className="text-[11px] font-medium text-zinc-400"
          >
            Pod occupancy &amp; rebalance
          </HintTerm>
          <dd className={cn('mt-0.5 font-mono text-xs tabular-nums', fleetTone)}>
            {fmtRate(m.connsPerGw)}/pod ({fmtPct(m.gwUtil)})
            {p.event === 'scale' ? ` · ${fmtDur(m.Tbal)} bal` : ''}
          </dd>
          <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
            {m.overflow > 0
              ? `${fmtRate(m.overflow)} sockets exceed Kmax and cannot connect.`
              : p.event === 'scale'
                ? `Old pods still at ${fmtPct(m.oldUtil1h)} after 1 h (avg life ${(m.Lsock / 3600).toFixed(1)} h).`
                : `${m.Glive} live pods holding ${fmtRate(m.C)} online sockets.`}
          </p>
        </div>
      </dl>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-medium text-zinc-300">Reconnect attempts per second over 15 min</p>
            <span
              className={cn(
                'rounded border px-1.5 py-0.5 font-mono text-[10px] tabular-nums',
                m.metastable
                  ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                  : m.peakRho > 1
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                    : 'border-sky-500/40 bg-sky-500/10 text-sky-300',
              )}
            >
              Ceiling A_eff = {fmtRate(m.Aeff)}/s
            </span>
          </div>
          <p className="mb-1 mt-0.5 text-[10px] text-zinc-500">
            {quiet ? (
              'No reconnects active: pick an event or click a gateway group. Dashed sky line marks the admission ceiling.'
            ) : (
              <>
                Peak offered <span className="font-mono tabular-nums text-zinc-300">{fmtRate(m.peakOffered)}/s</span> · end ρ{' '}
                <span className="font-mono tabular-nums text-zinc-300">{m.rhoEnd >= 1000 ? '>1000' : m.rhoEnd.toFixed(2)}</span>
                {m.metastable ? (
                  <span className="text-rose-300"> · Metastable: retries stay above ceiling</span>
                ) : m.peakRho > 1 ? (
                  <span className="text-amber-300"> · Exceeded ceiling, then recovered</span>
                ) : (
                  <span className="text-emerald-300"> · Absorbed below ceiling</span>
                )}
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
          <p className="text-[10px] text-zinc-600">
            Ceiling rule: whenever Amber (Offered) crosses above the dashed sky line (A_eff), timeouts waste capacity and Emerald (Served) sinks below A_eff.
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-medium text-zinc-300">Presence deliveries per status change, by channel size</p>
            <span className="rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-emerald-300">
              Visible cap V = {p.V} · Cutoff T = {fmtRate(p.T)}
            </span>
          </div>
          <p className="mb-1 mt-0.5 text-[10px] text-zinc-500">
            φ = <span className="font-mono tabular-nums text-zinc-300">{p.phi}</span> · log scale · current N ={' '}
            <span className="font-mono tabular-nums text-zinc-300">{fmtRate(p.channelN)}</span>
            {bars.some((b) => b.current) ? ' (outlined in sky)' : ' (between plotted sizes)'}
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
          <p className="text-[10px] text-zinc-600">
            Ceiling rule: Broadcast grows linearly per event (O(N²) across a channel), while Visible-only caps flat at V and Off-above-T drops to 0 (bar at log floor 1) past T.
          </p>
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
