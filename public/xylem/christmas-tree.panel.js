// Xylem panel for the viewer-grown Christmas tree: settings, scene selection, moderation,
// local-only rehearsal (using the shared SVG view), Christmas Eve star cue, and confirmed reset.
import { createTreeView, TREE_CSS } from './christmas-tree.view.js';

const BASE = '/api/xylem/christmas-tree';
const PANEL_CSS = `
[data-tree-panel] {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.ct-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 12px;
}
.ct-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}
.ct-scenes {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  margin-top: 8px;
}
.ct-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  cursor: pointer;
}
.ct-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 8px;
  max-height: 360px;
  overflow-y: auto;
}
.ct-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid rgba(140, 160, 175, 0.25);
  border-radius: 10px;
  background: rgba(0, 0, 0, 0.14);
}
.ct-item-info {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1 1 200px;
}
.ct-item-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-weight: 700;
}
.ct-item-cap {
  font-size: 0.92em;
  opacity: 0.9;
  overflow-wrap: anywhere;
}
.ct-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.ct-actions .btn {
  min-height: 36px;
}
.ct-words {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}
.ct-word {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  font-size: 0.9em;
}
.ct-word button {
  background: none;
  border: 0;
  color: inherit;
  cursor: pointer;
  font-weight: 700;
  padding: 2px 4px;
}
.ct-rehearsal-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  align-items: flex-start;
  margin-top: 8px;
}
.ct-rehearsal-box {
  position: relative;
  width: 252px;
  height: 360px;
  border-radius: 12px;
  background: radial-gradient(circle at 50% 35%, #1f2b36, #10171e);
  border: 1px solid rgba(140, 160, 175, 0.3);
  overflow: hidden;
  flex: 0 0 auto;
}
.ct-rehearsal-box .tree-stage {
  transform: scale(0.6);
  transform-origin: 0 0;
}
.ct-rehearsal-controls {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1 1 200px;
}
.ct-rehearsal-controls .btn {
  min-height: 38px;
  justify-content: flex-start;
}
`;

const SAMPLE_ICONS = ['공', '종', '선물', '눈송이', '사탕', '리본'];
const CAPTION_LABEL = {
  none: '',
  pending: '승인 대기',
  approved: '승인됨',
  rejected: '거절됨',
};

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function btn(text, cls = 'btn sm', attrs = {}) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = text;
  for (const [k, v] of Object.entries(attrs)) b.setAttribute(k, String(v));
  return b;
}

export function mount(container, x) {
  const style = document.createElement('style');
  style.textContent = PANEL_CSS + '\n' + TREE_CSS;
  const root = el('div');
  root.setAttribute('data-tree-panel', '');
  container.append(style, root);

  let doc = null;
  let lastRevision = null;
  let lastStarReady = null;
  let loadSeq = 0;
  let busy = false;
  let closed = false;
  let confirmReset = false;
  let blockedDraft = '';

  // Local rehearsal state (never sends network requests)
  let rehearsalOrnaments = [
    { id: 'reh-0', slot: 2, icon: '공' },
    { id: 'reh-1', slot: 9, icon: '종' },
    { id: 'reh-2', slot: 20, icon: '선물' },
  ];
  let rehearsalStar = false;
  let rehearsalSeq = 3;
  let rehearsalView = null;

  async function load() {
    const seq = ++loadSeq;
    try {
      const res = await fetch(BASE, { cache: 'no-store' });
      const data = await res.json();
      if (closed || seq !== loadSeq) return;
      if (!res.ok || data.ok === false) {
        x.toast(data.error || '크리스마스 트리 상태를 불러오지 못했어요', true);
        return;
      }
      doc = data;
      lastRevision = data.revision;
      lastStarReady = data.starReady;
      render();
    } catch {
      if (!closed && seq === loadSeq) x.toast('크리스마스 트리 상태를 불러오지 못했어요', true);
    }
  }

  async function mutate(rel, body, okMsg) {
    if (busy) return;
    busy = true;
    try {
      const res = await x.post(BASE + rel, body);
      if (res.ok) {
        if (okMsg) x.toast(okMsg);
        await load();
      }
    } finally {
      busy = false;
    }
  }

  function syncRehearsal() {
    if (!rehearsalView) return;
    rehearsalView.setState({ visible: true, star: rehearsalStar, ornaments: rehearsalOrnaments });
  }

  function buildStatusCard(d) {
    const card = el('section', 'card');
    const head = el('div', 'ct-row');
    head.append(el('b', '', '🎄 크리스마스 트리'));
    const pill = el('span', 'pill ' + (d.visible ? 'ok' : ''), d.visible ? '오버레이 표시 중' : '숨김');
    const livePill = el('span', 'pill ' + (d.live ? 'ok' : ''), d.live ? '방송 중' : '방송 꺼짐');
    const countPill = el('span', 'pill', `${d.ornaments.length} / ${d.capacity}`);
    head.append(pill, livePill, countPill);
    if (d.season) head.append(el('span', 'muted small', `시즌 ${d.season}`));
    card.append(head);

    const toggles = el('div', 'ct-row');
    toggles.style.marginTop = '10px';
    const mkToggle = (label, checked, onChange) => {
      const lab = el('label', 'ct-check');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!checked;
      cb.onchange = () => onChange(cb.checked);
      lab.append(cb, document.createTextNode(' ' + label));
      return lab;
    };
    toggles.append(
      mkToggle('트리 켜기', d.enabled, (v) => mutate('/settings', { enabled: v })),
      mkToggle('참여 받기', d.accepting, (v) => mutate('/settings', { accepting: v })),
    );
    card.append(toggles);

    const help = el('div', 'hint', '채팅 명령어: !장식 <공|종|선물|눈송이|사탕|리본> [한 줄] · 12월 (KST) OBS 방송 중이고 참여가 열려 있을 때만 접수돼요.');
    help.style.marginTop = '8px';
    card.append(help);
    return card;
  }

  function buildScenesCard(d) {
    const card = el('section', 'card');
    const head = el('div', 'ct-row');
    head.append(el('b', '', '표시할 OBS 장면'));
    head.append(el('span', 'muted small', d.scene ? `현재 장면: ${d.scene}` : '현재 장면 없음'));
    card.append(head);

    const names = [...new Set([...(d.scenes || []), ...(d.sceneNames || [])])];
    const box = el('div', 'ct-scenes');
    if (!names.length) {
      box.append(el('span', 'muted small', '연결된 OBS 장면이 없어요.'));
    } else {
      const selected = new Set(d.sceneNames || []);
      for (const name of names) {
        const lab = el('label', 'ct-check');
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = selected.has(name);
        cb.onchange = () => {
          const next = new Set(d.sceneNames || []);
          if (cb.checked) next.add(name);
          else next.delete(name);
          mutate('/settings', { sceneNames: [...next] });
        };
        lab.append(cb, document.createTextNode(' ' + name));
        box.append(lab);
      }
    }
    card.append(box);
    return card;
  }

  function buildPendingCard(d) {
    const pending = (d.ornaments || []).filter((o) => o.captionState === 'pending');
    const card = el('section', 'card');
    const head = el('div', 'ct-row');
    head.append(el('b', '', '승인 대기 중인 한 줄'), el('span', 'pill', String(pending.length)));
    card.append(head);

    const list = el('div', 'ct-list');
    if (!pending.length) {
      list.append(el('div', 'muted small', '대기 중인 한 줄이 없어요.'));
    } else {
      for (const o of pending) {
        const row = el('div', 'ct-item');
        const info = el('div', 'ct-item-info');
        const title = el('div', 'ct-item-title');
        title.append(el('span', 'pill', o.icon), el('span', '', o.nick));
        const cap = el('div', 'ct-item-cap', o.caption);
        info.append(title, cap);

        const acts = el('div', 'ct-actions');
        const approveBtn = btn('승인', 'btn sm accent', { 'data-mod': 'approve', 'data-id': o.id });
        approveBtn.onclick = () => mutate('/moderate', { id: o.id, action: 'approve' }, '한 줄을 승인했어요');
        const rejectBtn = btn('거절', 'btn sm ghost', { 'data-mod': 'reject', 'data-id': o.id });
        rejectBtn.onclick = () => mutate('/moderate', { id: o.id, action: 'reject' }, '한 줄을 거절했어요');
        acts.append(approveBtn, rejectBtn);
        row.append(info, acts);
        list.append(row);
      }
    }
    card.append(list);
    return card;
  }

  function buildOrnamentsCard(d) {
    const card = el('section', 'card');
    const head = el('div', 'ct-row');
    head.append(el('b', '', '달린 장식 관리'), el('span', 'muted small', `총 ${d.ornaments.length}개`));
    card.append(head);

    const list = el('div', 'ct-list');
    if (!d.ornaments.length) {
      list.append(el('div', 'muted small', '아직 달린 장식이 없어요.'));
    } else {
      for (const o of d.ornaments) {
        const row = el('div', 'ct-item');
        const info = el('div', 'ct-item-info');
        const title = el('div', 'ct-item-title');
        title.append(
          el('span', 'muted small', `#${o.slot + 1}`),
          el('span', 'pill', o.icon),
          el('span', '', o.nick),
        );
        if (o.hidden) title.append(el('span', 'pill warn', '숨김'));
        if (o.captionState && o.captionState !== 'none') {
          title.append(el('span', 'pill', CAPTION_LABEL[o.captionState] || o.captionState));
        }
        info.append(title);
        if (o.caption) info.append(el('div', 'ct-item-cap', o.caption));

        const acts = el('div', 'ct-actions');
        if (o.captionState === 'approved' && !o.hidden) {
          const showCapBtn = btn('한 줄 띄우기', 'btn sm accent', { 'data-caption': o.id });
          showCapBtn.onclick = () => mutate('/caption', { id: o.id }, '한 줄을 띄웠어요');
          acts.append(showCapBtn);
        }
        const visAct = o.hidden ? 'show' : 'hide';
        const visBtn = btn(o.hidden ? '보이기' : '숨기기', 'btn sm ghost', { 'data-mod': visAct, 'data-id': o.id });
        visBtn.onclick = () => mutate('/moderate', { id: o.id, action: visAct });

        const rmBtn = btn('삭제', 'btn sm ghost', { 'data-mod': 'remove', 'data-id': o.id });
        rmBtn.onclick = () => mutate('/moderate', { id: o.id, action: 'remove' }, '장식을 삭제했어요');

        const blkBtn = btn('차단', 'btn sm ghost danger', { 'data-mod': 'block', 'data-id': o.id });
        blkBtn.onclick = () => mutate('/moderate', { id: o.id, action: 'block' }, '시청자를 차단했어요');

        acts.append(visBtn, rmBtn, blkBtn);
        row.append(info, acts);
        list.append(row);
      }
    }
    card.append(list);
    return card;
  }

  function buildBlockedCard(d) {
    const card = el('section', 'card');
    card.append(el('b', '', '금지어 관리'));

    const form = el('div', 'ct-row');
    form.style.marginTop = '8px';
    const input = document.createElement('input');
    input.className = 'in';
    input.type = 'text';
    input.placeholder = '금지어 입력';
    input.setAttribute('data-blocked-input', '');
    input.value = blockedDraft;
    input.oninput = () => { blockedDraft = input.value; };
    const addBtn = btn('추가', 'btn sm');
    addBtn.onclick = async () => {
      const w = input.value.trim();
      if (!w) return;
      const next = [...new Set([...(d.blockedWords || []), w])];
      blockedDraft = '';
      input.value = '';
      await mutate('/settings', { blockedWords: next }, '금지어를 추가했어요');
    };
    form.append(input, addBtn);
    card.append(form);

    const words = el('div', 'ct-words');
    for (const w of d.blockedWords || []) {
      const chip = el('span', 'ct-word');
      chip.append(el('span', '', w));
      const del = btn('×', '', { 'aria-label': `${w} 삭제` });
      del.onclick = () => {
        const next = (d.blockedWords || []).filter((x) => x !== w);
        mutate('/settings', { blockedWords: next }, '금지어를 삭제했어요');
      };
      chip.append(del);
      words.append(chip);
    }
    card.append(words);
    return card;
  }

  function buildRehearsalCard() {
    const card = el('section', 'card');
    card.append(el('b', '', '미리보기 · 리허설'), el('span', 'muted small', ' (로컬 전용 · 서버 요청 없음)'));

    const wrap = el('div', 'ct-rehearsal-wrap');
    const box = el('div', 'ct-rehearsal-box');
    box.setAttribute('data-tree-rehearsal', '');
    rehearsalView?.destroy();
    rehearsalView = createTreeView(box);
    syncRehearsal();

    const controls = el('div', 'ct-rehearsal-controls');
    const addBtn = btn('샘플 장식 추가', 'btn sm', { 'data-rehearsal': 'add' });
    addBtn.onclick = () => {
      const slot = rehearsalSeq % 120;
      const icon = SAMPLE_ICONS[rehearsalSeq % SAMPLE_ICONS.length];
      const id = `reh-${rehearsalSeq++}`;
      rehearsalOrnaments = [...rehearsalOrnaments, { id, slot, icon }];
      syncRehearsal();
      rehearsalView.showArrival({ id, nick: '미리보기 시청자' });
    };

    const capBtn = btn('한 줄 리허설', 'btn sm', { 'data-rehearsal': 'caption' });
    capBtn.onclick = () => {
      const last = rehearsalOrnaments[rehearsalOrnaments.length - 1];
      rehearsalView.showCaption({ id: last?.id || 'reh-0', nick: '별빛', text: '따뜻한 연말 보내세요!' });
    };

    const twkBtn = btn('반짝임 리허설', 'btn sm', { 'data-rehearsal': 'twinkle' });
    twkBtn.onclick = () => rehearsalView.triggerTwinkle();

    const starBtn = btn('별 올리기 리허설', 'btn sm', { 'data-rehearsal': 'star' });
    starBtn.onclick = () => {
      rehearsalStar = true;
      rehearsalView.triggerStar();
    };

    const rstBtn = btn('리허설 초기화', 'btn sm ghost', { 'data-rehearsal': 'reset' });
    rstBtn.onclick = () => {
      rehearsalOrnaments = [
        { id: 'reh-0', slot: 2, icon: '공' },
        { id: 'reh-1', slot: 9, icon: '종' },
        { id: 'reh-2', slot: 20, icon: '선물' },
      ];
      rehearsalStar = false;
      rehearsalSeq = 3;
      syncRehearsal();
    };

    controls.append(addBtn, capBtn, twkBtn, starBtn, rstBtn);
    wrap.append(box, controls);
    card.append(wrap);
    return card;
  }

  function buildFinaleCard(d) {
    const card = el('section', 'card');
    card.append(el('b', '', '크리스마스 이브 피날레 · 초기화'));

    const row = el('div', 'ct-row');
    row.style.marginTop = '10px';
    const canStar = !!d.starReady;
    const starBtn = btn(d.star ? '⭐ 별 올리기 완료' : '⭐ 별 올리기', 'btn sm accent', { 'data-tree-star': '' });
    starBtn.disabled = !canStar;
    starBtn.onclick = () => mutate('/star', {}, '트리에 별을 올렸어요');
    row.append(starBtn);

    if (!confirmReset) {
      const resetBtn = btn('트리 초기화', 'btn sm ghost danger', { 'data-tree-reset': '' });
      resetBtn.onclick = () => { confirmReset = true; render(); };
      row.append(resetBtn);
    } else {
      row.append(el('span', 'small', '정말 초기화할까요?'));
      const okBtn = btn('초기화 확인', 'btn sm danger', { 'data-tree-reset-confirm': '' });
      okBtn.onclick = () => { confirmReset = false; mutate('/reset', { confirm: true }, '트리를 초기화했어요'); };
      const cancelBtn = btn('취소', 'btn sm ghost');
      cancelBtn.onclick = () => { confirmReset = false; render(); };
      row.append(okBtn, cancelBtn);
    }
    card.append(row);

    const hintMsg = d.star
      ? '이번 시즌 별이 이미 올라갔어요.'
      : d.starReady
        ? '지금 별을 올릴 수 있어요.'
        : !d.live || !d.visible
          ? '12월 24일 (KST) OBS 방송 중이고 트리가 보일 때 별을 올릴 수 있어요.'
          : '12월 24일 (KST) 피날레에만 별을 올릴 수 있어요.';
    const hint = el('div', 'hint', hintMsg);
    hint.style.marginTop = '8px';
    card.append(hint);
    return card;
  }

  function render() {
    if (closed || !doc) return;
    const active = root.contains(document.activeElement) ? document.activeElement : null;
    const wasBlockedInput = active?.matches?.('[data-blocked-input]');
    const selStart = wasBlockedInput ? active.selectionStart : null;
    const selEnd = wasBlockedInput ? active.selectionEnd : null;

    root.textContent = '';
    root.append(
      buildStatusCard(doc),
      buildScenesCard(doc),
      buildPendingCard(doc),
      buildOrnamentsCard(doc),
      buildBlockedCard(doc),
      buildRehearsalCard(),
      buildFinaleCard(doc),
    );

    if (wasBlockedInput) {
      const nextInput = root.querySelector('[data-blocked-input]');
      if (nextInput) {
        nextInput.focus();
        if (selStart != null && selEnd != null) nextInput.setSelectionRange(selStart, selEnd);
      }
    }
  }

  const off = x.onState((s) => {
    const ct = s?.christmasTree;
    if (!doc || !ct) return;
    if (ct.revision !== lastRevision || ct.starReady !== lastStarReady) load();
  });

  load();

  return () => {
    closed = true;
    off();
    rehearsalView?.destroy();
    rehearsalView = null;
  };
}
