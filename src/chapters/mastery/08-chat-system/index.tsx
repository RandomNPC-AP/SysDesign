import { useState } from 'react';
import {
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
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
// CoreTab data

const WHY_CARDS = [
  {
    title: 'The wall',
    tone: 'text-rose-300',
    icon: ShieldAlert,
    body: 'Persistent WebSockets turn stateless servers stateful: killing one gateway drops 50k–500k sockets simultaneously, triggering a metastable reconnect storm against auth and bootstrap while global presence broadcasts explode as O(N²) in large channels.',
  },
  {
    title: 'The fix',
    tone: 'text-emerald-300',
    icon: Wrench,
    body: 'Drain gateways gently over a paced window, keep reconnects cheap with resume-token delta sync and full-jitter backoff, assign gapless per-channel sequence numbers from one channel owner, and scope presence to visible users or cut it off above a size threshold.',
  },
  {
    title: 'When not to use it',
    tone: 'text-amber-300',
    icon: Ban,
    body: 'Early-stage or B2B SaaS chat under a few hundred thousand concurrents—use managed pub/sub (Ably, Pusher, AWS AppSync Events, Azure Web PubSub) so your team owns only message storage, ordering, and permissions.',
  },
];

const MESSAGE_STEPS = [
  {
    step: '01',
    title: 'Send with client_msg_id=m9',
    body: 'Alice posts into chan_12 over her open WebSocket carrying client_msg_id=m9. Her gateway hashes chan_12 and forwards the write to the single channel server owning chan_12.',
  },
  {
    step: '02',
    title: 'Dedupe, assign seq=409 & persist',
    body: 'The chan_12 owner checks (chan_12, m9) so network retries never duplicate the post, mints the next monotonic seq=409, and appends (chan_12, 409) to the durable message log.',
  },
  {
    step: '03',
    title: 'Push to online gateways',
    body: 'The channel owner fans out {chan_12, seq=409} to every gateway currently holding an online member of chan_12; offline devices receive a wake-up push via M06 instead.',
  },
  {
    step: '04',
    title: 'Ack per-device watermark cursor',
    body: 'Bob’s phone and laptop each save seq=409 locally and advance their own watermark cursor (last_seq=409). If a device sees seq=411 after 409, it range-fetches 410 from the log.',
  },
];

type MechanicCategory = 'All' | 'Gateways & Reconnects' | 'Load Balancing' | 'Presence' | 'Ordering & Sync';

interface MechanicCard {
  id: string;
  category: Exclude<MechanicCategory, 'All'>;
  title: string;
  tagline: string;
  definition: string;
  example: string;
  catchAtScale: string;
}

const MECHANIC_CATEGORIES: MechanicCategory[] = [
  'All',
  'Gateways & Reconnects',
  'Load Balancing',
  'Presence',
  'Ordering & Sync',
];

const MECHANICS: MechanicCard[] = [
  {
    id: 'stateful-gateways',
    category: 'Gateways & Reconnects',
    title: 'Stateful gateway fleets & connection admission capacity',
    tagline: 'Sockets are memory and file-descriptor state, and reconnects are bounded by the tightest stage.',
    definition:
      'Unlike stateless HTTP workers, a chat gateway holds 50k–500k live TCP/TLS sockets in RAM (~20 KB per TLS socket plus subscription tables). How fast dropped clients can rejoin is capped by admission capacity A_eff = min(target pods × H, auth capacity A, bootstrap capacity ÷ costPer).',
    example:
      'Suppose 40 gateway pods each handle H = 2,000 TLS handshakes/s (80k/s fleet-wide), auth handles 20k token checks/s, and full bootstrap handles 10k/s. Even with 80k/s of gateway handshake room, A_eff is capped at 10k/s by bootstrap—and if 10 pods die in a zone loss, surviving pods must still stay below their per-pod Kmax socket ceiling (N+1 sizing).',
    catchAtScale:
      'Teams size gateways on steady-state CPU and average connections. Under a zone loss or rolling deploy, the binding ceilings are per-pod socket limits (Kmax), file descriptors, RAM, and connect-path admission—clients beyond live pods × Kmax are permanently refused and retry forever.',
  },
  {
    id: 'reconnect-storms',
    category: 'Gateways & Reconnects',
    title: 'Reconnect storms & overload waste (full bootstrap vs. resume-token delta)',
    tagline: 'Why timed-out reconnects burn capacity without connecting anyone—and how resume tokens cut cost ~10–20×.',
    definition:
      'A reconnect is not one cheap packet: without session recovery, every client runs a TLS handshake, token check, channel-list load, unread-count query, and presence snapshot (full bootstrap). When offered load exceeds A_eff (ρ > 1), requests time out after doing partial work, cutting useful goodput by u = 1 / (1 + κ(ρ − 1)) so retries sustain the outage even after the trigger ends (metastability, M23; distinct from cache stampedes in M03).',
    example:
      'Dropping 500k sockets onto a 10k/s bootstrap tier creates ρ = 50 in second 0; retries keep ρ > 1 past 15 minutes. Adding a resume token {session_id, last_seq} backed by an external session store lets 95% of clients fetch only missed deltas at 5% of full-boot cost—effective costPer drops from 1.0 to 0.0975, lifting bootstrap admission from 10k/s to ~102k/s.',
    catchAtScale:
      'If the resume store lives only inside gateway RAM or in a single zone, a pod restart or zone outage turns every resume into a cache miss and sends 100% of clients straight back into the full-bootstrap cliff.',
  },
  {
    id: 'drain-and-jitter',
    category: 'Gateways & Reconnects',
    title: 'Hard-kill vs. server-paced draining & full-jitter backoff',
    tagline: 'Spread planned disconnects from the server; spread unplanned crash retries with random jitter.',
    definition:
      'A hard-kill deploy exits immediately on SIGTERM, severing every socket in the same second; a fixed client retry delay (e.g. 2 s) merely shifts the same synchronized wall two seconds later. Server-paced draining stops accepting new sockets and sends staggered "reconnect" frames over 60–120 s; full-jitter exponential backoff spreads unplanned crash retries randomly across [0, cap].',
    example:
      'A 25% deploy batch of 500k sockets drained evenly over T_d = 60 s produces a flat 8.3k/s stream—comfortably below a 20k/s auth ceiling. If one pod crashes unexpectedly (50k sockets), a 10 s full-jitter window spreads arrivals to ~5k/s instead of a 50k/s spike.',
    catchAtScale:
      'Small batches (2–5%) plus 60–120 s drains make rolling deploys slow (50 waves × ~2.5 min ≈ 2 hours across 150 pods). Accept slower rollouts or run blue/green gateway fleets with paced server-side migration—and always keep terminationGracePeriodSeconds longer than the drain window.',
  },
  {
    id: 'leastconn-and-maxlife',
    category: 'Load Balancing',
    title: 'Least-connections herd funnelling & randomized max connection lifetime',
    tagline: 'L4 load balancers only place new sockets—so empty fresh pods attract the entire next herd.',
    definition:
      'Adding gateway pods on CPU autoscaling moves zero existing sockets because WebSockets stay pinned to their original pod for hours. Under least-connections, the L4 load balancer sees fresh pods at 0 connections and funnels 100% of new sockets—and the next reconnect herd—onto that tiny slice of pods, shrinking handshake capacity to freshPods × H.',
    example:
      'Scale 40 pods to 60 (+50%) when sockets live 8 hours on average: under round-robin, old pods stay hot for ~13 hours. Set a randomized max connection lifetime (e.g. 30 min ± jitter) so gateways gracefully rotate old sockets onto new pods within ~1 hour, while round-robin + per-pod admission caps prevent any fresh pod from taking a full herd.',
    catchAtScale:
      'Never use a fixed (non-randomized) max connection lifetime: if clients connected together after an incident, a uniform 2-hour cap (like AWS API Gateway’s hard 2 h ceiling) recreates a synchronized reconnect wave every two hours.',
  },
  {
    id: 'presence-fanout',
    category: 'Presence',
    title: 'Presence O(N²) fan-out (n²·p·φ) vs. visible-only / threshold cutoff + grace periods',
    tagline: 'Broadcasting green dots in one mega-channel can dwarf actual chat message traffic.',
    definition:
      'In a channel of N members with online fraction φ, one user changing status fans out to N·φ online viewers. Across all N members changing status p times/hour, steady traffic scales quadratically as N²·p·φ—and a reconnect wave emits two events (offline + online) per flapping member unless damped by an offline grace period.',
    example:
      'In a 40,000-member #all-company channel with φ = 30% online (12,000 viewers) and p = 6 changes/hour, steady broadcast traffic is ~800k deliveries/s, and a 25% deploy (10k flapping members) fires 2 × 10k × 12k = 240M deliveries. Switching to visible-only subscriptions (Slack’s model, V ≤ 50 on screen) caps each event at 50 deliveries; a 30–60 s offline grace period suppresses reconnect flaps completely.',
    catchAtScale:
      'Typing indicators fire multiple times per message and hit the exact same O(N²) cliff. Treat presence and typing as droppable ephemeral metadata, disable broadcast above ~1,000 members (show lazy counts on view), and derive online state from gateway socket liveness—never from heartbeat writes to a database.',
  },
  {
    id: 'channel-seq-dedup',
    category: 'Ordering & Sync',
    title: 'Per-channel seq + client_msg_id dedup',
    tagline: 'Global IDs give uniqueness (M07), but only a single channel owner gives gapless commit order.',
    definition:
      'Snowflake or UUIDv7 IDs generated across different gateways can invert under clock skew (M07), so they cannot define chat order or detect missed messages. Instead, one channel server per channel (routed via consistent hashing) deduplicates retries with a client-generated client_msg_id and mints a gapless monotonic seq (408, 409, 410) at append time.',
    example:
      'Alice’s phone loses LTE right after sending {chan_12, client_msg_id=m9} and retries 3 seconds later. The chan_12 owner checks its unique key (chan_12, m9), sees it already committed as seq=409, and returns seq=409 instead of appending a duplicate at seq=410.',
    catchAtScale:
      'When a channel server dies and ownership moves to a replacement, the old owner must be fenced (M15) so two servers never mint conflicting seq=410 messages. Ordering is guaranteed strictly within one channel—never across unrelated channels.',
  },
  {
    id: 'cursors-watermarks-sync',
    category: 'Ordering & Sync',
    title: 'Multi-device cursors, watermark receipts & offline snapshot+delta sync',
    tagline: 'The durable log is truth; live push is only a latency shortcut.',
    definition:
      'Never delete a message when a gateway’s socket write() returns—the kernel buffered bytes, not the phone. Keep the append-only per-channel log as truth, track an independent last_seq cursor per device, and store delivery/read receipts as compact watermarks (delivered_seq, last_read_seq) per (user, channel) rather than one row per message.',
    example:
      'Bob reads chan_12 on his laptop up to seq=409: the server advances Bob’s watermark last_read_seq=409 (unread count = latest_seq − 409 = 0) and pushes a tiny sync event to clear his phone’s badge. If Bob’s tablet stays offline for 10 days (past the fast delta buffer), it downloads a compact snapshot (latest N messages per active channel + unread counts) before resuming delta sync.',
    catchAtScale:
      'Storing one read-receipt row per (message, reader) creates O(messages × members) database writes in large channels, and deleting from a single per-user inbox after one device connects leaves every other device with permanent gaps.',
  },
];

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
    why: 'A reconnect is never a single lightweight packet. On Slack’s stack, every cold reconnect triggers a token fetch from the web app, a new TLS WebSocket through Envoy to a gateway, a full channel-list bootstrap, and asynchronous channel-server subscriptions (verified, Slack 2023). Multiply that work by 500k dropped sockets in a 25% rolling deploy and the backend auth/bootstrap tier—not the gateways—collapses first.',
  },
  {
    claim: '“Reconnect storms end when the trigger ends.”',
    why: 'Once offered load crosses admission capacity, requests time out after still burning CPU and database work. Retrying clients then pile on top of new arrivals so load stays above capacity long after the deploy finishes—a metastable failure (theory in M23). At Discord, timed-out guild-registry calls stayed queued and retried until VMs ran out of memory; an admission semaphore that sheds excess in-flight calls broke the loop (verified, Discord 2017).',
  },
  {
    claim: '“The load balancer spreads connections.”',
    why: 'An L4 load balancer only routes newly opened sockets. A pod scaled out at 09:00 sits nearly empty while existing 8-hour WebSockets remain glued to older hot pods. Worse, least-connections routing sees the fresh empty pods and funnels 100% of the next reconnect herd straight into them, slashing effective handshake capacity.',
  },
  {
    claim: '“Delivered means written to the socket.”',
    why: 'A successful kernel write() only confirms bytes entered the server’s local TCP send buffer; the recipient’s phone may have just entered a subway tunnel or the gateway may crash before flush. Uber’s RAMEN waits for an explicit client acknowledgement of the sequence number and replays from the first unacked seq on reconnect (verified, Uber 2020).',
  },
  {
    claim: '“Presence is cheap metadata.”',
    why: 'Broadcast presence scales as O(N²) in large channels because every member’s flap fans out to every online member. In Discord’s 30,000-member guilds, publishing a single presence event took 900 ms–2.1 s until they throttled fan-out by hand (verified, Discord 2017). Slack sidesteps the curve by subscribing clients only to users currently visible on screen (verified, Slack 2023).',
  },
  {
    claim: '“One table, partition by channel.”',
    why: 'Partitioning by channel_id makes range reads by seq fast, but a high-traffic channel grows an unbounded partition forever—production stores bucket partitions by (channel_id, time_bucket) (see Discord’s storage story referenced in B2). Treat the per-channel log as the single source of truth; search indexes, retention policies, and compliance exports should read from it asynchronously.',
  },
];

const TRADEOFFS = [
  {
    title: 'Connection state on the gateway vs off it',
    mid: '“Gateways are stateless behind a load balancer.”',
    signal:
      'Every gateway is inherently stateful because it owns live TCP sockets and in-memory channel subscriptions; the real architectural choice is whether session metadata (subscriptions, last delivered seq) is recoverable outside the pod. Pairing resume tokens with a multi-zone session store turns reconnects into cheap cursor deltas (~10–20× lighter than full boots) at the cost of a hot-path cache; keeping session state only in gateway RAM turns every restart into a full re-bootstrap. Senior/Staff designs price the exact calls per reconnect and size auth/bootstrap for a full zone loss, not steady state.',
  },
  {
    title: 'Delivery semantics: push-and-forget vs cursor-based sync',
    mid: '“Queue messages per user until delivered.”',
    signal:
      'Make the append-only per-channel log the sole source of truth and treat WebSocket push purely as a low-latency hint. Correctness comes from each device persisting its own last_seq cursor per channel, deduplicating at-least-once pushes by seq, and range-fetching the log whenever seq jumps leave a gap. Delivery and read receipts live as compact watermarks (delivered_seq, last_read_seq) per user/device—never per-message rows—while offline devices receive an M06 push and sync from their cursor on open.',
  },
  {
    title: 'Presence fidelity vs cost',
    mid: '“Broadcast status to everyone in the channel via pub/sub.”',
    signal:
      'Calculate N²·p·φ for the largest channel upfront, then degrade gracefully by channel size: exact live dots for 1:1 and small groups, visible-only subscriptions (≤ 50–200 users on screen) for mid-to-large rooms, and lazy online counts or off above a hard threshold. Pair that with a 30–60 s offline grace period so brief reconnect flaps emit zero events, and treat typing indicators as droppable ephemeral frames that never hit storage.',
  },
];

function MechanicsSection() {
  const [category, setCategory] = useState<MechanicCategory>('All');
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({
    'stateful-gateways': true,
    'reconnect-storms': true,
  });

  const visible = category === 'All' ? MECHANICS : MECHANICS.filter((m) => m.category === category);
  const allExpanded = visible.every((m) => openIds[m.id]);

  const toggleOne = (id: string) => setOpenIds((prev) => ({ ...prev, [id]: !prev[id] }));
  const toggleAll = () => {
    const next = !allExpanded;
    setOpenIds((prev) => {
      const copy = { ...prev };
      for (const m of visible) copy[m.id] = next;
      return copy;
    });
  };

  return (
    <Section
      title="How the mechanics work"
      lede="Plain-English walkthroughs of every chat-tier mechanism—with concrete numbers—before we break them in the simulator."
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {MECHANIC_CATEGORIES.map((cat) => {
            const active = category === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                aria-pressed={active}
                className={cn(
                  'rounded-md border px-2.5 py-1 text-xs transition-colors',
                  active
                    ? 'border-sky-500/60 bg-sky-500/10 text-sky-300'
                    : 'border-zinc-800 bg-zinc-900/40 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200',
                )}
              >
                {cat}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={toggleAll}
          className="text-xs text-zinc-400 hover:text-zinc-200"
        >
          {allExpanded ? 'Collapse visible' : 'Expand visible'}
        </button>
      </div>

      <div className="space-y-2">
        {visible.map((m) => {
          const isOpen = !!openIds[m.id];
          return (
            <div key={m.id} className="rounded-lg border border-zinc-800 bg-zinc-900/40">
              <button
                type="button"
                onClick={() => toggleOne(m.id)}
                aria-expanded={isOpen}
                className="flex w-full items-start justify-between gap-3 px-3.5 py-2.5 text-left"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-zinc-100">{m.title}</span>
                    <span className="rounded border border-zinc-800 bg-zinc-950/60 px-1.5 py-0.5 text-[10px] text-zinc-400">
                      {m.category}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-zinc-400">{m.tagline}</p>
                </div>
                {isOpen ? (
                  <ChevronDown className="mt-0.5 size-3.5 shrink-0 text-zinc-500" />
                ) : (
                  <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-zinc-500" />
                )}
              </button>

              {isOpen && (
                <div className="grid gap-3 border-t border-zinc-800 px-3.5 py-3 text-xs md:grid-cols-3">
                  <div>
                    <p className="font-medium text-zinc-200">Plain-English definition</p>
                    <p className="mt-1 leading-relaxed text-zinc-300">{m.definition}</p>
                  </div>
                  <div>
                    <p className="font-medium text-sky-300">How it works (concrete example)</p>
                    <p className="mt-1 leading-relaxed text-zinc-300">{m.example}</p>
                  </div>
                  <div>
                    <p className="font-medium text-amber-300">The catch at scale</p>
                    <p className="mt-1 leading-relaxed text-zinc-300">{m.catchAtScale}</p>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Section>
  );
}

function CoreTab() {
  return (
    <>
      <Section title="Why this exists">
        <div className="grid gap-3 md:grid-cols-3">
          {WHY_CARDS.map((card) => {
            const Icon = card.icon;
            return (
              <div key={card.title} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
                <p className={cn('flex items-center gap-1.5 font-medium', card.tone)}>
                  <Icon className="size-3.5" />
                  {card.title}
                </p>
                <p className="mt-1.5 leading-relaxed text-zinc-300">{card.body}</p>
              </div>
            );
          })}
        </div>
      </Section>

      <Section
        title="Follow one message"
        lede="Trace one chat send (client_msg_id=m9 in chan_12) from sender socket to durable log and multi-device watermarks."
      >
        <ol className="grid gap-2 md:grid-cols-4">
          {MESSAGE_STEPS.map((s) => (
            <li key={s.step} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
              <div className="flex items-center gap-2">
                <span className="rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-sky-300">
                  {s.step}
                </span>
                <span className="font-medium text-zinc-100">{s.title}</span>
              </div>
              <p className="mt-1.5 leading-relaxed text-zinc-400">{s.body}</p>
            </li>
          ))}
        </ol>
      </Section>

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

      <MechanicsSection />

      <Section title="Why naive solutions fail at scale">
        <details className="group rounded-lg border border-zinc-800 bg-zinc-900/40">
          <summary className="cursor-pointer px-3 py-2 text-xs text-zinc-300 select-none hover:text-zinc-100">
            Six naive designs and why each fails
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
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 px-3.5 py-2.5 text-xs">
          <p className="flex items-center gap-1.5 font-medium text-zinc-100">
            <CheckCircle2 className="size-3.5 text-emerald-400" /> Rule of thumb
          </p>
          <ul className="mt-1.5 list-disc space-y-1 pl-4 leading-relaxed text-zinc-300">
            <li>
              <strong className="text-zinc-100">Start on managed realtime for small teams:</strong> below a few hundred
              thousand concurrents, use managed pub/sub (Ably, Pusher, AWS AppSync Events, Azure Web PubSub) and own only
              message storage, ordering, and permissions.
            </li>
            <li>
              <strong className="text-zinc-100">Ship the reconnect trio before scaling gateways:</strong> never run
              self-hosted stateful pods without server-paced draining, full-jitter backoff, and{' '}
              <HintTerm hint="Compact token carrying session_id and last_seq per channel so reconnecting clients fetch only missed deltas (~10–20× cheaper than a full bootstrap).">
                resume tokens
              </HintTerm>{' '}
              (plus round-robin to avoid a{' '}
              <HintTerm hint="When least-connections routing sends 100% of new sockets and reconnect herds onto the handful of empty fresh pods, starving handshake capacity.">
                least-connections funnel
              </HintTerm>
              ) or deploys will trigger a{' '}
              <HintTerm hint="A synchronized wave of dropped WebSockets hammering TLS handshakes, auth, and bootstrap faster than admission capacity, trapping the system in retry overload.">
                reconnect storm
              </HintTerm>
              .
            </li>
            <li>
              <strong className="text-zinc-100">Turn off global presence broadcast early:</strong> above ~500–1,000 channel
              members, drop full broadcast for visible-only subscriptions or lazy counts and add a{' '}
              <span className="font-mono tabular-nums text-zinc-200">30–60 s</span> offline grace period.
            </li>
          </ul>
        </div>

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
      lede={
        <>
          A realtime gateway rewrite headed for approval. Find the four sentences a Staff reviewer would block it on (watch
          for a{' '}
          <HintTerm hint="A synchronized wave of dropped WebSockets hammering TLS handshakes, auth, and bootstrap faster than admission capacity, trapping the system in retry overload.">
            reconnect storm
          </HintTerm>
          , O(N²) presence, missing{' '}
          <HintTerm hint="A per-(user or device, channel) cursor such as delivered_seq or last_read_seq advanced only after client persistence—replacing O(messages × members) receipt rows and unsafe socket-write acks.">
            watermark receipts
          </HintTerm>
          , and a{' '}
          <HintTerm hint="When least-connections routing sends 100% of new sockets and reconnect herds onto empty fresh pods while old sockets remain pinned to hot pods.">
            least-connections funnel
          </HintTerm>
          ); the consistent-hashing, seq, and cursor sentences are correct.
        </>
      }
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
        {index !== undefined && <span className="font-mono text-xs leading-5 tabular-nums text-zinc-600">{index}</span>}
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
