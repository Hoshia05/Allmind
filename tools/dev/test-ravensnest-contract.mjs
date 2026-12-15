// The wire contract (vault note "M2 Snapshot Contract v1"): the golden files, the validator and the hash rule.
//   node --test tools/dev/test-ravensnest-contract.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { validateEnvelope, canonicalJSON, hashState, MAX_BODY } from '../../modules/xylem/ravensnest-schema.js';
import { FIXTURE_DIR, SCRIPT, EMPTY } from './lib/ravensnest-script.mjs';

const dir = (sub) => fs.readdirSync(new URL(sub, FIXTURE_DIR)).sort();
const read = (rel) => fs.readFileSync(new URL(rel, FIXTURE_DIR), 'utf8');

const SHA = {
  'invalid/boss-wrong-part.422.json': '1b5960857d06d90f', 'invalid/evasion-before-analysis.422.json': '04db90892a0514db', 'invalid/pending-unknown.422.json': '2979de1fb92410c4', 'invalid/settlement-not-settled.422.json': '79d33c08f0953536',
  'invalid/toast-too-long.422.json': 'ce2f8aa0415aa8e8', 'invalid/unknown-nested-key.422.json': 'c0010d4962f5ed2b', 'invalid/unknown-top-key.422.json': '9419a54f106a4931',
  'invalid/wrong-version.422.json': 'f286320ee8b7198c', 'valid/ah12-analyzed.json': '47fa79131797f607', 'valid/ah12-arrived.json': 'c97fd527f5c68f5f', 'valid/battle-r1.json': 'c9857e17b1e63d8c',
  'valid/briefing.json': '7a7ee484bf0b1939', 'valid/empty.json': '085bce7f4dc6a589', 'valid/heartbeat.json': 'c7a8bcfe0903b5a5', 'valid/rollback.json': '26074441ac3f8829', 'valid/settled.json': 'e8e8c7cf939843f2',
};
test("the golden files are Builder A's, byte for byte (sha256 prefixes), canonical JSON, and each hash verifies", () => {
  const have = [...dir('valid/').map((f) => `valid/${f}`), ...dir('invalid/').map((f) => `invalid/${f}`)];
  assert.deepEqual(have.sort(), Object.keys(SHA).sort());
  for (const [rel, sha] of Object.entries(SHA)) {
    const text = read(rel);
    assert.equal(crypto.createHash('sha256').update(text).digest('hex').slice(0, 16), sha, rel);
    const j = JSON.parse(text);
    assert.equal(canonicalJSON(j) + '\n', text, `${rel} is canonical`);
    if (j.state) assert.equal(j.hash, hashState(j.state), rel);
  }
});

test('every valid golden file passes the validator', () => {
  for (const f of dir('valid/')) {
    const r = validateEnvelope(JSON.parse(read(`valid/${f}`)));
    assert.ok(r.ok, `${f}: ${r.path}`);
  }
});

test('every invalid golden file is a 422 schema error', () => {
  for (const f of dir('invalid/')) {
    assert.match(f, /\.422\.json$/);
    const r = validateEnvelope(JSON.parse(read(`invalid/${f}`)));
    assert.equal(r.ok, false, f);
    assert.match(r.path, /^\//, `${f}: path is a JSON pointer`);
  }
});

test('the error path points at the offending key', () => {
  const path = (f) => validateEnvelope(JSON.parse(read(`invalid/${f}`))).path;
  assert.equal(path('unknown-top-key.422.json'), '/extra');
  assert.equal(path('unknown-nested-key.422.json'), '/state/campaign/motto');
  assert.equal(path('pending-unknown.422.json'), '/state/pending');
  assert.equal(path('toast-too-long.422.json'), '/state/toasts/0/text');
  assert.equal(path('boss-wrong-part.422.json'), '/state/enemies/boss/parts/1/id');
  assert.equal(path('evasion-before-analysis.422.json'), '/state/enemies/boss/baseEvasion');
  assert.equal(path('settlement-not-settled.422.json'), '/state/settlement');
  assert.equal(path('wrong-version.422.json'), '/v');
});

test('hash = first 16 hex of SHA-256 over the canonical state; a wrong hash is a schema error', () => {
  const e = JSON.parse(read('valid/battle-r1.json'));
  const sha = crypto.createHash('sha256').update(canonicalJSON(e.state)).digest('hex').slice(0, 16);
  assert.equal(e.hash, sha);
  assert.equal(hashState(e.state), sha);
  assert.equal(canonicalJSON({ b: [1, { z: 1, a: 'ㄱ' }], a: null }), '{"a":null,"b":[1,{"a":"ㄱ","z":1}]}');
  const r = validateEnvelope({ ...e, hash: '0'.repeat(16) });
  assert.deepEqual([r.ok, r.path], [false, '/hash']);
  assert.equal(validateEnvelope({ ...e, hash: 'ABCDEF0123456789' }).path, '/hash');
});

test('closed objects: an unknown key is rejected at every depth', () => {
  const e = JSON.parse(read('valid/ah12-analyzed.json'));
  const deep = [
    ['/state/attempt/x', (s) => { s.attempt.x = 1; }],
    ['/state/campaign/x', (s) => { s.campaign.x = 1; }],
    ['/state/squad/shared/x', (s) => { s.squad.shared.x = 1; }],
    ['/state/squad/pilot/parts/0/x', (s) => { s.squad.pilot.parts[0].x = 1; }],
    ['/state/squad/pilot/weapons/0/x', (s) => { s.squad.pilot.weapons[0].x = 1; }],
    ['/state/squad/wingmen/1/x', (s) => { s.squad.wingmen[1].x = 1; }],
    ['/state/enemies/mobs/0/x', (s) => { s.enemies.mobs[0].x = 1; }],
    ['/state/enemies/boss/x', (s) => { s.enemies.boss.x = 1; }],
    ['/state/enemies/boss/revealedFaces/0/x', (s) => { s.enemies.boss.revealedFaces[0].x = 1; }],
    ['/state/markers/0/x', (s) => { s.markers[0].x = 1; }],
    ['/state/order/0/x', (s) => { s.order[0].x = 1; }],
    ['/state/toasts/0/x', (s) => { s.toasts[0].x = 1; }],
  ];
  for (const [path, mutate] of deep) {
    const s = structuredClone(e.state);
    mutate(s);
    const r = validateEnvelope({ ...e, state: s, hash: hashState(s) });
    assert.deepEqual([r.ok, r.path], [false, path], path);
  }
});

test('values: ranges, enums and lengths', () => {
  const e = JSON.parse(read('valid/battle-r1.json'));
  const bad = (mutate, path) => {
    const s = structuredClone(e.state);
    mutate(s);
    const r = validateEnvelope({ ...e, state: s, hash: hashState(s) });
    assert.deepEqual([r.ok, r.path], [false, path], path);
  };
  bad((s) => { s.attempt.phase = 'LOBBY'; }, '/state/attempt/phase');
  bad((s) => { s.attempt.round = 100; }, '/state/attempt/round');
  bad((s) => { s.attempt.missionId = 'x'.repeat(33); }, '/state/attempt/missionId');
  bad((s) => { s.campaign.level = 0; }, '/state/campaign/level');
  bad((s) => { s.campaign.callsign = 'x'.repeat(25); }, '/state/campaign/callsign');
  bad((s) => { s.squad.pilot.enPool = [7]; }, '/state/squad/pilot/enPool/0');
  bad((s) => { s.squad.pilot.enPool = [1, 2, 3, 4, 5, 6, 1]; }, '/state/squad/pilot/enPool');
  bad((s) => { s.squad.pilot.parts[1].lines = []; }, '/state/squad/pilot/parts/1/lines');
  bad((s) => { s.squad.pilot.parts[1].lines = [1000]; }, '/state/squad/pilot/parts/1/lines/0');
  bad((s) => { s.squad.pilot.area = 'ABCDE'; }, '/state/squad/pilot/area');
  bad((s) => { s.squad.wingmen[0].id = 'W3'; }, '/state/squad/wingmen/0/id');
  bad((s) => { s.enemies.mobs[0].n = 21; }, '/state/enemies/mobs/0/n');
  bad((s) => { s.markers[0].id = 5; }, '/state/markers/0/id');
  bad((s) => { s.order[0].unit = 'W9'; }, '/state/order/0/unit');
  bad((s) => { s.order[0].card = 'KKKKK'; }, '/state/order/0/card');
  bad((s) => { s.toasts[0].kind = 'chat'; }, '/state/toasts/0/kind');
  bad((s) => { s.toasts = Array.from({ length: 6 }, (_, i) => ({ seq: i, kind: 'info', text: 't' })); }, '/state/toasts');
  bad((s) => { s.toasts[0].text = 'a\nb'; }, '/state/toasts/0/text');
  bad((s) => { s.activeTurn = 'boss'; }, '/state/activeTurn');
  bad((s) => { s.attempt = null; }, '/state/attempt');
});

test('empty:true needs the empty shape; a boss in the order needs the boss; kinds and types', () => {
  const empty = JSON.parse(read('valid/empty.json'));
  assert.ok(validateEnvelope(empty).ok);
  const withAttempt = structuredClone(EMPTY);
  withAttempt.attempt = SCRIPT[0].attempt;
  const r = validateEnvelope({ ...empty, state: withAttempt, hash: hashState(withAttempt) });
  assert.deepEqual([r.ok, r.path], [false, '/state/attempt']);
  const e = JSON.parse(read('valid/battle-r1.json'));
  const s = structuredClone(e.state);
  s.order.push({ unit: 'boss', card: '10♣', played: false, active: false });
  assert.equal(validateEnvelope({ ...e, state: s, hash: hashState(s) }).path, '/state/order/4/unit');
  assert.equal(validateEnvelope({ ...e, kind: 'nope' }).path, '/kind');
  assert.equal(validateEnvelope(null).path, '');
  assert.equal(validateEnvelope([]).path, '');
  const hb = JSON.parse(read('valid/heartbeat.json'));
  assert.equal(validateEnvelope({ ...hb, rollback: false }).path, '/rollback');
  assert.equal(validateEnvelope({ ...hb, sentAt: -1 }).path, '/sentAt');
  assert.equal(validateEnvelope({ ...hb, hash: 'zz' }).path, '/hash');
});

test('the body limit is 64 KB and every golden file is far below it', () => {
  assert.equal(MAX_BODY, 65536);
  for (const f of dir('valid/')) assert.ok(Buffer.byteLength(read(`valid/${f}`)) < 8192, f);
});
