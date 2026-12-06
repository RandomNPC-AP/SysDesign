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
// §3 Cloud & open-source comparison: the real-time connection layer
// "(verified)" = read from the vendor's docs in Dec 2026. "(unverified)" = from memory; check before relying on it.

export const criteria: TradeoffCriterion[] = [
  { key: 'model', label: 'Model', description: 'What you get: socket gateway, pub/sub hub, MQTT broker, sync DB' },
  { key: 'maxLife', label: 'Max connection life', description: 'Forced disconnect or request timeout on a socket' },
  { key: 'connLimit', label: 'Connection limit', description: 'Concurrent connections per unit / instance / database' },
  { key: 'connectRate', label: 'New-connection rate limit', description: 'What a reconnect storm hits first' },
  { key: 'presence', label: 'Presence built in', kind: 'boolean', description: 'Server-side member/online tracking' },
  { key: 'ordering', label: 'Ordering / resume', description: 'Per-channel order and replay after reconnect' },
  { key: 'billing', label: 'Billing unit', description: 'What you pay per' },
  { key: 'ops', label: 'Ops ease', kind: 'rating', description: '5 = nothing to run' },
];

export const options: TradeoffOption[] = [
  {
    id: 'apigw-ws',
    name: 'API Gateway WebSocket APIs',
    provider: 'aws',
    category: 'Managed connections',
    values: {
      model: 'Socket gateway; your backend posts to @connections/{id}',
      maxLife: '2 h, idle 10 min (verified)',
      connLimit: 'No quota; ≈3.6M implied (verified)',
      connectRate: '500 new/s per account per region (raisable) (verified)',
      presence: false,
      ordering: 'None: you store connection ids and fan out',
      billing: 'Connection-minutes + messages (unverified pricing)',
      ops: 4,
    },
    notes: (
      <>
        Limits <em>(verified Dec 2026)</em>: <strong>500 new connections per second per account per region</strong>{' '}
        (raisable), hard connection lifetime of <strong>2 h</strong> (not raisable), idle timeout <strong>10 min</strong>,
        frame size <strong>32 KB</strong>, and message payload <strong>128 KB</strong> (messages over 32 KB must be split
        into frames; oversize frames close the socket with code 1009). Concurrency has no explicit quota, but 500 new/s × 7,200 s
        implies an upper bound of ≈3,600,000 sockets. The account-level throttle of 10,000 RPS (burst 5,000) is shared across
        HTTP, REST, WebSocket, and <strong>callback (<code>@connections</code>) APIs</strong> combined. Practical impact: a
        1M-socket reconnect storm throttled to 500/s takes at least 33 minutes no matter how fast your backend is, and the
        unraisable 2 h lifetime forces 1/7,200 of active sockets to reconnect every second even in steady state (at 3.6M
        sockets, that churn alone eats the entire 500/s connect quota). You also own fan-out: pushing to N channel members
        means N separate <code>postToConnection</code> HTTP calls competing inside that shared 10k RPS ceiling.
      </>
    ),
  },
  {
    id: 'appsync-events',
    name: 'AppSync Events',
    provider: 'aws',
    category: 'Managed connections',
    values: {
      model: 'Channel pub/sub over WebSocket, HTTP publish',
      maxLife: '(unverified)',
      connLimit: '(unverified)',
      connectRate: '(unverified)',
      presence: false,
      ordering: 'None',
      billing: 'Connection-minutes + operations (unverified)',
      ops: 5,
    },
    notes: (
      <>
        Managed pub/sub channel namespaces where clients subscribe over WebSocket and your backend publishes via a single
        HTTP call—eliminating the DIY pattern of storing every socket ID in DynamoDB and looping through{' '}
        <code>postToConnection</code> calls. The quotas page did not render when the spec was written: all limits{' '}
        <em>(unverified)</em>; verify per-account connection and publish ceilings before recommending it above 100k sockets.
      </>
    ),
  },
  {
    id: 'iot-core',
    name: 'AWS IoT Core (MQTT)',
    provider: 'aws',
    category: 'Managed connections',
    values: {
      model: 'MQTT broker, topics, persistent sessions',
      maxLife: 'Keep-alive up to 1,200 s (unverified)',
      connLimit: 'Per-account quotas (unverified)',
      connectRate: 'Connect requests/s per account (unverified)',
      presence: false,
      ordering: 'Per-topic QoS 1 at-least-once; persistent session queue (unverified)',
      billing: 'Connection-minutes + messages (unverified)',
      ops: 4,
    },
    notes: (
      <>
        Designed for large device fleets: MQTT persistent sessions automatically queue QoS 1 (at-least-once) messages while a
        device is offline, giving you a built-in short-term catch-up buffer. Watch the billing curve, though—fanning one
        topic message out to 10k subscribers bills per delivered copy <em>(unverified)</em>. Strong fit for mobile apps that
        already use MQTT (Meta Messenger used MQTT for compact delta sync; see Reading Room).
      </>
    ),
  },
  {
    id: 'web-pubsub',
    name: 'Azure Web PubSub',
    provider: 'azure',
    category: 'Managed connections',
    values: {
      model: 'Hub/groups, WebSocket + Socket.IO mode',
      maxLife: '(unverified)',
      connLimit: '1,000 per unit; 1–100 units (Premium beyond) (verified)',
      connectRate: '(unverified)',
      presence: false,
      ordering: 'Reliable-subprotocol ack/sequence (unverified)',
      billing: 'Units + outbound traffic in 2 KB message units (verified)',
      ops: 5,
    },
    notes: (
      <>
        <em>(verified Dec 2026)</em> each unit holds up to <strong>1,000 concurrent connections</strong>; Standard scales in
        fixed steps (1, 2, 5, 10, 20, 50, or 100 units = 100k sockets), while Premium goes higher—plan to stay at{' '}
        <strong>≤ 80% unit utilisation</strong> for headroom. Billing counts <strong>outbound</strong> traffic rounded up in{' '}
        <strong>2 KB message chunks</strong> (a 100 KB payload counts as 50 messages; inbound is free). Because fan-out bills
        per recipient, one 4 KB broadcast to 10 connections counts as 22 billed messages—so large-group broadcasts multiply
        your cloud bill the same way presence fan-out multiplies gateway CPU in the simulator. Payloads under 1 KB still have
        the latency/throughput profile of 1 KB. Units bill pro-rata by hour (scaling up for 6 h costs 6/24 of the extra
        units), and Premium multi-region replicas bill separately per region.
      </>
    ),
  },
  {
    id: 'signalr',
    name: 'Azure SignalR Service',
    provider: 'azure',
    category: 'Managed connections',
    values: {
      model: 'ASP.NET SignalR hubs, groups',
      maxLife: '(unverified)',
      connLimit: '1,000 per unit (unverified)',
      connectRate: '(unverified)',
      presence: false,
      ordering: 'None built in',
      billing: 'Units + messages (2 KB) (unverified)',
      ops: 5,
    },
    notes: (
      <>
        Natural choice for ASP.NET backends; serverless mode integrates directly with Azure Functions. Uses the same
        1,000-connections-per-unit sizing and 2 KB outbound message counting as Azure Web PubSub <em>(unverified)</em>. Like
        Web PubSub, it is a live transport layer rather than a message store—per-channel ordering and offline catch-up still
        live in your durable log.
      </>
    ),
  },
  {
    id: 'cloudrun-ws',
    name: 'Cloud Run with WebSockets',
    provider: 'gcp',
    category: 'Self-hosted gateway',
    values: {
      model: 'Your gateway on serverless containers',
      maxLife: 'Request timeout ≤ 60 min (default 5) (verified)',
      connLimit: 'Up to 1,000 concurrent per container (verified)',
      connectRate: 'Instance autoscaling (unverified limits)',
      presence: false,
      ordering: 'Yours to build',
      billing: 'Instance time: any open socket keeps CPU allocated (verified)',
      ops: 3,
    },
    notes: (
      <>
        <em>(verified Dec 2026)</em> Cloud Run treats an open WebSocket as a single long-running HTTP request, so the
        container cuts the socket when the request timeout expires (<strong>max 60 min, default 5 min</strong>). Clients{' '}
        <strong>must</strong> reconnect, which gives you a built-in max connection lifetime (helpful for rebalancing new
        containers, dangerous if clients reconnect in lock-step without jitter after a deploy). Each container holds up to{' '}
        <strong>1,000 concurrent connections</strong>, and even one idle open socket keeps the instance active and billed for
        CPU. Session affinity is best effort, so cross-container message delivery requires a backplane like Redis pub/sub.
        GCP has no first-party managed WebSocket pub/sub hub; Firebase is the closest managed alternative.
      </>
    ),
  },
  {
    id: 'gke-gateway',
    name: 'GKE + Envoy/Gateway API',
    provider: 'gcp',
    category: 'Self-hosted gateway',
    values: {
      model: 'Your gateway pods behind an L4/L7 LB',
      maxLife: 'Yours (set a randomized max lifetime)',
      connLimit: 'Pod RAM / FDs',
      connectRate: 'Yours (admission semaphore)',
      presence: false,
      ordering: 'Yours',
      billing: 'Nodes',
      ops: 2,
    },
    notes: (
      <>
        The Slack-shaped self-hosted architecture: Envoy terminates TLS at the edge, stateful gateway pods hold client
        sockets, and consistent-hash routing forwards writes to single-owner channel servers. You own every operational
        guardrail: graceful draining (Kubernetes <code>preStop</code> hook + server-sent “reconnect” frames staggered with
        jitter before exit), slow-start warm-up for fresh pods, a randomized max connection lifetime for scale-out balance,
        and an admission semaphore on auth/bootstrap. L4 passthrough holds one raw TCP flow per client cheaply, whereas an L7
        LB inspects frames (higher per-message CPU) in exchange for graceful HTTP-aware draining{' '}
        <em>(unverified per LB product)</em>.
      </>
    ),
  },
  {
    id: 'firebase-rtdb',
    name: 'Firebase Realtime Database',
    provider: 'gcp',
    category: 'Client sync DB',
    values: {
      model: 'JSON tree with listeners; presence via onDisconnect',
      maxLife: 'n/a',
      connLimit: '200,000 simultaneous per database (verified)',
      connectRate: '(unverified)',
      presence: true,
      ordering: 'Per-path ordered sync; offline cache',
      billing: 'GB stored + GB downloaded (unverified)',
      ops: 5,
    },
    notes: (
      <>
        <em>(verified Dec 2026)</em> supports up to <strong>200,000 simultaneous connections</strong> per database (Spark
        free plan: 100), ~<strong>1,000 writes/s</strong> per database (soft ceiling), 64 MB/min sustained writes, and 16 MB
        max per SDK write. Presence comes out of the box via <code>.info/connected</code> + <code>onDisconnect</code>{' '}
        hooks, but every client listening on a shared presence node receives every write—so you must shard across databases
        above 200k sockets, and letting 50k members listen to one channel’s presence turns the simulator’s O(N²) storm into a
        direct bandwidth bill. Great for MVP chat, not mega-channels.
      </>
    ),
  },
  {
    id: 'firestore',
    name: 'Firestore listeners',
    provider: 'gcp',
    category: 'Client sync DB',
    values: {
      model: 'Document/query snapshots',
      maxLife: 'n/a',
      connLimit: 'Listener limits per DB (unverified)',
      connectRate: '(unverified)',
      presence: false,
      ordering: 'Snapshot + delta resume tokens (unverified)',
      billing: 'Reads per document delivered (unverified)',
      ops: 5,
    },
    notes: (
      <>
        SDK listeners automatically resume with snapshot + delta tokens and a local offline cache, giving you cursor-style
        catch-up without building a sync protocol. The trade-off is billing: you pay one document read for every update
        delivered to every active listener <em>(unverified)</em>, so large-channel fan-out scales your read bill linearly
        with channel size.
      </>
    ),
  },
  {
    id: 'centrifugo',
    name: 'Centrifugo',
    provider: 'oss',
    category: 'Self-hosted gateway',
    values: {
      model: 'Real-time server; Redis/NATS broker',
      maxLife: 'Yours',
      connLimit: '~Node RAM',
      connectRate: 'Built-in connect rate limits (unverified)',
      presence: true,
      ordering: 'Channel history with offsets + recovery on reconnect (unverified)',
      billing: 'Servers',
      ops: 3,
    },
    notes: (
      <>
        Purpose-built open-source real-time gateway written in Go: provides short-term channel history with stream offsets so
        reconnecting clients automatically recover missed frames, plus built-in presence/join-leave events and Redis or NATS
        engines for multi-node fan-out <em>(unverified feature names)</em>. Closest self-hosted equivalent to managed pub/sub.
      </>
    ),
  },
  {
    id: 'socketio-redis',
    name: 'Socket.IO + Redis adapter',
    provider: 'oss',
    category: 'Self-hosted gateway',
    values: {
      model: 'Rooms; Redis pub/sub between nodes',
      maxLife: 'Yours',
      connLimit: '~Node RAM',
      connectRate: 'None',
      presence: false,
      ordering: 'None (at-most-once adapter); connection state recovery is opt-in, short window (unverified)',
      billing: 'Servers',
      ops: 3,
    },
    notes: (
      <>
        Fastest starting point for Node.js teams, but the standard Redis pub/sub adapter is fire-and-forget: it does not
        persist messages, so any node that restarts or disconnects silently drops events published during the gap. Opt-in
        connection-state recovery only covers a brief in-memory window <em>(unverified)</em>—you still need a durable
        per-channel log and per-device cursors for guaranteed delivery.
      </>
    ),
  },
  {
    id: 'phoenix',
    name: 'Phoenix Channels + Presence',
    provider: 'oss',
    category: 'Self-hosted gateway',
    values: {
      model: 'BEAM processes; PubSub; CRDT presence',
      maxLife: 'Yours',
      connLimit: 'Millions per node class (unverified)',
      connectRate: 'Yours',
      presence: true,
      ordering: 'None built in; app-level seq',
      billing: 'Servers',
      ops: 3,
    },
    notes: (
      <>
        Built on Erlang/Elixir’s BEAM VM (lightweight isolated process per socket)—the same runtime family behind Discord and
        WhatsApp. Phoenix Presence replicates join/leave state across nodes using a CRDT (removing any single presence-server
        bottleneck), but it still broadcasts presence diffs to every subscriber in a topic—so you must still enforce a
        channel-size threshold or visible-only scoping <em>(unverified detail)</em>.
      </>
    ),
  },
  {
    id: 'emqx',
    name: 'EMQX / VerneMQ (MQTT)',
    provider: 'oss',
    category: 'Self-hosted gateway',
    values: {
      model: 'Clustered MQTT broker',
      maxLife: 'Keep-alive',
      connLimit: 'Millions per cluster (unverified)',
      connectRate: 'Connect rate limiter config (unverified)',
      presence: false,
      ordering: 'QoS 1/2 per topic; persistent sessions',
      billing: 'Servers / licence',
      ops: 2,
    },
    notes: (
      <>
        Clustered MQTT brokers capable of holding millions of persistent mobile/IoT sessions; QoS 1/2 and persistent session
        queues handle per-device offline buffering automatically, though multi-user chat still needs an app-level{' '}
        <code>seq</code> inside the payload for strict per-channel ordering. Graceful gateway draining relies on the broker’s
        cluster-migration / client-evacuation controls <em>(unverified)</em>.
      </>
    ),
  },
];

export const matrixFootnote =
  'Indicative; verify against current vendor docs. “Verified Dec 2026” means read from the vendor’s documentation on the build date; (unverified) cells need a check before shipping. Provider push quotas (M06), message-store partitioning (M01/M02) and queue internals (M05) are not re-matrixed.';

export const saasNote =
  'Not in the matrix (SaaS): Ably, Pusher Channels, PubNub, Stream Chat: per-connection/per-message pricing, built-in presence and history; the honest SaaS answer for < 1M concurrents. Their message limits and presence-member caps (e.g. presence channels limited to ~100 members on some plans (unverified)) are the same N² lesson priced in.';

// ===========================================================================
// §4 AI-systems angle

export interface AiRow {
  concept: string;
  text: string;
}

export const aiRows: AiRow[] = [
  {
    concept: 'Token streaming is a long-lived connection',
    text: 'Every LLM chat response holds open an SSE or WebSocket stream for 10–120 s (and minutes for multi-step agents). A gateway deploy that hard-kills pods cuts thousands of in-flight generations mid-sentence; drain windows must outlast the longest stream, and streams should support event-index resume (the client reconnects with its last received token offset, just like RAMEN’s seq) so you replay buffered tokens instead of re-burning GPU prefill/decode.',
  },
  {
    concept: 'Reconnect storms hit GPUs, not auth',
    text: 'If clients retry a dropped stream by starting a brand-new completion request, a network blip turns a gateway reconnect herd into an expensive GPU inference herd. Pass a client-generated idempotency key (M07 UUIDv7) on every prompt and cache the in-flight token stream under that key so retries attach instead of regenerating.',
  },
  {
    concept: 'KV-cache affinity is session stickiness',
    text: 'Prefix-aware LLM routers pin a conversation to the GPU replica holding its warm KV cache (the precomputed attention state of prior turns). That creates the exact same scale-out problem as pinned WebSockets: freshly added GPU replicas sit cold until active chats end, and losing a replica forces a full “re-bootstrap” (re-prefilling the entire prompt history). Bound affinity per replica and accept occasional re-prefill.',
  },
  {
    concept: 'Multi-user AI channels need per-channel seq',
    text: 'When multiple humans and autonomous agents post into the same thread, every participant and prompt builder must read from one canonical per-channel log (gapless seq minted by the channel owner) rather than racing service arrival times—and tool-call results should explicitly reference the seq of the tool request they answer.',
  },
  {
    concept: 'Presence-like ephemera',
    text: '“Agent is thinking/typing” indicators and partial token previews are transient UX hints: never write them to durable storage, shed them first under overload, and never broadcast them to large channels (the O(N²) fan-out rule applies to bots just like humans).',
  },
  {
    concept: 'The log feeds retrieval',
    text: 'The append-only message log is the single source of truth for chat search and RAG embeddings: index asynchronously off the log (CDC is covered in M19), propagate message deletions and retention windows into the vector index so deleted chats never leak into answers, and partition indexes by workspace for tenant isolation.',
  },
];

// ===========================================================================
// §5 Flawed design doc: RFC-412

export const doc: DesignDoc = {
  title: 'RFC-412: Realtime Gateway v2 for Workspace Chat',
  author: 'Priya Raman, Messaging Platform',
  status: 'In review',
  date: '2026-11-30',
  reviewers: ['Edge', 'Identity', 'SRE', 'Mobile'],
  sections: [
    {
      heading: 'Context',
      blocks: [
        {
          type: 'p',
          content: [
            'Chat runs on six Socket.IO nodes that share one Redis pub/sub instance, and we lose messages whenever a node restarts. ',
            'Enterprise customers now have channels with more than 40,000 members, and peak load has reached 3M concurrent connections. ',
            'This RFC replaces the nodes with a dedicated gateway fleet and a channel service.',
          ],
        },
      ],
    },
    {
      heading: 'Delivery path',
      blocks: [
        {
          type: 'p',
          content: [
            'Each channel is owned by one channel server, chosen by consistent hashing, which assigns the next per-channel sequence number and appends the message to the log. ',
            'Clients attach a client_msg_id so that a retried send is stored only once. ',
            'The channel server pushes the message to every gateway holding a member of that channel. ',
            {
              text: 'A message is marked delivered, and removed from the recipient’s pending queue, as soon as a gateway writes it to any of the recipient’s open sockets. ',
              flawId: 'ack-on-socket-write',
            },
            'Devices that were offline fetch messages with a sequence number above their stored cursor when they open the app.',
          ],
        },
      ],
    },
    {
      heading: 'Presence',
      blocks: [
        {
          type: 'p',
          content: [
            'Presence servers track which users hold a live socket and expire entries after missed heartbeats. ',
            {
              text: 'Every status change (online, away, typing) is published to all members of each channel the user belongs to, so member lists are always live. ',
              flawId: 'presence-broadcast',
            },
            'Typing events are never written to the log.',
          ],
        },
      ],
    },
    {
      heading: 'Fleet and operations',
      blocks: [
        {
          type: 'list',
          items: [
            ['Gateways run 75,000 connections per pod across 40 pods in three zones, behind an L4 load balancer. '],
            [
              {
                text: 'The fleet autoscales on CPU at 60%, and the load balancer uses least-connections so that new pods fill up first. ',
                flawId: 'cpu-autoscale-leastconn',
              },
            ],
            [
              {
                text: 'Deploys replace 25% of pods per step; pods exit on SIGTERM, and clients reconnect immediately and re-run the boot call that loads channels, unread counts and member presence. ',
                flawId: 'deploy-no-drain',
              },
            ],
            ['Messages are stored in a table partitioned by channel and month, with one-year retention for standard workspaces. '],
          ],
        },
      ],
    },
  ],
};

export const flaws: DesignFlaw[] = [
  {
    id: 'deploy-no-drain',
    title: 'Hard-kill deploys with immediate reconnect and a full re-bootstrap per reconnect',
    severity: 'critical',
    category: 'Reconnect storm',
    comment: (
      <>
        Replacing 25% of 3M sockets in one hard-kill step disconnects 750,000 clients in the same second, and every reconnect
        triggers a TLS handshake, token check, and full bootstrap (channel list, unread counts, presence snapshot). Against a
        ~10k/s bootstrap tier, second 0 hits 75× capacity: timed-out calls still burn CPU and DB work without connecting
        anyone, so useful goodput collapses. Because clients retry immediately with zero backoff, retries alone hold offered
        load above capacity long after the deploy step finishes—a classic metastable outage triggered four times per release.
        The original annoyance (“we lose messages when a node restarts”) becomes “every deploy takes down the whole fleet”.
      </>
    ),
    fix: (
      <>
        <strong>Server-paced drain:</strong> on <code>SIGTERM</code>, stop accepting new sockets and send staggered
        “reconnect” frames spread over 60–120 s (configure Kubernetes <code>preStop</code> and{' '}
        <code>terminationGracePeriodSeconds</code> longer than the drain window so pods aren’t force-killed early).{' '}
        <strong>Resume tokens:</strong> send <code>{'{session_id, last_seq per channel}'}</code> on reconnect and fetch a
        cheap delta from a multi-zone session store, falling back to full bootstrap only on token miss.{' '}
        <strong>Client &amp; admission guards:</strong> exponential backoff with full jitter on <em>unplanned</em>{' '}
        disconnects, server-paced timing on planned drains, an admission semaphore on bootstrap (Discord’s pattern: shed/skip
        when in-flight calls exceed a cap), LB slow-start for fresh pods, and 5% deploy batches.
      </>
    ),
  },
  {
    id: 'presence-broadcast',
    title: 'Every status change and typing event broadcast to all members of every channel',
    severity: 'critical',
    category: 'Presence fan-out',
    comment: (
      <>
        In a 40,000-member channel with 30% online (12,000 active viewers), a single user changing status triggers 12,000
        deliveries—and typing indicators fire multiple times per message. Steady-state traffic already grows quadratically as
        n²·p·φ (40k² × 6 changes/h × 0.3 online ≈ 800k deliveries/s from one mega-channel alone). Worse, when a 25% deploy
        step drops and reconnects 10,000 of those members, offline + online flaps unleash 2 × 10k × 12k = 240M presence
        deliveries right when the fleet is weakest. Discord’s 30k-member guilds took 0.9–2.1 s to publish a single event
        before they rebuilt fan-out.
      </>
    ),
    fix: (
      <>
        Scope presence to users actually visible on screen (Slack’s model: ≤ 50–200 subscriptions per client); above a
        channel-size threshold (~1,000 members), show approximate online counts or lazy-load statuses on scroll. Restrict
        typing events to clients actively viewing the channel and disable them above a size cap. Add a 30–60 s grace period
        before broadcasting “offline” so fast reconnects emit zero flaps, and mark presence frames droppable under overload.
      </>
    ),
  },
  {
    id: 'ack-on-socket-write',
    title: '“Delivered” on a socket write to any device',
    severity: 'major',
    category: 'Delivery semantics',
    comment: (
      <>
        A successful <code>write()</code> only confirms the server’s OS kernel buffered bytes in RAM—not that the user’s
        phone received them. If the gateway crashes, the phone enters a tunnel, or TCP is half-open, the message is gone
        forever once you delete it from the pending queue. Marking it delivered on “any of the recipient’s open sockets” is
        equally broken for multi-device users: the desktop client receiving the frame purges the queue before the phone ever
        wakes up, leaving permanent gaps across devices while falsely showing “delivered” to the sender.
      </>
    ),
    fix: (
      <>
        Eliminate the per-user pending queue completely: keep the append-only per-channel log as truth, track an independent{' '}
        <code>last_seq</code> cursor per <strong>device</strong> per channel, and advance delivery only after the client
        persists the message locally and acks <code>seq</code> (or a batch watermark)—replaying from the first unacked{' '}
        <code>seq</code> on reconnect (Uber RAMEN’s model). Store delivery and read receipts as compact watermarks (
        <code>delivered_seq</code>, <code>last_read_seq</code>), never per-message rows. Clients dedupe pushes by{' '}
        <code>seq</code> and range-fetch any detected gap; offline devices receive an M06 push and sync on open.
      </>
    ),
  },
  {
    id: 'cpu-autoscale-leastconn',
    title: 'CPU autoscaling with least-connections on long-lived sockets',
    severity: 'major',
    category: 'Connection balancing',
    comment: (
      <>
        Gateway CPU tracks message throughput, but a gateway’s real ceilings are open sockets, RAM (~20 KB per TLS connection
        in LinkedIn’s benchmarks), file descriptors, and TLS handshakes/s. Furthermore, adding fresh pods at 60% CPU moves
        zero existing WebSockets—established sockets stay glued to old hot pods for hours (with an 8 h average life, it takes
        ~13 h to rebalance). Worse, least-connections routing sees the newly added pods at 0 sockets and funnels 100% of new
        connections—including the next reconnect herd—onto that small slice of cold pods, collapsing effective handshake
        capacity.
      </>
    ),
    fix: (
      <>
        Autoscale on active connections per pod and handshake rate while preserving N+1 zone headroom (surviving zones must
        hold 100% of sockets below <code>Kmax</code>). Replace least-connections with round-robin (or power-of-two choices)
        paired with a per-pod admission cap and slow-start warm-up. Add a randomized max connection lifetime (e.g. 30–60 min
        with jitter) so gateways gently rotate long-lived sockets onto newly added pods without synchronized disconnect waves.
      </>
    ),
  },
];

// ===========================================================================
// §6.1 Estimation

export const estimate: EstimationExercise = {
  id: 'mastery-08-chat-system-fleet-sizing',
  kind: 'estimate',
  difficulty: 'core',
  title: 'Size the real-time tier: gateways, heartbeats, deliveries, storage, jitter',
  prompt:
    'Size the real-time tier for a workplace chat product: 50M DAU, 10M peak concurrent connections. Gateways hold up to 100k sockets each and you run them at 70% of that. Clients heartbeat every 30 s. Each DAU sends 40 messages/day, peak is 3× average, and each message is delivered to 8 online recipients on average. Messages are ~300 bytes stored, RF 3. Auth handles 20k reconnects/s; when one gateway dies you want the reconnect offered load at most 50% of auth.',
  givens: [
    '10M peak sockets · 100k max per gateway at 70% target · heartbeat 30 s.',
    '50M DAU × 40 msgs/day · peak 3× · 8 online recipients per message.',
    '300 B per message · RF 3.',
    'Auth 20k/s · target ρ ≤ 0.5.',
  ],
  inputs: [
    {
      id: 'gateways',
      label: 'Gateways needed at peak',
      unit: 'pods',
      answer: 143,
      tolerance: 1.2,
      hint: '10M ÷ (100k × 0.7).',
    },
    {
      id: 'heartbeats',
      label: 'Heartbeats per second at peak',
      unit: '/s',
      answer: 333_000,
      tolerance: 1.3,
      hint: '10M sockets ÷ 30 s.',
    },
    {
      id: 'deliveries',
      label: 'Peak deliveries per second',
      unit: '/s',
      answer: 556_000,
      tolerance: 1.5,
      hint: '50M × 40 ÷ 86,400 = average sends/s; × 3 for peak; × 8 recipients.',
    },
    {
      id: 'storage',
      label: 'Message storage per day incl. RF',
      unit: 'TB',
      answer: 1.8,
      tolerance: 1.3,
      hint: '2B messages × 300 B × 3.',
    },
    {
      id: 'jitter',
      label: 'Minimum jitter window when one gateway dies',
      unit: 's',
      answer: 7,
      tolerance: 1.5,
      hint: 'Sockets per gateway at 70% = 70k. They must arrive at ≤ 0.5 × 20k/s.',
    },
  ],
  solution: (
    <ol className="list-decimal space-y-2 pl-4">
      <li>
        Gateways: <code>10,000,000 ÷ 70,000 = 142.9 → 143</code> pods for steady-state peak. Now add N+1 zone headroom:
        across 3 AZs, losing 1 AZ leaves 2/3 of the fleet holding 100% of sockets, so multiply by 1.5 →{' '}
        <code>143 × 1.5 ≈ 215 pods</code> (running at ~47% steady-state utilisation). Staff interviewers always look for
        this zone-loss number.
      </li>
      <li>
        Heartbeats: <code>10M ÷ 30 s = 333k/s</code>—higher than total message sends. Terminate heartbeats strictly inside
        the gateway process (never forward them upstream or write them to a database); derive online presence from socket
        liveness instead.
      </li>
      <li>
        Deliveries: <code>50M × 40 = 2B msgs/day</code>; <code>÷ 86,400 s = 23.1k sends/s</code> average;{' '}
        <code>× 3 = 69.4k sends/s</code> peak; <code>× 8 online recipients = 556k deliveries/s</code>. Across 143 gateways
        that is only <code>~3.9k deliveries/s</code> per pod—raw network bandwidth is easy; the real engineering problem is
        maintaining the channel → subscribed-gateways routing map accurately.
      </li>
      <li>
        Storage: <code>2B × 300 B = 600 GB/day</code> raw; <code>× 3 (replication factor) = 1.8 TB/day</code>, or ~660
        TB/year uncompressed—making time-bucketed partitions, compression, and cold-storage tiering first-class design
        requirements.
      </li>
      <li>
        Jitter: one dead gateway drops 70k sockets; staying at ≤ 50% of 20k/s auth capacity caps offered load at{' '}
        <code>10k/s</code>, so <code>70k ÷ 10k = 7 s</code> minimum spread (use ~10–30 s with exponential backoff). By
        contrast, losing an entire AZ (≈ 3.3M sockets) needs <code>330 s</code> at the same cap: zone failure is a
        capacity-planning event for auth and bootstrap, not just gateways, and resume tokens cut bootstrap work by ~10–20×.
      </li>
    </ol>
  ),
};

// ===========================================================================
// §6.2 Defend drills

export const drills: DefendExercise[] = [
  {
    id: 'mastery-08-chat-system-deploy-without-users-noticing',
    kind: 'defend',
    difficulty: 'core',
    title: 'Ship a gateway release at peak.',
    prompt:
      'You run 150 gateway pods holding 10M WebSockets. Today every deploy causes a 5-minute spike of connection errors and a brief auth outage. Design the deploy and reconnect path so a release at peak is invisible to users.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Diagnose',
        midLevel: '“Add more auth servers.”',
        signal:
          'Each pod restart drops ~67k sockets at once; every cold reconnect burns TLS handshake + token check + full bootstrap, and synchronized immediate retries keep offered load above admission capacity (metastable overload).',
        redFlag: '“Deploy at night” as the whole answer.',
      },
      {
        criterion: 'Drain',
        signal:
          'Stop accepting new sockets on SIGTERM, send server-paced “reconnect” frames staggered over 60–120 s, set pod termination grace longer than the drain window, and keep rolling deploy batches tiny (2–5%).',
      },
      {
        criterion: 'Make reconnect cheap',
        signal:
          'Issue resume tokens backed by a multi-zone session store so reconnecting clients pass their last seq per channel and fetch only missed deltas (~10–20× lighter); fall back to full bootstrap only on token miss.',
      },
      {
        criterion: 'Client policy and admission',
        signal:
          'Use exponential backoff with full jitter for unplanned crashes, put an admission semaphore on auth/bootstrap to shed excess in-flight boots, enable LB slow-start, and route with round-robin rather than least-connections.',
      },
      {
        criterion: 'Presence',
        signal:
          'Add a 30–60 s offline grace period so clients reconnecting during a planned drain emit zero offline/online presence flaps.',
      },
      {
        criterion: 'Verify',
        signal:
          'Track reconnects/s vs admission ceiling A_eff, resume hit ratio, p99 time-to-reconnected, and presence delivery utilisation; prove it with a scheduled zone-loss game day.',
      },
    ],
    modelAnswer:
      'Deploy 2% per wave (3 pods ≈ 200k sockets) drained evenly over 120 s → ~1.7k reconnects/s, comfortably below auth capacity; a ≥ 95% resume-token hit rate makes bootstrap ~10–20× cheaper; clients use 1–30 s full-jitter exponential backoff on unexpected drops; an admission semaphore caps concurrent full boots per backend pod; a 60 s presence grace period hides planned reconnects. Rolling all 150 pods takes ~50 waves × ~2.5 min ≈ 2 hours—either accept slow safe rollouts or run a blue/green fleet with paced server-side migration.',
  },
  {
    id: 'mastery-08-chat-system-ordering-and-multi-device',
    kind: 'defend',
    difficulty: 'staff',
    title: 'No gaps, no duplicates, any number of devices.',
    prompt:
      'A user has a phone, a laptop and a tablet. Group messages must appear in the same order on every device, never twice, and never missing after reconnects, gateway crashes or a device being offline for a week. Read receipts and unread badges must agree across devices. Design the ordering, delivery and sync model.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Order source',
        midLevel: '“Sort by timestamp.”',
        signal:
          'Route each channel to a single owner (consistent hash / partition leader) that mints a gapless monotonic per-channel seq at append time; global IDs (Snowflake/UUIDv7 from M07) provide uniqueness only, never commit order.',
        redFlag: '“The client’s timestamp.”',
      },
      {
        criterion: 'Idempotent send',
        signal:
          'Require a client-generated client_msg_id deduplicated on (channel_id, client_msg_id) at the channel owner so network retries return the existing seq instead of appending duplicates.',
      },
      {
        criterion: 'Per-device cursor',
        signal:
          'Keep the per-channel log as truth and store last_seq independently per device; treat WebSocket push as best-effort at-least-once, dedupe client-side by seq, and trigger a log range-fetch whenever a seq jump reveals a gap.',
      },
      {
        criterion: 'Receipts',
        signal:
          'Represent delivery and read state as compact watermarks (delivered_seq, last_read_seq per user/device per channel) so unread count = latest_seq − last_read_seq, and sync watermark updates across the user’s own devices to clear badges.',
      },
      {
        criterion: 'Long offline',
        signal:
          'When a device has been offline for a week (beyond fast delta buffers or across hundreds of channels), serve a compact snapshot (latest N messages per active channel + unread counts) before resuming delta sync (Messenger’s snapshot + delta model), using M06 mobile push while offline.',
      },
      {
        criterion: 'Failure',
        signal:
          'Enforce fenced leadership on channel-owner failover (M15) so a zombie owner can never reuse a seq; explicitly state that total order is guaranteed within a channel, not across unrelated channels.',
      },
    ],
    modelAnswer:
      'Channel servers own channels via a consistent-hash ring (Slack’s CS model) and append (channel_id, seq) to the durable log with a uniqueness guard on (channel_id, client_msg_id). Gateways push {channel, seq, msg} to online devices; clients persist locally and ack watermark cursors every few seconds. On reconnect, each device sends {channel: last_seq} for active channels to pull missed deltas and lazy-loads inactive channels on open. Delivery/read watermarks sync only to that user’s other devices to keep unread badges aligned, and devices offline > 7 days take a snapshot + delta fast path.',
  },
  {
    id: 'mastery-08-chat-system-presence-at-100k',
    kind: 'defend',
    difficulty: 'staff',
    title: 'Show who is online in a 100k-member channel.',
    prompt:
      'Product wants green dots next to every member in channels of up to 100,000 members, plus “N people are typing”. Estimate the cost of the naive design and propose what you would ship.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Quantify',
        midLevel: '“Use Redis pub/sub, it’s fast.”',
        signal:
          'Calculate naive fan-out n²·p·φ: 100k² × 6 changes/h × 0.3 online ≈ 5M deliveries/s from a single channel, and a 10% reconnect wave fires 2 × 10k × 30k = 600M offline/online flaps.',
      },
      {
        criterion: 'Degrade by size',
        signal:
          'Keep exact live presence for 1:1 DMs and small groups, switch to visible-only subscriptions (≤ 50–200 users currently on screen) for larger rooms, and degrade to approximate online counts or lazy fetch past a hard threshold.',
      },
      {
        criterion: 'Debounce',
        signal:
          'Apply a 30–60 s offline grace period before broadcasting disconnects, batch/coalesce status diffs every 1–2 s, and shed presence frames first under overload.',
      },
      {
        criterion: 'Typing',
        signal:
          'Deliver typing only to clients with that channel currently open, aggregate into “several people are typing”, disable completely above a member threshold, and never persist typing events.',
      },
      {
        criterion: 'Source of truth',
        signal:
          'Derive presence from live gateway sockets pushed to user-sharded presence servers (Slack’s PS pattern)—never from periodic heartbeat writes to a database—and accept tens of seconds of staleness.',
      },
    ],
    modelAnswer:
      'Use visible-only subscriptions capped at ≤ 50–200 visible users per client, backed by user-sharded presence servers fed by gateway socket liveness rather than DB heartbeat writes. Gateways coalesce presence diffs every 1–2 s and wait through a 60 s grace period before emitting “offline”. Above 1,000 members, turn off per-member presence pushes in favor of an approximate online counter and disable typing indicators (below 1k, show typing only to users actively viewing the channel).',
  },
];

// ===========================================================================
// §6.3 Quick-check MCQ

export const mcq: MultipleChoiceExercise = {
  id: 'mastery-08-chat-system-receipts',
  kind: 'mcq',
  difficulty: 'warmup',
  title: 'What “delivered” means',
  prompt: 'Your chat client shows a message as “delivered”. Which statements about a correct design are true?',
  options: [
    {
      id: 'client-ack',
      text: 'The recipient device acknowledged the message’s seq (or a watermark ≥ it) after storing it locally.',
      correct: true,
      explanation:
        'Only an explicit client ack after local persistence proves receipt; Uber’s RAMEN resends from the first unacked seq on reconnect.',
    },
    {
      id: 'socket-write',
      text: 'The gateway’s socket write returned successfully, so the message can be removed from the server.',
      explanation:
        'Wrong: write() only buffers bytes in the server kernel; crashes or half-open mobile TCP links lose the frame, so the durable log must retain it.',
    },
    {
      id: 'per-device',
      text: 'Each of the user’s devices tracks its own last_seq per channel, so the phone can be behind the laptop without losing messages.',
      correct: true,
      explanation:
        'Independent per-device cursors turn multi-device catch-up into a simple (channel_id, seq > last_seq) range read from the log.',
    },
    {
      id: 'row-per-reader',
      text: 'Read receipts are best stored as one row per (message, reader) so group read counts are exact and cheap.',
      explanation:
        'Wrong: per-message receipt rows create O(messages × members) writes; a single per-(user, channel) last_read_seq watermark answers “read up to here” in O(1) writes per read event.',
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
    title: 'Real-time Messaging',
    source: 'Thangudu · Slack Engineering, 11 Apr 2023',
    url: 'https://slack.engineering/real-time-messaging/',
    takeaway:
      'Slack splits real-time into stateful in-memory Channel Servers (each owns channels via a consistent hash ring managed by CHARMs in Consul, ~16M channels per host at peak), stateful Gateway Servers that hold users’ WebSocket subscriptions and are the only multi-region tier, and Presence Servers sharded by user that only serve presence for users visible on screen. It works because ownership is explicit: a failed channel server is replaced in under 20 s with only that slice of channels seeing delayed delivery, and a bad region is drained to the nearest good one rather than letting clients find their own way.',
    note: 'Read in full when verified.',
  },
  {
    title: 'How Discord Scaled Elixir to 5,000,000 Concurrent Users',
    source: 'Vishnevskiy · Discord, 6 Jul 2017',
    url: 'https://discord.com/blog/how-discord-scaled-elixir-to-5-000-000-concurrent-users',
    takeaway:
      'Guild processes fanning out to up to 30,000 sessions took 0.9–2.1 s per event until Manifold batched sends per remote node; reconnect bursts made consistent-hash ring lookups (~30 s per session-server restart) a bottleneck until FastGlobal cut lookups to 0.3 µs. The failure worth memorising: ~5M sessions calling ten guild-registry processes timed out, stayed queued and were retried until VMs ran out of memory and outages cascaded; a semaphore that skips the call when too many are in flight fixed it, where a circuit breaker would have stopped all attempts.',
    note: 'Read in full when verified. Not the same article as the “trillions of messages” reading used elsewhere.',
  },
  {
    title: 'Uber’s Real-Time Push Platform',
    source: 'Thangavelu, Raja, Mahajan, Medisetty · Uber Engineering, 18 Dec 2020',
    url: 'https://www.uber.com/blog/real-time-push-platform/',
    takeaway:
      'RAMEN replaced polling (once 80% of API gateway requests) with SSE streams carrying per-connection sequence numbers: the client reconnects with the highest seq it saw and the server resends from the first undelivered one, with 4 s heartbeats, a 7 s dead-connection rule, periodic acks and per-message TTL and priority. Generation 1 (Node.js + Ringpop gossip) suffered inconsistent topology and message loss as the ring grew; generation 2 on Netty + Helix/ZooKeeper with Cassandra (and Redis as a “capacity cache” against thundering herds) reached 1.5M+ concurrent connections, 250k msgs/s and 99.99% server-side reliability, and batched 30 s acks then motivated a move to gRPC streams with immediate acks.',
  },
  {
    title: 'Instant Messaging at LinkedIn: Scaling to Hundreds of Thousands of Persistent Connections on One Machine',
    source: 'Gupta, Snyder · LinkedIn Engineering, 24 Oct 2016',
    url: 'https://www.linkedin.com/blog/engineering/archive/instant-messaging-at-linkedin-scaling-to-hundreds-of-thousands-',
    takeaway:
      'LinkedIn held 100k concurrent SSE connections per node with Play/Akka (one actor per connection), but only after hitting, in order, the somaxconn accept backlog (default 128), a per-connection HashedWheelTimer thread leak (“unable to create new native thread”), the 30k open-files limit, and JVM heap (~20 KB per TLS connection, heap raised 4 → 16 GB). The lesson for capacity planning: a gateway’s connection ceiling is set by kernel and runtime limits and memory per socket, not CPU, which is why CPU-based autoscaling of gateways misleads.',
    note: 'The original engineering.linkedin.com URL 301-redirects here. The URL as listed in the spec appears truncated; if it does not open, search the title.',
  },
  {
    title: 'Building Mobile-First Infrastructure for Messenger',
    source: 'Fein · Meta Engineering, 9 Oct 2014',
    url: 'https://engineering.fb.com/production-engineering/building-mobile-first-infrastructure-for-messenger/',
    takeaway:
      'Messenger moved from “push a hint, then pull a huge JSON” to snapshot + delta over MQTT, backed by Iris, a totally ordered queue of updates with separate pointers for each consumer (the app and the storage tier) that advance only on success, so an offline phone or a slow disk never blocks real-time delivery. Recent updates come from memory, about a week from the queue’s flash-backed MySQL store, and older history from the disk tier; the result was ~40% less non-media data and ~20% fewer users seeing send errors, i.e. cursor-based sync is both a correctness and a mobile-network efficiency win.',
  },
];

export const supplementaryReadings: Reading[] = [
  {
    title: 'Scaling Push Messaging for Millions of Devices @Netflix',
    source: 'Aroskar · Netflix, QCon NY 2018 (InfoQ, 14 Aug 2018)',
    url: 'https://www.infoq.com/presentations/neflix-push-messaging-scale',
    takeaway:
      'Netflix’s Zuul Push talk on holding millions of device connections. Only the summary, bio and slide/MP3 links were read; no transcript.',
    note: 'Zuul Push details such as randomized connection lifetimes and reconnect herds after forced migrations come from secondary summaries and are not quoted as verified.',
  },
];

export const vendorDocs: { label: string; url: string }[] = [
  {
    label: 'API Gateway WebSocket quotas',
    url: 'https://docs.aws.amazon.com/apigateway/latest/developerguide/apigateway-execution-service-websocket-limits-table.html',
  },
  { label: 'Azure Web PubSub (billing and performance pages)', url: 'https://learn.microsoft.com/en-us/azure/azure-web-pubsub/' },
  { label: 'Firebase Realtime Database limits', url: 'https://firebase.google.com/docs/database/usage/limits' },
  { label: 'Cloud Run WebSockets', url: 'https://docs.cloud.google.com/run/docs/triggering/websockets' },
];

export const notCited =
  'Considered and not cited: Slack “Slack’s Incident on 2-22-22” (a cache-boot cascade and metastability: reserved for M23) · Uber “Next Gen Push Platform on gRPC” (2022) · LinkedIn “Real-Time Presence Platform” (2018) · AppSync Events quotas page (body did not render; all AppSync cells unverified).';
