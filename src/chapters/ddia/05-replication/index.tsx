import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ArchitectureCanvas, DesignDocCritique, ExerciseCard, TradeoffMatrix } from '@/components/lab';
import { Prose, Section } from '@/components/ui/Section';
import { edges, lagCurve, nodes, partitionSevers, simulate } from './canvas';
import { criteria, doc, exercises, flaws, options } from './data';

const MAX_QPS = 60_000;
const curve = lagCurve(MAX_QPS);

export default function ReplicationChapter() {
  return (
    <>
      <Section title="Core ideas">
        <Prose>
          <p>
            A single leader takes every write and streams a log of changes to followers. With{' '}
            <strong>asynchronous</strong> replication the leader acknowledges before followers have the write, which
            keeps writes fast but means followers lag, and anything still in flight is lost if the leader dies.
          </p>
          <p>
            Lag is usually milliseconds, but it is unbounded: load, long transactions, or a network partition stretch it
            to seconds or minutes. Every read-from-replica guarantee (read-your-writes, monotonic reads, consistent
            prefix) is a workaround for that gap.
          </p>
        </Prose>
      </Section>

      <Section
        title="Break it"
        lede="20% of traffic is writes. Push the load toward the leader's ceiling, kill the leader, or cut the replication links and watch what the system reports."
      >
        <ArchitectureCanvas
          title="Single-leader, async replication"
          nodes={nodes}
          edges={edges}
          height={340}
          controls={{
            qps: { min: 0, max: MAX_QPS, step: 1000, initial: 20_000 },
            nodeFailure: true,
            partition: { label: 'Partition leader AZ', severs: partitionSevers },
          }}
          simulate={simulate}
          renderPanel={({ qps }) => (
            <div>
              <p className="mb-2 text-[11px] text-zinc-500">Replication lag vs total load (capped at 10 s)</p>
              <div className="h-40">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={curve} margin={{ top: 4, right: 8, bottom: 0, left: -12 }}>
                    <CartesianGrid stroke="#27272a" vertical={false} />
                    <XAxis
                      dataKey="qps"
                      type="number"
                      domain={[0, MAX_QPS]}
                      tickFormatter={(v: number) => `${v / 1000}k`}
                      stroke="#52525b"
                      fontSize={10}
                    />
                    <YAxis stroke="#52525b" fontSize={10} tickFormatter={(v: number) => `${v}s`} />
                    <Tooltip
                      contentStyle={{ background: '#09090b', border: '1px solid #27272a', fontSize: 11 }}
                      labelFormatter={(v) => `${Number(v).toLocaleString()} QPS`}
                      formatter={(v) => [`${Number(v).toFixed(2)} s`, 'lag']}
                    />
                    <Line type="monotone" dataKey="lag" stroke="#38bdf8" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                    <ReferenceLine x={qps} stroke="#f59e0b" strokeDasharray="3 3" />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        />
      </Section>

      <Section title="Choosing a replicated store" lede="Filter by provider, sort by failover time, expand rows for the gotchas.">
        <TradeoffMatrix
          criteria={criteria}
          options={options}
          footnote="Figures are indicative, for study. Check current provider documentation before relying on them."
        />
      </Section>

      <Section title="Review the RFC" lede="This design passed a team review. Find what a Staff engineer would block it on.">
        <DesignDocCritique doc={doc} flaws={flaws} storageKey="ddia-05-comments-rfc" />
      </Section>

      <Section title="Exercises">
        {exercises.map((ex) => (
          <ExerciseCard key={ex.id} exercise={ex} />
        ))}
      </Section>
    </>
  );
}
