/**
 * @module system_pro.js
 * @description Settings -> Go Pro tab: status, one-time code upgrade, copyable error diagnostics,
 * unlocked Pro feature launchpad, and 30-second auto-restart countdown.
 */

let _proLastErrorReport = '';
let _proRestartTimer = null;

function _escPro(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function _copyProText(text, btn) {
  const done = () => {
    if (!btn) return;
    const prev = btn.textContent;
    btn.textContent = 'Copied!';
    setTimeout(() => { btn.textContent = prev; }, 1400);
  };
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    navigator.clipboard.writeText(text).then(done).catch(() => _fallbackCopyPro(text, done));
  } else {
    _fallbackCopyPro(text, done);
  }
}

function _fallbackCopyPro(text, done) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); } catch (_) {}
  document.body.removeChild(ta);
  if (done) done();
}

function copyProErrorReport(btn) {
  if (!_proLastErrorReport) return;
  _copyProText(_proLastErrorReport, btn);
}

function _renderProFeaturesGrid(features) {
  const grid = document.getElementById('pro-unlocked-features-grid');
  if (!grid) return;
  grid.innerHTML = (features || []).map(f => `
    <div class="bg-[#11141b] border border-white/[0.08] hover:border-emerald-500/40 rounded-2xl p-4 flex flex-col justify-between gap-3 transition">
      <div class="space-y-1">
        <div class="text-sm font-semibold text-slate-100">${_escPro(f.title)}</div>
        <p class="text-xs text-slate-400 leading-relaxed">${_escPro(f.desc)}</p>
      </div>
      <button type="button" onclick="if(typeof switchMainTab==='function') switchMainTab('${_escPro(f.tab)}')" class="w-fit px-3 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 text-xs font-semibold transition cursor-pointer">
        ${_escPro(f.label)} →
      </button>
    </div>
  `).join('');
}

async function loadSystemProTab() {
  const badge = document.getElementById('pro-tab-status-badge');
  const ossPanel = document.getElementById('pro-upgrade-oss-panel');
  const proPanel = document.getElementById('pro-upgrade-active-panel');
  const meta = document.getElementById('pro-active-meta');
  try {
    const res = await fetch('/api/system/pro/status');
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);

    if (data.is_pro) {
      if (badge) {
        badge.textContent = 'EDITION: PRO ACTIVE';
        badge.className = 'px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-[10.5px] text-emerald-300 font-mono uppercase font-semibold shrink-0 self-start sm:self-center';
      }
      if (ossPanel) ossPanel.classList.add('hidden');
      if (proPanel) proPanel.classList.remove('hidden');
      if (meta) {
        const parts = [];
        if (data.license_id) parts.push(`License: ${data.license_id}`);
        if (data.upgraded_at) parts.push(`Upgraded: ${data.upgraded_at.split('T')[0]}`);
        parts.push(data.pro_updates_configured ? 'Private Pro auto-updates: Ready' : 'Pro edition active');
        meta.textContent = parts.join(' • ');
      }
      _renderProFeaturesGrid(data.unlocked_features || []);
    } else {
      if (badge) {
        badge.textContent = 'EDITION: OSS (MIT)';
        badge.className = 'px-3 py-1 rounded-full bg-white/[0.05] border border-white/[0.12] text-[10.5px] text-slate-300 font-mono uppercase shrink-0 self-start sm:self-center';
      }
      if (ossPanel) ossPanel.classList.remove('hidden');
      if (proPanel) proPanel.classList.add('hidden');
    }
  } catch (e) {
    if (badge) badge.textContent = 'STATUS ERROR';
  }
}

function cancelProAutoRestart() {
  if (_proRestartTimer) {
    clearInterval(_proRestartTimer);
    _proRestartTimer = null;
  }
  const banner = document.getElementById('pro-upgrade-restart-banner');
  if (banner) {
    banner.innerHTML = '<div class="text-xs text-slate-300">Auto-restart cancelled. Restart NexusDesk manually when ready to activate Pro modules.</div>';
  }
}

async function triggerProRestartNow() {
  if (_proRestartTimer) {
    clearInterval(_proRestartTimer);
    _proRestartTimer = null;
  }
  const banner = document.getElementById('pro-upgrade-restart-banner');
  if (banner) {
    banner.innerHTML = '<div class="text-xs text-emerald-300 font-mono">Restarting NexusDesk... Reloading page in 5 seconds...</div>';
  }
  try {
    await fetch('/api/system/restart', { method: 'POST' });
  } catch (_) {}
  setTimeout(() => location.reload(), 5000);
}

async function submitGoProUpgrade() {
  const input = document.getElementById('pro-upgrade-code-input');
  const btn = document.getElementById('btn-go-pro-now');
  const prog = document.getElementById('pro-upgrade-progress-text');
  const errBox = document.getElementById('pro-upgrade-error-box');
  const errMsg = document.getElementById('pro-upgrade-error-msg');
  const errPre = document.getElementById('pro-upgrade-error-pre');

  const code = (input ? input.value : '').trim().toUpperCase();
  if (!code) {
    if (input) input.focus();
    return;
  }
  if (errBox) errBox.classList.add('hidden');
  if (btn) { btn.disabled = true; btn.textContent = 'Upgrading...'; }
  if (prog) {
    prog.textContent = 'Validating code, backing up data & syncing Pro...';
    prog.classList.remove('hidden');
  }

  try {
    const res = await fetch('/api/system/pro/upgrade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      const msg = data.message || data.detail || `HTTP ${res.status}`;
      const report = data.copy_report || (
        `NexusDesk Pro Upgrade Diagnostic\nHTTP Status: ${res.status}\nMessage: ${msg}\n`
      );
      _proLastErrorReport = report;
      if (errMsg) errMsg.textContent = msg;
      if (errPre) errPre.textContent = report;
      if (errBox) errBox.classList.remove('hidden');
      return;
    }

    // Success! Switch to Pro activated panel & start 30s auto-restart countdown
    const ossPanel = document.getElementById('pro-upgrade-oss-panel');
    const proPanel = document.getElementById('pro-upgrade-active-panel');
    const badge = document.getElementById('pro-tab-status-badge');
    const meta = document.getElementById('pro-active-meta');
    const banner = document.getElementById('pro-upgrade-restart-banner');

    if (ossPanel) ossPanel.classList.add('hidden');
    if (proPanel) proPanel.classList.remove('hidden');
    if (badge) {
      badge.textContent = 'EDITION: PRO ACTIVE';
      badge.className = 'px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-[10.5px] text-emerald-300 font-mono uppercase font-semibold shrink-0 self-start sm:self-center';
    }
    if (meta) meta.textContent = `License: ${data.license_id || 'Pro'} • Backup saved • Private Pro auto-updates ready`;
    _renderProFeaturesGrid(data.unlocked_features || []);

    if (banner) banner.classList.remove('hidden');
    let sec = 30;
    if (_proRestartTimer) clearInterval(_proRestartTimer);
    _proRestartTimer = setInterval(() => {
      sec -= 1;
      const cd = document.getElementById('pro-restart-countdown');
      if (cd) cd.textContent = String(Math.max(sec, 0));
      if (sec <= 0) triggerProRestartNow();
    }, 1000);
  } catch (e) {
    const report = `NexusDesk Pro Upgrade Diagnostic\nStep: client_request\nError: ${e.message || e}\n`;
    _proLastErrorReport = report;
    if (errMsg) errMsg.textContent = e.message || 'Network error calling upgrade endpoint.';
    if (errPre) errPre.textContent = report;
    if (errBox) errBox.classList.remove('hidden');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Go Pro Now →'; }
    if (prog) prog.classList.add('hidden');
  }
}
