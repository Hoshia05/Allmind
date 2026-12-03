// Unit tests for tools/dev/invariants.mjs (version sync, public/ boundary, secret literals).
//   node --test tools/dev/test-invariants.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkInvariants } from './invariants.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function withTempRepo(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-inv-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, 'utf8');
    }
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('real repo passes all invariants with zero violations', () => {
  assert.deepEqual(checkInvariants(ROOT), []);
});

test('catches package.json vs src/server.js version mismatch', () => {
  withTempRepo({
    'package.json': JSON.stringify({ name: 'allmind', version: '1.2.3' }),
    'src/server.js': "const VERSION = '1.2.2';\n",
  }, (dir) => {
    const v = checkInvariants(dir);
    assert.equal(v.length, 1);
    assert.match(v[0].file, /src\/server\.js/);
    assert.equal(v[0].line, 1);
    assert.match(v[0].rule, /version mismatch/i);
    assert.match(v[0].fix, /package\.json.*src\/server\.js/);
  });
});

test('catches public/ importing src/ or Node built-ins', () => {
  withTempRepo({
    'package.json': JSON.stringify({ name: 'allmind', version: '1.0.0' }),
    'src/server.js': "const VERSION = '1.0.0';\n",
    'public/app.js': "import fs from 'node:fs';\nimport { x } from '../src/server.js';\n",
    'public/ok.js': "// import fs from 'node:fs';\nimport { createKit } from './layer-kit.js';\n",
  }, (dir) => {
    const v = checkInvariants(dir);
    assert.equal(v.length, 2);
    assert.equal(v[0].file, 'public/app.js');
    assert.equal(v[0].line, 1);
    assert.equal(v[1].file, 'public/app.js');
    assert.equal(v[1].line, 2);
  });
});

test('catches hardcoded secret / refresh_token literals without false-positiving on field names', () => {
  withTempRepo({
    'package.json': JSON.stringify({ name: 'allmind', version: '1.0.0' }),
    'src/server.js': "const VERSION = '1.0.0';\n",
    'src/ok.js': 'const body = { refresh_token: auth.refreshToken, client_secret: cfg.clientSecret };\n',
    'src/bad.js': "const s = { clientSecret: 'GOCSPX-abc1234567890xyz' };\n",
  }, (dir) => {
    const v = checkInvariants(dir);
    assert.equal(v.length, 1);
    assert.equal(v[0].file, 'src/bad.js');
    assert.equal(v[0].line, 1);
  });
});
