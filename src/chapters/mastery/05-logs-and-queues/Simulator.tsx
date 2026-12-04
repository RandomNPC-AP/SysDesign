import { useCallback, useMemo, useState, type ReactNode } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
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
  BROKER_STEPS,
  COST_STEPS,
  C_STEPS,
  DEFAULT_PARAMS,
  INITIAL_CANVAS,
  K,
  LAGMS_STEPS,
  MSG_STEPS,
  POLL_INT_STEPS,
  POLL_REC_STEPS,
  PRESETS,
  P_STEPS,
  QPS_CONTROL,
  RETRY_STEPS,
  RET_STEPS,
  SESSION_STEPS,
  UNLIMITED,
  ageSeries,
  consumerBars,
  edgesFor,
  fmtDur,
  makeModel,
  nodesFor,
  toResult,
  type Acks,
  type BarKind,
  type Commit,
  type FailurePreset,
  type Kind,
  type MinIsr,
  type Model,
  type Rebalance,
  type SimParams,
  type Skew,
} from './sim';

const CONTROLS = { qps: { ...QPS_CONTROL, unit: 'msgs/s' }, nodeFailure: true };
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
  const queue = p.kind === 'queue';
  const active = PRESETS.find((pr) => pr.id === activePreset);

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
        title="Log Lab"
        description={
          <>
            Producers append to a topic with P partitions on a broker cluster (RF = 3); a consumer group of C consumers
            pulls, processes (cost ms per message, one at a time per consumer) and commits offsets; failing messages go
            to a DLQ; the downstream table’s freshness is the consumer lag. Steady state at a 600 s horizon from zero lag;
            partitions are assigned by count, not by load; keys are hashed to partitions. Click Broker cluster to crash
            one broker’s leaders, or Consumer group to crash one consumer (the whole node is drawn down; the other
            consumers keep running).
          </>
        }
        nodes={nodes}
        edges={EDGES}
        height={400}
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
                label="Partitions P"
                value={stepIndex(P_STEPS, p.partitions)}
                min={0}
                max={P_STEPS.length - 1}
                onChange={(i) => set('partitions', P_STEPS[i])}
                format={(i) => P_STEPS[i].toLocaleString()}
                disabled={queue}
                disabledText="n/a (queue)"
              />
              <Slider
                label="Consumers C"
                value={stepIndex(C_STEPS, p.consumers)}
                min={0}
                max={C_STEPS.length - 1}
                onChange={(i) => set('consumers', C_STEPS[i])}
                format={(i) => C_STEPS[i].toLocaleString()}
              />
              <Slider
                label="Per-message cost"
                value={stepIndex(COST_STEPS, p.costMs)}
                min={0}
                max={COST_STEPS.length - 1}
                onChange={(i) => set('costMs', COST_STEPS[i])}
                format={(i) => `${COST_STEPS[i]} ms`}
              />
              {queue ? (
                <NotApplicable label="Key skew" text="n/a (queue)" />
              ) : (
                <Segmented<Skew>
                  label="Key skew"
                  value={p.skew}
                  onChange={(v) => set('skew', v)}
                  options={[
                    { value: 'uniform', label: 'Uniform' },
                    { value: 'zipf', label: 'Zipf' },
                    { value: 'hot', label: 'One hot key' },
                  ]}
                />
              )}
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-2 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
                <Group label="Consumer group">
                  <Segmented<Kind>
                    label="Model"
                    value={p.kind}
                    onChange={(v) => set('kind', v)}
                    options={[
                      { value: 'log', label: 'Log (partitioned)' },
                      { value: 'queue', label: 'Queue (per-message)' },
                    ]}
                  />
                  {queue ? (
                    <NotApplicable label="Rebalance protocol" text="n/a (queue)" />
                  ) : (
                    <Segmented<Rebalance>
                      label="Rebalance protocol"
                      value={p.rebalance}
                      onChange={(v) => set('rebalance', v)}
                      options={[
                        { value: 'eager', label: 'Eager' },
                        { value: 'coop', label: 'Cooperative' },
                      ]}
                    />
                  )}
                  {queue ? (
                    <NotApplicable label="Offset commit" text="ack per message" />
                  ) : (
                    <Segmented<Commit>
                      label="Offset commit"
                      value={p.commit}
                      onChange={(v) => set('commit', v)}
                      options={[
                        { value: 'before', label: 'Before processing' },
                        { value: 'after', label: 'After processing' },
                        { value: 'auto', label: 'Auto 5 s' },
                      ]}
                    />
                  )}
                  <Slider
                    label="session.timeout.ms"
                    value={stepIndex(SESSION_STEPS, p.sessionS)}
                    min={0}
                    max={SESSION_STEPS.length - 1}
                    onChange={(i) => set('sessionS', SESSION_STEPS[i])}
                    format={(i) => `${SESSION_STEPS[i]} s`}
                    disabled={queue}
                    disabledText="n/a (queue)"
                  />
                  <Slider
                    label="max.poll.records"
                    value={stepIndex(POLL_REC_STEPS, p.maxPollRecords)}
                    min={0}
                    max={POLL_REC_STEPS.length - 1}
                    onChange={(i) => set('maxPollRecords', POLL_REC_STEPS[i])}
                    format={(i) => String(POLL_REC_STEPS[i])}
                    disabled={queue}
                    disabledText="n/a (queue)"
                  />
                  <Slider
                    label="max.poll.interval.ms"
                    value={stepIndex(POLL_INT_STEPS, p.maxPollIntervalS)}
                    min={0}
                    max={POLL_INT_STEPS.length - 1}
                    onChange={(i) => set('maxPollIntervalS', POLL_INT_STEPS[i])}
                    format={(i) => `${POLL_INT_STEPS[i]} s`}
                    disabled={queue}
                    disabledText="n/a (queue)"
                  />
                  <Toggle label="Poison message" checked={p.poison} onChange={(v) => set('poison', v)} />
                  <Toggle label="Dead-letter topic" checked={p.dlq} onChange={(v) => set('dlq', v)} />
                  <Slider
                    label="Max in-place retries"
                    value={stepIndex(RETRY_STEPS, p.retries)}
                    min={0}
                    max={RETRY_STEPS.length - 1}
                    onChange={(i) => set('retries', RETRY_STEPS[i])}
                    format={(i) => (RETRY_STEPS[i] === UNLIMITED ? 'unlimited' : String(RETRY_STEPS[i]))}
                    disabled={queue}
                    disabledText="maxReceiveCount 5"
                  />
                </Group>
                <Group label="Broker & durability">
                  {queue ? (
                    <NotApplicable label="acks / ISR / min.insync.replicas" text="managed (multi-AZ)" />
                  ) : (
                    <>
                      <Segmented<Acks>
                        label="acks"
                        value={p.acks}
                        onChange={(v) => set('acks', v)}
                        options={[
                          { value: '0', label: '0' },
                          { value: '1', label: '1' },
                          { value: 'all', label: 'all' },
                        ]}
                      />
                      <Segmented<MinIsr>
                        label="min.insync.replicas"
                        value={p.minIsr}
                        onChange={(v) => set('minIsr', v)}
                        options={[
                          { value: '1', label: '1' },
                          { value: '2', label: '2' },
                          { value: '3', label: '3' },
                        ]}
                      />
                      <Slider
                        label="Replicas out of ISR"
                        value={p.outOfIsr}
                        min={0}
                        max={2}
                        onChange={(v) => set('outOfIsr', v)}
                      />
                      <Slider
                        label="Follower fetch lag"
                        value={stepIndex(LAGMS_STEPS, p.followerLagMs)}
                        min={0}
                        max={LAGMS_STEPS.length - 1}
                        onChange={(i) => set('followerLagMs', LAGMS_STEPS[i])}
                        format={(i) => `${LAGMS_STEPS[i]} ms`}
                      />
                    </>
                  )}
                  <Slider
                    label="Brokers B"
                    value={stepIndex(BROKER_STEPS, p.brokers)}
                    min={0}
                    max={BROKER_STEPS.length - 1}
                    onChange={(i) => set('brokers', BROKER_STEPS[i])}
                    format={(i) => String(BROKER_STEPS[i])}
                    disabled={queue}
                    disabledText="managed"
                  />
                </Group>
                <Group label="Retention">
                  <Slider
                    label="Retention"
                    value={stepIndex(RET_STEPS, p.retentionH)}
                    min={0}
                    max={RET_STEPS.length - 1}
                    onChange={(i) => set('retentionH', RET_STEPS[i])}
                    format={(i) => `${RET_STEPS[i]} h`}
                    disabled={queue}
                    disabledText="n/a (queue)"
                  />
                  <Slider
                    label="Avg message size"
                    value={stepIndex(MSG_STEPS, p.msgKB)}
                    min={0}
                    max={MSG_STEPS.length - 1}
                    onChange={(i) => set('msgKB', MSG_STEPS[i])}
                    format={(i) => `${MSG_STEPS[i]} KB`}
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
// Panel (spec §2.7): lag age over time + per-consumer load vs partitions

const SKY = '#38bdf8';
const AMBER = '#fbbf24';
const GRID = '#27272a';
const AXIS = '#52525b';
const TOOLTIP = { background: '#09090b', border: '1px solid #27272a', fontSize: 11 };
const BAR_FILL: Record<BarKind, string> = {
  ok: '#34d399',
  warn: '#fbbf24',
  bad: '#fb7185',
  stalled: '#fb7185',
  idle: '#52525b',
};

function Panel({ m }: { m: Model }) {
  const series = useMemo(() => ageSeries(m), [m]);
  const { bars, more, idle } = useMemo(() => consumerBars(m), [m]);
  const p = m.params;
  const ageMax = Math.max(60, ...series.map((d) => d.age));
  const barMax = Math.max(120, ...bars.map((b) => b.load)) * 1.05;
  const cliffNote =
    m.cliffS === null ? 'no retention cliff (lag is not growing)' : `retention cliff in ${fmtDur(m.cliffS)}`;

  return (
    <div className="space-y-3">
      <div className="grid gap-3 lg:grid-cols-2">
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <p className="text-[11px] font-medium text-zinc-300">Lag age of the busiest consumer over 10 min</p>
          <p className="mb-1 text-[10px] text-zinc-500">
            age(t) = a × t, a = {m.a.toFixed(2)} · {cliffNote}
          </p>
          <div className="h-44">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={series} margin={{ top: 6, right: 8, bottom: 0, left: -8 }}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="t" type="number" domain={[0, 600]} ticks={[0, 120, 240, 360, 480, 600]} stroke={AXIS} fontSize={10} />
                <YAxis domain={[0, Math.ceil(ageMax)]} stroke={AXIS} fontSize={10} tickFormatter={(v: number) => `${Math.round(v)}`} />
                <Tooltip
                  contentStyle={TOOLTIP}
                  labelFormatter={(v) => `${Number(v)} s after start`}
                  formatter={(v) => [fmtDur(Number(v)), 'oldest unread']}
                />
                {p.retentionH * 3600 <= 600 && m.isLog && (
                  <ReferenceLine y={p.retentionH * 3600} stroke={AMBER} strokeDasharray="4 3" />
                )}
                <Line dataKey="age" stroke={SKY} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="text-[10px] text-zinc-600">x: seconds since start · y: age of oldest unread message (s)</p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <p className="text-[11px] font-medium text-zinc-300">
            Load per consumer vs capacity ({m.C_live} consumers, {m.isLog ? `${p.partitions} partitions` : 'no partitions'})
          </p>
          <p className="mb-1 text-[10px] text-zinc-500">
            {idle > 0 ? (
              <span className="text-amber-300">
                idle: C &gt; P — {idle.toLocaleString()} consumer{idle === 1 ? '' : 's'} get nothing
              </span>
            ) : (
              'bar = load ÷ (1000 / cost); dashed line = 100%'
            )}
            {more > 0 && <span> · +{more.toLocaleString()} more not drawn</span>}
          </p>
          {bars.length === 0 ? (
            <p className="py-8 text-center text-xs text-rose-300">No consumers: nothing is reading.</p>
          ) : (
            <div className="h-44">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={bars} margin={{ top: 6, right: 8, bottom: 0, left: -8 }}>
                  <CartesianGrid stroke={GRID} vertical={false} />
                  <XAxis dataKey="id" stroke={AXIS} fontSize={9} interval={bars.length > 12 ? Math.ceil(bars.length / 12) - 1 : 0} />
                  <YAxis domain={[0, Math.ceil(barMax)]} stroke={AXIS} fontSize={10} tickFormatter={(v: number) => `${Math.round(v)}%`} />
                  <Tooltip
                    cursor={{ fill: '#27272a55' }}
                    contentStyle={TOOLTIP}
                    formatter={(v, _n, item) => {
                      const kind = (item.payload as { kind: BarKind }).kind;
                      const label = kind === 'idle' ? 'idle (no partition)' : kind === 'stalled' ? 'stalled / evicted' : 'load';
                      return [`${Math.round(Number(v))}%`, label];
                    }}
                  />
                  <ReferenceLine y={100} stroke="#fb7185" strokeDasharray="4 3" />
                  <Bar dataKey="load" isAnimationActive={false}>
                    {bars.map((b) => (
                      <Cell key={b.id} fill={BAR_FILL[b.kind]} fillOpacity={0.8} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      <p className="text-[11px] leading-relaxed text-zinc-500">
        Indicative; verify against current docs. Closed-form steady state at a {K.HORIZON_S} s horizon from zero lag; not a
        queueing simulation, no batching, compression, page cache or network effects. Hottest-key share {K.Z_ZIPF * 100}%
        (Zipf s = 1 over ~100k keys) or {K.Z_HOT * 100}% (one hot key). Rebalance = {K.REBAL_BASE_S} s +{' '}
        {K.REBAL_PER_MEMBER_S * 1000} ms × (C + P), capped at {K.REBAL_MAX_S} s. Lagging follower leaves the ISR after{' '}
        {K.LAG_TIMEOUT_S} s; dead leader detected in {K.BROKER_DETECT_S} s. Soft cap {K.PART_SOFT_CAP.toLocaleString()}{' '}
        partition replicas per broker. Caps: lag &gt;1B msgs, times &gt;30 d, utilisation &gt;1000%. Queue model assumes a
        14 d maximum unread retention, a {K.QUEUE_VISIBILITY_S} s visibility timeout and maxReceiveCount{' '}
        {K.QUEUE_MAX_RECEIVE}.
      </p>
    </div>
  );
}
