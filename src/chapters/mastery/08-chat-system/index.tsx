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
  notCited,
  options,
  readings,
  saasNote,
  supplementaryReadings,
  vendorDocs,
  type Reading,
} from './data';

const CHAPTER_ID = 'mastery-08-chat-system';

export default function ChatSystemChapter() {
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

const NEEDS = [
  {
    need: 'Survive a gateway deploy',
    naive: 'Restart pods; clients reconnect immediately and re-boot',
    breaks:
      'All sockets of a pod (or a 25% batch) arrive at auth and bootstrap in the same second; timeouts waste capacity, retries keep load above capacity (metastable)',
    works:
      'Server-paced drain over a window, resume tokens so a reconnect is a cheap delta, client backoff with full jitter, admission semaphore, LB slow-start',
  },
  {
    need: 'Per-channel order',
    naive: 'Sort by server timestamp or message id',
    breaks: 'Ids from different writers are not commit order (M07); two gateways stamp concurrently',
    works: 'One owner per channel (consistent hash / partition leader) assigns a gapless seq; clients dedupe by client_msg_id',
  },
  {
    need: 'Every device gets every message',
    naive: 'Mark delivered when the gateway writes to a socket; delete from an inbox',
    breaks: 'A socket write is not a client receipt; the second device and the crashed gateway lose messages',
    works: 'Per-device cursor last_seq per channel, client ack of seq, server keeps the log; receipts are watermarks',
  },
  {
    need: 'Presence',
    naive: 'Push every change to every member of every channel',
    breaks: 'O(N²) at reconnect; one #all-company channel dominates all traffic',
    works: 'Subscribe only to users on screen, debounce/grace period, presence off or lazy above a size threshold',
  },
  {
    need: 'Elastic fleet',
    naive: 'Autoscale gateways on CPU behind a least-connections LB',
    breaks: 'Existing sockets never move to new nodes; least-conn sends the whole reconnect herd to the empty node',
    works: 'Scale on connections and handshake rate, randomized max connection lifetime, round-robin + per-node admission cap',
  },
];

const LENSES = [
  {
    lens: 'FAANG',
    text: 'Millions of WebSockets per gateway fleet; a deploy or zone loss that drops them turns into a reconnect storm against auth, bootstrap and presence, and the system can stay down after the trigger is gone.',
  },
  {
    lens: 'Data / Infra',
    text: 'The message store is an append-only, per-channel log range-read by (channel_id, seq) (a preview of LSM in M13); retention, search indexing and catch-up sync all hang off it.',
  },
  {
    lens: 'SaaS',
    text: 'A Slack-like B2B app should start on managed pub/sub (Azure Web PubSub, API Gateway WebSockets, AppSync, Ably/Pusher) and own only storage, ordering and permissions.',
  },
];

const NAIVE = [
  {
    claim: '“Clients just reconnect.”',
    why: 'A reconnect is not one request. On Slack’s stack it is a token fetch from the web app, a connection through Envoy to a gateway, a channel-list fetch and asynchronous subscriptions to channel servers (verified, Slack 2023). Multiply by the 500k sockets in a 25% deploy batch and the bootstrap tier, not the gateway, is what falls over.',
  },
  {
    claim: '“Reconnect storms end when the trigger ends.”',
    why: 'Discord’s guild-registry calls timed out, stayed queued and were retried until the VM ran out of memory, causing cascading outages; the fix was a semaphore that skips the call when too many are in flight (verified, Discord 2017). Offered load from retries can stay above capacity indefinitely: a metastable failure (theory in M23).',
  },
  {
    claim: '“The load balancer spreads connections.”',
    why: 'It spreads new connections. A gateway added at 09:00 holds nothing until clients reconnect; long-lived sockets on the old nodes stay put for hours. Least-connections then sends every new socket, including the next reconnect herd, to the empty node.',
  },
  {
    claim: '“Delivered means written to the socket.”',
    why: 'The kernel accepted bytes; the phone may be in a tunnel. Uber’s RAMEN acks by sequence number from the client and resends from the first unacked seq on reconnect (verified, Uber 2020).',
  },
  {
    claim: '“Presence is cheap metadata.”',
    why: 'Discord’s large guilds (30,000 concurrent users) made publishing one event take 900 ms–2.1 s and forced them to turn features off by hand (verified, Discord 2017). Slack only shows presence for users visible on screen (verified, Slack 2023).',
  },
  {
    claim: '“One table, partition by channel.”',
    why: 'Correct for reads, but unbounded for busy channels (bucket by time; Discord’s “trillions of messages” post covers it, see B2) and every message also feeds search, retention and compliance export: the log is the source, everything else is derived.',
  },
];

const TRADEOFFS = [
  {
    title: 'Connection state on the gateway vs off it',
    mid: '“Gateways are stateless behind a load balancer.”',
    signal:
      'A gateway is stateful by nature (socket, subscriptions); the choice is whether session state (subscriptions, last delivered seq) is recoverable elsewhere. A resume token + external session store makes a reconnect a delta fetch (cheap), at the cost of a store on the hot path; keeping it only in gateway memory makes every gateway loss a full re-bootstrap. Prices the reconnect in calls per client and sizes auth/bootstrap for a zone loss, not for steady state.',
  },
  {
    title: 'Delivery semantics: push-and-forget vs cursor-based sync',
    mid: '“Queue messages per user until delivered.”',
    signal:
      'The per-channel log is the single source; push is a latency optimisation; correctness comes from each device’s cursor (last_seq per channel), at-least-once push with client dedup by seq, and gap detection (seq jumps trigger a fetch). Read receipts and unread counts are watermarks (last_read_seq), not per-message rows. Offline devices get an M06 push, then sync on open.',
  },
  {
    title: 'Presence fidelity vs cost',
    mid: '“Broadcast status to everyone in the channel via pub/sub.”',
    signal:
      'Computes N² for the largest channel, then degrades by size: exact for 1:1 and small groups, subscribe-only-to-visible members for large ones, counts or nothing above a threshold; debounces flaps with a grace period so a reconnect inside it emits nothing; treats typing indicators as droppable ephemeral events never stored.',
  },
];

function CoreTab() {
  return (
    <>
      <Section title="The mental model">
        <Prose>
          <p>
            A chat system is <strong>a stateful connection fleet in front of an ordered, per-channel log</strong>. Every
            online user holds one long-lived connection (WebSocket, SSE or MQTT) on a gateway; every message is appended to
            its channel’s log with a sequence number and pushed to the gateways holding that channel’s online members; every
            offline device later pulls the log from its cursor. Three things are hard, and none of them is “store the
            messages”: <strong>(1) connections are state</strong>: a gateway holds 50–500k sockets, and killing it
            disconnects all of them at once, each reconnect costing a TLS handshake, a token check, a bootstrap and two
            presence events; <strong>(2) order and completeness are per channel and per device</strong>: members must see one
            order per channel, and each device must get every message exactly once from its own cursor;{' '}
            <strong>(3) presence is an N² broadcast</strong>: one status change in a channel of N online members is N
            deliveries; N members reconnecting is N².
          </p>
        </Prose>
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Need</th>
                <th className="px-3 py-2 font-medium">Naive design</th>
                <th className="px-3 py-2 font-medium">Why it breaks at scale</th>
                <th className="px-3 py-2 font-medium">What works</th>
              </tr>
            </thead>
            <tbody>
              {NEEDS.map((r) => (
                <tr key={r.need} className="border-b border-zinc-800/60 align-top last:border-0">
                  <td className="px-3 py-2 font-medium text-zinc-100">{r.need}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.naive}</td>
                  <td className="px-3 py-2 text-zinc-400">{r.breaks}</td>
                  <td className="px-3 py-2 text-emerald-300/90">{r.works}</td>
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
          Scope: a message has a Snowflake/UUIDv7 id for uniqueness and a per-channel seq for order and cursors (ids and
          clocks are M07). The reconnect storm is a connection-admission problem; the generic cache herd is M03. There is no
          per-recipient timeline: fan-out is to online connections only (M04). Offline push is M06; consumer lag and
          retention are M05; shedding and metastability theory are M23.
        </p>
      </Section>

      <Section title="Why naive solutions fail at scale">
        <details className="group rounded-lg border border-zinc-800 bg-zinc-900/40">
          <summary className="cursor-pointer px-3 py-2 text-xs text-zinc-300 select-none hover:text-zinc-100">
            Six naive designs and why each fails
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
        title="Break it: Gateway Fleet Lab"
        lede="Start with a preset, then change one control: the reconnect policy, drain vs hard kill, resume on or off, the presence mode. Click a gateway group to kill one pod."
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
        title="The real-time connection layer"
        lede="Filter by provider or category (Managed connections / Self-hosted gateway / Client sync DB), sort by ops ease, expand rows for the quirks."
      >
        <TradeoffMatrix criteria={criteria} options={options} footnote={matrixFootnote} />
        <p className="rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-xs leading-relaxed text-zinc-400">
          {saasNote}
        </p>
      </Section>

      <Section title="AI-systems angle" lede="Where connections, cursors and fan-out reappear in AI/LLM infrastructure.">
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
      title="Review RFC-412"
      lede="A realtime gateway rewrite headed for approval. Find the four sentences a Staff reviewer would block it on; the consistent-hashing, seq and cursor sentences are correct."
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
      <Section title="Back-of-the-envelope" lede="Answers validate as you type. Accepts 143, 333k, 556k, 1.8, 7.">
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
    <>
      <Section title="Verified reading room" lede={`URLs were loaded on ${READING_VERIFIED_ON}; caveats are noted per link.`}>
        <ol className="space-y-3">
          {readings.map((r, i) => (
            <ReadingCard key={r.url} reading={r} index={i + 1} />
          ))}
        </ol>
      </Section>
      <Section title="Supplementary">
        <ul className="space-y-3">
          {supplementaryReadings.map((r) => (
            <ReadingCard key={r.url} reading={r} />
          ))}
        </ul>
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
          <p className="font-medium text-zinc-100">Vendor docs read for the matrix</p>
          <ul className="mt-1 space-y-1">
            {vendorDocs.map((d) => (
              <li key={d.url}>
                <a
                  href={d.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-sky-300 hover:text-sky-200"
                >
                  {d.label}
                  <ExternalLink className="size-3 opacity-70" />
                </a>
              </li>
            ))}
          </ul>
        </div>
        <p className="text-[11px] leading-relaxed text-zinc-500">{notCited}</p>
      </Section>
    </>
  );
}

function ReadingCard({ reading, index }: { reading: Reading; index?: number }) {
  return (
    <li className="list-none rounded-lg border border-zinc-800 bg-zinc-900/40 p-4">
      <div className="flex items-start gap-3">
        {index !== undefined && <span className="font-mono text-xs leading-5 text-zinc-600">{index}</span>}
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
