// A pack must not install on an exe that lacks the server side of what it advertises: every layer topic in the manifest
// has to be registered by the Allmind release named in minAllmind. An unreleased minAllmind is checked against this
// checkout (the release will be built from it). Topics only: a new field or route behind an old topic is not caught.
// Needs the repository's release tags.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const read = (path) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const older = (a, b) => a.localeCompare(b, undefined, { numeric: true }) < 0;

test('every layer topic of the pack exists in the Allmind release named by minAllmind', () => {
  const manifest = JSON.parse(read('public/xylem/manifest.json'));
  const min = manifest.minAllmind;
  assert.ok(git('tag', '--list', 'v*').trim(), 'no release tags here: run git fetch --tags');
  const released = git('tag', '--list', `v${min}`).trim() !== '';
  if (!released) assert.ok(!older(min, JSON.parse(read('package.json')).version), `minAllmind ${min} was never released`);
  const server = released ? git('show', `v${min}:modules/xylem/index.js`) : read('modules/xylem/index.js');
  const topics = new Set(manifest.modules.flatMap((m) => (m.layers || []).map((l) => l.topic)));
  const missing = [...topics].filter((t) => !server.includes(`registerTopic('${t}'`));
  assert.deepEqual(missing, [], `not in Allmind ${min}`);
});
