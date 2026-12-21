const corners = new Map([[0, 'start'], [7, 'rest'], [14, 'chance'], [21, 'oneshot']]);
export const TILE_TYPES = ['start', 'rest', 'chance', 'oneshot', 'drink', 'pick', 'mission', 'penalty', 'blank'];

const tile = (id, type, label, text, extra = {}) => ({ id, type, label, text, ...extra });
export const DEFAULT_BOARD = {
  id: 'honhap-v1',
  name: '혼합',
  tiles: [
    tile('start', 'start', '출발', '출발점을 지나면 모두 건배해요.'),
    tile('t01', 'mission', '박수 세 번', '리듬에 맞춰 박수를 세 번 쳐요.'),
    tile('t02', 'drink', '한 모금', '원하는 음료를 한 모금 마셔요.', { amount: 'sip', target: 'self', soberText: '좋아하는 노래 제목을 말해요.' }),
    tile('t03', 'chance', '찬스', '찬스 카드를 한 장 뽑아요.'),
    tile('t04', 'pick', '칭찬 한마디', '다른 참가자 한 명에게 칭찬을 건네요.'),
    tile('t05', 'penalty', '벌칙', '차례가 되면 벌칙을 골라요.', { target: 'self' }),
    tile('t06', 'blank', '빈칸', '이번 칸은 편하게 쉬어요.'),
    tile('rest', 'rest', '휴게소', '한 차례 쉬어 가요.'),
    tile('t08', 'drink', '함께 한 모금', '모두 원하면 한 모금씩 마셔요.', { amount: 'sip', target: 'all', soberText: '모두 돌아가며 좋아하는 계절을 말해요.' }),
    tile('t09', 'mission', '빠른 소개', '자신을 세 단어로 소개해요.'),
    tile('t10', 'chance', '찬스', '찬스 카드를 한 장 뽑아요.'),
    tile('t11', 'penalty', '벌칙', '차례가 되면 벌칙을 골라요.', { target: 'pick' }),
    tile('t12', 'pick', '손가락 투표', '주제를 정하고 다 같이 손가락으로 골라요.'),
    tile('t13', 'mission', '흥얼흥얼', '노래 한 소절을 작게 흥얼거려요.'),
    tile('chance', 'chance', '찬스', '찬스 카드를 한 장 뽑아요.'),
    tile('t15', 'drink', '한 잔 선택', '원하면 잔 음료를 한 잔 마셔요.', { amount: 'glass', target: 'self', soberText: '오늘의 기분을 색깔로 표현해요.' }),
    tile('t16', 'blank', '빈칸', '이번 칸은 편하게 쉬어요.'),
    tile('t17', 'mission', '표정 연기', '기쁜 표정을 3초 보여줘요.'),
    tile('t18', 'chance', '찬스', '찬스 카드를 한 장 뽑아요.'),
    tile('t19', 'pick', '주제 선택', '가고 싶은 여행 계절을 골라 말해요.'),
    tile('t20', 'drink', '한 모금', '원하는 음료를 한 모금 마셔요.', { amount: 'sip', target: 'self', soberText: '최근에 본 하늘 모양을 이야기해요.' }),
    tile('oneshot', 'oneshot', '원샷', '벌칙이 두 배가 되는 칸이에요.'),
    tile('t22', 'mission', '손 인사', '카메라를 보고 손을 흔들어요.'),
    tile('t23', 'chance', '찬스', '찬스 카드를 한 장 뽑아요.'),
    tile('t24', 'drink', '함께 건배', '원하면 모두 한 모금씩 마셔요.', { amount: 'sip', target: 'all', soberText: '모두 한 단어씩 이어서 이야기를 만들어요.' }),
    tile('t25', 'blank', '빈칸', '이번 칸은 편하게 쉬어요.'),
    tile('t26', 'mission', '응원 한마디', '다음 참가자에게 응원 한마디를 해요.'),
    tile('t27', 'chance', '찬스', '찬스 카드를 한 장 뽑아요.'),
  ],
};

export const CHANCE_DECK = [
  { id: 'c01', text: '두 칸 앞으로 가요.', effect: { kind: 'move', steps: 2 } },
  { id: 'c02', text: '한 칸 뒤로 가요.', effect: { kind: 'move', steps: -1 } },
  { id: 'c03', text: '네 칸 앞으로 가요.', effect: { kind: 'move', steps: 4 } },
  { id: 'c04', text: '두 칸 뒤로 가요.', effect: { kind: 'move', steps: -2 } },
  { id: 'c05', text: '원하는 참가자와 자리를 바꿔요.', effect: { kind: 'swap' } },
  { id: 'c06', text: '이번 벌칙을 면제해요.', effect: { kind: 'pass' } },
  { id: 'c07', text: '원하면 모두 한 모금씩 마셔요.', effect: { kind: 'allDrink', amount: 'sip' }, soberText: '모두 좋아하는 간식을 하나씩 말해요.' },
  { id: 'c08', text: '참가자 한 명을 골라요.', effect: { kind: 'pick' } },
  { id: 'c09', text: '출발로 이동해요.', effect: { kind: 'goto', index: 0 } },
  { id: 'c10', text: '세 칸 앞으로 가요.', effect: { kind: 'move', steps: 3 } },
  { id: 'c11', text: '원하는 참가자와 자리를 바꿔요.', effect: { kind: 'swap' } },
  { id: 'c12', text: '원하면 모두 한 모금씩 마셔요.', effect: { kind: 'allDrink', amount: 'sip' }, soberText: '모두 오늘의 날씨를 한 단어로 말해요.' },
  { id: 'c13', text: '휴게소로 이동해요.', effect: { kind: 'goto', index: 7 } },
  { id: 'c14', text: '이번 벌칙을 면제해요.', effect: { kind: 'pass' } },
  { id: 'c15', text: '한 칸 앞으로 가요.', effect: { kind: 'move', steps: 1 } },
  { id: 'c16', text: '원하면 모두 한 모금씩 마셔요.', effect: { kind: 'allDrink', amount: 'sip' }, soberText: '다 같이 짧은 응원 구호를 만들어요.' },
];

const soberCard = (card) => card.effect?.kind === 'allDrink'
  ? { ...card, text: card.soberText, effect: { kind: 'pass' }, sober: true }
  : { ...card };

export function toSober(board) {
  if (!board || !Array.isArray(board.tiles)) return board;
  const tiles = board.tiles.map((item) => item.type === 'drink'
    ? { ...item, type: 'mission', label: '미션', text: item.soberText }
    : { ...item });
  return { ...board, tiles, chanceDeck: CHANCE_DECK.map(soberCard) };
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
  return errors;
}
