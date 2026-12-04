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
import { Segmented, SelectInput, Slider, Toggle } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import {
  BUF_STEPS,
  CONV_STEPS,
  C_STEPS,
  DEFAULT_PARAMS,
  GROUPS,
  HOT_STEPS,
  INITIAL_CANVAS,
  K,
  LEASE_STEPS,
  L_STEPS,
  N_STEPS,
  PRESETS,
  QPS_CONTROL,
  STALL_STEPS,
  STRATEGY_LABEL,
  SWEEP_STEPS,
  TTL_STEPS,
  T_STEPS,
  W_STEPS,
  edgesFor,
  fmtRate,
  makeModel,
  nodesFor,
  strip,
  sweep,
  toResult,
  type Expiry,
  type FailurePreset,
  type Model,
  type PartnerMode,
  type Selection,
  type SimParams,
  type Strategy,
} from './sim';

const CONTROLS = { qps: { ...QPS_CONTROL, unit: 'buyers/s' }, nodeFailure: true };
const EDGES = edgesFor();

const stepIndex = (steps: readonly number[], v: number) => {
  const i = steps.indexOf(v);
  return i >= 0 ? i : 0;
};

const TEMPLATES: Record<Strategy, string> = {
  check: "SELECT status FROM seats WHERE id = :s  →  if open  →  INSERT INTO bookings (event_id, seat_id, …)",
  version: "UPDATE seats SET status = 'held', hold_id = :h, version = version + 1 WHERE id = :s AND version = :v   →  0 rows = taken",
  forupdate:
    "pick: SELECT … WHERE id = :s FOR UPDATE   |   best: SELECT … WHERE event_id = :e AND status = 'open' ORDER BY rank LIMIT 1 FOR UPDATE  →  UPDATE … SET status = 'held'",
  skip: "best: … ORDER BY rank LIMIT 1 FOR UPDATE SKIP LOCKED   |   pick: behaves like NOWAIT on the chosen seat (instant 'taken')",
  redis: 'SET seat:{id} {hold_id} NX PX {lease}  →  DB write  →  DEL (compare-and-delete)',
  writer: 'enqueue {event_id, buyer, seat|best} to one ordered partition per event; one consumer applies commands sequentially and replies asynchronously',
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
        title="On-Sale Lab"
        description={
          <>
            Fans and bots hit an optional edge waiting room; admitted buyers call the reserve API, which uses one
            concurrency strategy against a single inventory primary in one region. One seat per hold; arrivals are Poisson
            at the on-sale peak; contention per key uses the M09 overlap model; a “seat taken” result retries another seat
            up to 3 times; every request slower than 3 s is retried once. A closed-form steady-state model, not a seat-by-seat
            simulation. Click the waiting room, Redis lock, database or hold expiry to fail it.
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
              <SelectInput<Strategy>
                label="Concurrency strategy"
                value={p.strategy}
                onChange={(v) => set('strategy', v)}
                options={(Object.keys(STRATEGY_LABEL) as Strategy[]).map((s) => ({ value: s, label: STRATEGY_LABEL[s] }))}
              />
              <Segmented<Selection>
                label="Seat selection"
                value={p.selection}
                onChange={(v) => set('selection', v)}
                options={[
                  { value: 'pick', label: 'Pick your seat' },
                  { value: 'best', label: 'Best available' },
                ]}
              />
              <Toggle label="Waiting room" checked={p.waitingRoom} onChange={(v) => set('waitingRoom', v)} />
              <Slider
                label="Hold TTL"
                value={stepIndex(TTL_STEPS, p.ttlMin)}
                min={0}
                max={TTL_STEPS.length - 1}
                onChange={(i) => set('ttlMin', TTL_STEPS[i])}
                format={(i) => `${TTL_STEPS[i]} min`}
              />
            </div>
            <pre className="overflow-x-auto rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-1.5 font-mono text-[11px] leading-snug whitespace-pre-wrap text-zinc-400">
              {TEMPLATES[p.strategy]}
            </pre>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-2 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
                <Group label="Inventory & demand">
                  <Slider
                    label="Seats N"
                    value={stepIndex(N_STEPS, p.N)}
                    min={0}
                    max={N_STEPS.length - 1}
                    onChange={(i) => set('N', N_STEPS[i])}
                    format={(i) => fmtRate(N_STEPS[i])}
                  />
                  <Slider
                    label="Hot-seat share (pick mode)"
                    value={stepIndex(HOT_STEPS, p.hotPct)}
                    min={0}
                    max={HOT_STEPS.length - 1}
                    onChange={(i) => set('hotPct', HOT_STEPS[i])}
                    format={(i) => `${HOT_STEPS[i]}%`}
                    disabled={p.selection !== 'pick'}
                    disabledText="n/a (best available)"
                  />
                  <Slider
                    label="Conversion c"
                    value={stepIndex(CONV_STEPS, p.convPct)}
                    min={0}
                    max={CONV_STEPS.length - 1}
                    onChange={(i) => set('convPct', CONV_STEPS[i])}
                    format={(i) => `${CONV_STEPS[i]}%`}
                  />
                </Group>
                <Group label="Database & locks">
                  <Slider
                    label="DB capacity C"
                    value={stepIndex(C_STEPS, p.C)}
                    min={0}
                    max={C_STEPS.length - 1}
                    onChange={(i) => set('C', C_STEPS[i])}
                    format={(i) => `${fmtRate(C_STEPS[i])} txn/s`}
                  />
                  <Slider
                    label="Read-to-write window T"
                    value={stepIndex(T_STEPS, p.T)}
                    min={0}
                    max={T_STEPS.length - 1}
                    onChange={(i) => set('T', T_STEPS[i])}
                    format={(i) => `${T_STEPS[i]} ms`}
                  />
                  <Toggle label="Unique (event_id, seat_id)" checked={p.unique} onChange={(v) => set('unique', v)} />
                  <Slider
                    label="Redis lease"
                    value={stepIndex(LEASE_STEPS, p.lease)}
                    min={0}
                    max={LEASE_STEPS.length - 1}
                    onChange={(i) => set('lease', LEASE_STEPS[i])}
                    format={(i) => `${LEASE_STEPS[i]} ms`}
                    disabled={p.strategy !== 'redis'}
                    disabledText="n/a (not Redis)"
                  />
                  <Slider
                    label="Holder stall (slow payment call inside the lock)"
                    value={stepIndex(STALL_STEPS, p.stall)}
                    min={0}
                    max={STALL_STEPS.length - 1}
                    onChange={(i) => set('stall', STALL_STEPS[i])}
                    format={(i) => `${STALL_STEPS[i]} ms`}
                    disabled={p.strategy !== 'redis'}
                    disabledText="n/a (not Redis)"
                  />
                </Group>
                <Group label="API & holds">
                  <Toggle label="Idempotency key on reserve" checked={p.idem} onChange={(v) => set('idem', v)} />
                  <Segmented<Expiry>
                    label="Hold expiry"
                    value={p.expiry}
                    onChange={(v) => set('expiry', v)}
                    options={[
                      { value: 'lazy', label: 'Lazy (expires_at in query)' },
                      { value: 'sweeper', label: 'Sweeper' },
                      { value: 'ttl', label: 'Store TTL (days)' },
                    ]}
                  />
                  <Slider
                    label="Sweep interval"
                    value={stepIndex(SWEEP_STEPS, p.sweepMin)}
                    min={0}
                    max={SWEEP_STEPS.length - 1}
                    onChange={(i) => set('sweepMin', SWEEP_STEPS[i])}
                    format={(i) => `${SWEEP_STEPS[i]} min`}
                    disabled={p.expiry !== 'sweeper'}
                    disabledText={p.expiry === 'lazy' ? 'n/a (lazy)' : 'n/a (store TTL)'}
                  />
                </Group>
                <Group label="Waiting room & channels">
                  <Slider
                    label="Release rate W"
                    value={stepIndex(W_STEPS, p.W)}
                    min={0}
                    max={W_STEPS.length - 1}
                    onChange={(i) => set('W', W_STEPS[i])}
                    format={(i) => `${fmtRate(W_STEPS[i])}/s`}
                    disabled={!p.waitingRoom}
                    disabledText="off"
                  />
                  <Segmented<PartnerMode>
                    label="Partner channel"
                    value={p.partner}
                    onChange={(v) => set('partner', v)}
                    options={[
                      { value: 'none', label: 'None' },
                      { value: 'shared', label: 'Shared pool (synced)' },
                      { value: 'allot', label: 'Fixed allotment' },
                    ]}
                  />
                  <Slider
                    label="Sync lag L"
                    value={stepIndex(L_STEPS, p.L)}
                    min={0}
                    max={L_STEPS.length - 1}
                    onChange={(i) => set('L', L_STEPS[i])}
                    format={(i) => `${L_STEPS[i]} s`}
                    disabled={p.partner !== 'shared'}
                    disabledText="n/a"
                  />
                  <Slider
                    label="Stop-sell buffer"
                    value={stepIndex(BUF_STEPS, p.buffer)}
                    min={0}
                    max={BUF_STEPS.length - 1}
                    onChange={(i) => set('buffer', BUF_STEPS[i])}
                    format={(i) => `${BUF_STEPS[i]} seats`}
                    disabled={p.partner !== 'shared'}
                    disabledText="n/a"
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
// Panel (spec §2.7)

const SKY = '#38bdf8';
const EMERALD = '#34d399';
const AMBER = '#fbbf24';
const ROSE = '#fb7185';
const GRID = '#27272a';
const AXIS = '#52525b';
const TOOLTIP = { background: '#09090b', border: '1px solid #27272a', fontSize: 11 };

function Panel({ m, s }: { m: Model; s: CanvasSimState }) {
  const p = m.params;
  const bar = useMemo(() => strip(m), [m]);
  const data = useMemo(() => sweep(p, s), [p, s]);
  const N = Math.max(p.N, 1);
  const seg = (v: number) => `${(v / N) * 100}%`;

  return (
    <div className="space-y-3">
      <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
        <p className="text-[11px] font-medium text-zinc-300">Inventory at the first sold-out moment</p>
        <p className="mb-2 text-[10px] text-zinc-500">
          {m.dbDown ? 'database down: nothing sells' : `${fmtRate(p.N)} seats · first sold-out after ${m.tFull >= K.TIME_CAP_S ? '>48 h' : `${m.tFull.toFixed(0)} s`}`}
        </p>
        <div className="flex h-5 w-full overflow-hidden rounded border border-zinc-800 bg-zinc-800/40">
          <div style={{ width: seg(bar.paid) }} className="bg-emerald-500/70" title="paid / in checkout" />
          <div style={{ width: seg(bar.dead) }} className="bg-amber-500/70" title="dead holds" />
          <div style={{ width: seg(bar.doubled) }} className="bg-rose-500/80" title="double-sold / oversold" />
        </div>
        <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 font-mono text-[10px] tabular-nums text-zinc-400">
          <span className="text-emerald-300">paid / in checkout {fmtRate(bar.paid)}</span>
          <span className="text-amber-300">dead holds {fmtRate(bar.dead)}</span>
          <span className="text-rose-300">double-sold / oversold {fmtRate(bar.doubled)}</span>
          <span className="text-zinc-500">still open {fmtRate(bar.open)}</span>
        </div>
      </div>

      <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
        <p className="text-[11px] font-medium text-zinc-300">Holds, double bookings and DB load vs arrival rate</p>
        <p className="mb-1 text-[10px] text-zinc-500">log axes, y floor 0.01 · DB util on the right axis, capped at 1,000% · sky line = current rate{p.waitingRoom ? ', amber line = release rate W' : ''}</p>
        <div className="h-48">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 6, right: 4, bottom: 0, left: -4 }}>
              <CartesianGrid stroke={GRID} vertical={false} />
              <XAxis dataKey="qps" scale="log" type="number" domain={[100, 200000]} ticks={[100, 1000, 10000, 100000]} stroke={AXIS} fontSize={10} tickFormatter={(v: number) => fmtRate(v)} />
              <YAxis yAxisId="l" scale="log" domain={[0.01, 'auto']} allowDataOverflow stroke={AXIS} fontSize={10} tickFormatter={(v: number) => fmtRate(v)} />
              <YAxis yAxisId="r" orientation="right" scale="log" domain={[0.01, 1000]} allowDataOverflow stroke={AXIS} fontSize={10} tickFormatter={(v: number) => `${fmtRate(v)}%`} />
              <Tooltip contentStyle={TOOLTIP} labelFormatter={(v) => `${fmtRate(Number(v))} buyers/s`} formatter={(v, name) => [fmtRate(Number(v)), String(name)]} />
              <Legend wrapperStyle={{ fontSize: 10 }} />
              <ReferenceLine yAxisId="l" x={Math.max(100, Math.min(200000, m.qps))} stroke={SKY} strokeDasharray="4 3" />
              {p.waitingRoom && <ReferenceLine yAxisId="l" x={p.W} stroke={AMBER} strokeDasharray="2 3" />}
              <Line yAxisId="l" dataKey="holds" name="Holds/s" stroke={EMERALD} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <Line yAxisId="l" dataKey="doubles" name="Doubles/s" stroke={ROSE} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <Line yAxisId="l" dataKey="dups" name="Duplicate holds/s" stroke={AMBER} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <Line yAxisId="r" dataKey="dbUtil" name="DB util %" stroke={SKY} dot={false} strokeWidth={1} strokeDasharray="3 3" isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>

      <p className="text-[11px] leading-relaxed text-zinc-500">
        Indicative; verify against current docs. Base DB latency {K.BASE_DB_MS} ms; client timeout {K.CLIENT_TIMEOUT_MS / 1000} s with one retry;
        “seat taken” retries R = {K.R}; {K.STALL_SHARE * 100}% of lock holders stall; single writer {K.WRITER_CAP} commands/s; arrival burst
        {' '}{K.BURST_S} s; partner sells {K.PARTNER_SHARE * 100}% of direct paid holds; store-TTL delay 48 h. Amplification capped at {K.AMP_CAP}×.
      </p>
    </div>
  );
}
