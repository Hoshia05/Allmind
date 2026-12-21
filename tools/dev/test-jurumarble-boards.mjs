import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHANCE_DECK, DEFAULT_BOARD, TILE_TYPES, toSober, validateBoard } from '../../modules/xylem/jurumarble-boards.js';

const clone = () => structuredClone(DEFAULT_BOARD);
const assertError = (board, expected) => assert.ok(validateBoard(board).includes(expected), `expected ${JSON.stringify(validateBoard(board))} to include ${expected}`);
const textOf = (value) => {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(textOf);
  if (value && typeof value === 'object') return Object.values(value).flatMap(textOf);
  return [];
};

test('default board is valid and its sober version has no drink tiles', () => {
  assert.deepEqual(validateBoard(DEFAULT_BOARD), []);
  const sober = toSober(DEFAULT_BOARD);
  assert.deepEqual(validateBoard(sober), []);
  assert.equal(sober.tiles.some((tile) => tile.type === 'drink'), false);
  assert.ok(sober.tiles.some((tile) => tile.type === 'mission'));
});

test('chance deck has at least 16 cards, drink effects provide sober text, and sober conversion never grants a pass', () => {
  assert.ok(CHANCE_DECK.length >= 16);
  for (const card of CHANCE_DECK) {
    if (card.effect.kind === 'allDrink') assert.equal(typeof card.soberText, 'string', `${card.id} needs soberText`);
  }
  const sober = toSober(DEFAULT_BOARD);
  const soberById = new Map(sober.chanceDeck.map((card) => [card.id, card]));
  for (const card of CHANCE_DECK.filter((item) => item.effect.kind === 'allDrink')) {
    const converted = soberById.get(card.id);
    assert.equal(converted.effect.kind, 'mission', `${card.id} must become a mission, not a pass`);
    assert.equal(converted.text, card.soberText, `${card.id} must show its sober mission`);
  }
});

test('default content has 8–10 drink tiles and no optional wording', () => {
  assert.ok(DEFAULT_BOARD.tiles.filter((tile) => tile.type === 'drink').length >= 8);
  assert.ok(DEFAULT_BOARD.tiles.filter((tile) => tile.type === 'drink').length <= 10);
  assert.equal(textOf([DEFAULT_BOARD, CHANCE_DECK]).some((text) => text.includes('원하면')), false);
});

test('sober board and chance deck contain no drinking prompts', () => {
  const sober = toSober(DEFAULT_BOARD);
  const visibleText = [
    ...sober.tiles.flatMap((tile) => [tile.label, tile.text, tile.soberText].filter(Boolean)),
    ...sober.chanceDeck.flatMap((card) => [card.text, card.soberText].filter(Boolean)),
  ];
  assert.deepEqual(visibleText.filter((text) => /마셔|마시|원샷|한 잔|모금|건배/.test(text)), []);
});

test('exports the fixed tile types', () => {
  assert.deepEqual(TILE_TYPES, ['start', 'rest', 'chance', 'oneshot', 'drink', 'pick', 'mission', 'penalty', 'blank']);
});

test('rejects a board with the wrong length', () => {
  const board = clone();
  board.tiles.pop();
  assertError(board, 'tiles must contain exactly 28 tiles');
});

test('rejects a board with the wrong corner', () => {
  const board = clone();
  board.tiles[7].type = 'blank';
  assertError(board, 'tile 7 must be rest');
});

test('rejects duplicate tile ids', () => {
  const board = clone();
  board.tiles[2].id = board.tiles[1].id;
  assertError(board, 'tile ids must be unique');
});

test('rejects drink tiles without soberText', () => {
  const board = clone();
  const tile = board.tiles.find((item) => item.type === 'drink');
  delete tile.soberText;
  assertError(board, `drink tile ${tile.id} needs soberText`);
});

test('rejects labels longer than 8 Korean characters', () => {
  const board = clone();
  board.tiles[1].label = '가나다라마바사아자';
  assertError(board, `tile ${board.tiles[1].id} label exceeds 8 characters`);
});

test('rejects boards with fewer than 3 chance tiles', () => {
  const board = clone();
  for (const tile of board.tiles) if (tile.type === 'chance') tile.type = 'blank';
  assertError(board, 'board needs at least 3 chance tiles');
});

test('accepts mission chance effects and rejects unknown chance effect kinds', () => {
  const board = { ...clone(), chanceDeck: [{ id: 'mission-card', text: '성대모사를 해요.', effect: { kind: 'mission' } }] };
  assert.deepEqual(validateBoard(board), []);
  board.chanceDeck[0].effect.kind = 'unknown';
  assert.ok(validateBoard(board).some((error) => error.includes('chance card mission-card')));
});