// Constraint-based schedule generator: backtracking search over class sections
// (MRV ordering, conflict pruning), weighted multi-objective ranking, and a
// deletion-filter diagnosis that isolates a minimal set of conflicting
// constraints when no schedule exists.

import { sum } from './util.js';

export const ADVANCED = new Set(['honors', 'ap', 'ib', 'de']);

export const DEFAULT_WEIGHTS = { advanced: 2, weightedGPA: 2, requirements: 3, electives: 3, workload: 1, free: 1, balance: 1, teacher: 1 };

export const AVAILABILITY_LABELS = {
  seats: 'Seats confirmed',
  full: 'Sections full',
  scheduled: 'Sections scheduled (seats unknown)',
  offered: 'Offered this year (no sections known)',
  catalog: 'Listed in catalog only',
  unknown: 'Availability unknown',
};

/** Availability is derived only from evidence; catalog presence ≠ open seats. */
export function availabilityOf(course, year = null) {
  const secs = course.sections ?? [];
  if (secs.length) {
    const known = secs.filter((s) => s.seatsRemaining != null);
    if (known.length && known.some((s) => s.seatsRemaining > 0)) return 'seats';
    if (known.length === secs.length && known.every((s) => s.seatsRemaining <= 0)) return 'full';
    return 'scheduled';
  }
  if (year && (course.offeredYears ?? []).includes(year)) return 'offered';
  return course.availability && course.availability in AVAILABILITY_LABELS && course.availability !== 'seats' && course.availability !== 'scheduled' ? course.availability : 'catalog';
}

const TERM_CELLS = { Y: ['S1', 'S2'], S1: ['S1'], S2: ['S2'], Q1: ['S1'], Q2: ['S1'], Q3: ['S2'], Q4: ['S2'] };

export function cellsOf(section) {
  const terms = TERM_CELLS[section.term ?? 'Y'] ?? [section.term];
  const days = !section.days || section.days === 'all' ? ['A', 'B'] : [section.days];
  const out = [];
  for (const t of terms) for (const d of days) out.push(`${t}|${section.period}|${d}`);
  return out;
}

export function termsOf(section) {
  return TERM_CELLS[section.term ?? 'Y'] ?? [section.term];
}

export function prereqsMet(course, have) {
  const unmet = [];
  for (const group of course.prerequisites ?? []) {
    const g = Array.isArray(group) ? group : [group];
    if (!g.some((c) => have.has(c))) unmet.push(g);
  }
  return unmet;
}

function prefilter(catalog, requests, cons) {
  const byCode = new Map(catalog.map((c) => [c.code, c]));
  const have = new Set([...(cons.completed ?? []), ...(cons.current ?? [])]);
  const blocked = new Set((cons.blockedPeriods ?? []).map(String));
  const hardFree = new Set((cons.freePeriods ?? []).map(String));
  return requests.map((r) => {
    const course = byCode.get(r.code);
    const rej = [];
    if (!course) return { ...r, course: null, sections: [], rejected: [`${r.code} is not in the course catalog`] };
    if (cons.enforcePrereqs !== false) {
      const un = prereqsMet(course, have);
      if (un.length) rej.push(`Missing prerequisite: ${un.map((g) => g.join(' or ')).join('; ')}`);
    }
    if (cons.gradeLevel && course.gradeLevels?.length && !course.gradeLevels.includes(Number(cons.gradeLevel))) rej.push(`Not open to grade ${cons.gradeLevel}`);
    let secs = course.sections ?? [];
    if (!secs.length) rej.push('No scheduled sections are known for this course');
    const lock = cons.locked?.[r.code];
    if (lock) secs = secs.filter((s) => s.id === lock);
    const kept = [];
    for (const s of secs) {
      if (blocked.has(String(s.period))) continue;
      if (hardFree.has(String(s.period))) continue;
      if (!cons.allowFull && s.seatsRemaining != null && s.seatsRemaining <= 0) continue;
      kept.push(s);
    }
    if (secs.length && !kept.length) rej.push(lock ? 'Locked section conflicts with blocked/free periods or is full' : 'Every section is full or falls in a blocked/free period');
    return { ...r, course, sections: rej.length ? [] : kept, rejected: rej };
  });
}

function scoreSchedule(chosen, ctx) {
  const { requests, cons, weights } = ctx;
  const courses = chosen.map((c) => c.course);
  const f = {};
  // Share of the requested advanced / GPA-weighted courses that made it in
  // (not a fraction of the schedule, so adding a regular elective is never penalised).
  const reqCourses = ctx.requestedCourses ?? [];
  const advReq = reqCourses.filter((c) => ADVANCED.has(c.level)).length;
  const wReq = reqCourses.filter((c) => c.schoolWeighted).length;
  f.advanced = advReq ? sum(courses, (c) => (ADVANCED.has(c.level) ? 1 : 0)) / advReq : 1;
  f.weightedGPA = wReq ? sum(courses, (c) => (c.schoolWeighted ? 1 : 0)) / wReq : 1;
  const unmet = new Set(cons.unmetRequirements ?? []);
  f.requirements = unmet.size ? new Set(courses.filter((c) => unmet.has(c.requirement)).map((c) => c.requirement)).size / unmet.size : 1;
  const prefs = requests.filter((r) => r.priority !== 'required');
  const totPref = sum(prefs, (r) => Number(r.preference) || 1);
  f.electives = totPref ? sum(chosen.filter((c) => c.req.priority !== 'required'), (c) => Number(c.req.preference) || 1) / totPref : 1;
  const hours = sum(courses, (c) => Number(c.workloadHours) || 0);
  f.workload = 1 - Math.min(1, hours / (Number(cons.maxHours) || 40));
  const wantFree = (cons.wantFreePeriods ?? []).map(String);
  const used = new Set(chosen.map((c) => String(c.section.period)));
  f.free = wantFree.length ? wantFree.filter((p) => !used.has(p)).length / wantFree.length : 1;
  const diff = { S1: 0, S2: 0 };
  for (const c of chosen) for (const t of termsOf(c.section)) diff[t] = (diff[t] ?? 0) + (Number(c.course.difficulty) || 3);
  f.balance = 1 - Math.abs(diff.S1 - diff.S2) / Math.max(1, diff.S1 + diff.S2);
  const tReq = chosen.filter((c) => c.req.teacher);
  f.teacher = tReq.length ? tReq.filter((c) => c.section.teacher === c.req.teacher).length / tReq.length : 1;
  const W = sum(Object.values(weights));
  const score = W ? sum(Object.keys(weights), (k) => weights[k] * (f[k] ?? 0)) / W : 0;
  return { score, features: f, hours, difficulty: diff };
}

function search(vars, ctx, { stopAtFirst = false, limit = 10, nodeLimit = 250000 } = {}) {
  const top = [];
  let nodes = 0, truncated = false;
  const used = new Set();
  const perTerm = { S1: 0, S2: 0 };
  const chosen = [];
  const max = ctx.cons.maxPerTerm ?? Infinity;
  const have = new Set([...(ctx.cons.completed ?? []), ...(ctx.cons.current ?? [])]);
  const leaf = () => {
    const codes = new Set(chosen.map((c) => c.course.code));
    for (const c of chosen) for (const co of c.course.corequisites ?? []) if (!codes.has(co) && !have.has(co)) return;
    if (ctx.requiredOnlyCheck) { top.push({}); return; }
    const s = scoreSchedule(chosen, ctx);
    top.push({ sections: chosen.map((c) => ({ code: c.course.code, name: c.course.name, sectionId: c.section.id, period: c.section.period, term: c.section.term ?? 'Y', days: c.section.days ?? 'all', teacher: c.section.teacher ?? null, level: c.course.level, priority: c.req.priority })), ...s });
    top.sort((a, b) => b.score - a.score);
    if (top.length > limit) top.pop();
  };
  const rec = (i) => {
    if (stopAtFirst && top.length) return;
    if (++nodes > nodeLimit) { truncated = true; return; }
    if (i === vars.length) { leaf(); return; }
    const v = vars[i];
    for (const s of v.sections) {
      const cells = cellsOf(s);
      if (cells.some((c) => used.has(c))) continue;
      const terms = termsOf(s);
      if (terms.some((t) => perTerm[t] + 1 > max)) continue;
      cells.forEach((c) => used.add(c));
      terms.forEach((t) => perTerm[t]++);
      chosen.push({ course: v.course, section: s, req: v });
      rec(i + 1);
      chosen.pop();
      terms.forEach((t) => perTerm[t]--);
      cells.forEach((c) => used.delete(c));
      if (truncated || (stopAtFirst && top.length)) return;
    }
    if (v.priority !== 'required') rec(i + 1);
  };
  rec(0);
  return { top, nodes, truncated };
}

function orderVars(pf) {
  const req = pf.filter((r) => r.priority === 'required').sort((a, b) => a.sections.length - b.sections.length);
  const opt = pf.filter((r) => r.priority !== 'required' && r.sections.length).sort((a, b) => (Number(b.preference) || 1) - (Number(a.preference) || 1));
  return [...req, ...opt];
}

/** Is there any schedule satisfying the given subset of hard constraints? */
function feasible(catalog, requests, cons, active) {
  const reqs = requests.filter((r) => r.priority === 'required' && active.has(`course:${r.code}`));
  const c2 = {
    ...cons,
    locked: Object.fromEntries(Object.entries(cons.locked ?? {}).filter(([k]) => active.has(`lock:${k}`))),
    freePeriods: (cons.freePeriods ?? []).filter((p) => active.has(`free:${p}`)),
    maxPerTerm: active.has('max') ? cons.maxPerTerm : Infinity,
  };
  const pf = prefilter(catalog, reqs, c2);
  if (pf.some((r) => !r.sections.length)) return false;
  return search(orderVars(pf), { requests: reqs, cons: c2, weights: {}, requiredOnlyCheck: true }, { stopAtFirst: true, nodeLimit: 100000 }).top.length > 0;
}

export function diagnose(catalog, requests, cons) {
  const all = [];
  for (const r of requests) if (r.priority === 'required') all.push(`course:${r.code}`);
  for (const k of Object.keys(cons.locked ?? {})) if (requests.some((r) => r.code === k && r.priority === 'required')) all.push(`lock:${k}`);
  for (const p of cons.freePeriods ?? []) all.push(`free:${p}`);
  if (cons.maxPerTerm != null && Number.isFinite(cons.maxPerTerm)) all.push('max');
  if (feasible(catalog, requests, cons, new Set(all))) return { feasible: true, conflict: [], suggestions: [] };
  let core = new Set(all);
  for (const c of all) {
    const trial = new Set(core); trial.delete(c);
    if (!feasible(catalog, requests, cons, trial)) core = trial;
  }
  const label = (k) => {
    const [t, v] = k.split(':');
    if (t === 'course') return `Required course ${v}`;
    if (t === 'lock') return `Locked section for ${v}`;
    if (t === 'free') return `Free period ${v}`;
    return `Maximum ${cons.maxPerTerm} courses per term`;
  };
  const suggestions = [];
  for (const k of core) {
    const trial = new Set(all); trial.delete(k);
    if (feasible(catalog, requests, cons, trial)) suggestions.push(k.startsWith('course:') ? `Make ${k.slice(7)} optional or choose an alternative course` : k.startsWith('lock:') ? `Unlock the section for ${k.slice(5)}` : k.startsWith('free:') ? `Give up free period ${k.slice(5)}` : 'Raise the maximum course load');
  }
  return { feasible: false, conflict: [...core].map(label), suggestions };
}

/**
 * catalog: catalog courses with sections; requests: [{code, priority, preference, teacher}]
 * cons: { maxPerTerm, blockedPeriods, freePeriods (hard), wantFreePeriods (soft), locked:{code:sectionId},
 *         allowFull, completed, current, enforcePrereqs, gradeLevel, unmetRequirements, maxHours }
 */
export function buildSchedules(catalog, requests, cons = {}, weights = DEFAULT_WEIGHTS, limit = 10) {
  const pf = prefilter(catalog, requests, cons);
  const blockedRequired = pf.filter((r) => r.priority === 'required' && !r.sections.length);
  const out = { prefilter: pf.map((r) => ({ code: r.code, priority: r.priority, sectionCount: r.sections.length, rejected: r.rejected })), schedules: [], nodes: 0, truncated: false, diagnosis: null };
  if (blockedRequired.length) {
    out.diagnosis = { feasible: false, conflict: blockedRequired.map((r) => `${r.code}: ${r.rejected.join('; ')}`), suggestions: ['Resolve the listed course issues (prerequisites, sections, blocked periods) or mark the course optional.'] };
    return out;
  }
  const res = search(orderVars(pf), { requests, cons, weights, requestedCourses: pf.filter((r) => r.sections.length).map((r) => r.course) }, { limit });
  out.schedules = res.top;
  out.nodes = res.nodes;
  out.truncated = res.truncated;
  if (!res.top.length) out.diagnosis = diagnose(catalog, requests, cons);
  return out;
}

/** Period × term timetable grid for display. */
export function timetable(schedule) {
  const periods = [...new Set(schedule.sections.map((s) => String(s.period)))].sort((a, b) => Number(a) - Number(b));
  const rows = periods.map((p) => ({
    period: p,
    cells: ['S1', 'S2'].map((t) => ({
      term: t,
      A: schedule.sections.find((s) => String(s.period) === p && termsOf(s).includes(t) && s.days !== 'B') ?? null,
      B: schedule.sections.find((s) => String(s.period) === p && termsOf(s).includes(t) && s.days !== 'A') ?? null,
    })),
  }));
  return rows;
}
