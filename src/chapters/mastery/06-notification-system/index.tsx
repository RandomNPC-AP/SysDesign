import { ExternalLink } from 'lucide-react';
import { DesignDocCritique, ExerciseCard, TradeoffMatrix } from '@/components/lab';
import { Prose, Section } from '@/components/ui/Section';
import { Tabs } from '@/components/ui/Tabs';
import { Simulator } from './Simulator';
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

const NAIVE = [
  {
    claim: '“One queue, one worker pool.”',
    why: 'A 4M-user blast enqueued in 5 seconds sits in front of every OTP. At 10k accepted/s the OTP at the back waits ~400 s, past its 60 s TTL. Users retry login, producing more OTPs into the same queue.',
  },
  {
    claim: '“Add a priority field.”',
    why: 'A priority attribute on messages in one queue does nothing: workers receive the oldest batch, and sorting a batch of 10 cannot jump a 4M backlog. Priority needs separate queues (lanes) or a broker with real priority.',
  },
  {
    claim: '“Separate lanes, done.”',
    why: 'Both lanes call the same FCM project / APNs certificate / Twilio account. The marketing lane saturates the provider quota, the provider returns 429 to whoever calls next, and OTPs fail without any queue backlog. The fix is a per-provider token bucket with a reserved share for transactional traffic, or separate credentials/projects (Netflix RENO segments queues and processing clusters by priority).',
  },
  {
    claim: '“Retry on 429.”',
    why: 'Immediate retries spend worker time and turn a 40% reject rate into 2.5 attempts per delivered message; with immediate retries and 5 attempts, a 75% reject rate fails 24% of OTPs. Retries on a shared quota steal from the lane you care about.',
  },
  {
    claim: '“Dedup with the message ID.”',
    why: 'If the ID is a UUID minted at enqueue, a producer retry or a marketer pressing “send” twice creates a new ID, and dedup never matches. The key must be derived from the business event: hash(user_id, event_id or campaign_id, channel, template_version).',
  },
  {
    claim: '“Mark as sent after the provider returns 200.”',
    why: 'A crash between provider accept and the dedup-mark write duplicates the send on redelivery, whatever dedup you have; you cannot commit atomically with APNs. And if the retry chain (backoff + Retry-After) is longer than the queue’s visibility timeout, a second copy starts while the first is still running; both pass the dedup check (AWS calls this the fork-bomb). Heartbeats that extend the lease are the fix.',
  },
  {
    claim: '“Delivered means seen.”',
    why: 'APNs/FCM “accepted” means queued at the provider; APNs keeps only the latest notification per device while it is offline (unverified); FCM collapsible messages are throttled to a burst of 20 per device with 1 refill every 3 minutes (verified Dec 2026). The funnel’s “delivered” count is a provider claim, deduplicated from at-least-once webhooks.',
  },
  {
    claim: '“Quiet hours: send at 08:00.”',
    why: 'Deferring everything to 08:00 local creates a scheduled blast per time zone, and the last users in the line receive a “good morning” at 08:42. Spread the release and attach a staleness TTL (Netflix RENO drops events older than a configured threshold).',
  },
];

const TRADEOFFS = [
  {
    title: 'Isolation: where does priority actually live?',
    mid: '“A high-priority queue for OTP.”',
    signal:
      'Priority must exist at every shared resource on the path: queue, worker pool, provider quota (token bucket with transactional reservation, or separate provider projects/sender IDs), and the provider’s own priority (APNs apns-priority 10 vs 5, unverified). Sizes the reservation from peak OTP rate, not average, and names a fallback channel (SMS after N seconds without a delivery receipt) with its cost and duplicate risk.',
  },
  {
    title: 'Throughput vs freshness for broadcasts',
    mid: '“Scale workers.”',
    signal:
      'The provider quota bounds broadcast duration (N ÷ (Q − reserve)), so compute it, then choose: raise quota ahead of time (FCM allows +25% via console under conditions; larger needs a request), stagger by segment/time zone, collapse/replace per device, and drop past a staleness TTL. Knows Duolingo needed ~80× its normal per-second limit for 4M pushes in 5 s and redesigned the pipeline (batching 500 iOS / 250 Android per call) to get it.',
  },
  {
    title: 'Dedup vs loss across at-least-once hops',
    mid: '“Kafka/SQS exactly-once.”',
    signal:
      'Lists the hops (producer → API → queue → worker → provider → device; provider → webhook → funnel), derives an idempotency key from the event, chooses mark-after-send (rare duplicates, no loss) for promos and an atomic claim with lease for OTPs, states the irreducible duplicate floor (crash after provider accept), sizes the dedup window from the longest redelivery gap, and dedups the funnel separately by (notification_id, event_type).',
  },
];

function CoreTab() {
  return (
    <>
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

      <Section title="Why naive solutions fail at scale">
        <details className="group rounded-lg border border-zinc-800 bg-zinc-900/40">
          <summary className="cursor-pointer px-3 py-2 text-xs text-zinc-300 select-none hover:text-zinc-100">
            Eight naive designs and why each fails
          </summary>
          <ol className="space-y-2 border-t border-zinc-800 p-3">
            {NAIVE.map((n, i) => (
              <li key={n.claim} className="flex gap-3 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2 text-sm">
                <span className="font-mono text-xs leading-5 text-zinc-600">{i + 1}</span>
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
        <span className="font-mono text-xs leading-5 text-zinc-600">{index}</span>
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
              <ExternalLink className="size-3 opacity-70" />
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
