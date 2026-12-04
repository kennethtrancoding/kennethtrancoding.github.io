import { h, num, section, field, input, select, toggle, button, pill, empty } from './dom.js';
import { dagChart } from './charts.js';
import { app, mutate, render } from '../state.js';
import { buildSchedules, timetable, DEFAULT_WEIGHTS, ADVANCED } from '../engine/scheduler.js';
import { analyzePlan, prerequisiteGraph, comparePlans } from '../engine/planner.js';
import { uid } from '../engine/util.js';

const W_LABELS = { advanced: 'Advanced coursework', weightedGPA: 'Weighted-GPA potential', requirements: 'Graduation requirements', electives: 'Preferred electives', workload: 'Lower workload', free: 'Free periods', balance: 'Balanced difficulty', teacher: 'Teacher preferences' };
const list = (v) => String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean);

export function scheduleView() {
  const st = app.store;
  const cons = st.settings.scheduleConstraints;
  const weights = st.settings.scheduleWeights ??= { ...DEFAULT_WEIGHTS };
  const setC = (fn) => mutate((s) => fn(s.settings.scheduleConstraints));
  const res = app.ui.schedule;
  const run = () => {
    const unmet = analyzePlan(st, null).grad.filter((g) => !g.met).map((g) => g.key);
    const c = { ...cons, completed: st.transcript.map((e) => e.courseCode), current: st.courses.map((x) => x.courseCode), gradeLevel: cons.gradeLevel ?? ((st.student?.gradeLevel ?? 8) + 1), unmetRequirements: unmet };
    app.ui.schedule = { result: buildSchedules(st.catalog, st.scheduleRequests, c, weights), pick: 0 };
    render();
  };
  const addSel = select('', [['', 'Add a course request…'], ...st.catalog.slice().sort((a, b) => a.code.localeCompare(b.code)).map((c) => [c.code, `${c.code} · ${c.name}`])], (v) => { if (v) mutate((s) => s.scheduleRequests.push({ code: v, priority: 'preferred', preference: 3 })); });
  return h('div.page',
    h('div.nav-back', h('a', { href: '#/more' }, '‹ More')),
    h('header.large', h('h1', 'Schedule Planner'), h('p.muted', 'Backtracking constraint search over real sections, ranked by your priorities.')),
    !st.catalog.length ? empty('No catalog', 'Add courses and their sections in the Course Catalog first.', button('Open catalog', () => (location.hash = '#/catalog'), 'primary')) : null,
    section('Requests', st.scheduleRequests.map((r, i) => {
      const cat = st.catalog.find((c) => c.code === r.code);
      return h('div.req-row',
        h('div.asg-main', h('div.asg-name', `${r.code} · ${cat?.name ?? 'not in catalog'}`)),
        select(r.priority, [['required', 'Required'], ['preferred', 'Preferred']], (v) => mutate((s) => { s.scheduleRequests[i].priority = v; })),
        select(r.preference ?? 3, [1, 2, 3, 4, 5].map((n) => [n, '★'.repeat(n)]), (v) => mutate((s) => { s.scheduleRequests[i].preference = Number(v); })),
        select(r.teacher ?? '', [['', 'any teacher'], ...[...new Set((cat?.sections ?? []).map((x) => x.teacher).filter(Boolean))].map((t) => [t, t])], (v) => mutate((s) => { s.scheduleRequests[i].teacher = v || null; })),
        h('button.icon-btn', { type: 'button', onclick: () => mutate((s) => s.scheduleRequests.splice(i, 1)) }, '−'));
    }), h('div.pad', addSel)),
    section('Constraints', h('div.form',
      h('div.field-pair',
        field('Max courses / semester', input(cons.maxPerTerm ?? 7, (v) => setC((c) => { c.maxPerTerm = v ?? 7; }), { type: 'number', inputmode: 'numeric' })),
        field('For grade', select(cons.gradeLevel ?? ((st.student?.gradeLevel ?? 8) + 1), [9, 10, 11, 12], (v) => setC((c) => { c.gradeLevel = Number(v); })))),
      field('Blocked periods', input(cons.blockedPeriods.join(','), (v) => setC((c) => { c.blockedPeriods = list(v); }), { placeholder: 'e.g. 0,7' })),
      field('Required free periods (hard)', input(cons.freePeriods.join(','), (v) => setC((c) => { c.freePeriods = list(v); }))),
      field('Preferred free periods (soft)', input((cons.wantFreePeriods ?? []).join(','), (v) => setC((c) => { c.wantFreePeriods = list(v); }))),
      toggle(cons.allowFull, (v) => setC((c) => { c.allowFull = v; }), 'Allow sections with 0 seats'),
      toggle(cons.enforcePrereqs !== false, (v) => setC((c) => { c.enforcePrereqs = v; }), 'Enforce prerequisites'),
      Object.keys(cons.locked ?? {}).length ? h('div', h('p.small', `Locked: ${Object.keys(cons.locked).join(', ')}`), button('Clear locks', () => setC((c) => { c.locked = {}; }))) : null)),
    section('Ranking priorities', h('div.form', Object.keys(DEFAULT_WEIGHTS).map((k) => {
      const out = h('span.mono.w-out', num(weights[k] ?? 0));
      const r = h('input', { type: 'range', min: 0, max: 5, step: 1, value: weights[k] ?? 0 });
      r.addEventListener('input', () => { out.textContent = r.value; });
      r.addEventListener('change', () => mutate((s) => { s.settings.scheduleWeights[k] = Number(r.value); }, { rerender: false }));
      return h('div.slider-row', h('span', W_LABELS[k]), r, out);
    }))),
    h('div.pad', button('Generate schedules', run, 'primary wide')),
    res ? results(res) : null);
}

function results(res) {
  const r = res.result;
  const s = r.schedules[res.pick];
  return h('div',
    r.prefilter.filter((p) => p.rejected.length).map((p) => h('p.pad-x.small', { style: { color: p.priority === 'required' ? 'var(--c-red)' : 'var(--c-amber)' } }, `⚠︎ ${p.code}: ${p.rejected.join('; ')}`)),
    r.diagnosis && !r.diagnosis.feasible ? section('No valid schedule', h('div.pad',
      h('p.strong', 'Minimal set of conflicting constraints:'), h('ul', r.diagnosis.conflict.map((c) => h('li', c))),
      r.diagnosis.suggestions.length ? h('div', h('p.strong', 'Any one of these makes a schedule possible:'), h('ul', r.diagnosis.suggestions.map((c) => h('li', c)))) : null)) : null,
    r.schedules.length ? h('div',
      h('p.pad-x.small.muted', `${r.schedules.length} best valid schedules (${r.nodes} search nodes${r.truncated ? ', search truncated' : ''})`),
      h('div.chips.pad-x', r.schedules.map((x, i) => h(`button.chip${i === res.pick ? '.on' : ''}`, { type: 'button', onclick: () => { res.pick = i; render(); } }, `#${i + 1} · ${Math.round(x.score * 100)}`))),
      section('Timetable — tap a class to lock it', h('div.timetable',
        h('div.tt-head', h('span', 'Per'), h('span', 'Semester 1'), h('span', 'Semester 2')),
        timetable(s).map((row) => h('div.tt-row', h('span.tt-per', row.period), row.cells.map((cell) => {
          const items = [...new Set([cell.A, cell.B].filter(Boolean))];
          return h('div.tt-cell', items.length ? items.map((x) => h(`button.tt-class${ADVANCED.has(x.level) ? '.adv' : ''}`, { type: 'button', onclick: () => mutate((st) => { st.settings.scheduleConstraints.locked[x.code] = x.sectionId; }) },
            h('b', x.name), h('span', `${x.code}${x.days !== 'all' ? ` · ${x.days} days` : ''} · ${x.teacher ?? 'TBA'}`))) : h('span.muted', 'free'));
        }))))),
      section('Why it ranks here', h('div.pad', Object.entries(s.features).map(([k, v]) => h('div.feat', h('span', W_LABELS[k] ?? k), h('progress', { max: 1, value: v }), h('span.mono', Math.round(v * 100)))),
        h('p.small.muted', `Estimated workload ${num(s.hours)} h/week · difficulty S1 ${num(s.difficulty.S1)} / S2 ${num(s.difficulty.S2)}`)))) : null);
}

export function planView() {
  const st = app.store;
  const ui = app.ui.tabs.plan ??= { id: null };
  const plan = st.plans.find((p) => p.id === ui.id) ?? st.plans[0] ?? null;
  const a = analyzePlan(st, plan);
  const editPlan = (fn) => mutate((s) => fn(s.plans.find((p) => p.id === plan.id)));
  const catOpts = [['', 'Add course…'], ...st.catalog.slice().sort((x, y) => x.code.localeCompare(y.code)).map((c) => [c.code, `${c.code} · ${c.name}`])];
  return h('div.page',
    h('div.nav-back', h('a', { href: '#/more' }, '‹ More')),
    h('header.large', h('h1', 'Academic Plan'), h('p.muted', 'Grades 9–12 · completed, current and planned')),
    h('div.chips.pad-x',
      st.plans.map((p) => h(`button.chip${p.id === plan?.id ? '.on' : ''}`, { type: 'button', onclick: () => { ui.id = p.id; render(); } }, p.name)),
      h('button.chip', { type: 'button', onclick: () => { const p = { id: uid('plan'), name: `Pathway ${st.plans.length + 1}`, years: {}, maxCoursesPerYear: 7, defaultExpectedMark: 'A' }; mutate((s) => s.plans.push(p), { rerender: false }); ui.id = p.id; render(); } }, '+ New')),
    plan ? h('div.toolbar.pad-x',
      h('button.tool', { type: 'button', onclick: () => { const n = prompt('Pathway name', plan.name); if (n) editPlan((p) => { p.name = n; }); } }, 'Rename'),
      h('button.tool', { type: 'button', onclick: () => { const d = { ...structuredClone(plan), id: uid('plan'), name: `${plan.name} copy` }; mutate((s) => s.plans.push(d), { rerender: false }); ui.id = d.id; render(); } }, 'Duplicate'),
      h('button.tool.danger', { type: 'button', onclick: () => { mutate((s) => { s.plans = s.plans.filter((p) => p.id !== plan.id); }, { rerender: false }); ui.id = null; render(); } }, 'Delete'),
      h('label.small', 'Expected grade ', select(plan.defaultExpectedMark ?? 'A', ['A', 'A-', 'B+', 'B', 'B-', 'C'], (v) => editPlan((p) => { p.defaultExpectedMark = v; })))) : null,
    a.years.map((y) => section(`Grade ${y.gradeLevel} · ${num(y.load)} courses · ${y.advanced} advanced · ~${num(y.workload)} h/wk`,
      y.rows.map((r) => h('div.plan-row',
        h('i', { class: `dot ${r.status}` }),
        h('span.plan-name', r.name),
        h('span.small.muted', r.status === 'completed' ? r.mark : r.status === 'current' ? 'in progress' : ''),
        r.status === 'planned' ? select(r.expectedMark ?? 'A', ['A', 'A-', 'B+', 'B', 'B-', 'C+', 'C'], (v) => editPlan((p) => { const it = p.years[y.gradeLevel].find((x) => x.code === r.code); it.expectedMark = v; })) : null,
        r.status === 'planned' ? h('button.icon-btn', { type: 'button', onclick: () => editPlan((p) => { p.years[y.gradeLevel] = p.years[y.gradeLevel].filter((x) => x.code !== r.code); }) }, '−') : null)),
      plan ? h('div.pad', select('', catOpts, (v) => { if (v) editPlan((p) => { (p.years[y.gradeLevel] ??= []).push({ code: v }); }); })) : null)),
    !plan ? h('p.pad.muted', 'Create a pathway to plan future years.') : null,
    section('Graduation requirements', a.grad.map((g) => h('div.req',
      h('span', g.label), h('progress', { max: g.credits, value: Math.min(g.total, g.credits) }), h('span.mono', { class: g.met ? '' : 'bad' }, `${num(g.total)}/${num(g.credits)}`)))),
    section('UC/CSU A–G', a.ag.map((g) => h('div.req', h('span', g.label), h('progress', { max: g.needed, value: Math.min(g.years, g.needed) }), h('span.mono', { class: g.met ? '' : 'warn' }, `${num(g.years)}/${num(g.needed)}`)))),
    section(`Issues (${a.issues.length})`, a.issues.length ? a.issues.map((i) => h('p.pad-x.small', { style: { color: i.severity === 'error' ? 'var(--c-red)' : 'var(--c-amber)' } }, `${i.severity === 'error' ? '✕' : '⚠︎'} ${i.message}`)) : h('p.pad.good', '✓ No unmet requirements, prerequisite problems or bottlenecks.')),
    section('Projected', h('div.pad',
      h('p', `Weighted ${num(a.projected.weighted, 3)} · Unweighted ${num(a.projected.unweighted, 3)} · UC capped ${num(a.projected.ucCapped, 3)}`),
      h('p.small.muted', `Rigor ${a.rigor} advanced course-terms · ${a.graduationEligible ? 'meets graduation requirements' : 'does NOT yet meet graduation requirements'}`),
      st.requirements.note ? h('p.small.muted', st.requirements.note) : null)),
    section('Prerequisite graph', dagChart(prerequisiteGraph(st, plan))),
    st.plans.length > 1 ? section('Compare pathways', h('div.table-scroll', h('table.data',
      h('thead', h('tr', ['Pathway', 'Wtd', 'Unwtd', 'UC', 'Rigor', 'Hours', 'A–G', 'Errors', 'Grad'].map((x) => h('th', x)))),
      h('tbody', comparePlans(st, st.plans).map((p) => h('tr', h('td', p.name), h('td.mono', num(p.projected.weighted, 2)), h('td.mono', num(p.projected.unweighted, 2)), h('td.mono', num(p.projected.ucCapped, 2)), h('td.mono', p.rigor), h('td.mono', num(p.workload, 0)), h('td.mono', `${p.agMet}/${p.agTotal}`), h('td.mono', p.errors), h('td', p.eligible ? '✓' : '✕'))))))) : null);
}

export { pill };
