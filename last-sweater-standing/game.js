/* Last Sweater Standing: a yarn ball bounces around the board like a screensaver logo and unravels every sweater it touches.
   Everyone in a game shares one board through server.py. The link's ?room=... picks the game; without it you get the start page, where anyone can start one. Each player places their own sweater; the host (who opened the page with
   ?host=...) releases the yarn. The server sends the whole round as a script and every browser plays it back on the same clock. */

// The board is always 1600 x 900 in game units; CSS scales it to whatever size it is on screen.
const W = 1600, H = 900, SWEATER_W = 95, MAX_UPLOAD = 4 * 1024 * 1024;
const TRAIL_SECS = .7, UNRAVEL_SECS = .8;
const YARN = '#b3402e', SAMPLE_COLORS = ['#b3402e', '#2f6b4f', '#22355e', '#d8a066', '#7b4a8e', '#2a8a9a', '#c2577a', '#e0b23c'];

const $ = id => document.getElementById(id);
const board = $('board'), arena = $('arena'), ballEl = $('ball'), trailEl = $('trail');
const listEl = $('list'), statusEl = $('status'), startBtn = $('start');

const players = new Map(); // id -> sweater, as the server describes it, plus its elements and how it is doing this round
const mine = new Set();    // ids of the sweaters this browser added
let isHost = false, isMain = false, noRoom = '', maxPlayers = 60, viewers = 0, connected = false;
let phase = 'setup';       // setup -> countdown -> playing -> ending -> over
let round = null, leg = 0, outIdx = 0, running = false, lastFrame = 0;
let clockOffset = -Infinity; // server clock minus this computer's clock
let ball = null, ghosts = [], trail = [], dragging = null, flashTimer = 0, flashText = '';

const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const pct = (v, of) => (v / of * 100) + '%';
const all = () => [...players.values()];
const alive = () => all().filter(p => !p.out);
const canEdit = p => phase === 'setup' && (isHost || mine.has(p.id));

/* ---------- talking to the server ---------- */
// Each browser keeps a private token, which is how the server knows which sweater is yours when you come back.
const token = (() => {
  const fresh = () => (crypto.randomUUID ? crypto.randomUUID() : Array.from({ length: 4 }, () => Math.random().toString(36).slice(2)).join(''));
  try {
    let t = localStorage.getItem('lss-token');
    if (!t) { t = fresh(); localStorage.setItem('lss-token', t); }
    return t;
  } catch { return fresh(); }
})();
const params = new URLSearchParams(location.search);
const hostKey = params.get('host') || '';
const room = (params.get('room') || '').trim().toLowerCase(); // which game this is; none means the start page
const roomLink = (name, key) => location.origin + '/' + (name || key ? '?' + new URLSearchParams({ ...(name && { room: name }), ...(key && { host: key }) }) : '');

async function api(path, body, type = 'application/json') {
  const res = await fetch(path, { method: 'POST', headers: { 'X-Token': token, 'X-Host': hostKey, 'X-Room': room, 'Content-Type': type }, body: type === 'application/json' ? JSON.stringify(body || {}) : body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
  return data;
}

function flash(text) {
  flashText = text; clearTimeout(flashTimer); renderStatus();
  flashTimer = setTimeout(() => { flashText = ''; renderStatus(); }, 5000);
}
const report = err => flash(err.message);

function connect() {
  const es = new EventSource('/events?' + new URLSearchParams({ token, host: hostKey, room }));
  es.onerror = () => { connected = false; renderStatus(); }; // the browser reconnects by itself
  es.onmessage = e => {
    const m = JSON.parse(e.data);
    // a message can only arrive late, never early, so the largest gap seen is the closest to the true clock difference
    clockOffset = Math.max(clockOffset, m.now - Date.now());
    if (m.type === 'noroom') {
      // this room is not open (yet, or any more): empty the board and look again shortly
      es.close(); connected = false;
      noRoom = m.closed ? 'This game has been closed.' : m.full ? 'Too many games are open right now. Try again a little later.' : 'This game is not open. Check the link with your host.';
      all().forEach(drop); setRound(null); renderList();
      setTimeout(connect, 5000);
    } else if (m.type === 'state') {
      connected = true; noRoom = ''; isHost = m.host; isMain = m.main; maxPlayers = m.max;
      document.body.className = (isHost ? 'host' : 'player') + (isMain ? ' main' : '');
      $('file').multiple = isHost;
      mine.clear(); m.mine.forEach(id => mine.add(id));
      const ids = new Set(m.players.map(p => p.id));
      all().forEach(p => { if (!ids.has(p.id)) drop(p); });
      m.players.forEach(d => upsert(d, false));
      setRound(m.round); renderList(); loadWinners();
    } else if (m.type === 'player') upsert(m.p);
    else if (m.type === 'move') {
      const p = players.get(m.id);
      if (p && p !== dragging && !p.sending) { p.x = m.x; p.y = m.y; place(p); }
    } else if (m.type === 'remove') { const p = players.get(m.id); if (p) { drop(p); renderList(); } }
    else if (m.type === 'round') setRound(m.round);
    else if (m.type === 'clear') { all().forEach(drop); setRound(null); renderList(); }
    else if (m.type === 'viewers') { viewers = m.n; renderStatus(); }
  };
}

/* ---------- sweaters ---------- */
function place(p) {
  Object.assign(p.el.style, { left: pct(p.x, W), top: pct(p.y, H), width: pct(p.w, W), aspectRatio: `${p.w} / ${p.h}` });
}

function paint(p) {
  const cls = ['sweater', mine.has(p.id) && !isHost && 'mine', canEdit(p) && 'can-edit', p === dragging && 'dragging', p.out && 'out', p.gone && 'gone', p.champ && 'champ'].filter(Boolean).join(' ');
  if (p.el.className !== cls) p.el.className = cls;
}

function upsert(d, relist = true) {
  let p = players.get(d.id);
  if (!p) {
    const el = document.createElement('div'), img = document.createElement('img'), label = document.createElement('span');
    img.alt = ''; img.draggable = false;
    el.append(img, label); board.append(el);
    p = { el, img, label, out: false, gone: false, champ: false, rank: 0 };
    el.addEventListener('pointerdown', e => startDrag(e, p));
    players.set(d.id, p);
  }
  const held = p === dragging || p.sending ? { x: p.x, y: p.y } : null; // don't let the server pull a sweater out of your hand
  Object.assign(p, d, held);
  if (p.shown !== p.v) { p.img.src = `/img/${p.id}?v=${p.v}`; p.shown = p.v; }
  p.label.textContent = p.name;
  place(p); paint(p);
  if (relist) renderList();
}

function drop(p) {
  p.el.remove(); players.delete(p.id); mine.delete(p.id);
  if (dragging === p) dragging = null;
}

// A spot as far as possible from the sweaters already on the board.
function freeSpot(w, h) {
  let best = null, bestD = -1;
  for (let i = 0; i < 250; i++) {
    const x = rand(30, W - w - 30), y = rand(30, H - h - 60);
    const d = Math.min(...all().map(p => Math.hypot(p.x + p.w / 2 - x - w / 2, p.y + p.h / 2 - y - h / 2)), 1e9);
    if (d > bestD) { bestD = d; best = { x: x + w / 2, y: y + h / 2 }; }
  }
  return best;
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

// Send a picture to the board. Players have one sweater each, so a second upload swaps the picture; the host adds a new one every time.
async function upload(file, at, name, color) {
  if (!file.type.startsWith('image/')) throw new Error('That file is not a picture.');
  if (file.size > MAX_UPLOAD) throw new Error('That picture is too big (4 MB at most).');
  const src = URL.createObjectURL(file), img = new Image();
  try {
    img.src = src;
    try { await img.decode(); } catch { throw new Error('That picture could not be opened.'); }
    const ratio = img.naturalHeight / img.naturalWidth || .87, spot = at || freeSpot(SWEATER_W, SWEATER_W * ratio);
    const q = new URLSearchParams({ name: name || '', ratio: ratio.toFixed(4), color: color || mainColor(img), x: spot.x.toFixed(1), y: spot.y.toFixed(1) });
    if (isHost) q.set('new', '1');
    const { player } = await api('/api/sweater?' + q, file, file.type);
    mine.add(player.id); upsert(player);
  } finally { URL.revokeObjectURL(src); }
}

async function addFiles(files, at) {
  if (phase !== 'setup') return flash('A round is in progress. Wait for the host to open the board again.');
  let first = true;
  for (const file of isHost ? files : [...files].slice(0, 1)) {
    let name = file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
    if (/^sweater spin( \(?\d+\)?)?$/i.test(name)) name = ''; // the studio's default file name says nothing about whose it is
    try { await upload(file, first ? at : null, name); } catch (err) { report(err); } // the first lands where it was dropped, the rest find their own space
    first = false;
  }
}

// Stand-in sweaters are for the host only (testing, or filling in for someone without a GIF).
function addSample() {
  if (!isHost) return;
  if (phase !== 'setup') return flash('A round is in progress. Wait for the host to open the board again.');
  const color = SAMPLE_COLORS[Math.floor(rand(0, SAMPLE_COLORS.length))];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="450" height="390" viewBox="0 0 450 390"><path d="M150 50Q225 95 300 50L345 70 430 215 375 250 335 185V345H115V185L75 250 20 215 105 70Z" fill="${color}" stroke="#1f2a44" stroke-width="6" stroke-linejoin="round"/><path d="M115 150H335M115 182H335" stroke="#fffdf8" stroke-width="10" stroke-dasharray="14 10"/><path d="M118 325H332" stroke="#1f2a44" stroke-opacity=".3" stroke-width="28"/></svg>`;
  upload(new File([svg], 'sample.svg', { type: 'image/svg+xml' }), null, '', color).catch(report);
}

/* ---------- placing ---------- */
function boardPoint(e) {
  const r = board.getBoundingClientRect();
  return { x: (e.clientX - r.left) / r.width * W, y: (e.clientY - r.top) / r.height * H };
}

// Tell the server where a sweater is: one request at a time, always finishing with the latest position.
function sendMove(p) {
  if (p.sending) { p.dirty = true; return; }
  p.sending = true; p.dirty = false;
  api('/api/move', { id: p.id, x: p.x, y: p.y }).catch(report).finally(() => { p.sending = false; if (p.dirty && players.has(p.id)) sendMove(p); });
}

function startDrag(e, p) {
  if (!canEdit(p)) return;
  e.preventDefault();
  const from = boardPoint(e), dx = from.x - p.x, dy = from.y - p.y;
  try { p.el.setPointerCapture(e.pointerId); } catch {}
  dragging = p; paint(p);
  const move = ev => {
    const q = boardPoint(ev);
    p.x = clamp(q.x - dx, 0, W - p.w); p.y = clamp(q.y - dy, 0, H - p.h - 26);
    place(p); sendMove(p);
  };
  const up = () => {
    if (dragging === p) dragging = null;
    paint(p); sendMove(p);
    p.el.removeEventListener('pointermove', move); p.el.removeEventListener('pointerup', up); p.el.removeEventListener('pointercancel', up);
  };
  p.el.addEventListener('pointermove', move); p.el.addEventListener('pointerup', up); p.el.addEventListener('pointercancel', up);
}

board.addEventListener('dragover', e => { if (phase === 'setup') { e.preventDefault(); board.classList.add('drop'); } });
board.addEventListener('dragleave', () => board.classList.remove('drop'));
board.addEventListener('drop', e => {
  e.preventDefault(); board.classList.remove('drop');
  addFiles(e.dataTransfer.files, boardPoint(e));
});

/* ---------- player list ---------- */
function renderList() {
  // rebuilding the list must not interrupt someone typing their name
  const active = document.activeElement, typing = active && active.dataset.id && listEl.contains(active) ? { id: +active.dataset.id, value: active.value, at: active.selectionStart } : null;
  listEl.innerHTML = '';
  const order = all().sort((a, b) => phase === 'setup' ? (mine.has(b.id) - mine.has(a.id)) || a.id - b.id : (a.rank || 0) - (b.rank || 0)); // in a round: survivors first, then latest out
  order.forEach(p => {
    const li = document.createElement('li'), dot = document.createElement('i'), name = document.createElement('input');
    dot.style.background = p.color;
    name.value = p.name; name.maxLength = 24; name.disabled = !canEdit(p); name.dataset.id = p.id; name.setAttribute('aria-label', 'Player name');
    name.oninput = () => {
      p.label.textContent = name.value.trim() || p.name;
      clearTimeout(p.nameTimer);
      p.nameTimer = setTimeout(() => api('/api/name', { id: p.id, name: name.value }).catch(report), 400);
    };
    li.append(dot, name);
    if (mine.has(p.id) && !isHost) li.className = 'mine';
    if (phase === 'setup') {
      if (canEdit(p)) {
        const x = document.createElement('button');
        x.textContent = '×'; x.title = 'Remove'; x.setAttribute('aria-label', `Remove ${p.name}`);
        x.onclick = () => api('/api/remove', { id: p.id }).catch(report);
        li.append(x);
      }
    } else {
      const tag = document.createElement('em');
      tag.textContent = p.out ? 'unraveled' : phase === 'over' ? '🏆 winner' : 'still knit';
      li.append(tag); li.className += p.out ? ' out' : phase === 'over' ? ' champ' : '';
    }
    listEl.append(li);
    if (typing && typing.id === p.id && !name.disabled) { name.value = typing.value; name.focus(); name.setSelectionRange(typing.at, typing.at); }
  });
  $('empty').hidden = players.size > 0;
  $('tally').textContent = players.size ? `${players.size} of ${maxPlayers}` : '';
  board.classList.toggle('live', phase !== 'setup');

  const setup = phase === 'setup', full = players.size >= maxPlayers, hasMine = mine.size > 0 && !isHost;
  startBtn.disabled = setup && players.size < 2;
  startBtn.textContent = setup ? '🧶 Release the yarn' : 'Rematch';
  startBtn.hidden = !setup && phase !== 'over';
  $('clear').hidden = startBtn.hidden; $('clear').disabled = !players.size; // nothing to press while the yarn is in action
  const blocked = !setup || (full && !hasMine);
  $('file').disabled = blocked; $('file').parentElement.classList.toggle('off', blocked); $('sample').disabled = blocked;
  $('fileLabel').textContent = isHost ? 'Add sweaters' : hasMine ? 'Replace my sweater' : 'Add my sweater';
  renderStatus();
}

function renderStatus() {
  const full = players.size >= maxPlayers, hasMine = mine.size > 0, left = alive().length;
  statusEl.textContent = flashText ? flashText
    : noRoom ? noRoom
    : !connected ? 'Connecting…'
    : phase === 'over' ? `${alive()[0]?.name || 'Someone'} wins!`
    : phase !== 'setup' ? `${left} sweaters still standing.`
    : isHost ? (players.size < 2 ? 'Waiting for at least two sweaters.' : 'Release the yarn when everyone is in place. You can move or remove any sweater.')
    : hasMine ? 'Drag your sweater where you want it. The host starts the round.'
    : full ? `The board is full at ${maxPlayers} sweaters.`
    : 'Add your sweater, then drag it to your spot.';
  $('viewers').textContent = viewers > 1 ? `${viewers} people are here.` : '';
}

// The host's list of who won recent rounds, newest first. The server keeps it and only hands it to the host.
async function loadWinners() {
  if (!isHost) return;
  const { winners } = await api('/api/winners').catch(() => ({ winners: null }));
  if (!winners) return;
  $('noWinners').hidden = winners.length > 0;
  $('winners').replaceChildren(...winners.map(w => {
    const li = document.createElement('li'), dot = document.createElement('i'), name = document.createElement('b'), info = document.createElement('em');
    dot.style.background = w.color; name.textContent = w.name;
    info.textContent = `${new Date(w.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · beat ${w.players - 1}`;
    li.append(dot, name, info);
    return li;
  }));
}

/* ---------- the start page ---------- */
// The plain link, with no game in it. Anyone can start a game here and becomes its host. The main host also sees every open game.
function copyButton(label, text) {
  const b = document.createElement('button');
  b.className = 'mini'; b.textContent = label;
  b.onclick = () => navigator.clipboard?.writeText(text).then(() => { b.textContent = 'Copied'; setTimeout(() => { b.textContent = label; }, 1500); });
  return b;
}

async function loadRooms() {
  if (room || !hostKey) return;
  const { rooms, idleMinutes } = await api('/api/rooms').catch(() => ({ rooms: null }));
  if (!rooms) return;
  $('openGames').hidden = false; $('noRooms').hidden = rooms.length > 0;
  $('rooms').replaceChildren(...rooms.map(r => {
    const li = document.createElement('li'), name = document.createElement('b'), info = document.createElement('em'), row = document.createElement('div'), go = document.createElement('a'), x = document.createElement('button');
    name.textContent = r.name;
    info.textContent = `${r.players} sweater${r.players === 1 ? '' : 's'} · ${r.viewers} here · ${r.playing ? 'playing' : r.idle < 1 ? 'active now' : `quiet ${r.idle} min`}`;
    info.title = `Closes by itself after ${idleMinutes} quiet minutes`;
    go.className = 'mini'; go.textContent = 'Open as host'; go.href = roomLink(r.name, hostKey);
    x.className = 'mini'; x.textContent = 'Close'; x.title = 'Close this game and remove its sweaters';
    x.onclick = () => { if (confirm(`Close the game “${r.name}” and remove its ${r.players} sweaters? Everyone in it will be disconnected.`)) api('/api/close', { name: r.name }).then(loadRooms).catch(startError); };
    row.append(go, copyButton('Player link', roomLink(r.name)), copyButton('Host link', roomLink(r.name, r.key)), x);
    li.append(name, info, row);
    return li;
  }));
}
const startError = err => { $('roomError').textContent = err.message; $('roomError').hidden = false; };
$('newRoom').onsubmit = e => {
  e.preventDefault(); $('roomError').hidden = true;
  // straight into the new game as its host
  api('/api/room', { name: $('roomInput').value }).then(r => { location.href = roomLink(r.name, r.key); }).catch(startError);
};
setInterval(() => { if (!document.hidden) loadRooms(); }, 15000);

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

function setPhase(next) {
  if (phase === next) return;
  phase = next;
  if (phase !== 'setup' && dragging) dragging = null;
  all().forEach(paint); renderList();
}

// A new round script from the server (or null when the host opens the board for rearranging).
function setRound(r) {
  if (r && round && r.startAt === round.startAt) return; // same round again, after a reconnect
  round = r; leg = 0; outIdx = 0;
  trail = []; ghosts.forEach(l => l.style.opacity = 0);
  all().forEach(p => { p.out = p.gone = p.champ = false; p.rank = 0; });
  $('winner').hidden = true; $('count').hidden = true;
  ballEl.hidden = !r; ballEl.classList.remove('ready');
  phase = ''; // force a repaint of everything for the new phase
  if (!r) { ball = null; return setPhase('setup'); }
  ball = { x: r.legs[0][1], y: r.legs[0][2], r: r.r0, color: r.color, rot: 0 };
  setPhase('countdown'); drawBall();
  if (!running) { running = true; lastFrame = performance.now(); requestAnimationFrame(frame); }
}

// Show the round as it stands right now on the server's clock. Anyone who joins late lands at the same moment as everyone else.
function frame(now) {
  if (!round) { running = false; return; }
  const dt = Math.min((now - lastFrame) / 1000, .1); lastFrame = now;
  const T = (Date.now() + clockOffset - round.startAt) / 1000;
  if (T < 0) {
    $('count').hidden = false; $('count').textContent = clamp(Math.ceil(-T), 1, 3);
    ballEl.classList.add('ready');
    return requestAnimationFrame(frame);
  }
  $('count').hidden = true; ballEl.classList.remove('ready');

  const t = Math.min(T, round.end), legs = round.legs, outs = round.outs;
  while (leg + 1 < legs.length && legs[leg + 1][0] <= t) leg++;
  const [t0, x0, y0, vx, vy] = legs[leg], before = { x: ball.x, y: ball.y };
  let changed = false;
  while (outIdx < outs.length && outs[outIdx][0] <= t) {
    const [at, id, r] = outs[outIdx++], p = players.get(id);
    ball.r = r; changed = true;
    if (p) { p.out = true; p.outAt = at; p.rank = outs.length - outIdx + 2; ball.color = p.color; }
  }
  ball.x = clamp(x0 + vx * (t - t0), ball.r, W - ball.r); ball.y = clamp(y0 + vy * (t - t0), ball.r, H - ball.r);
  if (T < round.end) ball.rot += vx * dt / ball.r * 57.3;
  all().forEach(p => {
    const gone = p.out && T - p.outAt > UNRAVEL_SECS, champ = T >= round.end && p.id === round.winner;
    if (gone !== p.gone || champ !== p.champ || changed) { p.gone = gone; p.champ = champ; paint(p); }
  });

  // each trail point remembers which way is sideways and how far the ball had rolled, so the strand can wave
  const step = Math.hypot(ball.x - before.x, ball.y - before.y), sp = Math.hypot(vx, vy), last = trail[trail.length - 1];
  if (step > 0 && step < 200) trail.push({ x: ball.x, y: ball.y, nx: -vy / sp, ny: vx / sp, s: (last ? last.s : 0) + step, color: ball.color, t: now });
  else if (step >= 200) trail = []; // joined part-way through, or the tab was asleep: no streak across the board
  while (trail.length && now - trail[0].t > TRAIL_SECS * 1000) trail.shift();
  drawBall();

  if (T < round.end) { setPhase('playing'); if (changed) renderList(); }
  else if (T < round.end + 1.3) { setPhase('ending'); if (changed) renderList(); }
  else if (phase !== 'over') {
    const champ = players.get(round.winner);
    if (champ) { $('winImg').src = champ.img.src; $('winName').textContent = champ.name; $('winner').hidden = false; }
    setPhase('over'); setTimeout(loadWinners, 300);
  }
  if (phase === 'over' && !trail.length) { running = false; return; }
  requestAnimationFrame(frame);
}

/* ---------- controls ---------- */
const startRound = () => api('/api/start').catch(report);
const openBoard = () => api('/api/setup').catch(report);
startBtn.onclick = startRound;
$('rematch').onclick = startRound;
$('rearrange').onclick = openBoard;
$('sample').onclick = addSample;
$('clear').onclick = () => { if (confirm(`Remove all ${players.size} sweaters from the board for everyone? This cannot be undone.`)) api('/api/clear').catch(report); };
$('file').onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
$('full').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : arena.requestFullscreen?.());
document.addEventListener('fullscreenchange', () => { $('full').textContent = document.fullscreenElement ? 'Exit full screen' : 'Full screen'; });
const joinUrl = roomLink(room);
$('allRooms').href = roomLink('', hostKey);
$('roomName').textContent = room ? `Game: ${room}` : ''; $('roomName').hidden = !room;
$('joinLink').textContent = joinUrl; $('joinLink').href = joinUrl;
$('copy').onclick = () => navigator.clipboard?.writeText(joinUrl).then(() => { $('copy').textContent = 'Copied'; setTimeout(() => { $('copy').textContent = 'Copy link'; }, 1500); });

renderList();
if (room) connect();
else { document.body.classList.add('start'); $('startPage').hidden = false; loadRooms(); }
