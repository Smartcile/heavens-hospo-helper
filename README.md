# HOSPO OPS

A self-hosted hospitality operations platform for venue managers and floor staff. Managers configure tasks and schedules via a web admin panel. Staff scan a printed QR code, enter their PIN, and complete their daily tasks on their phone.

---

## PREREQUISITES

- [Docker](https://docs.docker.com/get-docker/) and [Docker Compose](https://docs.docker.com/compose/)
- [Git](https://git-scm.com/)
- (Optional, for local dev) [Node.js 20+](https://nodejs.org/)

---

## INSTALL AND FIRST RUN

### With Docker (recommended)

The app image is published to the GitHub Container Registry (GHCR) by the
maintainers. You don't build anything yourself — Docker just pulls the image.
On first start, the container automatically runs database migrations and seeds
the demo data (safe to re-run on redeploys; demo seeding is skipped once a
backup restore has been recorded or a real venue exists).

#### Option A — Portainer (Stacks → Add stack → Repository)

1. Repository URL: `https://github.com/Smartcile/heavens-hospo-helper`
2. Compose path: `docker-compose.yml`
3. Under **Environment variables**, set:
   - `INSTANCE_NAME` — a unique short name for this instance (e.g. `venue1`,
     `cbd-bar`). Container names become `venue1-app` / `venue1-db`. **Use
     a different name for each stack** — this is how you run multiple copies
     side-by-side without conflicts.
   - `DB_PASSWORD` — a strong database password
   - `NEXTAUTH_SECRET` — `openssl rand -base64 32`
   - `WORKER_SESSION_SECRET` — `openssl rand -base64 32`
   - `APP_URL` — the **one** public URL you reach the app at, e.g.
     `http://192.168.1.100:9008` (LAN) or `https://hospo.example.com`
     (Cloudflare Tunnel). Drives both admin login and the QR codes.
   - `APP_PORT` — *(important for multi-instance)* published host port, default `3000`.
     Each stack must have a unique host port (e.g. `9001`, `9002`).
4. Click **Deploy the stack**.

#### Option B — plain docker compose

```bash
# 1. Clone the repo
git clone https://github.com/Smartcile/heavens-hospo-helper.git
cd heavens-hospo-helper

# 2. Create your environment file
cp .env.example .env
# Edit .env and fill in the required secrets/URLs

# 3. Pull the prebuilt image and start
docker compose pull
docker compose up -d
```

The app will be available at `http://your-server:3000`. Migrations and seeding
happen automatically inside the container on startup.

> **Note on the GHCR image:** the package is private by default. For Portainer
> to pull it without credentials, open the package on GitHub
> (**Profile → Packages → heavens-hospo-helper**) → **Package settings** →
> **Change visibility → Public**. Alternatively, add your GHCR registry
> credentials to Portainer (**Registries → Add registry → Custom**, using a
> GitHub personal access token with `read:packages`).

### Local development (no Docker)

```bash
# 1. Install dependencies
npm install

# 2. Copy env file
cp apps/web/.env.local.example apps/web/.env.local
# Edit .env.local — point DATABASE_URL to your local Postgres

# 3. Run migrations and seed
cd packages/db
npx prisma migrate dev
npm run db:seed

# 4. Start dev server
cd ../..
npm run dev
```

App runs at `http://localhost:3000`.

### Local development (Docker)

Two local stacks are included (both bring up their own Postgres):

- **Live / hot reload** — `docker-compose.dev.yml` runs `next dev` (Turbopack)
  with your source bind-mounted, so edits reload the page:
  ```bash
  docker compose -f docker-compose.dev.yml up -d --build
  docker compose -f docker-compose.dev.yml logs -f app
  docker compose -f docker-compose.dev.yml down
  ```
- **Built image / fast start-stop** — `docker-compose.local.yml` builds a
  production image (`hospo-ops:local`) and runs `next start`, so pages are
  already compiled and start-up is instant. Use `build-local.cmd` (Windows) —
  it rebuilds only when your source is newer than the image, then starts:
  ```bash
  ./build-local.cmd            # build if stale, then start
  docker compose -f docker-compose.local.yml stop    # stop (instant)
  docker compose -f docker-compose.local.yml start   # start again (instant)
  ```
  Trade-off: no hot reload — re-run `build-local.cmd` after code changes. Or
  start/stop the `hospo-local-app` + `hospo-local-db` containers in Docker
  Desktop. Both local stacks publish port 3000, so stop one before starting the
  other.

---

## DEFAULT CREDENTIALS

After seeding, the following accounts exist.

**Admin / manager web login (email + password):**

| Role | Email | Password |
|---|---|---|
| Admin | `admin@demo.com` | `admin1234` |
| BOH Manager (demo) | `boh@demo.com` | `boh1234` |
| FOH Manager (demo) | `foh@demo.com` | `foh1234` |

> **The admin account is the bootstrap login for every install.** The BOH/FOH
> manager accounts live in the seeded **demo venue** (see below). Re-deploying
> never resets credentials — once you change the admin password it stays.

**Floor worker login (QR + PIN):** `0000` (admin) · `1111` (manager) · `1234` (BOH staff) · `2345` (BOH staff) · `3456` (FOH staff) · `4567` (FOH staff)

**Change these immediately in production.** Passwords and PINs are changed via **Settings** in the admin panel.

### Demo venue

The seed creates a **DEMO VENUE — AUCKLAND** — a full sample venue with departments, staff,
tasks, checklists, and training modules. On a fresh or demo-only database it is **enabled** so
you can evaluate the app immediately. The demo seed is skipped entirely (no writes, no legacy
cleanup) once a backup restore has been recorded (`BackupSettings.restoredAt`), when any live
non-demo venue exists, or when a demo staff email is already held by another staff id. Clear
`BackupSettings.restoredAt` (set it to `NULL`) if you intentionally want demo seeding to run
again on a demo-only database.

- **Disable/enable** in **Settings → DEMO VENUE** (admin only). When disabled the demo
  venue is hidden from worker login, admin venue lists, and dashboards.
- **Read-only for managers**: demo-venue managers can use the venue (tick tasks, complete
  stocktakes) but all configuration edits (tasks, checklists, staff, training, settings)
  are blocked. Only an **ADMIN**-role login can edit demo data.
- **Isolated from syncs**: the demo venue is excluded from WooCommerce product/order sync,
  calendar imports, webhooks, and expiry scans.
- **Legacy cleanup**: when the seed does run (fresh or demo-only database), it cleans up
  legacy demo data from venue `0001` (a prior design placed demo data into the first venue).
  Once a real venue exists the seed skips entirely, so this cleanup no longer runs on real
  datasets.

### Venue sharing

Venues can opt into sharing via **Settings → SHARING**. That page is the control surface: a master
**SHARING ENABLED** gate plus per-scope switches (**STAFF / PRODUCTS / ROOMS / WOO / IVVY /
SWIFTPOS / FREE THE PARKING / LOCATION**), every outgoing and incoming share (venue, item count,
status, last action) with **REVOKE** / **MUTE** / **DETACH**, and an append-only audit of grants,
revokes and mutes. The top of the page shows a **SHARED WITH US** overview grouped by source venue
(live counts plus muted/disabled scopes) and a session-dismissible **NEW SHARES** call-out for
recent grants; each cross-venue grant also posts an in-app Notice to the receiving venue's active
ADMINs and unrestricted MANAGERs (not the person who saved the share). The **SWIFTPOS**, **FREE
THE PARKING** and **LOCATION** scopes default **OFF**
when a venue has never saved scope switches (the five original scopes keep the legacy default ON),
so an upgraded venue never starts sharing its POS connection, parking setup or coordinates by
accident. When enabled:

- **Staff** can be assigned to multiple venues (**Team → STAFF → Edit → SHARED VENUES**; for
  operational staff both venues need the master gate on and the home venue must enable the
  **STAFF** scope). A staff member can instead be given the **ADMIN ACCESS ONLY — NOT ROSTERED**
  work profile and a per-venue **Access Role**: they use the admin panel with that role's permission
  keys across their home and shared venues, are excluded from every operational surface (roster,
  availability, clocks, payroll, live staff, training, tasks, tips, staff events) and can be linked
  to extra venues without enabling staff sharing — admin-access links are not counted or revoked by
  Settings → SHARING. Worker-app access is decided separately by their assigned **Worker Profile**.
  The staff list shows an `ADMIN ACCESS` badge, shared venue chips and an ALL / OPERATIONAL / ADMIN
  ACCESS filter. Switching someone to admin access keeps their existing operational records in
  history. The shared person can sign in with their PIN where their Worker Profile allows it, use
  the worker app (tasks, clocks) there,
  and a manager with access to both venues sees them in the venue's staff list (marked shared with
  their home venue). Roster, availability, payroll and shift planning stay venue-scoped — a shared
  staff member is **login / task / clock-in access only**, not a cross-venue roster record.
  Multi-venue managers see a venue dropdown in the sidebar. A receiving venue sees shared staff
  read-only: changes and deletes are only allowed at the home venue (or by an ADMIN), and shared
  staff are matched by their SwiftPOS clerk code at both venues (SwiftPOS staff sync, clocks and
  live staff include them; two different people still cannot share a clerk code). A revoke is
  soft: the assignment disappears and a later re-share revives it.
- **Products (menu items)** can be shared to other venues with optional per-venue price
  overrides. The share list is edited on the product itself — **Menu Items → + ADD** to share on
  create, or open an existing product and tick/untick **SHARE TO VENUES** to change it later;
  unticking revokes that venue's share. Shared items appear with a blue `(SHARED FROM X)` badge
  on the **Menu Items** page, and the **override applies to the base product price** — it is the
  price charged in menus, orders and BEO pricing (no override = the source price;
  variation/size prices are unchanged). A revoked or disabled source fails closed - the product
  (and its existing menu lines) disappears. Removing a share also drops the product from the
  receiving venue's **menu builder**, so the next menu save deletes that line; re-sharing revives
  the same share (keeping the receiving venue's price override) but does not restore its menu
  line - it has to be added again.
- **Rooms** can be shared to other venues from the room's **SHARE THIS ROOM WITH** picker in
  **Settings → ROOMS**, which lists every live venue (a manager at the owning venue can share
  with any live venue, not only ones assigned to their login). A receiving venue sees the room
  and its occupancy only - never the owner's staffing lines, open shifts/claims, roster names,
  booking contact names or calendar feed URLs. The owner's table plan stays private too: a
  shared room appears on the calendar, roster, space-availability view and budget, but the
  receiving venue's worker floor plan never opens the owner's layout (and a receiving venue
  cannot attach its own calendar feed to the owner's room). In **Settings → IVVY → ROOMS** the
  receiving venue sees the shared room with a `SHARED` badge, `SHARED FROM <venue>` and the
  owner's mapped iVvy space read-only (`MAPPED TO SPACE #N` / `NOT MAPPED BY <venue>`) so it
  never re-maps or re-imports the room. Shared-room iVvy bookings show the **BEO** button: the
  owner's cached PDFs open read-only (contact masked as `RESERVED`, `REFRESH FROM IVVY`
  disabled, no new iVvy call), and **IMPORT TO BEO PLANNER** creates the receiving venue's own
  event on the shared room from that cached PDF.
- **WooCommerce** uses a **source-venue model** — one venue connects to WooCommerce, other
  venues pull products and orders through it by linking the source in **Settings → SHARING**
  (the source must also share the WOO scope). The sync dashboard, webhooks, and push all route
  through the source venue.
- **iVvy** follows the same source-venue link model, settable from **Settings → SHARING**.
  A venue using another venue's iVvy connection must map at least one of its own rooms before
  a sync, so a shared connection can never re-import every unmapped space a second time. A
  space mapped to a visible shared-in room is left to the owner's sync: the receiving venue's
  room map shows that mapping read-only, rejects mapping the same space to one of its own
  rooms, and does not report it as unmapped after a sync.
- **SwiftPOS** uses the same **source-venue link model** (**Settings → SHARING → SWIFTPOS
  SOURCE**). The receiving venue resolves the source's connection (base URL, auth mode and
  decrypted token server-side only — the receiver never sees the source token or its masked
  hint) plus the shared settings: trading-day start, sales-pull time, sales refresh and docket
  refresh. Menu links, staff clerk links, sync runs, sales runs, docket line states, dietary
  map, timeclock imports and the health snapshot stay local to each venue. The receiver's
  SwiftPOS settings show a **SHARED FROM &lt;venue&gt;** banner, and an edit saved from either
  venue writes the single shared source record so every shared venue sees it immediately.
  The receiver only needs its master sharing gate on and the source link; its own
  **SWIFTPOS** scope switch is outbound-only (it controls sharing this venue's own
  connection out) and is not required to receive.
  A source that disables sharing, turns the SWIFTPOS scope off, is deactivated or is deleted
  fails closed (409 / clear error, never a silent fallback), while clearing the link is always
  allowed. Revoking from either side detaches the receiver and clears its cached health.
- **Free the Parking (FTP)** uses the same **source-venue link model** (**Settings → SHARING →
  FREE THE PARKING SOURCE**; single hop only). The receiver resolves the owner's whole FTP setup
  live on every request: kiosk settings and code, 90-minute Scan2Pay config, 4-hour parking types,
  members, guest links, staff parking areas/plates and health checks. The owner remains the only
  writer — the receiver shows a `SHARED FROM <venue> - MANAGE FREE THE PARKING IN <venue>` banner,
  every admin write/reveal/health-run returns 409, and secret fields (claim URL/code, kiosk code
  hint, PIN hints) are redacted for receivers even for admins. Public kiosk URLs, guest links,
  credential/guest/manual tokens and the kiosk cookie keep the **receiving venue's id** while claims,
  registrations, staff plates and health rows are stamped at the owner; the owner's timezone, slot
  pools, daily claim limits and same-plate duplicate/overlap guards are shared by every receiver
  (a plate cannot register or claim twice by hopping between venues). Clearing the link or detaching falls
  back to the receiver's own FTP setup; disabling sharing, turning the scope off, deactivating or
  deleting the owner fails closed (a broken link never falls back). Daily parking health and
  claim-pipeline probes run only for live owning venues, and customer-group parking sync/link is
  refused on a shared receiver.
- **Location** (for weather sync) shares only the source venue's **latitude, longitude and
  location label** (**Settings → SHARING → LOCATION SOURCE**). `WEATHER ENABLED`, deck rules,
  timezone and alerts stay per venue; the receiving venue's weather fetch uses the source
  coordinates and label while still bucketing days in its own timezone. Changing the source
  coordinates or linking/unlinking invalidates the receiving venue's cached forecast. The
  receiving Location panel shows **LOCATION SHARED FROM &lt;venue&gt;** and edits there update
  the shared source record, like SwiftPOS settings. Revoking or disabling fails closed.

The legacy `CustomerVenue` model is **unused** (no API, no UI; kept in the schema only for
backup/restore compatibility). Customer-directory sharing is not implemented.

### Department linking

Departments can be linked to share tasks and checklists. **Admin → Venues → DEPARTMENTS → EDIT**
on any department — search and add other departments in the **LINKED DEPARTMENTS** section.
Linked departments appear as blue badges in the department list and structure tree.

When departments are linked, staff in one department see tasks and checklists from all
linked departments alongside their own. Linked-department tasks show up in both the worker
task list and the admin Tasks page.

---

## HOW TO ACCESS THE ADMIN PANEL

1. Open `http://your-server-ip:3000/` — the landing page is a split screen
2. Enter your email and password in the **ADMIN PANEL** area on the right
3. You will land on the Dashboard

The worker login (for QR scanning) is the **VENUE** side of the landing page, or
directly at `http://your-server-ip:3000/w/login`. The worker venue picker also
has an **ADMIN PANEL** button that returns to the landing page.

On a phone, the admin panel collapses to a **burger menu** (top-left) that slides
out the navigation; on desktop the sidebar is always visible.

### Install it on your phone (app mode)

HOSPO OPS is a PWA — you can add it to the home screen and it opens full-screen,
with no browser bars, like a native app:

- **iPhone (Safari):** open the app URL, tap **Share → Add to Home Screen → Add**.
- **Android (Chrome):** tap the **⋮** menu → **Install app** / **Add to Home Screen**.

Launch it from the home-screen icon from then on. The status bar is black to
match the app, and the bottom bars keep clear of the iPhone home indicator.
This is the intended way to use the worker screens and the BEO/events builder
on the floor. Reach the app over your LAN (`http://<your-ip>:3000`) — an
`https://` URL is required for some PWA features on iOS.

### Dark & light themes

The app ships two themes and remembers your choice. Use the **LIGHT MODE /
DARK MODE** toggle in the admin sidebar footer (or the mobile top bar), and in the
worker hamburger menu. Dark is the default; the light theme uses white surfaces
with dark-blue accents and borders. The preference is stored per browser, so it
never flashes the wrong theme on load.

### Heavenly Help

The in-app help catalogue lives at **✕ HEAVENLY HELP** in the admin sidebar footer
(and as a dashboard tile for workers). It is searchable, split into admin and
worker audiences, and covers getting started through every hub. The content is
shipped with the app and re-synced on deploy, so it always matches the version
you are running — no per-venue setup.


---

## HOW IT ALL LINKS TOGETHER

HOSPO OPS is an **operational board**: one place that shows what's going on, with
the work and the knowledge that backs it linked together. The spine is:

```
Venue → Department → Section → tasks + training/SOPs/FAQs → completion → follow-up
```

- A **task** can be scoped venue-wide, to a department, to a section, or to one
  person. A staff member is linked to a task by *completing* it (tick / note /
  photo), which feeds the dashboard and the overdue tracker.
- Tasks and knowledge (SOPs, training, how-tos) bundle together per area so the
  guide is one tap from the task.
- **Sections** (bar / coffee / cabinet / floor under a department) and **follow-up
  triggers** are built: a missed or incorrectly-done task auto-assigns its training,
  and a task done by an untrained person prompts a manager to upskill
  (`/admin/execution?tab=followups`).

**See it live:** open **Admin → Setup & Config → Settings → STRUCTURE**
(`/admin/settings?tab=structure`). The **TREE** tab shows a collapsible tree of how
your venues, departments, staff, tasks and training are linked; the **MAP** tab is an
interactive link graph for mapping out workflows — click any node to trace how lists
talk to tasks and training/SOP.

The full model and the build plan are documented in
[`ECOSYSTEM.md`](./ECOSYSTEM.md).

### FLOOR PLANNER

The floor planner is a full inventory-aware spatial planning engine built on PixiJS v7.
Go to **Admin → Floor Plan** to create a to-scale venue layout with walls, fixtures, and
permanent structures (the base plan). Features: zoom/pan (wheel, Space-drag and PAN),
zoom-to-fit/selection, multi-select, zone drawing with polygon vertex handles, per-corner
rounding, unified chair footprints, section assignment, capacities, drag/resize/rotate
handles, duplicate/copy-paste, inline rename/table number, context menus, undo/redo.

**Layered Setups:** Once a base plan exists, use the SETUP dropdown to create event-specific
furniture layouts (e.g. "WEDDING RECEPTION", "CONFERENCE"). Each setup can have its own table
arrangement, saved independently from the base plan. Switch between setups in the toolbar.

**Table Profiles & BOM:** Define table types at **Admin → OPS HUB → INVENTORY & STOCKTAKE → INVENTORY → TABLES**. Each profile has
dimensions, colour, seat count, seating density (cm per chair), head chair caps, and a Bill of
Materials (BOM) — linking to inventory items with per-chair or per-table quantities. Physical
table numbers (e.g. "20", "21") are managed via tag input and auto-assigned on placement.

**Two-layer editing:** The base plan (walls, fixtures, section zones) and the movable tables
live on separate layers. Pick a setup from the SETUP dropdown and the base plan **dims and
locks** so you only move furniture. Deselect the setup to edit the base plan again.
Rubber-band lasso selection works across the canvas.

**Direct-manipulation tables:** Tables are created and managed from the **inventory module**
(`/admin/ops?tab=inventory&sub=inventory` → TABLES category). Select a table on the canvas to **rotate via a drag
handle** (or the preset angle buttons) and set chairs by **clicking the table's edges** —
left-click adds a chair to that side, right-click removes one, up to the profile's capacity
and head-of-table caps. Delete key or the panel button removes tables.

**Snap + join on demand (banquet joinery):** Drag a table near a same-furniture neighbour and it
**snaps flush** with a clear highlight preview (the snap range scales with zoom so it stays
reachable at any zoom). Snapping alone never joins: hold **Shift** while dropping or press
**GROUP** with tables selected to join them. GROUP also **auto-arranges** the tables into a neat
joined run or block and redistributes chairs **evenly around the exposed perimeter**, respecting
head-of-table constraints (no cramming chairs on short sides). Multi-select and grouped drags move
the whole selection live, a group can be rotated as one unit around its centroid, and GROUP /
UNGROUP are undoable. Grouped tables render a single merged outline with derived chairs on both
the admin canvas and the read-only worker floor plan (single-member groups keep their normal
per-table chairs).

**Live per-area totals:** Each section zone shows a running `N TBL · M PAX` badge, and the setup
toolbar shows the grand total — both update as you drag tables in and out. A table auto-tags to
the zone its centre lands in.

**Inventory Totals + Table-Top Preview:** The right panel INVENTORY TOTALS updates live as
tables are placed, moved or removed — every required BOM item (per-chair × seats, per-table ×
tables, using the same grouped-table chair rules as the canvas) shows required / available with
shortages highlighted in red. Selecting a single table shows a to-scale TABLE TOP preview of its
chairs, place settings and centre items; the furniture editor shows the same preview with chairs
drawn to their real footprint. Positions are auto-arranged from the BOM `perChair` flag — no
stored positions or schema change.

**Worker View:** Staff see floor plans at **Menu → Floor Plan** with a read-only PixiJS
canvas. A setup switcher dropdown (alongside the view switcher) lets them switch between
event layouts. Assigned table numbers display as labels. Calendar events can link to setups.

**API:** routes for TableProfile CRUD, FloorPlanSetup CRUD, SetupItem bulk save, TableGroup
management, SectionBoundary CRUD, and worker setup views.

### BUDGET SPLITTER

The app includes a weighted, multi-category monthly budget tool. Go to **Admin → Performance → Budget**

**Landing page** (`/admin/budget`) shows a 12-month grid — click any month to open its
full editor at `/admin/budget/[year]/[month]`.

**Setup**: Enter a **Total Budget ($)** for the month. The **REVENUE** category is
pre-filled at 100% of the total. Add breakdowns (e.g. BEVERAGE 21%, FOOD 30%) under
REVENUE — each links to a department (or `VENUE` for venue-wide expenses like admin/rent).
A read-only **REMAINDER** row auto-computes the unallocated percentage. Breakdowns are
department-level splits of the daily revenue, not peers of the total.

**Daily Weighting**: Set a MON-SUN percentage profile (must sum to 100%) — e.g. FRI=25%,
SAT=25%, MON=5%. This drives how the monthly REVENUE distributes across working days.

Click **GENERATE GRID** to compute the daily allocations. The grid shows weeks as card
boxes with each day's REVENUE amount, a free-text day label (e.g. `CHRISTMAS DAY —
CLOSED`) and an inline breakdown of department splits (read-only). **CLOSED** marks a
day non-working — its share is re-spread across the open days by weekday weight and the
day carries $0. Type a custom amount in a day's **pin** field (blank = **AUTO**) to
override just that day; pinned amounts are kept exactly (no $100 rounding). The
**SUMMARY** panel in the setup area shows live TARGET / ALLOCATED / VARIANCE stats that
update as you edit days.

The grid also shows **event counts by room** for each day (from the venue calendar),
with an expandable list of titles, times and pax, plus month totals by room, so busy
days can be weighted. Multi-day and all-day events are handled; soft-deleted events are
ignored.

If a month was saved by the old editor (custom per-day amounts before pins existed), a
banner offers **KEEP AS PINS** (turn each saved amount into an exact day pin) or
**REGENERATE** (replace them with the weight/pin-derived grid). Either choice is saved
immediately, so reopening the month never silently changes it. A month saved under the
old $500 grid shows the same banner on first open — REGENERATE applies the new $100
result, while KEEP AS PINS preserves the old amounts exactly.

**Sync breakdowns** across months: set up categories once, click **↻ SYNC BREAKDOWNS**
to copy them to all months in the venue. Percentages sync too. When browsing to a month
without a budget, the API auto-copies breakdowns from the most recent period that has them.

Automatic amounts are rounded to the nearest $100, including the post-rounding
residual, so every generated day is on the $100 grid. The math engine normalises
weekday weights against the open, unpinned days, then puts the $100-rounded remainder
on the highest-weight open day; the month therefore lands on the nearest $100 to the
target. Pins stay exact (cents included): when the target is not a multiple of $100, or
a pin carries cents, the real difference is shown as the SUMMARY **VARIANCE** (within
±$50 plus any pin cents) instead of being forced into an odd day. If the pinned days
alone exceed the budget, the overspend is shown as a warning, never silently scaled
down.


The app includes a full inventory management system. Go to **Admin → OPS HUB → INVENTORY & STOCKTAKE** to create
categories (7 built-in + custom per venue) and items with par levels. Furniture items are
linked to Table Profiles via BOM (Bill of Materials) — each table type defines which
inventory items it requires and in what quantities (defined in the INVENTORY tab's TABLES
category). **Admin → OPS HUB → INVENTORY & STOCKTAKE → STOCKTAKE** creates stock counts,
assigns them to a role or staff member, and tracks variance on sign-off. Staff complete
stocktakes on their phone at **Menu → Stocktake** with a scrollable count list. The dashboard
shows par level alerts for items below threshold. The **STOCK** tab in the inventory page
shows a hierarchy tree (Section → Table → Inventory Items).

**Barcodes & worker scan lookup.** Edit an inventory item to view, add or remove its
barcodes (for example EACH and CASE codes). Codes are stored as strings with leading zeros
kept, a 12-digit numeric UPC-A is stored as its 13-digit GTIN-13 equivalent, and a code is
unique per venue. On the worker app the **INVENTORY** tile (`worker.inventory.view`, plus
`worker.inventory.edit` to add/remove barcodes and link unknown codes) opens
`/w/inventory`: scan with the camera on HTTPS, or capture a photo / type the code on plain
HTTP, search the venue's products and open a product detail with barcodes, storage
locations, recipes, menu items / how to serve and a where-used summary. A known code opens
the matched product; an unknown code shows **NOT FOUND** with the scanned code and, for a
worker with edit permission, a **LINK TO PRODUCT** picker.

**Suppliers** live under **Ops → Inventory & Stocktake → SUPPLIERS** (and link from supplier
pickers across purchasing, invoice import, inventory, deliveries and food-safety
forms). Each supplier can carry ordering/delivery days, minimum spend/qty,
freight terms, a rep, **lead time** in days (0 = same day), a **delivery window**
(start/end time), **delivery method**, an **order cut-off** day + time, and the
**ordering methods** used (HOSPO app, other app, email, text, portal, phone) with
an optional non-secret ordering link/notes. Master groups group suppliers for the
admin directory, PDF supplier list and worker cards; portal credentials are
handled separately and are never stored on the supplier terms fields.

**Supplier ordering accounts** live in the **ORDERING ACCOUNTS** panel on the
selected supplier under **Ops → Inventory & Stocktake → SUPPLIERS**. Each supplier can have several
accounts (label, portal URL, username, password, notes). Passwords are
encrypted at rest with the existing `encryptSecret` AES-256-GCM envelope and are
write-only: leaving the password blank on edit keeps the existing one, and
**CLEAR PASSWORD** removes it. Lists expose `hasPassword` only and never return
the ciphertext; ordinary `ops.inventory.view` sees labels + `has*` flags only.
URL/username/notes, account CRUD and password reveal require the dedicated
`ops.inventory.credentials` grant (OWNER has it; other presets and full managers
do not inherit it). **REVEAL** and **COPY PASSWORD** both call the reveal
endpoint, which writes an append-only `SupplierCredentialReveal` audit row
(actor, timestamp, account) before returning the password with
`Cache-Control: no-store`. Rotating `PARKING_SECRET_KEY` (or `NEXTAUTH_SECRET`
when that is used as the key) makes stored supplier passwords unrevealable —
re-enter them via an edit. Ordering accounts are never included in the supplier
PDF, worker supplier cards, emails, logs or supplier API payloads, and deleting
a supplier also soft-deletes its accounts.

**Supplier delivery exceptions** live in the **DELIVERY EXCEPTIONS** panel on the
selected supplier (and on the admin Calendar's optional **SUPPLIER DELIVERIES**
overlay). Each exception is one supplier + date: **NO DELIVERY** (optionally moved
to a replacement date), **SPECIAL DELIVERY**, or **CHANGED TIME** with a window
(`HH:mm`–`HH:mm`). One exception per supplier per date, soft-deleted so the regular
weekly delivery pattern resumes. Public holidays (national + venue `PublicHoliday`
rows) can be applied explicitly per supplier as NO DELIVERY suggestions — nothing
is auto-suppressed — and a supplier `.ics` notice can be pasted or uploaded for a
preview before committing. On `/admin/calendar` (with `ops.inventory.view`) the
toggle shows weekly delivery days and exceptions as clickable chips: click a
delivery to move it, change its time or mark no delivery; click a day's
`+ SPECIAL DELIVERY` to add one or `REVERT TO REGULAR` to delete an exception.

**Supplier portal link** lives in the **SUPPLIER PORTAL** panel on the selected
supplier. **GENERATE LINK** mints a private, no-login, read-only dashboard at
`/s/<token>`; **REGENERATE** rotates the link (the old one stops working),
**REVOKE** disables it, and **PREVIEW** opens the same dashboard from the admin
side at any time. Only the sha256 hash of the token is stored on the supplier
(`portalShareTokenHash`, plus `portalShareEnabled` / `portalShareCreatedAt`), so
the full link is shown once and must be copied (or regenerated) — admin supplier
payloads expose only `portalEnabled` / `portalSharedAt`. The public dashboard is
an explicit whitelist scoped to that supplier and venue: supplier contact +
rep, ordering/delivery terms and weekly schedule, upcoming delivery exceptions
(date/kind/time only), purchase orders in `SENT` / `PARTIALLY_RECEIVED` /
`RECEIVED` status (lines, prices and totals), received delivery history
(items only), and the drop-off guide card when the assigned `SUPPLIER_INFO`
guide is published and shared. Supplier private notes, the token hash, ordering
accounts/credentials, certificates, PO notes, delivery temperatures/verdicts/
photos/staff and other suppliers/venues are never included. The public API
(`GET /api/public/suppliers/[token]`) and preview
(`GET /api/admin/suppliers/[id]/portal-preview`) are `no-store`; invalid,
disabled, revoked, deleted or inactive links 404. Link mutations require
`ops.inventory.edit`; preview requires `ops.inventory.view`.

### UNITS OF MEASURE — VOLUME ↔ WEIGHT ↔ COUNT

Every unit of measure knows its dimension (**VOLUME** / **MASS** / **COUNT**) and converts
to a canonical base (mL / g / ea) — CUP = 250 mL, TABLESPOON = 20 mL, TEASPOON = 5 mL,
OUNCE = 28.35 g, POUND = 453.6 g and so on. An ingredient can carry a **density**
(grams per mL) and a **per-unit weight** (1 egg ≈ 50 g), so the software can answer
*"how many grams is 1 cup of flour?"* — per ingredient, not per unit (1 cup flour ≈ 132 g,
1 cup sugar ≈ 211 g).

**The units themselves** are edited under **Ops → Inventory & Stocktake → UNITS OF MEASURE**
(built-ins are pre-seeded and cannot be deleted; venue units can be added, edited and removed).

**Setting it up is easy:**
- **Admin → OPS HUB → INVENTORY & STOCKTAKE → edit an item → DENSITY** box: type a density (G/ML), or the friendlier
  **"1 CUP = ___ G"** (e.g. 132) and the g/mL is computed for you, or **1 UNIT = ___ G**.
- Typing a name auto-suggests the built-in library (86 known ingredients — FLOUR - 00,
  FLOUR - SELF RAISING, sugars, dairy, oils, produce...): click **APPLY DENSITY?** and it
  fills itself. **FROM LIBRARY** opens the searchable list; venues can save their own
  items as references.
- **HELP ME FIND OUT** opens a copy-paste prompt customised for the item — paste it into
  any LLM, paste the answer back, and the density is filled in automatically.

**On the Recipes page** (**Admin → OPS HUB → MENU & SERVICES → RECIPES**) the INGREDIENTS list has a **VOLUME / WEIGHT** switch — flip to
WEIGHT and every line shows its gram equivalent (e.g. "×2 CUP · ≈ 264 G"). Changing a
line's unit auto-converts the quantity, so the recipe stays the same physically. Recipe
explosions (inventory deduction) now sum in grams whenever the item has density data,
so a recipe using both 1 CUP and 500 G of the same item adds correctly.

**PANTRY BIBLE.** The known-ingredient library lives in its own **PANTRY BIBLE**
tab (OPS HUB → INVENTORY & STOCKTAKE → PANTRY BIBLE) — searchable, every reference
showing a `BUILT-IN` or `CUSTOM` badge, and every regular stock item tagged
`CUSTOM`. Pantry references are **usable as recipe ingredients**: the recipe editor's
ingredient search has a PANTRY BIBLE group, and pantry lines show a gold badge in the
recipe. They carry density/unit-weight knowledge but no stock, so they never count
toward inventory deduction.

### STAFF CLOCKS, ROSTER & NZ PAYROLL

Three **Roster & Pay** pages (**Admin → Team & Execution → Roster & Pay**) cover the
staff-cost workflow end to end:

**Staff Clocks** (`/admin/team?tab=clocks`) - a per-day table of every clock-in/out session:
TEAM MEMBER, ROLE, WHEN IN/OUT, BREAKS, TIME WORKED and RATE. Sessions arrive as
**PENDING** and are **APPROVED / REJECTED** by a manager; only APPROVED, closed
sessions count toward payroll. SHOW DELETED CLOCKS, VIEW EDITS (audit trail of every
change), + ADD CLOCK for manual entries, and the same date navigation as Orders.
Completed clocks can be **TRANSFERRED** to another linked venue with `team.clocks.transfer`
(a live shared-SwiftPOS-family link or a live staff-sharing pair for that person; a
SwiftPOS receiver only needs its master sharing gate on and the source link — its own
SWIFTPOS switch is outbound-only and not required to receive; the
manager needs access and the grant at both venues). The Role select defaults to the
destination role re-resolved from that venue's roster/rates and can be overridden with
any active destination role (old and new role/rates are previewed with hidden pay
stripped, and a role the person does not hold warns **PAYS BASE RATE**),
APPROVED/REJECTED sessions reset to PENDING for the destination manager to re-approve,
inactive/deleted destinations, no staff access, duplicate SwiftPOS keys, closed/paid pay
periods, ADMIN_ONLY/deleted staff and cross-family SwiftPOS moves are blocked with clear
409s, and the move is audited in VIEW EDITS as VENUE / POSITION / APPROVAL STATUS /
TRANSFER REASON rows (SwiftPOS location snapshot and staff, times, breaks, notes and
vendor id stay unchanged; transfer back is a second audited transfer).

Before payroll, **EDIT CLOCK** (`team.clocks.manual`) can also change a clock's **ROLE**
(any active position at the clock's venue, same rate preview and **PAYS BASE RATE**
warning, approval status kept, audited as a POSITION row) and, on SwiftPOS clocks, its
**SwiftPOS location snapshot** (audited SWIFT POS LOCATION / SWIFT POS LOCATION NAME
rows; it never changes the paid venue, source or SwiftPOS clock id and is never written
to SwiftPOS — another shared-family venue's location is refused 409 if that venue
already has the same SwiftPOS clock key, and the audited edit makes re-import skip the
clock). Closed/paid pay periods block every clock edit — times, breaks, note, role and
SwiftPOS location — with 409 PAY PERIOD CLOSED; **+ ADD CLOCK** stays roster-resolved.
The ROLE column shows the clock's own role (falling back to the staff member's first
role). Each row also shows an advisory roster comparison against
PUBLISHED shifts at this venue and its linked venues (never blocking clock-in, approval
or edits, ADMIN_ONLY suppressed, ±30-minute grace): **NOT ROSTERED**,
**SCHEDULED AT <VENUE>** or **OUTSIDE ROSTERED HOURS** badge, a `ROSTERED: ...` line of
what they were scheduled for (venue, time, role) or `ROSTERED: NONE`, and an
**EXCEPTIONS** filter.

**Roster Editor** (`/admin/team?tab=roster`) — a staff × 7-day grid of coloured shift blocks
(time range + role/tag). DAY/WEEK view, filter by role, search, `< TODAY >` navigation,
PRINT (A4 PDF), fullscreen, and a PUBLISH/DRAFT status — workers only see **PUBLISHED**
shifts on their phone. The footer shows TOTAL COST, BUDGETED SALES (from the Budget
module's daily REVENUE allocations), STAFFING RATIO and TOTAL PAID HOURS; ANALYZE and
VISUALIZE open per-role and per-day breakdowns. Approved time-off requests visibly
block day cells so nobody gets rostered onto their day off.

Every shift block has a small **drag-copy handle** in its corner — drag it across days
(or down onto other staff) to repeat the shift in one gesture — and the block itself can
be **dragged onto another person or day** to move it. New shifts default the role to the
person's main position. Workers set their availability from their phone, and a
configurable **weekly request deadline** (Settings → General → Roster Availability) can
flip changes made after the deadline into manager requests instead of auto-approving.

**Payroll** (`/admin/team?tab=payroll`) — create pay periods (weekly / fortnightly / monthly),
then **CLOSE PERIOD** runs the built-in NZ statutory engine over approved clocks:
PAYE income tax (progressive brackets, tax-code aware M/S/SB/SH/ST/CAE + student loan
variants), ACC earner levy, KiwiSaver (employee 3–10% + employer contribution), student
loan repayments, **8% holiday pay for casuals** (paid out each period) vs **annual leave
accrual** for permanent staff, **public holidays at 1.5× with an alternative day
(day-in-lieu) ledger**, a minimum-wage floor, and optional contractual overtime.
Per-staff PAYSLIP breakdowns, CSV export, a seeded national public-holiday list
(editable per venue), and a SETTINGS tab — all statutory rates are configurable because
they change annually.

**Workers** clock in/out and take BREAK/BACK breaks from their phone; clocked break
minutes deduct from paid time, and the payroll engine splits them into paid rest
(10-min) vs unpaid meal (30-min) breaks per NZ entitlement.

**Hidden pay** — a staff member can be marked **HIDE PAY** in the Staff editor (ADMIN or
an explicit **TEAM → PAYROLL → VIEW HIDDEN PAY** (`team.payroll.viewhidden`) grant; a plain
manager, even an unrestricted one, does not see hidden pay). Their rate, per-position
overrides and derived per-person figures are stripped from staff, roster (hours only, and
the roster PDF omits their cost), clocks staff meta, LIVE STAFF and payroll (individual
amounts, payslips and rate hidden; period totals stay real), while every aggregate total
(labour cost, staffing ratio, SPLH, labour %, meeting metrics, payroll period totals) still
uses the real rate. Role default pay rates stay visible as configuration; saving other
fields as an unauthorised editor never wipes the stored rates.

### STAFF LICENCE REGISTER

**Team → LICENCES** (`/admin/team?tab=licences`) records each person's certificates
(type catalogue, licence number preserved exactly as printed, issue/expiry dates,
notes and a private certificate PDF). Expiry status is judged against the venue-local
day (EXPIRED / EXPIRES TODAY / EXPIRING / VALID / NO EXPIRY), with person/type/status
filters and EXPIRING-SOONEST ordering; expiries also appear on the admin calendar and
the dashboard ATTENTION line. Records are person-owned and visible at every venue the
person works at, but only the recording venue can edit or delete them.

- **PDF extraction** — picking a certificate PDF in **+ NEW LICENCE** extracts the
  text server-side (offline `pdfjs-dist`, no OCR/no writes), parses licence number,
  issue/expiry dates (day-first), holder, type and issuing-authority hint, and
  prefills only still-empty fields after review (`READ FROM PDF — CHECK BEFORE
  SAVING`). Unmatched fields stay blank; SAVE LICENCE still creates the record.
- **Import** — **⬆ IMPORT** opens the shared copy-paste LLM importer (JSON, fenced
  JSON or Markdown table). Imports only create new rows; unknown/ambiguous staff or
  licence types and duplicates are skipped as row errors (never invented).
- **PDF report** — **⬇ PDF** downloads the current filtered register as an A4
  multi-page PDF (venue header, generated date, filters, status-tinted rows,
  page-numbered footer); capped at 1000 rows with a truncation notice.
- **DLC / police email template** — a licence's **EMAIL TEMPLATE** action builds a
  copyable DLC or POLICE subject/body and `mailto:` link from the licence + venue
  details. Recipient addresses and the venue alcohol toggle are configured in
  **Settings → GENERAL → ALCOHOL / LICENSING** (`Venue.sellsAlcohol`,
  `Venue.dlcNotificationEmail` / `policeNotificationEmail`, plus the council form
  `alcoholContactPhone` / `alcoholContactFax` / `alcoholSignatoryName` /
  `alcoholSignatoryPosition`; blank clears, malformed email rejects). Nothing is
  sent automatically.
- **Venue liquor licence** — the **VENUE LICENCE** section at the top of Team →
  LICENCES records the venue-wide licence under the Sale and Supply of Alcohol
  Act 2012 (`VenueLicence`, recording-venue only — never person-shared). The
  four types are `ON-LICENCE`, `OFF-LICENCE`, `CLUB LICENCE` and `SPECIAL
  LICENCE`; a renewal is a new row, expiry is optional (NO EXPIRY), and the
  fixed reminder window is 30 days. Each row holds number, licensee, premises
  name/address, issue/expiry dates, notes and a private PDF served only by the
  session-gated file route. With **SELLS ALCOHOL** off the section shows
  `ALCOHOL LICENCE TRACKING IS OFF — TURN ON IN SETTINGS` and keeps existing
  history (expiry lines still show on the calendar). Venue licence expiries share
  the calendar licence lane (`kind: 'VENUE'`, `&venueLicence=<id>` deep link);
  the register PDF report adds a venue-licence block with a per-type summary and
  supports a `venueLicenceType` filter/facet.

- **Duty manager changes** — the **DUTY MANAGERS / CHANGES** section on Team →
  LICENCES records Notice of Management Change events under the Sale and Supply of
  Alcohol Act 2012 (`DutyManagerChange`: new certificate holder, temporary manager
  s.229, acting manager s.230, termination) with effective dates, who they are
  replacing, reason, certificate number/expiry snapshot, optional linked licence
  and notes. Current duty-manager appointments and employment state are derived
  from the change history (the latest termination closes the appointment; a
  temporary/acting period past its end date reads PERIOD ENDED). Each change
  tracks the DLC and NZ Police notifications separately (`ManagerChangeNotification`
  — when, who, method, email reference, note; one row per change + recipient,
  revived on re-notify) with outstanding/overdue badges, an outstanding/overdue
  filter, the **2-working-day deadline** from the effective date (weekends and
  `PublicHoliday` rows skipped), a copyable DLC/POLICE email template (venue
  notification emails with council/police form-footer defaults, `mailto:` link,
  no automatic send), a **DOWNLOAD COUNCIL FORM** action and a dashboard
  ATTENTION line. The council form is the prefilled 2019 Auckland Council Notice
  of Management Change PDF (`GET /api/admin/manager-changes/[id]/notice.pdf`,
  `Cache-Control: private, no-store`, inline or attachment): header details come
  from the current `VenueLicence` plus the venue's contact phone/fax and
  signatory name/position (Settings → GENERAL → ALCOHOL / LICENSING), the chosen
  section is ticked, and Signature/Date are left blank for hand-signing. Missing
  required fields return 422 with the list (`MISSING FORM FIELDS`). The template
  is committed sanitised (`apps/web/content/forms/notice-management-change.pdf`,
  no prefilled annotations); nothing is stored or uploaded, and the downloaded
  form must be attached to the email manually (no SMTP/auto-attach). Date of birth
  and residential address are server-only private fields returned only by the
  edit-gated detail endpoint and read again server-side for the temporary/acting
  form sections (never in list payloads, the email or the PDF filename); deleting
  a change soft-deletes its notification rows too.

`Venue.dlcNotificationEmail`, `Venue.policeNotificationEmail`,
`Venue.sellsAlcohol`, `Venue.alcoholContactPhone`, `Venue.alcoholContactFax`,
`Venue.alcoholSignatoryName`, `Venue.alcoholSignatoryPosition` plus the
`VenueLicence` table are additive (`prisma db push` only; no backfill).
`DutyManagerChange` and `ManagerChangeNotification` (#418) are additive too (no
backfill).

### FOOD HEALTH & SAFETY (COMPLIANCE HUB)

A Chomp-style H&S area (**Admin → Compliance → Food Safety**, `/admin/compliance`)
covering NZ GFMP tasks and the NZ MPI **Simply Safe & Suitable (SSS)** record
blanks. Reading tasks (fridge/freezer temperatures, cooking/cooling checks, probe
calibration, cleaning and pest control) remain shared **Tasks** on the worker
floor list; the seven hub tabs are TASKS · DELIVERIES · RECORDS · PROVEN
METHODS · SUPPLIER CERTS · ALERTS · LOGGERS. NZ GFMP defaults are seeded
(fridge ≤ 5°C, freezer ≤ −18°C, hot hold ≥ 60°C, cook ≥ 75°C…), with each check
having a **PASS band** and a wider **critical danger band**.

- **TASKS** — the Task Manager: a health widget (TASKS PROVED / TASKS WITH ALERTS),
  ACTIVE · DRAFT · ARCHIVED tabs, TABLE/GRID views, tasks grouped into
  **FOOD / EQUIPMENT / TEAM / FACILITY** categories, `PASS: 3/3` badges from the
  last 7 days, and a form with one-click GFMP presets plus a product/equipment
  search that pre-fills the right temperature band from how the item is stored
  (chilled / frozen / ambient).
- **DELIVERIES** — record supplier receipts: vehicle temperature plus a per-product
  temperature check on every line. Chilled goods must arrive ≤ 5°C, frozen ≤ −18°C
  (set per product under **Inventory**); failing lines can be rejected and
  automatically raise an alert. Workers record deliveries from their phone at
  `/w/deliveries`; the screen also shows read-only supplier cards grouped by
  active master group (terms, plus contact/rep details only when the Worker
  Profile holds `worker.deliveries.contacts`; notes are never exposed).
- **RECORDS** — every SSS record blank as a digital record type (opening/closing
  checks, fridge/freezer temperatures, manual delivery notes, cooking/reheating/
  cooling checks, rice pH, water activity, acid control, hot smoking, transport,
  cleaning/maintenance, thermometer calibration, training, staff sickness,
  incidents, complaints, traceability, selling to other businesses, allergens,
  pest checks, water tests, recalls, plus the specialist sushi/duck/doner/
  sous-vide/biltong methods). Pick a type and the form renders its template
  fields; critical-limit verdicts are computed live and stored on save, and FAIL
  records raise a `RECORD_FAIL` alert (best-effort) that is CRITICAL — with a
  pinned URGENT venue notice — when past the danger limit (fridge > 10°C, freezer
  > −12°C, cook/reheat below 60°C, sous-vide below pasteurisation temperature,
  failed thermometer calibration, badly hot delivery). Filter by category/
  type/date/result, add a manual delivery note from DELIVERIES, import historical
  records/suppliers/certificates/methods through the shared ImportModal
  (MD/LLM prompt → preview → commit), and download a printable **FULL REPORT**,
  one PDF per category, or a **CSV / JSON** export
  (`GET /api/admin/food-safety/report/export?format=csv|json&scope=…`, same
  date range and supplier gating as the PDF; CSV is a flat table per scope with
  a UTF-8 BOM and spreadsheet-formula guard, capped at 250 rows per section;
  JSON is the pretty-printed full report model with timezone and ISO certificate
  dates).
- **WORKER PHONE SCREEN** — turn on **Settings → GENERAL → WORKER FOOD SAFETY**
  (off by default) to show a **FOOD SAFETY** tile in the worker app that opens
  `/w/food-safety`. Staff pick from the fixed floor allow-list (fridge/chiller
  temperature, opening check, closing check, daily cleaning task, trusted
  supplier delivery note, staff sickness, thermometer calibration, incident),
  see the live PASS/FAIL verdict and save; the recent list shows result badges
  and who recorded it. A FRIDGE / CHILLER TEMPERATURE CHECK opens with the
  chilled default preselected (4.5 °C) and a quick temperature picker — chips
  from 0 to 10 °C in 0.5 °C steps, minus/plus step buttons and the numeric
  input as a free-typing fallback (any value, even off-step, still saves and
  the verdict is unchanged). Choosing FREEZER swaps the picker to the fixed
  -25 to -15 °C band (default -18 °C) and only swaps an untouched default.
  **Settings → GENERAL → FOOD SAFETY TEMPERATURE** changes the chilled default,
  min, max and step; the worker GET returns the resolved picker block and the
  default is never prefilled on an edit. Venue and actor always come from the
  worker session, FAIL
  raises the same RECORD_FAIL alert (CRITICAL plus a pinned URGENT notice past
  the danger limit), and only those eight types ever reach the phone. No PROOF
  RUN, edit or delete on the phone. Turning the setting off hides the tile and
  refuses worker saves without deleting records.
- **PROVEN METHODS** — attach a method to a dish and prove it with 3 consecutive
  PASS proof runs; a FAIL resets the progress to 0/3. Once proven, one PASS batch
  check is due every 7 days. Methods can be created/edited, batch-checked with a
  pre-linked record, and their proof badges show on Menu Items. A **PDF / CSV /
  JSON** export covers the proven methods scope.
- **SUPPLIER CERTS** — supplier registrations and certificates with expiry
  tracking (EXPIRED / EXPIRES TODAY / EXPIRING / VALID / NO EXPIRY), private PDF
  or image storage (25 MB, served only to signed-in staff), a supplier register
  summary, **MPI LOOKUP** searching the MPI Food Importer and FCP/NP public
  registers (multi-select adds one certificate per registration; importer
  expiry comes from the results row while FCP/NP expiry is read from the parent
  registration detail and shown as NO EXPIRY LISTED / saved without one when
  that detail is unavailable; read-only — each register shows its status and
  last success/failure diagnostics in memory, a genuine empty search shows NO
  MATCHES while an unexpected page shows a clear error and is never cached),
  and a **PDF / CSV / JSON** export (`scope=suppliers`, one CSV row per
  certificate with supplier contact columns). The same FOOD SAFETY CERTIFICATES
  panel is embedded against each supplier under **Ops → Inventory & Stocktake → SUPPLIERS** (no
  export buttons there).
- **ALERTS** — every out-of-range reading, failed delivery line or FAIL
  food-safety record becomes an alert (WARNING or CRITICAL). CRITICAL readings
  also post an URGENT notice to the floor. Managers resolve alerts with a note.
- **LOGGERS** — reserved for the upcoming sensor phase (ESP32 fridge/freezer
  loggers with automatic min/max per day).

Out-of-range readings are raised automatically when a worker logs the number on
their phone — the verdict is computed on the server, so nothing can be silently
recorded as a pass. The RECORDS tab also carries a **RECALL WATCH** panel that
cross-checks suppliers, inventory and menu items against the live MPI
recalled-food-products list (read-only — the MPI list is the authority) and links
to the MPI registers and the Australia NZ Food Standards Code. Matches are
labelled BRAND or PRODUCT (a generic single-word match is flagged LOW
CONFIDENCE, kept listed for review); an unexpected page, bot challenge or
layout change shows an amber warning with 0 recalls instead of a green
all-clear, and is never cached. See Heavenly Help → **MPI RECALLS & REGISTER
LOOKUP** for the full guide. Each add/edit
record form shows curated Food Standards Code guidance links from
foodstandards.gov.au for the selected type under its description, and the
RESOURCES block adds a **FOOD STANDARDS CODE - GUIDANCE ONLY** group covering
labelling, allergen labelling, food additives, microbiological limits and Code
legislation — guidance only; the Code and your verifier are the authority.

---

### BEO / EVENTS PLANNER

Plan a banquet event end to end under **EVENTS → BEO Planner**
(`/admin/events`).

- **Build it from blocks.** An event is a header (date, times, guests, dining
  style, contact, menu, layout, deposit) plus a body of blocks you drag in from
  the library on the right — customer details, menu selection, drinks, dining
  style, dietary requirements, room setup, run sheet, staffing, vendors,
  transport, payment, notes and free text. Reorder, duplicate or remove them;
  each block has its own editor. The event links to the menus, menu items and
  floor-plan layouts you have already built.
- **Templates.** Save any event as a reusable package (**SAVE AS TEMPLATE**), or
  start a new event from a template under **TEMPLATES** — blocks, menu, layout,
  pax and style come across, then you make the final changes.
- **Live pricing.** Menu and drinks blocks are priced against your live menu
  items, so the event shows subtotal, deposit and balance as you build it.
- **Push to the floor.** **PUSH NOW** creates the booking, seats the party on
  the service's table plan (or the layout you chose) and raises the pre-order,
  all linked together.
- **Room occupancy.** A booking or BEO cannot be saved into a room that is
  already occupied. The check covers the room family (a combined room and its
  components, or a component and its combinations), and treats imported iVvy
  sessions/blockouts, live bookings and live BEOs as occupants. The ROOM BLOCKED
  panel names each blocker; an ADMIN may override with a reason, which is
  stamped on the record. Pushing a BEO re-checks; if the room is now blocked,
  the push only proceeds when the event already carries an override covering
  those blockers, and the booking inherits the stamp.
- **Room clash alerts.** An iVvy sync can still import a session or blockout
  that overlaps a live local booking or BEO. Nothing is cancelled or moved: the
  dashboard raises a **ROOM CLASHES** alert listing both records with links, and
  the calendar marks the imported row. Move/cancel the local booking (or let a
  later sync replace the iVvy event) and the alert clears; a clash whose time
  has passed stays until an admin **ACK**s it.
- **Share with the customer.** **SHARE** mints a private link (`/e/<token>`).
  The customer sees the room setup, menu and drinks, dining style, guest count,
  dietary needs, run sheet and pricing — but never your internal notes or
  staffing — and can **approve**, **sign off** or **request a change**. Requests
  land in the **REQUESTS** tab for you to accept or decline.
- **Print it.** Download the BEO as a PDF in three versions: **FULL** (the
  internal order), **CLIENT** (customer-safe) and **KITCHEN** (dietary first,
  run sheet and dish totals).
- **From the phone.** Managers (and staff granted EVENTS access under
  Staff → ACCESS) can build and edit events from the worker app at `/w/events`.

### SWIFTPOS INTEGRATION

HOSPO OPS can read a **SwiftPOS** feed through **SwiftDOSnet**, a separate local
service that mirrors the POS. It never talks to SwiftPOS directly, and the
base URL is validated as http/https only — the app will not accept a SQL Server
scheme or port. Setup, the contract split, the identity handshake and the
smoke-test runbook live in [SOP-SWIFTPOS.md](SOP-SWIFTPOS.md).

- **Settings → SWIFT POS** — set the SwiftDOSnet base URL. For a local Docker
  stack use `http://host.docker.internal:<port>`; `localhost` inside the app
  container is not the host.
- **Private transport** — the deployed path is **Tailscale (WireGuard-based)**
  with a venue-side API-only nginx filter; Cloudflare is prohibited (it
  terminates TLS at its edge and would see the bearer token and payload). The
  venue onboarding checklist — install, ACL tags, Windows firewall, filter,
  verification and rotation — is in [SOP-SWIFTPOS.md](SOP-SWIFTPOS.md) §8.
- **Connection check** - `GET/POST /api/admin/swiftpos/health` verifies the
  target is SwiftDOSnet (`/api/version`) and that `/api/lookups` answers, then
  caches the result on the venue. The Settings strip shows the identity, lookups
  counts, `/api/health` detail (falling back to `/api/status?limit=1`, or
  `HEALTH: NOT AVAILABLE`) and `LAST CHECKED`, with TEST CONNECTION (tests the
  saved URL). A missing `/api/version` is an amber warning for older builds; a
  wrong service or version blocks the data routes. A daily 04:00 check (app
  `DEFAULT_TIMEZONE`) refreshes it, and the dashboard ATTENTION widget warns
  when the last check failed or is older than 36 hours.
- **Authentication** — Settings → SWIFT POS stores the SwiftDOSnet bearer token
  (write-only, AES-256-GCM encrypted, masked `****1234`). `AUTH MODE` is `NONE`
  or `TOKEN`; saving a new token overwrites the old one, leaving the field blank
  keeps it, and **CLEAR TOKEN** removes it. Every call carries
  `Authorization: Bearer <token>`; a rejected token shows
  `AUTH FAILED — CHECK THE SWIFTPOS TOKEN` on health, sales, covers, staff, menu
  links and dockets (dockets pause their 30 s refresh). Rotation uses two vendor
  tokens (`hhh-a` / `hhh-b`) — see [SOP-SWIFTPOS.md](SOP-SWIFTPOS.md) §5.
- **Sharing the connection between venues** — **Settings → SHARING** enables the
  **SWIFTPOS** scope on the source venue (OFF by default for existing venues) and the
  receiving venue picks that source under **SWIFTPOS SOURCE**. Every SwiftPOS surface
  (health, sales, covers, dockets, menu links, staff sync, clocks, live staff,
  scheduled sales pull, dashboard widgets) then uses the source connection and its
  shared trading-day / pull-time / refresh / docket-refresh settings. The receiver
  only needs its master sharing gate on and the source link; its own **SWIFTPOS** scope
  switch is outbound-only and not required to receive. The receiver
  never receives the source token or masked hint, and its local data (menu links,
  clerk links, runs, docket states, timeclocks, health snapshot) stays local. Saving
  shared settings from either venue updates the shared source record. A broken share
  (source scope off, source inactive/deleted, sharing disabled, self-link or chained
  source) fails closed with a clear error; clearing the link always works.
  **Location ownership** uses each venue's `swiftPosLocationIds` (Settings → SWIFT POS
  → SALES → VENUE LOCATIONS) as the shared-family location → venue map: the shared
  family is the live owner plus linked receivers whose master sharing gate is on (the
  receiver's own SWIFTPOS scope is outbound-only and not required), and in a shared
  family a clock is imported only into the venue owning its SwiftPOS location (empty
  config claims nothing and warns), another venue's or an unmapped location is skipped
  and reported, two venues claiming one location conflict (save returns 409 naming
  the venue; existing conflicts are treated as ambiguous and not imported), a key
  already present at another venue is reported as `importedElsewhere` (never moved or
  deleted), and single (non-shared) venues behave exactly as before. Payroll includes
  shared operational staff in the receiving venue's pay run. Clocks stamp the
  additive `TimeClock.swiftPosLocationId` / `swiftPosLocationName` snapshot
  (`prisma db push` only).
- **SALES** — pull a date range and see matched/unmatched products plus the
  stock drawdown. Read-only; nothing is deducted. **Locations & terminals** can
  be multi-selected: each location/terminal combination is one POS call (max 16,
  4 at a time) merged by product code, with combined totals plus a per-call
  table. A failed combination is shown as partial and left out of the totals, and
  a report that hits the POS 1,000-row cap or a range wider than 31 days is never
  presented as complete. The venue sets its **trading-day start** (default 06:00)
  and **sales pull time** (default 06:05) per venue: blank dates use the current
  trading day instead of calendar today, and a scheduled morning pull fetches the
  just-closed trading day into `SwiftPosSalesRun` (one row per venue + day, the
  cached report and idempotency claim). A failed pull shows in dashboard
  ATTENTION and the SALES **LAST PULL** strip with a manual **RETRY** (no
  auto-retry; a crashed `RUNNING` row is reclaimed once). Vendor `from`/`to` are
  date-only, so HHH picks the day but cannot re-bucket 00:00–06:00 lines (see
  [SOP-SWIFTPOS.md](SOP-SWIFTPOS.md) §6).
- **COVERS** — guest covers from SwiftDOSnet `/api/analytics/covers` for a
  date range, grouped by day / month / day of week / hour / location / terminal /
  clerk, with optional location/terminal/clerk/table filters, an optional
  comparison window and a previous/delta table. Covers are a receipt-header
  fact (counter and takeaway receipts carry none); null ratios show as `—`.
- **Sales reports area / analytics under-count reconciliation (#541)** —
  **Performance → Sales** (`/admin/sales`) is the read-only SwiftPOS
  date-range reports area backed by `GET /api/admin/swiftpos/sales/report`
  (`ops.inventory.view`, strict venue scope, identity guard, ~60 s cache).
  Venue-trading-day date presets + custom range, groupBy over the vendor
  whitelist (`day`, `week`, `month`, `hour`, `dow`, `location`, `terminal`,
  `clerk`, `membertype`, `product`, `category`, `printgroup`, `media`),
  repeated `location=` chips (per-location fan-out, max 16 / 4 concurrent),
  summary cards (gross GST incl / net / GST / receipts / avg / qty), share-%
  table, inline-SVG chart, COMPLETE/PARTIAL/TRUNCATED + fetched caption,
  warnings, a **RECONCILE** view (day / location / tender-media totals from the
  same endpoint) and **HOW THESE NUMBERS WORK** caveats. Without an explicit
  `location=` filter every breakdown auto-scopes to the venue's configured
  SwiftPOS locations (per-location fan-out/merge), and the venue's master-group
  attribution map is sent to SwiftDOSnet (`attribute=<masterGroupId>:<locationId>`)
  so location, day/hour/week/month and every dimension count attributed
  locations; applying the map shows a caption and omits header adjustments,
  while an old SwiftDOSnet build fails soft to POS-location numbers with a
  visible not-applied note. Additive header
  adjustments from SwiftDOSnet #84 (`adjustments: { gross, net, gst }`, Tips
  Held + rounding; `totals.gross + adjustments.gross = receipt header /
  tender total`) display when present; older builds stay supported and say
  adjustments cannot be reconciled. The Dec 2026 backup audit proved the old
  vendor analytics under-count (1–20 Dec receipt headers $311,374.00 vs
  analytics $238,677.85, -23.35%) caused by dropped print-group-0 Events /
  paid modifiers, zero-qty negative lines and Tips Held; #84 (PR #86) fixed
  the predicate and added `adjustments` (unassigned print groups keyed `"0"`).
  Sold-time vs receipt-time bucketing, date-only trading-day bounds,
  largest-tender media attribution and configured/shared venue location rules
  are explained on the page and in [SOP-SWIFTPOS.md](SOP-SWIFTPOS.md) §6.
  Day breakdowns also compare **actual vs budget** (#625) for viewers with
  `performance.budget.view`: the daily table adds BUDGET / VARIANCE / ACHIEVED %
  columns (also RECONCILE → BY DAY), the day chart overlays a daily budget line,
  and a **BUDGET** view shows the range summary, full calendar day-by-day grid
  and chart. Budgets are live venue-wide REVENUE allocations read fresh from
  the local DB after the vendor cache (never cached with sales); closed days
  count $0.00, missing days show `—` and are excluded from the total, zero
  budget shows $0.00 with no achieved %, and a location filter or configured
  auto-scope shows `BUDGET IS VENUE-WIDE — NOT SPLIT BY SWIFT POS LOCATION`.
  Only GST-inclusive counted revenue gross (excluding header adjustments) is
  compared: the range actual is the vendor receipt-time total while day actuals
  are sold-time day rows. No permission returns `NO_ACCESS` with no amounts;
  non-day group-bys omit budget.
- **Dashboard sales by location / SALES REFRESH (MIN)** — the dashboard
  **SALES TODAY — BY LOCATION** widget shows today's SwiftPOS sales per POS
  location (gross GST inclusive, net, receipts, average) with client-side
  location chips saved per login. The venue sets **SALES REFRESH (MIN)** in
  Settings → SWIFT POS (default 5, 1–60 minutes); manual REFRESH bypasses the
  ~60 s server cache and the widget shows PARTIAL/TRUNCATED honestly. Hidden
  without `ops.inventory.view`. Both this widget and **SALES VS BUDGET** link
  to the reports area via **SALES REPORT →** (`/admin/sales`). Under ADMIN
  **ALL VENUES** the dashboard's
  SwiftPOS widgets (`SALES TODAY — BY LOCATION`, `SALES VS BUDGET`,
  `COVERS VS BOOKINGS`, `LIVE STAFF`) return a per-accessible-venue breakdown
  with a combined total strip instead of `SELECT A VENUE` — reusing the
  single-venue logic/caches per venue behind the venue-scoped grants, tagging
  `SHARED FROM <VENUE>` receiver rows and excluding them from the combined
  totals, naming `NO ACCESS — <VENUE>` / `UNAVAILABLE — <ERROR>` rows, applying
  the location filter to each venue, and omitting the hourly chart (select a
  venue for it). The location bar offers the union of the accessible venues'
  configured SwiftPOS locations under ALL VENUES.
- **Dashboard SALES VS BUDGET / service opening hours** — the pace widget
  (`GET /api/admin/swiftpos/sales/summary?pace=1`) paces today's budgeted
  revenue across the union of the day's active **Services** windows
  (`ServiceSlot` weekly rules + `ServiceException` closures/overrides):
  0% before the first open, frozen between services, 100% after the last
  close. It returns an additive `pace.openHours` block (`SERVICES` / `CLOSED` /
  `FALLBACK`); a configured closed day shows **CLOSED — NO SERVICE HOURS TODAY
  — NO PACE** (budget achievement still shown), and a venue with no services
  falls back to the 24-hour trading day with a link to Ops → Menu & Services →
  SERVICES. The trading-day date key/scheduled pull boundary stays
  `Venue.swiftPosTradingDayStart` (shown alongside services when they differ),
  the hourly chart shades the open hours, and vendor `from`/`to` reads stay
  date-only. Without an explicit `location=` filter the hourly and month-to-date
  day reads auto-scope to the venue's configured SwiftPOS locations (per-location
  fan-out/merge, budget stays venue-wide) and apply the venue's master-group
  attribution map (#552). No schema change. The widget links to the reports area
  (`SALES REPORT →` → `/admin/sales`), where #84 also reconciles header
  adjustments / tips.
- **PENDING SALES (today's items on open tables)** — the dashboard **SALES
  TODAY — BY LOCATION** widget shows a separate informational **PENDING SALES**
  block beneath the finalised gross/net/receipts/avg figures: **today's items
  across every currently open table**, read live from SwiftDOSnet's
  `kitchen-dockets` feed. Only line `value` (GST-inclusive) whose `addedAt`
  falls on the venue's current trading day counts — the trading day rolls over
  at `Venue.swiftPosTradingDayStart` (default **06:00**, in the venue
  timezone), so carry-over tabs opened days/weeks ago contribute only items
  added since that boundary and the figure resets to `$0` at the boundary.
  Reversal/void lines net on the day they occurred; tab-level discounts/rounding
  are not line-attributed (finalised sales can differ from today's pending —
  expected). It is never added to the finalised sales or budget figures and may
  still receive discounts; `SALES VS BUDGET` stays finalised-only. Pending
  sales are POS-location scoped only (same location scope as the widget, never
  master-group attributed) and the block fails soft on its own (with a
  stale/warning state from the `/api/health` table-tracking freshness check) so
  finalised totals still render. Expand the breakdown to see each table's
  label, POS location, opened time and **today's** value; split tickets at the
  same table are grouped. The 06:00 reset and saved trading-day start apply
  after the ~60 s raw-docket cache, so they take effect immediately without a
  vendor refetch. Settings → SWIFT POS → SALES → **PENDING SALES — EXCLUDED
  TABLE NUMBERS** stores a venue-wide, consumer-scoped list of SwiftPOS table
  numbers (`Venue.swiftPosExcludedTableNumbers`, additive `prisma db push`)
  such as staff tabs: excluded tables are left out of the headline PENDING
  SALES figure but shown separately in the breakdown with an `EXCLUDED` badge
  and excluded subtotal. `PUT /api/admin/venues/[id]` validates whole positive
  table numbers strictly (422 on bad input, deduped/sorted). Under ADMIN ALL
  VENUES each OK venue card has its own block plus a combined PENDING SALES
  total excluding `SHARED FROM` receivers. The dashboard **LIVE STAFF** widget
  also uses today's pending total to show a predicted **LABOUR % — INCL.
  UNCONFIRMED** beside **LABOUR % — CONFIRMED** (same trading-day window,
  location scope and excluded tables; hidden when the pending feed is stale,
  unknown or unavailable; no per-clerk SPLH change). No SwiftDOSnet change is
  required; `/api/health` freshness still flags a mirrored/stale snapshot.
- **Master group attribution** — Settings → SWIFT POS → SALES → **VENUE
  LOCATIONS** also has a **MASTER GROUP ATTRIBUTION** block: map SwiftPOS
  master groups (from the product master via `GET /api/admin/swiftpos/master-groups`)
  to the venue location that owns them, saved as the consumer-scoped
  `Venue.swiftPosMasterGroupLocationMap` (additive `prisma db push`). A master
  group can belong to one location only; unknown saved keys stay and render
  `UNKNOWN MASTER GROUP`; unmapped groups (and no-group / name-only-key items)
  fall back to the receipt's POS location. **Wired to sales since #552:** the
  numeric map is sent to SwiftDOSnet's `attribute` param on the dashboard sales
  widgets and `/admin/sales` (every breakdown), which attribute lines to the
  owning location; mixed-group receipts count in each bucket (bucket receipts
  may sum above venue-distinct receipts), attributed mode omits header
  adjustments, and an old SwiftDOSnet build without the echo fails soft to
  POS-location numbers with a visible note. Covers, clocks, dockets, sales
  pull/runs and meeting metrics stay POS-location; budgets stay venue-wide.
- **PROMOTIONS** — Settings → SWIFT POS → **PROMOTIONS** imports SwiftPOS
  promotion / happy-hour / discount / mix-and-match / combo / price-level
  definitions read-only from SwiftDOSnet `GET /api/promotions` (contract §5.13,
  additive `SwiftPosPromotion` + `SwiftPosPromotionSyncState`, consumer-scoped,
  `prisma db push` only). REFRESH runs one locked sync (`GET/POST
  /api/admin/swiftpos/promotions`, `ops.menus.view`/`.edit`, strict venue scope
  on POST); six section tabs show definitions with kind/rule, items, window,
  locations and an ACTIVE/UPCOMING/ENDED chip; ALL VENUES is read-only and an
  older build shows the honest NOT AVAILABLE copy. **Nothing is written to
  SwiftPOS and a truncated fetch never deactivates definitions.** The
  `/admin/sales` report requests `?discounts=true` and shows the additive
  applied-discount breakdown (`discounts`) and promotion-pricing estimate
  (`promotionPricing`) without changing totals or stock consumption — discount
  rows sit inside gross as negative child lines and never draw stock.
- **STAFF SYNC** — pull the POS clerks and LINK them to staff (setting
  `Staff.swiftPosId`, and the worker PIN from the clerk id when the staff has no
  PIN) or CREATE a floor profile (clerk number as the PIN). A daily 07:00
  snapshot records NEW / RENAMED / NO LONGER LISTED clerks (it never links or
  unlinks anyone), and suggestions use email, employee number (when the POS
  supplies it) or an exact name. Bulk link confirms up to 20 pairs and every
  manual change is audited.
- **STAFF CLOCKS** — **Team & execution → Roster & Pay → CLOCKS** shows a
  **SWIFTPOS CLOCKS** strip: live Touch open clocks (read-only, with clock-on,
  elapsed, location/role, break state and a `LIVE` / `SNAPSHOT` source marker),
  a read-only **FINISHED — AWAITING COMMIT** list of clocked-out Touch shifts
  not yet committed (clock-on/off, worked duration, location/role, `LIVE` /
  `SNAPSHOT` and `AWAITING COMMIT`; deduped against committed rows and local
  `TimeClock.swiftPosClockId` by `ClockingGUID`; no-GUID rows flagged `NO GUID —
  MAY DUPLICATE`; older vendor builds show a not-reported notice — never
  imported) and an idempotent import of closed committed SwiftPOS clocks into
  HOSPO `TimeClock` (`source: SWIFTPOS`, approval `PENDING` — approve/edit like
  any clock; re-syncs never duplicate and never overwrite approved/rejected rows
  or manager-edited rows; still-open committed rows wait for ClockOff and are
  shown as pending). The selected day is filtered in the venue timezone. Clerks
  are matched by `Staff.swiftPosId`; unmatched, ambiguous or missing-clerk
  entries (live, committed or finished) are listed with a **SETTINGS → SWIFT POS
  → STAFF SYNC** shortcut. If SwiftPOS is not connected, auth fails or the
  vendor endpoint is unavailable the strip shows a notice while local clocks
  keep working; empty committed data reads `NO LIVE CLOCKS — COMMIT IN TOUCH
  (POS KEY #145)`. In a shared SwiftPOS family clocks are attributed by the
  clock's location to the owning venue: other venues' / ambiguous locations show
  in **SKIPPED — OTHER LOCATIONS** and unclaimed/missing locations in **UNMAPPED
  LOCATION** (never in UNMATCHED CLERKS), config/conflict warnings appear with a
  Settings link, keys already present at another venue read **ALREADY IMPORTED
  AT ANOTHER VENUE**, and imported rows show their stamped location under ROLE.
  The LIVE STAFF widget applies the same scope with no location chip selected
  and resolves a shared person's same-named role using this venue's position
  rate. Backed by `GET /api/admin/swiftpos/timeclock` (SwiftDOSnet
  `GET /api/timeclock`).
- **MENU LINKS** — map each SwiftPOS product to the local product carrying its
  code; orphans and duplicate codes are flagged. Linked rows offer **PRODUCT
  INFO** (the product details popup; view-only without `ops.menus.edit`) and
  **OPEN IN MENU ITEMS** (jumps to the product in the Menu Items editor).
  Unlinked rows also offer **CREATE PRODUCT** and **CREATE RECIPE** (gated by
  `ops.menus.edit` plus the matching create grants): each opens a prefilled
  editor (product fields with optional recipe attach; recipe with yield,
  instructions and ingredient lines) and creates the local record with the
  SwiftPOS code linked in one step. A taken code or duplicate name is refused
  with a 409 and writes nothing — use the row's picker/LINK instead. The batch
  **IMPORT** modal stays available: rows can be RECIPE, STOCK ITEM or **RETAIL**
  — RECIPE creates a MADE serve; STOCK and RETAIL create a stock item + product
  + 1:1 EACH serve so sales draw stock (RETAIL also needs `ops.menus.edit`) —
  and `created.serves` counts every serve, with editable local name, price and
  per-row inventory category. Products carry an optional **LEDGER CATEGORY** (free text, in MENU
  ITEMS / PRODUCT INFO); the SwiftPOS SALES report shows a **SALES BY LEDGER
  CATEGORY** rollup beside the overall totals (unmatched/ambiguous sales stay
  visible; nothing is stored).
- **Kitchen dockets (KVS)** — **Ops → Orders → DOCKETS** shows live open-table
  sales **and** straight / table-0 sales (`COUNTER / TAKEAWAY`), refreshing
  every 5 seconds by default while visible (venue setting 5–60 s; 30/60/120 min
  / ALL LINES windows, with ALL LINES capped to the last 24 h for paid
  receipts). Each dish can be moved COOK → READY → SERVED with who/when and a
  waiting age; state lives in HOSPO OPS only (nothing is posted back to
  SwiftPOS). Lines are grouped into print-group (course) sections with a header
  and dish count when a ticket has more than one group (raw print-group label),
  and a heuristic `SPLIT HINT` flags two open tickets at the same table sharing
  a print group. Instruction text is preserved verbatim and common patterns get
  additive chips (plate counts, hold phrases, allergen names merged onto the
  dish's allergen badges in warning style beside the gold local menu
  allergens). The pass can be filtered by ALL/OPEN/DONE and STATION/print
  group: the filter keeps any ticket with a line in that group and dims its
  other-station lines with an `OTHER STATION` tag (`UNSTATIONED` for blank
  groups). Dish rows have a `HOLD` button and ticket headers `HOLD ALL`
  (HHH-local, independent of SwiftPOS; held lines dim, skip the waiting-age
  alert and keep a held straight ticket visible). A straight ticket hides once
  every dish line is SERVED and unheld. If the straight sales feed is
  unavailable the open dockets still render with a clear
  `STRAIGHT SALES UNAVAILABLE` notice.

### IVVY (READ-ONLY)

iVvy bookings, sessions and room blockouts are imported into the existing
Calendar; BEO PDFs are cached and can be opened on demand. **Nothing is written
back to iVvy**, and no BEO is created in the planner unless a manager explicitly
imports it.

- **Settings → IVVY** — enter the iVvy host (AU/US/UK), API key + secret, pick
  the iVvy venue with TEST CONNECTION, choose the sync window (30 days back /
  365 forward by default) and which booking statuses to import. Cancelled
  bookings are never imported; **selecting no statuses imports nothing** (the
  page warns, and existing IVVY calendar rows are removed on the next clean
  sync). A venue can share another venue's connection (Settings → SHARING: link the source; the
  source must also share its WOO / IVVY scope), which is read-only here.
- **Sync** — SYNC NOW, or automatically once a day at 06:00 (iVvy bills per
  call, so it never runs more often). Sessions become calendar events with the
  booking code, status, contact, pax and BEO numbers; blockouts show as
  `BLOCKED — <name>` on the planner and the roster EVENTS tab.
- **Rooms** — map each HHH room to an iVvy function space. A shared room appears
  in both venues' calendars with a `SHARED` badge, `SHARED FROM <venue>` and the
  owner's mapped iVvy space shown read-only (`MAPPED TO SPACE #N` /
  `NOT MAPPED BY <venue>`) — the receiving venue does not re-map it, and mapping a
  space already mapped to a visible shared room is refused (409). An unmapped iVvy
  space is reported after a sync (except spaces mapped to a visible shared room,
  which the owner's sync already covers). A **combined room** (e.g. RESTAURANT =
  MAIN DINING + BAR + DECK) is an ordinary room made of components and maps to
  one space too — **CREATE COMBINATION** on an unmapped space builds it and maps
  it in one step. Components stay individually bookable, and imported sessions
  land on the combined room only. With no mapping at all the first sync imports
  everything and warns you.
- **BEOs** — open a booking on the calendar and click **BEO**. The cached PDF
  opens in the in-app viewer. **IMPORT TO BEO PLANNER** creates one `Event` per
  booking per venue (re-import updates it and replaces the PDF); blocks are
  authored in HHH. A booking visible only through a shared-in room shows the
  owner's cached BEOs read-only: the contact is masked as `RESERVED`,
  `REFRESH FROM IVVY` is disabled (no new iVvy call) and **IMPORT TO BEO
  PLANNER** creates the receiving venue's own event on the shared room from the
  cached PDF.

### FREE THE PARKING (FTP)

The customer-facing parking layer. Everything lives in **Settings → FTP**. The
page opens with a read-only **ACCESS SUMMARY** (parking option · kind · who can
use it · credential · public surfaces · configured — **SET / NOT SET** only, never
a secret), then **KIOSK · 90 MINUTE · 4 HOUR PARKING TYPES · GUEST LINKS · STAFF
PLATES · HEALTH**. FTP settings require **`settings.integrations.manage`**; without it the tab is
not shown and the parking routes return 403. A venue can share FTP from another venue via **Settings →
SHARING → FREE THE PARKING / FREE THE PARKING SOURCE** (#424); a receiving venue
is read-only and shows the `SHARED FROM <venue> - MANAGE FREE THE PARKING IN
<venue>` banner.

- **Customer kiosk** — run `/park` on an iPad. The small **car icon** on the
  landing page opens it. Unlock the iPad once with the kiosk code (an admin sets
  it and can reveal it later), and for the hardest lock turn on iPad **Guided
  Access**. A guest taps their plate on the big keypad, sees the end time and a
  large QR code to view or extend, and the screen clears itself on a visible
  timer. A fresh registration keeps that single QR. A plate that is already
  registered gets two QR panels side by side — **PAY FOR TIME USED** and
  **EXTEND MY SESSION** — once the session has ended, or one **EXTEND MY
  SESSION** QR panel while the free session is still running. Scan2Pay exposes
  only one SelectTime link, so both panels use the same QR code with different
  instruction copy (both use **EXTEND PREVIOUS**; **NEW SESSION** starts a fresh
  visit and does not pay for time already used). On the worker **PARKING** page
  the form shows those two links up front once a plate is entered, and each
  row in **TODAY&rsquo;S REGISTRATIONS** has a **PAY / EXTEND ON SCAN2PAY**
  action.
- **Five credentials** — the kiosk code, a member's membership number, the
  per-type **kiosk event PIN**, the per-type **guest link PIN**, and the per-type
  **admin PIN**. Admins set and reveal every PIN/code except the admin PIN;
  FTP editors (holders of `settings.integrations.manage`) set that one through
  **SAVE TYPE**; revealing credentials also requires that key. Nothing is “shown once and lost”.
- **Privacy** — the **90-minute** kiosk does **not** store guest plates; the
  plate disappears when the timer ends. The **4-hour** flow deliberately logs
  the plate, type, time and vendor confirmation so you have evidence for
  infringements (per-type **LOG PLATES** switch; see below).
- **Custom email** — set one in the 90 MINUTE CAR PARK area. It is inserted
  automatically whenever the Scan2Pay form asks for an email.
- **Leaving the kiosk** — the bottom instruction box exits to the landing page
  after a silent 5-second hold. No popup, no prompt.
- **4 hour carpark** — add one or more **PARKING TYPES** (e.g. RAYC, TRUST) in
  Settings → FTP → **4 HOUR PARKING TYPES**. Each has its own vPermit claim URL,
  contact name/email/phone and optional admin PIN. Staff/guests enter a **2–5
  digit membership number** on the kiosk, pick a saved plate or add one, and the
  app drives the vPermit form in a headless browser. The number is never shown on
  screen. If the browser or reCAPTCHA fails, the kiosk offers **OPEN PARKING
  PAGE** so the guest can finish it in Safari and come back.
- **Guest links (customer entry)** — the separate FreeTheCarpark site. Turn on a
  type’s guest link and set its **guest link PIN**; guests scan the type’s QR
  code, enter the PIN once, then add plates. The address comes from the server’s
  **`PARKING_PUBLIC_URL`**; when it is unset the page warns instead of producing
  a dead `/guest` link. Section: **Settings → FTP → GUEST LINKS**.
- **Admin PIN** — tap **SPEAK WITH STAFF IF YOU NEED HELP** five times. The
  screen turns red, the PIN stays hidden, and only the type’s admin PIN is
  accepted.
- **Plate log + evidence** — every 4-hour claim is listed under **PLATE LOG**
  with its validity window and a private evidence PDF/screenshot. Filter by
  type/status/date/plate, download CSV or a merged evidence pack, and add a
  follow-up note.
- **Health** — **Settings → FTP → HEALTH** checks the 4-hour claim page (BROWSER
  uses no slot; FULL submits a real test claim) and shows the 5-minute claim
  pipeline. The 90-minute Scan2Pay health stays in its own section.
- **Parking metrics** — **Performance → Parking** shows successful plate
  entries, already-registered and failed attempts, success rate, 90-minute
  kiosk vs worker counts, 4-hour counts by type, staff plates entered, member
  plates and health checks.
- **Members** — the canonical list is **Ops → Customers → PARKING MEMBERS**.
  Plates are added by the kiosk on the first confirmed claim, then shown as an
  easy select. Members are no longer edited on the FTP settings page.
- **Staff number plates** — staff parking is split into named **PARKING AREAS**
  (for example BACK LOT and BASEMENT), each managed under Settings → FTP →
  **STAFF PLATES**. A plate belongs to exactly one area. Staff open the worker
  app (**Parking → MY NUMBER PLATE**), see one section per area, add the first
  plate in an area without a note, and need a note for an additional or changed
  plate. Managers approve/reject, tick **ENTERED IN SYSTEM**, and use **MOVE** to
  put a plate in another area (the status and entered tick are kept; retired
  plates keep their historical area). Add, edit or delete areas in the same
  section; an area with an **active plate or pending request** cannot be deleted.
  On upgrade, the boot backfill (`db:migrate-staff-parking-areas`) puts every
  existing plate and request into one default area named from the old staff
  carpark name (fallback **STAFF CARPARK**). It only fills empty areas, so a
  later MOVE survives every reboot and a renamed area is never duplicated.

### SUPPLIER-DOCUMENT AUTOMATION — SECRET BROKER (OPTIONAL, #231)

Automation **Phase B** ships the secret broker only: supplier-portal logins are
resolved at run time from a self-hosted **Vaultwarden** vault by reference
(`vaultwarden://item/<item-id-or-name>`). No credential is ever stored in the
HOSPO OPS database, logs or job output. Portal capture (Phase C) is not shipped
yet, so the broker has no job using it — the ADMIN-only diagnostic routes below
are the only current surface.

The broker is **off by default** and fails closed. With
`AUTOMATION_SECRET_BROKER=none` (or a vault that is unreachable, locked or
missing the item) every lookup fails with a typed error — there is no cached
credential and no fallback value. The manual invoice upload path remains the
fallback for capture.

**Enable it**

1. Deploy the optional vault: set `INSTANCE_NAME`, `VAULTWARDEN_PUBLIC_URL`
   (the vault's own private TLS hostname — or the internal Docker URL if that
   is all you use), `VAULTWARDEN_URL` (the URL the app uses) and a **hashed**
   `VAULTWARDEN_ADMIN_TOKEN` in `.env`, then
   `docker compose -f docker-compose.vaultwarden.yml up -d`. No host port is
   published. The app reaches it at
   `http://<instance>-vaultwarden:80` (Docker network) or through a private TLS
   hostname.
2. Create a **dedicated machine account** (set `VAULTWARDEN_SIGNUPS=true` for
   the first run only, create the account, then return it to `false`). Never use
   a personal Bitwarden account — this vault is infrastructure and must be
   treated as such.
3. Add a vault item with the supplier-portal **username/password** (and TOTP if
   the portal needs it), then create the account's **personal API key**
   (Settings → Security → Keys). Name references
   (`vaultwarden://item/<name>`) search that account's **personal vault only**;
   a TOTP stored on the item is returned as-is for the adapter to generate.
   Organisation items must be referenced by item **id**
   (`vaultwarden://item/<uuid>`).
4. Set the app stack env: `AUTOMATION_SECRET_BROKER=vaultwarden`,
   `VAULTWARDEN_URL`, `BW_CLIENTID`, `BW_CLIENTSECRET` and `BW_PASSWORD` (the
   account's master password), then redeploy the app.

The `bw` CLI is pinned in the app image. Each lookup runs
`bw config server` → `bw login --apikey` → `bw unlock --passwordenv` →
`bw get item` → `bw lock`, in a fresh temporary CLI data directory that is
deleted afterwards. The session key is held in memory only — rotating a vault
item takes effect on the next run with no redeploy.

**Deployment secret + backups.** `BW_PASSWORD` is the vault account's master
password and must be treated as a deployment secret (never committed, never
logged). Back up the `vw_data` volume (SQLite database + attachments) and keep
the master password somewhere safe: losing either the volume or the master
password breaks every automation run. The vault must not be exposed publicly.

**Diagnostics (ADMIN only).** `GET /api/admin/automation/secret-broker/status`
reports the mode, whether the env is complete, the missing variable names, the
server URL and the last redacted error. `lastError` is kept in memory **per app
process**, so a multi-instance deploy may show a different status on each
instance. `POST /api/admin/automation/secret-broker/test` with `{ "secretRef":
"vaultwarden://item/<id|name>" }` resolves one item and returns `{ ok, fields }`
— presence flags only, never a username, password or TOTP secret. It is
throttled to one test every 5 seconds per process (each test is a full vault
login). The broker never puts the session key on the command line and gives the
`bw` binary only a minimal env, never the app's own variables.

---

## HOW TO GENERATE AND PRINT A QR CODE

1. Go to **Admin → Setup & Config → Settings → QR CODES**
2. Click **+ GENERATE QR CODE**
3. Select the venue and optionally a department
4. Enter a label (e.g. "BAR MORNING ENTRY")
5. Click **GENERATE**
6. Click **DOWNLOAD PNG** on the generated code
7. Print the PNG and display it at the entry point for that area

Workers scan the QR code with their phone camera — it opens the PIN login directly.

---

## HOW TO ADD STAFF AND ASSIGN PINs

1. Go to **Admin → Team & Execution → Roster & Pay → STAFF**
2. Click **+ NEW STAFF**
3. Fill in first name, last name, select a role, venue, and department
4. Enter a 2–4 digit PIN for the staff member
5. Set the **hourly rate** and **employment type** (FULL TIME / PART TIME / CASUAL —
   casuals get 8% holiday pay paid out per payroll period)
6. Under **NZ PAYROLL** set the tax code (M by default — S/SB/SH/ST/CAE for second
   jobs, add "SL" for student loan), KiwiSaver rate (3–10%, or leave unenrolled),
   and tick STUDENT LOAN if repayments should be withheld
7. Click **SAVE**

The PIN is immediately usable at any QR code login point for that venue/department.
Set the venue's payroll defaults (minimum wage, ACC, tax code, overtime…) at
**Admin → Team & Execution → Roster & Pay → PAYROLL → SETTINGS**.

---

## CUSTOMER FEEDBACK INBOX, CSV IMPORT & REPORTS

**Admin → Performance → Feedback** (`/admin/feedback`) collects customer feedback in
one venue-scoped place: manual/paste entry, email paste or `.eml` upload, and CSV
preview/commit with Google, TripAdvisor, ResDiary and generic presets. The real
ResDiary feedback report export is supported: its composite `Ratings` cell becomes
an overall rating (the average of the five dimensions to 1 dp) with the other four
dimensions stored as subscores, and the visit date is read from `Visit Date/Time`.
CSV imports are idempotent (re-importing the same file skips existing rows, including
soft-deleted ones — preview and commit derive the same normalised key); unknown
ratings are left blank with a warning, and rows without a recognised date are
skipped rather than inventing values. A row with a valid rating but no review text
imports as rating-only (shown as `RATING ONLY - NO REVIEW TEXT`); a row with
neither text nor rating is skipped. Email capture shows the subject,
sender and Date header; when the Date header is missing or not recognised the
received date is left blank and must be picked before saving (never defaulted to
today), and the email subject is scanned for risk wording alongside the body.

The inbox filters by venue, source, status, date, scale-aware rating (5-point and
10-point values, e.g. `5/10`), theme, risk and linked record; **SHOW DELETED**
includes soft-deleted rows with **RESTORE**. A detail view shows email metadata,
status transitions (`NEW` → `TRIAGED` → `NEEDS_RESPONSE` → `RESPONDED` → `RESOLVED`
/ `ARCHIVED`), assignee, due date, notes, follow-up raise/close log, a
health/safety or legal **risk flag** (stored as a customer allegation, never a
confirmed incident), and **LOG RESPONSE** (records a response posted elsewhere —
the app never posts publicly). Record links to a Customer, Booking, Event or
WooOrder are suggest-then-confirm: suggestions match normalised email or phone only
(never a first name) and are re-validated in the venue before linking.

The **REPORTS** tab stays inside Feedback (the existing `/admin/reports` suite is
untouched). It shows readable inline-SVG charts per source — volume, rating
distribution, trend over time, response rate, follow-up closure, urgent/risk count
— with sample sizes and never blends raw scores across sources. Response rate
counts logged `RESPONSE` history entries; a bare `RESPONDED` status does not count.
Reports use at most the newest 20,000 items (with a truncation notice when older
items are excluded). Deterministic wording analysis counts themes, known
dishes/staff and recurring phrases, and lists source-labelled quotes; an optional
copy-paste LLM prompt (with a tolerant answer parser, newest-first sample capped at
60 items, and its sample size/date range stated) is offered for deeper analysis
without any backend model call.

The **SOURCES** tab (inside Feedback, same `feedback.inbox.import` grant) configures
scheduled auto-import connectors per venue for **DishCult**, **Google** and
**TripAdvisor** (all disabled by default — paste the public profile URL and ENABLE).
**Google** now has an official **Google Business Profile API** path (stable v4.9
Reviews API, endpoint/version isolated in `lib/feedback-google-api.ts` so the
v1alpha replacement can be added later) alongside the public-page fallback and CSV
import. When the venue's Google connection is API-enabled, mapped to one
account/location and has a decryptable token, sync runs the API path; otherwise the
existing public Maps page path is untouched. Connect via **CONNECT GOOGLE** in the
Google card (OAuth 2.0 with `https://www.googleapis.com/auth/business.manage`,
`access_type=offline`, `prompt=consent`); tokens are stored only as AES-256-GCM
encrypted envelopes (`PARKING_SECRET_KEY`/`NEXTAUTH_SECRET`) and are never logged,
rendered or returned by any API/URL. After connecting, **LOAD LOCATIONS** lists the
accounts/locations and the admin explicitly saves one location per venue, an
optional `SYNC FROM` date (`YYYY-MM-DD`), and the API-enabled toggle; disconnecting
clears tokens/mapping best-effort revokes at Google and never deletes `FeedbackItem`
rows or the public URL fallback. Connection statuses: `NOT CONNECTED`, `CONNECTED`,
`NEEDS RECONNECT`, `API NOT APPROVED / DENIED`, `LOCATION NOT FOUND`, `DISABLED`.
Saving the API settings only stores the mapping/date/API toggle — the source still
needs its existing ENABLE + SAVE to run scheduled or manual sync (the card shows a
warning hint when the API is configured but the source is disabled).

**Google Cloud setup:** create/select a Cloud project → enable the Business Profile
APIs used (My Business Account Management, My Business Business Information and the
v4 Reviews/My Business API) → configure the OAuth consent screen with the
`business.manage` scope (internal/test users until verified) → create a Web OAuth
client with the exact callback URL `<APP_URL>/api/admin/feedback/google/callback`
(or `GOOGLE_OAUTH_REDIRECT_URI`) → request **Basic API Access** for the project
(quota is 0 QPM until Google approves it; 300 QPM once approved). Set
`GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET` in the deployment env.
Each sync is incremental and newest-first: it requests `pageSize=50`, stops as soon
as a page reaches a previously stored/synced review id or a review before
`googleSyncFromDate`, and keeps a bounded page cap (10 pages/run) as a safety
backstop, so a quiet day costs about one reviews request (plus a token refresh only
when expired). Pages are persisted page-by-page with a persisted backlog cursor
(`googleBackfillPageToken` / `googleBackfillSkip` /
`googleBackfillStopAfterPage`): when the 100-created row budget, the page cap or a
request-budget interruption leaves reviews unprocessed, the next run resumes from
the cursor (ignoring known-id stops until the backlog is exhausted or
`googleSyncFromDate` is reached), then clears it and returns to newest-first
incremental sync so new reviews are picked up afterwards. A hard per-venue request budget is enforced before **every**
server-side Google HTTP call (token exchange/refresh/revoke, accounts/locations and
every reviews page) using UTC day/month counters persisted on `FeedbackConnector`:
`GOOGLE_REVIEWS_DAILY_REQUEST_LIMIT` (default 100) and
`GOOGLE_REVIEWS_MONTHLY_REQUEST_LIMIT` (default 1000); blank/invalid values fall
back to defaults. Requests are sequential and paced ~1s apart. On a cap hit no
further Google calls are made: the connector records
`REQUEST LIMIT REACHED - DAILY/MONTHLY GOOGLE API BUDGET (used/limit)`, zero result
counts, `nextAttemptAt` at the next UTC day/month rollover and a `SyncLog` row with
`errorCode: BUDGET`; manual SYNC NOW/`force` never bypasses the budget. The Google
card shows `API REQUESTS TODAY x/y · THIS MONTH y/y` plus the connection/error
status. Rating-only API/CSV reviews import with an empty body (`body: ''`, same
`GOOGLE:ext:<reviewId>` key); only reviews with neither rating nor comment are
skipped. API errors map to clear statuses (`NOT AUTHORISED - RECONNECT GOOGLE`,
`API ACCESS DENIED - CHECK BASIC API ACCESS APPROVAL`, `LOCATION NOT FOUND -
REMAP`, `Retry-After`/5xx backoff). Replies, upstream edits/deletions and public
review writes remain out of scope (insert-only).

A prominent notice warns that the public pages/endpoints are unofficial and may break
or be blocked at any time; a block, bot/consent page or layout change is recorded as
an explicit `BLOCKED`/`LAYOUT` error, never as a silent zero-review sync, and
existing feedback is never deleted or overwritten. Each connector shows its profile
URL, ENABLE/SAVE, manual **SYNC NOW**, last sync/error/next retry, result counts and
recent sync runs. **ResDiary stays CSV-only** until API access and the
`Answer1`–`Answer10` field mapping are confirmed. Sync is insert-only: new reviews
are keyed exactly like CSV imports (external id, else a deterministic hash),
existing keys (including soft-deleted rows) are skipped, triage/notes/history/links
are never touched, customers are never auto-linked, and items without a recognised
date, or with neither review text nor a valid rating, are skipped with a warning
(no date is invented). Rating-only reviews import with an empty body. Public source
URLs are HTTPS-only on each source's host allowlist (redirects re-validated,
credentials/ports/localhost/IPs rejected), one sequential GET per connector per run
with a ~12s timeout and ~2 MB body cap; the Google API path uses bounded/paced
requests and the request budget above. Both paths share `Retry-After`/exponential
failure backoff (1h/6h/24h/3d cap; budget hits jump to the next budget window) and a
single-flight connector claim. The internal cron runs the job daily at 09:00
(`DEFAULT_TIMEZONE`, once per venue/source/day via `nextAttemptAt`); with
`INTERNAL_CRON=false` call `GET /api/cron/feedback` with
`Authorization: Bearer $CRON_SECRET` (optional `?force=1` bypasses the schedule and
cooldown only — never the Google request budget; disabled connectors never run).
Sync runs are logged as `SyncLog` rows (`direction: PULL`, `entity: FEEDBACK`,
status `SUCCESS`/`ERROR`/`SKIPPED`, counts/error codes only — no raw HTML, review
PII or tokens).

Permissions: `feedback.inbox.view`, `feedback.inbox.triage`,
`feedback.inbox.import`, `feedback.inbox.respond`. Restricted managers need the
grant at their active venue; the server locks every manager to that venue and
validates each linked target belongs to it. Deploy is additive: `prisma db push`
creates the `FeedbackItem` and `FeedbackConnector` tables, the feedback enums and
the `SyncEntity.FEEDBACK` value; #617 adds nullable connection/budget/cursor columns on
`FeedbackConnector` with defaults (`google*` fields) — no backfill is required. The
existing staff `FollowUp` system is unchanged.

## CUSTOMER FEEDBACK — REVIEW REQUESTS, TEMPLATES & HISTORY (#537)

The **REQUESTS** tab inside `/admin/feedback` adds review-request follow-ups for
recent guests/customers and event contacts. Permissions: the new
`feedback.requests.view` (templates, history, progress, opt-outs) and
`feedback.requests.manage` (template CRUD, create/send requests, opt-out CRUD)
sub-area under `feedback`; OWNER inherits both, other presets are unchanged.
Voucher actions also require the existing `performance.giftcards.view` (link an
existing card) or `performance.giftcards.issue` (issue a new card).

Compliance rules are enforced in code and tested:

- **No review gating:** recipients are selected/derived from record contact
  details and recency/transaction only (completed bookings, `COMPLETED` events,
  completed/fulfilled WooOrders; 30-day recency window constant) — never from a
  rating, sentiment or "positive feedback". Eligible sources never filter on a
  `FeedbackItem.rating` (a 1-star item is just as eligible). `POST
  /api/admin/feedback/review-requests` enforces this server-side: a linked
  record must be a qualifying completed record inside the 30-day window (else
  422 `NOT_ELIGIBLE` / `OUT_OF_WINDOW`, or `VISIT_DATE_REQUIRED` when the record
  has no real date); bare recipient-only requests with no linked record are
  rejected (there is no manual bare-recipient composer — start a request from
  the Customer drawer, BEO event builder or feedback detail). The rendered
  `{{visit_date}}` always comes from the qualifying record (or an explicit
  in-window `visitDate`), never a fabricated "today".
- **Neutral copy:** `checkReviewRequestCopy()` hard-blocks (422) rating-gating
  and incentive-conditional wording on template save and on request create/send.
  The default template is a code constant (not seeded):
  `Thank you for visiting {{venue_name}}` / `Hi {{customer_name}}, thank you for
  your recent visit to {{venue_name}} on {{visit_date}}. If you have a moment, we
  would appreciate hearing about your experience: {{review_url}}. Thank you,
  {{venue_name}}.` Merge fields: `{{customer_name}}`, `{{venue_name}}`,
  `{{visit_date}}`, `{{review_url}}`; unknown tokens are rejected (422). Rendered
  subject/body snapshots are stored on the request so later edits do not rewrite
  history.
- **Unconditional voucher:** optional and defaults to `NONE` (nothing is ever
  auto-issued). `EXISTING` links a same-venue `ISSUED`/`SENT` `GiftCard`
  read-only; `ISSUE_NEW` requires the explicit confirm flag (and only when no
  voucher is linked yet) and calls the existing premade-card issue flow. Status
  changes never issue, void or edit a card.
- **Suppression:** one request per recipient per venue per cooldown (default
  **30 days**, `Venue.reviewRequestCooldownDays`, clamped 1–365; blank in
  Settings resets to 30); 409 responses report `OPT_OUT` or `COOLDOWN`.
  `ReviewRequestOptOut` is keyed by normalised email/phone per venue; a customer
  **DECLINED** response auto-creates/revives an opt-out for every known key
  (both email and phone when the request has them). Reminders stay stored at `0`
  (no reminder automation in this slice).

Channels: **EMAIL** (nodemailer, SMTP credentials supplied per request and never
stored/logged; status becomes `SENT` + `sentAt` only after a successful send,
failure appends `EMAIL_FAILED` history and stays `REQUESTED`; a resend updates
history as `EMAIL RESENT` and keeps the original `sentAt`), **PRINT** (print /
copy sheet) and **LINK** (plain copyable Google review URL + manual statuses —
no tracked redirect). `OPENED` is a manual status.

Settings → GENERAL → **REVIEW REQUESTS** stores the per-venue Google review URL
(http/https only, blank clears) and the cooldown. Surfaces: REQUESTS tab on
`/admin/feedback` (templates manager, history/status actions, opt-outs,
inline-SVG outcome/channel/trend charts + rate bars with sample sizes), and a
shared composer modal from the Customer drawer, BEO event builder and feedback
detail. Optional public-review progress only: this app never posts to Google or
any review platform.

At the top of the REQUESTS tab, a read-only **REVIEW KIT** (#616) quick-share
surface shows the venue's Google review URL as a server-rendered QR on a white
card with **DISPLAY LARGE** (full-screen scannable QR modal), **DOWNLOAD PNG**
(`<venue>-google-review-qr.png`) and **COPY LINK**, plus a copyable neutral
email template (subject/body built from the venue name + review URL with
**COPY SUBJECT** / **COPY BODY**). It never creates or sends a tracked
`ReviewRequest`; an aggregate view shows a select-single-venue notice and a
venue with no Google review URL links to Settings → GENERAL → REVIEW REQUESTS.
Route: `GET /api/admin/feedback/review-request-qr?venueId=` (guard
`feedback.requests.view`, single venue only: 400 aggregate, 404 missing venue,
422 blank URL; returns `{ venueId, url, qrDataUrl }`; no writes).

Routes (all venue-scoped; MANAGER locked to active venue, ADMIN aggregate reads
are read-only for writes): `GET/POST /api/admin/feedback/review-request-templates`,
`GET/PUT/DELETE .../review-request-templates/[id]`,
`GET/POST /api/admin/feedback/review-requests`, `GET/PATCH/DELETE
.../review-requests/[id]` (a conditional claim guards concurrent explicit
voucher issuance), `POST .../review-requests/[id]/send`,
`GET/POST/DELETE /api/admin/feedback/review-request-opt-outs`, `GET
/api/admin/feedback/review-request-qr`; `GET
/api/admin/feedback` also returns `permissions.canViewRequests` /
`canManageRequests` (the page computes these server-side too so a
requests-only manager still sees the REQUESTS tab, with a clear
`feedback.inbox.view` notice on the inbox). Models: `ReviewRequestTemplate`,
`ReviewRequest` (with `idempotencyKey`, `recipientPhone` and `voucherClaimedAt`
internal fields), `ReviewRequestOptOut`; venue fields `googleReviewUrl` +
`reviewRequestCooldownDays`; `GiftCard` gains only a back-relation (no column
changes). Deploy is additive (`prisma db push` only, no backfill/seed). Customer
merge re-points `ReviewRequest.customerId` / `ReviewRequestOptOut.customerId`.

---

## GIFT CARDS — A5 VOUCHER PRINT PROFILES

`/admin/gift-cards` includes an **A5 PRINT PROFILES** panel for reusable,
venue-scoped voucher sheets. A profile controls paper (`A5`/`A4`), orientation,
margin, stub ratio and side (`LEFT`/`RIGHT`), remainder preset
(`ADVERT`/`VOUCHER`/`MESSAGE`/`BLANK`), a single default flag, and an ordered
page builder for the advert area: **TEXT** (allowlisted `{{brand.name}}`,
`{{card.number}}`, `{{card.amount}}`, `{{card.customer}}`, `{{card.issueDate}}`,
`{{card.message}}` and reserved celebration tokens), **FIELD** (picked internal
data key), **OFFER**, **URL** (http/https printed as text, never fetched),
**IMAGE** (uploaded PNG/JPEG/WEBP only via `POST /api/admin/print-media`, no
remote fetch) and **QR** (generated locally from a URL or text). A debounced
live preview renders the draft with sample card data.

Open a gift card and choose **PRINT LAYOUT** to view/print the stored PDF or a
saved profile through the existing in-app PDF viewer. The A5 sheet renders on
the fly from the card's **current saved values** with the voucher details on the
detachable stub, a dotted cut line and the advert/remainder beside it — it never
rewrites `GiftCard.pdfPath`, history, amounts or status (`UPDATE PDF` is still
the only action that replaces the stored snapshot). **BULK PRINT** continues to
print the stored PDFs. Print branding (brand name, phone, email, website and
raster logo) is edited in **Settings → GENERAL → PRINT BRANDING**; blank fields
fall back to the venue name/address. Output is PDF only (the browser print
dialog); no direct printer plumbing is involved. Deploy is additive: `prisma db
push` creates the `PrintProfile` table + enums and the nullable `Venue.brand*`
columns; no backfill is required.

Permissions mirror gift-card templates: `performance.giftcards.view` for
profiles/preview/print rendering, `performance.giftcards.issue` for profile and
media writes, all venue-scoped.

---

## GIFT CARDS — SWIFT POS USED-NUMBER RECONCILE (#581)

`/admin/gift-cards` has a **SWIFT POS RECONCILE** popup (opened from the top
**SWIFT POS RECONCILE** button) for numbers that
were already sold/used in SwiftPOS before HHH tracked them. The read-only
preview (`GET /api/admin/gift-cards/reconcile-pos`, guard
`performance.giftcards.view`, `?year=&allYears=1&refresh=1`) reuses the cached
`GET /api/members` report: default scope is the current venue-year series (2027
untouched), and only DRAFT cards with `pointsBalance > 0` are preselected
(1 point = $1). Zero-balance numbers (`0` is ambiguous — unused or fully
redeemed) and unknown balances are never auto-selected; managers can tick rows
or type a number/range quick select (e.g. `20260001-20260111`) for known used
numbers. The explicit confirmed apply (`POST /api/admin/gift-cards/reconcile-pos`,
guard `performance.giftcards.redeem`, body `{ cardIds }`, cap 500) marks only
still-DRAFT venue-scoped cards as `ISSUED` with `amount` = POS points snapshot
or `$0`, `issuedAt` null, no PDF, `POS_RECONCILED` history and additive
`swiftPosReconciledAt` / `swiftPosReconciledSource` / `swiftPosReconciledBy`
columns. Nothing is written to SwiftPOS; a disconnected venue still supports
manual selection ($0 snapshots). Apply is idempotent and race-safe. Reconciled
cards show `USED IN SWIFT POS`; manual redeem/reset/replace/status edits stay
blocked (redeem in SwiftPOS), while the Phase 3 POS activity sync below applies
SwiftPOS purchases/redemptions to them, and they are skipped by every
next-number/issue path; pre-created future-year DRAFTs wait, so when the
current series is exhausted the issue flow premakes the next current-year
number (e.g. `20260201`) rather than moving to 2027. Deploy: additive
`prisma db push` (three nullable `GiftCard` columns), no backfill.

---

## GIFT CARDS - GUIDES, SWIFT POS MAPPING, MISSING CARDS & ACTIVITY SYNC (#568 PHASES 1-4)

The Phase 3 POS activity sync below consumes this mapping (and still never
writes to SwiftPOS). Nothing here writes to SwiftPOS.

### Guide attachment (#568 Phase 1)

`/admin/gift-cards` has a **GIFT CARD GUIDES** popup (opened from the top
**GIFT CARD GUIDES** button) listing the venue playbook
guides attached to the Gift Cards area. Multiple guides may be attached
(additive `GuideAreaLink` join, enum `GuideArea.GIFT_CARDS`, venue-scoped
unique `(venueId, guideId, area)`). The panel lists linked guides with
DRAFT/PUBLISHED status, opens one in the existing `GuidePopup` (`/api/admin/guides/[id]`),
offers **DETACH** and a `+ ATTACH GUIDE` picker of live same-venue guides, and
links **MANAGE GUIDES** to `/admin/training?tab=playbook`. Routes:
`GET/POST /api/admin/gift-cards/guides` (guards `training.playbook.view` for
list/open, `training.playbook.edit` for attach; response `{ venueId, canEdit,
guides, availableGuides }`), `DELETE /api/admin/gift-cards/guides/[id]`
(`training.playbook.edit`; `[id]` is the link id, venue-scoped). Managers are
venue-locked; a guide from another venue is never linked; the guide DELETE
route removes its `GuideAreaLink` rows in the same transaction as the soft
delete (same pattern as `Supplier.dropOffGuideId`). Without
`training.playbook.view` the GET 403s and the panel renders nothing — attaching
a link never exposes guides to staff without training permission.
`lib/gift-card-guides.ts` holds the shared types/constants. Deploy: additive
`prisma db push` (one enum + one table), no backfill.

### Per-venue SwiftPOS mapping + lookups (#568 Phase 2)

Settings → SWIFT POS → **GIFT CARDS** edits the additive, consumer-scoped
`Venue.swiftPosGiftCardConfig` JSON (never copied to a shared SwiftPOS source):
`{ version: 1, enabled, syncStartDate, purchaseProductCodes,
purchaseMasterGroups, redemptionMediaIds, media: [{ mediaId, mediaName,
fundingSource, label }] }`. Funding sources are fixed
(`ON_SITE`, `WOOCOMMERCE`, `COMPLIMENTARY`, `INTERNAL_ACCOUNT`, `OTHER` +
readable label); `UNMAPPED` is display-only and rejected on write — no source
is ever invented. The editor loads read-only cached lookups from
`GET /api/admin/swiftpos/gift-cards/lookups?venueId=&refresh=1` (guard
`performance.giftcards.view`; `/api/lookups` medias, `/api/products` product
master + master groups, `/api/members/types`; ~5 min cache; `OK | PARTIAL |
NOT_CONNECTED | AUTH_FAILED | NOT_AVAILABLE | UNAVAILABLE | ERROR`), merges
saved-but-missing options (`SAVED (NOT IN SWIFTPOS LIST)`, removable), shows
counts plus `UNMAPPED LIVE FINALISERS`, has **IMPORT FINALISER NAMES**
(`refresh=1` refresh + saved `mediaName` update) and saves through
`PUT /api/admin/venues/[id]` (strict 422 validation in
`lib/swiftpos-gift-cards.ts`; `null`/empty clears to NULL). Under ALL VENUES the
tab is read-only with writes disabled. The Phase 3 activity sync below reads
this mapping; this section stores/validates it only. Deploy: additive
`prisma db push` (one nullable `Venue` column), no backfill.

### Discover + create missing SwiftPOS gift cards (#568 Phase 4)

`/admin/gift-cards` has a **SWIFT POS MISSING CARDS** panel backed by the cached
read-only `/api/members` link report (`posGiftCardsNotInHhh`, mapped GIFT CARDS
membership types from the group mapping — not hardcoded). `GET
/api/admin/gift-cards/missing-pos?venueId=&refresh=1` (guard
`performance.giftcards.view`) returns `{ venueId, venueName, state, error,
fetchedAt, cached, summary, rows }` where each row carries the member number,
type/status, POS points balance (1 point = $1), balance signal/amount and any
number collision (ALL HHH rows for the venue including soft-deleted rows —
which still occupy the unique key — and live VOIDED/EXPIRED cards); collisions
are `creatable: false`. `POST /api/admin/gift-cards/missing-pos` (guard
`performance.giftcards.issue`, body `{ memberNumbers }`, cap 500) re-reads the
cached report; a not-OK POS state returns 409. Each verified, still-missing
number is created `ISSUED` with `amount` = positive POS points snapshot or
`$0`, `redeemedAmount` 0, `issuedAt` null, no PDF, `POS_RECONCILED` history
(`CREATED FROM SWIFT POS — $… — CARD #…`) and the #581 provenance columns
(`swiftPosReconciledAt`, `swiftPosReconciledSource` `POS_BALANCE`/`POS_MISSING`,
`swiftPosReconciledBy`), then the mirrored GIFT CARDS membership is synced
best-effort. Duplicates, soft-deleted collisions and unique-constraint races
are skipped and reported; nothing is auto-created and nothing is written to
SwiftPOS. `lib/gift-card-pos-missing.ts` holds the pure preview/validation
helpers; `createGiftCardsFromSwiftPos` lives in `lib/gift-cards.ts`. The card
sort helper now orders non-`YYYY####` numeric member numbers numerically
(year-series and legacy `0001` ordering unchanged). Deploy: additive only (no
new columns — reuses the #581 provenance columns), no backfill.

### SwiftPOS gift-card activity sync (#568 Phase 3, #595)

`/admin/gift-cards` has a **SWIFT POS GIFT-CARD ACTIVITY** panel below the
missing-cards panel. It syncs SwiftPOS gift-card purchases, redemptions and
reversals from SwiftDOSnet's read-only `GET /api/gift-card-activity` (contract
§5.11) into the HHH ledger; nothing is ever written to SwiftPOS.

- **Mapping + card anchor:** consumes the Settings → SWIFT POS → GIFT CARDS
  mapping (purchase product codes / master groups, redemption finaliser media
  and media → funding source). Purchase lines match by product code
  (case-insensitive) or master group key — only lines with a non-zero quantity
  and non-zero `salesInc` count (zero-qty/modifier/discount/comment lines are
  ignored; modifiers/discounts are not separately identified by the contract
  and never guessed); redemption tenders match by media id (split tenders each
  get one event — no double counting); unmapped redemption media stay
  `UNMAPPED` and are listed for mapping. The card anchor is the receipt-header
  `memberNumber` (manual link `swiftPosMemberNumber` first, else card number);
  raw tender card fields are evidence-only booleans and are never stored or
  logged.
- **Apply rules:** events are applied chronologically to the local card
  snapshot. A single purchase on a missing/DRAFT card creates/activates
  `ISSUED` using the Phase 4 POS balance seed (`POS_ACTIVITY` provenance), and
  a sole purchase on an existing card confirms/reconciles against the
  authoritative SwiftPOS `Member_Points` balance (1 point = $1). When a run has
  multiple new events for one card, each event is applied locally first
  (purchase adds, redemption deducts, DRAFT activates, missing card is created)
  and the card's FINAL remaining balance is then compared/reconciled once
  against the POS snapshot — a same-run purchase + redemption (or redemption +
  purchase, or missing/DRAFT card sequence) that fully explains the POS delta
  produces the right final state with no false drift warning; a genuine
  residual difference is patched into the last APPLIED event with a reconcile
  warning. Redemptions use the existing status rules (partial keeps
  `ISSUED`/`SENT`, zero → `REDEEMED`); over-redemption and unknown cards are
  allowed to go negative to mirror SwiftPOS (warnings surfaced, never skipped).
  Negative lines/tenders auto-apply as `REVERSAL` events (purchase refund
  reduces amount; redemption refund restores balance). WooCommerce-funded
  tenders link an existing `WooOrder` only when unambiguous (card link first,
  else one matching amount ±48 h); otherwise label-only. History gains
  `POS_PURCHASE`, `POS_REDEMPTION`, `POS_CONFIRMED`, `POS_REVERSAL`; newly
  created cards get the GIFT CARDS membership synced best-effort (like Phase
  4); #581 reconciled cards receive POS activity while manual HHH
  redeem/reset/replace stay blocked.
- **Idempotency + concurrency:** `GiftCardPosEvent` is an append-only ledger
  with `@@unique([venueId, externalKey])` (`purchase:<txn>:<lineCounter>` /
  `redemption:<txn>:<tenderId>`; 64-bit ids stored as strings). Candidate
  externalKeys are resolved against the existing ledger BEFORE planning:
  already-recorded/overlap replays are excluded from the simulation and
  counted as `duplicates` separately (a replay-only or mixed replay+new run
  never mutates the simulated card state; a replay-only run is `COMPLETE` with
  duplicates counted). Each new apply is a transaction that inserts the ledger
  row first, then applies a conditional optimistic card update
  (`status`/`amount`/`redeemedAmount`) + history — a P2002 race duplicate is
  counted as a duplicate, and a racing manual redeem loses as a `CONFLICT`
  instead of double-applying. A per-venue `GiftCardPosSyncState` row holds the
  stream cursors and the 30-minute stale-reclaimable run lock;
  `GiftCardPosSyncRun` records counts, pages, window, cursors and a sanitised
  summary (unmapped finalisers, drift rows, warnings, duplicates). Additive
  nullable `GiftCard.swiftPosPointsBalance` / `swiftPosBalanceSyncedAt` hold the
  last POS balance snapshot for drift display.
- **Cursors + windows:** initial backfill covers the last 90 days
  (`syncStartDate` can narrow it) in two separate receipt-filtered streams
  (purchase / redemption). Contract filters are receipt-level **AND**, so
  `product` and `masterGroup` are never combined: purchase `product` is sent
  with the EXACT InventoryCode casing resolved from the cached `/api/products`
  lookup (Phase 2 config stores uppercase keys; if any code cannot be resolved,
  or master groups are also mapped, the narrow filter is omitted and the local
  classifier still applies the OR rules); a single numeric `masterGroup` is the
  fallback only when no product codes are configured; redemption sends `media`.
  Forward cursor pages (limit 500, page cap 200, cursor persisted on page cap
  for PARTIAL) are followed by a 48 h overlapping `from` window to catch
  backdated inserts; duplicates dedupe by the existing-key pre-filter / unique
  key. A stuck cursor (`hasMore` with `nextCursor === cursor` or no progress)
  stops with an error instead of reporting COMPLETE; the cursor only advances
  when a page succeeds with a `nextCursor`. One stream failing keeps its last
  good cursor and marks PARTIAL; both failing marks FAILED. Member balances
  come from the cached `/api/members` read once per run; a balance read failure
  still applies events and flags drift as unavailable.
- **Routes + schedule:** `GET /api/admin/gift-cards/pos-sync` (guard
  `performance.giftcards.view`, DB-only status) and
  `POST /api/admin/gift-cards/pos-sync` (`{ mode: 'PREVIEW' | 'APPLY' }`;
  preview `.view`, apply `.redeem`; managers venue-locked; 409 when locked /
  disabled / not connected / incomplete mapping; a SwiftDOSnet 404 returns a
  friendly 404 naming the build). `GET/POST /api/cron/swiftpos-gift-cards`
  (`CRON_SECRET`, `?force=1`) is the external fallback; the internal cron
  self-gates once per venue-local day after the venue's sales pull time. The
  panel shows LAST SYNC, APPLIED / SKIPPED / CONFLICT / UNMAPPED counts,
  unmapped finalisers, drift rows, last error, PREVIEW (with duplicates
  counted separately) and SYNC NOW. Deploy:
  additive `prisma db push` (two enums + three tables + two nullable `GiftCard`
  columns), no backfill.

---

## CELEBRATION CARDS

Printable celebration cards render on demand through
`POST /api/admin/celebrations/card-pdf` (PDF only, stateless — no new table, no
history, no #108 printer plumbing). Open **CELEBRATION CARD** from the customer
drawer or the BEO builder action row; the modal pre-fills the recipient/contact
name and event date, and lets you pick an occasion (`BIRTHDAY`, `ANNIVERSARY`,
`WEDDING`, `OTHER` with custom copy), edit the recipient, date and message,
choose a saved `PrintProfile` or the explicit **BUILT-IN A5 DEFAULT** option
(profile paper/orientation/margin/stub geometry and the venue's PRINT BRANDING
are reused; the built-in option always renders the A5 landscape default even
when the venue has a saved default profile), and see a debounced live preview before
opening the in-app PDF viewer for print/share/download.

An optional gift voucher can be attached: pick an existing `ISSUED` / `SENT`
voucher from the venue, or use the explicit **ISSUE NEW + ATTACH** button (it
calls the existing `POST /api/admin/gift-cards/issue-next?venueId=<subject venue>`
premade claim flow first, then previews the combined sheet). Opening or previewing the modal never
issues a voucher, and rendering never changes the voucher's number, amount,
redeemed amount, status, PDF snapshot or history. The voucher sits on the
detachable stub (dotted cut line) while the celebration card fills the remainder;
with no voucher attached the stub carries the venue branding, occasion and
recipient. Rendering requires `performance.giftcards.view` plus
`customers.customers.view` (customer subject) or `events.events.view` (event
subject); new-voucher issuance still requires `performance.giftcards.issue` via
the existing issue endpoint. No schema change.

---

## CUSTOM ACCESS ROLES

**Team > Roster & Pay > STAFF > ACCESS ROLES** (requires `team.staff.access`)
lets you define named access roles from the permission tree — for example a
**CALENDAR + PARKING** role granting only the Calendar area and the Parking page
(`performance.parking.view`). Each role belongs to one venue, shows its
permission summary and holder count, and can be created, edited, renamed or
archived; recreating a deleted name restores the record. Seed/migration creates
an editable **OWNER** role carrying every key on each venue — no special-case
bypass, and a removed key stays removed on later boots.

Assign one role per staff member per venue directly in the **NEW STAFF / EDIT
STAFF** form (home venue + each shared venue). Access Role is the sole
admin-side authority: a live role grants admin-panel login and exactly the
permission keys it lists; no live role means no admin access, and there is no
role-level ADMIN bypass. Manual grants, the RESTRICTED flag and the separate
ACCESS drawer are retired. Role edits take effect on the holder's next request
— no re-login.

An Access Role requires an email + password (admin-panel login); a Worker
Profile requires a PIN (worker-app login). A worker-only account gets
admin-panel login once an Access Role is assigned. Position roles, Department
and Venue remain org data and are unchanged. System actions that used to be
hardcoded ADMIN-only now map to explicit keys (`settings.system.manage`,
`settings.backups.*`, `settings.files.*`, `settings.updates.view`,
`settings.integrations.manage`, `settings.sharing.manage`,
`settings.holidays.manage`, `team.staff.purge`, `bookings.bookings.override`,
`team.staff.access`).

---

## STAFF DIRECTORY & SUMMARIES (WORKER & ADMIN)

Managers get one per-person summary in two places that share the same builder and
component: the manager-only worker page **`/w/team`** (dashboard **STAFF DIRECTORY**
tile) and **Team > Roster & Pay > STAFF > SUMMARY** on the admin panel.

- **Worker directory** — square tiles of the session venue's operational staff
  (home + live shared-in; ADMIN_ONLY excluded), grouped by derived Position (same
  grouping as roster/availability). Floor staff are redirected; access needs the
  `worker.team.view` worker-profile key.
- **Summary boxes** — Training, Shifts (next 14 days + open-shift claims),
  Availability (today + next 7 days; PARTIAL counts as available),
  Activity (last 30 days: DONE tasks, guide completions, notice acks, approved
  clock hours), Staff breaches, Parking (staff plate + pending requests),
  Licences (`team.licences.view`) and Permissions & access (per-venue Access
  Role + effective admin permission areas, Worker Profile + effective worker
  areas, work-profile roster visibility and venue access). Boxes are
  permission-stripped server-side using the viewer's Access Role keys at the
  venue; a denied box is rendered **NO ACCESS** (its query is skipped and its
  data omitted). Number plates require `settings.integrations.manage` and
  resolve through the shared Free the Parking source (a broken share fails
  closed).
- **Routes** — worker-session `GET /api/worker/staff-directory`,
  `GET /api/worker/staff-directory/[id]`, and admin `GET /api/admin/staff/[id]/summary`
  (all read-only, `no-store`). No schema change. Worker deep links
  `/w/training-status?staffId=` and `/w/breaches?staffId=` prefill the person;
  admin box taps deep link with `?staffId=` (prefills the person on the training
  status board, roster, availability, staff breaches, licences and reports).
  The admin summary is read-only; edit Access Roles and Worker Profiles in the
  Staff form.
- **Known limitation:** `/w/training-status` still calls admin APIs, so a manager
  logged in by PIN only (no admin cookie) may get a failed load there; the
  summary itself is served by worker-session routes.

---

## WORKER ACCESS PROFILES

**Team > Roster & Pay > STAFF > WORKER PROFILES** (requires
`team.staff.access`) lets a venue create and manage named profiles for the
**worker app**: each profile is a set of `worker.<area>.<function>` keys
covering the worker screens/tiles (tasks, notices, guides, schedule,
availability, shifts, time clock, floor plan, stocktake, deliveries, kitchen,
food safety, events, gift cards, parking, breach notices, staff breaches,
training status, staff directory, tips, help) and key actions (e.g. task/guide/
event authoring, notice management, delivery recording, supplier contact & rep
details on deliveries (`worker.deliveries.contacts`), stocktake counting,
clocking in, kitchen status, gift-card issue, tips approve/issue, staff-breach
create/resolve, floor-plan manage). Profiles are venue-owned, created from a
preset or the grouped checklist, and editable/archived; deleting a profile
still assigned to staff returns **409 IN USE** (unassign or move people first).

A Worker Profile is the **sole** worker-app authority: picking a profile grants
exactly the worker screens/actions in that profile (no baseline/intersection and
no ADMIN/unrestricted-manager override). No live profile — or a dead/deleted
profile — denies every worker key. Assign one profile per staff member per venue
in the **NEW STAFF / EDIT STAFF** form. `Staff.workProfile` is only the
roster-visibility choice (`OPERATIONAL` vs `ADMIN ACCESS ONLY — NOT ROSTERED`);
it no longer gates worker login or worker access, so a not-rostered admin with a
Worker Profile can still open worker view. The **HIDE PAY** option
(`Staff.payHidden` + `team.payroll.viewhidden`) stays a separate toggle.

Enforcement is server-side: every non-infrastructure `/api/worker/**` route calls
the shared `requireWorkerKey` guard (with a coverage test), each worker page
renders **ACCESS DENIED** when its profile excludes the area, and
`/api/worker/access` feeds the dashboard so disallowed tiles are hidden and
their fetches skipped. The worker routes for login/logout/switch, session,
uploads, weather and `/api/worker/access` are the documented infrastructure
allowlist.

**New-permission review prompt:** a release that adds a worker key leaves it
unreviewed per venue; the worker-profiles panel shows a review strip (new keys,
profiles missing them) and the admin dashboard ATTENTION block shows a yellow
line until **MARK REVIEWED** persists the current key set for that venue.

**Legacy data migration:** the boot script `db:migrate-access-unification` maps
legacy ADMIN → OWNER at every live venue, unrestricted MANAGER → FULL MANAGER
(all keys except the new system-only keys), restricted/custom role + manual
grants → the matching/existing or a materialised role, floor STAFF → no access
role, and operational staff → a Worker Profile carrying exactly today's
effective worker keys (ADMIN_ONLY gets none by default). Existing live
assignments and later edits are preserved; the migration is idempotent.

---

## ENVIRONMENT VARIABLE REFERENCE

These are the only variables you set (in Portainer's stack env, or in `.env`
for plain compose). Everything else is derived automatically.

| Variable | Required | Default | Description |
|---|---|---|---|
| `INSTANCE_NAME` | **Yes** | `hospo-ops` | Unique name for this instance. Drives container names (`{name}-app`, `{name}-db`). Use a different value per stack for multi-instance deploys |
| `DB_PASSWORD` | **Yes** | — | PostgreSQL password |
| `NEXTAUTH_SECRET` | **Yes** | — | Admin session signing secret (`openssl rand -base64 32`) |
| `WORKER_SESSION_SECRET` | **Yes** | — | Worker PIN session signing secret (`openssl rand -base64 32`) |
| `PARKING_SECRET_KEY` | No | derived from `NEXTAUTH_SECRET` | Key for the ADMIN-only PIN/code reveal (parking kiosk code, parking type PINs, staff floor PIN). Values are stored as a hash **plus** an AES-256-GCM encrypted copy; rotating this key — or rotating `NEXTAUTH_SECRET` while this is blank — makes existing copies unrevealable. The old PIN still verifies, and an admin sets a new one to reveal it again |
| `APP_URL` | **Yes** | — | The one public URL (incl. port if not 80/443). Drives admin login **and** QR codes |
| `APP_PORT` | No | `3000` | Host port the app is published on. **Must be unique per stack** for multi-instance deploys |
| `APP_NAME` | No | `HOSPO OPS` | Display / white-label name |
| `DB_USER` | No | `hospo_ops_user` | PostgreSQL username |
| `DB_DATA` | No | `postgres_data` | Where PostgreSQL stores its data. Default is a named Docker volume (auto-scoped per stack). Set to a host path (e.g. `/mnt/data/db`) for a bind mount |
| `UPLOADS_DATA` | No | `uploads_data` | Where task photos / uploads are stored. Default is a named Docker volume (auto-scoped per stack). Set to a host path (e.g. `/mnt/data/uploads`) for a bind mount |
| `WORKER_SESSION_EXPIRY_MINUTES` | No | `15` | Fallback worker idle timeout when a venue leaves its WORKER SESSION setting blank/0 |
| `INTERNAL_CRON` | No | `true` | Built-in scheduler (daily expiry scan, SwiftPOS + parking health checks, daily iVvy sync at 06:00, daily SwiftPOS staff snapshot at 07:00, daily feedback source sync at 09:00, per-venue SwiftPOS sales pull and gift-card activity sync at each venue's pull time, hourly weather sync for venues with a saved location). Set `false` to use an external scheduler instead (`/api/cron/weather`, `/api/cron/ivvy`, `/api/cron/swiftpos-staff`, `/api/cron/feedback`, `/api/cron/swiftpos-sales` and `/api/cron/swiftpos-gift-cards` cover weather, iVvy, the clerk snapshot, feedback connectors, the sales pull and the gift-card activity sync) |
| `CRON_SECRET` | No | — | Bearer token for the `/api/cron/*` endpoints — only needed for external schedulers or manual triggers |
| `GOOGLE_OAUTH_CLIENT_ID` | No | — | Google Cloud Web OAuth client id for the feedback SOURCES Google Business Profile reviews connection (#617). Optional — CSV import and public URL fallback work without it |
| `GOOGLE_OAUTH_CLIENT_SECRET` | No | — | Matching OAuth client secret (deployment-level; required to connect/refresh Google reviews). Never returned or logged |
| `GOOGLE_OAUTH_REDIRECT_URI` | No | `<APP_URL>/api/admin/feedback/google/callback` | Optional explicit OAuth callback URL override; must exactly match the Google Cloud authorised redirect URI |
| `GOOGLE_REVIEWS_DAILY_REQUEST_LIMIT` | No | `100` | Per-venue hard cap on server-side Google API requests per UTC day (token exchange/refresh/revoke, accounts/locations, reviews pages; blank/invalid falls back to default) |
| `GOOGLE_REVIEWS_MONTHLY_REQUEST_LIMIT` | No | `1000` | Per-venue hard cap on server-side Google API requests per UTC month (blank/invalid falls back to default) |
| `AUTOMATION_SECRET_BROKER` | No | `none` | `none` disables the supplier-document automation secret broker. `vaultwarden` resolves portal logins from the optional Vaultwarden stack (`docker-compose.vaultwarden.yml`). Fails closed |
| `VAULTWARDEN_URL` | No | — | URL the app uses to reach the Vaultwarden vault (private TLS hostname or `http://<instance>-vaultwarden:80`). Must be http(s) |
| `BW_CLIENTID` | No | — | Personal API key **client id** of the dedicated vault machine account |
| `BW_CLIENTSECRET` | No | — | Personal API key **client secret** of that machine account |
| `BW_PASSWORD` | No | — | Master password of that vault account — a **deployment secret**. Unattended runs unlock with it; never commit or log it |

> `DATABASE_URL` and `NEXTAUTH_URL` are **not** set by hand — the compose file
> builds `DATABASE_URL` from `DB_USER`/`DB_PASSWORD` and derives `NEXTAUTH_URL`
> from `APP_URL`. Uploads and database storage use `UPLOADS_DATA` / `DB_DATA`
> (named volumes by default, or host paths for bind mounts).

---

## WOOCOMMERCE (GIFT CARDS ONLY)

The old two-way WooCommerce product/order sync was **retired in #60 Phase 0** —
HOSPO OPS no longer pulls products or orders from a store, stores Woo REST
credentials, creates webhooks, auto-seats store orders or pushes menu changes
back to WooCommerce. The dormant `lib/woo-*` helpers and historical `WooOrder`
rows remain for a future re-integration only.

What still works with the WordPress plugin (`resources/WooPlugin`, v0.8.0+):

- **Gift-card category link** — `/admin/gift-cards` has a **WOOCOMMERCE** popup
  (top button, lazy-mounted like the other gift-card popups) to edit the
  venue's store category by hand: numeric category id + display name
  (`Venue.giftCardWooCategoryId` / `giftCardWooCategoryName`; no WooCommerce
  REST calls). `GET/PUT /api/admin/gift-cards/woo-settings` (guards
  `performance.giftcards.view` / `performance.giftcards.issue`, manager
  venue-locked, venue-scoped, positive whole-number id, name ≤ 100 chars;
  blank id unlinks and clears the name). `/api/public/config` serves it as
  `giftCardCategoryId` / `giftCardCategoryName`.
- **WooCommerce purchases → pending issue (#609, phase 2 of #605)** — the
  plugin pushes gift-card orders directly with the venue API key
  (`POST /api/public/woocommerce/gift-card-orders`: strict bounded payload
  validation, idempotent per `(venueId, wooOrderId)`, venue-scoped; nothing
  written back to Woo). Additive `GiftCardWooPurchase` (`PENDING | ISSUED |
  CANCELLED | VOIDED`, order refs, paid/paidAt, customer, message, summed
  amount, line snapshot, refunded total, warning, `giftCardId?`, timestamps;
  `@@unique([venueId, wooOrderId])`; no `WooOrder` stub and
  `GiftCard.wooOrderId` untouched). The plugin schedules background pushes on
  order created/paid/status change/refund (checkout never blocks), retries
  failures and exposes SYNC NOW / RETRY SYNC on the wp-admin order box.
  **Gift Cards → WOO PURCHASES** (top button popup; `GET
  /api/admin/gift-cards/purchases`, `performance.giftcards.view`) lists
  purchases with **ISSUE** (`POST .../[id]/issue`, `performance.giftcards.issue`,
  paid only, idempotent; consumes the next premade card with the summed gift
  amount/customer/message, links it and logs history) and **VOID** (`POST
  .../[id]/void`, `performance.giftcards.redeem`; manager venue-locked).
  **SwiftPOS controls the credit (Q1=B):** after ISSUE the card shows the
  expected face value as `AWAITING SWIFT POS CREDIT` and is not spendable in
  HHH — redeem/reset/replace and amount/status edits are blocked server-side
  and hidden in the admin card list/modal and worker app. The existing
  SwiftPOS activity sync recording `swiftPosBalanceSyncedAt` /
  `swiftPosPointsBalance` flips the derived state to `SWIFT POS CONFIRMED`
  (or `EXPECTED $X → SWIFT POS $Y (RECONCILED)` on drift; no new GiftCard
  columns, no sync-engine edits); never credited stays awaiting until an
  admin VOID. Refund/cancel before issue cancels the pending purchase; after
  issue it voids the card (purchase `VOIDED` terminal, history notes SwiftPOS
  credit removal; `REDEEMED`/`EXPIRED` cards left with a warning; partial
  refunds only flag review). `/api/admin/gift-cards` exposes the purchase
  order number (`wooOrderNumber`/`wooPurchase`/`wooCreditState`), and
  `/api/public/orders/[wooOrderId]/gift-card-pdf` resolves purchase → linked
  card (404 while pending; legacy `WooOrder` fallback). Deploy: additive
  `prisma db push` only, no backfill.
- **Custom-amount gift cards (#610, phase 3 of #605)** — a product in the
  linked GIFT CARDS category can enable **Custom amount gift card** with
  min/max/step in the plugin's product data panel (fixed denominations stay as
  the variable product). Classic/Divi checkout shows a number field per
  custom-amount line (`_hospo_custom_amount[<cart key>]`); the Blocks/Store API
  checkout renders an additional amount field (`hospo-ops/gift-card-amount`,
  one field applied to every custom-amount line; requires WooCommerce 8.9+ for
  the Blocks additional checkout fields/validation API — older WooCommerce
  falls back to classic/Divi only) backed by the `hospo-ops-custom-amount`
  Store API extension update callback. The plugin validates
  blank/min/max/step server-side (and client-side) — Blocks checkout aborts a
  missing/blank/invalid amount with a Store API 400 error and recalculates
  totals for submitted values so a tampered POST cannot leave a stale price —
  sets the WooCommerce line price to the entered amount itself (never trusts a
  posted price), stores `_hospo_gift_card_amount` on the order item and pushes
  `customAmount` on the line snapshot. The app's strict payload parser
  (`lib/gift-card-woo-purchases.ts`) validates `customAmount` as a bounded
  positive amount and keeps it in the line snapshot (no new columns); the
  expected card value remains the summed line totals (GST/tax included as the
  order total), and mixed fixed + custom lines still combine into one card.
- **Checkout + email PDFs** — the plugin reads `/api/public/config`. With a
  linked category, gift-card products show the optional gift-message field at
  checkout and the app-issued gift card PDF is attached to paid order emails
  (plus the wp-admin order box **VIEW GIFT CARD PDF** / **RESEND GIFT CARD
  EMAIL**). Unlinked category = no gift-card message, purchase push, PDF
  attachment or admin box; the plugin never guesses by SKU.
- **Plugin settings** — enter the app URL + an API key from **Admin → Settings
  → GENERAL → EXTERNAL API** and TEST CONNECTION. CONNECT / DISCONNECT and
  webhook pairing are gone, and the plugin stores no WooCommerce credentials.
- **Booking widget / checkout dining details** — the plugin's
  `[hospo_booking]` widget and dated-order checkout helpers remain, though
  store orders are no longer imported into HOSPO OPS. The local Orders page is
  still available for hand-raised orders; nothing syncs with a store.
- Setup guide: [`SOP-WOOCOMMERCE.md`](SOP-WOOCOMMERCE.md) (marks the retired
  sync vs the current gift-card-only flow).

---

## CLOUDFLARE ZERO TRUST / TUNNEL

If you expose the app through a Cloudflare Tunnel:

1. **Point the tunnel** at the app container — public hostname
   `hospo.example.com` → service `http://<instance>-app:3000`, where `<instance>`
   is your `INSTANCE_NAME` (default `hospo-ops`). Or point it at `http://<host-ip>:<APP_PORT>`.
2. **Set `APP_URL=https://hospo.example.com`** (no port). This makes admin login
   cookies and the QR codes all use the HTTPS hostname. With a tunnel you don't
   need to publish `APP_PORT` on the host at all.
3. **Cloudflare Access policies — exempt the worker paths.** Floor staff don't
   have Cloudflare accounts, so an Access policy covering the whole site will
   block them at the QR-code login. Add a **Bypass** (public) policy for:
   - `/w/*` — worker PIN login + task view
   - `/api/worker/*` — worker API
   - `/api/upload/*` — task photos
   - `/api/cron/*` — only if you use an external scheduler (bearer-token protected)

   Keep `/admin/*` and `/api/admin/*` behind Access for an extra auth layer if
   you like — the app still requires its own admin login on top.

> **Note on HTTP vs HTTPS cookies:** over HTTPS (Cloudflare) everything works.
> If you *also* browse via plain `http://<lan-ip>:<port>`, the secure session
> cookies won't be sent and login will appear to loop — pick the HTTPS hostname
> as your primary `APP_URL` and use that consistently.

---

## HOW TO UPDATE

The image rebuilds automatically on GitHub whenever code is pushed. To pull the
new image onto your server:

**Portainer:** open the stack → **Update the stack** → tick **Re-pull image and
redeploy** → **Update**.

**Plain compose:**

```bash
cd heavens-hospo-helper
docker compose pull      # fetch the latest image from GHCR
docker compose up -d     # recreate the app container
```

Database migrations run automatically inside the container on every start, so
schema changes are applied for you. (To auto-update without clicking, point
[Watchtower](https://containrrr.dev/watchtower/) at the `<instance>-app` container.)

---

## TROUBLESHOOTING

**No published port on the app container / can't reach the site.**
The container publishes port `3000`. Make sure you deployed *this* repo's
top-level `docker-compose.yml` (not a hand-pasted older copy). In Portainer use
**Stacks → Add stack → Repository** with compose path `docker-compose.yml`, so
you always get the current file with the `ports:` mapping. After deploy, the
`<instance>-app` container should show `0.0.0.0:3000->3000/tcp`. If you set
`APP_PORT`, it shows that host port instead.

**`unauthorized` when pulling the image.**
The GHCR package must be public (or add GHCR credentials in Portainer). See the
note under "With Docker" above.

**Admin login redirect loops or QR codes point to the wrong host.**
`NEXTAUTH_URL` and `APP_URL` must match the exact URL you open in the browser,
including the port. Fix them in the stack env and redeploy.

---

## BACKUP (POSTGRESQL DATA)

The PostgreSQL data is stored in a Docker volume or bind mount (controlled by
`DB_DATA` — default named volume `postgres_data`, or a host path). To back it up:

```bash
# Dump to a file
docker compose exec db pg_dump -U $DB_USER hospo_ops > backup-$(date +%Y%m%d).sql

# Restore from a file
docker compose exec -T db psql -U $DB_USER hospo_ops < backup-20240101.sql
```

Set up a cron job to run the dump command daily and copy it off-server.

### In-app scheduled backups

**Settings → GENERAL → BACKUP & RESTORE → SCHEDULED BACKUPS** (admin only) can
also write a backup inside the app every day. Choose the time (`DEFAULT_TIMEZONE`,
02:00 by default), whether uploaded files are included, and how many archives to
keep. Archives are JSON exports written to the `backups/` folder on the
`UPLOADS_DATA` volume as `backup-YYYY-MM-DD-HHmm.json`, visible under
**Settings → FILES → BACKUPS** and accepted by the normal restore flow. Old
archives are pruned after a successful run; the newest is never deleted. A failed
run is shown on the Settings panel and in the dashboard **ATTENTION** widget.

If you run with `INTERNAL_CRON=false`, call `GET /api/cron/backup` with
`Authorization: Bearer $CRON_SECRET` from your own scheduler — it runs the same
once-per-day due check.

Copy the volume off the host with your usual tool. The app never executes
arbitrary commands and does not ship an S3 client:

```bash
# rsync the uploads volume (media + kept backups) to another machine
rsync -a user@host:/path/to/uploads/ /backups/hospo/uploads/

# or snapshot the archives with restic / borg
restic backup /path/to/uploads/backups
borg create /backups::hospo-{now} /path/to/uploads
```

Set `UPLOADS_DATA` to a host path (bind mount) if the host should see the
archives directly rather than through `docker compose cp`.
