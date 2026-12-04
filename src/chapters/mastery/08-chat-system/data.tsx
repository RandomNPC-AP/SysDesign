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
        (raisable), connection duration <strong>2 h</strong> (not raisable), idle timeout <strong>10 min</strong>, frame{' '}
        <strong>32 KB</strong>, message payload <strong>128 KB</strong> (messages over 32 KB must be split into frames;
        oversize closes the socket with 1009); concurrency has no quota but is “up to 3,600,000” as derived from 500/s × 2
        h. The account-level throttle of 10,000 RPS (burst 5,000) covers HTTP, REST, WebSocket and{' '}
        <strong>callback (<code>@connections</code>) APIs</strong> combined. Interview consequence: a 1M-socket reconnect
        storm at 500/s takes ≥ 33 min regardless of your backend; the 2 h cap means 1/7,200 of sockets reconnect every
        second in steady state (C = 3.6M → 500/s, i.e. the whole quota). Fan-out is yours: N members = N{' '}
        <code>postToConnection</code> calls through that shared 10k RPS.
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
        Managed channel namespaces with WebSocket subscribe and HTTP publish; removes the “store connection ids in DynamoDB
        and loop” pattern. The quotas page did not render when the spec was written: all limits <em>(unverified)</em>;
        check connection and publish quotas before recommending it for &gt; 100k sockets.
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
        Built for device fleets; persistent sessions queue QoS 1 messages for offline clients, which is a ready-made offline
        buffer, but topic fan-out to 10k subscribers is billed per delivered message <em>(unverified)</em>. Good for mobile
        apps that already speak MQTT (Messenger used MQTT for deltas, see Reading Room).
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
        <em>(verified Dec 2026)</em> each unit supports up to <strong>1,000 concurrent connections</strong>; Standard allows
        1, 2, 5, 10, 20, 50 or 100 units (100k connections), Premium goes beyond 100 units; plan for{' '}
        <strong>≤ 80% unit utilisation</strong>. Billing counts <strong>outbound</strong> traffic in{' '}
        <strong>2 KB increments</strong> (100 KB = 50 messages); inbound is free; a 4 KB broadcast to 10 connections counts
        as 22 messages, so <strong>group fan-out multiplies cost</strong> exactly like presence does in the simulator.
        Messages under 1 KB perform like 1 KB. Units are billed by unit-time (scaling for 6 h of a day costs 6/24 of the
        extra units). Premium replicas bill per region separately.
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
        Best when the backend is ASP.NET; serverless mode pairs with Functions. Same 1,000-connections-per-unit model and 2
        KB message counting as Web PubSub <em>(unverified)</em>. Neither service stores history: ordering and catch-up are
        your log.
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
        <em>(verified Dec 2026)</em> a socket is a request, so it is cut at the request timeout (<strong>max 60 min, default
        5 min</strong>); clients <strong>must</strong> reconnect, which makes the timeout a built-in max connection lifetime
        (good for rebalance, bad if every client reconnects in lock-step after a deploy). Up to{' '}
        <strong>1,000 concurrent connections per container</strong>. Any instance with an open WebSocket counts as active
        and is billed with CPU allocated. Session affinity is best effort, so cross-instance fan-out needs Redis pub/sub or
        similar. GCP has no first-party managed WebSocket pub/sub; Firebase is the closest.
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
        The Slack-shaped option: Envoy at the edge terminating TLS, stateful gateway pods, consistent-hash routing to channel
        owners. You own drain (<code>preStop</code> + server-sent “reconnect” with jitter), slow-start for new pods,
        randomized max lifetime, and an admission semaphore. L4 passthrough keeps one long TCP flow per client; an L7 LB
        adds per-message cost but can drain gracefully <em>(unverified per LB product)</em>.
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
        <em>(verified Dec 2026)</em> <strong>200,000 simultaneous connections</strong> per database (Spark plan: 100),
        ~<strong>1,000 writes/s</strong> per database (soft), 64 MB/min written, single SDK write ≤ 16 MB. Presence via{' '}
        <code>.info/connected</code> + <code>onDisconnect</code> is built in, but every listener on a presence path is a
        fan-out; shard across databases above 200k. Fine for an MVP chat; a 50k-member channel listened to by all members is
        the N² preset with a bill.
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
        Clients resume with snapshot + delta and an offline cache, which gives cursor-style catch-up for free, but you pay a
        document read per delivered change per listener <em>(unverified)</em>: fan-out cost is per recipient.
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
        Open-source real-time server; channel history with stream offsets and automatic recovery of missed messages on
        reconnect, presence and join/leave, Redis or NATS for multi-node <em>(unverified feature names)</em>. Closest OSS to
        “managed pub/sub you run yourself”.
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
        Easiest start for Node teams. The Redis adapter is fire-and-forget pub/sub: a node that is down or reconnecting
        misses messages; connection-state recovery is opt-in and short-lived <em>(unverified)</em>. You still need the
        per-channel log and cursors.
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
        BEAM’s process-per-connection model is what Discord and WhatsApp-style systems are built on. Phoenix Presence
        replicates presence as a CRDT across nodes (no single presence server), but it is still a broadcast of joins/leaves
        to everyone in a topic: apply the size threshold <em>(unverified detail)</em>.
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
        MQTT brokers clustering millions of device sessions; QoS and persistent sessions solve offline buffering per client;
        chat ordering per channel still needs a <code>seq</code> in the payload. Gateway draining in MQTT is the broker’s
        cluster-migration feature <em>(unverified)</em>.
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
    text: 'Every LLM chat response is an SSE or WebSocket stream lasting 10–120 s (longer for agents). A gateway deploy that hard-kills pods cuts thousands of in-flight generations; drain windows must exceed the longest stream, and streams should be resumable by event index (the client reconnects with its last received token/event offset, exactly like RAMEN’s seq) rather than regenerated (which burns GPU time).',
  },
  {
    concept: 'Reconnect storms hit GPUs, not auth',
    text: 'If a dropped stream is retried as a new completion, the reconnect herd becomes an inference herd. Make the request id an idempotency key (M07 UUIDv7, generated once client-side) and cache the in-flight result keyed by it.',
  },
  {
    concept: 'KV-cache affinity is session stickiness',
    text: 'Prefix-aware routing pins a conversation to the replica holding its KV cache. It has the same rebalance problem as gateway sockets: new replicas sit cold until conversations end, and a replica loss forces a full “re-bootstrap” (re-prefill of the whole history). Cap affinity (bounded load) and accept some re-prefill.',
  },
  {
    concept: 'Multi-user AI channels need per-channel seq',
    text: 'When several humans and agents post into one thread, the model’s context must be built from one ordered log (per-channel sequence assigned by the channel owner), not from arrival order at different services; tool results reference the seq of the call they answer.',
  },
  {
    concept: 'Presence-like ephemera',
    text: '“Agent is thinking/typing” and partial-token events are transient: never persist them, drop them under load, and never broadcast them to large channels (the N² rule applies to bots too).',
  },
  {
    concept: 'The log feeds retrieval',
    text: 'The message log is the source for embeddings and search over chat history; index asynchronously from the log (CDC is M19), respect retention/deletion (deleted messages must leave the vector index), and partition the index by workspace for tenant isolation.',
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
        One deploy step drops 25% of 3M sockets: 750,000 clients reconnect in the same second, and each reconnect is a token
        check, a handshake and a full boot (channels, unread counts, member presence). If bootstrap handles ~10k/s, the
        first second is 75× over capacity; attempts that time out still cost work, so goodput collapses, and with immediate
        reconnect the retries alone keep load above capacity after the deploy step is over. That is a metastable outage
        caused by a routine deploy, four times per release. The current problem (“we lose messages when a node restarts”)
        becomes “we lose the whole fleet when we deploy”.
      </>
    ),
    fix: (
      <>
        Drain: on SIGTERM stop accepting, then send a server “reconnect” frame to sockets spread over 60–120 s (
        <code>preStop</code> + <code>terminationGracePeriodSeconds</code> longer than the drain). Resume tokens: a reconnect
        carries <code>{'{session_id, last_seq per channel}'}</code> and gets a delta from an external session store, so a
        full boot happens only on token miss. Clients: exponential backoff with full jitter on <em>unplanned</em>{' '}
        disconnects, server-paced on planned ones. An admission semaphore on boot (Discord’s pattern: skip/queue when
        in-flight &gt; limit) and per-pod connection slow-start. Deploy 5% per step.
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
        In a 40,000-member channel with 30% online, one status change is 12,000 deliveries; typing is several changes per
        message. Steady state is already n²·p·φ (40k² × 6/h × 0.3 ≈ 800k deliveries/s from one channel), and when a deploy
        step reconnects 10,000 of its members, offline+online flaps generate 2 × 10k × 12k = 240M deliveries in the minutes
        the fleet is weakest. Discord’s 30k-member guilds took 0.9–2.1 s to publish one event before they rebuilt fan-out.
      </>
    ),
    fix: (
      <>
        Clients subscribe to presence only for users on screen (Slack’s model, ≤ 50–200 per client); large channels show
        counts or lazy-load statuses; typing only for channels the user has open and never above a member threshold; a 30–60
        s grace before publishing “offline” so a reconnect inside it emits nothing; presence events are droppable under load.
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
        A successful <code>write()</code> means the kernel buffered bytes, not that the phone has them: a gateway crash, a
        mobile network drop or a half-open TCP connection loses the message after we have marked it delivered. “Any of the
        recipient’s sockets” also means the laptop ack removes it from the pending queue before the phone ever connects, so
        the phone shows a gap or nothing. The sender sees “delivered” for a message nobody read.
      </>
    ),
    fix: (
      <>
        Drop the per-user pending queue: the per-channel log is the truth, each <strong>device</strong> keeps{' '}
        <code>last_seq</code> per channel, the client acks <code>seq</code> (or a batch watermark) after persisting locally,
        and gateways resend from the first unacked <code>seq</code> on reconnect (RAMEN’s model). Delivery and read receipts
        are per-device/per-user watermarks (<code>delivered_seq</code>, <code>last_read_seq</code>), not per-message rows.
        Clients dedupe by <code>seq</code>; a gap in <code>seq</code> triggers a fetch from the log. Offline devices get an
        M06 push and sync on open.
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
        Gateway CPU tracks message traffic, but the binding resources are sockets, memory (~20 KB per TLS connection in
        LinkedIn’s measurements) and handshakes/s. A pod added at 60% CPU receives no existing sockets: long-lived
        connections stay on the hot pods for hours (8 h socket life → ~13 h to rebalance). Least-connections then sends
        every new socket to the fresh pods, so the next reconnect herd lands on a handful of cold pods whose handshake
        capacity is a fraction of the fleet’s.
      </>
    ),
    fix: (
      <>
        Scale on connections per pod and handshake rate with headroom for a zone loss (survivors hold N+1). Round robin (or
        power-of-two choices) with a per-pod admission cap and slow-start instead of least-connections. A randomized max
        connection lifetime (e.g. 30–60 min, jittered) so the fleet rebalances continuously, and planned reconnects are
        spread rather than synchronized.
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
        Gateways: <code>10,000,000 ÷ 70,000 = 142.9 → 143</code>. Add zone headroom: with 3 zones, survivors must hold
        everything, so 143 × 1.5 ≈ 215 pods (or run at ~47% per pod). Interviewers want this second number.
      </li>
      <li>
        Heartbeats: <code>10M ÷ 30 = 333k/s</code>: more than message traffic. Heartbeats terminate at the gateway (never
        forwarded); presence is derived from socket liveness, not from heartbeat writes to a database.
      </li>
      <li>
        Deliveries: <code>50M × 40 = 2B/day</code>; <code>÷ 86,400 = 23.1k/s</code> average; <code>× 3 = 69.4k sends/s</code>{' '}
        peak; <code>× 8 = 556k deliveries/s</code>. Per gateway: <code>556k ÷ 143 ≈ 3.9k/s</code>, easy; the hard part is
        routing each message to the right gateways (channel → subscribed gateways map), not bandwidth.
      </li>
      <li>
        Storage: <code>2B × 300 B = 600 GB/day</code>; <code>× 3 = 1.8 TB/day</code>, ~660 TB/year before compression:
        retention policy and tiering are part of the design, not an afterthought.
      </li>
      <li>
        Jitter: one gateway = 70k sockets; offered rate must be ≤ <code>0.5 × 20k = 10k/s</code>;{' '}
        <code>70k ÷ 10k = 7 s</code> minimum window (use ~10–30 s with backoff). A whole zone (≈ 3.3M sockets) at the same
        rule needs <code>330 s</code>: zone loss is a capacity-planning event for auth and bootstrap, not just for gateways,
        and resume tokens cut bootstrap cost by ~10–20×.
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
          'Each pod restart drops ~67k sockets; each reconnect = handshake + token + full bootstrap; synchronized retries keep load above capacity.',
        redFlag: '“Deploy at night” as the whole answer.',
      },
      {
        criterion: 'Drain',
        signal: 'Stop accepting, server-paced “reconnect” frames over 60–120 s, grace period longer than the drain, small batches (2–5%).',
      },
      {
        criterion: 'Make reconnect cheap',
        signal: 'Resume token + external session store; client sends last seq per channel; delta catch-up; full boot only on miss.',
      },
      {
        criterion: 'Client policy and admission',
        signal:
          'Backoff with full jitter on unplanned disconnects; admission semaphore on bootstrap/auth; LB slow-start; round robin not least-conn.',
      },
      {
        criterion: 'Presence',
        signal: 'Grace period so planned reconnects emit no offline/online flaps.',
      },
      {
        criterion: 'Verify',
        signal:
          'Metrics: reconnects/s vs admission capacity, resume hit ratio, p99 time-to-reconnected, presence deliveries; game-day a zone loss.',
      },
    ],
    modelAnswer:
      '2% per step (3 pods, ~200k sockets) drained over 120 s → ~1.7k/s per step, well under auth; a ≥ 95% resume hit rate makes bootstrap ~10× cheaper; jittered backoff 1–30 s for crashes; a semaphore caps in-flight boots per bootstrap pod; presence grace 60 s; a deploy of 150 pods takes ~50 steps × ~2.5 min ≈ 2 h: accept it, or blue/green the fleet with server-paced migration.',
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
          'One owner per channel (consistent hash / partition leader) assigns a gapless per-channel seq at append; the message id (Snowflake/UUIDv7, M07) is for uniqueness only.',
        redFlag: '“The client’s timestamp.”',
      },
      {
        criterion: 'Idempotent send',
        signal: 'client_msg_id dedupe at the channel owner so retries don’t create two seqs.',
      },
      {
        criterion: 'Per-device cursor',
        signal:
          'Each device stores last_seq per channel; push is best-effort at-least-once; dedupe by seq; a seq gap triggers a range fetch from the log.',
      },
      {
        criterion: 'Receipts',
        signal:
          'Delivered and read are watermarks (delivered_seq, last_read_seq per user/device per channel); unread = latest_seq − last_read_seq; read on one device clears badges on others via a sync event.',
      },
      {
        criterion: 'Long offline',
        signal:
          'Beyond log retention or too many channels: fall back to a snapshot (latest N per channel + unread counts), like Messenger’s snapshot + delta; push via M06 meanwhile.',
      },
      {
        criterion: 'Failure',
        signal: 'Channel owner failover must not reuse seq (fenced leadership: M15); ordering across channels is not promised.',
      },
    ],
    modelAnswer:
      'Channel servers own channels via a consistent-hash ring (Slack’s CS); append (channel_id, seq) to the log with a uniqueness constraint on (channel_id, client_msg_id); gateways push {channel, seq, msg}; clients ack watermarks every few seconds; on reconnect send {channel: last_seq} for active channels and fetch deltas; inactive channels lazily on open; receipts as watermarks broadcast to the user’s own devices only; a snapshot path for > 7 days offline.',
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
          'Naive cost ≈ n²·p·φ: 100k² × 6/h × 0.3 ≈ 5M deliveries/s from one channel; a reconnect of 10% of members = 2 × 10k × 30k = 600M.',
      },
      {
        criterion: 'Degrade by size',
        signal: 'Exact for 1:1 and small groups; visible-only subscriptions (≤ 50–200 per client) for large; counts or lazy fetch above a threshold.',
      },
      {
        criterion: 'Debounce',
        signal: 'Grace period before “offline”, coalesce status updates per second, drop under load.',
      },
      {
        criterion: 'Typing',
        signal: 'Only for clients with the channel open, aggregated (“several people are typing”), never above a threshold, never persisted.',
      },
      {
        criterion: 'Source of truth',
        signal:
          'Presence from socket liveness on gateways, sharded by user (Slack’s PS), not from heartbeat writes to a DB; tolerate staleness of tens of seconds.',
      },
    ],
    modelAnswer:
      'Subscribe-on-view with a cap; presence servers sharded by user id; gateways batch presence diffs per client every 1–2 s; channels > 1k members show an online count from an approximate counter; a 60 s offline grace; typing limited to channels < 1k members with the channel open.',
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
      explanation: 'Only a client ack proves receipt; RAMEN resends from the first unacked seq.',
    },
    {
      id: 'socket-write',
      text: 'The gateway’s socket write returned successfully, so the message can be removed from the server.',
      explanation: 'Wrong: kernel buffers and half-open connections lose it; the log must keep it.',
    },
    {
      id: 'per-device',
      text: 'Each of the user’s devices tracks its own last_seq per channel, so the phone can be behind the laptop without losing messages.',
      correct: true,
      explanation: 'Per-device cursors make multi-device sync a range read from the log.',
    },
    {
      id: 'row-per-reader',
      text: 'Read receipts are best stored as one row per (message, reader) so group read counts are exact and cheap.',
      explanation:
        'Wrong: that is O(messages × members) writes; a per-(user, channel) last_read_seq watermark gives the same answer for “read up to here” with one write per read event.',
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
