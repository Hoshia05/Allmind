// Provable fairness commit-reveal verification for Xylem Poker (v1).
// Zero external dependencies; runs identically in Node and browser (including plain HTTP LAN).

export const FAIRNESS_VERSION = 1;
export const FAIRNESS_PREFIX = 'allmind-poker-v1';

const UTF8 = new TextEncoder();
const CARD_RE = /^[2-9TJQKA][cdhs]$/;

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const H0 = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

const rotr = (x, n) => (x >>> n) | (x << (32 - n));

export function sha256HexSync(str) {
  const bytes = UTF8.encode(String(str ?? ''));
  const bitLen = bytes.length * 8;
  const padLen = ((bytes.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(padLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padLen - 4, bitLen >>> 0, false);

  const H = new Uint32Array(H0);
  const W = new Uint32Array(64);
  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ ((~e) & g);
      const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  let hex = '';
  for (let i = 0; i < 8; i++) hex += H[i].toString(16).padStart(8, '0');
  return hex;
}

export async function sha256Hex(str) {
  const s = String(str ?? '');
  if (globalThis.crypto?.subtle?.digest) {
    try {
      const digest = await globalThis.crypto.subtle.digest('SHA-256', UTF8.encode(s));
      const bytes = new Uint8Array(digest);
      let hex = '';
      for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
      return hex;
    } catch {
      // Fallback to pure-JS implementation
    }
  }
  return sha256HexSync(s);
}

export function fairnessPreimage(handNo, salt, deckStr) {
  return `${FAIRNESS_PREFIX}:${handNo}:${salt}:${deckStr}`;
}

export function validateDeckStr(deckStr) {
  if (typeof deckStr !== 'string') return { ok: false, cards: [], error: '덱이 올바른 52장이 아니에요' };
  const cards = deckStr.trim().split(/\s+/).filter(Boolean);
  if (cards.length !== 52) return { ok: false, cards, error: '덱이 올바른 52장이 아니에요' };
  const seen = new Set();
  for (const c of cards) {
    if (!CARD_RE.test(c) || seen.has(c)) return { ok: false, cards, error: '덱이 올바른 52장이 아니에요' };
    seen.add(c);
  }
  return { ok: true, cards };
}

export async function verifyFairness({ handNo, commit, salt, deck, holes = null, board = null }) {
  const preimage = fairnessPreimage(handNo, salt ?? '', deck ?? '');
  const computed = await sha256Hex(preimage);
  const hashMatch = typeof commit === 'string' && /^[0-9a-f]{64}$/i.test(commit) && computed === commit.toLowerCase();
  const deckCheck = validateDeckStr(deck);
  const deckValid = deckCheck.ok;
  const dealt = deckValid
    ? {
        team: deckCheck.cards.slice(0, 2),
        stan: deckCheck.cards.slice(2, 4),
        board: deckCheck.cards.slice(4, 9),
      }
    : null;

  let cardsMatch = deckValid;
  if (cardsMatch && holes) {
    if (Array.isArray(holes.team) && (holes.team.length !== 2 || holes.team[0] !== dealt.team[0] || holes.team[1] !== dealt.team[1])) {
      cardsMatch = false;
    }
    if (Array.isArray(holes.stan) && (holes.stan.length !== 2 || holes.stan[0] !== dealt.stan[0] || holes.stan[1] !== dealt.stan[1])) {
      cardsMatch = false;
    }
  }
  if (cardsMatch && Array.isArray(board)) {
    if (board.length > 5) {
      cardsMatch = false;
    } else {
      for (let i = 0; i < board.length; i++) {
        if (board[i] !== dealt.board[i]) { cardsMatch = false; break; }
      }
    }
  }

  const ok = hashMatch && deckValid && cardsMatch;
  let reason;
  if (!ok) {
    if (!hashMatch) reason = '해시가 일치하지 않아요';
    else if (!deckValid) reason = '덱이 올바른 52장이 아니에요';
    else reason = '공개된 카드와 덱 순서가 달라요';
  }
  return { ok, computed, hashMatch, deckValid, cardsMatch, dealt, ...(reason ? { reason } : {}) };
}
