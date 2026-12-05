import type {
  DefendExercise,
  DesignDoc,
  DesignFlaw,
  EstimationExercise,
  MultipleChoiceExercise,
  TradeoffCriterion,
  TradeoffOption,
} from '@/components/lab';

// ===========================================================================
// §1 brief

export const coreProblem: string[] = [
  'A metrics store ingests a firehose of tiny writes (one 16-byte (timestamp, float64) sample per series per scrape interval), almost never updates or deletes individual points, and serves two very different readers: alert rules that re-read the last few minutes of thousands of series every 15–60 s, and dashboards that read days to a year of a few series.',
  'The unit that sizes the system is not requests or bytes but the active series: each unique combination of metric name and label values. Memory, index size, ingest CPU, query fan-out and (for most vendors) the bill all scale with it.',
];

export const seriesFormula = ['series = Σ over metrics of Π (distinct values of each label on that metric)', 'samples/s = live series ÷ scrape interval'];

export interface PipelineRow {
  stage: string;
  does: string;
  breaks: string;
}
export const pipeline: PipelineRow[] = [
  { stage: 'Collection (pull scrape or push agent)', does: 'Reads counters/gauges/histograms from targets every 10–60 s.', breaks: 'Untrusted label values; push agents replay a backlog after an outage.' },
  { stage: 'Distributor', does: 'Validates, applies limits, hashes the full label set to pick RF ingesters (zone-aware).', breaks: 'Hashing by metric name gives hot ingesters.' },
  {
    stage: 'Ingester head block',
    does: 'In-memory compressed chunks (≤120 samples, 2 h range) + inverted index + WAL; cuts 2 h blocks when it holds 3 h (verified, Vernekar 2020).',
    breaks: 'Memory = series × bytes/series; churned series linger 1–3 h; OOM replays the same WAL.',
  },
  {
    stage: 'Object storage blocks',
    does: 'Immutable 2 h blocks, compacted into larger ones; replicas deduplicated (3 B ingested → 1 B stored at Mimir) (verified).',
    breaks: 'Index size grows with churn; a compaction backlog leaves many small blocks to query.',
  },
  { stage: 'Downsampler', does: '5 m and 1 h aggregates for long ranges.', breaks: 'Aggregates are several values per point; percentiles can’t be averaged.' },
  { stage: 'Querier / store gateway', does: 'Fan-out to ingesters (recent) and blocks (old), merge, sharded by time and series.', breaks: 'Samples-per-query limit (50 M default in Prometheus and AMP) (verified).' },
  {
    stage: 'Ruler + Alertmanager',
    does: 'Standing queries every interval (95% of Monarch’s 6 M QPS were standing queries) (verified).',
    breaks: 'Evaluation longer than the interval skips evaluations; the ruler depends on the store it watches.',
  },
];

export const gorilla =
  'Compression is what makes RAM-resident recent data affordable: Gorilla stores timestamps as delta-of-delta (≈96% of timestamps cost 1 bit) and values as XOR with the previous value (≈51% of values cost 1 bit, identical to the previous), averaging ~12× smaller than 16-byte raw points, i.e. ≈1.3 B/sample (verified via Morning Paper summary; 1.3 B derived). A general LSM pays compaction to merge random keys; a TSDB partitions by time instead, so retention is “drop whole blocks”, not tombstones (M13), and the recent window lives in RAM.';

export const lenses = [
  {
    lens: 'FAANG',
    text: 'Billions of active series held in memory with Gorilla-style compression for recent data (Facebook: 2 B+ series, last 26 h in RAM, ~12× compression; Google Monarch: ~950 B series in ~750 TB of RAM in July 2019, 2.2 TB/s ingest, 36:1 collection-time aggregation) and downsampled long-term storage (verified).',
  },
  {
    lens: 'Data / Infra',
    text: 'Label cardinality is the capacity unit: one customer_id label on a 14-series histogram across 500 targets adds 14 M series and OOMs every ingester at once; short-lived pods keep costing memory for 1–3 h after they disappear (verified, Cloudflare 2023).',
  },
  {
    lens: 'SaaS',
    text: 'Prometheus + remote write to a managed backend billed per sample (AMP, GMP, Azure Monitor) or a vendor billed per custom metric / series (CloudWatch: each unique dimension combination is a billed metric) (verified): cardinality is also your bill.',
  },
];

export const naive = [
  {
    claim: '“Store metrics in our general-purpose database / Cassandra.”',
    why: 'Metrics are immutable and time-ordered. A general LSM pays compaction to merge random keys (Uber found Cassandra’s compaction CPU/memory/disk I/O unjustified for immutable metrics) (verified, Uber 2018). A TSDB partitions by time instead, so retention is “delete whole blocks”, not tombstones (M13), and the recent window lives in RAM.',
  },
  {
    claim: '“A label is free; add user_id / customer_id / raw path so we can slice by it.”',
    why: 'Each distinct value multiplies every series of that metric, and histograms already carry 10–20 series per label set. Memory rises until every ingester crosses its limit at the same moment (series are spread evenly by hash), and the restart replays the WAL containing the same series: a crash loop. Cloudflare caps labels, lengths and per-scrape samples and patched Prometheus to skip new series past a global cap rather than fail scrapes (verified).',
  },
  {
    claim: '“Series that stopped reporting don’t cost anything.”',
    why: 'A series stays in the head for 1–3 h after its last sample (verified). A fleet that redeploys pods hourly holds ~4× its live series in memory, and every block index and long-range query touches every pod that ever existed.',
  },
  {
    claim: '“Downsampling makes long-term storage cheap.”',
    why: 'Storage is already cheap (~1.3 B/sample in object storage); downsampling exists to make long-range queries cheap. A 5 m tier that keeps 5 aggregates per point stores 1/20 the points × 5 values, only ~4× less than 15 s raw (model; aggregate count unverified for Thanos). Without it, a 1-year query over 1,000 series at 15 s reads 2.1 B samples, 42× the 50 M per-query limit.',
  },
  {
    claim: '“Fleet p99 = average of each host’s p99.”',
    why: 'Quantiles don’t average. Pre-computed summaries (client-side quantiles) can’t be aggregated across hosts or re-aggregated after downsampling; histograms (bucket counters) can, at bucket resolution.',
  },
  {
    claim: '“Alerting is just another query.”',
    why: 'Alert rules run constantly over the freshest data. If they share the query path and the cluster they monitor, the moment the metrics system is overloaded is the moment alerting goes blind. Monarch keeps data in memory and avoids hard dependencies because Spanner, Colossus and Bigtable rely on Monarch for monitoring, so it can’t depend on them on the alerting path (verified, Monarch 2020); Google SRE Ch 6 asks who monitors the monitor.',
  },
  {
    claim: '“Pull vs push is a religious choice.”',
    why: 'Pull gives a free liveness signal (up) and lets the server control load; push suits short-lived jobs, NAT’d devices and agents that aggregate before sending. Monarch’s collection aggregation (clients send deltas, leaves sum them into buckets with an admission window) cut tens of billions of disk-I/O series by 36:1 on average (verified). The real decision is where you aggregate and drop labels before the store.',
  },
];

export const tradeoffs = [
  {
    title: 'Cardinality vs insight',
    mid: '“Add labels for everything, the TSDB compresses it.”',
    signal:
      'Sizes active series per metric, keeps unbounded identifiers (user, request, trace id) in logs/traces/exemplars, puts per-tenant and per-metric series limits on the write path that drop new series instead of failing whole scrapes, and gates label changes in CI on spare capacity (Cloudflare).',
  },
  {
    title: 'Resolution vs retention vs query cost',
    mid: '“Keep raw forever, storage is cheap.”',
    signal:
      'Raw for days to weeks, 5 m and 1 h tiers for months to years, recording rules / collection aggregation for the hot dashboards and alerts, query sharding by time and series, and histograms (not summaries) so aggregates stay correct after rollup.',
  },
  {
    title: 'In-memory freshness and independence vs cost',
    mid: '“One Prometheus with remote write to S3.”',
    signal:
      'Recent data in RAM (Gorilla 26 h, Monarch in-memory) because alerting needs sub-second reads; RF 3 across zones with replicas deduplicated at compaction; regional/zone autonomy so a global outage doesn’t blind local alerting; an external meta-monitor for the monitoring system; build vs buy priced per sample vs per series.',
  },
];

// ===========================================================================
// §3 matrix

export const criteria: TradeoffCriterion[] = [
  { key: 'billing', label: 'Billing unit', description: 'What grows the bill' },
  { key: 'cardGuard', label: 'Cardinality guard', description: 'How it protects itself from series explosions' },
  { key: 'retention', label: 'Retention / downsampling', description: 'Default retention, tiers' },
  { key: 'ingest', label: 'Ingest model', description: 'Pull, push, remote write, agent' },
  { key: 'ceiling', label: 'Series ceiling', description: 'Documented active-series limit' },
  { key: 'cardCost', label: 'High-cardinality tolerance', kind: 'rating', description: '5 = adding series is cheap and safe' },
  { key: 'ops', label: 'Ease of running', kind: 'rating', description: '5 = nothing to run' },
];

const MP = 'Managed Prometheus-compatible';
const VM = 'Vendor metrics (per-metric billing)';
const TS = 'General time-series DB';
const SP = 'Self-run Prometheus scale-out';

export const options: TradeoffOption[] = [
  {
    id: 'amp',
    name: 'Amazon Managed Service for Prometheus',
    provider: 'aws',
    category: MP,
    values: {
      billing: 'Samples ingested + GB stored + query samples processed (verified)',
      cardGuard: 'Active-series quota auto-scales 2 M → 50 M; throttles if usage doubles or +10 M vs 30-min baseline (verified)',
      retention: '150 days default (unverified); no downsampling (unverified)',
      ingest: 'Remote write (agent / ADOT / managed collector)',
      ceiling: '50 M default, 2 B max per workspace (verified)',
      cardCost: 3,
      ops: 4,
    },
    notes: (
      <>
        A series is “active” if it got a sample in the past 2 h, so churned series count toward the quota. Default 50 M active
        series, max 2 B; ingestion rate auto-set to 1/30 of the series limit up to 1,666,666 samples/s; 50 M samples and 12 M
        series per query per 24 h; 95-day max query range; 2,000 rules per workspace; minimum rule interval 30 s; out-of-order
        window 60 s default, 600 s max; samples older than 1 h refused; throttling is a token bucket and rejects whole batches{' '}
        <em>(all verified, AMP quotas page, Dec 2026)</em>. Pricing: $0.90 per 10 M samples for the first 2 B samples/month,
        $0.03/GB-month storage, $0.10 per billion query samples processed <em>(verified)</em>; higher volume tiers{' '}
        <em>(unverified)</em>.
      </>
    ),
  },
  {
    id: 'cloudwatch',
    name: 'CloudWatch custom metrics',
    provider: 'aws',
    category: VM,
    values: {
      billing: 'Per metric (= unique name + dimension combination) per month, tiered $0.30 / $0.10 / $0.05 (verified) + PutMetricData requests',
      cardGuard: 'None: every combination is a billed metric',
      retention: '15 months with automatic rollup (1 m → 5 m → 1 h) (unverified)',
      ingest: 'Push (PutMetricData, EMF logs)',
      ceiling: 'Not the constraint; the bill is',
      cardCost: 1,
      ops: 5,
    },
    notes: (
      <>
        “Each unique combination of dimensions” is a separate metric <em>(verified)</em>: a <code>customer_id</code> dimension
        with 2,000 values on 14 metrics on 500 hosts is 14 M billed metrics, ≈ $700 k/month at the $0.05 tier. Request charges
        for PutMetricData are extra; the pricing page shows two inconsistent request rates, so check the calculator{' '}
        <em>(verified inconsistency)</em>. Embedded Metric Format turns log lines into metrics: same per-metric billing.
      </>
    ),
  },
  {
    id: 'timestream',
    name: 'Timestream (for InfluxDB / LiveAnalytics)',
    provider: 'aws',
    category: TS,
    values: {
      billing: 'InfluxDB: instance hours + storage (unverified); LiveAnalytics closed to new customers since 20 Jun 2025 (verified)',
      cardGuard: 'Instance memory (InfluxDB)',
      retention: 'Configurable',
      ingest: 'Push (line protocol)',
      ceiling: 'Instance size',
      cardCost: 2,
      ops: 3,
    },
    notes: (
      <>
        LiveAnalytics stopped accepting new customers on 20 June 2025; AWS points to Timestream for InfluxDB{' '}
        <em>(verified)</em>. Treat it as legacy for new designs.
      </>
    ),
  },
  {
    id: 'azmon-prom',
    name: 'Azure Monitor managed service for Prometheus',
    provider: 'azure',
    category: MP,
    values: {
      billing: 'Samples ingested + samples processed by queries (verified units; prices not returned)',
      cardGuard: 'Per-workspace limits (unverified)',
      retention: '18 months included in ingestion price (verified)',
      ingest: 'Managed scrape agent / remote write',
      ceiling: '(unverified)',
      cardCost: 3,
      ops: 4,
    },
    notes: (
      <>
        Billed per samples ingested and per samples processed by queries; ingestion includes 18 months of retention{' '}
        <em>(verified; prices not returned by the page)</em>. Query-processing billing means expensive dashboards cost money, not
        just latency.
      </>
    ),
  },
  {
    id: 'adx',
    name: 'Azure Data Explorer',
    provider: 'azure',
    category: TS,
    values: {
      billing: 'Cluster compute + storage (unverified)',
      cardGuard: 'Columnar; cardinality is a query-cost issue, not a memory cliff (unverified)',
      retention: 'Hot cache vs total retention policies (unverified)',
      ingest: 'Push / ingestion pipelines',
      ceiling: 'Cluster size',
      cardCost: 4,
      ops: 2,
    },
    notes: (
      <>
        Columnar store (Kusto); good for high-cardinality event-style telemetry queried ad hoc, less natural for PromQL-style
        alert rules <em>(unverified)</em>. Cost is cluster-sized, so cardinality hurts query time rather than an OOM cliff.
      </>
    ),
  },
  {
    id: 'gmp',
    name: 'Google Cloud Managed Service for Prometheus',
    provider: 'gcp',
    category: MP,
    values: {
      billing: 'Samples ingested, tiered $0.06 → $0.024 per M (verified); read API per series returned',
      cardGuard: 'Cost scales with samples; Monarch-backed (unverified)',
      retention: '24 months (unverified)',
      ingest: 'Managed / self-deployed collection, PromQL',
      ceiling: 'Monarch scale (unverified)',
      cardCost: 4,
      ops: 5,
    },
    notes: (
      <>
        Tiers: $0.06/M samples to 50 B, $0.048 to 250 B, $0.036 to 500 B, $0.024 above; read API $0.50 per M series returned
        after the first 1 M; write calls free <em>(verified via pricing page in search)</em>. Lowering scrape frequency is the
        documented cost lever. Built on Monarch <em>(unverified)</em>.
      </>
    ),
  },
  {
    id: 'cloud-mon',
    name: 'Cloud Monitoring custom metrics',
    provider: 'gcp',
    category: VM,
    values: {
      billing: 'Per MiB ingested for non-Prometheus metrics (unverified)',
      cardGuard: 'Per-metric label and series limits (unverified)',
      retention: '24 months (unverified)',
      ingest: 'Push (API / Ops Agent)',
      ceiling: 'Quota-bound',
      cardCost: 2,
      ops: 5,
    },
    notes: (
      <>
        Billed by ingested bytes for non-Prometheus metrics <em>(unverified)</em>; per-metric label limits make it a poor home for
        exploding labels.
      </>
    ),
  },
  {
    id: 'prom',
    name: 'Prometheus (single server)',
    provider: 'oss',
    category: SP,
    values: {
      billing: 'Your RAM',
      cardGuard: 'sample_limit (fails whole scrape), label limits (verified, Cloudflare)',
      retention: '15 days default (unverified)',
      ingest: 'Pull; agent mode for remote write',
      ceiling: 'One node’s RAM (Cloudflare: up to ~30 M series per instance) (verified)',
      cardCost: 2,
      ops: 3,
    },
    notes: (
      <>
        Upstream <code>sample_limit</code> fails the <em>whole</em> scrape when exceeded; Cloudflare patched it to skip only new
        series and added a TSDB-wide series cap <em>(verified)</em>. Memory per series varies; estimate with{' '}
        <code>go_memstats_alloc_bytes / prometheus_tsdb_head_series</code> <em>(verified)</em>. Head: chunks ≤120 samples, 2 h
        chunk range, full chunks mmapped since v2.19, block cut at 3 h <em>(verified, Vernekar)</em>.{' '}
        <code>--query.max-samples</code> default 50 M <em>(verified)</em>.
      </>
    ),
  },
  {
    id: 'mimir',
    name: 'Grafana Mimir / Cortex',
    provider: 'oss',
    category: SP,
    values: {
      billing: 'Your cluster',
      cardGuard: 'Per-tenant series/ingest limits; shuffle sharding (unverified)',
      retention: 'Unlimited in object storage; no downsampling (unverified)',
      ingest: 'Remote write',
      ceiling: '1 B active series tested (~1,500 replicas, ~7,000 cores, 30 TiB RAM) (verified)',
      cardCost: 3,
      ops: 2,
    },
    notes: (
      <>
        RF 3 ingestion, 3 B ingested → 1 B stored after compaction dedup; split-and-merge compactor (150 compactor replicas for
        one 1 B-series tenant, all compactions within 12 h); query sharding cut heavy queries ~10× (37.7 s → 3.9 s); chunk-write
        jitter cut ingester p99 from 45 s to 3 s <em>(all verified, Grafana 2022)</em>.
      </>
    ),
  },
  {
    id: 'thanos',
    name: 'Thanos',
    provider: 'oss',
    category: SP,
    values: {
      billing: 'Your cluster',
      cardGuard: 'Inherits Prometheus limits',
      retention: 'Object storage + 5 m / 1 h downsampling (unverified details)',
      ingest: 'Sidecar on Prometheus or receive (remote write)',
      ceiling: 'Many Prometheus shards',
      cardCost: 3,
      ops: 2,
    },
    notes: (
      <>
        Global view over many Prometheus servers via sidecars, or a receive path for remote write; compactor downsamples to 5 m
        after ~40 h and 1 h after ~10 d <em>(unverified)</em>.
      </>
    ),
  },
  {
    id: 'victoria',
    name: 'VictoriaMetrics',
    provider: 'oss',
    category: SP,
    values: {
      billing: 'Your cluster',
      cardGuard: '-maxSeries-style limits, cardinality explorer (unverified)',
      retention: 'Retention flag; downsampling in enterprise (unverified)',
      ingest: 'Pull (vmagent) and push (many protocols)',
      ceiling: '(unverified)',
      cardCost: 4,
      ops: 3,
    },
    notes: (
      <>
        Single-binary or cluster; known for lower RAM per series <em>(unverified vendor claims; benchmark before citing numbers)</em>.
      </>
    ),
  },
  {
    id: 'm3',
    name: 'M3 (M3DB)',
    provider: 'oss',
    category: SP,
    values: {
      billing: 'Your cluster',
      cardGuard: 'Ingest-time rollup / storage policies (verified, Uber 2018)',
      retention: 'Per-metric policies, e.g. 10 s / 2 d, 1 m / 30 d, 1 h / 5 y (verified)',
      ingest: 'Remote write via coordinator',
      ceiling: '6.6 B series at Uber (2018) (verified)',
      cardCost: 4,
      ops: 1,
    },
    notes: (
      <>
        Uber moved off Graphite (manual resharding, no replication) and Cassandra (compaction cost unjustified for immutable
        metrics); M3DB with M3TSZ (Gorilla-derived) compression; 3 replicas per region via quorum writes, no cross-region
        replication, global queries fan out; downsampling at ingest via storage policies matched on labels{' '}
        <em>(verified, Uber 2018)</em>.
      </>
    ),
  },
  {
    id: 'influx',
    name: 'InfluxDB 3',
    provider: 'oss',
    category: TS,
    values: {
      billing: 'Your cluster / cloud usage',
      cardGuard: 'Columnar (Parquet) engine relaxes series-cardinality limits of 1.x/2.x (unverified)',
      retention: 'Configurable',
      ingest: 'Push (line protocol)',
      ceiling: '(unverified)',
      cardCost: 4,
      ops: 3,
    },
    notes: (
      <>
        Moved to a columnar engine on object storage <em>(unverified)</em>; check the current product split (Core / Enterprise /
        Cloud) before citing.
      </>
    ),
  },
];

export const matrixFootnote =
  'Indicative; verify against current vendor docs. “Verified Dec 2026” means read on the build date; unmarked or (unverified) cells need a check. Ratings are relative within this table. Datadog, New Relic and Grafana Cloud are per-series/per-metric SaaS vendors covered in the note below, not rows (no provider slot).';

export const saasNote =
  'Datadog includes 100 custom metrics per host on Pro and 200 on Enterprise, counted hourly and pooled across the account; overage is “billed based on usage” (verified, pricing page). Like CloudWatch, a custom metric is a name + tag combination (unverified definition).';

// ===========================================================================
// §4 AI angle

export interface AiRow {
  concept: string;
  text: string;
}
export const aiRows: AiRow[] = [
  {
    concept: 'GPU fleet telemetry is a cardinality multiplier',
    text: 'DCGM-style exporters emit dozens of metrics per GPU, × 8 GPUs per node, × MIG slices, × model and tenant labels on the inference server’s own metrics. A 2,000-node GPU fleet can out-series a 20,000-node CPU fleet (design estimate). Label by model and pool, not by request or prompt.',
  },
  {
    concept: 'Token metrics tempt per-user labels',
    text: '“Tokens per user” and “cost per customer” are billing facts: compute them from request logs or a metering pipeline (M24), not as user_id labels on Prometheus counters.',
  },
  {
    concept: 'Latency histograms for LLM serving',
    text: 'Time-to-first-token and inter-token latency span 10 ms to 60 s; fixed buckets either blow up series (fine buckets × labels) or blur the tail. Native/exponential histograms (AMP caps them at 200 buckets, verified) keep one series per label set; never average per-replica p99s.',
  },
  {
    concept: 'Eval and drift metrics are low-rate, long-retention series',
    text: 'Hourly eval scores per model version want years of retention and no downsampling loss: store them as raw low-frequency series or in a warehouse, not in a 15 s-scrape tier with 5 m rollups.',
  },
  {
    concept: 'Text-to-PromQL agents generate expensive queries',
    text: 'An LLM that writes sum by (pod) (rate(x[30d])) against raw data hits the 50 M-sample limit or the query-processing bill (Azure, AMP). Give agents recording rules and downsampled tiers, and apply per-caller query limits.',
  },
];

// ===========================================================================
// §5 RFC

export const doc: DesignDoc = {
  title: 'RFC-522: Fleet Metrics Platform v2',
  author: 'Priya Natarajan, Observability Platform',
  status: 'In review',
  date: '2026-12-04',
  reviewers: ['Observability', 'SRE', 'Customer Success Engineering'],
  sections: [
    {
      heading: 'Context',
      blocks: [
        {
          type: 'p',
          content: [
            'We run 40 independent Prometheus servers, one per team, and nobody can query across them. ',
            'This RFC replaces them with one horizontally scaled, Prometheus-compatible cluster in each region. ',
            'Agents on every host remote-write to a distributor tier, which forwards samples to a ring of ingesters.',
          ],
        },
      ],
    },
    {
      heading: 'Write path',
      blocks: [
        {
          type: 'p',
          content: [
            {
              text: 'The distributor hashes the metric name to choose three ingesters, so every query for a metric is served by one replica set and never needs a fan-out. ',
              flawId: 'shard-by-metric-name',
            },
            'Ingesters keep the last three hours in memory with a write-ahead log and upload two-hour blocks to object storage. ',
            'A compactor merges blocks and removes the duplicate replicas.',
          ],
        },
      ],
    },
    {
      heading: 'New dimensions',
      blocks: [
        {
          type: 'p',
          content: [
            'Account managers want latency per customer, which today needs a log search. ',
            {
              text: 'We add customer_id and the raw request path as labels on the http_request_duration_seconds histogram exported by every API pod. ',
              flawId: 'unbounded-histogram-labels',
            },
            'Other services keep their current labels.',
          ],
        },
      ],
    },
    {
      heading: 'Dashboards and SLOs',
      blocks: [
        {
          type: 'p',
          content: [
            'Raw samples are kept for 14 days, then five-minute rollups for two years. ',
            {
              text: 'Each service exports a client-side p99 summary, and the fleet p99 panel and the latency SLO alert use the average of the per-pod p99 values, which the rollups also store as averages. ',
              flawId: 'averaged-quantiles',
            },
            'Panels default to the last 24 hours.',
          ],
        },
      ],
    },
    {
      heading: 'Alerting',
      blocks: [
        {
          type: 'p',
          content: [
            'Alert rules move from the team servers into the cluster ruler. ',
            {
              text: 'The platform’s own health alerts, such as ingester memory and dropped samples, are rules in the same ruler and route through the same Alertmanager, so there is one alerting path to maintain. ',
              flawId: 'self-monitoring-loop',
            },
            'Migration runs team by team over six weeks.',
          ],
        },
      ],
    },
  ],
};

export const flaws: DesignFlaw[] = [
  {
    id: 'shard-by-metric-name',
    title: 'Distributor hashes by metric name',
    severity: 'critical',
    category: 'Series placement',
    comment: (
      <>
        Hashing by metric name puts <em>all</em> series of a metric on the same three ingesters. Our largest metric is{' '}
        <code>http_request_duration_seconds_bucket</code>: 14 series per label set on every API pod, probably 20–30% of all
        series. Those three ingesters hit memory and CPU limits while the rest of the ring idles, and adding ingesters doesn’t
        help, because the hot metric can’t be split. The fan-out it saves is cheap (queriers already merge across ingesters); the
        hot spot is not.
      </>
    ),
    fix: (
      <>
        Hash the full label set (metric name + all labels) so series spread evenly, keep zone-aware RF 3, and rely on query
        sharding by series for big queries. If locality matters for a specific workload, shuffle-shard per tenant, not per metric.
      </>
    ),
  },
  {
    id: 'unbounded-histogram-labels',
    title: 'customer_id and raw path on an API histogram',
    severity: 'critical',
    category: 'Cardinality',
    comment: (
      <>
        Series = buckets × label combinations × pods. With 14 series per histogram, 2,000 customers and, say, 5,000 distinct raw
        paths (IDs embedded in URLs make this unbounded), one API pod can emit 14 × 2,000 × 5,000 = 140 M series in theory; even
        the realised combinations over a 3-hour head window will be millions per pod. Series are hashed evenly, so every ingester
        runs out of memory at the same time, restarts, replays the WAL with the same series, and crash-loops: we lose all
        metrics, not just this one. Cloudflare’s rule is never to take label values from untrusted input. Per-customer latency is
        a question for logs or traces.
      </>
    ),
    fix: (
      <>
        Use a templated route label (<code>/orders/&#123;id&#125;</code>), not the raw path; keep <code>customer_id</code> out of
        metrics and answer per-customer latency from request logs or traces with exemplars; if a top-N customers view is needed,
        add a bounded <code>customer_tier</code> label or a recording rule over a sampled log stream. Enforce per-tenant and
        per-metric series limits that drop <em>new</em> series, label-count and length limits, and a CI check that estimates added
        series against spare capacity.
      </>
    ),
  },
  {
    id: 'averaged-quantiles',
    title: 'Fleet p99 and SLO alert from averaged per-pod p99 summaries',
    severity: 'major',
    category: 'Data model',
    comment: (
      <>
        The mean of per-pod p99s isn’t the fleet p99: a pod serving 1% of traffic with a 5 s p99 moves the average as much as a
        pod serving 40%, and a tail concentrated on a few pods disappears when averaged. Client-side summaries can’t be aggregated
        across pods at all, and averaging them again into 5-minute rollups makes it worse. The SLO alert is evaluating an invented
        number.
      </>
    ),
    fix: (
      <>
        Export histograms (bucket counters; native histograms where supported) and compute{' '}
        <code>histogram_quantile(0.99, sum by (le) (rate(...[5m])))</code> across the fleet; make rollups keep bucket counts
        (sum/count per bucket), not averages of quantiles; better still, define the SLO as the share of requests under a threshold
        (a ratio of bucket counters), which aggregates exactly. (Which SLO and burn-rate windows to alert on is M23.)
      </>
    ),
  },
  {
    id: 'self-monitoring-loop',
    title: 'The platform alerts on itself through itself',
    severity: 'major',
    category: 'Alerting dependencies',
    comment: (
      <>
        If ingesters OOM, the ruler can’t read ingester-memory or dropped-samples metrics, and if the Alertmanager runs on the same
        cluster it can’t send anything either. The outage that most needs a page is the one this design can’t report, and every
        team’s alerts go silent with it. Monarch avoids storage dependencies on its alerting path for exactly this reason; Google
        SRE asks who monitors the monitor.
      </>
    ),
    fix: (
      <>
        Run a small, independent meta-monitoring Prometheus (other region or account) that scrapes the platform’s own components
        and alerts through a separate notification path; add a dead-man’s-switch heartbeat alert that pages when it stops arriving
        at an external service; keep a few critical service alerts on local agents during migration.
      </>
    ),
  },
];

// ===========================================================================
// §6 exercises

const CH = 'mastery-14-metrics-tsdb';

export const estimate: EstimationExercise = {
  id: `${CH}-sizing`,
  kind: 'estimate',
  difficulty: 'core',
  title: 'Metrics cluster sizing, GMP bill and a proposed label',
  prompt:
    'Size a Prometheus-compatible metrics cluster for 4,000 hosts emitting 1,500 series each, scraped every 15 s, replicated 3× in ingesters at ~8 KB of RAM per series replica, on 64 GB ingesters you run at 50% memory. Stored samples cost ~1.3 bytes. Then price it on Google Managed Service for Prometheus and test one proposed label.',
  givens: [
    '4,000 hosts · 1,500 series/host · 15 s interval · RF 3 · 8 KB per series replica.',
    '64 GB ingesters at 50% target · 1.3 B/sample · 30-day raw retention · 1 month = 2.592 M s.',
    'GMP: $0.06/M samples to 50 B, $0.048/M next 200 B, $0.036/M next 250 B, $0.024/M above.',
    'Proposed: add customer_id (2,000 values) to one 14-series histogram on 1,000 API hosts.',
  ],
  inputs: [
    { id: 'series', label: 'Active series', unit: 'series', answer: 6_000_000, tolerance: 1.2, hint: '4,000 × 1,500.' },
    { id: 'samples', label: 'Ingest rate', unit: 'samples/s', answer: 400_000, tolerance: 1.2, hint: 'Series ÷ 15 s.' },
    { id: 'ram', label: 'Ingester RAM needed', unit: 'GB', answer: 144, tolerance: 1.3, hint: '6 M × 3 × 8 KB.' },
    { id: 'ingesters', label: 'Ingesters at 50% of 64 GB', unit: 'ingesters', answer: 5, tolerance: 1.3, hint: '144 ÷ 32 = 4.5 → round up (6 to keep 3 zones even).' },
    { id: 'raw', label: 'Raw storage for 30 days', unit: 'TB', answer: 1.35, tolerance: 1.5, hint: '400k × 86,400 × 30 × 1.3 B (one copy after dedup).' },
    { id: 'gmp', label: 'GMP monthly bill', unit: '$', answer: 34_483, tolerance: 1.3, hint: 'Samples/month = 400k × 2.592 M ≈ 1,037 B; apply the tiers.' },
    { id: 'after', label: 'Active series after the label', unit: 'series', answer: 34_000_000, tolerance: 1.3, hint: 'Extra = 1,000 × 14 × (2,000 − 1).' },
  ],
  solution: (
    <ol className="list-decimal space-y-2 pl-4">
      <li>
        Series: <code>4,000 × 1,500 =</code> <strong>6 M</strong>.
      </li>
      <li>
        Samples: <code>6 M ÷ 15 =</code> <strong>400,000/s</strong>.
      </li>
      <li>
        RAM: <code>6 M × 3 × 8,000 B =</code> <strong>144 GB</strong> (plus head churn: with hourly restarts multiply by ~4).
      </li>
      <li>
        Ingesters: <code>144 ÷ (64 × 0.5) = 4.5</code> → <strong>5</strong>; in practice 6 (2 per zone) so a zone loss doesn’t
        strand a replica.
      </li>
      <li>
        Raw storage: <code>400,000 × 86,400 × 30 × 1.3 ≈</code> <strong>1.35 TB</strong>: about $31/month in object storage.
        Storage is not the cost driver; RAM is.
      </li>
      <li>
        GMP: <code>400k × 2.592 M = 1,036.8 B samples</code>. <code>50,000 M × $0.06 = $3,000</code>;{' '}
        <code>200,000 M × $0.048 = $9,600</code>; <code>250,000 M × $0.036 = $9,000</code>; <code>536,800 M × $0.024 = $12,883</code>
        ; total ≈ <strong>$34,483/month</strong>. Doubling the scrape interval to 30 s halves samples and cuts the bill to ≈ $15–16 k
        (fewer samples fall into the cheap tiers).
      </li>
      <li>
        Label: <code>1,000 × 14 × 1,999 ≈ 28 M</code> extra → ≈ <strong>34 M series</strong>, 5.7×: RAM ≈ 816 GB → ~26 ingesters
        at 50%, GMP ≈ 5.7× samples, CloudWatch-style per-metric billing ≈ $1.7 M/month at the $0.05 tier. Answer per-customer
        latency from logs/traces instead.
      </li>
    </ol>
  ),
};

export const drills: DefendExercise[] = [
  {
    id: `${CH}-billion-series`,
    kind: 'defend',
    difficulty: 'staff',
    title: 'Design the metrics backend for 1 billion active series.',
    prompt:
      'Google-scale fleet: 1 B active series, 15 s resolution, alerts must evaluate within 30 s of a sample arriving, dashboards up to 13 months. Walk through ingestion, memory, storage, querying and alerting with numbers.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Ingest math',
        signal: '1 B ÷ 15 s ≈ 67 M samples/s; × RF 3 ≈ 200 M appends/s; at ~8 KB per replica ≈ 24 TB RAM (Mimir’s test: ~1,500 replicas, ~7,000 cores, 30 TiB RAM).',
        midLevel: '“Use Kafka and Cassandra.”',
        redFlag: 'No memory estimate.',
      },
      {
        criterion: 'Placement',
        signal: 'Hash full label sets, zone-aware RF 3, dedup at compaction (3 B → 1 B), shuffle-shard tenants; regional autonomy (Monarch zones) so one region’s failure doesn’t blind others.',
      },
      {
        criterion: 'Compression and head',
        signal: 'Gorilla delta-of-delta + XOR (~1.3 B/sample), 2 h chunks, WAL, mmapped full chunks; Monarch’s collection aggregation (36:1) for the worst-cardinality metrics.',
      },
      { criterion: 'Query', signal: 'Split by time and shard by series, downsampled tiers for long ranges, per-query sample limits, results cache.' },
      {
        criterion: 'Alerting',
        signal: 'Standing queries / recording rules at ingest, sharded ruler, evaluation close to the data (zone-level pushdown), meta-monitoring outside the system.',
      },
    ],
    modelAnswer: (
      <p>
        As above; names cardinality limits per tenant and per metric as a first-class part of the design and explains why recent
        data stays in RAM: 67 M samples/s, ~24 TB of replicated head, one stored copy after dedup, tiers for 13-month ranges, a
        sharded ruler and an external meta-monitor.
      </p>
    ),
  },
  {
    id: `${CH}-cardinality-oom`,
    kind: 'defend',
    difficulty: 'core',
    title: 'Prometheus is OOM-crash-looping at 3 a.m.',
    prompt:
      'After an evening deploy, your main Prometheus restarts every 10 minutes: it OOMs during WAL replay. Dashboards and alerts are down. Diagnose, mitigate now, and prevent it.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Mechanism',
        signal: 'A new high-cardinality label (or churn) raised head series; restart replays the WAL holding the same series, so it OOMs again.',
        midLevel: '“Give it more memory” only.',
        redFlag: '“Delete the data directory” without saying what is lost.',
      },
      {
        criterion: 'Diagnosis',
        signal: 'prometheus_tsdb_head_series trend, TSDB status page top metrics/labels by series count, diff of the deploy’s metrics, scrape_series_added.',
      },
      {
        criterion: 'Immediate',
        signal: 'Bigger instance temporarily or move the WAL aside (losing up to ~3 h of data) to get alerts back; drop the label with metric_relabel_configs; set sample_limit / label limits on the offending job.',
      },
      {
        criterion: 'Prevent',
        signal: 'Series limits that drop new series instead of failing scrapes, CI checks on added series (Cloudflare), label allowlists, alert on head-series growth rate from an external meta-monitor.',
      },
      { criterion: 'Communication', signal: 'Declares the observability gap, uses external checks/logs meanwhile.' },
    ],
    modelAnswer: (
      <p>
        A new label multiplied head series; each restart replays the same WAL, so more memory only buys time. Find the metric on the
        TSDB status page, drop the label at the scrape, and move the WAL aside only if the alternative is an extended outage
        (accepting up to ~3 h of lost samples). Then add series limits that drop new series, a CI series-budget check, and an
        external alert on head-series growth.
      </p>
    ),
  },
  {
    id: `${CH}-vendor-bill`,
    kind: 'defend',
    difficulty: 'core',
    title: 'Our metrics bill tripled; build or buy?',
    prompt:
      'A 60-engineer SaaS pays per custom metric (CloudWatch/Datadog style). The bill tripled in a quarter after teams added tenant_id dimensions. Leadership asks whether to self-host Prometheus/Mimir.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Root cause',
        signal: 'Per-metric billing counts each dimension combination; tenant_id multiplied metrics by the tenant count.',
        midLevel: '“The vendor raised prices.”',
        redFlag: '“Self-host because it’s free.”',
      },
      {
        criterion: 'Reduce first',
        signal: 'Drop or bucket tenant_id (tiers, top-N), move per-tenant detail to logs/analytics, aggregate in the agent, delete unused metrics (usage analysis).',
      },
      {
        criterion: 'Pricing model',
        signal: 'Per-sample managed Prometheus (AMP/GMP) charges for samples, not combinations, so cost scales with series × frequency; compute both for the current series count.',
      },
      {
        criterion: 'Build vs buy',
        signal: 'Self-hosted RAM + storage is cheap; on-call, upgrades and capacity planning for a stateful cluster are ~1–2 engineers; break-even needs numbers.',
      },
      { criterion: 'Guardrails', signal: 'Budgets/alerts on series count, CI checks, per-team cost attribution.' },
    ],
    modelAnswer: (
      <p>
        Cut cardinality first (usually 50–80% of the bill), then compare per-metric vendor vs per-sample managed Prometheus with the
        real series count; self-host only with a platform team.
      </p>
    ),
  },
];

export const mcq: MultipleChoiceExercise = {
  id: `${CH}-truths`,
  kind: 'mcq',
  difficulty: 'warmup',
  title: 'Metrics storage truths',
  prompt: 'Which statements about metrics storage are true?',
  options: [
    {
      id: 'avg-p99',
      text: 'Averaging each pod’s p99 gives the fleet p99 if every pod reports.',
      explanation: 'Wrong: quantiles don’t average; aggregate histogram buckets, then compute the quantile.',
    },
    {
      id: 'xor',
      text: 'In Gorilla’s XOR encoding, a value identical to the previous one is stored in a single bit.',
      correct: true,
      explanation: 'About half of Facebook’s values compressed to one bit.',
    },
    {
      id: 'churn-linger',
      text: 'A series whose pod was deleted stops using ingester memory at its next scrape.',
      explanation: 'Wrong: it stays in the head for 1–3 h until the block is cut and head GC runs.',
    },
    {
      id: 'label-math',
      text: 'Adding a label with 2,000 values to a 14-series histogram on 1,000 hosts adds about 28 million series.',
      correct: true,
      explanation: '1,000 × 14 × 1,999.',
    },
    {
      id: 'ds-savings',
      text: 'Downsampling to 5-minute aggregates cuts storage roughly 20× compared with 15 s raw data.',
      explanation: 'Wrong: each downsampled point keeps several aggregates (count, sum, min, max…), so savings are closer to 4×; the win is query cost.',
    },
  ],
};

// ===========================================================================
// §7 Readings

export interface Reading {
  title: string;
  source: string;
  url: string;
  extra?: { label: string; url: string };
  takeaway: string;
  note?: string;
}

export const READING_VERIFIED_ON = '2026-12';

export const readings: Reading[] = [
  {
    title: 'Gorilla: A Fast, Scalable, In-Memory Time Series Database',
    source: 'Pelkonen et al. (Facebook) · PVLDB 8(12), 2015',
    url: 'https://www.vldb.org/pvldb/vol8/p1816-teller.pdf',
    extra: { label: 'Summary read: The Morning Paper', url: 'https://blog.acolyer.org/2016/05/03/gorilla-a-fast-scalable-in-memory-time-series-database/' },
    takeaway:
      'Facebook kept the last 26 hours of 2 B+ series in RAM as a write-through cache in front of HBase, using delta-of-delta timestamps (96% in one bit) and XOR-encoded values (51% in one bit) for ~12× compression, which made reads >70× faster. It worked because monitoring queries overwhelmingly hit recent data and tolerate losing a few points, so durability could be relaxed in exchange for memory-speed reads.',
    note: 'The paper PDF was located by search and not read; the summary link was read.',
  },
  {
    title: 'Monarch: Google’s Planet-Scale In-Memory Time Series Database',
    source: 'Adams et al. (Google) · PVLDB 13(12), 2020',
    url: 'https://www.vldb.org/pvldb/vol13/p3181-adams.pdf',
    extra: { label: 'Abstract', url: 'https://research.google/pubs/monarch-googles-planet-scale-in-memory-time-series-database/' },
    takeaway:
      'Monarch stores data in memory and keeps Spanner, Bigtable and Colossus off its alerting path because those systems depend on Monarch for monitoring; zones work through outages of global components. Collection-time aggregation (delta buckets with an admission window) averaged 36 inputs per stored series, and 95% of its 6 M+ QPS were standing queries, showing that a monitoring system is designed around alert evaluation and cardinality reduction, not ad-hoc queries.',
  },
  {
    title: 'How Cloudflare runs Prometheus at scale',
    source: 'Cloudflare · 3 Mar 2023',
    url: 'https://blog.cloudflare.com/how-cloudflare-runs-prometheus-at-scale/',
    takeaway:
      '916 Prometheus servers hold ~4.9 B series (up to ~30 M per instance); a single metric with untrusted label values can OOM a server and take observability down with it. Cloudflare’s fix was layered limits (labels, lengths, per-scrape samples), patches that skip new series instead of failing whole scrapes, and CI checks that require spare capacity before series-adding changes merge.',
  },
  {
    title: 'How we scaled our new Prometheus TSDB Grafana Mimir to 1 billion active series',
    source: 'Marco Pracucci (Grafana Labs) · 2022',
    url: 'https://grafana.com/blog/2022/04/08/how-we-scaled-our-new-prometheus-tsdb-grafana-mimir-to-1-billion-active-series/',
    takeaway:
      'One billion series needed ~1,500 replicas, ~7,000 cores and 30 TiB RAM, with 3 B replicated series deduplicated to 1 B at compaction by a split-and-merge compactor. The wins came from removing synchronised work (jittered chunk writes cut ingester p99 from 45 s to 3 s), cheaper ring gossip (−90% CPU) and query sharding (~10× faster heavy queries).',
  },
  {
    title: 'M3: Uber’s Open Source, Large-scale Metrics Platform for Prometheus',
    source: 'Rob Skillington (Uber) · 7 Aug 2018',
    url: 'https://www.uber.com/blog/m3/',
    takeaway:
      'Uber left Graphite (manual resharding, no replication) and Cassandra (compaction cost unjustified for immutable metrics) for M3DB with Gorilla-derived compression, 3 replicas per region and no cross-region replication. Per-metric storage policies downsample at ingest (e.g. 10 s for 2 days, 1 m for 30 days, 1 h for 5 years), which is cheaper than downsampling via later compaction at 6.6 B series.',
  },
];

export const supplementaryReadings: Reading[] = [
  { title: 'Prometheus TSDB (Part 1): The Head Block', source: 'Ganesh Vernekar · 2020', url: 'https://ganeshvernekar.com/blog/prometheus-tsdb-the-head-block/', takeaway: 'Chunks of ≤120 samples, 2 h chunk range, mmapped full chunks and the 3 h block cut.' },
  { title: 'AMP service quotas', source: 'AWS documentation', url: 'https://docs.aws.amazon.com/prometheus/latest/userguide/AMP_quotas.html', takeaway: 'Active-series, ingestion, query-sample, rule and out-of-order quotas.' },
  { title: 'AMP pricing', source: 'AWS', url: 'https://aws.amazon.com/prometheus/pricing/', takeaway: 'Per-sample ingestion, storage and query-sample pricing.' },
  { title: 'CloudWatch pricing', source: 'AWS', url: 'https://aws.amazon.com/cloudwatch/pricing/', takeaway: 'Per-metric tiers; each unique dimension combination is a billed metric.' },
  { title: 'Timestream for LiveAnalytics availability change', source: 'AWS documentation', url: 'https://docs.aws.amazon.com/timestream/latest/developerguide/AmazonTimestreamForLiveAnalytics-availability-change.html', takeaway: 'Closed to new customers since 20 Jun 2025.' },
  { title: 'Google Cloud Observability pricing', source: 'Google Cloud', url: 'https://cloud.google.com/products/observability/pricing', takeaway: 'GMP per-sample tiers (tiers via search result).' },
  { title: 'Azure Monitor pricing', source: 'Microsoft', url: 'https://azure.microsoft.com/en-us/pricing/details/monitor/', takeaway: 'Units only; prices were blank to the fetcher.' },
  { title: 'Datadog pricing', source: 'Datadog', url: 'https://www.datadoghq.com/pricing/', takeaway: 'Custom metrics per host, counted hourly and pooled.' },
];

export const notCited =
  'Considered and not cited: Reinartz, “Writing a Time Series Database from Scratch” (fabxc.org, DNS failure at fetch) · Google SRE book Ch 6 (source book, not a reading) · Prometheus --query.max-samples default (confirmed via search of Debian-packaged docs) · Netflix Atlas, Datadog Husky, Bigtable OSDI 2006 (not fetched).';
