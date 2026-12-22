// The pack is downloaded from raw GitHub, which serves what git stores — not what a Windows checkout has on disk.
// Every manifest hash must match the stored bytes, or 「지금 적용」 fails with 파일 검증 실패. Reads the git index.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const stored = (path) => execFileSync('git', ['show', `:${path}`], { cwd: root, maxBuffer: 1 << 26 });

test('every Xylem pack hash matches the file as git serves it', () => {
  const { files } = JSON.parse(stored('public/xylem/manifest.json'));
  const wrong = Object.entries(files)
    .filter(([name, sha]) => createHash('sha256').update(stored(`public/xylem/${name}`)).digest('hex') !== sha)
    .map(([name]) => name);
  assert.deepEqual(wrong, []);
});
