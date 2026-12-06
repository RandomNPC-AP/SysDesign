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
// §0 Why this exists (≤150 words) + Follow one request + How mechanics work

export interface WhyCard {
  label: string;
  tone: 'bad' | 'ok' | 'neutral';
  text: string;
}

export const whyThisExists: WhyCard[] = [
  {
    label: 'The wall',
    tone: 'bad',
    text: 'Synchronous cross-region Redis checks add 75–160 ms of ocean-crossing latency and turn a Redis blip into global downtime. Naive per-region counters allow N× overshoot, and wall-clock fixed windows allow 2× bursts across every :00 boundary.',
  },
  {
    label: 'The fix',
    tone: 'ok',
    text: 'Use sliding-window counters or token buckets (GCRA). Enforce locally at edge gateways (~0.1 ms) while an async loop syncs usage into drop ratios or quota shares, back configs with static stability, and bill from durable access logs.',
  },
  {
    label: 'When not to use it',
    tone: 'neutral',
    text: 'Single-region or modest-scale SaaS APIs rarely need global async coordination. Managed API Gateway throttling or one regional Redis Lua limiter—failing open with a local backstop—is plenty.',
  },
];

export interface TraceStep {
  step: string;
  title: string;
  latency: string;
  detail: string;
}

export const requestTrace: TraceStep[] = [
  {
    step: '01',
    title: 'Edge ingress',
    latency: 'eu-west PoP',
    detail: 'POST /v1/chat from tenant_42 hits the nearest Edge Gateway, which verifies the API key against locally cached signing keys.',
  },
  {
    step: '02',
    title: 'Local bucket check',
    latency: '~0.1 ms',
    detail: 'Gateway checks its in-memory token/GCRA bucket—or short-circuits immediately if a cached “over-limit until T” flag is active.',
  },
  {
    step: '03',
    title: 'Async quota sync',
    latency: 'every 100 ms–1 s',
    detail: 'In the background, gateways batch per-key usage to the aggregator and pull back an updated drop ratio or regional quota share.',
  },
  {
    step: '04',
    title: 'Forward or 429 + meter',
    latency: 'async log',
    detail: 'Allowed calls route upstream (rejected calls get 429 + Retry-After); every served call emits a durable access log for billing.',
  },
];

export type MechanicCategory = 'algorithms' | 'placement' | 'resilience' | 'control';

export const MECHANIC_CATEGORIES: { id: 'all' | MechanicCategory; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'algorithms', label: 'Algorithms' },
  { id: 'placement', label: 'Placement & Sync' },
  { id: 'resilience', label: 'Hot Keys & Failure' },
  { id: 'control', label: 'Config & Metering' },
];

export interface MechanicItem {
  id: string;
  category: MechanicCategory;
  title: string;
  tag: string;
  summary: string;
  definition: string;
  walkthrough: string;
  catchAtScale: string;
}

export const mechanics: MechanicItem[] = [
  {
    id: 'fixed-window',
    category: 'algorithms',
    title: 'Fixed window (2× boundary burst & :00 wave)',
    tag: '1 counter · 1 op',
    summary: 'Counts requests inside discrete wall-clock buckets like 12:00–12:01; resets to zero on the boundary.',
    definition:
      'Divides time into fixed-length buckets (e.g., 60 s) and increments one integer counter per key per bucket. When the clock ticks into the next minute, a brand-new counter starts at 0.',
    walkthrough:
      'tenant_42 has a 1,000 req/min limit. It sends 1,000 requests at 12:00:59 (bucket 12:00 hits 1,000, all admitted) and another 1,000 at 12:01:00 (bucket 12:01 starts at 0, all admitted). Result: 2,000 requests admitted in 2 seconds—2× the contracted rate.',
    catchAtScale:
      'Because every tenant’s bucket resets at the exact same :00 wall-clock second, throttled SDKs all retry in unison on the boundary, slamming backends with a synchronized wave every minute. Even offsetting per-key windows by hash(key) fixes the fleet wave but still allows 2× bursts per key.',
  },
  {
    id: 'sliding-log',
    category: 'algorithms',
    title: 'Sliding log',
    tag: 'O(L·W) memory · 3 ops',
    summary: 'Stores the exact timestamp of every admitted request in a sorted set and prunes old entries on every check.',
    definition:
      'Maintains a per-key sorted log of timestamps for every request admitted in the last W seconds. On each arrival, it removes timestamps older than now − W, counts the remainder, and admits only if count < L·W.',
    walkthrough:
      'For tenant_42 (limit 1,000/min), at 12:01:00.200 Redis runs ZREMRANGEBYSCORE (drop entries < 12:00:00.200), ZCARD (check remaining count), and ZADD (insert 12:01:00.200) inside one Lua script. Even a burst straddling :59 and :00 is capped at exactly 1,000 in any 60-second span.',
    catchAtScale:
      'Memory and CPU explode on high-volume keys: 1,000 req/s over a 60 s window stores 60,000 timestamps for a single key (~20 MB for 10k users at 500/day in Figma’s benchmark), and every check costs 3 store operations—including requests you end up rejecting.',
  },
  {
    id: 'sliding-counter',
    category: 'algorithms',
    title: 'Sliding-window counter',
    tag: '2 counters · 2 ops',
    summary: 'Approximates a true sliding window by weighting the previous bucket’s count by the remaining overlap.',
    definition:
      'Keeps only two integer counters per key: the completed previous window (prev) and the active current window (cur). It estimates the rolling rate as prev × (W − elapsed) / W + cur, assuming previous-window traffic was spread evenly.',
    walkthrough:
      'tenant_42 has a 1,000/min limit. It sent 700 requests during 12:00–12:01 (prev = 700). At 12:01:15 (elapsed = 15 s, so 45 s / 60 s = 75% of the previous window still overlaps), cur = 400. Estimated rolling count = 700 × 0.75 + 400 = 925 ≤ 1,000 → admit.',
    catchAtScale:
      'It is an approximation (exact only if the prior window was uniform), though Cloudflare measured just ~0.003% wrong decisions over 400M requests. In a multi-region fleet, accuracy is still dominated by counter placement—three uncoordinated sliding-window counters still admit 3×.',
  },
  {
    id: 'token-bucket-gcra',
    category: 'algorithms',
    title: 'Token bucket & GCRA',
    tag: '1 timestamp · O(1)',
    summary: 'Refills allowance continuously at rate L up to an explicit burst cap; GCRA collapses the bucket to a single timestamp.',
    definition:
      'A token bucket adds tokens continuously at rate L up to a ceiling B (burst capacity) and removes 1 token (or cost C) per request. Generic Cell Rate Algorithm (GCRA) is mathematically identical but stores just one number: TAT (Theoretical Arrival Time), the earliest time the bucket will be empty again.',
    walkthrough:
      'tenant_42 gets 10 req/s (emission interval T = 100 ms) with burst tolerance τ = 500 ms (5 extra calls). Each call advances TAT = max(now, TAT) + 100 ms; if TAT − now > 500 ms, return 429. Let’s Encrypt switched from MariaDB counts to Redis + GCRA storing one TAT per key and cut DB ops by 80%.',
    catchAtScale:
      'Without an atomic Lua script or compare-and-swap, concurrent gateways read the same stale token count/TAT and double-admit. And like every single-counter algorithm, GCRA only governs one counter—running an independent bucket per region multiplies both steady rate and burst by N.',
  },
  {
    id: 'placement-central-regional',
    category: 'placement',
    title: 'Central store vs. Regional counters (L, L÷N, rebalanced shares)',
    tag: 'Placement dominates',
    summary: 'Deciding where counters live drives latency, availability, and overshoot far more than algorithm choice.',
    definition:
      'A central store puts one shared counter in a single region; regional stores keep a local counter per region, either giving each region the full limit L, a static L ÷ N slice, or dynamically rebalanced shares (the escrow pattern introduced in ddia-06).',
    walkthrough:
      'tenant_42 (limit 1,000/s) sends 60% of calls to us-east, 30% to eu-west, 10% to ap-northeast. Central (us-east) adds ~75 ms to EU and ~160 ms to AP. Full L per region admits up to 3,000/s (3×). Static L ÷ 3 (333/s each) falsely rejects 267/s in us-east while ap-northeast wastes 233/s. Proportional shares rebalance to 600 / 300 / 100 every 10–60 s with ~1 ms regional checks.',
    catchAtScale:
      'Central stores turn one Redis shard or WAN link into a global outage amplifier. Regional proportional shares freeze during a network partition or region failover (stranding the lost region’s slice until the next rebalance), so you must keep a floor per region and tune rebalance cadence.',
  },
  {
    id: 'local-async-sync',
    category: 'placement',
    title: 'Local enforcement + async sync (Uber drop ratio & lag overshoot)',
    tag: '0 ms RTT · bounded lag',
    summary: 'Gateways decide in memory and batch usage counts asynchronously; an aggregator pushes back a drop ratio.',
    definition:
      'Every gateway admits or drops traffic locally in memory (~0.1 ms, zero remote RTT). Every 100 ms–1 s, gateways send batched per-key counts to a regional/global aggregator, which computes a drop ratio p = max(0, (actual − limit) / actual) and pushes it back.',
    walkthrough:
      'tenant_42 (plan 1,000/s) suddenly spikes to 10,000/s across 600 gateways. During the 2 s enforcement lag before the new drop ratio arrives, gateways admit roughly (10,000 − 1,000) × 2 s = 18,000 excess requests. Once synced, the aggregator pushes p = (10,000 − 1,000) / 10,000 = 0.90, so every gateway drops 90% locally.',
    catchAtScale:
      'A sudden 100× spike can flood the backend during that 1–3 s lag window unless each gateway also runs a conservative local backstop (e.g., 2× fair share per gateway) and the backend has M23 load shedding behind it. State the overshoot bound (e.g., “≤ 5% steady-state, ≤ 3 s spike enforcement”) as an explicit SLO.',
  },
  {
    id: 'hot-keys-overlimit-cache',
    category: 'resilience',
    title: 'Limiter hot keys & caching over-limit decisions',
    tag: '1 key = 1 shard',
    summary: 'Rejected traffic still hits Redis unless gateways cache the “over limit until T” decision locally.',
    definition:
      'In a sharded Redis cluster, all requests for one tenant hash to a single shard. Even requests that are going to be rejected with 429 still require a store read/write—so the abusive client you are trying to block becomes your limiter’s hottest key.',
    walkthrough:
      'A runaway script from tenant_42 sends 50,000 req/s against a sliding log (3 ops/check) = 150,000 ops/s on one Redis shard rated for 100,000 ops/s (ρ = 1.5). Every innocent tenant hashed to that same shard starts timing out. Caching “tenant_42 over limit until window end T” in gateway RAM drops shard load from 150k ops/s to nearly zero until T.',
    catchAtScale:
      'Adding more Redis shards does not split a single hot key. Local over-limit caching works cleanly for fixed/sliding windows with a known reset time, and pairs with short TTLs (or Uber/Databricks async batching) so legitimate recovery isn’t delayed if the tenant’s plan is raised mid-window.',
  },
  {
    id: 'fail-open-vs-closed',
    category: 'resilience',
    title: 'Fail-open vs. fail-closed per limit class',
    tag: 'Classify every limit',
    summary: 'Never pick one failure mode globally: protective limits fail open with a backstop; abuse/spend limits fail closed.',
    definition:
      'When the limiter store times out or disconnects, fail-open admits the request unchecked (preserving API availability at the cost of temporary overshoot), while fail-closed returns 429/503 (preserving the cap at the cost of turning a limiter outage into an API outage).',
    walkthrough:
      'On standard read/write APIs, Stripe wraps every Redis limiter call in a short timeout (~10–20 ms) and catches all errors to fail open, backed by a per-process local bucket and M23 load shedding downstream. On OTP SMS sends, login attempts, or capped LLM spend, failing open could burn $50k in minutes—so those rules fail closed or fall back to a tiny local budget.',
    catchAtScale:
      'A 2-second limiter timeout is a hidden latency amplifier even under fail-open: every request stalls 2 s waiting for a dead Redis before failing open, exhausting gateway worker pools. Keep limiter timeouts an order of magnitude below the API deadline and alert on fail-open admit rate.',
  },
  {
    id: 'control-plane-static-stability',
    category: 'control',
    title: 'Control-plane config push & static stability',
    tag: 'Staged + LKG cache',
    summary: 'Treat limit configs like production code deploys: validate, roll out region-by-region with auto-rollback, and never expire last-known-good rules.',
    definition:
      'The control plane distributes plan limits and rules to the data-plane gateway fleet. Static stability means gateways keep enforcing their last-known-good (LKG) config indefinitely in memory/disk if the control plane becomes unreachable.',
    walkthrough:
      'An operator accidentally pushes L × 0.01 (10 req/s instead of 1,000 req/s). With an all-at-once push, all three regions reject 99% of traffic within 2 seconds. With a staged canary rollout, only us-east gets v2; when rejections cross a 20% guard rail during the bake window, the controller auto-reverts us-east and eu-west / ap-northeast never see the bad push.',
    catchAtScale:
      'If gateways attach a 30-second TTL to cached limit configs, a routine control-plane outage or network partition turns into a fleet-wide data-plane outage 30 seconds later when every gateway drops its rules and hits its fail-open/closed path.',
  },
  {
    id: 'cost-weighted-metering',
    category: 'control',
    title: 'Cost-weighted / LLM token limits & access-log metering',
    tag: 'Cost ≠ count · Log = bill',
    summary: 'Weight expensive calls by tokens or query complexity, and always compute billing from durable access logs rather than Redis counters.',
    definition:
      'Cost-weighted limiting deducts variable work units (LLM prompt + completion tokens, GraphQL query complexity, or scanned bytes) instead of 1 per HTTP call. Usage metering is a separate durable pipeline built from gateway access logs—not from the limiter’s in-memory counters.',
    walkthrough:
      'For POST /v1/chat, output tokens aren’t known until streaming finishes. The gateway reserves an estimate (prompt + max_tokens) on ingress, debits actual tokens on completion (letting the bucket briefly go negative to remember overage, as in Databricks’ design), and refunds unused tokens. Meanwhile, the gateway emits an access log with request_id + exact tokens for idempotent hourly billing.',
    catchAtScale:
      'Billing from Redis limiter counters breaks in four ways: keys expire after each window, fail-open admits never touch Redis, Redis failovers drop recent increments, and you have zero request-level audit trail when an Enterprise customer disputes an invoice.',
  },
];

// ===========================================================================
// §1 brief

export const coreProblem: string[] = [
  'A rate limiter answers one question per request: has this key used its allowance in the recent window? On one machine that is a counter in memory. A global API gateway has hundreds of gateway processes in several regions, and a client’s requests land wherever DNS, anycast and connection balancing put them (SRE Ch 19–20). Every design then trades four quantities against each other.',
];

export const quantities = [
  { name: 'Accuracy', text: 'How far admitted traffic can exceed the plan (overshoot) or fall short of it (false rejections).' },
  { name: 'Added latency', text: 'Whether each request waits for a remote counter, possibly in another region.' },
  {
    name: 'Limiter load',
    text: 'Every request, including the ones that will be rejected, becomes store operations on the key’s shard; the abusive tenant you are limiting is also your limiter’s hottest key.',
  },
  {
    name: 'Failure behaviour',
    text: 'When the counter store, a region link or the config service fails, the limiter must fail open (admit unchecked, overshoot) or fail closed (reject, turning a limiter outage into an API outage).',
  },
];

export const coreClose =
  'The algorithm (fixed window, sliding log, sliding-window counter, token bucket/GCRA) decides the shape of what is admitted within one counter. The placement (one central store, a store per region, local decisions with async aggregation) decides how many counters exist, and that dominates every number above.';

export const needTable = [
  {
    need: 'Enforce “1,000/min”',
    naive: 'Fixed 60 s window on wall-clock minutes',
    breaks: '2× the limit in 2 s across a boundary; every tenant’s window resets at :00 together',
    works: 'Sliding-window counter (two counters, weighted; Cloudflare measured ~0.003% wrong decisions) or token bucket / GCRA (one timestamp)',
  },
  {
    need: 'One global limit across regions',
    naive: 'Central Redis checked synchronously by every gateway',
    breaks: 'Cross-region RTT on every request (≈ 75–160 ms indicative); one region’s failure or a partition fails the limiter for all',
    works: 'Regional counters with allocated shares (escrow, B2), or local decisions + async aggregation with a stated overshoot SLO',
  },
  {
    need: 'Survive the limiter failing',
    naive: '`catch → 429` (“never exceed a plan”)',
    breaks: 'A Redis blip becomes a full API outage for every tenant',
    works: 'Fail open by default with a local backstop limit; fail closed only for abuse/cost limits (OTP sends, signups, LLM spend)',
  },
  {
    need: 'Survive the abusive tenant',
    naive: 'Check the store on every request',
    breaks: '50k req/s of rejected traffic is 50–150k ops/s on one shard; innocent tenants on that shard time out',
    works: 'Cache the “over limit until T” decision at the gateway (Cloudflare), local batching (Databricks), token bucket over sliding log (1 op, O(1) memory)',
  },
  {
    need: 'Change a plan limit',
    naive: 'Admin UI writes config, pushed to all gateways at once',
    breaks: 'A typo is a global outage in seconds; a gateway that can’t fetch config rejects everything',
    works: 'Validated config, staged regional rollout with automatic rollback, last-known-good on the data plane (static stability)',
  },
  {
    need: 'Bill for usage',
    naive: 'Read the limiter’s Redis counters at month end',
    breaks: 'Counters expire with their windows, miss fail-open admits, double up across regions',
    works: 'Durable gateway access logs → metering pipeline; reconcile with limiter decisions as a check, not as the source',
  },
];

export const lenses = [
  {
    lens: 'FAANG',
    text: 'A global rate-limit service at millions of RPS cannot make a remote call per request; gateways decide locally and a control loop aggregates counts every 100 ms–1 s (Databricks, Uber), so overshoot is a stated SLO (e.g. “≤ 5% over plan, enforced within 3 s”), not a bug.',
  },
  {
    lens: 'Data / Infra',
    text: 'Usage metering for billing comes from durable gateway access logs and must reconcile with what the limiter allowed: fail-open admits and regional double allowance are billable traffic the limiter never counted.',
  },
  {
    lens: 'SaaS',
    text: 'Per-plan limits in one Redis with fail-open: the algorithm hardly matters, the noisy tenant does. Its hot key saturates the limiter shard it shares with everyone else, and requests of very different cost count as “1”.',
  },
];

export const naive = [
  {
    claim: '“Pick the right algorithm and you’re done.”',
    why: 'The textbook algorithm debate (fixed window vs. sliding log vs. token bucket, Alex Xu Ch 4) only governs what happens inside a single counter. In multi-region production, where counters live dominates accuracy: Azure API Management’s docs state rate limits are counted independently per regional gateway while quotas are global (verified Dec 2026); Cloud Armor enforces thresholds separately per region and recommends them “for abuse mitigation… not strict quotas or licensing” (verified Dec 2026); Cloudflare’s rate-limiting rules keep counters per data center (verified Dec 2026). Even an exact sliding log per region still lets a multi-region client consume up to N× its plan.',
  },
  {
    claim: '“A central Redis is simple and exact.”',
    why: 'Putting every gateway behind one synchronous Redis adds network hops to every single API call and turns Redis into a global availability bottleneck. Databricks originally ran Envoy → a ratelimit service → one Redis with fixed windows and hit unacceptable tail latency (two extra hops adding 10–20 ms P99 inside a single cloud), a throughput ceiling, and a single point of failure (verified, Databricks 2025). Uber pulled Redis-backed limiters out of the request path and watched P99.5 drop from several hundred ms to tens of ms on key endpoints (verified, Uber 2026).',
  },
  {
    claim: '“Local limits are just L ÷ servers.”',
    why: 'Dividing a tenant’s limit evenly across gateways or regions only works if incoming requests are distributed uniformly—and real traffic almost never is. The AWS Builders’ Library shows how long-lived HTTP/2 connections, connection pooling, and DNS caching pin a customer’s traffic to a subset of hosts or regions (verified). Under a 60/30/10 regional split with static L ÷ 3 slices, a tenant sitting right at its global plan gets falsely rejected in us-east while ap-northeast leaves two-thirds of its slice unused.',
  },
  {
    claim: '“Async sync is approximate, so it’s wrong.”',
    why: 'Asynchronous aggregation is approximate on purpose, and the error is mathematically bounded by the sync interval rather than unbounded. Uber’s control loop recomputes a per-key drop ratio (actual − limit) / actual every second—accepting 2–3 s of enforcement lag—while Databricks batches counts every 100 ms and caps overshoot within a stated tolerance such as 5% (both verified). Senior/Staff engineers turn that trade-off into an explicit overshoot SLO instead of pretending global exactness is free.',
  },
  {
    claim: '“Fail closed is the safe choice.”',
    why: 'Rejecting requests whenever the limiter errors protects the plan cap at the worst possible price: a brief Redis failover or network hiccup instantly becomes a 100% API outage for every paying customer. Stripe’s first rule is that rate-limiting code must never break the API—wrap every call with tight timeouts and catch exceptions to fail open (verified, Stripe 2017). Reserve fail-closed (or a tight local budget) strictly for abuse or direct-cost limits like SMS OTPs, signups, and paid LLM spend.',
  },
  {
    claim: '“The limiter is cheap.”',
    why: 'Even a well-sharded Redis limiter introduces subtle distributed-state bugs once you add replicas, clock reads, and high-throughput keys. When GitHub migrated from Memcached to sharded, replicated Redis, they hit two production traps: a Reset header that wobbled by a second because it mixed two separate clock reads, and clients getting 429 while headers claimed 5,000 remaining because the check read a lagging replica while the increment hit a primary that had already expired the window (verified, GitHub 2021).',
  },
];

export const tradeoffs = [
  {
    title: 'Accuracy vs latency vs availability (placement)',
    mid: '“Put a Redis cluster in front with INCR and EXPIRE; it’s atomic, so it’s exact.”',
    signal:
      'Chooses counter placement based on how expensive overshoot actually is. Central = exact per key, but pays cross-region RTT (75–160 ms) and creates a global SPOF; regional = ~1 ms checks and partition-tolerant, but causes N× overshoot unless quota shares are dynamically rebalanced (escrow, ref ddia-06); local + async sync = ~0 ms added latency with bounded overshoot ≈ (spike − limit) × enforcement lag. Explicitly states an overshoot SLO and derives the sync interval and local backstop from it.',
  },
  {
    title: 'Fail-open vs fail-closed, per limit',
    mid: 'Picks a single failure policy globally for the entire gateway.',
    signal:
      'Separates limits by blast radius: protective limits (backend fairness, plan rate caps) fail open with a conservative local per-gateway backstop—relying on M23’s load shedding downstream to protect servers—while direct-cost or abuse limits (OTP SMS, signups, password attempts, capped LLM spend) fail closed or drop to a small local allowance. Sets limiter timeouts far below the request deadline (10–20 ms) so a slow store never stalls gateway threads.',
  },
  {
    title: 'Count requests vs count cost (the noisy tenant)',
    mid: '“Give each pricing tier N requests per minute.”',
    signal:
      'Recognizes that noisy tenants break systems through unequal request cost (a 1 MB scan vs. a 1 KB lookup; a 100k-token LLM prompt vs. 100 tokens), long-held concurrency, and hammering the limiter’s own hot shard—not raw request count. Combines cost-weighted limits (Cloudflare complexity rules, APIM llm-token-limit), per-tenant concurrency limits (Stripe), gateway-cached over-limit decisions, and access-log billing.',
  },
];

// ===========================================================================
// §3 Matrix

export const criteria: TradeoffCriterion[] = [
  { key: 'algorithm', label: 'Algorithm', description: 'Token bucket, sliding window, fixed window, counter' },
  { key: 'scope', label: 'Counter scope', description: 'Per node / per region or PoP / global' },
  { key: 'accuracy', label: 'Accuracy (vendor’s words)', description: 'Best effort, approximate, exact when synchronous' },
  { key: 'failure', label: 'When the limiter can’t decide', description: 'Fail open / closed / configurable' },
  { key: 'costAware', label: 'Cost-weighted limits', kind: 'boolean', description: 'Can count something other than 1 per request' },
  { key: 'gotcha', label: 'Gotcha', description: 'The operational trap' },
  { key: 'ops', label: 'Ops ease', kind: 'rating', description: '5 = nothing to run' },
];

export const options: TradeoffOption[] = [
  {
    id: 'apigw',
    name: 'API Gateway throttling + usage plans',
    provider: 'aws',
    category: 'Managed gateway',
    values: {
      algorithm: 'Token bucket (rate + burst) (verified)',
      scope: 'Account per Region; stage/method; per API key via usage plans (verified)',
      accuracy: '“Best-effort… targets rather than guaranteed request ceilings” (verified)',
      failure: 'Managed (n/a)',
      costAware: false,
      gotcha:
        'Account default 10,000 RPS / 5,000 burst shared by all APIs in a Region (2,500/1,250 in newer Regions) (verified); usage-plan quotas are not a billing meter',
      ops: 5,
    },
    notes: (
      <>
        <em>(verified Dec 2026)</em> Uses a token bucket over “rate and burst… against all APIs in your account, per Region”; AWS
        explicitly frames throttles and quotas as <strong>best-effort targets</strong> rather than hard contractual walls.
        Requests are evaluated from most specific to broadest: per-client/per-method usage plan → per-method stage limit → account
        per Region → AWS Regional limit. Default account ceiling is <strong>10,000 RPS with a 5,000-request burst bucket</strong>{' '}
        (2,500 / 1,250 in newer Regions such as Milan, Jakarta, UAE, Zurich), and the burst ceiling is set by AWS rather than
        independently requestable. Because all APIs in an account share one regional bucket, one noisy API can throttle sibling
        APIs unless isolated; treat usage plans as protective throttles (returning <code>429 Too Many Requests</code>), never as
        an exact billing meter.
      </>
    ),
  },
  {
    id: 'aws-waf',
    name: 'AWS WAF rate-based rules',
    provider: 'aws',
    category: 'Edge / WAF',
    values: {
      algorithm: 'Rolling count over an evaluation window (unverified)',
      scope: 'Per web ACL, aggregated by key (IP, header, etc.) (unverified)',
      accuracy: 'Approximate; detection lags by tens of seconds (unverified)',
      failure: 'Managed',
      costAware: false,
      gotcha: 'Built for abuse blocking, not plan quotas; minimum limits and windows are coarse (unverified)',
      ops: 5,
    },
    notes: (
      <>
        <em>(unverified)</em> Tracks a rolling request count per aggregation key (source IP, forwarded IP, header, query string,
        or custom key) over a coarse evaluation window, with blocking lagging a threshold breach by tens of seconds. Great for
        shedding abusive floods at the edge in front of CloudFront, ALB, or API Gateway before they ever reach your app or Redis
        shards—not suitable for tight per-plan SaaS quotas.
      </>
    ),
  },
  {
    id: 'apim',
    name: 'Azure API Management rate-limit-by-key / quota-by-key',
    provider: 'azure',
    category: 'Managed gateway',
    values: {
      algorithm: 'Classic tiers: sliding window; v2 tiers: token bucket (verified)',
      scope: 'Rate limits per regional gateway; quotas global per instance (verified)',
      accuracy: '“Never completely accurate” (verified)',
      failure: 'Managed',
      costAware: true,
      gotcha:
        'Multi-region: each region enforces the full rate limit; v2 counters sharing a key must use identical settings; by-key policies not in Consumption tier (verified)',
      ops: 4,
    },
    notes: (
      <>
        <em>(verified Dec 2026)</em> Classic tiers run a <strong>sliding window</strong>, while v2 tiers use a{' '}
        <strong>token bucket</strong> whose starting burst equals the call limit (for example,{' '}
        <code>calls=&quot;6&quot; renewal-period=&quot;60&quot;</code> gives a burst of 6 and refills at 0.1 calls/s). Microsoft
        warns that “because of the distributed nature of throttling architecture, rate limiting is never completely accurate.” The
        critical multi-region nuance: <strong>each regional gateway keeps its own separate rate-limit counter</strong> (allowing
        up to N× across N regions), whereas <code>quota</code>/<code>quota-by-key</code> use <strong>one global counter</strong>{' '}
        per APIM instance (which may briefly over-admit after compute restarts). Neither <code>rate-limit-by-key</code> nor{' '}
        <code>quota-by-key</code> exists in the Consumption tier. For AI workloads, <code>llm-token-limit</code> counts tokens
        per minute against model backends. Service-level capacity 429s are enforced separately.
      </>
    ),
  },
  {
    id: 'afd-waf',
    name: 'Azure Front Door WAF rate limiting',
    provider: 'azure',
    category: 'Edge / WAF',
    values: {
      algorithm: 'Fixed window (1 or 5 min) (unverified)',
      scope: 'Per Front Door edge location / server (unverified)',
      accuracy: 'Approximate; per-location counting (unverified)',
      failure: 'Managed',
      costAware: false,
      gotcha: 'A client spread over many edges can exceed the threshold several times over (unverified)',
      ops: 5,
    },
    notes: (
      <>
        <em>(unverified)</em> Enforces custom 1-minute or 5-minute fixed-window rules independently at each edge location. Because
        edge PoPs do not share counters globally, a botnet or multi-region caller routed across several PoPs can multiply its
        effective threshold. Use it as a first-line edge shield, and enforce customer plan limits in APIM behind it.
      </>
    ),
  },
  {
    id: 'cloud-armor',
    name: 'Cloud Armor rate limiting (throttle / rate-based ban)',
    provider: 'gcp',
    category: 'Edge / WAF',
    values: {
      algorithm: 'Threshold count per interval (10 s – 3,600 s) (verified)',
      scope: 'Independently per region with backends (verified)',
      accuracy: 'Approximate; “not… strict quotas or licensing” (verified)',
      failure: 'Managed',
      costAware: false,
      gotcha: 'Multi-region service can admit ~threshold per region; ban thresholds ≤ 10,000; deny codes 403/404/429/502 (verified)',
      ops: 5,
    },
    notes: (
      <>
        <em>(verified Dec 2026)</em> Offers two enforcement actions: <strong>throttle</strong> (cap traffic at the threshold for
        the interval) and <strong>rate-based ban</strong> (block excess traffic for <code>ban_duration_sec</code>, optionally with
        a higher <code>ban_threshold_count</code>). You can key on up to three combined attributes (ALL, IP, XFF_IP, USER_IP,
        HTTP_HEADER, HTTP_COOKIE, HTTP_PATH, SNI, REGION_CODE, ASN, TLS JA3/JA4; values truncated at 128 bytes). Throttle
        thresholds span 1–1,000,000, ban thresholds 1–10,000, and intervals 10–3,600 s. Because{' '}
        <strong>thresholds apply independently in every region</strong> and counts are approximate, Google explicitly recommends
        Cloud Armor for abuse protection and availability—not strict customer quotas or licensing enforcement.
      </>
    ),
  },
  {
    id: 'apigee',
    name: 'Apigee SpikeArrest + Quota',
    provider: 'gcp',
    category: 'Managed gateway',
    values: {
      algorithm: 'SpikeArrest: smoothing or effective count; Quota: counter (verified)',
      scope: 'SpikeArrest per message processor (not coordinated); Quota synchronized (verified)',
      accuracy: 'Quota exact only when synchronous; SpikeArrest counts in a non-replicated cache (verified)',
      failure: 'Managed',
      costAware: true,
      gotcha: 'SpikeArrest is a smoother, not a quota; async Quota can slightly exceed the limit (verified)',
      ops: 4,
    },
    notes: (
      <>
        <em>(verified Dec 2026)</em> Separates burst smoothing from contractual quotas. <strong>SpikeArrest</strong> smooths
        short traffic spikes inside each message processor using a non-replicated best-effort Redis cache (lost on restart, not
        coordinated globally)—put it first in PreFlow to shield backends. <strong>Quota</strong> tracks longer per-app/developer
        allowances in Cassandra and syncs across message processors; only <strong>synchronous</strong> Quota is exact across
        regions (at higher latency), while async Quota can slightly overshoot. Both return <code>429</code>, and{' '}
        <code>LLMTokenQuota</code> adds token-based counting for AI endpoints.
      </>
    ),
  },
  {
    id: 'envoy',
    name: 'Envoy local + global rate limit (Lyft ratelimit, RLQS)',
    provider: 'oss',
    category: 'Self-hosted',
    values: {
      algorithm: 'Local token bucket + external gRPC service (Redis-backed reference) (verified)',
      scope: 'Local per Envoy; global per RLS store; RLQS assigns quota buckets (verified)',
      accuracy: 'Global exact-ish per check; local approximate (verified design)',
      failure: '`failure_mode_deny` false → allow and count `failure_mode_allowed` (verified behaviour; default inferred)',
      costAware: false,
      gotcha: 'Recommended two-stage: local absorbs bursts, global refines (verified); RLQS has no OSS server (verified)',
      ops: 2,
    },
    notes: (
      <>
        <em>(verified Dec 2026)</em> Envoy recommends a two-stage pattern: an in-process <strong>local token bucket</strong> on
        each proxy absorbs sudden bursts that would otherwise melt a central limiter, while a <strong>global gRPC filter</strong>{' '}
        (commonly backed by Lyft’s Go + Redis reference server) refines fleet-wide limits. Setting{' '}
        <code>failure_mode_deny = true</code> returns <code>500</code> if the rate-limit service errors; leaving it false fails
        open and increments <code>failure_mode_allowed</code> (effective default is fail-open; exact default inferred from docs).
        Over-limit calls get <code>429</code> plus <code>x-envoy-ratelimited</code> (<code>Retry-After</code> is opt-in). Envoy’s
        newer RLQS protocol pushes dynamic quota buckets from periodic reports, but you must build or buy the server—no OSS RLQS
        server ships today.
      </>
    ),
  },
  {
    id: 'kong',
    name: 'Kong Gateway rate limiting',
    provider: 'oss',
    category: 'Self-hosted',
    values: {
      algorithm: 'Fixed windows (Advanced: sliding or fixed) (verified)',
      scope: '`local` per node · `cluster` in Kong DB · `redis` shared (verified)',
      accuracy: '`cluster`/`redis` accurate only with `sync_rate = 0` (verified)',
      failure: 'Configurable fault tolerance (unverified default)',
      costAware: false,
      gotcha: '`local` drifts as nodes are added; `cluster` costs a DB read+write per request and is unsupported in hybrid/Konnect (verified)',
      ops: 3,
    },
    notes: (
      <>
        <em>(verified Dec 2026)</em> Three storage policies map directly to placement trade-offs: <code>local</code> keeps
        in-memory counters per gateway node (zero latency, but effective limits grow as you autoscale nodes unless a
        consistent-hashing LB pins keys); <code>cluster</code> reads and writes Kong’s own database on every request (heavy DB
        load and unavailable in Hybrid/Konnect deployments); <code>redis</code> shares counters across nodes. Shared policies are
        exact only with <code>sync_rate = 0</code> (synchronous per request); setting e.g. <code>0.1</code> switches to async
        batching (10 syncs/s). Rate Limiting Advanced adds multi-window limits, sliding windows, and Redis Cluster/Sentinel.
        Fault-tolerance default <em>(unverified)</em>.
      </>
    ),
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare rate limiting rules',
    provider: 'oss',
    category: 'Edge / WAF',
    values: {
      algorithm: 'Counter per characteristic set over a period (verified)',
      scope: 'Per data center (co-located DCs share) (verified)',
      accuracy: 'No global counter; per-DC (verified)',
      failure: 'Managed',
      costAware: true,
      gotcha: 'A client spread across DCs is counted separately; Workers subrequests may count twice (verified)',
      ops: 5,
    },
    notes: (
      <>
        <em>(verified Dec 2026)</em> “Each data center maintains its own counters” (only co-located DCs share state), relying on
        anycast routing to keep a given client pinned to one PoP most of the time. Enterprise complexity-based rules let an origin
        response header charge a variable score (1–1,000,000) instead of 1 per request—ideal for GraphQL or heavy search calls.
        Compare this with Cloudflare’s 2017 architecture (Reading 2): per-PoP memcache counters, weighted sliding-window
        approximation, and a cached mitigation flag at the edge so abusive traffic stops hitting the counters. Tagged{' '}
        <code>oss</code> because the matrix has no non-hyperscaler SaaS provider category.
      </>
    ),
  },
  {
    id: 'redis-diy',
    name: 'DIY Redis (Lua token bucket / GCRA, sliding-window counter)',
    provider: 'oss',
    category: 'Self-hosted',
    values: {
      algorithm: 'Any; GCRA stores one timestamp (verified via Let’s Encrypt)',
      scope: 'Wherever you put it',
      accuracy: 'Exact only with atomic scripts on the primary (verified via GitHub)',
      failure: 'Yours to choose (Stripe: open) (verified)',
      costAware: true,
      gotcha: 'Replica reads + primary expiry give wrong answers; hot keys; Redis becomes a request-path dependency (verified via GitHub, Databricks)',
      ops: 2,
    },
    notes: (
      <>
        The workhorse choice for single-region SaaS APIs. Run a single atomic Lua script (token bucket, GCRA’s single timestamp,
        or sliding-window counter) so concurrent gateways cannot race on read-modify-write. Always read and write the{' '}
        <strong>primary</strong> shard for limit decisions (preventing GitHub’s stale-replica bug), compute reset timestamps in a
        single clock domain, wrap calls in a 10–20 ms timeout that fails open with a local per-instance backstop (Stripe), and
        cache over-limit flags in app memory so abusive keys stop hammering Redis. Let’s Encrypt moved from MariaDB row counts to
        Redis + GCRA and cut MariaDB operations by 80% <em>(verified)</em>.
      </>
    ),
  },
];

export const matrixFootnote =
  'Indicative; verify against current vendor docs. “Verified Dec 2026” means read from the vendor’s documentation on the spec date; (unverified) cells need a check before shipping.';

// ===========================================================================
// §4 AI angle

export interface AiRow {
  concept: string;
  text: string;
}

export const aiRows: AiRow[] = [
  {
    concept: 'Tokens, not requests',
    text: 'An LLM call with a 100k-token context window burns roughly 1,000× the GPU compute of a 100-token prompt, so raw requests-per-minute limits miss the real bottleneck. Gateways enforce both RPM and TPM (tokens per minute): Azure APIM’s llm-token-limit (token bucket on v2 tiers) and Apigee’s LLMTokenQuota count tokens directly (verified), while Cloudflare complexity-based rules read a variable cost back from an origin response header (verified).',
  },
  {
    concept: 'Cost is unknown until the response ends',
    text: 'You know prompt tokens on ingress, but output tokens only finish counting after the last streamed chunk. Admit calls using a conservative reservation (prompt tokens + max_tokens), reconcile with actual usage on completion, refund unused reservation, and allow the token bucket to go temporarily negative so overage is paid back before the next call—Databricks’ token bucket explicitly “remembers overage” by going negative for this reason (verified).',
  },
  {
    concept: 'Fail-closed for spend, fail-open for capacity',
    text: 'A tenant’s monthly LLM dollar cap is a direct-cost limit: if the limiter store goes dark, failing completely open lets a buggy loop rack up huge GPU bills, so fall back to a small local per-gateway budget instead. By contrast, a per-GPU-pool throughput cap is protective—fail open and let M23’s backend concurrency limits and load shedding protect the inference servers.',
  },
  {
    concept: 'Global quotas across inference regions',
    text: 'GPU capacity (Provisioned Throughput Units, reserved H100 pools) is provisioned per region, not globally pooled. Slice a customer’s global TPM into regional shares and rebalance proportionally every 10–60 s (escrow / Proportional mode) instead of granting the full TPM limit in every region (the default APIM and Cloud Armor behavior).',
  },
  {
    concept: 'Agents multiply keys',
    text: 'A single user prompt to an autonomous agent can fan out into dozens of nested tool calls and sub-model invocations. Enforce limits at both the per-call and per-run/per-user scopes, and return standard Retry-After headers so agent frameworks back off cleanly rather than entering a tight retry storm.',
  },
  {
    concept: 'Metering for billing',
    text: 'Customer invoices for prompt and completion tokens must be aggregated from durable gateway/inference logs deduplicated by request ID and reconciled daily against limiter decisions—never summed from expiring Redis limiter counters, which miss fail-open admits and leave no audit trail.',
  },
];

// ===========================================================================
// §5 RFC

export const doc: DesignDoc = {
  title: 'RFC-812: Plan-Based Rate Limiting for Public API v3',
  author: 'Priya Natarajan, API Platform',
  status: 'In review',
  date: '2026-11-30',
  reviewers: ['SRE', 'Billing', 'Security', 'Developer Experience'],
  sections: [
    {
      heading: 'Context',
      blocks: [
        {
          type: 'p',
          content: [
            'Public API v3 launches in us-east, eu-west and ap-northeast in January with three plans: Free, Team and Enterprise. ',
            'Each plan has a per-minute request limit, and Enterprise contracts promise that limit as a committed capacity. ',
            'Last quarter one integration partner sent forty times its normal traffic for an hour and slowed the API for every customer.',
          ],
        },
      ],
    },
    {
      heading: 'Enforcement',
      blocks: [
        {
          type: 'p',
          content: [
            'Gateways authenticate the API key at the edge using signing keys cached for ten minutes. ',
            {
              text: 'Each key is counted in fixed 60-second windows that start on the wall-clock minute, which keeps counters easy to reason about. ',
              flawId: 'aligned-fixed-window',
            },
            {
              text: 'Every gateway checks and increments the counter synchronously in our Redis cluster in us-east, and if Redis errors or times out after two seconds we return 429 so no customer can exceed their plan. ',
              flawId: 'fail-closed-central',
            },
            'Rejected requests receive 429 with Retry-After and the remaining allowance in RateLimit headers.',
          ],
        },
      ],
    },
    {
      heading: 'Regions',
      blocks: [
        {
          type: 'p',
          content: [
            'Each region runs its own gateway fleet behind latency-based DNS. ',
            {
              text: 'To keep regions independent, each region enforces the full plan limit with its own regional counter, so a regional outage never affects limits elsewhere. ',
              flawId: 'regional-full-limit',
            },
            'Plan changes ship through the config service with a staged regional rollout, and gateways keep the last known good config.',
          ],
        },
      ],
    },
    {
      heading: 'Billing',
      blocks: [
        {
          type: 'p',
          content: [
            'Team and Enterprise customers are billed for requests above their included monthly volume. ',
            {
              text: 'At the end of each month, the billing job sums the per-minute counters of every key in the rate limiter Redis to produce usage. ',
              flawId: 'billing-from-counters',
            },
            'Customers can see their current usage on the dashboard, refreshed every five minutes.',
          ],
        },
      ],
    },
  ],
};

export const flaws: DesignFlaw[] = [
  {
    id: 'fail-closed-central',
    title: 'Synchronous check against one us-east Redis, fail closed',
    severity: 'critical',
    category: 'Placement & failure mode',
    comment: (
      <>
        Every API call landing in ap-northeast now stalls roughly 160 ms (indicative) for a round trip to us-east before routing
        upstream, and eu-west pays ~75 ms—often slower than the backend itself. Worse, one Redis cluster in us-east becomes a
        synchronous single point of failure for every region: a Redis failover, a cross-region link blip, or that partner’s 40×
        burst hammering one shard (their key <em>is</em> the hot key, and rejected requests still cost store checks) triggers 429s
        for completely innocent customers. Worse still, a 2-second timeout makes every gateway hold threads for 2 full seconds
        before failing—turning a limiter blip into the exact global outage this RFC aims to prevent.
      </>
    ),
    fix: (
      <>
        Move enforcement onto the edge gateway: decide locally in memory (~0.1 ms) and batch per-key counts to an aggregator
        every 100 ms–1 s, pulling back per-key drop ratios or quota shares (Uber, Databricks). Publish an explicit overshoot SLO
        (e.g., ≤ 5% steady-state, enforced within 3 s). Keep any remote limiter timeout at 10–20 ms, fail <strong>open</strong>{' '}
        with a local per-gateway backstop (2× fair share) on protective limits, and fail closed only on direct-cost/abuse rules
        (signup, OTP). Cache “over limit until T” at the gateway so an abusive key stops hitting the store.
      </>
    ),
  },
  {
    id: 'regional-full-limit',
    title: 'Each region enforces the full plan limit',
    severity: 'major',
    category: 'Accuracy',
    comment: (
      <>
        Latency-based DNS does not pin a multi-continent customer or mobile SDK to one region—their traffic naturally fans out
        across us-east, eu-west, and ap-northeast. Giving every regional counter the full plan limit means any caller hitting all
        three regions gets up to 3× its contracted allowance, handing the noisy partner from the Context section triple the
        quota. For Enterprise “committed capacity,” you now have to over-provision backend capacity 3× just to honor the SLA.
      </>
    ),
    fix: (
      <>
        Split each global plan limit into proportional regional shares (the escrow pattern from ddia-06) based on each key’s
        recent traffic split, rebalanced every 10–60 s with a small minimum floor per region; during a network partition, freeze
        existing shares (bounded under-admission) rather than handing every region the full limit. Alternatively, run a global
        async aggregator with a stated overshoot bound.
      </>
    ),
  },
  {
    id: 'aligned-fixed-window',
    title: 'Fixed windows aligned to the wall-clock minute',
    severity: 'major',
    category: 'Algorithm',
    comment: (
      <>
        With wall-clock 60-second buckets, a customer capped at 1,000/min can legally fire 1,000 requests at 12:00:59 and another
        1,000 at 12:01:00—delivering 2,000 requests in 2 seconds (2× the plan), which reproduces the exact burst pattern that
        degraded the API last quarter. Because every tenant’s counter resets simultaneously at :00, throttled clients all retry
        together at the top of every minute, creating a synchronized traffic wave across the whole fleet.
      </>
    ),
    fix: (
      <>
        Switch to a token bucket / GCRA (storing just one timestamp per key—as used by Let’s Encrypt, AWS API Gateway, and Azure
        APIM v2) with an explicit burst size, or a sliding-window counter (two weighted counters; Cloudflare measured ~0.003%
        wrong decisions over 400M requests). If fixed windows must stay temporarily, offset each key’s window boundary using a
        hash of the key so resets spread evenly across the minute.
      </>
    ),
  },
  {
    id: 'billing-from-counters',
    title: 'Billing computed from limiter counters',
    severity: 'major',
    category: 'Metering',
    comment: (
      <>
        Rate-limiter counters are ephemeral control state, not an accounting ledger: per-minute keys expire via TTL, Redis
        evictions or failovers silently drop recent counts, requests admitted during fail-open never touch Redis, and independent
        regional counters fragment totals. Worse, if an Enterprise customer challenges an overage invoice, Redis holds zero
        request-level audit records. The limiter answers “may this request pass right now?”; billing must answer “what exact
        requests did we serve?”
      </>
    ),
    fix: (
      <>
        Emit durable gateway access logs (key, plan, HTTP status, bytes/token cost, region, request_id, limiter decision) into a
        metering pipeline with idempotent aggregation keyed by request_id. Compute daily billable usage and customer dashboard
        totals from the metering store, and run a daily reconciliation job comparing metered admits against limiter counts as a
        data-quality alarm (any gap highlights fail-open admits or log loss).
      </>
    ),
  },
];

// ===========================================================================
// §6 Drills

export const estimate: EstimationExercise = {
  id: 'mastery-24-api-gateway-rate-limiter-limiter-sizing',
  kind: 'estimate',
  difficulty: 'core',
  title: 'Central limiter vs local decisions',
  prompt:
    'A public API peaks at 2,000,000 req/s across three regions, served by 600 gateway processes. You are comparing a central Redis limiter (sliding-window counter: 2 store ops per check) with local decisions plus async reporting every 100 ms. One Redis shard handles about 100,000 ops/s (indicative); plan for 50% headroom. The largest tenant sends 8% of all traffic. A 1,000 req/s Enterprise tenant suddenly sends 10,000 req/s; with async reporting, enforcement reaches gateways 2 s later.',
  givens: [
    '2M req/s · 600 gateways · 2 ops/check.',
    '100k ops/s per shard at 50% target · largest tenant 8%.',
    'Reports every 100 ms · spike 10× on a 1,000 req/s plan · 2 s enforcement lag.',
  ],
  inputs: [
    { id: 'ops', label: 'Central store load', unit: 'ops/s', answer: 4_000_000, tolerance: 1.2, hint: 'Every request is a check, including the ones that get rejected.' },
    { id: 'shards', label: 'Shards at 50% utilisation', unit: 'shards', answer: 80, tolerance: 1.3, hint: 'Ops ÷ (100k × 0.5).' },
    { id: 'hotKey', label: 'Ops/s on the largest tenant’s key', unit: 'ops/s', answer: 320_000, tolerance: 1.3, hint: 'One key lives on one shard: 2M × 8% × 2.' },
    { id: 'reports', label: 'Report messages/s with async batching', unit: 'msgs/s', answer: 6000, tolerance: 1.3, hint: 'Gateways × reports per second; each message carries all keys.' },
    { id: 'overshoot', label: 'Requests admitted above plan during the lag', unit: 'requests', answer: 18_000, tolerance: 1.3, hint: '(offered − limit) × lag.' },
  ],
  solution: (
    <ol className="list-decimal space-y-2 pl-4">
      <li>
        Central load: <code>2,000,000 × 2 =</code> <strong>4M ops/s</strong>.
      </li>
      <li>
        Shards: <code>4,000,000 ÷ 50,000 =</code> <strong>80</strong> shards, and that assumes keys spread evenly.
      </li>
      <li>
        Hot key: <code>2,000,000 × 0.08 × 2 =</code> <strong>320,000 ops/s</strong> on one shard: 3.2× a shard’s capacity. Adding
        shards doesn’t help; one key can’t be split without changing the algorithm. Options: cache the over-limit decision at the
        gateway (once a key is over, only probes reach the store), give the whale a local or per-region allocation, or move to
        local + async.
      </li>
      <li>
        Async reports: <code>600 × 10 =</code> <strong>6,000 msgs/s</strong> fleet-wide, independent of request rate (Databricks
        groups descriptors by owner so each server gets at most one request per client per cycle).
      </li>
      <li>
        Lag overshoot: <code>(10,000 − 1,000) × 2 =</code> <strong>18,000</strong> requests above plan, i.e. 18 seconds’ worth of
        the plan admitted in 2 s. A per-gateway local backstop at 2× fair share (<code>2 × 1,000 ÷ 600 ≈ 3.3/s</code> per gateway,
        about 2,000/s fleet-wide) cuts it to <code>(2,000 − 1,000) × 2 = 2,000</code>. That number (or a percentage of plan) is the
        overshoot SLO you state in the interview.
      </li>
    </ol>
  ),
};

export const drills: DefendExercise[] = [
  {
    id: 'mastery-24-api-gateway-rate-limiter-global-limiter-design',
    kind: 'defend',
    difficulty: 'staff',
    title: 'Design a global rate limiter for 5M req/s in three regions.',
    prompt:
      'Your company’s API gateway serves 5M req/s from three regions. Product wants per-customer limits (per second and per day) that hold globally, enforcement added latency under 1 ms at p99, and no outage if the limiter fails. Design it and state what you give up.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Placement',
        midLevel: '“Redis cluster with Lua.”',
        signal:
          'Decides locally in gateway RAM (~0.1 ms) so p99 never pays cross-region RTT; gateways batch per-key usage to regional/global aggregators every 100 ms–1 s and pull back drop ratios or quota grants (Uber GRL, Databricks).',
        redFlag: 'A synchronous call to a global database or single-region Redis on every request.',
      },
      {
        criterion: 'Overshoot as SLO',
        signal:
          'Explicitly states what is given up: bounded overshoot ≈ (spike − limit) × enforcement lag, capped by a per-gateway local backstop (e.g., 2× fair share) and published as an SLO such as ≤ 5% steady-state and ≤ 3 s spike convergence.',
      },
      {
        criterion: 'Per-second vs per-day',
        signal:
          'Separates time scales: per-second rate limits run via local enforcement + fast async sync; per-day quotas aggregate from the durable access-log/metering stream with a small grace buffer rather than hot synchronous counters.',
      },
      {
        criterion: 'Hot keys',
        signal:
          'Protects aggregator shards by batching per gateway, caching over-limit decisions locally, sharding the aggregator by key, and pre-allocating rebalanced regional shares for whale tenants.',
      },
      {
        criterion: 'Failure',
        signal:
          'Aggregator outage → hold the last drop ratio for a short TTL (e.g., 10 s), then fail open with the local per-gateway backstop; cross-region partition → freeze regional shares instead of returning 429 globally.',
      },
      {
        criterion: 'Config',
        signal:
          'Plan limits flow from a validated control plane via staged regional rollouts with automatic rejection-rate rollback, and gateways retain last-known-good config indefinitely (static stability).',
      },
    ],
    modelAnswer:
      'To stay under 1 ms at p99 across three regions, remove remote calls from the request path: every gateway enforces locally in memory using a token bucket backstop (2× fair share) plus a per-key drop ratio pushed from an async control loop. Gateways batch per-key counts every 250 ms to regional aggregators, which roll up globally every 1 s and return drop ratios (actual − limit) / actual (or rebalanced regional shares for whales). What we explicitly give up is zero-lag exactness: a 10× spike overshoots by roughly (spike − limit) × lag during the 1–2 s convergence window, bounded by the local backstop and stated as an overshoot SLO (e.g., ≤ 5% steady-state, ≤ 2 s spike enforcement). If an aggregator fails, gateways hold the last drop ratio for 10 s and then fail open to their local backstop; on a region partition, regional shares freeze rather than blocking traffic. Config updates ship region-by-region with auto-rollback and last-known-good static stability, and daily quotas plus billing read from durable gateway access logs rather than limiter counters.',
  },
  {
    id: 'mastery-24-api-gateway-rate-limiter-saas-redis-limiter-outage',
    kind: 'defend',
    difficulty: 'core',
    title: 'Redis went down and so did our API.',
    prompt:
      'A 30-engineer SaaS enforces per-plan limits with a Lua token bucket in one ElastiCache Redis. Last night Redis failed over; for 90 s every API call returned 429, and the week before one customer’s script at 30k req/s made the API slow for everyone even though it was being rate limited. What do you change?',
    minWords: 80,
    rubric: [
      {
        criterion: 'Fail-open with backstop',
        midLevel: '“Add a Redis replica.”',
        signal:
          'Wraps Redis checks in a tight timeout (~10 ms) and catches all errors to fail open (Stripe’s rule), backed by an in-process per-instance local token bucket (e.g., 2× fair share) so traffic stays bounded during a 90 s failover.',
        redFlag: 'Keeping fail-closed on standard plan fairness limits, or reading stale replicas for decisions.',
      },
      {
        criterion: 'Classify limits',
        signal:
          'Splits limits by risk: protective/plan limits fail open with a local backstop, while direct-cost or abuse endpoints (signup, login/password, SMS OTP, LLM spend) fail closed or fall back to a strict local budget.',
      },
      {
        criterion: 'Noisy tenant',
        signal:
          'Explains why the 30k req/s script slowed everyone else: rejected calls still cost Redis ops on that shared shard. Caches “over limit until reset” in gateway memory so rejected retries skip Redis, adds per-tenant concurrency limits (Stripe), and weights expensive endpoints by cost.',
      },
      {
        criterion: 'Isolation',
        signal:
          'Blocks extreme single-key floods at the edge (WAF / Cloud Armor rate rule) before they hit app instances, and relies on M23 backend load shedding behind the limiter to protect shared server pools.',
      },
      {
        criterion: 'Verify',
        signal:
          'Runs a scheduled Redis failover game day and monitors limiter latency p99, timeout rate, and fail-open admit rate.',
      },
    ],
    modelAnswer:
      'Two separate bugs caused those incidents. First, failing closed turned a routine 90 s ElastiCache failover into a total API outage: wrap every Redis limiter call in a 10 ms timeout and fail open on errors/timeouts, backed by an in-process token bucket at 2× each instance’s fair share so traffic stays capped during failovers (keep fail-closed only on high-risk abuse/cost endpoints like signup, login, and OTP SMS). Second, the 30k req/s script slowed everyone because rejected requests still hit Redis on a shared shard and saturated it: cache “over limit until reset time T” in local process memory so once a key is throttled, retries get 429 locally without touching Redis. Add a per-tenant concurrent-request limit plus cost weighting for heavy endpoints, push blatant flooders out to edge WAF rules, alert on limiter timeouts and fail-open admits, and validate the fix with a controlled Redis failover drill.',
  },
  {
    id: 'mastery-24-api-gateway-rate-limiter-metering-reconciliation',
    kind: 'defend',
    difficulty: 'core',
    title: 'Finance says usage and limits disagree.',
    prompt:
      'You bill API overage monthly. Finance found that for 4% of customers the invoice usage differs from the rate limiter’s counts by more than 2%, and two Enterprise customers say they were throttled below their committed limit. Explain where both discrepancies come from and design metering you can defend in an audit.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Sources of drift',
        midLevel: '“Redis lost data.”',
        signal:
          'Identifies concrete causes of billing vs. limiter drift: fail-open admits never touched Redis; per-region full counters over-admit while static L ÷ N shares falsely reject; Redis TTL expiry/eviction/failover drops counts; reading lagging replicas causes count/header mismatches (GitHub).',
      },
      {
        criterion: 'Source of truth',
        signal:
          'Separates enforcement from accounting: durable gateway access logs flow into an idempotent metering pipeline deduplicated by request_id; Redis limiter counters are never the billing source of truth.',
      },
      {
        criterion: 'Reconciliation',
        signal:
          'Runs a daily reconciliation job comparing metered admitted traffic against limiter decisions per key, alerts when the gap exceeds a threshold (measuring fail-open admits or log loss), and documents the overshoot SLO in customer contracts.',
      },
      {
        criterion: 'Committed capacity',
        signal:
          'Explains why Enterprise tenants were throttled below plan (false rejections from static L ÷ N regional splits under traffic skew, or a bad config push); fixes with proportionally rebalanced regional shares plus a small grace margin (e.g., +5%) and staged config rollouts.',
      },
      {
        criterion: 'Customer view',
        signal:
          'Drives customer usage dashboards and invoices from the same metering pipeline, and logs limiter metadata (limit, counter scope, config version) on every 429 so support can audit any throttling complaint.',
      },
    ],
    modelAnswer:
      'The two symptoms come from conflating real-time enforcement with accounting and from rigid regional quota splits. Usage drifts from limiter counts because fail-open admits bypass Redis entirely, per-minute limiter keys expire or drop during Redis failovers, and replica lag skews live counters. Meanwhile, Enterprise customers were throttled below their committed capacity because static L ÷ N regional shares caused false rejections in their busiest region while quieter regions sat idle (or a bad config push clipped their limit). For audit-grade metering, treat durable gateway access logs as the single source of truth: emit an immutable record per request (request_id, tenant_id, status, cost/tokens, region, limiter decision, config version), deduplicate by request_id in the metering pipeline, and drive both invoices and customer dashboards from it. Reconcile daily against limiter counts to surface fail-open or log-loss gaps, and enforce Enterprise plans with proportionally rebalanced regional shares plus a 5% grace margin so committed capacity is never under-delivered.',
  },
];

export const mcq: MultipleChoiceExercise = {
  id: 'mastery-24-api-gateway-rate-limiter-window-scope',
  kind: 'mcq',
  difficulty: 'warmup',
  title: 'Window and scope',
  prompt:
    'A plan allows 1,000 requests per minute. It is enforced with fixed 60-second windows on the wall-clock minute, and each of three regions keeps its own counter with the full limit. Which statements are true?',
  options: [
    {
      id: 'three-regions',
      text: 'A client whose traffic lands in all three regions can get about 3,000 requests in one calendar minute.',
      correct: true,
      explanation: 'Three independent counters, each allowing 1,000.',
    },
    {
      id: 'boundary',
      text: 'A client in a single region can get about 2,000 requests within two seconds.',
      correct: true,
      explanation: '1,000 at :59 and 1,000 at :00; each window starts at zero.',
    },
    {
      id: 'sliding-fixes-scope',
      text: 'Switching every region to a sliding-window counter removes the 3× cross-region overshoot.',
      explanation: 'Wrong: the algorithm shapes admission within one counter; three counters still allow three limits.',
    },
    {
      id: 'token-global',
      text: 'A token bucket with a burst of 1,000 in each region caps the client at 1,000 per minute globally.',
      explanation: 'Wrong: each region’s bucket refills and bursts independently; up to ~3× steady plus 3× burst.',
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
    title: 'Scaling your API with rate limiters',
    source: 'Paul Tarjan (Stripe) · 30 Mar 2017',
    url: 'https://stripe.com/blog/rate-limiters',
    takeaway:
      'Stripe runs four limiters: a per-user request-rate token bucket in Redis, a concurrent-requests limiter (e.g. 20 in flight), a fleet-usage shedder that reserves capacity for critical methods (e.g. 20%), and a worker-utilisation shedder as last resort. It works because each limiter targets a different failure (bursty users, slow expensive endpoints, fleet overload) and because the code fails open, is dark-launched and has kill switches, so the limiter itself can never take the API down.',
  },
  {
    title: 'How we built rate limiting capable of scaling to millions of domains',
    source: 'Cloudflare · 7 Jun 2017',
    url: 'https://blog.cloudflare.com/counting-things-a-lot-of-different-things/',
    takeaway:
      'The sliding-window approximation rate = prev × (W − elapsed)/W + current needs two counters and one INCR per request; over 400M requests from 270k sources only ~0.003% of decisions were wrong and none were false positives. It scales because counting is per PoP (anycast keeps a client on one PoP), increments are asynchronous, and once a source is over the limit a mitigation flag with a known end time is cached locally, so abusive traffic stops touching the counters.',
    note: 'Author not shown on the fetched page.',
  },
  {
    title: 'How we scaled the GitHub API with a sharded, replicated rate limiter in Redis',
    source: 'Robert Mosolgo (GitHub) · 5 Apr 2021',
    url: 'https://github.blog/engineering/infrastructure/how-we-scaled-github-api-sharded-replicated-rate-limiter-redis/',
    takeaway:
      'GitHub replaced per-datacenter Memcached (inconsistent routing, evictions resetting windows early) with client-sharded Redis, Lua scripts for atomic read-and-update, replicas for reads, and TTL expiry, rolled out behind a feature flag. Its two production bugs are the lesson: a reset header that wobbled by a second because it mixed two clock reads, and rejections while headers showed 5,000 remaining because the check read a stale replica while the increment hit a primary that had expired the window.',
    note: 'Old blog.github.com URL redirects (301) here.',
  },
  {
    title: 'High Performance Ratelimiting at Databricks',
    source: 'David Hoa, Jiaying Wang, Suyog Soti, Victoria Peng, Gaurav Nanda (Databricks) · 11 Sep 2025',
    url: 'https://www.databricks.com/blog/high-performance-ratelimiting-databricks',
    takeaway:
      'The original Envoy → ratelimit service → single Redis with fixed windows added two network hops (P99 10–20 ms on one cloud), stopped scaling and was a SPOF. Moving counters in memory behind an autosharding router (Dicer), letting clients allow by default and report counts in batches (e.g. every 100 ms, at most one request per server per cycle), and switching to a token bucket that can go negative gave up to 10× better tail latency, with overshoot managed to a stated tolerance (5% in their example) via server-returned rejection rates and a client-side local limiter.',
  },
  {
    title: 'Uber’s Rate Limiting System',
    source: 'Chien-Chih Liao, Rahul Gutal, Smit Sheth (Uber) · 12 Feb 2026',
    url: 'https://www.uber.com/en-GB/blog/ubers-rate-limiting-system/',
    takeaway:
      'Uber’s Global Rate Limiter lives in the service mesh: clients enforce locally and report counts, zone aggregators and regional controllers compute global usage every second and push back a drop ratio (actual − limit)/actual, and clients fail open if the control plane is unavailable. It now handles ~80M req/s across 1,100+ services; removing Redis from the request path cut P99.5 from several hundred ms to tens of ms on key endpoints, at the cost of 2–3 s enforcement lag, which Uber accepts as negligible for nearly all workloads.',
  },
];

export const supplementaryReadings: Reading[] = [
  {
    title: 'Fairness in multi-tenant systems',
    source: 'AWS Builders’ Library, 2020',
    url: 'https://aws.amazon.com/builders-library/fairness-in-multi-tenant-systems/',
    takeaway: 'Quotas per account, chained token buckets, the three fleet-coordination options (divide by servers, consistent-hash to a tracker, async sharing), heavy-hitter detection; 429 vs 503.',
    note: '301 → builder.aws.com.',
  },
  {
    title: 'An alternative approach to rate limiting',
    source: 'Nikrad Mahdi (Figma) · 12 Apr 2017',
    url: 'https://www.figma.com/blog/an-alternative-approach-to-rate-limiting/',
    takeaway: 'A fixed window allows up to 2× across a boundary; sliding log memory ~20 MB vs per-minute counters ~2.4 MB for 10k users at 500/day; the token-bucket race without Lua.',
  },
  {
    title: 'Scaling Our Rate Limits to Prepare for a Billion Active Certificates',
    source: 'Samantha Frank (Let’s Encrypt) · 30 Jan 2025',
    url: 'https://letsencrypt.org/2025/01/30/scaling-rate-limits/',
    takeaway: 'MariaDB row counts → Redis + GCRA storing one theoretical arrival time; MariaDB operations −80%.',
  },
  {
    title: 'Envoy: Global rate limiting overview',
    source: 'Envoy docs',
    url: 'https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/other_features/global_rate_limiting',
    takeaway: 'Local token bucket absorbs bursts; global service refines.',
  },
  {
    title: 'Envoy: HTTP rate limit filter',
    source: 'Envoy docs',
    url: 'https://www.envoyproxy.io/docs/envoy/latest/configuration/http/http_filters/rate_limit_filter',
    takeaway: 'failure_mode_deny, failure_mode_allowed stat, 429 and x-envoy-ratelimited.',
  },
];

export const vendorDocs: { label: string; url: string }[] = [
  { label: 'API Gateway throttling', url: 'https://docs.aws.amazon.com/apigateway/latest/developerguide/api-gateway-request-throttling.html' },
  { label: 'API Gateway quotas', url: 'https://docs.aws.amazon.com/apigateway/latest/developerguide/limits.html' },
  { label: 'APIM advanced request throttling', url: 'https://learn.microsoft.com/en-us/azure/api-management/api-management-sample-flexible-throttling' },
  { label: 'Cloud Armor rate limiting', url: 'https://docs.cloud.google.com/armor/docs/rate-limiting-overview' },
  {
    label: 'Apigee Quota vs SpikeArrest',
    url: 'https://docs.cloud.google.com/apigee/docs/api-platform/develop/comparing-quota-spike-arrest-and-concurrent-rate-limit-policies',
  },
  { label: 'Kong rate limiting', url: 'https://developer.konghq.com/plugins/rate-limiting/' },
  { label: 'Cloudflare rate limiting request rate', url: 'https://developers.cloudflare.com/waf/rate-limiting-rules/request-rate/' },
];

export const notCited =
  'Considered and not cited: Bronson et al. “Metastable Failures in Distributed Systems” (HotOS 2021), Netflix NFX302 slides, Uber “Cinnamon” load-shedder posts (all left free by M23; they are about shedding, not rate limiting) · Uber “From static rate limiting to intelligent load management” (seen in search results, not read) · YouTube Doorman (not fetched).';
