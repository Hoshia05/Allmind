// Korean labels for the ids on the Raven's Nest wire (M4 Snapshot Contract v2).
// Names only: no rule text, no pack text.
export const PHASE = { BRIEFING: '브리핑', BATTLE: '전투 중', SERVICE: '정비', ENDING: '엔딩', FAILED: '임무 실패', SETTLED: '정산 완료' };
export const CAMPAIGN_PHASE = { in_mission: '임무 진행', garage: '격납고 정비', contracts: '의뢰 보드' };
export const UNIT = { pilot: '파일럿', W1: '윙맨 1', W2: '윙맨 2', boss: 'AH12', mobs: '적' };
export const PART = { head: '머리', core: '코어', arm_r: '오른팔', arm_l: '왼팔', legs: '다리', wing_r: '우익', wing_l: '좌익', tail: '꼬리' };
export const SLOT = { arm_r: '우완', arm_l: '좌완', shoulder_r: '우견', shoulder_l: '좌견' };
export const PRESET = { stock: '표준 무장', light_shoulder: '경량 견부' };
export const SPEAKER = { handler: '핸들러', gm: 'GM', system: '시스템' };
export const ORACLE_ODDS = { unlikely: '불리', even: '보통', likely: '유리' };
export const ORACLE_ANSWER = { yes: '예', no: '아니오' };
export const SOURCE_TYPE = { generated: '생성 의뢰', pack: '정규 의뢰' };
export const MARKER_KIND = { required: '필수', optional: '선택', standard: '표준' };
export const PENDING = { en_overflow: 'EN 정리 대기', check_reroll: '재굴림 대기', reaction: '회피·QB 대기', service: '정비 중' };
export const SHARED = { kits: '수리', refills: '탄약', mentalLoad: '부하' };
export const BOSS = 'AH12 HC 헬리콥터';
export const BOSS_SHORT = 'AH12';
export const WORD = {
  round: '라운드', order: '순서', enemies: '교전 중인 적', alive: '생존', retired: '리타이어', acted: '행동 완료', waiting: '대기',
  highGround: '▲', success: '임무 성공', failure: '임무 실패', credit: '획득 크레딧', total: '총', rounds: '라운드', level: 'Lv', coam: 'COAM',
  evasion: '회피', analyzed: '해석', marker: '마커', vote: '시청자 추천', tie: '동률', none: '투표 없음',
  connected: '연결됨', waitingBridge: '대기 중', stale: '연결 대기 중',
  map: '전술 맵', enDice: 'EN 다이스', partsAp: '부위 AP', weapons: '무장', used: '사용', disabled: '파손', ammo: '탄약', melee: '근접',
  supply: '보급', wingmen: '윙맨', legend: '범례: ■불가 ▲고지대 ①마커',
  garageTitle: '정산 & 정비 현황 (0 COAM 계약 포함)', garagePresets: '로드아웃 프리셋 선택', selected: '선택됨', standby: '대기',
  recap: '캠페인 요약 (리캡)', oracle: '솔로 오라클 (최근 응답)', contractsTitle: '의뢰 보드', activeLead: '활성 단서',
  chatZone: '치지직 채팅', avatarZone: 'Live2D 아바타', step: '스텝',
};
export const mobLabel = (m) => `MT #${m.n}`;
export const bossLabel = (b) => (b?.area ? `${BOSS} (${b.area})` : BOSS);
export const targetLabel = (m) => `MT #${m.n} (${m.area})`;

export function resultText(result, options) {
  if (!result || result.kind === 'none') return WORD.none;
  if (result.kind === 'tie') return `${WORD.tie} (${result.tied.map((n) => `${n}번`).join('·')})`;
  const o = options?.[result.winner - 1];
  return `${result.winner}번 ${o?.label ?? ''} (${o?.count ?? 0}표)`;
}
