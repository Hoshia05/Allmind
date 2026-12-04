import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ObsLogWatch } from '../../src/obslog.js';

test('logs every increase and maximum once even in one read', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obslog-test-'));
  const oldDir = process.env.ALLMIND_OBS_LOG_DIR;
  process.env.ALLMIND_OBS_LOG_DIR = dir;
  const lines = [];
  const log = console.log;
  console.log = (s) => lines.push(s);
  try {
    const file = path.join(dir, 'obs.txt');
    fs.writeFileSync(file, 'total audio buffering is now 533 milliseconds (source: A)\nMax audio buffering reached!\ntotal audio buffering is now 960 milliseconds (source: B)\n');
    const w = new ObsLogWatch(new EventEmitter());
    w._read(); w._read();
    assert.equal(lines.length, 3);
    assert.match(lines[0], /533 ms/);
    assert.match(lines[1], /OBS maximum reached/);
    assert.match(lines[2], /960 ms/);
    assert.equal(lines.filter((s) => s.includes("OBS maximum reached")).length, 1);
  } finally {
    console.log = log;
    if (oldDir === undefined) delete process.env.ALLMIND_OBS_LOG_DIR; else process.env.ALLMIND_OBS_LOG_DIR = oldDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
