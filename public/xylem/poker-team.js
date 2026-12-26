// 포커 team page: Classic Vegas Felt — chat's own two cards, board, pot, seats, live vote, and no-spoiler placard.
// Served by the public listener (one random link per session). Everything is drawn with textContent, never innerHTML.
(() => {
  const base = document.body.dataset.base || './';
  const app = document.getElementById('app');
  const SUIT = { c: '♣', d: '♦', h: '♥', s: '♠' };
  const LABEL = { check: '체크', call: '콜', raise: '레이즈', raise2x: '레이즈 2배', raisepot: '레이즈 팟', fold: '폴드', allin: '올인' };
  const STREET = { preflop: '프리플랍', flop: '플롭', turn: '턴', river: '리버' };
  const num = (n) => Number(n || 0).toLocaleString('en-US');
  const rankOf = (c) => (c[0] === 'T' ? '10' : c[0]);
  const isRed = (c) => c[1] === 'd' || c[1] === 'h';
  const fillClass = (o) => (o === 'fold' ? 'fold' : (o === 'raise' || o === 'raise2x' || o === 'raisepot' || o === 'allin') ? 'raise' : 'call');

  let view = null;
  let skew = 0;
  let timer = null;
  let ended = null; // set once the server says the session is over: nothing reconnects after that
  let voteEnd = 0;
  let voteTotalMs = 20000;
  let picked = null;      // friend test mode: the button this viewer last tapped in the open vote
  let pickedFor = 0;      // the vote (its endsAt) that choice belongs to
  let sending = false;
  let notice = '';        // short feedback under the buttons when a tap was not accepted (too many requests, busy, stale vote)
  let noticeTimer = null;
  let fairnessOpen = false;
  let endedOpen = null; // the viewer's own 접기/자세히 on the ended screen; until then it opens when a hand is revealed
  const verified = new Map(); // commit -> { ok, reason, dealt }
  const copyMsg = new Map();  // commit -> feedback text
  const RETRY = '잠시 후 다시 눌러 주세요';

  // Compact pure-JS SHA-256 + commit-reveal verifier (works over plain HTTP LAN too)
  const UTF8 = new TextEncoder();
  const CARD_RE = /^[2-9TJQKA][cdhs]$/;
  const K256 = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H256 = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  function sha256HexSync(str) {
    const bytes = UTF8.encode(String(str ?? ''));
    const bitLen = bytes.length * 8;
    const padLen = ((bytes.length + 9 + 63) >> 6) << 6;
    const buf = new Uint8Array(padLen);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    const dv = new DataView(buf.buffer);
    dv.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
    dv.setUint32(padLen - 4, bitLen >>> 0, false);
    const H = new Uint32Array(H256);
    const W = new Uint32Array(64);
    for (let off = 0; off < padLen; off += 64) {
      for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
        const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ ((~e) & g);
        const t1 = (h + S1 + ch + K256[i] + W[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = b; b = a; a = (t1 + t2) >>> 0;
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
  async function sha256Hex(str) {
    const s = String(str ?? '');
    if (globalThis.crypto?.subtle?.digest) {
      try {
        const digest = await globalThis.crypto.subtle.digest('SHA-256', UTF8.encode(s));
        return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
      } catch {}
    }
    return sha256HexSync(s);
  }
  const fairnessPreimage = (handNo, salt, deck) => `allmind-poker-v1:${handNo}:${salt}:${deck}`;
  async function verifyFairness({ handNo, commit, salt, deck, holes, board }) {
    const computed = await sha256Hex(fairnessPreimage(handNo, salt ?? '', deck ?? ''));
    const hashMatch = typeof commit === 'string' && /^[0-9a-f]{64}$/i.test(commit) && computed === commit.toLowerCase();
    const cards = typeof deck === 'string' ? deck.trim().split(/\s+/).filter(Boolean) : [];
    const seen = new Set(cards);
    const deckValid = cards.length === 52 && seen.size === 52 && cards.every((c) => CARD_RE.test(c));
    const dealt = deckValid ? { team: cards.slice(0, 2), stan: cards.slice(2, 4), board: cards.slice(4, 9) } : null;
    let cardsMatch = deckValid;
    if (cardsMatch && holes) {
      if (Array.isArray(holes.team) && (holes.team[0] !== dealt.team[0] || holes.team[1] !== dealt.team[1])) cardsMatch = false;
      if (Array.isArray(holes.stan) && (holes.stan[0] !== dealt.stan[0] || holes.stan[1] !== dealt.stan[1])) cardsMatch = false;
    }
    if (cardsMatch && Array.isArray(board)) {
      for (let i = 0; i < board.length; i++) if (board[i] !== dealt.board[i]) { cardsMatch = false; break; }
    }
    const ok = hashMatch && deckValid && cardsMatch;
    const reason = ok ? undefined : !hashMatch ? '해시가 일치하지 않아요' : !deckValid ? '덱이 올바른 52장이 아니에요' : '공개된 카드와 덱 순서가 달라요';
    return { ok, dealt, reason };
  }
  const fmtCards = (cs) => (cs || []).map((c) => rankOf(c) + (SUIT[c[1]] || '')).join(' ');

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const card = (c, sizeCls = '', glowCls = '') => {
    if (!c) return el('div', `card${sizeCls ? ` ${sizeCls}` : ''} empty`);
    const n = el('div', `card${sizeCls ? ` ${sizeCls}` : ''}${isRed(c) ? ' red' : ''}${glowCls ? ` ${glowCls}` : ''}`);
    const corner = el('span', 'corner');
    corner.append(el('span', 'rank', rankOf(c)), el('span', 'suit-sm', SUIT[c[1]] || ''));
    n.append(corner, el('span', 'pip-center', SUIT[c[1]] || ''));
    return n;
  };
  const cardCls = (c) => {
    const r = view?.result;
    if (!r?.reveal || !r?.winCards) return '';
    return r.winCards.includes(c) ? 'win-glow' : 'dimmed';
  };
  const placard = () => {
    const f = el('footer', 'placard');
    f.append(
      el('div', 'placard-title', '카드 얘기는 채팅 금지!'),
      el('div', 'placard-sub', '호시아가 볼 수 없도록 카드 힌트는 채팅에 적지 마세요'),
    );
    return f;
  };
  const topBar = (metaText) => {
    const header = el('header', 'top-bar');
    const title = el('div', 'top-title');
    title.append(el('span', '', '🃏'), el('span', '', '채팅 팀 vs 호시아'));
    header.append(title, el('div', 'top-meta', metaText));
    return header;
  };
  const seatRow = (v, side, name) => {
    const isWin = v.result && !v.result.split && v.result.winners?.[0] === side;
    const plate = el('div', `plate team-plate${v.toAct === side || isWin ? ' active-turn' : ''}`);
    const left = el('div', 'team-plate-left');
    left.append(el('span', '', name));
    if (v.button === side && v.hasHand) {
      const d = el('span', 'dealer-btn', 'D');
      d.title = '딜러';
      left.append(d);
    }
    if (v.rebuys?.[side]) left.append(el('span', 'badge-rebuy', `리바이 ${v.rebuys[side]}`));
    if (isWin) left.append(el('span', 'badge-gold', '승자'));

    const right = el('div', 'team-plate-right');
    right.append(el('span', 'num', num(v.stacks?.[side])));
    if (v.bets?.[side]) {
      const b = el('span', 'team-plate-bet', '· 베팅 ');
      b.append(el('span', 'num', num(v.bets[side])));
      right.append(b);
    }
    plate.append(left, right);
    return plate;
  };

  function buildFairnessCard(v, isEnded = false) {
    const cur = v?.fairness || v?.fairnessLog?.[0];
    if (!cur) return null;
    const entries = v?.fairnessLog?.length ? v.fairnessLog : [cur];
    const revealedEntries = entries.filter((e) => e.reveal);
    const open = isEnded ? (endedOpen ?? (fairnessOpen || revealedEntries.length > 0)) : fairnessOpen;

    const box = el('section', 'plate fairness-card');
    const head = el('div', 'fairness-head');
    const titleWrap = el('div', 'fairness-title-wrap');
    titleWrap.append(el('strong', 'fairness-heading', '공정성 해시'), el('span', 'fairness-meta', `#${cur.handNo} · ${cur.short}`));

    const curVerified = verified.get(cur.commit);
    const pillText = curVerified
      ? (curVerified.ok ? '검증 완료 ✓' : '검증 실패')
      : cur.reveal
        ? '검증 가능'
        : cur.outcome === 'fold'
          ? '폴드 비공개 (종료 시 공개)'
          : '진행 중 (잠금)';
    const pillCls = `fairness-pill${curVerified ? (curVerified.ok ? ' ok' : ' fail') : cur.reveal ? ' ready' : ''}`;
    const ctrl = el('div', 'fairness-ctrl');
    ctrl.append(el('span', pillCls, pillText));
    const toggleBtn = el('button', 'fairness-btn', open ? '접기' : '자세히');
    toggleBtn.type = 'button';
    toggleBtn.addEventListener('click', () => {
      if (isEnded) endedOpen = !open;
      else fairnessOpen = !open;
      if (isEnded) drawEnded(ended);
      else draw();
    });
    ctrl.append(toggleBtn);
    head.append(titleWrap, ctrl);
    box.append(head);

    if (open) {
      const body = el('div', 'fairness-body');
      if (revealedEntries.length >= 2) {
        const allBtn = el('button', 'fairness-btn primary fairness-verify-all', '전체 검증');
        allBtn.type = 'button';
        allBtn.addEventListener('click', async () => {
          for (const e of revealedEntries) {
            verified.set(e.commit, await verifyFairness({ handNo: e.handNo, commit: e.commit, salt: e.reveal.salt, deck: e.reveal.deck, holes: e.holes, board: e.board }));
          }
          if (isEnded) drawEnded(ended);
          else draw();
        });
        body.append(allBtn);
      }

      for (const e of entries) {
        const item = el('div', 'fairness-item');
        const row = el('div', 'fairness-row');
        const ev = verified.get(e.commit);
        const st = ev ? (ev.ok ? '검증 완료' : '검증 실패') : e.reveal ? '검증 가능' : e.outcome === 'fold' ? '폴드 비공개 (종료 시 공개)' : '진행 중 (잠금)';
        row.append(el('strong', '', `#${e.handNo} · ${e.short}`), el('span', `fairness-pill${ev ? (ev.ok ? ' ok' : ' fail') : e.reveal ? ' ready' : ''}`, st));
        item.append(row, el('code', 'fairness-code', e.commit));

        if (e.reveal) {
          const actions = el('div', 'fairness-actions');
          const vBtn = el('button', 'fairness-btn primary', '해시 검증');
          vBtn.type = 'button';
          vBtn.addEventListener('click', async () => {
            verified.set(e.commit, await verifyFairness({ handNo: e.handNo, commit: e.commit, salt: e.reveal.salt, deck: e.reveal.deck, holes: e.holes, board: e.board }));
            if (isEnded) drawEnded(ended);
            else draw();
          });
          const cBtn = el('button', 'fairness-btn', '원문 복사');
          cBtn.type = 'button';
          cBtn.addEventListener('click', async () => {
            const pre = fairnessPreimage(e.handNo, e.reveal.salt, e.reveal.deck);
            try {
              await navigator.clipboard.writeText(pre);
              copyMsg.set(e.commit, '검증 원문을 복사했어요');
            } catch {
              copyMsg.set(e.commit, '복사할 수 없어요 (직접 선택해 복사해 주세요)');
            }
            if (isEnded) drawEnded(ended);
            else draw();
          });
          actions.append(vBtn, cBtn);
          item.append(actions);

          if (ev) {
            if (ev.ok) {
              const okLine = el('div', 'fairness-res ok', '✓ 일치 확인 — 52장 덱과 해시가 정확히 같아요');
              item.append(okLine);
              if (ev.dealt) {
                item.append(el('div', 'fairness-dealt', `채팅 팀 ${fmtCards(ev.dealt.team)} · 호시아 ${fmtCards(ev.dealt.stan)} · 보드 ${fmtCards(ev.dealt.board)}`));
              }
            } else {
              item.append(el('div', 'fairness-res fail', `✕ 불일치 (${ev.reason || '검증 실패'})`));
            }
          }
          if (copyMsg.get(e.commit)) {
            item.append(el('div', 'fairness-copy-msg', copyMsg.get(e.commit)));
          }
          const raw = el('details', 'fairness-raw');
          raw.append(el('summary', '', '솔트 · 52장 덱 보기'));
          raw.append(el('code', 'fairness-code', fairnessPreimage(e.handNo, e.reveal.salt, e.reveal.deck)));
          item.append(raw);
        }
        body.append(item);
      }
      box.append(body);
    }
    return box;
  }

  function drawEnded(reason) {
    app.replaceChildren();
    const shell = el('main', 'team-shell felt-bg');
    shell.append(topBar(reason === 'closed' ? '닫힘' : '종료됨'));
    const center = el('div', 'ended-center');
    const cardBox = el('section', 'plate ended-placard');
    const chips = el('div', 'ended-chips');
    chips.setAttribute('aria-hidden', 'true');
    chips.append(el('span', 'chip red'), el('span', 'chip gold'), el('span', 'chip green'));
    const title = el('h1', 'ended-title', reason === 'closed' ? '팀 페이지가 닫혔어요' : reason === 'lost' ? '연결이 끊어졌어요' : '세션이 끝났어요');
    const desc = el('p', 'ended-desc', reason === 'closed'
      ? '호시아가 팀 카드 페이지를 닫았어요. 방송에서 다음 안내를 확인해 주세요.'
      : '이번 포커 게임이 종료되어 팀 카드가 닫혔습니다. 다음 판이 시작되면 방송에서 새 링크를 확인해 주세요.');
    cardBox.append(chips, title, desc);

    if (view && (view.session?.over || view.handNo)) {
      const sum = el('div', 'ended-summary');
      if (view.session?.over) {
        const resRow = el('div', 'ended-row');
        const winnerText = view.session.reason === 'error' ? '오류로 종료' : view.session.winner === 'team' ? '채팅 팀 승리' : view.session.winner === 'stan' ? '호시아 승리' : '무승부';
        resRow.append(el('span', '', '최종 결과'), el('strong', '', winnerText));
        sum.append(resRow);
      }
      if (view.handNo) {
        const handRow = el('div', 'ended-row');
        handRow.append(el('span', '', '진행한 판 수'), el('strong', 'num', `${view.handNo}${view.hands ? ` / ${view.hands}` : ''}번째 판`));
        sum.append(handRow);
      }
      cardBox.append(sum);
    }
    const fCard = buildFairnessCard(view, true);
    if (fCard) cardBox.append(fCard);
    center.append(cardBox);
    shell.append(center);
    app.append(shell);
  }

  // The vote card is built once per vote and then only updated in place (timer ring, counts, bars, the chosen button, the notice), so a button that
  // is being pressed is never replaced while the finger is down. A full redraw happens only when something else on the table changes.
  let voteCard = null;
  const fairnessSig = () => JSON.stringify([fairnessOpen, [...verified.entries()], [...copyMsg.entries()]]);
  const tableSig = (v) => {
    const { now, vote, ...rest } = v;
    return JSON.stringify([rest, vote && [vote.endsAt, vote.options], fairnessSig()]);
  };
  const ringOf = (v) => {
    const leftMs = Math.max(0, (v.vote.endsAt || 0) - (Date.now() + skew));
    const pct = v.vote.endsAt ? Math.max(0, Math.min(100, Math.round((leftMs / voteTotalMs) * 100))) : 0;
    return { pct, text: v.vote.endsAt ? `${Math.ceil(leftMs / 1000)}초` : '—' };
  };
  function buildVote(v) {
    const node = el('section', 'plate vote-card');
    const refs = { node, sig: tableSig(v), rows: new Map(), btns: new Map(), notice: null };
    const vhead = el('div', 'vote-head');
    const vtitle = el('div', 'vote-head-title');
    refs.total = el('span', '');
    vtitle.append(el('strong', '', '채팅 투표 중'), refs.total);
    refs.ring = el('div', 'timer-ring');
    refs.ringText = el('span', '');
    refs.ring.append(refs.ringText);
    vhead.append(vtitle, refs.ring);
    node.append(vhead);

    const bars = el('div', 'vote-bars');
    for (const o of v.vote.options || []) {
      const row = el('div', 'vote-row');
      const track = el('span', 'vote-track');
      const fill = el('i', `vote-fill ${fillClass(o)}`);
      track.append(fill);
      const count = el('span', 'vote-count', '0');
      row.append(el('span', 'vote-cmd', `!${LABEL[o] || o}`), track, count);
      refs.rows.set(o, { row, fill, count });
      bars.append(row);
    }
    node.append(bars);
    if (v.friend) {
      if (pickedFor !== v.vote.endsAt) { picked = null; pickedFor = v.vote.endsAt; }
      const btns = el('div', 'friend-btns');
      for (const o of v.vote.options || []) {
        const b = el('button', `friend-btn ${fillClass(o)}`, LABEL[o] || o);
        b.type = 'button';
        b.addEventListener('click', () => vote(o));
        refs.btns.set(o, b);
        btns.append(b);
      }
      refs.friend = true;
      node.append(btns, el('div', 'vote-hint', '버튼을 눌러 투표해요. 다시 누르면 바꿀 수 있어요.'));
    } else {
      node.append(el('div', 'vote-hint', '채팅창에 위 명령어를 쳐서 투표해요.'));
    }
    paintVote(v, refs);
    return refs;
  }
  function paintVote(v, refs) {
    refs.total.textContent = `${v.vote.total || 0}명 참여 중`;
    const { pct, text } = ringOf(v);
    refs.ring.style.setProperty('--pct', String(pct));
    refs.ringText.textContent = text;
    const top = Math.max(0, ...Object.values(v.vote.counts || {}));
    const scale = Math.max(1, top);
    for (const [o, r] of refs.rows) {
      const n = v.vote.counts?.[o] || 0;
      r.row.className = `vote-row${top > 0 && n === top ? ' leader' : ''}`;
      r.fill.style.width = `${Math.round((n / scale) * 100)}%`;
      r.count.textContent = String(n);
    }
    for (const [o, b] of refs.btns) b.classList.toggle('picked', picked === o);
    if (refs.friend) {
      if (notice && !refs.notice) {
        refs.notice = el('div', 'vote-hint friend-notice');
        refs.notice.setAttribute('role', 'status');
        refs.node.append(refs.notice);
      }
      if (refs.notice) {
        if (notice) refs.notice.textContent = notice;
        else { refs.notice.remove(); refs.notice = null; }
      }
    }
  }
  const repaintVote = () => { if (voteCard && view?.vote && voteCard.node.isConnected) paintVote(view, voteCard); };

  function draw() {
    if (ended) { drawEnded(ended); return; }
    const v = view;
    if (v?.vote && voteCard && voteCard.node.isConnected && voteCard.sig === tableSig(v) && !!voteCard.friend === !!v.friend) { paintVote(v, voteCard); return; }
    voteCard = null;
    app.replaceChildren();
    const shell = el('main', 'team-shell felt-bg');
    if (!v || v.phase === 'idle') {
      shell.append(topBar('대기 중'), el('div', 'plate status-banner', '지금은 포커를 안 하고 있어요.'), placard());
      app.append(shell);
      return;
    }

    const meta = v.handNo ? `${v.handNo}${v.hands ? ` / ${v.hands}` : ''}번째 판 · ${v.result?.reveal ? '쇼다운' : (STREET[v.street] || '')}` : '진행 중';
    shell.append(topBar(meta));

    // 우리 팀 카드
    const holeBox = el('section', 'hole-box');
    const holeLabel = el('div', 'section-label');
    holeLabel.append(el('span', '', '우리 팀 카드'), el('span', 'badge-gold', '우리 팀만 보여요'));
    const holeRow = el('div', 'hole-cards');
    const me = v.me || [];
    for (let i = 0; i < 2; i++) holeRow.append(card(me[i], 'card-lg', me[i] ? cardCls(me[i]) : ''));
    holeBox.append(holeLabel, holeRow);
    shell.append(holeBox);

    // 보드 & 팟
    const boardBox = el('section', 'board-box');
    const boardLabel = el('div', 'section-label');
    const potPill = el('span', 'pot-inline');
    const stack = el('span', 'chip-stack');
    stack.setAttribute('aria-hidden', 'true');
    stack.append(el('span', 'chip-disc gold'), el('span', 'chip-disc red'));
    const potText = el('span', '', '팟 ');
    potText.append(el('span', 'num', num(v.pot)));
    potPill.append(stack, potText);
    boardLabel.append(el('span', '', '보드'), potPill);

    const boardRow = el('div', 'board-cards');
    const b = v.board || [];
    for (let i = 0; i < 5; i++) boardRow.append(card(b[i], '', b[i] ? cardCls(b[i]) : ''));
    boardBox.append(boardLabel, boardRow);
    shell.append(boardBox);

    // Seats
    const seats = el('section', 'seats-stack');
    seats.append(seatRow(v, 'team', '채팅 팀'), seatRow(v, 'stan', '호시아'));
    shell.append(seats);

    // Vote / Stan turn / Result
    if (v.vote) {
      voteCard = buildVote(v);
      shell.append(voteCard.node);
    } else if (v.result) {
      const resBox = el('section', 'plate result-banner');
      const winner = v.result.split ? '무승부' : v.result.winners[0] === 'team' ? '우리 팀 승리!' : '호시아 승리';
      resBox.append(el('strong', '', `${winner} · 팟 ${num(v.result.pot)}`));
      if (v.result.desc) resBox.append(el('span', '', `채팅 팀 ${v.result.desc.team} vs 호시아 ${v.result.desc.stan}`));
      shell.append(resBox);
      if (v.holes?.stan) {
        const stanBox = el('section', 'hole-box');
        const stanLbl = el('div', 'section-label');
        stanLbl.append(el('span', '', '호시아 카드'));
        const stanCards = el('div', 'hole-cards');
        for (const c of v.holes.stan) stanCards.append(card(c, '', cardCls(c)));
        stanBox.append(stanLbl, stanCards);
        shell.append(stanBox);
      }
    } else if (v.toAct === 'stan') {
      shell.append(el('div', 'plate status-banner', '호시아가 고민 중…'));
    } else if (v.last?.label) {
      shell.append(el('div', 'plate status-banner', v.last.label));
    }

    const fCard = buildFairnessCard(v, false);
    if (fCard) shell.append(fCard);
    shell.append(placard());
    app.append(shell);
  }

  // friend test mode: one POST to <link>vote; the vote bar updates through the same live feed as every other vote
  async function vote(action) {
    if (sending || ended) return;
    sending = true;
    const id = view?.voteId;
    try {
      const r = await fetch(`${base}vote`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, id }) });
      // an answer for a vote window that has since closed says nothing about the card on screen now
      if (view?.voteId === id) { if (r.ok) { picked = action; say(''); } else say(RETRY); }
    } catch { if (view?.voteId === id) say(RETRY); }
    sending = false;
    repaintVote();
  }

  function say(text) {
    notice = text;
    clearTimeout(noticeTimer);
    if (text) noticeTimer = setTimeout(() => { notice = ''; repaintVote(); }, 3000);
  }

  function sync() {
    const need = !!view?.vote?.endsAt && !ended;
    if (need && timer === null) timer = setInterval(() => { if (view?.vote) repaintVote(); }, 500);
    else if (!need && timer !== null) { clearInterval(timer); timer = null; }
  }
  function show(v) {
    if (v?.now) skew = v.now - Date.now();
    if (v?.vote?.endsAt && v.vote.endsAt !== voteEnd) {
      voteEnd = v.vote.endsAt;
      voteTotalMs = Math.max(1000, voteEnd - (Date.now() + skew));
    } else if (!v?.vote?.endsAt) {
      voteEnd = 0;
    }
    view = v;
    // the table color travels with the feed (set through the CSSOM: the page's CSP allows no inline styles in markup)
    for (const [k, c] of Object.entries(v?.feltVars || {})) document.documentElement.style.setProperty(k, c);
    if (v?.felt) document.body.dataset.felt = v.felt;
    draw();
    sync();
  }
  function finish(reason) {
    ended = reason;
    voteCard = null;
    if (timer !== null) { clearInterval(timer); timer = null; }
    drawEnded(reason);
  }

  let tries = 0;
  let es = null;
  function connect() {
    es = new EventSource(`${base}events`);
    es.addEventListener('state', (e) => { tries = 0; try { show(JSON.parse(e.data)); } catch {} });
    es.addEventListener('end', (e) => {
      let reason = 'over';
      try { reason = JSON.parse(e.data).reason || 'over'; } catch {}
      es.close();
      finish(reason);
    });
    es.onerror = () => {
      es.close();
      if (ended) return;
      // Keep trying with a capped backoff for as long as the link is alive (a full listener refuses with 503 and frees up later).
      // Only a link the server no longer knows (404/410) is lost for good. Tests shorten the delays with window.__retry*Ms.
      const wait = Math.min(window.__retryCapMs || 30000, (window.__retryUnitMs || 1000) * 2 ** Math.min(++tries, 10));
      setTimeout(async () => {
        if (ended) return;
        let dead = false;
        try {
          const r = await fetch(base, { cache: 'no-store' });
          if (r.status === 404 || r.status === 410) dead = true;
        } catch {}
        if (ended) return;
        if (dead) finish('lost'); else connect();
      }, wait);
    };
  }
  connect();
})();
