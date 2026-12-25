// Dedupe retried mark/split requests from slow lines using a bounded request-id cache.
// Reserves the entry synchronously before invoking fn() so concurrent requests with the
// same reqId share the in-flight promise instead of both executing.
export function createReqIdDeduper({ ttlMs = 5 * 60000, maxSize = 200, now = () => Date.now() } = {}) {
  const cache = new Map(); // id -> { at, promise, pending }
  const prune = (t) => {
    for (const [k, v] of cache) {
      if (!v.pending && t - v.at > ttlMs) cache.delete(k);
    }
    while (cache.size >= maxSize) {
      let evicted = false;
      for (const [k, v] of cache) {
        if (!v.pending) { cache.delete(k); evicted = true; break; }
      }
      if (!evicted) break;
    }
  };
  return (reqId, fn) => {
    const id = reqId ? String(reqId).slice(0, 80) : '';
    if (!id) return Promise.resolve().then(fn);
    const t = now();
    const hit = cache.get(id);
    if (hit && (hit.pending || t - hit.at <= ttlMs)) return hit.promise;
    cache.delete(id);
    prune(t);
    const entry = { at: t, promise: null, pending: true };
    cache.set(id, entry);
    entry.promise = Promise.resolve().then(fn).then(
      (value) => { entry.pending = false; entry.at = now(); return value; },
      (err) => { cache.delete(id); throw err; },
    );
    return entry.promise;
  };
}
