// Multi-year (grades 9–12) academic pathway analysis.
import { computeGPA } from './gpa.js';
import { computeGrade } from './grade.js';
import { ADVANCED, prereqsMet } from './scheduler.js';
import { sum, norm } from './util.js';

export const DEFAULT_REQUIREMENTS = {
  graduation: [
    { key: 'english', label: 'English', credits: 40 },
    { key: 'math', label: 'Mathematics', credits: 20 },
    { key: 'science', label: 'Science', credits: 20 },
    { key: 'social', label: 'Social Science', credits: 30 },
    { key: 'world', label: 'World Language / Arts / CTE', credits: 10 },
    { key: 'pe', label: 'Physical Education', credits: 20 },
    { key: 'elective', label: 'Electives', credits: 80 },
  ],
  totalCredits: 220,
  ag: [
    { key: 'a', label: 'A · History/Social Science', years: 2 },
    { key: 'b', label: 'B · English', years: 4 },
    { key: 'c', label: 'C · Mathematics', years: 3 },
    { key: 'd', label: 'D · Laboratory Science', years: 2 },
    { key: 'e', label: 'E · Language other than English', years: 2 },
    { key: 'f', label: 'F · Visual & Performing Arts', years: 1 },
    { key: 'g', label: 'G · College-Prep Elective', years: 1 },
  ],
  note: 'Default values are typical California figures — replace them with your district’s published requirements.',
};

const PASSING = (mark) => !['F', 'NP', 'NC', 'I', 'W', 'WF'].includes(String(mark ?? '').toUpperCase());
const AG_PASSING = (mark) => ['A+', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'P', 'CR'].includes(String(mark ?? '').toUpperCase());

/**
 * Normalise everything into one list of course "placements":
 * completed (transcript), current (in-progress courses), planned (from the plan).
 */
export function placements(store, plan) {
  const byCode = new Map((store.catalog ?? []).map((c) => [c.code, c]));
  const out = [];
  for (const e of store.transcript ?? []) {
    out.push({ code: e.courseCode, name: e.courseName, gradeLevel: Number(e.gradeLevel), status: 'completed', mark: e.mark, credits: Number(e.credits) || 0, ag: e.ag ?? byCode.get(e.courseCode)?.ag ?? null, requirement: e.requirement ?? byCode.get(e.courseCode)?.requirement ?? null, level: e.level ?? byCode.get(e.courseCode)?.level ?? 'standard', semesters: 1, workloadHours: byCode.get(e.courseCode)?.workloadHours ?? 0 });
  }
  const curGrade = Number(store.student?.gradeLevel) || null;
  for (const c of store.courses ?? []) {
    const cat = byCode.get(c.courseCode);
    // A year-long course that is in progress counts for both semesters.
    const year = cat ? cat.duration !== 'semester' : c.duration === 'year';
    const credits = year ? Number(cat?.credits ?? (Number(c.credits) || 0) * 2) || 0 : Number(c.credits ?? cat?.credits) || 0;
    out.push({ code: c.courseCode, name: c.name, gradeLevel: curGrade, status: 'current', credits, ag: c.ag ?? cat?.ag ?? null, requirement: c.requirement ?? cat?.requirement ?? null, level: c.designation ?? cat?.level ?? 'standard', semesters: year ? 2 : 1, workloadHours: cat?.workloadHours ?? 0 });
  }
  for (const [gl, items] of Object.entries(plan?.years ?? {})) {
    for (const it of items) {
      const cat = byCode.get(it.code);
      const semesters = cat?.duration === 'semester' ? 1 : 2;
      out.push({ code: it.code, name: cat?.name ?? it.code, gradeLevel: Number(gl), status: 'planned', expectedMark: it.expectedMark ?? plan.defaultExpectedMark ?? 'A', credits: Number(cat?.credits) || 0, ag: cat?.ag ?? null, requirement: cat?.requirement ?? null, level: cat?.level ?? 'standard', semesters, workloadHours: Number(cat?.workloadHours) || 0, schoolWeighted: !!cat?.schoolWeighted, ucHonors: !!cat?.ucHonors, inCatalog: !!cat });
    }
  }
  return out;
}

export function analyzePlan(store, plan, requirements = store.requirements ?? DEFAULT_REQUIREMENTS) {
  const P = placements(store, plan);
  const byCode = new Map((store.catalog ?? []).map((c) => [c.code, c]));
  const issues = [];
  // graduation credits
  // Credits beyond a subject's requirement (or with no subject) overflow into electives.
  const electiveKey = requirements.graduation.find((r) => r.key === 'elective') ? 'elective' : null;
  const known = new Set(requirements.graduation.map((r) => r.key));
  const overflow = { completed: 0, current: 0, planned: 0 };
  const grad = requirements.graduation.filter((r) => r.key !== electiveKey).map((r) => {
    const rows = P.filter((p) => p.requirement === r.key && (p.status !== 'completed' || PASSING(p.mark)));
    const by = (s) => norm(sum(rows.filter((p) => p.status === s), (p) => p.credits));
    const completed = by('completed'), current = by('current'), planned = by('planned');
    const total = norm(completed + current + planned);
    let extra = Math.max(0, total - r.credits);
    for (const k of ['planned', 'current', 'completed']) { const take = Math.min(extra, { completed, current, planned }[k]); overflow[k] += take; extra -= take; }
    if (total < r.credits) issues.push({ severity: 'error', kind: 'requirement', message: `${r.label}: ${total}/${r.credits} credits (short ${norm(r.credits - total)})` });
    return { ...r, completed, current, planned, total, met: total >= r.credits };
  });
  if (electiveKey) {
    const r = requirements.graduation.find((x) => x.key === electiveKey);
    const rows = P.filter((p) => (p.requirement === electiveKey || !known.has(p.requirement)) && (p.status !== 'completed' || PASSING(p.mark)));
    const by = (s) => norm(sum(rows.filter((p) => p.status === s), (p) => p.credits) + overflow[s]);
    const completed = by('completed'), current = by('current'), planned = by('planned');
    const total = norm(completed + current + planned);
    if (total < r.credits) issues.push({ severity: 'error', kind: 'requirement', message: `${r.label}: ${total}/${r.credits} credits incl. overflow (short ${norm(r.credits - total)})` });
    grad.push({ ...r, completed, current, planned, total, met: total >= r.credits, includesOverflow: true });
  }
  const totalCredits = norm(sum(P.filter((p) => p.status !== 'completed' || PASSING(p.mark)), (p) => p.credits));
  if (requirements.totalCredits && totalCredits < requirements.totalCredits) issues.push({ severity: 'error', kind: 'requirement', message: `Total credits ${totalCredits}/${requirements.totalCredits}` });
  // A–G (years; each completed/current transcript row = one semester)
  const ag = requirements.ag.map((r) => {
    const rows = P.filter((p) => p.ag === r.key && (p.status !== 'completed' || AG_PASSING(p.mark)));
    const years = norm(sum(rows, (p) => p.semesters) / 2);
    if (years < r.years) issues.push({ severity: 'warning', kind: 'ag', message: `UC/CSU ${r.label}: ${years}/${r.years} year(s)` });
    return { ...r, needed: r.years, years, met: years >= r.years };
  });
  // prerequisites, coreqs, eligibility, availability, load
  const before = (gl) => new Set(P.filter((p) => p.status === 'completed' || p.status === 'current' || (p.status === 'planned' && p.gradeLevel < gl)).map((p) => p.code));
  for (const p of P.filter((x) => x.status === 'planned')) {
    const cat = byCode.get(p.code);
    if (!cat) { issues.push({ severity: 'warning', kind: 'catalog', message: `${p.code} (grade ${p.gradeLevel}) is not in the catalog — requirements cannot be verified` }); continue; }
    const unmet = prereqsMet(cat, before(p.gradeLevel));
    if (unmet.length) issues.push({ severity: 'error', kind: 'prereq', message: `${cat.name} in grade ${p.gradeLevel}: prerequisite ${unmet.map((g) => g.join(' or ')).join('; ')} not completed earlier` });
    for (const co of cat.corequisites ?? []) {
      const ok = P.some((x) => x.code === co && (x.gradeLevel <= p.gradeLevel || x.status !== 'planned'));
      if (!ok) issues.push({ severity: 'error', kind: 'coreq', message: `${cat.name} requires ${co} in the same year or earlier` });
    }
    if (cat.gradeLevels?.length && !cat.gradeLevels.includes(p.gradeLevel)) issues.push({ severity: 'error', kind: 'eligibility', message: `${cat.name} is only open to grades ${cat.gradeLevels.join(', ')} (planned for ${p.gradeLevel})` });
  }
  const dup = new Map();
  for (const p of P.filter((x) => x.status !== 'completed' || PASSING(x.mark))) dup.set(p.code, (dup.get(p.code) ?? 0) + 1);
  for (const [code, n] of dup) if (n > 2 && byCode.get(code)?.duration !== 'semester') issues.push({ severity: 'warning', kind: 'duplicate', message: `${code} appears ${n} times` });
  const years = [9, 10, 11, 12].map((gl) => {
    const rows = P.filter((p) => p.gradeLevel === gl);
    const load = sum(rows.filter((r) => r.status !== 'completed'), (r) => r.semesters / 2) + sum(rows.filter((r) => r.status === 'completed'), (r) => r.semesters / 2);
    const max = Number(plan?.maxCoursesPerYear) || 7;
    if (load > max) issues.push({ severity: 'warning', kind: 'load', message: `Grade ${gl}: ${load} year-long course equivalents exceed the limit of ${max}` });
    return { gradeLevel: gl, rows, load, workload: norm(sum(rows, (r) => r.workloadHours * (r.semesters / 2))), advanced: rows.filter((r) => ADVANCED.has(r.level)).length };
  });
  // bottlenecks: prerequisite chain depth vs remaining years
  const done = new Set(P.filter((p) => p.status !== 'planned').map((p) => p.code));
  for (const p of P.filter((x) => x.status === 'planned')) {
    const remainingChain = chainRemaining(p.code, byCode, done);
    const yearsAvail = p.gradeLevel - (Number(store.student?.gradeLevel) || 9) + 1;
    if (remainingChain > yearsAvail) issues.push({ severity: 'error', kind: 'bottleneck', message: `${p.name}: ${remainingChain - 1} prerequisite step(s) still needed but only ${yearsAvail - 1} year(s) before grade ${p.gradeLevel}` });
  }
  // projections
  // Projected GPA: transcript + in-progress courses at their current letter + plan at expected marks.
  const curGL = Number(store.student?.gradeLevel) || null;
  const entries = [
    ...(store.transcript ?? []),
    ...(store.courses ?? []).map((c) => ({ id: `cur_${c.id}`, courseName: c.name, courseCode: c.courseCode, gradeLevel: curGL, mark: computeGrade(c).letter, credits: Number(c.credits) || 5, ag: c.ag ?? byCode.get(c.courseCode)?.ag ?? null, schoolWeighted: !!c.schoolWeighted, ucHonors: !!c.ucHonors, year: `G${curGL}`, term: c.term || 'S1' })),
    ...P.filter((p) => p.status === 'planned').flatMap((p, i) => Array.from({ length: p.semesters }, (_, s) => ({ id: `plan_${i}_${s}`, courseName: p.name, courseCode: p.code, gradeLevel: p.gradeLevel, mark: p.expectedMark, credits: p.semesters === 2 ? p.credits / 2 : p.credits, ag: p.ag, schoolWeighted: p.schoolWeighted, ucHonors: p.ucHonors, year: `G${p.gradeLevel}`, term: `S${s + 1}` }))),
  ];
  const s = store.settings ?? {};
  const projected = { weighted: computeGPA(entries, 'weighted', s).gpa, unweighted: computeGPA(entries, 'unweighted', s).gpa, ucCapped: computeGPA(entries, 'ucCapped', s).gpa };
  return {
    placements: P, grad, ag, years, issues, totalCredits,
    rigor: P.filter((p) => ADVANCED.has(p.level)).length,
    workload: norm(sum(years, (y) => y.workload)),
    projected,
    graduationEligible: grad.every((g) => g.met) && (!requirements.totalCredits || totalCredits >= requirements.totalCredits) && !issues.some((i) => i.kind === 'prereq' || i.kind === 'coreq'),
  };
}

function chainRemaining(code, byCode, done, seen = new Set()) {
  if (done.has(code) || seen.has(code)) return 0;
  seen.add(code);
  const cat = byCode.get(code);
  let worst = 0;
  for (const g of cat?.prerequisites ?? []) {
    const opts = (Array.isArray(g) ? g : [g]).map((c) => chainRemaining(c, byCode, done, new Set(seen)));
    worst = Math.max(worst, Math.min(...opts));
  }
  return 1 + worst;
}

/** Layered DAG of prerequisite relations for the plan's courses (+ their ancestors). */
export function prerequisiteGraph(store, plan) {
  const byCode = new Map((store.catalog ?? []).map((c) => [c.code, c]));
  const P = placements(store, plan);
  const status = new Map();
  for (const p of P) if (!status.has(p.code) || p.status === 'completed') status.set(p.code, p.status);
  const nodes = new Map();
  const edges = [];
  const visit = (code) => {
    if (nodes.has(code)) return;
    nodes.set(code, { code, name: byCode.get(code)?.name ?? code, status: status.get(code) ?? 'not-planned', level: byCode.get(code)?.level ?? 'standard' });
    for (const g of byCode.get(code)?.prerequisites ?? []) for (const c of Array.isArray(g) ? g : [g]) { edges.push({ from: c, to: code, alternative: (Array.isArray(g) ? g : [g]).length > 1 }); visit(c); }
  };
  for (const p of P) visit(p.code);
  // layer = longest path from a root
  const layer = new Map();
  const L = (code, seen = new Set()) => {
    if (layer.has(code)) return layer.get(code);
    if (seen.has(code)) return 0;
    seen.add(code);
    const ins = edges.filter((e) => e.to === code);
    const v = ins.length ? 1 + Math.max(...ins.map((e) => L(e.from, seen))) : 0;
    layer.set(code, v);
    return v;
  };
  for (const n of nodes.values()) n.layer = L(n.code);
  return { nodes: [...nodes.values()], edges };
}

export function comparePlans(store, plans) {
  return plans.map((p) => {
    const a = analyzePlan(store, p);
    return { id: p.id, name: p.name, projected: a.projected, rigor: a.rigor, workload: a.workload, eligible: a.graduationEligible, errors: a.issues.filter((i) => i.severity === 'error').length, warnings: a.issues.filter((i) => i.severity === 'warning').length, agMet: a.ag.filter((x) => x.met).length, agTotal: a.ag.length, totalCredits: a.totalCredits };
  });
}
