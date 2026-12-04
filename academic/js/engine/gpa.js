// GPA engine. Each methodology is an explicit, inspectable rule set; nothing is
// assumed about which courses earn extra weight — that is a per-entry flag
// (`schoolWeighted` for the school's weighted GPA, `ucHonors` for UC/CSU).

import { norm, sum } from './util.js';

export const DEFAULT_POINTS = { 'A+': 4, A: 4, 'A-': 4, 'B+': 3, B: 3, 'B-': 3, 'C+': 2, C: 2, 'C-': 2, 'D+': 1, D: 1, 'D-': 1, F: 0 };
export const PLUS_MINUS_POINTS = { 'A+': 4.3, A: 4, 'A-': 3.7, 'B+': 3.3, B: 3, 'B-': 2.7, 'C+': 2.3, C: 2, 'C-': 1.7, 'D+': 1.3, D: 1, 'D-': 0.7, F: 0 };
export const NON_GPA_MARKS = new Set(['P', 'NP', 'CR', 'NC', 'I', 'IP', 'W', 'WF', 'WP', 'AUD', 'NM', '']);

export const METHODOLOGIES = {
  unweighted: { id: 'unweighted', label: 'Unweighted', gradeLevels: null, agOnly: false, bonus: 'none', creditWeighted: true, plusMinus: 'settings' },
  weighted: { id: 'weighted', label: 'Weighted (school)', gradeLevels: null, agOnly: false, bonus: 'school', creditWeighted: true, plusMinus: 'settings', bonusMinPoints: 2 },
  ucCapped: { id: 'ucCapped', label: 'UC capped weighted', gradeLevels: [10, 11], agOnly: true, bonus: 'uc', capTotal: 8, cap10: 4, creditWeighted: false, plusMinus: 'none', bonusMinPoints: 2, replacement: 'uc' },
  ucUncapped: { id: 'ucUncapped', label: 'UC fully weighted', gradeLevels: [10, 11], agOnly: true, bonus: 'uc', capTotal: null, creditWeighted: false, plusMinus: 'none', bonusMinPoints: 2, replacement: 'uc' },
  ucUnweighted: { id: 'ucUnweighted', label: 'UC unweighted', gradeLevels: [10, 11], agOnly: true, bonus: 'none', creditWeighted: false, plusMinus: 'none', replacement: 'uc' },
  csu: { id: 'csu', label: 'CSU GPA', gradeLevels: [10, 11], agOnly: true, bonus: 'uc', capTotal: 8, cap10: null, creditWeighted: false, plusMinus: 'none', bonusMinPoints: 2, replacement: 'uc' },
};

export function basePoints(mark, settings = {}, method = {}) {
  const m = String(mark ?? '').trim().toUpperCase();
  if (NON_GPA_MARKS.has(m)) return null;
  const table = method.plusMinus === 'none' ? DEFAULT_POINTS : (settings.gradePoints ?? DEFAULT_POINTS);
  return m in table ? table[m] : null;
}

function applyReplacement(entries, policy, settings, method) {
  const excluded = new Map();
  if (!policy || policy === 'none') return excluded;
  for (const e of entries) {
    if (!e.repeatOf) continue;
    const orig = entries.find((o) => o.id === e.repeatOf);
    if (!orig) continue;
    const po = basePoints(orig.mark, settings, method), pr = basePoints(e.mark, settings, method);
    if (policy === 'latest') excluded.set(orig.id, `Replaced by repeat “${e.courseName}” (${e.term ?? ''} ${e.year ?? ''})`);
    else if (policy === 'highest') {
      if ((pr ?? -1) >= (po ?? -1)) excluded.set(orig.id, 'Replaced by higher repeat grade'); else excluded.set(e.id, 'Lower repeat grade not counted');
    } else if (policy === 'uc') {
      if (po != null && po < 2) excluded.set(orig.id, 'UC: D/F replaced by repeat');
      else excluded.set(e.id, 'UC: repeat of a C-or-better course is not counted');
    }
  }
  return excluded;
}

/** Compute a GPA under one methodology. entries = transcript rows (one per term grade). */
export function computeGPA(entries, methodology, settings = {}) {
  const method = typeof methodology === 'string' ? (METHODOLOGIES[methodology] ?? settings.customMethods?.[methodology]) : methodology;
  const replacement = method.replacement ?? settings.replacementPolicy ?? 'none';
  const replaced = applyReplacement(entries, replacement, settings, method);
  const rows = [];
  for (const e of entries) {
    let reason = null;
    const base = basePoints(e.mark, settings, method);
    if (e.includeInGPA === false) reason = 'Excluded manually';
    else if (base == null) reason = `Mark “${e.mark}” does not carry grade points`;
    else if (method.gradeLevels && !method.gradeLevels.includes(Number(e.gradeLevel))) reason = `Grade ${e.gradeLevel} not counted (uses ${method.gradeLevels.join('–')})`;
    else if (method.agOnly && !e.ag) reason = 'Not an A–G course';
    else if (replaced.has(e.id)) reason = replaced.get(e.id);
    const units = method.creditWeighted ? (Number(e.credits) || 0) : 1;
    if (!reason && units <= 0) reason = 'Zero credits';
    rows.push({ entry: e, included: !reason, reason, base, bonus: 0, units });
  }
  // honors bonuses
  const minPts = method.bonusMinPoints ?? 2;
  const eligible = rows.filter((r) => r.included && r.base >= minPts && (method.bonus === 'school' ? r.entry.schoolWeighted : method.bonus === 'uc' ? r.entry.ucHonors : false));
  let used10 = 0, used = 0;
  // deterministic order: 10th grade first (so a 10th-grade cap is honoured), then chronological
  eligible.sort((a, b) => (Number(a.entry.gradeLevel) - Number(b.entry.gradeLevel)) || String(a.entry.year ?? '').localeCompare(String(b.entry.year ?? '')));
  for (const r of eligible) {
    if (method.capTotal != null && used >= method.capTotal) { r.bonusNote = `Honors cap (${method.capTotal}) reached`; continue; }
    if (method.cap10 != null && Number(r.entry.gradeLevel) === 10 && used10 >= method.cap10) { r.bonusNote = `10th-grade honors cap (${method.cap10}) reached`; continue; }
    r.bonus = method.bonus === 'school' ? (Number(settings.schoolBonus ?? 1)) : 1;
    used++; if (Number(r.entry.gradeLevel) === 10) used10++;
  }
  const inc = rows.filter((r) => r.included);
  const pts = sum(inc, (r) => (r.base + r.bonus) * r.units);
  const units = sum(inc, (r) => r.units);
  return { method, gpa: units > 0 ? norm(pts / units) : null, points: norm(pts), units: norm(units), count: inc.length, honorsUsed: used, rows };
}

function groupKey(e, by) {
  if (by === 'term') return `${e.year ?? '?'} ${e.term ?? ''}`.trim();
  if (by === 'year') return String(e.year ?? '?');
  return `Grade ${e.gradeLevel ?? '?'}`;
}

/** GPA per term / year, plus running cumulative. */
export function gpaSeries(entries, methodology, settings, by = 'term') {
  const keys = [...new Set(entries.map((e) => groupKey(e, by)))].sort();
  const out = [];
  for (const k of keys) {
    const inTerm = entries.filter((e) => groupKey(e, by) === k);
    const upTo = entries.filter((e) => groupKey(e, by) <= k);
    out.push({ key: k, gpa: computeGPA(inTerm, methodology, settings).gpa, cumulative: computeGPA(upTo, methodology, settings).gpa });
  }
  return out;
}

/** Effect of each course on the cumulative GPA (GPA with − GPA without). */
export function contributions(entries, methodology, settings) {
  const all = computeGPA(entries, methodology, settings).gpa;
  return entries.map((e) => {
    const without = computeGPA(entries.filter((x) => x.id !== e.id), methodology, settings).gpa;
    return { entry: e, delta: all == null || without == null ? null : norm(all - without) };
  }).sort((a, b) => (a.delta ?? 0) - (b.delta ?? 0));
}

/**
 * Reverse GPA: what grades do future courses need for a cumulative target?
 * future = [{ name, credits, schoolWeighted, ucHonors, ag, gradeLevel }]
 */
export function solveGPA(entries, methodology, settings, target, future) {
  const method = typeof methodology === 'string' ? METHODOLOGIES[methodology] : methodology;
  const cur = computeGPA(entries, method, settings);
  const counted = future.filter((f) => (!method.gradeLevels || method.gradeLevels.includes(Number(f.gradeLevel))) && (!method.agOnly || f.ag));
  if (!counted.length) return { status: 'no-future', current: cur.gpa, explanation: 'None of the planned courses count toward this GPA methodology.' };
  const units = counted.map((f) => (method.creditWeighted ? Number(f.credits) || 0 : 1));
  const U = cur.units + sum(units);
  const needPts = target * U - cur.points;
  const bonusable = counted.map((f) => (method.bonus === 'school' ? !!f.schoolWeighted : method.bonus === 'uc' ? !!f.ucHonors : false));
  const capLeft = method.capTotal != null ? Math.max(0, method.capTotal - cur.honorsUsed) : Infinity;
  const bonusSlots = Math.min(bonusable.filter(Boolean).length, capLeft);
  const bonusValue = method.bonus === 'school' ? Number(settings.schoolBonus ?? 1) : 1;
  let left = bonusSlots;
  const maxPts = sum(counted.map((_, i) => { const b = bonusable[i] && left > 0 ? (left--, bonusValue) : 0; return (4 + b) * units[i]; }));
  const minPts = 0;
  const res = { current: cur.gpa, target, requiredPoints: norm(needPts), requiredAverage: norm(needPts / sum(units)), maxAchievable: norm((cur.points + maxPts) / U), minAchievable: norm((cur.points + minPts) / U) };
  if (needPts > maxPts + 1e-9) return { ...res, status: 'impossible', explanation: `Straight A's${bonusable.some(Boolean) ? ' (with every available honors bonus)' : ''} in all ${counted.length} counted future course(s) reach only ${res.maxAchievable}.` };
  if (needPts <= 1e-9) return { ...res, status: 'guaranteed', explanation: `Even failing every future course keeps the GPA at ${res.minAchievable} or higher.` };
  // grade combinations: fewest A's, then fewest B's (equal-unit courses assumed for combos)
  const n = counted.length, combos = [];
  const avgUnit = sum(units) / n;
  // Grades of C or better keep their honors bonus, so the bonus total is constant across A/B/C mixes.
  for (let a = 0; a <= n; a++) for (let b = 0; a + b <= n; b++) {
    const c = n - a - b;
    const pts = (4 * a + 3 * b + 2 * c + bonusSlots * bonusValue) * avgUnit;
    if (pts >= needPts - 1e-9) { combos.push({ A: a, B: b, C: c }); break; }
  }
  combos.sort((x, y) => x.A - y.A || x.B - y.B);
  return { ...res, status: 'possible', combos: combos.slice(0, 6), explanation: `You need an average of ${res.requiredAverage} grade points per ${method.creditWeighted ? 'credit' : 'semester course'} across ${counted.length} future course(s)${units.some((u) => u !== avgUnit) ? ' (combinations assume equal credit per course)' : ''}.` };
}

/** Convenience: every methodology at once. */
export function allGPAs(entries, settings) {
  const out = {};
  for (const id of Object.keys(METHODOLOGIES)) out[id] = computeGPA(entries, id, settings);
  for (const [id, m] of Object.entries(settings.customMethods ?? {})) out[id] = computeGPA(entries, m, settings);
  return out;
}
