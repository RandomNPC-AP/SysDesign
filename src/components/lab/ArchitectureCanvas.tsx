import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  Database,
  Globe,
  HardDrive,
  Laptop,
  ListOrdered,
  RotateCcw,
  Server,
  Shuffle,
  Unplug,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/cn';

// ---------------------------------------------------------------------------
// Public types

export type NodeKind = 'client' | 'lb' | 'service' | 'cache' | 'db' | 'queue' | 'storage' | 'external';
/** `critical` = alive but dangerous (e.g. a second leader in split brain): rose, not struck through. */
export type NodeHealth = 'healthy' | 'degraded' | 'critical' | 'down';
export type EdgeState = 'active' | 'idle' | 'severed';
export type MetricTone = 'neutral' | 'ok' | 'warn' | 'bad';

export interface CanvasNode {
  id: string;
  label: string;
  kind: NodeKind;
  /** Position of the node's centre, as a percentage of canvas width (0–100). */
  x: number;
  /** Position of the node's centre, as a percentage of canvas height (0–100). */
  y: number;
  /** Small secondary line, e.g. "us-east-1a" or "leader". */
  sublabel?: string;
  /** If set, default utilisation = qps / capacityQps, and the node degrades above 80%. */
  capacityQps?: number;
  /** Whether clicking the node toggles failure. Default true (when controls.nodeFailure is on). */
  failable?: boolean;
}

export interface CanvasEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  /** Draws the edge dashed, for async replication, queues, fire-and-forget calls. */
  async?: boolean;
}

/** The user-controlled state, passed to `simulate`. */
export interface CanvasSimState {
  qps: number;
  failedNodeIds: string[];
  partitioned: boolean;
}

export interface NodeStatus {
  health: NodeHealth;
  /** 0–1+. Rendered as a bar under the node. */
  utilization?: number;
  /** Short status text shown on the node, e.g. "lag 4.2s". */
  note?: string;
}

export interface EdgeStatus {
  state: EdgeState;
  /** Overrides the static edge label, e.g. live lag or throughput. */
  label?: string;
}

export interface CanvasMetric {
  label: string;
  value: string;
  tone?: MetricTone;
  /** Tooltip on the metric, for caveats ("≠ linearizable"). */
  hint?: string;
}

/** Decorative dashed box behind nodes, e.g. a region or AZ. Coordinates are % of canvas. */
export interface CanvasGroup {
  id: string;
  label: string;
  /** Top-left corner, % of width / height. */
  x: number;
  y: number;
  /** Size, % of width / height. */
  w: number;
  h: number;
}

/** What `simulate` returns. Everything is optional; omitted values fall back to defaults. */
export interface SimulationResult {
  nodes?: Record<string, Partial<NodeStatus>>;
  edges?: Record<string, Partial<EdgeStatus>>;
  metrics?: CanvasMetric[];
  /** Human-readable consequences of the current state, newest concern first. */
  events?: string[];
}

/** Fully resolved simulation, passed to `renderPanel`. */
export interface ResolvedSimulation {
  nodes: Record<string, NodeStatus>;
  edges: Record<string, EdgeStatus>;
  metrics: CanvasMetric[];
  events: string[];
}

export interface ArchitectureCanvasControls {
  /** Show a load slider. */
  qps?: { min: number; max: number; initial: number; step?: number; unit?: string };
  /** Allow clicking nodes to fail / recover them. */
  nodeFailure?: boolean;
  /** Show a partition toggle that severs the listed edge ids. */
  partition?: { label?: string; severs: string[] };
}

export interface ArchitectureCanvasProps {
  title?: string;
  description?: ReactNode;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  controls?: ArchitectureCanvasControls;
  /** Canvas height in px. Default 360. */
  height?: number;
  /** Pure function from control state to node/edge status and metrics. */
  simulate?: (state: CanvasSimState) => SimulationResult;
  /** Extra content under the canvas that reacts to state, e.g. a Recharts chart. */
  renderPanel?: (state: CanvasSimState, sim: ResolvedSimulation) => ReactNode;
  /** Region / AZ boxes drawn behind the nodes. */
  groups?: CanvasGroup[];
  /** Chapter-owned controls rendered under the built-in control bar (mode switches, drawers). */
  extraControls?: ReactNode;
  /** Controlled mode: pass with `onStateChange` to drive load / failures / partition from outside (presets). */
  state?: CanvasSimState;
  onStateChange?: (state: CanvasSimState) => void;
  /** Called after the built-in Reset button resets the canvas state; reset chapter params here. */
  onReset?: () => void;
}

// ---------------------------------------------------------------------------

const NODE_W = 128;
const NODE_H = 52;

const KIND_ICON: Record<NodeKind, LucideIcon> = {
  client: Laptop,
  lb: Shuffle,
  service: Server,
  cache: Zap,
  db: Database,
  queue: ListOrdered,
  storage: HardDrive,
  external: Globe,
};

const TONE_CLASS: Record<MetricTone, string> = {
  neutral: 'text-zinc-100',
  ok: 'text-emerald-400',
  warn: 'text-amber-400',
  bad: 'text-rose-400',
};

export function ArchitectureCanvas({
  title,
  description,
  nodes,
  edges,
  controls = {},
  height = 360,
  simulate,
  renderPanel,
  groups = [],
  extraControls,
  state: controlledState,
  onStateChange,
  onReset,
}: ArchitectureCanvasProps) {
  const initialQps = controls.qps?.initial ?? 0;
  const [internalState, setInternalState] = useState<CanvasSimState>({
    qps: initialQps,
    failedNodeIds: [],
    partitioned: false,
  });
  const state = controlledState ?? internalState;
  const { qps, partitioned } = state;

  const update = (patch: Partial<CanvasSimState>) => {
    const next = { ...state, ...patch };
    if (!controlledState) setInternalState(next);
    onStateChange?.(next);
  };

  const sim = useMemo(
    () => resolveSimulation(state, nodes, edges, controls.partition?.severs ?? [], simulate),
    [state, nodes, edges, controls.partition?.severs, simulate],
  );

  const containerRef = useRef<HTMLDivElement>(null);
  const width = useElementWidth(containerRef);

  const pos = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>();
    for (const n of nodes) map.set(n.id, { x: (n.x / 100) * width, y: (n.y / 100) * height });
    return map;
  }, [nodes, width, height]);

  // Opposite-direction edge pairs (a→b and b→a) are drawn side by side instead of on top of each other.
  const offsets = useMemo(() => {
    const keys = new Set(edges.map((e) => `${e.from}|${e.to}`));
    const map = new Map<string, { dx: number; dy: number }>();
    for (const e of edges) {
      const a = pos.get(e.from);
      const b = pos.get(e.to);
      if (!a || !b || !keys.has(`${e.to}|${e.from}`)) continue;
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      map.set(e.id, { dx: (-(b.y - a.y) / len) * 6, dy: ((b.x - a.x) / len) * 6 });
    }
    return map;
  }, [edges, pos]);

  const toggleNode = (node: CanvasNode) => {
    if (!controls.nodeFailure || node.failable === false) return;
    const failed = state.failedNodeIds;
    update({
      failedNodeIds: failed.includes(node.id) ? failed.filter((id) => id !== node.id) : [...failed, node.id],
    });
  };

  const reset = () => {
    update({ qps: initialQps, failedNodeIds: [], partitioned: false });
    onReset?.();
  };

  const hasControls = Boolean(controls.qps || controls.nodeFailure || controls.partition);

  return (
    <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/40">
      {(title || description) && (
        <div className="border-b border-zinc-800 px-4 py-3">
          {title && <h3 className="text-sm font-semibold text-zinc-100">{title}</h3>}
          {description && <p className="mt-0.5 text-xs text-zinc-400">{description}</p>}
        </div>
      )}

      {hasControls && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-zinc-800 px-4 py-2 text-xs">
          {controls.qps && (
            <label className="flex items-center gap-3 text-zinc-400">
              <span>Load</span>
              <input
                type="range"
                min={controls.qps.min}
                max={controls.qps.max}
                step={controls.qps.step ?? 1}
                value={qps}
                onChange={(e) => update({ qps: Number(e.target.value) })}
                className="w-48 accent-sky-500"
              />
              <span className="w-28 font-mono text-zinc-100 tabular-nums">
                {qps.toLocaleString()} {controls.qps.unit ?? 'QPS'}
              </span>
            </label>
          )}

          {controls.partition && (
            <button
              type="button"
              onClick={() => update({ partitioned: !partitioned })}
              aria-pressed={partitioned}
              className={cn(
                'flex items-center gap-1.5 rounded border px-2 py-1 transition-colors',
                partitioned
                  ? 'border-rose-500/60 bg-rose-500/10 text-rose-300'
                  : 'border-zinc-700 text-zinc-300 hover:border-zinc-500',
              )}
            >
              <Unplug className="size-3.5" />
              {controls.partition.label ?? 'Network partition'}
            </button>
          )}

          {controls.nodeFailure && <span className="text-zinc-500">Click a node to fail / recover it</span>}

          <button
            type="button"
            onClick={reset}
            className="ml-auto flex items-center gap-1 text-zinc-500 hover:text-zinc-200"
          >
            <RotateCcw className="size-3.5" /> Reset
          </button>
        </div>
      )}

      {extraControls && <div className="border-b border-zinc-800 px-4 py-2 text-xs">{extraControls}</div>}

      <div ref={containerRef} className="relative" style={{ height }}>
        {width > 0 && (
          <>
            {groups.map((g) => (
              <div
                key={g.id}
                className="pointer-events-none absolute rounded-lg border border-dashed border-zinc-800"
                style={{
                  left: (g.x / 100) * width,
                  top: (g.y / 100) * height,
                  width: (g.w / 100) * width,
                  height: (g.h / 100) * height,
                }}
              >
                <span className="absolute top-1 right-2 font-mono text-[10px] text-zinc-600">{g.label}</span>
              </div>
            ))}
            <svg className="absolute inset-0" width={width} height={height} aria-hidden>
              <defs>
                {(['active', 'idle', 'severed'] as const).map((s) => (
                  <marker
                    key={s}
                    id={`arrow-${s}`}
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M0,0 L10,5 L0,10 z" className={EDGE_FILL[s]} />
                  </marker>
                ))}
              </defs>
              {edges.map((edge) => {
                const a = pos.get(edge.from);
                const b = pos.get(edge.to);
                if (!a || !b) return null;
                const status = sim.edges[edge.id];
                const off = offsets.get(edge.id) ?? { dx: 0, dy: 0 };
                const [x1, y1] = clipToBox(b, a).map((v, i) => v + (i === 0 ? off.dx : off.dy));
                const [x2, y2] = clipToBox(a, b).map((v, i) => v + (i === 0 ? off.dx : off.dy));
                return (
                  <line
                    key={edge.id}
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    strokeWidth={1.5}
                    strokeDasharray={edge.async || status.state === 'severed' ? '6 6' : undefined}
                    markerEnd={`url(#arrow-${status.state})`}
                    className={cn(
                      EDGE_STROKE[status.state],
                      edge.async && status.state === 'active' && 'edge-flow',
                    )}
                  />
                );
              })}
            </svg>

            {/* Edge labels and partition markers */}
            {edges.map((edge) => {
              const a = pos.get(edge.from);
              const b = pos.get(edge.to);
              if (!a || !b) return null;
              const status = sim.edges[edge.id];
              const label = status.label ?? edge.label;
              const off = offsets.get(edge.id);
              // Paired edges: push each label further out on its own side.
              const mx = (a.x + b.x) / 2 + (off ? off.dx * 2.5 : 0);
              const my = (a.y + b.y) / 2 + (off ? off.dy * 2.5 : 0);
              if (status.state !== 'severed' && !label) return null;
              return (
                <div
                  key={edge.id}
                  className="pointer-events-none absolute flex -translate-x-1/2 -translate-y-1/2 items-center gap-1"
                  style={{ left: mx, top: my }}
                >
                  {status.state === 'severed' && (
                    <span className="grid size-4 place-items-center rounded-full bg-rose-500 text-zinc-950">
                      <X className="size-3" strokeWidth={3} />
                    </span>
                  )}
                  {label && (
                    <span
                      className={cn(
                        'rounded bg-zinc-950/90 px-1 font-mono text-[10px] whitespace-nowrap',
                        status.state === 'severed' ? 'text-rose-300' : 'text-zinc-400',
                      )}
                    >
                      {label}
                    </span>
                  )}
                </div>
              );
            })}

            {nodes.map((node) => {
              const p = pos.get(node.id)!;
              const status = sim.nodes[node.id];
              const Icon = KIND_ICON[node.kind];
              const clickable = controls.nodeFailure && node.failable !== false;
              const util = status.utilization;
              return (
                <button
                  key={node.id}
                  type="button"
                  disabled={!clickable}
                  onClick={() => toggleNode(node)}
                  title={clickable ? (status.health === 'down' ? 'Recover node' : 'Fail node') : undefined}
                  className={cn(
                    'absolute flex -translate-x-1/2 -translate-y-1/2 flex-col justify-center rounded-md border bg-zinc-950 px-2 text-left transition-colors',
                    HEALTH_CLASS[status.health],
                    clickable ? 'cursor-pointer hover:border-zinc-400' : 'cursor-default',
                  )}
                  style={{ left: p.x, top: p.y, width: NODE_W, height: NODE_H }}
                >
                  <span className="flex items-center gap-1.5">
                    <Icon className="size-3.5 shrink-0 opacity-70" />
                    <span
                      className={cn(
                        'truncate text-xs font-medium',
                        status.health === 'down' && 'line-through',
                      )}
                    >
                      {node.label}
                    </span>
                  </span>
                  <span className="truncate font-mono text-[10px] text-zinc-500">
                    {status.health === 'down' ? 'DOWN' : (status.note ?? node.sublabel ?? ' ')}
                  </span>
                  {util !== undefined && status.health !== 'down' && (
                    <span className="absolute inset-x-2 bottom-1 h-0.5 overflow-hidden rounded bg-zinc-800">
                      <span
                        className={cn(
                          'block h-full',
                          util >= 1 ? 'bg-rose-500' : util >= 0.8 ? 'bg-amber-500' : 'bg-emerald-500',
                        )}
                        style={{ width: `${Math.min(util, 1) * 100}%` }}
                      />
                    </span>
                  )}
                </button>
              );
            })}
          </>
        )}
      </div>

      {(sim.metrics.length > 0 || sim.events.length > 0) && (
        <div className="grid gap-4 border-t border-zinc-800 px-4 py-3 md:grid-cols-[auto_1fr]">
          {sim.metrics.length > 0 && (
            <dl className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4 md:grid-cols-2">
              {sim.metrics.map((m) => (
                <div key={m.label} title={m.hint}>
                  <dt className={cn('text-[11px] text-zinc-500', m.hint && 'underline decoration-dotted underline-offset-2')}>
                    {m.label}
                  </dt>
                  <dd className={cn('font-mono text-sm tabular-nums', TONE_CLASS[m.tone ?? 'neutral'])}>
                    {m.value}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {sim.events.length > 0 && (
            <ul className="space-y-1 text-xs text-zinc-400 md:border-l md:border-zinc-800 md:pl-4">
              {sim.events.map((e, i) => (
                <li key={i} className="flex gap-2">
                  <span className="text-zinc-600">›</span>
                  {e}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {renderPanel && <div className="border-t border-zinc-800 px-4 py-3">{renderPanel(state, sim)}</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Internals

const HEALTH_CLASS: Record<NodeHealth, string> = {
  healthy: 'border-zinc-700 text-zinc-200',
  degraded: 'border-amber-500/70 text-amber-200',
  critical: 'border-rose-500 bg-rose-500/10 text-rose-200',
  down: 'border-rose-500/70 bg-rose-950/30 text-rose-300',
};

const EDGE_STROKE: Record<EdgeState, string> = {
  active: 'stroke-sky-500/70',
  idle: 'stroke-zinc-700',
  severed: 'stroke-rose-500/60',
};

const EDGE_FILL: Record<EdgeState, string> = {
  active: 'fill-sky-500/70',
  idle: 'fill-zinc-700',
  severed: 'fill-rose-500/60',
};

function resolveSimulation(
  state: CanvasSimState,
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  partitionSevers: string[],
  simulate?: (s: CanvasSimState) => SimulationResult,
): ResolvedSimulation {
  const custom = simulate?.(state) ?? {};

  const nodeStatus: Record<string, NodeStatus> = {};
  for (const n of nodes) {
    let base: NodeStatus = { health: 'healthy' };
    if (state.failedNodeIds.includes(n.id)) {
      base = { health: 'down' };
    } else if (n.capacityQps) {
      const utilization = state.qps / n.capacityQps;
      base = {
        health: utilization >= 0.8 ? 'degraded' : 'healthy',
        utilization,
        note: utilization >= 1 ? 'saturated' : undefined,
      };
    }
    // A failed node stays down regardless of what simulate says.
    nodeStatus[n.id] = base.health === 'down' ? base : { ...base, ...custom.nodes?.[n.id] };
  }

  const edgeStatus: Record<string, EdgeStatus> = {};
  for (const e of edges) {
    const severed =
      (state.partitioned && partitionSevers.includes(e.id)) ||
      nodeStatus[e.from]?.health === 'down' ||
      nodeStatus[e.to]?.health === 'down';
    const base: EdgeStatus = { state: severed ? 'severed' : state.qps > 0 ? 'active' : 'idle' };
    edgeStatus[e.id] = severed ? { ...custom.edges?.[e.id], ...base } : { ...base, ...custom.edges?.[e.id] };
  }

  return {
    nodes: nodeStatus,
    edges: edgeStatus,
    metrics: custom.metrics ?? [],
    events: custom.events ?? [],
  };
}

/** Point where the segment from `from` to the centre of `to` meets `to`'s box edge (plus a small gap). */
function clipToBox(from: { x: number; y: number }, to: { x: number; y: number }): [number, number] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 0 && dy === 0) return [to.x, to.y];
  const hw = NODE_W / 2 + 4;
  const hh = NODE_H / 2 + 4;
  const t = Math.min(dx === 0 ? Infinity : hw / Math.abs(dx), dy === 0 ? Infinity : hh / Math.abs(dy));
  return [to.x - dx * t, to.y - dy * t];
}

function useElementWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.getBoundingClientRect().width);
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}
