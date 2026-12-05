/*
 * Academic Intelligence — Aeries capture script (read-only).
 *
 * Runs INSIDE the Aeries Student Portal page, in the session the student has
 * already signed into (password, Google, or any district method). It only
 * performs same-origin GET requests and reads the DOM — it never submits
 * forms, changes data, or sends anything anywhere except back to the caller
 * (the Mac app via WKWebView, or the clipboard when used as a bookmarklet).
 *
 * Aeries publishes no student-facing API. The endpoints below are what the
 * portal's own pages request; they are undocumented and differ between
 * districts and portal versions, so every strategy is optional and every
 * failure is reported as a warning instead of being papered over.
 */
(function (global) {
  'use strict';

  var VERSION = 1;

  function txt(el) { return (el && (el.innerText || el.textContent) || '').replace(/\s+/g, ' ').trim(); }
  function num(s) {
    if (s == null) return null;
    var m = String(s).replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
    return m ? Number(m[0]) : null;
  }
  function pick(obj, patterns) {
    var keys = Object.keys(obj || {});
    for (var p = 0; p < patterns.length; p++) {
      for (var k = 0; k < keys.length; k++) if (patterns[p].test(keys[k])) return obj[keys[k]];
    }
    return undefined;
  }
  /*
   * makeCapture(env) binds the capture to an environment: the real page in a
   * browser / WKWebView, or a cookie-carrying fetch + HTML parser on the sync
   * server. env = { location, fetch, DOMParser, document }.
   */
  function makeCapture(env) {
  var location = env.location, fetch = env.fetch, DOMParser = env.DOMParser, document = env.document;

  function portalBase() {
    var path = location.pathname;
    var i = path.toLowerCase().indexOf('/student/');
    if (i >= 0) return location.origin + path.slice(0, i + '/student/'.length);
    return location.origin + path.replace(/[^/]*$/, '');
  }
  async function getJSON(url) {
    var r = await fetch(url, { credentials: 'include', headers: { Accept: 'application/json' } });
    if (r.redirected && /login/i.test(r.url)) throw new Error('session-expired');
    var ct = r.headers.get('content-type') || '';
    if (!r.ok) throw new Error('HTTP ' + r.status);
    if (ct.indexOf('json') < 0) {
      var body = await r.text();
      if (/LoginParent|portalAccountUsername/i.test(body)) throw new Error('session-expired');
      throw new Error('not JSON');
    }
    return r.json();
  }
  async function getDoc(url) {
    var r = await fetch(url, { credentials: 'include' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var html = await r.text();
    if (/LoginParent|portalAccountUsername/i.test(html) && !/assignment/i.test(html)) throw new Error('session-expired');
    return new DOMParser().parseFromString(html, 'text/html');
  }

  /* ---------- generic table extraction ---------- */

  var COLS = {
    name: /^(assignment|description|assignment name|name)$/i,
    category: /^(category|type|assignment type)$/i,
    score: /^(score|points|pts|earned|points earned|mark)$/i,
    max: /^(max|possible|out of|max score|points possible|total|max points|number correct)$/i,
    pct: /^(percent|%|pct|perc)$/i,
    due: /^(due|due date|date due|date)$/i,
    assigned: /^(assigned|date assigned|date)$/i,
    status: /^(status|comment|comments|narrative|grading complete|complete|missing)$/i,
    weight: /^(perc of grade|percent of grade|weight|weighting|% of grade)$/i,
  };

  function headerMap(cells) {
    var map = {};
    cells.forEach(function (c, i) {
      var t = txt(c).replace(/[:*]/g, '').trim();
      Object.keys(COLS).forEach(function (k) { if (map[k] == null && COLS[k].test(t)) map[k] = i; });
    });
    return map;
  }

  function parseScoreCell(s) {
    var m = String(s || '').match(/(-?\d+(?:\.\d+)?)?\s*\/\s*(\d+(?:\.\d+)?)/);
    if (m) return { score: m[1] == null ? null : Number(m[1]), max: Number(m[2]) };
    return { score: num(s), max: null };
  }

  function extractTables(doc) {
    var out = { assignments: [], categories: [] };
    var tables = Array.prototype.slice.call(doc.querySelectorAll('table'));
    tables.forEach(function (t) {
      var rows = Array.prototype.slice.call(t.querySelectorAll('tr'));
      if (rows.length < 2) return;
      var hi = -1, map = null;
      for (var i = 0; i < Math.min(rows.length, 4); i++) {
        var m = headerMap(Array.prototype.slice.call(rows[i].children));
        if ((m.name != null && (m.score != null || m.pct != null)) || (m.category != null && m.weight != null)) { hi = i; map = m; break; }
      }
      if (!map) return;
      var isCategoryTable = map.weight != null && map.name == null;
      rows.slice(hi + 1).forEach(function (r) {
        var c = Array.prototype.slice.call(r.children);
        if (c.length < 2) return;
        var get = function (k) { return map[k] == null ? '' : txt(c[map[k]]); };
        if (isCategoryTable) {
          var name = get('category');
          if (!name || /^total/i.test(name)) return;
          out.categories.push({ name: name, weight: num(get('weight')) });
          return;
        }
        var nm = get('name');
        if (!nm) return;
        var rowText = txt(r);
        var sc = parseScoreCell(get('score'));
        var mx = num(get('max'));
        if (sc.max != null && mx == null) mx = sc.max;
        var status = (get('status') + ' ' + rowText).toLowerCase();
        out.assignments.push({
          name: nm,
          category: get('category') || null,
          score: /exempt|excused|\bex\b/.test(status) ? null : sc.score,
          maxScore: mx,
          percent: num(get('pct')),
          dueDate: get('due') || null,
          assignedDate: get('assigned') || null,
          missing: /missing/.test(status) || /\bmissing\b/i.test(r.className || ''),
          excused: /exempt|excused/.test(status),
          late: /\blate\b/.test(status),
          extraCredit: /extra credit/.test(status),
          comment: get('status') || null,
        });
      });
    });
    return out;
  }

  /* ---------- strategies ---------- */

  async function classSummary(base, warnings, diag) {
    try {
      var data = await getJSON(base + 'Widgets/ClassSummary/GetClassSummary?IsProfile=True');
      if (!Array.isArray(data)) throw new Error('unexpected shape');
      diag.classSummaryKeys = data[0] ? Object.keys(data[0]) : [];
      return data.map(function (d) {
        return {
          key: String(pick(d, [/^gradebooknumber$/i, /gradebook.?number/i, /^gn$/i]) || '') + '|' + String(pick(d, [/^termcode$/i, /^term$/i]) || ''),
          gradebook: pick(d, [/^gradebooknumber$/i, /gradebook.?number/i]),
          termCode: pick(d, [/^termcode$/i]),
          term: pick(d, [/termgrouping/i, /^termdescription$/i, /^term$/i]),
          name: pick(d, [/^coursename$/i, /course.?title/i, /^course$/i]) || 'Course',
          courseCode: String(pick(d, [/^coursenumber$/i, /course.?id/i]) || ''),
          teacher: pick(d, [/^teachername$/i, /teacher/i]),
          period: String(pick(d, [/^period$/i, /periodtitle/i]) || ''),
          room: String(pick(d, [/room/i]) || ''),
          percent: num(pick(d, [/^percent$/i, /percent/i, /^pct$/i])),
          mark: pick(d, [/^currentmark$/i, /^mark$/i, /lettergrade/i]) || null,
          missingCount: num(pick(d, [/missing/i])),
          lastUpdated: pick(d, [/lastupdated/i, /updated/i]) || null,
          assignments: [],
          categories: [],
        };
      });
    } catch (e) {
      if (e.message === 'session-expired') throw e;
      warnings.push('Class summary endpoint unavailable (' + e.message + '). Open the Gradebook page and run the capture there.');
      return null;
    }
  }

  async function gradebookDetails(base, course, warnings) {
    if (!course.gradebook) return false;
    var urls = [
      base + 'GradebookDetails.aspx?gn=' + encodeURIComponent(course.gradebook) + (course.termCode ? '&term=' + encodeURIComponent(course.termCode) : ''),
      base + 'GradebookDetails.aspx?GradebookNumber=' + encodeURIComponent(course.gradebook) + (course.termCode ? '&Term=' + encodeURIComponent(course.termCode) : ''),
    ];
    for (var i = 0; i < urls.length; i++) {
      try {
        var doc = await getDoc(urls[i]);
        var ex = extractTables(doc);
        if (ex.assignments.length) { course.assignments = ex.assignments; course.categories = ex.categories; return true; }
      } catch (e) { if (e.message === 'session-expired') throw e; }
    }
    warnings.push('No assignment table found for “' + course.name + '”. Open its gradebook details page and run the capture there.');
    return false;
  }

  function pageHeading(doc) {
    try { return pageHeadingInner(doc); } catch (e) { return ''; }
  }
  function pageHeadingInner(doc) {
    var sel = doc.querySelector('select[id*="Gradebook" i] option:checked, select[id*="gradebook" i] option:checked');
    if (sel) return txt(sel);
    var h = doc.querySelector('h1, h2, .CourseName, [id*="CourseName" i]');
    return h ? txt(h) : (document && document.title) || '';
  }

  async function capture() {
    if (/LoginParent|Login\.aspx/i.test(location.pathname)) throw new Error('Sign in to the Aeries portal first, then run the capture.');
    var base = portalBase();
    var warnings = [], diag = { portalBase: base, version: VERSION, strategies: [] };
    var courses = await classSummary(base, warnings, diag);
    if (courses) {
      diag.strategies.push('class-summary');
      for (var i = 0; i < courses.length; i++) {
        var ok = await gradebookDetails(base, courses[i], warnings);
        if (ok) diag.strategies.push('gradebook-details');
      }
    }
    // Current page: always also read it (works on any gradebook details page).
    var here = document ? extractTables(document) : { assignments: [], categories: [] };
    if (here.assignments.length) {
      diag.strategies.push('current-page');
      var heading = pageHeading(document);
      var target = (courses || []).find(function (c) { return heading && c.name && heading.toLowerCase().indexOf(String(c.name).toLowerCase()) >= 0; });
      if (target) { if (!target.assignments.length) { target.assignments = here.assignments; target.categories = here.categories; } }
      else {
        courses = courses || [];
        courses.push({ key: 'page|' + heading, name: heading, assignments: here.assignments, categories: here.categories, percent: null, mark: null });
      }
    }
    if (!courses || !courses.length) throw new Error('No grade data was found on this page. Open the Aeries Gradebook (class summary or a gradebook details page) and try again.');
    var student = null;
    try {
      var n = document.querySelector('[id*="StudentName" i], .student-name, #ctl00_lblStudentName');
      if (n) student = { name: txt(n) };
    } catch (e) { /* optional */ }
    courses.forEach(function (c) {
      (c.assignments || []).forEach(function (a) { a.key = (c.key || c.name) + '|' + a.name + '|' + (a.dueDate || ''); });
    });
    return {
      kind: 'academic-intelligence-capture', version: VERSION, capturedAt: new Date().toISOString(),
      baseURL: base, student: student, courses: courses, warnings: warnings, diagnostics: diag,
    };
  }

  return capture;
  }

  global.__AI_CAPTURE_FACTORY__ = makeCapture;
  global.__AI_CAPTURE__ = function () {
    return makeCapture({ location: global.location, fetch: global.fetch.bind(global), DOMParser: global.DOMParser, document: global.document })();
  };

  // Bookmarklet mode: run, then put the JSON on the clipboard (with a visible fallback).
  if (global.__AI_BOOKMARKLET__) {
    global.__AI_CAPTURE__().then(function (res) {
      var json = JSON.stringify(res);
      var box = document.createElement('div');
      box.style.cssText = 'position:fixed;inset:12px;z-index:2147483647;background:#fff;color:#111;border:1px solid #888;border-radius:10px;padding:14px;font:14px -apple-system,system-ui;display:flex;flex-direction:column;gap:8px;box-shadow:0 8px 30px rgba(0,0,0,.3)';
      var nA = res.courses.reduce(function (s, c) { return s + (c.assignments || []).length; }, 0);
      box.innerHTML = '<b>Academic Intelligence capture</b><div>' + res.courses.length + ' course(s), ' + nA + ' assignment(s).' + (res.warnings.length ? ' ' + res.warnings.length + ' warning(s).' : '') + '</div>';
      var ta = document.createElement('textarea');
      ta.value = json; ta.readOnly = true; ta.style.cssText = 'flex:1;font:11px ui-monospace,monospace';
      var btn = document.createElement('button');
      btn.textContent = 'Copy to clipboard'; btn.style.cssText = 'padding:10px;font-size:16px';
      var close = document.createElement('button');
      close.textContent = 'Close'; close.style.cssText = 'padding:8px';
      btn.onclick = function () {
        (navigator.clipboard ? navigator.clipboard.writeText(json) : Promise.reject()).then(function () { btn.textContent = 'Copied — open Academic Intelligence → Data → Paste capture'; })
          .catch(function () { ta.focus(); ta.select(); document.execCommand('copy'); btn.textContent = 'Copied (fallback)'; });
      };
      close.onclick = function () { box.remove(); };
      box.appendChild(ta); box.appendChild(btn); box.appendChild(close);
      document.body.appendChild(box);
    }).catch(function (e) { alert('Academic Intelligence: ' + (e.message === 'session-expired' ? 'Your Aeries session expired — sign in again.' : e.message)); });
  }
})(typeof window !== 'undefined' ? window : globalThis);
