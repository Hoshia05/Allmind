// Korean labels for the ids on the Raven's Nest wire (vault note "Glossary JP-EN-KO", KO column; M2 Snapshot Contract v1: display names are
// not on the wire). Used by the HUD layer, Stan's panel and the vote presets. Names only: no rule text, no pack text.
export const PHASE = { BRIEFING: '브리핑', BATTLE: '전투 중', SERVICE: '정비', ENDING: '엔딩', FAILED: '임무 실패', SETTLED: '정산 완료' };
export const UNIT = { pilot: '파일럿', W1: '윙맨 1', W2: '윙맨 2', boss: 'AH12', mobs: '적' };
export const PART = { head: '머리', core: '코어', arm_r: '오른팔', arm_l: '왼팔', legs: '다리', wing_r: '우익', wing_l: '좌익', tail: '꼬리' };
export const PENDING = { en_overflow: 'EN 정리 대기', check_reroll: '재굴림 대기', reaction: '회피·QB 대기', service: '정비 중' };
export const SHARED = { kits: '수리', refills: '탄약', mentalLoad: '부하' };
export const BOSS = 'AH12 HC 헬리콥터';
export const BOSS_SHORT = 'AH12';
export const WORD = {
  round: '라운드', order: '순서', enemies: '교전 중인 적', alive: '생존', retired: '리타이어', acted: '행동 완료', waiting: '대기',
  highGround: '▲', success: '임무 성공', failure: '임무 실패', credit: '획득 크레딧', total: '총', rounds: '라운드', level: 'Lv', coam: 'COAM',
  evasion: '회피', analyzed: '해석', marker: '마커', vote: '시청자 추천', tie: '동률', none: '투표 없음',
  connected: '연결됨', waitingBridge: '대기 중', stale: '연결 대기 중',
};
export const mobLabel = (m) => `MT #${m.n}`;
export const bossLabel = (b) => (b?.area ? `${BOSS} (${b.area})` : BOSS);
export const targetLabel = (m) => `MT #${m.n} (${m.area})`;

// 'winner' → "2번 고지대 점령 (18표)"; 'tie' → "동률 (1번·3번)"; 'none' → "투표 없음"
export function resultText(result, options) {
  if (!result || result.kind === 'none') return WORD.none;
  if (result.kind === 'tie') return `${WORD.tie} (${result.tied.map((n) => `${n}번`).join('·')})`;
  const o = options?.[result.winner - 1];
  return `${result.winner}번 ${o?.label ?? ''} (${o?.count ?? 0}표)`;
}
