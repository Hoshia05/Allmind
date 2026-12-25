// Server-Sent Events hub with per-client backpressure coalescing and bounded buffering.
export const DROPPABLE_SSE = new Set(['level', 'fps', 'health', 'bgmpos', 'ping']);

export function createSseHub({
  clients,
  droppable = DROPPABLE_SSE,
  maxBusyMs = 60000,
  maxBufferedBytes = 1024 * 1024,
  maxPendingEvents = 200,
  now = () => Date.now(),
}) {
  const metaMap = new WeakMap();
  const getMeta = (res) => {
    let m = metaMap.get(res);
    if (!m) {
      m = { busy: false, busySince: 0, queuedBytes: 0, queuedCount: 0, pendingState: null };
      metaMap.set(res, m);
    }
    return m;
  };
  const dropClient = (res) => {
    clients.delete(res);
    try { res.destroy(); } catch {}
  };
  const writeSse = (res, payload, meta) => {
    const ok = res.write(payload);
    if (!ok && !meta.busy) {
      meta.busy = true;
      meta.busySince = now();
      meta.queuedBytes = 0;
      meta.queuedCount = 0;
      res.once('drain', () => {
        meta.busy = false;
        meta.busySince = 0;
        meta.queuedBytes = 0;
        meta.queuedCount = 0;
        if (meta.pendingState) {
          const st = meta.pendingState;
          meta.pendingState = null;
          if (clients.has(res)) writeSse(res, st, meta);
        }
      });
    }
  };
  const sendAll = (event, data) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    const payloadBytes = Buffer.byteLength(payload);
    const t = now();
    for (const res of [...clients]) {
      const meta = getMeta(res);
      if (meta.busy) {
        const buffered = typeof res.writableLength === 'number' ? res.writableLength : 0;
        if (
          t - meta.busySince > maxBusyMs
          || buffered + payloadBytes > maxBufferedBytes
          || meta.queuedBytes + payloadBytes > maxBufferedBytes
          || meta.queuedCount >= maxPendingEvents
        ) {
          dropClient(res);
          continue;
        }
        if (droppable.has(event)) continue;
        if (event === 'state') { meta.pendingState = payload; continue; }
        meta.queuedBytes += payloadBytes;
        meta.queuedCount += 1;
      }
      writeSse(res, payload, meta);
    }
  };
  return { sendAll, dropClient, getMeta };
}
