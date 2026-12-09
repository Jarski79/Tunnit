/* Tunnit – kirjausnäkymä. */
(function () {
  var T = window.Tunnit, Store = T.Store, Queue = T.Queue, Auth = T.Auth, L = window.Laskenta;
  var $ = function (id) { return document.getElementById(id); };
  var WD = ['Su', 'Ma', 'Ti', 'Ke', 'To', 'Pe', 'La'];
  var WD_LONG = ['Sunnuntai', 'Maanantai', 'Tiistai', 'Keskiviikko', 'Torstai', 'Perjantai', 'Lauantai'];
  var ACCENTS = ['#D49A5C', '#7FA7C7', '#D8B98A', '#7DD3A0'];
  var BREAKS = [0, 0.5, 0.75, 1];
  var TILES = 5;
  var ABSENCE = { Loma: 1, Sairas: 1, Liukumavapaa: 1, 'Arkipyhä': 1 };
  var MARK = { Loma: 'L', Sairas: 'S', Liukumavapaa: 'V', 'Arkipyhä': 'P', 'Matkapäivä': 'M' };
  var FUTURE_DAYS = 400;

  var S = {
    me: null, lists: null, entries: [], loadedAt: 0, week: null, needAuth: false,
    form: { date: today(), project: '', start: '', end: '', brk: 0.5, custom: false, note: '' }
  };

  // ------------------------------------------------------------------ apufunktiot
  function today() { return L.iso(new Date()); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  var nf1 = new Intl.NumberFormat('fi-FI', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  var nf2 = new Intl.NumberFormat('fi-FI', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  var nfx = new Intl.NumberFormat('fi-FI', { maximumFractionDigits: 2 });
  function h2(n) { return nf2.format(Math.round(Number(n) * 100) / 100); }
  function h1(n) { return nf1.format(Math.round(Number(n) * 10) / 10); }
  function signed(n, one) { var r = one ? h1(n) : h2(n); return (n > 0.004 ? '+' : n < -0.004 ? '−' : '±') + r.replace('-', '').replace('−', ''); }
  function dayLabel(s) {
    if (s === today()) return 'Tänään';
    if (s === L.addDays(today(), -1)) return 'Eilen';
    if (s === L.addDays(today(), 1)) return 'Huomenna';
    var d = L.parse(s);
    return WD[d.getDay()] + ' ' + d.getDate() + '.' + (d.getMonth() + 1) + '.' + (d.getFullYear() !== new Date().getFullYear() ? d.getFullYear() : '');
  }
  function shortDate(s) { var d = L.parse(s); return d.getDate() + '.' + (d.getMonth() + 1) + '.'; }
  function minDate() { return (S.lists && S.lists.settings && S.lists.settings.start) || '2026-01-01'; }
  function maxDate() { return L.addDays(today(), FUTURE_DAYS); }
  function settings() { return (S.lists && S.lists.settings) || {}; }
  function dayHours() { return Number(settings().dayHours) || 7.5; }
  function vibrate(ms) { try { if (navigator.vibrate) navigator.vibrate(ms); } catch (e) { /* ei tukea */ } }
  function parseBreak(v) {
    if (v === null || v === undefined || v === '') return 0;
    var n = Number(String(v).replace(',', '.').replace(/\s|h/g, ''));
    return isFinite(n) ? n : NaN;
  }
  function validTime(t) { return /^([01]\d|2[0-3]):[0-5]\d$/.test(t || ''); }
  function mins(t) { var p = t.split(':'); return Number(p[0]) * 60 + Number(p[1]); }

  function project(name) { return (S.lists ? S.lists.projects : []).find(function (p) { return p.name === name; }) || null; }
  function lajiOf(name) { var p = project(name); return p ? (p.laji || '') : '?'; }
  function isTimed(name) { return !ABSENCE[lajiOf(name)]; }
  function projectIcon(name) {
    var laji = lajiOf(name), n = String(name || '').toLowerCase();
    if (laji === 'Matka') return 'plane';
    if (laji === 'Loma') return 'sun';
    if (laji === 'Sairas') return /lapsi/.test(n) ? 'baby' : 'heart';
    if (laji === 'Liukumavapaa') return 'hourglass';
    if (laji === 'Arkipyhä') return 'star';
    if (/toimisto/.test(n)) return 'briefcase';
    if (/etä/.test(n)) return 'home';
    if (/koulutus|kurssi/.test(n)) return 'book';
    if (/hallinto|palaveri/.test(n)) return 'users';
    if (/kehitys/.test(n)) return 'tool';
    return 'ship';
  }

  var toastTimer = null;
  function toast(text, bad) {
    var t = $('toast');
    t.textContent = text; t.className = 'toast' + (bad ? ' bad' : ''); t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, bad ? 5000 : 2600);
  }

  // ------------------------------------------------------------------ kirjaukset: palvelimen tila + jonossa odottavat
  function norm(e) {
    return { id: e.id, date: e.date, start: e.start || '', end: e.end || '', 'break': e['break'] === null || e['break'] === undefined || e['break'] === '' ? null : Number(e['break']),
      project: e.project, note: e.note || '', created: e.created || '' };
  }
  function effective() {
    var list = S.entries.map(norm);
    Queue.items.forEach(function (q) {
      if (q.action === 'add') list.push(Object.assign(norm(q.entry), { pending: true, qid: q.qid, error: q.error }));
      else if (q.action === 'update') {
        var i = list.findIndex(function (x) { return x.id === q.entry.id; });
        if (i >= 0) list[i] = Object.assign(norm(q.entry), { created: list[i].created, pending: true, error: q.error, uqid: q.qid });
      } else if (q.action === 'delete') list = list.filter(function (x) { return x.id !== q.id; });
    });
    return list;
  }
  function entriesOn(date, list) {
    return (list || effective()).filter(function (e) { return e.date === date; })
      .sort(function (a, b) { return (a.start || '99').localeCompare(b.start || '99') || a.project.localeCompare(b.project); });
  }
  function calcLists() {
    return { projects: S.lists.projects, holidays: S.lists.holidays, settings: S.lists.settings };
  }

  // ------------------------------------------------------------------ tiedot palvelimelta
  function apply(data) {
    if (!data || !data.ok) return;
    if (data.me) S.me = data.me;
    if (data.lists) S.lists = data.lists;
    if (data.entries) S.entries = data.entries.slice();
    if (data.entry) {
      var i = S.entries.findIndex(function (x) { return x.id === data.entry.id; });
      if (i >= 0) S.entries[i] = data.entry; else S.entries.push(data.entry);
    }
    if (data.deleted && data.id) S.entries = S.entries.filter(function (x) { return x.id !== data.id; });
    if (data.entries) S.loadedAt = Date.now();
    Store.set('cache', { me: S.me, lists: S.lists, entries: S.entries, at: S.loadedAt });
    if (!S.form.project && !S.form.start) defaults();
    renderAll();
  }

  function load() {
    return T.request('init').then(function (data) {
      if (data.ok) apply(data);
      return flush();
    }, handleTransportError);
  }

  function flush() {
    return Queue.flush(apply).then(function (r) {
      if (r === 'auth') needSignIn('Kirjaudu uudelleen, niin odottavat kirjaukset lähtevät.');
      if (r === 'forbidden') forbidden();
      renderAll();
    });
  }

  function handleTransportError(e) {
    if (e && e.kind === 'forbidden') return forbidden();
    if (e && e.kind === 'auth') return needSignIn();
    renderBanner();
  }

  // ------------------------------------------------------------------ näkymät
  function showApp() { $('signin').hidden = true; $('app').hidden = false; }
  function showSignIn(msg) {
    $('app').hidden = true; $('signin').hidden = false;
    $('signinMsg').textContent = msg || '';
    if (T.DEMO) { $('demoBtn').hidden = false; $('gsiButton').hidden = true; }
    else Auth.renderButton($('gsiButton'));
  }
  function needSignIn(msg) {
    if (!S.lists) return showSignIn(msg);
    S.needAuth = true;
    renderBanner();
  }
  function forbidden() {
    Auth.signOut();
    Store.del('cache');
    S.lists = null; S.entries = [];
    showSignIn('Tällä Google-tilillä ei ole oikeutta. Kirjaudu omalla tililläsi.');
  }

  // ------------------------------------------------------------------ oletusarvot lomakkeelle
  /** Uusin työjakso (kellonajoilla) toimii pohjana: telakalla päivät ovat usein samanlaisia. */
  function lastWork(list) {
    var timed = list.filter(function (e) { return e.start && e.end && isTimed(e.project); });
    timed.sort(function (a, b) { return b.date.localeCompare(a.date) || b.end.localeCompare(a.end); });
    return timed[0] || null;
  }
  function defaults() {
    if (!S.lists) return;
    var list = effective();
    var last = lastWork(list);
    var p = last && project(last.project);
    S.form.project = p && p.active !== false ? last.project : '';
    S.form.start = last ? last.start : '07:00';
    S.form.end = last ? (last.end === '24:00' ? '00:00' : last.end) : '15:30';
    var b = last && last['break'] !== null ? last['break'] : Number(settings().defaultBreak);
    S.form.brk = isFinite(b) ? b : 0.5;
    S.form.custom = BREAKS.indexOf(S.form.brk) < 0;
    followDay(list);
  }
  /** Jos päivälle on jo jakso, uusi alkaa siitä mihin edellinen päättyi. */
  function followDay(list) {
    var day = entriesOn(S.form.date, list).filter(function (e) { return e.end; });
    if (!day.length) return;
    var lastEnd = day.reduce(function (m, e) { return e.end > m ? e.end : m; }, '00:00');
    if (lastEnd === '24:00') return;
    S.form.start = lastEnd;
    if (S.form.end && S.form.end !== '00:00' && S.form.end <= lastEnd) S.form.end = '';
    S.form.brk = 0; S.form.custom = false;
  }

  // ------------------------------------------------------------------ laskettu esikatselu
  /** Lomakkeesta syntyvät kirjaukset (yövuoro jaetaan kahdelle päivälle) ja mahdollinen virhe. */
  function draft(list, editId) {
    var f = S.form, out = { parts: [], msg: '', hours: 0, overnight: false };
    if (!S.lists) { out.msg = 'Ladataan…'; return out; }
    if (f.date < minDate() || f.date > maxDate()) { out.msg = 'Päivä on sallitun välin ulkopuolella'; return out; }
    if (!f.project) { out.msg = 'Valitse projekti'; return out; }
    var note = $('note').value.trim();
    if (!isTimed(f.project)) {
      if (entriesOn(f.date, list).some(function (e) { return e.project === f.project && e.id !== editId; })) { out.msg = f.project + ' on jo kirjattu tälle päivälle'; return out; }
      out.parts = [{ date: f.date, start: '', end: '', 'break': null, project: f.project, note: note }];
      return out;
    }
    if (!validTime(f.start)) { out.msg = 'Kirjoita tuloaika'; return out; }
    if (!validTime(f.end)) { out.msg = 'Kirjoita lähtöaika'; return out; }
    var brk = f.custom ? parseBreak($('breakCustom').value) : f.brk;
    if (!(brk >= 0) || brk > 12) { out.msg = 'Tauko tunteina, esim. 0,5'; return out; }
    brk = Math.round(brk * 100) / 100;
    var end = f.end === '00:00' ? '24:00' : f.end;
    if (end === f.start) { out.msg = 'Tulo ja lähtö ovat samat'; return out; }
    if (mins(end) > mins(f.start)) {
      out.parts = [{ date: f.date, start: f.start, end: end, 'break': brk, project: f.project, note: note }];
    } else {
      // yli puolenyön: tauko pidemmälle osalle
      var a = 1440 - mins(f.start), b = mins(f.end);
      var next = L.addDays(f.date, 1);
      if (next > maxDate()) { out.msg = 'Päivä on sallitun välin ulkopuolella'; return out; }
      out.overnight = true;
      out.parts = [
        { date: f.date, start: f.start, end: '24:00', 'break': a >= b ? brk : 0, project: f.project, note: note },
        { date: next, start: '00:00', end: f.end, 'break': a >= b ? 0 : brk, project: f.project, note: note }
      ];
    }
    for (var i = 0; i < out.parts.length; i++) {
      var p = out.parts[i];
      if (p['break'] > (mins(p.end) - mins(p.start)) / 60) { out.msg = 'Tauko on pidempi kuin työjakso'; return out; }
      var clash = entriesOn(p.date, list).find(function (o) {
        return o.id !== editId && o.start && o.end && mins(o.start) < mins(p.end) && mins(p.start) < mins(o.end);
      });
      if (clash) { out.msg = 'Päällekkäin: ' + clash.start + '–' + clash.end + (out.overnight ? ' (' + shortDate(p.date) + ')' : ''); return out; }
      out.hours += L.hours(p);
    }
    return out;
  }

  // ------------------------------------------------------------------ piirto
  function renderAll() {
    renderHeader(); renderSaldo(); renderDate(); renderProjects(); renderAbsences(); renderTimes(); renderResult(); renderDayList(); renderBanner();
  }

  function renderHeader() {
    var d = new Date();
    $('today').textContent = WD_LONG[d.getDay()] + ' ' + d.getDate() + '.' + (d.getMonth() + 1) + '. · viikko ' + L.isoWeek(today());
    var name = S.me ? S.me.name : '';
    $('userName').textContent = name;
    $('userInitial').textContent = name ? name.charAt(0).toUpperCase() : '·';
    $('foot').textContent = T.DEMO ? 'Demotila · esimerkkidata, ei yhteyttä taulukkoon' :
      (S.loadedAt ? 'Päivitetty ' + new Date(S.loadedAt).toLocaleTimeString('fi-FI', { hour: '2-digit', minute: '2-digit' }) : '');
  }

  function renderSaldo() {
    var el = $('saldoCard');
    if (!S.lists) { el.innerHTML = '<div class="skeleton"></div><div class="skeleton"></div>'; return; }
    var list = effective();
    var t = today();
    if (!S.week) S.week = L.weekStart(S.form.date || t);
    var weekEnd = L.addDays(S.week, 6);
    var sum = L.summary(list, calcLists(), t, { from: S.week, to: weekEnd });
    var st = settings(), max = Number(st.max), min = Number(st.min);
    var saldo = sum.saldo;
    var cls = isFinite(max) && saldo > max ? ' over' : isFinite(min) && saldo < min ? ' under' : '';
    var wk = { hours: 0, normal: 0, flex: 0 };
    Object.keys(sum.days).forEach(function (k) { var x = sum.days[k]; wk.hours += x.hours; wk.normal += x.normal; wk.flex += x.flex; });
    var todayDay = L.day(t, entriesOn(t, list), calcLists(), t);
    var html = '<div class="saldo-head"><span class="muted small">Liukumasaldo tänään</span><span class="muted small num">≈ ' + h1(saldo / dayHours()) + ' työpäivää</span></div>' +
      '<div class="saldo-value num' + cls + '">' + signed(saldo, true) + '<small>h</small></div>';
    if (cls === ' over') html += '<div class="limit">Yli ylärajan (+' + h1(max) + ' h) ' + h1(saldo - max) + ' h</div>';
    if (cls === ' under') html += '<div class="limit">Alle alarajan (' + h1(min) + ' h)</div>';
    html += '<div class="flow"><span>Tänään <b class="num">' + h2(todayDay.hours) + ' h</b></span>' +
      '<span>Viikko <b class="num">' + h1(wk.hours) + ' / ' + h1(wk.normal) + ' h</b></span>' +
      '<span>Liukuma <b class="num">' + signed(wk.flex, true) + ' h</b></span></div>';
    if (Math.abs(sum.planned - saldo) > 0.004) html += '<div class="flow"><span>Suunnitellut vapaat mukana <b class="num">' + signed(sum.planned, true) + ' h</b></span></div>';
    var prevOk = L.addDays(S.week, -1) >= minDate();
    var nextOk = S.week <= maxDate();
    html += '<div class="week-nav"><button type="button" data-week="-7" aria-label="Edellinen viikko"' + (prevOk ? '' : ' disabled') + '>' + Icon('chevL') + '</button>' +
      '<div class="week-title">Viikko ' + L.isoWeek(S.week) + ' <span>· ' + shortDate(S.week) + '–' + shortDate(weekEnd) + '</span></div>' +
      '<button type="button" data-week="7" aria-label="Seuraava viikko"' + (nextOk ? '' : ' disabled') + '>' + Icon('chevR') + '</button></div><div class="week">';
    for (var i = 0; i < 7; i++) {
      var d = L.addDays(S.week, i), x = sum.days[d];
      var pct = Math.min(100, x.hours / 12 * 100);
      var miss = x.missing && d < t; // tänään ei vielä "puutu"
      var mark = MARK[x.type] || (x.holiday ? 'P' : miss ? '!' : '');
      var c = 'wd' + (x.weekday > 5 ? ' weekend' : '') + (x.holiday ? ' holiday' : '') + (d === t ? ' today' : '') + (miss ? ' missing' : '');
      html += '<button type="button" class="' + c + '" data-day="' + d + '" aria-pressed="' + (d === S.form.date) + '" aria-label="' + esc(WD_LONG[L.parse(d).getDay()] + ' ' + shortDate(d) + ', ' + h2(x.hours) + ' tuntia' + (x.type && x.type !== '–' ? ', ' + x.type : '')) + '">' +
        '<span class="d">' + WD[L.parse(d).getDay()] + ' ' + L.parse(d).getDate() + '</span>' +
        '<span class="bar-v"><i style="height:' + pct.toFixed(0) + '%"></i></span>' +
        '<span class="h">' + (x.hours > 0 ? h1(x.hours) : '') + '</span><span class="mark">' + mark + '</span></button>';
    }
    el.innerHTML = html + '</div>';
  }

  function missingDays(list) {
    var t = today(), from = L.addDays(t, -30), out = [];
    if (from < minDate()) from = minDate();
    var lists = calcLists(), by = L.byDate(list);
    for (var d = from; d < t; d = L.addDays(d, 1)) if (L.day(d, by[d], lists, t).missing) out.push(d);
    return out;
  }

  function renderDate() {
    var input = $('date');
    input.min = minDate(); input.max = maxDate();
    input.value = S.form.date;
    $('dateLabel').textContent = dayLabel(S.form.date);
    if (!S.lists) { $('dayInfo').textContent = ''; $('missingHint').innerHTML = ''; return; }
    var list = effective();
    var x = L.day(S.form.date, entriesOn(S.form.date, list), calcLists(), today());
    var info = x.holiday ? 'Arkipyhä' : x.weekday > 5 ? 'Viikonloppu – kaikki tunnit plussaa' : 'Normaali ' + h1(dayHours()) + ' h';
    if (x.count) info = 'Kirjattu ' + h2(x.hours) + ' h · liukuma ' + signed(x.flex) + ' h';
    $('dayInfo').textContent = info;
    var miss = missingDays(list);
    $('missingHint').innerHTML = miss.length ? '<button type="button" id="missBtn" data-miss="' + miss[0] + '">' + miss.length + (miss.length === 1 ? ' kirjaamaton arkipäivä' : ' kirjaamatonta arkipäivää') + '</button>' : '';
  }

  function usage(list) {
    var from = L.addDays(today(), -60), u = {};
    list.forEach(function (e) { if (e.date >= from) u[e.project] = (u[e.project] || 0) + 1; });
    return u;
  }

  function workProjects() {
    return (S.lists ? S.lists.projects : []).filter(function (p) { return p.active !== false && !ABSENCE[p.laji || '']; });
  }

  function renderProjects() {
    var el = $('projects');
    if (!S.lists) { el.innerHTML = new Array(6).join('<div class="tile skeleton"></div>'); return; }
    var u = usage(effective());
    var all = workProjects().map(function (p, i) { return { p: p, i: i }; });
    all.sort(function (a, b) { return (u[b.p.name] || 0) - (u[a.p.name] || 0) || a.i - b.i; });
    all = all.map(function (x) { return x.p; });
    var shown = all.slice(0, TILES);
    var sel = S.form.project;
    if (sel && isTimed(sel) && !shown.some(function (p) { return p.name === sel; })) {
      var sp = project(sel);
      if (sp) { if (shown.length >= TILES) shown[TILES - 1] = sp; else shown.push(sp); }
    }
    var rest = all.length - shown.length;
    el.innerHTML = shown.map(function (p) {
      return '<button type="button" class="tile" role="radio" aria-checked="' + (p.name === sel) + '" data-project="' + esc(p.name) + '" title="' + esc(p.name) + '">' +
        Icon(projectIcon(p.name)) + '<span>' + esc(p.name) + '</span></button>';
    }).join('') + '<button type="button" class="tile more" data-more="1">' + Icon('plus') + '<span>' + (rest > 0 ? rest + ' muuta / uusi' : 'Uusi projekti') + '</span></button>';
    $('projHint').textContent = sel ? '' : 'valitse yksi';
  }

  function renderAbsences() {
    var el = $('absences');
    var list = (S.lists ? S.lists.projects : []).filter(function (p) { return p.active !== false && ABSENCE[p.laji || '']; });
    el.innerHTML = list.map(function (p) {
      return '<button type="button" class="chip" role="radio" aria-checked="' + (p.name === S.form.project) + '" data-project="' + esc(p.name) + '">' + Icon(projectIcon(p.name)) + esc(p.name) + '</button>';
    }).join('');
  }

  function renderTimes() {
    var timed = !S.form.project || isTimed(S.form.project);
    $('timeBlock').hidden = !timed;
    if ($('start').value !== S.form.start) $('start').value = S.form.start;
    if ($('end').value !== S.form.end) $('end').value = S.form.end;
    $('breaks').innerHTML = BREAKS.map(function (b) {
      return '<button type="button" class="chip" role="radio" aria-checked="' + (!S.form.custom && S.form.brk === b) + '" data-break="' + b + '">' + (b === 0 ? 'Ei' : nfx.format(b) + ' h') + '</button>';
    }).join('') + '<button type="button" class="chip" role="radio" aria-checked="' + S.form.custom + '" data-break-custom="1">Muu</button>';
    var bc = $('breakCustom');
    bc.hidden = !S.form.custom;
    if (S.form.custom && document.activeElement !== bc && bc.value === '') bc.value = isFinite(S.form.brk) ? String(S.form.brk).replace('.', ',') : '';
  }

  function renderResult() {
    var el = $('result');
    var list = effective();
    var d = draft(list);
    var btn = $('save');
    if (!S.lists) { el.innerHTML = ''; btn.disabled = true; $('saveLabel').textContent = 'Ladataan…'; return; }
    var f = S.form;
    var html;
    if (f.project && !isTimed(f.project)) {
      var laji = lajiOf(f.project);
      var effect = laji === 'Liukumavapaa' ? 'Saldoon <b class="minus">−' + h2(dayHours()) + ' h</b><br>(jos ei työtunteja)' : 'Ei vaikuta saldoon';
      html = '<div class="result-big" style="font-size:34px">' + esc(f.project) + '</div><div class="result-side">' + (d.msg ? '<span class="hint">' + esc(d.msg) + '</span>' : effect) + '</div>';
    } else {
      var rows = entriesOn(f.date, list).concat(d.parts.filter(function (p) { return p.date === f.date; }));
      var x = L.day(f.date, rows, calcLists(), today());
      html = '<div class="result-big num">' + h2(d.hours) + '<small>h</small></div><div class="result-side">' +
        (d.msg ? '<span class="hint">' + esc(d.msg) + '</span>' :
          'Päivä yhteensä <b class="num">' + h2(x.hours) + ' h</b><br>Liukuma <b class="num ' + (x.flex >= 0 ? 'plus' : 'minus') + '">' + signed(x.flex) + ' h</b>' +
          (d.overnight ? '<br><span class="hint">Yli puolenyön → 2 kirjausta</span>' : '')) + '</div>';
    }
    el.innerHTML = html;
    if (btn.classList.contains('done')) return;
    btn.disabled = !!d.msg;
    $('saveLabel').textContent = d.msg ? d.msg : (isTimed(f.project) ? 'Tallenna ' + h2(d.hours) + ' h' : 'Tallenna ' + f.project.toLowerCase());
  }

  function renderDayList() {
    var el = $('dayList');
    $('dayListTitle').textContent = 'Kirjaukset · ' + dayLabel(S.form.date);
    if (!S.lists) { el.innerHTML = '<div class="skeleton"></div>'; return; }
    var rows = entriesOn(S.form.date);
    if (!rows.length) { el.innerHTML = '<div class="empty">Ei kirjauksia tälle päivälle.</div>'; return; }
    el.innerHTML = rows.map(function (r) {
      var sub = r.start ? r.start + '–' + (r.end === '24:00' ? '24:00' : r.end) + (r['break'] ? ' · tauko ' + h2(r['break']) + ' h' : '') : (ABSENCE[lajiOf(r.project)] ? 'Koko päivä' : 'Ei kellonaikoja');
      if (r.note) sub += ' · ' + r.note;
      var tag = r.error ? '<span class="tag">Vaatii korjausta</span>' : r.pending ? '<span class="tag">Odottaa lähetystä</span>' : '';
      var key = r.qid ? ' data-qid="' + esc(r.qid) + '"' : ' data-id="' + esc(r.id) + '"';
      return '<button type="button" class="row' + (r.pending ? ' pending' : '') + '"' + key + '>' +
        '<span class="row-icon">' + Icon(projectIcon(r.project)) + '</span>' +
        '<span class="row-main"><span class="row-title">' + esc(r.project) + '</span><span class="row-sub">' + esc(sub) + '</span>' + tag + '</span>' +
        '<span class="row-amount num">' + (r.start ? h2(L.hours(r)) : '') + '</span></button>';
    }).join('');
  }

  function renderBanner() {
    var el = $('banner');
    var failed = Queue.failed().length, waiting = Queue.waiting().length;
    var html = '', bad = false;
    if (failed) { bad = true; html = Icon('alert') + '<span>' + failed + (failed === 1 ? ' kirjaus vaatii' : ' kirjausta vaativat') + ' korjausta</span><button type="button" data-fix="1">Näytä</button>'; }
    else if (S.needAuth && waiting) html = Icon('alert') + '<span>' + waiting + ' odottaa – kirjaudu uudelleen</span><button type="button" data-relogin="1">Kirjaudu</button>';
    else if (S.needAuth) html = Icon('alert') + '<span>Kirjautuminen vanhentui</span><button type="button" data-relogin="1">Kirjaudu</button>';
    else if (waiting && Queue.busy) html = Icon('refresh') + '<span>Lähetetään ' + waiting + '…</span>';
    else if (waiting) html = Icon('cloudOff') + '<span>Ei yhteyttä · ' + waiting + (waiting === 1 ? ' kirjaus odottaa' : ' kirjausta odottaa') + ' lähetystä</span><button type="button" data-retry="1">Yritä</button>';
    el.hidden = !html;
    el.className = 'banner' + (bad ? ' bad' : '');
    el.innerHTML = html;
  }

  // ------------------------------------------------------------------ lomake
  function setDate(d) {
    if (!d || d < minDate() || d > maxDate()) { toast('Päivän pitää olla seurannan alun (' + dayLabel(minDate()) + ') ja ' + FUTURE_DAYS + ' päivän päähän väliltä.', true); return; }
    S.form.date = d;
    var ws = L.weekStart(d);
    if (ws !== S.week) S.week = ws;
    var list = effective();
    var last = lastWork(list);
    if (isTimed(S.form.project) && last) {
      S.form.start = last.start; S.form.end = last.end === '24:00' ? '00:00' : last.end;
      S.form.brk = last['break'] === null ? 0 : last['break']; S.form.custom = BREAKS.indexOf(S.form.brk) < 0;
      $('breakCustom').value = '';
    }
    followDay(list);
    renderAll();
  }

  function save() {
    var d = draft(effective());
    if (d.msg || !d.parts.length) return;
    var btn = $('save');
    d.parts.forEach(function (p) { Queue.push({ action: 'add', entry: Object.assign({ id: T.uuid() }, p) }); });
    celebrate(btn, d);
    btn.classList.add('done'); btn.disabled = true;
    $('saveLabel').textContent = navigator.onLine === false && !T.DEMO ? 'Tallennettu puhelimeen' : 'Tallennettu!';
    vibrate(25);
    $('note').value = ''; S.form.note = '';
    var lastPart = d.parts[d.parts.length - 1];
    setTimeout(function () {
      btn.classList.remove('done');
      // seuraava jakso samalle päivälle alkaa tästä; yövuoron jälkeen siirrytään seuraavaan päivään
      if (d.overnight) S.form.date = lastPart.date;
      followDay(effective());
      renderAll();
    }, 1000);
    renderAll();
    flush();
  }

  function celebrate(btn, d) {
    var r = btn.getBoundingClientRect();
    var x = r.left + r.width / 2, y = r.top + r.height / 2;
    var accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    var html = '<span class="ring" style="left:' + x + 'px;top:' + y + 'px"></span>';
    for (var i = 0; i < 14; i++) {
      var a = Math.PI * 2 * i / 14 + Math.random() * .3, dist = 70 + Math.random() * 60;
      html += '<span class="dot" style="left:' + x + 'px;top:' + y + 'px;background:' + (i % 2 ? '#7FA7C7' : accent) + ';--dx:' + (Math.cos(a) * dist).toFixed(0) + 'px;--dy:' + (Math.sin(a) * dist - 20).toFixed(0) + 'px"></span>';
    }
    html += '<span class="float" style="left:' + x + 'px;top:' + (r.top - 34) + 'px">' + (d.hours > 0 ? '+' + h2(d.hours) + ' h' : '✓') + '</span>';
    $('burst').innerHTML = html;
    setTimeout(function () { $('burst').innerHTML = ''; }, 1200);
  }

  // ------------------------------------------------------------------ alapaneeli
  function openSheet(html, onReady) {
    $('sheetBody').innerHTML = html;
    $('sheet').hidden = false; $('sheetBack').hidden = false;
    document.body.style.overflow = 'hidden';
    if (onReady) onReady($('sheetBody'));
  }
  function closeSheet() {
    $('sheet').hidden = true; $('sheetBack').hidden = true; $('sheetBody').innerHTML = '';
    document.body.style.overflow = '';
  }

  function allProjects() {
    var list = workProjects();
    var html = '<h2>Projektit</h2><div class="tiles">' + list.map(function (p) {
      return '<button type="button" class="tile" role="radio" aria-checked="' + (p.name === S.form.project) + '" data-pick="' + esc(p.name) + '">' + Icon(projectIcon(p.name)) + '<span>' + esc(p.name) + '</span></button>';
    }).join('') + '</div>' +
      '<div class="section-title">Puuttuuko projekti?</div><button type="button" class="btn-ghost" id="newProj" style="width:100%">+ Lisää uusi projekti</button>';
    openSheet(html, function (body) {
      body.addEventListener('click', function (e) {
        var t = e.target.closest('[data-pick]'); if (!t) return;
        pickProject(t.dataset.pick); closeSheet();
      });
      $('newProj').onclick = newProject;
    });
  }

  function newProject() {
    var html = '<h2>Uusi projekti</h2><div class="stack">' +
      '<label class="lbl">Nimi<input class="field" id="pName" maxlength="60" placeholder="esim. Telakka / Laivan nimi" autocomplete="off"></label>' +
      '<label class="lbl">Projektinumero (valinnainen)<input class="field" id="pCode" maxlength="20" autocomplete="off"></label>' +
      '<div class="lbl" style="font-size:13px;color:var(--muted)">Laji</div><div class="chips" id="pLaji">' +
      '<button type="button" class="chip" role="radio" aria-checked="true" data-laji="Työ">' + Icon('ship') + 'Työ</button>' +
      '<button type="button" class="chip" role="radio" aria-checked="false" data-laji="Matka">' + Icon('plane') + 'Matka</button></div>' +
      '<p class="muted small" style="margin:0">Projekti lisätään taulukkoon ja Excelin PROJEKTIT-välilehdelle seuraavassa päivityksessä. Vaatii verkkoyhteyden.</p>' +
      '<div class="actions"><button type="button" class="btn-ghost" id="pCancel">Peruuta</button><button type="button" class="btn-primary" id="pSave">Lisää</button></div></div>';
    openSheet(html, function () {
      var laji = 'Työ';
      $('pLaji').onclick = function (e) {
        var b = e.target.closest('[data-laji]'); if (!b) return;
        laji = b.dataset.laji;
        $('pLaji').querySelectorAll('[data-laji]').forEach(function (x) { x.setAttribute('aria-checked', String(x.dataset.laji === laji)); });
      };
      $('pCancel').onclick = closeSheet;
      $('pSave').onclick = function () {
        var name = $('pName').value.trim();
        if (name.length < 2) { toast('Kirjoita projektin nimi.', true); return; }
        $('pSave').disabled = true;
        T.request('addProject', { project: { name: name, code: $('pCode').value.trim(), laji: laji } }).then(function (data) {
          $('pSave').disabled = false;
          if (!data.ok) { toast((data.details && data.details[0]) || data.message, true); return; }
          apply(data);
          pickProject(data.project.name);
          closeSheet(); toast('Projekti lisätty.');
        }, function (e) {
          $('pSave').disabled = false;
          toast(e && e.kind === 'auth' ? 'Kirjaudu uudelleen ja yritä sitten.' : 'Ei yhteyttä. Projektin voi lisätä vain verkossa.', true);
        });
      };
      $('pName').focus();
    });
  }

  function pickProject(name) {
    var wasTimed = isTimed(S.form.project) || !S.form.project;
    S.form.project = S.form.project === name ? '' : name;
    if (S.form.project && isTimed(S.form.project) && !wasTimed && !S.form.start) defaults();
    renderProjects(); renderAbsences(); renderTimes(); renderResult();
  }

  function editForm(r) {
    var queued = !!r.qid;
    var projects = S.lists.projects.filter(function (p) { return p.active !== false || p.name === r.project; });
    if (!project(r.project)) projects = [{ name: r.project, laji: '?' }].concat(projects);
    var opt = projects.map(function (p) { return '<option value="' + esc(p.name) + '"' + (p.name === r.project ? ' selected' : '') + '>' + esc(p.name) + '</option>'; }).join('');
    var html = '<h2>Muokkaa kirjausta</h2><div class="stack">' +
      (r.error ? '<div class="banner bad">' + Icon('alert') + '<span>' + esc(r.error) + '</span></div>' : '') +
      '<label class="lbl">Päivä<input class="field" id="eDate" type="date" value="' + esc(r.date) + '" min="' + esc(minDate()) + '" max="' + esc(maxDate()) + '"></label>' +
      '<label class="lbl">Projekti<select class="field" id="eProj">' + opt + '</select></label>' +
      '<div class="pair" id="eTimes"><label class="lbl">Tulo<input class="field" id="eStart" type="time" value="' + esc(r.start) + '"></label>' +
      '<label class="lbl">Lähtö<input class="field" id="eEnd" type="time" value="' + esc(r.end === '24:00' ? '00:00' : r.end) + '"></label></div>' +
      '<label class="lbl" id="eBreakWrap">Tauko (h)<input class="field" id="eBreak" inputmode="decimal" maxlength="5" value="' + esc(r['break'] === null ? '' : String(r['break']).replace('.', ',')) + '"></label>' +
      '<label class="lbl">Huomio<input class="field" id="eNote" maxlength="200" value="' + esc(r.note || '') + '"></label>' +
      '<div class="actions"><button type="button" class="btn-danger" id="eDel">' + (queued ? 'Hylkää' : 'Poista') + '</button><button type="button" class="btn-primary" id="eSave">Tallenna</button></div>' +
      '<button type="button" class="btn-ghost" id="eCancel">Peruuta</button></div>';
    openSheet(html, function () {
      var sync = function () { var t = isTimed($('eProj').value); $('eTimes').hidden = !t; $('eBreakWrap').hidden = !t; };
      sync();
      $('eProj').addEventListener('change', sync);
      $('eCancel').onclick = closeSheet;
      $('eSave').onclick = function () {
        var proj = $('eProj').value, timed = isTimed(proj);
        var e = { id: r.id, date: $('eDate').value, project: proj, note: $('eNote').value.trim(), start: '', end: '', 'break': null };
        if (!e.date || e.date < minDate() || e.date > maxDate()) { toast('Tarkista päivä.', true); return; }
        if (timed) {
          e.start = $('eStart').value; e.end = $('eEnd').value === '00:00' ? '24:00' : $('eEnd').value;
          if (!validTime(e.start) || !(validTime(e.end) || e.end === '24:00')) { toast('Tarkista kellonajat.', true); return; }
          if (mins(e.end) <= mins(e.start)) { toast('Lähtö ennen tuloa. Yövuoro kirjataan kahdelle päivälle.', true); return; }
          var b = parseBreak($('eBreak').value);
          if (!(b >= 0) || b > (mins(e.end) - mins(e.start)) / 60) { toast('Tarkista tauko.', true); return; }
          e['break'] = Math.round(b * 100) / 100;
          var clash = entriesOn(e.date).find(function (o) { return o.id !== r.id && o.start && o.end && mins(o.start) < mins(e.end) && mins(e.start) < mins(o.end); });
          if (clash) { toast('Päällekkäin jakson ' + clash.start + '–' + clash.end + ' kanssa.', true); return; }
        }
        if (queued) Queue.patch(r.qid, { entry: e, error: null });
        else {
          var up = Queue.items.find(function (i) { return i.action === 'update' && i.entry.id === r.id; });
          if (up) Queue.patch(up.qid, { entry: e, error: null }); else Queue.push({ action: 'update', entry: e });
        }
        closeSheet(); renderAll(); toast('Muutos tallennettu.'); flush();
      };
      $('eDel').onclick = function () {
        if (queued) { Queue.drop(r.qid); closeSheet(); renderAll(); toast('Kirjaus hylätty.'); return; }
        $('sheetBody').innerHTML = '<h2>Poistetaanko kirjaus?</h2><p class="muted">' + esc(r.project + ' · ' + dayLabel(r.date) + (r.start ? ' · ' + r.start + '–' + r.end : '')) +
          '</p><p class="muted small">Kirjaus merkitään poistetuksi. Se säilyy taulukon muutoslokissa, ja seuraava päivitys tyhjentää sen Excelistä.</p>' +
          '<div class="actions"><button type="button" class="btn-ghost" id="dNo">Peruuta</button><button type="button" class="btn-danger" id="dYes">Poista</button></div>';
        $('dNo').onclick = closeSheet;
        $('dYes').onclick = function () {
          Queue.items.filter(function (i) { return i.action === 'update' && i.entry.id === r.id; }).forEach(function (i) { Queue.drop(i.qid); });
          Queue.push({ action: 'delete', id: r.id }); closeSheet(); renderAll(); toast('Kirjaus poistettu.'); flush();
        };
      };
    });
  }

  function openEdit(id, qid) {
    var list = effective();
    var r = list.find(function (x) { return qid ? x.qid === qid : x.id === id && !x.qid; });
    if (r) editForm(r);
  }

  function showFailed() {
    var f = Queue.failed()[0];
    if (!f) return;
    if (f.action === 'delete') { Queue.drop(f.qid); renderAll(); return; }
    editForm(Object.assign(norm(f.entry), { qid: f.action === 'add' ? f.qid : null, error: f.error }));
    if (f.action === 'update') Queue.drop(f.qid);
  }

  function yearStats() {
    var y = today().slice(0, 4), list = effective().filter(function (e) { return e.date.slice(0, 4) === y; });
    var lists = calcLists(), by = L.byDate(list), t = today();
    var s = { hours: 0, loma: 0, sairas: 0, lv: 0, travel: 0 };
    Object.keys(by).forEach(function (d) {
      var x = L.day(d, by[d], lists, t);
      if (d <= t) s.hours += x.hours;
      if (x.type === 'Loma' && x.workday) s.loma++;
      if (x.type === 'Sairas' && x.workday && d <= t) s.sairas++;
      if (x.type === 'Liukumavapaa' && x.workday) s.lv++;
      if (x.type === 'Matkapäivä' && d <= t) s.travel++;
    });
    return s;
  }

  function userMenu() {
    var accent = Store.get('accent', ACCENTS[0]);
    var st = S.lists ? yearStats() : null;
    var html = '<h2>' + esc(S.me ? S.me.name : 'Asetukset') + '</h2>' +
      (st ? '<div class="stats">' +
        '<div class="stat"><b class="num">' + h1(st.hours) + ' h</b><span>tehty ' + today().slice(0, 4) + '</span></div>' +
        '<div class="stat"><b class="num">' + st.loma + ' / ' + (Number(settings().holidayDays) || 30) + '</b><span>lomapäivää (suunnitellut mukana)</span></div>' +
        '<div class="stat"><b class="num">' + st.lv + '</b><span>liukumavapaapäivää</span></div>' +
        '<div class="stat"><b class="num">' + st.sairas + '</b><span>sairauspäivää</span></div></div>' : '') +
      '<button type="button" class="menu-item" id="mRefresh">' + Icon('refresh') + 'Päivitä tiedot</button>' +
      '<div class="muted small" style="padding:14px 6px 0">Korostusväri</div><div class="swatches" role="radiogroup">' +
      ACCENTS.map(function (c) { return '<button type="button" class="swatch" role="radio" aria-label="' + c + '" aria-checked="' + (c === accent) + '" data-accent="' + c + '" style="background:' + c + '"></button>'; }).join('') + '</div>' +
      (T.DEMO ? '<button type="button" class="menu-item" id="mOffline">' + Icon('cloudOff') + 'Simuloi yhteyskatko: ' + (T.Demo.offline ? 'päällä' : 'pois') + '</button>' +
        '<button type="button" class="menu-item" id="mReset">' + Icon('trash') + 'Tyhjennä demon kirjaukset</button>' : '') +
      '<button type="button" class="menu-item" id="mOut">' + Icon('logout') + 'Kirjaudu ulos</button>';
    openSheet(html, function (body) {
      $('mRefresh').onclick = function () { closeSheet(); load().then(function () { toast('Tiedot päivitetty.'); }); };
      body.querySelectorAll('[data-accent]').forEach(function (b) { b.onclick = function () { setAccent(b.dataset.accent); userMenu(); }; });
      if (T.DEMO) {
        $('mOffline').onclick = function () { T.Demo.offline = !T.Demo.offline; closeSheet(); if (!T.Demo.offline) flush(); renderBanner(); toast(T.Demo.offline ? 'Yhteys katkaistu (demo).' : 'Yhteys palautettu (demo).'); };
        $('mReset').onclick = function () { T.Demo.reset(); Queue.items = []; Queue.save(); closeSheet(); S.form.project = ''; S.form.start = ''; load(); };
      }
      $('mOut').onclick = function () {
        if (Queue.items.length && !confirm('Puhelimessa on lähettämättömiä kirjauksia. Ne lähtevät, kun kirjaudut uudelleen. Kirjaudutaanko ulos?')) return;
        Auth.signOut(); Store.del('cache'); S.lists = null; S.me = null; S.entries = []; closeSheet(); showSignIn();
      };
    });
  }

  function setAccent(c) {
    if (ACCENTS.indexOf(c) < 0) c = ACCENTS[0];
    document.documentElement.style.setProperty('--accent', c);
    Store.set('accent', c);
  }

  // ------------------------------------------------------------------ tapahtumat
  function bind() {
    $('saldoCard').addEventListener('click', function (e) {
      var w = e.target.closest('[data-week]');
      if (w) { S.week = L.addDays(S.week, Number(w.dataset.week)); renderSaldo(); return; }
      var d = e.target.closest('[data-day]');
      if (d) setDate(d.dataset.day);
    });
    $('missingHint').addEventListener('click', function (e) { var b = e.target.closest('[data-miss]'); if (b) setDate(b.dataset.miss); });
    $('date').addEventListener('change', function () { setDate($('date').value); });
    $('projects').addEventListener('click', function (e) {
      var t = e.target.closest('button'); if (!t) return;
      if (t.dataset.more) return allProjects();
      pickProject(t.dataset.project);
    });
    $('absences').addEventListener('click', function (e) { var t = e.target.closest('[data-project]'); if (t) pickProject(t.dataset.project); });
    ['start', 'end'].forEach(function (k) {
      $(k).addEventListener('input', function () { S.form[k] = $(k).value; renderResult(); });
      $(k).addEventListener('change', function () { S.form[k] = $(k).value; renderResult(); });
    });
    $('breaks').addEventListener('click', function (e) {
      var t = e.target.closest('button'); if (!t) return;
      if (t.dataset.breakCustom) { S.form.custom = true; renderTimes(); $('breakCustom').focus(); }
      else { S.form.custom = false; S.form.brk = Number(t.dataset['break']); $('breakCustom').value = ''; renderTimes(); }
      renderResult();
    });
    $('breakCustom').addEventListener('input', function () {
      var v = $('breakCustom').value.replace(/\./g, ',').replace(/[^\d,]/g, '');
      if (v !== $('breakCustom').value) $('breakCustom').value = v;
      S.form.brk = parseBreak(v); renderResult();
    });
    $('note').addEventListener('input', function () { S.form.note = $('note').value; });
    $('save').addEventListener('click', save);
    $('dayList').addEventListener('click', function (e) {
      var t = e.target.closest('.row'); if (!t) return;
      openEdit(t.dataset.id, t.dataset.qid);
    });
    $('banner').addEventListener('click', function (e) {
      if (e.target.closest('[data-fix]')) showFailed();
      if (e.target.closest('[data-retry]')) flush();
      if (e.target.closest('[data-relogin]')) Auth.refresh().then(function () { S.needAuth = false; flush(); }, function () { showSignIn('Kirjaudu, niin odottavat kirjaukset lähtevät.'); });
    });
    $('userBtn').addEventListener('click', userMenu);
    $('sheetBack').addEventListener('click', closeSheet);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('sheet').hidden) closeSheet(); });
    $('demoBtn').addEventListener('click', function () { Store.set('demoSigned', true); showApp(); load(); });
    Queue.on(function () { renderBanner(); });
    window.addEventListener('online', function () { flush(); });
    window.addEventListener('offline', renderBanner);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible' || $('app').hidden) return;
      renderHeader();
      if (Date.now() - S.loadedAt > 60000) load(); else flush();
    });
  }

  // ------------------------------------------------------------------ käynnistys
  function start() {
    setAccent(Store.get('accent', ACCENTS[0]));
    bind();
    var cache = Store.get('cache', null);
    if (cache && cache.lists) {
      S.me = cache.me; S.lists = cache.lists; S.entries = cache.entries || []; S.loadedAt = cache.at || 0;
      defaults();
    }
    S.week = L.weekStart(S.form.date);
    renderAll();
    Auth.start(function () {
      // uusi Google-tunniste (nappi tai hiljainen uusinta)
      S.needAuth = false;
      showApp(); load();
    }).then(function () {
      if (T.DEMO) {
        if (Store.get('demoSigned', false)) { showApp(); load(); } else showSignIn();
        return;
      }
      if (Auth.valid()) { showApp(); load(); return; }
      if (cache && cache.lists) {
        showApp();
        Auth.refresh().then(function () { /* onToken lataa */ }, function () { S.needAuth = true; renderBanner(); });
        return;
      }
      showSignIn();
      Auth.refresh().catch(function () { /* nappi jää näkyviin */ });
    });
    // paikallisessa esikatselussa välimuisti vain ?sw-parametrilla, jotta muutokset näkyvät heti
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || /[?&]sw\b/.test(location.search))) {
      var hadController = !!navigator.serviceWorker.controller, reloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', function () {
        if (!hadController || reloading || Queue.busy) return;
        reloading = true;
        location.reload();
      });
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(function (reg) {
        document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') reg.update().catch(function () { }); });
      }).catch(function () { /* toimii verkossa ilmankin */ });
    }
  }

  start();
})();
