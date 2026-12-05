import type {
  CanvasEdge,
  CanvasGroup,
  CanvasMetric,
  CanvasNode,
  CanvasSimState,
  EdgeStatus,
  MetricTone,
  NodeHealth,
  NodeStatus,
  SimulationResult,
} from '@/components/lab';

// ===========================================================================
// Storage Engine Lab: a closed-form steady-state + linear-debt model evaluated at a fixed 15-minute horizon
// (spec §2.5). Deterministic, no randomness. Every constant is indicative.

export type Engine = 'leveled' | 'tiered' | 'btree';
export type Commit = 'percommit' | 'group' | 'async' | 'nofsync';
export type ReadType = 'point' | 'scan';
export type DelStyle = 'point' | 'range';
export type Trig = '20/36' | '40/72' | 'off';
export type DeviceId = 'nvme' | 'prov' | 'base';
export type WalGb = 1 | 4 | 16 | 64 | 256;

export interface Params {
  engine: Engine;
  readPct: number;
  budget: number;
  commit: Commit;
  valueB: number;
  Dgb: number;
  readType: ReadType;
  scanLen: number;
  tau: number; // percent
  delStyle: DelStyle;
  hotPct: number; // percent
  T: number;
  bloom: number;
  memMB: number;
  trig: Trig;
  cachePct: number; // percent
  k: number;
  idxChanged: boolean;
  ff: number; // percent
  ckptS: number;
  maxWal: WalGb;
  fpw: boolean;
  device: DeviceId;
}

export const DEFAULT_PARAMS: Params = {
  engine: 'leveled',
  readPct: 20,
  budget: 300,
  commit: 'group',
  valueB: 400,
  Dgb: 500,
  readType: 'point',
  scanLen: 100,
  tau: 0,
  delStyle: 'point',
  hotPct: 10,
  T: 10,
  bloom: 10,
  memMB: 64,
  trig: '20/36',
  cachePct: 5,
  k: 3,
  idxChanged: false,
  ff: 100,
  ckptS: 300,
  maxWal: 16,
  fpw: true,
  device: 'nvme',
};

export const QPS_CONTROL = { min: 100, max: 200_000, step: 100, initial: 20_000 };
export const INITIAL_CANVAS: CanvasSimState = { qps: 20_000, failedNodeIds: [], partitioned: false };

export const READ_STEPS = [0, 10, 20, 50, 80, 95, 100] as const;
export const BUDGET_STEPS = [25, 50, 100, 150, 300, 600, 1000] as const;
export const VALUE_STEPS = [50, 100, 200, 400, 1000, 4000] as const;
export const D_STEPS = [50, 200, 500, 2000, 8000] as const;
export const SCANLEN_STEPS = [10, 50, 100, 1000] as const;
export const TAU_STEPS = [0, 50, 90, 99, 99.9, 99.99, 99.999] as const;
export const HOT_STEPS = [1, 10, 50, 100] as const;
export const T_STEPS = [4, 8, 10, 16] as const;
export const BLOOM_STEPS = [0, 5, 10, 16] as const;
export const MEM_STEPS = [16, 64, 256] as const;
export const CACHE_STEPS = [1, 5, 10, 30] as const;
export const K_STEPS = [0, 1, 3, 8, 12] as const;
export const FF_STEPS = [70, 90, 100] as const;
export const CKPT_STEPS = [60, 300, 900, 1800] as const;
export const WAL_STEPS = [1, 4, 16, 64, 256] as const;

export const K = {
  KEY_B: 24,
  L1_BASE_MB: 256,
  L0_COMPACT_TRG: 4,
  PAGE_B: 8192,
  IDX_ENTRY_B: 32,
  HEAP_OVH_B: 50,
  IDX_WAL_B: 64,
  VISIT_US: 2,
  SEEK_MS: 0.1,
  REPLAY_MBPS: 200,
  CORES: 16,
  HORIZON_S: 900,
  CHART_S: 1200,
  WAIT_CAP_MS: 5000,
  DRIVE_TB: 3.84,
  ASYNC_WINDOW_S: 0.6,
  NOFSYNC_WINDOW_S: 30,
  RUNS_CAP: 1000,
  ENTRIES_CAP: 1e7,
  WA_CAP: 5000,
  UTIL_CAP: 10,
};

export interface DeviceSpec {
  label: string;
  bw: number;
  iops: number;
  fsyncMs: number;
  seekFactor: number;
}
export const DEVICES: Record<DeviceId, DeviceSpec> = {
  nvme: { label: 'Local NVMe', bw: 2000, iops: 400_000, fsyncMs: 0.05, seekFactor: 1 },
  prov: { label: 'Provisioned network SSD', bw: 1000, iops: 64_000, fsyncMs: 0.5, seekFactor: 5 },
  base: { label: 'Baseline network SSD', bw: 125, iops: 3000, fsyncMs: 1.0, seekFactor: 5 },
};

export const ENGINE_LABEL: Record<Engine, string> = { leveled: 'LSM · leveled', tiered: 'LSM · tiered', btree: 'B-tree (Postgres heap)' };
export const COMMIT_LABEL: Record<Commit, string> = {
  percommit: 'fsync per commit',
  group: 'group commit',
  async: 'async (200 ms)',
  nofsync: 'no fsync',
};

export const finite = (x: number, fb = 0): number => (Number.isFinite(x) ? x : fb);
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const g = (x: number) => Math.max(x, 1e-6);

export function fmtN(n: number): string {
  const v = Math.max(0, finite(n));
  if (v >= 1e9) return '>1B';
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e4) return `${(v / 1e3).toFixed(1)}k`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(2)}k`;
  if (v >= 100) return v.toFixed(0);
  if (v >= 10) return v.toFixed(1);
  if (v === 0) return '0';
  return v.toFixed(2);
}
export function fmtMBps(n: number): string {
  const v = Math.max(0, finite(n));
  if (v >= 1e5) return `${(v / 1e3).toFixed(0)} GB/s`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(2)} GB/s`;
  if (v >= 100) return `${v.toFixed(0)} MB/s`;
  if (v >= 10) return `${v.toFixed(1)} MB/s`;
  return `${v.toFixed(2)} MB/s`;
}
export function fmtMs(ms: number): string {
  const v = Math.max(0, finite(ms));
  if (v >= K.WAIT_CAP_MS) return '>5 s (saturated)';
  if (v >= 1000) return `${(v / 1000).toFixed(1)} s`;
  if (v >= 100) return `${v.toFixed(0)} ms`;
  if (v >= 1) return `${v.toFixed(1)} ms`;
  return `${v.toFixed(2)} ms`;
}
export function fmtDur(s: number): string {
  if (s >= 1e8) return 'never';
  const v = Math.max(0, finite(s));
  if (v >= 3600) return '>1 h';
  if (v >= 120) return `${(v / 60).toFixed(1)} min`;
  return `${v.toFixed(0)} s`;
}
export function fmtX(x: number): string {
  const v = Math.max(0, finite(x));
  if (v >= K.WA_CAP) return `>${K.WA_CAP}×`;
  if (v >= 100) return `${v.toFixed(0)}×`;
  return `${v.toFixed(v < 10 ? 2 : 1)}×`;
}

// ---------------------------------------------------------------------------
// The model

export type LsmState = 'ok' | 'slowdown' | 'stopped';

export interface Run {
  p: Params;
  qps: number;
  ssdDown: boolean;
  bgDown: boolean;
  dev: DeviceSpec;
  isBtree: boolean;
  isTiered: boolean;
  writes: number;
  reads: number;
  e: number;
  ingest: number;
  budget: number;
  // LSM
  L: number;
  WA: number;
  need: number;
  cover: number;
  flushPerS: number;
  l0Growth: number;
  slowTrig: number;
  stopTrig: number;
  l0: number;
  tSlow: number;
  tStop: number;
  sustainable: number;
  state: LsmState;
  admitted: number;
  runs: number;
  fpr: number;
  pointIO: number;
  trigOff: boolean;
  debtGB: number;
  // B-tree
  hot: boolean;
  Ph: number;
  Pi: number;
  dirty: number;
  ckptMBps: number;
  fpiMBps: number;
  recMBps: number;
  walMBps: number;
  C: number;
  walForced: boolean;
  ckptBehind: boolean;
  recoveryS: number;
  deadIdx: number;
  walGB: number;
  // shared
  space: number;
  visited: number;
  scanMs: number;
  scanMsRaw: number;
  scanCores: number;
  cpuSat: boolean;
  devWrite: number;
  wearMBps: number;
  readIops: number;
  devUtil: number;
  fsyncCeil: number;
  commitCeilHit: boolean;
  baseLat: number;
  p99Write: number;
  lossWindow: number;
  corruptRisk: boolean;
  dwpd: number;
  readAmp: number;
}

export function run(p: Params, st: CanvasSimState): Run {
  const dev = DEVICES[p.device];
  const ssdDown = st.failedNodeIds.includes('ssd');
  const bgDown = st.failedNodeIds.includes('bg');
  const isBtree = p.engine === 'btree';
  const leveled = p.engine === 'leveled';
  const qps = Math.max(0, finite(st.qps));
  const writes = qps * (1 - p.readPct / 100);
  const reads = qps * (p.readPct / 100);
  const e = p.valueB + K.KEY_B;
  const ingest = (writes * e) / 1e6;
  const DMB = p.Dgb * 1000;
  const budget = bgDown ? 0 : Math.min(p.budget, dev.bw);
  const cache = p.cachePct / 100;
  const ff = p.ff / 100;
  const hotF = p.hotPct / 100;

  // ---- LSM ----
  const T = p.T;
  const L = clamp(Math.ceil(Math.log(Math.max(DMB / K.L1_BASE_MB, 1)) / Math.log(T)) + 1, 1, 10);
  let WA = 0;
  let need = 0;
  let cover = 1;
  let flushPerS = 0;
  let l0Growth = 0;
  const trigOff = p.trig === 'off';
  const slowTrig = p.trig === '20/36' ? 20 : p.trig === '40/72' ? 40 : 1000;
  const stopTrig = p.trig === '20/36' ? 36 : p.trig === '40/72' ? 72 : 1000;
  let l0 = 0;
  let tSlow = 1e9;
  let tStop = 1e9;
  let sustainable = writes;
  let state: LsmState = 'ok';
  let admitted = writes;
  let runs = 1;
  let fpr = 1;
  let pointIO = 1 - cache;
  let space = 1;
  let debtGB = 0;

  // ---- B-tree ----
  let hot = false;
  let Ph = 0;
  let Pi = 0;
  let dirty = 0;
  let ckptMBps = 0;
  let fpiMBps = 0;
  let recMBps = 0;
  let walMBps = 0;
  let C = p.ckptS;
  let walForced = false;
  let ckptBehind = false;
  let recoveryS = 0;
  let deadIdx = 0;
  let walGB = 0;

  if (!isBtree) {
    WA = leveled ? 2 + (L * (T + 1)) / 2 : 2 + L;
    space = leveled ? 1 + 1 / T : 2.0;
    need = ingest * (WA - 2);
    cover = need > 0 ? Math.min(1, budget / need) : 1;
    flushPerS = ingest / p.memMB;
    l0Growth = flushPerS * (1 - cover);
    l0 = Math.min(K.L0_COMPACT_TRG + l0Growth * K.HORIZON_S, stopTrig);
    tSlow = l0Growth > 0 ? (slowTrig - K.L0_COMPACT_TRG) / l0Growth : 1e9;
    tStop = l0Growth > 0 ? (stopTrig - K.L0_COMPACT_TRG) / l0Growth : 1e9;
    sustainable = writes * cover;
    state = trigOff ? 'ok' : l0 >= stopTrig ? 'stopped' : l0 >= slowTrig ? 'slowdown' : 'ok';
    admitted = state === 'ok' ? writes : sustainable;
    runs = Math.min(leveled ? l0 + L : l0 + (L * T) / 2, K.RUNS_CAP);
    fpr = p.bloom === 0 ? 1 : Math.pow(0.6185, p.bloom);
    pointIO = (1 + (runs - 1) * fpr) * (1 - cache);
    // GB of compaction needed to drain the L0 backlog (indicative: each L0 file is a memtable flushed, rewritten WA-2 times)
    debtGB = (Math.max(0, l0 - K.L0_COMPACT_TRG) * p.memMB * (WA - 2)) / 1000;
  } else {
    const rows = (DMB * 1e6) / p.valueB;
    Ph = (hotF * DMB * 1e6) / (K.PAGE_B * ff);
    Pi = (hotF * rows * K.IDX_ENTRY_B) / K.PAGE_B;
    hot = !p.idxChanged && p.ff < 100;
    const heapTouch = hot ? 1 : 2;
    const idxTouch = hot ? 0 : p.k;
    const dirtyAt = (c: number) =>
      Ph * (1 - Math.exp(-(heapTouch * writes * c) / g(Ph))) + (idxTouch > 0 ? idxTouch * Pi * (1 - Math.exp(-(writes * c) / g(Pi))) : 0);
    const ckptAt = (c: number) => (dirtyAt(c) * K.PAGE_B) / 1e6 / g(c);
    recMBps = (writes * (p.valueB + K.HEAP_OVH_B + idxTouch * K.IDX_WAL_B)) / 1e6;
    const walAt = (c: number) => recMBps + (p.fpw ? ckptAt(c) : 0);
    let c = p.ckptS;
    for (let i = 0; i < 3; i++) c = clamp(Math.min(p.ckptS, (p.maxWal * 1000) / Math.max(walAt(c), 1e-6)), 1, p.ckptS);
    C = c;
    walForced = C < p.ckptS - 1e-9;
    dirty = dirtyAt(C);
    ckptMBps = ckptAt(C);
    fpiMBps = p.fpw ? ckptMBps : 0;
    walMBps = recMBps + fpiMBps;
    WA = ingest > 0 ? Math.min((ckptMBps + walMBps) / ingest, K.WA_CAP) : 0;
    need = ckptMBps;
    ckptBehind = writes > 0 && need > budget;
    recoveryS = (walMBps * C) / K.REPLAY_MBPS;
    walGB = (walMBps * C) / 1000;
    deadIdx = idxTouch * writes;
    pointIO = 1 - cache;
    space = (1 / ff) * (hot ? 1.0 : 1.2);
    cover = need > 0 ? Math.min(1, budget / need) : 1;
    l0 = 0;
    runs = 1;
    admitted = writes;
    sustainable = writes;
  }

  // ---- scans / tombstones ----
  const tauF = p.tau / 100;
  let visited: number;
  let scanMsRaw: number;
  if (!isBtree) {
    const tauEff = p.delStyle === 'range' ? 0 : tauF;
    visited = Math.min(p.scanLen / Math.max(1 - tauEff, 1e-6), K.ENTRIES_CAP) + (p.delStyle === 'range' ? runs : 0);
    scanMsRaw = (visited * K.VISIT_US) / 1000 + runs * K.SEEK_MS * dev.seekFactor;
  } else {
    visited = Math.min(p.scanLen / Math.max(1 - tauF * 0.1, 1e-6), K.ENTRIES_CAP);
    scanMsRaw = (visited * K.VISIT_US) / 1000 + K.SEEK_MS * dev.seekFactor;
  }
  const scanMs = Math.min(scanMsRaw, K.WAIT_CAP_MS);
  const scanCores = p.readType === 'scan' ? (reads * scanMsRaw) / 1000 : 0;
  const cpuSat = scanCores > K.CORES;

  // ---- device, commit, loss, wear ----
  const devWrite = isBtree ? walMBps + ckptMBps : ingest + ingest + Math.min(need, budget) * 2;
  const wearMBps = isBtree ? walMBps + ckptMBps : ingest + ingest + Math.min(need, budget);
  const readIops = p.readType === 'point' ? reads * pointIO : reads * runs * (1 - cache);
  const devUtil = clamp(devWrite / dev.bw + readIops / dev.iops, 0, K.UTIL_CAP);
  const fsyncCeil = p.commit === 'percommit' ? 1000 / dev.fsyncMs : 1e9;
  const commitCeilHit = writes > fsyncCeil;
  const baseLat = { percommit: dev.fsyncMs, group: 2 * dev.fsyncMs, async: 0.05, nofsync: 0.02 }[p.commit];
  const rho = Math.min(devUtil, 0.999);
  const penalty = state === 'slowdown' || ckptBehind ? 50 : 0;
  const p99Write =
    state === 'stopped' || commitCeilHit ? K.WAIT_CAP_MS : Math.min(baseLat * (1 + (4.6 * rho) / (1 - rho)) + penalty, K.WAIT_CAP_MS);
  const lossWindow = { percommit: 0, group: 0, async: K.ASYNC_WINDOW_S * writes, nofsync: K.NOFSYNC_WINDOW_S * writes }[p.commit];
  const corruptRisk = p.commit === 'nofsync';
  const dwpd = (wearMBps * 86400) / (K.DRIVE_TB * 1e6);

  const readAmp = p.readType === 'point' ? pointIO : Math.max(1, runs);

  return {
    p, qps, ssdDown, bgDown, dev, isBtree, isTiered: p.engine === 'tiered',
    writes, reads, e, ingest, budget,
    L, WA, need, cover, flushPerS, l0Growth, slowTrig, stopTrig, l0, tSlow, tStop, sustainable, state, admitted, runs, fpr, pointIO, trigOff, debtGB,
    hot, Ph, Pi, dirty, ckptMBps, fpiMBps, recMBps, walMBps, C, walForced, ckptBehind, recoveryS, deadIdx, walGB,
    space, visited, scanMs, scanMsRaw, scanCores, cpuSat, devWrite, wearMBps, readIops, devUtil, fsyncCeil, commitCeilHit, baseLat, p99Write, lossWindow, corruptRisk, dwpd, readAmp,
  };
}

/** Read / write / space amplification of the three engines under the same params (amplification triad). */
export interface Triad {
  engine: Engine;
  read: number;
  write: number;
  space: number;
}
export function triad(p: Params, st: CanvasSimState): Triad[] {
  return (['leveled', 'tiered', 'btree'] as Engine[]).map((engine) => {
    const r = run({ ...p, engine }, st);
    return { engine, read: finite(r.readAmp), write: finite(r.WA), space: finite(r.space) };
  });
}

// ---------------------------------------------------------------------------
// Chart series (spec §2.7)

export interface ChartPoint {
  t: number;
  l0?: number;
  adm?: number;
  wal?: number;
}
export function chartSeries(r: Run): ChartPoint[] {
  const out: ChartPoint[] = [];
  if (!r.isBtree) {
    for (let t = 0; t <= K.CHART_S; t += 20) {
      const l0 = Math.min(K.L0_COMPACT_TRG + r.l0Growth * t, r.stopTrig);
      const adm = !r.trigOff && t >= r.tSlow ? r.sustainable : r.writes;
      out.push({ t, l0: finite(l0), adm: finite(adm) });
    }
  } else {
    for (let t = 0; t <= K.CHART_S; t += 5) {
      const ph = r.C > 0 ? t % r.C : 0;
      out.push({ t, wal: finite((ph * r.walMBps) / 1000) });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Events (spec §2.8)

export function eventsOf(r: Run): string[] {
  const p = r.p;
  const ev: string[] = [];
  if (r.ssdDown) {
    ev.push('The SSD is lost: every read and write on this node fails. Nothing here replicates the data (replication is out of scope for this chapter).');
    return ev;
  }
  if (r.bgDown) {
    ev.push(
      r.isBtree
        ? 'The background writer and page cleaner are stalled: dirty pages are only flushed by checkpoints and by backends evicting them, so write latency rises.'
        : 'Compaction is paused: nothing drains L0, so debt grows at the full flush rate and the engine will stall writes.',
    );
  }
  if (!r.isBtree) {
    if (r.need > r.budget && r.writes > 0) {
      ev.push(
        `Compaction needs ${fmtMBps(r.need)} (${fmtMBps(r.ingest)} ingest × (WA ${r.WA.toFixed(1)} − 2)) but the budget is ${fmtMBps(r.budget)}. L0 grows by ${(r.l0Growth * 60).toFixed(1)} files/min: slowdown after ${fmtDur(r.tSlow)}, stop after ${fmtDur(r.tStop)}. The budget sustains only ${fmtN(r.sustainable)} writes/s.`,
      );
    }
    if (r.state === 'stopped') {
      ev.push(`L0 reached ${r.stopTrig} files: the engine stops accepting writes until compaction catches up. Writes now arrive in bursts between stalls; p99 is unbounded.`);
    } else if (r.state === 'slowdown') {
      ev.push(`L0 reached the slowdown trigger (${r.slowTrig} files): writes are being delayed to give compaction room.`);
    }
    if (r.trigOff && r.need > r.budget && r.writes > 0) {
      ev.push(
        `Stalls are disabled, so debt turns into read amplification: ${r.runs.toFixed(0)} sorted runs per read, ${r.pointIO.toFixed(1)} I/O per lookup. Recovering needs ${r.debtGB.toFixed(0)} GB of compaction.`,
      );
    }
    if (r.isTiered) {
      ev.push(
        `Tiered compaction writes each byte ~${r.L} times instead of ~${((r.L * (p.T + 1)) / 2).toFixed(0)}, but reads may check ${r.runs.toFixed(0)} runs and a full compaction can briefly need 2× space.`,
      );
    }
    if (p.bloom === 0 && p.readType === 'point' && r.reads > 0) {
      ev.push(`No Bloom filters: every lookup reads a block from each of ${r.runs.toFixed(0)} runs.`);
    }
    if (p.readType === 'scan' && p.tau > 0 && r.reads > 0) {
      ev.push(
        p.delStyle === 'range'
          ? `A range tombstone covers the deleted span with one entry per run: ${fmtN(r.visited)} entries, ${fmtMs(r.scanMs)} per scan.`
          : `This scan reads ${fmtN(r.visited)} entries to return ${p.scanLen} live rows (${p.tau}% deleted). Tombstones stay until compaction drops them at the bottom level; meanwhile every read pays for them (${fmtMs(r.scanMs)} per scan, ${fmtN(r.scanCores)} cores).`,
      );
    }
  } else {
    if (!r.hot && r.writes > 0) {
      const reason = p.idxChanged ? 'change an indexed column' : 'have no free space on the page (fill factor 100%)';
      ev.push(
        `Updates ${reason}, so each one writes a new heap tuple and a new entry in all ${p.k} indexes. Dirty pages per checkpoint: ${fmtN(r.dirty)}; vacuum must clean ${fmtN(r.deadIdx)} dead index entries/s.`,
      );
    }
    if (p.fpw && r.writes > 0) {
      ev.push(
        `full_page_writes: the first change to each page after a checkpoint logs the whole 8 KB page. ${fmtMBps(r.fpiMBps)} of WAL is page images, ${fmtMBps(r.recMBps)} is row changes.`,
      );
    }
    if (r.walForced) {
      ev.push(`WAL reaches max_wal_size (${p.maxWal} GB) after ${r.C.toFixed(0)} s, before checkpoint_timeout (${p.ckptS} s): checkpoints run every ${r.C.toFixed(0)} s, restarting full-page images each time.`);
    }
    if (r.ckptBehind) {
      ev.push(`The checkpoint must write ${fmtMBps(r.need)} but the background budget is ${fmtMBps(r.budget)}: it can't finish within its interval, backends evict dirty pages themselves and write latency rises.`);
    }
    if (r.writes > 0) {
      ev.push(`A crash now replays ~${r.walGB.toFixed(1)} GB of WAL: about ${fmtDur(r.recoveryS)} before the database accepts connections.`);
    }
    if (p.readType === 'scan' && p.tau > 0 && r.reads > 0) {
      ev.push(`Dead tuples in the scanned range are skipped at ~10% of the LSM tombstone cost: ${fmtN(r.visited)} entries, ${fmtMs(r.scanMs)} per scan.`);
    }
  }
  if (r.commitCeilHit) {
    ev.push(
      `Each commit waits for its own fsync (${r.dev.fsyncMs} ms) on one log: at most ${fmtN(r.fsyncCeil)} commits/s. Offered ${fmtN(r.writes)}/s, so the queue grows without bound. Group commit shares one fsync across all commits waiting.`,
    );
  }
  if (p.commit === 'async' && r.writes > 0) {
    ev.push(`Async commit acknowledges before the WAL is flushed: a crash loses up to ~${fmtN(r.lossWindow)} acknowledged commits, but the database stays consistent.`);
  }
  if (p.commit === 'nofsync' && r.writes > 0) {
    ev.push(
      `Without fsync the OS decides when data reaches the disk. An OS crash or power loss can lose ~${fmtN(r.lossWindow)} commits and leave torn or out-of-order pages that WAL replay cannot fix.`,
    );
  }
  if (r.devUtil >= 1) {
    ev.push(`Device at ${r.devUtil >= K.UTIL_CAP ? '>1,000' : (r.devUtil * 100).toFixed(0)}%: background writes (${fmtMBps(r.devWrite)}) and reads (${fmtN(r.readIops)} IOPS) exceed ${r.dev.label}.`);
  }
  if (r.dwpd > 1) {
    ev.push(`${fmtMBps(r.wearMBps)} of writes is ${r.dwpd.toFixed(1)} drive writes per day on a ${K.DRIVE_TB} TB SSD rated ~1 DWPD.`);
  }
  if (r.cpuSat) {
    ev.push(`Scans need ${fmtN(r.scanCores)} cores; the node has ${K.CORES}.`);
  }
  return ev;
}

// ---------------------------------------------------------------------------
// Canvas wiring

export const GROUPS: CanvasGroup[] = [{ id: 'node', label: 'One storage node', x: 16, y: 4, w: 82, h: 90 }];

export function nodesFor(r: Run): CanvasNode[] {
  const p = r.p;
  const bt = r.isBtree;
  const na = r.ssdDown;
  return [
    { id: 'clients', label: 'Clients', kind: 'client', x: 6, y: 45, sublabel: `${fmtN(r.writes)}/s w · ${fmtN(r.reads)}/s r`, failable: false },
    {
      id: 'engine',
      label: bt ? 'Engine (Postgres-style)' : 'Engine (RocksDB-style)',
      kind: 'service',
      x: 24,
      y: 45,
      sublabel: `${ENGINE_LABEL[p.engine]} · ${bt ? `ckpt ${p.ckptS} s` : p.engine === 'leveled' ? 'leveled' : 'tiered'}`,
      failable: false,
    },
    { id: 'wal', label: 'WAL', kind: 'storage', x: 24, y: 82, sublabel: `${COMMIT_LABEL[p.commit]} · fsync ${r.dev.fsyncMs} ms`, failable: false },
    {
      id: 'mem',
      label: bt ? 'Buffer pool' : 'Memtable',
      kind: 'cache',
      x: 46,
      y: 18,
      sublabel: bt ? `${na ? 'n/a' : fmtN(r.dirty)} dirty pages / ckpt` : `${p.memMB} MB × ${r.flushPerS > 0 ? '2' : '1'}`,
      failable: false,
    },
    {
      id: 'l0',
      label: bt ? 'Checkpointer' : 'L0 (overlapping SSTs)',
      kind: bt ? 'service' : 'storage',
      x: 46,
      y: 72,
      sublabel: bt ? `every ${r.C.toFixed(0)} s` : `${r.l0.toFixed(0)} files`,
      failable: false,
    },
    {
      id: 'levels',
      label: bt ? `Heap + ${p.k} indexes` : `L1…L${r.L}`,
      kind: 'db',
      x: 70,
      y: 45,
      sublabel: bt ? `fill ${p.ff}% · ${r.hot ? 'HOT updates' : 'non-HOT'}` : `${r.L} levels · ×${p.T}`,
      failable: false,
    },
    {
      id: 'bg',
      label: bt ? 'Autovacuum + page cleaner' : 'Compaction workers',
      kind: 'service',
      x: 70,
      y: 14,
      sublabel: `${fmtMBps(r.need)} of ${fmtMBps(r.budget)}`,
    },
    { id: 'ssd', label: `SSD (${r.dev.label})`, kind: 'storage', x: 92, y: 45, sublabel: na ? 'lost' : `${(r.devUtil * 100).toFixed(0)}% · ${r.dwpd.toFixed(1)} DWPD` },
  ];
}

export function edgesFor(): CanvasEdge[] {
  return [
    { id: 'e-ce', from: 'clients', to: 'engine' },
    { id: 'e-ew', from: 'engine', to: 'wal' },
    { id: 'e-em', from: 'engine', to: 'mem' },
    { id: 'e-ml', from: 'mem', to: 'l0', async: true },
    { id: 'e-bl', from: 'bg', to: 'levels', async: true },
    { id: 'e-lv', from: 'l0', to: 'levels', async: true },
    { id: 'e-ws', from: 'wal', to: 'ssd' },
    { id: 'e-vs', from: 'levels', to: 'ssd' },
  ];
}

const hiTone = (v: number, ok: number, warn: number): MetricTone => (v < ok ? 'ok' : v < warn ? 'warn' : 'bad');

export function toResult(r: Run): SimulationResult {
  const p = r.p;
  const bt = r.isBtree;
  const nodes: Record<string, Partial<NodeStatus>> = {};
  const stopped = !bt && r.state === 'stopped';
  const l0Health: NodeHealth = bt ? (r.ckptBehind ? 'critical' : r.walForced ? 'degraded' : 'healthy') : r.state === 'stopped' ? 'critical' : r.state === 'slowdown' ? 'degraded' : 'healthy';
  nodes.engine = { health: stopped || r.commitCeilHit ? 'critical' : 'healthy' };
  nodes.wal = { health: p.commit === 'nofsync' ? 'critical' : r.commitCeilHit ? 'degraded' : 'healthy' };
  nodes.mem = { health: 'healthy' };
  nodes.l0 = { health: l0Health };
  nodes.levels = { health: p.readType === 'scan' && r.scanMsRaw > 1000 ? 'critical' : !bt && r.runs > 30 ? 'degraded' : 'healthy' };
  nodes.bg = { health: r.need > 2 * r.budget && r.writes > 0 ? 'critical' : r.need > r.budget && r.writes > 0 ? 'degraded' : 'healthy' };
  nodes.ssd = {
    health: r.devUtil >= 1 || r.dwpd > 3 ? 'critical' : r.devUtil > 0.8 ? 'degraded' : 'healthy',
    utilization: r.devUtil,
  };

  const edges: Record<string, Partial<EdgeStatus>> = {};
  edges['e-ce'] = stopped ? { state: 'idle', label: 'stopped' } : { label: `${fmtN(r.admitted)}/s admitted${r.state === 'slowdown' ? ' (throttled)' : ''}` };
  edges['e-ew'] = { label: `${fmtMBps(bt ? r.walMBps : r.ingest)}${bt && p.fpw ? ' + FPI' : ''}` };
  edges['e-em'] = { label: fmtMBps(r.ingest) };
  edges['e-ml'] = { label: bt ? `${fmtMBps(r.ckptMBps)} checkpoint` : `flush ${(r.flushPerS * 60).toFixed(1)}/min` };
  edges['e-bl'] = { label: bt ? `vacuum ${fmtN(r.deadIdx)}/s dead index entries` : `compaction ${fmtMBps(Math.min(r.need, r.budget))}` };
  edges['e-lv'] = { label: bt ? 'dirty pages' : 'L0→L1' };
  edges['e-ws'] = { label: fmtMBps(bt ? r.walMBps : r.ingest) };
  edges['e-vs'] = { label: `${fmtMBps(r.devWrite - (bt ? r.walMBps : r.ingest))} w · ${fmtN(r.readIops)} IOPS r` };

  const na = r.ssdDown;
  const NA = 'n/a (SSD lost)';
  const metrics: CanvasMetric[] = [
    {
      label: 'Write amplification',
      value: na ? NA : r.writes === 0 ? 'n/a (no writes)' : `${fmtX(r.WA)} (${fmtMBps(r.devWrite)} device for ${fmtMBps(r.ingest)} logical)`,
      tone: na ? 'neutral' : hiTone(r.WA, 15, 50),
      hint: bt ? 'WA = (checkpoint + WAL MB/s) ÷ logical ingest' : 'WA ≈ 2 + L·(T+1)/2 leveled, 2 + L tiered',
    },
    {
      label: 'Read amplification',
      value: na
        ? NA
        : p.readType === 'point'
          ? `${r.pointIO.toFixed(2)} I/O per lookup · ${r.runs.toFixed(0)} run${r.runs >= 1.5 ? 's' : ''}`
          : `${fmtN(r.visited)} entries · ${fmtMs(r.scanMs)}`,
      tone: na ? 'neutral' : p.readType === 'scan' && (r.scanMsRaw >= 1000 || r.cpuSat) ? 'bad' : r.runs < 10 && r.scanMs < 50 ? 'ok' : 'warn',
      hint: 'FPR ≈ 0.6185^bits; scans merge every overlapping run',
    },
    {
      label: 'Space amplification',
      value: na ? NA : `${fmtX(r.space)} (${fmtN(p.Dgb * r.space)} GB on disk)${r.isTiered ? ' · peak during full compaction' : ''}`,
      tone: na ? 'neutral' : hiTone(r.space, 1.3, 2 - 1e-9),
    },
    {
      label: bt ? 'Checkpoint' : 'Compaction debt',
      value: na
        ? NA
        : bt
          ? `every ${r.C.toFixed(0)} s (${r.walForced ? 'WAL-forced' : 'timeout'}) · recovery ${fmtDur(r.recoveryS)}`
          : `L0 ${r.l0.toFixed(0)} files · slowdown in ${fmtDur(r.tSlow)} · stop in ${fmtDur(r.tStop)}`,
      tone: na ? 'neutral' : bt ? (r.ckptBehind ? 'bad' : r.walForced ? 'warn' : 'ok') : r.state === 'stopped' ? 'bad' : r.state === 'slowdown' || r.l0Growth > 0 ? 'warn' : 'ok',
      hint: 'C = min(timeout, max_wal_size ÷ WAL rate)',
    },
    {
      label: 'Admitted writes',
      value: na ? NA : `${fmtN(r.admitted)}/s of ${fmtN(r.writes)}${!bt && r.sustainable < r.writes ? ` (sustainable ${fmtN(r.sustainable)}/s)` : ''}`,
      tone: na ? 'neutral' : r.admitted >= r.writes - 1e-9 ? 'ok' : r.state === 'stopped' ? 'bad' : 'warn',
    },
    {
      label: 'Commit p99',
      value: na ? NA : r.commitCeilHit ? `>5 s (fsync-bound at ${fmtN(r.fsyncCeil)}/s)` : r.state === 'stopped' ? '>5 s (stalled)' : fmtMs(r.p99Write),
      tone: na ? 'neutral' : hiTone(r.p99Write, 5, 50),
    },
    {
      label: 'Crash loss window',
      value: na ? NA : p.commit === 'nofsync' ? `≈ ${fmtN(r.lossWindow)} acked commits + corruption risk` : r.lossWindow > 0 ? `≈ ${fmtN(r.lossWindow)} acked commits` : '0 commits',
      tone: na ? 'neutral' : p.commit === 'nofsync' ? 'bad' : r.lossWindow > 0 ? 'warn' : 'ok',
    },
    {
      label: 'SSD',
      value: na ? NA : `${r.devUtil >= K.UTIL_CAP ? '>1,000' : (r.devUtil * 100).toFixed(0)}% util · ${r.dwpd.toFixed(1)} DWPD`,
      tone: na ? 'neutral' : r.devUtil >= 1 || r.dwpd > 3 ? 'bad' : r.devUtil < 0.7 && r.dwpd <= 1 ? 'ok' : 'warn',
      hint: `${r.dev.label}: ${r.dev.bw} MB/s, ${fmtN(r.dev.iops)} read IOPS (indicative)`,
    },
  ];
  return { nodes, edges, metrics, events: eventsOf(r) };
}

export function makeRunner(p: Params): (s: CanvasSimState) => Run {
  let key = '';
  let last: Run | null = null;
  return (s) => {
    const k = `${s.qps}|${[...s.failedNodeIds].sort().join(',')}`;
    if (last && k === key) return last;
    last = run(p, s);
    key = k;
    return last;
  };
}

// ---------------------------------------------------------------------------
// Presets (spec §2.9)

export interface FailurePreset {
  id: string;
  label: string;
  blurb: string;
  incident: string;
  params: Partial<Params>;
  state: CanvasSimState;
}
const st = (qps: number, failed: string[] = []): CanvasSimState => ({ qps, failedNodeIds: failed, partitioned: false });

export const PRESETS: FailurePreset[] = [
  {
    id: 'debt',
    label: 'Compaction debt → write stall',
    blurb: 'Compaction needs more than its 150 MB/s budget: L0 climbs to the stop trigger. Try tiered, a 300 MB/s budget, or disabling the triggers.',
    incident: 'RocksDB write stalls; CockroachDB read amplification of 1,000 before admission control (Cockroach Labs 2022).',
    params: { engine: 'leveled', readPct: 20, budget: 150, valueB: 400, Dgb: 500, T: 10, device: 'nvme' },
    state: st(25_000),
  },
  {
    id: 'tomb',
    label: 'Tombstone graveyard',
    blurb: 'One live row behind millions of deleted ones. Lower the deleted share to 99%, or switch to a range tombstone.',
    incident: 'Discord 2017: a channel with one live message behind millions of deletes took about 20 s to load.',
    params: { engine: 'leveled', readPct: 100, readType: 'scan', scanLen: 50, tau: 99.999 },
    state: st(50),
  },
  {
    id: 'index',
    label: 'Index-heavy updates on Postgres',
    blurb: 'Eight indexes and an indexed column that changes: no HOT updates. Turn the toggle off and set fill factor 90, then stretch the checkpoint.',
    incident: 'Uber 2016: every index is rewritten when an update creates a new tuple.',
    params: {
      engine: 'btree',
      readPct: 0,
      valueB: 200,
      Dgb: 1000,
      hotPct: 10,
      k: 8,
      idxChanged: true,
      ff: 100,
      ckptS: 300,
      maxWal: 256,
      fpw: true,
      device: 'prov',
      budget: 1000,
    },
    state: st(5000),
  },
  {
    id: 'fsync',
    label: 'fsync per commit on network disk',
    blurb: 'A home-grown append log fsyncing every write under a mutex: 4,000 offered, 1,000/s ceiling. Try group commit, async or no fsync.',
    incident: 'A custom write-ahead log that fsyncs each write on a network volume.',
    params: {
      engine: 'btree',
      readPct: 0,
      commit: 'percommit',
      device: 'base',
      valueB: 200,
      Dgb: 50,
      hotPct: 1,
      ff: 90,
      idxChanged: false,
    },
    state: st(4000),
  },
];
