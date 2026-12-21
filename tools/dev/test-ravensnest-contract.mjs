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
  'invalid/boss-order-before-arrival.422.json': '653a9fdc15018ab1',
  'invalid/contracts-wrong-phase.422.json': '7282c2d7e441a397',
  'invalid/evasion-before-analysis.422.json': '0d906c61572b4153',
  'invalid/garage-wrong-phase.422.json': '83001c05f068983c',
  'invalid/map-outside-mission.422.json': 'd1a3684cefc4fc36',
  'invalid/settlement-not-settled.422.json': '4fb31469556728eb',
  'invalid/unknown-nested-key.422.json': 'a6ffc7e831d4c0d5',
  'invalid/unknown-top-key.422.json': '0d4392fa565faf74',
  'invalid/wrong-version.422.json': '18653e06a56ce638',
  'valid/ah12-analyzed.json': 'df244e40358c04d0',
  'valid/ah12-arrived.json': '2725d4d117dce69c',
  'valid/battle-r1.json': '4a4a6af8cd2d317d',
  'valid/briefing.json': '33227e2c6ce3d424',
  'valid/contracts-oracle.json': '0abff101059da209',
  'valid/empty.json': '2aa3975b29a2e8f8',
  'valid/garage.json': '0f9238ad9c0ddfa0',
  'valid/heartbeat.json': '60ef98f9373c27e8',
  'valid/rollback.json': '5f128270f010198b',
  'valid/settled.json': '67673ed8cf6956ef',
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
  assert.equal(path('boss-order-before-arrival.422.json'), '/state/order/1/unit');
  assert.equal(path('contracts-wrong-phase.422.json'), '/state/contracts');
  assert.equal(path('garage-wrong-phase.422.json'), '/state/garage');
  assert.equal(path('map-outside-mission.422.json'), '/state/map');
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
  bad((s) => { s.markers[0].id = 9; }, '/state/markers/0/id');
  bad((s) => { s.order[0].unit = 'W9'; }, '/state/order/0/unit');
  bad((s) => { s.order[0].card = 'KKKKK'; }, '/state/order/0/card');
  bad((s) => { s.toasts[0].kind = 'chat'; }, '/state/toasts/0/kind');
  bad((s) => { s.toasts = Array.from({ length: 6 }, (_, i) => ({ seq: i, kind: 'info', text: 't' })); }, '/state/toasts');
  bad((s) => { s.toasts[0].text = 'a\nb'; }, '/state/toasts/0/text');
  bad((s) => { s.activeTurn = 'boss'; }, '/state/activeTurn');
  bad((s) => { s.attempt = null; s.campaignPhase = 'garage'; }, '/state/map');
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
