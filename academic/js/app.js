// Academic Intelligence — iPhone web app entry point (hash router + tab bar).
import { h, setDecimals } from './ui/dom.js';
import { app, setRender, requestPersistence } from './state.js';
import { overviewView } from './ui/overview.js';
import { gradesView, courseView, assignmentsView } from './ui/grades.js';
import { simulateView } from './ui/simulate.js';
import { projectView } from './ui/project.js';
import { gpaView } from './ui/gpa.js';
import { catalogView } from './ui/catalog.js';
import { scheduleView, planView } from './ui/planning.js';
import { moreView, settingsView } from './ui/settings.js';
import { autoSync } from './sync.js';

const TABS = [
  ['overview', 'Overview', '#/', 'M3 13h4v8H3zM10 8h4v13h-4zM17 3h4v18h-4z'],
  ['grades', 'Grades', '#/grades', 'M5 3h11l3 3v15H5zM8 9h8M8 13h8M8 17h5'],
  ['simulate', 'What-If', '#/simulate', 'M4 7h10M18 7h2M4 17h4M12 17h8M14 4v6M8 14v6'],
  ['project', 'Insights', '#/project', 'M3 20l6-7 4 4 8-10M15 7h6v6'],
  ['more', 'More', '#/more', 'M5 12h.01M12 12h.01M19 12h.01'],
];

const ROUTES = [
  [/^$/, 'overview', () => overviewView()],
  [/^grades$/, 'grades', () => gradesView()],
  [/^course\/(.+)$/, 'grades', (m) => courseView(decodeURIComponent(m[1]))],
  [/^simulate$/, 'simulate', () => simulateView()],
  [/^project$/, 'project', () => projectView()],
  [/^more$/, 'more', () => moreView()],
  [/^assignments$/, 'more', () => assignmentsView()],
  [/^gpa$/, 'more', () => gpaView()],
  [/^catalog$/, 'more', () => catalogView()],
  [/^schedule$/, 'more', () => scheduleView()],
  [/^plan$/, 'more', () => planView()],
  [/^settings$/, 'more', () => settingsView()],
];

const main = document.getElementById('main');
const tabbar = document.getElementById('tabbar');
const scrollMemory = new Map();
let lastPath = null;

function icon(d) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', d);
  svg.append(p);
  return svg;
}

function render() {
  const path = location.hash.replace(/^#\/?/, '');
  setDecimals(app.store.settings?.decimals ?? 2);
  const [re, tab, view] = ROUTES.find(([r]) => r.test(path)) ?? ROUTES[0];
  const same = path === lastPath;
  if (!same && lastPath != null) scrollMemory.set(lastPath, window.scrollY);
  const y = same ? window.scrollY : scrollMemory.get(path) ?? 0;
  let content;
  try { content = view(path.match(re)); }
  catch (e) { console.error(e); content = h('div.page', h('header.large', h('h1', 'Something went wrong')), h('p.pad', String(e.message ?? e)), h('p.pad.small.muted', 'Your data is safe. Try Data & Settings → Export, then reload.')); }
  main.replaceChildren(content);
  tabbar.replaceChildren(...TABS.map(([id, label, href, d]) => h(`a.tab${id === tab ? '.on' : ''}`, { href, 'aria-current': id === tab ? 'page' : null }, icon(d), h('span', label))));
  document.body.classList.toggle('synthetic', !!app.store.meta?.synthetic);
  window.scrollTo(0, y);
  lastPath = path;
}

setRender(render);
window.addEventListener('hashchange', render);
render();
requestPersistence();
autoSync();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') autoSync(); });

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
