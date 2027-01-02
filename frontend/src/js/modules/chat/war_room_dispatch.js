/**
 * @module chat/war_room_dispatch.js
 * @description BL-WAR-66 — Next-Step Advisor (/advise + <suggest_next> cards)
 * and Parent-to-Branch Dispatcher (/dispatch + Dispatch Review Card + Live Rollup).
 */

window._advisorPayloads = window._advisorPayloads || {};
let _dispatchDraftState = { parent_room_id: '', instruction: '', branches: [] };
let _activeDispatchRun = null;

function _escDisp(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function _dispRoomId() {
  return (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
}

function _openBranchTabById(branchId) {
  if (typeof consoleTabs === 'undefined' || !Array.isArray(consoleTabs)) return;
  const tab = consoleTabs.find(t => t.type === 'warroom' && (t.roomId || 'general') === branchId);
  if (tab && typeof activateConsoleTab === 'function') {
    activateConsoleTab(tab.id);
  }
}

window.jumpToBranchAndMerge = function(branchId) {
  _openBranchTabById(branchId);
  setTimeout(() => {
    if (typeof openMergeBranchModal === 'function') openMergeBranchModal();
  }, 180);
};

// =========================================================================
// 1. Next-Step Advisor (/advise + <suggest_next> cards)
// =========================================================================
window.dismissWarRoomAdviseStrip = function() {
  const strip = document.getElementById('warroom-advise-strip');
  if (strip) strip.classList.add('hidden');
};

window.runWarRoomAdvise = async function() {
  const rid = _dispRoomId();
  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}/advise`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    renderWarRoomAdviseStrip(data);
  } catch (e) {
    if (typeof showToast === 'function') showToast(`Advisor error: ${e.message}`, 'error');
  }
};

function _renderAdviseActionButton(actionObj, key, isPrimary) {
  window._advisorPayloads[key] = actionObj;
  const cls = isPrimary
    ? 'px-2.5 py-1 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-[11px] font-semibold cursor-pointer transition whitespace-nowrap'
    : 'px-2 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.09] text-slate-200 text-[10.5px] font-medium cursor-pointer transition whitespace-nowrap';
  return `<button type="button" onclick="applyAdvisorActionByKey('${key}')" class="${cls}">${_escDisp(actionObj.label || 'Apply')}</button>`;
}

window.renderWarRoomAdviseStrip = function(data) {
  const strip = document.getElementById('warroom-advise-strip');
  if (!strip || !data) return;
  const baseKey = `adv_${Date.now()}`;
  const primaryHtml = data.primary ? _renderAdviseActionButton(data.primary, `${baseKey}_p`, true) : '';
  const altHtml = Array.isArray(data.alternatives)
    ? data.alternatives.map((a, i) => _renderAdviseActionButton(a, `${baseKey}_a${i}`, false)).join('')
    : '';

  strip.className = 'mt-1.5 px-3 py-2 rounded-xl bg-[#0e1522] border border-cyan-500/30 flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs';
  strip.innerHTML = `
    <div class="min-w-0 flex-1 space-y-0.5">
      <div class="flex items-center gap-2 flex-wrap">
        <span class="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 font-mono text-[9.5px] font-semibold uppercase tracking-wide shrink-0">💡 Advice</span>
        <span class="text-slate-100 font-semibold truncate">${_escDisp(data.headline || '')}</span>
      </div>
      ${data.reason ? `<div class="text-[11px] text-slate-400 leading-snug">${_escDisp(data.reason)}</div>` : ''}
    </div>
    <div class="flex items-center gap-1.5 shrink-0 flex-wrap">
      ${primaryHtml}
      ${altHtml}
      <button type="button" onclick="dismissWarRoomAdviseStrip()" class="px-1.5 py-1 text-slate-500 hover:text-white cursor-pointer text-xs" title="Dismiss">✕</button>
    </div>`;
};

function _countOpenChildBranches(parentRoomId) {
  if (typeof consoleTabs === 'undefined' || !Array.isArray(consoleTabs) || typeof getRoomMeta !== 'function') return 0;
  let count = 0;
  consoleTabs.forEach(t => {
    if (t.type !== 'warroom') return;
    const m = getRoomMeta(t.roomId || 'general');
    if (m && m.parentRoomId === parentRoomId && !m.archived && m.branchStatus !== 'merged') {
      count += 1;
    }
  });
  return count;
}

function _resolveEffectiveAdvisorAction(act) {
  if (!act) return { action: 'apply_mode' };
  const rid = _dispRoomId();
  let action = String(act.action || 'apply_mode').toLowerCase();
  if (action === 'dispatch' && _countOpenChildBranches(rid) === 0) {
    action = (act.mode === 'goal') ? 'goal' : 'apply_mode';
  }
  return { ...act, action };
}

window.applyAdvisorActionByKey = async function(key) {
  const rawAct = window._advisorPayloads && window._advisorPayloads[key];
  if (!rawAct) return;
  const act = _resolveEffectiveAdvisorAction(rawAct);
  dismissWarRoomAdviseStrip();

  if (act.action === 'dispatch') {
    await openWarRoomDispatchModal(act.prompt || '');
    return;
  }
  if (act.action === 'branch') {
    if (typeof openCreateBranchModal === 'function') await openCreateBranchModal(null, '');
    return;
  }
  if (act.action === 'merge') {
    if (typeof openMergeBranchModal === 'function') openMergeBranchModal();
    return;
  }
  if (act.action === 'goal') {
    const lead = act.lead || '';
    const prompt = act.prompt || act.label || '';
    if (prompt && typeof startWarRoomGoalFromUI === 'function') {
      await startWarRoomGoalFromUI(prompt, '', Number(act.turns || 8), lead || null);
      return;
    }
    if (typeof openWarRoomRoadmapMapModal === 'function') openWarRoomRoadmapMapModal();
    setTimeout(() => {
      const leadSel = document.getElementById('mission-quick-lead');
      if (leadSel && lead) leadSel.value = lead;
      document.getElementById('mission-quick-objective')?.focus();
    }, 60);
    return;
  }

  // Default: apply_mode -> update composer mode, turns, and prefill actionable prompt
  const mode = ['sequential', 'parallel', 'orchestrate_parallel'].includes(act.mode) ? act.mode : 'sequential';
  if (typeof setWarRoomExecMode === 'function') setWarRoomExecMode(mode);
  const depthSel = document.getElementById('warroom-turns-depth-select');
  if (depthSel && act.turns) {
    const v = String(Math.max(1, Math.min(20, Number(act.turns))));
    if (Array.from(depthSel.options).some(o => o.value === v)) depthSel.value = v;
  }
  const input = document.getElementById('warroom-text-input');
  if (input) {
    let prefill = (act.prompt || '').trim();
    if (!prefill && act.label) {
      prefill = act.lead ? `@${act.lead} ${act.label}` : act.label;
    } else if (!prefill && act.lead && !input.value.trim()) {
      prefill = `@${act.lead} `;
    }
    if (prefill) input.value = prefill;
    input.focus();
    if (typeof autoResizeTextarea === 'function') autoResizeTextarea(input);
  }
  if (typeof showToast === 'function') {
    const modeLabel = mode === 'orchestrate_parallel' ? 'Lead' : (mode === 'parallel' ? 'Swarm' : 'Turns');
    showToast(`Ready in composer: ${modeLabel}${act.turns ? ` (${act.turns})` : ''} — review & press Send`, 'info');
  }
};

window.renderInlineNextSuggestionCardHtml = function(msg) {
  const list = Array.isArray(msg && msg.next_suggestions) ? msg.next_suggestions : [];
  if (!list.length) return '';
  const baseKey = `ns_${String(msg.id || Date.now()).replace(/[^a-zA-Z0-9_\-]/g, '')}`;
  const cards = list.map((rawItem, idx) => {
    const item = _resolveEffectiveAdvisorAction(rawItem);
    const k = `${baseKey}_${idx}`;
    window._advisorPayloads[k] = item;
    const modeLabel = item.mode === 'orchestrate_parallel' ? 'Lead' : (item.mode === 'parallel' ? 'Swarm' : 'Turns');
    const actionBadge = item.action === 'dispatch'
      ? 'Dispatch Branches'
      : (item.action === 'goal'
        ? `Goal${item.lead ? ` · @${item.lead}` : ''}`
        : (item.action === 'branch'
          ? 'New Branch'
          : (item.action === 'merge'
            ? 'Merge → Parent'
            : `${modeLabel}${item.turns ? ` (${item.turns})` : ''}${item.lead ? ` · @${item.lead}` : ''}`)));
    const btnText = item.action === 'dispatch'
      ? 'Dispatch →'
      : (item.action === 'goal'
        ? 'Run Goal →'
        : (item.action === 'branch'
          ? 'Create Branch →'
          : (item.action === 'merge' ? 'Merge →' : 'Prefill →')));
    return `
      <div class="p-2.5 rounded-xl bg-indigo-950/25 border border-indigo-500/35 flex flex-wrap items-center justify-between gap-2">
        <div class="min-w-0 flex-1 space-y-0.5">
          <div class="flex items-center gap-1.5 flex-wrap text-[11px] font-semibold text-indigo-200">
            <span>💡</span><span>Next Step: <span class="text-white">${_escDisp(item.label || item.mode)}</span></span>
            <span class="px-1.5 py-0.5 rounded bg-indigo-500/20 border border-indigo-400/30 text-[9.5px] font-mono text-indigo-200">${_escDisp(actionBadge)}</span>
          </div>
          ${item.reason ? `<p class="text-[10.5px] text-slate-300 leading-snug">${_escDisp(item.reason)}</p>` : ''}
        </div>
        <button type="button" onclick="applyAdvisorActionByKey('${k}')" class="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold cursor-pointer transition shrink-0">${btnText}</button>
      </div>`;
  }).join('');
  return `<div class="mt-2.5 space-y-1.5">${cards}</div>`;
};

// =========================================================================
// 2. Parent-to-Branch Dispatcher (/dispatch + Modal + Live Rollup Strip)
// =========================================================================
function _ensureDispatchModal() {
  let modal = document.getElementById('modal-warroom-dispatch');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'modal-warroom-dispatch';
    modal.className = 'hidden fixed inset-0 z-[95] bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5';
    modal.innerHTML = `
      <div class="w-full max-w-3xl max-h-[88vh] flex flex-col rounded-2xl bg-[#0e121a] border border-white/[0.12] shadow-2xl overflow-hidden">
        <div class="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between gap-2 bg-[#111621]">
          <div class="flex items-center gap-2 min-w-0">
            <span class="text-cyan-400">⚡</span>
            <h3 class="text-sm font-bold text-white truncate">Dispatch to Branches</h3>
            <span id="dispatch-modal-parent-pill" class="px-2 py-0.5 rounded-full bg-white/[0.06] border border-white/[0.1] text-[10px] font-mono text-slate-300 shrink-0"></span>
          </div>
          <button type="button" onclick="closeWarRoomDispatchModal()" class="text-slate-400 hover:text-white cursor-pointer px-1.5 py-0.5 text-sm">✕</button>
        </div>
        <div id="dispatch-modal-body" class="flex-1 overflow-y-auto custom-scrollbar p-4 space-y-3 text-xs"></div>
        <div class="px-4 py-3 border-t border-white/[0.08] bg-[#111621] flex items-center justify-between gap-2 flex-wrap">
          <span class="text-[11px] font-mono text-slate-400">Each selected branch runs independently in its own isolated sandbox.</span>
          <div class="flex items-center gap-2">
            <button type="button" onclick="closeWarRoomDispatchModal()" class="px-3 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 text-xs cursor-pointer">Cancel</button>
            <button type="button" id="btn-launch-dispatch-batch" onclick="launchWarRoomDispatchFromModal()" class="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer shadow-sm">⚡ Launch Selected</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(modal);
  }
  return modal;
}

window.closeWarRoomDispatchModal = function() {
  const modal = document.getElementById('modal-warroom-dispatch');
  if (modal) modal.classList.add('hidden');
};

window.openWarRoomDispatchModal = async function(instruction = '') {
  const rid = _dispRoomId();
  const modal = _ensureDispatchModal();
  const body = document.getElementById('dispatch-modal-body');
  const pill = document.getElementById('dispatch-modal-parent-pill');
  modal.classList.remove('hidden');
  if (body) body.innerHTML = '<div class="py-10 text-center text-slate-400 font-mono text-xs animate-pulse">Loading open child branches...</div>';

  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}/dispatch/draft`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ instruction: instruction || '' }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    _dispatchDraftState = data;
    if (pill) pill.textContent = data.parent_name || rid;
    _renderDispatchModalRows();
  } catch (e) {
    if (body) body.innerHTML = `<div class="py-8 text-center text-rose-400 font-mono text-xs">${_escDisp(e.message)}</div>`;
  }
};

function _renderDispatchModalRows() {
  const body = document.getElementById('dispatch-modal-body');
  const btn = document.getElementById('btn-launch-dispatch-batch');
  const branches = Array.isArray(_dispatchDraftState.branches) ? _dispatchDraftState.branches : [];
  if (!body) return;

  if (!branches.length) {
    body.innerHTML = `
      <div class="py-10 text-center space-y-2">
        <div class="text-slate-200 font-semibold">No open child branches under this War Room</div>
        <p class="text-[11px] text-slate-400">Create one or more branches first (via <code class="text-cyan-300">/branch</code> or the room menu), then run <code class="text-cyan-300">/dispatch</code>.</p>
      </div>`;
    if (btn) btn.disabled = true;
    return;
  }

  if (btn) btn.disabled = false;
  body.innerHTML = branches.map((b, idx) => {
    const opts = (b.panelists || []).map(p =>
      `<option value="${_escDisp(p)}" ${String(b.lead_agent || '').toLowerCase() === String(p).toLowerCase() ? 'selected' : ''}>${_escDisp(p)}</option>`
    ).join('');
    const idlePill = b.is_idle
      ? '<span class="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-300 text-[9.5px] font-mono">idle</span>'
      : `<span class="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[9.5px] font-mono">${b.deliverables_count || 0} deliv</span>`;
    return `
      <div class="dispatch-branch-row p-3 rounded-xl bg-[#121722] border border-white/[0.08] space-y-2" data-branch-id="${_escDisp(b.branch_id)}">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <label class="flex items-center gap-2 cursor-pointer min-w-0">
            <input type="checkbox" class="disp-chk accent-emerald-500 w-3.5 h-3.5 cursor-pointer" ${b.selected ? 'checked' : ''} onchange="updateDispatchLaunchCount()" />
            <span class="font-bold text-white truncate">🌿 ${_escDisp(b.name)}</span>
            ${idlePill}
            <span class="text-[10px] font-mono text-slate-400 truncate">[${_escDisp((b.panelists || []).join(', '))}]</span>
          </label>
          <div class="flex items-center gap-1.5 shrink-0">
            <select class="disp-mode bg-[#090b0f] border border-white/[0.1] rounded-lg px-2 py-1 text-[10.5px] font-mono text-cyan-200 outline-none cursor-pointer">
              <option value="goal" ${b.mode === 'goal' ? 'selected' : ''}>Goal</option>
              <option value="sequential" ${b.mode === 'sequential' ? 'selected' : ''}>Turns</option>
              <option value="orchestrate_parallel" ${b.mode === 'orchestrate_parallel' ? 'selected' : ''}>Lead</option>
              <option value="parallel" ${b.mode === 'parallel' ? 'selected' : ''}>Swarm</option>
            </select>
            <select class="disp-lead bg-[#090b0f] border border-white/[0.1] rounded-lg px-2 py-1 text-[10.5px] font-mono text-slate-200 outline-none cursor-pointer" title="Lead / starting agent">
              ${opts || '<option value="">Auto</option>'}
            </select>
            <input type="number" min="1" max="20" value="${Number(b.turns || 2)}" class="disp-turns w-12 bg-[#090b0f] border border-white/[0.1] rounded-lg px-1.5 py-1 text-[10.5px] font-mono text-slate-200 text-center outline-none" title="Max turns / waves" />
          </div>
        </div>
        <textarea rows="2" class="disp-prompt w-full bg-[#090b0f] border border-white/[0.08] focus:border-cyan-500/60 rounded-lg px-2.5 py-1.5 text-[11.5px] text-slate-100 outline-none resize-y leading-snug custom-scrollbar">${_escDisp(b.prompt || '')}</textarea>
      </div>`;
  }).join('');
  updateDispatchLaunchCount();
}

window.updateDispatchLaunchCount = function() {
  const btn = document.getElementById('btn-launch-dispatch-batch');
  if (!btn) return;
  const checked = document.querySelectorAll('#dispatch-modal-body .dispatch-branch-row .disp-chk:checked').length;
  btn.textContent = checked > 0 ? `⚡ Launch Selected (${checked})` : 'Select a Branch';
  btn.disabled = checked === 0;
};

window.launchWarRoomDispatchFromModal = async function() {
  const rid = _dispatchDraftState.parent_room_id || _dispRoomId();
  const rows = Array.from(document.querySelectorAll('#dispatch-modal-body .dispatch-branch-row'));
  const items = rows.map(row => ({
    branch_id: row.dataset.branchId,
    selected: Boolean(row.querySelector('.disp-chk')?.checked),
    mode: row.querySelector('.disp-mode')?.value || 'sequential',
    lead_agent: row.querySelector('.disp-lead')?.value || '',
    turns: parseInt(row.querySelector('.disp-turns')?.value || '2', 10) || 2,
    prompt: row.querySelector('.disp-prompt')?.value.trim() || '',
  })).filter(it => it.selected && it.prompt);

  if (!items.length) return;
  const btn = document.getElementById('btn-launch-dispatch-batch');
  if (btn) { btn.disabled = true; btn.textContent = 'Launching...'; }

  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}/dispatch/launch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ instruction: _dispatchDraftState.instruction || '', items }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    closeWarRoomDispatchModal();
    _activeDispatchRun = data.dispatch;
    renderWarRoomDispatchStrip();
    if (typeof showToast === 'function') showToast(`Dispatched ${items.length} branch(es) in parallel!`, 'success');
  } catch (e) {
    if (typeof showToast === 'function') showToast(`Dispatch failed: ${e.message}`, 'error');
    updateDispatchLaunchCount();
  }
};

window.loadWarRoomDispatches = async function(roomId = null) {
  const rid = roomId || _dispRoomId();
  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}/dispatches?limit=1`);
    if (!res.ok) return;
    const data = await res.json();
    const latest = Array.isArray(data.dispatches) && data.dispatches.length ? data.dispatches[data.dispatches.length - 1] : null;
    if (rid === _dispRoomId()) {
      _activeDispatchRun = latest;
      renderWarRoomDispatchStrip();
    }
  } catch (_) {}
};

window.handleWarRoomDispatchWsEvent = function(payload) {
  if (!payload || payload.type !== 'war_room_dispatch_updated' || !payload.data) return;
  if (payload.data.room_id !== _dispRoomId()) return;
  _activeDispatchRun = payload.data.dispatch || _activeDispatchRun;
  renderWarRoomDispatchStrip();
};

window.dismissWarRoomDispatchStrip = function() {
  const strip = document.getElementById('warroom-dispatch-strip');
  if (strip) strip.classList.add('hidden');
  _activeDispatchRun = null;
};

let _dispatchStripExpanded = false;

window.toggleDispatchStripExpanded = function() {
  _dispatchStripExpanded = !_dispatchStripExpanded;
  renderWarRoomDispatchStrip();
};

function renderWarRoomDispatchStrip() {
  const strip = document.getElementById('warroom-dispatch-strip');
  const pill = document.getElementById('goal-strip-dispatch-pill');
  const goalStrip = document.getElementById('warroom-goal-strip');
  if (!strip) return;
  if (!_activeDispatchRun || !Array.isArray(_activeDispatchRun.items) || !_activeDispatchRun.items.length) {
    strip.classList.add('hidden');
    if (pill) pill.classList.add('hidden');
    return;
  }

  const items = _activeDispatchRun.items;
  let mergedCount = 0;
  let activeCount = 0;
  items.forEach(it => {
    const liveMeta = (typeof getRoomMeta === 'function') ? getRoomMeta(it.branch_id) : null;
    if (liveMeta && liveMeta.branchStatus === 'merged') mergedCount += 1;
    if (it.status === 'running' || it.status === 'queued') activeCount += 1;
  });
  const allMerged = mergedCount === items.length && activeCount === 0;
  const goalVisible = Boolean(goalStrip && !goalStrip.classList.contains('hidden'));

  // Show compact pill inside the 1-line Goal bar when all branches are merged (frees ~2 full rows!)
  if (pill) {
    if (allMerged && goalVisible) {
      pill.textContent = `${mergedCount}/${items.length} Merged ${_dispatchStripExpanded ? '▴' : '▾'}`;
      pill.classList.remove('hidden');
    } else {
      pill.classList.add('hidden');
    }
  }

  // Auto-collapse full strip when all merged (unless operator explicitly expanded it)
  if (allMerged && !_dispatchStripExpanded) {
    if (goalVisible) {
      strip.classList.add('hidden');
      return;
    }
    // No goal bar visible: render ultra-compact 1-line merged chip
    strip.classList.remove('hidden');
    strip.innerHTML = `
      <div class="flex items-center gap-2 text-[10.5px] font-mono text-emerald-300">
        <span>✓ ${mergedCount}/${items.length} Branches Merged</span>
        <button type="button" onclick="toggleDispatchStripExpanded()" class="text-slate-400 hover:text-white underline cursor-pointer">Show</button>
      </div>
      <button type="button" onclick="dismissWarRoomDispatchStrip()" class="px-1.5 text-slate-500 hover:text-white cursor-pointer text-xs shrink-0" title="Hide rollup">✕</button>`;
    return;
  }

  const pillsHtml = items.map(it => {
    const st = it.status || 'queued';
    const dot = st === 'running'
      ? '<span class="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>'
      : (st === 'completed' ? '<span class="text-emerald-400">✓</span>' : (st === 'error' ? '<span class="text-rose-400">⚠</span>' : '<span class="w-1.5 h-1.5 rounded-full bg-slate-500"></span>'));
    const safeBid = _escDisp(it.branch_id);
    const liveMeta = (typeof getRoomMeta === 'function') ? getRoomMeta(it.branch_id) : null;
    const isMerged = Boolean(liveMeta && liveMeta.branchStatus === 'merged');
    const mergeBtn = isMerged
      ? `<span class="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[9.5px] font-semibold">✓ Merged</span>`
      : ((st === 'completed' && (it.deliverables_count || 0) > 0)
        ? `<button type="button" onclick="jumpToBranchAndMerge('${safeBid}')" class="px-1.5 py-0.5 rounded bg-emerald-600/80 hover:bg-emerald-500 text-white text-[9.5px] font-semibold cursor-pointer">Merge</button>`
        : '');
    return `
      <div class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-white/[0.04] border border-white/[0.09] text-[10.5px] font-mono">
        ${dot}
        <button type="button" onclick="(_openBranchTabById('${safeBid}'))" class="text-slate-100 hover:text-cyan-300 cursor-pointer font-semibold">${_escDisp(it.name)}</button>
        <span class="text-[9.5px] text-slate-400">${_escDisp(it.detail || st)}</span>
        ${mergeBtn}
      </div>`;
  }).join('');

  strip.classList.remove('hidden');
  strip.innerHTML = `
    <div class="flex items-center gap-1.5 flex-wrap min-w-0 flex-1">
      <span class="text-[9.5px] font-mono font-semibold text-cyan-300 uppercase tracking-wide shrink-0">⚡ Dispatch</span>
      ${pillsHtml}
    </div>
    <button type="button" onclick="${allMerged ? 'toggleDispatchStripExpanded()' : 'dismissWarRoomDispatchStrip()'}" class="px-1.5 text-slate-500 hover:text-white cursor-pointer text-xs shrink-0" title="${allMerged ? 'Collapse' : 'Hide rollup'}">${allMerged ? '▴' : '✕'}</button>`;
}

// Expose helper cleanly for inline onclick handlers
window._openBranchTabById = _openBranchTabById;
window.renderWarRoomDispatchStrip = renderWarRoomDispatchStrip;
