# Standard Operating Procedure: SwiftPOS via SwiftDOSnet

> **Status:** PR 1 (contract + identity + URL hardening), PR 2 (observability:
> health strip, `/api/health` → `/api/status` fallback, daily 04:00 check,
> dashboard ATTENTION), PR 3 (multi-location / multi-terminal sales reports) and
> PR 5 (Bearer auth client — token storage, header injection, 401/403 mapping,
> rotation) are built. **Tailscale (WireGuard-based) is the chosen private
> transport**; PR 4's WireGuard/SSH design is superseded by the onboarding in
> §8. #221 stays open only for its own Stage 2 close-out. This file is the HHH
> half of the integration contract — see **Ownership** below.

---

## 1 · Ownership and the contract split

The integration has two halves, and neither repository commits to the other.

| Owned by SwiftDOSnet | Owned by HOSPO OPS (this repo) |
|---|---|
| `docs/hhh-integration.md` — API, payloads, errors, auth, version | This SOP — setup, health, consumer expectations |
| `GET /api/version` (`service`, `apiVersion`, `authMode`) | `SWIFTPOS_API_VERSION` pinned to `'1'` in `lib/swiftpos-connection.ts` |

- The canonical contract lives **only** in the SwiftDOSnet repo. HHH links to
  it; it does not keep a copy, so the two cannot drift.
- Any contract change gets a **paired issue** — one in each repo, linked both
  ways, both naming the contract version. The contract is **frozen** while the
  SwiftDOSnet contract PR is open.
- HHH codes against fixtures. A PR never depends on a live SwiftDOSnet; live
  checks happen in the joint smoke test only.
- No shared files, env, credentials or database. The only shared secret is the
  HHH token: created/validated in SwiftDOSnet, stored **encrypted** in HHH.
- HHH agents never edit the SwiftDOSnet checkout, and vice versa.
- **Contract URL:** `https://github.com/Smartcile/SwiftDOSnet/blob/main/docs/hhh-integration.md`
  (private repo — access required). The canonical copy still lives only in the
  SwiftDOSnet repo; this link is a pointer, never a mirror.

---

## 2 · Hard rule: HHH is a pure HTTP consumer

HOSPO OPS stores **one** `Venue.swiftPosBaseUrl` (http/https) and talks only to
SwiftDOSnet's HTTP API. It must never hold a SQL Server driver, host, database
name, port 1433/1434 or credential — the local test path is always
**HHH → SwiftDOSnet → sample SQL Server**, never HHH → SQL.

`normaliseSwiftPosBaseUrl` (`lib/swiftpos-connection.ts`) enforces this when a
URL is saved (`PUT /api/admin/venues/[id]`, **422** on failure):

- `http` / `https` only — `sqlserver:`, `mssql:`, `tcp:` and `file:` are
  rejected by name.
- A host is required; a path prefix is allowed (API-only reverse proxy).
- No username/password, no query string, no fragment.
- Ports **1433 / 1434** are rejected.
- Trailing slashes are stripped.

The validator runs on the venue save only (`PUT /api/admin/venues/[id]`,
**422** on failure). The health and data routes do **not** re-validate: they
fetch the stored value, so a legacy row saved before this rule simply fails as
an unreachable target until it is re-saved.

---

## 3 · Contract v1 (what HHH expects)

| Item | Value |
|---|---|
| Identity | `GET /api/version` → `{ service: "SwiftDOSNet", apiVersion: "1", authMode: "none" \| "token" }` |
| Identity auth | Unauthenticated metadata, never touches the DB |
| Versioning | No `/v1` URL prefix — `apiVersion` is a contract label |
| Auth staging | `AUTH NONE` or `AUTH TOKEN` (Bearer `sdos_…`). The token is write-only, stored AES-256-GCM encrypted, and sent as `Authorization: Bearer <token>` on every call (#221 PR 5) |
| Auth errors | `401 { error: "AUTH_REQUIRED" \| "AUTH_INVALID" }`, `403 { error: "SCOPE_DENIED" }` |

Endpoints HHH consumes: `/api/version`, `/api/lookups`, `/api/products`,
`/api/analytics/sales` (opt-in `discounts=true` adds the **applied-discount
breakdown + `promotionPricing` estimate**, contract §5.2, SwiftDOSnet
#107/#108 — see the promotions subsection below), `/api/promotions` (#671,
contract §5.13, SwiftDOSnet #107/#108/#110 — read-only promotion / happy-hour /
discount / mix-and-match / combo / price-level definitions), `/api/analytics/covers`, `/api/table-tracking/kitchen-dockets`,
`/api/timeclock` (#397, paired SwiftDOSnet#64 — live Touch open clocks plus
committed main-DB clocks in a date range; the additive read-only `finished`
list of clocked-out Touch clocks awaiting commit is paired SwiftDOSnet#81, #445)
and read-only **`/api/members`** (#540 Phase 1; account fields paired
SwiftDOSnet#85, member points paired SwiftDOSnet#91 — gift cards are matched to
SwiftPOS members by card/member number; contact/name PII is stripped on read
and never included in admin responses or logs. The additive `accountBalance` /
`accountTotalSales` / `accountLastSale` (#85) and `pointsBalance` (raw
`Member_Points`, #91) fields are optional and nullable so older builds keep
working; `0` is a real value and a missing/null field is shown as `NOT PROVIDED`.
Nothing is written to SwiftPOS — no balance, credit or voucher updates. Read-only
**`/api/members/types`** (#550, paired SwiftDOSnet#90) exposes the member
type/status labels (`MemberTypeTable` + optional `MemberStatusTable`; both keys
always present, `statuses: []` while the status table is empty) for the
Settings → SWIFT POS → MEMBERS mapping dropdowns.
The connection check additionally probes **`/api/health`** (the vendor's own per-source
freshness verdict) with **`/api/status`** (`lastSyncAt`) as the fallback.
For diagnostics only, additive `/api/version` fields (`build`, `loginRequired`,
`apiTokensConfigured`, `readTokens`, `adminTokens`) are parsed and shown in
Settings → SWIFT POS (`BUILD <build>` on the identity line, numeric
`TOKENS: READ n / ADMIN n` counts; no labels/hashes/secrets). The connection
check also makes one best-effort `GET /api/auth?path=/api/timeclock` probe and
stores `PATH /api/timeclock: <PASS|SCOPE_DENIED|AUTH_REQUIRED|AUTH_INVALID>`
(else `DIAGNOSTICS NOT AVAILABLE`) on the cached snapshot. That probe is
outside the HHH contract, never gates data routes and never affects `ok` or
tone. `/api/diagnostics` is **not** part of the HHH contract and is never
called.

> **Older builds:** a SwiftDOSnet build that predates `/api/health` (or answers
> neither `/api/health` nor `/api/status`) is supported — the strip and snapshot
> show `HEALTH: NOT AVAILABLE`, and the connection still reads as connected
> when `/api/lookups` answers. A time-clock 404 or 403 `SCOPE_DENIED` notice
> ends with `— BUILD <build>` when the identity knows the build, else
> `— SWIFTDOSNET BUILD UNKNOWN (CHECK v2.2.1 OR NEWER)`; update SwiftDOSnet to
> v2.2.1 or newer when the time-clock path probe is missing/404 or reports
> `SCOPE_DENIED`.

> **Gift cards → SWIFT POS LINK:** on `/admin/gift-cards` the panel matches
> each local gift card to its SwiftPOS member by persisted manual link, else
> card/member number, and shows LINKED / NOT IN SWIFT POS / NOT CONNECTED, the
> POS `Membership_Type` + description (with `Membership_Group`), the last-known
> `POINTS BALANCE` and `ACCOUNT BALANCE` (both `$x.xx`), mismatch flags with
> expected-vs-actual type/status codes, scoped counters and a REFRESH action.
> Gift-card-type POS counters use the GIFT CARDS group's mapped types (`POS
> MEMBERS (ALL TYPES)`, `POS GIFT CARDS`, `POS GIFT CARDS MATCHED`, `POS GIFT
> CARDS NOT IN HHH`, `OTHER POS MEMBERS`) and, when the group has a GROUP CODE
> scope set (#599), only members in that `Membership_Group`; the mapped
> gift-card-type POS members not in HHH are listed read-only and can be created
> from **SWIFT POS MISSING CARDS** below (#568 Phase 4). Scope also applies to
> card-number auto-matching, the manual-link picker and manual LINK validation
> (422 out of scope) — see the MEMBERS mapping section.
> DRAFT cards are expected to carry the active codes (matching the #553 CSV
> export), so a DRAFT member with `4/1` is not flagged; a real type/status code
> difference (e.g. `4/0` on a DRAFT) is flagged inline. A manager with
> `performance.giftcards.redeem` can **LINK** a card to a mapped GIFT CARDS
> SwiftPOS member through a cached picker (`GET
> /api/admin/customer-memberships/gift-cards/pos-link/members?q=`, capped,
> PII-stripped) or **UNLINK** it (`POST`/`DELETE
> /api/admin/gift-cards/[id]/pos-link`); a member another live card already
> claims is rejected (409) and link/unlink append `POS_LINK`/`POS_UNLINK`
> history. Manual link changes HHH matching only — the card number and the
> SwiftPOS CSV export are unchanged, and nothing is written to SwiftPOS. A
> linked card whose field is null/absent shows `NOT PROVIDED` for that field.
> When POS members were inspected, a field absent from the payload shows the
> pending note (account fields #85, points #91 — older SwiftDOSnet build),
> while a field present with every value null shows `SWIFTDOSNET RETURNED
> NULL`; `$0.00` is a real value and hides the note. With UNRECOGNISED members
> JSON the panel shows UNAVAILABLE (never cached as an empty list); only the
> 2,000 highest-numbered cards are checked and a truncation note appears if
> more exist. No write or top-up controls target SwiftPOS.
>
> **Gift cards → SWIFT POS RECONCILE (used numbers, #581):** below the link
> panel, **SWIFT POS RECONCILE** lists DRAFT cards in scope (default = the
> current venue-year series — 2027 DRAFTs untouched; **ALL YEARS** widens it)
> and classifies each from the cached read-only report: `POS BALANCE`
> (`pointsBalance > 0`, preselected; 1 point = $1), `ZERO BALANCE — CONFIRM`
> (`0` is ambiguous — unused or fully redeemed, never preselected),
> `NO BALANCE DATA` (null/absent — fail closed), `NOT IN SWIFT POS`,
> `AMBIGUOUS MEMBER` or `POS NOT CONNECTED`. Managers can add rows manually or
> type a number/range quick-select (e.g. `20260001-20260111`) to mark known
> used zero-balance numbers. `GET /api/admin/gift-cards/reconcile-pos`
> (preview, guard `performance.giftcards.view`, `?year=&allYears=1&refresh=1`)
> reuses `loadGiftCardPosLinkReport`; `POST /api/admin/gift-cards/reconcile-pos`
> (apply `{ cardIds }`, cap 500, guard `performance.giftcards.redeem`) re-reads
> the cached POS balance and marks only still-DRAFT venue cards as `ISSUED`
> with `amount` = POS points snapshot or `$0`, `issuedAt` null, no PDF,
> provenance `swiftPosReconciledAt` / `swiftPosReconciledSource`
> (`POS_BALANCE` | `MANUAL`) / `swiftPosReconciledBy`, and a `POS_RECONCILED`
> history event. Nothing is written to SwiftPOS; a disconnected venue can still
> apply manually ($0 snapshots). Apply is idempotent and race-safe (per-card
> conditional update; non-DRAFT cards are reported skipped), and reconciled
> cards are read-only in HHH for manual actions — redeem, reset, replace,
> status/edit PUT and delete are blocked (`REDEEM IN SWIFT POS`); the Phase 3
> POS activity sync applies SwiftPOS purchases/redemptions/reversals to them
> (SwiftPOS stays authoritative for manual HHH changes). They show a
> `USED IN SWIFT POS` badge in admin/worker lists and the worker detail hides
> redeem/reset. Because reconciled cards are `ISSUED`, the next-card/issue
> flows skip them automatically; pre-created future-year DRAFTs wait, so when
> every 2026 DRAFT is used/reconciled the issue flow premakes the next
> current-year number (e.g. `20260201`) rather than jumping to 2027. Deploy:
> additive `prisma db push` (three nullable `GiftCard` columns), no backfill.
>
> **Gift cards → SWIFT POS MISSING CARDS (#568 Phase 4):** below SWIFT POS
> RECONCILE, **SWIFT POS MISSING CARDS** lists the mapped gift-card-type POS
> members that have no HHH card (`posGiftCardsNotInHhh` from the same cached
> read-only `/api/members` report) with type, status, POS points balance (1
> point = $1) and any number collision. `GET
> /api/admin/gift-cards/missing-pos?venueId=&refresh=1` (guard
> `performance.giftcards.view`) reuses `loadGiftCardPosLinkReport` and checks
> ALL HHH card numbers for the venue — including soft-deleted rows, which still
> occupy the unique key, and any live VOIDED/EXPIRED collision — flagging those
> rows not creatable. `POST /api/admin/gift-cards/missing-pos`
> (`{ memberNumbers }`, cap 500, guard `performance.giftcards.issue`) is the
> explicit confirmed create: selected numbers must still be in the cached POS
> missing list and not exist in HHH (duplicates and unique-constraint races are
> skipped, never retried), and each card is created `ISSUED` with `amount` =
> POS points snapshot (1 point = $1; `$0` when zero/unknown), `redeemedAmount`
> 0, `issuedAt` null, no PDF, a `POS_RECONCILED` history event (`CREATED FROM
> SWIFT POS …`) and the #581 provenance columns (`swiftPosReconciledAt`;
> `swiftPosReconciledSource` = `POS_BALANCE` or `POS_MISSING`;
> `swiftPosReconciledBy`). It also syncs the mirrored GIFT CARDS membership
> best-effort. Nothing is auto-created and nothing is written to SwiftPOS; a
> disconnected/not-OK POS read reports honestly and POST refuses (409) until
> the cached read is OK. `giftCardSortValue` now orders non-`YYYY####` plain
> numeric member numbers numerically (legacy `0001` rows and year-series order
> unchanged).

### Identity outcomes (one brain: `parseSwiftPosVersion`)

| `/api/version` result | Meaning | Data routes |
|---|---|---|
| `OK` | Service matches `SwiftDOSNet` (case-insensitive) and `apiVersion` is `1` | proceed |
| `MISSING` | Endpoint absent (404 / non-JSON) — an older build | **proceed** (amber warning) |
| `MISMATCH` | Wrong service, wrong version, or an unsupported `authMode` | **blocked (409)** |
| `AUTH_REQUIRED` | Vendor says `authMode: "token"` and HHH has **no token that resolves** | **blocked (409)** — `AUTH REQUIRED — TOKEN NOT CONFIGURED`, no doomed 401 |
| `OK` (token mode) | Vendor `authMode: "token"` and HHH has a token configured | proceed — every call carries the Bearer header |
| `UNREACHABLE` | Host/network failure | proceed; the data call fails with its normal 502 |

`MISSING` is only acceptable in the local **AUTH NONE** stages. The production
stage requires `OK`.

---

## 4 · Connection check + observability

`GET /api/admin/swiftpos/health` returns the cached snapshot from
`Venue.swiftPosLastCheck` (never calls the POS). `POST` runs the check
(**TEST CONNECTION** in Settings → SWIFT POS):

1. the `/api/version` identity handshake (forced — never the 5-minute cache);
2. `GET /api/lookups` — proves the API's active read path and counts
   locations/terminals/clerks;
3. best-effort `GET /api/health` — reads the vendor's verdict directly:
   top-level `ok`, `sources[].state` (`fresh | stale | running | unknown |
   disabled`), `sources[].lastError`, `sources[].watermarkAt` and
   `sources[].lastSuccess.finishedAt`. If the endpoint is absent,
   `GET /api/status?limit=1` (`lastSyncAt`), labelled
   `HEALTH ENDPOINT NOT AVAILABLE — STATUS FALLBACK`; if both are absent,
   `HEALTH: NOT AVAILABLE`.
4. best-effort diagnostic `GET /api/auth?path=%2Fapi%2Ftimeclock` — parsed to
   `{ path, pathDecision }` and stored on the cached snapshot as
   `timeclockPath` (older builds / 404 / non-JSON / unknown shape → `null`,
   shown as `DIAGNOSTICS NOT AVAILABLE`).

Health detail and the timeclock path diagnostic are **best-effort only** — a
missing or failing `/api/health`, `/api/status` or `/api/auth` probe never
makes a reachable link fail and never changes `ok` or tone. `/api/diagnostics`
is never called. The parser never echoes a raw vendor/ledger message; it names
the source and its state in plain English.

### Health verdict (`/api/health`)

The pinned v1 shape is:

```json
{ "checkedAt": "…", "ok": true,
  "sources": [{ "name": "warehouse", "label": "Warehouse", "state": "fresh",
                "expected": true, "watermarkAt": "…", "lastSuccess": { "finishedAt": "…" },
                "lastError": null }],
  "importer": { "…": "…" } }
```

`ok` is `false` iff a source is stale. HHH's verdict:

- **degraded** = `ok: false`, **or** any expected source is `stale`, **or** any
  expected source is `unknown` (never run), with or without a `lastError`;
- **unreadable** = every expected source is `unknown` with a `lastError`
  (warehouse unreachable) — the strip goes red, not amber;
- **running** is a live sync in progress, so it is healthy, not degraded;
- the age comes from the **newest** `watermarkAt`, falling back to
  `lastSuccess.finishedAt` and then the legacy `lastSyncAt`;
- `disabled` sources are never treated as expected.

| Vendor result | Health line | Strip |
|---|---|---|
| `ok: true`, expected sources `fresh`/`running`/`disabled` | `HEALTH: OK — WAREHOUSE SYNCED <age>` | green |
| `ok: false` or an expected source `stale` | `HEALTH: ATTENTION — <SOURCE> STALE — WAREHOUSE SYNCED <age>` | **amber** — `ATTENTION` |
| an expected source `unknown` (never run) | `HEALTH: ATTENTION — <SOURCE> UNKNOWN — WAREHOUSE SYNCED <age>` | **amber** — `ATTENTION` |
| some expected sources `unknown` with `lastError` | `HEALTH: ATTENTION — <SOURCE> UNREADABLE — WAREHOUSE SYNCED <age>` | **amber** — `ATTENTION` |
| every expected source `unknown` with `lastError` | `HEALTH: UNAVAILABLE — <SOURCE> UNREADABLE — WAREHOUSE SYNCED <age>` | red — `DATA UNAVAILABLE` when the identity is `OK` |
| a cached snapshot written before this parser | its stored `health.message` | old behaviour (no verdict fields) |
| `/api/status` fallback | `HEALTH ENDPOINT NOT AVAILABLE — STATUS FALLBACK — WAREHOUSE SYNCED <age>` | unaffected |
| neither endpoint | `HEALTH: NOT AVAILABLE` | unaffected |

The result is cached on the venue:

| Column | Meaning |
|---|---|
| `swiftPosLastCheckAt` | When the check ran |
| `swiftPosLastCheckOk` | `true` when lookups answered and identity is not `MISMATCH`/`AUTH_REQUIRED` |
| `swiftPosLastCheck` | JSON snapshot (`message`, `identity`, `counts`, `options`, `health`, `latencyMs`, `checkedAt`, `baseUrl`) |

The snapshot also caches the **location and terminal lists** from
`/api/lookups` (`options`), so the sales/covers filter pickers need no extra POS call.
A snapshot cached before PR 3 has no `options` key — the picker then says
`LOCATION/TERMINAL LIST NOT LOADED` until TEST CONNECTION (or the daily check)
refreshes it.

- A failed check is **also cached** (502/409) so the UI can show the reason.
- Guard: `ops.inventory.view`. MANAGER is venue-locked to the active venue; an
  ADMIN may name an accessible venue (with none, `resolveScopedVenueId` falls
  back to the session's home venue).
- Identity cache in the app process: 5 minutes (`resolveSwiftPosIdentity`), so
  the four data routes do not re-fetch per request. The entry carries an auth
  fingerprint (mode + a hash of the token), so saving a new token/mode misses
  the cache; the check always forces.

### Settings strip

Under the SWIFT POS heading: the verdict, the last message, `IDENTITY: …`
(`OK` / `MISSING` / `MISMATCH` / `AUTH_REQUIRED` / `UNREACHABLE`), the lookups
counts, the health line, `LAST CHECKED <age>` and the effective URL, plus
**TEST CONNECTION** (POST). `GET` only, until the button is pressed.
**TEST CONNECTION tests the *saved* URL** — save a new value first
(`SAVE THE URL FIRST`); it never tests unsaved typing.

| State | Colour |
|---|---|
| Identity `OK`, lookups answered and health `ok`/fresh | green — `CONNECTED` |
| Identity `OK` but the health verdict is degraded (stale/unknown) | **amber** — `ATTENTION`, not `CONNECTED` |
| Identity `MISSING` **and lookups answered** (older build) | **amber** — `IDENTITY UNVERIFIED`, not a failure |
| `MISMATCH` / `AUTH_REQUIRED` / `UNREACHABLE`, or `MISSING` with a failed lookup | red |
| Every expected health source unreadable | red — `DATA UNAVAILABLE` when the identity is `OK` |
| No check has run | grey — `NOT CHECKED YET` |
| Venue has no `swiftPosBaseUrl` | grey — `NOT CONFIGURED`, not an outage |
| No `ops.inventory.view` grant | grey — `NO ACCESS TO SWIFT POS HEALTH`, not an outage |

### Daily check + alert

- The internal cron runs `runSwiftPosHealthChecks` at **04:00** in the app's
  `DEFAULT_TIMEZONE` (`SWIFTPOS_HEALTH_HOUR`), before parking health at 05:00.
- Only active, non-demo venues with a `swiftPosBaseUrl` are checked; a venue
  already checked earlier the same **venue-local** day is skipped. With no
  configured venue there are **no network calls at all**. One venue throwing
  never aborts the rest — it is recorded as an errored row and the run
  continues.
- Each run updates the same cached snapshot, so the Settings strip and the
  dashboard see the daily result.
- The dashboard **ATTENTION** widget shows `SWIFT POS LINK — <message>` when the
  last check failed or is older than **36 hours**. A venue with no URL never
  warns.

### Staff sync automation (#311)

- **Settings → SWIFT POS → STAFF SYNC** keeps the manual LINK/UNLINK/CREATE
  actions and adds a persisted clerk refresh. The internal cron runs the same
  snapshot daily at **07:00** (`SWIFTPOS_STAFF_SYNC_HOUR`), once per
  **venue-local** day; `GET/POST /api/cron/swiftpos-staff` (`CRON_SECRET`,
  `?force=1`) is the external-scheduler fallback. The scheduled run **never
  links, creates or unlinks staff** — it only stores the clerk snapshot and a
  change diff for the next run. A venue already refreshed today is skipped
  unless forced, and one venue's failure never aborts the rest.
- `SwiftPosStaffSyncRun` holds source (`MANUAL` / `CRON`), status (`OK` /
  `FAILED`), counts (`NEW` / `RENAMED` / `NO LONGER LISTED`), the last OK clerk
  snapshot and the stored diff. The first OK run is the baseline; a failed run
  writes the error and never touches the baseline. A clerk missing from the
  feed is reported, never auto-unlinked.
- Suggestions follow **EMAIL → EMPLOYEE NUMBER → EXACT NAME** with a
  confidence/reason chip. Only active, unlinked staff are considered; an
  ambiguous signal shows `AMBIGUOUS — n STAFF MATCH` and one person is suggested
  to only one clerk. The employee-number rung exists only when the vendor lookup
  actually supplies that field.
- **Bulk link** (`LINK ALL SUGGESTED`) confirms up to **20** pairs and posts
  only their `clerkIds`; the server re-resolves suggestions from a fresh lookup,
  so a stale page skips instead of linking the wrong person.
- Every manual LINK/UNLINK/CREATE writes `SwiftPosStaffLinkEvent` in the same
  transaction as the staff write (actor, clerks/staff snapshots, before/after,
  `pinSet`, plain-English note). The bcrypt hash, encrypted copy and token are
  never returned or audited.
- **PIN policy is unchanged:** LINK sets the clerk id as the worker PIN only
  when the person has no PIN; an existing PIN is never overwritten; a PIN clash
  (or a clerk number that is not 1–4 digits) links without a PIN and says so.
- **Ignored clerks (#444).** Non-staff logins (admin API logins, the POS
  vendor's clerk, etc.) can be ignored from **Settings → SWIFT POS → STAFF
  SYNC**: each unlinked row has **IGNORE** (confirm + optional reason), and an
  `IGNORED (n)` section lists them with **UNIGNORE**. Stored per venue in
  `SwiftPosIgnoredClerk` (`clerkId` trimmed, case-insensitive compare, name
  snapshot, reason, actor, `@@unique([venueId, clerkId])` spanning soft deletes
  so re-ignoring revives in place, `@@index([venueId])`). POST actions
  `IGNORE_CLERK` / `UNIGNORE_CLERK` use the existing `team.staff.edit` guard,
  `resolveScopedVenueId`, and audit `IGNORE_CLERK` / `UNIGNORE_CLERK` in
  `SwiftPosStaffLinkEvent` (rendered in RECENT CHANGES). Ignored clerks are
  excluded from the staff-sync `NEW` / suggestion ladder / bulk link and sync-run
  change counts (the raw clerk snapshot still stores them for the baseline); an
  ignored clerk is never marked `LINKED` and can never claim a staff suggestion.
  The LIVE STAFF unlinked count and the Clocks + LIVE STAFF unmatched-clerk
  strips also drop ignored codes. All local filters run **after** the vendor
  caches (~60 s LIVE STAFF lookups, ~15 s timeclock) so an ignore takes effect
  immediately on the next request.
- **Security groups + location mapping (#444, multi-group #484).** Clerk rows
  carry additive `groupId` / `groupName` when SwiftDOSnet supplies them — paired
  **Smartcile/SwiftDOSnet#80** exposes `ClerkTable.Clerk_Group` →
  `ClerkGroupTable` named groups. HHH tolerates older builds that omit the
  fields: those clerks read as `UNGROUPED`, and when no clerk has a group the
  LOCATION ↔ CLERK GROUP MAPPING editor shows an inline notice naming the
  missing `/api/lookups` clerk-group support (with the vendor issue reference)
  and leaves the location rows visible with the group controls disabled.
  `parseClerks` also tolerates a nested group object (`group` / `clerkGroup`:
  `{ value|id, text|name }`) alongside the flat fields. STAFF SYNC shows a
  **GROUP** column (group name, `GROUP <id>` when only an id exists, else
  `UNGROUPED`), a group filter, and an **UNLINKED BY GROUP** breakdown. A
  per-venue `Venue.swiftPosClerkGroupMap Json?` maps each SwiftPOS location to
  **one or more** clerk groups:
  `{ "<locationId>": ["<groupKey>", ...] }`. A legacy stored single-string
  entry (`{ "<locationId>": "<groupKey>" }`) loads as a one-item array and is
  upgraded on the next save — no backfill needed. The mapping is edited in
  STAFF SYNC (**LOCATION ↔ CLERK GROUP MAPPING**) with inline per-location
  group chips and name-match suggestions (`Akarana Eatery` → `EATERY`) and
  saved via `SAVE_CLERK_GROUP_MAP` (`team.staff.edit`). Unmapped locations show
  all groups; a clerk is kept when its group matches ANY mapped group of a
  selected location, and if any selected location is unmapped the filter falls
  back to all groups; ungrouped clerks show only with no filter. Mapping options
  are derived from all clerk rows (including ignored ones). The pure
  `filterClerksForLocations` helper drives the shared dashboard location filter
  (#443) for unlinked clerks and timeclock unmatched clerks.
- **Deploy (#444/#484):** additive `prisma db push` only — the
  `SwiftPosIgnoredClerk` table, the `Venue.swiftPosClerkGroupMap` column and
  the relation; no backfill or migration script. The map JSON shape changed
  from single string to array per location and is normalised on read/save.

Example snapshot health lines:

```
HEALTH: OK — WAREHOUSE SYNCED 4 MIN AGO
HEALTH: ATTENTION — SWIFTPOS STALE — WAREHOUSE SYNCED 20 DAYS AGO
HEALTH: ATTENTION — WAREHOUSE UNKNOWN
HEALTH: ATTENTION — SWIFTPOS UNREADABLE — WAREHOUSE SYNCED 20 DAYS AGO
HEALTH: UNAVAILABLE — WAREHOUSE UNREADABLE — WAREHOUSE SYNCED 20 DAYS AGO
HEALTH ENDPOINT NOT AVAILABLE — STATUS FALLBACK — WAREHOUSE SYNCED 4 MIN AGO
HEALTH: NOT AVAILABLE
```

---

## 5 · Auth (Bearer token)

The v1 contract supports `authMode: "none"` (default) and `"token"`. HHH stores
one credential per venue and sends it on every call; `/api/version` stays
unauthenticated.

### Creating the token on SwiftDOSnet

1. In SwiftDOSnet, create a token labelled `hhh-a` (its auth admin/CLI — see its
   `docs/hhh-integration.md`; HHH never edits that repo).
2. Copy the raw `sdos_…` value **once** — SwiftDOSnet stores only its SHA-256.
3. Settings → SWIFT POS → **SwiftDOSnet auth**: set `AUTH MODE` to
   `TOKEN (BEARER)`, paste the token and press **SAVE AUTH**.

The token is write-only in HHH:

- it is stored AES-256-GCM encrypted (`Venue.swiftPosAuthToken`) using
  `PARKING_SECRET_KEY`, falling back to `NEXTAUTH_SECRET`;
- `Venue.swiftPosTokenUpdatedAt` records when a non-blank token was last
  written (rotation audit, #313). It is stamped only on a real token overwrite;
  a mode-only, blank-token or URL save leaves it untouched, and **CLEAR TOKEN**
  sets it to null. Legacy rows have no truthful stamp and read `UNKNOWN`;
- the API returns only `{ authConfigured, authHint: "****1234", tokenUpdatedAt }`
  — never the token, never the ciphertext;
- leaving the field blank on a later save keeps the stored token; **CLEAR
  TOKEN** removes it explicitly;
- a token that cannot be decrypted (rotated key, legacy row, tampered value) is
  treated as **not configured**, never thrown or logged. The health strip then
  reads `AUTH REQUIRED — TOKEN NOT CONFIGURED` if the vendor demands a token;
- the admin backup (`GET /api/admin/backup`) contains the **encrypted**
  `swiftPosAuthToken`; restoring it on another instance needs the same
  `PARKING_SECRET_KEY`/`NEXTAUTH_SECRET`. Rotating either key makes stored
  tokens undecryptable — they are treated as "not configured", so set a new
  token.

### Rotation (`hhh-a` / `hhh-b`, no outage)

SwiftDOSnet keeps **two concurrent labelled tokens**. HHH stores **one** at a
time. Settings → SWIFT POS shows a **TOKEN ROTATION** panel with the same
runbook, the masked hint (never the raw token) and `LAST UPDATED` from
`Venue.swiftPosTokenUpdatedAt` (day-first date + whole-days age, e.g.
`LAST UPDATED: 12-11-2026 (14 DAYS AGO)`). A token older than
`SWIFTPOS_TOKEN_ROTATION_DAYS` (90 days) shows an amber rotation reminder. A
token with no stamp (legacy row) reads `UNKNOWN — RE-SAVE THE TOKEN TO START
TRACKING` rather than a misleading `0 days ago`.

1. Create the second token, `hhh-b`, vendor-side (keep `hhh-a` active).
2. In HHH, paste `hhh-b` and **SAVE AUTH** (overwrites `hhh-a`; a blank field
   keeps the old token). The token overwrite stamps `swiftPosTokenUpdatedAt`
   and invalidates the cached check; the save re-runs TEST CONNECTION, and the
   identity cache misses on the new token.
3. Confirm the strip is green / `AUTH TOKEN`.
4. Remove `hhh-a` on the vendor side.

Never remove the old token first — that is an outage. Reversing the labels next
time works the same way. The vendor-side token is the only credential HHH ever
writes; no token is revealed or managed from HHH.

### Auth errors

Every call surfaces a vendor `401 { error: "AUTH_REQUIRED" | "AUTH_INVALID" }`
or `403 { error: "SCOPE_DENIED" }` as a typed failure. The admin surfaces
(health, sales, covers, staff, menu-links, dockets, timeclock) return **502**
`AUTH FAILED — CHECK THE SWIFTPOS TOKEN` with `authFailed: true` (and
`vendorCode`), never a generic reachability error and never the vendor body.
DOCKETS stops its auto-refresh (default 5 s; venue setting 5–60 s) on an auth
failure until **REFRESH** succeeds, so a dead token cannot hammer the POS.

### Boundary: never the GUI, never a Cloudflare sidecar

HHH is an **API-only** consumer:

- never point the base URL at the SwiftDOSnet GUI (`/`) — it exposes Docker
  controls;
- never put a Cloudflare Tunnel / Cloudflare sidecar in front of this link.
  Cloudflare terminates TLS at its edge, so it can see the bearer token and the
  payload. **Tailscale is the chosen private transport** (WireGuard-based): the
  payload stays end-to-end encrypted between the two nodes, and the coordination
  service sees metadata only — run **Headscale** for self-hosted coordination if
  a third party must not see that metadata. Alternative private paths remain
  the SSH reverse tunnel + HHH-side API-only proxy or the relay-VPS fallback
  (packets only);
- the bearer token remains the credential and the **API-only filter remains
  mandatory** on every path;
- the token never goes in a query string, a URL, a log line or an error body.

---

## 6 · Sales reports: dates, locations and completeness

`GET /api/admin/swiftpos/sales?from=&to=&location=&terminal=&drawdown=1`
(guard `ops.inventory.view`, venue via `resolveScopedVenueId`, identity guard).

### Filters

- `location` is a SwiftPOS **`Location_Number`** (a short), never a name; the
  labels come from `/api/lookups` (cached on the health snapshot `options`).
- `location` and `terminal` are **repeatable** (`?location=1&location=2`) and
  commas are accepted. Values must be positive whole numbers — a typo is a
  **400**, never a silently dropped location.
- Blank = ALL (one call with neither value).

### One call per combination, capped

The vendor takes **one** `location` and **one** `terminal` per call, so a
combined report is the cartesian product:

- **Hard cap: 16 combinations.** Over the cap is **422**
  `TOO MANY LOCATION/TERMINAL COMBINATIONS (N) — NARROW THE FILTERS (MAX 16)` —
  the selection is never silently trimmed, because a dropped location would make
  the total lie.
- **Concurrency 4** (`mapWithConcurrency`) — at most four requests in flight.
- Rows merge by **uppercased `inventoryCode`**: the same product sold at two
  locations is one line with the summed qty/gross/net.
- The response carries the combined totals **plus** `groups[]` (one row per
  call: location/terminal, ok, totalQty, matchedQty, counts, rows, truncation,
  error) and `calls` + `durationMs`.
- **Future repeatable `location`:** `buildSalesReportPlan(…, { repeatableLocation:
  true })` collapses the N-call merge into one call per terminal. The route has
  one constant to flip; the UI needs no change.

### Partial failure — never a silent "complete"

- A failed combination is reported **per group** (`ok: false`, `error`) and is
  excluded from the totals; the report sets `partial: true` and `complete: false`.
- Every combination failing is a **502** with the first problem — there is no
  honest total.
- An **auth** failure (401/403) aborts the whole report: auth is global, not per
  location. The response is `authFailed: true` with
  `AUTH FAILED — CHECK THE SWIFTPOS TOKEN`.

### Truncation and wide ranges

- `/api/analytics/sales` is capped at **1,000 rows per call** today. `truncated`
  is an additive vendor field; while it is absent, a full 1,000-row page is
  treated as truncated. Either way the report sets `truncated: true` and
  `complete: false` — a truncated total is never labelled complete.
- A range wider than **31 days** carries a `warnings[]` entry
  (`WIDE RANGE — N DAYS …`) and the same hint shows before RUN.

### Settings UI

SALES tab: location/terminal chips from the cached lookups (ALL by default,
`CLEAR FILTERS`), a live combination count (`N CALLS · MAX 16`), a RUN-time
`PULLING N CALLS…` state, the combined summary with `SCOPE / CALLS / DURATION /
COMPLETE`, a **BY LOCATION / TERMINAL** table, and the `PARTIAL` / `TRUNCATED`
banners. The read-only drawdown runs on the merged set. The connection strip
stays mounted above the section tabs.

**Ledger category rollup (#465):** products carry an optional free-text
`MenuItem.ledgerCategory` (edited in MENU ITEMS or PRODUCT INFO; source-owned on
shared products). `buildSalesReportPayload` adds an additive `categoryRollups`
block computed from the same matched sale set (no extra vendor call, nothing
stored): each row is a ledger category with qty/gross/net, product count and
`sharePct`, plus `UNCATEGORISED`, `UNMATCHED` and `AMBIGUOUS` buckets so the
rows reconcile to the overall total; `complete` is false when the report is
partial or truncated. The SALES tab renders **SALES BY LEDGER CATEGORY** under
SOLD - MATCHED, shows a no-categories notice when no product has one, and
hides the section on older stored reports without the field. Per-category
budget comparison is a later follow-up.

**Set-menu composition rollup (#461):** a parent product's option groups can
link a choice to a child product (`MenuItemOptionChoice.menuItemId`) or a `$0`
PLU / instruction code (`swiftPosCode`, matched against matched sales row codes)
with `componentQty` and a `PER_ITEM` / `PER_COVER` group basis. The same payload
adds an additive `compositionRollups` block computed on request from
`lib/swiftpos-composition.ts` — parent qty/gross/net are unchanged, component
rows are nested (rung / expected / attributed / standalone) and never summed
into the parent, and shared components, ambiguous codes, unmatched targets,
standalone sales, partial and truncated reports are reported as caveats.
Nothing is persisted (per-receipt history waits on the SmartDOSnet endpoint).
Code ownership is computed from local products + choices (#667): a choice whose
code is claimed by more than one choice/product or collides with a product
`swiftPosId` is `ambiguous` and claims no attributed qty (rung + caveat shown);
`parentInventoryCode` on a sales row uses the exact parent's rung when present.
**SwiftPOS consumption** matches a sale code against `MenuItem.swiftPosId` or
`MenuItemServe.swiftPosId` (#666 Phase 5): a serve-code match draws only that
serve, a product-code match expands all its serves (a parent sale never expands
its option groups), and a code shared across products/serves is reported in
`errors` and not drawn. A matched recipe serve uses `explodeRecipeForDrawdown`
(made-stock rule, warnings in `errors`). Since #667 it also draws an
**unmatched** sale row whose code resolves to exactly one live option choice via
the shared `loadChoiceDrawdowns` + `choiceDrawdownMap` helpers (stock, recipe
and child-product targets, signed ADD/REMOVE); a multi-owner code or product
collision is reported in `errors` and not drawn. The SALES tab renders **SET
MENU / COMPOSITION** under the ledger rollup and hides it when there are no
composition groups.

### Trading day + scheduled pull (#123, built 2026-12)

The venue trades a **06:00–06:00** day, not a calendar day, and pulls sales
automatically each morning.

- **Per-venue settings.** `Venue.swiftPosTradingDayStart` (`HH:mm`, default
  `06:00`) and `Venue.swiftPosSalesPullTime` (`HH:mm`, default `06:05`) are
  separate, editable per venue in **Settings → SWIFT POS → SALES** (venue PUT;
  blank falls back to the default, malformed input is a 422 with no write).
  A saved SwiftDOSnet URL is the opt-in — there is no separate enable toggle.
- **Trading-day range.** Blank `from`/`to` on `GET /api/admin/swiftpos/sales`
  resolve to the venue's **current** trading day (venue-local, from
  `swiftPosTradingDayStart`) instead of the calendar date; explicit dates behave
  exactly as before. The response adds `tradingDay { date, start, label,
  defaulted }` and the UI captions it `TRADING DAY <date> · 06:00–06:00`. Pure
  helpers (`lib/swiftpos-trading-day.ts`) resolve dates and the venue-local clock
  through `Intl` (`Pacific/Auckland` in tests, clock always injected) so DST and
  month/year rollovers are handled and the server timezone is never used.
- **Run log + morning cache.** `SwiftPosSalesRun` (enum `RUNNING | COMPLETE |
  PARTIAL | FAILED`, unique `[venueId, tradingDay]` spanning soft deletes) stores
  the exact shaped sales report (`buildSalesReportPayload()` — the same builder
  the manual route uses, including best-effort drawdown), summary flags,
  warnings, error, attempts, duration, calls, trigger (`CRON | MANUAL`) and
  actor. One row per venue + trading day is the idempotency claim: a unique
  insert, or a conditional `updateMany` reclaim of a stale `RUNNING` row (older
  than 30 min, fewer than 2 attempts). A manual RETRY re-runs `FAILED`/`PARTIAL`
  in place and keeps the last good report if it fails again; `COMPLETE` is
  refused with **409 `ALREADY PULLED`**.
- **No auto-retry.** A `FAILED` run is never retried automatically. It is
  recorded on the run row, alerts on the dashboard, and waits for a manager's
  manual **RETRY** (`POST /api/admin/swiftpos/sales/runs`, guard
  `ops.inventory.view`, MANAGER venue-locked, actor recorded). Only a crashed
  `RUNNING` row is reclaimed (and after the attempt cap it is marked `FAILED`).
- **Range backfill + run-log filter (#578, no schema).** The same `POST
  /api/admin/swiftpos/sales/runs` accepts an optional `{ from, to }` pair of
  trading-day date keys (both or neither; real `YYYY-MM-DD` dates, ordered,
  **max 31 inclusive days** — 400 otherwise). The end date must be on or before
  the venue's **last completed trading day** (resolved from the same
  venue/shared-source trading-day start and timezone as the single-day path;
  `to > lastCompleted` is a 400 `TO MUST NOT BE AFTER <date>`) so the in-progress
  or a future trading day can never be stored COMPLETE and block the next morning
  pull. It loops the days oldest→newest and
  reuses `runVenueSalesPull({ trigger: 'MANUAL' })` for missing / `FAILED` /
  `PARTIAL` days only; `COMPLETE` and soft-deleted rows are skipped without a
  vendor call, a fresh `RUNNING` row returns `PULL IN PROGRESS`, and the response
  adds a per-day `days[]` summary (`COMPLETE | PARTIAL | FAILED | SKIPPED`,
  reason/error, run summary) plus counts, with the run list filtered to the same
  range. Without `from`/`to` the POST is the existing single-day RETRY unchanged.
  `GET /api/admin/swiftpos/sales/runs` accepts optional `from`/`to` (trading-day
  range, ordered pair) and `limit` (whole number 1–100; default stays **latest
  10**), so older days (e.g. 12-13..12-15) are no longer hidden by the latest-10
  cap; `lastRun` remains the venue's overall newest attempt and only
  `lastCompletedRun` carries a stored report. Ranges are ignored by the 7-day
  cron catch-up and no-auto-retry rules.
- **Scheduler.** `runScheduledSalesPulls({ now })` runs from the internal cron
  **every tick** (the backup pattern — self-gated per venue from the DB, so every
  venue's timezone/pull time works). Due once venue-local now ≥
  `swiftPosSalesPullTime`; it pulls the **just-closed trading day**
  (`from = to = lastCompletedTradingDayKey`), catching up one missing day per
  tick within a 7-day window. Active non-demo venues with a URL only; one
  failure never stops the rest; no network calls when none are configured.
  External fallback: `GET/POST /api/cron/swiftpos-sales` (`CRON_SECRET`,
  `?force=1` bypasses only the pull-time gate — never duplicates a day, never
  auto-retries a FAILED day). The 04:00 health job is unchanged.
- **UI + dashboard.** The SALES tab shows a **TRADING DAY / SALES PULL TIME**
  editor, a **LAST PULL** strip (status, trading day, finished age, calls,
  duration, warnings, error, **RETRY LAST TRADING DAY**), a **RUN HISTORY &
  RANGE BACKFILL** panel (FROM/TO inputs, **BACKFILL RANGE** up to 31 days,
  **FILTER RUNS** / **CLEAR FILTER** with `limit=100`, the run list, and the
  per-day backfill summary) and renders the stored morning report on open with
  an `AS PULLED <time>` badge labelled as the **last completed trading day
  only**, linking to **`/admin/sales`** for the live date-range report.
  `GET /api/admin/swiftpos/sales/runs?venueId=&from=&to=&limit=` feeds it.
  Dashboard ATTENTION
  adds one DB-only line: red `SWIFT POS SALES — <error>` for `FAILED`, amber
  for `PARTIAL`/`TRUNCATED` or a missing expected day once the venue has run
  history (never on a never-run venue), suppressed while `SWIFT POS LINK`
  already explains the failure.
- **Vendor day-boundary caveat.** SwiftDOSnet's `/api/analytics/sales` takes
  **date-only** `from`/`to` and has no time parameter. HHH chooses which date
  key to pull, but it **cannot re-bucket 00:00–06:00 lines** into a 06:00
  trading day. Verify the vendor's boundary against SwiftPOS's 06:00 day-end
  report as part of the #221 smoke test; if the vendor is calendar-date only,
  raise a paired SwiftDOSnet issue for a trading-day offset / time params.
  Until then the `TRADING DAY` label describes the selection only.
- **No writes.** The run stores only the HHH cache row; nothing is written to
  SwiftDOSnet and no stock is posted (#116 remains preview-only). Deploy:
  additive `prisma db push` (`Venue` columns + `SwiftPosSalesRun` + enum), no
  backfill.

### Guest covers report (#310)

`GET /api/admin/swiftpos/covers` (guard `ops.inventory.view`, venue via
`resolveScopedVenueId`, identity/token guard before the cache) proxies
SwiftDOSnet's `GET /api/analytics/covers`.

- **Query:** `from`, `to` (`YYYY-MM-DD`; blank defaults to venue-local today;
  date-only `to` includes the whole end day), single scalar filters `location`
  (short 1–32767), `terminal`, `clerk` (int 1–2147483647), `table` (int
  0–2147483647; 0 = counter/straight sale), `groupBy` (`day` default, `month`,
  `dow`, `hour`, `location`, `terminal`, `clerk`) and an optional explicit
  `compareFrom`/`compareTo` pair. Strict 400s: unsupported
  `media`/`category`/`product` filters, unknown `groupBy`, repeated or comma
  filters, invalid dates, and a lone, reversed, overlapping or unbounded
  comparison. Validation runs before any vendor call.
- **Response:** `{ groupBy, rows, totals, comparison, truncated }`. Rows carry
  `key, label, adultCovers, childCovers, covers, receipts, coversPerReceipt,
  gross, avgSpendPerCover`; ratios are `null` (rendered `—`) at a zero
  denominator, never 0/NaN. `totals` covers the full filtered set independent of
  the row cap. `truncated` applies only to location/terminal/clerk (cap 1,000,
  covers-desc); temporal buckets are uncapped. `comparison` is derived by the
  vendor from the previous window unless an explicit pair is supplied; match
  rows by `key`.
- **Covers semantics:** covers are a receipt-header fact. Counter and takeaway
  receipts carry none, so never invent a head-count. Day/month/dow buckets use
  the 05:00 trading window; `hour` is the receipt's local hour.
- **Errors:** vendor 400 `{ error }` passes through as 400; 404 → 502
  `COVERS REPORT NOT AVAILABLE ON THIS SWIFTDOSNET BUILD`; 500/502/network →
  502 unavailable (never an empty report); 401/403 → the shared auth mapping.
- **UI:** Settings → SWIFT POS → COVERS (`SwiftPosCoversPanel`) — date range,
  groupBy, location/terminal selects from cached lookups, clerk/table inputs,
  optional compare dates, RUN/REFRESH, summary, comparison block, rows table
  with previous/delta columns, empty state, truncated warning, LAST UPDATED and
  inline validation errors. Read-only; no new token.

### Shared vendor response cache (#374)

The vendor data routes wrap only the SwiftDOSnet read in a short in-process TTL
cache (`lib/server-ttl-cache.ts`, `lib/swiftpos-route-cache.server.ts`):

- **Sales** (`GET /api/admin/swiftpos/sales`): **~60 s**. Partial/truncated
  reports are cached too so repeated polls do not hammer a degraded POS; their
  `partial`/`truncated` flags and the original fetch time are preserved.
- **Covers** (`GET /api/admin/swiftpos/covers` and the dashboard
  `GET /api/admin/dashboard/covers` reader — same `swiftpos:covers` key scope,
  so a dashboard read and a Settings read of the same venue/day share one entry):
  **~60 s**. Only successful reads are cached (vendor 400/404/502 failures are
  never stored); `truncated` reports are preserved with the original `fetchedAt`
  and a `cached` flag.
- **Dockets** (`GET /api/admin/swiftpos/dockets`): **~4 s**; the cached payload
  keeps its original `from`/`to`/`generatedAt`/`fetchedAt` and its
  `freshness` marker. The best-effort `/api/health` probe behind `freshness` is
  cached separately for **~10 s** (see "Docket freshness" below).
- **Key and de-duplication.** Keyed by resolved venue + normalised query
  (`refresh` is ignored) + a non-secret connection fingerprint (normalised base
  URL + auth mode + a truncated SHA-256 of the token; the raw token never
  appears in a key). Concurrent misses for the same key single-flight one
  vendor call. Only successful vendor reads are cached — exceptions and
  `ok: false` / 4xx results are never stored.
- **Guards still run.** Auth, permission, venue scoping and the
  `resolveSwiftPosIdentity` check (`MISMATCH` / `AUTH_REQUIRED` → **409**) run
  before the cache on every request, including cache hits.
- **Bypass and timestamps.** `?refresh=1` bypasses the cache for a manual
  refresh. Responses carry the original vendor read time — sales has additive
  `fetchedAt`; dockets keeps `generatedAt` (plus `from`/`to`) and adds
  `fetchedAt`, `freshness` and `cached` from the cached read so a cache hit is
  not presented as a brand-new vendor fetch.
- **Scope.** In-process only (one cache per app instance; no Redis / new table).
  Health (`GET /api/admin/swiftpos/health`) is already DB-cache-only and is not
  double-wrapped.

### Docket freshness (#312)

`GET /api/admin/swiftpos/dockets` returns a `freshness` marker derived from the
vendor's `GET /api/health` `sources[]` row named `tabletracking` (cached ~10 s,
best-effort, 5 s probe timeout). Only that row is read — the top-level `ok`
verdict and the `raw` source must never decide the dockets marker, and docket
dates are never used to infer freshness.

| `tabletracking.state` | `freshness.level` | UI |
|---|---|---|
| `fresh` | `LIVE` | green `● LIVE` + `SYNCED <age>` |
| `running` | `LIVE` | green `● LIVE · SYNCING` (healthy sync in progress) |
| `stale` | `STALE` | amber; dockets may be the last mirrored snapshot |
| `unknown` + `lastError` | `STALE` | amber; conservative (unreadable) |
| `unknown` (never run) | `UNKNOWN` | amber; freshness unconfirmed |
| `disabled` | `SNAPSHOT` | amber; mirror only (no live worker/connection) |
| row missing / `/api/health` unavailable | `UNKNOWN` | amber; dockets still render |

`freshness` carries `{ level, vendorState, checkedAt, lastSuccessAt, message }`;
the vendor error text is never echoed. A stale/unreadable `raw` source does not
affect the dockets badge. **Caveat:** `tabletracking` is the mirror sync state,
not per-call provenance — a sync that finished seconds ago can still coincide
with a live docket fallback, so the UI guarantees "never snapshot presented as
confirmed live", not exact provenance. A per-call vendor source field is a
follow-up.

`Venue.swiftPosDocketRefreshSeconds` (default **5**, whole seconds 5–60,
validated on `PUT /api/admin/venues/[id]`, clamped on read) is editable in
Settings → SWIFT POS as **DOCKET REFRESH (S)**. The dockets client polls every
`refreshSeconds` (default 5 s) via the shared live-refresh hook, pauses while
the tab is hidden, refreshes on visibility/focus, and its manual **REFRESH**
sends `?refresh=1` to bypass the server cache. There is no SSE hub — the 4 s
shared cache keeps several browsers to roughly one vendor read per window.

### Dual-feed KVS dockets — straight/table-0 sales, line states, dietary (#396)

`GET /api/admin/swiftpos/dockets` is now the live KVS board feed:

- **Open-table + straight sales.** Open sales still come from
  `GET /api/table-tracking/kitchen-dockets` and remain the backward-compatible
  `dockets` array. Completed table-0 / counter sales are an **additive**
  `straightDockets` array read from `GET /api/table-tracking/paid-dockets`
  (paged 100/page to a cap of 5 with an overall ~9 s deadline, `truncated`
  reported; duplicate `transactionKey`s skipped and paging stops when a page
  yields no new keys; query sends only `from`/`to`/`limit`/`page` — **never**
  `includeCleared`, `/clear` or `/restore`). Open dockets, paid paging and the
  health probe run concurrently; open failures still reject (never cached) and
  paid failures still fail soft. Straight tickets are labelled `COUNTER /
  TAKEAWAY`. `minutes=0`
  caps paid receipts to a rolling 24 h (venue-local); open-table dockets stay
  all open. `paid-dockets` is **live** in the SwiftDOSnet v1 contract (§5.6,
  Smartcile/SwiftDOSnet#63): its rows are raw unfiltered `Receipt` records with
  unordered `lines[]`, unqualified local ISO `T` timestamps and additive
  `totalValue`. HHH reads the effective `pageSize`, additive `totalValue` (no
  UI use), paging and a page beyond the last (`rows: []`, `total` intact), then
  filters each raw line before rendering: `Ø`/`COMMENTS` system/comment rows,
  cleared/void bookkeeping text (`[CLEARED]`, `Cleared…`, `Item moved…`,
  `Transfer…`), zero-quantity cleared rows, discounts (named `…discount` or
  zero-qty negative) and negative-quantity reversals are dropped (reversals
  are still counted in `hiddenReversals`); genuine modifier rows (print group
  0 / null / 20) are kept as indented `instruction` rows and the rest are
  sorted by numeric `lineCounter`. A receipt left with no surviving rows is
  dropped. `straight.clearedBefore` is shown on the board as a compact
  `CLEARED BEFORE <time>` notice. The loader still treats the endpoint
  tolerantly and **fails soft** — paid 404/500/auth failures return the open
  dockets plus `straight.available: false` / `straight.error`, and the board
  shows `STRAIGHT SALES UNAVAILABLE`.
- **HHH-local KVS states.** SwiftDOSnet has no KVS data and nothing is posted
  back. Per-dish `COOKING` / `READY` / `SERVED` (buttons COOK / READY / SERVED)
  live in the additive `SwiftPosDocketLineState` table keyed by
  `(venueId, source, transactionId, lineKey)` — `lineKey` is the open `detailId`
  or paid `lineCounter`, ids stored as strings (64-bit transaction numbers).
  `PATCH /api/admin/swiftpos/dockets/status` requires `orders.orders.status`
  (reads stay `orders.orders.view`), is venue-scoped, caps `transactionId` (64)
  and `lineKey` (32) after trim, retries a concurrent-create `P2002` once as an
  update (else 409), is a no-op when the status is unchanged (timestamp/actor
  kept), and soft-deletes on `PENDING` (undo) with upsert/revive. States are
  merged **after** the ~4 s vendor cache; the daily 08:00 internal-cron job
  soft-deletes stale states older than 7 days. Completed straight tickets stay
  in `straightDockets` and the client shows them under DONE (hidden in ALL/OPEN)
  so SERVED can be tapped again to undo; open-table tickets show as DONE on the
  ticket filter.
- **Dietary badges.** Local venue `MenuItem` rows are matched on `swiftPosId`
  (trimmed, case-insensitive, live only) and `dietaryInfo` +
  recipe-derived allergens are unioned across duplicate codes; unknown codes
  stay neutral. The route returns an additive `dietary` map.
- **Board.** `KitchenDocketsClient` keeps the freshness badge/refresh setting
  and 5 s polling, and adds per-line buttons with who/when + waiting age, the
  ALL/OPEN/DONE ticket filter, a station/print-group filter (blank =
  UNSTATIONED), ticket age, allergen chips and the unavailable/truncated
  notices. Open and straight tickets merge oldest-first by their wall-clock
  anchor; a straight ticket's completion is judged from confirmed state so an
  in-flight PATCH never hides it. `canUpdate` reflects `orders.orders.status`.
- **Deploy:** additive `prisma db push` only (one new table reusing the
  `KitchenStatus` enum); no backfill or data migration. No SwiftPOS writes and
  no stock posting.

### KVS courses, instruction chips, allergens and HHH-local holds (#464)

- **Course / print-group sections.** Pure `docketCourseSections` in
  `lib/swiftpos-dockets.ts` groups a ticket's lines into ordered print-group
  sections: first-seen print-group order, vendor line order preserved inside
  each section, the **raw first-seen print-group label** as the header (no
  course-name mapping) and a per-section dish count. Instruction lines stay
  attached to the dish above them when they carry no print group of their own
  or their `printGroup` matches the dish above — across a print-group boundary
  they only follow the dish above when the print group matches, otherwise they
  join their own print-group section. `KitchenDocketsClient` renders the
  headers only when a ticket has more than one group.
- **Line-level STATION filter.** The STATION dropdown still includes a ticket
  when any of its dish lines matches (blank = `UNSTATIONED`), but inside a shown
  ticket the other-station lines are dimmed and carry an `OTHER STATION` tag so
  a cook still sees the whole ticket (`docketStationMatches` /
  `docketLineMatchesStation` / `docketMatchesStation`).
- **Split hint (heuristic, HHH-local).** `docketSplitHints` flags every ticket
  when 2+ **open-table** tickets share a table/booking AND a print-group label
  (straight/counter tickets excluded). The card shows
  `SPLIT HINT · N TICKETS · <GROUPS>` with a tooltip stating it is an HHH-local
  heuristic — SwiftPOS does not report splits (vendor companion request
  **Smartcile/SwiftDOSnet#83** asks for explicit course index / split id /
  parent line id / hold / plate fields).
- **Instruction chips.** Pure `lib/docket-instructions.ts`
  `parseDocketInstruction` conservatively classifies SwiftPOS instruction text:
  plate counts (`N`, `N PLATES`, `PLATES N`, `N X PLATES`, 1–99), hold phrases
  (the word `HOLD`; `WHOLE`/`ALL`/`DOCKET`/`ORDER`/`TABLE`/`EVERYTHING`/
  `ENTIRE`/`TICKET` → TICKET scope, else LINE) and exact `ALLERGENS` lexicon
  names (optionally an `ALLERGEN:` prefix / `ALLERGY` suffix, or a delimited
  list where every part is an allergen name). Everything else stays `GENERIC`;
  the raw description is ALWAYS rendered verbatim and never rewritten
  (`GLUTEN FREE` and `NUTS` are deliberately generic).
  `annotateDocketInstructionLines` stamps the additive derived `DocketLine`
  fields (`instructionKind`, `plateCount`, `instructionHoldScope`,
  `instructionAllergens`).
- **Instruction rendering + allergen union.** Instruction rows keep no status
  buttons; they render a `PLATES ×N` badge, a `HOLD` / `HOLD · WHOLE DOCKET`
  chip and amber raw text for holds/allergens. Allergen names recognised from
  attached instruction lines merge onto the dish's allergen chips
  (`mergeDocketAllergenChips` / `docketDishInstructionAllergens`): local menu
  allergens stay gold, instruction-only allergens are warning-styled with a
  `FROM A SWIFT POS ALLERGEN INSTRUCTION` tooltip. An unmatched allergen
  instruction (no dish above in its section) shows its chip inline.
- **HHH-local holds.** Additive schema (`prisma db push` only, no backfill):
  `SwiftPosDocketLineState.heldAt` / `heldById` for a per-line hold, plus a new
  `SwiftPosDocketHold` table keyed `(venueId, source, transactionId)` (unique
  spanning soft-deleted rows) for a whole-ticket (`HOLD ALL`) hold. Both live in
  HOSPO OPS only — nothing is written to SwiftPOS. The existing
  `PATCH /api/admin/swiftpos/dockets/status` route accepts
  `{ action: 'HOLD' | 'UNHOLD', target: 'LINE' | 'TICKET', source,
  transactionId, lineKey? }` with the same `orders.orders.status` guard, venue
  scope, key caps, no-op-keeps-stamp and P2002 retry-once-then-409 semantics as
  the status action. Status writes never touch `heldAt`/`heldById`; a PENDING
  status undo on a held line keeps the row live with PENDING status, while
  UNHOLD on a hold-only (PENDING) row soft-deletes it. `loadDocketLineStates`
  keeps held PENDING rows and resolves `heldByName`; `loadDocketTicketHolds`
  merges ticket holds after the ~4 s vendor cache like the line states; the
  daily prune also soft-deletes stale ticket holds (`holdsPruned`). On the
  board, dish rows gain `HOLD` / `UNHOLD` and the card header `HOLD ALL` /
  `UNHOLD ALL` (hidden without `orders.orders.status`), held lines (or lines on
  a held ticket) are dimmed with a `HELD` chip, a held ticket shows `ON HOLD`,
  held lines are excluded from the waiting-age alert, and a held straight
  ticket stays visible even when every dish line is SERVED.

### KVS cook totals — $0 modifiers and component portions (#467 PR4)

`GET /api/admin/swiftpos/dockets` adds an additive `composition` map built
post-cache from the local venue's live `MenuItem` option groups/choices/child
products (`lib/kvs-prep-totals.ts` pure builder + `lib/kvs-prep-totals.server.ts`
loader). Keys are the normalised parent `swiftPosId` (`role: 'PARENT'`, carrying
its local `itemId`), each choice's `swiftPosCode` ($0 PLU / instruction text)
and each child product's `swiftPosId` (`role: 'COMPONENT'`, with `productName`,
`choiceName`, `parent`, `componentQty`, `quantityBasis`, `choiceId`). Every
owner is kept for a shared key (#667 — a single owner stays a bare entry, a
shared key becomes an array; no first-wins). A local DB error degrades to `{}`
without blanking the pass; no schema change and nothing written to SwiftPOS.

`buildKvsCookTotals` (pure) computes the **COOK TOTALS** panel client-side from
the same 5 s poll — no printing, no new route:

- It prefers SwiftDOSnet #109 parent linkage when present (`parentDetailId` on
  kitchen dockets, `parentLineCounter` on paid lines, `parentInventoryCode` on
  either); otherwise it attaches instruction / `$0` component lines to the
  nearest preceding dish in the same print group (blank instruction print group
  follows the dish above; a different print group never attaches, mirroring
  #464 course sections). Choices match by `swiftPosCode` against the line's PLU
  text / description / code and child products by `swiftPosId`.
- A shared modifier/instruction key resolves against the preceding dish's parent
  `itemId`; with no unique matching owner it is listed as an ambiguous
  unmatched modifier instead of guessed.
- It aggregates **open-table + in-window straight tickets** (with local line
  states applied) into parent dish rows and modifier/component portion rows;
  a component contributes `parent line qty × componentQty` (`PER_COVER` = parent
  sold qty, `PER_ITEM` = one per set sale). A component line with no preceding
  dish counts as its own dish row. **SERVED lines are excluded** (a SERVED
  parent excludes its attached instructions/component lines). The STATION
  filter is respected (attached lines ride the parent's station).
- Unrecognised instruction text is listed separately as **UNMATCHED
  MODIFIERS** (count weighted by parent line qty); system rows are ignored.
  Shared codes with no matching parent dish are flagged `AMBIGUOUS`.

### Print-group scoped live dockets + local print groups (#630)

- **Schema (additive, `prisma db push` only, no backfill):** consumer-venue-
  scoped `SwiftPosPrintGroup` (name, optional SwiftPOS number, sortOrder, soft
  delete), `SwiftPosPrintGroupCategory` (`categoryKey` = `#<categoryNumber>`,
  fallback normalised name; label + category number), `SwiftPosPrinter` and
  `SwiftPosPrinterPrintGroup` (printer ↔ print group for future device routing).
- **SwiftDOSnet source:** `GET /api/print-groups` (§5.12, SwiftDOSnet #103)
  returns print groups (0/20 included) with `categories` and
  `printerMapping { available: false, note }`; an older build 404 falls back to
  `/api/lookups` printGroups + `/api/product-filters` + `/api/products`
  (tolerant; a failing lookups call is tolerated while products/filters work).
  Printer assignment is local only.
- **Admin:** Settings → SWIFT POS → PRINT GROUPS (`SwiftPosPrintGroups`) +
  `/api/admin/swiftpos/print-groups` (GET local list + fail-soft SwiftPOS
  preview, POST create; `/[id]` PUT/DELETE; `/[id]/categories` POST assign/move
  with label; `/[id]/categories/[categoryId]` DELETE; `/import` POST copy) and
  `/api/admin/swiftpos/printers` (GET/POST, `/[id]` PUT/DELETE replace-set
  group links). Guards `ops.menus.view` / `ops.menus.edit`; consumer-venue
  scoped. Import is idempotent, matches by SwiftPOS number (then name), and
  never moves an existing category mapping.
- **Resolution/scoping:** raw `printGroupNumber` is stored on open + paid lines;
  resolution order is manual category (inventoryCode → short-cached product
  catalogue → category mapping) → `printGroupNumber` → `printGroup` label →
  UNMAPPED; instructions follow their dish. The dockets loader resolves
  post-cache, best-effort, returning additive `printGroups` +
  `line.printGroupId`. Board and dashboard widget add a per-device PRINT GROUP
  selector (ALL / PASS, group, UNMAPPED; localStorage keyed per venue, removed
  group falls back to ALL) that scopes lines/tickets and widget summary/cook
  totals. The board adds a client-side LOCATION filter (untagged kept + flagged)
  and cards show the location name; the dashboard location filter behaviour is
  unchanged (new wording `OPEN DOCKETS SHOW ALL LOCATIONS`).

### Staff clocks in the Clocks tab (#397)

`GET /api/admin/swiftpos/timeclock?venueId=&from=&to=` (guard `team.clocks.view`,
venue-scoped via `requireScopedVenueId`, connection + identity guard before the
~15 s fingerprint-keyed cache, `?refresh=1` bypass) reads SwiftDOSnet's
`GET /api/timeclock` (**live** in the v1 contract §5.7 since
**Smartcile/SwiftDOSnet#64**). The parser is tolerant and the Clocks UI fails
soft with a POS status notice while local clocks still work. Contract §5.7
handling covers the `sources` wrapper (`sources.touch.state = live | snapshot |
unavailable` plus note), space-separated venue-local timestamps, optional/null
`clockingGuid`, and `truncated { live, committed }` (each list capped at 2,000
rows). A Touch `unavailable` response is still a partial `200` (`live: []` +
note) and committed rows still import; a committed source failure is a
ProblemDetails `500`, surfaced as a `200` `UNAVAILABLE` envelope with the
detail; an older build's `404` keeps the build-aware `NOT_AVAILABLE` copy.

- **Live Touch clocks = read-only.** `ClerkTimeClockTable` rows with
  `ClockOff IS NULL` are matched to staff by `Staff.swiftPosId` (trim/uppercase;
  a duplicate code is reported **AMBIGUOUS** and never silently picked) and shown
  in the Clocks tab's **ON SHIFT NOW (SWIFTPOS)** strip with clock-on, elapsed
  time, location/role, break state and the `Live` / `Snapshot` source marker.
  A snapshot fallback is labelled `SNAPSHOT — NOT LIVE` so it is never trusted as
  live data. Live clocks are not date-clipped (an overnight open shift from
  yesterday still shows).
- **Finished Touch clocks = read-only awaiting commit (#445).** Touch rows with
  `ClockOff IS NOT NULL` that have not yet been committed to the main database
  are returned in an additive `finished` list on the same vendor envelope
  (paired **Smartcile/SwiftDOSnet#81**; vendor window = shift overlap
  `ClockOn <= to AND ClockOff >= from`, vendor excludes already-committed rows,
  `truncated.finished`). HHH parses it tolerantly: an older build that omits
  `finished` yields `finished: []` and `finishedSupported: false`, and the UI
  shows a quiet `CLOCKED-OUT TOUCH SHIFTS NOT REPORTED BY THIS SWIFTDOSNET
  BUILD` line instead of pretending there are none. Matched rows appear
  read-only under `ON SHIFT NOW (SWIFTPOS)` as **FINISHED — AWAITING COMMIT —
  n** with staff name, `CLOCK ON HH:mm · CLOCK OFF HH:mm · WORKED <duration>`
  (same NZ break rule — rest paid, meal unpaid), location/role, `LIVE` /
  `SNAPSHOT` source badge and `AWAITING COMMIT`. They are **never imported**
  into `TimeClock` — the committed import stays the single writer. Range uses
  the overlap rule (the shift's venue-local clock-on **or** clock-off day in the
  selected range, so an overnight shift clocked in yesterday and out today still
  shows). **Dedupe:** a finished row is dropped when its non-zero
  `ClockingGUID` (lowercased) matches any `committed` row (pending/invalid
  included) or an existing local `TimeClock.swiftPosClockId` (the finished GUIDs
  are added to the same local lookup — no extra query). Touch `id` is never
  compared with committed/local ids (different databases). A row with no usable
  `ClockingGUID` (older Touch schema / zero GUID) is shown flagged **NO GUID —
  MAY DUPLICATE** and deduped on normalised clerk + clock-on wall clock against
  committed rows. Unmatched/ambiguous/missing-clerk finished rows go to the
  UNMATCHED CLERKS strip with the `FINISHED` source label (ignored clerk codes
  still excluded). `truncated.finished` is surfaced (`finishedTruncated`) with a
  truncation warning.
- **Committed clocks = idempotent import into HOSPO `TimeClock`.** Matched
  closed main-DB rows in the inclusive venue-local range are imported keyed on
  `TimeClock.swiftPosClockId` = `ClockingGUID` (fallback vendor `ID` when the
  GUID is absent/empty). New rows are `source: SWIFTPOS`, `approvalStatus:
  PENDING` (the existing manager approval still gates payroll), `breaksMinutes`
  from the three break pairs (complete pairs only), `note` from `ShiftNotes`,
  and the paid role resolved from the day's roster. Existing **PENDING** rows
  update `clockOut` / breaks / note in place only when they changed; existing
  **APPROVED** / **REJECTED** / soft-deleted rows and rows with a manager edit
  (`TimeClockEdit`) are skipped and reported (`EDITED`). A committed row with no
  `ClockOff` yet is **not** imported as an active session — it is reported as
  pending / awaiting clock-off and imports once the vendor row closes (the live
  strip covers it meanwhile). Creates tolerate a concurrent unique-key race
  (`P2002`) without failing the request. A re-sync never duplicates. Completed
  SwiftPOS rows appear in the Clocks table from local `TimeClock` with a
  `SWIFTPOS` source badge and remain editable / approvable like any other clock
  (ALL / HOSPO / SWIFTPOS source filter). The Clocks tab filters the selected
  day in the **venue timezone** (`GET /api/admin/timeclock?from=&to=` resolves
  day bounds via `zonedTimeToUtc`, and the client opens on `localDayKey()`), so
  an 08:00 NZDT imported clock lands under its venue-local day rather than the
  previous UTC day. Reads are capped to a 366-day inclusive range.
- **Unmatched clerks** (live, committed or finished) cannot import; they are
  returned and shown in an **UNMATCHED CLERKS** strip with clerk number/name and a shortcut
  to `/admin/settings?tab=swiftpos` (Settings → SWIFT POS → STAFF SYNC). A live
  row with no clerk number is reported as `MISSING CLERK NUMBER` rather than
  dropped. Clerk codes ignored in STAFF SYNC (#444) are dropped from the
  unmatched list after the cached vendor read. `truncated.live` is surfaced
  (`liveTruncated`) with a truncation note; `truncated.committed` shows the
  dedicated `COMMITTED CLOCK LIST TRUNCATED — NARROW THE DATE RANGE TO FETCH
  THE REST.` warning on the Clocks strip even when no rows were imported (no
  auto-split — narrow `from`/`to`).
- **Empty / error states.** The route returns the usual friendly 400 (not
  connected), 409 (identity blocked) and a 200 `AUTH_FAILED` / `NOT_AVAILABLE` /
  `UNAVAILABLE` envelope; a vendor 404 (older build without `/api/timeclock`)
  answers `NOT_AVAILABLE` with `SWIFTPOS TIME CLOCK IS NOT AVAILABLE ON THIS
  SWIFTDOSNET BUILD — BUILD <build>` (or `— SWIFTDOSNET BUILD UNKNOWN (CHECK
  v2.2.1 OR NEWER)` when the build is unknown), and a 403 `SCOPE_DENIED` notice
  gets the same build suffix. `AUTH_INVALID` / `AUTH_REQUIRED` copy is unchanged.
  A local DB/import failure returns a generic 500 (never labelled as a
  SwiftDOSnet reachability error). The UI shows `NOT CONNECTED` / `AUTH FAILED`
  / `UNAVAILABLE` without breaking local clocks. Empty committed data shows
  `NO LIVE CLOCKS - COMMIT IN TOUCH (POS KEY #145)` (Touch commit is POS key
  #145 + the Sales Processing Service run).
- **Schema (additive):** `ClockSource` gains `SWIFTPOS`;
  `TimeClock.swiftPosClockId String?` with `@@unique([venueId, swiftPosClockId])`.
  Deploy is additive `prisma db push` only — no migration or backfill. Nothing
  is written to SwiftPOS; local `TimeClock` / approval / payroll behaviour is
  unchanged, and the dashboard `LIVE_STAFF` widget does not consume live
  SwiftPOS clocks (imported rows flow through `TimeClock` automatically).

### SwiftPOS clock location ownership + shared-family attribution (#483)

A SwiftPOS clock-in belongs to the **location it was clocked in at**, not the
venue that happened to pull the feed. `Venue.swiftPosLocationIds` is reused as
the shared-family location → venue ownership map (the same config #443/#482
edit under Settings → SWIFT POS → SALES → VENUE LOCATIONS).

- **Modes.** One live venue with no live receivers = `SINGLE` — every clock row
  behaves exactly as before (all locations imported). Owner + live receivers
  (2+ venues sharing the SwiftPOS source: owner live/active/sharing the SWIFTPOS
  scope; receiver live/active/sharing enabled with `sharedSwiftPosVenueId = owner`
  — the receiver's own SWIFTPOS scope is outbound-only and not required) = `SHARED`. In `SHARED`
  an empty `swiftPosLocationIds` claims **nothing** (no import; the Clocks tab
  warns `NO SWIFT POS LOCATIONS CONFIGURED FOR THIS VENUE — SET IN SETTINGS →
  SWIFT POS → SALES`).
- **Pure brain — `lib/swiftpos-venue-locations.ts`** (client-safe):
  `buildSwiftPosLocationOwnership`, `resolveClockLocation` (`OWN` / `OTHER` /
  `AMBIGUOUS` / `UNMAPPED` / `NO_LOCATION`), the mode wrapper, warnings and the
  save-conflict helpers. Numeric `Location_Number` matches first; the
  `locationName` fallback is used only when there is no usable numeric id and
  is conservative (an ambiguous name is `UNMAPPED`, never guessed). A location
  claimed by two venues is `AMBIGUOUS`, never assigned. Server loader
  `lib/swiftpos-venue-locations.server.ts` reads the family **after** the 15 s
  vendor cache (same as ignored clerks), so mapping edits apply immediately.
- **Classification before matching.** `classifyTimeClockReport` takes the
  location scope and filters live/committed/finished rows **before** clerk
  matching and before recording unmatched clerks. `OTHER`/`AMBIGUOUS` rows go to
  a new `outOfLocation` summary (per-location groups, capped samples);
  `UNMAPPED`/`NO_LOCATION` go to `unmappedLocation`. Skipped rows are never
  imported, never shown in live/finished/pending and never appear in
  `UNMATCHED CLERKS`. `GET /api/admin/swiftpos/timeclock` adds `locationScope`
  (mode, configured, own locations, conflicts, warnings), `outOfLocation` and
  `unmappedLocation`.
- **Single writer per destination.** The local `TimeClock` lookup checks
  `swiftPosClockId` across **all family venue ids**. Own-venue rows keep the
  existing create/update/skip path; a key already present at another family
  venue is not created here and is reported in `import.importedElsewhere`
  (legacy misattribution — reported only, never auto-moved/deleted). The
  family-wide key set also feeds finished-row suppression. New rows stay on the
  destination venue (`venueId`), resolve the paid role against that venue
  (`resolveClockPosition`), and stamp the additive location snapshot
  (`TimeClock.swiftPosLocationId` / `swiftPosLocationName`). No global unique
  on `swiftPosClockId` (deferred until a cleanup exists); no migration or
  backfill.
- **LIVE_STAFF.** `loadSwiftPosLiveStaffClocks` applies the same scope so
  SwiftPOS clocks are filtered to the venue's locations even with no dashboard
  location chip selected (chip filtering stays layered on top). The widget
  timeclock state adds `outOfLocationCount` / `unmappedLocationCount` and shows
  a note when non-zero (local HOSPO clocks stay venue-wide). Shared staff keep
  one `Staff.swiftPosId`; `hospoRateForSwiftPos` now filters role candidates to
  Positions belonging to the current venue so a same-named role at two venues
  resolves the venue's own rate (never the base-rate fallback from an ambiguous
  match). SwiftPOS clerk **sales** in LIVE_STAFF stay POS-location scoped (not
  master-group attributed; #552's attributed-location reads cover the dashboard
  sales widgets and `/admin/sales` only).
- **Payroll.** `generatePayPeriod` includes shared operational staff from a
  home venue that shares STAFF plus a live `StaffVenue` link to the venue, so
  APPROVED clocks they worked here produce a per-venue `PayrollEntry` at that
  venue's role rate. Work profile stays unfiltered for pay runs (#421).
- **Save-time conflict.** `PUT /api/admin/venues/[id]` returns **409** (`SWIFT
  POS LOCATION CONFLICT — LOCATION n ALREADY CLAIMED BY <venue>`) when saving
  `swiftPosLocationIds` in a live shared family (2+ venues) claims a location
  another family venue already owns; the response also carries `conflicts`.
  Single-venue saves are unchanged. Existing conflicts in stored configs are
  treated as ambiguous (no import) and shown on the Clocks tab.
- **Clocks UI.** Read-only `SKIPPED — OTHER LOCATIONS (n)` and `UNMAPPED
  LOCATION (n)` lists (location id/name, owning venue, capped clerk/time
  samples, no actions) beside the import/unmatched strips; config/conflict
  warnings with a Settings link; `ALREADY IMPORTED AT ANOTHER VENUE` in the
  import summary; the local Clocks table shows the stamped SwiftPOS location as
  a sub-label in ROLE when present. `normalisePosPayload` defaults all new
  fields for old/cached payloads.
- **Vendor requirement.** None — §5.7 already returns `location` and
  `locationName` on live, committed and finished rows. Nothing is written to
  SwiftPOS.

### Dashboard sales by location (#315)

`GET /api/admin/swiftpos/sales/summary` is the read-only feed for the dashboard
**SALES TODAY — BY LOCATION** widget. It reads
`GET /api/analytics/sales?groupBy=location&from=<today>&to=<today>` where
`<today>` is the venue-local **trading day** from `Venue.swiftPosTradingDayStart`
(default 06:00; date-only vendor bounds, same caveat as §6). The consumer venue's
configured locations (`swiftPosLocationIds`) scope location rows/totals when
they exclude a cached lookup location; the consumer venue's master-group map is
serialised to SwiftDOSnet's optional `attribute=<masterGroupId>:<locationId>,...`
scalar (#552 / SwiftDOSnet #92) so every counted line is attributed to its
master group's owning location (unmapped / no-group falls back to the receipt
POS location). Responses add `locationScope: { source, locations }` and additive
`masterGroupAttribution: { configured, applied, reason, ignoredMasterGroupKeys? }`;
the vendor's `attribution: "mastergroup"` echo is required before `applied` is
true — an old build that ignores the parameter fails soft to POS-location
numbers with a visible not-applied note. Cache keys include the serialised
attribution map so saving a mapping never serves stale totals. Guards run in order:
session → `ops.inventory.view` → ADMIN ALL VENUES with no explicit `venueId`
gets 200 `state: 'ALL_VENUES'` (one row per accessible venue reusing the
single-venue logic/caches, venue-scoped grants, combined totals excluding
`SHARED FROM` receivers, isolated per-venue failures, location filter per
venue); otherwise strict `requireScopedVenueId` (MANAGER locked to the active
venue; legacy `SELECT_VENUE` never the home venue) → grant at the resolved venue → venue/trading day → identity check
BEFORE the shared ~60 s route cache (venue + date + non-secret connection
fingerprint, success-only, single-flight, `?refresh=1` bypass, original
`fetchedAt` plus `cached`). Expected states are 200 `{ state }`: `OK`,
`NOT_CONFIGURED` (no URL), `SELECT_VENUE`, `AUTH_FAILED` (identity blocked or
vendor 401/403), `ERROR` (contract drift); a vendor 5xx/network failure is 502.
Rows are normalised from `{ key, label, gross, net, gst, receipts, qty, avg }`;
the vendor `totals` always win and a truncated 1,000-row location page is never
summed into a "complete" total (missing vendor totals on a truncated page sets
`partial: true`). A response whose `groupBy` is not `location` is refused, never
rendered as locations. `locationOptions` come from the cached health/lookups
snapshot. No token or base URL leaves the server and nothing is written to
SwiftPOS.

`Venue.swiftPosSalesRefreshMinutes` (default **5**, whole minutes 1–60, validated
on `PUT /api/admin/venues/[id]` as **SALES REFRESH (MIN)**, clamped on read) sets
the widget's poll cadence. The dashboard's #374 coordinator keeps its shared
60 s tick for local sources and fetches this route only when the venue cadence
is due, pauses when hidden, and manual **REFRESH** sends `?refresh=1`. The
slower source stamps the card's own `LAST UPDATED` and does not hold the
dashboard header clock back. The location selection is the shared dashboard
filter (#443 — see below), persisted per user in
`Staff.dashboardLayout.settings.swiftposLocations.locations` with a legacy
`swiftposSales.locations` fallback; the widget's rows and totals are
server-filtered via repeated `location=` params and limited to the venue's
configured locations.

### Dashboard PENDING SALES — today's items on open tables + excluded table numbers (#558/#628)

The dashboard **SALES TODAY — BY LOCATION** widget shows a separate **PENDING
SALES** block below the finalised gross/net/receipts/average figures: **today's
items** already put through on tables that are still open (not yet finalised).
It is informational only and is **never added** to the finalised
gross/net/receipts/avg or budget/pace figures; open tables may still receive
discounts.

- **Source + value (day-scoped, #628).** `GET /api/table-tracking/kitchen-dockets`
  with no `from`/`to` ("all open" sales; it is in the HHH read-token contract,
  and no paired SwiftDOSnet change is needed). For every currently open docket,
  the pending value is the sum of line `value` (mapped from kitchen-dockets
  `value`/`Value` — the same field paid receipts populate from `salesInc`,
  treated as GST-inclusive line total) whose `addedAt` wall-clock stamp is valid
  and **on or after the venue's current trading-day boundary**. Carry-over tabs
  opened days/weeks ago contribute only the items added today (their `opened`
  wall-clock is still shown). The trading day comes from
  `tradingDayKey(now, timezone, tradingDayStart)` / `resolveSwiftPosTradingDayStart`
  (`Venue.swiftPosTradingDayStart` shared config, default **06:00**; the
  consumer venue's timezone) and the boundary is the unzoned wall-clock stamp
  `<date> <start>:00`; these unzoned stamps are compared numerically without
  `new Date()`. The figure resets to `$0` / 0 tables at the boundary; only open
  tables with at least one in-window line appear. Unparseable/missing
  `addedAt` stamps are skipped. Header `saleTotal` is no longer used for pending.
  `lib/swiftpos-dockets.ts` additionally retains negative-quantity reversal
  lines on `KitchenDocket.reversalLines` (additive — `lines`, the kitchen
  dockets UI and KVS are unchanged) and their magnitude is netted on the day
  they occurred. Split tickets at the same table + POS location are grouped
  into one row (today's lines summed, with a ticket count). Kitchen-dockets
  filters cleared/system/negative lines and omits open sales with no
  kitchen-visible lines (a known small gap; the optional SwiftDOSnet#96
  open-sales summary endpoint would close it later). Priced modifier rows
  (instructions with a value) count; zero-value instruction rows add $0.
  Tab-level discounts/rounding are not line-attributed, so pending can differ
  from finalised sales once tabs close (expected variance).
- **Attribution/scope/fail-soft.** Pending sales are **POS-location scoped
  only**: the same `locationScope` as #552 (`?location=` explicit filter, else
  configured `swiftPosLocationIds` auto-scope) filters the open tables by their
  POS `locationNumber`; no master-group `attribute` is sent and pending figures
  are never master-group attributed (the widget caption says `POS-LOCATION ONLY
  — NOT MASTER-GROUP ATTRIBUTED`). Tables with today's items and no POS
  `locationNumber` (older Touch catalogs) stay visible when no location scope
  is active; when a location scope is active they are left out of the scoped
  total and counted in a visible note rather than silently dropped. The raw
  open-docket payload is cached ~60 s in `swiftPosSalesCache` keyed by the
  resolved venue + non-secret connection fingerprint (`?refresh=1` bypasses);
  the trading-day window (with the request clock), location scope and exclusion
  list are applied **after** the vendor cache so the 06:00 reset and saving a
  trading-day start/location/exclusion take effect on the next request with no
  cache-key churn or vendor refetch. Only this block soft-fails on table-tracking
  404/500/timeout — the finalised widget totals/status never flip. The existing
  best-effort `/api/health` probe + `docketFreshness` (cached ~10 s, UNKNOWN when
  unavailable) drive a clear stale/warning state (`PENDING SALES MAY BE STALE —
  …`) when the mirrored snapshot may be stale.
- **API response shape.** Additive `pendingSales` on each OK venue summary view
  — plain, `?pace=1` and each OK `ALL VENUES` row:
  `{ available, error?, tradingDay?: { date, start }, total, tableCount,
  excludedTotal, excludedTableCount, excludedTableNumbers, noLocationCount,
  tables: [{ transactionId, tableKey, tableNumber, tableName, label,
  locationNumber, locationName, opened, covers, clerk, todayValue, excluded,
  ticketCount }], fetchedAt, freshness }`. The headline `total` / `tableCount`
  exclude configured excluded tables; excluded tables stay in `tables` with
  `excluded: true` and are subtotalled in `excludedTotal` /
  `excludedTableCount`. The client normaliser falls back to the legacy table
  `saleTotal` when `todayValue` is absent; legacy payloads without `pendingSales`
  render unchanged. The widget renders `TODAY'S ITEMS SINCE <start> · TRADING
  DAY <date>` when `tradingDay` is present, `N TABLES WITH TODAY'S ITEMS`, and
  `NO OPEN TABLES WITH TODAY'S ITEMS.` when empty. `SALES VS BUDGET`
  (`SalesPaceWidget`) stays finalised/budget-only. Under ADMIN ALL VENUES the
  widget shows a combined PENDING SALES block computed from OK, non-shared
  venues (same double-count rule as the existing totals) plus a block in each
  OK venue card; `combineAllVenuesPendingSales` passes `tradingDay` and each
  table's `todayValue` through.
- **Exclusion settings.** Additive consumer-scoped
  `Venue.swiftPosExcludedTableNumbers String[] @default([])` (deploy: additive
  `prisma db push` only, no backfill) is a venue-wide list of whole positive
  SwiftPOS table numbers matched against the feed's `tableNumber` (staff tabs
  are left open; excluded tables' names are visible in the breakdown). Edited
  in **Settings → SWIFT POS → SALES → PENDING SALES — EXCLUDED TABLE NUMBERS**
  near VENUE LOCATIONS / MASTER GROUP ATTRIBUTION (chips + ADD + **SAVE
  EXCLUDED TABLE NUMBERS**, disabled under ALL VENUES). `PUT
  /api/admin/venues/[id]` accepts `swiftPosExcludedTableNumbers` — a strict 422
  on anything that is not a list of whole positive table numbers; values are
  trimmed/deduped/sorted and stay on the consuming venue (never written to a
  shared SwiftPOS source). Excluded tables appear in the expandable breakdown
  in a separate `EXCLUDED (N) — $Y` group with an `EXCLUDED` badge and
  subtotal, left out of the headline PENDING SALES figure. Default with no
  exclusions = every open table counts.
- **Pure/server modules.** `lib/swiftpos-pending-sales.ts` (exclusion
  validation/normalisation, day-scoped per-table aggregation, tolerant client
  normaliser + soft-fail helper) and `lib/swiftpos-pending-sales.server.ts`
  (cached vendor read + health freshness + post-cache trading-day window,
  scope/exclusions). `pendingSales` is normalised in
  `lib/swiftpos-sales-summary.ts` (`combineAllVenuesPendingSales` for ALL
  VENUES). Read-only: no SwiftPOS writes, no schema change, and no change to
  finalised sales/budget maths.
- **LIVE STAFF predicted labour % (#629).** The dashboard **LIVE STAFF** widget
  consumes the same today-only pending total inside its cached POS load (same
  resolved connection/fingerprint, trading-day boundary, location scope,
  excluded table numbers, request clock and `?refresh=1` bypass) and shows
  **LABOUR % — CONFIRMED** (finalised clerk sales, as before) beside a predicted
  **LABOUR % — INCL. UNCONFIRMED** = actual wage cost ÷ (confirmed gross + today's
  pending total). The predicted figure is emitted only when the pending snapshot
  is `available` **and** `freshness.level === 'LIVE'`; `STALE` / `UNKNOWN` /
  `SNAPSHOT` / unavailable leaves the confirmed-only % and shows no predicted
  metric. It is additive on the live-staff API (`totals.labourPercentIncludingUnconfirmed`,
  `totals.unconfirmedSalesGross`; compact rows and ALL VENUES totals only when
  every contributing venue has usable pending) behind the existing
  `wages + clocks + pos` strip gate. Pending sales are never fed into SPLH or
  per-clerk rows (they are POS-location wide, not per clerk).

### Dashboard sales vs budget pace + budget achievement (#370, #442)

The same route with `?pace=1` feeds the dashboard **SALES VS BUDGET** widget
(`SALES_PACE`, half-width). It keeps the #315 guard order and adds a second
vendor read — `GET /api/analytics/sales?groupBy=hour&from=<today>&to=<today>` —
cached separately in the same ~60 s #374 cache (key = venue + date +
`groupBy=hour` + non-secret connection fingerprint, success-only, single-flight,
`?refresh=1` bypasses both reads; a plain summary request makes no hourly call).
The hourly read and the month-to-date `groupBy=day` read auto-scope to the
venue's effective locations (#552): an explicit `location=` filter wins;
otherwise a non-empty `swiftPosLocationIds` list that excludes at least one
cached lookup location fans out one vendor call per configured location
(bounded concurrency 4, cached per location, merged with partial/truncated
propagation). The same master-group attribution map is sent on every read and
`location=` filters mean attributed location, so today, hourly and
month-to-date all reconcile. Budget stays venue-wide. The widget shows an
`SALES ATTRIBUTED BY MASTER GROUP — BUDGET STAYS VENUE-WIDE` caption when
attribution is applied, or a visible not-applied warning (old build / name-only
keys) while still reporting POS-location numbers.
A plain-half failure is honest: one read failing (or an hourly `groupBy` that is
not `hour`) returns 200 `OK` with `partial: true` — hourly failure keeps
location rows/totals with `hourOk: false` and an empty hourly array; location
failure fills totals from the hourly vendor totals with `locationPartial: true`
and empty rows. Only both failing returns the #315 `AUTH_FAILED` / `ERROR` /
502 states. The payload adds `pace: { hourly, hourTruncated, hourPartial,
hourOk, locationPartial, currentHour, nowClock, elapsedFraction,
tradingDayStart, openHours, budgetAccess, budget, monthToDate }`.

Today's budgeted `REVENUE` comes from local `BudgetDay` +
`BudgetDayAllocation` rows, **scoped to the resolved venue**
(`period: { venueId, deletedAt: null }`) and live `REVENUE` categories, and is
gated separately by `canAccessAtVenue(session, venueId,
'performance.budget.view')`; without that grant `budgetAccess: false`,
`budget: null` and `monthToDate: null` (sales still shown), a missing day is
`budget: null`, and a budget read error degrades to null without failing the
route. Pace is a stated approximation: expected-to-date = budget × elapsed
fraction. With active Services configured (#495) the fraction follows the union
of the day's opening windows (`ServiceSlot` weekly rules + `ServiceException`
closures/overrides via `serviceWindowsForDate`): 0 before the first open,
frozen in gaps between services, 1 after the last close. A venue with no
active service carrying a slot or exception (or a services-read failure) falls
back to the linear 24-hour trading day from `Venue.swiftPosTradingDayStart`,
and a configured day with zero windows is CLOSED. The additive
`pace.openHours: { mode: 'SERVICES' | 'CLOSED' | 'FALLBACK', configured,
closed, windows, totalMinutes, elapsedOpenMinutes, firstOpen, lastClose,
caption }` block carries the mode; in SERVICES mode `elapsedFraction` comes
from the open windows, `tradingDayStart` is the first open and
`tradingDay.label` reads `TRADING DAY <date> · SERVICES 11:30–14:30, 17:00–21:00`
(appending `· DAY BOUNDARY 06:00` when the first open differs from the venue's
day-key boundary). CLOSED returns `elapsedFraction: 0` and the widget shows
`CLOSED — NO SERVICE HOURS TODAY — NO PACE` with no pace badge while today's
and month-to-date budget achievement still render; FALLBACK keeps the legacy
behaviour plus a note linking to `/admin/ops?tab=menu&sub=services`.
`Venue.swiftPosTradingDayStart` still drives the trading-day date key, sales
pull and runs — Services only pace the widget; editing Services takes effect on
the next request even while the vendor reads are cached (framing is computed
outside the cache). Variance $/% compare GST-inclusive gross sales against
expected-to-date with a ±5% ON TRACK band. The widget's pace percentage is
labelled **`BUDGET
ACHIEVED`** (#442), and alongside the pace block it shows **TODAY — BUDGET
ACHIEVEMENT** (today's full budget, actual sales, signed variance, % achieved)
and **MONTH TO DATE** (`1 DEC – 15 DEC` through today's trading day: budget to
date = live `REVENUE` allocations from the 1st through today's trading-day key,
closed days $0; actual sales from one extra read-only `groupBy=day` vendor call
`from=<monthStart>&to=<tradingDay>`, cached separately in the same #374 cache
with the range + venue + date + fingerprint, success-only, single-flight,
`?refresh=1` bypasses all three). The month-to-date range follows the venue-local
**trading-day** date key, so pre-06:00 on the 1st stays in the prior month;
the day read is issued only when the viewer has `performance.budget.view` and
a month budget exists, and its failure or `groupBy` drift only nulls
`monthToDate.actualGross` (`salesOk: false`, local "month-to-date sales
unavailable" note) without changing top-level `complete`/`partial` or flipping
the widget to PARTIAL. A zero-budget month shows variance = actual and `—`;
a missing month budget shows `NO MONTH BUDGET SET`.
The widget plots `groupBy=hour` rows as 24 bars showing **elapsed hours only**:
buckets after the current venue-local hour render zero-height and the current
hour is highlighted (#496). The vendor buckets by the line's sold time while
its range filter is receipt time, and date-only bounds cover the whole end day,
so the response can carry a bucket after the venue clock (e.g. open tabs sold
earlier and receipted today). A non-zero future-hour bucket is never charted
and shows an amber note naming the hidden hours + amount (list capped,
`+N MORE`) and stating the money remains in today's gross — never silently
dropped; `currentHour: null` falls back to drawing all 24 bars. In SERVICES
mode the chart shades each opening window as a band and its axis labels show
the first open / last close times. The hourly vendor query stays date-only
(#495 kept date-only bounds — an elapsed-window read remains unverified against
SwiftDOSnet). The widget shows COMPLETE/PARTIAL/TRUNCATED + LAST UPDATED, and
runs on
the venue's `swiftPosSalesRefreshMinutes` cadence through the #374 coordinator
(paused when hidden; manual REFRESH sends `?pace=1&refresh=1`; last good data
kept on failure). Hidden in the grid and CUSTOMIZE without
`ops.inventory.view`; under ADMIN ALL VENUES shows per-venue rows (today
sales, budget, pace, budget achieved, month to date) plus a combined total
strip, no hourly chart (select a venue), `SHARED FROM` receivers excluded and
NO ACCESS / UNAVAILABLE rows. Read-only: no
schema change, no SwiftPOS writes. Same-weekday-last-week hourly comparison is
deferred (it would add another vendor call).

### Dashboard covers vs bookings (#371)

`GET /api/admin/dashboard/covers` is the read-only feed for the dashboard
**COVERS VS BOOKINGS** widget (`COVERS`, half-width). It reuses the #310
`runSwiftPosCoversReport` helper/parser and the **same** `swiftPosCoversCache`
(~60 s, success-only, single-flight, `swiftpos:covers` key scope + venue +
today's `{ from, to, groupBy: 'day' }` query + non-secret connection
fingerprint, `?refresh=1` bypass) — no second covers contract and no second
cache. Guards: session → `ops.inventory.view` → ADMIN ALL VENUES with no
explicit `venueId` returns 200 `state: 'ALL_VENUES'` (one row per accessible
venue reusing the single-venue logic/caches, venue-scoped grants, combined
totals excluding `SHARED FROM` receivers, isolated per-venue failures,
location filter per venue); otherwise strict `requireScopedVenueId` (MANAGER
locked to the active venue; legacy `SELECT_VENUE` never the home venue) →
`canAccessAtVenue` at the resolved venue → venue/trading day → identity check
BEFORE the cache.

- **Trading day:** "today" is the venue-local trading day from
  `Venue.swiftPosTradingDayStart` (default 06:00) via
  `lib/swiftpos-trading-day`; the vendor query is `from=to=<trading-day>` and
  local bookings/events match that same date key. (The vendor's day buckets use
  its 05:00 window — the one-hour boundary difference is acknowledged and
  stated on the card.) `Venue.swiftPosSalesRefreshMinutes` sets the widget poll
  cadence through the #374 coordinator (paused when hidden; manual REFRESH
  sends `?refresh=1`).
- **Booked pax:** live `Booking.partySize` for the venue + trading-day date,
  excluding `CANCELLED` / `NO_SHOW` and `source = EVENT` (a BEO pushed into
  bookings duplicates `Event.guestCount`), plus `Event.guestCount` for
  `CONFIRMED` / `IN_PROGRESS` / `COMPLETED` only. Soft-deleted rows excluded.
  If the local read fails the route still returns the POS half as
  `partial: true` with `bookedPax: null` / `walkIns: null`.
- **Math (`lib/covers-vs-bookings.ts`):** walk-ins = POS covers − booked pax
  (signed, never clamped; negative flagged in the UI); spend per cover =
  gross ÷ covers (`null`/`—` at zero covers); covers are a receipt-header fact
  so counter/takeaway receipts carry none — a receipts > 0 / covers = 0 day is
  flagged counter/takeaway-only and never invents heads; truncated reports keep
  their flag and are not complete. `COMPLETE` / `PARTIAL` / `TRUNCATED` +
  `LAST UPDATED` use the shared #373 completeness primitive.
- **States:** expected 200 `{ state }`: `OK`, `NOT_CONFIGURED` (no URL),
  `SELECT_VENUE`, `AUTH_FAILED` (identity blocked or vendor 401/403), `ERROR`;
  vendor 400/404/5xx/network failures are **502** `{ state: 'ERROR' }` — never
  an empty OK report. Token/base URL never leave the server; read-only, no
  schema change and no SwiftPOS writes. The widget is hidden when SwiftPOS is
  not connected and without `ops.inventory.view`; failures retain the last good
  payload with a refresh warning.

### Shared dashboard SwiftPOS location filter (#443)

The dashboard renders one **SWIFT POS LOCATIONS** filter bar (`ALL` + the
venue's configured locations) above the widget grid. The selection applies to
every SwiftPOS-backed widget — `SWIFT POS_SALES`, `SALES_PACE`, `COVERS`,
`LIVE_STAFF`, `LIVE_DOCKETS` and `DATA_HEALTH` — and is persisted per user in
`Staff.dashboardLayout.settings.swiftposLocations.locations` (legacy
`swiftposSales.locations` is read as a fallback; a settings-only layout save is
preserved). Changing the selection updates the source URLs and forces a
refresh.

- **Venue configured locations.** Additive `Venue.swiftPosLocationIds
  String[] @default([])` (deploy: additive `prisma db push` only, no backfill)
  is edited in **Settings → SWIFT POS → SALES → VENUE LOCATIONS** as chips from
  the cached `/api/lookups`, with **SAVE VENUE LOCATIONS**. Empty = every
  lookup location (legacy). `PUT /api/admin/venues/[id]` validates whole
  location numbers 1–32767 (422 on anything else; deduped/sorted).
  `GET /api/admin/dashboard/widgets` returns `swiftPosLocationOptions` limited
  to that list; `sales/summary` `locationOptions`, rows and totals are limited
  the same way. With a non-empty configured list and no `location=` selection,
  out-of-config vendor rows are dropped and totals are recomputed from the kept
  rows (a truncated vendor page marks the subset partial); non-location reads
  (`day`/`hour`/`week`/`month`/`dow`/`category`/`product`/`terminal`/`clerk`/
  `membertype`/`media`/`printgroup`) auto-scope by fanning out one vendor call
  per configured location and merging when the configured list excludes at least
  one cached lookup location; an empty config leaves all vendor rows/totals
  unchanged. The configured list scopes the returned summary rows/totals even
  for an explicit `location=` selection (an out-of-config location yields no
  row) while non-location reads keep the explicit `location=` selection;
  `location=` params are still validated 1–32767 on every route. Shared SwiftPOS
  venues keep their own configured locations and master-group map
  (consumer-scoped).
- **Query contract + fan-out.** Repeated `location=` params (`Location_Number`
  1–32767, deduped/sorted, max 16) are accepted on
  `GET /api/admin/swiftpos/sales/summary` (location, hour and month-to-date
  `groupBy=day` reads), `GET /api/admin/dashboard/covers`,
  `GET /api/admin/dashboard/live-staff` and `GET /api/admin/swiftpos/dockets`.
  Blank, non-numeric, out-of-range or over-cap values are a strict **422**
  (never silently dropped). Because SwiftDOSnet takes one location per call, a
  multi-location selection fans out one vendor call per location, strictly
  bounded to **4 concurrent** calls (`mapWithConcurrency` with
  `SWIFTPOS_REPORT_CONCURRENCY` in the summary, covers and live-staff
  fan-outs), caches per location/selection, merges rows/totals (averages and
  ratios recomputed, null at zero denominators) and propagates
  `partial`/`truncated` — one failed location call never becomes a complete
  total. Responses add `appliedLocations`.
- **Scope per widget.** `SALES TODAY — BY LOCATION` and `SALES VS BUDGET` scope
  sales while the budget stays venue-wide (`SALES: <locations> · BUDGET:
  VENUE-WIDE (NO PER-LOCATION BUDGET)`); `COVERS VS BOOKINGS` scopes POS covers
  while local booked pax stays venue-wide (`POS COVERS: <locations> · BOOKED
  PAX: VENUE-WIDE`); `LIVE STAFF` scopes SwiftPOS clocks, clerk sales, SPLH,
  unlinked clerks and the pending sales used for the predicted labour %
  (ignored clerks from #444 and the venue location ↔ clerk group mapping apply;
  a SwiftPOS clock with no location tag stays visible with a note and is never
  dropped) while local HOSPO clocks, roster and cost stay venue-wide (the
  SPLH/labour % caption states the mix); `LIVE DOCKETS` filters
  paid/straight dockets by `Receipt.LocationNumber` while open-table dockets
  stay unfiltered with an `OPEN DOCKETS SHOW ALL LOCATIONS` note (open-table
  dockets now carry a vendor location, shown on cards, #630); `DATA HEALTH` is
  connection/warehouse-wide with a `CONNECTION HEALTH — VENUE-WIDE` caption
  when a filter is active. With no location selected and no configured location
  list the rendering is unchanged; with a configured list the `SALES TODAY — BY
  LOCATION` rows/totals stay limited to those locations (see above), and
  non-location dashboard sales reads (hourly pace + month-to-date day) fan out
  per configured location so they no longer count other locations on the
  connection. Sales reads also apply the venue master-group attribution map
  (#552) — budget stays venue-wide.

### Master group attribution — storage, editor and sales wiring (#482, #552)

SwiftPOS master groups (`MasterProductGroupTable.MasterGroup` /
`MasterGroupDescription`) are the real ownership boundary, not the POS
`Location_Number`. #482 shipped the mapping editor + storage; #552 wires it to
every sales read (dashboard `SALES TODAY — BY LOCATION`, `SALES VS BUDGET`
hourly + month-to-date, and every `/admin/sales` report breakdown). Covers,
clocks, dockets, scheduled sales pulls/runs and meeting metrics stay
POS-location/venue-wide; budget stays venue-wide.

- **Vendor contract (paired SwiftDOSnet #92, contract §5.2):** `attribute` is
  optional, but only on `GET /api/analytics/sales`, and takes a scalar
  `attribute=<masterGroupId>:<locationNumber>[,<...>]` map. When supplied,
  SwiftDOSnet attributes every counted line to the mapped location of its master
  group and falls back to the receipt POS `Location_Number` for unmapped groups,
  no-group / missing-product lines; the `location` filter and `location`
  dimension key/label use the attributed location (so `day`/`hour`/`week`/
  `month`/`dow` + `location=` are attributed too), mixed-master-group receipts
  count in each attributed bucket (bucket receipts can sum above venue-distinct
  totals; gross/net/gst/qty count each line once), the response envelope echoes
  nullable `"attribution": "mastergroup"` (omitted when no map was sent or on an
  old build that ignored the param), and `adjustments` is omitted while
  attribution is active. Malformed/duplicate maps return a readable 400. Default
  responses are unchanged.
- **HHH serialisation + metadata:** the consumer venue's map is normalised and
  serialised to numeric `masterGroup:location` pairs only (location ascending,
  then master group ascending, deduped). Name-only fallback keys cannot match
  the vendor's numeric `MasterGroup` — they are ignored (their lines fall back to
  the receipt POS location) and reported in `ignoredMasterGroupKeys` with a
  reason note; a map with only name-only keys sends no `attribute` param. Each
  sales route adds `masterGroupAttribution: { configured, applied, reason,
  ignoredMasterGroupKeys? }`. `applied` is true only when every successful
  vendor read echoed `attribution: "mastergroup"`; if an old build omits the
  echo, the route fails soft to POS-location numbers with `applied: false` and a
  visible reason, never pretending attribution applied. When attribution is
  applied the widgets/report show a caption (`SALES ATTRIBUTED BY MASTER GROUP
  — BUDGET STAYS VENUE-WIDE` on the pace widget, `SALES ATTRIBUTED BY MASTER
  GROUP` on the sales widget/report) and the report skips header-adjustments
  reconciliation because a receipt-header residual cannot be split by master
  group. The serialised map is part of both route cache keys (`sales-summary`,
  `sales-report`) so saving a mapping never serves stale totals.
- **Schema:** additive `Venue.swiftPosMasterGroupLocationMap Json?` —
  `{ "<locationId>": ["<masterGroupKey>", ...] }`; null / empty = today's
  behaviour. Consumer-scoped like `swiftPosLocationIds` (stays on the consuming
  venue even when SwiftPOS is shared; never written to the shared source).
  Deploy: `prisma db push` only, no backfill.
- **Key identity:** numeric `MasterGroup` id as text when present, else the
  uppercased master-group name (mirrors `clerkGroupKey`); one master group may
  belong to at most one location. Products with no master group (`(unassigned)`)
  cannot be mapped and fall back to the receipt's POS location.
- **Write:** `PUT /api/admin/venues/[id]` accepts
  `swiftPosMasterGroupLocationMap` — strict 422 on a bad shape, invalid location
  id (1–32767), blank key or a group mapped to more than one location; values
  are deduped/sorted; `null` / `{}` clears.
- **Options:** `GET /api/admin/swiftpos/master-groups` (session +
  `ops.inventory.view`, venue-scoped, identity guard) returns distinct
  `{ key, name }` master groups from the cached paged `/api/products` read
  (~5 min per venue + connection fingerprint, `?refresh=1` bypass). Fails soft
  with `state: NOT_CONFIGURED | AUTH_FAILED | ERROR` and an error message —
  never a fake OK list. If the list is unavailable saved keys still render (as
  `UNKNOWN MASTER GROUP`).
- **Editor:** Settings → SWIFT POS → SALES → **MASTER GROUP ATTRIBUTION**
  beneath VENUE LOCATIONS — one row per configured location (fallback: numeric
  lookup locations) plus saved rows for locations removed from the config
  (`LOCATION n`, NOT SELECTED); add/remove chips and **SAVE MASTER GROUP
  ATTRIBUTION**. Copy states it applies to the dashboard sales widgets and the
  `/admin/sales` report, needs the matching SwiftDOSnet build (an older build
  fails soft to POS-location numbers with a visible not-applied note), only
  numeric master-group ids are sent (name-only keys are ignored), saving the
  mapping refreshes totals on the next read, covers/clocks/dockets/sales
  pull/runs stay POS-location while budget stays venue-wide, unmapped groups
  fall back to the receipt POS location, and the map stays local to the venue
  even when SwiftPOS is shared.
- **Pure brain:** `lib/swiftpos-master-groups.ts` — map normalise/validate,
  key/label/option helpers, editor row builder, reverse lookup, the
  `attribute` serializer + `masterGroupAttribution` metadata/caption/warning
  helpers (numeric keys only; name-only ignored; old-build fail-soft) and the
  retained cross-tab attribution planner (`planMasterGroupAttribution`: mapped
  groups move to the owning location, unmapped/no-group rows fall back to the
  POS location, a mixed-group receipt is counted in each bucket (matches
  grouped SQL), and partial/truncated/complete flags propagate). Renamed groups
  keep their id key; removed keys stay saved and render `UNKNOWN MASTER GROUP`.

### Member mapping lookups — SwiftPOS types + statuses (#550)

Settings → SWIFT POS → **MEMBERS** (`SwiftPosMembersPanel`) no longer asks staff
to type four blind number codes: **ACTIVE TYPE** / **REMOVED TYPE** become
dropdowns populated from SwiftPOS membership types (value + description, group
description in parentheses when present, sorted numerically), with a small
search/filter input so the full `MemberTypeTable` list (999 rows in the live
snapshot) stays usable. The currently selected option is always kept while
filtering, and a saved code missing from the live list is appended as
`<code> - SAVED (NOT IN SWIFTPOS LIST)`.

- **Lookup route:** new read-only
  `GET /api/admin/swiftpos/members/lookups?venueId=&refresh=1` (guard
  `customers.customers.view`, strict venue scope + `canAccessAtVenue`, shared
  SwiftPOS source via `resolveSwiftPosVenue`, identity check before the cache,
  ~5 min fingerprint-keyed cache in `swiftPosMemberLookupsCache`, `?refresh=1`
  bypass). Body: `{ state, venueId, venueName, types, statuses, cached,
  error?, authFailed?, vendorCode?, build? }` with `state` ∈ `OK |
  NOT_CONNECTED | AUTH_FAILED | NOT_AVAILABLE | UNAVAILABLE | ERROR`. Vendor
  `GET /api/members/types` 404 (older SwiftDOSnet build) → `NOT_AVAILABLE` with
  the running build; 401/403 → `AUTH_FAILED`; identity `MISMATCH` /
  `AUTH_REQUIRED` fails closed; a broken shared link returns 409 `ERROR`;
  unreachable/invalid responses → `UNAVAILABLE`. Tokens and raw vendor bodies
  are never echoed. Existing `GET/PUT /api/admin/swiftpos/members` are
  unchanged.
- **Pure brain:** `lib/swiftpos-member-lookups.ts` — tolerant parser
  (camel/Pascal, nested wrapper, drop malformed/empty codes, dedupe, numeric
  sort, bounded labels), `memberTypeOptions` / `memberStatusOptions` option
  builders (description fallback `TYPE <code>` / `STATUS <code>`,
  saved-not-in-list append), `filterMemberTypeOptions` and
  `memberLookupFallbackNotice`. `fetchMemberTypes` in `lib/swiftpos.server.ts`
  follows the shared connection/auth/timeout GET stack.
- **Statuses:** `MemberStatusTable` is empty on today's venues, so **ACTIVE
  STATUS** / **REMOVED STATUS** stay number inputs with the note `NO MEMBER
  STATUS LABELS IN SWIFTPOS — ENTER THE CODE`; no labels are guessed. If
  SwiftDOSnet returns status rows later the panel renders labelled selects
  automatically.
- **Degraded states:** when the lookup is not connected, auth fails, the vendor
  endpoint is missing (`NOT_AVAILABLE` — check the SwiftDOSnet build) or
  unreachable, all four fields stay number inputs with one clear notice and
  saving keeps working. Lookups load independently of the group list, so a
  lookup failure never hides the databases or blocks saving.
- **GROUP CODE scope (#599):** each database card includes a numeric **GROUP
  CODE** field (`blank = all groups`; `0` is a valid SwiftPOS `Membership_Group`
  code and is never treated as falsy) saved as `swiftPosGroupCode` on
  `PUT /api/admin/swiftpos/members` and surfaced as `mapping.groupCode` on
  customer-group / swiftpos-members responses. Additive nullable
  `CustomerGroup.swiftPosGroupCode` (`prisma db push` only, no backfill); existing
  rows read NULL = unscoped. Blank/null clears the scope; an invalid non-blank
  code normalises tolerantly to null (unscoped), matching the other mapping
  codes. A Customers -> Customer Databases save omits the SwiftPOS fields and
  keeps the existing mapping + group code; `normaliseSwiftPosMapping` takes an
  optional existing-mapping fallback and `customer-groups/[id]` PUT passes it.
  When a scope is set, gift-card membership requires a mapped `Membership_Type`
  AND that exact `Membership_Group` (null/unknown group fails closed): report
  counters, `posGiftCardsNotInHhh` (hence MISSING CARDS and RECONCILE
  previews), card-number auto-matching (manual links included), the POS member
  picker and manual LINK validation (422 when out of scope). In-scope members
  with the wrong type/status still resolve and flag category/status mismatch.
  Setup after deploy: Settings -> SWIFT POS -> MEMBERS, set the GIFT CARDS
  database GROUP CODE = 0 (group 1 is the RAYC member database, 20240001-20240100).
- **Schema/export:** the #550 lookups added no schema change and the SwiftPOS
  CSV export format is unchanged; #599 added the nullable `swiftPosGroupCode`
  column above. Saved mappings are never auto-corrected or rewritten.

### Gift-card mapping editor + lookups — Settings → SWIFT POS → GIFT CARDS (#568 Phase 2)

Settings → SWIFT POS → **GIFT CARDS** (`SwiftPosGiftCardsPanel`) stores a
per-venue, consumer-scoped mapping on the additive `Venue.swiftPosGiftCardConfig`
JSON column (never copied to a shared SwiftPOS source). It holds the enabled
flag, sync start date (`YYYY-MM-DD`), gift-card purchase product codes and
master-group keys, redemption finaliser/media ids, and media → funding-source
entries (`ON_SITE`, `WOOCOMMERCE`, `COMPLIMENTARY`, `INTERNAL_ACCOUNT`,
`OTHER` + readable label). Phase 3 POS activity sync reads this mapping (see
below); this editor only saves and validates the mapping, and nothing is
written to SwiftPOS.

- **Strict save:** `PUT /api/admin/venues/[id]` accepts `swiftPosGiftCardConfig`
  and validates it with `parseSwiftPosGiftCardConfigInput`
  (`lib/swiftpos-gift-cards.ts`): canonicalises/dedupes/sorts lists, rejects an
  unknown funding source (including the display-only `UNMAPPED`), a duplicate
  media id, a missing `OTHER` label, a malformed/ impossible date or a
  non-list with 422 and writes nothing. `null` or an empty mapping clears the
  column to NULL. Consumer-scoped writes always land on the consuming venue
  even when SwiftPOS is shared.
- **Lookups route:** new read-only
  `GET /api/admin/swiftpos/gift-cards/lookups?venueId=&refresh=1` (guard
  `performance.giftcards.view` at the resolved venue, shared SwiftPOS source
  via `resolveSwiftPosVenue`, identity check before the cache, ~5 min
  fingerprint-keyed cache in `swiftPosGiftCardLookupsCache`, `?refresh=1`
  bypass). Reads `/api/lookups` medias, `/api/products` (product master +
  master groups via `buildMasterGroupOptions`) and `/api/members/types` in
  parallel. Response: `{ state, venueId, venueName, medias, products,
  masterGroups, memberTypes, cached, error, mediasError?, productsError?,
  memberTypesError?, truncated? }` with `state` = `OK | PARTIAL |
  NOT_CONNECTED | AUTH_FAILED | NOT_AVAILABLE | UNAVAILABLE | ERROR`. A single
  failed source returns `PARTIAL` with the other lists intact and a per-source
  error (the editor keeps saved mappings editable); all sources failing maps
  to `AUTH_FAILED`/`NOT_AVAILABLE`/`UNAVAILABLE`; a broken shared source is
  409 `ERROR`; tokens and raw vendor bodies are never echoed.
- **Pure brain:** `lib/swiftpos-gift-cards.ts` — tolerant
  `normaliseSwiftPosGiftCardConfig`, strict `parseSwiftPosGiftCardConfigInput`,
  `serialiseSwiftPosGiftCardConfig`, `isSwiftPosGiftCardConfigEmpty`,
  `giftCardFundingSourceLabel` (never invents a source), tolerant
  `parseSwiftPosMediaLookups` + `buildGiftCardProductLookups` /
  `normaliseGiftCardProductLookups`, saved-not-in-live option mergers for
  media/products/master groups (saved entries render `SAVED (NOT IN SWIFTPOS
  LIST)` and stay removable) and `summariseSwiftPosGiftCardConfig` (counts,
  `UNMAPPED LIVE FINALISERS` list, saved-missing count).
- **Editor:** loads the venue config from `/api/admin/venues` and the lookups
  route; **ENABLED** + **SYNC START DATE**; per-finaliser **REDEMPTION**
  checkbox, funding-source select (`UNMAPPED` = no mapping saved) and readable
  label input; purchase master-group and product pickers (filter + selected
  first, saved codes kept visible); summary chips and an explicit unmapped-live
  warning; **IMPORT FINALISER NAMES** re-fetches with `refresh=1` and refreshes
  saved `mediaName`s from SwiftPOS; **SAVE MAPPING** PUTs the venue and shows a
  server 422 message inline. Under **ALL VENUES** the tab is read-only with a
  visible notice and no controls/requests. A saved mapping missing from the
  live list stays editable and removable on a partial/offline lookup.

### Gift-card activity sync — SwiftDOSnet `GET /api/gift-card-activity` (#568 Phase 3, #595, #603)

SwiftDOSnet#98 (PR #100, commit `7d5dc16`) serves the read-only
`GET /api/gift-card-activity` feed (contract §5.11). HHH syncs it into the
gift-card ledger via `lib/gift-card-pos-activity.ts` (pure classifier/planner)
and `lib/gift-card-pos-sync.server.ts` (server engine). **Nothing is ever
written to SwiftPOS or WooCommerce — every vendor call is a GET.**

- **Vendor call:** `fetchGiftCardActivity` (`lib/swiftpos.server.ts`) sends
  `GET /api/gift-card-activity` with Bearer auth, `limit=500`, unqualified
  venue-local `from`/`to` (`YYYY-MM-DDTHH:mm:ss`, contract §9), `cursor`
  (exclusive `Transaction_Number`) and only narrow receipt-level filters:
  purchases send `product=<exact InventoryCode casing>` (resolved from the
  cached `/api/products` lookup because Phase 2 config stores uppercase codes
  and the `postgres` source matches `product` case-sensitively), or a single
  numeric `masterGroup` when no product codes are mapped; redemptions send
  `media=<finaliser ids>`. Receipt filters are **AND**, so `product` and
  `masterGroup` are never combined: when both are mapped (or any code cannot be
  resolved against `/api/products`, or that lookup fails) the `product` filter
  is omitted safely and the local classifier still applies its OR rules.
  Empty lists are never sent (vendor 400). Status is checked before parsing:
  404 = build lacks #98, 403 = token scope, 401 = auth, 500 = store failure
  (check `/api/health`) — none are treated as an empty result. Response bodies
  are never logged; member names and raw tender card fields are stripped on
  parse.
- **Classifier/planner:** consumes the Settings → SWIFT POS → GIFT CARDS
  mapping. Purchase lines match `purchaseProductCodes` (case-insensitive) or
  `purchaseMasterGroups` (numeric id or name key), one event per
  `(transactionNumber, lineCounter)`, ignoring zero-quantity and zero-value
  lines. Modifiers/discounts/comments are not separately identified by the
  contract, so the classifier only accepts a matching purchase
  product/master-group line with a non-zero quantity and non-zero `salesInc`
  (discount/cleared/modifier rows are flagged in docs and never guessed).
  Redemption tenders match `redemptionMediaIds`, one event per
  `(transactionNumber, tender id)` — split tenders each get their own event
  (no double counting). Funding comes from the media mapping; unmapped
  redemption media are recorded with `fundingSource: UNMAPPED` and surfaced as
  unmapped finalisers. Negative lines/tenders become `REVERSAL` events. The
  card anchor is the receipt header `memberNumber` (manual
  `swiftPosMemberNumber` link first, else card number); raw tender
  `accountNumber`/`cardPrefix`/`externalId` are supporting evidence only and
  never stored, logged or used to guess a card.
- **Membership scope (#603):** events only apply when the receipt header
  `memberNumber` is a mapped POS gift-card member in the GIFT CARDS
  `CustomerGroup` scope (`swiftPosTypeActive`/`swiftPosTypeRemoved` **and**
  `swiftPosGroupCode` via `isGiftCardMember`; group `0` = gift-card database,
  group `1` = RAYC, Event Rooms type 5 etc. are out of scope). Out-of-scope
  events — legacy/member numbers absent from `/api/members`, other membership
  types or groups — are planned as `SKIPPED` / `NOT_GIFT_CARD_MEMBER` with
  `cardNumber: null`: no card create/update (purchase, redemption or reversal),
  no history, no per-event warning, and they are excluded from the
  unmapped-finaliser rows. In-scope gift-card members keep the apply rules
  above.
- **Apply rules (owner-approved 2026-12-22; POS balance reconciled once at the
  end of a card's new-event batch):** events are applied chronologically to
  the local card snapshot. A sole purchase on a missing or DRAFT card
  creates/activates `ISSUED` using the POS balance seed when known (Phase 4
  defaults: `swiftPosReconciledAt/Source POS_ACTIVITY/By`, no PDF,
  `POS_PURCHASE` history). A sole purchase on an existing activated card is
  confirmed/reconciled against authoritative SwiftPOS `Member_Points` (1 point
  = $1; `POS_CONFIRMED` / `POS_PURCHASE`, drift warning only if it differs).
  When a card has MULTIPLE new events in one run, the POS snapshot is not
  consulted mid-simulation: each purchase adds, each redemption deducts, DRAFT
  activates and a missing card is created locally in event order, and only the
  card's FINAL remaining balance is compared/reconciled once against the POS
  snapshot. Events that fully explain the POS delta emit no false
  drift/reconcile warning; a residual mismatch is patched into the last APPLIED
  event for that card with a `RECONCILED TO SWIFT POS BALANCE … (LOCAL WAS …)`
  warning + detail. A redemption deducts the finaliser amount with the existing
  status rules (partial keeps `ISSUED`/`SENT`, zero → `REDEEMED`, history
  `POS_REDEMPTION`); over-redemption and unknown cards are allowed to go
  negative to mirror SwiftPOS (event applied, warning surfaced — never
  skipped/flagged only). Negative lines/tenders auto-apply as `REVERSAL`
  events (purchase refund reduces amount; redemption refund restores balance;
  history `POS_REVERSAL`). WooCommerce-funded tenders link an existing
  `WooOrder` best-effort: the card's already-linked order first, else exactly
  one order matching total ±$0.005 within ±48 h; ambiguous/no match stays
  label-only. Newly created cards get the GIFT CARDS membership synced
  best-effort (like Phase 4). #581 reconciled cards receive POS activity;
  manual HHH redeem/reset/replace stay blocked. New history types:
  `POS_PURCHASE`, `POS_REDEMPTION`, `POS_CONFIRMED`, `POS_REVERSAL`.
- **Idempotency + concurrency:** `GiftCardPosEvent` ledger
  (`@@unique([venueId, externalKey])`; `externalKey` =
  `purchase:<txn>:<lineCounter>` or `redemption:<txn>:<tenderId>`; vendor ids
  stored as strings because `Transaction_Number` is 64-bit). Candidate
  externalKeys are resolved against the existing ledger BEFORE planning:
  already-recorded events (overlap replays included) are excluded from the
  simulation and counted as `duplicates` separately, so a replayed event can
  never corrupt the planned expected state of a later new event and a
  replay-only run is `COMPLETE` (not `PARTIAL`) with duplicates accounted.
  Each genuinely new event is applied in a transaction: insert ledger row
  first (P2002 = race duplicate, skip), then a conditional optimistic card
  update on `status`/`amount`/`redeemedAmount` + history append. A racing
  manual redemption or second instance loses the condition → ledger `CONFLICT`
  (`CARD_CHANGED_CONCURRENTLY`), card untouched. Fail-soft per event (one bad
  row never aborts the run).
- **Cursors + overlap:** initial backfill covers the last 90 days
  (`syncStartDate` can narrow it). Two streams (purchase / redemption) page
  forward from persisted cursors in `GiftCardPosSyncState` (limit 500, cap
  200 pages; on cap the cursor is persisted and the run is `PARTIAL` so the
  next run continues). The cursor only advances when a page succeeds and
  supplies `nextCursor`; a stuck cursor (`hasMore` with `nextCursor ===`
  current cursor, missing cursor or no rows) stops with a `STUCK_CURSOR` error
  instead of looping or reporting COMPLETE. After a success, a second pass
  re-fetches a 48 h overlap `from` window to catch backdated inserts; the
  existing-key pre-filter / unique ledger key dedupes replays. A mid-stream
  failure keeps that stream's last good cursor and marks `PARTIAL` (one
  stream) / `FAILED` (both). Member balances and the gift-card membership scope
  come from one cached `GET /api/members` read per run plus the GIFT CARDS
  `CustomerGroup` mapping. If that member read fails or 401s the sync fails
  closed (`MEMBERS_UNAVAILABLE` — nothing applied, no card/ledger writes and
  cursors not advanced) because membership scope cannot be verified; a build
  whose payload omits `pointsBalance` still applies in-scope events with a
  warning and skips balance/drift checks.
- **Lock + runs:** `GiftCardPosSyncState` also holds the per-venue claim
  (`runningSince`/`runningToken`/`runningTrigger`; conditional `updateMany`,
  30-minute stale reclaim, released in `finally`). `GiftCardPosSyncRun`
  records trigger (`MANUAL`/`CRON`), status
  (`RUNNING`/`COMPLETE`/`PARTIAL`/`FAILED`), counts (`fetchedRows`,
  `eventsTotal`, `applied`, `skipped`, `conflicts`, `unmapped`), pages/calls,
  window, cursors and a sanitised `summary` (unmapped finalisers, drift rows,
  warnings, duplicates, stream errors). Additive nullable
  `GiftCard.swiftPosPointsBalance` / `swiftPosBalanceSyncedAt` hold the last
  POS balance snapshot.
- **Preview / apply routes:** `GET /api/admin/gift-cards/pos-sync` (guard
  `performance.giftcards.view`, no-store, DB-only status) and
  `POST /api/admin/gift-cards/pos-sync` (`{ mode: 'PREVIEW' | 'APPLY' }`;
  preview `.view`, apply `performance.giftcards.redeem`; managers venue-locked;
  409 when busy / disabled / incomplete mapping / not connected; a SwiftDOSnet
  404 returns a friendly 404 naming the running build). PREVIEW performs the
  vendor GETs + pure plan and writes nothing (no ledger/card/state/run).
- **Schedule:** the internal cron checks every tick and self-gates once per
  venue-local day after the venue's `swiftPosSalesPullTime` (persisted state,
  restart-safe); external fallback `GET/POST /api/cron/swiftpos-gift-cards`
  (`Authorization: Bearer $CRON_SECRET`, `?force=1` bypasses the daily/time
  gate but never the lock).
- **Panel:** `/admin/gift-cards` → **SWIFT POS GIFT-CARD ACTIVITY** shows LAST
  SYNC, APPLIED / SKIPPED / CONFLICT / UNMAPPED counts, unmapped finalisers
  (with pointer to Settings → SWIFT POS → GIFT CARDS), drift rows (local vs
  POS points balance), warnings, last error, PREVIEW (with duplicates counted
  separately) and SYNC NOW. Status precedence is mapping readiness first
  (DISABLED / CONFIG_INCOMPLETE) before NOT_CONNECTED so an unconfigured
  disabled venue shows the mapping notice rather than a connection error.
- **Live-readiness smoke (run before the first apply / after a SwiftDOSnet
  update):**
  1. `GET <base>/api/version` — unauthenticated; confirm `service:
     "SwiftDOSNet"`, `apiVersion: "1"` and build ≥ #98 (`7d5dc16`, e.g.
     `main+…`/semver).
  2. Operator smoke (optional): `GET <base>/api/auth?path=/api/gift-card-activity`
     with the read token → `Pass`.
  3. `GET <base>/api/gift-card-activity?limit=1` with the venue read token →
     expect `200` `{ source, limit, hasMore, nextCursor, rows }`. `404` = old
     build without #98, `403` = token scope/allowlist, `401` = token, plain
     `500` = store failure (check `/api/health` freshness).
  4. Paged/window smoke: `?from=<yesterday>&to=<today>&product=<mapped code>&limit=5`
     (and `&media=<redemption finaliser>`) → `200` with `rows`.
  The PREVIEW route mirrors this and surfaces `NOT_AVAILABLE` (404) or
  `STORE_FAILED` (502) honestly.
- **Deploy:** additive `prisma db push` (enums `GiftCardPosEventKind` /
  `GiftCardPosEventStatus`, models `GiftCardPosEvent`, `GiftCardPosSyncState`,
  `GiftCardPosSyncRun`, nullable `GiftCard.swiftPosPointsBalance` /
  `swiftPosBalanceSyncedAt`), no backfill, no SwiftPOS writes.

### Date-range sales reports + analytics under-count audit (#541)

Performance → **Sales** (`/admin/sales`, `SalesReportClient`) is the date-range
reports area beside the dashboard widgets. It is read-only and backed by
`GET /api/admin/swiftpos/sales/report` (`ops.inventory.view`).

- **Page.** Shared header-right `DateNav` calendar picker (range mode) +
  venue-trading-day date presets, the vendor `groupBy`
  whitelist (`day`, `week`, `month`, `hour`, `dow`, `location`, `terminal`,
  `clerk`, `membertype`, `product`, `category`, `printgroup`, `media`),
  repeated `location=` filter chips (shared #443 parser), summary cards (gross
  GST incl / net / GST / receipts / avg / qty + additive header adjustments
  when present), share-% table (temporal rows sorted chronologically/numerically),
  inline-SVG chart (temporal vertical bars sorted chronologically/numerically;
  ranked dimensions top 20 horizontal bars),
  COMPLETE/PARTIAL/TRUNCATED + venue-local fetched caption, warnings, a
  **RECONCILE** view (totals by day / location / tender-media from the same
  endpoint, including envelope adjustments) and the **HOW THESE NUMBERS WORK**
  explainer (receipt vs sold-time buckets, gross/net/GST + receipts/qty/avg
  definitions, counted-line exclusions, date-only trading-day caveat,
  largest-tender attribution, configured locations/shared-venue rules,
  tips/header adjustments). Dashboard `SALES TODAY — BY LOCATION` and
  `SALES VS BUDGET` widgets link here (`SALES REPORT →`).
- **Route guards + query.** Session → `ops.inventory.view` → strict venue scope
  (`requireScopedVenueId`: MANAGER locked to the active venue; ADMIN accessible
  venue; ADMIN ALL VENUES with no venue answers 200
  `{ state: 'SELECT_VENUE' }`) → grant at the resolved venue → strict
  repeated-location validation (422 before venue/vendor reads) → venue/source
  → query validation (400) → identity check BEFORE the shared ~60 s
  `swiftPosSalesCache` (scope `swiftpos:sales-report`, key = venue +
  from/to/groupBy/location + serialised attribution map + non-secret
  fingerprint, success-only, single-flight, `?refresh=1` bypass, original
  `fetchedAt` + `cached`). `from`/`to` are `YYYY-MM-DD` (blank = venue-local
  current trading day, ordered, max **366** days; a range >31 days adds the
  shared wide-range warning); repeated `from`/`to`/`groupBy`, unknown `groupBy`
  and invalid dates are strict 400s, while unrelated query keys are ignored.
  `location` values are validated 1–32767, deduped/sorted, max 16 — one vendor
  call per selected location (bounded concurrency 4, cached per location),
  merged with partial/truncated propagation and global-auth abort. With no
  explicit `location=` filter, non-location breakdowns auto-scope to the venue's
  configured locations when they exclude at least one cached lookup location
  (same per-location fan-out/cache/merge; budget does not apply here); location
  rows keep the single unfiltered read + configured subset restriction. Every
  read sends the venue's serialised master-group attribution map (#552) so
  `location` filters/dimensions and every breakdown use attributed locations.
- **Response states + honesty.** Expected states are 200 `{ state }`: `OK`,
  `NOT_CONFIGURED`, `SELECT_VENUE`, `AUTH_FAILED` (identity blocked returns the
  `identity` snapshot with no `authFailed`/`vendorCode`; vendor 401/403 includes
  `authFailed: true` and optional `vendorCode`), `ERROR` (contract drift); a
  vendor 5xx/network failure is 502 `{ state: 'ERROR' }`. Vendor `totals`
  always win (a truncated 1,000-row page is never summed into a complete
  total; missing vendor totals on a truncated page sets `partial: true`); a
  `groupBy` mismatch is refused instead of rendered under the wrong
  dimension. The additive nullable `adjustments: { gross, net, gst }`
  (SwiftDOSnet #84) is parsed optionally and surfaced when present — absent/
  null on older builds keeps working (and the page says header adjustments
  cannot be reconciled). The page shows `GROSS + ADJUSTMENTS` only when totals
  are vendor full-set totals: row-summed/restricted totals suppress the combined
  figure as unreconcilable, and a partial per-location fan-out labels the
  reconciliation as covering the successful location calls only. Configured
  `swiftPosLocationIds` limit
  `locationOptions` and scope location-grouped rows/totals when they exclude
  a lookup location (out-of-config rows dropped, totals recomputed from kept
  rows, adjustments omitted because a header residual cannot be attributed to
  a location subset); non-location breakdowns auto-scope to the configured
  locations by fan-out/merge when no `location=` filter is supplied and warn
  that the breakdown is limited to the venue configured locations (the old
  counts-every-location warning remains only when no configured scope applies).
  The response adds `locationScope: { source: 'EXPLICIT' | 'CONFIGURED' | 'ALL',
  locations }` and `masterGroupAttribution: { configured, applied, reason,
  ignoredMasterGroupKeys? }`; when attribution is applied the page shows the
  `SALES ATTRIBUTED BY MASTER GROUP` caption, omits adjustments as
  unreconcilable, and on an old SwiftDOSnet build (missing echo) fails soft to
  POS-location numbers with a visible not-applied warning; name-only stored keys
  are ignored with a reason. Shared SwiftPOS receivers use the source
  connection/settings and report `sharedFrom`, while configured locations and
  the master-group map stay consumer-scoped (never the source venue's map).
  Nothing is written to SwiftPOS or SwiftDOSnet; no schema change.
- **Range clip + auto-run (#578).** Day buckets use line sold time while the
  vendor range filter uses receipt time, so the vendor can return sparse
  out-of-range `day` rows. The report route clips `groupBy=day` rows to the
  requested `from..to` range after the per-location merge/restriction, keeps
  vendor `totals`/`adjustments` untouched (they are the receipt-range truth) and
  adds `outsideRange: { count, gross }` plus a warning line
  (`N DAY ROWS OUTSIDE MM-DD..MM-DD HIDDEN — DAY BUCKETS USE SOLD TIME, TOTALS
  USE RECEIPT TIME`). `week` / `month` / `hour` / `dow`, location/product and
  other groups are untouched until their vendor key formats are confirmed; rows
  with non-date keys are kept. The page shows the excluded count/gross above
  the table, auto-runs the report when a date preset or the `DateNav` picker
  changes, and shows a `SELECTION CHANGED SINCE THIS REPORT … PRESS RUN REPORT
  TO REFRESH` hint when groupBy/locations change without a run. No schema
  change.
- **Actual vs budget (#625).** Day reports (`groupBy=day`) add an additive
  `budget` block to the OK payload; non-day groupBys omit it. The route gates it
  with `canAccessAtVenue(session, venueId, 'performance.budget.view')` and
  reads the local budget tables **after** the vendor cache (so budget never
  enters the ~60 s cache entry and edits show immediately; `?refresh=1` is not
  needed for budget edits). No permission, a permission-check error or a budget
  DB error degrades to `{ access: false, state: 'NO_ACCESS' }` with no amounts
  and never breaks sales. `loadSwiftPosBudgetRange` reads live venue
  `BudgetPeriod` rows (`deletedAt: null`) and live `REVENUE`
  `BudgetDayAllocation` rows (`category.deletedAt: null`) for `from..to` in one
  query across every month the range touches (max 366 days). Closed days
  (`isWorkingDay: false`) count `$0.00`; missing `BudgetDay` / no live period for
  that month stays `null` (`—`), is counted in additive `missingDayCount` and
  is excluded from the total, never extrapolated. State mirrors the widget:
  `NO_ACCESS` / `NO_BUDGET` (no BudgetDay rows in range) / `ZERO_BUDGET` (rows
  exist, REVENUE total 0) / `OK`; `days` carries the full `from..to` grid
  (`{ date, amount, closed }`). Pure, Prisma-free helpers live in
  `lib/swiftpos-sales-report-budget.ts` (normaliser, state builder, per-day
  variance / achieved % via `computeBudgetAchievement`, full day grid, chart
  overlay series, state copy). The comparison figure is GST-inclusive counted
  revenue gross — per-day `row.gross`, range actual `totals.gross` (vendor
  receipt-time truth, excluding header adjustments, like the widget); keep the
  `outsideRange` warning because day-row variances may not sum to the range
  variance. When sales scope is restricted (explicit `location=` filter or
  configured-locations auto-scope) the page shows `BUDGET IS VENUE-WIDE — NOT
  SPLIT BY SWIFT POS LOCATION`. `/admin/sales` adds BUDGET / VARIANCE /
  ACHIEVED % columns to the day table (and RECONCILE → BY DAY) with `$0.00` +
  note on ZERO_BUDGET, a dashed daily budget line on the day chart (y-axis max
  includes budget; non-day groupBys show a hint to use the BUDGET view), and a
  **BUDGET** view mode that forces `groupBy=day` and shows the range summary,
  full calendar grid (no-sales `$0.00`, missing `—`, closed `$0.00`) and chart,
  with widget-matching `NO BUDGET ACCESS — NEEDS THE BUDGET VIEW PERMISSION.` /
  `NO BUDGET SET FOR THIS RANGE.` / `ZERO BUDGET FOR THIS RANGE — NO ACHIEVED %
  TO COMPARE.` copy. Help article `sales-reports` + explainer item document
  the basis and caveats. No schema or permission change; no vendor calls added.
- **Discrepancy audit (20 Dec backups, read-only throwaway restore in #541).**
  SwiftDOSnet `/api/analytics/sales` under-counted money taken: 1–20 Dec
  receipt-header `Sale_Total` **$311,374.00** (5,142 receipts) vs analytics
  gross **$238,677.85** (4,317) = **-$72,696.15 / -23.35%**; 19 Dec $19,368.45
  vs $15,405.00 (-20.46%); 20 Dec $13,980.97 vs $13,264.70 (-5.12%); daily
  under-counts ranged 3.19%–53.54%. EFTPOS + CASH + Room Charge + Redemption
  equalled `Sale_Total` on 19–20 Dec. The month-to-date reconciliation was:
  analytics gross $238,677.85 + PG0 real sales (Events etc.) $63,408.36 + PG0
  instruction/paid modifiers $12,796.50 − zero-qty negative lines $3,608.71 +
  Tips Held $100.00 = **$311,374.00**. Root cause was vendor
  `SalesAnalytics.BuildWhere` dropping print groups 0/20, `Qty = 0` lines and
  tips; **Smartcile/SwiftDOSnet#84 (PR #86)** split the revenue-line predicate
  (Events/Global Group + paid modifiers + zero-qty discount/correction lines
  now count; zero-priced PG0/20 instructions, cleared/wastage zero/zero lines
  and `Ø` codes stay out; voids keep the old rule), added the additive
  nullable `adjustments` envelope block and keys unassigned `printgroup`
  categories as `"0"` (label `Unassigned`). Reconciliation identity after #84:
  `totals.gross + adjustments.gross = SUM(Sale_Total)` (likewise net with
  `Sale_Total_Ex`, gst with `TaxTotal`); at this venue the residual is Tips
  Held plus cent rounding, is envelope-level/independent of `groupBy`, and is
  omitted/null for older builds and `category`/`product` line filters. HHH
  remains an HTTP consumer and does not read SQL directly; once #84 is
  deployed the dashboard `SALES TODAY`, `SALES VS BUDGET`, month-to-date and
  meeting metrics rise to reconcile with receipt/tender totals. **Caveats:**
  the 06:00 boundary was immaterial in the Dec audit (1 receipt between
  00:00–06:00, $0.00) but vendor bounds are date-only and cannot re-bucket
  00:00–06:00 lines; the vendor buckets temporal groups on sold time while
  filtering on receipt time (332 lines / $7,315.00 moved across days in the
  audit month, so a day bucket can sit adjacent while totals reconcile by
  receipt range); `media` attributes a receipt to its largest tender only, so
  split tenders are not apportioned.

### Promotions, discounts, happy hours + applied-discount reporting (#671)

- **Vendor contract (`GET /api/promotions`, §5.13, SwiftDOSnet #107/#108/#110).**
  Read-only, live SQL only (no definition table in the warehouse mirror), no
  parameters. Envelope `{ promotions, happyHours, discounts, mixAndMatch,
  combos, priceLevels }` — every section is an array (`[]`, never null). Raw
  vendor values, ids and section types are passed through unchanged (no
  invented enums): `promotions` carry nested `items` (`inventoryCode`,
  `priceLevel`, `promotionPrice`, derived `description`/`masterGroup`/
  `masterGroupName`, `promotionType`, `enabled`, `startDate`/`endDate`,
  `daysOfWeek` bitmask, `startTime`/`endTime`, `locations`); `happyHours`
  (`hhid`, `active`, nested `items` with `productCode`/`happyHourPrice`/
  `prePrice`/`postPrice`); `discounts` (`discountId`, `discountType`,
  `discountAmount`, `locations`, `priceLevels`, `daysOfWeek`,
  `startDate`/`endDate`, `autoApply`, eligibility fields); `mixAndMatch`
  (`mmid`, `ruleName`, `ruleType`, `familyId`, `values`/`strings`,
  `familyProducts{ productCode }`); `combos` (`comboId`, `comboName`,
  `comboPrice`, `links{ inventoryCode }`, `sizes`); `priceLevels`
  (`priceLevel` incl. `0`/`-1`, `description`, `displayName`). Blank CSV
  `locations`/`priceLevels` is **not** "all" — consumers decide. Dates/times
  are unqualified local wall clock or null; open-ended sentinel dates
  (`1970-01-01`, `2050-12-31`) stay as stored. `daysOfWeek` bit semantics
  (bit 0 = Sunday … bit 6 = Saturday) are assumed/unverified. A store failure
  is a plain `500` (a `postgres`-only deployment with no reachable SwiftPOS
  connection gets a `500`); an **older build without the endpoint answers
  `404`**.
- **Schema (additive, `prisma db push` only, no backfill).** `SwiftPosPromotion`
  (`venueId`, `section` enum `PROMOTION | HAPPY_HOUR | DISCOUNT | MIX_MATCH |
  COMBO | PRICE_LEVEL`, `externalId` raw vendor id as text, `name`, `kind`
  raw type text, `active`, `startsOn`/`endsOn` unzoned strings, `daysOfWeek`,
  `startTime`/`endTime`, `locations`/`priceLevels` CSV, `familyId`, `detail`
  normalised section JSON, `raw` full vendor row JSON, `lastSyncedAt`,
  timestamps, `deletedAt`; `@@unique([venueId, section, externalId])`, indexes
  `(venueId, section)` + `(venueId, deletedAt)`) + `SwiftPosPromotionSyncState`
  (one row per venue: `lastAttemptAt`, `lastSuccessAt`, `lastStatus`,
  `lastError`, `lastTrigger`, `definitionCount`, `sectionCounts` JSON, lock
  fields `runningSince`/`runningToken`/`runningTrigger`). Consumer-venue-scoped
  (like print groups / menu links / docket states) even when SwiftPOS is
  shared; connection resolved through `resolveSwiftPosVenue`. Restored by the
  dynamic backup restore (public tables auto-discovered, FK order derived from
  `pg_constraint` since #653/PR #657 — there is no static `RESTORE_ORDER` list to
  edit).
- **Pure brain — `lib/swiftpos-promotions.ts`** (Prisma-free): tolerant
  camel/Pascal parser for all six sections (invalid envelope → `valid: false`;
  missing/non-array section → `truncated: true`, `complete: false`; malformed
  rows counted and skipped), venue-local `promotionClock` + `promotionLifecycle`
  (`ACTIVE | UPCOMING | ENDED` from wall-clock dates/days/times — never
  `new Date()` on vendor strings; before start or off today's day mask →
  UPCOMING; past endDate/endTime → ENDED; across-midnight windows handled;
  vendor `enabled`/`active` shown separately), and `planPromotionSync` →
  create / update / unchanged / **revive soft-deleted in place** / deactivate
  (deactivation only when `complete && malformedRows === 0`, so a
  truncated/malformed fetch never deletes definitions).
- **Fetch + sync.** `fetchPromotions(connection)` in `lib/swiftpos.server.ts`
  uses the shared connection/auth/timeout stack (`GET /api/promotions`, 404
  stays a typed `SwiftPosHttpError(404)`). `syncVenuePromotions({ venueId,
  trigger })` in `lib/swiftpos-promotions.server.ts` resolves the source,
  proves identity first, claims the per-venue lock (mirrors
  `GiftCardPosSyncState`; 30 min stale reclaim, conditional `updateMany`,
  released in `finally`), fetches, plans, writes everything in **one
  transaction** (create/update/deactivate + bump `lastSyncedAt` on every live
  row) and stamps the state. Returns `OK | NOT_AVAILABLE` (vendor 404 →
  `SWIFTPOS PROMOTIONS NOT AVAILABLE ON THIS SWIFTDOSNET BUILD — UPDATE
  SWIFTDOSNET (CONTRACT §5.13)`) `| AUTH_FAILED` (identity AUTH_REQUIRED or
  vendor 401/403 → `AUTH FAILED — CHECK THE SWIFTPOS TOKEN`) `| FAILED | BUSY`.
  No vendor writes.
- **Route `GET/POST /api/admin/swiftpos/promotions`.** GET (guard
  `ops.menus.view`, `resolveScopedVenueId`) is local DB only — definitions
  with lifecycle computed from the venue timezone, per-section counts, sync
  state, `canEdit`, and a local-only `connected`/`sourceError` (no vendor
  call). POST (guard `ops.menus.edit`, strict `requireScopedVenueId` so a
  single-venue MANAGER is locked and ALL VENUES without a venue is refused
  `VENUE_REQUIRED`) triggers `syncVenuePromotions({ trigger: 'MANUAL' })`;
  states map to `OK` 200, `NOT_AVAILABLE` 200, `BUSY` 409, `AUTH_FAILED` 502,
  `FAILED` 502.
- **UI — Settings → SWIFT POS → PROMOTIONS** (`SwiftPosPromotions`, after GIFT
  CARDS). Last sync / last error line, REFRESH (disabled when read-only or not
  connected), six section tabs with counts, a table per section (name + raw
  id + DISABLED tag, kind/rule, items/groups, window, locations,
  ACTIVE/UPCOMING/ENDED chip) and honest empty/never-synced/NOT AVAILABLE
  copy. Under ALL VENUES the panel is read-only and makes no requests.
- **Applied-discount reporting (`?discounts=true`, §5.2, SwiftDOSnet #107/#108).**
  `GET /api/admin/swiftpos/sales/report` now sends `discounts=true` and
  parses the additive blocks: `discounts: [{ kind: promotion | discount |
  mixmatch, id, lines, receipts, amount }]` (empty array when requested and
  nothing matched; omitted on older builds) and nullable `promotionPricing:
  { lines, actualGross, standardGross, discount }` (GST-inclusive
  actual-vs-standard over counted `Promotion = true` lines only; omitted when
  no promo line matched). Multi-location fan-out merges discounts by
  `kind+id` and sums `promotionPricing` (an omitted block counts as zero; null
  only when every call omitted it). Both blocks are returned `null` when a
  configured-location subset recomputes totals from kept rows (envelope-level
  blocks cannot be attributed to the subset) or when an older build omits
  them. The `/admin/sales` report shows a **DISCOUNTS & PROMOTION PRICING**
  block (per-bucket lines/receipts/amount + promo pricing stats), the
  `HOW THESE NUMBERS WORK` explainer adds a DISCOUNTS item, and the sales
  report payload gains `discounts` + `promotionPricing`. **Existing totals,
  reconciliation and stock consumption are unchanged**: sales figures already
  report the actual rung amounts (discounts are negative child lines already
  inside gross, not the header `adjustments` residual; Kids Eat Free is inside
  product gross) and discount rows **never draw stock** (stock still moves by
  the items sold). Join `kind + id` to Settings → SWIFT POS → PROMOTIONS for
  names — historical ids may have no current definition row and stay unknown.
  Line classification (raw lines, §5.6): discount/correction = `discountId !=
  null` **or** (`mixMatchId != null` AND `quantity = 0` AND `salesInc < 0`);
  `MMID` alone is not a discount marker; receipt lines also carry additive
  `promotion`, `promotionId`, `discountId`, `mixMatchId`, `promoValue`,
  `comboId`, `instruction`, `parentInventoryCode`, `parentLineCounter`.
- **Smoke test:** `GET {base}/api/promotions` → six arrays (press REFRESH in
  Settings → SWIFT POS → PROMOTIONS on SwiftPOS_Dev); `GET
  /api/admin/swiftpos/sales/report?from=&to=` → `discounts: []` or buckets
  plus optional `promotionPricing`; a 404 build shows the NOT AVAILABLE copy
  and stops without deleting local definitions.

---

## 7 · HHH setup

1. **Settings → SWIFT POS** (ADMIN or the venue's own manager).
2. Enter the SwiftDOSnet **API-only** base URL:
   `http://<venue-tailnet-ip>:<api-filter-port>` over the Tailscale tailnet
   (the verified setup used `:8081`). Use
   `http://host.docker.internal:5080` **only** for the local Docker Stage 0
   path. Save.
3. If SwiftDOSnet requires auth (`authMode: token`), set **AUTH MODE** to
   `TOKEN (BEARER)`, paste the `sdos_…` token and press **SAVE AUTH**. See §5.
4. Press **TEST CONNECTION** in the status strip and confirm the target
   identity, the lookups counts and the health line. `LAST CHECKED` should say
   `JUST NOW`; the daily 04:00 check keeps it fresh afterwards. This also loads
   the location/terminal filter list.
5. SALES / COVERS / STAFF SYNC / MENU LINKS / DOCKETS work as before. Optionally set
   **DOCKET REFRESH (S)** (default 5, range 5–60) for the kitchen dockets poll.
   Optionally set **SALES REFRESH (MIN)** (default 5, range 1–60) for the dashboard
   sales-by-location widget.
6. Rotation: use the **TOKEN ROTATION** panel and follow §5.

There is **no public hostname**. The base URL is the API-only filter endpoint on
the tailnet; the SwiftDOSnet GUI is never reachable (loopback only,
`ALLOW_LAN_CONTROL=0`) and the bearer token is the credential.

**Never point HHH at the SwiftDOSnet GUI (`/`).** The GUI exposes
Docker-socket controls; the base URL must be the API-only endpoint (a
path-filtered reverse proxy or the API host/port). `localhost` inside the app
container is the container itself — use `host.docker.internal` (local Stage 0)
or the venue's tailnet IP.

### Sharing the SwiftPOS connection between venues (#423)

Two venues that use the same SwiftDOSnet database (for example one site with
two HOSPO OPS venues) can share **one** connection instead of entering the URL
and token twice.

1. On the **source venue** (the one that owns the connection): **Settings →
   SHARING**, turn **SHARING ENABLED** on and switch the **SWIFTPOS** scope on
   (the SWIFTPOS and LOCATION scopes default OFF, including on venues upgraded
   with legacy all-on scope settings).
2. On the **receiving venue**: **Settings → SHARING → SWIFTPOS SOURCE**, pick
   the source venue and save. The source must be active and share the SWIFTPOS
   scope. The receiver only needs **SHARING ENABLED** and the source link; its
   own SWIFTPOS scope switch is outbound-only and is not required to receive.
3. The receiving venue's **Settings → SWIFT POS** now shows a **SHARED FROM
   &lt;venue&gt;** banner. Every consumer (health, sales, covers, dockets, menu
   links, staff sync, SwiftPOS clocks, live staff, sales pull, dashboard
   widgets) resolves the source connection and the shared settings — base URL,
   auth mode and decrypted token (server-side only; the receiver never sees the
   token or its masked hint), trading-day start, sales pull time, sales refresh
   and docket refresh. Editing a shared setting from either venue writes the
   single source record, so every shared venue sees the change.
4. **Local per venue:** menu links (`MenuItem.swiftPosId`), staff clerk links
   (`Staff.swiftPosId`), staff-sync runs/events, sales runs, docket line states,
   the docket dietary map, SwiftPOS timeclock imports and the health snapshot
   (`swiftPosLastCheck*`) stay on each venue. Cron runs per venue, so a source
   and its receivers each pull sales / clerk snapshots into their own rows.
5. **Shared staff clerks:** a shared staff member (home venue shares the STAFF
   scope) keeps one `Staff.swiftPosId`, and SwiftPOS clerk matching, clocks and
   live staff recognise that code at the receiving venue too. Two different
   people still cannot hold the same clerk code at one venue.
6. **Fail closed:** if the source disables sharing, switches SWIFTPOS off, is
   deactivated or is deleted, or if the pointer is a self-link / chain, every
   consumer returns a clear 409 `… IS NOT SHARING SWIFTPOS …` (or a failed cron
   run / `UNAVAILABLE` status on dashboard widgets) — never a silent fallback to
   the receiver's own/blank connection. Clearing **SWIFTPOS SOURCE** (or
   revoking from either side) is always allowed and clears the receiver's cached
   health snapshot.

---

## 8 · Networking — Tailscale onboarding

**Tailscale (WireGuard-based) is the deployed private transport.** The link was
smoke-tested over Tailscale on 2026-12-09 (#221): Tailscale (direct on the LAN)
→ venue-side API-only nginx filter → SwiftDOSnet with `authMode: token`. There
is **no public inbound** and no Cloudflare in front of the link.

### Topology and prerequisites

- The HHH node and the venue SwiftDOSnet node (the Windows NUC) join one
  **dedicated venue tailnet** — not a personal tailnet — so personal devices are
  never on the POS network.
- Tailnet traffic prefers a **direct** peer-to-peer path; when a direct path
  cannot be established, Tailscale relays through **DERP**, which is still
  end-to-end encrypted between the nodes. `tailscale status` and
  `tailscale ping` show which path is in use.
- **Coordination metadata caveat:** Tailscale's coordination service sees
  connection metadata (node names, IPs, ports, when peers connect), not the
  payload. For a no-third-party option, run **Headscale** (self-hosted
  coordination) with the same ACLs.
- Both nodes need Tailscale installed and **outbound** internet access to join
  the tailnet. No public inbound is opened on the venue firewall.

### 1. Install and join the tailnet (both nodes)

On the HHH node and on the venue NUC:

1. Install Tailscale and run `tailscale up`.
2. Read each node's tailnet address with `tailscale ip -4` — a `100.64.0.0/10`
   address. The venue's address is `<venue-tailnet-ip>`.
3. Tag the nodes (or join with a **tagged auth key**): `tag:hhh` for the HHH
   node and `tag:venue-swiftdosnet` for the venue node.
4. In the tailnet ACL policy, grant HHH → venue **on the API-filter port only**
   (`tag:hhh` → `tag:venue-swiftdosnet` TCP `<api-filter-port>`). No venue → HHH
   grant is needed — SwiftDOSnet never connects back to HHH.

### 2. Venue node (SwiftDOSnet + API-only filter)

- Keep the SwiftDOSnet GUI bound to **loopback**; **never** enable
  `ALLOW_LAN_CONTROL` (leave it at `0`). Do not expose the web port (5080)
  publicly or on the tailnet.
- Create the HHH token(s) vendor-side: a **read-scoped (least-privilege)**
  token labelled `hhh-a` (and `hhh-b` for rotation) — enough for the API reads
  HHH uses, and explicitly **403 on `/api/settings`** (see §8.5). See §5 for
  rotation.
- Run an **API-only nginx filter** container bound to
  `<venue-tailnet-ip>:<api-filter-port>` (the verified setup used `:8081`) that
  proxies **only `^/api/`** to SwiftDOSnet and answers **404 for `/` and
  everything else**. The GUI is never reachable through the filter.
- Keep the filter's files and compose override **outside the SwiftDOSnet
  release files** so a kit/release upgrade does not remove them. A kit upgrade
  or wizard restart can leave the filter container stopped — check it is
  running after any upgrade (vendor wizard/self-test:
  `Smartcile/SwiftDOSnet#61`). The auth-capable USB kit rebuild/verification is
  tracked at `Smartcile/SwiftDOSnet#42` (with `#61` for the wizard/self-test).

### 3. Windows Firewall (venue node)

- **Required** for the verified setup: allow **inbound TCP `<api-filter-port>`**
  from `100.64.0.0/10` (the Tailscale range) so the HHH node can reach the
  filter. Do not publish the filter port beyond the tailnet range.
- **Optional:** allow inbound **UDP 41641** to improve direct peer-to-peer
  paths. Without it Tailscale relays via DERP (still encrypted) — this is a
  path-quality hole, not a requirement.
- Do **not** add an any-source (broad) inbound rule for the filter port — scope
  it to `100.64.0.0/10` — and add no inbound rule for the SwiftDOSnet web port
  (5080); never publish either publicly. No public inbound.

### 4. HHH node

- In **Settings → SWIFT POS**, set the base URL to
  `http://<venue-tailnet-ip>:<api-filter-port>`, `AUTH MODE` to `TOKEN`, paste
  the `hhh-a` token and **SAVE AUTH**, then **TEST CONNECTION**.
- Expected on the test venue: identity `OK` with `AUTH TOKEN`; lookups
  `2 LOCATIONS — 12 TERMINALS — 136 CLERKS`; `HEALTH: OK` (fresh sources); and
  `GET /` through the filter → **404**. Counts vary by venue; the states are
  what matter.

### 5. Verification

- From the HHH app container:
  `wget -qO- --timeout=5 http://<venue-tailnet-ip>:<api-filter-port>/api/version`
  answers the SwiftDOSnet identity JSON.
- Through the filter: **no token** → **401** on `/api/lookups`; the **read
  token** → **200** on `/api/lookups` and **403** on `/api/settings`; `/` →
  **404**.
- `/api/health` is fresh and the Settings strip is green / `AUTH TOKEN`.
- **Failure/recovery:** stop the API-only filter container → TEST CONNECTION
  shows `UNREACHABLE` and the strip goes red; restart it (or bring Tailscale
  back up) → the strip returns to green. Tailscale down is also `UNREACHABLE`,
  never a false `CONNECTED`.
- **Token rotation:** follow §5 (`hhh-a` / `hhh-b`, save the new token before
  removing the old one) — the strip stays green throughout.

### Alternatives (fallbacks, not the deployed design)

- **SSH reverse tunnel + HHH-side API-only proxy** — needs an SSH account and
  host key on the NUC plus a separate HHH-side proxy.
- **WireGuard hub/spoke** (the original PR 4 sketch) — hand-managed keys and hub
  routing; superseded by Tailscale's onboarding, NAT traversal and ACLs.
- **Relay VPS** (packets only, never HTTP termination) — fallback when no direct
  path is possible.
- **Cloudflare remains prohibited** (see §5): it terminates TLS at its edge and
  would see the bearer token and payload.

---

## 9 · Smoke-test checklist

**Stage 0 — direct, AUTH NONE (contract only).**
- SwiftDOSnet web/postgres/worker + a sample SQL Server (`SalesSource__Provider=sqlserver`),
  one mirror pass, `HOST_BIND=0.0.0.0` for the test only.
- HHH points at `http://host.docker.internal:5080`.
- Identity: `MISSING` is allowed here (amber); an `OK` is better.
- The strip shows the identity (including `BUILD <build>` when `/api/version`
  reports it), lookups counts, the health line (`HEALTH: OK — …` when
  `/api/health` answers; `HEALTH: NOT AVAILABLE` on a build with neither
  endpoint), the diagnostic `PATH /api/timeclock` line (or `DIAGNOSTICS NOT
  AVAILABLE`), `TOKENS: READ n / ADMIN n` when the vendor reports token counts,
  and `LAST CHECKED`; TEST CONNECTION refreshes it.
  With a stale/unknown `/api/health` source (or only some sources unreadable)
  the strip is amber `ATTENTION`, never green; every expected source unreadable
  is red `DATA UNAVAILABLE`.
- Lookups counts render; STAFF SYNC, MENU LINKS, DOCKETS, SALES and COVERS all
  answer. COVERS on a short range renders rows/totals with null ratios as `—`;
  an overlapping compare window is a 400; a missing `/api/analytics/covers`
  endpoint answers 502 `COVERS REPORT NOT AVAILABLE ON THIS SWIFTDOSNET BUILD`.
  A negative-quantity docket line (a vendor reversal) is never rendered as an
  ordered item — the card reports `N REVERSALS HIDDEN`, and a docket with only
  reversals does not appear. DOCKETS auto-refreshes every 5 s (or the saved
  `DOCKET REFRESH (S)`), pauses while the tab is hidden, manual REFRESH sends
  `?refresh=1`, and the header shows `● LIVE` only when the vendor's
  `tabletracking` health source is fresh/running (`STALE`/`SNAPSHOT`/`UNKNOWN`
  show an amber warning with the fetched time).
- Rotation panel: saving a new token stamps `LAST UPDATED` and shows green
  `AUTH TOKEN`; a >90-day stamp shows the amber rotation reminder; CLEAR TOKEN
  resets it; the raw token never appears.
- **Member mapping lookups (#550):** Settings → SWIFT POS → MEMBERS loads
  `GET /api/admin/swiftpos/members/lookups`: on a SwiftDOSnet build with #90
  the type dropdowns show labels such as `4 - Gift Cards` with the search box,
  statuses stay numeric with `NO MEMBER STATUS LABELS IN SWIFTPOS — ENTER THE
  CODE` while `MemberStatusTable` is empty, and a saved mapping such as
  `4 / 1 / 4 / 0` saves unchanged (a saved code absent from the live list
  appears as `SAVED (NOT IN SWIFTPOS LIST)`). On an older build
  (`NOT_AVAILABLE`), disconnected venue or auth failure all four fields are
  number inputs with the clear notice and saving still works. GROUP CODE shows
  blank when unscoped and keeps a saved `0`; setting it to `0` scopes gift-card
  counters/auto-match/picker/manual link to group 0 and excludes group 1 (RAYC)
  members.
- SALES with **two locations selected** → the report shows `BY LOCATION /
  TERMINAL`, merged totals, `CALLS` and `COMPLETE`. Pick a range wider than 31
  days → the `WIDE RANGE` warning. Select enough values to exceed 16
  combinations → **422** and no request is sent.
- **Trading day + scheduled pull (#123):** blank dates label the current
  trading day (`TRADING DAY <date> · 06:00–06:00`; 05:59 is the previous day);
  the LAST PULL strip shows the stored morning report with `AS PULLED <time>`
  (labelled last completed trading day only, with a link to `/admin/sales`);
  a forced failed run alerts in dashboard ATTENTION and its **RETRY** re-runs
  in place (a complete day returns **409 `ALREADY PULLED`**). **Range backfill
  (#578):** set FROM/TO in **RUN HISTORY & RANGE BACKFILL** (e.g. `2026-11-30`
  → `2026-12-15`) and press **BACKFILL RANGE** → per-day summary appears,
  COMPLETE/deleted days are skipped, missing/FAILED/PARTIAL days pull oldest
  first (max 31 days; a 32-day or reversed range is a 400), and a range ending
  on the current or a future trading day is rejected 400 `TO MUST NOT BE AFTER
  <last completed trading day>` in both the UI and the route; the run list
  shows the range without the latest-10 cut-off; **FILTER RUNS** queries
  `from`/`to` with `limit=100`. Verify SwiftPOS's 06:00 day boundary against its
  own day-end report (vendor `from`/`to` are date-only — see §6).
- **Sales reports area (#541):** Performance → **Sales** (`/admin/sales`) opens
  on the venue trading day; the shared `DateNav` calendar picker, date presets,
  groupBy selector and location chips all re-query
  `GET /api/admin/swiftpos/sales/report`. A date preset or picker change
  auto-runs immediately (#578); changing GROUP BY or locations without running
  shows the `SELECTION CHANGED … PRESS RUN REPORT TO REFRESH` hint. A
  `groupBy=day` response outside `from..to` is clipped server-side with
  `outsideRange: { count, gross }` and a `N DAY ROWS OUTSIDE … HIDDEN` warning
  while vendor totals stay unchanged (check `/admin/sales?from=2026-11-30&
  to=2026-12-15&groupBy=day` shows only rows in range and the hidden
  count/gross note above the table).
  Verify COMPLETE/PARTIAL/TRUNCATED + FETCHED, the share-% table + inline SVG
  chart, the HOW THESE NUMBERS WORK explainer, and **RECONCILE** (day /
  location / tender-media totals from the same endpoint). On a SwiftDOSnet
  build with #84, confirm `GROSS + ADJUSTMENTS` reconciles to receipt/tender
  totals and that `totals.gross + adjustments.gross = SUM(Sale_Total)` for
  the range; on an older build the page says header adjustments cannot be
  reconciled. A bad date/groupBy is a 400; an invalid/over-cap location is a
  422; a `groupBy` mismatch never renders as the wrong dimension; an identity
  mismatch returns AUTH_FAILED with no vendor call. Both dashboard sales
  widgets show **SALES REPORT →** linking here.
- Save `sqlserver://…` and `http://host:1433` → **422**; point at a dummy HTTP
  service → identity `MISMATCH` and data routes **409**.
- Break the link (stop SwiftDOSnet) and press TEST CONNECTION → red strip and,
  after the next dashboard load, a `SWIFT POS LINK — …` ATTENTION row.

**Stage 1 — Tailscale, AUTH NONE.**
- HHH points at `http://<venue-tailnet-ip>:<api-filter-port>` (API-only filter);
  `tailscale ping` shows the path and `tailscale status` the peers. Repeat Stage
  0; capture the in-container `wget` to `/api/version`, `/` → 404 and the
  no-token 401.

**Stage 2 — production, AUTH ON over the Tailscale API filter.**
- Requires the SwiftDOSnet auth build, `authMode: token`, a valid Bearer token
  and the Tailscale API-only filter path (no public hostname). This stage
  **passed** on 2026-12-09 (#221 smoke test); #221 remains open for its own
  close-out only.
- Evidence (2026-12-09 #221 smoke test): identity `OK` with `AUTH TOKEN`;
  `/api/version`; no-token `401`; read-token scope — `200` on `/api/lookups`,
  `403` on `/api/settings`; `/api/health` fresh; sales/covers/staff/menu-links/dockets
  all answer through the token; `/` returns `404` through the filter;
  failure/recovery (filter stopped → `UNREACHABLE`/red, restarted → green);
  rotation (`hhh-b` saved before `hhh-a` removed, no outage).
- Prove the failure path with a wrong token: every surface returns
  `AUTH FAILED — CHECK THE SWIFTPOS TOKEN` (dockets pauses auto-refresh), not a
  generic 502 and not the vendor body.
- Confirm there is **no Cloudflare** in front of this link and the only path is
  the tailnet API-only filter (no public inbound, GUI not reachable).

Evidence: health JSON, request status codes, and screenshots. Test data only;
no live venue data leaves the site.

---

## 10 · Read-only and safety notes

- Every POS call is **read-only**. Nothing writes to SwiftPOS or SwiftDOSnet;
  stock drawdown is a report, never a deduction (#116). `/admin/sales` and
  `GET /api/admin/swiftpos/sales/report` (#541) use GET `/api/analytics/sales`
  only, are cached ~60 s, and expose no token/base URL.
- **MENU LINKS → IMPORT (#379, #465, #667)** creates local `Recipe` /
  `InventoryItem` + `MenuItem` rows from the product master already fetched by
  the menu-links page; `RECIPE` also creates a MADE `MenuItemServe` to its
  recipe, and `STOCK` / `RETAIL` each create a 1:1 EACH `MenuItemServe` linking
  the new product to its new stock item (RETAIL requires `ops.menus.edit`
  alongside the create grants). Every applied row resolves the EACH unit and
  `created.serves` counts all serves. Per-row local name, price and
  inventory category are editable before APPLY. The linked-product actions
  (`PRODUCT INFO`, `OPEN IN MENU ITEMS`) read/write local records only. It makes
  **no extra SwiftDOSnet call** and writes nothing to SwiftPOS or WooCommerce;
  `POST /api/admin/swiftpos/menu-links/import` is local-only, one all-or-nothing
  transaction with a 409 conflict response and zero writes on any conflict.
- HHH supports `AUTH NONE` and `AUTH TOKEN`; production requires `AUTH TOKEN`
  and the vendor's auth build. Keep the link private: Tailscale is the chosen
  transport, the API-only filter is mandatory, and never expose SwiftDOSnet's
  web port (5080) or GUI publicly. The token never goes in a query string, URL,
  log or error body.
- Tailscale payloads are end-to-end encrypted between the two nodes; the
  coordination service sees metadata only. Use self-hosted Headscale for the
  no-third-party option.
- Sales/docket/covers dates follow SwiftDOSnet's wall clock; the app assumes it matches
  the venue timezone. Docket freshness is the vendor `tabletracking` mirror
  state, not per-call provenance (see §6). Covers are a receipt-header fact —
  counter and takeaway receipts carry none; day/month/dow buckets use the
  vendor's 05:00 trading window.
- A multi-location report is capped (16 calls, 4 at a time) and partial-aware.
  The vendor has no rate limiting in v1, so HHH keeps its own discipline.
- The dashboard **LIVE STAFF** widget (#369, trading day #627) follows the
  venue trading day (`Venue.swiftPosTradingDayStart` / shared source config,
  default 06:00–06:00): roster, clock window, clerk sales (`from=<tradingDay>&
  to=<tradingDay>`), SPLH and labour % all cover the whole trading day, so cost
  and % remain after everyone clocks out. Two labour % figures render side by
  side (#629): **LABOUR % — CONFIRMED** against finalised clerk sales and
  **LABOUR % — INCL. UNCONFIRMED** (predicted) against confirmed sales plus
  today's unconfirmed pending sales, shown only while the pending feed is live
  and available (stale/unknown/snapshot/unavailable hides it); SPLH and
  per-clerk rows stay confirmed-only. The session list shows ACTIVE and
  COMPLETED sessions (local HOSPO + SwiftPOS Touch live / open committed /
  closed committed / finished Touch awaiting commit); closed vendor rows
  already imported locally (`TimeClock.swiftPosClockId`, own or shared-family
  venue) are suppressed, a local active clock wins only over an active
  SwiftPOS row, and sessions are clipped/prorated to the trading-day window.
  The vendor timeclock read covers D..D+1 and is cached ~15 s; clerk sales
  (`GET /api/analytics/sales?groupBy=clerk`) and `/api/lookups` clerks go
  through `GET /api/admin/dashboard/live-staff` and are cached ~60 s in the
  shared #374 route cache (venue + trading-day key + location selection +
  non-secret fingerprint, success-only, `?refresh=1` bypass); the token/base
  URL stay server-side and wage fields are stripped without
  `team.payroll.view`. Clerks ignored in STAFF SYNC (#444) are filtered from
  the cached lookups on every request, so an ignore/unignore applies
  immediately and the **unlinked clerks** count / unmatched-clerk strip never
  includes them. With a shared dashboard location filter (#443) active, clerk
  sales are fetched per selected location and merged (partial-aware), SwiftPOS
  clocks (active + completed) are filtered by location (untagged clocks stay
  visible with a note), and unlinked/unmatched clerks are filtered by the
  venue location ↔ clerk group map; local HOSPO clocks, roster and cost stay
  venue-wide. No vendor writes; finished Touch rows stay read-only.
- The manager-editable URL is an SSRF surface: validation narrows it (http/
  https only, no SQL ports), but does not stop an internal address. A network
  allowlist is out of scope and should be named in reviews.
