// Poker settings + presets (modules/xylem/poker-settings.js).   node --test tools/dev/test-poker-settings.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULTS, clean, PokerStore } from '../../modules/xylem/poker-settings.js';
import { fakeHost } from './poker-test-kit.mjs';
import { collect, encrypt, decrypt } from '../../src/backup.js';

test('defaults are the ones in the spec table', () => {
  assert.deepEqual(DEFAULTS, {
    betting: 'fixed', maxRaises: 4, stack: 1000, sb: 10, bb: 20, voteSec: 20, fallback: 'passive', endMode: 'either', hands: 10,
    reward: 'none', rewardText: '', rewardSound: '', notices: true, teamPage: true,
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
  assert.deepEqual(st.preset('정석'), DEFAULTS);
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
  assert.equal(st.setPublicUrl('https://user:pw@poker.example.com/x?y=1'), '');
  assert.equal(st.setPublicUrl('ftp://x'), '');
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
