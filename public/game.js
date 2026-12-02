import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from 'rapier';
import {
  DIFFICULTY, levelsFor, genTower, gravityFor, TowerSim, Grab, riskLabel, shapeTop, MAX_PLAYERS, scoreTake, shapeParts, SHAPE_NAMES,
} from '/shared/core.js';

const $ = id => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem('topple.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('topple.' + k, JSON.stringify(v)); } catch {} },
};

// ---------------------------------------------------------------------------
// Screens and menu UI
// ---------------------------------------------------------------------------
const screens = ['menu', 'solo', 'join', 'how', 'lobby', 'stats'];
function show(name) {
  for (const s of screens) $(s).classList.toggle('show', s === name);
  const inGame = name === null;
  window.bgShapes && window.bgShapes.setActive(!inGame);
}
document.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => show(b.dataset.go)));

const nickInput = $('nick');
nickInput.value = store.get('nick', '');
nickInput.addEventListener('input', () => store.set('nick', nickInput.value.trim()));
function nick() { return (nickInput.value.trim() || 'Player').slice(0, 16); }

const SEG_DEFS = {
  soloDiff: { opts: [['easy', 'Easy', '#6bd968'], ['normal', 'Normal', '#ffe156'], ['hard', 'Hard', '#ff6b6b']], val: store.get('soloDiff', 'normal') },
  soloSkill: { opts: [['easy', 'Clumsy', '#6bd968'], ['normal', 'Capable', '#ffe156'], ['hard', 'Expert', '#ff6b6b']], val: store.get('soloSkill', 'normal') },
  lobDiff: { opts: [['easy', 'Easy', '#6bd968'], ['normal', 'Normal', '#ffe156'], ['hard', 'Hard', '#ff6b6b']], val: 'normal' },
  lobSkill: { opts: [['easy', 'Clumsy', '#6bd968'], ['normal', 'Capable', '#ffe156'], ['hard', 'Expert', '#ff6b6b']], val: 'normal' },
  lobTimer: { opts: [[45, '45 s', '#4dc9ff'], [60, '60 s', '#4dc9ff'], [90, '90 s', '#4dc9ff'], [120, '120 s', '#4dc9ff']], val: 60 },
};
const segOnChange = {};
function buildSeg(name) {
  const def = SEG_DEFS[name];
  const el = document.querySelector(`[data-seg="${name}"]`);
  el.innerHTML = '';
  def.opts.forEach(([v, label, c], i) => {
    const b = document.createElement('button');
    b.className = 'blk' + (v === def.val ? ' on' : '');
    b.textContent = label;
    b.style.setProperty('--sc', c);
    b.style.setProperty('--r', ((i % 2 ? 1 : -1) * 0.8) + 'deg');
    b.addEventListener('click', () => { if (el.dataset.locked) return; setSeg(name, v); segOnChange[name] && segOnChange[name](v); });
    el.appendChild(b);
  });
}
function setSeg(name, v) {
  SEG_DEFS[name].val = v;
  const el = document.querySelector(`[data-seg="${name}"]`);
  [...el.children].forEach((b, i) => b.classList.toggle('on', SEG_DEFS[name].opts[i][0] === v));
}
Object.keys(SEG_DEFS).forEach(buildSeg);

let soloBots = store.get('soloBots', 2);
function updSolo() {
  soloBots = Math.max(1, Math.min(7, soloBots));
  $('soloBots').textContent = soloBots;
  const lv = levelsFor(soloBots + 1, SEG_DEFS.soloDiff.val);
  $('soloTower').textContent = `Tower: ${lv} levels, ${lv * 3} blocks`;
}
$('soloBotsMinus').onclick = () => { soloBots--; updSolo(); };
$('soloBotsPlus').onclick = () => { soloBots++; updSolo(); };
segOnChange.soloDiff = v => { store.set('soloDiff', v); updSolo(); };
segOnChange.soloSkill = v => store.set('soloSkill', v);
updSolo();

$('btnSoloStart').onclick = () => {
  store.set('soloBots', soloBots);
  net.send({ t: 'create', solo: true, nick: nick(), settings: { difficulty: SEG_DEFS.soloDiff.val, bots: soloBots, botSkill: SEG_DEFS.soloSkill.val, timer: 90 } });
};
$('btnCreate').onclick = () => net.send({ t: 'create', nick: nick(), settings: { difficulty: 'normal', bots: 0, botSkill: 'normal', timer: 60 } });
$('btnJoin').onclick = () => {
  const code = $('joinCode').value.trim().toUpperCase();
  if (code.length !== 5) { $('joinErr').textContent = 'Lobby codes are five letters long.'; return; }
  $('joinErr').textContent = '';
  net.send({ t: 'join', code, nick: nick() });
};
$('joinCode').addEventListener('keydown', e => { if (e.key === 'Enter') $('btnJoin').click(); });
$('btnLeave').onclick = () => { net.send({ t: 'leave' }); show('menu'); };
$('btnStart').onclick = () => net.send({ t: 'start' });
$('lobbyCode').onclick = () => { try { navigator.clipboard.writeText($('lobbyCode').textContent); toast('Lobby code copied.', '#ffe156'); } catch {} };
const sendSettings = () => net.send({ t: 'settings', settings: { difficulty: SEG_DEFS.lobDiff.val, botSkill: SEG_DEFS.lobSkill.val, timer: SEG_DEFS.lobTimer.val, bots: lobbyBots } });
let lobbyBots = 0;
segOnChange.lobDiff = sendSettings; segOnChange.lobSkill = sendSettings; segOnChange.lobTimer = sendSettings;
$('lobBotsMinus').onclick = () => { lobbyBots = Math.max(0, lobbyBots - 1); sendSettings(); };
$('lobBotsPlus').onclick = () => { lobbyBots = Math.min(7, lobbyBots + 1); sendSettings(); };

// ---------------------------------------------------------------------------
// Networking
// ---------------------------------------------------------------------------
const net = {
  ws: null, id: null, queue: [],
  connect() {
    const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
    this.ws = ws;
    ws.onopen = () => {
      ws.send(JSON.stringify({ t: 'hello', nick: nick() }));
      for (const m of this.queue) ws.send(JSON.stringify(m));
      this.queue = [];
    };
    ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch { return; } onMessage(m); };
    ws.onclose = () => {
      this.id = null;
      if (state.game) {
        overlay('Connection Lost', 'The connection to the server was lost. Reload the page to continue.', [['Reload', '#6bd968', () => location.reload()]]);
      } else {
        $('menuErr').textContent = 'Reconnecting to the server...';
        setTimeout(() => this.connect(), 1500);
      }
    };
  },
  send(m) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(m));
    else this.queue.push(m);
  },
};

const state = {
  lobby: null,
  game: null,      // { seed, order, players, diff, levels, timer, botSkill, hostId }
  turn: null,      // { activeId, runnerId, isBot, round, turnNo, deadline }
  scores: {},
  gone: new Set(),
};

function onMessage(m) {
  switch (m.t) {
    case 'welcome': net.id = m.id; $('menuErr').textContent = ''; break;
    case 'error':
      $('menuErr').textContent = m.msg; $('joinErr').textContent = m.msg; $('lobbyErr').textContent = m.msg;
      toast(m.msg, '#ffd6d6');
      break;
    case 'notice': toast(m.msg, '#fff'); break;
    case 'lobby': onLobby(m.lobby); break;
    case 'left': state.lobby = null; break;
    case 'gameStart': onGameStart(m); break;
    case 'turn': onTurn(m); break;
    case 'poses': onPoses(m); break;
    case 'take': onRemoteTake(m); break;
    case 'scores': for (const s of m.scores) state.scores[s.id] = s.points; renderPlayers(); break;
    case 'collapse': onCollapse(m); break;
    case 'gameOver': onGameOver(m); break;
    case 'toLobby': endGameView(); break;
  }
}

function onLobby(l) {
  state.lobby = l;
  for (const p of l.players) if (!p.connected) state.gone.add(p.id);
  if (l.state === 'playing' || (l.state === 'over' && state.game)) { if (state.game) renderPlayers(); return; }
  if (l.solo) return; // solo games go straight into play
  if (!$('stats').classList.contains('show') || l.state === 'lobby') show('lobby');
  const isHost = l.hostId === net.id;
  $('lobbyCode').textContent = l.code;
  const slots = $('slots'); slots.innerHTML = '';
  for (let i = 0; i < MAX_PLAYERS; i++) {
    const p = l.players[i];
    const d = document.createElement('div');
    d.className = 'slot' + (p ? '' : ' empty');
    d.style.setProperty('--r', ((i % 2 ? 1 : -1) * (0.6 + (i % 3) * 0.6)) + 'deg');
    if (p) {
      d.style.setProperty('--c', p.color);
      d.innerHTML = `<div class="tag">${p.isBot ? 'Bot' : p.id === l.hostId ? 'Host' : 'Player'}${p.id === net.id ? ' (you)' : ''}</div><div class="nm"></div>`;
      d.querySelector('.nm').textContent = p.nick;
    } else d.innerHTML = '<div class="tag">Open slot</div>';
    slots.appendChild(d);
  }
  const n = l.players.length;
  $('towerInfo').innerHTML = `<span>Participants <b>${n}/${MAX_PLAYERS}</b></span><span>Tower height <b>${l.levels} levels</b></span><span>Blocks <b>${l.levels * 3}</b></span>`;
  $('hostSettings').style.display = '';
  ['lobDiff', 'lobSkill', 'lobTimer'].forEach(s => { const el = document.querySelector(`[data-seg="${s}"]`); if (isHost) delete el.dataset.locked; else el.dataset.locked = '1'; });
  setSeg('lobDiff', l.settings.difficulty); setSeg('lobSkill', l.settings.botSkill); setSeg('lobTimer', l.settings.timer);
  lobbyBots = l.settings.bots; $('lobBots').textContent = lobbyBots;
  $('lobBotsMinus').disabled = $('lobBotsPlus').disabled = !isHost;
  $('btnStart').style.display = isHost ? '' : 'none';
  $('btnStart').disabled = n < 2;
  $('guestNote').style.display = isHost ? 'none' : '';
  $('lobbyErr').textContent = isHost && n < 2 ? 'Add at least one bot or wait for a friend to join.' : '';
}

// ---------------------------------------------------------------------------
// 3D scene
// ---------------------------------------------------------------------------
let R = null;
const rapierReady = RAPIER.init().then(() => { R = RAPIER; });

const view = $('view');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
view.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color('#ffe3c6');
scene.fog = new THREE.Fog('#ffe3c6', 40, 90);
const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
scene.add(new THREE.HemisphereLight('#fff6e8', '#c9a383', 1.7));
const sun = new THREE.DirectionalLight('#ffffff', 2.1);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.02;
scene.add(sun, sun.target);
// table
const table = new THREE.Mesh(new THREE.CylinderGeometry(9, 9.4, 0.6, 64), new THREE.MeshStandardMaterial({ color: '#c98b5a', roughness: 0.8 }));
table.position.y = -0.3; table.receiveShadow = true; scene.add(table);
const tableTop = new THREE.Mesh(new THREE.CircleGeometry(8.6, 64), new THREE.MeshStandardMaterial({ color: '#7fd1c3', roughness: 0.95 }));
tableTop.rotation.x = -Math.PI / 2; tableTop.position.y = 0.001; tableTop.receiveShadow = true; scene.add(tableTop);
// floating decorative shapes far away
const deco = new THREE.Group(); scene.add(deco);
{
  const cols = ['#ff6b6b', '#ffb84d', '#ffe156', '#6bd968', '#4dc9ff', '#7b6bff', '#e06bff', '#ff8fc7'];
  const geos = [new THREE.BoxGeometry(2, 0.6, 0.8), new THREE.OctahedronGeometry(0.9), new THREE.TorusGeometry(0.8, 0.3, 12, 24), new THREE.ConeGeometry(0.8, 1.4, 3), new THREE.SphereGeometry(0.7, 16, 12)];
  for (let i = 0; i < 26; i++) {
    const m = new THREE.Mesh(geos[i % geos.length], new THREE.MeshStandardMaterial({ color: cols[i % cols.length], roughness: 0.6 }));
    const a = Math.random() * Math.PI * 2, r = 22 + Math.random() * 18;
    m.position.set(Math.cos(a) * r, 2 + Math.random() * 30, Math.sin(a) * r);
    m.userData.spin = new THREE.Vector3(Math.random(), Math.random(), Math.random()).multiplyScalar(0.4);
    m.userData.bob = Math.random() * 6;
    deco.add(m);
  }
}
// aim marker for the hand
const aimMarker = new THREE.Mesh(new THREE.SphereGeometry(0.07, 12, 8), new THREE.MeshBasicMaterial({ color: '#2b2140' }));
aimMarker.visible = false; scene.add(aimMarker);
const aimLineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
const aimLine = new THREE.Line(aimLineGeo, new THREE.LineBasicMaterial({ color: '#2b2140' }));
aimLine.visible = false; scene.add(aimLine);

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
}
addEventListener('resize', resize); resize();

const cam = { yaw: 0.7, pitch: 0.32, dist: 9, y: 3, ty: 3 };
function updateCamera(dt) {
  cam.y += (cam.ty - cam.y) * Math.min(1, dt * 6);
  const c = Math.cos(cam.pitch);
  camera.position.set(Math.cos(cam.yaw) * c * cam.dist, cam.y + Math.sin(cam.pitch) * cam.dist, Math.sin(cam.yaw) * c * cam.dist);
  camera.lookAt(0, cam.y, 0);
  sun.position.set(6, cam.y + 12, 4);
  sun.target.position.set(0, cam.y, 0);
  const sc = sun.shadow.camera;
  const span = Math.max(6, (towerTopY() + 2) / 2 + 2);
  sc.left = -span; sc.right = span; sc.top = span; sc.bottom = -span; sc.near = 0.5; sc.far = 60;
  sun.position.set(6, cam.y + 14, 4);
  sun.target.position.set(0, towerTopY() / 2, 0);
  sun.position.set(6, towerTopY() / 2 + 14, 4);
  sc.updateProjectionMatrix();
}

// ---------------------------------------------------------------------------
// Tower meshes
// ---------------------------------------------------------------------------
let sim = null;
let meshes = [];
let initSnap = null;
let blocksGroup = null;
const poseTarget = new Map(); // id -> {p:Vector3, q:Quaternion}
const flying = new Map();     // id -> {from, to, fq, tq, t}

function geometryFor(shape) {
  // build the visible mesh from exactly the same parts as the physics colliders
  const geos = [];
  for (const part of shapeParts(shape)) {
    let g;
    if (part.k === 'cyl') {
      g = new THREE.CylinderGeometry(part.r, part.r, part.hl * 2, 20);
      g.rotateZ(Math.PI / 2);
    } else if (part.k === 'hull') {
      g = new ConvexGeometry(part.pts.map(p => new THREE.Vector3(p[0], p[1], p[2])));
    } else {
      const rad = Math.min(0.03, Math.min(part.hx, part.hy, part.hz) * 0.3);
      g = new RoundedBoxGeometry(part.hx * 2, part.hy * 2, part.hz * 2, 2, rad);
    }
    if (part.t) g.translate(part.t[0], part.t[1], part.t[2]);
    g = g.index ? g.toNonIndexed() : g;
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
    if (!g.attributes.normal) g.computeVertexNormals();
    geos.push(g);
  }
  return geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
}
function buildMeshes() {
  if (blocksGroup) { scene.remove(blocksGroup); blocksGroup.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }); }
  blocksGroup = new THREE.Group(); scene.add(blocksGroup);
  meshes = sim.blocks.map(b => {
    const shiny = { crystal: [0.18, 0.25], hex: [0.4, 0.1], octo: [0.4, 0.1] }[b.shape.type] || [0.6, 0.02];
    const m = new THREE.Mesh(geometryFor(b.shape), new THREE.MeshStandardMaterial({ color: b.shape.color, roughness: shiny[0], metalness: shiny[1], flatShading: b.shape.type === 'crystal' }));
    m.castShadow = true; m.receiveShadow = true;
    m.userData.id = b.id;
    m.userData.base = new THREE.Color(b.shape.color);
    m.position.set(b.p[0], b.p[1], b.p[2]);
    m.quaternion.set(b.q[0], b.q[1], b.q[2], b.q[3]);
    blocksGroup.add(m);
    return m;
  });
}
function towerTopY() {
  if (!meshes.length) return 4;
  let t = 0;
  for (const m of meshes) { if (m.position.y > t && Math.abs(m.position.x) < 2 && Math.abs(m.position.z) < 2) t = m.position.y; }
  return t + 0.3;
}
function applySnapToMeshes(snap) {
  for (const row of snap) {
    const m = meshes[row[0]];
    m.position.set(row[3], row[4], row[5]);
    m.quaternion.set(row[6], row[7], row[8], row[9]);
    poseTarget.set(row[0], { p: m.position.clone(), q: m.quaternion.clone() });
  }
}
function syncMeshesFromSim() {
  for (const b of sim.blocks) {
    if (flying.has(b.id)) continue;
    const body = sim.bodies[b.id];
    if (!body.isEnabled()) continue;
    const t = body.translation(), q = body.rotation();
    meshes[b.id].position.set(t.x, t.y, t.z);
    meshes[b.id].quaternion.set(q.x, q.y, q.z, q.w);
  }
}

// ---------------------------------------------------------------------------
// Game lifecycle
// ---------------------------------------------------------------------------
const local = {
  phase: 'idle',      // idle | pick | flying | settle | collapsing | done
  grab: null,
  grabInfo: null,
  touched: new Set(),
  takeTime: 0, settleT: 0, collapseT: 0, lastSend: 0, sent: new Map(), turnStart: 0,
  hoverId: -1, remoteHover: -1, remoteHeld: -1, remoteAim: null,
  bot: null, timedOut: false,
};

async function onGameStart(m) {
  await rapierReady;
  state.game = { seed: m.seed, order: m.order, players: new Map(m.players.map(p => [p.id, p])), diff: m.diff, levels: m.levels, timer: m.timer, botSkill: m.botSkill, hostId: m.hostId };
  state.scores = {}; state.gone = new Set();
  for (const p of m.players) state.scores[p.id] = 0;
  const tower = genTower(m.seed, m.players.length, m.diff);
  if (sim) sim.world.free();
  sim = new TowerSim(R, tower, m.diff);
  sim.markRest();
  initSnap = sim.snapshot();
  initSnap.layerBase = tower.layerBase.slice();
  buildMeshes();
  poseTarget.clear(); flying.clear();
  const h = towerTopY();
  cam.ty = cam.y = h * 0.45;
  cam.dist = Math.max(9, Math.min(h * 1.15 + 4, 24));
  cam.pitch = 0.22;
  show(null);
  view.style.display = 'block';
  $('hud').classList.add('show');
  $('banner').classList.remove('show');
  $('hDiff').textContent = DIFFICULTY[m.diff].label + ' difficulty';
  renderPlayers();
}

function playerName(id) { const p = state.game && state.game.players.get(id); return p ? p.nick : 'Someone'; }
function playerColor(id) { const p = state.game && state.game.players.get(id); return p ? p.color : '#fff'; }

function onTurn(m) {
  if (!state.game || !sim) { setTimeout(() => onTurn(m), 100); return; }
  state.turn = { activeId: m.activeId, runnerId: m.runnerId, isBot: m.isBot, round: m.round, turnNo: m.turnNo, deadline: m.deadline, timer: m.timer };
  state.game.hostId = m.hostId;
  // load the confirmed tower
  const snap = m.snapshot || initSnap;
  const lb = m.layerBase || initSnap.layerBase;
  flying.clear();
  sim.loadSnapshot(snap, lb);
  applySnapToMeshes(snap);
  const grav = gravityFor(state.game.seed, m.round, state.game.diff, state.game.levels);
  sim.setGravity(grav);
  state.turn.grav = grav;
  // reset local turn state
  Object.assign(local, { phase: 'idle', grab: null, grabInfo: null, touched: new Set(), takeTime: 0, settleT: 0, collapseT: 0, sent: new Map(), turnStart: performance.now(), remoteHover: -1, remoteHeld: -1, remoteAim: null, bot: null, timedOut: false });
  if (m.runnerId === net.id) {
    local.phase = 'pick';
    if (m.isBot) local.bot = makeBot(state.game.botSkill);
  }
  // HUD
  $('hRoundN').textContent = 'Round ' + m.round;
  $('hGrav').textContent = grav.label + (grav.mag !== 1 ? ' (' + grav.mag.toFixed(2) + 'g)' : '');
  const mine = m.activeId === net.id;
  $('hWho').textContent = mine ? 'Your turn' : playerName(m.activeId) + "'s turn";
  $('hWho').style.color = '#2b2140';
  $('hTurn').style.background = mine ? '#ffe156' : '';
  $('hWhat').textContent = mine ? 'Pull out any block below the top layer.' : m.isBot ? 'The bot is choosing a block.' : 'Watch carefully.';
  if (m.round > 1 && state.lastRound !== m.round) toast('Round ' + m.round + ': ' + grav.label, '#e9d8ff');
  state.lastRound = m.round;
  renderPlayers();
}

function renderPlayers() {
  if (!state.game) return;
  const box = $('hPlayers'); box.innerHTML = '';
  const order = state.game.order;
  for (const id of order) {
    const p = state.game.players.get(id);
    const d = document.createElement('div');
    d.className = 'prow' + (state.turn && state.turn.activeId === id ? ' active' : '') + (state.gone.has(id) ? ' gone' : '');
    d.innerHTML = `<span class="sw" style="background:${p.color}"></span><span class="pn"></span><span class="pp">${state.scores[id] || 0}</span>`;
    d.querySelector('.pn').textContent = p.nick + (id === net.id ? ' (you)' : '');
    box.appendChild(d);
  }
}

// ---------------------------------------------------------------------------
// Runner: physics, input, take detection
// ---------------------------------------------------------------------------
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const pointer = { x: 0, y: 0, lastT: 0, rightDrag: false, orbitDrag: false, lx: 0, ly: 0 };

function amRunner() { return state.turn && state.turn.runnerId === net.id; }
function humanTurn() { return amRunner() && !state.turn.isBot; }

function pick(clientX, clientY) {
  ndc.set(clientX / innerWidth * 2 - 1, -(clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const hits = ray.intersectObjects(meshes, false);
  return hits[0] || null;
}
function rayPlane(clientX, clientY, y) {
  ndc.set(clientX / innerWidth * 2 - 1, -(clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const d = ray.ray.direction, o = ray.ray.origin;
  if (Math.abs(d.y) < 1e-4) return null;
  const t = (y - o.y) / d.y;
  if (t < 0) return null;
  return { x: o.x + d.x * t, y, z: o.z + d.z * t };
}

renderer.domElement.addEventListener('contextmenu', e => e.preventDefault());
renderer.domElement.addEventListener('pointerdown', e => {
  pointer.lx = e.clientX; pointer.ly = e.clientY; pointer.lastT = performance.now();
  if (e.button === 2) { pointer.rightDrag = true; return; }
  if (e.button !== 0) return;
  if (humanTurn() && local.phase === 'pick') {
    const h = pick(e.clientX, e.clientY);
    if (h) {
      const id = h.object.userData.id;
      if (!sim.isAllowed(id)) { toast('Blocks from the top layers cannot be taken.', '#ffd6d6'); pointer.orbitDrag = true; return; }
      startGrab(id, h.point);
      renderer.domElement.setPointerCapture(e.pointerId);
      return;
    }
  }
  pointer.orbitDrag = true;
});
addEventListener('pointermove', e => {
  const dx = e.clientX - pointer.lx, dy = e.clientY - pointer.ly;
  const now = performance.now();
  const dt = Math.max(0.001, (now - pointer.lastT) / 1000);
  pointer.x = e.clientX; pointer.y = e.clientY;
  if (pointer.rightDrag || pointer.orbitDrag) {
    cam.manualAt = now;
    cam.yaw += dx * 0.006;
    if (pointer.rightDrag) cam.ty = Math.max(0.5, Math.min(towerTopY() + 2, cam.ty - dy * 0.02));
    else cam.pitch = Math.max(0.05, Math.min(1.2, cam.pitch + dy * 0.004));
  }
  if (local.grab && !local.grab.bot) {
    const p = rayPlane(e.clientX, e.clientY, local.grab.planeY);
    if (p) {
      // never let the target jump absurdly far from the block
      const wp = local.grab.worldPoint();
      const ddx = p.x - wp.x, ddz = p.z - wp.z, dd = Math.hypot(ddx, ddz);
      if (dd > 2.2) { p.x = wp.x + ddx / dd * 2.2; p.z = wp.z + ddz / dd * 2.2; }
      local.grab.setTarget(p, dt);
    }
  }
  pointer.lx = e.clientX; pointer.ly = e.clientY; pointer.lastT = now;
});
addEventListener('pointerup', e => {
  if (e.button === 2) pointer.rightDrag = false;
  pointer.orbitDrag = false;
  if (local.grab && !local.grab.bot) releaseGrab();
});
renderer.domElement.addEventListener('wheel', e => {
  cam.dist = Math.max(3, Math.min(45, cam.dist * (1 + Math.sign(e.deltaY) * 0.08)));
}, { passive: true });
const keys = new Set();
addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT') return;
  keys.add(e.key.toLowerCase());
  if (e.key === 'Escape' && state.game) openPause();
});
addEventListener('keyup', e => keys.delete(e.key.toLowerCase()));

function startGrab(id, hitPoint, isBot = false) {
  const body = sim.bodies[id];
  const t = body.translation(), q = body.rotation();
  const qi = new THREE.Quaternion(q.x, q.y, q.z, q.w).invert();
  const local3 = new THREE.Vector3(hitPoint.x - t.x, hitPoint.y - t.y, hitPoint.z - t.z).applyQuaternion(qi);
  const g = new Grab(sim, id, [local3.x, local3.y, local3.z], { x: hitPoint.x, y: hitPoint.y, z: hitPoint.z });
  g.planeY = hitPoint.y;
  g.bot = isBot;
  local.grab = g;
  body.wakeUp();
  if (!local.touched.has(id) || !local.grabInfo || local.grabInfo.id !== id) {
    const b = sim.blocks[id];
    local.grabInfo = local.grabInfo && local.grabInfo.id === id ? local.grabInfo : {
      id, layer: b.layer, topLayer: sim.topLayer(), layerCount: sim.layerCount(b.layer), loadBearing: sim.isLoadBearing(id),
      shapeType: b.shape.type, start: performance.now(), steadySum: 0, steadyN: 0,
    };
  }
  local.touched.add(id);
  sim.beforeStep = dt => { if (local.grab) local.grab.apply(dt); };
}
function releaseGrab() {
  if (!local.grab) return;
  const g = local.grab;
  if (local.grabInfo && local.grabInfo.id === g.id) { local.grabInfo.steadySum += g.steadiness() * g.samples; local.grabInfo.steadyN += g.samples; }
  local.grab = null;
  sim.beforeStep = null;
}

function doTake(id) {
  const g = local.grab;
  if (g && g.id === id) releaseGrab();
  const b = sim.blocks[id];
  const info = local.grabInfo && local.grabInfo.id === id ? local.grabInfo : {
    id, layer: b.layer, topLayer: sim.topLayer(), layerCount: sim.layerCount(b.layer), loadBearing: false, shapeType: b.shape.type, start: local.turnStart, steadySum: 0, steadyN: 0,
  };
  const steadiness = info.steadyN ? info.steadySum / info.steadyN : 1;
  // recompute with the info captured when the block was still in place
  const sc = scoreFrom(info, steadiness);
  const fromPose = { p: meshes[id].position.clone(), q: meshes[id].quaternion.clone() };
  const res = sim.placeOnTop(id);
  sim.bodies[id].setEnabled(false);
  flying.set(id, { from: fromPose.p, fq: fromPose.q, to: new THREE.Vector3(res.pos.x, res.pos.y, res.pos.z), tq: new THREE.Quaternion(res.q[0], res.q[1], res.q[2], res.q[3]), t: 0 });
  local.phase = 'flying';
  local.taken = { id, points: sc.total, parts: sc.parts, layer: info.layer, support: info.layerCount <= 2, loadBearing: info.loadBearing, steadiness, time: (performance.now() - info.start) / 1000 };
  net.send({ t: 'take', turnNo: state.turn.turnNo, blockId: id, points: sc.total, parts: sc.parts, layer: info.layer, support: info.layerCount <= 2, loadBearing: info.loadBearing, steadiness, time: local.taken.time, place: { p: [res.pos.x, res.pos.y, res.pos.z], q: res.q } });
  showTakeToast(state.turn.activeId, sc, info.layer);
}
function scoreFrom(info, steadiness) {
  // score with the state captured while the block was still in place
  return scoreTake({ layer: info.layer, topLayer: info.topLayer, layerCount: info.layerCount, loadBearing: info.loadBearing,
    shapeType: info.shapeType, diff: state.game.diff, grav: state.turn.grav, steadiness });
}

function showTakeToast(by, sc, layer) {
  const label = by === net.id ? 'You' : playerName(by);
  const el = toast(`<div class="pts">+${sc.total}</div>${escapeHtml(label)} took a block from layer ${layer + 1}<div style="font-size:12px;opacity:.8">${sc.parts.filter(p => p[1] != null).map(p => escapeHtml(p[0]) + ' +' + p[1]).join(' &middot; ')}</div>`, playerColor(by), true);
  return el;
}

function sendPoses(force) {
  const now = performance.now();
  if (!force && now - local.lastSend < 66) return;
  local.lastSend = now;
  const out = [];
  for (const b of sim.blocks) {
    const body = sim.bodies[b.id];
    if (!body.isEnabled()) continue;
    const t = body.translation(), q = body.rotation();
    const prev = local.sent.get(b.id);
    if (!force && prev && Math.abs(prev[0] - t.x) < 0.002 && Math.abs(prev[1] - t.y) < 0.002 && Math.abs(prev[2] - t.z) < 0.002 &&
        Math.abs(prev[3] - q.x) < 0.002 && Math.abs(prev[4] - q.y) < 0.002 && Math.abs(prev[5] - q.z) < 0.002) continue;
    local.sent.set(b.id, [t.x, t.y, t.z, q.x, q.y, q.z]);
    out.push(b.id, +t.x.toFixed(3), +t.y.toFixed(3), +t.z.toFixed(3), +q.x.toFixed(4), +q.y.toFixed(4), +q.z.toFixed(4), +q.w.toFixed(4));
  }
  const aim = local.grab ? [+local.grab.target.x.toFixed(3), +local.grab.target.y.toFixed(3), +local.grab.target.z.toFixed(3)] : null;
  net.send({ t: 'poses', turnNo: state.turn.turnNo, b: out, held: local.grab ? local.grab.id : -1, aim, hover: local.hoverId });
}

function finishTurn(timeout) {
  local.phase = 'done';
  releaseGrab();
  sendPoses(true);
  net.send({ t: 'turnDone', turnNo: state.turn.turnNo, snapshot: sim.snapshot(), layerBase: sim.layerBase, topLayer: sim.topLayer(), timeout: !!timeout && !local.taken });
}

function runnerUpdate(dt) {
  const T = state.turn;
  if (local.phase === 'idle' || local.phase === 'done') return;
  // physics
  sim.step(dt);
  // bot brain
  if (local.bot && local.phase === 'pick') local.bot.update(dt);
  // timer
  if (local.phase === 'pick' && Date.now() > T.deadline) {
    releaseGrab();
    local.phase = 'settle'; local.settleT = 0; local.timedOut = true;
    toast(T.activeId === net.id ? 'Time is up.' : playerName(T.activeId) + ' ran out of time.', '#ffd6d6');
  }
  // any touched block fully out of the tower counts as taken
  if (local.phase === 'pick') {
    for (const id of local.touched) {
      const held = local.grab && local.grab.id === id;
      const b = sim.blocks[id], y = sim.bodies[id].translation().y;
      // fully out, or dropped out of the tower after being let go
      if (sim.isOut(id) || (!held && b.restY - y > 0.5)) { doTake(id); break; }
    }
  }
  // flying animation of the taken block to the top
  if (local.phase === 'flying') {
    const f = flying.get(local.taken.id);
    if (!f) { local.phase = 'settle'; }
    else if (f.t >= 1) {
      flying.delete(local.taken.id);
      const body = sim.bodies[local.taken.id];
      body.setEnabled(true); body.wakeUp();
      local.phase = 'settle'; local.settleT = 0;
    }
  }
  // collapse detection (blocks you touched may move freely)
  if (local.phase === 'pick' || local.phase === 'settle' || local.phase === 'flying') {
    const held = local.grab ? local.grab.id : -1;
    if (collapsedExcept(held)) {
      releaseGrab();
      local.phase = 'collapsing'; local.collapseT = 0;
      net.send({ t: 'collapse', turnNo: T.turnNo, gravityLabel: T.grav.label, topLayer: sim.topLayer() });
      for (const b of sim.bodies) b.wakeUp();
      return;
    }
  }
  if (local.phase === 'settle') {
    local.settleT += dt;
    if ((local.settleT > 1.2 && sim.allAsleep(-1)) || local.settleT > 3.5) finishTurn(local.timedOut);
  }
  if (local.phase === 'collapsing') {
    local.collapseT += dt;
    if (local.collapseT > 6) { local.phase = 'done'; }
  }
  sendPoses(false);
}
function collapsedExcept(heldId) {
  // ignore blocks the player is handling this turn, unless they fell all the way
  const saved = [];
  for (const id of local.touched) {
    if (local.taken && local.taken.id === id && local.phase !== 'pick') continue;
    const b = sim.blocks[id];
    saved.push([b, b.restY]);
    b.restY = null;
  }
  const c = sim.collapsed(heldId);
  for (const [b, y] of saved) b.restY = y;
  return c;
}

// ---------------------------------------------------------------------------
// Bots (run on the host's machine)
// ---------------------------------------------------------------------------
function makeBot(skill) {
  const d = sim.d;
  const prof = {
    easy: { speed: [d.safeSpeed * 0.9, d.safeSpeed * 2.2], careful: 0, riskTaste: 0.1, randomPick: 0.45, think: [0.8, 1.6] },
    normal: { speed: [d.safeSpeed * 0.55, d.safeSpeed * 0.95], careful: 0.5, riskTaste: 0.3, randomPick: 0.12, think: [1.2, 2.2] },
    hard: { speed: [d.safeSpeed * 0.4, d.safeSpeed * 0.7], careful: 1, riskTaste: 0.55, randomPick: 0, think: [1.4, 2.6] },
  }[skill] || {};
  const rnd = (a, b) => a + Math.random() * (b - a);
  const bot = {
    t: 0, mode: 'think', thinkT: rnd(...prof.think), tries: 0, tried: new Set(), id: -1, dir: null, start: null, dist: 0,
    speed: rnd(...prof.speed), pause: 0, lastMoved: 0, stuckT: 0, hoverList: [], hoverT: 0,
    choose() {
      const cands = sim.blocks.filter(b => sim.isAllowed(b.id) && !bot.tried.has(b.id) && sim.layerCount(b.layer) >= 2);
      if (!cands.length) return null;
      const scored = cands.map(b => {
        const lb = sim.isLoadBearing(b.id);
        const cnt = sim.layerCount(b.layer);
        const pts = sim.previewScore(b.id, 1).total;
        // danger estimate
        let danger = lb ? (cnt <= 2 ? 0.95 : b.slot === 1 ? 0.35 : 0.55) : 0.08;
        if (b.shape.type === 'log') danger += 0.15;
        if (b.shape.type === 'dumbbell' || b.shape.type === 'stair') danger -= 0.03;
        return { b, lb, pts, danger };
      });
      if (Math.random() < prof.randomPick) return scored[(Math.random() * scored.length) | 0].b;
      let best = null, bestV = -1e9;
      for (const s of scored) {
        const v = s.pts * prof.riskTaste - s.danger * 100 + Math.random() * 12;
        if (v > bestV) { bestV = v; best = s; }
      }
      return best.b;
    },
    begin() {
      const b = bot.choose();
      if (!b) { bot.mode = 'giveup'; return; }
      bot.id = b.id; bot.tried.add(b.id);
      const body = sim.bodies[b.id];
      const t = body.translation(), q = body.rotation();
      const yaw = 2 * Math.atan2(q.y, q.w);
      const sgn = Math.random() < 0.5 ? 1 : -1;
      bot.dir = { x: Math.cos(yaw) * sgn, z: -Math.sin(yaw) * sgn };
      const top = shapeTop(b.shape);
      const hp = { x: t.x, y: t.y + top * 0.6, z: t.z };
      startGrab(b.id, hp, true);
      bot.start = { ...hp }; bot.dist = 0; bot.stuckT = 0; bot.lastMoved = 0;
      bot.mode = 'pull';
    },
    update(dt) {
      bot.t += dt;
      if (bot.mode === 'think') {
        bot.hoverT -= dt;
        if (bot.hoverT <= 0) {
          const c = sim.blocks.filter(b => sim.isAllowed(b.id));
          local.hoverId = c.length ? c[(Math.random() * c.length) | 0].id : -1;
          bot.hoverT = 0.35;
        }
        bot.thinkT -= dt;
        if (bot.thinkT <= 0) bot.begin();
        return;
      }
      if (bot.mode !== 'pull' || !local.grab) return;
      local.hoverId = bot.id;
      const motion = sim.maxMotion(bot.id);
      if (prof.careful && motion > 0.25) bot.pause = 0.35 * prof.careful;
      if (bot.pause > 0) { bot.pause -= dt; local.grab.setTarget(local.grab.target, dt); return; }
      const sp = bot.speed * (0.85 + Math.random() * 0.3);
      bot.dist += sp * dt;
      const wob = (Math.random() - 0.5) * 0.02 * (prof.careful ? 0.5 : 2);
      local.grab.setTarget({ x: bot.start.x + bot.dir.x * bot.dist + wob, y: bot.start.y, z: bot.start.z + bot.dir.z * bot.dist + wob }, dt);
      // stuck detection: block far behind the target
      const wp = local.grab.worldPoint();
      const lag = Math.hypot(local.grab.target.x - wp.x, local.grab.target.z - wp.z);
      if (lag > 0.5) bot.stuckT += dt; else bot.stuckT = Math.max(0, bot.stuckT - dt);
      if (bot.stuckT > 1.4 && bot.tries < 3) {
        // give up on this one and try another
        bot.tries++;
        local.grab.setTarget(wp, dt);
        releaseGrab();
        local.touched.delete(bot.id);
        local.grabInfo = null;
        bot.mode = 'think'; bot.thinkT = 0.8;
      }
    },
  };
  return bot;
}

// ---------------------------------------------------------------------------
// Spectator side
// ---------------------------------------------------------------------------
function onPoses(m) {
  if (!state.turn || m.turnNo !== state.turn.turnNo || amRunner()) return;
  const b = m.b;
  for (let i = 0; i < b.length; i += 8) {
    const id = b[i];
    if (flying.has(id)) continue;
    poseTarget.set(id, { p: new THREE.Vector3(b[i + 1], b[i + 2], b[i + 3]), q: new THREE.Quaternion(b[i + 4], b[i + 5], b[i + 6], b[i + 7]) });
  }
  local.remoteHeld = m.held; local.remoteAim = m.aim; local.remoteHover = m.hover;
}
function onRemoteTake(m) {
  if (!state.turn || m.turnNo !== state.turn.turnNo) return;
  const mesh = meshes[m.blockId];
  flying.set(m.blockId, { from: mesh.position.clone(), fq: mesh.quaternion.clone(), to: new THREE.Vector3(...m.place.p), tq: new THREE.Quaternion(...m.place.q), t: 0 });
  poseTarget.set(m.blockId, { p: new THREE.Vector3(...m.place.p), q: new THREE.Quaternion(...m.place.q) });
  showTakeToast(m.by, { total: m.points, parts: m.parts || [] }, sim.blocks[m.blockId].layer);
}
function spectatorUpdate(dt) {
  const k = 1 - Math.exp(-dt * 14);
  for (const [id, tgt] of poseTarget) {
    if (flying.has(id)) continue;
    const m = meshes[id];
    m.position.lerp(tgt.p, k);
    m.quaternion.slerp(tgt.q, k);
  }
}

function onCollapse(m) {
  const by = m.by;
  const txt = by === net.id ? 'You toppled the tower' : playerName(by) + ' toppled the tower';
  $('bannerText').innerHTML = 'TIMBER!<small></small>';
  $('bannerText').querySelector('small').textContent = txt;
  $('banner').classList.add('show');
  $('hWho').textContent = 'The tower has fallen';
  $('hWhat').textContent = 'Calculating results...';
  local.hoverId = -1;
  // pull the camera back for the drama
  cam.dist = Math.min(45, cam.dist * 1.25);
  if (!amRunner()) {
    // keep interpolating towards streamed poses
  }
}

function onGameOver(m) {
  $('banner').classList.remove('show');
  state.over = m;
  setTimeout(() => renderStats(m), 400);
}

function fmtTime(s) { s = Math.round(s); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
function renderStats(m) {
  show('stats');
  $('hud').classList.remove('show');
  view.style.display = 'block';
  const list = m.stats;
  const win = list.find(s => s.id === m.winnerId);
  const crash = list.find(s => s.id === m.crashedBy);
  $('stTitle').textContent = win ? (win.id === net.id ? 'You win' : win.nick + ' wins') : 'Results';
  $('stSub').textContent = (crash ? (crash.id === net.id ? 'You' : crash.nick) + ' toppled the tower in round ' + m.rounds + '. ' : '') + DIFFICULTY[m.diff].label + ' difficulty, ' + fmtTime(m.duration) + ' played.';
  const cards = [];
  const rnd = () => ((Math.random() * 2 - 1) * 1.6).toFixed(1) + 'deg';
  const best = [...list].sort((a, b) => b.best - a.best)[0];
  const steady = list.filter(s => s.avgSteady != null).sort((a, b) => b.avgSteady - a.avgSteady)[0];
  const deepest = list.filter(s => s.deepest != null).sort((a, b) => a.deepest - b.deepest)[0];
  const fastest = list.filter(s => s.avgTime != null).sort((a, b) => a.avgTime - b.avgTime)[0];
  const supports = [...list].sort((a, b) => b.supports - a.supports)[0];
  cards.push(['#ffe156', 'Winner', win ? win.nick : 'Nobody', win ? win.points + ' points' : '']);
  if (crash) cards.push(['#ff6b6b', 'Toppled the tower', crash.nick, m.gravityLabel ? 'Under ' + m.gravityLabel.toLowerCase() : 'Minus 25 points']);
  if (best && best.best > 0) cards.push(['#ffb84d', 'Riskiest pull', best.nick, '+' + best.best + ' from layer ' + (best.bestLayer + 1)]);
  if (deepest) cards.push(['#7b6bff', 'Deepest pull', deepest.nick, 'Layer ' + (deepest.deepest + 1) + ' from the bottom']);
  if (steady) cards.push(['#6bd968', 'Steadiest hand', steady.nick, Math.round(steady.avgSteady * 100) + '% steadiness']);
  if (fastest) cards.push(['#4dc9ff', 'Quickest hands', fastest.nick, fastest.avgTime.toFixed(1) + ' s per pull']);
  if (supports && supports.supports > 0) cards.push(['#ff8fc7', 'Most last supports', supports.nick, supports.supports + ' taken']);
  cards.push(['#e9d8ff', 'Tower', m.finalLevels + ' levels', 'Started at ' + m.startLevels + ', ' + m.totalTakes + ' blocks moved']);
  cards.push(['#5ee0c8', 'Rounds survived', String(Math.max(0, m.rounds - (crash ? 1 : 0))), 'Game lasted ' + fmtTime(m.duration)]);
  $('stCards').innerHTML = cards.map((c, i) => `<div class="card" style="--c:${c[0]};--r:${rnd()};animation-delay:${i * 60}ms"><div class="k">${c[1]}</div><div class="v">${escapeHtml(c[2])}</div><div class="s">${escapeHtml(c[3])}</div></div>`).join('');
  const rows = list.map((s, i) => `<tr class="${s.id === m.winnerId ? 'win' : ''} ${s.crashed ? 'crash' : ''}">
    <td class="medal">${i + 1}</td>
    <td><span class="sw" style="display:inline-block;width:12px;height:12px;border:2px solid #2b2140;border-radius:3px;background:${s.color};margin-right:6px"></span>${escapeHtml(s.nick)}${s.isBot ? ' <span style="opacity:.6">(bot)</span>' : ''}${s.crashed ? ' <span class="risk" style="background:#ff6b6b">Toppled</span>' : ''}</td>
    <td><b>${s.points}</b></td><td>${s.takes}</td><td>${s.best ? '+' + s.best : '-'}</td><td>${s.deepest != null ? s.deepest + 1 : '-'}</td>
    <td>${s.loadBearing}</td><td>${s.supports}</td><td>${s.avgSteady != null ? Math.round(s.avgSteady * 100) + '%' : '-'}</td><td>${s.avgTime != null ? s.avgTime.toFixed(1) + ' s' : '-'}</td><td>${s.penalties ? '-' + s.penalties : '0'}</td></tr>`).join('');
  $('stTable').innerHTML = `<tr><th>#</th><th>Player</th><th>Points</th><th>Blocks</th><th>Best</th><th>Deepest layer</th><th>Load-bearing</th><th>Last supports</th><th>Steadiness</th><th>Avg time</th><th>Penalties</th></tr>` + rows;
  const isHost = state.lobby && state.lobby.hostId === net.id;
  $('btnAgain').style.display = isHost ? '' : 'none';
  $('stWait').textContent = isHost ? '' : 'The host can start another game.';
}
$('btnAgain').onclick = () => {
  const solo = state.lobby && state.lobby.solo;
  net.send({ t: 'backToLobby' });
  if (solo) setTimeout(() => net.send({ t: 'start' }), 150);
};
$('btnStatsMenu').onclick = () => { net.send({ t: 'leave' }); endGameView(); show('menu'); };

function endGameView() {
  state.game = null; state.turn = null;
  view.style.display = 'none';
  $('hud').classList.remove('show');
  $('banner').classList.remove('show');
  if (state.lobby && !state.lobby.solo) { show('lobby'); onLobby(state.lobby); }
}

// ---------------------------------------------------------------------------
// Overlay, toasts
// ---------------------------------------------------------------------------
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function toast(html, color, raw) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.style.setProperty('--c', color || '#fff');
  if (raw) t.innerHTML = html; else t.textContent = html;
  const box = state.game ? $('toasts') : document.body;
  if (!state.game) { t.style.position = 'fixed'; t.style.bottom = '20px'; t.style.left = '50%'; t.style.transform = 'translateX(-50%)'; t.style.zIndex = 20; }
  box.appendChild(t);
  setTimeout(() => t.remove(), 3700);
  return t;
}
function overlay(title, text, btns) {
  $('ovTitle').textContent = title; $('ovText').textContent = text;
  const box = $('ovBtns'); box.innerHTML = '';
  for (const [label, c, fn] of btns) {
    const b = document.createElement('button'); b.className = 'blk'; b.style.setProperty('--c', c); b.textContent = label;
    b.onclick = () => { $('overlay').classList.remove('show'); fn(); };
    box.appendChild(b);
  }
  $('overlay').classList.add('show');
}
function openPause() {
  overlay('Menu', 'The game keeps running while this is open.', [
    ['Resume', '#eee', () => {}],
    ['Leave Game', '#ff6b6b', () => { net.send({ t: 'leave' }); endGameView(); show('menu'); }],
  ]);
}
$('hMenuBtn').onclick = openPause;

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------
let last = performance.now();
const tmpC = new THREE.Color();
function hoverInfo(id) {
  const box = $('hInfo');
  if (id < 0 || !sim || !humanTurn() || local.phase !== 'pick') { box.style.display = 'none'; return; }
  const b = sim.blocks[id];
  box.style.display = 'block';
  if (!sim.isAllowed(id)) {
    box.innerHTML = `<div class="big">Layer ${b.layer + 1}</div>Blocks in the top layers cannot be taken.`;
    return;
  }
  const lb = sim.isLoadBearing(id), cnt = sim.layerCount(b.layer);
  const sc = sim.previewScore(id, 1);
  const rk = riskLabel(sc.total);
  const rc = { Low: '#6bd968', Medium: '#ffe156', High: '#ffb84d', Extreme: '#ff6b6b' }[rk];
  const shapeName = SHAPE_NAMES[b.shape.type] || 'Block';
  box.innerHTML = `<div class="big">Up to ${sc.total} points</div>
    Layer ${b.layer + 1} of ${sim.topLayer() + 1} &middot; ${shapeName}<br>
    ${cnt <= 2 ? 'Last support of its layer' : lb ? 'Load-bearing, likely tight' : 'Loose, carries no weight'}<br>
    Risk <span class="risk" style="background:${rc}">${rk}</span>`;
}
function frame() {
  requestAnimationFrame(frame);
  const now = performance.now();
  const dt = Math.min(1 / 30, (now - last) / 1000);
  last = now;
  if (!state.game || !sim) { if (view.style.display === 'block') renderer.render(scene, camera); return; }
  // keyboard camera
  if (keys.has('a')) cam.yaw -= dt * 1.4;
  if (keys.has('d')) cam.yaw += dt * 1.4;
  if (keys.size) cam.manualAt = now;
  if (keys.has('w')) cam.ty = Math.min(towerTopY() + 2, cam.ty + dt * 4);
  if (keys.has('s')) cam.ty = Math.max(0.5, cam.ty - dt * 4);
  if (keys.has('q')) cam.dist = Math.min(45, cam.dist + dt * 6);
  if (keys.has('e')) cam.dist = Math.max(3, cam.dist - dt * 6);

  if (amRunner()) { runnerUpdate(dt); syncMeshesFromSim(); }
  else spectatorUpdate(dt);

  // flying blocks
  for (const [id, f] of flying) {
    f.t = Math.min(1, f.t + dt / 0.75);
    const e = f.t < 0.5 ? 2 * f.t * f.t : 1 - Math.pow(-2 * f.t + 2, 2) / 2;
    const m = meshes[id];
    m.position.lerpVectors(f.from, f.to, e);
    m.position.y += Math.sin(f.t * Math.PI) * 1.2;
    m.quaternion.slerpQuaternions(f.fq, f.tq, e);
    if (!amRunner() && f.t >= 1) flying.delete(id);
  }

  // hover highlight
  let hov = -1;
  if (humanTurn() && local.phase === 'pick' && !pointer.orbitDrag && !pointer.rightDrag) {
    if (local.grab) hov = local.grab.id;
    else { const h = pick(pointer.x, pointer.y); hov = h ? h.object.userData.id : -1; }
    local.hoverId = hov;
  } else if (amRunner()) hov = local.hoverId;
  else hov = local.remoteHeld >= 0 ? local.remoteHeld : local.remoteHover;
  for (const m of meshes) {
    const id = m.userData.id;
    const isH = id === hov;
    const allowed = isH && sim.isAllowed(id);
    const target = isH ? (allowed ? 1 : -1) : 0;
    m.userData.h = (m.userData.h || 0) + (target - (m.userData.h || 0)) * 0.25;
    const h = m.userData.h;
    if (h > 0.01) m.material.emissive.setRGB(h * 0.35, h * 0.32, h * 0.2);
    else if (h < -0.01) m.material.emissive.setRGB(-h * 0.45, 0, 0);
    else m.material.emissive.setRGB(0, 0, 0);
    const s = 1 + Math.max(0, h) * 0.035;
    m.scale.set(s, s, s);
  }
  hoverInfo(humanTurn() ? hov : -1);

  // hand marker
  let aim = null, held = -1;
  if (local.grab) { aim = local.grab.target; held = local.grab.id; }
  else if (!amRunner() && local.remoteAim && local.remoteHeld >= 0) { aim = { x: local.remoteAim[0], y: local.remoteAim[1], z: local.remoteAim[2] }; held = local.remoteHeld; }
  if (aim && held >= 0) {
    aimMarker.visible = aimLine.visible = true;
    aimMarker.position.set(aim.x, aim.y, aim.z);
    const pa = aimLineGeo.attributes.position;
    const bp = meshes[held].position;
    pa.setXYZ(0, aim.x, aim.y, aim.z); pa.setXYZ(1, bp.x, bp.y + 0.15, bp.z); pa.needsUpdate = true;
  } else aimMarker.visible = aimLine.visible = false;

  // steadiness meter
  const sh = local.grab && !local.grab.bot && humanTurn();
  $('hSteady').style.display = sh ? 'block' : 'none';
  if (sh) {
    const r = Math.min(1, local.grab.speed / (sim.d.safeSpeed * 2));
    $('hNeedle').style.left = (r * 100) + '%';
    $('hSteadyTxt').textContent = local.grab.speed > sim.d.safeSpeed ? 'Too fast, your hand is shaking' : 'Steady';
  }
  // timer
  if (state.turn && local.phase !== 'collapsing') {
    const left = Math.max(0, state.turn.deadline - Date.now());
    const frac = left / (state.turn.timer * 1000);
    const bar = $('hTime');
    bar.style.width = (frac * 100) + '%';
    bar.style.background = frac < 0.25 ? '#ff6b6b' : frac < 0.5 ? '#ffe156' : '#6bd968';
  }
  // decor
  const tt = now / 1000;
  for (const m of deco.children) { m.rotation.x += m.userData.spin.x * dt; m.rotation.y += m.userData.spin.y * dt; m.position.y += Math.sin(tt + m.userData.bob) * dt * 0.3; }
  // follow the block being pulled unless the camera was moved by hand recently
  if (held >= 0 && now - (cam.manualAt || 0) > 2500) {
    const fy = meshes[held].position.y;
    cam.ty += (Math.max(0.5, fy) - cam.ty) * Math.min(1, dt * 1.5);
  }
  updateCamera(dt);
  renderer.render(scene, camera);
}
requestAnimationFrame(frame);
net.connect();
window.__topple = { state, local, get sim() { return sim; }, net, cam, camera, get meshes() { return meshes; },
  project(id, lx = 0, ly = 0.15) {
    const m = meshes[id]; const v = new THREE.Vector3(lx, ly, 0).applyQuaternion(m.quaternion).add(m.position).project(camera);
    return { x: (v.x + 1) / 2 * innerWidth, y: (1 - v.y) / 2 * innerHeight };
  },
  pickAt(x, y) { const h = pick(x, y); return h ? h.object.userData.id : -1; },
  projectWorld(x, y, z) { const v = new THREE.Vector3(x, y, z).project(camera); return { x: (v.x + 1) / 2 * innerWidth, y: (1 - v.y) / 2 * innerHeight }; },
};
