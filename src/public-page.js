// "Public page" service: a tiny, separate HTTP listener a module can ask for (module.json "publicPage": true) to show ONE read-only page
// to people outside the LAN (a tunnel such as Tailscale Funnel or Cloudflare Tunnel points at this port only).
// It is not the dashboard: no dashboard routes, no /api, no cookies, no PIN or session reuse, no CORS, GET only
// (one exception a module must ask for at runtime: a single POST action route, see setPost()).
//   - Off by default. It listens only between start() and stop() (a module starts it for a live session), on 127.0.0.1 only.
//   - It serves exactly what the module registers at start(): static files, small JSON reads and one live (SSE) feed.
//     Everything else, and every malformed or tricky path, is the same empty 404.
//   - Every start() makes a new unguessable token; all URLs live under /<token>/, so a link from an earlier run is dead.
//   - Live connections are capped per client (the tunnel's Cf-Connecting-IP / X-Forwarded-For, else the socket address) and in total. A new feed is never refused:
//     over a cap, the oldest feed of that client (or the oldest of all) is dropped, and one log line per minute says so. One socket serves one live feed at a time.
// setPost(name, handler | null): ONE small POST action route (JSON object body, 256 bytes max, 20 well-formed requests/second for the whole listener,
//   at most 4 bodies being read at once, each cut off after 3 seconds).
//   handler(body) → optional status (204 default, 400 = the visitor's input was bad); a throw is a 400. Nothing but this exact path and method.
// Routes (path under the token → what to serve):  '' | 'app.js' | …: { body, type }   state: { json: () => value }   events: { live: () => [[event, data], …] }
import http from 'node:http';
import crypto from 'node:crypto';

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

export function createPublicPage({ port = DEFAULT_PORT, host = '127.0.0.1', maxLive = 200, maxPerClient = MAX_PER_CLIENT, maxBuffer = 256 * 1024, maxPostInflight = POST_INFLIGHT, postBodyMs = POST_BODY_MS, log = () => {}, now = Date.now } = {}) {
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
  // who a request is from: the tunnel's own header when there is one (the listener is loopback-only, so only the tunnel or a local process sets it),
  // else the last X-Forwarded-For entry (the one the nearest proxy appended), else the socket address
  const clientOf = (req) => {
    const h = req.headers;
    const cf = String(h['cf-connecting-ip'] || '').trim();
    if (cf) return cf.slice(0, 64);
    const xff = String(h['x-forwarded-for'] || '').split(',').pop().trim();
    return (xff || req.socket.remoteAddress || '').slice(0, 64);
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

  function attachLive(req, res, r) {
    const who = clientOf(req);
    const mine = [...live.keys()].filter((o) => liveKey.get(o) === who);
    if (mine.length >= maxPerClient || live.size >= maxLive) {
      dropFeed(mine.length >= maxPerClient ? mine[0] : live.keys().next().value);
      rejected++;
      if (now() - lastCapLog >= 60000) {
        lastCapLog = now();
        log(`[public-page] 접속이 많아서 오래된 접속 ${rejected}개를 정리했어요 (전체 ${maxLive}개, 한 곳당 ${maxPerClient}개)`);
        rejected = 0;
      }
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
      for (const [res, drop] of [...live]) { drop(); try { res.end(); } catch {} }
      live.clear();
      if (!srv) return Promise.resolve();
      return new Promise((resolve) => { srv.close(() => resolve()); srv.closeAllConnections?.(); });
    },
    // one event to every live viewer (the module decides what the viewers may see)
    broadcast(event, data) {
      if (!live.size) return;
      const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
      for (const res of [...live.keys()]) writeLive(res, payload);
    },
  };
}
