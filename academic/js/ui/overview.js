import { h, pct, num, signed, letterBadge, section, row, empty, button, gradeColor } from './dom.js';
import { lineChart } from './charts.js';
import { app, course as getCourse, target, navigate } from '../state.js';
import { computeGrade, explainDiscrepancy, gradeHistory } from '../engine/grade.js';
import { computeGPA } from '../engine/gpa.js';
import { projectCourse, riskOf } from '../engine/projection.js';
import { nextLetterAnalysis } from '../engine/solver.js';
import { assignmentImpacts } from '../engine/impact.js';
import { todayISO } from '../engine/util.js';
import { syncReady, syncNow, syncLine } from '../sync.js';

export function semesterGPA(weighted, override = {}) {
  const st = app.store;
  const entries = st.courses.map((c) => {
    const letter = override[c.id] ?? computeGrade(c).letter;
    return letter ? { id: c.id, courseName: c.name, gradeLevel: st.student?.gradeLevel, mark: letter, credits: Number(c.credits) || 5, schoolWeighted: !!c.schoolWeighted, ucHonors: !!c.ucHonors, ag: c.ag } : null;
  }).filter(Boolean);
  return computeGPA(entries, weighted ? 'weighted' : 'unweighted', st.settings).gpa;
}

function previous(c) {
  const key = c.aeriesKey ?? c.id;
  const pts = app.store.history.filter((x) => x.courseKey === key);
  return pts.length >= 2 ? pts[pts.length - 2].calculated : null;
}

/** Monte Carlo risk is computed lazily in idle time so the dashboard paints instantly. */
function riskCell(c) {
  const key = `${c.id}|${target(c)}`;
  const el = h('span.risk', 'computing…');
  const fill = (r) => el.replaceChildren(h('i', { class: `dot ${r.level}` }), `${r.level}${r.probBelow != null ? ` · ${Math.round(r.probBelow * 100)}% < ${target(c)}` : ''}`);
  if (app.riskCache.has(key)) fill(app.riskCache.get(key));
  else (window.requestIdleCallback ?? setTimeout)(() => { const r = riskOf(c, target(c)); app.riskCache.set(key, r); fill(r); el.title = r.reason; });
  return el;
}

export function courseCell(c) {
  const g = computeGrade(c);
  const prev = previous(c);
  const ch = prev != null && g.rounded != null ? g.rounded - prev : null;
  const nl = nextLetterAnalysis(c);
  const proj = projectCourse(c, { sims: 0 }).expected?.rounded;
  const d = c.reportedPercent != null ? explainDiscrepancy(c) : null;
  return h('div.course-cell.tappable', { onclick: () => navigate(`#/course/${c.id}`) },
    h('div.cc-top',
      h('div.cc-name', c.name, d && !d.matches ? h('span.warn-dot', { title: 'Differs from Aeries' }, ' ⚠︎') : null),
      h('div.cc-grade', h('span.mono', pct(g.rounded, 1)), letterBadge(g.letter, g.rounded))),
    h('div.cc-sub',
      h('span', `P${c.period || '–'} · ${c.teacher || ''}`),
      ch != null ? h('span.mono', { style: { color: ch < 0 ? 'var(--c-red)' : 'var(--muted)' } }, signed(ch)) : null,
      h('span.mono', `proj ${pct(proj, 1)}`),
      nl ? h('span.mono', `${nl.gapToNext != null ? `${num(nl.gapToNext)}↑` : 'top'} / ${num(nl.marginAbove)}↓`) : null,
      riskCell(c)));
}

function syncBar() {
  if (!syncReady()) return null;
  const busy = app.ui.sync?.state === 'syncing';
  return h('div.sync-bar', h('span', { class: app.ui.sync?.state === 'error' ? 'bad' : 'muted' }, syncLine()),
    h('button.btn.small-btn', { type: 'button', disabled: busy, onclick: () => syncNow().catch(() => {}) }, busy ? 'Syncing…' : 'Sync now'));
}

export function overviewView() {
  const st = app.store;
  if (!st.courses.length && !st.transcript.length) {
    return h('div.page',
      h('header.large', h('h1', 'Academic Intelligence'), h('p.muted', 'Your grades, analysed on this device.')),
      syncBar(),
      empty('No data yet', syncReady() ? 'Tap Sync now to fetch your grades from Aeries.' : 'Set up automatic sync with your sync server, import a file from the Mac app, or try the synthetic demo.',
        button('Set up data', () => navigate('#/settings'), 'primary')));
  }
  const tr = st.transcript;
  const missing = st.courses.flatMap((c) => c.assignments.filter((a) => a.missing && !a.excused).map((a) => ({ c, a })));
  const today = todayISO();
  const upcoming = st.courses.flatMap((c) => c.assignments.filter((a) => a.score == null && !a.excused && !a.missing && (a.date ?? '') >= today).map((a) => ({ c, a })))
    .sort((x, y) => String(x.a.date).localeCompare(String(y.a.date))).slice(0, 10);
  const totalCredits = tr.reduce((s, e) => s + (Number(e.credits) || 0), 0);
  const metric = (title, value, sub, hash, color) => h('button.metric', { type: 'button', onclick: hash ? () => navigate(hash) : null },
    h('span.m-title', title), h('span.m-value', { style: color ? { color } : null }, value), sub ? h('span.m-sub', sub) : null);

  const series = st.courses.map((c) => ({ name: c.name, points: gradeHistory(c).map((p) => ({ x: Date.parse(p.date), y: p.percent })) })).filter((s) => s.points.length);

  return h('div.page',
    h('header.large',
      h('h1', st.student?.name ?? 'Overview'),
      h('p.muted', [st.student?.gradeLevel ? `Grade ${st.student.gradeLevel}` : null, !syncReady() ? (st.portal.lastSync ? `Last import ${new Date(st.portal.lastSync).toLocaleString()}` : 'Not yet imported from Aeries') : null].filter(Boolean).join(' · '))),
    syncBar(),
    h('div.metrics',
      metric('Weighted GPA', num(computeGPA(tr, 'weighted', st.settings).gpa, 3), 'cumulative', '#/gpa'),
      metric('Unweighted GPA', num(computeGPA(tr, 'unweighted', st.settings).gpa, 3), 'cumulative', '#/gpa'),
      metric('Projected sem. GPA', num(semesterGPA(true), 3), `unweighted ${num(semesterGPA(false), 3)}`, '#/project'),
      metric('Credits', num(totalCredits, 1), `of ${st.requirements.totalCredits ?? '—'}`, '#/plan'),
      metric('Missing', String(missing.length), 'assignments', '#/assignments', missing.length ? 'var(--c-red)' : null),
      metric('Upcoming', String(upcoming.length), 'known', '#/assignments')),
    st.courses.length ? section('Courses', st.courses.map(courseCell)) : null,
    series.length ? section('Grade trends', lineChart(series, { height: 210, xType: 'date', yFormat: (v) => num(v, 0), label: 'Running grade per course' })) : null,
    upcoming.length ? section('Upcoming', upcoming.map(({ c, a }) => row(a.name, h('span.mono', `${num(a.maxScore)} pts`), { sub: `${a.date} · ${c.name} · ${a.category}`, onClick: () => navigate(`#/course/${c.id}`) }))) : null,
    missing.length ? section('Missing', missing.map(({ c, a }) => {
      const gain = assignmentImpacts(c).rows.find((r) => r.id === a.id)?.potentialGain;
      return row(a.name, h('span.mono.good', `${signed(gain)} if full`), { sub: c.name, onClick: () => navigate(`#/course/${c.id}`) });
    })) : null,
    st.changes.length ? section('Recent changes', st.changes.slice(0, 15).map((ch) => row(changeText(ch), null, { sub: `${ch.course ?? ''} · ${String(ch.at).slice(0, 10)}` }))) : null,
  );
}

function changeText(c) {
  switch (c.kind) {
    case 'score-changed': return `${c.assignment}: ${num(c.from)} → ${num(c.to)}/${num(c.maxScore)}${c.missing ? ' (missing)' : ''}`;
    case 'assignment-added': return `New: ${c.assignment} ${num(c.score)}/${num(c.maxScore)}`;
    case 'grade-changed': return `Course grade ${num(c.from)}% → ${num(c.to)}%`;
    default: return 'Course added';
  }
}

export { getCourse, gradeColor };
