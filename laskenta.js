/*
 * Työajan laskenta täsmälleen kuten työaika-Excelin _PÄIVÄT-välilehti.
 * Käytetään äpissä (window.Laskenta) ja testeissä (require). Ei riippuvuuksia.
 *
 * entry   = { date:'YYYY-MM-DD', start:'HH:MM', end:'HH:MM', break:Number|null, project:String, deleted? }
 * lists   = { projects:[{name, laji}], holidays:['YYYY-MM-DD'], settings:{ dayHours, start, startBalance, travel, onlyPast, missingNegative } }
 */
(function (root) {
  var ABSENCE_ZERO = { Loma: 1, Sairas: 1, Liukumavapaa: 1, Matka: 1 };

  function minutes(t) {
    if (!t || !/^\d{1,2}:\d{2}$/.test(t)) return null;
    var p = t.split(':');
    return Number(p[0]) * 60 + Number(p[1]);
  }

  /** Jakson tunnit kuten KIRJAUKSET!H: (lähtö − tulo) − tauko, vähintään 0. */
  function hours(e) {
    var a = minutes(e.start), b = minutes(e.end);
    if (a === null || b === null) return 0;
    return Math.max(0, (b - a) / 60 - (Number(e['break']) || 0));
  }

  function iso(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function parse(s) { var p = s.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2], 12); }
  function addDays(s, n) { var d = parse(s); d.setDate(d.getDate() + n); return iso(d); }
  /** 1 = maanantai … 7 = sunnuntai (Excelin WEEKDAY(;2)) */
  function weekday(s) { var w = parse(s).getDay(); return w === 0 ? 7 : w; }
  function weekStart(s) { return addDays(s, 1 - weekday(s)); }
  function isoWeek(s) {
    var d = parse(s); d.setDate(d.getDate() + 4 - (d.getDay() || 7));
    var y = new Date(d.getFullYear(), 0, 1, 12);
    return Math.ceil(((d - y) / 86400000 + 1) / 7);
  }

  function lajiMap(lists) {
    var m = {};
    (lists.projects || []).forEach(function (p) { m[p.name] = p.laji || ''; });
    return m;
  }

  /** Kirjausten laji: Excel antaa tuntemattomalle projektille "?", tyhjälle lajille 0 – molemmat lasketaan työksi. */
  function lajiOf(map, project) { return Object.prototype.hasOwnProperty.call(map, project) ? map[project] : '?'; }

  function byDate(entries) {
    var out = {};
    (entries || []).forEach(function (e) {
      if (e.deleted || !e.date) return;
      (out[e.date] = out[e.date] || []).push(e);
    });
    return out;
  }

  /** Yhden päivän luvut (Excelin _PÄIVÄT-rivi). */
  function day(date, rows, lists, today, map) {
    var s = lists.settings || {};
    var paiva = Number(s.dayHours) || 7.5;
    var travel = s.travel || 'Aina';
    var holidays = lists._hol || (lists._hol = (lists.holidays || []).reduce(function (o, h) { o[typeof h === 'string' ? h : h.date] = true; return o; }, {}));
    map = map || lajiMap(lists);
    var wd = weekday(date);
    var pyha = !!holidays[date];
    var tyopaiva = wd <= 5 && !pyha;
    var G = 0, AC = 0, V = 0, U = 0, S = 0, T = 0, Q = 0, I = 0;
    (rows || []).forEach(function (e) {
      if (!(e.start || e.end || e.project)) return;
      G++;
      var h = hours(e), laji = lajiOf(map, e.project);
      if (!ABSENCE_ZERO[laji]) AC += h;
      if (laji === 'Matka') { V += h; U++; }
      if (laji === 'Loma') S++;
      if (laji === 'Sairas') T++;
      if (laji === 'Arkipyhä') Q++;
      if (laji === 'Liukumavapaa') I++;
    });
    var H = AC + ((travel === 'Aina' || (travel !== 'Ei koskaan' && !tyopaiva)) ? V : 0);
    var J = S + T + Q;
    var K = (!tyopaiva || J > 0) ? 0 : (travel === 'Aina' ? paiva : Math.max(0, paiva - V));
    var start = s.start || '2000-01-01';
    var M = date >= start &&
      (s.onlyPast === 'Ei' || date <= today || G > 0) &&
      (s.missingNegative === 'Kyllä' || G > 0 || !tyopaiva);
    var type = I > 0 ? 'Liukumavapaa' : S > 0 ? 'Loma' : T > 0 ? 'Sairas' : (U > 0 && AC === 0) ? 'Matkapäivä' :
      pyha ? 'Arkipyhä' : wd > 5 ? 'Viikonloppu' : G > 0 ? 'Työpäivä' : M ? 'Ei kirjausta' : '–';
    return {
      date: date, weekday: wd, holiday: pyha, workday: tyopaiva, count: G, hours: H, normal: K,
      counted: M, flex: M ? H - K : 0, type: type,
      missing: tyopaiva && G === 0 && date >= start && date <= today
    };
  }

  /**
   * Saldo päivän `until` lopussa (sisältää sen päivän), kuten KIRJAUKSET!J6.
   * Palauttaa myös päivät välillä from..to, jos ne annetaan.
   */
  function summary(entries, lists, today, opts) {
    opts = opts || {};
    var s = lists.settings || {};
    var map = lajiMap(lists);
    var rows = byDate(entries);
    var start = s.start || '2026-01-01';
    var until = opts.until || today;
    var saldo = Number(s.startBalance) || 0;
    var planned = saldo;
    var lastPlanned = opts.plannedUntil || until;
    var days = {};
    var keys = Object.keys(rows).sort();
    var end = keys.length && keys[keys.length - 1] > lastPlanned ? keys[keys.length - 1] : lastPlanned;
    if (opts.to && opts.to > end) end = opts.to;
    for (var d = start; d <= end; d = addDays(d, 1)) {
      var x = day(d, rows[d], lists, today, map);
      if (d <= until) saldo += x.flex;
      planned += x.flex;
      if (opts.from && d >= opts.from && d <= (opts.to || opts.from)) days[d] = x;
    }
    // ennen seurannan alkua olevat pyydetyt päivät (näytetään, ei lasketa)
    if (opts.from) for (var e = opts.from; e <= (opts.to || opts.from); e = addDays(e, 1)) if (!days[e]) days[e] = day(e, rows[e], lists, today, map);
    return { saldo: round(saldo), planned: round(planned), days: days };
  }

  function round(n) { return Math.round(n * 10000) / 10000; }

  var api = {
    hours: hours, minutes: minutes, day: day, summary: summary, byDate: byDate,
    iso: iso, parse: parse, addDays: addDays, weekday: weekday, weekStart: weekStart, isoWeek: isoWeek, lajiOf: lajiOf, lajiMap: lajiMap
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Laskenta = api;
})(this);
