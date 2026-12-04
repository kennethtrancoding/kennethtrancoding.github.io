// Assignment impact analysis + effort optimiser.
import { computeGrade } from './grade.js';
import { clone, norm } from './util.js';

function patched(course, id, patch) {
  const c = clone(course);
  c.assignments = c.assignments.map((a) => (a.id === id ? { ...a, ...patch } : a));
  return c;
}

/**
 * For every non-excused assignment: effective contribution, gain from full
 * credit, cost of a zero, per-point sensitivity, and (optional) gain per hour.
 * `hours` maps assignment id → estimated hours to complete/redo.
 */
export function assignmentImpacts(course, { target = null, hours = {} } = {}) {
  const base = computeGrade(course);
  const b = base.percent;
  if (b == null) return { base, rows: [] };
  const rows = [];
  for (const a of course.assignments) {
    if (a.excused || a.replaces || !(Number(a.maxScore) > 0)) continue;
    const full = computeGrade(patched(course, a.id, { score: a.maxScore, missing: false })).percent;
    const zero = computeGrade(patched(course, a.id, { score: 0, missing: false })).percent;
    const removed = computeGrade(patched(course, a.id, { excused: true })).percent;
    const graded = a.score != null || a.missing;
    const h = Number(hours[a.id]) || null;
    const gain = norm(full - b);
    rows.push({
      id: a.id, name: a.name, category: a.category, date: a.date, score: a.score, maxScore: a.maxScore, missing: !!a.missing, graded,
      contribution: graded && removed != null ? norm(b - removed) : 0,
      potentialGain: gain,
      zeroImpact: norm(zero - b),
      perPoint: norm((full - zero) / a.maxScore),
      swing: norm(full - zero),
      hours: h,
      gainPerHour: h ? norm(gain / h) : null,
      distanceToTarget: target == null ? null : norm(target - b),
    });
  }
  rows.sort((x, y) => (y.gainPerHour ?? -1) - (x.gainPerHour ?? -1) || y.potentialGain - x.potentialGain);
  return { base, rows };
}

/**
 * Greedy effort plan: repeatedly pick the assignment with the best marginal gain
 * per hour (re-evaluated after each pick, since categories interact) until the
 * hour budget is spent or the target is met. `expectedPct` = score you expect
 * if you do the work (default 100%).
 */
export function optimiseEffort(course, { hours = {}, budget = 5, target = null, expectedPct = 100, onlyImprovable = true } = {}) {
  let c = clone(course);
  let remaining = budget;
  const plan = [];
  const start = computeGrade(c).percent;
  const done = new Set();
  for (;;) {
    const cur = computeGrade(c).percent;
    if (target != null && cur >= target) break;
    let best = null;
    for (const a of c.assignments) {
      if (done.has(a.id) || a.excused || a.replaces || !(a.maxScore > 0)) continue;
      const h = Number(hours[a.id]);
      if (!h || h > remaining) continue;
      const newScore = (expectedPct / 100) * a.maxScore;
      if (onlyImprovable && a.score != null && a.score >= newScore) continue;
      const g = computeGrade(patched(c, a.id, { score: newScore, missing: false })).percent - cur;
      if (g <= 1e-9) continue;
      const rate = g / h;
      if (!best || rate > best.rate) best = { a, g, h, rate, newScore };
    }
    if (!best) break;
    c = patched(c, best.a.id, { score: best.newScore, missing: false });
    done.add(best.a.id);
    remaining -= best.h;
    plan.push({ id: best.a.id, name: best.a.name, hours: best.h, gain: norm(best.g), perHour: norm(best.rate), gradeAfter: norm(computeGrade(c).percent) });
  }
  const end = computeGrade(c);
  return { start, end: end.percent, endLetter: end.letter, hoursUsed: norm(budget - remaining), plan, reachedTarget: target == null ? null : end.percent >= target };
}
