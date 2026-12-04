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

export const layers = [
  {
    layer: 'Ingest (upload)',
    question: 'How does a 3 GB file survive a phone moving between cell towers?',
    answer:
      'Resumable / multipart upload: a session (S3 multipart upload id, GCS resumable session URI valid up to one week; verified Dec 2026), parts sized so the part count fits the provider limit (S3: 5 MiB–5 GiB parts, ≤ 10,000 parts, max object 48.8 TiB; verified Dec 2026), the client asks for the persisted offset and resends only what is missing. Upload directly to object storage with a pre-signed URL; the API never proxies bytes.',
  },
  {
    layer: 'Processing (transcoding DAG)',
    question: 'How long until it is playable, and what does a spot reclaim cost?',
    answer:
      'Split the source into GOP-aligned chunks, build a per-video DAG (split → encode chunk × rung → package → publish), run chunk tasks in parallel while the upload is still arriving (Facebook SVE: 2.3×–9.3× faster time-to-share; verified Dec 2026). Tasks short enough to finish inside the preemption notice (EC2: 2 minutes; GCE Spot: 120 s if configured, otherwise best-effort ≤ 30 s; verified Dec 2026). A high-priority lane for a fast-start rung so something is watchable even when the fleet is behind.',
  },
  {
    layer: 'Outputs & delivery',
    question: 'What does the player fetch, and from where?',
    answer:
      'Write-once, content-addressed segment keys; the manifest (HLS playlist / DASH MPD) is published atomically once its segments exist, so a retried task can never mix two encodes. The player’s ABR picks a rung per segment; the popular head sits in caches near users (ISP-embedded appliances or CDN edge, M11 math), the long tail is served from CDN/origin and may not even have its top rungs encoded.',
  },
];

export const lenses = [
  {
    lens: 'FAANG',
    text: 'Caches embedded inside ISP networks serve the popular head (pre-positioned in off-peak fill windows), the long tail goes to CDN/origin, and rendition count × catalog size drives storage and encode cost.',
  },
  {
    lens: 'Data / Infra',
    text: 'Transcoding is a DAG of batch tasks on preemptible workers; the task size decides how much work a spot reclaim destroys, and outputs must be idempotent (deterministic keys, atomic manifest publish) so retries never corrupt what players fetch.',
  },
  {
    lens: 'SaaS',
    text: 'Use Mux / Cloudflare Stream / MediaConvert; the design question is cost per minute delivered and when owning delivery starts to pay.',
  },
];

export const naive = [
  {
    claim: '“Upload with one PUT and retry on failure.”',
    why: 'Time to a failure is roughly exponential: a 36-minute upload on a link that drops 10×/hour completes on a given attempt with probability e^(−6) ≈ 0.25%. Retrying the whole file never converges; resumable parts make each attempt ~7 seconds long and the expected time ≈ the raw transfer time.',
  },
  {
    claim: '“Transcoding is retryable, so run it all on spot.”',
    why: 'Retryable is not free. A task of length T under preemption rate θ takes (e^(θT) − 1)/θ in expectation when it restarts from zero: a 16-hour 2160p whole-file encode at 10% reclaims/hour takes ≈ 2.5× its work. Chunk the work so each task is shorter than the notice window, and the same fleet loses almost nothing.',
  },
  {
    claim: '“Encode the full ladder for everything at upload.”',
    why: 'Rendition count × catalog size is the storage and compute bill, and most uploads are long-tail videos watched a handful of times. Encode a fast-start rung and the mid ladder at upload; encode top rungs (1080p+ / 4K / extra codecs) when a video crosses a popularity threshold, or just-in-time.',
  },
  {
    claim: '“Stream segments as they finish into a playlist.”',
    why: 'Encoders are not bit-for-bit deterministic across retries or hosts; a retried chunk overwriting seg_17.ts while a player already cached seg_16.ts from the first attempt yields timestamp/GOP discontinuities, and an incrementally appended playlist can reference a segment the retry is mid-way through rewriting. DDIA Ch 11’s rule: task outputs are invisible until the task commits, and committing is atomic.',
  },
  {
    claim: '“Pick the bitrate from the user’s measured throughput.”',
    why: 'Throughput estimates are noisy (TCP, HTTP and ABR interact); Netflix’s buffer-based approach cut rebuffer rate 10–20% at the same video rate (verified Dec 2026, Huang et al. 2014), and a year-long randomised trial found sophisticated schemes struggle to beat a simple buffer-based controller in the wild (verified Dec 2026, Puffer). Starting at the top rung makes startup slow and stalls on mobile.',
  },
  {
    claim: '“One fixed ladder for every title.”',
    why: 'A cartoon looks fine at 1080p and 1 Mbps; a confetti-filled sports shot does not. Per-title (and per-shot) ladders pick rungs on the quality-vs-bitrate convex hull; Mux reports an ML-predicted hull beat a static ladder on ~84% of a test set (verified Dec 2026). Taught in the brief and matrix; not simulated.',
  },
  {
    claim: '“Pull-through caching is enough for a big premiere.”',
    why: 'It works for steady demand; for a scheduled release, pre-positioning the title in ISP caches during the off-peak fill window keeps fill traffic off peak transit and the first viewers off origin (Open Connect: Netflix-supplied appliances inside ISPs, ISP supplies power, space and connectivity; “nightly content fills”; verified Dec 2026).',
  },
];

export const tradeoffs = [
  {
    title: 'Task granularity vs overhead vs preemption',
    mid: '“Use a queue and workers; retry on failure.”',
    signal:
      'Chunk length sets three costs at once: per-task scheduling/startup overhead (tiny chunks waste), work lost per reclaim (long tasks waste exponentially), and stitching complexity (GOP alignment, audio as a separate track). Pick chunks that finish inside the preemption notice; drain on notice; keep a small on-demand floor for the fast-start lane.',
  },
  {
    title: 'Encode-everything-upfront vs lazy / just-in-time rungs',
    mid: '“Precompute every rendition so playback is fast.”',
    signal:
      'The head/tail split decides it: pre-encode the fast-start and mid rungs for all, top rungs and extra codecs (HEVC/AV1) only for videos that will be watched enough to amortise the encode (codec efficiency pays back in egress only on the head); storage tiering for cold renditions; re-derive renditions from the mezzanine instead of keeping everything forever.',
  },
  {
    title: 'Own the delivery stack vs managed per-minute pricing',
    mid: '“Use a CDN.”',
    signal:
      'Compute cost per 1,000 minutes delivered: managed list prices are ≈ $1 per 1,000 minutes (Cloudflare Stream; Mux 1080p after 100k free; verified Dec 2026); at multi-Tbps scale, committed CDN egress at fractions of a cent per GB is ~10× cheaper per minute, and ISP-embedded caches cut it further, but you then own encoding, packaging, DRM, player and on-call.',
  },
];

export const alsoInBrief = [
  { term: 'HLS vs DASH and CMAF', text: 'One set of fMP4 segments, two manifests.' },
  {
    term: 'DRM and signed playback',
    text: 'The license server is a separate hot path; token per session, not per segment URL (cache keys are M11).',
  },
  {
    term: 'Thumbnails, captions and moderation',
    text: 'DAG branches; they never block the fast-start rung.',
  },
  {
    term: 'Live streaming',
    text: 'Same ladder and ABR; segments are produced in real time, so the DAG is a pipeline per stream and latency is a segment-length budget (LL-HLS and RTMP/SRT ingest are out of scope).',
  },
  {
    term: 'Player telemetry',
    text: 'QoE beacons (startup time, rebuffer ratio, bitrate) may ride WebSocket/SSE; see M08 for connection scaling.',
  },
];

// ===========================================================================
// §3 Matrix

export const criteria: TradeoffCriterion[] = [
  { key: 'billing', label: 'Billing unit', description: 'What you pay per' },
  { key: 'ladder', label: 'Ladder / per-title', description: 'Who designs the rendition ladder' },
  { key: 'ingest', label: 'Upload / ingest', description: 'How sources get in, and limits' },
  { key: 'delivery', label: 'Delivery', description: 'Included or bring-your-own CDN' },
  { key: 'gotcha', label: 'Gotcha', description: 'What surprises teams' },
  { key: 'ops', label: 'Ops burden (5 = least)', kind: 'rating' },
];

export const options: TradeoffOption[] = [
  {
    id: 'mediaconvert',
    name: 'AWS Elemental MediaConvert',
    provider: 'aws',
    category: 'Encoding service',
    values: {
      billing:
        'Normalized output minutes: Basic $0.0075 → $0.0038, Professional $0.0120 → $0.0036 per min by volume tier (US East Ohio); multipliers by resolution/codec, e.g. HD AVC 2×, 4K HEVC multi-pass 14× (verified)',
      ladder: 'You define outputs; automated ABR ladder option (unverified)',
      ingest: 'Jobs read from S3',
      delivery: 'Bring your own (CloudFront, M11)',
      gotcha: '10-second minimum per output and per-second billing (verified): many tiny outputs cost more than they look',
      ops: 4,
    },
    notes: (
      <>
        Normalized minutes = output minutes × multiplier (codec, resolution, frame rate, quality mode); SD &lt; 720, HD 720–1080,
        4K up to 2160; higher multipliers above 30/60 fps; reserved queues billed monthly with a 12-month commitment{' '}
        <em>(verified Dec 2026)</em>. A 7-rung ladder with HEVC 4K multi-pass can be &gt; 30 normalized minutes per source
        minute: this is the managed version of “rendition count × catalog”.
      </>
    ),
  },
  {
    id: 'transcoder-api',
    name: 'Google Cloud Transcoder API',
    provider: 'gcp',
    category: 'Encoding service',
    values: {
      billing: 'Per output minute by SD/HD/UHD tier (unverified; pricing page did not load)',
      ladder: 'Job templates / presets (unverified)',
      ingest: 'Jobs read from Cloud Storage',
      delivery: 'Bring your own (Cloud CDN / Media CDN)',
      gotcha: 'Batch only; per-title tuning is yours (unverified)',
      ops: 4,
    },
    notes: (
      <>
        The pricing page body was not returned to the fetcher; tiers and rates must be checked before shipping.
      </>
    ),
  },
  {
    id: 'azure-ams',
    name: 'Azure Media Services (retired)',
    provider: 'azure',
    category: 'Full video platform',
    values: {
      billing: 'Retired 30 June 2024; accounts read-only, then deleted after ~90 days (verified)',
      ladder: 'n/a',
      ingest: 'n/a',
      delivery: 'n/a',
      gotcha:
        'Migration to partners (Bitmovin, MediaKind, Ravnur) or a static HLS/DASH-from-storage tool; Azure Media Player retired too (verified)',
      ops: 1,
    },
    notes: (
      <>
        No first-party encoding service after June 2024; existing assets remain in the customer’s storage account; Azure Video
        Indexer is not retired <em>(verified Dec 2026)</em>. An Azure design is “Blob + Front Door + partner encoder”.
      </>
    ),
  },
  {
    id: 'mux',
    name: 'Mux Video',
    provider: 'oss',
    category: 'Full video platform',
    values: {
      billing: '1080p: input free (basic), $0.03125/min (plus, live); storage $0.003/min-month; delivery $0.001/min after 100k free min/month (verified)',
      ladder: 'Managed; ML-predicted per-title ladders (2018 write-up) (verified)',
      ingest: 'Direct uploads / URL ingest (unverified detail)',
      delivery: 'Included (multi-CDN) (unverified detail)',
      gotcha: 'Priced per minute, not per GB: high-bitrate 4K costs more per minute (verified: 2K/4K higher)',
      ops: 5,
    },
    notes: (
      <>
        100,000 delivery minutes and $20 credit free per month; first-tier rates are a ceiling, volume pricing lower; 720p
        cheaper, 2K/4K higher <em>(verified Dec 2026)</em>. Mux’s per-title model trained on ~500 clips, ~140 days of brute-force
        processing; hull estimate for an hour of video in ~1 minute <em>(verified, 2018)</em>.
      </>
    ),
  },
  {
    id: 'cf-stream',
    name: 'Cloudflare Stream',
    provider: 'oss',
    category: 'Full video platform',
    values: {
      billing: '$5 per 1,000 min stored (prepaid), $1 per 1,000 min delivered; encoding and ingress free (verified)',
      ladder: 'Managed',
      ingest: '30 GB per file cap; storage counted by duration (verified)',
      delivery: 'Included; delivery rounded to 4 s segments (verified)',
      gotcha: 'Out of prepaid storage → uploads and new live streams blocked (verified)',
      ops: 5,
    },
    notes: (
      <>
        Storage billed by duration rounded up to the second; enterprise can exceed quota without interruption{' '}
        <em>(verified Dec 2026)</em>.
      </>
    ),
  },
  {
    id: 'bitmovin',
    name: 'Bitmovin Encoding',
    provider: 'oss',
    category: 'Encoding service',
    values: {
      billing: 'Per output minute (contract) (unverified)',
      ladder: 'Per-title encoding (unverified detail)',
      ingest: 'Any cloud bucket',
      delivery: 'Bring your own',
      gotcha: 'Named Azure Media Services migration partner (verified)',
      ops: 4,
    },
  },
  {
    id: 'ffmpeg-k8s',
    name: 'FFmpeg + Shaka Packager on spot (Kubernetes / Batch)',
    provider: 'oss',
    category: 'Self-hosted',
    values: {
      billing: 'Your compute: spot with 2-min (EC2) or ≤ 30 s / 120 s (GCE) notice (verified)',
      ladder: 'Yours: per-title search costs hundreds of encodes per clip brute force (Mux: ~350) (verified)',
      ingest: 'Your resumable upload service on S3 multipart / GCS sessions (verified limits)',
      delivery: 'Your CDN (M11)',
      gotcha: 'Chunk stitching, determinism, DRM packaging, retries and idempotent outputs are all yours',
      ops: 2,
    },
    notes: (
      <>
        Choose chunk length against the preemption notice (simulator); GCS resumable chunks must be multiples of 256 KiB and
        sessions expire after a week (410 within a week, 404 after) <em>(verified Dec 2026)</em>; S3 recommends multipart above
        ~100 MB <em>(verified Dec 2026)</em>. Hardware acceleration changes the economics at YouTube scale (VCU: 20–33×
        efficiency, reading 4).
      </>
    ),
  },
  {
    id: 'media-cdn',
    name: 'Media CDN (delivery note)',
    provider: 'gcp',
    category: 'Full video platform',
    values: {
      billing: 'Per GB egress (unverified)',
      ladder: 'n/a',
      ingest: 'n/a',
      delivery: 'Large-object/video CDN on Google’s edge (unverified)',
      gotcha: 'Delivery only; pair with an encoder',
      ops: 3,
    },
  },
];

export const matrixFootnote =
  'Indicative; verify against current vendor docs. “verified” = read from vendor docs on the spec date; (unverified) cells need a check before shipping. Mux, Cloudflare Stream and Bitmovin are listed under “oss” as “outside AWS/Azure/GCP”, not because they are open source.';

// ===========================================================================
// §4 AI angle

export interface AiRow {
  concept: string;
  text: string;
}

export const aiRows: AiRow[] = [
  {
    concept: 'Video generation serving is a transcoding DAG with an expensive first node',
    text: 'A generated clip goes through the same split → encode → package → publish DAG; GPU minutes dominate, so preemption-safe task sizing (checkpoint every N frames or per chunk) is the same (e^(θL) − 1)/θ trade-off with a higher cost per lost minute.',
  },
  {
    concept: 'Batch video understanding is a DAG branch',
    text: 'Captioning, embeddings and moderation: frame sampling and embedding run as parallel chunk tasks off the mezzanine; they must not block the fast-start rung (priority lane) and must be idempotent (write embeddings by (video_id, chunk, model_version)).',
  },
  {
    concept: 'Training data pipelines re-encode at scale',
    text: 'Curating video datasets means decoding/resizing petabytes on spot fleets; whole-file tasks on long videos waste the same way; hardware decode/encode (VCU-style accelerators) changes the cost curve.',
  },
  {
    concept: 'Adaptive bitrate ideas appear in LLM streaming',
    text: 'Token streaming over flaky links uses the same playout-buffer reasoning (client buffers tokens, smooths display), and model “ladders” (small → large model routing by budget) mirror rendition ladders; Puffer’s lesson that simple, buffer-based controllers beat clever predictors trained in emulation applies to learned routers too.',
  },
  {
    concept: 'Per-title ladders are learned models',
    text: 'Mux predicts the convex hull with a video model instead of brute-forcing ~350 encodes per clip: an ML inference step inside an infra pipeline, with its own fallback (static ladder) when the model is unsure.',
  },
];

// ===========================================================================
// §5 RFC

export const doc: DesignDoc = {
  title: 'RFC-1207: Creator Video Pipeline v1',
  author: 'Daniel Okafor, Creator Platform',
  status: 'In review',
  date: '2026-12-03',
  reviewers: ['Media Infrastructure', 'Storage', 'Mobile Client'],
  sections: [
    {
      heading: 'Context',
      blocks: [
        {
          type: 'p',
          content: [
            'Creators will upload videos from our mobile and web apps, up to two hours long. ',
            'We expect about 300 uploads a minute at launch, most under ten minutes. ',
            'Our goal is that a new video is watchable within a few minutes of upload.',
          ],
        },
      ],
    },
    {
      heading: 'Upload',
      blocks: [
        {
          type: 'p',
          content: [
            'The app requests a pre-signed URL from the Upload API and sends bytes straight to object storage. ',
            {
              text: 'The original file is sent in a single PUT; if the request fails, the app retries the whole upload up to three times. ',
              flawId: 'single-put-upload',
            },
            'When the upload completes, a storage event starts processing.',
          ],
        },
      ],
    },
    {
      heading: 'Transcoding',
      blocks: [
        {
          type: 'p',
          content: [
            'A DAG builder creates one encode task per rendition, plus thumbnail and caption tasks. ',
            {
              text: 'Each rendition task transcodes the whole source file, and every worker runs on spot instances because transcoding is safely retryable. ',
              flawId: 'whole-file-spot-tasks',
            },
            'Workers pull from a single queue and autoscale on queue depth.',
          ],
        },
      ],
    },
    {
      heading: 'Outputs',
      blocks: [
        {
          type: 'p',
          content: [
            'Workers package HLS segments of four seconds each, using CMAF for compatibility with DASH. ',
            {
              text: 'Segments are written to /{video}/{rendition}/seg_{n}.m4s and appended to the rendition playlist as soon as each one is written, so playback can start early. ',
              flawId: 'in-place-segment-outputs',
            },
            'The master playlist lists every rendition when the first segment of each exists.',
          ],
        },
      ],
    },
    {
      heading: 'Renditions and storage',
      blocks: [
        {
          type: 'p',
          content: [
            'Players use the device screen size to choose a starting rendition. ',
            {
              text: 'Every upload gets the full seven-rung ladder up to 2160p at upload time, and all renditions are kept in standard storage indefinitely. ',
              flawId: 'full-ladder-every-upload',
            },
            'The CDN in front of storage is configured as in RFC-611.',
          ],
        },
      ],
    },
  ],
};

export const flaws: DesignFlaw[] = [
  {
    id: 'single-put-upload',
    title: 'Whole-file single PUT with full restarts',
    severity: 'major',
    category: 'Ingest / resumability',
    comment: (
      <>
        A 30-minute phone video at 12 Mbps is ~2.7 GB; on a 10 Mbps uplink that is a 36-minute request. If the connection drops
        ten times an hour, one attempt succeeds with probability about <code>e^(−6)</code>, a quarter of a percent, and three
        full retries still fail 99% of the time. Each retry also re-sends gigabytes over the user’s data plan. The two-hour
        limit in Context makes this the common case for long videos, not an edge case.
      </>
    ),
    fix: (
      <>
        Use resumable sessions (S3 multipart with part size scaled so parts ≤ 10,000, or GCS resumable sessions): the client
        persists the upload id, asks for the committed offset after a drop and sends only the missing parts. Abort incomplete
        multipart uploads with a lifecycle rule. Start processing as parts land (chunk-aligned) instead of waiting for
        completion.
      </>
    ),
  },
  {
    id: 'whole-file-spot-tasks',
    title: 'One task per rendition over the whole file, all on spot',
    severity: 'critical',
    category: 'Task granularity / preemption',
    comment: (
      <>
        “Retryable” hides the cost. A whole-file 2160p encode of a two-hour source is roughly 16 worker-hours; at a 10% hourly
        reclaim rate it is interrupted most of the time and restarts from zero, so its expected cost is about 2.5× the work, and
        the 4K rendition lands days later. It also serialises latency: the fast 360p rung cannot appear until a whole-file task
        finishes after the whole upload, which breaks the “watchable in minutes” goal for any long video.
      </>
    ),
    fix: (
      <>
        Split at GOP boundaries into chunks that finish inside the 2-minute notice; encode chunks in parallel and concatenate;
        drain on the interruption notice; keep a small on-demand floor and a high-priority lane for the fast-start rung so the
        queue backlog never blocks first playback. Track wasted worker-minutes as a pipeline SLO.
      </>
    ),
  },
  {
    id: 'in-place-segment-outputs',
    title: 'Fixed segment keys and an incrementally appended playlist',
    severity: 'critical',
    category: 'Idempotent outputs / manifest consistency',
    comment: (
      <>
        Two attempts of the same chunk are not byte-identical (encoder threading, timestamps, rate control), and a retried task
        writes the same <code>seg_n</code> key. A player that cached <code>seg_16</code> from attempt one and gets{' '}
        <code>seg_17</code> from attempt two can glitch or stall, CDN caches may hold either version, and appending to the
        playlist as segments are written means the playlist can reference a segment that is still being rewritten. This is
        DDIA’s batch rule broken: outputs must be invisible until the task commits.
      </>
    ),
    fix: (
      <>
        Write each attempt to a unique key (<code>/{'{video}'}/{'{rendition}'}/{'{attempt-or-hash}'}/seg_n</code>), validate the
        rung (segment count, durations, GOP alignment), then publish the rendition playlist and master playlist with one atomic
        pointer swap (write new manifest, then flip a versioned pointer). Retries become invisible; late zombie writes go to
        orphaned keys and are garbage-collected. Lease/fencing of duplicate executions is M15/M16.
      </>
    ),
  },
  {
    id: 'full-ladder-every-upload',
    title: 'Seven rungs for every upload, kept forever',
    severity: 'major',
    category: 'Cost / head vs tail',
    comment: (
      <>
        At 300 uploads a minute averaging five minutes, a seven-rung ladder (~35 Mbps summed) adds about 290 TB a day at average
        load, and the 1440p and 2160p rungs are more than 70% of the encode cost. Most uploads will be watched a few times,
        mostly on phones, so the top rungs are rarely fetched; we pay to encode and store them forever.
      </>
    ),
    fix: (
      <>
        Encode the fast-start and mid rungs (≤ 720p or 1080p) at upload; encode top rungs and extra codecs when a video crosses
        a view threshold (or just-in-time on first request for the tail); use per-title ladders for the head; move cold
        renditions to infrequent-access tiers or delete them and re-derive from the mezzanine. Report storage and encode cost per
        minute delivered, split by head and tail.
      </>
    ),
  },
];

// ===========================================================================
// §6 Drills

export const estimate: EstimationExercise = {
  id: 'mastery-12-video-streaming-platform-sizing',
  kind: 'estimate',
  difficulty: 'core',
  title: 'Size a creator video platform',
  prompt:
    'A creator video platform: peak 20,000 uploads/hour, average 12,000 uploads/hour, mean source length 5 minutes. Ladder: 240p–1080p, bitrates summing to 10.4 Mbps; encoding all rungs costs 4.5 worker-minutes per source minute. Viewing: on average 2 million concurrent viewers at 2.5 Mbps. Committed CDN egress is $0.005/GB. Use a 30-day month. Size the encode fleet, daily storage growth, egress, monthly delivery bill and cost per 1,000 minutes watched.',
  givens: [
    'Peak 20k uploads/h · avg 12k/h · 5 min/upload.',
    'Σ bitrate 10.4 Mbps · 4.5 worker-min per source-min · target 70% utilisation.',
    '2M concurrent × 2.5 Mbps · $0.005/GB · 2,592,000 s/month · 1 GB = 10^9 bytes.',
  ],
  inputs: [
    { id: 'workers', label: 'Encode workers at peak (70% util)', unit: 'workers', answer: 10_714, tolerance: 1.25, hint: 'Source-min per minute × worker-min per source-min ÷ 0.7.' },
    { id: 'tbDay', label: 'Rendition storage added per day', unit: 'TB', answer: 112, tolerance: 1.25, hint: 'Source-min/day × (10.4 Mbps × 60 s ÷ 8).' },
    { id: 'egressTbps', label: 'Average egress', unit: 'Tbps', answer: 5, tolerance: 1.2, hint: 'Viewers × bitrate.' },
    { id: 'monthlyPB', label: 'Delivered per month', unit: 'PB', answer: 1_620, tolerance: 1.25, hint: 'Tbps → bytes/s × seconds.' },
    { id: 'monthlyCost', label: 'Delivery bill per month', unit: '$', answer: 8_100_000, tolerance: 1.3, hint: 'GB × $0.005.' },
    { id: 'per1k', label: 'Cost per 1,000 minutes watched', unit: '$', answer: 0.094, tolerance: 1.3, hint: 'One viewer-minute = 2.5 Mbps × 60 s.' },
  ],
  solution: (
    <ol className="list-decimal space-y-2 pl-4">
      <li>
        Peak source minutes: <code>20,000 × 5 = 100,000/h = 1,667/min</code>; busy workers <code>1,667 × 4.5 = 7,500</code>; at
        70% → <code>≈ 10,714</code>.
      </li>
      <li>
        Storage: <code>12,000 × 5 × 24 = 1,440,000</code> source-min/day; per minute of all rungs{' '}
        <code>10.4 × 60 / 8 = 78 MB</code>; <code>1.44M × 78 MB ≈ 112 TB/day</code> (mezzanine originals extra).
      </li>
      <li>
        Egress: <code>2M × 2.5 Mbps = 5 Tbps</code>.
      </li>
      <li>
        Month: <code>5e12 / 8 × 2,592,000 ≈ 1.62e18 B ≈ 1,620 PB</code>.
      </li>
      <li>
        Bill: <code>1.62e9 GB × $0.005 ≈ $8.1M/month</code>.
      </li>
      <li>
        Per 1,000 minutes: <code>1,000 × 2.5 Mbps × 60 / 8 = 18.75 GB × $0.005 ≈ $0.094</code>, about a tenth of the ≈ $1.00 list
        price per 1,000 minutes delivered at Cloudflare Stream or Mux <em>(verified)</em>. At this volume owning delivery wins on
        unit cost; at 1% of it, the managed price buys an entire team’s worth of work.
      </li>
    </ol>
  ),
};

export const drills: DefendExercise[] = [
  {
    id: 'mastery-12-video-streaming-playable-in-a-minute',
    kind: 'defend',
    difficulty: 'core',
    title: 'Make a two-hour upload watchable in under a minute after the last byte.',
    prompt:
      'Today a long upload becomes watchable hours after it finishes uploading, and the encode fleet runs on spot. Redesign ingest and transcoding.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Pipelining',
        midLevel: '“Add more workers.”',
        signal: 'Resumable upload; chunks are processed as they land (SVE-style), not after completion.',
        redFlag: '“Make uploads faster.”',
      },
      {
        criterion: 'Task size vs preemption',
        signal: 'GOP-aligned chunks shorter than the 2-minute notice; expected cost (e^(θL) − 1)/θ; drain on notice; overhead floor for tiny chunks.',
      },
      {
        criterion: 'Priority',
        signal: 'Fast-start rung in a high-priority lane with an on-demand floor; higher rungs and moderation branches can lag.',
      },
      {
        criterion: 'Idempotent outputs',
        signal: 'Unique keys per attempt, atomic manifest publish; master playlist gains rungs as each is validated.',
      },
      { criterion: 'Measurement', signal: 'Time-to-first-playable and wasted worker-minutes as SLOs; queue wait per lane.' },
    ],
    modelAnswer:
      'Resumable multipart upload, chunk DAG starting on first part, 30 s GOP chunks, fast-start lane with on-demand floor, atomic per-rung publish, per-lane wait SLO.',
  },
  {
    id: 'mastery-12-video-streaming-build-vs-buy-video',
    kind: 'defend',
    difficulty: 'staff',
    title: 'Mux / Cloudflare Stream or build?',
    prompt:
      'A B2B learning platform serves 20 million minutes a month today, growing 5× a year. The team is 6 engineers. Recommend build vs buy and the trigger to revisit.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Unit cost math',
        signal: 'Managed ≈ $1 per 1,000 min delivered → ~$20k/month now; self-built delivery at committed egress is ~10× cheaper per minute but adds encode, packaging, DRM, player, on-call.',
        redFlag: '“Build because it’s cheaper per GB.”',
      },
      {
        criterion: 'People cost',
        signal: 'Even two engineers dominate $20k/month; revisit when managed spend exceeds a team’s cost or a feature is missing.',
      },
      {
        criterion: 'Exit plan',
        signal: 'Keep mezzanines in your own bucket; avoid proprietary player features; contractual volume pricing.',
      },
      {
        criterion: 'Hybrid',
        signal: 'Managed encoding + own CDN, or own encoding (MediaConvert) + managed delivery, as intermediate steps.',
      },
      { criterion: 'Risk', signal: 'Vendor retirement is real (Azure Media Services, June 2024).' },
    ],
    modelAnswer:
      'Buy now, keep originals and metadata portable, review at ~$150–250k/month managed spend or when unit economics per customer break; then move delivery first.',
  },
  {
    id: 'mastery-12-video-streaming-rebuffer-after-ladder-change',
    kind: 'defend',
    difficulty: 'staff',
    title: 'Rebuffering doubled after we added 4K.',
    prompt:
      'After adding 1440p and 2160p rungs and raising the starting rendition by device screen size, mobile rebuffer ratio doubled and startup time rose. Diagnose and fix.',
    minWords: 80,
    rubric: [
      {
        criterion: 'ABR mechanics',
        midLevel: '“Lower the max bitrate.”',
        signal: 'Starting rung chosen by screen, not bandwidth; throughput estimates lag dips; buffer-based selection (Huang et al.) reduces rebuffers at the same rate.',
      },
      { criterion: 'Ladder design', signal: 'Big jumps between rungs; per-title ladders; cap by device and network class.' },
      { criterion: 'Startup', signal: 'Start low, ramp by buffer; first segment from cache (ISP/CDN hit) not origin.' },
      {
        criterion: 'Evidence',
        signal: 'QoE telemetry by network type; randomised A/B (Puffer’s lesson: emulation results do not transfer).',
      },
      {
        criterion: 'Delivery',
        signal: 'Head of catalog cached near users; new rungs reduce cache hit ratio (more bytes per title, M11).',
      },
    ],
    modelAnswer:
      'Start at a low rung and use buffer-based selection, cap top rungs by device/network class, per-title ladder for the head, A/B with rebuffer ratio and startup p90 as guardrails.',
  },
];

export const mcq: MultipleChoiceExercise = {
  id: 'mastery-12-video-streaming-spot-tasks',
  kind: 'mcq',
  difficulty: 'warmup',
  title: 'Cutting spot waste',
  prompt: 'Your 4K encodes run as whole-file tasks on spot instances and waste ~50% of worker time to reclaims. Which changes cut the waste?',
  options: [
    {
      id: 'chunk',
      text: 'Split the source into GOP-aligned chunks short enough to finish within the interruption notice.',
      correct: true,
      explanation: 'Expected rework grows exponentially with the unprotected task length.',
    },
    {
      id: 'drain',
      text: 'Drain on the 2-minute interruption notice so tasks already near completion finish.',
      correct: true,
      explanation: 'The last two minutes of each task become safe.',
    },
    {
      id: 'retry',
      text: 'Retry failed tasks immediately with more attempts.',
      explanation: 'Wrong: more attempts do not reduce work lost per attempt.',
    },
    {
      id: 'visibility',
      text: 'Increase the queue’s visibility timeout.',
      explanation: 'Wrong: changes duplicate-delivery timing, not reclaim losses.',
    },
    {
      id: 'priority',
      text: 'Move the 360p rung to a priority lane.',
      explanation: 'Wrong: improves time-to-first-playable, not the 4K rework.',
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
    title: 'SVE: Distributed Video Processing at Facebook Scale',
    source: 'Huang, Huang, Ananthanarayanan, Goyal, Lloyd et al. · SOSP 2017',
    url: 'https://www.cs.princeton.edu/~wlloyd/papers/sve-sosp17.pdf',
    extra: {
      label: 'Summary read: The Morning Paper (27 Nov 2017)',
      url: 'https://blog.acolyer.org/2017/11/27/sve-distributed-video-processing-at-facebook-scale/',
    },
    takeaway:
      'Facebook replaced a batch pipeline (store, then process, then store) with one that splits uploads into GOPs (on the client where possible), builds a per-video DAG (≈ 153 tasks for a Facebook video, ≈ 18 for Messenger) and processes chunks while the upload is still arriving, cutting time-to-share 2.3×–9.3×. It worked because latency came from batch sequencing, not encoding speed; retries (up to 2 local, then other workers) lifted task success from 99.788% to 99.995%, and high/low priority queues let workers shed low-priority work under overload.',
    note: 'The PDF loads but its text was not extractable at spec time; details come from the linked summary.',
  },
  {
    title: 'A Buffer-Based Approach to Rate Adaptation: Evidence from a Large Video Streaming Service',
    source: 'Huang, Johari, McKeown, Trunnell, Watson · SIGCOMM 2014 (arXiv: “Using the Buffer to Avoid Rebuffers”)',
    url: 'https://arxiv.org/abs/1401.2209',
    takeaway:
      'Netflix and Stanford showed that capacity estimates are unreliable because ABR, HTTP servers and TCP interact, and that choosing the rate from the playback buffer itself cuts rebuffers by 10–20% (abstract: 20% at the same video rate) across experiments with millions of users. Throughput estimation still helps at startup, when the buffer is empty: the design splits into a startup phase and a buffer-driven steady state.',
  },
  {
    title: 'Learning in situ: a randomized experiment in video streaming (Puffer)',
    source: 'Yan, Ayers, Zhu, Fouladi, Hong, Zhang, Levis, Winstein · NSDI 2020',
    url: 'https://www.usenix.org/conference/nsdi20/presentation/yan',
    takeaway:
      'A year-long randomised, blinded trial streamed 38.6 years of video to 63,508 users and found that sophisticated and ML-based ABR schemes that win in emulation struggle to beat a simple buffer-based controller on the real Internet, because network and user behaviour are heavy-tailed. Their winning scheme (Fugu) kept a classical control policy and only learned the transmission-time predictor from live data: measure in production, not in a simulator.',
  },
  {
    title: 'Warehouse-Scale Video Acceleration: Co-design and Deployment in the Wild',
    source: 'Ranganathan, Stodolsky, et al. (Google/YouTube) · ASPLOS 2021',
    url: 'https://research.google/pubs/warehouse-scale-video-acceleration-co-design-and-deployment-in-the-wild/',
    takeaway:
      'YouTube built a video coding unit (VCU) accelerator designed to run inside warehouse-scale clusters under the existing distributed scheduler, and measured 20–33× better efficiency than its well-tuned software baseline in production. It worked because hardware and the distributed transcoding software were co-designed: the system adapts to shifting bottlenecks and failures, which is what makes multi-rung, multi-codec ladders affordable at that scale.',
  },
  {
    title: 'Netflix content distribution through Open Connect',
    source: 'Nihit Tandon (Netflix) · APNIC Blog, 20 June 2018',
    url: 'https://blog.apnic.net/2018/06/20/netflix-content-distribution-through-open-connect/',
    takeaway:
      'Open Connect serves 100% of Netflix video, close to 95% of it over direct connections with residential ISPs, using appliances either at internet exchanges or embedded inside ISPs (hardware free; ISP gives power, space, connectivity). A steering service picks appliances from health, routability and content availability reports (longest prefix, shortest AS path, MED, then geolocation), preferring embedded caches, while peering carries backup, fill and the long tail.',
  },
];

export const supplementaryReadings: Reading[] = [
  {
    title: 'Per-title encoding at scale',
    source: 'Mux, 2018',
    url: 'https://www.mux.com/blog/per-title-encoding-scale',
    takeaway: 'ML-predicted convex hull vs brute-force search of ~350 encodes per clip.',
  },
  {
    title: 'Netflix Open Connect',
    source: 'Netflix partner page',
    url: 'https://openconnect.netflix.com/en/',
    takeaway: 'Embedded appliance programme: hardware from Netflix, power/space/connectivity from the ISP.',
  },
  {
    title: 'Cloudflare Stream pricing',
    source: 'Cloudflare docs',
    url: 'https://developers.cloudflare.com/stream/pricing/',
    takeaway: '$5 per 1,000 min stored, $1 per 1,000 min delivered.',
  },
  {
    title: 'Mux pricing',
    source: 'mux.com',
    url: 'https://www.mux.com/pricing',
    takeaway: 'Per-minute encoding, storage and delivery; 100k free delivery minutes.',
  },
  {
    title: 'AWS Elemental MediaConvert pricing',
    source: 'AWS',
    url: 'https://aws.amazon.com/mediaconvert/pricing/',
    takeaway: 'Normalized output minutes and multipliers.',
  },
  {
    title: 'Amazon S3 multipart upload limits',
    source: 'AWS docs',
    url: 'https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html',
    takeaway: '5 MiB–5 GiB parts, ≤ 10,000 parts, 48.8 TiB max object.',
  },
  {
    title: 'Cloud Storage resumable uploads',
    source: 'Google Cloud docs',
    url: 'https://docs.cloud.google.com/storage/docs/resumable-uploads',
    takeaway: 'Session URIs valid for a week; chunks in multiples of 256 KiB.',
  },
  {
    title: 'EC2 Spot interruption notices',
    source: 'AWS docs',
    url: 'https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/spot-instance-termination-notices.html',
    takeaway: 'Two-minute notice before reclaim.',
  },
  {
    title: 'Compute Engine Spot VMs',
    source: 'Google Cloud docs',
    url: 'https://docs.cloud.google.com/compute/docs/instances/spot',
    takeaway: '120 s if configured, otherwise best-effort ≤ 30 s.',
  },
  {
    title: 'Azure Media Services retirement guide',
    source: 'Microsoft Learn',
    url: 'https://learn.microsoft.com/en-us/azure/media-services/latest/azure-media-services-retirement',
    takeaway: 'Retired 30 June 2024; migration partners and options.',
  },
];

export const notCited =
  'Considered and not cited: Netflix “Per-Title Encode Optimization” (2015; the netflixtechblog.com and medium.com URLs returned 403) · Netflix “Creating Your Own EC2 Spot Market” (2015; only third-party mirrors found) · Open Connect Overview PDF (loads, text not extractable) · Google Cloud Transcoder API pricing (page body not returned).';
