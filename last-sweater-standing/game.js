/* Last Sweater Standing: a yarn ball bounces around the board like a screensaver logo and unravels every sweater it touches. */

// The board is always 1600 x 900 in game units; CSS scales it to whatever size it is on screen.
const W = 1600, H = 900, SWEATER_W = 95, MAX_PLAYERS = 60; // sweaters are one fixed size, small enough that a full board of 60 still leaves the yarn room to roam
const START_SPEED = 430, MAX_SPEED = 900, TRAIL_SECS = .7;
const YARN = '#b3402e', SAMPLE_COLORS = ['#b3402e', '#2f6b4f', '#22355e', '#d8a066', '#7b4a8e', '#2a8a9a', '#c2577a', '#e0b23c'];

const $ = id => document.getElementById(id);
const board = $('board'), arena = $('arena'), ballEl = $('ball'), trailEl = $('trail');
const listEl = $('list'), statusEl = $('status'), startBtn = $('start');

let players = [], nextId = 1;
let phase = 'setup'; // setup -> countdown -> playing -> over
let lastStart = null, ball = null, ballMin = 20, ballMax = 60, ghosts = [], trail = [], lastT = 0, timers = [];

const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const pct = (v, of) => (v / of * 100) + '%';
const alive = () => players.filter(p => !p.out);
const later = (fn, ms) => timers.push(setTimeout(fn, ms));

/* ---------- sweaters ---------- */
// The part of a sweater picture that counts as a hit: a little inside the edges, since the image has empty margins.
const hitbox = p => ({ x: p.x + p.w * .14, y: p.y + p.h * .1, w: p.w * .72, h: p.h * .8 });

function place(p) {
  p.x = clamp(p.x, 0, W - p.w); p.y = clamp(p.y, 0, H - p.h - 26);
  Object.assign(p.el.style, { left: pct(p.x, W), top: pct(p.y, H), width: pct(p.w, W), aspectRatio: `${p.w} / ${p.h}` });
}

// A spot as far as possible from the sweaters already on the board.
function freeSpot(w, h) {
  let best = null, bestD = -1;
  for (let i = 0; i < 250; i++) {
    const x = rand(30, W - w - 30), y = rand(30, H - h - 60);
    const d = Math.min(...players.map(p => Math.hypot(p.x + p.w / 2 - x - w / 2, p.y + p.h / 2 - y - h / 2)), 1e9);
    if (d > bestD) { bestD = d; best = { x, y }; }
  }
  return best;
}

function addPlayer({ name, src, ratio, color, at }) {
  if (players.length >= MAX_PLAYERS) return false;
  const w = SWEATER_W, h = clamp(w * ratio, w * .4, w * 1.5);
  const spot = at ? { x: at.x - w / 2, y: at.y - h / 2 } : freeSpot(w, h);
  const el = document.createElement('div'), img = document.createElement('img'), label = document.createElement('span');
  el.className = 'sweater'; img.src = src; img.alt = ''; img.draggable = false;
  el.append(img, label); board.append(el);
  const p = { id: nextId++, name: name || `Sweater ${nextId - 1}`, src, ratio, color, w, h, ...spot, el, label, out: false, rank: 0 };
  label.textContent = p.name;
  el.addEventListener('pointerdown', e => startDrag(e, p));
  players.push(p); place(p); renderList();
  return true;
}

function removePlayer(p) {
  p.el.remove(); players = players.filter(q => q !== p); renderList();
}

// The main color of a picture, ignoring its background (whatever color sits in the corner).
function mainColor(img) {
  try {
    const c = document.createElement('canvas'); c.width = c.height = 32;
    const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0, 32, 32);
    const d = ctx.getImageData(0, 0, 32, 32).data, sum = [0, 0, 0]; let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 128 || Math.hypot(d[i] - d[0], d[i + 1] - d[1], d[i + 2] - d[2]) < 48) continue;
      sum[0] += d[i]; sum[1] += d[i + 1]; sum[2] += d[i + 2]; n++;
    }
    return n ? `rgb(${sum.map(v => Math.round(v / n)).join(' ')})` : YARN;
  } catch { return YARN; }
}

async function addFiles(files, at) {
  let first = true;
  for (const file of files) {
    if (!file.type.startsWith('image/')) continue;
    if (players.length >= MAX_PLAYERS) break;
    const src = URL.createObjectURL(file), img = new Image();
    img.src = src;
    try { await img.decode(); } catch { URL.revokeObjectURL(src); continue; }
    let name = file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
    if (/^sweater spin( \(?\d+\)?)?$/i.test(name)) name = ''; // the studio's default file name says nothing about whose it is
    addPlayer({ name, src, ratio: img.naturalHeight / img.naturalWidth, color: mainColor(img), at: first ? at : null }); // the first lands where it was dropped, the rest find their own space
    first = false;
  }
}

function addSample() {
  const color = SAMPLE_COLORS[players.length % SAMPLE_COLORS.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 450 390"><path d="M150 50Q225 95 300 50L345 70 430 215 375 250 335 185V345H115V185L75 250 20 215 105 70Z" fill="${color}" stroke="#1f2a44" stroke-width="6" stroke-linejoin="round"/><path d="M115 150H335M115 182H335" stroke="#fffdf8" stroke-width="10" stroke-dasharray="14 10"/><path d="M118 325H332" stroke="#1f2a44" stroke-opacity=".3" stroke-width="28"/></svg>`;
  addPlayer({ src: 'data:image/svg+xml,' + encodeURIComponent(svg), ratio: 390 / 450, color });
}

/* ---------- placing ---------- */
function boardPoint(e) {
  const r = board.getBoundingClientRect();
  return { x: (e.clientX - r.left) / r.width * W, y: (e.clientY - r.top) / r.height * H };
}

function startDrag(e, p) {
  if (phase !== 'setup') return;
  e.preventDefault();
  const from = boardPoint(e), dx = from.x - p.x, dy = from.y - p.y;
  p.el.setPointerCapture(e.pointerId); p.el.classList.add('dragging');
  const move = ev => { const q = boardPoint(ev); p.x = q.x - dx; p.y = q.y - dy; place(p); };
  const up = () => { p.el.classList.remove('dragging'); p.el.removeEventListener('pointermove', move); p.el.removeEventListener('pointerup', up); p.el.removeEventListener('pointercancel', up); };
  p.el.addEventListener('pointermove', move); p.el.addEventListener('pointerup', up); p.el.addEventListener('pointercancel', up);
}

board.addEventListener('dragover', e => { if (phase === 'setup') { e.preventDefault(); board.classList.add('drop'); } });
board.addEventListener('dragleave', () => board.classList.remove('drop'));
board.addEventListener('drop', e => {
  e.preventDefault(); board.classList.remove('drop');
  if (phase === 'setup') addFiles(e.dataTransfer.files, boardPoint(e));
});

/* ---------- player list ---------- */
function renderList() {
  listEl.innerHTML = '';
  const order = [...players].sort((a, b) => (a.rank || 0) - (b.rank || 0)); // survivors first, then latest out
  order.forEach(p => {
    const li = document.createElement('li'), dot = document.createElement('i'), name = document.createElement('input');
    dot.style.background = p.color;
    name.value = p.name; name.maxLength = 24; name.disabled = phase !== 'setup'; name.setAttribute('aria-label', 'Player name');
    name.oninput = () => { p.name = name.value.trim() || `Sweater ${p.id}`; p.label.textContent = p.name; };
    li.append(dot, name);
    if (phase === 'setup') {
      const x = document.createElement('button');
      x.textContent = '×'; x.title = 'Remove'; x.setAttribute('aria-label', `Remove ${p.name}`); x.onclick = () => removePlayer(p);
      li.append(x);
    } else {
      const tag = document.createElement('em');
      tag.textContent = p.out ? 'unraveled' : phase === 'over' ? '🏆 winner' : 'still knit';
      li.append(tag); li.className = p.out ? 'out' : phase === 'over' ? 'champ' : '';
    }
    listEl.append(li);
  });
  $('empty').hidden = players.length > 0;
  $('tally').textContent = players.length ? `${players.length} of ${MAX_PLAYERS}` : '';
  startBtn.disabled = phase === 'setup' && players.length < 2;
  const full = players.length >= MAX_PLAYERS;
  $('sample').disabled = full; $('file').disabled = full; $('file').parentElement.classList.toggle('off', full);
  startBtn.textContent = phase === 'setup' ? '🧶 Release the yarn' : phase === 'over' ? 'Rematch' : 'Stop';
  board.classList.toggle('live', phase !== 'setup');
  const left = alive().length;
  statusEl.textContent = phase === 'setup' ? (players.length < 2 ? 'Add at least two sweaters to play.' : full ? `The board is full at ${MAX_PLAYERS} sweaters. Drag them where you want, then release the yarn.` : 'Drag sweaters where you want them, then release the yarn.')
    : phase === 'over' ? `${alive()[0]?.name} wins!` : `${left} sweaters still standing.`;
}

/* ---------- the yarn ball ---------- */
function drawBall() {
  Object.assign(ballEl.style, { left: pct(ball.x - ball.r, W), top: pct(ball.y - ball.r, H), width: pct(ball.r * 2, W), rotate: ball.rot + 'deg' });
  ballEl.style.setProperty('--yarn', ball.color);
  // shadow tail: a strand of yarn along the path the ball has just taken, wavier, thinner and fainter the older it is
  const n = trail.length - 1;
  while (ghosts.length < n) { const l = document.createElementNS('http://www.w3.org/2000/svg', 'line'); trailEl.append(l); ghosts.push(l); }
  const pt = i => {
    const t = trail[i], age = 1 - i / n, wave = 4 * age * Math.sin(t.s / 60);
    return [t.x + t.nx * wave, t.y + t.ny * wave];
  };
  let prev = n > 0 ? pt(0) : null;
  ghosts.forEach((l, i) => {
    if (i >= n) return l.style.opacity = 0;
    const cur = pt(i + 1), f = (i + 1) / n;
    l.setAttribute('x1', prev[0].toFixed(1)); l.setAttribute('y1', prev[1].toFixed(1)); l.setAttribute('x2', cur[0].toFixed(1)); l.setAttribute('y2', cur[1].toFixed(1));
    l.style.stroke = trail[i + 1].color; l.style.strokeWidth = (1.5 + Math.max(3, ball.r * .16) * f).toFixed(1); l.style.opacity = (.6 * f * f).toFixed(3);
    prev = cur;
  });
}

function reset() {
  timers.forEach(clearTimeout); timers = [];
  players.forEach(p => { p.out = false; p.rank = 0; p.el.className = 'sweater'; });
  trail = []; ghosts.forEach(l => l.style.opacity = 0);
  $('winner').hidden = true; $('count').hidden = true; ballEl.hidden = true; ballEl.classList.remove('ready');
}

function toSetup() { reset(); phase = 'setup'; renderList(); }

function startGame() {
  if (players.length < 2) return;
  reset();
  // the ball starts small and grows with every sweater it eats, ending no bigger than the smallest sweater
  ballMax = Math.min(...players.map(p => Math.min(p.w, p.h))) / 2; ballMin = ballMax * .4;
  const START_R = ballMin;
  // start the ball in a random clear spot, away from where it started last time, so every round takes a new path
  const spots = [];
  for (let i = 0; i < 400; i++) {
    const x = rand(START_R, W - START_R), y = rand(START_R, H - START_R);
    spots.push({ x, y, d: Math.min(...players.map(p => Math.hypot(p.x + p.w / 2 - x, p.y + p.h / 2 - y) - p.w * .6)) });
  }
  spots.sort((p, q) => q.d - p.d);
  let clear = spots.filter(p => p.d > START_R + 50);
  if (clear.length < 8) clear = spots.slice(0, 8); // crowded board: settle for the emptiest few
  const fresh = clear.filter(p => !lastStart || Math.hypot(p.x - lastStart.x, p.y - lastStart.y) > 350);
  const pool = fresh.length ? fresh : clear, best = pool[Math.floor(rand(0, pool.length))];
  lastStart = best;
  const a = (Math.floor(rand(0, 4)) * 90 + rand(28, 62)) * Math.PI / 180;
  ball = { x: best.x, y: best.y, vx: Math.cos(a) * START_SPEED, vy: Math.sin(a) * START_SPEED, r: START_R, color: YARN, rot: 0 };
  ballEl.hidden = false; ballEl.classList.add('ready'); drawBall();
  phase = 'countdown'; renderList();
  const count = $('count'); count.hidden = false;
  [3, 2, 1].forEach((n, i) => later(() => { count.textContent = n; }, i * 700));
  count.textContent = 3;
  later(() => {
    count.hidden = true; ballEl.classList.remove('ready');
    phase = 'playing'; lastT = performance.now(); requestAnimationFrame(tick);
  }, 2100);
}

// Bounce off a wall with a small random twist, so the ball never settles into a loop that misses someone forever.
function bounce(nx, ny) {
  const speed = Math.min(Math.hypot(ball.vx, ball.vy) * 1.03, MAX_SPEED);
  const a = Math.atan2(ball.vy, ball.vx) + rand(-.22, .22);
  let vx = Math.cos(a), vy = Math.sin(a);
  // keep it moving away from the wall it just hit, and never almost flat or almost straight up
  if (nx) vx = Math.abs(vx) * nx;
  if (ny) vy = Math.abs(vy) * ny;
  if (Math.abs(vx) < .3) vx = .3 * (Math.sign(vx) || 1);
  if (Math.abs(vy) < .3) vy = .3 * (Math.sign(vy) || 1);
  const n = Math.hypot(vx, vy);
  ball.vx = vx / n * speed; ball.vy = vy / n * speed;
}

function unravel(p) {
  p.out = true; p.rank = alive().length + 1;
  p.el.classList.add('out');
  ball.color = p.color; ball.r = ballMin + (ballMax - ballMin) * (players.length - alive().length) / (players.length - 1);
  later(() => p.el.classList.add('gone'), 800);
  if (alive().length === 1) {
    phase = 'ending';
    const champ = alive()[0];
    champ.el.classList.add('champ');
    later(() => {
      phase = 'over';
      $('winImg').src = champ.src; $('winName').textContent = champ.name; $('winner').hidden = false;
      renderList();
    }, 1300);
  }
  renderList();
}

function tick(now) {
  if (phase !== 'playing' && phase !== 'ending') return;
  const dt = Math.min((now - lastT) / 1000, 1 / 30); lastT = now;
  ball.x += ball.vx * dt; ball.y += ball.vy * dt;
  ball.rot += ball.vx * dt / ball.r * 57.3;
  if (ball.x < ball.r) { ball.x = ball.r; bounce(1, 0); }
  else if (ball.x > W - ball.r) { ball.x = W - ball.r; bounce(-1, 0); }
  if (ball.y < ball.r) { ball.y = ball.r; bounce(0, 1); }
  else if (ball.y > H - ball.r) { ball.y = H - ball.r; bounce(0, -1); }

  if (phase === 'playing') {
    const hit = alive().find(p => {
      const b = hitbox(p), cx = clamp(ball.x, b.x, b.x + b.w), cy = clamp(ball.y, b.y, b.y + b.h);
      return Math.hypot(ball.x - cx, ball.y - cy) < ball.r;
    });
    if (hit) unravel(hit);
  }

  // each trail point remembers which way is sideways and how far the ball had rolled, so the strand can wave
  const sp = Math.hypot(ball.vx, ball.vy), last = trail[trail.length - 1];
  trail.push({ x: ball.x, y: ball.y, nx: -ball.vy / sp, ny: ball.vx / sp, s: (last ? last.s : 0) + sp * dt, color: ball.color, t: now });
  while (now - trail[0].t > TRAIL_SECS * 1000) trail.shift();
  drawBall();
  requestAnimationFrame(tick);
}

/* ---------- controls ---------- */
startBtn.onclick = () => (phase === 'setup' || phase === 'over' ? startGame() : toSetup());
$('rematch').onclick = startGame;
$('rearrange').onclick = toSetup;
$('sample').onclick = () => { if (phase !== 'setup') toSetup(); addSample(); };
$('file').onchange = e => { if (phase !== 'setup') toSetup(); addFiles([...e.target.files]); e.target.value = ''; };
$('full').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : arena.requestFullscreen?.());
document.addEventListener('fullscreenchange', () => { $('full').textContent = document.fullscreenElement ? 'Exit full screen' : 'Full screen'; });

renderList();
