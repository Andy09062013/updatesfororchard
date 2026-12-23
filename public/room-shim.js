// Gives the game the same window.claude.use('room') API it has on claude.ai,
// backed by this site's WebSocket server instead.
(function () {
  var GRACE_MS = 8000, myKey = null, lostT = 0;
  var url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
  var ws = null, open = false, myId = null, readyResolve, ready = new Promise(function (r) { readyResolve = r; });
  var rooms = new Map();

  function send(o) { if (open && ws && ws.readyState === 1) ws.send(JSON.stringify(o)); }
  function merge(target, patch) { for (var k in patch) { if (patch[k] === null) delete target[k]; else target[k] = patch[k]; } }

  function makeRoom(name) {
    var R = {
      name: name, selfPres: {}, others: new Map(), listeners: new Set(),
      j: new Map(), u: new Map(), l: new Map(), notifyT: 0, patch: null, patchT: 0, snapWait: [],
      self: function () { return { peer: myId || 'me', kind: 'viewer', sameTab: true, guest: false, presence: R.selfPres, updatedAt: Date.now() }; },
      list: function () { var a = [R.self()]; R.others.forEach(function (p) { a.push(p); }); return a; },
      notify: function () {
        if (R.notifyT) return;
        R.notifyT = setTimeout(function () {
          R.notifyT = 0;
          var ch = { peers: R.list(), joined: Array.from(R.j.values()), updated: Array.from(R.u.values()), left: Array.from(R.l.values()) };
          R.j.clear(); R.u.clear(); R.l.clear();
          R.listeners.forEach(function (fn) { try { fn(ch); } catch (e) { console.error(e); } });
        }, 16);
      },
      api: {
        peers: function () { return R.list(); },
        presence: function (patch) {
          patch = patch || {};
          merge(R.selfPres, patch);
          R.patch = R.patch || {};
          for (var k in patch) R.patch[k] = patch[k];
          if (!R.patchT) R.patchT = setTimeout(function () { R.patchT = 0; var p = R.patch; R.patch = null; if (p) send({ t: 'p', room: name, patch: p }); }, 30);
          return Promise.resolve();
        },
        onPeers: function (fn) {
          R.listeners.add(fn);
          setTimeout(function () { if (!R.listeners.has(fn)) return; try { fn({ peers: R.list(), joined: Array.from(R.others.values()), updated: [], left: [] }); } catch (e) { console.error(e); } }, 0);
          return function () { R.listeners.delete(fn); };
        },
        leave: function () { send({ t: 'leave', room: name }); rooms.delete(name); R.listeners.clear(); return Promise.resolve(); },
        emit: function () { return Promise.resolve(); },
        on: function () { return function () {}; }
      }
    };
    return R;
  }

  function joinRoom(name) {
    var R = rooms.get(name);
    if (!R) { R = makeRoom(name); rooms.set(name, R); }
    return new Promise(function (resolve) {
      R.snapWait.push(resolve);
      send({ t: 'join', room: name, pres: R.selfPres });
      setTimeout(function () { resolve(R.api); }, 4000);
    }).then(function () { return R.api; });
  }

  function handle(m) {
    if (m.t === 'hello') { myId = m.id; myKey = m.key || null; clearTimeout(lostT); lostT = 0; readyResolve(); return; }
    var R = rooms.get(m.room); if (!R) return;
    if (m.t === 'snap') {
      var seen = new Set();
      (m.peers || []).forEach(function (p) {
        seen.add(p.id);
        var cur = R.others.get(p.id);
        if (cur) { cur.presence = p.pres || {}; cur.updatedAt = p.at; R.u.set(p.id, cur); }
        else { cur = { peer: p.id, kind: 'viewer', sameTab: false, guest: false, presence: p.pres || {}, updatedAt: p.at }; R.others.set(p.id, cur); R.j.set(p.id, cur); }
      });
      R.others.forEach(function (p, id) { if (!seen.has(id)) { R.others.delete(id); R.l.set(id, p); } });
      var w = R.snapWait; R.snapWait = []; w.forEach(function (f) { f(R.api); });
      R.notify();
    } else if (m.t === 'join') {
      var p = { peer: m.id, kind: 'viewer', sameTab: false, guest: false, presence: m.pres || {}, updatedAt: m.at };
      R.others.set(m.id, p); R.l.delete(m.id); R.j.set(m.id, p); R.notify();
    } else if (m.t === 'p') {
      var q = R.others.get(m.id); if (!q) return;
      merge(q.presence, m.patch || {}); q.updatedAt = m.at;
      if (!R.j.has(m.id)) R.u.set(m.id, q);
      R.notify();
    } else if (m.t === 'leave') {
      var x = R.others.get(m.id); if (!x) return;
      R.others.delete(m.id); R.j.delete(m.id); R.u.delete(m.id); R.l.set(m.id, x); R.notify();
    }
  }

  function connect() {
    var sock = ws = new WebSocket(url + (myKey ? '?id=' + encodeURIComponent(myId) + '&key=' + myKey : ''));
    ws.onopen = function () { open = true; };
    ws.onmessage = function (e) {
      var m; try { m = JSON.parse(e.data); } catch (_) { return; }
      if (m.t === 'hello') { handle(m); rooms.forEach(function (R, name) { send({ t: 'join', room: name, pres: R.selfPres }); }); return; }
      handle(m);
    };
    ws.onclose = function () {
      if (sock !== ws) return;
      open = false;
      // hold everyone in place for a moment: a quick reconnect picks up where it left off
      if (!lostT) lostT = setTimeout(function () {
        lostT = 0;
        rooms.forEach(function (R) { R.others.forEach(function (p, id) { R.l.set(id, p); }); R.others.clear(); R.notify(); });
      }, GRACE_MS);
      setTimeout(connect, 700);
    };
    ws.onerror = function () {};
  }
  connect();

  var lobby = null;
  window.claude = {
    use: function (name) {
      if (name !== 'room') return Promise.resolve(null);
      return ready.then(function () {
        if (lobby) return lobby;
        return joinRoom('lobby').then(function (api) {
          lobby = Object.assign({}, api, { join: joinRoom });
          return lobby;
        });
      });
    }
  };
})();
