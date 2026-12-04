import { h, num, signed, section, field, input, select, toggle, button, openSheet, pickFile, toast, row } from './dom.js';
import { lineChart, bars } from './charts.js';
import { app, mutate, render } from '../state.js';
import { METHODOLOGIES, computeGPA, gpaSeries, contributions, solveGPA } from '../engine/gpa.js';
import { importTranscriptCSV } from '../engine/importers.js';
import { uid } from '../engine/util.js';

export function gpaView() {
  const st = app.store, tr = st.transcript;
  const ui = app.ui.tabs.gpa ??= { method: 'weighted', target: 4.2, count: 12, honors: 4, grade: 12, by: 'term' };
  const res = computeGPA(tr, ui.method, st.settings);
  const keys = [...new Set(tr.map((e) => (ui.by === 'term' ? `${e.year ?? '?'} ${e.term ?? ''}`.trim() : ui.by === 'year' ? String(e.year ?? '?') : `Grade ${e.gradeLevel ?? '?'}`)))].sort();
  const series = ['unweighted', 'weighted', 'ucCapped'].flatMap((m) => {
    const pts = gpaSeries(tr, m, st.settings, ui.by);
    return [
      { name: `${METHODOLOGIES[m].label} (cumulative)`, points: pts.filter((p) => p.cumulative != null).map((p) => ({ x: keys.indexOf(p.key), y: p.cumulative, label: p.key })) },
    ];
  });
  const future = Array.from({ length: ui.count }, (_, i) => ({ name: `Future ${i + 1}`, credits: 5, gradeLevel: ui.grade, ag: 'a', schoolWeighted: i < ui.honors, ucHonors: i < ui.honors }));
  const rev = solveGPA(tr, ui.method, st.settings, ui.target, future);
  const contrib = contributions(tr, ui.method, st.settings).filter((x) => x.delta != null && Math.abs(x.delta) > 1e-6);
  const rowsById = new Map(res.rows.map((r) => [r.entry.id, r]));
  const sorted = tr.slice().sort((a, b) => `${a.year}${a.term}`.localeCompare(`${b.year}${b.term}`));
  return h('div.page',
    h('div.nav-back', h('a', { href: '#/more' }, '‹ More')),
    h('header.large', h('h1', 'GPA & Transcript'), h('p.muted', 'Each method is computed independently. Extra weight comes only from flags you set on each course.')),
    h('div.metrics', Object.values(METHODOLOGIES).map((m) => {
      const r = computeGPA(tr, m.id, st.settings);
      return h(`button.metric${ui.method === m.id ? '.on' : ''}`, { type: 'button', onclick: () => { ui.method = m.id; render(); } },
        h('span.m-title', m.label), h('span.m-value', num(r.gpa, 3)), h('span.m-sub', `${r.count} grades${m.bonus !== 'none' ? ` · ${r.honorsUsed} honors` : ''}`));
    })),
    tr.length ? section('Cumulative GPA progression', lineChart(series, { height: 190, xFormat: (i) => keys[Math.round(i)] ?? '', yFormat: (v) => num(v, 2) })) : null,
    h('div.pad-x.small', 'Group by: ', select(ui.by, [['term', 'Term'], ['year', 'Year'], ['grade', 'Grade level']], (v) => { ui.by = v; render(); })),
    section(`Reverse GPA · ${METHODOLOGIES[ui.method].label}`, h('div.form',
      h('div.field-pair',
        field('Target', input(ui.target, (v) => { ui.target = v ?? 4; render(); }, { type: 'number', inputmode: 'decimal', step: 0.01 })),
        field('Future grades', input(ui.count, (v) => { ui.count = Math.max(1, v ?? 1); render(); }, { type: 'number', inputmode: 'numeric' }))),
      h('div.field-pair',
        field('…honors-weighted', input(ui.honors, (v) => { ui.honors = Math.max(0, v ?? 0); render(); }, { type: 'number', inputmode: 'numeric' })),
        field('In grade', select(ui.grade, [9, 10, 11, 12], (v) => { ui.grade = Number(v); render(); }))),
      h(`div.result.${rev.status}`, rev.explanation),
      rev.maxAchievable != null ? h('p.small.muted', `Achievable range ${num(rev.minAchievable, 3)} – ${num(rev.maxAchievable, 3)}`) : null,
      rev.combos?.length ? h('p.small', 'Minimal grade mixes: ', rev.combos.map((c) => `${c.A}A·${c.B}B·${c.C}C`).join('  |  ')) : null)),
    section(`Transcript · ${num(res.units)} units · ${num(res.points)} points`,
      sorted.length ? sorted.map((e) => {
        const r = rowsById.get(e.id);
        return row(`${e.courseName}`, h('span.mono', `${e.mark}${r?.included ? ` · ${num(r.base)}${r.bonus ? `+${r.bonus}` : ''}` : ''}`), {
          sub: `${e.year} ${e.term} · Gr ${e.gradeLevel ?? '?'} · ${num(e.credits)} cr${e.ag ? ` · A–G ${e.ag.toUpperCase()}` : ''}${e.schoolWeighted ? ' · wt' : ''}${e.ucHonors ? ' · UC hon' : ''}${r?.reason ? ` · ${r.reason}` : r?.bonusNote ? ` · ${r.bonusNote}` : ''}`,
          onClick: () => editEntry(e),
        });
      }) : h('p.pad.muted', 'No transcript entries. Import a CSV or add entries.')),
    h('div.btn-row.pad', button('Add entry', () => editEntry(null), 'primary'), button('Import transcript CSV', importCSV)),
    contrib.length ? section('Course contribution to cumulative GPA', bars(contrib.map((x) => ({ label: `${x.entry.courseName} ${x.entry.term}`, value: x.delta, color: x.delta >= 0 ? 'var(--c-green)' : 'var(--c-red)' })), { format: (v) => signed(v, 3) })) : null);
}

function editEntry(orig) {
  const e = orig ? { ...orig } : { id: uid('tr'), year: '', gradeLevel: app.store.student?.gradeLevel ?? 9, term: 'S1', courseName: 'New course', courseCode: '', mark: 'A', credits: 5, level: 'standard', ag: null, schoolWeighted: false, ucHonors: false };
  openSheet(orig ? 'Edit transcript entry' : 'New transcript entry', ({ close }) => h('div.form',
    field('Course', input(e.courseName, (v) => (e.courseName = v))),
    h('div.field-pair', field('Code', input(e.courseCode, (v) => (e.courseCode = v))), field('Mark', input(e.mark, (v) => (e.mark = v.toUpperCase())))),
    h('div.field-pair', field('Year', input(e.year, (v) => (e.year = v), { placeholder: '2025-26' })), field('Term', select(e.term, ['S1', 'S2', 'Q1', 'Q2', 'Q3', 'Q4', 'Y', 'Summer'], (v) => (e.term = v)))),
    h('div.field-pair', field('Grade level', select(e.gradeLevel ?? '', [9, 10, 11, 12], (v) => (e.gradeLevel = Number(v)))), field('Credits', input(e.credits, (v) => (e.credits = v ?? 0), { type: 'number', inputmode: 'decimal' }))),
    field('Level', select(e.level, [['standard', 'Standard'], ['honors', 'Honors'], ['ap', 'AP'], ['ib', 'IB'], ['de', 'Dual enrollment']], (v) => (e.level = v))),
    field('UC A–G letter', input(e.ag ?? '', (v) => (e.ag = v ? v[0].toLowerCase() : null), { maxlength: 1 })),
    toggle(e.schoolWeighted, (v) => (e.schoolWeighted = v), 'Earns school GPA weight'),
    toggle(e.ucHonors, (v) => (e.ucHonors = v), 'UC-approved honors (UC/CSU bonus)'),
    toggle(e.includeInGPA !== false, (v) => (e.includeInGPA = v), 'Include in GPA'),
    field('Repeat of', select(e.repeatOf ?? '', [['', '—'], ...app.store.transcript.filter((x) => x.id !== e.id).map((x) => [x.id, `${x.courseName} ${x.term} ${x.year} (${x.mark})`])], (v) => (e.repeatOf = v || null))),
    h('div.btn-row',
      orig ? button('Delete', () => { mutate((s) => { s.transcript = s.transcript.filter((x) => x.id !== e.id); }); close(); }, 'danger') : null,
      button('Save', () => { mutate((s) => { const i = s.transcript.findIndex((x) => x.id === e.id); if (i >= 0) s.transcript[i] = e; else s.transcript.push(e); }); close(); }, 'primary'))));
}

async function importCSV() {
  const f = await pickFile('.csv,text/csv,text/plain');
  if (!f) return;
  const r = importTranscriptCSV(f.text);
  mutate((s) => { s.transcript.push(...r.entries); });
  toast(`Imported ${r.entries.length} rows. ${r.warnings.join(' ')}`, 6000);
}
