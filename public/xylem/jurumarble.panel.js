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
  let pointerDown = false;
  let deferForButton = false;
  let flushTimer = null;
  let renderedValues = new Map();

  const SAVE_BUTTON_IDS = new Set(['jmSaveBasic', 'jmSaveDon', 'jmImportJson']);
  const isEditable = (node) => !!(
    node && root.contains(node) && (['INPUT', 'TEXTAREA', 'SELECT'].includes(node.tagName) || node.isContentEditable)
  );
  const isButton = (node) => !!(
    node && root.contains(node) && node.tagName === 'BUTTON' && !node.disabled
  );
  const isSaveButton = (node) => !!(node && root.contains(node) && SAVE_BUTTON_IDS.has(node.id));
  const isEditing = () => isEditable(document.activeElement);

  function snapshotForm() {
    renderedValues = new Map();
    for (const node of root.querySelectorAll('input, textarea, select')) {
      renderedValues.set(node, { value: node.value, checked: !!node.checked });
    }
  }

  function isDirty() {
    for (const [node, orig] of renderedValues) {
      if (!root.contains(node)) continue;
      if (node.value !== orig.value || !!node.checked !== orig.checked) return true;
    }
    return false;
  }

  function canFlushNow() {
    if (pointerDown || isEditing() || isDirty()) return false;
    if (deferForButton) {
      if (!isButton(document.activeElement)) deferForButton = false;
      else return false;
    }
    return true;
  }

  function clearFlushTimer() {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  }

  function queueFlush(allowDirty = false) {
    clearFlushTimer();
    flushTimer = setTimeout(() => {
      flushTimer = null;
      if (!pendingRender) return;
      if (!allowDirty && !canFlushNow()) return;
      if (allowDirty && (pointerDown || isEditing())) return;
      pendingRender = false;
      deferForButton = false;
      render();
    }, 0);
  }

  function scheduleRender(force = false) {
    if (!force && !canFlushNow()) {
      pendingRender = true;
      return;
    }
    clearFlushTimer();
    pendingRender = false;
    deferForButton = false;
    render();
  }

  const onFocusOut = (ev) => {
    if (isEditable(ev.relatedTarget)) {
      deferForButton = false;
      return;
    }
    if (pointerDown) return;
    if ((isEditable(ev.target) || deferForButton) && isButton(ev.relatedTarget)) {
      deferForButton = true;
      clearFlushTimer();
      return;
    }
    deferForButton = false;
    if (pendingRender && !isDirty()) queueFlush();
  };
  const onClick = (ev) => {
    const btn = ev.target?.closest ? ev.target.closest('button') : ev.target;
    if (!btn || !root.contains(btn) || btn.tagName !== 'BUTTON') return;
    if (btn.disabled) {
      deferForButton = false;
      if (pendingRender && !pointerDown && !isEditing() && !isDirty()) queueFlush();
      return;
    }
    if (isSaveButton(btn)) {
      deferForButton = false;
      if (pendingRender && !pointerDown && !isEditing()) queueFlush(true);
      return;
    }
    if (isDirty()) {
      clearFlushTimer();
      return;
    }
    if (!deferForButton) return;
    deferForButton = false;
    if (pendingRender && !pointerDown && !isEditing()) queueFlush();
  };
  const onPointerDown = () => {
    pointerDown = true;
    deferForButton = false;
    clearFlushTimer();
  };
  const onPointerUp = () => {
    pointerDown = false;
    if (pendingRender && !isEditing() && !isDirty()) queueFlush();
  };
  root.addEventListener('focusout', onFocusOut);
  root.addEventListener('click', onClick);
  root.addEventListener('pointerdown', onPointerDown);
  root.addEventListener('pointerup', onPointerUp);
  root.addEventListener('pointercancel', onPointerUp);
  const win = typeof window !== 'undefined' && window.addEventListener ? window : null;
  if (win) {
    win.addEventListener('pointerup', onPointerUp);
    win.addEventListener('pointercancel', onPointerUp);
  }

  async function act(path, body, { force = true } = {}) {
    try {
      const data = await apiPost(path, body);
      if (data.jurumarble) { view = data.jurumarble; scheduleRender(force); }
    } catch (e) {
      alert(e.message);
    }
  }

  function render() {
    clearFlushTimer();
    pendingRender = false;
    deferForButton = false;
    if (!view) { root.innerHTML = '<div class="jm-sec">불러오는 중...</div>'; return; }
    const ov = view.overlay || {};
    const st = view.settings || {};
    const de = st.donationEffects || {};
    const curPlayer = ov.players?.[ov.turnIndex];
    const phase = ov.phase || 'idle';
    const isRunning = phase !== 'idle' && phase !== 'ended';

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
              <input class="jm-in" data-pname="${i}" value="${esc(p.name)}" style="flex:1">
              <input class="jm-in" data-pcolor="${i}" type="color" value="${esc(p.color)}" style="width:44px;padding:2px">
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
        else if (a === 'pass') act('/api/jurumarble/use-pass', { playerIdx: ov.turnIndex });
        else if (a === 'pause') act('/api/jurumarble/pause');
        else if (a === 'resume') act('/api/jurumarble/resume');
        else if (a === 'end') act('/api/jurumarble/end');
        else if (a === 'don-pause') act('/api/jurumarble/donation-pause', { paused: !de.paused });
      };
    });
    root.querySelectorAll('[data-close-vote]').forEach((b) => {
      b.onclick = () => act('/api/jurumarble/vote-close', { choice: Number(b.dataset.closeVote) });
    });
    root.querySelectorAll('[data-del-pen]').forEach((b) => {
      b.onclick = () => act('/api/jurumarble/penalty-remove', { id: b.dataset.delPen });
    });

    const readPlayers = () => {
      const names = [...root.querySelectorAll('[data-pname]')];
      const colors = [...root.querySelectorAll('[data-pcolor]')];
      return names.map((inp, i) => ({
        id: st.players?.[i]?.id || `p${i + 1}`,
        name: inp.value,
        color: colors[i]?.value || '#ff6b6b',
      }));
    };

    root.querySelector('#jmSaveBasic').onclick = () => act('/api/jurumarble/settings', {
      settings: {
        ...st,
        mode: root.querySelector('#jmMode').value,
        fx: root.querySelector('#jmFx').value,
        voteSec: Number(root.querySelector('#jmVoteSec').value),
        endCondition: root.querySelector('#jmEndCond').value,
        endValue: Number(root.querySelector('#jmEndVal').value),
        players: readPlayers(),
      },
    });
    root.querySelector('#jmAddPlayer').onclick = () => {
      const pls = readPlayers();
      if (pls.length >= 6) return;
      pls.push({ id: `p${pls.length + 1}`, name: `게스트 ${pls.length}`, color: '#b388ff' });
      act('/api/jurumarble/settings', { settings: { ...st, players: pls } }, { force: false });
    };
    root.querySelector('#jmRemPlayer').onclick = () => {
      const pls = readPlayers();
      if (pls.length <= 2) return;
      pls.pop();
      act('/api/jurumarble/settings', { settings: { ...st, players: pls } }, { force: false });
    };
    root.querySelector('#jmSaveDon').onclick = () => {
      const readEff = (key) => ({
        enabled: !!root.querySelector(`[data-eff-en="${key}"]`)?.checked,
        minAmount: Number(root.querySelector(`[data-eff-min="${key}"]`)?.value || 3000),
        cooldownSec: Number(root.querySelector(`[data-eff-cd="${key}"]`)?.value || 60),
      });
      act('/api/jurumarble/settings', {
        settings: {
          ...st,
          donationEffects: {
            ...de,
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
      });
    };
    root.querySelector('#jmExportJson').onclick = async () => {
      const res = await fetch('/api/jurumarble/export');
      const data = await res.json();
      root.querySelector('#jmJsonBox').value = JSON.stringify(data.pack || data, null, 2);
    };
    root.querySelector('#jmImportJson').onclick = () => {
      try {
        const parsed = JSON.parse(root.querySelector('#jmJsonBox').value);
        act('/api/jurumarble/import', { data: parsed });
      } catch (e) {
        alert(`JSON 오류: ${e.message}`);
      }
    };
    snapshotForm();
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
    root.removeEventListener('focusout', onFocusOut);
    root.removeEventListener('click', onClick);
    root.removeEventListener('pointerdown', onPointerDown);
    root.removeEventListener('pointerup', onPointerUp);
    root.removeEventListener('pointercancel', onPointerUp);
    if (win) {
      win.removeEventListener('pointerup', onPointerUp);
      win.removeEventListener('pointercancel', onPointerUp);
    }
  };
}
