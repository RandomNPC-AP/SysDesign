import { useState, type ReactNode } from 'react';
import { ChevronDown, ExternalLink, ShieldCheck } from 'lucide-react';
import { DesignDocCritique, ExerciseCard, TradeoffMatrix } from '@/components/lab';
import { Prose, Section } from '@/components/ui/Section';
import { Tabs } from '@/components/ui/Tabs';
import { cn } from '@/lib/cn';
import { HintTerm, Simulator } from './Simulator';
import {
  READING_VERIFIED_ON,
  aiRows,
  criteria,
  doc,
  drills,
  estimate,
  flaws,
  matrixFootnote,
  mcq,
  noRowNotes,
  options,
  readings,
  rejectedSources,
  type Reading,
} from './data';

const CHAPTER_ID = 'mastery-06-notification-system';

export default function NotificationSystemChapter() {
  return (
    <Tabs
      storageKey={`${CHAPTER_ID}-tabs`}
      tabs={[
        { id: 'core', label: 'Core & Simulator', content: <CoreTab /> },
        { id: 'cloud', label: 'Cloud & AI Map', content: <CloudTab /> },
        { id: 'critique', label: 'Design Doc Critique', content: <CritiqueTab /> },
        { id: 'drills', label: 'Interview Drills', content: <DrillsTab /> },
        { id: 'blogs', label: 'Real-World Blogs', content: <BlogsTab /> },
      ]}
    />
  );
}

// ---------------------------------------------------------------------------

const WHY_CARDS = [
  {
    label: 'The wall',
    tone: 'text-rose-300',
    text: 'A marketing blast behind one shared queue or shared FCM/Twilio quota starves time-critical 2FA codes past their 60 s TTL, while retries without deterministic keys spam users 5× and inflate delivery counts.',
  },
  {
    label: 'The fix',
    tone: 'text-emerald-300',
    text: 'Separate urgent traffic into dedicated priority lanes backed by reserved provider quotas (or separate projects), derive idempotency keys from the business event, spread quiet-hours waves with a staleness TTL, and deduplicate webhooks separately at count time.',
  },
  {
    label: 'When not to use it',
    tone: 'text-amber-300',
    text: 'Early-stage SaaS sending under a few hundred thousand messages a day. Managed SNS, SES, or Twilio plus a thin Postgres wrapper for user preferences, suppression lists, and derived idempotency keys beats building a custom platform.',
  },
];

const TRACE_STEPS = [
  {
    step: '01',
    title: 'Event hits ingress',
    detail: (
      <>
        Auth service sends an <code className="font-mono text-zinc-200">OTP</code> for{' '}
        <code className="font-mono text-zinc-200">login_7721</code> (<code className="font-mono text-zinc-200">user_42</code>,{' '}
        <span className="font-mono tabular-nums text-zinc-200">60 s</span> TTL) to the Notification API.
      </>
    ),
  },
  {
    step: '02',
    title: 'Derive key & check rules',
    detail: (
      <>
        Ingress derives deterministic key <code className="font-mono text-sky-300">otp:login_7721</code>, checks the
        dedup store, and bypasses marketing opt-outs and quiet hours because security alerts are mandatory.
      </>
    ),
  },
  {
    step: '03',
    title: 'Route to Transactional lane',
    detail: (
      <>
        API enqueues onto the dedicated <span className="font-medium text-zinc-200">Transactional</span> queue—completely
        bypassing any 4M-message campaign backlog—so OTP workers claim it in milliseconds.
      </>
    ),
  },
  {
    step: '04',
    title: 'Reserved quota & funnel dedup',
    detail: (
      <>
        Worker spends a token from the reserved OTP bucket, delivers via FCM/APNs, marks{' '}
        <code className="font-mono text-zinc-200">otp:login_7721</code> sent, and logs the callback deduped by{' '}
        <code className="font-mono text-zinc-200">(notification_id, event_type)</code>.
      </>
    ),
  },
];

const CLASSES = [
  {
    aspect: 'Deadline',
    tx: 'Seconds; useless after TTL (an OTP expires in 60–300 s)',
    promo: 'Minutes to hours; stale after the moment passes',
  },
  {
    aspect: 'Volume shape',
    tx: 'Steady, small, unpredictable per user',
    promo: 'Huge bursts at a scheduled instant (broadcast, 08:00 local)',
  },
  { aspect: 'Loss tolerance', tx: 'Near zero; fall back to another channel', promo: 'Drop rather than send late' },
  {
    aspect: 'Duplicate tolerance',
    tx: 'Two OTPs confuse users and burn SMS cost',
    promo: 'Two promos cause unsubscribes and spam complaints',
  },
  {
    aspect: 'Preferences',
    tx: 'Mostly mandatory (cannot opt out of security)',
    promo: 'Opt-in, quiet hours, frequency caps, one-click unsubscribe',
  },
];

const LENSES = [
  {
    lens: 'FAANG',
    text: 'A broadcast to tens of millions must not delay 2FA codes. Priority lanes are necessary but not sufficient, because both lanes spend one provider quota.',
  },
  {
    lens: 'Data / Infra',
    text: 'Sent / delivered / opened / bounced events form a funnel built from at-least-once webhooks. Dedup at send time and dedup at count time are two different problems.',
  },
  {
    lens: 'SaaS',
    text: 'Buy SNS / Twilio / SendGrid; your design is preferences, frequency caps, deliverability (Gmail’s 0.3% spam threshold) and idempotency keys derived from content, not from the enqueue.',
  },
];

type MechanicCategory = 'All' | 'Isolation & Queues' | 'Quotas & Retries' | 'Idempotency & Freshness';

const MECHANIC_CATEGORIES: MechanicCategory[] = [
  'All',
  'Isolation & Queues',
  'Quotas & Retries',
  'Idempotency & Freshness',
];

interface MechanicCard {
  id: string;
  category: Exclude<MechanicCategory, 'All'>;
  title: string;
  preview: string;
  definition: ReactNode;
  example: ReactNode;
  catchText: ReactNode;
}

const MECHANICS: MechanicCard[] = [
  {
    id: 'traffic-classes',
    category: 'Isolation & Queues',
    title: 'Transactional vs. Promotional traffic classes',
    preview: 'Different deadlines, opt-out rules, and loss vs. duplicate tolerance require separate pipes.',
    definition:
      'Notification traffic splits into two incompatible classes: transactional messages (login OTPs, fraud alerts, payment receipts) have seconds-long deadlines and near-zero loss tolerance, while promotional messages (campaigns, digests) tolerate minutes-to-hours delivery and should be dropped rather than sent late.',
    example: (
      <>
        Your auth service emits a steady <span className="font-mono tabular-nums text-zinc-100">500 OTP/s</span> (each
        useless after <span className="font-mono tabular-nums text-zinc-100">60 s</span> and exempt from opt-outs). At
        noon, marketing fires a <span className="font-mono tabular-nums text-zinc-100">4M-user</span> promo blast that
        must respect opt-outs, quiet hours, and per-user frequency caps.
      </>
    ),
    catchText:
      'Treating both classes identically forces a terrible trade-off: either promos starve OTPs past their 60 s deadline, or promos inherit aggressive OTP retry policies and trigger spam complaints (Gmail suspends bulk senders above a 0.3% spam rate).',
  },
  {
    id: 'fifo-hol',
    category: 'Isolation & Queues',
    title: 'Shared-FIFO head-of-line blocking (B_peak / G)',
    preview: 'A single queue—even with a priority field—traps urgent OTPs behind millions of campaign jobs.',
    definition:
      'In a single FIFO queue, a fast campaign enqueue builds a massive backlog ahead of every arriving OTP. Adding a “priority” attribute and sorting inside a 10-message SQS receive batch is pseudo-priority: workers only see the oldest 10 jobs and cannot jump ahead of millions of older campaign messages.',
    example: (
      <>
        Marketing enqueues <span className="font-mono tabular-nums text-zinc-100">4M</span> pushes at{' '}
        <span className="font-mono tabular-nums text-zinc-100">E = 800k/s</span> (taking{' '}
        <span className="font-mono tabular-nums text-zinc-100">t_e = 5 s</span>) alongside{' '}
        <span className="font-mono tabular-nums text-zinc-100">λ_o = 500 OTP/s</span>, while the provider drains at{' '}
        <span className="font-mono tabular-nums text-zinc-100">G = 10k/s</span>. Peak backlog hits{' '}
        <code className="font-mono text-zinc-200">B_peak = (800k + 500 − 10k) × 5 ≈ 3.95M</code> messages, so an OTP
        arriving at <span className="font-mono tabular-nums text-zinc-100">t = 5 s</span> waits{' '}
        <code className="font-mono text-zinc-200">B_peak / G ≈ 395 s</code>—more than 6× past its 60 s TTL.
      </>
    ),
    catchText:
      'Users whose 2FA code never arrives click “resend code”, injecting fresh OTPs behind the exact same FIFO wall and turning a 5-second marketing enqueue into a self-reinforcing login outage. (Queue consumer mechanics and DLQs live in M05; here the fix is separate physical queues per class.)',
  },
  {
    id: 'shared-quota',
    category: 'Quotas & Retries',
    title: 'Why separate queues do not isolate a shared provider quota',
    preview: 'Both lanes still drain one FCM project or Twilio account unless you reserve quota or split projects.',
    definition:
      'Giving OTPs their own SQS queue and worker pool eliminates queue wait, but it does not isolate the downstream provider. If both worker pools call the same FCM project, APNs certificate, or Twilio number, marketing traffic exhausts the provider’s hard limit and HTTP 429s hit OTP calls indiscriminately.',
    example: (
      <>
        Marketing workers fire <span className="font-mono tabular-nums text-zinc-100">A_m = 40k/s</span> of attempts
        into an FCM project capped at <span className="font-mono tabular-nums text-zinc-100">Q = 10k/s</span>. Acceptance
        drops to <code className="font-mono text-zinc-200">p = Q / (A_m + A_o) ≈ 24%</code>, so{' '}
        <span className="font-mono tabular-nums text-zinc-100">~76%</span> of every call—including OTPs—gets 429. Even
        with <span className="font-mono tabular-nums text-zinc-100">n = 5</span> immediate retries,{' '}
        <code className="font-mono text-zinc-200">(1 − p)^5 ≈ 25%</code> of OTPs still fail while the OTP queue reads 0
        depth. Putting a per-provider token bucket in front (e.g., reserving{' '}
        <span className="font-mono tabular-nums text-zinc-100">2,000/s</span> for OTP and capping campaigns at{' '}
        <span className="font-mono tabular-nums text-zinc-100">8,000/s</span>) or moving OTPs to a separate Firebase
        project eliminates the contention.
      </>
    ),
    catchText:
      'Sizing the OTP reserve from your average login rate (say 50/s) instead of peak login rate (say 2,000/s during a morning spike or re-login event) starves OTPs precisely when users need them most.',
  },
  {
    id: 'retry-429',
    category: 'Quotas & Retries',
    title: 'Retry amplification against provider 429s (1/p & Retry-After)',
    preview: 'Immediate retries burn 1/p attempts per delivery, while long Retry-After chains can outlive queue leases.',
    definition:
      'When a third-party provider rejects (1 − p) of requests with HTTP 429, every eventually accepted message requires 1/p total attempts on average. Unlike generic multi-layer retry storms (covered in Replication II), the notification-specific trap is that retrying inside a shared provider quota steals capacity directly from your own OTP lane.',
    example: (
      <>
        At <span className="font-mono tabular-nums text-zinc-100">p = 0.25</span> (75% rejected), each delivered push
        burns <code className="font-mono text-zinc-200">1 / 0.25 = 4×</code> calls. Immediate retries burn 5 attempts in{' '}
        <span className="font-mono tabular-nums text-zinc-100">250 ms</span> and keep the quota pegged; exponential
        backoff or honouring the provider’s <code className="font-mono text-zinc-200">Retry-After: 30 s</code> header in
        the campaign lane relieves pressure so OTPs pass cleanly.
      </>
    ),
    catchText:
      'Long backoff or Retry-After chains can outlive the queue’s visibility timeout (e.g., 8 × 30 s = 240 s vs. a 30 s SQS lease). Without heartbeats extending the lease, SQS hands the same message to a second worker concurrently—both pass the dedup check and send duplicates (AWS calls this the visibility-timeout fork-bomb).',
  },
  {
    id: 'broadcast-duration',
    category: 'Quotas & Retries',
    title: 'Broadcast duration (N / (Q − reserve)) & staleness TTL drops',
    preview: 'Provider quota—not worker count—sets how long a blast takes and how late the last user is notified.',
    definition:
      'A broadcast to N users cannot finish faster than the provider quota remaining after the transactional reserve: duration = N ÷ (Q − reserve). Adding more send workers only produces more 429 errors; if the resulting duration exceeds the event’s useful life, workers must drop expired promotional jobs using a staleness TTL.',
    example: (
      <>
        Sending <span className="font-mono tabular-nums text-zinc-100">N = 20M</span> pushes on a{' '}
        <span className="font-mono tabular-nums text-zinc-100">Q = 10k/s</span> FCM quota with a{' '}
        <span className="font-mono tabular-nums text-zinc-100">2k/s</span> OTP reserve leaves{' '}
        <span className="font-mono tabular-nums text-zinc-100">8k/s</span> for campaigns, so the blast takes{' '}
        <code className="font-mono text-zinc-200">20M / 8k = 2,500 s</code> (~42 min). Adding a{' '}
        <span className="font-mono tabular-nums text-zinc-100">15 min</span> staleness TTL deliberately drops the{' '}
        <span className="font-mono tabular-nums text-zinc-100">~64%</span> of jobs that would otherwise arrive late.
      </>
    ),
    catchText:
      'Self-serve quota bumps are small (FCM console caps increases at +25% under strict error-rate rules), so large live-event pushes require requesting quota weeks ahead, batching calls (Duolingo batched 500 iOS / 250 Android per request), or segmenting high-intent users first.',
  },
  {
    id: 'idempotency-floor',
    category: 'Idempotency & Freshness',
    title: 'Duplicate sources, derived keys & the crash-after-accept floor',
    preview: 'Derive keys from the business event—and accept that crashes after provider accept leave a tiny floor.',
    definition:
      'Every hop from caller to device is at-least-once. Minting a random UUID inside the Notification API only catches queue redeliveries of the same job; catching upstream API timeouts or double-clicked campaigns requires deriving the idempotency key deterministically from the business event and storing it longer than the longest re-trigger gap.',
    example: (
      <>
        Hash <code className="font-mono text-zinc-200">(user_42, campaign_fall26, push, v3)</code> (or{' '}
        <code className="font-mono text-sky-300">otp:login_7721</code>) with a dedup TTL{' '}
        <code className="font-mono text-zinc-200">W_d ≥ g_u</code>. If workers crash at{' '}
        <span className="font-mono tabular-nums text-zinc-100">c = 0.1%</span>, roughly half (
        <span className="font-mono tabular-nums text-zinc-100">c/2 = 0.05%</span>, or 500 per 1M sends) crash in the tiny
        window <em>after</em> APNs/FCM accepted the send but <em>before</em> Redis recorded the mark—creating an
        irreducible duplicate floor on redelivery.
      </>
    ),
    catchText:
      'You cannot run an atomic two-phase commit across APNs/FCM and your own database, so “exactly-once push” is impossible. Choose mark-after-send (zero silent loss, small duplicate floor) vs. claim-before-send with a lease (no concurrent copies, risk of loss if a worker dies mid-claim), and use provider collapse keys (apns-collapse-id / collapse_key) to overwrite duplicates on-device.',
  },
  {
    id: 'quiet-hours',
    category: 'Idempotency & Freshness',
    title: 'Quiet-hours release waves (jitter / spread)',
    preview: 'Releasing all overnight holds at 08:00:00 local turns quiet hours into a time-zone DDoS.',
    definition:
      'Deferring overnight promotions to one fixed morning timestamp (08:00:00 local) synchronizes millions of users in the same time zone into a single scheduled blast—right when morning logins peak. Spreading releases deterministically across a 1–2 hour window flattens the spike below provider quota.',
    example: (
      <>
        Instead of scheduling <span className="font-mono tabular-nums text-zinc-100">20M</span> East Coast users for
        08:00:00 (which backs up until 08:42 at <span className="font-mono tabular-nums text-zinc-100">8k/s</span>),
        assign each user a release offset via{' '}
        <code className="font-mono text-zinc-200">hash(user_id) % 7200 s</code> across{' '}
        <span className="font-mono tabular-nums text-zinc-100">08:00–10:00</span>, dropping average campaign demand to{' '}
        <span className="font-mono tabular-nums text-zinc-100">~2,778/s</span>—comfortably below quota.
      </>
    ),
    catchText:
      'Spreading time alone is not enough if a user accumulated five overnight promotions: pair quiet-hours jitter with a per-user morning frequency cap (or digest roll-up) and a staleness TTL so expired offers drop silently.',
  },
  {
    id: 'funnel-dedup',
    category: 'Idempotency & Freshness',
    title: 'Funnel count-time deduplication',
    preview: 'Send-time dedup protects users; count-time dedup protects analytics from at-least-once webhooks.',
    definition:
      'Delivery, open, and bounce analytics come from third-party provider webhooks that retry whenever your collector times out or returns 5xx. Deduplicating at send time stops double sends, but it cannot stop a provider from delivering two callbacks for one send—your warehouse must deduplicate again at count time.',
    example: (
      <>
        FCM retries a <code className="font-mono text-zinc-200">delivered</code> webhook for{' '}
        <code className="font-mono text-zinc-200">notif_901</code> after a 502. Raw inserts record 2 deliveries for 1
        sent push (pushing delivery rate above 100%). Counting{' '}
        <code className="font-mono text-zinc-200">COUNT(DISTINCT (notification_id, event_type))</code> keeps funnel reach
        accurate, while billing/quota dashboards sum raw send attempts.
      </>
    ),
    catchText:
      'Even after webhook deduplication, “delivered” only means the provider accepted or the OS received the payload—not that the user saw it, since APNs keeps only the latest message while offline and FCM throttles collapsible bursts.',
  },
];

const NAIVE = [
  {
    claim: '“One queue, one worker pool.”',
    why: 'A 4M-user marketing blast enqueued in 5 seconds sits directly in front of every incoming OTP. At 10k accepted/s, an OTP at the back waits ~395–400 s—more than 6× past its 60 s TTL. Users assume the code was lost and tap “resend”, stacking even more OTPs behind the exact same queue wall.',
  },
  {
    claim: '“Add a priority field.”',
    why: 'Putting a priority attribute on messages inside one SQS queue is pseudo-priority: each worker only receives up to 10 of the oldest messages at a time. Sorting 10 items locally cannot pull a fresh login code ahead of a 4M-message campaign backlog—real priority requires separate physical queues (lanes) or a broker with native priority.',
  },
  {
    claim: '“Separate lanes, done.”',
    why: 'Both worker pools still call the exact same FCM project, APNs certificate, or Twilio account. The marketing lane burns through the provider quota, the provider returns HTTP 429 uniformly across all callers, and OTPs fail even while the OTP queue is empty. Isolate at the quota with a per-provider token bucket reserving peak OTP share, or split transactional traffic onto its own provider project/credentials (Netflix RENO segments both queues and processing clusters by priority).',
  },
  {
    claim: '“Retry on 429.”',
    why: 'Immediate retries against a saturated quota waste worker cycles and multiply load: a 40% reject rate becomes 1.7× attempts, and a 75% reject rate burns 4× attempts per delivery while exhausting 5 OTP retries (failing ~24% of login codes). Unchecked campaign retries directly steal quota from the transactional lane you care about.',
  },
  {
    claim: '“Dedup with the message ID.”',
    why: 'When the Notification API mints a fresh random UUID per enqueue, Redis only catches queue redeliveries of that single job. If the auth service retries after a 5 s timeout or a marketer clicks “send” twice, each request gets a brand-new UUID and slips right past dedup. Always derive the key from the business event: hash(user_id, event_id or campaign_id, channel, template_version).',
  },
  {
    claim: '“Mark as sent after the provider returns 200.”',
    why: 'Writing the dedup mark after provider accept avoids silent message loss, but any worker crash between the provider’s 200 response and the Redis write duplicates the notification on redelivery—you cannot run an atomic commit with APNs. Worse, if a slow backoff/Retry-After chain runs longer than the queue’s visibility timeout, a second worker starts a concurrent copy while the first is still retrying; both pass the dedup check (the visibility-timeout fork-bomb). Heartbeats extending the lease prevent concurrent copies.',
  },
  {
    claim: '“Delivered means seen.”',
    why: 'An APNs/FCM “accepted” response only means the provider queued the payload, not that it appeared on screen: APNs retains only the single latest notification per offline device (unverified), and FCM throttles collapsible messages to a burst of 20 per device refilling 1 every 3 minutes (verified Dec 2026). Your analytics “delivered” number is a provider callback claim that must also be deduplicated from at-least-once webhooks.',
  },
  {
    claim: '“Quiet hours: send at 08:00.”',
    why: 'Holding every overnight promotional push in a time zone and releasing all of them at 08:00:00 local turns routine notifications into a massive scheduled blast colliding with morning login traffic—pushing the last user’s “good morning” past 08:42. Hash users across a 1–2 hour spread window and attach a staleness TTL so late messages drop silently (as Netflix RENO does).',
  },
];

const TRADEOFFS = [
  {
    title: 'Isolation: where does priority actually live?',
    mid: '“Put OTPs in a high-priority queue.”',
    signal:
      'Priority must hold at every shared choke point on the path: separate queues, separate worker pools, reserved provider quota (a token bucket capping campaigns at Q − reserve, or separate provider projects/sender IDs), and provider priority hints (APNs apns-priority 10 vs 5, unverified). Sizes the OTP reserve from peak login rate rather than average, and adds a fallback channel (SMS after N seconds without a receipt) with a shared derived key to avoid sending two codes.',
  },
  {
    title: 'Throughput vs freshness for broadcasts',
    mid: '“Autoscale more send workers.”',
    signal:
      'Recognises that provider quota bounds broadcast duration at N ÷ (Q − reserve)—extra workers only generate 429s. Computes the real duration first, then picks levers: request quota increases weeks early (FCM console bumps cap at +25% under strict conditions), stagger sends by segment or time zone, collapse superseded pushes per device, and drop jobs past a staleness TTL. Knows Duolingo needed ~80× normal throughput for 4M pushes in 5 s and batched 500 iOS / 250 Android tokens per call.',
  },
  {
    title: 'Dedup vs loss across at-least-once hops',
    mid: '“Turn on Kafka or SQS FIFO exactly-once.”',
    signal:
      'Traces every at-least-once boundary (producer → API → queue → worker → provider → device, plus provider → webhook → warehouse), derives the idempotency key from the business event, and weighs mark-after-send (zero silent loss, tiny duplicate floor) for promos/receipts against atomic claim-with-lease + heartbeats for OTPs. Explicitly names the irreducible crash-after-accept floor, sizes the dedup TTL from the longest re-trigger gap, and deduplicates analytics webhooks separately by (notification_id, event_type).',
  },
];

function CoreTab() {
  const [category, setCategory] = useState<MechanicCategory>('All');
  const [openIds, setOpenIds] = useState<Set<string>>(() => new Set(['traffic-classes']));

  const visibleMechanics = category === 'All' ? MECHANICS : MECHANICS.filter((m) => m.category === category);
  const allVisibleOpen = visibleMechanics.length > 0 && visibleMechanics.every((m) => openIds.has(m.id));

  const toggleCard = (id: string) => {
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllVisible = () => {
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (allVisibleOpen) {
        visibleMechanics.forEach((m) => next.delete(m.id));
      } else {
        visibleMechanics.forEach((m) => next.add(m.id));
      }
      return next;
    });
  };

  return (
    <>
      <Section title="Why this exists">
        <div className="grid gap-2 md:grid-cols-3">
          {WHY_CARDS.map((c) => (
            <div key={c.label} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
              <p className={cn('font-medium', c.tone)}>{c.label}</p>
              <p className="mt-1 leading-relaxed text-zinc-300">{c.text}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section
        title="Follow one notification"
        lede="Trace one login OTP from auth ingress to provider callback so every lane, token bucket, and dedup table has a concrete job."
      >
        <ol className="grid gap-2 md:grid-cols-4">
          {TRACE_STEPS.map((s) => (
            <li key={s.step} className="list-none rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-[11px] tabular-nums text-sky-400">{s.step}</span>
                <p className="font-medium text-zinc-100">{s.title}</p>
              </div>
              <p className="mt-1 leading-relaxed text-zinc-400">{s.detail}</p>
            </li>
          ))}
        </ol>
      </Section>

      <Section title="The mental model">
        <Prose>
          <p>
            A notification system turns <strong>business events</strong> (“password reset requested”, “campaign X at 18:00”)
            into <strong>messages on third-party channels</strong> (APNs, FCM, SMS aggregators, email relays) that you do not
            control, that each have their own quota, latency and failure semantics, and whose delivery you only learn about
            later through at-least-once callbacks. Three facts drive every design decision: <strong>(1)</strong> the
            bottleneck is the provider quota, not your workers, so isolation must exist <em>at the quota</em>, not just in
            your queues; <strong>(2)</strong> every hop is at-least-once, so dedup needs a key derived from the business event
            and placed at the right hop; <strong>(3)</strong> send rate is bounded, so a broadcast has a duration, and
            anything time-sensitive in it is stale for the users at the end of the line.
          </p>
        </Prose>
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Concern</th>
                <th className="px-3 py-2 font-medium">Transactional (OTP, security alert, receipt)</th>
                <th className="px-3 py-2 font-medium">Promotional (campaign, digest, re-engagement)</th>
              </tr>
            </thead>
            <tbody>
              {CLASSES.map((r) => (
                <tr key={r.aspect} className="border-b border-zinc-800/60 align-top last:border-0">
                  <td className="px-3 py-2 font-medium text-zinc-100">{r.aspect}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.tx}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.promo}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="grid gap-2 md:grid-cols-3">
          {LENSES.map((l) => (
            <div key={l.lens} className="rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-xs">
              <p className="font-medium text-zinc-100">{l.lens}</p>
              <p className="mt-0.5 leading-relaxed text-zinc-400">{l.text}</p>
            </div>
          ))}
        </div>
        <p className="text-[11px] text-zinc-500">
          Scope: the queue is a managed per-message queue (SQS-style); consumer groups, offsets, poison pills and DLQs are
          M05, retry-storm policy is B2, shared-FIFO fan-out and celebrity head-of-line blocking are M04, load shedding and
          circuit breakers are M23, exactly-once and the outbox are M17 / M19, long-lived device connections are M08.
        </p>
      </Section>

      <Section
        title="How the mechanics work"
        lede="Filter by topic and expand any card for a plain-English definition, a worked example with real numbers, and what breaks at scale."
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {MECHANIC_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                aria-pressed={category === cat}
                className={cn(
                  'rounded-md border px-2.5 py-1 text-xs transition-colors',
                  category === cat
                    ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                    : 'border-zinc-800 bg-zinc-900/40 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200',
                )}
              >
                {cat}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={toggleAllVisible}
            className="rounded-md border border-zinc-800 bg-zinc-900/40 px-2.5 py-1 text-[11px] text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
          >
            {allVisibleOpen ? 'Collapse visible' : `Expand all (${visibleMechanics.length})`}
          </button>
        </div>

        <div className="space-y-2">
          {visibleMechanics.map((m) => {
            const isOpen = openIds.has(m.id);
            return (
              <div key={m.id} className="rounded-lg border border-zinc-800 bg-zinc-900/40">
                <button
                  type="button"
                  onClick={() => toggleCard(m.id)}
                  aria-expanded={isOpen}
                  className="flex w-full items-start justify-between gap-3 px-3 py-2.5 text-left hover:bg-zinc-900/60"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded border border-zinc-800 bg-zinc-950/60 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                        {m.category}
                      </span>
                      <span className="text-xs font-medium text-zinc-100">{m.title}</span>
                    </div>
                    <p className="mt-1 text-[11px] text-zinc-500">{m.preview}</p>
                  </div>
                  <ChevronDown
                    className={cn(
                      'mt-0.5 size-3.5 shrink-0 text-zinc-500 transition-transform motion-reduce:transition-none',
                      isOpen && 'rotate-180 text-sky-400',
                    )}
                  />
                </button>
                {isOpen && (
                  <div className="grid gap-2.5 border-t border-zinc-800 px-3 py-3 text-xs md:grid-cols-3">
                    <div className="rounded-md border border-zinc-800/80 bg-zinc-950/50 p-2.5">
                      <p className="text-[11px] font-medium text-sky-300">Plain-English definition</p>
                      <p className="mt-1 leading-relaxed text-zinc-300">{m.definition}</p>
                    </div>
                    <div className="rounded-md border border-zinc-800/80 bg-zinc-950/50 p-2.5">
                      <p className="text-[11px] font-medium text-emerald-300">How it works (concrete example)</p>
                      <p className="mt-1 leading-relaxed text-zinc-300">{m.example}</p>
                    </div>
                    <div className="rounded-md border border-zinc-800/80 bg-zinc-950/50 p-2.5">
                      <p className="text-[11px] font-medium text-amber-300">The catch at scale</p>
                      <p className="mt-1 leading-relaxed text-zinc-300">{m.catchText}</p>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </Section>

      <Section title="Why naive solutions fail at scale">
        <details className="group rounded-lg border border-zinc-800 bg-zinc-900/40">
          <summary className="cursor-pointer px-3 py-2 text-xs text-zinc-300 select-none hover:text-zinc-100">
            Eight naive designs and why each fails
          </summary>
          <ol className="space-y-2 border-t border-zinc-800 p-3">
            {NAIVE.map((n, i) => (
              <li key={n.claim} className="flex gap-3 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2 text-sm">
                <span className="font-mono text-xs leading-5 tabular-nums text-zinc-600">{i + 1}</span>
                <div>
                  <p className="font-medium text-zinc-100">{n.claim}</p>
                  <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">{n.why}</p>
                </div>
              </li>
            ))}
          </ol>
        </details>
      </Section>

      <Section title="The 3 trade-offs interviewers actually probe">
        <div className="grid gap-3 md:grid-cols-3">
          {TRADEOFFS.map((t) => (
            <div key={t.title} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
              <p className="text-sm font-medium text-zinc-100">{t.title}</p>
              <p className="mt-1 leading-relaxed text-zinc-400">
                <span className="text-zinc-500">Mid-level: </span>
                {t.mid}
              </p>
              <p className="mt-2 leading-relaxed text-zinc-300">
                <span className="text-violet-300">Senior/Staff signal: </span>
                {t.signal}
              </p>
            </div>
          ))}
        </div>
      </Section>

      <Section
        title="Break it: Notification Lab"
        lede="Start with a preset, then switch Topology and Dedup key and watch OTP p99, the 429 rate and the quota-split chart. Try taking APNs / FCM down."
      >
        <Simulator />
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------

function CloudTab() {
  return (
    <>
      <Section
        title="Delivery providers and their quotas"
        lede="Filter by provider or category (Push / SMS / Email / Orchestration), sort by ops ease, expand rows for the quirks."
      >
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 px-3.5 py-2.5 text-xs">
          <p className="mb-1.5 flex items-center gap-1.5 font-medium text-zinc-100">
            <ShieldCheck className="size-3.5 text-emerald-400" />
            Rule of thumb
          </p>
          <ul className="list-disc space-y-1 pl-4 leading-relaxed text-zinc-300">
            <li>
              <strong className="text-zinc-100">Isolate OTPs at both queue and provider level:</strong> separate queues
              mean nothing if campaigns share one FCM project, SES IP pool, or Twilio number—use a{' '}
              <HintTerm
                as="span"
                label="provider quota reserve"
                hint="A token bucket holding back peak OTP throughput (capping campaigns at Q − reserve), or physically separate provider projects/IPs/numbers per traffic class."
                className="text-zinc-200"
              />{' '}
              or split projects outright.
            </li>
            <li>
              <strong className="text-zinc-100">Derive idempotency keys from the business event, never per enqueue:</strong>{' '}
              hash <code className="font-mono text-zinc-200">(user_id, event_or_campaign_id, channel, template_version)</code>{' '}
              so upstream retries deduplicate cleanly, and plan for the small{' '}
              <HintTerm
                as="span"
                label="post-send duplicate floor"
                hint="Duplicates caused when a worker crashes after the provider accepted the call but before Redis/DB recorded the dedup mark; no dedup key eliminates it."
                className="text-zinc-200"
              />
              .
            </li>
            <li>
              <strong className="text-zinc-100">Spread quiet-hours releases with a staleness TTL:</strong> hash held
              users across a 1–2 hour morning window paced to <code className="font-mono text-zinc-200">Q − reserve</code>,
              and drop late promotional pushes rather than delivering expired offers.
            </li>
          </ul>
        </div>

        <TradeoffMatrix criteria={criteria} options={options} footnote={matrixFootnote} />
        <div className="grid gap-2 md:grid-cols-2">
          {noRowNotes.map((n) => (
            <div key={n.title} className="rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-xs">
              <p className="font-medium text-zinc-100">{n.title}</p>
              <p className="mt-0.5 leading-relaxed text-zinc-400">{n.text}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section title="AI-systems angle" lede="Where provider quotas, lanes and idempotency reappear in AI/LLM infrastructure.">
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Concept</th>
                <th className="px-3 py-2 font-medium">Where it shows up</th>
              </tr>
            </thead>
            <tbody>
              {aiRows.map((r) => (
                <tr key={r.concept} className="border-b border-zinc-800/60 align-top last:border-0">
                  <td className="px-3 py-2 font-medium whitespace-nowrap text-zinc-100">{r.concept}</td>
                  <td className="px-3 py-2 leading-relaxed text-zinc-300">{r.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------

function CritiqueTab() {
  return (
    <Section
      title="Review RFC-311"
      lede="A unified notification service headed for approval. Find the four sentences a Staff reviewer would block it on."
    >
      <p className="rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-[11px] leading-relaxed text-zinc-400">
        Review checklist terms:{' '}
        <HintTerm
          as="span"
          label="pseudo-priority"
          hint="Sorting a small receive batch by priority inside a single FIFO queue—cannot jump ahead of a million-message campaign backlog."
          className="text-zinc-200"
        />
        {' · '}
        <HintTerm
          as="span"
          label="provider quota reserve"
          hint="Holding back a guaranteed share of APNs/FCM/Twilio quota for transactional traffic (or splitting provider projects) so bursts cannot trigger 429s on OTPs."
          className="text-zinc-200"
        />
        {' · '}
        <HintTerm
          as="span"
          label="post-send duplicate floor"
          hint="Irreducible duplicates from worker crashes occurring after the provider accepted the send but before the dedup mark was written."
          className="text-zinc-200"
        />
        . Click any suspicious sentence in the RFC below to log a review finding.
      </p>
      <DesignDocCritique doc={doc} flaws={flaws} storageKey={`${CHAPTER_ID}-rfc`} />
    </Section>
  );
}

// ---------------------------------------------------------------------------

function DrillsTab() {
  return (
    <>
      <Section title="Quick check">
        <ExerciseCard exercise={mcq} />
      </Section>
      <Section title="Back-of-the-envelope" lede="Answers validate as you type. Accepts 83k, 111, 600, 4920, 100k.">
        <ExerciseCard exercise={estimate} />
      </Section>
      <Section title="Defend your answer" lede="Write your answer first, then score yourself against the rubric.">
        {drills.map((d) => (
          <ExerciseCard key={d.id} exercise={d} />
        ))}
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------

function BlogsTab() {
  return (
    <Section title="Verified reading room" lede={`URLs were loaded on ${READING_VERIFIED_ON}; caveats are noted per link.`}>
      <ol className="space-y-3">
        {readings.map((r, i) => (
          <ReadingCard key={r.url} reading={r} index={i + 1} />
        ))}
      </ol>
      <p className="text-[11px] leading-relaxed text-zinc-500">{rejectedSources}</p>
    </Section>
  );
}

function ReadingCard({ reading, index }: { reading: Reading; index: number }) {
  return (
    <li className="list-none rounded-lg border border-zinc-800 bg-zinc-900/40 p-4">
      <div className="flex items-start gap-3">
        <span className="font-mono text-xs leading-5 tabular-nums text-zinc-600">{index}</span>
        <div className="min-w-0 flex-1">
          <a
            href={reading.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-sky-300 hover:text-sky-200"
          >
            {reading.title}
            <ExternalLink className="size-3.5 opacity-70" />
          </a>
          <p className="text-[11px] text-zinc-500">{reading.source}</p>
          <p className="mt-0.5 font-mono text-[10px] break-all text-zinc-600">{reading.url}</p>
          {reading.extra && (
            <a
              href={reading.extra.url}
              target="_blank"
              rel="noreferrer"
              className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-sky-300 hover:text-sky-200"
            >
              {reading.extra.label}
              <ExternalLink className="size-3.5 opacity-70" />
            </a>
          )}
          <p className="mt-2 text-xs leading-relaxed text-zinc-300">
            <span className="text-zinc-500">Takeaway: </span>
            {reading.takeaway}
          </p>
          {reading.note && <p className="mt-1 text-[11px] leading-relaxed text-amber-300/80">{reading.note}</p>}
        </div>
      </div>
    </li>
  );
}
