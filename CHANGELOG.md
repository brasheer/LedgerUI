# LedgerUI — Changelog & Release History

## Version Release History

### `v1.7.2`
- **✨ Update Available Reload Toast & Cache-Busting Reload (`sw.js`, `js/app.js`, `css/styles.css`, `index.html`, `package.json`)**:
  - Updated `sw.js` (`ledger-ui-v1.7.2`) to wait for explicit `SKIP_WAITING` activation instead of interrupting active sessions, and forced `{ cache: 'reload' }` on navigation and `?_reload=` cache-busted requests while normalizing the cache key so stale browser HTTP caches are bypassed cleanly.
  - Added a persistent **✨ Update Available** toast (`showUpdateAvailableToast()`) with **🔄 Reload** and **Later** actions in `js/app.js` / `css/styles.css`, triggered when a waiting or newly installed service worker is detected (with automatic checks on startup, tab focus via `visibilitychange`, and every 15 minutes).
  - Clicking **🔄 Reload** activates the waiting service worker, clears stale `ledger-ui-*` caches, reloads with a `?_reload=<timestamp>` cache-buster query param, and strips `_reload` cleanly from the URL bar via `history.replaceState` after load.

### `v1.7.1`
- **🚩 Bidirectional Flag Sync & Timestamp Tombstone Fix (`js/sync-engine.js`, `js/app.js`, `sw.js`, `index.html`, `package.json`)**:
  - Fixed `resolveEffectiveOverlayState()` in `js/sync-engine.js` so `recFlagMs` strictly compares `rec.flagUpdatedAt` (no longer falling back to `rec.exportedAt`, which previously caused unrelated workbook saves by an agent to clear a coordinator's flag), and returned `effectiveFlagUpdatedAt` / `effectiveFlaggedBy` so `_SharedQueue/shared-queue.json` always publishes the winning timestamp and unflag tombstones.
  - Replaced `Boolean(r.flagged || ov.flagged)` across `js/app.js` (filters, KPI counts, table badges, and `#overlayFlaggedCheck`) with the timestamp-resolved `Boolean(r.flagged)` from `applyOverlaysToRecord()` so unflagging from either TrackerUI or LedgerUI takes effect immediately instead of latching `true`.
  - Bumped PWA cache (`ledger-ui-v1.7.1`) and asset versions (`v1.7.1`).

### `v1.7.0`
- **💬 Bidirectional Timestamped Notes & Uniform Timestamp Standard (`CONTRACT.md` `v1.3`, `index.html`, `css/styles.css`, `js/xlsx-parser.js`, `js/sync-engine.js`, `js/app.js`, `js/exporter.js`, `sw.js`, `package.json`)**:
  - Updated [`CONTRACT.md`](CONTRACT.md) to `v1.3` (matching **TrackerUI `v1.25.0`**) defining structured bidirectional notes (`ledgerNotes[]`, `ledgerNote`, `noteUpdatedAt`, `note_added` daily audit event) and one uniform bracketed timestamp format `[MM-DD-YYYY hh:mm AM/PM]`.
  - Upgraded `#recordDetailModal` with a **Bidirectional Notes (`TrackerUI ↔ LedgerUI`)** panel showing a deduplicated chronological stream of Agent workbook notes and Coordinator `_Ledger/` notes (`#detailUnifiedNotesList`), removable per-actor coordinator notes (`#overlayActorNotesChips`), and a **💬 Add & Sync Note** composer (`#btnAddOverlayNote`) that persists structured `ledgerNotes[]` to `_Ledger/overlays_<actorUuid>.json`, logs `note_added` in `_Ledger/ledger-YYYY-MM-DD.json`, and publishes to `_SharedQueue/shared-queue.json` for automatic ingestion into TrackerUI.
  - Added `formatUniformTimestamp()`, `parseUniformNoteLine()`, and `normalizeNoteTimestampLine()` across `js/xlsx-parser.js` (`PARSER_VERSION = 9`) and `js/sync-engine.js` so all workbook/mirror/queue/audit notes normalize legacy slash `[MM/DD/YYYY ...]` and double-prefixed `[date] [timestamp]` lines to `[MM-DD-YYYY hh:mm AM/PM]`.
  - Updated `js/exporter.js` to merge any unsynced coordinator `ledgerNotes` into exported `Action Notes` without duplication, and bumped PWA cache (`ledger-ui-v1.7.0`) and asset versions (`v1.7.0`).

### `v1.6.0`
- **✏️ Modal Status Editing & Bidirectional TrackerUI Flagging Contract (`index.html`, `js/app.js`, `js/sync-engine.js`, `css/styles.css`, `CONTRACT.md` `v1.2`)**:
  - Added a **Request Status** selector (`#overlayStatusSelect`) and **↺ Use Workbook Status** reset inside `#recordDetailModal` so coordinators can override a request's status non-destructively via `_Ledger/overlays_<actorUuid>.json` (`statusOverride`, `statusBase`, `statusUpdatedAt`, `statusUpdatedBy`), log `status_changed` to `_Ledger/ledger-YYYY-MM-DD.json`, and publish updates to `_SharedQueue/shared-queue.json` (automatically yielding if the agent later updates status in their workbook).
  - Upgraded request flagging (`flagged`, `flagUpdatedAt`, `flaggedBy`) across `ledgerui.overlay.v1`, `trackerui.queue.snapshot.v1`, and `trackerui.mirror.v1` with explicit unflag tombstones (newest timestamp wins), and updated `CONTRACT.md` (`v1.2`) for **TrackerUI** bidirectional flag sync.
- **🪪 `TrackerConfig`-First Agent UUID & Name Resolution (`js/xlsx-parser.js`, `js/sync-engine.js`)**:
  - Updated `readTrackerConfig()`, `inferAgentNameFromPath()`, `parseWorkbookObject()`, and mirror ingestion (`PARSER_VERSION = 8`) to respect `TrackerConfig` (`agentUuid` / `agentName`, including nested JSON config objects) and mirror `payload.agent` first, falling back to `Agents/<Name>/` folder path second, and workbook filename **only as a last resort**.
- **🛡️ Full `audit.md` Remediation (`js/db.js`, `js/app.js`, `js/sync-engine.js`, `js/exporter.js`, `audit.md`, `README.md`, `sw.js`, `package.json`)**:
  - Added `syncInFlight` concurrency mutex + single trailing rerun queue to `runSync()` (#1), preserved multi-agent duplicate-UUID rows in `shared-queue.json` and keyed modal inspection by `compositeId` (#2), memoized `openDB()` with `onversionchange`/`onclose` (#3), replaced silent 600-row table truncation with 250-row paging (#5), neutralized CSV formula injection and added `Waiting / Hold` columns to XLSX summaries (#6), skipped redundant full syncs after manual queue publish and cleared stale IndexedDB cache on folder switch via `isSameEntry()` (#8), hardened modal escaping/async races/`Escape`+backdrop close + compact chart keyboard triggers (#9), and consolidated shared helpers & docs (#10).

### `v1.5.1`
- **📊 Historical Day Rollover Projection & Per-Day Overdue / Status Trends (`js/app.js`, `js/xlsx-parser.js`, `css/styles.css`, `index.html`, `sw.js`, `package.json`)**:
  - Fixed both **Daily Activity & Completion Trend** charts (`Analytics & Charts` tab and compact `Team Ledger` panel) to project each request's status, overdue state, carry count, and workbook across every active day in `timeline[]` instead of bucketing solely by `lastSeenDate` (which previously collapsed all open/overdue carryovers onto the latest day and left earlier days showing 100% Completed).
  - Updated `getDayScopedRecords()` and `renderFullAnalyticsPage()` via `projectRecordAsOfDay()` so selecting any historical day shows accurate as-of-day statuses, overdue counts, carryover aging buckets, and monthly workbook attribution (`November 2026.xlsx` vs `December 2026.xlsx`).
  - Upgraded the full-page **Daily Activity & Completion Trend** SVG to stack all 5 granular status groups (`Completed`, `In Progress`, `New / Pending`, `Waiting / Hold`, `Overdue / Escalated`) with per-day overdue counts (`X ovd`) beneath each bar, and added a clickable **Daily Overdue & Status Breakdown** summary table.
  - Added `isOverdue` to each `timelineEntry` emitted by `js/xlsx-parser.js` and included historical `timeline[]` statuses and workbook names in filter dropdowns.

### `v1.5.0`
- **📈 Full-Page Granular Analytics & Charts Tab + Print-Ready Vector PDF Report (`index.html`, `js/app.js`, `js/exporter.js`, `css/styles.css`, `sw.js`, `package.json`)**:
  - Added a dedicated **📈 Analytics & Charts** workspace tab (`#tabAnalyticsView`) alongside a quick **📈 Full Page ↗** jump button on the collapsible **Team Ledger** charts panel (`#btnOpenFullAnalytics`), preserving the compact panel while offering a full-page granular breakdown.
  - Expanded analytics with an 8-card granular KPI banner (`In Progress`, `New / Pending`, `Waiting / On Hold`, `Overdue / Escalated`, `Multi-Day Carryovers`, `Flagged & Tagged`, `Completion Rate`), a full-width stacked **Daily Activity & Completion Trend** SVG chart (selectable `14` / `30` / `All` day window with Y-axis gridlines), a larger **Granular Status Breakdown** donut + clickable canonical status bars, **Carryover & Request Aging** + **Workbook Breakdown**, uncapped **Agent Workload & Completion** (with 5 sort modes), status-segmented **Action Categories**, and an **Agent Performance & Status Matrix** summary table with team totals.
  - Added two-way filter synchronization between **Team Ledger** and **Analytics & Charts** so clicking chart bars, status slices, daily bars, or filter dropdowns updates both views consistently.
  - Added offline, zero-dependency **🖨️ Export to PDF** (`window.LedgerExport.exportAnalyticsPdf()`), available both on the **Analytics & Charts** page header and inside the **📤 Export ▾** menu, formatting a high-contrast light-mode landscape vector report with `#analyticsPrintHeader`, multi-page pagination, and automatic `.pdf` filename suggestion.

### `v1.4.3`
- **🔒 Supply-Chain Hardening & GitHub CVE Dependency Tracking (`index.html`, `sw.js`, `package.json`, `.github/dependabot.yml`, `audit.md`)**:
  - Added SHA-256 Subresource Integrity (`integrity="sha256-fknaaFiOJQ27i7oZDSyqirN4fMAoS9odiy+AXE33Qsk="`) and `crossorigin="anonymous"` to the `exceljs@4.4.0` CDN `<script>` tag in `index.html`, and updated `sw.js` (`ledger-ui-v1.4.3`) to pre-cache cross-origin assets with `{ mode: 'cors', credentials: 'omit' }` so SRI verification works offline.
  - Added `package.json` (`"exceljs": "4.4.0"`) and `.github/dependabot.yml` so GitHub Dependency Graph and Dependabot track ExcelJS CVEs automatically without installing `node_modules/`.
  - Saved full codebase audit and improvement roadmap to [`audit.md`](audit.md).

### `v1.4.2`
- **📐 Analytics Panel Flex Fix & 1920×1080 Viewport Optimization (`css/styles.css`, `js/app.js`, `index.html`, `sw.js`)**:
  - Added `flex-shrink: 0` to `.analytics-panel`, `.kpi-grid`, `.category-pills-bar`, `.controls-bar`, `.app-header`, `.workspace-tabs-bar`, and `.status-bar`, removed `overflow: hidden` from `.analytics-panel`, and set `.table-wrap { flex: 1 1 0%; min-height: 15rem; }` so the **Analytics & Charts** panel is never crushed or folded behind the request table.
  - Tuned 1920×1080 proportions: 7-column single-row KPI grid, 4-column desktop chart row (`repeat(4, minmax(0, 1fr))`) with compact scrollable workload/category bars (up to 15 entries), capped filter dropdown widths, and `100vh` viewport lock on screens `>= 760px` tall.

### `v1.4.1`
- **📅 Current-Day Filter, Pre-Status Normalization & Possessive Agent Name Unification (`index.html`, `js/app.js`, `js/xlsx-parser.js`, `js/sync-engine.js`, `css/styles.css`, `sw.js`)**:
  - Added a **Day Filter** (`#filterDaySelect`, defaulting to **📅 Today**) to Team Ledger so KPI cards, Analytics & Charts, Category pills, and the ledger table focus on the current day across all agents, with 1-click historical day switching and clickable **Daily Activity Trend** bars.
  - Removed `state` from `HEADER_PATTERNS.status` so US State columns are never misread as request status on sheets without a `Status` column, and upgraded `repairMirrorRecordFields()` (bumping `PARSER_VERSION` to `7`) to rescue prose/swapped notes from pre-Status-column rows while normalizing non-standard statuses to canonical values (`New`, `Pending`, `In Progress`, `Waiting`, `On Hold`, `Escalated`, `Overdue`, `Completed`).
  - Added possessive owner cleaning (`cleanPossessiveOwnerName()`, `areSameAgentIdentity()`) and cross-workbook authoritative agent canonicalization so filename fallbacks like `"Aarons"` unify cleanly with `TrackerConfig` / mirror names like `"Aaron"`.

### `v1.2.3` – `v1.4.0`
- **🛡️ Mirror Self-Healing, Daily Audit Ledger, KPI Filters & SVG Analytics (`js/db.js`, `js/xlsx-parser.js`, `js/sync-engine.js`, `js/app.js`, `css/styles.css`, `index.html`, `sw.js`)**:
  - Added polluted JSON mirror owner healing, `ledger-YYYY-MM-DD.json` daily audit event logging, safe post-sync claim/manual-item pruning, clickable KPI filter cards, and collapsible SVG analytics charts.

### `v1.2.2`
- **📂 Connected Working Directory Indicator (`js/app.js`, `css/styles.css`, `index.html`, `sw.js`)**:
  - Updated `#btnConnectRoot` (`📂 Connect Team Root`) via `updateConnectButtonState()` to display the connected working directory (`📂 <folderName>/`) with a green `.btn-connected` indicator and tooltip once connected.

### `v1.2.1`
- **📦 Consolidated Single-File `_SharedQueue/shared-queue.json` Snapshot Writer & Cache Bust (`js/sync-engine.js`, `js/app.js`, `index.html`, `sw.js`, `CONTRACT.md`)**:
  - Replaced per-record `_SharedQueue/items/<trackingUuid>.json` auto-publishing with a single consolidated `_SharedQueue/shared-queue.json` (`trackerui.queue.snapshot.v1`, `items[]`) containing all UUID-deduplicated aggregated ledger entries, `ownerActivity`, `_Ledger/` `overlay` metadata, `winningClaim`, and `queueStatus` (`Open` / `Completed`), while still merging ad-hoc `_SharedQueue/items/*.json` tickets.
  - Updated `saveActorOverlay()` and `publishSharedQueueItem()` to immediately regenerate `_SharedQueue/shared-queue.json` on save.
  - Hardened `detectConnectionMode()` so `Trackers/` folders containing `View Only Trackers/` or agent subfolders alongside workbooks remain in `'team-root'` mode instead of falling back to `'direct-folder'`, and surfaced `_SharedQueue/` write/permission failures in sync warnings and toast notifications.
  - Added `Completed` filter and owner/status metadata to the Shared Request Queue view (`js/app.js`, `index.html`), bumped asset query strings to `v=1.2.1`, and switched `sw.js` same-origin asset fetches to network-first so updates apply immediately.

### `v1.2.0`
- **📥 Automatic `_SharedQueue/` Publishing & Out-Sick / Takeover Claim Resolution (`js/sync-engine.js`, `index.html`, `sw.js`)**:
  - Updated `syncFromTeamRoot()` to automatically publish UUID-deduplicated ledger entries into `_SharedQueue/` (`trackerui.queue.item.v1`) with `ownerActivity` (`agentUuid`, `agentName`, `lastSeenDate`, `agentLatestSeenDate`, `lastAccessedAt`, `workbookFileName`, `carryCount`, `isOverdue`) and `_Ledger/` `overlay` metadata so **TrackerUI** can read and claim entries directly without scanning `.xlsx` workbooks.
  - Upgraded `resolveWinningClaim()` so claims made today automatically supersede stale prior-day claims (e.g., when an agent is out sick) and explicit `"Claim Anyway"` takeovers (`takeover: true`) supersede earlier claims.

### `v1.1.3`
- **🧹 Blank Template Formula Row Fix (`js/xlsx-parser.js`, `js/sync-engine.js`)**:
  - Fixed `extractCellText()` so ExcelJS `formula` / `sharedFormula` cells without a cached `result` (and legacy `"[object Object]"` placeholder strings on blank template rows) resolve to `""` instead of `"[object Object]"`.
  - Prevents blank `.xlsx` template rows from being ingested as phantom `(No Subject)` / `[object Object]` entries and bumps `PARSER_VERSION` to `4` so IndexedDB automatically clears and re-parses cached `.xlsx` workbooks on next sync.

### `v1.1.2`
- **👤 Agent Column First & UUID-Deduplicated Active Totals (`index.html`, `js/app.js`, `sw.js`)**:
  - Moved the **Agent** column to the far left of the Team Ledger table so request ownership is immediately visible.
  - Added `deduplicateRecordsByUuid()` in `reloadFromIndexedDB()` so each unique `trackingUuid` is counted once using its latest chronological state (preventing an open entry from an earlier date/workbook from inflating **Open / Active**, **Overdue**, or **Waiting / Hold** totals once the request is closed at a later date).

### `v1.1.1`
- **🩹 Swapped Status/Notes Mirror Repair & TrackerUI Header Normalization (`js/sync-engine.js`, `js/xlsx-parser.js`, `css/styles.css`)**:
  - Automatically detects and repairs `mirror_*.json` payloads where TrackerUI exported `Action Taken/Notes` into `status` and `Status` into `notes` (updating `status`, `notes`, `timeline[]`, and `isOverdue`), and bumps `PARSER_VERSION` to `3` so IndexedDB re-ingests cached records cleanly.
  - Expanded `.xlsx` header matching for standard TrackerUI 12-column and Dept 2 custom workbooks (`Email/Call Subject`, `Broker Master#`, `Broker Bidder#`, `Action Taken/Notes`), added `inferActionCategory()`, skipped auxiliary sheets (`Master Accounts`, `Validation List`) when date tabs exist, and prevented duplicate `[date]` prefixes on timestamped notes.
  - Scoped `#ledgerTableBody .badge` truncation (`max-width: 180px`) with full-text `title` tooltips on status pills.

### `v1.1.0`
- **📂 Multi-Folder Aggregation (`Trackers/`, `Agents/`, `View Only/`) & `.xlsx` Workbook Fallback (`js/xlsx-parser.js`, `js/sync-engine.js`)**:
  - Added client-side ExcelJS `.xlsx` workbook parser (`window.LedgerXlsxParser`) that reads `TrackerConfig`, detects headers and hidden Column K `trackingUuid` values, and aggregates daily rollover sheets into chronological `timeline[]` records.
  - Upgraded `sync-engine.js` to auto-detect Team Root (`Trackers/`), `Agents/`, `View Only/` / `_ViewOnly_JSON/`, and direct folders without creating stray `_Config/`, `_Ledger/`, or `_SharedQueue/` folders inside subfolders.
  - Added two-phase ingestion prioritizing `_ViewOnly_JSON/mirror_*.json`, deduplicating primary `.xlsx` vs `(VIEW ONLY).xlsx` copies per agent+workbook, and falling back to `(VIEW ONLY).xlsx` when a live `.xlsx` is locked.
  - Added automatic `ledgerId` adoption from existing mirrors on first Team Root setup, plus actionable empty-state diagnostics and a 1-click **Adopt Existing Ledger ID** action when mismatches occur (`js/app.js`, `sw.js`, `index.html`).

### `v1.0.0` (Initial Release)
- **📦 Zero-Build PWA Shell & Shared Data Contract (`index.html`, `css/styles.css`, `manifest.json`, `sw.js`, `CONTRACT.md`)**:
  - Established standalone modular Vanilla HTML/CSS/JS PWA architecture synced with **TrackerUI** via [`CONTRACT.md`](CONTRACT.md) (`v1.0`).
  - Added **Appearance & Display** controls (Light/Auto/Dark + Text Size `85%`–`125%`) at the top of the **⚙️ Setup ▾** menu.
- **🗄️ IndexedDB NoSQL Store & Incremental JSON Mirror Ingestion (`js/db.js`, `js/sync-engine.js`)**:
  - Created `LedgerUI_NoSQL_v1` IndexedDB database with `handles`, `syncMeta`, `records`, `overlays`, and `queueItems` stores and secondary indexes (`trackingUuid`, `ledgerId`, `agentUuid`, `status`, `actionCategory`).
  - Reads/initializes `_Config/ledger-manifest.json` (`ledgerId` validation), incrementally ingests `_ViewOnly_JSON/mirror_*.json` (`trackerui.mirror.v1`), prunes deleted mirrors, and supports configurable Auto-Refresh (`Off`, `1m`, `3m`, `5m`) + 1-click **Rebuild IndexedDB Cache**.
- **📊 Team Ledger, Removable-Tag Overlays & Shared Request Queue (`js/app.js`)**:
  - Built KPI cards, clickable Action Category pills, Agent/Workbook/Status/Tag/Flagged/Hide-Completed filters, sortable columns, and full chronological `timeline[]` inspection modal.
  - Added actor-owned `_Ledger/overlays_<actorUuid>.json` (`ledgerui.overlay.v1`) supporting follow-up flags, ledger notes, and 100% removable/editable tags.
  - Built **📥 Shared Request Queue** view to post new unassigned items (`_SharedQueue/items/<trackingUuid>.json`) and track deterministic agent claims (`_SharedQueue/claims/<trackingUuid>__<agentUuid>.json`).
- **📤 CSV & Multi-Tab XLSX Exports (`js/exporter.js`)**:
  - Added **Filtered** and **Full Ledger** export options for UTF-8 BOM `.csv` and styled 3-sheet `.xlsx` (`Master Ledger`, `KPI & Category Summary`, `Agent Breakdown`), with an `Include Metadata & Overlays` toggle.
