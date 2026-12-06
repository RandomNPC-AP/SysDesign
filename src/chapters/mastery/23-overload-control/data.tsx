import type {
  DefendExercise,
  DesignDoc,
  DesignFlaw,
  EstimationExercise,
  MultipleChoiceExercise,
  TradeoffCriterion,
  TradeoffOption,
} from '@/components/lab';
import { HintTerm } from './Simulator';

// ===========================================================================
// §0 Clarity framing (Why this exists, Request walkthrough, Mechanics)

export interface WhyCard {
  label: string;
  tone: 'wall' | 'fix' | 'avoid';
  text: string;
}

export const whyThisExists: WhyCard[] = [
  {
    label: 'The wall',
    tone: 'wall',
    text: 'A slow downstream dependency cuts capacity (workers ÷ hold time) while CPU looks idle, blinding CPU alerts and autoscaling. Unbounded FIFO queues then spend 100% of worker slots on already-timed-out clients, while retries and cold caches lock the fleet in metastable collapse long after the trigger ends.',
  },
  {
    label: 'The fix',
    tone: 'fix',
    text: 'Propagate edge deadlines so every dependency timeout is shorter than what the caller will wait. Bound in-flight work with adaptive concurrency limits or CoDel + LIFO, shed low-criticality load first, isolate dependencies with bulkheads, and page only on multi-window LB-level SLO burn rates.',
  },
  {
    label: 'When not to use it',
    tone: 'avoid',
    text: 'Do not shed durable billing, ledger, or ingestion pipelines where dropping events loses money—use bounded queues with end-to-end backpressure (M05). And do not deploy stateful tail-sampling collectors before clean LB-level RED metrics and burn-rate pages are running first.',
  },
];

export interface RequestStep {
  step: number;
  time: string;
  stage: string;
  headline: string;
  detail: string;
}

export const requestWalkthrough: RequestStep[] = [
  {
    step: 1,
    time: 't = 0 ms',
    stage: 'Edge LB ingress',
    headline: 'POST /checkout tagged P0 · 3.0 s deadline',
    detail:
      'Client request enters the load balancer with criticality=P0 (critical) and a 3.0 s end-to-end deadline. The LB starts the user-facing SLI timer (2xx within deadline ÷ valid requests).',
  },
  {
    step: 2,
    time: 't = 5 ms',
    stage: 'Admission check',
    headline: 'Inspect adaptive cap L & queue sojourn time',
    detail:
      'The gateway compares in-flight requests against its adaptive concurrency limit and CoDel queue age. Because a tax slowdown shrunk effective capacity, new work cannot sit in a standing FIFO queue.',
  },
  {
    step: 3,
    time: 't = 8 ms',
    stage: 'Criticality shedding',
    headline: 'Shed P3 recommendations fast (503)',
    detail:
      'Low-priority P3 recommendation and prefetch calls are rejected immediately with 503 + Retry-After (kept out of success p99, counted as bad in SLI), preserving worker slots for P0 checkout.',
  },
  {
    step: 4,
    time: 't = 400 ms',
    stage: 'Bulkhead & trace',
    headline: 'Propagate 2.6 s deadline · tail-sample slow/err',
    detail:
      'Checkout passes its remaining 2.6 s deadline into the isolated tax bulkhead (per-call timeout 500 ms < 2.6 s). On error or slow p99, all spans route by trace_id to one collector for tail sampling.',
  },
];

export type MechanicCategory = 'Queueing & Collapse' | 'Admission & Isolation' | 'Observability';

export interface MechanicCard {
  id: string;
  category: MechanicCategory;
  title: string;
  summary: string;
  definition: string;
  howItWorks: string;
  catchAtScale: string;
}

export const MECHANIC_CATEGORIES: readonly MechanicCategory[] = [
  'Queueing & Collapse',
  'Admission & Isolation',
  'Observability',
] as const;

export const mechanics: MechanicCard[] = [
  {
    id: 'littles-law',
    category: 'Queueing & Collapse',
    title: 'Little’s Law (in-flight = λ × hold) & longer-hold overload',
    summary: 'Why a 20× slower dependency cuts capacity 20× while CPU sits near idle.',
    definition:
      'Little’s Law states that the average number of requests inside a system equals arrival rate times average hold time (L = λ × W). Turning it around gives maximum throughput: capacity μ = worker slots ÷ hold time. Overload happens either when arrivals λ spike OR when hold time W stretches while traffic stays flat.',
    howItWorks:
      'Suppose checkout has 400 worker threads and each request takes 40 ms CPU + 60 ms tax RPC = 100 ms hold. Healthy capacity is 400 ÷ 0.1 s = 4,000 req/s. If tax slows to 2.0 s, hold jumps to 2.04 s and capacity collapses to 400 ÷ 2.04 s ≈ 196 req/s—even though incoming traffic never changed. Because threads spend 98% of their time parked waiting on sockets, fleet CPU drops toward 0%.',
    catchAtScale:
      'CPU-based alerts stay silent and CPU-based autoscalers refuse to scale (or worse, adding pods just sends more concurrent calls into the already-choking dependency). You must track worker-pool occupancy and queue wait, not just CPU.',
  },
  {
    id: 'goodput-knee',
    category: 'Queueing & Collapse',
    title: 'Goodput vs. Throughput, the M/M/c knee & standing FIFO queues',
    summary: 'Why “never reject” queues spend 100% of worker capacity on already-abandoned clients.',
    definition:
      'Throughput counts every request the server finishes; goodput counts only error-free responses that arrive before the client’s timeout T_c. Under queueing theory (Sakasegawa’s M/M/c model), wait time stays flat at low utilisation ρ, then shoots up exponentially past the “knee” near ρ → 1.',
    howItWorks:
      'Imagine 200 workers serving 1,000 req/s with a 1 s client timeout. A 30 s slowdown leaves 20,000 requests piled up in an unbounded FIFO queue. FIFO serves the oldest request first—which has already been waiting 12 seconds. The client gave up 11 seconds ago, so the worker finishes a response nobody will read while fresh arrivals sit at the back of the line and expire too. Throughput looks healthy at 1,000/s while goodput is 0/s.',
    catchAtScale:
      'Pooling more workers (c = 200 vs c = 1) pushes the knee closer to ρ = 1, which hides trouble until the last moment—then makes the cliff sharper. Meanwhile, fast 503 rejections lower median latency if you accidentally average them into success latency, masking the outage.',
  },
  {
    id: 'metastable',
    category: 'Queueing & Collapse',
    title: 'Metastable failures: trigger vs. sustaining effects',
    summary: 'Why fixing the original fault does not bring the service back up.',
    definition:
      'A metastable failure happens when a temporary trigger pushes a system from its healthy equilibrium into a broken equilibrium where internal feedback loops (sustaining effects) keep offered load above capacity even after the trigger disappears.',
    howItWorks:
      'Three common sustaining loops: (1) Retries: a 30 s surge causes timeouts; even after traffic returns to 2,000 req/s, 3 retries per failure push offered load to ~6,000–8,000 req/s (retry backoff/jitter mechanics are covered in B2). (2) Stale queue backlog: draining a 168k-request FIFO backlog wastes minutes of full capacity while new arrivals time out behind it. (3) Cold cache (Slack 2-22-22): a cache flush floods the DB; queries time out, and because timed-out queries never refill the cache, hit rate stays stuck at 20% forever.',
    catchAtScale:
      'Rolling back a bad deploy or waiting for the spike to pass will not recover a metastable outage. You must actively cut offered load well below capacity (edge shedding / boot throttling), let queues drain and caches refill, and ramp traffic back up in small steps so you do not overshoot back into collapse.',
  },
  {
    id: 'admission-modes',
    category: 'Admission & Isolation',
    title: 'Admission modes: Unbounded FIFO vs. Fixed cap vs. CoDel+LIFO vs. Adaptive limits',
    summary: 'How modern proxies decide when to queue, when to drop, and what concurrency cap L to set.',
    definition:
      'Admission control bounds how many requests enter a service so goodput stays flat instead of collapsing. The four strategies trade simplicity against how well they track changing latency.',
    howItWorks:
      '• Unbounded FIFO: accepts everything; guarantees stale work and OOM under sustained overload.\n• Fixed cap L: rejects over L with 503. Easy to configure, but if L = 1,000 was sized for 50 ms latency, a 2 s slowdown turns L into 10+ seconds of queue wait.\n• CoDel + Adaptive LIFO (Facebook): once minimum queue sojourn stays above a short target (e.g. 5–100 ms), switch from FIFO to LIFO (serve newest requests first so served clients are still waiting) and drop queued entries older than the target.\n• Adaptive limits (Envoy gradient / AIMD / Uber Vegas): continuously adjust L from latency. Envoy computes gradient = (minRTT + B) / sampleRTT and updates L_new = gradient × L_old + √L. When latency spikes, gradient < 1 shrinks L; when healthy, +√L probes upward. AIMD adds linearly and halves on spikes; Vegas tracks queue depth from RTT inflation.',
    catchAtScale:
      'Latency-driven adaptive limiters cannot distinguish “my own CPU is overloaded” from “my downstream dependency is slow”—both raise sampleRTT. Always set a concurrency floor (e.g. CPU core count as in Uber Cinnamon), periodically re-measure minRTT with jitter across hosts, and pair the limiter with timeouts and breakers.',
  },
  {
    id: 'deadline-propagation',
    category: 'Admission & Isolation',
    title: 'Deadline propagation & preventing timeout inversion',
    summary: 'Stop downstream workers from burning seconds on a request the edge already timed out.',
    definition:
      'Timeout inversion occurs when a downstream RPC timeout (e.g. an HTTP client’s default 30 s) is longer than the upstream caller’s deadline (e.g. a 3 s edge load balancer timeout). Deadline propagation passes the remaining time budget across every hop in a header (such as gRPC’s grpc-timeout).',
    howItWorks:
      'POST /checkout arrives at the edge with a 3,000 ms deadline. After 400 ms spent in auth and cart lookup, checkout has 2,600 ms left. Before calling the tax service, checkout computes per-call timeout = min(remaining − margin, 2 × p99.9) = 500 ms and sends deadline=2600ms downstream. If a request sat in a queue for 3.1 s, the worker checks the deadline on dequeue, sees remaining ≤ 0, and drops it immediately without calling tax or burning CPU.',
    catchAtScale:
      'Always propagate remaining duration (e.g. 2,600 ms left), not an absolute wall-clock timestamp—clock skew between hosts (M07) can make a healthy request look expired or give a stale request extra seconds. And remember: non-idempotent writes (like payment capture) still need idempotency keys when timed out mid-flight.',
  },
  {
    id: 'bulkheads-criticality-breakers',
    category: 'Admission & Isolation',
    title: 'Bulkheads, criticality-aware shedding (4 buckets) & circuit breakers',
    summary: 'Keep decorative dependencies from killing checkout, and remember that slow ≠ failed without a timeout.',
    definition:
      'Three isolation tools work together: bulkheads partition worker/connection pools per dependency; criticality shedding tags requests into priority tiers so overload drops the least important work first; circuit breakers stop calling a failing dependency and return a fallback while probing periodically.',
    howItWorks:
      'Instead of one shared 400-thread pool, checkout allocates separate bulkheads sized via Little’s Law: 150 slots for payments, 100 for tax, 30 for recommendations. Every incoming request carries a criticality header from Netflix’s 4-bucket model: Critical (P0 checkout), Degraded (P1 browse), Best-Effort (P2 personalized recs), Bulk (P3 prefetch/batch). Under overload, P3 and P2 shed first with 503. Meanwhile, recommendations sits behind a 200 ms timeout + circuit breaker (trips open for 10 s at ≥50% errors in 5 s) that falls back to a static bestseller list.',
    catchAtScale:
      'A classic failure mode is a breaker with no timeout: if tax hangs for 25 s instead of returning HTTP 500, the breaker sees 0% errors and never opens while every thread blocks. Turn slowness into countable failures with a short timeout (or Resilience4j’s slow-call-rate threshold), and make sure shedding cooperates with CPU autoscaling so shedding doesn’t starve the autoscaler of its scale-out signal.',
  },
  {
    id: 'red-use-burn-rate',
    category: 'Observability',
    title: 'RED vs. USE & multi-window multi-burn-rate SLO alerts',
    summary: 'Page on user pain at the load balancer—never on raw CPU or noisy 1-minute error spikes.',
    definition:
      'RED (Rate, Errors, Duration) measures user-facing symptoms at the service edge; USE (Utilisation, Saturation, Errors) measures internal resources (worker pools, queues, connections, CPU) to explain why RED degraded. Error-budget burn rate measures how fast you are consuming your allowed monthly failures: burn = error_rate ÷ (1 − SLO).',
    howItWorks:
      'For a 99.9% 30-day SLO, your allowed error budget is 0.1% (1× burn exhausts it in 30 days). A single 1% error rate is 10× burn. Google’s SRE Workbook pairs a long window (catching budget impact) with a short confirmation window (resetting fast when fixed):\n• Fast-burn page: 14.4× over 1 h AND 5 min → burns 2% of the 30-day budget in 1 hour (1.44% error rate for 99.9% SLO).\n• Slow-burn page: 6× over 6 h AND 30 min → burns 5% of the monthly budget in 6 hours.\n• Ticket only: 1× over 3 days AND 6 h → burns 10% over 3 days.',
    catchAtScale:
      'Always compute the SLI at the load balancer so client timeouts (504) and fast rejections (503) count as bad—in-process service metrics miss requests that never reached a worker. Add a minimum-request guard for low-traffic services so 2 bad requests at 3 a.m. do not wake an engineer.',
  },
  {
    id: 'head-vs-tail-sampling',
    category: 'Observability',
    title: 'Head vs. Tail trace sampling',
    summary: 'Why 1% head sampling throws away 99% of incident traces—and what tail sampling costs.',
    definition:
      'Distributed tracing stitches spans across services via a shared trace_id. Head-based sampling decides whether to keep a trace at request entry before anyone knows if it will fail; tail-based sampling buffers all spans until the trace finishes, then keeps 100% of error and slow traces plus a small baseline sample.',
    howItWorks:
      'At 2,000 req/s with 10 spans per trace, 1% head sampling keeps 20 traces/s cheaply, but during a 1% error spike it discards 99% of the failing traces you actually need to debug. With OpenTelemetry Collector tail sampling, a stateless load-balancing exporter tier hashes by trace_id so every span of trace_89f1 lands on the same collector instance. That collector buffers spans in RAM for decision_wait (default 30 s) — holding 2,000 × 10 × 30 = 600,000 spans in memory — then keeps every trace with status=ERROR or latency > 1 s plus 1% of healthy traces.',
    catchAtScale:
      'Tail sampling is stateful infrastructure: if spans for one trace scatter across different collectors, decisions break; if traffic spikes 5× during an outage, collector RAM can OOM right when you need traces most. Bound num_traces and decision_wait, and only add tail sampling after edge RED metrics and burn-rate pages are solid.',
  },
];

// ===========================================================================
// §1 brief

export const coreProblem: string[] = [
  'Every service has a finite amount of concurrency (threads, connections, GPU slots, DB sessions) and every request holds some of it for its service time. Little’s law ties them together: in-flight = arrival rate × time held. Overload happens in two ways, and the second is the one that takes companies down: (1) more demand: arrival rate rises past capacity = concurrency ÷ hold time (a surge, a retry wave, a lost zone); (2) longer holds: demand is unchanged but each request holds its slot longer (a slow dependency, a cache flush that sends work to the database, GC). A 20× slower dependency is a 20× capacity cut, with CPU near idle.',
  'Once demand exceeds capacity, a queue forms. Queued requests age; when they are older than the client’s timeout the client leaves and retries, but the server still does the work for the abandoned copy. Throughput stays high while goodput (responses that arrive in time to be used) falls towards zero. If retries, stale queued work or a cache that only refills from successful requests keep offered load above capacity after the trigger ends, the system is in a metastable failure: a second stable state that only cutting load gets it out of.',
  'Observability is how you see this before users report it: measure symptoms at the edge (RED: rate, errors, duration; SLI = good/valid at the load balancer), measure resources to explain them (USE: utilisation, saturation, errors per pool), page on error-budget burn rate, and keep the traces of slow and failed requests.',
];

export const needTable = [
  {
    need: 'Survive a slow dependency',
    naive: 'Default HTTP client timeout (30 s+), one shared thread pool',
    breaks: 'Every worker blocks on the slow call; capacity = c ÷ (S + D) collapses; healthy endpoints starve',
    works: 'Timeout below the caller’s remaining deadline, bulkhead per dependency, breaker + fallback',
  },
  {
    need: 'Never reject a request',
    naive: 'Unbounded FIFO queue in front of the pool',
    breaks:
      'Queue time grows past the client timeout; the server spends all capacity on requests nobody is waiting for; retries refill the queue',
    works: 'Bounded queue, CoDel (drop when the queue has been standing) + adaptive LIFO, deadline propagation (drop expired before work)',
  },
  {
    need: 'Right concurrency limit',
    naive: 'Fixed limit from last year’s load test',
    breaks: 'Little’s law: the right limit changes when latency changes; a limit sized for 30 ms admits a standing queue at 400 ms',
    works: 'Adaptive limit (gradient / Vegas / AIMD) from observed latency, with a floor; Uber Cinnamon, Envoy, Netflix concurrency-limits',
  },
  {
    need: 'Shed the right work',
    naive: 'Drop randomly or by arrival order',
    breaks: 'Prefetch and health checks compete with checkout',
    works: 'Criticality on every request (critical / degraded / best-effort / bulk), shed lowest first, propagate criticality downstream',
  },
  {
    need: 'Know when to page',
    naive: 'CPU > 80%, error rate > 1% for 1 min',
    breaks: 'CPU is idle while threads block on IO; 1-minute thresholds flap at low traffic and miss slow burns',
    works: 'SLI at the LB, multi-window multi-burn-rate alerts (14.4× over 1 h and 5 min, 6× over 6 h and 30 min, 1× over 3 d ticket)',
  },
  {
    need: 'Debug the incident',
    naive: '1% head-sampled traces',
    breaks: 'The decision is made before the request is slow; 99% of the interesting traces are discarded',
    works: 'Tail-based sampling: keep all errors and slow traces plus a small random share, routed per trace id to one collector',
  },
];

export const lenses = [
  {
    lens: 'FAANG',
    text: 'Metastable failures: the trigger (a slow dependency, a cache flush, a surge) ends but retries, stale queued work and cold caches keep the system down; the answer is shedding that keeps goodput flat, criticality-aware drops and client-side throttling.',
  },
  {
    lens: 'Data / Infra',
    text: 'Pipelines cannot shed billing events, so they need bounded queues and backpressure all the way to the source; tail-based trace sampling keeps the traces that explain an incident.',
  },
  {
    lens: 'SaaS',
    text: 'One slow dependency exhausts the shared thread pool; timeouts shorter than the caller’s, bulkheads per dependency, and SLO burn-rate pages instead of CPU thresholds.',
  },
];

export const naive = [
  {
    claim: '“It’s a capacity problem; autoscale.”',
    why: 'When a downstream dependency slows down, worker threads park waiting on network I/O so CPU drops near idle—meaning CPU-based autoscaling never triggers. Even if you force-scale, spinning up new pods takes minutes and simply adds more concurrent callers hammering the already-overloaded dependency. Netflix’s services autoscale on CPU, so they only shed low-priority traffic once CPU reaches the autoscaling target, ensuring shedding and scaling cooperate rather than compete (verified, InfoQ on Netflix 2024).',
  },
  {
    claim: '“Queues absorb bursts.”',
    why: 'A small bounded queue absorbs a brief millisecond traffic burst, but a standing queue (where arrivals continuously outpace completions) only adds wait time without adding throughput. Once queue wait exceeds the client timeout, FIFO serves the oldest, already-abandoned requests first. Facebook found “many of our worst incidents involved large numbers of requests sitting in queues awaiting processing” and moved to a CoDel variant plus adaptive LIFO (verified via The Morning Paper summary of Maurer 2015).',
  },
  {
    claim: '“When the trigger is gone, we recover.”',
    why: 'Temporary triggers frequently tip systems into a self-sustaining metastable collapse. Slack’s 2-22-22 outage began when a Consul agent rollout flushed memcached nodes at peak: cache misses triggered a scatter query across every Vitess shard, DB latency exploded, queries timed out, and because timed-out queries could not refill the cache, pausing the rollout did nothing. Only throttling client boots—and raising the cap in small steps after the first raise overshot—broke the loop (verified, Slack 2022). Huang et al. documented 22 such failures across 11 organisations, including at least 4 of 15 major AWS outages in a decade (verified, OSDI 2022 abstract).',
  },
  {
    claim: '“Fast failures are fine for the median.”',
    why: 'Shedding 60% of incoming traffic with 2 ms HTTP 503s makes aggregate p50 latency look phenomenal right in the middle of a major outage because fast rejections drag the median down. Always separate rejected-request latency from successful-request latency so load shedding cannot disguise slowness (verified, AWS Builders’ Library).',
  },
  {
    claim: '“A circuit breaker protects us.”',
    why: 'A standard circuit breaker trips on error count or error percentage. If a dependency degrades from 50 ms to 20 seconds without returning HTTP 5xx—and your HTTP client has no short timeout—the breaker observes 0% errors and stays closed while every thread blocks. Turn slowness into countable failures with a timeout shorter than the caller’s deadline, or use a slow-call-rate breaker threshold (Release It! pairs timeouts and breakers for this reason).',
  },
  {
    claim: '“Page on errors > 1% for a minute.”',
    why: 'Raw short-window error thresholds fail in both directions. Against a 99.9% monthly SLO (0.1% allowed errors), a 1% error rate is a 10× burn: a 1-minute hiccup burns just 0.02% of the month’s budget yet wakes on-call unnecessarily, while a steady 0.5% error leak silently consumes the entire 30-day budget in 6 days without ever crossing 1%. Multi-window burn-rate alerts tie pages directly to how fast error budget is disappearing (verified, SRE Workbook).',
  },
];

export const tradeoffs = [
  {
    title: 'Queue vs reject (latency vs availability under overload)',
    mid: '“Put a queue in front so we never drop requests.”',
    signal:
      'A queue only helps if its drain time stays below the client’s deadline; size it as max queue ≈ capacity × (deadline − service time). Drop requests that have sat too long (CoDel) or whose propagated deadline already expired, switch to LIFO when a queue is standing so the freshest callers still get answers, and frame the target as flat goodput past the knee rather than zero rejections.',
  },
  {
    title: 'Static vs adaptive limits',
    mid: '“Set max threads to 200 and a rate limit from the load test.”',
    signal:
      'By Little’s law, safe concurrency equals throughput × latency—and both shift in production. Adaptive limiters (TCP-Vegas or gradient) shrink concurrency automatically when latency climbs, protecting downstream services. Because they cannot tell “I am overloaded” from “my dependency is slow”, pair them with a floor (Uber uses CPU core count), periodic reference-latency resets, and a timeout-backed circuit breaker + fallback.',
  },
  {
    title: 'What to alert on (symptoms vs causes)',
    mid: '“Alert on CPU, memory, error rate and p99 per service.”',
    signal:
      'Page strictly on customer-visible symptoms measured at the load balancer (SLI = good ÷ valid, counting 504 timeouts and 503 fast rejects as bad). Use multi-window burn-rate rules tied to budget consumed (2% in 1 h pages; 10% in 3 days tickets) with a low-traffic guard, link directly to per-pool USE dashboards for root-cause diagnosis, and tail-sample traces so 100% of error and slow traces survive.',
  },
];

// ===========================================================================
// §3 Matrix

export const criteria: TradeoffCriterion[] = [
  { key: 'mechanism', label: 'Mechanism', description: 'What it does under load' },
  { key: 'signal', label: 'Reacts to', description: 'In-flight, latency, errors, CPU, SLI' },
  { key: 'scope', label: 'Decision scope', description: 'Per instance / per gateway node / global' },
  { key: 'adaptive', label: 'Adapts automatically', kind: 'boolean', description: 'Limit or threshold moves with observed behaviour' },
  { key: 'gotcha', label: 'Gotcha', description: 'The operational trap' },
  { key: 'ops', label: 'Ops ease', kind: 'rating', description: '5 = nothing to run' },
];

export const options: TradeoffOption[] = [
  {
    id: 'cloudrun-conc',
    name: 'Cloud Run max concurrency',
    provider: 'gcp',
    category: 'Admission & shedding',
    values: {
      mechanism: 'Fixed max concurrent requests per instance; autoscaler adds instances',
      signal: 'In-flight per instance, CPU',
      scope: 'Per instance',
      adaptive: false,
      gotcha: 'Max 1,000; default 80 (console) or 80 × vCPU (gcloud/Terraform) (verified); behaviour when every instance is full is not on that page (unverified)',
      ops: 5,
    },
    notes: (
      <>
        <em>(verified Dec 2026)</em> concurrency can be set up to <strong>1,000</strong> per instance; gcloud/Terraform default to{' '}
        <strong>80 × vCPUs</strong>, the console to <strong>80</strong>, applied only when a service is created. Concurrency is a
        <em> maximum</em>; Cloud Run may route fewer requests to a CPU-saturated instance and scale out instead. Setting
        concurrency to 1 hurts burst absorption because every concurrent request forces a cold start. <strong>Plain-English trap:</strong>{' '}
        this is a static cap per container, so if a dependency slows down while concurrency is fixed at 80, each instance serves{' '}
        <code>80 ÷ hold</code> req/s and tricks the autoscaler into spawning even more containers that pile onto the slow dependency.
      </>
    ),
  },
  {
    id: 'lambda-rc',
    name: 'Lambda reserved concurrency',
    provider: 'aws',
    category: 'Admission & shedding',
    values: {
      mechanism: 'Caps concurrent executions of a function; excess throttled (429) (unverified)',
      signal: 'In-flight',
      scope: 'Per function, account-wide',
      adaptive: false,
      gotcha: 'A cap protects the dependency but async invokes retry and queue for hours (unverified)',
      ops: 5,
    },
    notes: (
      <>
        A per-function concurrency cap acts as the simplest bulkhead on AWS: it stops one noisy function from starving the rest
        of the account’s concurrency pool and caps max simultaneous database connections. Synchronous callers immediately receive
        throttling errors (429), whereas asynchronous event sources queue and retry automatically <em>(unverified details)</em>—which
        can create hours-long stale backlogs if left unchecked. Always count throttles as bad in your edge SLI.
      </>
    ),
  },
  {
    id: 'envoy-adaptive',
    name: 'Envoy adaptive concurrency filter',
    provider: 'oss',
    category: 'Admission & shedding',
    values: {
      mechanism: 'Gradient controller: gradient = (minRTT + B)/sampleRTT, limit = gradient·limit + √limit; 503 over limit (verified)',
      signal: 'Latency (sampled percentile)',
      scope: 'Per Envoy instance',
      adaptive: true,
      gotcha: 'minRTT is re-measured by pinning concurrency to min_concurrency (default 3): expect 503s during the window; jitter it across hosts (verified)',
      ops: 3,
    },
    notes: (
      <>
        <em>(verified Dec 2026)</em> computes <code>gradient = (minRTT + B) / sampleRTT</code> where <code>B = minRTT × buffer_pct</code>{' '}
        gives a small jitter cushion, then sets <code>limit_new = gradient × limit_old + √limit</code>. In plain English: when
        observed latency rises above baseline <code>minRTT</code>, <code>gradient &lt; 1</code> shrinks the concurrency cap; when
        latency is healthy, <code>+√limit</code> probes slightly higher to discover extra capacity. Envoy periodically re-measures
        baseline <code>minRTT</code> by pinning concurrency down to <code>min_concurrency</code> (default 3)—and also after 5
        consecutive windows stuck at the minimum—so jitter that window across pods to avoid synchronized fleet-wide 503 blips.
        Same blind spot as the simulator: a slow upstream raises <code>sampleRTT</code> and shrinks your cap, so pair it with timeouts and a breaker.
      </>
    ),
  },
  {
    id: 'netflix-cl',
    name: 'Netflix concurrency-limits (Java)',
    provider: 'oss',
    category: 'Admission & shedding',
    values: {
      mechanism: 'Vegas / gradient / AIMD limiters as a servlet filter or gRPC interceptor; partitioned by priority',
      signal: 'Latency, drops',
      scope: 'Per instance',
      adaptive: true,
      gotcha:
        'Netflix uses it for service-level prioritized shedding (critical / degraded / best-effort / bulk) (verified via InfoQ); Uber found vanilla Vegas drifts upward without reference resets (verified)',
      ops: 3,
    },
    notes: (
      <>
        Open-source Java library implementing Vegas, Gradient2, and AIMD adaptive limiters. Netflix runs it as a servlet filter
        in the Play API, reading criticality headers and slicing capacity across four priority buckets (critical, degraded,
        best-effort, bulk): during a real outage that triggered a prefetch surge, prefetch availability dropped to ~20% while
        user-initiated playback stayed above 99.4% <em>(verified via InfoQ, Nov 2024)</em>. Uber’s Cinnamon team recommends it as
        a starting point and built a Vegas-style auto-tuner after finding vanilla Vegas drifts upward during long overloads
        without periodic reference-latency resets <em>(verified, Uber 2023)</em>.
      </>
    ),
  },
  {
    id: 'apim-breaker',
    name: 'Azure API Management backend circuit breaker',
    provider: 'azure',
    category: 'Breakers & timeouts',
    values: {
      mechanism: 'Trips on failure count or % in an interval for status-code ranges; returns 503 for the trip duration; can honour Retry-After (verified)',
      signal: 'Errors (status codes)',
      scope: 'Per gateway instance, not synchronized (verified)',
      adaptive: false,
      gotcha: 'One rule per backend; not in Consumption tier; Azure OpenAI 429s may carry Retry-After of up to a day (verified)',
      ops: 4,
    },
    notes: (
      <>
        <em>(verified Dec 2026)</em> trips when failures for chosen HTTP status ranges cross a count or percentage threshold in an
        interval; while open, APIM short-circuits clients with <strong>503</strong> for the trip duration and can optionally honour
        upstream <code>Retry-After</code> headers (watch out on Azure OpenAI, where a 429 can return a very long <code>Retry-After</code>).
        Because gateway nodes do <strong>not</strong> share breaker state, tripping is approximate across instances; only one rule
        per backend is allowed, and Consumption tier is unsupported. Load-balanced pools (≤ 30 backends) automatically fail over
        to lower-priority groups when higher ones trip. Sits beside APIM’s rate-limit policies (rate limiting is M24).
      </>
    ),
  },
  {
    id: 'envoy-cb',
    name: 'Envoy circuit breaking + outlier detection',
    provider: 'oss',
    category: 'Breakers & timeouts',
    values: {
      mechanism: 'Caps connections, pending requests, requests, retries per upstream cluster; ejects hosts on consecutive 5xx (unverified defaults: 1,024 each, 3 retries)',
      signal: 'In-flight, errors',
      scope: 'Per Envoy instance',
      adaptive: false,
      gotcha: '“Circuit breaker” here is a concurrency cap, not Nygard’s open/half-open breaker; defaults are far above what a small upstream can take (unverified)',
      ops: 3,
    },
    notes: (
      <>
        Naming gotcha: Envoy’s “circuit breakers” are actually per-upstream-cluster concurrency caps on connections, pending
        requests, active requests, and concurrent retries <em>(unverified defaults of 1,024 and 3)</em>—in other words, a
        bulkhead rather than Nygard’s closed/open/half-open state machine. Separate <strong>outlier detection</strong> ejects
        individual unhealthy backend hosts after consecutive 5xx or gateway errors <em>(unverified)</em>. Always lower{' '}
        <code>max_pending_requests</code> so queue drain time stays shorter than the caller’s deadline.
      </>
    ),
  },
  {
    id: 'resilience4j',
    name: 'Resilience4j',
    provider: 'oss',
    category: 'Breakers & timeouts',
    values: {
      mechanism: 'CircuitBreaker (failure-rate and slow-call-rate thresholds), Bulkhead (semaphore / thread pool), TimeLimiter (unverified names)',
      signal: 'Errors, slow calls',
      scope: 'Per process',
      adaptive: false,
      gotcha: 'Slow-call threshold is the fix for “breaker that never trips”; a thread-pool bulkhead per dependency costs threads (unverified)',
      ops: 3,
    },
    notes: (
      <>
        Lightweight Java resilience library providing a sliding-window circuit breaker that can trip on <strong>slow-call rate</strong>{' '}
        as well as error rate—directly fixing this chapter’s “breaker that never trips” failure mode when a dependency hangs
        instead of returning 5xx. Also includes semaphore bulkheads (cheap, runs on caller thread) vs. thread-pool bulkheads
        (stronger isolation and timeouts, at the cost of extra threads) plus TimeLimiter for async futures{' '}
        <em>(unverified configuration names)</em>.
      </>
    ),
  },
  {
    id: 'ecs-sc',
    name: 'ECS Service Connect / App Mesh-style proxies',
    provider: 'aws',
    category: 'Breakers & timeouts',
    values: {
      mechanism: 'Managed Envoy sidecar with timeouts and outlier detection (unverified)',
      signal: 'Errors, timeouts',
      scope: 'Per task',
      adaptive: false,
      gotcha: 'App Mesh is being retired; check the current managed-mesh option before designing on it (unverified)',
      ops: 4,
    },
    notes: (
      <>
        AWS’s managed Envoy sidecar for ECS provides per-service timeouts and outlier detection without operating your own service
        mesh control plane <em>(unverified feature set)</em>. Note that AWS App Mesh has an announced end of support{' '}
        <em>(unverified date)</em>, so verify the active managed-proxy option before committing a design to it.
      </>
    ),
  },
  {
    id: 'cw-slo',
    name: 'CloudWatch Application Signals SLOs',
    provider: 'aws',
    category: 'SLO alerting',
    values: {
      mechanism: 'SLOs on latency/availability with burn-rate metrics per look-back window; alarms on burn rate (verified via docs search; Nov 2024 launch)',
      signal: 'SLI',
      scope: 'Per service',
      adaptive: false,
      gotcha: 'Burn rate = error rate in window ÷ (1 − goal); add a low-traffic guard and combine windows in a composite alarm (secondary: AWS Ops blog)',
      ops: 4,
    },
    notes: (
      <>
        <em>(verified via AWS docs search, Dec 2026; procedure page not read in full)</em> Application Signals computes burn
        rates over configurable look-back windows using <code>burn rate = window error rate ÷ (100% − SLO goal)</code> and
        supports native alarms on them (performance-goal burn rates launched November 2024). To replicate SRE Workbook multi-window
        alerting, combine long and short burn-rate alarms into a composite alarm and add a low-traffic guard so quiet overnight
        traffic doesn’t false-page <em>(secondary: AWS Ops blog)</em>.
      </>
    ),
  },
  {
    id: 'gcp-slo',
    name: 'Cloud Monitoring SLOs + burn-rate alerts',
    provider: 'gcp',
    category: 'SLO alerting',
    values: {
      mechanism: 'Request- or window-based SLOs; alert policies on burn rate (unverified function name select_slo_burn_rate)',
      signal: 'SLI',
      scope: 'Per service',
      adaptive: false,
      gotcha: 'Needs a good/total SLI; define it at the LB to include timeouts and fast rejects (unverified)',
      ops: 4,
    },
    notes: (
      <>
        Native request-based (good requests ÷ total requests) or window-based (good minutes ÷ total minutes) SLOs with burn-rate
        alert policies over a look-back window <em>(unverified)</em>. Always attach the SLI at the external HTTP(S) load balancer
        rather than inside app pods so edge timeouts (504) and fast load-shedding rejections (503) are counted as bad.
      </>
    ),
  },
  {
    id: 'sloth',
    name: 'Prometheus + Sloth / Pyrra',
    provider: 'oss',
    category: 'SLO alerting',
    values: {
      mechanism: 'Generates multi-window multi-burn-rate recording and alert rules from an SLO spec (unverified)',
      signal: 'SLI',
      scope: 'Per SLO',
      adaptive: false,
      gotcha: 'Long windows (6 h, 3 d) are expensive queries without recording rules (unverified)',
      ops: 3,
    },
    notes: (
      <>
        Open-source spec generators that compile a short YAML SLO definition into the full set of Google SRE Workbook multi-window,
        multi-burn-rate Prometheus alerts (14.4× over 1 h & 5 m, 6× over 6 h & 30 m, 1× over 3 d & 6 h) plus pre-aggregated
        recording rules so 6-hour and 3-day range queries don’t crush Prometheus{' '}
        <em>(unverified tool details; the windows are verified from the Workbook)</em>.
      </>
    ),
  },
  {
    id: 'xray',
    name: 'AWS X-Ray',
    provider: 'aws',
    category: 'Tracing & sampling',
    values: {
      mechanism: 'Head sampling in the SDK; default rule records the first request each second and 5% of the rest (verified)',
      signal: 'Request properties',
      scope: 'Per host (reservoir) + central rules',
      adaptive: false,
      gotcha: 'Head sampling decides before the request is slow; incident traces are mostly dropped (verified default; consequence is inference)',
      ops: 4,
    },
    notes: (
      <>
        <em>(verified Dec 2026)</em> default sampling uses a per-host reservoir of <strong>1 request/second plus 5% of additional
        requests</strong>, propagating the decision via <code>X-Amzn-Trace-Id</code> (<code>Sampled=1</code>). X-Ray cleanly
        buckets 4xx as Error, 5xx as Fault, and 429 as Throttle (mapping neatly to RED’s Errors). Because the keep/drop coin flip
        happens at request entry before latency or status is known, it throws away ~95% of failing incident traces.
      </>
    ),
  },
  {
    id: 'appinsights',
    name: 'Azure Monitor Application Insights',
    provider: 'azure',
    category: 'Tracing & sampling',
    values: {
      mechanism: 'Adaptive (rate-targeted) head sampling in SDKs; ingestion sampling (unverified)',
      signal: 'Telemetry volume',
      scope: 'Per SDK instance',
      adaptive: true,
      gotcha: 'Adaptive sampling lowers the rate during incidents, exactly when volume spikes (unverified)',
      ops: 4,
    },
    notes: (
      <>
        SDK adaptive sampling aims for a fixed telemetry items/second ceiling and automatically lowers the sampling percentage
        whenever traffic surges <em>(unverified)</em>. The irony: during a retry storm or incident—when volume spikes and you need
        visibility most—it samples more aggressively. Override it with fixed-rate sampling or explicitly exclude exceptions/5xx
        from sampling so incident forensics survive.
      </>
    ),
  },
  {
    id: 'otel-tail',
    name: 'OpenTelemetry Collector tail sampling',
    provider: 'oss',
    category: 'Tracing & sampling',
    values: {
      mechanism: 'Buffers spans per trace, decides after decision_wait (30 s default, 50,000 traces in memory) with policies such as latency, status_code, probabilistic (verified)',
      signal: 'Whole trace',
      scope: 'Per collector; all spans of a trace must reach the same collector (verified)',
      adaptive: false,
      gotcha: 'Needs a load-balancing exporter tier by trace id; memory grows with decision_wait × traffic; beta for traces (verified)',
      ops: 2,
    },
    notes: (
      <>
        <em>(verified Dec 2026)</em> holds spans in memory for <code>decision_wait</code> (default <strong>30 s</strong>, up to{' '}
        <code>num_traces</code> = <strong>50,000</strong> traces by default) before applying policies like <code>latency</code>,{' '}
        <code>status_code</code>, <code>probabilistic</code>, <code>rate_limiting</code>, <code>span_count</code>,{' '}
        <code>ottl_condition</code>, and <code>composite</code>. Because <strong>all spans of one trace must arrive at the same
        collector</strong>, you must run a two-tier topology: a stateless front tier using the load-balancing exporter (hashing by{' '}
        <code>trace_id</code>) feeding a stateful tail-sampling back tier. RAM scales with <code>decision_wait × traffic</code>;
        stability is beta for traces.
      </>
    ),
  },
];

export const matrixFootnote =
  'Indicative; verify against current vendor docs. “Verified Dec 2026” means read from the vendor’s documentation on the build date; (unverified) cells need a check before shipping.';

// ===========================================================================
// §4 AI angle

export interface AiRow {
  concept: string;
  text: string;
}

export const aiRows: AiRow[] = [
  {
    concept: 'The GPU’s concurrency limit is KV-cache memory',
    text: 'In LLM serving, the worker pool is the GPU’s KV-cache batch slots (max concurrent token sequences), and hold time is proportional to prompt + output length. A sudden shift toward long-context prompts acts just like a “slow dependency”: effective req/s capacity drops even when QPS is flat. Admit work by estimated tokens in flight, not raw request count (principle; no vendor figure).',
  },
  {
    concept: 'Goodput is the LLM serving metric',
    text: 'Modern inference systems measure goodput as the share of requests meeting both TTFT (time to first token—how long the user stares at a blank screen) and TPOT (time per output token—streaming speed). Letting a queue grow past the TTFT SLO turns every request into wasted GPU compute just like an unbounded FIFO queue. Bound queues by TTFT budget and shed or downgrade (smaller model, shorter max_tokens) instead of queueing (unverified attribution; DistServe-style “goodput” framing).',
  },
  {
    concept: 'Retries are expensive and agents amplify them',
    text: 'Retrying a half-finished 2,000-token generation throws away all compute already spent; an autonomous agent loop that retries every tool call on HTTP 429 multiplies offered load by the loop depth. Enforce a per-agent-run retry budget, honour upstream Retry-After headers (Azure OpenAI 429s can carry very long ones; APIM’s breaker can honour them; verified), and checkpoint long generations so they can resume.',
  },
  {
    concept: 'Criticality maps to product tiers',
    text: 'Interactive user chat is P0 critical, background document summarisation and offline evals are P3 bulk, and indexing embeddings are P2 best-effort. Shed bulk first and reserve a guaranteed slot floor for interactive traffic—the exact same four-bucket scheme Netflix runs in production (verified for Netflix; mapping is a recommendation).',
  },
  {
    concept: 'Adaptive limits misread model latency',
    text: 'Total LLM latency scales directly with how many tokens the model generates, so a naive gradient limiter keyed on raw request latency misreads a legitimate 1,500-token essay as overload and slashes concurrency. Normalise latency by output tokens (ms per output token) or track prefill queue wait before feeding an adaptive limiter.',
  },
  {
    concept: 'SLOs and tail sampling for AI',
    text: 'Page on TTFT and error-budget burn at the API gateway, never on GPU utilisation (a healthy batched GPU runs near 100% utilisation by design). Tail-sample traces that are slow, error out, trip a safety filter, or exceed a token-cost threshold; 1% head sampling almost never captures the 30-second runaway agent loop you need to debug.',
  },
];

// ===========================================================================
// §5 RFC

export const doc: DesignDoc = {
  title: 'RFC-731: Checkout API Resilience for Peak Season',
  author: 'Marcus Lindqvist, Commerce Platform',
  status: 'In review',
  date: '2026-11-28',
  reviewers: ['SRE', 'Payments', 'Tax Platform', 'Observability'],
  sections: [
    {
      heading: 'Context',
      blocks: [
        {
          type: 'p',
          content: [
            'Checkout peaked at 3,000 requests per second last November and we expect 4,500 this year. ',
            'Two incidents last season started with a slow downstream service and ended with checkout unavailable for over twenty minutes. ',
            'This RFC sets the resilience and alerting standard for the checkout service before the code freeze.',
          ],
        },
      ],
    },
    {
      heading: 'Request handling',
      blocks: [
        {
          type: 'p',
          content: [
            'The edge load balancer times out client requests after 3 seconds and returns a 504. ',
            {
              text: 'Calls from checkout to tax, payments and recommendations use our standard HTTP client with its default 30-second timeout so that slow responses still complete. ',
              flawId: 'timeout-inversion',
            },
            {
              text: 'All three dependencies are called from one shared pool of 400 worker threads per region, which keeps utilisation high. ',
              flawId: 'shared-pool',
            },
            {
              text: 'When every worker is busy, new requests wait in an unbounded FIFO queue, so no customer request is ever rejected during a spike. ',
              flawId: 'unbounded-fifo',
            },
            'Client retries use a 10% retry budget with jittered backoff, and every request carries an idempotency key.',
          ],
        },
      ],
    },
    {
      heading: 'Scaling',
      blocks: [
        {
          type: 'p',
          content: [
            'Pods autoscale on CPU at 65% with a floor of 40 pods per region. ',
            'We will load-test at 6,000 requests per second, 1.3 times the forecast peak, two weeks before the freeze. ',
            'Recommendation results are cached for ten minutes, and a cache miss falls back to a static bestseller list.',
          ],
        },
      ],
    },
    {
      heading: 'Observability',
      blocks: [
        {
          type: 'p',
          content: [
            'Traces are tail-sampled: all errors and requests slower than one second are kept, plus 1% of the rest. ',
            {
              text: 'On-call is paged when pod CPU exceeds 80% for five minutes or when the service error rate exceeds 1% over any one-minute window. ',
              flawId: 'cpu-error-paging',
            },
            'Dashboards show request rate, errors and latency per endpoint, and pool utilisation and queue length per region.',
          ],
        },
      ],
    },
  ],
};

export const flaws: DesignFlaw[] = [
  {
    id: 'timeout-inversion',
    title: 'Dependency timeout (30 s) far above the caller’s deadline (3 s)',
    severity: 'critical',
    category: 'Timeouts & deadlines',
    comment: (
      <>
        This is classic{' '}
        <HintTerm hint="When a downstream RPC timeout is longer than the upstream caller's deadline, workers stay blocked producing responses the caller already timed out on.">
          timeout inversion
        </HintTerm>
        : the edge load balancer gives up at 3 s and sends the browser a 504, yet a checkout worker waiting on tax can stay
        parked for 30 s. By Little’s law, if tax slows to 2 s, each request holds a worker for ~2 s instead of ~100 ms—so 400
        threads drop from 4,000 req/s down to ~200 req/s against 3,000 offered. Everything after 3 s is pure wasted work for an
        abandoned client. Worse, because tax responds in 2–10 s instead of hitting the 30 s timeout, tax never counts as{' '}
        <em>failed</em>, so no circuit breaker or fallback ever engages. This is exactly how last season’s two incidents turned
        “tax is slow” into “checkout is down”.
      </>
    ),
    fix: (
      <>
        Propagate the remaining edge deadline (starting at 3 s) in a request header (remaining duration, not wall-clock time to
        avoid clock skew) and derive every outbound timeout as{' '}
        <code>min(remaining − margin, 2 × dependency p99.9)</code>—for example 300–800 ms for tax. Check the deadline on dequeue
        and before each RPC, abandoning expired work immediately. Pair with a circuit breaker (tripping on both error rate and
        slow-call rate) and explicit fallbacks (e.g. estimated tax for cart display, never for final payment capture).
      </>
    ),
  },
  {
    id: 'unbounded-fifo',
    title: 'Unbounded FIFO queue that “never rejects”',
    severity: 'critical',
    category: 'Overload / metastability',
    comment: (
      <>
        By Little’s law, 400 workers at 100 ms serve 4,000 req/s—already below the 4,500 req/s forecast peak, and any small
        dependency hiccup creates a huge deficit. An unbounded FIFO queue always hands workers the <em>oldest</em> request first.
        Once queue wait crosses 3 s, every completion is wasted on a client that already timed out, users and clients keep
        retrying, and the backlog traps the fleet in a{' '}
        <HintTerm hint="A self-sustaining broken equilibrium where internal loops (retries, stale queues, or unrefilled caches) keep the service down even after the original trigger ends.">
          metastable failure
        </HintTerm>{' '}
        that outlives the trigger—and eventually OOMs the process. “Never reject” guarantees that during overload, nobody succeeds.
      </>
    ),
    fix: (
      <>
        Bound in-flight work with an adaptive concurrency limit (e.g. Vegas or Envoy gradient with a floor equal to CPU cores)
        and a tiny queue whose drain time stays under the deadline (<code>queue ≤ capacity × (deadline − service time)</code>).
        Add CoDel-style drops when a queue stands too long, switch to adaptive LIFO so the newest (still-waiting) callers get
        served, and return fast 503 + <code>Retry-After</code> for excess load. Require the load test to prove goodput stays flat
        at 2× the knee rather than collapsing.
      </>
    ),
  },
  {
    id: 'shared-pool',
    title: 'One 400-thread pool for critical and non-critical dependencies',
    severity: 'major',
    category: 'Bulkheads / criticality',
    comment: (
      <>
        Recommendations is decorative, whereas payments and tax complete the sale. Putting all three on one shared 400-thread
        pool means the least important dependency dictates the availability of the most important path: a 5 s recommendations
        brownout consumes all 400 threads and kills checkout even while payments is 100% healthy. Without request criticality
        tags, any shedding also drops paying checkouts and background prefetches indiscriminately.
      </>
    ),
    fix: (
      <>
        Isolate each dependency behind its own bulkhead (separate thread pools or semaphores sized by Little’s law—for example
        payments 150, tax 100, recommendations 30) and put recommendations behind a short timeout (e.g. 200 ms) falling back to
        the static bestseller list already described in the RFC. Tag requests with criticality at the edge (checkout submit = P0
        critical, recommendations/prefetch = P2/P3 best-effort/bulk), propagate the header downstream, and shed the lowest
        buckets first (Netflix’s four-tier model).
      </>
    ),
  },
  {
    id: 'cpu-error-paging',
    title: 'Paging on CPU and a 1%/1-minute error threshold',
    severity: 'major',
    category: 'Alerting',
    comment: (
      <>
        During both past slow-dependency incidents, CPU actually went <em>down</em> because worker threads were blocked waiting on
        network I/O—so an 80% CPU page never fired and CPU autoscaling never added pods. Meanwhile, a raw “1% errors over 1 minute”
        rule wakes on-call for a 60-second blip that consumed only 0.02% of a 99.9% monthly error budget, yet stays completely
        silent on a steady 0.5% error leak that exhausts the entire monthly budget in 6 days. Measuring errors inside the service
        also misses requests the edge load balancer timed out (504).
      </>
    ),
    fix: (
      <>
        Define the SLI at the edge load balancer (good = 2xx within 1 s ÷ all valid requests, counting 504 timeouts and 503 fast
        rejects as bad) against a 99.9% SLO, and page strictly on multi-window{' '}
        <HintTerm hint="How fast errors consume the monthly error budget relative to a 30-day pace: burn = error rate ÷ (1 − SLO). 14.4× uses 2% of the month in 1 hour.">
          burn rates
        </HintTerm>
        : 14.4× over 1 h and 5 min (2% of monthly budget), 6× over 6 h and 30 min (5%); open a ticket at 1× over 3 days and 6 h;
        add a minimum-request guard for quiet hours. Move CPU, pool occupancy, and queue depth to USE dashboards linked from the
        page for diagnosis.
      </>
    ),
  },
];

// ===========================================================================
// §6 Drills

export const estimate: EstimationExercise = {
  id: 'mastery-23-overload-control-checkout-overload',
  kind: 'estimate',
  difficulty: 'core',
  title: 'Checkout under a slow tax call',
  prompt:
    'Checkout runs 400 worker threads. At peak it receives 3,000 req/s; each request uses 40 ms of CPU plus a tax call averaging 60 ms, holding the thread for both. One day tax slows to 2 s per call for 60 s; the tax client timeout is 5 s, and requests that cannot get a thread wait in an unbounded FIFO queue. The SLO is 99.9% of requests good over 30 days; average traffic is 1,000 req/s, peak hour 3,000 req/s.',
  givens: [
    '400 threads · 3,000 req/s · hold 40 ms + 60 ms.',
    'Tax 2 s for 60 s · timeout 5 s · unbounded FIFO.',
    'SLO 99.9% / 30 days · average 1,000 req/s.',
  ],
  inputs: [
    { id: 'util', label: 'Pool utilisation at peak (healthy)', unit: '%', answer: 75, tolerance: 1.15, hint: 'Little’s law: busy threads = λ × hold = 3,000 × 0.1 s.' },
    { id: 'slowCap', label: 'Throughput while tax is slow', unit: 'req/s', answer: 196, tolerance: 1.2, hint: 'Hold = 40 ms + min(2 s, 5 s timeout). Capacity = threads ÷ hold.' },
    { id: 'backlog', label: 'Queue after the 60 s slowdown', unit: 'requests', answer: 168_000, tolerance: 1.3, hint: '(offered − capacity) × 60 s.' },
    { id: 'budget', label: '30-day error budget', unit: 'requests', answer: 2_590_000, tolerance: 1.3, hint: '1,000 req/s × 2,592,000 s × 0.1%.' },
    { id: 'burn', label: '1-hour burn rate if every request in those 60 s fails', unit: '×', answer: 16.7, tolerance: 1.3, hint: 'Bad ÷ requests in the peak hour, divided by 0.1%.' },
  ],
  solution: (
    <ol className="list-decimal space-y-2 pl-4">
      <li>
        Utilisation: <code>3,000 × 0.100 = 300</code> busy threads of 400 = <strong>75%</strong>. Already past the comfortable
        knee for a pool this size once you add variance; at the 4,500/s forecast it would be 112%.
      </li>
      <li>
        Slow capacity: hold = <code>0.04 + 2.0 = 2.04 s</code>; <code>400 ÷ 2.04 =</code> <strong>196 req/s</strong>, a 20×
        capacity cut with CPU at <code>196 × 0.04 ÷ cores</code>: near idle.
      </li>
      <li>
        Backlog: <code>(3,000 − 196) × 60 ≈</code> <strong>168,000</strong> requests. After tax recovers, spare capacity is{' '}
        <code>4,000 − 3,000 = 1,000/s</code>, so the queue takes ≥ 168 s to drain <em>if nothing else arrives</em>; every one of
        those queued requests is already older than any sane client timeout, so FIFO drains it as pure waste while new arrivals
        wait behind it and time out (and retry): this is why the incident outlives the 60 s trigger.
      </li>
      <li>
        Budget: <code>1,000 × 2,592,000 × 0.001 =</code> <strong>2.59M</strong> bad requests per 30 days.
      </li>
      <li>
        Burn: bad in 60 s = <code>3,000 × 60 = 180,000</code>; peak-hour requests = <code>3,000 × 3,600 = 10.8M</code>; error
        ratio <code>1.67%</code>; burn = <code>1.67% ÷ 0.1% =</code> <strong>16.7×</strong> &gt; 14.4 → fast-burn page (and the
        5-minute window is far above). The 168 s of stale-queue drain adds more bad requests: the real burn is higher. One such
        incident uses <code>180,000 ÷ 2.59M ≈ 7%</code> of the month’s budget.
      </li>
    </ol>
  ),
};

export const drills: DefendExercise[] = [
  {
    id: 'mastery-23-overload-control-trigger-gone-still-down',
    kind: 'defend',
    difficulty: 'staff',
    title: 'The trigger is gone and we’re still down.',
    prompt:
      'A config rollout restarted a quarter of the cache fleet at peak. The rollout was paused 4 minutes ago, cache nodes are healthy, but the database is at 100% CPU, the hit rate is 30% (normally 92%), API p99 is 10 s and error rate 60%. Walk through diagnosis and recovery, then what you change so it cannot happen again.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Name it',
        midLevel: '“Wait for the cache to warm.”',
        signal:
          'Identify a metastable failure: the trigger (cache flush) is over, but the sustaining loop—queries timing out before they can refill the cache, compounded by retries—keeps the DB pinned at 100%.',
        redFlag: '“Restart the database” or “roll back the rollout” as the whole plan.',
      },
      {
        criterion: 'Cut load first',
        signal:
          'Actively drop offered load below DB capacity: throttle heavy boot/session endpoints at the edge (protecting already-active users), shed non-critical features, and cap client retries so DB queries start finishing in time.',
      },
      {
        criterion: 'Let the sustaining loop reverse',
        signal:
          'Once queries succeed, they repopulate the cache and hit rate climbs back toward 92%; only then raise the edge throttle in small increments (Slack’s first big raise overshot right back into collapse).',
      },
      {
        criterion: 'Fix the amplifier',
        signal:
          'Eliminate the scatter-gather query / per-miss DB fan-out, route immutable miss reads to replicas, and note request coalescing on cache miss (M03) as a one-liner.',
      },
      {
        criterion: 'Prevent',
        signal:
          'Pace cache rollouts off-peak with automated hit-rate SLO gates; add adaptive concurrency limits + CoDel/LIFO so goodput stays flat; propagate deadlines to drop expired work; run a peak-load cache-flush game day.',
      },
    ],
    modelAnswer:
      'Call out a metastable failure—the rollout trigger is gone, but timed-out queries cannot refill the cache and retries keep the DB saturated. Immediately cut offered load at the edge (throttle boot/session endpoints to ~30% of normal while protecting active sessions), enable CoDel/LIFO at the API, and shed optional DB-hitting features. Confirm DB CPU drops below 70% and query completions succeed so the cache refills; watch hit rate climb over several minutes, then raise the edge cap by ~10% every few minutes while watching DB latency (avoiding an overshoot). Afterward, remove the scatter query amplifier, add criticality-aware adaptive concurrency limits, gate cache rollouts on hit-rate SLOs, and configure a 14.4× (1 h/5 m) burn-rate page that fires within ~2 minutes.',
  },
  {
    id: 'mastery-23-overload-control-overload-protection-design',
    kind: 'defend',
    difficulty: 'core',
    title: 'Design overload protection for a 60-service fleet.',
    prompt:
      'Your company runs ~60 microservices on Kubernetes behind Envoy. Last quarter, two outages were cascades from one slow service. The platform team asks you to propose a default overload-protection standard every service gets. What is in it, and what do service owners still have to decide?',
    minWords: 80,
    rubric: [
      {
        criterion: 'Timeouts & deadlines',
        midLevel: '“Set all timeouts to 5 s.”',
        signal:
          'Propagate remaining edge deadline across hops; derive every downstream call timeout strictly below remaining budget (preventing timeout inversion); drop expired requests before starting work.',
      },
      {
        criterion: 'Admission',
        signal:
          'Default Envoy adaptive concurrency limit (gradient/Vegas) with a concurrency floor (e.g. CPU cores), small bounded queue sized to capacity × (deadline − service time), fast 503 + Retry-After, and CoDel/LIFO where queues exist.',
      },
      {
        criterion: 'Criticality',
        signal:
          'Assign request criticality (4 buckets: critical / degraded / best-effort / bulk) at the edge, propagate the header across hops, shed lowest buckets first, and reserve capacity for P0 traffic.',
      },
      {
        criterion: 'Isolation',
        signal:
          'Per-dependency bulkheads (Envoy per-cluster connection/pending caps) plus circuit breakers that trip on both error rate and slow-call rate, paired with service-owned fallbacks.',
      },
      {
        criterion: 'Retries',
        signal: 'Enforce a mesh-level retry budget (e.g. 10% of first attempts) and retry at only one layer (backoff/jitter details owned by B2).',
      },
      {
        criterion: 'Verification',
        signal:
          'Load-test past the queueing knee to verify goodput stays flat instead of collapsing; run slow-dependency chaos tests; auto-generate LB-level SLO burn-rate alerts.',
      },
      {
        criterion: 'Owners decide',
        signal: 'Domain fallback semantics (e.g. stale cache vs. error), endpoint criticality mapping, and SLO targets.',
      },
    ],
    modelAnswer:
      'Standardize platform defaults in Envoy and shared client libraries: inbound Envoy adaptive concurrency with a floor equal to pod CPU cores; per-upstream bulkheads with max_pending_requests sized to rate × (deadline − service time); edge deadline propagation with per-call timeouts strictly below remaining budget; four-bucket criticality headers propagated end to end; a 10% mesh retry budget with app-level retries disabled; circuit breakers configured with both failure-rate and slow-call-rate thresholds; and auto-generated multi-window SLO burn-rate alerts from each service’s SLO manifest, validated by quarterly slow-dependency game days. Service owners remain responsible for choosing endpoint criticality tiers, domain-safe fallback behavior, and SLO targets.',
  },
  {
    id: 'mastery-23-overload-control-observability-for-saas',
    kind: 'defend',
    difficulty: 'core',
    title: 'Replace our alerts.',
    prompt:
      'A 40-engineer B2B SaaS has 300 alerts (CPU, memory, disk, per-service error rate > 1%, p99 > 500 ms) and on-call gets ~25 pages a week, most auto-resolving. Customers still report outages before the pager does. Redesign alerting and tracing with a small budget.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Symptoms vs causes',
        midLevel: '“Tune thresholds.”',
        signal:
          'Page exclusively on customer-visible SLIs measured at the edge load balancer (availability + latency) across 3–5 critical user journeys; demote CPU/memory/queue causes to dashboards and tickets.',
        redFlag: '“Add more alerts.”',
      },
      {
        criterion: 'Burn rates',
        signal:
          'Replace raw 1% thresholds with multi-window multi-burn-rate rules (14.4× 1 h/5 m and 6× 6 h/30 m page; 1× 3 d/6 h ticket), add a low-traffic guard, and attach an error-budget policy.',
      },
      {
        criterion: 'Diagnosis',
        signal:
          'Link every page straight to RED dashboards per service and USE dashboards per resource pool (worker threads, DB connections, queue depth) so on-call immediately sees why the SLI burned.',
      },
      {
        criterion: 'Tracing',
        signal:
          'Adopt OTel tail sampling (keep 100% of errors and slow traces + 1% baseline) via a trace-id-routed collector tier so incident traces are never discarded by 1% head sampling.',
      },
      {
        criterion: 'Cost',
        signal:
          'Stay on budget with trace retention/collector memory caps and metric cardinality discipline; track weekly page volume and mean time to detect (MTTD) before vs. after.',
      },
    ],
    modelAnswer:
      'Delete or demote the 300 cause-based pages and define 3–5 user-journey SLOs (login, dashboard load, API writes) with SLIs computed from load-balancer logs so 504 timeouts and 503 rejects count as bad. Wire multi-window burn-rate alerts (14.4× over 1 h/5 m and 6× over 6 h/30 m to page; 1× over 3 d/6 h to ticket) with a minimum-request guard for quiet hours, linking directly to service RED and pool-level USE dashboards. For debugging on a small budget, instrument OpenTelemetry and run a lightweight two-tier OTel Collector with tail sampling (keep all errors and >1 s requests plus 1% healthy traces, bounded by num_traces and decision_wait). Pages drop from ~25/week to a handful per month while real slow-dependency outages page within ~5 minutes.',
  },
];

export const mcq: MultipleChoiceExercise = {
  id: 'mastery-23-overload-control-goodput',
  kind: 'mcq',
  difficulty: 'warmup',
  title: 'Raising goodput under a standing queue',
  prompt:
    'A service has a standing queue: arrivals exceed capacity and queue time is longer than the client timeout. Which changes raise goodput right now?',
  options: [
    {
      id: 'codel-lifo',
      text: 'Serve newest requests first once a queue is standing, and drop requests that have waited longer than a short limit (CoDel + adaptive LIFO).',
      correct: true,
      explanation: 'Served requests are ones clients are still waiting for; stale ones cost nothing.',
    },
    {
      id: 'deadline',
      text: 'Drop requests whose propagated deadline has already passed before doing any work.',
      correct: true,
      explanation: 'Capacity stops going to abandoned requests.',
    },
    {
      id: 'bigger-queue',
      text: 'Increase the queue size so fewer requests are rejected.',
      explanation: 'Wrong: a longer queue only adds wait; every request waits past the timeout and goodput stays near zero.',
    },
    {
      id: 'longer-timeout',
      text: 'Increase the dependency timeout so fewer calls fail.',
      explanation: 'Wrong: workers hold slots longer, capacity falls further, and the breaker sees no errors.',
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
    title: 'Slack’s Incident on 2-22-22',
    source: 'Laura Nolan (Slack), with Glen D. Sanford, Jamie Scheinblum, Chris Sullivan · 26 Apr 2022',
    url: 'https://slack.engineering/slacks-incident-on-2-22-22/',
    takeaway:
      'A 25% step of a Consul agent upgrade deregistered and flushed memcached nodes at peak; Group DM membership misses fell through to a scatter query over every shard of a user-sharded Vitess keyspace, so DB load grew superlinearly, queries timed out, and timed-out queries could not refill the cache: a metastable state that pausing the rollout did not end. Recovery came from throttling client boots to protect already-booted users (the first raise overshot, so the limit went up in small steps), then reading only missing entries from replicas; the follow-ups (re-sharding by channel, rollout changes, Mcrib control-loop guards) target the sustaining effect, not the trigger.',
  },
  {
    title: 'Metastable Failures in the Wild',
    source: 'Huang, Magnusson, Muralikrishna, Estyak, Isaacs, Aghayev, Zhu, Charapko · OSDI 2022',
    url: 'https://www.usenix.org/conference/osdi22/presentation/huang-lexiang',
    takeaway:
      'A study of 22 metastable failures from 11 organisations found them “universally observed”, with at least 4 of 15 major AWS outages in a decade being metastable. It extends Bronson et al.’s model with two kinds of triggers and two kinds of amplification mechanisms and reproduces them in controlled experiments, which is the vocabulary this chapter uses: trigger, sustaining effect, two stable states, and “cut load to escape”.',
    note: 'Abstract page loaded; the PDF was not read.',
  },
  {
    title: 'Cinnamon Auto-Tuner: Adaptive Concurrency in the Wild',
    source: 'Timothy Smyth, Jakob Holdgaard Thomsen, Vladimir Gavrilenko (Uber) · 7 Dec 2023',
    url: 'https://www.uber.com/blog/cinnamon-auto-tuner-adaptive-concurrency-in-the-wild/',
    takeaway:
      'Uber’s load shedder estimates a per-endpoint inflight limit with a TCP-Vegas-style comparison of observed vs reference latency, after vanilla Vegas let the limit drift upward during long overloads and grow without bound when idle. The fixes are what make adaptive limits safe: P90 latency over 2–30 s intervals with ≥ 250 requests (median filter + exponential smoothing), reference-latency resets driven by negative covariance between concurrency and throughput, an upper bound of 10× peak observed concurrency and a floor of the CPU core count; in a production incident with a slowed dependency it cut inflight and kept the downstream from failing.',
  },
  {
    title: 'Using load shedding to avoid overload',
    source: 'David Yanacek (AWS) · Amazon Builders’ Library, 2019',
    url: 'https://aws.amazon.com/builders-library/using-load-shedding-to-avoid-overload/',
    extra: {
      label: 'Redirect target (builder.aws.com)',
      url: 'https://builder.aws.com/content/3Eun1EEyX6p2e3VYNyRLSJzLuMV/using-load-shedding-to-avoid-overload',
    },
    takeaway:
      'Defines goodput (responses that are error-free and fast enough to be useful) and makes “keep goodput flat as offered load rises” the design goal, which explains why unbounded queues fail: if median latency reaches the client timeout, availability is ~50%. Its practical rules (prioritise LB health checks, shed crawlers before humans, bound queue time, drop work whose client has timed out, propagate deadlines, keep fast-rejection latency out of success metrics, load-test past the breaking point) map one-to-one onto this chapter’s controls.',
    note: 'The author’s surname is from memory (the page showed “David”); verify on the page.',
  },
  {
    title: 'Alerting on SLOs (SRE Workbook, Ch 5)',
    source: 'Google SRE Workbook',
    url: 'https://sre.google/workbook/alerting-on-slos/',
    takeaway:
      'Burn rate is how fast a service consumes its error budget relative to the SLO (1× exhausts it exactly at the window’s end), and the recommended 99.9% configuration is to page at 14.4× over 1 h with a 5-minute confirmation (2% of budget) and 6× over 6 h with 30 minutes (5%), and ticket at 1× over 3 days with 6 h (10%). It works because thresholds are tied to budget consumed, so a one-minute blip doesn’t page, a slow leak does, and the short window makes alerts reset quickly once the burn stops.',
  },
];

export const supplementaryReadings: Reading[] = [
  {
    title: 'Fail at Scale & Controlling Queue Delay',
    source: 'Adrian Colyer, The Morning Paper, 19 Nov 2015 (summarising Ben Maurer, “Fail at Scale”, and Nichols & Jacobson’s CoDel)',
    url: 'https://blog.acolyer.org/2015/11/19/fail-at-scale-controlling-queue-delay/',
    takeaway: 'Facebook’s CoDel variant plus adaptive LIFO; CoDel’s 5 ms / 100 ms defaults.',
    note: 'The ACM Queue original (queue.acm.org/detail.cfm?id=2839461) and the CACM reprint returned 403 to the fetcher; Facebook’s own M/N values are not given in the summary.',
  },
  {
    title: 'Netflix ... Service-Level Prioritized Load Shedding',
    source: 'InfoQ, 23 Nov 2024',
    url: 'https://www.infoq.com/news/2024/11/netflix-load-shedding/',
    takeaway: 'Four priority buckets; shedding only once CPU reaches the autoscaling target.',
    note: 'The original Netflix tech blog post (netflixtechblog.com … service-level-prioritized-load-shedding-e735e6ce8f7d) was not fetched.',
  },
  {
    title: 'Envoy adaptive concurrency filter',
    source: 'Envoy docs',
    url: 'https://www.envoyproxy.io/docs/envoy/latest/configuration/http/http_filters/adaptive_concurrency_filter',
    takeaway: 'Gradient controller, minRTT re-measurement, jitter.',
  },
  {
    title: 'OpenTelemetry Collector tail sampling processor',
    source: 'opentelemetry-collector-contrib README',
    url: 'https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/processor/tailsamplingprocessor/README.md',
    takeaway: 'decision_wait, num_traces, policies, and the same-collector requirement.',
  },
  {
    title: 'Cloud Run: about concurrency',
    source: 'Google Cloud docs',
    url: 'https://docs.cloud.google.com/run/docs/about-concurrency',
    takeaway: 'Max 1,000 per instance; default 80 × vCPU (gcloud/Terraform) or 80 (console).',
  },
  {
    title: 'Azure API Management backends (circuit breaker)',
    source: 'Microsoft Learn',
    url: 'https://learn.microsoft.com/en-us/azure/api-management/backends',
    takeaway: 'Trip rules, 503 for the trip duration, Retry-After, not synchronized across instances.',
  },
  {
    title: 'AWS X-Ray concepts (sampling)',
    source: 'AWS docs',
    url: 'https://docs.aws.amazon.com/xray/latest/devguide/xray-concepts.html',
    takeaway: 'Default rule: first request each second plus 5% of the rest.',
  },
  {
    title: 'CloudWatch service level objectives',
    source: 'AWS docs',
    url: 'https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch-ServiceLevelObjectives.html',
    takeaway: 'Burn-rate alarms on Application Signals SLOs.',
    note: 'Search results only; the page was not read in full.',
  },
];

export const notCited =
  'Considered and not cited: Bronson et al. “Metastable Failures in Distributed Systems” (HotOS 2021; not fetched) · Netflix re:Invent 2021 NFX302 prioritized load shedding slides (not read) · Uber “Cinnamon: Using Century Old Tech to Build a Mean Load Shedder” and “PID Controller for Cinnamon” (linked from reading 3; not read; free for M24).';
