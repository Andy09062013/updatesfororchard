// Shared tower generation, rules, scoring and physics helpers.
// Pure ES module: used by the browser client and by Node tests.

export const SLOT = 0.5;          // spacing between the three blocks of a layer
export const MAX_PLAYERS = 8;

export const DIFFICULTY = {
  easy: {
    label: 'Easy', baseLevels: 12, mult: 1.0,
    hVar: 0.0, sidesHighChance: 0.55, dip: 0.02, wedgeChance: 0, logChance: 0,
    yawJitter: 0.006, lenMin: 1.5, lenMax: 1.5, width: [0.475, 0.485],
    gravMag: [0.85, 1.05], gravTilt: 0, wobble: 0,
    safeSpeed: 2.6, tremor: 0.7, friction: 0.62,
    sideShapes: { box: 2, hex: 2, octo: 2, ladder: 2, crystal: 1.5, bridge: 1 },
    midPartial: { lowered: 3, stair: 1, dumbbell: 0.6 },
  },
  normal: {
    label: 'Normal', baseLevels: 14, mult: 1.25,
    hVar: 0.02, sidesHighChance: 0.45, dip: 0.025, wedgeChance: 0.08, logChance: 0,
    yawJitter: 0.012, lenMin: 1.42, lenMax: 1.56, width: [0.465, 0.485],
    gravMag: [0.75, 1.2], gravTilt: 1.0, wobble: 0,
    safeSpeed: 1.7, tremor: 1.05, friction: 0.58,
    sideShapes: { box: 1, hex: 2, octo: 2, ladder: 2, crystal: 2, bridge: 1.5 },
    midPartial: { lowered: 2, dumbbell: 1.2, stair: 1.2 },
  },
  hard: {
    label: 'Hard', baseLevels: 16, mult: 1.5,
    hVar: 0.035, sidesHighChance: 0.35, dip: 0.04, wedgeChance: 0.14, logChance: 0.07,
    yawJitter: 0.02, lenMin: 1.36, lenMax: 1.6, width: [0.455, 0.485],
    gravMag: [0.65, 1.35], gravTilt: 1.8, wobble: 0.6,
    safeSpeed: 1.2, tremor: 1.3, friction: 0.55,
    sideShapes: { box: 0.4, hex: 2, octo: 2, ladder: 1.5, crystal: 2.2, bridge: 2 },
    midPartial: { lowered: 1, dumbbell: 2, stair: 2 },
  },
};

// Tower height grows faster with every extra person.
export function levelsFor(nPlayers, diff) {
  const d = DIFFICULTY[diff] || DIFFICULTY.normal;
  const k = Math.max(0, nPlayers - 1);
  return d.baseLevels + Math.round(2.5 * k + 0.6 * k * k);
}

export function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hslToHex(h, s, l) {
  const k = n => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const to = x => Math.round(x * 255).toString(16).padStart(2, '0');
  return '#' + to(f(0)) + to(f(8)) + to(f(4));
}

const Q_ROT_Y90 = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
function yawQuat(yaw) { return [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)]; }

// Layer orientation: even layers run along X (slots offset in Z), odd along Z.
export function slotPos(layer, slot) {
  const off = (slot - 1) * SLOT;
  return layer % 2 === 0 ? [0, 0, off] : [off, 0, 0];
}
export function layerYaw(layer) { return layer % 2 === 0 ? 0 : Math.PI / 2; }

export const SHAPE_NAMES = {
  box: 'Plain block', hex: 'Hex rod', crystal: 'Crystal', octo: 'Octagon rod', wedge: 'Wedge', bridge: 'Bridge',
  dumbbell: 'Dumbbell', ladder: 'Ladder', stair: 'Step', log: 'Round log',
};

// Shape heights: the block's body origin sits at the centre of its bottom face.
export function shapeTop(shape) {
  if (shape.type === 'log') return shape.r * 2;
  if (shape.type === 'wedge') return Math.max(shape.h, shape.h2);
  return shape.h;
}
export function shapeWidth(shape) { return shape.w || shape.r * 2; }

// Physical parts of every shape, in the body frame (long axis X, width Z, bottom at y = 0).
// The same parts build the colliders and the visible mesh, so what you see is what collides.
export function shapeParts(s) {
  const { l, w, h } = s;
  const box = (hx, hy, hz, x, y, z) => ({ k: 'box', hx, hy, hz, t: [x, y, z] });
  const prism = (sec, x0, x1, extra = []) => {
    const pts = [];
    for (const x of [x0, x1]) for (const [z, y] of sec) pts.push([x, y, z]);
    return { k: 'hull', pts: pts.concat(extra) };
  };
  switch (s.type) {
    case 'log': return [{ k: 'cyl', r: s.r, hl: l / 2, t: [0, s.r, 0] }];
    case 'wedge': return [{ k: 'hull', pts: boxGeomData(s) }];
    case 'hex': {
      const a = w * 0.27;
      return [prism([[-a, 0], [a, 0], [w / 2, h / 2], [a, h], [-a, h], [-w / 2, h / 2]], -l / 2, l / 2)];
    }
    case 'crystal': {
      const a = w * 0.27, tip = Math.max(0.04, Math.min(0.17, l / 2 - 0.63)); // keep the flat top wide enough to carry the layer above
      return [prism([[-a, 0], [a, 0], [w / 2, h / 2], [a, h], [-a, h], [-w / 2, h / 2]], -l / 2 + tip, l / 2 - tip,
        [[-l / 2, h / 2, 0], [l / 2, h / 2, 0]])];
    }
    case 'octo': {
      const c = w * 0.3, cy = h * 0.3;
      return [prism([[-c, 0], [c, 0], [w / 2, cy], [w / 2, h - cy], [c, h], [-c, h], [-w / 2, h - cy], [-w / 2, cy]], -l / 2, l / 2)];
    }
    case 'bridge': {
      const slab = h * 0.45, legL = 0.22, legH = h - slab;
      return [
        box(l / 2, slab / 2, w / 2, 0, h - slab / 2, 0),
        box(legL / 2, legH / 2, w * 0.45, -(l / 2 - legL / 2), legH / 2, 0),
        box(legL / 2, legH / 2, w * 0.45, l / 2 - legL / 2, legH / 2, 0),
      ];
    }
    case 'dumbbell': {
      const cap = 0.3;
      return [
        box(cap / 2, h / 2, w / 2, -(l / 2 - cap / 2), h / 2, 0),
        box(cap / 2, h / 2, w / 2, l / 2 - cap / 2, h / 2, 0),
        box(l / 2 - cap, h * 0.2, w * 0.24, 0, h / 2, 0),
      ];
    }
    case 'ladder': {
      const rail = w * 0.14, parts = [];
      parts.push(box(l / 2, h / 2, rail, 0, h / 2, -(w / 2 - rail)));
      parts.push(box(l / 2, h / 2, rail, 0, h / 2, w / 2 - rail));
      for (const f of [-0.3, -0.1, 0.1, 0.3]) parts.push(box(0.045, h * 0.18, w / 2 - rail * 2 + 0.005, f * l, h * 0.5, 0));
      return parts;
    }
    case 'stair': {
      const sg = s.flip ? -1 : 1, lo = h - s.dip;
      return [box(l / 4, h / 2, w / 2, sg * l / 4, h / 2, 0), box(l / 4, lo / 2, w / 2, -sg * l / 4, lo / 2, 0)];
    }
    default: return [box(l / 2, h / 2, w / 2, 0, h / 2, 0)];
  }
}
function pickWeighted(r, table) {
  let tot = 0;
  for (const k in table) tot += table[k];
  let x = r() * tot;
  for (const k in table) { x -= table[k]; if (x <= 0) return k; }
  return Object.keys(table)[0];
}

export function genTower(seed, nPlayers, diff) {
  const d = DIFFICULTY[diff] || DIFFICULTY.normal;
  const r = rng(seed);
  const levels = levelsFor(nPlayers, diff);
  const blocks = [];
  const layerBase = [];
  let base = 0;
  const hue0 = r() * 360;
  let prevPattern = 'flat';
  for (let L = 0; L < levels; L++) {
    layerBase[L] = base;
    const H = 0.3 + (r() * 2 - 1) * d.hVar;           // layer's load-bearing height
    let pattern = 'flat';
    if (L >= 2 && L < levels - 1) {
      const x = r();
      if (x < d.logChance) pattern = prevPattern === 'flat' || prevPattern === 'sides-flat' ? 'log' : 'sides';
      else if (x < d.logChance + d.wedgeChance) pattern = 'wedge';
      else if (x < d.logChance + d.wedgeChance + d.sidesHighChance) pattern = 'sides';
    }
    for (let s = 0; s < 3; s++) {
      const len = d.lenMin + r() * (d.lenMax - d.lenMin);
      const w = d.width[0] + r() * (d.width[1] - d.width[0]);
      let shape;
      // Sides always keep a flat top at the layer height so the layer above has two support lines.
      // The middle may be lowered or partial (dumbbell, step), which makes it loose.
      if (pattern === 'log' && s === 1) {
        shape = { type: 'log', r: H / 2, l: len, w: H };
      } else if (pattern === 'wedge' && s !== 1) {
        // Sides slope down towards the middle: the layer above rests on the two outer edges.
        const drop = 0.025 + r() * 0.025;
        // wedge local z: -w/2 .. +w/2, heights h (at -z) and h2 (at +z); slot 0's outer edge is -z
        shape = s === 0 ? { type: 'wedge', l: len, w, h: H, h2: H - drop }
                        : { type: 'wedge', l: len, w, h: H - drop, h2: H };
      } else if ((pattern === 'sides' || pattern === 'wedge') && s === 1) {
        const kind = L < 1 ? 'lowered' : pickWeighted(r, d.midPartial);
        if (kind === 'lowered') shape = { type: pickWeighted(r, d.sideShapes), l: len, w, h: H - d.dip * (0.5 + r() * 0.5) };
        else if (kind === 'stair') shape = { type: 'stair', l: len, w, h: H, dip: 0.05 + r() * 0.05, flip: r() < 0.5 };
        else shape = { type: 'dumbbell', l: len, w, h: H };
      } else {
        shape = { type: pickWeighted(r, d.sideShapes), l: len, w, h: H };
      }
      const hue = (hue0 + r() * 360) % 360;
      shape.color = hslToHex(hue, 0.55 + r() * 0.3, 0.52 + r() * 0.14);
      const p = slotPos(L, s);
      p[1] = base;
      const yaw = layerYaw(L) + (r() * 2 - 1) * d.yawJitter;
      blocks.push({ id: blocks.length, layer: L, slot: s, shape, p, q: yawQuat(yaw) });
    }
    // remember what the next layer will rest on (logs roll off slopes and partial middles)
    const mid = blocks[blocks.length - 2].shape.type;
    prevPattern = pattern === 'sides' ? (mid === 'dumbbell' || mid === 'stair' ? 'sides-partial' : 'sides-flat') : pattern;
    base += H;
  }
  return { blocks, levels, layerBase };
}

// Gravity changes every round. Deterministic so every client agrees.
export function gravityFor(seed, round, diff, levels = 20) {
  const d = DIFFICULTY[diff] || DIFFICULTY.normal;
  // Taller towers get gentler tilts, otherwise they could never survive a round.
  const hs = levels > 32 ? 0 : Math.min(1, 20 / Math.max(1, levels));
  const ws = levels > 40 ? 0 : Math.min(1, 20 / Math.max(1, levels));
  if (round <= 1) return { g: [0, -9.81, 0], mag: 1, tilt: 0, dir: 0, wobble: 0, label: 'Standard Gravity' };
  const r = rng((seed ^ (round * 2654435761)) >>> 0);
  const mag = d.gravMag[0] + r() * (d.gravMag[1] - d.gravMag[0]);
  const tilt = d.gravTilt > 0 && r() < 0.6 ? (0.3 + r() * 0.7) * d.gravTilt * hs : 0;
  const dir = r() * Math.PI * 2;
  const wobble = tilt === 0 && d.wobble > 0 && r() < 0.5 ? d.wobble * ws : 0;
  const t = tilt * Math.PI / 180;
  const g = [Math.sin(t) * Math.cos(dir) * 9.81 * mag, -Math.cos(t) * 9.81 * mag, Math.sin(t) * Math.sin(dir) * 9.81 * mag];
  let label = mag < 0.9 ? 'Low Gravity' : mag > 1.1 ? 'Heavy Gravity' : 'Standard Gravity';
  if (tilt > 0) label += ', Tilted ' + tilt.toFixed(2) + '°';
  if (wobble) label += ', Unstable';
  return { g, mag, tilt, dir, wobble, label };
}
export function gravityMult(grav) {
  let m = 1;
  if (grav.mag > 1.1) m += 0.15;
  if (grav.mag < 0.85) m += 0.05;
  if (grav.tilt > 0) m += 0.1 + grav.tilt * 0.05;
  if (grav.wobble) m += 0.1;
  return m;
}

export function riskLabel(points) {
  if (points >= 75) return 'Extreme';
  if (points >= 50) return 'High';
  if (points >= 28) return 'Medium';
  return 'Low';
}

// info: { layer, topLayer, layerCount, loadBearing, shapeType, diff, grav, steadiness }
export function scoreTake(info) {
  const d = DIFFICULTY[info.diff] || DIFFICULTY.normal;
  const parts = [['Block taken', 10]];
  const above = Math.max(0, info.topLayer - info.layer);
  const depth = Math.round(40 * Math.pow(above / Math.max(1, info.topLayer), 1.15));
  if (depth > 0) parts.push(['Depth (' + above + ' layers above)', depth]);
  if (info.layerCount <= 2) parts.push(['Last support of its layer', 35]);
  else if (info.loadBearing) parts.push(['Load-bearing block', 15]);
  if (info.shapeType !== 'box') parts.push(['Weird shape', 8]);
  if (info.steadiness != null) {
    const st = Math.round(10 * Math.max(0, Math.min(1, info.steadiness)));
    if (st > 0) parts.push(['Steady hand', st]);
  }
  const raw = parts.reduce((a, p) => a + p[1], 0);
  const gm = gravityMult(info.grav || { mag: 1, tilt: 0 });
  const total = Math.round(raw * d.mult * gm);
  if (d.mult !== 1) parts.push(['Difficulty x' + d.mult.toFixed(2), null]);
  if (gm !== 1) parts.push(['Gravity x' + gm.toFixed(2), null]);
  return { total, parts };
}

// ---------------------------------------------------------------------------
// Physics (Rapier). R is the initialised RAPIER module.
// ---------------------------------------------------------------------------

export function boxGeomData(shape) {
  // returns vertex list for wedge hull (local frame, long axis X, width Z)
  const hl = shape.l / 2, hw = shape.w / 2;
  return [
    [-hl, 0, -hw], [hl, 0, -hw], [-hl, 0, hw], [hl, 0, hw],
    [-hl, shape.h, -hw], [hl, shape.h, -hw], [-hl, shape.h2, hw], [hl, shape.h2, hw],
  ];
}

export class TowerSim {
  constructor(R, tower, diff) {
    this.R = R;
    this.diff = diff;
    this.d = DIFFICULTY[diff] || DIFFICULTY.normal;
    this.world = new R.World({ x: 0, y: -9.81, z: 0 });
    this.world.numSolverIterations = 10;
    this.world.timestep = 1 / 120;
    this.bodies = [];
    this.blocks = tower.blocks.map(b => ({ ...b, shape: { ...b.shape } }));
    this.layerBase = tower.layerBase.slice();
    this.levels = tower.levels;
    this.grav = { g: [0, -9.81, 0], mag: 1, tilt: 0, wobble: 0 };
    this.time = 0;
    const ground = this.world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0));
    this.world.createCollider(R.ColliderDesc.cuboid(30, 0.5, 30).setFriction(0.8), ground);
    for (const b of this.blocks) this._makeBody(b);
  }
  _makeBody(b) {
    const R = this.R, s = b.shape;
    const desc = R.RigidBodyDesc.dynamic()
      .setTranslation(b.p[0], b.p[1], b.p[2])
      .setRotation({ x: b.q[0], y: b.q[1], z: b.q[2], w: b.q[3] })
      .setLinearDamping(0.05).setAngularDamping(0.15).setCanSleep(true);
    const body = this.world.createRigidBody(desc);
    body.colliders = [];
    for (const part of shapeParts(s)) {
      let cd;
      if (part.k === 'cyl') {
        cd = R.ColliderDesc.cylinder(part.hl, part.r).setTranslation(...part.t)
          .setRotation({ x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 });
      } else if (part.k === 'hull') {
        // A tiny fixed jitter avoids a hull-builder failure with perfectly coplanar points.
        const pts = part.pts.map((q, i) => q.map((v, j) => v + (((i * 7 + j * 13) % 11) / 11 - 0.5) * 2e-4));
        cd = R.ColliderDesc.convexHull(new Float32Array(pts.flat()));
      } else {
        cd = R.ColliderDesc.cuboid(part.hx, part.hy, part.hz).setTranslation(...part.t);
      }
      cd.setFriction(this.d.friction).setRestitution(0).setDensity(this.densityFor(b.layer));
      body.colliders.push(this.world.createCollider(cd, body));
    }
    this.bodies[b.id] = body;
    body.sleep();
    return body;
  }
  // Heavier blocks lower down keep very tall stacks numerically stable.
  densityFor(layer) { return Math.pow(1.06, Math.max(0, this.levels + 6 - layer)); }
  setGravity(grav) {
    this.grav = grav;
    this.world.gravity = { x: grav.g[0], y: grav.g[1], z: grav.g[2] };
  }
  snapshot() {
    return this.blocks.map(b => {
      const body = this.bodies[b.id];
      const t = body.translation(), q = body.rotation();
      return [b.id, b.layer, b.slot, +t.x.toFixed(4), +t.y.toFixed(4), +t.z.toFixed(4),
        +q.x.toFixed(5), +q.y.toFixed(5), +q.z.toFixed(5), +q.w.toFixed(5)];
    });
  }
  loadSnapshot(snap, layerBase) {
    if (layerBase) this.layerBase = layerBase.slice();
    for (const row of snap) {
      const [id, layer, slot, x, y, z, qx, qy, qz, qw] = row;
      const b = this.blocks[id];
      const relayer = b.layer !== layer;
      b.layer = layer; b.slot = slot;
      const body = this.bodies[id];
      if (relayer) for (const c of body.colliders) c.setDensity(this.densityFor(layer));
      body.setEnabled(true);
      body.setTranslation({ x, y, z }, false);
      body.setRotation({ x: qx, y: qy, z: qz, w: qw }, false);
      body.setLinvel({ x: 0, y: 0, z: 0 }, false);
      body.setAngvel({ x: 0, y: 0, z: 0 }, false);
      body.sleep();
    }
    this.markRest();
  }
  markRest() {
    for (const b of this.blocks) {
      const body = this.bodies[b.id], t = body.translation(), q = body.rotation();
      b.restY = t.y; b.restX = t.x; b.restZ = t.z; b.restUp = 1 - 2 * (q.x * q.x + q.z * q.z);
    }
  }
  topLayer() {
    let t = 0;
    for (const b of this.blocks) if (b.layer > t) t = b.layer;
    return t;
  }
  layerCount(L, exceptId) {
    let n = 0;
    for (const b of this.blocks) if (b.layer === L && b.id !== exceptId) n++;
    return n;
  }
  // Blocks that may be taken this turn.
  isAllowed(id) {
    const b = this.blocks[id];
    const top = this.topLayer();
    const topFull = this.layerCount(top) >= 3;
    const limit = topFull ? top : top - 1;
    return b.layer < limit;
  }
  isLoadBearing(id) {
    const b = this.blocks[id];
    if (this.layerCount(b.layer + 1) === 0) return false;
    const myTop = this.bodies[id].translation().y + shapeTop(b.shape);
    let maxTop = -1e9;
    for (const o of this.blocks) {
      if (o.layer !== b.layer) continue;
      const t = this.bodies[o.id].translation().y + shapeTop(o.shape);
      if (t > maxTop) maxTop = t;
    }
    return myTop >= maxTop - 0.012;
  }
  previewScore(id, steadiness) {
    const b = this.blocks[id];
    return scoreTake({
      layer: b.layer, topLayer: this.topLayer(), layerCount: this.layerCount(b.layer),
      loadBearing: this.isLoadBearing(id), shapeType: b.shape.type, diff: this.diff,
      grav: this.grav, steadiness,
    });
  }
  // Is the block completely outside the tower footprint?
  isOut(id) {
    const body = this.bodies[id];
    const t = body.translation();
    const half = 0.75 + 0.12;
    const r = Math.max(Math.abs(t.x), Math.abs(t.z));
    // farthest distance of block centre required: half footprint + half its length
    return r > half + this.blocks[id].shape.l / 2 - 0.05;
  }
  // Place a taken block on top of the tower. Middle slot first, then the sides
  // positioned from the real middle block so nothing ever spawns overlapping.
  placeOnTop(id) {
    const b = this.blocks[id];
    let top = -1;
    for (const o of this.blocks) if (o.id !== id && o.layer > top) top = o.layer;
    const inTop = this.blocks.filter(o => o.id !== id && o.layer === top);
    let L, slot, pos;
    if (inTop.length >= 3) {
      L = top + 1;
      let maxTop = 0, cx = 0, cz = 0;
      for (const o of inTop) {
        const t = this.bodies[o.id].translation();
        maxTop = Math.max(maxTop, t.y + shapeTop(o.shape));
        cx += t.x; cz += t.z;
      }
      cx /= inTop.length; cz /= inTop.length;
      this.layerBase[L] = maxTop;
      slot = 1;
      pos = { x: cx, y: maxTop + 0.004, z: cz };
    } else {
      L = top;
      const filled = inTop.map(o => o.slot);
      slot = [1, 0, 2].find(s => !filled.includes(s));
      const mid = inTop.find(o => o.slot === 1) || inTop[0];
      const mt = this.bodies[mid.id].translation();
      const lat = L % 2 === 0 ? [0, 1] : [1, 0];
      const sign = slot === 0 ? -1 : slot === 2 ? 1 : 0;
      const off = Math.max(SLOT, (shapeWidth(mid.shape) + shapeWidth(b.shape)) / 2 + 0.015);
      const midSign = mid.slot === 0 ? -1 : mid.slot === 2 ? 1 : 0;
      const baseX = mt.x - lat[0] * midSign * off, baseZ = mt.z - lat[1] * midSign * off;
      pos = { x: baseX + lat[0] * sign * off, y: this.layerBase[L] + 0.004, z: baseZ + lat[1] * sign * off };
    }
    b.layer = L; b.slot = slot;
    for (const c of this.bodies[id].colliders) c.setDensity(this.densityFor(L));
    const body = this.bodies[id];
    body.setTranslation(pos, true);
    const q = yawQuat(layerYaw(L));
    body.setRotation({ x: q[0], y: q[1], z: q[2], w: q[3] }, true);
    body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    b.restY = pos.y; b.restX = pos.x; b.restZ = pos.z; b.restUp = 1;
    return { layer: L, slot, pos, q };
  }
  step(dt) {
    // fixed sub-steps
    const n = Math.max(1, Math.round(dt / this.world.timestep));
    for (let i = 0; i < Math.min(n, 6); i++) {
      if (this.grav.wobble) {
        this.time += this.world.timestep;
        const w = this.grav.wobble * Math.PI / 180;
        const a = Math.sin(this.time * 0.9) * w, c = Math.cos(this.time * 0.6) * w;
        const m = 9.81 * this.grav.mag;
        this.world.gravity = { x: this.grav.g[0] + Math.sin(a) * m, y: this.grav.g[1], z: this.grav.g[2] + Math.sin(c) * m };
      }
      if (this.beforeStep) this.beforeStep(this.world.timestep);
      this.world.step();
    }
  }
  // Has the tower collapsed? Ignores the block currently held.
  // Uses displacement relative to the layer below, so the slight sink of a tall stack does not count.
  collapsed(heldId) {
    const minDrop = {};
    const info = [];
    for (const b of this.blocks) {
      if (b.id === heldId || b.restY == null) continue;
      const body = this.bodies[b.id];
      if (!body.isEnabled()) continue;
      const t = body.translation();
      const drop = b.restY - t.y;
      info.push([b, t, drop]);
      if (minDrop[b.layer] == null || drop < minDrop[b.layer]) minDrop[b.layer] = drop;
    }
    for (const [b, t, drop] of info) {
      const below = minDrop[b.layer - 1] != null ? Math.max(0, minDrop[b.layer - 1]) : 0;
      if (drop - below > 0.4) { this.lastCollapse = { id: b.id, layer: b.layer, why: 'drop', v: drop - below }; return true; }
      const hz = Math.hypot(t.x - b.restX, t.z - b.restZ);
      if (hz > 0.85) { this.lastCollapse = { id: b.id, layer: b.layer, why: 'shift', v: hz }; return true; }
      const q = this.bodies[b.id].rotation();
      const up = 1 - 2 * (q.x * q.x + q.z * q.z);
      if (up < Math.min(0.82, (b.restUp ?? 1) - 0.18)) { this.lastCollapse = { id: b.id, layer: b.layer, why: 'tilt', v: up }; return true; }
    }
    return false;
  }
  maxMotion(exceptId) {
    let m = 0;
    for (const b of this.blocks) {
      if (b.id === exceptId) continue;
      const body = this.bodies[b.id];
      if (body.isSleeping()) continue;
      const v = body.linvel();
      const s = Math.hypot(v.x, v.y, v.z);
      if (s > m) m = s;
    }
    return m;
  }
  allAsleep(exceptId) {
    for (const b of this.blocks) if (b.id !== exceptId && !this.bodies[b.id].isSleeping()) return false;
    return true;
  }
}

// Shared drag controller: spring that pulls the grabbed point toward a target.
export class Grab {
  constructor(sim, id, localPoint, worldTarget) {
    this.sim = sim; this.id = id; this.local = localPoint; this.target = { ...worldTarget };
    this.prevTarget = { ...worldTarget };
    this.speed = 0; this.jerkSum = 0; this.samples = 0; this.started = performance.now();
    this.moved = 0;
  }
  worldPoint() {
    const body = this.sim.bodies[this.id];
    const t = body.translation(), q = body.rotation();
    const [x, y, z] = this.local;
    // rotate local by quaternion
    const ix = q.w * x + q.y * z - q.z * y, iy = q.w * y + q.z * x - q.x * z;
    const iz = q.w * z + q.x * y - q.y * x, iw = -q.x * x - q.y * y - q.z * z;
    return {
      x: t.x + ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y,
      y: t.y + iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z,
      z: t.z + iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x,
    };
  }
  setTarget(p, dt) {
    const dx = p.x - this.target.x, dy = p.y - this.target.y, dz = p.z - this.target.z;
    const dist = Math.hypot(dx, dy, dz);
    const inst = dt > 0 ? dist / dt : 0;
    this.speed = this.speed * 0.8 + inst * 0.2;
    this.moved += dist;
    this.target = { ...p };
  }
  apply(dt) {
    const body = this.sim.bodies[this.id];
    const d = this.sim.d;
    const m = body.mass();
    const wp = this.worldPoint();
    const v = body.linvel();
    const k = 220, c = 22;
    let fx = (this.target.x - wp.x) * k - v.x * c;
    let fy = (this.target.y - wp.y) * k - v.y * c + m * -this.sim.world.gravity.y * 0.0;
    let fz = (this.target.z - wp.z) * k - v.z * c;
    // hold the block up (it is in the player's hand)
    fy += 9.81 * this.sim.grav.mag;
    const fmax = 90;
    const fl = Math.hypot(fx, fy, fz);
    if (fl > fmax) { fx *= fmax / fl; fy *= fmax / fl; fz *= fmax / fl; }
    // tremor when the mouse moves too fast
    const excess = Math.max(0, this.speed - d.safeSpeed);
    this.samples++;
    this.jerkSum += Math.min(1, excess / d.safeSpeed);
    if (excess > 0) {
      // shaky hand: random jolts that grow with how far over the safe speed the mouse is
      const a = d.tremor * Math.min(excess, 6) * 22;
      fx += (Math.random() * 2 - 1) * a; fz += (Math.random() * 2 - 1) * a; fy += (Math.random() * 2 - 1) * a * 0.6;
      const tq = d.tremor * Math.min(excess, 6) * 0.9;
      const av0 = body.angvel();
      body.setAngvel({ x: av0.x + (Math.random() * 2 - 1) * tq * dt * 20, y: av0.y + (Math.random() * 2 - 1) * tq * dt * 20, z: av0.z + (Math.random() * 2 - 1) * tq * dt * 20 }, true);
      // the careless hand bumps the tower around the block
      const L = this.sim.blocks[this.id].layer;
      if (!this.near || this.nearLayer !== L) {
        this.nearLayer = L;
        this.near = this.sim.blocks.filter(o => o.id !== this.id && Math.abs(o.layer - L) <= 2).map(o => o.id);
      }
      const jolt = d.tremor * Math.min(excess, 6) * 45;
      for (let i = 0; i < 3 && this.near.length; i++) {
        const nb = this.sim.bodies[this.near[(Math.random() * this.near.length) | 0]];
        const nm = nb.mass();
        const ang = Math.random() * Math.PI * 2;
        nb.applyImpulse({ x: Math.cos(ang) * jolt * nm * dt, y: 0, z: Math.sin(ang) * jolt * nm * dt }, true);
      }
    }
    body.applyImpulseAtPoint({ x: fx * m * dt, y: fy * m * dt, z: fz * m * dt }, wp, true);
    // damp spin of held block a little
    const av = body.angvel();
    body.setAngvel({ x: av.x * 0.97, y: av.y * 0.97, z: av.z * 0.97 }, true);
  }
  steadiness() {
    if (!this.samples) return 1;
    return Math.max(0, 1 - (this.jerkSum / this.samples) * 3);
  }
}
