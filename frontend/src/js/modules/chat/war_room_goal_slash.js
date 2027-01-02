/**
 * @module chat/war_room_goal_slash.js
 * @description BL-WAR-62 Phase 3 — Slash Command Palette (/goal, /plan, /compact, /branch,
 * /grill, /review, /schedule, /pause), Autonomous Goal Loop Strip, Plan Approval Gate,
 * and Collapsible Live Mission Checklist Drawer.
 */

const WAR_ROOM_SLASH_COMMANDS = [
  { group: 'Mission', cmd: '/goal', argsHint: '[--rounds N] [@Agent] <objective>', desc: 'Run sequential milestones or --rounds parallel loop', color: '#34d399', needsArg: true },
  { group: 'Mission', cmd: '/plan', argsHint: '[@Agent] <objective>', desc: 'Draft editable milestone plan before executing', color: '#38bdf8', needsArg: true },
  { group: 'Mission', cmd: '/pause', argsHint: '', desc: 'Pause active /goal loop immediately', color: '#fb7185', needsArg: false },
  { group: 'Collaborate', cmd: '/grill', argsHint: '[@Agent] <topic>', desc: 'Ask 3–4 clarifying questions before acting', color: '#fbbf24', needsArg: true },
  { group: 'Collaborate', cmd: '/review', argsHint: '[@Agent] [focus]', desc: 'Audit deliverables & changes for bugs or gaps', color: '#f472b6', needsArg: false },
  { group: 'Collaborate', cmd: '/branch', argsHint: '[name]', desc: 'Fork a 1-level isolated branch from here', color: '#22d3ee', needsArg: false },
  { group: 'Collaborate', cmd: '/advise', argsHint: '', desc: 'Recommend best next mode/branch action for this room', color: '#818cf8', needsArg: false },
  { group: 'Collaborate', cmd: '/dispatch', argsHint: '[instruction]', desc: 'Kick off open child branches in parallel from parent', color: '#2dd4bf', needsArg: false },
  { group: 'Room Tools', cmd: '/compact', argsHint: '[focus]', desc: 'Compact older turns into pinned memory', color: '#a78bfa', needsArg: false },
  { group: 'Room Tools', cmd: '/schedule', argsHint: '', desc: 'Open recurring missions & reminders scheduler', color: '#94a3b8', needsArg: false },
  { group: 'Room Tools', cmd: '/preflight', argsHint: '', desc: 'Cycle pre-flight mode (Instant / 15s Check / Hold)', color: '#34d399', needsArg: false },
];

let warRoomSlashCandidates = [];
let warRoomSlashIndex = 0;
let activeMissionState = { room_id: 'general', goal: null, plan: null, context_pct: 0, compaction_mode: 'none' };
let warRoomMissionDrawerOpen = false;
let _goalRoadmapExpanded = false;

window.toggleGoalRoadmapStepper = function() {
  _goalRoadmapExpanded = !_goalRoadmapExpanded;
  renderWarRoomMissionUI();
};

function _escMission(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// =========================================================================
// 1. Slash Command Palette Autocomplete & Keyboard Navigation
// =========================================================================
function hideWarRoomSlashPopover() {
  const pop = document.getElementById('warroom-slash-popover');
  if (pop) pop.classList.add('hidden');
  warRoomSlashCandidates = [];
}

function _getSlashRoomParticipantNames() {
  const parts = (typeof getEffectiveWarRoomParticipants === 'function' ? getEffectiveWarRoomParticipants() : []) || [];
  let names = parts.map(p => String(p.name || p.id || '').trim()).filter(Boolean);
  if (!names.length && typeof conferenceParticipants !== 'undefined' && Array.isArray(conferenceParticipants)) {
    names = conferenceParticipants.map(p => String(p.name || p.id || '').trim()).filter(Boolean);
  }
  return names.length ? names : ['Lead'];
}

function _resolveDefaultSlashLead() {
  const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  const orch = (typeof roomActivity !== 'undefined' && roomActivity.orch && roomActivity.orch[rid]) ? String(roomActivity.orch[rid]).trim() : '';
  if (orch) return orch;
  const names = _getSlashRoomParticipantNames();
  for (const pref of ['claude', 'agy', 'codex', 'solaris']) {
    const hit = names.find(n => n.toLowerCase() === pref);
    if (hit) return hit;
  }
  return names[0] || 'Lead';
}

const GOAL_AUTONOMY_OPTIONS = [
  { id: 'copilot', label: 'Co-Pilot', hint: 'Pause after every step for your Go' },
  { id: 'milestone_gates', label: 'Milestone Gates', hint: 'Run full milestone, pause for review & merge' },
  { id: 'full_auto', label: 'Full Auto', hint: 'Run all milestones end-to-end (turn cap + 2-strike guard)' },
];

function _autonomyLabel(mode) {
  const hit = GOAL_AUTONOMY_OPTIONS.find(o => o.id === mode);
  return hit ? hit.label : 'Milestone Gates';
}

function _buildAutonomySelectHtml(idAttr, selectedMode, onChangeJs = '') {
  const cur = GOAL_AUTONOMY_OPTIONS.some(o => o.id === selectedMode) ? selectedMode : 'milestone_gates';
  const opts = GOAL_AUTONOMY_OPTIONS.map(o =>
    `<option value="${o.id}" ${o.id === cur ? 'selected' : ''} title="${_escMission(o.hint)}">${_escMission(o.label)}</option>`
  ).join('');
  return `<select ${idAttr ? `id="${idAttr}"` : ''} ${onChangeJs ? `onchange="${onChangeJs}"` : ''} class="bg-[#090b0f] border border-white/[0.08] rounded-lg px-2 py-1 text-[10.5px] font-mono text-emerald-300 outline-none cursor-pointer" title="Autonomy Dial: Co-Pilot (every step) | Milestone Gates (per milestone) | Full Auto (end-to-end)">${opts}</select>`;
}

function _extractLeadingSlashAgent(argText) {
  const raw = String(argText || '').trim();
  const m = raw.match(/^@([a-zA-Z0-9_\-]+)(?:\s+([\s\S]*))?$/);
  if (!m) return { targetAgent: null, rest: raw };
  const token = m[1];
  const rest = (m[2] || '').trim();
  if (token.toLowerCase() === 'everyone' || token.toLowerCase() === 'everyagents') {
    return { targetAgent: 'everyone', rest };
  }
  const names = _getSlashRoomParticipantNames();
  const matched = names.find(n => n.toLowerCase() === token.toLowerCase());
  if (matched) return { targetAgent: matched, rest };
  return { targetAgent: token, rest };
}

function _buildRoomAgentOptionsHtml(selectedName = '', includeAuto = false) {
  const names = _getSlashRoomParticipantNames();
  const selLow = String(selectedName || '').trim().toLowerCase();
  let opts = includeAuto
    ? `<option value="" ${!selLow ? 'selected' : ''}>Auto (Team)</option>`
    : '';
  let found = false;
  names.forEach(n => {
    const isSel = selLow && n.toLowerCase() === selLow;
    if (isSel) found = true;
    opts += `<option value="${_escMission(n)}" ${isSel ? 'selected' : ''}>${_escMission(n)}</option>`;
  });
  if (selectedName && !found && selLow !== 'auto') {
    opts += `<option value="${_escMission(selectedName)}" selected>${_escMission(selectedName)}</option>`;
  }
  return opts;
}

function renderWarRoomSlashPopover() {
  const pop = document.getElementById('warroom-slash-popover');
  if (!pop) return;
  if (!warRoomSlashCandidates.length) {
    pop.classList.add('hidden');
    return;
  }
  let html = '';
  let lastGroup = '';
  warRoomSlashCandidates.forEach((item, idx) => {
    if (item.group && item.group !== lastGroup) {
      lastGroup = item.group;
      html += `<div class="px-2.5 pt-1.5 pb-0.5 text-[9px] font-mono uppercase tracking-wider font-semibold text-slate-500">${_escMission(item.group)}</div>`;
    }
    const activeCls = idx === warRoomSlashIndex ? 'is-active' : '';
    html += `
      <button type="button" class="slash-cmd-row ${activeCls}"
              onmousedown="event.preventDefault(); applyWarRoomSlashSelection(${idx});"
              onmouseenter="warRoomSlashIndex=${idx}">
        <div class="flex flex-col sm:flex-row sm:items-center gap-0.5 sm:gap-2.5 min-w-0 flex-1">
          <div class="flex items-center gap-1.5 shrink-0">
            <span class="font-mono text-xs font-semibold" style="color:${item.color}">${_escMission(item.cmd)}</span>
            ${item.argsHint ? `<span class="font-mono text-[10px] text-slate-500">${_escMission(item.argsHint)}</span>` : ''}
          </div>
          <span class="text-[11px] text-slate-300 leading-snug">${_escMission(item.desc)}</span>
        </div>
      </button>`;
  });

  pop.innerHTML = `
    <div class="px-2.5 py-1 mb-1 border-b border-white/[0.06] flex items-center justify-between text-[9.5px] font-mono text-slate-500">
      <span class="uppercase tracking-wider font-semibold text-slate-400">Slash Commands · Tip: add @Agent to target</span>
      <span>↑↓ · ↵ · esc</span>
    </div>
    <div class="space-y-0.5">${html}</div>`;
  pop.classList.remove('hidden');
}

function syncWarRoomSlashAutocomplete(input) {
  if (!input) return false;
  const val = input.value || '';
  const cursorPos = input.selectionStart || val.length;
  const before = val.slice(0, cursorPos);
  // Only trigger at the very start of the prompt when typing `/command` without spaces yet
  const m = before.match(/^\/([a-zA-Z]*)$/);
  if (!m) {
    hideWarRoomSlashPopover();
    return false;
  }
  // Ensure @mention popover stays closed
  const mentionPop = document.getElementById('warroom-mention-popover');
  if (mentionPop) mentionPop.classList.add('hidden');

  const q = (m[1] || '').toLowerCase();
  warRoomSlashCandidates = WAR_ROOM_SLASH_COMMANDS.filter(item => {
    // Hide /branch inside a child sub-room (max_depth = 1)
    if (item.cmd === '/branch' && typeof window.isActiveWarRoomBranch === 'function' && window.isActiveWarRoomBranch()) {
      return false;
    }
    return item.cmd.slice(1).startsWith(q) || item.desc.toLowerCase().includes(q);
  });
  warRoomSlashIndex = 0;
  renderWarRoomSlashPopover();
  return warRoomSlashCandidates.length > 0;
}

window.toggleWarRoomSlashPalette = function() {
  const input = document.getElementById('warroom-text-input');
  const pop = document.getElementById('warroom-slash-popover');
  if (!input || !pop) return;
  if (!pop.classList.contains('hidden')) {
    hideWarRoomSlashPopover();
    return;
  }
  if (!input.value.trim().startsWith('/')) {
    input.value = '/';
  }
  input.focus();
  try { input.setSelectionRange(input.value.length, input.value.length); } catch (_) {}
  syncWarRoomSlashAutocomplete(input);
};

window.applyWarRoomSlashSelection = function(idx) {
  const chosen = warRoomSlashCandidates[idx];
  const input = document.getElementById('warroom-text-input');
  hideWarRoomSlashPopover();
  if (!chosen || !input) return;

  if (!chosen.needsArg && (chosen.cmd === '/schedule' || chosen.cmd === '/pause' || chosen.cmd === '/preflight' || chosen.cmd === '/advise' || chosen.cmd === '/dispatch')) {
    input.value = '';
    handleWarRoomSlashCommand(chosen.cmd);
    return;
  }
  input.value = `${chosen.cmd} `;
  input.focus();
  if (typeof autoResizeTextarea === 'function') autoResizeTextarea(input);
};

function handleWarRoomSlashKeydown(e) {
  const pop = document.getElementById('warroom-slash-popover');
  const open = pop && !pop.classList.contains('hidden') && warRoomSlashCandidates.length > 0;
  if (!open) return false;

  if (e.key === 'ArrowDown') {
    e.preventDefault();
    warRoomSlashIndex = (warRoomSlashIndex + 1) % warRoomSlashCandidates.length;
    renderWarRoomSlashPopover();
    return true;
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    warRoomSlashIndex = (warRoomSlashIndex - 1 + warRoomSlashCandidates.length) % warRoomSlashCandidates.length;
    renderWarRoomSlashPopover();
    return true;
  }
  if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey)) {
    e.preventDefault();
    applyWarRoomSlashSelection(warRoomSlashIndex);
    return true;
  }
  if (e.key === 'Escape') {
    e.preventDefault();
    hideWarRoomSlashPopover();
    return true;
  }
  return false;
}

// =========================================================================
// 2. Slash Command Execution Engine
// =========================================================================
window.runWarRoomCompactSlash = async function(focusText = '') {
  const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  if (typeof showToast === 'function') {
    showToast(focusText ? `Compacting context (focus: ${focusText})…` : 'Compacting War Room context…', 'info');
  }
  try {
    const res = await fetch('/api/war-room/context/compact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room_id: rid, focus: focusText || '' })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    activeMissionState.context_pct = Number(data.context_pct || 0);
    activeMissionState.compaction_mode = data.compaction_mode || 'deterministic';
    renderWarRoomMissionUI();
    if (typeof showToast === 'function') {
      showToast(`Context compacted (${data.compaction_mode || 'done'} · ${data.context_pct || 0}% utilization).`, 'success');
    }
  } catch (e) {
    if (typeof showToast === 'function') showToast(`Compact failed: ${e.message}`, 'error');
  }
};

async function handleWarRoomSlashCommand(rawText) {
  const text = (rawText || '').trim();
  if (!text.startsWith('/')) return false;
  hideWarRoomSlashPopover();

  const spaceIdx = text.indexOf(' ');
  const cmd = (spaceIdx === -1 ? text : text.slice(0, spaceIdx)).toLowerCase();
  const arg = (spaceIdx === -1 ? '' : text.slice(spaceIdx + 1)).trim();
  const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';

  if (cmd === '/compact') {
    await runWarRoomCompactSlash(arg);
    return true;
  }

  if (cmd === '/branch') {
    if (typeof openCreateBranchModal === 'function') {
      await openCreateBranchModal(null, '');
      const nameInput = document.getElementById('branch-create-name-input');
      if (nameInput && arg) nameInput.value = arg;
    }
    return true;
  }

  if (cmd === '/schedule') {
    if (typeof openWarRoomRemindersModal === 'function') openWarRoomRemindersModal();
    return true;
  }

  if (cmd === '/preflight') {
    if (typeof toggleWarRoomReviewPlan === 'function') toggleWarRoomReviewPlan();
    return true;
  }

  if (cmd === '/advise') {
    if (typeof runWarRoomAdvise === 'function') await runWarRoomAdvise();
    return true;
  }

  if (cmd === '/dispatch') {
    if (typeof openWarRoomDispatchModal === 'function') await openWarRoomDispatchModal(arg);
    return true;
  }

  if (cmd === '/pause') {
    if (activeMissionState.goal && activeMissionState.goal.status === 'running') {
      await controlWarRoomGoal('pause');
      if (typeof showToast === 'function') showToast('Autonomous /goal loop paused.', 'info');
    } else if (typeof handleWarRoomInterruptClick === 'function') {
      handleWarRoomInterruptClick();
    }
    return true;
  }

  if (cmd === '/plan') {
    let depth = 'fast';
    let cleanArg = arg;
    if (/^--deep\b/i.test(cleanArg)) {
      depth = 'deep';
      cleanArg = cleanArg.replace(/^--deep\b\s*/i, '').trim();
    }
    const { targetAgent, rest } = _extractLeadingSlashAgent(cleanArg);
    if (!rest) {
      openWarRoomRoadmapMapModal();
      setTimeout(() => {
        const leadSel = document.getElementById('mission-quick-lead');
        const depthSel = document.getElementById('mission-quick-plan-depth');
        if (leadSel && targetAgent && targetAgent !== 'everyone') leadSel.value = targetAgent;
        if (depthSel) depthSel.value = depth;
        document.getElementById('mission-quick-objective')?.focus();
      }, 60);
      return true;
    }
    await draftWarRoomPlanFromUI(rest, '', 10, targetAgent, 'milestone_gates', depth);
    return true;
  }

  if (cmd === '/goal') {
    let execStyle = 'sequential';
    let maxRounds = 10;
    let cleanArg = arg;
    const roundsMatch = cleanArg.match(/^--rounds(?:\s+(\d+))?\b\s*/i);
    if (roundsMatch) {
      execStyle = 'parallel_rounds';
      maxRounds = roundsMatch[1] ? Math.max(1, Math.min(25, parseInt(roundsMatch[1], 10))) : 8;
      cleanArg = cleanArg.slice(roundsMatch[0].length).trim();
    }
    const { targetAgent, rest } = _extractLeadingSlashAgent(cleanArg);
    if (!rest) {
      openWarRoomRoadmapMapModal();
      setTimeout(() => {
        if (execStyle === 'parallel_rounds') {
          const rBtn = document.querySelector('#modal-warroom-roadmap-map [data-exec-style-btn="parallel_rounds"]');
          if (rBtn) switchQuickMissionStyle('parallel_rounds', rBtn);
          const turnEl = document.getElementById('mission-quick-turns');
          if (turnEl) turnEl.value = String(maxRounds);
        } else {
          const leadSel = document.getElementById('mission-quick-lead');
          if (leadSel && targetAgent && targetAgent !== 'everyone') leadSel.value = targetAgent;
        }
        document.getElementById('mission-quick-objective')?.focus();
      }, 60);
      return true;
    }
    await startWarRoomGoalFromUI(
      rest,
      '',
      maxRounds,
      targetAgent,
      execStyle === 'parallel_rounds' ? 'full_auto' : 'milestone_gates',
      { execution_style: execStyle }
    );
    return true;
  }

  if (cmd === '/grill') {
    const { targetAgent, rest } = _extractLeadingSlashAgent(arg);
    const chosen = (targetAgent && targetAgent !== 'everyone') ? targetAgent : _resolveDefaultSlashLead();
    const topic = rest || 'the current mission in this War Room';
    return `@${chosen} Before executing any tools or edits on "${topic}", ask me 3–4 crisp multiple-choice clarifying questions to lock down scope, constraints, and acceptance criteria. Yield to @user once asked.`;
  }

  if (cmd === '/review') {
    const { targetAgent, rest } = _extractLeadingSlashAgent(arg);
    const targetPrefix = targetAgent ? `@${targetAgent}` : '@everyone';
    const focus = rest ? ` Focus specifically on: ${rest}.` : '';
    return `${targetPrefix} Perform a concise code & deliverable review of the latest outputs in deliverables/ and recent changes.${focus} Report only concrete bugs, regressions, or missing verifications with exact file paths.`;
  }

  return false;
}

// =========================================================================
// 3. Mission State, Plan Gate & Autonomous Goal API Controllers
// =========================================================================
window.loadWarRoomMissionState = async function(roomId = null) {
  const rid = roomId || (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) || 'general';
  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}/mission`);
    if (!res.ok) return;
    const data = await res.json();
    if (rid === ((typeof activeWarRoomId !== 'undefined' && activeWarRoomId) || 'general')) {
      activeMissionState = data;
      renderWarRoomMissionUI();
    }
  } catch (e) {
    console.warn('Failed to load mission state:', e);
  }
};

window.handleWarRoomMissionWsEvent = function(payload) {
  if (!payload || !payload.type) return;
  const rid = (payload.data && payload.data.room_id) || 'general';
  const curRid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) || 'general';
  if (rid !== curRid) return;

  if (payload.type === 'war_room_goal_updated' && payload.data) {
    activeMissionState.goal = payload.data.goal || activeMissionState.goal;
    activeMissionState.plan = payload.data.plan || activeMissionState.plan;
    renderWarRoomMissionUI();
  } else if (payload.type === 'war_room_context_updated') {
    loadWarRoomMissionState(curRid);
  } else if (payload.type === 'war_room_dispatch_updated') {
    if (typeof handleWarRoomDispatchWsEvent === 'function') handleWarRoomDispatchWsEvent(payload);
  }
};

window.toggleWarRoomMissionDrawer = function(forceState = null) {
  const drawer = document.getElementById('warroom-mission-drawer');
  if (!drawer) return;
  const nextOpen = forceState === null ? drawer.classList.contains('hidden') : Boolean(forceState);
  warRoomMissionDrawerOpen = nextOpen;
  drawer.classList.toggle('hidden', !nextOpen);

  // Keep layout uncluttered: close Files sidecar when Mission drawer opens
  if (nextOpen) {
    const filesSidecar = document.getElementById('warroom-files-sidecar');
    if (filesSidecar && !filesSidecar.classList.contains('hidden')) {
      filesSidecar.classList.add('hidden');
    }
    loadWarRoomMissionState();
    if (typeof refreshActiveWarRoomInspectorTab === 'function') {
      refreshActiveWarRoomInspectorTab();
    }
  }
  renderWarRoomMissionUI();
};

window.draftWarRoomPlanFromUI = async function(objective, verifyCmd = '', maxTurns = 10, leadAgent = null, autonomyMode = 'milestone_gates', draftDepth = 'fast') {
  const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  if (typeof showToast === 'function') {
    showToast(draftDepth === 'deep' ? `Deep Plan: asking @${leadAgent || 'Lead'} CLI to inspect files & plan…` : 'Drafting milestone roadmap (Fast Draft)…', 'info');
  }
  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}/plan/draft`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        objective,
        verify_cmd: verifyCmd,
        max_turns: Number(maxTurns) || 10,
        lead_agent: leadAgent || null,
        autonomy_mode: autonomyMode || 'milestone_gates',
        draft_depth: draftDepth || 'fast'
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    activeMissionState.goal = data.goal;
    activeMissionState.plan = data.plan;
    openWarRoomRoadmapMapModal();
    if (typeof showToast === 'function') showToast('Roadmap drafted — review and approve in Mission Roadmap.', 'success');
  } catch (e) {
    if (typeof showToast === 'function') showToast(`Plan draft failed: ${e.message}`, 'error');
  }
};

window.startWarRoomGoalFromUI = async function(objective, verifyCmd = '', maxTurns = 10, leadAgent = null, autonomyMode = 'milestone_gates', opts = {}) {
  const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  const execStyle = (opts && opts.execution_style === 'parallel_rounds') ? 'parallel_rounds' : 'sequential';
  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}/goal/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        objective,
        verify_cmd: verifyCmd,
        max_turns: Number(maxTurns) || (execStyle === 'parallel_rounds' ? 8 : 10),
        lead_agent: leadAgent || null,
        autonomy_mode: autonomyMode || (execStyle === 'parallel_rounds' ? 'full_auto' : 'milestone_gates'),
        execution_style: execStyle,
        state_cmd: (opts && opts.state_cmd) ? String(opts.state_cmd).trim() : '',
        stop_cmd: (opts && opts.stop_cmd) ? String(opts.stop_cmd).trim() : '',
        round_participants: (opts && Array.isArray(opts.round_participants)) ? opts.round_participants : null,
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    activeMissionState.goal = data.goal;
    activeMissionState.plan = data.plan;
    renderWarRoomMissionUI();
    if (typeof showToast === 'function') {
      const msg = execStyle === 'parallel_rounds'
        ? `Parallel Rounds started (${(data.goal?.round_participants || []).length || 'all'} agents · ${_autonomyLabel(data.goal?.autonomy_mode)}).`
        : `Goal started · Lead @${data.goal?.lead_agent || leadAgent || 'auto'} (${_autonomyLabel(data.goal?.autonomy_mode)}).`;
      showToast(msg, 'success');
    }
  } catch (e) {
    if (typeof showToast === 'function') showToast(`Goal start failed: ${e.message}`, 'error');
  }
};

window.controlWarRoomGoal = async function(action, milestoneId = null, extra = {}) {
  const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}/goal/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, milestone_id: milestoneId, ...extra })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    activeMissionState.goal = data.goal;
    activeMissionState.plan = data.plan;
    renderWarRoomMissionUI();
    if (action === 'set_autonomy' && typeof showToast === 'function') {
      showToast(`Autonomy set to ${_autonomyLabel(data.goal?.autonomy_mode)}`, 'info');
    }
  } catch (e) {
    if (typeof showToast === 'function') showToast(`Goal control error: ${e.message}`, 'error');
  }
};

window.setWarRoomGoalAutonomy = function(mode) {
  controlWarRoomGoal('set_autonomy', null, { autonomy_mode: mode });
};

function _getActiveMissionScope(triggerEl = null) {
  if (triggerEl && typeof triggerEl.closest === 'function') {
    const host = triggerEl.closest('#modal-warroom-roadmap-map, #warroom-mission-drawer-body');
    if (host) return host;
  }
  const modal = document.getElementById('modal-warroom-roadmap-map');
  if (modal && !modal.classList.contains('hidden')) return modal;
  const drawer = document.getElementById('warroom-mission-drawer-body');
  if (drawer) return drawer;
  return document;
}

function _collectEditedPlanSteps(scopeEl = null) {
  const scope = scopeEl || _getActiveMissionScope();
  const rows = Array.from(scope.querySelectorAll('.mission-plan-step-row'));
  return rows.map((row, idx) => {
    const titleEl = row.querySelector('.plan-step-title');
    const ownerEl = row.querySelector('.plan-step-owner');
    const dodEl = row.querySelector('.plan-step-dod');
    return {
      id: row.dataset.stepId || `m${idx + 1}`,
      title: titleEl ? titleEl.value.trim() : '',
      owner: ownerEl ? ownerEl.value.trim() : _resolveDefaultSlashLead(),
      dod: dodEl ? dodEl.value.trim() : '',
      branch_id: row.dataset.branchId || '',
      status: 'pending'
    };
  }).filter(s => s.title);
}

window.addMissionPlanStepRow = function(btn = null) {
  const plan = activeMissionState.plan;
  if (!plan) return;
  const scope = _getActiveMissionScope(btn);
  const currentSteps = _collectEditedPlanSteps(scope);
  const nextIdx = currentSteps.length + 1;
  currentSteps.push({ id: `m${nextIdx}`, title: '', owner: plan.lead_agent || _resolveDefaultSlashLead(), dod: '', branch_id: '', status: 'pending' });
  plan.steps = currentSteps;
  renderWarRoomMissionUI();
  const nextScope = _getActiveMissionScope();
  const inputs = nextScope.querySelectorAll('.plan-step-title');
  if (inputs.length) inputs[inputs.length - 1].focus();
};

window.removeMissionPlanStepRow = function(idx, btn = null) {
  const plan = activeMissionState.plan;
  if (!plan) return;
  const scope = _getActiveMissionScope(btn);
  const currentSteps = _collectEditedPlanSteps(scope);
  currentSteps.splice(idx, 1);
  plan.steps = currentSteps;
  renderWarRoomMissionUI();
};

window.approveMissionPlan = async function(mode = 'goal', btn = null) {
  const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  const scope = _getActiveMissionScope(btn);
  const steps = _collectEditedPlanSteps(scope);
  const isDrawer = scope && scope.id === 'warroom-mission-drawer-body';
  const pfx = isDrawer ? 'drawer-' : '';
  const verifyEl = scope.querySelector(`#${pfx}mission-plan-verify-input`) || document.getElementById('mission-plan-verify-input');
  const turnsEl = scope.querySelector(`#${pfx}mission-plan-turns-input`) || document.getElementById('mission-plan-turns-input');
  const autoEl = scope.querySelector(`#${pfx}mission-plan-autonomy-select`) || document.getElementById('mission-plan-autonomy-select');
  const leadEl = scope.querySelector(`#${pfx}mission-plan-lead-select`) || document.getElementById('mission-plan-lead-select');
  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}/plan/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'approve',
        mode,
        steps: steps.length ? steps : null,
        verify_cmd: verifyEl ? verifyEl.value.trim() : '',
        max_turns: turnsEl ? parseInt(turnsEl.value, 10) || 10 : 10,
        lead_agent: leadEl ? (leadEl.value || '').trim() || null : null,
        autonomy_mode: autoEl ? autoEl.value : 'milestone_gates'
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    activeMissionState.goal = data.goal;
    activeMissionState.plan = data.plan;
    renderWarRoomMissionUI();
    if (typeof showToast === 'function') {
      showToast(mode === 'goal' ? `Roadmap approved — /goal started (${_autonomyLabel(data.goal?.autonomy_mode)})!` : 'Roadmap approved.', 'success');
    }
  } catch (e) {
    if (typeof showToast === 'function') showToast(`Approve failed: ${e.message}`, 'error');
  }
};

window.rejectMissionPlan = async function() {
  const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  try {
    const res = await fetch(`/api/war-room/rooms/${encodeURIComponent(rid)}/plan/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'reject' })
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      activeMissionState.goal = data.goal;
      activeMissionState.plan = data.plan;
      renderWarRoomMissionUI();
    }
  } catch (_) {}
};

window.switchQuickMissionStyle = function(style, btn = null) {
  const scope = _getActiveMissionScope(btn);
  const isRounds = style === 'parallel_rounds';
  scope.dataset.quickExecStyle = isRounds ? 'parallel_rounds' : 'sequential';

  scope.querySelectorAll('[data-exec-style-btn]').forEach(b => {
    const active = b.getAttribute('data-exec-style-btn') === (isRounds ? 'parallel_rounds' : 'sequential');
    b.className = active
      ? 'flex-1 py-1 px-2 rounded-lg text-[11px] font-semibold bg-cyan-500/20 border border-cyan-500/50 text-cyan-200 cursor-pointer transition'
      : 'flex-1 py-1 px-2 rounded-lg text-[11px] font-medium bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.07] text-slate-400 hover:text-slate-200 cursor-pointer transition';
  });

  const isDrawer = scope && scope.id === 'warroom-mission-drawer-body';
  const pfx = isDrawer ? 'drawer-' : '';
  const leadWrap = scope.querySelector('[data-quick-lead-wrap]');
  const roundsHooks = scope.querySelector('[data-quick-rounds-hooks]');
  const seqVerify = scope.querySelector('[data-quick-seq-verify]');
  const planActions = scope.querySelectorAll('[data-quick-plan-only]');
  const capLbl = scope.querySelector('[data-quick-cap-label]');
  const runBtn = scope.querySelector('[data-quick-run-btn]');
  const descEl = scope.querySelector('[data-quick-style-desc]');
  const autoEl = scope.querySelector(`#${pfx}mission-quick-autonomy`);
  const turnEl = scope.querySelector(`#${pfx}mission-quick-turns`);

  if (leadWrap) leadWrap.classList.toggle('hidden', isRounds);
  if (roundsHooks) roundsHooks.classList.toggle('hidden', !isRounds);
  if (seqVerify) seqVerify.classList.toggle('hidden', isRounds);
  planActions.forEach(el => el.classList.toggle('hidden', isRounds));
  if (capLbl) capLbl.textContent = isRounds ? 'Rounds:' : 'Cap:';
  if (runBtn) runBtn.textContent = isRounds ? '⚡ Start Parallel Rounds' : 'Run /goal';
  if (descEl) {
    descEl.textContent = isRounds
      ? 'Every room agent executes in parallel each round (zero sudo) until the optional Stop Hook passes or max rounds complete.'
      : 'You stay Product Owner; your chosen Delivery Lead breaks work into milestones and tracks Definition of Done.';
  }
  if (autoEl) autoEl.value = isRounds ? 'full_auto' : 'milestone_gates';
  if (turnEl && ((isRounds && turnEl.value === '10') || (!isRounds && turnEl.value === '8'))) {
    turnEl.value = isRounds ? '8' : '10';
  }
};

window.submitQuickMissionForm = function(mode, btn = null) {
  const scope = _getActiveMissionScope(btn);
  const isDrawer = scope && scope.id === 'warroom-mission-drawer-body';
  const pfx = isDrawer ? 'drawer-' : '';
  const execStyle = scope?.dataset?.quickExecStyle === 'parallel_rounds' ? 'parallel_rounds' : 'sequential';
  const objEl = scope.querySelector(`#${pfx}mission-quick-objective`) || document.getElementById('mission-quick-objective');
  const verEl = scope.querySelector(`#${pfx}mission-quick-verify`) || document.getElementById('mission-quick-verify');
  const stateEl = scope.querySelector(`#${pfx}mission-quick-state-cmd`);
  const stopEl = scope.querySelector(`#${pfx}mission-quick-stop-cmd`);
  const turnEl = scope.querySelector(`#${pfx}mission-quick-turns`) || document.getElementById('mission-quick-turns');
  const leadEl = scope.querySelector(`#${pfx}mission-quick-lead`) || document.getElementById('mission-quick-lead');
  const autoEl = scope.querySelector(`#${pfx}mission-quick-autonomy`) || document.getElementById('mission-quick-autonomy');
  const depthEl = scope.querySelector(`#${pfx}mission-quick-plan-depth`) || document.getElementById('mission-quick-plan-depth');
  const obj = objEl ? objEl.value.trim() : '';
  if (!obj) {
    if (typeof showToast === 'function') showToast('Enter an objective first.', 'warning');
    objEl?.focus();
    return;
  }
  const verify = verEl ? verEl.value.trim() : '';
  const stateCmd = stateEl ? stateEl.value.trim() : '';
  const stopCmd = stopEl ? stopEl.value.trim() : '';
  const turns = turnEl ? parseInt(turnEl.value, 10) || (execStyle === 'parallel_rounds' ? 8 : 10) : 10;
  const lead = leadEl ? (leadEl.value || '').trim() || null : null;
  const autonomy = autoEl ? autoEl.value : (execStyle === 'parallel_rounds' ? 'full_auto' : 'milestone_gates');
  const depth = depthEl ? depthEl.value : 'fast';
  if (mode === 'plan' && execStyle !== 'parallel_rounds') {
    draftWarRoomPlanFromUI(obj, verify, turns, lead, autonomy, depth);
  } else {
    startWarRoomGoalFromUI(obj, verify, turns, lead, autonomy, {
      execution_style: execStyle,
      state_cmd: stateCmd,
      stop_cmd: stopCmd,
    });
  }
};

// =========================================================================
// 4. Visual Milestone Roadmap Strip + Lean Delivery Mission Drawer (BL-WAR-68)
// =========================================================================
function _renderRoadmapStepperHtml(milestones) {
  if (!Array.isArray(milestones) || !milestones.length) return '';
  return milestones.map((m, idx) => {
    const done = m.status === 'done';
    const active = m.status === 'in_progress';
    const failed = m.status === 'failed';
    const pillCls = done
      ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-200'
      : (active ? 'bg-cyan-950/60 border-cyan-400/60 text-cyan-100 shadow-sm'
      : (failed ? 'bg-rose-950/60 border-rose-500/50 text-rose-200'
      : 'bg-[#090b0f] border-white/[0.08] text-slate-400'));
    const dot = done ? '<span class="text-emerald-400 font-bold">✓</span>'
      : (active ? '<span class="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse"></span>'
      : (failed ? '<span class="text-rose-400 font-bold">!</span>'
      : '<span class="text-slate-600">○</span>'));
    const arrow = idx < milestones.length - 1 ? '<span class="text-slate-600 text-[10px] shrink-0 select-none">→</span>' : '';
    const shortTitle = String(m.title || `Step ${idx + 1}`);
    const truncTitle = shortTitle.length > 34 ? shortTitle.slice(0, 33) + '…' : shortTitle;
    return `
      <button type="button" onclick="toggleWarRoomMissionDrawer(true)" class="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border text-[10.5px] shrink-0 transition hover:brightness-110 cursor-pointer ${pillCls}" title="${_escMission(shortTitle)}${m.dod ? ` · DoD: ${_escMission(m.dod)}` : ''} (@${_escMission(m.owner || 'Lead')})">
        ${dot}
        <span class="font-mono text-[9.5px] opacity-75">M${idx + 1}</span>
        <span class="font-medium max-w-[165px] truncate">${_escMission(truncTitle)}</span>
        <span class="text-[9px] font-mono px-1 rounded bg-black/30 opacity-80">@${_escMission(m.owner || 'Lead')}</span>
      </button>${arrow}`;
  }).join('');
}

function renderWarRoomMissionUI() {
  const goal = activeMissionState.goal || { status: 'idle', milestones: [] };
  const plan = activeMissionState.plan || { status: 'none', steps: [] };
  const ctxPct = Number(activeMissionState.context_pct || 0);

  const ms = goal.milestones || [];
  const doneCount = ms.filter(m => m.status === 'done').length;
  // Client-side belt-and-suspenders truthfulness guard
  let goalStatus = String(goal.status || 'idle').toLowerCase();
  if (goalStatus === 'completed' && ms.length > 0 && doneCount < ms.length) {
    goalStatus = 'paused';
  }
  const planPending = plan.status === 'awaiting_approval';
  const goalVisible = goalStatus === 'running' || goalStatus === 'paused' || goalStatus === 'completed';

  // Header indicator dot (shown ONLY when Goal active/paused or Plan awaiting approval)
  const dot = document.getElementById('warroom-mission-dot');
  if (dot) {
    if (goalStatus === 'running') {
      dot.className = 'absolute -top-1 -right-1 w-2 h-2 rounded-full bg-emerald-400 border border-[#090b0f] animate-pulse';
    } else if (planPending || goalStatus === 'paused') {
      dot.className = 'absolute -top-1 -right-1 w-2 h-2 rounded-full bg-amber-400 border border-[#090b0f] animate-pulse';
    } else {
      dot.className = 'hidden';
    }
  }

  // Context pill inside Inspector Context tab
  const ctxPill = document.getElementById('mission-drawer-ctx-pill');
  if (ctxPill) {
    ctxPill.textContent = `${ctxPct}%`;
    ctxPill.className = `font-mono ${ctxPct >= 75 ? 'text-amber-300' : 'opacity-75'}`;
  }

  // Visual Milestone Roadmap Strip in Main Room (hidden when idle so chat stays 100% uncluttered!)
  const strip = document.getElementById('warroom-goal-strip');
  if (strip) {
    if (!goalVisible && !planPending) {
      strip.classList.add('hidden');
    } else {
      strip.classList.remove('hidden');
      const badgeEl = document.getElementById('goal-strip-badge');
      const leadPill = document.getElementById('goal-strip-lead-pill');
      const objEl = document.getElementById('goal-strip-objective');
      const progEl = document.getElementById('goal-strip-progress');
      const actEl = document.getElementById('goal-strip-actions');
      const roadmapEl = document.getElementById('goal-strip-roadmap');

      if (planPending && goalStatus !== 'running') {
        strip.className = 'mt-1 px-2.5 py-1 rounded-lg bg-[#111520] border border-cyan-500/30 flex items-center justify-between gap-2 shrink-0 text-xs';
        if (badgeEl) {
          badgeEl.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse"></span><span>ROADMAP READY</span>';
          badgeEl.className = 'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 font-mono text-[9.5px] font-semibold shrink-0';
        }
        if (leadPill) {
          leadPill.textContent = `@${plan.lead_agent || _resolveDefaultSlashLead()}`;
          leadPill.classList.remove('hidden');
        }
        if (objEl) objEl.textContent = plan.objective || 'Review drafted roadmap';
        if (progEl) progEl.textContent = `${(plan.steps || []).length} milestones · ${_autonomyLabel(plan.autonomy_mode)}`;
        if (actEl) {
          actEl.innerHTML = `
            <button type="button" onclick="openWarRoomRoadmapMapModal()" class="px-2.5 py-0.5 rounded-lg bg-cyan-600/90 hover:bg-cyan-500 text-white text-[11px] font-semibold cursor-pointer transition">Review &amp; Approve</button>
            <button type="button" onclick="rejectMissionPlan()" class="px-1.5 py-0.5 rounded bg-white/[0.04] hover:bg-white/[0.08] text-slate-400 hover:text-white text-[11px] cursor-pointer transition">✕</button>`;
        }
      } else {
        const isRunning = goalStatus === 'running';
        const isPaused = goalStatus === 'paused';
        const isCompleted = goalStatus === 'completed';
        const isParallelRounds = goal.execution_style === 'parallel_rounds';
        const gateType = String(goal.pause_gate_type || '');
        const leadName = goal.lead_agent || (ms[0] && ms[0].owner) || _resolveDefaultSlashLead();
        const resumeLabel = gateType === 'round'
          ? '▶ Next Round'
          : (gateType === 'milestone' ? '▶ Next Milestone' : (gateType === 'copilot' ? '▶ Next Step' : '▶ Resume'));
        const pausedBadgeText = gateType === 'round'
          ? 'ROUND GATE'
          : (gateType === 'milestone' ? 'MILESTONE GATE' : (gateType === 'copilot' ? 'CO-PILOT GATE' : 'PAUSED'));

        strip.className = `mt-1 px-2.5 py-1 rounded-lg bg-[#10151e] border ${isRunning ? 'border-emerald-500/30' : (isPaused ? 'border-amber-500/35' : 'border-white/[0.1]')} flex items-center justify-between gap-2 shrink-0 text-xs`;
        if (badgeEl) {
          badgeEl.className = `inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full font-mono text-[9.5px] font-semibold shrink-0 border ${
            isRunning ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
            : (isPaused ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
            : 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300')
          }`;
          badgeEl.innerHTML = isRunning
            ? `<span class="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span><span>${isParallelRounds ? 'ROUNDS LIVE' : 'GOAL LIVE'}</span>`
            : (isPaused ? `<span class="w-1.5 h-1.5 rounded-full bg-amber-400"></span><span>${pausedBadgeText}</span>` : `<span>✓ ${isParallelRounds ? 'ROUNDS DONE' : 'GOAL DONE'}</span>`);
        }
        if (leadPill) {
          leadPill.textContent = isParallelRounds
            ? `⚡ ${(goal.round_participants || []).length || 'All'} Agents`
            : `@${leadName}`;
          leadPill.title = isParallelRounds
            ? `Parallel Rounds · Autonomy: ${_autonomyLabel(goal.autonomy_mode)}`
            : `Delivery Lead: @${leadName} · Autonomy: ${_autonomyLabel(goal.autonomy_mode)}`;
          leadPill.classList.remove('hidden');
        }
        if (objEl) objEl.textContent = goal.objective || '';
        if (progEl) progEl.textContent = isParallelRounds
          ? `R${goal.turns_used || 0}/${goal.max_turns || 8}`
          : `${doneCount}/${ms.length} · T${goal.turns_used || 0}/${goal.max_turns || 10}`;
        if (actEl) {
          actEl.innerHTML = `
            <button type="button" onclick="openWarRoomRoadmapMapModal()" class="px-2.5 py-0.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 border border-cyan-500/40 text-[11px] font-semibold cursor-pointer transition" title="Open full Mission Roadmap, Parallel Branch Graph & Controls">Roadmap</button>
            ${isRunning ? `<button type="button" onclick="controlWarRoomGoal('pause')" class="px-2 py-0.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 border border-white/[0.1] text-[11px] font-medium cursor-pointer transition">Pause</button>` : ''}
            ${isPaused ? `<button type="button" onclick="controlWarRoomGoal('resume')" class="px-2.5 py-0.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold cursor-pointer transition">${resumeLabel}</button>` : ''}
            ${isCompleted ? `<button type="button" onclick="controlWarRoomGoal('reset')" class="px-2 py-0.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-400 hover:text-white text-[11px] cursor-pointer transition">Clear</button>` : ''}`;
        }
      }
    }
  }

  // Collapsible Mission Drawer Body
  if (typeof window.renderWarRoomDispatchStrip === 'function') window.renderWarRoomDispatchStrip();
  const body = document.getElementById('warroom-mission-drawer-body');
  if (!body) return;
  let html = '';

  // Section A: Drafted Plan Approval Gate
  if (planPending) {
    const stepsHtml = (plan.steps || []).map((st, idx) => `
      <div class="mission-plan-step-row p-2 rounded-xl bg-[#090b0f] border border-white/[0.07] space-y-1.5" data-step-id="${_escMission(st.id || `m${idx+1}`)}" data-branch-id="${_escMission(st.branch_id || '')}">
        <div class="flex items-start gap-1.5">
          <span class="text-[10px] font-mono text-cyan-400 font-bold w-5 pt-1.5 shrink-0">M${idx + 1}</span>
          <textarea rows="2" class="plan-step-title flex-1 min-w-0 bg-[#11151f] border border-white/[0.09] focus:border-cyan-500/60 rounded-lg px-2 py-1 text-[11.5px] text-slate-100 outline-none resize-none leading-snug custom-scrollbar" placeholder="Milestone deliverable...">${_escMission(st.title)}</textarea>
          <select class="plan-step-owner w-24 mt-0.5 bg-[#11151f] border border-white/[0.08] rounded-lg px-1.5 py-1 text-[10px] font-mono text-cyan-300 outline-none cursor-pointer shrink-0" title="Milestone owner">${_buildRoomAgentOptionsHtml(st.owner || plan.lead_agent || _resolveDefaultSlashLead(), false)}</select>
          <button type="button" onclick="removeMissionPlanStepRow(${idx}, this)" class="text-slate-500 hover:text-rose-400 px-1 pt-1 cursor-pointer shrink-0" title="Remove milestone">✕</button>
        </div>
        <div class="pl-6">
          <input type="text" class="plan-step-dod w-full bg-[#11151f] border border-white/[0.06] focus:border-emerald-500/50 rounded-lg px-2 py-1 text-[10.5px] font-mono text-slate-300 placeholder-slate-500 outline-none" value="${_escMission(st.dod || '')}" placeholder="Definition of Done (optional, e.g. playable index.html verified)" />
        </div>
      </div>`).join('');

    html += `
      <div class="rounded-xl bg-[#11151f] border border-cyan-500/30 p-3 space-y-2.5">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[10px] font-mono uppercase tracking-wider font-semibold text-cyan-300">Roadmap Approval Gate</span>
          <span class="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-white/[0.05] border border-white/[0.08] ${plan.draft_mode === 'deep_cli' ? 'text-emerald-300' : 'text-amber-300'}">${_escMission(plan.draft_label || (plan.draft_mode === 'deep_cli' ? 'Deep Plan (CLI)' : (plan.draft_mode === 'deterministic' ? 'Template Draft' : 'Fast Draft (LLM)')))}</span>
        </div>
        <p class="text-xs text-white font-medium leading-snug">${_escMission(plan.objective)}</p>
        <div class="flex flex-wrap items-center gap-1.5">
          <label class="text-[10px] font-mono text-slate-400">Lead:</label>
          <select id="drawer-mission-plan-lead-select" class="bg-[#090b0f] border border-white/[0.08] rounded-lg px-2 py-1 text-[10.5px] font-mono text-cyan-300 outline-none cursor-pointer">${_buildRoomAgentOptionsHtml(plan.lead_agent || _resolveDefaultSlashLead(), false)}</select>
          <label class="text-[10px] font-mono text-slate-400 ml-1">Autonomy:</label>
          ${_buildAutonomySelectHtml('drawer-mission-plan-autonomy-select', plan.autonomy_mode || 'milestone_gates')}
        </div>
        <div class="space-y-1.5">${stepsHtml}</div>
        <button type="button" onclick="addMissionPlanStepRow(this)" class="text-[11px] font-mono text-cyan-300 hover:text-cyan-200 cursor-pointer">+ Add milestone</button>
        <div class="grid grid-cols-3 gap-1.5 pt-1 border-t border-white/[0.06]">
          <input id="drawer-mission-plan-verify-input" type="text" value="${_escMission(plan.verify_cmd || '')}" placeholder="Verify cmd (optional)" class="col-span-2 bg-[#090b0f] border border-white/[0.08] rounded-lg px-2 py-1 text-[10.5px] font-mono text-slate-200 placeholder-slate-500 outline-none" />
          <input id="drawer-mission-plan-turns-input" type="number" min="1" max="25" value="${Number(plan.max_turns || 10)}" title="Max turns budget" class="bg-[#090b0f] border border-white/[0.08] rounded-lg px-2 py-1 text-[10.5px] font-mono text-slate-200 outline-none text-center" />
        </div>
        <div class="flex items-center gap-1.5 pt-1">
          <button type="button" onclick="approveMissionPlan('goal', this)" class="flex-1 py-1.5 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11.5px] font-semibold cursor-pointer transition">Approve &amp; Start Goal</button>
          <button type="button" onclick="rejectMissionPlan()" class="py-1.5 px-2.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] text-slate-300 border border-white/[0.08] text-[11px] cursor-pointer transition">Dismiss</button>
        </div>
      </div>`;
  }

  // Section B: Active / Paused / Completed Goal Roadmap (Auto-tracked by Delivery Lead)
  if (goal.objective && goalStatus !== 'idle') {
    const pct = ms.length ? Math.round((doneCount / ms.length) * 100) : (goalStatus === 'completed' ? 100 : 0);
    const leadName = goal.lead_agent || (ms[0] && ms[0].owner) || _resolveDefaultSlashLead();
    const gateType = String(goal.pause_gate_type || '');
    const resumeBtnLabel = gateType === 'milestone' ? '▶ Next Milestone' : (gateType === 'copilot' ? '▶ Next Step' : '▶ Resume');

    const msHtml = ms.map((m, idx) => {
      const done = m.status === 'done';
      const active = m.status === 'in_progress';
      const failed = m.status === 'failed';
      const statusLabel = done ? 'DONE' : (active ? 'ACTIVE' : (failed ? 'FAILED' : 'QUEUED'));
      const statusCls = done
        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
        : (active ? 'bg-cyan-500/15 text-cyan-300 border-cyan-400/50'
        : (failed ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
        : 'bg-white/[0.04] text-slate-400 border-white/[0.08]'));
      const branchBtn = m.branch_id
        ? `<button type="button" onclick="if(typeof _openBranchTabById==='function') _openBranchTabById('${_escMission(m.branch_id)}')" class="px-1.5 py-0.5 rounded bg-cyan-950/60 border border-cyan-500/35 text-cyan-300 hover:text-white text-[9.5px] font-mono cursor-pointer">🌿 Branch</button>`
        : '';
      return `
        <div class="group px-2.5 py-2 rounded-xl border transition space-y-1 ${
          active ? 'bg-cyan-950/25 border-cyan-500/40' : 'bg-[#090b0f] border-white/[0.07]'
        }">
          <div class="flex items-start gap-2">
            <span class="mt-0.5 px-1.5 py-0.5 rounded border text-[9px] font-mono font-bold shrink-0 ${statusCls}">${done ? '✓ ' : (active ? '● ' : (failed ? '! ' : ''))}${statusLabel}</span>
            <div class="flex-1 min-w-0">
              <div class="text-[11.5px] leading-snug ${done ? 'text-slate-400 line-through' : 'text-slate-100 font-medium'}"><span class="font-mono text-[10px] text-slate-500 mr-1">M${idx + 1}</span>${_escMission(m.title)}</div>
              ${m.dod ? `<div class="text-[10px] font-mono text-slate-400 mt-0.5">DoD: ${_escMission(m.dod)}</div>` : ''}
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <span class="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-white/[0.04] text-cyan-300">@${_escMission(m.owner || leadName)}</span>
              ${branchBtn}
              <button type="button" onclick="controlWarRoomGoal('toggle_milestone', '${_escMission(m.id)}')" class="opacity-0 group-hover:opacity-100 px-1.5 py-0.5 rounded bg-white/[0.05] hover:bg-white/[0.12] text-[9.5px] font-mono text-slate-300 transition cursor-pointer" title="Auto-tracked by Delivery Lead — click only to manually override">${done ? 'Undo' : 'Mark ✓'}</button>
            </div>
          </div>
        </div>`;
    }).join('');

    html += `
      <div class="rounded-xl bg-[#11151f] border border-white/[0.08] p-3 space-y-2.5">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center gap-1.5">
            <span class="text-[10px] font-mono uppercase tracking-wider font-semibold text-emerald-300">Delivery Lead</span>
            <span class="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-[10px] font-mono text-cyan-200 font-semibold">👑 @${_escMission(leadName)}</span>
          </div>
          <span class="text-[10px] font-mono text-slate-400">Turn ${goal.turns_used || 0} / ${goal.max_turns || 10}</span>
        </div>
        <p class="text-xs text-white font-semibold leading-snug">${_escMission(goal.objective)}</p>
        <div class="flex items-center justify-between gap-2">
          <span class="text-[10px] font-mono text-slate-400">Autonomy Dial:</span>
          ${_buildAutonomySelectHtml('', goal.autonomy_mode || 'milestone_gates', 'setWarRoomGoalAutonomy(this.value)')}
        </div>
        <div class="space-y-1">
          <div class="flex items-center justify-between text-[10.5px] font-mono text-slate-400">
            <span>${doneCount} / ${ms.length} Milestones</span>
            <span>${pct}%</span>
          </div>
          <div class="mission-progress-track"><div class="mission-progress-fill" style="width:${pct}%"></div></div>
        </div>
        ${goal.verify_cmd ? `<div class="text-[10px] font-mono px-2 py-1 rounded-lg bg-[#090b0f] border border-white/[0.07] text-slate-300 truncate" title="${_escMission(goal.verify_cmd)}">Verify: <span class="text-cyan-300">${_escMission(goal.verify_cmd)}</span></div>` : ''}
        ${goal.pause_reason ? `<div class="text-[10.5px] px-2.5 py-1.5 rounded-lg bg-amber-950/35 border border-amber-500/30 text-amber-200 leading-snug">${_escMission(goal.pause_reason)}</div>` : ''}
        <div class="flex items-center gap-1.5 pt-0.5">
          ${goalStatus === 'running' ? `<button type="button" onclick="controlWarRoomGoal('pause')" class="flex-1 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-white text-[11px] font-medium cursor-pointer">Pause</button>` : ''}
          ${goalStatus === 'paused' ? `<button type="button" onclick="controlWarRoomGoal('resume')" class="flex-1 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold cursor-pointer">${resumeBtnLabel}</button>` : ''}
          ${(goalStatus === 'running' || goalStatus === 'paused') ? `<button type="button" onclick="controlWarRoomGoal('stop')" class="py-1 px-2.5 rounded-lg bg-rose-950/70 hover:bg-rose-900 text-rose-200 border border-rose-500/35 text-[11px] cursor-pointer">Stop</button>` : ''}
          ${(goalStatus === 'completed' || goalStatus === 'stopped' || goalStatus === 'failed') ? `<button type="button" onclick="controlWarRoomGoal('reset')" class="flex-1 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 text-[11px] cursor-pointer">New Mission</button>` : ''}
        </div>
      </div>
      ${ms.length ? `<div class="space-y-1.5"><div class="flex items-center justify-between px-1"><span class="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-semibold">Milestone Roadmap</span><span class="text-[9.5px] text-slate-500">Auto-tracked by @${_escMission(leadName)}</span></div>${msHtml}</div>` : ''}`;
  }

  // Section C: Clean Quick-Start Form (when no active goal or pending plan)
  if (!planPending && (!goal.objective || goalStatus === 'idle' || goalStatus === 'stopped' || goalStatus === 'completed')) {
    html += `
      <div class="rounded-xl bg-[#11151f] border border-white/[0.08] p-3 space-y-2.5">
        <div class="text-[10px] font-mono uppercase tracking-wider font-semibold text-slate-400">Start Roadmap (/plan) or Goal (/goal)</div>
        <textarea id="drawer-mission-quick-objective" rows="3" placeholder="What do you want built? (You stay Product Owner; your Delivery Lead drives the milestones)..." class="w-full bg-[#090b0f] border border-white/[0.09] focus:border-cyan-500/60 rounded-xl p-2.5 text-xs text-slate-100 placeholder-slate-500 outline-none resize-none"></textarea>
        <div class="grid grid-cols-2 gap-1.5">
          <div class="flex items-center gap-1 min-w-0">
            <label for="drawer-mission-quick-lead" class="text-[10px] font-mono text-slate-400 shrink-0">Lead:</label>
            <select id="drawer-mission-quick-lead" class="flex-1 min-w-0 bg-[#090b0f] border border-white/[0.08] rounded-lg px-2 py-1 text-[10.5px] font-mono text-cyan-300 outline-none cursor-pointer" title="Delivery Lead agent">${_buildRoomAgentOptionsHtml(_resolveDefaultSlashLead(), false)}</select>
          </div>
          <div class="flex items-center gap-1 min-w-0">
            <label for="drawer-mission-quick-autonomy" class="text-[10px] font-mono text-slate-400 shrink-0">Mode:</label>
            ${_buildAutonomySelectHtml('drawer-mission-quick-autonomy', 'milestone_gates')}
          </div>
        </div>
        <div class="flex items-center gap-1.5">
          <input id="drawer-mission-quick-verify" type="text" placeholder="Verify cmd (optional, e.g. pytest)" class="flex-1 min-w-0 bg-[#090b0f] border border-white/[0.08] rounded-lg px-2 py-1.5 text-[10.5px] font-mono text-slate-200 placeholder-slate-500 outline-none" />
          <input id="drawer-mission-quick-turns" type="number" min="1" max="25" value="10" title="Max turn budget (default 10)" class="w-14 bg-[#090b0f] border border-white/[0.08] rounded-lg px-2 py-1.5 text-[10.5px] font-mono text-slate-200 outline-none text-center" />
        </div>
        <div class="flex items-center gap-1.5">
          <select id="drawer-mission-quick-plan-depth" class="bg-[#090b0f] border border-white/[0.08] rounded-lg px-1.5 py-1.5 text-[10px] font-mono text-amber-200 outline-none cursor-pointer" title="Fast Draft uses Dispatcher LLM (~2s); Deep Plan runs real @Lead CLI read-only to inspect files">
            <option value="fast" selected>⚡ Fast Draft</option>
            <option value="deep">🧠 Deep Plan (CLI)</option>
          </select>
          <button type="button" onclick="submitQuickMissionForm('plan', this)" class="flex-1 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.11] text-cyan-200 border border-cyan-500/30 text-[11px] font-semibold cursor-pointer transition">Draft /plan</button>
          <button type="button" onclick="submitQuickMissionForm('goal', this)" class="flex-1 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold cursor-pointer transition">Run /goal</button>
        </div>
        <p class="text-[10px] text-slate-500 leading-relaxed">Guardrails: Milestones only mark Done when verified · turn cap + 2-strike auto-pause ON.</p>
      </div>`;
  }

  body.innerHTML = html;

  // Live-sync unified Roadmap Modal if currently open (without clobbering active typing)
  const rmModal = document.getElementById('modal-warroom-roadmap-map');
  if (rmModal && !rmModal.classList.contains('hidden')) {
    const activeTag = document.activeElement ? document.activeElement.tagName : '';
    if (!['INPUT', 'TEXTAREA', 'SELECT'].includes(activeTag) || !rmModal.contains(document.activeElement)) {
      _refreshRoadmapModalBody();
    }
  } else if (typeof _broadcastRoadmapPopout === 'function') {
    _broadcastRoadmapPopout();
  }
}

// =========================================================================
// 5. Unified Full-Screen Mission Roadmap & Parallel Branch Graph (BL-WAR-71)
// =========================================================================
window._roadmapGraphNodes = {};
window._roadmapGraphFitMode = true;
let _roadmapSelectedNodeKey = '';
let _roadmapPopoutChannel = null;
try {
  if (typeof BroadcastChannel !== 'undefined') {
    _roadmapPopoutChannel = new BroadcastChannel('nexusdesk_roadmap_sync');
  }
} catch (_) {}

window.toggleRoadmapGraphFit = function(btn) {
  window._roadmapGraphFitMode = !window._roadmapGraphFitMode;
  if (btn) btn.textContent = window._roadmapGraphFitMode ? '100% Zoom' : 'Fit View';
  const svg = document.getElementById('roadmap-graph-svg');
  if (svg) {
    const w = svg.getAttribute('data-nat-w');
    const h = svg.getAttribute('data-nat-h');
    if (window._roadmapGraphFitMode) {
      svg.style.width = '100%';
      svg.style.height = 'auto';
      svg.style.maxHeight = '100%';
      svg.removeAttribute('width');
      svg.removeAttribute('height');
    } else {
      svg.style.width = w + 'px';
      svg.style.height = h + 'px';
      svg.style.maxHeight = 'none';
      svg.setAttribute('width', w);
      svg.setAttribute('height', h);
    }
  }
};

window.copyRoadmapFullBrief = async function(btn) {
  const txt = (activeMissionState && activeMissionState.goal && activeMissionState.goal.objective)
    ? String(activeMissionState.goal.objective).trim()
    : (document.getElementById('roadmap-full-brief-text')?.textContent || '').trim();
  if (!txt) return;
  try {
    await navigator.clipboard.writeText(txt);
  } catch (_) {
    const ta = document.createElement('textarea');
    ta.value = txt;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (__) {}
    ta.remove();
  }
  if (btn) {
    const orig = btn.innerHTML;
    btn.innerHTML = '✓ Copied';
    btn.classList.add('text-emerald-300', 'border-emerald-500/40');
    setTimeout(() => {
      btn.innerHTML = orig;
      btn.classList.remove('text-emerald-300', 'border-emerald-500/40');
    }, 1400);
  }
  if (typeof showToast === 'function') showToast('Objective brief copied.', 'success');
};

window.toggleRoadmapFullBrief = function(btn) {
  const el = document.getElementById('roadmap-full-brief-box');
  if (!el) return;
  const open = el.classList.toggle('hidden') === false;
  if (btn) btn.textContent = open ? 'Hide brief ▴' : 'Full brief ▾';
};

window.toggleRoadmapPauseReason = function(btn) {
  const el = document.getElementById('roadmap-pause-detail-box');
  if (!el) return;
  const open = el.classList.toggle('hidden') === false;
  if (btn) btn.textContent = open ? 'Gate note ▴' : 'Gate note ▾';
};

window.toggleRoadmapInspectorExpand = function(el) {
  if (!el) return;
  el.classList.toggle('truncate');
};

window.toggleRoadmapReviseForm = function(msId) {
  const box = document.getElementById('roadmap-revise-inline-box');
  if (!box) return;
  const show = box.classList.toggle('hidden') === false;
  if (show) {
    box.dataset.msId = msId || '';
    const inp = document.getElementById('roadmap-revise-input');
    if (inp) { inp.value = ''; inp.focus(); }
  }
};

window.submitRoadmapMilestoneRevision = async function() {
  const box = document.getElementById('roadmap-revise-inline-box');
  const inp = document.getElementById('roadmap-revise-input');
  const msId = box ? box.dataset.msId : '';
  const fb = inp ? inp.value.trim() : '';
  if (!msId || !fb) {
    if (typeof showToast === 'function') showToast('Enter what you want revised first.', 'warning');
    return;
  }
  await controlWarRoomGoal('revise_milestone', msId, { feedback: fb });
  if (typeof showToast === 'function') showToast(`Revising ${msId.toUpperCase()} with your feedback…`, 'success');
  if (box) box.classList.add('hidden');
  _refreshRoadmapModalBody();
};

window.selectRoadmapGraphNode = function(nodeKey) {
  _roadmapSelectedNodeKey = nodeKey;
  const data = window._roadmapGraphNodes && window._roadmapGraphNodes[nodeKey];
  const insp = document.getElementById('roadmap-graph-inspector');
  if (!data || !insp) return;

  // Highlight selected SVG rect ring
  document.querySelectorAll('#modal-warroom-roadmap-map [data-rm-node]').forEach(g => {
    const isSel = g.getAttribute('data-rm-node') === nodeKey;
    const rect = g.querySelector('rect');
    if (rect) rect.setAttribute('stroke-width', isSel ? '2.8' : '1.8');
  });

  const goal = activeMissionState.goal || { status: 'idle', milestones: [] };
  const goalStatus = String(goal.status || 'idle').toLowerCase();
  const isRunning = goalStatus === 'running';
  const isPaused = goalStatus === 'paused';
  const isCompleted = goalStatus === 'completed';
  const gateType = String(goal.pause_gate_type || '');
  const resumeLabel = gateType === 'round'
    ? '▶ Next Round'
    : (gateType === 'milestone' ? '▶ Next Milestone' : (gateType === 'copilot' ? '▶ Next Step' : '▶ Resume'));

  const badgeColors = {
    done: 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300',
    merged: 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300',
    active: 'bg-cyan-500/15 border-cyan-400/50 text-cyan-300',
    live: 'bg-cyan-500/15 border-cyan-400/50 text-cyan-300',
    failed: 'bg-rose-500/15 border-rose-500/40 text-rose-300',
    open: 'bg-white/[0.06] border-white/15 text-slate-200',
    queued: 'bg-white/[0.06] border-white/15 text-slate-300',
  };
  const cls = badgeColors[data.state] || badgeColors.queued;
  const archivedHint = data.archived ? ' <span class="text-slate-500">(archived)</span>' : '';

  let actionBtns = '';
  if (data.tabId) {
    actionBtns = `<button type="button" onclick="closeWarRoomRoadmapMapModal(); activateConsoleTab('${_escMission(data.tabId)}')" class="px-2.5 py-1 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-[11px] font-semibold cursor-pointer shrink-0">Open Branch →</button>`;
  } else {
    const safeMsId = _escMission(data.msId || '');
    actionBtns = `
      ${safeMsId ? `<button type="button" onclick="toggleRoadmapReviseForm('${safeMsId}')" class="px-2 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 text-[11px] font-semibold cursor-pointer transition shrink-0">✏️ Revise ${_escMission(data.code)}</button>` : ''}
      ${isPaused ? `<button type="button" onclick="controlWarRoomGoal('resume')" class="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold cursor-pointer transition shrink-0">${resumeLabel}</button>` : ''}
      ${isRunning ? `<button type="button" onclick="controlWarRoomGoal('pause')" class="px-2.5 py-1 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] border border-white/15 text-white text-[11px] font-semibold cursor-pointer transition shrink-0">Pause</button>` : ''}
      ${(isRunning || isPaused) ? `<button type="button" onclick="controlWarRoomGoal('stop')" class="px-2 py-1 rounded-lg bg-rose-950/70 hover:bg-rose-900 border border-rose-500/40 text-rose-200 text-[11px] font-semibold cursor-pointer transition shrink-0">⏹ Stop</button>` : ''}
      ${(isCompleted || goalStatus === 'stopped' || goalStatus === 'failed') ? `<button type="button" onclick="controlWarRoomGoal('reset')" class="px-2 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-slate-200 text-[11px] font-semibold cursor-pointer transition shrink-0">New Mission</button>` : ''}`;
  }

  insp.innerHTML = `
    <div class="space-y-1.5">
      <div class="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2">
        <div class="min-w-0 flex-1 flex items-center gap-1.5 overflow-hidden">
          <span class="px-1.5 py-0.5 rounded border text-[9px] font-mono font-bold uppercase shrink-0 ${cls}">${_escMission(data.badge)}${archivedHint}</span>
          <span class="text-[10.5px] font-mono font-bold text-slate-400 shrink-0">${_escMission(data.code)}</span>
          ${data.owner ? `<span class="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/[0.05] text-cyan-300 shrink-0">@${_escMission(data.owner)}</span>` : ''}
          <span onclick="toggleRoadmapInspectorExpand(this)" title="Click to expand/collapse" class="text-xs font-semibold text-white truncate cursor-pointer min-w-0 flex-1">${_escMission(data.title)}</span>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">${actionBtns}</div>
      </div>
      ${data.dod ? `<div onclick="toggleRoadmapInspectorExpand(this)" title="Click to expand/collapse" class="text-[10.5px] font-mono text-slate-300 truncate cursor-pointer"><span class="text-emerald-400 font-semibold">DoD:</span> ${_escMission(data.dod)}</div>` : ''}
      <div id="roadmap-revise-inline-box" class="hidden pt-1.5 border-t border-amber-500/25 flex flex-wrap sm:flex-nowrap items-center gap-1.5">
        <span class="text-[10px] font-mono font-bold text-amber-300 shrink-0">✏️ Revise ${_escMission(data.code)}:</span>
        <input id="roadmap-revise-input" type="text" placeholder="Tell @${_escMission(data.owner || 'Lead')} what to fix or change..." onkeydown="if(event.key==='Enter'){event.preventDefault();submitRoadmapMilestoneRevision();}" class="flex-1 min-w-0 bg-[#090b0f] border border-amber-500/40 focus:border-amber-400 rounded-lg px-2 py-1 text-[11.5px] text-white placeholder-slate-500 outline-none" />
        <button type="button" onclick="submitRoadmapMilestoneRevision()" class="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-semibold cursor-pointer shrink-0">Run</button>
        <button type="button" onclick="document.getElementById('roadmap-revise-inline-box')?.classList.add('hidden')" class="px-1.5 py-1 text-slate-400 hover:text-white text-[11px] cursor-pointer shrink-0">✕</button>
      </div>
    </div>`;
};

function _svgTrunc(s, maxLen = 22) {
  const str = String(s || '').trim();
  return str.length > maxLen ? str.slice(0, maxLen - 1) + '…' : str;
}

function _buildRoadmapGraphPayload(forPopout = false) {
  const rid = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? activeWarRoomId : 'general';
  const parentTab = (typeof consoleTabs !== 'undefined' && Array.isArray(consoleTabs))
    ? consoleTabs.find(t => t.type === 'warroom' && (t.roomId || 'general') === rid)
    : null;
  const roomName = (parentTab && typeof roomDisplayName === 'function') ? roomDisplayName(parentTab) : rid;

  const goal = activeMissionState.goal || { status: 'idle', milestones: [] };
  const items = goal.milestones || [];
  const fullObj = String(goal.objective || '').trim();
  const shortObj = fullObj.length > 88 ? fullObj.slice(0, 86) + '…' : (fullObj || 'No active objective');
  const lead = goal.lead_agent || (items[0] && items[0].owner) || _resolveDefaultSlashLead();
  const autonomy = _autonomyLabel(goal.autonomy_mode);

  const childBranches = [];
  if (typeof consoleTabs !== 'undefined' && Array.isArray(consoleTabs) && typeof getRoomMeta === 'function') {
    consoleTabs.forEach(t => {
      if (t.type !== 'warroom') return;
      const m = getRoomMeta(t.roomId || 'general');
      if (m && m.parentRoomId === rid) {
        const isMerged = m.branchStatus === 'merged';
        const isLive = typeof isRoomLive === 'function' ? isRoomLive(t.roomId) : false;
        childBranches.push({
          tabId: t.id,
          id: t.roomId || '',
          name: (typeof roomDisplayName === 'function' ? roomDisplayName(t) : t.title) || t.roomId,
          isMerged,
          archived: Boolean(m.archived),
          live: isLive,
          state: isMerged ? 'merged' : (isLive ? 'live' : 'open'),
          badge: isMerged ? '✓ MERGED' : (isLive ? '● LIVE' : 'OPEN'),
        });
      }
    });
  }

  const doneCnt = items.filter(m => m.status === 'done').length;
  const pct = items.length ? Math.round((doneCnt / items.length) * 100) : 0;

  const nodesMap = {};
  const branchCount = childBranches.length;
  const rowGap = 62;
  const nodeH = 52;
  const startW = 122;
  const brW = 172;
  const msW = 168;
  const shipW = 96;
  const padX = 20;
  const padY = branchCount > 0 ? 30 : 18;

  const laneHeight = Math.max(nodeH, branchCount > 0 ? ((branchCount - 1) * rowGap + nodeH) : nodeH);
  const svgH = Math.max(168, padY * 2 + laneHeight);
  const midY = Math.round(svgH / 2 + (branchCount > 0 ? 4 : 0));

  let cursorX = padX;
  const startX = cursorX;
  cursorX += startW + (branchCount > 0 ? 50 : 40);

  const brX = cursorX;
  if (branchCount > 0) cursorX += brW + 50;

  const msCoords = [];
  items.forEach((m, idx) => {
    msCoords.push({ x: cursorX, y: midY - nodeH / 2, m, idx });
    cursorX += msW + 30;
  });

  const shipX = cursorX;
  const svgW = Math.max(760, shipX + shipW + padX);

  let edgesSvg = '';
  let nodesSvg = '';

  const bezier = (x1, y1, x2, y2, color, dash = '', width = 2.1) => {
    const cx1 = x1 + (x2 - x1) * 0.5;
    const cx2 = x2 - (x2 - x1) * 0.5;
    const dashAttr = dash ? `stroke-dasharray="${dash}"` : '';
    return `<path d="M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}" fill="none" stroke="${color}" stroke-width="${width}" ${dashAttr} stroke-linecap="round"/>`;
  };

  // Start Node
  nodesSvg += `
    <g>
      <rect x="${startX}" y="${midY - 26}" width="${startW}" height="52" rx="11" fill="#131926" stroke="#38bdf8" stroke-width="1.8"/>
      <circle cx="${startX + 16}" cy="${midY}" r="4.5" fill="#38bdf8"/>
      <text x="${startX + 27}" y="${midY - 4}" fill="#7dd3fc" font-family="ui-monospace,monospace" font-size="9" font-weight="700">PARENT</text>
      <text x="${startX + 27}" y="${midY + 11}" fill="#f8fafc" font-family="Inter,system-ui,sans-serif" font-size="11.5" font-weight="700">${_escMission(_svgTrunc(roomName, 12))}</text>
    </g>`;

  const mergeTargetX = msCoords.length ? msCoords[0].x : shipX;
  const mergeTargetY = midY;
  if (branchCount > 0) {
    const laneTop = midY - ((branchCount - 1) * rowGap) / 2;
    nodesSvg += `<text x="${brX + brW / 2}" y="${laneTop - nodeH / 2 - 10}" text-anchor="middle" fill="#67e8f9" font-family="ui-monospace,monospace" font-size="9" font-weight="700" letter-spacing="0.06em">PARALLEL BRANCHES (${branchCount})</text>`;
    childBranches.forEach((b, i) => {
      const cy = laneTop + i * rowGap;
      const y = cy - nodeH / 2;
      const edgeColor = b.isMerged ? '#34d399' : (b.live ? '#22d3ee' : '#475569');
      const dash = b.isMerged ? '' : '4 4';
      edgesSvg += bezier(startX + startW, midY, brX, cy, edgeColor, '', 2.1);
      edgesSvg += bezier(brX + brW, cy, mergeTargetX, mergeTargetY, edgeColor, dash, 2.1);

      const stroke = b.isMerged ? '#34d399' : (b.live ? '#22d3ee' : '#334155');
      const fill = b.isMerged ? '#0b221a' : (b.live ? '#0a2029' : '#121722');
      const badgeFill = b.isMerged ? '#34d399' : (b.live ? '#22d3ee' : '#94a3b8');
      const key = `br_${i}`;
      nodesMap[key] = {
        code: b.id,
        msId: '',
        title: b.name,
        owner: '',
        dod: b.isMerged ? 'Merged back into parent War Room deliverables.' : 'Active isolated branch room.',
        state: b.state,
        badge: b.badge,
        archived: b.archived,
        tabId: forPopout ? '' : b.tabId,
      };
      const clickAttr = forPopout
        ? `data-pop-node="${key}" style="cursor:pointer"`
        : `data-rm-node="${key}" onclick="selectRoadmapGraphNode('${key}')" style="cursor:pointer"`;
      nodesSvg += `
        <g ${clickAttr}>
          <rect x="${brX}" y="${y}" width="${brW}" height="${nodeH}" rx="11" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/>
          <text x="${brX + 11}" y="${y + 21}" fill="#f8fafc" font-family="Inter,system-ui,sans-serif" font-size="11" font-weight="700">🌿 ${_escMission(_svgTrunc(b.name, 17))}</text>
          <text x="${brX + 11}" y="${y + 38}" fill="${badgeFill}" font-family="ui-monospace,monospace" font-size="9" font-weight="700">${_escMission(b.badge)}${b.archived ? ' · archived' : ''}</text>
        </g>`;
    });
  } else if (msCoords.length || shipX > startX) {
    edgesSvg += bezier(startX + startW, midY, mergeTargetX, mergeTargetY, '#38bdf8', '', 2.1);
  }

  msCoords.forEach((mc, i) => {
    const { x, y, m, idx } = mc;
    const isDone = m.status === 'done';
    const isAct = m.status === 'in_progress';
    const isFail = m.status === 'failed';
    const stroke = isDone ? '#34d399' : (isAct ? '#22d3ee' : (isFail ? '#fb7185' : '#334155'));
    const fill = isDone ? '#0b221a' : (isAct ? '#0a2029' : (isFail ? '#271219' : '#121722'));
    const txtColor = isDone ? '#6ee7b7' : (isAct ? '#67e8f9' : (isFail ? '#fda4af' : '#94a3b8'));
    const stText = isDone ? '✓ DONE' : (isAct ? '● ACTIVE' : (isFail ? '! FAILED' : '○ QUEUED'));

    const nextX = i < msCoords.length - 1 ? msCoords[i + 1].x : shipX;
    edgesSvg += bezier(x + msW, midY, nextX, midY, isDone ? '#34d399' : '#334155', isDone ? '' : '4 4', 2.1);

    const isRoundsGoal = goal.execution_style === 'parallel_rounds';
    const nodeCode = isRoundsGoal ? `R${idx + 1}` : `M${idx + 1}`;
    const rawOwner = m.owner || lead;
    const ownerChip = rawOwner.startsWith('All') ? rawOwner : `@${rawOwner}`;
    const key = `ms_${idx}`;
    nodesMap[key] = {
      code: nodeCode,
      msId: m.id || `${isRoundsGoal ? 'r' : 'm'}${idx + 1}`,
      title: m.title,
      owner: rawOwner,
      dod: m.dod || '',
      state: isDone ? 'done' : (isAct ? 'active' : (isFail ? 'failed' : 'queued')),
      badge: stText,
      archived: false,
      tabId: '',
    };
    const clickAttr = forPopout
      ? `data-pop-node="${key}" style="cursor:pointer"`
      : `data-rm-node="${key}" onclick="selectRoadmapGraphNode('${key}')" style="cursor:pointer"`;
    nodesSvg += `
      <g ${clickAttr}>
        <rect x="${x}" y="${y}" width="${msW}" height="${nodeH}" rx="11" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/>
        <text x="${x + 11}" y="${y + 18}" fill="${txtColor}" font-family="ui-monospace,monospace" font-size="9" font-weight="700">${nodeCode} · ${stText}</text>
        <text x="${x + msW - 9}" y="${y + 18}" text-anchor="end" fill="#7dd3fc" font-family="ui-monospace,monospace" font-size="8.8">${_escMission(_svgTrunc(ownerChip, 10))}</text>
        <text x="${x + 11}" y="${y + 38}" fill="#f1f5f9" font-family="Inter,system-ui,sans-serif" font-size="11" font-weight="600">${_escMission(_svgTrunc(m.title, 20))}</text>
      </g>`;
  });

  const allDone = items.length > 0 && doneCnt === items.length;
  nodesSvg += `
    <g>
      <rect x="${shipX}" y="${midY - 26}" width="${shipW}" height="52" rx="11" fill="${allDone ? '#0b291f' : '#121722'}" stroke="${allDone ? '#34d399' : '#475569'}" stroke-width="${allDone ? '2.2' : '1.6'}"/>
      <text x="${shipX + shipW / 2}" y="${midY - 4}" text-anchor="middle" fill="${allDone ? '#34d399' : '#94a3b8'}" font-size="12" font-weight="700">★</text>
      <text x="${shipX + shipW / 2}" y="${midY + 12}" text-anchor="middle" fill="${allDone ? '#6ee7b7' : '#cbd5e1'}" font-family="ui-monospace,monospace" font-size="9.5" font-weight="700">${allDone ? 'SHIPPED' : 'DONE'}</text>
    </g>`;

  const fit = forPopout ? true : Boolean(window._roadmapGraphFitMode);
  const svgAttrs = fit
    ? `style="width:100%;height:auto;max-height:100%;display:block;margin:0 auto"`
    : `width="${svgW}" height="${svgH}" style="width:${svgW}px;height:${svgH}px;display:block;margin:0 auto"`;

  const svgMarkup = `
    <svg id="${forPopout ? 'pop-graph-svg' : 'roadmap-graph-svg'}" viewBox="0 0 ${svgW} ${svgH}" data-nat-w="${svgW}" data-nat-h="${svgH}" ${svgAttrs} xmlns="http://www.w3.org/2000/svg">
      <defs>
        <pattern id="rm-grid" width="24" height="24" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="1" fill="rgba(148,163,184,0.12)"/>
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#rm-grid)"/>
      ${edgesSvg}
      ${nodesSvg}
    </svg>`;

  return {
    roomName,
    fullObj,
    shortObj,
    lead,
    autonomy,
    autonomyMode: goal.autonomy_mode || 'milestone_gates',
    doneCnt,
    totalCnt: items.length,
    pct,
    turnsUsed: goal.turns_used || 0,
    maxTurns: goal.max_turns || 10,
    goalStatus: String(goal.status || 'idle').toLowerCase(),
    pauseReason: String(goal.pause_reason || '').trim(),
    pauseGateType: String(goal.pause_gate_type || '').trim(),
    svgW,
    svgH,
    svgMarkup,
    nodesMap,
  };
}

function _broadcastRoadmapPopout() {
  if (!_roadmapPopoutChannel) return;
  try {
    const p = _buildRoadmapGraphPayload(true);
    _roadmapPopoutChannel.postMessage({ type: 'roadmap_update', payload: p });
  } catch (_) {}
}

function _buildRoadmapGraphHtml(forPopout = false) {
  const goal = activeMissionState.goal || { status: 'idle', milestones: [] };
  const plan = activeMissionState.plan || { status: 'none', steps: [] };
  const goalStatus = String(goal.status || 'idle').toLowerCase();
  const planPending = plan.status === 'awaiting_approval' && goalStatus !== 'running';

  // State 1: Plan Approval Gate right inside spacious modal
  if (planPending && !forPopout) {
    const stepsHtml = (plan.steps || []).map((st, idx) => `
      <div class="mission-plan-step-row p-2.5 rounded-xl bg-[#090b0f] border border-white/[0.08] space-y-1.5" data-step-id="${_escMission(st.id || `m${idx+1}`)}" data-branch-id="${_escMission(st.branch_id || '')}">
        <div class="flex items-start gap-2">
          <span class="text-[11px] font-mono text-cyan-400 font-bold w-6 pt-1.5 shrink-0">M${idx + 1}</span>
          <textarea rows="2" class="plan-step-title flex-1 min-w-0 bg-[#11151f] border border-white/[0.09] focus:border-cyan-500/60 rounded-lg px-2.5 py-1.5 text-xs text-slate-100 outline-none resize-none leading-snug custom-scrollbar" placeholder="Milestone deliverable...">${_escMission(st.title)}</textarea>
          <select class="plan-step-owner w-28 mt-0.5 bg-[#11151f] border border-white/[0.08] rounded-lg px-2 py-1.5 text-[11px] font-mono text-cyan-300 outline-none cursor-pointer shrink-0">${_buildRoomAgentOptionsHtml(st.owner || plan.lead_agent || _resolveDefaultSlashLead(), false)}</select>
          <button type="button" onclick="removeMissionPlanStepRow(${idx}, this)" class="text-slate-500 hover:text-rose-400 px-1.5 pt-1.5 cursor-pointer shrink-0" title="Remove milestone">✕</button>
        </div>
        <div class="pl-8">
          <input type="text" class="plan-step-dod w-full bg-[#11151f] border border-white/[0.06] focus:border-emerald-500/50 rounded-lg px-2.5 py-1 text-[11px] font-mono text-slate-300 placeholder-slate-500 outline-none" value="${_escMission(st.dod || '')}" placeholder="Definition of Done (e.g. verified in browser)" />
        </div>
      </div>`).join('');

    return `
      <div class="max-w-3xl mx-auto overflow-y-auto custom-scrollbar pr-1 space-y-3">
        <div class="rounded-xl bg-[#111622] border border-cyan-500/35 p-4 space-y-3">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <span class="text-xs font-mono uppercase tracking-wider font-bold text-cyan-300">Roadmap Approval Gate</span>
            <span class="text-[10px] font-mono px-2 py-0.5 rounded bg-white/[0.05] border border-white/[0.08] ${plan.draft_mode === 'deep_cli' ? 'text-emerald-300' : 'text-amber-300'}">${_escMission(plan.draft_label || 'Fast Draft (LLM)')}</span>
          </div>
          <p class="text-xs text-slate-200 leading-relaxed max-h-24 overflow-y-auto custom-scrollbar">${_escMission(plan.objective)}</p>
          <div class="flex flex-wrap items-center gap-2">
            <label class="text-[11px] font-mono text-slate-400">Delivery Lead:</label>
            <select id="mission-plan-lead-select" class="bg-[#090b0f] border border-white/[0.08] rounded-lg px-2.5 py-1 text-xs font-mono text-cyan-300 outline-none cursor-pointer">${_buildRoomAgentOptionsHtml(plan.lead_agent || _resolveDefaultSlashLead(), false)}</select>
            <label class="text-[11px] font-mono text-slate-400 ml-2">Autonomy:</label>
            ${_buildAutonomySelectHtml('mission-plan-autonomy-select', plan.autonomy_mode || 'milestone_gates')}
          </div>
          <div class="space-y-2">${stepsHtml}</div>
          <button type="button" onclick="addMissionPlanStepRow(this)" class="text-xs font-mono text-cyan-300 hover:text-cyan-200 cursor-pointer">+ Add milestone</button>
          <div class="grid grid-cols-3 gap-2 pt-2 border-t border-white/[0.07]">
            <input id="mission-plan-verify-input" type="text" value="${_escMission(plan.verify_cmd || '')}" placeholder="Verify cmd (optional)" class="col-span-2 bg-[#090b0f] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-200 placeholder-slate-500 outline-none" />
            <input id="mission-plan-turns-input" type="number" min="1" max="25" value="${Number(plan.max_turns || 10)}" title="Max turns budget" class="bg-[#090b0f] border border-white/[0.08] rounded-lg px-2 py-1.5 text-xs font-mono text-slate-200 outline-none text-center" />
          </div>
          <div class="flex items-center gap-2 pt-1">
            <button type="button" onclick="approveMissionPlan('goal', this)" class="flex-1 py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer transition">Approve &amp; Start Goal</button>
            <button type="button" onclick="rejectMissionPlan()" class="py-2 px-3 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 border border-white/[0.08] text-xs cursor-pointer transition">Dismiss</button>
          </div>
        </div>
      </div>`;
  }

  // State 2: Idle (No active goal or pending plan) — show clean launcher (Sequential Milestones vs Parallel Rounds)
  if ((!goal.objective || goalStatus === 'idle') && !forPopout) {
    return `
      <div class="max-w-2xl mx-auto overflow-y-auto custom-scrollbar rounded-xl bg-[#111622] border border-white/[0.09] p-4 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div class="text-xs font-mono uppercase tracking-wider font-bold text-cyan-300">Start a Mission Roadmap or Parallel Loop</div>
            <p data-quick-style-desc class="text-xs text-slate-400 mt-0.5">You stay Product Owner; your chosen Delivery Lead breaks work into milestones and tracks Definition of Done.</p>
          </div>
        </div>
        <div class="flex items-center gap-1.5 p-1 rounded-xl bg-[#090b0f] border border-white/[0.07]">
          <button type="button" data-exec-style-btn="sequential" onclick="switchQuickMissionStyle('sequential', this)" class="flex-1 py-1 px-2 rounded-lg text-[11px] font-semibold bg-cyan-500/20 border border-cyan-500/50 text-cyan-200 cursor-pointer transition">Sequential Milestones</button>
          <button type="button" data-exec-style-btn="parallel_rounds" onclick="switchQuickMissionStyle('parallel_rounds', this)" class="flex-1 py-1 px-2 rounded-lg text-[11px] font-medium bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.07] text-slate-400 hover:text-slate-200 cursor-pointer transition">⚡ Parallel Rounds (All Agents)</button>
        </div>
        <textarea id="mission-quick-objective" rows="3" placeholder="Describe what you want built, simulated, or audited..." class="w-full bg-[#090b0f] border border-white/[0.1] focus:border-cyan-500/60 rounded-xl p-2.5 text-xs text-slate-100 placeholder-slate-500 outline-none resize-y"></textarea>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <div data-quick-lead-wrap class="flex items-center gap-1.5">
            <label for="mission-quick-lead" class="text-[11px] font-mono text-slate-400 shrink-0">Lead:</label>
            <select id="mission-quick-lead" class="flex-1 min-w-0 bg-[#090b0f] border border-white/[0.08] rounded-lg px-2 py-1.5 text-xs font-mono text-cyan-300 outline-none cursor-pointer">${_buildRoomAgentOptionsHtml(_resolveDefaultSlashLead(), false)}</select>
          </div>
          <div class="flex items-center gap-1.5">
            <label for="mission-quick-autonomy" class="text-[11px] font-mono text-slate-400 shrink-0">Mode:</label>
            ${_buildAutonomySelectHtml('mission-quick-autonomy', 'milestone_gates')}
          </div>
          <div class="flex items-center gap-1.5">
            <label data-quick-cap-label for="mission-quick-turns" class="text-[11px] font-mono text-slate-400 shrink-0">Cap:</label>
            <input id="mission-quick-turns" type="number" min="1" max="25" value="10" class="w-16 bg-[#090b0f] border border-white/[0.08] rounded-lg px-2 py-1.5 text-xs font-mono text-slate-200 outline-none text-center" />
          </div>
        </div>
        <div data-quick-seq-verify>
          <input id="mission-quick-verify" type="text" placeholder="Optional verify command (e.g. pytest or npm test)" class="w-full bg-[#090b0f] border border-white/[0.08] rounded-lg px-3 py-1.5 text-xs font-mono text-slate-200 placeholder-slate-500 outline-none" />
        </div>
        <div data-quick-rounds-hooks class="hidden space-y-2">
          <input id="mission-quick-state-cmd" type="text" placeholder="Optional State Hook Cmd (runs before each round, e.g. node seat_cli.mjs status G2)" class="w-full bg-[#090b0f] border border-white/[0.08] focus:border-cyan-500/50 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-200 placeholder-slate-500 outline-none" />
          <input id="mission-quick-stop-cmd" type="text" placeholder="Optional Stop Hook Cmd (exit 0 ends loop, e.g. node check_ended.mjs G2)" class="w-full bg-[#090b0f] border border-white/[0.08] focus:border-emerald-500/50 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-200 placeholder-slate-500 outline-none" />
        </div>
        <div class="flex flex-wrap items-center gap-2 pt-1">
          <select data-quick-plan-only id="mission-quick-plan-depth" class="bg-[#090b0f] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs font-mono text-amber-200 outline-none cursor-pointer">
            <option value="fast" selected>⚡ Fast Draft (2s)</option>
            <option value="deep">🧠 Deep Plan (@Lead CLI)</option>
          </select>
          <button data-quick-plan-only type="button" onclick="submitQuickMissionForm('plan', this)" class="flex-1 py-1.5 px-3 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-cyan-200 border border-cyan-500/35 text-xs font-semibold cursor-pointer transition">Draft /plan</button>
          <button data-quick-run-btn type="button" onclick="submitQuickMissionForm('goal', this)" class="flex-1 py-1.5 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer transition">Run /goal</button>
        </div>
      </div>`;
  }

  // State 3: Compact Zero-Scroll Active Graph + Action Deck
  const p = _buildRoadmapGraphPayload(forPopout);
  window._roadmapGraphNodes = p.nodesMap;

  const gatePill = p.pauseReason
    ? `<button type="button" onclick="toggleRoadmapPauseReason(this)" class="px-1.5 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-[9.5px] font-mono font-bold text-amber-200 shrink-0 cursor-pointer" title="${_escMission(p.pauseReason)}">Gate note ▾</button>`
    : '';

  return `
    <div class="flex flex-col gap-2 min-h-0 flex-1">
      <!-- Compact Single-Line Objective + Inline Gate Pill + Live Autonomy Dial -->
      <div class="shrink-0 rounded-xl bg-[#111622] border border-white/10 px-3 py-1.5 space-y-1.5">
        <div class="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
            <span class="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-[9px] font-mono font-bold text-cyan-300 uppercase shrink-0">OBJ</span>
            <span class="text-[11.5px] font-semibold text-white truncate min-w-0" title="${_escMission(p.fullObj)}">${_escMission(p.shortObj)}</span>
            ${p.fullObj.length > 88 ? `<button type="button" onclick="toggleRoadmapFullBrief(this)" class="text-[10px] font-mono text-cyan-300 hover:text-cyan-200 underline shrink-0 cursor-pointer">Full brief ▾</button>` : ''}
            ${gatePill}
          </div>
          <div class="flex items-center gap-1.5 text-[10px] font-mono shrink-0">
            <span class="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-200">${goal.execution_style === 'parallel_rounds' ? `⚡ ${(goal.round_participants || []).length || 'All'} Agents` : `👑 @${_escMission(p.lead)}`}</span>
            ${_buildAutonomySelectHtml('', p.autonomyMode, 'setWarRoomGoalAutonomy(this.value)')}
            <span class="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 font-bold">${p.doneCnt}/${p.totalCnt} (${p.pct}%) · ${goal.execution_style === 'parallel_rounds' ? 'R' : 'T'}${p.turnsUsed}/${p.maxTurns}</span>
          </div>
        </div>
        <div id="roadmap-full-brief-box" class="hidden pt-1.5 border-t border-white/[0.07] space-y-1.5">
          <div class="flex items-start justify-between gap-2">
            <div id="roadmap-full-brief-text" class="flex-1 min-w-0 text-[11px] text-slate-300 leading-relaxed whitespace-pre-wrap max-h-28 overflow-y-auto custom-scrollbar">${_escMission(p.fullObj)}</div>
            <button type="button" onclick="copyRoadmapFullBrief(this)" class="px-2 py-0.5 rounded-md bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-[10px] font-mono text-slate-200 hover:text-cyan-200 cursor-pointer shrink-0 transition" title="Copy full objective brief">Copy</button>
          </div>
        </div>
        ${p.pauseReason ? `<div id="roadmap-pause-detail-box" class="hidden pt-1.5 border-t border-amber-500/25 text-[11px] text-amber-200 leading-snug">${_escMission(p.pauseReason)}</div>` : ''}
      </div>

      <!-- True SVG Connected Graph Canvas (scales cleanly to Fit or scrolls at 100%) -->
      <div class="flex-1 min-h-[140px] rounded-xl bg-[#070a10] border border-white/[0.09] overflow-auto custom-scrollbar p-2 flex items-center justify-center">
        ${p.svgMarkup}
      </div>

      <!-- Compact Single-Row Product Owner Action Deck -->
      <div id="roadmap-graph-inspector" class="shrink-0 rounded-xl bg-[#111622] border border-white/[0.1] px-3 py-2 text-xs text-slate-400">Click any node in the graph above to inspect, revise, or advance.</div>
    </div>`;
}

function _refreshRoadmapModalBody() {
  const body = document.getElementById('roadmap-map-modal-body');
  if (!body) return;
  body.innerHTML = _buildRoadmapGraphHtml(false);
  const nodes = window._roadmapGraphNodes || {};
  const keys = Object.keys(nodes);
  if (keys.length) {
    let pick = (_roadmapSelectedNodeKey && nodes[_roadmapSelectedNodeKey]) ? _roadmapSelectedNodeKey : '';
    if (!pick) {
      pick = keys.find(k => k.startsWith('ms_') && nodes[k].state === 'active')
        || keys.find(k => k.startsWith('ms_') && nodes[k].state === 'queued')
        || [...keys].reverse().find(k => k.startsWith('ms_'))
        || keys[0];
    }
    if (pick) window.selectRoadmapGraphNode(pick);
  }
  _broadcastRoadmapPopout();
}

window.closeWarRoomRoadmapMapModal = function() {
  const m = document.getElementById('modal-warroom-roadmap-map');
  if (m) m.classList.add('hidden');
};

window.popOutWarRoomRoadmapMap = function() {
  const w = window.open('', 'nexusdesk_roadmap_map', 'width=1280,height=640');
  if (!w) {
    if (typeof showToast === 'function') showToast('Popup blocked — allow popups for NexusDesk.', 'warning');
    return;
  }
  const initial = _buildRoadmapGraphPayload(true);
  const initialJson = JSON.stringify(initial).replace(/<\/script/gi, '<\\/script');
  w.document.open();
  w.document.write(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>NexusDesk Roadmap &amp; Branch Graph</title>
<style>
  :root{--bg:#080b11;--card:#111622;--card2:#070a10;--border:rgba(255,255,255,.11);--text:#f1f5f9;--muted:#94a3b8;--cyan:#22d3ee;--green:#34d399;--amber:#fbbf24;--rose:#fb7185}
  *{box-sizing:border-box}
  html,body{margin:0;height:100%;background:var(--bg);color:var(--text);font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
  .shell{display:flex;flex-direction:column;height:100vh;padding:12px;gap:10px}
  .hdr{display:flex;align-items:center;justify-content:space-between;gap:10px;background:var(--card);border:1px solid var(--border);border-radius:12px;padding:8px 14px;flex-shrink:0}
  .hdr-left{display:flex;align-items:center;gap:8px;min-width:0}
  .hdr-title{font-size:13.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .btn{background:rgba(255,255,255,.07);border:1px solid var(--border);color:#bae6fd;font-family:ui-monospace,monospace;font-size:11px;font-weight:600;padding:5px 10px;border-radius:8px;cursor:pointer}
  .btn:hover{background:rgba(255,255,255,.14)}
  .obj-bar{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:8px 12px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;flex-shrink:0}
  .obj-left{display:flex;align-items:center;gap:8px;min-width:0;flex:1}
  .obj-txt{font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .chips{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-family:ui-monospace,monospace;font-size:10.5px}
  .pill{padding:3px 8px;border-radius:6px;border:1px solid;font-weight:700;white-space:nowrap}
  .p-cyan{background:rgba(34,211,238,.14);border-color:rgba(34,211,238,.38);color:#a5f3fc}
  .p-green{background:rgba(52,211,153,.14);border-color:rgba(52,211,153,.38);color:#6ee7b7}
  .p-slate{background:rgba(255,255,255,.06);border-color:rgba(255,255,255,.14);color:#cbd5e1}
  .p-amber{background:rgba(251,191,36,.14);border-color:rgba(251,191,36,.38);color:#fde68a}
  .p-rose{background:rgba(251,113,133,.14);border-color:rgba(251,113,133,.38);color:#fda4af}
  .gate{background:rgba(120,53,15,.28);border:1px solid rgba(251,191,36,.35);color:#fde68a;border-radius:10px;padding:6px 12px;font-size:11.5px;line-height:1.35;flex-shrink:0}
  .canvas{flex:1;min-height:180px;background:var(--card2);border:1px solid var(--border);border-radius:12px;padding:10px;overflow:auto;display:flex;align-items:center;justify-content:center}
  .insp{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:10px 14px;flex-shrink:0;font-size:12px}
  .insp-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  .insp-title{font-weight:700;color:#fff;font-size:13px}
  .insp-dod{margin-top:4px;font-family:ui-monospace,monospace;font-size:11px;color:#cbd5e1}
  .live-dot{width:8px;height:8px;border-radius:99px;background:var(--green);display:inline-block}
  .hidden{display:none!important}
</style>
</head>
<body>
<div class="shell">
  <div class="hdr">
    <div class="hdr-left">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#22d3ee" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="12" r="2.5"/><circle cx="19" cy="6" r="2.5"/><circle cx="19" cy="18" r="2.5"/><path d="M7.5 11.2 16.5 6.8"/><path d="M7.5 12.8 16.5 17.2"/></svg>
      <span class="hdr-title" id="pop-title">NexusDesk Mission Roadmap</span>
      <span class="live-dot" title="Live synced with main tab"></span>
    </div>
    <div style="display:flex;gap:6px;flex-shrink:0">
      <button type="button" class="btn" id="pop-zoom-btn" onclick="toggleZoom()">100% Zoom</button>
      <button type="button" class="btn" onclick="window.close()">Close</button>
    </div>
  </div>
  <div class="obj-bar">
    <div class="obj-left">
      <span class="pill p-cyan">OBJECTIVE</span>
      <span class="obj-txt" id="pop-obj"></span>
    </div>
    <div class="chips" id="pop-chips"></div>
  </div>
  <div class="gate hidden" id="pop-gate"></div>
  <div class="canvas" id="pop-canvas"></div>
  <div class="insp" id="pop-insp">Click any node in the graph to inspect details &amp; Definition of Done.</div>
</div>
<script>
  let state = ${initialJson};
  let fitMode = true;
  let selKey = '';
  function esc(s){return String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
  function badgeCls(st){
    if(st==='done'||st==='merged') return 'p-green';
    if(st==='active'||st==='live') return 'p-cyan';
    if(st==='failed') return 'p-rose';
    return 'p-slate';
  }
  function applyZoom(){
    const svg = document.getElementById('pop-graph-svg');
    const btn = document.getElementById('pop-zoom-btn');
    if(!svg) return;
    if(btn) btn.textContent = fitMode ? '100% Zoom' : 'Fit View';
    if(fitMode){
      svg.style.width='100%'; svg.style.height='auto'; svg.style.maxHeight='100%';
      svg.removeAttribute('width'); svg.removeAttribute('height');
    } else {
      const w=svg.getAttribute('data-nat-w'), h=svg.getAttribute('data-nat-h');
      svg.style.width=w+'px'; svg.style.height=h+'px'; svg.style.maxHeight='none';
      svg.setAttribute('width',w); svg.setAttribute('height',h);
    }
  }
  function toggleZoom(){ fitMode=!fitMode; applyZoom(); }
  function selectNode(k){
    const d = (state.nodesMap||{})[k];
    if(!d) return;
    selKey = k;
    document.querySelectorAll('[data-pop-node]').forEach(g=>{
      const r=g.querySelector('rect');
      if(r) r.setAttribute('stroke-width', g.getAttribute('data-pop-node')===k ? '2.8' : '1.8');
    });
    const el=document.getElementById('pop-insp');
    if(!el) return;
    el.innerHTML='<div class="insp-top"><span class="pill '+badgeCls(d.state)+'">'+esc(d.badge)+(d.archived?' (archived)':'')+'</span><span style="font-family:ui-monospace,monospace;color:#94a3b8;font-weight:700">'+esc(d.code)+'</span>'+(d.owner?'<span class="pill p-cyan">@'+esc(d.owner)+'</span>':'')+'<span class="insp-title">'+esc(d.title)+'</span></div>'+(d.dod?'<div class="insp-dod"><span style="color:#34d399;font-weight:700">DoD:</span> '+esc(d.dod)+'</div>':'');
  }
  function render(){
    document.getElementById('pop-title').textContent = (state.roomName||'War Room') + ' — Mission Roadmap & Branch Graph';
    const obj=document.getElementById('pop-obj');
    obj.textContent = state.shortObj || state.fullObj || 'No active objective';
    obj.title = state.fullObj || '';
    document.getElementById('pop-chips').innerHTML =
      '<span class="pill p-cyan">👑 @'+esc(state.lead||'Lead')+'</span>'+
      '<span class="pill p-slate">'+esc(state.autonomy||'Milestone Gates')+'</span>'+
      '<span class="pill p-green">'+state.doneCnt+'/'+state.totalCnt+' ('+state.pct+'%) · T'+state.turnsUsed+'/'+state.maxTurns+'</span>';
    const gate=document.getElementById('pop-gate');
    if(state.pauseReason){ gate.textContent=state.pauseReason; gate.classList.remove('hidden'); }
    else { gate.classList.add('hidden'); }
    const cv=document.getElementById('pop-canvas');
    cv.innerHTML = state.svgMarkup || '';
    cv.querySelectorAll('[data-pop-node]').forEach(g=>{
      g.addEventListener('click',()=>selectNode(g.getAttribute('data-pop-node')));
    });
    applyZoom();
    const keys=Object.keys(state.nodesMap||{});
    if(keys.length){
      const pick=(selKey && state.nodesMap[selKey]) ? selKey
        : keys.find(k=>k.startsWith('ms_')&&state.nodesMap[k].state==='active')
        || keys.find(k=>k.startsWith('ms_')&&state.nodesMap[k].state==='queued')
        || keys.filter(k=>k.startsWith('ms_')).pop() || keys[0];
      if(pick) selectNode(pick);
    }
  }
  render();
  if(typeof BroadcastChannel!=='undefined'){
    const ch=new BroadcastChannel('nexusdesk_roadmap_sync');
    ch.onmessage=(e)=>{ if(e.data && e.data.type==='roadmap_update' && e.data.payload){ state=e.data.payload; render(); } };
  }
<\/script>
</body>
</html>`);
  w.document.close();
};

window.openWarRoomRoadmapMapModal = function() {
  let modal = document.getElementById('modal-warroom-roadmap-map');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'modal-warroom-roadmap-map';
    modal.className = 'hidden fixed inset-0 z-[96] bg-black/80 backdrop-blur-sm flex items-center justify-center p-1.5 sm:p-4';
    modal.innerHTML = `
      <div class="w-full max-w-6xl max-h-[96dvh] flex flex-col rounded-2xl bg-[#0d1118] border border-white/[0.12] shadow-2xl overflow-hidden">
        <div class="px-3 py-2 border-b border-white/[0.08] bg-[#111622] flex items-center justify-between gap-2 shrink-0">
          <div class="flex items-center gap-2 min-w-0">
            <svg class="w-4 h-4 text-cyan-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="12" r="2.5"/><circle cx="19" cy="6" r="2.5"/><circle cx="19" cy="18" r="2.5"/><path d="M7.5 11.2 16.5 6.8"/><path d="M7.5 12.8 16.5 17.2"/></svg>
            <h3 class="text-xs sm:text-sm font-bold text-white truncate">Mission Roadmap &amp; Parallel Branch Graph</h3>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" onclick="toggleRoadmapGraphFit(this)" class="px-2 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-[10.5px] font-mono text-slate-200 cursor-pointer">${window._roadmapGraphFitMode ? '100% Zoom' : 'Fit View'}</button>
            <button type="button" onclick="popOutWarRoomRoadmapMap()" class="px-2 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-[10.5px] font-mono text-cyan-200 cursor-pointer">↗ Pop Out</button>
            <button type="button" onclick="closeWarRoomRoadmapMapModal()" class="px-2 py-0.5 text-slate-400 hover:text-white cursor-pointer text-sm">✕</button>
          </div>
        </div>
        <div id="roadmap-map-modal-body" class="flex-1 min-h-0 flex flex-col p-2.5 sm:p-3 overflow-y-auto custom-scrollbar"></div>
      </div>`;
    document.body.appendChild(modal);
  }
  modal.classList.remove('hidden');
  _refreshRoadmapModalBody();
};

// Close slash popover on outside click
document.addEventListener('click', (e) => {
  const pop = document.getElementById('warroom-slash-popover');
  if (!pop || pop.classList.contains('hidden')) return;
  const zone = document.getElementById('warroom-drop-zone');
  if (zone && zone.contains(e.target)) return;
  hideWarRoomSlashPopover();
});
