import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check } from 'lucide-react';
import { getChapter } from '@/chapters/registry';
import { Prose, Section } from '@/components/ui/Section';
import { Segmented } from '@/components/ui/controls';
import { Tabs } from '@/components/ui/Tabs';
import { useProgress } from '@/lib/progress';
import { cn } from '@/lib/cn';
import {
  areas,
  baseline,
  ledgerLists,
  lenses,
  moduleFields,
  modules,
  pipeline,
  sources,
  type AreaId,
  type RoadmapModule,
} from './data';

export default function RoadmapBriefer() {
  return (
    <Tabs
      storageKey="mastery-00-roadmap"
      tabs={[
        { id: 'structure', label: 'How It’s Structured', content: <StructureTab /> },
        { id: 'map', label: 'Module Map', content: <MapTab /> },
        { id: 'coverage', label: 'Blind-Spot Coverage', content: <CoverageTab /> },
        { id: 'continuity', label: 'Continuity Rules', content: <ContinuityTab /> },
      ]}
    />
  );
}

const isBuilt = (m: RoadmapModule) => getChapter(m.id) !== undefined;

// ---------------------------------------------------------------------------

function StructureTab() {
  const tier1 = modules.filter((m) => m.tier === 1).length;
  const tier2 = modules.filter((m) => m.tier === 2).length;
  return (
    <>
      <Section title="The plan in one paragraph">
        <Prose>
          <p>
            {modules.length} modules in two tiers. <strong>Tier 1</strong> ({tier1} modules) is the high-ROI interview
            core: the primitives and canonical designs that show up in most Senior loops. <strong>Tier 2</strong> (
            {tier2} modules) goes deeper into storage, consensus, streaming and OLAP, at the depth of L5/L6 rounds and
            real internal RFCs. Modules come in pairs: a <strong>Primitive</strong> teaches one mechanism, and the{' '}
            <strong>Case Study</strong> right after it puts that mechanism under pressure in a full design.
          </p>
        </Prose>
      </Section>

      <Section title="Why Primitive → Case Study pairs" lede="Each pair is one unit: learn the mechanism, then make it fail inside a real system.">
        <div className="grid gap-3 md:grid-cols-[1fr_auto_1fr] md:items-stretch">
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
            <p className="text-sm font-medium text-zinc-100">Primitive</p>
            <p className="mt-1 leading-relaxed text-zinc-400">
              One mechanism in isolation, e.g. sharding. The simulator varies its knobs: partitioning scheme, vnodes,
              skew. You learn the math and the failure shapes.
            </p>
            <p className="mt-2 font-mono text-[11px] text-zinc-500">M01 Sharding, Rebalancing &amp; Hot Partitions</p>
          </div>
          <ArrowRight className="hidden size-3.5 self-center text-zinc-600 md:block" />
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
            <p className="text-sm font-medium text-zinc-100">Case Study</p>
            <p className="mt-1 leading-relaxed text-zinc-400">
              A canonical interview design that leans on the primitive. Its mechanics are reused, not re-derived; the new
              material is everything the primitive doesn’t cover.
            </p>
            <p className="mt-2 font-mono text-[11px] text-zinc-500">M02 Design a Distributed Key-Value Store</p>
          </div>
        </div>
      </Section>

      <Section title="Three lenses on every module" lede="Each module entry has one line per lens. Example lines are from M01.">
        <div className="grid gap-3 md:grid-cols-3">
          {lenses.map((l) => (
            <div key={l.name} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
              <p className="text-sm font-medium text-zinc-100">{l.name}</p>
              <p className="mt-1 text-zinc-400">{l.scope}</p>
              <p className="mt-2 leading-relaxed text-zinc-300">
                <span className="text-zinc-500">M01: </span>
                {l.example}
              </p>
            </div>
          ))}
        </div>
      </Section>

      <Section
        title="Source canon: synthesized by topic"
        lede="No module follows one book’s table of contents; each cites 2–4 exact chapters across these."
      >
        <Table
          head={['Reference', 'Authors', 'What it contributes']}
          rows={sources.map((s) => [
            <span className="font-medium text-zinc-100">{s.title}</span>,
            <span className="text-zinc-400">{s.authors}</span>,
            <span className="text-zinc-300">{s.role}</span>,
          ])}
        />
      </Section>

      <Section title="What every module entry contains">
        <Table
          head={['Field', 'Purpose']}
          rows={moduleFields.map((f) => [
            <span className="font-medium whitespace-nowrap text-zinc-100">{f.field}</span>,
            <span className="text-zinc-300">{f.purpose}</span>,
          ])}
        />
      </Section>

      <Section title="From roadmap entry to built chapter">
        <ol className="grid gap-2 md:grid-cols-5">
          {pipeline.map((p, i) => (
            <li key={p.step} className="rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-xs">
              <p className="font-mono text-[11px] text-zinc-600">{i + 1}</p>
              <p className="font-medium text-zinc-100">{p.step}</p>
              <p className="mt-0.5 leading-relaxed text-zinc-400">{p.detail}</p>
            </li>
          ))}
        </ol>
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------

type TierFilter = 'all' | '1' | '2';
type StatusFilter = 'all' | 'built' | 'planned';

function MapTab() {
  const { isComplete } = useProgress();
  const [tier, setTier] = useState<TierFilter>('all');
  const [area, setArea] = useState<AreaId | 'all'>('all');
  const [status, setStatus] = useState<StatusFilter>('all');

  const pairs = useMemo(() => {
    const out: [RoadmapModule, RoadmapModule][] = [];
    for (let i = 0; i + 1 < modules.length; i += 2) out.push([modules[i], modules[i + 1]]);
    return out;
  }, []);

  const matches = (m: RoadmapModule) =>
    (tier === 'all' || String(m.tier) === tier) &&
    (area === 'all' || m.primary.includes(area) || m.also.includes(area)) &&
    (status === 'all' || (status === 'built') === isBuilt(m));

  const visible = pairs.filter(([a, b]) => matches(a) || matches(b));
  const built = modules.filter(isBuilt).length;
  const done = modules.filter((m) => isComplete(m.id)).length;

  return (
    <>
      <Section title="Progress" lede="Built = registered in the lab. Completed = you ticked it on the chapter page.">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Built" value={`${built} / ${modules.length}`} />
          <Stat label="Completed" value={`${done} / ${modules.length}`} />
          {([1, 2] as const).map((t) => {
            const inTier = modules.filter((m) => m.tier === t);
            return (
              <Stat key={t} label={`Tier ${t} built`} value={`${inTier.filter(isBuilt).length} / ${inTier.length}`} />
            );
          })}
        </div>
      </Section>

      <Section title="Module map" lede="Filter by tier, blind-spot area or status. Built modules link to their chapter.">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
          <Segmented
            label="Tier"
            value={tier}
            onChange={setTier}
            options={[
              { value: 'all', label: 'All' },
              { value: '1', label: 'Tier 1' },
              { value: '2', label: 'Tier 2' },
            ]}
          />
          <Segmented
            label="Status"
            value={status}
            onChange={setStatus}
            options={[
              { value: 'all', label: 'All' },
              { value: 'built', label: 'Built' },
              { value: 'planned', label: 'Planned' },
            ]}
          />
          <Segmented<AreaId | 'all'>
            label="Area"
            value={area}
            onChange={setArea}
            options={[{ value: 'all', label: 'All' }, ...areas.map((a) => ({ value: a.id, label: a.label }))]}
          />
        </div>

        <div>
          <p className="mb-2 text-xs text-zinc-500">Baseline: built before the track; every module treats these as known.</p>
          <div className="grid gap-2 md:grid-cols-2">
            {baseline.map((m) => (
              <ModuleCard key={m.id} m={m} complete={isComplete(m.id)} />
            ))}
          </div>
        </div>

        {([1, 2] as const).map((t) => {
          const tierPairs = visible.filter(([a]) => a.tier === t);
          if (tierPairs.length === 0) return null;
          return (
            <div key={t}>
              <p className="mb-2 text-sm font-medium text-zinc-100">
                {t === 1 ? 'Tier 1: High-ROI Interview Core' : 'Tier 2: Staff & Workplace Deep-Dives'}
              </p>
              <div className="space-y-2">
                {tierPairs.map(([p, c]) => (
                  <div key={p.id} className="grid gap-2 md:grid-cols-[1fr_auto_1fr] md:items-stretch">
                    <ModuleCard m={p} complete={isComplete(p.id)} dim={!matches(p)} />
                    <ArrowRight className="hidden size-3.5 self-center text-zinc-600 md:block" />
                    <ModuleCard m={c} complete={isComplete(c.id)} dim={!matches(c)} />
                  </div>
                ))}
              </div>
            </div>
          );
        })}
        {visible.length === 0 && <p className="text-xs text-zinc-500">No modules match these filters.</p>}
      </Section>
    </>
  );
}

function ModuleCard({ m, complete, dim }: { m: RoadmapModule; complete: boolean; dim?: boolean }) {
  const built = isBuilt(m);
  const body = (
    <>
      <div className="flex items-center gap-2">
        <span className="font-mono text-[11px] text-zinc-500 tabular-nums">{m.code}</span>
        <span className="text-[11px] text-zinc-500">{m.type}</span>
        {m.pairsWith && <span className="font-mono text-[11px] text-zinc-600">↔ {m.pairsWith}</span>}
        <span className="ml-auto flex items-center gap-1.5">
          {complete && (
            <span className="flex items-center gap-0.5 text-[11px] text-emerald-300">
              <Check className="size-3.5" /> Done
            </span>
          )}
          <span
            className={cn(
              'rounded border px-1.5 py-px text-[10px]',
              built ? 'border-emerald-500/40 text-emerald-300' : 'border-zinc-700 text-zinc-500',
            )}
          >
            {built ? 'Built' : 'Planned'}
          </span>
        </span>
      </div>
      <p className={cn('mt-1 text-sm font-medium', built ? 'text-sky-300' : 'text-zinc-100')}>{m.title}</p>
      <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">{m.focus}</p>
      <p className="mt-1 font-mono text-[10px] text-zinc-600">{m.id}</p>
    </>
  );
  const cls = cn(
    'block rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 transition-opacity',
    built && 'hover:border-zinc-700',
    dim && 'opacity-40',
  );
  return built ? (
    <Link to={`/chapter/${m.id}`} className={cls}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2">
      <p className="text-[11px] text-zinc-500">{label}</p>
      <p className="font-mono text-lg text-zinc-100 tabular-nums">{value}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------

function CoverageTab() {
  return (
    <>
      <Section
        title="Your five blind spots, by module"
        lede="Every mandatory area has at least one Primitive that owns it and several Case Studies that exercise it."
      >
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Area</th>
                {modules.map((m) => (
                  <th key={m.id} className="px-1 py-2 text-center font-mono font-medium tabular-nums" title={m.title}>
                    {m.code.slice(1)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {areas.map((a) => (
                <tr key={a.id} className="border-b border-zinc-800/60 last:border-0">
                  <td className="px-3 py-2">
                    <p className="font-medium whitespace-nowrap text-zinc-100">{a.label}</p>
                    <p className="text-[11px] text-zinc-500">{a.scope}</p>
                  </td>
                  {modules.map((m) => {
                    const primary = m.primary.includes(a.id);
                    const also = m.also.includes(a.id);
                    return (
                      <td
                        key={m.id}
                        className="px-1 py-2 text-center font-mono"
                        title={primary ? `${m.code} owns this area` : also ? `${m.code} exercises this area` : undefined}
                      >
                        {primary ? (
                          <span className="font-semibold text-zinc-100">P</span>
                        ) : also ? (
                          <span className="text-zinc-500">·</span>
                        ) : null}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-[11px] text-zinc-500">
          <span className="font-mono font-semibold text-zinc-100">P</span> primary module ·{' '}
          <span className="font-mono text-zinc-500">·</span> also exercised in. Column headers are module numbers (hover
          for titles).
        </p>
      </Section>

      <Section title="Where each area is owned">
        <Table
          head={['Area', 'Primary modules', 'Also exercised in']}
          rows={areas.map((a) => [
            <span className="font-medium whitespace-nowrap text-zinc-100">{a.label}</span>,
            <span className="font-mono text-zinc-300">
              {modules.filter((m) => m.primary.includes(a.id)).map((m) => m.code).join(', ')}
            </span>,
            <span className="font-mono text-zinc-400">
              {modules.filter((m) => m.also.includes(a.id)).map((m) => m.code).join(', ')}
            </span>,
          ])}
        />
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------

function ContinuityTab() {
  return (
    <>
      <Section
        title="The overlap rule"
        lede="Later modules must not re-teach a mechanism, reuse an RFC flaw or repeat a reading from an earlier one."
      >
        <Prose>
          <p>
            Every module entry has an <strong>Overlap boundary</strong>, and every <code>/new-chapter-spec</code> command
            carries it. A Case Study uses its Primitive’s mechanics as given. When a topic recurs, it comes back on a{' '}
            <strong>different axis</strong>: Spanner returns in M17 for its 2PC cost, not for the replication RPO already
            covered in B2.
          </p>
        </Prose>
      </Section>

      <Section
        title="The Continuity Ledger"
        lede="Kept in ROADMAP.md and updated after every spec, so the next spec knows what is already taken."
      >
        <Table
          head={['List', 'Why it exists']}
          rows={ledgerLists.map((l) => [
            <span className="font-medium whitespace-nowrap text-zinc-100">{l.name}</span>,
            <span className="text-zinc-300">{l.why}</span>,
          ])}
        />
      </Section>

      <Section title="Repo conventions">
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-zinc-300">
          <li>
            Modules live in their own book group, <code className="font-mono text-zinc-100">mastery</code>, because
            each one draws on several books.
          </li>
          <li>
            Spec slug = chapter id: <code className="font-mono text-zinc-100">content/mastery-01-partitioning/spec.md</code>{' '}
            builds chapter <code className="font-mono text-zinc-100">mastery-01-partitioning</code>. Exercise ids and
            critique storage keys use the same prefix.
          </li>
          <li>
            DDIA citations use 2nd-edition chapter numbers (Ch 4 Storage, 6 Replication, 7 Sharding, 8 Transactions, 9
            Trouble with Distributed Systems, 10 Consistency &amp; Consensus, 11 Batch, 12 Streams).
          </li>
          <li>Numbers in specs and simulators are marked indicative; simulator math never renders Infinity or NaN.</li>
        </ul>
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-zinc-800">
      <table className="w-full text-left text-xs">
        <thead className="border-b border-zinc-800 text-zinc-500">
          <tr>
            {head.map((h) => (
              <th key={h} className="px-3 py-2 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-zinc-800/60 align-top last:border-0">
              {r.map((c, j) => (
                <td key={j} className="px-3 py-2 leading-relaxed">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
