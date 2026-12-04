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
  options,
  readings,
  supplementaryReading,
  type Reading,
} from './data';

export default function CachingChapter() {
  return (
    <Tabs
      storageKey="mastery-03-caching"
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

const PATTERNS = [
  {
    name: 'Cache-aside (lazy)',
    read: 'App reads cache, on miss reads DB and fills',
    write: 'App writes DB, then deletes (or sets) the key',
    buy: 'Only hot data cached; cache down ≠ writes down',
    pay: 'Set-after-delete race; every code path must invalidate',
  },
  {
    name: 'Read-through',
    read: 'Cache library/proxy loads from DB on miss',
    write: 'Usually paired with write-through or delete',
    buy: 'Single place for coalescing and negative caching',
    pay: 'Library owns DB access; harder to vary per query',
  },
  {
    name: 'Write-through',
    read: 'As read-through',
    write: 'Write goes through the cache to the DB synchronously',
    buy: 'Cache never older than the last write through it',
    pay: 'Write latency += cache; writes that bypass it (bulk jobs, other services) still stale',
  },
  {
    name: 'Write-behind (write-back)',
    read: 'As read-through',
    write: 'Cache acks, flushes to DB asynchronously',
    buy: 'Absorbs write bursts, coalesces counters',
    pay: 'Acked writes lost if the cache node dies before flush; DB is no longer the source of truth',
  },
  {
    name: 'Refresh-ahead / stale-while-revalidate',
    read: 'Serve the cached value past soft TTL while one request refreshes it',
    write: 'n/a',
    buy: 'Hot keys never block on a miss',
    pay: 'Serves bounded-stale data by design; needs a hard TTL backstop',
  },
];

const NAIVE = [
  {
    claim: '“TTL = 1 h on everything.”',
    why: 'If keys were filled together (cache warm-up job, deploy, a node replaced), they expire together. Without jitter the refill demand lands in ~1 s instead of being spread over the TTL. Hit ratio graphs look perfect until exactly one TTL after the event.',
  },
  {
    claim: '“On a miss, just read the DB.”',
    why: 'For a key with arrival rate λ and fill time L, about λ·L requests miss during the fill. A 50k req/s key with a 20 ms query sends ~1,000 identical queries. Under load L grows, which grows the herd: a positive feedback loop.',
  },
  {
    claim: '“On write, update the DB and delete the cache key.”',
    why: 'A reader that missed before the write can read the old row, and finish its SET after the writer’s DELETE. The old value now lives until TTL. With a 24 h TTL that is a day-long stale price, and nothing alerts.',
  },
  {
    claim: '“On write, set the cache to the new value.”',
    why: 'Two concurrent writers can commit in order A, B to the DB and reach the cache in order B, A. Same permanent-until-TTL staleness, and it also caches values from aborted or rolled-back transactions if the set isn’t strictly after commit.',
  },
  {
    claim: '“Invalidate in the service’s write path.”',
    why: 'The bulk import, the admin SQL console, the other service sharing the table, and a transient cache error in the delete (Meta’s 2022 example) all skip it. The DB’s change stream is the only path every write goes through.',
  },
  {
    claim: '“The cache cluster is HA, so the DB can be sized for misses only.”',
    why: 'A node restart, a flush, an engine upgrade or a mod-N resize (M01) makes the cache cold. If the DB can’t take the cold-start miss rate, a cache blip becomes a DB outage (Nygard’s dogpile; Vitillo’s “the cache becomes a dependency you can’t remove”).',
  },
  {
    claim: '“Hot key? Redis does 100k+ ops/s.”',
    why: 'All reads of one key go to one shard’s single command thread. A 1M req/s key needs a per-host L1 or the key replicated under k suffixes. Adding shards does nothing (same lesson as M01, read side).',
  },
  {
    claim: '“Cache misses for unknown ids are fine.”',
    why: 'Lookups for ids that don’t exist (deleted items, enumeration, a buggy client) always miss and always hit the DB unless you cache the negative result with a short TTL.',
  },
];

const TRADEOFFS = [
  {
    title: 'Freshness vs. origin load (TTL, SWR, L1)',
    body: 'Shorter TTL and fewer copies = fresher data and more DB load; L1 caches and SWR cut load by serving bounded-stale data.',
    signal:
      'States an explicit staleness budget per data class (price: seconds, avatar: hours), picks TTL from it, and adds jitter; uses soft TTL + hard TTL rather than one number.',
  },
  {
    title: 'Invalidation correctness vs. complexity',
    body: 'TTL-only → delete-on-write → leases / versioned sets → CDC-driven invalidation. Each step closes a race and adds a moving part.',
    signal:
      'Names the set-after-delete race and closes it with leases or version-conditional sets; moves invalidation to CDC so bypass paths are covered; measures consistency (Meta’s Polaris, Uber’s Compare Cache) instead of assuming it; keeps TTL as the backstop.',
  },
  {
    title: 'Cache as optimisation vs. load-bearing dependency',
    body: 'If the DB can’t survive a 0% hit ratio, the cache is part of the availability design.',
    signal:
      'Sizes the DB (or a shedding/admission policy) for the cold-start miss rate, coalesces misses (single-flight, leases), warms new nodes from a warm pool before taking traffic, and tests with caching disabled.',
  },
];

const LENSES = [
  {
    lens: 'FAANG',
    text: 'Memcache-style leases, a regional invalidation pipeline tailing the DB commit log, and per-host L1 caches to absorb a 1M QPS hot key.',
  },
  {
    lens: 'Data / Infra',
    text: 'A cache is a derived view; invalidate it from the DB’s change stream (CDC), not from application code paths that a bulk job can skip.',
  },
  {
    lens: 'SaaS',
    text: 'Cache-aside on Redis with TTL + jitter covers most needs, but know the set-after-delete race that serves a stale price for a whole TTL.',
  },
];

function CoreTab() {
  return (
    <>
      <Section title="The mental model">
        <Prose>
          <p>
            A cache is a <strong>second copy of the data with no transaction linking it to the first</strong>, placed in
            front of a database that is usually <strong>sized assuming the cache works</strong>. That sentence contains
            both failure families of this chapter:
          </p>
          <ol>
            <li>
              <strong>Correctness:</strong> the copy can diverge (TTL windows, invalidation races, missed invalidation
              paths, L1 copies). The question is never “is it consistent?” but “what is the bound on staleness, and who
              measures it?”
            </li>
            <li>
              <strong>Availability:</strong> once the hit ratio is part of the capacity plan, the cache is{' '}
              <strong>load-bearing</strong>. Losing a node, flushing it, or having many keys expire at once converts
              hits into DB queries faster than the DB can serve them, and DB latency then widens the window in which
              more requests miss on the same key (the dogpile).
            </li>
          </ol>
        </Prose>
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Pattern</th>
                <th className="px-3 py-2 font-medium">Read path</th>
                <th className="px-3 py-2 font-medium">Write path</th>
                <th className="px-3 py-2 font-medium">Buys you</th>
                <th className="px-3 py-2 font-medium">Costs you</th>
              </tr>
            </thead>
            <tbody>
              {PATTERNS.map((r) => (
                <tr key={r.name} className="border-b border-zinc-800/60 align-top last:border-0">
                  <td className="px-3 py-2 font-medium text-zinc-100">{r.name}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.read}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.write}</td>
                  <td className="px-3 py-2 text-emerald-300/90">{r.buy}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.pay}</td>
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
          Scope: every stale read here comes from cache/DB races, TTLs, L1 copies or invalidation lag, never from a
          lagging replica (B1). CDN and edge tiers are M11; retry storms are B2; the mod-N resize and write-salting are
          M01; Kafka/CDC internals are M17/M19.
        </p>
      </Section>

      <Section title="Why naive solutions fail at scale">
        <ol className="space-y-2">
          {NAIVE.map((n, i) => (
            <li key={n.claim} className="flex gap-3 rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-sm">
              <span className="font-mono text-xs leading-5 text-zinc-600">{i + 1}</span>
              <div>
                <p className="font-medium text-zinc-100">{n.claim}</p>
                <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">{n.why}</p>
              </div>
            </li>
          ))}
        </ol>
      </Section>

      <Section title="The 3 trade-offs interviewers actually probe">
        <div className="grid gap-3 md:grid-cols-3">
          {TRADEOFFS.map((t) => (
            <div key={t.title} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
              <p className="text-sm font-medium text-zinc-100">{t.title}</p>
              <p className="mt-1 leading-relaxed text-zinc-400">{t.body}</p>
              <p className="mt-2 leading-relaxed text-zinc-300">
                <span className="text-violet-300">Senior signal: </span>
                {t.signal}
              </p>
            </div>
          ))}
        </div>
      </Section>

      <Section
        title="Break it: Stampede Lab"
        lede="Start with a preset, then change one control and watch the timeline. Also try failing every cache node at default load: does the DB survive a 0% hit ratio? That is the “is your cache load-bearing?” question."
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
        title="Caches across clouds and open source"
        lede="Filter by provider or category, sort by ops burden, expand rows for the quirks."
      >
        <TradeoffMatrix criteria={criteria} options={options} footnote={matrixFootnote} />
      </Section>

      <Section title="AI-systems angle" lede="Where this chapter’s concepts reappear in AI/LLM infrastructure.">
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Concept</th>
                <th className="px-3 py-2 font-medium">Where it shows up</th>
                <th className="px-3 py-2 font-medium">Senior-level gotcha</th>
              </tr>
            </thead>
            <tbody>
              {aiRows.map((r) => (
                <tr key={r.concept} className="border-b border-zinc-800/60 align-top last:border-0">
                  <td className="px-3 py-2 font-medium text-zinc-100">{r.concept}</td>
                  <td className="px-3 py-2 leading-relaxed text-zinc-300">{r.where}</td>
                  <td className="px-3 py-2 leading-relaxed text-zinc-400">{r.gotcha}</td>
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
      title="Review RFC-342"
      lede="A price cache that would cut DB spend by $41k/month. Find the four sentences a Staff reviewer would block it on."
    >
      <DesignDocCritique doc={doc} flaws={flaws} storageKey="mastery-03-caching-rfc342" />
    </Section>
  );
}

// ---------------------------------------------------------------------------

function DrillsTab() {
  return (
    <>
      <Section title="Back-of-the-envelope" lede="Answers validate as you type. Accepts 12000, 12k, 76.7k, 1e3.">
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
      <Section title="Verified reading room" lede={`All URLs were verified on ${READING_VERIFIED_ON}.`}>
        <ol className="space-y-3">
          {readings.map((r, i) => (
            <ReadingCard key={r.url} reading={r} index={i + 1} />
          ))}
        </ol>
      </Section>
      <Section title="Supplementary">
        <ul>
          <ReadingCard reading={supplementaryReading} />
        </ul>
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
          {reading.note && <p className="font-mono text-[10px] break-all text-zinc-600">{reading.note}</p>}
          <p className="mt-2 text-xs leading-relaxed text-zinc-300">
            <span className="text-zinc-500">Takeaway: </span>
            {reading.takeaway}
          </p>
        </div>
      </div>
    </li>
  );
}
