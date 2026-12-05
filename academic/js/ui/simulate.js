import { h, pct, num, signed, letterBadge, section, field, input, select, segmented, button, empty, openSheet, gradeColor, pill } from './dom.js';
import { heatmap } from './charts.js';
import { app, mutate, render, course as getCourse, navigate } from '../state.js';
import { computeGrade, thresholdsAround, normalizePolicy } from '../engine/grade.js';
import { applyScenario, newScenario, describeOp } from '../engine/store.js';
import { solveSingle, solveUniform, solveMinimumPoints, solveExtraCredit, hypothetical, remainingAssignments, feasibilityGrid } from '../engine/solver.js';
import { semesterGPA } from './overview.js';
import { uid, todayISO } from '../engine/util.js';

export function coursePicker(onChange) {
  const cs = app.store.courses;
  return select(app.ui.courseId ?? cs[0]?.id, cs.map((c) => [c.id, c.name]), (v) => { app.ui.courseId = v; app.ui.scenarioId = null; onChange?.(); render(); }, { class: 'course-select', 'aria-label': 'Course' });
}

export function simulateView() {
  const c = getCourse();
  if (!c) return h('div.page', h('header.large', h('h1', 'What-If')), empty('No courses', 'Import or add a course first.', button('Data', () => navigate('#/settings'), 'primary')));
  const scenarios = app.store.scenarios.filter((s) => s.courseId === c.id);
  let sc = scenarios.find((s) => s.id === app.ui.scenarioId) ?? scenarios[0] ?? null;
  const ensure = () => {
    if (sc) return sc;
    sc = newScenario(c, 'Scenario 1');
    mutate((s) => s.scenarios.push(sc), { rerender: false });
    app.ui.scenarioId = sc.id;
    return sc;
  };
  const edit = (fn) => mutate((s) => { const x = s.scenarios.find((y) => y.id === ensure().id); fn(x); });
  const push = (op) => { ensure(); app.ui.redo[sc.id] = []; edit((x) => x.ops.push(op)); };
  const sim = applyScenario(c, sc);
  const redo = sc ? app.ui.redo[sc.id] ?? [] : [];

  return h('div.page',
    h('header.large', h('h1', 'What-If'), h('p.muted', 'Hypothetical only — synced data is never changed.')),
    h('div.pad-x', coursePicker()),
    h('div.chips.pad-x',
      scenarios.map((s) => h(`button.chip${s.id === sc?.id ? '.on' : ''}`, { type: 'button', onclick: () => { app.ui.scenarioId = s.id; render(); } }, s.name)),
      h('button.chip', { type: 'button', onclick: () => { const s = newScenario(c, `Scenario ${scenarios.length + 1}`); mutate((st) => st.scenarios.push(s), { rerender: false }); app.ui.scenarioId = s.id; render(); } }, '+ New')),
    sc ? h('div.toolbar.pad-x',
      h('button.tool', { type: 'button', disabled: !sc.ops.length, onclick: () => { const op = sc.ops[sc.ops.length - 1]; app.ui.redo[sc.id] = [...redo, op]; edit((x) => x.ops.pop()); } }, '↶ Undo'),
      h('button.tool', { type: 'button', disabled: !redo.length, onclick: () => { const op = redo[redo.length - 1]; app.ui.redo[sc.id] = redo.slice(0, -1); edit((x) => x.ops.push(op)); } }, '↷ Redo'),
      h('button.tool', { type: 'button', disabled: !sc.ops.length, onclick: () => { app.ui.redo[sc.id] = sc.ops.slice().reverse(); edit((x) => { x.ops = []; }); } }, 'Reset'),
      h('button.tool', { type: 'button', onclick: () => { const d = { ...structuredClone(sc), id: uid('scn'), name: `${sc.name} copy` }; mutate((s) => s.scenarios.push(d), { rerender: false }); app.ui.scenarioId = d.id; render(); } }, 'Duplicate'),
      h('button.tool', { type: 'button', onclick: () => { const n = prompt('Scenario name', sc.name); if (n) edit((x) => { x.name = n; }); } }, 'Rename'),
      h('button.tool.danger', { type: 'button', onclick: () => { mutate((s) => { s.scenarios = s.scenarios.filter((x) => x.id !== sc.id); }, { rerender: false }); app.ui.scenarioId = null; render(); } }, 'Delete')) : null,
    comparison(c, sim),
    sc?.ops.length ? section('Changes', sc.ops.map((op, i) => h('div.op', h('span', describeOp(op, sim)), h('button.icon-btn', { type: 'button', onclick: () => edit((x) => x.ops.splice(i, 1)) }, '×')))) : null,
    addHypothetical(c, push),
    normalizePolicy(c.policy).method === 'weighted' ? weights(sim, sc, push, edit) : null,
    section('Assignments — tap a score to change it', sim.assignments.map((a) => simRow(a, c.assignments.find((x) => x.id === a.id), push))),
    reverseCalc(sim));
}

function comparison(c, sim) {
  const o = computeGrade(c), s = computeGrade(sim);
  const d = (s.rounded ?? 0) - (o.rounded ?? 0);
  const gO = semesterGPA(true), gS = semesterGPA(true, { [c.id]: s.letter });
  const t = s.rounded != null ? thresholdsAround(s.rounded, normalizePolicy(sim.policy).scale) : {};
  return section('Original vs simulated', h('div.pad',
    h('div.compare',
      h('div', h('span.m-title', 'Original'), h('div.cmp-val', h('span.mono', pct(o.rounded)), letterBadge(o.letter, o.rounded))),
      h('div.cmp-arrow', '→'),
      h('div', h('span.m-title', 'Simulated'), h('div.cmp-val', h('span.mono.strong', pct(s.rounded)), letterBadge(s.letter, s.rounded))),
      h('div', h('span.m-title', 'Change'), h('div.mono', { style: { color: d > 0 ? 'var(--c-green)' : d < 0 ? 'var(--c-red)' : 'var(--muted)' } }, signed(d)))),
    h('p.small', `Letter: ${o.letter ?? '—'} → ${s.letter ?? '—'} · Semester GPA (weighted): ${num(gO, 3)} → ${num(gS, 3)} (${signed((gS ?? 0) - (gO ?? 0), 3)})`),
    h('p.small.muted', `Margin: ${t.below ? `${num(s.rounded - t.below.min)} above ${t.below.letter}` : '—'} · ${t.above ? `${num(t.above.min - s.rounded)} below ${t.above.letter}` : 'top of scale'}`),
    h('div.cat-impact', s.categories.filter((k) => !k.empty || o.categories.find((x) => x.name === k.name && !x.empty)).map((k) => {
      const ok = o.categories.find((x) => x.name === k.name && x.period === k.period);
      return h('div', h('span', k.name), h('span.mono.muted', `${pct(ok?.percent)} → ${pct(k.percent)}`), h('span.mono.small', signed(k.contribution - (ok?.contribution ?? 0))));
    }))));
}

function addHypothetical(c, push) {
  const cats = c.policy.categories.length ? c.policy.categories.map((k) => k.name) : [...new Set(c.assignments.map((a) => a.category))];
  const st = app.ui.tabs.hyp ??= { name: 'Final exam', category: cats[0] ?? 'Uncategorized', score: 90, max: 100 };
  return section('Add a hypothetical assignment or exam', h('div.form',
    h('div.field-pair', field('Name', input(st.name, (v) => (st.name = v))), field('Category', select(st.category, cats, (v) => (st.category = v)))),
    h('div.field-pair',
      field('Score', input(st.score, (v) => (st.score = v), { type: 'number', inputmode: 'decimal', step: 'any' })),
      field('Out of', input(st.max, (v) => (st.max = v ?? 100), { type: 'number', inputmode: 'decimal', step: 'any' })),
      h('div.field', h('span.field-label', ' '), button('Add', () => push({ type: 'add', assignment: { id: uid('hyp'), name: st.name, category: st.category, score: st.score, maxScore: st.max, date: todayISO() } }), 'primary')))));
}

function weights(sim, sc, push, edit) {
  return section('Category weights', h('div.form', sim.policy.categories.map((k) => {
    const out = h('span.mono.w-out', `${num(k.weight)}%`);
    const r = h('input', { type: 'range', min: 0, max: 100, step: 1, value: k.weight });
    r.addEventListener('input', () => { out.textContent = `${r.value}%`; });
    r.addEventListener('change', () => {
      const v = Number(r.value);
      const last = sc?.ops[sc.ops.length - 1];
      if (last?.type === 'setCategoryWeight' && last.category === k.name) edit((x) => { x.ops[x.ops.length - 1].weight = v; });
      else push({ type: 'setCategoryWeight', category: k.name, weight: v });
    });
    return h('div.slider-row', h('span', k.name), r, out);
  })));
}

function simRow(a, orig, push) {
  const changed = orig && orig.score !== a.score;
  const score = h('input.score-in', { type: 'number', inputmode: 'decimal', step: 'any', value: a.score ?? '', placeholder: '—', 'aria-label': `${a.name} score` });
  score.addEventListener('change', () => push({ type: 'setScore', id: a.id, score: score.value === '' ? null : Number(score.value) }));
  const more = () => openSheet(a.name, ({ close }) => h('div.form',
    button('Full credit', () => { push({ type: 'setScore', id: a.id, score: a.maxScore }); close(); }),
    button('Zero', () => { push({ type: 'setScore', id: a.id, score: 0 }); close(); }),
    button(a.excused ? 'Un-excuse' : 'Excuse', () => { push({ type: 'setExcused', id: a.id, value: !a.excused }); close(); }),
    button('Model a retake / test correction…', () => {
      const v = prompt(`Retake score out of ${a.maxScore}`, String(Math.round(a.maxScore * 0.9)));
      if (v != null) { push({ type: 'retake', id: uid('retake'), name: `Retake: ${a.name}`, category: a.category, maxScore: a.maxScore, score: Number(v), replaces: a.id }); close(); }
    }),
    button('Remove from simulation', () => { push({ type: 'remove', id: a.id }); close(); }, 'danger')));
  return h('div.asg',
    h('div.asg-main', h('div.asg-name', a.name), h('div.asg-sub', a.category, a.hypothetical ? pill('hypothetical', 'purple') : null, orig?.missing ? pill('missing', 'red') : null, a.excused ? pill('excused') : null, changed ? h('span.small.muted', ` was ${orig.score ?? '—'}`) : null)),
    h('div.sim-in', score, h('span.mono.small', `/${num(a.maxScore)}`), h('button.icon-btn', { type: 'button', onclick: more, 'aria-label': 'More' }, '⋯')));
}

function reverseCalc(c) {
  const st = app.ui.tabs.rev ??= { target: 90, mode: 'single', assignmentId: '', hypMax: 100, hypCategory: '', ecCategory: '' };
  const cats = c.policy.categories.length ? c.policy.categories.map((k) => k.name) : [...new Set(c.assignments.map((a) => a.category).filter(Boolean))];
  if (!cats.length) return section('Reverse calculator', h('p.pad.muted', 'This class has no assignments or grading categories yet, so there is nothing to solve for.'));
  const remaining = remainingAssignments(c);
  const scale = normalizePolicy(c.policy).scale;
  const focus = st.assignmentId ? remaining.find((a) => a.id === st.assignmentId) : null;
  const hyp = focus ?? { ...hypothetical({ name: 'New assessment', category: st.hypCategory || cats[0], maxScore: st.hypMax }), id: '__hyp__' };
  let res;
  if (st.mode === 'uniform') res = solveUniform(c, remaining, st.target);
  else if (st.mode === 'min') res = solveMinimumPoints(c, remaining, st.target);
  else if (st.mode === 'ec') res = solveExtraCredit(c, st.ecCategory || cats[0], st.target);
  else res = solveSingle(c, hyp, st.target);
  const range = solveUniform(c, remaining, 0);
  const icon = res.status === 'impossible' ? '✕' : res.status === 'guaranteed' ? '✓' : '◎';
  const others = remaining.filter((a) => a.id !== hyp.id);
  return section('Reverse calculator', h('div.form',
    h('div.field-pair',
      field('Target %', input(st.target, (v) => { st.target = v ?? 90; render(); }, { type: 'number', inputmode: 'decimal', step: 'any' })),
      field('…or letter', select('', [['', 'Pick'], ...scale.filter((x) => x.min > 0).map((x) => [x.min, `${x.letter} (${x.min})`])], (v) => { if (v) { st.target = Number(v); render(); } }))),
    segmented(st.mode, [['single', 'One item'], ['uniform', 'Same %'], ['min', 'Fewest pts'], ['ec', 'Extra credit']], (v) => { st.mode = v; render(); }),
    st.mode === 'single' ? field('Assignment', select(st.assignmentId, [['', 'Hypothetical new assessment'], ...remaining.map((a) => [a.id, `${a.name} (${num(a.maxScore)})`])], (v) => { st.assignmentId = v; render(); })) : null,
    st.mode === 'single' && !st.assignmentId ? h('div.field-pair',
      field('Worth (pts)', input(st.hypMax, (v) => { st.hypMax = v ?? 100; render(); }, { type: 'number', inputmode: 'decimal' })),
      field('Category', select(st.hypCategory || cats[0], cats, (v) => { st.hypCategory = v; render(); }))) : null,
    st.mode === 'ec' ? field('Category', select(st.ecCategory || cats[0], cats, (v) => { st.ecCategory = v; render(); })) : null,
    h(`div.result.${res.status}`, h('b', icon), ' ', res.explanation),
    res.scores?.length ? h('div.alloc', res.scores.map((x) => h('div', h('span', x.name), h('span.mono', `${num(x.score)}/${num(x.maxScore)}`), x.perPoint != null ? h('span.small.muted', `${num(x.perPoint, 3)}/pt`) : null))) : null,
    h('p.small.muted', `Still possible with known remaining work: ${pct(range.worst)} (all zeros) – ${pct(range.best)} (all perfect).`),
    st.mode === 'single' && others.length ? h('div', h('p.small.muted', `Feasibility: score on ${hyp.name} (rows) × average on the other ${others.length} remaining (columns). Letters show the result; green meets ${st.target}%.`),
      heatmap(feasibilityGrid(c, hyp, others), st.target, { rowLabel: 'This %', colLabel: 'Others %' })) : null));
}
