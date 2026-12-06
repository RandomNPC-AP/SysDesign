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
import { Compass, Zap } from 'lucide-react';
import { ArchitectureCanvas, type CanvasSimState } from '@/components/lab';
import { Segmented, Slider, Toggle } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import {
  C_STEPS,
  DEFAULT_PARAMS,
  ENGINE_LABEL,
  F_STEPS,
  GROUPS,
  HORIZON_LABEL,
  INITIAL_CANVAS,
  K_CONST,
  K_STEPS,
  PRESETS,
  QPS_CONTROL,
  ROW_STEPS,
  R_STEPS,
  T_STEPS,
  XID_STEPS,
  coerce,
  defaultDetect,
  defaultLevel,
  edgesFor,
  finite,
  fmtBytesGB,
  fmtMs,
  fmtPct,
  fmtRate,
  makeModel,
  nodesFor,
  sweep,
  timeline,
  toResult,
  type Detect,
  type Engine,
  type FailurePreset,
  type Guard,
  type Horizon,
  type Level,
  type Model,
  type SimParams,
  type StepTone,
  type Workload,
} from './sim';

const CONTROLS = { qps: { ...QPS_CONTROL, step: 10, unit: 'txn/s' }, nodeFailure: true };
const EDGES = edgesFor();

const stepIndex = (steps: readonly number[], v: number) => {
  const i = steps.indexOf(v);
  return i >= 0 ? i : 0;
};

const TEMPLATES: Record<Workload, string> = {
  counter: 'SELECT balance FROM budgets WHERE id = ?  →  app computes  →  UPDATE budgets SET balance = :new WHERE id = ?   (invariant: no update is lost)',
  roster:
    "SELECT count(*) FROM oncall WHERE shift = ? AND on_call  →  if ≥ 2  →  UPDATE oncall SET on_call = false WHERE shift = ? AND doctor = ?   (invariant: ≥ 1 on call per shift; K = shifts)",
  quota:
    'SELECT count(*) FROM projects WHERE tenant = ?  →  if < limit  →  INSERT INTO projects …   (invariant: ≤ limit projects per tenant; K = tenants)',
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
      title={hint}
      tabIndex={0}
      className={cn(
        'group relative inline-flex cursor-help items-baseline border-b border-dotted border-zinc-500/80 outline-none transition-colors hover:border-sky-400 hover:text-sky-200 focus-visible:border-sky-400 focus-visible:text-sky-200',
        className,
      )}
    >
      <span>{children}</span>
      <span
        role="tooltip"
        className="pointer-events-none invisible absolute bottom-full left-0 z-30 mb-1.5 w-64 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-left font-sans text-[11px] font-normal leading-snug text-zinc-200 opacity-0 transition-opacity group-hover:visible group-hover:opacity-100 group-focus-visible:visible group-focus-visible:opacity-100"
      >
        {hint}
      </span>
    </Tag>
  );
}

function ControlField({
  helper,
  wide = false,
  children,
}: {
  helper: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      {children}
      <p className={cn('text-[10px] leading-snug text-zinc-500', wide ? 'max-w-[46ch]' : 'max-w-[30ch]')}>{helper}</p>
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

  const setEngine = (engine: Engine) => {
    setParams((p) => ({ ...p, engine, level: defaultLevel(engine), detect: defaultDetect(engine) }));
    setActivePreset(null);
  };

  const applyPreset = (preset: FailurePreset) => {
    const merged = { ...DEFAULT_PARAMS, ...preset.params };
    if (!preset.params.detect) merged.detect = defaultDetect(merged.engine);
    setParams(merged);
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
  const shownLevel = coerce(p.engine, p.level).level;
  const levelOptions: { value: Level; label: string }[] = [
    { value: 'rc', label: 'Read committed' },
    { value: 'si', label: 'Snapshot / RR' },
    { value: '2pl', label: 'Serializable (2PL)' },
    { value: 'ssi', label: 'Serializable (SSI)' },
  ];

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-sky-500/30 bg-sky-500/5 px-3 py-2.5 text-xs">
        <p className="mb-1.5 flex items-center gap-1.5 font-medium text-sky-200">
          <Compass className="size-3.5 text-sky-400" /> Try this in 60 seconds
        </p>
        <ol className="space-y-1 text-[11px] leading-snug text-zinc-300">
          <li>
            <span className="mr-1.5 font-mono text-sky-400">1.</span>
            Click <strong className="text-zinc-100">ORM read-modify-write on Read Committed</strong> — watch silent lost
            updates climb with zero errors, then flip <strong className="text-zinc-100">App guard</strong> to{' '}
            <strong className="text-zinc-100">Atomic</strong> or <strong className="text-zinc-100">FOR UPDATE</strong> (or
            switch <strong className="text-zinc-100">Engine</strong> to MySQL InnoDB at Snapshot/RR to see why RR still
            loses updates).
          </li>
          <li>
            <span className="mr-1.5 font-mono text-sky-400">2.</span>
            Click <strong className="text-zinc-100">On-call doctors under snapshot isolation</strong> — notice{' '}
            <strong className="text-zinc-100">Version check</strong> still leaks uncovered shifts; switch{' '}
            <strong className="text-zinc-100">Isolation level</strong> to{' '}
            <strong className="text-zinc-100">Serializable (SSI)</strong> (or <strong className="text-zinc-100">2PL</strong>{' '}
            on MySQL) to trade silent breaches for retriable aborts.
          </li>
          <li>
            <span className="mr-1.5 font-mono text-sky-400">3.</span>
            Click <strong className="text-zinc-100">Forgotten idle-in-transaction</strong> — inspect dead versions, hot
            read latency, and <strong className="text-zinc-100">XID horizon</strong> shutdown ETA, then click the{' '}
            <strong className="text-zinc-100">Analytics session</strong> node on the canvas to kill the stuck snapshot.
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
        title="Isolation Lab"
        description={
          <>
            Clients call app workers that run one transaction template against a single database primary with no
            replication. Every transaction touches one of K hot rows (shifts, tenants) uniformly at random; arrivals are
            Poisson, conflicts are approximated pairwise over the read-to-write window T, and each committed write creates
            one dead row version and one XID. A closed-form steady-state model, not a transaction scheduler. Click the
            primary to take it down, autovacuum to disable it, or the analytics session to kill its snapshot.
          </>
        }
        nodes={nodes}
        edges={EDGES}
        groups={GROUPS}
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
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-start gap-x-6 gap-y-2.5">
              <ControlField
                wide
                helper="Transaction pattern under test: single-row balance RMW, multi-row shift check (write skew), or check-then-insert quota (phantom)."
              >
                <Segmented<Workload>
                  label="Workload"
                  value={p.workload}
                  onChange={(v) => set('workload', v)}
                  options={[
                    { value: 'counter', label: 'Counter (read-modify-write)' },
                    { value: 'roster', label: 'On-call roster (write skew)' },
                    { value: 'quota', label: 'Tenant quota (phantom insert)' },
                  ]}
                />
              </ControlField>
              <ControlField
                wide
                helper="Isolation guarantee requested from the DB; unsupported levels automatically map to what the selected engine actually implements."
              >
                <Segmented<Level>
                  label="Isolation level"
                  value={shownLevel}
                  onChange={(v) => set('level', v)}
                  options={levelOptions}
                />
              </ControlField>
              <ControlField
                wide
                helper="SQL defense in app code: none (raw ORM), explicit FOR UPDATE lock, optimistic version CAS, or single-statement atomic / materialized row."
              >
                <Segmented<Guard>
                  label="App guard"
                  value={p.guard}
                  onChange={(v) => set('guard', v)}
                  options={[
                    { value: 'none', label: 'None' },
                    { value: 'forupdate', label: 'FOR UPDATE' },
                    { value: 'version', label: 'Version check' },
                    { value: 'atomic', label: 'Atomic / materialized' },
                  ]}
                />
              </ControlField>
              <ControlField helper="Active rows splitting the traffic; fewer rows raise per-row collisions (K = 1 is a single global hot row).">
                <Slider
                  label="Hot rows K"
                  value={stepIndex(K_STEPS, p.K)}
                  min={0}
                  max={K_STEPS.length - 1}
                  onChange={(i) => set('K', K_STEPS[i])}
                  format={(i) => fmtRate(K_STEPS[i])}
                />
              </ControlField>
            </div>
            <pre className="overflow-x-auto rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-1.5 font-mono text-[11px] leading-snug whitespace-pre-wrap text-zinc-400">
              {TEMPLATES[p.workload]}
            </pre>

            <details className="group">
              <summary className="cursor-pointer text-xs text-zinc-500 select-none hover:text-zinc-200">
                Advanced (engine quirks, read-to-write window, retries, MVCC horizon)
              </summary>
              <div className="mt-2 space-y-3 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2.5">
                <Group label="Engine & transaction shape">
                  <ControlField
                    wide
                    helper="Switches real defaults and mechanics: Postgres (RC/SSI), MySQL InnoDB (RR/gap locks/2PL), Oracle (SERIALIZABLE = SI), CockroachDB (SSI)."
                  >
                    <Segmented<Engine>
                      label="Engine"
                      value={p.engine}
                      onChange={setEngine}
                      options={(Object.keys(ENGINE_LABEL) as Engine[]).map((e) => ({ value: e, label: ENGINE_LABEL[e] }))}
                    />
                  </ControlField>
                  <ControlField helper="Elapsed time between SELECT and UPDATE inside one txn; holding a txn open across an HTTP or LLM call jumps T to 5,000 ms.">
                    <Slider
                      label="Read-to-write window T"
                      value={stepIndex(T_STEPS, p.T)}
                      min={0}
                      max={T_STEPS.length - 1}
                      onChange={(i) => set('T', T_STEPS[i])}
                      format={(i) => (T_STEPS[i] === 5000 ? '5,000 ms (across an LLM / HTTP call)' : `${T_STEPS[i]} ms`)}
                    />
                  </ControlField>
                  <ControlField helper="Max whole-transaction retries after a 40001 abort or deadlock; rescues callers up to the point where retries saturate DB CPU.">
                    <Slider
                      label="Max retries R"
                      value={stepIndex(R_STEPS, p.R)}
                      min={0}
                      max={R_STEPS.length - 1}
                      onChange={(i) => set('R', R_STEPS[i])}
                      format={(i) => String(R_STEPS[i])}
                    />
                  </ControlField>
                  <ControlField helper="Share of overlapping requests sitting right on the boundary (e.g., 2 doctors left or 9 of 10 projects) where skew breaks the invariant.">
                    <Slider
                      label="Share of requests at the invariant edge f"
                      value={stepIndex(F_STEPS, p.f)}
                      min={0}
                      max={F_STEPS.length - 1}
                      onChange={(i) => set('f', F_STEPS[i])}
                      format={(i) => `${F_STEPS[i]}%`}
                      disabled={p.workload === 'counter'}
                      disabledText="n/a (counter)"
                    />
                  </ControlField>
                  <ControlField helper="When off in Postgres SSI, sequential scans take a relation-level SIREAD lock so every concurrent writer conflicts (effective K = 1).">
                    {p.engine === 'postgres' && shownLevel === 'ssi' ? (
                      <Toggle label="Index on predicate column" checked={p.predIndex} onChange={(v) => set('predIndex', v)} />
                    ) : (
                      <NotApplicable label="Index on predicate column" text="n/a (not SSI)" />
                    )}
                  </ControlField>
                </Group>
                <Group label="Capacity">
                  <ControlField helper="Max total executions/s the primary can process (commits plus aborted retries combined) before saturating.">
                    <Slider
                      label="DB capacity C"
                      value={stepIndex(C_STEPS, p.C)}
                      min={0}
                      max={C_STEPS.length - 1}
                      onChange={(i) => set('C', C_STEPS[i])}
                      format={(i) => `${fmtRate(C_STEPS[i])} exec/s`}
                    />
                  </ControlField>
                  <ControlField
                    wide
                    helper="Time a deadlocked transaction sits blocked before the engine detects the cycle and aborts a victim (immediate in InnoDB, 1 s in Postgres)."
                  >
                    <Segmented<Detect>
                      label="Deadlock detection delay"
                      value={p.detect}
                      onChange={(v) => set('detect', v)}
                      options={[
                        { value: 'immediate', label: 'Immediate (InnoDB)' },
                        { value: '1s', label: '1 s (Postgres deadlock_timeout)' },
                      ]}
                    />
                  </ControlField>
                </Group>
                <Group label="MVCC horizon">
                  <ControlField
                    wide
                    helper="Age of the oldest open snapshot (long report or forgotten idle-in-transaction session) blocking vacuum/purge from cleaning dead versions."
                  >
                    <Segmented<Horizon>
                      label="Long-running snapshot H"
                      value={p.horizon}
                      onChange={(v) => set('horizon', v)}
                      options={(Object.keys(HORIZON_LABEL) as Horizon[]).map((h) => ({ value: h, label: HORIZON_LABEL[h] }))}
                    />
                  </ControlField>
                  <ControlField helper="Average tuple size in bytes; multiplies accumulated dead versions into table bloat GB.">
                    <Slider
                      label="Row size"
                      value={stepIndex(ROW_STEPS, p.rowBytes)}
                      min={0}
                      max={ROW_STEPS.length - 1}
                      onChange={(i) => set('rowBytes', ROW_STEPS[i])}
                      format={(i) => `${ROW_STEPS[i]} B`}
                    />
                  </ControlField>
                  <ControlField helper="Starting Postgres transaction-ID age (in millions); at ~2,144M writes halt until vacuum freezes old XIDs.">
                    <Slider
                      label="XID age at start"
                      value={stepIndex(XID_STEPS, p.xidStartM)}
                      min={0}
                      max={XID_STEPS.length - 1}
                      onChange={(i) => set('xidStartM', XID_STEPS[i])}
                      format={(i) => `${XID_STEPS[i]}M`}
                      disabled={p.engine !== 'postgres'}
                      disabledText="n/a (Postgres only)"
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
// Panel (spec §2.7): live readouts + two-transaction timeline + anomalies/aborts vs load

const SKY = '#38bdf8';
const EMERALD = '#34d399';
const AMBER = '#fbbf24';
const ROSE = '#fb7185';
const GRID = '#27272a';
const AXIS = '#52525b';
const TOOLTIP = { background: '#09090b', border: '1px solid #27272a', fontSize: 11 };

const STEP_CLASS: Record<StepTone, string> = {
  sky: 'border-sky-500/40 bg-sky-500/10 text-sky-200',
  amber: 'border-amber-500/40 bg-amber-500/10 text-amber-200',
  rose: 'border-rose-500/50 bg-rose-500/10 text-rose-200',
  emerald: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200',
};

function Panel({ m, s }: { m: Model; s: CanvasSimState }) {
  const p = m.params;
  const tl = useMemo(() => timeline(m), [m]);
  const data = useMemo(() => sweep(p, s), [p, s]);

  const hasLockCeil = m.lockCeil < K_CONST.NO_CEIL / 2;
  const hasOptCeil = m.optCeil < K_CONST.NO_CEIL / 2;
  const activeCeil = Math.min(m.lockCeil, m.optCeil, p.C);
  const activeCeilLabel =
    hasLockCeil && m.lockCeil <= m.optCeil && m.lockCeil <= p.C
      ? `Lock ceiling (${fmtRate(m.lockCeil)}/s)`
      : hasOptCeil && m.optCeil <= p.C
        ? `Optimistic window ceiling (${fmtRate(m.optCeil)}/s)`
        : `DB capacity C (${fmtRate(p.C)}/s)`;
  const showCeilLine = Number.isFinite(activeCeil) && activeCeil >= 0.05 && activeCeil <= 20_000;

  const overlapSub =
    m.pc < 0.01
      ? 'Rare overlap across rows at this traffic and T'
      : m.pc < 0.2
        ? `~1 in ${Math.max(1, Math.round(1 / Math.max(m.pc, 1e-6)))} txns overlaps another on the same key`
        : 'Heavy hot-row collision: most attempts overlap an in-flight txn';

  const ampSub =
    m.amp <= 1.05
      ? 'No retry amplification — each request executes once'
      : `Retries multiply DB traffic ×${m.amp.toFixed(1)} (${fmtPct(m.wasted)} wasted work)`;

  const ceilSub =
    hasLockCeil && m.lockCeil <= m.optCeil && m.lockCeil <= p.C
      ? `${fmtRate(p.K)} row(s) ÷ ${m.cell.h} ms lock hold caps commits/s`
      : hasOptCeil && m.optCeil <= p.C
        ? `At most 1 winner per row per ${p.T} ms window (${fmtRate(p.K)} rows)`
        : `Bounded by primary execution capacity (${fmtRate(p.C)} exec/s)`;

  const mvccSub = m.pinned
    ? `${fmtBytesGB(m.bloatGB)} dead bloat · hot read ${fmtMs(m.hotReadMs)}${p.engine === 'postgres' && m.etaDays < 1e6 ? ` · wrap in ${m.etaDays.toFixed(1)} d` : ''}`
    : `Unpinned: vacuum reclaims ~${fmtRate(m.chainL)} versions/row every minute`;

  return (
    <div className="space-y-3">
      <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            className="text-[11px] font-medium text-zinc-400"
            hint="Pairwise Poisson overlap probability p = 1 − e^(−λ·T/K) using effective key count K (drops to 1 if Postgres SSI falls back to a table-wide SIREAD lock)."
          >
            Overlap prob p
          </HintTerm>
          <dd className={cn('mt-0.5 font-mono text-sm font-medium tabular-nums', m.pc > 0.3 ? 'text-rose-300' : m.pc > 0.05 ? 'text-amber-300' : 'text-emerald-300')}>
            {fmtPct(m.pc)}
          </dd>
          <dd className="mt-0.5 text-[10px] leading-snug text-zinc-500">{overlapSub}</dd>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            className="text-[11px] font-medium text-zinc-400"
            hint="Expected DB executions per client request: (1 − r^(R+1)) / (1 − r), capped at 11×. When abort rate r climbs toward 1, retries flood DB CPU without increasing commits."
          >
            Retry amplification
          </HintTerm>
          <dd className={cn('mt-0.5 font-mono text-sm font-medium tabular-nums', m.amp > 2 ? 'text-rose-300' : m.amp > 1.1 ? 'text-amber-300' : 'text-emerald-300')}>
            ×{finite(m.amp, 1).toFixed(2)}
          </dd>
          <dd className="mt-0.5 text-[10px] leading-snug text-zinc-500">{ampSub}</dd>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            className="text-[11px] font-medium text-zinc-400"
            hint="Hard throughput cap from the tightest bottleneck: row-lock serialization (K / hold time h), optimistic one-winner-per-window ceiling (K / T), or total DB capacity C."
          >
            Throughput ceiling
          </HintTerm>
          <dd className={cn('mt-0.5 font-mono text-sm font-medium tabular-nums', m.qps > activeCeil ? 'text-rose-300' : m.qps > activeCeil * 0.7 ? 'text-amber-300' : 'text-sky-300')}>
            {fmtRate(activeCeil)}/s
          </dd>
          <dd className="mt-0.5 text-[10px] leading-snug text-zinc-500">{ceilSub}</dd>
        </div>

        <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
          <HintTerm
            as="dt"
            className="text-[11px] font-medium text-zinc-400"
            hint="Average dead row versions accumulated per hot row behind the oldest open MVCC snapshot. Readers must traverse dead versions until vacuum/purge can advance."
          >
            MVCC dead chain
          </HintTerm>
          <dd className={cn('mt-0.5 font-mono text-sm font-medium tabular-nums', m.hotReadMs > 10 || m.shutdown ? 'text-rose-300' : m.pinned ? 'text-amber-300' : 'text-emerald-300')}>
            {fmtRate(m.chainL)} / row
          </dd>
          <dd className="mt-0.5 text-[10px] leading-snug text-zinc-500">{mvccSub}</dd>
        </div>
      </dl>

      <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
        <p className="text-[11px] font-medium text-zinc-300">Two concurrent transactions</p>
        <p className="mb-2 text-[10px] text-zinc-500">{tl.caption}</p>
        <div className="space-y-1.5">
          {tl.lanes.map((lane) => (
            <div key={lane.name} className="flex items-stretch gap-2">
              <span className="w-6 pt-1.5 font-mono text-[11px] text-zinc-500">{lane.name}</span>
              <div className="grid flex-1 grid-cols-4 gap-1.5">
                {lane.steps.map((st, i) =>
                  st.text ? (
                    <div key={i} className={cn('rounded border px-2 py-1.5 text-[11px] leading-snug', STEP_CLASS[st.tone])}>
                      {st.text}
                    </div>
                  ) : (
                    <div key={i} />
                  ),
                )}
              </div>
            </div>
          ))}
        </div>
        <p className="mt-1.5 text-[10px] text-zinc-600">sky: read / write · amber: wait · rose: anomaly or abort · emerald: commit</p>
      </div>

      <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
        <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <p className="text-[11px] font-medium text-zinc-300">Anomalies, aborts and commits vs offered load</p>
            <p className="text-[10px] text-zinc-500">
              log axes, y floor 0.01 · sky vertical line at{' '}
              <span className="font-mono tabular-nums text-sky-300">{fmtRate(m.qps)} txn/s</span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
            <span className="rounded border border-zinc-800 bg-zinc-900/70 px-1.5 py-0.5 font-mono tabular-nums text-zinc-300">
              Active cap: {activeCeilLabel}
            </span>
            {hasLockCeil && (
              <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono tabular-nums text-amber-300">
                Lock max {fmtRate(m.lockCeil)}/s
              </span>
            )}
            {hasOptCeil && (
              <span className="rounded border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 font-mono tabular-nums text-rose-300">
                Window max {fmtRate(m.optCeil)}/s
              </span>
            )}
          </div>
        </div>
        <div className="h-48">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 6, right: 8, bottom: 0, left: -4 }}>
              <CartesianGrid stroke={GRID} vertical={false} />
              <XAxis dataKey="qps" scale="log" type="number" domain={[10, 20000]} ticks={[10, 100, 1000, 10000]} stroke={AXIS} fontSize={10} tickFormatter={(v: number) => fmtRate(v)} />
              <YAxis scale="log" domain={[0.01, 'auto']} allowDataOverflow stroke={AXIS} fontSize={10} tickFormatter={(v: number) => fmtRate(v)} />
              <Tooltip
                contentStyle={TOOLTIP}
                labelFormatter={(v) => `${fmtRate(Number(v))} txn/s offered`}
                formatter={(v, name) => [`${fmtRate(Number(v))}/s`, String(name)]}
              />
              <Legend wrapperStyle={{ fontSize: 10 }} />
              <ReferenceLine x={Math.max(10, Math.min(20000, m.qps))} stroke={SKY} strokeDasharray="4 3" />
              {showCeilLine && (
                <ReferenceLine
                  y={activeCeil}
                  stroke={AMBER}
                  strokeDasharray="3 3"
                  ifOverflow="hidden"
                  label={{ value: `cap ${fmtRate(activeCeil)}/s`, position: 'insideTopRight', fill: AMBER, fontSize: 9 }}
                />
              )}
              <Line dataKey="anomalies" name="Anomalies/s" stroke={ROSE} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <Line dataKey="aborts" name="Aborts/s" stroke={AMBER} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <Line dataKey="committed" name="Committed/s" stroke={EMERALD} dot={false} strokeWidth={1.5} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
        <p className="mt-1 text-[10px] text-zinc-500">
          When offered load crosses the dashed ceiling, green <span className="text-emerald-300">Committed/s</span> flattens
          while amber <span className="text-amber-300">Aborts/s</span> (or red <span className="text-rose-300">Anomalies/s</span>{' '}
          under weak defaults) climbs steeply.
        </p>
      </div>

      <p className="text-[11px] leading-relaxed text-zinc-500">
        Indicative; verify against current docs. Conflict probability p = 1 − e^(−λ·T/K) with 3 fixed-point iterations for
        retry amplification (capped at {K_CONST.AMP_CAP}×). Row-lock hold for an atomic statement {K_CONST.STMT_MS} ms; dead-version
        visit {K_CONST.VISIT_US} µs; waits cap at {K_CONST.WAIT_CAP_MS / 1000} s. Each commit is one dead version and one XID.
      </p>
    </div>
  );
}
