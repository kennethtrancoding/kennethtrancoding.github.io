// Numeric + general helpers shared by every engine module.
// Grades are computed in IEEE doubles; every rounding step first normalises the
// value to 12 significant digits so representation error (89.45 * 10 = 894.4999…)
// can never flip a half-up rounding decision.

export const EPS = 1e-9;

export function norm(x) {
  return Number(Number(x).toPrecision(12));
}

export function roundMode(x, mode = 'round', decimals = 2) {
  if (x == null || !Number.isFinite(x)) return x;
  if (mode === 'none') return norm(x);
  const f = 10 ** decimals;
  const v = norm(x * f);
  let r;
  if (mode === 'floor') r = Math.floor(v);
  else if (mode === 'ceil') r = Math.ceil(v);
  else r = Math.sign(v) * Math.round(Math.abs(v)); // half away from zero
  return norm(r / f);
}

export const round2 = (x) => roundMode(x, 'round', 2);

export function clamp(x, lo, hi) {
  return Math.min(hi, Math.max(lo, x));
}

export function sum(xs, f = (x) => x) {
  let s = 0;
  for (const x of xs) s += f(x);
  return s;
}

export function uid(prefix = 'id') {
  const r = (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`);
  return `${prefix}_${r.replace(/-/g, '').slice(0, 12)}`;
}

export function clone(x) {
  return x == null ? x : JSON.parse(JSON.stringify(x));
}

export function byDate(a, b) {
  return String(a.date ?? '').localeCompare(String(b.date ?? ''));
}

export function fmtPct(x, d = 2) {
  if (x == null || !Number.isFinite(x)) return '—';
  return `${roundMode(x, 'round', d).toFixed(d)}%`;
}

export function fmtNum(x, d = 2) {
  if (x == null || !Number.isFinite(x)) return '—';
  const r = roundMode(x, 'round', d);
  return Number.isInteger(r) ? String(r) : r.toFixed(d).replace(/0+$/, '').replace(/\.$/, '');
}

export function signed(x, d = 2, suffix = '') {
  if (x == null || !Number.isFinite(x)) return '—';
  const r = roundMode(x, 'round', d);
  return `${r > 0 ? '+' : r < 0 ? '−' : '±'}${Math.abs(r).toFixed(d)}${suffix}`;
}

export function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
