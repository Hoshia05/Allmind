// Xylem Jurumarble (주루마블판) control panel for iPad/Fold/desktop.
// All text is in Korean. Talks only to /api/jurumarble/* endpoints.

const CSS = `
  .jm-panel {
    container-type: inline-size; display: flex; flex-direction: column; gap: 14px;
    font-family: 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', sans-serif;
    color: #f1f5f9; word-break: keep-all;
  }
  .jm-sec {
    background: rgba(15, 23, 42, 0.82); border: 1px solid rgba(255,255,255,0.14);
    border-radius: 14px; padding: 14px; display: flex; flex-direction: column; gap: 10px;
  }
  .jm-sec h3 { margin: 0; font-size: 16px; font-weight: 800; color: #fde047; display: flex; justify-content: space-between; align-items: center; }
  .jm-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .jm-grid { display: grid; grid-template-columns: 1fr; gap: 12px; }
  @container (min-width: 720px) { .jm-grid { grid-template-columns: 1fr 1fr; } }
  .jm-btn {
    padding: 9px 14px; border-radius: 9px; border: 1px solid rgba(255,255,255,0.2);
    background: #334155; color: #fff; font-weight: 800; cursor: pointer; font-size: 14px;
  }
  .jm-btn.primary { background: #2563eb; border-color: #60a5fa; }
  .jm-btn.good { background: #15803d; border-color: #4ade80; }
  .jm-btn.warn { background: #b45309; border-color: #fbbf24; }
  .jm-btn.danger { background: #b91c1c; border-color: #f87171; }
  .jm-btn:disabled { opacity: 0.45; cursor: default; }
  .jm-in, .jm-sel, .jm-ta {
    background: #0f172a; color: #f8fafc; border: 1px solid rgba(255,255,255,0.22);
    border-radius: 8px; padding: 7px 10px; font-size: 14px; font-family: inherit;
  }
  .jm-ta { width: 100%; min-height: 90px; box-sizing: border-box; font-family: monospace; font-size: 12px; }
  .jm-note { font-size: 13px; color: #cbd5e1; line-height: 1.45; }
  .jm-warn { font-size: 13px; color: #fecaca; background: rgba(185,28,28,0.25); border: 1px solid #f87171; padding: 8px 10px; border-radius: 8px; }
  .jm-list { display: flex; flex-direction: column; gap: 6px; max-height: 200px; overflow-y: auto; }
  .jm-item { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 7px 10px; border-radius: 8px; background: rgba(30,41,59,0.85); font-size: 13px; }
`;

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function apiPost(path, body = {}) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.error || '요청에 실패했어요');
  return data;
}

export function mount(el) {
  const style = document.createElement('style');
  style.textContent = CSS;
  const root = document.createElement('div');
  root.className = 'jm-panel';
  el.innerHTML = '';
  el.append(style, root);

  let view = null;
  let es = null;
  let pendingRender = false;
  let pendingForce = false;
  let pointerDown = false;
  let spaceHeld = false;
  let rendering = false;
  let flushTimer = null;
  // Unsaved edits by control key. They survive every re-render and are dropped
  // only once the request that saves them succeeds.
  const drafts = new Map();

  const BASIC_KEYS = new Set(['jmMode', 'jmFx', 'jmVoteSec', 'jmEndCond', 'jmEndVal']);
  const DON_KEYS = new Set(['jmDonEn', 'jmGuestOk', 'jmDonCap']);
  const isPlayerKey = (k) => k.startsWith('pname:') || k.startsWith('pcolor:');
  const isDonKey = (k) => DON_KEYS.has(k) || k.startsWith('eff');

  function draftKey(node) {
    if (node.id) return node.id;
    const d = node.dataset || {};
    if (d.pname !== undefined) return `pname:${d.pid}`;
    if (d.pcolor !== undefined) return `pcolor:${d.pid}`;
    if (d.effEn !== undefined) return `effEn:${d.effEn}`;
    if (d.effMin !== undefined) return `effMin:${d.effMin}`;
    if (d.effCd !== undefined) return `effCd:${d.effCd}`;
    return null;
  }

  function focusKey(node) {
    const d = node.dataset || {};
    if (node.tagName !== 'BUTTON') return draftKey(node);
    if (node.id) return node.id;
    if (d.act !== undefined) return `act:${d.act}`;
    if (d.closeVote !== undefined) return `vote:${d.closeVote}`;
    if (d.delPen !== undefined) return `pen:${d.delPen}`;
    return null;
  }

  const isControl = (node) => !!(node && ['INPUT', 'TEXTAREA', 'SELECT'].includes(node.tagName));

  function recordDraft(node) {
    if (!isControl(node) || !root.contains(node)) return;
    const key = draftKey(node);
    if (!key) return;
    drafts.set(key, node.type === 'checkbox' ? { checked: !!node.checked } : { value: node.value });
  }

  function applyDrafts() {
    const present = new Set();
    for (const node of root.querySelectorAll('input, textarea, select')) {
      const key = draftKey(node);
      const draft = drafts.get(key);
      present.add(key);
      if (!draft) continue;
      if ('checked' in draft) node.checked = draft.checked;
      else node.value = draft.value;
    }
    // A player removed elsewhere must not hand its draft to a later player with the same id.
    for (const key of drafts.keys()) if (isPlayerKey(key) && !present.has(key)) drafts.delete(key);
  }

  function pickDrafts(match) {
    return [...drafts].filter(([key]) => match(key));
  }

  // Controls where replacing the node would break typing, IME composition or an open picker.
  const isEditing = () => {
    const node = document.activeElement;
    return isControl(node) && root.contains(node) && node.type !== 'checkbox';
  };

  function clearFlushTimer() {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  }

  // Replacing the DOM mid-press would swallow the click, so presses always defer.
  const canRender = (force) => !pointerDown && !spaceHeld && (force || !isEditing());

  function scheduleRender(force = false) {
    if (!canRender(force)) {
      pendingRender = true;
      pendingForce ||= force;
      return;
    }
    render();
  }

  function queueFlush() {
    clearFlushTimer();
    flushTimer = setTimeout(() => {
      flushTimer = null;
      if (pendingRender && canRender(pendingForce)) render();
    }, 0);
  }

  const onInput = (ev) => recordDraft(ev.target);
  const onFocusOut = () => {
    if (rendering) return;
    spaceHeld = false;
    if (pendingRender) queueFlush();
  };
  const onKeyDown = (ev) => {
    const t = ev.target;
    if (ev.key === ' ' && (t?.tagName === 'BUTTON' || t?.type === 'checkbox')) {
      spaceHeld = true;
      clearFlushTimer();
    }
  };
  const onKeyUp = (ev) => {
    if (ev.key !== ' ' || !spaceHeld) return;
    spaceHeld = false;
    if (pendingRender) queueFlush();
  };
  const onPointerDown = () => {
    pointerDown = true;
    clearFlushTimer();
  };
  const onPointerUp = () => {
    pointerDown = false;
    if (pendingRender) queueFlush();
  };
  const listeners = [
    ['input', onInput], ['change', onInput], ['focusout', onFocusOut],
    ['keydown', onKeyDown], ['keyup', onKeyUp],
    ['pointerdown', onPointerDown], ['pointerup', onPointerUp], ['pointercancel', onPointerUp],
  ];
  for (const [type, fn] of listeners) root.addEventListener(type, fn);
  const win = typeof window !== 'undefined' && window.addEventListener ? window : null;
  if (win) {
    win.addEventListener('pointerup', onPointerUp);
    win.addEventListener('pointercancel', onPointerUp);
  }

  // `saves` lists the drafts this request persists; a field edited again in flight is kept.
  async function act(path, body, saves = []) {
    try {
      const data = await apiPost(path, body);
      for (const [key, draft] of saves) if (drafts.get(key) === draft) drafts.delete(key);
      if (data.jurumarble) { view = data.jurumarble; scheduleRender(true); }
    } catch (e) {
      alert(e.message);
    }
  }

  function render() {
    clearFlushTimer();
    pendingRender = false;
    pendingForce = false;
    if (!view) { root.innerHTML = '<div class="jm-sec">불러오는 중...</div>'; return; }
    const ov = view.overlay || {};
    const st = view.settings || {};
    const de = st.donationEffects || {};
    const curPlayer = ov.players?.[ov.turnIndex];
    const phase = ov.phase || 'idle';
    const isRunning = phase !== 'idle' && phase !== 'ended';

    const focused = document.activeElement && root.contains(document.activeElement) ? document.activeElement : null;
    const refocus = focused && focusKey(focused);
    const selection = focused && typeof focused.selectionStart === 'number'
      ? [focused.selectionStart, focused.selectionEnd] : null;

    rendering = true;
    root.innerHTML = `
      <div class="jm-sec">
        <h3>
          <span>주루마블판 제어</span>
          <span class="jm-note">오버레이 연결 ${view.overlays || 0}개 · 상태: ${esc(phase)}</span>
        </h3>
        <div class="jm-row">
          <button class="jm-btn good" data-act="start">${isRunning ? '새 게임 시작' : '게임 시작'}</button>
          <button class="jm-btn primary" data-act="roll" ${phase === 'rolling' ? '' : 'disabled'}>주사위 굴리기${curPlayer ? ` (${esc(curPlayer.name)})` : ''}</button>
          <button class="jm-btn" data-act="confirm" ${phase === 'tile_result' ? '' : 'disabled'}>확인 / 다음 턴</button>
          <button class="jm-btn warn" data-act="undo" ${view.canUndo && phase !== 'ended' ? '' : 'disabled'}>되돌리기</button>
          <button class="jm-btn" data-act="veto" ${phase === 'vote_penalty' || ov.currentTile?.type === 'penalty' ? '' : 'disabled'}>다른 벌칙</button>
          <button class="jm-btn" data-act="pass" ${isRunning && curPlayer?.passes > 0 ? '' : 'disabled'}>면제권 사용</button>
          <button class="jm-btn" data-act="${phase === 'paused' ? 'resume' : 'pause'}" ${isRunning ? '' : 'disabled'}>${phase === 'paused' ? '게임 재개' : '일시정지'}</button>
          <button class="jm-btn danger" data-act="end" ${isRunning ? '' : 'disabled'}>게임 종료</button>
        </div>
        ${ov.vote ? `<div class="jm-row">
          <span class="jm-note">진행 중 투표: ${esc(ov.vote.prompt)}</span>
          ${ov.vote.options.map((o) => `<button class="jm-btn" data-close-vote="${o.num}">!${o.num} ${esc(o.label)} 확정</button>`).join('')}
        </div>` : ''}
      </div>

      <div class="jm-grid">
        <div class="jm-sec">
          <h3>기본 설정 & 효과</h3>
          <div class="jm-row">
            <label>모드
              <select class="jm-sel" id="jmMode">
                <option value="mixed" ${st.mode === 'mixed' ? 'selected' : ''}>혼합 (기본)</option>
                <option value="sober" ${st.mode === 'sober' ? 'selected' : ''}>무알콜</option>
                <option value="custom" ${st.mode === 'custom' ? 'selected' : ''}>커스텀</option>
              </select>
            </label>
            <label>효과
              <select class="jm-sel" id="jmFx">
                <option value="off" ${st.fx === 'off' ? 'selected' : ''}>끔</option>
                <option value="normal" ${st.fx === 'normal' ? 'selected' : ''}>보통</option>
                <option value="fancy" ${st.fx === 'fancy' ? 'selected' : ''}>화려</option>
              </select>
            </label>
            <label>투표(초) <input class="jm-in" id="jmVoteSec" type="number" min="5" max="120" value="${st.voteSec || 20}" style="width:70px"></label>
          </div>
          <div class="jm-row">
            <label>종료
              <select class="jm-sel" id="jmEndCond">
                <option value="manual" ${st.endCondition === 'manual' ? 'selected' : ''}>수동 종료</option>
                <option value="laps" ${st.endCondition === 'laps' ? 'selected' : ''}>N바퀴 완주</option>
                <option value="rounds" ${st.endCondition === 'rounds' ? 'selected' : ''}>N라운드 완료</option>
              </select>
            </label>
            <label>횟수 <input class="jm-in" id="jmEndVal" type="number" min="1" max="20" value="${st.endValue || 3}" style="width:65px"></label>
            <button class="jm-btn primary" id="jmSaveBasic">설정 저장</button>
          </div>
          <div class="jm-note">참가자 (2~6명)</div>
          <div class="jm-list" id="jmPlayers">
            ${(st.players || []).map((p, i) => `<div class="jm-item">
              <span>${i + 1}</span>
              <input class="jm-in" data-pname="${i}" data-pid="${esc(p.id || `p${i + 1}`)}" value="${esc(p.name)}" style="flex:1">
              <input class="jm-in" data-pcolor="${i}" data-pid="${esc(p.id || `p${i + 1}`)}" type="color" value="${esc(p.color)}" style="width:44px;padding:2px">
            </div>`).join('')}
          </div>
          <div class="jm-row">
            <button class="jm-btn" id="jmAddPlayer">참가자 추가</button>
            <button class="jm-btn" id="jmRemPlayer">마지막 제거</button>
          </div>
        </div>

        <div class="jm-sec">
          <h3>후원 효과 (기본 꺼짐)</h3>
          <div class="jm-warn">주의: Xylem 게임 중 유일하게 후원과 연동되는 기능이에요. 안전을 위해 기본 꺼짐이며, 룰렛 금액과 일치하는 후원은 보드 효과를 발동하지 않아요.</div>
          <div class="jm-row">
            <label><input type="checkbox" id="jmDonEn" ${de.enabled ? 'checked' : ''}> 후원 효과 켜기</label>
            <label><input type="checkbox" id="jmGuestOk" ${de.allowGuestTarget ? 'checked' : ''}> 게스트 지목 허용 (끄면 호시아 전용)</label>
          </div>
          <div class="jm-row">
            <label>게임당 최대 <input class="jm-in" id="jmDonCap" type="number" min="1" max="50" value="${de.maxPerGame || 5}" style="width:65px"></label>
            <button class="jm-btn ${de.paused ? 'good' : 'warn'}" data-act="don-pause">${de.paused ? '후원 효과 재개' : '후원 효과 일시정지'}</button>
            <button class="jm-btn primary" id="jmSaveDon">후원 설정 저장</button>
          </div>
          <div class="jm-list">
            ${[
              ['reroll', '다시 굴리기', de.effects?.reroll || {}],
              ['oneshot', st.mode === 'sober' ? '미션 지정' : '원샷 지정', de.effects?.oneshot || {}],
              ['chance', '찬스 카드', de.effects?.chance || {}],
            ].map(([key, label, cfg]) => `<div class="jm-item">
              <label style="min-width:110px"><input type="checkbox" data-eff-en="${key}" ${cfg.enabled ? 'checked' : ''}> ${label}</label>
              <label>최소 <input class="jm-in" type="number" min="100" step="100" data-eff-min="${key}" value="${cfg.minAmount || 3000}" style="width:92px"></label>
              <label>쿨(초) <input class="jm-in" type="number" min="10" max="3600" data-eff-cd="${key}" value="${cfg.cooldownSec || 60}" style="width:68px"></label>
            </div>`).join('')}
          </div>
          <div class="jm-note">발동됨: ${view.donationStats?.used || 0}회 / 대기 중: ${view.donationStats?.pending || 0}건 / 쿨타임 스킵: ${view.donationStats?.skippedCooldown || 0} / 상한 스킵: ${view.donationStats?.skippedCap || 0} / 룰렛 제외: ${view.donationStats?.skippedRoulette || 0}</div>
        </div>
      </div>

      <div class="jm-grid">
        <div class="jm-sec">
          <h3>!벌칙 대기열 (${view.penaltyQueue?.length || 0}개)</h3>
          <div class="jm-list">
            ${(view.penaltyQueue || []).length ? view.penaltyQueue.map((q) => `<div class="jm-item">
              <span><b>${esc(q.nick)}</b>: ${esc(q.text)}</span>
              <button class="jm-btn danger" data-del-pen="${esc(q.id)}">삭제</button>
            </div>`).join('') : '<div class="jm-note">대기 중인 벌칙이 없어요.</div>'}
          </div>
        </div>
        <div class="jm-sec">
          <h3>보드 JSON 가져오기 / 내보내기</h3>
          <textarea class="jm-ta" id="jmJsonBox" placeholder="여기에 보드 JSON을 붙여넣으세요"></textarea>
          <div class="jm-row">
            <button class="jm-btn" id="jmExportJson">내보내기 불러오기</button>
            <button class="jm-btn primary" id="jmImportJson">JSON 가져오기</button>
          </div>
        </div>
      </div>
    `;

    root.querySelectorAll('[data-act]').forEach((b) => {
      b.onclick = () => {
        const a = b.dataset.act;
        if (a === 'start') act('/api/jurumarble/start');
        else if (a === 'roll') act('/api/jurumarble/roll');
        else if (a === 'confirm') act('/api/jurumarble/confirm');
        else if (a === 'undo') act('/api/jurumarble/undo');
        else if (a === 'veto') act('/api/jurumarble/veto');
        else if (a === 'pass') act('/api/jurumarble/use-pass', { playerIdx: view.overlay?.turnIndex });
        else if (a === 'pause') act('/api/jurumarble/pause');
        else if (a === 'resume') act('/api/jurumarble/resume');
        else if (a === 'end') act('/api/jurumarble/end');
        else if (a === 'don-pause') act('/api/jurumarble/donation-pause', { paused: !view.settings?.donationEffects?.paused });
      };
    });
    root.querySelectorAll('[data-close-vote]').forEach((b) => {
      b.onclick = () => act('/api/jurumarble/vote-close', { choice: Number(b.dataset.closeVote) });
    });
    root.querySelectorAll('[data-del-pen]').forEach((b) => {
      b.onclick = () => act('/api/jurumarble/penalty-remove', { id: b.dataset.delPen });
    });

    // A deferred update must be applied before reading the form, so a save never
    // sends a stale player list or settings. Drafts are re-applied by render().
    const syncDom = () => {
      if (pendingRender) render();
      return view.settings || {};
    };
    const readPlayers = () => {
      const names = [...root.querySelectorAll('[data-pname]')];
      const colors = [...root.querySelectorAll('[data-pcolor]')];
      return names.map((inp, i) => ({
        id: inp.dataset.pid,
        name: inp.value,
        color: colors[i]?.value || '#ff6b6b',
      }));
    };
    const savePlayers = (edit) => {
      const settings = syncDom();
      const players = readPlayers();
      if (edit(players) === false) return;
      act('/api/jurumarble/settings', { settings: { ...settings, players } }, pickDrafts(isPlayerKey));
    };

    root.querySelector('#jmSaveBasic').onclick = () => {
      const settings = syncDom();
      act('/api/jurumarble/settings', {
        settings: {
          ...settings,
          mode: root.querySelector('#jmMode').value,
          fx: root.querySelector('#jmFx').value,
          voteSec: Number(root.querySelector('#jmVoteSec').value),
          endCondition: root.querySelector('#jmEndCond').value,
          endValue: Number(root.querySelector('#jmEndVal').value),
          players: readPlayers(),
        },
      }, pickDrafts((k) => BASIC_KEYS.has(k) || isPlayerKey(k)));
    };
    root.querySelector('#jmAddPlayer').onclick = () => savePlayers((pls) => {
      if (pls.length >= 6) return false;
      // Ids need not run p1..pN, so take the first free number instead of the list length.
      const used = new Set(pls.map((p) => p.id));
      let n = 1;
      while (used.has(`p${n}`)) n++;
      pls.push({ id: `p${n}`, name: `게스트 ${pls.length}`, color: '#b388ff' });
    });
    root.querySelector('#jmRemPlayer').onclick = () => savePlayers((pls) => {
      if (pls.length <= 2) return false;
      pls.pop();
    });
    root.querySelector('#jmSaveDon').onclick = () => {
      const settings = syncDom();
      const readEff = (key) => ({
        enabled: !!root.querySelector(`[data-eff-en="${key}"]`)?.checked,
        minAmount: Number(root.querySelector(`[data-eff-min="${key}"]`)?.value || 3000),
        cooldownSec: Number(root.querySelector(`[data-eff-cd="${key}"]`)?.value || 60),
      });
      act('/api/jurumarble/settings', {
        settings: {
          ...settings,
          donationEffects: {
            ...(settings.donationEffects || {}),
            enabled: root.querySelector('#jmDonEn').checked,
            allowGuestTarget: root.querySelector('#jmGuestOk').checked,
            maxPerGame: Number(root.querySelector('#jmDonCap').value),
            effects: {
              reroll: readEff('reroll'),
              oneshot: readEff('oneshot'),
              chance: readEff('chance'),
            },
          },
        },
      }, pickDrafts(isDonKey));
    };
    root.querySelector('#jmExportJson').onclick = async () => {
      const res = await fetch('/api/jurumarble/export');
      const data = await res.json();
      const box = root.querySelector('#jmJsonBox');
      box.value = JSON.stringify(data.pack || data, null, 2);
      recordDraft(box);
    };
    root.querySelector('#jmImportJson').onclick = () => {
      let parsed;
      try {
        parsed = JSON.parse(root.querySelector('#jmJsonBox').value);
      } catch (e) {
        alert(`JSON 오류: ${e.message}`);
        return;
      }
      act('/api/jurumarble/import', { data: parsed }, pickDrafts((k) => k === 'jmJsonBox'));
    };

    applyDrafts();
    if (refocus) {
      const next = [...root.querySelectorAll('input, textarea, select, button')]
        .find((node) => !node.disabled && focusKey(node) === refocus);
      if (next) {
        next.focus({ preventScroll: true });
        if (selection) { try { next.setSelectionRange(...selection); } catch {} }
      }
    }
    rendering = false;
  }

  fetch('/api/jurumarble/panel').then((r) => r.json()).then((d) => {
    if (d.jurumarble) { view = d.jurumarble; render(); }
  }).catch(() => {});

  es = new EventSource('/api/jurumarble/panel-events');
  es.addEventListener('state', (ev) => {
    try { view = JSON.parse(ev.data); scheduleRender(false); } catch {}
  });

  return () => {
    clearFlushTimer();
    es?.close();
    for (const [type, fn] of listeners) root.removeEventListener(type, fn);
    if (win) {
      win.removeEventListener('pointerup', onPointerUp);
      win.removeEventListener('pointercancel', onPointerUp);
    }
  };
}
