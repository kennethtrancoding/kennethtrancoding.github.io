// Deterministic grade calculation engine.
// Mirrors mac/Sources/AcademicCore/GradeEngine.swift — both are checked against
// shared/fixtures/grade-cases.json so the two implementations cannot drift.

import { EPS, norm, roundMode, sum, byDate, clone } from './util.js';

export const DEFAULT_SCALE = [
  { letter: 'A+', min: 97 }, { letter: 'A', min: 93 }, { letter: 'A-', min: 90 },
  { letter: 'B+', min: 87 }, { letter: 'B', min: 83 }, { letter: 'B-', min: 80 },
  { letter: 'C+', min: 77 }, { letter: 'C', min: 73 }, { letter: 'C-', min: 70 },
  { letter: 'D+', min: 67 }, { letter: 'D', min: 63 }, { letter: 'D-', min: 60 },
  { letter: 'F', min: 0 },
];

const NO_A_PLUS = DEFAULT_SCALE.filter((s) => s.letter !== 'A+');
const STRAIGHT = [{ letter: 'A', min: 90 }, { letter: 'B', min: 80 }, { letter: 'C', min: 70 }, { letter: 'D', min: 60 }, { letter: 'F', min: 0 }];
export const SCALES = { standard: DEFAULT_SCALE, noAPlus: NO_A_PLUS, straight: STRAIGHT };

/** Pick the common letter scale that reproduces the mark Aeries reported at that percentage. */
export function inferScale(percent, mark) {
  if (percent == null || !mark) return null;
  const m = String(mark).trim().toUpperCase();
  for (const [id, scale] of Object.entries(SCALES)) if (letterFor(percent, scale) === m) return { id, scale: scale.map((x) => ({ ...x })) };
  return null;
}

/** Does a calculated percentage display as Aeries' number (Aeries truncates; allow rounding too)? */
export function sameDisplayed(calc, shown) {
  if (calc == null || shown == null) return false;
  const dp = Math.min(4, (String(shown).split('.')[1] ?? '').length);
  return roundMode(calc, 'floor', dp) === norm(shown) || roundMode(calc, 'round', dp) === norm(shown) || Math.abs(calc - shown) < 0.005;
}

export function defaultPolicy() {
  return {
    method: 'points',               // 'points' | 'weighted' | 'standards'
    categories: [],                 // [{ name, weight, dropLowest, isExtraCredit, latePenalty }]
    scale: DEFAULT_SCALE.map((s) => ({ ...s })),
    rounding: { mode: 'none', decimals: 2 }, // applied to the final percent before the letter lookup
    renormalizeEmptyCategories: true,
    missingPolicy: 'zero',          // 'zero' | 'exclude'  (missing with no score entered)
    latePenalty: { enabled: false, perDayPercent: 10, maxPercent: 50 },
    curve: { type: 'none', a: 0, b: 0 }, // 'none' | 'add' | 'linear' | 'sqrt'
    retakePolicy: 'highest',        // 'highest' | 'latest' | 'average' | 'capped'
    retakeCap: 100,                 // percent cap used by 'capped'
    periods: [],                    // [{ id, weight }] → semester = weighted mix of periods
    maxPercent: null,
    standardsAggregation: 'mean',   // 'mean' | 'recent' | 'decaying'
  };
}

export function normalizePolicy(p) {
  const d = defaultPolicy();
  const out = { ...d, ...(p ?? {}) };
  out.rounding = { ...d.rounding, ...(p?.rounding ?? {}) };
  out.latePenalty = { ...d.latePenalty, ...(p?.latePenalty ?? {}) };
  out.curve = { ...d.curve, ...(p?.curve ?? {}) };
  out.categories = (out.categories ?? []).map((c) => ({ weight: 0, dropLowest: 0, isExtraCredit: false, latePenalty: null, ...c }));
  out.scale = (out.scale?.length ? out.scale : d.scale).slice().sort((a, b) => b.min - a.min);
  out.periods = out.periods ?? [];
  return out;
}

export function letterFor(percent, scale = DEFAULT_SCALE) {
  if (percent == null || !Number.isFinite(percent)) return null;
  const s = scale.slice().sort((a, b) => b.min - a.min);
  for (const t of s) if (percent >= t.min - EPS) return t.letter;
  return s[s.length - 1]?.letter ?? null;
}

/** Next threshold above / current threshold below a (rounded) percent. */
export function thresholdsAround(percent, scale = DEFAULT_SCALE) {
  const s = scale.slice().sort((a, b) => a.min - b.min);
  let below = null, above = null;
  for (const t of s) {
    if (t.min <= percent + EPS) below = t;
    else if (!above) above = t;
  }
  return { below, above };
}

/** Lowest unrounded percent that the policy's rounding turns into ≥ target. */
export function effectiveThreshold(target, rounding) {
  const d = rounding?.decimals ?? 2;
  const step = 10 ** -d;
  if (rounding?.mode === 'round') return norm(target - step / 2);
  if (rounding?.mode === 'ceil') return norm(target - step) + 1e-9;
  return target;
}

function applyCurve(p, curve) {
  if (p == null) return p;
  switch (curve?.type) {
    case 'add': return p + (Number(curve.a) || 0);
    case 'linear': return (Number(curve.a) || 1) * p + (Number(curve.b) || 0);
    case 'sqrt': return 10 * Math.sqrt(Math.max(0, p));
    default: return p;
  }
}

function findCategory(policy, name) {
  const n = String(name ?? '').trim().toLowerCase();
  return policy.categories.find((c) => c.name.trim().toLowerCase() === n) ?? null;
}

function mergeRetakes(orig, retakes, policy) {
  const max = Number(orig.maxScore) || 0;
  if (max <= 0) return { score: orig.score, note: null };
  const origPct = orig.score == null ? null : orig.score / max;
  const rs = retakes.slice().sort(byDate).map((r) => ({ pct: r.maxScore > 0 ? r.score / r.maxScore : 0, name: r.name }));
  const all = [...(origPct == null ? [] : [origPct]), ...rs.map((r) => r.pct)];
  let pct;
  switch (policy.retakePolicy) {
    case 'latest': pct = rs[rs.length - 1].pct; break;
    case 'average': pct = sum(all) / all.length; break;
    case 'capped': {
      const cap = (Number(policy.retakeCap) || 100) / 100;
      const best = Math.max(...rs.map((r) => Math.min(r.pct, cap)));
      pct = Math.max(origPct ?? 0, best); break;
    }
    default: pct = Math.max(...all);
  }
  return { score: norm(pct * max), note: `${rs.length} retake(s) merged by “${policy.retakePolicy}” → ${norm(pct * 100)}%` };
}

/** Turn raw assignments into scored items + an exclusion ledger. */
export function prepareItems(course, policy) {
  const assignments = course.assignments ?? [];
  const byId = new Map(assignments.map((a) => [a.id, a]));
  const retakesFor = new Map();
  const warnings = [];
  for (const a of assignments) {
    if (!a.replaces) continue;
    if (!byId.has(a.replaces)) { warnings.push(`“${a.name}” is marked as a retake of an assignment that does not exist; treated as a normal assignment.`); continue; }
    if (a.score == null || a.excused) continue;
    if (!retakesFor.has(a.replaces)) retakesFor.set(a.replaces, []);
    retakesFor.get(a.replaces).push(a);
  }
  const items = [], excluded = [];
  const periodIds = new Set((policy.periods ?? []).map((p) => p.id));
  for (const a of assignments) {
    if (a.replaces && byId.has(a.replaces)) {
      excluded.push({ id: a.id, name: a.name, reason: `Retake of “${byId.get(a.replaces).name}” — merged into the original` });
      continue;
    }
    if (a.excused) { excluded.push({ id: a.id, name: a.name, reason: 'Excused' }); continue; }
    const max = Number(a.maxScore) || 0;
    let score = a.score == null || a.score === '' || !Number.isFinite(Number(a.score)) ? null : Number(a.score); // junk → not graded, never NaN
    const notes = [];
    const rts = retakesFor.get(a.id);
    if (rts?.length) { const m = mergeRetakes({ ...a, score }, rts, policy); score = m.score; if (m.note) notes.push(m.note); }
    if (score == null) {
      if (a.missing && policy.missingPolicy === 'zero') { score = 0; notes.push('Missing with no score → counted as 0'); }
      else { excluded.push({ id: a.id, name: a.name, reason: a.missing ? 'Missing (policy excludes missing work)' : 'Not graded yet (never treated as 0)' }); continue; }
    }
    const cat = findCategory(policy, a.category);
    const lp = cat?.latePenalty ?? policy.latePenalty;
    if (policy.latePenalty?.enabled && a.late && Number(a.daysLate) > 0 && lp) {
      const pen = Math.min(Number(lp.maxPercent) || 0, (Number(lp.perDayPercent) || 0) * Number(a.daysLate));
      const before = score;
      score = norm(score * (1 - pen / 100));
      notes.push(`Late ${a.daysLate}d → −${pen}% (${before} → ${score})`);
    }
    if (periodIds.size && !periodIds.has(a.gradingPeriod)) {
      excluded.push({ id: a.id, name: a.name, reason: `Grading period “${a.gradingPeriod ?? 'none'}” is not in the policy` });
      continue;
    }
    const ec = !!a.extraCredit || (max === 0 && score > 0);
    if (!ec && max === 0) { excluded.push({ id: a.id, name: a.name, reason: '0-point assignment (no effect)' }); continue; }
    const w = a.weight == null || !Number.isFinite(Number(a.weight)) ? 1 : Number(a.weight);
    items.push({
      id: a.id, name: a.name, category: a.category || 'Uncategorized', date: a.date ?? null,
      period: a.gradingPeriod ?? null, score, maxScore: max, weight: w, ec,
      earned: score * w, possible: ec ? 0 : max * w, pct: !ec && max > 0 ? score / max : null, notes,
    });
  }
  return { items, excluded, warnings };
}

function groupByCategory(items, policy) {
  const groups = new Map();
  for (const c of policy.categories) groups.set(c.name.trim().toLowerCase(), { def: c, items: [] });
  for (const it of items) {
    const key = String(it.category).trim().toLowerCase();
    if (!groups.has(key)) groups.set(key, { def: { name: it.category, weight: 0, dropLowest: 0, isExtraCredit: false, unknown: true }, items: [] });
    groups.get(key).items.push(it);
  }
  for (const g of groups.values()) {
    const n0 = Number(g.def.dropLowest) || 0;
    const cands = g.items.filter((i) => !i.ec && i.possible > 0);
    const n = Math.max(0, Math.min(n0, cands.length - 1));
    const dropped = cands.slice().sort((a, b) => (a.pct - b.pct) || (b.possible - a.possible)).slice(0, n);
    const dropIds = new Set(dropped.map((d) => d.id));
    g.dropped = dropped;
    g.kept = g.items.filter((i) => !dropIds.has(i.id));
    g.earned = norm(sum(g.kept, (i) => i.earned));
    g.possible = norm(sum(g.kept, (i) => i.possible));
    g.pct = g.possible > 0 ? g.earned / g.possible : null;
  }
  return [...groups.values()];
}

function computeGroup(items, policy, steps, label = '') {
  const groups = groupByCategory(items, policy);
  const warnings = [];
  const rows = [];
  const pre = label ? `[${label}] ` : '';
  for (const g of groups) {
    if (g.dropped.length) steps.push(`${pre}${g.def.name}: dropped lowest ${g.dropped.length} (${g.dropped.map((d) => `${d.name} ${norm(d.pct * 100)}%`).join(', ')})`);
  }
  let percent = null;
  if (policy.method === 'points') {
    const E = norm(sum(groups, (g) => g.earned));
    const P = norm(sum(groups, (g) => g.possible));
    percent = P > 0 ? (E / P) * 100 : null;
    for (const g of groups) rows.push({ name: g.def.name, weight: null, effectiveWeight: P > 0 ? (g.possible / P) * 100 : 0, earned: g.earned, possible: g.possible, percent: g.pct == null ? null : g.pct * 100, contribution: P > 0 ? (g.earned / P) * 100 : 0, count: g.items.length, dropped: g.dropped.map((d) => d.id) });
    steps.push(`${pre}Total points: ${E} / ${P} = ${percent == null ? '—' : norm(percent)}%`);
  } else if (policy.method === 'standards') {
    const std = [];
    for (const g of groups) {
      const vals = g.kept.filter((i) => i.pct != null).sort((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? '')));
      if (!vals.length) { rows.push({ name: g.def.name, weight: g.def.weight, percent: null, count: 0, contribution: 0, dropped: [] }); continue; }
      let v;
      if (policy.standardsAggregation === 'recent') v = vals[vals.length - 1].pct;
      else if (policy.standardsAggregation === 'decaying') { v = vals[0].pct; for (const x of vals.slice(1)) v = 0.35 * v + 0.65 * x.pct; }
      else v = sum(vals, (x) => x.pct) / vals.length;
      std.push({ g, v });
    }
    const useW = std.some((s) => Number(s.g.def.weight) > 0);
    const W = useW ? sum(std, (s) => Number(s.g.def.weight) || 0) : std.length;
    percent = W > 0 ? (sum(std, (s) => (useW ? Number(s.g.def.weight) || 0 : 1) * s.v) / W) * 100 : null;
    for (const s of std) {
      const w = useW ? Number(s.g.def.weight) || 0 : 1;
      rows.push({ name: s.g.def.name, weight: s.g.def.weight, effectiveWeight: W > 0 ? (w / W) * 100 : 0, earned: s.g.earned, possible: s.g.possible, percent: s.v * 100, contribution: W > 0 ? (w * s.v / W) * 100 : 0, count: s.g.items.length, dropped: s.g.dropped.map((d) => d.id) });
    }
    steps.push(`${pre}Standards (${policy.standardsAggregation}) averaged ${useW ? 'by weight' : 'equally'} → ${percent == null ? '—' : norm(percent)}%`);
  } else {
    const regular = groups.filter((g) => !g.def.isExtraCredit);
    const ecCats = groups.filter((g) => g.def.isExtraCredit);
    for (const g of regular) {
      if (g.def.unknown && g.items.length) warnings.push(`Category “${g.def.name}” is not in the policy; its ${g.items.length} assignment(s) carry no weight.`);
      if (g.possible === 0 && g.earned > 0) warnings.push(`Extra credit in “${g.def.name}” has no effect because the category has no graded points.`);
    }
    const nonEmpty = regular.filter((g) => g.pct != null && Number(g.def.weight) > 0);
    const denom = policy.renormalizeEmptyCategories
      ? sum(nonEmpty, (g) => Number(g.def.weight))
      : sum(regular.filter((g) => !g.def.unknown), (g) => Number(g.def.weight) || 0);
    if (denom > 0) {
      const base = sum(nonEmpty, (g) => Number(g.def.weight) * g.pct) / denom * 100;
      const bonus = sum(ecCats.filter((g) => g.pct != null), (g) => Number(g.def.weight) * g.pct) / denom * 100;
      percent = base + bonus;
      if (bonus) steps.push(`${pre}Extra-credit categories add ${norm(bonus)} points`);
    }
    for (const g of groups) {
      const w = Number(g.def.weight) || 0;
      const active = g.pct != null && w > 0 && (g.def.isExtraCredit || nonEmpty.includes(g));
      rows.push({ name: g.def.name, weight: w, effectiveWeight: denom > 0 && active ? (w / denom) * 100 : 0, earned: g.earned, possible: g.possible, percent: g.pct == null ? null : g.pct * 100, contribution: denom > 0 && active ? (w * g.pct / denom) * 100 : 0, count: g.items.length, dropped: g.dropped.map((d) => d.id), isExtraCredit: !!g.def.isExtraCredit, empty: g.pct == null });
    }
    const terms = nonEmpty.map((g) => `${g.def.weight}% × ${norm(g.pct * 100)}%`).join(' + ');
    steps.push(`${pre}Weighted: (${terms || 'no graded categories'}) ÷ ${denom}${policy.renormalizeEmptyCategories ? ' (empty categories renormalised away)' : ''} = ${percent == null ? '—' : norm(percent)}%`);
  }
  return { percent, categories: rows, warnings };
}

/**
 * Compute a course grade with a complete, inspectable breakdown.
 * Never treats ungraded work as zero; never invents data.
 */
export function computeGrade(course, policyOverride) {
  const policy = normalizePolicy(policyOverride ?? course.policy);
  const { items, excluded, warnings } = prepareItems(course, policy);
  const steps = [];
  let percent = null, categories = [], periods = [];
  if (policy.periods.length) {
    const parts = [];
    for (const p of policy.periods) {
      const r = computeGroup(items.filter((i) => i.period === p.id), policy, steps, p.id);
      warnings.push(...r.warnings);
      parts.push({ id: p.id, weight: Number(p.weight) || 0, percent: r.percent, categories: r.categories });
    }
    const have = parts.filter((p) => p.percent != null && p.weight > 0);
    const W = sum(have, (p) => p.weight);
    percent = W > 0 ? sum(have, (p) => p.weight * p.percent) / W : null;
    periods = parts.map((p) => ({ ...p, effectiveWeight: W > 0 && p.percent != null ? (p.weight / W) * 100 : 0 }));
    categories = parts.flatMap((p) => p.categories.map((c) => ({ ...c, period: p.id })));
    steps.push(`Periods: ${have.map((p) => `${p.weight}% × ${norm(p.percent)}% (${p.id})`).join(' + ') || 'none graded'} ÷ ${W} = ${percent == null ? '—' : norm(percent)}%`);
  } else {
    const r = computeGroup(items, policy, steps);
    percent = r.percent; categories = r.categories; warnings.push(...r.warnings);
  }
  const raw = percent;
  if (percent != null && policy.curve?.type && policy.curve.type !== 'none') {
    percent = applyCurve(percent, policy.curve);
    steps.push(`Curve (${policy.curve.type}) ${norm(raw)}% → ${norm(percent)}%`);
  }
  if (percent != null && policy.maxPercent != null && percent > policy.maxPercent) {
    steps.push(`Capped at ${policy.maxPercent}%`);
    percent = Number(policy.maxPercent);
  }
  const rounded = percent == null ? null : roundMode(percent, policy.rounding.mode, policy.rounding.decimals);
  if (percent != null && policy.rounding.mode !== 'none') steps.push(`Rounding (${policy.rounding.mode}, ${policy.rounding.decimals} dp): ${norm(percent)}% → ${rounded}%`);
  const letter = letterFor(rounded, policy.scale);
  if (letter) steps.push(`Letter: ${rounded}% → ${letter}`);
  return {
    percent: percent == null ? null : norm(percent), rawPercent: raw == null ? null : norm(raw),
    rounded, letter, method: policy.method, categories, periods, excluded, warnings,
    steps, items, policy,
  };
}

/** Compare the calculated grade with the grade Aeries reported and look for the cause. */
export function explainDiscrepancy(course) {
  const reported = course.reportedPercent;
  if (reported == null) return null;
  const base = computeGrade(course);
  const exact = base.percent;
  const result = {
    reported, calculated: base.rounded, diff: exact == null ? null : norm(exact - reported),
    matches: sameDisplayed(exact, reported),
    letterMatches: course.reportedMark && base.letter ? course.reportedMark.trim().toUpperCase() === base.letter.toUpperCase() : null,
    categoryChecks: [], hypotheses: [], general: [],
  };
  // 1) Category by category against Aeries' own totals: the most direct evidence.
  for (const rc of course.reportedCategories ?? []) {
    const mine = base.categories.find((k) => k.name.trim().toLowerCase() === String(rc.name).trim().toLowerCase());
    if (!mine) { if ((rc.max ?? 0) > 0) result.categoryChecks.push({ name: rc.name, aeries: rc, calc: null, matches: false, note: 'This category has no assignments in the app.' }); continue; }
    const empty = !(rc.max > 0) && !(mine.possible > 0);
    const ok = empty || (rc.percent != null && sameDisplayed(mine.percent, rc.percent)) || (rc.max != null && Math.abs(rc.max - mine.possible) <= 0.5 && Math.abs((rc.points ?? 0) - mine.earned) <= 0.5);
    const check = { name: rc.name, aeries: rc, calc: { earned: mine.earned, possible: mine.possible, percent: mine.percent }, matches: ok };
    if (!ok) {
      const dMax = rc.max != null ? norm(rc.max - mine.possible) : null, dPts = rc.points != null ? norm(rc.points - mine.earned) : null;
      check.note = dMax && Math.abs(dMax) > 0.5
        ? `Aeries counts ${dMax > 0 ? dMax : -dMax} ${dMax > 0 ? 'more' : 'fewer'} possible points here: an assignment is treated differently (extra credit, excused, ungraded, or not visible to students).`
        : dPts ? `Same possible points but ${dPts > 0 ? dPts : -dPts} ${dPts > 0 ? 'more' : 'fewer'} earned in Aeries: a score differs or a retake/late rule applies.` : 'Category percentages differ.';
    }
    result.categoryChecks.push(check);
  }
  if (result.matches) return result;
  // 2) Alternative policies that would reproduce Aeries' number (only ones that change the result).
  const p = normalizePolicy(course.policy);
  const variants = [];
  if (p.method === 'weighted') variants.push(['Teacher may use total points instead of category weights', { ...p, method: 'points' }]);
  if (p.method === 'points' && p.categories.some((c) => c.weight > 0)) variants.push(['Teacher may weight categories', { ...p, method: 'weighted' }]);
  variants.push([p.missingPolicy === 'zero' ? 'Missing work may not count yet' : 'Missing work may count as 0', { ...p, missingPolicy: p.missingPolicy === 'zero' ? 'exclude' : 'zero' }]);
  if (p.method === 'weighted') variants.push(['Empty categories may not be renormalised', { ...p, renormalizeEmptyCategories: !p.renormalizeEmptyCategories }]);
  if (p.categories.some((c) => c.dropLowest > 0)) variants.push(['Drop-lowest may not be applied yet', { ...p, categories: p.categories.map((c) => ({ ...c, dropLowest: 0 })) }]);
  if (p.latePenalty.enabled) variants.push(['Late penalties may already be included in the scores', { ...p, latePenalty: { ...p.latePenalty, enabled: false } }]);
  for (const rp of ['highest', 'latest', 'average']) if (rp !== p.retakePolicy && (course.assignments ?? []).some((a) => a.replaces)) variants.push([`Retakes may be merged by “${rp}”`, { ...p, retakePolicy: rp }]);
  if (p.curve.type !== 'none') variants.push(['The curve may not be applied in Aeries', { ...p, curve: { type: 'none' } }]);
  const tryCourse = (label, c, pol) => {
    const r = computeGrade(c, pol ?? c.policy);
    if (r.percent == null || (exact != null && Math.abs(r.percent - exact) < 1e-9)) return; // no effect → not an explanation
    result.hypotheses.push({ label, percent: norm(r.percent), diff: norm(r.percent - reported), matches: sameDisplayed(r.percent, reported) });
  };
  for (const [label, pol] of variants) tryCourse(label, course, pol);
  const ungraded = (course.assignments ?? []).filter((a) => a.score == null && !a.excused && !a.missing);
  if (ungraded.length) {
    const c = clone(course);
    for (const a of c.assignments) if (a.score == null && !a.excused && !a.missing) a.score = 0;
    tryCourse(`Teacher may be counting ${ungraded.length} ungraded assignment(s) as 0`, c);
  }
  const ec = (course.assignments ?? []).filter((a) => a.extraCredit && a.maxScore > 0);
  if (ec.length) {
    const c = clone(course);
    for (const a of c.assignments) if (a.extraCredit && a.maxScore > 0) a.extraCredit = false;
    tryCourse(`${ec.length} assignment(s) marked extra credit may count as regular work`, c);
  }
  if ((course.assignments ?? []).some((a) => a.weight != null && a.weight !== 1)) {
    const c = clone(course);
    for (const a of c.assignments) a.weight = 1;
    tryCourse('Assignment-specific weights may not be used', c);
  }
  result.hypotheses.sort((a, b) => (b.matches - a.matches) || Math.abs(a.diff) - Math.abs(b.diff));
  result.general = [
    'Assignments hidden from students (not yet published) can still count in the teacher’s gradebook.',
    'Category weights or the grading method may differ from what is configured here — check the course policy.',
    'Aeries may show a cached percentage from before the most recent scores were posted.',
  ];
  return result;
}

/** Running grade after each graded assignment (chronological). */
export function gradeHistory(course) {
  const dated = (course.assignments ?? []).filter((a) => a.date && (a.score != null || a.missing) && !a.excused).map((a) => a.date);
  const dates = [...new Set(dated)].sort();
  const out = [];
  for (const d of dates) {
    const c = { ...course, assignments: course.assignments.filter((a) => !a.date || a.date <= d || (a.score == null && !a.missing)) };
    const r = computeGrade(c);
    if (r.percent != null) out.push({ date: d, percent: r.percent });
  }
  return out;
}
