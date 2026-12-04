import { h, pct, num, signed, section, field, input, select, segmented, button, empty, gradeColor } from './dom.js';
import { lineChart, histogram, bars } from './charts.js';
import { app, mutate, render, course as getCourse, target, navigate } from '../state.js';
import { METHODS, projectCourse } from '../engine/projection.js';
import { gradeHistory, normalizePolicy } from '../engine/grade.js';
import { assignmentImpacts, optimiseEffort } from '../engine/impact.js';
import { coursePicker } from './simulate.js';

let worker = null, seq = 0;
function runProjection(c, opts) {
  const id = ++seq;
  app.ui.projection = { id, loading: true, courseId: c.id, key: JSON.stringify(opts) };
  const done = (result, error) => {
    if (app.ui.projection?.id !== id) return;
    app.ui.projection = { id, courseId: c.id, key: JSON.stringify(opts), result, error };
    render();
  };
  try {
    worker ??= new Worker(new URL('../projection-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => done(e.data.result, e.data.error);
    worker.onerror = () => { worker = null; setTimeout(() => done(projectCourse(c, opts)), 0); };
    worker.postMessage({ id, course: JSON.parse(JSON.stringify(c)), opts });
  } catch {
    setTimeout(() => done(projectCourse(c, opts)), 0);
  }
}

export function projectView() {
  const c = getCourse();
  if (!c) return h('div.page', h('header.large', h('h1', 'Insights')), empty('No courses', 'Import or add a course first.', button('Data', () => navigate('#/settings'), 'primary')));
  const tab = app.ui.tabs.insight ?? 'projection';
  return h('div.page',
    h('header.large', h('h1', 'Insights'), h('p.muted', 'Statistical estimates from your own scores — never guarantees.')),
    h('div.pad-x', coursePicker(() => { app.ui.projection = null; })),
    h('div.pad-x', segmented(tab, [['projection', 'Projection'], ['impact', 'Assignment impact']], (v) => { app.ui.tabs.insight = v; render(); })),
    tab === 'projection' ? projection(c) : impact(c));
}

function projection(c) {
  const st = app.ui.tabs.proj ??= { method: 'current', manualPct: 90, assumptions: {} };
  const assumptions = st.assumptions[c.id] ??= [];
  const t = target(c);
  const opts = { method: st.method, manualPct: st.manualPct, assumptions, sims: 3000, seed: 7, target: t };
  const key = JSON.stringify(opts);
  const p = app.ui.projection;
  if (!p || p.courseId !== c.id || p.key !== key) { if (!p?.loading || p.courseId !== c.id || p.key !== key) runProjection(c, opts); }
  const r = p?.courseId === c.id && p.key === key ? p.result : null;
  const cats = normalizePolicy(c.policy).categories.map((k) => k.name);
  const catChoices = cats.length ? cats : [...new Set(c.assignments.map((a) => a.category))];
  return h('div',
    section('Model', h('div.form',
      field('Method', select(st.method, Object.entries(METHODS), (v) => { st.method = v; render(); })),
      st.method === 'manual' ? field(`Expected score: ${st.manualPct}%`, (() => { const r2 = h('input', { type: 'range', min: 40, max: 105, value: st.manualPct }); r2.addEventListener('change', () => { st.manualPct = Number(r2.value); render(); }); return r2; })()) : null,
      field('Target %', input(t, (v) => mutate((s) => { s.settings.targets[c.id] = v ?? 90; }), { type: 'number', inputmode: 'decimal', step: 'any' })))),
    section('Assumed future coursework', h('div.form',
      h('p.small.muted', 'Known remaining assignments are included automatically. Anything added here is labelled as an assumption, not verified coursework.'),
      assumptions.map((a, i) => h('div.cat-row',
        select(a.category, catChoices, (v) => { a.category = v; render(); }),
        input(a.count, (v) => { a.count = v ?? 0; render(); }, { type: 'number', inputmode: 'numeric', class: 'w-num' }), h('span.small.muted', '×'),
        input(a.maxEach, (v) => { a.maxEach = v ?? 100; render(); }, { type: 'number', inputmode: 'decimal', class: 'w-num' }), h('span.small.muted', 'pts'),
        h('button.icon-btn', { type: 'button', onclick: () => { assumptions.splice(i, 1); render(); } }, '−'))),
      button('Add assumption', () => { assumptions.push({ category: catChoices[0] ?? 'Uncategorized', count: 2, maxEach: 100 }); render(); }))),
    !r ? h('div.pad.muted', p?.error ? `Error: ${p.error}` : 'Running 3,000 simulations…') : results(r, c, t));
}

function results(r, c, t) {
  if (r.status !== 'ok') return section(null, r.notes.map((n) => h('p.pad.small', n)));
  const s = r.simulation;
  const hist = gradeHistory(c).map((x) => ({ x: Date.parse(x.date), y: x.percent }));
  const futureDates = r.future.explicit.map((a) => Date.parse(a.date)).filter(Number.isFinite);
  const last = hist[hist.length - 1];
  const end = futureDates.length ? Math.max(...futureDates) : (last?.x ?? Date.now()) + 14 * 864e5;
  const projSeries = last && r.expected.rounded != null ? [{ name: 'Projected', dashed: true, color: 'var(--c-purple)', points: [{ x: last.x, y: last.y }, { x: end, y: r.expected.rounded }] }] : [];
  const band = last && s ? [{ x: last.x, lo: last.y, hi: last.y }, { x: end, lo: s.p5, hi: s.p95 }] : [];
  return h('div',
    r.notes.length ? section(null, r.notes.map((n) => h('p.pad.small', 'ⓘ ', n))) : null,
    h('div.metrics',
      metric('Current', pct(r.current.rounded, 1), r.current.letter),
      metric('Expected final', pct(r.expected.rounded, 1), `${r.expected.letter ?? ''} · ${r.methodLabel}`),
      metric('Worst / best', `${num(r.worst.rounded, 1)}–${num(r.best.rounded, 1)}`, 'all zeros vs all perfect'),
      metric(`P(≥ ${t}%)`, s?.probTarget != null ? `${Math.round(s.probTarget * 100)}%` : '—', s ? `90% interval ${num(s.p5, 1)}–${num(s.p95, 1)}` : 'no remaining work')),
    s ? section(`Simulated final grades (n = ${s.n})`, histogram(s.histogram, { target: t, median: s.p50 })) : null,
    s ? section('Letter-grade probabilities', bars(Object.entries(s.letters).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ label: k, value: v * 100, color: 'var(--c-blue)' })), { format: (v) => `${Math.round(v)}%`, max: 100 })) : null,
    section('Trajectory (shaded: 5th–95th percentile)', lineChart([{ name: 'Actual', points: hist, color: 'var(--text)' }, ...projSeries], { height: 190, xType: 'date', band, yFormat: (v) => num(v, 1), rules: [{ y: t, label: 'target' }] })),
    section(`Performance profile (${r.profile.overall.n} graded)`, h('div.table-scroll', h('table.data',
      h('thead', h('tr', ['Category', 'n', 'Mean', 'SD', 'EWMA', 'Shrunk'].map((x) => h('th', x)))),
      h('tbody', r.profile.categories.map((k) => h('tr', h('td', k.name), h('td.mono', k.n), h('td.mono', pct(k.mean * 100, 1)), h('td.mono', num((k.sd ?? 0) * 100, 1)), h('td.mono', pct(k.ewma * 100, 1)), h('td.mono', pct(k.shrunkMean * 100, 1))))))),
      r.profile.overall.regression ? h('p.small.muted.pad', `Trend ${signed(r.profile.overall.regression.slope * 100)} pts/assignment, R² ${num(r.profile.overall.regression.r2, 2)}, t = ${num(r.profile.overall.regression.t, 1)}${Math.abs(r.profile.overall.regression.t) < 2 ? ' — not statistically significant' : ''}.`) : null));
}

function metric(title, value, sub) {
  return h('div.metric', h('span.m-title', title), h('span.m-value', value), sub ? h('span.m-sub', sub) : null);
}

function impact(c) {
  const hours = app.store.settings.hours ??= {};
  const t = target(c);
  const { rows } = assignmentImpacts(c, { hours, target: t });
  const st = app.ui.tabs.effort ??= { budget: 4 };
  const plan = optimiseEffort(c, { hours, budget: st.budget, target: t });
  const budget = h('input', { type: 'range', min: 0.5, max: 20, step: 0.5, value: st.budget });
  budget.addEventListener('change', () => { st.budget = Number(budget.value); render(); });
  return h('div',
    section(`Effort optimiser · ${st.budget} h available`, h('div.form',
      budget,
      h('p.small.muted', 'Enter hour estimates below. Picks the best grade gain per hour, re-evaluated after each pick because categories interact.'),
      plan.plan.length ? h('ol.steps', plan.plan.map((s) => h('li', `${s.name} — ${s.hours}h, ${signed(s.gain)} → ${pct(s.gradeAfter)}`))) : h('p.small.muted', 'No improvable assignments with hour estimates within the budget.'),
      h('p.strong', `${pct(plan.start)} → ${pct(plan.end)} (${plan.endLetter ?? '—'}) using ${num(plan.hoursUsed)} h${plan.reachedTarget ? ' · target reached' : ''}`))),
    section('Sensitivity (green: full credit · red: a zero)', bars(rows.slice(0, 14).flatMap((r) => [{ label: r.name, value: r.potentialGain, color: 'var(--c-green)' }, { label: '', value: r.zeroImpact, color: 'var(--c-red)' }]), { format: (v) => signed(v) })),
    section('Every assignment', rows.map((r) => {
      const hrs = h('input.score-in', { type: 'number', inputmode: 'decimal', step: 0.5, value: hours[r.id] ?? '', placeholder: 'h' });
      hrs.addEventListener('change', () => mutate((s) => { if (hrs.value === '') delete s.settings.hours[r.id]; else s.settings.hours[r.id] = Number(hrs.value); }));
      return h('div.asg',
        h('div.asg-main', h('div.asg-name', r.name, r.missing ? h('span.bad', ' (missing)') : null),
          h('div.asg-sub.mono', `full ${signed(r.potentialGain)} · zero ${signed(r.zeroImpact)} · ${num(r.perPoint, 3)}/pt${r.graded ? ` · contributes ${signed(r.contribution)}` : ''}${r.gainPerHour != null ? ` · ${num(r.gainPerHour)}/h` : ''}`)),
        h('div.sim-in', hrs));
    })));
}
