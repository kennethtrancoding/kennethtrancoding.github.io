// CSV / text / Aeries-capture importers. Every importer returns drafts plus
// warnings for a review step; nothing is committed without the user's approval.

import { uid } from './util.js';
import { defaultPolicy, inferScale } from './grade.js';

export function parseCSV(text) {
  const rows = [];
  let row = [], field = '', q = false;
  const s = String(text ?? '').replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',' || ch === '\t') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

const keyOf = (h) => String(h).toLowerCase().replace(/[^a-z0-9]/g, '');

function mapHeaders(header, aliases) {
  const idx = {};
  header.forEach((h, i) => {
    const k = keyOf(h);
    for (const [field, names] of Object.entries(aliases)) if (idx[field] == null && names.includes(k)) idx[field] = i;
  });
  return idx;
}

function toObjects(text, aliases) {
  const rows = parseCSV(text);
  if (rows.length < 2) return { objects: [], unmapped: [], header: rows[0] ?? [] };
  const header = rows[0];
  const idx = mapHeaders(header, aliases);
  const unmapped = header.filter((_, i) => !Object.values(idx).includes(i));
  const objects = rows.slice(1).map((r) => Object.fromEntries(Object.entries(idx).map(([f, i]) => [f, (r[i] ?? '').trim()])));
  return { objects, unmapped, header, mapped: Object.keys(idx) };
}

const num = (v) => {
  if (v == null || String(v).trim() === '') return null;
  const n = Number(String(v).replace(/[%,$\s]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const truthy = (v) => /^(y|yes|true|1|x|✓)$/i.test(String(v ?? '').trim());

export function normalizeDate(v) {
  if (!v) return null;
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (m) { const y = m[3].length === 2 ? `20${m[3]}` : m[3]; return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`; }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/** Parse "8/10", "8 / 10", "8 out of 10" into score + max. */
export function parseScore(v) {
  const s = String(v ?? '').trim();
  const m = s.match(/^(-?[\d.]+)\s*(?:\/|out of)\s*([\d.]+)$/i);
  if (m) return { score: Number(m[1]), maxScore: Number(m[2]) };
  return { score: num(s), maxScore: null };
}

const ASSIGNMENT_ALIASES = {
  course: ['course', 'class', 'coursename', 'classname', 'gradebook'],
  name: ['assignment', 'name', 'assignmentname', 'description', 'title'],
  category: ['category', 'type', 'assignmenttype', 'cat'],
  score: ['score', 'points', 'earned', 'pointsearned', 'mark', 'pts'],
  maxScore: ['max', 'maxscore', 'possible', 'pointspossible', 'outof', 'total', 'maxpoints'],
  date: ['date', 'due', 'duedate', 'dateassigned', 'datedue'],
  status: ['status', 'flags', 'comment', 'comments'],
  missing: ['missing'], excused: ['excused', 'exempt'], late: ['late'], extraCredit: ['extracredit', 'ec'],
  weight: ['weight', 'multiplier'], period: ['gradingperiod', 'term', 'quarter'],
};

export function importAssignmentsCSV(text, defaultCourse = 'Imported course') {
  const { objects, unmapped, mapped } = toObjects(text, ASSIGNMENT_ALIASES);
  const warnings = [];
  if (!mapped?.includes('name')) warnings.push('No assignment-name column found (expected “Assignment” or “Name”).');
  if (unmapped.length) warnings.push(`Ignored columns: ${unmapped.join(', ')}`);
  const courses = new Map();
  objects.forEach((o, i) => {
    const cname = o.course || defaultCourse;
    if (!courses.has(cname)) courses.set(cname, { id: uid('course'), name: cname, courseCode: '', teacher: '', period: '', designation: 'standard', credits: 5, policy: defaultPolicy(), assignments: [], dataSource: 'import' });
    const sc = parseScore(o.score);
    const max = num(o.maxScore) ?? sc.maxScore;
    const status = String(o.status ?? '').toLowerCase();
    if (max == null) warnings.push(`Row ${i + 2}: no max points — set it during review.`);
    courses.get(cname).assignments.push({
      id: uid('a'), name: o.name || `Row ${i + 2}`, category: o.category || 'Uncategorized', date: normalizeDate(o.date),
      score: sc.score, maxScore: max ?? 0,
      missing: truthy(o.missing) || /missing/.test(status), excused: truthy(o.excused) || /excused|exempt/.test(status),
      late: truthy(o.late) || /late/.test(status), extraCredit: truthy(o.extraCredit) || /extra credit/.test(status),
      weight: num(o.weight) ?? 1, gradingPeriod: o.period || null, source: 'import',
    });
  });
  for (const c of courses.values()) {
    const cats = [...new Set(c.assignments.map((a) => a.category))];
    c.policy.categories = cats.map((n) => ({ name: n, weight: 0, dropLowest: 0 }));
  }
  return { courses: [...courses.values()], warnings };
}

const CATALOG_ALIASES = {
  code: ['code', 'coursecode', 'courseid', 'id', 'number', 'coursenumber', 'crs'],
  name: ['name', 'course', 'coursename', 'title', 'coursetitle'],
  department: ['department', 'dept', 'subject'],
  level: ['level', 'designation', 'type'],
  grades: ['grades', 'gradelevels', 'grade', 'eligiblegrades'],
  prerequisites: ['prerequisites', 'prereqs', 'prerequisite', 'prereq'],
  corequisites: ['corequisites', 'coreqs', 'corequisite'],
  recommended: ['recommended', 'recommendedprior', 'recommendedcoursework'],
  credits: ['credits', 'credit', 'units'],
  duration: ['duration', 'length', 'term'],
  ag: ['ag', 'aagcategory', 'ucag', 'agcategory', 'uc'],
  requirement: ['requirement', 'gradrequirement', 'graduationrequirement'],
  period: ['period', 'per'], teacher: ['teacher', 'instructor'], section: ['section', 'sectionid'],
  sectionTerm: ['semester', 'sectionterm'], days: ['days', 'day', 'abday'],
  capacity: ['capacity', 'cap'], seats: ['seats', 'seatsremaining', 'openseats', 'remaining'],
  weighted: ['weighted', 'gpaweighted', 'honorsweighted'], ucHonors: ['uchonors', 'ucapprovedhonors'],
  workload: ['workload', 'hours', 'hoursperweek'], difficulty: ['difficulty'],
  offered: ['offered', 'offeredyears', 'years'],
};

function levelOf(v, name) {
  const s = `${v ?? ''} ${name ?? ''}`.toLowerCase();
  if (/\bap\b|advanced placement/.test(s)) return 'ap';
  if (/\bib\b|international baccalaureate/.test(s)) return 'ib';
  if (/dual|\bde\b|college/.test(s)) return 'de';
  if (/honors|\bh\b|\(h\)/.test(s)) return 'honors';
  return 'standard';
}

/** "ALG1 or INTMATH; GEO" → [["ALG1","INTMATH"],["GEO"]] */
export function parsePrereqs(v) {
  if (!v) return [];
  return String(v).split(/[;&]|\band\b/i).map((g) => g.split(/\bor\b|\|/i).map((x) => x.trim()).filter(Boolean)).filter((g) => g.length);
}

export function importCatalogCSV(text) {
  const { objects, unmapped } = toObjects(text, CATALOG_ALIASES);
  const warnings = unmapped.length ? [`Ignored columns: ${unmapped.join(', ')}`] : [];
  const out = new Map();
  objects.forEach((o, i) => {
    const code = o.code || o.name;
    if (!code) { warnings.push(`Row ${i + 2}: no course code or name — skipped`); return; }
    if (!out.has(code)) {
      const grades = String(o.grades ?? '').match(/\d+/g)?.map(Number) ?? [];
      const g2 = grades.length === 2 && grades[1] - grades[0] > 1 ? Array.from({ length: grades[1] - grades[0] + 1 }, (_, k) => grades[0] + k) : grades;
      const level = levelOf(o.level, o.name);
      out.set(code, {
        id: uid('cat'), code, name: o.name || code, department: o.department || '', level, gradeLevels: g2,
        prerequisites: parsePrereqs(o.prerequisites), corequisites: parsePrereqs(o.corequisites).flat(), recommended: parsePrereqs(o.recommended).flat(),
        credits: num(o.credits) ?? null, duration: /sem/i.test(o.duration ?? '') ? 'semester' : 'year',
        schoolWeighted: o.weighted ? truthy(o.weighted) : null, ucHonors: o.ucHonors ? truthy(o.ucHonors) : null,
        ag: (String(o.ag ?? '').trim().toLowerCase().match(/^[a-g]$/) ?? [null])[0],
        requirement: o.requirement ? keyOf(o.requirement) : null,
        workloadHours: num(o.workload), difficulty: num(o.difficulty),
        offeredYears: o.offered ? String(o.offered).split(/[;,]/).map((x) => x.trim()).filter(Boolean) : [],
        sections: [], availability: 'catalog', source: 'import',
      });
      if (level !== 'standard' && !o.weighted) warnings.push(`${code}: ${level.toUpperCase()} course — GPA weighting not stated, left unset (verify).`);
    }
    if (o.period) {
      const c = out.get(code);
      c.sections.push({ id: o.section || uid('sec'), period: o.period, term: /s1|fall|sem(ester)?\s*1/i.test(o.sectionTerm ?? '') ? 'S1' : /s2|spring|sem(ester)?\s*2/i.test(o.sectionTerm ?? '') ? 'S2' : 'Y', days: /^a$/i.test(o.days ?? '') ? 'A' : /^b$/i.test(o.days ?? '') ? 'B' : 'all', teacher: o.teacher || null, capacity: num(o.capacity), seatsRemaining: num(o.seats) });
    }
  });
  return { courses: [...out.values()], warnings };
}

/** Heuristic extraction from catalog text (PDF text on Mac, or pasted text on iPhone). */
export function importCatalogText(text) {
  const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out = [], warnings = [];
  const head = /^([A-Z]{2,6}[\s-]?\d{2,5}[A-Z]?)\s+[-–:]?\s*(.{3,80}?)\s*$/;
  let cur = null;
  for (const l of lines) {
    const m = l.match(head);
    if (m && !/prereq/i.test(l)) {
      cur = { id: uid('cat'), code: m[1].replace(/\s+/g, ''), name: m[2].replace(/\s{2,}.*/, ''), department: '', level: levelOf('', m[2]), gradeLevels: [], prerequisites: [], corequisites: [], recommended: [], credits: null, duration: 'year', schoolWeighted: null, ucHonors: null, ag: null, requirement: null, sections: [], availability: 'catalog', source: 'text-import', needsReview: true };
      out.push(cur);
      continue;
    }
    if (!cur) continue;
    let mm;
    if ((mm = l.match(/prerequisites?:?\s*(.+)/i))) cur.prerequisites = parsePrereqs(mm[1].replace(/\.$/, ''));
    if ((mm = l.match(/(\d+(?:\.\d+)?)\s*credits?/i))) cur.credits = Number(mm[1]);
    if ((mm = l.match(/grades?:?\s*(\d{1,2})\s*(?:-|–|to|,)\s*(\d{1,2})/i))) { const a = +mm[1], b = +mm[2]; cur.gradeLevels = Array.from({ length: b - a + 1 }, (_, k) => a + k); }
    if (/semester/i.test(l) && !/year/i.test(l)) cur.duration = 'semester';
    if ((mm = l.match(/\bUC\s*(?:A-G|a–g)?\s*:?\s*["“(]?([a-g])["”)]?\b/i)) || (mm = l.match(/\(([a-g])\)\s*(?:requirement|elective)/i))) cur.ag = mm[1].toLowerCase();
  }
  if (!out.length) warnings.push('No course headings were recognised. Expected lines like “ENG101  English 9”. Use CSV import instead.');
  else warnings.push(`${out.length} course(s) extracted heuristically — review every field before saving.`);
  return { courses: out, warnings };
}

const TRANSCRIPT_ALIASES = {
  year: ['year', 'schoolyear', 'academicyear'], gradeLevel: ['grade', 'gradelevel', 'gr'], term: ['term', 'semester'],
  courseName: ['course', 'coursename', 'name', 'title'], courseCode: ['code', 'coursecode', 'courseid', 'number'],
  mark: ['mark', 'lettergrade', 'grademark', 'finalmark'], credits: ['credits', 'creditsearned', 'units', 'cr'],
  creditsAttempted: ['attempted', 'creditsattempted'], level: ['level', 'designation'], ag: ['ag', 'agcategory', 'uc'],
  schoolWeighted: ['weighted', 'honorsweighted'], ucHonors: ['uchonors'], requirement: ['requirement', 'subject', 'department'],
};

export function importTranscriptCSV(text) {
  const { objects, unmapped } = toObjects(text, TRANSCRIPT_ALIASES);
  const warnings = unmapped.length ? [`Ignored columns: ${unmapped.join(', ')}`] : [];
  const entries = objects.filter((o) => o.courseName || o.courseCode).map((o) => {
    const level = levelOf(o.level, o.courseName);
    return {
      id: uid('tr'), year: o.year || '', gradeLevel: num(o.gradeLevel), term: o.term || 'S1', courseName: o.courseName || o.courseCode,
      courseCode: o.courseCode || '', mark: (o.mark || '').toUpperCase(), credits: num(o.credits) ?? 0, creditsAttempted: num(o.creditsAttempted) ?? num(o.credits) ?? 0,
      level, ag: (String(o.ag ?? '').trim().toLowerCase().match(/^[a-g]$/) ?? [null])[0],
      schoolWeighted: o.schoolWeighted ? truthy(o.schoolWeighted) : false, ucHonors: o.ucHonors ? truthy(o.ucHonors) : false,
      requirement: o.requirement ? keyOf(o.requirement) : null, source: 'import',
    };
  });
  if (entries.some((e) => e.level !== 'standard' && !e.schoolWeighted && !e.ucHonors)) warnings.push('Some honors/AP/IB rows have no weighting flags. They are treated as unweighted until you confirm they qualify.');
  return { entries, warnings };
}

/**
 * Validate + normalise an Aeries capture (produced by shared/aeries-capture.js,
 * either inside the Mac app or via the Safari bookmarklet).
 */
const validKey = (k) => (k && /[^|\s]/.test(String(k)) ? String(k) : null);

export function normalizeCapture(capture) {
  if (!capture || capture.kind !== 'academic-intelligence-capture') throw new Error('This is not an Academic Intelligence capture.');
  const warnings = [...(capture.warnings ?? [])];
  const courses = (capture.courses ?? []).map((c) => ({
    id: uid('course'), aeriesKey: validKey(c.key), name: c.name ?? 'Course', courseCode: c.courseCode ?? '', teacher: c.teacher ?? '', period: c.period ?? '', room: c.room ?? '', term: c.term ?? '',
    designation: levelOf('', c.name), credits: null, reportedPercent: c.percent ?? null, reportedMark: c.mark ?? null,
    lastUpdated: c.lastUpdated ?? null, missingCount: c.missingCount ?? null,
    // Aeries shows percentages truncated (not rounded) to 2 decimals, and each teacher picks a letter scale.
    policy: { ...defaultPolicy(), method: c.categories?.some((k) => k.weight > 0) ? 'weighted' : 'points', categories: (c.categories ?? []).map((k) => ({ name: k.name, weight: k.weight ?? 0, dropLowest: 0, isExtraCredit: false })),
      rounding: { mode: 'floor', decimals: 2 }, ...(() => { const s = inferScale(c.percent, c.mark); return s ? { scale: s.scale, scaleInferred: s.id } : {}; })() },
    reportedCategories: (c.categories ?? []).filter((k) => k.max != null || k.points != null || k.percent != null).map((k) => ({ name: k.name, points: k.points ?? null, max: k.max ?? null, percent: k.percent ?? null })),
    assignments: (c.assignments ?? []).map((a) => ({
      id: uid('a'), aeriesKey: validKey(c.key) ? validKey(a.key) : null, name: a.name, category: a.category ?? 'Uncategorized', date: normalizeDate(a.dueDate ?? a.date), assignedDate: normalizeDate(a.assignedDate),
      score: a.score ?? null, maxScore: a.maxScore ?? 0, missing: !!a.missing, excused: !!a.excused, late: !!a.late, extraCredit: !!a.extraCredit,
      description: a.description ?? '', comment: a.comment ?? '', gradingComplete: a.gradingComplete ?? null, weight: 1, source: 'aeries',
    })),
    dataSource: 'aeries',
  }));
  if (!courses.length) warnings.push('The capture contained no courses.');
  return { student: capture.student ?? null, courses, attendance: capture.attendance ?? null, transcript: capture.transcript ?? null, capturedAt: capture.capturedAt, baseURL: capture.baseURL, warnings };
}
