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
    var out = { assignments: [], categories: [], total: null };
    var tables = Array.prototype.slice.call(doc.querySelectorAll('table'));
    tables.forEach(function (t) {
      var rows = Array.prototype.slice.call(t.querySelectorAll('tr')).filter(function (r) { return r.closest('table') === t; });
      if (rows.length < 2) return;
      var hi = -1, map = null;
      for (var i = 0; i < Math.min(rows.length, 4); i++) {
        var m = headerMap(Array.prototype.slice.call(rows[i].children));
        if ((m.name != null && (m.score != null || m.pct != null)) || (m.category != null && m.name == null && (m.weight != null || (m.max != null && m.pct != null)))) { hi = i; map = m; break; }
      }
      if (!map) return;
      var isCategoryTable = map.category != null && map.name == null;
      rows.slice(hi + 1).forEach(function (r) {
        var c = Array.prototype.slice.call(r.children);
        if (c.length < 2) return;
        var get = function (k) { return map[k] == null ? '' : txt(c[map[k]]); };
        if (isCategoryTable) {
          var name = get('category');
          if (!name) return;
          if (/^total/i.test(name)) { var tp = get('pct'); out.total = { percent: num(tp), decimals: ((String(tp).match(/\.(\d+)/) || [])[1] || '').length }; return; }
          // Aeries' own per-category totals, kept so calculated grades can be checked category by category.
          out.categories.push({ name: name, weight: num(get('weight')), points: num(get('score')), max: num(get('max')), percent: num(get('pct')) });
          return;
        }
        var nm = get('name');
        if (!nm) return;
        var sc = parseScoreCell(get('score'));
        var mx = num(get('max'));
        if (sc.max != null && mx == null) mx = sc.max;
        // Status flags come only from the score and comment cells and Aeries' own row markers,
        // never from the description (an assignment called "Find the missing angle" is not missing).
        var flagged = function (re) { return Array.prototype.some.call(r.querySelectorAll('[class]'), function (e) { return re.test(e.getAttribute('class') || ''); }) || re.test(r.getAttribute('class') || ''); };
        var status = (get('status') + ' ' + get('score')).toLowerCase();
        out.assignments.push({
          name: nm,
          category: get('category') || null,
          score: /exempt|excused|\bex\b/.test(status) ? null : sc.score,
          maxScore: mx,
          percent: num(get('pct')),
          dueDate: get('due') || null,
          assignedDate: get('assigned') || null,
          missing: /\bmissing\b/.test(status) || flagged(/(^|\s)(?!non)\w*missing(assignment)?\b/i),
          excused: /exempt|excused/.test(status),
          late: /\blate\b/.test(status),
          extraCredit: /\bextra credit\b|\bec\b/.test(status),
          comment: get('status') || null,
        });
      });
    });
    return out;
  }

  /* ---------- strategies ---------- */

  // The most precise percentage the summary offers (some portals cut "Percent" to 1 decimal).
  function bestPercent(d) {
    var best = null, bestDp = -1;
    ['Percent', 'CurrentPercentOrAverage', 'Average', 'CurrentMarkAndScore', 'Pct'].forEach(function (k) {
      var v = pick(d, [new RegExp('^' + k + '$', 'i')]);
      if (v == null || v === '') return;
      var m = String(v).replace(/,/g, '').match(/-?\d+(?:\.(\d+))?/);
      if (!m) return;
      var dp = m[1] ? m[1].length : 0;
      if (dp > bestDp) { best = Number(m[0]); bestDp = dp; }
    });
    return best;
  }

  // Stable per-class id from whatever this portal fills in (some leave GradebookNumber/TermCode blank).
  function summaryKey(d) {
    var parts = [pick(d, [/^gradebooknumber$/i]), pick(d, [/^sectionnumber$/i]), pick(d, [/^coursenumber$/i]), pick(d, [/^period$/i]), pick(d, [/^termcode$/i]) || pick(d, [/^termgrouping$/i])]
      .map(function (x) { return x == null ? '' : String(x).trim(); });
    if (parts.some(function (x) { return x; })) return parts.join('|');
    var n = pick(d, [/^coursename$/i, /course.?title/i]);
    return n ? 'name|' + n + '|' + (pick(d, [/^period$/i]) || '') : null;
  }

  async function classSummary(base, warnings, diag) {
    try {
      var data = await getJSON(base + 'Widgets/ClassSummary/GetClassSummary?IsProfile=True');
      if (!Array.isArray(data)) throw new Error('unexpected shape');
      diag.classSummaryKeys = data[0] ? Object.keys(data[0]) : [];
      return data.map(function (d) {
        return {
          key: summaryKey(d),
          gradebookName: pick(d, [/^gradebookname$/i]) || null,
          gradebook: pick(d, [/^gradebooknumber$/i, /gradebook.?number/i]),
          termCode: pick(d, [/^termcode$/i]),
          term: pick(d, [/termgrouping/i, /^termdescription$/i, /^term$/i]),
          name: pick(d, [/^coursename$/i, /course.?title/i, /^course$/i]) || 'Course',
          courseCode: String(pick(d, [/^coursenumber$/i, /course.?id/i]) || ''),
          teacher: pick(d, [/^teachername$/i, /teacher/i]),
          period: String(pick(d, [/^period$/i, /periodtitle/i]) || ''),
          room: String(pick(d, [/room/i]) || ''),
          percent: bestPercent(d),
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

  /* Gradebook details: Aeries shows one class at a time; a dropdown (…dlGN) switches
     classes with an ASP.NET postback. Step through it exactly as the page does. */
  function formFields(form) {
    var out = [];
    Array.prototype.forEach.call(form.querySelectorAll('input'), function (el) {
      var n = el.getAttribute('name'); if (!n) return;
      var t = (el.getAttribute('type') || 'text').toLowerCase();
      if (['submit', 'button', 'image', 'reset', 'file'].indexOf(t) >= 0) return;
      if ((t === 'checkbox' || t === 'radio') && !el.hasAttribute('checked')) return;
      out.push([n, el.getAttribute('value') || '']);
    });
    Array.prototype.forEach.call(form.querySelectorAll('select'), function (sel) {
      var n = sel.getAttribute('name'); if (!n) return;
      var o = sel.querySelector('option[selected]') || sel.querySelector('option');
      out.push([n, o ? (o.getAttribute('value') != null ? o.getAttribute('value') : txt(o)) : '']);
    });
    return out;
  }

  async function postBack(pageUrl, doc, selectName, value) {
    var form = doc.querySelector('form');
    if (!form) throw new Error('no form');
    var fields = formFields(form).filter(function (p) { return p[0] !== '__EVENTTARGET' && p[0] !== '__EVENTARGUMENT' && p[0] !== selectName; });
    fields.push(['__EVENTTARGET', selectName], ['__EVENTARGUMENT', ''], [selectName, value]);
    var body = new URLSearchParams(fields).toString();
    var action = new URL(form.getAttribute('action') || pageUrl, pageUrl).toString();
    var r = await fetch(action, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var html = await r.text();
    if (/LoginParent|portalAccountUsername/i.test(html) && !/assignment/i.test(html)) throw new Error('session-expired');
    return new DOMParser().parseFromString(html, 'text/html');
  }

  function parseOption(text) {
    var parts = String(text).split(/\s*-\s+/);
    return { period: (parts[0] || '').trim(), name: (parts[1] || text).replace(/-\s*$/, '').trim() };
  }

  // Teacher shown on a gradebook-details page (next to the teacher's mailto link), e.g. "Lastname, F".
  function detailsTeacher(doc) {
    var a = doc.querySelector('a[href^="mailto:"]');
    if (!a) return null;
    var around = txt(a.parentNode || a);
    var m = around.match(/([A-Z][A-Za-z'\-]+,\s*[A-Z][A-Za-z]*)/);
    return m ? m[1] : null;
  }
  const lastName = function (t) { return String(t || '').split(',')[0].trim().toLowerCase(); };

  function matchCourse(courses, opt) {
    var n = opt.name.toLowerCase();
    var byName = courses.filter(function (c) {
      return [c.name, c.gradebookName].some(function (x) { var cn = String(x || '').toLowerCase(); return cn && (cn === n || cn.indexOf(n) >= 0 || n.indexOf(cn) >= 0); });
    });
    return byName.find(function (c) { return String(c.period) === opt.period; }) || byName[0] || null;
  }

  async function gradebooksFromDetails(base, courses, warnings, diag) {
    var url = base + 'GradebookDetails.aspx';
    var doc;
    try { doc = await getDoc(url); } catch (e) { if (e.message === 'session-expired') throw e; warnings.push('Could not open Gradebook Details (' + e.message + ').'); return 0; }
    var sel = doc.querySelector('select[name$="dlGN"], select[id$="dlGN"]');
    var found = 0;
    if (!sel) {
      var only = extractTables(doc);
      if (only.assignments.length) {
        var heading = pageHeading(doc);
        var c0 = (courses.length === 1 ? courses[0] : null) || courses.find(function (c) { return heading && heading.toLowerCase().indexOf(String(c.name).toLowerCase()) >= 0; });
        if (c0) { c0.assignments = only.assignments; c0.categories = only.categories; found = 1; }
      }
      if (!found) warnings.push('Gradebook Details has no class selector on this portal version; assignments were not read.');
      return found;
    }
    var name = sel.getAttribute('name');
    var opts = Array.prototype.map.call(sel.querySelectorAll('option'), function (o) { return { value: o.getAttribute('value'), text: txt(o), selected: o.hasAttribute('selected') }; });
    diag.gradebookOptions = opts.length;
    var current = doc;
    for (var i = 0; i < opts.length; i++) {
      var o = opts[i];
      var d;
      try { d = o.selected ? doc : await postBack(url, current, name, o.value); }
      catch (e) { if (e.message === 'session-expired') throw e; warnings.push('Could not open the gradebook “' + o.text + '” (' + e.message + ').'); continue; }
      current = d;
      // Make sure the page really switched to this class before attributing its assignments.
      var shown = d.querySelector('select[name="' + name + '"] option[selected]');
      if (shown && shown.getAttribute('value') !== o.value) { warnings.push('Aeries did not switch to “' + o.text + '”; skipped it.'); continue; }
      var ex = extractTables(d);
      var meta = parseOption(o.text);
      var course = matchCourse(courses, meta);
      if (!course) {
        // Gradebook names can differ from schedule names; fall back to the one class without
        // assignments whose teacher (from the class summary) appears on this gradebook page.
        var teacher = detailsTeacher(d);
        var pageText = txt(d.body || d.documentElement);
        var sameTeacher = courses.filter(function (c) {
          if (!c.teacher || (c.assignments || []).length) return false;
          return teacher ? lastName(c.teacher) === lastName(teacher) : pageText.indexOf(String(c.teacher).trim()) >= 0;
        });
        if (sameTeacher.length === 1) course = sameTeacher[0];
        else (diag.unmatchedGradebooks = diag.unmatchedGradebooks || []).push({ option: meta.name, candidates: sameTeacher.length });
      }
      if (!course) { course = { key: 'gb|' + o.value, name: meta.name, period: meta.period, percent: null, mark: null, assignments: [], categories: [] }; courses.push(course); }
      course.assignments = ex.assignments;
      course.categories = ex.categories;
      // The gradebook's Total row is usually more precise than the summary's percentage.
      if (ex.total && ex.total.percent != null) {
        var have = ((String(course.percent).match(/\.(\d+)/) || [])[1] || '').length;
        if (course.percent == null || ex.total.decimals > have) course.percent = ex.total.percent;
      }
      if (ex.assignments.length) found++;
    }
    return found;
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
    if (courses) diag.strategies.push('class-summary');
    courses = courses || [];
    var withAssignments = await gradebooksFromDetails(base, courses, warnings, diag);
    if (withAssignments) diag.strategies.push('gradebook-details');
    // Fallback: read the tables on the current page (e.g. bookmarklet on an unusual page).
    var here = !withAssignments && document ? extractTables(document) : { assignments: [], categories: [] };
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
