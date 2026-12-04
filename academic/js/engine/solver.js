// Reverse grade calculator. Every function treats the grade engine as a black box,
// so drops, retakes, curves, periods and rounding are honoured exactly.
// Course grade is monotone non-decreasing in any single score, which makes
// bisection exact to ~1e-9 points; multi-unknown problems use a greedy
// marginal-gain allocation that is provably optimal (minimum total points)
// whenever the grade is linear in the unknowns, which is verified at runtime.

import { computeGrade, normalizePolicy, thresholdsAround } from './grade.js';
import { norm, clone, sum, uid } from './util.js';

const ITER = 64;

function withScores(course, scores, extra = []) {
  const c = clone(course);
  c.assignments = c.assignments.map((a) => (a.id in scores ? { ...a, score: scores[a.id], missing: false, excused: false } : a));
  c.assignments.push(...extra);
  return c;
}

function gradeOf(course, scores, extra) {
  return computeGrade(withScores(course, scores, extra));
}

function meets(result, target) {
  return result.rounded != null && result.rounded >= target - 1e-9;
}

function bisect(pred, lo, hi) {
  // smallest x in [lo, hi] with pred(x) true; assumes pred(hi) true and monotone
  for (let i = 0; i < ITER; i++) {
    const mid = (lo + hi) / 2;
    if (pred(mid)) hi = mid; else lo = mid;
  }
  return hi;
}

function ceilTo(x, step = 0.01) {
  return norm(Math.ceil(norm(x / step) - 1e-9) * step);
}

/** Make a hypothetical, ungraded assignment for "what do I need on X". */
export function hypothetical({ name = 'Hypothetical', category, maxScore = 100, gradingPeriod = null, date = null }) {
  return { id: uid('hyp'), name, category, maxScore: Number(maxScore), score: null, gradingPeriod, date, hypothetical: true };
}

/** Minimum score on one assignment to reach `target` (final, rounded percent). */
export function solveSingle(course, assignment, target, { allowAboveMax = false } = {}) {
  const isNew = !course.assignments.some((a) => a.id === assignment.id);
  const base = isNew ? { ...course, assignments: [...course.assignments, assignment] } : course;
  const max = Number(assignment.maxScore) || 0;
  const g = (s) => gradeOf(base, { [assignment.id]: s });
  const atZero = g(0), atMax = g(max);
  const ceiling = allowAboveMax ? max * 2 : max;
  const out = { target, maxScore: max, gradeAtZero: atZero.rounded, gradeAtMax: atMax.rounded };
  if (meets(atZero, target)) return { ...out, status: 'guaranteed', required: 0, requiredPercent: 0, explanation: `Even a 0 on “${assignment.name}” leaves you at ${atZero.rounded}% — the target is already secured.` };
  const atCeil = ceiling === max ? atMax : g(ceiling);
  if (!meets(atCeil, target)) {
    return { ...out, status: 'impossible', required: null, best: atCeil.rounded, explanation: `A perfect ${max}/${max} only reaches ${atMax.rounded}% — ${norm(target - atMax.rounded)} points short of ${target}%.${atMax.rounded === atZero.rounded ? ' This assignment currently has no effect on the grade (check category weights, drops, and grading periods).' : ''}` };
  }
  const req = bisect((s) => meets(g(s), target), 0, ceiling);
  const required = ceilTo(req);
  return { ...out, status: required > max ? 'needs-extra' : 'possible', required, requiredPercent: max > 0 ? norm((required / max) * 100) : null, resulting: g(required).rounded, explanation: `You need at least ${required}/${max} (${max > 0 ? norm((required / max) * 100) : '—'}%) on “${assignment.name}”.` };
}

/** Common percentage needed on every unknown assignment. */
export function solveUniform(course, unknowns, target) {
  const base = { ...course, assignments: [...course.assignments, ...unknowns.filter((u) => !course.assignments.some((a) => a.id === u.id))] };
  const at = (p) => gradeOf(base, Object.fromEntries(unknowns.map((u) => [u.id, p * (Number(u.maxScore) || 0)])));
  const lo = at(0), hi = at(1);
  if (!unknowns.length) return { status: 'no-unknowns', explanation: 'There are no remaining assignments to solve for.' };
  if (meets(lo, target)) return { status: 'guaranteed', requiredPercent: 0, best: hi.rounded, worst: lo.rounded, explanation: `Even 0% on all ${unknowns.length} remaining assignment(s) keeps you at ${lo.rounded}%.` };
  if (!meets(hi, target)) return { status: 'impossible', requiredPercent: null, best: hi.rounded, worst: lo.rounded, explanation: `100% on every remaining assignment reaches only ${hi.rounded}%, ${norm(target - hi.rounded)} short of ${target}%. Extra credit or new assignments would be required.` };
  const p = bisect((x) => meets(at(x), target), 0, 1);
  const pct = ceilTo(p * 100);
  return { status: 'possible', requiredPercent: pct, best: hi.rounded, worst: lo.rounded, scores: unknowns.map((u) => ({ id: u.id, name: u.name, score: ceilTo((pct / 100) * u.maxScore), maxScore: u.maxScore })), explanation: `Average at least ${pct}% across the ${unknowns.length} remaining assignment(s).` };
}

/** Marginal grade gain per point for each unknown, from an all-zero baseline. */
export function gradients(course, unknowns) {
  const base = { ...course, assignments: [...course.assignments, ...unknowns.filter((u) => !course.assignments.some((a) => a.id === u.id))] };
  const zero = Object.fromEntries(unknowns.map((u) => [u.id, 0]));
  const g0 = gradeOf(base, zero).percent ?? 0;
  const out = unknowns.map((u) => {
    const r = gradeOf(base, { ...zero, [u.id]: u.maxScore }).percent ?? 0;
    return { id: u.id, perPoint: u.maxScore > 0 ? (r - g0) / u.maxScore : 0, full: r - g0 };
  });
  const gAll = gradeOf(base, Object.fromEntries(unknowns.map((u) => [u.id, u.maxScore]))).percent ?? 0;
  const linear = Math.abs(gAll - g0 - sum(out, (o) => o.full)) < 1e-6;
  return { base, g0, list: out, linear };
}

/**
 * Minimum-total-points allocation across several unknown assignments.
 * Fill the highest-leverage assignments first; optimal when `linear`.
 */
export function solveMinimumPoints(course, unknowns, target) {
  if (!unknowns.length) return { status: 'no-unknowns', explanation: 'There are no remaining assignments to solve for.' };
  const { base, list, linear } = gradients(course, unknowns);
  const order = list.slice().sort((a, b) => b.perPoint - a.perPoint).map((x) => unknowns.find((u) => u.id === x.id));
  const scores = Object.fromEntries(unknowns.map((u) => [u.id, 0]));
  if (meets(gradeOf(base, scores), target)) return { status: 'guaranteed', scores: unknowns.map((u) => ({ id: u.id, name: u.name, score: 0, maxScore: u.maxScore })), explanation: 'Target is reached even with zeros.' };
  for (const u of order) {
    scores[u.id] = u.maxScore;
    if (meets(gradeOf(base, scores), target)) {
      const s = bisect((x) => meets(gradeOf(base, { ...scores, [u.id]: x }), target), 0, u.maxScore);
      scores[u.id] = Math.min(u.maxScore, ceilTo(s));
      const res = gradeOf(base, scores);
      return { status: 'possible', optimal: linear, resulting: res.rounded, totalPoints: norm(sum(Object.values(scores))), scores: order.map((v) => ({ id: v.id, name: v.name, score: scores[v.id], maxScore: v.maxScore, perPoint: list.find((l) => l.id === v.id).perPoint })), explanation: `${linear ? 'Optimal (fewest total points)' : 'Feasible (non-linear policy — drops/curve make this a heuristic)'}: concentrate on the highest-leverage assignments first.` };
    }
  }
  return { status: 'impossible', best: gradeOf(base, scores).rounded, explanation: `Full marks on every remaining assignment reach only ${gradeOf(base, scores).rounded}%.` };
}

/** Extra-credit points needed in a category to reach `target`. */
export function solveExtraCredit(course, category, target) {
  const ec = { id: uid('ec'), name: 'Extra credit (hypothetical)', category, maxScore: 0, score: 0, extraCredit: true };
  const g = (pts) => computeGrade({ ...course, assignments: [...course.assignments, { ...ec, score: pts }] });
  if (meets(g(0), target)) return { status: 'guaranteed', points: 0 };
  let hi = 10;
  while (!meets(g(hi), target) && hi < 1e5) hi *= 2;
  if (!meets(g(hi), target)) return { status: 'impossible', points: null, explanation: `Extra credit in “${category}” cannot raise the grade to ${target}% (the category may be empty, weightless, or capped).` };
  const pts = ceilTo(bisect((x) => meets(g(x), target), 0, hi));
  return { status: 'possible', points: pts, explanation: `${pts} extra-credit point(s) in “${category}” would reach ${target}%.` };
}

/** Points to the next letter: needed boost expressed as EC in each category. */
export function nextLetterAnalysis(course) {
  const r = computeGrade(course);
  if (r.rounded == null) return null;
  const policy = normalizePolicy(course.policy);
  const { below, above } = thresholdsAround(r.rounded, policy.scale);
  const out = { current: r.rounded, letter: r.letter, below, above, marginAbove: below ? norm(r.rounded - below.min) : null, gapToNext: above ? norm(above.min - r.rounded) : null, byCategory: [] };
  if (above) {
    const cats = policy.method === 'weighted' ? policy.categories.filter((c) => !c.isExtraCredit && c.weight > 0).map((c) => c.name) : [policy.categories[0]?.name ?? course.assignments[0]?.category ?? 'Uncategorized'];
    for (const c of cats) {
      const s = solveExtraCredit(course, c, above.min);
      out.byCategory.push({ category: c, points: s.points, status: s.status });
    }
  }
  return out;
}

/** Grid of resulting grades: rows = score on `focus`, cols = average on `others`. */
export function feasibilityGrid(course, focus, others, steps = [100, 95, 90, 85, 80, 75, 70, 65, 60, 50]) {
  const base = { ...course, assignments: [...course.assignments, ...[focus, ...others].filter((u) => !course.assignments.some((a) => a.id === u.id))] };
  return steps.map((fp) => ({
    focusPct: fp,
    cells: steps.map((op) => {
      const sc = { [focus.id]: (fp / 100) * focus.maxScore };
      for (const o of others) sc[o.id] = (op / 100) * o.maxScore;
      const r = gradeOf(base, sc);
      return { othersPct: op, percent: r.rounded, letter: r.letter };
    }),
  }));
}

/** Remaining (ungraded, not excused) assignments of a course. */
export function remainingAssignments(course) {
  return (course.assignments ?? []).filter((a) => a.score == null && !a.excused && !a.replaces && Number(a.maxScore) > 0);
}
