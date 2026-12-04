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
    why: 'A slow dependency cuts capacity with CPU near idle, so CPU-based autoscaling never fires, and adding pods adds more callers to the slow dependency. Netflix’s services autoscale on CPU, and they shed low-priority traffic only once CPU reaches the target, so the autoscaler still gets its signal (verified, InfoQ on Netflix 2024): shedding and scaling must cooperate, not compete.',
  },
  {
    claim: '“Queues absorb bursts.”',
    why: 'Short bursts, yes. A standing queue only adds latency: Facebook found “many of our worst incidents involved large numbers of requests sitting in queues awaiting processing” and moved to a CoDel variant plus adaptive LIFO (verified via The Morning Paper summary of Maurer 2015).',
  },
  {
    claim: '“When the trigger is gone, we recover.”',
    why: 'Slack’s 2-22-22 outage started when a Consul agent rollout flushed cache nodes at peak; a scatter query over every Vitess shard turned misses into superlinear DB load, queries timed out, and timed-out queries could not refill the cache. Pausing the rollout did not help; only throttling client boots (and raising the limit in small steps after the first raise overshot) did (verified, Slack 2022). Huang et al. found 22 such failures across 11 organisations and at least 4 of 15 major AWS outages in a decade were metastable (verified, OSDI 2022 abstract).',
  },
  {
    claim: '“Fast failures are fine for the median.”',
    why: 'Shedding 60% of traffic makes median latency look excellent because rejections are fast; keep rejected-request latency out of success-latency metrics (verified, AWS Builders’ Library).',
  },
  {
    claim: '“A circuit breaker protects us.”',
    why: 'A breaker counts failures; a dependency that is slow, not failing, produces no failures until a timeout turns slowness into errors. Breakers without timeouts never trip (Release It! pairs them for this reason).',
  },
  {
    claim: '“Page on errors > 1% for a minute.”',
    why: 'For a 99.9% SLO, a 1% error rate is a 10× burn: it pages on a 1-minute blip that used 0.02% of the month’s budget, and stays silent on a 0.5% error rate that exhausts the budget in 6 days. Multi-window burn-rate rules fix both (verified, SRE Workbook).',
  },
];

export const tradeoffs = [
  {
    title: 'Queue vs reject (latency vs availability under overload)',
    mid: '“Put a queue in front so we never drop requests.”',
    signal:
      'A queue is only useful if its drain time is below the client’s deadline; size it as max queue ≈ capacity × (deadline − service time), drop requests that have been queued too long (CoDel) or whose deadline has passed (deadline propagation), serve newest first when a queue is standing (adaptive LIFO), and state the goal as flat goodput beyond the knee, not zero rejections.',
  },
  {
    title: 'Static vs adaptive limits',
    mid: '“Set max threads to 200 and a rate limit from the load test.”',
    signal:
      'The safe limit is throughput × latency and both move; adaptive concurrency (TCP-Vegas-like or gradient) lowers the limit when latency rises and protects the dependency, but it cannot tell “I am overloaded” from “my dependency is slow”, so it needs a floor (Uber: CPU cores), reference-latency resets, and a breaker + fallback beside it. Knows Little’s law by heart.',
  },
  {
    title: 'What to alert on (symptoms vs causes)',
    mid: '“Alert on CPU, memory, error rate and p99 per service.”',
    signal:
      'Pages only on user-visible symptoms measured where users meet the system (SLI = good/valid at the LB, including timeouts and fast rejects as bad), with multi-window burn-rate rules sized to budget consumption (2% in 1 h pages, 10% in 3 days tickets), a low-traffic guard, and USE dashboards per pool to explain why. Tail-samples traces so the slow 1% are always kept.',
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
        <em> maximum</em>; Cloud Run may send fewer requests to a CPU-saturated instance and scale out instead. Concurrency 1
        hurts scaling (many cold starts on a spike). Interview use: this is a fixed concurrency limit per instance, so a slow
        dependency with concurrency 80 makes each instance serve <code>80 / hold</code> req/s and pushes the autoscaler to add
        instances that also call the slow dependency.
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
        A per-function cap is the simplest bulkhead on AWS: it prevents one function from consuming the account’s concurrency
        and protects a database from too many connections. Synchronous callers see throttling errors; asynchronous event
        sources retry <em>(unverified details)</em>. Treat throttles as shed load and count them as bad in the SLI.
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
        <em>(verified Dec 2026)</em> gradient = <code>(minRTT + B) / sampleRTT</code> with <code>B = minRTT × buffer_pct</code>;{' '}
        <code>limit_new = gradient × limit_old + headroom</code>, headroom = √limit. minRTT is measured periodically by pinning
        concurrency to <code>min_concurrency</code> (3 by default) and also after 5 consecutive windows at the minimum limit; a
        jitter percentage delays the window so hosts don’t measure together; expect 503s during the window and enable retries.
        Same blind spot as the simulator: a slow upstream raises sampleRTT and cuts the limit.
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
        Open-source Java library (Vegas, Gradient2, AIMD limiters). Netflix runs it as a servlet filter in the Play API, reading
        criticality from headers and dividing requests into four priority buckets (critical, degraded, best-effort, bulk);
        during an outage that caused a prefetch build-up, prefetch availability fell to ~20% while user-initiated availability
        stayed above 99.4% <em>(verified via InfoQ, Nov 2024)</em>. Uber’s Cinnamon recommends it as a starting point and chose a
        Vegas-style tuner after testing AIMD and gradient <em>(verified, Uber 2023)</em>.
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
        <em>(verified Dec 2026)</em> rules trip on a number or percentage of failures within an interval for chosen status-code
        ranges; while tripped APIM returns <strong>503</strong> to clients for the trip duration, optionally honouring{' '}
        <code>Retry-After</code>. Gateway instances do <strong>not</strong> synchronize breaker state, so tripping is
        approximate; only one rule per backend; not supported in the Consumption tier. Load-balanced pools (≤ 30 backends) use
        lower-priority groups only when higher ones are tripped. It sits beside APIM’s concurrency and rate-limit policies (rate
        limiting is M24).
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
        Envoy’s “circuit breakers” are per-cluster caps on connections, pending requests, active requests and concurrent retries{' '}
        <em>(unverified defaults of 1,024 and 3)</em>: a bulkhead, not a state machine. Outlier detection ejects individual hosts
        after consecutive 5xx or gateway failures <em>(unverified)</em>. Set <code>max_pending_requests</code> low enough that
        queue time stays below the caller’s deadline.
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
        Java library with a count- or time-based sliding-window breaker that can also open on a <strong>slow-call rate</strong>,
        which solves this chapter’s “breaker that never trips” preset without a short timeout; semaphore and thread-pool
        bulkheads; TimeLimiter for futures <em>(unverified configuration names)</em>.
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
        AWS’s managed Envoy for ECS gives per-service timeouts and outlier detection without running a mesh control plane{' '}
        <em>(unverified feature set)</em>. App Mesh has an announced end of support <em>(unverified date)</em>: check before
        recommending.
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
        rates per configured look-back window, burn rate = error rate over the window ÷ (100% − attainment goal), and supports
        alarms on them; burn-rate support for performance goals launched November 2024. AWS’s own guidance for Amazon Search adds
        a low-traffic guard and composite alarms <em>(secondary)</em>.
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
        Service-level objectives on request-based or windows-based SLIs; alerting policies can use burn-rate conditions over a
        look-back window <em>(unverified)</em>. Measure at the external HTTP(S) load balancer so fast rejects and timeouts count
        as bad.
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
        OSS generators that turn an SLO definition into the SRE Workbook’s multi-window, multi-burn-rate rules (1 h/5 m at
        14.4×, 6 h/30 m at 6×, 3 d/6 h at 1×) plus recording rules{' '}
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
        <em>(verified Dec 2026)</em> default sampling records the <strong>first request each second and 5% of additional
        requests</strong>; the decision travels in the <code>X-Amzn-Trace-Id</code> header (<code>Sampled=1</code>). X-Ray
        classifies 4xx as Error, 5xx as Fault and 429 as Throttle, which maps directly to RED’s Errors. Being a head decision, it
        keeps ~5% of the incident’s failing requests.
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
        SDK adaptive sampling targets a telemetry rate and lowers the sampling percentage when volume rises{' '}
        <em>(unverified)</em>: an incident (more requests, more errors) is sampled harder. Use fixed-rate sampling or exclude
        failures from sampling for incident forensics.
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
        <em>(verified Dec 2026)</em> <code>decision_wait</code> default <strong>30 s</strong>, <code>num_traces</code> default{' '}
        <strong>50,000</strong>; policies include <code>latency</code>, <code>status_code</code>, <code>probabilistic</code>,{' '}
        <code>rate_limiting</code>, <code>span_count</code>, <code>ottl_condition</code>, <code>composite</code>;{' '}
        <strong>all spans of a trace must reach the same collector instance</strong>, so deploy a front tier with the
        load-balancing exporter routing by trace id and a back tier running the processor. Memory grows with{' '}
        <code>num_traces</code> and <code>decision_wait</code>; stability is beta for traces.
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
    text: 'An inference server’s batch slots (e.g. max concurrent sequences) are the worker pool; prompt length is the hold time. A traffic mix that shifts to long-context requests is the “slow dependency” preset: capacity falls with no change in QPS. Admit by estimated tokens in flight, not request count (principle; no vendor figure).',
  },
  {
    concept: 'Goodput is the LLM serving metric',
    text: 'Serving research and practice measure the share of requests meeting both time-to-first-token and time-per-output-token SLOs; a queue that grows past the TTFT SLO turns every request into waste exactly like the FIFO preset. Bound the queue by TTFT budget and drop or downgrade (smaller model, shorter max tokens) instead of queueing (unverified attribution; DistServe-style “goodput” framing).',
  },
  {
    concept: 'Retries are expensive and agents amplify them',
    text: 'Re-running a half-finished 2,000-token generation wastes all tokens produced so far; an agent loop that retries every tool call on 429 multiplies offered load by the loop depth. Use a retry budget per agent run, honour Retry-After (Azure OpenAI 429s can carry very long ones; APIM’s breaker can honour them; verified), and make generations resumable.',
  },
  {
    concept: 'Criticality maps to product tiers',
    text: 'Interactive chat is critical, background summarisation and evals are bulk, embeddings for indexing are best-effort: shed bulk first and keep a reserved slot share for interactive traffic, the same four-bucket scheme Netflix uses (verified for Netflix; mapping is a recommendation).',
  },
  {
    concept: 'Adaptive limits misread model latency',
    text: 'Output length dominates latency, so a gradient limiter keyed on request latency cuts concurrency when users ask for longer answers. Normalise by tokens (latency per output token) before feeding a limiter.',
  },
  {
    concept: 'SLOs and tail sampling for AI',
    text: 'Page on TTFT and error-budget burn at the gateway, not on GPU utilisation (a GPU at 100% can be healthy). Tail-sample traces that are slow, failed, hit a safety filter or exceed a token-cost threshold; head sampling at 1% almost never keeps the 30-second agent run that went wrong.',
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
        The load balancer gives up at 3 s, but a worker waiting on tax can wait 30 s. When tax slows to 2 s, each checkout
        request holds a thread for 2 s instead of ~100 ms: 400 threads serve ~200 req/s against 3,000 offered, and everything
        after the first 3 s of queueing is work for a client that has already received a 504. A 30-second timeout also means tax
        never <em>fails</em>, so no breaker or fallback can engage. This is exactly how last season’s two incidents went from
        “tax is slow” to “checkout is down”.
      </>
    ),
    fix: (
      <>
        Every outbound call gets a timeout derived from the remaining deadline (edge deadline 3 s → propagate a{' '}
        <code>deadline</code> header; per-call timeout = min(remaining − margin, p99.9 of the dependency × ~2), e.g. 300–800 ms
        for tax). Check the deadline before starting work and before each call; abandon work whose deadline has passed. Pair with
        a breaker (failure and slow-call rate) and an explicit fallback per dependency (estimated tax for display, never for
        capture).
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
        Little’s law: with 400 workers at 100 ms the pool serves 4,000/s; at 4,500/s forecast peak, or any capacity dip, the
        queue grows by hundreds per second and a FIFO queue serves the oldest requests first. Once queue time passes 3 s every
        completion is wasted, clients retry (even with a budget, users press the button again), and the queue never drains: a
        metastable failure that outlives its trigger, and an OOM if it lasts. “Never reject” guarantees that during overload
        nobody succeeds.
      </>
    ),
    fix: (
      <>
        Bound in-flight work: a concurrency limit (adaptive, e.g. Vegas/gradient with a floor) with a small queue whose drain
        time is below the deadline (<code>queue ≤ capacity × (deadline − service time)</code>), CoDel-style drops once a queue
        has been standing, adaptive LIFO so the freshest requests are served, and fast 503 + <code>Retry-After</code> for the
        rest. Success criterion in the load test: goodput stays flat at 2× the knee instead of collapsing.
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
        Recommendations is decorative; payments and tax are the purchase. In one shared pool, the least important dependency
        decides the capacity of the most important path: a 5 s recommendations brownout consumes all 400 threads and checkout
        fails even though payments is healthy. There is also no notion of request criticality, so when we must shed we will shed
        purchases and page views alike.
      </>
    ),
    fix: (
      <>
        Bulkheads per dependency (separate pools or semaphores sized by Little’s law for each: e.g. payments 150, tax 100,
        recommendations 30), recommendations behind a short timeout with the static fallback already in the RFC. Tag requests
        with criticality at the edge (checkout submit = critical, recommendations/prefetch = best-effort), propagate it, and shed
        lowest first (Netflix’s four buckets).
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
        In both past incidents CPU went <em>down</em>: threads were blocked on IO. A CPU page would not have fired, and CPU
        autoscaling would not have scaled. The 1%-over-one-minute rule fires on a 60-second blip that used 0.02% of a 99.9%
        monthly budget, and never fires on a steady 0.5% error rate that burns the whole budget in 6 days. Errors measured at the
        service also miss requests the load balancer timed out.
      </>
    ),
    fix: (
      <>
        Define the SLI at the edge (good = 2xx within 1 s / all valid requests, 504s and 503s are bad), SLO 99.9%, and page on
        multi-window burn rates: 14.4× over 1 h and 5 min, 6× over 6 h and 30 min; ticket on 1× over 3 days and 6 h; add a
        minimum-request guard for low traffic. Keep CPU, pool saturation and queue length on USE dashboards for diagnosis, not
        paging.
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
        signal: 'Metastable failure: trigger (cache flush) is gone; sustaining effect is that timed-out queries can’t refill the cache, plus retries.',
        redFlag: '“Restart the database” or “roll back the rollout” as the whole plan.',
      },
      {
        criterion: 'Cut load first',
        signal: 'Throttle admission at the edge (boot/session endpoints first, protect already-active users), shed non-critical traffic, cap client retries, so the DB drops below saturation and queries complete.',
      },
      {
        criterion: 'Let the sustaining loop reverse',
        signal: 'Completed queries refill the cache; watch hit ratio, then raise the throttle in small steps (Slack’s first raise overshot).',
      },
      {
        criterion: 'Fix the amplifier',
        signal: 'The scatter query / per-miss fan-out; read replicas for immutable data; request coalescing on miss (M03) as a one-liner.',
      },
      {
        criterion: 'Prevent',
        signal: 'Rollouts paced on hit-rate SLOs and off-peak; concurrency limits + CoDel so goodput stays flat; deadline propagation so stale work is dropped; game-day a cache flush at peak load.',
      },
    ],
    modelAnswer:
      'Declare the incident metastable; enable an edge concurrency limit on boot at ~30% of normal and LIFO/CoDel at the API; disable optional features hitting the DB; confirm DB CPU < 70% and query success rising; watch hit rate recover over minutes; raise the limit 10% per few minutes while watching DB latency; afterwards: fix the scatter query, add per-endpoint adaptive limits with criticality, make the rollout tool watch cache hit rate, and add a burn-rate page that would have fired within 2 minutes.',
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
        signal: 'Edge deadline propagated; per-call timeouts from remaining budget; check deadline before work.',
      },
      {
        criterion: 'Admission',
        signal: 'Adaptive concurrency limit per service (gradient/Vegas) with a floor, small bounded queue, fast 503 + Retry-After; CoDel/LIFO where queues exist.',
      },
      {
        criterion: 'Criticality',
        signal: 'Request criticality header set at the edge, propagated, shed lowest first; reserve capacity for critical.',
      },
      {
        criterion: 'Isolation',
        signal: 'Bulkheads per dependency (Envoy per-cluster caps), breakers on error and slow-call rate with fallbacks owned by the service.',
      },
      { criterion: 'Retries', signal: 'Retry budgets in the mesh, retries only at one layer (reference B2).' },
      {
        criterion: 'Verification',
        signal: 'Load tests past the knee checking goodput stays flat; chaos test of a slow dependency; per-service SLO + burn-rate alerts.',
      },
      { criterion: 'Owners decide', signal: 'Fallback semantics, criticality mapping, SLO targets.' },
    ],
    modelAnswer:
      'Envoy adaptive concurrency on inbound with min limit = cores; per-upstream max pending requests sized to rate × (deadline − service time); deadline header from the edge; criticality header with four buckets; retry budget 10% in the mesh and no app-level retries; breaker templates in the client library with slow-call thresholds; SLO + burn-rate alerts generated from a per-service SLO file; quarterly game-day injecting latency into a random dependency.',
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
        signal: 'Page only on customer-visible SLIs at the edge (availability, latency) per critical user journey; causes go to dashboards/tickets.',
        redFlag: '“Add more alerts.”',
      },
      {
        criterion: 'Burn rates',
        signal: 'Multi-window multi-burn-rate (14.4× 1 h/5 m, 6× 6 h/30 m page; 1× 3 d ticket), low-traffic guard, error budget policy.',
      },
      { criterion: 'Diagnosis', signal: 'RED per service, USE per resource pool (threads, connections, queues) on dashboards linked from the page.' },
      {
        criterion: 'Tracing',
        signal: 'Tail sampling (errors + slow + small random share) via an OTel collector tier routed by trace id; head sampling misses the incident.',
      },
      { criterion: 'Cost', signal: 'Sampling and cardinality budgets; measure page volume and MTTD before/after.' },
    ],
    modelAnswer:
      '3–5 SLOs on critical journeys (login, dashboard load, API write), SLIs from LB logs; burn-rate pages only; everything else becomes tickets or dashboard panels; OTel SDKs with tail sampling at the collector (keep all errors and > 1 s, 1% of the rest); expected pages drop to a handful a month, and an outage like the last one pages within ~5 minutes.',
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
