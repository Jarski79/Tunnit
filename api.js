/* Kirjautuminen, yhteys rajapintaan, offline-jono ja demotila. */
(function () {
  var CFG = window.TUNNIT_CONFIG || {};
  var DEMO = !CFG.apiUrl || /[?&]demo\b/.test(location.search);
  var P = 'tt:'; // localStorage-avainten etuliite (sama domain kuin Budjettiäpillä, eri avaimet)

  var Store = {
    get: function (k, d) { try { var v = localStorage.getItem(P + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(P + k, JSON.stringify(v)); } catch (e) { /* yksityinen tila */ } },
    del: function (k) { try { localStorage.removeItem(P + k); } catch (e) { /* ignore */ } }
  };

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16); crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  function err(kind, data) { var e = new Error(kind); e.kind = kind; e.data = data; return e; }

  // ------------------------------------------------------------------ Google-kirjautuminen (ID-tunniste, 1 h)
  var Auth = {
    token: null, exp: 0, ready: false, waiters: [], onToken: null,
    load: function () {
      var t = Store.get('token', null);
      if (t && t.exp - 60 > Date.now() / 1000) { this.token = t.t; this.exp = t.exp; }
    },
    valid: function () { return DEMO || (!!this.token && this.exp - 60 > Date.now() / 1000); },
    accept: function (credential) {
      try {
        var p = JSON.parse(atob(credential.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
        this.token = credential; this.exp = Number(p.exp) || 0;
        Store.set('token', { t: credential, exp: this.exp });
      } catch (e) { return; }
      var w = this.waiters; this.waiters = [];
      w.forEach(function (f) { f.ok(); });
      if (this.onToken) this.onToken();
    },
    clear: function () { this.token = null; this.exp = 0; Store.del('token'); },
    start: function (onToken) {
      this.onToken = onToken;
      this.load();
      if (DEMO) return Promise.resolve();
      var self = this;
      return new Promise(function (resolve) {
        var s = document.createElement('script');
        s.src = 'https://accounts.google.com/gsi/client';
        s.async = true;
        s.onload = function () {
          google.accounts.id.initialize({
            client_id: CFG.clientId,
            callback: function (r) { self.accept(r.credential); },
            auto_select: true, cancel_on_tap_outside: false, itp_support: true, use_fedcm_for_prompt: true
          });
          self.ready = true;
          resolve();
        };
        s.onerror = function () { resolve(); };
        document.head.appendChild(s);
      });
    },
    renderButton: function (el) {
      if (DEMO || !this.ready) return;
      el.innerHTML = '';
      google.accounts.id.renderButton(el, { theme: 'filled_black', size: 'large', shape: 'pill', text: 'signin_with', locale: 'fi', width: 280 });
    },
    /** Hiljainen uusinta: onnistuu kun Google antaa uuden tunnisteen, epäonnistuu jos käyttäjän pitää painaa nappia. */
    refresh: function () {
      if (DEMO) return Promise.resolve();
      var self = this;
      if (!self.ready) return Promise.reject(err('auth'));
      return new Promise(function (ok, fail) {
        self.waiters.push({ ok: ok, fail: fail });
        google.accounts.id.prompt(function (n) {
          if (n.isNotDisplayed && n.isNotDisplayed() || n.isSkippedMoment && n.isSkippedMoment()) {
            var w = self.waiters; self.waiters = [];
            w.forEach(function (f) { f.fail(err('auth')); });
          }
        });
        setTimeout(function () {
          var i = self.waiters.findIndex(function (f) { return f.ok === ok; });
          if (i >= 0) { self.waiters.splice(i, 1); fail(err('auth')); }
        }, 15000);
      });
    },
    signOut: function () {
      this.clear();
      if (!DEMO && this.ready) google.accounts.id.disableAutoSelect();
    }
  };

  // ------------------------------------------------------------------ yhteys
  function post(action, payload) {
    if (DEMO) return Demo.handle(action, payload);
    if (navigator.onLine === false) return Promise.reject(err('offline'));
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 20000);
    var body = JSON.stringify(Object.assign({ action: action, token: Auth.token }, payload || {}));
    // text/plain pitää pyynnön "yksinkertaisena": Apps Script ei osaa vastata CORS-esikyselyyn.
    return fetch(CFG.apiUrl, {
      method: 'POST', body: body, headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      redirect: 'follow', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: ctrl.signal
    }).then(function (res) {
      clearTimeout(timer);
      if (!res.ok) throw err('offline');
      return res.json();
    }, function () { clearTimeout(timer); throw err('offline'); }).then(function (data) {
      if (!data || typeof data !== 'object') throw err('offline');
      if (!data.ok && (data.code === 'auth' || data.code === 'expired')) throw err('auth', data);
      if (!data.ok && data.code === 'forbidden') throw err('forbidden', data);
      if (!data.ok && (data.code === 'server' || data.code === 'rate')) throw err('offline', data);
      return data;
    });
  }

  function request(action, payload) {
    var go = function () { return post(action, payload); };
    var first = Auth.valid() ? go() : Auth.refresh().then(go);
    return first.catch(function (e) {
      if (e.kind !== 'auth' || DEMO) throw e;
      Auth.clear();
      return Auth.refresh().then(go);
    });
  }

  // ------------------------------------------------------------------ offline-jono (kaikki kirjoitukset kulkevat tätä kautta)
  var Queue = {
    items: Store.get('queue', []),
    busy: false,
    listeners: [],
    save: function () { Store.set('queue', this.items); this.emit(); },
    emit: function () { var s = this; this.listeners.forEach(function (f) { f(s.items); }); },
    on: function (f) { this.listeners.push(f); },
    push: function (item) { item.qid = uuid(); item.at = Date.now(); this.items.push(item); this.save(); return item; },
    drop: function (qid) { this.items = this.items.filter(function (i) { return i.qid !== qid; }); this.save(); },
    patch: function (qid, fields) { this.items.forEach(function (i) { if (i.qid === qid) Object.assign(i, fields); }); this.save(); },
    waiting: function () { return this.items.filter(function (i) { return !i.error; }); },
    failed: function () { return this.items.filter(function (i) { return i.error; }); },
    /** Lähettää jonon järjestyksessä. Pysähtyy ensimmäiseen verkko- tai kirjautumisongelmaan; loput odottavat. */
    flush: function (onData) {
      var self = this;
      if (self.busy) return Promise.resolve('busy');
      self.busy = true; self.emit();
      var list = self.waiting().slice();
      var stop = null;
      var chain = Promise.resolve();
      list.forEach(function (item) {
        chain = chain.then(function () {
          if (stop) return;
          var payload = item.action === 'delete' ? { id: item.id } : { entry: item.entry };
          return request(item.action, payload).then(function (data) {
            if (data.ok || data.code === 'notfound' && item.action === 'delete') { self.drop(item.qid); if (data.ok) onData(data, item); }
            else self.patch(item.qid, { error: data.message + (data.details && data.details.length ? ' ' + data.details.join(' ') : '') });
          }, function (e) { stop = e.kind || 'offline'; });
        });
      });
      return chain.then(function () { self.busy = false; self.emit(); return stop || 'ok'; });
    }
  };

  // ------------------------------------------------------------------ demo (ei verkkoa, paikallinen esimerkkidata)
  var Demo = {
    offline: false,
    lists: {
      projects: [
        { name: 'Telakka / NB 1400', code: '1400', laji: 'Työ', active: true },
        { name: 'Telakka / Refit', code: '1081', laji: 'Työ', active: true },
        { name: 'Toimisto Tunnit -27', code: '', laji: 'Työ', active: true },
        { name: 'Etätyöt -27', code: '', laji: 'Työ', active: true },
        { name: 'Koulutus', code: '', laji: 'Työ', active: true },
        { name: 'Sisäinen – Hallinto', code: '', laji: 'Työ', active: true },
        { name: 'Vanha projekti', code: '', laji: 'Työ', active: false },
        { name: 'Matkapäivät', code: 'TRAVEL', laji: 'Matka', active: true },
        { name: 'Loma', code: '', laji: 'Loma', active: true },
        { name: 'Sairas', code: '', laji: 'Sairas', active: true },
        { name: 'Lapsi sairas', code: '', laji: 'Sairas', active: true },
        { name: 'Liukumavapaa', code: '', laji: 'Liukumavapaa', active: true },
        { name: 'Arkipyhä', code: 'PH', laji: 'Arkipyhä', active: true }
      ],
      holidays: ['2026-12-06', '2026-12-24', '2026-12-25', '2026-12-26', '2027-01-01', '2027-01-06'],
      settings: { dayHours: 7.5, defaultBreak: 0.5, start: '2026-01-01', startBalance: 0, travel: 'Aina', min: -40, max: 120, holidayDays: 30, onlyPast: 'Kyllä', missingNegative: 'Ei' }
    },
    data: function () {
      var d = Store.get('demo', null);
      if (d) return d;
      var L = window.Laskenta, t = L.iso(new Date()), entries = [];
      var add = function (date, s, e, b, p) { entries.push({ id: uuid(), date: date, start: s, end: e, 'break': b, project: p, note: '', created: new Date().toISOString(), source: 'Demo' }); };
      // vanha saldo
      for (var i = 120; i >= 1; i--) {
        var day = L.addDays(t, -i), wd = L.weekday(day);
        if (i > 40 && i < 70) { if (wd <= 6) add(day, '07:00', '18:00', 1, 'Telakka / NB 1400'); }
        else if (wd <= 5 && i !== 3) add(day, '07:30', '15:30', 0.5, i % 9 === 0 ? 'Koulutus' : 'Toimisto Tunnit -27');
      }
      add(L.addDays(t, 30), '', '', null, 'Loma');
      d = { entries: entries };
      Store.set('demo', d);
      return d;
    },
    handle: function (action, payload) {
      var self = this;
      return new Promise(function (ok, fail) {
        setTimeout(function () {
          if (self.offline) return fail(err('offline'));
          var d = self.data();
          var e = payload && payload.entry;
          var bad = function (msg) { return ok({ ok: false, code: 'invalid', message: 'Tarkista kirjaus.', details: [msg] }); };
          if (action === 'init') return ok({ ok: true, me: { name: 'Demo' }, lists: self.lists, entries: d.entries });
          if (action === 'add' || action === 'update') {
            var p = self.lists.projects.find(function (x) { return x.name === e.project; });
            if (!p) return bad('Valitse projekti listasta.');
            var timed = p.laji === 'Työ' || p.laji === 'Matka' || p.laji === '';
            if (timed && (!e.start || !e.end)) return bad('Kellonajat puuttuvat.');
            if (e.start && e.end && e.end <= e.start) return bad('Lähtöajan pitää olla tuloajan jälkeen.');
            var clash = d.entries.find(function (o) { return o.id !== e.id && o.date === e.date && o.start && e.start && o.start < e.end && e.start < o.end; });
            if (clash) return ok({ ok: false, code: 'overlap', message: 'Työjakso menee päällekkäin toisen kirjauksen kanssa.', details: [clash.start + '–' + clash.end + ' ' + clash.project] });
            var row = { id: e.id, date: e.date, start: timed ? e.start : '', end: timed ? e.end : '', 'break': timed ? (Number(String(e['break'] || 0).replace(',', '.')) || 0) : null, project: e.project, note: e.note || '' };
            var old = d.entries.find(function (x) { return x.id === e.id; });
            if (action === 'add') {
              if (old) return ok({ ok: true, duplicate: true, entry: old });
              row.created = new Date().toISOString(); row.source = 'Äppi';
              d.entries.push(row);
            } else {
              if (!old) return ok({ ok: false, code: 'notfound', message: 'Kirjausta ei löytynyt.' });
              Object.assign(old, row); row = old;
            }
            Store.set('demo', d);
            return ok({ ok: true, saved: action === 'add', updated: action === 'update', entry: row });
          }
          if (action === 'delete') {
            var before = d.entries.length;
            d.entries = d.entries.filter(function (x) { return x.id !== payload.id; });
            Store.set('demo', d);
            return ok(before === d.entries.length ? { ok: false, code: 'notfound', message: 'Kirjausta ei löytynyt.' } : { ok: true, deleted: true, id: payload.id });
          }
          if (action === 'addProject') {
            var pr = payload.project || {};
            var name = String(pr.name || '').trim();
            if (name.length < 2) return bad('Kirjoita projektin nimi.');
            if (self.lists.projects.some(function (x) { return x.name.toLowerCase() === name.toLowerCase(); })) return bad('Samanniminen projekti on jo olemassa.');
            var np = { name: name, code: pr.code || '', laji: pr.laji === 'Matka' ? 'Matka' : 'Työ', active: true };
            self.lists.projects.splice(0, 0, np);
            return ok({ ok: true, project: np, lists: self.lists });
          }
          ok({ ok: false, code: 'bad', message: 'Virheellinen pyyntö.' });
        }, 300);
      });
    },
    reset: function () { Store.del('demo'); }
  };

  window.Tunnit = { DEMO: DEMO, CFG: CFG, Store: Store, Auth: Auth, Queue: Queue, Demo: Demo, request: request, uuid: uuid };
})();
