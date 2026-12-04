/**
 * Shared Zipf popularity helpers for the mastery chapters (M01 partitioning, M03 caching).
 * Ranks 1..1000 are summed exactly; the tail is approximated by the integral of r^(−s) with a
 * half-rank continuity correction. Valid for s ∈ [0, 1.5] (the s = 1 case is a log).
 */

/** ∫_a^b r^(−s) dr */
export function zipfTailIntegral(a: number, b: number, s: number): number {
  if (b <= a) return 0;
  return Math.abs(1 - s) < 1e-6 ? Math.log(b / a) : (b ** (1 - s) - a ** (1 - s)) / (1 - s);
}

const hCache = new Map<string, number>();

/** Normaliser H(s) over ranks 1..keys. */
export function zipfH(s: number, keys: number): number {
  const key = `${s}:${keys}`;
  const hit = hCache.get(key);
  if (hit !== undefined) return hit;
  let head = 0;
  const exact = Math.min(1000, keys);
  for (let r = 1; r <= exact; r++) head += r ** -s;
  const H = head + (keys > 1000 ? zipfTailIntegral(1000.5, keys + 0.5, s) : 0);
  hCache.set(key, H);
  return H;
}

/** p_r for r = 1..top, plus the mass of everything below rank `top`. */
export function zipfTop(s: number, keys: number, top: number): { p: number[]; tailMass: number } {
  const H = zipfH(s, keys);
  const p: number[] = [];
  let sum = 0;
  for (let r = 1; r <= top; r++) {
    const v = r ** -s / H;
    p.push(v);
    sum += v;
  }
  return { p, tailMass: Math.max(0, 1 - sum) };
}

/** Probability mass of ranks lo..hi (inclusive). */
export function zipfRangeMass(lo: number, hi: number, s: number, keys: number): number {
  const H = zipfH(s, keys);
  let m = 0;
  for (let r = lo; r <= Math.min(hi, 1000); r++) m += r ** -s;
  if (hi > 1000) m += zipfTailIntegral(Math.max(lo, 1001) - 0.5, hi + 0.5, s);
  return m / H;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
