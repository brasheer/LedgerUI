# LedgerUI — Team Ledger & Shared-Queue Appliance

**LedgerUI** is a zero-build, local-first Progressive Web App (PWA) designed as a standalone **team ledger and shared-queue appliance** paired with **TrackerUI** via [`CONTRACT.md`](CONTRACT.md).

## Architecture Highlights
- **Multi-Folder Aggregation & `TrackerConfig`-First Identity**: Works whether you connect the top-level Team Root (`Trackers/`), `Agents/`, or a `View Only/` / `_ViewOnly_JSON/` folder directly. Ingests `_ViewOnly_JSON/mirror_*.json` first and automatically falls back to parsing agent `.xlsx` and `(VIEW ONLY).xlsx` workbooks client-side via ExcelJS, respecting configured `TrackerConfig` `agentUuid` & `agentName` first (falling back to folder path, then workbook filename last).
- **IndexedDB NoSQL Store + JSON Store**: Uses the shared OneDrive/SharePoint Team Root folder (`_Config/`, `_ViewOnly_JSON/`, `_SharedQueue/`, `_Ledger/`) as the durable lock-free JSON store and caches normalized records in `IndexedDB` (`LedgerUI_NoSQL_v1`) via a cached DB handle for instant cross-team filtering, sorting, and reporting.
- **Explicit `ledgerId` Binding & Daily Audit Ledger**: Validates `_Config/ledger-manifest.json` (`trackerui.ledger.v1`), automatically adopts existing mirror `ledgerId` values when initializing a manifest, and records ticket lifecycle transitions in `_Ledger/ledger-YYYY-MM-DD.json` (`ledgerui.audit.v1`).
- **Incremental Sync & Day-Scoped Rollover Projection**: Tracks `file.lastModified`, `file.size`, and `parserVersion` per mirror and workbook source so unchanged files skip re-parsing, and projects historical `timeline[]` entries accurately for any selected day.
- **Granular Analytics & Vector PDF Report**: Includes both a collapsible Team Ledger charts strip and a dedicated **📈 Analytics & Charts** tab with 8-card granular KPIs, 5-status daily activity/overdue trend, carryover aging, uncapped agent/category matrices, and offline print-ready **Export to PDF**.
- **Shared Request Queue (`_SharedQueue/`)**: Automatically writes a consolidated single-file snapshot to `_SharedQueue/shared-queue.json` (`trackerui.queue.snapshot.v1`) from all aggregated view-only trackers and overlays, publishes manual tickets (`_SharedQueue/items/<trackingUuid>.json`), and monitors deterministic agent claims (`_SharedQueue/claims/<trackingUuid>__<agentUuid>.json`).
- **Non-Destructive Status Overrides, Bidirectional Flagging & Tags (`_Ledger/`)**: Change request status, flag requests (synced with **TrackerUI** via `CONTRACT.md` `v1.2`), add/delete lightweight tags freely, and record ledger notes in `_Ledger/overlays_<actorUuid>.json` without ever mutating agent `.xlsx` workbooks.
- **Hardened CSV & Multi-Tab XLSX Exports**: Export either the **Current Filtered View** or **Full Ledger** to formula-safe RFC-4180 UTF-8 BOM `.csv` or multi-tab `.xlsx` (`Master Ledger`, `KPI & Category Summary`, `Agent Breakdown` including `Waiting / Hold`) with an optional metadata/overlays toggle.

## Quick Start
1. Serve this folder directly with VS Code Live Server (`localhost`) or host via GitHub Pages (`https://`).
2. Click **📂 Connect Team Root** and select your shared Team Root folder (e.g., `Trackers/`), or select `Agents/` or `View Only/` directly for read-only aggregation.
3. Enter your **Actor Name** when prompted (stored locally alongside your immutable `actorUuid`).
4. Use **Team Ledger** to query/tag/export across all synced agents, or switch to **Shared Request Queue** to post and monitor team tickets.
