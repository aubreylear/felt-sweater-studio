#!/usr/bin/env python3
"""Last Sweater Standing: the shared-board server.

Everyone who opens the page sees the same board. Players upload and place their own sweater; the host
(whoever opens the page with ?host=<HOST_KEY>) releases the yarn. The server works out the whole round
up front (every bounce and every unraveling) and sends that script to all browsers, which play it back
against the server's clock so everyone watches the same round.

No dependencies beyond Python 3.8+. Run:  python3 server.py   (PORT and HOST_KEY come from the environment)
Everything lives in memory and a temp folder, so a restart clears the board.
"""
import hmac
import json
import math
import os
import queue
import random
import re
import secrets
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
STUDIO = os.path.dirname(HERE)
UPLOADS = tempfile.mkdtemp(prefix='sweaters-')

W, H, SWEATER_W, MAX_PLAYERS = 1600, 900, 95, 60
MAX_UPLOAD = 4 * 1024 * 1024
START_SPEED, MAX_SPEED, COUNTDOWN = 430, 900, 3.0
YARN = '#b3402e'
HOST_KEY = os.environ.get('HOST_KEY') or secrets.token_urlsafe(6)
IMAGE_TYPES = {'image/gif', 'image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'}
COLOR = re.compile(r'^(#[0-9a-fA-F]{6}|rgb\(\d{1,3} \d{1,3} \d{1,3}\))$')

# Pages and scripts the server hands out; nothing else on disk is reachable.
STATIC = {
    '/': (HERE, 'index.html'), '/game.js': (HERE, 'game.js'), '/styles.css': (HERE, 'styles.css'), '/viget.png': (HERE, 'viget.png'),
    '/studio/': (STUDIO, 'index.html'), '/studio/app.js': (STUDIO, 'app.js'), '/studio/styles.css': (STUDIO, 'styles.css'),
}
MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png'}

lock = threading.RLock()
players = {}        # id -> sweater; keys starting with "_" stay on the server
subscribers = set() # one queue per open browser tab
state = {'round': None, 'starting': False, 'next_id': 1, 'last_start': None}
winners = []       # one entry per round, newest last; an entry only counts once its round has finished playing


def now_ms():
    return int(time.time() * 1000)


def public(p):
    return {k: v for k, v in p.items() if not k.startswith('_')}


def broadcast(msg):
    msg['now'] = now_ms()
    data = json.dumps(msg, separators=(',', ':'))
    with lock:
        for q in list(subscribers):
            try:
                q.put_nowait(data)
            except queue.Full:  # a tab that stopped listening; it will reconnect and get the full board again
                subscribers.discard(q)


def forget_unfinished():
    """A round that is cut short (cleared or restarted before the yarn finished) has no winner."""
    while winners and winners[-1]['at'] > now_ms():
        winners.pop()


def clamp(v, lo, hi):
    return max(lo, min(hi, v))


def number(v, default=0.0):
    try:
        v = float(v)
        return v if math.isfinite(v) else default
    except (TypeError, ValueError):
        return default


def put_on_board(p, x, y):
    p['x'] = round(clamp(number(x), 0, W - p['w']), 1)
    p['y'] = round(clamp(number(y), 0, H - p['h'] - 26), 1)


def clean_name(name):
    return re.sub(r'\s+', ' ', str(name or '')).strip()[:24]


# ---------- the round ----------
def bounce(rnd, vx, vy, nx, ny):
    """Bounce off a wall with a small random twist, so the ball never settles into a loop that misses someone forever."""
    speed = min(math.hypot(vx, vy) * 1.03, MAX_SPEED)
    a = math.atan2(vy, vx) + rnd.uniform(-.22, .22)
    vx, vy = math.cos(a), math.sin(a)
    # keep it moving away from the wall it just hit, and never almost flat or almost straight up
    if nx: vx = abs(vx) * nx
    if ny: vy = abs(vy) * ny
    if abs(vx) < .3: vx = math.copysign(.3, vx)
    if abs(vy) < .3: vy = math.copysign(.3, vy)
    n = math.hypot(vx, vy)
    return vx / n * speed, vy / n * speed


def simulate(ps, last_start):
    """Play a whole round at once. Returns the ball's straight-line legs and the order the sweaters unravel in."""
    rnd = random.Random()
    n = len(ps)
    # the ball starts small and grows with every sweater it eats, ending no bigger than the smallest sweater
    r_max = min(min(p['w'], p['h']) for p in ps) / 2
    r_min = r_max * .4
    # start in a random clear spot, away from where it started last time, so every round takes a new path
    spots = []
    for _ in range(400):
        x, y = rnd.uniform(r_min, W - r_min), rnd.uniform(r_min, H - r_min)
        d = min(math.hypot(p['x'] + p['w'] / 2 - x, p['y'] + p['h'] / 2 - y) - p['w'] * .6 for p in ps)
        spots.append((d, x, y))
    spots.sort(reverse=True)
    clear = [s for s in spots if s[0] > r_min + 50]
    if len(clear) < 8:
        clear = spots[:8]  # crowded board: settle for the emptiest few
    fresh = [s for s in clear if not last_start or math.hypot(s[1] - last_start[0], s[2] - last_start[1]) > 350]
    _, x, y = rnd.choice(fresh or clear)
    a = math.radians(rnd.randrange(4) * 90 + rnd.uniform(28, 62))
    x, y, vx, vy = round(x, 2), round(y, 2), round(math.cos(a) * START_SPEED, 2), round(math.sin(a) * START_SPEED, 2)
    start = (x, y)
    # the part of each sweater picture that counts as a hit: a little inside the edges, since the image has empty margins
    alive = [(p['id'], p['x'] + p['w'] * .14, p['y'] + p['h'] * .1, p['x'] + p['w'] * .86, p['y'] + p['h'] * .9) for p in ps]
    legs, outs = [[0, x, y, vx, vy]], []
    t, dt, r = 0.0, 1 / 60, r_min
    while len(alive) > 1 and t < 1800:
        t += dt
        x += vx * dt
        y += vy * dt
        nx = ny = 0
        if x < r: x, nx = r, 1
        elif x > W - r: x, nx = W - r, -1
        if y < r: y, ny = r, 1
        elif y > H - r: y, ny = H - r, -1
        if nx or ny:
            vx, vy = bounce(rnd, vx, vy, nx, ny)
            # carry on from exactly the numbers the browsers get, so their playback matches this run
            x, y, vx, vy = round(x, 2), round(y, 2), round(vx, 2), round(vy, 2)
            legs.append([round(t, 4), x, y, vx, vy])
        rr = r * r
        for i, (pid, x1, y1, x2, y2) in enumerate(alive):
            cx, cy = clamp(x, x1, x2), clamp(y, y1, y2)
            if (x - cx) ** 2 + (y - cy) ** 2 < rr:
                del alive[i]
                r = r_min + (r_max - r_min) * (n - len(alive)) / (n - 1)
                outs.append([round(t, 4), pid, round(r, 2)])
                break
    while len(alive) > 1:  # half an hour without a winner should never happen; if it does, end it
        pid = alive.pop(rnd.randrange(len(alive)))[0]
        outs.append([round(t, 4), pid, round(r_max, 2)])
    return {'legs': legs, 'outs': outs, 'end': round(t, 4), 'winner': alive[0][0], 'r0': round(r_min, 2), 'color': YARN}, start


# ---------- requests ----------
class Handler(BaseHTTPRequestHandler):
    server_version = 'LastSweaterStanding'

    def log_message(self, fmt, *args):
        pass

    def reply(self, code, body=b'', ctype='application/json', headers=()):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        elif isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('X-Content-Type-Options', 'nosniff')
        for k, v in headers:
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def fail(self, code, message):
        self.reply(code, {'error': message})

    def is_host(self, key=None):
        key = key if key is not None else self.headers.get('X-Host', '')
        return hmac.compare_digest(str(key).encode(), HOST_KEY.encode())

    def token(self):
        t = self.headers.get('X-Token', '')
        return t if 8 <= len(t) <= 64 else None

    def do_GET(self):
        url = urlparse(self.path)
        if url.path == '/studio':
            return self.reply(301, headers=[('Location', '/studio/')])
        if url.path in STATIC:
            folder, name = STATIC[url.path]
            try:
                with open(os.path.join(folder, name), 'rb') as f:
                    body = f.read()
            except OSError:
                return self.fail(404, 'Not found')
            return self.reply(200, body, MIME[os.path.splitext(name)[1]], [('Cache-Control', 'no-cache')])
        if url.path.startswith('/img/'):
            return self.image(url.path[5:])
        if url.path == '/events':
            return self.events(parse_qs(url.query))
        if url.path == '/healthz':
            return self.reply(200, 'ok', 'text/plain')
        self.fail(404, 'Not found')

    def image(self, pid):
        with lock:
            p = players.get(int(pid)) if pid.isdigit() else None
            ctype = p and p['_type']
        try:
            with open(os.path.join(UPLOADS, pid), 'rb') as f:
                body = f.read()
        except OSError:
            p = None
        if not p:
            return self.fail(404, 'Not found')
        # uploads are only ever shown as pictures; the sandbox stops an uploaded SVG doing anything if opened directly
        self.reply(200, body, ctype, [('Cache-Control', 'public, max-age=86400'), ('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'")])

    def events(self, query):
        token = (query.get('token') or [''])[0]
        host = self.is_host((query.get('host') or [''])[0])
        q = queue.Queue(maxsize=3000)
        with lock:
            subscribers.add(q)
            first = {'type': 'state', 'players': [public(p) for p in players.values()], 'round': state['round'], 'host': host,
                     'mine': [p['id'] for p in players.values() if p['_owner'] == token], 'max': MAX_PLAYERS, 'now': now_ms()}
        broadcast({'type': 'viewers', 'n': len(subscribers)})
        try:
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream')
            self.send_header('Cache-Control', 'no-cache')
            self.send_header('X-Accel-Buffering', 'no')
            self.end_headers()
            self.wfile.write(('data: ' + json.dumps(first, separators=(',', ':')) + '\n\n').encode())
            self.wfile.flush()
            while q in subscribers:
                try:
                    chunk = 'data: ' + q.get(timeout=15) + '\n\n'
                except queue.Empty:
                    chunk = ': still here\n\n'  # keeps proxies from closing a quiet connection
                self.wfile.write(chunk.encode())
                self.wfile.flush()
        except OSError:
            pass
        finally:
            with lock:
                subscribers.discard(q)
            broadcast({'type': 'viewers', 'n': len(subscribers)})

    def do_POST(self):
        url = urlparse(self.path)
        token = self.token()
        if not token:
            return self.fail(400, 'Missing player token')
        length = int(number(self.headers.get('Content-Length'), 0))
        if url.path == '/api/sweater':
            if length > MAX_UPLOAD:
                return self.fail(413, 'That picture is too big (4 MB at most).')
            return self.do_sweater(token, parse_qs(url.query), self.rfile.read(length))
        if length > 4096:
            return self.fail(413, 'Too much')
        try:
            body = json.loads(self.rfile.read(length) or b'{}')
        except ValueError:
            return self.fail(400, 'Bad request')
        action = {'/api/move': self.do_move, '/api/name': self.do_name, '/api/remove': self.do_remove, '/api/start': self.do_start, '/api/setup': self.do_setup, '/api/clear': self.do_clear, '/api/winners': self.do_winners}.get(url.path)
        if not action:
            return self.fail(404, 'Not found')
        action(token, body)

    def busy(self):
        if state['round'] or state['starting']:
            self.fail(409, 'A round is in progress. Wait for the host to open the board again.')
            return True
        return False

    def editable(self, token, body):
        """The sweater named in the request, if this person may change it right now."""
        p = players.get(body.get('id'))
        if not p:
            self.fail(404, 'That sweater is gone.')
        elif p['_owner'] != token and not self.is_host():
            self.fail(403, 'That is not your sweater.')
        elif not self.busy():
            return p
        return None

    def do_sweater(self, token, query, data):
        get = lambda k: (query.get(k) or [''])[0]
        ctype = (self.headers.get('Content-Type') or '').split(';')[0].strip().lower()
        if ctype not in IMAGE_TYPES or not data:
            return self.fail(415, 'Please upload a GIF (or a PNG, JPEG, WebP or SVG picture).')
        host = self.is_host()
        with lock:
            if self.busy():
                return
            # one sweater per player: uploading again swaps the picture. The host can add as many as they like.
            p = None if (host and get('new')) else next((q for q in players.values() if q['_owner'] == token), None)
            if not p and len(players) >= MAX_PLAYERS:
                return self.fail(409, 'The board is full.')
            ratio = clamp(number(get('ratio'), .87), .4, 1.5)
            color = get('color') if COLOR.match(get('color')) else YARN
            name = clean_name(get('name'))
            if p:
                p.update(h=round(SWEATER_W * ratio, 1), color=color, v=p['v'] + 1, _type=ctype)
                if name: p['name'] = name
                put_on_board(p, p['x'], p['y'])
            else:
                pid = state['next_id']
                state['next_id'] += 1
                p = {'id': pid, 'name': name or 'Sweater %d' % pid, 'color': color, 'w': SWEATER_W, 'h': round(SWEATER_W * ratio, 1), 'v': 1, '_owner': token, '_type': ctype}
                put_on_board(p, number(get('x'), W / 2) - p['w'] / 2, number(get('y'), H / 2) - p['h'] / 2)
                players[pid] = p
            with open(os.path.join(UPLOADS, str(p['id'])), 'wb') as f:
                f.write(data)
            out = public(p)
            broadcast({'type': 'player', 'p': out})
        self.reply(200, {'player': out})

    def do_move(self, token, body):
        with lock:
            p = self.editable(token, body)
            if not p:
                return
            put_on_board(p, body.get('x'), body.get('y'))
            broadcast({'type': 'move', 'id': p['id'], 'x': p['x'], 'y': p['y']})
        self.reply(200, {})

    def do_name(self, token, body):
        with lock:
            p = self.editable(token, body)
            if not p:
                return
            p['name'] = clean_name(body.get('name')) or 'Sweater %d' % p['id']
            broadcast({'type': 'player', 'p': public(p)})
        self.reply(200, {})

    def do_remove(self, token, body):
        with lock:
            p = self.editable(token, body)
            if not p:
                return
            del players[p['id']]
            try:
                os.remove(os.path.join(UPLOADS, str(p['id'])))
            except OSError:
                pass
            broadcast({'type': 'remove', 'id': p['id']})
        self.reply(200, {})

    def do_start(self, token, body):
        if not self.is_host():
            return self.fail(403, 'Only the host can release the yarn.')
        with lock:
            if state['starting']:
                return self.fail(409, 'Already starting.')
            if len(players) < 2:
                return self.fail(409, 'Add at least two sweaters to play.')
            state['starting'] = True  # freezes the board while the round is worked out
            snapshot = [dict(p) for p in players.values()]
            last = state['last_start']
        try:
            rnd, begin = simulate(snapshot, last)
        finally:
            with lock:
                state['starting'] = False
        with lock:
            rnd['startAt'] = now_ms() + int(COUNTDOWN * 1000) + 400
            forget_unfinished()
            champ = next(p for p in snapshot if p['id'] == rnd['winner'])
            winners.append({'name': champ['name'], 'color': champ['color'], 'players': len(snapshot), 'at': rnd['startAt'] + int(rnd['end'] * 1000) + 1300})
            del winners[:-50]
            state['round'], state['last_start'] = rnd, begin
            broadcast({'type': 'round', 'round': rnd})
        self.reply(200, {})

    def do_setup(self, token, body):
        if not self.is_host():
            return self.fail(403, 'Only the host can do that.')
        with lock:
            forget_unfinished()
            state['round'] = None
            broadcast({'type': 'round', 'round': None})
        self.reply(200, {})

    def do_clear(self, token, body):
        if not self.is_host():
            return self.fail(403, 'Only the host can clear the board.')
        with lock:
            if state['starting']:
                return self.fail(409, 'A round is starting.')
            for pid in list(players):
                try:
                    os.remove(os.path.join(UPLOADS, str(pid)))
                except OSError:
                    pass
            players.clear()
            forget_unfinished()
            state['round'] = None
            broadcast({'type': 'clear'})
        self.reply(200, {})

    def do_winners(self, token, body):
        if not self.is_host():
            return self.fail(403, 'Only the host can see the winners list.')
        with lock:
            done = [w for w in winners if w['at'] <= now_ms()]
        self.reply(200, {'winners': done[::-1][:20]})


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 128


if __name__ == '__main__':
    port = int(os.environ.get('PORT', 8643))
    print('Last Sweater Standing is running on port %d' % port, flush=True)
    print('Players open  /            Host opens  /?host=%s' % HOST_KEY, flush=True)
    Server(('0.0.0.0', port), Handler).serve_forever()
