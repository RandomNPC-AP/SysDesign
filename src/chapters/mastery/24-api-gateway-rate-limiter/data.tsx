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
    why: 'The textbook comparison (Alex Xu Ch 4) is about one counter. Azure API Management’s own docs say rate limits in a multi-region deployment are counted separately per regional gateway, while quotas are global (verified Dec 2026); Cloud Armor enforces thresholds independently in each region and recommends rate limiting “for abuse mitigation… not strict quotas or licensing” (verified Dec 2026); Cloudflare’s rate limiting rules keep counters per data center (verified Dec 2026). A sliding log per region still admits up to N× the plan.',
  },
  {
    claim: '“A central Redis is simple and exact.”',
    why: 'Databricks started with Envoy → a ratelimit service → one Redis, with fixed windows; tail latency was unacceptable (two extra hops, P99 network latency of 10–20 ms on one cloud), throughput stopped scaling and Redis was a single point of failure (verified, Databricks 2025). Uber removed Redis-backed limiters from the request path and saw P99.5 fall from several hundred ms to tens of ms on key endpoints (verified, Uber 2026).',
  },
  {
    claim: '“Local limits are just L ÷ servers.”',
    why: 'Only if traffic is spread evenly. The AWS Builders’ Library notes connection balancing and DNS caching break that assumption (verified). With a 60/30/10 regional split and an even L ÷ 3 per region, a tenant exactly at its limit is falsely rejected in its busiest region while its quieter regions waste allowance.',
  },
  {
    claim: '“Async sync is approximate, so it’s wrong.”',
    why: 'It is approximate by design and the error is bounded by the sync interval: Uber’s control loop recomputes a drop ratio (actual − limit)/actual every second and enforcement lags traffic by 2–3 s; Databricks reports counts every 100 ms and targets overshoot within a tolerance (5% in their example) (both verified). A Staff answer states that bound as the SLO.',
  },
  {
    claim: '“Fail closed is the safe choice.”',
    why: 'Stripe’s first rule: rate-limiting code must not break the API; catch exceptions everywhere so a bug or Redis outage lets requests through (verified, Stripe 2017). Fail-closed is right only for limits whose overshoot costs more than an outage (fraud, SMS spend).',
  },
  {
    claim: '“The limiter is cheap.”',
    why: 'GitHub moved from Memcached to sharded, replicated Redis and hit two subtle bugs: a reset header that wobbled by a second because it mixed two clock reads, and clients rejected while headers said 5,000 remaining because the check read a stale replica while the increment hit a primary that had already expired the window (verified, GitHub 2021).',
  },
];

export const tradeoffs = [
  {
    title: 'Accuracy vs latency vs availability (placement)',
    mid: '“Put a Redis cluster in front with INCR and EXPIRE; it’s atomic, so it’s exact.”',
    signal:
      'Places the counter by the cost of being wrong. Central = exact but a cross-region RTT and a global dependency per request; regional = fast and partition-tolerant but N× overshoot unless shares are allocated (escrow) and rebalanced; local + async aggregation = zero added latency and bounded overshoot ≈ (spike − limit) × enforcement lag. States an overshoot SLO and sizes the sync interval from it.',
  },
  {
    title: 'Fail-open vs fail-closed, per limit',
    mid: 'Picks one globally.',
    signal:
      'Classifies limits: protective (backend capacity, fairness) fail open with a conservative local backstop because the backend has M23’s shedding behind it; contractual/abuse/cost (OTP SMS, signups, password attempts, paid LLM tokens) fail closed or to a small local budget. Adds a limiter timeout far below the request deadline and treats limiter latency as part of the gateway’s SLO.',
  },
  {
    title: 'Count requests vs count cost (the noisy tenant)',
    mid: '“Give each plan N requests per minute.”',
    signal:
      'The noisy tenant hurts through cost (a 1 MB scan vs a 1 KB read; a 100k-token prompt vs a 100-token one), concurrency, and the limiter’s own hot key, not through request count. Uses cost-weighted limits (Cloudflare complexity-based rules; APIM llm-token-limit), per-tenant concurrency limits beside rate limits (Stripe’s concurrent-request limiter), caches over-limit decisions, and meters from logs.',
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
        <em>(verified Dec 2026)</em> Token bucket over “rate and burst… against all APIs in your account, per Region”; throttles
        and quotas are <strong>best-effort targets</strong>. Evaluation order: per-client/per-method limits in a usage plan →
        per-method stage limits → account per Region → AWS Regional throttling. Account default{' '}
        <strong>10,000 RPS with a 5,000-request bucket</strong> (2,500 / 1,250 in Regions such as Milan, Jakarta, UAE, Zurich); the
        burst is set by AWS, not requestable. Interview use: a usage plan is a protective throttle; don’t sell it as an exact
        contractual quota or a billing meter. Clients get <code>429 Too Many Requests</code>.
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
        <em>(unverified)</em> Rolling count per aggregation key (source IP, forwarded IP, header, query, or custom keys) over a
        configurable evaluation window, with blocking lagging the breach by tens of seconds. Use for abuse at the edge in front of
        API Gateway/CloudFront/ALB, not for per-plan quotas.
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
        <em>(verified Dec 2026)</em> Classic tiers use a <strong>sliding window</strong>, v2 tiers a <strong>token bucket</strong>{' '}
        whose initial size equals the call limit (<code>calls=&quot;6&quot; renewal-period=&quot;60&quot;</code> → burst 6, refill 0.1/s).
        “Because of the distributed nature of throttling architecture, rate limiting is never completely accurate.” In
        multi-region deployments <strong>each regional gateway has a separate counter</strong> (and workspace gateways too), while{' '}
        <code>quota</code>/<code>quota-by-key</code> use <strong>one global counter</strong> per instance; quotas may briefly
        over-admit after compute restarts. <code>rate-limit-by-key</code>/<code>quota-by-key</code> are not in the Consumption
        tier. <code>llm-token-limit</code> limits tokens per minute for model backends. Gateway capacity throttling (service-level
        429) is separate.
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
        <em>(unverified)</em> Custom rate-limit rules with 1- or 5-minute fixed windows, counted per edge location, so a
        distributed client can exceed the threshold. Pair with APIM limits behind it for per-plan enforcement.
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
        <em>(verified Dec 2026)</em> Two actions: <strong>throttle</strong> (limit to the threshold for the interval) and{' '}
        <strong>rate-based ban</strong> (exceed action for the interval plus <code>ban_duration_sec</code>, optional{' '}
        <code>ban_threshold_count</code>). Keys: ALL, IP, XFF_IP, USER_IP, HTTP_HEADER, HTTP_COOKIE, HTTP_PATH, SNI, REGION_CODE,
        ASN, TLS JA3/JA4; up to three combined; values truncated to 128 bytes. Throttle threshold 1–1,000,000; ban threshold
        1–10,000; intervals 10, 30, 60, 120 … 3,600 s. <strong>Thresholds apply independently in each region</strong>; limits are
        approximate; Google recommends it for abuse mitigation and availability, not strict quotas or licensing.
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
        <em>(verified Dec 2026)</em> Quota: per app/developer over long periods, counts stored in Cassandra, synchronized across
        message processors; only <strong>synchronous</strong> Quota is accurate across regions; async sync can slightly exceed.
        SpikeArrest: short-period smoothing or “effective count”, <strong>not coordinated</strong> across message processors,
        counts in a non-replicated best-effort Redis cache (lost on restart). Put SpikeArrest first in PreFlow, Quota after
        authentication. Both return 429. <code>LLMTokenQuota</code> counts tokens.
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
        <em>(verified Dec 2026)</em> Local rate limiting is a token bucket in each Envoy that “can absorb very large bursts” that
        would overwhelm a global service; global rate limiting calls an external gRPC service (the Go reference implementation is
        Redis-backed); the docs recommend using both. The HTTP filter’s <code>failure_mode_deny = true</code> returns 500 on a
        rate-limit-service error; otherwise the request is allowed and counted as <code>failure_mode_allowed</code> (so the
        effective default is fail-open; the explicit default value is inferred, not stated on the page). Over-limit returns 429 and{' '}
        <code>x-envoy-ratelimited</code>; <code>Retry-After</code> is opt-in. RLQS (quota-based) assigns buckets to Envoys from
        periodic reports; there is no OSS server.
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
        <em>(verified Dec 2026)</em> <code>policy: local</code> (in-memory per node; least accurate, drifts as nodes are added
        unless a consistent-hashing LB is in front), <code>cluster</code> (Kong data store; a read and write per request; not in
        hybrid mode/Konnect), <code>redis</code> (shared; accurate). <code>cluster</code> and <code>redis</code> are accurate only
        with <code>sync_rate = 0</code> (synchronous); <code>0.1</code> = 10 syncs/s. Rate Limiting Advanced adds multiple limits
        with sliding or fixed windows and Redis Cluster/Sentinel. Fault-tolerance default <em>(unverified)</em>.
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
        <em>(verified Dec 2026)</em> “Each data center maintains its own counters”; only co-located data centers share. A counter
        per unique combination of characteristics; complexity-based rules (Enterprise) add a score from an origin response header
        (1–1,000,000) instead of 1. Contrast with Cloudflare’s 2017 design (reading 2): per-PoP memcache counters, a
        sliding-window approximation, and a mitigation flag cached at the edge. Tagged <code>oss</code> because the matrix has no
        non-hyperscaler SaaS provider.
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
        The common SaaS choice. Use a Lua script (or GCRA’s single timestamp) so read-modify-write is atomic; read and write the{' '}
        <strong>primary</strong> for the decision (GitHub’s stale-replica bug); keep reset times in the app’s clock domain; fail
        open with a local backstop (Stripe); cache over-limit decisions to protect the shard. Let’s Encrypt moved rate limits from
        MariaDB row counts to Redis + GCRA and cut MariaDB operations by 80% <em>(verified)</em>.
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
    text: 'LLM APIs are limited in requests per minute and tokens per minute; a 100k-token prompt costs a thousand times a short one. Count cost: APIM’s llm-token-limit (tokens per minute, token bucket in v2 tiers) and Apigee’s LLMTokenQuota exist for this (verified); Cloudflare’s complexity-based rules take the cost from a response header (verified).',
  },
  {
    concept: 'Cost is unknown until the response ends',
    text: 'Output tokens are known only after generation. Admit on an estimate (prompt tokens + max_tokens), then debit the actual and let the balance go negative: the Databricks token bucket “remembers overage” by going negative for exactly this reason (verified). Refund unused reservation on completion.',
  },
  {
    concept: 'Fail-closed for spend, fail-open for capacity',
    text: 'A per-tenant monthly LLM budget is a cost limit: if the limiter is down, fall back to a small local budget rather than unlimited spend. A per-GPU-pool concurrency limit is protective: fail open to M23’s admission control.',
  },
  {
    concept: 'Global quotas across inference regions',
    text: 'Model capacity is usually provisioned per region (provisioned throughput units, reserved GPUs). Allocate a tenant’s global TPM as regional shares and rebalance (the Proportional mode), instead of letting every region enforce the full quota (the APIM/Cloud Armor default behaviour above).',
  },
  {
    concept: 'Agents multiply keys',
    text: 'One user’s agent run fans out into many tool and model calls. Limit at the run or user level as well as per call, and return Retry-After so the agent framework backs off instead of looping.',
  },
  {
    concept: 'Metering for billing',
    text: 'Token usage for invoices comes from the gateway/inference logs (prompt + completion tokens per request), reconciled daily against limiter decisions; never from the limiter’s expiring counters (this chapter’s billing flaw).',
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
        Every request in ap-northeast now waits roughly 160 ms (indicative) for a round trip to us-east before we even route it,
        and eu-west roughly 75 ms. Worse, Redis in us-east becomes a dependency of every API call in every region: a failover, a
        network partition or the partner’s 40× burst landing on one shard (their key <em>is</em> the hot key, and rejected requests
        still cost a check) returns 429 to all customers. We’d convert a limiter problem into a full outage, which is exactly the
        incident this RFC is meant to prevent. A 2-second timeout also means a slow Redis adds up to 2 s to every request before
        failing.
      </>
    ),
    fix: (
      <>
        Decide locally: each gateway enforces from in-memory state and reports counts to a regional aggregator every 100 ms–1 s;
        the aggregator computes per-key drop ratios or shares (Uber, Databricks). State the overshoot SLO (e.g. ≤ 5% over plan,
        enforced within 3 s). Limiter timeout ≤ 10–20 ms; fail <strong>open</strong> with a local backstop (2× fair share per
        gateway) for protective limits; fail closed only for abuse/cost limits (signup, OTP). Cache “over limit until T” at the
        gateway so an abusive key stops hitting the store.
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
        Latency-based DNS doesn’t pin a client to one region: a partner with workers in two continents, or a mobile SDK, spreads
        across all three. Each regional counter allows the full limit, so the effective limit is up to 3× the plan, and the partner
        from the Context section gets three allowances. For Enterprise, “committed capacity” now means we must provision 3× or we
        can’t honour it.
      </>
    ),
    fix: (
      <>
        Allocate the plan limit as regional shares (escrow, as in B2) proportional to each key’s recent traffic, rebalanced every
        10–60 s, with a floor per region; on partition, freeze shares (bounded under-admission) rather than giving each region the
        full limit. Alternatively one global aggregator with async counts and a stated overshoot bound.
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
        A key limited to 1,000/min can send 1,000 at 12:00:59 and 1,000 at 12:01:00: 2,000 in two seconds, which is exactly the
        burst pattern that hurt us last quarter. And because every key’s window starts on the same wall-clock second, any client
        that is throttled retries at :00, so the whole fleet sees a synchronized wave each minute.
      </>
    ),
    fix: (
      <>
        Use a token bucket / GCRA (one timestamp per key; Let’s Encrypt, API Gateway, APIM v2) with burst sized explicitly, or a
        sliding-window counter (two counters weighted by overlap; Cloudflare measured ~0.003% wrong decisions over 400M
        requests). If windows remain, offset each key’s window by a hash of the key.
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
        Limiter counters are designed to be forgotten: per-minute keys expire, Redis can evict or fail over and lose recent
        increments, requests admitted while the limiter failed open never touched a counter, and per-region counters double-count
        nothing but also aggregate nothing. When a customer disputes an invoice we have no request-level record. The limiter
        answers “may this request proceed”, billing must answer “what exactly did we serve”.
      </>
    ),
    fix: (
      <>
        Meter from durable gateway access logs (key, plan, status, bytes/cost, region, request id) into a metering pipeline with
        idempotent aggregation by request id; produce daily usage per key, reconcile it against limiter decisions as a data-quality
        check (gap = fail-open admits + log loss), and bill from the metering store. Dashboard usage reads the same pipeline.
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
        signal: 'Local decisions in each gateway; counts reported to a regional/global aggregator every 100 ms–1 s; drop ratio or token grants pushed back (Uber GRL, Databricks).',
        redFlag: 'A synchronous call to a global database per request.',
      },
      {
        criterion: 'Overshoot as SLO',
        signal: 'Bound = (spike − limit) × enforcement lag; per-gateway backstop; states e.g. ≤ 5% over plan within 3 s.',
      },
      {
        criterion: 'Per-second vs per-day',
        signal: 'Per-second limits local/approximate; per-day quotas from aggregated counts or metering, can be eventually consistent with a small grace.',
      },
      {
        criterion: 'Hot keys',
        signal: 'Whale keys get pre-allocated regional shares; over-limit decisions cached; aggregator sharded by key with batching.',
      },
      {
        criterion: 'Failure',
        signal: 'Aggregator down → keep last decision for a TTL, then fail open with backstop; region partition → frozen shares.',
      },
      {
        criterion: 'Config',
        signal: 'Limits from a control plane with validation, staged rollout, last known good (static stability).',
      },
    ],
    modelAnswer:
      'Envoy-style local token bucket per gateway as a backstop; per-key counts aggregated every 250 ms in each region and every 1 s globally; aggregator returns per-key drop ratios ((actual − limit)/actual) or share grants; overshoot SLO ≤ 5% steady-state, ≤ 2 s to enforce a 10× spike; whales get regional shares rebalanced every 30 s; config versioned, validated and rolled out region by region; aggregator outage → hold last ratio 10 s then fail open with backstop; usage for daily quotas and billing from access logs.',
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
        signal: 'Catch limiter errors and admit (Stripe); per-instance local limit as backstop; limiter timeout ~10 ms.',
        redFlag: 'Keep failing closed for fairness.',
      },
      {
        criterion: 'Classify limits',
        signal: 'Protective limits fail open; abuse/cost limits (signup, password, SMS) fail closed or to a strict local budget.',
      },
      {
        criterion: 'Noisy tenant',
        signal: 'Rejected requests still cost Redis ops on one shard: cache over-limit until reset; concurrency limit per tenant (Stripe’s concurrent-request limiter); cost-weighted limits for expensive endpoints.',
      },
      {
        criterion: 'Isolation',
        signal: 'Shed at the edge (WAF / Cloud Armor rule by key) before the app; M23 load shedding behind the limiter for the server’s own protection.',
      },
      {
        criterion: 'Verify',
        signal: 'Game-day a Redis failover; dashboards for limiter latency, timeout rate and fail-open admits.',
      },
    ],
    modelAnswer:
      'Wrap the limiter call with a 10 ms timeout and fail open, with an in-process token bucket at 2× each instance’s fair share; mark signup/OTP endpoints fail-closed; cache “over limit until T” per key in process memory so an abuser’s rejected requests skip Redis; add a per-tenant concurrent-request limit for expensive endpoints and weight them by cost; alert on fail-open admits; test with a failover drill.',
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
        signal: 'Fail-open admits uncounted; regional counters (full limit per region → over-admits, static shares → false rejections); counter expiry/eviction; replica lag (GitHub).',
      },
      {
        criterion: 'Source of truth',
        signal: 'Durable access logs → metering pipeline, idempotent by request id; the limiter is not a meter.',
      },
      {
        criterion: 'Reconciliation',
        signal: 'Daily compare of admitted-per-key vs limiter decisions; alert on gap; publish the overshoot SLO in the contract.',
      },
      {
        criterion: 'Committed capacity',
        signal: 'Throttled below limit = false rejection: static L ÷ N shares under skew, or a bad config push; fix with proportional shares and staged config.',
      },
      {
        criterion: 'Customer view',
        signal: 'RateLimit headers and the usage dashboard read from the same pipeline.',
      },
    ],
    modelAnswer:
      'Billing usage comes from gateway access logs streamed to a metering store, deduplicated by request id and aggregated per key per hour; the limiter’s decisions are logged with the request so each 429 can be explained (which counter, which limit, which config version); a daily job reports the gap per key and the false-rejection rate per plan; Enterprise limits are enforced with proportional regional shares plus a 5% grace so committed capacity is never under-delivered.',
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
