// Tiny DOM toolkit: h() element builder, sheets, toasts, formatting.
import { roundMode } from '../engine/util.js';

export function h(tag, attrs, ...children) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { children.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className += (el.className ? ' ' : '') + v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && k !== 'list' && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false || c === true) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export const svgNS = 'http://www.w3.org/2000/svg';
export function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(svgNS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  for (const c of children.flat()) if (c != null) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

// Display precision for percentages (Data & Settings → Decimal places). Grades are shown the way
// Aeries shows them: truncated, not rounded, so 101.6875 displays as 101.68 — never higher than the real value.
let DEC = 2;
export function setDecimals(n) { DEC = Math.min(4, Math.max(1, Number(n) || 2)); }
export const decimals = () => DEC;
export const pct = (x, d = DEC) => (x == null || !Number.isFinite(x) ? '—' : `${roundMode(x, 'floor', d).toFixed(d)}%`);
/** fraction (0–1) → percent, keeping null as null instead of turning it into 0 */
export const p100 = (x) => (x == null || !Number.isFinite(x) ? null : x * 100);
export const num = (x, d = 2) => {
  if (x == null || !Number.isFinite(x)) return '—';
  const r = roundMode(x, 'round', d);
  return Number.isInteger(r) ? String(r) : String(r);
};
export const signed = (x, d = 2) => {
  if (x == null || !Number.isFinite(x)) return '—';
  const r = roundMode(x, 'round', d);
  return `${r > 0 ? '+' : r < 0 ? '−' : '±'}${Math.abs(r).toFixed(d)}`;
};

export function gradeColor(p) {
  if (p == null) return 'var(--muted)';
  if (p >= 90) return 'var(--c-green)';
  if (p >= 80) return 'var(--c-blue)';
  if (p >= 70) return 'var(--c-amber)';
  return 'var(--c-red)';
}

export const SERIES = ['#4073AD', '#33856B', '#BF8C33', '#8C61A6', '#B84D47', '#598C99', '#8E8E93'];

export function letterBadge(letter, p) {
  return h('span.badge', { style: { color: gradeColor(p), background: `color-mix(in srgb, ${gradeColor(p)} 14%, transparent)` } }, letter ?? '—');
}

export function pill(text, kind = '') {
  return h(`span.pill${kind ? '.' + kind : ''}`, text);
}

export function section(title, ...body) {
  return h('section.group', title ? h('h3.group-title', title) : null, h('div.card', ...body));
}

export function row(label, value, opts = {}) {
  return h(`div.row${opts.onClick ? '.tappable' : ''}`, { onclick: opts.onClick },
    h('div.row-main', h('div.row-label', label), opts.sub ? h('div.row-sub', opts.sub) : null),
    value != null ? h('div.row-value', value) : null,
    opts.onClick ? h('span.chev', '›') : null);
}

export function field(label, input, hint) {
  return h('label.field', h('span.field-label', label), input, hint ? h('span.field-hint', hint) : null);
}

export function input(value, onChange, attrs = {}) {
  const el = h('input', { value: value ?? '', ...attrs });
  el.addEventListener('change', () => onChange(attrs.type === 'number' ? (el.value === '' ? null : Number(el.value)) : el.value));
  return el;
}

export function select(value, options, onChange, attrs = {}) {
  const el = h('select', attrs, options.map((o) => {
    const [v, label] = Array.isArray(o) ? o : [o, o];
    return h('option', { value: v, selected: String(v) === String(value) }, label);
  }));
  el.addEventListener('change', () => onChange(el.value));
  return el;
}

export function toggle(checked, onChange, label) {
  const el = h('input', { type: 'checkbox', checked: !!checked, class: 'switch' });
  el.addEventListener('change', () => onChange(el.checked));
  return label ? h('label.toggle-row', h('span', label), el) : el;
}

export function segmented(value, options, onChange) {
  return h('div.segmented', options.map(([v, label]) => h(`button${v === value ? '.on' : ''}`, { type: 'button', onclick: () => onChange(v) }, label)));
}

export function button(label, onClick, kind = '') {
  return h(`button.btn${kind ? '.' + kind : ''}`, { type: 'button', onclick: onClick }, label);
}

export function empty(title, text, ...actions) {
  return h('div.empty', h('div.empty-title', title), h('p', text), h('div.btn-row', actions));
}

/* ---------- sheets (bottom modal) ---------- */
let sheetStack = [];
export function openSheet(title, build, { onClose } = {}) {
  const close = () => { overlay.classList.remove('open'); setTimeout(() => overlay.remove(), 220); sheetStack = sheetStack.filter((x) => x !== overlay); onClose?.(); };
  const body = h('div.sheet-body');
  const overlay = h('div.sheet-overlay', { onclick: (e) => { if (e.target === overlay) close(); } },
    h('div.sheet', { role: 'dialog', 'aria-label': title },
      h('div.sheet-head', h('div.grabber'), h('div.sheet-title', title), h('button.sheet-close', { type: 'button', onclick: close, 'aria-label': 'Close' }, 'Done')),
      body));
  const refresh = () => body.replaceChildren(build({ close, refresh }));
  refresh();
  document.body.append(overlay);
  sheetStack.push(overlay);
  requestAnimationFrame(() => overlay.classList.add('open'));
  return { close, refresh };
}

export function toast(msg, ms = 3200) {
  const t = h('div.toast', msg);
  document.body.append(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, ms);
}

export function confirmSheet(title, message, actionLabel, onConfirm, danger = true) {
  openSheet(title, ({ close }) => h('div.pad',
    h('p', message),
    h('div.btn-row', button('Cancel', close), button(actionLabel, () => { close(); onConfirm(); }, danger ? 'danger' : 'primary'))));
}

export function download(filename, text, type = 'application/json') {
  const blob = new Blob([text], { type });
  const file = new File([blob], filename, { type });
  if (navigator.canShare?.({ files: [file] })) return navigator.share({ files: [file], title: filename }).catch(() => {});
  const a = h('a', { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a); a.click(); a.remove();
}

export function pickFile(accept) {
  return new Promise((resolve) => {
    const el = h('input', { type: 'file', accept, style: { display: 'none' } });
    el.addEventListener('change', async () => { const f = el.files?.[0]; el.remove(); resolve(f ? { name: f.name, text: await f.text() } : null); });
    document.body.append(el);
    el.click();
  });
}
