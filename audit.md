# LedgerUI — Codebase Audit & Improvement Roadmap

**Audit Date:** 2026-12-02  
**Baseline Version Audited:** `v1.4.2` (`48510b0`)  
**Scope:** Full static audit of `index.html`, `sw.js`, `manifest.json`, `css/styles.css`, `js/db.js`, `js/xlsx-parser.js`, `js/sync-engine.js`, `js/exporter.js`, `js/app.js`, `CONTRACT.md`, and `README.md` (~5,100 LOC total).

---

## Executive Summary

LedgerUI's zero-build PWA architecture is lean, readable, and well-aligned with OneDrive's file-sync constraints:
- Lock-free writer partitioning (`overlays_<actorUuid>.json`, `claims/<tid>__<agentUuid>.json`, single-writer `_SharedQueue/shared-queue.json`) avoids multi-client write conflicts.
- Incremental sync (`lastModified` + `size` + `PARSER_VERSION`) and network-first same-origin SW caching keep updates reliable.
- Consistent `escapeHtml()` usage across table, queue, analytics, and modal markup keeps XSS risk very low.

The findings below are prioritized for incremental follow-up over time.

---

## Audit Findings

### High Priority (Correctness & Reliability)

- [x] **1. Add Concurrency Lock (`syncInFlight`) to `runSync()` (`v1.6.0`)**
  - **Location:** `js/app.js` (`runSync()`, `scheduleAutoRefresh()`, `#btnSyncNow`, `#btnRebuildIdb`, `#queuePostForm`)
  - **Issue:** Auto-refresh (`setInterval`), manual **Sync Now**, **Rebuild IndexedDB Cache**, and publishing a queue ticket can invoke `runSync()` concurrently. Overlapping executions can interleave `deleteRecordsBySourceFile` / `putRecordsBatch` and collide on `createWritable()` for `_SharedQueue/shared-queue.json` and `_Ledger/ledger-YYYY-MM-DD.json`.
  - **Fix Direction:** Add a `syncInFlight` mutex in `js/app.js` (queuing at most one trailing rerun if triggered mid-sync) and disable sync-trigger buttons while active.

- [x] **2. Align Multi-Agent Duplicate-UUID Deduplication Between Ledger Table & Shared Queue (`v1.6.0`)**
  - **Location:** `js/app.js` (`deduplicateRecordsByUuid`, `openRecordDetailModal`) vs `js/sync-engine.js` (`syncSharedQueueSnapshot` `dedupByUuid`)
  - **Issue:** `app.js` keeps unclaimed rows sharing a `trackingUuid` across different agents separate (protecting copied template rows), whereas `sync-engine.js` collapses them into a single entry in `_SharedQueue/shared-queue.json`, silently dropping one agent's row from the shared queue. Additionally, `openRecordDetailModal(trackingUuid)` finds records by `trackingUuid` rather than `compositeId`, so clicking **Inspect / Tag** on the second agent's row opens the first agent's record.
  - **Fix Direction:** Share a single deduplication helper between `sync-engine.js` and `app.js`, and key modal inspection lookup by `compositeId` while continuing to store overlays by `trackingUuid`.

- [x] **3. Cache IndexedDB Connection & Handle `onversionchange` (`v1.6.0`)**
  - **Location:** `js/db.js` (`openDB()`)
  - **Issue:** `openDB()` calls `indexedDB.open(DB_NAME, DB_VERSION)` on every single query/write and never caches or closes handles. A sync across ~20 workbooks opens dozens of live connections and can block future `DB_VERSION` upgrades across tabs.
  - **Fix Direction:** Memoize the `openDB()` promise, attach `db.onversionchange = () => { db.close(); dbPromise = null; }`, and reset on `onclose` / `onerror`.

---

### Medium Priority (Security, Data Integrity & Edge Cases)

- [x] **4. Supply-Chain Hardening: SHA-256 SRI + GitHub CVE Tracking (`v1.4.3`)**
  - **Location:** `index.html`, `sw.js`, `package.json`, `.github/dependabot.yml`
  - **Issue:** LedgerUI holds read/write File System Access API permissions on OneDrive folders and previously loaded `exceljs@4.4.0` directly from `cdn.jsdelivr.net` without Subresource Integrity (SRI), `crossorigin="anonymous"`, or GitHub dependency tracking.
  - **Resolution:** Added `integrity="sha256-fknaaFiOJQ27i7oZDSyqirN4fMAoS9odiy+AXE33Qsk="` and `crossorigin="anonymous"` to the `exceljs@4.4.0` `<script>` tag in `index.html`, updated `sw.js` to pre-cache cross-origin assets with `{ mode: 'cors', credentials: 'omit' }` so SRI validation succeeds offline, and added `package.json` (`"exceljs": "4.4.0"`) + `.github/dependabot.yml` for free GitHub Dependency Graph & Dependabot CVE alerts without requiring `npm install`. *(Optional future enhancement: vendor `lib/exceljs.min.js` + strict CSP if fully CDN-free deployment is desired later.)*

- [x] **5. Replace Silent 600-Row Table Truncation with Paging / "Show More" (`v1.6.0`)**
  - **Location:** `js/app.js` (`renderLedgerTable()`, `filtered.slice(0, 600)`)
  - **Issue:** When more than 600 rows match (e.g., **All Days** across a full month), rows 601+ are silently omitted with no indicator while `#ledgerCountPill` displays the full total.
  - **Fix Direction:** Render in pages (e.g., 250 rows initially) with a footer row showing `"Showing X of Y records"` + **Load 250 More** / **Show All** buttons.

- [x] **6. Neutralize CSV Formula Injection in Exports (`v1.6.0`)**
  - **Location:** `js/exporter.js` (`escapeCsvCell()`)
  - **Issue:** Cell values starting with `=`, `+`, `-`, `@`, `\t`, or `\r` (common in email subjects or notes) are not guarded and may execute as Excel formulas when a `.csv` export is opened in Desktop Excel.
  - **Fix Direction:** Prefix dangerous leading characters with a single quote (`'`) inside `escapeCsvCell()`.

- [x] **7. Historical Day Filter As-Of-Day Status Projection (`v1.5.1`)**
  - **Location:** `js/app.js` (`recordMatchesDayKey()`, `getDayScopedRecords()`)
  - **Issue:** Viewing a past date (e.g., `11-28-2026`) correctly includes tickets active on that day via `timeline[]`, but displays and counts their *latest* status (e.g., `"Completed"` on `12-01-2026`) rather than their status as of `11-28-2026`.
  - **Fix Direction:** Optionally project the matching `timeline[]` entry's `status` and `notes` when a historical day is selected (keeping current status for Today and All Days).

- [x] **8. Eliminate Redundant Full Sync on Manual Queue Publish & Clear Stale Cache on Folder Switch (`v1.6.0`)**
  - **Location:** `js/sync-engine.js` (`publishSharedQueueItem()`), `js/app.js` (`qPostForm` submit, `connectTeamRootHandle()`)
  - **Issue:** Posting a manual queue item already writes `_SharedQueue/shared-queue.json` and updates IndexedDB inside `publishSharedQueueItem()`, then `app.js` triggers an immediate full `runSync({ silent: true })`. Also, switching to a different Team Root folder via `#btnConnectRoot` does not check `isSameEntry()` to reset cached IndexedDB state when switching directories.
  - **Fix Direction:** Call `reloadFromIndexedDB()` after `publishSharedQueueItem()` instead of a full folder rescan, and pass `{ forceFullRebuild: true }` if `!(await prevHandle.isSameEntry(newHandle))`.

---

### Low Priority (Hygiene, Accessibility & Documentation)

- [x] **9. Harden Record Detail Modal (`rowNumber` Escape, Async Race & Keyboard Close) (`v1.6.0`)**
  - **Location:** `js/app.js` (`openRecordDetailModal()`, modal listeners)
  - **Issues:**
    - `t.rowNumber` in `timelineEl.innerHTML` is interpolated without `escapeHtml()`.
    - `getAuditEventsByUuid().then(...)` does not check `activeDetailTrackingUuid === rec.trackingUuid` before writing `auditEl.innerHTML`.
    - Pressing `Escape` or clicking `.modal-backdrop` does not close modals, and SVG `[data-chart-day]` bars have `tabindex="0"` without a `keydown` (`Enter`/`Space`) handler.

- [x] **10. Consolidate Duplicated Helpers & Sync Docs with `v1.4.x`–`v1.6.0` Features (`v1.6.0`)**
  - **Location:** `js/sync-engine.js`, `js/app.js`, `js/exporter.js`, `CONTRACT.md`, `README.md`
  - **Issues:**
    - Date parsing, completed-status regexes, agent slugging, and UUID dedup are duplicated across `sync-engine.js` (~2,144 lines), `app.js` (~1,593 lines), and `exporter.js`.
    - `_Ledger/ledger-YYYY-MM-DD.json` (`ledgerui.audit.v1`) and automatic post-sync claim/item pruning are not yet documented in `CONTRACT.md`, and `README.md` does not yet mention the Day filter, SVG analytics, or daily audit ledger.

---

## Potential Feature & DX Improvements

1. **Shared `js/utils.js` + Committed `tests/` Suite**: Extract common date/status/agent/dedup utilities into one module and commit Node regression tests runnable via `npm test`.
2. **Day Stepper Controls (`‹` / `›`)**: Add compact previous/next day buttons next to `#filterDaySelect` for effortless day-by-day supervisor review.
3. **Export Parity (`Waiting / Hold` Column)**: Add a `Waiting / Hold` breakdown column to Sheet 2 (`KPI & Category Summary`) and Sheet 3 (`Agent Breakdown`) in `js/exporter.js` to match the KPI cards and SVG donut chart.
4. **Daily Activity / Handoff Feed**: Surface the `_Ledger/ledger-YYYY-MM-DD.json` events (`claimed`, `claim_confirmed`, `reassigned`, `released`, `status_changed`) in a lightweight team-wide activity drawer or tab to make sick-day takeovers and handoffs immediately visible.
