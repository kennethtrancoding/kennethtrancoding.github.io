// Small, dependency-free statistics toolkit (deterministic RNG for reproducibility).

export function mean(xs) {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

export function variance(xs) {
  if (xs.length < 2) return null;
  const m = mean(xs);
  return xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1);
}

export function sd(xs) {
  const v = variance(xs);
  return v == null ? null : Math.sqrt(v);
}

/** Exponentially weighted mean; newest value last. alpha = weight of newest. */
export function ewma(xs, alpha = 0.35) {
  if (!xs.length) return null;
  let v = xs[0];
  for (let i = 1; i < xs.length; i++) v = alpha * xs[i] + (1 - alpha) * v;
  return v;
}

export function movingAverage(xs, k = 5) {
  return xs.map((_, i) => mean(xs.slice(Math.max(0, i - k + 1), i + 1)));
}

/** Ordinary least squares y = a + b x with slope standard error and R². */
export function linearRegression(xs, ys) {
  const n = xs.length;
  if (n < 3) return null;
  const mx = mean(xs), my = mean(ys);
  let sxx = 0, sxy = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxx += (xs[i] - mx) ** 2; sxy += (xs[i] - mx) * (ys[i] - my); syy += (ys[i] - my) ** 2; }
  if (sxx === 0) return null;
  const slope = sxy / sxx, intercept = my - slope * mx;
  let sse = 0;
  for (let i = 0; i < n; i++) sse += (ys[i] - (intercept + slope * xs[i])) ** 2;
  const r2 = syy > 0 ? 1 - sse / syy : 0;
  const se = Math.sqrt(sse / (n - 2) / sxx);
  return { slope, intercept, r2, se, n, t: se > 0 ? slope / se : Infinity };
}

export function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function normalSampler(rng) {
  let spare = null;
  return () => {
    if (spare != null) { const s = spare; spare = null; return s; }
    let u = 0, v = 0;
    while (u === 0) u = rng();
    v = rng();
    const r = Math.sqrt(-2 * Math.log(u));
    spare = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  };
}

export function histogram(values, lo, hi, bins) {
  const w = (hi - lo) / bins;
  const counts = new Array(bins).fill(0);
  for (const v of values) {
    const i = Math.min(bins - 1, Math.max(0, Math.floor((v - lo) / w)));
    counts[i]++;
  }
  return counts.map((c, i) => ({ x0: lo + i * w, x1: lo + (i + 1) * w, count: c, share: values.length ? c / values.length : 0 }));
}
