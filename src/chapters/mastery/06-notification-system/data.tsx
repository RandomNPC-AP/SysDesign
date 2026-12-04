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
// §3 Cloud & open-source comparison: delivery providers and their quotas
// "(verified Dec 2026)" = read from the vendor's docs on the build date. "(unverified)" = from memory; check before relying on it.

export const criteria: TradeoffCriterion[] = [
  { key: 'channel', label: 'Channel', description: 'Push / SMS / email / multi' },
  { key: 'rateLimit', label: 'Rate limit', description: 'The quota that bounds a broadcast' },
  { key: 'priority', label: 'Priority / isolation', description: 'What the service gives you to protect urgent traffic' },
  { key: 'dedup', label: 'Dedup / collapse', description: 'Provider-side duplicate suppression or replace-by-key' },
  { key: 'feedback', label: 'Delivery feedback', description: 'How you learn delivered / bounced / invalid token' },
  { key: 'broadcast', label: 'Native broadcast', kind: 'boolean', description: 'Topic/segment send without your own fan-out' },
  { key: 'ops', label: 'Ops ease', kind: 'rating', description: '5 = nothing to run; 1 = you run the MTA / gateway' },
];

export const options: TradeoffOption[] = [
  {
    id: 'sns-push',
    name: 'Amazon SNS (mobile push + SMS)',
    provider: 'aws',
    category: 'Push',
    values: {
      channel: 'Push, SMS',
      rateLimit:
        'Publish: 30,000 msg/s us-east-1, 9,000 us-west-2/eu-west-1, down to 300 in smaller regions; SMS 20 msg/s transactional and 20 promotional (verified Dec 2026)',
      priority: 'None built in; separate topics/apps per class',
      dedup: 'FIFO topics dedup 5 min, but mobile push endpoints are standard (unverified)',
      feedback: 'Delivery-status logging to CloudWatch; endpoint disabled on invalid token (unverified)',
      broadcast: true,
      ops: 5,
    },
    notes: (
      <>
        Publish quotas are per account per region and vary 100× by region (30,000 msg/s in us-east-1 vs 300 in “all other”
        regions) <em>(verified)</em>, so a multi-region design that “fails over” a broadcast to a small region hits a wall.
        SMS is 20 msg/s transactional and 20 promotional by default, with a 1.00 USD default monthly spend limit{' '}
        <em>(verified)</em>: the first SMS fallback storm stops at the spend limit, silently. Message size 256 KiB default,
        configurable up to 1 MiB <em>(verified)</em>. FIFO topics: 300 msg/s per message group, 3,000 msg/s or 20 MB/s per
        topic <em>(verified)</em>. AWS Pinpoint’s engagement features are being retired in favour of AWS End User Messaging{' '}
        <em>(unverified: check dates)</em>.
      </>
    ),
  },
  {
    id: 'ses',
    name: 'Amazon SES',
    provider: 'aws',
    category: 'Email',
    values: {
      channel: 'Email',
      rateLimit: 'Sandbox 200 / 24 h and 1/s; production rate per account, per recipient (verified Dec 2026)',
      priority: 'Separate configuration sets / dedicated IPs',
      dedup: 'None',
      feedback:
        'Bounce/complaint/delivery events via SNS/EventBridge; account review on high bounce/complaint (thresholds unverified)',
      broadcast: false,
      ops: 4,
    },
    notes: (
      <>
        Quotas count recipients, not messages; 50 recipients per message; 10 MB (v1) or 40 MB (v2/SMTP) per message{' '}
        <em>(verified)</em>. Sandbox until you request production. Bounce and complaint rates drive account review and pause{' '}
        <em>(thresholds unverified; check the monitoring page)</em>. Maintain your own suppression list as well as the
        account-level one, because a hard bounce re-sent from a retry is a reputation hit.
      </>
    ),
  },
  {
    id: 'anh',
    name: 'Azure Notification Hubs',
    provider: 'azure',
    category: 'Push',
    values: {
      channel: 'Push (APNs/FCM/WNS)',
      rateLimit:
        'Included pushes: Free 1M, Basic 10M, Standard 10M per month; active devices 500 / 200k / 10M (verified Dec 2026; Standard pushes cell garbled on the page, confirm)',
      priority: 'Tags / separate hubs',
      dedup: 'None',
      feedback: 'Per-message telemetry (Standard) (unverified)',
      broadcast: true,
      ops: 5,
    },
    notes: (
      <>
        Tier sets included pushes and active devices (Free 500, Basic 200k, Standard 10M devices) <em>(verified)</em>;
        scheduled push, bulk import and multi-tenancy are Standard only <em>(verified)</em>. Hubs per namespace 100{' '}
        <em>(verified)</em>. A hub forwards to APNs/FCM, so their per-device and per-project throttles still apply
        underneath; the hub does not lift them.
      </>
    ),
  },
  {
    id: 'acs',
    name: 'Azure Communication Services',
    provider: 'azure',
    category: 'SMS',
    values: {
      channel: 'SMS, Email',
      rateLimit:
        'Email custom domain 30/min and 100/h per subscription by default; toll-free SMS 200/min, short code 6,000/min per number (verified Dec 2026)',
      priority: 'Separate numbers / sender IDs',
      dedup: 'None',
      feedback: 'Event Grid delivery reports',
      broadcast: false,
      ops: 4,
    },
    notes: (
      <>
        Default email limits are tiny (30 per minute / 100 per hour per subscription on custom domains, 5 / 10 on
        Azure-managed domains) <em>(verified, page updated 2026-09-23)</em>; high volume (1–2M/h) needs a request and a
        failure rate under 1% <em>(verified)</em>. SMS: toll-free 200/min, short code 6,000/min per number, alphanumeric
        sender 600/min per resource; 429s are queued, not dropped <em>(verified)</em>. Budget the quota request into the
        launch plan.
      </>
    ),
  },
  {
    id: 'fcm',
    name: 'Firebase Cloud Messaging',
    provider: 'gcp',
    category: 'Push',
    values: {
      channel: 'Push (Android, iOS via APNs, web)',
      rateLimit:
        '600k msgs/min per project default (429 QUOTA_EXCEEDED until next minute); 240/min and 5,000/h per Android device (verified Dec 2026)',
      priority: 'Message priority high/normal (unverified); separate projects',
      dedup: 'Collapse key: burst 20 per device, 1 refill per 3 min (verified Dec 2026)',
      feedback: 'Send response only; delivery data via BigQuery export (unverified)',
      broadcast: true,
      ops: 5,
    },
    notes: (
      <>
        600k messages/min per project (messages, not requests; quota minutes are not clock-aligned); increases of up to 25%
        via console only if you sustain ≥ 80% for 5 consecutive minutes with &lt; 5% client errors <em>(verified)</em>. Per
        Android device: 240/min and 5,000/h; collapsible messages: burst 20 per device, refill 1 per 3 minutes, excess
        delayed not dropped <em>(verified)</em>. Topics: ≤ 2,000 topics per app instance, 3,000 subscribe QPS per project, ≤
        1,000 concurrent fan-outs per project, and topic fan-out quota is not adjustable <em>(verified)</em>. A per-project
        quota is why separate projects (OTP vs marketing) is a real isolation lever. TTL maximum 28 days{' '}
        <em>(unverified)</em>.
      </>
    ),
  },
  {
    id: 'cloud-tasks',
    name: 'Cloud Tasks + Pub/Sub (lanes)',
    provider: 'gcp',
    category: 'Orchestration',
    values: {
      channel: 'Your own senders',
      rateLimit: 'Queue maxDispatchesPerSecond / maxConcurrentDispatches (unverified max)',
      priority: 'One queue per class with its own dispatch rate',
      dedup: 'Task name dedup (unverified window)',
      feedback: 'Your code',
      broadcast: false,
      ops: 4,
    },
    notes: (
      <>
        GCP has no first-party SMS/email sender, so the GCP design is lanes (Cloud Tasks queues with per-queue dispatch rate
        as a built-in per-provider limiter) + FCM + a third-party SMS/email vendor. The per-queue rate limit is the
        reservation mechanism in managed form. Task-name dedup holds names for a period after deletion{' '}
        <em>(unverified)</em>.
      </>
    ),
  },
  {
    id: 'novu',
    name: 'Novu (self-hosted)',
    provider: 'oss',
    category: 'Orchestration',
    values: {
      channel: 'Multi (push, SMS, email, in-app)',
      rateLimit: 'Your providers’ limits',
      priority: 'Workflows, digest, per-channel steps (unverified)',
      dedup: 'Transaction id per trigger (unverified)',
      feedback: 'Activity feed from provider webhooks',
      broadcast: true,
      ops: 2,
    },
    notes: (
      <>
        Open-source notification orchestration (workflows, preferences, digest, in-app inbox) over your providers. You still
        own the providers’ quotas and the reservation; the product gives preferences and digests, not isolation. Licence
        and self-host feature split should be checked before choosing <em>(unverified)</em>.
      </>
    ),
  },
  {
    id: 'gorush',
    name: 'Gorush (push gateway)',
    provider: 'oss',
    category: 'Push',
    values: {
      channel: 'Push (APNs/FCM)',
      rateLimit: 'Your APNs/FCM quotas; worker/queue count configurable (unverified)',
      priority: 'None (run one instance per class)',
      dedup: 'None',
      feedback: 'Logs / Prometheus metrics',
      broadcast: false,
      ops: 2,
    },
    notes: (
      <>
        A small Go push gateway in front of APNs/FCM with configurable workers and queue size. Run separate instances (and
        separate credentials) per class if you want isolation; it does no dedup.
      </>
    ),
  },
  {
    id: 'postfix',
    name: 'Self-hosted MTA (Postfix + own IPs)',
    provider: 'oss',
    category: 'Email',
    values: {
      channel: 'Email',
      rateLimit:
        'IP reputation; Gmail requires spam rate < 0.3% and one-click unsubscribe above 5,000/day (verified Dec 2026)',
      priority: 'Separate IP pools per class',
      dedup: 'None',
      feedback: 'Bounce parsing yourself (VERP)',
      broadcast: false,
      ops: 1,
    },
    notes: (
      <>
        Every message is a deliverability decision. Gmail: above 5,000 messages/day to Gmail you need SPF, DKIM and DMARC,
        one-click unsubscribe (<code>List-Unsubscribe-Post</code>) on marketing mail, and a spam rate below 0.3% (target &lt;
        0.1%); quota errors return SMTP 4.7.28 and want a ≥ 10 min pause <em>(verified)</em>. Warm new IPs; split
        transactional and marketing IPs so a campaign complaint spike does not block password resets.
      </>
    ),
  },
];

export const matrixFootnote =
  'Indicative; verify against current vendor docs. “Verified Dec 2026” means read from the vendor’s documentation on the build date; unmarked or (unverified) cells need a check. Prices are omitted; notes carry structural cost gotchas. SQS and Pub/Sub appear only as the lane substrate (see M05).';

/** Matrix-adjacent notes for services with no row (spec §3.3, last two bullets). */
export const noRowNotes: { title: string; text: string }[] = [
  {
    title: 'APNs (no row: not a cloud service, but under every push row)',
    text: 'HTTP/2 provider API, apns-priority 10 (immediate) vs 5 (power-considerate), apns-collapse-id, apns-expiration, 4 KB payload, and only the last notification stored per device while offline (all unverified: the Apple docs page did not render when the spec was written).',
  },
  {
    title: 'Twilio (no row)',
    text: 'Per-number-type MPS (long code / 10DLC / toll-free / short code) and a send-queue time limit (unverified: Twilio’s rate-limit page returned 404 when the spec was written). The lesson holds: SMS throughput is bought per sender number, so OTP-over-SMS capacity is a number-provisioning decision.',
  },
];

// ===========================================================================
// §4 AI-systems angle

export interface AiRow {
  concept: string;
  text: string;
}

export const aiRows: AiRow[] = [
  {
    concept: 'LLM provider rate limits are the provider quota',
    text: 'An LLM gateway calling one provider account has RPM/TPM limits that return 429; a batch evaluation job and a user-facing chat share them exactly like a campaign and OTPs share FCM. Separate queues are not enough: reserve quota per class with a token bucket keyed by provider account, or split accounts/projects.',
  },
  {
    concept: 'Batch lane vs interactive lane',
    text: 'Providers’ asynchronous batch APIs (lower price, hours-scale completion) are the marketing lane; keep interactive traffic off the batch path and never let a backfill drain the interactive budget.',
  },
  {
    concept: 'Agents that send notifications',
    text: 'An agent tool call send_email(to, body) retried after a timeout sends twice. Derive the idempotency key from the agent step (run_id, step_id, tool), not from a UUID generated per call, and mark after the provider accepts, accepting the same irreducible floor.',
  },
  {
    concept: 'Personalised content generation',
    text: 'LLM-rendered notification copy adds a slow, failure-prone render step before send; render ahead of the blast (cache by segment and template version) so the provider quota, not the model, bounds the broadcast, and give rendered content the same staleness TTL as the send.',
  },
  {
    concept: 'Send/hold decisions are models',
    text: 'LinkedIn’s ATC decides per member whether to send now, batch into a digest, or switch channel; in AI products that decision layer (ranking, frequency caps, fatigue models) is where notification volume is actually controlled, and its eval is unsubscribe and complaint rate, not CTR alone.',
  },
];

// ===========================================================================
// §5 Flawed design doc: RFC-311

export const doc: DesignDoc = {
  title: 'RFC-311: Unified Notification Service for Security Alerts and Campaigns',
  author: 'Daniel Okafor, Growth Platform',
  status: 'In review',
  date: '2026-11-24',
  reviewers: ['Identity', 'Lifecycle Marketing', 'SRE'],
  sections: [
    {
      heading: 'Context',
      blocks: [
        {
          type: 'p',
          content: [
            'Login codes, security alerts and marketing campaigns are sent by three separate services today. ',
            'Each has its own templates, provider credentials and opt-out handling, and users receive inconsistent messages. ',
            'This RFC merges them into one Notification Service with one API and one delivery pipeline.',
          ],
        },
      ],
    },
    {
      heading: 'Pipeline',
      blocks: [
        {
          type: 'p',
          content: [
            'Callers POST a notification with a user id, template id and channel to the Notification API. ',
            'The API resolves preferences and renders the template, then enqueues a send job on a single SQS queue. ',
            {
              text: 'Each job carries a priority field, and workers sort every received batch so that login codes are sent before campaign messages. ',
              flawId: 'pseudo-priority',
            },
            'Workers scale on queue depth between 20 and 400 tasks.',
          ],
        },
      ],
    },
    {
      heading: 'Providers',
      blocks: [
        {
          type: 'list',
          items: [
            [
              {
                text: 'Push goes through our existing Firebase project for all message types; its default quota of 600,000 messages per minute is twenty times our average send rate, so no throttling is needed. ',
                flawId: 'shared-quota',
              },
            ],
            ['SMS uses Twilio and email uses SES, each behind a small client with a five-second timeout. '],
            ['Invalid push tokens returned by the provider are deleted from the device table. '],
          ],
        },
      ],
    },
    {
      heading: 'Duplicates and preferences',
      blocks: [
        {
          type: 'p',
          content: [
            {
              text: 'The API assigns each notification a new UUID, and workers skip any job whose UUID is already recorded in Redis for 24 hours. ',
              flawId: 'uuid-dedup',
            },
            'Users can opt out per category, and security alerts ignore opt-outs. ',
            {
              text: 'Campaign messages that fall in a user’s quiet hours are re-enqueued with a delay so they are delivered at 08:00 local time. ',
              flawId: 'quiet-hours-wave',
            },
            'Delivery and open webhooks are written to the analytics warehouse for the campaign funnel.',
          ],
        },
      ],
    },
  ],
};

export const flaws: DesignFlaw[] = [
  {
    id: 'pseudo-priority',
    title: 'A priority field sorted inside a received batch is not priority',
    severity: 'critical',
    category: 'Priority isolation',
    comment: (
      <>
        SQS hands each worker the oldest messages it can find, up to 10 per receive. Sorting those 10 by priority changes the
        order of 10 messages; it does not move a login code past the 2 million campaign messages enqueued before it. At 10k
        sends/s a 2M-user campaign puts every login code ~200 s behind, past a 60 s code TTL, and users who retry login
        create more codes behind the same backlog. Scaling on queue depth makes it worse: depth is huge, workers max out, and
        they all hit the provider quota.
      </>
    ),
    fix: (
      <>
        Separate queues per class (transactional, campaign; optionally bulk/digest), each with its own worker pool so
        campaign workers cannot starve OTP workers. Alarm on <em>age of oldest message</em> per lane against that lane’s
        deadline (OTP: 10 s; campaign: 30 min), not on depth.
      </>
    ),
  },
  {
    id: 'shared-quota',
    title: 'One Firebase project for every class, sized on the average rate',
    severity: 'critical',
    category: 'Provider quota',
    comment: (
      <>
        The quota is per Firebase project and counts messages, and the comparison uses the <em>average</em>. A 4M-user
        campaign at our sender concurrency attempts ~16k/s against a 10k/s quota; ~40% of calls get 429{' '}
        <code>QUOTA_EXCEEDED</code> until the next minute, and the provider does not know a login code from a coupon.
        Separate queues will not help, because they share this quota. The “20× average” headroom is what lets campaigns be
        sent fast, which is exactly what consumes it.
      </>
    ),
    fix: (
      <>
        Put a per-provider token bucket in front of every send with a reserved share for transactional traffic (OTP first;
        campaign capped at Q − reserve), or move OTP to its own Firebase project so the quota is physically separate.
        Request quota increases ahead of large campaigns (console increases are capped at +25%), honour 429 with backoff in
        the campaign lane only, and fail OTP over to SMS when push is throttled.
      </>
    ),
  },
  {
    id: 'uuid-dedup',
    title: 'Dedup key minted per enqueue never matches the duplicates that matter',
    severity: 'major',
    category: 'Idempotency',
    comment: (
      <>
        The UUID is created inside the API, so the dedup only catches SQS redelivery of the <em>same job</em>. The duplicates
        users see come from upstream: the identity service retries a POST after a timeout, or a marketer clicks “send” twice
        an hour apart; each creates a new UUID and the 24 h window is useless. Also, the Redis record is written after the
        provider call (it has to be, or a crash loses the message), so a crash between send and write still duplicates: say
        that floor out loud.
      </>
    ),
    fix: (
      <>
        Accept a caller-supplied <code>Idempotency-Key</code> and derive one when absent:{' '}
        <code>hash(user_id, event_id or campaign_id, channel, template_version)</code>. Store the API response by key
        (Stripe-style) so retries return the original result. Size the window from the longest legitimate re-trigger gap; for
        OTPs use an atomic claim with a lease longer than the retry chain. Dedup the funnel separately by{' '}
        <code>(notification_id, event_type)</code>, because provider webhooks are also at-least-once.
      </>
    ),
  },
  {
    id: 'quiet-hours-wave',
    title: 'Releasing at exactly 08:00 local is a synchronized blast with no expiry',
    severity: 'major',
    category: 'Scheduling / freshness',
    comment: (
      <>
        Every campaign held overnight in a time zone is released at 08:00:00 local, so a 20M-user zone becomes a 20M-message
        blast at one instant. With 8k/s of campaign quota after the OTP reserve, the last user receives the 08:00 message
        around 08:42, while the same minute is peak morning login, so the wave competes with OTPs for the provider. There is
        also no expiry: a “flash sale ends at 09:00” delayed past 09:00 is still sent.
      </>
    ),
    fix: (
      <>
        Schedule the release across the user’s preferred window (e.g. 08:00–10:00, hashed by user id) at a rate the reserved
        quota supports; give every campaign a staleness TTL and drop, not send, past it; apply a per-user frequency cap and
        collapse superseded messages (<code>collapse_key</code> / <code>apns-collapse-id</code>).
      </>
    ),
  },
];

// ===========================================================================
// §6.1 Estimation

export const estimate: EstimationExercise = {
  id: 'mastery-06-notification-system-broadcast-sizing',
  kind: 'estimate',
  difficulty: 'core',
  title: 'Size a 50M push broadcast against one FCM project',
  prompt:
    'Product wants a push broadcast to 50M users to finish within 10 minutes of a live event. Push goes through one FCM project (default quota 600k messages/min). Login OTPs peak at 2,000/s and must keep p99 under 5 s, so you reserve 2,500/s of the quota for them. A send call takes 80 ms. Before your fix, the broadcast was enqueued at 500k/s into the same FIFO queue as OTPs. Worker crashes redeliver 0.2% of jobs after the send already happened.',
  givens: [
    '50M audience · 10 min target · quota 600k/min = 10,000/s.',
    'OTP reserve 2,500/s · 80 ms per send.',
    'Enqueue 500k/s into a shared FIFO (old design).',
    '0.2% post-send redelivery.',
  ],
  inputs: [
    {
      id: 'required',
      label: 'Send rate needed to finish in 10 min',
      unit: 'msgs/s',
      answer: 83_333,
      tolerance: 1.2,
      hint: '50M ÷ 600 s. Compare with the quota.',
    },
    {
      id: 'duration',
      label: 'Actual broadcast duration with the OTP reserve',
      unit: 'minutes',
      answer: 111,
      tolerance: 1.3,
      hint: 'Campaign gets 10,000 − 2,500 = 7,500/s.',
    },
    {
      id: 'inflight',
      label: 'Concurrent in-flight sends to sustain the campaign rate',
      unit: 'in-flight',
      answer: 600,
      tolerance: 1.3,
      hint: 'Little’s law: rate × latency = 7,500 × 0.08 s.',
    },
    {
      id: 'otpwait',
      label: 'Old design: OTP wait at the end of enqueue',
      unit: 'seconds',
      answer: 4_920,
      tolerance: 1.5,
      hint: 'Enqueue takes 50M ÷ 500k = 100 s. Backlog grows at 500k + 2k − 10k per second. Divide the peak by 10k/s.',
    },
    {
      id: 'dups',
      label: 'Duplicate pushes per broadcast from post-send redelivery',
      unit: 'pushes',
      answer: 100_000,
      tolerance: 1.3,
      hint: '0.2% × 50M. Dedup cannot catch these if the mark is written after the send.',
    },
  ],
  solution: (
    <ol className="list-decimal space-y-2 pl-4">
      <li>
        Required rate <code>50,000,000 ÷ 600 = 83,333/s</code>, i.e. <strong>8.3× the default quota</strong>. Console
        increases are at most +25% (to 12,500/s), so “10 minutes” needs a quota request weeks ahead or is not feasible; say
        so in the interview.
      </li>
      <li>
        Duration: <code>50M ÷ 7,500 = 6,667 s ≈ 111 min</code>. With a +25% increase (12,500/s, campaign 10,000/s): 83 min.
        Options: segment the audience (the live-event fans first), collapse per device, accept a 2 h tail, or drop past a
        staleness TTL.
      </li>
      <li>
        Concurrency: <code>7,500 × 0.08 = 600</code> in-flight calls (HTTP/2 multiplexing makes this a handful of
        connections). Workers are not the bottleneck; more workers only produce more 429s.
      </li>
      <li>
        Old design: <code>t_e = 100 s</code>; backlog <code>(500,000 + 2,000 − 10,000) × 100 = 49.2M</code>; wait{' '}
        <code>49.2M ÷ 10,000 = 4,920 s ≈ 82 min</code>. Every OTP issued in the window expires.
      </li>
      <li>
        Duplicates: <code>0.002 × 50M = 100,000</code> users get it twice: the irreducible floor of mark-after-send. Lower it
        with fewer crashes (graceful drain on deploy) and per-device collapse keys, not with a longer dedup window.
      </li>
    </ol>
  ),
};

// ===========================================================================
// §6.2 Defend drills

export const drills: DefendExercise[] = [
  {
    id: 'mastery-06-notification-system-lanes-not-enough',
    kind: 'defend',
    difficulty: 'core',
    title: 'We added a priority queue. OTPs still fail during campaigns.',
    prompt:
      'After last quarter’s incident, you split OTPs and campaigns into separate SQS queues with separate workers. During yesterday’s campaign, the OTP queue was empty but 30% of login codes were never delivered. Explain and fix.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Find the shared resource',
        midLevel: '“Add more OTP workers.”',
        signal:
          'Both lanes call the same FCM project / APNs key; the campaign saturates the provider quota; 429s land on OTP calls in proportion to their share of attempts.',
        redFlag: '“Raise the OTP retry count.”',
      },
      {
        criterion: 'Quantify',
        signal:
          'Acceptance p = Q ÷ (campaign attempts + OTP attempts); with immediate retries the OTP failure is (1 − p)^n; with backoff the p99 latency exceeds the TTL.',
      },
      {
        criterion: 'Fix at the quota',
        signal:
          'Token bucket per provider with OTP reserved and campaign capped at Q − reserve, or a separate provider project/credential for transactional; the campaign lane honours Retry-After.',
      },
      {
        criterion: 'Fallback and priority hints',
        signal:
          'SMS fallback after N s without a delivery receipt, with dedup so the user does not get two codes; APNs priority 10 for OTP.',
      },
      {
        criterion: 'Observability',
        signal:
          'Per-lane 429 rate and OTP end-to-end latency SLO (request → provider accept), alarmed separately from campaign metrics.',
      },
    ],
    modelAnswer:
      'The shared resource is the provider quota. Reserve it with a limiter or split projects; campaign retries back off and honour Retry-After; alert on OTP accept latency; add a fallback channel with a derived key (user, otp_request_id) so push and SMS do not both deliver the same code twice.',
  },
  {
    id: 'mastery-06-notification-system-exactly-once-notifications',
    kind: 'defend',
    difficulty: 'staff',
    title: 'Can you guarantee a user gets each notification exactly once?',
    prompt:
      'The PM wants “never twice, never zero” for payment receipts across push and email. Walk the path and say what you can and cannot guarantee.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Name the hops',
        midLevel: '“Use SQS FIFO exactly-once.”',
        signal:
          'Producer → API → queue → worker → provider → device, and provider → webhook → analytics; each is at-least-once or at-most-once by configuration.',
        redFlag: '“Kafka exactly-once covers it.”',
      },
      {
        criterion: 'Key derivation',
        midLevel: '“UUID per message.”',
        signal:
          'Idempotency key from the business event (receipt_id, channel), accepted from callers and stored with the response.',
      },
      {
        criterion: 'Placement and floor',
        signal:
          'Mark-after-send: no loss, duplicate floor = crash after provider accept. Claim-with-lease: no concurrent copies but needs lease > retry chain. No atomic commit with APNs/SES, so “exactly once” is impossible end to end; collapse keys reduce what the user sees.',
      },
      {
        criterion: 'Count-time dedup',
        signal: 'Funnel counts dedup by (notification_id, event_type); delivered ≠ displayed.',
      },
      {
        criterion: 'Product framing',
        signal: 'Offers “effectively once” with a measured duplicate rate and an in-app receipts list as the source of truth.',
      },
    ],
    modelAnswer:
      'Derived key; mark-after-send for receipts (prefer a duplicate to a loss); lease plus heartbeat; a reconciliation job comparing the receipts table with the send log to re-send gaps (zero) and measure duplicates (twice); funnel dedup.',
  },
  {
    id: 'mastery-06-notification-system-buy-not-build',
    kind: 'defend',
    difficulty: 'staff',
    title: '40-engineer B2B SaaS: build a notification service?',
    prompt:
      'Your app sends ~200k emails/day (password resets, invoices, weekly digests) and some push. A tech lead proposes a Kafka-based in-house notification platform. Argue a position.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Requirements first',
        midLevel: '“Kafka scales.”',
        signal:
          'Volume is ~2.3/s average; the hard problems are preferences, digests, unsubscribe, deliverability and idempotency, not throughput.',
      },
      {
        criterion: 'Buy the transport',
        signal:
          'SES/SendGrid/Postmark + SNS/FCM, or an orchestration product (Knock, Courier, Novu), behind a thin internal API.',
        redFlag: '“Self-hosted MTA.”',
      },
      {
        criterion: 'Own what matters',
        signal:
          'Preference model, frequency caps, derived idempotency keys, suppression lists, template versioning, audit of security messages.',
      },
      {
        criterion: 'Deliverability',
        signal:
          'Gmail bulk-sender rules (> 5,000/day: SPF+DKIM+DMARC, one-click unsubscribe, spam < 0.3%); split transactional and marketing streams/IPs so a digest complaint spike cannot block password resets.',
      },
      {
        criterion: 'Revisit trigger',
        signal: 'Multi-channel routing logic or per-user ML send-time optimisation (ATC-style) becomes core product.',
      },
    ],
    modelAnswer:
      'A thin service on Postgres + SQS (two queues), SES with separate configuration sets for transactional and marketing, a vendor for push/SMS, derived keys, suppression and preference tables; revisit at multi-channel orchestration needs.',
  },
];

// ===========================================================================
// §6.3 Quick-check MCQ

export const mcq: MultipleChoiceExercise = {
  id: 'mastery-06-notification-system-funnel-count',
  kind: 'mcq',
  difficulty: 'warmup',
  title: 'Counting delivered in the funnel',
  prompt: (
    <>
      Your campaign funnel counts <code>delivered</code> by inserting every provider delivery webhook into the warehouse.
      Which statements are true?
    </>
  ),
  options: [
    {
      id: 'inflate',
      text: 'Webhook retries can inflate delivered above sent.',
      correct: true,
      explanation: 'Provider callbacks are at-least-once; count by distinct (notification_id, event_type).',
    },
    {
      id: 'send-dedup',
      text: 'Send-time dedup in the worker also fixes the funnel count.',
      explanation:
        'Wrong: send dedup prevents a second send; it cannot stop the provider redelivering a callback for the one send.',
    },
    {
      id: 'seen',
      text: 'A push “delivered” event means the user saw the notification.',
      explanation:
        'Wrong: it means the provider accepted or the device received it; collapsed or coalesced messages may never display.',
    },
    {
      id: 'cost',
      text: 'Duplicate sends that slipped past dedup should be counted once in sent but once per send in cost reports.',
      correct: true,
      explanation: 'The funnel measures users reached; cost and quota measure attempts.',
    },
  ],
};

// ===========================================================================
// §7 Verified reading room

export interface Reading {
  title: string;
  source: string;
  url: string;
  extra?: { label: string; url: string };
  takeaway: string;
  note?: string;
}

export const READING_VERIFIED_ON = '2026-12-02';

export const readings: Reading[] = [
  {
    title: 'Avoiding insurmountable queue backlogs',
    source: 'Yanacek · AWS, Amazon Builders’ Library, Dec 5, 2019',
    url: 'https://aws.amazon.com/builders-library/avoiding-insurmountable-queue-backlogs/',
    extra: {
      label: 'Redirect target (builder.aws.com)',
      url: 'https://builder.aws.com/content/3EuRcgkTP1MI0c7zM8W6HL3WIqA/avoiding-insurmountable-queue-backlogs',
    },
    takeaway:
      'Asynchronous systems hide outages as backlog, and recovering an equal-length outage needs roughly double capacity, so Amazon isolates per-customer queues (shuffle-sharded), sidelines excess and old traffic to spillover queues to approximate priority and LIFO, rate-limits per workload, and drops messages that are no longer useful. It also names the visibility-timeout fork-bomb (a slow consumer causes parallel redelivery) and fixes it with heartbeats, which is the “retry chain outlives the lease” preset.',
    note: 'The aws.amazon.com URL answers 301 to builder.aws.com; both loaded.',
  },
  {
    title: 'Air Traffic Controller: Member-First Notifications at LinkedIn',
    source: 'Shi, Fuad · LinkedIn Engineering, Mar 1, 2018',
    url: 'https://www.linkedin.com/blog/engineering/messaging-notifications/air-traffic-controller-member-first-notifications-at-linkedin',
    takeaway:
      'One gateway for almost all notifications (over a billion requests/day) decides per member whether to send now, batch into a digest or switch channel, using Samza tasks partitioned by member ID with local RocksDB state; member-to-member messages use high-priority Kafka topics while a 100M-request daily batch is spread over hours. Because Samza checkpoints lag, restarts reprocess requests and ATC drops any it has already processed, which is send-time dedup by a member-scoped key rather than a per-enqueue ID; parallel async calls cut member-to-member push P90 from ~12 s to ~1.5 s.',
    note: 'The old engineering.linkedin.com/blog/2018/03/… URL redirects here.',
  },
  {
    title: 'How We Created a High-Scale Notification System at Duolingo',
    source: 'Pellegrino, Zhou · Duolingo, QCon London 2024 (InfoQ)',
    url: 'https://www.infoq.com/presentations/duolingo-high-scale-notification/',
    extra: { label: 'Companion post: Duolingo Super Bowl commercial (Feb 12, 2024)', url: 'https://blog.duolingo.com/super-bowl-commercial-2024/' },
    takeaway:
      'The Super Bowl push needed ~800k notifications/s (4M in 5 s) when their previous largest send, 500k users in 60 s, had caused crashes; they redesigned around tiered SQS dispatch, batching 500 iOS / 250 Android users per APNs/FCM batch call, a dedicated ECS cluster so scaling was not queued behind other services, and SQS FIFO’s 5-minute dedup window so repeated “send” presses produced one downstream message. The result was 95% of eligible learners in 3.9 s and 99% in 5.7 s, after three rehearsal rounds starting at 1M users.',
    note: 'Loaded when verified; the first ~40k characters of the talk page were read verbatim.',
  },
  {
    title: 'Netflix’s RENO Keeps Experience Consistent across Devices',
    source: 'Zhang · InfoQ news, Mar 15, 2022 (on Netflix RENO)',
    url: 'https://www.infoq.com/news/2022/03/netflix-reno',
    extra: {
      label: 'Original: Rapid Event Notification System at Netflix',
      url: 'https://netflixtechblog.com/rapid-event-notification-system-at-netflix-6deb1d2b57d1',
    },
    takeaway:
      'RENO routes events into priority-specific SQS queues and priority-specific compute clusters, so a failing low-priority segment cannot affect its siblings, and fans out per device/platform type so one failing platform does not block others. It drops events older than a configured staleness threshold and combines best-effort push with periodic pull, accepting that push is lossy and making the pull path the correctness backstop.',
    note: 'The InfoQ article loaded. The original Netflix post returned HTTP 403 to the fetcher; it was confirmed to exist via search and InfoQ’s link. Read it in a browser before quoting.',
  },
  {
    title: 'Designing robust and predictable APIs with idempotency',
    source: 'Leach · Stripe, Feb 22, 2017',
    url: 'https://stripe.com/blog/idempotency',
    takeaway:
      'Mutating requests carry a client-generated Idempotency-Key; the server stores the result so a retry after a lost response returns the cached outcome instead of charging twice, and failures mid-operation are resolved through ACID transactions. Applied here: the key belongs to the caller’s business event (and must survive the caller’s retries), which is why a UUID minted inside the notification API cannot dedup upstream retries.',
  },
];

export const rejectedSources =
  'Considered and rejected: Uber’s Real-Time Push Platform (RAMEN) and Netflix Zuul Push are about long-lived device connections, reserved for M08 (chat system). Apple’s APNs documentation did not render and Twilio’s rate-limit page returned 404 to the fetcher; their figures are marked (unverified) in the matrix.';
