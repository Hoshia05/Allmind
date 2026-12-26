// "Public page" service: a tiny, separate HTTP listener a module can ask for (module.json "publicPage": true) to show ONE read-only page
// to people outside the LAN (a tunnel such as Tailscale Funnel or Cloudflare Tunnel points at this port only).
// It is not the dashboard: no dashboard routes, no /api, no cookies, no PIN or session reuse, no CORS, GET only
// (one exception a module must ask for at runtime: a single POST action route, see setPost()).
//   - Off by default. It listens only between start() and stop() (a module starts it for a live session), on 127.0.0.1 only.
//   - It serves exactly what the module registers at start(): static files, small JSON reads and one live (SSE) feed.
//     Everything else, and every malformed or tricky path, is the same empty 404.
//   - Every start() makes a new unguessable token; all URLs live under /<token>/, so a link from an earlier run is dead.
//   - Live connections are capped per client (clientKey(): forwarded headers only from a loopback connection) and in total. Over a cap the arriving
//     client's own oldest feed is dropped; at the total cap a client with no feed is refused (503). Nobody else's feed is ever closed for it.
//     One log line per minute. One socket serves one live feed at a time.
// setPost(name, handler | null): ONE small POST action route (JSON object body, 256 bytes max, 20 well-formed requests/second for the whole listener,
//   at most 4 bodies being read at once, each cut off after 3 seconds).
//   handler(body) → optional status (204 default, 400 = the visitor's input was bad); a throw is a 400. Nothing but this exact path and method.
// Routes (path under the token → what to serve):  '' | 'app.js' | …: { body, type }   state: { json: () => value }   events: { live: () => [[event, data], …] }
import http from 'node:http';
import crypto from 'node:crypto';
import net from 'node:net';

const DEFAULT_PORT = 8788;
const MAX_URL = 200;
const MAX_PER_CLIENT = 10;
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const MAX_BODY = 256;
const POST_PER_SEC = 20;
const POST_INFLIGHT = 4;
const POST_BODY_MS = 3000;
const SAFE_NAME = /^[A-Za-z0-9_-]{1,32}$/;
const SAFE_PATH = /^\/[A-Za-z0-9_\-./]*$/;

const isLoopback = (a) => a === '::1' || /^(::ffff:)?127\./i.test(a || '');
// One address, one spelling: IPv4 as dotted quad; IPv6 expanded to 8 groups, an IPv4-mapped one (::ffff:a.b.c.d or ::ffff:hhhh:hhhh) turned back into
// its IPv4 form, anything else compressed the standard way (longest zero run, lowercase). A zone id (%eth0) is dropped. '' when it is not one address.
const v6Groups = (t) => {
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(t);
  if (tail) {
    const o = tail[1].split('.').map(Number);
    t = t.slice(0, -tail[1].length) + ((o[0] << 8) | o[1]).toString(16) + ':' + ((o[2] << 8) | o[3]).toString(16);
  }
  const [head, rest, extra] = t.split('::');
  if (extra !== undefined) return null;
  const a = head ? head.split(':') : [];
  const b = rest === undefined ? [] : rest ? rest.split(':') : [];
  const fill = rest === undefined ? 0 : 8 - a.length - b.length;
  if (fill < (rest === undefined ? 0 : 1)) return null;
  const g = [...a, ...Array(fill).fill('0'), ...b].map((x) => parseInt(x, 16));
  return g.length === 8 && g.every((x) => x >= 0 && x <= 0xffff) ? g : null;
};
const validIp = (v) => {
  const t = String(v || '').trim().toLowerCase().replace(/%.*$/, '');
  const kind = net.isIP(t);
  if (kind === 4) return t;
  if (kind !== 6) return '';
  const g = v6Groups(t);
  if (!g) return '';
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
  let best = [-1, 0];
  for (let i = 0; i < 8;) {
    if (g[i] !== 0) { i++; continue; }
    let j = i;
    while (j < 8 && g[j] === 0) j++;
    if (j - i > best[1]) best = [i, j - i];
    i = j;
  }
  const h = g.map((x) => x.toString(16));
  if (best[1] < 2) return h.join(':');
  return `${h.slice(0, best[0]).join(':')}::${h.slice(best[0] + best[1]).join(':')}`;
};
// Who a request is from, as the key for the per-client feed cap. The listener cannot authenticate a forwarded header; the one thing it can
// check is that the connection itself came from this machine (where the tunnel client runs). So:
//   1. a connection that did not come from loopback is keyed by its socket address and every forwarded header is ignored;
//   2. from loopback, the LAST X-Forwarded-For entry (appended by the nearest proxy, so a viewer cannot replace it) wins,
//      then Cf-Connecting-IP (Cloudflare overwrites a viewer's copy; a tunnel that forwards it unchanged makes it viewer-chosen);
//   3. the X-Forwarded-For value used is its last list entry; Cf-Connecting-IP must be exactly one address (a duplicated header, which Node joins into a list,
//      or junk is skipped); with nothing usable the key is the socket address;
//   4. every spelling of one address (IPv6 zero-padding or compression, hex or dotted IPv4-mapped) gives the same key.
// A spoofed key can only choose which bucket the spoofer's own feeds land in; see attachLive for what that can and cannot displace.
export function clientKey(req) {
  const sock = String(req.socket?.remoteAddress || '');
  if (!isLoopback(sock)) return validIp(sock) || sock.slice(0, 64);
  const h = req.headers || {};
  const xff = validIp(String(h['x-forwarded-for'] || '').split(',').pop());
  if (xff) return xff;
  return validIp(h['cf-connecting-ip']) || validIp(sock) || sock.slice(0, 64);
}

export function createPublicPage({ port = DEFAULT_PORT, host = '127.0.0.1', maxLive = 200, maxPerClient = MAX_PER_CLIENT, maxBuffer = 256 * 1024, maxPostInflight = POST_INFLIGHT, postBodyMs = POST_BODY_MS, drainMs = 500, log = () => {}, now = Date.now } = {}) {
  let server = null;
  let token = '';
  let routes = new Map();
  const live = new Map();        // response → drop(), oldest first
  const liveKey = new WeakMap(); // response → the client it belongs to
  const pending = new WeakMap(); // socket → responses not finished yet
  let lastCapLog = -Infinity;
  let rejected = 0;
  let post = null;          // { name, handler } while a module has asked for its one POST route
  let postWindow = -1;      // the whole-second bucket the rate limit counts in
  let postCount = 0;
  let postBusy = 0;         // POST bodies being read right now

  const headers = (extra = {}) => ({
    'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', ...extra,
  });
  const notFound = (res) => { res.writeHead(404, headers({ 'Content-Type': 'text/plain; charset=utf-8' })); res.end('Not found'); };
  const tokenOk = (given) => {
    const a = Buffer.from(given);
    const b = Buffer.from(token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  const dropFeed = (res) => { live.get(res)?.(); try { res.end(); } catch {} };
  const sse = (res, ev, data) => res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
  const writeLive = (res, payload) => {
    if (res.writableEnded || res.destroyed || res.writableLength > maxBuffer) {
      live.get(res)?.();
      try { res.destroy(); } catch {}
      return;
    }
    try { res.write(payload); } catch { live.get(res)?.(); }
  };

  const reply = (res, status) => { res.writeHead(status, headers({ 'Content-Type': 'text/plain; charset=utf-8' })); res.end(status === 204 ? undefined : String(status)); };
  const rateOk = () => {
    const w = Math.floor(now() / 1000);
    if (w !== postWindow) { postWindow = w; postCount = 0; }
    return ++postCount <= POST_PER_SEC;
  };

  // the one POST action: checked in order (path/token, content type, free slot), then the body is read with a hard size cap and a short deadline;
  // only a well-formed JSON object counts toward the rate limit, so junk from a link holder cannot use up the friend's budget
  function handlePost(req, res, sub) {
    const cur = post;
    if (!cur || sub !== cur.name || !/^application\/json(\s*;|$)/i.test(req.headers['content-type'] || '')) return notFound(res);
    if (postBusy >= maxPostInflight) { res.writeHead(503, headers({ 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '1', Connection: 'close' })); return res.end('Busy'); }
    const declared = Number(req.headers['content-length']);
    if (declared > MAX_BODY) { res.writeHead(413, headers({ 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' })); return res.end('Too large'); }
    const chunks = [];
    let size = 0;
    let done = false;
    postBusy++;
    const release = () => { if (postBusy > 0 && !released) { released = true; postBusy--; } clearTimeout(deadline); };
    let released = false;
    const deadline = setTimeout(() => { if (done) return; done = true; release(); req.socket.destroy(); }, postBodyMs);
    deadline.unref?.();
    req.on('close', release);
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > MAX_BODY) {
        done = true;
        release();
        res.writeHead(413, headers({ 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' }));
        res.end('Too large');
        return;
      }
      chunks.push(c);
    });
    req.on('error', () => { done = true; release(); });
    req.on('end', () => {
      if (done) return;
      done = true;
      release();
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reply(res, 400); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return reply(res, 400);
      if (!rateOk()) { res.writeHead(429, headers({ 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '1', Connection: 'close' })); return res.end('Too many requests'); }
      let status = 204;
      try { if (post === cur) status = cur.handler(body) || 204; } catch { status = 400; }
      reply(res, status === 400 ? 400 : 204);
    });
  }

  function handle(req, res) {
    const sock = req.socket;
    const others = pending.get(sock) || 0;
    pending.set(sock, others + 1);
    let settled = false;
    const settle = () => { if (!settled) { settled = true; pending.set(sock, (pending.get(sock) || 1) - 1); } };
    res.on('finish', settle);
    res.on('close', settle);
    try {
      const isPost = req.method === 'POST';
      if ((req.method !== 'GET' && !isPost) || !req.url || req.url.length > MAX_URL) return notFound(res);
      const q = req.url.indexOf('?');
      const p = q < 0 ? req.url : req.url.slice(0, q);
      // only plain ASCII path characters: no %-escapes, backslashes, NULs or dot segments, so there is nothing to decode or normalise
      if (!SAFE_PATH.test(p) || p.includes('..') || p.includes('//')) return notFound(res);
      const [, first, ...rest] = p.split('/');
      if (!first || !token || !tokenOk(first)) return notFound(res);
      const sub = rest.join('/');
      if (isPost) return rest.length === 1 ? handlePost(req, res, sub) : notFound(res);
      if (rest.length > 1 || !routes.has(sub)) return notFound(res);
      const r = routes.get(sub);
      if (r.live) return others ? busy(res) : attachLive(req, res, r);
      if (r.json) {
        const body = JSON.stringify(r.json());
        res.writeHead(200, headers({ 'Content-Type': 'application/json; charset=utf-8' }));
        return res.end(body);
      }
      res.writeHead(200, headers({ 'Content-Type': r.type || 'application/octet-stream' }));
      res.end(r.body);
    } catch (e) {
      log(`[public-page] ${e.message}`);
      if (!res.headersSent) notFound(res); else res.end();
    }
  }

  const busy = (res) => { res.writeHead(503, headers({ 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '10', Connection: 'close' })); res.end('Busy'); };

  function noteCap(refused) {
    rejected++;
    if (now() - lastCapLog >= 60000) {
      lastCapLog = now();
      log(`[public-page] 접속이 많아서 ${refused ? '새 접속' : '오래된 접속'} ${rejected}개를 ${refused ? '받지 않았어요' : '정리했어요'} (전체 ${maxLive}개, 한 곳당 ${maxPerClient}개)`);
      rejected = 0;
    }
  }

  function attachLive(req, res, r) {
    const who = clientKey(req);
    const mine = [...live.keys()].filter((o) => liveKey.get(o) === who);
    // Over a cap, only the arriving client's own oldest feed is closed. A feed that belongs to anyone else is never displaced:
    // if the listener is full and this client holds none, the newcomer is refused (503, the page retries by itself).
    if (mine.length >= maxPerClient || live.size >= maxLive) {
      if (!mine.length) { noteCap(true); return busy(res); }
      dropFeed(mine[0]);
      noteCap(false);
    }
    res.writeHead(200, headers({ 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' }));
    res.write('retry: 3000\n\n');
    for (const [ev, data] of r.live()) sse(res, ev, data);
    const drop = () => { clearInterval(ping); live.delete(res); };
    const ping = setInterval(() => writeLive(res, ': ping\n\n'), 15000);
    ping.unref?.();
    live.set(res, drop);
    liveKey.set(res, who);
    req.on('close', drop);
    res.on('close', drop);
    res.on('error', drop);
  }

  return {
    get running() { return !!server; },
    get token() { return token; },
    get live() { return live.size; },
    get address() { return server?.address() || null; },
    // routes = the map, or a function (info) => map when the page needs its own base path (info.base = '/<token>/')
    start(routesOrFn) {
      if (server) return Promise.reject(new Error('공개 페이지가 이미 열려 있어요'));
      return new Promise((resolve, reject) => {
        const t = crypto.randomBytes(12).toString('base64url');
        const srv = http.createServer({ connectionsCheckingInterval: 2000 }, handle);
        srv.headersTimeout = 10000;
        srv.requestTimeout = 10000;
        srv.keepAliveTimeout = 5000;
        srv.maxHeadersCount = 40;
        srv.maxConnections = maxLive + 100;
        srv.on('clientError', (err, sock) => { try { sock.destroy(); } catch {} });
        srv.once('error', (e) => reject(new Error(e.code === 'EADDRINUSE' ? `포트 ${port}를 이미 다른 프로그램이 쓰고 있어요` : `공개 페이지를 열지 못했어요: ${e.message}`)));
        srv.listen(port, host, () => {
          srv.removeAllListeners('error');
          srv.on('error', (e) => log(`[public-page] ${e.message}`));
          const info = { token: t, base: `/${t}/`, port: srv.address().port };
          try {
            const map = typeof routesOrFn === 'function' ? routesOrFn(info) : routesOrFn;
            routes = new Map(Object.entries(map || {}));
          } catch (e) { srv.close(); return reject(e); }
          token = t;
          server = srv;
          resolve(info);
        });
      });
    },
    // a module's one POST action; null removes it. Works while running (the route appears/disappears at once, same link); stop() clears it
    setPost(name, handler) {
      if (!handler) { post = null; return; }
      if (!SAFE_NAME.test(String(name)) || typeof handler !== 'function') throw new Error('POST 경로 이름이 올바르지 않아요');
      if (post && post.name !== name) throw new Error('POST 경로는 하나만 쓸 수 있어요');
      post = { name, handler };
    },
    stop() {
      const srv = server;
      server = null;
      token = '';
      routes = new Map();
      post = null;
      const open = [...live];
      live.clear();
      if (!srv) {
        for (const [res, drop] of open) { drop(); try { res.end(); } catch {} }
        return Promise.resolve();
      }
      if (!open.length) {
        return new Promise((resolve) => { srv.close(() => resolve()); srv.closeAllConnections?.(); });
      }
      for (const [res, drop] of open) {
        drop();
        if (!res.writableEnded && !res.destroyed) {
          res.once('finish', () => srv.closeIdleConnections?.());
          try { res.end(); } catch {}
        }
      }
      srv.closeIdleConnections?.();
      return new Promise((resolve) => {
        const timer = setTimeout(() => { srv.closeAllConnections?.(); }, drainMs);
        timer.unref?.();
        srv.close(() => { clearTimeout(timer); resolve(); });
      });
    },
    // one event to every live viewer (the module decides what the viewers may see)
    broadcast(event, data) {
      if (!live.size) return;
      const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
      for (const res of [...live.keys()]) writeLive(res, payload);
    },
  };
}
