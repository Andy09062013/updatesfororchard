import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer } from 'ws';
import { levelsFor, MAX_PLAYERS, DIFFICULTY } from './public/shared/core.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
// always revalidate game files so updates show up on the next reload
app.use(express.static(path.join(__dirname, 'public'), { setHeaders: res => res.setHeader('Cache-Control', 'no-cache') }));
app.use('/vendor/three', express.static(path.join(__dirname, 'node_modules/three'), { maxAge: '7d' }));
app.use('/vendor/rapier', express.static(path.join(__dirname, 'node_modules/@dimforge/rapier3d-compat'), { maxAge: '7d' }));
app.get('/health', (_, res) => res.json({ ok: true, lobbies: lobbies.size }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 512 * 1024 });

const lobbies = new Map();
const clients = new Map(); // id -> { ws, id, nick, lobby }

const COLORS = ['#ff6b6b', '#ffb84d', '#ffe156', '#6bd968', '#4dc9ff', '#7b6bff', '#e06bff', '#ff8fc7'];
const BOT_NAMES = ['Atlas', 'Basil', 'Clementine', 'Dorian', 'Ember', 'Felix', 'Greta', 'Hugo', 'Iris'];
const TIMERS = [45, 60, 90, 120];

const uid = () => Math.random().toString(36).slice(2, 10);
function makeCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let c;
  do { c = Array.from({ length: 5 }, () => A[(Math.random() * A.length) | 0]).join(''); } while (lobbies.has(c));
  return c;
}
function cleanNick(n) {
  n = String(n || '').replace(/[^\p{L}\p{N} _\-.']/gu, '').trim().slice(0, 16);
  return n || 'Player';
}
function send(ws, msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function sendTo(id, msg) { const c = clients.get(id); if (c) send(c.ws, msg); }
function broadcast(lobby, msg, exceptId) {
  const s = JSON.stringify(msg);
  for (const p of lobby.players) {
    if (p.isBot || p.id === exceptId) continue;
    const c = clients.get(p.id);
    if (c && c.ws.readyState === 1) c.ws.send(s);
  }
}

function lobbyPublic(l) {
  return {
    code: l.code, hostId: l.hostId, solo: l.solo, state: l.state, settings: l.settings,
    players: l.players.map(p => ({ id: p.id, nick: p.nick, isBot: p.isBot, color: p.color, connected: p.connected !== false })),
    levels: levelsFor(l.players.length, l.settings.difficulty),
  };
}
function pushLobby(l) { broadcast(l, { t: 'lobby', lobby: lobbyPublic(l) }); }

function nextColor(l) {
  const used = new Set(l.players.map(p => p.color));
  return COLORS.find(c => !used.has(c)) || COLORS[l.players.length % COLORS.length];
}
function syncBots(l) {
  const humans = l.players.filter(p => !p.isBot);
  let bots = l.players.filter(p => p.isBot);
  const want = Math.max(0, Math.min(l.settings.bots, MAX_PLAYERS - humans.length));
  l.settings.bots = want;
  while (bots.length > want) { const b = bots.pop(); l.players.splice(l.players.indexOf(b), 1); }
  while (bots.length < want) {
    const used = new Set(bots.map(b => b.nick));
    const name = BOT_NAMES.find(n => !used.has('Bot ' + n)) || ('Bot ' + (bots.length + 1));
    const b = { id: 'bot_' + uid(), nick: 'Bot ' + name.replace(/^Bot /, ''), isBot: true, color: nextColor(l), connected: true };
    l.players.push(b); bots.push(b);
  }
}

function createLobby(client, opts = {}) {
  leaveLobby(client);
  const s = opts.settings || {};
  const l = {
    code: makeCode(), hostId: client.id, solo: !!opts.solo, state: 'lobby',
    settings: {
      difficulty: DIFFICULTY[s.difficulty] ? s.difficulty : 'normal',
      bots: Math.max(0, Math.min(7, s.bots | 0)),
      botSkill: DIFFICULTY[s.botSkill] ? s.botSkill : 'normal',
      timer: TIMERS.includes(s.timer) ? s.timer : 60,
    },
    players: [{ id: client.id, nick: client.nick, isBot: false, color: COLORS[0], connected: true }],
    game: null,
  };
  lobbies.set(l.code, l);
  client.lobby = l.code;
  syncBots(l);
  return l;
}
function joinLobby(client, code) {
  const l = lobbies.get(String(code || '').toUpperCase().trim());
  if (!l) return send(client.ws, { t: 'error', msg: 'No lobby exists with that code.' });
  if (l.solo) return send(client.ws, { t: 'error', msg: 'That lobby is a private solo game.' });
  if (l.state !== 'lobby') return send(client.ws, { t: 'error', msg: 'That game has already started.' });
  if (l.players.length >= MAX_PLAYERS) {
    // make room by dropping a bot if any
    const bot = l.players.find(p => p.isBot);
    if (!bot) return send(client.ws, { t: 'error', msg: 'That lobby is full.' });
    l.players.splice(l.players.indexOf(bot), 1); l.settings.bots--;
  }
  leaveLobby(client);
  l.players.push({ id: client.id, nick: client.nick, isBot: false, color: nextColor(l), connected: true });
  client.lobby = l.code;
  pushLobby(l);
}
function leaveLobby(client) {
  const l = lobbies.get(client.lobby);
  client.lobby = null;
  if (!l) return;
  const p = l.players.find(p => p.id === client.id);
  if (!p) return;
  if (l.state === 'playing') {
    p.connected = false;
  } else {
    l.players.splice(l.players.indexOf(p), 1);
  }
  const humans = l.players.filter(p => !p.isBot && p.connected !== false);
  if (!humans.length) { endLobby(l); return; }
  if (l.hostId === client.id) l.hostId = humans[0].id;
  if (l.state === 'playing') {
    const g = l.game;
    const active = g.order[g.turnIdx];
    const runner = g.runnerId;
    if (active === client.id || runner === client.id) {
      // turn is abandoned: revert to the last confirmed tower and continue
      broadcast(l, { t: 'notice', msg: p.nick + ' left the game.' });
      advanceTurn(l, { revert: true });
    }
  } else {
    syncBots(l);
  }
  pushLobby(l);
}
function endLobby(l) {
  if (l.game && l.game.timer) clearTimeout(l.game.timer);
  lobbies.delete(l.code);
}

function newStats(p) {
  return { id: p.id, nick: p.nick, color: p.color, isBot: p.isBot, points: 0, takes: 0, best: 0, bestLayer: null,
    deepest: null, supports: 0, loadBearing: 0, steadySum: 0, timeSum: 0, timeouts: 0, crashed: false, penalties: 0 };
}

function startGame(l) {
  const humans = l.players.filter(p => !p.isBot);
  if (l.players.length < 2) return broadcast(l, { t: 'error', msg: 'At least two participants are required. Add a bot or invite a friend.' });
  const order = l.players.map(p => p.id);
  for (let i = order.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [order[i], order[j]] = [order[j], order[i]]; }
  const seed = (Math.random() * 2 ** 31) | 0;
  const stats = {};
  for (const p of l.players) stats[p.id] = newStats(p);
  l.state = 'playing';
  l.game = {
    seed, order, diff: l.settings.difficulty, levels: levelsFor(l.players.length, l.settings.difficulty),
    turnIdx: 0, round: 1, turnNo: 0, snapshot: null, layerBase: null, stats, startedAt: Date.now(),
    phase: 'turn', pendingTake: null, runnerId: null, timer: null, topLayer: null, gravityLabel: null,
  };
  broadcast(l, {
    t: 'gameStart', seed, order, diff: l.game.diff, levels: l.game.levels, timer: l.settings.timer,
    players: l.players.map(p => ({ id: p.id, nick: p.nick, isBot: p.isBot, color: p.color })),
    botSkill: l.settings.botSkill, hostId: l.hostId,
  });
  pushLobby(l);
  startTurn(l);
}

function startTurn(l) {
  const g = l.game;
  // skip disconnected humans
  for (let i = 0; i < g.order.length; i++) {
    const p = l.players.find(p => p.id === g.order[g.turnIdx]);
    if (p && (p.isBot || p.connected !== false)) break;
    g.turnIdx = (g.turnIdx + 1) % g.order.length;
    if (g.turnIdx === 0) g.round++;
  }
  const activeId = g.order[g.turnIdx];
  const p = l.players.find(p => p.id === activeId);
  g.runnerId = p.isBot ? l.hostId : activeId;
  g.turnNo++;
  g.pendingTake = null;
  g.phase = 'turn';
  const deadline = Date.now() + l.settings.timer * 1000;
  broadcast(l, {
    t: 'turn', activeId, runnerId: g.runnerId, isBot: p.isBot, round: g.round, turnNo: g.turnNo,
    deadline, timer: l.settings.timer, snapshot: g.snapshot, layerBase: g.layerBase, hostId: l.hostId,
  });
  clearTimeout(g.timer);
  const turnNo = g.turnNo;
  g.timer = setTimeout(() => {
    if (l.game === g && g.turnNo === turnNo && g.phase === 'turn') {
      broadcast(l, { t: 'notice', msg: 'The turn did not finish in time and was skipped.' });
      g.stats[activeId].timeouts++;
      advanceTurn(l, { revert: true });
    }
  }, l.settings.timer * 1000 + 20000);
}

function advanceTurn(l, { revert } = {}) {
  const g = l.game;
  if (!g || l.state !== 'playing') return;
  if (g.phase === 'collapsing') return;
  g.turnIdx = (g.turnIdx + 1) % g.order.length;
  if (g.turnIdx === 0) g.round++;
  startTurn(l);
}

function finishGame(l) {
  const g = l.game;
  if (process.env.DEBUG) console.log('finishGame', l.code, l.state);
  if (!g || l.state !== 'playing') return;
  clearTimeout(g.timer);
  l.state = 'over';
  const list = Object.values(g.stats).map(s => ({
    ...s,
    avgSteady: s.takes ? s.steadySum / s.takes : null,
    avgTime: s.takes ? s.timeSum / s.takes : null,
  }));
  list.sort((a, b) => b.points - a.points);
  const winner = list.find(s => !s.crashed) || list[0];
  const crashed = list.find(s => s.crashed);
  broadcast(l, {
    t: 'gameOver',
    stats: list,
    winnerId: winner ? winner.id : null,
    crashedBy: crashed ? crashed.id : null,
    rounds: g.round,
    duration: Math.round((Date.now() - g.startedAt) / 1000),
    startLevels: g.levels,
    finalLevels: g.topLayer != null ? g.topLayer + 1 : g.levels,
    totalTakes: list.reduce((a, s) => a + s.takes, 0),
    gravityLabel: g.gravityLabel,
    diff: g.diff,
  });
  pushLobby(l);
}

function handle(client, m) {
  const l = lobbies.get(client.lobby);
  if (process.env.DEBUG && m.t !== 'poses' && m.t !== 'ping') console.log(new Date().toISOString().slice(11, 19), client.nick, m.t, m.turnNo ?? '', l && l.game ? 'phase=' + l.game.phase + ' turn=' + l.game.turnNo + ' runner=' + l.game.runnerId : '');
  switch (m.t) {
    case 'hello':
      client.nick = cleanNick(m.nick);
      send(client.ws, { t: 'welcome', id: client.id, nick: client.nick });
      break;
    case 'nick':
      client.nick = cleanNick(m.nick);
      if (l && l.state !== 'playing') {
        const p = l.players.find(p => p.id === client.id);
        if (p) p.nick = client.nick;
        pushLobby(l);
      }
      break;
    case 'create': {
      if (m.nick) client.nick = cleanNick(m.nick);
      const nl = createLobby(client, { solo: !!m.solo, settings: m.settings });
      pushLobby(nl);
      if (m.solo) startGame(nl);
      break;
    }
    case 'join':
      if (m.nick) client.nick = cleanNick(m.nick);
      joinLobby(client, m.code);
      break;
    case 'leave':
      leaveLobby(client);
      send(client.ws, { t: 'left' });
      break;
    case 'settings': {
      if (!l || l.hostId !== client.id || l.state === 'playing') return;
      const s = m.settings || {};
      if (DIFFICULTY[s.difficulty]) l.settings.difficulty = s.difficulty;
      if (DIFFICULTY[s.botSkill]) l.settings.botSkill = s.botSkill;
      if (TIMERS.includes(s.timer)) l.settings.timer = s.timer;
      if (s.bots != null) l.settings.bots = Math.max(0, Math.min(7, s.bots | 0));
      syncBots(l);
      pushLobby(l);
      break;
    }
    case 'start':
      if (!l || l.hostId !== client.id || l.state === 'playing') return;
      startGame(l);
      break;
    case 'backToLobby':
      if (!l || l.hostId !== client.id || l.state !== 'over') return;
      l.state = 'lobby';
      l.players = l.players.filter(p => p.isBot || p.connected !== false);
      l.game = null;
      syncBots(l);
      pushLobby(l);
      broadcast(l, { t: 'toLobby' });
      break;
    // ---- in-game, from the runner of the current turn ----
    case 'poses': {
      const g = l && l.game;
      if (!g || g.runnerId !== client.id || m.turnNo !== g.turnNo) return;
      broadcast(l, { t: 'poses', turnNo: m.turnNo, b: m.b, held: m.held, aim: m.aim, hover: m.hover }, client.id);
      break;
    }
    case 'take': {
      const g = l && l.game;
      if (!g || g.runnerId !== client.id || m.turnNo !== g.turnNo || g.phase !== 'turn') return;
      const pts = Math.max(0, Math.min(400, m.points | 0));
      g.pendingTake = { points: pts, layer: m.layer | 0, support: !!m.support, loadBearing: !!m.loadBearing,
        steadiness: Math.max(0, Math.min(1, +m.steadiness || 0)), time: Math.max(0, Math.min(600, +m.time || 0)) };
      broadcast(l, { t: 'take', turnNo: g.turnNo, by: g.order[g.turnIdx], blockId: m.blockId, points: pts, parts: m.parts, place: m.place }, client.id);
      break;
    }
    case 'turnDone': {
      const g = l && l.game;
      if (!g || g.runnerId !== client.id || m.turnNo !== g.turnNo || g.phase !== 'turn') return;
      const active = g.order[g.turnIdx];
      const st = g.stats[active];
      const pt = g.pendingTake;
      if (pt) {
        st.points += pt.points; st.takes++;
        if (pt.points > st.best) { st.best = pt.points; st.bestLayer = pt.layer; }
        if (st.deepest == null || pt.layer < st.deepest) st.deepest = pt.layer;
        if (pt.support) st.supports++;
        if (pt.loadBearing) st.loadBearing++;
        st.steadySum += pt.steadiness; st.timeSum += pt.time;
      } else if (m.timeout) {
        st.timeouts++; st.points = Math.max(0, st.points - 10); st.penalties += 10;
        broadcast(l, { t: 'notice', msg: st.nick + ' ran out of time. 10 point penalty.' });
      }
      if (Array.isArray(m.snapshot)) g.snapshot = m.snapshot;
      if (Array.isArray(m.layerBase)) g.layerBase = m.layerBase;
      if (m.topLayer != null) g.topLayer = m.topLayer | 0;
      broadcast(l, { t: 'scores', scores: Object.values(g.stats).map(s => ({ id: s.id, points: s.points, takes: s.takes })) });
      advanceTurn(l);
      break;
    }
    case 'collapse': {
      const g = l && l.game;
      if (!g || g.runnerId !== client.id || m.turnNo !== g.turnNo || g.phase !== 'turn') return;
      g.phase = 'collapsing';
      const active = g.order[g.turnIdx];
      const st = g.stats[active];
      st.crashed = true;
      st.points = Math.max(0, st.points - 25); st.penalties += 25;
      g.gravityLabel = String(m.gravityLabel || '').slice(0, 80);
      if (m.topLayer != null) g.topLayer = m.topLayer | 0;
      clearTimeout(g.timer);
      broadcast(l, { t: 'collapse', by: active, turnNo: g.turnNo });
      g.timer = setTimeout(() => finishGame(l), 5000);
      break;
    }
    case 'ping': send(client.ws, { t: 'pong', at: m.at }); break;
  }
}

wss.on('connection', ws => {
  const client = { ws, id: uid(), nick: 'Player', lobby: null, alive: true };
  clients.set(client.id, client);
  ws.on('pong', () => { client.alive = true; });
  ws.on('message', data => {
    let m; try { m = JSON.parse(data); } catch { return; }
    if (!m || typeof m.t !== 'string') return;
    try { handle(client, m); } catch (e) { console.error('handler error', e); }
  });
  ws.on('close', () => { leaveLobby(client); clients.delete(client.id); });
});
setInterval(() => {
  for (const c of clients.values()) {
    if (!c.alive) { c.ws.terminate(); continue; }
    c.alive = false; try { c.ws.ping(); } catch {}
  }
}, 25000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('Topple server listening on ' + PORT));
