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
// Metrics Pipeline Lab: a closed-form steady-state model of one tenant's metrics pipeline (spec §2.5).
// Deterministic, no randomness. Every constant is indicative.

export type LabelKey = 'none' | 'status_code' | 'endpoint' | 'customer_id' | 'user_id';
export type Mode = 'pull' | 'push';

export interface Params {
  S: number;
  label: LabelKey;
  interval: number;
  n: number;
  k: number;
  pPct: number;
  dropLabel: boolean;
  churn: number;
  RF: 1 | 3;
  memGB: number;
  limit: number; // 0 = off
  mode: Mode;
  rawDays: number;
  ds: boolean;
  rangeD: number;
  matched: number;
  shards: number;
  rules: number;
  spr: number;
  ruleInt: number;
  rulerShards: number;
  meta: boolean;
}

export const DEFAULT_PARAMS: Params = {
  S: 1000,
  label: 'none',
  interval: 15,
  n: 9,
  k: 14,
  pPct: 25,
  dropLabel: false,
  churn: 1,
  RF: 3,
  memGB: 32,
  limit: 0,
  mode: 'pull',
  rawDays: 30,
  ds: true,
  rangeD: 1,
  matched: 1000,
  shards: 1,
  rules: 1000,
  spr: 100,
  ruleInt: 30,
  rulerShards: 1,
  meta: false,
};

export const QPS_CONTROL = { min: 50, max: 50_000, step: 50, initial: 2000 };
export const INITIAL_CANVAS: CanvasSimState = { qps: 2000, failedNodeIds: [], partitioned: false };

export const S_STEPS = [100, 300, 1000, 3000, 10_000] as const;
export const INTERVAL_STEPS = [10, 15, 30, 60] as const;
export const N_STEPS = [3, 6, 9, 15, 30, 60, 150] as const;
export const KS_STEPS = [1, 14, 50] as const;
export const P_STEPS = [10, 25, 50, 100] as const;
export const CHURN_STEPS = [0, 1, 6, 24, 96] as const;
export const MEM_STEPS = [16, 32, 64, 128] as const;
export const LIMIT_STEPS = [0, 5e6, 2e7, 1e8] as const;
export const RAW_STEPS = [7, 15, 30, 90, 395] as const;
export const RANGE_STEPS = [1 / 24, 1, 7, 30, 365] as const;
export const MATCHED_STEPS = [100, 1000, 10_000, 100_000, 1_000_000] as const;
export const SHARD_STEPS = [1, 4, 16] as const;
export const RULES_STEPS = [100, 1000, 3000, 10_000] as const;
export const SPR_STEPS = [10, 100, 1000, 10_000, 50_000] as const;
export const RULEINT_STEPS = [15, 30, 60] as const;

export const LABEL_VALUES: Record<LabelKey, number> = { none: 1, status_code: 5, endpoint: 200, customer_id: 2000, user_id: 50_000 };
export const LABEL_TEXT: Record<LabelKey, string> = {
  none: 'none',
  status_code: 'status_code (5)',
  endpoint: 'endpoint (200)',
  customer_id: 'customer_id (2,000)',
  user_id: 'user_id (50,000)',
};

export const K = {
  B_SERIES: 8000,
  B_SAMPLE: 1.3,
  HEAD_H: 3,
  BLOCK_IDX_B: 200,
  AGG: 5,
  ING_SAMPLES: 250_000,
  SCAN_RATE: 2e7,
  SERIES_US: 20,
  QUERY_BASE_MS: 50,
  MAX_SAMPLES: 5e7,
  QUERY_CAP_S: 120,
  RULER_RATE: 2e7,
  LOOKBACK_S: 300,
  RAM_USD_GB_MO: 4,
  OBJ_USD_GB_MO: 0.023,
  SEC_MONTH: 2.592e6,
  SERIES_CAP: 1e10,
  MEM_UTIL_CAP: 100,
  COST_CAP: 1e12,
};

export const finite = (x: number, fb = 0): number => (Number.isFinite(x) ? x : fb);
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function fmtN(n: number): string {
  const v = Math.max(0, finite(n));
  if (v >= K.SERIES_CAP) return '>10B (clamped)';
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 1e7 ? 1 : 2)}M`;
  if (v >= 1e4) return `${(v / 1e3).toFixed(1)}k`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(2)}k`;
  if (v >= 100) return v.toFixed(0);
  if (v >= 10) return v.toFixed(1);
  if (v === 0) return '0';
  return v.toFixed(2);
}
export function fmtBig(n: number): string {
  const v = Math.max(0, finite(n));
  if (v >= 1e12) return `T`;
  if (v >= 1e9) return `B`;
  return fmtN(v);
}
export function fmtGB(gb: number): string {
  const v = Math.max(0, finite(gb));
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)} PB`;
  if (v >= 1000) return `${(v / 1000).toFixed(2)} TB`;
  if (v >= 100) return `${v.toFixed(0)} GB`;
  return `${v.toFixed(1)} GB`;
}
export function fmtUsd(x: number): string {
  const v = Math.max(0, finite(x));
  if (v >= 1e9) return '>$1B';
  if (v >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e4) return `$${(v / 1e3).toFixed(0)}k`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(1)}k`;
  return `$${v.toFixed(0)}`;
}
export function fmtPctN(x: number): string {
  const v = Math.max(0, finite(x));
  if (v >= 100) return '>10,000%';
  return `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`;
}
export function fmtLat(s: number): string {
  const v = Math.max(0, finite(s));
  if (v >= K.QUERY_CAP_S) return '>120 s (timed out)';
  if (v >= 10) return `${v.toFixed(0)} s`;
  if (v >= 1) return `${v.toFixed(1)} s`;
  return `${(v * 1000).toFixed(0)} ms`;
}
export function fmtRange(d: number): string {
  if (d < 1) return `${Math.round(d * 24)} h`;
  if (d === 1) return '24 h';
  return `${d} d`;
}

/** Piecewise-linear tiered pricing: tiers = [[upTo, pricePerUnit], …]; unit prices are per `unit` items. */
function tiered(amount: number, tiers: Array<[number, number]>, unit: number): number {
  let rest = Math.max(0, amount);
  let lo = 0;
  let total = 0;
  for (const [hi, price] of tiers) {
    const take = Math.min(rest, hi - lo);
    total += (take / unit) * price;
    rest -= take;
    lo = hi;
    if (rest <= 0) break;
  }
  return Math.min(finite(total), K.COST_CAP);
}

export interface Run {
  p: Params;
  T: number;
  failed: string[];
  zonesUp: number;
  failedZones: string[];
  v: number;
  extra: number;
  live: number;
  head: number;
  acc: number;
  rejNew: number;
  liveAcc: number;
  memNeedGB: number;
  memUtil: number;
  samplesPerSec: number;
  cpuUtil: number;
  oom: boolean;
  quorum: boolean;
  writeOK: boolean;
  rawGB: number;
  idxGB: number;
  ds5GB: number;
  ds1hGB: number;
  storeGB: number;
  compactorDown: boolean;
  rulerDown: boolean;
  tier: 'raw' | '5m' | '1h';
  res: number;
  avail: number;
  samples: number;
  seriesTouched: number;
  qRejected: boolean;
  latencyS: number;
  partial: boolean;
  evalSamples: number;
  evalTimeS: number;
  skipShare: number;
  alertDelayS: number;
  blind: boolean;
  samplesMonth: number;
  costSelf: number;
  costAmp: number;
  costGmp: number;
  costCw: number;
  allZonesDown: boolean;
}

export function run(p: Params, st: CanvasSimState): Run {
  const T = Math.max(1, finite(st.qps));
  const failed = st.failedNodeIds;
  const failedZones = ['ing-a', 'ing-b', 'ing-c'].filter((z) => failed.includes(z));
  const zonesUp = 3 - failedZones.length;
  const compactorDown = failed.includes('compactor');
  const rulerDown = failed.includes('ruler');

  // Step 1: series
  const v = LABEL_VALUES[p.label];
  const extra = p.label === 'none' || p.dropLabel ? 0 : T * (p.pPct / 100) * p.k * (v - 1);
  const live = Math.min(T * p.S + extra, K.SERIES_CAP);
  const head = Math.min(live * (1 + (p.churn * K.HEAD_H) / 24), K.SERIES_CAP);
  const limit = p.limit > 0 ? p.limit : Infinity;
  const acc = Math.min(head, limit);
  const rejNew = Math.max(0, head - acc);
  const liveAcc = (live * acc) / Math.max(head, 1);

  // Step 2: ingesters
  const memNeedGB = (acc * p.RF * K.B_SERIES) / 1e9;
  const memUtil = Math.min(memNeedGB / (p.n * p.memGB), K.MEM_UTIL_CAP);
  const samplesPerSec = liveAcc / p.interval;
  const cpuUtil = Math.min((samplesPerSec * p.RF) / p.n / K.ING_SAMPLES, K.MEM_UTIL_CAP);
  const oom = memUtil >= 1;
  const quorum = p.RF === 3 ? zonesUp >= 2 : zonesUp === 3;
  const writeOK = !oom && quorum;

  // Step 3: storage (deduplicated to one copy)
  const copies = compactorDown ? p.RF : 1;
  const rawGB = (samplesPerSec * 86400 * p.rawDays * K.B_SAMPLE * copies) / 1e9;
  const idxGB = (live * (1 + p.churn) * K.BLOCK_IDX_B * p.rawDays) / 1e9;
  const ds5GB = p.ds ? (live * 288 * 180 * K.AGG * K.B_SAMPLE) / 1e9 : 0;
  const ds1hGB = p.ds ? (live * 24 * 395 * K.AGG * K.B_SAMPLE) / 1e9 : 0;
  const storeGB = rawGB + idxGB + ds5GB + ds1hGB;

  // Step 4: dashboard query
  const Rd = p.rangeD;
  const Rs = Rd * 86400;
  const tier: Run['tier'] = Rd <= 2 || !p.ds ? 'raw' : Rd <= 60 ? '5m' : '1h';
  const res = tier === 'raw' ? p.interval : tier === '5m' ? 300 : 3600;
  const avail = tier === 'raw' ? Math.min(Rs, p.rawDays * 86400) : Rs;
  const samples = (p.matched * avail) / res;
  const seriesTouched = Math.min(p.matched * (1 + p.churn * Rd), p.matched * 1000);
  const qRejected = samples / p.shards > K.MAX_SAMPLES || (oom && Rd <= 0.125);
  const latencyS = Math.min(K.QUERY_BASE_MS / 1000 + samples / (K.SCAN_RATE * p.shards) + (seriesTouched * K.SERIES_US) / 1e6 / p.shards, K.QUERY_CAP_S);
  const partial = tier === 'raw' && Rs > p.rawDays * 86400;

  // Step 5: alerting
  const evalSamples = p.rules * p.spr * (K.LOOKBACK_S / p.interval);
  const evalTimeS = evalSamples / (K.RULER_RATE * p.rulerShards);
  const skipShare = evalTimeS > p.ruleInt ? 1 - p.ruleInt / evalTimeS : 0;
  const alertDelayS = Math.max(p.ruleInt, evalTimeS);
  const blind = (oom || !quorum || rulerDown) && !p.meta;

  // Step 6: cost
  const samplesMonth = samplesPerSec * K.SEC_MONTH;
  const costSelf = p.n * p.memGB * K.RAM_USD_GB_MO * 1.5 + storeGB * K.OBJ_USD_GB_MO;
  const costAmp =
    tiered(samplesMonth, [[2e9, 0.9], [2.52e11, 0.35], [Infinity, 0.16]], 1e7) + (rawGB + idxGB) * 0.03;
  const costGmp = tiered(samplesMonth, [[5e10, 0.06], [2.5e11, 0.048], [5e11, 0.036], [Infinity, 0.024]], 1e6);
  const costCw = tiered(head, [[1e4, 0.3], [2.5e5, 0.1], [Infinity, 0.05]], 1);

  return {
    p, T, failed, zonesUp, failedZones, v, extra, live, head, acc, rejNew, liveAcc, memNeedGB, memUtil, samplesPerSec, cpuUtil, oom, quorum, writeOK,
    rawGB, idxGB, ds5GB, ds1hGB, storeGB, compactorDown, rulerDown, tier, res, avail, samples, seriesTouched, qRejected, latencyS, partial,
    evalSamples, evalTimeS, skipShare, alertDelayS, blind, samplesMonth, costSelf, costAmp, costGmp, costCw, allZonesDown: zonesUp === 0,
  };
}

// ---------------------------------------------------------------------------
// Events (spec §2.8)

export function eventsOf(r: Run): string[] {
  const p = r.p;
  const ev: string[] = [];
  const base = r.T * p.S;
  if (r.extra > 0) {
    ev.push(
      `${p.label} adds ${fmtN(r.v)} values to ${p.k} series on ${p.pPct}% of targets: +${fmtN(r.extra)} series (${(r.extra / Math.max(base, 1)).toFixed(1)}× the base). Each value creates a full set of histogram series.`,
    );
  }
  if (p.dropLabel && p.label !== 'none') {
    ev.push(
      `The collector drops ${p.label} before remote write (metric_relabel_configs): the ~${fmtN(r.T * (p.pPct / 100) * p.k * (r.v - 1))} extra series never reach the store. Put per-${p.label} detail in logs, traces or exemplars.`,
    );
  }
  if (r.oom) {
    ev.push(
      `Ingesters need ${fmtGB(r.memNeedGB)} but have ${fmtGB(p.n * p.memGB)}. Series are spread evenly by hash, so every ingester crosses the limit together (real rings have some skew, so the first ones fail slightly earlier); on restart each replays a WAL that contains the same series and OOMs again (crash loop). Writes are rejected and the last ${K.HEAD_H} h exist only in that WAL.`,
    );
  }
  if (r.rejNew > 0) {
    ev.push(
      `The per-tenant limit (${fmtN(p.limit)}) accepts existing series but rejects ${fmtN(r.rejNew)} new ones. Memory is safe, but new deploys and new targets are also rejected: the limit can't tell the bad label from a legitimate new series. Drop the label at the collector.`,
    );
  }
  if (p.churn > 0 && r.head > r.live * 1.2) {
    ev.push(
      `Targets restart ${p.churn}×/day. Each restart creates new series (new pod label); old ones stay in the head up to 3 h, so memory holds ${fmtN(r.head)} series for ${fmtN(r.live)} live ones, and a ${fmtRange(p.rangeD)} query touches ${fmtN(r.seriesTouched)} series.`,
    );
  }
  if (r.cpuUtil >= 1) {
    ev.push(
      `Ingesters absorb ${fmtN((r.samplesPerSec * p.RF) / p.n)}/s each, over the ~${fmtN(K.ING_SAMPLES)}/s budget: appends queue and remote-write retries pile up in collectors.`,
    );
  }
  for (const z of r.failedZones) {
    const zl = z.slice(-1);
    ev.push(
      p.RF === 3
        ? r.quorum
          ? `Zone ${zl} lost: writes still reach 2 of 3 replicas (quorum). Series don't move (zone-aware), so remaining ingesters' memory is unchanged; one more zone loss stops writes.`
          : `Zone ${zl} lost: only ${r.zonesUp} zone(s) up, so no write reaches 2 replicas.`
        : `With RF 1, zone ${zl}'s third of series has gaps and its unflushed head data is in a WAL on a lost disk.`,
    );
  }
  if (!r.quorum && r.zonesUp > 0) {
    ev.push(`Only ${r.zonesUp} zone(s) up: no write reaches ${p.RF === 3 ? '2 replicas' : 'every replica'}, every remote write fails and agents buffer and retry.`);
  } else if (r.allZonesDown) {
    ev.push('All three zones are down: nothing ingests and nothing can be queried.');
  }
  if (p.mode === 'push' && !r.writeOK) {
    ev.push(
      'Agents buffered samples during the outage and replay them on recovery: ingest briefly runs at several × normal, which can push recovering ingesters straight back over capacity. Pull mode has no backlog (the gap is lost) and up = 0 marks the dead targets.',
    );
  } else if (p.mode === 'pull') {
    ev.push(`A target that stops responding shows up = 0 within one scrape (${p.interval} s). In push mode, silence looks the same as “nothing to report” until an absence rule fires.`);
  }
  if (r.qRejected && !(r.oom && p.rangeD <= 0.125 && r.samples / p.shards <= K.MAX_SAMPLES)) {
    ev.push(
      `This query would read ${fmtN(r.samples)} samples, over the 50 M per-query limit (${r.tier} data at ${r.res} s for ${fmtRange(p.rangeD)}). Enable downsampling, shorten the range, shard the query or pre-aggregate with a recording rule.`,
    );
  } else if (r.qRejected) {
    ev.push('Recent data (the last hours) lives only in the ingesters, which are down: this dashboard query is rejected.');
  }
  if ((r.seriesTouched * K.SERIES_US) / 1e6 / p.shards > r.samples / (K.SCAN_RATE * p.shards) && r.seriesTouched > r.p.matched * 1.5) {
    ev.push(`${fmtN(r.seriesTouched)} series incarnations for ${fmtN(p.matched)} live series: per-series overhead (${((r.seriesTouched * K.SERIES_US) / 1e6 / p.shards).toFixed(1)} s) dominates the decode cost.`);
  }
  if (r.partial) {
    ev.push(`Raw retention is ${p.rawDays} d and downsampling is off: the ${fmtRange(p.rangeD)} panel only has the last ${p.rawDays} d.`);
  }
  if (p.ds && r.ds5GB > 0) {
    ev.push(
      `Downsampled tiers store ${K.AGG} aggregates per point: the 5 m tier is ${fmtGB(r.ds5GB)}, ${(r.ds5GB / Math.max(r.rawGB, 1e-9)).toFixed(1)}× the raw tier. Downsampling buys query speed, not much storage.`,
    );
  }
  if (r.compactorDown) {
    ev.push(`Blocks stay at 2 h and replicas aren't deduplicated: object storage holds ${p.RF}× the samples and a 30-day query opens ${360 * p.RF} blocks.`);
  }
  if (r.skipShare > 0) {
    ev.push(
      `Each round reads ${fmtN(r.evalSamples)} samples and takes ${r.evalTimeS.toFixed(1)} s, longer than the ${p.ruleInt} s interval: ${(r.skipShare * 100).toFixed(0)}% of evaluations are skipped and alerts fire up to ${r.alertDelayS.toFixed(0)} s late. Shard the ruler, raise the interval for slow rules, or pre-aggregate with recording rules.`,
    );
  }
  if (p.rules > 2000) {
    ev.push('3,000+ rules also exceeds AMP’s 2,000-rules-per-workspace default quota (verified on the AMP quotas page).');
  }
  if (r.blind) {
    ev.push(
      "The ruler reads from the ingesters it is supposed to watch. They are down, so no rule returns data and nothing pages. An external meta-monitor (a separate small Prometheus or a vendor heartbeat / dead-man's switch) would catch this.",
    );
  } else if ((r.oom || !r.quorum || r.rulerDown) && p.meta) {
    ev.push('The external meta-monitor pages: “metrics platform down”.');
  }
  ev.push(
    `At ${fmtN(r.live)} series and ${fmtBig(r.samplesMonth)} samples/month: CloudWatch ≈ ${fmtUsd(r.costCw)} (per metric), AMP ≈ ${fmtUsd(r.costAmp)}, GMP ≈ ${fmtUsd(r.costGmp)} (per sample), self-hosted ≈ ${fmtUsd(r.costSelf)} + people.`,
  );
  return ev;
}

// ---------------------------------------------------------------------------
// Canvas wiring

export const GROUPS = (rf: number): CanvasGroup[] => [{ id: 'zones', label: `Ingester ring (RF ${rf}, zone-aware)`, x: 40, y: 6, w: 17, h: 80 }];

export function nodesFor(r: Run): CanvasNode[] {
  const p = r.p;
  const memLabel = r.memUtil >= K.MEM_UTIL_CAP ? '>10,000%' : `${(r.memUtil * 100).toFixed(0)}%`;
  const ingSub = `${Math.max(1, Math.round(p.n / 3))} × ${p.memGB} GB · ${memLabel}`;
  const ing = (id: string, y: number, z: string): CanvasNode => ({ id, label: `Ingesters zone ${z}`, kind: 'db', x: 48, y, sublabel: ingSub });
  return [
    { id: 'targets', label: 'Targets', kind: 'client', x: 5, y: 45, sublabel: `${fmtN(r.T)} targets · ${fmtN(r.live)} series`, failable: false },
    { id: 'collector', label: 'Collector (scrape / agent)', kind: 'service', x: 18, y: 45, sublabel: `${p.mode === 'pull' ? 'pull' : 'push'} · every ${p.interval} s`, failable: false },
    {
      id: 'distributor',
      label: 'Distributor',
      kind: 'lb',
      x: 32,
      y: 45,
      sublabel: r.rejNew > 0 ? `limit ${fmtN(p.limit)} · rejecting new` : p.limit > 0 ? `limit ${fmtN(p.limit)}` : 'no series limit',
      failable: false,
    },
    ing('ing-a', 18, 'a'),
    ing('ing-b', 45, 'b'),
    ing('ing-c', 72, 'c'),
    { id: 'objstore', label: 'Object storage (blocks)', kind: 'storage', x: 68, y: 82, sublabel: `${fmtGB(r.storeGB)} · ${fmtUsd(r.storeGB * K.OBJ_USD_GB_MO)}/mo`, failable: false },
    { id: 'compactor', label: 'Compactor + downsampler', kind: 'service', x: 82, y: 82, sublabel: r.compactorDown ? 'stopped' : p.ds ? '5 m + 1 h tiers' : 'no downsampling' },
    { id: 'querier', label: 'Querier + store gateway', kind: 'service', x: 70, y: 45, sublabel: `${p.shards} shard${p.shards > 1 ? 's' : ''}`, failable: false },
    { id: 'dashboards', label: 'Dashboards', kind: 'client', x: 92, y: 45, sublabel: `${fmtRange(p.rangeD)} · ${fmtN(p.matched)} series`, failable: false },
    { id: 'ruler', label: 'Ruler', kind: 'service', x: 70, y: 12, sublabel: `${fmtN(p.rules)} rules / ${p.ruleInt} s${p.rulerShards > 1 ? ` · ${p.rulerShards} shards` : ''}` },
    { id: 'alertmanager', label: 'Alertmanager', kind: 'external', x: 92, y: 12, sublabel: r.blind ? 'BLIND' : p.meta ? 'meta-monitor on' : 'no meta-monitor', failable: false },
  ];
}

const ING = ['ing-a', 'ing-b', 'ing-c'];
const E_D = ['e-da', 'e-db', 'e-dc'];
const E_O = ['e-ao', 'e-bo', 'e-co'];

export function edgesFor(): CanvasEdge[] {
  const out: CanvasEdge[] = [
    { id: 'e-tc', from: 'targets', to: 'collector' },
    { id: 'e-cd', from: 'collector', to: 'distributor' },
  ];
  for (let i = 0; i < 3; i++) out.push({ id: E_D[i], from: 'distributor', to: ING[i] });
  for (let i = 0; i < 3; i++) out.push({ id: E_O[i], from: ING[i], to: 'objstore', async: true });
  out.push(
    { id: 'e-oc', from: 'objstore', to: 'compactor', async: true },
    { id: 'e-oq', from: 'objstore', to: 'querier' },
    { id: 'e-aq', from: 'ing-b', to: 'querier' },
    { id: 'e-qd', from: 'querier', to: 'dashboards' },
    { id: 'e-br', from: 'ing-a', to: 'ruler' },
    { id: 'e-ra', from: 'ruler', to: 'alertmanager' },
  );
  return out;
}

const hiTone = (v: number, ok: number, warn: number): MetricTone => (v < ok ? 'ok' : v < warn ? 'warn' : 'bad');

export function toResult(r: Run): SimulationResult {
  const p = r.p;
  const nodes: Record<string, Partial<NodeStatus>> = {};
  for (const id of ING) {
    const down = r.failed.includes(id);
    const h: NodeHealth = down ? 'down' : r.oom || r.cpuUtil >= 1 ? 'critical' : r.memUtil >= 0.7 || r.cpuUtil >= 0.8 ? 'degraded' : 'healthy';
    nodes[id] = { health: h, utilization: down ? undefined : Math.min(r.memUtil, 10) };
  }
  nodes.distributor = { health: !r.quorum || r.oom || r.rejNew > 0 ? 'critical' : 'healthy' };
  nodes.querier = { health: r.qRejected || r.latencyS >= K.QUERY_CAP_S ? 'critical' : r.latencyS > 10 ? 'degraded' : 'healthy' };
  nodes.ruler = { health: r.rulerDown ? 'down' : r.evalTimeS > p.ruleInt ? 'critical' : r.evalTimeS > 0.5 * p.ruleInt ? 'degraded' : 'healthy' };
  nodes.alertmanager = { health: r.blind ? 'critical' : 'healthy' };
  nodes.compactor = { health: r.compactorDown ? 'down' : 'healthy' };
  nodes.objstore = { health: 'healthy' };

  const edges: Record<string, Partial<EdgeStatus>> = {};
  const perZone = r.writeOK ? r.samplesPerSec / 3 : 0;
  edges['e-tc'] = { label: `${fmtN(r.samplesPerSec)}/s samples` };
  edges['e-cd'] = { label: `remote write ${fmtN(r.samplesPerSec)}/s` };
  for (let i = 0; i < 3; i++) {
    const down = r.failed.includes(ING[i]);
    edges[E_D[i]] = down ? { state: 'severed' } : r.writeOK ? { state: 'active', label: `${fmtN(perZone)}/s` } : { state: 'idle', label: 'rejected' };
    edges[E_O[i]] = { label: '2 h blocks' };
  }
  edges['e-oc'] = { label: `RF ${p.RF} → 1 copy` };
  edges['e-oq'] = { label: r.tier === 'raw' ? 'raw' : r.tier === '5m' ? '5 m' : '1 h' };
  edges['e-aq'] = { label: 'recent 3 h' };
  edges['e-qd'] = r.qRejected ? { state: 'idle', label: 'rejected' } : { label: fmtLat(r.latencyS) };
  edges['e-br'] = { label: `${fmtN(r.evalSamples / Math.max(p.ruleInt, 1))}/s read` };
  edges['e-ra'] = { label: `${r.evalTimeS.toFixed(1)} s / ${p.ruleInt} s` };

  const NA = 'n/a (all zones down)';
  const all = r.allZonesDown;
  const metrics: CanvasMetric[] = [
    {
      label: 'Active series',
      value: `${fmtN(r.live)} live · ${fmtN(r.head)} in head${r.rejNew > 0 ? ` · ${fmtN(r.rejNew)} rejected by limit` : ''}`,
      tone: r.oom || r.rejNew > 0 ? 'bad' : r.head / Math.max(r.live, 1) < 1.5 ? 'ok' : 'warn',
      hint: 'series = T·S + T·p·k·(v−1); head = live·(1 + c·3/24)',
    },
    {
      label: 'Ingester memory',
      value: all ? NA : r.oom ? `OOM: crash loop (${fmtPctN(r.memUtil)} of ${p.n} × ${p.memGB} GB)` : `${fmtPctN(r.memUtil)} of ${p.n} × ${p.memGB} GB`,
      tone: all ? 'neutral' : hiTone(r.memUtil, 0.7, 1),
      hint: 'memory = accepted series × RF × ~8 KB (indicative)',
    },
    {
      label: 'Ingest',
      value: `${fmtN(r.samplesPerSec)}/s · ${fmtPctN(r.cpuUtil)} ingester CPU`,
      tone: hiTone(r.cpuUtil, 0.7, 1),
    },
    {
      label: 'Write path',
      value: r.writeOK ? `quorum ${r.zonesUp}/3 zones` : r.quorum ? 'rejected (ingesters OOM)' : `rejected (${r.zonesUp}/3 zones, quorum lost)`,
      tone: !r.writeOK ? 'bad' : r.zonesUp < 3 ? 'warn' : 'ok',
    },
    {
      label: 'Storage',
      value: `${fmtGB(r.storeGB)} (raw ${fmtGB(r.rawGB)} · index ${fmtGB(r.idxGB)} · 5 m ${fmtGB(r.ds5GB)} · 1 h ${fmtGB(r.ds1hGB)})`,
      tone: 'neutral',
    },
    {
      label: 'Dashboard query',
      value: r.qRejected ? `rejected: ${fmtN(r.samples)} samples > 50 M limit (${r.tier})` : `${fmtLat(r.latencyS)} · ${fmtN(r.samples)} samples (${r.tier})`,
      tone: r.qRejected ? 'bad' : hiTone(r.latencyS, 1, 10),
      hint: 'samples = matched × range ÷ resolution',
    },
    {
      label: 'Alert evaluation',
      value: r.blind ? 'BLIND' : `${r.evalTimeS.toFixed(1)} s per ${p.ruleInt} s round · ${(r.skipShare * 100).toFixed(0)}% skipped`,
      tone: r.blind || r.skipShare > 0 ? 'bad' : r.evalTimeS < 0.5 * p.ruleInt ? 'ok' : 'warn',
    },
    {
      label: 'Monthly bill',
      value: `self ${fmtUsd(r.costSelf)} · AMP ${fmtUsd(r.costAmp)} · GMP ${fmtUsd(r.costGmp)} · CW ${fmtUsd(r.costCw)}`,
      tone: 'neutral',
      hint: 'Indicative list prices; people cost excluded from self-hosted',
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
// Panel data

export interface MemSegments {
  base: number;
  extra: number;
  churn: number;
  rejected: number;
  capGB: number;
}
export function memSegments(r: Run): MemSegments {
  const per = (series: number) => (series * r.p.RF * K.B_SERIES) / 1e9;
  const live = Math.min(r.T * r.p.S, K.SERIES_CAP);
  const capGB = r.p.n * r.p.memGB;
  const extra = Math.max(0, r.live - live);
  const churn = Math.max(0, r.head - r.live);
  const accShare = r.head > 0 ? r.acc / r.head : 1;
  return {
    base: finite(per(live * accShare)),
    extra: finite(per(extra * accShare)),
    churn: finite(per(churn * accShare)),
    rejected: finite(per(r.rejNew)),
    capGB: finite(capGB),
  };
}

export interface CostRow {
  name: string;
  usd: number;
}
export function costRows(r: Run): CostRow[] {
  const f = (x: number) => Math.max(1, finite(x));
  return [
    { name: 'Self-hosted', usd: f(r.costSelf) },
    { name: 'AMP', usd: f(r.costAmp) },
    { name: 'GMP', usd: f(r.costGmp) },
    { name: 'CloudWatch', usd: f(r.costCw) },
  ];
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
    id: 'cardinality',
    label: 'One customer_id label',
    blurb: 'customer_id (2,000 values) on a 14-series histogram of every 4th target: memory passes 100% and the ring crash-loops. Try a 5 M limit, then drop the label.',
    incident: 'Cloudflare 2023: untrusted label values → OOM → lost observability.',
    params: { label: 'customer_id', k: 14, pPct: 25 },
    state: st(2000),
  },
  {
    id: 'churn',
    label: 'Hourly pod churn',
    blurb: 'Pods restart every hour: the head holds 4× the live series and a 7 d query touches every incarnation. Set churn to 0 to compare.',
    incident: 'Autoscaling and CI jobs with a pod label keep costing memory for 1–3 h after they die.',
    params: { S: 500, churn: 24, rangeD: 7, matched: 10_000 },
    state: st(5000),
  },
  {
    id: 'year',
    label: 'Year-long dashboard on raw data',
    blurb: 'A 365 d panel over raw 15 s data is 2.1 B samples: rejected. Turn downsampling on.',
    incident: '“Keep raw forever” plus an annual SLO panel.',
    params: { ds: false, rawDays: 395, rangeD: 365, matched: 1000 },
    state: st(2000),
  },
  {
    id: 'ruler',
    label: 'Alert rules can’t keep up',
    blurb: '3,000 rules over 10 k series on one ruler: half the rounds are skipped. Shard the ruler, then fail zones a and b with meta-monitoring off.',
    incident: 'Monarch: 95% of its queries are standing queries.',
    params: { rules: 3000, spr: 10_000, ruleInt: 15 },
    state: st(2000),
  },
];
