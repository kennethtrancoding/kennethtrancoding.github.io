import { h, num, section, field, input, select, toggle, button, openSheet, pickFile, toast, segmented, pill } from './dom.js';
import { app, mutate, render } from '../state.js';
import { availabilityOf, AVAILABILITY_LABELS, prereqsMet } from '../engine/scheduler.js';
import { importCatalogCSV, importCatalogText, parsePrereqs } from '../engine/importers.js';
import { uid } from '../engine/util.js';

const AV_KIND = { seats: 'green', full: 'red', scheduled: 'blue', offered: 'amber' };

export function catalogView() {
  const st = app.store;
  const ui = app.ui.tabs.cat ??= { q: '', level: 'any', av: 'any', eligible: false };
  const have = new Set([...st.transcript.map((e) => e.courseCode), ...st.courses.map((c) => c.courseCode)]);
  const nextGrade = (st.student?.gradeLevel ?? 9) + 1;
  const rows = st.catalog
    .map((c) => ({ c, av: availabilityOf(c), unmet: prereqsMet(c, have) }))
    .filter((x) => ui.level === 'any' || x.c.level === ui.level)
    .filter((x) => ui.av === 'any' || x.av === ui.av)
    .filter((x) => !ui.eligible || (!x.unmet.length && (!x.c.gradeLevels?.length || x.c.gradeLevels.includes(nextGrade))))
    .filter((x) => !ui.q || `${x.c.code} ${x.c.name} ${x.c.department} ${x.c.requirement ?? ''}`.toLowerCase().includes(ui.q.toLowerCase()))
    .sort((a, b) => a.c.code.localeCompare(b.c.code));
  const search = h('input.search', { type: 'search', placeholder: 'Search courses', value: ui.q });
  search.addEventListener('change', () => { ui.q = search.value; render(); });
  return h('div.page',
    h('div.nav-back', h('a', { href: '#/more' }, '‹ More')),
    h('header.large', h('h1', 'Course Catalog'), h('p.muted', `${rows.length} of ${st.catalog.length}. Availability is shown only from evidence — being listed is not the same as having open seats.`)),
    h('div.pad-x', search),
    h('div.pad-x.filter-row',
      select(ui.level, [['any', 'Any level'], ['standard', 'Standard'], ['honors', 'Honors'], ['ap', 'AP'], ['ib', 'IB'], ['de', 'Dual enrollment']], (v) => { ui.level = v; render(); }),
      select(ui.av, [['any', 'Any availability'], ...Object.entries(AVAILABILITY_LABELS)], (v) => { ui.av = v; render(); }),
      toggle(ui.eligible, (v) => { ui.eligible = v; render(); }, `Eligible for grade ${nextGrade}`)),
    section(null, rows.length ? rows.map(({ c, av, unmet }) => h('div.asg.tappable', { onclick: () => editCourse(c) },
      h('div.asg-main',
        h('div.asg-name', `${c.code} · ${c.name}`),
        h('div.asg-sub', [c.level.toUpperCase(), c.department, c.gradeLevels?.length ? `Gr ${c.gradeLevels.join(',')}` : null, c.ag ? `A–G ${c.ag.toUpperCase()}` : null, c.credits != null ? `${c.credits} cr` : null].filter(Boolean).join(' · '),
          c.prerequisites?.length ? pill(unmet.length ? `needs ${unmet.map((g) => g.join('/')).join(' + ')}` : 'prereqs met', unmet.length ? 'amber' : 'green') : null)),
      h('div.asg-score', pill(AVAILABILITY_LABELS[av], AV_KIND[av] ?? ''), h('div.small.muted', `${c.sections?.length ?? 0} section(s)`)))) : h('p.pad.muted', 'No courses match.')),
    h('div.btn-row.pad',
      button('Add course', () => editCourse(null), 'primary'),
      button('Import CSV', async () => { const f = await pickFile('.csv,text/csv,text/plain'); if (f) review(importCatalogCSV(f.text)); }),
      button('Paste catalog text', () => openSheet('Paste catalog text', ({ close }) => {
        const ta = h('textarea.paste', { placeholder: 'Copy the text of a course-catalog PDF (Files → select all → copy) and paste it here.' });
        return h('div.form', ta, button('Extract courses', () => { close(); review(importCatalogText(ta.value)); }, 'primary'));
      }))));
}

function review({ courses, warnings }) {
  openSheet(`Review ${courses.length} course(s)`, ({ close, refresh }) => h('div.form',
    warnings.map((w) => h('p.small.warn', '⚠︎ ', w)),
    courses.map((c, i) => h('div.review-row',
      input(c.code, (v) => (c.code = v), { 'aria-label': 'Code', class: 'w-code' }),
      input(c.name, (v) => (c.name = v), { 'aria-label': 'Name' }),
      select(c.level, ['standard', 'honors', 'ap', 'ib', 'de'], (v) => (c.level = v)),
      input(c.prerequisites.map((g) => g.join(' or ')).join('; '), (v) => (c.prerequisites = parsePrereqs(v)), { placeholder: 'prereqs', 'aria-label': 'Prerequisites' }),
      h('button.icon-btn', { type: 'button', onclick: () => { courses.splice(i, 1); refresh(); } }, '×'))),
    button(`Save ${courses.length} course(s)`, () => {
      mutate((s) => { for (const c of courses) { const i = s.catalog.findIndex((x) => x.code === c.code); if (i >= 0) s.catalog[i] = { ...s.catalog[i], ...c, sections: c.sections.length ? c.sections : s.catalog[i].sections }; else s.catalog.push(c); } });
      close(); toast(`Saved ${courses.length} course(s).`);
    }, 'primary')));
}

export function editCourse(orig) {
  const c = orig ? structuredClone(orig) : { id: uid('cat'), code: '', name: '', department: '', level: 'standard', gradeLevels: [], prerequisites: [], corequisites: [], recommended: [], credits: 10, duration: 'year', schoolWeighted: null, ucHonors: null, ag: null, requirement: null, sections: [], availability: 'catalog', offeredYears: [] };
  openSheet(orig ? c.code : 'New catalog course', ({ close, refresh }) => h('div.form',
    h('div.field-pair', field('Code', input(c.code, (v) => (c.code = v))), field('Credits', input(c.credits, (v) => (c.credits = v), { type: 'number', inputmode: 'decimal' }))),
    field('Name', input(c.name, (v) => (c.name = v))),
    h('div.field-pair', field('Department', input(c.department, (v) => (c.department = v))), field('Level', select(c.level, [['standard', 'Standard'], ['honors', 'Honors'], ['ap', 'AP'], ['ib', 'IB'], ['de', 'Dual enrollment']], (v) => (c.level = v)))),
    h('div.field-pair', field('Duration', select(c.duration, [['year', 'Year'], ['semester', 'Semester']], (v) => (c.duration = v))), field('Grades', input((c.gradeLevels ?? []).join(','), (v) => (c.gradeLevels = v.split(',').map((x) => parseInt(x, 10)).filter(Number.isFinite)), { placeholder: '10,11,12' }))),
    field('Prerequisites', input(c.prerequisites.map((g) => g.join(' or ')).join('; '), (v) => (c.prerequisites = parsePrereqs(v)), { placeholder: 'ALG2 or INT3; CHEM' })),
    field('Corequisites', input((c.corequisites ?? []).join(', '), (v) => (c.corequisites = v.split(',').map((x) => x.trim()).filter(Boolean)))),
    h('div.field-pair', field('UC A–G (verified)', input(c.ag ?? '', (v) => (c.ag = v ? v[0].toLowerCase() : null), { maxlength: 1 })), field('Grad requirement', select(c.requirement ?? '', [['', '—'], ...app.store.requirements.graduation.map((r) => [r.key, r.label])], (v) => (c.requirement = v || null)))),
    toggle(c.schoolWeighted, (v) => (c.schoolWeighted = v), 'Earns school GPA weight'),
    toggle(c.ucHonors, (v) => (c.ucHonors = v), 'UC-approved honors'),
    h('div.field-pair', field('Workload h/wk', input(c.workloadHours, (v) => (c.workloadHours = v), { type: 'number', inputmode: 'decimal' })), field('Difficulty 1–5', input(c.difficulty, (v) => (c.difficulty = v), { type: 'number', inputmode: 'decimal' }))),
    field('Availability (when no sections are known)', select(c.availability, [['catalog', 'Listed in catalog only'], ['offered', 'Offered this year'], ['unknown', 'Unknown']], (v) => (c.availability = v))),
    h('h4', `Sections · ${AVAILABILITY_LABELS[availabilityOf(c)]}`),
    (c.sections ?? []).map((sec, i) => h('div.cat-row',
      input(sec.period, (v) => (sec.period = v), { class: 'w-num', 'aria-label': 'Period' }),
      select(sec.term, ['Y', 'S1', 'S2', 'Q1', 'Q2', 'Q3', 'Q4'], (v) => (sec.term = v)),
      select(sec.days, [['all', 'All days'], ['A', 'A days'], ['B', 'B days']], (v) => (sec.days = v)),
      input(sec.teacher ?? '', (v) => (sec.teacher = v || null), { placeholder: 'teacher' }),
      input(sec.seatsRemaining ?? '', (v) => (sec.seatsRemaining = v), { type: 'number', inputmode: 'numeric', placeholder: 'seats?', class: 'w-num' }),
      h('button.icon-btn', { type: 'button', onclick: () => { c.sections.splice(i, 1); refresh(); } }, '−'))),
    button('Add section', () => { c.sections.push({ id: uid('sec'), period: '1', term: 'Y', days: 'all', teacher: null, capacity: null, seatsRemaining: null }); refresh(); }),
    h('p.small.muted', 'Leave seats blank when unknown — the planner never assumes a section has room.'),
    h('div.btn-row',
      orig ? button('Delete', () => { mutate((s) => { s.catalog = s.catalog.filter((x) => x.id !== c.id); }); close(); }, 'danger') : null,
      button('Save', () => { if (!c.code) return toast('A course code is required.'); mutate((s) => { const i = s.catalog.findIndex((x) => x.id === c.id); if (i >= 0) s.catalog[i] = c; else s.catalog.push(c); }); close(); }, 'primary'))));
}

export { segmented, num };
