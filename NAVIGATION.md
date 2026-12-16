# HOSPO OPS — FULL NAVIGATION MAP

Everything a user can navigate to, what it does, and how it's organised.
Use this as the source of truth for re-organising the IA.

---

## 1. ADMIN PANEL (desktop, /admin) — left sidebar

Two render modes: static sidebar on desktop, burger-drawer on mobile.

Clicking a **group header** jumps to that group's first subpage (deep-linked
with its default sub-tab, e.g. OPS HUB → Menu & Services → MENUS & CATEGORIES); the
`▸/▾` button beside the header expands/collapses the group.

```
┌──────────────────────────────────────────────────────────────┐
│ BRAND / VENUE SWITCHER  (top of sidebar — sets active venue) │
├──────────────────────────────────────────────────────────────┤
│ ▾ DASHBOARD (the "Now")                                       │
│     OVERVIEW          /admin                                 │
│     CALENDAR          /admin/calendar                        │
│     KITCHEN           /w/kitchen (worker view)               │
│ ▾ OPS HUB (the "Doing")                                       │
│     MENU & SERVICES   /admin/ops?tab=menu                    │
│     BOOKINGS          /admin/ops?tab=bookings                │
│     ORDERS            /admin/ops?tab=orders                  │
│     CUSTOMERS         /admin/ops?tab=customers               │
│     INVENTORY & STKTE /admin/ops?tab=inventory               │
│ ▾ EVENTS (the "Events")                                       │
│     ENQUIRIES         /admin/events?tab=enquiries            │
│     BEO PLANNER       /admin/events?tab=events               │
│     PIPELINE          /admin/events?tab=pipeline             │
│     EVENT TEMPLATES   /admin/events?tab=templates            │
│     REQUESTS          /admin/events?tab=requests             │
│     BLOCK LIBRARY     /admin/events?tab=library              │
│     ROOMS & PLANS     /admin/events?tab=rooms                │
│ ▾ TEAM & EXECUTION (the "People")                            │
│     ROSTER & PAY      /admin/team — STAFF·LICENCES·ROSTER·   │
│                       MEETINGS·AVAIL·CLOCKS·BREACHES·        │
│                       STAFF BREACHES·PAYROLL                 │
│     DAILY TASKS       /admin/execution — TASKS·REVIEW·       │
│                       FOLLOW-UPS                             │
│     TRAINING          /admin/training — PLAYBOOK·PATHWAYS    │
│     NOTICES           /admin/notices                         │
│ ▾ COMPLIANCE (the "Safe")                                      │
│     FOOD SAFETY       /admin/compliance — TASKS·DELIVERIES·   │
│                       RECORDS·PROVEN METHODS·SUPPLIER CERTS· │
│                       ALERTS·LOGGERS                          │
│ ▾ PERFORMANCE (the "Results")                                 │
│     REPORTS · BUDGET · TIPS · GIFT CARDS                      │
│ ▾ SETUP & CONFIG (the "Plumbing" — bottom)                    │
│     SETTINGS          /admin/settings - 14 tabs (below)       │
│ SIGN OUT                                                     │
└──────────────────────────────────────────────────────────────┘
```

### DASHBOARD group

| Item | URL | What it does |
|---|---|---|
| **Overview** | `/admin` | Landing page. Venue overview: today's due tasks, overdue/missed last 7 days, par-level alerts, stocktake pending, guides completion %, timeclock summary, orders/booking quick stats. Live sources auto-refresh about every 60 s while the tab is visible (paused when hidden; due sources refresh on focus/visibility-change), with `LAST UPDATED HH:mm` and a manual REFRESH in the header; transient failures keep the last good data with a subtle warning, and the layout request is one-shot. A shared **SWIFT POS LOCATIONS** filter bar above the grid (`ALL` + the venue's configured SwiftPOS locations) applies to every SwiftPOS widget — `LIVE STAFF`, `SALES TODAY — BY LOCATION`, `SALES VS BUDGET`, `COVERS VS BOOKINGS`, `LIVE DOCKETS` and `DATA HEALTH` — and is saved per user in the dashboard layout (`settings.swiftposLocations.locations`, legacy `swiftposSales.locations` fallback). Widgets include **LIVE STAFF** (clocked-in people, today's published roster with LATE / NO SHOW / OUTSIDE ROSTER flags, rostered vs actual hours/cost, labour % of sales, linked SwiftPOS clerk sales/SPLH and unlinked clerks; with a location filter SwiftPOS clocks, clerk sales, SPLH and unlinked clerks are scoped while local HOSPO clocks/roster/cost stay venue-wide with a caption, and untagged SwiftPOS clocks stay visible with a note; wage fields only with `team.payroll.view`, POS only with `ops.inventory.view`, and ADMIN on ALL VENUES sees SELECT A VENUE) and **SALES TODAY — BY LOCATION** (today's SwiftPOS sales by POS location from `GET /api/admin/swiftpos/sales/summary` — gross GST-inclusive/net/receipts/avg (vendor full-set totals only when no locations are configured; with a configured list, out-of-config rows are dropped and totals recomputed from the kept rows), per-location rows limited to configured locations, scoped by the shared location filter (repeated `location=` server fan-out capped at 4 concurrent calls / merge), COMPLETE/PARTIAL/TRUNCATED, venue-local trading-day label, configurable refresh cadence from Settings → SWIFT POS → SALES REFRESH (MIN), hidden without `ops.inventory.view`; ADMIN on ALL VENUES sees SELECT A VENUE) and **SALES VS BUDGET** (today's SwiftPOS gross/net/receipts/avg against the day's budgeted REVENUE paced linearly across the venue trading day — expected to date, variance $/% and AHEAD/BEHIND/ON TRACK, no-budget / zero-budget states, with the pace percentage labelled BUDGET ACHIEVED — plus **TODAY — BUDGET ACHIEVEMENT** (today's full budget, actual sales, signed variance, % achieved) and **MONTH TO DATE** (range caption such as 1 DEC – 15 DEC following the venue trading-day date key, budget to date from live REVENUE allocations, month-to-date actual sales from one cached read-only `groupBy=day` call, signed variance, % achieved; NO MONTH BUDGET SET, zero-budget month variance = actual and —, and a local MONTH-TO-DATE SALES UNAVAILABLE note that never flips the widget to PARTIAL) and the 24-hour `groupBy=hour` sales chart with the current venue-local hour highlighted from `GET /api/admin/swiftpos/sales/summary?pace=1`; the budget blocks are omitted without `performance.budget.view` at the venue, the linear-pace/trading-day assumption is stated on the card, COMPLETE/PARTIAL/TRUNCATED + LAST UPDATED, same refresh cadence and hidden without `ops.inventory.view`; ADMIN on ALL VENUES sees SELECT A VENUE) and **COVERS VS BOOKINGS** (today's SwiftPOS guest covers against local booked pax from `GET /api/admin/dashboard/covers` — booked pax = live bookings excluding CANCELLED/NO_SHOW and EVENT-pushed duplicates plus CONFIRMED/IN_PROGRESS/COMPLETED events, POS covers/receipts/adult/child/gross, signed walk-ins = POS covers − booked pax (never clamped), spend per cover = gross ÷ covers (`—` at zero covers); covers are a receipt-header fact so counter/takeaway receipts carry none and no head-count is invented, COMPLETE/PARTIAL/TRUNCATED + LAST UPDATED, venue trading-day assumption stated on the card, hidden when not connected or without `ops.inventory.view`; ADMIN on ALL VENUES sees SELECT A VENUE). Quick actions: + TASK, + STAFF, + QR CODE (jump to the hubs) |
| **Calendar** | `/admin/calendar` | Month calendar combining staff shifts (roster) + approved time off + calendar events. Manage shifts; time-off/availability confirmations live in TEAM → AVAILABILITY (the calendar banners pending days with a link). Tabs: PLANNER (event calendar), LOADED ROSTER (iframe embed), EVENTS (Google Calendar embed). Calendar notifications (closed/activation notices over a Notice) and manager meetings each get their own day line (▬ notification, ◊ meeting, full list in the day popup); meetings open in Team → MEETINGS and only appear for viewers with the meetings grant. Licence expiries (⚠ LIC) and duty manager changes show only for viewers with the licences grant: ◆ DUTY MGR · first name on the effective date (every covered day for temporary/acting periods) and ⚠ DUTY MGR DUE · first name on the outstanding 2-working-day deadline day (legend DUTY MANAGER CHANGE / DUTY MANAGER DUE; the day popup lists DUTY MANAGER CHANGES and opens the change via `?tab=licences&change=<id>`). Syncs external feeds (.ics / Google) server-side. Shows NZ rest/meal break entitlements per shift. When the venue has a weather location, a compact strip shows the selected day's condition, min/max °C, rain chance, wind (arrow points where it blows TO) and the deck GOOD/BAD verdict; month cells carry a small condition icon. Hidden entirely without coordinates |
| **Kitchen** | `/w/kitchen` | Worker-side kitchen view opened from admin: today's order items grouped by table with allergy badges, prep totals grid, per-dish COOK / READY / SERVED buttons, outstanding/ready/served header counts and a WAITING n M amber cue, auto-refresh 15s |

### OPS HUB group

The five daily-operations areas are sidebar items (each deep-links into
`/admin/ops` with its `?tab=` preset). A page's sticky top bar shows **only
that area's fine tabs** (section 2). Old standalone pages redirect here.

| Item | URL | What it does |
|---|---|---|
| **Menu & Services** | `/admin/ops?tab=menu` | MENUS & CATEGORIES · SERVICES (see section 2) |
| **Bookings** | `/admin/ops?tab=bookings` | DIARY · TABLE · DELETED (see section 2) |
| **Orders** | `/admin/ops?tab=orders` | ALL · SERVICE · KITCHEN · FOH · PRODUCTION · DOCKETS (see section 2) |
| **Customers** | `/admin/ops?tab=customers` | CUSTOMERS (real Customer records: one row per person with bookings/orders/events/memberships counts, last activity, membership names, search by name/phone/email; UNLINKED BOOKINGS panel with LINK / CREATE; drawer with unified timeline, edit, MERGE INTO…, UNLINK, HIDE/RESTORE and SHOW HIDDEN) · CUSTOMER DATABASES (imported member groups, HubSpot CSV import, SwiftPOS export, gift-card members, parking-type link) · PARKING MEMBERS (real 4-hour membership list) |
| **Inventory & Stocktake** | `/admin/ops?tab=inventory` | INVENTORY · RECIPES · MENU ITEMS · PANTRY BIBLE · STOCKTAKE · PURCHASING · INVOICES · AUTOMATION (see section 2) |

### EVENTS group

| Item | URL | What it does |
|---|---|---|
| **Enquiries** | `/admin/events?tab=enquiries` | First-visit intake (status ENQUIRY). **+ NEW ENQUIRY** starts from the venue's **master template**; a simplified editor captures contact/date/pax/notes + the template's areas. **CONVERT TO BEO** advances it into the BEO lifecycle and jumps to the planner |
| **BEO Planner** | `/admin/events?tab=events` | Events/BEO list (search + status filter) → the builder: event header (type, date, times, guests, dining style, contact, menu/service/layout, push-to-bookings, deposit, notes) plus a **drag-from-library block canvas** (14 built-in typed blocks + any venue-authored custom blocks). Blocks reorder/duplicate/delete; each renders a typed config editor and a **REFERENCE (n)** button for its linked playbook guides/tasks/checklists. Live subtotal/deposit/balance, **PUSH NOW** (creates the booking + seating + pre-order), **SHARE** (mints the customer link), **SAVE AS TEMPLATE**, and **PDF** buttons (FULL / CLIENT / KITCHEN). Saves the event then its blocks |
| **Pipeline** | `/admin/events?tab=pipeline` | Kanban of every event by status (ENQUIRY → COMPLETED). Clicking a card shows its **auto-derived flow**: PLANNING areas (filled/empty), PREP (linked tasks/checklists) and EVENT DAY (run-sheet moments), plus OPEN BEO and the three PDF exports. Read-only |
| **Event Templates** | `/admin/events?tab=templates` | Reusable packages: named block sets + default menu/service/layout + default pax/style. Create/edit in a modal (block library + per-block config), APPLY creates a DRAFT event (jumps to the planner). Built-in templates are read-only; a venue template can be set as the enquiry **MASTER** (one per venue) |
| **Requests** | `/admin/events?tab=requests` | Customer-submitted queue (edit requests / approvals): PENDING/ACCEPTED/DECLINED filters, ACCEPT/DECLINE with a response note, OPEN EVENT. An accepted approval/sign-off stamps the event as customer-approved |
| **Block Library** | `/admin/events?tab=library` | Edit the block library: built-in blocks are listed read-only; **+ NEW BLOCK** authors a venue custom block (label → auto key, group, description, field builder for text/long text/number/dropdown/table-rows). Every area — built-in or custom — has **LINKS** to attach playbook guides, tasks and checklists |
| **Rooms & Plans** | `/admin/events?tab=rooms` | Sub-tabs: **TABLE PLANS** (the to-scale PixiJS editor — walls, doors, section zones, tables, setups, room photos) and **ROOM SETUPS** (venue-wide list of every named setup with pax/style/photos, linked to a room via `areaId`). **ROOMS** (event spaces / `Area` records + their calendar feeds) moved to **Settings → ROOMS** — the tab body links there. `/admin/floorplan` and `/admin/settings?tab=floorplans` redirect here |

### TEAM & EXECUTION group

| Item | URL | What it does |
|---|---|---|
| **Roster & Pay** | `/admin/team` | STAFF: staff directory + CRUD (role, email/PIN logins, work profile OPERATIONAL vs ADMIN ACCESS ONLY — NOT ROSTERED, employment, multi-venue, external IDs, GUIDES sign-off modal, ACCESS controls drawer — ADMIN grants a manager per-area access: RESTRICTED toggle, per-venue permission tree with presets, manual grants unioned with one custom ACCESS ROLE per venue + SAVE AS NEW ROLE, and home + shared venue tabs). ACCESS ROLES (ADMIN only, from the STAFF header) opens the custom user-role manager: per-venue named permission sets (create/edit/rename/delete with holder counts and the shared permission-tree checklist). WORKER PROFILES (team.staff.access; ADMIN and unrestricted managers, from the STAFF header or the ACCESS drawer) opens the venue-owned worker-app profile manager: named allow-lists of worker screens/actions from the grouped worker permission checklist, presets, holder counts, delete 409 IN USE while assigned, and the per-venue NEW WORKER PERMISSIONS review strip with MARK REVIEWED. The ACCESS drawer also has a WORKER APP ACCESS section per venue tab: DEFAULT — ALL ALLOWED or one assigned profile with a read-only effective-keys preview. Profiles only narrow the existing role/grant baseline; ADMIN and unrestricted managers always keep every worker function; unassigned staff keep the legacy default. The staff table shows an ADMIN ACCESS badge and shared-venue chips with an ALL / OPERATIONAL / ADMIN ACCESS filter; ADMIN_ONLY profiles skip venue sharing (admin access, not floor sharing), are hidden from every operational surface (roster, availability, clocks, payroll, live staff, training, tasks, tips, staff events, notices counts, licence/food-safety/breach pickers, structure and meeting metrics) and are blocked from the worker app. Existing records are kept when switching profile. Settings → SHARING counts/revokes OPERATIONAL staff shares only. ROSTER: **STAFF / EVENTS toggle** — STAFF is the staff × 7-day shift grid with coloured blocks, PUBLISH/DRAFT weeks, cost vs budget footer, ANALYZE/VISUALIZE, PRINT; EVENTS is the room × day event roster (imported calendar events per event space, including rooms shared from another venue, required-staff lines per event, FIND STAFF lists claimable shifts, claims review + cancel) and **SPACE** opens a day's room occupancy — events and bookings/holds together per room with **+ CREATE BOOKING** (a booking against the room, no event required). AVAILABILITY: confirm/decline declared unavailability + time off (PENDING queue grouped per series, TIME OFF flagged), resolve worker edit requests (APPLY/DISCARD), and a staff × week grid to override any day (past/locked/approved included, direct writes). CLOCKS: per-day timeclock table with APPROVE/REJECT/EDIT, deleted clocks, edits audit, + ADD CLOCK, ALL/HOSPO/SWIFTPOS source filter and a `SWIFTPOS` badge on imported rows; a **SWIFTPOS CLOCKS** strip shows live Touch open clocks (ON SHIFT NOW, LIVE/SNAPSHOT source marker), a read-only **FINISHED — AWAITING COMMIT** list of clocked-out Touch shifts not yet committed (clock-on/off, worked duration, location/role, LIVE/SNAPSHOT + AWAITING COMMIT; deduped by ClockingGUID against committed rows and local `TimeClock.swiftPosClockId`, no-GUID rows flagged NO GUID — MAY DUPLICATE, older builds show a not-reported notice, never imported), imports committed clocks idempotently into `TimeClock` (PENDING approval), reports skipped approved/rejected rows, lists unmatched/ambiguous clerks (ignored clerk codes excluded, live/committed/finished sources) with a STAFF SYNC shortcut, and shows NOT CONNECTED / AUTH FAILED / UNAVAILABLE / `NO LIVE CLOCKS — COMMIT IN TOUCH (POS KEY #145)` notices without breaking local clocks. PAYROLL: NZ pay periods from APPROVED clocks, PAYE/ACC/KiwiSaver engine, PAYSLIP + CSV export, PUBLIC HOLIDAYS + ALT DAYS + SETTINGS tabs. MEETINGS: manager meetings with agenda/discussion/notes/custom-field blocks, an app-data METRICS snapshot (roster/labour, budgeted revenue, SwiftPOS sales, local orders, bookings/covers, tasks, training; captured per permission with CAPTURED + REFRESH), attendees present/absent, minutes, actions with MAKE TASK, SAVE AS TEMPLATE, and a template library (create/edit/duplicate/reorder/delete, built-ins read-only). BREACHES: STAFF/CLIENT breach-notice queue with status chips, photo/PDF ticket preview and the compiled in-app PDF, WAIVE / DECLINE / MARK PAID with a required reason, and WITHDRAW. STAFF BREACHES: the staff **conduct** register (distinct from the notice queue) - filter by status/kind/severity/person/date, + NEW BREACH against another person (kind, severity, occurred date, summary, detail, optional correction guide), ACK / NOT ACKED state (the subject acknowledges their own record from the worker app), RESOLVE with a required note, REOPEN and soft DELETE. LICENCES: the staff **certificate register** - EXPIRED / EXPIRING / VALID / NO EXPIRY summary, filters by person/type/status, EXPIRING-SOONEST order, + NEW LICENCE (type, number, issue/expiry dates, notes, private certificate PDF; picking a PDF extracts number/dates/holder/type and prefills blank fields with a READ FROM PDF — CHECK BEFORE SAVING banner), ⬆ IMPORT (shared copy-paste LLM importer; CREATE only, unknown/ambiguous staff or type skipped, duplicates skipped), ⬇ PDF (filtered register report download with venue header, venue-licence block + per-type summary above the status-tinted staff rows and page-numbered footer), EMAIL TEMPLATE on a licence (DLC / POLICE subject/body, COPY buttons and mailto; recipient addresses and SELLS ALCOHOL set in Settings → GENERAL → ALCOHOL / LICENSING, no automatic send), VENUE LICENCE (off-state notice when sellsAlcohol is off; when on: current venue liquor licence + history, four types ON-LICENCE / OFF-LICENCE / CLUB LICENCE / SPECIAL LICENCE, number/licensee/premises/dates/notes, private PDF, edit/delete, venueLicenceType filter and ?venueLicence= deep link), DUTY MANAGERS / CHANGES (current appointments + employment state derived from the change history, change list with DLC/POLICE notification badges and the 2-working-day deadline, OUTSTANDING/OVERDUE filter, + NEW CHANGE for new certificate holder / temporary s.229 / acting s.230 / termination with effective dates, replacement, reason, certificate snapshot, optional linked licence and notes, MARK DLC/POLICE NOTIFIED with method/reference/note, DOWNLOAD COUNCIL FORM (prefilled Notice of Management Change PDF with one ticked section, Signature/Date left blank; 422 lists missing venue/licence/change fields; attach manually, no auto-send), copyable DLC/POLICE email template with mailto and attach reminder, edit with private DOB/residential address only on the edit-gated detail; venue contact phone/fax + signatory name/position and notification emails set in Settings → GENERAL → ALCOHOL / LICENSING; the change dates also feed the calendar — ◆ DUTY MGR effective markers, ⚠ DUTY MGR DUE deadline markers while outstanding, and `?change=<id>` opens the change once) and MANAGE TYPES (catalogue with ADD SUGGESTED TYPES; a type in use cannot be deleted). Staff rows are person-owned and visible at every venue the person works at, but only the recording venue can edit; venue licences belong to the recording venue only. The PDFs are manager-only (never served by the public upload route); expiry days show on the calendar (staff and venue licences, each with a day-popup deep link) and staff expiries in the dashboard ATTENTION line. A LICENCES action on the staff row opens that person's list. No role requirement yet (Phase 2). All tabs re-read the `admin-active-venue` cookie. **No in-page venue select** - switching venues is the sidebar `VenueSwitcher` |
| **Daily Tasks** | `/admin/execution` | TASKS: live tasks (Department → Section) + checklists (ordered live-task references) with PDF export; timed lists that aren't open yet sit at the bottom of the checklists panel under **HIDDEN — NOT OPEN YET** with **ACTIVATE NOW** (auto-resets next venue-day). REVIEW: end-of-day review per staff with notes + guide assignment. FOLLOW-UPS: competency/missed-task queue with RE-SCAN, sign-off/resolve |
| **Training** | `/admin/training` | PLAYBOOK: SOP/guide library with DRAFT/PUBLISHED workflow, audiences (dept/section/position), steps + links, competency flags, live "ON THE WORKER PHONE" visibility readout. Editor is a full-height drawer. Per-card **VIEW** (popup preview identical to the worker reader) + ⬇ PDF (reliable fetch/blob download) + checkboxes for a merged bulk PDF (`?ids=a,b,c` or all published). PATHWAYS: onboarding/progression trees — BOARD drag-editor (cards carry ↑/↓ stage shift + ✕ delete, positions persist) + TREE outline (per-row ↑/↓ reorder, S−/S+ stage, inline EDIT, ✕ delete), prerequisites, points. STATUS: every active person's required/missing/stale guides + follow-ups as GREEN/YELLOW/RED, grouped by derived Position with on-shift first, missing/stale guide titles, **MANAGE GUIDES** (opens the staff guides modal) and the SECTION REVIEWS confirm/dismiss/reopen strip |
| **Notices** | `/admin/notices` | Announcements to floor staff: priority levels, department targeting, acknowledgement tracking (GOT IT). Re-train notices auto-post here |

### COMPLIANCE group (Food Health & Safety)

| Item | URL | What it does |
|---|---|---|
| **Food Safety** | `/admin/compliance` | Chomp-style H&S hub, NZ GFMP + NZ MPI Simply Safe & Suitable (SSS) record blanks. TASKS: the Task Manager — health widget (TASKS PROVED / WITH ALERTS), ACTIVE·DRAFT·ARCHIVED tabs, TABLE/GRID views, tasks grouped FOOD/EQUIPMENT/TEAM/FACILITY with per-category + ADD, READING tasks with pass bands + critical danger bands (GFMP presets), PASS badges from the last 7 days, linked products/equipment, per-row EDIT/DUPE/ARCHIVE/DEL. DELIVERIES: supplier receipts with vehicle + per-line temperature checks (CHILLED ≤5°C, FROZEN ≤-18°C), PASS/FAIL verdicts, ACCEPT/REJECT, failed lines auto-raise alerts, plus a MANUAL NOTE action opening a DELIVERY_NOTE record. A worker's photo-only **PENDING CAPTURES** strip sits above the receipts (thumbnails, captured by/when, supplier/note, COMPLETE / DISMISS) — COMPLETE opens the normal form prefilled with the capture's photos, supplier and date, and only the saved delivery can raise verdicts/alerts. RECORDS: all SSS record types grouped into 9 categories with category/type/date/result filters, a schema-driven add/edit form with live verdict, FAIL records raising a best-effort RECORD_FAIL alert, IMPORT via the shared ImportModal (MD/LLM prompt → editable preview → commit), FULL REPORT + one PDF per category, the RECALL WATCH panel (read-only MPI recalled-food-products cross-check) and MPI/Standards resource links. PROVEN METHODS: attach to a dish, 3 consecutive PASS proof runs then weekly batch checks (FAIL resets), batch-check record action, history link and PDF report. SUPPLIER CERTS: expiry status, supplier/status filters, add/edit/delete/file upload + private view, supplier register summary, MPI public register lookup (multi-select adds certificates), PDF report; the same FOOD SAFETY CERTIFICATES panel is embedded under Settings → SUPPLIERS. ALERTS: open/resolved feed (WARNING/CRITICAL, OUT_OF_RANGE/DELIVERY_TEMP/RECORD_FAIL), resolve with note, manual raise. LOGGERS: placeholder until the sensor fleet ships (Phase 3) |

### PERFORMANCE group

| Item | URL | What it does |
|---|---|---|
| **Reports** | `/admin/reports` | Reporting suite (stock, sales, labour reports) |
| **Parking** | `/admin/parking` | REPORT: successful plate entries, already-registered and failed attempts, success rate, 90-minute kiosk vs worker counts, 4-hour counts by type (soft `SLOT_LIMIT` refusals included as failures), staff plates entered, member plates and health checks. LIVE: the cars parked right now per 4-hour type (plate, credential, claimed/expires), used vs the type's soft slot limit, the next free slot, today's soft-limit and vPermit hard-limit hits, a plate search and 30 s refresh while visible. A venue sharing FTP from another venue shows a `SHARED FROM <venue> - MANAGE FREE THE PARKING IN <venue>` banner and reads the owner's metrics/live board (#424). Linked from Settings → FTP |
| **Budget** | `/admin/budget` | Monthly weighted budget tool: REVENUE target + % category breakdowns, daily weighting profile, auto-generated daily allocations, progress vs variance, month grid |
| **Tips** | `/admin/tips` | Pooled tips with per-person approval: a new period auto-adds every active staff member (manual people can be added), enter hours and an optional share-weight override, see hours-share %, suggested weight/amount and the cash-rounded (10c) payout reconciled to the pool, progress bar, per-person APPROVE + note, and an admin-only distribution PDF. Issuance happens from the manager's worker view; FULLY_ISSUED is automatic |
| **Gift Cards** | `/admin/gift-cards` | Gift card issue/redeem lifecycle. **ISSUE GIFT CARD** opens a popup (details + amount + template preview); **CREATE GIFT CARDS** is a split SINGLE/BULK control (premakes the next `2026####`-style numbers). The YEAR filter defaults to the current venue-year (ALL available) so a refresh always shows this year's cards. Click a card → popup: edit details + private notes, status buttons (**REPLACE CARD** voids it and issues the next premade card as a corrected replacement, keeping the WooCommerce order link — resend the order email from the store to deliver the new PDF; **RESET** blanks it back to a DRAFT with the same number and history kept; **DELETE** for VOIDED cards only), the linked WooCommerce order, and a merged history feed where every row is labelled **CARD · APP / ORDER · APP / ORDER · STORE** so app actions and store activity are unmistakable. Fillable PDF templates with field mapping + LIVE preview, REPLACE/REMOVE FILE. WooCommerce box: category link, **variable gift card product** (editable name, short description, product image — paste-supported — and denominations, SAVE pushes to the store), and **SYNC WOOCOMMERCE (GIFT CARDS + ORDERS)** which pulls orders only. Products stay hidden from recipes/menus/order pickers; store purchases auto-combine into ONE issued card per order (pending-payment orders included) and the store emails carry the PDF. A PENDING PAYMENT ORDERS box (loaded live — CONFIRM PAYMENT issues the card) and a GIFT ORDERS tab (every synced gift order: line breakdown, statuses, linked cards) sit on the same page |

### SETUP & CONFIG group (bottom)

| Item | URL | What it does |
|---|---|---|
| **Settings** | `/admin/settings` | 14 tabs - GENERAL · SHARING (venue-to-venue shares: master gate, per-scope switches, outgoing/incoming, audit) · VENUE SETUP · STRUCTURE · ROOMS (event spaces + calendar feeds) · WEATHER (location + deck rules) · UNITS OF MEASURE · SUPPLIERS · QR CODES · SWIFT POS (SALES / COVERS / STAFF SYNC / MENU LINKS / MEMBERS) · IVVY (read-only bookings + BEOs) · FTP (access summary, customer kiosk, 90-minute, 4-hour parking types, guest links, staff plates, health - admin + unrestricted managers only) · FILES (admin) · UPDATES (admin) (section 3). Table plans and room setups live under Events → Rooms & Plans |

**Bottom utility links:** `✕ HEAVENLY HELP` → `/admin/help` (global in-app help catalogue, seeded from the repo and searchable) and `WORKER VIEW →`.

---

## 2. OPS HUB — one sticky top bar per area (`/admin/ops`)

The **areas** are chosen in the sidebar; the page's sticky top bar shows that
area's **fine tabs** only. Sub-tab = URL
(`/admin/ops?tab=bookings&sub=deleted`) so refresh/back/bookmark work.

```
┌──────────────────────────────────────────────────────────────────────┐
│ MENU & SERVICES →  MENUS & CATEGORIES | SERVICES                       │
│ BOOKINGS →        DIARY | TABLE | DELETED                             │
│ ORDERS →          ALL | SERVICE | KITCHEN | FOH | PRODUCTION | DOCKETS  │
│ INVENTORY & STOCKTAKE →  INVENTORY | RECIPES | MENU ITEMS | PANTRY BIBLE | STOCKTAKE | PURCHASING | INVOICES | AUTOMATION │
│ CUSTOMERS →       CUSTOMERS | CUSTOMER DATABASES | PARKING MEMBERS    │
└──────────────────────────────────────────────────────────────────────┘
```

Flow order: **Sell → Seat → Serve → Stock**.

| Tab | URL | What it does |
|---|---|---|
| **MENU & SERVICES** | `/admin/ops?tab=menu` | MENUS & CATEGORIES: pax-range menus (opt-in toggle), Woo category linking, unlinked-category rescue, and a drag-reorder **group → item** builder where each product row shows its list prices and **COGS vs price ex-GST** (EDIT opens a focused popup). SERVICES: dated ordering services (weekly slots, date exceptions, table plan, booking interval, BOOKING REQUIRED) |
| **BOOKINGS** | `/admin/ops?tab=bookings` | Table reservations. DIARY (timeline), TABLE (tables × time grid with service windows, click-to-create, drag-resize), DELETED (recover with reseat + clash guard). Booking cards have a CUSTOMER button → slide-out customer drawer. Creates calendar events |
| **ORDERS** | `/admin/ops?tab=orders` | Date-driven orders. Views: ALL / SERVICE / KITCHEN / FOH / PRODUCTION. Filters, saved views, + NEW ORDER. Detail popout: contact (VIEW CUSTOMER → drawer), booking controls, progress buttons, payment, items, Woo status push. DOCKETS: live SwiftPOS KVS board at the pass — open-table sales + `COUNTER / TAKEAWAY` straight/table-0 sales (5 s default refresh while visible, 30/60/120 min/ALL LINES windows with paid capped to 24 h), per-dish COOK/READY/SERVED with who/when + waiting age (local to HOSPO OPS), allergen badges from local menu items, ALL/OPEN/DONE + station filters, served straight tickets hide, `STRAIGHT SALES UNAVAILABLE`/truncated/not-connected/error states |
| **CUSTOMERS** | `/admin/ops?tab=customers` | CUSTOMERS: one row per real `Customer` record with counts (bookings/orders/events/memberships), last activity, membership names and search by name/phone/email (raw + normalised); SHOW HIDDEN reveals hidden customers with RESTORE. The detail drawer shows the unified timeline (BOOKINGS / ORDERS / EVENTS / MEMBERSHIPS) plus EDIT (contact/notes, re-derives match keys), MERGE INTO… (manager confirmation; re-points every record, fills blank winner fields, hides the loser, writes `CustomerMergeEvent`), UNLINK per record (household split path alongside editing the phone) and HIDE/RESTORE. UNLINKED BOOKINGS groups live bookings with `customerId: null` (SPACE HOLD excluded) by normalised phone → email → name, with LINK (resolve/create) and CREATE (fresh customer) actions. Bookings and events link/create a Customer on write (email → phone → exact name only when no email/phone; same phone = same person). CUSTOMER DATABASES: imported groups (RAYC, Yacht Club, Trust, Gift Cards) with area access, HubSpot CSV import + preview/clean/family editor, active/inactive, SwiftPOS export, the gift-card member sync, and linking a group to a parking type (SYNC TO PARKING copies members into the parking list). PARKING MEMBERS: the real membership-number database for the 4-hour kiosk (add/edit/delete, plates, type, ACTIVE/TEST badges) |
| **INVENTORY & STOCKTAKE** | `/admin/ops?tab=inventory` | INVENTORY: master-detail stock system (FOOD/BEVERAGE/OTHER categories, AVAIL = total − placed, deep fields, equipment tracking, furniture form, SHOW DELETED; regular items tagged `CUSTOM`). RECIPES: prep/BOM editor only (ingredients, PANTRY BIBLE references, sub-recipes, yield, instructions); no price/POS/image. MENU ITEMS: the sold products — optional recipe attach, price, descriptions/image, allergens (AllergenPicker), SWIFT POS code, LEDGER CATEGORY (free-text financial/budget group, also editable in PRODUCT INFO), ITEM LINKS (serves/drawdown) and EQUIPMENT. PANTRY BIBLE: searchable known-ingredient density library with BUILT-IN / CUSTOM badges and delete for venue-owned rows. STOCKTAKE: create/count/variance/sign-off. PURCHASING: purchase orders (create → send → receive, partial receipts, receipts update costs and raise PRICE MOVEMENTS). INVOICES: deterministic template-driven PDF/text import → editable preview → commit, with 3-way match badges (MATCHED/UNMATCHED/VARIANCE) and unapproved price movements. AUTOMATION: supplier-document jobs, persisted change sets (INVOICES → SAVE AS CHANGE SET stores the reviewed manual-import preview without creating the invoice) with parent/child cost/stock rows and a read-only audit drawer. Phase A only — no browser capture, secrets, approval actions or apply. STOCK PREVIEW (inventory toolbar, read-only): what an order day / SwiftPOS range / completed stocktake WOULD deduct, per item, with the ledger balance, warnings and the proposed posting key — nothing is posted (#116 Phase 0).

All areas follow the sidebar's active venue; old standalone URLs redirect here
keeping other query params.

---

## 3. SETTINGS - the 14 tabs (`/admin/settings`)

| Tab | What it does |
|---|---|
| **GENERAL** | Integrations (Loaded roster embed, Google Calendar link + calendar import on/off + auto-refresh interval), WooCommerce (store keys, webhook secret, order field mapping, API keys — plugin-paired stores show MANAGED BY PLUGIN read-only with MANUAL OVERRIDE), DEMO VENUE, BACKUP & RESTORE, NZ break entitlements, default venue, change password/PIN. Venue sharing moved to **SHARING** |
| **SHARING** | Venue-to-venue sharing control surface (#322/#423/#424; ADMIN + unrestricted managers). Master **SHARING ENABLED** gate + per-scope switches (**STAFF / PRODUCTS / ROOMS / WOO / IVVY / SWIFTPOS / FREE THE PARKING / LOCATION** - the last three default OFF on legacy venues), OUTGOING (what this venue shares, to which venue, item count, last actor/time, status, REVOKE) and INCOMING (what it receives, source status, count, MUTE/UNMUTE or DETACH), the Woo/iVvy/SwiftPOS/FTP/Location source pickers (the source must share that scope; FTP is single hop and owner-only write), and the append-only grant/revoke/mute audit. Revokes are soft and re-sharing revives the same rows. Shared SwiftPOS connection/settings, FTP setup and location coordinates/label resolve live from the source; edits from either side write the shared source record (FTP is read-only at the receiver behind a `SHARED FROM <venue> - MANAGE FREE THE PARKING IN <venue>` banner); revoking/link changes invalidate receiver caches |
| **VENUE SETUP** | Stand up a venue in one place: **LOCATION** (address, Open-Meteo GEOCODE, lat/lon, map preview, timezone confirmation and the WEATHER toggle — hidden module until saved + enabled; when the venue shares another venue's location a **LOCATION SHARED FROM &lt;venue&gt;** banner shows, coordinates/label resolve from and save to the shared source, while WEATHER ENABLED/rules/timezone stay local), **venues** (add / remove test ones), **roles** (Positions — with training requirements, team readiness, default access, per-role rate), **departments** and **sections** (add / edit / delete without leaving the page) |
| **STRUCTURE** | The org tree + workflow node map (TREE/MAP) — moved here from the sidebar |
| **ROOMS** | Event spaces (Areas) as a compact table (name, pax max, table plan, calendars) with a modal editor per room. Calendars are attached to a room or deliberately UNASSIGNED — a calendar never creates a room. A room can be a **combined room** made of two or more component rooms (`COMBINE` / `EDIT COMPONENTS`; `COMBINED` badge, `INCOMPLETE — 1 ROOM` warning, `PART OF <combination>` on components) — components stay individually bookable and one may belong to several combinations. Owners share a room from the modal's **SHARE THIS ROOM WITH** picker, which lists every live venue; shared-in rooms show `SHARED FROM <owner>` read-only. Also lists likely-junk rooms (names that look like calendar ids) with RE-HOME / REMOVE. Guarded by the `team` grant (the room/calendar APIs use `team.roster.view|edit`) |
| **WEATHER** | Deck rule editor (#234). Rules are GOOD/BAD, one metric (wind direction, wind speed or rain), an optional 16-point compass multi-select, optional min/max (km/h or mm) and a lead time. Scope is venue-wide (the fallback) or one Area; when GOOD and BAD both match, **BAD wins** and both are listed. No rules = raw conditions only, never a guessed verdict. TEST AGAINST FORECAST evaluates the saved rules against the cached Open-Meteo forecast. Alerts go to **all staff** as one pinned IMPORTANT in-app notice per rule per day (read-only audience, no email). Guarded by `dashboard.overview.view|edit` |
| **UNITS OF MEASURE** | UOM list + CRUD with base-unit ratios and kind (VOLUME/MASS/COUNT) |
| **SUPPLIERS** | Supplier list + CRUD (used by inventory equipment tracking). Selecting a supplier shows the purchasing panel: SUPPLIER SKUs (SKU → inventory item + purchase price), LINE ALIASES (invoice text → item), and INVOICE TEMPLATES with LEARN TEMPLATE (copy a prompt to an external LLM, paste its JSON back) |
| **QR CODES** | Worker login QR generation/download per venue |
| **SWIFT POS** | SwiftPOS connection + reporting: SALES / COVERS / STAFF SYNC / MENU LINKS / MEMBERS, plus live kitchen dockets under Ops → Orders. STAFF SYNC shows the clerk security GROUP column, a group filter + unlinked-by-group breakdown, IGNORE / UNIGNORE for non-staff clerks (venue-scoped `SwiftPosIgnoredClerk`, audited and excluded from unlinked/unmatched counts and NEW/suggestion rows) and a per-venue location ↔ clerk group mapping (`Venue.swiftPosClerkGroupMap`) with name-match suggestions. Also DOCKET REFRESH (S) (5–60, default 5), SALES REFRESH (MIN) for the dashboard sales widget (1–60, default 5), the trading-day start / morning sales pull time, and **VENUE LOCATIONS** chips on the SALES tab (venue-configured SwiftPOS locations, `Venue.swiftPosLocationIds`; empty = all lookup locations; they populate the shared dashboard location filter and limit `SALES TODAY — BY LOCATION` rows/totals, with out-of-config rows dropped and totals recomputed). When the venue receives a shared SwiftPOS connection a **SHARED FROM &lt;venue&gt;** banner shows; connection/auth/shared settings resolve from and save to the source (no source token or hint is shown), while menu links, staff clerk links, ignored clerks, group mapping, sync runs, sales runs, docket states, timeclock imports and the health snapshot stay local. MENU LINKS linked rows add PRODUCT INFO + OPEN IN MENU ITEMS; the batch IMPORT supports RECIPE / STOCK / RETAIL (stock item + product + 1:1 EACH serve, needs `ops.menus.edit`) with editable per-row local name, price and inventory category; the SALES report shows a SALES BY LEDGER CATEGORY rollup from `MenuItem.ledgerCategory` |
| **IVVY** | Read-only iVvy connection: host, API key/secret (write-only, never returned), iVvy venue picker (TEST CONNECTION), sync window and booking-status filter, SYNC NOW, last sync/error, and the per-venue room map (HHH Area ⇄ iVvy function space, APPLY ALL). A **combined room** maps to one space like any room; an unmapped space offers **CREATE ROOM** and **CREATE COMBINATION** (name + component picker, mapped in one POST). Shared-in rooms show `SHARED`, `SHARED FROM <owner>` and the owner's mapping read-only (`MAPPED TO SPACE #N` / `NOT MAPPED BY <owner>`, no select); writes stay own-rooms-only and mapping a space already mapped to a visible shared room is refused (409); the sync's unmapped-space report excludes shared-mapped spaces. Sync is manually triggered or daily at 06:00; a consumer venue sharing another venue's connection is read-only. Bookings render on the Calendar; each session has a **BEO** button with the cached PDF and **IMPORT TO BEO PLANNER** — on a shared-room booking the owner's cached PDFs are read-only (contact masked `RESERVED`, REFRESH disabled, no iVvy call) and import still creates a receiver-owned event on the shared room |
| **FTP** | Free the Parking (ADMIN + unrestricted managers; a restricted manager never sees the tab and the parking routes 403). Top-to-bottom: read-only **ACCESS SUMMARY** (parking option · kind · who can use it · credential · public surfaces · configured — SET / NOT SET only; one row per customer type and one row per staff area) → **CUSTOMER KIOSK** (enable, code, auto-reset, URL; admin sets and reveals the code) → **90 MINUTE CAR PARK** (Scan2Pay config, custom email, health) → **4 HOUR PARKING TYPES** (types, plate log with filter/CSV/evidence PDF) → **GUEST LINKS** (venue switch + label, `PARKING_PUBLIC_URL` warning) → **STAFF PLATES** (**PARKING AREAS** add/edit/delete with active + pending counts; area filter; grouped **APPROVE / REJECT / ENTERED IN SYSTEM**; **MOVE** a plate to another area) → **HEALTH** (4-hour BROWSER/FULL checks + claim pipeline). Five credentials: kiosk code, membership number, kiosk event PIN, guest link PIN (admin sets/reveals) and admin PIN (FTP editors set via SAVE TYPE, admin reveals). A venue can share FTP from another venue (#424, Settings -> Sharing -> FREE THE PARKING SOURCE); the receiver is read-only with a `SHARED FROM <venue> - MANAGE FREE THE PARKING IN <venue>` banner, redacted secrets, and its own venue id in public URLs/tokens while claims/staff plates/health stamp at the owner |
| **FILES** | File manager (admin only — hidden from managers) — tree over the server's media + backups folders. Click a file to preview it in a popup (images/PDFs) with **usage tags** (gift card templates, issued card PDFs, product/staff/guide/task photos). DELETE is disabled for linked files |
| **UPDATES** | Update verification (admin only — hidden from managers) — every GitHub issue in the committed release snapshot, grouped by `[AREA]`, CLOSED by default with an OPEN toggle, search, per-row issue link, progress (`x/y VERIFIED`) and a live-saving tick per admin. Ticks are keyed to the snapshot version, so starting a new release keeps the old batch's ticks. Snapshot regenerated with `npm run sync:updates` |

---

## 4. WORKER APP (phone, /w) — QR + PIN login

```
┌──────────────────────────────────┐
│ WORKER DASHBOARD (home)          │
│   TILE GRID (no hamburger):      │
│   ┌────────────────────────────┐ │
│   │ NOTICES · TASKS            │ │
│   │ MY SCHEDULE · AVAILABILITY │ │
│   │ AVAILABLE SHIFTS · GUIDES  │ │
│   │ MY POINTS · HEAVENLY HELP  │ │
│   │ FLOOR PLAN · STOCKTAKE     │ │
│   │ TIME CLOCK · KITCHEN       │ │
│   │ DELIVERIES · GIFT CARDS*   │ │
│   │ PARKING* · BREACH NOTICES  │ │
│   │ TRAINING STATUS* · EVENTS* │ │
│   └────────────────────────────┘ │
│   * shown by grant or setting    │
└──────────────────────────────────┘
```

**Worker access profiles** (`worker-access-profiles` help): each venue can create worker profiles and assign one per staff member per venue in the staff ACCESS drawer → WORKER APP ACCESS (default = all allowed). The dashboard hides tiles outside the profile and every worker page shows ACCESS DENIED when its key is excluded; the worker API routes are server-guarded with the same `worker.<area>.<fn>` keys. ADMIN and unrestricted managers always keep every worker function; profiles never grant capabilities floor staff lack today (tips/training-status/staff-breach register stay manager-only). A new permission key raises a review strip in WORKER PROFILES and a yellow dashboard ATTENTION line until MARK REVIEWED.

| Item | URL | What it does |
|---|---|---|
| **Login** | `/w/login?token=…` | Public. Venue picker → QR code → staff PIN → JWT session cookie (venue-set inactivity timeout, default 15 min) |
| **Dashboard** | `/w/dashboard` | Today's due tasks per department, guides % complete, pending stocktake, notices, clock state |
| **Tasks** | `/w/tasks` | Whole-floor due tasks grouped by Checklist → Department → Section; shared completion ("BY NAME"). A `📖 GUIDE` badge on a task (and the reader's step links) opens the guide in a popup — `OPEN IN A POPUP?` then a full-screen `← BACK` reader. READING tasks (fridge/freezer temps, probe calibration) show a big numeric input with a live PASS/FAIL verdict as you type; an out-of-range reading raises an alert (CRITICAL also posts an URGENT notice) |
| **Deliveries** | `/w/deliveries` | Receive stock on the floor: supplier picker, vehicle temp, search products, per-line qty/temp/disposition with live verdicts, RECORD DELIVERY. Failed lines raise alerts the manager resolves in the Compliance hub. **📷 QUICK LOG** photographs the docket/packing slip (one or more camera pages, optional supplier + note) as a PENDING capture for a manager to complete later — no temperature, verdict or alert is recorded by a capture. Pending captures show on the page with private thumbnails |
| **Parking** | `/w/parking` | Two things. **GUEST PARKING**: register a guest's number plate with Scan2Pay for the free 90-minute window (plate input, arrival defaults to now with NOW/-5/-15/-30 plus a full picker, one SUBMIT, success card with paid-until + confirmation + EXTEND ON SCAN2PAY link, and today's registrations; a SERVICE WARNING strip appears when the daily health check has failed). An ALREADY REGISTERED card follows the vendor state: **PAY FOR TIME USED** / **EXTEND MY SESSION** (choose EXTEND PREVIOUS on Scan2Pay) when the session has ended, or the single extend link plus the free-until time while it is still running. **MY NUMBER PLATE**: staff plates — one section per parking area (BACK LOT, BASEMENT, …); see the plate in each area and whether it is in the external parking system, add a first plate in an area without a note, add another or change a plate in that area (a note is required), and track the pending approval. A plate belongs to one area; a manager moves it with **MOVE**. The tile shows when either guest parking or staff plates are enabled in Settings (a shared receiver shows a small SHARED FROM note; #424) → FTP |
| **Breach Notices** | `/w/breach-notices` | Hand in a parking/vehicle infringement notice with number plate, breach date, details and at least one photo (photos + PDF ticket, up to 3). Managers also get a STAFF/CLIENT toggle and can record the decision immediately. Each notice opens a compiled in-app PDF; the submitter sees the decision and reason in their own list. Dashboard tile is gated by the access endpoint |
| **Guides** | `/w/guides` | Bible/tree only: BIBLE (every applicable published guide — tracked ones are completable, untracked REFERENCE SOPs/FAQs/HOWTOs appear under "REFERENCE — READ ANY TIME" and open read-only; step reader shows linked tasks/tools/lists, MARK COMPLETE) + MY TREE (pathway progress, locked nodes readable but not bankable). No warnings strip and no training-status link |
| **Training Status** | `/w/training-status` | Manager-only (ADMIN/MANAGER) training board inside the worker chrome: position-grouped staff, missing/stale guide titles, MANAGE GUIDES, SHOW GUIDES (guides grouped by folder with TRAINED / TO DO / RETRAIN), section reviews. Managers reach it from the dashboard **TRAINING STATUS** tile (or Team & execution → Training → STATUS) |
| **Tips** | `/w/tips` | Manager-only issuance desk: restricted managers need `performance.tips.view` to open it (floor staff never see tips or any value). Pick a period, see every share with its cash-rounded amount, approval note and status, per-status counts (`N PLANNED · N APPROVED · N ISSUED`) and `APPROVE` / `MARK ISSUED` per person with optional notes. `performance.tips.approve` gates approval (including `APPROVE ALL (n)` with a confirmation + optional bulk note); `performance.tips.issue` gates marking paid. Once any payout exists the period is locked for approval. FULLY_ISSUED is automatic once everyone is paid. The dashboard TIPS tile is shown only when the status route allows it and is status-only (counts/percent, no money) |
| **Kitchen** | `/w/kitchen` | Today's order items by table, allergy badges, prep totals, and per-dish COOK / READY / SERVED status with outstanding/ready/served counts. Auto-refresh 15s |
| **Stocktake** | `/w/stocktake` | Assigned stocktakes: count list, submit IN_PROGRESS / COMPLETED |
| **Calendar** | `/w/calendar` | My upcoming (published) shifts + manager meetings I am an attendee of (read-only: title, time, location, status), calendar notifications and a pointer to the availability calendar. A read-only weather strip shows today's condition, min/max °C, rain chance, wind (arrow points where it blows TO) and any deck verdict — hidden when the venue has no weather location |
| **Availability** | `/w/availability` | Declare when I can work: MONTH grid + WEEK view, tap a day → AVAILABLE / UNAVAILABLE, all-day or multiple 15-minute windows (an AVAILABLE window auto-fills the rest of the day UNAVAILABLE), MORNING/AFTERNOON/EVENING quick picks, TIME OFF REQUEST tick, repeat weekly (end date/weeks or NO END DATE) and JUST THIS / FROM THIS DAY ONWARDS / ALL IN THE SERIES when editing a series. UNAVAILABLE + time off go PENDING for manager confirmation; approved or past days can only be changed by asking for an edit. Time off now lives here, not on the calendar |
| **Available Shifts** | `/w/shifts` | Event shifts listed for pickup — only seats for positions I hold (or with no role requirement), never past dates. MONTH grid (per-day count badge) + WEEK list, tap a day → shift cards with role, event, breaks, and an AVAILABILITY CONFLICT warning; CLAIM sends a note-bearing request for the manager to confirm (WITHDRAW while pending, CONFIRMED panel after). Dashboard tile shows the count |
| **Floor Plan** | `/w/floorplan` | Read-only plan: zoom/pan, setup switcher, event-mode banner. Active room setup shows its label, pax/style and photos to all staff; managers also get `EDIT SETUP` |
| **Notices** | `/w/notices` | Announcements with GOT IT acknowledgement |
| **Heavenly Help** | `/w/help` | Searchable in-app help (worker articles): getting started, the worker app, tasks, availability and more. Also a dashboard tile (✕ HEAVENLY HELP) |
| **Timeclock** | `/w/timeclock` | Clock in/out, breaks (NZ rules), today's hours, history |
| **Gift Cards** | /w/giftcards | Issue a physical gift card (permission-only tile): shows the lowest-numbered draft, buyer + amount, ISSUE → VIEW / PRINT PDF |
| **Events** | `/w/events` | Build & edit enquiries and BEOs from the phone (permission-only tile — ADMIN/MANAGER always, STAFF need EVENTS create/edit): list with an ENQUIRIES / EVENTS / ALL filter → full-screen editor with the same typed blocks (click to add from the library, reorder, edit config, REFERENCE viewer for linked playbook guides), menu/layout pickers, and **+ NEW** offering ENQUIRY (from the master template) or a blank event. An enquiry shows **CONVERT** to move it into the BEO lifecycle. Venue is always the worker's own |


---

## 5. PAGES THAT EXIST BUT ARE REDIRECTS

Every page merged into a hub keeps its URL as a redirect that forwards query params:

| Old URL | Redirects to |
|---|---|
| `/admin/recipes` | `/admin/ops?tab=inventory&sub=recipes` |
| `/admin/menu-items` | `/admin/ops?tab=inventory&sub=menu-items` |
| `/admin/menus` | `/admin/ops?tab=menu&sub=menus` |
| `/admin/services` | `/admin/ops?tab=menu&sub=services` |
| `/admin/bookings` | `/admin/ops?tab=bookings` |
| `/admin/orders` | `/admin/ops?tab=orders` |
| `/admin/customers` | `/admin/ops?tab=customers` |
| `/admin/inventory` | `/admin/ops?tab=inventory&sub=inventory` |
| `/admin/stocktake` | `/admin/ops?tab=inventory&sub=stocktake` |
| `/admin/staff` | `/admin/team?tab=staff` |
| `/admin/roster` | `/admin/team?tab=roster` |
| `/admin/clocks` | `/admin/team?tab=clocks` |
| `/admin/payroll` | `/admin/team?tab=payroll` |
| `/admin/tasks`, `/admin/templates` | `/admin/execution?tab=tasks` |
| `/admin/review` | `/admin/execution?tab=review` |
| `/admin/followups` | `/admin/execution?tab=followups` |
| `/admin/guides` | `/admin/training?tab=playbook` |
| `/admin/pathways` | `/admin/training?tab=pathways` |
| `/admin/structure` | `/admin/settings?tab=structure` |
| `/admin/uoms` | `/admin/settings?tab=uoms` |
| `/admin/suppliers` | `/admin/settings?tab=suppliers` |
| `/admin/qrcodes` | `/admin/settings?tab=qrcodes` |
| `/admin/floorplan` | `/admin/events?tab=rooms&sub=table-plans` |

| URL | Status | Notes |
|---|---|---|
| `/e/[token]` | **public page** (no login) | The customer's BEO share page: event details, room setup, menu/drinks, dining style, pax, dietary, run sheet, order summary + pricing, APPROVE / SIGN OFF and REQUEST AN EDIT. The opaque token in the URL is the only credential; disabled/rotated/expired links show "LINK NOT AVAILABLE" |
| `/admin/departments` | real page, not in sidebar | Departments managed inside other pages |
| `/admin/sections` | real page, not in sidebar | Sections + positions used by staff/task forms |
| `/api/public/*` | API only | Public booking widget + availability + config + WooCommerce plugin pairing (`/api/public/woocommerce/connect`) |
| `/api/webhooks/woocommerce` | API only | WooCommerce webhook receiver |
| `/api/cron/*` | API only | External scheduler fallback (bearer-token) |

---

## 6. FLOW NOTES FOR RE-ORGANISATION

- **Venue switching is global** — the sidebar switcher drives every page (cookie `admin-active-venue`).
- **Every hub's tabs live in one file**: `apps/web/lib/hub-tabs.ts` (`OPS_AREAS` / `OPS_SUB_TABS`, `TEAM_TABS`, `EXECUTION_TABS`, `TRAINING_TABS`, `SETTINGS_TABS`, `COMPLIANCE_TABS`, `EVENTS_TABS`) — labels, order and sub-tabs are one array each.
- **The sidebar structure lives in one place**: `NAV_GROUPS` in `apps/web/components/admin/AdminNav.tsx`.
- **Nav permission gating**: `NAV_ITEM_AREAS` maps sidebar hrefs to top-level permission areas (`bookings`, `orders`, `customers`, `events`, …) for restricted managers. Overview and Settings are deliberately ungated. A filtered group header follows its first visible item, so it can never deep-link to an ungranted page.
- **Drawers**: `components/ui/Drawer.tsx` (right slide-over) + `components/admin/CustomerDrawer.tsx` (contact + booking history) — used from Bookings, Orders, Customers.
- Worker app and admin panel share no navigation code — the worker dashboard is a tile grid, not a hamburger menu.
