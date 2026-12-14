// Poker settings + presets (modules/xylem/poker-settings.js).   node --test tools/dev/test-poker-settings.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULTS, clean, PokerStore } from '../../modules/xylem/poker-settings.js';
import { fakeHost } from './poker-test-kit.mjs';
import { FELTS, feltVars } from '../../public/xylem/poker-felt.js';
import { collect, encrypt, decrypt } from '../../src/backup.js';

test('defaults are the ones in the spec table', () => {
  assert.deepEqual(DEFAULTS, {
    betting: 'fixed', maxRaises: 4, stack: 1000, sb: 10, bb: 20, voteSec: 20, fallback: 'passive', endMode: 'either', hands: 10,
    reward: 'none', rewardText: '', rewardSound: '', notices: true, teamPage: true, friendTest: false,
    sound: { on: true, volume: 35 }, felt: 'burgundy', showQr: true,
  });
  assert.deepEqual(clean(), DEFAULTS);
});

test('clamp: every number stays in range, enums fall back, junk is ignored', () => {
  const s = clean({ betting: 'banana', maxRaises: 99, stack: 5, sb: 500, bb: 1, voteSec: 1, fallback: 'x', endMode: 'x', hands: 0, reward: 'x', notices: 0, teamPage: '' });
  assert.equal(s.betting, 'fixed');
  assert.equal(s.maxRaises, 6);
  assert.equal(clean({ maxRaises: 0 }).maxRaises, 1);
  assert.ok(s.bb >= 2);
  assert.ok(s.sb >= 1 && s.sb <= s.bb, 'small blind never above the big blind');
  assert.ok(s.stack >= s.bb * 2, 'a stack covers at least two big blinds');
  assert.equal(s.voteSec, 5);
  assert.equal(clean({ voteSec: 600 }).voteSec, 60);
  assert.equal(s.fallback, 'passive');
  assert.equal(s.endMode, 'either');
  assert.equal(s.hands, 1);
  assert.equal(s.reward, 'none');
  assert.equal(s.notices, false);
  assert.equal(s.teamPage, false);
  assert.equal(clean({ stack: 'abc' }).stack, 1000);
  assert.equal(clean({ voteSec: 12.7 }).voteSec, 13);
  assert.equal(clean({ rewardText: 'x'.repeat(500) }).rewardText.length, 100);
  assert.equal(clean({ betting: 'nolimit', fallback: 'checkfold', endMode: 'hands', reward: 'both' }).reward, 'both');
});

test('clean(input, old) keeps the old value for fields not sent', () => {
  const old = clean({ stack: 777, voteSec: 9 });
  assert.equal(clean({ hands: 3 }, old).stack, 777);
  assert.equal(clean({ hands: 3 }, old).voteSec, 9);
});

test('first run: two built-in presets exist, 「정석」 is the default and equals the spec defaults', () => {
  fakeHost();
  const st = new PokerStore();
  assert.deepEqual(st.presetNames(), ['정석', '빠른 판']);
  assert.equal(st.defaultName, '정석');
  const { friendTest, ...rules } = DEFAULTS;
  assert.deepEqual(st.preset('정석'), rules, 'a preset holds the rules only, not the test switch');
  assert.deepEqual(st.settings, DEFAULTS);
  assert.ok(st.preset('빠른 판').voteSec < 20);
});

test('presets: save, load, overwrite, delete, default; all clamped; survive a restart', () => {
  const store = fakeHost();
  const st = new PokerStore();
  st.update({ stack: 5000, betting: 'nolimit', voteSec: 15 });
  st.savePreset('  내 설정 ');
  assert.deepEqual(st.presetNames(), ['정석', '빠른 판', '내 설정']);
  assert.equal(st.preset('내 설정').stack, 5000);
  st.setDefault('내 설정');
  st.update({ stack: 100 });
  st.savePreset('내 설정'); // overwrite
  assert.equal(st.preset('내 설정').stack, 100);
  st.loadPreset('정석');
  assert.equal(st.settings.stack, 1000);
  assert.equal(st.activeName, '정석');
  assert.throws(() => st.loadPreset('없음'), /없어요/);
  assert.throws(() => st.savePreset('  '), /이름/);
  assert.throws(() => st.setDefault('없음'), /없어요/);
  // restart
  const again = new PokerStore();
  assert.deepEqual(again.presetNames(), ['정석', '빠른 판', '내 설정']);
  assert.equal(again.defaultName, '내 설정');
  assert.equal(again.preset('내 설정').stack, 100);
  assert.equal(again.settings.stack, 1000, 'the editor keeps what was loaded last');
  // delete: the default falls back, the last preset can't be deleted
  again.deletePreset('내 설정');
  assert.equal(again.defaultName, '정석');
  assert.deepEqual(again.presetNames(), ['정석', '빠른 판']);
  again.deletePreset('빠른 판');
  assert.throws(() => again.deletePreset('정석'), /마지막/);
  assert.ok(store.get('poker'), 'saved in poker.json');
});

test('a hand-edited poker.json is cleaned on load', () => {
  fakeHost({ poker: { settings: { stack: -5, voteSec: 9999 }, presets: { 'a': { bb: 0 }, '': { stack: 1 }, 'ok': { hands: 3 } }, defaultName: 'zzz', publicUrl: 'javascript:alert(1)' } });
  const st = new PokerStore();
  assert.ok(st.settings.stack >= 40);
  assert.equal(st.settings.voteSec, 60);
  assert.deepEqual(st.presetNames(), ['a', 'ok']);
  assert.equal(st.defaultName, 'a', 'unknown default → first preset');
  assert.equal(st.publicUrl, '', 'only http(s) addresses are kept');
});

test('public address: only http(s), trailing slashes dropped, no query/credentials', () => {
  fakeHost();
  const st = new PokerStore();
  assert.equal(st.setPublicUrl('https://poker.example.com/'), 'https://poker.example.com');
  assert.throws(() => st.setPublicUrl('https://user:pw@poker.example.com/x?y=1'), /올바르지/);
  assert.throws(() => st.setPublicUrl('ftp://x'), /올바르지/);
  assert.equal(st.publicUrl, 'https://poker.example.com', 'a refused address leaves the saved one');
  assert.equal(st.setPublicUrl(''), '');
  assert.equal(st.setPublicUrl('http://192.168.0.5:8788'), 'http://192.168.0.5:8788');
});

test('export → import round trip carries presets (poker.json is part of the settings backup)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-poker-bk-'));
  const store = fakeHost();
  const st = new PokerStore();
  st.update({ stack: 4321, hands: 7 });
  st.savePreset('백업 테스트');
  fs.writeFileSync(path.join(dir, 'poker.json'), JSON.stringify(store.get('poker')));
  const cfgPath = path.join(dir, 'config.json');
  fs.writeFileSync(cfgPath, '{}');
  const file = encrypt(collect({ configPath: cfgPath, dataDir: dir, version: 'test' }), 'password-1234');
  const back = decrypt(file, 'password-1234');
  assert.equal(back.state.poker.presets['백업 테스트'].stack, 4321);
  assert.equal(back.state.poker.presets['백업 테스트'].hands, 7);
  // …and a fresh install loads them
  fakeHost({ poker: back.state.poker });
  assert.equal(new PokerStore().preset('백업 테스트').stack, 4321);
});

test('sound and felt: validation, partial updates, junk ignored', () => {
  assert.deepEqual(clean({ sound: { volume: 250 } }).sound, { on: true, volume: 100 });
  assert.deepEqual(clean({ sound: { volume: -1, on: 0 } }).sound, { on: false, volume: 0 });
  assert.deepEqual(clean({ sound: { volume: 'abc' } }).sound, { on: true, volume: 35 });
  assert.deepEqual(clean({ sound: 'loud' }).sound, { on: true, volume: 35 });
  assert.deepEqual(clean({ sound: null }).sound, { on: true, volume: 35 });
  const old = clean({ sound: { on: false, volume: 70 }, felt: 'midnight' });
  assert.deepEqual(clean({ sound: { volume: 20 } }, old).sound, { on: false, volume: 20 });
  assert.deepEqual(clean({ hands: 3 }, old).sound, { on: false, volume: 70 });
  assert.equal(clean({ hands: 3 }, old).felt, 'midnight');
  for (const f of ['burgundy', 'midnight', 'charcoal', 'green']) assert.equal(clean({ felt: f }).felt, f);
  for (const f of ['pink', '__proto__', 'toString', '', 7, null]) assert.equal(clean({ felt: f }).felt, 'burgundy');
  const a = clean();
  a.sound.volume = 1;
  assert.equal(DEFAULTS.sound.volume, 35, 'the defaults are never shared by reference');
});

test('loading a rules preset keeps the table color and sound Stan chose', () => {
  fakeHost();
  const st = new PokerStore();
  st.update({ felt: 'charcoal', sound: { on: false, volume: 60 }, showQr: false });
  st.loadPreset('빠른 판');
  assert.equal(st.settings.voteSec, 10);
  assert.equal(st.settings.felt, 'charcoal');
  assert.deepEqual(st.settings.sound, { on: false, volume: 60 });
  assert.equal(st.settings.showQr, false);
  const again = new PokerStore();
  assert.equal(again.settings.felt, 'charcoal', 'survives a restart');
  assert.deepEqual(again.settings.sound, { on: false, volume: 60 });
  assert.equal(again.settings.showQr, false);
});

test('felt palette: four colors, defined in one file only', () => {
  assert.deepEqual(Object.keys(FELTS), ['burgundy', 'midnight', 'charcoal', 'green']);
  assert.deepEqual(Object.values(FELTS).map((f) => f.label), ['버건디', '미드나잇 블루', '차콜', '클래식 그린']);
  const hexes = Object.values(FELTS).flatMap((f) => [f.light, f.mid, f.dark]);
  for (const h of hexes) assert.match(h, /^#[0-9a-f]{6}$/);
  assert.equal(new Set(hexes).size, 12);
  assert.equal(feltVars('midnight')['--felt-mid'], FELTS.midnight.mid);
  assert.equal(feltVars('nope')['--felt-mid'], FELTS.burgundy.mid);
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).join(',');
  assert.equal(feltVars('green')['--felt-dark-rgb'], rgb(FELTS.green.dark));
  // the old hard-coded green shades count as felt colors too
  const banned = [...hexes, '#062a18'];
  const bannedRgb = [...hexes.map(rgb), '36,150,90', '16,87,50', '6,38,22', '10,42,24', '5,32,18', '11,56,33', '16,62,37', '10,39,23', '9,38,22', '8,36,21'];
  for (const f of ['poker.layer.js', 'poker.panel.js', 'poker-team.js', 'poker-team.css']) {
    const src = fs.readFileSync(new URL(`../../public/xylem/${f}`, import.meta.url), 'utf8').toLowerCase();
    const flat = src.replace(/[ \t]/g, '');
    for (const h of banned) assert.ok(!src.includes(h), `${f} repeats the felt color ${h}`);
    for (const t of bannedRgb) assert.ok(!flat.includes(`(${t},`) && !flat.includes(`(${t})`), `${f} repeats the felt color rgb(${t})`);
  }
});
