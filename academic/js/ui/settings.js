import { h, num, section, row, field, input, select, toggle, button, openSheet, pickFile, toast, download, confirmSheet } from './dom.js';
import { app, mutate, replaceStore, ingestCapture, navigate } from '../state.js';
import { emptyStore, mergeCourses } from '../engine/store.js';
import { importAssignmentsCSV } from '../engine/importers.js';
import { PLUS_MINUS_POINTS } from '../engine/gpa.js';
import { syncConfig, setSyncConfig, serverStatus, saveLogin, forgetLogin, syncNow, syncLine } from '../sync.js';
import { render } from '../state.js';

export function moreView() {
  const go = (hash) => () => navigate(hash);
  return h('div.page',
    h('header.large', h('h1', 'More')),
    section('Academics',
      row('Assignments', null, { sub: 'Search, filter and sort every assignment', onClick: go('#/assignments') }),
      row('GPA & Transcript', null, { sub: 'Weighted, unweighted, UC, CSU · reverse GPA', onClick: go('#/gpa') })),
    section('Planning',
      row('Course Catalog', null, { sub: `${app.store.catalog.length} courses`, onClick: go('#/catalog') }),
      row('Schedule Planner', null, { sub: 'Constraint-based schedule generation', onClick: go('#/schedule') }),
      row('Academic Plan', null, { sub: 'Grades 9–12 pathways & prerequisites', onClick: go('#/plan') })),
    section('App',
      row('Data & Settings', null, { sub: 'Import from Aeries, backups, GPA rules', onClick: go('#/settings') })));
}

/** Turn the shared capture script into a single-line javascript: bookmarklet. */
export function toBookmarklet(source) {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n')
    .replace(/\s*\n\s*/g, ' ');
  return `javascript:${encodeURIComponent(`window.__AI_BOOKMARKLET__=1;${code}`)}`;
}

function bookmarkletSheet() {
  openSheet('Aeries capture bookmarklet', () => {
    const box = h('textarea.paste.mono', { readOnly: true, placeholder: 'Loading…' });
    fetch(new URL('../aeries-capture.js', import.meta.url)).then((r) => r.text()).then((t) => { box.value = toBookmarklet(t); });
    return h('div.form',
      h('p', 'Aeries has no student API, and a web page cannot read another site’s data. This bookmarklet runs inside your own signed-in Aeries tab, reads your grades (read-only), and copies them for this app.'),
      h('ol.steps',
        h('li', 'Tap “Copy bookmarklet” below.'),
        h('li', 'In Safari, bookmark any page (Share → Add Bookmark), then edit that bookmark and replace its address with the copied text. Name it “Capture grades”.'),
        h('li', 'Sign in to Aeries in Safari (password or Google — whatever your district uses) and open the Gradebook.'),
        h('li', 'Tap the address bar, choose the “Capture grades” bookmark. A panel shows what was captured; tap “Copy to clipboard”.'),
        h('li', 'Come back here → Data → “Paste Aeries capture”. Repeat on a gradebook-details page to add individual assignments.')),
      box,
      button('Copy bookmarklet', async () => { try { await navigator.clipboard.writeText(box.value); toast('Bookmarklet copied.'); } catch { box.select(); document.execCommand('copy'); toast('Copied.'); } }, 'primary'),
      h('p.small.muted', 'The endpoints Aeries uses internally are undocumented and vary by district. If a capture finds nothing, open a gradebook-details page and run it there; it falls back to reading the tables on screen. It never submits or changes anything.'));
  });
}

function pasteCapture() {
  const run = (text) => {
    try {
      const r = ingestCapture(JSON.parse(text));
      toast(`Imported ${r.courses} course(s), ${r.changes} change(s).${r.warnings.length ? ` ${r.warnings.length} warning(s).` : ''}`, 5000);
      if (r.warnings.length) openSheet('Capture warnings', () => h('div.form', r.warnings.map((w) => h('p.small', '⚠︎ ', w))));
      return true;
    } catch (e) { toast(`Not a capture: ${e.message}`, 5000); return false; }
  };
  openSheet('Paste Aeries capture', ({ close }) => {
    const ta = h('textarea.paste.mono', { placeholder: 'Paste the copied capture here' });
    return h('div.form',
      button('Paste from clipboard', async () => { try { const t = await navigator.clipboard.readText(); if (run(t)) close(); } catch { toast('Clipboard access was blocked — paste into the box instead.'); } }, 'primary'),
      ta,
      button('Import pasted text', () => { if (run(ta.value)) close(); }));
  });
}

async function importFile() {
  const f = await pickFile('.json,.csv,application/json,text/csv,text/plain');
  if (!f) return;
  if (/\.csv$/i.test(f.name) || !f.text.trim().startsWith('{')) {
    const r = importAssignmentsCSV(f.text);
    let n = 0;
    mutate((s) => { n = mergeCourses(s, r.courses, { source: 'import' }).length; });
    toast(`Imported ${r.courses.length} course(s), ${n} change(s). Set category weights under each course → Policy.`, 6000);
    return;
  }
  try {
    const j = JSON.parse(f.text);
    if (j.kind === 'academic-intelligence-store') confirmSheet('Replace data on this device?', `“${f.name}” will replace everything currently stored here (export first if you want a backup).`, 'Replace', () => { replaceStore(j); toast('Data imported.'); }, false);
    else if (j.kind === 'academic-intelligence-capture') { const r = ingestCapture(j); toast(`Imported ${r.courses} course(s), ${r.changes} change(s).`); }
    else toast('Unrecognised JSON file.');
  } catch (e) { toast(`Could not read file: ${e.message}`); }
}

function syncSection() {
  const cfg = syncConfig() ?? { url: '', token: '', auto: true };
  const draft = { ...cfg };
  const status = app.ui.serverStatus;
  const login = { portal: status?.portalBase ?? app.store.portal.baseURL ?? '', user: '', pass: '' };
  const check = async () => {
    try { app.ui.serverStatus = await serverStatus(); setSyncConfig({ ...syncConfig(), loginSaved: !!app.ui.serverStatus.configured }); }
    catch (e) { app.ui.serverStatus = { error: e.message }; }
    render();
  };
  if (cfg.url && cfg.token && !status) setTimeout(check, 0);
  const pass = h('input', { type: 'password', autocomplete: 'current-password', placeholder: 'Aeries password' });
  pass.addEventListener('change', () => { login.pass = pass.value; });
  return section('Automatic sync (your sync server)', h('div.form',
    h('p.small.muted', 'Your own sync server signs in to Aeries for you, so the app can fetch your grades with one tap or automatically when you open it. It runs on your own AWS account. Set it up once on your Mac with sync-server/deploy.sh, then enter the address and token it prints.'),
    field('Server address', input(draft.url, (v) => (draft.url = v.trim()), { type: 'url', placeholder: 'https://….lambda-url.us-west-1.on.aws', autocapitalize: 'off', autocorrect: 'off' })),
    field('Access token', input(draft.token, (v) => (draft.token = v.trim()), { type: 'password', autocomplete: 'off', placeholder: 'from deploy.sh' })),
    toggle(draft.auto !== false, (v) => (draft.auto = v), 'Sync automatically when I open the app'),
    h('div.btn-row',
      button('Save & test connection', async () => { setSyncConfig({ ...draft, loginSaved: cfg.loginSaved }); app.ui.serverStatus = null; await check(); }, 'primary'),
      cfg.url ? button('Disconnect', () => { setSyncConfig(null); app.ui.serverStatus = null; render(); }, 'danger') : null),
    status?.error ? h('p.small.bad', status.error) : null,
    status && !status.error ? h('div',
      h('p.small.good', `✓ Connected. ${status.configured ? `Aeries login saved for ${status.username} at ${status.portalBase}.` : 'No Aeries login saved yet.'}`),
      status.lastError ? h('p.small.bad', `Last problem: ${status.lastError}`) : null,
      h('h4', status.configured ? 'Change Aeries login' : 'Save your Aeries login'),
      field('Portal address', input(login.portal, (v) => (login.portal = v), { type: 'url', placeholder: 'yourdistrict.aeries.net/student/', autocapitalize: 'off' })),
      field('Username / email', input('', (v) => (login.user = v), { autocomplete: 'username', autocapitalize: 'off', autocorrect: 'off' })),
      field('Password', pass),
      h('p.small.muted', 'Sent once over HTTPS to your server, which checks it with Aeries and stores it encrypted. It is not kept on this phone.'),
      h('div.btn-row',
        button('Save login', async () => {
          try { await saveLogin(login.portal, login.user, login.pass || pass.value); toast('Aeries accepted the login. Syncing…'); pass.value = ''; await check(); await syncNow(); toast('Synced.'); }
          catch (e) { toast(e.message, 6000); }
        }, 'primary'),
        status.configured ? button('Sync now', () => syncNow().then((r) => toast(`Synced ${r.courses} course(s), ${r.changes} change(s).`)).catch((e) => toast(e.message, 6000))) : null,
        status.configured ? button('Forget login on server', () => confirmSheet('Forget your Aeries login?', 'The server deletes your saved username, password and session.', 'Forget', async () => { try { await forgetLogin(); await check(); toast('Login removed from the server.'); } catch (e) { toast(e.message); } }), 'danger') : null),
      h('p.small.muted', syncLine())) : null));
}

export function settingsView() {
  const st = app.store;
  const set = (fn) => mutate((s) => fn(s));
  const bytes = new Blob([localStorage.getItem('ai.store.v1') ?? '']).size;
  return h('div.page',
    h('div.nav-back', h('a', { href: '#/more' }, '‹ More')),
    h('header.large', h('h1', 'Data & Settings')),
    st.meta.synthetic ? h('div.synthetic-note.pad', 'You are viewing SYNTHETIC demo data. Delete it before importing your own.') : null,
    syncSection(),
    section('Other ways to get your grades',
      row('Paste Aeries capture', null, { sub: 'From the bookmarklet or the Mac app', onClick: pasteCapture }),
      row('Set up the capture bookmarklet', null, { sub: 'One-time Safari setup', onClick: bookmarkletSheet }),
      row('Import file', null, { sub: '.aidata.json from the Mac app, a capture, or an assignments CSV', onClick: importFile }),
      row('Add a course manually', null, { sub: 'Enter assignments yourself', onClick: () => navigate('#/grades') })),
    section('Backup',
      row('Export all data', null, { sub: `${(bytes / 1024).toFixed(0)} KB stored on this device`, onClick: () => download(`academic-intelligence-${new Date().toISOString().slice(0, 10)}.aidata.json`, JSON.stringify(st)) }),
      row('Load synthetic demo', null, { sub: 'Clearly labelled fake data for exploring', onClick: () => confirmSheet('Load demo data?', 'This replaces the data on this device with a synthetic demo student.', 'Load demo', async () => { const d = await (await fetch(new URL('../../data/synthetic-demo.json', import.meta.url))).json(); replaceStore(d); toast('Synthetic demo loaded.'); }, false) }),
      row(h('span.bad', 'Delete all data'), null, { onClick: () => confirmSheet('Delete everything?', 'All grades, transcript, catalog, plans and scenarios are erased from this device. This cannot be undone.', 'Delete all', () => { localStorage.removeItem('ai.store.v1'); replaceStore(emptyStore()); toast('All data deleted.'); }) })),
    section('Student', h('div.form',
      field('Name', input(st.student?.name ?? '', (v) => set((s) => { s.student = { ...(s.student ?? {}), name: v }; }))),
      field('Current grade level', select(st.student?.gradeLevel ?? 9, [9, 10, 11, 12], (v) => set((s) => { s.student = { ...(s.student ?? { name: '' }), gradeLevel: Number(v) }; }))))),
    section('Grades & GPA', h('div.form',
      field('Default target %', input(st.settings.defaultTarget, (v) => set((s) => { s.settings.defaultTarget = v ?? 90; }), { type: 'number', inputmode: 'decimal' })),
      field('Decimal places for percentages', select(st.settings.decimals ?? 2, [2, 3, 4], (v) => set((s) => { s.settings.decimals = Number(v); }))),
      field('Grade points', select(st.settings.gradePoints ? 'pm' : 'std', [['std', 'A/B/C = 4/3/2 (no +/−)'], ['pm', 'Plus/minus (A− 3.7 …)']], (v) => set((s) => { s.settings.gradePoints = v === 'pm' ? { ...PLUS_MINUS_POINTS } : null; }))),
      field('School honors/AP bonus', input(st.settings.schoolBonus, (v) => set((s) => { s.settings.schoolBonus = v ?? 1; }), { type: 'number', inputmode: 'decimal', step: 0.5 })),
      field('Repeated courses (school GPA)', select(st.settings.replacementPolicy, [['none', 'Count both'], ['latest', 'Latest replaces'], ['highest', 'Highest replaces'], ['uc', 'UC rule (D/F only)']], (v) => set((s) => { s.settings.replacementPolicy = v; }))))),
    section('Graduation requirements (credits)', h('div.form',
      st.requirements.graduation.map((r, i) => h('div.slider-row', h('span', r.label), input(r.credits, (v) => set((s) => { s.requirements.graduation[i].credits = v ?? 0; }), { type: 'number', inputmode: 'decimal', class: 'w-num' }))),
      h('div.slider-row', h('span', 'Total'), input(st.requirements.totalCredits, (v) => set((s) => { s.requirements.totalCredits = v; }), { type: 'number', inputmode: 'decimal', class: 'w-num' })),
      h('p.small.muted', st.requirements.note))),
    section('Privacy', h('div.pad.small',
      h('p', 'Everything is stored only in this web app’s local storage on this iPhone. Nothing is sent to any server, analytics service or AI service. The page itself is static files on GitHub Pages; your grades never touch it.'),
      h('p.muted', `Storage used: ${num(bytes / 1024, 0)} KB.`))));
}
