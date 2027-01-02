/**
 * @module chat/file_preview_artifacts.js
 * @description Server Artifact Discovery, Multimodal Media & FS Quick-View.
 * Rewrites agent markdown image paths, extracts/hydrates generated server file pills,
 * drives the FS Quick-View modal, and manages multi-file batch attachments.
 *
 * Part of the Console & War Room chat subsystem (concatenated globally by frontend/build.py).
 */

// ==============================================================
// --- BL-FILE-12 & BL-EVO-12: SERVER PATH & MULTIMODAL MEDIA ---
// ==============================================================
let currentPreviewPath = '';
let currentPreviewContentText = '';

const NEXUS_DOWNLOAD_SVG = '<svg class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';

function _isSharedServerAbsPath(p) {
  if (!p || !p.startsWith('/')) return false;
  const sr = (typeof window.getSharedRootPath === 'function') ? window.getSharedRootPath() : '';
  if (sr && p.startsWith(sr + '/')) return true;
  return p.includes('/sandboxes/') || p.includes('/uploads/') || p.includes('/chat_workspaces/');
}

function _buildSandboxArtifactPath(currentRoom, relPath) {
  const sb = (typeof window.getSandboxesBasePath === 'function') ? window.getSandboxesBasePath() : '';
  return sb ? `${sb}/${currentRoom}/${relPath}` : relPath;
}

function prepareAgentMarkdownMedia(text, roomId) {
  if (!text || typeof text !== 'string') return text;
  const currentRoom = roomId || (typeof activeWarRoomId !== 'undefined' ? activeWarRoomId : 'general');
  const token = (typeof NEXUSDESK_TOKEN !== 'undefined' && NEXUSDESK_TOKEN) ? NEXUSDESK_TOKEN : '';

  // Transform markdown image paths: ![alt](<shared_root>/...) -> ![alt](/api/fs/preview?path=...)
  return text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (fullMatch, alt, url) => {
    let cleanUrl = url.trim().replace(/^<|>$/g, '');
    if (_isSharedServerAbsPath(cleanUrl)) {
      return `![${alt}](/api/fs/preview?path=${encodeURIComponent(cleanUrl)}&room_id=${encodeURIComponent(currentRoom)}${token ? `&token=${encodeURIComponent(token)}` : ''})`;
    }
    if (cleanUrl.startsWith('deliverables/') || cleanUrl.startsWith('scratch/')) {
      const abs = _buildSandboxArtifactPath(currentRoom, cleanUrl);
      return `![${alt}](/api/fs/preview?path=${encodeURIComponent(abs)}&room_id=${encodeURIComponent(currentRoom)}${token ? `&token=${encodeURIComponent(token)}` : ''})`;
    }
    return fullMatch;
  });
}

function extractServerFilePaths(text, roomId, structuredArtifacts, opts = {}) {
  const hasStructured = Array.isArray(structuredArtifacts) && structuredArtifacts.length > 0;
  const strictTracked = Boolean(opts && opts.artifactsTracked && !opts.allowTextLinks);
  if ((!text || typeof text !== 'string') && !hasStructured) return [];
  if (strictTracked && !hasStructured) return [];
  const safeText = typeof text === 'string' ? text : '';
  const currentRoom = roomId || (typeof activeWarRoomId !== 'undefined' ? activeWarRoomId : 'general');
  const found = new Map(); // baseName -> fullPath

  const addResolvedPath = (rawPath) => {
    if (!rawPath || typeof rawPath !== 'string') return;
    let p = rawPath.trim().replace(/^file:\/\//, '').split('?')[0].replace(/^[<(\['"]+|[>)'\]":;,]+$/g, '');
    if (!p) return;
    if (!_isSharedServerAbsPath(p)) {
      p = p.replace(/^\/+/, '');
      p = _buildSandboxArtifactPath(currentRoom, p.startsWith('deliverables/') || p.startsWith('scratch/') ? p : `deliverables/${p}`);
    }
    const base = p.split('/').pop();
    if (!base) return;
    if (!found.has(base) || p.includes('/deliverables/')) {
      found.set(base, p);
    }
  };

  // 0. Structured backend-verified turn artifacts (always highest trust)
  if (hasStructured) {
    structuredArtifacts.forEach(addResolvedPath);
  }

  // BL-WAR-72: Only scrape text prose for file paths when backend didn't strictly track this turn
  // OR when the user explicitly asked to show/link existing deliverables.
  const shouldScrapeText = !strictTracked && (!hasStructured || Boolean(opts && opts.allowTextLinks));
  if (shouldScrapeText) {
    // 1. Absolute shared/sandbox paths
    const sr = (typeof window.getSharedRootPath === 'function') ? window.getSharedRootPath() : '';
    if (sr) {
      const escapedSr = sr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const ABS_SR_REGEX = new RegExp(`(?:file://)?(${escapedSr}/[a-zA-Z0-9_\\-\\.\\/]+\\.[a-zA-Z0-9]{1,10})`, 'g');
      let mSr;
      while ((mSr = ABS_SR_REGEX.exec(safeText)) !== null) {
        addResolvedPath(mSr[1]);
      }
    }
    const ABS_GENERIC_REGEX = /(?:file:\/\/)?(\/[^\s`'"<>()]+?\/(?:sandboxes|uploads|chat_workspaces)\/[a-zA-Z0-9_\-\.\/]+\.[a-zA-Z0-9]{1,10})/g;
    let match;
    while ((match = ABS_GENERIC_REGEX.exec(safeText)) !== null) {
      addResolvedPath(match[1]);
    }

    // 2. Relative deliverables/ or scratch/ paths
    const REL_REGEX = /(?:^|[\s\(`'"])((?:deliverables|scratch)\/[a-zA-Z0-9_\-\.\/]+\.[a-zA-Z0-9]{1,10})(?:$|[\s\)`'":;,])/g;
    while ((match = REL_REGEX.exec(safeText)) !== null) {
      let rel = match[1].trim();
      addResolvedPath(_buildSandboxArtifactPath(currentRoom, rel));
    }

    // 3. Markdown image & link targets: ![alt](url) and [text](url)
    const MD_REGEX = /!?\[[^\]]*\]\(([^)]+)\)/g;
    while ((match = MD_REGEX.exec(safeText)) !== null) {
      let target = match[1].trim().replace(/^<|>$/g, '');
      if (_isSharedServerAbsPath(target) || target.startsWith('deliverables/') || target.startsWith('scratch/')) {
        addResolvedPath(target);
      }
    }

    // 4. BL-EVO-41: Explicit deliverables filenames in backticks or quotes (e.g. `report.html`, `deck.pptx`)
    const DELIV_EXTS_REGEX = /[`'"]([a-zA-Z0-9_\-\.\/]+\.(?:html|htm|pptx|ppt|pdf|csv|xlsx|xls|docx|doc|zip|tar\.gz|tgz|md|json|geojson|png|jpg|jpeg|webp|svg|mp4|webm|mov|m4v|ogv|mkv|mp3|wav|m4a|aac|ogg|opus|flac|weba))[`'"]/gi;
    while ((match = DELIV_EXTS_REGEX.exec(safeText)) !== null) {
      let fn = match[1].trim();
      const base = fn.split('/').pop();
      if (!found.has(base)) {
        const resolved = fn.includes('/') && fn.startsWith('scratch/')
          ? _buildSandboxArtifactPath(currentRoom, fn)
          : _buildSandboxArtifactPath(currentRoom, `deliverables/${base}`);
        found.set(base, resolved);
      }
    }
  }

  // Priority rank: deliverable documents (.html/.pdf/.pptx/.xlsx/.docx/.csv/.zip) > media > other deliverables;
  // hide scratch helper scripts when real deliverables exist (Option A).
  const allPaths = Array.from(found.values());
  const delivPaths = allPaths.filter(p => p.includes('/deliverables/'));
  const targetList = delivPaths.length > 0 ? delivPaths : allPaths;

  const rankExt = (p) => {
    const low = p.toLowerCase();
    if (/\.(html|htm)$/.test(low)) return 0;
    if (/\.(pdf|pptx|ppt|docx|doc|xlsx|xls|csv|zip|tar\.gz|tgz)$/.test(low)) return 1;
    if (/\.(md|json|geojson)$/.test(low)) return 2;
    if (/\.(png|jpg|jpeg|webp|gif|svg)$/.test(low)) return 3;
    return 4;
  };
  return targetList.sort((a, b) => rankExt(a) - rankExt(b));
}

// BL-EVO-26: Deliverable card metadata row (VPS folder · size · local modified time, click-to-copy path)
function formatArtifactSize(bytes) {
  if (typeof bytes !== 'number' || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function artifactMetaRowHtml(path, fallbackLabel) {
  const attr = String(path).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  return `
    <div class="flex items-center gap-1.5 mt-0.5 min-w-0 text-[9px] font-mono text-slate-500 leading-tight" data-artifact-meta="${attr}">
      <span data-meta-path class="truncate min-w-0 cursor-pointer hover:text-cyan-300 transition" title="${attr}&#10;Click to copy full path" onclick="copyArtifactPath(this)">${fallbackLabel}</span>
      <button type="button" onclick="copyArtifactPath(this)" class="px-1 py-0.2 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-slate-400 hover:text-cyan-300 transition cursor-pointer shrink-0 leading-none" title="Copy full path: ${attr}">📋</button>
      <span data-meta-size class="shrink-0 whitespace-nowrap text-slate-400 font-semibold"></span>
      <span data-meta-time class="shrink-0 whitespace-nowrap text-slate-400"></span>
    </div>`;
}

window.copyArtifactPath = async function(el) {
  const row = el && el.closest('[data-artifact-meta]');
  const full = (el && el.dataset && el.dataset.absPath) || (row && row.dataset.absPath) || (row && row.dataset.artifactMeta) || '';
  if (!full) return;
  try {
    await navigator.clipboard.writeText(full);
  } catch (_) {
    const ta = document.createElement('textarea');
    ta.value = full; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (__) {}
    ta.remove();
  }
  const prevHtml = el.innerHTML;
  const isCompactIcon = el.querySelector('svg') || el.innerText.trim() === '📋';
  el.innerHTML = isCompactIcon ? '✓' : '✓ Copied';
  el.classList.add('text-emerald-400');
  setTimeout(() => { el.innerHTML = prevHtml; el.classList.remove('text-emerald-400'); }, 1100);
};

let artifactMetaTimer = null;
function scheduleArtifactMetaHydration(roomId) {
  if (artifactMetaTimer) clearTimeout(artifactMetaTimer);
  artifactMetaTimer = setTimeout(() => hydrateArtifactMeta(roomId), 250);
}

async function hydrateArtifactMeta(roomId) {
  const allRows = Array.from(document.querySelectorAll('[data-artifact-meta]:not([data-meta-done])')).reverse();
  if (allRows.length === 0) return;
  const uniquePaths = Array.from(new Set(allRows.map(r => r.dataset.artifactMeta)));
  try {
    for (let i = 0; i < uniquePaths.length; i += 50) {
      const chunk = uniquePaths.slice(i, i + 50);
      const qs = chunk.map(p => `paths=${encodeURIComponent(p)}`).join('&');
      const res = await fetch(`/api/war-room/sandbox/file-meta?room_id=${encodeURIComponent(roomId || 'general')}&${qs}`);
      if (!res.ok) continue;
      const data = (await res.json()).files || {};
      allRows.forEach(row => {
        const meta = data[row.dataset.artifactMeta];
        if (!meta) return;
        row.dataset.metaDone = '1';
        const pathEl = row.querySelector('[data-meta-path]');
        const copyBtn = row.querySelector('button');
        const sizeEl = row.querySelector('[data-meta-size]');
        const timeEl = row.querySelector('[data-meta-time]');
        if (!meta.exists) {
          if (sizeEl) sizeEl.innerText = '· missing';
          return;
        }
        row.dataset.absPath = meta.abs_path;
        if (pathEl) {
          pathEl.innerText = meta.folder + '/';
          pathEl.title = `${meta.abs_path}\nClick to copy full path`;
        }
        if (copyBtn) {
          copyBtn.title = `Copy full path: ${meta.abs_path}`;
        }
        if (sizeEl) sizeEl.innerText = `· ${formatArtifactSize(meta.size)}`;
        if (timeEl && meta.mtime) {
          const fmt = (typeof window.formatNexusDateTime === 'function')
            ? window.formatNexusDateTime(meta.mtime, false)
            : new Date(meta.mtime * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
          timeEl.innerText = `· ${fmt}`;
          timeEl.title = fmt;
        }
      });
    }
  } catch (e) {
    console.warn('Artifact metadata fetch failed:', e);
  }
}

function renderServerArtifactsCards(paths, roomId, _expanded = false) {
  if (!paths || paths.length === 0) return '';
  const currentRoom = roomId || (typeof activeWarRoomId !== 'undefined' ? activeWarRoomId : 'general');
  scheduleArtifactMetaHydration(currentRoom);

  // BL-WAR-72: Cap inline artifact cards at 6 per message with a clean expand / Files drawer pill
  const MAX_INLINE_CARDS = 6;
  let overflowBarHtml = '';
  let visiblePaths = paths;
  if (!_expanded && paths.length > MAX_INLINE_CARDS) {
    const hiddenCount = paths.length - MAX_INLINE_CARDS;
    const expandKey = `art_exp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    window._artifactOverflowStore = window._artifactOverflowStore || {};
    window._artifactOverflowStore[expandKey] = { paths, roomId: currentRoom };
    visiblePaths = paths.slice(0, MAX_INLINE_CARDS);
    overflowBarHtml = `
      <div class="mt-2 px-2.5 py-1.5 rounded-lg bg-[#0d121c] border border-white/[0.08] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
        <span class="text-slate-400">+${hiddenCount} more file${hiddenCount === 1 ? '' : 's'} in this turn</span>
        <div class="flex items-center gap-1.5">
          <button type="button" onclick="expandOverflowArtifactsCard('${expandKey}', this)" class="px-2 py-0.5 rounded bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-slate-200 cursor-pointer transition">Show all (${paths.length})</button>
          <button type="button" onclick="if(typeof toggleWarRoomFilesSidecar==='function') toggleWarRoomFilesSidecar();" class="px-2 py-0.5 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-cyan-200 cursor-pointer transition">Open Files →</button>
        </div>
      </div>`;
  }

  const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'];
  const images = [];
  const documents = [];

  visiblePaths.forEach(p => {
    const ext = p.includes('.') ? p.slice(p.lastIndexOf('.')).toLowerCase() : '';
    if (IMAGE_EXTS.includes(ext)) {
      images.push({ path: p, ext });
    } else {
      documents.push({ path: p, ext });
    }
  });

  let html = '';

  // 1. INLINE IMAGE PREVIEW CARDS (BL-EVO-12 Criterion 1)
  if (images.length > 0) {
    const imageCards = images.map(img => {
      const baseName = img.path.split('/').pop();
      const safePath = img.path.replace(/'/g, "\\'");
      const previewUrl = fsPreviewUrl(img.path);
      const extLabel = img.ext.replace('.', '').toUpperCase();

      return `
        <div data-artifact-card class="group relative flex flex-col rounded-xl overflow-hidden bg-slate-950/90 border border-cyan-800/60 hover:border-cyan-400 transition-all duration-200 shadow-lg min-w-0">
          <!-- Thumbnail with Lightbox click -->
          <div class="relative w-full overflow-hidden bg-black/60 flex items-center justify-center p-2 cursor-zoom-in"
               onclick="openFsQuickViewModal('${safePath}')" title="Click to enlarge in Lightbox">
            <img src="${previewUrl}" 
                 alt="${baseName}" 
                 loading="lazy" 
                 class="max-h-56 sm:max-h-64 w-auto object-contain rounded-lg transition-transform duration-200 group-hover:scale-[1.01]" 
                 onerror="this.onerror=null; this.parentElement.innerHTML='<div class=\\'p-6 text-xs text-slate-500 font-mono text-center\\'>🖼️ Image render pending or unavailable</div>';" />
            <div class="absolute top-2.5 right-2.5 opacity-0 group-hover:opacity-100 transition-opacity">
              <span class="px-2 py-1 rounded bg-black/75 border border-cyan-500/70 text-cyan-300 text-[10px] font-mono font-bold backdrop-blur-sm shadow flex items-center gap-1">
                🔍 Lightbox
              </span>
            </div>
            <div class="absolute top-2.5 left-2.5">
              <span class="px-1.5 py-0.5 rounded bg-cyan-950/90 border border-cyan-700/80 text-cyan-300 text-[9px] font-mono font-bold uppercase">
                ${extLabel}
              </span>
            </div>
          </div>
          <!-- Card Info & Action Bar -->
          <div class="p-2.5 flex items-center justify-between gap-2 bg-[#090d14] border-t border-slate-800/90">
            <div class="min-w-0 flex-1">
              <span class="text-xs font-mono font-semibold text-slate-200 hover:text-cyan-300 break-all leading-snug block cursor-pointer" 
                    onclick="openFsQuickViewModal('${safePath}')" title="${img.path}">
                ${baseName}
              </span>
              ${artifactMetaRowHtml(img.path, (img.path.includes('/deliverables/') ? 'deliverables/' : 'scratch/') + baseName)}
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <button type="button" onclick="openFsQuickViewModal('${safePath}')" 
                      class="artifact-action-btn px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-cyan-300 border border-slate-700 transition cursor-pointer text-[10px] font-mono inline-flex items-center gap-1" 
                      title="Enlarge Image" aria-label="View ${baseName}">
                <span>👁️</span> <span class="artifact-action-lbl">View</span>
              </button>
              <button type="button" onclick="downloadServerFile('${safePath}', this)" 
                      class="p-1.5 rounded-lg bg-cyan-950 hover:bg-cyan-900 text-cyan-300 border border-cyan-700 hover:border-cyan-500 transition cursor-pointer inline-flex items-center justify-center shadow-sm shrink-0" 
                      title="Download ${baseName}" aria-label="Download ${baseName}">
                ${NEXUS_DOWNLOAD_SVG}
              </button>
            </div>
          </div>
        </div>
      `;
    }).join('');

    const gridClass = images.length === 1 ? 'grid grid-cols-1' : 'grid grid-cols-1 sm:grid-cols-2 gap-3';

    html += `
      <div class="mt-3 pt-2.5 border-t border-cyan-900/40">
        <div class="flex items-center gap-1.5 mb-2 text-[10px] font-mono text-cyan-400 font-semibold uppercase tracking-wider">
          <span>🖼️</span> <span>Generated Visuals & Charts (${images.length})</span>
        </div>
        <div class="${gridClass}">
          ${imageCards}
        </div>
      </div>
    `;
  }

  // 2. UNIVERSAL FILE DOWNLOAD CARDS (BL-EVO-12 Criterion 3)
  if (documents.length > 0) {
    const docCards = documents.map(doc => {
      const baseName = doc.path.split('/').pop();
      const safePath = doc.path.replace(/'/g, "\\'");
      const ext = doc.ext;
      const extUpper = ext.replace('.', '').toUpperCase();

      let icon = '📄';
      let badgeStyle = 'bg-slate-800 text-slate-300 border-slate-700';
      let typeLabel = extUpper || 'FILE';

      if (ext === '.pdf') {
        icon = '📕';
        badgeStyle = 'bg-rose-950/90 text-rose-300 border-rose-700/80';
        typeLabel = 'PDF';
      } else if (['.pptx', '.ppt'].includes(ext)) {
        icon = '📊';
        badgeStyle = 'bg-amber-950/90 text-amber-300 border-amber-700/80';
        typeLabel = 'SLIDES';
      } else if (['.docx', '.doc'].includes(ext)) {
        icon = '📑';
        badgeStyle = 'bg-blue-950/90 text-blue-300 border-blue-700/80';
        typeLabel = 'DOC';
      } else if (['.xlsx', '.xls', '.csv', '.tsv'].includes(ext)) {
        icon = '📊';
        badgeStyle = 'bg-emerald-950/90 text-emerald-300 border-emerald-700/80';
        typeLabel = extUpper;
      } else if (['.zip', '.tar', '.gz', '.tgz', '.7z'].includes(ext)) {
        icon = '📦';
        badgeStyle = 'bg-purple-950/90 text-purple-300 border-purple-700/80';
        typeLabel = 'ARCHIVE';
      } else if (['.html', '.htm'].includes(ext)) {
        icon = '🌐';
        badgeStyle = 'bg-teal-950/90 text-teal-300 border-teal-700/80';
        typeLabel = 'HTML';
      } else if (['.py', '.sh', '.js', '.json', '.yaml', '.yml', '.md', '.sql'].includes(ext)) {
        icon = '⚡';
        badgeStyle = 'bg-cyan-950/90 text-cyan-300 border-cyan-700/80';
        typeLabel = extUpper;
      }

      return `
        <div data-artifact-card class="flex flex-col gap-1.5 p-2.5 rounded-xl bg-slate-950/90 border border-slate-800/90 hover:border-cyan-600/70 transition shadow-sm min-w-0 overflow-hidden">
          <div class="flex items-start gap-2 min-w-0">
            <span class="text-base shrink-0 mt-0.5">${icon}</span>
            <div class="flex items-center gap-1.5 flex-wrap min-w-0 flex-1">
              <span class="text-cyan-200 font-mono font-semibold text-xs hover:text-cyan-100 break-all leading-snug cursor-pointer" 
                    onclick="openFsQuickViewModal(this.closest('[data-artifact-card]')?.querySelector('[data-artifact-meta]')?.dataset.absPath || '${safePath}')" title="${doc.path}">
                ${baseName}
              </span>
              <span class="text-[8px] font-mono px-1.5 py-0.2 rounded font-bold uppercase border shrink-0 ${badgeStyle}">
                ${typeLabel}
              </span>
            </div>
          </div>
          <div class="flex items-center justify-between gap-2 pl-6 flex-wrap min-w-0">
            <div class="min-w-0 flex-1">
              ${artifactMetaRowHtml(doc.path, (doc.path.includes('/deliverables/') ? 'deliverables/' : 'scratch/') + baseName)}
            </div>
            <div class="flex items-center gap-1.5 shrink-0 ml-auto">
              <button type="button" onclick="openArtifactInSplitCanvas(this.closest('[data-artifact-card]')?.querySelector('[data-artifact-meta]')?.dataset.absPath || '${safePath}')" 
                      class="artifact-action-btn hidden sm:inline-flex px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-emerald-300 border border-slate-700 transition cursor-pointer text-[10px] font-mono items-center gap-1" 
                      title="Open side-by-side in Split Canvas drawer" aria-label="Open ${baseName} in Canvas">
                <span>◫</span> <span class="artifact-action-lbl">Canvas</span>
              </button>
              <button type="button" onclick="openFsQuickViewModal(this.closest('[data-artifact-card]')?.querySelector('[data-artifact-meta]')?.dataset.absPath || '${safePath}')" 
                      class="artifact-action-btn px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-cyan-300 border border-slate-700 transition cursor-pointer text-[10px] font-mono inline-flex items-center gap-1" 
                      title="Preview artifact" aria-label="View ${baseName}">
                <span>👁️</span> <span class="artifact-action-lbl">View</span>
              </button>
              <button type="button" onclick="downloadServerFile('${safePath}', this)" 
                      class="p-1.5 rounded-lg bg-cyan-950 hover:bg-cyan-900 text-cyan-300 border border-cyan-700 hover:border-cyan-500 transition cursor-pointer inline-flex items-center justify-center shadow-sm shrink-0" 
                      title="Download ${baseName}" aria-label="Download ${baseName}">
                ${NEXUS_DOWNLOAD_SVG}
              </button>
            </div>
          </div>
        </div>
      `;
    }).join('');

    html += `
      <div class="mt-2.5 pt-2 border-t border-slate-800/80">
        <div class="flex items-center gap-1.5 mb-1.5 text-[10px] font-mono text-slate-400 font-semibold uppercase tracking-wider">
          <span>📎</span> <span>Deliverables & File Downloads (${documents.length})</span>
        </div>
        <div class="flex flex-col gap-1.5">
          ${docCards}
        </div>
      </div>
    `;
  }

  return `<div data-artifacts-wrap>${html}${overflowBarHtml}</div>`;
}

window.expandOverflowArtifactsCard = function(key, btn) {
  const entry = window._artifactOverflowStore && window._artifactOverflowStore[key];
  if (!entry) return;
  const wrap = btn && btn.closest('[data-artifacts-wrap]');
  if (!wrap) return;
  wrap.outerHTML = renderServerArtifactsCards(entry.paths, entry.roomId, true);
};

// Backwards compatibility alias
window.renderServerArtifactsCards = renderServerArtifactsCards;
window.renderServerArtifactsPills = renderServerArtifactsCards;
function renderServerArtifactsPills(paths, roomId) {
  return renderServerArtifactsCards(paths, roomId);
}

async function downloadServerFile(filePath, triggerEl = null) {
  try {
    const resolved = triggerEl && triggerEl.closest ? triggerEl.closest('[data-artifact-card]')?.querySelector('[data-artifact-meta]')?.dataset.absPath : '';
    let targetPath = resolved || filePath;
    if (!targetPath) return;
    if (targetPath.includes('path=')) {
      try {
        const u = new URL(targetPath, window.location.origin);
        targetPath = u.searchParams.get('path') || targetPath;
      } catch (e) {
        const m = targetPath.match(/path=([^&]+)/);
        if (m) targetPath = decodeURIComponent(m[1]);
      }
    }
    const token = (typeof NEXUSDESK_TOKEN !== 'undefined' && NEXUSDESK_TOKEN) ? NEXUSDESK_TOKEN : '';
    const roomParam = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? `&room_id=${encodeURIComponent(activeWarRoomId)}` : '';
    const infoUrl = `/api/fs/stat?path=${encodeURIComponent(targetPath)}${roomParam}${token ? `&token=${encodeURIComponent(token)}` : ''}`;
    try {
      const checkRes = await fetch(infoUrl);
      if (!checkRes.ok) {
        const errData = await checkRes.json().catch(() => ({}));
        const msg = errData.detail || `File not found (HTTP ${checkRes.status})`;
        if (typeof showToast === 'function') showToast(`Download failed: ${msg}`, 'error');
        else alert(`Download failed: ${msg}`);
        return;
      }
      const infoData = await checkRes.json().catch(() => ({}));
      if (infoData.path) targetPath = infoData.path;
    } catch (_) {}

    const url = `/api/fs/download?path=${encodeURIComponent(targetPath)}${roomParam}${token ? `&token=${encodeURIComponent(token)}` : ''}`;
    const a = document.createElement('a');
    a.href = url;
    a.download = targetPath.split('/').pop();
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } catch (e) {
    if (typeof showToast === 'function') showToast('Failed to initiate download: ' + e, 'error');
    else alert('Failed to initiate download: ' + e);
  }
}

// BL-FILE-13 & BL-EVO-17: Rich Universal Artifact Viewer (PDF, Markdown, CSV/TSV table, HTML, image, syntax-highlighted code, office pairing)
let currentPreviewKind = 'text';
let currentPreviewUrl = '';
let currentPreviewShowRaw = false;
let currentPreviewXlsxData = null;
let currentPreviewXlsxSheetIdx = 0;
let currentPreviewArchiveData = null;
let currentPreviewArchiveEntry = '';
let currentPreviewArchiveEntryState = null;
let currentPreviewMtime = null;
let currentPreviewTruncated = false;
let currentPreviewEditable = false;
let currentPreviewReturnKind = 'text';
let fsPreviewShowLineNumbers = true;
const FS_PREVIEW_CONTAINERS = ['text', 'editor', 'html', 'image', 'video', 'audio', 'pdf', 'md', 'table', 'binary', 'archive'];
const FS_VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.m4v', '.ogv', '.mkv']);
const FS_AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.flac', '.weba']);
const FS_NON_EDITABLE_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf',
  '.xlsx', '.xlsm', '.xls', '.docx', '.doc', '.pptx', '.ppt', '.odt', '.ods', '.odp',
  '.zip', '.tar', '.gz', '.tgz', '.tbz2', '.txz', '.7z',
  '.bin', '.exe', '.so', '.dll', '.dylib', '.pyc', '.parquet', '.idx', '.db', '.sqlite', '.sqlite3',
  '.woff', '.woff2', '.ttf', '.mp3', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.flac', '.weba', '.mp4', '.webm', '.mov', '.m4v', '.ogv', '.mkv'
]);
const FS_HIGHLIGHT_MAX_CHARS = 200000;
const FS_HIGHLIGHT_MAX_LINES = 4000;
const FS_CODE_EXT_LANG_MAP = {
  '.py': 'python', '.pyw': 'python',
  '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascript',
  '.ts': 'typescript', '.tsx': 'typescript',
  '.sh': 'bash', '.bash': 'bash', '.zsh': 'bash',
  '.json': 'json', '.jsonl': 'json',
  '.sql': 'sql',
  '.yaml': 'yaml', '.yml': 'yaml',
  '.css': 'css', '.scss': 'scss',
  '.html': 'xml', '.htm': 'xml', '.xml': 'xml', '.svg': 'xml',
  '.toml': 'ini', '.ini': 'ini', '.conf': 'ini',
  '.md': 'markdown', '.rs': 'rust', '.go': 'go', '.java': 'java',
  '.c': 'c', '.cpp': 'cpp', '.h': 'c', '.hpp': 'cpp', '.php': 'php', '.rb': 'ruby'
};

function updateFsLineNumbersUi() {
  const codeEl = document.getElementById('fs-quickview-code');
  const btn = document.getElementById('fs-quickview-linenums-btn');
  const lbl = document.getElementById('fs-quickview-ln-lbl');
  if (codeEl) codeEl.classList.toggle('fs-with-ln', fsPreviewShowLineNumbers);
  if (lbl) lbl.innerText = fsPreviewShowLineNumbers ? 'Lines: ON' : 'Lines: OFF';
  if (btn) {
    btn.classList.toggle('border-cyan-500/40', fsPreviewShowLineNumbers);
    btn.classList.toggle('text-cyan-300', fsPreviewShowLineNumbers);
    btn.classList.toggle('border-slate-700', !fsPreviewShowLineNumbers);
    btn.classList.toggle('text-slate-400', !fsPreviewShowLineNumbers);
  }
}

window.toggleFsLineNumbers = function() {
  fsPreviewShowLineNumbers = !fsPreviewShowLineNumbers;
  updateFsLineNumbersUi();
};

function splitHighlightedHtmlLines(html) {
  const rawLines = String(html).split('\n');
  const openTags = [];
  return rawLines.map(line => {
    const prefix = openTags.join('');
    // Update open-tag stack across tokens in this line before balancing close tags
    const tagRegex = /<\/?span\b[^>]*>/g;
    let m;
    while ((m = tagRegex.exec(line)) !== null) {
      if (m[0].startsWith('</')) {
        if (openTags.length) openTags.pop();
      } else {
        openTags.push(m[0]);
      }
    }
    const suffix = '</span>'.repeat(openTags.length);
    return prefix + line + suffix;
  });
}

function renderFsCodePreview(codeEl, content, ext, opts = {}) {
  if (!codeEl) return { highlighted: false, lang: null, lines: 0 };
  const text = content || '';
  const lineCount = text ? text.split('\n').length : 0;
  const lang = FS_CODE_EXT_LANG_MAP[ext] || null;
  const isModal = !opts.skipModalControls;
  const showLn = opts.showLineNumbers !== undefined ? Boolean(opts.showLineNumbers) : fsPreviewShowLineNumbers;
  const lnBtn = isModal ? document.getElementById('fs-quickview-linenums-btn') : null;

  // Performance guard: very large files fall back cleanly to raw plain text
  if (text.length > FS_HIGHLIGHT_MAX_CHARS || lineCount > FS_HIGHLIGHT_MAX_LINES) {
    codeEl.classList.remove('fs-with-ln');
    codeEl.innerText = text;
    if (lnBtn) lnBtn.classList.add('hidden');
    return { highlighted: false, fastFallback: true, lang, lines: lineCount };
  }

  if (isModal) {
    if (lnBtn) lnBtn.classList.remove('hidden');
    updateFsLineNumbersUi();
  } else {
    codeEl.classList.toggle('fs-with-ln', showLn);
  }

  let htmlContent = '';
  let didHighlight = false;
  if (lang && typeof hljs !== 'undefined' && hljs.getLanguage(lang)) {
    try {
      htmlContent = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
      didHighlight = true;
    } catch (e) {
      htmlContent = escapeFsHtml(text);
    }
  } else {
    htmlContent = escapeFsHtml(text);
  }

  const lines = splitHighlightedHtmlLines(htmlContent);
  const linesHtml = lines
    .map((lineHtml, idx) => `<span class="fs-code-line" data-ln="${idx + 1}"><span class="fs-code-src">${lineHtml || ' '}</span></span>`)
    .join('');
  codeEl.innerHTML = `<code class="hljs${lang ? ` language-${lang}` : ''}">${linesHtml}</code>`;
  return { highlighted: didHighlight, fastFallback: false, lang, lines: lines.length };
}

function fsPreviewUrl(filePath) {
  const token = (typeof NEXUSDESK_TOKEN !== 'undefined' && NEXUSDESK_TOKEN) ? NEXUSDESK_TOKEN : '';
  return `/api/fs/preview?path=${encodeURIComponent(filePath)}${token ? `&token=${encodeURIComponent(token)}` : ''}`;
}

function showFsPreviewContainer(kind) {
  FS_PREVIEW_CONTAINERS.forEach(k => {
    const el = document.getElementById(`fs-quickview-${k === 'text' ? 'text' : k}-container`);
    if (el) el.classList.toggle('hidden', k !== kind);
  });
  currentPreviewKind = kind;
}

function escapeFsHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function parseDelimitedText(text, delim) {
  const rows = [];
  let row = [], cell = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') inQ = false;
      else cell += c;
    } else if (c === '"') inQ = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function renderFsTableRows(rows, totalRows = null) {
  const MAX_ROWS = 1000;
  if (!rows || rows.length === 0) return '<div class="p-4 text-xs font-mono text-slate-500">Empty sheet or file.</div>';
  const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
  const head = rows[0] || [];
  const colCount = Math.max(head.length, maxCols);
  const body = rows.slice(1, MAX_ROWS + 1);
  const th = Array.from({ length: colCount }, (_, ci) => {
    const h = head[ci] !== undefined && head[ci] !== '' ? head[ci] : `Col ${ci + 1}`;
    return `<th class="sticky top-0 bg-slate-900 text-cyan-300 text-left px-3 py-1.5 border-b border-slate-700 font-semibold whitespace-nowrap">${escapeFsHtml(h)}</th>`;
  }).join('');
  const tr = body.map((r, i) => `<tr class="${i % 2 ? 'bg-slate-900/40' : ''}">${Array.from({ length: colCount }, (_, ci) => `<td class="px-3 py-1 border-b border-slate-800/70 text-slate-200 whitespace-nowrap">${escapeFsHtml(r[ci] ?? '')}</td>`).join('')}</tr>`).join('');
  const actualTotal = totalRows !== null ? totalRows - 1 : rows.length - 1;
  const shown = body.length;
  const note = actualTotal > shown ? `<div class="p-2 text-[10px] font-mono text-amber-400">Showing first ${shown} of ${actualTotal} data rows. Download the file for full data.</div>` : '';
  return `<table class="min-w-full text-[11px] font-mono border-collapse"><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table>${note}`;
}

function renderFsTable(text, delim) {
  const rows = parseDelimitedText(text, delim);
  return renderFsTableRows(rows);
}

function renderFsXlsxSheet(sheetIdx = 0) {
  const data = currentPreviewXlsxData;
  if (!data || !Array.isArray(data.sheets) || data.sheets.length === 0) {
    const body = document.getElementById('fs-quickview-table-body');
    if (body) body.innerHTML = '<div class="p-4 text-xs font-mono text-slate-500">Workbook has no sheets.</div>';
    return;
  }
  const idx = Math.max(0, Math.min(sheetIdx, data.sheets.length - 1));
  currentPreviewXlsxSheetIdx = idx;
  const sheet = data.sheets[idx];

  const tabsEl = document.getElementById('fs-quickview-xlsx-tabs');
  if (tabsEl) {
    tabsEl.classList.remove('hidden');
    tabsEl.innerHTML = data.sheets.map((s, i) => {
      const active = i === idx;
      const cls = active
        ? 'bg-cyan-950/90 border-cyan-500/60 text-cyan-200 font-semibold'
        : 'bg-slate-900/90 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700';
      return `<button type="button" onclick="selectFsXlsxSheet(${i})" class="px-2.5 py-1 rounded-lg border text-[11px] font-mono whitespace-nowrap transition cursor-pointer shrink-0 ${cls}">${escapeFsHtml(s.name)} <span class="text-[9px] opacity-70">(${s.total_rows})</span></button>`;
    }).join('');
  }

  const kb = ((data.size || 0) / 1024).toFixed(1);
  const tm = document.getElementById('fs-quickview-table-meta');
  if (tm) {
    tm.innerText = `📊 Excel Workbook • ${data.sheets.length} sheet${data.sheets.length === 1 ? '' : 's'} • ${kb} KB • ${sheet.name} (${sheet.total_rows} rows × ${sheet.total_cols} cols)`;
  }
  const body = document.getElementById('fs-quickview-table-body');
  if (body) {
    body.innerHTML = renderFsTableRows(sheet.rows, sheet.truncated ? sheet.total_rows : null);
    body.scrollTop = 0;
    body.scrollLeft = 0;
  }
}

window.selectFsXlsxSheet = function(idx) {
  renderFsXlsxSheet(idx);
};

// BL-WAR-69: Sleek proportional custom dark audio player shared by View & Canvas
function _fmtAudioTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

window.unmountNexusAudioPlayer = function(container) {
  if (!container) return;
  const audio = container.querySelector('audio');
  if (audio) {
    try { audio.pause(); } catch (_) {}
    audio.removeAttribute('src');
    try { audio.load(); } catch (_) {}
  }
  container.innerHTML = '';
};

window.mountNexusAudioPlayer = function(container, srcUrl, fileName = 'Audio Track') {
  if (!container) return;
  window.unmountNexusAudioPlayer(container);
  const playSvg = '<svg class="w-3.5 h-3.5 translate-x-[0.5px]" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>';
  const pauseSvg = '<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>';
  const volOnSvg = '<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>';
  const volOffSvg = '<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>';
  const safeName = String(fileName || 'Audio Track').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  container.innerHTML = `
    <div class="w-full rounded-2xl bg-[#111621] border border-white/[0.1] p-3.5 shadow-xl space-y-2.5">
      <div class="flex items-center gap-2.5 min-w-0">
        <span class="w-8 h-8 rounded-lg bg-cyan-500/10 border border-cyan-500/25 flex items-center justify-center text-sm shrink-0">🎵</span>
        <span class="text-xs font-mono text-slate-200 font-semibold truncate flex-1" title="${safeName}">${safeName}</span>
      </div>
      <div class="flex items-center gap-2.5 bg-[#090b0f] border border-white/[0.08] rounded-full px-2.5 py-1.5">
        <button type="button" data-nx-play class="w-7 h-7 rounded-full bg-cyan-500/90 hover:bg-cyan-400 text-[#061016] flex items-center justify-center shrink-0 transition cursor-pointer" title="Play / Pause">${playSvg}</button>
        <span data-nx-cur class="text-[10px] font-mono text-slate-300 w-8 text-right shrink-0">0:00</span>
        <input type="range" data-nx-seek min="0" max="1000" value="0" class="flex-1 min-w-0 h-1 rounded-full appearance-none bg-slate-700 accent-cyan-400 cursor-pointer" aria-label="Seek audio" />
        <span data-nx-dur class="text-[10px] font-mono text-slate-500 w-8 shrink-0">0:00</span>
        <button type="button" data-nx-mute class="w-6 h-6 rounded-full text-slate-400 hover:text-white hover:bg-white/[0.08] flex items-center justify-center shrink-0 transition cursor-pointer" title="Mute / Unmute">${volOnSvg}</button>
      </div>
      <audio preload="metadata" src="${srcUrl}" class="hidden"></audio>
    </div>`;

  const audio = container.querySelector('audio');
  const playBtn = container.querySelector('[data-nx-play]');
  const muteBtn = container.querySelector('[data-nx-mute]');
  const seek = container.querySelector('[data-nx-seek]');
  const curEl = container.querySelector('[data-nx-cur]');
  const durEl = container.querySelector('[data-nx-dur]');

  playBtn.addEventListener('click', () => {
    if (audio.paused) audio.play().catch(() => {});
    else audio.pause();
  });
  audio.addEventListener('play', () => { playBtn.innerHTML = pauseSvg; });
  audio.addEventListener('pause', () => { playBtn.innerHTML = playSvg; });
  audio.addEventListener('ended', () => { playBtn.innerHTML = playSvg; seek.value = '0'; });
  audio.addEventListener('loadedmetadata', () => { durEl.textContent = _fmtAudioTime(audio.duration); });
  audio.addEventListener('timeupdate', () => {
    curEl.textContent = _fmtAudioTime(audio.currentTime);
    if (audio.duration > 0) seek.value = String(Math.round((audio.currentTime / audio.duration) * 1000));
  });
  seek.addEventListener('input', () => {
    if (audio.duration > 0) audio.currentTime = (Number(seek.value) / 1000) * audio.duration;
  });
  muteBtn.addEventListener('click', () => {
    audio.muted = !audio.muted;
    muteBtn.innerHTML = audio.muted ? volOffSvg : volOnSvg;
  });
};

async function openFsQuickViewModal(filePath) {
  if (!filePath) return;
  if (filePath.includes('path=')) {
    try {
      const u = new URL(filePath, window.location.origin);
      filePath = u.searchParams.get('path') || filePath;
    } catch (e) {
      const m = filePath.match(/path=([^&]+)/);
      if (m) filePath = decodeURIComponent(m[1]);
    }
  }
  currentPreviewPath = filePath;
  currentPreviewContentText = '';
  currentPreviewShowRaw = false;
  currentPreviewUrl = '';
  currentPreviewXlsxData = null;
  currentPreviewXlsxSheetIdx = 0;
  currentPreviewArchiveData = null;
  currentPreviewArchiveEntry = '';
  currentPreviewArchiveEntryState = null;
  currentPreviewMtime = null;
  currentPreviewTruncated = false;
  currentPreviewEditable = false;
  currentPreviewReturnKind = 'text';
  updateFsQuickViewEditButton();
  const modal = document.getElementById('modal-fs-quickview');
  const title = document.getElementById('fs-quickview-title');
  const pathEl = document.getElementById('fs-quickview-path');
  const icon = document.getElementById('fs-quickview-icon');
  const spinner = document.getElementById('fs-quickview-spinner');
  const codeEl = document.getElementById('fs-quickview-code');
  const metaEl = document.getElementById('fs-quickview-meta');
  const iframeEl = document.getElementById('fs-quickview-iframe');
  const imgEl = document.getElementById('fs-quickview-img');
  const pdfFrame = document.getElementById('fs-quickview-pdf-frame');

  if (!modal) return;
  const baseName = filePath.split('/').pop();
  if (title) title.innerText = baseName.toUpperCase();
  if (pathEl) pathEl.innerText = filePath;

  modal.classList.remove('hidden');
  if (spinner) spinner.classList.remove('hidden');
  FS_PREVIEW_CONTAINERS.forEach(k => {
    const el = document.getElementById(`fs-quickview-${k}-container`);
    if (el) el.classList.add('hidden');
  });

  const ext = baseName.includes('.') ? baseName.slice(baseName.lastIndexOf('.')).toLowerCase() : '';
  const token = (typeof NEXUSDESK_TOKEN !== 'undefined' && NEXUSDESK_TOKEN) ? NEXUSDESK_TOKEN : '';
  const url = fsPreviewUrl(filePath);

  try {
    if (ext === '.html' || ext === '.htm') {
      if (icon) icon.innerText = '🌐';
      if (iframeEl) iframeEl.src = url;
      currentPreviewUrl = url;
      currentPreviewEditable = true;
      currentPreviewReturnKind = 'html';
      updateFsQuickViewEditButton();
      showFsPreviewContainer('html');
    } else if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico'].includes(ext)) {
      if (icon) icon.innerText = '🖼️';
      if (imgEl) imgEl.src = url;
      currentPreviewUrl = url;
      showFsPreviewContainer('image');
    } else if (FS_VIDEO_EXTS.has(ext)) {
      if (icon) icon.innerText = '🎬';
      const videoEl = document.getElementById('fs-quickview-video');
      if (videoEl) {
        videoEl.src = url;
        videoEl.load();
      }
      currentPreviewUrl = url;
      showFsPreviewContainer('video');
    } else if (FS_AUDIO_EXTS.has(ext)) {
      if (icon) icon.innerText = '🎵';
      const audioHost = document.getElementById('fs-quickview-audio-player');
      if (audioHost && typeof window.mountNexusAudioPlayer === 'function') {
        window.mountNexusAudioPlayer(audioHost, url, baseName);
      }
      currentPreviewUrl = url;
      showFsPreviewContainer('audio');
    } else if (ext === '.pdf') {
      if (icon) icon.innerText = '📕';
      if (pdfFrame) pdfFrame.src = url;
      const pm = document.getElementById('fs-quickview-pdf-meta');
      if (pm) pm.innerText = 'Native PDF viewer';
      currentPreviewUrl = url;
      showFsPreviewContainer('pdf');
    } else {
      const res = await fetch(`/api/fs/preview?path=${encodeURIComponent(filePath)}`, {
        headers: token ? { 'X-NexusDesk-Token': token } : {}
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to read file');

      if (data.kind === 'archive') {
        if (icon) icon.innerText = '📦';
        currentPreviewArchiveData = data;
        renderFsArchiveExplorer(data);
        showFsPreviewContainer('archive');
        if (data.default_entry) {
          previewFsArchiveEntry(data.default_entry);
        }
      } else if (data.kind === 'xlsx') {
        if (icon) icon.innerText = '📊';
        currentPreviewXlsxData = data;
        const rawBtn = document.getElementById('fs-quickview-raw-btn');
        if (rawBtn) rawBtn.classList.add('hidden');
        renderFsXlsxSheet(0);
        showFsPreviewContainer('table');
      } else if (data.kind === 'office') {
        if (icon) icon.innerText = '📊';
        if (data.paired_pdf) {
          // Show the LibreOffice-rendered PDF twin of the office document
          const pdfUrl = fsPreviewUrl(data.paired_pdf);
          if (pdfFrame) pdfFrame.src = pdfUrl;
          const pl = document.getElementById('fs-quickview-pdf-label');
          if (pl) pl.innerText = `📕 PDF render of ${baseName}`;
          const pm = document.getElementById('fs-quickview-pdf-meta');
          if (pm) pm.innerText = 'Use Download for the original Office file';
          currentPreviewUrl = pdfUrl;
          showFsPreviewContainer('pdf');
        } else {
          const bm = document.getElementById('fs-quickview-binary-msg');
          if (bm) bm.innerText = `${baseName} is an Office document with no PDF render beside it. Ask an agent to convert it (libreoffice --headless --convert-to pdf) or download it.`;
          showFsPreviewContainer('binary');
        }
      } else if (data.kind === 'binary') {
        if (icon) icon.innerText = '🗂️';
        const kb = (data.size / 1024).toFixed(1);
        const bm = document.getElementById('fs-quickview-binary-msg');
        if (bm) bm.innerText = `${baseName} (${data.mime_type || 'binary'}, ${kb} KB) has no inline preview. Download it to open locally.`;
        showFsPreviewContainer('binary');
      } else {
        currentPreviewContentText = data.content || '';
        currentPreviewMtime = data.mtime ?? null;
        currentPreviewTruncated = Boolean(data.truncated);
        currentPreviewEditable = !currentPreviewTruncated && !FS_NON_EDITABLE_EXTS.has(ext);
        const kb = (data.size / 1024).toFixed(1);
        const renderInfo = renderFsCodePreview(codeEl, currentPreviewContentText, ext);
        const langBadge = renderInfo.highlighted && renderInfo.lang ? `${renderInfo.lang.toUpperCase()} • ` : '';
        const linesBadge = renderInfo.lines ? `${renderInfo.lines} lines • ` : '';
        const fallbackBadge = renderInfo.fastFallback ? ' • Plain-text fast mode' : '';
        const metaTxt = `${langBadge}${linesBadge}${data.mime_type || 'text'} • ${kb} KB${data.truncated ? ' (Preview Truncated at 2MB)' : ''}${fallbackBadge}`;
        if (metaEl) metaEl.innerText = metaTxt;

        if (ext === '.md' && typeof marked !== 'undefined') {
          if (icon) icon.innerText = '📝';
          const body = document.getElementById('fs-quickview-md-body');
          if (body) body.innerHTML = marked.parse(currentPreviewContentText);
          currentPreviewReturnKind = 'md';
          showFsPreviewContainer('md');
        } else if (ext === '.csv' || ext === '.tsv') {
          if (icon) icon.innerText = '📊';
          const tabsEl = document.getElementById('fs-quickview-xlsx-tabs');
          if (tabsEl) tabsEl.classList.add('hidden');
          const rawBtn = document.getElementById('fs-quickview-raw-btn');
          if (rawBtn) rawBtn.classList.remove('hidden');
          const body = document.getElementById('fs-quickview-table-body');
          if (body) body.innerHTML = renderFsTable(currentPreviewContentText, ext === '.tsv' ? '\t' : ',');
          const tm = document.getElementById('fs-quickview-table-meta');
          if (tm) tm.innerText = `📊 Data Table • ${metaTxt}`;
          currentPreviewReturnKind = 'table';
          showFsPreviewContainer('table');
        } else {
          if (icon) icon.innerText = ext === '.py' ? '⚡' : (renderInfo.highlighted ? '💻' : '📄');
          currentPreviewReturnKind = 'text';
          showFsPreviewContainer('text');
        }
        updateFsQuickViewEditButton();
      }
    }
  } catch (err) {
    showFsPreviewContainer('text');
    if (codeEl) codeEl.innerText = `Error loading artifact preview: ${err.message || err}`;
    if (metaEl) metaEl.innerText = 'ERROR';
  } finally {
    if (spinner) spinner.classList.add('hidden');
  }
}

// Toggle between rendered (markdown/table) and raw text views
function toggleFsPreviewRaw() {
  currentPreviewShowRaw = !currentPreviewShowRaw;
  if (currentPreviewShowRaw) {
    const prev = currentPreviewKind;
    showFsPreviewContainer('text');
    currentPreviewKind = prev; // remember rendered kind for toggling back
  } else {
    const ext = (currentPreviewPath.split('.').pop() || '').toLowerCase();
    showFsPreviewContainer(ext === 'md' ? 'md' : 'table');
  }
}

function _formatFsBytes(bytes) {
  const b = Number(bytes || 0);
  if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  if (b >= 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${b} B`;
}

function _archiveEntryIcon(kind, name) {
  const lower = (name || '').toLowerCase();
  if (kind === 'image') return '🖼️';
  if (kind === 'html') return '🌐';
  if (kind === 'pdf') return '📕';
  if (kind === 'xlsx' || kind === 'table') return '📊';
  if (kind === 'md') return '📝';
  if (lower.endsWith('.css') || lower.endsWith('.scss')) return '🎨';
  if (lower.endsWith('.json') || lower.endsWith('.jsonl')) return '📋';
  if (kind === 'code') return '⚡';
  if (kind === 'office') return '📑';
  return '📄';
}

function _archiveEntryUrl(entryPath, opts = {}) {
  const token = (typeof NEXUSDESK_TOKEN !== 'undefined' && NEXUSDESK_TOKEN) ? NEXUSDESK_TOKEN : '';
  const roomParam = (typeof activeWarRoomId !== 'undefined' && activeWarRoomId) ? `&room_id=${encodeURIComponent(activeWarRoomId)}` : '';
  const rawQ = opts.raw ? '&raw=1' : '';
  const dlQ = opts.download ? '&download=1' : '';
  const tokQ = token ? `&token=${encodeURIComponent(token)}` : '';
  return `/api/fs/archive-entry?path=${encodeURIComponent(currentPreviewPath)}&entry=${encodeURIComponent(entryPath)}${rawQ}${dlQ}${roomParam}${tokQ}`;
}

function renderFsArchiveTreeList(filterText = '') {
  const treeEl = document.getElementById('fs-archive-tree');
  if (!treeEl || !currentPreviewArchiveData) return;
  const q = filterText.trim().toLowerCase();
  const entries = (currentPreviewArchiveData.entries || []).filter((e) => {
    return !q || e.path.toLowerCase().includes(q) || e.name.toLowerCase().includes(q);
  });
  if (entries.length === 0) {
    treeEl.innerHTML = '<div class="py-4 text-center text-[11px] text-slate-500">No archive entries match filter.</div>';
    return;
  }

  // Group visually by directory folder
  const grouped = [];
  let lastDir = null;
  entries.forEach((e) => {
    const dirLbl = e.dir || '(root)';
    if (dirLbl !== lastDir) {
      lastDir = dirLbl;
      grouped.push(`<div class="px-2 pt-2 pb-0.5 text-[9.5px] font-bold text-slate-500 uppercase tracking-wider truncate" title="${escapeFsHtml(dirLbl)}">📁 ${escapeFsHtml(dirLbl)}</div>`);
    }
    const isSel = currentPreviewArchiveEntry === e.path;
    const encPath = encodeURIComponent(e.path);
    const ic = _archiveEntryIcon(e.kind, e.name);
    grouped.push(`
      <div class="group flex items-center justify-between gap-1 px-2 py-1 rounded-lg cursor-pointer transition border ${
        isSel
          ? 'bg-cyan-950/70 border-cyan-500/50 text-cyan-100'
          : 'border-transparent hover:bg-slate-800/80 text-slate-300'
      }" onclick="previewFsArchiveEntry(decodeURIComponent('${encPath}'))" title="${escapeFsHtml(e.path)}">
        <div class="flex items-center gap-1.5 min-w-0 flex-1">
          <span class="shrink-0 text-xs">${ic}</span>
          <span class="truncate ${isSel ? 'font-semibold text-cyan-200' : ''}">${escapeFsHtml(e.name)}</span>
        </div>
        <div class="flex items-center gap-1 shrink-0">
          <span class="text-[9px] text-slate-500">${_formatFsBytes(e.size)}</span>
          <button type="button" onclick="event.stopPropagation(); downloadFsArchiveEntry(decodeURIComponent('${encPath}'))"
                  class="opacity-70 sm:opacity-0 sm:group-hover:opacity-100 px-1 py-0.5 rounded bg-slate-900 hover:bg-cyan-950 text-cyan-300 text-[9px] transition cursor-pointer inline-flex items-center" title="Download this file only">${NEXUS_DOWNLOAD_SVG}</button>
        </div>
      </div>
    `);
  });
  treeEl.innerHTML = grouped.join('');
}

function renderFsArchiveExplorer(data) {
  const metaEl = document.getElementById('fs-archive-meta');
  const picksEl = document.getElementById('fs-archive-quick-picks');
  const filterEl = document.getElementById('fs-archive-filter-input');
  if (filterEl) filterEl.value = '';
  if (metaEl) {
    const ratio = data.total_uncompressed > 0 && data.size > 0
      ? ` · ${Math.max(0, Math.round((1 - data.size / data.total_uncompressed) * 100))}% compressed`
      : '';
    metaEl.innerText = `📦 ${data.total_files} file${data.total_files === 1 ? '' : 's'} · ${_formatFsBytes(data.size)} zipped (${_formatFsBytes(data.total_uncompressed)} extracted${ratio})`;
  }
  if (picksEl) {
    const picks = Array.isArray(data.quick_picks) ? data.quick_picks : [];
    picksEl.innerHTML = picks.map((p) => {
      const encPath = encodeURIComponent(p.path);
      return `<button type="button" onclick="previewFsArchiveEntry(decodeURIComponent('${encPath}'))" class="px-2 py-0.5 rounded-md bg-slate-900 hover:bg-cyan-950/70 border border-slate-700/80 hover:border-cyan-500/60 text-[10px] font-mono text-slate-200 hover:text-cyan-200 transition cursor-pointer flex items-center gap-1">${_archiveEntryIcon(p.kind, p.name)} <span>${escapeFsHtml(p.name)}</span></button>`;
    }).join('');
  }
  renderFsArchiveTreeList('');
}

window.filterFsArchiveEntries = function(q) {
  renderFsArchiveTreeList(q || '');
};

window.downloadFsArchiveEntry = function(entryPath) {
  if (!currentPreviewPath || !entryPath) return;
  const a = document.createElement('a');
  a.href = _archiveEntryUrl(entryPath, { download: true });
  a.download = entryPath.split('/').pop();
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
};

window.downloadCurrentArchiveEntry = function() {
  if (currentPreviewArchiveEntry) downloadFsArchiveEntry(currentPreviewArchiveEntry);
};

function renderArchiveEntryBodyContent() {
  const st = currentPreviewArchiveEntryState;
  const bodyEl = document.getElementById('fs-archive-entry-body');
  if (!st || !bodyEl) return;

  const entryPath = st.entry;
  const ext = st.ext || '';
  const showRaw = !!st.showRaw;
  const rawBtn = document.getElementById('fs-archive-entry-raw-btn');
  if (rawBtn) {
    const supportsToggle = st.kind === 'md' || st.kind === 'table' || st.kind === 'html';
    rawBtn.classList.toggle('hidden', !supportsToggle);
    if (supportsToggle) rawBtn.innerText = showRaw ? 'Rendered' : 'Raw';
  }

  if (st.kind === 'image') {
    const rawUrl = _archiveEntryUrl(entryPath, { raw: true });
    currentPreviewUrl = rawUrl;
    bodyEl.innerHTML = `<div class="flex-1 min-h-0 flex items-center justify-center overflow-auto bg-[#090d13] rounded-lg border border-slate-800/80 p-3"><img src="${rawUrl}" alt="${escapeFsHtml(st.name)}" class="max-w-full max-h-full object-contain rounded shadow-lg" /></div>`;
    return;
  }

  if (st.kind === 'pdf') {
    const rawUrl = _archiveEntryUrl(entryPath, { raw: true });
    currentPreviewUrl = rawUrl;
    bodyEl.innerHTML = `<iframe src="${rawUrl}" class="flex-1 w-full bg-slate-200 rounded-lg border border-slate-700"></iframe>`;
    return;
  }

  if (st.kind === 'html' && !showRaw) {
    const rawUrl = _archiveEntryUrl(entryPath, { raw: true });
    currentPreviewUrl = rawUrl;
    bodyEl.innerHTML = `<iframe src="${rawUrl}" class="flex-1 w-full bg-white rounded-lg border border-slate-700" sandbox="allow-scripts allow-same-origin"></iframe>`;
    return;
  }

  if (st.kind === 'xlsx') {
    const sheets = st.sheets || [];
    if (!sheets.length) {
      bodyEl.innerHTML = '<div class="p-4 text-xs font-mono text-slate-500">Workbook has no sheets.</div>';
      return;
    }
    const idx = Math.max(0, Math.min(st.sheetIdx || 0, sheets.length - 1));
    const sheet = sheets[idx];
    const tabsHtml = sheets.map((s, i) => `
      <button type="button" onclick="selectFsArchiveXlsxSheet(${i})" class="px-2 py-0.5 rounded-md border text-[10px] font-mono whitespace-nowrap cursor-pointer ${i === idx ? 'bg-cyan-950/90 border-cyan-500/60 text-cyan-200 font-semibold' : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'}">${escapeFsHtml(s.name)} (${s.total_rows})</button>
    `).join('');
    bodyEl.innerHTML = `
      <div class="flex items-center gap-1.5 mb-2 overflow-x-auto pb-1 custom-scrollbar shrink-0">${tabsHtml}</div>
      <div class="flex-1 min-h-0 overflow-auto bg-[#090d13] border border-slate-800/80 rounded-lg custom-scrollbar">${renderFsTableRows(sheet.rows, sheet.truncated ? sheet.total_rows : null)}</div>
    `;
    return;
  }

  if (st.kind === 'binary') {
    currentPreviewUrl = '';
    bodyEl.innerHTML = `
      <div class="flex-1 flex flex-col items-center justify-center gap-2 text-center">
        <div class="text-3xl">🗂️</div>
        <div class="text-xs font-mono text-slate-300">${escapeFsHtml(st.name)} (${escapeFsHtml(st.mime_type || 'binary')}, ${_formatFsBytes(st.size)}) cannot be previewed as text.</div>
        <button type="button" onclick="downloadCurrentArchiveEntry()" class="px-3 py-1 rounded-lg bg-cyan-950 hover:bg-cyan-900 border border-cyan-700 text-cyan-300 text-xs font-mono cursor-pointer inline-flex items-center gap-1.5">${NEXUS_DOWNLOAD_SVG} <span>Download Entry</span></button>
      </div>
    `;
    return;
  }

  currentPreviewUrl = '';
  currentPreviewContentText = st.content || '';
  if (st.kind === 'md' && !showRaw && typeof marked !== 'undefined') {
    bodyEl.innerHTML = `<div class="flex-1 min-h-0 overflow-auto bg-[#090d13] border border-slate-800/80 rounded-lg p-3.5 prose prose-invert prose-sm max-w-none text-slate-200 select-text custom-scrollbar">${marked.parse(st.content || '')}</div>`;
    return;
  }

  if (st.kind === 'table' && !showRaw) {
    bodyEl.innerHTML = `<div class="flex-1 min-h-0 overflow-auto bg-[#090d13] border border-slate-800/80 rounded-lg custom-scrollbar">${renderFsTable(st.content || '', ext === '.tsv' ? '\t' : ',')}</div>`;
    return;
  }

  const pre = document.createElement('pre');
  pre.className = 'fs-with-ln flex-1 min-h-0 overflow-auto bg-[#090d13] border border-slate-800/80 rounded-lg p-3 text-slate-200 font-mono text-[11px] leading-relaxed whitespace-pre-wrap select-text custom-scrollbar';
  bodyEl.innerHTML = '';
  bodyEl.appendChild(pre);
  renderFsCodePreview(pre, st.content || '', ext);
}

window.toggleFsArchiveEntryRaw = function() {
  if (!currentPreviewArchiveEntryState) return;
  currentPreviewArchiveEntryState.showRaw = !currentPreviewArchiveEntryState.showRaw;
  renderArchiveEntryBodyContent();
};

window.selectFsArchiveXlsxSheet = function(idx) {
  if (!currentPreviewArchiveEntryState) return;
  currentPreviewArchiveEntryState.sheetIdx = idx;
  renderArchiveEntryBodyContent();
};

window.previewFsArchiveEntry = async function(entryPath) {
  if (!currentPreviewPath || !entryPath) return;
  currentPreviewArchiveEntry = entryPath;
  const filterVal = (document.getElementById('fs-archive-filter-input') || {}).value || '';
  renderFsArchiveTreeList(filterVal);

  const titleEl = document.getElementById('fs-archive-entry-title');
  const iconEl = document.getElementById('fs-archive-entry-icon');
  const metaEl = document.getElementById('fs-archive-entry-meta');
  const dlBtn = document.getElementById('fs-archive-entry-dl-btn');
  const bodyEl = document.getElementById('fs-archive-entry-body');
  const baseName = entryPath.split('/').pop();
  if (titleEl) titleEl.innerText = entryPath;
  if (iconEl) iconEl.innerText = '⏳';
  if (dlBtn) dlBtn.classList.remove('hidden');
  if (bodyEl) bodyEl.innerHTML = '<div class="flex-1 flex items-center justify-center text-xs font-mono text-cyan-300">Loading archive entry...</div>';

  try {
    const res = await fetch(_archiveEntryUrl(entryPath));
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    if (iconEl) iconEl.innerText = _archiveEntryIcon(data.kind, data.name || baseName);
    if (metaEl) metaEl.innerText = `${_formatFsBytes(data.size)}${data.truncated ? ' (truncated at 2 MB)' : ''}`;
    currentPreviewArchiveEntryState = { ...data, entry: entryPath, showRaw: false, sheetIdx: 0 };
    renderArchiveEntryBodyContent();
  } catch (err) {
    if (iconEl) iconEl.innerText = '⚠️';
    if (bodyEl) bodyEl.innerHTML = `<div class="flex-1 flex items-center justify-center text-xs font-mono text-rose-400">Error loading entry: ${escapeFsHtml(err.message || err)}</div>`;
  }
};

// Open the current artifact in a separate browser window for full-screen viewing
function openCurrentPreviewInNewWindow() {
  if (!currentPreviewPath) return;
  if (currentPreviewUrl) {
    window.open(currentPreviewUrl, '_blank', 'noopener');
    return;
  }
  // Text-like artifacts: render the already-prepared view into a standalone page
  const baseName = escapeFsHtml(currentPreviewPath.split('/').pop());
  const ext = (currentPreviewPath.split('.').pop() || '').toLowerCase();
  let bodyHtml;
  if (currentPreviewXlsxData && Array.isArray(currentPreviewXlsxData.sheets)) {
    const sheet = currentPreviewXlsxData.sheets[currentPreviewXlsxSheetIdx] || currentPreviewXlsxData.sheets[0];
    bodyHtml = sheet
      ? `<h3 style="margin:0 0 12px;color:#67e8f9;font-size:14px">${escapeFsHtml(sheet.name)} (${sheet.total_rows} rows × ${sheet.total_cols} cols)</h3>` + renderFsTableRows(sheet.rows, sheet.truncated ? sheet.total_rows : null)
      : '<div>Empty workbook</div>';
  } else if (ext === 'md' && typeof marked !== 'undefined') {
    bodyHtml = `<article style="max-width:900px;margin:0 auto;line-height:1.6">${marked.parse(currentPreviewContentText)}</article>`;
  } else if (ext === 'csv' || ext === 'tsv') {
    bodyHtml = renderFsTable(currentPreviewContentText, ext === 'tsv' ? '\t' : ',');
  } else {
    bodyHtml = `<pre style="white-space:pre-wrap;font-size:13px">${escapeFsHtml(currentPreviewContentText)}</pre>`;
  }
  const w = window.open('', '_blank');
  if (!w) { alert('Pop-up blocked: allow pop-ups to open the full-screen view.'); return; }
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${baseName}</title>
    <style>body{background:#0d1117;color:#e6edf3;font-family:ui-monospace,Menlo,monospace;margin:0;padding:20px}
    table{border-collapse:collapse}th,td{padding:4px 10px;border-bottom:1px solid #30363d;text-align:left;white-space:nowrap}
    th{position:sticky;top:0;background:#161b22;color:#67e8f9}a{color:#67e8f9}code{background:#161b22;padding:1px 4px;border-radius:4px}
    pre code{display:block;padding:10px;overflow:auto}</style></head><body>${bodyHtml}</body></html>`);
  w.document.close();
}

function updateFsQuickViewEditButton() {
  const btn = document.getElementById('fs-quickview-edit-btn');
  const lbl = document.getElementById('fs-quickview-edit-lbl');
  if (!btn) return;
  if (!currentPreviewEditable) {
    btn.classList.add('hidden');
    return;
  }
  btn.classList.remove('hidden');
  if (lbl) lbl.innerText = currentPreviewKind === 'editor' ? 'View' : 'Edit';
}

function updateFsQuickViewEditorMeta() {
  const ta = document.getElementById('fs-quickview-textarea');
  const stats = document.getElementById('fs-quickview-editor-stats');
  const dirtyEl = document.getElementById('fs-quickview-editor-dirty');
  if (!ta) return;
  const dirty = ta.value !== currentPreviewContentText;
  const lines = ta.value === '' ? 0 : ta.value.split('\n').length;
  if (stats) stats.innerText = `${lines} lines • ${ta.value.length.toLocaleString()} chars • UTF-8`;
  if (dirtyEl) dirtyEl.classList.toggle('hidden', !dirty);
}

async function toggleFsQuickViewEdit() {
  if (!currentPreviewPath || !currentPreviewEditable) return;
  const ta = document.getElementById('fs-quickview-textarea');
  if (currentPreviewKind === 'editor') {
    const isDirty = ta && ta.value !== currentPreviewContentText;
    if (isDirty && !confirm('Discard unsaved edits?')) return;
    await openFsQuickViewModal(currentPreviewPath);
    return;
  }
  if (currentPreviewTruncated) {
    alert('This file exceeds 2 MB and was truncated in preview; inline editing is disabled.');
    return;
  }
  if (currentPreviewReturnKind === 'html' && !currentPreviewContentText) {
    const token = (typeof NEXUSDESK_TOKEN !== 'undefined' && NEXUSDESK_TOKEN) ? NEXUSDESK_TOKEN : '';
    const res = await fetch(`/api/fs/preview?path=${encodeURIComponent(currentPreviewPath)}&raw=true`, {
      headers: token ? { 'X-NexusDesk-Token': token } : {}
    });
    const data = await res.json();
    if (!res.ok) {
      alert(data.detail || 'Failed to load HTML source for editing');
      return;
    }
    if (data.truncated) {
      currentPreviewTruncated = true;
      alert('This file exceeds 2 MB and cannot be edited inline.');
      return;
    }
    currentPreviewContentText = data.content || '';
    currentPreviewMtime = data.mtime ?? null;
  }
  if (ta) {
    ta.value = currentPreviewContentText || '';
    if (!ta.dataset.editorBound) {
      ta.dataset.editorBound = '1';
      ta.addEventListener('input', updateFsQuickViewEditorMeta);
      ta.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          saveFsQuickViewEdit();
          return;
        }
        if (e.key === 'Tab') {
          e.preventDefault();
          const start = ta.selectionStart;
          const end = ta.selectionEnd;
          ta.value = ta.value.substring(0, start) + '  ' + ta.value.substring(end);
          ta.selectionStart = ta.selectionEnd = start + 2;
          updateFsQuickViewEditorMeta();
        }
      });
    }
    const statusEl = document.getElementById('fs-quickview-editor-status');
    if (statusEl) statusEl.innerText = '';
    updateFsQuickViewEditorMeta();
    showFsPreviewContainer('editor');
    updateFsQuickViewEditButton();
    ta.focus();
  }
}

async function saveFsQuickViewEdit(force = false, switchToView = false) {
  const ta = document.getElementById('fs-quickview-textarea');
  const saveBtn = document.getElementById('fs-quickview-save-btn');
  const saveViewBtn = document.getElementById('fs-quickview-save-view-btn');
  const statusEl = document.getElementById('fs-quickview-editor-status');
  if (!ta || !currentPreviewPath) return;

  const token = (typeof NEXUSDESK_TOKEN !== 'undefined' && NEXUSDESK_TOKEN) ? NEXUSDESK_TOKEN : '';
  if (saveBtn) saveBtn.disabled = true;
  if (saveViewBtn) saveViewBtn.disabled = true;
  if (statusEl) {
    statusEl.className = 'text-sky-400';
    statusEl.innerText = 'Saving to disk...';
  }
  try {
    const res = await fetch('/api/fs/write', {
      method: 'POST',
      headers: Object.assign(
        { 'Content-Type': 'application/json' },
        token ? { 'X-NexusDesk-Token': token } : {}
      ),
      body: JSON.stringify({
        path: currentPreviewPath,
        content: ta.value,
        room_id: (typeof activeWarRoomId !== 'undefined' ? activeWarRoomId : null),
        expected_mtime: currentPreviewMtime,
        force: Boolean(force),
      }),
    });
    if (res.status === 409) {
      if (statusEl) statusEl.innerText = '';
      if (confirm('⚠️ This file was modified on disk since you opened it.\n\nPress OK to overwrite with your edits, or Cancel to keep editing.')) {
        if (saveBtn) saveBtn.disabled = false;
        if (saveViewBtn) saveViewBtn.disabled = false;
        return saveFsQuickViewEdit(true, switchToView);
      }
      return;
    }
    const rawBody = await res.text();
    let data = {};
    try { data = JSON.parse(rawBody); } catch (_) { data = { detail: rawBody || `HTTP ${res.status}` }; }
    if (!res.ok) {
      const errTxt = data.detail || `HTTP ${res.status}`;
      if (statusEl) {
        statusEl.className = 'text-rose-400';
        statusEl.innerText = `Save failed: ${errTxt}`;
      }
      alert(`Save failed: ${errTxt}`);
      return;
    }
    currentPreviewContentText = typeof data.content === 'string' ? data.content : ta.value;
    currentPreviewMtime = data.mtime ?? currentPreviewMtime;
    updateFsQuickViewEditorMeta();
    if (statusEl) {
      statusEl.className = 'text-emerald-400';
      statusEl.innerText = `✓ Saved & verified (${data.size} B)`;
    }
    if (typeof showToast === 'function') showToast(`Saved ${data.name}`, 'success');
    if (typeof refreshWarRoomFilesSidecar === 'function') refreshWarRoomFilesSidecar();
    if (switchToView) {
      await openFsQuickViewModal(currentPreviewPath);
    }
  } catch (err) {
    if (statusEl) {
      statusEl.className = 'text-rose-400';
      statusEl.innerText = `Save error: ${err.message || err}`;
    }
    alert(`Save error: ${err.message || err}`);
  } finally {
    if (saveBtn) saveBtn.disabled = false;
    if (saveViewBtn) saveViewBtn.disabled = false;
  }
}

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && currentPreviewKind === 'editor') {
    const modal = document.getElementById('modal-fs-quickview');
    if (modal && !modal.classList.contains('hidden')) {
      e.preventDefault();
      saveFsQuickViewEdit(false, false);
    }
  }
});

window.toggleFsQuickViewEdit = toggleFsQuickViewEdit;
window.saveFsQuickViewEdit = saveFsQuickViewEdit;

function closeFsQuickViewModal() {
  const modal = document.getElementById('modal-fs-quickview');
  const ta = document.getElementById('fs-quickview-textarea');
  if (currentPreviewKind === 'editor' && ta && ta.value !== currentPreviewContentText) {
    if (!confirm('You have unsaved changes. Discard edits and close?')) return;
  }
  const iframeEl = document.getElementById('fs-quickview-iframe');
  const pdfFrame = document.getElementById('fs-quickview-pdf-frame');
  const videoEl = document.getElementById('fs-quickview-video');
  const audioHost = document.getElementById('fs-quickview-audio-player');
  if (iframeEl) iframeEl.src = 'about:blank';
  if (pdfFrame) pdfFrame.src = 'about:blank';
  if (videoEl) {
    try { videoEl.pause(); } catch (_) {}
    videoEl.removeAttribute('src');
    try { videoEl.load(); } catch (_) {}
  }
  if (audioHost && typeof window.unmountNexusAudioPlayer === 'function') {
    window.unmountNexusAudioPlayer(audioHost);
  }
  if (modal) modal.classList.add('hidden');
  currentPreviewPath = '';
  currentPreviewContentText = '';
  currentPreviewUrl = '';
  currentPreviewXlsxData = null;
  currentPreviewXlsxSheetIdx = 0;
  currentPreviewArchiveData = null;
  currentPreviewArchiveEntry = '';
  currentPreviewArchiveEntryState = null;
  currentPreviewMtime = null;
  currentPreviewTruncated = false;
  currentPreviewEditable = false;
  currentPreviewReturnKind = 'text';
  updateFsQuickViewEditButton();
}

function downloadCurrentPreviewFile() {
  if (currentPreviewPath) {
    downloadServerFile(currentPreviewPath);
  }
}

function copyCurrentPreviewContent() {
  if (!currentPreviewContentText) return;
  navigator.clipboard.writeText(currentPreviewContentText).then(() => {
    const lbl = document.getElementById('fs-quickview-copy-lbl');
    if (lbl) {
      const old = lbl.innerText;
      lbl.innerText = 'Copied!';
      setTimeout(() => { lbl.innerText = old; }, 1500);
    }
  });
}

// ==============================================================
// --- BL-CHAT-31 & BL-WAR-10: MULTI-FILE BATCH ATTACHMENTS & RICH MARKDOWN RENDERING ---
// ==============================================================
let activeChatAttachment = {
  direct: [],   // Array of up to 5 { filename, url, size, is_image, local_path }
  warroom: []
};

const MAX_UI_BATCH_FILES = 5;
const MAX_UI_FILE_SIZE = 100 * 1024 * 1024;
const MAX_UI_BATCH_TOTAL_SIZE = 250 * 1024 * 1024;

window.renderChatAttachmentRibbon = function(scope) {
  const prefix = scope === 'direct' ? 'chat' : 'warroom';
  const ribbon = document.getElementById(`${prefix}-attachment-ribbon`);
  if (!ribbon) return;

  const list = Array.isArray(activeChatAttachment[scope]) ? activeChatAttachment[scope] : [];
  if (list.length === 0) {
    ribbon.classList.add('hidden');
    ribbon.innerHTML = '';
    return;
  }

  ribbon.classList.remove('hidden');
  const totalKb = Math.max(1, Math.round(list.reduce((acc, f) => acc + (f.size || 0), 0) / 1024));
  const accentColor = scope === 'direct' ? 'emerald' : 'cyan';

  const chipsHtml = list.map((att, idx) => {
    const kb = Math.max(1, Math.round((att.size || 0) / 1024));
    const icon = att.is_image ? '🖼️' : '📄';
    const safeName = (att.filename || 'file').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `
      <div class="inline-flex items-center gap-1.5 bg-${accentColor}-950/85 border border-${accentColor}-700/80 rounded-lg px-2 py-0.5 text-[10.5px] text-${accentColor}-200 font-mono shadow-sm">
        <span>${icon}</span>
        <span class="max-w-[150px] truncate" title="${safeName} (${kb} KB)">${safeName}</span>
        <span class="text-[9px] text-${accentColor}-400/80">(${kb}KB)</span>
        <button type="button" onclick="removeChatAttachment('${scope}', ${idx})" class="text-rose-400 hover:text-rose-200 ml-0.5 font-bold cursor-pointer" title="Remove ${safeName}">✕</button>
      </div>
    `;
  }).join('');

  ribbon.innerHTML = `
    <span class="text-[10px] font-mono font-bold text-${accentColor}-400 shrink-0">📎 ${list.length}/${MAX_UI_BATCH_FILES} (${totalKb} KB):</span>
    ${chipsHtml}
    ${list.length > 1 ? `<button type="button" onclick="removeChatAttachment('${scope}')" class="text-[10px] font-mono text-slate-400 hover:text-rose-300 underline ml-1 cursor-pointer">Clear All</button>` : ''}
  `;
};

window.removeChatAttachment = function(scope, index = null) {
  if (!Array.isArray(activeChatAttachment[scope])) {
    activeChatAttachment[scope] = [];
  }
  if (index === null || index === undefined) {
    activeChatAttachment[scope] = [];
  } else {
    activeChatAttachment[scope].splice(index, 1);
  }
  renderChatAttachmentRibbon(scope);
};

async function uploadFilesForChatScope(fileList, scope) {
  if (!fileList || fileList.length === 0) return;
  if (!Array.isArray(activeChatAttachment[scope])) {
    activeChatAttachment[scope] = [];
  }

  const existing = activeChatAttachment[scope];
  const incoming = Array.from(fileList);

  if (existing.length + incoming.length > MAX_UI_BATCH_FILES) {
    alert(`Batch limit: You can attach at most ${MAX_UI_BATCH_FILES} files per message (currently ${existing.length} attached, selected ${incoming.length}).`);
    return;
  }

  let totalBytes = existing.reduce((sum, f) => sum + (f.size || 0), 0);
  for (const f of incoming) {
    if (f.size > MAX_UI_FILE_SIZE) {
      alert(`File "${f.name}" exceeds the 100 MB per-file limit.`);
      return;
    }
    totalBytes += f.size;
  }
  if (totalBytes > MAX_UI_BATCH_TOTAL_SIZE) {
    alert(`Total batch payload exceeds the 250 MB limit per message.`);
    return;
  }

  const formData = new FormData();
  incoming.forEach(f => formData.append('files', f));
  if (scope === 'warroom') {
    formData.append('room_id', activeWarRoomId || 'general');
  }

  const prefix = scope === 'direct' ? 'chat' : 'warroom';
  const ribbon = document.getElementById(`${prefix}-attachment-ribbon`);
  if (ribbon) {
    ribbon.classList.remove('hidden');
    ribbon.innerHTML = `<span class="text-[10.5px] font-mono text-cyan-300 animate-pulse">⏳ Uploading ${incoming.length} file(s)...</span>`;
  }

  try {
    const res = await fetch('/api/chat/upload', {
      method: 'POST',
      body: formData
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Upload failed');

    const uploadedBatch = Array.isArray(data.files) ? data.files : [data];
    activeChatAttachment[scope] = existing.concat(uploadedBatch).slice(0, MAX_UI_BATCH_FILES);
    renderChatAttachmentRibbon(scope);
  } catch (e) {
    alert('Upload failed: ' + e.message);
    renderChatAttachmentRibbon(scope);
  }
}

window.handleChatFileUpload = async function(event, scope) {
  const files = event.target.files;
  if (!files || files.length === 0) return;
  try {
    await uploadFilesForChatScope(files, scope);
  } finally {
    event.target.value = '';
  }
};

window.handleChatDragOver = function(event, scope) {
  event.preventDefault();
  event.stopPropagation();
  const zone = document.getElementById(scope === 'direct' ? 'chat-drop-zone' : 'warroom-drop-zone');
  if (zone) zone.classList.add('ring-1', 'ring-cyan-500/80', 'bg-slate-900/60');
};

window.handleChatDragLeave = function(event, scope) {
  event.preventDefault();
  event.stopPropagation();
  const zone = document.getElementById(scope === 'direct' ? 'chat-drop-zone' : 'warroom-drop-zone');
  if (zone) zone.classList.remove('ring-1', 'ring-cyan-500/80', 'bg-slate-900/60');
};

window.handleChatFileDrop = async function(event, scope) {
  event.preventDefault();
  event.stopPropagation();
  const zone = document.getElementById(scope === 'direct' ? 'chat-drop-zone' : 'warroom-drop-zone');
  if (zone) zone.classList.remove('ring-1', 'ring-cyan-500/80', 'bg-slate-900/60');
  const dt = event.dataTransfer;
  if (dt && dt.files && dt.files.length > 0) {
    await uploadFilesForChatScope(dt.files, scope);
  }
};

function formatBatchAttachmentsMarkdown(attList) {
  if (!Array.isArray(attList) || attList.length === 0) return '';
  if (attList.length === 1) {
    const att = attList[0];
    return att.is_image
      ? `\n\n![${att.filename}](${att.url})\n📎 **Image File**: [${att.filename}](${att.url}) (Local: \`${att.local_path}\`)`
      : `\n\n📎 **Attachment**: [${att.filename}](${att.url}) (Local: \`${att.local_path}\`)`;
  }
  const lines = attList.map((att, idx) => {
    const kb = Math.max(1, Math.round((att.size || 0) / 1024));
    if (att.is_image) {
      return `${idx + 1}. 🖼️ **[${att.filename}](${att.url})** (${kb} KB) — Local: \`${att.local_path}\`\n   ![${att.filename}](${att.url})`;
    }
    return `${idx + 1}. 📄 **[${att.filename}](${att.url})** (${kb} KB) — Local: \`${att.local_path}\``;
  });
  return `\n\n📎 **Attached Files (${attList.length})**:\n` + lines.join('\n');
}
