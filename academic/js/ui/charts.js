// Dependency-free SVG charts with touch/mouse inspection.
import { h, s, SERIES, num } from './dom.js';

const W = 360, PAD = { l: 34, r: 10, t: 10, b: 22 };

function niceTicks(lo, hi, n = 4) {
  const span = hi - lo || 1;
  const step0 = span / n, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((x) => x >= step0) ?? step0;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Number(v.toFixed(6)));
  return out;
}

function tooltipHost(svg, height) {
  const tip = h('div.chart-tip');
  const wrap = h('div.chart', { style: { aspectRatio: `${W} / ${height}` } }, svg, tip);
  return { wrap, tip };
}

/**
 * series: [{ name, color?, dashed?, points: [{x, y, label?}] }]
 * opts: { height, xType: 'date'|'number'|'category', yFormat, band: [{x, lo, hi}], rules: [{y, label}], yDomain }
 */
export function lineChart(series, opts = {}) {
  const height = opts.height ?? 200;
  const all = series.flatMap((se) => se.points);
  if (!all.length) return h('div.chart-empty', opts.emptyText ?? 'No data yet');
  const xs = all.map((p) => p.x);
  const band = opts.band ?? [];
  const ys = [...all.map((p) => p.y), ...band.flatMap((b) => [b.lo, b.hi]), ...(opts.rules ?? []).map((r) => r.y)];
  let [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  if (x0 === x1) { x0 -= 1; x1 += 1; }
  let [y0, y1] = opts.yDomain ?? [Math.min(...ys), Math.max(...ys)];
  const padY = (y1 - y0) * 0.08 || 1;
  y0 -= padY; y1 += padY;
  const X = (x) => PAD.l + ((x - x0) / (x1 - x0)) * (W - PAD.l - PAD.r);
  const Y = (y) => PAD.t + (1 - (y - y0) / (y1 - y0)) * (height - PAD.t - PAD.b);
  const svg = s('svg', { viewBox: `0 0 ${W} ${height}`, class: 'chart-svg', role: 'img', 'aria-label': opts.label ?? 'chart' });
  for (const t of niceTicks(y0, y1)) {
    svg.append(s('line', { x1: PAD.l, x2: W - PAD.r, y1: Y(t), y2: Y(t), class: 'grid' }), s('text', { x: PAD.l - 4, y: Y(t) + 3, class: 'axis', 'text-anchor': 'end' }, opts.yFormat ? opts.yFormat(t) : num(t, 2)));
  }
  const fmtX = opts.xType === 'date' ? (v) => new Date(v).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : opts.xFormat ?? ((v) => num(v, 1));
  for (const t of opts.xType === 'date' ? [x0, (x0 + x1) / 2, x1] : niceTicks(x0, x1, 4)) svg.append(s('text', { x: X(t), y: height - 6, class: 'axis', 'text-anchor': 'middle' }, fmtX(t)));
  if (band.length > 1) {
    const d = band.map((b, i) => `${i ? 'L' : 'M'}${X(b.x)},${Y(b.hi)}`).join('') + band.slice().reverse().map((b) => `L${X(b.x)},${Y(b.lo)}`).join('') + 'Z';
    svg.append(s('path', { d, class: 'band' }));
  }
  for (const r of opts.rules ?? []) svg.append(s('line', { x1: PAD.l, x2: W - PAD.r, y1: Y(r.y), y2: Y(r.y), class: 'rule' }), s('text', { x: W - PAD.r, y: Y(r.y) - 3, class: 'axis', 'text-anchor': 'end' }, r.label));
  series.forEach((se, i) => {
    const pts = se.points.slice().sort((a, b) => a.x - b.x);
    const color = se.color ?? SERIES[i % SERIES.length];
    svg.append(s('path', { d: pts.map((p, k) => `${k ? 'L' : 'M'}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(''), stroke: color, class: `line${se.dashed ? ' dashed' : ''}` }));
    if (se.dots || pts.length < 12) for (const p of pts) svg.append(s('circle', { cx: X(p.x), cy: Y(p.y), r: 2.2, fill: color }));
  });
  const cursor = s('line', { class: 'cursor', y1: PAD.t, y2: height - PAD.b, visibility: 'hidden' });
  svg.append(cursor);
  const { wrap, tip } = tooltipHost(svg, height);
  const uniqX = [...new Set(xs)].sort((a, b) => a - b);
  const move = (ev) => {
    const r = svg.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    let best = uniqX[0];
    for (const x of uniqX) if (Math.abs(X(x) - px) < Math.abs(X(best) - px)) best = x;
    cursor.setAttribute('x1', X(best)); cursor.setAttribute('x2', X(best)); cursor.setAttribute('visibility', 'visible');
    const lines = series.map((se, i) => {
      const p = se.points.find((q) => q.x === best);
      return p ? h('div', h('i', { style: { background: se.color ?? SERIES[i % SERIES.length] } }), `${se.name}: ${opts.yFormat ? opts.yFormat(p.y) : num(p.y, 2)}${p.label ? ` · ${p.label}` : ''}`) : null;
    });
    tip.replaceChildren(h('b', fmtX(best)), ...lines);
    tip.style.left = `${Math.min(70, Math.max(0, (X(best) / W) * 100 - 15))}%`;
    tip.classList.add('show');
  };
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerdown', move);
  svg.addEventListener('pointerleave', () => { tip.classList.remove('show'); cursor.setAttribute('visibility', 'hidden'); });
  if (series.length > 1 || opts.legend) wrap.append(legend(series.map((se, i) => [se.name, se.color ?? SERIES[i % SERIES.length]])));
  return wrap;
}

export function legend(items) {
  return h('div.legend', items.map(([name, color]) => h('span', h('i', { style: { background: color } }), name)));
}

/** Horizontal bars, supports negative values (diverging from zero). rows: [{label, value, color?, note?}] */
export function bars(rows, { format = (v) => num(v, 2), max } = {}) {
  if (!rows.length) return h('div.chart-empty', 'No data');
  const m = max ?? Math.max(1e-9, ...rows.map((r) => Math.abs(r.value)));
  const neg = rows.some((r) => r.value < 0);
  return h('div.bars', rows.map((r) => {
    const w = (Math.abs(r.value) / m) * (neg ? 50 : 100);
    const left = neg ? (r.value < 0 ? 50 - w : 50) : 0;
    return h('div.bar-row', { title: r.note ?? '' },
      h('div.bar-label', r.label),
      h('div.bar-track', neg ? h('div.bar-zero') : null, h('div.bar-fill', { style: { left: `${left}%`, width: `${w}%`, background: r.color ?? (r.value < 0 ? 'var(--c-red)' : 'var(--c-blue)') } })),
      h('div.bar-value', format(r.value)));
  }));
}

/** Histogram with target + median markers. bins: [{x0,x1,share}] */
export function histogram(bins, { target, median, height = 150 } = {}) {
  if (!bins?.length) return h('div.chart-empty', 'No simulation');
  const x0 = bins[0].x0, x1 = bins[bins.length - 1].x1;
  const maxS = Math.max(...bins.map((b) => b.share)) || 1;
  const X = (x) => PAD.l + ((x - x0) / (x1 - x0)) * (W - PAD.l - PAD.r);
  const Y = (v) => PAD.t + (1 - v / maxS) * (height - PAD.t - PAD.b);
  const svg = s('svg', { viewBox: `0 0 ${W} ${height}`, class: 'chart-svg' });
  for (const t of niceTicks(0, maxS, 3)) svg.append(s('line', { x1: PAD.l, x2: W - PAD.r, y1: Y(t), y2: Y(t), class: 'grid' }), s('text', { x: PAD.l - 4, y: Y(t) + 3, class: 'axis', 'text-anchor': 'end' }, `${Math.round(t * 100)}%`));
  const { wrap, tip } = tooltipHost(svg, height);
  for (const b of bins) {
    const r = s('rect', { x: X(b.x0) + 0.5, width: Math.max(0.5, X(b.x1) - X(b.x0) - 1), y: Y(b.share), height: height - PAD.b - Y(b.share), class: target != null && b.x1 <= target ? 'bin below' : 'bin' });
    const show = () => { tip.replaceChildren(h('b', `${num(b.x0, 1)}–${num(b.x1, 1)}%`), h('div', `${(b.share * 100).toFixed(1)}% of simulations`)); tip.style.left = `${Math.min(70, (X(b.x0) / W) * 100)}%`; tip.classList.add('show'); };
    r.addEventListener('pointerenter', show); r.addEventListener('pointerdown', show);
    svg.append(r);
  }
  for (const t of niceTicks(x0, x1, 5)) svg.append(s('text', { x: X(t), y: height - 6, class: 'axis', 'text-anchor': 'middle' }, num(t, 1)));
  if (target != null && target >= x0 && target <= x1) svg.append(s('line', { x1: X(target), x2: X(target), y1: PAD.t, y2: height - PAD.b, class: 'rule' }), s('text', { x: X(target) + 3, y: PAD.t + 9, class: 'axis' }, 'target'));
  if (median != null) svg.append(s('line', { x1: X(median), x2: X(median), y1: PAD.t, y2: height - PAD.b, class: 'median' }));
  svg.addEventListener('pointerleave', () => tip.classList.remove('show'));
  return wrap;
}

/** Feasibility heat-map as an HTML grid. grid: [{focusPct, cells:[{othersPct, percent, letter}]}] */
export function heatmap(grid, target, { rowLabel = 'Row', colLabel = 'Col' } = {}) {
  const head = h('tr', h('th', `${rowLabel} ↓ / ${colLabel} →`), grid[0].cells.map((c) => h('th', c.othersPct)));
  const rows = grid.map((r) => h('tr', h('th', r.focusPct), r.cells.map((c) => {
    const ok = c.percent != null && c.percent >= target - 1e-9;
    const strength = ok ? Math.min(1, (c.percent - target + 3) / 6) : Math.min(1, (target - (c.percent ?? 0)) / 10);
    return h('td', { title: `${c.percent}%`, style: { background: `color-mix(in srgb, ${ok ? 'var(--c-green)' : 'var(--c-red)'} ${Math.round(12 + strength * 45)}%, transparent)` } }, c.letter ?? '');
  })));
  return h('div.heat-wrap', h('table.heat', h('thead', head), h('tbody', rows)));
}

/** Layered DAG for prerequisites. */
export function dagChart(graph) {
  if (!graph.nodes.length) return h('div.chart-empty', 'No courses to graph');
  const layers = new Map();
  for (const n of graph.nodes) { if (!layers.has(n.layer)) layers.set(n.layer, []); layers.get(n.layer).push(n); }
  const L = Math.max(...layers.keys()) + 1;
  const maxRows = Math.max(...[...layers.values()].map((v) => v.length));
  const colW = 128, rowH = 30, width = L * colW + 10, height = maxRows * rowH + 20;
  const pos = new Map();
  for (const [l, ns] of layers) ns.forEach((n, i) => pos.set(n.code, { x: 6 + l * colW, y: 10 + (i + 0.5) * (height - 20) / ns.length }));
  const svg = s('svg', { viewBox: `0 0 ${width} ${height}`, width, height, class: 'dag' });
  for (const e of graph.edges) {
    const a = pos.get(e.from), b = pos.get(e.to);
    if (!a || !b) continue;
    svg.append(s('path', { d: `M${a.x + 112},${a.y} C${a.x + 124},${a.y} ${b.x - 12},${b.y} ${b.x},${b.y}`, class: `edge${e.alternative ? ' alt' : ''}` }));
  }
  for (const n of graph.nodes) {
    const p = pos.get(n.code);
    const g = s('g', { class: `node ${n.status}` }, s('title', {}, `${n.code} · ${n.name} · ${n.status}`), s('rect', { x: p.x, y: p.y - 11, width: 112, height: 22, rx: 5 }), s('text', { x: p.x + 6, y: p.y + 4 }, n.name.length > 18 ? n.name.slice(0, 17) + '…' : n.name));
    svg.append(g);
  }
  return h('div.dag-wrap', svg, legend([['completed', 'var(--c-green)'], ['current', 'var(--c-blue)'], ['planned', 'var(--c-purple)'], ['not planned', 'var(--muted)']]));
}
