// Statistical grade projections.
// Model: each future assignment's percentage ~ Normal(μ_c + δ, σ_c) truncated to
// [0, cap], where μ_c is the category mean shrunk toward the overall mean
// (k = 3 pseudo-observations), σ_c is the category SD shrunk toward a 10-point
// prior, and δ ~ Normal(0, SE of the overall mean) is a per-simulation "true
// ability" offset that makes future scores correlated, as they are in reality.
// Everything here is an estimate built on stated assumptions — never a guarantee.

import { computeGrade, normalizePolicy, letterFor } from './grade.js';
import { mean, sd, ewma, movingAverage, linearRegression, percentile, mulberry32, normalSampler, histogram } from './stats.js';
import { clone, norm, uid, clamp } from './util.js';

const PRIOR_SD = 0.10, K = 3;

export function performanceProfile(course) {
  const r = computeGrade(course);
  const graded = r.items.filter((i) => !i.ec && i.pct != null).sort((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? '')));
  const all = graded.map((i) => i.pct);
  const overall = {
    n: all.length, mean: mean(all), sd: sd(all), ewma: ewma(all), moving: movingAverage(all, 5),
    regression: linearRegression(all.map((_, i) => i), all),
  };
  const cats = {};
  for (const it of graded) (cats[it.category] ??= []).push(it.pct);
  const categories = Object.entries(cats).map(([name, vals]) => {
    const n = vals.length, m = mean(vals), s = sd(vals);
    const shrunk = overall.mean == null ? m : (n * m + K * overall.mean) / (n + K);
    const sEff = Math.sqrt((((n - 1) * (s ?? 0) ** 2) + K * PRIOR_SD ** 2) / (Math.max(0, n - 1) + K));
    return { name, n, mean: m, sd: s, ewma: ewma(vals), recent: mean(vals.slice(-3)), shrunkMean: shrunk, sdEff: sEff, min: Math.min(...vals), max: Math.max(...vals), values: vals };
  });
  return { overall, categories, graded };
}

/** Explicit remaining assignments plus clearly-labelled assumed ones. */
export function futureWork(course, assumptions = []) {
  const explicit = (course.assignments ?? []).filter((a) => a.score == null && !a.excused && !a.missing && !a.replaces && Number(a.maxScore) > 0)
    .map((a) => ({ ...a, assumed: false }));
  const assumed = [];
  for (const as of assumptions) {
    for (let i = 0; i < (Number(as.count) || 0); i++) {
      assumed.push({ id: uid('assumed'), name: `Assumed ${as.category} #${i + 1}`, category: as.category, maxScore: Number(as.maxEach) || 100, score: null, gradingPeriod: as.gradingPeriod ?? null, assumed: true });
    }
  }
  return { explicit, assumed, all: [...explicit, ...assumed] };
}

export const METHODS = {
  current: 'Category averages (shrunk toward overall)',
  historical: 'Overall average',
  recent: 'Recency-weighted (EWMA)',
  trend: 'Linear trend (regression)',
  conservative: 'Conservative (mean − 1 SD)',
  optimistic: 'Optimistic (mean + ½ SD)',
  manual: 'Manually specified',
};

function expectedPct(method, cat, profile, manualPct, index) {
  const o = profile.overall;
  const base = cat ?? { shrunkMean: o.mean, sdEff: PRIOR_SD, ewma: o.ewma, mean: o.mean, sd: o.sd };
  switch (method) {
    case 'manual': return manualPct / 100;
    case 'historical': return o.mean;
    case 'recent': return base.ewma ?? o.ewma;
    case 'trend': {
      const reg = o.regression;
      if (!reg || Math.abs(reg.t) < 2) return base.shrunkMean ?? o.mean; // trend not significant
      return reg.intercept + reg.slope * (o.n + index);
    }
    case 'conservative': return (base.shrunkMean ?? o.mean) - (base.sdEff ?? PRIOR_SD);
    case 'optimistic': return (base.shrunkMean ?? o.mean) + 0.5 * (base.sdEff ?? PRIOR_SD);
    default: return base.shrunkMean ?? o.mean;
  }
}

function courseWith(course, future, pcts) {
  const c = clone(course);
  const byId = new Map(future.map((f, i) => [f.id, pcts[i] * f.maxScore]));
  c.assignments = c.assignments.map((a) => (byId.has(a.id) ? { ...a, score: byId.get(a.id) } : a));
  for (const f of future) if (f.assumed) c.assignments.push({ ...f, score: byId.get(f.id) });
  return c;
}

/**
 * Project a course's final grade.
 * opts: { method, manualPct, assumptions, sims, seed, target, cap }
 */
export function projectCourse(course, opts = {}) {
  const { method = 'current', manualPct = 90, assumptions = [], sims = 4000, seed = 7, target = null } = opts;
  const policy = normalizePolicy(course.policy);
  const profile = performanceProfile(course);
  const fw = futureWork(course, assumptions);
  const current = computeGrade(course);
  const notes = [];
  const cap = opts.cap ?? Math.max(1, ...profile.graded.map((g) => g.pct));
  if (profile.overall.n < 5) notes.push(`Only ${profile.overall.n} graded assignment(s): estimates are highly uncertain.`);
  if (!fw.all.length) notes.push('No remaining coursework is known, so the projection equals the current grade. Add assumed future assignments to model the rest of the term.');
  if (fw.assumed.length) notes.push(`${fw.assumed.length} future assignment(s) are assumptions you entered, not verified coursework.`);
  if (profile.overall.n === 0 && method !== 'manual') {
    return { status: 'insufficient', current, notes: [...notes, 'No graded work yet — use the manual method to project.'], future: fw };
  }
  const catOf = (f) => profile.categories.find((c) => c.name.toLowerCase() === String(f.category).toLowerCase());
  const exp = fw.all.map((f, i) => clamp(expectedPct(method, catOf(f), profile, manualPct, i), 0, cap));
  const expected = computeGrade(courseWith(course, fw.all, exp));
  const best = computeGrade(courseWith(course, fw.all, fw.all.map(() => 1)));
  const worst = computeGrade(courseWith(course, fw.all, fw.all.map(() => 0)));

  // Monte Carlo
  const rng = mulberry32(seed), z = normalSampler(rng);
  const o = profile.overall;
  const shared = method === 'manual' ? PRIOR_SD / 2 : (o.sd ?? PRIOR_SD) / Math.sqrt(Math.max(1, o.n));
  const finals = [];
  if (fw.all.length) {
    for (let s = 0; s < sims; s++) {
      const d = z() * shared;
      const p = fw.all.map((f, i) => clamp(exp[i] + d + z() * (catOf(f)?.sdEff ?? PRIOR_SD), 0, cap));
      const r = computeGrade(courseWith(course, fw.all, p));
      if (r.rounded != null) finals.push(r.rounded);
    }
  } else if (current.rounded != null) finals.push(current.rounded);
  finals.sort((a, b) => a - b);
  const letters = {};
  for (const f of finals) { const l = letterFor(f, policy.scale); letters[l] = (letters[l] ?? 0) + 1; }
  const pAtLeast = (t) => finals.length ? finals.filter((f) => f >= t - 1e-9).length / finals.length : null;
  const lo = Math.max(0, Math.floor((finals[0] ?? 0) - 2)), hi = Math.ceil((finals[finals.length - 1] ?? 100) + 2);
  return {
    status: 'ok', method, methodLabel: METHODS[method], current, expected, best, worst, profile, future: fw, notes,
    simulation: finals.length > 1 ? {
      n: finals.length, mean: norm(mean(finals)), p5: percentile(finals, 0.05), p25: percentile(finals, 0.25), p50: percentile(finals, 0.5),
      p75: percentile(finals, 0.75), p95: percentile(finals, 0.95),
      letters: Object.fromEntries(Object.entries(letters).map(([k, v]) => [k, v / finals.length])),
      probTarget: target == null ? null : pAtLeast(target), histogram: histogram(finals, lo, hi, Math.min(40, Math.max(10, hi - lo))),
    } : null,
  };
}

/** Fast risk estimate for the dashboard: probability of finishing below `target`. */
export function riskOf(course, target) {
  const p = projectCourse(course, { sims: 400, target, seed: 11 });
  if (p.status !== 'ok') return { level: 'unknown', probBelow: null, reason: p.notes.join(' ') };
  const pb = p.simulation ? 1 - p.simulation.probTarget : (p.current.rounded >= target ? 0 : 1);
  const level = pb < 0.2 ? 'low' : pb < 0.5 ? 'moderate' : 'high';
  return { level, probBelow: pb, expected: p.expected.rounded, reason: `${p.profile.overall.n} graded, ${p.future.all.length} remaining; ${Math.round(pb * 100)}% chance of finishing below ${target}%.` };
}
