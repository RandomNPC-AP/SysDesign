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
import { AlertTriangle, Compass, Zap } from 'lucide-react';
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
  fmtDur,
  fmtMs,
  fmtPct,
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

export interface HintTermProps {
  as?: 'dt' | 'span';
  hint: string;
  className?: string;
  children: ReactNode;
}

export function HintTerm({ as = 'span', hint, className, children }: HintTermProps) {
  const shared = cn(
    'inline-block cursor-help border-b border-dotted border-zinc-500/80 transition-colors hover:border-zinc-300',
    className,
  );
  if (as === 'dt') {
    return (
      <dt title={hint} className={shared}>
        {children}
      </dt>
    );
  }
  return (
    <span title={hint} className={shared}>
      {children}
    </span>
  );
}

function ControlField({ helper, children }: { helper: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-1">
      {children}
      <p className="text-[10px] leading-snug text-zinc-500">{helper}</p>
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

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2.5">
        <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-zinc-100">
          <Compass className="size-3.5 text-sky-400" /> Try this in 60 seconds
        </p>
        <ol className="space-y-1 text-[11px] leading-snug text-zinc-400">
          <li>
            <span className="font-mono text-zinc-500">1. </span>
            <span className="text-zinc-200">Head-row convoy:</span> click{' '}
            <span className="text-amber-300">Best-available behind one row lock</span> (
            <code className="font-mono text-zinc-300">LIMIT 1 FOR UPDATE</code> caps output at{' '}
            <span className="font-mono tabular-nums text-zinc-200">20 holds/s</span>), then switch{' '}
            <span className="text-zinc-200">Concurrency strategy</span> to{' '}
            <code className="font-mono text-emerald-300">FOR UPDATE SKIP LOCKED</code> to watch waits disappear.
          </li>
          <li>
            <span className="font-mono text-zinc-500">2. </span>
            <span className="text-zinc-200">Advisory Redis lock:</span> click{' '}
            <span className="text-amber-300">Redis lock held across the payment call</span> to trigger double bookings on
            holder stalls, then open <span className="text-zinc-200">Advanced</span> and toggle{' '}
            <span className="text-zinc-200">Unique (event_id, seat_id)</span> on—and compare against{' '}
            <span className="text-zinc-200">Version check</span>.
          </li>
          <li>
            <span className="font-mono text-zinc-500">3. </span>
            <span className="text-zinc-200">Stranded dead holds:</span> click{' '}
            <span className="text-amber-300">Hourly hold sweeper</span> to watch abandoned carts strand seats and stretch{' '}
            <span className="font-mono tabular-nums text-zinc-200">99% sold</span> to hours, then switch{' '}
            <span className="text-zinc-200">Hold expiry</span> in <span className="text-zinc-200">Advanced</span> to{' '}
            <span className="text-emerald-300">Lazy</span> to cut expiry delay to zero.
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
          <div className="space-y-2.5">
            <div className="grid gap-x-5 gap-y-2.5 sm:grid-cols-2 lg:grid-cols-4">
              <ControlField helper="How the API claims a seat in Postgres, Redis, or a single-writer queue.">
                <SelectInput<Strategy>
                  label="Concurrency strategy"
                  value={p.strategy}
                  onChange={(v) => set('strategy', v)}
                  options={(Object.keys(STRATEGY_LABEL) as Strategy[]).map((s) => ({ value: s, label: STRATEGY_LABEL[s] }))}
                />
              </ControlField>
              <ControlField helper="Pick: fans click hot front-row seats; Best: everyone asks for the lowest-rank open seat.">
                <Segmented<Selection>
                  label="Seat selection"
                  value={p.selection}
                  onChange={(v) => set('selection', v)}
                  options={[
                    { value: 'pick', label: 'Pick your seat' },
                    { value: 'best', label: 'Best available' },
                  ]}
                />
              </ControlField>
              <ControlField helper="Caps how many buyers/s reach the reserve API (release rate W in Advanced).">
                <Toggle label="Waiting room" checked={p.waitingRoom} onChange={(v) => set('waitingRoom', v)} />
              </ControlField>
              <ControlField helper="Minutes a seat stays reserved during checkout before an unpaid cart expires.">
                <Slider
                  label="Hold TTL"
                  value={stepIndex(TTL_STEPS, p.ttlMin)}
                  min={0}
                  max={TTL_STEPS.length - 1}
                  onChange={(i) => set('ttlMin', TTL_STEPS[i])}
                  format={(i) => `${TTL_STEPS[i]} min`}
                />
              </ControlField>
            </div>
            <pre className="overflow-x-auto rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-1.5 font-mono text-[11px] leading-snug whitespace-pre-wrap text-zinc-400">
              {TEMPLATES[p.strategy]}
            </pre>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-3 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2.5">
                <Group label="Inventory & demand">
                  <ControlField helper="Total seats for sale in this event; smaller N sells out faster.">
                    <Slider
                      label="Seats N"
                      value={stepIndex(N_STEPS, p.N)}
                      min={0}
                      max={N_STEPS.length - 1}
                      onChange={(i) => set('N', N_STEPS[i])}
                      format={(i) => fmtRate(N_STEPS[i])}
                    />
                  </ControlField>
                  <ControlField helper="Percent of seats that attract almost all clicks in pick mode (lower = hotter contention).">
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
                  </ControlField>
                  <ControlField helper="Percent of holds that finish payment; the rest (1 − c) become abandoned dead holds.">
                    <Slider
                      label="Conversion c"
                      value={stepIndex(CONV_STEPS, p.convPct)}
                      min={0}
                      max={CONV_STEPS.length - 1}
                      onChange={(i) => set('convPct', CONV_STEPS[i])}
                      format={(i) => `${CONV_STEPS[i]}%`}
                    />
                  </ControlField>
                </Group>
                <Group label="Database & locks">
                  <ControlField helper="Sustained reserve transactions/s the inventory primary can commit before saturating.">
                    <Slider
                      label="DB capacity C"
                      value={stepIndex(C_STEPS, p.C)}
                      min={0}
                      max={C_STEPS.length - 1}
                      onChange={(i) => set('C', C_STEPS[i])}
                      format={(i) => `${fmtRate(C_STEPS[i])} txn/s`}
                    />
                  </ControlField>
                  <ControlField helper="Time from reading availability to committing the hold; longer T widens race and lock-hold windows.">
                    <Slider
                      label="Read-to-write window T"
                      value={stepIndex(T_STEPS, p.T)}
                      min={0}
                      max={T_STEPS.length - 1}
                      onChange={(i) => set('T', T_STEPS[i])}
                      format={(i) => `${T_STEPS[i]} ms`}
                    />
                  </ControlField>
                  <ControlField helper="DB-enforced unique constraint on (event_id, seat_id); last line of defense against double sales.">
                    <Toggle label="Unique (event_id, seat_id)" checked={p.unique} onChange={(v) => set('unique', v)} />
                  </ControlField>
                  <ControlField helper="Redis PX expiry; once this clock expires, another buyer can acquire the same seat's lock.">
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
                  </ControlField>
                  <ControlField helper="How long 1% of lock holders stall (GC pause or slow payment call); overruns lease if stall > lease.">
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
                  </ControlField>
                </Group>
                <Group label="API & holds">
                  <ControlField helper="Replays the original hold when a client retries after a 3 s timeout instead of grabbing a second seat.">
                    <Toggle label="Idempotency key on reserve" checked={p.idem} onChange={(v) => set('idem', v)} />
                  </ControlField>
                  <ControlField helper="How expired holds return: instant query check (lazy), periodic cron (sweeper), or store TTL (days).">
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
                  </ControlField>
                  <ControlField helper="Minutes between cron sweeper runs; adds half this interval on average to every dead hold.">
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
                  </ControlField>
                </Group>
                <Group label="Waiting room & channels">
                  <ControlField helper="Buyers/s let through the waiting room; size from u × C ÷ attempts so DB stays under 100%.">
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
                  </ControlField>
                  <ControlField helper="Whether an OTA sells from a synced shared pool (risks oversell) or a fenced 10% fixed allotment.">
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
                  </ControlField>
                  <ControlField helper="Seconds stale the partner's inventory snapshot is; oversell ≈ partner sales rate × lag − buffer.">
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
                  </ControlField>
                  <ControlField helper="Seats held back from partner channels near sell-out to absorb stale-sync oversells.">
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
      <div className="grid gap-x-5 gap-y-2.5 sm:grid-cols-2 lg:grid-cols-3">{children}</div>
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

  const ceilings: { label: string; tone: 'bad' | 'warn' | 'info' }[] = [];
  if (m.dbDown) {
    ceilings.push({ label: 'Inventory DB failed: hold rate clamped to 0/s', tone: 'bad' });
  } else {
    if (m.rho >= 1) {
      ceilings.push({
        label: `DB ceiling hit: ${fmtRate(m.attempts)}/s offered vs ${fmtRate(p.C)}/s C (${m.rho * 100 >= 1000 ? 'right axis capped at 1,000%' : fmtPct(m.rho)})`,
        tone: 'bad',
      });
    }
    if (m.waitCapped) {
      ceilings.push({
        label: `Row-lock ceiling hit: lock wait p99 capped at >5 s (max ${fmtRate(m.lockCeil)} holds/s)`,
        tone: 'bad',
      });
    }
    if (p.strategy === 'writer' && m.rhoW > 1) {
      ceilings.push({
        label: `Single-writer ceiling hit: ${K.WRITER_CAP} cmd/s max (${fmtDur(m.writerLagS)} pending backlog)`,
        tone: 'warn',
      });
    }
    if (p.waitingRoom && !m.roomFailed && m.qps > p.W) {
      ceilings.push({
        label: `Waiting room clamping ${fmtRate(m.qps)}/s arrivals → ${fmtRate(p.W)}/s release ceiling`,
        tone: 'info',
      });
    }
  }

  return (
    <div className="space-y-3">
      <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2.5">
        <p className="text-[11px] font-medium text-zinc-300">Inventory at the first sold-out moment</p>
        <p className="mb-2 text-[10px] text-zinc-500">
          {m.dbDown
            ? 'database down: nothing sells'
            : `${fmtRate(p.N)} seats · first sold-out after ${m.tFull >= K.TIME_CAP_S ? '>48 h' : `${m.tFull.toFixed(0)} s`} · 99% actually sold in ${fmtDur(m.t99)}`}
        </p>
        <div className="flex h-5 w-full overflow-hidden rounded border border-zinc-800 bg-zinc-800/40">
          <div style={{ width: seg(bar.paid) }} className="bg-emerald-500/70" title="paid / in checkout" />
          <div style={{ width: seg(bar.dead) }} className="bg-amber-500/70" title="dead holds" />
          <div style={{ width: seg(bar.doubled) }} className="bg-rose-500/80" title="double-sold / oversold" />
        </div>
        <dl className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded border border-zinc-800/80 bg-zinc-900/40 px-2.5 py-1.5">
            <HintTerm
              as="dt"
              hint="Seats held by buyers who will complete checkout: min(hold rate × conversion c × min(TTL, first sold-out), N)."
              className="text-[10px] font-medium text-emerald-300"
            >
              Paid / in checkout
            </HintTerm>
            <dd className="mt-0.5 font-mono text-xs tabular-nums text-zinc-100">{fmtRate(bar.paid)}</dd>
            <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">Converting buyers currently holding or paid.</p>
          </div>
          <div className="rounded border border-zinc-800/80 bg-zinc-900/40 px-2.5 py-1.5">
            <HintTerm
              as="dt"
              hint="Seats stranded in abandoned carts or duplicate ghost holds when fans first see 'sold out': dead rate × min(TTL + expiry delay, tFull)."
              className="text-[10px] font-medium text-amber-300"
            >
              Dead holds
            </HintTerm>
            <dd className="mt-0.5 font-mono text-xs tabular-nums text-zinc-100">
              {fmtRate(bar.dead)} <span className="text-[10px] text-zinc-500">({fmtPct(bar.dead / N)})</span>
            </dd>
            <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
              Unpaid carts trapped for {fmtDur(m.resS)} before returning.
            </p>
          </div>
          <div className="rounded border border-zinc-800/80 bg-zinc-900/40 px-2.5 py-1.5">
            <HintTerm
              as="dt"
              hint="Units sold twice before sell-out via missing DB constraint, Redis lease overrun, or stale partner-channel inventory sync."
              className="text-[10px] font-medium text-rose-300"
            >
              Double-sold / oversold
            </HintTerm>
            <dd className="mt-0.5 font-mono text-xs tabular-nums text-zinc-100">{fmtRate(bar.doubled)}</dd>
            <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
              {bar.doubled > 0 ? 'Requires manual walks or refunds at the gate.' : 'Zero conflicts slipped past the guard.'}
            </p>
          </div>
          <div className="rounded border border-zinc-800/80 bg-zinc-900/40 px-2.5 py-1.5">
            <HintTerm
              as="dt"
              hint="Seats neither held nor double-sold in this snapshot (appears only when DB/lock is down or hold rate is too slow to finish inside 48 h)."
              className="text-[10px] font-medium text-zinc-400"
            >
              Still open
            </HintTerm>
            <dd className="mt-0.5 font-mono text-xs tabular-nums text-zinc-100">{fmtRate(bar.open)}</dd>
            <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">Unclaimed seats remaining in the pool.</p>
          </div>
        </dl>
      </div>

      <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-[11px] font-medium text-zinc-300">Holds, double bookings and DB load vs arrival rate</p>
          <span className="font-mono text-[10px] tabular-nums text-zinc-500">
            Ceilings: DB 100% = {fmtRate(p.C)} txn/s · chart util cap 1,000% · lock p99 cap &gt;5 s
          </span>
        </div>
        <p className="mb-1.5 text-[10px] text-zinc-500">
          Log axes (y floor 0.01) · right axis = DB util % (rose dashed line = 100% saturation) · sky vertical = current rate
          {p.waitingRoom ? ', amber vertical = waiting-room release W' : ''}
        </p>

        {ceilings.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {ceilings.map((c) => (
              <span
                key={c.label}
                className={cn(
                  'inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[10px] tabular-nums',
                  c.tone === 'bad'
                    ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                    : c.tone === 'warn'
                      ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                      : 'border-sky-500/40 bg-sky-500/10 text-sky-300',
                )}
              >
                <AlertTriangle className="size-3.5 shrink-0 opacity-70" />
                {c.label}
              </span>
            ))}
          </div>
        )}

        <div className="h-48">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 6, right: 4, bottom: 0, left: -4 }}>
              <CartesianGrid stroke={GRID} vertical={false} />
              <XAxis dataKey="qps" scale="log" type="number" domain={[100, 200000]} ticks={[100, 1000, 10000, 100000]} stroke={AXIS} fontSize={10} tickFormatter={(v: number) => fmtRate(v)} />
              <YAxis yAxisId="l" scale="log" domain={[0.01, 'auto']} allowDataOverflow stroke={AXIS} fontSize={10} tickFormatter={(v: number) => fmtRate(v)} />
              <YAxis yAxisId="r" orientation="right" scale="log" domain={[0.01, 1000]} allowDataOverflow stroke={AXIS} fontSize={10} tickFormatter={(v: number) => `${fmtRate(v)}%`} />
              <Tooltip contentStyle={TOOLTIP} labelFormatter={(v) => `${fmtRate(Number(v))} buyers/s`} formatter={(v, name) => [fmtRate(Number(v)), String(name)]} />
              <Legend wrapperStyle={{ fontSize: 10 }} />
              <ReferenceLine yAxisId="r" y={100} stroke={ROSE} strokeDasharray="3 3" strokeOpacity={0.55} />
              <ReferenceLine yAxisId="l" x={Math.max(100, Math.min(200000, m.qps))} stroke={SKY} strokeDasharray="4 3" />
              {p.waitingRoom && <ReferenceLine yAxisId="l" x={p.W} stroke={AMBER} strokeDasharray="2 3" />}
              <Line yAxisId="l" dataKey="holds" name="Holds/s" stroke={EMERALD} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <Line yAxisId="l" dataKey="doubles" name="Doubles/s" stroke={ROSE} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <Line yAxisId="l" dataKey="dups" name="Duplicate holds/s" stroke={AMBER} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <Line yAxisId="r" dataKey="dbUtil" name="DB util %" stroke={SKY} dot={false} strokeWidth={1} strokeDasharray="3 3" isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>

        <dl className="mt-2.5 grid gap-2 border-t border-zinc-800/80 pt-2 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <HintTerm
              as="dt"
              hint="Total DB attempts per admitted buyer after seat-taken retries (up to R=3) and 3 s timeout retries. Multiplies load on the primary."
              className="text-[10px] text-zinc-400"
            >
              Retry amplification
            </HintTerm>
            <dd className="mt-0.5 font-mono text-xs tabular-nums text-zinc-100">×{m.amp.toFixed(2)}</dd>
            <p className="text-[10px] leading-snug text-zinc-500">
              {fmtRate(m.attempts)}/s DB txns from {fmtRate(m.lambdaIn)}/s admitted.
            </p>
          </div>
          <div>
            <HintTerm
              as="dt"
              hint="Contended seat rows receiving the bulk of traffic: N × hotPct in pick mode, 1 row for LIMIT 1 FOR UPDATE best-available, or all N rows for SKIP LOCKED."
              className="text-[10px] text-zinc-400"
            >
              Contended key pool (K)
            </HintTerm>
            <dd className="mt-0.5 font-mono text-xs tabular-nums text-zinc-100">{fmtRate(m.Kkeys)} rows</dd>
            <p className="text-[10px] leading-snug text-zinc-500">
              {m.m.toFixed(2)} attempts per seat per {p.T} ms window.
            </p>
          </div>
          <div>
            <HintTerm
              as="dt"
              hint="Effective time an abandoned hold blocks a seat before becoming claimable again: Hold TTL + expiry delay (0 for lazy, sweep/2 for cron, 48 h for store TTL)."
              className="text-[10px] text-zinc-400"
            >
              Dead-hold residence
            </HintTerm>
            <dd className="mt-0.5 font-mono text-xs tabular-nums text-zinc-100">{fmtDur(m.resS)}</dd>
            <p className="text-[10px] leading-snug text-zinc-500">
              TTL {p.ttlMin} min + {fmtDur(m.delayS)} expiry lag ({m.waves.toFixed(1)} waves to 99%).
            </p>
          </div>
          <div>
            <HintTerm
              as="dt"
              hint="Average row-lock wait p99 under FOR UPDATE (capped at >5 s), pending delay for single-writer queue, or base DB latency when lock-free."
              className="text-[10px] text-zinc-400"
            >
              Write-path wait
            </HintTerm>
            <dd className="mt-0.5 font-mono text-xs tabular-nums text-zinc-100">
              {p.strategy === 'writer'
                ? `${fmtDur(m.writerLagS)} pending`
                : p.strategy === 'forupdate'
                  ? fmtMs(m.waitP99, m.waitCapped)
                  : fmtMs(m.dbLatMs)}
            </dd>
            <p className="text-[10px] leading-snug text-zinc-500">
              {p.strategy === 'forupdate'
                ? `Lock ceiling ${fmtRate(m.lockCeil)} holds/s.`
                : p.strategy === 'writer'
                  ? `Single-writer cap ${K.WRITER_CAP} cmd/s.`
                  : 'No row-lock convoy.'}
            </p>
          </div>
        </dl>
      </div>

      <p className="text-[11px] leading-relaxed text-zinc-500">
        Indicative; verify against current docs. Base DB latency {K.BASE_DB_MS} ms; client timeout {K.CLIENT_TIMEOUT_MS / 1000} s with one retry;
        “seat taken” retries R = {K.R}; {K.STALL_SHARE * 100}% of lock holders stall; single writer {K.WRITER_CAP} commands/s; arrival burst
        {' '}{K.BURST_S} s; partner sells {K.PARTNER_SHARE * 100}% of direct paid holds; store-TTL delay 48 h. Amplification capped at {K.AMP_CAP}×.
      </p>
    </div>
  );
}
