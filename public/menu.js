// Background of colourful blocks and shapes that dodge the cursor and pop when clicked.
const cv = document.getElementById('bg');
const ctx = cv.getContext('2d');
const COLORS = ['#ff6b6b', '#ffb84d', '#ffe156', '#6bd968', '#4dc9ff', '#7b6bff', '#e06bff', '#ff8fc7', '#5ee0c8'];
const TYPES = ['bar', 'bar', 'square', 'circle', 'tri', 'hex', 'plus', 'bar'];
let W = 0, H = 0, DPR = 1;
const shapes = [];
const bits = [];
const mouse = { x: -999, y: -999, down: false };
let active = true;

function resize() {
  DPR = Math.min(2, window.devicePixelRatio || 1);
  W = innerWidth; H = innerHeight;
  cv.width = W * DPR; cv.height = H * DPR;
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
}
function spawn(s = {}, fromEdge = false) {
  const size = 26 + Math.random() * 46;
  Object.assign(s, {
    type: TYPES[(Math.random() * TYPES.length) | 0],
    color: COLORS[(Math.random() * COLORS.length) | 0],
    x: Math.random() * W, y: fromEdge ? H + 80 : Math.random() * H,
    vx: (Math.random() - .5) * 0.3, vy: -0.15 - Math.random() * 0.35,
    rot: Math.random() * Math.PI * 2, vr: (Math.random() - .5) * 0.01,
    size, scale: fromEdge ? 1 : 0, ts: 1, hover: 0, squash: 0, alpha: 1, dying: 0,
  });
  return s;
}
function init() {
  resize();
  const n = Math.round(Math.min(46, (W * H) / 26000));
  shapes.length = 0;
  for (let i = 0; i < n; i++) shapes.push(spawn());
}
function path(s) {
  const r = s.size / 2;
  ctx.beginPath();
  switch (s.type) {
    case 'bar': roundRect(-r * 1.6, -r * 0.42, r * 3.2, r * 0.84, 6); break;
    case 'square': roundRect(-r * .8, -r * .8, r * 1.6, r * 1.6, 8); break;
    case 'circle': ctx.arc(0, 0, r * .85, 0, Math.PI * 2); break;
    case 'tri': ctx.moveTo(0, -r); ctx.lineTo(r * .95, r * .75); ctx.lineTo(-r * .95, r * .75); ctx.closePath(); break;
    case 'hex': for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2; ctx[i ? 'lineTo' : 'moveTo'](Math.cos(a) * r * .9, Math.sin(a) * r * .9); } ctx.closePath(); break;
    case 'plus': { const a = r * .32, b = r * .9; ctx.moveTo(-a, -b); ctx.lineTo(a, -b); ctx.lineTo(a, -a); ctx.lineTo(b, -a); ctx.lineTo(b, a); ctx.lineTo(a, a); ctx.lineTo(a, b); ctx.lineTo(-a, b); ctx.lineTo(-a, a); ctx.lineTo(-b, a); ctx.lineTo(-b, -a); ctx.lineTo(-a, -a); ctx.closePath(); break; }
  }
}
function roundRect(x, y, w, h, r) {
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function hit(s, x, y) {
  return Math.hypot(x - s.x, y - s.y) < s.size * (s.type === 'bar' ? 0.95 : 0.6) * s.scale;
}
function pop(s) {
  s.dying = 1;
  for (let i = 0; i < 14; i++) {
    const a = Math.random() * Math.PI * 2, v = 2 + Math.random() * 5;
    bits.push({ x: s.x, y: s.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 2, life: 1, color: s.color, size: 4 + Math.random() * 8, rot: Math.random() * 6 });
  }
}
function frame() {
  requestAnimationFrame(frame);
  if (!active) return;
  ctx.clearRect(0, 0, W, H);
  // soft warm gradient
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#fff1df'); g.addColorStop(1, '#ffd9bd');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  for (const s of shapes) {
    const dx = s.x - mouse.x, dy = s.y - mouse.y, d = Math.hypot(dx, dy);
    const near = d < s.size * 1.4 + 50;
    s.hover += ((near ? 1 : 0) - s.hover) * 0.15;
    if (near && d > 0.1) { s.vx += dx / d * 0.35; s.vy += dy / d * 0.35; s.vr += (Math.random() - .5) * 0.02; }
    s.vx *= 0.96; s.vy = s.vy * 0.96 + (-0.25 - s.vy) * 0.01;
    s.vr *= 0.98;
    s.x += s.vx; s.y += s.vy; s.rot += s.vr + s.hover * 0.02;
    s.squash *= 0.86;
    if (s.dying) { s.dying += 1; s.scale *= 0.8; if (s.dying > 14) spawn(s, true); }
    else s.scale += (1 - s.scale) * 0.06;
    if (s.y < -100 || s.x < -120 || s.x > W + 120) spawn(s, true);
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(s.rot);
    const sc = s.scale * (1 + s.hover * 0.14);
    ctx.scale(sc * (1 + s.squash * 0.35), sc * (1 - s.squash * 0.3));
    ctx.globalAlpha = 0.9;
    ctx.translate(0, 5); path(s); ctx.fillStyle = 'rgba(43,33,64,.85)'; ctx.fill();
    ctx.translate(0, -5); path(s); ctx.fillStyle = s.color; ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = '#2b2140'; ctx.stroke();
    ctx.restore();
  }
  for (let i = bits.length - 1; i >= 0; i--) {
    const b = bits[i];
    b.x += b.vx; b.y += b.vy; b.vy += 0.25; b.life -= 0.025; b.rot += 0.2;
    if (b.life <= 0) { bits.splice(i, 1); continue; }
    ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(b.rot); ctx.globalAlpha = b.life;
    ctx.fillStyle = b.color; ctx.strokeStyle = '#2b2140'; ctx.lineWidth = 2;
    ctx.fillRect(-b.size / 2, -b.size / 2, b.size, b.size); ctx.strokeRect(-b.size / 2, -b.size / 2, b.size, b.size);
    ctx.restore();
  }
}
addEventListener('resize', init);
addEventListener('pointermove', e => { mouse.x = e.clientX; mouse.y = e.clientY; });
addEventListener('pointerdown', e => {
  if (!active) return;
  // only when clicking empty background (not UI)
  if (e.target !== document.body && e.target !== cv && !e.target.classList.contains('screen')) {
    return;
  }
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i];
    if (!s.dying && hit(s, e.clientX, e.clientY)) { s.squash = 1; pop(s); return; }
  }
  // ripple: nudge everything away from the click
  for (const s of shapes) {
    const dx = s.x - e.clientX, dy = s.y - e.clientY, d = Math.hypot(dx, dy) || 1;
    if (d < 260) { s.vx += dx / d * (260 - d) / 40; s.vy += dy / d * (260 - d) / 40; s.squash = 0.6; }
  }
});
window.bgShapes = { setActive(v) { active = v; cv.style.display = v ? 'block' : 'none'; } };
init();
frame();

// Title letters as blocks
const title = document.getElementById('title');
'TOPPLE'.split('').forEach((ch, i) => {
  const s = document.createElement('span');
  s.textContent = ch;
  s.style.setProperty('--c', COLORS[(i * 2 + 1) % COLORS.length]);
  s.style.setProperty('--r', ((i % 2 ? 1 : -1) * (2 + Math.random() * 4)).toFixed(1) + 'deg');
  s.addEventListener('click', () => { s.classList.remove('bump'); void s.offsetWidth; s.classList.add('bump'); });
  title.appendChild(s);
});
// every block-button wiggles when clicked
document.addEventListener('click', e => {
  const b = e.target.closest('.blk');
  if (!b) return;
  b.classList.remove('wiggle'); void b.offsetWidth; b.classList.add('wiggle');
});
