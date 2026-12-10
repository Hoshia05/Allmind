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
  const RETRY = '잠시 후 다시 눌러 주세요';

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
    center.append(cardBox);
    shell.append(center);
    app.append(shell);
  }

  // The vote card is built once per vote and then only updated in place (timer ring, counts, bars, the chosen button, the notice), so a button that
  // is being pressed is never replaced while the finger is down. A full redraw happens only when something else on the table changes.
  let voteCard = null;
  const tableSig = (v) => {
    const { now, vote, ...rest } = v;
    return JSON.stringify([rest, vote && [vote.endsAt, vote.options]]);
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
      // Only a link the server no longer knows (the page itself answers 404) is lost for good. Tests shorten the delays with window.__retry*Ms.
      const wait = Math.min(window.__retryCapMs || 30000, (window.__retryUnitMs || 1000) * 2 ** Math.min(++tries, 10));
      setTimeout(async () => {
        if (ended) return;
        let dead = false;
        try { dead = (await fetch(base, { cache: 'no-store' })).status === 404; } catch {}
        if (ended) return;
        if (dead) finish('lost'); else connect();
      }, wait);
    };
  }
  connect();
})();
