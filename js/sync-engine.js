// ============================================================================
// sync-engine.js — Multi-Folder JSON & .xlsx Ingestion, _SharedQueue & _Ledger I/O
// ============================================================================
(() => {
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const PARSER_VERSION = 9;

  const KNOWN_STATUS_RE = /^(new|pending|in\s*progress|waiting(?:\s+on\s+[a-z0-9\s/_-]+)?|on\s*hold|overdue|escalated|complete|completed|closed|done|resolved|open|active|cancelled|canceled)$/i;
  const DATE_PREFIX_STRIP_RE = /^\[\d{1,2}[-/]\d{1,2}[-/]\d{2,4}(?:\s+\d{1,2}:\d{2}(?:\s*[AP]M)?)?\]\s*/i;
  const TIMESTAMPED_PROSE_RE = /^\[\d{1,2}[-/]\d{1,2}[-/]\d{2,4}\s+\d{1,2}:\d{2}/i;

  const SKIP_DIR_RE = /^(_backups|backups|_state|_config|_ledger|_sharedqueue|_templates|templates|_inbox|_archive|archive|node_modules|\..+)$/i;
  const VIEW_ONLY_DIR_RE = /^_?view[\s_-]*only(?:[\s_-]*json)?$/i;
  const VIEW_ONLY_ROOT_RE = /^_?view[\s_-]*only(?:\s*(?:json|trackers?|workbooks?|copies|files))?$/i;
  const VIEW_ONLY_SEG_RE = /\bview[\s_-]*only\b|^_viewonly/i;
  const AGENTS_DIR_RE = /^agents?$/i;
  const SYSTEM_JSON_RE = /^(ledger-manifest|trackerui-config|state_.*|overlays_.*|shared-queue)\.json$/i;
  const TEAM_ROOT_MARKER_DIRS = new Set(['_config', '_viewonly_json', '_sharedqueue', '_ledger', 'agents']);

  function generateUuid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID().toLowerCase();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function slugifyFallback(str, maxLen = 64) {
    return String(str || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, maxLen)
      .replace(/-+$/g, '');
  }

  function stableHashFallback(input) {
    const str = String(input || '');
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 ^= ch;
      h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 ^= ch + (i & 0xff);
      h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    }
    return `rec-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
  }

  function normalizeAgentSlug(name) {
    if (window.LedgerXlsxParser && typeof window.LedgerXlsxParser.normalizeAgentSlug === 'function') {
      return window.LedgerXlsxParser.normalizeAgentSlug(name);
    }
    return slugifyFallback(name, 48) || 'unnamed-agent';
  }

  function normalizeWorkbookSlug(nameOrSlug) {
    if (window.LedgerXlsxParser && typeof window.LedgerXlsxParser.normalizeWorkbookSlug === 'function') {
      return window.LedgerXlsxParser.normalizeWorkbookSlug(nameOrSlug);
    }
    return slugifyFallback(String(nameOrSlug || '').replace(/\.xlsx?$/i, ''), 64) || 'workbook';
  }

  function stripAgentPrefixFromSlug(workbookSlug, agentSlug) {
    if (window.LedgerXlsxParser && typeof window.LedgerXlsxParser.stripAgentPrefixFromSlug === 'function') {
      return window.LedgerXlsxParser.stripAgentPrefixFromSlug(workbookSlug, agentSlug);
    }
    const wb = String(workbookSlug || '');
    const ag = String(agentSlug || '');
    if (!ag || ag === 'unnamed-agent') return wb;
    if (wb === ag || wb === `${ag}s` || wb === `${ag}es`) return 'workbook';
    if (wb.startsWith(`${ag}-`)) return wb.slice(ag.length + 1) || 'workbook';
    if (wb.startsWith(`${ag}s-`)) return wb.slice(ag.length + 2) || 'workbook';
    if (wb.startsWith(`${ag}es-`)) return wb.slice(ag.length + 3) || 'workbook';
    return wb;
  }

  function areSameAgentIdentity(nameA, nameB) {
    if (window.LedgerXlsxParser && typeof window.LedgerXlsxParser.areSameAgentIdentity === 'function') {
      return window.LedgerXlsxParser.areSameAgentIdentity(nameA, nameB);
    }
    const slugA = normalizeAgentSlug(nameA);
    const slugB = normalizeAgentSlug(nameB);
    if (!slugA || !slugB || slugA === 'unnamed-agent' || slugB === 'unnamed-agent') return false;
    if (slugA === slugB) return true;
    const wA = slugA.split('-').filter(Boolean);
    const wB = slugB.split('-').filter(Boolean);
    const sameStem = (x, y) => {
      const shorter = x.length <= y.length ? x : y;
      return shorter.length >= 3 && (x === y || `${x}s` === y || `${y}s` === x || `${x}es` === y || `${y}es` === x);
    };
    if (wA.length === 1 && wB.length === 1) return sameStem(wA[0], wB[0]);
    if (wA.length === 1 && wB.length >= 2 && wA[0].length >= 3) return sameStem(wA[0], wB[0]);
    if (wB.length === 1 && wA.length >= 2 && wB[0].length >= 3) return sameStem(wB[0], wA[0]);
    return false;
  }

  function isValidConfiguredAgentName(name) {
    if (window.LedgerXlsxParser && typeof window.LedgerXlsxParser.isValidConfiguredAgentName === 'function') {
      return window.LedgerXlsxParser.isValidConfiguredAgentName(name);
    }
    const s = String(name || '').replace(/\s+/g, ' ').trim();
    return Boolean(s && !/^(?:unnamed(?:\s+agent)?|default(?:\s+agent)?|agent(?:\s+name)?|your\s+name|enter\s+name|unknown|none|n\/a|null|undefined|template|tracker|tbd)$/i.test(s));
  }

  function formatUniformTimestamp(dateInput = new Date(), overrideDateTab = '') {
    if (window.LedgerXlsxParser && typeof window.LedgerXlsxParser.formatUniformTimestamp === 'function') {
      return window.LedgerXlsxParser.formatUniformTimestamp(dateInput, overrideDateTab);
    }
    const dt = dateInput instanceof Date ? dateInput : new Date(dateInput || Date.now());
    const validDt = Number.isNaN(dt.getTime()) ? new Date() : dt;
    const mm = String(validDt.getMonth() + 1).padStart(2, '0');
    const dd = String(validDt.getDate()).padStart(2, '0');
    const yyyy = String(validDt.getFullYear());
    const h24 = validDt.getHours();
    const ampm = h24 >= 12 ? 'PM' : 'AM';
    const h12 = h24 % 12 || 12;
    return `${mm}-${dd}-${yyyy} ${String(h12).padStart(2, '0')}:${String(validDt.getMinutes()).padStart(2, '0')} ${ampm}`;
  }

  function normalizeUniformNoteLine(rawLine, dateLabel = '') {
    if (window.LedgerXlsxParser && typeof window.LedgerXlsxParser.normalizeNoteTimestampLine === 'function') {
      return window.LedgerXlsxParser.normalizeNoteTimestampLine(rawLine, dateLabel);
    }
    const clean = String(rawLine || '').trim();
    if (!clean) return '';
    return clean.startsWith('[') ? clean : (dateLabel ? `[${dateLabel}] ${clean}` : clean);
  }

  function normalizeNotesBlock(rawNotes, dateLabel = '') {
    const raw = String(rawNotes || '').trim();
    if (!raw) return '';
    return raw.split(/\r?\n/).map((l) => normalizeUniformNoteLine(l, dateLabel)).filter(Boolean).join('\n');
  }

  function normalizeActorLedgerNotes(ov, fallbackAuthorName = 'Coordinator', fallbackAuthorUuid = '', fallbackTs = '') {
    const out = [];
    const seenIds = new Set();
    const addEntry = (raw) => {
      if (!raw) return;
      if (typeof raw === 'string') {
        const cleanLine = raw.trim();
        if (!cleanLine) return;
        const parsed = window.LedgerXlsxParser && typeof window.LedgerXlsxParser.parseUniformNoteLine === 'function'
          ? window.LedgerXlsxParser.parseUniformNoteLine(cleanLine)
          : null;
        let text = parsed ? parsed.coreText : cleanLine;
        let authorName = fallbackAuthorName || 'Coordinator';
        const authM = text.match(/^\(([^)]{1,60})\)\s+(.*)$/);
        if (authM) {
          authorName = authM[1].trim();
          text = authM[2].trim();
        }
        if (!text) return;
        const ts = fallbackTs || new Date().toISOString();
        const formattedStamp = (parsed && parsed.canonicalStamp) || formatUniformTimestamp(ts);
        const noteId = `note-${stableHashFallback(`${fallbackAuthorUuid}|${text}|${formattedStamp}`).replace(/^rec-/, '').slice(0, 12)}`;
        if (seenIds.has(noteId)) return;
        seenIds.add(noteId);
        out.push({
          noteId,
          timestamp: ts,
          formattedStamp,
          authorUuid: String(fallbackAuthorUuid || '').toLowerCase(),
          authorName,
          text
        });
        return;
      }
      const text = String(raw.text || '').trim();
      if (!text) return;
      const ts = String(raw.timestamp || fallbackTs || new Date().toISOString()).trim();
      const formattedStamp = String(raw.formattedStamp || '').trim() || formatUniformTimestamp(ts);
      const noteId = String(raw.noteId || '').trim() ||
        `note-${stableHashFallback(`${raw.authorUuid || fallbackAuthorUuid}|${ts}|${text}`).replace(/^rec-/, '').slice(0, 12)}`;
      if (seenIds.has(noteId)) return;
      seenIds.add(noteId);
      out.push({
        noteId,
        timestamp: ts,
        formattedStamp,
        authorUuid: String(raw.authorUuid || fallbackAuthorUuid || '').toLowerCase(),
        authorName: String(raw.authorName || fallbackAuthorName || 'Coordinator').trim() || 'Coordinator',
        text
      });
    };

    if (ov && Array.isArray(ov.ledgerNotes)) {
      ov.ledgerNotes.forEach(addEntry);
    } else if (ov && ov.ledgerNote) {
      String(ov.ledgerNote).split(/\r?\n/).forEach(addEntry);
    }
    out.sort((a, b) => (Date.parse(a.timestamp || '') || 0) - (Date.parse(b.timestamp || '') || 0));
    return out;
  }

  function formatLedgerNoteEntryLine(entry) {
    if (!entry || !entry.text) return '';
    const stamp = entry.formattedStamp || formatUniformTimestamp(entry.timestamp || Date.now());
    const author = String(entry.authorName || '').trim();
    const txt = String(entry.text || '').trim();
    if (!author || txt.startsWith(`(${author})`)) return `[${stamp}] ${txt}`;
    return `[${stamp}] (${author}) ${txt}`;
  }

  function mergeOverlayByActorMap(trackingUuid, byActor) {
    const actors = Object.entries(byActor || {}).map(([uuid, obj]) => ({ ...obj, _actorUuid: uuid }));
    actors.sort((a, b) => (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0));

    const tagSet = new Set();
    actors.forEach((a) => (a.tags || []).forEach((t) => tagSet.add(t)));
    const latest = actors[0] || {};

    const flagActors = actors
      .filter((a) => a && a.flagUpdatedAt)
      .sort((a, b) => (Date.parse(b.flagUpdatedAt || '') || 0) - (Date.parse(a.flagUpdatedAt || '') || 0));
    const topFlagActor = flagActors[0] || null;
    const flagged = topFlagActor ? Boolean(topFlagActor.flagged) : actors.some((a) => Boolean(a && a.flagged));
    const flagUpdatedAt = topFlagActor ? String(topFlagActor.flagUpdatedAt || '') : '';
    const flaggedBy = topFlagActor ? String(topFlagActor.flaggedBy || topFlagActor.actorName || '') : '';

    const statusActors = actors
      .filter((a) => a && a.statusUpdatedAt)
      .sort((a, b) => (Date.parse(b.statusUpdatedAt || '') || 0) - (Date.parse(a.statusUpdatedAt || '') || 0));
    const topStatusActor = statusActors[0] || null;
    const statusOverride = topStatusActor ? String(topStatusActor.statusOverride || '').trim() : '';
    const statusBase = topStatusActor ? String(topStatusActor.statusBase || '').trim() : '';
    const statusUpdatedAt = topStatusActor ? String(topStatusActor.statusUpdatedAt || '') : '';
    const statusUpdatedBy = topStatusActor ? String(topStatusActor.statusUpdatedBy || topStatusActor.actorName || '') : '';

    const notesById = new Map();
    actors.forEach((a) => {
      const entries = normalizeActorLedgerNotes(a, a.actorName || 'Coordinator', a._actorUuid || '', a.noteUpdatedAt || a.updatedAt || '');
      entries.forEach((en) => {
        if (!notesById.has(en.noteId)) {
          notesById.set(en.noteId, en);
        }
      });
    });
    const ledgerNotes = Array.from(notesById.values()).sort(
      (a, b) => (Date.parse(a.timestamp || '') || 0) - (Date.parse(b.timestamp || '') || 0)
    );
    const noteUpdatedAt = ledgerNotes.reduce((maxIso, n) => {
      return (!maxIso || (Date.parse(n.timestamp || '') || 0) > (Date.parse(maxIso) || 0)) ? n.timestamp : maxIso;
    }, '');
    const mergedLedgerNote = ledgerNotes.map(formatLedgerNoteEntryLine).filter(Boolean).join('\n');

    return {
      trackingUuid,
      tags: Array.from(tagSet),
      flagged,
      flagUpdatedAt,
      flaggedBy,
      statusOverride,
      statusBase,
      statusUpdatedAt,
      statusUpdatedBy,
      ledgerNotes,
      ledgerNote: mergedLedgerNote,
      noteUpdatedAt,
      updatedAt: latest.updatedAt || '',
      byActor: byActor || {}
    };
  }

  function resolveEffectiveOverlayState(rec, ov) {
    const rawStatus = String((rec && rec.status) || 'Pending').trim() || 'Pending';
    const rawOverdue = !isDoneStatus(rawStatus) && (Boolean(rec && rec.isOverdue) || /overdue/i.test(rawStatus));

    let effectiveStatus = rawStatus;
    let effectiveIsOverdue = rawOverdue;
    let hasStatusOverride = false;

    if (ov && ov.statusOverride) {
      const recExpMs = Date.parse((rec && rec.exportedAt) || '') || 0;
      const ovStatusMs = Date.parse(ov.statusUpdatedAt || '') || 0;
      const agentChangedSinceOverride = Boolean(
        recExpMs > 0 &&
        ovStatusMs > 0 &&
        recExpMs > ovStatusMs &&
        ov.statusBase &&
        rawStatus.toLowerCase() !== String(ov.statusBase).toLowerCase()
      );
      if (!agentChangedSinceOverride) {
        hasStatusOverride = true;
        effectiveStatus = ov.statusOverride;
        effectiveIsOverdue = !isDoneStatus(effectiveStatus) &&
          (/overdue/i.test(effectiveStatus) || (effectiveStatus.toLowerCase() === rawStatus.toLowerCase() && rawOverdue));
      }
    }

    const ovFlagMs = Date.parse((ov && ov.flagUpdatedAt) || '') || 0;
    const recFlagMs = Date.parse((rec && rec.flagUpdatedAt) || '') || 0;
    let effectiveFlagged = false;
    let effectiveFlagUpdatedAt = '';
    let effectiveFlaggedBy = '';

    if (ovFlagMs > 0 && recFlagMs > 0) {
      if (ovFlagMs >= recFlagMs) {
        effectiveFlagged = Boolean(ov.flagged);
        effectiveFlagUpdatedAt = String(ov.flagUpdatedAt || '');
        effectiveFlaggedBy = String(ov.flaggedBy || '');
      } else {
        effectiveFlagged = Boolean(rec.flagged);
        effectiveFlagUpdatedAt = String(rec.flagUpdatedAt || '');
        effectiveFlaggedBy = String(rec.flaggedBy || rec.agentName || '');
      }
    } else if (ovFlagMs > 0) {
      effectiveFlagged = Boolean(ov.flagged);
      effectiveFlagUpdatedAt = String(ov.flagUpdatedAt || '');
      effectiveFlaggedBy = String(ov.flaggedBy || '');
    } else if (recFlagMs > 0) {
      effectiveFlagged = Boolean(rec.flagged);
      effectiveFlagUpdatedAt = String(rec.flagUpdatedAt || '');
      effectiveFlaggedBy = String(rec.flaggedBy || rec.agentName || '');
    } else {
      effectiveFlagged = Boolean((ov && ov.flagged) || (rec && rec.flagged));
      effectiveFlagUpdatedAt = '';
      effectiveFlaggedBy = (ov && ov.flagged && ov.flaggedBy) || (rec && rec.flagged && (rec.flaggedBy || rec.agentName)) || '';
    }

    return {
      effectiveStatus,
      effectiveIsOverdue,
      effectiveFlagged,
      effectiveFlagUpdatedAt,
      effectiveFlaggedBy,
      hasStatusOverride
    };
  }

  function makeDedupKey(agentName, workbookSlugOrFileName) {
    const agentSlug = normalizeAgentSlug(agentName);
    const wbSlug = normalizeWorkbookSlug(workbookSlugOrFileName);
    return {
      agentSlug,
      workbookSlug: wbSlug,
      dedupKey: `${agentSlug}::${stripAgentPrefixFromSlug(wbSlug, agentSlug)}`
    };
  }

  async function ensureSubDir(parentHandle, name, create = false) {
    try {
      return await parentHandle.getDirectoryHandle(name, { create });
    } catch (_) {
      return null;
    }
  }

  async function detectConnectionMode(rootHandle) {
    const rootName = String(rootHandle && rootHandle.name ? rootHandle.name : '').trim();

    let hasAgentsSubdir = false;
    let hasTeamRootMarker = false;
    let hasChildSubdir = false;
    let hasDirectWorkbookOrMirror = false;

    try {
      for await (const entry of rootHandle.values()) {
        if (entry.kind === 'directory') {
          const lower = entry.name.toLowerCase();
          if (AGENTS_DIR_RE.test(entry.name)) hasAgentsSubdir = true;
          if (
            TEAM_ROOT_MARKER_DIRS.has(lower) ||
            VIEW_ONLY_DIR_RE.test(entry.name) ||
            VIEW_ONLY_SEG_RE.test(entry.name)
          ) {
            hasTeamRootMarker = true;
          }
          if (!SKIP_DIR_RE.test(entry.name)) {
            hasChildSubdir = true;
          }
        } else if (entry.kind === 'file') {
          if (
            (/\.xlsx$/i.test(entry.name) && !/^~\$/.test(entry.name) && !/^\./.test(entry.name)) ||
            /^mirror_.*\.json$/i.test(entry.name)
          ) {
            hasDirectWorkbookOrMirror = true;
          }
        }
      }
    } catch (_) { /* fallback safely */ }

    if (VIEW_ONLY_ROOT_RE.test(rootName) && !hasTeamRootMarker && !hasAgentsSubdir) {
      return 'view-only-folder';
    }
    if (AGENTS_DIR_RE.test(rootName) && !hasAgentsSubdir && !hasTeamRootMarker) {
      return 'agents-folder';
    }
    if (hasTeamRootMarker || hasChildSubdir || /^trackers?$/i.test(rootName) || !hasDirectWorkbookOrMirror) {
      return 'team-root';
    }
    return 'direct-folder';
  }

  async function discoverSources(rootHandle, connectionMode, maxDepth = 4) {
    const jsonMirrors = [];
    const xlsxFiles = [];

    async function walk(dirHandle, pathSegments, depth) {
      if (depth > maxDepth) return;
      const inViewOnlyDir =
        connectionMode === 'view-only-folder' ||
        pathSegments.some((seg) => VIEW_ONLY_DIR_RE.test(seg) || VIEW_ONLY_SEG_RE.test(seg));

      let entries;
      try {
        entries = [];
        for await (const entry of dirHandle.values()) {
          entries.push(entry);
        }
      } catch (_) {
        return;
      }

      for (const entry of entries) {
        const name = entry.name || '';
        if (entry.kind === 'directory') {
          if (SKIP_DIR_RE.test(name)) continue;
          await walk(entry, [...pathSegments, name], depth + 1);
        } else if (entry.kind === 'file') {
          const sourcePath = [...pathSegments, name].join('/');

          if (/\.json$/i.test(name) && !SYSTEM_JSON_RE.test(name)) {
            if (/^mirror_.*\.json$/i.test(name) || inViewOnlyDir) {
              jsonMirrors.push({
                entry,
                fileName: name,
                sourcePath,
                pathSegments: [...pathSegments]
              });
            }
          } else if (
            /\.xlsx$/i.test(name) &&
            !/^~\$/.test(name) &&
            !/^\./.test(name) &&
            !/^LedgerUI_.*\.xlsx$/i.test(name)
          ) {
            const isViewOnlyCopy =
              inViewOnlyDir ||
              (window.LedgerXlsxParser && window.LedgerXlsxParser.isViewOnlyFileName(name)) ||
              /(\(|\[|\b|[-_])view[\s_-]*only(\)|\]|\b|[-_])/i.test(name);

            const inferred =
              window.LedgerXlsxParser && typeof window.LedgerXlsxParser.inferAgentFromPath === 'function'
                ? window.LedgerXlsxParser.inferAgentFromPath(name, pathSegments)
                : {
                    agentName: pathSegments[pathSegments.length - 1] || 'Unnamed Agent',
                    ...makeDedupKey(pathSegments[pathSegments.length - 1] || 'Unnamed Agent', name)
                  };

            xlsxFiles.push({
              entry,
              fileName: name,
              sourcePath,
              pathSegments: [...pathSegments],
              isViewOnlyCopy,
              workbookSlug: inferred.workbookSlug,
              inferredAgentName: inferred.agentName,
              agentSlug: inferred.agentSlug,
              dedupKey: inferred.dedupKey
            });
          }
        }
      }
    }

    await walk(rootHandle, [], 0);
    return { jsonMirrors, xlsxFiles };
  }

  async function readExistingLedgerManifest(rootHandle) {
    const cfgDir = await ensureSubDir(rootHandle, '_Config', false);
    if (!cfgDir) return null;
    try {
      const fh = await cfgDir.getFileHandle('ledger-manifest.json', { create: false });
      const parsed = JSON.parse(await (await fh.getFile()).text());
      if (parsed && UUID_RE.test(String(parsed.ledgerId || '').trim())) {
        return parsed;
      }
    } catch (_) { /* missing or unreadable */ }
    return null;
  }

  async function readTrackerUiConfigLedgerId(rootHandle) {
    const cfgDir = await ensureSubDir(rootHandle, '_Config', false);
    if (!cfgDir) return '';
    try {
      const fh = await cfgDir.getFileHandle('trackerui-config.json', { create: false });
      const parsed = JSON.parse(await (await fh.getFile()).text());
      const candidate = String(
        (parsed && (parsed.ledgerId || (parsed.ledger && parsed.ledger.ledgerId))) || ''
      ).trim().toLowerCase();
      return UUID_RE.test(candidate) ? candidate : '';
    } catch (_) {
      return '';
    }
  }

  async function detectDominantMirrorLedgerId(jsonMirrors) {
    const counts = new Map();
    for (const m of (jsonMirrors || []).slice(0, 25)) {
      try {
        const file = await m.entry.getFile();
        const parsed = JSON.parse(await file.text());
        if (parsed && parsed.schemaVersion === 'trackerui.mirror.v1') {
          const lid = String(parsed.ledgerId || '').trim().toLowerCase();
          if (UUID_RE.test(lid)) {
            counts.set(lid, (counts.get(lid) || 0) + 1);
          }
        }
      } catch (_) { /* ignore malformed */ }
    }
    if (counts.size === 0) return '';
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0][0];
  }

  async function loadOrCreateLedgerManifest(rootHandle, actorIdentity, preferredLedgerId = '') {
    const existing = await readExistingLedgerManifest(rootHandle);
    if (existing) return existing;

    const nowIso = new Date().toISOString();
    const resolvedLedgerId = UUID_RE.test(String(preferredLedgerId || '').trim())
      ? String(preferredLedgerId).trim().toLowerCase()
      : generateUuid();

    const manifest = {
      schemaVersion: 'trackerui.ledger.v1',
      ledgerId: resolvedLedgerId,
      ledgerName: `${rootHandle.name || 'Team'} Ledger`,
      createdAt: nowIso,
      updatedAt: nowIso,
      createdBy: {
        actorUuid: (actorIdentity && actorIdentity.actorUuid) || generateUuid(),
        actorName: (actorIdentity && actorIdentity.actorName) || 'Coordinator'
      },
      paths: {
        mirrorsDir: '_ViewOnly_JSON',
        sharedQueueDir: '_SharedQueue',
        ledgerDir: '_Ledger',
        templatesDir: '_Templates',
        agentsDir: 'Agents'
      }
    };

    try {
      const cfgDir = await ensureSubDir(rootHandle, '_Config', true);
      if (cfgDir) {
        const fh = await cfgDir.getFileHandle('ledger-manifest.json', { create: true });
        const writable = await fh.createWritable();
        await writable.write(JSON.stringify(manifest, null, 2));
        await writable.close();
      }
    } catch (_) {
      // Read-only Team Root fallback: return in-memory manifest without failing sync
    }
    return manifest;
  }

  async function adoptLedgerId(rootHandle, actorIdentity, newLedgerId) {
    if (!rootHandle) throw new Error('No Team Root folder connected.');
    const cleanId = String(newLedgerId || '').trim().toLowerCase();
    if (!UUID_RE.test(cleanId)) {
      throw new Error('Invalid Ledger ID (expected UUIDv4).');
    }
    const existing = await readExistingLedgerManifest(rootHandle);
    const nowIso = new Date().toISOString();
    const manifest = existing
      ? { ...existing, ledgerId: cleanId, updatedAt: nowIso }
      : {
          schemaVersion: 'trackerui.ledger.v1',
          ledgerId: cleanId,
          ledgerName: `${rootHandle.name || 'Team'} Ledger`,
          createdAt: nowIso,
          updatedAt: nowIso,
          createdBy: {
            actorUuid: (actorIdentity && actorIdentity.actorUuid) || generateUuid(),
            actorName: (actorIdentity && actorIdentity.actorName) || 'Coordinator'
          },
          paths: {
            mirrorsDir: '_ViewOnly_JSON',
            sharedQueueDir: '_SharedQueue',
            ledgerDir: '_Ledger',
            templatesDir: '_Templates',
            agentsDir: 'Agents'
          }
        };

    const cfgDir = await ensureSubDir(rootHandle, '_Config', true);
    if (!cfgDir) throw new Error('Could not access _Config/ inside Team Root.');
    const fh = await cfgDir.getFileHandle('ledger-manifest.json', { create: true });
    const writable = await fh.createWritable();
    await writable.write(JSON.stringify(manifest, null, 2));
    await writable.close();
    return manifest;
  }

  function getLocalYyyyMmDd(dateVal) {
    if (!dateVal) return '';
    const raw = String(dateVal).trim();
    let m = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
    if (m) {
      let y = parseInt(m[3], 10);
      if (m[3].length === 2) y += y >= 70 ? 1900 : 2000;
      return `${y}-${String(parseInt(m[1], 10)).padStart(2, '0')}-${String(parseInt(m[2], 10)).padStart(2, '0')}`;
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

  function resolveWinningClaim(claimsList) {
    const active = (Array.isArray(claimsList) ? claimsList : [])
      .filter((c) => c && c.claimState === 'claimed' && c.agentUuid);
    if (active.length === 0) return null;
    const todayKey = getLocalYyyyMmDd(new Date().toISOString());
    active.sort((a, b) => {
      const dayA = getLocalYyyyMmDd(a.claimedAt) === todayKey ? 1 : 0;
      const dayB = getLocalYyyyMmDd(b.claimedAt) === todayKey ? 1 : 0;
      if (dayA !== dayB) return dayB - dayA; // Today's claim supersedes stale/out-sick prior-day claims

      const takeA = a.takeover ? 1 : 0;
      const takeB = b.takeover ? 1 : 0;
      if (takeA !== takeB) return takeB - takeA; // Explicit "Claim Anyway" takeover supersedes normal claim

      const tA = Date.parse(a.claimedAt || '') || Number.MAX_SAFE_INTEGER;
      const tB = Date.parse(b.claimedAt || '') || Number.MAX_SAFE_INTEGER;
      if (takeA && takeB && tA !== tB) return tB - tA; // Latest takeover wins
      if (tA !== tB) return tA - tB; // Earliest normal claim wins simultaneous race
      return String(a.agentUuid).localeCompare(String(b.agentUuid));
    });
    return active[0];
  }

  function appendUniqueNoteLine(out, seen, rawLine, dateLabel) {
    const clean = String(rawLine || '').trim();
    if (!clean) return;
    const formatted = normalizeUniformNoteLine(clean, dateLabel);
    if (!formatted) return;
    const bodyOnly = clean.replace(DATE_PREFIX_STRIP_RE, '').trim();
    const exists = seen.has(formatted) || seen.has(clean) ||
      out.some((prev) => prev === clean || (bodyOnly && prev.endsWith(`] ${bodyOnly}`)));
    if (!exists) {
      out.push(formatted);
      seen.add(formatted);
    }
  }

  function isSwappedStatusAndNotes(r) {
    const timeline = Array.isArray(r.timeline) ? r.timeline : [];
    if (timeline.length > 0) {
      let notesAreStatuses = 0;
      let statusesAreStatuses = 0;
      for (const t of timeline) {
        const tn = String((t && t.notes) || '').trim();
        const ts = String((t && t.status) || '').trim();
        if (tn && KNOWN_STATUS_RE.test(tn)) notesAreStatuses++;
        if (ts && KNOWN_STATUS_RE.test(ts)) statusesAreStatuses++;
      }
      if (notesAreStatuses > 0 && statusesAreStatuses === 0) return true;
    }

    const rawStatus = String(r.status || '').trim();
    const rawNotes = String(r.notes || '').trim();
    if (rawNotes) {
      const strippedLines = rawNotes
        .split(/\r?\n/)
        .map((l) => l.replace(DATE_PREFIX_STRIP_RE, '').trim())
        .filter(Boolean);
      if (
        strippedLines.length > 0 &&
        strippedLines.every((l) => KNOWN_STATUS_RE.test(l)) &&
        !KNOWN_STATUS_RE.test(rawStatus)
      ) {
        return true;
      }
    }

    if (rawStatus && !KNOWN_STATUS_RE.test(rawStatus) && TIMESTAMPED_PROSE_RE.test(rawStatus)) {
      return true;
    }
    return false;
  }

  function matchDirectStandardStatus(raw) {
    const clean = String(raw || '').replace(DATE_PREFIX_STRIP_RE, '').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    const lower = clean.toLowerCase();

    if (/^new$/.test(lower)) return 'New';
    if (/^(?:pending|open|to\s*do|todo|queued|not\s*started|unassigned)$/.test(lower)) return 'Pending';
    if (/^(?:in[\s_-]*progress|active|working(?:\s+on\s+it)?|assigned|processing|in\s*review|reviewing|started|researching)$/.test(lower)) {
      return 'In Progress';
    }
    if (/^(?:waiting|awaiting|follow[\s_-]*up|pending\s+(?:response|reply|yard|broker|docs?))$/.test(lower)) {
      return 'Waiting';
    }
    const waitingTarget = clean.match(/^(?:waiting\s+on|awaiting)\s+([a-z0-9\s/_-]{1,28})$/i);
    if (waitingTarget) return 'Waiting';

    if (/^(?:on[\s_-]*hold|hold|paused)$/.test(lower)) return 'On Hold';
    if (/^(?:escalat(?:ed|e|ion))$/.test(lower)) return 'Escalated';
    if (/^(?:overdue|past\s*due|late)$/.test(lower)) return 'Overdue';
    if (/^(?:complete|completed|closed|done|resolved|finished|cancell?ed|n\/a|no\s+action\s+needed)$/.test(lower)) {
      return 'Completed';
    }
    return '';
  }

  function isShiftedNonNoteValue(val, rec) {
    const clean = String(val || '').trim();
    if (!clean) return true;
    if (UUID_RE.test(clean)) return true;
    if (/^\d[\d\s,#/-]*$/.test(clean)) return true;
    if (/^[A-Za-z]{2}$/.test(clean)) return true;
    const lower = clean.toLowerCase();
    const structFields = [
      rec && rec.requestedAction,
      rec && rec.actionCategory,
      rec && rec.brokerName,
      rec && rec.masterNumber,
      rec && rec.bidderNumber,
      rec && rec.yardNumber,
      rec && rec.lotNumbers,
      rec && rec.ticketNumber,
      rec && rec.subject
    ];
    return structFields.some((f) => String(f || '').trim().toLowerCase() === lower);
  }

  function inferStatusFromProse(text, fallbackNotes = '') {
    const primary = String(text || '').replace(DATE_PREFIX_STRIP_RE, '').trim();
    const secondary = String(fallbackNotes || '').replace(DATE_PREFIX_STRIP_RE, '').trim();
    const checkList = [primary, secondary].filter(Boolean);

    for (const txt of checkList) {
      if (
        /\b(completed?|closed|done|resolved|all\s+set|issue\s+fixed|refund\s+issued|credit\s+issued|cancell?ed)\b/i.test(txt) &&
        !/\b(not|pending|waiting|need)\b/i.test(txt)
      ) {
        return 'Completed';
      }
      if (/\b(escalat\w*)\b/i.test(txt)) return 'Escalated';
      if (/\bon[\s_-]*hold\b/i.test(txt)) return 'On Hold';
      if (/\b(waiting|awaiting|left\s+vm|left\s+voicemail|pending\s+(?:reply|response|docs?|poa|yard|broker|member|buyer|payment|approval))\b/i.test(txt)) {
        return 'Waiting';
      }
      if (/\b(sent|emailed|called|spoke|checked|contacted|submitted|working|advised|informed|replied|responded|requested)\b/i.test(txt)) {
        return 'In Progress';
      }
    }
    if (primary) return 'In Progress';
    return 'Pending';
  }

  function repairMirrorRecordFields(r) {
    const swapped = isSwappedStatusAndNotes(r);
    let finalStatus = String(r.status || '').trim();
    let finalNotes = String(r.notes || '').trim();
    let rawTimeline = Array.isArray(r.timeline) ? r.timeline : [];

    if (swapped) {
      rawTimeline = rawTimeline.map((t) => ({
        ...t,
        status: String((t && t.notes) || '').trim() || 'Pending',
        notes: String((t && t.status) || '').trim()
      }));

      const tlStatuses = rawTimeline.map((t) => String(t.status || '').trim()).filter(Boolean);
      if (tlStatuses.length > 0) {
        finalStatus = tlStatuses[tlStatuses.length - 1];
      } else {
        const noteStatuses = finalNotes
          .split(/\r?\n/)
          .map((l) => l.replace(DATE_PREFIX_STRIP_RE, '').trim())
          .filter(Boolean);
        finalStatus = noteStatuses.length > 0 ? noteStatuses[noteStatuses.length - 1] : 'Pending';
      }

      const outNotes = [];
      const seenNotes = new Set();
      for (const t of rawTimeline) {
        const dateLabel = t.date || t.sheetName || '';
        for (const line of String(t.notes || '').split(/\r?\n/)) {
          appendUniqueNoteLine(outNotes, seenNotes, line, dateLabel);
        }
      }
      for (const line of String(r.status || '').split(/\r?\n/)) {
        appendUniqueNoteLine(outNotes, seenNotes, line, r.lastSeenDate || '');
      }
      finalNotes = outNotes.join('\n');
    }

    // Per-timeline-entry repair & standardization (rescues prose/swapped cells from pre-Status-column sheets)
    const rescuedLines = [];
    let latestExplicitTimelineStatus = '';
    const finalTimeline = rawTimeline.map((t) => {
      let tStatus = String((t && t.status) || '').trim();
      let tNotes = String((t && t.notes) || '').trim();
      const dateLabel = (t && (t.date || t.sheetName)) || r.lastSeenDate || '';

      if (!matchDirectStandardStatus(tStatus) && matchDirectStandardStatus(tNotes)) {
        const tmp = tStatus;
        tStatus = tNotes;
        tNotes = tmp;
      }

      const directTl = matchDirectStandardStatus(tStatus);
      if (directTl) {
        tStatus = directTl;
        latestExplicitTimelineStatus = directTl;
      } else {
        const isShiftedTl = isShiftedNonNoteValue(tStatus, r);
        if (tStatus && !isShiftedTl) {
          rescuedLines.push({ line: tStatus, dateLabel });
          if (!tNotes) tNotes = tStatus;
          else if (!tNotes.includes(tStatus)) tNotes = `${tNotes}\n${tStatus}`;
        }
        tStatus = inferStatusFromProse(isShiftedTl ? '' : tStatus, tNotes);
      }

      return {
        ...t,
        status: tStatus,
        notes: normalizeNotesBlock(tNotes, dateLabel)
      };
    });

    // Normalize top-level record status and preserve any prose found in status
    const directTop = matchDirectStandardStatus(finalStatus);
    if (directTop) {
      finalStatus = directTop;
    } else {
      const rawTopStatus = finalStatus;
      const isShiftedTop = isShiftedNonNoteValue(rawTopStatus, r);
      if (rawTopStatus && !isShiftedTop) {
        rescuedLines.push({ line: rawTopStatus, dateLabel: r.lastSeenDate || '' });
      }
      finalStatus = latestExplicitTimelineStatus || inferStatusFromProse(isShiftedTop ? '' : rawTopStatus, finalNotes);
    }

    if (rescuedLines.length > 0) {
      const outNotes = [];
      const seenNotes = new Set();
      for (const line of String(finalNotes || '').split(/\r?\n/)) {
        appendUniqueNoteLine(outNotes, seenNotes, line, r.lastSeenDate || '');
      }
      for (const item of rescuedLines) {
        for (const line of String(item.line || '').split(/\r?\n/)) {
          appendUniqueNoteLine(outNotes, seenNotes, line, item.dateLabel);
        }
      }
      finalNotes = outNotes.join('\n');
    }

    if (!finalStatus) finalStatus = 'Pending';

    let ticketNumber = String(r.ticketNumber || '').trim();
    if (!ticketNumber && r.subject && window.LedgerXlsxParser && typeof window.LedgerXlsxParser.extractTicketFromSubject === 'function') {
      ticketNumber = window.LedgerXlsxParser.extractTicketFromSubject(r.subject);
    }

    let actionCategory = String(r.actionCategory || '').trim();
    if ((!actionCategory || actionCategory === 'Uncategorized') && r.requestedAction && window.LedgerXlsxParser && typeof window.LedgerXlsxParser.inferActionCategory === 'function') {
      actionCategory = window.LedgerXlsxParser.inferActionCategory(r.requestedAction);
    }

    const isCompleted = finalStatus === 'Completed';
    const isOverdue = !isCompleted && (Boolean(r.isOverdue) || finalStatus === 'Overdue');

    return {
      ...r,
      status: finalStatus,
      notes: normalizeNotesBlock(finalNotes, r.lastSeenDate || ''),
      timeline: finalTimeline,
      ticketNumber,
      actionCategory: actionCategory || 'Uncategorized',
      isOverdue,
      flagged: Boolean(r.flagged),
      flagUpdatedAt: String(r.flagUpdatedAt || '').trim()
    };
  }

  function normalizePayloadRecords(payload, sourcePath, sourceType, fallbackLedgerId) {
    const agentObj = payload.agent || {};
    const wbObj = payload.workbook || {};
    const agentUuid = String(agentObj.agentUuid || '').toLowerCase();
    const agentName = agentObj.agentName || 'Unnamed Agent';
    const hasConfigAgent = sourceType === 'json' || Boolean(agentObj.hasConfigAgent);
    const wbSlug = wbObj.workbookSlug || normalizeWorkbookSlug(wbObj.fileName || sourcePath);
    const payloadLedgerId = String(payload.ledgerId || '').trim().toLowerCase();
    const effectiveLedgerId = payloadLedgerId || fallbackLedgerId || '';

    return (Array.isArray(payload.records) ? payload.records : [])
      .filter((r) => r && (r.trackingUuid || r.subject || r.ticketNumber || r.brokerName || r.lotNumbers || r.notes))
      .map((rawRec, idx) => {
        const r = repairMirrorRecordFields(rawRec);
        const rawTid = String(r.trackingUuid || '').trim().toLowerCase();
        const tid = rawTid || stableHashFallback(`${sourcePath}::${idx}::${r.ticketNumber || r.subject || ''}`);
        const rowAgent = r.rowAgentName || agentName;
        return {
          ...r,
          trackingUuid: tid,
          compositeId: `${tid}::${agentUuid || normalizeAgentSlug(rowAgent)}::${wbSlug}`,
          sourceFile: sourcePath,
          sourceType,
          hasConfigAgent,
          ledgerId: effectiveLedgerId,
          agentUuid,
          agentName: rowAgent,
          agentRole: agentObj.role || 'agent',
          workbookSlug: wbSlug,
          workbookFileName: wbObj.fileName || '',
          profileName: wbObj.profileName || (sourceType === 'xlsx' ? 'Excel Workbook' : 'Daily Tracker'),
          exportedAt: payload.exportedAt || ''
        };
      });
  }

  function selectCandidateOrder(candidatesWithStats) {
    if (candidatesWithStats.length <= 1) return candidatesWithStats;
    const sorted = [...candidatesWithStats];
    sorted.sort((a, b) => {
      // If one is a view-only copy and one is primary, prefer view-only if it's fresh (within 60s or newer)
      if (a.isViewOnlyCopy !== b.isViewOnlyCopy) {
        const vo = a.isViewOnlyCopy ? a : b;
        const pri = a.isViewOnlyCopy ? b : a;
        if (vo.lastModified >= pri.lastModified - 60000) {
          return a.isViewOnlyCopy ? -1 : 1;
        }
      }
      return b.lastModified - a.lastModified;
    });
    return sorted;
  }

  async function syncFromTeamRoot(rootHandle, actorIdentity, { forceFullRebuild = false } = {}) {
    if (!rootHandle) throw new Error('No Team Root folder connected.');
    if (forceFullRebuild) {
      await window.LedgerDB.clearCacheStores();
    }

    const connectionMode = await detectConnectionMode(rootHandle);
    const isTeamRoot = connectionMode === 'team-root';

    // Discover JSON mirrors & .xlsx workbooks across the connected folder tree
    const { jsonMirrors, xlsxFiles } = await discoverSources(rootHandle, connectionMode);

    let manifest;
    if (isTeamRoot) {
      const existingManifest = await readExistingLedgerManifest(rootHandle);
      if (existingManifest) {
        manifest = existingManifest;
      } else {
        const mirrorLedgerId = await detectDominantMirrorLedgerId(jsonMirrors);
        const cfgLedgerId = mirrorLedgerId || (await readTrackerUiConfigLedgerId(rootHandle));
        manifest = await loadOrCreateLedgerManifest(rootHandle, actorIdentity, cfgLedgerId);
      }
    } else {
      const mirrorLedgerId = await detectDominantMirrorLedgerId(jsonMirrors);
      manifest = {
        schemaVersion: 'trackerui.ledger.v1',
        ledgerId: mirrorLedgerId || '',
        ledgerName: rootHandle.name || 'Direct Scan',
        isTeamRoot: false,
        connectionMode
      };
    }

    const activeLedgerId = isTeamRoot ? String(manifest.ledgerId || '').trim().toLowerCase() : '';

    const prevMetaList = await window.LedgerDB.getAllSyncMeta();
    const prevMetaMap = new Map(prevMetaList.map((m) => [m.fileName, m]));
    const seenSourcePaths = new Set();
    const coveredMirrorKeys = new Set();
    const coveredMirrorEntries = [];
    const seenMirrorDedupMeta = new Map(); // dedupKey -> { sourcePath, mirrorTs }
    const foreignLedgerIds = new Set();
    const warnings = [];

    // Pre-index explicit owner names from discovered .xlsx paths/filenames by workbookSlug
    const xlsxOwnersByWbSlug = new Map();
    for (const xf of xlsxFiles) {
      const explicitXfOwner = (
        window.LedgerXlsxParser &&
        typeof window.LedgerXlsxParser.inferExplicitAgentFromFileName === 'function' &&
        (window.LedgerXlsxParser.inferExplicitAgentFromFileName(xf.fileName) ||
          window.LedgerXlsxParser.inferExplicitAgentFromPathSegments(xf.pathSegments))
      ) || (xf.inferredAgentName && xf.inferredAgentName !== 'Unnamed Agent' ? xf.inferredAgentName : '');
      if (explicitXfOwner) {
        if (!xlsxOwnersByWbSlug.has(xf.workbookSlug)) {
          xlsxOwnersByWbSlug.set(xf.workbookSlug, new Map());
        }
        xlsxOwnersByWbSlug.get(xf.workbookSlug).set(normalizeAgentSlug(explicitXfOwner), explicitXfOwner);
      }
    }

    let mirrorsTotal = 0;
    let mirrorsParsed = 0;
    let mirrorsSkippedUnchanged = 0;
    let foreignLedgerSkipped = 0;

    // 1. Phase 1: Incremental sync of JSON mirrors
    for (const item of jsonMirrors) {
      let file;
      try {
        file = await item.entry.getFile();
      } catch (err) {
        warnings.push(`Could not read mirror ${item.sourcePath}: ${err.message}`);
        continue;
      }

      const prev = prevMetaMap.get(item.sourcePath);
      if (
        !forceFullRebuild &&
        prev &&
        prev.sourceType === 'json' &&
        prev.lastModified === file.lastModified &&
        prev.size === file.size &&
        prev.ledgerId === activeLedgerId &&
        prev.parserVersion === PARSER_VERSION
      ) {
        const prevDedup = prev.dedupKey || '';
        const prevTs = prev.mirrorTs || prev.lastModified || 0;
        if (prevDedup) {
          const existingWinner = seenMirrorDedupMeta.get(prevDedup);
          if (existingWinner && existingWinner.sourcePath !== item.sourcePath) {
            if (prevTs <= existingWinner.mirrorTs) {
              await window.LedgerDB.deleteRecordsBySourceFile(item.sourcePath);
              continue;
            }
            await window.LedgerDB.deleteRecordsBySourceFile(existingWinner.sourcePath);
            seenSourcePaths.delete(existingWinner.sourcePath);
          }
          seenMirrorDedupMeta.set(prevDedup, { sourcePath: item.sourcePath, mirrorTs: prevTs });
        }
        seenSourcePaths.add(item.sourcePath);
        mirrorsTotal++;
        mirrorsSkippedUnchanged++;
        if (prev.dedupKey) coveredMirrorKeys.add(prev.dedupKey);
        if (prev.workbookSlug && (!prev.agentName || prev.agentName === 'Unnamed Agent')) {
          coveredMirrorKeys.add(prev.workbookSlug);
        }
        if (prev.agentName || prev.workbookSlug) {
          coveredMirrorEntries.push({
            agentUuid: String(prev.agentUuid || '').trim().toLowerCase(),
            agentName: prev.agentName || '',
            workbookSlug: prev.workbookSlug || '',
            baseWbSlug: stripAgentPrefixFromSlug(prev.workbookSlug || '', normalizeAgentSlug(prev.agentName || ''))
          });
        }
        continue;
      }

      try {
        const payload = JSON.parse(await file.text());
        if (!payload || payload.schemaVersion !== 'trackerui.mirror.v1') continue;
        mirrorsTotal++;

        const payloadLedgerId = String(payload.ledgerId || '').trim().toLowerCase();
        if (isTeamRoot && activeLedgerId && payloadLedgerId && payloadLedgerId !== activeLedgerId) {
          foreignLedgerSkipped++;
          foreignLedgerIds.add(payloadLedgerId);
          continue;
        }

        // Respect mirror payload.agent (agentUuid & agentName) first; only fallback to folder/filename if missing or placeholder
        const wbObj = payload.workbook || {};
        const wbFileName = wbObj.fileName || '';
        const wbRef = wbObj.workbookSlug || wbFileName || item.fileName;
        const preliminaryWbSlug = normalizeWorkbookSlug(wbRef);
        const payloadAgentUuid = String((payload.agent && payload.agent.agentUuid) || '').trim().toLowerCase();
        const hasValidMirrorUuid = UUID_RE.test(payloadAgentUuid);
        let agentName = String((payload.agent && payload.agent.agentName) || '').replace(/\s+/g, ' ').trim();
        let resolvedAgentUuid = hasValidMirrorUuid ? payloadAgentUuid : '';

        if (!isValidConfiguredAgentName(agentName)) {
          const folderOwner =
            window.LedgerXlsxParser && typeof window.LedgerXlsxParser.inferExplicitAgentFromPathSegments === 'function'
              ? window.LedgerXlsxParser.inferExplicitAgentFromPathSegments(item.pathSegments)
              : '';
          const explicitFileOwner =
            window.LedgerXlsxParser && typeof window.LedgerXlsxParser.inferExplicitAgentFromFileName === 'function'
              ? window.LedgerXlsxParser.inferExplicitAgentFromFileName(wbFileName)
              : '';
          let fallbackOwner = folderOwner || explicitFileOwner;
          if (!fallbackOwner && xlsxOwnersByWbSlug.has(preliminaryWbSlug)) {
            const ownersMap = xlsxOwnersByWbSlug.get(preliminaryWbSlug);
            if (ownersMap.size === 1) {
              fallbackOwner = Array.from(ownersMap.values())[0];
            }
          }
          if (fallbackOwner) {
            agentName = fallbackOwner;
          } else if (!agentName) {
            agentName = 'Unnamed Agent';
          }
        }

        if (!resolvedAgentUuid && agentName && agentName !== 'Unnamed Agent') {
          resolvedAgentUuid =
            window.LedgerXlsxParser && typeof window.LedgerXlsxParser.deterministicAgentUuid === 'function'
              ? window.LedgerXlsxParser.deterministicAgentUuid(agentName)
              : '';
        }

        payload.agent = {
          ...(payload.agent || {}),
          agentUuid: resolvedAgentUuid,
          agentName
        };

        const { workbookSlug, dedupKey } = makeDedupKey(agentName, wbRef);
        const mirrorTs = Date.parse(payload.exportedAt || '') || file.lastModified || 0;
        const existingMirrorWinner = seenMirrorDedupMeta.get(dedupKey);
        if (existingMirrorWinner && existingMirrorWinner.sourcePath !== item.sourcePath) {
          if (mirrorTs < existingMirrorWinner.mirrorTs) {
            await window.LedgerDB.deleteRecordsBySourceFile(item.sourcePath);
            coveredMirrorKeys.add(dedupKey);
            continue;
          }
          await window.LedgerDB.deleteRecordsBySourceFile(existingMirrorWinner.sourcePath);
          seenSourcePaths.delete(existingMirrorWinner.sourcePath);
        }
        seenMirrorDedupMeta.set(dedupKey, { sourcePath: item.sourcePath, mirrorTs });

        await window.LedgerDB.deleteRecordsBySourceFile(item.sourcePath);
        const docs = normalizePayloadRecords(payload, item.sourcePath, 'json', activeLedgerId);
        await window.LedgerDB.putRecordsBatch(docs);

        coveredMirrorKeys.add(dedupKey);
        if (!agentName || agentName === 'Unnamed Agent') {
          coveredMirrorKeys.add(workbookSlug);
        }
        coveredMirrorEntries.push({
          agentUuid: String((payload.agent && payload.agent.agentUuid) || '').trim().toLowerCase(),
          agentName,
          workbookSlug,
          baseWbSlug: stripAgentPrefixFromSlug(workbookSlug, normalizeAgentSlug(agentName))
        });

        await window.LedgerDB.putSyncMeta({
          fileName: item.sourcePath,
          sourceType: 'json',
          lastModified: file.lastModified,
          mirrorTs,
          size: file.size,
          ledgerId: activeLedgerId,
          parserVersion: PARSER_VERSION,
          recordCount: docs.length,
          agentName,
          agentUuid: (payload.agent && payload.agent.agentUuid) || '',
          hasConfigAgent: true,
          workbookSlug,
          dedupKey,
          syncedAt: new Date().toISOString()
        });
        seenSourcePaths.add(item.sourcePath);
        mirrorsParsed++;
      } catch (err) {
        warnings.push(`Skipped invalid mirror ${item.sourcePath}: ${err.message}`);
        console.warn(`Skipped invalid mirror ${item.sourcePath}:`, err);
      }
    }

    // 2. Phase 2: Incremental sync of .xlsx workbooks (deduplicated against JSON mirrors and primary/VIEW ONLY pairs)
    const xlsxGroups = new Map();
    for (const xf of xlsxFiles) {
      if (!xlsxGroups.has(xf.dedupKey)) {
        xlsxGroups.set(xf.dedupKey, []);
      }
      xlsxGroups.get(xf.dedupKey).push(xf);
    }

    let workbooksTotal = 0;
    let workbooksParsed = 0;
    let workbooksSkippedUnchanged = 0;
    let workbooksSkippedCoveredByMirror = 0;
    let workbooksFailed = 0;

    for (const [groupKey, candidates] of xlsxGroups.entries()) {
      const groupWbSlug = candidates[0].workbookSlug;
      const candAgentName = candidates[0].inferredAgentName || '';
      const candBaseWb = stripAgentPrefixFromSlug(groupWbSlug, normalizeAgentSlug(candAgentName));
      const coveredByFuzzyMirror = coveredMirrorEntries.some((m) => {
        if (!m.agentName || !candAgentName) return false;
        if (!areSameAgentIdentity(m.agentName, candAgentName)) return false;
        return m.workbookSlug === groupWbSlug || (m.baseWbSlug && candBaseWb && m.baseWbSlug === candBaseWb);
      });
      if (coveredMirrorKeys.has(groupKey) || coveredMirrorKeys.has(groupWbSlug) || coveredByFuzzyMirror) {
        workbooksSkippedCoveredByMirror += candidates.length;
        continue;
      }

      workbooksTotal++;

      const readableCandidates = [];
      const readErrors = [];
      for (const cand of candidates) {
        try {
          const file = await cand.entry.getFile();
          readableCandidates.push({
            ...cand,
            file,
            lastModified: file.lastModified || 0,
            size: file.size || 0
          });
        } catch (err) {
          readErrors.push(`${cand.sourcePath}: ${err.message}`);
        }
      }

      if (readableCandidates.length === 0) {
        workbooksFailed++;
        if (readErrors.length > 0) warnings.push(readErrors[0]);
        continue;
      }

      const orderedCandidates = selectCandidateOrder(readableCandidates);
      let groupHandled = false;
      let lastGroupErr = '';

      for (const cand of orderedCandidates) {
        const prev = prevMetaMap.get(cand.sourcePath);
        if (
          !forceFullRebuild &&
          prev &&
          prev.sourceType === 'xlsx' &&
          prev.lastModified === cand.lastModified &&
          prev.size === cand.size &&
          prev.ledgerId === activeLedgerId &&
          prev.parserVersion === PARSER_VERSION
        ) {
          seenSourcePaths.add(cand.sourcePath);
          workbooksSkippedUnchanged++;
          groupHandled = true;
          break;
        }

        try {
          if (!window.LedgerXlsxParser || typeof window.LedgerXlsxParser.parseWorkbookBuffer !== 'function') {
            throw new Error('xlsx-parser.js is not loaded.');
          }
          const arrayBuffer = await cand.file.arrayBuffer();
          const parsed = await window.LedgerXlsxParser.parseWorkbookBuffer(arrayBuffer, {
            fileName: cand.fileName,
            pathSegments: cand.pathSegments
          });

          const payloadLedgerId = String(parsed.ledgerId || '').trim().toLowerCase();
          if (isTeamRoot && activeLedgerId && payloadLedgerId && payloadLedgerId !== activeLedgerId) {
            foreignLedgerSkipped++;
            foreignLedgerIds.add(payloadLedgerId);
            groupHandled = true;
            break;
          }

          const parsedAgentUuid = String((parsed.agent && parsed.agent.agentUuid) || '').trim().toLowerCase();
          const parsedAgentName = (parsed.agent && parsed.agent.agentName) || cand.inferredAgentName;
          const parsedWbSlug = (parsed.workbook && parsed.workbook.workbookSlug) || cand.workbookSlug;
          const parsedBaseWb = stripAgentPrefixFromSlug(parsedWbSlug, normalizeAgentSlug(parsedAgentName));
          const coveredAfterParse = coveredMirrorEntries.some((m) => {
            const sameAgent = (parsedAgentUuid && m.agentUuid && m.agentUuid === parsedAgentUuid) ||
              (m.agentName && parsedAgentName && areSameAgentIdentity(m.agentName, parsedAgentName));
            if (!sameAgent) return false;
            return m.workbookSlug === parsedWbSlug || (m.baseWbSlug && parsedBaseWb && m.baseWbSlug === parsedBaseWb);
          });
          if (coveredAfterParse) {
            await window.LedgerDB.deleteRecordsBySourceFile(cand.sourcePath);
            workbooksSkippedCoveredByMirror++;
            groupHandled = true;
            break;
          }

          await window.LedgerDB.deleteRecordsBySourceFile(cand.sourcePath);
          const docs = normalizePayloadRecords(parsed, cand.sourcePath, 'xlsx', activeLedgerId);
          await window.LedgerDB.putRecordsBatch(docs);

          const resolvedAgentName = (parsed.agent && parsed.agent.agentName) || cand.inferredAgentName;
          await window.LedgerDB.putSyncMeta({
            fileName: cand.sourcePath,
            sourceType: 'xlsx',
            lastModified: cand.lastModified,
            size: cand.size,
            ledgerId: activeLedgerId,
            parserVersion: PARSER_VERSION,
            recordCount: docs.length,
            agentName: resolvedAgentName,
            agentUuid: (parsed.agent && parsed.agent.agentUuid) || '',
            hasConfigAgent: Boolean(parsed.agent && parsed.agent.hasConfigAgent),
            workbookSlug: parsed.workbook.workbookSlug || cand.workbookSlug,
            dedupKey: groupKey,
            syncedAt: new Date().toISOString()
          });

          seenSourcePaths.add(cand.sourcePath);
          workbooksParsed++;
          groupHandled = true;
          break;
        } catch (err) {
          lastGroupErr = `Could not parse ${cand.sourcePath}: ${err.message}`;
          console.warn(lastGroupErr, err);
        }
      }

      if (!groupHandled) {
        workbooksFailed++;
        if (lastGroupErr) warnings.push(lastGroupErr);
      }
    }

    // 3. Prune deleted or superseded source files from IndexedDB
    for (const oldMeta of prevMetaList) {
      if (!seenSourcePaths.has(oldMeta.fileName)) {
        await window.LedgerDB.deleteRecordsBySourceFile(oldMeta.fileName);
        await window.LedgerDB.deleteSyncMeta(oldMeta.fileName);
      }
    }

    // 3.5 Cross-source authoritative agent canonicalization (UUID match first, then identity slug)
    const allCurrentRecs = await window.LedgerDB.getAllRecords();
    const authoritativeByUuid = new Map();
    const authoritativeBySlug = new Map();
    for (const rec of (allCurrentRecs || [])) {
      if (!rec) continue;
      if (rec.sourceType === 'json' || rec.hasConfigAgent) {
        const u = String(rec.agentUuid || '').trim().toLowerCase();
        const slug = normalizeAgentSlug(rec.agentName);
        if (UUID_RE.test(u) && !authoritativeByUuid.has(u)) {
          authoritativeByUuid.set(u, {
            agentName: rec.agentName,
            agentUuid: u,
            slug
          });
        }
        if (slug && slug !== 'unnamed-agent' && !authoritativeBySlug.has(slug)) {
          authoritativeBySlug.set(slug, {
            agentName: rec.agentName,
            agentUuid: u || rec.agentUuid || '',
            slug
          });
        }
      }
    }
    if (authoritativeByUuid.size > 0 || authoritativeBySlug.size > 0) {
      const authList = Array.from(authoritativeBySlug.values());
      const recsToCanonicalize = [];
      for (const rec of (allCurrentRecs || [])) {
        if (!rec || rec.sourceType === 'json' || rec.hasConfigAgent) continue;
        const recUuid = String(rec.agentUuid || '').trim().toLowerCase();
        const recSlug = normalizeAgentSlug(rec.agentName);
        let match = (recUuid && authoritativeByUuid.get(recUuid)) || null;
        if (!match && !authoritativeBySlug.has(recSlug)) {
          match = authList.find((auth) => areSameAgentIdentity(auth.agentName, rec.agentName)) || null;
        }
        if (match && (rec.agentName !== match.agentName || (match.agentUuid && rec.agentUuid !== match.agentUuid))) {
          recsToCanonicalize.push({
            ...rec,
            agentName: match.agentName,
            agentUuid: match.agentUuid || rec.agentUuid
          });
        }
      }
      if (recsToCanonicalize.length > 0) {
        await window.LedgerDB.putRecordsBatch(recsToCanonicalize);
      }
    }

    // 4. Sync _Ledger/overlays_*.json (only create directory in Team Root mode)
    const ledgerDir = await ensureSubDir(rootHandle, '_Ledger', isTeamRoot);
    const mergedOverlayByUuid = new Map();
    if (ledgerDir) {
      for await (const entry of ledgerDir.values()) {
        if (entry.kind !== 'file' || !/^overlays_.*\.json$/i.test(entry.name)) continue;
        try {
          const parsed = JSON.parse(await (await entry.getFile()).text());
          if (!parsed || parsed.schemaVersion !== 'ledgerui.overlay.v1') continue;
          const ovLedger = String(parsed.ledgerId || '').trim().toLowerCase();
          if (isTeamRoot && activeLedgerId && ovLedger && ovLedger !== activeLedgerId) continue;

          const actorUuid = String(parsed.actorUuid || '').toLowerCase();
          const overlaysObj = parsed.overlays && typeof parsed.overlays === 'object' ? parsed.overlays : {};
          Object.entries(overlaysObj).forEach(([rawUuid, ov]) => {
            const tid = String(rawUuid || '').trim().toLowerCase();
            if (!tid || !ov) return;
            const existing = mergedOverlayByUuid.get(tid) || {
              trackingUuid: tid,
              tags: [],
              flagged: false,
              ledgerNote: '',
              updatedAt: '',
              byActor: {}
            };
            if (actorUuid) {
              const actorName = parsed.actorName || '';
              const normalizedNotes = normalizeActorLedgerNotes(
                ov,
                actorName || 'Coordinator',
                actorUuid,
                ov.noteUpdatedAt || ov.updatedAt || parsed.updatedAt || ''
              );
              existing.byActor[actorUuid] = {
                actorName,
                tags: Array.isArray(ov.tags) ? [...ov.tags] : [],
                flagged: Boolean(ov.flagged),
                flagUpdatedAt: String(ov.flagUpdatedAt || ''),
                flaggedBy: String(ov.flaggedBy || actorName || ''),
                statusOverride: String(ov.statusOverride || '').trim(),
                statusBase: String(ov.statusBase || '').trim(),
                statusUpdatedAt: String(ov.statusUpdatedAt || ''),
                statusUpdatedBy: String(ov.statusUpdatedBy || actorName || ''),
                ledgerNotes: normalizedNotes,
                ledgerNote: normalizedNotes.map(formatLedgerNoteEntryLine).filter(Boolean).join('\n'),
                noteUpdatedAt: String(ov.noteUpdatedAt || (normalizedNotes.length > 0 ? normalizedNotes[normalizedNotes.length - 1].timestamp : '')),
                updatedAt: ov.updatedAt || parsed.updatedAt || ''
              };
            }
            mergedOverlayByUuid.set(tid, existing);
          });
        } catch (err) {
          console.warn(`Skipped invalid overlay file ${entry.name}:`, err);
        }
      }
    }

    const overlayDocs = Array.from(mergedOverlayByUuid.values()).map((entry) =>
      mergeOverlayByActorMap(entry.trackingUuid, entry.byActor)
    );
    await window.LedgerDB.putOverlaysBatch(overlayDocs);

    // 5. Consolidate & write single-file _SharedQueue/shared-queue.json and hydrate IndexedDB queue store
    const queueSyncRes = await syncSharedQueueSnapshot(rootHandle, {
      isTeamRoot,
      activeLedgerId,
      ledgerName: manifest.ledgerName || '',
      overlayDocs,
      warnings
    });

    return {
      manifest,
      connectionMode,
      isTeamRoot,
      mirrorsTotal,
      mirrorsParsed,
      mirrorsSkippedUnchanged,
      workbooksTotal,
      workbooksParsed,
      workbooksSkippedUnchanged,
      workbooksSkippedCoveredByMirror,
      workbooksFailed,
      foreignLedgerSkipped,
      foreignLedgerIds: Array.from(foreignLedgerIds),
      warnings,
      queueCount: queueSyncRes.queueDocs.length,
      sharedQueueWritten: queueSyncRes.sharedQueueWritten,
      sharedQueueUpdated: queueSyncRes.sharedQueueUpdated,
      sharedQueueError: queueSyncRes.sharedQueueError,
      auditEventsAppended: queueSyncRes.auditEventsAppended || 0,
      claimsPruned: queueSyncRes.claimsPruned || 0,
      itemsPruned: queueSyncRes.itemsPruned || 0
    };
  }

  function parseDateMs(dateStr) {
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
    const p = Date.parse(raw);
    return Number.isNaN(p) ? 0 : p;
  }

  function isDoneStatus(st) {
    return /^(complete|completed|closed|done|resolved)$/i.test(String(st || '').trim());
  }

  function compareSyncedRecordRecency(a, b) {
    const dA = parseDateMs(a.lastSeenDate || a.latestSheetName);
    const dB = parseDateMs(b.lastSeenDate || b.latestSheetName);
    if (dA !== dB) return dA - dB;
    const compA = isDoneStatus(a.status) ? 1 : 0;
    const compB = isDoneStatus(b.status) ? 1 : 0;
    if (compA !== compB) return compA - compB;
    const expA = Date.parse(a.exportedAt || '') || 0;
    const expB = Date.parse(b.exportedAt || '') || 0;
    if (expA !== expB) return expA - expB;
    return Number(a.carryCount || 0) - Number(b.carryCount || 0);
  }

  function priorityRank(priority) {
    const p = String(priority || 'Normal').toLowerCase();
    if (p === 'urgent') return 3;
    if (p === 'high') return 2;
    return 1;
  }

  function buildAuditEventId(ev) {
    const key = [
      ev.date || '',
      ev.trackingUuid || '',
      ev.eventType || '',
      ev.fromAgent || '',
      ev.toAgent || ev.agentName || '',
      ev.fromStatus || '',
      ev.toStatus || '',
      ev.claimedAt || ''
    ].join('|');
    return `evt-${stableHashFallback(key)}`;
  }

  function stripInternalClaimFields(claim) {
    if (!claim || typeof claim !== 'object') return null;
    const { _fileName, ...clean } = claim;
    return clean;
  }

  async function appendAndLoadDailyAuditLedger(rootHandle, { isTeamRoot = true, activeLedgerId = '', newEvents = [], warnings = [] } = {}) {
    const todayStr = getLocalYyyyMmDd(new Date().toISOString());
    const nowIso = new Date().toISOString();
    const ledgerDir = await ensureSubDir(rootHandle, '_Ledger', Boolean(isTeamRoot && newEvents.length > 0));
    let auditWritten = true;
    let appendedCount = 0;

    const dedupedNew = [];
    const seenNewIds = new Set();
    for (const raw of (Array.isArray(newEvents) ? newEvents : [])) {
      if (!raw || !raw.trackingUuid || !raw.eventType) continue;
      const ev = {
        ...raw,
        date: raw.date || todayStr,
        timestamp: raw.timestamp || nowIso
      };
      ev.eventId = raw.eventId || buildAuditEventId(ev);
      if (seenNewIds.has(ev.eventId)) continue;
      seenNewIds.add(ev.eventId);
      dedupedNew.push(ev);
    }

    if (isTeamRoot && ledgerDir && dedupedNew.length > 0) {
      const todayFileName = `ledger-${todayStr}.json`;
      let doc = {
        schemaVersion: 'ledgerui.audit.v1',
        date: todayStr,
        ledgerId: activeLedgerId || '',
        updatedAt: nowIso,
        eventCount: 0,
        events: []
      };
      try {
        const existingFh = await ledgerDir.getFileHandle(todayFileName, { create: false });
        const parsed = JSON.parse(await (await existingFh.getFile()).text());
        if (parsed && Array.isArray(parsed.events)) {
          doc = {
            ...doc,
            ...parsed,
            events: parsed.events
          };
        }
      } catch (_) { /* first write for today */ }

      const existingIds = new Set(doc.events.map((e) => e && e.eventId).filter(Boolean));
      for (const ev of dedupedNew) {
        if (!existingIds.has(ev.eventId)) {
          doc.events.push(ev);
          existingIds.add(ev.eventId);
          appendedCount++;
        }
      }

      if (appendedCount > 0) {
        doc.updatedAt = nowIso;
        doc.eventCount = doc.events.length;
        try {
          const fh = await ledgerDir.getFileHandle(todayFileName, { create: true });
          const writable = await fh.createWritable();
          await writable.write(JSON.stringify(doc, null, 2));
          await writable.close();
        } catch (err) {
          auditWritten = false;
          warnings.push(`Could not write _Ledger/${todayFileName}: ${err.message}`);
        }
      }
    }

    // Load recent daily audit ledger files (up to 30 newest days) into IndexedDB
    const allAuditEvents = [];
    if (ledgerDir) {
      const dailyFiles = [];
      try {
        for await (const entry of ledgerDir.values()) {
          if (entry.kind === 'file' && /^ledger-\d{4}-\d{2}-\d{2}\.json$/i.test(entry.name)) {
            dailyFiles.push(entry);
          }
        }
      } catch (_) { /* ignore */ }
      dailyFiles.sort((a, b) => b.name.localeCompare(a.name));
      for (const entry of dailyFiles.slice(0, 30)) {
        try {
          const parsed = JSON.parse(await (await entry.getFile()).text());
          if (parsed && Array.isArray(parsed.events)) {
            const pLid = String(parsed.ledgerId || '').trim().toLowerCase();
            if (isTeamRoot && activeLedgerId && pLid && pLid !== activeLedgerId) continue;
            parsed.events.forEach((ev) => {
              if (ev && ev.eventId && ev.trackingUuid) allAuditEvents.push(ev);
            });
          }
        } catch (_) { /* skip malformed daily ledger */ }
      }
    }

    if (window.LedgerDB && typeof window.LedgerDB.replaceAllAuditEvents === 'function') {
      await window.LedgerDB.replaceAllAuditEvents(allAuditEvents).catch(() => {});
    }

    return { auditWritten, appendedCount, totalLoaded: allAuditEvents.length };
  }

  async function syncSharedQueueSnapshot(
    rootHandle,
    { isTeamRoot = true, activeLedgerId = '', ledgerName = '', overlayDocs = null, forceWrite = false, warnings = [] } = {}
  ) {
    const cleanLedgerId = String(activeLedgerId || '').trim().toLowerCase();
    let sqDir = null;
    let sharedQueueError = '';
    let sharedQueueWritten = false;
    let sharedQueueUpdated = false;

    if (isTeamRoot) {
      try {
        sqDir = await rootHandle.getDirectoryHandle('_SharedQueue', { create: true });
      } catch (err) {
        sharedQueueError = err && err.message ? err.message : 'Unable to create or open _SharedQueue/ folder.';
        warnings.push(
          `Could not write _SharedQueue/shared-queue.json (${sharedQueueError}). Reconnect the Team Root folder and grant edit permission.`
        );
      }
    } else {
      sqDir = await ensureSubDir(rootHandle, '_SharedQueue', false);
    }

    const itemsDir = sqDir ? await ensureSubDir(sqDir, 'items', false) : null;
    const claimsDir = sqDir ? await ensureSubDir(sqDir, 'claims', isTeamRoot) : null;

    // 1. Read all claims from _SharedQueue/claims/
    const claimsByTracking = new Map();
    if (claimsDir) {
      try {
        for await (const entry of claimsDir.values()) {
          if (entry.kind !== 'file' || !entry.name.toLowerCase().endsWith('.json')) continue;
          try {
            const parsed = JSON.parse(await (await entry.getFile()).text());
            if (!parsed || parsed.schemaVersion !== 'trackerui.queue.claim.v1') continue;
            const clLedger = String(parsed.ledgerId || '').trim().toLowerCase();
            if (isTeamRoot && cleanLedgerId && clLedger && clLedger !== cleanLedgerId) continue;
            const tid = String(parsed.trackingUuid || '').trim().toLowerCase();
            if (!tid) continue;
            if (!claimsByTracking.has(tid)) claimsByTracking.set(tid, []);
            claimsByTracking.get(tid).push({ ...parsed, trackingUuid: tid, _fileName: entry.name });
          } catch (_) { /* ignore malformed claim */ }
        }
      } catch (_) { /* ignore unreadable claimsDir */ }
    }

    // 2. Read existing _SharedQueue/shared-queue.json and fallback _SharedQueue/items/*.json
    const existingQueueItemsMap = new Map();
    const manualItemFileNames = new Map();
    let existingSnapshotSig = '';
    let hasSnapshotFileOnDisk = false;

    if (sqDir) {
      try {
        const snapFh = await sqDir.getFileHandle('shared-queue.json', { create: false });
        const snapParsed = JSON.parse(await (await snapFh.getFile()).text());
        if (snapParsed && typeof snapParsed === 'object') {
          existingSnapshotSig = String(snapParsed.syncSignature || '');
          const rawList = Array.isArray(snapParsed.items)
            ? snapParsed.items
            : (Array.isArray(snapParsed.records) ? snapParsed.records : null);
          if (Array.isArray(rawList)) {
            hasSnapshotFileOnDisk = true;
            for (const item of rawList) {
              if (!item || typeof item !== 'object') continue;
              const tid = String(item.trackingUuid || '').trim().toLowerCase();
              if (!tid) continue;
              existingQueueItemsMap.set(tid, item);
            }
          }
        }
      } catch (_) { /* snapshot does not exist yet or is unreadable */ }
    }

    if (itemsDir) {
      try {
        for await (const entry of itemsDir.values()) {
          if (entry.kind !== 'file' || !entry.name.toLowerCase().endsWith('.json')) continue;
          try {
            const parsed = JSON.parse(await (await entry.getFile()).text());
            if (!parsed || parsed.schemaVersion !== 'trackerui.queue.item.v1') continue;
            const tid = String(parsed.trackingUuid || '').trim().toLowerCase();
            if (!tid) continue;
            manualItemFileNames.set(tid, entry.name);
            existingQueueItemsMap.set(tid, parsed);
          } catch (_) { /* ignore malformed queue item */ }
        }
      } catch (_) { /* ignore unreadable itemsDir */ }
    }

    // 3. Aggregate & UUID-deduplicate synced records from IndexedDB
    const [allSyncedRecs, resolvedOverlays] = await Promise.all([
      window.LedgerDB.getAllRecords(),
      Array.isArray(overlayDocs) ? Promise.resolve(overlayDocs) : window.LedgerDB.getAllOverlays()
    ]);
    const overlayByUuid = new Map((resolvedOverlays || []).map((o) => [o.trackingUuid, o]));

    const agentLatestActivity = new Map(); // agentKey -> { latestSeenDate, latestSeenMs, latestAccessedAt }
    (allSyncedRecs || []).forEach((rec) => {
      if (!rec) return;
      const agKeys = [
        String(rec.agentUuid || '').trim().toLowerCase(),
        normalizeAgentSlug(rec.agentName || '')
      ].filter(Boolean);
      const recDateStr = rec.lastSeenDate || rec.latestSheetName || '';
      const recDateMs = parseDateMs(recDateStr);
      const recAccess = rec.lastAccessedAt || rec.exportedAt || '';
      agKeys.forEach((k) => {
        const prev = agentLatestActivity.get(k);
        if (!prev || recDateMs > prev.latestSeenMs) {
          agentLatestActivity.set(k, {
            latestSeenDate: recDateStr || (prev ? prev.latestSeenDate : ''),
            latestSeenMs: Math.max(recDateMs, prev ? prev.latestSeenMs : 0),
            latestAccessedAt: recAccess || (prev ? prev.latestAccessedAt : '')
          });
        } else if (recAccess && (!prev.latestAccessedAt || recAccess > prev.latestAccessedAt)) {
          prev.latestAccessedAt = recAccess;
        }
      });
    });

    const groupedByUuid = new Map();
    (allSyncedRecs || []).forEach((rec) => {
      if (!rec) return;
      const tid = String(rec.trackingUuid || '').trim().toLowerCase();
      if (!tid) return;
      if (!groupedByUuid.has(tid)) {
        groupedByUuid.set(tid, [rec]);
      } else {
        groupedByUuid.get(tid).push(rec);
      }
    });

    function deterministicCollisionUuid(tid, agentSlug) {
      if (window.LedgerXlsxParser && typeof window.LedgerXlsxParser.deterministicAgentUuid === 'function') {
        return window.LedgerXlsxParser.deterministicAgentUuid(`collision::${tid}::${agentSlug}`);
      }
      const hex = stableHashFallback(`${tid}::${agentSlug}`).replace(/^rec-/, '').padEnd(32, '0');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`.toLowerCase();
    }

    const finalGrouped = new Map();
    for (const [tid, group] of groupedByUuid.entries()) {
      const preClaim = resolveWinningClaim(claimsByTracking.get(tid) || []) ||
        (existingQueueItemsMap.get(tid) && existingQueueItemsMap.get(tid).winningClaim);
      const distinctAgents = Array.from(new Set(group.map((r) => normalizeAgentSlug(r.agentName || '')))).sort();
      if (!preClaim && distinctAgents.length > 1) {
        // Keep unclaimed rows belonging to different agents separate so copied template UUIDs never drop an agent's row
        distinctAgents.forEach((agSlug, idx) => {
          const agGroup = group.filter((r) => normalizeAgentSlug(r.agentName || '') === agSlug);
          const outTid = idx === 0 ? tid : deterministicCollisionUuid(tid, agSlug);
          finalGrouped.set(outTid, { baseTid: tid, group: agGroup });
        });
      } else {
        finalGrouped.set(tid, { baseTid: tid, group });
      }
    }

    const dedupByUuid = new Map();
    for (const [tid, entry] of finalGrouped.entries()) {
      const { baseTid, group } = entry;
      const existingItem = existingQueueItemsMap.get(tid) || existingQueueItemsMap.get(baseTid);
      let activeClaim = resolveWinningClaim(claimsByTracking.get(tid) || claimsByTracking.get(baseTid) || []);
      if (!activeClaim && existingItem && existingItem.winningClaim && existingItem.winningClaim.claimState === 'claimed') {
        activeClaim = existingItem.winningClaim;
      }
      const claimAgentUuid = activeClaim ? String(activeClaim.agentUuid || '').trim().toLowerCase() : '';
      const claimAgentSlug = activeClaim ? normalizeAgentSlug(activeClaim.agentName || '') : '';
      const matchesClaimant = (rec) => {
        if (!activeClaim) return 0;
        const rUuid = String(rec.agentUuid || '').trim().toLowerCase();
        const rSlug = normalizeAgentSlug(rec.agentName || '');
        if ((claimAgentUuid && rUuid && rUuid === claimAgentUuid) || (claimAgentSlug && rSlug && rSlug === claimAgentSlug)) {
          return 1;
        }
        return 0;
      };

      if (group.length === 1) {
        const single = group[0];
        dedupByUuid.set(
          tid,
          isDoneStatus(single.status) && single.isOverdue
            ? { ...single, isOverdue: false }
            : single
        );
        continue;
      }

      const sorted = [...group].sort((a, b) => {
        const dA = parseDateMs(a.lastSeenDate || a.latestSheetName);
        const dB = parseDateMs(b.lastSeenDate || b.latestSheetName);
        if (dA !== dB) return dA - dB;
        const compA = isDoneStatus(a.status) ? 1 : 0;
        const compB = isDoneStatus(b.status) ? 1 : 0;
        if (compA !== compB) return compA - compB;
        const clA = matchesClaimant(a);
        const clB = matchesClaimant(b);
        if (clA !== clB) return clA - clB;
        return compareSyncedRecordRecency(a, b);
      });
      const winner = sorted[sorted.length - 1];
      let earliestFirstSeen = winner.firstSeenDate || '';
      let earliestFirstMs = parseDateMs(earliestFirstSeen) || Number.MAX_SAFE_INTEGER;
      const timelineMap = new Map();
      const distinctDates = new Set();

      for (const item of sorted) {
        const fMs = parseDateMs(item.firstSeenDate);
        if (fMs > 0 && fMs < earliestFirstMs) {
          earliestFirstMs = fMs;
          earliestFirstSeen = item.firstSeenDate;
        }
        for (const t of (Array.isArray(item.timeline) ? item.timeline : [])) {
          const tKey = `${t.date || t.sheetName || ''}::${t.sheetName || ''}::${t.rowNumber || ''}`;
          timelineMap.set(tKey, t);
          if (t.date || t.sheetName) distinctDates.add(t.date || t.sheetName);
        }
      }

      const mergedTimeline = Array.from(timelineMap.values()).sort(
        (a, b) => parseDateMs(a.date || a.sheetName) - parseDateMs(b.date || b.sheetName)
      );
      const maxCarry = Math.max(Number(winner.carryCount || 1), distinctDates.size || 0);

      dedupByUuid.set(tid, {
        ...winner,
        firstSeenDate: earliestFirstSeen || winner.firstSeenDate || '',
        carryCount: maxCarry,
        timeline: mergedTimeline.length > 0 ? mergedTimeline : (winner.timeline || []),
        isOverdue: isDoneStatus(winner.status) ? false : Boolean(winner.isOverdue)
      });
    }

    // 4. Build consolidated queue items array, collect daily audit ledger events, and determine prunable claims/items
    const nowIso = new Date().toISOString();
    const todayYyyyMmDd = getLocalYyyyMmDd(nowIso);
    const snapshotItems = [];
    const pendingAuditEvents = [];
    const claimsToPrune = new Set();
    const itemsToPrune = new Set();

    for (const [tid, rec] of dedupByUuid.entries()) {
      const existingItem = existingQueueItemsMap.get(tid);
      const ov = overlayByUuid.get(tid) || overlayByUuid.get(String(rec.trackingUuid || '').toLowerCase()) || null;
      const eff = resolveEffectiveOverlayState(rec, ov);
      const effectiveStatus = eff.effectiveStatus;
      const effectiveIsOverdue = eff.effectiveIsOverdue;
      const effectiveFlagged = eff.effectiveFlagged;
      const agActivity =
        agentLatestActivity.get(String(rec.agentUuid || '').trim().toLowerCase()) ||
        agentLatestActivity.get(normalizeAgentSlug(rec.agentName || '')) ||
        { latestSeenDate: rec.lastSeenDate || '', latestAccessedAt: rec.lastAccessedAt || rec.exportedAt || '' };

      const computedPriority =
        effectiveFlagged || effectiveIsOverdue
          ? 'Urgent'
          : (ov && Array.isArray(ov.tags) && ov.tags.some((t) => /urgent|high|priority|escalat/i.test(t))
              ? 'High'
              : ((existingItem && existingItem.priority) || 'Normal'));

      const isDone = isDoneStatus(effectiveStatus);
      const queueStatus = isDone ? 'Completed' : 'Open';
      const ticketClaims = claimsByTracking.get(tid) || [];
      let winningClaim = resolveWinningClaim(ticketClaims);
      if (!winningClaim && existingItem && existingItem.winningClaim && existingItem.winningClaim.claimState === 'claimed') {
        // Only preserve prior snapshot claim if not yet confirmed in mirror and still from today
        const prevClaimDay = getLocalYyyyMmDd(existingItem.winningClaim.claimedAt);
        if (prevClaimDay && prevClaimDay === todayYyyyMmDd && !isDone) {
          winningClaim = existingItem.winningClaim;
        }
      }

      // Diff against prior snapshot for Daily Audit Ledger
      const recAgentSlug = normalizeAgentSlug(rec.agentName || '');
      const recAgentUuid = String(rec.agentUuid || '').trim().toLowerCase();
      const recDateYmd = getLocalYyyyMmDd(rec.lastSeenDate || rec.latestSheetName);
      if (!existingItem) {
        pendingAuditEvents.push({
          date: todayYyyyMmDd,
          timestamp: nowIso,
          trackingUuid: tid,
          eventType: 'created',
          agentUuid: recAgentUuid,
          agentName: rec.agentName || 'Unnamed Agent',
          toStatus: rec.status || 'Pending',
          ticketNumber: rec.ticketNumber || '',
          subject: rec.subject || '',
          sourceFile: rec.sourceFile || rec.workbookFileName || ''
        });
      } else {
        const prevOwnerName = (existingItem.ownerActivity && existingItem.ownerActivity.agentName) || '';
        const prevOwnerSlug = normalizeAgentSlug(prevOwnerName);
        if (prevOwnerName && prevOwnerSlug !== 'unnamed-agent' && recAgentSlug !== prevOwnerSlug) {
          pendingAuditEvents.push({
            date: todayYyyyMmDd,
            timestamp: nowIso,
            trackingUuid: tid,
            eventType: 'reassigned',
            fromAgent: prevOwnerName,
            toAgent: rec.agentName || 'Unnamed Agent',
            agentUuid: recAgentUuid,
            agentName: rec.agentName || 'Unnamed Agent',
            ticketNumber: rec.ticketNumber || '',
            subject: rec.subject || '',
            sourceFile: rec.sourceFile || rec.workbookFileName || ''
          });
        }
        const prevStatus = String((existingItem.payload && existingItem.payload.status) || '').trim();
        const currStatus = String(rec.status || 'Pending').trim();
        if (prevStatus && currStatus && prevStatus.toLowerCase() !== currStatus.toLowerCase()) {
          pendingAuditEvents.push({
            date: todayYyyyMmDd,
            timestamp: nowIso,
            trackingUuid: tid,
            eventType: 'status_changed',
            agentUuid: recAgentUuid,
            agentName: rec.agentName || 'Unnamed Agent',
            fromStatus: prevStatus,
            toStatus: currStatus,
            ticketNumber: rec.ticketNumber || '',
            subject: rec.subject || '',
            sourceFile: rec.sourceFile || rec.workbookFileName || ''
          });
        }
      }

      // Evaluate claim receipts for audit logging & safe post-sync pruning
      for (const cl of ticketClaims) {
        const clUuid = String(cl.agentUuid || '').trim().toLowerCase();
        const clSlug = normalizeAgentSlug(cl.agentName || '');
        const clDay = getLocalYyyyMmDd(cl.claimedAt);
        if (cl.claimState === 'released') {
          pendingAuditEvents.push({
            date: todayYyyyMmDd,
            timestamp: cl.claimedAt || nowIso,
            trackingUuid: tid,
            eventType: 'released',
            agentUuid: clUuid,
            agentName: cl.agentName || 'Agent',
            claimedAt: cl.claimedAt || '',
            ticketNumber: rec.ticketNumber || '',
            subject: rec.subject || '',
            sourceFile: cl._fileName || ''
          });
          if (cl._fileName) claimsToPrune.add(cl._fileName);
          continue;
        }

        pendingAuditEvents.push({
          date: todayYyyyMmDd,
          timestamp: cl.claimedAt || nowIso,
          trackingUuid: tid,
          eventType: 'claimed',
          fromAgent: cl.fromAgentName || (existingItem && existingItem.ownerActivity && existingItem.ownerActivity.agentName) || '',
          toAgent: cl.agentName || 'Agent',
          agentUuid: clUuid,
          agentName: cl.agentName || 'Agent',
          claimedAt: cl.claimedAt || '',
          takeover: Boolean(cl.takeover),
          ticketNumber: rec.ticketNumber || '',
          subject: rec.subject || '',
          sourceFile: cl.targetWorkbook || cl._fileName || ''
        });

        const matchesClaimant = (clUuid && recAgentUuid && clUuid === recAgentUuid) || (clSlug && recAgentSlug && clSlug === recAgentSlug);
        const claimConfirmedInMirror = Boolean(
          matchesClaimant && (isDone || !clDay || (recDateYmd && recDateYmd >= clDay))
        );
        const isSuperseded = Boolean(winningClaim && winningClaim !== cl);
        const isPriorDayStale = Boolean(clDay && clDay < todayYyyyMmDd);

        if (claimConfirmedInMirror) {
          pendingAuditEvents.push({
            date: todayYyyyMmDd,
            timestamp: nowIso,
            trackingUuid: tid,
            eventType: 'claim_confirmed',
            toAgent: cl.agentName || rec.agentName || 'Agent',
            agentUuid: recAgentUuid || clUuid,
            agentName: rec.agentName || cl.agentName || 'Agent',
            claimedAt: cl.claimedAt || '',
            ticketNumber: rec.ticketNumber || '',
            subject: rec.subject || '',
            sourceFile: rec.sourceFile || rec.workbookFileName || ''
          });
          if (cl._fileName) claimsToPrune.add(cl._fileName);
          if (winningClaim === cl) {
            winningClaim = null; // Mirror now owns the ticket; clear ephemeral claim overlay
          }
        } else if (isDone || isSuperseded || isPriorDayStale) {
          if (cl._fileName) claimsToPrune.add(cl._fileName);
          if (winningClaim === cl && (isDone || isPriorDayStale)) {
            winningClaim = null;
          }
        }
      }

      if (manualItemFileNames.has(tid)) {
        // Manually posted ticket is now confirmed inside an agent's synced mirror/workbook
        itemsToPrune.add(manualItemFileNames.get(tid));
      }

      const cleanWinningClaim = stripInternalClaimFields(winningClaim);
      const ovSig = ov
        ? `${effectiveFlagged}::${ov.flagUpdatedAt || ''}::${eff.hasStatusOverride ? ov.statusOverride : ''}::${ov.statusUpdatedAt || ''}::${(ov.tags || []).join(',')}::${ov.noteUpdatedAt || ''}::${ov.ledgerNote || ''}`
        : `${effectiveFlagged}`;
      const claimSig = cleanWinningClaim
        ? `${cleanWinningClaim.agentUuid}@${cleanWinningClaim.claimedAt || ''}@${Boolean(cleanWinningClaim.takeover)}`
        : '';

      const itemSignature = [
        cleanLedgerId,
        effectiveStatus || '',
        rec.notes || '',
        rec.lastSeenDate || '',
        rec.agentUuid || '',
        rec.agentName || '',
        agActivity.latestSeenDate || '',
        agActivity.latestAccessedAt || '',
        computedPriority,
        queueStatus,
        ovSig,
        claimSig
      ].join('|');

      const stableUpdatedAt =
        existingItem && existingItem.syncSignature === itemSignature && existingItem.updatedAt
          ? existingItem.updatedAt
          : nowIso;

      snapshotItems.push({
        schemaVersion: 'trackerui.queue.item.v1',
        ledgerId: cleanLedgerId || rec.ledgerId || '',
        trackingUuid: tid,
        createdAt: (existingItem && existingItem.createdAt) || rec.exportedAt || nowIso,
        updatedAt: stableUpdatedAt,
        syncSignature: itemSignature,
        sourceKind: (existingItem && existingItem.sourceKind === 'manual-queue') ? 'manual-queue' : 'ledger-auto',
        createdBy: {
          actorUuid: rec.agentUuid || (existingItem && existingItem.createdBy && existingItem.createdBy.actorUuid) || '',
          actorName: rec.agentName || (existingItem && existingItem.createdBy && existingItem.createdBy.actorName) || 'Team',
          sourceApp: 'LedgerUI'
        },
        ownerActivity: {
          agentUuid: rec.agentUuid || '',
          agentName: rec.agentName || 'Unnamed Agent',
          lastSeenDate: rec.lastSeenDate || rec.latestSheetName || '',
          agentLatestSeenDate: agActivity.latestSeenDate || rec.lastSeenDate || '',
          lastAccessedAt: rec.lastAccessedAt || agActivity.latestAccessedAt || rec.exportedAt || '',
          workbookFileName: rec.workbookFileName || '',
          firstSeenDate: rec.firstSeenDate || '',
          carryCount: Number(rec.carryCount || 1),
          isOverdue: Boolean(effectiveIsOverdue)
        },
        overlay: (ov || effectiveFlagged || eff.effectiveFlagUpdatedAt)
          ? {
              tags: ov && Array.isArray(ov.tags) ? ov.tags : [],
              flagged: effectiveFlagged,
              flagUpdatedAt: eff.effectiveFlagUpdatedAt || '',
              flaggedBy: eff.effectiveFlaggedBy || '',
              statusOverride: eff.hasStatusOverride ? ov.statusOverride : '',
              statusBase: (ov && ov.statusBase) || '',
              statusUpdatedAt: (ov && ov.statusUpdatedAt) || '',
              statusUpdatedBy: (ov && ov.statusUpdatedBy) || '',
              ledgerNotes: (ov && Array.isArray(ov.ledgerNotes)) ? ov.ledgerNotes : [],
              ledgerNote: (ov && ov.ledgerNote) || '',
              noteUpdatedAt: (ov && ov.noteUpdatedAt) || '',
              updatedAt: (ov && ov.updatedAt) || ''
            }
          : null,
        priority: computedPriority,
        queueStatus,
        winningClaim: cleanWinningClaim,
        payload: {
          parentTrackingUuid: rec.parentTrackingUuid || (tid !== String(rec.trackingUuid || '').toLowerCase() ? rec.trackingUuid : null) || null,
          subject: rec.subject || '',
          ticketNumber: rec.ticketNumber || '',
          masterTicketNumber: rec.masterTicketNumber || '',
          subTicketNumbers: Array.isArray(rec.subTicketNumbers) ? rec.subTicketNumbers : [],
          brokerName: rec.brokerName || '',
          masterNumber: rec.masterNumber || '',
          bidderNumber: rec.bidderNumber || '',
          requestedAction: rec.requestedAction || '',
          actionCategory: rec.actionCategory || '',
          yardNumber: rec.yardNumber || '',
          lotNumbers: rec.lotNumbers || '',
          notes: rec.notes || '',
          status: effectiveStatus,
          flagged: effectiveFlagged,
          firstSeenDate: rec.firstSeenDate || '',
          lastSeenDate: rec.lastSeenDate || rec.latestSheetName || '',
          carryCount: Number(rec.carryCount || 1),
          isOverdue: Boolean(effectiveIsOverdue),
          timeline: Array.isArray(rec.timeline) ? rec.timeline : [],
          customValues: rec.customValues || {}
        }
      });
    }

    // Preserve standalone manual / TrackerUI-published queue items not yet present in dedupByUuid
    for (const [tid, existingItem] of existingQueueItemsMap.entries()) {
      if (dedupByUuid.has(tid)) continue;
      const qLedger = String(existingItem.ledgerId || '').trim().toLowerCase();
      if (isTeamRoot && cleanLedgerId && qLedger && qLedger !== cleanLedgerId) continue;

      const isStandaloneManual =
        existingItem.sourceKind === 'manual-queue' ||
        (existingItem.createdBy && existingItem.createdBy.sourceApp === 'TrackerUI') ||
        !existingItem.sourceKind;
      if (!isStandaloneManual) continue;

      const ticketClaims = claimsByTracking.get(tid) || [];
      let winningClaim = resolveWinningClaim(ticketClaims);
      if (!winningClaim && existingItem.winningClaim && existingItem.winningClaim.claimState === 'claimed') {
        winningClaim = existingItem.winningClaim;
      }
      const p = existingItem.payload || {};
      const queueStatus =
        existingItem.queueStatus === 'Completed' || isDoneStatus(p.status) ? 'Completed' : 'Open';

      for (const cl of ticketClaims) {
        if (cl.claimState === 'released') {
          pendingAuditEvents.push({
            date: todayYyyyMmDd,
            timestamp: cl.claimedAt || nowIso,
            trackingUuid: tid,
            eventType: 'released',
            agentUuid: String(cl.agentUuid || '').toLowerCase(),
            agentName: cl.agentName || 'Agent',
            claimedAt: cl.claimedAt || '',
            ticketNumber: p.ticketNumber || '',
            subject: p.subject || '',
            sourceFile: cl._fileName || ''
          });
          if (cl._fileName) claimsToPrune.add(cl._fileName);
        } else {
          pendingAuditEvents.push({
            date: todayYyyyMmDd,
            timestamp: cl.claimedAt || nowIso,
            trackingUuid: tid,
            eventType: 'claimed',
            fromAgent: cl.fromAgentName || 'Unassigned Team Queue',
            toAgent: cl.agentName || 'Agent',
            agentUuid: String(cl.agentUuid || '').toLowerCase(),
            agentName: cl.agentName || 'Agent',
            claimedAt: cl.claimedAt || '',
            takeover: Boolean(cl.takeover),
            ticketNumber: p.ticketNumber || '',
            subject: p.subject || '',
            sourceFile: cl.targetWorkbook || cl._fileName || ''
          });
          if (winningClaim && winningClaim !== cl && cl._fileName) {
            claimsToPrune.add(cl._fileName);
          }
        }
      }

      snapshotItems.push({
        ...existingItem,
        schemaVersion: 'trackerui.queue.item.v1',
        ledgerId: qLedger || cleanLedgerId,
        trackingUuid: tid,
        sourceKind: existingItem.sourceKind || 'manual-queue',
        queueStatus,
        winningClaim: stripInternalClaimFields(winningClaim),
        syncSignature:
          existingItem.syncSignature ||
          [qLedger || cleanLedgerId, p.subject || '', p.status || '', existingItem.priority || 'Normal', queueStatus].join('|')
      });
    }

    // 5. Sort deterministically: Open before Completed, Unclaimed before Claimed, Priority desc, newest date desc
    snapshotItems.sort((a, b) => {
      const doneA = a.queueStatus === 'Completed' ? 1 : 0;
      const doneB = b.queueStatus === 'Completed' ? 1 : 0;
      if (doneA !== doneB) return doneA - doneB;

      const claimedA = a.winningClaim ? 1 : 0;
      const claimedB = b.winningClaim ? 1 : 0;
      if (claimedA !== claimedB) return claimedA - claimedB;

      const prioDiff = priorityRank(b.priority) - priorityRank(a.priority);
      if (prioDiff !== 0) return prioDiff;

      const dateA =
        parseDateMs((a.ownerActivity && a.ownerActivity.lastSeenDate) || (a.payload && a.payload.lastSeenDate)) ||
        Date.parse(a.createdAt || '') ||
        0;
      const dateB =
        parseDateMs((b.ownerActivity && b.ownerActivity.lastSeenDate) || (b.payload && b.payload.lastSeenDate)) ||
        Date.parse(b.createdAt || '') ||
        0;
      if (dateA !== dateB) return dateB - dateA;

      return String(a.trackingUuid).localeCompare(String(b.trackingUuid));
    });

    const snapshotSignature = stableHashFallback(
      `${cleanLedgerId}||${snapshotItems
        .map((i) => {
          const c = i.winningClaim
            ? `${i.winningClaim.agentUuid}@${i.winningClaim.claimedAt || ''}@${Boolean(i.winningClaim.takeover)}`
            : '';
          return `${i.trackingUuid}:${i.syncSignature || ''}::${c}`;
        })
        .join('\n')}`
    );

    // 6. Write consolidated single file _SharedQueue/shared-queue.json when in Team Root mode
    if (isTeamRoot && sqDir) {
      const needsWrite = Boolean(forceWrite) || !hasSnapshotFileOnDisk || existingSnapshotSig !== snapshotSignature;
      if (needsWrite) {
        const openUnclaimedCount = snapshotItems.filter((i) => i.queueStatus !== 'Completed' && !i.winningClaim).length;
        const snapshotDoc = {
          schemaVersion: 'trackerui.queue.snapshot.v1',
          ledgerId: cleanLedgerId,
          ledgerName: ledgerName || '',
          updatedAt: nowIso,
          exportedAt: nowIso,
          syncSignature: snapshotSignature,
          itemCount: snapshotItems.length,
          openCount: openUnclaimedCount,
          items: snapshotItems
        };
        try {
          const fh = await sqDir.getFileHandle('shared-queue.json', { create: true });
          const writable = await fh.createWritable();
          await writable.write(JSON.stringify(snapshotDoc, null, 2));
          await writable.close();
          sharedQueueWritten = true;
          sharedQueueUpdated = true;
        } catch (writeErr) {
          sharedQueueError = writeErr && writeErr.message ? writeErr.message : 'Write failed.';
          sharedQueueWritten = false;
          warnings.push(
            `Could not write _SharedQueue/shared-queue.json (${sharedQueueError}). Reconnect the Team Root folder and grant edit permission.`
          );
          console.warn('Could not write _SharedQueue/shared-queue.json:', writeErr);
        }
      } else {
        sharedQueueWritten = true;
        sharedQueueUpdated = false;
      }
    }

    // 7. Append diff-only events to daily _Ledger/ledger-YYYY-MM-DD.json & hydrate audit IndexedDB store
    const auditRes = await appendAndLoadDailyAuditLedger(rootHandle, {
      isTeamRoot,
      activeLedgerId: cleanLedgerId,
      newEvents: pendingAuditEvents,
      warnings
    });

    // 8. Prune confirmed/completed/released/stale claim files & consumed manual items AFTER safe writes
    let claimsPruned = 0;
    let itemsPruned = 0;
    if (isTeamRoot && sharedQueueWritten && auditRes.auditWritten) {
      if (claimsDir && typeof claimsDir.removeEntry === 'function') {
        for (const fname of claimsToPrune) {
          try {
            await claimsDir.removeEntry(fname);
            claimsPruned++;
          } catch (_) { /* ignore missing or locked */ }
        }
      }
      if (itemsDir && typeof itemsDir.removeEntry === 'function') {
        for (const fname of itemsToPrune) {
          try {
            await itemsDir.removeEntry(fname);
            itemsPruned++;
          } catch (_) { /* ignore missing or locked */ }
        }
      }
    }

    await window.LedgerDB.replaceAllQueueItems(snapshotItems);

    return {
      queueDocs: snapshotItems,
      sharedQueueWritten,
      sharedQueueUpdated,
      sharedQueueError,
      auditEventsAppended: auditRes.appendedCount,
      claimsPruned,
      itemsPruned
    };
  }

  async function saveActorOverlay(
    rootHandle,
    manifest,
    actorIdentity,
    trackingUuid,
    { tags, flagged, ledgerNote, ledgerNotes = null, appendNoteText = '', statusOverride = '', statusBase = '', previousStatus = '', previousFlagged }
  ) {
    if (!rootHandle) throw new Error('Connect a Team Root folder first.');
    const ledgerDir = await ensureSubDir(rootHandle, '_Ledger', true);
    if (!ledgerDir) throw new Error('Could not access _Ledger/ inside Team Root.');
    const actorUuid = String(actorIdentity.actorUuid || generateUuid()).toLowerCase();
    const actorName = actorIdentity.actorName || 'Coordinator';
    const fileName = `overlays_${actorUuid}.json`;
    const activeLedgerId = (manifest && manifest.ledgerId) || '';

    let doc = {
      schemaVersion: 'ledgerui.overlay.v1',
      ledgerId: activeLedgerId,
      actorUuid,
      actorName,
      updatedAt: new Date().toISOString(),
      overlays: {}
    };

    try {
      const existingFh = await ledgerDir.getFileHandle(fileName, { create: false });
      const parsed = JSON.parse(await (await existingFh.getFile()).text());
      if (parsed && typeof parsed.overlays === 'object') {
        doc.overlays = parsed.overlays;
      }
    } catch (_) { /* first write for actor */ }

    const cleanTags = Array.from(new Set((tags || []).map((t) => String(t).trim()).filter(Boolean)));
    const cleanFlagged = Boolean(flagged);
    const cleanStatusOverride = String(statusOverride || '').trim();
    const cleanStatusBase = String(statusBase || '').trim();
    const tid = String(trackingUuid).trim().toLowerCase();
    const nowIso = new Date().toISOString();
    const prevEntry = doc.overlays[tid] && typeof doc.overlays[tid] === 'object' ? doc.overlays[tid] : {};

    let nextActorNotes = Array.isArray(ledgerNotes)
      ? normalizeActorLedgerNotes({ ledgerNotes }, actorName, actorUuid, nowIso)
      : normalizeActorLedgerNotes(
          prevEntry.ledgerNotes || prevEntry.ledgerNote ? prevEntry : { ledgerNote },
          actorName,
          actorUuid,
          prevEntry.noteUpdatedAt || prevEntry.updatedAt || nowIso
        );

    const addedNotes = [];
    const cleanAppend = String(appendNoteText || '').trim();
    if (cleanAppend) {
      cleanAppend.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).forEach((line) => {
        const parsedLine = window.LedgerXlsxParser && typeof window.LedgerXlsxParser.parseUniformNoteLine === 'function'
          ? window.LedgerXlsxParser.parseUniformNoteLine(line)
          : null;
        const textOnly = parsedLine ? parsedLine.coreText : line;
        if (!textOnly) return;
        const newEntry = {
          noteId: `note-${generateUuid().replace(/-/g, '').slice(0, 12)}`,
          timestamp: nowIso,
          formattedStamp: formatUniformTimestamp(nowIso),
          authorUuid: actorUuid,
          authorName: actorName,
          text: textOnly
        };
        nextActorNotes.push(newEntry);
        addedNotes.push(newEntry);
      });
    }

    const cleanNote = nextActorNotes.map(formatLedgerNoteEntryLine).filter(Boolean).join('\n');
    const noteUpdatedAt = addedNotes.length > 0
      ? nowIso
      : (nextActorNotes.length > 0 ? (nextActorNotes[nextActorNotes.length - 1].timestamp || String(prevEntry.noteUpdatedAt || nowIso)) : '');

    const flagChanged = previousFlagged !== undefined
      ? cleanFlagged !== Boolean(previousFlagged)
      : (prevEntry.flagged !== undefined ? cleanFlagged !== Boolean(prevEntry.flagged) : cleanFlagged);
    const flagUpdatedAt = flagChanged ? nowIso : String(prevEntry.flagUpdatedAt || '');
    const flaggedBy = flagChanged ? actorName : String(prevEntry.flaggedBy || '');

    const prevStatusOverride = String(prevEntry.statusOverride || '').trim();
    const statusOverrideChanged = cleanStatusOverride !== prevStatusOverride;
    const statusUpdatedAt = statusOverrideChanged ? nowIso : String(prevEntry.statusUpdatedAt || '');
    const statusUpdatedBy = statusOverrideChanged ? actorName : String(prevEntry.statusUpdatedBy || '');

    const hasExplicitTombstone = Boolean(
      (!cleanFlagged && flagUpdatedAt) ||
      (!cleanStatusOverride && statusUpdatedAt)
    );

    if (cleanTags.length === 0 && !cleanFlagged && nextActorNotes.length === 0 && !cleanStatusOverride && !hasExplicitTombstone) {
      delete doc.overlays[tid];
    } else {
      doc.overlays[tid] = {
        tags: cleanTags,
        flagged: cleanFlagged,
        flagUpdatedAt,
        flaggedBy,
        statusOverride: cleanStatusOverride,
        statusBase: cleanStatusOverride ? cleanStatusBase : '',
        statusUpdatedAt,
        statusUpdatedBy,
        ledgerNotes: nextActorNotes,
        ledgerNote: cleanNote,
        noteUpdatedAt,
        updatedAt: nowIso
      };
    }
    doc.updatedAt = nowIso;
    doc.actorName = actorName;

    const fh = await ledgerDir.getFileHandle(fileName, { create: true });
    const writable = await fh.createWritable();
    await writable.write(JSON.stringify(doc, null, 2));
    await writable.close();

    // Recompute merged overlay in IndexedDB
    const allOverlays = await window.LedgerDB.getAllOverlays();
    const current = allOverlays.find((o) => o.trackingUuid === tid) || { trackingUuid: tid, byActor: {} };
    current.byActor = current.byActor || {};
    if (cleanTags.length === 0 && !cleanFlagged && nextActorNotes.length === 0 && !cleanStatusOverride && !hasExplicitTombstone) {
      delete current.byActor[actorUuid];
    } else {
      current.byActor[actorUuid] = {
        actorName,
        tags: cleanTags,
        flagged: cleanFlagged,
        flagUpdatedAt,
        flaggedBy,
        statusOverride: cleanStatusOverride,
        statusBase: cleanStatusOverride ? cleanStatusBase : '',
        statusUpdatedAt,
        statusUpdatedBy,
        ledgerNotes: nextActorNotes,
        ledgerNote: cleanNote,
        noteUpdatedAt,
        updatedAt: nowIso
      };
    }
    const mergedOverlay = mergeOverlayByActorMap(tid, current.byActor);
    await window.LedgerDB.putOverlay(mergedOverlay);

    // Append audit events for coordinator status, flag, or bidirectional note transitions
    const overlayAuditEvents = [];
    const todayStr = getLocalYyyyMmDd(nowIso);
    const effectiveNewStatus = cleanStatusOverride || cleanStatusBase;
    if (previousStatus && effectiveNewStatus && previousStatus.toLowerCase() !== effectiveNewStatus.toLowerCase()) {
      overlayAuditEvents.push({
        eventId: `evt-${stableHashFallback(`${nowIso}|${tid}|status_changed|${actorUuid}|${effectiveNewStatus}`)}`,
        date: todayStr,
        timestamp: nowIso,
        trackingUuid: tid,
        eventType: 'status_changed',
        agentUuid: actorUuid,
        agentName: actorName,
        fromStatus: previousStatus,
        toStatus: effectiveNewStatus,
        sourceFile: `_Ledger/${fileName}`
      });
    }
    if (flagChanged) {
      overlayAuditEvents.push({
        eventId: `evt-${stableHashFallback(`${nowIso}|${tid}|${cleanFlagged ? 'flagged' : 'unflagged'}|${actorUuid}`)}`,
        date: todayStr,
        timestamp: nowIso,
        trackingUuid: tid,
        eventType: cleanFlagged ? 'flagged' : 'unflagged',
        agentUuid: actorUuid,
        agentName: actorName,
        sourceFile: `_Ledger/${fileName}`
      });
    }
    addedNotes.forEach((n) => {
      overlayAuditEvents.push({
        eventId: `evt-${stableHashFallback(`${nowIso}|${tid}|note_added|${n.noteId}`)}`,
        date: todayStr,
        timestamp: n.timestamp || nowIso,
        trackingUuid: tid,
        eventType: 'note_added',
        agentUuid: actorUuid,
        agentName: actorName,
        notePreview: n.text.slice(0, 120),
        sourceFile: `_Ledger/${fileName}`
      });
    });
    if (overlayAuditEvents.length > 0) {
      await appendAndLoadDailyAuditLedger(rootHandle, {
        isTeamRoot: true,
        activeLedgerId,
        newEvents: overlayAuditEvents
      });
    }

    await syncSharedQueueSnapshot(rootHandle, {
      isTeamRoot: true,
      activeLedgerId,
      ledgerName: (manifest && manifest.ledgerName) || '',
      forceWrite: true
    });
    return mergedOverlay;
  }

  async function publishSharedQueueItem(rootHandle, manifest, actorIdentity, formPayload) {
    if (!rootHandle) throw new Error('Connect a Team Root folder first.');
    const sqDir = await ensureSubDir(rootHandle, '_SharedQueue', true);
    if (!sqDir) throw new Error('Could not access _SharedQueue/ inside Team Root.');
    const itemsDir = await ensureSubDir(sqDir, 'items', true);
    if (!itemsDir) throw new Error('Could not access _SharedQueue/items/ inside Team Root.');
    const trackingUuid = generateUuid();
    const nowIso = new Date().toISOString();
    const itemDoc = {
      schemaVersion: 'trackerui.queue.item.v1',
      ledgerId: (manifest && manifest.ledgerId) || '',
      trackingUuid,
      createdAt: nowIso,
      updatedAt: nowIso,
      sourceKind: 'manual-queue',
      createdBy: {
        actorUuid: (actorIdentity && actorIdentity.actorUuid) || generateUuid(),
        actorName: (actorIdentity && actorIdentity.actorName) || 'Coordinator',
        sourceApp: 'LedgerUI'
      },
      priority: formPayload.priority || 'Normal',
      queueStatus: 'Open',
      payload: {
        parentTrackingUuid: null,
        subject: String(formPayload.subject || '').trim(),
        ticketNumber: String(formPayload.ticketNumber || '').trim().toUpperCase(),
        masterTicketNumber: '',
        subTicketNumbers: [],
        brokerName: String(formPayload.brokerName || '').trim(),
        masterNumber: String(formPayload.masterNumber || '').trim().toUpperCase(),
        bidderNumber: String(formPayload.bidderNumber || '').trim().toUpperCase(),
        requestedAction: String(formPayload.requestedAction || '').trim(),
        yardNumber: String(formPayload.yardNumber || '').trim().toUpperCase(),
        lotNumbers: String(formPayload.lotNumbers || '').trim(),
        notes: (() => {
          const rawN = String(formPayload.notes || '').trim();
          if (!rawN) return '';
          return rawN
            .split(/\r?\n/)
            .map((l) => {
              const t = l.trim();
              if (!t) return '';
              const parsed = window.LedgerXlsxParser && typeof window.LedgerXlsxParser.parseUniformNoteLine === 'function'
                ? window.LedgerXlsxParser.parseUniformNoteLine(t)
                : null;
              if (parsed && parsed.hasExplicitStamp) return `[${parsed.canonicalStamp}] ${parsed.coreText}`;
              return `[${formatUniformTimestamp(nowIso)}] ${parsed ? parsed.coreText : t}`;
            })
            .filter(Boolean)
            .join('\n');
        })(),
        status: 'New',
        customValues: {}
      }
    };

    const fh = await itemsDir.getFileHandle(`${trackingUuid}.json`, { create: true });
    const writable = await fh.createWritable();
    await writable.write(JSON.stringify(itemDoc, null, 2));
    await writable.close();

    await syncSharedQueueSnapshot(rootHandle, {
      isTeamRoot: true,
      activeLedgerId: (manifest && manifest.ledgerId) || '',
      ledgerName: (manifest && manifest.ledgerName) || '',
      forceWrite: true
    });
    return itemDoc;
  }

  window.LedgerSync = {
    generateUuid,
    buildAuditEventId,
    formatUniformTimestamp,
    formatLedgerNoteEntryLine,
    detectConnectionMode,
    loadOrCreateLedgerManifest,
    adoptLedgerId,
    mergeOverlayByActorMap,
    resolveEffectiveOverlayState,
    syncFromTeamRoot,
    saveActorOverlay,
    publishSharedQueueItem
  };
})();
