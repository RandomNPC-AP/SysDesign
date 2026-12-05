import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { CartesianGrid, ComposedChart, Legend, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Zap } from 'lucide-react';
import { ArchitectureCanvas, type CanvasSimState } from '@/components/lab';
import { Segmented, Slider, Toggle } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import {
  BLOOM_STEPS,
  BUDGET_STEPS,
  CACHE_STEPS,
  CKPT_STEPS,
  COMMIT_LABEL,
  D_STEPS,
  DEFAULT_PARAMS,
  DEVICES,
  ENGINE_LABEL,
  FF_STEPS,
  GROUPS,
  HOT_STEPS,
  INITIAL_CANVAS,
  K,
  K_STEPS,
  MEM_STEPS,
  PRESETS,
  QPS_CONTROL,
  READ_STEPS,
  SCANLEN_STEPS,
  TAU_STEPS,
  T_STEPS,
  VALUE_STEPS,
  WAL_STEPS,
  chartSeries,
  edgesFor,
  fmtN,
  fmtX,
  makeRunner,
  nodesFor,
  toResult,
  triad,
  type Commit,
  type DelStyle,
  type DeviceId,
  type Engine,
  type FailurePreset,
  type Params,
  type ReadType,
  type Run,
  type Trig,
  type WalGb,
} from './sim';

const CONTROLS = { qps: { ...QPS_CONTROL, unit: 'ops/s' }, nodeFailure: true };
const EDGES = edgesFor();

const stepIndex = (steps: readonly number[], v: number) => {
  const i = steps.indexOf(v);
  return i >= 0 ? i : 0;
};

function StepSlider({
  label,
  value,
  steps,
  onChange,
  format,
  disabled,
  disabledText,
}: {
  label: string;
  value: number;
  steps: readonly number[];
  onChange: (v: number) => void;
  format: (v: number) => string;
  disabled?: boolean;
  disabledText?: string;
}) {
  return (
    <Slider
      label={label}
      value={stepIndex(steps, value)}
      min={0}
      max={steps.length - 1}
      onChange={(i) => onChange(steps[i])}
      format={(i) => format(steps[i])}
      disabled={disabled}
      disabledText={disabledText}
    />
  );
}

export function Simulator() {
  const [params, setParams] = useState<Params>(DEFAULT_PARAMS);
  const [canvas, setCanvas] = useState<CanvasSimState>(INITIAL_CANVAS);
  const [activePreset, setActivePreset] = useState<string | null>(null);

  const set = <Key extends keyof Params>(key: Key, value: Params[Key]) => {
    setParams((p) => ({ ...p, [key]: value }));
    setActivePreset(null);
  };

  const applyPreset = (preset: FailurePreset) => {
    setParams({ ...DEFAULT_PARAMS, ...preset.params });
    setCanvas(preset.state);
    setActivePreset(preset.id);
  };

  const runner = useMemo(() => makeRunner(params), [params]);
  const simulate = useCallback((s: CanvasSimState) => toResult(runner(s)), [runner]);
  const current = runner(canvas);
  const nodes = useMemo(() => nodesFor(current), [current]);
  const panel = useCallback((s: CanvasSimState) => <Panel r={runner(s)} params={params} state={s} />, [runner, params]);

  const p = params;
  const active = PRESETS.find((pr) => pr.id === activePreset);
  const bt = p.engine === 'btree';
  const lsm = !bt;
  const NA_BT = 'n/a (B-tree)';
  const NA_LSM = 'n/a (LSM)';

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
                activePreset === pr.id ? 'border-amber-500/60 bg-amber-500/10' : 'border-zinc-800 bg-zinc-900/40 hover:border-zinc-600',
              )}
            >
              <span className="block text-xs font-medium text-zinc-100">{pr.label}</span>
              <span className="mt-0.5 block text-[11px] leading-snug text-zinc-500">{pr.blurb}</span>
            </button>
          ))}
        </div>
        {active && <p className="mt-2 text-[11px] leading-snug text-amber-300/90">{active.incident}</p>}
        {active?.id === 'fsync' && (
          <p className="mt-1 text-[11px] leading-snug text-zinc-500">
            Framed as a home-grown append log: Postgres itself group-commits concurrent transactions, so the engine node stands for a custom log here.
          </p>
        )}
      </div>

      <ArchitectureCanvas
        title="Storage Engine Lab"
        description={
          <>
            One node, no replication. Keys are uniform over a hot set; LSM levels are sized by ratio T from a 256 MB L1 base; compaction debt grows linearly when demand
            exceeds the budget; B-tree updates are uniform over the hot set’s pages. The model reports the state after a fixed 15-minute horizon at the current load (the
            chart shows 0–20 min). Every constant (fsync latency, device bandwidth, memtable size, trigger defaults, replay rate, per-entry visit cost) is indicative; verify
            against current docs. In B-tree mode the same nodes are relabelled: memtable → buffer pool, L0 → checkpointer, L1…Ln → heap + indexes, compaction workers →
            autovacuum / page cleaner. Failing Compaction workers pauses compaction (or stalls the background writer); failing the SSD takes the node down.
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
              <Segmented<Engine>
                label="Engine"
                value={p.engine}
                onChange={(v) => set('engine', v)}
                options={(Object.keys(ENGINE_LABEL) as Engine[]).map((e) => ({ value: e, label: ENGINE_LABEL[e] }))}
              />
              <StepSlider label="Read share" value={p.readPct} steps={READ_STEPS} onChange={(v) => set('readPct', v)} format={(v) => `${v}%`} />
              <StepSlider
                label={bt ? 'Checkpoint / bgwriter budget' : 'Compaction I/O budget'}
                value={p.budget}
                steps={BUDGET_STEPS}
                onChange={(v) => set('budget', v)}
                format={(v) => `${v} MB/s`}
              />
              <Segmented<Commit>
                label="Commit durability"
                value={p.commit}
                onChange={(v) => set('commit', v)}
                options={(Object.keys(COMMIT_LABEL) as Commit[]).map((c) => ({ value: c, label: COMMIT_LABEL[c] }))}
              />
            </div>

            <details className="group">
              <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-200">Advanced</summary>
              <div className="mt-2 space-y-2 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
                <Group label="Data & workload">
                  <StepSlider label="Value / row size" value={p.valueB} steps={VALUE_STEPS} onChange={(v) => set('valueB', v)} format={(v) => `${v} B`} />
                  <StepSlider label="Dataset size D" value={p.Dgb} steps={D_STEPS} onChange={(v) => set('Dgb', v)} format={(v) => `${fmtN(v)} GB`} />
                  <Segmented<ReadType>
                    label="Read type"
                    value={p.readType}
                    onChange={(v) => set('readType', v)}
                    options={[
                      { value: 'point', label: 'Point lookups' },
                      { value: 'scan', label: 'Range scans' },
                    ]}
                  />
                  <StepSlider label="Scan length (live rows)" value={p.scanLen} steps={SCANLEN_STEPS} onChange={(v) => set('scanLen', v)} format={(v) => String(v)} disabled={p.readType !== 'scan'} disabledText="n/a (point)" />
                  <StepSlider label="Deleted share in scanned ranges τ" value={p.tau} steps={TAU_STEPS} onChange={(v) => set('tau', v)} format={(v) => `${v}%`} disabled={p.readType !== 'scan'} disabledText="n/a (point)" />
                  {lsm ? (
                    <Segmented<DelStyle>
                      label="Delete style"
                      value={p.delStyle}
                      onChange={(v) => set('delStyle', v)}
                      options={[
                        { value: 'point', label: 'Point tombstones' },
                        { value: 'range', label: 'Range tombstone' },
                      ]}
                    />
                  ) : (
                    <NotApplicable label="Delete style" text={NA_BT} />
                  )}
                  <StepSlider
                    label="Hot set (share of data receiving writes)"
                    value={p.hotPct}
                    steps={HOT_STEPS}
                    onChange={(v) => set('hotPct', v)}
                    format={(v) => `${v}%`}
                    disabled={lsm}
                    disabledText={NA_LSM}
                  />
                </Group>
                <Group label="LSM engine">
                  <StepSlider label="Size ratio T" value={p.T} steps={T_STEPS} onChange={(v) => set('T', v)} format={(v) => String(v)} disabled={bt} disabledText={NA_BT} />
                  <StepSlider label="Bloom bits/key" value={p.bloom} steps={BLOOM_STEPS} onChange={(v) => set('bloom', v)} format={(v) => (v === 0 ? 'off' : String(v))} disabled={bt} disabledText={NA_BT} />
                  <StepSlider label="Memtable size" value={p.memMB} steps={MEM_STEPS} onChange={(v) => set('memMB', v)} format={(v) => `${v} MB`} disabled={bt} disabledText={NA_BT} />
                  {lsm ? (
                    <Segmented<Trig>
                      label="L0 slowdown / stop triggers (unverified defaults)"
                      value={p.trig}
                      onChange={(v) => set('trig', v)}
                      options={[
                        { value: '20/36', label: '20 / 36' },
                        { value: '40/72', label: '40 / 72' },
                        { value: 'off', label: '1000 / 1000 (disabled)' },
                      ]}
                    />
                  ) : (
                    <NotApplicable label="L0 triggers" text={NA_BT} />
                  )}
                  <StepSlider label="Block cache / buffer pool (% of data)" value={p.cachePct} steps={CACHE_STEPS} onChange={(v) => set('cachePct', v)} format={(v) => `${v}%`} />
                </Group>
                <Group label="B-tree, WAL & device">
                  <StepSlider label="Secondary indexes k" value={p.k} steps={K_STEPS} onChange={(v) => set('k', v)} format={(v) => String(v)} disabled={lsm} disabledText={NA_LSM} />
                  {bt ? (
                    <Toggle label="Updates change an indexed column" checked={p.idxChanged} onChange={(v) => set('idxChanged', v)} />
                  ) : (
                    <NotApplicable label="Indexed column changes" text={NA_LSM} />
                  )}
                  <StepSlider label="Fill factor" value={p.ff} steps={FF_STEPS} onChange={(v) => set('ff', v)} format={(v) => `${v}%`} disabled={lsm} disabledText={NA_LSM} />
                  {bt ? (
                    <Segmented<string>
                      label="checkpoint_timeout (PG default 5 min, verified)"
                      value={String(p.ckptS)}
                      onChange={(v) => set('ckptS', Number(v))}
                      options={CKPT_STEPS.map((s) => ({ value: String(s), label: `${s / 60} min` }))}
                    />
                  ) : (
                    <NotApplicable label="checkpoint_timeout" text={NA_LSM} />
                  )}
                  {bt ? (
                    <Segmented<string>
                      label="max_wal_size (PG default 1 GB, verified; 16 GB here is a managed-service-style value, unverified)"
                      value={String(p.maxWal)}
                      onChange={(v) => set('maxWal', Number(v) as WalGb)}
                      options={WAL_STEPS.map((s) => ({ value: String(s), label: `${s} GB` }))}
                    />
                  ) : (
                    <NotApplicable label="max_wal_size" text={NA_LSM} />
                  )}
                  {bt ? <Toggle label="full_page_writes (default on, verified)" checked={p.fpw} onChange={(v) => set('fpw', v)} /> : <NotApplicable label="full_page_writes" text={NA_LSM} />}
                  <Segmented<DeviceId>
                    label="Device (indicative)"
                    value={p.device}
                    onChange={(v) => set('device', v)}
                    options={(Object.keys(DEVICES) as DeviceId[]).map((d) => ({ value: d, label: DEVICES[d].label }))}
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
// Panel (spec §2.7)

const SKY = '#38bdf8';
const AMBER = '#fbbf24';
const ROSE = '#fb7185';
const GRID = '#27272a';
const AXIS = '#52525b';
const TOOLTIP = { background: '#09090b', border: '1px solid #27272a', fontSize: 11 };

const ENGINE_SHORT: Record<Engine, string> = { leveled: 'leveled', tiered: 'tiered', btree: 'B-tree' };

function logPos(v: number, min: number, max: number) {
  const x = (Math.log10(Math.max(v, min)) - Math.log10(min)) / (Math.log10(max) - Math.log10(min));
  return Math.min(1, Math.max(0, x)) * 100;
}

function TriadBar({ label, values, current, min, max, fmt, tone }: { label: string; values: Record<Engine, number>; current: Engine; min: number; max: number; fmt: (v: number) => string; tone: string }) {
  return (
    <div className="grid grid-cols-[7rem_1fr_6rem] items-center gap-2 text-[11px]">
      <span className="text-zinc-400">{label}</span>
      <div className="relative h-3 rounded-sm bg-zinc-800/60">
        <div className={cn('absolute inset-y-0 left-0 rounded-sm', tone)} style={{ width: `${logPos(values[current], min, max)}%` }} />
        {(Object.keys(values) as Engine[])
          .filter((e) => e !== current)
          .map((e) => (
            <div key={e} className="absolute -top-0.5 h-4 w-px bg-zinc-400/70" style={{ left: `${logPos(values[e], min, max)}%` }} title={`${ENGINE_SHORT[e]}: ${fmt(values[e])}`} />
          ))}
      </div>
      <span className="text-right font-mono text-zinc-200 tabular-nums">{fmt(values[current])}</span>
    </div>
  );
}

function Panel({ r, params, state }: { r: Run; params: Params; state: CanvasSimState }) {
  const data = useMemo(() => chartSeries(r), [r]);
  const tri = useMemo(() => triad(params, state), [params, state]);
  const byEngine = (k: 'read' | 'write' | 'space') => ({ leveled: tri[0][k], tiered: tri[1][k], btree: tri[2][k] }) as Record<Engine, number>;
  const bt = r.isBtree;
  const tone = (t: 'ok' | 'warn' | 'bad') => (t === 'ok' ? 'bg-emerald-500/70' : t === 'warn' ? 'bg-amber-500/70' : 'bg-rose-500/70');
  const wTone = r.WA < 15 ? 'ok' : r.WA < 50 ? 'warn' : 'bad';
  const rTone = r.readAmp < 2 ? 'ok' : r.readAmp < 10 ? 'warn' : 'bad';
  const sTone = r.space < 1.3 ? 'ok' : r.space < 2 ? 'warn' : 'bad';

  return (
    <div className="space-y-3">
      <div className="space-y-1.5 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
        <p className="text-[11px] font-medium text-zinc-300">Amplification triad (log scales)</p>
        <p className="text-[10px] text-zinc-500">Bar = current engine; ticks = the other two engines under the same parameters.</p>
        <TriadBar label="Read (I/O)" values={byEngine('read')} current={params.engine} min={0.5} max={1000} fmt={(v) => v.toFixed(2)} tone={tone(rTone)} />
        <TriadBar label="Write (×)" values={byEngine('write')} current={params.engine} min={1} max={K.WA_CAP} fmt={fmtX} tone={tone(wTone)} />
        <TriadBar label="Space (×)" values={byEngine('space')} current={params.engine} min={1} max={4} fmt={(v) => `${v.toFixed(2)}×`} tone={tone(sTone)} />
      </div>

      <div className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2">
        <p className="text-[11px] font-medium text-zinc-300">{bt ? 'WAL since last checkpoint' : 'Compaction debt over time'}</p>
        <p className="mb-1 text-[10px] text-zinc-500">
          {bt
            ? `Sawtooth with period C = ${r.C.toFixed(0)} s; dashed line = max_wal_size.`
            : 'sky L0 files (left axis) · amber admitted writes/s (right axis) · dashed lines = slowdown (amber) and stop (rose) triggers.'}
        </p>
        <div className="h-52">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data} margin={{ top: 6, right: 8, bottom: 0, left: -4 }}>
              <CartesianGrid stroke={GRID} vertical={false} />
              <XAxis dataKey="t" type="number" domain={[0, K.CHART_S]} ticks={[0, 300, 600, 900, 1200]} stroke={AXIS} fontSize={10} tickFormatter={(v: number) => `${v / 60} min`} />
              {bt ? (
                <>
                  <YAxis stroke={AXIS} fontSize={10} tickFormatter={(v: number) => `${v.toFixed(1)} GB`} domain={[0, (max: number) => Math.max(max, params.maxWal * 1.05)]} />
                  <ReferenceLine y={params.maxWal} stroke={ROSE} strokeDasharray="4 3" />
                  <Line dataKey="wal" name="WAL since checkpoint (GB)" stroke={SKY} dot={false} strokeWidth={1.5} isAnimationActive={false} />
                </>
              ) : (
                <>
                  <YAxis yAxisId="l" stroke={AXIS} fontSize={10} domain={[0, (max: number) => Math.max(max, r.stopTrig * 1.05)]} />
                  <YAxis yAxisId="r" orientation="right" stroke={AXIS} fontSize={10} tickFormatter={(v: number) => fmtN(v)} />
                  <ReferenceLine yAxisId="l" y={r.slowTrig} stroke={AMBER} strokeDasharray="4 3" />
                  <ReferenceLine yAxisId="l" y={r.stopTrig} stroke={ROSE} strokeDasharray="4 3" />
                  <Line yAxisId="l" dataKey="l0" name="L0 files" stroke={SKY} dot={false} strokeWidth={1.5} isAnimationActive={false} />
                  <Line yAxisId="r" dataKey="adm" name="Admitted writes/s" stroke={AMBER} dot={false} strokeWidth={1.5} isAnimationActive={false} />
                </>
              )}
              <Tooltip contentStyle={TOOLTIP} labelFormatter={(v) => `t = ${(Number(v) / 60).toFixed(1)} min`} />
              <Legend wrapperStyle={{ fontSize: 10 }} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}
