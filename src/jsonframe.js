// A websocket frame as a plain object, or null when it isn't one (not JSON, `null`, a number, an array).
// Listeners on OBS / DevTools sockets use this so one bad frame can't throw inside the listener.
export function parseFrame(data) {
  try {
    const v = JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString('utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}
