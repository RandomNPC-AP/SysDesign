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
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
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
              <Segmented<Level>
                label="Isolation level"
                value={shownLevel}
                onChange={(v) => set('level', v)}
                options={levelOptions}
              />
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
              <Slider
                label="Hot rows K"
                value={stepIndex(K_STEPS, p.K)}
                min={0}
                max={K_STEPS.length - 1}
                onChange={(i) => set('K', K_STEPS[i])}
                format={(i) => fmtRate(K_STEPS[i])}
              />
            </div>
            <pre className="overflow-x-auto rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-1.5 font-mono text-[11px] leading-snug whitespace-pre-wrap text-zinc-400">
              {TEMPLATES[p.workload]}
            </pre>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-2 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
                <Group label="Engine & transaction shape">
                  <Segmented<Engine>
                    label="Engine"
                    value={p.engine}
                    onChange={setEngine}
                    options={(Object.keys(ENGINE_LABEL) as Engine[]).map((e) => ({ value: e, label: ENGINE_LABEL[e] }))}
                  />
                  <Slider
                    label="Read-to-write window T"
                    value={stepIndex(T_STEPS, p.T)}
                    min={0}
                    max={T_STEPS.length - 1}
                    onChange={(i) => set('T', T_STEPS[i])}
                    format={(i) => (T_STEPS[i] === 5000 ? '5,000 ms (across an LLM / HTTP call)' : `${T_STEPS[i]} ms`)}
                  />
                  <Slider
                    label="Max retries R"
                    value={stepIndex(R_STEPS, p.R)}
                    min={0}
                    max={R_STEPS.length - 1}
                    onChange={(i) => set('R', R_STEPS[i])}
                    format={(i) => String(R_STEPS[i])}
                  />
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
                  {p.engine === 'postgres' && shownLevel === 'ssi' ? (
                    <Toggle label="Index on predicate column" checked={p.predIndex} onChange={(v) => set('predIndex', v)} />
                  ) : (
                    <NotApplicable label="Index on predicate column" text="n/a (not SSI)" />
                  )}
                </Group>
                <Group label="Capacity">
                  <Slider
                    label="DB capacity C"
                    value={stepIndex(C_STEPS, p.C)}
                    min={0}
                    max={C_STEPS.length - 1}
                    onChange={(i) => set('C', C_STEPS[i])}
                    format={(i) => `${fmtRate(C_STEPS[i])} exec/s`}
                  />
                  <Segmented<Detect>
                    label="Deadlock detection delay"
                    value={p.detect}
                    onChange={(v) => set('detect', v)}
                    options={[
                      { value: 'immediate', label: 'Immediate (InnoDB)' },
                      { value: '1s', label: '1 s (Postgres deadlock_timeout)' },
                    ]}
                  />
                </Group>
                <Group label="MVCC horizon">
                  <Segmented<Horizon>
                    label="Long-running snapshot H"
                    value={p.horizon}
                    onChange={(v) => set('horizon', v)}
                    options={(Object.keys(HORIZON_LABEL) as Horizon[]).map((h) => ({ value: h, label: HORIZON_LABEL[h] }))}
                  />
                  <Slider
                    label="Row size"
                    value={stepIndex(ROW_STEPS, p.rowBytes)}
                    min={0}
                    max={ROW_STEPS.length - 1}
                    onChange={(i) => set('rowBytes', ROW_STEPS[i])}
                    format={(i) => `${ROW_STEPS[i]} B`}
                  />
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
// Panel (spec §2.7): two-transaction timeline + anomalies/aborts vs load

const SKY = '#38bdf8';
const EMERALD = '#34d399';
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

  return (
    <div className="space-y-3">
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
        <p className="text-[11px] font-medium text-zinc-300">Anomalies, aborts and commits vs offered load</p>
        <p className="mb-1 text-[10px] text-zinc-500">log axes, y floor 0.01 · current parameters · sky line at {fmtRate(m.qps)} txn/s</p>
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
              <Line dataKey="anomalies" name="Anomalies/s" stroke={ROSE} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <Line dataKey="aborts" name="Aborts/s" stroke="#fbbf24" dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <Line dataKey="committed" name="Committed/s" stroke={EMERALD} dot={false} strokeWidth={1.5} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>

      <p className="text-[11px] leading-relaxed text-zinc-500">
        Indicative; verify against current docs. Conflict probability p = 1 − e^(−λ·T/K) with 3 fixed-point iterations for
        retry amplification (capped at {K_CONST.AMP_CAP}×). Row-lock hold for an atomic statement {K_CONST.STMT_MS} ms; dead-version
        visit {K_CONST.VISIT_US} µs; waits cap at {K_CONST.WAIT_CAP_MS / 1000} s. Each commit is one dead version and one XID.
      </p>
    </div>
  );
}
