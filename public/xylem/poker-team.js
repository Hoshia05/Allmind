// 포커 team page: what chat sees on a phone — chat's own two cards, the board, the pot, the vote. Read-only: chat votes in the stream chat.
// Served by the public listener (one random link per session). The server sends this audience's view only; everything is drawn with
// textContent, never as markup.
(() => {
  const base = document.body.dataset.base || './';
  const app = document.getElementById('app');
  const SUIT = { c: '♣', d: '♦', h: '♥', s: '♠' };
  const LABEL = { check: '체크', call: '콜', raise: '레이즈', raise2x: '레이즈 2배', raisepot: '레이즈 팟', fold: '폴드', allin: '올인' };
  const STREET = { preflop: '프리플랍', flop: '플랍', turn: '턴', river: '리버' };
  const num = (n) => Number(n || 0).toLocaleString('en-US');
  let view = null;
  let skew = 0;
  let timer = null;
  let ended = null; // set once the server says the session is over: nothing reconnects after that

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const card = (c) => {
    if (!c) return el('span', 'card back');
    const n = el('span', `card${c[1] === 'd' || c[1] === 'h' ? ' red' : ''}`, (c[0] === 'T' ? '10' : c[0]) + (SUIT[c[1]] || ''));
    return n;
  };
  const cards = (list, slots) => {
    const row = el('div', 'cards');
    for (let i = 0; i < Math.max(slots || 0, list.length); i++) row.append(list[i] ? card(list[i]) : el('span', 'card empty'));
    return row;
  };
  const seat = (v, side, name) => {
    const s = el('div', `seat${v.toAct === side ? ' turn' : ''}`);
    s.append(el('span', 'who', name + (v.button === side && v.hasHand ? ' (딜러)' : '')));
    s.append(el('span', 'chips', num(v.stacks?.[side]) + (v.bets?.[side] ? `  · 베팅 ${num(v.bets[side])}` : '') + (v.rebuys?.[side] ? `  · 리바이 ${v.rebuys[side]}` : '')));
    return s;
  };

  function draw() {
    const v = view;
    app.replaceChildren();
    if (!v || v.phase === 'idle') { app.append(el('p', 'muted', '지금은 포커를 안 하고 있어요.')); return; }
    const head = el('div', 'head');
    head.append(el('b', '', '🃏 채팅 팀 vs 호시아'));
    head.append(el('span', 'muted', v.handNo ? `${v.handNo}${v.hands ? ` / ${v.hands}` : ''}번째 판 · ${STREET[v.street] || ''}` : ''));
    app.append(head);
    if (v.session?.over) app.append(el('p', 'result', v.session.reason === 'error' ? '오류로 끝났어요' : `끝! ${v.session.winner === 'team' ? '채팅 팀 승리' : v.session.winner === 'stan' ? '호시아 승리' : '무승부'}`));

    app.append(el('div', 'label', '우리 팀 카드'));
    app.append(v.me ? cards(v.me.map((c) => c), 2) : cards([], 2));
    app.append(el('div', 'label', `보드 · 팟 ${num(v.pot)}`));
    app.append(cards(v.board || [], 5));
    app.append(seat(v, 'team', '채팅 팀'));
    app.append(seat(v, 'stan', '호시아'));

    if (v.vote) {
      const box = el('div', 'vote');
      const left = Math.max(0, Math.ceil(((v.vote.endsAt || 0) - (Date.now() + skew)) / 1000));
      box.append(el('div', 'vtitle', `채팅 투표 중 · ${v.vote.endsAt ? `${left}초` : ''} · ${v.vote.total || 0}명`));
      const max = Math.max(1, ...Object.values(v.vote.counts || {}));
      for (const o of v.vote.options || []) {
        const n = v.vote.counts?.[o] || 0;
        const row = el('div', 'vrow');
        row.append(el('span', 'vname', `!${LABEL[o] || o}`));
        const bar = el('span', 'bar');
        const fill = el('i');
        fill.style.width = `${Math.round((n / max) * 100)}%`;
        bar.append(fill);
        row.append(bar, el('span', 'vn', String(n)));
        box.append(row);
      }
      app.append(box);
      app.append(el('p', 'hint', '채팅창에 위 명령어를 쳐서 투표해요.'));
    } else if (v.toAct === 'stan') app.append(el('p', 'hint', '호시아가 고민 중…'));
    if (v.result) {
      const winner = v.result.split ? '무승부' : v.result.winners[0] === 'team' ? '우리 팀 승리!' : '호시아 승리';
      app.append(el('p', 'result', `${winner} · 팟 ${num(v.result.pot)}${v.result.desc ? ` (${v.result.desc.team} vs ${v.result.desc.stan})` : ''}`));
      if (v.holes?.stan) { app.append(el('div', 'label', '호시아 카드')); app.append(cards(v.holes.stan, 2)); }
    } else if (v.last?.label) app.append(el('p', 'last', v.last.label));
  }

  // the countdown ticks only while a vote is open
  function sync() {
    const need = !!view?.vote?.endsAt;
    if (need && timer === null) timer = setInterval(() => { if (view?.vote) draw(); }, 500);
    else if (!need && timer !== null) { clearInterval(timer); timer = null; }
  }
  function show(v) {
    if (v?.now) skew = v.now - Date.now();
    view = v;
    draw();
    sync();
  }
  function finish(reason) {
    ended = reason;
    if (timer !== null) { clearInterval(timer); timer = null; }
    const note = el('p', 'result', reason === 'closed' ? '팀 페이지가 닫혔어요' : '세션이 끝났어요');
    app.append(note);
  }

  // one live feed (SSE). If it drops, reconnect with a growing delay and give up after a few tries.
  let tries = 0;
  let es = null;
  function connect() {
    es = new EventSource(`${base}events`);
    es.addEventListener('state', (e) => { tries = 0; try { show(JSON.parse(e.data)); } catch {} });
    es.addEventListener('end', (e) => {
      let reason = 'over';
      try { reason = JSON.parse(e.data).reason || 'over'; } catch {}
      es.close();
      if (view) { draw(); sync(); }
      finish(reason);
    });
    es.onerror = () => {
      es.close();
      if (ended) return;
      if (++tries > 6) { finish('lost'); return; }
      setTimeout(() => { if (!ended) connect(); }, Math.min(30000, 1000 * 2 ** tries));
    };
  }
  connect();
})();
