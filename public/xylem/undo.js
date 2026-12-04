// Undo / redo history shared by the 배치 and 시즌 장식 editors. Entries are opaque snapshots of the state BEFORE a change;
// undo(current) / redo(current) hand back the entry to restore and keep `current` (the state being left) on the opposite stack.
// clear() starts a new generation: a snapshot captured earlier (a drag, a slider gesture) is handed back to push() with the generation it was
// taken in, and is refused once the history was cleared meanwhile, so a pre-clear state can never re-enter. Clearing also ends any open
// coalescing entry.
// Pushes with the same key within `coalesceMs` of the previous push are one entry (arrow-key nudges), keeping the oldest snapshot.
export function createHistory({ limit = 50, coalesceMs = 600, now = () => Date.now() } = {}) {
  let past = [], future = [], lastKey = null, lastAt = 0, generation = 0;
  const listeners = new Set();
  const changed = () => { for (const fn of [...listeners]) fn(); };
  return {
    get canUndo() { return past.length > 0; },
    get canRedo() { return future.length > 0; },
    peek: (dir) => (dir === 'redo' ? future : past).at(-1) ?? null,
    get generation() { return generation; },
    push(entry, key = null, gen = generation) {
      if (gen !== generation) return false;
      const t = now();
      const merge = key != null && key === lastKey && t - lastAt < coalesceMs && past.length > 0;
      lastKey = key; lastAt = t;
      if (merge) return true;
      past.push(entry);
      if (past.length > limit) past = past.slice(-limit);
      future = [];
      changed();
      return true;
    },
    undo(current) {
      const e = past.pop();
      if (e === undefined) return null;
      future.push(current);
      lastKey = null;
      changed();
      return e;
    },
    redo(current) {
      const e = future.pop();
      if (e === undefined) return null;
      past.push(current);
      lastKey = null;
      changed();
      return e;
    },
    drop(dir) { (dir === 'redo' ? future : past).pop(); lastKey = null; changed(); },
    clear() { past = []; future = []; lastKey = null; generation++; changed(); },
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
