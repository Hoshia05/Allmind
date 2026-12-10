# Public page — `ctx.publicPage` (module contract addition, Allmind 0.59.0)

> Additive to module API level 1. Not part of `/api/v1`: no assistant or API client uses it. It is the one thing a module may ask the platform for
> to show a page to people **outside the LAN**.

A module that sets `"publicPage": true` in its `module.json` gets `ctx.publicPage`; every other module gets `undefined`. The platform
(`src/public-page.js`) owns the listener. It knows nothing about the module that uses it.

## What the listener is
- A second HTTP server, separate from the dashboard. Default port **8788** (`config.json` → `publicPage.port`), bound to **127.0.0.1** only.
  A tunnel (Tailscale Funnel, Cloudflare Tunnel) points at this port and nothing else. The dashboard port is never to be tunneled.
- **Off by default.** It listens only between `start()` and `stop()`. Each `start()` makes a new unguessable token (16 URL-safe characters, 96 random bits); every URL lives under
  `/<token>/`, so a link from an earlier run is dead.
- GET only, plus the one optional POST action below. No cookies, no PIN, no session, no CORS, no `/api`. Every other path, method or malformed URL gets the same empty `404 Not found`.
- Responses carry `Content-Security-Policy` (own origin only), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`.
- Live (SSE) connections are capped per client (10) and in total (200). Over a cap the arriving client's **own** oldest feed is closed; a feed that belongs to another client is never closed to make room. When the listener is full and the arriving client holds no feed, it gets `503` (`Retry-After: 10`, the page retries by itself, see the accepted limit below) and everyone already connected keeps their feed. One log line a minute. A socket that still has a response pending gets `503` and is closed when it asks for another live feed (no pipelined feeds).
- **Who a "client" is (trust assumptions).** The listener cannot authenticate a forwarded header; it can only see that the connection came from this machine, where the tunnel client runs. So: a connection that did not come from loopback is keyed by its socket address and every forwarded header is ignored; from loopback the **last `X-Forwarded-For` entry** (appended by the nearest proxy, so a viewer cannot replace it) is used, else `Cf-Connecting-IP`, else the socket address. Only the last entry of an `X-Forwarded-For` list is read; `Cf-Connecting-IP` must be exactly one address (a duplicated header, which arrives as a list, or junk is skipped). Every spelling of one address is one key: IPv6 zero-padding or `::` compression, and IPv4-mapped forms (`::ffff:203.0.113.9`, `::ffff:cb00:7109`) equal the plain IPv4 address. Cloudflare Tunnel overwrites a viewer's own `Cf-Connecting-IP`; Tailscale Funnel supplies `X-Forwarded-For`. A tunnel that forwards a viewer-supplied `Cf-Connecting-IP` unchanged (and sends no `X-Forwarded-For`) lets a viewer choose their own key. Because of the eviction rule above, that can only (a) put the viewer's own feeds in a bucket of their choosing, so the per-client cap stops protecting against them, and (b) push out the feeds of **one chosen victim key** (the spoofer reuses it up to 10 times); no other key loses a feed. Rotating keys can fill the 200 slots, after which new clients are refused until slots free; existing viewers keep theirs. Revoking the link (stop the session) is the remedy.
  **Accepted limit: shared capacity can be denied.** The per-client cap does not guarantee that a new viewer gets in. A determined group of about 20 distinct clients (10 feeds each), or one client using a header-spoofing tunnel, can hold all 200 slots. Existing viewers keep their feeds; a refused viewer (503) sees the page wait and retries by itself (capped backoff, at most 30 s apart, no reload needed) for as long as the link is alive, and gets in when a slot frees. The page gives up only when the link itself is dead (the session ended or was revoked and the server answers 404). Remedy: stop the session or restart the link. Clients behind one shared address (one household, one carrier NAT) or whose forwarded headers are missing or unusable share one bucket, so they share its 10 feeds and can push each other's oldest feed out.
- If the port is taken, `start()` rejects with a Korean error message and nothing is left listening.

## API
```js
const info = await ctx.publicPage.start(routesOrFn);   // → { token, base: '/<token>/', port }
ctx.publicPage.broadcast(event, data);                  // push to every live connection
ctx.publicPage.setPost(name, handler | null);           // the ONE POST action route (below); null removes it
await ctx.publicPage.stop();                            // closes the listener and every live connection
ctx.publicPage.running; .token; .live; .address
```
`routesOrFn` is a map or `(info) => map` (use the function form when the page needs its own base path). Keys are paths under the token:

| Entry | Meaning |
|---|---|
| `'' \| 'app.js' \| …: { body, type }` | a static response |
| `state: { json: () => value }` | a small JSON read (a throwing handler answers 404) |
| `events: { live: () => [[event, data], …] }` | the SSE feed; the pairs are sent on connect, later `broadcast()` calls follow |

### The POST action (`setPost`, added with Xylem poker's 친구 테스트 모드)
`setPost('vote', (body) => status?)` opens exactly `POST /<token>/vote` and may be called, or cleared with `null`, while the listener runs (same link). Rules the platform enforces, not the module:
- one POST route at a time (a second name throws); the name is `[A-Za-z0-9_-]{1,32}`; `stop()` clears it, and a new `start()` has none;
- the token gates it like every route; any other path, method or a missing route is the same `404`;
- `Content-Type: application/json` only (else `404`); body at most **256 bytes** (`413`, checked on `Content-Length` and while reading); must parse to a JSON object (else `400`);
- **20 requests per second** for the whole listener, counted only for requests that passed the token, path and content-type gate **and** parsed to a JSON object (`429` beyond, `Retry-After: 1`). Malformed bodies (`400`), wrong types and every other path never use it up;
- **at most 4 POST bodies are read at once** (a fifth gets `503`, `Retry-After: 1`) and each body must finish within **3 seconds** or its socket is destroyed. This is the listener's own deadline, independent of Node's server timeouts, so slow bodies cannot hold the connection pool GET and the live feed share;
- the handler gets the parsed object and may return `400` (bad input); anything else, including `undefined`, is `204`; a throw is `400`. No body is ever returned, no cookies, no log line per request.
- **Trade-off (global limit):** through a tunnel every peer looks like 127.0.0.1, so the limit cannot be per client. Someone who holds the link can still send 20 well-formed requests a second and make the friend's taps answer `429`. The page tells the friend to try again; a valid vote id is also needed for a vote to count, so spam changes nothing in the game, it only costs availability. Revoking the link (stop the session) is the remedy.

Poker registers `''`, `app.js`, `app.css` and `events` only (plus `POST vote` through `setPost` while 친구 테스트 모드 is on); its one update route is the SSE feed (instant votes and timer, one light connection per viewer, and an explicit `end` event when the session closes, after which the page stops reconnecting). `stop()` closes the listener and every connection, so the link is dead at once.

Only what the module registers is served. The module decides the content; it must hand out **only what that audience may see** (Xylem poker:
chat's own cards, never Stan's — see [xylem.md](xylem.md), "Poker").

## Rules for modules
- Start it only while there is something to show, stop it when it ends.
- Never register anything that reveals dashboard data, settings, or another audience's private data.
- Build page DOM with `textContent`; the CSP forbids inline script and style.
