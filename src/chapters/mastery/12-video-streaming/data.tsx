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
// §0 Follow one video & How the mechanics work

export interface FollowStep {
  step: string;
  stage: string;
  title: string;
  detail: string;
  metric: string;
}

export const followSteps: FollowStep[] = [
  {
    step: '01',
    stage: 'Ingest',
    title: 'Resumable multipart upload',
    detail:
      'Creator uploads 2-hour vid_704 (10.8 GB at 12 Mbps) in 8 MiB chunks straight to object storage via pre-signed URLs; cell handoffs resume from the last committed part instead of byte 0.',
    metric: '~1,290 parts · ≤10,000 S3 cap',
  },
  {
    step: '02',
    stage: 'Pipeline',
    title: 'SVE-style GOP split on arrival',
    detail:
      'Before the upload finishes, the preprocessor slices arriving bytes at keyframe (GOP) boundaries into 30 s chunks and routes 360p into the high-priority fast-start queue.',
    metric: '240 chunks/rung · <1 min start',
  },
  {
    step: '03',
    stage: 'Transcode',
    title: 'Spot DAG + write-once + lazy 4K',
    detail:
      'Spot workers encode chunks in parallel into unique attempt keys and drain inside EC2’s 2-min notice; 1440p/2160p wait lazily until vid_704 crosses a view threshold.',
    metric: '30 s tasks · ~0% spot rework',
  },
  {
    step: '04',
    stage: 'Delivery',
    title: 'Atomic manifest + buffer ABR',
    detail:
      'Packager validates segments and flips the HLS/DASH manifest atomically; players start low, ramp via buffer-based ABR, and pull hot head segments from ISP/CDN edge caches.',
    metric: '4 s fMP4 · M11 tiered offload',
  },
];

export type MechanicCategory = 'Ingest' | 'Transcoding' | 'Delivery';

export interface MechanicCard {
  id: string;
  category: MechanicCategory;
  title: string;
  tagline: string;
  definition: string;
  walkthrough: string;
  catch: string;
}

export const mechanics: MechanicCard[] = [
  {
    id: 'resumable-upload',
    category: 'Ingest',
    title: 'Single-PUT vs. Resumable multipart uploads',
    tagline: 'Why flaky mobile uploads never converge without persisted part offsets.',
    definition:
      'A single PUT sends an entire video in one HTTP request—any cell-tower drop restarts from byte 0. Resumable/multipart uploads split the file into numbered chunks persisted in object storage so the app queries the last saved offset and resends only missing bytes.',
    walkthrough:
      'A 30-min, 2.7 GB phone video over a 10 Mbps uplink takes 36 min raw. At 10 drops/hour, one unbroken PUT survives with probability e^(−6) ≈ 0.25% (~99% abandon after 3 tries). Splitting into 8 MiB parts makes each attempt ~6.7 s (>98% single-try success), finishing near 36 min.',
    catch:
      'Object stores enforce part limits: S3 caps multipart uploads at 10,000 parts (5 MiB–5 GiB each) and GCS expires resumable sessions after 1 week. Scale part size dynamically for giant 4K files (e.g., 64 MiB parts for a 100 GB master) and expire abandoned parts with a lifecycle rule.',
  },
  {
    id: 'gop-dag-spot',
    category: 'Transcoding',
    title: 'Whole-file vs. GOP-chunked transcoding DAGs on spot',
    tagline: 'How chunk length controls both exponential spot rework and per-task startup overhead.',
    definition:
      'Instead of assigning one worker to transcode a 2-hour movie per resolution, a DAG splits the source at Group-of-Pictures (GOP) keyframes—independent frames that need no prior context—into short chunks encoded in parallel across cheap spot VMs.',
    walkthrough:
      'Under Poisson spot reclaims at rate θ, an unprotected task of length L costs (e^(θL) − 1)/θ in expectation. A whole-file 2-hour 2160p job (16 worker-hours) at 10%/h reclaims averages ~40 worker-hours (2.5× waste). Splitting into 30 s GOP chunks puts each task under EC2’s 2-min drain notice (L = 0), collapsing reclaim waste.',
    catch:
      'Per-task scheduling and codec startup (~2 s) creates a U-shape: 4 s chunks burn >30% of CPU on startup overhead, while multi-minute chunks burn CPU on spot restarts. Splits must align strictly to GOP keyframes, with audio encoded as a separate track to avoid splice pops.',
  },
  {
    id: 'fast-start-sve',
    category: 'Transcoding',
    title: 'Two-class fast-start queues & SVE upload-pipelining',
    tagline: 'Making a 2-hour video watchable in under a minute even during viral bursts.',
    definition:
      'Rather than waiting for the entire upload to finish and letting 360p wait behind 4K jobs in one FIFO queue, you pipeline chunk encoding as upload parts land (Facebook SVE) and isolate a cheap fast-start rung in a high-priority queue.',
    walkthrough:
      'As vid_704 uploads its first 30 s parts, the preprocessor enqueues 360p tasks into the high-priority lane (backed by a 10% on-demand worker floor) while 720p/1080p wait in the low-priority spot lane. During a 1,500 uploads/min burst, 360p uses a tiny slice of capacity and plays in <1 min (SVE cut time-to-share 2.3×–9.3×).',
    catch:
      'Strict priority starves the low-priority queue if the burst outlasts autoscaling, delaying HD rungs for hours. Pipelining also requires chunk-friendly container framing so the preprocessor doesn’t have to wait for an MP4 moov index written at the very end of the file.',
  },
  {
    id: 'write-once-atomic',
    category: 'Transcoding',
    title: 'Idempotent write-once segment keys + atomic manifest publish',
    tagline: 'Preventing retried spot tasks from serving torn playlists or mismatched segments.',
    definition:
      'Workers never overwrite live segment paths in place or append to live playlists mid-job. Each attempt writes to a unique, immutable key, and players only see the finished rendition after a single atomic manifest pointer swap.',
    walkthrough:
      'Encoders are not bit-for-bit deterministic across retries. If Attempt A writes seg_16.m4s and a retried Attempt B overwrites seg_17.m4s, players glitch on timestamp discontinuities. Writing to /{vid_704}/1080p/{attempt}/seg_n.m4s, validating the full rung, and atomically flipping the playlist pointer makes retries invisible.',
    catch:
      'Failed attempts leave orphaned segments in object storage that silently inflate storage bills unless swept by TTL/lifecycle rules. Stopping two live workers from racing on the same chunk still needs leases/fencing (covered in M15/M16).',
  },
  {
    id: 'lazy-top-rungs',
    category: 'Transcoding',
    title: 'Lazy top-rung encoding for the long tail',
    tagline: 'Why encoding 4K upfront for 0-view uploads destroys unit economics.',
    definition:
      'Most user-generated videos are watched only a few times on phones. Encode the fast-start (360p) and mid ladder (≤720p) at upload, and defer expensive 1080p/1440p/2160p and AV1/HEVC rungs until a video crosses a view threshold.',
    walkthrough:
      'On a 7-rung ladder (~35 Mbps total), 1440p + 2160p consume >70% of encode compute and drive ~290 TB/day of storage at 300 uploads/min. Encoding ≥1080p only for the hot 5% of uploads cuts daily storage growth and monthly compute spend by more than half.',
    catch:
      'Early viewers of a suddenly viral clip temporarily max out at 720p until the lazy DAG finishes (or pay just-in-time encode latency), and you must archive the original high-bitrate mezzanine file in cold storage so new rungs or future codecs can be derived later.',
  },
  {
    id: 'abr-policies',
    category: 'Delivery',
    title: 'Adaptive Bitrate (ABR): fixed vs. throughput vs. buffer-based',
    tagline: 'Why simple buffer fill beats noisy throughput predictors during mobile dips.',
    definition:
      'Video is packaged into short (4 s) segments across multiple bitrates so the player can step quality up or down between segments to avoid stalling while maximizing visual quality.',
    walkthrough:
      'A fixed 16 Mbps top rung stalls every viewer on a 3 Mbps phone link. Throughput-based ABR (picking ~0.8× measured speed) reacts late during a sudden 30 s dip to 20% bandwidth and drains the buffer. Buffer-based ABR (Netflix BBA) starts low (fast startup p90) and maps buffer seconds directly to rung choice—cutting rebuffers 10–20%.',
    catch:
      'At startup the buffer is empty, so buffer-based ABR still needs a low start rung or brief throughput estimate before switching to steady-state buffer control. Adding 4K rungs also expands bytes per title, which reduces CDN cache hit ratios (M11).',
  },
  {
    id: 'isp-vs-cdn-economics',
    category: 'Delivery',
    title: 'ISP-embedded Open Connect prefill vs. pull-through CDN economics',
    tagline: 'How head-vs-tail placement drives cost per 1,000 minutes from $1.00 down to ~$0.09.',
    definition:
      'At multi-Tbps scale, shipping dedicated cache appliances inside residential ISPs and pre-loading the popular catalog head overnight eliminates transit fees, while the long tail falls back to standard pull-through CDN and origin (reusing M11’s Che/H tiered cache math).',
    walkthrough:
      'At 2M concurrent viewers (5 Tbps, 1,620 PB/month), managed list pricing (~$1.00/1,000 min) costs tens of millions per month, whereas committed CDN egress ($0.005/GB) drops unit cost to ~$0.094/1,000 min. Off-peak ISP prefill serves the hot head locally (~10 ms TTFB) without burning peak transit.',
    catch:
      'Prefill depends on popularity forecasting—surprise viral hits still miss to CDN/origin, and cutting the overnight fill path leaves tomorrow’s releases cold. Below ~150M–250M min/month, engineering headcount outweighs per-minute savings.',
  },
];

// ===========================================================================
// §1 brief

export const layers = [
  {
    layer: 'Ingest (upload)',
    question: 'How does a 3 GB file survive a phone moving between cell towers?',
    answer:
      'Resumable / multipart upload: the Upload API creates a session (S3 multipart upload id, or a GCS resumable session URI valid up to one week; verified Dec 2026) and hands back pre-signed URLs so bytes go straight to object storage without proxying through app servers. Part sizes are scaled to stay under provider caps (S3: 5 MiB–5 GiB parts, ≤ 10,000 parts, max object 48.8 TiB; verified Dec 2026), and after a drop the client asks for the last persisted offset and resends only the missing parts.',
  },
  {
    layer: 'Processing (transcoding DAG)',
    question: 'How long until it is playable, and what does a spot reclaim cost?',
    answer:
      'Split the incoming stream at independent GOP (Group of Pictures) keyframes into short chunks, build a per-video task DAG (split → encode chunk × rung → package → publish), and start encoding chunks while the upload is still arriving (Facebook SVE cut time-to-share 2.3×–9.3×; verified Dec 2026). Keep each chunk short enough to finish inside the cloud preemption notice (EC2: 2 minutes; GCE Spot: 120 s if configured, otherwise best-effort ≤ 30 s; verified Dec 2026), and isolate a fast-start 360p rung in a high-priority lane so new videos play quickly even when the fleet is backlogged.',
  },
  {
    layer: 'Outputs & delivery',
    question: 'What does the player fetch, and from where?',
    answer:
      'Every encode attempt writes to immutable, unique segment keys, and the manifest (HLS .m3u8 playlist / DASH .mpd file) is published via one atomic pointer swap once all segments are verified—so a retried spot task can never mix segments from two encodes. The player’s Adaptive Bitrate (ABR) logic picks a rung per 4 s segment; popular head titles sit inside ISP-embedded caches or CDN edge PoPs (M11 Che/H math), while the long tail is served from CDN/origin and often skips encoding top 4K rungs until views justify it.',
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
    why: 'Network drops arrive roughly as a Poisson process, so surviving an unbroken upload shrinks exponentially with duration: a 36-minute upload on a link dropping 10×/hour completes on a single attempt with probability e^(−6) ≈ 0.25%. Whole-file retries almost never finish and waste gigabytes of cellular data; resumable 8 MiB parts turn each attempt into ~7 seconds so expected time stays close to raw transfer time.',
  },
  {
    claim: '“Transcoding is retryable, so run it all on spot.”',
    why: 'Retryable does not mean free. A task of unprotected length T under hourly spot preemption rate θ takes (e^(θT) − 1)/θ in expectation when forced to restart from zero: a 16-hour whole-file 2160p encode at 10% reclaims/hour burns ≈ 2.5× its useful work. Splitting into GOP-aligned chunks shorter than the 2-minute notice window lets workers drain cleanly and cuts lost work near zero.',
  },
  {
    claim: '“Encode the full ladder for everything at upload.”',
    why: 'Total storage and compute scale as rendition count × catalog size, yet most creator uploads sit in the long tail with almost no views. Encode a fast-start rung (360p) and mid ladder (≤720p) immediately, and trigger expensive top rungs (1080p/4K) or extra codecs (HEVC/AV1) lazily once a video crosses a view threshold—or just-in-time on first request.',
  },
  {
    claim: '“Stream segments as they finish into a playlist.”',
    why: 'Multi-threaded video encoders are not bit-for-bit deterministic across retries or different CPU hosts. If a retried task overwrites seg_17.ts in place while a player already cached seg_16.ts from attempt one, mismatched timestamps/GOP boundaries cause glitches or stalls—and appending live to the playlist exposes segments mid-rewrite. Follow DDIA Ch 11’s batch rule: keep task outputs invisible at unique attempt keys until one atomic manifest swap.',
  },
  {
    claim: '“Pick the bitrate from the user’s measured throughput.”',
    why: 'Client throughput estimates are notoriously noisy because TCP congestion control, HTTP chunk gaps, and ABR bitrate switches interfere with each other. Netflix’s buffer-based ABR (picking bitrates from remaining buffer seconds) cut rebuffers 10–20% at the same video quality (verified Dec 2026, Huang et al. 2014), and Stanford’s year-long Puffer trial confirmed complex ML predictors struggle to beat simple buffer controllers in the wild (verified Dec 2026). Starting at the top rung also slows startup and stalls mobile users.',
  },
  {
    claim: '“One fixed ladder for every title.”',
    why: 'Simple animation looks crisp at 1080p in 1 Mbps, while high-motion sports or confetti turns blocky without 6+ Mbps. Per-title (and per-shot) encoding chooses rungs along each clip’s quality-vs-bitrate convex hull (the curve of best visual quality per Mbps); Mux’s ML-predicted hull beat a static ladder on ~84% of a test set (verified Dec 2026). Taught in the brief and matrix; not simulated.',
  },
  {
    claim: '“Pull-through caching is enough for a big premiere.”',
    why: 'On-demand pull-through works for steady catalogs, but during a scheduled premiere millions of viewers hit cold edge caches simultaneously at peak hours. Pre-positioning popular titles inside ISP-embedded caches during off-peak overnight fill windows keeps fill traffic off expensive peak transit and protects origin (Open Connect: Netflix supplies appliances inside ISPs; ISPs supply power, rack space, and connectivity; “nightly content fills”; verified Dec 2026).',
  },
];

export const tradeoffs = [
  {
    title: 'Task granularity vs overhead vs preemption',
    mid: '“Use a queue and workers; retry on failure.”',
    signal:
      'Chunk duration sets three competing costs at once: tiny chunks (4 s) waste CPU on ~2 s per-task startup/scheduling overhead; whole-file tasks lose hours exponentially to spot reclaims ((e^(θL) − 1)/θ); and splitting requires clean GOP keyframe alignment plus separate audio tracks. Pick chunks that fit inside the 2-min preemption notice, enable drain-on-notice, and keep a small on-demand floor for the fast-start lane.',
  },
  {
    title: 'Encode-everything-upfront vs lazy / just-in-time rungs',
    mid: '“Precompute every rendition so playback is fast.”',
    signal:
      'Let the head/tail view distribution decide: eagerly encode the fast-start and mid rungs for all uploads, but encode 1080p/4K and expensive codecs (HEVC/AV1) only for popular titles where bandwidth savings repay the encode cost. Tier cold renditions to cheaper storage—or delete them and re-derive on demand from the archived mezzanine original.',
  },
  {
    title: 'Own the delivery stack vs managed per-minute pricing',
    mid: '“Use a CDN.”',
    signal:
      'Do the unit-economics math per 1,000 minutes delivered: managed platforms list around ~$1.00 per 1,000 minutes (Cloudflare Stream; Mux 1080p after 100k free; verified Dec 2026). At multi-Tbps scale, committed CDN egress at fractions of a cent per GB is ~10× cheaper (~$0.09/1,000 min), and ISP-embedded caches push it lower—but you take on encoding fleets, packaging, DRM, player QA, and 24/7 on-call.',
  },
];

export const alsoInBrief = [
  {
    term: 'HLS vs DASH and CMAF',
    text: 'HLS (Apple) and DASH (open standard) used to require storing two separate copies of every video segment. CMAF (Common Media Application Format) lets you store one set of fragmented MP4 (fMP4) segments and serve two tiny text manifests (.m3u8 and .mpd), halving storage and CDN cache footprint.',
  },
  {
    term: 'DRM and signed playback',
    text: 'The DRM license server is its own high-QPS hot path. Authorize playback via a per-session cookie/token rather than embedding a per-user signature into every segment URL—otherwise every viewer gets a distinct cache key and CDN hit ratio collapses (M11).',
  },
  {
    term: 'Thumbnails, captions and moderation',
    text: 'Run sprite thumbnails, speech-to-text captions, and safety/moderation inference as parallel DAG branches off the source chunks so slow ML stages never block the 360p fast-start rung from going live.',
  },
  {
    term: 'Live streaming',
    text: 'Uses the same bitrate ladder and ABR player, but segments are encoded in real time as frames arrive from RTMP/SRT ingest—turning segment duration into an end-to-end latency budget (LL-HLS/WebRTC details are out of scope here).',
  },
  {
    term: 'Player telemetry',
    text: 'Players emit periodic Quality-of-Experience (QoE) beacons—startup time, rebuffer ratio, bitrate switches—often over WebSocket or SSE; see M08 for scaling millions of persistent client connections.',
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
        “Normalized minutes” means each encoded output minute is multiplied by a complexity factor (codec, resolution, frame
        rate, single- vs. multi-pass quality mode): SD &lt; 720, HD 720–1080, 4K up to 2160, with higher multipliers above
        30/60 fps; reserved queues bill monthly on a 12-month commitment <em>(verified Dec 2026)</em>. A 7-rung ladder with 4K
        HEVC multi-pass easily exceeds 30 normalized minutes per source minute—the managed billing version of “rendition count ×
        catalog”.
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
        The pricing page body was not returned to the fetcher; verify current SD/HD/UHD per-minute rates and quotas before
        shipping.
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
        Azure has no first-party encoding service after June 2024; existing media files stay in the customer’s Blob storage
        account, and Azure Video Indexer (AI analysis) is not retired <em>(verified Dec 2026)</em>. On Azure today, plan for
        Blob Storage + Front Door + a partner encoder.
      </>
    ),
  },
  {
    id: 'mux',
    name: 'Mux Video',
    provider: 'oss',
    category: 'Full video platform',
    values: {
      billing:
        '1080p: input free (basic), $0.03125/min (plus, live); storage $0.003/min-month; delivery $0.001/min after 100k free min/month (verified)',
      ladder: 'Managed; ML-predicted per-title ladders (2018 write-up) (verified)',
      ingest: 'Direct uploads / URL ingest (unverified detail)',
      delivery: 'Included (multi-CDN) (unverified detail)',
      gotcha: 'Priced per minute, not per GB: high-bitrate 4K costs more per minute (verified: 2K/4K higher)',
      ops: 5,
    },
    notes: (
      <>
        Includes 100,000 free delivery minutes and $20 credit per month; published rates are first-tier ceilings (volume contracts
        discount further), with 720p cheaper and 2K/4K higher <em>(verified Dec 2026)</em>. Mux’s per-title ML model—trained on
        ~500 clips via ~140 days of brute-force encodes—predicts the optimal bitrate-vs-quality curve (convex hull) for an hour
        of video in ~1 minute <em>(verified, 2018)</em>.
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
        Storage is metered by video duration rounded up to the nearest second rather than gigabytes; enterprise contracts can
        exceed prepaid storage quotas without hard-blocking uploads <em>(verified Dec 2026)</em>.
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
        Size GOP chunks to finish inside the cloud preemption notice (test in the simulator); GCS resumable chunks must be
        multiples of 256 KiB and sessions expire after a week (HTTP 410 within a week, 404 after){' '}
        <em>(verified Dec 2026)</em>; S3 recommends multipart above ~100 MB <em>(verified Dec 2026)</em>. At YouTube scale,
        custom hardware accelerators (Google’s Video Coding Unit / VCU) shift the cost curve 20–33× over CPU encoding (reading
        4).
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
    text: 'A generated clip flows through the same split → encode → package → publish DAG; because GPU minutes dominate, preemption-safe task sizing (checkpointing every N frames or per chunk) follows the exact same (e^(θL) − 1)/θ rework math with a far higher cost per lost minute.',
  },
  {
    concept: 'Batch video understanding is a DAG branch',
    text: 'Captioning, vector embeddings, and safety moderation sample frames in parallel chunk tasks off the archived mezzanine (source master); they must never block the fast-start 360p lane and must write idempotently keyed by (video_id, chunk, model_version).',
  },
  {
    concept: 'Training data pipelines re-encode at scale',
    text: 'Curating video training datasets decodes and resizes petabytes of raw clips on spot fleets; whole-file jobs on long sources suffer the same exponential spot rework, and custom hardware decode/encode (VCU-style accelerators) dominates fleet cost.',
  },
  {
    concept: 'Adaptive bitrate ideas appear in LLM streaming',
    text: 'Token streaming over flaky mobile links uses the same playout-buffer smoothing logic, and model “ladders” (routing small → large LLMs by latency/cost budget) mirror rendition ladders; Puffer’s lesson that simple buffer-based controllers beat complex learned predictors trained in emulation applies to learned LLM routers too.',
  },
  {
    concept: 'Per-title ladders are learned models',
    text: 'Instead of brute-forcing ~350 trial encodes per video to map its quality-vs-bitrate convex hull, Mux predicts the optimal ladder with an ML video model—an inference step embedded inside a media pipeline, backed by a static fallback ladder when confidence is low.',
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
        A 30-minute phone video at 12 Mbps is ~2.7 GB; on a 10 Mbps mobile uplink that is a 36-minute unbroken request. If the
        connection drops ten times an hour (cell handoffs, Wi-Fi transitions), one attempt survives with probability{' '}
        <code>e^(−6) ≈ 0.25%</code>, so even three whole-file retries still fail ~99% of the time—and each retry re-burns
        gigabytes of the user’s cellular data plan. With a two-hour limit in Context, failure becomes the normal path for long
        uploads.
      </>
    ),
    fix: (
      <>
        Switch to resumable multipart sessions (S3 multipart with part size scaled so total parts stay ≤ 10,000, or GCS
        resumable sessions): persist the upload session ID on the device, ask for the last committed byte offset after a drop,
        and upload only missing parts. Add a bucket lifecycle rule to auto-abort incomplete multipart uploads, and pipeline
        chunk processing as parts arrive instead of waiting for the final byte.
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
        Calling transcoding “safely retryable” hides exponential spot rework. A whole-file 2160p encode of a two-hour video takes
        roughly 16 worker-hours; at a 10%/hour spot reclaim rate, preemption interrupts it almost every run and restarts from
        zero, inflating expected compute to ~2.5× (~40 worker-hours) and delaying 4K delivery by days. Whole-file tasks also
        serialize latency: even the tiny 360p fast-start rung cannot play until a full-file task completes after the full
        upload, breaking the “watchable in minutes” SLA.
      </>
    ),
    fix: (
      <>
        Split each source at GOP (keyframe) boundaries into short chunks (e.g., 30 s) that finish inside EC2’s 2-minute
        preemption notice, encode chunks in parallel across spot workers, and stitch them back. Enable drain-on-notice, keep a
        small (~10%) on-demand worker floor plus a high-priority fast-start lane for 360p, and track wasted worker-minutes as a
        first-class pipeline SLO.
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
        Two encode attempts of the same chunk are not byte-identical (due to multi-threaded rate control and frame timestamps).
        When a retried worker overwrites fixed <code>seg_n.m4s</code> keys in place, a player or CDN edge can cache{' '}
        <code>seg_16</code> from attempt one and fetch <code>seg_17</code> from attempt two, causing playback glitches or stalls.
        Appending segments live to the playlist also exposes entries whose segment file is mid-rewrite—violating DDIA Ch 11’s
        rule that batch task outputs stay invisible until an atomic commit.
      </>
    ),
    fix: (
      <>
        Write every attempt to a unique, write-once object key (
        <code>/{'{video}'}/{'{rendition}'}/{'{attempt-or-hash}'}/seg_n.m4s</code>), validate the full rung (segment count,
        durations, GOP alignment), write a versioned manifest, and publish via one atomic pointer swap. Retries become invisible
        to viewers, and orphaned attempt keys are cleaned up by lifecycle rules (duplicate-execution leases/fencing live in
        M15/M16).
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
        At 300 uploads/minute averaging five minutes, encoding all seven rungs (~35 Mbps summed) adds roughly 290 TB/day to
        standard storage at average load, and the 1440p + 2160p rungs account for over 70% of total encode compute. Because
        creator catalogs are heavy-tailed—most uploads get a handful of mobile views—encoding and storing 4K forever for zero-view
        videos burns both compute and storage budgets with no viewer benefit.
      </>
    ),
    fix: (
      <>
        Eagerly encode only the fast-start and mid rungs (≤ 720p or 1080p) at upload; trigger 1440p/2160p and extra codecs
        (HEVC/AV1) lazily once a video crosses a view threshold (or just-in-time on demand). Apply per-title ladders to the
        popular head, tier cold renditions to infrequent-access storage (or delete and re-derive from the archived mezzanine),
        and track encode + storage cost per minute watched split by head vs. tail.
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
        70% target utilisation → <code>≈ 10,714</code>.
      </li>
      <li>
        Storage: <code>12,000 × 5 × 24 = 1,440,000</code> source-min/day; per minute across all rungs{' '}
        <code>10.4 × 60 / 8 = 78 MB</code>; <code>1.44M × 78 MB ≈ 112 TB/day</code> (archived mezzanine originals extra).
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
        Per 1,000 minutes: <code>1,000 × 2.5 Mbps × 60 / 8 = 18.75 GB × $0.005 ≈ $0.094</code>—roughly a tenth of the ≈ $1.00
        list price per 1,000 minutes delivered on Cloudflare Stream or Mux <em>(verified)</em>. At this scale owning delivery
        wins decisively on unit cost; at 1% of this volume, the managed rate buys an entire media-infra team’s work.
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
        signal:
          'Use resumable multipart uploads and start splitting/encoding chunks as parts arrive (Facebook SVE pattern) instead of waiting for the entire 2-hour file to finish uploading.',
        redFlag: '“Make uploads faster.”',
      },
      {
        criterion: 'Task size vs preemption',
        signal:
          'Split into GOP-aligned chunks shorter than the 2-minute spot notice so expected rework (e^(θL) − 1)/θ stays near zero; enable drain-on-notice while avoiding tiny chunks dominated by ~2 s task startup overhead.',
      },
      {
        criterion: 'Priority',
        signal:
          'Isolate a fast-start rung (360p) in a high-priority lane backed by a small on-demand worker floor; let 1080p/4K rungs and moderation/caption branches run in the low-priority spot queue.',
      },
      {
        criterion: 'Idempotent outputs',
        signal:
          'Write each attempt to unique write-once keys and publish manifests atomically; add higher rungs to the master playlist only after each rung validates.',
      },
      {
        criterion: 'Measurement',
        signal: 'Track time-to-first-playable, per-lane queue wait, and wasted spot worker-minutes as explicit pipeline SLOs.',
      },
    ],
    modelAnswer:
      'Switch to resumable multipart upload and pipeline chunk processing as parts land (SVE-style). Split at GOP boundaries into ~30 s chunks so tasks finish inside the 2-minute spot drain window, route 360p into a high-priority fast-start lane with a small on-demand floor, write segments to unique attempt keys with atomic per-rung manifest swaps, and alert on per-lane queue wait and wasted worker-minutes.',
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
        signal:
          'Managed list price is ~$1 per 1,000 min delivered (~$20k/month today); self-built committed CDN egress is ~10× cheaper per minute, but requires owning encoding, packaging, DRM, player QA, and on-call.',
        redFlag: '“Build because it’s cheaper per GB.”',
      },
      {
        criterion: 'People cost',
        signal:
          'Even two engineers’ loaded salaries outweigh $20k/month—buy now and revisit once managed spend reaches ~$150k–$250k/month or a missing enterprise feature forces a switch.',
      },
      {
        criterion: 'Exit plan',
        signal:
          'Keep raw mezzanine originals and metadata in your own object bucket, avoid vendor-locked player extensions, and negotiate volume tiers as minutes grow 5×/year.',
      },
      {
        criterion: 'Hybrid',
        signal:
          'Recognize intermediate steps rather than an all-or-nothing rewrite: e.g., managed encoding (MediaConvert/Mux) paired with your own committed CDN first.',
      },
      {
        criterion: 'Risk',
        signal: 'Account for vendor deprecation risk (Azure Media Services retired June 2024) by keeping sources portable.',
      },
    ],
    modelAnswer:
      'Buy Mux or Cloudflare Stream today (~$20k/month is far cheaper than dedicating 2+ of your 6 engineers to media infrastructure). Keep raw mezzanine originals and catalog metadata in your own bucket to preserve portability against vendor lock-in or retirements (like Azure Media Services), negotiate volume tiers, and revisit at ~$150k–$250k/month—migrating delivery/CDN first as a hybrid step.',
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
        signal:
          'Picking the starting rung by screen resolution instead of available bandwidth stalls slow mobile links; noisy throughput estimates lag dips, whereas buffer-based ABR (Huang et al.) cuts rebuffers 10–20% at the same bitrate.',
      },
      {
        criterion: 'Ladder design',
        signal:
          'Large jumps between top rungs force harsh stalls; use per-title ladders for the head and cap max rendition by device + network class (cellular vs. Wi-Fi).',
      },
      {
        criterion: 'Startup',
        signal:
          'Start on a low fast-start rung (240p/360p) to keep startup p90 low, ramp up only as the buffer fills, and serve the first segment from edge/ISP caches rather than origin.',
      },
      {
        criterion: 'Evidence',
        signal:
          'Slice QoE telemetry (rebuffer ratio, startup p90) by network class and run randomized live A/B tests—Puffer proved offline simulator wins often fail on real heavy-tailed networks.',
      },
      {
        criterion: 'Delivery',
        signal:
          'Adding heavy 1440p/2160p rungs multiplies bytes per title, shrinking effective cache capacity and lowering edge hit ratios (M11).',
      },
    ],
    modelAnswer:
      'Stop selecting the starting rung by screen size—start low (240p/360p) for fast startup p90 and switch to buffer-based ABR so players step down smoothly during cellular dips. Cap 1440p/2160p by device and network class, use per-title ladders for popular titles so edge caches aren’t diluted by bloated 4K segments (M11), and validate fixes via randomized live A/B tests with rebuffer ratio and startup p90 guardrails.',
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
      explanation: 'Correct: expected spot rework grows exponentially with unprotected task length L as (e^(θL) − 1)/θ, so shrinking tasks below the notice window collapses lost work.',
    },
    {
      id: 'drain',
      text: 'Drain on the 2-minute interruption notice so tasks already near completion finish.',
      correct: true,
      explanation: 'Correct: draining protects the final 2 minutes of every task, reducing its unprotected length L to max(0, task_time − 2 min).',
    },
    {
      id: 'retry',
      text: 'Retry failed tasks immediately with more attempts.',
      explanation: 'Wrong: retrying a whole-file task more times does not shrink how many hours are lost on each preemption.',
    },
    {
      id: 'visibility',
      text: 'Increase the queue’s visibility timeout.',
      explanation: 'Wrong: visibility timeout only controls when a broker re-delivers an unacknowledged message, not when cloud spot VMs reclaim compute.',
    },
    {
      id: 'priority',
      text: 'Move the 360p rung to a priority lane.',
      explanation: 'Wrong: a priority lane improves time-to-first-playable for 360p during spikes, but does not reduce spot reclaim rework on whole-file 4K jobs.',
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
