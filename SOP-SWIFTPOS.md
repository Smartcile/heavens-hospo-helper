# Standard Operating Procedure: SwiftPOS via SwiftDOSnet

> **Status:** PR 1 (contract + identity + URL hardening), PR 2 (observability:
> health strip, `/api/health` → `/api/status` fallback, daily 04:00 check,
> dashboard ATTENTION), PR 3 (multi-location / multi-terminal sales reports) and
> PR 5 (Bearer auth client — token storage, header injection, 401/403 mapping,
> rotation) are built. The networking runbook (PR 4) is parked pending the
> owner's connectivity design. This file is the HHH half of the integration
> contract — see **Ownership** below.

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
- **TODO:** record the contract URL here once the SwiftDOSnet
  `docs/hhh-integration.md` PR opens.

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
`/api/analytics/sales`, `/api/table-tracking/kitchen-dockets`. The connection
check additionally probes **`/api/health`** (the vendor's own per-source
freshness verdict) with **`/api/status`** (`lastSyncAt`) as the fallback.
`/api/diagnostics` is **not** part of the HHH contract and is never called.

> **Older builds:** a SwiftDOSnet build that predates `/api/health` (or answers
> neither `/api/health` nor `/api/status`) is supported — the strip and snapshot
> show `HEALTH: NOT AVAILABLE`, and the connection still reads as connected
> when `/api/lookups` answers.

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

Health detail is **best-effort only** — a missing or failing `/api/health` and
`/api/status` never makes a reachable link fail. `/api/diagnostics` is never
called. The parser never echoes a raw vendor/ledger message; it names the
source and its state in plain English.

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
`/api/lookups` (`options`), so the sales filter picker needs no extra POS call.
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
- the API returns only `{ authConfigured, authHint: "****1234" }` — never the
  token, never the ciphertext;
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
time:

1. Create the second token, `hhh-b`, vendor-side.
2. In HHH, paste `hhh-b` and **SAVE AUTH** (overwrites `hhh-a`; a blank field
   keeps the old token). A saved mode/token invalidates the cached check; the
   save re-runs TEST CONNECTION, and the identity cache misses on the new token.
3. Confirm the strip is green / `AUTH TOKEN`.
4. Remove `hhh-a` on the vendor side.

Never remove the old token first — that is an outage. Reversing the labels next
time works the same way.

### Auth errors

Every call surfaces a vendor `401 { error: "AUTH_REQUIRED" | "AUTH_INVALID" }`
or `403 { error: "SCOPE_DENIED" }` as a typed failure. The five admin surfaces
(health, sales, staff, menu-links, dockets) return **502**
`AUTH FAILED — CHECK THE SWIFTPOS TOKEN` with `authFailed: true` (and
`vendorCode`), never a generic reachability error and never the vendor body.
DOCKETS stops its 30 s auto-refresh on an auth failure until **REFRESH**
succeeds, so a dead token cannot hammer the POS.

### Boundary: never the GUI, never a Cloudflare sidecar

HHH is an **API-only** consumer:

- never point the base URL at the SwiftDOSnet GUI (`/`) — it exposes Docker
  controls;
- never put a Cloudflare Tunnel / Cloudflare sidecar in front of this link. The
  approved private paths are a WireGuard peer, the SSH reverse tunnel + HHH-side
  API-only proxy, or the relay-VPS fallback (packets only). A third-party edge
  would terminate plain HTTP and see the bearer token;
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

---

## 7 · HHH setup

1. **Settings → SWIFT POS** (ADMIN or the venue's own manager).
2. Enter the SwiftDOSnet **API-only** base URL, e.g.
   `http://host.docker.internal:5080` (local Docker) or `http://10.88.0.2:5080`
   (private WireGuard peer). Save.
3. If SwiftDOSnet requires auth (`authMode: token`), set **AUTH MODE** to
   `TOKEN (BEARER)`, paste the `sdos_…` token and press **SAVE AUTH**. See §5.
4. Press **TEST CONNECTION** in the status strip and confirm the target
   identity, the lookups counts and the health line. `LAST CHECKED` should say
   `JUST NOW`; the daily 04:00 check keeps it fresh afterwards. This also loads
   the location/terminal filter list.
5. SALES / STAFF SYNC / MENU LINKS / DOCKETS work as before.

**Never point HHH at the SwiftDOSnet GUI (`/`).** The GUI exposes
Docker-socket controls; the base URL must be the API-only endpoint (a
path-filtered reverse proxy or the API host/port). `localhost` inside the app
container is the container itself — use `host.docker.internal` or the LAN/WG IP.

---

## 8 · Networking (PR 4 — parked)

> PR 4 is parked pending the owner's connectivity research (the SwiftDOSnet host
> is a Windows Docker Desktop NUC on the work network). Do **not** change
> networking or SwiftDOSnet ports as part of the auth work. Existing constraints:

- Production must be private: WireGuard hub on the HHH host, spoke on the
  SwiftDOSnet host (outbound only). No public/LAN exposure of SwiftDOSnet.
- Do not add or remap a SwiftDOSnet port. If its compose keeps publishing
  `0.0.0.0:5080`, the API-only guarantee lives on the HHH side (a path-filtered
  reverse proxy) or in the SSH/tunnel design chosen by PR 4.
- The hub needs the Docker-subnet `MASQUERADE` so the peer can reply to the
  container's private source.
- Relay fallback: a small VPS may be the WG hub; it forwards **packets only**
  (never HTTP termination) and can see plain HTTP inside the tunnel — the
  Bearer token mitigates, but direct is preferred.
- Reachability gate before a live smoke test: `wg show` (handshake < 2 min),
  ping the peer, then from the app container:
  `wget -qO- --timeout=5 http://10.88.0.2:5080/api/version`.
- Until the tunnel is proven, record the blocker rather than claiming a pass.

---

## 9 · Smoke-test checklist

**Stage 0 — direct, AUTH NONE (contract only).**
- SwiftDOSnet web/postgres/worker + a sample SQL Server (`SalesSource__Provider=sqlserver`),
  one mirror pass, `HOST_BIND=0.0.0.0` for the test only.
- HHH points at `http://host.docker.internal:5080`.
- Identity: `MISSING` is allowed here (amber); an `OK` is better.
- The strip shows the identity, lookups counts, the health line
  (`HEALTH: OK — …` when `/api/health` answers; `HEALTH: NOT AVAILABLE` on a
  build with neither endpoint) and `LAST CHECKED`; TEST CONNECTION refreshes it.
  With a stale/unknown `/api/health` source (or only some sources unreadable)
  the strip is amber `ATTENTION`, never green; every expected source unreadable
  is red `DATA UNAVAILABLE`.
- Lookups counts render; STAFF SYNC, MENU LINKS, DOCKETS and SALES all answer.
  A negative-quantity docket line (a vendor reversal) is never rendered as an
  ordered item — the card reports `N REVERSALS HIDDEN`, and a docket with only
  reversals does not appear.
- SALES with **two locations selected** → the report shows `BY LOCATION /
  TERMINAL`, merged totals, `CALLS` and `COMPLETE`. Pick a range wider than 31
  days → the `WIDE RANGE` warning. Select enough values to exceed 16
  combinations → **422** and no request is sent.
- Save `sqlserver://…` and `http://host:1433` → **422**; point at a dummy HTTP
  service → identity `MISMATCH` and data routes **409**.
- Break the link (stop SwiftDOSnet) and press TEST CONNECTION → red strip and,
  after the next dashboard load, a `SWIFT POS LINK — …` ATTENTION row.

**Stage 1 — WireGuard, AUTH NONE.**
- URL `http://10.88.0.2:5080`; repeat Stage 0; capture `wg show` and the
  in-container `wget`.

**Stage 2 — production, AUTH ON (PR 5 client built; blocked on vendor auth + the private path).**
- Requires the SwiftDOSnet auth build, `authMode: token`, a valid Bearer token
  and the chosen private path. The issue closes only after this stage passes.
- Identity `OK`, the strip shows `AUTH TOKEN`, every surface answers; lookups,
  sales, staff, menu-links and dockets use the token.
- Prove the failure path with a wrong token: every surface returns
  `AUTH FAILED — CHECK THE SWIFTPOS TOKEN` (dockets pauses auto-refresh), not a
  generic 502 and not the vendor body.
- Prove rotation: create `hhh-b`, save it in HHH (no outage), then remove
  `hhh-a`; the strip stays green and the data routes keep answering.
- Confirm the base URL is the API-only endpoint (never the GUI) and that no
  Cloudflare sidecar fronts this link.

Evidence: health JSON, request status codes, and screenshots. Test data only;
no live venue data leaves the site.

---

## 10 · Read-only and safety notes

- Every POS call is **read-only**. Nothing writes to SwiftPOS or SwiftDOSnet;
  stock drawdown is a report, never a deduction (#116).
- HHH supports `AUTH NONE` and `AUTH TOKEN`; production requires `AUTH TOKEN`
  and the vendor's auth build. Keep the link private and never expose port 5080
  publicly.
- Sales/docket dates follow SwiftDOSnet's wall clock; the app assumes it matches
  the venue timezone.
- A multi-location report is capped (16 calls, 4 at a time) and partial-aware.
  The vendor has no rate limiting in v1, so HHH keeps its own discipline.
- The manager-editable URL is an SSRF surface: validation narrows it (http/
  https only, no SQL ports), but does not stop an internal address. A network
  allowlist is out of scope and should be named in reviews.
