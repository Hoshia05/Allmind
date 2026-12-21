const corners = new Map([[0, 'start'], [7, 'rest'], [14, 'chance'], [21, 'oneshot']]);
export const TILE_TYPES = ['start', 'rest', 'chance', 'oneshot', 'drink', 'pick', 'mission', 'penalty', 'blank'];

const tile = (id, type, label, text, extra = {}) => ({ id, type, label, text, ...extra });
export const DEFAULT_BOARD = {
  id: 'honhap-v1',
  name: '혼합',
  tiles: [
    tile('start', 'start', '출발', '출발점을 지나면 모두 손을 들어 인사해요.'),
    tile('t01', 'mission', '애교 한 컷', '카메라를 보고 귀여운 하트를 날려요.'),
    tile('t02', 'drink', '한 모금', '자신이 한 모금 마셔요.', { amount: 'sip', target: 'self', soberText: '고양이처럼 야옹 하고 손하트를 해요.' }),
    tile('t03', 'chance', '찬스', '찬스 카드를 한 장 뽑아요.'),
    tile('t04', 'drink', '지목 한 모금', '참가자 한 명을 지목해 한 모금 마시게 해요.', { amount: 'sip', target: 'pick', soberText: '참가자 한 명에게 애교 대사를 부탁해요.' }),
    tile('t05', 'drink', '왼쪽 한 잔', '왼쪽 참가자가 한 잔 마셔요.', { amount: 'glass', target: 'left', soberText: '왼쪽 참가자가 애교 포즈를 해요.' }),
    tile('t06', 'penalty', '벌칙', '채팅이 고른 벌칙을 수행해요.', { target: 'self' }),
    tile('rest', 'rest', '휴게소', '한 차례 쉬어 가요.'),
    tile('t08', 'drink', '모두 건배', '모두 한 모금 마셔요.', { amount: 'sip', target: 'all', soberText: '모두 동시에 카메라에 손하트를 해요.' }),
    tile('t09', 'mission', '성대모사', '유명한 동물 소리를 하나 흉내 내요.'),
    tile('t10', 'chance', '찬스', '찬스 카드를 한 장 뽑아요.'),
    tile('t11', 'drink', '오른쪽 원샷', '오른쪽 참가자가 원샷해요.', { amount: 'shot', target: 'right', soberText: '오른쪽 참가자가 5초 동안 로봇처럼 말해요.' }),
    tile('t12', 'pick', '지목 미션', '참가자 한 명을 지목해 애교 대사를 시켜요.'),
    tile('t13', 'mission', '채팅 단어', '채팅이 정한 단어를 넣어 짧은 광고를 해요.'),
    tile('chance', 'chance', '찬스', '찬스 카드를 한 장 뽑아요.'),
    tile('t15', 'penalty', '벌칙', '채팅이 고른 벌칙을 수행해요.', { target: 'pick' }),
    tile('t16', 'drink', '두 모금', '자신이 두 모금 마셔요.', { amount: 'sip', target: 'self', soberText: '자신의 필살기를 3초 연기해요.' }),
    tile('t17', 'mission', '뉴스 진행', '방금 일을 긴급 뉴스처럼 전해요.'),
    tile('t18', 'drink', '지목 한 잔', '참가자 한 명을 지목해 한 잔 마시게 해요.', { amount: 'glass', target: 'pick', soberText: '참가자 한 명을 지목해 성대모사를 부탁해요.' }),
    tile('t19', 'drink', '지목 원샷', '참가자 한 명을 지목해 원샷하게 해요.', { amount: 'shot', target: 'pick', soberText: '참가자 한 명을 지목해 5초 동안 로봇처럼 말하게 해요.' }),
    tile('t20', 'blank', '빈칸', '이번 칸은 편하게 쉬어요.'),
    tile('oneshot', 'oneshot', '벌칙두배', '다음 벌칙의 강도가 두 배가 돼요.'),
    tile('t22', 'mission', '엔딩 포즈', '오늘 방송의 엔딩 포즈를 보여줘요.'),
    tile('t23', 'drink', '함께 한 잔', '모두 한 잔 마셔요.', { amount: 'glass', target: 'all', soberText: '모두 동시에 승리 포즈를 지어요.' }),
    tile('t24', 'chance', '찬스', '찬스 카드를 한 장 뽑아요.'),
    tile('t25', 'mission', '캐릭터 대사', '자신의 캐릭터 대사를 과장해서 말해요.'),
    tile('t26', 'drink', '지목 한 모금', '참가자 한 명을 지목해 한 모금 마시게 해요.', { amount: 'sip', target: 'pick', soberText: '참가자 한 명을 지목해 손하트를 받아요.' }),
    tile('t27', 'chance', '찬스', '찬스 카드를 한 장 뽑아요.'),
  ],
};

export const CHANCE_DECK = [
  { id: 'c01', text: '두 칸 앞으로 가요.', effect: { kind: 'move', steps: 2 } },
  { id: 'c02', text: '모두 한 모금 마셔요.', effect: { kind: 'allDrink', amount: 'sip' }, soberText: '모두 애교 포즈를 해요.' },
  { id: 'c03', text: '한 칸 뒤로 가요.', effect: { kind: 'move', steps: -1 } },
  { id: 'c04', text: '참가자 한 명을 지목해 성대모사를 시켜요.', effect: { kind: 'pick' } },
  { id: 'c05', text: '원하는 참가자와 자리를 바꿔요.', effect: { kind: 'swap' } },
  { id: 'c06', text: '이번 벌칙을 면제해요.', effect: { kind: 'pass' } },
  { id: 'c07', text: '모두 한 모금 마셔요.', effect: { kind: 'allDrink', amount: 'sip' }, soberText: '모두 동시에 손하트를 해요.' },
  { id: 'c08', text: '모두 한 잔 마셔요.', effect: { kind: 'allDrink', amount: 'glass' }, soberText: '참가자 한 명을 지목해 귀여운 표정을 부탁해요.' },
  { id: 'c09', text: '출발로 이동해요.', effect: { kind: 'goto', index: 0 } },
  { id: 'c10', text: '세 칸 앞으로 가요.', effect: { kind: 'move', steps: 3 } },
  { id: 'c11', text: '참가자 한 명을 지목해 손하트를 받아요.', effect: { kind: 'pick' } },
  { id: 'c12', text: '모두 원샷해요.', effect: { kind: 'allDrink', amount: 'shot' }, soberText: '모두 동물 소리를 한 번씩 내요.' },
  { id: 'c13', text: '휴게소로 이동해요.', effect: { kind: 'goto', index: 7 } },
  { id: 'c14', text: '다음 차례까지 면제권을 보관해요.', effect: { kind: 'pass' } },
  { id: 'c15', text: '한 칸 앞으로 가요.', effect: { kind: 'move', steps: 1 } },
  { id: 'c16', text: '채팅이 고른 단어로 5초 광고를 해요.', effect: { kind: 'mission' } },
  { id: 'c17', text: '두 칸 뒤로 가요.', effect: { kind: 'move', steps: -2 } },
  { id: 'c18', text: '네 칸 앞으로 가요.', effect: { kind: 'move', steps: 4 } },
];

const soberCard = (card) => card.effect?.kind === 'allDrink'
  ? { ...card, text: card.soberText, effect: { kind: 'mission' }, sober: true }
  : { ...card };

export function toSober(board) {
  if (!board || !Array.isArray(board.tiles)) return board;
  const tiles = board.tiles.map((item) => item.type === 'drink'
    ? { ...item, type: 'mission', label: '미션', text: item.soberText }
    : { ...item });
  return { ...board, tiles, chanceDeck: CHANCE_DECK.map(soberCard) };
}

const CHANCE_KINDS = ['move', 'goto', 'swap', 'pass', 'allDrink', 'pick', 'mission'];
function validateChanceDeck(deck) {
  const errors = [];
  if (!Array.isArray(deck)) return ['chance deck must be an array'];
  const ids = new Set();
  for (const card of deck) {
    if (!card || typeof card !== 'object') { errors.push('chance card must be an object'); continue; }
    if (typeof card.id !== 'string' || !card.id.trim()) errors.push('chance card needs an id');
    else if (ids.has(card.id)) errors.push('chance card ids must be unique');
    else ids.add(card.id);
    if (typeof card.text !== 'string' || !card.text.trim() || Array.from(card.text).length > 60) errors.push(`chance card ${card.id ?? '?'} text is invalid`);
    const effect = card.effect;
    if (!effect || !CHANCE_KINDS.includes(effect.kind)) { errors.push(`chance card ${card.id ?? '?'} has an invalid effect kind`); continue; }
    if (effect.kind === 'move' && (!Number.isInteger(effect.steps) || effect.steps < -6 || effect.steps > 6 || effect.steps === 0)) errors.push(`chance card ${card.id} has invalid move steps`);
    if (effect.kind === 'goto' && (!Number.isInteger(effect.index) || effect.index < 0 || effect.index > 27)) errors.push(`chance card ${card.id} has an invalid destination`);
    if (effect.kind === 'allDrink') {
      if (!['sip', 'glass', 'shot'].includes(effect.amount)) errors.push(`chance card ${card.id} has an invalid drink amount`);
      if (typeof card.soberText !== 'string' || !card.soberText.trim()) errors.push(`chance card ${card.id} needs soberText`);
    }
  }
  return errors;
}

export function validateBoard(board) {
  const errors = [];
  if (!board || typeof board !== 'object' || Array.isArray(board)) return ['board must be an object'];
  if (typeof board.id !== 'string' || !board.id.trim()) errors.push('board id is required');
  if (typeof board.name !== 'string' || !board.name.trim()) errors.push('board name is required');
  if (!Array.isArray(board.tiles) || board.tiles.length !== 28) return [...errors, 'tiles must contain exactly 28 tiles'];
  const ids = new Set();
  let chances = 0;
  let penalties = 0;
  board.tiles.forEach((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) { errors.push(`tile ${index} must be an object`); return; }
    if (typeof item.id !== 'string' || !item.id.trim()) errors.push(`tile ${index} needs an id`);
    else if (ids.has(item.id)) errors.push('tile ids must be unique');
    else ids.add(item.id);
    if (!TILE_TYPES.includes(item.type)) errors.push(`tile ${index} has an unknown type`);
    if (corners.has(index) && item.type !== corners.get(index)) errors.push(`tile ${index} must be ${corners.get(index)}`);
    if (typeof item.label !== 'string' || Array.from(item.label).length > 8) errors.push(`tile ${item.id ?? index} label exceeds 8 characters`);
    if (typeof item.text !== 'string' || Array.from(item.text).length > 60) errors.push(`tile ${item.id ?? index} text exceeds 60 characters`);
    if (item.type === 'chance') chances++;
    if (item.type === 'penalty') penalties++;
    if (item.type === 'drink') {
      if (!['sip', 'glass', 'shot'].includes(item.amount)) errors.push(`drink tile ${item.id} has an invalid amount`);
      if (!['self', 'all', 'left', 'right', 'pick'].includes(item.target)) errors.push(`drink tile ${item.id} has an invalid target`);
      if (typeof item.soberText !== 'string' || !item.soberText.trim()) errors.push(`drink tile ${item.id} needs soberText`);
    }
    if (item.type === 'penalty' && item.target !== undefined && !['self', 'all', 'left', 'right', 'pick'].includes(item.target)) errors.push(`penalty tile ${item.id} has an invalid target`);
  });
  if (chances < 3) errors.push('board needs at least 3 chance tiles');
  if (penalties < 2) errors.push('board needs at least 2 penalty tiles');
  if (board.chanceDeck !== undefined) errors.push(...validateChanceDeck(board.chanceDeck));
  return errors;
}
