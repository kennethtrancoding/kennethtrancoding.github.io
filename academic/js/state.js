// App state + local persistence. Academic data lives only in this browser's
// localStorage (the home-screen web app has its own isolated storage on iOS).
import { emptyStore, migrate, mergeCourses } from './engine/store.js';
import { normalizeCapture } from './engine/importers.js';
import { computeGrade } from './engine/grade.js';

const KEY = 'ai.store.v1';
let renderFn = () => {};

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? migrate(JSON.parse(raw)) : emptyStore();
  } catch (e) {
    console.error(e);
    return emptyStore();
  }
}

export const app = {
  store: load(),
  ui: { courseId: null, scenarioId: null, redo: {}, tabs: {}, projection: null, schedule: null },
  riskCache: new Map(),
};
app.ui.courseId = app.store.courses[0]?.id ?? null;

export function setRender(fn) { renderFn = fn; }
export function render() { renderFn(); }

let saveTimer = null;
export function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(KEY, JSON.stringify(app.store)); }
    catch (e) { alert(`Could not save: ${e.message}. Export your data and free space.`); }
  }, 150);
}

export function mutate(fn, { rerender = true } = {}) {
  fn(app.store);
  app.riskCache.clear();
  save();
  if (rerender) render();
}

export function replaceStore(s) {
  app.store = migrate(s);
  app.ui.courseId = app.store.courses[0]?.id ?? null;
  app.ui.scenarioId = null;
  app.ui.projection = null;
  app.riskCache.clear();
  save();
  render();
}

export function navigate(hash) { location.hash = hash; }

export function course(id = app.ui.courseId) {
  return app.store.courses.find((c) => c.id === id) ?? app.store.courses[0] ?? null;
}

export function target(c) {
  return app.store.settings.targets?.[c.id] ?? app.store.settings.defaultTarget ?? 90;
}

export function gradeOf(c) { return computeGrade(c); }

/** Import an Aeries capture (from the bookmarklet or the Mac app). */
export function ingestCapture(json) {
  const n = normalizeCapture(json);
  let changes = [];
  mutate((s) => {
    if (s.meta.synthetic) Object.assign(s, emptyStore());
    if (n.student && !s.student) s.student = n.student;
    changes = mergeCourses(s, n.courses, { source: 'aeries' });
    s.portal.lastSync = new Date().toISOString();
    s.portal.source = 'aeries-capture';
    if (n.baseURL) s.portal.baseURL = n.baseURL;
  });
  if (!app.ui.courseId) app.ui.courseId = app.store.courses[0]?.id ?? null;
  return { courses: n.courses.length, changes: changes.length, warnings: n.warnings };
}

export function requestPersistence() {
  navigator.storage?.persist?.().catch(() => {});
}
