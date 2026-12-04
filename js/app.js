// ============================================================================
// app.js — LedgerUI UI Controller, Filters, Overlays, Shared Queue & PWA
// ============================================================================
(() => {
  const ACTOR_IDENTITY_KEY = 'ledgerui_actor_identity_v1';
  const THEME_KEY = 'ledgerui_theme_v1';
  const FONT_SCALE_KEY = 'ledgerui_font_scale_v1';
  const AUTO_REFRESH_KEY = 'ledgerui_auto_refresh_v1';
  const CHARTS_OPEN_KEY = 'ledgerui_charts_open_v1';
  const TABLE_PAGE_SIZE = 250;

  let rootDirHandle = null;
  let cachedRootHandle = null;
  let activeManifest = null;
  let lastSyncResult = null;
  let activeConnectionMode = 'team-root';
  let allRecords = [];
  let overlaysMap = new Map();
  let queueItems = [];
  let activeCategoryFilter = '__ALL__';
  let activeKpiFilter = '__ALL__'; // '__ALL__' | 'open' | 'waiting' | 'overdue' | 'completed' | 'flagged'
  let activeDayFilter = '__TODAY__'; // '__TODAY__' | '__ALL__' | 'YYYY-MM-DD'
  let activeWorkspaceTab = 'ledger'; // 'ledger' | 'analytics' | 'queue'
  let analyticsTrendLimit = 14; // 14 | 30 | 0 (all)
  let analyticsAgentSort = 'open'; // 'open' | 'total' | 'overdue' | 'completion' | 'name'
  let analyticsPanelOpen = localStorage.getItem(CHARTS_OPEN_KEY) !== 'false';
  let ledgerVisibleLimit = TABLE_PAGE_SIZE;
  let sortState = { field: 'lastSeenDate', dir: 'desc' };
  let activeDetailTrackingUuid = null;
  let activeDetailCompositeId = null;
  let activeDetailRawStatus = 'Pending';
  let draftOverlayTags = [];
  let draftActorLedgerNotes = [];
  let autoRefreshTimer = null;
  let syncInFlight = false;
  let pendingSyncRequest = null;

  function loadActorIdentity() {
    try {
      const raw = localStorage.getItem(ACTOR_IDENTITY_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.actorUuid) return parsed;
      }
    } catch (_) { /* ignore */ }
    const fresh = { actorUuid: window.LedgerSync.generateUuid(), actorName: '' };
    localStorage.setItem(ACTOR_IDENTITY_KEY, JSON.stringify(fresh));
    return fresh;
  }

  let actorIdentity = loadActorIdentity();

  function saveActorIdentity(updates) {
    actorIdentity = {
      actorUuid: updates.actorUuid || actorIdentity.actorUuid || window.LedgerSync.generateUuid(),
      actorName: String(updates.actorName !== undefined ? updates.actorName : actorIdentity.actorName || '').trim()
    };
    localStorage.setItem(ACTOR_IDENTITY_KEY, JSON.stringify(actorIdentity));
    const lbl = document.getElementById('menuActorIdentityLabel');
    if (lbl) {
      lbl.textContent = actorIdentity.actorName
        ? `${actorIdentity.actorName} (${actorIdentity.actorUuid.slice(0, 8)}...)`
        : `Set Actor Name & UUID (${actorIdentity.actorUuid.slice(0, 8)}...)`;
    }
  }

  function escapeHtml(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(msg, variant = 'info') {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    const div = document.createElement('div');
    div.className = `toast ${variant}`;
    div.textContent = msg;
    container.appendChild(div);
    setTimeout(() => div.remove(), 4200);
  }

  function setSyncStatus(text, tone = '') {
    const pill = document.getElementById('statusPill');
    if (!pill) return;
    pill.textContent = text;
    pill.className = `status-pill ${tone}`.trim();
  }

  // --- Theme & Font Scale ---
  const sysLightQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  let themePref = localStorage.getItem(THEME_KEY) || 'auto';

  function applyTheme() {
    const eff = themePref === 'auto' ? (sysLightQuery && sysLightQuery.matches ? 'light' : 'dark') : themePref;
    document.documentElement.setAttribute('data-theme', eff);
    const hint = document.getElementById('menuThemeHint');
    if (hint) hint.textContent = themePref === 'auto' ? `Auto (${eff})` : themePref;
    document.querySelectorAll('#menuThemeGroup .theme-seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.themeChoice === themePref);
    });
  }

  function applyFontScale(pct) {
    const clamped = Math.max(85, Math.min(125, Math.round(pct / 5) * 5));
    localStorage.setItem(FONT_SCALE_KEY, String(clamped));
    document.documentElement.style.setProperty('--font-scale', String(clamped / 100));
    const slider = document.getElementById('fontSizeSlider');
    const valEl = document.getElementById('fontSizeValue');
    if (slider) slider.value = String(clamped);
    if (valEl) valEl.textContent = `${clamped}%`;
  }

  applyTheme();
  applyFontScale(parseInt(localStorage.getItem(FONT_SCALE_KEY) || '100', 10));
  if (sysLightQuery && typeof sysLightQuery.addEventListener === 'function') {
    sysLightQuery.addEventListener('change', () => {
      if (themePref === 'auto') applyTheme();
    });
  }

  // --- Popover Menus ---
  const exportMenuWrap = document.getElementById('exportMenuWrap');
  const exportMenuDropdown = document.getElementById('exportMenuDropdown');
  const setupMenuWrap = document.getElementById('setupMenuWrap');
  const setupMenuDropdown = document.getElementById('setupMenuDropdown');

  function closeMenus() {
    if (exportMenuDropdown) exportMenuDropdown.classList.remove('open');
    if (setupMenuDropdown) setupMenuDropdown.classList.remove('open');
  }

  document.getElementById('btnExportMenu')?.addEventListener('click', (e) => {
    e.stopPropagation();
    setupMenuDropdown?.classList.remove('open');
    exportMenuDropdown?.classList.toggle('open');
  });
  document.getElementById('btnSetupMenu')?.addEventListener('click', (e) => {
    e.stopPropagation();
    exportMenuDropdown?.classList.remove('open');
    setupMenuDropdown?.classList.toggle('open');
  });
  document.addEventListener('click', (e) => {
    if (!exportMenuWrap?.contains(e.target) && !setupMenuWrap?.contains(e.target)) {
      closeMenus();
    }
  });

  document.getElementById('menuThemeGroup')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.theme-seg-btn');
    if (!btn) return;
    themePref = btn.dataset.themeChoice || 'auto';
    localStorage.setItem(THEME_KEY, themePref);
    applyTheme();
  });
  document.getElementById('fontSizeSlider')?.addEventListener('input', (e) => applyFontScale(Number(e.target.value)));
  document.getElementById('btnFontDecrease')?.addEventListener('click', () => {
    applyFontScale((parseInt(localStorage.getItem(FONT_SCALE_KEY) || '100', 10)) - 5);
  });
  document.getElementById('btnFontIncrease')?.addEventListener('click', () => {
    applyFontScale((parseInt(localStorage.getItem(FONT_SCALE_KEY) || '100', 10)) + 5);
  });

  // --- Data Refresh from IndexedDB ---
  function isCompletedStatus(st) {
    if (window.LedgerXlsxParser && typeof window.LedgerXlsxParser.isCompletedStatus === 'function') {
      return window.LedgerXlsxParser.isCompletedStatus(st);
    }
    return /^(complete|completed|closed|done|resolved)$/i.test(String(st || '').trim());
  }

  function parseRecordDateMs(dateStr) {
    if (window.LedgerXlsxParser && typeof window.LedgerXlsxParser.parseRecordDateMs === 'function') {
      return window.LedgerXlsxParser.parseRecordDateMs(dateStr);
    }
    const raw = String(dateStr || '').trim();
    if (!raw) return 0;
    let m = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
    if (m) {
      let y = parseInt(m[3], 10);
      if (m[3].length === 2) y += y >= 70 ? 1900 : 2000;
      return Date.UTC(y, parseInt(m[1], 10) - 1, parseInt(m[2], 10));
    }
    m = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (m) return Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
    const parsed = Date.parse(raw);
    return isNaN(parsed) ? 0 : parsed;
  }

  function compareRecordRecency(a, b) {
    const dA = parseRecordDateMs(a.lastSeenDate || a.latestSheetName);
    const dB = parseRecordDateMs(b.lastSeenDate || b.latestSheetName);
    if (dA !== dB) return dA - dB;
    const compA = isCompletedStatus(a.status) ? 1 : 0;
    const compB = isCompletedStatus(b.status) ? 1 : 0;
    if (compA !== compB) return compA - compB;
    const expA = Date.parse(a.exportedAt || '') || 0;
    const expB = Date.parse(b.exportedAt || '') || 0;
    if (expA !== expB) return expA - expB;
    return Number(a.carryCount || 0) - Number(b.carryCount || 0);
  }

  function normalizeAgentKeyForDedup(name) {
    return String(name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'unnamed-agent';
  }

  function deduplicateRecordsByUuid(records, claimedAgentByUuid = new Map()) {
    const byTid = new Map();
    for (const rec of (Array.isArray(records) ? records : [])) {
      if (!rec) continue;
      const key = String(rec.trackingUuid || '').trim().toLowerCase() || rec.compositeId;
      if (!key) continue;
      if (!byTid.has(key)) {
        byTid.set(key, [rec]);
      } else {
        byTid.get(key).push(rec);
      }
    }

    const byFinalGroup = new Map();
    for (const [tid, group] of byTid.entries()) {
      const claimInfo = claimedAgentByUuid instanceof Map ? claimedAgentByUuid.get(tid) : null;
      const distinctAgents = new Set(group.map((r) => normalizeAgentKeyForDedup(r.agentName)));
      if (!claimInfo && distinctAgents.size > 1) {
        // Keep unclaimed rows belonging to different agents separate so copied test/template UUIDs never erase another agent's workbook rows
        for (const r of group) {
          const agKey = `${tid}::${normalizeAgentKeyForDedup(r.agentName)}`;
          if (!byFinalGroup.has(agKey)) byFinalGroup.set(agKey, [r]);
          else byFinalGroup.get(agKey).push(r);
        }
      } else {
        byFinalGroup.set(tid, group);
      }
    }

    const deduped = [];
    for (const group of byFinalGroup.values()) {
      if (group.length === 1) {
        const single = group[0];
        const wbName = single.workbookFileName || '';
        const patchedTl = Array.isArray(single.timeline)
          ? single.timeline.map((t) => (t && !t.workbookFileName && wbName ? { ...t, workbookFileName: wbName } : t))
          : single.timeline;
        deduped.push({
          ...single,
          timeline: patchedTl,
          isOverdue: isCompletedStatus(single.status) ? false : Boolean(single.isOverdue)
        });
        continue;
      }

      const groupTid = String(group[0].trackingUuid || '').trim().toLowerCase();
      const claimInfo = claimedAgentByUuid instanceof Map ? claimedAgentByUuid.get(groupTid) : null;
      const matchesClaimant = (rec) => {
        if (!claimInfo) return 0;
        const rUuid = String(rec.agentUuid || '').trim().toLowerCase();
        const rSlug = normalizeAgentKeyForDedup(rec.agentName);
        if ((claimInfo.agentUuid && rUuid && rUuid === claimInfo.agentUuid) || (claimInfo.agentSlug && rSlug === claimInfo.agentSlug)) {
          return 1;
        }
        return 0;
      };

      const sorted = [...group].sort((a, b) => {
        const dA = parseRecordDateMs(a.lastSeenDate || a.latestSheetName);
        const dB = parseRecordDateMs(b.lastSeenDate || b.latestSheetName);
        if (dA !== dB) return dA - dB;
        const compA = isCompletedStatus(a.status) ? 1 : 0;
        const compB = isCompletedStatus(b.status) ? 1 : 0;
        if (compA !== compB) return compA - compB;
        const clA = matchesClaimant(a);
        const clB = matchesClaimant(b);
        if (clA !== clB) return clA - clB;
        return compareRecordRecency(a, b);
      });
      const winner = sorted[sorted.length - 1];

      // Earliest firstSeenDate across all appearances of this UUID
      let earliestFirstSeen = winner.firstSeenDate || '';
      let earliestFirstMs = parseRecordDateMs(earliestFirstSeen) || Number.MAX_SAFE_INTEGER;
      const timelineMap = new Map();
      const distinctDates = new Set();

      for (const item of sorted) {
        const fMs = parseRecordDateMs(item.firstSeenDate);
        if (fMs > 0 && fMs < earliestFirstMs) {
          earliestFirstMs = fMs;
          earliestFirstSeen = item.firstSeenDate;
        }
        for (const t of (Array.isArray(item.timeline) ? item.timeline : [])) {
          const tKey = `${t.date || t.sheetName || ''}::${t.sheetName || ''}::${t.rowNumber || ''}`;
          const prevTl = timelineMap.get(tKey);
          timelineMap.set(tKey, {
            ...t,
            workbookFileName: t.workbookFileName || (prevTl && prevTl.workbookFileName) || item.workbookFileName || winner.workbookFileName || ''
          });
          if (t.date || t.sheetName) distinctDates.add(t.date || t.sheetName);
        }
      }

      const mergedTimeline = Array.from(timelineMap.values()).sort(
        (a, b) => parseRecordDateMs(a.date || a.sheetName) - parseRecordDateMs(b.date || b.sheetName)
      );
      const maxCarry = Math.max(
        Number(winner.carryCount || 1),
        distinctDates.size || 0
      );

      deduped.push({
        ...winner,
        firstSeenDate: earliestFirstSeen || winner.firstSeenDate || '',
        carryCount: maxCarry,
        timeline: mergedTimeline.length > 0 ? mergedTimeline : (winner.timeline || []),
        isOverdue: isCompletedStatus(winner.status) ? false : Boolean(winner.isOverdue)
      });
    }
    return deduped;
  }

  function getTodayDateKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function toDateKeyYyyyMmDd(dateStr) {
    if (window.LedgerXlsxParser && typeof window.LedgerXlsxParser.toDateKeyYyyyMmDd === 'function') {
      return window.LedgerXlsxParser.toDateKeyYyyyMmDd(dateStr);
    }
    const raw = String(dateStr || '').trim();
    if (!raw) return '';
    let m = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
    if (m) {
      let y = parseInt(m[3], 10);
      if (m[3].length === 2) y += y >= 70 ? 1900 : 2000;
      const mo = parseInt(m[1], 10);
      const da = parseInt(m[2], 10);
      if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
        return `${y}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
      }
      return '';
    }
    m = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (m) {
      return `${m[1]}-${String(parseInt(m[2], 10)).padStart(2, '0')}-${String(parseInt(m[3], 10)).padStart(2, '0')}`;
    }
    const ms = Date.parse(raw);
    if (!Number.isFinite(ms)) return '';
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function formatDateKeyMmDdYyyy(yyyyMmDd) {
    if (window.LedgerXlsxParser && typeof window.LedgerXlsxParser.formatDateKeyMmDdYyyy === 'function') {
      return window.LedgerXlsxParser.formatDateKeyMmDdYyyy(yyyyMmDd);
    }
    const m = String(yyyyMmDd || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? `${m[2]}-${m[3]}-${m[1]}` : String(yyyyMmDd || '');
  }

  function resolveTargetDayKey() {
    if (activeDayFilter === '__ALL__') return '';
    if (activeDayFilter === '__TODAY__') return getTodayDateKey();
    return activeDayFilter;
  }

  function getRecordDayMeta(rec) {
    if (!rec) return { byDay: new Map(), daySet: new Set(), activeKeys: [], extraPriorCarries: 0, earliestTimelineStatus: '' };
    if (rec._dayMeta) return rec._dayMeta;

    const byDay = new Map();
    const daySet = new Set();
    let earliestTimelineStatus = '';

    if (Array.isArray(rec.timeline)) {
      for (const t of rec.timeline) {
        if (!t) continue;
        const tStatus = String(t.status || '').trim();
        if (!earliestTimelineStatus && tStatus) earliestTimelineStatus = tStatus;
        const k = toDateKeyYyyyMmDd(t.date || t.sheetName);
        if (!k) continue;
        daySet.add(k);
        const prev = byDay.get(k);
        if (!prev || tStatus || !String(prev.status || '').trim()) {
          byDay.set(k, t);
        }
      }
    }

    const kFirst = toDateKeyYyyyMmDd(rec.firstSeenDate);
    if (kFirst) daySet.add(kFirst);
    const kLast = toDateKeyYyyyMmDd(rec.lastSeenDate || rec.latestSheetName);
    if (kLast) daySet.add(kLast);

    const activeKeys = Array.from(daySet).sort();
    const extraPriorCarries = Math.max(0, Number(rec.carryCount || 1) - activeKeys.length);
    const meta = { byDay, daySet, activeKeys, extraPriorCarries, earliestTimelineStatus };
    try {
      Object.defineProperty(rec, '_dayMeta', { value: meta, enumerable: false, configurable: true });
    } catch (_) { /* ignore if frozen */ }
    return meta;
  }

  function getRecordActiveDayKeys(rec) {
    return getRecordDayMeta(rec).activeKeys;
  }

  function recordMatchesDayKey(rec, dayKey) {
    if (!dayKey) return true;
    if (!rec) return false;
    return getRecordDayMeta(rec).daySet.has(dayKey);
  }

  function projectRecordAsOfDay(rec, dayKey) {
    if (!rec) return null;
    if (!dayKey) return rec;
    const meta = getRecordDayMeta(rec);
    if (!meta.daySet.has(dayKey)) return null;

    const latestKey = meta.activeKeys[meta.activeKeys.length - 1] || '';
    const dayIdx = meta.activeKeys.indexOf(dayKey);
    const tl = meta.byDay.get(dayKey) || null;
    const asOfCarryCount = dayKey === latestKey
      ? Math.max(Number(rec.carryCount || 1), meta.extraPriorCarries + dayIdx + 1)
      : (meta.extraPriorCarries + dayIdx + 1);
    const asOfWorkbook = (tl && tl.workbookFileName) || rec.workbookFileName || '';

    let asOfStatus = '';
    let asOfIsOverdue = false;

    if (dayKey === latestKey) {
      if (rec._hasStatusOverride && rec.status) {
        asOfStatus = String(rec.status).trim();
        asOfIsOverdue = !isCompletedStatus(asOfStatus) && Boolean(rec.isOverdue);
      } else {
        asOfStatus = String(rec.status || (tl && tl.status) || 'Pending').trim() || 'Pending';
        asOfIsOverdue = !isCompletedStatus(asOfStatus) &&
          (Boolean(rec.isOverdue) || Boolean(tl && tl.isOverdue) || /overdue/i.test(asOfStatus));
      }
    } else {
      let rawDayStatus = tl && tl.status ? String(tl.status).trim() : '';
      if (!rawDayStatus) {
        rawDayStatus = (meta.earliestTimelineStatus && !isCompletedStatus(meta.earliestTimelineStatus) && !/overdue/i.test(meta.earliestTimelineStatus))
          ? meta.earliestTimelineStatus
          : 'Pending';
      }
      asOfStatus = rawDayStatus || 'Pending';
      const doneOnDay = isCompletedStatus(asOfStatus);
      const waitingOrHoldOrEsc = /waiting|on hold|escalat/i.test(asOfStatus);
      const trackerUsesCarryOverdue = Boolean(rec.isOverdue) ||
        /overdue/i.test(rec.status || '') ||
        (rec.sourceType === 'json' && isCompletedStatus(rec.status));

      if (!doneOnDay && (/overdue/i.test(asOfStatus) || Boolean(tl && tl.isOverdue))) {
        asOfIsOverdue = true;
      } else if (!doneOnDay && !waitingOrHoldOrEsc && asOfCarryCount >= 5 && trackerUsesCarryOverdue) {
        asOfIsOverdue = true;
        asOfStatus = 'Overdue';
      } else {
        asOfIsOverdue = false;
      }
    }

    return {
      ...rec,
      status: asOfStatus,
      isOverdue: asOfIsOverdue,
      carryCount: asOfCarryCount,
      workbookFileName: asOfWorkbook,
      lastSeenDate: dayKey < latestKey ? formatDateKeyMmDdYyyy(dayKey) : (rec.lastSeenDate || formatDateKeyMmDdYyyy(dayKey))
    };
  }

  function getDayScopedRecords() {
    const dayKey = resolveTargetDayKey();
    if (!dayKey) return allRecords;
    const out = [];
    for (const r of allRecords) {
      const proj = projectRecordAsOfDay(r, dayKey);
      if (proj) out.push(proj);
    }
    return out;
  }

  function canonicalizeCachedRecordAgents(records) {
    const list = Array.isArray(records) ? records : [];
    const sameIdentity =
      window.LedgerXlsxParser && typeof window.LedgerXlsxParser.areSameAgentIdentity === 'function'
        ? window.LedgerXlsxParser.areSameAgentIdentity
        : null;

    const authByUuid = new Map();
    const authBySlug = new Map();
    for (const r of list) {
      if (!r || (r.sourceType !== 'json' && !r.hasConfigAgent)) continue;
      const u = String(r.agentUuid || '').trim().toLowerCase();
      const slug = normalizeAgentKeyForDedup(r.agentName);
      if (u && !authByUuid.has(u)) {
        authByUuid.set(u, { agentName: r.agentName, agentUuid: u });
      }
      if (slug && slug !== 'unnamed-agent' && !authBySlug.has(slug)) {
        authBySlug.set(slug, { agentName: r.agentName, agentUuid: u || r.agentUuid || '' });
      }
    }
    if (authByUuid.size === 0 && authBySlug.size === 0) return list;
    const authList = Array.from(authBySlug.values());
    return list.map((r) => {
      if (!r || r.sourceType === 'json' || r.hasConfigAgent) return r;
      const u = String(r.agentUuid || '').trim().toLowerCase();
      const slug = normalizeAgentKeyForDedup(r.agentName);
      let match = (u && authByUuid.get(u)) || null;
      if (!match && !authBySlug.has(slug) && sameIdentity) {
        match = authList.find((a) => sameIdentity(a.agentName, r.agentName)) || null;
      }
      if (!match) return r;
      return { ...r, agentName: match.agentName, agentUuid: match.agentUuid || r.agentUuid };
    });
  }

  function applyOverlaysToRecord(rec, ovMap) {
    if (!rec) return rec;
    const ov = ovMap instanceof Map ? ovMap.get(String(rec.trackingUuid || '').trim().toLowerCase()) : null;
    const rawStatus = String(rec.status || 'Pending').trim() || 'Pending';
    const rawIsOverdue = !isCompletedStatus(rawStatus) && (Boolean(rec.isOverdue) || /overdue/i.test(rawStatus));

    let eff = null;
    if (window.LedgerSync && typeof window.LedgerSync.resolveEffectiveOverlayState === 'function') {
      eff = window.LedgerSync.resolveEffectiveOverlayState(rec, ov);
    } else {
      const hasOvStatus = Boolean(ov && ov.statusOverride);
      const st = hasOvStatus ? ov.statusOverride : rawStatus;
      eff = {
        effectiveStatus: st,
        effectiveIsOverdue: !isCompletedStatus(st) && (/overdue/i.test(st) || (!hasOvStatus && rawIsOverdue)),
        effectiveFlagged: Boolean((ov && ov.flagged) || rec.flagged),
        hasStatusOverride: hasOvStatus
      };
    }

    return {
      ...rec,
      _rawStatus: rawStatus,
      _rawIsOverdue: rawIsOverdue,
      _hasStatusOverride: eff.hasStatusOverride,
      status: eff.effectiveStatus,
      isOverdue: eff.effectiveIsOverdue,
      flagged: eff.effectiveFlagged
    };
  }

  async function reloadFromIndexedDB() {
    const [recs, ovs, qItems] = await Promise.all([
      window.LedgerDB.getAllRecords(),
      window.LedgerDB.getAllOverlays(),
      window.LedgerDB.getAllQueueItems()
    ]);
    const claimedAgentByUuid = new Map();
    (qItems || []).forEach((qi) => {
      if (qi && qi.trackingUuid && qi.winningClaim && qi.winningClaim.claimState === 'claimed') {
        claimedAgentByUuid.set(String(qi.trackingUuid).trim().toLowerCase(), {
          agentUuid: String(qi.winningClaim.agentUuid || '').trim().toLowerCase(),
          agentSlug: normalizeAgentKeyForDedup(qi.winningClaim.agentName || '')
        });
      }
    });
    overlaysMap = new Map(ovs.map((o) => [o.trackingUuid, o]));
    allRecords = deduplicateRecordsByUuid(canonicalizeCachedRecordAgents(recs), claimedAgentByUuid)
      .map((r) => applyOverlaysToRecord(r, overlaysMap));
    queueItems = qItems;
    const hasRecords = allRecords.length > 0;
    const exportMenuBtn = document.getElementById('btnExportMenu');
    if (exportMenuBtn && hasRecords) exportMenuBtn.disabled = false;
    const pdfBtn = document.getElementById('btnExportAnalyticsPdf');
    if (pdfBtn) pdfBtn.disabled = !hasRecords;
    populateFilterOptions();
    renderAll();
  }

  function populateFilterOptions() {
    const dayCounts = new Map();
    const workbookValues = [];
    const statusValues = [];

    allRecords.forEach((r) => {
      getRecordActiveDayKeys(r).forEach((k) => dayCounts.set(k, (dayCounts.get(k) || 0) + 1));
      if (r.workbookFileName) workbookValues.push(r.workbookFileName);
      if (r.status) statusValues.push(r.status);
      if (Array.isArray(r.timeline)) {
        r.timeline.forEach((t) => {
          if (t && t.workbookFileName) workbookValues.push(t.workbookFileName);
          if (t && t.status) statusValues.push(t.status);
        });
      }
    });

    const todayKey = getTodayDateKey();
    const todayCnt = dayCounts.get(todayKey) || 0;
    const sortedDays = Array.from(dayCounts.entries())
      .filter(([k]) => k !== todayKey)
      .sort((a, b) => b[0].localeCompare(a[0]));
    const dayOptsHtml = [
      `<option value="__TODAY__">📅 Today (${formatDateKeyMmDdYyyy(todayKey)}) — ${todayCnt}</option>`,
      `<option value="__ALL__">All Days (Full History) — ${allRecords.length}</option>`,
      ...sortedDays.map(([k, cnt]) => `<option value="${escapeHtml(k)}">${escapeHtml(formatDateKeyMmDdYyyy(k))} (${cnt})</option>`)
    ].join('');
    const validDayValues = new Set(['__TODAY__', '__ALL__', ...sortedDays.map(([k]) => k)]);
    if (!validDayValues.has(activeDayFilter)) activeDayFilter = '__TODAY__';

    ['filterDaySelect', 'analyticsDaySelect'].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.innerHTML = dayOptsHtml;
      el.value = activeDayFilter;
      el.classList.toggle('day-filter-active', activeDayFilter !== '__ALL__');
    });

    const setOpts = (ids, values, allLabel) => {
      const sorted = Array.from(new Set(values.filter(Boolean))).sort((a, b) => a.localeCompare(b));
      const optsHtml = `<option value="__ALL__">${allLabel}</option>` +
        sorted.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('');
      const primaryId = Array.isArray(ids) ? ids[0] : ids;
      const primaryEl = document.getElementById(primaryId);
      const prev = primaryEl ? primaryEl.value : '__ALL__';
      const nextVal = sorted.includes(prev) ? prev : '__ALL__';
      (Array.isArray(ids) ? ids : [ids]).forEach((id) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.innerHTML = optsHtml;
        el.value = nextVal;
      });
    };
    setOpts(['filterAgentSelect', 'analyticsAgentSelect'], allRecords.map((r) => r.agentName), 'All Agents');
    setOpts(['filterWorkbookSelect', 'analyticsWorkbookSelect'], workbookValues, 'All Workbooks');
    setOpts(['filterStatusSelect', 'analyticsStatusSelect'], statusValues, 'All Statuses');

    const catValues = Array.from(new Set(allRecords.map((r) => r.actionCategory || 'Uncategorized'))).sort((a, b) => a.localeCompare(b));
    if (activeCategoryFilter !== '__ALL__' && !catValues.includes(activeCategoryFilter)) {
      activeCategoryFilter = '__ALL__';
    }
    const analyticsCatSel = document.getElementById('analyticsCategorySelect');
    if (analyticsCatSel) {
      analyticsCatSel.innerHTML = '<option value="__ALL__">All Categories</option>' +
        catValues.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
      analyticsCatSel.value = activeCategoryFilter;
    }

    const allTags = [];
    overlaysMap.forEach((ov) => (ov.tags || []).forEach((t) => allTags.push(t)));
    setOpts('filterTagSelect', allTags, 'All Tags');
    const knownList = document.getElementById('knownTagsList');
    if (knownList) {
      knownList.innerHTML = Array.from(new Set(allTags))
        .sort()
        .map((t) => `<option value="${escapeHtml(t)}">`)
        .join('');
    }
  }

  function syncFilterControlsToDom() {
    const syncPair = (primaryId, mirrorId) => {
      const p = document.getElementById(primaryId);
      const m = document.getElementById(mirrorId);
      if (p && m && m.value !== p.value) m.value = p.value;
    };
    ['filterDaySelect', 'analyticsDaySelect'].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.value = activeDayFilter;
      el.classList.toggle('day-filter-active', activeDayFilter !== '__ALL__');
    });
    syncPair('filterAgentSelect', 'analyticsAgentSelect');
    syncPair('filterWorkbookSelect', 'analyticsWorkbookSelect');
    syncPair('filterStatusSelect', 'analyticsStatusSelect');
    const catSel = document.getElementById('analyticsCategorySelect');
    if (catSel && catSel.value !== activeCategoryFilter) {
      catSel.value = activeCategoryFilter;
    }
  }

  function hasAnyActiveFilter() {
    return (
      activeDayFilter !== '__ALL__' ||
      activeKpiFilter !== '__ALL__' ||
      activeCategoryFilter !== '__ALL__' ||
      (document.getElementById('filterAgentSelect')?.value || '__ALL__') !== '__ALL__' ||
      (document.getElementById('filterWorkbookSelect')?.value || '__ALL__') !== '__ALL__' ||
      (document.getElementById('filterStatusSelect')?.value || '__ALL__') !== '__ALL__' ||
      (document.getElementById('filterTagSelect')?.value || '__ALL__') !== '__ALL__' ||
      Boolean(document.getElementById('chkFlaggedOnly')?.checked) ||
      Boolean(document.getElementById('chkHideCompleted')?.checked) ||
      (document.getElementById('ledgerSearchInput')?.value || '').trim() !== ''
    );
  }

  function resetAllFilters() {
    activeDayFilter = '__ALL__';
    activeKpiFilter = '__ALL__';
    activeCategoryFilter = '__ALL__';
    ['filterAgentSelect', 'filterWorkbookSelect', 'filterStatusSelect', 'filterTagSelect']
      .forEach((id) => { const el = document.getElementById(id); if (el) el.value = '__ALL__'; });
    const chkFlag = document.getElementById('chkFlaggedOnly');
    if (chkFlag) chkFlag.checked = false;
    const chkHide = document.getElementById('chkHideCompleted');
    if (chkHide) chkHide.checked = false;
    const searchEl = document.getElementById('ledgerSearchInput');
    if (searchEl) searchEl.value = '';
    ledgerVisibleLimit = TABLE_PAGE_SIZE;
    syncFilterControlsToDom();
    renderAll();
  }

  function getFilteredRecords() {
    const ag = document.getElementById('filterAgentSelect')?.value || '__ALL__';
    const wb = document.getElementById('filterWorkbookSelect')?.value || '__ALL__';
    const st = document.getElementById('filterStatusSelect')?.value || '__ALL__';
    const tg = document.getElementById('filterTagSelect')?.value || '__ALL__';
    const flaggedOnly = Boolean(document.getElementById('chkFlaggedOnly')?.checked);
    const hideCompleted = Boolean(document.getElementById('chkHideCompleted')?.checked);
    const q = (document.getElementById('ledgerSearchInput')?.value || '').trim().toLowerCase();

    const dayRecords = getDayScopedRecords();
    const filtered = dayRecords.filter((r) => {
      const done = isCompletedStatus(r.status);
      const isWaiting = /waiting|on hold/i.test(r.status || '') && !done;
      const isOverdueRec = (Boolean(r.isOverdue) || /overdue/i.test(r.status || '')) && !done;
      const ov = overlaysMap.get(r.trackingUuid) || {};
      const isFlagged = Boolean(r.flagged);

      if (activeKpiFilter === 'open' && done) return false;
      if (activeKpiFilter === 'waiting' && !isWaiting) return false;
      if (activeKpiFilter === 'overdue' && !isOverdueRec) return false;
      if (activeKpiFilter === 'completed' && !done) return false;
      if (activeKpiFilter === 'flagged' && !isFlagged) return false;

      if (activeCategoryFilter !== '__ALL__' && (r.actionCategory || 'Uncategorized') !== activeCategoryFilter) return false;
      if (ag !== '__ALL__' && r.agentName !== ag) return false;
      if (wb !== '__ALL__' && r.workbookFileName !== wb) return false;
      if (st !== '__ALL__' && r.status !== st) return false;
      if (hideCompleted && done && activeKpiFilter !== 'completed') return false;

      if (flaggedOnly && !isFlagged) return false;
      if (tg !== '__ALL__' && !(ov.tags || []).includes(tg)) return false;

      if (q) {
        const hay = [
          r.subject, r.ticketNumber, r.brokerName, r.masterNumber, r.bidderNumber,
          r.requestedAction, r.actionCategory, r.yardNumber, r.lotNumbers, r.notes,
          r.status, r.agentName, r.workbookFileName, r.trackingUuid,
          (ov.tags || []).join(' '), ov.ledgerNote || ''
        ].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const dirMult = sortState.dir === 'asc' ? 1 : -1;
    filtered.sort((a, b) => {
      if (sortState.field === 'lastSeenDate') {
        const da = parseRecordDateMs(a.lastSeenDate || a.latestSheetName);
        const db = parseRecordDateMs(b.lastSeenDate || b.latestSheetName);
        if (da !== db) return (da - db) * dirMult;
      }
      const va = String(a[sortState.field] || '').toLowerCase();
      const vb = String(b[sortState.field] || '').toLowerCase();
      return va.localeCompare(vb) * dirMult;
    });
    return filtered;
  }

  function applyKpiFilterChoice(kpiKey) {
    const chkFlag = document.getElementById('chkFlaggedOnly');
    const chkHideDone = document.getElementById('chkHideCompleted');

    if (kpiKey === 'agents') {
      analyticsPanelOpen = true;
      localStorage.setItem(CHARTS_OPEN_KEY, 'true');
      renderAnalyticsCharts();
    updateAnalyticsCountPill();
      const agentSel = document.getElementById('filterAgentSelect');
      if (agentSel) agentSel.focus();
      return;
    }

    if (kpiKey === '__ALL__') {
      activeKpiFilter = '__ALL__';
      if (chkFlag) chkFlag.checked = false;
      if (chkHideDone) chkHideDone.checked = false;
    } else if (activeKpiFilter === kpiKey) {
      activeKpiFilter = '__ALL__';
      if (kpiKey === 'flagged' && chkFlag) chkFlag.checked = false;
    } else {
      activeKpiFilter = kpiKey;
      if (kpiKey === 'flagged' && chkFlag) chkFlag.checked = true;
      else if (chkFlag && kpiKey !== 'flagged') chkFlag.checked = false;
      if (kpiKey === 'completed' && chkHideDone) chkHideDone.checked = false;
    }
    ledgerVisibleLimit = TABLE_PAGE_SIZE;
    renderKpisAndCategories();
    renderLedgerTable();
    if (activeWorkspaceTab === 'analytics') renderFullAnalyticsPage();
  }

  function renderAnalyticsCharts() {
    const panel = document.getElementById('analyticsPanel');
    const grid = document.getElementById('analyticsChartsGrid');
    const chev = document.getElementById('analyticsToggleChevron');
    const toggleBtn = document.getElementById('btnToggleAnalyticsPanel');
    const metaEl = document.getElementById('analyticsSummaryMeta');
    if (!panel || !grid) return;

    const dayRecords = getDayScopedRecords();
    const total = dayRecords.length;
    if (allRecords.length === 0) {
      panel.style.display = 'none';
      grid.innerHTML = '';
      return;
    }
    panel.style.display = 'block';
    panel.classList.toggle('collapsed', !analyticsPanelOpen);
    if (chev) chev.textContent = analyticsPanelOpen ? '▾' : '▸';
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', analyticsPanelOpen ? 'true' : 'false');

    const doneCount = dayRecords.filter((r) => isCompletedStatus(r.status)).length;
    const overdueCount = dayRecords.filter((r) => (r.isOverdue || /overdue/i.test(r.status || '')) && !isCompletedStatus(r.status)).length;
    const waitingCount = dayRecords.filter((r) => /waiting|on hold/i.test(r.status || '') && !isCompletedStatus(r.status) && !(r.isOverdue || /overdue/i.test(r.status || ''))).length;
    const activeCount = Math.max(0, total - doneCount - overdueCount - waitingCount);
    const completionPct = total > 0 ? Math.round((doneCount / total) * 100) : 0;
    const targetDayKey = resolveTargetDayKey();
    const scopeLabel = targetDayKey ? ` (${formatDateKeyMmDdYyyy(targetDayKey)})` : '';
    if (metaEl) {
      metaEl.textContent = total > 0
        ? `${completionPct}% complete • ${total - doneCount} open${scopeLabel}`
        : `0 records${scopeLabel}`;
    }

    if (!analyticsPanelOpen) return;

    // 1. Status Breakdown SVG Donut Chart
    const radius = 36;
    const circumference = 2 * Math.PI * radius;
    const statusSlices = [
      { key: 'open', label: 'Active / In Progress', count: activeCount, color: 'var(--accent)' },
      { key: 'waiting', label: 'Waiting / Hold', count: waitingCount, color: 'var(--waiting)' },
      { key: 'overdue', label: 'Overdue', count: overdueCount, color: 'var(--danger)' },
      { key: 'completed', label: 'Completed', count: doneCount, color: 'var(--success)' }
    ];
    let offsetAcc = 0;
    const donutCircles = total === 0
      ? ''
      : statusSlices.map((s) => {
          if (s.count <= 0) return '';
          const dashLen = (s.count / total) * circumference;
          const circle = `<circle cx="50" cy="50" r="${radius}" fill="none" stroke="${s.color}" stroke-width="14" stroke-dasharray="${dashLen.toFixed(2)} ${circumference.toFixed(2)}" stroke-dashoffset="${(-offsetAcc).toFixed(2)}" transform="rotate(-90 50 50)"><title>${escapeHtml(s.label)}: ${s.count}</title></circle>`;
          offsetAcc += dashLen;
          return circle;
        }).join('');

    const statusLegendHtml = statusSlices.map((s) => {
      const pct = total > 0 ? Math.round((s.count / total) * 100) : 0;
      const isAct = activeKpiFilter === s.key;
      return `
        <button type="button" class="chart-legend-btn${isAct ? ' active' : ''}" data-chart-kpi="${s.key}">
          <span class="chart-legend-left"><span class="chart-swatch" style="background:${s.color};"></span><span>${escapeHtml(s.label)}</span></span>
          <strong>${s.count} <span class="chart-card-sub">(${pct}%)</span></strong>
        </button>
      `;
    }).join('');

    // 2. Agent Workload Stacked Bars
    const selectedAgent = document.getElementById('filterAgentSelect')?.value || '__ALL__';
    const agentStats = new Map();
    dayRecords.forEach((r) => {
      const name = r.agentName || 'Unnamed Agent';
      if (!agentStats.has(name)) {
        agentStats.set(name, { name, active: 0, waiting: 0, overdue: 0, done: 0, total: 0 });
      }
      const st = agentStats.get(name);
      st.total++;
      if (isCompletedStatus(r.status)) st.done++;
      else if (r.isOverdue || /overdue/i.test(r.status || '')) st.overdue++;
      else if (/waiting|on hold/i.test(r.status || '')) st.waiting++;
      else st.active++;
    });
    const topAgents = Array.from(agentStats.values())
      .sort((a, b) => (b.total - b.done) - (a.total - a.done) || b.total - a.total)
      .slice(0, 15);
    const maxAgentTotal = Math.max(1, ...topAgents.map((a) => a.total));
    const agentBarsHtml = topAgents.map((a) => {
      const openCnt = a.total - a.done;
      const wAct = (a.active / maxAgentTotal) * 100;
      const wWait = (a.waiting / maxAgentTotal) * 100;
      const wOver = (a.overdue / maxAgentTotal) * 100;
      const wDone = (a.done / maxAgentTotal) * 100;
      const isAct = selectedAgent === a.name;
      return `
        <button type="button" class="chart-bar-row${isAct ? ' active' : ''}" data-chart-agent="${escapeHtml(a.name)}" title="Click to filter by ${escapeHtml(a.name)}">
          <div class="chart-bar-meta">
            <span class="chart-bar-label">${escapeHtml(a.name)}</span>
            <span class="chart-bar-count">${openCnt} open / ${a.total} total</span>
          </div>
          <div class="chart-bar-track">
            <div class="chart-bar-seg" style="width:${wOver.toFixed(1)}%; background:var(--danger);"></div>
            <div class="chart-bar-seg" style="width:${wWait.toFixed(1)}%; background:var(--waiting);"></div>
            <div class="chart-bar-seg" style="width:${wAct.toFixed(1)}%; background:var(--accent);"></div>
            <div class="chart-bar-seg" style="width:${wDone.toFixed(1)}%; background:var(--success);"></div>
          </div>
        </button>
      `;
    }).join('');

    // 3. Action Category Breakdown
    const catCounts = new Map();
    dayRecords.forEach((r) => {
      const cat = r.actionCategory || 'Uncategorized';
      catCounts.set(cat, (catCounts.get(cat) || 0) + 1);
    });
    const topCats = Array.from(catCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 15);
    const maxCat = Math.max(1, ...topCats.map((c) => c[1]));
    const catBarsHtml = topCats.map(([cat, cnt]) => {
      const w = (cnt / maxCat) * 100;
      const pct = total > 0 ? Math.round((cnt / total) * 100) : 0;
      const isAct = activeCategoryFilter === cat;
      return `
        <button type="button" class="chart-bar-row${isAct ? ' active' : ''}" data-chart-cat="${escapeHtml(cat)}" title="Click to filter by ${escapeHtml(cat)}">
          <div class="chart-bar-meta">
            <span class="chart-bar-label">${escapeHtml(cat)}</span>
            <span class="chart-bar-count">${cnt} (${pct}%)</span>
          </div>
          <div class="chart-bar-track">
            <div class="chart-bar-seg" style="width:${w.toFixed(1)}%; background:var(--accent);"></div>
          </div>
        </button>
      `;
    }).join('');

    // 4. Daily Activity Trend (Last 14 Active Dates across full history using as-of-day projection)
    const dayCounts = new Map();
    allRecords.forEach((r) => {
      for (const key of getRecordActiveDayKeys(r)) {
        const snap = projectRecordAsOfDay(r, key);
        if (!snap) continue;
        const d = new Date(`${key}T00:00:00Z`);
        const label = `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
        if (!dayCounts.has(key)) dayCounts.set(key, { key, label, count: 0, done: 0, active: 0, waiting: 0, overdue: 0 });
        const entry = dayCounts.get(key);
        entry.count++;
        const cls = classifyGranularStatus(snap);
        if (cls.key === 'completed') entry.done++;
        else if (cls.key === 'overdue' || cls.key === 'escalated') entry.overdue++;
        else if (cls.key === 'waiting') entry.waiting++;
        else entry.active++;
      }
    });
    const recentDays = Array.from(dayCounts.values()).sort((a, b) => a.key.localeCompare(b.key)).slice(-14);
    const maxDay = Math.max(1, ...recentDays.map((d) => d.count));
    const svgW = 280;
    const svgH = 112;
    const padB = 22;
    const padT = 14;
    const plotH = svgH - padB - padT;
    const step = recentDays.length > 0 ? svgW / recentDays.length : svgW;
    const barW = Math.max(6, Math.min(20, step * 0.62));
    const trendBarsSvg = recentDays.length === 0
      ? `<text x="140" y="60" text-anchor="middle" fill="var(--text-muted)" font-size="11">No dated daily tabs yet</text>`
      : recentDays.map((d, i) => {
          const hDone = (d.done / maxDay) * plotH;
          const hAct = (d.active / maxDay) * plotH;
          const hWait = (d.waiting / maxDay) * plotH;
          const hOver = (d.overdue / maxDay) * plotH;
          const yDone = padT + plotH - hDone;
          const yAct = yDone - hAct;
          const yWait = yAct - hWait;
          const yOver = yWait - hOver;
          const x = i * step + (step - barW) / 2;
          const isDayAct = targetDayKey === d.key;
          const showLabel = recentDays.length <= 7 || i === 0 || i === recentDays.length - 1 || i % 2 === 0;
          const tip = `Click to filter to ${formatDateKeyMmDdYyyy(d.key)}: ${d.count} total (${d.done} completed, ${d.active} active/pending, ${d.waiting} waiting, ${d.overdue} overdue/escalated)`;
          return `
            <g data-chart-day="${escapeHtml(d.key)}" role="button" tabindex="0">
              <title>${escapeHtml(tip)}</title>
              ${isDayAct ? `<rect x="${(x - 2).toFixed(1)}" y="${(padT - 2).toFixed(1)}" width="${(barW + 4).toFixed(1)}" height="${(plotH + 4).toFixed(1)}" rx="3" fill="var(--accent-soft)" stroke="var(--accent)" stroke-width="1"></rect>` : ''}
              ${hDone > 0 ? `<rect x="${x.toFixed(1)}" y="${yDone.toFixed(1)}" width="${barW.toFixed(1)}" height="${hDone.toFixed(1)}" fill="var(--success)"></rect>` : ''}
              ${hAct > 0 ? `<rect x="${x.toFixed(1)}" y="${yAct.toFixed(1)}" width="${barW.toFixed(1)}" height="${hAct.toFixed(1)}" fill="var(--accent)"></rect>` : ''}
              ${hWait > 0 ? `<rect x="${x.toFixed(1)}" y="${yWait.toFixed(1)}" width="${barW.toFixed(1)}" height="${hWait.toFixed(1)}" fill="var(--waiting)"></rect>` : ''}
              ${hOver > 0 ? `<rect x="${x.toFixed(1)}" y="${yOver.toFixed(1)}" width="${barW.toFixed(1)}" height="${hOver.toFixed(1)}" fill="var(--danger)"></rect>` : ''}
              ${showLabel ? `<text x="${(x + barW / 2).toFixed(1)}" y="${svgH - 5}" text-anchor="middle" fill="${isDayAct ? 'var(--accent)' : 'var(--text-muted)'}" font-size="9" font-weight="${isDayAct ? '700' : '400'}">${escapeHtml(d.label)}</text>` : ''}
            </g>
          `;
        }).join('');

    grid.innerHTML = `
      <div class="chart-card">
        <div class="chart-card-head">
          <span class="chart-card-title">Status Breakdown</span>
          <span class="chart-card-sub">Click slice legend to filter</span>
        </div>
        <div class="chart-donut-wrap">
          <svg class="chart-donut-svg" viewBox="0 0 100 100" role="img" aria-label="Status Breakdown Donut Chart">
            <circle cx="50" cy="50" r="${radius}" fill="none" stroke="var(--surface-muted)" stroke-width="14"></circle>
            ${donutCircles}
            <text x="50" y="47" text-anchor="middle" fill="var(--text)" font-size="16" font-weight="800">${completionPct}%</text>
            <text x="50" y="60" text-anchor="middle" fill="var(--text-muted)" font-size="8.5">Done</text>
          </svg>
          <div class="chart-legend">${statusLegendHtml}</div>
        </div>
      </div>

      <div class="chart-card">
        <div class="chart-card-head">
          <span class="chart-card-title">Agent Workload</span>
          <span class="chart-card-sub">Click agent to filter</span>
        </div>
        <div class="chart-bars-list">${agentBarsHtml || '<div class="subtitle">No agents synced</div>'}</div>
      </div>

      <div class="chart-card">
        <div class="chart-card-head">
          <span class="chart-card-title">Action Categories</span>
          <span class="chart-card-sub">Click category to filter</span>
        </div>
        <div class="chart-bars-list">${catBarsHtml || '<div class="subtitle">No categories yet</div>'}</div>
      </div>

      <div class="chart-card">
        <div class="chart-card-head">
          <span class="chart-card-title">Daily Activity Trend</span>
          <span class="chart-card-sub">Last ${recentDays.length} active day(s)</span>
        </div>
        <svg class="chart-trend-svg" viewBox="0 0 ${svgW} ${svgH}" preserveAspectRatio="none" role="img" aria-label="Daily Activity Trend">
          <line x1="0" y1="${padT + plotH}" x2="${svgW}" y2="${padT + plotH}" stroke="var(--border)" stroke-width="1"></line>
          ${trendBarsSvg}
        </svg>
      </div>
    `;
  }

  function classifyGranularStatus(rec) {
    const st = String(rec && rec.status ? rec.status : '').trim();
    if (isCompletedStatus(st)) {
      return { key: 'completed', label: 'Completed', color: 'var(--success)', kpiKey: 'completed' };
    }
    if ((rec && rec.isOverdue) || /overdue/i.test(st)) {
      return { key: 'overdue', label: 'Overdue', color: 'var(--danger)', kpiKey: 'overdue' };
    }
    if (/escalat/i.test(st)) {
      return { key: 'escalated', label: 'Escalated', color: 'var(--escalated, #f97316)', kpiKey: 'open' };
    }
    if (/waiting|on hold/i.test(st)) {
      return { key: 'waiting', label: 'Waiting / Hold', color: 'var(--waiting)', kpiKey: 'waiting' };
    }
    if (/progress|working|active|claimed/i.test(st)) {
      return { key: 'in_progress', label: 'In Progress', color: 'var(--accent)', kpiKey: 'open' };
    }
    return { key: 'pending', label: 'New / Pending', color: 'var(--warning)', kpiKey: 'open' };
  }

  function recordMatchesAnalyticsFilters(rec, {
    skipDay = false,
    skipAgent = false,
    skipWorkbook = false,
    skipStatus = false,
    skipCategory = false,
    skipKpi = false
  } = {}) {
    if (!rec) return false;
    const dayKey = resolveTargetDayKey();
    const target = (!skipDay && dayKey) ? projectRecordAsOfDay(rec, dayKey) : rec;
    if (!target) return false;

    const ag = document.getElementById('filterAgentSelect')?.value || '__ALL__';
    const wb = document.getElementById('filterWorkbookSelect')?.value || '__ALL__';
    const st = document.getElementById('filterStatusSelect')?.value || '__ALL__';
    const tg = document.getElementById('filterTagSelect')?.value || '__ALL__';
    const flaggedOnly = Boolean(document.getElementById('chkFlaggedOnly')?.checked);
    const hideCompleted = Boolean(document.getElementById('chkHideCompleted')?.checked);

    const done = isCompletedStatus(target.status);
    const isWaiting = /waiting|on hold/i.test(target.status || '') && !done;
    const isOverdueRec = (Boolean(target.isOverdue) || /overdue/i.test(target.status || '')) && !done;
    const ov = overlaysMap.get(target.trackingUuid) || {};
    const isFlagged = Boolean(target.flagged);

    if (!skipKpi) {
      if (activeKpiFilter === 'open' && done) return false;
      if (activeKpiFilter === 'waiting' && !isWaiting) return false;
      if (activeKpiFilter === 'overdue' && !isOverdueRec) return false;
      if (activeKpiFilter === 'completed' && !done) return false;
      if (activeKpiFilter === 'flagged' && !isFlagged) return false;
    }

    if (!skipCategory && activeCategoryFilter !== '__ALL__' && (target.actionCategory || 'Uncategorized') !== activeCategoryFilter) return false;
    if (!skipAgent && ag !== '__ALL__' && target.agentName !== ag) return false;
    if (!skipWorkbook && wb !== '__ALL__' && target.workbookFileName !== wb) return false;
    if (!skipStatus && st !== '__ALL__' && target.status !== st) return false;
    if (hideCompleted && done && activeKpiFilter !== 'completed') return false;
    if (flaggedOnly && !isFlagged) return false;
    if (tg !== '__ALL__' && !(ov.tags || []).includes(tg)) return false;

    return true;
  }

  function getProjectedAnalyticsRecords(opts = {}) {
    const dayKey = opts.skipDay ? '' : resolveTargetDayKey();
    const out = [];
    for (const r of allRecords) {
      const candidate = dayKey ? projectRecordAsOfDay(r, dayKey) : r;
      if (candidate && recordMatchesAnalyticsFilters(candidate, { ...opts, skipDay: true })) {
        out.push(candidate);
      }
    }
    return out;
  }

  function updateAnalyticsCountPill() {
    const pill = document.getElementById('analyticsCountPill');
    if (!pill) return;
    const cnt = getProjectedAnalyticsRecords().length;
    pill.textContent = String(cnt);
    return cnt;
  }

  function renderFullAnalyticsPage() {
    const bodyEl = document.getElementById('analyticsPageBody');
    const clearBtn = document.getElementById('btnAnalyticsClearFilters');
    const pdfBtn = document.getElementById('btnExportAnalyticsPdf');
    const subtitleEl = document.getElementById('analyticsPageSubtitle');
    const printTitleEl = document.getElementById('analyticsPrintTitle');
    const printScopeEl = document.getElementById('analyticsPrintScope');
    const printMetaEl = document.getElementById('analyticsPrintMeta');

    syncFilterControlsToDom();

    const scopedRecords = getProjectedAnalyticsRecords();
    const pill = document.getElementById('analyticsCountPill');
    if (pill) pill.textContent = String(scopedRecords.length);

    if (pdfBtn) pdfBtn.disabled = allRecords.length === 0;
    if (clearBtn) clearBtn.style.display = hasAnyActiveFilter() ? 'inline-block' : 'none';

    const dayKey = resolveTargetDayKey();
    const selAg = document.getElementById('filterAgentSelect')?.value || '__ALL__';
    const selWb = document.getElementById('filterWorkbookSelect')?.value || '__ALL__';
    const selSt = document.getElementById('filterStatusSelect')?.value || '__ALL__';
    const selCat = activeCategoryFilter;

    const dayScopeText = activeDayFilter === '__TODAY__'
      ? `Today (${formatDateKeyMmDdYyyy(getTodayDateKey())})`
      : (activeDayFilter === '__ALL__' ? 'All Days' : formatDateKeyMmDdYyyy(dayKey));
    const scopeParts = [
      `Day: ${dayScopeText}`,
      `Agent: ${selAg === '__ALL__' ? 'All Agents' : selAg}`,
      `Workbook: ${selWb === '__ALL__' ? 'All Workbooks' : selWb}`
    ];
    if (selSt !== '__ALL__') scopeParts.push(`Status: ${selSt}`);
    if (selCat !== '__ALL__') scopeParts.push(`Category: ${selCat}`);
    if (activeKpiFilter !== '__ALL__') scopeParts.push(`KPI: ${activeKpiFilter}`);
    scopeParts.push(`${scopedRecords.length} matching record(s)`);

    const ledgerName = (activeManifest && activeManifest.ledgerName) || (rootDirHandle && rootDirHandle.name) || 'Local IndexedDB Cache';
    if (subtitleEl) {
      subtitleEl.textContent = `${ledgerName} • ${scopeParts.join(' • ')}`;
    }
    if (printTitleEl) {
      printTitleEl.textContent = `${ledgerName} — Analytics & Charts Report`;
    }
    if (printScopeEl) {
      printScopeEl.textContent = scopeParts.join(' • ');
    }
    if (printMetaEl) {
      const coord = actorIdentity && actorIdentity.actorName ? actorIdentity.actorName : 'Unspecified';
      printMetaEl.innerHTML = `<div>Generated ${escapeHtml(new Date().toLocaleString())}</div><div>Coordinator: ${escapeHtml(coord)}</div>`;
    }

    if (!bodyEl) return;

    if (allRecords.length === 0) {
      bodyEl.innerHTML = '<div class="empty-cell">Connect a Team Root folder (or load cached IndexedDB records) to view full-page Analytics &amp; Charts.</div>';
      return;
    }

    const statusBaseRecords = getProjectedAnalyticsRecords({ skipStatus: true, skipKpi: true });
    const agentBaseRecords = getProjectedAnalyticsRecords({ skipAgent: true });
    const categoryBaseRecords = getProjectedAnalyticsRecords({ skipCategory: true });

    // Compute Per-Day Granular Activity & Overdue Trend via as-of-day timeline projection
    const dayMap = new Map();
    allRecords.forEach((r) => {
      for (const key of getRecordActiveDayKeys(r)) {
        const snap = projectRecordAsOfDay(r, key);
        if (!snap || !recordMatchesAnalyticsFilters(snap, { skipDay: true })) continue;
        const d = new Date(`${key}T00:00:00Z`);
        const label = `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
        if (!dayMap.has(key)) {
          dayMap.set(key, {
            key, label, total: 0, completed: 0, in_progress: 0, pending: 0, waiting: 0, escalated: 0, overdue: 0
          });
        }
        const entry = dayMap.get(key);
        entry.total++;
        const cls = classifyGranularStatus(snap);
        entry[cls.key] = (entry[cls.key] || 0) + 1;
      }
    });
    const allDaysSorted = Array.from(dayMap.values()).sort((a, b) => a.key.localeCompare(b.key));
    const recentDays = analyticsTrendLimit > 0 ? allDaysSorted.slice(-analyticsTrendLimit) : allDaysSorted;

    // Build Trend Chart HTML (reused both in normal state and empty-day fallback)
    const buildTrendSectionHtml = () => {
      const maxDay = Math.max(1, ...recentDays.map((d) => d.total));

      const svgW = 960;
      const svgH = 268;
      const padL = 44;
      const padR = 16;
      const padT = 24;
      const padB = 56;
      const plotW = svgW - padL - padR;
      const plotH = svgH - padT - padB;

      const tickRatios = [0, 0.25, 0.5, 0.75, 1];
      const gridLinesSvg = tickRatios.map((ratio) => {
        const val = Math.round(maxDay * ratio);
        const y = padT + plotH - ratio * plotH;
        return `
          <line x1="${padL}" y1="${y.toFixed(1)}" x2="${svgW - padR}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="${ratio === 0 ? '1.2' : '0.8'}" ${ratio > 0 ? 'stroke-dasharray="3 3"' : ''}></line>
          <text x="${padL - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="var(--text-muted)" font-size="10.5">${val}</text>
        `;
      }).join('');

      const step = recentDays.length > 0 ? plotW / recentDays.length : plotW;
      const barW = Math.max(10, Math.min(44, step * 0.62));
      const labelStep = recentDays.length > 24 ? Math.ceil(recentDays.length / 18) : 1;

      const barsSvg = recentDays.length === 0
        ? `<text x="${svgW / 2}" y="${svgH / 2}" text-anchor="middle" fill="var(--text-muted)" font-size="13">No dated daily tabs recorded for this filter scope</text>`
        : recentDays.map((d, i) => {
            const x = padL + i * step + (step - barW) / 2;
            const totalH = (d.total / maxDay) * plotH;
            const yTop = padT + (plotH - totalH);
            const ovdTot = d.overdue + d.escalated;
            const hComp = (d.completed / maxDay) * plotH;
            const hProg = (d.in_progress / maxDay) * plotH;
            const hPend = (d.pending / maxDay) * plotH;
            const hWait = (d.waiting / maxDay) * plotH;
            const hOver = (ovdTot / maxDay) * plotH;
            const yComp = padT + plotH - hComp;
            const yProg = yComp - hProg;
            const yPend = yProg - hPend;
            const yWait = yPend - hWait;
            const yOver = yWait - hOver;
            const pct = d.total > 0 ? Math.round((d.completed / d.total) * 100) : 0;
            const isDayAct = dayKey === d.key;
            const showDateLbl = isDayAct || i === 0 || i === recentDays.length - 1 || i % labelStep === 0;
            const tip = `${formatDateKeyMmDdYyyy(d.key)}: ${d.total} active • ${ovdTot} overdue/esc • ${d.waiting} waiting • ${d.in_progress} in progress • ${d.pending} pending • ${d.completed} completed (${pct}%) — click to filter day`;

            return `
              <g data-analytics-day="${escapeHtml(d.key)}" role="button" tabindex="0" aria-label="${escapeHtml(tip)}">
                <title>${escapeHtml(tip)}</title>
                <rect x="${(x - 3).toFixed(1)}" y="${(padT - 4).toFixed(1)}" width="${(barW + 6).toFixed(1)}" height="${(plotH + 6).toFixed(1)}" rx="4" fill="${isDayAct ? 'var(--accent-soft)' : 'transparent'}" stroke="${isDayAct ? 'var(--accent)' : 'transparent'}" stroke-width="1.2" class="analytics-day-hit"></rect>
                ${hComp > 0 ? `<rect x="${x.toFixed(1)}" y="${yComp.toFixed(1)}" width="${barW.toFixed(1)}" height="${hComp.toFixed(1)}" fill="var(--success)"></rect>` : ''}
                ${hProg > 0 ? `<rect x="${x.toFixed(1)}" y="${yProg.toFixed(1)}" width="${barW.toFixed(1)}" height="${hProg.toFixed(1)}" fill="var(--accent)"></rect>` : ''}
                ${hPend > 0 ? `<rect x="${x.toFixed(1)}" y="${yPend.toFixed(1)}" width="${barW.toFixed(1)}" height="${hPend.toFixed(1)}" fill="var(--warning)"></rect>` : ''}
                ${hWait > 0 ? `<rect x="${x.toFixed(1)}" y="${yWait.toFixed(1)}" width="${barW.toFixed(1)}" height="${hWait.toFixed(1)}" fill="var(--waiting)"></rect>` : ''}
                ${hOver > 0 ? `<rect x="${x.toFixed(1)}" y="${yOver.toFixed(1)}" width="${barW.toFixed(1)}" height="${hOver.toFixed(1)}" fill="var(--danger)"></rect>` : ''}
                <text x="${(x + barW / 2).toFixed(1)}" y="${Math.max(12, yTop - 5).toFixed(1)}" text-anchor="middle" fill="var(--text)" font-size="10.5" font-weight="700">${d.total}</text>
                ${showDateLbl ? `<text x="${(x + barW / 2).toFixed(1)}" y="${(padT + plotH + 15).toFixed(1)}" text-anchor="middle" fill="${isDayAct ? 'var(--accent)' : 'var(--text-secondary)'}" font-size="10.5" font-weight="${isDayAct ? '700' : '500'}">${escapeHtml(d.label)}</text>` : ''}
                ${showDateLbl ? `<text x="${(x + barW / 2).toFixed(1)}" y="${(padT + plotH + 29).toFixed(1)}" text-anchor="middle" fill="var(--text-muted)" font-size="9.5">${pct}%</text>` : ''}
                ${showDateLbl ? `<text x="${(x + barW / 2).toFixed(1)}" y="${(padT + plotH + 43).toFixed(1)}" text-anchor="middle" fill="${ovdTot > 0 ? 'var(--danger)' : 'var(--text-muted)'}" font-size="9" font-weight="${ovdTot > 0 ? '700' : '400'}">${ovdTot} ovd</text>` : ''}
              </g>
            `;
          }).join('');

      return `
        <section class="analytics-card analytics-span-full">
          <div class="analytics-card-head">
            <div>
              <h3 class="analytics-card-title">Daily Activity &amp; Completion Trend</h3>
              <span class="analytics-card-sub">Showing ${recentDays.length} of ${allDaysSorted.length} active day(s) • Click any bar to view that day&apos;s snapshot</span>
            </div>
            <div class="analytics-inline-legend">
              <span class="analytics-legend-item"><span class="chart-swatch" style="background:var(--success);"></span>Completed</span>
              <span class="analytics-legend-item"><span class="chart-swatch" style="background:var(--accent);"></span>In Progress</span>
              <span class="analytics-legend-item"><span class="chart-swatch" style="background:var(--warning);"></span>New / Pending</span>
              <span class="analytics-legend-item"><span class="chart-swatch" style="background:var(--waiting);"></span>Waiting / Hold</span>
              <span class="analytics-legend-item"><span class="chart-swatch" style="background:var(--danger);"></span>Overdue / Escalated</span>
            </div>
          </div>
          <svg class="analytics-trend-svg" viewBox="0 0 ${svgW} ${svgH}" role="img" aria-label="Daily Activity and Completion Trend">
            ${gridLinesSvg}
            ${barsSvg}
          </svg>
        </section>
      `;
    };

    const buildDailyBreakdownTableHtml = () => {
      if (recentDays.length === 0) return '';
      const pctOfDay = (n, denom) => (denom > 0 ? Math.round((n / denom) * 100) : 0);
      const rows = [...recentDays].reverse().map((d) => {
        const isDayAct = dayKey === d.key;
        const pct = pctOfDay(d.completed, d.total);
        return `
          <tr class="${isDayAct ? 'analytics-table-row-active' : ''}">
            <td><button type="button" class="btn-link-day" data-analytics-day="${escapeHtml(d.key)}" title="Click to filter to ${escapeHtml(formatDateKeyMmDdYyyy(d.key))}">${escapeHtml(formatDateKeyMmDdYyyy(d.key))}</button></td>
            <td class="num"><strong>${d.total}</strong></td>
            <td class="num ${d.overdue > 0 ? 'sub-danger' : ''}">${d.overdue}</td>
            <td class="num ${d.escalated > 0 ? 'sub-warn' : ''}">${d.escalated}</td>
            <td class="num ${d.waiting > 0 ? 'sub-wait' : ''}">${d.waiting}</td>
            <td class="num">${d.in_progress}</td>
            <td class="num">${d.pending}</td>
            <td class="num sub-good">${d.completed}</td>
            <td class="num"><strong>${pct}%</strong></td>
          </tr>
        `;
      }).join('');

      return `
        <section class="analytics-card analytics-span-full">
          <div class="analytics-card-head">
            <div>
              <h3 class="analytics-card-title">Daily Overdue &amp; Status Breakdown (${recentDays.length} Day(s))</h3>
              <span class="analytics-card-sub">Per-day status counts as of each date • Click any date to inspect that day</span>
            </div>
          </div>
          <div class="analytics-table-wrap">
            <table class="analytics-summary-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th class="num">Total Active</th>
                  <th class="num">Overdue</th>
                  <th class="num">Escalated</th>
                  <th class="num">Waiting / Hold</th>
                  <th class="num">In Progress</th>
                  <th class="num">New / Pending</th>
                  <th class="num">Completed</th>
                  <th class="num">Completion %</th>
                </tr>
              </thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
        </section>
      `;
    };

    if (scopedRecords.length === 0 && getDayScopedRecords().length === 0 && activeDayFilter !== '__ALL__') {
      const dayLabel = activeDayFilter === '__TODAY__'
        ? `Today (${formatDateKeyMmDdYyyy(dayKey)})`
        : formatDateKeyMmDdYyyy(dayKey);
      const latestDayKey = allRecords
        .map((r) => toDateKeyYyyyMmDd(r.lastSeenDate || r.latestSheetName))
        .filter(Boolean)
        .sort()
        .pop() || '';
      const latestDayCnt = latestDayKey ? allRecords.filter((r) => recordMatchesDayKey(r, latestDayKey)).length : 0;
      const latestBtnHtml = latestDayKey
        ? `<button type="button" class="btn-primary btn-sm" data-switch-day="${escapeHtml(latestDayKey)}">Jump to Latest Active Day (${escapeHtml(formatDateKeyMmDdYyyy(latestDayKey))} — ${latestDayCnt})</button>`
        : '';
      bodyEl.innerHTML = `
        <div class="empty-cell analytics-empty-card">
          No entries recorded for <strong>${escapeHtml(dayLabel)}</strong> across synced agents.
          <div style="margin-top:0.65rem; display:flex; gap:0.5rem; justify-content:center; flex-wrap:wrap;">
            ${latestBtnHtml}
            <button type="button" class="btn-secondary btn-sm" data-switch-day="__ALL__">Show All Days (${allRecords.length})</button>
          </div>
        </div>
        ${buildTrendSectionHtml()}
      `;
      return;
    }

    // 1. Compute Granular Counts from statusBaseRecords (so status KPI cards always show full breakdown)
    const bannerBase = statusBaseRecords.length > 0 ? statusBaseRecords : scopedRecords;
    const bannerTotal = bannerBase.length;
    const bucketCounts = { completed: 0, in_progress: 0, pending: 0, waiting: 0, overdue: 0, escalated: 0 };
    let openCarrySum = 0;
    let openCount = 0;
    let multiDayOpenCount = 0;
    let flaggedCount = 0;
    let taggedCount = 0;

    bannerBase.forEach((r) => {
      const cls = classifyGranularStatus(r);
      bucketCounts[cls.key] = (bucketCounts[cls.key] || 0) + 1;
      if (cls.key !== 'completed') {
        openCount++;
        const carry = Math.max(1, Number(r.carryCount || 1));
        openCarrySum += carry;
        if (carry >= 2) multiDayOpenCount++;
      }
      const ov = overlaysMap.get(r.trackingUuid) || {};
      if (r.flagged) flaggedCount++;
      if (Array.isArray(ov.tags) && ov.tags.length > 0) taggedCount++;
    });

    const pctOf = (n, denom) => (denom > 0 ? Math.round((n / denom) * 100) : 0);
    const completionPct = pctOf(bucketCounts.completed, bannerTotal);
    const avgOpenCarry = openCount > 0 ? (openCarrySum / openCount) : 0;
    const overdueEscalatedTotal = bucketCounts.overdue + bucketCounts.escalated;

    const kpiBannerHtml = `
      <section class="analytics-kpi-banner" aria-label="Granular KPI Summary">
        <button type="button" class="kpi-card${activeKpiFilter === '__ALL__' && selSt === '__ALL__' ? ' active' : ''}" data-analytics-kpi="__ALL__" title="Clear KPI &amp; status filters">
          <span class="kpi-label">Total Requests</span>
          <span class="kpi-val">${scopedRecords.length}</span>
          <span class="kpi-sub">${scopedRecords.length !== bannerTotal ? `of ${bannerTotal} in day/agent scope` : `${openCount} open • ${bucketCounts.completed} done`}</span>
        </button>
        <button type="button" class="kpi-card${activeKpiFilter === 'completed' ? ' active' : ''}" data-analytics-kpi="completed" title="Filter to Completed requests">
          <span class="kpi-label">Completion Rate</span>
          <span class="kpi-val good">${completionPct}%</span>
          <span class="kpi-sub">${bucketCounts.completed} of ${bannerTotal} completed</span>
        </button>
        <button type="button" class="kpi-card${activeKpiFilter === 'open' ? ' active' : ''}" data-analytics-kpi="open" title="Filter to Open / Active requests">
          <span class="kpi-label">In Progress</span>
          <span class="kpi-val accent">${bucketCounts.in_progress}</span>
          <span class="kpi-sub">${pctOf(bucketCounts.in_progress, bannerTotal)}% — active work</span>
        </button>
        <button type="button" class="kpi-card" data-analytics-kpi="open" title="Filter to Open / Pending requests">
          <span class="kpi-label">New / Pending</span>
          <span class="kpi-val warn">${bucketCounts.pending}</span>
          <span class="kpi-sub">${pctOf(bucketCounts.pending, bannerTotal)}% — awaiting action</span>
        </button>
        <button type="button" class="kpi-card${activeKpiFilter === 'waiting' ? ' active' : ''}" data-analytics-kpi="waiting" title="Filter to Waiting / Hold requests">
          <span class="kpi-label">Waiting / On Hold</span>
          <span class="kpi-val wait">${bucketCounts.waiting}</span>
          <span class="kpi-sub">${pctOf(bucketCounts.waiting, bannerTotal)}% — external hold</span>
        </button>
        <button type="button" class="kpi-card${activeKpiFilter === 'overdue' ? ' active' : ''}" data-analytics-kpi="overdue" title="Filter to Overdue requests">
          <span class="kpi-label">Overdue / Escalated</span>
          <span class="kpi-val danger">${overdueEscalatedTotal}</span>
          <span class="kpi-sub">${bucketCounts.overdue} overdue • ${bucketCounts.escalated} escalated</span>
        </button>
        <div class="kpi-card kpi-card-static">
          <span class="kpi-label">Multi-Day Carryovers</span>
          <span class="kpi-val">${multiDayOpenCount}</span>
          <span class="kpi-sub">Avg ${avgOpenCarry.toFixed(1)}d carry on open</span>
        </div>
        <button type="button" class="kpi-card${activeKpiFilter === 'flagged' ? ' active' : ''}" data-analytics-kpi="flagged" title="Filter to Flagged requests">
          <span class="kpi-label">Flagged &amp; Tagged</span>
          <span class="kpi-val">${flaggedCount}</span>
          <span class="kpi-sub">${taggedCount} tagged in _Ledger/</span>
        </button>
      </section>
    `;

    // 2. Granular Status Breakdown (Large SVG Donut + Distinct Canonical Status List)
    const donutRadius = 44;
    const donutCirc = 2 * Math.PI * donutRadius;
    const donutSlices = [
      { key: 'in_progress', kpi: 'open', label: 'In Progress', count: bucketCounts.in_progress, color: 'var(--accent)' },
      { key: 'pending', kpi: 'open', label: 'New / Pending', count: bucketCounts.pending, color: 'var(--warning)' },
      { key: 'waiting', kpi: 'waiting', label: 'Waiting / On Hold', count: bucketCounts.waiting, color: 'var(--waiting)' },
      { key: 'escalated', kpi: 'open', label: 'Escalated', count: bucketCounts.escalated, color: 'var(--escalated, #f97316)' },
      { key: 'overdue', kpi: 'overdue', label: 'Overdue', count: bucketCounts.overdue, color: 'var(--danger)' },
      { key: 'completed', kpi: 'completed', label: 'Completed', count: bucketCounts.completed, color: 'var(--success)' }
    ];
    let donutOffset = 0;
    const donutCircles = bannerTotal === 0
      ? ''
      : donutSlices.map((s) => {
          if (s.count <= 0) return '';
          const dashLen = (s.count / bannerTotal) * donutCirc;
          const seg = `<circle cx="60" cy="60" r="${donutRadius}" fill="none" stroke="${s.color}" stroke-width="16" stroke-dasharray="${dashLen.toFixed(2)} ${donutCirc.toFixed(2)}" stroke-dashoffset="${(-donutOffset).toFixed(2)}" transform="rotate(-90 60 60)"><title>${escapeHtml(s.label)}: ${s.count} (${pctOf(s.count, bannerTotal)}%)</title></circle>`;
          donutOffset += dashLen;
          return seg;
        }).join('');

    const donutLegendHtml = donutSlices.map((s) => {
      const pct = pctOf(s.count, bannerTotal);
      const isAct = activeKpiFilter === s.kpi && s.count > 0 && s.key !== 'pending' && s.key !== 'escalated';
      return `
        <button type="button" class="chart-legend-btn${isAct ? ' active' : ''}" data-analytics-kpi="${s.kpi}">
          <span class="chart-legend-left"><span class="chart-swatch" style="background:${s.color};"></span><span>${escapeHtml(s.label)}</span></span>
          <strong>${s.count} <span class="chart-card-sub">(${pct}%)</span></strong>
        </button>
      `;
    }).join('');

    const canonicalStatusMap = new Map();
    bannerBase.forEach((r) => {
      const label = String(r.status || 'Pending').trim() || 'Pending';
      const cls = classifyGranularStatus(r);
      const entry = canonicalStatusMap.get(label) || { label, count: 0, color: cls.color };
      entry.count++;
      canonicalStatusMap.set(label, entry);
    });
    const canonicalStatuses = Array.from(canonicalStatusMap.values()).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    const maxCanonical = Math.max(1, ...canonicalStatuses.map((s) => s.count));
    const canonicalStatusHtml = canonicalStatuses.map((s) => {
      const w = (s.count / maxCanonical) * 100;
      const pct = pctOf(s.count, bannerTotal);
      const isAct = selSt === s.label;
      return `
        <button type="button" class="analytics-bar-row analytics-bar-compact${isAct ? ' active' : ''}" data-analytics-status="${escapeHtml(s.label)}" title="Click to filter by status: ${escapeHtml(s.label)}">
          <div class="chart-bar-meta">
            <span class="analytics-bar-label-wrap"><span class="chart-swatch" style="background:${s.color};"></span><span class="chart-bar-label">${escapeHtml(s.label)}</span></span>
            <span class="chart-bar-count"><strong>${s.count}</strong> (${pct}%)</span>
          </div>
          <div class="analytics-bar-track analytics-bar-track-sm">
            <div class="chart-bar-seg" style="width:${w.toFixed(1)}%; background:${s.color};"></div>
          </div>
        </button>
      `;
    }).join('');

    // 3. Carryover & Request Aging + Workbook Summary
    const agingBuckets = [
      { label: '1 Day (Same-Day)', min: 1, max: 1, open: 0, overdue: 0, done: 0 },
      { label: '2 Days Carry', min: 2, max: 2, open: 0, overdue: 0, done: 0 },
      { label: '3 Days Carry', min: 3, max: 3, open: 0, overdue: 0, done: 0 },
      { label: '4–5 Days Carry', min: 4, max: 5, open: 0, overdue: 0, done: 0 },
      { label: '6+ Days Carry', min: 6, max: Infinity, open: 0, overdue: 0, done: 0 }
    ];
    scopedRecords.forEach((r) => {
      const carry = Math.max(1, Number(r.carryCount || 1));
      const b = agingBuckets.find((x) => carry >= x.min && carry <= x.max) || agingBuckets[0];
      const cls = classifyGranularStatus(r);
      if (cls.key === 'completed') b.done++;
      else if (cls.key === 'overdue' || cls.key === 'escalated') b.overdue++;
      else b.open++;
    });
    const maxAging = Math.max(1, ...agingBuckets.map((b) => b.open + b.overdue + b.done));
    const agingHtml = agingBuckets.map((b) => {
      const tot = b.open + b.overdue + b.done;
      const pct = pctOf(tot, scopedRecords.length);
      const wOver = (b.overdue / maxAging) * 100;
      const wOpen = (b.open / maxAging) * 100;
      const wDone = (b.done / maxAging) * 100;
      return `
        <div class="analytics-aging-row">
          <div class="chart-bar-meta">
            <span class="chart-bar-label">${escapeHtml(b.label)}</span>
            <span class="chart-bar-count">${b.open + b.overdue} open (${b.overdue} overdue) • ${b.done} done • <strong>${tot}</strong> (${pct}%)</span>
          </div>
          <div class="analytics-bar-track analytics-bar-track-sm">
            <div class="chart-bar-seg" style="width:${wOver.toFixed(1)}%; background:var(--danger);"></div>
            <div class="chart-bar-seg" style="width:${wOpen.toFixed(1)}%; background:var(--accent);"></div>
            <div class="chart-bar-seg" style="width:${wDone.toFixed(1)}%; background:var(--success);"></div>
          </div>
        </div>
      `;
    }).join('');

    const workbookBase = getProjectedAnalyticsRecords({ skipWorkbook: true });
    const wbMap = new Map();
    workbookBase.forEach((r) => {
      const wb = r.workbookFileName || 'Unknown Workbook';
      const st = wbMap.get(wb) || { name: wb, total: 0, open: 0, overdue: 0, done: 0 };
      st.total++;
      const cls = classifyGranularStatus(r);
      if (cls.key === 'completed') st.done++;
      else {
        st.open++;
        if (cls.key === 'overdue' || cls.key === 'escalated') st.overdue++;
      }
      wbMap.set(wb, st);
    });
    const wbList = Array.from(wbMap.values()).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
    const maxWb = Math.max(1, ...wbList.map((w) => w.total));
    const wbHtml = wbList.map((w) => {
      const isAct = selWb === w.name;
      const pctDone = pctOf(w.done, w.total);
      const wOver = (w.overdue / maxWb) * 100;
      const wOpen = ((w.open - w.overdue) / maxWb) * 100;
      const wDone = (w.done / maxWb) * 100;
      return `
        <button type="button" class="analytics-bar-row analytics-bar-compact${isAct ? ' active' : ''}" data-analytics-workbook="${escapeHtml(w.name)}" title="Click to filter by workbook: ${escapeHtml(w.name)}">
          <div class="chart-bar-meta">
            <span class="chart-bar-label">${escapeHtml(w.name)}</span>
            <span class="chart-bar-count">${w.open} open • ${w.done} done (${pctDone}%)</span>
          </div>
          <div class="analytics-bar-track analytics-bar-track-sm">
            <div class="chart-bar-seg" style="width:${wOver.toFixed(1)}%; background:var(--danger);"></div>
            <div class="chart-bar-seg" style="width:${wOpen.toFixed(1)}%; background:var(--accent);"></div>
            <div class="chart-bar-seg" style="width:${wDone.toFixed(1)}%; background:var(--success);"></div>
          </div>
        </button>
      `;
    }).join('');

    // 4. Uncapped Agent Workload & Completion Matrix
    const agentMap = new Map();
    agentBaseRecords.forEach((r) => {
      const name = r.agentName || 'Unnamed Agent';
      if (!agentMap.has(name)) {
        agentMap.set(name, {
          name, total: 0, open: 0, pending: 0, in_progress: 0, waiting: 0, escalated: 0, overdue: 0, completed: 0, carrySum: 0
        });
      }
      const ag = agentMap.get(name);
      ag.total++;
      ag.carrySum += Math.max(1, Number(r.carryCount || 1));
      const cls = classifyGranularStatus(r);
      ag[cls.key] = (ag[cls.key] || 0) + 1;
      if (cls.key !== 'completed') ag.open++;
    });

    const agentsSorted = Array.from(agentMap.values()).sort((a, b) => {
      if (analyticsAgentSort === 'total') return b.total - a.total || b.open - a.open;
      if (analyticsAgentSort === 'overdue') return (b.overdue + b.escalated) - (a.overdue + a.escalated) || b.open - a.open;
      if (analyticsAgentSort === 'completion') return pctOf(b.completed, b.total) - pctOf(a.completed, a.total) || b.total - a.total;
      if (analyticsAgentSort === 'name') return a.name.localeCompare(b.name);
      return b.open - a.open || b.total - a.total;
    });
    const maxAgentTot = Math.max(1, ...agentsSorted.map((a) => a.total));
    const hasAgentSelection = selAg !== '__ALL__';

    const agentBarsHtml = agentsSorted.map((a) => {
      const isAct = selAg === a.name;
      const compPct = pctOf(a.completed, a.total);
      const avgCarry = a.total > 0 ? (a.carrySum / a.total).toFixed(1) : '1.0';
      const wOver = (a.overdue / maxAgentTot) * 100;
      const wEsc = (a.escalated / maxAgentTot) * 100;
      const wWait = (a.waiting / maxAgentTot) * 100;
      const wProg = (a.in_progress / maxAgentTot) * 100;
      const wPend = (a.pending / maxAgentTot) * 100;
      const wDone = (a.completed / maxAgentTot) * 100;
      return `
        <button type="button" class="analytics-bar-row${isAct ? ' active' : ''}" data-analytics-agent="${escapeHtml(a.name)}" title="Click to filter by ${escapeHtml(a.name)}">
          <div class="analytics-bar-head">
            <span class="analytics-bar-title">
              <strong>${escapeHtml(a.name)}</strong>
              <span class="analytics-pct-pill">${compPct}% done</span>
              <span class="chart-card-sub">Avg ${avgCarry}d</span>
            </span>
            <span class="chart-bar-count"><strong>${a.open}</strong> open / ${a.total} total</span>
          </div>
          <div class="analytics-bar-track">
            <div class="chart-bar-seg" style="width:${wOver.toFixed(1)}%; background:var(--danger);"></div>
            <div class="chart-bar-seg" style="width:${wEsc.toFixed(1)}%; background:var(--escalated, #f97316);"></div>
            <div class="chart-bar-seg" style="width:${wWait.toFixed(1)}%; background:var(--waiting);"></div>
            <div class="chart-bar-seg" style="width:${wProg.toFixed(1)}%; background:var(--accent);"></div>
            <div class="chart-bar-seg" style="width:${wPend.toFixed(1)}%; background:var(--warning);"></div>
            <div class="chart-bar-seg" style="width:${wDone.toFixed(1)}%; background:var(--success);"></div>
          </div>
          <div class="analytics-bar-submetrics">
            ${a.overdue > 0 ? `<span class="sub-danger">${a.overdue} overdue</span>` : ''}
            ${a.escalated > 0 ? `<span class="sub-warn">${a.escalated} escalated</span>` : ''}
            ${a.waiting > 0 ? `<span class="sub-wait">${a.waiting} waiting</span>` : ''}
            <span>${a.in_progress} active</span>
            <span>${a.pending} pending</span>
            <span class="sub-good">${a.completed} done</span>
          </div>
        </button>
      `;
    }).join('');

    // 5. Uncapped Action Category Breakdown (Status-Segmented)
    const catMap = new Map();
    categoryBaseRecords.forEach((r) => {
      const cat = r.actionCategory || 'Uncategorized';
      if (!catMap.has(cat)) {
        catMap.set(cat, { cat, total: 0, open: 0, overdue: 0, waiting: 0, active: 0, completed: 0 });
      }
      const entry = catMap.get(cat);
      entry.total++;
      const cls = classifyGranularStatus(r);
      if (cls.key === 'completed') entry.completed++;
      else {
        entry.open++;
        if (cls.key === 'overdue' || cls.key === 'escalated') entry.overdue++;
        else if (cls.key === 'waiting') entry.waiting++;
        else entry.active++;
      }
    });
    const catsSorted = Array.from(catMap.values()).sort((a, b) => b.total - a.total || a.cat.localeCompare(b.cat));
    const catBaseTotal = categoryBaseRecords.length;
    const maxCatTot = Math.max(1, ...catsSorted.map((c) => c.total));
    const hasCatSelection = selCat !== '__ALL__';

    const catBarsHtml = catsSorted.map((c) => {
      const isAct = selCat === c.cat;
      const sharePct = pctOf(c.total, catBaseTotal);
      const wOver = (c.overdue / maxCatTot) * 100;
      const wWait = (c.waiting / maxCatTot) * 100;
      const wAct = (c.active / maxCatTot) * 100;
      const wDone = (c.completed / maxCatTot) * 100;
      return `
        <button type="button" class="analytics-bar-row${isAct ? ' active' : ''}" data-analytics-cat="${escapeHtml(c.cat)}" title="Click to filter by category: ${escapeHtml(c.cat)}">
          <div class="analytics-bar-head">
            <span class="analytics-bar-title">
              <strong>${escapeHtml(c.cat)}</strong>
              <span class="analytics-pct-pill">${sharePct}% share</span>
            </span>
            <span class="chart-bar-count"><strong>${c.open}</strong> open • ${c.completed} done / ${c.total} total</span>
          </div>
          <div class="analytics-bar-track">
            <div class="chart-bar-seg" style="width:${wOver.toFixed(1)}%; background:var(--danger);"></div>
            <div class="chart-bar-seg" style="width:${wWait.toFixed(1)}%; background:var(--waiting);"></div>
            <div class="chart-bar-seg" style="width:${wAct.toFixed(1)}%; background:var(--accent);"></div>
            <div class="chart-bar-seg" style="width:${wDone.toFixed(1)}%; background:var(--success);"></div>
          </div>
          <div class="analytics-bar-submetrics">
            ${c.overdue > 0 ? `<span class="sub-danger">${c.overdue} overdue</span>` : ''}
            ${c.waiting > 0 ? `<span class="sub-wait">${c.waiting} waiting</span>` : ''}
            <span>${c.active} active/pending</span>
            <span class="sub-good">${c.completed} done (${pctOf(c.completed, c.total)}%)</span>
          </div>
        </button>
      `;
    }).join('');

    // 6. Executive Agent Performance Summary Table
    const teamTotals = agentsSorted.reduce((acc, a) => {
      acc.total += a.total;
      acc.pending += a.pending;
      acc.in_progress += a.in_progress;
      acc.waiting += a.waiting;
      acc.overdue += (a.overdue + a.escalated);
      acc.completed += a.completed;
      acc.carrySum += a.carrySum;
      return acc;
    }, { total: 0, pending: 0, in_progress: 0, waiting: 0, overdue: 0, completed: 0, carrySum: 0 });

    const tableRowsHtml = agentsSorted.map((a) => {
      const compPct = pctOf(a.completed, a.total);
      const avgCarry = a.total > 0 ? (a.carrySum / a.total).toFixed(1) : '1.0';
      const ovEsc = a.overdue + a.escalated;
      return `
        <tr class="${selAg === a.name ? 'analytics-table-row-active' : ''}">
          <td><strong>${escapeHtml(a.name)}</strong></td>
          <td class="num">${a.total}</td>
          <td class="num">${a.pending}</td>
          <td class="num">${a.in_progress}</td>
          <td class="num">${a.waiting}</td>
          <td class="num ${ovEsc > 0 ? 'sub-danger' : ''}">${ovEsc}</td>
          <td class="num sub-good">${a.completed}</td>
          <td class="num"><strong>${compPct}%</strong></td>
          <td class="num">${avgCarry}d</td>
        </tr>
      `;
    }).join('');

    bodyEl.innerHTML = `
      ${kpiBannerHtml}
      ${buildTrendSectionHtml()}
      <div class="analytics-grid-2col">
        <section class="analytics-card">
          <div class="analytics-card-head">
            <div>
              <h3 class="analytics-card-title">Granular Status Breakdown</h3>
              <span class="analytics-card-sub">Click any KPI group or canonical status to filter (${bannerTotal} records)</span>
            </div>
          </div>
          <div class="analytics-donut-layout">
            <svg class="analytics-donut-svg" viewBox="0 0 120 120" role="img" aria-label="Granular Status Breakdown Donut Chart">
              <circle cx="60" cy="60" r="${donutRadius}" fill="none" stroke="var(--surface-muted)" stroke-width="16"></circle>
              ${donutCircles}
              <text x="60" y="55" text-anchor="middle" fill="var(--text)" font-size="20" font-weight="800">${completionPct}%</text>
              <text x="60" y="70" text-anchor="middle" fill="var(--text-muted)" font-size="10">Done</text>
              <text x="60" y="83" text-anchor="middle" fill="var(--text-secondary)" font-size="9">${openCount} open</text>
            </svg>
            <div class="chart-legend">${donutLegendHtml}</div>
          </div>
          <div class="analytics-subsection-title">Canonical Statuses (${canonicalStatuses.length})</div>
          <div class="analytics-bars-list${selSt !== '__ALL__' ? ' has-selection' : ''}">
            ${canonicalStatusHtml || '<div class="subtitle">No status records</div>'}
          </div>
        </section>

        <section class="analytics-card">
          <div class="analytics-card-head">
            <div>
              <h3 class="analytics-card-title">Carryover &amp; Request Aging</h3>
              <span class="analytics-card-sub">Open vs Completed breakdown by carryover days (${scopedRecords.length} records)</span>
            </div>
          </div>
          <div class="analytics-aging-list">
            ${agingHtml}
          </div>
          <div class="analytics-subsection-title">Workbook Breakdown (${wbList.length})</div>
          <div class="analytics-bars-list${selWb !== '__ALL__' ? ' has-selection' : ''}">
            ${wbHtml || '<div class="subtitle">No workbooks synced</div>'}
          </div>
        </section>
      </div>

      <div class="analytics-grid-2col">
        <section class="analytics-card">
          <div class="analytics-card-head">
            <div>
              <h3 class="analytics-card-title">Agent Workload &amp; Completion (${agentsSorted.length})</h3>
              <span class="analytics-card-sub">All synced agents • Click row to isolate agent</span>
            </div>
          </div>
          <div class="analytics-bars-list${hasAgentSelection ? ' has-selection' : ''}">
            ${agentBarsHtml || '<div class="subtitle">No agents in scope</div>'}
          </div>
        </section>

        <section class="analytics-card">
          <div class="analytics-card-head">
            <div>
              <h3 class="analytics-card-title">Action Categories (${catsSorted.length})</h3>
              <span class="analytics-card-sub">Status-segmented volume • Click category to filter</span>
            </div>
          </div>
          <div class="analytics-bars-list${hasCatSelection ? ' has-selection' : ''}">
            ${catBarsHtml || '<div class="subtitle">No categories in scope</div>'}
          </div>
        </section>
      </div>

      <section class="analytics-card analytics-span-full">
        <div class="analytics-card-head">
          <div>
            <h3 class="analytics-card-title">Agent Performance &amp; Status Matrix</h3>
            <span class="analytics-card-sub">Exact counts across ${agentsSorted.length} agent(s)</span>
          </div>
        </div>
        <div class="analytics-table-wrap">
          <table class="analytics-summary-table">
            <thead>
              <tr>
                <th>Agent</th>
                <th class="num">Total</th>
                <th class="num">New / Pending</th>
                <th class="num">In Progress</th>
                <th class="num">Waiting / Hold</th>
                <th class="num">Overdue / Esc</th>
                <th class="num">Completed</th>
                <th class="num">Completion %</th>
                <th class="num">Avg Carry</th>
              </tr>
            </thead>
            <tbody>
              ${tableRowsHtml || '<tr><td colspan="9" class="empty-cell">No agents in scope.</td></tr>'}
            </tbody>
            ${agentsSorted.length > 0 ? `
              <tfoot>
                <tr>
                  <td>Team Totals</td>
                  <td class="num">${teamTotals.total}</td>
                  <td class="num">${teamTotals.pending}</td>
                  <td class="num">${teamTotals.in_progress}</td>
                  <td class="num">${teamTotals.waiting}</td>
                  <td class="num">${teamTotals.overdue}</td>
                  <td class="num">${teamTotals.completed}</td>
                  <td class="num">${pctOf(teamTotals.completed, teamTotals.total)}%</td>
                  <td class="num">${teamTotals.total > 0 ? (teamTotals.carrySum / teamTotals.total).toFixed(1) : '1.0'}d</td>
                </tr>
              </tfoot>
            ` : ''}
          </table>
        </div>
      </section>
      ${buildDailyBreakdownTableHtml()}
    `;
  }

  function renderKpisAndCategories() {
    const dayRecords = getDayScopedRecords();
    const total = dayRecords.length;
    const done = dayRecords.filter((r) => isCompletedStatus(r.status)).length;
    const overdue = dayRecords.filter((r) => (r.isOverdue || /overdue/i.test(r.status || '')) && !isCompletedStatus(r.status)).length;
    const waiting = dayRecords.filter((r) => /waiting|on hold/i.test(r.status || '') && !isCompletedStatus(r.status)).length;
    const open = total - done;
    const flagged = dayRecords.filter((r) => Boolean(r.flagged)).length;
    const agentCount = new Set(dayRecords.map((r) => r.agentUuid || r.agentName).filter(Boolean)).size;
    const chkFlagChecked = Boolean(document.getElementById('chkFlaggedOnly')?.checked);

    const kpiGrid = document.getElementById('kpiGrid');
    if (kpiGrid) {
      kpiGrid.innerHTML = `
        <button type="button" class="kpi-card${activeKpiFilter === '__ALL__' && !chkFlagChecked ? ' active' : ''}" data-kpi="__ALL__" title="Show all records"><span class="kpi-label">Total Records</span><span class="kpi-val">${total}</span></button>
        <button type="button" class="kpi-card${activeKpiFilter === 'open' ? ' active' : ''}" data-kpi="open" title="Filter to Open / Active records"><span class="kpi-label">Open / Active</span><span class="kpi-val warn">${open}</span></button>
        <button type="button" class="kpi-card${activeKpiFilter === 'waiting' ? ' active' : ''}" data-kpi="waiting" title="Filter to Waiting / Hold records"><span class="kpi-label">Waiting / Hold</span><span class="kpi-val wait">${waiting}</span></button>
        <button type="button" class="kpi-card${activeKpiFilter === 'overdue' ? ' active' : ''}" data-kpi="overdue" title="Filter to Overdue records"><span class="kpi-label">Overdue</span><span class="kpi-val danger">${overdue}</span></button>
        <button type="button" class="kpi-card${activeKpiFilter === 'completed' ? ' active' : ''}" data-kpi="completed" title="Filter to Completed records"><span class="kpi-label">Completed</span><span class="kpi-val good">${done}</span></button>
        <button type="button" class="kpi-card${activeKpiFilter === 'flagged' || chkFlagChecked ? ' active' : ''}" data-kpi="flagged" title="Filter to Flagged records"><span class="kpi-label">Flagged</span><span class="kpi-val">${flagged}</span></button>
        <button type="button" class="kpi-card" data-kpi="agents" title="Open Agent Workload chart &amp; focus Agent filter"><span class="kpi-label">Agents Synced</span><span class="kpi-val">${agentCount}</span></button>
      `;
    }

    renderAnalyticsCharts();
    updateAnalyticsCountPill();

    const catBar = document.getElementById('categoryPillsBar');
    if (catBar) {
      if (total === 0) {
        catBar.style.display = 'none';
      } else {
        const counts = new Map();
        dayRecords.forEach((r) => {
          const cat = r.actionCategory || 'Uncategorized';
          counts.set(cat, (counts.get(cat) || 0) + 1);
        });
        catBar.style.display = 'flex';
        catBar.innerHTML = [
          `<button type="button" class="cat-pill ${activeCategoryFilter === '__ALL__' ? 'active' : ''}" data-cat="__ALL__">All (${total})</button>`,
          ...Array.from(counts.entries())
            .sort((a, b) => b[1] - a[1])
            .map(([cat, cnt]) => `<button type="button" class="cat-pill ${activeCategoryFilter === cat ? 'active' : ''}" data-cat="${escapeHtml(cat)}">${escapeHtml(cat)} (${cnt})</button>`)
        ].join('');
      }
    }
  }

  function getStatusBadgeClass(rec) {
    const st = String(rec.status || '');
    if (isCompletedStatus(st)) return 'badge-complete';
    if (rec.isOverdue || /overdue/i.test(st)) return 'badge-overdue';
    if (/waiting|on hold/i.test(st)) return 'badge-waiting';
    if (/progress/i.test(st)) return 'badge-progress';
    return 'badge-pending';
  }

  function renderLedgerTable() {
    const tbody = document.getElementById('ledgerTableBody');
    const pill = document.getElementById('ledgerCountPill');
    const clearBtn = document.getElementById('btnClearFilters');
    const filtered = getFilteredRecords();

    if (pill) pill.textContent = String(filtered.length);
    if (clearBtn) clearBtn.style.display = hasAnyActiveFilter() ? 'inline-block' : 'none';

    if (!tbody) return;
    if (filtered.length === 0) {
      if (!rootDirHandle && allRecords.length === 0) {
        tbody.innerHTML = '<tr><td colspan="10" class="empty-cell">Click <strong>📂 Connect Team Root</strong> to index your <code>Trackers/</code>, <code>Agents/</code>, or <code>View Only/</code> worksheets into IndexedDB.</td></tr>';
      } else if (allRecords.length > 0 && getDayScopedRecords().length === 0 && activeDayFilter !== '__ALL__') {
        const targetKey = resolveTargetDayKey();
        const dayLabel = activeDayFilter === '__TODAY__'
          ? `Today (${formatDateKeyMmDdYyyy(targetKey)})`
          : formatDateKeyMmDdYyyy(targetKey);
        const latestDayKey = allRecords
          .map((r) => toDateKeyYyyyMmDd(r.lastSeenDate || r.latestSheetName))
          .filter(Boolean)
          .sort()
          .pop() || '';
        const latestDayCnt = latestDayKey ? allRecords.filter((r) => recordMatchesDayKey(r, latestDayKey)).length : 0;
        const latestBtnHtml = latestDayKey
          ? `<button type="button" class="btn-primary btn-sm" data-switch-day="${escapeHtml(latestDayKey)}">Jump to Latest Active Day (${escapeHtml(formatDateKeyMmDdYyyy(latestDayKey))} — ${latestDayCnt})</button>`
          : '';
        tbody.innerHTML = `<tr><td colspan="10" class="empty-cell">No entries recorded for <strong>${escapeHtml(dayLabel)}</strong> across synced agents.<div style="margin-top:0.65rem; display:flex; gap:0.5rem; justify-content:center; flex-wrap:wrap;">${latestBtnHtml}<button type="button" class="btn-secondary btn-sm" data-switch-day="__ALL__">Show All Days (${allRecords.length})</button></div></td></tr>`;
      } else if (allRecords.length > 0) {
        tbody.innerHTML = '<tr><td colspan="10" class="empty-cell">No records match the current filters.</td></tr>';
      } else {
        const res = lastSyncResult || {};
        const diagParts = [
          `Scanned <strong>${escapeHtml(rootDirHandle?.name || 'folder')}</strong> (${escapeHtml(res.connectionMode || activeConnectionMode)})`,
          `${res.mirrorsTotal || 0} JSON mirror(s)`,
          `${res.workbooksTotal || 0} Excel workbook(s)`
        ];
        if (res.workbooksFailed) diagParts.push(`${res.workbooksFailed} workbook(s) could not be read`);
        if (res.foreignLedgerSkipped) diagParts.push(`${res.foreignLedgerSkipped} skipped due to Ledger ID mismatch`);

        let adoptBtnHtml = '';
        if (res.isTeamRoot && res.foreignLedgerSkipped > 0 && Array.isArray(res.foreignLedgerIds) && res.foreignLedgerIds.length > 0) {
          const targetId = res.foreignLedgerIds[0];
          adoptBtnHtml = `<div style="margin-top:0.65rem;"><button type="button" id="btnAdoptForeignLedger" class="btn-primary btn-sm" data-ledger-id="${escapeHtml(targetId)}">Adopt Existing Ledger ID (${escapeHtml(targetId.slice(0, 8))}...)</button></div>`;
        }
        const warnHtml = Array.isArray(res.warnings) && res.warnings.length > 0
          ? `<div class="subtitle" style="margin-top:0.4rem;">${escapeHtml(res.warnings[0])}</div>`
          : '';
        tbody.innerHTML = `<tr><td colspan="10" class="empty-cell">No worksheet records found. ${diagParts.join(' • ')}.${warnHtml}${adoptBtnHtml}</td></tr>`;
      }
      return;
    }

    const visibleRows = filtered.slice(0, ledgerVisibleLimit);
    const rowsHtml = visibleRows.map((r) => {
      const ov = overlaysMap.get(r.trackingUuid) || {};
      const isFlagged = Boolean(r.flagged);
      const rowClass = isCompletedStatus(r.status)
        ? 'row-completed'
        : (r.isOverdue || /overdue/i.test(r.status || '') ? 'row-overdue' : (/waiting|on hold/i.test(r.status || '') ? 'row-waiting' : ''));
      const tagsHtml = [
        isFlagged ? '<span class="badge badge-overdue">🚩 Flagged</span>' : '',
        ...(ov.tags || []).map((t) => `<span class="tag-chip">${escapeHtml(t)}</span>`)
      ].filter(Boolean).join(' ');
      const showCategorySub = r.actionCategory && r.actionCategory.toLowerCase() !== (r.requestedAction || '').toLowerCase();
      const statusTitle = r._hasStatusOverride
        ? `${r.status || 'Pending'} (Ledger override — workbook: ${r._rawStatus || 'Pending'})`
        : (r.status || 'Pending');

      return `
        <tr class="${rowClass}">
          <td><strong>${escapeHtml(r.agentName || '—')}</strong></td>
          <td><span class="badge ${getStatusBadgeClass(r)}" title="${escapeHtml(statusTitle)}">${escapeHtml(r.status || 'Pending')}${r._hasStatusOverride ? ' *' : ''}</span></td>
          <td>${tagsHtml || '<span class="subtitle">—</span>'}</td>
          <td><strong>${escapeHtml(r.subject || '(No Subject)')}</strong></td>
          <td><code>${escapeHtml(r.ticketNumber || '—')}</code></td>
          <td>${escapeHtml(r.brokerName || '—')}${r.masterNumber ? `<br><span class="subtitle">${escapeHtml(r.masterNumber)}</span>` : ''}</td>
          <td>${escapeHtml(r.requestedAction || '—')}${showCategorySub ? `<br><span class="subtitle">${escapeHtml(r.actionCategory)}</span>` : ''}</td>
          <td>${escapeHtml(r.yardNumber || '—')}${r.lotNumbers ? `<br><span class="subtitle">${escapeHtml(r.lotNumbers)}</span>` : ''}</td>
          <td>${Number(r.carryCount || 1)}d<br><span class="subtitle">${escapeHtml(r.lastSeenDate || '')}</span></td>
          <td><button type="button" class="btn-secondary btn-sm btn-inspect-rec" data-uuid="${escapeHtml(r.trackingUuid)}" data-composite-id="${escapeHtml(r.compositeId || '')}">Inspect / Tag</button></td>
        </tr>
      `;
    }).join('');

    const pagerHtml = filtered.length > visibleRows.length
      ? `<tr class="table-pager-row"><td colspan="10"><div class="table-pager-cell"><span class="subtitle">Showing <strong>${visibleRows.length}</strong> of <strong>${filtered.length}</strong> matching records</span><div class="table-pager-actions"><button type="button" id="btnLoadMoreRows" class="btn-secondary btn-sm">Load ${Math.min(TABLE_PAGE_SIZE, filtered.length - visibleRows.length)} More</button><button type="button" id="btnShowAllRows" class="btn-secondary btn-sm">Show All (${filtered.length})</button></div></div></td></tr>`
      : '';

    tbody.innerHTML = rowsHtml + pagerHtml;
  }

  function isQueueItemCompleted(item) {
    if (!item) return false;
    return item.queueStatus === 'Completed' || isCompletedStatus(item.payload && item.payload.status);
  }

  function renderQueueView() {
    const openCount = queueItems.filter((i) => !i.winningClaim && !isQueueItemCompleted(i)).length;
    const claimedCount = queueItems.filter((i) => Boolean(i.winningClaim) && !isQueueItemCompleted(i)).length;
    const completedCount = queueItems.filter((i) => isQueueItemCompleted(i)).length;

    const badge = document.getElementById('queueOpenBadge');
    if (badge) {
      badge.textContent = String(openCount);
      badge.style.display = openCount > 0 ? 'inline-block' : 'none';
    }
    const statsLabel = document.getElementById('queueStatsLabel');
    if (statsLabel) {
      statsLabel.textContent = `${openCount} open • ${claimedCount} claimed • ${completedCount} completed`;
    }

    const filterVal = document.getElementById('queueFilterSelect')?.value || 'open';
    const q = (document.getElementById('queueSearchInput')?.value || '').trim().toLowerCase();
    const list = queueItems.filter((item) => {
      const done = isQueueItemCompleted(item);
      if (filterVal === 'open' && (item.winningClaim || done)) return false;
      if (filterVal === 'claimed' && !item.winningClaim) return false;
      if (filterVal === 'completed' && !done) return false;
      if (q) {
        const p = item.payload || {};
        const hay = [
          p.subject, p.ticketNumber, p.brokerName, p.masterNumber, p.lotNumbers, p.notes,
          item.ownerActivity ? item.ownerActivity.agentName : '',
          item.winningClaim ? item.winningClaim.agentName : ''
        ].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const container = document.getElementById('queueListContainer');
    if (!container) return;
    if (list.length === 0) {
      container.innerHTML = '<div class="empty-cell">No shared queue items match this filter.</div>';
      return;
    }

    container.innerHTML = list.map((item) => {
      const p = item.payload || {};
      const claim = item.winningClaim;
      const ownerName = (item.ownerActivity && item.ownerActivity.agentName) || '';
      const lastSeen = (item.ownerActivity && item.ownerActivity.lastSeenDate) || (p.lastSeenDate || '');
      const statusLabel = p.status || (isQueueItemCompleted(item) ? 'Completed' : 'Open');
      const claimPill = claim
        ? `<span class="badge badge-complete">Claimed by ${escapeHtml(claim.agentName || claim.agentUuid.slice(0, 8))}</span>`
        : (isQueueItemCompleted(item)
            ? '<span class="badge badge-complete">Completed</span>'
            : '<span class="badge badge-pending">Open (Unclaimed)</span>');
      return `
        <div class="queue-card">
          <div class="queue-card-top">
            <div>
              <span class="badge">${escapeHtml(item.priority || 'Normal')}</span>
              ${claimPill}
              <span class="badge">${escapeHtml(statusLabel)}</span>
              <strong>${escapeHtml(p.subject || '(No Subject)')}</strong>
            </div>
            <span class="subtitle">${escapeHtml(item.trackingUuid.slice(0, 8))}...</span>
          </div>
          <div class="subtitle">
            ${ownerName ? `Owner: <strong>${escapeHtml(ownerName)}</strong> • ` : ''}
            ${lastSeen ? `Last Seen: <strong>${escapeHtml(lastSeen)}</strong> • ` : ''}
            ${p.ticketNumber ? `Ticket: <strong>${escapeHtml(p.ticketNumber)}</strong> • ` : ''}
            ${p.brokerName ? `Broker: <strong>${escapeHtml(p.brokerName)}</strong> • ` : ''}
            ${p.yardNumber ? `Yard: <strong>${escapeHtml(p.yardNumber)}</strong> • ` : ''}
            ${p.lotNumbers ? `Lot(s): <strong>${escapeHtml(p.lotNumbers)}</strong>` : ''}
          </div>
          ${p.notes ? `<div>${escapeHtml(p.notes)}</div>` : ''}
        </div>
      `;
    }).join('');
  }

  function renderAll() {
    renderKpisAndCategories();
    renderLedgerTable();
    renderQueueView();
    if (activeWorkspaceTab === 'analytics') {
      renderFullAnalyticsPage();
    }
  }

  // --- Record Detail & Removable-Tag Overlays Modal ---
  function renderDraftOverlayTags() {
    const wrap = document.getElementById('overlayTagsChips');
    if (!wrap) return;
    if (draftOverlayTags.length === 0) {
      wrap.innerHTML = '<span class="subtitle">No tags yet. Add one below (all tags are 100% removable).</span>';
      return;
    }
    wrap.innerHTML = draftOverlayTags.map((t, idx) => `
      <span class="tag-chip">
        ${escapeHtml(t)}
        <button type="button" class="tag-remove-btn" data-remove-tag-idx="${idx}" title="Delete tag">✕</button>
      </span>
    `).join('');
  }

  function updateModalStatusPreview(selectedStatus, rawStatus) {
    const stBadge = document.getElementById('detailStatusBadge');
    const resetBtn = document.getElementById('btnResetOverlayStatus');
    const hintEl = document.getElementById('overlayStatusHint');
    const isOverduePreview = !isCompletedStatus(selectedStatus) && /overdue/i.test(selectedStatus || '');
    if (stBadge) {
      stBadge.textContent = selectedStatus || 'Pending';
      stBadge.className = `badge ${getStatusBadgeClass({ status: selectedStatus, isOverdue: isOverduePreview })}`;
    }
    const isOverridden = Boolean(selectedStatus && rawStatus && selectedStatus !== rawStatus);
    if (resetBtn) resetBtn.style.display = isOverridden ? 'inline-block' : 'none';
    if (hintEl) {
      hintEl.textContent = isOverridden
        ? `Ledger override active — agent workbook has "${rawStatus}"`
        : `Matches agent workbook ("${rawStatus || 'Pending'}")`;
    }
  }

  function formatUniformUiTimestamp(rawVal) {
    if (window.LedgerSync && typeof window.LedgerSync.formatUniformTimestamp === 'function') {
      return window.LedgerSync.formatUniformTimestamp(rawVal);
    }
    if (window.LedgerXlsxParser && typeof window.LedgerXlsxParser.formatUniformTimestamp === 'function') {
      return window.LedgerXlsxParser.formatUniformTimestamp(rawVal);
    }
    return String(rawVal || '');
  }

  function renderUnifiedDetailNotes(rec, ov) {
    const container = document.getElementById('detailUnifiedNotesList');
    if (!container) return;
    const items = [];
    const seenBase = new Set();
    const parseFn = window.LedgerXlsxParser && typeof window.LedgerXlsxParser.parseUniformNoteLine === 'function'
      ? window.LedgerXlsxParser.parseUniformNoteLine
      : null;
    const stripAuthor = (s) => String(s || '').replace(/^\([^)]{1,60}\)\s+/, '').trim();

    String((rec && rec.notes) || '').split(/\r?\n/).forEach((line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const p = parseFn ? parseFn(trimmed) : null;
      const stamp = (p && p.canonicalStamp) || (rec && (rec.lastSeenDate || rec.latestSheetName)) || '';
      const core = p ? p.coreText : trimmed;
      const normKey = stripAuthor(core).toLowerCase().replace(/\s+/g, ' ');
      if (normKey) seenBase.add(normKey);
      items.push({ stamp, source: 'TrackerUI', text: core, isCoord: false });
    });

    const ovNotes = (ov && Array.isArray(ov.ledgerNotes)) ? ov.ledgerNotes : [];
    ovNotes.forEach((n) => {
      if (!n || !n.text) return;
      const cleanTxt = String(n.text).trim();
      const normKey = stripAuthor(cleanTxt).toLowerCase().replace(/\s+/g, ' ');
      if (normKey && seenBase.has(normKey)) return;
      if (normKey) seenBase.add(normKey);
      items.push({
        stamp: n.formattedStamp || formatUniformUiTimestamp(n.timestamp || Date.now()),
        source: n.authorName || 'Coordinator',
        text: cleanTxt,
        isCoord: true
      });
    });

    if (items.length === 0) {
      container.innerHTML = '<div class="subtitle">No notes recorded yet. Add a note below to sync to TrackerUI.</div>';
      return;
    }
    container.innerHTML = items.map((it) => `
      <div class="unified-note-row${it.isCoord ? ' is-coord' : ''}">
        <div class="unified-note-meta">
          <span class="unified-note-stamp">${it.stamp ? `[${escapeHtml(it.stamp)}]` : 'Note'}</span>
          <span>${it.isCoord ? '📌 ' : '📝 '}${escapeHtml(it.source)}</span>
        </div>
        <div>${escapeHtml(it.text)}</div>
      </div>
    `).join('');
  }

  function renderDraftActorNotes() {
    const wrap = document.getElementById('overlayActorNotesChips');
    if (!wrap) return;
    if (!Array.isArray(draftActorLedgerNotes) || draftActorLedgerNotes.length === 0) {
      wrap.innerHTML = '';
      return;
    }
    wrap.innerHTML = draftActorLedgerNotes.map((n, idx) => `
      <div class="actor-note-chip">
        <div>
          <span class="unified-note-stamp">[${escapeHtml(n.formattedStamp || formatUniformUiTimestamp(n.timestamp))}]</span>
          <span>${escapeHtml(n.text)}</span>
        </div>
        <button type="button" class="tag-remove-btn" data-remove-note-idx="${idx}" title="Remove this coordinator note">✕</button>
      </div>
    `).join('');
  }

  function openRecordDetailModal(trackingUuid, compositeId = '') {
    const rec = (compositeId ? allRecords.find((r) => r.compositeId === compositeId) : null) ||
      allRecords.find((r) => r.trackingUuid === trackingUuid);
    if (!rec) return;
    activeDetailTrackingUuid = rec.trackingUuid;
    activeDetailCompositeId = rec.compositeId || '';
    activeDetailRawStatus = rec._rawStatus || rec.status || 'Pending';
    const ov = overlaysMap.get(rec.trackingUuid) || { tags: [], flagged: false, ledgerNotes: [], ledgerNote: '' };
    draftOverlayTags = Array.isArray(ov.tags) ? [...ov.tags] : [];
    const myActorUuid = String((actorIdentity && actorIdentity.actorUuid) || '').toLowerCase();
    const myByActor = ov.byActor && myActorUuid && ov.byActor[myActorUuid] ? ov.byActor[myActorUuid] : null;
    draftActorLedgerNotes = myByActor && Array.isArray(myByActor.ledgerNotes)
      ? myByActor.ledgerNotes.map((n) => ({ ...n }))
      : [];

    document.getElementById('detailSubjectTitle').textContent = rec.subject || '(No Subject)';
    document.getElementById('detailSubtitle').textContent =
      `Agent: ${rec.agentName} • Workbook: ${rec.workbookFileName} • ID: ${rec.trackingUuid}`;

    const statusSelect = document.getElementById('overlayStatusSelect');
    const effectiveStatus = rec.status || activeDetailRawStatus;
    if (statusSelect) {
      const existingVals = Array.from(statusSelect.options || []).map((o) => o.value);
      [activeDetailRawStatus, effectiveStatus].forEach((val) => {
        if (val && !existingVals.includes(val)) {
          const opt = document.createElement('option');
          opt.value = val;
          opt.textContent = val;
          statusSelect.appendChild(opt);
          existingVals.push(val);
        }
      });
      statusSelect.value = effectiveStatus;
    }
    updateModalStatusPreview(effectiveStatus, activeDetailRawStatus);

    const sourceLabel = rec.sourceType === 'xlsx'
      ? `Excel Workbook (${rec.sourceFile || rec.workbookFileName || 'xlsx'})`
      : `JSON Mirror (${rec.sourceFile || 'mirror'})`;
    document.getElementById('detailMetaList').innerHTML = `
      <dt>Ticket #</dt><dd>${escapeHtml(rec.ticketNumber || '—')}</dd>
      <dt>Broker / Master</dt><dd>${escapeHtml(rec.brokerName || '—')} (${escapeHtml(rec.masterNumber || '—')})</dd>
      <dt>Action / Category</dt><dd>${escapeHtml(rec.requestedAction || '—')} → ${escapeHtml(rec.actionCategory || '—')}</dd>
      <dt>Yard / Lot(s)</dt><dd>${escapeHtml(rec.yardNumber || '—')} / ${escapeHtml(rec.lotNumbers || '—')}</dd>
      <dt>First → Last Seen</dt><dd>${escapeHtml(rec.firstSeenDate || '—')} → ${escapeHtml(rec.lastSeenDate || '—')} (${Number(rec.carryCount || 1)}d)</dd>
      <dt>Source</dt><dd>${escapeHtml(sourceLabel)}</dd>
    `;

    const timelineEl = document.getElementById('detailTimelineList');
    const timeline = Array.isArray(rec.timeline) ? rec.timeline : [];
    timelineEl.innerHTML = timeline.length === 0
      ? '<div class="subtitle">No daily timeline entries recorded.</div>'
      : timeline.map((t) => `
          <div class="timeline-item">
            <strong>${escapeHtml(t.date || t.sheetName)}</strong> • <em>${escapeHtml(t.status || '')}</em> (Row ${escapeHtml(t.rowNumber || '?')})<br>
            <span>${escapeHtml(t.notes || '—')}</span>
          </div>
        `).join('');

    const auditEl = document.getElementById('detailAuditList');
    if (auditEl) {
      auditEl.innerHTML = '<div class="subtitle">Loading audit history...</div>';
      const formatAuditSummary = (ev) => {
        const ts = ev.timestamp ? `[${formatUniformUiTimestamp(ev.timestamp)}]` : (ev.date || '');
        if (ev.eventType === 'created') {
          return `<strong>Created</strong> • ${escapeHtml(ev.agentName || 'Team')} (${escapeHtml(ev.toStatus || 'Pending')}) <span class="subtitle">• ${escapeHtml(ts)}</span>`;
        }
        if (ev.eventType === 'claimed') {
          return `<strong>${ev.takeover ? '⚡ Takeover Claim' : '⚡ Claimed'}</strong> • ${ev.fromAgent ? `${escapeHtml(ev.fromAgent)} → ` : ''}${escapeHtml(ev.toAgent || ev.agentName || 'Agent')} <span class="subtitle">• ${escapeHtml(ts)}</span>`;
        }
        if (ev.eventType === 'claim_confirmed') {
          return `<strong>✓ Claim Synced</strong> • Confirmed in ${escapeHtml(ev.toAgent || ev.agentName || 'Agent')}'s mirror <span class="subtitle">• ${escapeHtml(ts)}</span>`;
        }
        if (ev.eventType === 'released') {
          return `<strong>↩️ Released</strong> • ${escapeHtml(ev.agentName || 'Agent')} returned to queue <span class="subtitle">• ${escapeHtml(ts)}</span>`;
        }
        if (ev.eventType === 'reassigned') {
          return `<strong>🔄 Reassigned</strong> • ${escapeHtml(ev.fromAgent || '—')} → ${escapeHtml(ev.toAgent || ev.agentName || '—')} <span class="subtitle">• ${escapeHtml(ts)}</span>`;
        }
        if (ev.eventType === 'status_changed') {
          return `<strong>Status</strong> • ${escapeHtml(ev.fromStatus || '—')} → ${escapeHtml(ev.toStatus || '—')} (${escapeHtml(ev.agentName || 'Agent')}) <span class="subtitle">• ${escapeHtml(ts)}</span>`;
        }
        if (ev.eventType === 'flagged') {
          return `<strong>🚩 Flagged</strong> • ${escapeHtml(ev.agentName || 'Coordinator')} <span class="subtitle">• ${escapeHtml(ts)}</span>`;
        }
        if (ev.eventType === 'unflagged') {
          return `<strong>Flag Cleared</strong> • ${escapeHtml(ev.agentName || 'Coordinator')} <span class="subtitle">• ${escapeHtml(ts)}</span>`;
        }
        if (ev.eventType === 'note_added') {
          return `<strong>💬 Note Added</strong> • ${escapeHtml(ev.agentName || 'Coordinator')}${ev.notePreview ? `: "${escapeHtml(ev.notePreview)}"` : ''} <span class="subtitle">• ${escapeHtml(ts)}</span>`;
        }
        return `<strong>${escapeHtml(ev.eventType || 'Event')}</strong> • ${escapeHtml(ev.agentName || '')} <span class="subtitle">• ${escapeHtml(ts)}</span>`;
      };
      if (window.LedgerDB && typeof window.LedgerDB.getAuditEventsByUuid === 'function') {
        const expectedUuid = rec.trackingUuid;
        window.LedgerDB.getAuditEventsByUuid(expectedUuid).then((evts) => {
          if (activeDetailTrackingUuid !== expectedUuid) return;
          const sortedEvts = [...(evts || [])].sort((a, b) => (Date.parse(b.timestamp || '') || 0) - (Date.parse(a.timestamp || '') || 0));
          auditEl.innerHTML = sortedEvts.length === 0
            ? '<div class="subtitle">No audit transitions recorded yet.</div>'
            : sortedEvts.map((ev) => `
                <div class="timeline-item">
                  ${formatAuditSummary(ev)}${ev.sourceFile ? `<br><span class="subtitle">${escapeHtml(ev.sourceFile)}</span>` : ''}
                </div>
              `).join('');
        }).catch(() => {
          if (activeDetailTrackingUuid === expectedUuid) {
            auditEl.innerHTML = '<div class="subtitle">Could not load audit history.</div>';
          }
        });
      } else {
        auditEl.innerHTML = '<div class="subtitle">No audit transitions recorded yet.</div>';
      }
    }

    document.getElementById('overlayFlaggedCheck').checked = Boolean(rec.flagged);
    document.getElementById('overlayNoteInput').value = '';
    document.getElementById('overlayNewTagInput').value = '';
    renderUnifiedDetailNotes(rec, ov);
    renderDraftActorNotes();
    renderDraftOverlayTags();
    document.getElementById('recordDetailModal').classList.add('open');
  }

  document.getElementById('ledgerTableBody')?.addEventListener('click', async (e) => {
    if (e.target.closest('#btnLoadMoreRows')) {
      ledgerVisibleLimit += TABLE_PAGE_SIZE;
      renderLedgerTable();
      return;
    }
    if (e.target.closest('#btnShowAllRows')) {
      ledgerVisibleLimit = Number.MAX_SAFE_INTEGER;
      renderLedgerTable();
      return;
    }
    const switchDayBtn = e.target.closest('[data-switch-day]');
    if (switchDayBtn && switchDayBtn.dataset.switchDay) {
      activeDayFilter = switchDayBtn.dataset.switchDay;
      ledgerVisibleLimit = TABLE_PAGE_SIZE;
      syncFilterControlsToDom();
      renderAll();
      return;
    }
    const adoptBtn = e.target.closest('#btnAdoptForeignLedger');
    if (adoptBtn && adoptBtn.dataset.ledgerId && rootDirHandle) {
      try {
        await window.LedgerSync.adoptLedgerId(rootDirHandle, actorIdentity, adoptBtn.dataset.ledgerId);
        await runSync({ forceFullRebuild: true });
      } catch (err) {
        showToast('Could not adopt Ledger ID: ' + err.message, 'danger');
      }
      return;
    }
    const btn = e.target.closest('.btn-inspect-rec');
    if (btn && btn.dataset.uuid) {
      openRecordDetailModal(btn.dataset.uuid, btn.dataset.compositeId || '');
    }
  });

  document.getElementById('overlayTagsChips')?.addEventListener('click', (e) => {
    const rm = e.target.closest('.tag-remove-btn');
    if (!rm) return;
    const idx = parseInt(rm.dataset.removeTagIdx, 10);
    if (!isNaN(idx)) {
      draftOverlayTags.splice(idx, 1);
      renderDraftOverlayTags();
    }
  });

  function addDraftTagFromInput() {
    const input = document.getElementById('overlayNewTagInput');
    const val = (input?.value || '').trim();
    if (!val) return;
    if (!draftOverlayTags.some((t) => t.toLowerCase() === val.toLowerCase())) {
      draftOverlayTags.push(val);
      renderDraftOverlayTags();
    }
    input.value = '';
  }

  document.getElementById('btnAddOverlayTag')?.addEventListener('click', addDraftTagFromInput);
  document.getElementById('overlayNewTagInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addDraftTagFromInput();
    }
  });

  document.getElementById('overlayStatusSelect')?.addEventListener('change', (e) => {
    updateModalStatusPreview(e.target.value, activeDetailRawStatus);
  });
  document.getElementById('btnResetOverlayStatus')?.addEventListener('click', () => {
    const sel = document.getElementById('overlayStatusSelect');
    if (sel) sel.value = activeDetailRawStatus;
    updateModalStatusPreview(activeDetailRawStatus, activeDetailRawStatus);
  });

  document.getElementById('overlayActorNotesChips')?.addEventListener('click', (e) => {
    const rm = e.target.closest('[data-remove-note-idx]');
    if (!rm) return;
    const idx = parseInt(rm.dataset.removeNoteIdx, 10);
    if (!isNaN(idx)) {
      draftActorLedgerNotes.splice(idx, 1);
      renderDraftActorNotes();
    }
  });

  async function saveCurrentOverlayFromModal({ closeAfter = true, appendFromInput = true } = {}) {
    if (!rootDirHandle || !activeDetailTrackingUuid) return;
    if (activeConnectionMode !== 'team-root') {
      showToast('Connect the parent Team Root folder (e.g., Trackers/) to save _Ledger/ overlays.', 'warning');
      return;
    }
    try {
      const currentRec = (activeDetailCompositeId ? allRecords.find((r) => r.compositeId === activeDetailCompositeId) : null) ||
        allRecords.find((r) => r.trackingUuid === activeDetailTrackingUuid) || {};
      const selectedStatus = document.getElementById('overlayStatusSelect')?.value || activeDetailRawStatus;
      const statusOverride = selectedStatus && selectedStatus !== activeDetailRawStatus ? selectedStatus : '';
      const noteEl = document.getElementById('overlayNoteInput');
      const appendNoteText = appendFromInput && noteEl ? noteEl.value.trim() : '';
      const savedOv = await window.LedgerSync.saveActorOverlay(rootDirHandle, activeManifest, actorIdentity, activeDetailTrackingUuid, {
        tags: draftOverlayTags,
        flagged: Boolean(document.getElementById('overlayFlaggedCheck').checked),
        ledgerNotes: draftActorLedgerNotes,
        appendNoteText,
        statusOverride,
        statusBase: activeDetailRawStatus,
        previousStatus: currentRec.status || activeDetailRawStatus,
        previousFlagged: Boolean(currentRec.flagged)
      });
      if (noteEl && appendNoteText) noteEl.value = '';
      await reloadFromIndexedDB();
      if (closeAfter) {
        document.getElementById('recordDetailModal').classList.remove('open');
        showToast('Saved ledger overlay & synced to _SharedQueue/.', 'success');
      } else {
        openRecordDetailModal(activeDetailTrackingUuid, activeDetailCompositeId);
        showToast('💬 Added timestamped note & synced to _SharedQueue/.', 'success');
      }
      return savedOv;
    } catch (err) {
      showToast('Could not save overlay: ' + err.message, 'danger');
    }
  }

  document.getElementById('btnAddOverlayNote')?.addEventListener('click', () => {
    const val = (document.getElementById('overlayNoteInput')?.value || '').trim();
    if (!val) return;
    saveCurrentOverlayFromModal({ closeAfter: false, appendFromInput: true });
  });

  document.getElementById('btnSaveOverlay')?.addEventListener('click', () => {
    saveCurrentOverlayFromModal({ closeAfter: true, appendFromInput: true });
  });

  document.getElementById('btnCloseRecordDetail')?.addEventListener('click', () => {
    document.getElementById('recordDetailModal').classList.remove('open');
  });

  ['recordDetailModal', 'actorIdentityModal'].forEach((modalId) => {
    const el = document.getElementById(modalId);
    el?.addEventListener('click', (e) => {
      if (e.target === el) el.classList.remove('open');
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    document.getElementById('recordDetailModal')?.classList.remove('open');
    document.getElementById('actorIdentityModal')?.classList.remove('open');
    closeMenus();
  });

  // --- Sync & Connection Lifecycle ---
  async function runSync({ forceFullRebuild = false, silent = false } = {}) {
    if (!rootDirHandle) return;
    if (syncInFlight) {
      pendingSyncRequest = {
        forceFullRebuild: Boolean((pendingSyncRequest && pendingSyncRequest.forceFullRebuild) || forceFullRebuild),
        silent: Boolean((pendingSyncRequest ? pendingSyncRequest.silent : true) && silent)
      };
      return;
    }

    syncInFlight = true;
    const syncBtn = document.getElementById('btnSyncNow');
    const rebuildBtn = document.getElementById('btnRebuildIdb');
    if (syncBtn) syncBtn.disabled = true;
    if (rebuildBtn) rebuildBtn.disabled = true;
    setSyncStatus('Syncing...', 'warning');

    try {
      const res = await window.LedgerSync.syncFromTeamRoot(rootDirHandle, actorIdentity, { forceFullRebuild });
      lastSyncResult = res;
      activeConnectionMode = res.connectionMode || 'team-root';
      activeManifest = res.manifest;

      const chip = document.getElementById('ledgerBindingChip');
      if (chip) {
        if (res.isTeamRoot) {
          const lid = activeManifest.ledgerId ? `${activeManifest.ledgerId.slice(0, 8)}...` : 'unbound';
          chip.textContent = `${activeManifest.ledgerName || 'Ledger'} (${lid})`;
          chip.title = 'Explicit Ledger Binding ID';
          chip.classList.add('bound');
        } else {
          chip.textContent = `Direct Scan: ${rootDirHandle.name}`;
          chip.title = 'Subfolder direct scan (read-only). Connect the parent Team Root folder (e.g., Trackers/) for _Ledger/ overlays and _SharedQueue/.';
          chip.classList.remove('bound');
        }
      }

      await reloadFromIndexedDB();
      document.getElementById('btnExportMenu').disabled = false;
      const pdfBtn = document.getElementById('btnExportAnalyticsPdf');
      if (pdfBtn) pdfBtn.disabled = allRecords.length === 0;

      const telemetryParts = [];
      if (res.mirrorsTotal > 0) telemetryParts.push(`${res.mirrorsTotal} mirror(s)`);
      if (res.workbooksTotal > 0) telemetryParts.push(`${res.workbooksTotal} workbook(s)`);
      if (telemetryParts.length === 0) telemetryParts.push('0 sources');
      telemetryParts.push(`${allRecords.length} records`);
      if (res.isTeamRoot) telemetryParts.push(`${queueItems.length} queued`);
      document.getElementById('statusTelemetry').textContent = telemetryParts.join(' • ');

      document.getElementById('statusLastSync').textContent =
        `Synced at ${new Date().toLocaleTimeString()}`;
      setSyncStatus(res.isTeamRoot ? `Synced: ${rootDirHandle.name}` : `Synced (Direct): ${rootDirHandle.name}`, 'ready');

      if (!silent) {
        const updatedCount = (res.mirrorsParsed || 0) + (res.workbooksParsed || 0);
        const cachedCount = (res.mirrorsSkippedUnchanged || 0) + (res.workbooksSkippedUnchanged || 0);
        let msg = `Synced ${allRecords.length} record(s) from ${res.mirrorsTotal || 0} mirror(s) & ${res.workbooksTotal || 0} workbook(s) (${updatedCount} updated, ${cachedCount} cached).`;
        if (res.isTeamRoot && res.sharedQueueError) {
          msg += ` Shared Queue write failed (${res.sharedQueueError}).`;
        } else if (res.isTeamRoot && res.sharedQueueWritten) {
          msg += ` Shared Queue: ${queueItems.length} item(s).`;
        }
        if (res.auditEventsAppended > 0) {
          msg += ` Logged ${res.auditEventsAppended} audit event(s).`;
        }
        if (res.claimsPruned > 0) {
          msg += ` Pruned ${res.claimsPruned} synced claim(s).`;
        }
        if (res.foreignLedgerSkipped > 0) {
          msg += ` ${res.foreignLedgerSkipped} skipped (Ledger ID mismatch).`;
        }
        if (res.workbooksFailed > 0) {
          msg += ` ${res.workbooksFailed} workbook(s) could not be read.`;
        }
        const hasIssues = Boolean(res.isTeamRoot && res.sharedQueueError) || res.foreignLedgerSkipped > 0 || res.workbooksFailed > 0;
        showToast(msg, hasIssues ? 'warning' : 'success');
      }
    } catch (err) {
      setSyncStatus('Sync Error', 'warning');
      showToast('Sync failed: ' + err.message, 'danger');
    } finally {
      syncInFlight = false;
      if (syncBtn) syncBtn.disabled = !rootDirHandle;
      if (rebuildBtn) rebuildBtn.disabled = !rootDirHandle;
      if (pendingSyncRequest) {
        const nextReq = pendingSyncRequest;
        pendingSyncRequest = null;
        await runSync(nextReq);
      }
    }
  }

  function scheduleAutoRefresh() {
    if (autoRefreshTimer) {
      clearInterval(autoRefreshTimer);
      autoRefreshTimer = null;
    }
    const sec = parseInt(document.getElementById('autoRefreshSelect')?.value || '180', 10);
    localStorage.setItem(AUTO_REFRESH_KEY, String(sec));
    if (sec > 0 && rootDirHandle) {
      autoRefreshTimer = setInterval(() => runSync({ silent: true }), sec * 1000);
    }
  }

  async function ensureActorNameOnFirstConnect() {
    if (actorIdentity.actorName) return;
    document.getElementById('actorNameInput').value = '';
    document.getElementById('actorUuidInput').value = actorIdentity.actorUuid;
    document.getElementById('actorIdentityModal').classList.add('open');
  }

  function updateConnectButtonState(handle) {
    const btn = document.getElementById('btnConnectRoot');
    if (!btn) return;
    if (handle && handle.name) {
      btn.textContent = `📂 ${handle.name}/`;
      btn.classList.remove('btn-primary');
      btn.classList.add('btn-connected');
      btn.title = `Connected working directory: ${handle.name}/ (click to switch folder)`;
    } else {
      btn.textContent = '📂 Connect Team Root';
      btn.classList.remove('btn-connected');
      btn.classList.add('btn-primary');
      btn.title = 'Connect Team Root directory';
    }
  }

  async function connectTeamRootHandle(handle) {
    const prevHandle = rootDirHandle || cachedRootHandle;
    let switchedFolder = false;
    if (prevHandle && handle && prevHandle !== handle && typeof prevHandle.isSameEntry === 'function') {
      try {
        switchedFolder = !(await prevHandle.isSameEntry(handle));
      } catch (_) {
        switchedFolder = true;
      }
    }
    rootDirHandle = handle;
    cachedRootHandle = handle;
    updateConnectButtonState(handle);
    await window.LedgerDB.setHandle('teamRootHandle', handle);
    document.getElementById('btnReconnectRoot').style.display = 'none';
    await runSync({ forceFullRebuild: switchedFolder });
    scheduleAutoRefresh();
    await ensureActorNameOnFirstConnect();
  }

  document.getElementById('btnConnectRoot')?.addEventListener('click', async () => {
    try {
      let handle;
      try {
        handle = await window.showDirectoryPicker({ mode: 'readwrite' });
      } catch (rwErr) {
        if (rwErr && rwErr.name === 'AbortError') throw rwErr;
        handle = await window.showDirectoryPicker({ mode: 'read' });
      }
      await connectTeamRootHandle(handle);
    } catch (err) {
      if (err.name !== 'AbortError') showToast(err.message, 'danger');
    }
  });

  document.getElementById('btnReconnectRoot')?.addEventListener('click', async () => {
    if (!cachedRootHandle) return;
    try {
      let perm = await cachedRootHandle.requestPermission({ mode: 'readwrite' }).catch(() => 'denied');
      if (perm !== 'granted') {
        perm = await cachedRootHandle.requestPermission({ mode: 'read' });
      }
      if (perm === 'granted') {
        await connectTeamRootHandle(cachedRootHandle);
      }
    } catch (err) {
      showToast(err.message, 'danger');
    }
  });

  document.getElementById('btnSyncNow')?.addEventListener('click', () => runSync());
  document.getElementById('btnRebuildIdb')?.addEventListener('click', () => {
    closeMenus();
    runSync({ forceFullRebuild: true });
  });
  document.getElementById('autoRefreshSelect')?.addEventListener('change', scheduleAutoRefresh);

  // --- Workspace Tab Switcher & Shared Request Queue Events ---
  function switchWorkspaceTab(tabName) {
    const valid = tabName === 'analytics' || tabName === 'queue' ? tabName : 'ledger';
    activeWorkspaceTab = valid;
    document.body.dataset.activeTab = valid;

    document.getElementById('tabLedgerView')?.classList.toggle('active', valid === 'ledger');
    document.getElementById('tabAnalyticsView')?.classList.toggle('active', valid === 'analytics');
    document.getElementById('tabQueueView')?.classList.toggle('active', valid === 'queue');

    const ledgerSec = document.getElementById('ledgerViewSection');
    const analyticsSec = document.getElementById('analyticsViewSection');
    const queueSec = document.getElementById('queueViewSection');
    if (ledgerSec) ledgerSec.style.display = valid === 'ledger' ? 'flex' : 'none';
    if (analyticsSec) analyticsSec.style.display = valid === 'analytics' ? 'flex' : 'none';
    if (queueSec) queueSec.style.display = valid === 'queue' ? 'flex' : 'none';

    syncFilterControlsToDom();
    if (valid === 'analytics') {
      renderFullAnalyticsPage();
    }
  }

  document.getElementById('tabLedgerView')?.addEventListener('click', () => switchWorkspaceTab('ledger'));
  document.getElementById('tabAnalyticsView')?.addEventListener('click', () => switchWorkspaceTab('analytics'));
  document.getElementById('tabQueueView')?.addEventListener('click', () => switchWorkspaceTab('queue'));
  document.getElementById('btnOpenFullAnalytics')?.addEventListener('click', () => switchWorkspaceTab('analytics'));
  document.getElementById('btnAnalyticsJumpToLedger')?.addEventListener('click', () => switchWorkspaceTab('ledger'));

  const qPostForm = document.getElementById('queuePostForm');
  document.getElementById('btnToggleQueuePostForm')?.addEventListener('click', () => {
    if (!rootDirHandle) return showToast('Connect Team Root first.', 'warning');
    if (activeConnectionMode !== 'team-root') {
      return showToast('Connect the parent Team Root folder (e.g., Trackers/) to post tickets to _SharedQueue/.', 'warning');
    }
    qPostForm.style.display = qPostForm.style.display === 'none' ? 'block' : 'none';
  });
  document.getElementById('btnCancelQueuePost')?.addEventListener('click', () => {
    qPostForm.reset();
    qPostForm.style.display = 'none';
  });
  qPostForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!rootDirHandle) return;
    if (activeConnectionMode !== 'team-root') {
      showToast('Connect the parent Team Root folder (e.g., Trackers/) to post tickets to _SharedQueue/.', 'warning');
      return;
    }
    try {
      await window.LedgerSync.publishSharedQueueItem(rootDirHandle, activeManifest, actorIdentity, {
        subject: document.getElementById('qSubject').value,
        ticketNumber: document.getElementById('qTicket').value,
        priority: document.getElementById('qPriority').value,
        brokerName: document.getElementById('qBroker').value,
        masterNumber: document.getElementById('qMaster').value,
        bidderNumber: document.getElementById('qBidder').value,
        requestedAction: document.getElementById('qAction').value,
        yardNumber: document.getElementById('qYard').value,
        lotNumbers: document.getElementById('qLots').value,
        notes: document.getElementById('qNotes').value
      });
      qPostForm.reset();
      qPostForm.style.display = 'none';
      await reloadFromIndexedDB();
      showToast('Published ticket to _SharedQueue/.', 'success');
    } catch (err) {
      showToast('Failed to publish ticket: ' + err.message, 'danger');
    }
  });

  document.getElementById('queueFilterSelect')?.addEventListener('change', renderQueueView);
  document.getElementById('queueSearchInput')?.addEventListener('input', renderQueueView);

  // --- Filters, KPI Cards, Charts, Sorting & Exports ---
  document.getElementById('kpiGrid')?.addEventListener('click', (e) => {
    const card = e.target.closest('.kpi-card[data-kpi]');
    if (!card) return;
    applyKpiFilterChoice(card.dataset.kpi || '__ALL__');
  });
  document.getElementById('btnToggleAnalyticsPanel')?.addEventListener('click', () => {
    analyticsPanelOpen = !analyticsPanelOpen;
    localStorage.setItem(CHARTS_OPEN_KEY, analyticsPanelOpen ? 'true' : 'false');
    renderAnalyticsCharts();
    updateAnalyticsCountPill();
  });
  const handleCompactChartDayActivation = (dayBtn) => {
    const targetDay = dayBtn?.dataset?.chartDay;
    if (!targetDay) return;
    const currentResolved = resolveTargetDayKey();
    activeDayFilter = currentResolved === targetDay ? '__ALL__' : targetDay;
    ledgerVisibleLimit = TABLE_PAGE_SIZE;
    syncFilterControlsToDom();
    renderAll();
  };

  document.getElementById('analyticsChartsGrid')?.addEventListener('click', (e) => {
    const kpiBtn = e.target.closest('[data-chart-kpi]');
    if (kpiBtn) {
      applyKpiFilterChoice(kpiBtn.dataset.chartKpi || '__ALL__');
      return;
    }
    const agentBtn = e.target.closest('[data-chart-agent]');
    if (agentBtn) {
      const sel = document.getElementById('filterAgentSelect');
      if (sel) {
        const targetAg = agentBtn.dataset.chartAgent || '__ALL__';
        sel.value = sel.value === targetAg ? '__ALL__' : targetAg;
        ledgerVisibleLimit = TABLE_PAGE_SIZE;
        syncFilterControlsToDom();
        renderAll();
      }
      return;
    }
    const catBtn = e.target.closest('[data-chart-cat]');
    if (catBtn) {
      const targetCat = catBtn.dataset.chartCat || '__ALL__';
      activeCategoryFilter = activeCategoryFilter === targetCat ? '__ALL__' : targetCat;
      ledgerVisibleLimit = TABLE_PAGE_SIZE;
      syncFilterControlsToDom();
      renderAll();
      return;
    }
    const dayBtn = e.target.closest('[data-chart-day]');
    if (dayBtn && dayBtn.dataset.chartDay) {
      handleCompactChartDayActivation(dayBtn);
    }
  });
  document.getElementById('analyticsChartsGrid')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const dayBtn = e.target.closest('[data-chart-day]');
    if (dayBtn) {
      e.preventDefault();
      handleCompactChartDayActivation(dayBtn);
    }
  });
  document.getElementById('filterDaySelect')?.addEventListener('change', (e) => {
    activeDayFilter = e.target.value || '__ALL__';
    ledgerVisibleLimit = TABLE_PAGE_SIZE;
    syncFilterControlsToDom();
    renderAll();
  });
  ['filterAgentSelect', 'filterWorkbookSelect', 'filterStatusSelect', 'filterTagSelect', 'chkFlaggedOnly', 'chkHideCompleted']
    .forEach((id) => document.getElementById(id)?.addEventListener('change', () => {
      if (id === 'chkFlaggedOnly') {
        const chk = document.getElementById('chkFlaggedOnly');
        if (chk && !chk.checked && activeKpiFilter === 'flagged') activeKpiFilter = '__ALL__';
      }
      ledgerVisibleLimit = TABLE_PAGE_SIZE;
      syncFilterControlsToDom();
      renderAll();
    }));
  document.getElementById('ledgerSearchInput')?.addEventListener('input', () => {
    ledgerVisibleLimit = TABLE_PAGE_SIZE;
    renderLedgerTable();
  });
  document.getElementById('categoryPillsBar')?.addEventListener('click', (e) => {
    const pill = e.target.closest('.cat-pill');
    if (!pill) return;
    activeCategoryFilter = pill.dataset.cat || '__ALL__';
    ledgerVisibleLimit = TABLE_PAGE_SIZE;
    syncFilterControlsToDom();
    renderAll();
  });
  document.getElementById('btnClearFilters')?.addEventListener('click', resetAllFilters);

  // --- Full-Page Analytics Controls & Chart Interactions ---
  document.getElementById('analyticsDaySelect')?.addEventListener('change', (e) => {
    activeDayFilter = e.target.value || '__ALL__';
    syncFilterControlsToDom();
    renderAll();
  });
  document.getElementById('analyticsAgentSelect')?.addEventListener('change', (e) => {
    const p = document.getElementById('filterAgentSelect');
    if (p) p.value = e.target.value || '__ALL__';
    renderAll();
  });
  document.getElementById('analyticsWorkbookSelect')?.addEventListener('change', (e) => {
    const p = document.getElementById('filterWorkbookSelect');
    if (p) p.value = e.target.value || '__ALL__';
    renderAll();
  });
  document.getElementById('analyticsStatusSelect')?.addEventListener('change', (e) => {
    const p = document.getElementById('filterStatusSelect');
    if (p) p.value = e.target.value || '__ALL__';
    renderAll();
  });
  document.getElementById('analyticsCategorySelect')?.addEventListener('change', (e) => {
    activeCategoryFilter = e.target.value || '__ALL__';
    renderAll();
  });
  document.getElementById('analyticsTrendRangeSelect')?.addEventListener('change', (e) => {
    const val = parseInt(e.target.value, 10);
    analyticsTrendLimit = isNaN(val) ? 14 : val;
    renderFullAnalyticsPage();
  });
  document.getElementById('analyticsAgentSortSelect')?.addEventListener('change', (e) => {
    analyticsAgentSort = e.target.value || 'open';
    renderFullAnalyticsPage();
  });
  document.getElementById('btnAnalyticsClearFilters')?.addEventListener('click', resetAllFilters);

  const handleAnalyticsDayActivation = (dayBtn) => {
    const targetDay = dayBtn?.dataset?.analyticsDay;
    if (!targetDay) return;
    const currentResolved = resolveTargetDayKey();
    activeDayFilter = currentResolved === targetDay ? '__ALL__' : targetDay;
    syncFilterControlsToDom();
    renderAll();
  };

  document.getElementById('analyticsPageBody')?.addEventListener('click', (e) => {
    const switchDayBtn = e.target.closest('[data-switch-day]');
    if (switchDayBtn && switchDayBtn.dataset.switchDay) {
      activeDayFilter = switchDayBtn.dataset.switchDay;
      syncFilterControlsToDom();
      renderAll();
      return;
    }
    const dayBtn = e.target.closest('[data-analytics-day]');
    if (dayBtn) {
      handleAnalyticsDayActivation(dayBtn);
      return;
    }
    const kpiBtn = e.target.closest('[data-analytics-kpi]');
    if (kpiBtn) {
      const kpiKey = kpiBtn.dataset.analyticsKpi || '__ALL__';
      if (kpiKey === '__ALL__') {
        const stSel = document.getElementById('filterStatusSelect');
        if (stSel) stSel.value = '__ALL__';
      }
      applyKpiFilterChoice(kpiKey);
      return;
    }
    const statusBtn = e.target.closest('[data-analytics-status]');
    if (statusBtn) {
      const sel = document.getElementById('filterStatusSelect');
      if (sel) {
        const target = statusBtn.dataset.analyticsStatus || '__ALL__';
        sel.value = sel.value === target ? '__ALL__' : target;
        syncFilterControlsToDom();
        renderAll();
      }
      return;
    }
    const wbBtn = e.target.closest('[data-analytics-workbook]');
    if (wbBtn) {
      const sel = document.getElementById('filterWorkbookSelect');
      if (sel) {
        const target = wbBtn.dataset.analyticsWorkbook || '__ALL__';
        sel.value = sel.value === target ? '__ALL__' : target;
        syncFilterControlsToDom();
        renderAll();
      }
      return;
    }
    const agBtn = e.target.closest('[data-analytics-agent]');
    if (agBtn) {
      const sel = document.getElementById('filterAgentSelect');
      if (sel) {
        const target = agBtn.dataset.analyticsAgent || '__ALL__';
        sel.value = sel.value === target ? '__ALL__' : target;
        syncFilterControlsToDom();
        renderAll();
      }
      return;
    }
    const catBtn = e.target.closest('[data-analytics-cat]');
    if (catBtn) {
      const target = catBtn.dataset.analyticsCat || '__ALL__';
      activeCategoryFilter = activeCategoryFilter === target ? '__ALL__' : target;
      syncFilterControlsToDom();
      renderAll();
    }
  });

  document.getElementById('analyticsPageBody')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const dayBtn = e.target.closest('[data-analytics-day]');
    if (dayBtn) {
      e.preventDefault();
      handleAnalyticsDayActivation(dayBtn);
    }
  });
  document.getElementById('ledgerTableHead')?.addEventListener('click', (e) => {
    const th = e.target.closest('th.sortable');
    if (!th || !th.dataset.sort) return;
    if (sortState.field === th.dataset.sort) {
      sortState.dir = sortState.dir === 'asc' ? 'desc' : 'asc';
    } else {
      sortState = { field: th.dataset.sort, dir: 'asc' };
    }
    renderLedgerTable();
  });

  const exportIncludeMeta = () => Boolean(document.getElementById('chkExportIncludeMeta')?.checked);
  document.getElementById('btnExportFilteredCsv')?.addEventListener('click', () => {
    closeMenus();
    if (!window.LedgerExport.exportCsv(getFilteredRecords(), overlaysMap, { scopeSlug: 'filtered', includeMeta: exportIncludeMeta() })) {
      showToast('No filtered rows to export.', 'warning');
    }
  });
  document.getElementById('btnExportFullCsv')?.addEventListener('click', () => {
    closeMenus();
    if (!window.LedgerExport.exportCsv(allRecords, overlaysMap, { scopeSlug: 'full-ledger', includeMeta: exportIncludeMeta() })) {
      showToast('No records to export.', 'warning');
    }
  });
  document.getElementById('btnExportFilteredXlsx')?.addEventListener('click', async () => {
    closeMenus();
    try {
      await window.LedgerExport.exportXlsx(getFilteredRecords(), overlaysMap, { scopeSlug: 'filtered', includeMeta: exportIncludeMeta() });
    } catch (err) {
      showToast(err.message, 'danger');
    }
  });
  document.getElementById('btnExportFullXlsx')?.addEventListener('click', async () => {
    closeMenus();
    try {
      await window.LedgerExport.exportXlsx(allRecords, overlaysMap, { scopeSlug: 'full-ledger', includeMeta: exportIncludeMeta() });
    } catch (err) {
      showToast(err.message, 'danger');
    }
  });

  function triggerAnalyticsPdfExport() {
    closeMenus();
    if (allRecords.length === 0) {
      showToast('No synced records available to export.', 'warning');
      return;
    }
    const prevTab = activeWorkspaceTab;
    const daySlug = activeDayFilter === '__TODAY__'
      ? 'today'
      : (activeDayFilter === '__ALL__' ? 'all-days' : formatDateKeyMmDdYyyy(resolveTargetDayKey()));
    const ag = document.getElementById('filterAgentSelect')?.value || '__ALL__';
    const scopeSlug = ag !== '__ALL__' ? `${daySlug}-${ag}` : daySlug;

    window.LedgerExport.exportAnalyticsPdf({
      scopeSlug,
      onBeforePrint: () => {
        if (prevTab !== 'analytics') {
          switchWorkspaceTab('analytics');
        } else {
          renderFullAnalyticsPage();
        }
      },
      onAfterPrint: () => {
        if (prevTab !== 'analytics') {
          switchWorkspaceTab(prevTab);
        }
      }
    });
  }

  document.getElementById('btnExportAnalyticsPdf')?.addEventListener('click', triggerAnalyticsPdfExport);
  document.getElementById('btnExportAnalyticsPdfMenu')?.addEventListener('click', triggerAnalyticsPdfExport);
  window.addEventListener('beforeprint', () => {
    if (activeWorkspaceTab === 'analytics') renderFullAnalyticsPage();
  });

  // --- Actor Identity Modal ---
  document.getElementById('btnActorIdentity')?.addEventListener('click', () => {
    closeMenus();
    document.getElementById('actorNameInput').value = actorIdentity.actorName || '';
    document.getElementById('actorUuidInput').value = actorIdentity.actorUuid || '';
    document.getElementById('actorIdentityModal').classList.add('open');
  });
  document.getElementById('btnCloseActorIdentity')?.addEventListener('click', () => {
    document.getElementById('actorIdentityModal').classList.remove('open');
  });
  document.getElementById('actorIdentityForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    saveActorIdentity({ actorName: document.getElementById('actorNameInput').value });
    document.getElementById('actorIdentityModal').classList.remove('open');
    showToast(`Saved Actor Identity: ${actorIdentity.actorName}`, 'success');
  });

  // --- PWA Update Available Toast & Cache-Busting Reload ---
  let pendingUpdateWorker = null;
  let userClickedReload = false;
  let reloadingForUpdate = false;

  function cleanReloadQueryParam() {
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('_reload')) {
        url.searchParams.delete('_reload');
        if (window.history && typeof window.history.replaceState === 'function') {
          window.history.replaceState(null, '', url.pathname + url.search + url.hash);
        }
      }
    } catch (_) { /* ignore */ }
  }

  async function reloadWithCacheBuster() {
    if (reloadingForUpdate) return;
    reloadingForUpdate = true;
    try {
      if (typeof caches !== 'undefined' && typeof caches.keys === 'function') {
        const keys = await caches.keys();
        await Promise.all(
          keys
            .filter((k) => /^ledger-ui-/i.test(k))
            .map((k) => caches.delete(k).catch(() => {}))
        );
      }
    } catch (_) { /* ignore cache cleanup errors */ }

    try {
      const url = new URL(window.location.href);
      url.searchParams.set('_reload', String(Date.now()));
      window.location.replace(url.toString());
    } catch (_) {
      window.location.reload();
    }
  }

  function showUpdateAvailableToast(waitingWorker) {
    if (waitingWorker) pendingUpdateWorker = waitingWorker;
    const container = document.getElementById('toastContainer');
    if (!container || document.getElementById('updateAvailableToast')) return;

    const div = document.createElement('div');
    div.id = 'updateAvailableToast';
    div.className = 'toast toast-update';
    div.setAttribute('role', 'status');
    div.innerHTML = `
      <div class="toast-update-msg">
        <strong>✨ Update Available</strong>
        <span>A newer version of LedgerUI is ready to load.</span>
      </div>
      <div class="toast-update-actions">
        <button type="button" id="btnReloadForUpdate" class="btn-primary btn-sm">🔄 Reload</button>
        <button type="button" id="btnDismissUpdateToast" class="btn-secondary btn-sm" title="Dismiss">Later</button>
      </div>
    `;
    container.appendChild(div);

    div.querySelector('#btnReloadForUpdate')?.addEventListener('click', (e) => {
      userClickedReload = true;
      const btn = e.currentTarget;
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Reloading...';
      }
      if (pendingUpdateWorker) {
        try {
          pendingUpdateWorker.postMessage({ type: 'SKIP_WAITING' });
        } catch (_) { /* fallback below */ }
        setTimeout(() => reloadWithCacheBuster(), 1200);
      } else {
        reloadWithCacheBuster();
      }
    });

    div.querySelector('#btnDismissUpdateToast')?.addEventListener('click', () => {
      div.remove();
    });
  }

  function registerServiceWorkerUpdates() {
    if (
      !('serviceWorker' in navigator) ||
      !(location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')
    ) {
      return;
    }

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (userClickedReload) {
        reloadWithCacheBuster();
      }
    });

    const wireRegistration = (reg) => {
      if (!reg) return;
      if (reg.waiting && navigator.serviceWorker.controller) {
        showUpdateAvailableToast(reg.waiting);
      }
      reg.addEventListener('updatefound', () => {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            showUpdateAvailableToast(reg.waiting || installing);
          }
        });
      });

      const checkForUpdate = () => {
        if (typeof reg.update === 'function') reg.update().catch(() => {});
      };
      checkForUpdate();
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') checkForUpdate();
      });
      setInterval(checkForUpdate, 15 * 60 * 1000);
    };

    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then(wireRegistration)
      .catch(() => {});
  }

  // --- Startup Boot ---
  (async () => {
    cleanReloadQueryParam();
    document.body.dataset.activeTab = activeWorkspaceTab;
    saveActorIdentity({});
    const savedRefresh = localStorage.getItem(AUTO_REFRESH_KEY);
    if (savedRefresh && document.getElementById('autoRefreshSelect')) {
      document.getElementById('autoRefreshSelect').value = savedRefresh;
    }

    // Hydrate cached records from IndexedDB immediately even before reconnecting folder
    await reloadFromIndexedDB();

    const savedRoot = await window.LedgerDB.getHandle('teamRootHandle').catch(() => null);
    if (savedRoot) {
      cachedRootHandle = savedRoot;
      const perm = await savedRoot.queryPermission({ mode: 'readwrite' }).catch(() => 'prompt');
      if (perm === 'granted') {
        await connectTeamRootHandle(savedRoot);
      } else {
        const btnRec = document.getElementById('btnReconnectRoot');
        if (btnRec) {
          btnRec.textContent = `🔄 Reconnect (${savedRoot.name})`;
          btnRec.style.display = 'inline-block';
        }
      }
    }

    registerServiceWorkerUpdates();
  })();
})();
