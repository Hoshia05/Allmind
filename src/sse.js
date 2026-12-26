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
      m = {
        busy: false,
        busySince: 0,
        queuedBytes: 0,
        queuedCount: 0,
        pendingState: null,
        pendingStateBytes: 0,
      };
      metaMap.set(res, m);
    }
    return m;
  };
  const dropClient = (res) => {
    clients.delete(res);
    try { res.destroy(); } catch {}
  };
  const bufferedBytes = (res) => (typeof res.writableLength === 'number' ? res.writableLength : 0);
  const formatPayload = (event, data, raw = false) =>
    `event: ${event}\ndata: ${raw ? data : JSON.stringify(data)}\n\n`;

  const writeSse = (res, payload, payloadBytes, meta) => {
    // Check aggregate cap before every write (including the initial write before busy is set).
    if (bufferedBytes(res) + meta.pendingStateBytes + payloadBytes > maxBufferedBytes) {
      dropClient(res);
      return false;
    }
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
          const stBytes = meta.pendingStateBytes;
          meta.pendingState = null;
          meta.pendingStateBytes = 0;
          if (clients.has(res)) writeSse(res, st, stBytes, meta);
        }
      });
    }
    return true;
  };

  const deliver = (res, event, payload, payloadBytes, t = now()) => {
    const meta = getMeta(res);
    if (meta.busy) {
      const buffered = bufferedBytes(res);
      const isState = event === 'state';
      const isDroppable = droppable.has(event);
      const nextPendingStateBytes = isState ? payloadBytes : meta.pendingStateBytes;
      const incomingExtra = isState ? 0 : payloadBytes;
      const totalBuffered = buffered + nextPendingStateBytes + incomingExtra;
      const totalQueued = meta.queuedBytes + nextPendingStateBytes + (isState || isDroppable ? 0 : payloadBytes);
      if (
        t - meta.busySince > maxBusyMs
        || totalBuffered > maxBufferedBytes
        || totalQueued > maxBufferedBytes
        || (!isState && !isDroppable && meta.queuedCount >= maxPendingEvents)
      ) {
        dropClient(res);
        return false;
      }
      if (isDroppable) return true;
      if (isState) {
        meta.pendingState = payload;
        meta.pendingStateBytes = payloadBytes;
        return true;
      }
      meta.queuedBytes += payloadBytes;
      meta.queuedCount += 1;
    }
    return writeSse(res, payload, payloadBytes, meta);
  };

  const sendTo = (res, event, data, { raw = false } = {}) => {
    const payload = formatPayload(event, data, raw);
    const payloadBytes = Buffer.byteLength(payload);
    return deliver(res, event, payload, payloadBytes);
  };

  const sendAll = (event, data, { raw = false } = {}) => {
    const payload = formatPayload(event, data, raw);
    const payloadBytes = Buffer.byteLength(payload);
    const t = now();
    for (const res of [...clients]) {
      deliver(res, event, payload, payloadBytes, t);
    }
  };

  // comment-line keep-alive under the same busy / buffer limits (list 'ping' in `droppable`)
  const heartbeat = (res) => deliver(res, 'ping', ': ping\n\n', 8);

  return { sendAll, sendTo, heartbeat, dropClient, getMeta };
}
