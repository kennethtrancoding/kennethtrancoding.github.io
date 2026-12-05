// Academic data store schema, merge rules and scenario (what-if) overlays.
// The same JSON shape is written by the Mac app (Export → .aidata.json) so data
// can move Mac → iPhone without any server.

import { computeGrade, defaultPolicy } from './grade.js';
import { DEFAULT_REQUIREMENTS } from './planner.js';
import { DEFAULT_WEIGHTS } from './scheduler.js';
import { clone, uid } from './util.js';

export const SCHEMA_VERSION = 1;

export function emptyStore() {
  return {
    kind: 'academic-intelligence-store', schemaVersion: SCHEMA_VERSION,
    student: null, portal: { baseURL: '', lastSync: null, source: null },
    courses: [], transcript: [], catalog: [], attendance: null, requirements: clone(DEFAULT_REQUIREMENTS),
    plans: [], scenarios: [], history: [], changes: [], scheduleRequests: [],
    settings: {
      gradePoints: null, schoolBonus: 1, replacementPolicy: 'none', defaultTarget: 90,
      targets: {}, hours: {}, scheduleWeights: { ...DEFAULT_WEIGHTS }, scheduleConstraints: { maxPerTerm: 7, blockedPeriods: [], freePeriods: [], wantFreePeriods: [], locked: {}, allowFull: false, enforcePrereqs: true },
      autoSyncMinutes: 30,
    },
    meta: { synthetic: false, createdAt: new Date().toISOString() },
  };
}

export function migrate(raw) {
  if (!raw || raw.kind !== 'academic-intelligence-store') throw new Error('Not an Academic Intelligence data file.');
  const base = emptyStore();
  const s = { ...base, ...raw, settings: { ...base.settings, ...(raw.settings ?? {}) }, portal: { ...base.portal, ...(raw.portal ?? {}) }, meta: { ...base.meta, ...(raw.meta ?? {}) } };
  s.settings.scheduleConstraints = { ...base.settings.scheduleConstraints, ...(raw.settings?.scheduleConstraints ?? {}) };
  for (const c of s.courses) { c.policy = { ...defaultPolicy(), ...(c.policy ?? {}) }; c.assignments ??= []; }
  // Earlier captures could give every class the same blank id ("|"), which merged classes into each other.
  // Drop those synced classes; the next sync re-creates them correctly (user-edited policies are lost for them).
  const junk = (k) => k != null && !/[^|\s]/.test(String(k));
  if (s.courses.some((c) => c.dataSource === 'aeries' && junk(c.aeriesKey))) {
    s.courses = s.courses.filter((c) => !(c.dataSource === 'aeries' && junk(c.aeriesKey)));
    s.history = (s.history ?? []).filter((h) => !junk(h.courseKey));
    s.changes = [];
    s.portal.lastSync = null; // forces the next automatic sync
  }
  s.schemaVersion = SCHEMA_VERSION;
  return s;
}

const realKey = (k) => (k && /[^|\s]/.test(String(k)) ? k : null);
const courseMatch = (a, b) => (realKey(a.aeriesKey) && a.aeriesKey === b.aeriesKey) || (a.name === b.name && String(a.period ?? '') === String(b.period ?? ''));
const asgMatch = (a, b) => (a.aeriesKey && a.aeriesKey === b.aeriesKey) || (a.name === b.name && (a.date ?? '') === (b.date ?? ''));

/**
 * Merge freshly retrieved courses into the store. Retrieved values win for
 * facts (scores, flags, reported grades); user-owned settings (policy edits,
 * hours, weights, local notes) are preserved. Returns a list of changes.
 */
export function mergeCourses(store, incoming, { source = 'aeries', at = new Date().toISOString() } = {}) {
  const changes = [];
  for (const inc of incoming) {
    const existing = store.courses.find((c) => courseMatch(c, inc));
    if (!existing) { store.courses.push(inc); changes.push({ at, kind: 'course-added', course: inc.name }); continue; }
    const before = computeGrade(existing).rounded;
    for (const k of ['teacher', 'period', 'room', 'term', 'reportedPercent', 'reportedMark', 'lastUpdated', 'missingCount', 'courseCode']) if (inc[k] != null && inc[k] !== '') existing[k] = inc[k];
    if (!existing.policy?.userEdited && inc.policy) {
      existing.policy = { ...existing.policy, rounding: inc.policy.rounding ?? existing.policy?.rounding, ...(inc.policy.scale ? { scale: inc.policy.scale, scaleInferred: inc.policy.scaleInferred } : {}) };
      if (inc.policy.categories?.length) existing.policy = { ...existing.policy, method: inc.policy.method, categories: inc.policy.categories };
    }
    if (inc.reportedCategories) existing.reportedCategories = inc.reportedCategories;
    const merged = [];
    for (const a of inc.assignments) {
      const old = existing.assignments.find((x) => asgMatch(x, a));
      if (!old) { merged.push(a); changes.push({ at, kind: 'assignment-added', course: existing.name, assignment: a.name, score: a.score, maxScore: a.maxScore }); continue; }
      if (old.score !== a.score || old.missing !== a.missing || old.excused !== a.excused) changes.push({ at, kind: 'score-changed', course: existing.name, assignment: a.name, from: old.score, to: a.score, maxScore: a.maxScore, missing: a.missing });
      merged.push({ ...a, id: old.id, weight: old.weight ?? 1, replaces: old.replaces ?? null, daysLate: old.daysLate ?? a.daysLate, notes: old.notes });
    }
    // keep manually-added local assignments; drop retrieved ones that vanished
    for (const old of existing.assignments) if (old.source !== source && !merged.some((m) => m.id === old.id)) merged.push(old);
    existing.assignments = merged;
    existing.dataSource = source;
    const after = computeGrade(existing).rounded;
    if (before !== after) changes.push({ at, kind: 'grade-changed', course: existing.name, from: before, to: after });
  }
  store.changes = [...changes, ...(store.changes ?? [])].slice(0, 500);
  snapshot(store, at);
  return changes;
}

export function snapshot(store, at = new Date().toISOString()) {
  const day = at.slice(0, 10);
  for (const c of store.courses) {
    const r = computeGrade(c);
    const key = c.aeriesKey ?? c.id;
    const prev = store.history.findLast?.((h) => h.courseKey === key) ?? [...store.history].reverse().find((h) => h.courseKey === key);
    if (prev && prev.date === day) { prev.calculated = r.rounded; prev.reported = c.reportedPercent ?? null; continue; }
    store.history.push({ courseKey: key, course: c.name, date: day, calculated: r.rounded, reported: c.reportedPercent ?? null });
  }
}

/* ---------------- What-if scenarios ---------------- */

export function newScenario(course, name = 'Scenario') {
  return { id: uid('scn'), name, courseId: course.id, ops: [], createdAt: new Date().toISOString() };
}

/** Apply scenario operations to a deep copy of the course; real data is never touched. */
export function applyScenario(course, scenario) {
  const c = clone(course);
  for (const op of scenario?.ops ?? []) {
    const find = (id) => c.assignments.find((a) => a.id === id);
    switch (op.type) {
      case 'setScore': { const a = find(op.id); if (a) { a.score = op.score; a.missing = false; if (op.excused != null) a.excused = op.excused; } break; }
      case 'setExcused': { const a = find(op.id); if (a) a.excused = !!op.value; break; }
      case 'add': c.assignments.push({ ...op.assignment, hypothetical: true }); break;
      case 'remove': c.assignments = c.assignments.filter((a) => a.id !== op.id); break;
      case 'setCategoryWeight': { const k = c.policy.categories.find((x) => x.name === op.category); if (k) k.weight = op.weight; break; }
      case 'setPolicy': c.policy = { ...c.policy, ...op.patch }; break;
      case 'retake': c.assignments.push({ id: op.id ?? uid('retake'), name: `${op.name ?? 'Retake'}`, category: op.category, maxScore: op.maxScore, score: op.score, replaces: op.replaces, date: op.date ?? null, hypothetical: true }); break;
      default: break;
    }
  }
  return c;
}

export function describeOp(op, course) {
  const n = (id) => course.assignments.find((a) => a.id === id)?.name ?? 'assignment';
  switch (op.type) {
    case 'setScore': return `${n(op.id)} → ${op.score}`;
    case 'setExcused': return `${n(op.id)} ${op.value ? 'excused' : 'un-excused'}`;
    case 'add': return `Add “${op.assignment.name}” ${op.assignment.score ?? '?'}/${op.assignment.maxScore} (${op.assignment.category})`;
    case 'remove': return `Remove ${n(op.id)}`;
    case 'setCategoryWeight': return `${op.category} weight → ${op.weight}%`;
    case 'setPolicy': return `Policy: ${Object.keys(op.patch).join(', ')}`;
    case 'retake': return `Retake of ${n(op.replaces)}: ${op.score}/${op.maxScore}`;
    default: return op.type;
  }
}
