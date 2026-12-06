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
import { FlaskConical, Zap } from 'lucide-react';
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
  fmtMsgs,
  fmtRate,
  fmtTB,
  fmtUtil,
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

/** Dotted-underline inline/definition term with a native plain-English tooltip. */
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
      title={hint}
      className={cn(
        'inline-block cursor-help border-b border-dotted border-zinc-500/80 transition-colors hover:border-sky-400 hover:text-zinc-100',
        className,
      )}
    >
      {children}
    </Tag>
  );
}

/** Local wrapper that pairs an existing controls.tsx input with a 1-line plain-English subtitle. */
function ControlField({ helper, children }: { helper: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-1">
      <div>{children}</div>
      <p className="text-[11px] leading-snug text-zinc-500">{helper}</p>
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
  const queue = p.kind === 'queue';
  const active = PRESETS.find((pr) => pr.id === activePreset);

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 px-3.5 py-2.5 text-xs">
        <p className="mb-1.5 flex items-center gap-1.5 font-medium text-zinc-100">
          <FlaskConical className="size-3.5 text-sky-400" /> Try this in 60 seconds
        </p>
        <ol className="space-y-1 text-zinc-400">
          <li className="flex gap-2">
            <span className="font-mono tabular-nums text-sky-400">1.</span>
            <span>
              <strong className="text-zinc-200">Hit the partition cap:</strong> raise{' '}
              <span className="font-mono text-zinc-200">Consumers C</span> from{' '}
              <span className="font-mono tabular-nums text-zinc-200">12</span> to{' '}
              <span className="font-mono tabular-nums text-zinc-200">24</span> to see 12 idle bars (
              <span className="font-mono text-zinc-200">C &gt; P</span>), then switch{' '}
              <span className="font-mono text-zinc-200">Model</span> to{' '}
              <span className="font-mono text-zinc-200">Queue</span> in <em>Advanced</em> to engage all 24.
            </span>
          </li>
          <li className="flex gap-2">
            <span className="font-mono tabular-nums text-sky-400">2.</span>
            <span>
              <strong className="text-zinc-200">Watch a poison pill hit the retention cliff:</strong> click{' '}
              <span className="text-amber-300">Poison pill walks the group</span> to see lag climb toward deletion, then
              toggle <span className="font-mono text-zinc-200">Dead-letter topic</span> on in <em>Advanced</em> to
              unblock the partition (at the cost of per-key order).
            </span>
          </li>
          <li className="flex gap-2">
            <span className="font-mono tabular-nums text-sky-400">3.</span>
            <span>
              <strong className="text-zinc-200">Expose the acks=all trap:</strong> click{' '}
              <span className="text-amber-300">acks=all, ISR shrunk, leader lost</span> to see{' '}
              <span className="font-mono tabular-nums text-zinc-200">300k</span> acked messages at risk with{' '}
              <span className="font-mono text-zinc-200">minISR=1</span>, then set{' '}
              <span className="font-mono text-zinc-200">min.insync.replicas</span> to{' '}
              <span className="font-mono tabular-nums text-zinc-200">2</span> to reject writes instead of losing data.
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
          <div className="space-y-3">
            <div className="grid gap-x-5 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
              <ControlField
                helper={
                  queue
                    ? 'Queues have no partitions — every worker pulls from one shared pool.'
                    : 'Ordered lanes in the topic; caps max active consumers in one group.'
                }
              >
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
              </ControlField>

              <ControlField helper="Worker processes in this group; any consumer above P sits idle in Log mode.">
                <Slider
                  label="Consumers C"
                  value={stepIndex(C_STEPS, p.consumers)}
                  min={0}
                  max={C_STEPS.length - 1}
                  onChange={(i) => set('consumers', C_STEPS[i])}
                  format={(i) => C_STEPS[i].toLocaleString()}
                />
              </ControlField>

              <ControlField helper="Processing time per message on one thread (capacity = 1,000 ÷ cost msgs/s).">
                <Slider
                  label="Per-message cost"
                  value={stepIndex(COST_STEPS, p.costMs)}
                  min={0}
                  max={COST_STEPS.length - 1}
                  onChange={(i) => set('costMs', COST_STEPS[i])}
                  format={(i) => `${COST_STEPS[i]} ms`}
                />
              </ControlField>

              <ControlField
                helper={
                  queue
                    ? 'Queues spread messages across all workers regardless of key.'
                    : 'How unevenly keys land on partitions: Zipf puts 8% on one key; Hot puts 50%.'
                }
              >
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
              </ControlField>
            </div>

            <details className="group">
              <summary className="cursor-pointer text-xs text-zinc-400 select-none hover:text-zinc-200">
                Advanced controls (model, rebalance, commits, poison pills, ISR &amp; retention)
              </summary>
              <div className="mt-2 space-y-4 rounded-md border border-zinc-800 bg-zinc-950/50 px-3.5 py-3">
                <Group label="Consumer group">
                  <ControlField helper="Log = Kafka-style retained partitions; Queue = SQS-style per-message acks.">
                    <Segmented<Kind>
                      label="Model"
                      value={p.kind}
                      onChange={(v) => set('kind', v)}
                      options={[
                        { value: 'log', label: 'Log (partitioned)' },
                        { value: 'queue', label: 'Queue (per-message)' },
                      ]}
                    />
                  </ControlField>

                  <ControlField
                    helper={
                      queue
                        ? 'Queues have no partition ownership to rebalance when a worker crashes.'
                        : 'Eager pauses every consumer on a crash; Cooperative moves only affected partitions.'
                    }
                  >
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
                  </ControlField>

                  <ControlField
                    helper={
                      queue
                        ? 'Workers delete each message individually once processed.'
                        : 'Before = at-most-once (can lose); After = at-least-once (can duplicate); Auto = 5 s timer.'
                    }
                  >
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
                  </ControlField>

                  <ControlField helper="Seconds of missed heartbeats before the broker declares a dead consumer gone.">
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
                  </ControlField>

                  <ControlField helper="Max records returned by one poll(); sets crash duplicate/loss window and batch time.">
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
                  </ControlField>

                  <ControlField helper="Max time allowed between poll() calls before the broker evicts the consumer.">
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
                  </ControlField>

                  <ControlField helper="Inject a permanently failing record (bad schema / null field) onto one partition.">
                    <Toggle label="Poison message" checked={p.poison} onChange={(v) => set('poison', v)} />
                  </ControlField>

                  <ControlField helper="Park failed messages onto a dead-letter topic so the partition keeps moving.">
                    <Toggle label="Dead-letter topic" checked={p.dlq} onChange={(v) => set('dlq', v)} />
                  </ControlField>

                  <ControlField helper="Attempts before giving up on a bad record; unlimited stalls the partition forever.">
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
                  </ControlField>
                </Group>

                <Group label="Broker & durability">
                  {queue ? (
                    <ControlField helper="Managed queues replicate across AZs automatically before acknowledging.">
                      <NotApplicable label="acks / ISR / min.insync.replicas" text="managed (multi-AZ)" />
                    </ControlField>
                  ) : (
                    <>
                      <ControlField helper="0 = fire-and-forget; 1 = leader write only; all = wait for every in-sync replica.">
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
                      </ControlField>

                      <ControlField helper="Minimum in-sync replicas required for acks=all; 1 lets it degrade to acks=1.">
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
                      </ControlField>

                      <ControlField helper="Followers that fell behind replica.lag.time.max.ms and dropped out of the ISR.">
                        <Slider
                          label="Replicas out of ISR"
                          value={p.outOfIsr}
                          min={0}
                          max={2}
                          onChange={(v) => set('outOfIsr', v)}
                        />
                      </ControlField>

                      <ControlField helper="How far followers trail the leader; adds to acks=all p99 and acks=1 loss window.">
                        <Slider
                          label="Follower fetch lag"
                          value={stepIndex(LAGMS_STEPS, p.followerLagMs)}
                          min={0}
                          max={LAGMS_STEPS.length - 1}
                          onChange={(i) => set('followerLagMs', LAGMS_STEPS[i])}
                          format={(i) => `${LAGMS_STEPS[i]} ms`}
                        />
                      </ControlField>
                    </>
                  )}

                  <ControlField helper="Brokers in the cluster; spreads leaders and bounds partition replicas per broker.">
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
                  </ControlField>
                </Group>

                <Group label="Retention & storage">
                  <ControlField helper="How long the broker keeps segments on disk — your max outage and replay budget.">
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
                  </ControlField>

                  <ControlField helper="Average serialized payload size; multiplies directly into 3× replicated storage.">
                    <Slider
                      label="Avg message size"
                      value={stepIndex(MSG_STEPS, p.msgKB)}
                      min={0}
                      max={MSG_STEPS.length - 1}
                      onChange={(i) => set('msgKB', MSG_STEPS[i])}
                      format={(i) => `${MSG_STEPS[i]} KB`}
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
      <p className="mb-2 text-[11px] font-medium text-zinc-400">{label}</p>
      <div className="grid gap-x-5 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">{children}</div>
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
// Panel (spec §2.7): live readouts + lag age over time + per-consumer load vs partitions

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
    m.cliffS === null ? 'no retention cliff (lag is flat)' : `retention cliff in ${fmtDur(m.cliffS)}`;
  const retentionInsideChart = p.retentionH * 3600 <= K.HORIZON_S && m.isLog;
  const ageHitsRetention = m.isLog && m.ageS >= m.retentionS - 1e-6;
  const utilCapped = m.utilHot >= K.UTIL_MAX;

  const readouts: {
    label: string;
    hint: string;
    value: string;
    subtitle: string;
    tone: 'ok' | 'warn' | 'bad' | 'neutral';
  }[] = [
    {
      label: 'Lag growth slope (a)',
      hint: 'a = 1 − (single-consumer capacity ÷ busiest consumer load). 0 means keeping up; 1.0 means a partition is completely stalled and lag ages 1 s every second.',
      value: `${m.a.toFixed(2)} s/s`,
      subtitle:
        m.a <= 1e-9
          ? 'Consumers match or beat arrival rate.'
          : m.a >= 0.99
            ? 'Partition stalled or evicted; lag ages in real time.'
            : `Oldest unread message ages ${(m.a * 60).toFixed(0)} s per minute.`,
      tone: m.a <= 1e-9 ? 'ok' : m.a < 0.5 ? 'warn' : 'bad',
    },
    {
      label: 'Active / live consumers',
      hint: 'In Log mode, at most one consumer per partition can read. Any consumer beyond Partitions P receives zero assignments and sits idle.',
      value: `${m.C_eff} / ${m.C_live}`,
      subtitle:
        m.C_live === 0
          ? 'No live consumers reading the stream.'
          : idle > 0
            ? `${idle.toLocaleString()} idle because C > P.`
            : 'Every live consumer is doing work.',
      tone: m.C_live === 0 ? 'bad' : idle > 0 ? 'warn' : 'ok',
    },
    {
      label: 'Busiest consumer',
      hint: 'Assigned traffic on the hottest consumer divided by single-thread capacity (1,000 ÷ per-message cost ms). Average CPU can look low while one skewed consumer drowns.',
      value: fmtUtil(m.utilHot),
      subtitle: `Thread ceiling ${fmtRate(m.mu)} msgs/s · group mean ${fmtUtil(m.meanUtil)}.`,
      tone: m.C_eff === 0 || m.utilHot > 1 + 1e-9 ? 'bad' : m.utilHot >= 0.7 ? 'warn' : 'ok',
    },
    {
      label: 'Retention cliff',
      hint: 'Time until the oldest unread event expires off disk (retention ÷ lag growth slope a). Past this cliff, segments are deleted and auto.offset.reset forces duplicates or a gap.',
      value: m.cliffS === null ? 'never' : fmtDur(m.cliffS),
      subtitle: m.isLog
        ? `Retention window ${p.retentionH} h · ${fmtTB(m.storageTB)} across RF 3.`
        : 'Queue mode: unacked messages expire at 14 d max.',
      tone: m.cliffS === null ? 'ok' : m.cliffS < 86_400 ? 'bad' : m.cliffS < 7 * 86_400 ? 'warn' : 'ok',
    },
    {
      label: 'Leader-loss exposure',
      hint: 'Acknowledged messages sitting only on the leader that vanish if one broker crashes: (produce rate ÷ brokers) × unreplicated window. With acks=all and minISR ≥ 2, writes are rejected instead of lost.',
      value: !m.isLog ? '0 (managed)' : m.rejected ? 'rejected' : `${fmtMsgs(m.atRiskPotential)} msgs`,
      subtitle: !m.isLog
        ? 'Multi-AZ persistence before ack.'
        : m.rejected
          ? `ISR ${m.isr} < minISR ${p.minIsr} — durability over availability.`
          : m.atRiskPotential > 0
            ? `Unreplicated window ${fmtDur(m.exposureS)} on 1/${p.brokers} of traffic.`
            : `ISR ${m.isr}/3 covers every acked write.`,
      tone: !m.isLog ? 'ok' : m.rejected || m.atRiskPotential > 0 ? 'bad' : 'ok',
    },
    {
      label: 'Replay budget',
      hint: 'Time to rewind and re-read the entire retention window while live traffic keeps arriving: (produce rate × retention) ÷ spare consumer capacity.',
      value: m.replayS === null ? 'n/a (queue)' : fmtDur(m.replayS),
      subtitle:
        m.replayS === null
          ? 'Consumed messages are deleted; no rewind.'
          : m.spare > 1e-9
            ? `Spare capacity ${fmtRate(m.spare)} msgs/s above live rate.`
            : 'No spare headroom to catch up a rewind.',
      tone: m.replayS === null ? 'neutral' : m.spare <= 1e-9 || m.replayS > m.retentionS / 2 ? 'warn' : 'ok',
    },
  ];

  const toneClass: Record<'ok' | 'warn' | 'bad' | 'neutral', string> = {
    ok: 'text-emerald-300',
    warn: 'text-amber-300',
    bad: 'text-rose-300',
    neutral: 'text-zinc-200',
  };

  return (
    <div className="space-y-3">
      <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {readouts.map((r) => (
          <div key={r.label} className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
            <div className="flex items-baseline justify-between gap-2">
              <HintTerm as="dt" hint={r.hint} className="text-[11px] font-medium text-zinc-400">
                {r.label}
              </HintTerm>
              <dd className={cn('font-mono text-xs font-medium tabular-nums', toneClass[r.tone])}>{r.value}</dd>
            </div>
            <p className="mt-1 text-[10px] leading-snug text-zinc-500">{r.subtitle}</p>
          </div>
        ))}
      </dl>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-[11px] font-medium text-zinc-300">Lag age of the busiest consumer over 10 min</p>
            <span
              className={cn(
                'font-mono text-[10px] tabular-nums',
                ageHitsRetention ? 'text-rose-300' : retentionInsideChart ? 'text-amber-300' : 'text-zinc-500',
              )}
            >
              {ageHitsRetention
                ? `Ceiling hit: retention ${fmtDur(m.retentionS)} (deleting unread)`
                : retentionInsideChart
                  ? `Amber line: retention ceiling (${fmtDur(m.retentionS)})`
                  : `Horizon: 10 min · retention ${fmtDur(m.retentionS)}`}
            </span>
          </div>
          <p className="mb-1 text-[10px] text-zinc-500">
            <span className="font-mono tabular-nums">age(t) = {m.a.toFixed(2)} × t</span> · {cliffNote}
          </p>
          <div className="h-44">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={series} margin={{ top: 6, right: 8, bottom: 0, left: -8 }}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis
                  dataKey="t"
                  type="number"
                  domain={[0, 600]}
                  ticks={[0, 120, 240, 360, 480, 600]}
                  stroke={AXIS}
                  fontSize={10}
                />
                <YAxis
                  domain={[0, Math.ceil(ageMax)]}
                  stroke={AXIS}
                  fontSize={10}
                  tickFormatter={(v: number) => `${Math.round(v)}`}
                />
                <Tooltip
                  contentStyle={TOOLTIP}
                  labelFormatter={(v) => `${Number(v)} s after start`}
                  formatter={(v) => [fmtDur(Number(v)), 'oldest unread']}
                />
                {retentionInsideChart && (
                  <ReferenceLine y={p.retentionH * 3600} stroke={AMBER} strokeDasharray="4 3" />
                )}
                <Line dataKey="age" stroke={SKY} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="text-[10px] text-zinc-500">
            x: seconds since start (600 s ceiling) · y: age of oldest unread message (0 = caught up, rising line = falling behind)
          </p>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-[11px] font-medium text-zinc-300">
              Load per consumer vs capacity ({m.C_live} consumers, {m.isLog ? `${p.partitions} partitions` : 'no partitions'})
            </p>
            <span className={cn('font-mono text-[10px] tabular-nums', utilCapped ? 'text-rose-300' : 'text-zinc-500')}>
              {utilCapped
                ? 'Display ceiling: capped at 1000%'
                : `100% line = ${fmtRate(m.mu)} msgs/s per thread`}
            </span>
          </div>
          <p className="mb-1 text-[10px] text-zinc-500">
            {idle > 0 ? (
              <span className="text-amber-300">
                idle: C &gt; P — {idle.toLocaleString()} consumer{idle === 1 ? '' : 's'} get nothing
              </span>
            ) : (
              'Each bar = assigned load ÷ single-thread capacity; bars above the red dashed 100% line grow lag.'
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
                  <XAxis
                    dataKey="id"
                    stroke={AXIS}
                    fontSize={9}
                    interval={bars.length > 12 ? Math.ceil(bars.length / 12) - 1 : 0}
                  />
                  <YAxis
                    domain={[0, Math.ceil(barMax)]}
                    stroke={AXIS}
                    fontSize={10}
                    tickFormatter={(v: number) => `${Math.round(v)}%`}
                  />
                  <Tooltip
                    cursor={{ fill: '#27272a55' }}
                    contentStyle={TOOLTIP}
                    formatter={(v, _n, item) => {
                      const kind = (item.payload as { kind: BarKind }).kind;
                      const label =
                        kind === 'idle' ? 'idle (no partition)' : kind === 'stalled' ? 'stalled / evicted' : 'load';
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
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-zinc-500">
            <span className="inline-flex items-center gap-1">
              <span className="size-2 rounded-xs bg-emerald-400/80" /> &lt;70% healthy
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="size-2 rounded-xs bg-amber-400/80" /> 70–100% tight
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="size-2 rounded-xs bg-rose-400/80" /> &gt;100% / stalled
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="size-2 rounded-xs bg-zinc-600" /> idle (C &gt; P)
            </span>
          </div>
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
