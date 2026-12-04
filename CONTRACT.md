# TrackerUI ↔ LedgerUI Shared Data Contract (`v1.3`)

This document is the canonical, versioned interface contract shared between:
- **TrackerUI** — Personal/agent daily workbook client (`.xlsx` authoring, daily rollover, scratch sheets, JSON mirror publishing, `_State/` wipe recovery, and `_SharedQueue/` participation).
- **LedgerUI** — Standalone local-first **team ledger & shared-queue appliance** (IndexedDB NoSQL cache + JSON store aggregator, shared queue coordinator, ledger overlays/annotations, cross-team query/reporting, and `.csv` / `.xlsx` exports).

Both repositories must stay compatible with this contract without needing to import or read each other's source code.

---

## 1. Core Architectural Principles

1. **Zero-Lock File-Per-Writer Layout**: No two clients ever write to the same `.json` file concurrently. Every writable path is partitioned by `agentUuid`, `actorUuid`, or `<trackingUuid>__<agentUuid>` to avoid OneDrive/SharePoint sync conflicts and Desktop Excel locks.
2. **Explicit Ledger Binding (`ledgerId`)**: Neither app relies solely on folder paths to know which workbook belongs to which ledger. Every Team Root ledger has an immutable `ledgerId` (UUIDv4) stamped into `_Config/ledger-manifest.json`, TrackerUI profile configs, each workbook's hidden `TrackerConfig` sheet, and every emitted JSON mirror. LedgerUI **must** verify `payload.ledgerId === activeLedgerId` before ingesting.
3. **Immutable Row Identity (`trackingUuid`)**: Every request is keyed globally by its lowercase 36-character UUIDv4 (`trackingUuid`, stored in TrackerUI's hidden Column K / `trackingCol`).
4. **Strict Ownership Boundaries**: Each folder has a single clear write owner. LedgerUI never mutates agent `.xlsx` files or agent JSON mirrors.
5. **Local-First IndexedDB + JSON Store**: The shared OneDrive/SharePoint directory is the durable JSON document store; LedgerUI maintains an `IndexedDB` database as its fast queryable/indexable local cache, incrementally syncing changed files via `lastModified` / `size` / `contentHash`.
6. **Uniform Note Timestamp Standard (`[MM-DD-YYYY hh:mm AM/PM]`)**: All newly stamped Action Notes, Quick Notes, Queue Handoffs, Claim Audit Stamps, and Bidirectional Coordinator Notes across **TrackerUI** and **LedgerUI** must use the single canonical bracketed format `[MM-DD-YYYY hh:mm AM/PM]` (e.g., `[12-03-2026 07:15 PM]`, hyphenated `MM-DD-YYYY` + 2-digit 12-hour `01`–`12:mm AM/PM`). Both apps automatically normalize legacy slash `[MM/DD/YYYY ...]` timestamps into `[MM-DD-YYYY hh:mm AM/PM]` and collapse accidental double-prefixed `[date] [timestamp]` lines, preserving date-only `[MM-DD-YYYY]` only on legacy historical lines that lacked a clock time.

---

## 2. Canonical Team Root Directory Tree & Ownership

```text
<TeamRoot>/
├── _Config/
│   ├── ledger-manifest.json                 # Ledger identity (ledgerId, ledgerName, schema)
│   └── trackerui-config.json                # Team-level TrackerUI defaults & folder descriptors
├── _Templates/                              # Shared .xlsx templates for new monthly workbooks
├── _ViewOnly_JSON/
│   └── mirror_<agentUuid>__<workbookSlug>.json   # Per-agent, per-workbook lock-free JSON mirrors
├── _SharedQueue/
│   ├── shared-queue.json                    # Consolidated team queue snapshot (written by LedgerUI)
│   ├── items/
│   │   └── <trackingUuid>.json              # Optional ad-hoc / fallback queued ticket records
│   └── claims/
│       └── <trackingUuid>__<agentUuid>.json # Per-agent claim receipts (conflict-free)
├── _Ledger/
│   ├── overlays_<actorUuid>.json            # Ledger-level annotations, tags, flags, status overrides & bidirectional notes
│   └── ledger-YYYY-MM-DD.json               # Daily append-only audit transition log (ledgerui.audit.v1)
├── _Inbox/                                  # [RESERVED — PARKED FOR FUTURE BIDIRECTIONAL SYNC]
│   └── <agentUuid>/
└── Agents/
    └── <SafeAgentName>/
        ├── <Monthly Workbook>.xlsx          # Agent working Excel file (TrackerUI primary)
        ├── <Monthly Workbook> (VIEW ONLY).xlsx   # Optional legacy Excel mirror (retired in TrackerUI v1.24.0)
        ├── _Backups/                        # Rolling daily / pre-version / pre-action .xlsx backups
        └── _State/
            └── state_<agentUuid>.json       # Full IndexedDB metadata + localStorage wipe-recovery snapshot
```

### Ownership Matrix

| Path | Schema ID | Write Owner | Readers |
|---|---|---|---|
| `_Config/ledger-manifest.json` | `trackerui.ledger.v1` | Team Root Setup / LedgerUI | TrackerUI, LedgerUI |
| `_ViewOnly_JSON/mirror_<agentUuid>__<workbookSlug>.json` | `trackerui.mirror.v1` | **TrackerUI** | **LedgerUI** |
| `_SharedQueue/shared-queue.json` | `trackerui.queue.snapshot.v1` | **LedgerUI** | **TrackerUI & LedgerUI** |
| `_SharedQueue/items/<trackingUuid>.json` | `trackerui.queue.item.v1` | **TrackerUI & LedgerUI** (ad-hoc) | **TrackerUI & LedgerUI** |
| `_SharedQueue/claims/<trackingUuid>__<agentUuid>.json` | `trackerui.queue.claim.v1` | **TrackerUI** | **TrackerUI & LedgerUI** |
| `_Ledger/overlays_<actorUuid>.json` | `ledgerui.overlay.v1` | **LedgerUI** | **TrackerUI & LedgerUI** |
| `_Ledger/ledger-YYYY-MM-DD.json` | `ledgerui.audit.v1` | **LedgerUI** | **LedgerUI** |
| `Agents/<AgentName>/_State/state_<agentUuid>.json` | `trackerui.state.v1` | **TrackerUI** | **TrackerUI** |
| `_Inbox/<agentUuid>/` *(Reserved)* | `ledgerui.directive.v1` | *Parked (Future)* | *Parked (Future)* |

---

## 3. JSON Payload Schemas

### 3.1 Ledger Manifest (`_Config/ledger-manifest.json`) — `trackerui.ledger.v1`
Establishes the immutable identity of the team ledger so TrackerUI profiles and LedgerUI instances bind explicitly by `ledgerId`.

```json
{
  "schemaVersion": "trackerui.ledger.v1",
  "ledgerId": "550e8400-e29b-41d4-a716-446655440000",
  "ledgerName": "Bidder Support Team Ledger",
  "createdAt": "2026-11-25T10:00:00.000Z",
  "updatedAt": "2026-11-25T10:00:00.000Z",
  "createdBy": {
    "actorUuid": "11111111-2222-4333-8444-555555555555",
    "actorName": "Jane Doe"
  },
  "paths": {
    "mirrorsDir": "_ViewOnly_JSON",
    "sharedQueueDir": "_SharedQueue",
    "ledgerDir": "_Ledger",
    "templatesDir": "_Templates",
    "agentsDir": "Agents"
  }
}
```

---

### 3.2 Agent View-Only Mirror (`_ViewOnly_JSON/mirror_<agentUuid>__<workbookSlug>.json`) — `trackerui.mirror.v1`
Written by TrackerUI on every workbook save whenever the active profile is bound to a `ledgerId`.
- **`<workbookSlug>`**: Deterministic URL/filename-safe slug derived from the workbook filename without `.xlsx` (lowercase alphanumeric + hyphens, max 64 chars) so multiple monthly workbooks and department profiles coexist without overwriting each other.
- **Agent Identity Resolution Order**: Both TrackerUI and LedgerUI resolve workbook owner identity strictly in this order:
  1. `TrackerConfig` (`agentUuid` and `agentName`) inside the `.xlsx` workbook, or `payload.agent` (`agentUuid` and `agentName`) in `mirror_*.json` (ignoring generic placeholders such as `"Unnamed Agent"` or `"Default Agent"`).
  2. Parent agent directory name under `Agents/<AgentName>/` (when configured identity is missing or placeholder).
  3. Workbook filename prefix (last resort only, when neither configured identity nor agent folder name is available).
- **Hybrid Payload**: Contains pre-normalized, deduplicated `records[]` (latest state + aggregated chronological notes with uniform `[MM-DD-YYYY hh:mm AM/PM]` timestamps + overdue metrics + `flagged` / `flagUpdatedAt` / `flaggedBy`) **plus** a compact per-record `timeline[]` (each entry including `isOverdue`) so LedgerUI can ingest directly into IndexedDB without duplicating TrackerUI's rollover/dedup logic while preserving full day-by-day history.

```json
{
  "schemaVersion": "trackerui.mirror.v1",
  "ledgerId": "550e8400-e29b-41d4-a716-446655440000",
  "ledgerName": "Bidder Support Team Ledger",
  "exportedAt": "2026-11-25T15:30:00.000Z",
  "appVersion": "v1.25.0",
  "agent": {
    "agentUuid": "11111111-2222-4333-8444-555555555555",
    "agentName": "Jane Doe",
    "role": "Agent"
  },
  "workbook": {
    "workbookSlug": "agent-bidder-support-tracker-november-2026",
    "fileName": "Agent Bidder Support Tracker - November 2026.xlsx",
    "profileId": "default",
    "profileName": "Daily Tracker",
    "schemaMode": "standard",
    "sheetCount": 18,
    "latestSheetName": "11-25-2026",
    "columns": [
      { "col": 1, "header": "Subject", "label": "Subject", "role": "primary" }
    ]
  },
  "records": [
    {
      "trackingUuid": "8f4a92c1-3d12-4b9a-9c7e-1a2b3c4d5e6f",
      "parentTrackingUuid": null,
      "subject": "[2026-11-0412] Title release request",
      "ticketNumber": "2026-11-0412",
      "masterTicketNumber": "",
      "subTicketNumbers": [],
      "brokerName": "Acme Auto Brokers",
      "masterNumber": "M12345",
      "bidderNumber": "B67890",
      "requestedAction": "Title Release",
      "actionCategory": "Titles & Ownership",
      "yardNumber": "340",
      "lotNumbers": "12345678, 87654321",
      "notes": "[11-24-2026 09:10 AM] Requested docs\n[11-25-2026 02:15 PM] Sent to yard",
      "status": "In Progress",
      "flagged": false,
      "flagUpdatedAt": "",
      "flaggedBy": "",
      "customValues": {},
      "firstSeenDate": "11-24-2026",
      "lastSeenDate": "11-25-2026",
      "latestSheetName": "11-25-2026",
      "latestRowNumber": 14,
      "carryCount": 2,
      "isOverdue": false,
      "overdueReason": "",
      "lastAccessedAt": "2026-11-25T15:25:00.000Z",
      "timeline": [
        {
          "date": "11-24-2026",
          "sheetName": "11-24-2026",
          "rowNumber": 9,
          "status": "New",
          "isOverdue": false,
          "notes": "[11-24-2026 09:10 AM] Requested docs"
        },
        {
          "date": "11-25-2026",
          "sheetName": "11-25-2026",
          "rowNumber": 14,
          "status": "In Progress",
          "isOverdue": false,
          "notes": "[11-25-2026 02:15 PM] Sent to yard"
        }
      ]
    }
  ]
}
```

---

### 3.3 Consolidated Shared Request Queue Snapshot (`_SharedQueue/shared-queue.json`) & Item Records (`trackerui.queue.snapshot.v1` / `trackerui.queue.item.v1`)
**LedgerUI** aggregates and UUID-deduplicates all agent trackers (`.json` mirrors and `.xlsx` workbooks), merges `_Ledger/` overlays and `_SharedQueue/claims/`, and writes a single consolidated snapshot to `_SharedQueue/shared-queue.json` (`trackerui.queue.snapshot.v1`) so **TrackerUI** can load the full team queue in one file read. Individual `_SharedQueue/items/<trackingUuid>.json` (`trackerui.queue.item.v1`) files remain supported for ad-hoc/manual ticket publishing and fallback merging.

```json
{
  "schemaVersion": "trackerui.queue.snapshot.v1",
  "ledgerId": "550e8400-e29b-41d4-a716-446655440000",
  "ledgerName": "Bidder Support Team Ledger",
  "updatedAt": "2026-11-30T22:00:00.000Z",
  "exportedAt": "2026-11-30T22:00:00.000Z",
  "syncSignature": "rec-0123456789abcdef",
  "itemCount": 1,
  "openCount": 1,
  "items": [
    {
      "schemaVersion": "trackerui.queue.item.v1",
      "ledgerId": "550e8400-e29b-41d4-a716-446655440000",
      "trackingUuid": "9a8b7c6d-5e4f-4321-8765-abcdef012345",
      "createdAt": "2026-11-25T14:00:00.000Z",
      "updatedAt": "2026-11-30T22:00:00.000Z",
      "sourceKind": "ledger-auto",
      "createdBy": {
        "actorUuid": "22222222-3333-4444-8555-666666666666",
        "actorName": "Alex Rivera",
        "sourceApp": "LedgerUI"
      },
      "ownerActivity": {
        "agentUuid": "11111111-2222-4333-8444-555555555555",
        "agentName": "Jane Doe",
        "lastSeenDate": "11-25-2026",
        "agentLatestSeenDate": "11-25-2026",
        "lastAccessedAt": "2026-11-25T15:25:00.000Z",
        "workbookFileName": "Agent Bidder Support Tracker - November 2026.xlsx",
        "firstSeenDate": "11-24-2026",
        "carryCount": 2,
        "isOverdue": false
      },
      "overlay": {
        "tags": ["Audit-OK", "Priority"],
        "flagged": true,
        "flagUpdatedAt": "2026-11-30T21:45:00.000Z",
        "flaggedBy": "Alex Rivera",
        "statusOverride": "",
        "statusBase": "",
        "statusUpdatedAt": "",
        "statusUpdatedBy": "",
        "ledgerNotes": [
          {
            "noteId": "note-a1b2c3d4e5f6",
            "timestamp": "2026-11-30T21:45:00.000Z",
            "formattedStamp": "11-30-2026 04:45 PM",
            "authorUuid": "22222222-3333-4444-8555-666666666666",
            "authorName": "Alex Rivera",
            "text": "Verified with yard manager."
          }
        ],
        "ledgerNote": "[11-30-2026 04:45 PM] (Alex Rivera) Verified with yard manager.",
        "noteUpdatedAt": "2026-11-30T21:45:00.000Z",
        "updatedAt": "2026-11-30T21:45:00.000Z"
      },
      "priority": "Urgent",
      "queueStatus": "Open",
      "winningClaim": null,
      "payload": {
        "parentTrackingUuid": null,
        "subject": "[2026-11-0999] Expedite release",
        "ticketNumber": "2026-11-0999",
        "masterTicketNumber": "",
        "subTicketNumbers": [],
        "brokerName": "Metro Motors",
        "masterNumber": "M54321",
        "bidderNumber": "B11223",
        "requestedAction": "Title Release",
        "actionCategory": "Titles & Ownership",
        "yardNumber": "112",
        "lotNumbers": "44556677",
        "notes": "[11-25-2026 02:00 PM] Escalated from buyer inbox.",
        "status": "New",
        "flagged": true,
        "firstSeenDate": "11-24-2026",
        "lastSeenDate": "11-25-2026",
        "carryCount": 2,
        "isOverdue": false,
        "timeline": [],
        "customValues": {}
      }
    }
  ]
}
```

---

### 3.4 Shared Request Queue Claim (`_SharedQueue/claims/<trackingUuid>__<agentUuid>.json`) — `trackerui.queue.claim.v1`
Written by **TrackerUI** when an agent claims a queued item and imports it into their active daily tab.
- **Zero-Friction Out-Sick & Takeover Claim Resolution**:
  1. Active claims (`claimState === "claimed"`) only (ignoring `"released"` claims).
  2. **Active-Today Priority**: If an existing owner's `ownerActivity.agentLatestSeenDate` / `lastSeenDate` / `lastAccessedAt` or an existing claim's `claimedAt` does not match today's calendar date (e.g., an agent is out sick), any agent can claim the item today with zero friction; today's claim automatically supersedes stale prior-day claims.
  3. **Explicit Takeover (`"takeover": true`)**: If another agent *is* active today, TrackerUI renders **`⚡ Claim Anyway`** (`takeover: true`), which supersedes earlier claims by latest `claimedAt` timestamp without blocking the agent.
  4. **Same-Day Simultaneous Tiebreaker**: Among non-takeover claims made on the same day, earliest ISO-8601 `claimedAt` + lexicographically smallest `agentUuid` resolves simultaneous double-clicks (offering a 1-click **`⚡ Claim Anyway`** confirmation).

```json
{
  "schemaVersion": "trackerui.queue.claim.v1",
  "ledgerId": "550e8400-e29b-41d4-a716-446655440000",
  "trackingUuid": "9a8b7c6d-5e4f-4321-8765-abcdef012345",
  "agentUuid": "11111111-2222-4333-8444-555555555555",
  "agentName": "Jane Doe",
  "claimedAt": "2026-11-25T14:05:12.340Z",
  "claimState": "claimed",
  "targetWorkbook": "Agent Bidder Support Tracker - November 2026.xlsx",
  "targetSheet": "11-25-2026"
}
```

---

### 3.5 Ledger Overlays (`_Ledger/overlays_<actorUuid>.json`) — `ledgerui.overlay.v1`
Written by **LedgerUI** to store ledger-level annotations, tags, bidirectional follow-up flags, non-destructive coordinator status overrides, and bidirectional timestamped notes keyed by `trackingUuid` without LedgerUI directly mutating agent `.xlsx` workbooks or agent mirrors.

```json
{
  "schemaVersion": "ledgerui.overlay.v1",
  "ledgerId": "550e8400-e29b-41d4-a716-446655440000",
  "actorUuid": "22222222-3333-4444-8555-666666666666",
  "actorName": "Alex Rivera",
  "updatedAt": "2026-11-25T16:00:00.000Z",
  "overlays": {
    "8f4a92c1-3d12-4b9a-9c7e-1a2b3c4d5e6f": {
      "tags": ["Audit-OK", "Priority"],
      "flagged": true,
      "flagUpdatedAt": "2026-11-25T16:00:00.000Z",
      "flaggedBy": "Alex Rivera",
      "statusOverride": "Waiting",
      "statusBase": "In Progress",
      "statusUpdatedAt": "2026-11-25T16:00:00.000Z",
      "statusUpdatedBy": "Alex Rivera",
      "ledgerNotes": [
        {
          "noteId": "note-a1b2c3d4e5f6",
          "timestamp": "2026-11-25T16:00:00.000Z",
          "formattedStamp": "11-25-2026 11:00 AM",
          "authorUuid": "22222222-3333-4444-8555-666666666666",
          "authorName": "Alex Rivera",
          "text": "Verified with yard manager."
        }
      ],
      "ledgerNote": "[11-25-2026 11:00 AM] (Alex Rivera) Verified with yard manager.",
      "noteUpdatedAt": "2026-11-25T16:00:00.000Z",
      "updatedAt": "2026-11-25T16:00:00.000Z"
    }
  }
}
```

#### Bidirectional Flagging, Status Override & Notes Rules (TrackerUI ↔ LedgerUI)
1. **Flag Propagation (`LedgerUI → TrackerUI`)**:
   - When a coordinator flags or unflags a request in LedgerUI, LedgerUI writes `flagged` (`boolean`), `flagUpdatedAt` (ISO-8601), and `flaggedBy` into `_Ledger/overlays_<actorUuid>.json` and mirrors the resolved state into `_SharedQueue/shared-queue.json` (`items[].overlay.flagged`, `items[].overlay.flagUpdatedAt`, and `items[].payload.flagged`).
   - **TrackerUI** reads `_Ledger/overlays_*.json` and `items[].overlay` by `trackingUuid` on workbook load / queue / root sync. Whenever an incoming overlay's `flagUpdatedAt` is newer than the local row's `flagUpdatedAt` (or no local `flagUpdatedAt` is set), TrackerUI updates the local request's flag indicator to match `overlay.flagged` and records `flagUpdatedAt`.
2. **Flag Propagation (`TrackerUI → LedgerUI`)**:
   - When an agent flags or unflags a request in TrackerUI, TrackerUI emits `flagged` (`boolean`), `flagUpdatedAt` (ISO-8601), and `flaggedBy` on that row in `_ViewOnly_JSON/mirror_<agentUuid>__<workbookSlug>.json` (`records[]`) and persists local flag state in `TrackerConfig` (`rowFlagsJson`).
   - LedgerUI compares `record.flagUpdatedAt` against `overlay.flagUpdatedAt` (newest ISO-8601 timestamp wins).
3. **Explicit Unflag Tombstone**:
   - Clearing a flag preserves `"flagged": false` with a fresh `"flagUpdatedAt"` timestamp in both `overlays_<actorUuid>.json` and TrackerUI's `rowFlagsStore` rather than deleting the key immediately, ensuring multi-actor merges and cross-app sync recognize that the flag was intentionally cleared.
4. **Non-Destructive Coordinator Status Override (`statusOverride`)**:
   - LedgerUI never edits agent `.xlsx` files. When a coordinator changes a request's status in LedgerUI, LedgerUI writes `statusOverride` alongside `statusBase` (the workbook status at the time of override), `statusUpdatedAt`, and `statusUpdatedBy`.
   - If the agent later saves a mirror (`exportedAt > statusUpdatedAt`) whose workbook `status` differs from `statusBase`, the agent's newer workbook status automatically supersedes `statusOverride`.
   - TrackerUI surfaces `overlay.statusOverride` (`statusUpdatedBy` / `statusUpdatedAt`) as a coordinator badge and 1-click apply action in its UI.
5. **Bidirectional Timestamped Notes (`ledgerNotes[]`, `ledgerNote`, `noteUpdatedAt`)**:
   - **LedgerUI → TrackerUI**: Coordinators compose timestamped notes in LedgerUI (`ledgerNotes[]`: `{ noteId, timestamp, formattedStamp, authorUuid, authorName, text }`, plus legacy newline-joined `ledgerNote` formatted as `[MM-DD-YYYY hh:mm AM/PM] (<AuthorName>) <text>`). LedgerUI writes them to `_Ledger/overlays_<actorUuid>.json`, logs `note_added` in `_Ledger/ledger-YYYY-MM-DD.json`, and mirrors them into `_SharedQueue/shared-queue.json` (`items[].overlay`).
   - **TrackerUI Ingestion & Round-Trip Protection**: When **TrackerUI** syncs `_Ledger/overlays_*.json` or `_SharedQueue/shared-queue.json` for the active **owner's** workbook (never mutating a foreign teammate's workbook), any unmerged coordinator note (checked by `noteId` and normalized core text) is appended chronologically into the request's latest daily tab `Action Notes` cell using `[MM-DD-YYYY hh:mm AM/PM] (<AuthorName>) <text>`, saved to the working `.xlsx` and `_ViewOnly_JSON/` mirror, and marked synced.
   - **TrackerUI → LedgerUI**: Agent notes saved in TrackerUI (including merged coordinator notes) flow into `_ViewOnly_JSON/mirror_*.json` (`records[].notes`) with uniform `[MM-DD-YYYY hh:mm AM/PM]` timestamps. LedgerUI deduplicates matching coordinator notes against `rec.notes` when rendering unified notes so a synced note appears once in chronological order without duplication.

---

### 3.6 Agent Private State Snapshot (`Agents/<AgentName>/_State/state_<agentUuid>.json`) — `trackerui.state.v1`
Written by **TrackerUI** (auto-snapshotted on config/save changes + manual backup/restore) for complete Chrome-wipe recovery of `localStorage` and `IndexedDB` metadata.
- **Automated Wipe-Recovery Check**: Whenever an agent connects an Agent Folder or Team Root Folder in a fresh/cleared browser (no saved local `agentName` or profiles), TrackerUI automatically checks `<AgentFolder>/_State/` for the newest `state_*.json` file and prompts the user in plain English (no technical jargon) to restore their settings in one click while keeping their Excel workbooks and newly connected folder handle intact.

```json
{
  "schemaVersion": "trackerui.state.v1",
  "ledgerId": "550e8400-e29b-41d4-a716-446655440000",
  "exportedAt": "2026-11-25T15:30:00.000Z",
  "appVersion": "v1.25.0",
  "agentIdentity": {
    "agentUuid": "11111111-2222-4333-8444-555555555555",
    "agentName": "Jane Doe",
    "role": "Agent",
    "defaultView": "daily-tracker"
  },
  "localStorageSnapshot": {},
  "directoryDescriptors": {
    "teamRootName": "BidderSupportTeam",
    "agentDirName": "Jane Doe",
    "lastActiveWorkbookName": "Agent Bidder Support Tracker - November 2026.xlsx"
  }
}
```

---

### 3.7 Daily Audit Ledger (`_Ledger/ledger-YYYY-MM-DD.json`) — `ledgerui.audit.v1`
Written by **LedgerUI** to capture an append-only, deduplicated (`eventId`) daily audit trail of ticket lifecycle transitions (`created`, `claimed`, `claim_confirmed`, `released`, `reassigned`, `status_changed`, `flagged`, `unflagged`, `note_added`).
- LedgerUI automatically prunes confirmed, completed, released, or stale prior-day `_SharedQueue/claims/*.json` receipts and consumed `_SharedQueue/items/*.json` files **only after** `_SharedQueue/shared-queue.json` and `_Ledger/ledger-YYYY-MM-DD.json` have both been safely written.

```json
{
  "schemaVersion": "ledgerui.audit.v1",
  "date": "2026-12-03",
  "ledgerId": "550e8400-e29b-41d4-a716-446655440000",
  "updatedAt": "2026-12-03T18:00:00.000Z",
  "eventCount": 1,
  "events": [
    {
      "eventId": "evt-0123456789abcdef",
      "date": "2026-12-03",
      "timestamp": "2026-12-03T18:00:00.000Z",
      "trackingUuid": "8f4a92c1-3d12-4b9a-9c7e-1a2b3c4d5e6f",
      "eventType": "status_changed",
      "agentUuid": "22222222-3333-4444-8555-666666666666",
      "agentName": "Alex Rivera",
      "fromStatus": "In Progress",
      "toStatus": "Waiting",
      "sourceFile": "_Ledger/overlays_22222222-3333-4444-8555-666666666666.json"
    }
  ]
}
```

---

## 4. Export Interoperability Standards

- **CSV (`.csv`)**: UTF-8 with BOM (`\uFEFF` for clean Desktop Excel opening), RFC-4180 quoting/escaping, formula-injection neutralization (`'`), supporting both **Current Filtered View** and **Full Ledger** scopes.
- **Excel (`.xlsx`)**: Generated via ExcelJS in **LedgerUI** with styled multi-tab output (`Master Ledger`, `KPI & Category Summary`, `Agent Breakdown` including `Waiting / Hold`) and an optional metadata toggle (`trackingUuid`, `agentName`, `carryCount`, ledger overlays).
- **Analytics PDF Report (`.pdf`)**: Print-ready vector landscape report generated offline via `@media print` from the **📈 Analytics & Charts** tab.

---

## 5. Contract Change Log

| Version | Date | Summary |
|---|---|---|
| `v1.3` | `2026-12-03` | Standardized one uniform note timestamp format (`[MM-DD-YYYY hh:mm AM/PM]`) across TrackerUI and LedgerUI; added bidirectional timestamped notes (`ledgerNotes[]`, `noteUpdatedAt`, `note_added` audit event) across `ledgerui.overlay.v1`, `trackerui.queue.snapshot.v1`, and TrackerUI daily `Action Notes` auto-merge; added `isOverdue` on mirror `timeline[]` entries. |
| `v1.2` | `2026-12-03` | Bidirectional request flagging (`flagged`, `flagUpdatedAt`, `flaggedBy`) across `ledgerui.overlay.v1`, `trackerui.queue.snapshot.v1`, and `trackerui.mirror.v1`; coordinator `statusOverride` / `statusBase` fields; `TrackerConfig`-first agent identity resolution order; `ledgerui.audit.v1` daily audit ledger documentation. |
| `v1.1` | `2026-11-30` | Consolidated single-file `_SharedQueue/shared-queue.json` (`trackerui.queue.snapshot.v1`) written by LedgerUI with `ownerActivity`, `overlay`, `winningClaim`, and `queueStatus` (`Open` / `Completed`); zero-friction out-sick & `takeover: true` claim resolution. |
| `v1.0` | `2026-11-25` | Initial contract: `ledgerId` explicit binding (`trackerui.ledger.v1`), per-agent/workbook JSON mirrors (`trackerui.mirror.v1`), conflict-free `_SharedQueue/` items & claims (`trackerui.queue.item.v1` / `trackerui.queue.claim.v1`), ledger overlays (`ledgerui.overlay.v1`), Chrome-wipe `_State/` snapshots (`trackerui.state.v1`), reserved `_Inbox/` namespace, and CSV/XLSX export standards. |
