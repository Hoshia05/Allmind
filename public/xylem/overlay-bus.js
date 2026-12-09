// The unified overlay's one connection to Allmind: GET /api/xylem/overlay/events (docs/plans/unified-overlay.md §4.2).
// EventSource reconnects by itself (the server asks for 2 s); every reconnect replays hello + layout + the visible layers' state.
export function connect(url, on) {
  const es = new EventSource(url);
  for (const name of ['hello', 'layout', 'topic', 'reload']) {
    es.addEventListener(name, (e) => {
      let data;
      try { data = JSON.parse(e.data); } catch { return; }
      try { on[name]?.(data); } catch (err) { console.error(`[overlay] ${name}:`, err); }
    });
  }
  es.addEventListener('error', () => { try { on.error?.(); } catch {} });
  return { close: () => es.close() };
}
