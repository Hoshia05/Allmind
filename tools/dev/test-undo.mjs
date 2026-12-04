// Unit tests for the shared undo history of the 배치 and 시즌 장식 editors (public/xylem/undo.js). Run: node --test tools/dev/test-undo.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHistory } from '../../public/xylem/undo.js';

const clock = () => { const c = { t: 0, now: () => c.t }; return c; };

test('undo and redo walk the stack and hand over the state that is being left', () => {
  const h = createHistory();
  assert.deepEqual([h.canUndo, h.canRedo], [false, false]);
  h.push('a'); h.push('b');
  assert.deepEqual([h.canUndo, h.canRedo], [true, false]);
  assert.equal(h.undo('now-1'), 'b');
  assert.equal(h.undo('now-2'), 'a');
  assert.equal(h.undo('now-3'), null, 'nothing left to undo');
  assert.deepEqual([h.canUndo, h.canRedo], [false, true]);
  assert.equal(h.redo('after-a'), 'now-2');
  assert.equal(h.redo('after-b'), 'now-1');
  assert.equal(h.redo('x'), null);
  assert.deepEqual([h.canUndo, h.canRedo], [true, false]);
});

test('a new change clears the redo stack', () => {
  const h = createHistory();
  h.push('a'); h.push('b');
  h.undo('now');
  assert.equal(h.canRedo, true);
  h.push('c');
  assert.equal(h.canRedo, false);
  assert.equal(h.undo('now2'), 'c');
});

test('the history keeps the newest 50 entries by default and honours a custom limit', () => {
  const h = createHistory();
  for (let i = 0; i < 60; i++) h.push(i);
  let n = 0, last;
  while (h.canUndo) { last = h.undo('x'); n++; }
  assert.equal(n, 50);
  assert.equal(last, 10, 'the oldest ten were dropped');
  const small = createHistory({ limit: 2 });
  small.push(1); small.push(2); small.push(3);
  assert.equal(small.undo('x'), 3);
  assert.equal(small.undo('x'), 2);
  assert.equal(small.undo('x'), null);
});

test('pushes with the same key inside the window are one entry that keeps the oldest snapshot', () => {
  const c = clock();
  const h = createHistory({ now: c.now });
  h.push('s0', 'k'); c.t = 200;
  h.push('s1', 'k'); c.t = 700;     // 500 ms after the last one: still the same gesture
  h.push('s2', 'k'); c.t = 1400;    // 700 ms after the last one: a new entry
  h.push('s3', 'k');
  assert.equal(h.undo('x'), 's3');
  assert.equal(h.undo('x'), 's0');
  assert.equal(h.undo('x'), null);
});

test('different keys, no key, or an intervening undo never coalesce', () => {
  const c = clock();
  const h = createHistory({ now: c.now });
  h.push('a', 'k1'); h.push('b', 'k2'); h.push('c'); h.push('d');
  assert.deepEqual([h.undo('x'), h.undo('x'), h.undo('x'), h.undo('x')], ['d', 'c', 'b', 'a']);
  h.push('e', 'k'); h.undo('x'); h.redo('y'); h.push('f', 'k');
  assert.equal(h.undo('x'), 'f');
  assert.equal(h.undo('x'), 'y', 'the entry from before the redo was not merged with the one after it');
});

test('clear empties both stacks and notifies listeners until they unsubscribe', () => {
  const h = createHistory();
  let calls = 0;
  const off = h.on(() => { calls++; });
  h.push('a'); h.undo('x');
  assert.equal(calls, 2);
  h.clear();
  assert.deepEqual([h.canUndo, h.canRedo], [false, false]);
  assert.equal(calls, 3);
  off();
  h.push('b');
  assert.equal(calls, 3);
});

test('peek shows the entry the next undo or redo would return without moving it', () => {
  const h = createHistory();
  h.push('a'); h.push('b');
  assert.equal(h.peek('undo'), 'b');
  assert.equal(h.peek('redo'), null);
  assert.equal(h.undo('now'), 'b');
  assert.equal(h.peek('redo'), 'now');
  assert.equal(h.peek('undo'), 'a');
});

test('drop removes the next entry without moving it to the other stack', () => {
  const h = createHistory();
  h.push('a'); h.push('b');
  h.drop('undo');
  assert.equal(h.peek('undo'), 'a');
  assert.equal(h.canRedo, false);
  h.undo('now');
  h.drop('redo');
  assert.equal(h.canRedo, false);
  assert.equal(h.canUndo, false);
});

test('clear() starts a new generation: a snapshot captured earlier is refused, later ones are taken, and the open coalescing entry ends', () => {
  const c = clock();
  const h = createHistory({ now: c.now });
  const g0 = h.generation;
  h.push('a', 'nudge');
  h.clear();
  assert.notEqual(h.generation, g0);
  assert.equal(h.push('stale', null, g0), false, 'a pre-clear snapshot cannot re-enter');
  assert.equal(h.canUndo, false);
  assert.equal(h.push('fresh', null, h.generation), true);
  assert.equal(h.push('plain'), true, 'no generation given = current');
  h.clear();
  c.t = 10;
  h.push('n1', 'nudge'); h.clear(); c.t = 20;
  h.push('n2', 'nudge');
  assert.equal(h.undo('x'), 'n2', 'the nudge after a clear is its own entry, never merged into the old one');
});
