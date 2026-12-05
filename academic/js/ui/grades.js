import { h, pct, num, signed, letterBadge, section, row, field, input, select, toggle, segmented, button, empty, openSheet, gradeColor, pill, confirmSheet } from './dom.js';
import { lineChart, bars } from './charts.js';
import { app, mutate, navigate, target, render } from '../state.js';
import { computeGrade, explainDiscrepancy, gradeHistory, normalizePolicy } from '../engine/grade.js';
import { assignmentImpacts } from '../engine/impact.js';
import { courseCell } from './overview.js';
import { uid, todayISO } from '../engine/util.js';

export function gradesView() {
  const cs = app.store.courses;
  return h('div.page',
    h('header.large', h('h1', 'Gradebooks'), h('p.muted', `${cs.length} course${cs.length === 1 ? '' : 's'}`)),
    cs.length ? section(null, cs.map(courseCell)) : empty('No courses', 'Import data in Settings → Data.', button('Open Data', () => navigate('#/settings'), 'primary')),
    h('div.btn-row.pad', button('All assignments', () => navigate('#/assignments')), button('Add course manually', addCourse)));
}

function addCourse() {
  const c = { id: uid('course'), name: 'New course', courseCode: '', teacher: '', period: '', designation: 'standard', credits: 5, policy: normalizePolicy({ method: 'weighted', categories: [{ name: 'Tests', weight: 60 }, { name: 'Homework', weight: 40 }] }), assignments: [], dataSource: 'manual' };
  mutate((s) => s.courses.push(c), { rerender: false });
  navigate(`#/course/${c.id}`);
}

function statusPills(a, g) {
  const out = [];
  const ex = g.excluded.find((e) => e.id === a.id);
  if (a.missing) out.push(pill('Missing', 'red'));
  if (a.excused) out.push(pill('Excused'));
  if (a.extraCredit) out.push(pill('Extra credit', 'green'));
  if (a.late) out.push(pill('Late', 'amber'));
  if (a.replaces) out.push(pill('Retake'));
  if (g.categories.some((c) => c.dropped?.includes(a.id))) out.push(pill('Dropped', 'amber'));
  if (a.score == null && !a.missing && !a.excused) out.push(pill('Not graded'));
  if (ex && !a.excused && a.score != null) out.push(pill(ex.reason));
  return out;
}

export function courseView(id) {
  const c = app.store.courses.find((x) => x.id === id);
  if (!c) return h('div.page', empty('Course not found', 'It may have been deleted.', button('Back', () => navigate('#/grades'))));
  app.ui.courseId = c.id;
  const g = computeGrade(c);
  const tab = app.ui.tabs.course ?? 'assignments';
  const d = explainDiscrepancy(c);
  const setTab = (t) => { app.ui.tabs.course = t; render(); };
  let body;
  if (tab === 'breakdown') body = breakdown(g);
  else if (tab === 'policy') body = policyEditor(c);
  else if (tab === 'trend') body = trend(c, g);
  else body = assignmentList(c, g);
  return h('div.page',
    h('div.nav-back', h('a', { href: '#/grades' }, '‹ Gradebooks')),
    h('header.large.course-head',
      h('div', h('h1', c.name), h('p.muted', [c.teacher, c.period && `Period ${c.period}`, c.term, (c.designation ?? '').toUpperCase(), sourceLabel(c.dataSource)].filter(Boolean).join(' · '))),
      h('div.big-grade', h('span.mono', { style: { color: gradeColor(g.rounded) } }, pct(g.rounded, 2)), letterBadge(g.letter, g.rounded))),
    c.reportedPercent != null ? h('p.muted.pad-x', `Aeries reports ${pct(c.reportedPercent)} ${c.reportedMark ?? ''}`) : null,
    d && !d.matches ? discrepancyCard(d) : null,
    h('div.pad-x', segmented(tab, [['assignments', 'Assignments'], ['breakdown', 'Breakdown'], ['policy', 'Policy'], ['trend', 'Trend']], setTab)),
    body);
}

const sourceLabel = (s) => ({ aeries: 'from Aeries', import: 'imported', synthetic: 'SYNTHETIC', manual: 'manual' }[s] ?? s);

function discrepancyCard(d) {
  const best = d.hypotheses.find((x) => x.matches);
  return h('details.card.warn-card',
    h('summary', `Calculated ${pct(d.calculated)} differs from Aeries ${pct(d.reported)} (${signed(d.diff)}). ${best ? `Likely: ${best.label.toLowerCase()}.` : 'No single explanation matches.'}`),
    h('div.pad', d.categoryChecks.filter((x) => !x.matches).map((x) => h('div.hyp', h('span', `✕ ${x.name}: Aeries ${x.aeries.points ?? '—'}/${x.aeries.max ?? '—'} (${x.aeries.percent ?? '—'}%) · app ${num(x.calc?.earned)}/${num(x.calc?.possible)} (${pct(x.calc?.percent)})`), h('span.small.muted', x.note ?? ''))),
      d.hypotheses.slice(0, 6).map((x) => h('div.hyp', h('span', x.matches ? '✓ ' : '· ', x.label), h('span.mono.muted', `${pct(x.percent)} (${signed(x.diff)})`))),
      d.general.map((t) => h('p.small.muted', t))));
}

function assignmentList(c, g) {
  const impacts = new Map(assignmentImpacts(c).rows.map((r) => [r.id, r]));
  const list = c.assignments.slice().sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')));
  return h('div',
    section(null, list.length ? list.map((a) => {
      const p = a.score != null && a.maxScore > 0 ? (a.score / a.maxScore) * 100 : null;
      const im = impacts.get(a.id);
      return h('div.asg.tappable', { onclick: () => editAssignment(c, a) },
        h('div.asg-main', h('div.asg-name', a.name), h('div.asg-sub', `${a.category} · ${a.date ?? 'no date'}`, ...statusPills(a, g))),
        h('div.asg-score',
          h('div.mono', `${a.score == null ? '—' : num(a.score)}/${num(a.maxScore)}`),
          h('div.mono.small', { style: { color: gradeColor(p) } }, p == null ? (im ? `full ${signed(im.potentialGain)}` : '') : pct(p))));
    }) : h('p.pad.muted', 'No assignments.')),
    h('div.btn-row.pad', button('Add assignment', () => editAssignment(c, null), 'primary'),
      button('Delete course', () => confirmSheet('Delete course?', `${c.name} and its assignments will be removed from this device.`, 'Delete', () => { mutate((s) => { s.courses = s.courses.filter((x) => x.id !== c.id); }, { rerender: false }); navigate('#/grades'); }))),
    h('p.small.muted.pad-x', 'Rows imported from Aeries are replaced at the next import. Use What-If for hypotheticals.'));
}

export function editAssignment(c, original) {
  const a = original ? { ...original } : { id: uid('a'), name: 'New assignment', category: c.policy.categories[0]?.name ?? 'Uncategorized', date: todayISO(), score: null, maxScore: 100, missing: false, excused: false, late: false, extraCredit: false, weight: 1, source: 'manual' };
  const cats = [...new Set([...c.policy.categories.map((k) => k.name), a.category])];
  openSheet(original ? 'Edit assignment' : 'New assignment', ({ close }) => h('div.form',
    field('Name', input(a.name, (v) => (a.name = v))),
    field('Category', select(a.category, cats, (v) => (a.category = v))),
    field('Due date', input(a.date, (v) => (a.date = v || null), { type: 'date' })),
    h('div.field-pair',
      field('Score', input(a.score, (v) => (a.score = v), { type: 'number', inputmode: 'decimal', step: 'any', placeholder: 'ungraded' })),
      field('Max', input(a.maxScore, (v) => (a.maxScore = v ?? 0), { type: 'number', inputmode: 'decimal', step: 'any' }))),
    toggle(a.missing, (v) => (a.missing = v), 'Missing'),
    toggle(a.excused, (v) => (a.excused = v), 'Excused'),
    toggle(a.extraCredit, (v) => (a.extraCredit = v), 'Extra credit'),
    toggle(a.late, (v) => (a.late = v), 'Late'),
    h('div.field-pair',
      field('Days late', input(a.daysLate, (v) => (a.daysLate = v), { type: 'number', inputmode: 'decimal' })),
      field('Weight ×', input(a.weight ?? 1, (v) => (a.weight = v ?? 1), { type: 'number', inputmode: 'decimal', step: 'any' }))),
    field('Grading period', input(a.gradingPeriod, (v) => (a.gradingPeriod = v || null), { placeholder: 'e.g. Q1 (optional)' })),
    field('Retake of', select(a.replaces ?? '', [['', '—'], ...c.assignments.filter((x) => x.id !== a.id).map((x) => [x.id, x.name])], (v) => (a.replaces = v || null))),
    h('div.btn-row',
      original ? button('Delete', () => { mutate((s) => { const k = s.courses.find((x) => x.id === c.id); k.assignments = k.assignments.filter((x) => x.id !== a.id); }); close(); }, 'danger') : null,
      button('Save', () => { mutate((s) => { const k = s.courses.find((x) => x.id === c.id); const i = k.assignments.findIndex((x) => x.id === a.id); if (i >= 0) k.assignments[i] = a; else k.assignments.push(a); }); close(); }, 'primary'))));
}

function breakdown(g) {
  return h('div',
    section('Categories', h('div.table-scroll', h('table.data',
      h('thead', h('tr', ['Category', 'Weight', 'Eff.', 'Points', '%', 'Contrib.'].map((t) => h('th', t)))),
      h('tbody', g.categories.map((k) => h('tr',
        h('td', `${k.period ? `[${k.period}] ` : ''}${k.name}${k.isExtraCredit ? ' (EC)' : ''}`),
        h('td.mono', k.weight == null ? '—' : `${num(k.weight)}%`), h('td.mono', pct(k.effectiveWeight)),
        h('td.mono', `${num(k.earned)}/${num(k.possible)}`), h('td.mono', k.empty ? 'empty' : pct(k.percent)), h('td.mono', num(k.contribution, 3)))))))),
    section('Contribution to the grade', bars(g.categories.filter((k) => !k.empty).map((k) => ({ label: k.name, value: k.contribution, color: gradeColor(k.percent) })), { format: (v) => num(v, 2) })),
    section('Calculation steps', h('ol.steps', g.steps.map((t) => h('li', t))), h('p.pad.small.muted', `Exact: ${g.percent == null ? '—' : `${g.percent}%`} · shown as ${pct(g.rounded)} (${g.policy.rounding.mode === 'floor' ? 'truncated like Aeries' : g.policy.rounding.mode}, ${g.policy.rounding.decimals} dp)`)),
    g.warnings.length ? section('Warnings', g.warnings.map((w) => h('p.pad.small', w))) : null,
    section(`Excluded (${g.excluded.length})`, g.excluded.length ? g.excluded.map((e) => row(e.name, null, { sub: e.reason })) : h('p.pad.muted', 'Nothing excluded.')),
    section('Every scored item', h('div.table-scroll', h('table.data',
      h('thead', h('tr', ['Item', 'Category', 'Earned', 'Notes'].map((t) => h('th', t)))),
      h('tbody', g.items.map((i) => h('tr', h('td', i.name), h('td', i.category), h('td.mono', `${num(i.earned)}/${num(i.possible)}${i.weight !== 1 ? ` ×${i.weight}` : ''}${i.ec ? ' EC' : ''}`), h('td.small', i.notes.join('; ')))))))));
}

function trend(c, g) {
  const hist = gradeHistory(c).map((p) => ({ x: Date.parse(p.date), y: p.percent }));
  const cats = [...new Set(g.items.map((i) => i.category))];
  const series = cats.map((k) => ({ name: k, dots: true, points: g.items.filter((i) => i.category === k && i.pct != null && i.date).map((i) => ({ x: Date.parse(i.date), y: i.pct * 100, label: i.name })) }));
  return h('div',
    section('Running grade', lineChart([{ name: 'Grade', points: hist, color: 'var(--text)' }], { height: 200, xType: 'date', yFormat: (v) => num(v, 1), rules: [{ y: target(c), label: `target ${target(c)}` }] })),
    section('Individual scores by category (%)', lineChart(series, { height: 200, xType: 'date', yFormat: (v) => num(v, 0) })));
}

function policyEditor(c) {
  const p = normalizePolicy(c.policy);
  const set = (fn) => mutate((s) => { const k = s.courses.find((x) => x.id === c.id); k.policy = normalizePolicy(k.policy); fn(k.policy, k); k.policy.userEdited = true; });
  const totalW = p.categories.filter((k) => !k.isExtraCredit).reduce((s, k) => s + (Number(k.weight) || 0), 0);
  return h('div',
    h('p.small.muted.pad-x', 'Match the teacher’s syllabus. Edited policies are kept when new data is imported.'),
    section('Method', h('div.form',
      field('Grading method', select(p.method, [['points', 'Total points'], ['weighted', 'Weighted categories'], ['standards', 'Standards-based']], (v) => set((q) => (q.method = v)))),
      field('Missing work with no score', select(p.missingPolicy, [['zero', 'Counts as 0'], ['exclude', 'Excluded']], (v) => set((q) => (q.missingPolicy = v)))),
      toggle(p.renormalizeEmptyCategories, (v) => set((q) => (q.renormalizeEmptyCategories = v)), 'Renormalise empty categories'),
      h('div.field-pair',
        field('Rounding', select(p.rounding.mode, [['none', 'None'], ['round', 'Half-up'], ['floor', 'Floor'], ['ceil', 'Ceiling']], (v) => set((q) => (q.rounding.mode = v)))),
        field('Decimals', select(p.rounding.decimals, [0, 1, 2, 3], (v) => set((q) => (q.rounding.decimals = Number(v)))))),
      h('div.field-pair',
        field('Retakes', select(p.retakePolicy, [['highest', 'Highest'], ['latest', 'Latest'], ['average', 'Average'], ['capped', 'Capped']], (v) => set((q) => (q.retakePolicy = v)))),
        field('Retake cap %', input(p.retakeCap, (v) => set((q) => (q.retakeCap = v ?? 100)), { type: 'number', inputmode: 'decimal' }))),
      toggle(p.latePenalty.enabled, (v) => set((q) => (q.latePenalty.enabled = v)), 'Apply late penalties (only if scores exclude them)'),
      p.latePenalty.enabled ? h('div.field-pair',
        field('% per day', input(p.latePenalty.perDayPercent, (v) => set((q) => (q.latePenalty.perDayPercent = v ?? 0)), { type: 'number', inputmode: 'decimal' })),
        field('Max %', input(p.latePenalty.maxPercent, (v) => set((q) => (q.latePenalty.maxPercent = v ?? 0)), { type: 'number', inputmode: 'decimal' }))) : null,
      h('div.field-pair',
        field('Curve', select(p.curve.type, [['none', 'None'], ['add', 'Add points'], ['linear', 'a·x + b'], ['sqrt', '10·√x']], (v) => set((q) => (q.curve.type = v)))),
        field('a', input(p.curve.a, (v) => set((q) => (q.curve.a = v ?? 0)), { type: 'number', inputmode: 'decimal', step: 'any' })),
        field('b', input(p.curve.b, (v) => set((q) => (q.curve.b = v ?? 0)), { type: 'number', inputmode: 'decimal', step: 'any' }))),
      p.method === 'standards' ? field('Standards aggregation', select(p.standardsAggregation, [['mean', 'Mean'], ['recent', 'Most recent'], ['decaying', 'Decaying average']], (v) => set((q) => (q.standardsAggregation = v)))) : null)),
    section(`Categories · total weight ${num(totalW)}%`, h('div.form',
      p.categories.map((k, i) => h('div.cat-row',
        input(k.name, (v) => set((q) => (q.categories[i].name = v)), { 'aria-label': 'Category name' }),
        input(k.weight, (v) => set((q) => (q.categories[i].weight = v ?? 0)), { type: 'number', inputmode: 'decimal', 'aria-label': 'Weight', class: 'w-num' }),
        h('span.small.muted', 'drop'),
        input(k.dropLowest, (v) => set((q) => (q.categories[i].dropLowest = Math.max(0, v ?? 0))), { type: 'number', inputmode: 'numeric', class: 'w-num' }),
        h('label.small', toggle(k.isExtraCredit, (v) => set((q) => (q.categories[i].isExtraCredit = v))), ' EC'),
        h('button.icon-btn', { type: 'button', onclick: () => set((q) => q.categories.splice(i, 1)), 'aria-label': 'Remove' }, '−'))),
      button('Add category', () => set((q) => q.categories.push({ name: 'New', weight: 0, dropLowest: 0, isExtraCredit: false }))))),
    section('Grading periods (optional)', h('div.form',
      p.periods.map((pw, i) => h('div.cat-row',
        input(pw.id, (v) => set((q) => (q.periods[i].id = v))),
        input(pw.weight, (v) => set((q) => (q.periods[i].weight = v ?? 0)), { type: 'number', inputmode: 'decimal', class: 'w-num' }), h('span.small.muted', '%'),
        h('button.icon-btn', { type: 'button', onclick: () => set((q) => q.periods.splice(i, 1)) }, '−'))),
      button('Add period', () => set((q) => q.periods.push({ id: `Q${q.periods.length + 1}`, weight: 40 }))),
      h('p.small.muted', 'With periods set, each assignment needs a matching grading period; the semester grade is the weighted mix.'))),
    section('Letter thresholds', h('div.scale-grid', p.scale.map((t, i) => h('label', h('span', t.letter), input(t.min, (v) => set((q) => (q.scale[i].min = v ?? 0)), { type: 'number', inputmode: 'decimal' }))))),
    section('Course', h('div.form',
      field('Name', input(c.name, (v) => set((_, k) => (k.name = v)))),
      h('div.field-pair', field('Teacher', input(c.teacher, (v) => set((_, k) => (k.teacher = v)))), field('Period', input(c.period, (v) => set((_, k) => (k.period = v))))),
      h('div.field-pair',
        field('Target %', input(target(c), (v) => mutate((s) => { s.settings.targets[c.id] = v ?? 90; }), { type: 'number', inputmode: 'decimal' })),
        field('Credits', input(c.credits ?? 5, (v) => set((_, k) => (k.credits = v ?? 5)), { type: 'number', inputmode: 'decimal' }))),
      field('Designation', select(c.designation ?? 'standard', [['standard', 'Standard'], ['honors', 'Honors'], ['ap', 'AP'], ['ib', 'IB'], ['de', 'Dual enrollment']], (v) => set((_, k) => (k.designation = v)))),
      toggle(c.schoolWeighted, (v) => set((_, k) => (k.schoolWeighted = v)), 'Earns school GPA weight'),
      toggle(c.ucHonors, (v) => set((_, k) => (k.ucHonors = v)), 'UC-approved honors'),
      field('UC A–G letter', input(c.ag ?? '', (v) => set((_, k) => (k.ag = v ? v[0].toLowerCase() : null)), { maxlength: 1 })))));
}

export function assignmentsView() {
  const ui = app.ui.tabs;
  const q = (ui.asgSearch ?? '').toLowerCase();
  const filter = ui.asgFilter ?? 'all';
  const today = todayISO();
  const rows = app.store.courses.flatMap((c) => c.assignments.map((a) => ({ c, a })))
    .filter(({ a }) => filter === 'all' || (filter === 'missing' && a.missing) || (filter === 'upcoming' && a.score == null && !a.missing && (a.date ?? '') >= today) || (filter === 'graded' && a.score != null) || (filter === 'ungraded' && a.score == null))
    .filter(({ c, a }) => !q || `${a.name} ${c.name} ${a.category}`.toLowerCase().includes(q))
    .sort((x, y) => (ui.asgSort === 'score' ? ((x.a.score ?? -1) / (x.a.maxScore || 1)) - ((y.a.score ?? -1) / (y.a.maxScore || 1)) : String(y.a.date ?? '').localeCompare(String(x.a.date ?? ''))));
  const search = h('input.search', { type: 'search', placeholder: 'Search assignments', value: ui.asgSearch ?? '' });
  search.addEventListener('input', () => { ui.asgSearch = search.value; clearTimeout(search._t); search._t = setTimeout(() => { render(); const el = document.querySelector('input.search'); el?.focus(); el?.setSelectionRange(el.value.length, el.value.length); }, 250); });
  return h('div.page',
    h('div.nav-back', h('a', { href: '#/more' }, '‹ More')),
    h('header.large', h('h1', 'Assignments'), h('p.muted', `${rows.length} shown`)),
    h('div.pad-x', search),
    h('div.pad-x', segmented(filter, [['all', 'All'], ['graded', 'Graded'], ['upcoming', 'Upcoming'], ['missing', 'Missing']], (v) => { ui.asgFilter = v; render(); })),
    h('div.pad-x.small', 'Sort: ', h('a', { href: 'javascript:void 0', onclick: () => { ui.asgSort = ui.asgSort === 'score' ? 'date' : 'score'; render(); } }, ui.asgSort === 'score' ? 'lowest score first' : 'newest first')),
    section(null, rows.slice(0, 400).map(({ c, a }) => {
      const p = a.score != null && a.maxScore > 0 ? (a.score / a.maxScore) * 100 : null;
      return h('div.asg.tappable', { onclick: () => editAssignment(c, a) },
        h('div.asg-main', h('div.asg-name', a.name), h('div.asg-sub', `${c.name} · ${a.category} · ${a.date ?? ''}`, a.missing ? pill('Missing', 'red') : null)),
        h('div.asg-score', h('div.mono', `${a.score == null ? '—' : num(a.score)}/${num(a.maxScore)}`), h('div.mono.small', { style: { color: gradeColor(p) } }, p == null ? '' : pct(p))));
    })));
}
