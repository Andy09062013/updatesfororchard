// Greyline server: serves the game page and relays lobby/match presence between players.
// It stands in for the claude.ai "room" capability the game was written against.
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUB = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const MAX_PRESENCE = 48 * 1024;   // bytes of presence one player may hold in one room
const GRACE_MS = 8000;            // how long a dropped player keeps their id and seat
const MAX_ROOM = 40;              // players in one room (game caps lobbies at 10)

const server = http.createServer((req, res) => {
  let url = '/';
  try { url = decodeURIComponent((req.url || '/').split('?')[0]); } catch (e) {}
  if (url === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  if (url === '/') url = '/index.html';
  const file = path.normalize(path.join(PUB, url));
  if (!file.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });
const rooms = new Map(); // name -> Map(id -> { ws, pres, at })
const sessions = new Map(); // id -> { key, rooms, ws, timer }
let counter = 0;
const newId = () => 'p' + (++counter).toString(36) + Math.random().toString(36).slice(2, 8);
const asObj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});

function broadcast(room, exceptId, msg) {
  const s = JSON.stringify(msg);
  for (const [id, e] of room) if (id !== exceptId && e.ws.readyState === 1) e.ws.send(s);
}
function leave(id, name) {
  const room = rooms.get(name);
  const ses = sessions.get(id);
  if (ses) ses.rooms.delete(name);
  if (!room || !room.delete(id)) return;
  broadcast(room, null, { t: 'leave', room: name, id });
  if (!room.size) rooms.delete(name);
}
function endSession(id) {
  const ses = sessions.get(id);
  if (!ses) return;
  clearTimeout(ses.timer);
  for (const name of [...ses.rooms]) leave(id, name);
  sessions.delete(id);
}
// A reconnecting page sends back the id and key it was given, so a short drop does not cost it its match.
function openSession(ws, req) {
  let id = '', key = '';
  try { const q = new URL(req.url, 'http://x').searchParams; id = q.get('id') || ''; key = q.get('key') || ''; } catch (e) {}
  const old = sessions.get(id);
  if (old && old.key === key) {
    clearTimeout(old.timer);
    const prev = old.ws;
    old.ws = ws;
    if (prev !== ws) prev.terminate();
    ws.id = id;
    return old;
  }
  ws.id = newId();
  const ses = { key: crypto.randomBytes(12).toString('hex'), rooms: new Set(), ws, timer: null };
  sessions.set(ws.id, ses);
  return ses;
}

wss.on('error', (e) => console.error('ws server error', e.message));
wss.on('connection', (ws, req) => {
  ws.on('error', () => {}); // bad frames close this socket only, never the server
  const ses = openSession(ws, req);
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.send(JSON.stringify({ t: 'hello', id: ws.id, key: ses.key }));

  ws.on('message', (buf) => {
    let m;
    try { m = JSON.parse(buf); } catch (e) { return; }
    if (!m || typeof m !== 'object' || ses.ws !== ws) return;
    const name = typeof m.room === 'string' ? m.room.slice(0, 64) : null;
    if (!name) return;
    if (m.t === 'join') {
      let room = rooms.get(name);
      if (!room) { room = new Map(); rooms.set(name, room); }
      if (!room.has(ws.id) && room.size >= MAX_ROOM) return ws.send(JSON.stringify({ t: 'full', room: name }));
      const pres = asObj(m.pres);
      if (JSON.stringify(pres).length > MAX_PRESENCE) return;
      const before = room.get(ws.id);
      const entry = { ws, pres, at: Date.now() };
      room.set(ws.id, entry);
      ses.rooms.add(name);
      const peers = [];
      for (const [id, e] of room) if (id !== ws.id) peers.push({ id, pres: e.pres, at: e.at });
      ws.send(JSON.stringify({ t: 'snap', room: name, peers }));
      if (before) { // same player back after a drop: send it as an update so nothing in the match resets
        const patch = Object.assign({}, pres);
        for (const k in before.pres) if (!(k in pres)) patch[k] = null;
        broadcast(room, ws.id, { t: 'p', room: name, id: ws.id, patch, at: entry.at });
      } else broadcast(room, ws.id, { t: 'join', room: name, id: ws.id, pres, at: entry.at });
    } else if (m.t === 'p') {
      const room = rooms.get(name);
      const entry = room && room.get(ws.id);
      if (!entry) return;
      const patch = asObj(m.patch);
      const next = Object.assign({}, entry.pres);
      for (const k in patch) { if (patch[k] === null) delete next[k]; else next[k] = patch[k]; }
      if (JSON.stringify(next).length > MAX_PRESENCE) return;
      entry.pres = next;
      entry.at = Date.now();
      broadcast(room, ws.id, { t: 'p', room: name, id: ws.id, patch, at: entry.at });
    } else if (m.t === 'leave') {
      leave(ws.id, name);
    }
  });
  ws.on('close', (code) => {
    if (ses.ws !== ws) return;            // already replaced by a reconnect
    if (code === 1001) return endSession(ws.id); // tab closed or page left
    ses.timer = setTimeout(() => endSession(ws.id), GRACE_MS);
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    try { ws.ping(); } catch (e) {}
  }
}, 20000);

server.listen(PORT, () => console.log('Greyline listening on ' + PORT));
