// Regression test for smoke.mjs isolation (must not read/write shared .dev/data).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('smoke.mjs uses an isolated dev directory when not given --running', () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools/dev/smoke.mjs'), 'utf8');
  assert.match(src, /ALLMIND_DEV_DIR/, 'smoke.mjs should pass ALLMIND_DEV_DIR to up.sh/down.sh so shared .dev/data is untouched');
  assert.match(src, /mkdtempSync/, 'smoke.mjs should create a fresh temp directory for isolated smoke runs');
  assert.match(src, /rmSync\(/, 'smoke.mjs should clean up its isolated temp directory');
});
