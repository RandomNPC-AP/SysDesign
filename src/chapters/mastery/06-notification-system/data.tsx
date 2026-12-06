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
        Publish quotas are enforced per AWS account per region and vary 100× by region (30,000 msg/s in us-east-1 vs 300
        in “all other” regions) <em>(verified)</em>, so failing a broadcast over to a smaller region hits a hard wall
        immediately. SMS defaults to 20 msg/s transactional and 20 msg/s promotional, with a $1.00 default monthly spend
        cap <em>(verified)</em>—meaning your first SMS fallback storm silently stops at $1 unless you raise the limit
        ahead of time. Max message size is 256 KiB by default, configurable up to 1 MiB <em>(verified)</em>. FIFO topics
        (which provide 5-minute content deduplication and strict ordering) cap at 300 msg/s per message group and 3,000
        msg/s or 20 MB/s per topic <em>(verified)</em>, and cannot deliver directly to mobile push endpoints. AWS
        Pinpoint’s engagement features are being retired in favour of AWS End User Messaging{' '}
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
        Quotas count individual recipients rather than emails (an email with 10 recipients consumes 10 units of quota),
        capped at 50 recipients and 10 MB (v1) or 40 MB (v2/SMTP) per message <em>(verified)</em>. New accounts start in
        a sandbox until you request production access. High bounce rates (non-existent addresses) or spam complaints
        trigger an AWS account review and can pause all sending <em>(thresholds unverified; check the monitoring page)</em>
        . Keep your own suppression list (a blocklist of bad/unsubscribed addresses) alongside SES’s account-level list,
        because retrying a hard bounce (permanently invalid mailbox) damages your sender reputation and can get password
        resets blocked.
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
        Pricing tier sets included monthly pushes and active device caps (Free 500, Basic 200k, Standard 10M devices){' '}
        <em>(verified)</em>; scheduled push, bulk import and multi-tenancy require Standard <em>(verified)</em>. You can
        create up to 100 hubs per namespace <em>(verified)</em>, which lets you isolate OTPs in a separate hub. Remember
        that a hub is only a wrapper forwarding to Apple APNs and Google FCM—their underlying per-device and per-project
        throttles still apply, and Azure cannot lift them for you.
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
        Default email quotas are very small (30/min and 100/h per subscription on custom domains, or 5/min and 10/h on
        Azure-managed domains) <em>(verified, page updated 2026-09-23)</em>; high-volume tiers (1–2M/h) require an
        explicit quota request and a proven failure rate under 1% <em>(verified)</em>. For SMS, throughput depends on the
        sender type: toll-free numbers get 200/min, dedicated short codes (5–6 digit numbers) get 6,000/min per number,
        and alphanumeric sender IDs (brand names like “ACME” instead of a phone number) get 600/min per resource; excess
        requests that hit 429 are queued rather than dropped <em>(verified)</em>. Build quota lead time into any launch
        plan.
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
        Default quota is 600k messages/min (~10k/s) per Firebase project, counting individual messages rather than batch
        HTTP requests, in sliding/non-clock-aligned quota minutes. Self-serve console increases cap at +25% and only
        unlock if you sustain ≥ 80% usage for 5 consecutive minutes with &lt; 5% client errors <em>(verified)</em>. Per
        Android device: 240/min and 5,000/h. Collapsible messages (where a newer notification with the same{' '}
        <code>collapse_key</code> replaces an undelivered older one) are capped at a burst of 20 per device, refilling 1
        every 3 minutes, with excess delayed rather than dropped <em>(verified)</em>. Topics cap at ≤ 2,000 topics per
        app instance, 3,000 subscribe QPS per project, and ≤ 1,000 concurrent fan-outs per project—and topic fan-out
        quota is not adjustable <em>(verified)</em>. Because the main quota is per project, putting OTPs in a separate
        Firebase project gives true physical quota isolation. Maximum TTL is 28 days <em>(unverified)</em>.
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
        GCP has no first-party SMS or email sender, so the standard GCP architecture pairs lanes in Cloud Tasks with FCM
        plus a third-party SMS/email vendor. Because each Cloud Tasks queue lets you set an explicit{' '}
        <code>maxDispatchesPerSecond</code>, the campaign queue itself acts as a managed token bucket capping campaigns at{' '}
        <code>Q − reserve</code> while the OTP queue dispatches unrestricted. Task-name deduplication rejects duplicate
        names for a retention window even after the original task finishes <em>(unverified)</em>.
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
        Open-source orchestration layer sitting in front of your providers to handle workflows, user preferences, digest
        batching (e.g., “one summary email per hour”), and an in-app notification bell. You still own the downstream
        providers’ quotas and must still build quota reservation; orchestration tools solve product workflows, not
        provider-level isolation. Check its licence and self-hosted vs commercial feature split before adopting{' '}
        <em>(unverified)</em>.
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
        A lightweight Go push gateway sitting directly in front of APNs and FCM with tunable worker concurrency and
        in-memory queue size. It provides no built-in priority lanes or deduplication, so isolating urgent traffic means
        deploying a separate Gorush pool with separate provider credentials for transactional sends.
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
        Running your own Mail Transfer Agent (MTA) turns every send into a deliverability and reputation problem. Above
        5,000 emails/day to Gmail, you must publish SPF, DKIM, and DMARC (DNS records proving your server is authorised
        to send for your domain and messages were not tampered with), include one-click unsubscribe headers (
        <code>List-Unsubscribe-Post</code>) on marketing mail, and keep user-reported spam below 0.3% (target &lt;
        0.1%); hitting rate limits returns SMTP 4.7.28 and expects a ≥ 10-minute pause <em>(verified)</em>. Bounce
        tracking requires VERP (Variable Envelope Return Path—encoding the recipient ID in the bounce address so you know
        which mailbox failed). Always warm new IPs gradually and isolate transactional vs marketing IP pools so a
        campaign complaint spike never blocks password resets.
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
    text: 'Apple’s HTTP/2 push gateway sits underneath every iOS push row. Key controls: apns-priority 10 (immediate wake) vs 5 (battery-friendly background delivery), apns-collapse-id (replaces an undelivered notification on-device to hide duplicates), apns-expiration (drops stale alerts if offline), 4 KB payload cap, and storing only the single latest notification while a device is offline (all unverified: Apple’s docs page did not render when the spec was written).',
  },
  {
    title: 'Twilio (no row)',
    text: 'SMS throughput is measured in MPS (messages per second) and depends on the sender number type: standard 10-digit long codes / 10DLC (US registered business numbers) are slow, toll-free numbers are medium, and dedicated 5–6 digit short codes are fastest, each with a send-queue time limit (unverified: Twilio’s rate-limit page returned 404 when the spec was written). The design takeaway holds: OTP-over-SMS capacity is a number-provisioning decision, not a worker-scaling decision.',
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
    text: 'An LLM gateway calling one model-provider account hits RPM (requests per minute) and TPM (tokens per minute) limits that return HTTP 429; an offline batch evaluation job and a live user chat share that quota exactly like a campaign blast and OTPs share FCM. Separate job queues are not enough: reserve interactive capacity with a token bucket keyed by provider account, or split API keys/projects.',
  },
  {
    concept: 'Batch lane vs interactive lane',
    text: 'Model providers’ asynchronous batch APIs (cheaper per token, hours-scale completion) are the marketing lane; keep user-facing interactive traffic off the batch path and never let an eval or backfill job burn the interactive token budget.',
  },
  {
    concept: 'Agents that send notifications',
    text: 'An AI agent calling a tool like send_email(to, body) and retrying after a network timeout will email the customer twice. Derive the idempotency key from the agent execution step (run_id, step_id, tool)—never a fresh UUID per retry—and mark sent after provider accept, accepting the same irreducible crash-after-accept duplicate floor.',
  },
  {
    concept: 'Personalised content generation',
    text: 'Using an LLM to write personalised notification copy adds a slow, failure-prone render step right before send. Pre-render ahead of the broadcast (cached by user segment and template version) so the provider quota—not model latency—bounds throughput, and attach the same staleness TTL to rendered copy.',
  },
  {
    concept: 'Send/hold decisions are models',
    text: 'LinkedIn’s ATC (Air Traffic Controller) decides per member whether to send now, fold into a digest, or switch channels. In AI-driven products, that ranking and fatigue-control layer is what actually governs notification volume—and its real evaluation metrics are unsubscribe and spam-complaint rates, not click-through rate (CTR) alone.',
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
        This is{' '}
        <HintTerm
          as="span"
          label="pseudo-priority"
          hint="Attaching a priority attribute to jobs in a single FIFO queue and sorting each small receive batch—it only reorders 10 messages at a time and cannot jump a million-message backlog."
          className="text-zinc-200"
        />
        . SQS hands each worker up to 10 of the oldest messages it can grab. Sorting those 10 messages only reorders 10
        items—it cannot pull a login code past 2 million campaign jobs enqueued ahead of it. At 10k sends/s, a 2M-user
        campaign traps every OTP ~200 s behind the wall (more than 3× past a 60 s code TTL), and locked-out users click
        “resend”, stacking even more OTPs behind the same backlog. Autoscaling workers on queue depth makes it worse:
        depth spikes, all 400 workers spin up, and they hammer the provider into 429 throttling.
      </>
    ),
    fix: (
      <>
        Split into separate physical queues per traffic class (transactional vs campaign, plus optional bulk/digest),
        each with its own dedicated worker pool so campaign work can never starve OTP workers. Alert on{' '}
        <em>age of the oldest message</em> per lane against that lane’s deadline (e.g., OTP &gt; 10 s; campaign &gt; 30
        min), rather than raw queue depth.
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
        FCM enforces its 600k/min (~10k/s) quota per Firebase project across all message types, and sizing against the{' '}
        <em>average</em> send rate hides bursts. During a 4M-user campaign, marketing workers push ~16k/s of attempts
        against the 10k/s ceiling, so ~40% of every API call gets HTTP 429 <code>QUOTA_EXCEEDED</code> until the next
        minute—and FCM cannot tell a login OTP from a coupon. Even after splitting queues, both lanes drain the same
        project quota. That “20× average” headroom is precisely what lets campaigns burst fast enough to drown OTPs.
      </>
    ),
    fix: (
      <>
        Put a{' '}
        <HintTerm
          as="span"
          label="provider quota reserve"
          hint="A per-provider token bucket holding back a guaranteed slice of Q exclusively for transactional traffic, capping campaigns at Q − reserve (or physically splitting into separate provider projects)."
          className="text-zinc-200"
        />{' '}
        in front of every send (OTPs take priority; campaigns cap at <code>Q − reserve</code>), or move OTPs onto their
        own Firebase project for hard physical isolation. Request quota increases weeks before major launches (console
        increases cap at +25%), honour 429s with backoff/<code>Retry-After</code> in the campaign lane only, and fall
        back OTPs to SMS if push is throttled.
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
        Because the API generates a fresh random UUID on every POST, Redis dedup only catches SQS redelivering the exact{' '}
        <em>same queued job</em>. The duplicates users actually complain about come from upstream: the identity service
        retries a POST after a 5 s timeout, or a marketer clicks “send campaign” twice an hour apart. Each call gets a
        brand-new UUID, so the 24-hour Redis lookup always misses. In addition, the Redis key is written{' '}
        <em>after</em> the provider call (writing before would risk silently losing messages on crash), leaving an
        irreducible{' '}
        <HintTerm
          as="span"
          label="post-send duplicate floor"
          hint="The small fraction of duplicates caused by a worker crashing after APNs/FCM accepted the send but before the worker recorded the dedup mark in Redis/DB."
          className="text-zinc-200"
        />{' '}
        that the RFC should state explicitly.
      </>
    ),
    fix: (
      <>
        Accept a caller-supplied <code>Idempotency-Key</code> and derive a deterministic fallback when absent:{' '}
        <code>hash(user_id, event_id or campaign_id, channel, template_version)</code>. Cache the API response by key
        (Stripe-style) so upstream retries get the original result without re-enqueueing. Set the dedup TTL longer than
        the longest realistic re-trigger gap; for OTPs use an atomic claim with a lease longer than the retry chain
        (extended via heartbeats). Deduplicate the analytics funnel separately by{' '}
        <code>(notification_id, event_type)</code> because provider webhooks are also delivered at-least-once.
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
        Holding every overnight promotional push in a time zone and releasing all of them at <code>08:00:00</code> local
        creates a self-inflicted 20M-message stampede in one second. With 8k/s of campaign quota left after the OTP
        reserve, the last user does not receive their “good morning” push until ~08:42—and that wave collides directly
        with peak morning logins competing for the same provider. Worse, there is no expiry check: a “flash sale ends at
        09:00” message stuck past 09:00 still delivers late and drives spam complaints.
      </>
    ),
    fix: (
      <>
        Spread quiet-hours releases across a multi-hour morning window (for example <code>08:00–10:00</code>, hashed
        deterministically by <code>user_id</code>) paced to fit inside <code>Q − reserve</code>. Attach a staleness TTL
        to every promotional campaign and drop messages past it rather than delivering late, enforce per-user frequency
        caps, and set provider collapse keys (<code>collapse_key</code> / <code>apns-collapse-id</code>) so superseded
        updates overwrite older ones on-device.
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
      hint: '50M ÷ 600 s. Compare that rate with the 10,000/s FCM project quota.',
    },
    {
      id: 'duration',
      label: 'Actual broadcast duration with the OTP reserve',
      unit: 'minutes',
      answer: 111,
      tolerance: 1.3,
      hint: 'After reserving 2,500/s for OTPs, the campaign gets 10,000 − 2,500 = 7,500/s. Divide 50M by 7,500/s, then convert to minutes.',
    },
    {
      id: 'inflight',
      label: 'Concurrent in-flight sends to sustain the campaign rate',
      unit: 'in-flight',
      answer: 600,
      tolerance: 1.3,
      hint: 'Little’s law (concurrency = throughput × latency): 7,500 msgs/s × 0.08 s.',
    },
    {
      id: 'otpwait',
      label: 'Old design: OTP wait at the end of enqueue',
      unit: 'seconds',
      answer: 4_920,
      tolerance: 1.5,
      hint: 'Enqueue takes 50M ÷ 500k = 100 s. Backlog grows at (500k + 2k − 10k)/s. Divide the peak backlog by the 10k/s drain rate.',
    },
    {
      id: 'dups',
      label: 'Duplicate pushes per broadcast from post-send redelivery',
      unit: 'pushes',
      answer: 100_000,
      tolerance: 1.3,
      hint: '0.2% × 50M. Send-time dedup cannot catch these if the dedup mark is written after the provider accepts.',
    },
  ],
  solution: (
    <ol className="list-decimal space-y-2 pl-4">
      <li>
        Required rate: <code>50,000,000 ÷ 600 s = 83,333/s</code>, which is <strong>8.3× the default FCM quota</strong>.
        Self-serve console increases cap at +25% (12,500/s), so a 10-minute SLA requires a formal quota increase weeks
        ahead—or pushing back on product in the interview.
      </li>
      <li>
        Actual duration: <code>50M ÷ 7,500/s = 6,667 s ≈ 111 min</code> (or ~83 min after a +25% console bump to 12,500/s
        giving 10,000/s for campaigns). Your levers are audience segmentation (send to active live-event fans first),
        per-device collapse keys, accepting a ~2-hour tail, or dropping messages past a staleness TTL.
      </li>
      <li>
        Concurrency via Little’s law (in-flight requests = rate × latency): <code>7,500 × 0.08 s = 600</code>{' '}
        simultaneous HTTP calls. Because HTTP/2 multiplexes hundreds of concurrent streams over a single TCP connection,
        a tiny worker fleet handles this easily—adding more workers only increases 429 rejections.
      </li>
      <li>
        Old shared-FIFO design: enqueuing takes <code>t_e = 50M ÷ 500k = 100 s</code>; peak backlog is{' '}
        <code>(500,000 + 2,000 − 10,000) × 100 = 49.2M</code> messages; wait is{' '}
        <code>49.2M ÷ 10,000 = 4,920 s ≈ 82 min</code>. Every OTP issued during the blast expires long before delivery.
      </li>
      <li>
        Post-send duplicates: <code>0.002 × 50M = 100,000</code> users receive the push twice—the irreducible floor of
        mark-after-send. You reduce it by preventing mid-flight crashes (graceful worker drain during deploys) and
        setting on-device collapse keys, not by extending the Redis dedup TTL.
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
          'Recognises that both worker pools still hit the same FCM project / APNs credential; the campaign saturates the shared provider quota, and the provider hands out HTTP 429s uniformly across all callers, including OTPs.',
        redFlag: '“Raise the OTP retry count.”',
      },
      {
        criterion: 'Quantify',
        signal:
          'Shows acceptance probability p = Q ÷ (campaign attempts + OTP attempts); under immediate retries OTP failure is (1 − p)^n, while under backoff the retry chain stretches p99 past the OTP TTL.',
      },
      {
        criterion: 'Fix at the quota',
        signal:
          'Adds a per-provider token bucket reserving quota for OTPs (capping campaigns at Q − reserve), or splits OTPs onto a separate provider project/credential; campaign workers back off and honour Retry-After.',
      },
      {
        criterion: 'Fallback and priority hints',
        signal:
          'Adds an SMS fallback after N seconds without a delivery receipt (keyed deterministically so the user does not receive two codes), and sets provider priority hints like APNs apns-priority 10 for OTPs.',
      },
      {
        criterion: 'Observability',
        signal:
          'Tracks per-lane 429 rate and an OTP end-to-end latency SLO (API request → provider accept), alerted separately from campaign throughput metrics.',
      },
    ],
    modelAnswer:
      'Queue isolation did not isolate the downstream provider quota: both pools hit one FCM/APNs project, so campaign attempts triggered 429s on OTP calls even with an empty OTP queue. Fix it at the quota with a per-provider token bucket reserving peak OTP rate (capping campaigns at Q − reserve) or move OTPs to a dedicated provider project; make campaign workers back off and honour Retry-After; alert on OTP accept latency and per-lane 429s; and add an SMS fallback keyed by (user, otp_request_id) so push and SMS do not deliver duplicate codes.',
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
          'Walks every hop—producer → API → queue → worker → provider → device, plus provider → webhook → analytics—noting that each boundary is at-least-once or at-most-once, never end-to-end exactly-once.',
        redFlag: '“Kafka exactly-once covers it.”',
      },
      {
        criterion: 'Key derivation',
        midLevel: '“UUID per message.”',
        signal:
          'Derives the idempotency key from the business event (e.g., receipt_id + channel), accepts caller-supplied keys, and caches the API response so upstream retries are harmless.',
      },
      {
        criterion: 'Placement and floor',
        signal:
          'Contrasts mark-after-send (zero silent loss, tiny duplicate floor when a worker crashes right after provider accept) vs claim-before-send with lease (blocks concurrent copies, requires lease > retry chain via heartbeats, risks loss if crash happens mid-claim). Explains that you cannot commit atomically with APNs/SES, and uses provider collapse keys to hide duplicates on-device.',
      },
      {
        criterion: 'Count-time dedup',
        signal:
          'Deduplicates analytics funnel events separately by (notification_id, event_type) because provider webhooks retry too, and notes that “delivered” at the provider does not prove the user saw it.',
      },
      {
        criterion: 'Product framing',
        signal:
          'Proposes “effectively once” with a tracked duplicate rate (e.g., < 0.05%) backed by an in-app receipts history screen as the authoritative source of truth.',
      },
    ],
    modelAnswer:
      'End-to-end exactly-once is impossible because you cannot run an atomic transaction across your database and APNs/SES. Use a deterministic key derived from (receipt_id, channel), mark-after-send for receipts (a rare duplicate receipt is far safer than a missing one), heartbeat queue leases longer than the retry chain, run a reconciliation job comparing the receipts table against the send log to catch any missed sends and measure the duplicate floor, deduplicate funnel webhooks by (notification_id, event_type), and treat an in-app receipts page as the source of truth.',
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
          'Does the math first: 200k/day is ~2.3 msgs/s average; the actual engineering pain is user preferences, digests, unsubscribe compliance, email deliverability, and idempotency—not raw broker throughput.',
      },
      {
        criterion: 'Buy the transport',
        signal:
          'Buys managed delivery (SES/SendGrid/Postmark + SNS/FCM) or a managed orchestration layer (Knock, Courier, Novu) behind a thin internal API rather than operating Kafka and custom gateways.',
        redFlag: '“Self-hosted MTA.”',
      },
      {
        criterion: 'Own what matters',
        signal:
          'Keeps domain ownership in-house: user preference tables, frequency caps, derived idempotency keys, bounce/unsubscribe suppression lists, versioned templates, and an audit log of security alerts.',
      },
      {
        criterion: 'Deliverability',
        signal:
          'Calls out Gmail’s bulk-sender rules (> 5,000 emails/day require SPF/DKIM/DMARC DNS auth, one-click unsubscribe, and spam rate < 0.3%) and isolates transactional vs marketing streams/IPs (separate SES configuration sets) so digest complaints never block password resets.',
      },
      {
        criterion: 'Revisit trigger',
        signal:
          'Defines a clear build trigger: revisit in-house orchestration only when complex multi-channel routing or per-user ML send-time optimisation (LinkedIn ATC-style) becomes a core product differentiator.',
      },
    ],
    modelAnswer:
      'At ~2.3 msgs/s average, a Kafka notification platform is pure ops overhead solving the wrong problem. Build a thin internal service on Postgres + two SQS queues (transactional vs digest), send through SES with separate configuration sets/IPs for security emails vs digests plus a managed push/SMS vendor, and invest engineering time in derived idempotency keys, preference/suppression tables, and Gmail deliverability compliance (SPF/DKIM/DMARC, one-click unsubscribe). Revisit custom orchestration only if multi-channel ML routing becomes core product.',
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
      explanation:
        'Provider callbacks are delivered at-least-once—if your webhook endpoint times out or returns 5xx, the provider retries and raw inserts double-count. Deduplicate by distinct (notification_id, event_type).',
    },
    {
      id: 'send-dedup',
      text: 'Send-time dedup in the worker also fixes the funnel count.',
      explanation:
        'Wrong: send-time dedup stops your worker from calling APNs/FCM twice, but it cannot stop the provider from sending two delivery webhooks for that single accepted message.',
    },
    {
      id: 'seen',
      text: 'A push “delivered” event means the user saw the notification.',
      explanation:
        'Wrong: it only confirms the provider accepted or the OS received the payload; collapsed, throttled, or muted notifications may never appear on screen.',
    },
    {
      id: 'cost',
      text: 'Duplicate sends that slipped past dedup should be counted once in sent but once per send in cost reports.',
      correct: true,
      explanation:
        'The product funnel measures unique users reached, whereas billing and provider-quota reports must count every billable send attempt.',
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
