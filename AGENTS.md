# HOSPO OPS — AI CODING CONTEXT

HOSPO OPS is a self-hosted hospitality ERP and operations platform. It manages venues, staff, tasks, inventory, recipes, floor plans, budgets, local menus/orders, and auto-seating with recipe explosion and inventory deduction. The WooCommerce integration is **frozen** (Phase 0 of #60 — no traffic is sent to or pulled from a store; the historical models/columns and the `lib/woo-*` helpers remain dormant for a future re-integration).

> **NOTE (2026-10-09):** This file was formerly `CLAUDE.md`. The original was deleted from the repo in commit `daed88c` (2026-08-10) and has been recovered from git history (last version: commit `5a97fad`, 2026-08-06) into `AGENTS.md`, which is now the canonical AI context doc — use this from now on. The recovered snapshot was then **audited and updated against the code at commit `c429869`** (2026-10-09); everything below reflects the current codebase. If code and doc disagree, the code wins — and fix the doc.

> Behavioural working rules live in the global `~/.claude/CLAUDE.md` (apply to all projects).

## TECH STACK

| Layer | Version |
|---|---|
| Language | TypeScript (strict mode) |
| Framework | Next.js 14.2 (App Router) |
| Database | PostgreSQL 16 |
| ORM | Prisma 7 (PG adapter) |
| Styling | Tailwind CSS 4 (CSS-first @theme) |
| Containerisation | Docker Compose |
| Repo Structure | Turborepo monorepo |
| Auth (admin) | NextAuth.js v4 — Credentials provider |
| Auth (worker) | Custom PIN flow — JWT in HTTP-only cookie |
| QR Generation | `qrcode` npm package |
| Canvas / Floor Plans | `pixi.js` v7.3.3 |
| Node graphs | `@xyflow/react` v12 (React Flow) — pathways board + structure map |
| PDF | `jspdf` (generate) + `pdf-lib` (fill/flatten AcroForm templates) |
| Media | `sharp` (image compression) + `ffmpeg` (system binary, phone MP4 transcode) |
| Email | `nodemailer` (gift-card send; SMTP creds supplied per request) |
| Testing | Vitest 3 + @testing-library/react + jsdom |
| Linting | ESLint 9 (flat config) + eslint-config-next 15 |

## MONOREPO STRUCTURE

```
hospo-ops/
├── apps/
│   └── web/                        # Next.js app (admin + worker UI)
│       ├── app/
│       │   ├── page.tsx            # / — split-screen landing (worker link + admin login)
│       │   ├── admin/(protected)/  # Auth-gated admin routes (/admin/*)
│       │   ├── w/                  # Worker routes (/w/login public; /w/* PIN-gated)
│       │   ├── e/[token]/          # Public customer BEO share link (read-only + requests)
│       │   └── api/                # API route handlers
│       │       ├── admin/          # Admin API endpoints (permission-gated)
│       │       ├── worker/         # Worker API endpoints
│       │       ├── public/         # API-key / token endpoints (Woo plugin, event shares, booking widget)
│       │       ├── webhooks/       # WooCommerce webhook receiver
│       │       ├── cron/           # External scheduler fallback endpoints
│       │       └── auth/           # NextAuth handler
│       ├── components/
│       │   ├── admin/              # Admin-specific components (all Client Components)
│       │   ├── worker/             # Worker-specific components
│       │   ├── availability/       # Shared availability calendar pieces
│       │   └── ui/                 # Shared UI primitives (Panel, Textarea, Combobox, ImagePicker…)
│       ├── lib/                    # Pure helpers (*.ts) + server halves (*.server.ts)
│       │   └── permissions/        # Permission registry (PERMISSION_TREE / presets)
│       └── public/uploads/         # Legacy local uploads (dev only; runtime writes go to UPLOAD_PATH)
├── packages/
│   ├── db/                         # Prisma 7 schema + PG adapter + seed
│   │   ├── prisma/
│   │   │   ├── schema.prisma       # 211 models (as of 2026-12)
│   │   │   ├── seed.ts             # Idempotent demo/sample data
│   │   │   ├── migrate-*.ts        # One-off migrations wired into docker-entrypoint.sh
│   │   │   └── migrations/         # Legacy 0_init migration (kept for reference)
│   │   ├── prisma.config.ts        # Prisma 7 config (datasource, seed)
│   │   └── index.ts                # Exported Prisma client (global singleton, PG pool)
│   ├── types/                      # Shared TypeScript types/interfaces
│   └── config/                     # Lightweight package (tailwind.config.ts migrated to CSS @theme)
├── .github/workflows/
│   ├── ci.yml                      # manual check: lint, type-check, test, Next build
│   └── docker-build.yml            # Push develop/main + v* tag: checks, builds image, pushes GHCR
├── apps/web/Dockerfile             # Single-stage image (node:22-alpine + openssl + ffmpeg)
├── apps/web/docker-entrypoint.sh   # prisma generate → migrations → db push → seed → `next start`
├── docker-compose.yml              # Canonical production stack — PULLS image from GHCR
├── docker-compose.dev.yml          # Local hot-reload dev stack
├── docker-compose.local.yml        # Local built-image stack (build-local.cmd)
├── docker-compose.wordpress.yml    # Local WordPress/Woo dev stack (wp-dev.ps1)
├── build-local.ps1 / build-and-push.ps1  # Local image build / GHCR push helpers
├── scripts/                        # bump-version, check-docs, generate-icons, capture-beo-screenshots
├── AGENTS.md                       # This file — canonical AI context doc
├── README.md                       # User-facing setup guide
├── NAVIGATION.md                   # Navigation / IA map (source of truth for hub re-organisation)
├── MENUS.md                        # Menus / products / serves / consumption design note
├── PLAYBOOK-GUIDE-BUILDER.md       # LLM prompt kit for authoring Playbook guides
└── SOP-WOOCOMMERCE.md              # WooCommerce integration setup SOP
```

> **`start.ps1`, `ROADMAP.md` and `ECOSYSTEM.md` no longer exist** (removed
> 2026-08-10). `scripts/check-docs.mjs` still lists `ROADMAP.md`, so
> `npm run docs:check` always warns until that list is updated.

## HOW TO RUN LOCALLY (DEV)

```bash
# 1. Install dependencies
npm install

# 2. Copy and fill env file
cp apps/web/.env.local.example apps/web/.env.local
# Edit .env.local — set DATABASE_URL to your local Postgres instance

# 3. Run Prisma migrations
cd packages/db
npx prisma migrate dev

# 4. Seed the database
npm run db:seed

# 5. Start the dev server
cd ../..
npm run dev
```

Two local Docker stacks also exist (both bring up their own Postgres):
`docker-compose.dev.yml` (hot reload / `next dev`) and `docker-compose.local.yml`
(built production image, started via `build-local.cmd` — instant start/stop, no
hot reload). Both publish port 3000, so stop one before starting the other.

## HOW TO RUN WITH DOCKER

The image is built and published to `ghcr.io/smartcile/heavens-hospo-helper`
by GitHub Actions. A push to `develop` runs the checks and pushes `:develop`;
a push to `main` pushes `:latest` (+ `:main`); a `v*` tag pushes the semver
image. Pull requests do **not** run CI; local checks via
`scripts/agent/check.ps1` are the gate, and `ci.yml` is manual-only
(`gh workflow run ci.yml --ref <branch>`). `scripts/agent/publish.ps1` remains
an optional local fallback. The root `docker-compose.yml` PULLS that image —
nothing is built on the server.

```bash
# From the repo root
cp .env.example .env
# Edit .env — set strong passwords, secrets, and the public URL (with port)

docker compose pull
docker compose up -d
```

On container start, `apps/web/docker-entrypoint.sh` runs, in order:
`prisma generate` → `db:migrate-budget` (pre-sync, reconciles the old
BudgetDayAllocation shape) → `prisma db push --accept-data-loss` (with a
`--force-reset` fallback for ancient DBs) → `db:migrate-furniture` →
`db:migrate-uom` → `db:migrate-step-links` + `db:backfill-guide-audiences` →
`db:migrate-timeoff` → `db:migrate-areas` →
`db:migrate-availability-comments` → `db:migrate-availability-series-start` →
`db:migrate-tips-shares` →
`db:migrate-guide-retrain` → `db:migrate-staff-parking-areas` →
`db:migrate-booking-customers` → `db:seed`
(idempotent) →
`db:seed-help` (Heavenly Help sync, writes only
changed articles) → `next start -H 0.0.0.0 -p 3000`.
Every migration step is non-fatal (`|| echo …`) except the db push reset. No
manual migrate/seed step is needed.

**Why `db push` and not `migrate deploy` at deploy time:** auto-running
`migrate deploy` on every boot crash-loops the container if a migration is ever
interrupted (Prisma marks it failed → P3009 → exit non-zero → restart → repeat).
`db push` keeps no migration history and is self-healing, which is the right
trade-off for a single-instance self-hosted deploy. The `0_init` migration is
kept in the repo for reference / future controlled migrations.

In Portainer: **Stacks → Add stack → Repository**, compose path
`docker-compose.yml`, set the env vars from the table below, deploy.
For multiple instances running side-by-side, give each stack a unique
`INSTANCE_NAME` (container names become `{name}-app` / `{name}-db`) and a
unique `APP_PORT`.

## DATABASE

```bash
# Generate Prisma client after schema changes
cd packages/db && npx prisma generate

# Create a new migration
cd packages/db && npx prisma migrate dev --name describe_change

# Apply migrations in production
cd packages/db && npx prisma migrate deploy

# Reset database (DESTRUCTIVE — dev only)
cd packages/db && npx prisma migrate reset --force

# Open Prisma Studio
cd packages/db && npx prisma studio
```

**One-off migration/backfill scripts** (idempotent; wired into
`docker-entrypoint.sh` unless noted): `db:migrate-budget`,
`db:migrate-furniture`, `db:migrate-uom`, `db:migrate-step-links`,
`db:backfill-guide-audiences`, `db:migrate-timeoff`,
`db:migrate-areas`, `db:migrate-availability-comments`,
`db:migrate-availability-series-start` (backfills the stored series start per
staff+series), `db:migrate-tips-shares`,
`db:migrate-guide-retrain` (stamps `lastSignificantChangeAt = updatedAt` for
guides with `version > 1`), `db:migrate-staff-parking-areas` (assigns null-area
staff plates/requests to a default area; never overwrites a non-null area),
`db:migrate-booking-customers` (links existing bookings/events to Customers
oldest-first, creating one Customer per unmatched contact; NULL-only updates,
skips SPACE HOLD; wired after `db push` before seed).
Manual/dev-only:
`db:migrate-to-guides` (not wired — the legacy Training models now only exist
to keep old deployments migratable), `db:migrate-calendar-feeds` (no longer
booted since #252; it now reuses `googleEmbedToIcal` and skips venues with
`calendarImportEnabled: false`), `db:migrate-timeoff-blocks` (deliberately
never booted — it rewrites manager-approved evidence; run it once by hand to
normalise legacy "time off but fully available" rows), `db:backfill-orders`,
`db:mock-furniture`, `db:mock-menu`, `db:verify-furniture`.

## ENVIRONMENT VARIABLES

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string |
| `NEXTAUTH_SECRET` | Secret for NextAuth JWT signing |
| `NEXTAUTH_URL` | Public URL of the app (e.g. https://hospo.example.com) |
| `APP_NAME` | App display name (white-label) |
| `APP_URL` | Public URL used for QR code generation |
| `DEFAULT_TIMEZONE` | Fallback timezone (e.g. Pacific/Auckland) |
| `INTERNAL_CRON` | Built-in scheduler (daily expiry scan). Default true; `false` = use external scheduler |
| `CRON_SECRET` | Bearer token for the /api/cron endpoints (external schedulers only) |
| `WORKER_SESSION_SECRET` | JWT secret for worker PIN sessions |
| `WORKER_SESSION_EXPIRY_MINUTES` | Fallback worker idle timeout when a venue leaves `workerSessionTimeoutMinutes` blank/0 (default: 15) |
| `UPLOAD_PROVIDER` | `local` (Phase 1) — future: `s3` |
| `UPLOAD_PATH` | Where uploaded files are written to disk |
| `NEXT_PUBLIC_APP_NAME` | Client-side app name |
| `NEXT_PUBLIC_WORKER_SESSION_EXPIRY_MINUTES` | Legacy build-time fallback only — the worker UI reads the venue timeout from `/api/worker/session` |

### Compose / Portainer-only variables

These are set as stack env vars (or in `.env` for plain compose). They are NOT
passed into the app container — they are consumed by Docker Compose itself.

| Variable | Default | Purpose |
|---|---|---|
| `INSTANCE_NAME` | `hospo-ops` | Unique short name. Drives container names (`{name}-app`, `{name}-db`). Change per stack for multi-instance deploys |
| `DB_DATA` | `postgres_data` | PostgreSQL storage. Named volume by default; set to a host path (e.g. `/mnt/data/db`) for a bind mount |
| `UPLOADS_DATA` | `uploads_data` | Upload storage. Named volume by default; set to a host path (e.g. `/mnt/data/uploads`) for a bind mount |
| `APP_PORT` | `3000` | Host port the app publishes on. Must be unique per stack |
| `IMAGE_TAG` | `latest` | Docker image tag to pull (e.g. `develop` for pre-release fixes) |

## ADMIN LOGIN SYSTEM

Admin/manager web login uses a real **email + password** (`Staff.email`,
`Staff.password`, bcrypt). Only `ADMIN`/`MANAGER` roles can log into the panel.
Floor `STAFF` log in separately via QR + `Staff.pin` (also bcrypt). `pin` is now
optional (a pure admin needn't have one); the worker login skips staff with no PIN.

Default seed web logins (email / password):
- Admin: `admin@demo.com` / `admin1234` — bootstrap login, never reset by re-seed
- BOH Manager: `boh@demo.com` / `boh1234`
- FOH Manager: `foh@demo.com` / `foh1234`
- H&S Officer: `hs@demo.com` / `hs1234` — **restricted** manager (`Staff.restricted: true`) with only the compliance grants

Worker QR+PIN logins: `0000` (admin), `1111` (manager), `1234`/`2345` (BOH staff), `3456`/`4567` (FOH staff).

**Migration:** earlier builds stored the login email in `swiftPosId` and used the
PIN as the password. The seed backfills `email`/`password` from those for any
existing ADMIN/MANAGER (and frees `swiftPosId`), so no one is locked out.

### Playbook Guides (Phase 6 — replaces Training)

`Guide` + `GuideStep` replace the old `TrainingModule`/`TrainingStep` system.
The legacy **UI, API routes and libs are gone** (`/admin/training`, `/w/training`,
`/w/sops`, `lib/training.ts`, `TrainingClient`, `TrainingEditModal`,
`StaffTrainingModal`, `WorkerTrainingClient`, `WorkerSopsClient`).

> The legacy **models** are still declared in `schema.prisma` on purpose.
> `docker-entrypoint.sh` runs `db push` *before* the migration scripts, and
> `migrate-to-guides.ts` + `migrate-step-links.ts` read those tables. Same
> reasoning as `TableProfile` — delete only once every deployment has migrated.

Step links were **restored, not re-added as five tables** — see "Guide step
links" below. `Guide.departmentId` is deprecated in favour of `GuideAudience`
but still honoured by the resolver until every row is backfilled.

A guide has:
- `status`: `DRAFT` | `PUBLISHED` — new guides start as DRAFT and must be
  explicitly published before workers can see them. No guide ever goes live by
  accident.
- `guideType: GuideType` — `HOW_TO | SOP | FAQ | TRAINING | POLICY | OTHER | PRODUCT_REFERENCE`. Purely presentational labelling, except `PRODUCT_REFERENCE`, which renders a table instead of steps.
- `bodyHtml: String?` — sanitised rich text shown above the steps (`lib/rich-text.ts` allowlist; re-sanitised on read).
- `folderId` — flat one-level `GuideFolder` for BIBLE organisation.
- `isTracked: boolean` — replaces the old `kind` enum. When true, the guide shows
  in the worker's "My Guides" list, tracks completions, and supports sign-off.
  When false, it's a reference-only document (old SOP/FAQ/HOWTO).
- `requiresSignOff: boolean` — when true, a manager must sign off via the Staff
  page modal. When false, the worker self-completes.
- `isOnboarding: boolean` — legacy onboarding flag; no longer edited in the UI
  (onboarding is modelled as a pathway), but still honoured by the resolver.
- `departmentId: String?` — deprecated in favour of `GuideAudience` and no longer
  edited in the UI; still honoured by the resolver.

A guide applies to a person when any of (precedence ASSIGNED > ONBOARDING > SECTION > POSITION > DEPARTMENT):
1. Individually assigned via `GuideAssignment` (with `reason`)
2. `isOnboarding: true` (all staff)
3. `GuideAudience` targeting a SECTION or POSITION the staff member holds
4. `GuideAudience` targeting their DEPARTMENT (or the legacy `departmentId`)

**Task linking** is done via `TaskGuide` — a single junction with
`isRequiredForCompetency: boolean`. When true, completing this guide is a
**competency requirement** before the task can be performed. When false, the
guide is a how-to reference for the task. Both are set from the guide form and
the task edit form.

**Completion** is tracked in `GuideCompletion` (`@@unique([guideId, staffId])`).
`selfCompleted: true` for worker self-complete; `signedOffById` for manager
sign-off. Revoke hard-deletes the row.

**Admin authoring** at `/admin/training?tab=playbook` (`/admin/guides` redirects
there; `GuidesClient`) — folder rail (prompt-based create/rename/delete; drag a
guide card onto a folder to file it; deleting a folder unfiles its guides in one
transaction, never deletes them), DRAFT/PUBLISHED badges + PUBLISH, guide-type
labels, rich-text body (`RichTextEditor`), audiences editor (DEPARTMENT /
SECTION / POSITION), linked tasks + competency tasks comboboxes,
isTracked/requiresSignOff checkboxes, steps (heading, content,
video, multi-image gallery with annotator), and **⬇ PDF** (single + multi-select
bulk) via `lib/guide-pdf.ts`.

**PRODUCT_REFERENCE guides** replace the step list with a table
(`GuideTableRow` + `tableColumns` JSON; `ReferenceTableEditor`). Column kinds are
manual text/number/money/image or **derived MENU_FIELD** columns
(NAME/PRICE/DESCRIPTION/IMAGE/DIETARY) pulled live from the linked `MenuItem` —
derived cells are never stored, so they cannot drift. A row-image edit writes the
MenuItem and best-effort pushes to Woo (`POST /api/admin/guides/product-image`).

**Image annotations** — `ImageAnnotation` rows keyed by `usageKey`
(e.g. `guide-step:<id>`, `guide-row:<id>:<col>`) + `imageUrl`, coordinates as
0–1 fractions. Non-destructive layers edited in the shared `ImageAnnotator`
(ADMIN-only write) and rendered read-only via `AnnotatedImage`; also drawn into
guide PDFs (`drawPdfAnnotation`). The same file can carry different annotations
in different places.

**Worker guide editing** — floor staff with the `training.playbook.create` /
`.edit` / `.publish` grants get an in-app DRAFT editor (`WorkerGuideEditor`) and
folder management: create/edit their own venue guides and PATCH publish via
`/api/worker/guides` (`lib/worker-guide-access.ts` gates). The editor mirrors the
admin form — title/type/category → **Applies To** audiences → linked tasks →
tracked/sign-off → instructions → steps last — and each step has the same
**Links** picker. Saving replaces audiences and step links, exactly like the
admin editor; a client that omits `audiences` leaves them untouched.

**Downloads from a guide** — PDFs are admin-side (`GET /api/admin/guides/[id]/pdf`,
`GET /api/admin/guides/pdf?ids=`); the worker reader has no PDF button.

**API routes:**
| Route | Methods | Purpose |
|-------|---------|---------|
| `/api/admin/guides` | GET, POST | List/create guides (list includes steps/links/rows/folders/audiences) |
| `/api/admin/guides/[id]` | GET, PUT, DELETE | Single guide CRUD (PUT diffs steps/rows by id) |
| `/api/admin/guides/[id]/publish` | PATCH | Toggle DRAFT ↔ PUBLISHED |
| `/api/admin/guides/[id]/pdf` | GET | Single-guide PDF |
| `/api/admin/guides/pdf` | GET | Merged PDF (`?ids=` or every venue guide) |
| `/api/admin/guides/product-image` | POST | Set a reference-row image on the MenuItem + push to Woo |
| `/api/admin/guides/complete` | POST, DELETE | Sign-off / revoke |
| `/api/admin/guides/assign` | POST, DELETE | Assign / unassign |
| `/api/admin/guide-folders` | GET, POST | List/create folders |
| `/api/admin/guide-folders/[id]` | PUT, DELETE | Rename/delete (unfiles guides) |
| `/api/admin/staff/[id]/guides` | GET | Staff's applicable guides + completions |
| `/api/worker/guides` | GET, POST | Worker's applicable guides (+ folders, canEdit/canPublish); create DRAFT |
| `/api/worker/guides/[id]` | GET, PUT | Read/edit (edit gated by grants) |
| `/api/worker/guides/[id]/read` | GET | Any published guide in the venue (for step-link popups) |
| `/api/worker/guides/[id]/publish` | PATCH | Publish (grant-gated) |
| `/api/worker/guides/[id]/complete` | POST | Self-complete (rejects sign-off-required and reference-only) |
| `/api/worker/guide-folders` | PUT | Reorder folders `{orderedIds}` |
| `/api/admin/guides/link-targets` | GET | Every step-link / audience target for a venue, one round trip |
| `/api/admin/pathways` | GET, POST | List/create pathways |
| `/api/admin/pathways/[id]` | GET, PUT, DELETE | Pathway CRUD + publish |
| `/api/admin/pathways/[id]/graph` | PUT | Bulk save nodes + edges + positions; 422 on a cycle |
| `/api/worker/pathway` | GET | The staff member's own tree, with statuses and points |

### Positions, audiences and step links (built 2026-08-02)

**`Position` + `StaffPosition`** — a *job title*, distinct from `Section` (a
*place*). "DUTY MANAGER" spans every section; "BARISTA" doesn't, so
`departmentId` is optional — and a position can now list **multiple departments**
via `PositionDepartment`. Many-to-many to staff, because one person routinely
covers several roles — no "all access" flag is needed, applicability just unions
across everything they hold. Managed on `/admin/sections` (`PositionsPanel`);
staff grouping in Roster/Availability/Clocks/Payroll is **derived by position**
(`lib/staff-groups.ts` — no `StaffGroup` table; the only persisted state is
`Position.sortOrder`, set via `POST /api/admin/positions/reorder`).

**Position requirements + readiness** — `PositionGuideRequirement` (extra
required guides), `PositionSection` (sections the role must be fully trained in),
`PositionPermission` (default grants, surfaced as presets in the Access drawer).
`lib/position-requirements.ts` is pure: required guides = explicit ∪ every
published guide targeting a required section, deduped; `resolveReadiness` returns
per-section statuses + percent + ready. `RoleRequirementsDrawer` on
`/admin/sections` edits them and its **ASSIGN MISSING** button creates
`GuideAssignment(reason: 'ROLE REQUIREMENT')` rows so gaps land in the worker's
My Guides. Roster shows a readiness warning when assigning an untrained person
(soft — confirm to override). Routes: `GET/PUT /api/admin/positions/[id]/requirements`,
`GET .../[id]/readiness`, `GET /api/admin/positions/readiness`,
`POST .../[id]/assign-missing`, `POST /api/admin/positions/reorder`.

**`GuideAudience`** (`kind: DEPARTMENT | SECTION | POSITION` + `targetId`)
replaces the single `Guide.departmentId`, which could only name one department
and could not reach a section or a role. A food-safety SOP can now target Kitchen
*and* Bar. One "APPLIES TO" control in the guide form covers all three.

**Applicability lives in one place — `lib/guides.ts`.** It had been copy-pasted
into three routes that drifted: the worker route omitted `GuideAssignment`
entirely, so individually-assigned guides showed in the admin modal but **never
reached the worker's phone**. `guideSource()` is pure and returns *why* a guide
applies (ASSIGNED > ONBOARDING > SECTION > POSITION > DEPARTMENT);
`guideWhereOr()` is the matching Prisma filter, kept beside it so the SQL and the
predicate cannot diverge.

**Guide step links — `GuideStepLink`.** One polymorphic row
(`kind: ITEM | TASK | CHECKLIST | GUIDE | SECTION | RECIPE`, `targetId`, `qty`,
`note`) replaces the five junctions the legacy `TrainingStep` carried. One table,
one `+ LINK` control, one renderer (`components/GuideStepLinks.tsx`, shared by
the admin preview and the worker reader). A new link type is an enum value, not a
migration.

> **Trade-off:** polymorphic `targetId` means no FK. `lib/guide-links.server.ts`
> does the two jobs an FK would have: it batch-loads **one query per kind**
> (a 20-step guide costs ≤6 queries, not ~100) and renders a purged target as
> "ITEM REMOVED" rather than throwing.
>
> **`lib/guide-links.ts` must stay Prisma-free.** The worker reader renders links
> in the browser; importing the server half from a client component drags the
> `pg` driver into the client bundle and `next build` fails on
> `Can't resolve 'fs'`. Types and pure helpers live in `guide-links.ts`, all DB
> work in `guide-links.server.ts`.

**Guide `PUT` diffs steps by id** rather than `deleteMany` + `create`. Step ids
used to change on every save, which would orphan anything hanging off a step.
Links are still replaced wholesale — nothing hangs off a link — and are synced
*after* the step diff, joined by array index since saved steps come back ordered
`0..n-1`.

**Migrations** (both idempotent, both wired into `docker-entrypoint.sh`
**after** `db push`):
- `migrate-step-links.ts` — rebuilds the links `migrate-to-guides.ts` logged as
  `[DROPPED]`. The legacy rows still exist, and the guide kept the module id
  verbatim with step `order` preserved, so `(guideId == moduleId, order)` is a
  reliable join. Clears `legacyToolsNote` once recovered.
- `backfill-guide-audiences.ts` — copies `Guide.departmentId` into a
  `GuideAudience` row, skipping deleted departments.

### Pathways — the onboarding / progression tree (built 2026-08-02)

`Pathway` → `PathwayNode` (`kind: GUIDE | TASK | CHECKLIST | MILESTONE`, `x`,
`y`, `stage`, `points`) → `PathwayEdge` (`from` → `to` = "finish this to unlock
that"). Targeted by nullable `positionId` / `sectionId` / `departmentId`; the
worker route picks the **most specific** match.

**A pathway stores shape, not progress.** A node reads DONE because a
`GuideCompletion` / `TaskCompletion` already exists — there is no progress table
multiplying by staff × node. Points and levels are summed on read.

`lib/pathway-progress.ts` is pure and Prisma-free (28 tests); it is the single
brain behind the admin board, the admin tree list, the worker tech tree and the
staff modal. `lib/pathway-for-staff.ts` is the DB bridge (which nodes are done,
plus batched node titles).

Three rules worth keeping:
- **A completed node stays DONE even if its prerequisites aren't.** Work is never
  gated on the floor, so someone can legitimately finish a guide out of order;
  recomputing that away would be wrong.
- **A MILESTONE is awarded, never completed.** It has no completion row — it
  flips to DONE once every prerequisite is DONE. That gives the "stage cleared"
  reward with no extra table. An unwired milestone stays AVAILABLE, not DONE.
- **Cycles resolve to LOCKED rather than hanging**, and `findPathwayCycle`
  rejects them at save time with a 422.

**Admin** `/admin/training?tab=pathways` (the `/admin/pathways` stub redirects)
— BOARD (React Flow 12, drag to place, drag
handle-to-handle to set a prerequisite, **positions persist**) and TREE (the same
data as an indented outline). Unlike the Structure MAP, this layout is authored,
so node changes are applied to state instead of being regenerated each render.

**Worker** `/w/guides` has two tabs: **BIBLE** (every guide that applies, read
anything any time) and **MY TREE** (`WorkerPathwayTree`). The tree is **CSS grid
+ SVG, not React Flow** — it runs on a phone, needs no dragging, and a canvas
library would be a heavy download for a read-only view; columns come from
`stage`, and connectors are measured from the laid-out DOM via `ResizeObserver`.
Locked nodes are **readable but not bankable** ("COMPLETE X FIRST"); ticking a
task is never blocked by any of this.

**Migration:** `packages/db/prisma/migrate-to-guides.ts` reads old
`TrainingModule`/`TrainingStep` data, creates `Guide`/`GuideStep`/`TaskGuide`
rows with `status: 'DRAFT'`, flattens `StepInventoryItem` into
`legacyToolsNote`, drops step-level junctions. Idempotent — skips if guides
already exist. Old tables left intact for reference.

### Section-work reviews — manager confirmation before a section is granted (built 2026-10)

Finishing a section's training no longer has any effect on `StaffSection` by
itself. `StaffSection` still means **granted** (it feeds guide applicability,
worker pathway targeting and training status), so a review queue sits in front
of it:

- `SectionWorkReview` (`venueId`, `staffId`, `sectionId`, `source`
  `GUIDES|PATHWAY`, optional `pathwayId`, `status PENDING|CONFIRMED|DISMISSED`,
  `evidence`, `requestedAt`, `reviewedById`/`reviewedAt`/`note`, soft delete).
  `@@unique([staffId, sectionId])` keeps one row per person + section.
- `evidence` is a stable signature (`GUIDES:g1,g2|PATHWAY:p1`), so a dismissed
  review only reopens when the qualifying evidence **changes** — not on every
  page load. A **manager** DISMISS keeps the signature; a **system** auto-dismiss
  clears `evidence`/`pathwayId`, so restoring the same work reopens it.
- The unique key is `(staffId, sectionId)` across soft-deleted rows too, so
  reconcile restores a soft-deleted row in place instead of hitting P2002.

**Eligibility (`lib/section-work.ts`, pure).** A section is trainable when at
least one PUBLISHED, tracked guide targets it via `GuideAudience(kind: SECTION)`;
it is complete only when every such guide has a `GuideCompletion`. Zero guides is
never complete. Pathways count via `isPathwayComplete` (any MILESTONE `DONE` in
the resolved view).

**Reconcile (`lib/section-work.server.ts`).** `reconcileSectionWork(staffId)`:
for sections the person does not already hold, raises a `PENDING` review when
eligible + complete. It never writes `StaffSection`. A still-PENDING review whose
evidence disappears is auto-dismissed (and its signature cleared); a CONFIRMED
review is never touched; a DISMISSED review is revived only when the evidence
signature changes. Called best-effort after worker self-complete, admin sign-off,
completion revoke, and a `DONE` task completion, plus lazily by the section-work
queue (`reconcileVenueSectionWork`).

**Confirm/dismiss.** `reviewSectionWork` validates transitions server-side —
CONFIRM/DISMISS only from `PENDING`, REOPEN only from `DISMISSED` (409 otherwise).
CONFIRM upserts `StaffSection` and stamps `CONFIRMED`; DISMISS only closes the
review; REOPEN puts a dismissed review back in the queue. A manual grant from the
Staff modal also dismisses any matching PENDING review so it cannot resurface.
UI: **TRAINING → STATUS** has a **SECTION REVIEWS** strip fed by
`GET /api/admin/section-work?status=ALL` with staff, section, source/evidence and
CONFIRM/DISMISS (plus a dismissed list with REOPEN); action failures (403/409)
show inline. The Staff edit modal shows pending sections as outlined
`PENDING REVIEW` chips while keeping the manual toggle a direct manager grant.

| Route | Methods | Purpose |
|-------|---------|---------|
| `/api/admin/section-work` | GET | List reviews (`?venueId=&status=PENDING|CONFIRMED|DISMISSED|ALL`), lazily reconciling first. Guard `training.playbook.view` |
| `/api/admin/section-work/[id]` | POST | `{action: CONFIRM|DISMISS|REOPEN, note?}`. Guard `training.playbook.assign`. Venue-scoped for managers and to the ADMIN active venue |

`GET /api/admin/training/status` no longer returns or reconciles section reviews —
the section-work queue is the single path.

### Guide warnings + retraining (#130, built 2026-11)

The actionable layer on top of `Guide.version` / the stale completion badge. A
**warning** is one of: a stale completion, a missing required guide, a pending
manager sign-off (sign-off guide with no completion), an explicit retrain
request, an overdue retrain request (pending > 14 days), or an open
`FollowUp`. Dismissing closes the REQUEST only — it never deletes a completion.

- **`GuideRetrainRequest`** (additive model) — `venueId`, `staffId`, `guideId`,
  `reason String?`, `status PENDING|DONE|DISMISSED`, `requestedById`,
  `resolvedById?`, `resolvedAt?`, `note?`, timestamps + `deletedAt`; indexes
  `(venueId,status)`, `staffId`, `guideId`. Creating one also upserts a
  `GuideAssignment(reason: 'RETRAIN REQUEST')` so the guide lands in that
  person's My Guides/training list even when it did not previously apply.
- **Pure brain — `lib/guide-warnings.ts`** (Prisma-free, client-safe):
  `buildWarnings` (`MISSING | STALE | SIGN_OFF_PENDING | RETRAIN_REQUESTED |
  OVERDUE | FOLLOW_UP`), `warningReasonText` (plain English, deterministic
  dates), `filterWarnings`, `sortWarnings`, `groupWarningsByFolder`,
  `guideTrainingState` (one guide's red-highlight state, shared by the sign-off
  modal and worker card) and `warningSummary`. An explicit request always wins
  over the inferred stale/missing warning for the same guide — no duplicates.
- **Server — `lib/guide-warnings.server.ts`** does batched reads (fixed query
  count) reusing the same `guideSource` applicability predicate as the guide
  lists. `createRetrainRequests` validates venue + staff, only accepts
  PUBLISHED + tracked guides, skips an already-PENDING request
  (`ALREADY REQUESTED`), and writes request + assignment in one transaction.
  `resolveRetrainRequest` enforces PENDING → DONE/DISMISSED (409 otherwise).
- **Routes:** `GET /api/admin/guide-warnings` (`training.playbook.view`,
  MANAGER venue-locked to `session.user.venueId` — the SAME effective venue the
  write routes use; returns `canAssign` + `canSignOff`), `POST
  /api/admin/guide-retrain` and `PATCH /api/admin/guide-retrain/[id]`
  (`training.playbook.assign`). Worker mirrors: `GET
  /api/worker/guide-warnings` (all venue for managers/`training.playbook.view`,
  otherwise only the session person's own), `POST /api/worker/guide-retrain` and
  `PATCH /api/worker/guide-retrain/[id]` (managers/admins or
  `training.playbook.assign`, except the TARGET worker may always RESOLVE their
  own request; DISMISS still needs ASSIGN). `POST` on the admin route derives
  the venue from the target person when an ADMIN omits `venueId`.
  `retrainOptions` carries the person/guide picker for authorised staff, and an
  unresolvable guide is labelled `GUIDE REMOVED` with no OPEN GUIDE action.
- **UI:** `TrainingStatusClient` has a filterable/sortable **WARNINGS** section
  (kind, severity, folder, person; most-urgent/oldest/person/guide) with a
  FLAT / BY FOLDER toggle (`groupWarningsByFolder`), OPEN GUIDE, MARK RETRAINED
  (only with `training.playbook.signoff`; reuses the completion route and
  resolves the request), MARK FOR RETRAINING and DISMISS (both only with
  `training.playbook.assign`). `StaffGuidesModal` groups by folder with an
  **ALL GUIDES** flat toggle, red row + plain-English reason for
  stale/requested guides, and grant-gated MARK RETRAINED / MARK FOR RETRAINING /
  DISMISS WARNING (`canSignOff` / `canAssign` come from the staff-guides GET).
  `WorkerGuidesClient` (`/w/guides`) is now the bible/tree only — it has no
  warnings strip and no training-status link. It still shows a red guide card +
  red RETRAIN NEEDED reason where the guide is marked off. Warnings and
  training now live on the training status board (`TrainingStatusClient` /
  `/w/training-status`). The worker `/api/worker/guide-warnings` and
  `/api/worker/guide-retrain` routes still exist but have **no live worker UI**
  after this change (a staff own-training view remains out of scope).
- **Significant-change staleness (#114, built 2026-11).** `Guide.lastContentChangeAt`
  / `Guide.lastSignificantChangeAt`. STALE now means
  `completion.completedAt < lastSignificantChangeAt`; a `null` significant stamp
  means no significant change was ever declared, so edits alone never make a
  guide stale. `lib/guide-change.ts` (pure) defines **significant** — body, step
  add/remove/heading/content/photos/video/links, and the guide PDF — vs
  **cosmetic**: title, description, category, type, folder, audiences, task
  links, tracked/sign-off flags, step order and reference-table data.
- **The save prompts; scheduling is explicit.** `PUT /api/admin/guides/[id]`
  returns `retrain { significant, canSchedule, summaryText }`; cosmetic saves
  never prompt. `requireRetrain` / `changeSummary` are ignored for guides (the
  old "Re-train on significant change" checkbox is gone — tasks still use
  theirs). `ScheduleRetrainModal` offers NOT NOW (writes nothing) / SCHEDULE
  RETRAINING through `GET/POST /api/admin/guides/[id]/retrain` (+ worker
  mirror). Scheduling resolves the same applicability union (assigned ∪
  onboarding ∪ section ∪ position ∪ department ∪ legacy), skips already-current
  and already-pending people, then in one transaction bumps the version, writes
  one `GuideRetrainRequest` per person and one pinned must-ack notice to exactly
  those people; only PUBLISHED + tracked guides can schedule, an empty set
  writes nothing, and a race is a 409.
- **Advisory `NoticeRecipient`.** `NoticeRecipient` (`noticeId`, `staffId`, a
  unique pair) plus recipient-aware `lib/notice-audience.ts`: explicit
  recipients always apply, recipient-only is **not** whole-venue, and worker
  notices, the admin ack list and applicable counts honour them.
- **Migration + release note.** `db:migrate-guide-retrain` backfills
  `lastSignificantChangeAt = updatedAt` only for guides with `version > 1`.
  **Version-1 guides deliberately lose their old STALE badges** (a significant
  change was never declared); MISSING and SIGN_OFF_PENDING are unaffected.
- **Help:** the `guide-warnings` Heavenly Help article (TEAM / EVERYONE,
  sortOrder 620) covers the admin warnings list, folder grouping, retrain
  reasons and the red guide highlight. It ships with two screenshots:
  `/help/guide-warnings-admin.png` and `/help/guide-warnings-modal.png`. The
  article also covers significant-change retraining and the schedule prompt; its
  schedule-modal screenshot is **pending**.
- **Deploy note:** additive only. `prisma db push` creates the enum + table; no
  data migration or backfill is required.

### External embeds + calendar import + NZ breaks
Per-venue integration links live on `Venue` (`loadedRosterUrl`,
`googleCalendarUrl`, `icalFeedUrl`, `externalRefreshMinutes`,
`lastExternalSyncAt`), edited in Settings → Integrations (admin, or a venue's
own manager, via `PUT /api/admin/venues/[id]`).

Two mechanisms:
1. **Live embeds** — the Loaded roster + Google Calendar links render in iframes
   on the Calendar page's LOADED ROSTER / EVENTS tabs (auto-refresh, OPEN↗
   fallback). The Loaded "PublicRoster" URL is a token-gated SPA with no
   anonymous JSON/iCal feed, so it can only be embedded, not imported.
2. **Import onto the PLANNER** — the Google Calendar link (its derived
   `…/ical/…/basic.ics` feed) and any pasted `.ics`/webcal `icalFeedUrl` are
   fetched + parsed server-side (`lib/ical.ts` — no dependency; handles
   line-folding, all-day vs timed, UTC/naive times, and basic RRULE expansion
   within a ~−60/+400 day window) and stored as `CalendarEvent` rows. They show
   as `◆` events on the month grid + day modal. `lib/external-sync.ts`
   `syncVenueCalendar()` upserts by `@@unique([venueId, source, uid])` (changed
   events update in place) and soft-deletes events no longer in the feed (per
   source, only when that source fetched cleanly) — the "update, no double-up"
   guarantee. Triggered by `POST /api/admin/calendar/sync` ({venueId} → that
   venue; admin with none → all venues; manager → own), which the CalendarClient
   calls on opening the PLANNER and on the venue's refresh interval, plus a
   manual SYNC NOW button. `/api/admin/calendar` GET merges events into the
   per-day map and returns `lastSyncedAt`. Recurring events use a per-occurrence
   uid (`baseUid_YYYYMMDD`) so re-sync stays idempotent.

`lib/breaks.ts` computes NZ rest/meal break entitlements from shift length
(`formatBreaks(start,end)`), shown on each roster shift and as a reference table
in Settings.

### iVvy — read-only events sync (built 2026-12, hardened #251/#253)

A per-venue, **read-only** iVvy connection imports bookings, sessions and room
blockouts into the existing calendar and caches BEO PDFs. Nothing is ever written
back to iVvy. Settings → **IVVY** (ADMIN for the connection and room map) stores
`host`, `ivvyVenueId`, `apiKey`, `apiSecret` (write-only), `isActive`,
`syncPastDays` / `syncFutureDays`, `includeStatuses` (explicit allow-list; empty =
import nothing; cancelled is always skipped), `lastSyncAt` / `lastError`, and the
room map (`Area.ivvySpaceId`, `@@unique([venueId, ivvySpaceId])`).

**API contract (#251).** Every call is
`POST https://{host}/api/1.0/venue?action=…`, signed with **hex HMAC-SHA1**
(`X-Api-Authorization: IWS <key>:<sig>`), `Content-MD5`, `IVVY-Date`
(`YYYY-MM-DD HH:mm:ss` UTC) and `X-Api-Version: 1.0`. Collections return
`{ meta: { totalResults, start, perPage, count }, results: [...] }`.
`getBookingList`, `getBookingSessionList` and `getBookingBeoList` **require
`perPage`** (100) alongside `start`; `getBookingBeoList` also requires `venueId`.
Filters are flat `field__GREATERTHAN` / `field__LESSTHAN` keys
(`ivvyDateRangeFilter`): `dateEventStart` for bookings, `startDate` for sessions.
Booking status is `currentStatus`. Sessions carry `startDate` / `endDate` +
`startTime` / `endTime` and attendee counts (pax: expected → agreed → guaranteed →
set → actual → `booking.guestCount`). Blockouts carry `startDate` / `startTime` /
`endDate` / `endTime`. BEOs expose `file.filename`; `beoType` is stored as a label
(3/6/11/12 → BOOKING/SESSION/E-BOOKING/E-SESSION BEO). Times are venue wall clock
stored in UTC parts — never `new Date(value)`.

**Sync.** Window = `syncPastDays`/`syncFutureDays` in the venue timezone. One
`CalendarEvent` per session (`uid = ivvy-session-<bookingId>-<sessionId>`) and per
blockout (`uid = ivvy-blockout-<id>`), source `IVVY`, area from the mapped room.
Unmapped spaces with activity are reported, never silently dropped; a venue with
**no** mapping imports everything and warns. Sweeps soft-delete IVVY rows only for
a dataset whose every page fetched cleanly; the session sweep additionally requires
a clean booking read and every session matched. BEOs are cached under
`UPLOAD_PATH/ivvy/beo/<venueId>/<bookingId>/` (latest version only; the pre-signed
URL is never stored). An explicit IMPORT creates one BEO-planner `Event` per
`(venueId, ivvyBookingId)`. Sync is manual + daily; iVvy bills per call, never poll.

**Rooms from unmapped spaces (#253).** `POST /api/admin/areas` accepts an optional
`ivvySpaceId` (integer > 0, else 422). Attaching a mapping is **ADMIN-only** (403);
a manager can still create a plain room. A space already mapped to a live room the
venue can see (owned or shared) returns 409
`SPACE #<id> IS ALREADY MAPPED TO <ROOM>`; a soft-deleted room's stale unique key
is cleared in the create transaction. Settings → IVVY → ROOMS lists **IVVY SPACES
NOT MAPPED** after LOAD IVVY SPACES, with **CREATE ROOM** opening a room form
modal (#459 — name, pax max, colour, table plan, setup notes) that posts
`{ venueId, name, colour, capacity, floorPlanId, notes, ivvySpaceId }`.

Combined rooms (#304): additive `AreaCombinationItem` join on `Area` (`combinationAreaId`, `componentAreaId`, sortOrder, soft delete, unique pair spanning deleted rows); no `isCombination` flag — combined = 2+ live components, 1 renders `INCOMPLETE`. A component may belong to several combinations; one level only. `componentAreaIds` is replace-set on area POST/PUT (omitted/null untouched, `[]` clears, array replaces; re-adding revives the soft-deleted row). Read payloads add `components`/`usedIn` (areas, areas/[id], calendar-feeds), `components` on IVVY rooms and `components` on space-availability lanes. Both room delete paths (`DELETE /areas/[id]`, `POST /areas/cleanup` REHOME/REMOVE) detach links and report `combinationsAffected`/`incomplete`; REHOME never moves links. The iVvy sync needs no change — a mapped combined Area imports sessions/blockouts like a plain room; components receive nothing. Deploy: additive `prisma db push` only, no backfill.

#305 save-time occupancy blocking: additive 5 nullable `occupancyOverrideAt/ById/ByName/Reason/Blockers Json?` columns on both `Booking` and `Event` (`db push` only, no override backfill). New boot step `db:migrate-booking-areas` (after `db push`, before seed; NULL `Booking.areaId` only) stamps the seating setup's live room. New pure `lib/room-occupancy.ts` + server `lib/room-occupancy.server.ts`; `occupancyFamily()` in `lib/area-combinations.ts` defines the blocking scope (self + components + combinations; siblings never block). Every booking/BEO write (admin + worker, convert, push, restore, orders→booking, public booking widget) now 409s `ROOM_BLOCKED` before any write; only ADMIN may override with a 10–500 char reason stamped on the record, and every later save re-checks. Event PUT/worker PUT re-check only on an effective room/time/setup change or a non-occupying→occupying transition. Pushing a BEO re-checks; if blocked, it only proceeds when the event's stamped blocker snapshot covers every current blocker (stamps copied to the booking). New shared UI `components/admin/RoomBlockersPanel.tsx`; public bookings cannot override. No #306 sync-time alert in this PR.

iVvy room-clash alerts (#306): additive `RoomClash` (enums `RoomClashKind SESSION|BLOCKOUT`, `RoomClashLocalKind BOOKING|EVENT`, `RoomClashStatus OPEN|RESOLVED`) with unique `[venueId, ivvyEventId, localKind, localId]` spanning soft deletes; `Venue`/`CalendarEvent` relations; no FK to `Booking`/`Event`. Detection runs in `syncIvvyVenue` after both sweeps, against the target venue and only for clean session/blockout datasets (batched, try/catch, never mutates or delays the sync); additive `IvvySyncResult.roomClashes`. New pure `lib/room-clashes.ts` + server `lib/room-clashes.server.ts`; family anchored on the iVvy row's area (self + components + parents); iVvy-only sessions/blockouts; local booking statuses per #305; BEO CONFIRMED/IN_PROGRESS with `bookingId: null`; same-iVvy-booking exclusion. Dashboard `ROOM_CLASHES` widget + ATTENTION line, ACK/UNACK + DB-only RESCAN; past clashes never auto-resolve — ACK on a past clash resolves as `ACKNOWLEDGED_PAST`, ACK on a live clash only stamps; auto-resolve only when the conflict genuinely disappears. Calendar `CLASH` badge + month/day, booking-date and event deep links. Additive `db push` only, no backfill, no iVvy writes or local mutations.

**Routes:** `/api/admin/ivvy` (GET/PUT config), `/api/admin/ivvy/test` (POST),
`/api/admin/ivvy/sync` (POST, one venue), `/api/admin/ivvy/rooms` (GET/PUT),
`/api/admin/ivvy/beos` (+ `/[id]/pdf`, `/import`), `/api/cron/ivvy`
(`CRON_SECRET`).

### Calendar room feeds + per-venue import switch (#252, #254)

`lib/room-names.ts` `isHumanRoomName` strips a trailing `" <number>"` (including
repeats) before judging a name and rejects any whitespace-separated token over 24
characters, so base64 calendar ids with a `" 1"` suffix are flagged as junk. Both
the **LIKELY JUNK ROOMS** panel (Settings → ROOMS) and the boot `migrate-areas`
use it. `lib/ical.ts` `googleEmbedToIcal` decodes standard/URL-safe base64
(padded or not) `src` values to the real calendar id before building the `.ics`
URL; a plain `name@domain` src is untouched and a non-id decode falls back to the
raw value. `migrate-calendar-feeds` reuses that helper and is **no longer wired
into `docker-entrypoint.sh`** (manual-only; the script stays in
`packages/db/package.json`), so a reboot cannot resurrect room feeds from the
legacy `Venue.googleCalendarUrl`.

`Venue.calendarImportEnabled Boolean @default(true)` (Settings → GENERAL →
INTEGRATIONS, admin or the venue's own manager) stops **new** imports only. When
off, `lib/external-sync.ts` `loadFeeds` fails closed and returns `[]` before any
query/fetch (no feed rows and no legacy `googleCalendarUrl` / `icalFeedUrl`
fallback), `syncAllVenues` filters disabled venues, and the manual
`db:migrate-calendar-feeds` skips the venue via the pure
`packages/db/prisma/calendar-feed-migration.ts` planner. Existing `CalendarFeed`
rows and imported `CalendarEvent`s are never deleted by the switch. The same block
shows/edits `googleCalendarUrl`, shows `icalFeedUrl` read-only when set, and has
**REMOVE GOOGLE CALENDAR LINK**, which confirms and saves `googleCalendarUrl: ''`
**and** `icalFeedUrl: ''` (it also removes the Calendar → EVENTS iframe); the PUT
response is merged into the venue list so switching venue cannot resurrect the
links.

### Calendar (roster + time off)
`Shift` (per-staff, per-date, `startTime`/`endTime` as local "HH:mm" strings) drives a
month calendar. `/api/admin/calendar?year=&month=&venueId=` returns a per-day map
of shifts + time-off (read from `StaffAvailability.timeOff`, not
`TimeOffRequest`) + imported events + a `dutiesRequired` flag (computed from task
schedules via `isTaskDueOnDate`) + `pendingCount` + `lastSyncedAt`. Admin manages
shifts (`/api/admin/shifts`) at `/admin/calendar`; pending availability
approvals banner-link to `/admin/team?tab=availability`. The PLANNER also shows
a live-floor list of who is currently clocked in (refreshed every 30 s). Staff
see their own upcoming PUBLISHED shifts and break entitlements at `/w/calendar`.
`TimeOffRequest` and `/api/admin/timeoff` + `/api/worker/timeoff` are **legacy** —
no UI calls them (time off is now a flag on `StaffAvailability`; the
`db:migrate-timeoff` script converts old rows). Times are local strings (no tz
math); dates are @db.Date keyed via `formatDateKey`. `lib/calendar.ts` has the
month/range/time-validation helpers.

### Availability, roster, clocks & payroll (Team hub, built 2026-08)

`/admin/team` (`TeamClient`) is the hub — tabs **STAFF · ROSTER · AVAILABILITY ·
CLOCKS · PAYROLL** (`lib/hub-tabs.ts` `TEAM_TABS`). `/admin/staff`, `/admin/roster`,
`/admin/clocks`, `/admin/payroll` are `hubRedirect()` stubs. There is no
`/admin/availability` page — availability is a Team tab.

**Availability** — `StaffAvailability` (one row per staff × date,
`@@unique([staffId,date])`) is the unified availability/time-off store:
15-minute `segments` windows, `type AVAILABLE | UNAVAILABLE | PREFERRED`
(PREFERRED = legacy casual opt-in), `timeOff` flag, `status PENDING | APPROVED |
DECLINED`, optional `seriesId`/`seriesStartDate`/`seriesEndDate` for weekly
repeats (materialised one row per occurrence, 104-week horizon when "no end").
Pure logic in
`lib/availability.ts` (70 tests — window algebra, `autoComplement` = anything
not AVAILABLE is UNAVAILABLE, free-window algebra (`freeWindows` /
`freeWindowsFrom` / `describeFreeWindows`), series helpers, presets, the weekly
request cut-off helpers). **A day's
state is judged by FREE time**: `availabilityState` returns `AVAILABLE` (free
all day), `PARTIAL` ("SPLIT" — free part of the day; a morning-only day must
never read as a blanket unavailable) or `UNAVAILABLE` (no free time), and the
admin availability pin + roster overlays count PARTIAL as available — for
today, only the free time still ahead of the current clock. Prisma work in
`lib/availability.server.ts` (23 tests — plan→execute model, cut-off gate). Workers declare at
`/w/availability` (`WorkerAvailabilityClient` + shared
`components/availability/`). AVAILABLE-only days auto-approve and stay editable;
any worker change touching an APPROVED UNAVAILABLE/time-off row is stored as an
`AvailabilityEditRequest` (scope THIS/FROM/ALL) for a manager to APPLY or
DISCARD. A **THIS** edit on a series day **detaches** it: the row is written
with `seriesId: null` as a standalone day, so later FROM/ALL changes to the
series no longer override it (detaching the final occurrence re-pins the
remaining series end via `AvailabilityPlan.syncSeriesId`). `/admin/team?tab=availability` (`AvailabilityAdminClient`) is the
review grid. The GET returns `today` computed in the **venue timezone** so the
TODAY marker / opening week are correct even when the venue is ahead of UTC; both
availability clients fall back to `localDayKey()` (`lib/date-nav.ts`, device-local)
— never the UTC `keyOfDay()` — for the initial default. Approvals are person-centred: only staff with pending work are
listed, and opening a person shows their declarations and edit requests with the
current day next to the proposed one. A request can target a day outside the
visible range: the GET also returns that day's current row, so the panel always
shows what is being replaced (never "not in range"). A manager can open either in
`AvailabilityDayEditor` (`proposalToEntry` in `lib/availability.ts` maps a stored
SET proposal to an entry) and save an admin override; a `MARK_APPLIED` action on
`/api/admin/availability/requests/[id]` then retires the request without running
its stored plan. FILTER STAFF narrows the grid only (never the approvals queue)
and groups with no matching staff are hidden. Notes show on worker month/week
cells, the admin grid, edit-request previews and worker pending-request cards.
Routes: `/api/admin/availability` (+ `/clear`, `/review` incl. `NOTE`, `/[id]`
PATCH notes/reviewNote/lock/leave-processed, `/requests/[id]`, `/delete-series`,
`/series`, `/locks`, `/locks/unlock`, `/time-off`), `/api/worker/availability`
(`/[id]` PATCH notes;
the worker `/clear` and `/[id]` DELETE both return 403 — clearing is a manager
action — plus `/requests/[id]`). Guards:
`team.availability.view|edit|approve`.

**Day-level lock (#12/#14, narrowed #159)** — `StaffAvailability.lockedAt` /
`lockedById` / `lockedReason` (all nullable). Set manually from the admin day
editor (`LOCK` / `UNLOCK`, optional reason) and **automatically only for a
single day**: a `/review` APPROVE locks when it targets exactly one day (no
series), and applying a single-day `THIS` edit request locks that day. A series
or multi-day approval/apply never locks — series/future days are protected by the
weekly cut-off gate and the approved-UNAVAILABLE edit-request path instead, and
individual locks stay manual, single-day, detached rows. Applying an admin
override opened from a single-day declaration/request sends `lock: true` (a
series write never honours it). A plain grid override does not change the lock;
auto-approved pure-AVAILABLE worker saves never lock. A locked day:

- files a worker save as an `AvailabilityEditRequest` (same path as an
  approved block-out) — see `rowsTouchedByPlan` in `lib/availability.server.ts`;
- is **stripped** from admin writes and reported in `skipped`; a single-day
  write that only touched locked dates returns 409 `{ error: 'LOCKED — UNLOCK FIRST', locked: [...] }`;
- keeps **notes editable** via the notes-only PATCH (admin `/[id]` = `{ notes?,
  reviewNote?, locked?, lockedReason? }`, worker `/[id]` = `{ notes }` only),
  which never touches availability/status/lock fields;
- is skipped by drag-fill and bulk clear client-side (and by
  `cancelPendingAvailability`).

The shared `AvailabilityDayEditor` renders locked days read-only for admins
(`LOCKED — UNLOCK TO EDIT`, `UNLOCK`, comments still writable) and lets workers
submit a change request (`SEND CHANGE REQUEST`).

**Day-level locks only + lock history (#264, built 2026-12).** There is no
series-lock concept: `UNLOCK SERIES` and `GET/POST
/api/admin/availability/unlock-series` are removed. Every lock writer records an
`AvailabilityLockEvent` (`LOCK | UNLOCK`, actor, reason, soft delete; indexes
`(venueId, date)` / `(staffId, date)`) — the series/admin write lock, a
single-day review APPROVE, the `/[id]` PATCH, `unlockAvailabilityDays` and the
bulk unlock. The `🔒 LOCKS` pop-up beside HISTORY has LOCKED NOW (grouped by
person) + HISTORY (every lock/unlock event), filters, `LOCKED BY/AT/REASON`,
`LOCKED n× · LAST UNLOCKED …`, and multi-select bulk unlock (cap 200). A lock
from before this change shows `LOCKED SINCE <lockedAt>`. `GET
/api/admin/availability/locks` feeds it; the series read side moved to `GET
/api/admin/availability/series`, so DELETE SERIES keeps its per-date review.

**Legacy review notes (#61).** `StaffAvailability.reviewNote` and
`AvailabilityEditRequest.reviewNote` are historical columns. The old separate
REVIEW NOTE inputs, the `✎ REVIEW` grid marker and the declaration card's
notes-only actions are gone; existing values are backfilled into the comment
thread. `POST /api/admin/availability/review` still accepts `action: 'NOTE'`
for compatibility, and `PATCH /api/admin/availability/[id]` still accepts
`reviewNote`, but the UI no longer calls either. A save that moves a row back to
`PENDING` (`executeSet` with `status: 'PENDING'`) clears
`reviewNote`/`reviewedAt`/`reviewedById`; admin overrides are `APPROVED` and
leave the review stamp alone.

**Comments replace the note areas (#152, built 2026-11).** Each staff member +
day now has one history thread in `AvailabilityComment` (`venueId`, `staffId`,
`date @db.Date`, optional `seriesId`, `body`, `source WORKER_APP | MANAGER |
SYSTEM`, optional `authorId`, unique `legacyRef` for the backfill, soft delete;
indexes `(staffId, date)` and `(venueId, date)`). The UI (`AvailabilityCommentThread`)
replaces the old WORKER NOTE / REVIEW NOTE inputs on the declaration card, edit
request card and `AvailabilityDayEditor`; rows are one line until expanded, show
author · source · time · body, and offer delete when the server allows it.
Sources are stamped automatically (`VIA APP` for workers, `MANAGER` for admin).
`StaffAvailability.notes` stays the current/latest comment (the grid, roster
overlay and worker month cells keep their cheap read) and every comment write
mirrors the newest live body back onto it. Managers can always delete; staff can
only delete their own when `Venue.staffCanDeleteAvailabilityComments` is true
(**default false** = managers only; toggled in Settings → GENERAL → ROSTER
AVAILABILITY). A multi-day declaration posts its comment to every affected day;
a restricted manager without `team.availability.edit` gets a read-only thread
(`canAdd` / `canDelete` from the GET), and an old request `reason` with no
matching comment is shown as a `LEGACY REASON` line. The confirm/decline review
flow, locks and the edit-request pipeline are unchanged.

Routes: `GET/POST/DELETE /api/admin/availability/comments` (GET
`team.availability.view`, writes `team.availability.edit`; MANAGER venue-locked,
ADMIN uses the `admin-active-venue` cookie; `?staffId=&date=`) and
`GET/POST/DELETE /api/worker/availability/comments` (worker JWT, own staff only,
`?date=`; DELETE 403 unless the venue toggle allows deleting their own comment).
`GET` returns newest-first comments + the effective per-comment `canDelete`; POST
caps the body at 500 characters. The idempotent `db:migrate-availability-comments`
(wired after `db push`, so it runs on every boot) converts the old `notes` /
`reason` / `reviewNote` columns on `StaffAvailability` and `AvailabilityEditRequest`
into comment rows with their original author + timestamp. It plans against every
existing comment (live **and** soft-deleted): an existing `legacyRef` is skipped;
a seed whose staff + day + body already exists is written as a soft-deleted
**tombstone** carrying its `legacyRef` (so a later boot can never duplicate a
normal comment or resurrect a deleted one); otherwise it creates a live comment.
**The boot pass never writes `StaffAvailability.notes`** — runtime comment writes
call `mirrorAvailabilityCommentNotes`, and a boot re-mirror would overwrite a
newer series note on a non-anchor day. Worker series saves store the comment on
the anchor day and show a caption that the latest note is applied to every day
the save writes.

**Dates are day-first (#152).** `lib/date-nav.ts` adds `formatDateDMY`
(`12-11-2026`) and `formatDateDayDMY` (`THU 12-11-2026`), and `formatDateShort`
is now DD-MM-YYYY (never `AUG 9, 2026`). The request popup shows the weekday +
DMY. Locale-less `toLocaleDateString()` calls were replaced with the shared
day-first helper so a US device cannot render `MM/DD/YYYY`.

**Worker series edits + removal requests (#59) + admin bulk clear (#13) +
weekly default (#7) + in-place refresh (#16)** - worker writes pass
`allowedScopes: WORKER_EDIT_SCOPES` (`THIS`/`FROM`), so a worker may detach one
day (`THIS`, `seriesId: null`, `syncSeriesId` keeps the remaining series end
correct) or apply the change to every occurrence from the clicked day onwards
(`FROM`, rows rewritten in place with the same `seriesId`; earlier days are
never touched). `ALL` is outside the worker policy and is clamped to `THIS`,
and an anchor before the venue-local today is rejected with a 400. The worker
editor hides `ALL` and `CHANGE SERIES END` and defaults a series edit to
`JUST THIS DAY` (`THIS`, the one-off detach); choosing `FROM` is a deliberate
series edit and shows `FROM <date> ONWARDS — PAST DAYS UNCHANGED`. A series day
also offers **`REQUEST REMOVAL`**, which
posts to `POST /api/worker/availability/series-request`: it validates the
series belongs to the session's staff member, files a `CLEAR`/`FROM`
`AvailabilityEditRequest` for future occurrences only, skips manager-locked days
into `skipped`, and **never deletes anything** (a duplicate pending removal for
the same series returns 409). `applyEditRequest` re-checks at APPLY time: a
target that is now past or manager-locked is left alone and reported in
`skipped`. If **every** target is skipped it writes nothing, keeps the request
`PENDING` and reports `LOCKED — UNLOCK FIRST` (or `ALL DAYS ARE IN THE PAST`)
instead of silently retiring it; a partial apply writes the remaining days and
reports `skipped` + `wrote`. A newer pending request for the same day+action (or
series+action) marks the older ones `SUPERSEDED` (`SUPERSEDED` was added to
`AvailabilityRequestStatus`), and confirming a declaration supersedes any pending
request whose whole target set it covers. **Workers edit a day, they never clear it**: the worker UI has no
per-day `CLEAR` and no `SELECT DAYS` bulk clear, and
`/api/worker/availability/clear` plus `DELETE /api/worker/availability/[id]`
stay 403. Only the admin grid supports
**bulk clear** (shift-click a range on one staff row, or `SELECT DAYS`, then
`CLEAR SELECTED (n)` with confirmation); clearing loops the existing `/clear`
route one day at a time with `scope: 'THIS'` (no bulk API). Users with
`team.availability.edit` also get **`LOCK SELECTED (n)`** and
**`UNLOCK SELECTED (n)`** beside clear: a small confirmation modal takes an
optional reason for locking, then LOCK SELECTED loops
`PATCH /api/admin/availability/[id]` with `{ locked: true, lockedReason }`
while UNLOCK SELECTED uses the bulk
`POST /api/admin/availability/locks/unlock` (`{ ids, reason? }`, cap 200) — for
populated selected days only (blank and already in the target state are skipped
and counted) — and every lock/unlock writes a lock event. There is no bulk-lock
API and no worker-side lock action.
Selection is one row/range and clears on navigation. `+ ADD WINDOW` uses
`addWorkingWindow` so a day whose windows already cover all 24 hours (where a
plain `addWindow` would silently no-op) gains an editable row. A non-normalised
split is edited through `addWindow`, so moving the new row's edge opens a real
gap that persists instead of merging straight back.

**Popup has no CLEAR; series actions.** The day editor
(`AvailabilityDayEditor`) no longer renders a CLEAR button (worker or admin) —
clearing is main-screen only (`SELECT DAYS` → `CLEAR SELECTED (n)`). A series day
gets **`DELETE SERIES`** (ADMIN or `team.availability.edit`). DELETE uses the
same per-date review modal and keeps `JUST THIS DAY` / `FROM THIS DAY ONWARDS` /
`WHOLE SERIES`; the dates the manager selected are sent as `unlockDates`, so
**UNLOCK & DELETE** actually removes them instead of silently skipping. It posts
to `POST /api/admin/availability/delete-series` (reuses `clearAvailability` with
`bypass`, soft-deletes) and unlocks only the selected in-scope dates through
`unlockAvailabilityDays` (recording lock events); it still reports any locked day
the manager did **not** select in `skipped`, and dismisses pending
`AvailabilityEditRequest` rows for the removed dates. Nothing is unlocked unless
the client sends `unlockDates`.
Managers keep the grid clear; the old `/clear` route is unchanged. The
admin review card labels a CLEAR request by its scope — `CLEAR THIS DAY` /
`REMOVE SERIES FROM THIS DAY` / `REMOVE WHOLE SERIES`. A pending request whose
target days are still locked shows **`UNLOCK & APPLY`**: it unlocks the
request's exact locked target rows by id through `unlockAvailabilityDays`
(recording lock events) and then applies the request, so an accepted request
really happens; if the apply still returns 409 the request stays pending.

The worker view
defaults to **WEEKLY** and remembers the toggle in
`sessionStorage['hospo-worker-availability-view']` (validated, falls back to
week). Live pages refresh in place: `AvailabilityAdminClient` and `RosterClient`
keep the previous payload mounted and show `REFRESHING…` on save-triggered
reloads, restoring scroll via `lib/use-scroll-restore.ts`
(`captureScroll` / `restoreScroll` + `useScrollRestore()`); keyed containers use
`data-scroll-key`. `lib/cell-fill.ts` also exports `dayRange` /
`toggleSelection` for the selection logic.

**Weekly request cut-off** — `Venue.availabilityCutoff Json?`
(`{ day: 0-6 (Sun-Sat), time: "HH:mm" }`), set in Settings → GENERAL →
ROSTER AVAILABILITY. For each roster week the deadline is the chosen weekday +
time in the week *before*; once it passes, a worker's save for that week files
an `AvailabilityEditRequest` even when no protected row is touched
(auto-approval stops). Pure helpers `parseAvailabilityCutoff` /
`cutoffDeadlineKey` / `isPastCutoff` / `describeAvailabilityCutoff` + the
`planPastCutoff` gate check (gate carries `cutoff` + venue-local `nowMinutes`).
The worker GET returns `cutoff` and the phone shows a deadline banner. Admin
writes bypass it.

**Cut-off warning chips (#157, warning only).** The admin GET also returns
`cutoff` and `nowMinutes` (venue-local, from the shared `venueNow` clock). For
every pending declaration and edit request `requestCutoffState(...)` marks
`PAST_CUTOFF` or `NEXT_ROSTER_WEEK` and the queue shows a compact chip plus a
"CHECK THE ROSTER BEFORE APPLYING" strip. It is advisory only — APPLY / CONFIRM
are never blocked and server behaviour is unchanged. (`cutoffDeadlineKey` puts a
week's deadline in the previous week, so the calendar week containing today is
always past its own deadline; `NEXT_ROSTER_WEEK` therefore flags the upcoming
Monday–Sunday week that is actually being rostered.)

**Worker session timeout** — `Venue.workerSessionTimeoutMinutes Int? @default(15)`
is the phone inactivity limit, set in Settings → GENERAL → WORKER SESSION
(5–480 minutes; blank/0 = env fallback). It drives the JWT `exp`, the cookie
`maxAge`, and the client guard from one resolver (`lib/worker-session-timeout.ts`).
An active phone slides its own session via `POST /api/worker/session/refresh`;
going idle signs out to `/w/login`. Admin sessions are untouched.

**Drag-fill (admin only)** — every day with an entry carries a corner handle on
the admin availability grid. Dragging it opens a confirmation modal, then copies
that day's settings across a day range (same person) by looping
`POST /api/admin/availability` per target day. If the source day is part of a
weekly series, the modal also offers **JUST THESE DAYS** (standalone copies) or
**WEEKLY SERIES** (weeks / no-end, starting from the first dragged day). The
worker availability view has no drag-fill — workers tap a day to edit. Rectangle
hit-testing is the shared `lib/cell-fill.ts`.

**Declined declarations restore (#250, built 2026-12).** `StaffAvailability`
gains `previousState Json?` (the APPROVED day a PENDING declaration replaces) and
`declinedAt DateTime?` (the "was declined" stamp kept on a restored day).
`availabilitySnapshot` captures only an existing APPROVED row; a
PENDING-over-PENDING write keeps the earliest snapshot, a DECLINED/new row
captures nothing, and an identical write returns `UNCHANGED` without clearing the
marker. DECLINE restores `type`/`isAllDay`/`segments`/`timeOff` + `APPROVED`
with a `status: 'PENDING'` guard, keeps the manager as the review audit, and
**never** restores the lock, series membership, notes or review stamps. A day
with no snapshot keeps the DECLINED proposal + `declinedAt`. One `SYSTEM`
comment per restored day records `DECLINED <day> — REQUESTED …, REVERTED TO …`
plus the manager note (not mirrored onto `notes`), and the review response gains
`reverted: string[]`. The marker clears on a later approval or successful write;
CANCEL still just soft-deletes (a manager who cancels rather than declines keeps
the old behaviour — open follow-up).

**Time off blocks availability (#266, built 2026-12).** The invariant is
`timeOff ⇒ at least one blocked window`, enforced in `buildAvailabilityPayload`
for **both** worker and admin saves (400
`TIME OFF MUST BLOCK SOME OF THE DAY …`). Ticking TIME OFF on a fully free day
flips it to all-day UNAVAILABLE on the toggle edge only; a half day keeps the
available windows and blocks the leave part. A worker save that would make a
live PENDING/APPROVED time-off day fully available is filed as an
`AvailabilityEditRequest` instead of overwriting the leave; changing your own
leave window still saves directly, and admin writes never file a request. The
approval queue chip reads `TIME OFF — CHECK PAY / EXTERNAL ENTRY`, and the
request card warns `REMOVES TIME OFF` (including CLEAR requests; declined rows
are not treated as live leave). Legacy "time off + fully available" rows are
normalised by the **manual** `db:migrate-timeoff-blocks` script (never wired into
boot — it rewrites manager-approved evidence); until it runs, re-saving such a
row is rejected with the invariant message.

**Time off to process (#270, built 2026-12).** `StaffAvailability` gains
`leaveProcessedAt` / `leaveProcessedById` / `leaveProcessedNote` — an
operational checklist marker, **not payroll**. The admin availability toolbar has
`TIME OFF TO PROCESS (n)` beside HISTORY, backed by
`GET /api/admin/availability/time-off` (`team.availability.view`; venue-local
last 90 → next 90 days, person/state filters, 500-row cap + `truncated`).
`PATCH /api/admin/availability/[id]` accepts
`{ leaveProcessed, leaveProcessedNote }`: PROCESS requires an APPROVED time-off
day (400 otherwise) and stamps the actor; UNDO clears all three. Each action
writes a `SYSTEM` comment in the same transaction and deliberately does **not**
mirror onto `notes`. The marker survives an identical/no-op write (lock, re-tag,
unchanged series day) and clears when the leave content changes, time off is
removed or a soft-deleted row is revived; #250's snapshot excludes it. The
toolbar badge is venue-wide and unwindowed, so existing approved leave shows as
TO PROCESS until handled. The day editor shows
`PAY / EXTERNAL ENTRY: TO PROCESS` / `PROCESSED <date> — <note>` with MARK
PROCESSED / UNDO (admin only; workers never see it).

**Overlapping series safety (#264 PR 1, built 2026-12).** A series is the rows
tagged with its `seriesId`; `seriesStartDate DateTime? @db.Date` now stores the
declared start (backfilled by the boot-wired
`db:migrate-availability-series-start`, min date per staff+series, never moved
forward). A FROM edit expands `[anchor, declared end]` (or the 104-week horizon);
ALL expands `[seriesStartDate, end]`; `repeat` only changes the end. Before any
write, `lib/availability-series.ts` detects overlapping series and standalone
cadence days; an unconfirmed request returns **409**
`{ error: 'OVERLAPPING SERIES', conflicts, takeoverDates, locked, needs:
'OVERLAP' | 'LOCKED' | 'BOTH' }`. The confirmation offers **MERGE** (admin only;
one series over the union and the edited availability applied to every day),
**TAKE OVER** (keep both; this series owns the shared dates, the other is trimmed
and re-pinned) or **ADJUST**; workers may only take over/cancel, and a locked
target turns the whole worker plan into an edit request. `unlockOnly` +
`confirmUnlock: true` clears exactly the planned locked dates in one transaction
and never writes availability. A taken-over series is re-pinned (start/end
recomputed; no rows = gone) inside the write transaction; stored edit requests
carry `takeoverSeriesIds` so APPLY re-pins too. Notices list the exact
skipped/taken-over dates (`describeSkippedDates`, 5 + `+N MORE`). Drag-fill
SERIES now hard-fails on an overlap with an instruction to open the day and
confirm; a deliberate one-off inside an expanded range is absorbed (the
confirmation says so).

**Sticky admin grid headers (#265, built 2026-12).** The roster and availability
grids are both capped inner scrollers (`max-h-[70vh]`, `overscroll-contain`,
`data-scroll-key`), so the day-of-week row pins while the grid scrolls. Stacking
is corner 30 > day header 20 > pinned staff/shift content 10, and the pinned
header background is opaque. Scroll restore, drag-fill and in-place refresh are
unchanged; the worker phone month header is untouched.

**Quick-pick presets (#249, built 2026-12).** `Venue.availabilityPresets` stores
sectioned presets `{ sections: [{ id, name, sortOrder, audience: BOTH|ADMIN|WORKER,
presets: [{ key, label, startTime, endTime }] }] }` (legacy flat arrays resolve as
one BOTH section named QUICK PICKS; null/corrupt/empty falls back to
MORNING/AFTERNOON/EVENING). Caps: 12 sections / 20 presets. The day editor renders
collapsible sections of toggle picks (`aria-pressed`; tapping a fully applied
preset removes it; the selected state derives from the windows so manual edits
stay in sync). The worker GET returns BOTH+WORKER only; the admin grid returns
BOTH+ADMIN only; Settings → GENERAL → ROSTER AVAILABILITY has the full editor
(sections add/rename/reorder/delete + audience, presets label/start/end, RESET,
live preview). No schema change.

**Roster** — `/admin/team?tab=roster` (`RosterClient`, 14 tests): week/day grid,
staff grouped by derived Position (drag headers; persisted `Position.sortOrder`),
DRAFT/MIXED/PUBLISHED week status (`ShiftStatus`; only PUBLISHED shifts reach
workers) with bulk publish via `POST /api/admin/roster/publish`, shift modal
(role/colour/tag/break/note/optional linked event), soft warnings for
availability conflict + role readiness (never blocking), PDF export
(`lib/roster-pdf.ts`), and a footer showing paid hours/cost vs budgeted REVENUE
(staffing ratio — `lib/roster-math.ts`, 14 tests; `lib/staff-rate.ts` resolves
StaffPosition → Position → Staff rate). Availability overlays show SPLIT days
with their free windows; **click a day header to pin it** — people with free
time that day float to the top of their group (`sortByPinnedAvailability`), and
for today only the time still ahead counts. Every shift block carries a
**drag-fill handle** (top-right, appears on hover) — drag it to copy the shift
across days and down/up staff rows in one gesture (time-off cells are skipped;
blocked targets are silently left alone). Both copy-fill and moving a shift open
a confirmation modal before writing. The block itself is draggable onto
another person/day to **move** the shift — `PUT /api/admin/shifts/[id]` now
accepts `staffId` (venue-checked, and the department follows the new person).
Creating a shift defaults Role to the person's top-ranked Position; editing
loads the shift's own role and note (the roster payload now carries `note`).
Rectangle math in `lib/cell-fill.ts`. Routes: `GET /api/admin/roster`,
`POST /api/admin/roster/publish`, `POST/PUT/DELETE /api/admin/shifts(+/[id])`.

**Roster hour targets (#139, built 2026-11).** `Staff.minHoursPerWeek` (contract
minimum), `Staff.wantedHoursPerWeek` (casual requested) and
`Staff.targetHoursPerWeek` (admin aim) are additive `Float?` columns edited in
the Staff form under ROSTER HOURS PER WEEK. The roster staff column shows the
scheduled paid hours against them: red under the minimum, warning under the
highest soft goal, green when met/over. The status chip is shown in **WEEK
view only** — a day-view total is one day, not a week, so it would be
misleading. `lib/roster-hours.ts` (pure) owns `hourGoals`, `hourTargetStatus`
(none / under-min / under-goal / met / over), `describeHourTargets`,
`parseHourTarget` and `hourStatusTone`. **These values never affect payroll** —
planning visibility only.

**Roster week templates + copy (#139, built 2026-11).** `RosterTemplate`
(venueId, name, notes) + `RosterTemplateShift` (staffId, positionId, `dayIndex`
0=Monday…6=Sunday, times, break, colour/tag/note, sortOrder, soft delete).
Deleting a template stamps `deletedAt` on its shifts in the same transaction.
Staff/position ids are plain strings so a purged person degrades to a reported
skip. **TEMPLATES** saves the displayed week normalised to Monday–Sunday;
**APPLY** writes DRAFT shifts into a target week in **ADD** or **REPLACE** mode
(REPLACE asks for confirmation, soft-deletes the target week — including
published shifts — and releases its open-shift seats). **COPY WEEK** does the
same directly from the displayed week. Missing/inactive staff are skipped and
reported; a template position that no longer exists is nulled and reported as
`clearedPositionIds`. `lib/roster-template.ts` is the pure mapping
(`dayIndexFromDate`, `dateForDayIndex`, `normaliseWeekToTemplate`,
`buildTemplateWeekRows`, `buildCopyWeekRows`); `lib/roster-week.server.ts` owns
the transactional write. Routes: `GET/POST /api/admin/roster/templates`,
`DELETE /api/admin/roster/templates/[id]`,
`POST /api/admin/roster/templates/[id]/apply`, `POST /api/admin/roster/copy`.

**Working slots (#139, built 2026-11).** `RosterSlot` (venueId, name,
positionId?, start/end, break, `headcount` 1–50, colour/tag, isActive,
sortOrder) is a reusable shift preset — role + time + headcount, **not** an
unassigned requirement layer. **SLOTS** in the roster toolbar creates/edits/
deletes them and **PLACE** puts one on a chosen day for the selected staff,
creating one DRAFT shift per person. Fewer staff than the headcount leaves
unfilled seats (reported); more is rejected. A slot position that no longer
exists is nulled on the created shifts and reported as `clearedPositionId`.
`lib/roster-slot.ts` (pure) owns
`validateRosterSlot`, `planSlotPlacement` and `describeRosterSlot`. Routes:
`GET/POST /api/admin/roster/slots`, `PUT/DELETE /api/admin/roster/slots/[id]`,
`POST /api/admin/roster/slots/[id]/place`. All roster template/slot writes use
`team.roster.edit`; reads use `team.roster.view`.

**Areas + event staffing + open shifts (built 2026-10, reworked 2026-10).**
`Area` is a physical event space (name, colour, optional floor-plan link,
optional capacity, order, notes) that **exists without a calendar**: zero or
more `CalendarFeed` rows attach via `CalendarFeed.areaId`. Areas are managed in
**Events → ROOMS & PLANS → ROOMS** (`RoomsPanel`, `/api/admin/areas` CRUD +
`/reorder`), where each feed row also picks its area; a multi-`src` Google embed
still expands to one feed per calendar. (The old Settings → GENERAL → INTEGRATIONS
block still renders for compatibility; the Events panel is the canonical home.)
`db:migrate-areas` (wired into `docker-entrypoint.sh`
after db push) creates one area per existing feed and backfills
`CalendarEvent.areaId`; `external-sync.ts` stamps `areaId` on imported events
and prefers the area's floor plan, so the worker floor plan auto-switches.

The ROSTER tab's **STAFF / EVENTS toggle** renders the **same interactive staff
grid** for both tabs — EVENTS only adds event chips to the day headers
(time · title · area · pax · fill count; click one to open the staffing modal)
plus SYNC CALENDARS / CLAIMS / + NEW EVENT in the toolbar. Manual events are
`CalendarEvent` rows (`source: MANUAL`) created/edited from the shared
`CalendarEventFormModal` (Calendar PLANNER day modal and the roster), with
title, description, area, date/time (an end at/before the start rolls to the
next day), all-day, pax (over-capacity is a warning, never a block), external
PDF link + uploaded PDF (`/api/admin/calendar-events/[id]/attachment`, same
storage pattern as guide attachments), and required-staff lines. APIs:
`POST /api/admin/calendar-events`, `GET/PUT/DELETE
/api/admin/calendar-events/[id]` (PUT/DELETE are manual-only — imported events
are read-only; edit them in the source calendar). The Calendar PLANNER day
modal also keeps the imported-event floor-plan link.

Clicking an event chip opens `EventStaffingModal`: requirement lines
(`EventStaffing` — position or free-text label, count 1–50, times, break, note;
`StaffingLinesEditor` is shared with the event form), **FIND STAFF** (confirms
and creates `OpenShift` seats, one row per headcount — `expandSeats` in
`lib/open-shifts.ts`, 12 tests), the listed seats with their claims
(APPROVE/DECLINE), and **ROSTERED SHIFTS** — every `Shift` with
`calendarEventId` set, badged CLAIMED (came from an approved claim) or ASSIGNED
(manual link; the shift modal has an EVENT select on the EVENTS tab), with who
holds it and DRAFT/PUBLISHED status. `reviewOpenShiftClaim` stamps
`calendarEventId` on the created DRAFT shift and fills the seat. **Manual
roster links consume seats too**: creating/editing a shift with an event
(`syncShiftSeatLinks`) fills a matching OPEN seat (`fillSeatForShift` — exact
time + role first, then role, then time, then any); deleting it or clearing the
event link releases the seat (`releaseSeatForShift` declines its APPROVED claim
so the worker can re-claim), and moving the shift to another person updates the
seat holder. Workers with a matching position
(or seats with no role) see claimable seats on `/w/shifts`
(`WorkerShiftsClient`), CLAIM with an optional note (`OpenShiftClaim`
PENDING). Worker schema/lib
tests: `lib/open-shifts.server.ts` (27 tests). Guard:
`team.roster.view|edit|approve` (approve = claims). The worker
`GET /api/worker/calendar` also returns `openShiftCount` for the dashboard PICK
UP SHIFTS tile. Manual-event pax/PDF/description detail stays manager-side.

**Clocks** — `TimeClock` (+ `TimeClockBreak`, `TimeClockEdit` audit rows) with
optional per-shift `positionId`, geo fields (`clockInLat/Lon`, `geoValid` via
`lib/geo.ts` haversine fence — advisory only), `source WORKER | ADMIN`,
`approvalStatus PENDING | APPROVED | REJECTED`, cached `breaksMinutes`. Worker
UI at `/w/timeclock` — clock in/out with best-effort geolocation, break timer,
recent sessions; one active session per person is enforced in the API (not a DB
index). Admin at `/admin/team?tab=clocks` (`ClocksClient`, 5 tests) lists
sessions, approves/rejects (optional reason), and edits with a per-field audit
trail. Guards: `team.clocks.view|manual|approve`.

**Payroll (NZ)** — `PayPeriod` (`OPEN`/`CLOSED`, re-closing deletes + recalculates
entries), `PayrollEntry` (full NZ breakdown: ordinary/overtime/public-holiday
hours, gross, holiday pay, annual-leave accrual, alt days owed, PAYE, ACC, KiwiSaver,
student loan, net, employer cost, `breakdown Json` per session),
`PayrollSettings` (per venue: frequency, minimum wage, ACC rate, KiwiSaver,
student loan, holiday-pay %, tax code, overtime toggle/threshold/rate),
`PublicHoliday` (venueId null = national; 2026–27 seeded), `AlternativeDay`
(day-in-lieu ledger). Pure engine `lib/nz-payroll.ts` (26 tests —
PAYE brackets, secondary tax codes, ACC/KiwiSaver/student loan,
`payrunForStaff`) + `lib/payroll.ts` (6 tests — reads APPROVED closed sessions
and replaces entries/alt-days in one transaction). PH hours paid 1.5× and accrue
one AlternativeDay per PH date worked; casuals get 8% holiday pay paid out;
permanents accrue 4/52. `/admin/team?tab=payroll` (`PayrollClient`) has PERIODS ·
PUBLIC HOLIDAYS · ALT DAYS · SETTINGS tabs, CLOSE PERIOD, MARK PAID, CSV/HTML
export, payslip modal. Staff record tax code / KiwiSaver / student loan on the
Staff form. Guards: `team.payroll.view|close|markpaid|export`. **Guidance, not
compliance-grade** — code comments say reconcile against IRD.

**NZ breaks** — `lib/breaks.ts` (13 tests) computes rest/meal entitlements from
shift length (Employment Relations Act 2000 s69ZD), shown on roster shifts and
worker schedules. Two known engine gaps: `nz-payroll.classifyBreakMinutes` is
tested but not called by `payrunForStaff` (all clocked break minutes are
deducted as unpaid), and `payroll.calculateStaffHours` is only used by tests.

### Booking system (Phase 5, built)
`Booking` + `BookingTable` models drive a table reservation system with floor plan
integration. `Booking` holds date, start/end time (local "HH:mm"), party size,
contact details, source (ONLINE/PHONE/WALK_IN/WOOCOMMERCE), and status
(CONFIRMED/PENDING/CANCELLED/SEATED/COMPLETED/NO_SHOW). `BookingTable` is a
junction linking bookings to `SetupItem` (specific tables).

**Availability engine:** `lib/booking-availability.ts` exports pure functions
(`checkAvailability`, `getAvailableTables`) that filter booked tables from
overlapping time slots. `GET /api/admin/bookings/availability` exposes this as
an endpoint, accepting date, time range, party size, and venue ID — returns
per-setup available table count and total capacity.

**Auto-seat on create:** `POST /api/admin/bookings` reuses `planAutoSeat()` from
`lib/auto-seat.ts` with greedy bin-packing. On create it fetches the chosen
`FloorPlanSetup`, collects existing tables + booked tables, runs the bin-packer,
and creates `SetupItem` + `TableGroup` rows automatically. Also creates a
`CalendarEvent` (MANUAL source) for calendar visibility with floor plan linking.

**Admin page:** `/admin/ops?tab=bookings` (the `/admin/bookings` stub redirects) — time-grid diary view (06:00–24:00 in
half-hour increments) with booking cards showing contact, party size, duration,
table assignments, and colour-coded status. Date navigation, venue selector,
+ NEW BOOKING modal with availability check, inline STATUS changes, and
soft-delete.

**API routes:**
| Route | Methods | Purpose |
|-------|---------|---------|
| `/api/admin/bookings` | GET, POST | List by date+venue; create with auto-seat |
| `/api/admin/bookings/[id]` | PUT, DELETE | Update fields/status; soft-delete |
| `/api/admin/bookings/availability` | GET | Check per-setup capacity for date/time/party |

**Integration:** Bookings create `CalendarEvent` rows (source: MANUAL) and
`FloorPlanSetup` rows linked via `calendarEventId` — the same chain used by
WooCommerce auto-seating. This means bookings appear on the calendar, the FOH
view, and the worker floor plan view with auto-switching layouts.

**Two booking views:** DIARY (time-slot list 06:00–24:00) and TABLE (tables down
left grouped by section, 15-min time columns across top). TABLE view supports
click-to-create, drag-edge-to-resize, and colour-coded booking blocks. New
bookings auto-select the first available Room/Setup for table assignment.

**Services (bookable windows).** `Service` (venue-scoped, optional
`wooCategoryId`, `bookableTimes Json` override, `bookingIntervalMinutes`,
`tablePlanSetupId` — seating resolves against this layout), `ServiceSlot`
(weekly day-of-week windows + `maxCovers`), `ServiceException` (one-off date
override / closure). Pure `lib/service-schedule.ts` (19 tests — exception
overrides weekly, cover totals), `lib/service-windows.ts` (20 tests — merged
windows, bookability), `lib/service-seating.ts` (11 tests — capacity gate +
bin-packer keyed by `furnitureKey`). Admin editor at
`/admin/ops?tab=menu&sub=services` (`/admin/services` redirects);
`GET /api/public/config` + `GET /api/public/availability` expose them to the
Woo plugin; `POST /api/public/bookings` is the booking-only widget path.

**Backup/restore (#296, built 2026-12; restore rewritten #652–#654 / PR #657).**
`GET /api/admin/backup` returns a **JSON-only** export
(`hospo-ops-backup-YYYY-MM-DD.json`; `?uploads=1` adds every file under
`UPLOAD_PATH` recursively, base64, root-relative paths). There is no
`pg_dump`/`tar`/`psql` dependency in the image — the Prisma JSON export is
canonical, and an empty export returns a clear 500. `POST
/api/admin/backup/restore` accepts JSON only (SQL is refused 422) and a `mode`
field (case-insensitive): **`replace` (default)** truncates every public dumpable
table except `_prisma_migrations` and reloads all rows in one transaction
(rollback on failure; all-or-nothing; uploads are only written after a successful
replace, with traversal/reserved-name guards); **`merge`** adds rows by id (Venue
updates via `ON CONFLICT (id) DO UPDATE`, per-row for duplicate ids in a batch)
and skips any unique conflict per row with `ON CONFLICT DO NOTHING`, reporting
per-model `skipped`. Columns/tables come from one `information_schema.columns`
catalog query and one `pg_constraint` FK query: tables are ordered by FK metadata
(cycles/fallback reported in `warnings`) and self-referencing FKs (Venue
`shared*VenueId`, `Task.parentTaskId`, …) use a two-phase insert-then-UPDATE; a
non-null self-FK falls back to dependency order with a warning. The old static
`RESTORE_ORDER` list no longer exists — do not add future tables to a static
order list; dynamic FK ordering and dynamic public-table discovery cover them
automatically. `createdAt`/`updatedAt`/`deletedAt` are preserved from backup rows
(missing NOT NULL timestamps inject `now()` and NOT NULL booleans inject `false`
only when the column has no DB default), `String[]` columns restore as PostgreSQL
arrays, rows are batched (200) with explicit Prisma transaction timeout,
non-dumpable table keys are rejected, and responses include `mode`,
`rowsRestored`, `skipped` (`{model, skipped}[]`), `warnings`, `failed` (plus the
existing `success`/`type`/`models`/`restored`/`uploads`). Settings → GENERAL →
BACKUP & RESTORE has a REPLACE (default) / MERGE selector with destructive
confirm copy, renders per-model failures from error responses plus per-model
skipped rows and warnings, and its success message is mode-aware.
Table/upload failures are reported (`failed`/`skipped`) instead of silently
dropped. The download sets `X-Backup-Failed-Tables` when a table could not be
read and `Cache-Control: no-store`. `GET /api/admin/seed-export` is unchanged.
Post-replace boot-seed collision is handled by the #655 guard
(`BackupSettings.restoredAt`, see "SEED DATA CONVENTIONS").

**Scheduled backups (#296 Phase 2, built 2026-12).** A global, ADMIN-only
`BackupSettings` singleton (`id "global"`; disabled by default, `02:00`
`DEFAULT_TIMEZONE`, keep 7, uploads off) drives a once-a-day internal-cron job
that writes `backup-YYYY-MM-DD-HHmm.json` to `UPLOAD_PATH/backups` via a unique
`.tmp` + atomic rename, records `lastRunAt/Status/Error/Path/Bytes/Warning`, and
prunes older valid archives (never the newest) only after a successful write. The
claim is a conditional `updateMany` (a scheduled run also requires a new local
day; a `RUNNING` row older than 2 h is reclaimed), so restarts and second
instances do not duplicate a day; a partial export stores a warning and still
records OK. Routes: `GET/PUT /api/admin/backup/settings`, `POST
/api/admin/backup/run` (409 BUSY, 500 FAILED), `GET /api/cron/backup`
(`CRON_SECRET`). Settings → GENERAL → BACKUP & RESTORE has SCHEDULED BACKUPS
(enable/time/uploads/keep, SAVE, BACK UP NOW, last status + partial-archive
warning, VIEW IN FILES → BACKUPS). Dashboard ATTENTION shows a red `BACKUP
FAILED` when enabled or the failure is <36 h, amber for stale (>36 h),
never-run, or a stale `RUNNING`. `lastBytes` is clamped to the Int range. Phase 3
(external/S3 destination) is deferred; README documents a host-level
`rsync`/`restic`/`borg` hook on the uploads volume.

**Customer database:** `/admin/ops?tab=customers` — the Customers hub (sub-tab
label `CUSTOMERS`; id stays `bookings`) now reads **real `Customer` records**
(orders, events, memberships and bookings linked via `Booking.customerId`),
with batched counts, last activity, unified timeline, edit, MERGE INTO…,
per-record UNLINK, HIDE/RESTORE and an UNLINKED BOOKINGS panel (LINK / CREATE);
`PARKING MEMBERS` lives beside it. Bookings link to Customers on write and via
the boot backfill `db:migrate-booking-customers`. See "Customers page on real
Customer records" in the 2026-12-15/16 batch section.

### Events / BEO (Banquet Event Orders) — built 2026-08

`Event` is the single event model — an **enquiry is just an Event with
`status: ENQUIRY`** (no second table). Status flow:
`ENQUIRY → DRAFT → TENTATIVE → CONFIRMED → IN_PROGRESS → COMPLETED`
(plus `CANCELLED`). Nothing downstream (booking, calendar event, layout,
pre-order) is created until it is **CONFIRMED and pushed**.

**Blocks** — an event is a list of `BeoBlock` rows (`type String`, `config Json`,
`sortOrder`) so a new block type is a library entry, not a migration:
`lib/beo-blocks.ts` (32 tests) defines 14 built-ins (CUSTOMER_DETAILS,
DINING_STYLE, MENU_SELECTION, DRINKS_SELECTION, DIETARY, ROOM_SETUP, TIMELINE,
STAFFING, VENDORS, TRANSPORT, PAYMENT, NOTES, HISTORY, CUSTOM_TEXT). Fields can
bind to Event columns (`eventField`); `stripBoundFields` stops bound keys
shadowing the row; `normaliseConfig` backfills but never drops unknown keys.
Venues author custom block types via `BeoBlockDef` (`/api/admin/beo-block-defs`).
`BeoBlockLink` attaches guides/tasks/checklists to a block **area** (polymorphic
`targetId`, no FK — a purged target simply disappears). Admin keeps blocks in
the builder (`EventBuilder` + `BeoBlockEditor` / `BeoBlockLibrary` /
`BeoBlockReferences`), plus `BlockLibraryPanel` for custom defs. The event header
and the `ROOM_SETUP` block render the selected setup as a `RoomSetupCard` (room
label, pax/style, photos, and a table-plan thumbnail) — see "Room setups".

**Templates** — `BeoTemplate` (`venueId null` = built-in global; blocks stored
as JSON without ids). One venue template can be flagged `isMaster` — the enquiry
intake form (`/api/admin/event-templates/[id]/master` demotes the incumbent in a
transaction). From-event snapshots via `/api/admin/event-templates/from-event`.
`/admin/events` tabs (`EVENTS_TABS`): ENQUIRIES · EVENTS · **PIPELINE** ·
TEMPLATES · REQUESTS · BLOCK LIBRARY. PIPELINE (`PipelinePanel`, 2 tests) is a
7-column status board; selecting a card shows the **auto-derived flow**
(`lib/event-flow.ts`, 6 tests — PLANNING/PREP/EVENT DAY from areas, linked
tasks/checklists and timeline rows; no authored graph).

**Pricing** — `lib/event-pricing.ts` (10 tests) prices menu blocks against live
`MenuItem.price` (duplicate lines merged; a purged product is skipped, never
priced $0).

**Customer share link** — `POST /api/admin/events/[id]/share` mints a token
(stored **hashed**, sha256; raw URL shown once; rotating invalidates the old
one), rendered at `/e/[token]` (`EventShareClient`). `lib/event-share.ts`
(8 tests) is an explicit **deny-list** — `STAFFING`/`NOTES`/`HISTORY` are never
public; `internalNotes` is never copied. Customers can submit EDIT / APPROVAL /
SIGN_OFF requests (`BeoChangeRequest`); managers resolve them at
`/admin/events?tab=requests`; an accepted APPROVAL/SIGN_OFF stamps
`customerApprovedAt/ByName`. All changes append to `Event.history` (append-only
JSON log).

**PDF** — `GET /api/admin/events/[id]/pdf?variant=full|client|kitchen`
(`lib/beo-pdf.ts`, 11 tests): KITCHEN re-sorts dietary first, CLIENT uses an
allow-list, HISTORY always omitted.

**Push to bookings** — `POST /api/admin/events/[id]/push`
(`lib/event-booking.ts`), idempotent by `(venueId, MANUAL, uid event-<id>)`:
upserts a `CalendarEvent`, seats on the service's `tablePlanSetupId` → event
`setupId` → "unseated" warning, creates/updates a `Booking` **in place**
(tables replaced wholesale), creates a pre-order `WooOrder` (source MANUAL,
`M-####`) from priced blocks, and links everything back. `Event.pushToBookings`
is off by default.

**Worker access** — managers always; floor staff need `events.events.create` or
`events.events.edit` (`lib/worker-event-access.ts`). `/w/events`
(`WorkerEventsClient`) is a stacked, click-to-add block builder (no drag) with
the same SAVE / CONVERT / PUSH / PDF actions, calling `/api/worker/events*`.

**API routes:** admin `events` (+ `[id]`, `/blocks`, `/convert`, `/push`,
`/share`, `/pdf`), `event-templates` (+ `[id]`, `/apply`, `/master`,
`/from-event`), `event-requests` (+ `[id]` PATCH), `enquiries`, `beo-block-defs`
(+ `[id]`), `beo-block-links`, `beo-references`, `services` (+ `[id]`). Public
`events/[token]` + `/request`. Worker mirrors of the above under
`/api/worker/events*` + `/api/worker/enquiries`.

### Staff attendance events — RSVP + calendar invites (#131, built 2026-11)

A **staff event** (staff get-together, training, briefing) is deliberately
separate from the customer/BEO `Event` and from `Shift`/`OpenShift`. Accepting an
invite **never** creates or changes a roster shift.

**Models (3):** `StaffEvent` (`venueId`, title, description, location, `startsAt`,
`endsAt`, `allDay`, `attendanceRequired`, `allowMaybe`, `requireDeclineReason`,
optional `responseDeadline`, notes, `status DRAFT|PUBLISHED|CANCELLED`,
`createdById`, `reminderSentAt`, soft delete), `StaffEventAudience`
(`kind` = the shared `AudienceKind` DEPARTMENT/SECTION/POSITION + `targetId`),
`StaffEventInvite` (`staffEventId` + `staffId` unique, `response PENDING|ACCEPTED|
DECLINED|MAYBE`, `respondedAt`, `reason`, `reminderSentAt`, soft delete).
`Notice.staffEventId` is a **unique nullable** link: one Notice per event.

**Publishing is the delivery step.** Create/update materialises one
`StaffEventInvite` per targeted active staff member via the pure
`resolveStaffEventTargets` (audiences unioned with explicit invitees; no
audiences and no explicit people = whole venue). A DRAFT stores invites but
sends nothing. Publishing sets `PUBLISHED`, creates/updates the linked Notice —
**pinned, IMPORTANT, `requiresAck: false`** (the RSVP is the acknowledgement)
with `endsAt` = the event end, mirrors `StaffEventAudience` to `NoticeAudience`,
and materialises invites. The worker notices route delivers a staff-event
notice **only to people with a live invite**, so a whole-venue notice cannot
leak an explicit-only invite.

**Invites are snapshots of who was targeted at save/publish time.** A person
hired *after* an event is published is **not** invited automatically: edit and
re-save the event (or publish again) to materialise them. Every admin save
re-materialises invites, including a DRAFT, so editing specific people is not
deferred to publish.

**Audience changes retain people.** Responded invites are never removed.
When a manager saves a changed target set, PENDING invitees who are no longer in
an audience or the explicit list are soft-deleted; leaving the explicit list
unspecified on an API call derives it from the rows already present so
historical clients do not drop people. Clearing **all** specific people on an
audience-less event falls back to whole-venue targeting.

**Responses.** Accept/Decline always; Maybe only when `allowMaybe`. The window
is `responseDeadline`, else `endsAt`, else `startsAt`; staff can change their
answer until it closes. `requireDeclineReason` makes a reason mandatory for
DECLINE. **Dates are venue-local wall clock stored in UTC fields** (the roster
convention), so window/notice comparisons use `wallClockNow(now, venue.timezone)`
— never a real-UTC `new Date()` against a stored wall-clock deadline. All of this
is pure in `lib/staff-events.ts` (`buildStaffEventFields`,
`validateStaffEventResponse`, `wallClockNow`, `attendanceFor`,
`resolveStaffEventTargets`, `buildStaffEventIcs`) and is re-validated
server-side.

**Worker UI.** `/w/notices` renders a first-class staff-event card
(`StaffEventNoticeCard`) with the full details inline, large ACCEPT / DECLINE
buttons (MAYBE only when allowed), the current answer, a change-until-deadline
hint, reminder treatment and **ADD TO CALENDAR** once accepted. Opening
**FULL DETAILS →** goes to `/w/staff-events/[id]` (same card, standalone).
`/w/calendar` lists upcoming staff events with the person's response; admin
`/admin/calendar` shows staff events as a separate `▲ STAFF EVENT` chip, its day
modal lists them, and both calendars keep shifts/imported events untouched.

**`.ics` invite.** `GET /api/worker/staff-events/[id]/ics` is worker-session and
invite-checked; it emits title, times (all-day = DATE values with exclusive
DTEND), location, description and organiser. Timestamps are **floating local**
(no Z) because the stored values are venue wall clock. Accepting never writes a
Shift.

**Admin UI.** **Team & execution → Notices** gains a **STAFF EVENTS** tab
(`StaffEventsPanel`): create/edit (title, description, location, date/times,
all-day, required/optional, Maybe, decline reason, response deadline, notes,
audiences + specific people), DRAFT/PUBLISHED, attendance counts
(YES/NO/MAYBE/NO REPLY), a per-person attendance popup with decline reasons,
**REMIND NO-REPLIES** (in-app only: stamps `reminderSentAt` on the event and
every pending invite), delete, and **⬆ IMPORT FROM EMAIL**. Changing the
audience later keeps existing invites so a response is never lost; PENDING
invites for people no longer targeted are soft-deleted. No new sidebar entry —
it lives in the existing Notices hub.

**Import from email (#89 framework).** `lib/import/staff-event.ts` builds the
copy-paste LLM prompt and tolerantly parses the answer (title, date, times,
all-day, location, description, required/Maybe/decline flags, optional
audience `DEPARTMENT:` / `SECTION:` / `POSITION:` name). `ImportModal` previews
and inline-edits the row, matching an existing event by **title + date**.
`GET/POST /api/admin/import/staff-events` resolves audience names against the
venue and creates **DRAFT** events (never published automatically), reporting
unknown audiences as warnings. Imported events are created with **no invite
rows**: publishing materialises a known audience. An unrecognised or missing
audience gets a loud `NOBODY WILL BE INVITED` warning and publish is blocked
(`409 SET WHO IS INVITED BEFORE PUBLISHING`) until the manager sets an audience
or specific people, so a typo can never invite the whole venue. One suggested
audience per imported event is supported (`DEPARTMENT:`, `SECTION:` or
`POSITION:` name); specific people and extra audiences can be added in the
editor after import. The manager reviews the list and clicks PUBLISH.

| Route | Methods | Purpose |
|-------|---------|---------|
| `/api/admin/staff-events` | GET, POST | List with attendance counts / create (publishes by default, `publish: false` = draft) |
| `/api/admin/staff-events/[id]` | GET, PUT, DELETE | Detail + invites / edit + resync notice+invites / soft-delete event+notice+invites |
| `/api/admin/staff-events/[id]/publish` | POST | Publish a draft, materialise invites, send the notice |
| `/api/admin/staff-events/[id]/remind` | POST | Stamp `reminderSentAt` on the event and every pending invite |
| `/api/worker/staff-events/[id]` | GET | Invited worker's event view |
| `/api/worker/staff-events/[id]/respond` | POST | Accept/Decline/Maybe with server-side window + reason validation |
| `/api/worker/staff-events/[id]/ics` | GET | Downloadable `.ics` for an invited worker |
| `/api/admin/import/staff-events` | GET, POST | Import refs + existing events / create DRAFT events from reviewed rows |

**Guards:** admin routes reuse `notices.notices.view` (GET) and
`notices.notices.post` / `.delete` (writes), because the feature lives in the
Notices hub; MANAGER is venue-locked. Worker routes use the worker JWT and the
invite row, not a manager grant. **Deploy note:** additive schema only — let
`prisma db push` create the three tables and the unique `Notice.staffEventId`
column; no data migration is needed.

**Worker notice management + response visibility (#268 PR 1, built 2026-12).**
`Venue.noticeResponseVisibility Json?` (null = defaults) controls who can read
response lists **in the worker app**: `noticeAcks` and `staffEventRsvps`, each
ADMIN/MANAGER/STAFF (ADMIN always forced on; MANAGER on; STAFF off). It is a
venue-level JSON setting (admin Notices hub → NOTICE RESPONSES), not a permission
key. Worker notices gain manage mode (create/edit/delete) for
`notices.notices.post`/`.delete`, an all-notices `?manage=1` list, venue-validated
audiences, and generated staff-event notices are read-only (409). Response reads
(`/api/worker/notices/[id]/acks`, `/api/worker/staff-events/[id]/attendance`, the
invitee GET summary) are gated by the role visibility; the access helper is
`lib/worker-notice-access.ts` (+ `.server.ts`), and `lib/notice-responses.ts`
shares the applicable-staff resolver. The admin acks route now includes audiences
and uses the same resolver, so `READ n/m` and the modal agree for
section/position notices. **PR 2 (full staff-event management on the phone) is
merged (#294, 2026-12-09) — see below.**

**Worker staff-event management (#268 PR 2, built 2026-12).** The worker app can
now create/edit/publish/remind/delete staff events from `/w/notices` → **STAFF
EVENTS** (tab visible with `notices.notices.view`), with the phone-first editor
(title, description, location, dates/times, all-day, required/Maybe/decline
reason, response deadline, notes, audiences + specific people, PUBLISH & NOTIFY),
an attendance list and per-person responses. Routes: `GET/POST
/api/worker/staff-events`, `GET .../refs`, `GET .../[id]?manage=1`,
`PUT`/`DELETE .../[id]`, `POST .../[id]/publish`, `POST .../[id]/remind` and
`GET .../[id]/attendance`; every route forces the session venue and validates
audiences/specific staff. Writes use the existing `notices.notices.*` grants
(ADMIN always, unrestricted MANAGER, restricted MANAGER / STAFF only with the
grant — deliberately stricter than older worker helpers); response visibility
stays role-gated by `Venue.noticeResponseVisibility`. Deleting an event cascades
its linked notice + invites; a generated staff-event notice still 409s `DELETE
THE EVENT INSTEAD`; import-from-email and the attendance PDF stay admin-only. No
schema change.

### Calendar notifications (#269 Phase 0+1, built 2026-12)

A **calendar notification** places a dated closure/activation/notice on the
calendar **and** delivers it as a Notice. `CalendarNotification` wraps a `Notice`
(`noticeId @unique`): the notice owns title/body/priority/pinned/requires-ack/
audiences/recipients; the wrapper owns `kind`
(`ACCESS_CLOSURE | ACTIVATION | NOTICE`), `startsAt`/`endsAt`, `allDay`,
`location`, `visibility` (`EVERYONE | MANAGERS | ADMIN`) and an RRULE subset
(`FREQ=DAILY|WEEKLY`, `INTERVAL`, `BYDAY`, `UNTIL`, `COUNT`). New guard key:
`calendar.calendar.notify`. Create/update writes the notice + wrapper in one
transaction. Targeting: **EVERYONE** keeps the notice's own audiences/recipients;
**MANAGERS** resolves matching managers/admins into `NoticeRecipient` and writes
**no NoticeAudience**; **ADMIN** resolves admins only; an empty manager/admin
target is 422 (never whole-venue); explicit people win when no audience is set.
`visibility: ADMIN` may only be authored by an ADMIN. Recurrence is expanded on
read within the requested window (no materialised rows/cron); a date-only `UNTIL`
is inclusive to end of day, and multi-day blocks repeat as blocks. The admin
calendar shows a notification line + `+N`/REPEATS/legend; the worker calendar
shows only applicable notifications (never ADMIN rows) with NEEDS GOT IT linking
to Notices. A linked notice is managed from the calendar: the admin notices list
shows a CALENDAR badge + OPEN IN CALENDAR, a generic notices PUT returns 409
`MANAGE IN CALENDAR`, and deleting the notice cascades the wrapper.

Phase 0 (no schema) extracted `lib/recurrence.ts` (iCal now delegates),
`lib/swiftpos-sales.server.ts`, `lib/missed-tasks.ts` and
`lib/roster-metrics.server.ts`. **Meetings (Phases 2–3) are built (see below);
Phase 4 (`MeetingBlockDef`) is not shipped.** Deploy: additive `db push` only.

### Manager meetings (#269 Phases 2–3, built 2026-12)

Five additive models: `ManagerMeeting` (venue, title/description/location,
startsAt/endsAt, allDay, `MeetingStatus SCHEDULED|COMPLETED|CANCELLED`,
templateId?, minutes, createdBy, completedAt), `MeetingAttendee` (unique
meeting+staff, `present`, note), `MeetingBlock` (`type String` library key, title,
`config Json`, sortOrder — the `BeoBlock` pattern), `MeetingTemplate` (venueId null
= built-in, `blocks Json`, `defaultAttendees Json`, duration, sortOrder) and
`MeetingAction` (text, owner snapshot, dueDate, `MeetingActionStatus OPEN|DONE`,
`taskId @unique`). `Task` gains only the back-relation; `CalendarNotification` is
unchanged (meetings have their own calendar lane).

Pure libs `lib/meeting-blocks.ts` (seven blocks `ATTENDEES/METRICS/AGENDA/
DISCUSSION/NOTES/ACTIONS/CUSTOM_FIELDS`, normalisation, server-side permission
stripping), `lib/meeting-metrics.ts` (snapshot shape, seven group defs, filter,
per-group refresh merge, `CAPTURED` in the venue timezone) and
`lib/meeting-actions.ts` (validation, overdue, task-field mapping); server halves
`meeting-metrics.server.ts` (ROSTER, BUDGETED REVENUE, SWIFTPOS SALES, LOCAL
ORDERS, BOOKINGS/COVERS, TASKS, TRAINING; SwiftPOS best-effort `UNAVAILABLE`,
366-day window cap), `meetings.server.ts` and `meeting-templates.server.ts`.
Metrics are **snapshotted at create** and on explicit REFRESH; every group is
permission-stripped server-side (never CSS-hidden), and a refresh only updates
groups the caller can access. `MAKE TASK` creates a one-off `Task` (due date
required) in one transaction with a conditional `taskId` stamp (409 on a double
click) and needs both `team.meetings.manage` and `execution.tasks.create`.

UI: **Team & execution → Roster & Pay → MEETINGS** (`TEAM_TABS`; the tab is
filtered before `resolveTab`, and a hidden URL falls back to STAFF);
`MeetingsClient` (list/editor, blocks, templates, attendees, minutes, METRICS +
REFRESH, actions, SAVE AS TEMPLATE), `MeetingTemplatesPanel` (CRUD/duplicate/
reorder, built-ins read-only) and `MeetingActionsPanel`. The admin calendar gains
a `meetings` lane only with `team.meetings.view`; the worker calendar shows
attendee-only meetings read-only. Help: new `meetings` article +
`team-roster-availability` legend.

Guards `team.meetings.view|manage`; MANAGER venue-locked, ADMIN venue-access
checked. Deploy: additive `db push` creates the five tables + two enums; the
global `WEEKLY MANAGERS` built-in template is an idempotent seed row. **Phase 4
(`MeetingBlockDef` / venue-authored field definitions) is not shipped.**

### Floor planner (Phase 1 + 2, built)
To-scale venue layout editor using **PixiJS v7** canvas (migrated from Konva 2026-06 — Konva's
draggable+React caused unresolvable event target and race condition bugs). Admin creates floor
plans with room dimensions (real cm). Elements are drawn using drawing modes (WALLS,
SECTIONS) directly on the canvas. Tables are created and managed from the **inventory module**
(`/admin/ops?tab=inventory` → FURNITURE/TABLES category), not from a drag palette. Elements are drawn
in real cm; room.scale transform handles zoom/pan (no per-element scaling). Canvas fills
available space via ResizeObserver.

**Canvas features:** middle-click pan, mouse-wheel zoom (0.2x–5x centered on cursor), zoom
slider in toolbar via `FloorplanToolbar`. Element drag uses pointer-delta (captured start
position + delta) — tracks cursor reliably at any speed. Multi-select via Shift/Ctrl+click +
rubber-band rectangle. Edge-aware grid snapping (snaps to nearest grid line — left OR right
edge). GRID snap ON by default. Rotation via preset buttons (0°/45°/90°/135°/180°/270°).
Global text scale slider (0.5x–3.0x). Per-type styled rendering (table with legs, chair as
bracket `[` shape, door with swing arc, booth bench with cushion inset, etc.). Bracket `[`
is the default chair style with per-side checkboxes (T/B/L/R) and 5cm gap from table edge.

**Dimension overlay:** Toggleable `[ ] DIM` mode in toolbar — draws architectural `|--30--|`
style width/depth lines outside a selected element's bounding box in blue with monospace labels.

**Right-panel inspector:** `FloorplanInspector` replaces raw number inputs with width/depth
range sliders (20–500cm) and preset buttons (`60×60`, `80×80`, `120×60`, `200×100`). For
polygon booth benches, shows Seat Capacity input, linked table checkboxes, and an
AUTO-CALCULATE button (2 seats per linked table).

**Section zones:** coloured rectangles drawn on canvas with 0.06 fill / 0.4-0.6 border opacity,
section name watermark, saved as JSON on FloorPlan. Element section grouping overlay (coloured
border + faint fill when element matches a zone's sectionId). SECTIONS mode button gates zone
drawing/drag — zones non-interactive otherwise. Zone resize handles (8 white squares — TL/TC/TR/
ML/MR/BL/BC/BR — drag to resize, grid-snapped). Zones with auto-rotated watermark for portrait
orientations. Per-element/zone labelScale input.

**Data flow:** Bulk SAVE sends all elements as one PUT to `/api/admin/floorplan/[id]/elements`,
which diffs incoming IDs vs existing DB IDs — soft-deletes removed elements, updates existing,
creates new ones (all in one
transaction). Response includes `_clientId`→real-ID mapping so local state updates consistently.

**Save validation:** Deduplicates table labels within the plan — no two TABLE elements
can share the same label.

**Multiple views** per venue (slug-based, one default). Workers see a read-only PixiJS canvas
at `/w/floorplan` with zoom/pan enabled and a view switcher if venue has multiple plans.
Calendar events can link to a floor plan (admin event modal selector); worker auto-switches
to the event layout with banner: "EVENT MODE — [Name] LAYOUT ACTIVE".

**Undo/redo:** Ctrl+Z / Ctrl+Shift+Z pushed on add, delete, drag-end, transform-end.

**Key architecture:** `FloorPlanPixiCanvas` component contains the PIXI.Application. Room
transform via `room.scale + room.position` (no manual `* scaleFactor` per element). `viewRef:
ViewState` shared with parent for coordinate conversion on drops. Canvas clamp prevents elements
exiting room bounds. All element interaction is handled via pointer-events-tracking on the stage
(not per-node), using ref-mutable state for drag operations.

### Furniture Unification (Phase 2.8, built 2026-07-31)

A table used to exist **three times over**, which is what made the planner feel
"detailed but broken":

| Old model | Held | Used by |
|---|---|---|
| `InventoryItem` (TABLES) | stock count, photos, purchase data | inventory page |
| `TableProfile` | dimensions, chairs, numbers, BOM | setup layer, bookings, auto-seat |
| `FloorPlanElement` type `TABLE` | its own x/y/w/d/chairs | base plan only |

The first two were joined **only by matching name strings**
(`profiles.find(p => p.name === item.name)`), so renaming either side silently
detached stock from geometry. Worse, the setup layer had **no way to add a
table at all**: the canvas drop handler expected a `tp_<id>` drag payload that
nothing in the app emitted any more, so no tables → no groups → no bookings →
nothing for auto-seat to seat.

**Now: one record.** A piece of furniture is an `InventoryItem` with geometry
fields set — name, photo, qty owned, footprint, shape, chair rules, table
numbers and BOM all on one row.

- New `InventoryItem` fields: `elementVertices` (polygon outline), `seatingDensity`,
  `maxHeadChairs`, `tableNumbers`, `chairItemId` (which chair type seats it).
  `elementShape` now accepts `POLYGON`.
- `FurnitureBomItem` — self-referential BOM on `InventoryItem`, replaces `TableProfileItem`.
- `SetupItem.furnitureItemId` replaces `tableProfileId` (kept nullable for migration);
  `SetupItem.chairs` (Json `ChairSlot[]`) replaces `chairEdges`.
- `FloorPlanSetup.isDefault` — see "Default layout" below.

> **`TableProfile` is deprecated but still declared in `schema.prisma`.**
> `docker-entrypoint.sh` runs `prisma db push --accept-data-loss` **before** any
> migration script, so removing the models here would drop the tables before
> `migrate-furniture.ts` could read them. Delete both models only once every
> deployment has run the migration at least once.

**Migration:** `packages/db/prisma/migrate-furniture.ts`
(`npm run db:migrate-furniture`), wired into `docker-entrypoint.sh` **after**
`db push`. Idempotent — each phase re-checks its own state,
so a half-finished run resumes on the next boot. Six phases: profiles →
inventory, placements rewired, one default layout per plan guaranteed,
base-plan tables lifted into the default layout (grouped by footprint so twelve
identical tables become one furniture type with `totalQty` 12, elements
soft-deleted), table numbering, default chair types seeded.

**Default layout.** Every floor plan has exactly one `FloorPlanSetup` with
`isDefault: true` — the venue's everyday arrangement. It is created on demand
(`ensureDefaultSetup`), **cannot be deleted** (409 from the DELETE route), and
**owns the real table numbers**: table 12 is a physical spot in the room. Event
layouts are additional named setups that inherit the numbering and can override
per table; the venue reverts to the default when no event is active. Promoting
another layout to default demotes the incumbent in the same transaction.

**Geometry + chairs — `lib/furniture.ts` (pure, 72 tests).** Rectangles,
circles and freeform polygons all reduce to one closed ring wound so the
outward normal of every edge is `(-uy, ux)`, so chairs, snapping and area
totals have exactly one case to handle.

- `logicalEdges()` merges raw segments into the sides a person would recognise
  (turn angle < 30°). This is load-bearing: a circle is polygonised into 48
  ~7cm segments that would each be rejected as "too short to seat", but they
  bend gently so they merge into one 314cm side and seat evenly around the
  curve. A rectangle's 90° corners exceed the tolerance, so it keeps its four
  sides and its head-edge capping. Head caps are applied only to four-sided
  outlines — applying them to a curve or an L-booth would strip out most seats.
- **Chairs are stored as `t` in [0,1) around the outline**, not as per-edge
  counts. That is what lets a chair be dragged anywhere on any shape, and
  rotating the table carries its chairs for free. `projectToPerimeter` turns a
  drag into a new `t`; `chairTFromWorld` is its world-space inverse.
- `validatePolygon` rejects self-crossing outlines — a crossed shape makes
  chair distribution and area totals nonsense.

**UI.** `FurnitureForm` + `FurnitureShapeEditor` (in Inventory → TABLES) replace
`TableProfileForm`, whose chair-edge designer was **never included in the save
body** — every edit to it was silently discarded. The shape editor draws
freeform outlines (click to place points, drag to adjust, grid-snapped) with a
live chair/area/perimeter readout. `FurniturePalette` is the visual picker in
the planner's right panel: each tile draws the piece's real outline and seats,
with `available/total` badges; drag onto the canvas or click to arm and click to
place. `/admin/table-profiles` and `/api/admin/table-profiles` are **removed**.

**Watch out:** anything grouping placements by furniture must use
`setupItemFurnitureKey()` (or `resolvePlacedFurniture()` server-side) and gate on
a non-null key. Comparing `tableProfileId` directly is a trap — after migration
every row has `null`, so `null === null` makes every table on the plan match
every other one (this bug reached the snap/auto-join path and is now covered by
`lib/furniture-key.test.ts`).

| Route | Methods | Purpose |
|---|---|---|
| `/api/admin/furniture` | GET, POST | List (`?type=CHAIR` filters) / create furniture |
| `/api/admin/furniture/[id]` | GET, PUT, DELETE | CRUD; DELETE 409s while still placed |

### Inventory-Aware Spatial Planning Engine (Phase 3+, built 2026-07)

The floor planner has been upgraded from a basic drawing tool into a layered, inventory-aware
spatial planning engine suitable for large event centers. The canvas uses three distinct
`PIXI.Container` layers controlled by `FloorPlanPixiCanvas`:

- **baseLayer** — static walls, fixtures, zones (locked / non-interactive in setup mode)
- **sectionBoundaryLayer** — translucent section boundary polygons with colour fills and name watermarks
- **setupLayer** — interactive tables/furniture (draggable, selectable, snappable)

**Layered Floor Plans:** A `FloorPlanBase` (the existing `FloorPlan` model with permanent walls
and fixtures) can have many `FloorPlanSetups` — named furniture layouts for specific events
(e.g. "WEDDING RECEPTION", "CONFERENCE"). Each `SetupItem` records X/Y coordinates and
references an `InventoryItem` via `furnitureItemId` (see "Furniture Unification"). Setups are
saved independently via `PUT /api/admin/floorplan/[id]/setups/[setupId]/items`.

> The old `TableProfile` + `TableProfileItem` BOM models described below were **replaced by
> inventory-backed furniture** in 2026-07-31 — the models are deprecated (kept only for
> migration) and nothing in the app writes them. Read "Furniture Unification" above for the
> current data model; `chairEdges`/per-edge chairs were likewise replaced by `SetupItem.chairs`.

**Setup Editor:** `FloorPlanEditor.tsx` has been extended with a setup toolbar (switcher
dropdown, +NEW, DELETE, GROUP/UNGROUP buttons). When a setup is active, placing tables
from the Furniture palette is done via the canvas — existing tables are created through the
inventory module (`/admin/ops?tab=inventory` → TABLES category), added to plans as `SetupItem`
records. Available/pool
counts are shown as badges (`3/5`). Canvas rubber-band selection works for setup items.

**Room setups (photo-backed, built 2026-11).** A room setup is a `FloorPlanSetup`
with presentation metadata — `roomName`, `areaId`, `guestCapacity`, `setupStyle`
and `imageUrls String[]` — while the setup geometry stays the single table plan.
`lib/room-setup.ts` (pure) renders the label (`[ROOM] - 22PAX SIT DOWN`, falling
back to the setup name), normalises the editor payload and sanitises photo URLs.
The admin editor's `+ NEW SETUP` / `EDIT SETUP` open the shared
`RoomSetupModal` (name, room, pax, style, notes, photos via `MultiImagePicker`)
instead of the old `window.prompt`; the setup bar shows the label and thumbnails.
**Events → ROOMS & PLANS** (`RoomsPanel` / `RoomSetupsPanel`) is the canonical
home: TABLE PLANS embeds `FloorPlansClient`, ROOMS edits Areas + calendar feeds,
and ROOM SETUPS is a venue-wide list (`GET /api/admin/floorplan-setups`) that
links each setup to a room via `FloorPlanSetup.areaId` and edits presentation
fields. `/admin/floorplan` and `/admin/settings?tab=floorplans` redirect there.
Events carry `setupId` as before; the event header and the BEO `ROOM_SETUP` block
render a `RoomSetupCard` (label, pax/style, photos, and a read-only
`SetupPlanThumbnail` SVG of the linked layout). Customer share pages stay
unchanged — room photos are internal and are **not** added to the share view.
Managers (ADMIN/MANAGER) can also edit a room setup from the worker floor plan:
`WorkerFloorPlan` shows the photos to all staff and an `EDIT SETUP` button for
managers, saving through `PUT /api/worker/floorplan/setups/[id]` (venue-checked,
presentation fields only; floor staff get 403). The worker session GET returns
`role` so the UI can hide the write affordance.

**Floor plan / room setup delete protection (#122, built 2026-12).** Deleting a
`FloorPlan` or `FloorPlanSetup` that anything still resolves through is refused
with **409 `{ error: 'IN USE', blockers: [{ kind, count, label, href }] }`** (the
same contract as the inventory delete protection). `lib/floorplan-usage.ts`
(pure) + `lib/floorplan-usage.server.ts` `findFloorPlanBlockers` /
`findFloorPlanSetupBlockers` count live ROOM (`Area.floorPlanId`), CALENDAR_FEED,
SAVED_LAYOUT (non-default live layouts), EVENT (`Event.setupId`), SERVICE
(`Service.tablePlanSetupId`), BOOKING (`Booking.seatingSetupId` or a
`BookingTable.setupItem` in the layout, excluding CANCELLED/NO_SHOW),
EVENT_TEMPLATE (`BeoTemplate.defaultSetupId`) and MANUAL CALENDAR_EVENT
(`floorPlanSlug`) references; soft-deleted parents never block. The plan's
**default layout is excluded from the SAVED_LAYOUT blocker** (every opened plan
owns one and it can never be deleted) but its references still block, and plan
DELETE soft-deletes the plan, elements, section boundaries, live setups and their
items/groups in one transaction. Plan DELETE now also enforces the venue check
and 404s a missing plan; setup DELETE is plan-scoped and gets the same venue
check. The shared `InUseBlockersModal` (OPEN links) is wired into
`FloorPlansClient` and `FloorPlanEditor`; the `rooms-plans` help article covers
it. No schema change. Follow-ups filed as #290–#292 (setup calendar-event refs,
booking-generated calendar events, restore `isActive`).

### Floor-plan delete blockers and restore (#290–#292, built 2026-12)

Follow-ups from #122. A layout's pinned live `FloorPlanSetup.calendarEventId`
now counts as a `CALENDAR_EVENT` deletion blocker (same kind/label/href; no UI
change), and plan-level `findFloorPlanBlockers` dedupes it against MANUAL
`floorPlanSlug` references in one `calendarEvent.findMany`, so an event
reachable both ways counts once. The setup-level blocker counts its pinned
event only while the event is live — a soft-deleted pin never blocks, because
nothing clears the pin on event delete and a dead pin must not make a layout
permanently undeletable. Additive `@@index([calendarEventId])`; `db push` only,
no backfill. The pin can only come from the layouts API or the dormant Woo
auto-seat path (no admin UI sends it), so a future pinning UI must clear the pin
when its event is deleted; blockers count distinct events, not layouts.

The slug-collision restore in `POST /api/admin/floorplan` is the precise
inverse of delete: `isActive: true`, the `getAccessibleVenueIds` venue gate, and
a transactional child revive keyed on the plan's shared delete stamp (elements,
section boundaries, layouts, items, table groups). Rows deleted individually
before the plan delete carry a different stamp and stay deleted. If the restored
plan was the venue default and another live default exists it returns
non-default; the incumbent is never demoted (the count runs inside the restore
transaction). The response adds `restored: true` + `restoredLayouts`, and
`FloorPlansClient` banners `RESTORED <NAME> — N SAVED LAYOUTS BACK` (or `— NO
SAVED LAYOUTS MATCHED; A DEFAULT WAS CREATED`) and clears it on venue change or
the next create. Older-format deletes match no cascade and fall back to a blank
default. A restored plan is immediately `isActive` (it reappears on the worker
floor plan); `Booking.seatingSetupId`/`BookingTable` rows re-resolve to the
revived layout without re-seating. The explicit SHOW DELETED list + restore
route remains deferred.

Booking `DELETE` now also soft-deletes the booking's linked live MANUAL calendar
event in the same transaction — only when no other live booking and no live
`WooOrder` references it (order→booking conversion shares the event, so hiding
it would take the kitchen's table numbers). The write is conditional (`source:
'MANUAL'`, `deletedAt: null`), shares the booking's delete stamp, and booking
restore revives the event in place (`deletedAt: { not: null }` only) — it is
never regenerated, so manual edits (title/time/room) survive. Follow-ups: a
pushed BEO `Event.calendarEventId` is not in the live-reference guard yet, and
historical ghost events from older booking deletes are not backfilled. No schema
change.

**Magnetic Edge Snapping + join on demand:** When a `SetupItem` is dragged close to another
same-furniture item, the canvas snaps the item flush against the target edge using a zoom-aware
screen-pixel range (`snapThresholdForView`: 22 px converted through the current view, clamped to
15-90 cm) and draws a clear drop/target highlight (gold when Shift will join). Snapping never
auto-joins and overlapping placements never join; joining is explicit only — hold **Shift** on
drop (`pickJoinTarget`/`shouldJoin`) or press **GROUP**. Joins use a client-side temp group id
(`new_group_*`) that `handleSave` materialises into a real `TableGroup` row once items have DB
ids. GROUP/UNGROUP are local undoable mutations; GROUP auto-arranges the selection into a neat
run/block and SAVE soft-deletes setup groups left with zero live members. Grouped tables move
and rotate as a unit.

**Section detection + live totals:** On drop/drag-end a table auto-tags to the section **zone**
(the coloured rectangles drawn in SECTIONS mode) its centre lands in — this replaced the
`SectionBoundary` path in the editor (the model/API remain but nothing in the editor creates
boundaries). `computeSetupSectionTotals(setupItems, zones, profiles)` in
`lib/floorplan-inventory.ts` then tallies tables + effective seats per zone (grouped tables
counted as a unit via `computeEffectiveChairs`); the canvas draws a live `N TBL · M PAX` badge
on each zone and the setup toolbar shows the grand total. `pointInPolygon` (ray-casting) still
backs the geometry.

**Inventory Calculation Engine:** `calculateSetupInventory(setupItems, profiles, inventory)` in
`lib/floorplan-inventory.ts` is a pure function that tallies BOM items across all placed tables,
compares against total venue inventory, and returns sorted shortages. For grouped tables, it
computes the union polygon via `polygon-clipping`, calculates exposed perimeter, and determines
max chairs from perimeter / `seatingDensity` (with `maxHeadChairs` capping). The
`SetupInventoryPanel` component renders shortages in the right panel on demand.

**Banquet Joinery:** `SetupItem`s can be grouped via `TableGroup`. Grouping is validated at the
API layer — all items must share the same furniture key (`setupItemFurnitureKey()`, see
"Furniture Unification"). Grouped tables get gold dashed
outlines on the canvas. `computeGroupChairs` uses `polygon-clipping` to union table polygons,
then `distributeChairsAlongPerimeter` places chair indicators evenly along the exposed perimeter
with outward-facing normals.

**Head-of-Table Constraint:** On rectangular tables, edges parallel to the short dimension are
identified as "head edges". Chair count on head edges is capped at `maxHeadChairs × headMultiplier`
(where `headMultiplier` = round(edgeLen / min(width, depth))). This prevents cramming chairs
on the narrow ends of banquet tables.

**API routes for the new models:**
| Route | Methods | Purpose |
|-------|---------|---------|
| `/api/admin/floorplan/[id]/setups` | GET, POST | List/create setups |
| `/api/admin/floorplan/[id]/setups/[setupId]` | GET, PUT, DELETE | Setup CRUD |
| `/api/admin/floorplan/[id]/setups/[setupId]/items` | PUT | Bulk save setup items |
| `/api/admin/floorplan/[id]/setups/[setupId]/groups` | GET, POST | List/create groups |
| `/api/admin/floorplan/[id]/setups/[setupId]/groups/[groupId]` | GET, PUT, DELETE | Group CRUD |
| `/api/admin/floorplan/[id]/section-boundaries` | GET, PUT | Section boundary CRUD |
| `/api/admin/floorplan-setups` | GET | Cross-plan setup list (default layouts etc.) |
| `/api/worker/floorplan/setups` | GET | Worker setup list (venue-checked, includes room metadata/photos) |
| `/api/worker/floorplan/setups/[id]` | GET, PUT | Worker setup detail; PUT is manager-only room-setup metadata/photos |

> **Removed:** `/api/admin/table-profiles*` and the `/admin/table-profiles` page
> are gone — furniture lives on `InventoryItem` (see "Furniture Unification").

**Worker View:** `WorkerFloorPlan` has been extended with a setup switcher dropdown (alongside
the existing view switcher). Workers can switch between the base plan and any setup. Setup
items render on the read-only canvas with auto-assigned numbers as labels. A setup banner
shows the active setup name. The active room setup also renders its label, pax/style, notes
and photos for every staff member; managers additionally get `EDIT SETUP` (see "Room setups").

**Interactive overhaul (2026-07):** the setup layer became the single interactive table layer
and the loop was closed end-to-end:
- **Direct-manipulation editing** — select a `SetupItem` to delete (Delete key / panel), rotate
  (on-canvas drag handle + preset buttons), and set chairs by **clicking table edges** (left =
  add, right = remove) up to capacity/head caps. (The per-edge `chairEdges` implementation is
  deprecated — chairs now live as `SetupItem.chairs` `ChairSlot[]` from `lib/furniture.ts`; the
  pure `adjustEdgeChairs` / `defaultEdgeChairs` / `maxChairsForEdge` logic in
  `lib/floorplan-chairs.ts` remains for legacy rows.)
- **Explicit join only** — Shift-on-drop or the GROUP button (see Magnetic Edge Snapping above);
  grouped tables move/rotate as a unit and GROUP/UNGROUP are undoable.
- **Merged-group rendering** — grouped tables draw one union outline (`unionTablePolygons`) with
  chairs redistributed evenly (`computeGroupChairs`) instead of N separate rectangles.
- **Live per-area totals** and **section auto-tagging via zones** (see Section detection above).
- **Two-layer UX** — while a setup is active the base plan dims + locks (`baseLayer.eventMode
  = 'none'`) and base-only tools (SECTIONS) hide; a "BASE PLAN LOCKED" note shows.
- **Fixes** — undo/redo now snapshots `{ elements, setupItems, zones }`; stale room-dimension
  closure in the Pixi init effect fixed; the dead Konva `FloorPlanElementVisual` renderer removed.

**WALLS drawing mode:** Toolbar WALLS toggle activates a click-to-place wall mode. Each click
places a wall anchor point; points connect as thick grey rectangles with a configurable
thickness (default 15cm). The wall direction is determined by the line between two consecutive
points — walls auto-orient horizontally or vertically. SAVE WALLS finalises the polyline.
Wall elements are stored as `RECTANGLE` shapes with the specified thickness
and render as solid grey blocks.

**Polygon section zones:** SECTIONS mode supports two drawing methods — rectangle drag (existing)
and freeform polygon. POLYGON toggle in the toolbar switches to click-to-place polygon
vertices; click the canvas to add points, then click SAVE in the right panel. Polygons use
`pointInPolygon` (ray-casting) for
element section detection, same as rectangular zones. The inspector shows vertex count + area.
Both rectangle and polygon zones render with section colour fill, watermarked name, and 8
resize handles (rectangles) or vertex edit handles (polygons).

**Door swing arcs + sliding arrows:** DOOR elements render with a 90° swing arc (dashed
quarter-circle) showing the door's open path, anchored to the hinge side. Sliding doors draw
parallel arrows along the wall direction indicating slide path. The swing direction is stored
in `style.swingDirection` (`LEFT` / `RIGHT`) and toggled from the inspector. Door width sets
the arc radius.

**20-colour palette:** Section zones use a fixed palette of 20 visually distinct colours
with 0.06 fill / 0.5 border opacity. Colours auto-assign when creating a new zone, cycling
through the palette. The `SectionZonesList` sidebar shows each zone's assigned colour swatch.
Zones are grouped by department in the sidebar; the group header colour matches the department
badge. Zone colours are stored per-zone and surfaced on the calendar event modal + worker
floor plan view for consistent visual mapping.

**Section overlap validation:** Overlap is validated **only on SAVE** in
`FloorPlanEditor.handleSave`: any overlap between two zones' bounding boxes aborts the save
with a `ZONES "<A>" AND "<B>" OVERLAP` toast. There is no draw-end/resize-end overlap check,
snap-back, or 5% threshold.

**Vitest Coverage:** the floor planner area has ~200 tests across its libs and
components. `lib/furniture.test.ts` has 66 tests covering the unified
outline/chair engine (see "Furniture Unification").
`lib/floorplan-inventory.test.ts` has 49 tests covering
`calculateSetupInventory`, geometry helpers, `computeGroupChairs`,
`computeEffectiveChairs`, `computeSetupSectionTotals`, `pointInPolygon`, and BOM
integration. `lib/floorplan-chairs.test.ts` (11) covers the deprecated per-edge
chair logic and `lib/auto-seat.test.ts` (7) covers the bin-packing planner.
`FurniturePalette.test.tsx` (13), `FurnitureShapeEditor.test.tsx` (13) and
`SetupInventoryPanel.test.tsx` (7) cover the furniture UI.

### Inventory + stocktake + Pantry Bible (Phase 2+, extended 2026-08/10)
Full inventory management system: `InventoryCategory` (**20** built-in: 6 FOOD,
6 BEVERAGE, 8 OTHER incl. FURNITURE/TABLES + per-venue custom) and
`InventoryItem` (venue-id-scoped, one row for stock + furniture + equipment).
`ElementInventoryItem` junction links items to floor plan elements with
quantity. `StocktakeRecord` + `StocktakeLineItem` for periodic stock counts.

**Admin pages:** `/admin/ops?tab=inventory` (the `/admin/inventory` stub
redirects) — `OpsClient` renders **INVENTORY · RECIPES · MENU ITEMS · PANTRY BIBLE · STOCKTAKE**
sub-tabs (`lib/hub-tabs.ts`). `InventoryClient` is a master-detail layout — left column
(vertical CATEGORIES nav + INVENTORY SUMMARY tree), right column (item list with
real AVAIL column + compact PROPERTIES form). Dynamic headers
(`FURNITURE STOCK`/`STANDARD STOCK`) and buttons (`+ ADD TABLE`/`+ ADD ITEM`)
based on the selected category. Items can be edited (PUT) and duplicated, and
**SHOW DELETED** reveals RESTORE (`POST .../restore`) + PURGE
(`DELETE ?permanent=1`).

**Stock-aware tracking:** `InventoryItem.totalQty` is the physical count of items
owned. `GET /api/admin/inventory` returns `placedCount` (from
`_count.elements`) so the UI computes `availableQty = totalQty - placedCount`.

**Delete protection (#117).** `DELETE /api/admin/inventory/[id]` refuses to
soft-delete or permanently purge an item that a live record still references. It
returns **409** `{ error: 'IN USE', blockers: [{ kind, count, label, href }] }`
instead of deleting; `label` is plain English ("Used in 2 recipes") and `href`
is the admin page that owns the link. No override exists — the user removes the
link and retries, or cancels. Blockers are counted by
`lib/inventory-usage.server.ts` `findInventoryBlockers()` for: floor plan
elements and setup placements (`ElementInventoryItem`, `SetupItem`), stocktakes
(`StocktakeLineItem`), recipes (`RecipeLineItem`), task item links
(`Task.linkedItemId`), product equipment links (`MenuItemInventoryItem`), POS
serves (`MenuItemServe`), product option drawdowns (`MenuItemOptionChoice`),
menu stock lines (`MenuMenuItem`), supplier codes and
aliases (`SupplierItemCode`, `SupplierItemAlias`), purchasing history
(`PurchaseOrderLine`, `SupplierInvoiceLine`, `SupplierPriceMovement`), deliveries
(`DeliveryItem`) and furniture BOM children (`FurnitureBomItem`). Soft-deleted
parents are ignored (a deleted stocktake/recipe/task is not "in use"); the
owner's own child rows (storage locations, maintenance logs, a furniture item's
own BOM) do not block. **A permanent purge (`?permanent=1`) calls the helper
with `{ includeDeletedParents: true }`**, which counts every physical row — a
soft-deleted supplier code/alias/price movement/delivery or stocktake line still
carries a required FK, so ignoring it would let `inventoryItem.delete()` throw
P2003. `DELETE /api/admin/furniture/[id]` uses the same helper (setup
placements are the furniture-specific case) and returns the same 409 shape. The
pure formatting/sorting helpers live in `lib/inventory-usage.ts`; the inventory
UI shows the blockers in a modal (`ITEM IS STILL IN USE`) with an `OPEN →` link
per row. Legacy `TableProfileItem`/`StepInventoryItem` rows are cascade-only and
not treated as live usage.

**Recipes vs Menu Items (built 2026-11).** They are separate authoring surfaces
under Inventory & Stocktake. **RECIPES** (`RecipesClient`) is the prep/BOM
editor only: ingredients, PANTRY BIBLE references, sub-recipes, yield,
instructions. **MENU ITEMS** (`MenuItemsClient`) is the sold product: optional
recipe attach (`recipeId` nullable), price, descriptions/image, allergens,
SWIFT POS code via PRODUCT INFO, ITEM LINKS (serves/drawdown) and EQUIPMENT.
`POST/PUT /api/admin/recipes` no longer create or update `MenuItem` rows;
`POST /api/admin/menu-items` accepts `recipeId: null`. Old
`/admin/recipes` and `/admin/menu-items` links redirect into the inventory tabs.

**Worker page:** `/w/stocktake` — scrollable count list, submit IN_PROGRESS or
COMPLETED. Dashboard stocktake card with pending count.

**Furniture in inventory:** furniture IS an inventory item — one record holding
stock, footprint, shape, chair rules, table numbers and BOM (see "Furniture
Unification"). Creating/editing opens `FurnitureForm` in a modal from the TABLES
category. `TableProfile`, `TableProfileForm` and `/admin/table-profiles` are gone.

**Photo paste-to-upload:** `imageUrls` (JSON array of URLs, not a single
`imageUrl`) — the equipment form renders a gallery with paste-to-upload support
(paste an image → uploads to `/api/admin/upload` → appends URL). Photos can be
reordered and deleted individually. `storageSectionId` is written as a mirror of
the **first** `ItemStorageLocation` row for legacy readers; the junction is the
read path.

**Equipment & tool tracking:** `InventoryItem` carries `storageLocations
ItemStorageLocation[]` (`sectionId`, `qty?`, `notes`, unique per item+section),
`serialNumber`, `purchaseDate`, `warrantyExpiry`, `serviceIntervalDays`,
`lastServicedAt`, `nextServiceAt` (auto-computed), `maintenanceNotes`, and
`supplierId`. `MaintenanceLog` rows (`note`, `staffId`, `createdAt`) show as a
chronological log. Equipment fields are shown per category by
`InventoryCategory.showDeepFields` / `showEquipmentFields` (FOOD/BEVERAGE show
deep fields; OTHER/TABLES show equipment tracking).

**Deep inventory:** FOOD/BEVERAGE items use `shelfLifeDays`, `canFreeze`,
`freezerShelfLifeDays` (no single expiry-date input any more — the legacy
`expiryDate` column survives and `runExpiryScan` still sweeps it, but auto-expiry
only works on legacy data). `storageType StorageType` (`AMBIENT | CHILLED |
FROZEN`) drives delivery temperature checks. Density fields
(`densityGramsPerMl`, `weightPerUnitGrams`) bridge VOLUME/MASS/COUNT so mixed
recipe lines can sum in grams. Fallback category has been removed — deleted
categories automatically unassign items.

**Units of measure — `lib/unit-convert.ts` (37 tests, pure).** `UnitOfMeasure`
rows carry `kind: UomKind` (`VOLUME`→mL / `MASS`→g / `COUNT`→ea),
`conversionRatio` and a nullable `venueId` (built-ins are global). All conversion
routes **through grams**; metric cup = 250 mL. `canonicalQty` gives the recipe
explosion a gram sum whenever an item has a density/unit-weight bridge, else the
legacy base unit. `GET /api/admin/uoms` auto-seeds 17 built-ins (incl. CUP/TBSP/
TSP/PINT/OUNCE/POUND); built-ins are read-only. Deep items also have
`countingUnitId`/`countingUnitQty`, `orderingUnitId`/`orderingUnitQty`, and
`parLevelUnitId`. `lib/reference-table.ts`/`recipe-line-kinds.server.ts` reject
incompatible UOM kinds at author time (a VOLUME serve on a COUNT item).

**Pantry Bible — `IngredientReference`.** The known-ingredient density library:
`name` (UPPERCASE) + `densityGramsPerMl?` / `weightPerUnitGrams?` + `notes`
("1 CUP ≈ 132G"). Global built-ins + venue rows, `@@unique([venueId, name])`,
built-ins undeletable. The `/admin/ops?tab=inventory&sub=pantry`
(`PantryBibleClient`) tab lists them; creation happens from an inventory item's
density box (SAVE AS KNOWN INGREDIENT or the FIND THE DENSITY LLM copy/paste
modal — `lib/llm-prompt.ts`, 8 tests; no backend LLM call). Recipe lines can pick
a Pantry Bible entry (`RecipeLineItem.ingredientReferenceId`) — **Pantry entries
are knowledge, not stock**: `explodeRecipe` skips them, they never hit stocktake
or deduction. `/api/admin/ingredient-references` GET/POST/DELETE (no PUT).

**Allergen management:** 24 allergens (Almond, Barley, Brazil Nut, Cashew, Crustacean,
Egg, Fish, Gluten, Hazelnut, Lupin, Macadamia, Milk, Mollusc, Oats, Peanut, Pecan, Pine nut,
Pistachio, Rye, Sesame, Soy, Sulphites, Walnut, Wheat) managed via `AllergenPicker`
component with grouped buttons (DAIRY, NUTS, GRAINS, etc.). Allergens are stored as
comma-separated `dietaryInfo` on `MenuItem` and edited in the **MENU ITEMS** editor
(Recipes are prep-only and do not carry allergens). Recipe-derived allergens are
computed from the linked recipe's line items where shown; `AllergenPicker` accepts
an `inherited` list so derived allergens render as locked.

**Alternative suppliers:** `InventoryItem.alternativeSupplierIds Json` holds an
ordered array of backup supplier UUIDs. `SupplierItemCode` links each supplier to
an item with `supplierSku` — **model + backup/restore only; no API/UI uses the
SKU yet** (orphaned). The inventory form shows linked suppliers and supports
reordering.

**Food Health & Safety (compliance hub, built 2026-08).** `/admin/compliance`
(`ComplianceClient`) has four tabs (`COMPLIANCE_TABS`) — **TASKS · DELIVERIES ·
ALERTS · LOGGERS** (LOGGERS is a sensor-fleet placeholder; `/api/sensors/*` does
not exist yet). This is NZ GFMP/Chomp-style food safety, **not HR compliance**.

- **READING tasks** — `Task.completionType: READING` + `hsCategory`
  (`FOOD|EQUIPMENT|TEAM|FACILITY`), `readingUnit`, `readingMin/Max`,
  `criticalMin/Max` + `linkedItemId`. The worker `/w/tasks` list renders a big
  numeric input with live PASS/FAIL; the completion stores denormalised `value` +
  `valueStatus ReadingVerdict` (so later threshold edits don't rewrite history).
  A FAIL raises an `HsAlert`; CRITICAL also posts an URGENT pinned Notice.
- **Deliveries** — `Delivery` (supplier snapshot, `deliveredAt`, `receivedById`,
  `vehicleTemp`, `vehicleVerdict`, invoice ref) + `DeliveryItem` (item snapshot,
  qty/unit/temp, `verdict`, `disposition ACCEPTED|REJECTED`). Verdicts are
  computed **server-side** on write (`lib/food-safety.ts`, 37 tests), FAIL lines
  raise `DELIVERY_TEMP` alerts. Worker flow at `/w/deliveries` (direct URL only —
  no dashboard/hamburger tile yet). Routes: `/api/admin/deliveries(+/[id])`,
  `/api/worker/deliveries`.
- **Alerts** — `HsAlert` (`severity WARNING|CRITICAL`, `kind OUT_OF_RANGE |
  DELIVERY_TEMP | MAINTENANCE_DUE* | SENSOR_OFFLINE*`, status OPEN/RESOLVED,
  optional `taskId`/`deliveryItemId`). `/api/admin/hs-alerts(+/[id])` lists,
  raises manually, resolves with a note, soft-deletes. `/api/admin/compliance/summary`
  powers the TASKS tab health widget.

**EOD reconciliation:** `POST /api/admin/inventory/reconcile` tallies exploded
ingredients from completed orders (`grams-aware` labels) against stock. Deferred
inventory deduction is still not built.

**Stock hierarchy:** `GET /api/admin/stock/hierarchy` returns a Section → Table →
Inventory Items tree in one query. `GET /api/admin/structure` extends with
`floorPlan { tables, chairs, equip }` per section.

### Delivery photo capture (#316, built 2026-12)

A delivery can be photo-logged at the door and completed later at a desk.
Additive `DeliveryCapture` (`venueId`, `staffId`, `capturedAt`, `supplierId?`,
`supplierName?`, `note?`, `photoUrls String[]`, status
`PENDING | COMPLETED | DISMISSED`, `deliveryId?`, `reviewedById/At`,
`reviewNote?`, soft delete; indexes
`(venueId,status)`, `(staffId,capturedAt)`, `(deliveryId)`) plus additive
`Delivery.photoUrls String[]`. Worker `/w/deliveries` gains **📷 QUICK LOG**
(`accept="image/*" capture="environment"`, up to 6 compressed photos, optional
supplier/note) which creates a PENDING capture only — no `Delivery`, no
temperature, no verdict and no `HsAlert`.

Photos are stored privately under
`UPLOAD_PATH/delivery-captures/<venueId>/<venue-local day>/` and served ONLY by
session-gated routes (`/api/worker/delivery-captures/[id]/photos/[index]`,
`/api/admin/delivery-captures/[id]/photos/[index]`,
`/api/admin/deliveries/[id]/photos/[index]`) with
`Cache-Control: private, no-store`; API payloads carry `photoCount`, never
storage paths, and `/api/upload` is never used. Compliance → DELIVERIES shows a
separate **PENDING CAPTURES** strip: **COMPLETE** opens the normal delivery form
prefilled with the photos/supplier/date/note (an explicit `null` clears a
prefill) and `POST /api/admin/deliveries` with `fromCaptureId` copies the photos
onto `Delivery.photoUrls` and then conditionally claims the capture COMPLETED (a
lost race is a 409 with the delivery rolled back) — verdicts/alerts are only
written after that claim. **DISMISS** archives it with a mandatory reason (409 on
a double review). Guards: worker session + venue; admin
`compliance.deliveries.view` / `.create` (complete) / `.edit` (dismiss), MANAGER
venue-locked. **Incidental fix:** `DeliveriesClient` now sends `venueId` on POST
(the API always required it for non-MANAGER roles, so ADMIN creation previously
400'd). Deploy: additive `prisma db push` only, no backfill.

Follow-ups: COMPLETE scoping can mismatch (the deliveries POST uses
`session.user.venueId` for MANAGER but `body.venueId` for ADMIN, while the
GET/photo routes use the active-venue cookie — align on `resolveScopedVenueId`);
create + items + claim are not one transaction (the claim rollback is a
compensating soft delete); no server-side "at least one line" check (UI-only);
`lib/file-usage.ts` does not track `delivery-captures/**` evidence, so the admin
FILES delete is not blocked; HEIC is accepted and passes through uncompressed;
small test gaps (admin `deliveries/[id]` GET/PUT shaping, the photos 404 path and
capture-photo removal).

### Food safety records, supplier certificates, proven methods, reports + MPI lookup (#398, built 2026-12)

Additive schema (`prisma db push` only, no backfill): `FoodSafetyRecord` + `FoodSafetyRecordType` (33 SSS blanks incl. `ALLERGEN_CHECK`, `BILTONG_WEIGHT_LOSS_SETUP`, `BILTONG_BATCH`; `recordDate`/`recordTime`, `title`, `summary`, computed `result`, `isProof`, `notes`, `data Json?`, `recordedById/ByName`, optional links `methodId/supplierId/deliveryId/staffId/menuItemId/inventoryItemId`, `temperatureC`; indexes `(venueId, recordDate)`, `(venueId, type)`, `(methodId)`), `FoodSafetyMethod` + `FoodSafetyMethodType` (13 types, dish snapshot `menuItemName`), `SupplierCertificate` + `SupplierCertificateKind` (`sourceUrl String?`, private `filePath`/`fileName`), and `HsAlertKind.RECORD_FAIL` + nullable `HsAlert.recordId`. No seed changes.

Pure brains: `lib/food-safety-records.ts` (field catalogue, 9 categories, normalisation, all critical-limit evaluators — fridge/freezer, cook 65/70/75, reheat, cool incl. sushi 15°C and time checks, rice pH, aw, acid pH, duck, transport, delivery note, calibration, sous-vide holding table, pest, checklists — summary, `needsAttention`; verdict stored on save), `lib/food-safety-methods.ts` (3 consecutive PASS proof runs → PROVEN, FAIL resets to 0/3, weekly batch check due after 7 days, failed batch check flags attention), `lib/supplier-certificates.ts` (expiry status/summary, PDF/JPG/PNG/WEBP 25 MB validation), `lib/food-safety-report.ts` + `food-safety-report.server.ts` (scopes `full|category|type|methods|suppliers`, default 90 venue-local days, max 366, per-section truncation, supplier section omitted without `ops.inventory.view`), `lib/food-safety-report-pdf.ts` (A4 multi-page jsPDF, venue/period/generated header, FAIL tint, page footer), `lib/mpi-register.ts` / `.server.ts` (Visualforce GET form + POST with keyword + `AJAXREQUEST=_viewRoot`, importer + FCP/NP row parsing, same-origin action check, 5-min cache, per-register failure isolation), `lib/mpi-recalls.ts` / `.server.ts` (recall anchor/heading parse + conservative token matching, 10-min cache), and `lib/import/food-safety.ts` (JSON/fenced/Markdown-table prompt+parser+match+ref resolver; duplicates and unknown refs skip; import only CREATE/SKIP).

Routes: `/api/admin/food-safety/records` (+`[id]`), `/api/admin/food-safety/methods` (+`[id]`), `/api/admin/food-safety/report/pdf`, `/api/admin/food-safety/mpi-lookup`, `/api/admin/food-safety/recalls/check`, `/api/admin/supplier-certificates` (+`[id]`, `/attachment`, `/file`), `/api/admin/import/food-safety`. New permissions `compliance.records.view|create|edit|delete` (OWNER all, KITCHEN view/create/edit, H&S all four, FOH/BAR view). Supplier cert routes use `ops.inventory.view|edit`. Writes are MANAGER venue-locked; import POST uses `requireScopedVenueId`. FAIL record saves raise a best-effort WARNING `HsAlert(kind: RECORD_FAIL)`; import never raises alerts/notices. Supplier certificate files are private under `UPLOAD_PATH/supplier-certificates/<venueId>/<id>/`, served only by the session-gated file route (`?inline=1`, `Cache-Control: private, no-store`, content type from extension); replacing removes the old file, deleting keeps the file.

UI: `COMPLIANCE_TABS` is now `tasks · deliveries · records · methods · certificates · alerts · loggers`. `FoodSafetyRecordsClient` (+ schema-driven `FoodSafetyRecordFormModal`, `RecallWatchPanel`) — filters category/type/date/result + `?methodId=`, live verdict, `+ ADD RECORD`, `⬆ IMPORT` via shared `ImportModal`, `⬇ FULL REPORT` + per-category PDFs (`download` anchors, no raw PDF navigation), RESOURCES links. `DeliveriesClient` adds `MANUAL NOTE` (locked `DELIVERY_NOTE` record). `ProvenMethodsClient` — attach dish, n/3 + PROVEN/DUE WEEKLY badge, `+ BATCH CHECK` pre-linked, HISTORY, PDF. `SupplierCertificatesPanel` / `SupplierCertificatesClient` — expiry status, filters, CRUD/upload/private view, supplier register summary, MPI lookup modal multi-select adding `FOOD_REGISTRATION` certs, PDF; embedded per supplier in `SuppliersClient`. Menu Items API attaches venue-scoped `foodSafetyMethods` (own + shared dish ids) and `MenuItemsClient` shows the compact badge/list. Docs updated: `README.md`, `NAVIGATION.md`, help `compliance` + new `food-safety-records` article.

Deploy: additive `prisma db push` only. Follow-ups: `lib/file-usage.ts` does not track `supplier-certificates/**`; no worker records screen; no CSV/JSON export; no CRITICAL notice for record FAILs; import does not resolve recipes/recipe links; recalls parsing is heuristic and MPI lookup was not live-smoke-tested.

### Stock ledger — preview only (#116 P0, built 2026-12)

The ledger that will deduct stock from sales/orders. **P0 ships the models and a
read-only preview — nothing posts stock.** Additive `StockPosting` (`venueId`,
`source ORDER|SWIFTPOS_SALES|STOCKTAKE|RECEIPT|WASTE|MANUAL|REVERSAL`, optional
`sourceId`, unique `idempotencyKey`, `status POSTED|REVERSED`, `postedById/At`,
`reversesId` unique, soft delete), `StockMovement` (`postingId`,
`inventoryItemId`, **signed Float** `qty`, `unit` snapshot, `balanceAfter`,
timestamps) and `StockBalance` (`inventoryItemId @unique`, `qty`, `unit`,
`lastPostingId`). `InventoryItem.totalQty` stays the furniture / physical-count
field and is **never** decremented by a posting.

`lib/stock-ledger.ts` (pure) owns the canonical unit (grams through the density /
unit-weight bridge, else base units — the same rule as `explodeRecipe` /
`canonicalQty`), `openingBalanceQty` (converts `totalQty` into that unit,
`known: false` when it cannot be converted), the movement sign per source,
aggregation, idempotency keys `stock:<venue>:<SOURCE>:<ref>` and the preview
shape. `lib/stock-posting.ts` (pure) holds the warning rules and preview builder:
furniture never deducted, shared products skipped (owner-venue stock),
recipe-less products fall back only to an unambiguous single serve, negative
stock warned not clamped, unknown opening balance reported.

`GET /api/admin/stock-posting/preview?source=ORDER|SWIFTPOS_SALES|STOCKTAKE`
(guard `ops.inventory.view`, venue-scoped, `no-store`) is the only route. Order
content is exploded **live** (`explodeRecipe` plus
`loadChoiceDrawdowns`/`mergeDrawdown`) — **never** from
`WooOrderItem.explodedIngredients` — and the balance comes from `StockBalance`
when a row exists, else the converted `totalQty`. A stocktake delta converts the
Int count through `openingBalanceQty` before comparing and skips the line when
the opening balance is unknown; a partial/truncated SwiftPOS report raises
`INCOMPLETE_SALES`. UI: Inventory → **STOCK PREVIEW**
(`StockPostingPreviewDrawer`) — preview only, no POST/apply action.

**P0 boundaries (deliberate):** no writer, posting or reversal route and **no
writes at all** (`totalQty` untouched); `/api/admin/inventory/reconcile` still
tallies the stored `explodedIngredients` blob; `lib/inventory-usage.server.ts`
does not count `StockMovement` rows; no `ops.inventory.movements`/`.adjust` keys;
stocktake counts are still Int; negative stock is warned, never clamped. Deploy:
additive `prisma db push` only, no backfill.

P1+ stays gated on the decision list: the trigger point (FINALISED / COMPLETED /
PAID), the double-count rule (ORDER xor SWIFTPOS_SALES per venue), the
negative-stock policy, refunds/voids, who may reverse, the opening-balance seed,
the recipe-less fallback, and whether unresolved lines post what resolves or
block the whole order.

### Purchasing (purchase orders, supplier invoices, 3-way match, price movements)

Phase 1 of #105. **New, additive models:** `PurchaseOrder` (+ `PurchaseOrderLine`
with `receivedQty`), `SupplierInvoice` (+ `SupplierInvoiceLine` with
`matchStatus UNMATCHED | MATCHED | VARIANCE` and optional PO/receipt links),
`SupplierItemAlias` (normalised line text → item — the learned recognition
memory), `SupplierInvoiceTemplate` (versioned `config Json`,
`status DRAFT | ACTIVE`, `sampleFingerprint`) and `SupplierPriceMovement`
(old/new/delta/percent, `acknowledgedAt`). `Delivery` / `DeliveryItem` gained
optional `purchaseOrderId` / `purchaseOrderLineId` / `invoiceId`, so a goods
receipt is the existing H&S record, linked. `SupplierItemCode` is now live
(SKU → inventory item + purchase price). Tables are additive (`db push`).

**Pure libs** (Prisma-free, Vitest): `lib/purchasing.ts` (PO totals incl. 15%
GST, status transitions, partial-receipt maths), `lib/invoice-import.ts`
(deterministic anchor/column/date parser + template validation + LEARN prompt),
`lib/invoice-match.ts` (SKU → alias → fuzzy → NEW, plus qty/price variance),
`lib/supplier-template.ts` (config normalise/version/fingerprint),
`lib/price-movements.ts` (delta/percent/severity) and `lib/purchasing-api.ts`
(venue resolution, money helpers). `lib/pdf-text.server.ts` extracts PDF text
server-side (`pdfjs-dist`); scanned PDFs are out of scope.

**Flow.** Create PO → SEND (DRAFT only) → RECEIVE (full or partial). A receipt
creates the `Delivery` / `DeliveryItem` rows, applies each received price to
`InventoryItem.costPrice` / `SupplierItemCode.purchasePrice`, and writes a
`SupplierPriceMovement` for every change (an alert is raised on any change —
default is any change). Invoices never change prices; they only flag variance.

**Invoice import is fully offline.** Pick a supplier + an ACTIVE template, feed
a digital PDF (text extracted server-side) or pasted text → **preview** (header,
lines, per-line item match, issues) → **commit**. Matching runs
`SupplierItemCode.supplierSku` → `SupplierItemAlias` →
`lib/import/similarity` fuzzy → NEW. An unmatched line is never dropped: it
stays in the payload with `inventoryItemId: null` and commits as `UNMATCHED`.
Commit upserts confirmed `SupplierItemCode` / `SupplierItemAlias` rows (so repeat
imports need no manual matching), links PO lines, and sets the invoice status
MATCHED / VARIANCE / PENDING_MATCH. A duplicate supplier invoice number is 409.

**Template learning is copy-paste, never at import time.** `LEARN TEMPLATE`
posts a sample to `/supplier-templates/learn-prompt`, which returns a markdown
prompt to paste into an external LLM; the JSON it returns is validated and saved
as a new version. Import time never calls an LLM and needs no network.

**UI.** Ops → Inventory → **PURCHASING** (`PurchaseOrdersClient`) and
**INVOICES** (`SupplierInvoicesClient`); both tabs render `PriceMovementsPanel`.
Ops → Inventory & Stocktake → **SUPPLIERS** gains `SupplierPurchasingPanel` (SKUs, aliases,
templates) under the selected supplier.

**Routes** (guards `ops.purchasing.view | create | edit | delete | approve`;
MANAGER venue-locked, ADMIN across accessible venues):
`/api/admin/purchase-orders` (+ `/[id]`, `/[id]/send`, `/[id]/receive`),
`/api/admin/supplier-invoices` (+ `/[id]`, `/import`, `/import/commit`),
`/api/admin/supplier-templates` (+ `/[id]`, `/[id]/test`, `/learn-prompt`),
`/api/admin/supplier-item-codes` (+ `/[id]`),
`/api/admin/supplier-aliases` (+ `/[id]`) and
`/api/admin/price-movements` (+ `/[id]`).

**Tests:** `lib/purchasing.test.ts`, `invoice-import.test.ts`,
`invoice-match.test.ts`, `supplier-template.test.ts`, `price-movements.test.ts`,
`pdf-text.test.ts`, route tests (`purchase-orders/[id]/receive`,
`supplier-invoices/import/commit`) and component tests
`InvoiceImportModal.test.tsx` / `PurchaseOrdersClient.test.tsx`.

**Deferred:** OCR / scanned PDFs, accounting ledger / payment runs, spend
reports and price-history reporting (Phase 2), and automatic stock deduction
(not built anywhere).

### Supplier-document automation — Phases A, B, D1 + E1 (built 2026-12)

The foundation for the plan/approve/apply supplier-document automation in #231.
**Phases A, B, D1 and E1 are shipped** — the durable change-set/audit model and
UI shell (A), the Vaultwarden secret broker (B), per-change approval (D1) and a
verified apply for invoice creates (E1). **No browser, adapter or rules engine
yet** (Phases C/F and E2 remain gated).

**Models (additive).** `AutomationJob` (venue, name, description, status
`DRAFT|ACTIVE|PAUSED`, `scope` restricted to `{ from?, to? }`, soft delete),
`AutomationJobRun`,
`AutomationChangeSet` (status, summary, soft delete),
`AutomationChange` (target kind `SUPPLIER_INVOICE | DELIVERY | INVENTORY_PRICE |
INVENTORY_STOCK | PURCHASE_ORDER`, action `CREATE | UPDATE | ADJUST`, before/after
JSON, exception/status, nullable `parentChangeId` for later children),
`AutomationAuditEvent` (append-only, **no `deletedAt`** by design) and
`AutomationRecordClaim` (unique `[venueId, lockKey]`, soft delete/reclaimable;
keys like `invoice:<supplierId>:<number>`, `invoice:<id>`, `delivery:<id>`,
`inventory:<id>`). Pure brains: `lib/automation/change-set.ts` (diff, transitions,
parent/child grouping incl. depth>1, partial-approval plan), `audit.ts`
(redaction, newest-first) and `lock.ts` (claim planning).

**Permissions + UI.** `ops.automation.view | create | run | approve` (OWNER
inherits; `approve` gates the approval route and `run` + `ops.purchasing.edit`
gate apply). Ops → Inventory gains an **AUTOMATION** sub-tab: jobs → runs →
change sets (parent/child rows, before/after, exceptions) → audit drawer;
read-only except job create/edit, approval and apply. The manual invoice
import preview can be stored with **SAVE AS CHANGE SET** (`from-import`,
`ops.automation.create`): it writes only the change set + one `SUPPLIER_INVOICE`
CREATE change (plus a `POSSIBLE_DUPLICATE` exception when the same supplier+number
already exists) and **never creates or modifies an invoice, item code, alias,
stock or delivery**. The manual COMMIT path is unchanged.

**Secret broker (Phase B).** `lib/automation/secret-broker.ts` is the pure
`SecretBroker` contract (`vaultwarden://item/<id|name>` refs, typed errors,
redaction); `vaultwarden.server.ts` drives the pinned `bw` CLI
(`login --apikey` → `unlock --passwordenv` → `get item` → `lock` in `finally`,
fresh appdata dir, in-memory session only, 20 s timeout, serialised, fail closed).
`AUTOMATION_SECRET_BROKER=none|vaultwarden` (default none) plus
`VAULTWARDEN_URL`/`BW_CLIENTID`/`BW_CLIENTSECRET`/`BW_PASSWORD`; an optional
`docker-compose.vaultwarden.yml` stack (pinned, signups off, hashed admin token,
internal network, no published port) is documented with TLS/backups/warnings.
`POST /api/admin/automation/secret-broker/test` and `GET .../status` are
ADMIN-only, metadata-only and `no-store`; `lastError` is per-process. Name lookups
cover the personal vault only (organisation items need the item id). The image
installs the pinned `bw` CLI; the dev image does not. **Deploy:** additive
`db push`; the Alpine CLI install is proven by the image build (`bw --version`
fails loudly), not by `check.ps1`.

### Approval and verified apply (#231 D1+E1, built 2026-12)

**D1 — approve/reject.** `POST /api/admin/automation/change-sets/[id]/approve`
(`ops.automation.approve`, MANAGER venue-locked) drives the existing pure
`planChangeApproval` / `deriveApprovalStatus` through
`lib/automation/approval.server.ts`: it accepts only `PENDING_APPROVAL` (409
otherwise), 422s an exception row, a child without its approved parent, an
overlap or an empty batch, 404s cross-venue, writes APPROVED/REJECTED per change
with the actor + timestamp, the set status, and one audit event per decision plus
a set-level event. `AutomationClient` adds include toggles (exceptions and
unsettled parents disabled, the safe batch preselected), a decision note, APPROVE
SELECTED / REJECT SET confirmation, inline errors and a read-only settled state.

**E1 — verified apply.** The manual invoice commit is extracted into
**`apps/web/lib/automation/supplier-invoice-commit.server.ts`** (inside
`lib/automation`, not at `lib/` root); the manual import/commit route is a thin
caller and its existing tests — including zero inventory writes — stay green.
`lib/automation/verify.ts` (pure) re-reads the target and compares the approved
`afterJson`; invoice lines are an **unordered multiset** (canonical per-line key
plus multiset counts, 2dp money, per-field diagnostics) because every line shares
the transaction `createdAt` and Postgres order is not stable.
`lib/automation/apply.server.ts` applies only `APPROVED`/`PARTIALLY_APPROVED`
sets and APPROVED `SUPPLIER_INVOICE` CREATE roots: claim via `planClaim`, one
transaction per invoice group, re-read + verify, `APPLIED`/`FAILED`, continue the
other groups, adopt a matching existing invoice idempotently (external key +
unique invoice number; P2002 handled), and never retry a verification mismatch.
`POST /api/admin/automation/change-sets/[id]/apply` requires **both**
`ops.automation.run` and `ops.purchasing.edit`. `AutomationClient` adds the apply
confirmation and APPLIED/FAILED badges. No schema change, no env var.

Follow-ups: approved non-root/child changes are silently unapplied (E1 applies
approved invoice roots only); a partial approval strands the remaining `PENDING`
rows because D1 then only accepts `PENDING_APPROVAL`; a thrown write is terminal
(`FAILED`, no retry path); rejections carry no per-row actor/timestamp
(`AutomationChange` has `approvedAt/ById` only — attribution lives in
`AutomationAuditEvent`); claims keep the Phase A 120-minute TTL with no stale
sweep, so a crash mid-apply blocks re-apply until expiry; structured apply
failures (`errorCode`/`mismatches`) are not surfaced in the UI; grant-venue vs
write-venue remains the pre-existing pattern (`guardAccess` active-venue cookie
vs `resolvePurchasingVenue`); and a line comparison is vacuous when the approved
lines share no recognised field (every key `[]`, compared only by count).

### SwiftPOS integration (sales + staff sync + menu links + dockets, 2026-10)
`Venue.swiftPosBaseUrl` + `MenuItem.swiftPosId` (SwiftPOS `Inventory_Code`).
For a local Docker stack, point the venue at the host-published SwiftDOSnet
port via `http://host.docker.internal:<port>` — `localhost` inside the app
container is the container itself, not the host. Live smoke-tested 2026-10-29
against the local TESTURANT venue (staff sync, menu links, kitchen dockets,
PIN-on-link).
`lib/swiftpos.ts` (5 tests) parses a SwiftDOSnet sales report and matches rows to
products by `swiftPosId`; `lib/swiftpos.server.ts` fetches
`/api/analytics/sales?groupBy=product`, `/api/lookups` (locations/terminals/
clerks/medias/print groups), `/api/products` (paged product master) and
`/api/table-tracking/kitchen-dockets`. `lib/swiftpos-consumption.server.ts`
turns sales into drawdown — MADE serves go through `explodeRecipe`,
pour/bottle via `canonicalQty` — and reports variance vs on-hand for BASE items.
**Read-only report; nothing mutates stock** (auto-deduct not built). Admin UI at
Settings → SWIFT POS (`SwiftPosSalesClient`, **SALES / COVERS / STAFF SYNC /
MENU LINKS / MEMBERS** sub-tabs); route `GET /api/admin/swiftpos/sales[?drawdown=1]`
(guard `ops.inventory.view`).

**Staff sync** (`2026-10-22`) pulls SwiftPOS clerks from SwiftDOSnet
`GET /api/lookups` and links them to venue staff via `Staff.swiftPosId`.
`lib/swiftpos-staff.ts` (23 tests, pure) parses the clerk list, splits
`"Jane Doe"` / `"Doe, Jane"` names, suggests a match only when exactly one
unlinked staff member has the same name tokens, and exposes the route's
decision helpers (`clerkCodeConflict`, `resolveCreatedName`, `resolveClerkPin`,
`findPinClash` — the last takes the bcrypt comparator so the lib stays
client-safe). Settings → SWIFT POS → STAFF SYNC (`SwiftPosStaffSync`) shows
LINKED / SUGGESTED / NEW rows and offers LINK, UNLINK and CREATE. CREATE makes a
`STAFF` profile with the clerk number as the 1–4 digit worker PIN (bcrypt-hashed;
the clerk number, or an override) and blocks a PIN already in use at the venue.
LINK also sets the PIN from the clerk id (or the typed override) when the staff
member has **no** PIN; an existing PIN is never overwritten — the response says
`PIN ALREADY SET FROM CLERK ID` or `EXISTING PIN KEPT`, and a PIN clash links
without changing it.
Routes: `GET /api/admin/swiftpos/staff?venueId=` (guard `team.staff.view`),
`POST /api/admin/swiftpos/staff` (LINK/UNLINK `team.staff.edit`,
CREATE `team.staff.create`). SwiftDOSnet has no auth; it is reached server-side
from HOSPO OPS, never the browser. Staff records still carry `Staff.swiftPosId`
for future roster/task sync (not built).

**Menu-item linking** (`2026-10-27`) maps each SwiftPOS product to the local
product that carries its code. `lib/swiftpos-products.ts` (pure) parses the
paged `GET /api/products` envelope (`{ rows, hasMore, total }`, camel/Pascal,
short-flags), and `buildProductLinks` classifies rows as linked/unlinked while
surfacing **orphans** (local codes missing from the POS master) and
**duplicates** (one code on multiple local products — `MenuItem.swiftPosId` has
no unique index and `matchSalesToItems` would silently pick one). The server
helper `fetchProducts(baseUrl)` loops pages of 100 up to a 2,000-row cap and
returns `truncated`. Settings → SWIFT POS → MENU LINKS (`SwiftPosMenuLinks`)
groups products by SwiftPOS category with search, a category filter, counts,
LINK/UNLINK and expand/collapse; a product's SWIFT POS CODE is also editable
from PRODUCT INFO on a menu line (`MenuItemDetailsModal`). Routes:
`GET /api/admin/swiftpos/menu-links?venueId=` (guard `ops.menus.view`; 400 when
not connected, 502 on fetch failure) and `PUT` (guard `ops.menus.edit`; writes
`MenuItem.swiftPosId` only — **never** pushes to Woo, and 409s when another
local product already holds the code).

**Kitchen dockets** (`2026-10-27`) is the live pass view. `lib/swiftpos-dockets.ts`
(pure) parses the bare `GET /api/table-tracking/kitchen-dockets` array
(`transactionId/tableNumber/booking/covers/clerk/terminal/opened/lines`; line
`quantity/seat/printGroup/instruction/...`) and `docketWindow(nowMs, tz,
minutes)` builds **unzoned venue-local** `YYYY-MM-DD HH:mm` strings (the feed's
timestamps are unzoned wall-clock, so they are never `new Date()`-parsed).
`KitchenDocketsClient` lives at `/admin/ops?tab=orders&sub=dockets` (`DOCKETS`
tab in `OPS_SUB_TABS.orders`, no sidebar entry), polls every
`swiftPosDocketRefreshSeconds` (default 5 s via `useLiveRefresh`, server-cached
~4 s) while visible, pauses when the tab is hidden, and offers 30 / 60 / 120
min / ALL LINES windows. Route: `GET /api/admin/swiftpos/dockets?venueId=&minutes=`
(guard `orders.orders.view`; default 60; additive `freshness`/`refreshSeconds`/
`fetchedAt`/`cached`; 400 when not connected, 502 with the SwiftDOSnet problem
`detail`/`title`). Freshness badges, the configurable refresh setting and the
shared route cache are in the 2026-12-15/16 batch section.

**Contract, identity + URL hardening (Phase 1 of #221, built 2026-11).** HHH
only ever connects HTTP to SwiftDOSnet — **never** to the real SQL Server. The
venue URL accepts `http`/`https` only and rejects `sqlserver:` / `mssql:` /
`tcp:` / `file:`, userinfo and ports 1433/1434 (`PUT /api/admin/venues/[id]`
returns 422). `/api/version` reports identity (`{ service: "SwiftDOSNet",
apiVersion: "1", authMode: "none" | "token" }`); the service name is matched
case-insensitively, the result is cached for 5 minutes, and the guard sits on
sales, staff, menu-links and dockets. `MISSING` is amber and data proceeds (the
AUTH NONE stage); `MISMATCH` or an unsupported `authMode` is a 409 that fails
closed, and `authMode: token` while HHH is AUTH NONE short-circuits with `AUTH
REQUIRED — TOKEN NOT CONFIGURED`. `GET/POST /api/admin/swiftpos/health` checks
identity + `/api/lookups` only (`/api/diagnostics` is **never** part of the
contract); `Venue.swiftPosLastCheckAt` / `swiftPosLastCheckOk` /
`swiftPosLastCheck Json?` cache the snapshot (additive, no backfill), it is
cleared when the normalised URL changes, and the POST force-refreshes the
identity cache. The sales route uses `resolveScopedVenueId`, validates
`YYYY-MM-DD` and from/to, and reports duplicate `swiftPosId` codes as
`duplicates`/`ambiguous` — it never silently picks a product, and drawdown
reports the ambiguity. Setup is documented in `SOP-SWIFTPOS.md` (README/MENUS
updated). PR 5 (the Bearer auth client) is merged (#289, 2026-12-09). The joint
Stage 2 live smoke test passed 2026-12-09 over **Tailscale**; #308, #314 and
#221 are closed, and PR 4's WireGuard/SSH design is superseded by the
`SOP-SWIFTPOS.md` §8 Tailscale onboarding + API-only filter runbook. Cloudflare
stays prohibited. Vendor USB kit/wizard work is tracked at
Smartcile/SwiftDOSnet#42 / #61 / #62. See "SwiftPOS transport + onboarding" in
the 2026-12-15/16 batch section.

**Bearer auth client (PR 5 of #221, built 2026-12).** SwiftDOSnet v1 token mode
is now consumed end-to-end. Additive schema: `enum SwiftPosAuthMode { NONE TOKEN }`,
`Venue.swiftPosAuthMode @default(NONE)` and `Venue.swiftPosAuthToken String?`,
stored AES-256-GCM-encrypted via `lib/secret-encryption.server.ts` (an
undecryptable/rotated-key token reads as "not configured"). One
`SwiftPosConnection { baseUrl, authMode, authToken }` injects
`Authorization: Bearer` on every call (version/health/status, lookups, products,
sales, dockets); the token never appears in URLs, logs, errors or API responses.
`/api/version` stays unauthenticated; the identity handshake reconciles the
vendor's `authMode` with HHH's saved token (token + token = OK, token + no token
= AUTH_REQUIRED, none = OK) and the 5-minute cache is fingerprinted by mode + a
SHA-256 token prefix so a save misses it. 401 `AUTH_REQUIRED`/`AUTH_INVALID` and
403 `SCOPE_DENIED` surface as **`AUTH FAILED — CHECK THE SWIFTPOS TOKEN`** on
health/sales/staff/menu-links/dockets; dockets pause their poll until a
successful refresh. Settings → SWIFT POS adds AUTH MODE + a write-only token
field (`****1234` hint; blank keeps; CLEAR TOKEN also sets NONE); rotation is
documented in `SOP-SWIFTPOS.md` §5 (`hhh-a`/`hhh-b`; HHH stores one). Deploy:
additive `db push`; existing venues stay `NONE`; rotating
`PARKING_SECRET_KEY`/`NEXTAUTH_SECRET` invalidates stored tokens (set a new one).


**SwiftPOS health + docket hardening (#255, #256, built 2026-12).**
`lib/swiftpos-connection.ts` `summariseHealthProbe` now parses the pinned v1
`/api/health` shape - top-level `ok`, `sources[].state`, `watermarkAt` and
`lastSuccess.finishedAt` - instead of scanning for `lastSyncAt`.
`SwiftPosHealthDetail` gains optional `ok` / `degraded` / `unreadable`; cached
snapshots without them keep the old path. `HEALTH: OK` is shown only when the
vendor is not degraded; a stale or unknown expected source renders
`HEALTH: ATTENTION - <SOURCE> <STATE>` and an all-unreadable set renders
`HEALTH: UNAVAILABLE - <SOURCE> UNREADABLE`. `swiftPosHealthTone` makes a
reachable-but-degraded link amber (`ATTENTION`); all sources unreadable is red
`DATA UNAVAILABLE` while identity is OK. `running` counts as healthy, and the
`/api/status?limit=1` fallback is unchanged. `lib/swiftpos-dockets.ts` drops
`quantity < 0` reversal lines (counted in the additive `hiddenReversals`, shown
as `N REVERSAL(S) HIDDEN` on the dockets header) and drops a docket left with no
lines; zero-qty/instruction lines are kept. The dashboard ATTENTION widget
remains connectivity-based for link warnings (the `DATA_HEALTH` / `LIVE_DOCKETS`
widgets and the SwiftPOS sales-pull line landed in the 2026-12 batch). Vendor
companions merged in SwiftDOSnet:
#37 covers projection order, #38 negative-quantity docket filter, #40 additive
`degraded` on `/api/health`; #39 documents that mirror-snapshot lookups can
differ from live SQL.

### Live kitchen dockets KVS — table-0 sales, line states, dietary (#396, built 2026-12)

`GET /api/admin/swiftpos/dockets` (guard `orders.orders.view`) is now a dual-feed KVS board. `dockets` stays the open-table array from SwiftDOSnet `GET /api/table-tracking/kitchen-dockets`; additive `straightDockets` holds completed table-0 / straight sales from `GET /api/table-tracking/paid-dockets` (paged 100/page to a bounded cap, `truncated` reported, query sends only `from`/`to`/`limit`/`page` — never `includeCleared`, `/clear` or `/restore`). `minutes=0` (ALL LINES) caps paid receipts to a rolling 24 h (venue-local) while open-table dockets stay all open. Straight tickets normalise to the same client shape with `source: STRAIGHT` and are labelled `COUNTER / TAKEAWAY` (never `TABLE 0`); the parser accepts camel/Pascal (bare-array fallback) and drops refunds/negative-qty lines. Paid source **fails soft** (404/500/auth → open dockets still render, `straight.available: false` + `straight.error`, board shows `STRAIGHT SALES UNAVAILABLE`). **Contract gap:** `paid-dockets` is currently excluded from the SwiftDOSnet v1 contract §11; the interim shape is pinned by paired issue Smartcile/SwiftDOSnet#63 — update the parser if that contract PR changes the envelope/lines.

**Line states (HHH-local only).** Additive model `SwiftPosDocketLineState` (`venueId`, `source` `OPEN_TABLE|STRAIGHT`, `transactionId`, `lineKey` — all strings, vendor txn ids are 64-bit; `lineKey` = open `detailId` or paid `lineCounter`; `status` reuses `KitchenStatus` `PENDING/COOKING/READY/SERVED`, `statusAt`, plain `statusById` attribution, soft delete; `@@unique([venueId, source, transactionId, lineKey])` spans deleted rows so upsert/revive works; indexes `(venueId, source, transactionId)` and `(venueId, updatedAt)`). New `PATCH /api/admin/swiftpos/dockets/status` (guard `orders.orders.status`, MANAGER venue-locked via `requireScopedVenueId`; reads stay `orders.orders.view`) validates source/transactionId/lineKey/status, is a no-op when the status is unchanged (keeps timestamp/actor), and soft-deletes on `PENDING` (undo). States are merged **after** the ~4 s vendor cache so a bump lands on the next 5 s poll. A straight ticket hides once every dish line is `SERVED` (instructions ignored); open-table tickets stay visible and show DONE on the ticket filter. Nothing is posted to SwiftPOS; stock deduction stays separate (#116).

**Dietary/allergen map.** Pure `lib/docket-dietary.ts` + `lib/docket-dietary.server.ts` batch-load live local venue `MenuItem` rows matched on `swiftPosId` (trim, case-insensitive), union `dietaryInfo` (`parseAllergens`) with recipe-derived allergens (`inheritedAllergensFromRecipe`) across duplicate codes, and skip deleted items; unknown/unlinked codes stay neutral. Route adds an additive `dietary` map.

**KVS UI.** `KitchenDocketsClient` keeps the #312 freshness badge, refresh setting and 5 s `useLiveRefresh`, and adds per-line COOK/READY/SERVED buttons (optimistic write with rollback + error, who/when, waiting age via `lib/kitchen-status.ts`), ALL/OPEN/DONE ticket filter, station/print-group filter (blank = UNSTATIONED), ticket age from the wall-clock anchor (`opened`; paid falls back to `opened`→`saleCompleted`), allergen chips, indented instruction lines with no status buttons, and unavailable/truncated notices. `canUpdate` hides the status controls when the viewer lacks `orders.orders.status`. Docs updated: `MENUS.md`, `SOP-SWIFTPOS.md`, `README.md`, `NAVIGATION.md`, help article `ops-orders-bookings`. **Deploy:** additive `prisma db push` only (one new table reusing `KitchenStatus`); no backfill or migration script.

### SwiftPOS staff clocks in the Clocks tab (#397, built 2026-12)

- **Schema (additive, `prisma db push` only, no backfill):** `ClockSource` gains `SWIFTPOS`; `TimeClock.swiftPosClockId String?` stores the vendor identity (`ClockingGUID`, fallback vendor `ID`) with `@@unique([venueId, swiftPosClockId])`.
- **Vendor dependency:** Smartcile/SwiftDOSnet#64 adds `GET /api/timeclock?from=&to=` (live Touch open clocks + committed main-DB rows with `clockingGuid`/`id`). `fetchTimeClock` in `lib/swiftpos.server.ts` uses the shared connection/auth stack. HHH reads tolerantly and fails soft until live (vendor 404 → 502 `SWIFTPOS TIME CLOCK IS NOT AVAILABLE ON THIS SWIFTDOSNET BUILD`; Clocks tab shows UNAVAILABLE / NOT CONNECTED / AUTH FAILED without breaking local clocks).
- **Pure brain — `lib/swiftpos-timeclock.ts`:** tolerant camel/Pascal parse, unzoned wall-clock → venue-local via `zonedTimeToUtc`, break pairs → unpaid minutes via `classifyBreakMinutes`, live+committed merge/dedupe, range validation (cap 366 days), clerk↔staff matching on trimmed uppercase `Staff.swiftPosId` (duplicate = AMBIGUOUS, never silently picked), unmatched/missing-clerk list, and `planTimeClockImport`.
- **Server — `lib/swiftpos-timeclock.server.ts` + `GET /api/admin/swiftpos/timeclock`** (guard `team.clocks.view`, `requireScopedVenueId`, connection + identity guard before the 15 s fingerprint-keyed `swiftPosTimeClockCache`, `?refresh=1` bypass, `no-store`). Returns `live` Touch open clocks (read-only), `unmatchedClerks`, `liveTruncated`, `touch` state, and imports closed committed rows after the cache: new rows `source: SWIFTPOS`, `approvalStatus: PENDING`; existing PENDING rows update in place (clockOut/breaks/note) only without a manager `TimeClockEdit`; APPROVED/REJECTED/soft-deleted/edited rows are skipped and reported; still-open committed rows wait for `ClockOff` (reported pending); concurrent-create `P2002` tolerated. Never writes to SwiftPOS; payroll/approval untouched.
- **UI — `ClocksClient`:** **SWIFTPOS CLOCKS** strip with read-only **ON SHIFT NOW (SWIFTPOS)** (clock-on, elapsed, location/role, break state, `LIVE`/`SNAPSHOT — NOT LIVE`), **UNMATCHED CLERKS** strip with STAFF SYNC shortcut (`/admin/settings?tab=swiftpos`), `ALL / HOSPO / SWIFTPOS` filter and `SWIFTPOS` badge on imported rows, soft POS error notices, empty copy `NO LIVE CLOCKS — COMMIT IN TOUCH (POS KEY #145)`. Imported rows render from local `TimeClock` and stay editable/approvable.
- **Venue-local day fix:** `GET /api/admin/timeclock` now interprets `YYYY-MM-DD` `from`/`to` bounds in the venue timezone (`zonedTimeToUtc`) so imported early-morning NZ clocks appear under the right local day; `ClocksClient` opens on `localDayKey()`. Explicit timestamp bounds unchanged.
- **Docs/help:** `SOP-SWIFTPOS.md`, `README.md`, `NAVIGATION.md` and the `team-roster-availability` help article updated. Tests: `lib/swiftpos-timeclock.test.ts`, `lib/swiftpos.server.test.ts`, `app/api/admin/swiftpos/timeclock/route.test.ts`, `app/api/admin/timeclock/route.test.ts`, `ClocksClient.test.tsx`.

### Guest parking (Scan2Pay) — optional, OFF by default (built 2026-11)

Registers a guest's number plate with the Scan2Pay carpark so they get the
**free 90-minute** window instead of the 15-minute grace. The integration is
**disabled and invisible by default** so a FOSS install cannot accidentally use
it: nothing is shown to workers and no outbound traffic is sent until an admin
saves a `scan2pay.nz` carpark URL and enables it in **Settings → FTP →
90 MINUTE CAR PARK**.

- **Config** — `ParkingConfig` (one per venue, `@@unique([venueId])`):
  `enabled`, `entryUrl` (the `…/Parking/Scan?carparkId=…` URL — the only input),
  derived `carparkId`/`carparkName`, `durationMinutes` (default 90),
  `healthCheckMode READINESS|FULL|OFF`, `healthPlate` (default `STELLA`) and the
  cached `lastCheckAt/lastCheckOk/lastCheckMessage`. Only `scan2pay.nz` URLs are
  accepted; the carpark name is read from the Scan page on save.
- **Registration** — `ParkingRegistration` is the audit row per attempt
  (`status CONFIRMED | FAILED | ALREADY_ACTIVE`, window, confirmation ref, HTTP
  status, snippet, who registered). Duplicate protection is per plate per
  venue-local day; an existing session is never resubmitted (the site allows one
  free claim per plate per day) and the UI offers the pay-for-time-used /
  extend actions described in the next section instead.
- **Flow** — server-side only (`lib/scan2pay.server.ts`): GET the SelectTime page
  with a manual cookie jar, read the ASP.NET antiforgery token, then POST
  `/Parking/CreateSession` with `EntryTime`/`ExitTime` as venue-local
  `yyyy-MM-ddTHH:mm:ss`. CreateSession redirects to a Payment page; the server
  extracts its `token`, POSTs `/Parking/ProcessPayment?token=…`
  (`{ CustomerEmail }` — the venue's FTP custom email when set, else blank) and
  follows the returned Confirmation page
  (`Payment Successful!`). A Stripe `sessionId` (a paid flow) is reported as
  `PAYMENT REQUIRED` instead of being silently confirmed. Times come from the
  arrival instant formatted in `Venue.timezone`; beyond 90 minutes is a Scan2Pay
  Stripe flow we link to, not automate. No official API exists — this is HTML
  form automation.
- **Worker** — **PARKING** tile (shown when guest parking OR staff plates are
  enabled) → `/w/parking` (`WorkerParkingClient` + `WorkerStaffPlateCard`): the
  guest form is the big plate input, arrival defaults to now with
  `-30/-15/-5/NOW` and a full `datetime-local` picker, one SUBMIT, success card
  with paid-until + confirmation + extend link, and an `ALREADY REGISTERED` card
  whose actions branch on the vendor session state (see the next section), and
  today's registrations. `/api/worker/parking/access` gates the tile and returns
  `{ enabled, staffParkingEnabled, health }`.
- **Health check** — `lib/parking-health.server.ts` runs daily at **05:00**
  (venue-local via the internal cron) and records `ParkingHealthCheck` rows.
  `READINESS` (default) only GETs the form with the fake plate — no session is
  created; `FULL` submits it end-to-end (a real $0 fake session); `OFF` disables
  it. A failed/stale (>36h) check warns in Settings, the admin dashboard
  **ATTENTION** widget and a **SERVICE WARNING** strip on the worker tile.
  `GET /api/cron/parking-health` (`CRON_SECRET`, `?force=1`) is the external
  fallback; `POST /api/admin/parking/health` is the manual RUN CHECK NOW.

| Route | Methods | Purpose |
|---|---|---|
| `/api/admin/parking/config` | GET, PUT | Read/save the venue config (admin or own-venue manager) |
| `/api/admin/parking/health` | POST | Run a check now |
| `/api/admin/parking/registrations` | GET | Recent registrations (admin history) |
| `/api/worker/parking/access` | GET | `{ enabled, health }` for the dashboard tile |
| `/api/worker/parking` | GET, POST | Today's registrations; register a plate |
| `/api/cron/parking-health` | GET | External scheduler fallback |

**Deploy note:** additive only — `prisma db push` creates the three tables; no
data migration. The demo seed does not enable it. **Risk:** HTML automation and
one free claim per plate/day; treat the URL as private.

### Kiosk pay/extend options for the 90-minute car park (#346, built 2026-12)

The Scan2Pay 90-minute flow now branches on the vendor session state. There is
**no per-intent URL**: the same `/Parking/SelectTime?…&LicensePlate=…` page is
**LIVE** (opens in extension mode and charges only the extra time) or
**EXPIRED** (`Previous Session Found` with **New Session** / **Extend Previous**;
Extend Previous pays from the old expiry time, New Session starts fresh and does
**not** pay for time already used). `lib/parking.ts` exposes
`ExistingSession.existingKind?: 'LIVE' | 'EXPIRED' | null` from
`detectExistingSession` (the expired notice wins over the extension flags) and the
pure `resolveExistingKind` fallback (the vendor state wins; the app window is a
best-effort fallback that can be stale after a vendor-side extension).
`formatVendorExpiry` in `lib/parking-kiosk.ts` day-firsts the raw vendor expiry.

Kiosk `/park`, **ALREADY_ACTIVE only**: LIVE → one `EXTEND MY SESSION` card then
the QR (PAID UNTIL = leave time); EXPIRED → two choices (`PAY FOR TIME USED` /
`EXTEND MY SESSION`) then one QR instructing **EXTEND PREVIOUS**, PAID UNTIL =
now / leave time, warning that **NEW SESSION** does not pay for used time;
unknown state → neutral two-choice fallback. A fresh CONFIRMED registration keeps
the single view/extend QR. Countdown, START AGAIN, reset and the silent exit are
unchanged.

Worker `/w/parking`: success keeps the single `EXTEND ON SCAN2PAY`; duplicate +
EXPIRED shows both actions with “ON SCAN2PAY CHOOSE EXTEND PREVIOUS — NEW SESSION
STARTS A NEW VISIT — IT DOES NOT PAY FOR TIME ALREADY USED.” plus the vendor
expiry; duplicate + LIVE shows the single extend link plus vendor-accurate
`FREE UNTIL …`. The stored registration window is not printed for a duplicate.

API is additive: the kiosk register route returns `existingKind`; the worker 409
returns `existingKind` + `existingExpiry` from a read-only 4 s `fetchSelectTime`
probe. No schema change. The `free-the-carpark` help article, README and
NAVIGATION already describe the branching.


### Free the Parking (FTP) — customer kiosk + staff plates (built 2026-11)

The public-facing layer on top of the guest-parking automation. Everything is
configured in **Settings → FTP** (a new `SETTINGS_TABS` entry, between SWIFT POS
and FILES).
**Access:** `canManageFtp(session)` — ADMIN, or a MANAGER with
`Staff.restricted === false`; floor STAFF never. Restricted managers do not see
the tab (a direct `?tab=ftp` redirects) and every `/api/admin/parking/ftp/**`,
`/config`, `/staff-plates/**`, `/registrations` and `/health` route returns 403
for them (Customers → Parking Members shows `ADMIN + UNRESTRICTED MANAGERS ONLY`).
`metrics` and `live` keep `performance.parking.view`. The page is one column:
**ACCESS SUMMARY** (read-only who-uses-what with SET/NOT SET, no secrets) → KIOSK
→ 90 MINUTE CAR PARK → 4 HOUR PARKING TYPES → GUEST LINKS → STAFF PLATES → HEALTH.
PIN rules: kiosk code, kiosk event PIN and guest-link PIN are ADMIN set + reveal;
the per-type admin PIN is set by FTP editors via SAVE TYPE and revealed by ADMIN
only (the `/types/[id]/admin-pin` route is deleted).
`FtpSettings` is one row per venue (`@@unique([venueId])`).

**Customer kiosk (`/park`, public).**
- A small **car icon** on the landing page (`/`) opens `/park`. The kiosk code is
  **opt-in** (`FtpSettings.kioskRequireCode`, default **OFF**): with it off the
  page resolves the venue from `?venue=` (the COPY URL) or the most recently
  updated open kiosk and goes straight to the plate screen. With it on, the iPad
  is unlocked once with a random code. The code is stored as a **sha256 hash**
  (`kioskCodeHash`) and the raw value is shown only once when set/rotated. The
  signed HTTP-only cookie (`hospo-parking-kiosk`, 30 days, JWT via
  `lib/parking-kiosk.server.ts`) carries `venueId` + the current `codeHash`, so
  **rotating the code invalidates every iPad**. Requiring the code without
  setting one returns 422.
- The customer flow uses a **custom on-screen keypad** (`PlateKeypad`), not a
  native input: no autocorrect and the layout never jumps. Plate boxes are 1–6
  alphanumeric. Register calls `POST /api/public/parking/kiosk/register` with the
  session cookie (or `venueId` when the code is off), reuses `registerParking`,
  and **writes nothing to the database** — the plate lives only in memory and in
  Scan2Pay's session.
- Result: big plate, `FREE PARKING UNTIL HH:MM` (or `ALREADY REGISTERED` with the
  existing expiry), a **large QR code** for the Scan2Pay `SelectTime` URL
  (“SCAN ME WITH YOUR PHONE CAMERA TO VIEW OR EXTEND”), and a **visible
  countdown** (`kioskAutoResetSeconds`, 15–300) with **START AGAIN**. At zero the
  plate/QR/result are wiped and the entry screen returns.
- The footer is a bordered instruction box: **SPEAK WITH STAFF IF YOU NEED
  HELP**. It is not a popup. A **silent 5-second hold** exits to `/` — no
  animation, no progress bar, no prompt, no kiosk code. A short tap does
  nothing. It works on both tabs. Settings recommends iPad **Guided Access** as
  the outer lock.
- The kiosk shows `90 MINUTE` and `4 HOUR` tabs. The 4 HOUR tab lists the venue's
  active parking types and uses membership numbers / an optional per-type admin
  PIN — see the next section.
- `/park/layout.tsx` is `force-dynamic`, `noindex`, fixed full-screen, and the
  page/API responses set `Cache-Control: no-store`.

**Staff number plates (worker app only).**
- `StaffParkingArea` (venueId, name ALL CAPS, notes, isActive, sortOrder, soft
  delete) is a named staff carpark; `StaffParkingPlate` / `StaffParkingPlateRequest`
  carry a nullable `staffParkingAreaId`. One plate belongs to exactly one area;
  retired rows keep their historical area; a manager **MOVE**
  (`PATCH /api/admin/parking/staff-plates/[id]`) is the only way to change it.
- Duplicate/owner checks are **venue-wide** (a plate can be ACTIVE/PENDING for only
  one staff member, in any area); the first ACTIVE plate in the target area needs
  no reason, an add/change does. Area CRUD lives at Settings → FTP → STAFF PLATES
  (`staff-areas` routes; delete 409 only while ACTIVE plates or PENDING requests
  reference it), and the list is filterable/grouped by area with MOVE per plate.
- The worker card renders one section per active area, an `UNASSIGNED` bucket for
  live null-area rows (upgrade safety), and `ASK A MANAGER TO SET UP A PARKING
  AREA` when none exist. `staffParkingEnabled` still gates the tile.
- **Backfill:** `db:migrate-staff-parking-areas` runs after `db push` on every boot,
  assigns only null-area rows to a default area named from `staffCarparkName`
  (else STAFF CARPARK), never overwrites a non-null area (a MOVE survives), revives
  a soft-deleted name, and skips venues with no staff data.

**Custom email.** `FtpSettings.contactEmail` is passed to
`registerParking({ customerEmail })` → `completePayment` as `CustomerEmail`, so
a form that asks for an email gets the venue's address without the guest typing
it. The flat 4-hour settings columns (`fourHourName`, `fourHourEnabled`,
`fourHourEntryUrl`, `fourHourDurationMinutes`) are legacy and no longer read or
written by the app; they remain in the schema for a later cleanup release. The
live 4-hour configuration lives on `FtpParkingType`. `staffCarparkName` /
`staffCarparkNotes` are retained only as the default-area seed/fallback.

**Pure libs.** `lib/parking-kiosk.ts` (cookie name, code formatting, plate
keypad, countdown; client-safe), `lib/parking-kiosk.server.ts` (sha256, random
code, signed cookie), `lib/staff-parking.ts` (submission/review rules,
replace-vs-add planning), `lib/ftp-settings.ts` (email/URL/duration validation +
view defaults) and `lib/rate-limit.ts` (in-memory fixed window for the public
routes).

| Route | Methods | Purpose |
|---|---|---|
| `/api/public/parking/kiosk/unlock` | POST | Verify the kiosk code, set the signed cookie |
| `/api/public/parking/kiosk/lock` | POST | Verify the code again and clear the cookie (exit) |
| `/api/public/parking/kiosk/register` | POST | Register a plate (session cookie, or `venueId` when the code is off; no DB write) |
| `/api/admin/parking/ftp` | GET, PUT | Read/save the FTP settings |
| `/api/admin/parking/ftp/kiosk-code` | POST | Mint/rotate the kiosk code (ADMIN only; raw shown once) |
| `/api/admin/parking/staff-plates` | GET | Requests + plates + counts for the admin list |
| `/api/admin/parking/staff-areas` | GET, POST | List/create staff parking areas |
| `/api/admin/parking/staff-areas/[id]` | PUT, DELETE | Edit/soft-delete (delete 409 while ACTIVE plates or PENDING requests reference it) |
| `/api/admin/parking/staff-plates/[id]/review` | POST | APPROVE / REJECT a request |
| `/api/admin/parking/staff-plates/[id]` | PATCH | MOVE a plate to another area, or set the ENTERED IN SYSTEM tick (explicit boolean) |
| `/api/worker/parking/staff-plate` | GET, POST | Own plates + requests; submit an add/change |

**Help.** The `free-the-carpark` Heavenly Help article (ADMIN / EVERYONE,
sortOrder 640) is a plain-English guide to setup, the customer flow, the exit,
staff plates and privacy. It ships with five screenshots:
`/help/ftp-settings.png`, `/help/ftp-kiosk.png`, `/help/ftp-kiosk-result.png`,
`/help/ftp-staff-plates.png` and `/help/ftp-worker-staff-plate.png`.

**Deploy note:** additive only — `prisma db push` creates `FtpSettings`,
`StaffParkingPlate` and `StaffParkingPlateRequest`; no data migration. The demo
seed does not enable the kiosk or staff plates.


### FTP 4-hour parking types, members + plate log (built 2026-11)

The 4 HOUR kiosk tab is driven by `FtpParkingType` rows. Each type has a name,
window label, duration, vPermit claim URL/code, contact name/email/phone, a
`logPlates` switch, an optional bcrypt admin PIN, `plateRemovalRequiresPin`,
health settings and a sort order. The kiosk shows the active types first;
selecting one asks for a membership number (or the type’s admin PIN).

- **Members** — `Member` (unique membership number per venue, name/email/phone,
  one `parkingTypeId`, `isActive`, `isTest`, `savePlates`) + `MemberPlate`
  (plate, default, `ACTIVE|RETIRED`). The membership number is the credential;
  the member must match the selected type. Plates are added by the kiosk on the
  first confirmed claim and saved plates render as an easy select. The temporary
  **Settings → FTP → 4 HOUR → TEST MEMBERS** panel creates these rows until the
  full Members hub exists; the same tables are the future store.
- **Per-member plate saving + kiosk plate management (#174, built 2026-11).**
  `Member.savePlates` (default `true`) is the per-member switch: when off the
  kiosk still claims a plate but never remembers it and shows `PLATES ARE NOT
  SAVED - THIS PLATE IS NOT REMEMBERED`; a write returns 409 `PLATE SAVING IS
  OFF - SPEAK WITH STAFF`. Existing plates are hidden from the kiosk but kept
  for the admin to manage. The kiosk lists the member's saved plates and offers
  **SET DEFAULT** / **REMOVE** via `POST
  /api/public/parking/kiosk/member/plates` (`{ token, plateId, action }`),
  re-checking the credential token, kiosk lock and venue/member/type scope on
  every write. Removal soft-deletes and sets `RETIRED`; when the default is
  removed the oldest remaining ACTIVE plate is promoted inside the same
  transaction (`lib/ftp-member-plates.server.ts` — there is no unique index on
  one default). `FtpParkingType.plateRemovalRequiresPin` (default `false`)
  requires the type's bcrypt admin PIN for REMOVE only (setting a default is
  unaffected); the admin editor refuses to enable it without an admin PIN. The
  admin member list gains a **SAVE NUMBER PLATES** toggle and a **NOT SAVED**
  badge, and the 4-hour credential token is now **10 minutes**
  (`CREDENTIAL_TTL`). Additive columns only — `prisma db push`, no backfill.
- **Admin PIN** — per type, optional, enabled with `adminPinEnabled`; bcrypt hash
  + last-two hint. FTP editors set/rotate it via SAVE TYPE; ADMIN reveals it. It is
  a staff/testing fallback, not the primary credential.
- **Claim flow** — `POST /api/public/parking/kiosk/credential` resolves the
  number/PIN into a 10-minute signed token. `POST
  /api/public/parking/kiosk/claim` re-resolves the type/member, applies a
  per-plate/type/venue-day duplicate guard, writes a `FtpClaim` audit row and
  drives the real **headless Chromium** vPermit form. The stealth setup is
  load-bearing: hidden `navigator.webdriver`, `window.chrome`,
  `navigator.languages`, a real Chrome UA,
  `--disable-blink-features=AutomationControlled` and human-paced typing. The
  same flow is rejected by reCAPTCHA without it (`lib/vpermit.server.ts`).
- **Evidence** — a confirmed claim stores the vendor confirmation screenshot +
  HTML and a generated PDF (`lib/ftp-evidence.server.ts`) under
  `UPLOAD_PATH/evidence/ftp/<claimId>/`. The admin PLATE LOG filters by type,
  status, date and plate, exports CSV, downloads a merged evidence pack, serves
  one claim’s PDF/PNG privately, and supports an admin note. The claim row keeps
  the vendor validity window/locations and the submitted contact snapshot.
- **Fallback** — if the browser/captcha fails, the kiosk offers **OPEN PARKING
  PAGE** in a new tab (vPermit blocks iframes). On return it asks **DID THE
  PARKING START?** and records `MANUAL_CONFIRMED` / `MANUAL_UNCONFIRMED`; no
  vendor evidence exists on that path. `POST
  /api/public/parking/kiosk/claim/manual` uses a 30-minute token.
- **Health** — `lib/ftp-health.server.ts` runs daily 05:00 and on demand:
  `BROWSER` loads the form/reCAPTCHA with no slot, `FULL` submits the health
  plate and uses a real slot (opt-in), `OFF` disables. State is cached on the
  type and in `ParkingHealthCheck` (`source: FTP_CLAIM`), and feeds the
  dashboard ATTENTION widget. `/api/cron/parking-health` runs both Scan2Pay and
  FTP checks.
- **Deploy** — additive `prisma db push`: `FtpParkingType`, `Member`,
  `MemberPlate`, `FtpClaim`, `ParkingHealthCheck.source/typeId`. The runner
  image installs Alpine `chromium`; `playwright-core` is an `apps/web` runtime
  dependency. If no browser is installed, the kiosk falls back to the vendor
  page. Set `FTP_BROWSER_PATH` / `CHROMIUM_PATH` to override the executable.

| Route | Methods | Purpose |
|---|---|---|
| `/api/public/parking/kiosk/credential` | POST | Membership number/admin PIN → public type/member view + 10-minute token |
| `/api/public/parking/kiosk/member/plates` | POST | Member `SET_DEFAULT` / `REMOVE` a saved plate (soft delete + transactional default promotion; PIN-gated removal when configured) |
| `/api/public/parking/kiosk/claim` | POST | Re-resolve, guard duplicates, claim via Chromium, write audit/evidence |
| `/api/public/parking/kiosk/claim/manual` | POST | Record OPENED / CONFIRMED / NOT_CONFIRMED for the fallback |
| `/api/admin/parking/ftp/types` | GET, POST | List/create parking types (with member/claim counts) |
| `/api/admin/parking/ftp/types/[id]` | PUT, DELETE | Edit/soft-delete a type |
| `/api/admin/parking/ftp/test-members` | GET, POST | Test member list/types / create (revives a deleted number) |
| `/api/admin/parking/ftp/test-members/[id]` | PUT, DELETE | Edit/soft-delete a test member |
| `/api/admin/parking/ftp/test-members/[id]/plates/[plateId]` | DELETE | Remove a remembered plate (test cleanup) |
| `/api/admin/parking/ftp/claims` | GET | Plate log with type/status/date/plate filters |
| `/api/admin/parking/ftp/claims/[id]` | PATCH | Admin note |
| `/api/admin/parking/ftp/claims/[id]/evidence` | GET | Private PDF/PNG/raw-text evidence |
| `/api/admin/parking/ftp/claims/export` | GET | CSV of the filtered log |
| `/api/admin/parking/ftp/claims/evidence-pack` | GET | Merge selected evidence PDFs |
| `/api/admin/parking/ftp/health` | POST | Browser or FULL health check (FULL needs `confirm`) |

The **silent hold** replaced `KioskStaffSheet`: the bottom instruction box exits
to `/` after five seconds with no visual feedback, no popup and no code.
`lib/parking-kiosk-access.server.ts` is the shared kiosk-session/venue resolver
for the public 4-hour routes. The kiosk page now opens when either the 90-minute
integration or at least one active 4-hour type is configured.

### Live parking board (#215, built 2026-12)

Performance → Parking has a **LIVE** tab (same page as REPORT; no new nav item).
`GET /api/admin/parking/live` (guard `performance.parking.view`, MANAGER
venue-locked, `no-store`) uses exactly two queries — one `ftpParkingType.findMany`
plus one `ftpClaim.findMany` since the earlier of `now - max(durationMinutes)` and
venue-local midnight — and groups in memory. Per type it returns the parked cars
(`CONFIRMED`/`MANUAL_CONFIRMED` with `createdAt + durationMinutes > now`; a fresh
`PENDING` renders STARTING; the vendor `validUntil` is shown when present),
used/remaining/full/nextFreeAt via the shared `parking-capacity` rule, and today's
plus last-hour `SLOT_LIMIT`/`EXHAUSTED` counts (unmet demand; `CAPTCHA_BLOCKED`/
`FAILED` are not capacity). The 90-minute Scan2Pay path is excluded (no
`FtpClaim`); `logPlates=false` types never serialise a plate and never expose the
vendor hard-limit text; deleted types are excluded; an inactive type stays visible
while a car is still parked across midnight. The tab polls every 30 s while
visible (no SSE) with a manual REFRESH. Deploy: no schema change.

### Event guest entry links + real parking members (built 2026-11)

A second public flow for event guests. `FtpParkingType` gains `guestEntryEnabled`,
`guestEntryLabel`, `guestEntryPinHash`/`Hint`, `guestPlateLimitEnabled` and
`guestPlateLimit`; `FtpSettings` gains `customerEntryEnabled` + `customerEntryLabel`.
The link's shared PIN is bcrypt-hashed and set via
`POST /api/admin/parking/ftp/types/[id]/guest-pin` (ADMIN only, raw PIN shown once).
The landing page shows the configured label under START; the standalone site's
`/guest` page lets a guest choose a link, enter the PIN, then add plates one after
another. Every plate is submitted to that link's vPermit claim URL with
`credentialKind: 'GUEST'`.

**Rolling limit** — a confirmed guest claim occupies one slot for the type's
`durationMinutes`. `lib/ftp-guest-entry.ts` computes used/remaining/full and the
oldest expiry (`nextFreeAt`); the page shows `NEXT SLOT FREES AT HH:mm` when full.
The limit is a pre-check, so a race can briefly overshoot; vPermit remains the
authority on the actual slot count.

**Public routes** (`lib/ftp-guest-entry.server.ts`):
`GET /api/public/parking/kiosk/guest/bootstrap?venue=&type=`,
`POST .../guest/unlock` (PIN → 2h signed token) and `POST .../guest/plate`.
Exit (`{ exit: true }` on `.../kiosk/lock`) clears the kiosk cookie so the next
START asks for the kiosk code again.

**Members moved to Ops → Customers → PARKING MEMBERS** (`CustomersClient`;
`OPS_SUB_TABS.customers = bookings | parking`). `ParkingMembersPanel` uses the
existing member routes; new members default `isTest: false` (real records), with
an explicit TEST toggle and badge. Settings → FTP still has a shortcut and the
4-hour type editor, but Customers is the canonical member list.

| Route | Methods | Purpose |
|---|---|---|
| `/api/public/parking/kiosk/guest/bootstrap` | GET | Public link config/slot state (no secrets) |
| `/api/public/parking/kiosk/guest/unlock` | POST | Shared PIN → short-lived guest token |
| `/api/public/parking/kiosk/guest/plate` | POST | Add one plate to the link's vPermit claim |
| `/api/admin/parking/ftp/types/[id]/guest-pin` | POST | Set/rotate the shared guest PIN |

**Deploy note:** additive only — `prisma db push` adds the eight columns/index;
no backfill. Tests: `ftp-guest-entry.test.ts`, the three guest route tests,
`guest-pin/route.test.ts` and `ParkingMembersPanel.test.tsx`.

### Staff licence register (#341 Phase 1, built 2026-12)

Additive models only: `LicenceType` (venue catalogue — ALL-CAPS `name`,
`category` ALCOHOL|FOOD_SAFETY|OTHER, optional `issuingAuthority`,
`requiresExpiry`, `reminderDays` 0–365 default 30, `isActive`, `sortOrder`, soft
delete) and `StaffLicence` (`venueId` = the recording venue, `staffId`,
`licenceTypeId`, `licenceNumber` preserved exactly as typed, `issuedOn`/
`expiresOn` `@db.Date`, private `filePath`/`fileName`, `notes`,
`verifiedById`/`verifiedAt`, soft delete). One row per certificate or renewal —
renewals add a row, they never overwrite. `Venue`/`Staff` gained relation fields
only; there is no `PositionLicenceRequirement`/`LicenceReminder` yet.

**Routes.** `/api/admin/licence-types` (GET/POST; `[id]` PUT/DELETE — DELETE is
409 while live licences use the type), `/api/admin/licences` (GET returns rows +
`summary`, `typeOptions`, `staffOptions`, `canEdit`, venue-local `today` and
`timezone`; POST), `/api/admin/licences/[id]` (GET/PUT/DELETE), `[id]/attachment`
(POST/DELETE) and `[id]/file` (GET). All MANAGER venue-locked through
`resolveScopedVenueId`; writes use the acting venue.

**Private certificate storage.** PDFs live under
`UPLOAD_PATH/licences/<venueId>/<licenceId>/` as a storage-relative path and are
served only by the session-gated `[id]/file` route with `Cache-Control: private,
no-store` (`?inline=1` for the in-app viewer) — never the public `/api/upload`
route. PDF-only, 25MB, type/size validated from File metadata before buffering;
`resolveWithinRoot` guards traversal. Replacing the PDF removes the previous
file; deleting a licence keeps the file (guide-attachment policy).

**Visibility/sharing.** A licence is person-owned and visible at every venue the
person currently works at (home venue plus live `StaffVenue` links whose home
venue still enables sharing and the STAFF scope — `staffVenueAccessWhere` /
`staffShareSourceVenueIds`), while the recording venue always sees its own rows.
A row recorded at another venue is read-only (`writable: false`; PUT/DELETE 409
`THIS LICENCE IS RECORDED AT ANOTHER VENUE`).

**Statuses** (`lib/licences.ts`, venue-local `getTodayDate`): `EXPIRED` (<0
days), `EXPIRES_TODAY` (0), `EXPIRING` (1..`type.reminderDays`), `VALID`, and
`NO_EXPIRY` (null expiry). The expiry day is still valid but flagged; summary
buckets and an EXPIRING-SOONEST sort apply, with client-side filters. Type names
are ALL CAPS; licence numbers are never uppercased.

**Calendar/dashboard gating.** `/api/admin/calendar` gains `licenceExpiries`
only for viewers with `team.licences.view`, and `/api/admin/dashboard/widgets`
gains `licenceWarnings` only with the grant. Both use the new
`canAccessAtVenue(session, venueId, key)` in `lib/permissions.ts`, which checks
the grant at the venue whose data is returned (not the active-venue cookie), so
a restricted multi-venue manager only gets licence data for the venue where the
grant applies. A failure omits the field; nothing is written to `CalendarEvent`.

**Permissions + UI.** New `team.licences.view|edit` under TEAM & PAY: OWNER
inherits, FOH/KITCHEN presets get view+edit, H&S gets view. The Team hub adds a
**LICENCES** tab after STAFF (`TEAM_TABS`), with `LicenceRegisterClient`
(summary strip, filters, + NEW LICENCE, **MANAGE TYPES** incl. **ADD SUGGESTED
TYPES** reporting ADDED/SKIPPED/FAILED), a staff-row **LICENCES** action opening
`StaffLicencesModal`, the calendar month line/legend and a LICENCES EXPIRING day
deep link (`/admin/team?tab=licences&licence=<id>`, opens once), plus the
dashboard ATTENTION line. A hidden `?tab=licences` falls back to STAFF. Help
article `staff-licences` (screenshots pending) and NAVIGATION.md updated.

**Deploy:** additive `prisma db push` only; no backfill or seed. Phase 2 (role
requirements/readiness, roster warning, MISSING FOR ROLE) and Phase 3 (reminder
rows/cron/notices, worker own-licence view) are deliberately not built.

### Unified staff identity
A single `Staff` profile carries external-system link IDs — `swiftPosId`,
`myHrId`, `loadedReportsId` and `employeeNumber` (added #311; used by the
SwiftPOS staff-sync suggestion ladder) — so one person maps across SwiftPOS,
MyHR, and LoadedReports. These are editable in the Staff form; SwiftPOS links
sync from Settings → SWIFT POS → STAFF SYNC, while MyHR/LoadedReports remain
manual. `email` doubles as a natural cross-system match key.

### Live structure map
`/admin/settings?tab=structure` (the `/admin/structure` stub redirects;
`StructureClient`) has two views, toggled by a **TREE / MAP** tab:

- **TREE** (`GET /api/admin/structure`) renders the live entity tree — venue →
  department → section → staff / tasks / training, plus a venue-wide bucket — as
  collapsible nodes with counts. The API also extends with
  `floorPlan { tables, chairs, equip }` per section.
- **MAP** (`GET /api/admin/structure/graph`) is an interactive node-graph
  (`StructureGraph`, React Flow / `@xyflow/react`, dynamic `ssr:false`) for
  mapping out workflows — how **lists** talk to **tasks** and **training/SOP**.
  Nodes are laid out left→right in workflow order (venue → department → section →
  staff → checklist → task → training) and edges encode every real relationship:
  `contains`/`member`/`works` (hierarchy), `scope` (dept/section scoping),
  `assigned` (task→person), `list-task` (checklist→task), `how-to`
  (module/step→task via `linkedTask`/`ModuleTask`/`StepLinkedTask`), `requires`
  (`TaskRequiredTraining`), `embeds` (step→checklist), `related` (`ResourceLink`).
  Click a node to focus it (its links highlight/animate, the rest dim); type-chip
  filters hide/show any layer; venue selector, drag, zoom, minimap. Layout/focus
  logic lives in the pure, unit-tested `lib/structure-graph.ts`
  (`buildGraphLayout`, `focusNeighbours`).

Manager sees own venue, admin sees all. Both views are read-only visual reviews.

### Responsive admin nav + hub routing
`AdminNav` renders a static sidebar on `md+` and, on mobile, a fixed top bar with
a burger button that opens an off-canvas drawer (closes on route change /
backdrop tap). The protected layout adds `pt-14 md:pt-0` so content clears the
fixed mobile bar.

Nav groups: **Dashboard** (Overview, Calendar, Kitchen) · **Ops hub** (Menu &
Services, Bookings, Orders, Customers, Inventory & Stocktake) · **Events**
(Enquiries, BEO Planner, Pipeline, Event Templates, Requests, Block Library,
Rooms & Plans) · **Team & execution** (Roster & Pay, Daily
Tasks, Training, Notices) · **Compliance** (Food Safety) · **Performance**
(Reports, Budget, Tips, Gift Cards) · **Setup & config** (Settings).
Nav items are filtered by permission area when the session is a restricted
manager (`NAV_ITEM_AREAS` + `sessionGrantedAreas`); the ops items map to their
real areas (`bookings` / `orders` / `customers`, not `ops`), and a filtered
group header follows its first visible item so it never deep-links to an
ungranted page. Overview and Settings stay deliberately ungated.

`lib/hub-tabs.ts` defines every hub's tabs (`OPS_AREAS`/`OPS_SUB_TABS`,
`TEAM_TABS`, `EXECUTION_TABS`, `TRAINING_TABS`, `SETTINGS_TABS`,
`COMPLIANCE_TABS`, `EVENTS_TABS`) and `lib/ops-redirect.ts` `hubRedirect()`
preserves non-tab query params. Old standalone URLs (`/admin/recipes`,
`/admin/orders`, `/admin/staff`, `/admin/review`, `/admin/guides`, …) are thin
redirect stubs into their hub — **add new pages as hub tabs, not new sidebar
entries**.

### Heavenly Help (#50)

The in-app user help is a **global, read-only catalogue**, not per-venue guides.

- `HelpArticle` (`slug @unique`, `title`, `summary`, `category`, `audience
  EVERYONE|ADMIN|WORKER`, `sortOrder`, `bodyHtml`, `contentHash`, soft delete) is
  global — no `venueId`.
- Content is the repo pack `apps/web/content/help/articles.ts`. **Edit the
  matching article in the same PR as a feature** (the coverage test asserts every
  required slug exists). `packages/db/prisma/seed-help.ts`
  (`npm run db:seed-help`, wired into `docker-entrypoint.sh` after `db:seed`)
  upserts by slug and writes only when `helpContentHash` changes; removed slugs
  are soft-deleted.
- `lib/help.ts` (pure) is the single audience/search/group/hash authority.
  `helpVisibleTo`: admins see EVERYONE + ADMIN, workers EVERYONE + WORKER.
- `GET /api/admin/help` (session) and `GET /api/worker/help` (worker session) are
  auth-only — no `training.playbook.view` grant, so restricted managers still get
  help. Both re-sanitise `bodyHtml` with `lib/rich-text.ts` `sanitiseHelpRichText`,
  which additionally allows `<img>` only for shipped `/help/...` screenshots (guide
  rich text still has no images).
- `HelpClient` renders `/admin/help` and `/w/help`. `AdminNav` has a bottom
  `✕ HEAVENLY HELP` link; the worker dashboard has a HEAVENLY HELP tile.



### Checklists (live task references) + re-train
- **Merged Tasks + Checklists.** The old copy-based `TaskTemplate` is retired from
  the UI (`/admin/templates` → redirects to `/admin/execution?tab=tasks`). A `Checklist` is an
  ordered set of references to **live** `Task` rows via `ChecklistTask`
  (`@@unique([checklistId, taskId])`). Editing a task updates every checklist —
  single source of truth, no duplication. Managed on the Tasks page under a
  CHECKLISTS tab (`ChecklistsPanel`); APIs at `/api/admin/checklists(+/[id])`.
  The Tasks page (`TasksClient`) is a 50/50 two-column layout: tasks (left,
  grouped Department → Section with a "general" bucket) and checklists (right).
  Checklist create/edit happens **inline in the right panel** (no modal); the
  editor has a **drop zone** — task rows on the left are `draggable` and set the
  task id on `dataTransfer`, dropping adds them; order is up/down + internal
  drag. `TasksClient` owns all the shared data (tasks/venues/depts/sections/
  checklists) behind one `load()`, so creating a task immediately refreshes the
  checklist picker (no more stale-until-refresh). Task rows clip long
  title/description (`truncate`, `min-w-0`) so the right-hand tags don't wrap,
  and show usage **labels** from the tasks API (`_count.checklistLinks` → LIST,
  linked/required module kinds → TRAINING / SOP / GUIDE). The right panel is
  sticky (`lg:sticky lg:top-6 lg:self-start lg:max-h-… lg:overflow-y-auto`) so it
  follows long task lists; the "add a task" dropdown is scoped to the checklist's
  department/section; the task list has search + section + usage filters.
- **Timed lists.** `Checklist.appearFromTime` ("HH:mm" venue-local) is the legacy
  every-day time gate. **Custom schedules** use `ChecklistSchedule` rows
  (`dayOfWeek` 0–6, `fromTime`, optional `toTime`; multiple windows per day
  allowed; soft-deleted wholesale on replace). When rows exist they replace
  `appearFromTime`; from/to compare as venue-local `HH:mm` and a null `toTime`
  means end of day (`23:59`). No rows = every day at `appearFromTime`, no time =
  always. `lib/checklist-activation.ts` is the single pure rule
  (`isChecklistOpen` / `isScheduleOpen` / `describeNextOpen` / `validateSchedules`)
  and `lib/task-outcomes.ts` uses the same `isChecklistOpen`, so a closed list is
  ignored for outcome policy too (falling back to DEFAULT rather than leaking a
  hidden list's defaults).
  The worker `GET /api/worker/tasks` computes `openNow` + an `opensNext` label
  (`OPENS THU 06:00`) **server-side** from `Venue.timezone`; the phone uses that
  verdict for grouping and the `OPENS LATER` badge and never derives custom days
  from its own clock. Both list editors (admin `TasksClient`, worker
  `WorkerTasksClient`) have a SCHEDULE section (SUN–SAT enable checkbox,
  FROM/TO time inputs, add/remove window) and save the whole `schedules` array;
  the legacy `appearFromTime` field stays visible as the fallback. Admin/worker
  checklist POST/PUT validate day 0–6 + `HH:mm` and replace the schedule
  wholesale (soft-deleting the old rows).
- **Task groups + bulk NOT_REQUIRED (#104).** `ChecklistTask.groupLabel`
  (`String?`) is a **checklist-scoped** free-text group ("OUTSIDE"). The same
  task can be ungrouped, or in another group, on a different list. `lib/task-groups.ts`
  (pure) owns `normaliseGroupLabel` / `parseTaskGroups` / `groupChecklistTasks`
  / `planBulkNotRequired`; `lib/task-groups.server.ts` resolves one list's group,
  re-checks every task against the same outcome policy the worker saw (due today
  or carrying a live multi-day PARTIAL, NOT REQUIRED allowed, reason requirement)
  and writes one normal `NOT_REQUIRED` `TaskCompletion` per eligible task plus
  deletes their `TaskProgress` rows in one transaction. Already-settled,
  off-schedule and policy-blocked tasks are reported as `skipped`; a required
  reason missing returns 422 and writes nothing. The worker list renders each
  group with a header and **MARK NOT REQUIRED** (confirmation popup required),
  and both checklist editors have a per-task `GROUP` input. `taskGroups` is an
  additive checklist POST/PUT field (`{taskId: label|null}`); GETs return
  `groupLabel` per task. Single-task undo/reopen stays per task (#87); a bulk
  group reopens together (#125). Route:
  `POST /api/worker/checklists/[id]/not-required`.
- **Group reopen (#125).** `TaskCompletion.groupActionId String?` carries one
  UUID per bulk MARK NOT REQUIRED action. `POST
  /api/worker/checklists/[id]/not-required/reopen` soft-deletes that group's
  **today**, live, stamped `NOT_REQUIRED` rows (the usual undo stamp; the reason
  is kept for audit) and reports `reopened` + `untouched`, so a fully settled
  group keeps its **`REOPEN GROUP (n)`** action. Pure `isBulkSettled` /
  `planGroupReopen` in `lib/task-groups.ts`; additive `db push`, no backfill;
  help `tasks-groups` updated.
- **Per-staff outcome reason policy (#126).** `OutcomeReasonPolicy { INHERIT,
  REQUIRE, WAIVE }` + `Staff.outcomeReasonPolicy @default(INHERIT)` are applied
  **last** in the shared outcome resolver (`lib/task-outcomes.ts`). `REQUIRE`
  makes a non-DONE reason mandatory (`reasonSource: 'STAFF'`); `WAIVE` clears a
  list requirement but **never** an explicit `overrideOutcomes +
  requireOutcomeReason` task rule. The Staff form edits the setting, and the
  worker shows a hint when the requirement is staff-driven. Additive `db push`,
  no backfill.
- **Event-linked lists (Phase 3 of #68).** `ChecklistEvent` links a list to one
  or more `CalendarEvent` rows (`@@unique([checklistId, calendarEventId])`,
  soft-deleted wholesale on replace; the unique key spans deleted rows, so a
  re-selected event revives its link instead of failing). A linked list opens
  across each event's date/window (`startsAt`–`endsAt`, all-day = whole day,
  multi-day = each covered date, no end = end of day) and closes when no linked
  event is active — unless `activatedOn` force-opens it or a custom schedule
  window also opens it. Event times follow the existing venue-local wall-clock
  convention (UTC parts, as `event-roster`/`manual-event` do). Soft-deleted
  events are closed (CalendarEvent has no cancelled flag; the pure helper also
  accepts `cancelled` for future callers). `lib/checklist-activation.ts` gains
  `isEventActive` / `eventWindowOnDay` / `hasActiveEvent` / `summariseCalendarEvent`
  and `isChecklistOpen` / `describeNextOpen` take the linked events, so the
  worker verdict, `task-outcomes` policy and both list editors agree.
  `lib/checklist-events.server.ts` validates venue scope and performs the
  replace. Both checklist route sets accept `eventIds` (omitted = leave links
  untouched, empty array = clear) and return `events` on GET; the pickers load
  options from `GET /api/admin/calendar-events` / `GET /api/worker/calendar-events`
  and cards show an `EVENT: <title>` badge.
- **Printable PDF export.** A `⬇ PDF` button in the Tasks page header opens a
  modal listing every checklist; each row's DOWNLOAD hits
  `GET /api/admin/checklists/[id]/pdf` (session auth, MANAGER scoped to own
  venue) which renders a printable A4 checkbox list via
  `lib/checklist-pdf.ts` (pure, jspdf — same pattern as `gift-card-pdf.ts`):
  venue + checklist name header, description, "FROM HH:mm" line, blank
  DATE/STAFF fill-in lines, then numbered tasks with drawn checkbox squares
  (helvetica can't render `☐`, so boxes are rects), multi-page aware with
  page-numbered footer. Live task data, so a task edit is current in the PDF.
- **Checklist embedded in guides (legacy training only).** `TrainingStep.linkedChecklistId`
  let a legacy training/SOP step embed a whole checklist; the guide reader shows
  live task titles as an in-session tick-off list. Legacy — the Training UI is
  gone and the guide system owns this now.
- **Re-train on significant change (tasks).** `Task.version` /
  `TrainingModule.version` bump when a save includes `requireRetrain: true` (the
  "Require re-training" toggle on the Task edit form, with an optional
  `changeSummary`). `lib/retrain.ts:postRetrainNotice` then auto-creates a
  must-acknowledge `Notice` (priority IMPORTANT, pinned) targeted at the item's
  department (null = whole venue) — `NoticeAudience` mirrors the guide
  audiences. **Guides no longer use this flag**: a save that changes significant
  content prompts SCHEDULE RETRAINING instead (see "Guide warnings + retraining
  (#130)"), only ADMIN/MANAGER can schedule, a DRAFT bumps the version but
  posts nothing until PUBLISHED, and the audience is resolved per person. Staff
  acknowledge via the existing `/w/notices` GOT IT flow; managers track acks on
  `/admin/notices`. Reuses notice/ack infra - no new worker screen. Best-effort
  (never blocks the save).
- **Task filter "NOT IN THIS LIST".** When creating or editing a checklist, a
  dynamic `'notinthis'` usage filter appears showing all tasks except the LIVE
  `clSelected` set — allowing tasks already used elsewhere to be added, and
  removing a just-dropped task from the left list immediately. Defaults to
  `'notinthis'` when opening the editor and resets to `nolist` on close/save.
- **One-day activation + audiences.** `Checklist.activatedOn` (venue-local date)
  is set by ACTIVATE NOW (`POST /api/admin/checklists/[id]/activate`) — the list
  shows for the rest of the local day then self-expires (no cron; next day
  doesn't match). `ChecklistAudience` rows (DEPARTMENT/SECTION/POSITION) scope a
  list; a list with no audiences keeps the legacy department scoping. The
  gated-lists panel with ACTIVATE/DEACTIVATE lives on the Execution → TASKS page.
  Note: the audience editor is API + resolver only — not surfaced in the UI yet.
- **Multi-day (side work) lists.** `Checklist.multiDay` (default false) marks a
  list whose tasks run over several days; its PARTIALs stay live until a terminal
  outcome (see "Carry-over details"). Toggled in both list editors; see issue #94.

### Linked subtasks (Phase 4 of #68, built 2026-11)

`Task.parentTaskId` + `subtaskOrder` (`@relation("TaskSubtasks")`, `@@index([parentTaskId])`)
lets one task be extended into linked children (the newspaper requirement: grab them
on one list, throw them away on another). **Max depth 1** — a task with a parent can
never be given a parent, and a task with children cannot become a subtask. Self-parent
and cross-venue parents are rejected. The parent stays a **normal completable task**;
parent and children keep independent `TaskCompletion` / `TaskProgress` rows and each
child can sit in any checklist independently. `lib/task-subtasks.ts` (pure, client-safe)
holds `validateParentTask`, `availableParentTasks`, `orderTasksWithChildren` and
`subtasksOutsideList`; `lib/task-subtasks.server.ts` does the Prisma lookups
(`parentLinkError`, `nextSubtaskOrder`, `hasLiveSubtasks`, `softDeleteTask`).

**Delete rule.** Soft-deleting a parent first clears its children's `parentTaskId`
(they stay usable as top-level tasks), then soft-deletes the parent. Deleting a child
only soft-deletes that child. Never hard-delete.

**API.** Admin/worker task `POST`/`PUT` accept `parentTaskId` (validated, order
computed); the admin task GET, worker task GET (including `?edit=1`) return
`parentTaskId`, `parentTitle`, `subtaskOrder` and `subtasks` (id/title/isActive plus
completion state where cheap). The admin DELETE uses `softDeleteTask(id, true)`; the
worker DELETE uses `softDeleteTask(id)`.

**UI.** Both task forms (`TasksClient`, `TaskEditModal`, worker task modal) have a
**PARENT TASK** picker and **+ ADD SUBTASK** (creates a child prefilled with the
parent's department/section/schedule/completion type, then opens it for editing), and
link to edit existing children. The admin task list indents children under their parent
with a collapse toggle. The worker list indents a child when the parent is in the same
open list; otherwise the child shows `PART OF <PARENT>` and the parent shows
`SUBTASKS IN OTHER LISTS`. A child in a closed list is never duplicated.

### Task item links + rich descriptions (built 2026-11)

`Task.linkedItemId` (previously only used by H&S READING tasks) is now exposed
on every task. The admin Tasks page and `TaskEditModal` have a searchable item
picker, and the worker task card/detail show the item plus its
`ItemStorageLocation` path (e.g. `BAR → UNDER SINK · TOP SHELF`).
`GET /api/admin/tasks/item-options?venueId=` is a narrow `execution.tasks.view`
endpoint (active items for one venue only). `Task.description` is now sanitised
rich text (`lib/rich-text.ts`), so bullet lists work in all four task editors
(admin `TasksClient`, `TaskEditModal`, `ComplianceTasksClient`, worker task
modal); existing plain-text rows remain valid. The formatter lives in the pure
`lib/item-location.ts`, and reads are re-sanitised on render.

### Section ecosystem (Phases A–D, built)
A layer between department and the work, plus a follow-up trigger loop. The
legacy `TrainingModule`-based "Resources/Competency" pieces below are
**superseded by Guides** (see "Playbook Guides") — the models survive only so
old deployments can migrate.

- **Sections** — `Section` (under `Department`; denormalised `venueId`). `Task.sectionId`
  + `TaskSection` (a task can cover several sections; a section implies its
  department — enforced in the task API). `Staff ⇄ Section` many-to-many
  (`StaffSection`). CRUD at `/admin/sections` (also embedded, venue-scoped, in
  Settings → VENUE SETUP via `SectionsClient` with a `scopeVenueId`); section
  pickers on the Task and Staff forms; rendered on the structure tree.
- **Legacy resources** — `TrainingModule.kind` (`ResourceKind`: TRAINING | SOP | FAQ | HOWTO),
  `ResourceSection`, `ResourceLink`. Authored on the old Training page — the
  guide system now owns all of this.
- **Competency** — `TaskGuide.isRequiredForCompetency` replaces
  `TaskRequiredTraining` for new work (the old model is still honoured by
  `lib/followups.ts`).
- **Triggers** — `FollowUp` (`FollowUpKind` MISSED | UNTRAINED | INCORRECT,
  `FollowUpStatus`, `@@unique([venueId, staffId, kind, taskId, dueDate])` for
  idempotency). `lib/followups.ts`: `checkUntrainedOnCompletion` (called from the
  worker complete route) raises UNTRAINED at completion; `generateVenueFollowUps`
  (run on the Follow-ups page load + RE-SCAN) raises MISSED for assigned tasks with
  required training and auto-assigns that training. Surface: `/admin/execution?tab=followups`
  (`GET /api/admin/followups?generate=1`, `PATCH …/[id]` resolve|signoff). In-app
  only for now (push/WhatsApp later).

## KEY ARCHITECTURAL DECISIONS

### Dual auth system
- **Admin**: NextAuth.js with Credentials provider — creates a JWT session cookie (`next-auth.session-token`). Suitable for desktop, supports 8-hour sessions.
- **Worker**: Custom JWT in an HTTP-only cookie (`hospo-worker-session`). Minimal — just stores staffId, venueId, and expiry. The idle timeout is **per venue** (`Venue.workerSessionTimeoutMinutes`, clamp 5–480; null/0 falls back to `WORKER_SESSION_EXPIRY_MINUTES`). An active phone slides the session forward: `WorkerSessionGuard` (mounted in `app/w/(authenticated)/layout.tsx`) owns the single idle timer in the top window, reports activity from embedded iframes via `worker-activity` messages, and calls `POST /api/worker/session/refresh` (throttled to once per max(60s, timeout/3)). On idle it calls `/api/worker/logout` and redirects to `/w/login`; it never clears the admin NextAuth cookie unless the user explicitly signs out.

**Worker session routes:**
| Route | Methods | Purpose |
|-------|---------|---------|
| `/api/worker/session` | GET | `{ timeoutMinutes, expiresAt, refreshAfterMs }` for the guard |
| `/api/worker/session/refresh` | POST | Re-mint the current worker JWT/cookie with a fresh expiry (server-side throttled; 401 if the venue is disabled) |

### Route structure
- Admin routes live under `app/admin/(protected)/` — the inner route group applies the auth layout without affecting URL structure.
- Worker routes live under `app/w/(authenticated)/` — same pattern.
- The **landing page (`/`)** is a split screen: the left panel links to the worker area (`/w/login`); the right panel is the admin email/password login (inline `signIn`). There is **no separate `/admin/login` page** — the old one was removed and its login form now lives on `/`. NextAuth `signIn` page, the middleware guard on `/admin/*`, the protected admin layout, and the AdminNav sign-out all redirect to `/`. The worker venue picker also has an "ADMIN PANEL" box that links back to `/`.
- Worker login (`/w/login`) is outside the authenticated group so it doesn't inherit the auth check.

### Soft deletes everywhere
Every model has `deletedAt DateTime?`. Set `deletedAt: new Date()` to delete. Never use Prisma `delete()`. Always add `where: { deletedAt: null }` to all queries.

### ALL CAPS convention
Task titles, venue names, department names, and staff names are stored in UPPERCASE. Apply `.toUpperCase().trim()` before every insert/update.

### Permissions (restricted managers + staff grants)
`lib/permissions/registry.ts` defines `PERMISSION_TREE` — 14 areas (dashboard,
calendar, ops, bookings, orders, customers, events, team, execution, training,
compliance, performance, floorplans, notices) → sub-areas → function keys, plus
5 presets (OWNER / BAR / KITCHEN / FOH / H&S). `lib/permissions.ts` provides
`resolveAccess`, `staffHasPermission`, `canAccess` (venue via the
`admin-active-venue` cookie), `guardAccess` (403) and `sessionGrantedAreas`
(nav gating). Admin API routes call `guardAccess(session, req, 'key')`.

Grants live in `StaffPermission` (staffId + venueId + permissionKey) and only
matter when `Staff.restricted = true` — an unrestricted MANAGER keeps legacy
full access; ADMIN always bypasses. `StaffAccessDrawer` (admin-only, on the
Team → STAFF tab) edits grants per venue, with an **APPLY ROLE DEFAULTS** button
that copies `PositionPermission` defaults. Granting any function implies its
sub-area `view` (`completeGrantSet`).

### Venue sharing (multi-venue)

Per-venue opt-in via `Venue.sharingEnabled`. When enabled for a venue:

| Feature | Model | Behaviour |
|---|---|---|
| Staff multi-venue | `StaffVenue` (staffId, venueId, @@unique) | Staff can work at multiple venues. `auth.ts` loads all venue IDs into `availableVenueIds` in the JWT. `VenueSwitcher` shows a dropdown for multi-venue managers. Worker login checks both `staff.venueId` and `StaffVenue`. |
| WooCommerce source | `Venue.sharedWooVenueId` (self-FK) | A venue can point to another venue's WooCommerce integration. `lib/woo-sync.ts`, `lib/woo-orders-sync.ts`, `lib/woo-push.ts` all call `resolveWooVenueId()` before sync/push. Settings WooCommerce GET returns the source venue's data read-only; PUT is blocked. |
| Product sharing | `MenuItemVenue` (menuItemId, venueId, priceOverride, @@unique) | Products can be shared to other venues with optional price overrides. `GET /api/admin/menu-items` returns local + shared items. `PATCH /api/admin/menu-item-venues/[id]` updates overrides. Shared items show blue `(SHARED FROM X)` badge in the menu items list. |

Key helpers in `lib/venue-scope.ts`: `getManagerVenueId(session, req)` returns the effective venue ID from the `admin-active-venue` cookie, and `getAccessibleVenueIds(session)` returns all venue IDs the user can access. The #319–#322 rework recorded below supersedes the enforcement details here: `sharingEnabled` is now a master gate and every share requires a live scope.

### Venue sharing control surface + scoped sharing (#319–#322, built 2026-12)

`Venue.sharingEnabled` is the master gate; `Venue.sharingScopes Json?` adds
per-scope switches (`staff`, `products`, `rooms`, `woo`, `ivvy`; `null` = all
scopes on, the legacy behaviour). Settings → SHARING (`VenueSharingClient`,
ADMIN + unrestricted MANAGER) lists every outgoing and incoming share
(scope × venue × count × actor × status), with per-scope toggles, revoke/mute and
the audit trail. `VenueShareEvent` is the append-only audit
(`GRANT | REVOKE | MUTE | UNMUTE | SCOPE`, plus `MASTER` for gate changes; no
`deletedAt`).

Every sharing resolver fails closed on source/target `deletedAt`/`isActive`, the
scope switch and item status. `lib/venue-sharing.ts` is the pure policy and
`lib/venue-sharing.server.ts` the DB half; `areaScopeWhereForVenue` is the only
room where-fragment and `liveProductSharesForVenue` the product read path. STAFF
shares are honoured only while the home venue still shares STAFF (worker login,
session refresh and breach pickers). Product revoke and staff removal are soft
(`MenuItemVenue.deletedAt`, `StaffVenue.deletedAt`) and revive in place; incoming
PRODUCTS/ROOMS can be muted (`AreaVenue.isActive`), while incoming STAFF/WOO/IVVY
are removed, not muted.

Shared product pricing is charged at `priceOverride ?? price` in menu lines,
order create/edit and option pricing, and BEO pricing/PDF (shared products load
into the BEO picker). Shared rooms expose occupancy only — never the owner's
staffing, contact names, feed URLs or table plan — and the worker floor plan
intentionally excludes shared rooms. iVvy sharing is settable in Settings and the
consumer must map its own rooms. Deploy: additive `db push` only
(`Venue.sharingScopes`, `VenueShareEvent`, the soft-revoke/mute columns); no
backfill. `CustomerVenue` remains unused and documented.

**Share actions require only the acting venue (#350/#352, built 2026-12).**
Incoming mute/detach needs the receiving venue and outgoing revoke needs the
source venue; the other venue is validated for existence/live state only (404
when missing or soft-deleted, while an inactive target stays revocable). Grants
are unchanged and still require both venues (`validateProductShareTargets`).
`PUT /api/admin/venue-shares` writes `sharingEnabled` only when the field is
present (`enabledProvided`), so a scopes-only save cannot disable the master
gate and never appends a `MASTER` audit row; an explicit boolean still writes
and audits. An outgoing WOO/IVVY revoke clears the receiving venue's
`sharedWooVenueId`/`sharedIvvyVenueId` only when it points at the acting venue,
and a source manager may do that without access to the target. WOO/IVVY stay
revoke-only on both sides (removed, never muted) while PRODUCTS/ROOMS remain
mute/unmute.

**Product re-share (#351, built 2026-12).** `GET /api/admin/menu-items` adds
`sharedToVenueIds` per **local** item (one batched `MenuItemVenue` query grouped
in memory; revoked rows excluded, muted rows included because they are still live
shares). `PUT /api/admin/menu-items/[id]` accepts `sharedVenueIds` as a
replace-set — omitted/null leaves shares untouched, `[]` revokes every outgoing
share, an array replaces the set — validating the whole list with
`validateProductShareTargets` **before any write**, then diffing: additions via
`grantProductShares` + a GRANT audit, removals via `applyVenueShareAction`
(`OUTGOING`/`PRODUCTS`, which now takes an optional `menuItemIds` filter so one
product's revoke cannot revoke the venue's other shares) + a REVOKE audit. A
no-op save never re-grants a live target, so it preserves a receiver's MUTE and
`priceOverride`; a revoked link revived by re-sharing also keeps the override.
`MenuItemsClient` shows the picker in edit mode (prefilled; confirm + warning on
untick), hides it for shared-incoming products and only sends `sharedVenueIds`
when the selection changed, so a failed prefill cannot send `[]`. A malformed
(non-array) list is a 400. Deploy: no schema change —
`@@unique([menuItemId, venueId])` makes revive in place safe.

Follow-ups: with PRODUCTS scope off a *partial* removal validates the whole list
and 422s (`[]` and Settings → SHARING still clean up); a phantom prefill target
(a target venue the session can no longer access) blocks a picker save with 403;
the product update lands before the share diff, so a post-validation share
failure can 4xx after the save; `menuItemIds` is ignored for non-PRODUCTS
scopes; revokes are sequential per target (no batch call).

Known follow-ups: guide PRODUCT_REFERENCE PRICE display still shows the source
price; the worker floor plan consistency item is intentionally deferred.

### Shared-room payload + blocker redaction (#353/#354, built 2026-12)

`/api/admin/areas` and `/api/admin/calendar-feeds` shape every room through
`lib/room-sharing.ts` `sharedAreaPayload`. A receiving venue gets only the
documented set — `id, name, colour, capacity, floorPlanId,
floorPlan{id,slug,name}, isActive, sortOrder, ownerVenueId, ownerVenueName,
isOwner` plus explicit `components`/`usedIn` links. Owner-only, never leaked to
a receiver: `notes`, `ivvySpaceId`, the raw `venueLinks` (replaced by
`sharedWith`), `sharedWith`, the owner venue relation, timestamps, other-target
names and the owner's `eventCount` (the key is omitted); `feedCount` fails
closed to 0. Room/link fields are picked explicitly so a future Prisma include
cannot leak through a relation. `RoomsPanel` shows `SHARED FROM
<ownerVenueName>`.

`GET /api/admin/floorplan-setups` returns `isOwner` per row and `imageUrls: []`
for a foreign plan; `RoomSetupsPanel` renders those rows read-only (EDIT SETUP
and the room link disabled). The setup PUT is plan-scoped like GET/DELETE
(`id + floorPlanId + deletedAt`) and writes `imageUrls` only when the acting
venue owns the plan — **ADMIN included** — and never returns the owner's photos
to a foreign save. A manager's home-venue plan counts as owned regardless of
the active-venue cookie (prevents a multi-venue silent no-op).
`FloorPlansClient`/`FloorPlanEditor` carry the plan's `venueId` on setup saves.
`GET /api/admin/ivvy/rooms` returns `ivvySpaceId: null` for a shared room; the
mapping stays owner-only.

Room occupancy blockers are redacted per blocker by its own venue:
`findRoomBlockers` (`lib/room-occupancy.server.ts`) keys on `blocker.venueId ===
actingVenueId` rather than the room owner, so each side reads its own booking's
contact label and never the other's (bookings via `sharedBookingContactLabel`;
event/iVvy titles stay owner-only `BLOCKED`). An omitted `actingVenueId` redacts
everything (fail closed). `RoomBlockerQuery.canViewBookings` exists (optional,
default `true`) but no call site threads the `bookings.bookings.view` grant yet.
`occupancyOverrideBlockers` snapshots are historical and never rendered.

Deferred area-link follow-up: the setup PUT still accepts a foreign plan's
`areaId`, so a foreign caller passing another venue's room id can null the
owner's room link (the panel select is disabled, the server is not denied).
Deploy: no schema change.

### Floor-plan and booking setup venue scoping (#318, built 2026-12)

Floor-plan element/section saves, setup reads/writes, booking setup ids and event
conversions resolve furniture/setup ids against the acting venue and reject a
foreign id. Bulk element saves also validate `inventoryLinks` against the acting
venue. No schema change.

### Department linking

`DepartmentLink` (fromDepartmentId, toDepartmentId, @@unique) — M:M self-referential junction on `Department`. When a department links to another:

- **Worker task list** (`/api/worker/tasks`): resolves linked departments from `DepartmentLink`, includes their tasks/checklists via `departmentId: { in: [...linkedIds] }`
- **Admin task list** (`/api/admin/tasks`): same resolution when filtering by department
- **List applicability** (`lib/checklist-applicability.server.ts`): a `ChecklistAudience` of kind `DEPARTMENT` matches the staff member's home department **and every linked department** (pure `checklistApplicabilityWhere` in `lib/checklist-applicability.ts`) — the same scope the worker task query uses. Without this, a list scoped to a linked department was hidden while its tasks still appeared, so they rendered in the worker's Department -> Section bucket instead of inside the list.
- **Department UI** (`OrganisationClient`): SearchSelect-style inline picker in the EDIT modal; selected departments appear as removable tags
- **Structure tree** (`StructureClient`): shows `→ DEPT1, DEPT2` arrows on department nodes

### Prisma client singleton
`packages/db/index.ts` exports a global singleton Prisma client to prevent connection pool exhaustion in Next.js dev (hot reload creates new instances without this pattern).

### Floor plan scale, coordinate system, and rendering
All positions and dimensions are stored in real-world centimetres. The room dimensions
(`roomWidth`, `roomDepth`) are set at plan creation. The canvas uses a **room.scale** transform
(not per-element pixel math) — elements drawn in raw cm, the container transform handles
zoom/pan via `room.scale + room.position`. ViewState `{ baseScale, ox, oy, zoom, panX, panY }`
is shared with parent via `viewRef` for coordinate conversion on drops. Grid snapping snaps to
`gridUnit` cm via `edgeSnap(v, size, unit)` (snaps to nearest grid line — left OR right edge).
The bulk element save (`PUT /api/admin/floorplan/[id]/elements`) diffs incoming IDs vs existing
DB IDs — soft-deletes removed elements, updates existing, creates new ones (all in one
transaction). The API also accepts an `inventoryLinks` array for atomic create/remove of
`ElementInventoryItem` rows, returning `{ saved: [{ id, _clientId }], deleted, zonesSaved }`
so the client maps temp IDs to real DB IDs and updates local state.

Since switching from Konva to PixiJS:
- Element drag uses **pointer-delta** (capture start pos + cumulative delta on stage move/up)
  — Konva's draggable + React caused unresolvable event target and race condition bugs.
- Full-screen via ResizeObserver (no hardcoded stageW/stageH or CANVAS_PAD).
- Canvas clamp prevents elements exiting room bounds.
- `konva` + `react-konva` have been removed from package.json.

### PixiJS canvas rendering
The floor plan canvas uses `pixi.js` v7.3.3 via a custom `FloorPlanPixiCanvas` component
(no React-Pixi wrapper — raw PIXI.Application managed in a ref). SSR is avoided by using
`next/dynamic` with `ssr: false` for both admin editor and worker view (no special SSR
handling needed — PixiJS doesn't crash on SSR, but it has no DOM node until mounted).
The `konva` and `react-konva` packages have been removed from `package.json`.
The `npm overrides` for React 18 in root `package.json` have been removed (they existed only because `react-konva@18` required React 18 while `next-auth` peer-deps allow React 19).

### Task scheduling
Tasks are filtered on-demand (no generation table). `lib/scheduling.ts`
`isTaskDueOnDate(task, date)` is the single source of truth, used by the worker
task list, the dashboard, and the overdue engine:
- `DAILY`: always due
- `WEEKLY`: due if `scheduleDays` contains the date's day-of-week (0=Sun)
- `MONTHLY`: due if the date matches `monthlyOption` (FIRST_DAY / LAST_DAY /
  FIFTEENTH / FIRST_WEEKDAY / LAST_WEEKDAY / FIRST_MONDAY / LAST_FRIDAY /
  SPECIFIC_DAY+`monthlyDay`) AND, when `intervalMonths` > 1, the month is on the
  every-N cadence anchored on `createdAt`'s month.
- `CUSTOM`: due if the `customCron` expression fires on that date (evaluated
  with `cron-parser`, day-granular)

`describeSchedule(task)` (also in `lib/scheduling.ts`) renders the human label
shown on each task — e.g. "MON, WED, FRI" or "EVERY 3 MONTHS · END OF MONTH".
`MONTHLY_OPTIONS` is the option list for the task form. Routes that evaluate
due-dates must select the monthly fields + `createdAt` (worker/overdue/dashboard
use full task objects; calendar + `lib/followups.ts` select them explicitly).

**Per-venue timezone:** "today" is computed in each venue's own timezone via
`getTodayDate(venue.timezone)` (set on the venue, default `Pacific/Auckland`).
This is used by the worker task list, the worker completion stamp
(`scheduledDate`), the dashboard, and the overdue engine — so a venue's daily
tasks reset at its local midnight, not UTC. `getTodayDate(tz)` returns the
venue-local calendar day anchored to UTC midnight; `formatDateKey` and
`isTaskDueOnDate` both work in UTC on that value, so storage, matching, and
weekday/cron evaluation stay consistent regardless of the server's own tz.

### Overdue / missed tasks
`/api/admin/overdue?days=N` computes, for each active task across the last N days
(excluding today), whether it was due (via `isTaskDueOnDate`) but has no
`TaskCompletion` for that date — gated by the task's `createdAt` so new tasks
aren't flagged retroactively. Surfaced on the dashboard as "MISSED — LAST 7 DAYS".

`TaskCompletion.scheduledDate` is the **calendar date** the task was for (not when it was submitted), allowing completion tracking across timezones.

### Undoing a task completion (#87, built 2026-11)

A completion is a **shared** row (`taskId + scheduledDate`, any worker). `TaskCompletion`
now carries `deletedAt`, `undoneById`, `undoneAt` (nullable) so an accidental tick can
be retracted without losing the audit row. `DELETE /api/worker/tasks/[id]/complete`
soft-deletes **today's** active completion, records who undid it, resolves an open
`UNTRAINED` follow-up for that task/staff/day and re-runs `reconcileSectionWork`
(best-effort). Any authenticated worker in the venue may undo, mirroring "anyone can
complete". Historical retraction is out of scope.

Every live `TaskCompletion` read filters `deletedAt: null` — worker list/rollover/subtasks,
the complete route's duplicate check, dashboard, review, overdue, reports
(`lib/report-filters.ts`), compliance summary, `followups`, and pathway progress. The
worker payload gains `canUndo: true` for today's active completion. `/w/tasks` keeps
**settled tasks inside their list at the bottom** (outcome badge + `UNTICK` for DONE /
`REOPEN` for non-DONE) instead of separate global COMPLETED/HANDLED sections; an all-done
day shows a banner above the list, never a full-page replacement.

### Shared floor task list (worker view)
The worker task view (`/w/tasks`, `WorkerTasksClient`) shows the **whole
department's** due tasks for the day (the assignee filter was removed — everyone
on the floor sees every list), grouped by **Department → Section**. Completion is
**shared/global**: `GET /api/worker/tasks` marks a task done if *any*
`TaskCompletion` exists for that task on the venue-local day, and the complete
route blocks a second completion by checking `taskId + scheduledDate` (not
staffId). So once anyone ticks a job it's done for the team (the list shows "BY
<name>"), preventing double-ups. Personally-assigned tasks still show, tagged
`FOR <name>`, but anyone can complete them.

**Live refresh (#96 / #146, built 2026-11).** The dashboard TASKS tile and the
open `/w/tasks` list update from **server-sent events** (`GET
/api/worker/tasks/live`), so another person's change lands within ~3 s instead
of waiting for a poll. One in-memory hub per process polls a cheap venue
revision (~3 s) over `Task`, `TaskCompletion`, `TaskProgress`, `Checklist`,
`ChecklistTask`, `Department`, `Section`, `ChecklistAudience` and
`DepartmentLink`, and fans out **only** when the revision changes. Queries run
only while the venue has a subscriber; the timer stops and the venue entry is
removed when the last phone disconnects. The revision is order-independent
(the `ChecklistTask` rows are hashed because they have no timestamp). The
route is worker-session gated, Node runtime, `no-cache`, `X-Accel-Buffering:
no`, with a 15 s `: ping` heartbeat; the subscription is torn down on
`req.signal` abort and stream cancel. DB-poll based, so it works across
multiple app instances sharing one database.

The 30 s poll remains the **unconditional fallback** and still refreshes
immediately on `visibilitychange` → visible / window `focus` and (dashboard) on
returning from an iframe tile or browser back, updating in place without a
LOADING flash. Both mechanisms **pause** while a task/checklist editor, a task
completion modal or edit mode is open so an in-flight form is never clobbered.
The `EventSource` closes after three consecutive errors without an `open` and
the interval carries on. The shared hook is `lib/use-live-refresh.ts`
(`shouldPoll` + `useLiveRefresh` + optional `streamUrl`); the pure revision/hub
brain is `lib/task-live.ts` (Prisma-free) and the Prisma binding is
`lib/task-live.server.ts`.

### Task outcomes, PARTIAL carry-over & admin hierarchy (built 2026-10)

Opening a worker task now asks **what happened**, not just "Mark Done":

| Outcome | Terminal? | Counts as complete? | Behaviour |
|---|---|---|---|
| `DONE` | yes | yes | Normal completion; reading alerts + untrained follow-up apply. |
| `PARTIAL` | **no** | no | Saves/updates a `TaskProgress` row (one per task) and keeps the task on the floor across refreshes **and later days** until a terminal outcome is recorded. |
| `NOT_REQUIRED` | yes | no | Settles the day; not a completion for metrics/follow-ups. |
| `DID_NOT_COMPLETE` | yes | no | Settles the day but remains a candidate for a MISSED follow-up. |

**Hierarchy — checklist defaults, task override.** `Checklist.allowedOutcomes` /
`Checklist.requireOutcomeReason` are the defaults for every task in the list.
A task can opt in with `Task.overrideOutcomes: true` and its own
`allowedOutcomes` / `requireOutcomeReason` (an empty override array means "only
DONE"). The first **open** checklist containing the task supplies the policy,
matching how the worker groups tasks under a list; a task override always wins.
**DONE is always allowed** — resolving never removes it. The pure resolver is
`lib/task-outcomes.ts` (`normaliseOutcomes`, `resolveOutcomePolicy`,
`resolveOutcomePolicyForChecklists`, `outcomeValidationError`), shared by the
worker GET/completion routes and both admin/manager editors. Add outcomes in
`TaskOutcome` + that file; don't branch on strings in components. Checklist
applicability (department / linked department / section / position audiences)
lives in `lib/checklist-applicability.server.ts` so the worker list and the
completion endpoint resolve the same policy.

**Reason requirements are deliberately a policy, not a hard-coded rule.** The
admin toggle `requireOutcomeReason` makes a note mandatory for every non-DONE
outcome. This is the extension point for the planned **per-staff trust /
re-training / training** rules: a future resolver should combine the task/list
policy with the staff member's competency and history (e.g. a newly trained or
under-review person must give a reason or take a photo, a long-tenured trusted
person need not). Keep that decision in one resolver so follow-ups and the
worker UI cannot drift. The note is stored on the completion/progress row and is
visible in the review/report surfaces; it is the raw material for follow-up
review.

**Counting semantics.** Only `DONE` counts towards the worker progress bar and
the admin dashboard completion percentage. `NOT_REQUIRED` and
`DID_NOT_COMPLETE` settle the day but are shown separately (worker "HANDLED —
NOT DONE", review list). `DID_NOT_COMPLETE` is **not** treated as handled by
`/api/admin/overdue` or `lib/followups.ts`; `NOT_REQUIRED` is. A task with a
`TaskProgress` row is treated as in progress by follow-ups (no MISSED row while
the floor is still working on it), and pathway task nodes only count `DONE`
completions.

**Carry-over details (day-aware, #94).** `TaskProgress.taskId` is unique, so
there is one shared in-progress state per task, and `TaskProgress.progressDate`
(venue-local `@db.Date`) records the day it was reported. `lib/task-progress.ts`
is the single pure rule: a PARTIAL carries into today only when its
`progressDate` is today **or** the task sits in a multi-day list. A PARTIAL left
on a daily list therefore **resets the next venue day**; a null `progressDate`
(legacy row) is stale. The worker GET filters on `carryTaskToday`, only exposes
`inProgress` for a live row, and best-effort `deleteMany`s stale today-only
rows for the venue (never a multi-day task's row). `lib/followups.ts` treats a
partial as in-progress **per day** (multi-day always live), so yesterday's
partial no longer suppresses MISSED. A terminal outcome deletes the progress
row in the same transaction as the completion. The worker card shows
`IN PROGRESS · <name>` with the latest note; a list stays visible until every
task is **settled** (DONE / NOT_REQUIRED / DID_NOT_COMPLETE), not only DONE.

**Multi-day lists (#94).** `Checklist.multiDay` (default false) is the
SIDE WORK / MULTI-DAY flag, edited in both list editors and persisted through
the admin + worker checklist POST/PUT. When true, its tasks' PARTIALs stay live
across days until a terminal outcome.

**Finished work collapse (#95).** The worker list hides settled tasks by
default; each list (and each non-list department/section) has a
`SHOW FINISHED (n)` / `HIDE FINISHED` toggle, a fully-settled list sorts to the
bottom and stays collapsed (header/`ALL FINISHED · TAP TO VIEW` toggles it), and
#87 UNTICK/REOPEN still work once revealed. Settled cards are greyed
(`opacity-60`, `cursor-default`); status boxes are coloured — green tick (DONE),
dark box + `—` with a black strike (NOT_REQUIRED), red `✕`
(DID_NOT_COMPLETE), warning border (in progress), grey (pending). The progress
bar still counts **DONE only**.

**Completion resilience (#33).** The worker completion POST is bounded by a 20 s
`AbortController` and always resets the button; a timeout/network failure shows
`REQUEST TIMED OUT` / `COULD NOT CONNECT` with retry, and a 401 redirects to
`/w/login`. The route also dispatches `checkUntrainedOnCompletion` and
`reconcileSectionWork` fire-and-forget — their own contract is "never block the
completion", and awaiting them could hold the response open.

**Worker chrome.** The dashboard hosts worker pages in an iframe with a single
bottom "BACK TO DASHBOARD" bar. Pages with a full-screen detail view (task
modal, availability day editor, guide reader/editor, delivery/event editor) call
`useWorkerImmersive(...)`; the dashboard hides the bar while that flag is on.
The dashboard also keeps a history guard so browser back returns to
`/w/dashboard` and never drops staff out of `/w/*`. Top-left back buttons are
bordered (`border border-grey-mid`) so they read as buttons.

### Budget (Phase 4, built)
Weighted multi-category monthly budget tool with department-linked breakdowns.

**Models (4):** `BudgetPeriod` (venueId, year, month, totalBudget, dailyWeights Json), `BudgetCategory` (name, percentage, optional departmentId), `BudgetDay` (date @db.Date, isWorkingDay, label, pinnedAmount), `BudgetDayAllocation` (amount, note). Categories link to departments via `departmentId String?` with `'__venue__'` sentinel for venue-wide items. REVENUE is a special-cased category at 100% — always present, never removable. Soft-delete on BudgetPeriod and BudgetCategory.

**Math engine (`lib/budget-math.ts`):** `generateDailyBudgetsNormalized(totalBudget, categories, dailyWeights, days, existingAllocations?, pinnedAmounts?)` — normalizes the weekday weight profile against the open days, rounds per-day REVENUE to nearest $100, and applies a $100-step post-rounding correction. With a pinned-amounts map, pinned open days keep their exact amount (no rounding), are excluded from the pool, and the remainder is distributed over open/unpinned days; the $100-rounded residual is placed on the highest-weight open day, so the month lands on the nearest $100 to the total (the real difference shows as VARIANCE when pins ≤ total). Closed days are always 0.

#334 day rounding: `DAY_ROUND_TO = 100` for generated daily REVENUE and the residual; the month lands on the nearest $100 with the difference shown as VARIANCE (≤$50 plus pin cents); pins stay exact; visible BEV/REM breakdown lines stay whole-dollar + REMAINDER; existing $500 months prompt KEEP AS PINS / REGENERATE on first open; no schema/API change.

**API routes:**
- `GET /api/admin/budget?year=&month=&venueId=` — returns `{ period }` with allocations flattened, or `{ period: null, defaults: { categories } }` when empty — defaults auto-copied from most recent period WITH categories (`categories.some` filter skips empty periods). Also returns a derived, read-only `events` summary (per-day and month totals by `Area`) for the grid overlay.
- `POST /api/admin/budget` — create/upsert period + generate BudgetDay rows for all calendar days via `monthDays()`
- `PUT /api/admin/budget/[id]` — bulk save via `$transaction`: upserts categories (by id with `deletedAt` restore), updates day flags plus `label`/`pinnedAmount` (only fields present in the payload; `null` clears; a closed day forces `pinnedAmount: null`), upserts BudgetDayAllocation (by `budgetDayId_budgetCategoryId` composite key), and zeroes REVENUE allocations for closed days. Day updates are period-scoped. Sanitises `departmentId`: `'__venue__'` and `''` → `null` before DB to avoid FK constraint violations
- `DELETE /api/admin/budget/[id]` — soft-delete via `deletedAt`
- `POST /api/admin/budget/sync-breakdowns` — receives `{ venueId, sourceCategories }`, iterates all periods for venue, upserts categories by name match, soft-deletes unmatched

**Components:**
- `BudgetMonthSelector` — DateNav-styled month bar (`<< YEAR · < MONTH · THIS MONTH · MONTH > · YEAR >>`) for `/admin/budget/[year]/[month]`. The old 12-month grid landing is gone; `/admin/budget` redirects to the current month. Venue selector inline, auto-defaults to first venue for admins.
- `BudgetSetupPanel` — 2-column dashboard: left = ALLOCATION (total budget, REVENUE locked at 100%, indented breakdown rows with department Select + `VENUE` option, auto-REMAINDER read-only row, progress bar); right = DAILY WEIGHTING (MON-SUN with 100% validation bar) + SUMMARY (TARGET/ALLOCATED/VARIANCE stats + GENERATE/SAVE/DELETE buttons). `↻ SYNC BREAKDOWNS` pushes categories to all venue months. Has a top tab bar — **ALLOCATION** (this panel) / **P&L LINES** (see below).
- `BudgetLinesPanel` + `BudgetImportModal` — see "P&L budget lines" below.
- `BudgetDailyGrid` — ISO week grouping into `lg:grid-cols-2` card grid. Week headers show date range + summed total. Each day has a CLOSED toggle, a free-text label, a REVENUE/pin input (`AUTO` when unpinned), and event chips by area with expandable title/time/pax; a month area-totals strip sits above the grid. Inline read-only breakdown text `BEV: $945 | REM: $2,205`. The legacy saved-amount banner offers KEEP AS PINS / REGENERATE. State lifted to parent — edits update `allocations` → stats recompute in SUMMARY panel.
- `BudgetPageClient` — state coordinator. `dayState` is the single source for closed/label/pin meta; computes `budgetStats` from `allocations`; blocks SAVE/GENERATE while legacy differences are unresolved; manages venue selection, API load/save/delete/generate/sync flows.

### P&L budget lines (built 2026-08)

A second, independent layer on top of the %-breakdown. `BudgetLine` rows live on
`BudgetPeriod` (per-month copies — same pattern as `BudgetCategory`) with a
self-FK hierarchy (`parentId`), an optional `sectionId` (Section ecosystem —
lines roll up across the venue), and `kind: BudgetLineKind` = `GROUP | LINE | TOTAL`.
TOTAL rows never store an amount — the read path sums their LINE siblings under
the same parent (`lib/budget-lines-import.ts` `buildLineTree`).

**Excel import:** the P&L LINES tab (`BudgetLinesPanel`) imports a monthly P&L
workbook (12 month columns). The client sends the .xlsx as **base64 JSON** to
`POST /api/admin/budget-lines/import`, parsed with **`read-excel-file`** (note:
the Node entry accepts a path or Readable stream, **not** a Buffer — the route
wraps the decoded buffer in `Readable.from()`; the package ships no `types`
field, so `types/read-excel-file.d.ts` declares the minimal ambient types).
The pure parser (`parsePnlRows`, 18 Vitest tests) detects: the month header row
(JUN–MAY aliases incl. SEPT, scanned within the first 15 rows), col-A section
groups (depth 0), col-B label-only sub-groups (depth 1), data lines (depth 2),
TOTAL rows (label contains "TOTAL", case-insensitive), `%` rows (SKIP by
default), and value rows following a TOTAL become standalone computed rows
(depth 0) until the next GROUP. `assignParentIndexes` rebuilds the hierarchy
from depths (GROUP rows are the only parents); `monthYearForName` maps Jun–May
across the financial-year boundary (base year = the year of June, JAN–MAY roll
into year+1); `treeTotal` sums every LINE amount for the venue-wide figure.

The preview modal (`BudgetImportModal`) lets the admin toggle include/skip per
row, fix kind/label, and assign a section. `POST .../import/commit` creates (or
fills) a `BudgetPeriod` per month column — new periods seed `totalBudget` from
the first TOTAL row's value; months whose period **already has lines are
skipped** (re-import never duplicates) — then creates all lines with hierarchy
in one transaction. `budget-lines-import.test.ts` (18) mirrors the real Eatery
workbook layout; verified against the actual `mock_data/Eatery.xlsx`.

**API routes:**
| Route | Methods | Purpose |
|-------|---------|---------|
| `/api/admin/budget-lines` | GET, POST | Period's lines + venue sections / add a line (upserts period) |
| `/api/admin/budget-lines/[id]` | PUT, DELETE | Edit name/kind/section/parent/amount; soft-delete the whole subtree |
| `/api/admin/budget-lines/import` | POST | base64 xlsx + venueId + year → parse preview (no writes) |
| `/api/admin/budget-lines/import/commit` | POST | Preview selections → create periods + lines (transaction) |

### Budget closed days, pins, labels + event overlay (#295, built 2026-12)

`BudgetDay.isWorkingDay` is now editable from the grid: a per-day **CLOSED** toggle (persisted; reopening returns the day to automatic). Closed days hold $0 and their weight leaves the pool, so the month's share is re-spread across the open days by weekday weight. `BudgetDay.label String?` stores a free-text day label (trimmed, uppercased, 80 chars; e.g. `CHRISTMAS DAY — CLOSED`), kept when a day is closed.

`BudgetDay.pinnedAmount Float?` is a custom day amount: null = automatic, a number = pinned. Pins keep their exact amount (including cents; never rounded) and are excluded from the pool; `remaining = max(0, totalBudget − Σpins)` is distributed over open, unpinned days. Pins survive GENERATE GRID and SAVE; clearing the field unpins. The generator places the $100-rounded residual so the month lands on the nearest $100 to the target when pins ≤ total (the difference shows as VARIANCE); pins > total give unpinned days 0 and a positive (overspend) variance, never a silent scale-down. Closed days clear their pin. The legacy no-pin path keeps its $100-step top-up.

`GET /api/admin/budget` adds the derived, read-only `events` summary (per-day and month totals by `Area`, via `lib/budget-events.ts` + `CalendarEvent`). It reuses the roster's `resolveAreaForEvent`/`eventDayKeysInRange`, scopes shared rooms with `areaWhereForVenues`, treats an all-day end as exclusive, clips multi-day events to the month, and puts unresolved areas in `OTHER`. The grid shows per-day chips (`2× BAR · 1× RESTAURANT`) with expandable title/time/pax and month totals. No writes to events/areas.

`PUT /api/admin/budget/[id]` accepts `days[].label` and `days[].pinnedAmount`; omitted fields are left untouched (an older client sending only `{ id, isWorkingDay }` cannot wipe them), `null` clears, a closed day forces `pinnedAmount: null`, day updates are period-scoped, and closed-day REVENUE allocations are zeroed after the allocation pass. Guards stay `performance.budget.view|edit`.

**Legacy amounts (`lib/budget-legacy.ts`).** A month saved under the old grid may hold hand-edited REVENUE amounts. On load, open/unpinned days whose stored amount differs from the regenerated amount (> $0.005) raise a banner with **KEEP AS PINS** (persists those exact amounts as pins) or **REGENERATE** (overwrites with the weight result). SAVE and GENERATE are blocked until a choice; the chosen result is persisted immediately. Months saved by the new grid never prompt.

**Deploy:** additive `db push` only (`BudgetDay.label`, `BudgetDay.pinnedAmount`), no backfill. Tests: `budget-math`, `budget-events`, `budget-legacy`, both budget route tests, `BudgetDailyGrid`, `BudgetPageClient`.


_The old `TaskTemplate` copy-based templates section is retired from the UI —
`/admin/templates` redirects to Execution → TASKS, which manages live
`Checklist` references instead. The `TaskTemplate` + `TaskTemplateItem` models
still exist for backup compatibility, and applying a template
(`POST /api/admin/templates/[id]/apply`) bulk-creates `Task` rows in a chosen
department, skipping duplicates. `POST /api/admin/templates/from-department`
snapshots a department's active tasks into a new template._

## 2026-12-15/16 SWIFTPOS + DASHBOARD + CUSTOMERS BATCH (PR #377–#394)

Sixteen PRs merged between #377 and #394 (2026-12-15/16). Everything is
additive; deploy is `prisma db push` plus the new idempotent boot backfill
`db:migrate-booking-customers` unless stated otherwise. No SwiftPOS writes and
no stock posting anywhere in the batch.

### SwiftPOS transport + onboarding (#221, #308, #314 — PR #377)

**Tailscale is the documented private transport** — HHH + venue nodes on one
dedicated/tagged tailnet → venue-side API-only nginx filter (only `^/api/`, `/`
→ 404, bound to `<tailnet-ip>:8081`) → SwiftDOSnet with `authMode: token`. GUI
on loopback, `ALLOW_LAN_CONTROL=0`; Windows Firewall allows inbound TCP
`<filter-port>` from `100.64.0.0/10`; no public inbound. Direct LAN preferred,
DERP relay still E2E encrypted (coordination sees metadata only; Headscale is
the self-hosted option). SSH reverse tunnel + HHH proxy and WireGuard hub/spoke
are fallbacks only. **Cloudflare stays prohibited** (edge TLS can see the bearer
token and payload). The joint **Stage 2 smoke test passed 2026-12-09** over
Tailscale (identity `OK`/`token`, no-token 401, read token 403 on `/api/settings`,
health fresh, sales/staff/menu-links/dockets answered, `/` → 404, failure/
recovery): **#221, #308 and #314 are closed** and PR 4's WireGuard/SSH design is
superseded by the `SOP-SWIFTPOS.md` §8 Tailscale onboarding + API-only filter
runbook. Vendor USB kit/wizard work stays at Smartcile/SwiftDOSnet#42 / #61 /
#62. Only code change: the Settings → SWIFT POS base-URL link
(`TAILSCALE ONBOARDING + API-ONLY FILTER - SEE SOP-SWIFTPOS.MD SECTION 8`,
`target="_blank"`), tested.

### Shared dashboard refresh coordinator + server TTL cache (#374 — PR #378)

**`lib/dashboard-refresh.ts` (pure):** `LOCAL_REFRESH_INTERVAL_MS = 60_000`;
SwiftPOS default 5 min, `clampSwiftPosRefreshMinutes` (1–60 read clamp),
`swiftPosRefreshIntervalMs`, `parseSwiftPosRefreshMinutes` (blank → 5, whole
1–60, else 422 message), `resolveRefreshIntervals`, `isLiveSource`,
`fastestRefreshIntervalMs` (tick = shortest live interval), `selectDueSources`
(one-shots never due; backwards clock never due), `formatLastUpdated`, and
`sourceSuccess`/`sourceFailure`.

**`lib/use-dashboard-refresh.ts`:** one `useDashboardRefresh` coordinator for
every dashboard source — settle-anchored recursive `setTimeout`; hidden tab
stops the timer (`shouldPoll`), visibility/focus refresh only due sources;
`blockInitialPaint: false` launches slow vendor sources in parallel without
holding first paint or stretching the blocking cadence; manual `refreshAll()`
force-refreshes every live source (aborts in-flight, passes `{ force: true }` →
`?refresh=1`); one-shot sources (`intervalMs: null`, layout) load once and are
never polled/refreshed; per-source `AbortController` + sequence guard drops
stale/aborted responses, unmount aborts; a failure keeps last-good data + error
(`REFRESH FAILED — SHOWING HH:mm DATA`); slower vendor widgets stamp their own
LAST UPDATED while the header follows `fastestRefreshIntervalMs`.

**`lib/server-ttl-cache.ts` (pure):** bounded in-memory `createTtlCache`
(default 200, oldest evicted); `normaliseCacheQuery` (lowercase keys, trim,
drop empty + `refresh`, code-point sort); `buildCacheKey`
(`scope|venueId|query|fingerprint`); single-flight `getOrLoad`; success-only
(or `cacheIf`); `force` skips a hit but stores; TTL ≤ 0 not stored;
generation-guarded `clear()` blocks pre-clear in-flight repopulation;
injectable clock; `delete`/`size`.

**`lib/swiftpos-route-cache.server.ts`:** `swiftPosSalesCache` 60 s,
`swiftPosCoversCache` 60 s, `swiftPosDocketsCache` 4 s,
`swiftPosDocketsHealthCache` 10 s, `swiftPosLiveStaffCache` 60 s, plus
`resetSwiftPosRouteCaches()`. Keys include resolved venue + normalised query +
`swiftPosConnectionFingerprint` (`lib/swiftpos-auth.server.ts`: base URL + auth
mode + SHA-256 token prefix, **never the raw token**). Routes run the identity
guard **before** the cache and add `fetchedAt` (original vendor read time) +
`cached`; `?refresh=1` bypasses. Per app instance only (no Redis/new table).
Wired on sales + dockets, then summary / covers / live-staff / dockets health.

### SwiftPOS token rotation + docket freshness (#313, #312 — PR #380)

**Token rotation (#313).** Additive `Venue.swiftPosTokenUpdatedAt DateTime?` —
stamped only on a non-blank token write in `PUT /api/admin/venues/[id]`, cleared
on `clearSwiftPosAuthToken: true`, untouched by mode-only/blank/URL saves.
Exposed as `tokenUpdatedAt` (ISO/null, never the token) on venues GET/PUT and
health GET/POST via `swiftPosAuthStatus` / `publicSwiftPosVenue`.
`lib/swiftpos-connection.ts`: `SWIFTPOS_TOKEN_ROTATION_DAYS = 90` and
`swiftPosTokenRotationState(tokenUpdatedAt, now, thresholdDays = 90)`. Settings
→ SWIFT POS **TOKEN ROTATION** panel: `LAST UPDATED: DD-MM-YYYY (N DAYS AGO)`,
`UNKNOWN — RE-SAVE THE TOKEN TO START TRACKING` for legacy null stamps, amber
past 90 days, and the numbered `hhh-a` → `hhh-b` runbook (create `hhh-b` first;
SAVE AUTH overwrites `hhh-a`; blank keeps; confirm green/`AUTH TOKEN`; only then
remove `hhh-a` vendor-side).

**Docket freshness (#312).** Additive `Venue.swiftPosDocketRefreshSeconds Int
@default(5)` — `PUT /api/admin/venues/[id]` validates whole 5–60 via
`parseDocketRefreshSeconds` (blank/malformed 422; omission untouched), reads
clamp with `clampDocketRefreshSeconds`; `DOCKET REFRESH (S)` in Settings.
`lib/swiftpos-dockets.server.ts` `loadKitchenDockets` reuses
`swiftPosDocketsCache` (~4 s) + best-effort `/api/health` probe cache (~10 s):
success-only, single-flight, fingerprint keyed, `force` bypasses both, probe
failure → UNKNOWN and dockets still return. Route adds `fetchedAt`, `freshness`,
`refreshSeconds`, `cached` (keeps `generatedAt`/`from`/`to`/`minutes`,
`no-store`). `docketFreshness(healthBody, now)` maps **only** the vendor
`/api/health` `sources[]` `tabletracking` row (never top-level `ok`, never docket
dates): fresh/running → `LIVE`; stale or unknown+error → `STALE`; unknown
without error → `UNKNOWN`; disabled → `SNAPSHOT`; missing/health unavailable →
`UNKNOWN`. `summariseHealthProbe` persists sanitised `SwiftPosHealthDetail.sources`
(`name`, `state`, `expected`, `watermarkAt`, `finishedAt`, `lastSuccess`,
`hasError`); raw vendor `lastError` is never persisted/exported.
`KitchenDocketsClient` polls every `refreshSeconds` (default 5 s) via
`useLiveRefresh`, shows LIVE/SNAPSHOT/STALE/UNKNOWN badges + warning strip,
`UPDATED` from `fetchedAt`, manual REFRESH `?refresh=1`, keeps auth-failure
pause. Deploy: additive `prisma db push` only (two columns; no backfill).

### Dashboard live dockets + data health widgets (#372, #373 — PR #381)

Both widgets are hidden when SwiftPOS is unconfigured (`swiftPosHealth === null`
/ `dataHealth` omitted) and registered as non-blocking #374 coordinator sources
(`blockInitialPaint: false`; skip polling when unconfigured).

- **`DATA_HEALTH`** (`SWIFTPOS DATA HEALTH`, half) reads only the cached
  `Venue.swiftPosLastCheck*` snapshot via `lib/data-health.server.ts`
  `swiftPosDataHealthForVenue` — zero network in the widgets route, `null` when
  no URL, `.catch(() => null)` isolation, never token/hint/base URL/vendor
  `lastError` (`authConfigured` boolean only). `lib/data-health.ts` (pure:
  `formatVenueClock`, `parseCachedHealth`, `dataHealthView`,
  `describeCompleteness` → `PARTIAL`/`TRUNCATED`/`COMPLETE`/`LAST UPDATED`/
  `MAY BE STALE`) + shared `DataFreshness.tsx` chip row + `DataHealthWidget.tsx`
  (identity, auth, last check, per-source rows, warehouse age, settings link).
  `GET /api/admin/dashboard/widgets` adds `dataHealth` beside `swiftPosHealth`.
- **`LIVE_DOCKETS`** (`LIVE KITCHEN DOCKETS`, half) reuses guarded
  `GET /api/admin/swiftpos/dockets?minutes=60` as a coordinator source (60 s
  dashboard cadence; manual REFRESH forces `?refresh=1`; auth pause until manual
  refresh; last-good on error). `lib/live-dockets.ts` (`parseDocketsResponse`),
  `summariseDockets` / `describeDocketsFreshness` / `formatDocketAge` in
  `lib/swiftpos-dockets.ts`; `LiveDocketsWidget.tsx` shows open/lines, oldest
  ticket age (unzoned wall-clock `opened`, `addedAt` fallback), top cards,
  LIVE/SNAPSHOT/STALE/UNKNOWN + LAST FETCHED fallback, OPEN DOCKETS link.

### SwiftPOS covers report (#310 — PR #382)

Read-only consumer for SwiftDOSnet `GET /api/analytics/covers`. Pure
`lib/swiftpos-covers.ts`: `parseCoversReport`, `parseCoversQuery` /
`coversQueryError` / `buildCoversQueryParams`, `mergeCoversComparison`,
`coversUnsupportedFilterError`, types. Contract: `groupBy` ∈ `day` (default) |
`month` | `dow` | `hour` | `location` | `terminal` | `clerk`; day/month/dow
buckets use the **05:00 trading window** (hour = receipt local hour); covers
are a **receipt-header fact** (`adultCovers + childCovers`, summed once per
receipt header `SaleType = 0`; split-bill blank parts 0; takeaway/PLU 705
excluded); `coversPerReceipt`/`avgSpendPerCover` are `null` at a zero
denominator; `totals` covers the full filtered set independent of the row cap;
`truncated` only for `location`/`terminal`/`clerk` (1,000-row cap; temporal
uncapped/`false`). Strict 400s before any vendor call: unknown `groupBy`
(stricter than the vendor `day` fallback), repeated/comma filters, unsupported
`media`/`category`/`product`, invalid dates or `from > to`, single-valued
bounds (`location` 1–32767, `terminal`/`clerk` 1–2147483647, `table` 0–2147483647),
comparison pair/order/overlap/unbounded-current rules. Blank `from`/`to` →
**venue-local today**.

`lib/swiftpos-covers.server.ts` `runSwiftPosCoversReport` (reused by #371):
venue 404, not connected 400, query 400, identity 409, auth 401/403 → 502
`authFailed`, vendor 400 `{ error }` → 400, vendor 404 → 502 `COVERS REPORT NOT
AVAILABLE ON THIS SWIFTDOSNET BUILD`, other/500 → 502 (never an empty report).
`fetchCoversReport` in `lib/swiftpos.server.ts`. Route
`GET /api/admin/swiftpos/covers` — session → `ops.inventory.view` →
`resolveScopedVenueId` (MANAGER venue-locked, ADMIN accessible venue) → venue
404 → today → validate → not connected → **identity before cache** → 60 s
`swiftPosCoversCache` (`swiftpos:covers`, success-only, single-flight,
`?refresh=1`) → `no-store`; returns `{ venueId, venueName, from, to, groupBy,
filter, compare, rows, totals, comparison, truncated, durationMs, fetchedAt,
cached }`. `SwiftPosCoversPanel.tsx` (COVERS sub-tab): dates, groupBy, single
location/terminal from cached lookups, numeric clerk/table, compare range, RUN,
summary strip (`—` for null ratios), comparison block + row deltas, empty/
truncated/error states, receipt-header caveat. Settings tabs are SALES ·
COVERS · STAFF SYNC · MENU LINKS · MEMBERS. No schema change, no local writes.

### LIVE_STAFF widget — replaces LIVE_FLOOR (#369 — PR #383)

`LIVE_STAFF` (`LIVE STAFF`, full) replaces `LIVE_FLOOR` in
`lib/dashboard-widgets.ts`; `parseDashboardLayout` maps legacy `LIVE_FLOOR` →
`LIVE_STAFF` in `order` and `hidden` (`canonicalWidgetId`). `clockedIn` stays
on `/api/admin/dashboard/widgets`; the old renderer is gone.

Pure `lib/live-staff.ts` (`buildLiveStaffView`, `stripLiveStaffView`,
`parseLiveStaffResponse`, `LIVE_STAFF_LATE_GRACE_MINUTES = 10`): active clocks
(`isActive`, `clockOut: null`), paid/elapsed hours, estimated cost via
`resolveStaffRate` (StaffPosition → Position → Staff precedence; excludes
overtime/public-holiday/penal rates and an unended break — labelled not
payroll); today's PUBLISHED shifts with `LATE` (clock-in after start + 10 min),
`NO_SHOW` (no overlapping session; skipped without a roster) and `OUTSIDE
ROSTER` (half-open overlap); rostered vs actual hours/cost, variance, **SPLH =
attributed gross ÷ actual paid hours** (null at 0 hours), **labour % = actual
cost ÷ total gross**; clerk sales matched by `swiftPosId` (case-insensitive);
unlinked clerks from `/api/lookups`.

`lib/live-staff.server.ts` + `GET /api/admin/dashboard/live-staff` (session,
`no-store`, `?refresh=1`): strict `requireScopedVenueId` — ADMIN ALL VENUES gets
200 `{ needsVenue: true, code: 'VENUE_REQUIRED', error: 'SELECT A VENUE IN THE
LEFT PANEL' }`. Grants resolved server-side at the **resolved** venue via
`canAccessAtVenue` and stripped field-by-field: wage/cost/rate/variance/labour %
need `team.payroll.view`; roster `team.roster.view`; clocks `team.clocks.view`;
POS clerk sales/SPLH `ops.inventory.view`; lookups/unlinked count
`team.staff.view` (lookups fetch is independent of `ops.inventory.view`).
`totals.labourPercent` is stripped unless wages + clocks + POS + sales are all
present. `fetchClerkSales` + `parseClerkSalesReport` (`groupBy=clerk`, today)
cache ~60 s in `swiftPosLiveStaffCache` (identity before cache, failures not
cached, token never returned). Statuses (not connected/identity/auth/vendor)
never throw. `LiveStaffWidget.tsx` renders clocked-in list + flags, roster,
totals, clerk sales/SPLH, unlinked count + Settings shortcut, and plugs into
the #374 coordinator (60 s local cadence, non-blocking, manual REFRESH
`?refresh=1`). No schema change; read-only SwiftPOS GETs.

### Flaky async UI tests stabilised (#384 — PR #385)

Test-only (no product code/mocks/timers). `StaffAccessDrawer.test.tsx`,
`DeliveriesClient.test.tsx` and `ComplianceTasksClient.test.tsx` awaited
unconditional headings before mocked data loaded; each now waits on its first
data-dependent assertion (`FULL ACCESS`, `BIDFOOD` before opening the modal,
`PASS: 2/3`) and uses `findBy*` for data-dependent clicks.

### SwiftPOS staff sync automation (#311 — PR #386)

Additive schema (no backfill): `Staff.employeeNumber String?` (nullable,
non-unique; Staff form + staff create/update routes), `SwiftPosStaffSyncRun`
(venue, source `MANUAL|CRON`, status `OK|FAILED`, actor, clerk/new/renamed/
missing counts, error, `clerks Json?`, `changes Json?`, timings, soft delete),
`SwiftPosStaffLinkEvent` (venue, staff/clerk snapshots, action
`LINK|UNLINK|CREATE`, actor, `pinSet`, note, before/after JSON, timestamps, soft
delete; plain-string attribution).

Pure `lib/swiftpos-staff.ts`: `parseClerks` tolerantly reads optional `email`/
`employeeNumber`; suggestion ladder **EMAIL MATCH (HIGH) → EMPLOYEE NUMBER
MATCH (HIGH) → EXACT NAME MATCH (MEDIUM)** for active unlinked staff, one staff
per clerk, ambiguity → `AMBIGUOUS — n STAFF MATCH` + `suggestNote`;
`diffClerks` (normalised names) → baseline/added/renamed/missing;
`planBulkLinkPairs` cap `BULK_LINK_MAX = 20`; `forecastLinkPin`. Server
`lib/swiftpos-staff.server.ts`: `loadVenueClerks`, `recordStaffSyncRun`
(baseline = latest OK run; first OK run = baseline saved; **empty clerk list
over a non-empty baseline → FAILED `EMPTY CLERK LIST — BASELINE KEPT`**,
baseline untouched), `runVenueStaffSync`, `runSwiftPosStaffSyncAll` (active/
non-demo/URL venues only; per-venue isolation; same-day dedupe only blocks on
latest `OK` run; **cron never links/creates/unlinks**), `loadStaffSyncHistory`,
audited `linkClerkToStaff`/`unlinkStaff`/`createStaffFromClerk`/
`bulkLinkSuggested` (actor + timestamp; masked PIN `****`, never raw PIN). PIN
policy unchanged: never overwrite; clash links without PIN and reports.

Routes: `GET /api/admin/swiftpos/staff` adds `hasPin`, `employeeNumber`,
`lastRun`/`runs`/`recentEvents` (history still returned on lookup failure); POST
adds `REFRESH` (`team.staff.view`) and `BULK_LINK` (`team.staff.edit`,
`{ clerkIds }`, fresh server re-resolve, per-row skips, cap 20), LINK/UNLINK/
CREATE audited. `GET/POST /api/cron/swiftpos-staff` (`CRON_SECRET`,
`?force=1`); internal daily 07:00 (`SWIFTPOS_STAFF_SYNC_HOUR = 7`) snapshot
only. `SwiftPosStaffSync.tsx`: REFRESH NOW, LAST SYNC panel (source/time/status,
`NEW n · RENAMED n · NO LONGER LISTED n`, BASELINE SAVED, error), confidence
chips, LINK ALL SUGGESTED (n) modal with PIN forecast, RECENT CHANGES.
`StaffEditModal` adds EMPLOYEE NUMBER. Deploy: additive `prisma db push` only.

### SwiftPOS bulk menu-code linking + unmatched reports (#309 — PR #387)

Pure `lib/swiftpos-link-planner.ts` (re-exports `codeKey` from
`swiftpos-products.ts`): `findCodeHolder`, `codeConflictMessage`,
`planBulkLinks` (`READY|REPLACE|NOOP|CONFLICT`; issues `CODE_TAKEN` +
`CODE_REPEATED`/`ITEM_REPEATED`/`UNKNOWN_ITEM`/`BLANK_CODE`; `canApply` false
on any conflict), `suggestProductLinks` (`CODE_AS_NAME` → `NAME` → `SIMILAR`;
ambiguous ties never preselected; orphan relink candidates only when the
catalogue is not truncated), `unmatchedProductsCsv`/`orphanCodesCsv`/
`menuLinkCsvFilename`, `MAX_BULK_LINKS = 200`.

`POST /api/admin/swiftpos/menu-links/bulk` (`ops.menus.edit`, MANAGER venue
locked via `resolveScopedVenueId`): 422 malformed/empty/over-cap/blank; **409
`CODE CONFLICT` with zero writes**; otherwise one all-or-nothing `$transaction`
writing only `MenuItem.swiftPosId` (NOOP skipped; vanished row skipped, not
409); no vendor call/Woo push. The single `PUT` uses the same conflict helper
and 409 message. `SwiftPosBulkLinkModal.tsx` (search, per-row local picker,
SUGGEST MATCHES fills non-ambiguous only, ambiguous left blank, live
`N READY · M REPLACE · K CONFLICT`, APPLY disabled on conflicts, per-row 409
holder) + `SwiftPosMenuLinks.tsx` (BULK LINK, per-row `SUGGESTED` preselect
with explicit LINK, UNMATCHED SWIFT POS PRODUCTS (n) / ORPHAN CODES (n) reports
with CSV; orphan CSV disabled when truncated). `MenuItem.swiftPosId` stays
non-unique. No schema change.

### SwiftPOS product import — recipes or stock items (#379 — PR #388)

Pure `lib/swiftpos-import-planner.ts`: `suggestLocalName` (UPPERCASE
description or code fallback), `normaliseImportPrice`,
`suggestInventoryCategoryId` (exact case-insensitive category match),
`planProductImports` (target `RECIPE|STOCK`; conflicts `BLANK_CODE`,
`CODE_TAKEN`, `CODE_REPEATED`, `NAME_REPEATED`, `RECIPE_NAME_EXISTS`,
`INVENTORY_NAME_EXISTS`, `MENU_ITEM_NAME_EXISTS` with link-instead hint,
`CATEGORY_REQUIRED`, `UNKNOWN_CATEGORY`; warnings `DISCONTINUED`/`INACTIVE`;
`canApply` false on any conflict).

`POST /api/admin/swiftpos/menu-links/import`: sequential guards
`ops.menus.create` + per-target `ops.recipes.create` / `ops.inventory.create`;
strict `requireScopedVenueId`; 422 malformed/empty/over-cap
(`MAX_BULK_LINKS` = 200)/blank code/invalid target/STOCK without category;
all-or-nothing `$transaction`; **409 `IMPORT CONFLICTS`, zero writes**;
idempotent replay hits `CODE_TAKEN`; no vendor call, no Woo push. Creates a
`MenuItem` **always** (UPPERCASE name, POS price, `swiftPosId`, `recipeId`,
`isActive: true`, not on a menu, `wooProductId` null) plus for RECIPE a new
`Recipe` (`yieldQty: 1`, ensured built-in `EACH`, no lines) or for STOCK/RETAIL
a new `InventoryItem` (chosen live category, unit `EA`, `totalQty: 0`). Every
applied row also creates its linked serve (#667): RECIPE a `MADE` serve to the
recipe, STOCK/RETAIL a 1:1 `EACH` serve to the new item — the built-in `EACH`
yield unit is resolved for every applied row; `created.serves` counts all
serves and RECIPE/STOCK/RETAIL rows include `serveId`. Equipment/menu
membership is still not created. Additive GET `/api/admin/swiftpos/menu-links`
context `import: { canCreateRecipe, canCreateStock, recipes, inventoryItems,
categories }` via `canAccessAtVenue`. Extracted `lib/uom-builtins.server.ts`
(`ensureBuiltInUoms`, `resolveYieldUnit`) and
`lib/inventory-category-defaults.server.ts` (`ensureBuiltInInventoryCategories`),
shared with the uoms/categories routes; import route in `GATE_WRITE_ROUTES`.
`SwiftPosImportModal.tsx` + IMPORT action on selected unlinked rows: preview
with per-row/batch RECIPE/STOCK, required batch inventory category (prefilled
from exact name match), SHOW DISCONTINUED toggle (hidden by default), INACTIVE
warning, READY/CONFLICT strip, 409 list, reload on success. No schema change.

### Trading-day range + scheduled morning sales pull (#123 — PR #389)

Additive: `Venue.swiftPosTradingDayStart String @default("06:00")`,
`Venue.swiftPosSalesPullTime String @default("06:05")` (PUT validates HH:mm;
blank → default; malformed → 422 no write) and `SwiftPosSalesRun` (venue,
`tradingDay @db.Date`, `attempts`, `startedAt`/`finishedAt`/`durationMs`,
`calls`, complete/partial/truncated, `warnings[]`, `error`, `triggeredBy
CRON|MANUAL`, `triggeredById`, `report Json?`, soft delete; enum
`SwiftPosSalesRunStatus RUNNING|COMPLETE|PARTIAL|FAILED`; unique
`[venueId, tradingDay]` spanning soft deletes).

Pure `lib/swiftpos-trading-day.ts` (injected clock, venue-local `Intl` only):
`tradingDayKey`, `lastCompletedTradingDayKey`, `isSalesPullDue`,
`salesPullHealthWindow` (start-relative overdue/health window with 15-min
grace, wrap-safe near midnight), normalisers/resolvers, captions/date maths.
`lib/swiftpos-sales-pull.server.ts`: `runVenueSalesPull`,
`loadSwiftPosSalesRuns`, `runScheduledSalesPulls`, `swiftPosSalesHealthForVenue`.
The run row is the idempotency claim (unique insert or conditional reclaim of a
stale `RUNNING` row >30 min, max 2 attempts; manual stale retry continues at
the cap). **FAILED is never auto-retried**; manual RETRY re-runs FAILED/PARTIAL
in place, keeps the last good report on failure; cron never revives a deleted
run (manual revive clears the cached report); PARTIAL is not auto-retried
either. Gap catch-up = one missing day per venue per tick (within the last 7
trading days). Skips demo/inactive/no-URL venues, isolates per-venue errors, no
network calls when unconfigured. Shared `buildSalesReportPayload` in
`lib/swiftpos-sales.server.ts` (`drawdown: true`); 16-call cap/4-concurrency/
partial semantics unchanged; zero-sales day = COMPLETE. Sales route blank
`from`/`to` = current trading day + additive `tradingDay` metadata; explicit
dates unchanged; `?drawdown` excluded from the cache key.

`GET/POST /api/admin/swiftpos/sales/runs` (`ops.inventory.view`, MANAGER
venue-locked; POST manual retry of the last completed trading day; 409
`ALREADY PULLED`; records actor) and `GET/POST /api/cron/swiftpos-sales`
(`CRON_SECRET`, `?force=1`). Internal cron runs `runScheduledSalesPulls` every
tick, self-gated per venue from the DB by `swiftPosSalesPullTime`. Settings →
SWIFT POS → SALES adds TRADING DAY START / SALES PULL TIME editors, `BLANK
DATES = CURRENT TRADING DAY`, and the LAST PULL strip (status, trading day, age,
calls/duration, warnings, error, RETRY LAST TRADING DAY, DUE AT, expected-day
empty copy, stored report with `AS PULLED`). Dashboard ATTENTION adds DB-only
`swiftPosSalesHealth` (no network): red FAILED, amber PARTIAL/TRUNCATED/stale/
missing once overdue (15-min grace), quiet never-run, suppressed under the link
warning. Deploy: additive `prisma db push` only; no SwiftDOSnet writes/stock
posting. **Caveat:** vendor `from`/`to` are date-only and cannot re-bucket
00:00–06:00 lines (follow-up).

### iVvy booking grouping (#376 — PR #390)

Presentation-only grouping; storage stays one `CalendarEvent` per session, so
occupancy and clashes are untouched. Pure/client-safe `lib/event-groups.ts`
`groupEventsByBooking<T>(events)`: only `source === 'IVVY' && !blockout` rows
with a numeric `ivvyBookingId` merge (`ivvy-booking:<id>`); everything else
stays a singleton; ordered start → room → id; exact room+start+end duplicates
collapse with `clash` ORed; **PAX never summed**; day-sliced by callers;
singletons render the existing JSX unchanged.

`ivvyBookingId` is derived server-side from the uid contract (`bookingIdFromUid`:
`ivvy-session-<bookingId>-<sessionId>`); components never parse uid.
`/api/admin/event-roster` adds `ivvyBookingId` for own IVVY sessions **before**
`redactSharedRoomEvent`, so foreign/shared-room events stay ungrouped with no
booking metadata. `CalendarClient` month cell + grouped day-modal card (inline
session rows, room colours, times, per-room PAX, clash marker, floor-plan
selector, single BEO button) and `RosterClient` EVENTS chips use the helper;
`ivvyBookingPanel` lists distinct rooms joined with ` + `.

Sync safety net: `dedupeIvvySessions` in `lib/ivvy.ts` collapses exact booking +
space + start/end duplicates (lowest session id kept) and reports additive
`IvvySyncResult.duplicateSessions` (shown in `IvvySettingsClient` when > 0);
dropped uids are excluded from the sweep seen set so a clean sweep removes old
duplicates. Blockouts/BEO import/clash scan unchanged. No schema change; no iVvy
writes.

### SwiftPOS sales-by-location widget + refresh setting (#315 — PR #391)

Additive `Venue.swiftPosSalesRefreshMinutes Int? @default(5)` —
`parseSwiftPosRefreshMinutes` (blank → 5, integer 1–60, else 422) and read
clamp `clampSwiftPosRefreshMinutes`; `SALES REFRESH (MIN)` + SAVE SALES REFRESH
in Settings. Pure `lib/swiftpos-grouped.ts` (`parseGroupedSales` validates the
response `groupBy`, keeps vendor `totals` separate — **totals always win**, a
truncated row set is never summed into a complete total; `summariseGroupedSales`)
+ `fetchGroupedSales` in `lib/swiftpos.server.ts`. `lib/swiftpos-sales-summary.ts`
/ `.server.ts`: `parseSalesSummaryResponse`, `toggleLocationFilter`,
`selectLocationSales`, `averagePerReceipt`, `runSwiftPosLocationSales`,
`runSwiftPosHourSales`, `loadSwiftPosBudgetRevenue`.

`GET /api/admin/swiftpos/sales/summary` — session → `ops.inventory.view` →
strict `requireScopedVenueId` (ALL VENUES → 200 `{ state: 'SELECT_VENUE',
needsVenue: true, code: 'VENUE_REQUIRED', error: 'SELECT A VENUE IN THE LEFT
PANEL' }`) → `canAccessAtVenue` at the resolved venue (403 before vendor calls)
→ venue → venue-local trading day → **identity before cache** → 60 s
success-only `swiftPosSalesCache` (`?refresh=1`) → `no-store`. 200 states `OK` /
`NOT_CONFIGURED` / `SELECT_VENUE` / `AUTH_FAILED` / `ERROR`; OK payload carries
date/timezone, `fetchedAt`, `cached`, `refreshMinutes`, `rows`, `totals`,
`locationOptions` (cached lookups), `truncated`, `partial`, `complete` (+ pace
block).

`SWIFTPOS_SALES` widget (`SALES TODAY — BY LOCATION`, half,
`SwiftPosSalesWidget.tsx`): gross/net/receipts/avg, per-location rows,
client-side location chips persisted in
`Staff.dashboardLayout.settings.swiftposSales.locations` (`parseDashboardSettings`
drops unknown keys; backward-compatible `parseDashboardLayout`;
`isDefaultDashboardLayout` includes settings so a settings-only save persists),
COMPLETE/PARTIAL/TRUNCATED + LAST UPDATED via `DataFreshness`, every state
branch. Non-blocking coordinator source following `refreshMinutes`; hidden → no
polling; unconfigured gate; page adds `SWIFTPOS_SALES`/`SALES_PACE`/`COVERS` to
`unavailableWidgetIds` without `ops.inventory.view`. Deploy: additive `prisma
db push` only.

### Sales vs budget pace widget (#370 — PR #392)

Pure `lib/sales-pace.ts`: `tradingDayElapsedFraction` (24 h from trading-day
start; NZST/DST/00:00 tested), `computeSalesPace` — expected-to-date = budget ×
elapsed fraction; ±5% (`SALES_PACE_ON_TRACK_BAND_PCT = 5`) → `AHEAD`/`ON_TRACK`/
`BEHIND`; `NO_BUDGET` (no BudgetDay) / `ZERO_BUDGET` (variance = actual, no %);
elapsed 0 with actual > 0 is `AHEAD`; `buildHourlySalesSeries` (24 buckets,
current venue-local hour flagged), `parseHourBucket`, `parseSalesPacePayload`,
`SALES_PACE_ASSUMPTION`.

`?pace=1` on the sales summary adds a **separately cached** `groupBy=hour` read
(same guards, identity before cache, ~60 s, `?refresh=1` bypasses both; one half
failing → `partial: true`; hourly truncation folded into top-level
`truncated`/`complete`) and the `pace` block (hourly rows, current hour, elapsed
fraction, trading-day start, `budgetAccess`, `budget`). Budget = local
`BudgetDay` + `BudgetDayAllocation` REVENUE for the trading-day date, scoped to
the venue + live `BudgetPeriod` + live REVENUE category (closed/zero day = 0;
missing day = null), gated server-side by `canAccessAtVenue(..., 'performance.
budget.view')` (omitted without grant; gate errors degrade to null budget).
Single `now` per summary request.

`SALES_PACE` widget (`SALES VS BUDGET`, half, `SalesPaceWidget.tsx`; shares the
summary source with `SWIFTPOS_SALES`, enabled when either is visible):
budget/actual/variance/pace, hourly SVG chart with current hour highlighted,
no-budget/no-access/zero-budget/error states, stated trading-day + linear-pace
assumptions. No schema change; no SwiftPOS writes.

### Budget achievement + month-to-date on the sales vs budget widget (#442)

`BUDGET USED` renamed `BUDGET ACHIEVED` (`budgetUsedPercent` →
`budgetAchievedPercent`); the existing `computeSalesPace` variance is unchanged.
`lib/sales-pace.ts` gains `computeBudgetAchievement` (today's full-budget
achievement: budget / actual / variance / % achieved, with `NO_BUDGET` /
`ZERO_BUDGET` rules) and `monthToDateCaption`; `SalesPaceWidget` adds `TODAY
— BUDGET ACHIEVEMENT` and `MONTH TO DATE` blocks. Month-to-date budget =
live `REVENUE` allocations from the venue-local trading-day month start
(`monthStartKeyForTradingDay` — pre-06:00 on the 1st stays in the prior
month) through today (closed days $0; `loadSwiftPosBudgetMonthToDate`). MTD
actual = one additive cached (~60 s, single-flight, success-only) read-only
`GET /api/admin/analytics/sales?groupBy=day&from=<monthStart>&to=<tradingDay>`
(`runSwiftPosDaySales`), issued only when `pace=1`, the viewer has
`performance.budget.view`, and a month budget exists. Failure/drift sets
`pace.monthToDate.actualGross: null` (`salesOk: false`) and shows a local
`MONTH-TO-DATE SALES UNAVAILABLE` note without flipping the widget to PARTIAL.
`?refresh=1` bypasses all three cached reads; `parseSalesPacePayload` tolerates
an absent/malformed `monthToDate` (null). No schema change.

### Customers page on real Customer records + merge/unlink/backfill (#119 — PR #393)

**Schema (additive):** `Booking.customerId String?` + `Customer.bookings` +
`@@index([customerId])`; `CustomerMergeEvent` audit model (venue, winner/loser,
actor, snapshot, moved counts, timestamps, soft delete). `phoneKey` stays
**non-unique**: same phone = same person via the write resolver's normalised
keys; household split = UNLINK + edit phone. No auto-merge pass; no un-merge UI.

**Linking.** Pure `lib/customer-link.ts` (`isSpaceHold`, contact identities,
`hasContactIdentity`) + `lib/customer-link.server.ts` (`resolveBookingCustomerId`,
`resolveEventCustomerId`, `resolveChangedEventCustomer`). Write-time linking on
admin/public booking POST, booking PUT/restore, order→booking, Woo
order-book-table, BEO push/convert, admin/worker event POST/PUT, template apply
and enquiry create; SPACE HOLD skipped; effective-contact change guard so an
unchanged save never re-links after UNLINK; resolver failure keeps the existing
link, clears only on empty contact; explicit `customerId` venue-validated (404
`UNKNOWN CUSTOMER`). `lib/order-booking-link.ts` selects `booking.customerId`
so the CUSTOMER rank fires.

**Merge.** Pure `lib/customer-merge.ts` + `lib/customer-merge.server.ts`
`mergeCustomers`: same-venue only, explicit venue, one transaction re-pointing
WooOrder/Event/Booking/CustomerMembership (soft-deleted rows included), dropping
loser CustomerVenue rows, clearing loser keys before filling blank winner
fields, hiding loser, writing `CustomerMergeEvent`. Soft delete clears
`emailKey` (unique `[venueId, emailKey]` spans deleted rows); restore re-derives
keys and 409s on email conflict; PUT rejects non-string/null name (422).

**Boot backfill.** `packages/db/prisma/booking-customer-migration.ts` (planner)
+ `migrate-booking-customers.ts` (`db:migrate-booking-customers`), wired in
`docker-entrypoint.sh` after `db push` before seed (non-fatal, idempotent):
oldest-first, NULL-only conditional updates, skips SPACE HOLD, email → phone →
exact name only when no email/phone, creates one Customer per distinct unmatched
contact, also links `Event.customerId`; logs counts.

**Routes** (guards `customers.customers.view` / `.edit`, MANAGER venue-locked,
ALL VENUES limited to accessible venues): `GET /api/admin/customers` (real list
+ batched counts bookings/orders/events/memberships, last activity, membership
names, search raw/normalised, `showHidden`, `canEdit`, 500 cap + `truncated`,
UNLINKED BOOKINGS groups cap 200, SPACE HOLD excluded); `GET/PUT/DELETE
/api/admin/customers/[id]` (timeline 100/kind; edit re-derives keys, 409 email
conflict; hide clears `emailKey`); `POST /api/admin/customers/[id]/restore`;
`PATCH /api/admin/customers/[id]/links` (UNLINK
booking/order/event/membership); `POST /api/admin/customers/merge` (same-venue,
403 cross-venue, 409 hidden); `POST /api/admin/customers/link-bookings`
(`bookingIds`, optional `customerId` or `createNew: true`, cap 200).

**UI.** `CustomersClient.tsx` rewritten (real customers + UNLINKED BOOKINGS
LINK/CREATE); `CustomerDrawer` unified timeline + edit + MERGE INTO… confirm +
per-record UNLINK + HIDE/RESTORE + contact-search fallback;
`BookingClient`/`OrderDetailDrawer` pass `customerId` (`projectOrders` too);
sub-tab label `CUSTOMERS` (id stays `bookings`); `NAVIGATION.md` + help
`customer-databases` updated. Deploy: additive `prisma db push` + the idempotent
boot migration.

### Covers vs bookings dashboard widget (#371 — PR #394)

Pure `lib/covers-vs-bookings.ts`: `buildCoversOverview`, `spendPerCover` (null
at 0 covers), `walkInDifference` (signed, never clamped), `bookedPaxBookingWhere`
(excludes CANCELLED/NO_SHOW and `source: 'EVENT'`), `bookedPaxEventWhere`
(CONFIRMED/IN_PROGRESS/COMPLETED only), `sumBookedPax`, `parseCoversResponse`
(200 states `OK`/`SELECT_VENUE`/`NOT_CONFIGURED`/`AUTH_FAILED`/`ERROR`; 401/403
→ `NO_ACCESS`; malformed OK → `ERROR`; `refreshMinutes` default 5).

`GET /api/admin/dashboard/covers` — session → `ops.inventory.view` → strict
`requireScopedVenueId` (ALL VENUES → 200 `{ state: 'SELECT_VENUE', needsVenue:
true, code: 'VENUE_REQUIRED' }`) → `canAccessAtVenue` at resolved venue →
venue-local trading day → **identity before cache** → reuses
`runSwiftPosCoversReport` + the **same** `swiftPosCoversCache` key/conventions
(`swiftpos:covers`, ~60 s, success-only, single-flight, `?refresh=1`). Local
booked pax read failure degrades to `bookedPax: null, partial: true`; vendor
failures are 502 `{ state: 'ERROR' }`, auth failure 200 `{ state: 'AUTH_FAILED'
}` — never fake empty numbers; `no-store`; no token/base-URL leak.

`COVERS` widget (`COVERS VS BOOKINGS`, half, after `SALES_PACE`,
`CoversWidget.tsx`): booked pax, POS covers, signed walk-ins (warning tone when
negative), receipts, spend/cover (`—` when null), shared `DataFreshness` /
`describeCompleteness` chip (COMPLETE/PARTIAL/TRUNCATED + LAST UPDATED),
counter/takeaway-only state, booked-pax caption, SELECT A VENUE / not
configured / NO ACCESS / error states. Non-blocking coordinator source on the
venue `refreshMinutes` cadence; hidden → no polling (`coversHiddenRef` updated
on render + layout hidden gate waits for the layout before fetching); manual
REFRESH `?refresh=1`; last-good on failure; unconfigured gate. Page adds
`COVERS` to `unavailableWidgetIds` without `ops.inventory.view`. No schema
change, no SwiftPOS writes, no new env var.

### Batch follow-ups (2026-12)

- Vendor `from`/`to` are date-only and cannot re-bucket 00:00–06:00 lines; the
  trading-day boundary needs a #221 smoke-test/vendor check.
- `FtpSettingsClient.test.tsx` and other async UI tests may share the
  `findBy`-on-unconditional-heading pattern #384 fixed (only three suites).
- The `LIVE_DOCKETS` coordinator source polls on the dashboard's 60 s cadence
  while `KitchenDocketsClient` polls at the 5 s docket setting.
- The customers backfill also creates Customers for soft-deleted booking/event
  contacts (idempotent; revisit if the directory gets noisy).
- Vendor USB kit/wizard work is still tracked at Smartcile/SwiftDOSnet#42 /
  #61 / #62.

## NAMING CONVENTIONS

- All primary keys: UUID `@default(uuid())`
- All tables: `createdAt`, `updatedAt`, `deletedAt` (soft delete)
- Enums: `SCREAMING_SNAKE_CASE`
- Task titles, venue/department names: stored and displayed in `UPPERCASE`
- UI labels, nav items, buttons: `text-transform: uppercase` via Tailwind/CSS
- API routes: `/api/admin/*` (admin) and `/api/worker/*` (worker)
- Components: `PascalCase.tsx`
- Client components: always marked `'use client'`

## SEED DATA CONVENTIONS

When modifying the seed file (`packages/db/prisma/seed.ts`), follow these patterns:

### Demo venue architecture

A seeded **demo venue** (`Venue.isDemo: true`, id `00000000-0000-0000-00d0-000000000001`)
holds all sample data — departments, staff, tasks, checklists, guides, pathways,
a BEO event, a delivery, tips. The demo venue is
separate from real user data and can be disabled in **Settings → DEMO VENUE** (admin only).

| Area | Behaviour |
|---|---|
| Auth login | `authorize()` blocks MANAGER login when demo venue is disabled (`isActive: false`). ADMIN always logs in. `venueIsDemo` is stamped in the NextAuth JWT/session. |
| Write blocking | `middleware.ts` + `lib/demo-block.ts` (pure, tested) blocks non-GET requests to `/api/admin/*` for demo-venue managers (403 "read-only"). ADMIN bypasses. Workers (task completions etc.) are NOT blocked. |
| Sync isolation | `woo-sync.ts`, `woo-orders-sync.ts`, `webhook/woocommerce` filter integrations by `venue: { isDemo: false }`. `external-sync.ts` excludes demo venues. `expiry-scan.ts` skips demo-venue items. Woo settings PUT is blocked for demo venues. |
| Venue visibility | Disabled demo venues are hidden from `/api/venues` (worker picker), `/api/admin/venues` (admin switcher), and overdue tasks are filtered out (`NOT: { isDemo: true, isActive: false }`). |
| Seed lifecycle | Gate at the top of `main()` before `cleanupLegacyData()` or any write (`apps/web/lib/demo-seed-guard.ts`: `decideDemoSeed` / `findSeedEmailConflicts`, shared `SEED_STAFF` identities/emails): the whole seed skips with one `[seed] skipped: <REASON>` line and exits 0 (zero writes) when `BackupSettings.restoredAt` is set (`RESTORED`), any live non-demo venue exists (`REAL_VENUES`), or any `Staff` row (including soft-deleted) holds a seed email on another id (`SEED_EMAIL_CONFLICT`). Fresh/demo-only database: demo created **active**; demo seeding is now fresh/demo-only-DB only and legacy cleanup no longer runs on real/restored datasets. Clear `BackupSettings.restoredAt` (NULL) to allow demo seeding again on a demo-only DB. When the seed does run, legacy demo entities (old `...0001` prefix UUIDs) are auto-cleaned from non-demo venues — staff are kept if their email was changed (repurposed account), otherwise soft-deleted with `email: null` to free the `@demo.com` email. The bootstrap admin (`...0020`) is NEVER touched and its credentials are NEVER reset on re-deploy (`update: {}`). |

New demo entities use UUID pattern `00000000-0000-0000-00dX-XXXXXXXXXXXX` (prefix `00dX`).
The helper `d(id)` in seed.ts generates these: `d('000000000020')` → demo admin staff UUID.
Current demo prefixes: `00d0` venue/staff/tasks/QR, `00d1` checklists + guides,
`00d2` pathways, `00d3` pathway nodes, `00d4` events/BEO, `00d5` event templates,
`00d9` tips, `00da` demo menu product + option groups/choices.

### Fixed IDs for reproducibility
Every seed entity uses a hardcoded UUID in the `00000000-0000-0000-XXXX-0000000000YY` pattern where `XXXX` is an entity-group prefix and `YY` is a zero-padded counter. This makes upserts idempotent and safe to re-run.

| Prefix | Entity |
|--------|--------|
| `0001` | Department tasks (daily, legacy) |
| `0002` | Department tasks (weekly, legacy) |
| `0010` | Departments (legacy) |
| `0020` | Staff (bootstrap admin) |
| `0030` | QR Codes (legacy) |
| `00a0` | Task templates |
| `00b0` | Training modules |
| `00d0`-`00d5` | Demo-venue entities (venue/staff, checklists+guides, pathways, nodes, events, templates) |
| `00d9` | Demo tips period |
| `00da` | Demo menu product + option groups/choices |

### Staff seeding pattern
```typescript
const pwHash = await bcrypt.hash('password', 10)
const staff = await prisma.staff.upsert({
  where: { id: 'FIXED-UUID-HERE' },
  update: { email: 'user@demo.com', password: pwHash },  // update keeps login current
  create: {
    id: 'FIXED-UUID-HERE',
    firstName: 'FIRST',       // UPPERCASE
    lastName: 'LAST',          // UPPERCASE
    pin: pinHash,
    email: 'user@demo.com',
    password: pwHash,
    role: Role.MANAGER,
    venueId: venue.id,
    departmentId: deptX.id,
    hourlyRate: 25,            // optional, for payroll
    employmentType: 'FULL_TIME', // optional: FULL_TIME | PART_TIME | CASUAL
    isActive: true,
  },
})
```

### Department seeding pattern
```typescript
const dept = await prisma.department.upsert({
  where: { id: 'FIXED-UUID' },
  update: {},
  create: {
    id: 'FIXED-UUID',
    name: 'BACK OF HOUSE',    // UPPERCASE
    venueId: venue.id,
    colour: '#FACC15',        // hex colour for UI badge
    isActive: true,
  },
})
```

### Task seeding pattern
```typescript
const dailyTasks = [
  { title: 'TASK TITLE', description: 'What to do', type: CompletionType.TICK },
  { title: 'TASK WITH PHOTO', description: 'Snap a pic', type: CompletionType.TICK_PHOTO },
]
for (let i = 0; i < dailyTasks.length; i++) {
  const { type, ...task } = dailyTasks[i]
  await prisma.task.upsert({
    where: { id: `00000000-0000-0000-0001-${String(i).padStart(12, '0')}` },
    update: {},
    create: {
      id: `00000000-0000-0000-0001-${String(i).padStart(12, '0')}`,
      ...task,
      venueId: venue.id,
      departmentId: dept.id,
      completionType: type,
      scheduleType: ScheduleType.DAILY,
      scheduleDays: [],
      sortOrder: i,
      isActive: true,
    },
  })
}

// Weekly tasks use scheduleDays: [dayOfWeek] (0=Sun, 1=Mon, ...)
const weeklyTasks = [
  { title: 'WEEKLY CLEAN', description: 'Deep clean', days: [1] }, // Monday
]
for (let i = 0; i < weeklyTasks.length; i++) {
  const { days, ...task } = weeklyTasks[i]
  await prisma.task.upsert({
    where: { id: `00000000-0000-0000-0002-${String(i).padStart(12, '0')}` },
    update: {},
    create: {
      id: `00000000-0000-0000-0002-${String(i).padStart(12, '0')}`,
      ...task,
      venueId: venue.id,
      departmentId: dept.id,
      completionType: CompletionType.TICK_NOTE,
      scheduleType: ScheduleType.WEEKLY,
      scheduleDays: days,
      sortOrder: dailyTasks.length + i,
      isActive: true,
    },
  })
}
```

### Template seeding pattern
Built-in templates use `upsert` with `update: { name, description, category, isBuiltIn: true }` so re-seeding refreshes them. Items are deleted and recreated via `deleteMany` + `createMany` to stay in sync:

```typescript
await prisma.taskTemplate.upsert({
  where: { id: tpl.id },
  update: { name: tpl.name, description: tpl.description, category: tpl.category, isBuiltIn: true },
  create: { id: tpl.id, name: tpl.name, description: tpl.description, category: tpl.category, isBuiltIn: true, venueId: null },
})
await prisma.taskTemplateItem.deleteMany({ where: { templateId: tpl.id } })
await prisma.taskTemplateItem.createMany({ data: items })
```

### Training module seeding pattern
Same pattern as templates — `upsert` the module, `deleteMany` + `createMany` for steps:

```typescript
await prisma.trainingModule.upsert({
  where: { id: m.id },
  update: { title, description, category, departmentId, linkedTaskId, ... },
  create: { id: m.id, title, description, category, venueId: venue.id, departmentId, ... },
})
await prisma.trainingStep.deleteMany({ where: { moduleId: m.id } })
await prisma.trainingStep.createMany({ data: steps })
```

### Removing a department
To remove a department from the seed, delete its `prisma.department.upsert()` block, its staff, its tasks, its QR codes, and its templates/training. Reassign staff IDs or soft-delete them. Update the console output at the bottom of `main()`.

### Console output
Always end `main()` with a clear login summary:
```typescript
console.log('Seed complete.')
console.log('Admin/manager web logins (email / password):')
console.log('  user@demo.com / password    (ROLE)')
console.log('')
console.log('Staff PIN logins:')
console.log('  1234 (First Last - DEPT TYPE)')
```

## DOS-MODERN DESIGN SYSTEM

The app uses a custom dark-mode monospace aesthetic. All new UI should follow these
established patterns from the budget module (the most complete reference implementation).

### Color tokens (from Tailwind config)

| Token | Hex | Usage |
|-------|-----|-------|
| `grey-dark` | `#1A1A1A` | Card backgrounds, input backgrounds |
| `grey-mid` | `#2E2E2E` | Borders, dividers |
| `grey-light` | `#6B6B6B` | Labels, muted text, placeholders |
| `accent` | `#E8E8E8` | Hover states |
| `success` | `#4ADE80` | Confirmation, 100% bars, zero variance |
| `danger` | `#F87171` | Errors, over-budget, over-100% |
| `white` | `#FFFFFF` | Primary text, active states |
| `black` | `#000000` | Page background, table backgrounds |

### Typography

```
Headings:   font-mono text-xl font-bold uppercase tracking-widest
Subheads:   font-mono text-xs uppercase text-grey-light tracking-wider
Body:       font-mono text-xs text-white
Labels:     font-mono text-xs uppercase text-grey-light
Numbers:    font-mono text-lg text-white (stats) / font-mono text-xs text-white (inputs)
Messages:   font-mono text-xs text-success (positive) / text-danger (negative)
Placeholder: font-mono text-xs text-grey-light (or font-sans for note fields)
Buttons:    font-mono font-semibold uppercase tracking-wider
```

### Input fields

```
Base:       bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none
Focus:      focus:border-white
Disabled:   disabled:opacity-40
Number:     text-right (for alignment)
Placeholder: placeholder:text-grey-light
Select:     Matches inputs — use className overrides for font-mono text-xs px-2 py-1.5
Active:     border-[#60A5FA] (blue border) when a non-default value is selected — indicates an active filter
```

### Button variants (from `@/components/ui/Button`)

| Variant | Classes | Use |
|---------|---------|-----|
| `primary` | `bg-white text-black border border-white` | Main action (GENERATE GRID, SAVE) |
| `ghost` | `bg-transparent text-white border border-grey-mid hover:border-white` | Secondary action (SAVE, + ADD, ↻ SYNC) |
| `danger` | `bg-transparent text-danger border border-danger hover:bg-danger hover:text-black` | Destructive (DELETE, ✕) |

Sizes: `sm` (text-xs px-3 py-1.5), `md` (text-sm px-4 py-2 — default), `lg` (text-base px-6 py-3)

### Unsaved-changes guard (#47)

`components/ui/Modal` (and `Drawer`) accept `dirty?: boolean`. When true,
backdrop click, Escape and `[ESC]` open a themed `DISCARD CHANGES?` confirm
(`DISCARD` / `KEEP EDITING`) instead of closing; only DISCARD calls `onClose`.
Explicit `CANCEL`/`CLOSE` buttons still call `onClose` directly (two-click
cancel is worse UX). Body scroll lock is reference-counted so a nested confirm
never unlocks the page under an open modal.

Editors opt in with `lib/use-dirty.ts`:
- `useDirty(value, { enabled })` → `{ dirty, markClean }`. Pass
  `enabled: !loading` so the baseline is captured with the loaded values (an
  async load never looks dirty); call `markClean()` after a successful save.
- `useBeforeUnload(dirty)` prompts on browser refresh/close.

Wired so far: `StaffEditModal`, `TaskEditModal`, `MenuItemDetailsModal`,
`CalendarEventFormModal`. Bespoke `fixed inset-0` editors do not use the shared
primitive; wire them (or migrate them to `Modal`) with the same pattern. Read-only
pickers/previews must not set `dirty`.

### Layout patterns

**2-column dashboard** — use for setup/configuration pages:
```
<div className="border border-grey-mid p-4">
  <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
    <div>LEFT COLUMN</div>
    <div>RIGHT COLUMN</div>
  </div>
</div>
```

**Section boxes:**
```
<div className="border border-grey-mid p-4 space-y-4">
  <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">SECTION NAME</h3>
  ...content...
</div>
```

**Summary stats** — 3-column mini-grid inside a bordered box:
```
<div className="border border-grey-mid p-3 space-y-3">
  <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">SUMMARY</h3>
  <div className="grid grid-cols-3 gap-3">
    <div>
      <div className="font-mono text-xs uppercase text-grey-light mb-0.5">LABEL</div>
      <div className="font-mono text-sm text-white">VALUE</div>
    </div>
    ...
  </div>
</div>
```

Variance color: `text-success` when 0, `text-[#FACC15]` when non-zero.

**Bottom action bar:**
```
<div className="border-t border-grey-mid pt-3 flex items-center gap-2 flex-wrap">
  buttons...
</div>
```

**Indented hierarchy** — nested items under a parent:
```
<div className="border-l border-grey-mid ml-2 pl-4 space-y-2">
  nested content...
</div>
```

**Progress bars:**
```
<div className="flex-1 h-2 bg-grey-dark border border-grey-mid">
  <div className="h-full bg-success" style={{ width: `${pct}%` }} />
</div>
```

Use `bg-success` when at/under target, `bg-danger` when over.

**Week card grid:**
```
<div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
  <div className="border border-grey-mid">
    <div className="px-3 py-1.5 bg-grey-dark/30 border-b border-grey-mid">
      HEADER
    </div>
    <div className="divide-y divide-grey-mid">
      rows...
    </div>
  </div>
</div>
```

### Dual-variant navigation

For drill-down pages: `variant="grid"` (landing) and `variant="compact"` (detail page).
Grid variant shows a full selector; compact variant shows a slim bar with back/forward + "VIEW ALL" button.

### Auto-default behavior

- When a selector has data but nothing selected → auto-select first item
- When a form has no data → pre-fill with sensible defaults (e.g. REVENUE at 100%)
- Single-item lists → hide remove button (prevent empty state)
- New records → generate `crypto.randomUUID()` for IDs (never empty strings)

### State lifting

Stats that can be edited in a child component should be computed in the parent and passed down:
```
Parent:  const stats = computeFrom(allocationsState)
         <Child stats={stats} onEdit={updateAllocations} />
Child:   <input onChange={(e) => onEdit(e.target.value)} />
         <div>{stats.target}</div>
```

### API patterns

- All routes: session check → venue scoping (MANAGER locked to venue, ADMIN can select) → soft-delete filter (`deletedAt: null`) → return
- Category IDs: frontend sends `crypto.randomUUID()`, API uses `upsert` with `where: { id }`, never `update` on potentially-new records
- Sanitise sentinel values before DB: `'__venue__'` and `''` → `null` for nullable FK fields
- Auto-copy defaults: when requested resource doesn't exist, find most recent match with `some` filter → return as `defaults`
- Bulk operations: wrap in `prisma.$transaction(async (tx) => { ... })`

## ERP & WOOCOMMERCE (BUILT 2026-07)

> **WOOCOMMERCE FROZEN — Phase 0 of #60 (2026-11).** The integration is dormant:
> nothing in the running app pushes to or pulls from a store. Removed/deleted in
> Phase 0: the Woo webhook, cron sync routes, plugin connect, `/api/admin/sync`,
> `/admin/settings?tab=sync`, `/api/admin/settings/woocommerce`,
> `/api/admin/woocommerce/categories`, the Woo settings block, all `push*` /
> `ensureWooCategory` / `renameWooCategory` / `syncMenuItemCategory` calls, and the
> background product/order pull jobs (the daily expiry scan still runs). Gift-card
> Woo-order/product routes remain but **no UI calls them**. The `lib/woo-*.ts`
> files, their tests, and every Woo model/column/enum are intentionally kept
> (**no schema change**) for a future re-integration; treat the sections below as
> historical design notes, not current behaviour. Local menus, products, sizes
> (`MenuItem.variations`), orders (`WooOrder` as the local order store), gift
> cards, SwiftPOS and `ApiKey` public routes are unaffected.

### Schema: 211 models (as of 2026-12)
Core ERP models: `Supplier`, `UnitOfMeasure`, `SupplierItemCode`, `Recipe`,
`RecipeLineItem` (recursive BOM), `IngredientReference` (Pantry Bible),
`WooIntegration`, `MenuItem` (+ `MenuItemServe`, `MenuItemVenue`), `Menu`,
`MenuGroup`, `MenuMenuItem`, `OrderView`, `Customer`, `WooOrder`, `WooOrderItem`,
`SyncLog`, `ApiKey`. Later additions (gift cards, tips, events/BEO, availability/
roster/payroll, food safety, services) each have their own sections below.
`@@unique([venueId])` on WooIntegration.

### Orders Rework — Phase 1: data foundation (built 2026-07)

Groundwork for the orders overhaul. No UI change yet; Phases 2–5 build on this.

**`Customer` model** — one row per real person, per venue. Replaces the old
approach of deriving customers by grouping `Booking` rows at request time, so
the same person arriving via WooCommerce, phone, and the booking form becomes
one record instead of three. Carries normalised match keys (`emailKey`
lowercased, `phoneKey` digits-only with the NZ country code folded to national
format). `@@unique([venueId, emailKey])` makes a duplicate email impossible at
the DB level; phone is indexed but **not** unique, because households
legitimately share a landline.

**`lib/customer-match.ts`** — the matching rules, as pure functions
(`normaliseEmail`, `normalisePhone`, `buildCustomerKeys`, `findMatch`,
`fieldsToEnrich`) plus a `resolveCustomer` find-or-create that takes a
duck-typed client so it is testable without Prisma. Precedence is email → phone
→ name, and **name is only consulted when the incoming contact has neither an
email nor a phone** — otherwise one "JOHN SMITH" swallows every other John
Smith. A match enriches blank fields only; it never overwrites contact details
already held. 27 Vitest tests.

**`WooOrder`** — `wooOrderId` is now **nullable** (manual orders have none) with
`source` (WOO / MANUAL / PHONE) and `orderNumber` for local references.
Service scheduling moves to `serviceDate` (@db.Date) + `serviceTime` ("HH:mm"),
superseding `fulfillmentDate`. Operational lifecycle is deliberately **separate**
from `status` (which mirrors WooCommerce and is payment/store-centric):
`opStatus` (`OrderOpStatus`), `paymentStatus`, `paymentMethod`, and the
`paidAt` / `arrivedAt` / `deliveredAt` / `finalisedAt` stamps. Also `customerId`,
`fulfillmentType`, and `@@unique([venueId, orderNumber])`.

**`WooOrderItem`** — `notes` previously held **either** the Woo line-item name
**or** a JSON exploded-recipe blob. Those are now split into `productName` and
`explodedIngredients` (shape: `{ recipeId, recipeName, orderQty, ingredients[] }`),
freeing `notes` for genuine operator notes and adding `customerNote` +
`allergenNote` for per-line allergy requests. `/api/admin/inventory/reconcile`
reads the new column. `options Json?` (added in #118) snapshots the customer's
product-option choices for the line — see "Order option selection + drawdown".

**Backfill** — `packages/db/prisma/backfill-orders-phase1.ts`
(`npm run db:backfill-orders` in `packages/db`). Builds customers from existing
bookings + orders through the same matcher, splits the overloaded `notes`, and
copies `fulfillmentDate` → `serviceDate`/`serviceTime` using UTC parts so a
date-only value doesn't shift a day. Idempotent — clearing `notes` is the guard
— so it is safe to re-run and safe to wire into the deploy entrypoint later.
Payment fields are deliberately left at defaults rather than inferred from
order status; Phase 2 reads the real `date_paid` from WooCommerce.

### Orders Rework — Phase 2: field mapping + customer capture

**`WooIntegration.metaFieldMap Json?`** + `lib/woo-meta-map.ts`. Order date,
time slot, party size, allergy note and fulfillment type all arrive as custom
`meta_data`, and **the key depends on the plugin and the label the operator gave
the field** — Tyche's delivery-date plugin exposes its value under the
configured label, so a hardcoded key breaks on rename. Each field maps to an
ordered list of candidate keys; first present wins. Matching ignores case,
spaces, underscores and dashes. Edited under Settings → WooCommerce → ORDER
FIELD MAPPING; blank falls back to `DEFAULT_META_MAP`.

Parsers handle what stores actually emit: unix seconds *and* milliseconds,
ISO, **day-first** `15/08/2026` (not month-first), slot ranges collapsed to
their start (`"6:00 PM - 6:30 PM"` → `18:00`), and 12h/24h times. 30 tests.

**Payment** is mirrored from `date_paid_gmt` (not `date_paid` — the latter is
store-local with no offset and lands the stamp hours out) plus
`payment_method_title`.

**`opStatus` and `fulfillmentType` are never updated by a sync** — only set on
create. A staff member marking an order IN_PREP must not be reset by the next
webhook or 15-minute pull. Everything else (Woo status, totals, contact,
service date/time, payment) does update.

**Customers are resolved on every sync** via `resolveCustomer`, so the same
person ordering online, by phone, and through the booking form is one record.
`pushOrderStatus` no-ops for non-WOO orders — pushing a local order would PUT to
`orders/null` and log a failure on every status change.

### Orders Rework — Phase 3: menus + min/max

`Menu` (venue-scoped, `@@unique([venueId, name])`) + `MenuMenuItem` junction.
Two independent rule levels, both of which real catering menus use:
- **menu level** — `minPax`/`maxPax`, the headcount range the menu is offered for
- **item level** — `minQty`/`maxQty`, limits on an item *if it is ordered*
  (skipped entirely on STOCK lines, which have no minimum)

`minQty` deliberately does **not** force an item onto every order — it is the
floor once you take any at all, otherwise an order that skips the item would be
impossible. Duplicate lines for the same item are summed before checking, so two
lines of 5 satisfy a minimum of 10.

`lib/menu-rules.ts` (`validateOrderAgainstMenu`, `menuAllowsPartySize`,
`describePaxRange`) is pure, so the same rules run in the browser for live
feedback and on the server where they actually hold. 19 tests. Admin UI at
`/admin/menus`.

### Orders Rework — Phase 4: the orders page

`/admin/orders` is now date-driven with four renderers over one payload, so
switching view costs no round-trip:

| View | Shows |
|---|---|
| SERVICE | Grouped by time slot, with covers per slot |
| KITCHEN | Allergy alerts first, then dish totals and a category rollup |
| FOH | Grouped by table (a multi-table order appears under each) |
| PRODUCTION | Flat pick list with tick boxes and allergen tags |

**`lib/order-views.ts`** holds every projection as a pure function
(`aggregateDishTotals`, `aggregateCategoryTotals`, `collectAllergenAlerts`,
`groupByTable`, `groupByTimeSlot`, `summarise`, `applyFilters`). 34 tests.

Two decisions worth keeping:
- `aggregateDishTotals` keys on **name, not id** — the same dish sold as two Woo
  products is still one thing to cook.
- `collectAllergenAlerts` surfaces **only customer-stated requirements**, never
  the dish's own allergen tags. Those are on every card already; mixing them in
  would bury the handful of real "severe nut allergy" instructions under dozens
  of routine GLUTEN tags.

**`OrderView` model** stores named filter/grouping presets per venue
(`viewType` fixed, everything bendable in `config` Json so new controls need no
migration). Private views are visible only to their creator.

**Manual orders** — `POST /api/admin/orders` creates local orders with a
sequential `M-0001` reference, validates against the chosen menu server-side
(422 with the violations), and dedupes the customer. `PATCH` handles the
operational lifecycle and auto-stamps `arrivedAt`/`deliveredAt`/`finalisedAt` on
first arrival at a state (never rewriting history when moving back and forth).
`PUT` replaces line items.

**Performance:** the old `GET /api/admin/orders` fetched every order ever with
no date filter, and the FOH route ran a `recipe.findUnique` **per line item**.
The route is now a fixed 4 queries regardless of order count. Orders with no
service date would be invisible on a date-driven page, so the response carries
`undatedCount` and the UI banners it as a field-mapping problem rather than
silently losing them.

### Orders Rework — Phase 5: booking ↔ order linking

`WooOrder.bookingId` + `lib/order-booking-link.ts`. A customer who books a table
and then pre-orders online produces two unconnected records; linking them puts
the order on the table the party is actually sitting at. When linked, the
booking's tables **take precedence** over any layout auto-generated for the
order.

Identity must match on customer record, email, or phone — **never name alone**,
since sending food to the wrong table is worse than leaving it unlinked.
Cancelled/no-show reservations are skipped. Where one person has several
bookings, the nearest in time wins. Runs on both manual creation and Woo sync,
best-effort, and only when not already linked so a manual correction sticks.
11 tests.

### Recipe Explosion Engine (`lib/inventory-engine.ts`)
Recursive BOM parser: walks `RecipeLineItem` tree, converts all quantities to base units via UOM conversion ratios, returns flattened `Map<inventoryItemId, requiredBaseQty>`. DAG-safe cycle detection via visited set. 5 Vitest tests with mocked PrismaClient.

### WooCommerce Webhook (REMOVED in Phase 0 — `/api/webhooks/woocommerce` deleted)
Receives `order.created` / `order.updated` AND `product.created` / `product.updated` / `product.deleted` (branched on `x-wc-webhook-topic`). HMAC-SHA256 signature auth. Echo guard: pushes stamp `_updated_by: hospo-ops` + `_hospo_ops_pushed_at`; `isSelfEcho()` (lib/woo-push.ts) skips webhooks arriving within 2 min of our own push — genuine later edits still sync. Orders: upserts `WooOrder` + `WooOrderItem` in transaction, runs `explodeRecipe` per line item, stores exploded ingredients as JSON on order items. Products: `upsertProductFromWoo()` / soft-delete on `product.deleted`. Auto-seating engine: greedy first-fit bin-packing on partySize → `CalendarEvent` → `FloorPlanSetup` → `SetupItem` → `TableGroup`. Every event logs to `SyncLog`.

### Two-Way Sync (built 2026-07, refined 2026-07)

> **Dormant since Phase 0 of #60 (2026-11).** The pull/push helpers below still
> exist and are unit-tested, but no live route, component, cron job or webhook
> calls them. Keep them for reference until the replacement integration is built.

**Pull (Woo → app):**
- `lib/woo-sync.ts` `runProductPull(venueId?)` — paginated product fetch, upserts `MenuItem`s, logs to `SyncLog`
- `upsertProductFromWoo()` stores category **IDs** (numeric, for reliable push-back), downloads featured images to local uploads (content-addressed filenames prevent re-download; skips images >2MB), and **decodes HTML entities** (`&amp;` → `&` etc.) from names and descriptions before storage to prevent double-encoding on push-back
- `fetchProductVariations()` pulls variation data (ID, name, price) from WooCommerce for variable products and stores them in the `variations` JSON field
- `fetchWooCategories()` fetches all product categories from the WooCommerce REST API — used by the category autocomplete dropdown in the admin UI
- `lib/woo-orders-sync.ts` `runOrderPull(venueId?)` — paginated order fetch, upserts `WooOrder` + `WooOrderItem`, runs recipe explosion, auto-seating, and gift card detection per order, logs to `SyncLog`

**Push (app → Woo):**
- `lib/woo-push.ts` — `pushProduct()` fires on every menu item / recipe menu-link save (name, price, category, and images → `PUT wc/v3/products/{id}`)
- **Auto-create on WooCommerce:** if the item has no `wooProductId` (new product) or the PUT returns 400/404 (product doesn't exist on Woo), `pushProduct()` POSTs to `wc/v3/products` to create it, then stores the returned WooCommerce product ID in the database
- **Images pushed:** `buildProductPushPayload` includes `images` when `imageUrl` is set; relative `/api/upload/...` paths are resolved to absolute URLs using `APP_URL` or `NEXTAUTH_URL`
- **Short description pushed:** `buildProductPushPayload` includes `short_description` when `shortDescription` is set
- **Variable products:** toggling VARIABLE PRODUCT in the recipe editor sets `isVariable: true` and stores variation names/prices in JSON. On push, `type: "variable"` and `attributes` are sent so WooCommerce creates a variable product with size options. **Variation prices are pushed back individually** via `PUT /products/{id}/variations/{varId}` for variations that have a `wooVariationId` (pulled from WooCommerce).
- **Category handling:** numeric `wooCategoryId` → `categories: [{ id }]`; non-numeric is omitted (category names are resolved to IDs in the UI dropdown before storage)
- **Other push helpers:** `pushOrderStatus` / `pushOrderPaid` / `pushOrderItems`, `opStatusToWooStatus`, `pushProductDisconnect` (recipe disconnect → store draft + uncategorised), `syncProductVariations`
- **Auth fallback chain** (`lib/woo-oauth.ts`, 7 tests): Basic → query-string creds → **OAuth 1.0a signed URL** (`oauthSignedUrl`) for hosts behind proxies where WordPress `is_ssl()` is false
- All pushes best-effort: log to `SyncLog`, never throw, never block the save

**WooCommerce plugin pairing** (`lib/woo-pairing.ts`, 6 tests): `POST /api/public/woocommerce/connect` stores minted WC keys, marks `WooIntegration.managedByPlugin` + `pairedAt`, and returns the webhook URL + a rotated `whsec_…` secret. Settings shows the connection read-only until **MANUAL OVERRIDE**; `DELETE` requires the current consumer key so a stale plugin can't wipe live creds.

**Auto-generated Woo Product ID:**
- When creating a menu item via POST (both `/api/admin/menu-items` and the recipe ITEM LINKS flow) without providing a `wooProductId`, the API queries `max(existing wooProductId) + 1` for the venue and auto-assigns it. This gives new products an ID to push with — the push then creates the product on WooCommerce if it doesn't exist yet.
- **Sync dashboard (REMOVED in Phase 0):** the `SYNC` settings tab, `/admin/sync`, `/api/admin/sync/*` and `SyncClient` were deleted. `SyncLog` rows remain in the database as historical data.

| Route | Methods | Purpose |
|-------|---------|---------|
| `/api/admin/woocommerce/categories` | — | **REMOVED in Phase 0.** The category pickers are gone from recipes, menu items and the menu builder. |
| `/api/admin/orders` | GET, POST | Orders for a service date (4 fixed queries, all four views) / create a manual order |
| `/api/admin/orders/[id]` | PATCH, PUT, DELETE | Lifecycle + fields / replace line items / soft-delete |
| `/api/admin/menus` | GET, POST | List/create menus |
| `/api/admin/menus/[id]` | GET, PUT, DELETE | Menu CRUD; PUT diffs the item set |
| `/api/admin/order-views` | GET, POST | Saved order-page views |
| `/api/admin/order-views/[id]` | PUT, DELETE | Saved view CRUD |

### Internal Cron Scheduler (`instrumentation.ts` + `lib/internal-cron.ts`)
Started once on server boot via Next's `instrumentationHook` (enabled in next.config.mjs). Minute tick; pure `dueJobs(state, now, tz)` decides what fires (Vitest-covered). Jobs: expiry scan daily 03:00 (`runExpiryScan` in `lib/expiry-scan.ts`), SwiftPOS health daily 04:00 (`runSwiftPosHealthChecks`), guest-parking health daily 05:00 (`runParkingHealthChecks`, enabled venues only; READINESS GET-only by default), iVvy sync daily 06:00 per venue-local day, SwiftPOS staff sync daily 07:00 (`runSwiftPosStaffSyncAll`, snapshot only), the scheduled backup at the admin-set time, and the SwiftPOS morning sales pull every tick (self-gated per venue from the DB by `swiftPosSalesPullTime`). The Woo product/order pull jobs were removed in Phase 0. Fully self-contained — no host crontab. Disable with `INTERNAL_CRON=false`. Dev hot-reload guarded via `globalThis.__hospoInternalCron`.

### Cron Endpoints (`/api/cron/`) — external scheduler fallback
- `expiry-scan`: thin wrapper over `runExpiryScan()` — sweeps expired `InventoryItem`s, traces BOM to parent products, applies `fallbackCategoryId`
- `swiftpos-sales` (GET/POST): `runScheduledSalesPulls()` — morning sales-pull fallback; `?force=1` bypasses the pull-time gate but never duplicates a day or auto-retries a FAILED day
- `swiftpos-staff` (GET/POST): `runSwiftPosStaffSyncAll()` — daily clerk-snapshot fallback; `?force=1` re-runs a venue already refreshed today
- All authenticated via `Authorization: Bearer <CRON_SECRET>` header
- `woocommerce-sync` / `woocommerce-orders-sync` were deleted in Phase 0.

### Menus, serves & COGS (built 2026-08/09)

**Product serves** — `MenuItemServe` + `ServeMethod` (`MADE | DRAUGHT |
POURED | BOTTLED | WINE | OTHER`) is the product's POS/reporting spec: exactly
one target (`recipeId` XOR `inventoryItemId`), `qty` + `uomId`, label ("400ML").
Serves live on the **product**, not per menu, because SwiftPOS sales attribute
to the product. `lib/menu-serves.ts` (10 tests) validates one target / qty > 0 /
unit-kind consistency; `/api/admin/menu-items/[id]/serves` GET/PUT (PUT replaces
the set). Editor `MenuItemServesEditor` inside ITEM LINKS.

**Product option groups (Phase 2 of #71, built 2026-11)** — `MenuItemOptionGroup`
→ `MenuItemOptionChoice` (name, `minSelect`/`maxSelect`, `priceDelta`,
`isDefault`, sortOrder, soft delete) model customer choices shared across every
menu the product is on ("SIDE: FRIES / SALAD / FRIES + SALAD +$3"). Upcharges
are additive only. `lib/menu-options.ts` (pure) owns
`normaliseOptionGroups` / `validateOptionGroups` (`min <= max`, `max <= choices`,
one default when single-select) and display helpers (`describeOptionGroup`,
`formatPriceDelta`, `summariseOptionChoices`). `GET/PUT
/api/admin/menu-items/[id]/options` (view/edit, MANAGER venue-locked); PUT is a
replace-set that soft-deletes removed rows and **revives a returning row by its
unique key**. `MenuItemOptionsEditor` opens from a product menu line's
**OPTIONS** button; options ride on `ShapedMenuLine.options` and render in
`MenuLineEditor` + `MenuPreview`. The PDF import maps parsed options onto these
rows (Phase 3, below).

**Order option selection + drawdown (#118, built 2026-11)** — an order line can
now record the customer's choices and price them. `WooOrderItem.options` is an
**additive `Json?` snapshot**: `[{ groupId, groupName, choiceId, choiceName,
priceDelta }]` (a snapshot, not a join, so editing a choice later never rewrites
order history). `MenuItemOptionChoice` gained additive
`inventoryItemId?`/`qty?`/`uomId?` (mirroring `MenuItemServe`) for an optional
stock drawdown per choice. **These drawdown fields have no authoring UI yet** —
they are phase-2 plumbing so the reconcile path can compute what #116 will post;
editing them on a choice is a follow-up. `lib/order-options.ts` is the pure,
Prisma-free brain:
`normaliseOrderOptions`, `describeOrderLineOptions`, `optionPriceDelta`,
`toggleOptionSelection`, `sortOrderOptions` and `validateOptionSelection`
(unknown group/choice, `minSelect`/`maxSelect`, single-select cap, and one
default are enforced; the resolved snapshot uses the **live** group/choice
ids + `priceDelta`, not the submitted ones; the one-default rule only applies to
single-select groups, so an untouched multi-select group cannot 422).
`lib/order-options.server.ts`
`loadOptionGroupsForItems` loads the live groups (own **and** shared/venue
products) and their list prices in two queries.

`POST /api/admin/orders` and `PUT /api/admin/orders/[id]` accept `options` per
line, re-validate server-side and return **422** `{ error, violations:
[{ lineIndex, … }] }` on a bad selection. On a line that supplies `options`,
the submitted `unitPrice` is the **base** product price and the server folds
the live `priceDelta` into the stored `unitPrice` and line total. A null
`unitPrice` falls back to the product's `MenuItem.price` (never just the
upcharge). A line that
**omits** `options` keeps its stored snapshot and final price untouched, so
editing one line never rewrites an untouched legacy line. The GET payload
projects both `options` (snapshot) and `optionGroups` (live, for the drawer's
picker). The UI uses `OrderOptionPicker` in `NewOrderModal` (new lines, defaults
pre-selected) and `OrderDetailDrawer` (edit a line's choices via PUT; sends the
base = stored price − old upcharges, or the product price when the stored price
is null). `NewOrderModal` reads the **shaped** menu lines returned by
`/api/admin/menus` (`menuItemId`/`name`/`price`/`options`, no nested `menuItem`),
so the picker works for both the free-item and menu paths.
KITCHEN/FOH/PRODUCTION show the choices per line (`DishTotal.optionBreakdown`)
while `aggregateDishTotals` still keys on product **name**, and the
allergen-alert logic is unchanged.

`lib/order-drawdown.ts` is the pure drawdown merge: a base `explodeRecipe` map
**plus** each selected choice's drawdown via `mergeDrawdown`, gram-aware through
`canonicalQty` (same rule as the recipe explosion); an unmapped choice is a
no-op. `lib/order-drawdown.server.ts` `loadChoiceDrawdowns` resolves the live
choice rows, and `POST /api/admin/inventory/reconcile` now consumes it — this
only **computes** the implied stock; nothing writes a count or posts a deduction
(that is #116).

**Deploy note:** additive only. `prisma db push` creates `WooOrderItem.options`
and the three `MenuItemOptionChoice` columns/indexes; no data migration or
backfill is required.

**Menu builder** — `/admin/ops?tab=menu&sub=menus` (`MenusClient` +
`MenuBuilder` / `MenuLineEditor` / `MenuPreview`): local menus with groups +
drag-reorder lines, product **and stock** lines (polymorphic `MenuMenuItem`:
`menuItemId` XOR `inventoryItemId`), per-line min/max, stock `sizeOptions`, live
plain-text preview. **Since Phase 0 of #60 a menu is purely local** — no Woo
category is created, looked up or re-synced (the deployed DB may still carry
legacy `Menu.wooCategoryId` values). `lib/menu-lines(.server).ts` (9 tests) is
the single read shape (`shapeMenuLine`; purged targets render REMOVED).
`lib/menu-sync.ts` (9 tests) remains dormant.

**Menu import from a PDF (#49; Phase 1 of #71 — contract, editable preview &
idempotency, 2026-11)** — `⬆ IMPORT MENU` on `/admin/ops?tab=menu&sub=menus`
opens `MenuImportModal`. `lib/menu-import.ts` (pure) builds a copy-paste LLM
prompt (`buildMenuImportPrompt`) and tolerantly parses the pasted answer
(`parseMenuImportAnswer` — plain/fenced/prose-wrapped JSON, `$16.50` → `16.5`).
Each item carries `name`, `price`, `description`, optional `sizes`
(`[{ label, price }]`) and optional `options`
(`[{ name, required, min, max, choices: [{ name, priceDelta }] }]`); groups carry
`name` + `area`, and a **flat** answer may put `group`/`area` on each item instead.
Names are normalised (trimmed, whitespace collapsed, uppercased) and one product
is kept per normalised name. The parser returns **structured issues** (missing
price/description/size price/group, duplicates) plus `MATCH` / `NEW` / `AMBIGUOUS`
via `matchImportItems`. **Dietary is no longer imported** — allergens come from
the product/recipe; new products start blank and the preview/summary show
`DIETARY NOT IMPORTED`. **Options are imported** (Phase 3): each parsed group
is sanitised/validated with `lib/menu-options.ts`, new products get every valid
group + choice, and matched products are **additive upsert by name** — missing
groups/choices are created, soft-deleted rows are revived, and curated rows are
never overwritten or removed. Invalid groups are skipped and reported in the
summary (`optionGroupsAdded / optionChoicesAdded / optionsSkipped`). The preview is editable
through draft helpers (`createImportDraft`, `renameImportGroup`,
`renameImportItem`, `moveImportGroup`, `moveImportItem`, `reorderImportItem`,
`draftToImportData`) with stable draft ids, so selection survives rename/move/
reorder. `POST /api/admin/menus/import` (guard `ops.menus.create`) re-validates
server-side and, in one transaction, matches products by normalised name
(reporting `AMBIGUOUS` and skipping instead of guessing), creates missing products
with `sizes` → `MenuItem.variations` (`isVariable: true`), **upserts the
`(menuId, menuItemId)` line** so a re-import re-files/reorders instead of
duplicating, and revives a soft-deleted menu. Options are written to
`MenuItemOptionGroup` / `MenuItemOptionChoice` (additive for matched products,
never duplicate on re-import). It never writes `dietaryInfo`, never calls
`pushProduct` (`wooProductId` stays null) and returns a summary
(`created / matched / linesAdded / linesUpdated / skipped / optionGroupsAdded /
optionChoicesAdded / optionsSkipped / warnings`). New products are `recipeId:
null` and appear in **INVENTORY → MENU ITEMS**, where a recipe can be attached
or a serve/stock drawdown added later.
The demo seed also creates `FISH & CHIPS` with a required `SIDE` option group
(`FRIES / SALAD / FRIES + SALAD +$3.00`) using fixed `00da…` demo UUIDs.

**Shared import framework (#89, built 2026-11).** A generic copy-paste-LLM →
preview → commit path lives in `lib/import/` and is being rolled out to products,
recipes, tasks and guides. `types.ts` defines the row/action/match contract
(`CREATE | UPDATE | REVIVE | SKIP`, `NEW | MATCH | AMBIGUOUS |
DUPLICATE_IN_FILE | SIMILAR`); `similarity.ts` normalises names and flags
near-copies via token Jaccard + Levenshtein; `framework.ts` owns
include/action/summary plus `patchRowValues` (per-row value edits).

`ImportModal` is the shared three-step UI (prompt copy/download, paste or load a
`.md`/`.json` file, then an editable preview). It is generic (`ImportModal<T>`)
and takes `endpoint`, an optional `renderSummary` (default = name + `$price`,
which keeps the MENU_ITEM row byte-for-byte), an optional `renderRowControls`
for per-row toggles, and an optional `fields` list (`ImportField<T>[]`) that
renders an **EDIT** panel per row for inline correction of scalar values
(name/title, price, yield, description, department/section/checklist names, …)
**before** importing. Collections (recipe lines, guide steps, options) are not
inline-edited; they use the explicit `REPLACE LINES` / `REPLACE STEPS` gates.

**MENU_ITEM adapter (PR 1)** — `lib/import/menu-item.ts` reuses
`parseMenuImportAnswer` (a flat `{ products: [...] }` answer is wrapped into the
existing menu shape), flattens it and matches existing products.
`GET/POST /api/admin/import/menu-items` (guards `ops.menus.view` / `.create`,
MANAGER venue-locked) lists products and applies rows: CREATE makes a local
`recipeId: null` product (sizes → `variations`), UPDATE/REVIVE patch by id,
options are additive. Nothing is deleted or pushed to Woo.

**RECIPE adapter (PR 2, built 2026-11)** — `lib/import/recipe.ts` (pure) builds
the LLM prompt and parses name / `yieldQty` / `yieldUnit` / `prepTime` /
`instructions` / `lines`. A line targets `ITEM` (InventoryItem), `RECIPE`
(sub-recipe) or `PANTRY` (IngredientReference) **by name**, with `qty` and `uom`
by name. `matchRecipeRows` gives exact/ambiguous/similar matching;
`resolveRecipeImportRefs` maps every name against the venue's items, recipes,
UOMs and Pantry entries and calls the shared pure `unitKindMismatch` (same
VOLUME/MASS/COUNT + density-bridge rule as `checkRecipeLineUnits`). An unknown
target or unit is a row **ERROR** and defaults the row to SKIP — it is never
invented. `GET/POST /api/admin/import/recipes` (guards `ops.recipes.view`,
`ops.recipes.create`, plus `ops.recipes.edit` when any row is UPDATE/REVIVE;
MAX 400 rows; MANAGER venue-locked) re-validates every name/id against the venue
and applies the rows in one `$transaction`. CREATE checks the name and skips a
duplicate; UPDATE/REVIVE patch the scalars; **`REPLACE LINES` is an explicit
per-row tick, default OFF** — because `RecipeLineItem` has no `deletedAt`,
replacing lines is `deleteMany` + recreate and only happens when ticked.
Recipes are prep/BOM only: nothing creates a `MenuItem` or pushes to Woo. Entry
point: `⬆ IMPORT` on `/admin/ops?tab=inventory&sub=recipes` (`RecipesClient`).

**TASK adapter (PR 3, built 2026-11)** — `lib/import/task.ts` (pure) parses
title / description (Markdown → sanitised HTML) / department / section /
checklist **by name** / completion type / schedule. DAY names (`MON`) and
numbers (0-6) are both accepted; WEEKLY with no days and MONTHLY without a valid
option are row ERRORs. `matchTaskRows` gives exact/ambiguous/similar matching;
`resolveTaskImportRefs` maps department/section/checklist names and defaults the
row to SKIP on an unknown name. `GET/POST /api/admin/import/tasks` (guards
`execution.tasks.view` / `.create`, plus `.edit` for UPDATE/REVIVE; MANAGER
venue-locked) resolves the same names server-side. **Every imported task is
created `status: DRAFT`** (UPDATE preserves the existing status; REVIVE returns
to DRAFT) and the optional checklist name links it via `ChecklistTask`.

**GUIDE adapter (PR 3, built 2026-11)** — `lib/import/guide.ts` (pure) accepts
either the JSON prompt or a **Markdown document** (`lib/import/markdown.ts`:
H1 → title, H2 → steps, paragraphs/lists → sanitised HTML). Parse title /
description / category / guideType / body / folder / audiences / tracked /
sign-off / steps (heading, content, video) / step links. Audiences
(DEPARTMENT/SECTION/POSITION) and links (ITEM/TASK/CHECKLIST/GUIDE/SECTION/
RECIPE) are referenced **by name**; unknown names are row ERRORs. A guide with no
resolved audience gets a loud **`NOBODY WILL SEE THIS`** warning (still DRAFT).
`GET/POST /api/admin/import/guides` (guards `training.playbook.view` /
`.create`, plus `.edit` for UPDATE/REVIVE; MANAGER venue-locked) re-validates
names, creates a missing folder by name, and writes DRAFT guides. UPDATE
replaces audiences; **`REPLACE STEPS` is an explicit per-row tick, default
OFF** (deleteMany + recreate only when ticked). PRODUCT_REFERENCE guides are
rejected here. Entry points: `⬆ IMPORT` on `/admin/execution?tab=tasks`
(`TasksClient`) and `/admin/training?tab=playbook` (`GuidesClient`).

**COGS** — `lib/menu-cogs.ts` (8 tests, pure): `costPrice` is per ONE stock
`unit`; `costExploded` converts to grams via the density bridge;
`lib/menu-cogs.server.ts` `cogsForMenuItems(ids)` is lazy + batched, and marks
`partial: true` (UI renders `~`) when an ingredient has no cost. Shown per menu
row via `POST /api/admin/menus/cogs` and in `MenuLineEditor` vs ex-GST price
(`priceExGst`, `grossMarginPct`).

**Product sizes** — local price points stored on `MenuItem.variations`
(`PUT /api/admin/menu-items/[id]/sizes` merges by name). Since Phase 0 they are
**not** pushed to Woo as variations.

### Gift cards (built 2026-08/09)

Physical-card workflow: `GiftCard` rows (`YYYY####` numbers via
`lib/gift-card-numbers.ts`, 10 tests) are **premades** — `DRAFT` rows waiting to
be issued. Issue consumes the lowest DRAFT (atomic `updateMany` claim so two
issuers never share a number) and renders a PDF; RESET returns the card to blank
DRAFT keeping its number + history; REPLACE voids the old card and issues a new
number in one transaction (`replacesId` chain, `history` keeps everything,
200-event cap — `lib/gift-card-history.ts`).

**PDF templates** — `GiftCardTemplate` stores an uploaded **AcroForm PDF** (≤25MB,
≥1 form field) + `fieldMapping Json` (`{pdfField, dataKey, format?}`).
`lib/gift-card-template.ts` (16 tests, pdf-lib) proposes the mapping from field
names, fills and **flattens** (print-safe), truncates over-long values. When no
template is active the built-in jsPDF fallback (`lib/gift-card-pdf.ts`) renders.
`lib/gift-card-issue.ts` is the one PDF path shared by admin issue / bulk /
Woo auto-issue / public fetch.

**WooCommerce orders** — detection is by the venue's gift-card **category id**
(`lib/gift-cards-woo.ts`, 8 tests; legacy SKU "GIFT" heuristic as fallback).
Unpaid orders are never stored: `GET /api/admin/gift-cards/pending-orders`
fetches them live from the store, and CONFIRM PAYMENT pushes paid → pulls →
issues (Woo's REST can't write `date_paid`, so the app is the authority for cash
confirmations). `lib/woo-orders-sync.ts` auto-issues for paid gift orders on
sync (one combined card per order; payment-gated). The WP plugin pulls issued
PDFs at `GET /api/public/orders/[wooOrderId]/gift-card-pdf` (Bearer `ApiKey`) —
a successful fetch marks cards SENT.

**Admin UI** `/admin/gift-cards` (`GiftCardsClient`, CARDS + GIFT ORDERS tabs):
issue popup with template picker + live preview, pending-payment orders,
template manager (mapping editor + preview), Woo category link + variable
product editor (denominations), bulk print (≤500, merged PDF), email send
(nodemailer; **SMTP creds come from the request body**, not env), redeem /
replace / void / reset / delete (voided only). Guards:
`performance.giftcards.view|issue|redeem`.

**Worker issue** — `/w/giftcards` (`WorkerGiftCardsClient`) for floor staff with
`performance.giftcards.issue` (`lib/worker-gift-access.ts`) — issue next premade
+ print. The dashboard exposes a **GIFT CARDS** tile only when
`GET /api/worker/giftcards/access` allows it, and the client issues via
`POST /api/worker/giftcards` (the old dead `/issue` URL was fixed in #73).

**Lookup, balance, redemption & reuse (#110, built 2026-11).** `GiftCard` gains
**`redeemedAmount Float @default(0)`** and **`redeemedAt DateTime?`** (additive —
`db push`). The spendable value is `amount - redeemedAmount`. Partial
redemptions are supported; the card stays `ISSUED`/`SENT` until the balance hits
zero, then becomes `REDEEMED` and stamps `redeemedAt`. Each redemption appends a
`REDEEMED` event (including who did it) to the existing `history` JSON in the
same write — never rewritten, never hard-deleted. The write is an optimistic
CONDITIONAL `updateMany` on `status IN (ISSUED, SENT)` + the read
`redeemedAmount`; a lost race returns 409 rather than double-spending. A card
past `expiresAt` is stamped `EXPIRED` conditionally and cannot be redeemed.
Pure rules live in `lib/gift-card-redemption.ts` (`remainingBalance`,
`isCardExpired`, `validateRedemption`, `nextRedemptionState`); the server half
`lib/gift-card-redemption.server.ts` `redeemGiftCard()` is shared by the worker
and admin routes so both enforce the same venue-scoped rules. The phone detail
select (`lib/gift-card-select.ts`) never returns admin-private `notes`.

The worker app is now a phone-first workflow (`WorkerGiftCardsClient`): search
ANY card by number, customer name or email (case-insensitive, venue-scoped,
`deletedAt: null`), open it for number / amount / remaining balance / status /
issued & expiry dates / customer / message / full history, then redeem part or
all of the balance with thumb-sized controls. The same page sells a card and can
**PICK a specific DRAFT** (or take the next number), and managers/admins can
**RESET a card to a blank DRAFT with the SAME number and full history** (reuse;
the shared `resetGiftCardToDraft()` also backs the admin reset route, and is an
optimistic conditional write like redemption). A restricted manager needs the
`performance.giftcards.redeem` grant; an unrestricted manager keeps legacy full
access and ADMIN bypasses. The page uses `pb-28` so its actions clear the worker
bottom bar.

| Route | Methods | Purpose |
|-------|---------|---------|
| `/api/worker/giftcards` | GET, POST | GET with no query = module state; `?search=` / `?status=` / `?list=1` = venue-scoped lookup. POST accepts `cardId` to issue that specific DRAFT (else the next premade) |
| `/api/worker/giftcards/[id]` | GET | Full card + `balance` for the phone detail view |
| `/api/worker/giftcards/[id]/redeem` | POST | Redeem part or all (`{ amount }`); 400/409 on invalid/over-balance/void/expired |
| `/api/worker/giftcards/[id]/reset` | POST | Managers/admins only (restricted manager needs `performance.giftcards.redeem`) — reset to DRAFT for reuse, same number, history kept |
| `/api/admin/gift-cards/[id]/redeem` | POST | Same partial/full redemption from the admin card popup |
| `/api/admin/gift-cards/[id]/pdf` | GET, POST | GET streams the stored PDF (`?inline=1` for the viewer); POST reprints from the current row (ISSUED/SENT only, appends `PDF_UPDATED`) |

The admin gift-card popup shows the remaining balance and a redeem amount
(blank = full balance). `resetGiftCardToDraft()` also clears the new redemption
fields so a reused card starts clean.

**Reprint (#175, built 2026-11).** `POST /api/admin/gift-cards/[id]/pdf`
regenerates the card PDF from the **current** row through the same
template-resolution path as issue (`issueGiftCardPdf` → active template, else
the built-in design), overwrites `pdfPath` and appends a `PDF_UPDATED` history
event. Guard `performance.giftcards.issue`. Only `ISSUED` / `SENT` cards with an
existing PDF can reprint (409 otherwise) — DRAFT was never issued, and
REDEEMED / VOIDED / EXPIRED must not return to circulation. A straight reprint:
**no statement page**, and redemptions never trigger it automatically. The
popup's viewer/download URLs carry a `v=<updatedAt>` query so the in-app PDF
viewer reloads the regenerated file; the REPRINT button is disabled while the
amount field has unsaved edits. **No schema change.**

**In-app PDFs (`PdfDocumentView` + `PdfActionBar`).** Every gift-card PDF opens
*inside* the app — worker issued card (`GiftCardPdfView`, which calls
`useWorkerImmersive(true)`), the admin card popup, the admin template PREVIEW and
the template live preview. `components/ui/PdfDocumentView` stacks
`PdfCanvasViewer` over `PdfActionBar`, whose bottom bar is the only way out:
**BACK** (shown whenever `onBack` is passed, and always in a standalone/PWA),
**PRINT** (a hidden same-origin iframe with `?inline=1`), **SHARE** (Web Share
API level 2 with the actual PDF `File`, prefetched so iOS keeps the user
gesture; `canShareFiles()` hides the button when unsupported), **DOWNLOAD** and
**OPEN**. `showOpen` / `showDownload` (default `true`) gate the last two buttons;
the worker gift-card PDF passes both `false` so it stays in the app, while admin
gift-card surfaces keep the full bar. The pure, testable helpers live in `lib/pdf-actions.ts`
(`sanitisePdfFilename`, `canShareFiles`, `sharePdfFile`, `printPdfUrl`,
`downloadPdfUrl`, `isStandaloneApp`). On phones the viewer also pinch-zooms and
double-taps between fit and 2× (`lib/pdf-zoom.ts`; one-finger scrolling stays
native), and the action bar uses 44px buttons (`min-h-11`) with safe-area
padding so the controls clear the home indicator. **Rule:** never `window.open` a PDF a
worker must return from; any full-screen document/webpage view needs a back
affordance. PDF routes accept `?inline=1` for the viewer/print iframe (default
stays `attachment`); bulk card printing remains a direct download, which is the
right action for a stack.

### Tips (built 2026-09; approval + issuance 2026-11)

`TipsPeriod` (`fromDate`/`toDate`, `cashCounts Json`, `posTotal`, `label`,
`fullyIssuedAt`) + one `TipsShare` row per person (`name`, `hours`,
`shareWeight`, `status`, approval/issue stamp + note, soft delete;
`@@unique([tipsPeriodId, staffId])`). The split is **computed on read** by
`lib/tips.ts` and never stored, so a corrected hour or total reconciles live.
The legacy `shares` JSON column is kept as `legacyShares @map("shares")` and is
read only by the backfill; new writes only touch `TipsShare`.

**Share weight + cash rounding.** Payout is proportional to `shareWeight`
(seeded from hours, editable per person), then `distributeCashRounded` rounds
each amount to the nearest **10c** and reconciles the 10c units with the
largest-remainder method, so the payouts add up exactly to the pool (never a
cent lost or invented). `suggestedAmount` stays advisory/unrounded.

**Status flow.** `TipsShareStatus` = `PLANNED → APPROVED → ISSUED →
FULLY_ISSUED`. Approval is per person from admin (`PATCH
/api/admin/tips/[id]/shares/[shareId]` `{ action: 'APPROVE', note? }`;
`performance.tips.approve`; conditional `updateMany`, so a double tap is a 409)
or from the phone (`POST /api/worker/tips/[shareId]/approve`, optional note
≤500), and `POST /api/worker/tips/periods/[periodId]/approve-all` approves the
batch after a confirmation (`{ approved, skipped }`; an idempotent double tap
returns 200 with `approved: 0`). Issuance is `POST
/api/worker/tips/[shareId]/issue` `{ note? }` (APPROVED only, 409 otherwise)
with `performance.tips.issue`. Once **any** live share is `ISSUED` /
`FULLY_ISSUED` the period is locked: approval (single or bulk, admin or worker)
returns **409 `PERIOD IS LOCKED`**. `maybeFullyIssuePeriod` still stamps
`TipsPeriod.fullyIssuedAt` and flips every row to `FULLY_ISSUED` automatically
once the last person is paid. An accidental `MARK ISSUED` is reversible — see
the Tips issue revert subsection below.

**Access + UI.** Tips are **not** a floor-staff feature:
`lib/worker-tips-access.ts` `resolveWorkerTipsAccess({ role, restricted,
grants })` returns `{ allowed, canApprove, canIssue }` — `allowed` is the
`performance.tips.view` grant, approve/issue are independent grants, ADMIN and
an unrestricted MANAGER bypass, and floor STAFF get nothing.
`lib/worker-tips-access.server.ts` backs the routes, and `GET
/api/worker/tips/access` returns the three flags; the dashboard tile renders
only when the status route answers 200. A restricted manager now needs the
grants (behaviour change). The new `performance.tips.issue` key is in the FOH
preset and `OWNER` inherits it; no schema change. The admin
`/admin/tips` page (`TipsClient`) creates periods, enters cash/pos totals and
shares, approves with notes and renders the **admin-only** distribution PDF
(`GET /api/admin/tips/[id]/pdf`, `lib/tips-pdf.ts`). Both dashboards show a
**status-only** widget (issued / total / percent + PLANNED·APPROVED·ISSUED) —
no monetary value on the worker dashboard. The demo seed creates one sample
period.

**Deploy note:** additive only. `prisma db push` creates `TipsShare` + the
`TipsShareStatus` enum and adds `TipsPeriod.label`/`fullyIssuedAt`; the
idempotent `db:migrate-tips-shares` runs **after** `db push` (before seed) to
rebuild each period's people from `legacyShares` once. No other backfill.

### Tips issue revert (#345, built 2026-12)

Tips issuance gained a reversible step: an accidental `MARK ISSUED` can be
reverted from `ISSUED` / `FULLY_ISSUED` back to `APPROVED`.

- `lib/tips.ts` — pure `canRevertTipsShareIssue(from)` is true only for
  `ISSUED` / `FULLY_ISSUED`. `canTransitionTipsShare()` stays forward-only (the
  revert is a separate rule).
- `lib/tips.server.ts` `revertTipsShareIssue({ tipsPeriodId, shareId,
  actionById, reason })` runs in one interactive `$transaction`: it filters
  `tipsShare.deletedAt: null` + `tipsPeriod.deletedAt: null`, conditionally
  `updateMany`es the target `ISSUED|FULLY_ISSUED → APPROVED` clearing `issuedAt`
  / `issuedById` / `issueNote` (count 0 → `NOT_ISSUED`), demotes every other live
  `FULLY_ISSUED` row in the period to `ISSUED`, clears `TipsPeriod.fullyIssuedAt`,
  and writes one `TipsShareNote` (`source: MANAGER`, `authorId` = actor) with body
  `ISSUE REVERTED TO APPROVED - <reason>` plus `(WAS: <previous issue note>)` when
  present. Re-issuing the last person re-runs `maybeFullyIssuePeriod()` and
  re-stamps.
- Routes: worker `POST /api/worker/tips/[shareId]/revert-issue` (`canIssue`,
  mandatory reason, venue-scoped 404, 409 `SHARE IS NOT ISSUED`) and admin
  `PATCH /api/admin/tips/[id]/shares/[shareId]` `{ action: 'REVERT_ISSUE',
  reason }` with per-action guards (`APPROVE → performance.tips.approve`,
  `REVERT_ISSUE → performance.tips.issue`). A lost race / double tap is a 409,
  never a double revert.
- UI: worker `/w/tips` issued rows show `REVERT TO APPROVED` with a confirm modal
  naming the person and amount, a required reason and the warning `ONLY IF THE
  MONEY WAS NOT HANDED OUT`. Admin `/admin/tips` issued rows show `REVERT` in
  ACTIONS — deliberately **not** disabled by the period `locked` flag (an issued
  row is exactly what locks the period) — using the existing confirm + required
  `window.prompt` reason pattern with a double-tap guard.
- Only the target row's issue stamps are cleared; other people's `issuedAt` /
  `issuedById`, money, hours and weights are never touched. No hard delete; the
  audit is the existing `TipsShareNote` thread.
- Deploy: **no schema change, no migration, no backfill** (additive
  routes/actions only). Undoing an accidental APPROVE (`APPROVED → PLANNED`) is
  out of scope.

### Public API + API keys (built 2026-09)
`ApiKey` (venue-scoped, `keyHash` sha256, `lastUsedAt`; raw `ho_…` shown once)
via `lib/public-api.ts` `venueFromApiKey` (Bearer or `x-hospo-api-key`).
Admin management at `/api/admin/api-keys(+/[id])`, UI in Settings → GENERAL →
EXTERNAL API. Key-authenticated public routes: `/api/public/config`,
`/api/public/availability`, `/api/public/bookings`,
`/api/public/woocommerce/connect`, `/api/public/orders/[wooOrderId]/gift-card-pdf`.
Event share links use separate hashed tokens (`/e/[token]`), not API keys.

### Files, media & image annotations (built 2026-09/10)
One storage root (`UPLOAD_PATH`; `lib/storage.ts` `storageDir` + traversal
guard) — server code must never write `public/uploads`. `sharp` compresses
images on intake (`upload-image.server.ts`), `ffmpeg` transcodes phone videos
(`video-transcode.ts`, 2 tests; 200MB cap). `GET /api/upload/[filename]?w=`
serves files + cached `.thumbs` (`lib/image-thumb.ts`, 4 tests).
**File usage** (`lib/file-usage.ts`) maps a file basename to the records that
reference it; the ADMIN-only **Settings → FILES** tab (`FileBrowser`,
`/api/admin/files(+/download|/usage)`) browses/deletes, refusing to delete
files still in use. `MediaLibraryModal` reuses existing uploads.

**Image annotations** — `ImageAnnotation` (`usageKey` + `imageUrl` + `data Json`,
`@@unique([usageKey, imageUrl])`) stores non-destructive vector layers
(0–1 coordinates, arrows/text/shapes) drawn over any uploaded image.
`lib/image-annotations.ts` (24 tests, pure) has the geometry + hit-testing +
`normaliseAnnotation` sanitiser; `ImageAnnotator` edits (ADMIN-only write),
`AnnotatedImage` renders read-only everywhere (worker reader, guide PDF).
Usage keys: `guide-step:<id>`, `guide-row:<id>:<col>`, `menu-item:<id>`,
`inventory-item:<id>`. Routes: `/api/admin/image-annotations` GET/PUT (PUT with
empty data soft-deletes the layer).

### Release update verification (#76, built 2026-11)
An ADMIN-only **Settings → UPDATES** tab (no sidebar entry) is the
"verify every shipped change in production" worklist. Content is the committed
GitHub snapshot `apps/web/content/release-updates.json`, so production never
calls GitHub and no token is needed.

- **Snapshot** — `scripts/sync-github-updates.mjs` (`npm run sync:updates`)
  runs `gh issue list --state all --limit 500 --json
  number,title,state,labels,url,closedAt`, writes the snapshot with
  `version` from `apps/web/version.json` (fallback: timestamp) plus
  `generatedAt`/`repo`. Review the JSON diff in the PR before shipping; the page
  shows `RELEASE <version>` + `GENERATED <date>`.
- **State** — `UpdateConfirmation` (global, no `venueId`): `version`,
  `issueNumber`, `staffId`, `confirmedAt`, optional `note`, soft delete,
  `@@unique([version, issueNumber, staffId])`, index `(staffId, version)` +
  `Staff.updateConfirmations`. Per-admin (mirrors `NoticeAck`), so one admin's
  tick never hides work from another. Ticks stay keyed to the version they were
  made against; a new snapshot starts a new batch and old ticks remain audit
  data.
- **Pure helpers** — `lib/release-updates.ts`: `parseArea` (`[AREA]` title
  prefix → uppercase; no prefix = `OTHER`), `normaliseSnapshot` (tolerant parse,
  drops bad/duplicate rows), `filterReleaseIssues` (CLOSED/OPEN + search),
  `groupReleaseIssues` (workflow order, OTHER last), `releaseProgress`,
  `versionMatches`, `confirmedIssueSet`.
- **Routes** — `GET /api/admin/updates` returns the snapshot + this admin's
  confirmations + progress over CLOSED issues; a stale `?version=` returns 409.
  `PUT /api/admin/updates/[issueNumber]` `{ version, confirmed, note? }`
  validates the issue exists, upserts on confirm (reviving a soft-deleted row)
  and soft-deletes on untick. Both are ADMIN-only (401/403).
- **UI** — `ReleaseUpdatesClient`: grouped by `[AREA]`, CLOSED by default with
  an OPEN toggle, search, progress bar, issue links, live per-row checkbox
  (optimistic tick → `SAVING…`/`SAVED`, revert + inline error on failure).
  `START NEW RELEASE` re-fetches the current committed snapshot.

### EOD Reconciliation (`/api/admin/inventory/reconcile`)
Aggregates exploded ingredients from completed orders, tallies `requiredBaseQty` per inventory item, and (since #118) adds each selected product option's optional drawdown via `lib/order-drawdown.ts`/`order-drawdown.server.ts` (gram-aware; unmapped choice is a no-op). Returned as reconciliation report. **Read-only** — deferred inventory deduction is still not built (#116).

### FOH Operations View — superseded by the Orders rework
The old ORDERS / FOH VIEW two-tab layout is gone. FOH is now one of the four
view renderers on `/admin/orders` (see "Orders Rework — Phase 4"), fed by
`GET /api/admin/orders?date=` along with every other view.

> **Orphan:** `GET /api/admin/orders/foh` still exists but nothing calls it —
> the rework replaced its only consumer. Kept rather than deleted because it
> predates this work; safe to remove once you're confident nothing external
> depends on it.

### Kitchen Worker View (`/w/kitchen`)
`GET /api/worker/kitchen` (JWT via `jose`) returns today's order items grouped by table with dietary badges, unassigned items section, and prep totals grid. Auto-refreshes every 15s. The worker dashboard has a KITCHEN tile (the old `WorkerHamburgerMenu.tsx` is **dead code** — no longer imported anywhere). Admin nav has KITCHEN under Dashboard.

**Live status tracking (#120, built 2026-11).** The `KitchenStatus` enum (PENDING/COOKING/READY/SERVED) already sat on `WooOrderItem.kitchenStatus` but was dormant; it now has writers and reads.

- `WooOrderItem.kitchenStatusAt DateTime?` + `kitchenStatusById String?` (a plain Staff id, attribution only) — additive `db push`, no backfill.
- `lib/kitchen-status.ts` is the single pure rule: statuses/labels/tones, qty-weighted `counts` deduped by line id, and the waiting flags READY > 5 min / COOKING > 20 min.
- `GET /api/worker/kitchen` is venue-local (`getTodayDate(venue.timezone)`) — `serviceDate` primary with a legacy `fulfillmentDate` fallback — excludes cancelled and soft-deleted orders, and returns per-line `id`, `orderRef`, `kitchenStatusAt`, `byName` plus root `counts`.
- `PATCH /api/worker/kitchen/[id]` `{ status }` is the only writer: any authenticated worker in the venue, 400/404/409, and an unchanged status is a no-op. Status follows the order until it is finalised (no daily reset).
- `WorkerKitchenClient` gives each line COOK/READY/SERVED (44 px, `aria-pressed`) with a 15 s live refresh, an optimistic write + rollback and waiting colour; PREP TOTALS is unchanged. Help `ops-orders-bookings` updated.

## 2026-10-10 UI/UX PASS (all built)

- **Tasks & Checklists scroll fix.** `TasksClient` no longer clips the two-column
  grid to `calc(100vh - 10rem)` + `overflow: hidden` — the page scrolls normally
  and the sticky checklist panel keeps its own internal scroll, so long lists
  (16+ steps) always reach SAVE on desktop and mobile.
- **Guide PDF multi-image / large-image fix.** `lib/guide-pdf.ts` `imageFormat`
  now detects WEBP/GIF (jsPDF was being told everything non-PNG was JPEG, so
  those photos silently vanished); `loadImageDataUrl` no longer drops files
  over the old 2MB cap — big images are re-encoded to JPEG via `sharp`.
  Guide-level PDF attachments are merged into downloads (`mergePdfBuffers`).
- **Customisable dashboard.** `DashboardClient` renders a registry of widgets
  (`lib/dashboard-widgets.ts`: SUMMARY, ATTENTION, PROGRESS, BOOKINGS, ORDERS,
  EVENTS, TRAINING, STOCK, FOOD_SAFETY, LIVE_FLOOR, MISSED, RECENT,
  BY_DEPARTMENT) with drag-to-reorder and show/hide in CUSTOMIZE mode, saved
  per staff in `Staff.dashboardLayout Json?` via `GET/PUT /api/admin/dashboard/layout`.
  Extra data comes from `GET /api/admin/dashboard/widgets` (today's bookings/
  orders, upcoming events, open HsAlerts, clocked-in count, training summary).
- **Budget opens on the current month.** `/admin/budget` redirects to
  `/admin/budget/[year]/[month]`; the 12-month landing (`BudgetLandingClient`)
  is deleted. `BudgetMonthSelector` is now a DateNav-styled month bar
  (`<< YEAR · < MONTH · THIS MONTH · MONTH > · YEAR >>`) — no grid.
- **Recipes are prep-only.** The RECIPES tab authors recipes/BOM; the MENU ITEMS
  tab lists every sold product, including `recipeId: null` products from menu
  import / Woo sync. There is no LINK TO MENU control in the recipe editor.
- **Product detail fields + equipment links.** `MenuItem.tastingNotes`,
  `vintage`, `howToServe` + `MenuItemInventoryItem.qty/note/deletedAt` (the
  long-orphaned model is now live). Edited from the Menu Items page PRODUCT INFO
  (`MenuItemDetailsModal` + `MenuItemEquipmentEditor`, routes
  `GET/PUT /api/admin/menu-items/[id]/equipment`) and from a menu line via
  PRODUCT INFO. Product-reference tables gain derived MENU_FIELD columns
  TASTING_NOTES / VINTAGE / HOW_TO_SERVE / EQUIPMENT (defaults updated).
- **Guide-level PDF + external URL.** `Guide.pdfPath` (uploaded via
  `POST /api/admin/guides/[id]/attachment`, merged into the guide PDF download)
  and `Guide.pdfUrl` (external link). Both surface in the admin editor and the
  worker/admin reader (`GuideReaderContent`).
- **Gift-card live preview in a chrome-free viewer.** `POST
  .../gift-card-templates/[id]/preview` accepts `values` so the issue popup
  previews the data being typed (debounced). All gift-card previews render in
  `components/ui/PdfCanvasViewer` (pdf.js, no toolbar; scroll, ctrl+wheel
  zoom, pinch/double-tap zoom, drag-pan; worker at `public/pdf.worker.min.mjs`,
  copied by `scripts/copy-pdf-worker.mjs` on predev/prebuild). New dep: `pdfjs-dist`.
- **Seamless admin ⇄ worker switching.** `POST /api/worker/switch` mints a
  worker session for the signed-in admin/manager (no PIN); AdminNav has
  WORKER VIEW →, the worker dashboard has ADMIN → for managers. Explicit
  sign-out clears BOTH sessions (admin sign-out also calls `/api/worker/logout`;
  the worker dashboard posts `{ all: true }`), while the worker inactivity
  timers still clear only the worker cookie.
- **Landing page.** Worker-first full-screen entry; the admin email/password
  form now lives behind a discreet `ADMIN LOGIN` button in a modal.
- **Staff: Software Role vs Positions.** Form labels and the staff table now
  separate `SOFTWARE ROLE` (ADMIN/MANAGER/STAFF) from `POSITIONS`.
- **Training STATUS tab + board (updated 2026-10-29).** `TRAINING_TABS` gains STATUS;
  `TrainingStatusClient` shows every active staff member's required/missing/
  stale-guide counts, the **titles** of missing/stale guides and open
  follow-ups as GREEN (good) / YELLOW (bits to work on) / RED (retraining or
  overdue), grouped by derived Position (same `lib/staff-groups.ts` rules as
  availability/roster) with on-shift people first inside each group. Each row
  has **MANAGE GUIDES →**, which opens the existing `StaffGuidesModal` (mark
  trained / sign off / revoke / assign) so training can be completed without
  leaving the board, plus **SHOW GUIDES ▼** to expand that person's guides
  grouped by folder with a TRAINED / TO DO / RETRAIN state per guide (lazy
  loaded from `GET /api/admin/staff/[id]/guides`). It also renders the
  **SECTION REVIEWS** strip
  (confirm/dismiss/reopen pending section-work reviews — see "Section-work
  reviews"). Staff rows come from `GET /api/admin/training/status` backed by
  `lib/training-status.server.ts` (pure rules + sort in `lib/training-status.ts`);
  reviews come from
  `GET /api/admin/section-work?status=ALL` (the single reconcile path). Managers
  reach the same board via the dashboard **TRAINING STATUS** tile or
  `/w/training-status` (rendered inside the worker chrome); it is no longer
  linked from the worker `/w/guides` header.
- **Notices grouping.** Worker notices split into PINNED (top) / unread /
  READ / ACKNOWLEDGED (bottom group) via `lib/notice-groups.ts`.
- **Drag-reorder lists.** Guide steps reorder by drag or ↑/↓ in both editors
  (admin `GuidesClient`, worker `WorkerGuideEditor`).

## 2026-10-13 ROSTER + AVAILABILITY PASS (all built)

- **Drag-fill handles** on every shift block and admin availability day cell —
  drag the corner arrow to copy the shift/settings across cells (roster: days +
  staff rows; availability: days for the same person, admin only). Both copy and
  move drags ask for confirmation; a series availability day additionally offers
  a weekly-series copy or a one-off copy. Worker availability has no drag-fill.
  Shared `lib/cell-fill.ts` rectangle helper; roster copies skip time-off cells.
- **Drag shifts onto other people** — a shift block can be dropped on another
  staff row/day to move it; `PUT /api/admin/shifts/[id]` accepts `staffId`.
- **Role auto-fill** — the shift modal seeds Role from the person's top-ranked
  Position (and loads the shift's stored role + note when editing).
- **Open-shift ↔ roster sync** — manually assigning a shift to an event consumes
  a seat (`fillSeatForShift`); deleting or unlinking the shift re-lists it and
  resets the APPROVED claim so the worker can re-claim.
- **Availability weekly request cut-off** — `Venue.availabilityCutoff` (weekday +
  time) flips a week's worker changes from auto-approval to edit requests once
  the deadline passes; edited in Settings → GENERAL → ROSTER AVAILABILITY with
  a worker deadline banner.
- **DateNav** — quick links are mode-aware (day shows DAY/WEEK, week shows
  WEEK/MONTH, month steps months) and emit whole periods — clicking WEEK no
  longer collapses the view to a single day. The SELECT popover opens in the
  mode currently displayed (week stays week).
- **Series day detach** — choosing JUST THIS DAY on a series occurrence breaks
  that day out of the series (standalone row), so later FROM/ALL series changes
  don't override it; later series changes skip it. The editor says so inline.
- **Series end preview** — changing a no-end series to a fixed end with FROM
  scope now previews the resulting `ENDS dd MON yyyy` date, as a new series does.
  While CHANGE SERIES END is armed, JUST THIS DAY is disabled and the scope
  auto-moves to FROM — a single-day edit cannot carry an end change.

### Weather week strip aligned with the grids (#446)

`WeatherWeekStrip` (`components/admin/WeatherStrip.tsx`) supports an aligned
mode (`nameColumnWidth`, `minDayColumnWidth`): a full-width first grid row
(`gridColumn: '1 / -1'`) whose inner grid uses the host grid's template and
minWidth, non-sticky, so each day cell lines up with its Mon–Sun column
inside the existing capped scroller. Rendered as the first grid child in
`RosterClient` (220/140) and `AvailabilityAdminClient` (`NAME_COL`/`MIN_DAY_COL`);
out-of-forecast days show `—`; hidden when weather is unconfigured;
worker `/w/availability` unchanged. No schema/API change.

## 2026-10-27 TASKS AUTHORING PASS (#8, #19, #4 gaps, #16 — built)

- **Worker task/list authoring is permission-gated.** `lib/worker-task-access.ts`
  (pure) + `lib/worker-task-access.server.ts` mirror the guide-access pattern:
  ADMIN/MANAGER pass; floor STAFF need `execution.tasks.create|edit|delete`.
  List create accepts CREATE **or** EDIT (the admin route has always used
  `.edit`); list edit/activate = EDIT; deletes = DELETE. `GET /api/worker/tasks`
  returns an additive `access` object and `/w/tasks` passes the same flags from
  the server, so EDIT MODE and every action use grants, not the role alone.
- **Direct add-to-list.** The worker checklist editor has `+ CREATE NEW TASK`
  (opens the task modal pre-scoped to the list's department/section). SAVE
  appends the returned id to the live selection, refreshes the edit data, and
  keeps the list open. The task persists even if the list is cancelled; the
  editor says so. Selected list rows also have EDIT.
- **TaskGuide parity.** The worker competency picker now sends
  `competencyGuideIds` and the worker POST/PUT write
  `TaskGuide.isRequiredForCompetency` (same junction as admin). The legacy
  `requiredTrainingIds` field is still accepted but treated as an alias for
  Guide ids (it always carried Guide ids from the old worker picker); it no
  longer writes `TaskRequiredTraining`/`TrainingModule`. Those legacy rows are
  still READ for display (the worker list still falls back to
  `trainingModules`, and `?edit=1` still returns `requiredTraining`), but the
  worker never writes or deletes them. Edit-mode rows show linked guide titles +
  the task ON/OFF toggle.
- **Venue-checked writes.** Worker task/list POST/PUT validate every incoming
  `departmentId`, `sectionId` and `competencyGuideIds` entry against the
  session venue + `deletedAt: null` (`lib/worker-task-refs.server.ts`) before
  writing. List POST/PUT reject duplicate `taskId`s and validate each task
  belongs to the worker's venue (duplicates are an error, not deduped).
- **List parity.** New `POST/DELETE /api/worker/checklists/[id]/activate`
  mirrors the admin activation. The worker list editor offers ACTIVATE NOW /
  DEACTIVATE only for lists that have an `appearFromTime` (the control is
  hidden otherwise), and compares against the server-supplied venue-local
  `activatedToday` — never the phone's UTC day.
- **`?edit=1` scope.** `GET /api/worker/tasks?edit=1` now requires an authoring
  grant and returns every non-deleted task in the venue (admin parity),
  including `taskGuides.guide`.
- **#19 — live available-task filter.** The admin left list hides tasks in the
  live `clSelected` set (not the `clEditing.tasks` snapshot), works for a brand
  new list (`clEditing === 'new'`), and the usage filter resets to `nolist` on
  close/save.
- **#4 gaps closed.** `DELETE /api/admin/tasks/[id]/progress` (guard
  `execution.tasks.edit`) clears a stale `TaskProgress` row; the admin task row
  shows `IN PROGRESS · <name>` + CLEAR. Report totals are DONE-only:
  `lib/report-filters.ts` builds `{ all, done }`, `/api/admin/reports` returns
  `total` (DONE) and `recordsTotal` (all outcomes for the list/pagination), and
  the page labels them separately. The report list keeps every outcome (and the
  CSV keeps its Outcome column) and now renders an OUTCOME badge per row so
  non-DONE records are distinguishable. Chrome is tested in
  `WorkerDashboardClient.test.tsx` (bottom bar hides on `worker-immersive`;
  browser back re-arms `/w/dashboard`).
- **#16 scroll/state.** `TasksClient` keeps the window + sticky-panel scroll in
  `sessionStorage` (`hospo-tasks-scroll:*`) and restores it after the lists
  finish loading (`loading === false`), not on mount while the page is empty.
  Scoped to the Tasks page; no SPA rewrite.

## FUTURE INTEGRATION STUBS

| Stub | Location | Phase |
|---|---|---|
| Passkeys / WebAuthn login | Admin + worker login upgrade (alongside email/password + PIN) | 2 |
| Push notifications | Not yet wired | 2 |
| S3 file uploads | `UPLOAD_PROVIDER=s3` env var stub | 2 |
| Sensor loggers (ESP32) | LOGGERS tab is a placeholder; no `/api/sensors/*` | 5 |
| SwiftPOS deep sync | Roster data → automatic task assignment | 5 |
| Auto inventory deduction | EOD reconcile is read-only; nothing mutates stock | 5 |
| MyHR onboarding export | Generate onboarding doc from guides | 3 |
| Loaded Reports integration | Export format compatible with Loaded accounting | 4 |
| Microsoft Graph API | Read emails and calendar events (no LLM, read-only) | 5 |
| Microsoft Teams notifications | Send task overdue alerts to Teams channels | 5 |
| Outlook calendar sync | Overlay venue events on task schedule view | 5 |
| Multi-tenant SaaS mode | White-label per business, isolated data per tenant | 6 |
| Mobile app wrapper | Capacitor or React Native shell around worker view | 6 |
| Offline support | Service worker caching for unreliable wifi | 6 |

> Built since the original stub table: budget splitter, labour cost visibility
> (`lib/roster-math.ts`), role-based permission system (`StaffPermission` +
> registry), public API (`ApiKey`), food-safety diary (delivery + reading
> tasks), SwiftPOS sales/drawdown reporting, SwiftPOS staff sync
> (Settings → SWIFT POS → STAFF SYNC), SwiftPOS menu-item linking
> (Settings → SWIFT POS → MENU LINKS), live kitchen dockets
> (Ops → Orders → DOCKETS) and inventory delete protection (#117).

## TESTING

Every code change that touches component logic or hooks MUST include a Vitest
regression test. No test, no merge.

**Stack:** `vitest` + `@testing-library/react` + `jsdom`
**Config:** `apps/web/vitest.config.ts`, setup via `apps/web/vitest-setup.ts`
**Location:** test files live alongside components (e.g. `FloorPlanEditor.test.tsx`
next to `FloorPlanEditor.tsx`).
**Scale (2026-11):** 377 test files / 3,278 cases across `lib`, route handlers and components.

```bash
npm run test          # runs all tests once (also: npm run test in root via turbo)
npm run test:watch    # watch mode (inside apps/web)
npm run lint          # catches hook violations statically (react-hooks/rules-of-hooks: error)
```

**Hook-order regression test pattern:**
Mount a component with a prop that triggers an early return (0 hooks), then
`rerender` with a prop that skips the early return (≥1 hook). Vitest catches the
resulting React #310 error ("Rendered more hooks than during the previous render")
as an unhandled render exception and fails the test.

**Pre-push checklist:**
Local checks are the gate. Run `scripts/agent/check.ps1` (add `-Build` when the
change could affect the Next.js build). GitHub does not gate merges: `develop`
has no branch protection and pull requests do not run `CI`. The
`Build and publish image` workflow re-runs lint, type-check and tests on every
push to `develop`/`main` before it publishes, so it is the backstop.

## TEST COVERAGE

Every new pure function or hook-bearing component MUST have a corresponding
`*.test.ts` (lib) or `*.test.tsx` (component) file alongside it. Run the suite
locally with `scripts/agent/check.ps1`; that is the gate.

### Lib Files

| Target | Coverage |
|---|---|
| `lib/array.ts` — `moveItem` | ✅ |
| `lib/cell-fill.ts` — `fillRect`, `fillTargets`, `inFillRect` (drag-fill rectangles), `dayRange`, `toggleSelection` (bulk-clear selection) | ✅ (11 tests) |
| `lib/availability-comments.ts` / `availability-comments.server.ts` - source/limit + real calendar-date validation; mirror the newest live body onto notes | ✅ (2 + 2 tests) |
| `lib/availability-series.test.ts` — declared series start/range expansion (FROM/ALL), overlap detection, takeover/merge planning, re-pinning | ✅ (17 tests) |
| `lib/availability-leave.test.ts` — time-off invariant helpers, leave comment bodies, approval/request chips, processed-marker rules | ✅ (13 tests) |
| `lib/availability-locks.test.ts` — lock counts, `LOCKED n× · LAST UNLOCKED`, history labels, caps + filters | ✅ (14 tests) |
| `packages/db/prisma/availability-comment-backfill.ts` - legacy column conversion, deterministic refs, tombstone/legacyRef boot planner | ✅ (11 tests) |
| `lib/use-scroll-restore.ts` — `captureScroll`, `restoreScroll`, `useScrollRestore` (in-place refresh) | ✅ (4 tests) |
| `lib/use-live-refresh.ts` — `shouldPoll` + `useLiveRefresh` (visibility-gated interval, focus/visibility refresh, SSE `streamUrl` open/message debounce/error fallback, cleanup) | ✅ (13 tests) |
| `lib/task-live.ts` — revision part/format, order-independent `ChecklistTask` hash, per-venue hub (fan-out only on change, timer stop on last unsubscribe, injectable compute/timers) | ✅ (14 tests) |
| `lib/booth-trace.ts` — `traceBoothPerimeter` | ✅ |
| `lib/breaks.ts` — `nzBreakEntitlement`, `shiftHours`, `formatBreaks` | ✅ |
| `lib/budget-math.ts` — `generateDailyBudgetsNormalized`, `computeBreakdowns` | ✅ |
| `lib/dashboard-widgets.ts` — registry, `parseDashboardLayout`, `moveWidget`, `visibleWidgets` | ✅ (6 tests) |
| `lib/training-status.ts` — `trainingLevel`, `sortTrainingRows` | ✅ (5 tests) |
| `lib/guide-warnings.ts` — warning kinds, plain-English reasons, filter/sort/folder grouping, per-guide training state | ✅ (12 tests) |
| `lib/guide-warnings.server.ts` — create filters (PUBLISHED/tracked/duplicate/inactive/cross-venue), assignment upsert, resolve transitions + 409 | ✅ (9 tests) |
| `lib/notice-groups.ts` — `groupWorkerNotices` | ✅ (4 tests) |
| `lib/notice-visibility.test.ts` / `worker-notice-access.test.ts` / `notice-responses.test.ts` / `notice-audiences.server.test.ts` — visibility defaults + role gates, worker notice access matrix, shared applicable-staff resolver | ✅ (40 tests) |
| `lib/staff-events.ts` — event field builder, response window/validation, wall-clock now, attendee resolution, attendance counts, ICS escaping, UTF-8 octet folding, UTC DTSTAMP | ✅ (29 tests) |
| `lib/staff-events.server.ts` — invite materialisation (audience ∪ explicit, retire pending, explicit-empty → whole venue), linked Notice sync | ✅ (11 tests) |
| `lib/import/staff-event.ts` — email prompt, tolerant event parse, title+date match | ✅ (8 tests) |
| `lib/recipe-import.ts` — `missingProductFields` | ✅ (3 tests) |
| `lib/budget-lines-import.ts` — `parsePnlRows`, `findMonthRow`, `assignParentIndexes`, `monthYearForName`, `buildLineTree`, `treeTotal` | ✅ (18 tests) |
| `lib/calendar.ts` — `monthDays`, `isValidTime`, `dateKeysBetween` | ✅ |
| `lib/recurrence.test.ts` / `calendar-notifications.test.ts` — RRULE subset expansion (daily/weekly/interval/byday/until/count, date-only UNTIL, block repeats), notification targeting/visibility rules | ✅ (38 tests) |
| `lib/checklist-pdf.ts` — `generateChecklistPdf` (A4 printable checkbox list), `checklistPdfToBuffer` | ✅ (4 tests) |
| `lib/ical.ts` — `feedsForVenue`, `googleEmbedToIcal` | ✅ |
| `lib/room-names.ts` — human vs calendar-identifier names, feed name suggestion | ✅ |
| `lib/scheduling.ts` — `isTaskDueOnDate`, `describeSchedule`, `formatDateKey` | ✅ |
| `lib/utils.ts` — all 8 exports | ✅ |
| `lib/training.ts` — REMOVED with the legacy training UI | — |
| `lib/retrain.ts` — `postRetrainNotice` | ✅ |
| `lib/demo-block.ts` — `shouldBlockDemoWrite` | ✅ (14 tests) |
| `lib/worker-session.ts` — `workerCookieSecure`, `createWorkerSession` / `getWorkerSession` round-trip, cookie maxAge | ✅ |
| `lib/worker-session-timeout.ts` — venue timeout clamp/fallback, `expiresAt`, refresh interval + throttle | ✅ |
| `lib/followups.ts` — `checkUntrainedOnCompletion` (reads `TaskGuide`) + day-aware MISSED progress | ✅ (9 tests) |
| `lib/task-progress.ts` — `progressDayKey`, `isProgressLive`, `isStaleProgress`, `carryTaskToday` (day-aware PARTIAL / multi-day) | ✅ (15 tests) |
| `lib/guides.ts` — `guideSource`, `guideAppliesTo`, `guideWhereOr` | ✅ (25 tests) |
| `lib/guide-links.ts` — `groupTargetIdsByKind`, `attachTargets`, `targetKey` | ✅ (14 tests) |
| `lib/pathway-progress.ts` — `resolvePathwayProgress`, `findPathwayCycle`, `levelForPoints`, `nextLevelThreshold` | ✅ (28 tests) |
| `lib/training.ts` — REMOVED with the legacy training UI | — |
| `lib/external-sync.ts` — `syncVenueCalendar`, disabled `calendarImportEnabled` no-op | ✅ |
| `lib/ivvy.ts` / `lib/ivvy.server.ts` — signing/paging/parsers, request bodies (`perPage`, BEO `venueId`), flat filters, sync/sweep/BEO cache | ✅ (65 tests) |
| `lib/calendar-feed-migration.ts` — disabled/existing/legacy feed planning | ✅ (5 tests) |
| `lib/floorplan-inventory.ts` — `calculateSetupInventory`, `computeSetupSectionTotals`, `pointInPolygon`, geometry fns | ✅ (49 tests) |
| `lib/furniture.ts` — `outlineOf`, `logicalEdges`, `pointAtPerimeter`, `projectToPerimeter`, `defaultChairSlots`, `chairWorldPlacements`, `chairTFromWorld`, `validatePolygon`, chair-set editing | ✅ (66 tests) |
| `lib/furniture.ts` — `setupItemFurnitureKey` (null-key trap) | ✅ (6 tests) |
| `lib/floorplan-chairs.ts` — `adjustEdgeChairs`, `defaultEdgeChairs`, `maxChairsForEdge` | ✅ (11 tests, deprecated with `chairEdges`) |
| `lib/auto-seat.ts` — `planAutoSeat` (bin-packing layout) | ✅ (7 tests) |
| `lib/inventory-engine.ts` — `explodeRecipe` (recursive BOM explosion) | ✅ (5 tests) |
| `lib/customer-match.ts` — `normaliseEmail`, `normalisePhone`, `buildCustomerKeys`, `findMatch`, `fieldsToEnrich`, `resolveCustomer` | ✅ (27 tests) |
| `lib/woo-meta-map.ts` — `resolveMetaMap`, `readMeta`, `parseServiceDate/Time`, `parsePartySize`, `parseFulfillmentType`, `resolveOrderMeta` | ✅ (30 tests) |
| `lib/menu-rules.ts` — `validateOrderAgainstMenu`, `menuAllowsPartySize`, `describePaxRange` | ✅ (19 tests) |
| `lib/order-views.ts` — `aggregateDishTotals` (incl. option breakdown), `aggregateCategoryTotals`, `collectAllergenAlerts`, `groupByTable`, `groupByTimeSlot`, `summarise`, `applyFilters` | ✅ (38 tests) |
| `lib/order-options.ts` — snapshot normalise, price delta, describe, toggle, sort, live validate (required/min/max/default/unknown, multi-select defaults) | ✅ (19 tests) |
| `lib/order-options.server.ts` — own/shared/missing product load, price map, empty short-circuit | ✅ (3 tests) |
| `lib/order-drawdown.ts` — choice qty, gram-aware base units, merge with recipe explosion, unmapped no-op | ✅ (11 tests) |
| `lib/order-drawdown.server.ts` — choice-id mapping, UOM/density passthrough, dedupe/empty | ✅ (2 tests) |
| `lib/order-booking-link.ts` — `findBookingForOrder`, `autoLinkBooking` | ✅ (11 tests) |
| `lib/beo-blocks.ts` — `BEO_BLOCKS`, `blockDef`, `normaliseConfig`, `stripBoundFields`, `makeBlock`, `moveBlock` | ✅ (32 tests) |
| `lib/beo-links.ts` / `beo-pdf.ts` — link grouping / BEO PDF variants | ✅ (8 + 11) |
| `lib/event-flow.ts` / `event-pricing.ts` / `event-share.ts` | ✅ (6 + 10 + 8) |
| `lib/service-schedule.ts` / `service-windows.ts` / `service-seating.ts` | ✅ (19 + 20 + 11) |
| `lib/availability.ts` / `availability.server.ts` — window algebra, free-window state (PARTIAL) + plan→execute + weekly cut-off gate + series-day detach + edit-proposal→entry mapping + add-window splitting + quick-pick preset sections/audience filtering/toggle | ✅ (129 + 127 tests) |
| `lib/event-roster.ts` — area resolution + per-day event buckets | ✅ (11 tests) |
| `lib/manual-event.ts` — validation, UTC date/time mapping, capacity check | ✅ (9 tests) |
| `lib/calendar-feeds.ts` — feed URL expansion, room naming | ✅ (9 tests) |
| `lib/open-shifts.ts` / `open-shifts.server.ts` — seat expansion, claimable rules, find/claim/approve/cancel | ✅ (12 + 19 tests) |
| `lib/event-roster.ts` — room/day grid, multi-day + all-day mapping, room matching | ✅ (10 tests) |
| `lib/roster-math.ts` / `roster-pdf.ts` / `staff-rate.ts` | ✅ (14 + 2 + 5) |
| `lib/roster-hours.ts` — goal collection, hour-target status (none/under-min/under-goal/met/over), labels, tone, hour-target parsing | ✅ (12 tests) |
| `lib/roster-template.ts` — day-index mapping, week normalisation, template apply/copy planning, staff skips, date/mode validation | ✅ (10 tests) |
| `lib/roster-slot.ts` — slot validation (name/times/break/headcount), seat planning (dedupe/skips/unfilled/max), description | ✅ (11 tests) |
| `lib/nz-payroll.ts` / `payroll.ts` — PAYE/ACC/KiwiSaver engine + payrun bridge | ✅ (26 + 6) |
| `lib/food-safety.ts` — verdicts, GFMP defaults, health metrics | ✅ (37 tests) |
| `lib/unit-convert.ts` — grams canonicalisation + UOM kind helpers | ✅ (37 tests) |
| `lib/ingredient`/`llm-prompt.ts` — density prompt build/parse | ✅ (8 tests) |
| `lib/menu-cogs.ts` / `menu-lines.ts` / `menu-serves.ts` / `menu-sync.ts` | ✅ (8 + 9 + 10 + 9) |
| `lib/import/similarity.ts` / `menu-item.ts` — normalisation, Jaccard/Levenshtein, near-copy match, flat-product parse, CREATE/UPDATE/SKIP defaults | ✅ (12 tests) |
| `lib/import/recipe.ts` — prompt, tolerant recipe parse (duplicates, missing yield unit), exact/ambiguous/similar matching, reference resolution (unknown target/unit → row ERROR), pure `unitKindMismatch` | ✅ (15 tests) |
| `lib/import/markdown.ts` — MD subset → sanitised HTML (headings/lists/bold/italic/links/escaping), guide H1/H2 split, plain-text title fallback | ✅ (9 tests) |
| `lib/import/task.ts` — prompt, day-name/number parsing, completion/schedule/monthly validation, matching, department/section/checklist resolution | ✅ (12 tests) |
| `lib/import/guide.ts` — JSON + Markdown guide parse, audiences/links parsing, PRODUCT_REFERENCE rejection, matching, audience/link/folder resolution, NOBODY WILL SEE THIS warning | ✅ (14 tests) |
| `lib/gift-card-numbers.ts` / `gift-card-template.ts` / `gift-card-history.ts` / `gift-cards-woo.ts` / `gift-cards.ts` | ✅ (10 + 16 + 3 + 8 + 9) |
| `lib/pdf-zoom.ts` — scale clamp, pinch ratio, zoom-around-point scroll, double-tap toggle | ✅ (14 tests) |
| `lib/guide-pdf.ts` / `guide-types.ts` / `guide-folders.ts` / `guides.server.ts` / `guide-media.ts` | ✅ (13 + 4 + 7 + 3 + 6) |
| `lib/reference-table.ts` — derived MENU_FIELD columns + sanitisation | ✅ (19 tests) |
| `lib/rich-text.ts` — `sanitiseRichText` allowlist | ✅ (13 tests) |
| `lib/item-location.ts` — storage-location / linked-item formatting | ✅ (8 tests) |
| `lib/menu-item-allergens.ts` — recipe-derived allergens | ✅ (3 tests) |
| `lib/room-setup.ts` — room label, pax/style, photo URL sanitising, input normalisation | ✅ (9 tests) |
| `lib/checklist-activation.ts` — venue-local date activation, custom schedules, event windows (timed/all-day/multi-day/closed), next-open labels | ✅ (24 tests) |
| `lib/task-outcomes.ts` — outcome hierarchy, DONE-always, reason validation, open-list policy | ✅ (12 tests) |
| `lib/task-subtasks.ts` — max-depth-1 parent validation, parent options, parent/child ordering, cross-list labels | ✅ (11 tests) |
| `lib/task-groups.ts` / `task-groups.server.ts` — label normalisation/grouping, bulk NOT_REQUIRED plan (eligibility, skips, reason gate), checklist-scoped write | ✅ (pure + server tests) |
| `lib/position-requirements.ts` — required guides + readiness resolver | ✅ (6 tests) |
| `lib/section-work.ts` / `section-work.server.ts` — section eligibility, evidence signatures, reconcile/confirm/dismiss/reopen, transition guards, soft-delete restore | ✅ (8 + 21 tests) |
| `lib/staff-groups.ts` — derived position grouping | ✅ (14 tests) |
| `lib/permissions/registry.ts` — `PERMISSION_TREE`, presets, `completeGrantSet` | ✅ (16 tests) |
| `lib/image-annotations.ts` / `image-thumb.ts` | ✅ (24 + 4) |
| `lib/tips.ts` / `swiftpos.ts` / `swiftpos-staff.ts` / `woo-pairing.ts` / `woo-oauth.ts` / `woo-categories.ts` | ✅ (tested) |
| `lib/worker-tips-access.test.ts` — `resolveWorkerTipsAccess` grant matrix (`allowed` = view, independent approve/issue, ADMIN + unrestricted MANAGER bypass, floor STAFF denied) | ✅ (8 tests) |
| `lib/swiftpos-products.ts` — product parsing, link/orphan/duplicate report, category grouping | ✅ (7 tests) |
| `lib/swiftpos-dockets.ts` — docket parsing (unzoned timestamps), window + supported minutes | ✅ (8 tests) |
| `lib/swiftpos.server.ts` — paged `fetchProducts` cap, `fetchKitchenDockets` window, problem-detail errors | ✅ (6 tests) |
| `lib/video-transcode.ts` / `download-file.ts` / `pdf-safe.ts` / `geo.ts` | ✅ (2 + 4 + 4 + tested) |
| `lib/woo-push.ts` — `mapStatusToWoo`, `buildProductPushPayload` (images, categories, variable products), `pushVariationPrices`, `isSelfEcho` echo guard | ✅ |
| `lib/woo-sync.ts` — `runProductPull`, `upsertProductFromWoo`, `fetchWooCategories`, `fetchProductVariations` | ✅ |
| `lib/internal-cron.ts` — `dueJobs`, `localParts` (scheduler due-checks) | ✅ |
| `lib/parking.ts` — URL/plate validation, venue-local 90-minute window, antiforgery/session/result parsers, cookie jar, health state | ✅ (38 tests) |
| `lib/scan2pay.server.ts` — cookie-jar GET, antiforgery POST, existing-session short-circuit, redirects, payment/confirmation step, failures | ✅ (18 tests) |
| `lib/parking-health.server.ts` — enabled-only runs, daily dedupe, READINESS/FULL/OFF, failure recording | ✅ (11 tests) |
| `lib/parking-kiosk.ts` — kiosk code normalise/validate, plate keypad, countdown/clock formatting | ✅ (9 tests) |
| `lib/parking-kiosk.server.ts` — sha256 hashing, code generation/hint, signed cookie round-trip, tamper rejection | ✅ (6 tests) |
| `lib/staff-parking.ts` — submission errors (plate, duplicate, pending, owner, reason, length), review transitions, add-vs-replace planning, sorting | ✅ (14 tests) |
| `lib/ftp-settings.ts` — email/URL/duration validation, FTP input normalisation, view defaults, kiosk URL | ✅ (10 tests) |
| `lib/rate-limit.ts` — fixed-window allow/block/reset, independent keys, client key | ✅ (5 tests) |
| `lib/parking-live.test.ts` / `parking-live.server.test.ts` — board projection, two-query loader, plate privacy, overnight/inactive handling | ✅ (23 tests) |
| `lib/staff-parking-areas-migration.test.ts` — backfill idempotency, MOVE survives, rename, no-staff-data skip, soft-deleted revive | ✅ (10 tests) |
| `lib/automation/change-set.ts` / `audit.ts` / `lock.ts` / `job.ts` — diff/transitions/parent-child grouping, redaction, claim planning, job scope | ✅ (43 tests) |
| `lib/automation/secret-broker.ts` / `secret-broker.server.ts` / `vaultwarden.server.ts` — contract/typed errors/redaction, opaque refs, CLI flow/fail-closed/timeouts | ✅ (56 tests) |
| `lib/auth.ts` — `authOptions` | ⬜ TODO |

### Component Regression Tests

| Target | Coverage |
|---|---|
| `FloorPlanView.test.tsx` — useMemo callback guard (React #310) | ✅ |
| `FloorPlansClient.test.tsx` — renders with ADMIN/MANAGER roles | ✅ |
| `AdminNav.test.tsx` — renders nav groups | ✅ |
| `FloorPlanEditor.tsx` — 30+ hooks, useMemo, loading gate | ✅ |
| `BudgetPageClient.tsx` — useCallback + useEffect chain | ✅ |
| `PdfCanvasViewer.tsx` — pdf.js viewer source + error fallback, double-tap toggle, two-finger pinch, mouse drag-pan, zoom memory | ✅ (6 tests) |
| `BudgetLinesPanel.tsx` — tree render, totals, add/import flows | ✅ (5 tests) |
| `BudgetImportModal.tsx` — parse preview, include toggles, commit | ✅ (4 tests) |
| `CalendarClient.tsx` — 22 useState | ✅ |
| `CalendarNotificationFormModal.test.tsx` / `CalendarClient.test.tsx` / `WorkerCalendarClient.test.tsx` / `AudiencePicker.test.tsx` — create/edit + recurrence fields, admin notification line/`+N`/legend, worker applicable-only + NEEDS GOT IT, audience selection | ✅ (4 + 5 + 5 + 2 tests) |
| `DateNav.tsx` — mode-aware quick nav (day/week/month), whole-period ranges, popover opens in the displayed mode | ✅ (21 tests) |
| `WorkerTasksClient.tsx` — outcomes, PARTIAL/in-progress, finished collapse + SHOW FINISHED, coloured status boxes, finished-list sort, multi-day editor, settled UNTICK/REOPEN, grant-gated authoring, direct add-to-list, TaskGuide picker, ON/OFF, list activation, subtask grouping/ADD SUBTASK, dual early-return paths, live-refresh on focus + SSE stream message refresh + pause while an editor is open, task groups + bulk NOT_REQUIRED confirmation | ✅ (39 tests) |
| `TasksClient.test.tsx` — #19 live available filter (existing + new list), usage reset, stale PARTIAL clear, multi-day list flag, subtask indent/add/parent picker, scroll restore after load, linked item + rich description | ✅ (15 tests) |
| `MenuItemsClient.test.tsx` — recipe-less product listed and saved with `recipeId: null` | ✅ (1 test) |
| `RecipesClient.test.tsx` — volume/weight display + header opens the shared recipe importer | ✅ (5 tests) |
| `components/import/ImportModal.test.tsx` — generic rows + custom summary, per-row value patch (`REPLACE LINES`) posted to the given endpoint, default menu-item summary, inline field edit posted with the row, parse error | ✅ (4 tests) |
| `WorkerDashboardClient.test.tsx` — iframe bottom-bar hiding + browser-back history guard + live TASKS tile refresh (tile return + window focus + SSE stream message) + new worker tiles (Kitchen, Deliveries, Gift Cards gating, Parking gating/warning + staff-plate-only tile, Training Status manager-only) | ✅ (13 tests) |
| `WorkerParkingClient.tsx` — plate input, arrival quick-adjust, success/duplicate/error cards, service warning, today's list | ✅ (6 tests) |
| `GuestParkingSettings.tsx` — config load/save, toggle, RUN CHECK NOW, health warning, save error | ✅ (5 tests) |
| `KioskParkingClient.tsx` — plate entry, success/already/failed, QR + countdown reset, START AGAIN, staff sheet, 4 hour disabled | ✅ (6 tests) |
| `PlateKeypad.tsx` — letters/digits/edit keys, callbacks, disabled state | ✅ (3 tests) |
| `KioskUnlock.tsx` — code submit, error, changed-code note | ✅ (3 tests) |
| `FtpSettingsClient.tsx` — four areas, kiosk URL/code, save, 4 hour disabled | ✅ (4 tests) |
| `StaffPlatesPanel.tsx` — pending request list, approve with note, entered tick | ✅ (3 tests) |
| `WorkerStaffPlateCard.tsx` — hidden when off, current plate/system state, add/change request | ✅ (3 tests) |
| `ParkingMetricsClient.test.tsx` — REPORT/LIVE tabs, type/status filters, 30 s poll, manual refresh | ✅ (6 tests) |
| `ReportsClient.tsx` — OUTCOME badge distinguishes non-DONE rows | ✅ (1 test) |
| `WorkerSessionGuard.tsx` — idle logout/redirect, activity refresh, refresh throttle, iframe activity relay | ✅ (6 tests) |
| `lib/worker-task-access.ts` — grant matrix (ADMIN/MANAGER bypass, CREATE/EDIT/DELETE, list OR mapping) | ✅ (6 tests) |
| `lib/worker-task-refs.server.ts` — venue checks for department/section/Guide refs | ✅ (6 tests) |
| `lib/task-guides.ts` — competency ids with legacy `requiredTrainingIds` alias, trim, malformed input | ✅ (5 tests) |
| `lib/report-filters.ts` — DONE-only completion metric vs all-outcome audit where | ✅ (4 tests) |
| `OutcomeOptions.tsx` — DONE-always, outcome toggles, reason toggle, inherit/override | ✅ (4 tests) |
| `FloorplanInspector.tsx` — presets, sliders, booth capacity | ✅ |
| `FloorplanToolbar.tsx` — zoom, DIM toggle | ✅ |
| `Button` (ui) — variants, sizes, loading, disabled | ✅ |
| `Input` (ui) — label, error, onChange | ✅ |
| `Select` (ui) — options, placeholder, error, onChange | ✅ |
| `SetupInventoryPanel.tsx` — button states, shortage list, idle, empty, disabled | ✅ (7 tests) |
| `FurniturePalette.tsx` — tiles, availability, drag payload, arming, chair exclusion, filters, polygon render | ✅ (13 tests) |
| `FurnitureShapeEditor.tsx` — preview vs draw mode, live seat/area readout, vertex handles, validation | ✅ (13 tests) |
| `PathwaysClient.tsx` — list, open, board/tree tabs, blocked-node preview, SAVE gating | ✅ (7 tests) |
| `WorkerPathwayTree.tsx` — stage columns, locked node names its blocker, locked stays readable | ✅ (9 tests) |
| `GuideStepLinks.tsx` — kinds, qty prefix, missing target, note vs sub-line | ✅ (8 tests) |
| `PositionsPanel.tsx` — list, ALL DEPARTMENTS, empty state, blank-name guard, POST body | ✅ (5 tests) |
| `GuidesClient.tsx` — folders, publish, product-reference rows, PDF actions | ✅ (10 tests) |
| `ReferenceTableEditor.tsx` — column kinds, derived cells, row editing | ✅ (5 tests) |
| `WorkerGuidesClient.tsx` — BIBLE / MY TREE, folder grouping + drag, edit gating, red guide card + guide reader; no training-status link and no needs-attention strip | ✅ (13 tests) |
| `EventBuilder.tsx` / `PipelinePanel.tsx` / `EnquiriesPanel.tsx` — BEO builder, pipeline board, intake | ✅ (5 + 2 + 4) |
| `AvailabilityBar.tsx` / `AvailabilityDayEditor.tsx` / `WorkerAvailabilityClient.tsx` / `AvailabilityAdminClient.tsx` | ✅ (4 + 30 + 20 + 53) |
| `RosterClient.tsx` / `ClocksClient.tsx` / `PayrollClient.tsx` | ✅ (15 + 5 + 4) |
| `RosterTemplatesModal.tsx` — template list, save current week, apply to target week, REPLACE confirmation, next-week default | ✅ (5 tests) |
| `RosterCopyWeekModal.tsx` — ADD copy, REPLACE confirmation, next-week default | ✅ (3 tests) |
| `RosterSlotsModal.tsx` — slot list, create slot, place slot for selected staff | ✅ (3 tests) |
| `StaffingLinesEditor.tsx` — payload mapping, unnamed-row filter, rows, remove | ✅ (5 tests) |
| `OrderOptionPicker.tsx` — group/choice render, single-select replace, snapshot payload, summary + upcharge, no-groups empty | ✅ (5 tests) |
| `NewOrderModal.test.tsx` — default preselected, total = base + upcharge, POST sends the base unitPrice + snapshot, shaped menu line picker | ✅ (4 tests) |
| `OrderDetailDrawer.test.tsx` — booking controls; chosen options shown; PUT edits snapshot; stored-price base; null-price product fallback | ✅ (8 tests) |
| `EventStaffingModal.tsx` — event info, linked shifts CLAIMED/ASSIGNED, listed-seat lock, FIND STAFF, claims review | ✅ (5 tests) |
| `CalendarEventFormModal.tsx` — create + staffing POST, capacity warning, edit load/PUT | ✅ (2 tests) |
| `WorkerShiftsClient.tsx` — pickup grid, claim/withdraw, conflict warning, confirmed panel | ✅ (5 tests) |
| `TrainingStatusClient.tsx` — status rows + WARNINGS list (flat/folder, grant-gated mark retrained / dismiss) + SECTION REVIEWS strip, CONFIRM/DISMISS/error surfacing, position grouping, guide titles, MANAGE GUIDES modal, `SHOW GUIDES ▼` person → folder-grouped expansion (trained/to-do/retrain, always refetched on expand and after the modal closes) | ✅ (15 tests) |
| `StaffGuidesModal.tsx` — folder grouping + ALL GUIDES flat view, stale red warning reason, mark-for-retraining flow, grant-gated actions | ✅ (3 tests) |
| `StaffEventNoticeCard.tsx` — full inline details, Accept/Decline/Maybe gating, required decline reason, current answer, Add to calendar, closed window, reminder, close-time label fallback | ✅ (9 tests) |
| `StaffEventsPanel.tsx` — event/attendance counts, remind action, attendance popup with decline reasons, forbidden-picker warning | ✅ (3 tests) |
| `WorkerNoticesClient.tsx` staff-event branch — inline details, no GOT IT, accept posts to respond | ✅ (2 tests) |
| `WorkerStaffEventClient.tsx` — detail load, required decline reason, respond payload | ✅ (1 test) |
| `RoomSetupModal.tsx` / `RoomSetupCard.tsx` — editor payload, label preview, photo card, table-plan thumbnail | ✅ (3 + 3 tests) |
| `StaffAccessDrawer.tsx` / `OpsClient.tsx` / `MenusClient` builder components | ✅ (4 + 7 + tested) |
| `SwiftPosMenuLinks.tsx` / `KitchenDocketsClient.tsx` / `MenuItemDetailsModal.tsx` / `SwiftPosStaffSync.tsx` | ✅ (4 + 4 + 1 + 2) |
| `EventShareClient.tsx` / `WorkerEventsClient.tsx` / `WorkerTimeclockClient.tsx` | ✅ (4 + tested) |
| `ImageAnnotator` / `ImagePicker` / `AnnotatedImage` / `MediaLibraryModal` / `Panel` / `Combobox` | ✅ (co-located tests) |
| `AutomationClient.test.tsx` / `InvoiceImportModal.test.tsx` — jobs/runs/change sets/audit drawer, SAVE AS CHANGE SET bridge | ✅ (6 + 4 tests) |

### Route Tests

| Target | Coverage |
|---|---|
| `app/api/admin/availability/route.test.ts` — GET includes the off-range edit request's current row; POST returns the locked-day 409 | ✅ (2 tests) |
| `app/api/admin/availability/review/route.test.ts` — NOTE actions; APPROVE locks only a single day and writes a lock event only when a pending row was approved; only APPROVED rows supersede pending requests (a DECLINED occurrence never covers one); DECLINE restores a captured APPROVED state, writes the revert comment and keeps the proposal when there is no snapshot | ✅ (18 tests) |
| `app/api/admin/availability/requests/[id]/route.test.ts` — APPLY 409 LOCKED/PAST/RESOLVED + partial apply; DISCARD/MARK_APPLIED | ✅ (6 tests) |
| `app/api/admin/availability/series/route.test.ts` — series read for DELETE SERIES, admin venue selection, malformed dates | ✅ (7 tests) |
| `app/api/admin/availability/locks/route.test.ts` — locked rows + history, person/status filters, caps, admin venue selection | ✅ (14 tests) |
| `app/api/admin/availability/locks/unlock/route.test.ts` — auth/grant, id/venue filtering, cap 200, reason, delegated unlock | ✅ (8 tests) |
| `app/api/admin/availability/time-off/route.test.ts` — approved-leave window, person/state filters, 500-row cap + `truncated`, admin venue selection | ✅ (10 tests) |
| `app/api/admin/availability/delete-series/route.test.ts` — scope filtering, `unlockDates` constrained to the requested scope, ADMIN venue access, all-locked 409 | ✅ (10 tests) |
| `app/api/admin/availability/comments/route.test.ts` - auth, venue scope + explicit venueId, restricted-manager canAdd/canDelete, MANAGER stamping, delete, impossible date | ✅ (13 tests) |
| `app/api/worker/availability/comments/route.test.ts` - auth, own-day scope, WORKER_APP stamping, toggle-gated own delete, impossible date | ✅ (9 tests) |
| `app/api/worker/availability/series-request/route.test.ts` — auth, required date/series, request delegation, 404/409 passthrough | ✅ (5 tests) |
| `app/api/worker/availability/route.test.ts` — auth, past-anchor 400, FROM + worker scope policy passthrough | ✅ (3 tests) |
| `app/api/worker/checklists/[id]/not-required/route.test.ts` — auth, body mapping (group/taskIds/note), error status passthrough | ✅ (3 tests) |
| `app/api/worker/tasks/[id]/complete/route.test.ts` — completion responds without waiting for the best-effort follow-ups; PARTIAL stamps `progressDate`; retracted rows are ignored; DELETE soft-deletes, records the undo and resolves UNTRAINED; venue rejection | ✅ (6 tests) |
| `app/api/worker/tasks/route.test.ts` — stale today-only PARTIAL dropped + swept, multi-day partial carried and never swept, today partial carried | ✅ (3 tests) |
| `app/api/worker/tasks/live/route.test.ts` — 401 without a session, SSE headers (`text/event-stream`, `no-cache`, `X-Accel-Buffering: no`), subscribe by venue, unsubscribe on cancel and `req.signal` abort, heartbeat cleared | ✅ (4 tests) |
| `app/api/admin/tasks/[id]/route.test.ts` — GET parent/children + linked item, parent validation 400s, linked-item validation/sanitisation, DELETE unparents children | ✅ (8 tests) |
| `app/api/admin/tasks/item-options/route.test.ts` — auth, grant, manager venue scope, active/non-deleted items | ✅ (4 tests) |
| `app/api/admin/menu-items/route.test.ts` — null recipe, cross-venue recipe, recipe-derived allergens | ✅ (3 tests) |
| `app/api/admin/recipes/route.test.ts` — a recipe save never writes a MenuItem | ✅ (1 test) |
| `app/api/admin/import/recipes/route.test.ts` — GET candidates + MANAGER scope; POST resolves line ids, skips unknown targets, UPDATE without/with REPLACE LINES, skips CREATE of an existing name, requires `ops.recipes.edit` for UPDATE, MANAGER venue lock, empty payload | ✅ (10 tests) |
| `app/api/admin/import/tasks/route.test.ts` — GET refs + MANAGER scope; POST creates DRAFT tasks with resolved dept/section + checklist link, skips unknown department / invalid weekly, UPDATE preserves status, edit-permission gate, MANAGER venue lock, empty payload | ✅ (9 tests) |
| `app/api/admin/import/guides/route.test.ts` — GET refs + MANAGER scope; POST creates DRAFT guides with audiences/steps/links, creates a missing folder, skips unknown audience/link, warns NOBODY WILL SEE THIS, rejects PRODUCT_REFERENCE, UPDATE with/without REPLACE STEPS, edit-permission gate, MANAGER lock, empty payload | ✅ (13 tests) |
| `app/api/admin/swiftpos/staff/route.test.ts` — LINK sets the PIN from the clerk id, keeps an existing PIN, and links without a PIN on a clash | ✅ (3 tests) |
| `app/api/admin/roster/templates/route.test.ts` — auth/guard, list with names, save week normalised to day indexes, empty-week 422 | ✅ (7 tests) |
| `app/api/admin/roster/templates/[id]/route.test.ts` — delete soft-deletes the template and its shifts, 404/403 | ✅ (5 tests) |
| `app/api/admin/roster/templates/[id]/apply/route.test.ts` — ADD creates DRAFT rows + skips staff, REPLACE soft-deletes/releases, missing position cleared, no-active-staff 422, cross-venue 403, bad date 400, 401/404 | ✅ (8 tests) |
| `app/api/admin/roster/copy/route.test.ts` — ADD copy, REPLACE clear/release, inactive-staff 422, same-week/invalid-date 400, 401 | ✅ (6 tests) |
| `app/api/admin/roster/slots/route.test.ts` — list with position names, create, invalid input, cross-venue position | ✅ (5 tests) |
| `app/api/admin/roster/slots/[id]/route.test.ts` — update, invalid input, 404/403, soft delete | ✅ (6 tests) |
| `app/api/admin/roster/slots/[id]/place/route.test.ts` — DRAFT shifts + unfilled seats, missing position cleared, over-headcount 422, inactive 409, missing date 400, no staff 422, cross-venue 403, 401/404 | ✅ (9 tests) |
| `app/api/admin/staff/[id]/route.test.ts` — section-review dismiss + weekly hour-target validation (negative rejected, two-decimal rounding) | ✅ (4 tests) |
| `app/api/admin/orders/route.test.ts` — option snapshot persisted, upcharge folded into price/total, default applied, null-price product fallback, 422 on required/unknown, no-group line stores none | ✅ (6 tests) |
| `app/api/admin/orders/[id]/route.test.ts` — PUT re-validates options, folds upcharge, clears snapshot, preserves a line when options are omitted, null-price fallback, 422 on unknown / cross-venue product | ✅ (6 tests) |
| `app/api/admin/inventory/reconcile/route.test.ts` — choice drawdown × line qty + gram-aware merge; read-only (no stock writes) | ✅ (2 tests) |
| `app/api/admin/automation/jobs/route.test.ts` — list/create with scope validation and venue lock | ✅ (10 tests) |
| `app/api/admin/automation/jobs/[id]/route.test.ts` — edit/soft-delete, 404/403 | ✅ (7 tests) |
| `app/api/admin/automation/change-sets/route.test.ts` / `change-sets/[id]/route.test.ts` — list/detail, parent/child grouping, transition guards | ✅ (5 + 6 tests) |
| `app/api/admin/automation/change-sets/from-import/route.test.ts` — SAVE AS CHANGE SET writes only the set + one CREATE change, duplicate exception, no invoice/item writes | ✅ (8 tests) |
| `app/api/admin/automation/secret-broker/status/route.test.ts` / `test/route.test.ts` — ADMIN-only, metadata-only, no-store, broker errors | ✅ (3 + 6 tests) |
| `app/api/admin/guide-warnings/route.test.ts` — auth, view guard, manager venue lock, admin venue param, assign/sign-off flags, 404 | ✅ (6 tests) |
| `app/api/admin/guide-retrain/route.test.ts` — assign guard, missing staff, venue access/derivation, manager lock, create payload, server error passthrough | ✅ (6 tests) |
| `app/api/admin/guide-retrain/[id]/route.test.ts` — assign guard, invalid action, request-venue resolution, venue access, RESOLVE/DISMISS mapping, closed-request 409 | ✅ (6 tests) |
| `app/api/worker/guide-retrain/route.test.ts` — auth, assign grant, session-venue lock, missing staff | ✅ (4 tests) |
| `app/api/worker/guide-retrain/[id]/route.test.ts` — target self-resolve, non-target denied, target dismiss denied, assign-grant path, invalid action, venue 404, 409 | ✅ (7 tests) |
| `app/api/worker/guide-warnings/route.test.ts` — auth, own-only warnings for staff, whole venue + picker for managers | ✅ (3 tests) |
| `app/api/worker/notices/route.test.ts` — manage view grant, venue-scoped target validation, audience cleaning, access flags + effective visibility | ✅ (10 tests) |
| `app/api/worker/notices/[id]/route.test.ts` — PUT/DELETE grant + venue scope, generated staff-event notice 409, audience validation, legacy department target retention | ✅ (13 tests) |
| `app/api/worker/notices/[id]/acks/route.test.ts` — venue scope, role-gated ack visibility (ADMIN forced on), section-targeted applicable people | ✅ (6 tests) |
| `app/api/worker/staff-events/[id]/attendance/route.test.ts` — PUBLISHED-only venue scope, role-gated RSVP visibility, per-person decline reasons | ✅ (5 tests) |
| `app/api/admin/calendar-notifications/route.test.ts` — notify grant, notice+wrapper transaction, ADMIN-only authorship, MANAGERS/ADMIN recipient resolution, empty-target 422 | ✅ (8 tests) |
| `app/api/admin/calendar-notifications/[id]/route.test.ts` — update both rows, 404, manager ADMIN visibility guards, recipient prefill retention, soft-delete both | ✅ (7 tests) |
| `app/api/admin/staff-events/route.test.ts` — create publishes + materialises invites/notice, draft stays private, manager venue lock, explicit invitee validation, invalid times | ✅ (6 tests) |
| `app/api/admin/staff-events/[id]/route.test.ts` — GET/PUT/DELETE, DRAFT resync, published notice sync, audience retention, explicit-empty whole-venue fallback, manager venue block | ✅ (7 tests) |
| `app/api/admin/staff-events/[id]/publish/route.test.ts` — publish materialises + sends notice, audience-less/no-invite 409, whole-venue draft publish, manager block | ✅ (4 tests) |
| `app/api/admin/staff-events/[id]/remind/route.test.ts` — stamps pending invites + event, draft 409, manager venue block | ✅ (3 tests) |
| `app/api/worker/staff-events/[id]/route.test.ts` — PUBLISHED-only lookup, invite check, explicit vs effective deadline | ✅ (5 tests) |
| `app/api/worker/staff-events/[id]/respond/route.test.ts` — auth, invite/venue 404, Maybe gate, required decline reason, Accept save + counts, closed deadline 409 | ✅ (6 tests) |
| `app/api/worker/staff-events/[id]/ics/route.test.ts` — auth, PUBLISHED-only lookup, invite check, calendar headers + body, UTC DTSTAMP | ✅ (4 tests) |
| `app/api/admin/import/staff-events/route.test.ts` — refs + manager scope, DRAFT create with resolved audience, no invites on import, unknown audience NOBODY warning, invalid row skip, UPDATE skip, empty payload | ✅ (7 tests) |
| `app/api/admin/parking/config/route.test.ts` — auth, defaults, host/path validation, enable-requires-URL, create/update/revive, duration clamp, manager venue lock | ✅ (10 tests) |
| `app/api/worker/parking/route.test.ts` — auth, disabled 403, plate/arrival validation, duplicate 409 + extend link, success persistence, upstream 502 | ✅ (9 tests) |
| `app/api/cron/parking-health/route.test.ts` — CRON_SECRET auth, summary counts, `?force=1` | ✅ (3 tests) |
| `app/api/admin/parking/live/route.test.ts` — auth, `performance.parking.view` guard, venue access, `no-store` | ✅ (4 tests) |
| `app/api/public/parking/kiosk/unlock/route.test.ts` — short code, wrong code, parking disabled, success cookie | ✅ (4 tests) |
| `app/api/public/parking/kiosk/lock/route.test.ts` — no session, wrong code, correct code clears | ✅ (3 tests) |
| `app/api/public/parking/kiosk/register/route.test.ts` — open mode without a session, code-required/rotated, plate validation, success + QR, no DB write, ALREADY_ACTIVE, upstream failure | ✅ (8 tests) |
| `app/api/admin/parking/ftp/route.test.ts` — auth, defaults, manager lock, email/4h validation, kiosk requires parking, require-code needs a code, save | ✅ (10 tests) |
| `app/api/admin/parking/ftp/kiosk-code/route.test.ts` — admin-only, hashed code once, venue selection | ✅ (3 tests) |
| `app/api/admin/parking/staff-plates/route.test.ts` — auth, lists + counts, manager venue lock | ✅ (2 tests) |
| `app/api/admin/parking/staff-areas/route.test.ts` — restricted-manager 403, list counts, blank/duplicate 422/409, soft-deleted revive, uppercase | ✅ (7 tests) |
| `app/api/admin/parking/staff-areas/[id]/route.test.ts` — PUT 404/403/422/409, DELETE 409 while ACTIVE plates or PENDING requests reference it | ✅ (10 tests) |
| `app/api/admin/parking/staff-plates/[id]/review/route.test.ts` — 404/403, invalid action, double review 409, reject, approve replaces plate | ✅ (6 tests) |
| `app/api/admin/parking/staff-plates/[id]/route.test.ts` — 404/403, entered tick (explicit boolean), clear stamp, MOVE 422/409 + cross-venue/inactive area | ✅ (12 tests) |
| `app/api/worker/parking/staff-plate/route.test.ts` — auth, disabled, own plates, note required, add/change, other owner | ✅ (8 tests) |
| `app/api/worker/tips/[shareId]/approve/route.test.ts` — grants + venue, note cap, PERIOD IS LOCKED 409, atomic per-row approval | ✅ (8 tests) |
| `app/api/worker/tips/periods/[periodId]/approve-all/route.test.ts` — grants + venue, PERIOD IS LOCKED 409, idempotent double tap (`approved: 0`) | ✅ (7 tests) |

## PRE-COMMIT CHECKLIST

When the user signals intent to commit and test (e.g. "I'm going to commit",
"time to push", "ready to test on live", "let's ship this"):

1. **Run the local gate.** `scripts/agent/check.ps1` runs Prisma generate, lint,
   type-check and the full test suite (add `-Build` for the Next.js build). Pull
   requests do not run `CI`, and `ci.yml` is manual-only
   (`gh workflow run ci.yml --ref <branch>`).

2. **The image build is automatic.** Merging/pushing to `develop` builds and
   pushes `:develop` via `Build and publish image`; `main` gets `:latest`.
   Nothing is built locally. `scripts/agent/publish.ps1` is a fallback only.

3. **Produce a test checklist** — write it into `.test-checklist.md` (gitignored)
   as a markdown checkbox list. Group items by page using path-style navigation
   (e.g. `Admin → Ops hub → Bookings`, `Admin → Team & execution → Roster & Pay`).
   The user uses these markers:

   | Marker | Meaning |
   |---|---|
   | `- [x]` | Done — tested and works, stays visible for progress tracking |
   | `- [ ]` | Not yet tested |
   | `- ` (dash, no bracket) | New feature idea or item to add |
   | Tab-indented line below an item | Note/issue — needs work and retest |

   Read the file first to preserve existing progress and notes. Skip completed
   `[x]` items when planning fixes. Focus on items with notes (need retest) and
   unchecked `[ ]` items.

   Do NOT edit the file while the user is working on it live — they update it
   during testing. Only write to it at the start of a new session or when
   generating a fresh checklist for a new round of changes.

4. **Docs are single-writer.** Do NOT edit `AGENTS.md` in a feature PR - every
   PR appending to the same long file is what made merges conflict. Put the note
   in the issue comment (the handoff); the orchestrator appends it to `AGENTS.md`
   on `develop` after the merge. `README.md`, `NAVIGATION.md` and `MENUS.md` are
   still updated in the PR that changes the behaviour they describe.
   (`ROADMAP.md` / `ECOSYSTEM.md` no longer exist — `scripts/check-docs.mjs`
   should be updated to drop them.)

5. **Checks** - run `scripts/agent/check.ps1` before shipping; that is the gate.
   Pull requests do not trigger `CI` (manual-only via
   `gh workflow run ci.yml --ref <branch>`). The image workflow re-runs
   lint/type-check/tests on every push to `develop`/`main`. If a workflow file
   changed in this session, flag it.

## WHAT NOT TO DO

- **NO hard deletes** — never call `prisma.model.delete()`. Always set `deletedAt`.
- **NO `any` types** — TypeScript strict mode. Use types from `packages/types`.
- **NO inline styles** — Tailwind utility classes only.
- **NO plain-text PINs or API keys** — bcrypt-hash PINs, sha256-hash `ApiKey`/event-share tokens; raw values shown once, never logged.
- **NO direct DB access in client components** — Server Actions or API routes only.
- **NO manual schema changes** — change `schema.prisma`, never hand-edit the DB. (Deploy syncs it via `prisma db push`; see "Why db push" above.)
- **NO storing session tokens in `localStorage`** — HTTP-only cookies only.
- **NO Prisma imports in a client-imported `lib/*.ts`** — split the server half into `*.server.ts` (page loads / client bundles fail on `Can't resolve 'fs'` otherwise). This applies to guide-links, reference-table, menu-lines, etc.
- **NO module-level React Flow/PixiJS imports in server components** — load canvases with `next/dynamic { ssr: false }` (`FloorPlanPixiCanvas`, `StructureGraph`).

## 2026-12-16 BATCH — LICENCES, DUTY MANAGER CHANGES, VENUE SHARING, STAFF PROFILES, UI AND PARKING (PR #425–#475)

Sixteen PRs merged on 2026-12-16 (PR #425–#475; excludes the docs-only #468 and
the separate #474). All schema additions are additive `prisma db push` only —
no backfill, no seed change, no migration script. No SwiftPOS/Woo/iVvy writes,
no SMTP or automatic email sending anywhere in the batch; stock posting is
untouched.

### Live SwiftPOS clocks on LIVE_STAFF and the Clocks tab (#419 — PR #425)

No schema change; read-only vendor `GET /api/timeclock` only.

- `lib/live-staff.ts`: `LiveStaffClockSource = 'HOSPO' | 'SWIFTPOS'`,
  `LiveStaffSwiftPosClockSource = 'LIVE' | 'SNAPSHOT' | 'COMMITTED'`,
  `LiveStaffBreakState = 'WORKING' | 'ON_BREAK'`; `LiveStaffSwiftPosClockInput`
  + additive `swiftPosClocks`/`timeClock` on `BuildLiveStaffInput`;
  `LiveStaffClockedRow` gains `source`, `posSource`, `breakState`,
  `breakSinceLocal`, `locationName`. `LiveStaffTimeClockState` (`status:
  OK | NOT_CONNECTED | IDENTITY_BLOCKED | AUTH_FAILED | UNAVAILABLE |
  NOT_AVAILABLE`, `message`, `vendorCode`, `touchState` = `live|snapshot|
  unavailable|unknown`, `touchNote`, `fetchedAt`, `liveCount`,
  `committedOpenCount`, `matchedCount`, `truncatedLive`, `unmatchedClerks`)
  rides `LiveStaffView.timeClock` and is present only for `team.clocks.view`
  viewers (`stripLiveStaffView` omits it without the grant and still strips
  wages; tolerant parser accepts old payloads).
- Merge rules: a local active HOSPO clock always wins for the same person;
  duplicate vendor keys collapse preferring LIVE > SNAPSHOT > COMMITTED; at most
  one SwiftPOS row per staff (priority, then earliest `clockIn`, id tiebreak);
  invalid `clockIn` skipped. Row ids are `swiftpos:live:<key>` /
  `swiftpos:committed:<key>`. Surviving rows feed the same session pipeline
  (paid time clipped to the venue-local day, completed breaks deducted; HOSPO
  rate via an exact position-role name match → Position → Staff ladder, vendor
  `payRate` only as fallback), so `actualHours`, `actualCost`, variance, labour
  %, SPLH and roster LATE/NO_SHOW/OUTSIDE_ROSTER count them once. Open breaks
  are not deducted (completed pairs only); live Touch rows are not date-clipped
  and an open committed row started before venue-local midnight is outside
  `from=dayKey`.
- `lib/swiftpos-timeclock.server.ts`: extracted shared cached
  `fetchSwiftPosTimeClockReport` (15 s `swiftpos:timeclock` cache keyed on venue
  + range + connection fingerprint, success-only, `force` bypass) used by both
  `loadSwiftPosTimeClock` and the new read-only `loadSwiftPosLiveStaffClocks`
  (never calls `planTimeClockImport`, resolves positions or writes `TimeClock`).
  Failure mapping mirrors the Clocks route.
- `lib/live-staff.server.ts`: loads SwiftPOS clocks only when the viewer has
  `team.clocks.view`, in parallel and independently of the sales/lookups read
  (either failure leaves the other intact); `needStaff` now includes the clocks
  grant so clerk ↔ `Staff.swiftPosId` matching and rates work.
- `LiveStaffWidget`: `SWIFTPOS` badge, source chip (`LIVE`/`SNAPSHOT` warning/
  `COMMITTED`), `ON BREAK SINCE HH:mm`, location; `SWIFTPOS CLOCKS` section
  shows `● LIVE` / `SNAPSHOT — NOT LIVE` / `TOUCH UNAVAILABLE` / `SOURCE
  UNCONFIRMED`, live + open-committed counts, truncation, unmatched clerks
  (`NOT LINKED TO A STAFF MEMBER` / `AMBIGUOUS — n STAFF MATCH` / `MISSING
  CLERK NUMBER`) with a STAFF SYNC link, failure states with Settings link and
  `LOCAL HOSPO CLOCKS ARE UNAFFECTED.`; hidden without the clocks grant.
- `ClocksClient`: ALL VENUES renders the SWIFTPOS strip hint `SELECT A VENUE IN
  THE LEFT PANEL TO VIEW SWIFTPOS CLOCKS` (no vendor fetch; local empty state
  becomes `SELECT A VENUE IN THE LEFT PANEL TO VIEW CLOCKS.`); the Team page
  passes venue-local `venueToday` (`getTodayDate(venue.timezone)`) so the `from`/
  `to` bounds use the venue day; silent 30 s `useLiveRefresh` poll (skips while
  in flight) reloads the local table when import created+updated > 0; manual
  `↻ REFRESH POS` still forces `?refresh=1`.

### Venue setup departments scoped to the selected venue (#422 — PR #426)

No schema change.

- `DepartmentsClient` fetches `/api/admin/departments?venueId=` and refetches
  when `venueId` changes (request-sequence guard drops stale responses; modal
  resets/closes so a department can never save against the old venue); the
  repeated venue line is hidden when scoped. ALL VENUES (`venueId === ''`)
  fetches all departments and keeps `+ NEW DEPARTMENT` disabled.
- `PositionsPanel` sends `?venueId=` on positions, departments and (when set)
  readiness; `+ ADD` is disabled with `SELECT A VENUE IN THE LEFT PANEL` and
  `create()` refuses without a venue.
- Route hardening on `GET /api/admin/departments`, `/positions` and `/sections`:
  a MANAGER's effective venue comes from `getManagerVenueId(session, req)`
  (honours a shared manager's validated active-venue cookie) and an ADMIN
  `?venueId=` outside `getAccessibleVenueIds(session)` returns 403.

### Share SwiftPOS, location and staff across venues (#423 — PR #428)

Deploy: additive `prisma db push` only.

- **Schema:** `Venue.sharedSwiftPosVenueId` (+ `sharedSwiftPosVenue` /
  `swiftPosSourceFor`) and `Venue.sharedLocationVenueId` (+
  `sharedLocationVenue` / `locationSourceFor`). `ShareScope` gains `SWIFTPOS`
  (`swiftpos`) and `LOCATION` (`location`). `resolveSharingScopes` keeps the
  five original scopes legacy-ON for null/partial JSON but **`swiftpos`,
  `location` (and later `ftp`) default OFF unless explicitly `true`** — a
  legacy all-on venue never starts sharing credentials or coordinates.
- **SwiftPOS resolver — `lib/swiftpos-source.server.ts` `resolveSwiftPosVenue`.**
  One resolver for every SwiftPOS consumer (sales, covers, dockets, health,
  staff sync, timeclock, menu-links, live staff, data health, dashboard covers,
  sales pull, cron). With a link the source supplies base URL, auth mode +
  decrypted token (server-side only), trading-day start, sales pull time, sales
  refresh and docket refresh; the consumer keeps its own timezone, health
  snapshot, caches, menu links, staff clerk links, sync runs, sales runs,
  docket states, dietary map and timeclock imports — so source and receivers
  each run their own pulls/syncs against the same connection. Single hop, fail
  closed **409** on self-link, consumer master sharing off, source
  missing/deleted/inactive/sharing off/scope off or a chained source — never a
  silent fallback. `SWIFTPOS_CONSUMER_SELECT` / `SWIFTPOS_SOURCE_FIELDS` and
  `publicSwiftPosSourceState` expose only non-secret state; a receiver never
  gets the source `authHint` or `tokenUpdatedAt`.
- **Location resolver — `lib/location-source.server.ts`
  `resolveVenueLocationSource`.** Shares latitude / longitude / locationLabel
  only; `weatherEnabled`, deck rules, timezone and alerts stay local.
  `getVenueWeather` / `runWeatherSync` resolve effective coordinates (including
  shared receivers); source coordinate changes and link changes clear receiver
  `weatherLastFetchedAt` and soft-delete `WeatherCache`.
- **Serialisation — `lib/venue-admin-serialization.server.ts`
  `serializeVenueForAdmin`.** Venues GET returns effective shared connection/
  config or coordinates plus additive `sharedSwiftPosVenueName` /
  `swiftPosShared` and `sharedLocationVenueName` / `locationShared`; a broken
  share serialises blank/none rather than the receiver's own values, and the
  source token hint is never shown to a receiver.
- **Two-way live sync:** `PUT /api/admin/venues/[id]` accepts both pointers
  (`getAccessibleVenueIds`, `canShareFromVenue(source, scope)`, self-link
  clears, GRANT/REVOKE `VenueShareEvent` audit only on a real change, restricted
  manager 403). When the venue has a live shared source, edits to shared fields
  are written to the single **source** record (invalidating receiver snapshots/
  weather caches) so every shared venue sees the change on its next request —
  there is no copy/sync job. A broken share 409s on save.
- **Sharing core:** `buildVenueShareSummary` adds outgoing/incoming SWIFTPOS and
  LOCATION rows (itemCount 1, scope order STAFF, PRODUCTS, ROOMS, WOO, IVVY,
  SWIFTPOS, LOCATION [+ FTP]); `applyVenueShareAction` treats SWIFTPOS/LOCATION
  as single-link scopes (MUTE/UNMUTE rejected 422); SWIFTPOS revoke/detach clears
  the receiver's `swiftPosLastCheck*` snapshot, LOCATION clears
  `weatherLastFetchedAt` and soft-deletes `WeatherCache`.
- **Staff:** `GET /api/admin/staff` venue-scoped lists include live shared staff
  (`staffShareSourceVenueIds` + `staffVenueAccessWhere`) one row per person
  with `homeVenueId` / `shared`. Non-admin receiving-venue edits/deletes to a
  shared staff member are **403** (`SHARED STAFF CAN ONLY BE EDITED AT THEIR
  HOME VENUE OR BY AN ADMIN`); `swiftpos-staff.server.ts` likewise blocks
  non-admin shared-staff writes (`SHARED STAFF ARE MANAGED AT THEIR HOME
  VENUE`). SwiftPOS staff sync, timeclock and live staff match shared staff at
  the receiving venue, so one `Staff.swiftPosId` clerk code works at both.
- **UI:** `VenueSharingClient` gains SWIFTPOS + LOCATION scope toggles and
  source selectors; `SwiftPosSalesClient` shows `SHARED FROM <VENUE> — CHANGES
  APPLY TO ALL SHARED VENUES` with effective settings (menu links/staff
  links/runs/snapshots/docket states stay local); `VenueLocationPanel` shows
  `LOCATION SHARED FROM <VENUE>` (coordinates read-only, local `WEATHER ENABLED`
  still editable); `StaffClient` shows `SHARED · <HOME VENUE>` badges and
  `EDIT AT HOME VENUE` for non-admins. Help/README/`SOP-SWIFTPOS.md` updated.

### SwiftPOS time-clock vendor auth code surfaced (#427 — PR #429)

No schema change. The vendor `/api/timeclock` 401/403 remains tracked at
Smartcile/SwiftDOSnet#75; HHH now shows which reason it got.

- `lib/swiftpos-timeclock.ts`: `swiftPosTimeClockAuthMessage(code)` —
  `SCOPE_DENIED` → `TOKEN NOT ALLOWED FOR TIME CLOCK — CHECK ITS SCOPE
  (SCOPE_DENIED)`; `AUTH_INVALID` → `TIME CLOCK REJECTED THE SWIFTPOS TOKEN —
  CHECK OR ROTATE IT (AUTH_INVALID)`; `AUTH_REQUIRED` → `TIME CLOCK REQUIRES A
  SWIFTPOS TOKEN — SET IT IN SETTINGS → SWIFT POS (AUTH_REQUIRED)`; null/unknown
  keeps `AUTH FAILED — CHECK THE SWIFTPOS TOKEN`. Added
  `SwiftPosTimeClockFailureResponse` (`state: AUTH_FAILED | NOT_AVAILABLE |
  UNAVAILABLE`, `error`, `authFailed?`, `vendorCode?`) and
  `isSwiftPosTimeClockFailureResponse`. `swiftPosFailureResponse` stays
  generic for every other SwiftPOS route.
- `GET /api/admin/swiftpos/timeclock`: **vendor failures now answer HTTP 200**
  with the failure envelope and `Cache-Control: no-store` (404 → NOT_AVAILABLE,
  auth → AUTH_FAILED + `vendorCode` + code copy, outage → UNAVAILABLE) so an
  edge proxy cannot swap the JSON for an HTML error page; request/guard/
  identity 400/403/409 and 500 keep their statuses (also `no-store`).
- `loadSwiftPosLiveStaffClocks` sets `AUTH_FAILED` + `vendorCode` + code copy;
  `LiveStaffTimeClockState.vendorCode` is copied through `copyTimeClockState`
  and parsed by `normaliseTimeClockState` (only the three codes accepted, old
  payloads fine). `LiveStaffWidget` renders `state.message ||
  swiftPosTimeClockAuthMessage(state.vendorCode)`.
- `ClocksClient`: reads the response as text and parses defensively; non-JSON
  502/503/504 → `SWIFTDOSNET REJECTED THE REQUEST (<status> — PROXY ERROR
  PAGE) — CHECK THE TOKEN AND ITS SCOPE`; handles the 200 envelope, prefers
  `vendorCode` copy, and still understands a legacy 502 JSON body.

### Create product or recipe from a SwiftPOS menu-links row (#420 — PR #430)

No schema change; `MenuItem.swiftPosId` stays non-unique (app-level conflict
check in the transaction — same race window as bulk/import). No SwiftDOSnet or
Woo calls, no stock writes.

- Pure `lib/swiftpos-create.ts`: `prefillProductFromSwiftPosRow`,
  `prefillRecipeFromSwiftPosRow`, `validateProductCreate`,
  `validateRecipeCreate` (reusing `findCodeHolder`/`codeConflictMessage`,
  `suggestLocalName`, `normaliseImportPrice`; codes NAME_REQUIRED,
  INVALID_PRICE, code/name conflicts, yield/line completeness).
- `POST /api/admin/menu-items` accepts optional `swiftPosId`: when present it
  also requires `ops.menus.edit` and, inside one `$transaction`, 409s a code
  holder or a live duplicate normalised product name (`A LOCAL PRODUCT WITH
  THIS NAME ALREADY EXISTS — LINK IT INSTEAD`) with zero writes; otherwise it
  creates with `swiftPosId` and the existing auto `wooProductId`. Requests
  without `swiftPosId` are unchanged.
- New `POST /api/admin/swiftpos/menu-links/create-recipe`: guards
  `ops.menus.create` + `ops.recipes.create` + `ops.menus.edit`; strict
  `requireScopedVenueId`; 422 validation (name, price, yield qty/unit,
  `checkRecipeLineUnits`); 409 code/recipe-name/menu-item-name conflicts with
  zero writes; one transaction creates the `Recipe` (nested lines, yield unit
  via `resolveYieldUnit`, EACH default) and the linked `MenuItem` (`recipeId`,
  `swiftPosId`, `wooProductId: null`); returns `{ ok: true, recipeId,
  menuItemId }`.
- `GET /api/admin/swiftpos/menu-links` adds `canLink` and widens the context
  (`uoms`, inventory items with unit/density/allergen data,
  `ingredientReferences`, recipes with `yieldUnit.kind`, `canCreateProduct` /
  `canCreateRecipe`).
- UI: unlinked rows in `SwiftPosMenuLinks` gain `CREATE PRODUCT` / `CREATE
  RECIPE` (gated by `canLink` + the matching create grant) opening
  `SwiftPosCreateProductModal` (name, price, description, short description,
  attach recipe, allergens, image, sizes) and `SwiftPosCreateRecipeModal`
  (name, price, yield, prep, instructions, ingredient lines). Both use
  `Modal` + `useDirty`, show 409s inline, close and reload on success.
  `MENUS.md` §8, README and help updated.

### Licence register: PDF extraction, import, report, email template (#417 — PR #432)

Deploy: additive `prisma db push` (two nullable `Venue` columns).

- **Schema:** `Venue.dlcNotificationEmail String?` and
  `Venue.policeNotificationEmail String?`; pure `lib/licence-email.ts`
  `parseLicenceNotificationEmail` (blank clears, malformed → 422 in
  `PUT /api/admin/venues/[id]`); `GET /api/admin/licences` gains additive
  `notificationEmails { dlc, police }` and `venue { name, address }`.
- **Extraction — `lib/licence-extract.ts`:** `parseLicenceText(text)` →
  `{ layout: DUTY_MANAGER | DLC | POLICE | UNKNOWN, licenceNumber, issuedOn,
  expiresOn, holderName, licenceTypeName, issuingAuthority, warnings }` with
  day-first `parseLicenceDate` (DD/MM/YYYY, D Month YYYY, ISO; validated) and
  `matchUniqueLicenceOption`; unknown fields stay `null`, licence numbers are
  never uppercased, `issuingAuthority` is hint-only. Anonymised text fixtures
  live in `lib/__fixtures__/licence-text.ts`. `POST
  /api/admin/licences/extract` (`team.licences.edit`, scoped venue): multipart
  file checked by `licenceFileError` before buffering → `extractPdfText`
  (`lib/pdf-text.server.ts`) → `parseLicenceText`; 200 `{ extraction }`, 422
  unreadable/no text; writes nothing to disk or DB. No `[id]/extract` route.
  `LicenceRegisterClient` auto-extracts on the NEW LICENCE file picker,
  prefills only still-empty fields (token guards a slow extract), shows `READ
  FROM PDF — CHECK BEFORE SAVING`; saving remains explicit.
- **Import — `lib/import/licence.ts` + `lib/import/markdown-table.ts`** (Markdown
  table helper extracted from `food-safety.ts`): `buildLicenceImportPrompt`,
  `parseLicenceImportAnswer` (JSON/fenced/table), `licenceImportDuplicateKey`
  (staff + type + number + expiry), `matchLicenceImportRows`,
  `resolveLicenceImportRefs` (unknown/ambiguous staff or type → row error +
  SKIP, never invented); `ImportEntity` gains `'LICENCE'`. `GET/POST
  /api/admin/import/licences`: guards `team.licences.view` / `.edit`; strict
  `requireScopedVenueId` (ADMIN ALL VENUES must name an accessible venue); GET
  returns active operational/shared venue staff, active types and existing
  keys; POST re-validates in one transaction (row cap 400), CREATE only
  (duplicates/unknown refs skipped, renewals are new rows), stamps
  `verifiedById`/`verifiedAt` from the session. `⬆ IMPORT` on the register uses
  the shared `ImportModal`.
- **Report — `lib/licence-report.ts` + `lib/licence-report-pdf.ts`**
  (`LICENCE_REPORT_MAX_ROWS = 1000`, jsPDF A4 multi-page status-tinted rows);
  `GET /api/admin/licences/report/pdf?venueId=&staffId=&licenceTypeId=&status=
  &venueLicenceType=&inline=1` (`team.licences.view`, scoped venue,
  `application/pdf`, `private, no-store`). The register's `⬇ PDF` is a plain
  `<a download>` anchor carrying the current filters.
- **Email template — `lib/licence-email.ts`**
  `buildLicenceNotificationEmail({ recipient: 'DLC' | 'POLICE', licence, venue,
  recipientEmail })` → `{ to, subject, body, mailto }`; nothing is sent
  automatically. `LicenceEmailTemplateModal` (DLC / POLICE tabs, COPY subject,
  COPY body, `mailto:`; blank recipient shows SET IN SETTINGS). `LicenceRegisterClient`
  shows `EMAIL TEMPLATE` in the licence detail.
- Settings → GENERAL gains the licence notification recipients block (later
  extended to **ALCOHOL / LICENSING** by #431/#434). Help `staff-licences`,
  `NAVIGATION.md`, README updated.

### Venue-wide liquor licence, four types + calendar lane (#431 — PR #433)

Deploy: additive `prisma db push` only (`Venue.sellsAlcohol` + `VenueLicence`).

- **Schema:** `Venue.sellsAlcohol Boolean @default(false)`; `VenueLicence`
  (`venueId`, `licenceType String`, `licenceNumber?`, `licenseeName?`,
  `premisesName?`, `premisesAddress?`, `issuedOn/expiresOn @db.Date?`,
  private `filePath`/`fileName`, `notes?`, `verifiedById/At`, soft delete;
  `@@index([venueId, expiresOn])`, `@@index([venueId, licenceType])`). One row
  per issued/renewed licence — a renewal is a new row, never an overwrite.
  Recording-venue only (not person-shared).
- **Pure `lib/venue-licences.ts`:** four types stored as exact uppercase string
  keys (`ON-LICENCE`, `OFF-LICENCE`, `CLUB LICENCE`, `SPECIAL LICENCE`) with
  tolerant normalise, `VENUE_LICENCE_REMINDER_DAYS = 30`,
  `normaliseVenueLicenceInput` (type required, number preserved exactly, dates
  validated, expiry not before issue, expiry optional → `NO_EXPIRY`), reuses
  `licenceStatus`/`licenceFileError`, `pickCurrentVenueLicence`,
  `sortVenueLicencesByExpiry`, `parseVenueLicenceFilters` (`venueLicenceType`),
  `venueLicenceTypeSummary`, `VENUE_LICENCE_DISABLED_NOTICE`.
- **Server `lib/venue-licences.server.ts`:** recording-venue-scoped CRUD
  (`listVenueLicences`, `getVenueLicence`, `createVenueLicence`,
  `updateVenueLicence`, `softDeleteVenueLicence`), verifier stamps, private
  attachment helpers under `UPLOAD_PATH/venue-licences/<venueId>/<id>/`
  (replace removes old file, delete keeps file), `venueLicenceExpiryLane`.
- **Routes** (`team.licences.view` / `.edit`, MANAGER venue-locked):
  `GET/POST /api/admin/venue-licences`, `GET/PUT/DELETE
  /api/admin/venue-licences/[id]`, `POST/DELETE .../[id]/attachment`, `GET
  .../[id]/file?venueId=&inline=1` (`private, no-store`, default attachment).
  `PUT /api/admin/venues/[id]` accepts `sellsAlcohol` only when present.
- **UI:** `VenueLicencePanel` on Team → LICENCES above the staff register:
  when `sellsAlcohol` is off it shows the off-state notice and keeps existing
  history read-only (rows are never deleted); when on it shows the current
  licence + history, four-type select, number/licensee/premises/address/dates/
  notes, private PDF upload/OPEN PDF/DELETE and the `?venueLicence=<id>` deep
  link (opens once). Settings → GENERAL → **ALCOHOL / LICENSING** saves
  `{ sellsAlcohol, dlcNotificationEmail, policeNotificationEmail }`.
- **Report:** additive optional `venueLicences` block (`default []`) rendered
  above the staff table plus a `venueLicenceType` facet/filter.
- **Calendar:** `LicenceExpiryEntry.kind: 'STAFF' | 'VENUE'` (staff fields
  nullable); `licenceExpiryLane` stamps `STAFF`, `venueLicenceExpiryLane`
  merges under the same `canAccessAtVenue(..., 'team.licences.view')` + venue
  scope gate; no `CalendarEvent` writes; worker calendar untouched. Calendar
  month line `⚠ LIC · <type|first name>`, day modal `LICENCES EXPIRING` links
  staff → `/admin/team?tab=licences&licence=<id>` and venue →
  `/admin/team?tab=licences&venueLicence=<id>`. Venue licence expiry lines
  still show when `sellsAlcohol` is off. Help/README/NAVIGATION updated.

### Duty manager change notices, notifications + status (#418 Phase 1 — PR #436)

Deploy: additive `prisma db push` only. Records only — nothing is sent
automatically and nothing here verifies legal compliance.

- **Schema:** enums `DutyManagerChangeKind` (`NEW_CERTIFICATE_HOLDER |
  TEMPORARY_MANAGER | ACTING_MANAGER | TERMINATION`) and
  `ManagerChangeRecipient` (`DLC | POLICE`); `DutyManagerChange` (`venueId`,
  `staffId`, `kind`, `effectiveFrom`, `effectiveTo?`, `replacedStaffId?`/
  `replacesName?`, `reason?`, `licenceId?` → `StaffLicence`, `certificateNumber?`
  /`certificateExpiry?` snapshot, **server-only** `dateOfBirth?`/
  `residentialAddress?`, `notes?`, `recordedById`, soft delete) and
  `ManagerChangeNotification` (`changeId`, `recipient`, `notifiedAt?`,
  `notifiedById?`, `method?`, `reference?`, `note?`, soft delete,
  `@@unique([changeId, recipient])` spanning deleted rows so re-notifying
  revives the row). "Still employed as duty manager" is derived from the event
  history (latest live `TERMINATION` closes it), not a Staff flag.
- **Pure `lib/manager-changes.ts`:** `MANAGER_CHANGE_WORKING_DAYS = 2`,
  `DEFAULT_DLC_NOTIFICATION_EMAIL` / `DEFAULT_POLICE_NOTIFICATION_EMAIL`,
  `normaliseManagerChangeInput` (per-kind rules — temp/acting need
  `effectiveTo`, replacement and reason; dates valid, end ≥ start),
  `redactManagerChange`, `outstandingRecipients`, `addWorkingDays` (Mon–Fri
  skipping holiday keys), `notificationDeadline` (anchor `effectiveFrom`,
  `MET | DUE | OVERDUE`; `MET` when nothing is outstanding — label `DUE
  DD-MM-YYYY` / `OVERDUE — DUE …`), `resolveManagerChangeRecipient`,
  `buildManagerChangeEmail`, `deriveDutyManagerStates`.
- **Server `lib/manager-changes.server.ts`:** CRUD, `notifyManagerChange`
  (recipient `DLC|POLICE|BOTH`, actor from session), `managerChangeTodayForVenue`,
  `venueHolidayKeys` (national + venue `PublicHoliday`; regional anniversary
  days are not included), `managerChangePickerOptions` (operational staff via
  `operationalStaffWhere`), `managerChangeDashboardWarnings`
  (`outstandingChanges`/overdue). List payloads omit DOB/residential; the
  edit-gated detail returns them.
- **Routes** (`team.licences.view` / `.edit`, MANAGER venue-locked):
  `GET/POST /api/admin/manager-changes`, `GET/PUT/DELETE
  /api/admin/manager-changes/[id]`, `POST .../[id]/notify` (`recipient`, optional
  `method`/`reference`/`note`). `GET /api/admin/dashboard/widgets` adds
  `managerChangeWarnings` beside `licenceWarnings` under `team.licences.view`
  (omitted without; a read failure omits only that field).
- **UI:** `LicenceRegisterClient` renders `DutyManagerChangesPanel` (DUTY
  MANAGERS / CHANGES): current duty managers, change history with
  `ALL / OUTSTANDING / OVERDUE` filter, add/edit modal, `MARK DLC NOTIFIED` /
  `MARK POLICE NOTIFIED` (method/reference/note), copyable email template
  (COPY SUBJECT/BODY + `mailto:`; addresses from Settings, council/police
  defaults apply when blank; attach any downloaded form manually). Help
  `staff-licences`, NAVIGATION, README updated.

### SwiftDOSnet build + timeclock path diagnostics (#435 — PR #437)

No schema change.

- `lib/swiftpos-connection.ts`: `SwiftPosIdentity` / `parseSwiftPosVersion`
  tolerate and preserve additive `/api/version` fields `build`, `loginRequired`,
  `apiTokensConfigured`, `readTokens`, `adminTokens`;
  `normaliseSwiftPosBuild` trims/uppercases/bounds to 80 chars; the identity
  message appends ` — BUILD <build>` only when present (older payloads keep
  their exact shape and `status`/`canProceed` are unchanged).
- `parseSwiftPosAuthProbe` reads the best-effort `/api/auth?path=%2Fapi%2Ftimeclock`
  probe (`pathDecision`: `PASS | SCOPE_DENIED | AUTH_REQUIRED | AUTH_INVALID`);
  the health snapshot stores it as additive `timeclockPath` (old snapshots /
  absent endpoint → null) and it never affects `ok` or tone. `/api/diagnostics`
  is still never called.
- `lib/swiftpos-timeclock.ts`: `swiftPosTimeClockBuildSuffix` (`— BUILD <build>`
  or `— SWIFTDOSNET BUILD UNKNOWN (CHECK v2.2.1 OR NEWER)`) and
  `swiftPosTimeClockFailureMessage` — only `NOT_AVAILABLE` (404) and
  `SCOPE_DENIED` append the suffix; `AUTH_INVALID`/`AUTH_REQUIRED` copy is
  unchanged. Used by the admin timeclock route and `loadSwiftPosLiveStaffClocks`.
- Settings → SWIFT POS strip (`SwiftPosSalesClient`) adds `BUILD <build>` to
  the identity line, `PATH /api/timeclock: <decision>` (or `DIAGNOSTICS NOT
  AVAILABLE`) and `TOKENS: READ n / ADMIN n` when present. `SOP-SWIFTPOS.md`
  and help updated. Deploy note: the actual missing-route symptom is fixed by
  updating the venue's SwiftDOSnet build (Smartcile/SwiftDOSnet#77); the
  `/api/auth?path=` probe is diagnostic-only, outside the HHH contract, and
  never gates data routes.

### Council Notice of Management Change PDF + signatory settings (#434 PR A — PR #439)

Deploy: additive `prisma db push` (four nullable `Venue` columns).

- **Schema:** `Venue.alcoholContactPhone`, `Venue.alcoholContactFax`,
  `Venue.alcoholSignatoryName`, `Venue.alcoholSignatoryPosition` (string?);
  pure `lib/alcohol-settings.ts` (`parseAlcoholVenueSettings`, trim/collapse
  whitespace, caps phone/fax 40 and signatory 120, blank → null, omitted keys
  untouched); `PUT /api/admin/venues/[id]` + Settings → GENERAL → **ALCOHOL /
  LICENSING** (now one save for `sellsAlcohol`, DLC/police emails and these four
  fields).
- **Template asset:** `apps/web/content/forms/notice-management-change.pdf` —
  sanitised copy of the 2019 Auckland Council A4 form (595.32×842.04): the six
  prefilled FreeText annotations, appearance streams and metadata were stripped;
  one `mailto` Link annotation remains; a regression test (`lib/management-change-pdf.test.ts`)
  asserts 1 A4 page, 0 form fields, no `FreeText`/`/Widget`/`/AcroForm`/`/Metadata`
  and no prefilled venue tokens. Never commit a filled copy.
- **Pure `lib/management-change-pdf.ts`:** coordinate overlay on the flat
  template (`NOTICE_TICK_BOXES` per kind, `buildManagementChangeNoticeData`,
  `missingManagementChangeFields`, `sanitiseWinAnsi`, `splitPhoneForForm`,
  `wrapNoticeText`/`layoutNoticeText`, `noticeDrawOps`,
  `renderManagementChangeNoticePdf`, `noticePdfFilename`); exactly one tick per
  kind; signature and date are left blank for hand-signing; header comes from
  the current `VenueLicence` (`pickCurrentVenueLicence`) plus the four venue
  settings. Server `lib/management-change-pdf.server.ts` reads the template
  from `process.cwd()/content/forms/notice-management-change.pdf` (`/app/apps/web`
  in Docker) — packaged in the image.
- **Route:** `GET /api/admin/manager-changes/[id]/notice.pdf?venueId=&inline=1`
  — session + `team.licences.view`, venue-scoped (cross-venue 404); reads the
  edit-gated detail incl. DOB/residential address **server-side only** (never
  logged, never in JSON/filename); 422 `{ error: 'MISSING FORM FIELDS', missing:
  [labels] }` when required venue/licence/change data is absent; 200
  `application/pdf`, `private, no-store`, filename
  `notice-of-management-change-<name>-<date>.pdf`; streamed, never persisted.
- **UI:** `DutyManagerChangesPanel` detail gains **DOWNLOAD COUNCIL FORM**
  (fetch → blob download so the 422 missing list shows inline) and the email
  template note that the downloaded form must be attached manually (`mailto`
  cannot attach).

### Duty manager change dates + deadlines on the calendar (#438 PR B — PR #440)

No schema change; completes #434/#418. No `CalendarEvent` writes; worker
calendar untouched.

- `lib/manager-changes.ts`: `managerChangeCalendarEntries(rows, { firstKey,
  lastKey })` → day map of `ManagerChangeCalendarEntry` (`id`, `staffName`,
  `kind`, `phase: 'EFFECTIVE' | 'DEADLINE'`, `effectiveFrom`, `effectiveTo`,
  `deadline`, `deadlineStatus`, `outstanding: ManagerChangeRecipient[]`).
  `EFFECTIVE` on `effectiveFrom` for new-holder/termination and on every
  covered day for temporary/acting spans (clipped to the window; missing
  `effectiveTo` falls back to the single day); `DEADLINE` only on the computed
  2-working-day day while something is outstanding and status is not `MET`;
  entries sort `EFFECTIVE` before `DEADLINE`, then staff name, then id.
  `lib/manager-changes.server.ts` adds `managerChangeCalendarLane` reusing
  `listManagerChanges`.
- `GET /api/admin/calendar`: additive `DayData.managerChanges?` gated by the
  same `canAccessAtVenue(session, venueScope, 'team.licences.view')` + venue
  scope check as `licenceExpiries` (omitted without the grant or under ALL
  VENUES; both arrays present for granted days).
- `CalendarClient`: month cell first entry `◆ DUTY MGR · <FIRST>` or
  `⚠ DUTY MGR DUE · <FIRST>` plus `+N DUTY MGR CHANGE(S)`; legend `◆ DUTY
  MANAGER CHANGE` / `⚠ DUTY MANAGER DUE`; day-modal `DUTY MANAGER CHANGES`
  section linking `/admin/team?tab=licences&change=<id>`. All hidden without
  `canViewLicences`.
- `DutyManagerChangesPanel`: `?change=<id>` deep link opens the detail once per
  id (handled ref; closing does not reopen on list reload; a new id opens
  again; unknown id is a no-op). Overdue deadlines whose deadline day fell in a
  previous month are not pinned onto the current month — they stay on the
  change list and dashboard ATTENTION.

### Non-rostered multi-venue admin staff profile (#421 — PR #441)

Deploy: additive `prisma db push` only (existing staff default `OPERATIONAL`,
no backfill).

- **Schema + pure lib:** enum `StaffWorkProfile { OPERATIONAL ADMIN_ONLY }`
  and `Staff.workProfile StaffWorkProfile @default(OPERATIONAL)`. Pure
  `lib/staff-profile.ts`: `operationalStaffWhere()` (returns `{ workProfile:
  'OPERATIONAL' }` — spread into every eligibility/selection query),
  `normaliseWorkProfile`, `isOperationalWorkProfile`,
  `isAdminOnlyWorkProfile`, `validateStaffProfileChange` (`ADMIN_ONLY` requires
  role ADMIN or MANAGER; bad value or ADMIN_ONLY+STAFF → 422), labels
  `ADMIN ACCESS ONLY — NOT ROSTERED` / `ADMIN ACCESS`.
- **Staff API:** `workProfile` on `GET/POST/PUT /api/admin/staff*`; changing it
  is ADMIN-only (a manager sending non-operational gets 403); ADMIN_ONLY skips
  requiring a PIN (any stored PIN stays unchanged and inert). `GET
  /api/admin/staff` still returns the whole directory (including ADMIN_ONLY).
- **Exclusions (`...operationalStaffWhere()`):** roster list, metrics, copy/
  templates/slots; shifts target rejection (400); availability grids, writes,
  time-off, locks staff picker (actor name lookups stay unfiltered), history;
  manual timeclock create/edit, live-staff staff rows, SwiftPOS timeclock
  matching, SwiftPOS staff-sync list, payroll staff rows; training status,
  guide warnings/retrain targets, section-work reconcile, position
  requirements; task assignees pickers/validation + review; tips auto-add and
  staff options; staff-event audiences/refs/validation; notices applicable
  staff/acks and calendar-notification staff; licence pickers and
  `staffWorksAtVenue`/`licenceStaffIdsForVenue`; food-safety staff options;
  breach picker; structure tree/graph; meeting-metrics staff count. Historical
  attribution names (docket status author, availability lock/comment authors,
  task authors, kitchen names) and management-meeting pickers stay unfiltered.
  Existing shifts/availability/clocks/payroll/tasks/tip shares/licences/event
  invites are never deleted when someone is switched to ADMIN_ONLY.
- **Worker app:** `POST /api/worker/login` adds `operationalStaffWhere()` to the
  PIN lookup; `POST /api/worker/switch` returns 403 `WORKER APP IS NOT
  AVAILABLE FOR ADMIN ACCESS ONLY PROFILES`. An already-issued worker JWT
  survives until the venue idle timeout.
- **Multi-venue admin access:** `StaffVenue` links for an ADMIN_ONLY profile
  bypass the home-venue `sharingEnabled` + STAFF-scope gate in
  `liveSharedVenueIdsForStaff`/`validateStaffVenueAssignments` (still live
  target venues and actor access; still ADMIN-only to write; bypass applies in
  `lib/staff-venues.server.ts`). `auditStaffVenueChanges` skips ADMIN_ONLY links
  (no `VenueShareEvent`). `buildVenueShareSummary` counts and `applyVenueShareAction`
  STAFF revokes are scoped to `workProfile: 'OPERATIONAL'`, so a sharing revoke
  never strips admin access. Session `availableVenueIds` updates at next login.
- **UI:** `StaffClient` adds the `ADMIN ACCESS` badge, `ALL / OPERATIONAL /
  ADMIN ACCESS` filter and shared-venue chips; `StaffEditModal` adds the WORK
  PROFILE selector and hides/disables operational fields for ADMIN_ONLY while
  preserving stored values (copy: admin-access venues do not need venue sharing
  enabled); `StaffAccessDrawer` shows the profile badge + explainer. Help adds
  the `staff-profiles` article; NAVIGATION/README updated.

### DateNav popover: today marker, one-month paging, shading (#448 — PR #469)

Client-only (`DateNav.tsx`); no schema/API change.

- Popover header arrows now step the three-month anchor **one month** per click
  (`shiftMonth ±1`, year wraps) and carry `aria-label`/`title` `PREVIOUS
  MONTH` / `NEXT MONTH` (glyph text unchanged). The top quick-nav strip is
  unchanged (already one unit).
- Today cell gets `aria-current="date"`, `title="TODAY"`, and an amber
  `ring-warning` marker: unselected today is `bg-white/10 font-bold ring-1
  ring-inset ring-warning`; today as selected start/end or mid-range keeps
  `bg-info` / `bg-info/25` and adds `ring-2 ring-inset ring-warning`. No inner
  text is added (day-number queries unaffected).
- The three month blocks are wrapped with `data-month-index={i}` and
  alternating tints `bg-grey-dark/50` (even) / `bg-grey-dark/20` (odd), with
  each `MON YYYY` header centred above its own block.

### Availability month view: fit-to-screen + zoom (#447 — PR #472)

Client-only (`localStorage` preference); no schema/API/route/dependency change.

- Pure `lib/availability-grid.ts`: `NAME_COL = 200`, `MIN_DAY_COL = 96`,
  `FIT_NAME_COL = 160`, `FIT_MIN_DAY_COL = 18`, `ZOOM_LEVELS = [50, 75, 100,
  125, 150]`, `DEFAULT_ZOOM = 100`, `GRID_VIEW_KEY =
  'hospo-availability-grid-view:v1'`, `AUTO_FIT_AFTER_DAYS = 14`, `gridMetrics`
  (fixed `200px repeat(n, minmax(round(96×zoom/100)px, 1fr))` vs fit `160px
  repeat(n, minmax(18px, 1fr))`), `compact = fit || zoom < 100`,
  `showNotes = !compact`, `parseGridView` (tolerant), `stepZoom`,
  `normaliseZoom`, `zoomLabel`, `defaultFitForRange`.
- `AvailabilityAdminClient`: `fitToScreen` + `zoom` hydrated from
  `localStorage` after mount (SSR-safe; private mode still works in-session);
  toolbar `GRID VIEW` cluster `FIT TO SCREEN` (`aria-pressed`) / `ZOOM OUT` (−)
  / readout `FIT` or `NN%` / `ZOOM IN` (+); zoom buttons disabled while FIT is
  on; a first visit with >14 days auto-fits in-session until the user toggles
  (not persisted until then). Compact mode hides `NOTE:` lines (note marker with
  `title` remains), renders `AvailabilityBar` unlabelled, collapses badges to
  glyphs with `title`/`aria-label`, tightens cells/drag handle and stacks day
  headers; drag-fill/selection/click-to-edit unchanged. The #446 weather strip
  consumes `metrics.nameCol` / `metrics.dayMin` so it stays aligned in FIT and
  every zoom level.
- `useScrollRestore` (`lib/use-scroll-restore.ts`): snapshot gains additive
  `elementsLeft` (`scrollLeft` per `[data-scroll-key]`), restored under the
  same drift guard; pre-#447 snapshots remain valid. Fixes horizontal jumps
  after soft refresh on the availability grid.
- Worker `/w/availability` unchanged. Help `team-roster-availability` updated.

### iVvy unmapped space → room form (#459 — PR #473)

Client-only (`IvvySettingsClient`); no schema/API change.

- `CREATE ROOM` on an unmapped iVvy space now opens a `Modal` (`NEW ROOM —
  SPACE #<id>`) instead of a confirm prompt: room name (prefilled uppercased
  from the space name), pax max (optional), colour picker (default display
  `#0E7490`; untouched sends `null`), table plan select (loaded best-effort from
  `GET /api/admin/areas?venueId=` → `floorPlans`, `NO FLOOR PLAN` default) and
  setup notes. `SAVE ROOM` posts `{ venueId, name, colour, capacity,
  floorPlanId, notes, ivvySpaceId }` to `POST /api/admin/areas`; success shows
  `CREATED <NAME>`, closes the modal and reloads rooms only (the loaded iVvy
  space list is kept so the space leaves the unmapped list). Validation/API
  errors render inline. Help `events-rooms-plans` updated.

### Share Free the Parking (FTP) across venues (#424 — PR #475)

Deploy: additive `prisma db push` only (`Venue.sharedFtpVenueId` + relation);
no backfill. Same-site / same-timezone assumption: the source venue's timezone
governs claim windows and date keys.

- **Schema + scope:** `Venue.sharedFtpVenueId String?` (+ `sharedFtpVenue` /
  `ftpSourceFor`). `ShareScope` gains `FTP` (`ftp` key, label `FREE THE
  PARKING`); `resolveSharingScopes` defaults `ftp` (with `swiftpos`/`location`)
  to **OFF** when absent — legacy `sharingEnabled: true` + null scopes never
  share parking. `VenueShareEvent.scope` is a plain string (no enum migration).
  Single hop only.
- **Resolver — `lib/ftp-source.server.ts` `resolveFtpContext(venueId, {
  venue? })`** → `FtpContext { consumerVenueId, consumerVenueName,
  effectiveVenueId, effectiveVenueName, shared, sourceVenueId, sourceVenueName,
  sourceVenue, timezone, sharedFrom }`; exports `FTP_SOURCE_SELECT`,
  `FTP_CONSUMER_SELECT`, `FTP_OWNING_VENUE_WHERE` (`deletedAt: null,
  isActive: true, sharedFtpVenueId: null`), `ftpSharedWriteMessage` (`SHARED
  FROM <VENUE> - MANAGE FREE THE PARKING IN <VENUE>`), `ftpReadOnlyError` (409),
  `ftpContextFlags` → `{ shared, canEdit, sharedFrom }`, `ftpSharedFrom`.
  No pointer = own rows. Pointer set = requires consumer master sharing on,
  source live/active/sharing-enabled/FTP scope on, no self-link, no chained
  source; otherwise **fail closed 409 and never fall back to the consumer's own
  rows**. Resolution is deliberately **not memoised** — every read is DB-live
  and routes are `no-store`/`force-dynamic`, so an owner edit or revoke applies
  at every receiver on the next request; any future cache must key on consumer
  + effective + source `updatedAt`.
- **Shared at source (live, one dataset):** `FtpSettings`, `ParkingConfig`,
  `FtpParkingType`, `Member`/`MemberPlate`, `FtpClaim` + evidence,
  `StaffParkingArea`/`StaffParkingPlate`/`StaffParkingPlateRequest`,
  `ParkingRegistration`, `ParkingKioskEvent` and `ParkingHealthCheck` all read
  and write at `effectiveVenueId`; runtime writes (claims, registrations, staff
  plates, kiosk events, health rows) are stamped with the **source** `venueId`
  so the duplicate guard, slot pools and live board are shared across every
  receiver — a plate cannot register/claim twice by moving venues. Owner admin
  writes only: receivers get read-only views; receiver writes/reveals return
  409 with the shared message, and secrets (`kioskCodeEncrypted`, PIN hashes,
  claim URL/code, code/PIN hints) are redacted (`lib/ftp-admin-views.ts`,
  `ftpSettingsView(..., { redactSecrets: ctx.shared })`).
- **Consumer identity kept public:** `/park?venue=<receiver>`, guest links, the
  kiosk cookie, credential token, guest token and manual token keep the
  **consumer** venue id so revoking/inactivating the source fails closed per
  receiver; kiosk `unlock` accepts `?venue=` (threaded from `ParkPage`), checks
  the code against the effective `kioskCodeHash`, sets the cookie with the
  consumer id, and with no venue param matches only owning kiosks. The
  open-kiosk fallback excludes receiver rows via `FTP_OWNING_VENUE_WHERE`.
  Public routes map resolver failures to their existing fail-closed responses
  (kiosk locked / guest disabled / 403).
- **Routes:** every admin FTP/parking route resolves the context (`ftp` +
  `kiosk-code`, `types(+[id])`, `guest-pin`, `kiosk-pin`, `pins`, `test-members
  (+[id], plates)`, `claims(+[id], evidence, evidence-pack, export)`, `health`,
  `config`, `registrations`, `metrics`, `live`, `staff-areas(+[id])`,
  `staff-plates(+[id], review)`); GETs read the effective venue and add
  `{ shared, canEdit, sharedFrom }`; writes return 409 on a receiver before any
  mutation. Worker routes resolve `session.venueId` → context, read/write at the
  effective venue, fail closed (`enabled: false` / 403) and return additive
  `sharedFrom`. `POST /api/admin/customer-groups/[id]/sync-parking` and
  customer-group → parking-type links are blocked 409 on a shared receiver
  (`lib/customer-group-parking.server.ts` / `customer-groups.server.ts`).
  `lib/breach-notices.server.ts` `autoFileBreachPlateRequest` resolves the FTP
  context and writes the staff plate request at the source (fail closed; fix
  commit from review).
- **Cron/health:** `runParkingHealthChecks`, `runFtpHealthChecks` and the claim
  pipeline health check select owning venues only (`venue: FTP_OWNING_VENUE_WHERE`)
  so shared config is probed once at the owner; receivers view shared health
  but cannot run checks. Admin health runs are owner-only.
- **Sharing core:** `SHARING_VENUE_SELECT` adds `sharedFtpVenueId`;
  `buildVenueShareSummary` adds outgoing/incoming FTP rows (itemCount 1, last
  in scope order); `applyVenueShareAction` treats FTP as a single-link scope
  (MUTE/UNMUTE 422; REVOKE/detach clears `sharedFtpVenueId` without deleting
  the receiver's own legacy rows — they resume when the link is cleared).
  `PUT /api/admin/venues/[id]` accepts `sharedFtpVenueId` (accessible source,
  `canShareFromVenue(source, 'FTP')`, chained source 409, self-link clears,
  GRANT/REVOKE audit only on real change, restricted manager 403).
- **UI:** `VenueSharingClient` adds the `FTP` scope toggle, `FREE THE PARKING
  SOURCE` selector and detach; `FtpSettingsClient`, `GuestParkingSettings`,
  `FtpFourHourPanel`, `FtpHealthPanel`, `StaffPlatesPanel`, `ParkingMembersPanel`
  and `ParkingMetricsClient` show `SHARED FROM <VENUE> - MANAGE FREE THE
  PARKING IN <VENUE>` and disable editing/reveal/health actions when shared;
  worker `WorkerParkingClient`/`WorkerStaffPlateCard` show a small shared-from
  note. Help `free-the-carpark` + `settings`, README, NAVIGATION updated.

## 2026-12-16 BATCH — SHARED ROOMS, SWIFTPOS CLERK GROUPS, LOCATION FILTER, TOUCH CLOCK-OUTS (PR #474, #476, #478, #480)

Four PRs merged after the #425–#475 batch. Schema additions are additive
`prisma db push` only; no backfill or migration script. Read-only vendor calls
only (no SwiftPOS/iVvy writes).

### SwiftPOS unmatched clerks — ignore list + security groups (#444 — PR #474)

Additive schema: `SwiftPosIgnoredClerk` (`venueId`, `clerkId`, `clerkName`
snapshot, `reason`, `createdById`/`createdByName`, timestamps + soft delete,
`@@unique([venueId, clerkId])` spanning soft-deleted rows, `@@index([venueId])`)
+ `Venue.swiftPosIgnoredClerks` relation, and `Venue.swiftPosClerkGroupMap
Json?` (per-venue location → clerk security group mapping, consumed by
#443). `SwiftPosStaffLinkEvent` action `IGNORE_CLERK | UNIGNORE_CLERK` (plain
string, no enum). `lib/swiftpos-staff.ts`: optional `groupId`/`groupName` on
`SwiftPosClerk` (tolerant camel/Pascal keys; old SwiftDOSnet builds →
`UNGROUPED`; paired Smartcile/SwiftDOSnet#80), `IGNORED` status in
`buildClerkRows` (removed before the suggestion ladder), `planBulkLinkPairs` /
`diffClerks` exclude ignored clerks (raw snapshot still stored), helpers
`ignoredClerkKeySet` / `isIgnoredClerkId` / `clerkGroupKey` / `clerkGroupLabel`
/ `normaliseClerkGroupMap` / `summariseClerkGroups` / `filterClerksByGroup` /
`filterClerksForLocations` (unmapped = all groups; ungrouped only unfiltered) /
`buildClerkGroupOptions` / `suggestClerkGroupForLocation` /
`findClerkGroupMapSuggestions`. Server: `loadIgnoredClerks`,
`loadIgnoredClerkKeys`, `loadVenueClerkGroupMap`, `ignoreClerk` (revives the
soft-deleted row in place), `unignoreClerk` (soft delete; 404 if not ignored),
`saveClerkGroupMap`; ignore/unignore audited in `SwiftPosStaffLinkEvent` in the
same transaction. `GET /api/admin/swiftpos/staff` adds `ignored`,
`clerkGroupMap`, `locations`, per-row group fields; `POST` adds `IGNORE_CLERK` /
`UNIGNORE_CLERK` / `SAVE_CLERK_GROUP_MAP` (guard `team.staff.edit`,
venue-scoped). Ignored clerks are excluded everywhere unmatched/unlinked are
counted/listed, applied AFTER the vendor caches so changes apply immediately:
LIVE STAFF unlinked + timeclock unmatched (`loadIgnoredClerkKeys` read per
request; clocks-only viewers with a location selection fetch lookups too),
`classifyTimeClockReport` (`ignoredClerkIds`), sync run changes / NEW /
bulk-link suggestions. UI (`SwiftPosStaffSync`): GROUP badge, group filter +
`UNLINKED BY GROUP` breakdown, `IGNORE` (confirm + optional reason), `IGNORED
(n)` section with `UNIGNORE`, location — clerk group mapping editor with
`USE SUGGESTED` + `SAVE MAPPING`, `RECENT CHANGES` renders ignore/unignore
events. Docs: `SOP-SWIFTPOS.md`, `NAVIGATION.md`, help
`team-roster-availability` / `settings`.

### Shared-in iVvy rooms + cached BEOs (#456 — PR #476)

`GET /api/admin/ivvy/rooms` exposes `ownerVenueId` / `ownerVenueName` and the
owner's `ivvySpaceId` read-only for shared rooms (narrowing #353 —
never host/key/secret/ivvyVenueId); `PUT` stays own-rooms-only and 409s a space
already mapped to a visible shared room (`SPACE #N IS ALREADY MAPPED TO <ROOM>
(<OWNER>)`). `IvvySettingsClient` renders shared rows as `SHARED`, `SHARED FROM
<OWNER>`, read-only `MAPPED TO SPACE #N` / `NOT MAPPED BY <OWNER>` text (no
`<select>`); `syncIvvyVenue` keeps own-rooms-only import and excludes
shared-mapped spaces from `unmappedSpaces`. Shared-room iVvy bookings resolve
via `areaScopeWhereForVenue` in `ivvyBookingPanel` / `ivvyBookingInVenue` /
`importIvvyBookingToEvent`: the panel returns `sharedRoom: true`, masks
`contact` (`RESERVED`), reads cached `IvvyBeo` rows from the owner/cache venue,
`canRefresh: false` (403 on `refresh=1`), and `IMPORT TO BEO PLANNER` is allowed
(receiver-owned event on the shared room from the cached PDF, no iVvy call); the
PDF route allows shared-room bookings for the receiving manager and keeps
foreign-venue 403s. `redactSharedRoomEvent` keeps `ivvyBookingId` (still strips
`uid`, `feedId`, `pdfPath`, `pdfUrl`, `description`, `location`, staffing/open
shifts/shifts). Room sharing accepts any live venue target (owner check + ROOMS
scope gate + audit kept) and the `RoomsPanel` share picker lists all live
venues. `IvvyBeoPanel` shows the shared-room banner, masked contact, no
refresh, import available. Docs: `README.md`, `NAVIGATION.md`, help
`rooms-plans` / `settings`.

### Shared dashboard SwiftPOS location filter (#443 — PR #478)

Additive `Venue.swiftPosLocationIds String[] @default([])` (edited in Settings
→ SWIFT POS → SALES → VENUE LOCATIONS; empty = all
lookups; consumer-scoped for shared SwiftPOS) populates the shared
`SwiftPosLocationFilter` bar on `/admin` (options from `GET
/api/admin/dashboard/widgets` `swiftPosLocationOptions`, persisted per user in
`Staff.dashboardLayout.settings.swiftposLocations.locations`, legacy
`swiftposSales.locations` fallback). Repeated `location=` params
(`Location_Number` 1—32767, dedupe/sort, max 16, strict 422) are
accepted by `swiftpos/sales/summary` (incl. `groupBy=hour` and month-to-date
`groupBy=day`), `dashboard/covers`, `dashboard/live-staff` and
`swiftpos/dockets`; multi-select fans out one vendor call per location
(concurrency 4 via `mapWithConcurrency`, per-selection caches, merge with
partial/truncated propagation) and responses add `appliedLocations`. `SALES
TODAY — BY LOCATION` rows/totals are restricted to the configured
locations (`restrictGroupedSalesToLocations`; empty config = unchanged;
truncated vendor page marks the subset partial/incomplete). `SWIFTPOS_SALES` /
`SALES_PACE` scope sales while budget stays venue-wide; `COVERS` scopes POS
covers while booked pax stays venue-wide; `LIVE_STAFF` scopes SwiftPOS clocks /
clerk sales / unlinked clerks (ignored clerks + `swiftPosClerkGroupMap` filters
apply; untagged SwiftPOS clocks stay with a note) while local HOSPO
clocks/roster/cost stay venue-wide; `LIVE_DOCKETS` filters paid/straight by
`Receipt.LocationNumber` with open dockets unfiltered + `OPEN DOCKETS NOT
LOCATION-SCOPED` note (Smartcile/SwiftDOSnet#82); `DATA_HEALTH` shows
`CONNECTION HEALTH — VENUE-WIDE` when filtered. Docs: `MENUS.md`,
`NAVIGATION.md`, `SOP-SWIFTPOS.md`, help `dashboard` / `ops-orders-bookings`.
Deploy: additive `prisma db push` only, no backfill.

### Clocked-off Touch clocks awaiting commit (#445 — PR #480)

`GET /api/admin/swiftpos/timeclock` + `lib/swiftpos-timeclock(.server).ts` parse
the additive vendor `finished` list + `truncated.finished` from paired
Smartcile/SwiftDOSnet#81 (`finishedSupported=false` when absent, so HHH
tolerates old builds). `ClocksClient` renders a read-only `FINISHED —
AWAITING COMMIT` list under `ON SHIFT NOW (SWIFTPOS)` (clock on/off, worked
minutes with the NZ break rule, location/role, `LIVE`/`SNAPSHOT`, `AWAITING
COMMIT`; never imported as `TimeClock`), with truncation and unsupported-build
notes; unmatched FINISHED-source clerks keep the `FINISHED` label. Range rule =
overlap (clockOn or clockOff venue-local day in range, for overnight shifts);
dedupe by non-zero lowercased `ClockingGUID` against any committed row and local
`TimeClock.swiftPosClockId` (finished GUIDs added to the same local lookup; no
Touch-id vs committed-id comparisons); no-GUID rows flagged `NO GUID —
MAY DUPLICATE` and deduped on normalised clerk + `clockOn`. No schema change;
docs/help/README/NAVIGATION updated.

## 2026-12-16 BATCH — CUSTOMIZABLE ACCESS ROLES (#451 — PR #486)

### Customizable access roles built from permissions (#451 — PR #486)

- **Schema (additive, `prisma db push` only):** `AccessRole` (`venueId`, ALL-CAPS `name` unique per venue spanning soft deletes, `description`, `isActive`, `sortOrder`, timestamps, `deletedAt`), `AccessRolePermission` (`roleId`, `permissionKey`), `StaffAccessRole` (`staffId`, `venueId`, `roleId`, unique staff+venue spanning soft deletes, `deletedAt`). One custom role per staff per venue.
- **Resolver — `lib/permissions.ts` `effectiveGrants(staffId, venueId)`:** role keys at the assigned venue union live manual `StaffPermission` keys; any live role assignment makes the account effectively restricted (computed, never written to `Staff.restricted`); ADMIN bypasses; unrestricted manager with no role unchanged; role/key edits are live on the next request; fail-closed on missing staff. All direct `StaffPermission` readers, admin page prop gating, meetings access and worker helpers (`tips`, `task`, `notice`, `staff-breach`, `breach`, `gift`, `guide`, `event`) now use it. Restricted managers now honour effective grants in those worker helpers instead of the old manager bypass (e.g. gift-card issue, guide/event authoring, task authoring).
- **ADMIN-only routes:** `GET/POST /api/admin/access-roles` (list with venue name + holder counts, create with venueId, sanitised via `completeGrantSet`, duplicate 409, revive deleted name) and `PUT/DELETE /api/admin/access-roles/[id]` (rename/replace keys, soft-delete role + live assignments). Extended `GET/PUT /api/admin/staff/[id]/permissions` with optional `roleByVenue: [{ venueId, roleId | null }]` (legacy `restricted`/`grants` payload unchanged; GET returns live `roleByVenue` + `roles`); role assignment validated against the target venue scope and role venue, rejected for floor STAFF, revives via upsert / clears via soft delete.
- **UI:** shared `PermissionTreeChecklist`; `StaffAccessDrawer` adds a per-venue custom role selector (NONE / role), effective RESTRICTED badge, SAVE AS NEW ROLE and union note (hidden for floor STAFF); new ADMIN-only `AccessRolesPanel` (opened from Team → STAFF → ACCESS ROLES header button, scoped to the active venue, create/edit with permission tree, delete, holder counts); `StaffClient` entry point. `PositionPermission`/Positions untouched. Custom roles apply to web-login ADMIN/MANAGER accounts only.
- **Docs/help:** README, NAVIGATION.md and new `staff-access-roles` help article updated.
- **Deploy:** additive `prisma db push` only; no backfill/migration/seed. No change to login, JWT, worker auth or floor STAFF admin access. FTP/venue-sharing settings remain restricted-manager blocked (a Calendar + Parking role grants `performance.parking.view` only).

## 2026-12-16 BATCH — WORKER ACCESS PROFILES (#450 — PR #488)

### Worker access profiles and per-staff worker app permissions (#450 — PR #488)

- **Additive schema (`prisma db push` only, no backfill/seed):** `WorkerProfile` (venue-owned, ALL-CAPS name unique per venue spanning soft deletes, description, isActive, sortOrder), `WorkerProfilePermission` (profileId + permissionKey, unique pair spanning soft deletes, replace-set with revive), `StaffWorkerProfile` (staffId + venueId unique one profile per person per venue, soft delete/revive), and `Venue.workerPermissionsReviewedKeys String[] @default([])` (per-venue new-key review marker). Relations on `Venue`/`Staff`.
- **Worker permission registry + resolver:** `apps/web/lib/worker-permissions/registry.ts` (`worker.<area>.<fn>` tree for 19 worker areas + action keys, implied area `view`, presets, health errors). `apps/web/lib/worker-access.ts` (pure) + `.server.ts` (DB): ADMIN and unrestricted MANAGER always get every worker key (literal override even with a profile); a restricted MANAGER's access = effective role/grant baseline AND assigned profile; floor STAFF are narrow-only (tips and training-status stay manager-only; profiles cannot widen baseline); no assignment = legacy baseline unchanged (`isDefault: true`); missing/deleted profile fails closed; unknown keys dropped; ADMIN_ONLY gets none. Read from DB per request, so edits apply next request — no WorkerSession JWT shape change.
- **Enforcement:** `lib/worker-route-guard.ts` `requireWorkerKey(session, key)` returns 401/403 `ACCESS DENIED` and is applied to every non-infra `/api/worker/**` route (coverage test asserts it). Infra allowlist (unguarded): `login`, `logout`, `session`, `session/refresh`, `switch`, `upload`, `upload-video`, `weather`, `access`. New `GET /api/worker/access` returns `{ allowedKeys, profileName, isDefault, isAdminOverride, firstName }` (`no-store`). Worker pages gate server-side and render shared ACCESS DENIED; dashboard hides disallowed tiles, skips their fetches and task live polling. Existing worker helpers intersect profile action keys with the existing baseline.
- **Admin API/UI:** `/api/admin/worker-profiles` GET/POST and `/[id]` PUT/DELETE guarded by `team.staff.access` + venue lock; delete returns 409 `IN USE` (assigned count + holder names, no silent fallback); `team.staff.access` CRUD UI is `WorkerProfilesPanel` in Team → STAFF (header button / drawer link). `GET/PUT /api/admin/staff/[id]/permissions` extended with `workerProfileByVenue` (validated venue-scoped upsert/soft-clear), `workerProfiles`, `workerProfileByVenue`, `workerBaselineKeysByVenue`; `StaffAccessDrawer` adds per-venue `WORKER APP ACCESS` (DEFAULT — ALL ALLOWED / profile selector / effective-keys preview).
- **New-key review prompt:** `lib/worker-permission-review.ts` computes `unreviewed = WORKER_PERMISSION_KEYS \ reviewedKeys`; `GET/POST /api/admin/worker-profiles/review` (`team.staff.access` + venue lock) returns/marks the per-venue state; `MARK REVIEWED` persists the full current key set. `WorkerProfilesPanel` shows the review strip (new keys, missing profiles, legacy-default reminder); `/api/admin/dashboard/widgets` adds `workerPermissionReview` (gated by `team.staff.access` at the venue) and Dashboard ATTENTION shows a yellow line until reviewed. Note: default reviewed list is `[]`, so existing venues see the initial key set as unreviewed until marked (no backfill by design).
- **Docs/help:** README “WORKER ACCESS PROFILES”, NAVIGATION Team row + Worker App note, new help article `worker-access-profiles` (ADMIN/TEAM) and `worker-app` worker note; required slug list updated.
- **Deploy:** additive `prisma db push` only; no backfill/seed. No `WorkerSession` JWT shape change; ADMIN/unrestricted managers unaffected; existing workers with no profile assignment keep today's access.

## 2026-12-17/18 BATCH — DASHBOARD, SWIFTPOS, STAFF + WORKER POLISH (PR #490–#534)

Thirty-six feature PRs (#490–#534, excluding release PR #491) merged on
2026-12-17/18, covering 37 issues. Every schema addition in this batch is
additive `prisma db push` only, no backfill or migration script. No SwiftPOS
writes and no stock posting anywhere in the batch. Release PR #491
(develop → main) was merged early in the session, promoting the 2026-12-16/17
batches (PRs #425–#490) to main; it is not part of the feature set below.

### Resolve recipe links in food safety import (#413 — PR #490)

- Pure food-safety importer (`lib/import/food-safety.ts`) adds `recipeName` to
  `FoodSafetyImportValues` and `recipes: { id, name }[]` to
  `FoodSafetyImportRefs`; METHOD rows resolve `recipe ?? recipeName` to the
  existing nullable `FoodSafetyMethod.recipeId` (`null` when no recipe).
- Unknown/ambiguous recipe names fail as `UNKNOWN_REF`
  (`RECIPE "…" NOT FOUND - ROW SKIPPED`) and default to SKIP; `GET
  /api/admin/import/food-safety` returns additive venue live recipes (cap
  1000); RECORD rows untouched; CREATE/SKIP-only and duplicate keys unchanged.
- Help `food-safety-records` import paragraph updated. Tests:
  `lib/import/food-safety.test.ts` and the import route test (known recipe,
  unknown/ambiguous, `recipeName` alias, prompt/meta, POST `recipeId`). No
  schema change.

### Searchable recipe and inventory pickers (#466 — PR #492)

- Upgrades the shared `SearchSelect` in place: additive
  `label`/`aria-label`/`aria-describedby`, combobox/listbox/option ARIA,
  Home/End/Tab keyboard handling, named `CLEAR` button, active-option scrolling
  (16 tests).
- Converts the P1 pickers to `SearchSelect`: `SwiftPosCreateRecipeModal`,
  `MenuItemServesEditor`, `MenuItemsClient`, `SwiftPosCreateProductModal`,
  `InventoryClient`, `SwiftPosMenuLinks`/`SwiftPosBulkLinkModal`,
  `SupplierPurchasingPanel`, `PurchaseOrdersClient`, `ElementInventoryPanel`,
  `SwiftPosImportModal` and `RecipesClient`.
- Native 2–5 option selects and `Combobox` untouched; P2 long-tail pickers
  deferred; no schema/API/auth/dependency changes. Tests: new
  `ElementInventoryPanel.test.tsx` and `SupplierPurchasingPanel.test.tsx` plus
  rewritten native-select assertions.

### Supplier certificates in file usage (#407 — PR #493)

- `lib/file-usage.ts` adds `FileUsage['kind'] = 'supplier-certificate'`; both
  single and batch lookups query live `SupplierCertificate` rows by `filePath`
  (supplier-name ref, `SUPPLIER REMOVED` fallback). Soft-deleted certificates
  don't count; a live certificate whose supplier is soft-deleted still blocks.
- `FileBrowser` shows a `CERT` chip; `DELETE /api/admin/files` returns 409
  `FILE IS LINKED — REMOVE OR RE-LINK IT FIRST` for files referenced by a live
  certificate.
- Tests: `file-usage.test.ts`, `FileBrowser.test.tsx`, new
  `app/api/admin/files/route.test.ts` (403 / 409 / unlinked delete). No schema
  change.

### CRITICAL escalation for food safety record failures (#409 — PR #501)

- Pure `lib/food-safety-records.ts` adds `recordAlertSeverity(type, data)` →
  `CRITICAL` only when the verdict is FAIL past the danger limit (chilled fridge
  > 10 °C or freezer outside −30…−12 °C; cook/doner/reheat/hot-smoke below
  60 °C; sous-vide below the food-type minimum; delivery note frozen > 0 °C or
  chilled > 10 °C; any thermometer-calibration FAIL). Everything else,
  PASS/NA and missing/unparseable data stays `WARNING`; evaluators and stored
  verdicts untouched.
- `raiseRecordFailEscalation` in `lib/food-safety-records.server.ts`
  (best-effort, never throws) creates the `HsAlert(kind: RECORD_FAIL)` at the
  computed severity and, when CRITICAL, also a venue-wide pinned URGENT
  `Notice` (`departmentId: null`, `requiresAck: false`, alert inserted first).
- Admin record POST and PUT (non-FAIL → FAIL transition only) call the shared
  helper; import stays alert/notice-free; response shapes unchanged. Tests:
  `food-safety-records.test.ts`, `.server.test.ts`, both records route tests.
  No schema change.

### CSV and JSON export for food safety reports (#408 — PR #503)

- New read-only `GET /api/admin/food-safety/report/export?format=csv|json&scope=full|category|type|methods|suppliers`
  (+ `category`, `type`, `from`, `to`, `venueId`) with the same
  `compliance.records.view` guard, venue scoping, 90-day default / 366-day cap
  and `ops.inventory.view` supplier gating as the PDF route; missing/unknown
  format 400; `private, no-store`; always attachment. CSV is `text/csv` with a
  UTF-8 BOM, JSON pretty-printed 2-space without BOM; `guardCsvFormula`
  prefixes formula-leading string cells with `'`.
- Shared request resolution extracted to `lib/food-safety-report-request.server.ts`
  (the PDF route is now a thin caller); pure `lib/food-safety-report-export.ts`
  builds scope-driven CSV flat tables / JSON model; additive report model
  fields `FoodSafetyReportModel.timezone` and raw ISO
  `ReportCertificateRow.issuedOn`/`expiresOn`; 250-row per-section cap kept.
- UI: CSV / JSON download anchors on Compliance → RECORDS, PROVEN METHODS and
  supplier certificates; docs/help updated. Tests: new export lib (11) and
  route (7) tests plus report/component additions.

### Curated Food Standards Code guidance (#411 — PR #504)

- New pure `lib/food-standards-guidance.ts`: curated FSANZ topics (labels =
  page titles, rules-free descriptions, centralised verified URLs, no runtime
  fetch), `GUIDANCE_BY_CATEGORY` for all 9 record categories, type overrides,
  `guidanceForRecordType` / `guidanceForCategory` / `codeGuidanceTopics` and
  the `GUIDANCE ONLY` disclaimer.
- `FoodSafetyRecordFormModal` shows a compact FOOD STANDARDS CODE GUIDANCE
  block (up to 3 links + disclaimer); `FoodSafetyRecordsClient` RESOURCES adds
  the guidance-only group beside the existing flat Code button; help
  `food-safety-records`, README and NAVIGATION updated.
- Tests: new `food-standards-guidance.test.ts` (8) and client guidance
  assertions. No schema/API/permission/network change.

### Worker food safety records screen (#406 — PR #506)

- Additive `Venue.workerFoodSafetyEnabled Boolean @default(false)` (`prisma db push`
  only, no backfill) with a Settings → GENERAL → WORKER FOOD SAFETY toggle;
  when off the tile is hidden and the worker API returns 403; existing records
  are kept.
- New `GET/POST /api/worker/food-safety/records` and
  `GET /api/worker/food-safety/access`: session venue + staff authoritative,
  fixed 8-type floor allow-list enforced on GET and POST (non-allow-listed 403),
  create + read only, verdict computed server-side, FAIL calls the shared
  CRITICAL escalation helper; GET returns `types`, `today`, `options` and a
  100-record cap.
- Worker dashboard `FOOD SAFETY` tile opens `/w/food-safety`
  (`WorkerFoodSafetyClient`: allow-listed picker, schema-driven form with live
  verdict, recent records); new worker keys `worker.food-safety.view` /
  `.record` added to FLOOR ESSENTIALS and KITCHEN CREW presets (they show in
  the #450 unreviewed-key prompt until marked). Docs/help updated. Tests:
  worker routes, client, page gate, registry, settings/venues route.

### Quick temperature picker on worker food-safety log (#498 — PR #510)

- New pure `lib/food-safety-temperature.ts`: chilled band defaults (4.5 °C
  default, 0–10, step 0.5) and fixed freezer band (−18 default, −25…−15),
  tolerant venue resolver, `quickTemperatureValues`, and opt-in `picker`
  metadata on `FRIDGE_TEMP` only.
- `WorkerFoodSafetyClient` adds quick-value chips and minus/plus steppers while
  keeping the numeric input; a new FRIDGE_TEMP record opens with the chilled
  default preselected, choosing FREEZER swaps band only while the value is
  still the previous default; admin modal untouched.
- Additive `Venue.foodSafetyTemperaturePicker Json?` (`prisma db push` only, no
  backfill) validated in `PUT /api/admin/venues/[id]` (422 on malformed /
  out-of-range), round-tripped in venues GET and edited in Settings → GENERAL →
  FOOD SAFETY TEMPERATURE; worker GET adds `temperaturePicker`. Tests: new lib
  test + route/settings/client updates. Docs updated.

### Harden MPI recalls matching and register lookup (#410 — PR #512)

- New trimmed live fixtures in `lib/__fixtures__/mpi-pages.ts` (both register
  forms, result/empty/changed-markup pages, the real Incapsula challenge page,
  recalls list/empty); `classifyRecallPage` (`OK | EMPTY | UNEXPECTED`) makes
  `fetchMpiRecalls` report layout-changed warnings and cache healthy parses
  only (10-min cache); register `classifyRegisterResponse` flags unexpected
  markup and is not cached.
- Recalls matching normalises diacritics/possessives/`&`/punctuation,
  distinguishes brand vs generic product tokens and handles brand variants;
  `RecallMatch` gains additive `reason` (`BRAND | PRODUCT`) and `confidence`
  (`HIGH | LOW`); generic single-word matches stay listed but low-confidence.
- Register lookup gains additive `status`/`fetchedAt`/`cached` plus in-memory
  per-register `diagnostics` (last success/failure/status/count);
  `RecallWatchPanel` shows an amber warning instead of green `NO MATCHES`;
  `MpiRegisterLookupModal` shows status/diagnostics and never renders
  `NO MATCHES` for unexpected markup.
- New help article `mpi-recalls-register` + `food-safety-records`/README
  updates. Tests: new server/client test files and expanded lib/route/component
  fixtures. No schema change, no DB writes.

### Food safety records help screenshots (#412 — PR #530)

- Adds six 1440×900 screenshots under `apps/web/public/help/`
  (`food-safety-records-tab.png`, `-add-modal.png`, `-methods.png`,
  `-certs.png`, `-mpi-lookup.png`, `-import-preview.png`) and embeds them in
  the `food-safety-records` help article at the matching sections (no prose
  rewritten).
- Guard tests in `lib/help.test.ts` assert every `/help/*.png` referenced by
  `HELP_ARTICLES` exists with non-empty alt text, and that `food-safety-records`
  references all six; captured from demo data only. No schema/code change.

### Serving days and hours on menus (#470 — PR #505)

- Additive new `MenuServingWindow` (`menuId`, `dayOfWeek` 0–6, `fromTime`,
  nullable `toTime`, unique `[menuId, dayOfWeek, fromTime]`, index `menuId`;
  rows replaced wholesale — a deliberate no-`deletedAt` exception like
  `ServiceSlot`); `prisma db push` only, no backfill. Zero windows = always
  available; no overnight windows (`toTime <= fromTime` rejected).
- Pure `lib/menu-availability.ts` (`validateServingWindows`, `isMenuServedAt`,
  `describeMenuServing`, `describeNextMenuServing`, `menuServingViolation`) +
  `OUTSIDE_SERVING_HOURS` violation kind; `POST/PUT /api/admin/menus` accept
  `servingWindows` (omitted untouched, `[]` clears, array replaces); menu GETs
  return ordered `servingWindows`.
- UI: menu list summary + amber `CLOSED NOW · OPENS …` badge; `MenuBuilder`
  SERVING HOURS editor with live availability; `NewOrderModal` shows the rule
  and disables CREATE when out of hours.
- Orders hard-block: `POST /api/admin/orders` and reschedule/retime `PATCH
  /api/admin/orders/[id]` return 422 `OUTSIDE_SERVING_HOURS`; events/BEO/worker
  events/templates/guides are advisory warnings only. Docs (`MENUS.md`, README,
  NAVIGATION, `ops-menu` help) updated. Tests: new `lib/menu-availability.test.ts`
  + menu/order routes + menu/event components.

### Attach menus to services as availability restrictions (#471 — PR #507)

- Additive new `ServiceMenu` junction (`serviceId`, `menuId`, `sortOrder`,
  timestamps, `deletedAt`, unique `[serviceId, menuId]`, index `menuId`) with
  `Service.menus` / `Menu.services`; re-add revives in place; `prisma db push`
  only, no backfill.
- Rule: a menu attached to ≥1 live active service is offered only while one of
  those services runs on the date (union, `ServiceSlot` + `ServiceException`
  honoured); unattached menus stay unrestricted. Pure `lib/service-menus.ts` +
  `.server.ts`.
- `PUT /api/admin/services/[id]` accepts optional `menuIds` (omitted untouched,
  `[]` clears, array replaces; same-venue live validation 400); service GETs
  include `menus`; menu GETs add `services`; `/api/public/config` and
  `/api/public/availability` add per-service `menus` (inactive/deleted/
  cross-venue excluded; closed date returns `[]`).
- `ServicesClient` adds MENUS checklist and cards show the menu list; order/
  event/worker-event/guide pickers badge restricted menus and `NewOrderModal`
  adds an advisory warning (no 422). Docs `MENUS.md` / `ops-menu` updated.
  Tests: `service-menus.test.ts` (20), route tests, `ServicesClient`,
  `NewOrderModal`.

### Product composition model + SwiftPOS sales composition rollup (#461, #467 foundation — PR #511)

- Additive schema (`prisma db push` only, no backfill):
  `MenuItemOptionGroup.quantityBasis String?` (`PER_ITEM` default |
  `PER_COVER`); `MenuItemOptionChoice` gains `menuItemId`, `recipeId`,
  `componentQty`, `swiftPosCode` (+ FKs/indexes). Existing
  `inventoryItemId`/`qty`/`uomId` stock target unchanged.
- Pure `lib/menu-options.ts` normalises/validates one component target per
  choice (product XOR recipe XOR stock item), positive quantities, quantity
  basis and the `$0` POS code; `PUT /api/admin/menu-items/[id]/options`
  persists and venue-validates targets; new `GET …/options/targets` feeds the
  grouped searchable picker; `MenuItemOptionsEditor` adds QTY BASIS +
  COMPONENT TARGET / QTY / `$0 POS CODE` (menu-line entry only for v1).
- Local stock drawdown (`lib/order-drawdown.ts` / `.server.ts`) resolves
  `MENU_ITEM`, `RECIPE` (× `componentQty`) and `INVENTORY_ITEM` choices through
  one loader; stock-posting preview reports unresolved child targets; reconcile
  uses the resolved path. SwiftPOS consumption no longer stays serves-only
  (#667 PR 2): matched product sales keep the serve path (a parent sale never
  expands its options), and unmatched option codes draw only when a single live
  option choice owns the code; ambiguity is reported, never guessed.
- Pure `lib/swiftpos-composition.ts` builds request-time `compositionRollups`
  on the sales report (no extra vendor call, nothing persisted): parent
  qty/gross/net unchanged, nested component rows with rung / expected /
  attributed / standalone and caveats; `SwiftPosSalesClient` renders SET MENU /
  COMPOSITION. Docs `MENUS.md` §8/§12, `SOP-SWIFTPOS.md`, help updated. Tests:
  menu-options, order-drawdown(.server), swiftpos-composition, sales
  server/client, options/targets route.

### KVS cook totals from $0 modifiers and component portions (#467 — PR #520)

- Additive `composition` map on `GET /api/admin/swiftpos/dockets` built
  post-cache from live local `MenuItem` option groups
  (`lib/kvs-prep-totals.ts` + `.server.ts`): parent `swiftPosId` → `PARENT`;
  choice `swiftPosCode` / child product `swiftPosId` → `COMPONENT` with names,
  qty and basis; a local DB error degrades to `{}`.
- `buildKvsCookTotals` attaches instruction / `$0` component lines to their
  parent dish via SwiftDOSnet #109 context (`parentDetailId` /
  `parentLineCounter` / `parentInventoryCode`) when present, falling back to
  the nearest preceding dish in the same print group; matches choices by
  `swiftPosCode` (PLU text/description/code) and child products by
  `swiftPosId`, never guesses shared keys (surfaces `ambiguous` unmatched),
  aggregates open + in-window straight tickets into parent dish
  and modifier/portion rows (component qty = parent line qty × `componentQty`;
  standalone component lines count as their own dish); excludes SERVED lines,
  respects the station filter, lists unmatched instruction text separately.
- `KitchenDocketsClient` adds read-only COOK TOTALS (`DISHES` + `MODIFIERS /
  PORTIONS` + `UNMATCHED MODIFIERS`) computed from the same 5 s poll. Docs/help
  updated. Tests: new `kvs-prep-totals.test.ts` (10) + `.server.test.ts` (2),
  dockets route/server/client updates. No schema change, no new route, no
  SwiftPOS writes.

### Menu item equipment and consumables in BEOs (#463 — PR #509)

- Additive `MenuItemInventoryItem.qtyBasis String?` (`PER_UNIT`/null scales by
  ordered dish qty; `FIXED` counts once per event) (`prisma db push` only, no
  backfill), edited in `MenuItemEquipmentEditor` and saved by the equipment
  route.
- New pure `lib/event-equipment.ts` + `.server.ts` derives aggregated EQUIPMENT
  / PACKING rows from MENU_SELECTION / DRINKS_SELECTION lines + bound
  PER_PERSON package picks using the same effective quantities as
  `computeEventTotals`, batched per venue, own live products only, skips
  purged items and tolerates malformed config.
- New read-only built-in BEO block `PACKING_LIST` (`EQUIPMENT / PACKING`,
  group LOGISTICS, empty config) renders `BeoPackingList` in admin and worker
  BEO views; `BeoPdfData.equipment` + `packingRows` printed in FULL + KITCHEN
  only; CLIENT share hides it via `INTERNAL_BLOCK_TYPES`. Counts are advisory,
  no stock deduction.
- Tests: new `event-equipment(.server).test.ts`, `BeoPackingList.test.tsx`,
  updated beo-blocks/pdf/share/events/EventBuilder/WorkerEventsClient/equipment
  editor tests; help `events` / `ops-menu` updated.

### ADMIN-only room ownership transfer (#458 — PR #508)

- Settings → ROOMS edit modal gains **TRANSFER OWNERSHIP →** for ADMIN only;
  `GET/POST /api/admin/areas/[id]/transfer` (MANAGER always 403), pure
  `lib/room-transfer.ts` planner + `lib/room-transfer.server.ts` executor in
  one transaction + audit, plus `RoomTransferModal` (target venue,
  keep-source-as-share and clear-iVvy-mapping flags, warnings, blockers).
- Moves `Area.venueId` + owner `AreaVenue` link (reviving a muted/deleted
  receiver row); source-owned calendars/imported events and weather rules move
  with the room; iVvy mapping kept unless told; a live target room on the same
  `(venueId, ivvySpaceId)` 409s naming it; foreign-owned table plans clear;
  source-owned bookings, BEO events and MANUAL calendar events are detached
  (never moved), combination links dropped when the other room is not visible
  to the target.
- Audit writes one `VenueShareEvent` `scope: 'ROOMS'`, `action: 'TRANSFER'`,
  reason `ROOM TRANSFERRED: <NAME> — FROM <SOURCE> TO <TARGET>` after the
  transaction; shared-in rows stay read-only. Tests: room-transfer (18), server
  (10), route (16), RoomsPanel (+5). No schema change.

### Per-room SHARE button on the ROOMS list (#457 — PR #524)

- Owner room rows in `RoomsPanel` gain a `SHARE` / `SHARED (n)` button beside
  COMBINE/EDIT/⋮ (hidden with no other live venues or on shared-in rows)
  opening a shared `RoomShareModal` / `RoomSharePicker` (extracted from the
  edit modal, same confirm copy and `shareOptionsFor` exclusion).
- Saving sends only `{ sharedVenueIds }` to the existing partial `PUT
  /api/admin/areas/[id]` (no new endpoint), shows server errors inline
  uppercased, closes + reloads on success; `RoomEditorModal` keeps its full
  save and `useDirty` behaviour; shared-in rows stay read-only. Help
  `rooms-plans` updated. Tests: `RoomsPanel.test.tsx` (+5). No schema/API
  change.

### Richer POS product create, retail ledger and edit link (#465 — PR #502)

- Linked rows in `SwiftPosMenuLinks` gain per-item PRODUCT INFO
  (`MenuItemDetailsModal`) and OPEN IN MENU ITEMS deep link
  (`/admin/ops?tab=inventory&sub=menu-items&product=<id>`);
  `MenuItemDetailsModal` honours read-only without `ops.menus.edit` and adds a
  ledger-category datalist; `OpsClient` forwards `?product=`.
- Batch import gains a `RETAIL` target = new stock item + recipe-less product +
  1:1 EACH `MenuItemServe` (`OTHER`, qty 1) so retail sales draw stock; since
  #667 STOCK and RETAIL both create this 1:1 EACH serve (RECIPE creates a MADE
  serve); per-row editable localName/price/category; requires
  `ops.menus.create` + `ops.inventory.create` + `ops.menus.edit`
  (`import.canCreateRetail`); response adds `created.serves` / `serveId`.
  Per-row CREATE PRODUCT with a recipe creates a `MADE` serve in the same POST;
  plain recipe-less products still get no serve picker.
- Additive nullable `MenuItem.ledgerCategory` (free text, trimmed/UPPERCASE,
  ≤80; `prisma db push` only, no backfill), accepted by menu-item POST/PUT,
  returned on local + shared items and editable in `MenuItemsClient` / PRODUCT
  INFO; source-owned for shared products.
- New `lib/swiftpos-category-rollup.ts` `rollupSalesByLedgerCategory` (ledger
  categories + UNCATEGORISED / UNMATCHED / AMBIGUOUS buckets, totals, share %,
  complete flag) added to the sales report as `categoryRollups` (no extra
  vendor call, nothing stored); Settings → SWIFT POS → SALES shows SALES BY
  LEDGER CATEGORY with incomplete notice. Docs/help updated. Tests: new
  ledger-category + rollup tests and route/client/modal updates.

### Verify dockets and clocks against the v1 contract (#414 — PR #513)

- `lib/swiftpos-dockets.ts` paid-line classifier drops raw system (`Ø`/COMMENTS),
  cleared/void text, zero-qty cleared, discounts and negative-qty reversals
  (still counted in `hiddenReversals`) before building `DocketLine[]`; keeps
  genuine modifiers as indented `instruction` rows and sorts by numeric
  `lineCounter`; receipts left with no lines are dropped; additive `totalValue`
  parsed on `PaidDocketsPage`; open-table parser untouched.
- `KitchenDocketsClient` renders a compact `CLEARED BEFORE <time>` notice when
  `straight.clearedBefore` is set; `ClocksClient` shows `COMMITTED CLOCK LIST
  TRUNCATED — NARROW THE DATE RANGE TO FETCH THE REST.` whenever
  `import.truncated` is true, even with no committed rows.
- Timeclock §5.7 needed no parser change: fixtures/tests lock Touch
  `unavailable` partial 200 still importing committed rows, committed
  ProblemDetails 500 → 200 `UNAVAILABLE` with detail + `no-store`,
  `truncated.committed`, §5.7 example shape (`clockingGuid: null` live) and
  lowercase/zero/fallback `clockingKey`. Docs `SOP-SWIFTPOS.md`, `MENUS.md`
  updated. Tests: dockets parser/pager/route/client, timeclock route/lib and
  `ClocksClient`. No schema change, no SwiftPOS writes.

### Harden live dockets KVS board and status route (#415 — PR #515)

- Docket server reads open dockets, paid paging and `/api/health` concurrently
  via `Promise.allSettled`; open rejection still throws (never cached), paid
  fails soft, health failure → `UNKNOWN`; `fetchPaidDockets` gets an optional
  deadline signal and capped paid pages (5, ~9 s deadline); receipts dedupe by
  `transactionKey` and paging stops when a page yields no new keys.
- `parseKitchenDockets` keeps the exact raw vendor id string (64-bit safe past
  2^53) while `transactionId` stays numeric; status PATCH caps `transactionId`
  at 64 and `lineKey` at 32 (400), retries P2002 once as an update then 409;
  stale `SwiftPosDocketLineState` rows (>7 days) are soft-deleted by a daily
  08:00 internal-cron job (`pruneDocketLineStates`).
- Straight-ticket DONE/undo: server keeps completed straight tickets; client
  hides a ticket only when confirmed served and lists completed ones under DONE
  where tapping SERVED posts `PENDING` to undo; open + straight tickets merge
  oldest-first by wall-clock anchor (invalid last, stable tiebreak).
- Docs/help updated. Tests across dockets parser/server/route, status route
  caps/P2002, prune helper + cron, `KitchenDocketsClient` in-flight/failed/
  undo/ordering. No schema change, no vendor writes.

### SwiftPOS clocks import edge-state polish (#416 — PR #516)

- `GET /api/admin/swiftpos/timeclock` 400 bodies gain additive `code`
  (`NOT_CONNECTED`, `VENUE_REQUIRED`, `INVALID_RANGE`);
  `ClocksClient` `posErrorFrom()` reads `code` first (legacy message-prefix
  fallback) and maps other 400s to a new `BAD_REQUEST` → warning `REQUEST
  REJECTED` badge.
- `SwiftPosTimeClockImportSummary` adds `raceSkipped` (import summary separates
  P2002 concurrent-create skips from `unchanged`); the Clocks tab reloads
  local clocks when `created + updated + raceSkipped > 0`.
- Per-row skipped list collapses behind `SHOW SKIPPED (n)` / `HIDE SKIPPED`
  (only when skipped rows exist; summary counts stay visible; resets on
  venue/date change). Pending (awaiting ClockOff) list unchanged.
- Tests: timeclock route (29) and `ClocksClient` (38) updated. No schema change.

### KVS courses, holds, instructions and allergens (#464 — PR #518)

- Additive schema (`prisma db push` only, no backfill):
  `SwiftPosDocketLineState.heldAt` / `heldById` (line holds independent of
  status) and new `SwiftPosDocketHold` (`venueId`, `source`, `transactionId`,
  `heldAt`, `heldById`, soft delete; unique `[venueId, source, transactionId]`
  spanning deleted rows) for whole-ticket holds.
- Pure `lib/swiftpos-dockets.ts`: `docketCourseSections` groups tickets into
  ordered print-group sections (headers shown only when >1), `docketSplitHints`
  flags same-table/booking tickets sharing a print group;
  `docketStationMatches` keeps ticket inclusion and `KitchenDocketsClient` dims
  other-station lines with `OTHER STATION`.
- New `lib/docket-instructions.ts` conservatively parses plate counts
  (`N PLATES` / `PLATES N` / `N X PLATES`), `HOLD` scope (LINE / TICKET) and
  exact ALLERGENS lexicon (incl. `ALLERGEN:` / `ALLERGY` forms; generic diet
  words stay `GENERIC`); annotates lines with additive fields;
  `mergeDocketAllergenChips` merges attached-instruction allergens onto dish
  chips (local menu allergens gold, POS-instruction warning-styled).
- Status PATCH accepts `action: 'HOLD' | 'UNHOLD'` with `target: 'LINE' |
  'TICKET'` (same guard/caps, no-op keeps stamp, P2002 retry); status writes
  never touch holds, PENDING undo keeps a held row live and UNHOLD on a
  hold-only PENDING row soft-deletes it; loaders keep held PENDING rows,
  resolve `heldByName`, merge after the 4 s cache; prune also cleans stale
  `SwiftPosDocketHold` rows.
- UI: course headers with dish counts, PLATES ×N + HOLD / HOLD · WHOLE DOCKET
  chips on instructions, dish HOLD/UNHOLD + header HOLD ALL/UNHOLD ALL, dimmed
  held lines, held tickets `ON HOLD` excluded from the waiting alert and kept
  visible until unheld. Vendor companion filed Smartcile/SwiftDOSnet#83.
  Tests/docs (SOP §6, MENUS §8, help).

### Map master groups to venue locations (#482 Phase 1 — PR #523)

- Additive `Venue.swiftPosMasterGroupLocationMap Json?`
  (`{ "<locationId>": ["<masterGroupKey>", ...] }`, consumer-scoped like
  `swiftPosLocationIds`, never written to a shared source; `prisma db push`
  only, no backfill). Mapping screen + storage only — no sales numbers change
  yet.
- New pure `lib/swiftpos-master-groups.ts`: master-group key identity (numeric
  `MasterGroup` id else uppercased name), tolerant map reader, strict validator
  (one location per group, 422 on invalid/duplicate/blank), editor row builder,
  reverse lookup and a tested Phase-2 attribution planner
  (`planMasterGroupAttribution`).
- New `GET /api/admin/swiftpos/master-groups` (session + `ops.inventory.view`,
  venue-scoped, identity guard, ~5 min cache, `?refresh=1`; structured
  `NOT_CONFIGURED` / `AUTH_FAILED` / `ERROR`, never a fake OK);
  `PUT /api/admin/venues/[id]` accepts the map (clear with `null` / `{}`);
  `lib/swiftpos-products.ts` also parses numeric `masterGroup`.
- Settings → SWIFT POS → SALES → VENUE LOCATIONS gains MASTER GROUP
  ATTRIBUTION (one row per location, saved rows for removed locations, add
  picker/chips, unknown-key label) with copy that covers/clocks/dockets stay
  POS-location; docs/help updated. Tests: new master-groups lib + route tests,
  products/venues route, sales client.

### Clock location ownership + shared-family attribution (#483 — PR #525)

- Additive `TimeClock.swiftPosLocationId String?` / `swiftPosLocationName
  String?` stamped on import (`prisma db push` only, no backfill; no global
  unique on `swiftPosClockId`).
- New pure `lib/swiftpos-venue-locations.ts` (+ server half) reuses
  `Venue.swiftPosLocationIds` as the shared-family location→venue ownership
  map (`OWN | OTHER | AMBIGUOUS | UNMAPPED | NO_LOCATION`); strict in SHARED
  mode (owner + live receivers 2+), single-venue behaves as before.
  `classifyTimeClockReport` filters live/committed/finished rows before clerk
  matching and reports `outOfLocation` / `unmappedLocation` (capped samples),
  adding `importedElsewhere` / `import.importedElsewhere`;
  `loadSwiftPosTimeClock` looks up `swiftPosClockId` across family venues
  (never moves/deletes); LIVE STAFF clocks carry the same scope counts,
  `hospoRateForSwiftPos` filters candidates to own positions; payroll includes
  shared staff.
- `PUT /api/admin/venues/[id]` returns 409 `SWIFT POS LOCATION CONFLICT —
  LOCATION n ALREADY CLAIMED BY <venue>` with `conflicts`; existing conflicts
  are treated AMBIGUOUS (no import) and warn.
- `ClocksClient` gains read-only `SKIPPED — OTHER LOCATIONS (n)` / `UNMAPPED
  LOCATION (n)` strips, config/conflict warnings, `ALREADY IMPORTED AT ANOTHER
  VENUE` and stamped location sub-label; `LiveStaffWidget` skipped note; sales
  client ownership copy. Tests: new `swiftpos-venue-locations.test.ts` +
  timeclock/live-staff/payroll/venues route/ClocksClient updates. Docs updated.

### Fix clerk security groups and allow multiple per location (#484 — PR #526)

- `Venue.swiftPosClerkGroupMap` JSON becomes
  `{ "<locationId>": ["<groupKey>", ...] }`; legacy single-string entries load
  as one-item arrays and upgrade on save; arrays trimmed/deduped/sorted, empty
  locations dropped. No schema change (column already `Json?`).
- `filterClerksForLocations` keeps a clerk whose group matches ANY mapped group
  of the selected locations; any selected location unmapped → all groups;
  suggestions skip already-mapped locations.
- `parseClerks` keeps flat #80 `groupId`/`groupName` and also tolerates nested
  `group`/`clerkGroup` objects; `GET /api/admin/swiftpos/staff` returns arrays,
  POST `SAVE_CLERK_GROUP_MAP` accepts arrays or legacy strings.
- `SwiftPosStaffSync` mapping uses inline per-location chip toggles
  (`aria-pressed`) with an `UNMAPPED — SHOW ALL GROUPS` reset and all-row group
  options; when rows load with no group data, an inline notice names
  Smartcile/SwiftDOSnet#80 and disables the mapping controls (rows stay
  visible). Docs updated. Tests: staff lib/server/route, live-staff route,
  `SwiftPosStaffSync`.

### ADMIN staff hold no positions or sections (#449 — PR #514)

- Server invariant: `PUT /api/admin/staff/[id]` force-clears `StaffPosition` /
  `StaffSection` when the post-save role is `ADMIN` (ignores incoming relation
  payloads, cleans legacy ADMIN rows on next save); `POST /api/admin/staff`
  ignores relation payloads for role ADMIN. Response shapes unchanged; no
  schema change.
- `reconcileSectionWork` skips role-ADMIN staff, `reviewSectionWork` CONFIRM
  returns 409 for role-ADMIN, `reconcileVenueSectionWork` excludes role ADMIN.
- Both staff edit forms (`StaffClient`, shared `StaffEditModal`) load ADMIN
  with blank relation state, hide positions/sections controls, clear state on
  switching to ADMIN and omit stale values from save bodies; ADMIN_ONLY
  work-profile semantics (#421) unchanged. Tests: staff route tests,
  `section-work.server.test.ts`, both client suites.

### Order staff by first name + custom staff order (#452 — PR #517)

- Additive nullable `Staff.sortOrder Int?` (one global slot per person, shared
  staff included; `prisma db push` only, no backfill); new/unranked staff stay
  null and sort after ranked staff.
- Default ordering is now `[{ sortOrder: asc, nulls: last }, { firstName: asc },
  { lastName: asc }]` across `GET /api/admin/staff`, `/api/admin/availability`,
  `/api/admin/roster` and `lib/training-status.server.ts`; the Clocks filter
  inherits via the staff list; `lib/training-status.ts` `sortTrainingRows` is
  now a stable sort on `onShift` then urgency level (no name tiebreak) to keep
  custom order.
- New `POST /api/admin/staff/reorder` (`{ venueId?, order: string[] }`,
  `team.staff.edit`; MANAGER venue-locked to active venue, ADMIN venue-access
  checked; 400 empty order; foreign/stale ids ignored; compact sequential
  `sortOrder` in one transaction); staff GET returns `sortOrder`.
- `StaffClient` shows FIRST LAST and adds a `⠿` pointer-drag handle
  (visible-list drag + `insertSubset` merge via pure `reorderSubset`,
  optimistic, one reorder in flight, revert + inline error). Trade-off
  documented: reordering a shared person changes their global slot. Tests:
  staff-groups, training-status(.server), staff/reorder route, StaffClient,
  order assertions in availability/roster route tests.

### Hide a staff member's pay from view but keep it in totals (#453 — PR #519)

- Additive `Staff.payHidden Boolean @default(false)` (person-level across
  venues; `prisma db push` only, no backfill) and a new elevated
  `team.payroll.viewhidden` (`VIEW HIDDEN PAY`) key, kept out of non-OWNER
  presets.
- Dedicated `lib/pay-visibility.server.ts` checks ADMIN or an explicit live
  `StaffPermission` / live `AccessRole` carrying the key at that venue (not
  normal grant resolution; an unrestricted manager can be granted the key with
  RESTRICTED off). Toggle authority = ADMIN + key holders via the staff editor,
  still under `team.staff.edit` / shared-staff rules; PUT preserves stored
  base/position rates when an unauthorised editor saves a hidden staff member
  (PUT-wipe guard).
- Unauthorised viewers lose per-person pay figures across staff list/detail,
  roster week + roster PDF (hours only), clocks meta, LIVE STAFF (`PAY
  HIDDEN`) and payroll (amounts/payslips/rates blanked or dashed; CSV/HTML
  blanked) while server-computed roster summaries, position totals, payroll
  period/grand totals and aggregate totals (labour cost, SPLH, labour %,
  staffing ratio, meeting metrics) keep real rates. Role default pay rates stay
  visible as configuration.
- UI: `HIDE PAY` toggle + `PAY HIDDEN` placeholders in `StaffClient` /
  `StaffEditModal` and display updates across roster/payroll/live-staff.
  Docs/help updated. Tests across pay-visibility helpers, staff/roster/payroll/
  export/live-staff routes, PDF and components.

### Duplicate staff email handled as 409 (#454 — PR #521)

- `Staff.email` stays globally unique (spanning soft-deleted rows); `POST
  /api/admin/staff` and `PUT /api/admin/staff/[id]` pre-check the email without
  `deletedAt: null` so a soft-deleted holder returns a clean 409 instead of a
  raw Prisma P2002 500, and catch structural P2002 on create/update as the same
  409.
- 409 bodies gain additive `code` (`EMAIL_TAKEN` / `EMAIL_TAKEN_DELETED`) and
  clearer copy; ADMIN responses for a live clash include additive
  `existingStaff: { id, name, venueId, venueName }` (MANAGERs get generic copy
  only); soft-deleted emails remain blocked (no auto-revive; #485 permanent
  delete is the escape hatch).
- New pure `lib/staff-email.ts` (`staffEmailClashBody`,
  `isPrismaUniqueViolation`); `StaffClient` create modal shows the inline 409
  plus an ADMIN-only `OPEN EXISTING STAFF` button opening the existing record in
  `StaffEditModal` to add the venue. Tests: `staff-email.test.ts`, both staff
  route tests, `StaffClient`. No schema change.

### Show deleted staff with restore and permanent delete (#485 — PR #527)

- Additive new audit table `StaffPurgeEvent` (`venueId`, `staffId`,
  `staffName`, `staffEmail?`, `staffRole`, `actorId`, `actorName`,
  `removed Json?`, timestamps, soft delete; indexes `(venueId, createdAt)` /
  `(staffId)`; no FK to Staff) + `Venue.staffPurgeEvents`; `prisma db push`
  only, no backfill.
- `GET /api/admin/staff?deleted=1` lists only soft-deleted staff in the
  venue/shared scope (default GET unchanged; rows add `deletedAt`; shared
  deleted staff appear flagged `SHARED`); new `lib/staff-scope.server.ts`;
  `POST /api/admin/staff/[id]/restore` (`team.staff.edit`) clears `deletedAt`
  only (returns INACTIVE), 404 out of scope, 409 `STAFF MEMBER IS NOT DELETED`
  if live; non-ADMINs cannot restore ADMIN/MANAGER or shared staff at a
  receiving venue.
- `DELETE /api/admin/staff/[id]?permanent=1` is ADMIN-only, requires an already
  soft-deleted target (409 `SOFT-DELETE THIS STAFF MEMBER FIRST`), refuses with
  409 `{ error: 'IN USE', blockers }` while any physical Staff history row
  exists (`lib/staff-usage(.server).ts` exhaustive catalogue; cascade tables
  excluded and counted in the audit `removed`), hard-deletes + writes
  `StaffPurgeEvent` in one transaction, catches P2003 races as 409 and frees
  the unique email.
- `StaffClient` gets `SHOW DELETED` / `HIDE DELETED`, a DELETED STAFF panel
  (`DELETED` badge, shared chip, day-first date, RESTORE / RESTORE AT HOME
  VENUE, ADMIN-only PERMANENT DELETE with warning modal) and
  `InUseBlockersModal`. Docs/help (`staff-profiles`) updated. Tests: staff
  routes, new restore route test, staff-usage(.server), StaffClient.

### Shared-with-us visibility + notice on new venue shares (#455 — PR #522)

- Settings → SHARING gains a **SHARED WITH US** panel grouped by source venue
  (live ACTIVE scope/item counts, muted/disabled scopes on a secondary line,
  last action/actor) and a session-dismissible **NEW SHARES** call-out naming
  recent incoming cross-venue grants (`TWO SHARED 2 ROOMS WITH YOU — 10-12-2026
  · BY ADMIN`), keyed by venue + newest grant id so a newer grant re-shows.
- `buildVenueShareSummary` adds additive `incomingGrants` (last 10 incoming
  cross-venue GRANT events via pure `incomingGrantEvents`); new pure helpers
  `groupIncomingShares`, `describeShareGrant` in `lib/venue-sharing.ts`.
- `recordVenueShareEvent` best-effort calls `notifyVenueShareGrant` for
  cross-venue real-scope GRANT events: recipient-only `INFO`, unpinned,
  `requiresAck: false` Notice to the target venue's ADMINs + unrestricted
  MANAGERs (restricted via live roles excluded), acting staff excluded, empty
  recipients skipped, notice failure never blocks the share write. Revokes,
  mutes, unmutes and MASTER/SCOPE events do not notify. Docs/help updated.
  Tests: venue-sharing(.server), VenueSharingClient. No schema change.

### Sales-vs-budget pace from service opening hours (#495 — PR #531)

- Pace now follows the union of the day's active `Service` opening windows
  (`ServiceSlot` weekly + `ServiceException` closures/overrides via
  `serviceWindowsForDate`): 0% before first open, frozen between services, 100%
  after last close.
- Sales summary `?pace=1` adds additive `pace.openHours` (`mode: SERVICES |
  CLOSED | FALLBACK`, `configured`, `closed`, `windows`, `totalMinutes`,
  `elapsedOpenMinutes`, `firstOpen`, `lastClose`, `caption`); the 06:00 24h
  LINEAR fallback is retained when no service windows exist (with note/link);
  `CLOSED` (services configured, zero windows today) shows `CLOSED — NO SERVICE
  HOURS TODAY — NO PACE` with no pace badge while today's/MTD budget
  achievement still renders; `Venue.swiftPosTradingDayStart` remains the
  pull/day-key boundary (day boundary shown when it differs).
- `SalesPaceWidget` shows `LINEAR PACE — ASSUMES EVEN SALES ACROSS SERVICE
  HOURS`, the service caption, shaded opening windows and first-open/last-close
  axis labels; legacy payloads render unchanged; service edits apply next
  request while vendor caches hold. Tests: sales-pace, service-windows(.server),
  sales summary route, swiftpos-trading-day, `SalesPaceWidget`. No schema
  change, no SwiftPOS writes.

### Hide future-hour bars on the hourly sales chart (#496 — PR #528)

- Pure `lib/sales-pace.ts` `buildHourlySalesSeries` flags buckets after
  `currentHour` as `isFuture` (none when `currentHour: null`); new
  `summariseFutureHours(series)` returns non-zero future buckets (`hours`,
  `gross`, `receipts`) ignoring zero/elapsed hours.
- `SalesPaceWidget` renders future-hour buckets zero-height (`data-future="true"`,
  24 slots kept), scales elapsed bars against elapsed hours only, and shows an
  amber note naming up to 4 hidden future hours + amounts (`+N MORE`) with `$N
  REMAINS IN TODAY'S GROSS`; zero future buckets add nothing; `currentHour:
  null` still draws all 24 bars. Root cause: vendor hourly buckets by sold time
  while the range filter is receipt time/date-only, so later buckets can hold
  earlier-sold lines; the vendor query stays date-only (#495 owns window
  framing).
- Docs updated (`SOP-SWIFTPOS.md`, `MENUS.md` §8, `NAVIGATION.md`). Tests:
  `sales-pace.test.ts` (24), `SalesPaceWidget.test.tsx` (30). No schema/API/
  vendor change.

### Plain-English explanations on widget metrics (#497 — PR #533)

- New shared copy dictionary `lib/widget-help.ts` (typed `{ id, term, body }`
  for `SALES_PACE.*`, `COVERS.*`, `LIVE_STAFF.*`; band wording derived from
  `SALES_PACE_ON_TRACK_BAND_PCT`; pace copy covers service hours + trading-day
  fallback).
- New shared `components/ui/InfoTip.tsx`: `InfoTip({ helpId })` (`?` button,
  `aria-label`, `aria-expanded`, `aria-controls`, `role="tooltip"`,
  hover/focus/click open, Escape/blur/outside close, viewport-aware alignment)
  + `MetricLabel`.
- Wired all four SwiftPOS widgets (`SalesPaceWidget`, `SwiftPosSalesWidget`,
  `CoversWidget`, `LiveStaffWidget`) with explanations beside metric labels;
  existing captions preserved; `dashboard` help updated. Tests:
  `widget-help.test.ts` (4), `InfoTip.test.tsx` (9), widget explanation tests
  (+7). No schema/API/route/seed change.

### ALL VENUES dashboard breakdown (#494 — PR #534)

- Four SwiftPOS dashboard feeds (`GET /api/admin/swiftpos/sales/summary` incl.
  `?pace=1`, `GET /api/admin/dashboard/covers`, `GET
  /api/admin/dashboard/live-staff`) add additive `state: 'ALL_VENUES'` for
  ADMIN ALL VENUES (no explicit `venueId`), reusing single-venue logic, caches
  and venue-scoped grants per accessible venue with bounded concurrency and
  isolated row failures (`NO_ACCESS`, `NOT_CONFIGURED`, `AUTH_FAILED`,
  `ERROR`), always HTTP 200 in ALL mode; single-venue contracts unchanged.
- Combined totals include only OK non-shared venues; shared-SwiftPOS receiver
  rows render `SHARED FROM <venue>` and are excluded from totals (pending
  #482/#483 ownership); aggregate status `TRUNCATED` > `PARTIAL` > `COMPLETE`
  (`PARTIAL TOTAL — n VENUE(S) UNAVAILABLE`), oldest `fetchedAt`, smallest
  positive `refreshMinutes`; `GET /api/admin/dashboard/widgets` unions
  `swiftPosLocationOptions` across accessible venues under ALL.
- All four widgets (`SwiftPosSalesWidget`, `SalesPaceWidget`, `CoversWidget`,
  `LiveStaffWidget`) render per-venue rows + total strips, denied/failed rows,
  shared badges, per-venue hourly omission note (no combined hourly chart;
  budget stays venue-wide) and compact LIVE STAFF rows with combined wage
  fields only when every contributing venue grants payroll;
  `DashboardClient` honours ALL refresh cadence. Docs/help (`dashboard`,
  README, NAVIGATION, MENUS, SOP) updated. Tests: dashboard-all-venues(.server),
  parsers, four route tests, four widget tests, DashboardClient. No schema
  change, no SwiftPOS writes.

### Worker dashboard compact squares layout + light/dark toggle (#500 — PR #529)

- `WorkerDashboardClient` tile rendering refactored to one ordered
  `DashboardTile[]` descriptor shared by the card grid and a new compact
  squares layout (3 cols / 4 on `sm+`, square tiles with icon, short label,
  corner badge, `aria-label` full title); SQUARES / CARDS toggle persisted in
  `localStorage['hospo-worker-dashboard-layout']`
  (`lib/worker-dashboard-layout.ts`, read after mount, cards default, falls
  back to cards without storage).
- Existing `ThemeToggle` rendered in the worker dashboard header (flips
  `data-theme`, persists `hospo-theme`; iframe pages inherit via the root
  layout script); worker modal scrims in `WorkerTipsClient` / `WorkerTasksClient`
  use the theme-safe `bg-scrim`.
- Access/payload gates, badges, colours, iframe actions, `worker-immersive`
  bar hiding, back guard and TASKS live refresh unchanged; admin UI unchanged;
  `worker-app` help notes the toggles. Tests:
  `worker-dashboard-layout.test.ts` (4), `WorkerDashboardClient.test.tsx`
  (+5). No schema/route change.

### Worker staff directory + per-person summary tiles (#499 — PR #532)

- Manager-only worker **STAFF DIRECTORY** tile → `/w/team` (square tiles of
  session venue operational staff: home + live shared-in, ADMIN_ONLY excluded,
  grouped by derived Position), tap a person → full-screen summary
  (`useWorkerImmersive`); the identical shared `StaffSummaryPanel` shows on
  admin Team → Staff via the SUMMARY action/drawer.
- Summary boxes: Training, Shifts (next 14 days + open-shift claims),
  Availability (today + next 7 days), Activity (last 30 days DONE tasks/guide
  completions/notice acks/approved clock hours), Staff breaches, Parking (via
  `resolveFtpContext`, fail-closed; ADMIN + unrestricted managers only),
  Licences (`team.licences.view`) and Permissions & access (read-only
  role/profile/effective areas + ADMIN `OPEN ACCESS CONTROLS`); denied boxes
  skip their query server-side and render `NO ACCESS` (never CSS-hidden).
- New manager-only worker key `worker.team.view` added to
  `MANAGER_ONLY_STAFF_KEYS` (floor STAFF never get it; `full` inherits; profiles
  only narrow). Read-only `no-store` routes: `GET /api/worker/staff-directory`,
  `GET /api/worker/staff-directory/[id]`, `GET /api/admin/staff/[id]/summary`.
- Deep links `?staffId=` prefill Training STATUS, ROSTER, AVAILABILITY, CLOCKS,
  STAFF BREACHES, LICENCES and REPORTS (worker + admin); new help article
  `staff-directory` + `worker-app` note, README/NAVIGATION. Tests: new
  summary/directory route tests, `StaffSummaryPanel.test.tsx` and others. No
  schema change. Known limitation: `/w/training-status` still calls admin APIs,
  so a PIN-only manager may see a failed load there.

## 2026-12-21 BATCH - FEEDBACK INBOX + GIFT-CARD SWIFTPOS MEMBER LINK (PR #543, #544)

### Read-only SwiftPOS gift-card member link, Phase 1 (#540 - PR #543)

- New read-only admin route `GET /api/admin/customer-memberships/gift-cards/pos-link`
  (`performance.giftcards.view`, venue scoped via `resolveScopedVenueId`,
  `no-store`, `?refresh=1` cache bypass). Reads SwiftDOSnet `GET /api/members`
  through a GET-only `fetchMembers` in `lib/swiftpos.server.ts` with a ~60 s
  fingerprint-keyed cache (`lib/swiftpos-members.server.ts`); pure matcher in
  `lib/swiftpos-members.ts` maps `GiftCard`/`CustomerMembership` to the POS
  member by number (8-digit `YYYY####` vs int `Member_Number`) and resolves
  `Membership_Type`/group labels, DRAFT/VOIDED/EXPIRED states, and the optional
  paired SwiftDOSnet #85 fields (`accountBalance`, `accountTotalSales`,
  `accountLastSale`; show NOT PROVIDED until deployed).
- PII (names/email/mobile/phones/address) is stripped from admin responses and
  logs (`stripSwiftPosMemberPii`); tokens are never logged. Read-only
  `GiftCardPosLinkPanel` on `/admin/gift-cards` shows LINKED / NOT IN SWIFT POS /
  NOT CONNECTED, category, last-known balance, mismatch counts and REFRESH. No
  schema change and no SwiftPOS writes; Phase 2 (scheduled drift sync) and
  Phase 3 (write-back) not built. Docs: `SOP-SWIFTPOS.md`, `NAVIGATION.md`.

### Customer feedback inbox, CSV/email import and reports (#536 - PR #544)

- Additive model `FeedbackItem` + enums `FeedbackSource` (`MANUAL`, `CSV`,
  `EMAIL`, `DISHCULT`, `GOOGLE`, `TRIPADVISOR`, `RESDIARY`, `OTHER`) and
  `FeedbackStatus` (`NEW`, `TRIAGED`, `NEEDS_RESPONSE`, `RESPONDED`, `RESOLVED`,
  `ARCHIVED`); venue-unique `idempotencyKey`, append-only `history` JSON, soft
  delete, risk flag/reason (customer allegation, never confirmed), nullable
  Customer/Booking/Event/WooOrder links + `linkMethod`, optional
  `authorEmail`/`authorPhone`, `rating Float?` (decimal-tolerant) + `ratingScale`.
  Deploy additive only: `prisma db push` creates the table/enums; no backfill.
- New permission area `feedback` with `feedback.inbox.view|triage|import|respond`;
  Feedback nav entry under Performance (`AdminNav` / `NAV_ITEM_AREAS` maps
  `/admin/feedback` -> `feedback`). Restricted managers need the grant at their
  active venue; server locks managers to the active venue and ADMINs can pick an
  accessible venue or ALL.
- New admin page `/admin/feedback` (INBOX + REPORTS tabs; `/admin/reports`
  untouched) and routes under `/api/admin/feedback` (`GET`/`POST`, `/[id]`
  `GET`/`PATCH`/`DELETE`, `/[id]/link` `POST`, `/import` `GET`/`POST`, `/reports`
  `GET`). Staff `FollowUp` and `SyncEntity` untouched; no scheduled connectors.
- Pure libs `lib/feedback.ts` (status machine, risk keyword rule, ratings/dates,
  idempotency key), `feedback-email.ts`, `feedback-links.ts`,
  `feedback-reports.ts`, `feedback-sources.ts`, `feedback-themes.ts` + server
  half `feedback.server.ts`. CSV presets: Google, TripAdvisor, ResDiary, generic.
  Reports are per-source with sample sizes and never blend raw scores; optional
  LLM wording prompt is copy-paste only (no backend model call). Risk wording is
  stored as a CUSTOMER ALLEGATION, never a confirmed incident.
- Docs `NAVIGATION.md` and `README.md` updated for the new Feedback area.
- Follow-ups #537 (review requests), #538 (celebration cards/A5 printing), #539
  (scheduled connectors) remain out of scope.

## 2026-12-21 BATCH 2 - SALES REPORTS, CLOCK TRANSFERS, MAPPING LOOKUPS, POINTS PANEL AND GIFT CARD ADMIN (PR #548-#560)

### Date-range sales reports + analytics under-count audit (#541 - PR #548)

- Adds read-only `GET /api/admin/swiftpos/sales/report` + Performance -> `/admin/sales` (`SalesReportClient`, `SalesReportChart`, `SalesReportExplainer`); new pure lib `lib/swiftpos-sales-report.ts`.
- `SwiftPosGroupedSalesReport` now carries optional nullable `adjustments` (SwiftDOSnet #84 additive header residual: `gross`/`net`/`gst`) and `mergeGroupedSalesCalls` propagates `adjustments`/`totalsSource`; vendor `totals` win and reconciliation identity `totals.gross + adjustments.gross = SUM(Sale_Total)` is documented in `SOP-SWIFTPOS.md` §6.
- Uses `ops.inventory.view`; no schema/permission change. Server date presets + custom range (later DateNav in #554), groupBy whitelist, location filter, COMPLETE/PARTIAL/TRUNCATED + warnings, HOW THESE NUMBERS WORK explainer, RECONCILE view; dashboard sales widgets link to `/admin/sales`. Audit findings documented in `SOP-SWIFTPOS.md` §6.

### Clock transfers + advisory off-roster warnings (#542 - PR #549)

- **Permission:** new `team.clocks.transfer` leaf under `team.clocks` (`TRANSFER BETWEEN VENUES`). OWNER inherits automatically; other presets unchanged, so restricted managers need an explicit per-venue grant. The `TRANSFER` action is hidden without it (additive `canTransfer` prop through `team/page.tsx` -> `TeamClient` -> `ClocksClient`).
- **Transfer API:** `POST /api/admin/timeclock/[id]/transfer` (`{ toVenueId, reason? }`) and `GET /api/admin/timeclock/transfer-targets` (`?venueId=&clockId=`). `POST` requires `team.clocks.transfer`, manager source-venue lock, accessible destination + `team.clocks.transfer` grant at both venues. `GET` is guarded by `team.clocks.view`, venue-scoped, filters destinations by the destination transfer grant, and returns `{ current, targets }` with old -> new role/rate preview (matching payroll `rateForPosition`, hidden-pay stripped via `canViewHiddenPay` / `stripStaffPayFields`).
- **Transfer rules:** completed clocks only (not active/open); blocks soft-deleted / `ADMIN_ONLY` staff, same/non-live destination, unlinked destination, staff without live destination access, SwiftPOS cross-family moves, duplicate `swiftPosClockId` at destination (including soft-deleted rows, 409 `CLOCK ALREADY EXISTS AT <VENUE>`), and CLOSED/PAID `PayPeriod` covering the session date at source or destination. Inactive-but-not-deleted staff allowed. Destination is linked by the same live shared SwiftPOS family OR a live staff-sharing pair for that staff (home venue + live `StaffVenue` link, or `ADMIN_ONLY` link semantics); other sharing scopes alone do not qualify.
- **Destination position:** re-resolved from the destination venue roster/rates using existing `resolveClockPosition` conventions; falls back to no position (base rate), shows old -> new role/rates in the modal, and records any position change in the audit. `swiftPosLocationId`/`Name` remains the unchanged source snapshot; staff, times, breaks, notes, source and vendor id are never modified.
- **Approval:** APPROVED/REJECTED sessions are allowed when no closed-period block; reset to `PENDING`, clear `approvedById`/`approvedAt`/`rejectedReason`, audit the old status, and warn in the modal so the destination manager re-approves.
- **Audit (zero schema change):** writes existing `TimeClockEdit` rows in the same transaction - `venueId` old -> new, optional `venueTransferReason` (reason optional), `approvalStatus` when reset, `positionId` when changed. No dedicated reversal endpoint; transfer back is a second audited transfer. `VIEW EDITS` resolves venue/position names and labels `VENUE` / `POSITION` / `APPROVAL STATUS` / `TRANSFER REASON`.
- **Roster warning:** pure `lib/clock-roster.ts` + batched `lib/clock-roster.server.ts`; `GET /api/admin/timeclock` attaches additive `rosterWarning` per row (skipped for `active=1` / `deleted=1`; best-effort, never breaks the response). Compares PUBLISHED shifts only (DRAFT ignored) at the clock venue + linked venues on the session's venue-local day, +-30-minute grace, overnight/timezone-aware; suppresses `ADMIN_ONLY` and soft-deleted staff; warns `NOT_ROSTERED` even when the venue has no published shifts that day; returns `{ status, scheduled[] }` (cap 3). Advisory only - never blocks clock-in, approval or edits; no worker clock-in warning yet.
- **UI:** existing Team -> Clocks screen only (no second clocks page): warning badges (`NOT ROSTERED`, `SCHEDULED AT <VENUE>`, `OUTSIDE ROSTERED HOURS`), `ROSTERED: <venue> <HH:mm>-<HH:mm> [role]` / `ROSTERED: NONE` line, `EXCEPTIONS` filter, and the transfer modal (linked destination, reason, role/rate preview, approval-reset warning, server error handling). Helpers live in `lib/clock-transfer*.ts` and `lib/clock-roster*.ts`; docs updated in `README.md`, `NAVIGATION.md`, and the `team-roster-availability` help article.

### SwiftPOS member type/status mapping options (#550 - PR #556)

- New read-only HHH route `GET /api/admin/swiftpos/members/lookups?venueId=&refresh=1` (`customers.customers.view`, venue-scoped, shared SwiftPOS source, identity check before cache, `SWIFTPOS_MEMBER_LOOKUPS_CACHE_TTL_MS` ~5 min in `swiftpos-route-cache.server.ts`, `?refresh=1` bypass) returning `{ state: OK | NOT_CONNECTED | AUTH_FAILED | NOT_AVAILABLE | UNAVAILABLE | ERROR, venueId, venueName, types, statuses, cached, error?, authFailed?, vendorCode?, build? }`.
- Backed by vendor `GET /api/members/types` via `fetchMemberTypes` in `lib/swiftpos.server.ts`; pure client-safe parser/option/search/notice helpers in new `lib/swiftpos-member-lookups.ts` (kept out of `lib/swiftpos-members.ts` to avoid #547 overlap): tolerant parser, `${code} - ${description}` labels (`TYPE <code>` / `STATUS <code>` fallbacks, group description when present), `<code> - SAVED (NOT IN SWIFTPOS LIST)` saved-code fallback, search filter keeping the selected option, fallback notice helper.
- Settings -> SWIFT POS -> MEMBERS (`SwiftPosMembersPanel`): ACTIVE/REMOVED TYPE become searchable selects with labels (`FILTER MEMBER TYPES`) when the lookup is OK with types; ACTIVE/REMOVED STATUS stay numeric inputs with a clear note until SwiftPOS returns status rows (then selects automatically); non-OK/load failure/zero-types fall back to number inputs with one clear state notice. Groups/save/export keep working in every state; save/PUT body and stored mapping model unchanged, no auto-fixing of saved mappings.
- Paired SwiftDOSnet #90 (`GET /api/members/types`). No schema/permission change; docs `SOP-SWIFTPOS.md`.

### SwiftPOS gift-card panel points + account balance (#551 - PR #555)

- `SwiftPosMember` (`lib/swiftpos-members.ts`) gains required-nullable `pointsBalance` (raw `Member_Points`, paired SwiftDOSnet #91; parsed case/separator-insensitively via `optionalDecimal`, absent/null/malformed -> null, 0/fractional/negative preserved).
- `GiftCardPosLinkSummary` gains `pointsProvided` (parallel to `balanceProvided`, `connected && members.some(m => m.pointsBalance !== null)`; 0 counts as provided).
- `GiftCardPosLinkPanel` linked rows show both `POINTS BALANCE: $x.xx` and `ACCOUNT BALANCE: $x.xx` (currency format; each `NOT PROVIDED` when null); when `stateOk && !summary.pointsProvided` it shows `POINTS BALANCE: NOT PROVIDED - SWIFTDOSNET MEMBER FIELDS (#91) PENDING`; existing #85 note unchanged. Additive response only (`summary.pointsProvided`, `member.pointsBalance`); no schema/permission/route change. Docs: `SOP-SWIFTPOS.md`, `NAVIGATION.md`.

### Master-group attribution for sales widgets + report (#552 - PR #559)

- #552 wires master-group attribution for sales: the consumer-scoped `Venue.swiftPosMasterGroupLocationMap` is serialised to SwiftDOSnet's `attribute=<masterGroupId>:<locationId>,...` scalar on dashboard summary (`location`, pace `hour`, MTD `day`) and `/admin/sales` report reads (all breakdowns). Numeric master-group ids only; name-only keys are ignored with a reason. Responses add `masterGroupAttribution: { configured, applied, reason, ignoredMasterGroupKeys? }` and require the vendor `attribution: "mastergroup"` echo - old builds fail soft to POS-location numbers with a visible not-applied note. Attributed mode omits header `adjustments`. Unfiltered non-location reads auto-scope to configured venue locations by per-location fan-out/merge (location-grouped reads keep the unfiltered read + configured subset restriction), using additive `locationScope`. Cache keys include the attribution map. Covers, clocks, dockets, sales pull/runs and meeting metrics stay POS-location; budgets stay venue-wide.
- Paired SwiftDOSnet #92 (`attribute` + `attribution` echo). No schema/permission change; editor/Help/SOP copy updated (attribution applies to dashboard widgets + `/admin/sales`).

### Gift Cards admin - bulk delete, future years, search, SwiftPOS CSV (#553 - PR #560)

- `/admin/gift-cards` GET list now orders in the query (`number desc`) and caps at `take: 500` (covers the 312-card venue) so every loaded card is selectable. Create forms continue the year series after the highest number across ALL rows incl. soft-deleted - deleted numbers stay retired and are never reused.
- Search on `/admin/gift-cards` is debounced 250 ms with a stale-response sequence guard; templates/next-number loads are split out of the search effect (mount/venue + mutation refresh); the page/form stays mounted during filter/search refreshes with a list-only loading state.
- Card checkboxes support shift-click range selection for both BULK PRINT and BULK DELETE (inclusive range from the anchor in displayed order; stale anchor/unselected/filter change/reload falls back to single toggle and resets the anchor). Selection clears on search/status/year change; `SELECT ALL DRAFT` selects loaded drafts only.
- Single + bulk create modal has a YEAR select for current venue year + next 3 (default current year); both create POSTs accept optional integer `{ year }` (omitted = current year, backward compatible; count validated integer 1..1000); `premadeCards` validates range and uses `nextSequenceForYear`; year filter options derive from `defaultYear` and switch to the created year after create. Future-year DRAFTs still wait behind older-year DRAFTs when issuing (existing rule).
- New `POST /api/admin/gift-cards/bulk-delete` (`performance.giftcards.redeem`, `requireScopedVenueId`, `{ cardIds }`, max 500) and shared `deleteGiftCards` helper in `lib/gift-cards.ts` (used by single `DELETE /api/admin/gift-cards/[id]` too): only DRAFT + VOIDED cards are soft-deleted (`deletedAt`), ISSUED/SENT/REDEEMED/EXPIRED skipped never auto-voided, linked `CustomerMembership` rows kept with `isActive: false`, conditional update re-checks venue/`deletedAt`/status so concurrently issued cards are skipped, returns `{ deleted, skipped: [{ id, number, status }] }`. `GiftCardModal` shows DELETE for DRAFT + VOIDED. Numbers stay retired; live list cap 500.
- New `GET` (filters) and `POST` (`{ cardIds }`, selected cards; client downloads blob) `/api/admin/gift-cards/export` guarded by `performance.giftcards.view`, venue-scoped, `no-store`: exact layout `Gift Card Number,First Name,Last Name,Member Type,Member Status` (row e.g. `20260001,Gift Card,20260001,4,1`), no balances, GIFT CARDS group (`slug: 'gift-cards'`, kind `GIFT_CARD`, live) mapping - DRAFT and active ISSUED/SENT unexpired cards use active codes (4/1), non-DRAFT inactive cards (VOIDED/REDEEMED/EXPIRED/expired-by-date) use removed codes (4/0); clear 422 if group/mapping missing; ids validated UUID-shaped, deduped, capped 500. Header `SWIFT POS CSV` control exports checked cards (POST/blob) else current search/status/year filters (GET link). DRAFT membership/POS-link sync behaviour unchanged.

### Sales report shared DateNav picker (#554 - PR #557)

- `/admin/sales` (`SalesReportClient`) replaces the plain From/To inputs with the shared `DateNav` range picker header-right (same as Roster/Clocks/Availability/Orders/Bookings), keeping the six presets (`TODAY`/`YESTERDAY`/`LAST 7`/`LAST 30`/`THIS MONTH`/`LAST MONTH`), empty-date fallback, validation, groupBy/location controls and report API params unchanged. `DateNav.tsx`/`lib/date-nav.ts` untouched; UI-only, no API/schema/permission change.

## 2026-12-22 BATCH 3 - FEEDBACK FOLLOW-UPS, CLOCKS, SALES REPORT, SCHEDULED FEEDBACK CONNECTORS AND A5 PRINTING (PR #569-#574)

### Feedback inbox review follow-ups (#562 - PR #570)

- Feedback inbox: **SHOW DELETED** + **RESTORE** UI; restoring clears `deletedAt` and appends a `RESTORED` history entry. CSV import still skips existing keys including soft-deleted rows (restore is explicit via the UI, not automatic revive on re-import).
- `hasLoggedResponse` requires a `RESPONSE` history entry - a bare `RESPONDED` status transition does not count (helper, response-rate reporting, tests, docs).
- Feedback reports use at most the newest 20,000 items with a truncation flag/notice when older rows are excluded; LLM prompt is newest-first, capped at 60 items, with its sample size/date range stated.
- Email capture: a missing/unrecognised Date header leaves the received date blank and requires the user to pick/confirm a date before saving (never defaulted to today); the email subject is shown as metadata and scanned for risk wording.

### Clock transfer + roster follow-ups (#564 - PR #569)

- `GET /api/admin/timeclock` roster warning now also matches previous venue-local day shifts that cross midnight (timezone-aware; default timezone fallback threaded through `classifyClockRoster`).
- Transfer-targets requires source `team.clocks.transfer` grant and restricts SwiftPOS sources to the same live shared SwiftPOS family.
- `POST /api/admin/timeclock/[id]/transfer` uses a conditional `updateMany` inside an interactive transaction (`409 TRANSFER_CONFLICT` when count !== 1) with audit rows only on success; transfer reason capped at 500 chars (`CLOCK_TRANSFER_REASON_MAX_LENGTH`, modal maxLength).
- `GET /api/admin/timeclock/edits` includes edits for clocks whose venue-local session date falls in the viewed day range in addition to the editedAt range (modal caption `EDITS MADE ON THIS DATE, PLUS CLOCKS DATED THIS DATE.`). No schema/permission changes.

### Sales report review follow-ups (#565 - PR #571)

- `lib/swiftpos-sales-report.ts` exports `sortSalesReportRows` (shared temporal comparator with the chart) so `day`/`week`/`month`/`hour`/`dow` table rows sort chronologically/numerically even when multi-location merge order is first-seen; non-temporal rows keep their order.
- `reconciledHeaderGross(gross, adjustments, totalsSource)` returns `null` for `totalsSource === 'ROWS'`, so the report and RECONCILE views suppress `GROSS + ADJUSTMENTS` for row-summed/restricted totals (with an explanatory warning) and label partial per-location reconciliations as covering successful location calls only.
- UI edges: `SalesReportClient` clears loading when `venueId` becomes empty mid-load, no longer duplicates PULLING/LOADING messages, hides the chart heading when rows are empty, and uses `role="status"` / `scope="col"` for loading notices and table headers.
- `AdminNav` maps `/admin/sales` to the `ops` area (restricted managers with `ops.inventory.view` see Sales). Docs: `SOP-SWIFTPOS.md` (strict vs ignored unknown params, `AUTH_FAILED` identity branch, row-summed/partial reconciliation, temporal row sort) and `NAVIGATION.md` box alignment. No schema/permission changes.

### Scheduled feedback source connectors (#539 - PR #572)

- Additive `FeedbackConnector` model (`venueId`, `source FeedbackSource` restricted in code to `DISHCULT|GOOGLE|TRIPADVISOR`, `config { url }`, `isEnabled @default(false)`, `lastAttemptAt`, `lastSyncAt`, `lastStatus SyncStatus?`, `lastError`, `lastResult { fetched, created, skipped, warnings }`, `consecutiveFailures`, `nextAttemptAt`, soft delete, `@@unique([venueId, source])`), `Venue.feedbackConnectors`, and `SyncEntity.FEEDBACK`.
- Pure helpers in `lib/feedback-connectors.ts` (HTTPS per-source host allowlist/SSRF guards, due/backoff 1h/6h/24h/3d, Retry-After parsing, next venue-local day) and `lib/feedback-adapter.ts` + `feedback-dishcult.ts`/`feedback-google.ts`/`feedback-tripadvisor.ts` (plain HTTP/HTML/JSON parsers; challenge -> `BLOCKED`, layout -> `LAYOUT`, never silent 0 reviews; missing/unrecognised date or empty text skipped with warnings; no new deps).
- Server engine `lib/feedback-sync.server.ts`: sequential one GET per connector per run, descriptive UA, ~12s timeout, ~2 MB cap, `redirect: 'manual'` + allowlisted redirect re-validation, conditional claim on `lastAttemptAt`, insert-only into `FeedbackItem` (existing keys incl. soft-deleted skipped, never overwrite/revive, no auto-link, 100-created-rows/run cap, risk stays CUSTOMER ALLEGATION), `SyncLog` `PULL/FEEDBACK` `SUCCESS|ERROR|SKIPPED` counts-only rows, never touches existing feedback on upstream errors.
- Cron: internal daily 09:00 `DEFAULT_TIMEZONE` (`lastFeedbackSyncDate`, `dueJobs.feedbackSync`) + `GET/POST /api/cron/feedback` (`CRON_SECRET`, `?force=1`).
- Admin: `GET/PUT /api/admin/feedback/connectors`, `POST /api/admin/feedback/connectors/[id]/sync` (both guarded by existing `feedback.inbox.import`, venue-scoped via resolve/requireScopedVenueId), SOURCES tab in `/admin/feedback` (`tab=sources`, `FeedbackConnectorsPanel`, hidden without import grant), ResDiary CSV-only.
- Public source URLs only - no credentials/OAuth tokens; unofficial auto-import may break/be blocked, CSV import remains the fallback. Deploy additive `db push` only, no backfill.

### A5 voucher print profiles + advert page builder (#538 PR 1 - PR #573)

- Additive schema: `Venue.brandName/brandPhone/brandEmail/brandWebsite/brandLogoFile` (nullable, fallback to `name`/`address`) and venue-scoped `PrintProfile` (`paper` A4/A5, `orientation`, `marginMm`, `stubRatio`, `stubSide` LEFT/RIGHT, `remainderKind` ADVERT/VOUCHER/MESSAGE/BLANK, `blocks Json`, `isDefault`, `deletedAt`) + additive enums. `prisma db push` only, no backfill; existing A4/template PDFs untouched.
- Pure libs: `lib/print-blocks.ts` (ordered TEXT/FIELD/OFFER/URL/IMAGE/QR blocks, allowlisted `{{brand.name}}`, `{{card.number}}`, `{{card.amount}}`, `{{card.customer}}`, `{{card.issueDate}}`, `{{card.message}}` + reserved celebration tokens, strict caps, raster-only image refs, http/https URL text), `lib/print-profiles.ts` (defaults/validation/geometry), `lib/print-a5.ts` (jsPDF voucher+stub sheet, dotted `setLineDashPattern` cut line, clipped remainder, `pdfSafe`), `lib/print-media.server.ts` (sharp-normalised PNG/JPEG/WEBP upload/load).
- Routes: `GET/POST /api/admin/print-profiles`, `GET/PUT/DELETE /api/admin/print-profiles/[id]`, `POST /api/admin/print-profiles/preview`, `POST /api/admin/print-media`, `GET /api/admin/gift-cards/[id]/print-pdf?profileId=&inline=1`. Read/preview/print = `performance.giftcards.view`; writes = `performance.giftcards.issue`; all use `requireScopedVenueId`. `print-pdf` renders on the fly from current saved card values and NEVER writes `pdfPath`/history/amount/status; `POST /pdf` (UPDATE PDF) remains the only writer.
- UI: `PrintProfilesPanel` + `PrintBlockBuilder` + debounced `PdfCanvasViewer` live preview on `/admin/gift-cards`; `GiftCardModal` PRINT LAYOUT selector (stored PDF vs profile) opens `PdfDocumentView`; Settings -> GENERAL -> PRINT BRANDING (fields + logo via `/api/admin/print-media`). Bulk print still stored PDFs; PDF only (no #108 printer code). Celebration cards are PR 2.
- Convention: `gift-cards/[id]/print-pdf` added to `KNOWN_INLINE_ROUTES`.

### Celebration cards (#538 PR 2 - PR #574)

- Stateless on-demand PDF via `POST /api/admin/celebrations/card-pdf?venueId=&inline=1` (no new table/history, no #108 printer code). Pure model `lib/celebration-card.ts` (occasions BIRTHDAY/ANNIVERSARY/WEDDING/OTHER+custom, validation, date formatting, defaults, ASCII-safe filename); server renderer `lib/celebration-card-pdf.ts` reuses PR 1 `lib/print-a5.ts` profile geometry/branding/voucher stub/dotted cut line (helper exports only) and `lib/print-profiles.ts`.
- Optional existing same-venue `ISSUED`/`SENT` `GiftCard` sits on the detachable stub; celebration card fills the remainder (card-only stub carries branding/occasion/recipient/date). Rendering reads current saved card values and never writes `pdfPath`, history, amounts, status or redeemed amount; never auto-issues.
- Permissions: `performance.giftcards.view` + `customers.customers.view` (CUSTOMER subject) or `events.events.view` (EVENT subject), with `requireScopedVenueId`. Existing voucher must be same-venue ISSUED/SENT (404/409 otherwise). Profile: explicit `BUILTIN_PRINT_PROFILE_ID = 'builtin'` renders `DEFAULT_PRINT_PROFILE` even when a saved default exists; explicit saved profileId must be venue-scoped (404); omitted/empty resolves the venue default, falling back to built-in when none exists.
- UI: `CelebrationCardModal` from `CustomerDrawer` (CELEBRATION CARD action; `canCelebrate` from `GET /api/admin/customers/[id]` = customers.view + performance.giftcards.view) and `EventBuilder` action row (server-computed `canCelebrate` passed from the events page via `EventsClient`/`EventsPlanner`; event owner `venueId` used for the subject when present). Editable occasion/recipient/date/message, profile select, voucher picker or explicit **ISSUE NEW + ATTACH** (calls existing venue-scoped `POST /api/admin/gift-cards/issue-next?venueId=<subject venue>` only on click), debounced live preview, then `PdfDocumentView`/`PdfActionBar` for print/share/download.
- Convention: `app/api/admin/celebrations/card-pdf/route.ts` in `KNOWN_INLINE_ROUTES`; `components/admin/CelebrationCardModal.tsx` in `KNOWN_SURFACES`. No schema change.

## 2026-12-22 BATCH 4 - GIFT-CARD LINK PANEL, CLOCK TRANSFER FAMILY, RESDIARY IMPORT, PARKING PAY/EXTEND AND SALES RANGE BACKFILL (PR #582-#586)

### SwiftPOS gift-card manual link + truthful report (#579 - PR #583)

Additive nullable `GiftCard.swiftPosMemberNumber Int?` (local manual override only; `prisma db push`, no backfill). `lib/gift-card-members.ts` `giftCardExportIsActiveForCard` is the single export-active predicate shared by the #553 CSV export (`toSwiftPosGiftCardCsv` in `lib/member-import.ts`) and the POS link report (`buildGiftCardPosLinkReport` in `lib/swiftpos-members.ts`): DRAFT cards expect the active codes (`4/1`), so DRAFT is no longer unconditionally flagged; a real type/status code difference (e.g. `4/0` on a DRAFT) still flags. Matching precedence in `buildGiftCardPosLinkReport`: manual link > card number > mirrored membership number; a dangling manual link stays NOT IN SWIFT POS (no silent fallback); UNLINK returns to card-number matching. Report rows add `swiftPosMemberNumber`, `linkedManually`, `expectedType`, `expectedStatus`, `expectedBasis`; summary adds `posGiftCardMembers`, `posGiftCardMembersMatched`, `posGiftCardMembersNotInHhh`, `otherPosMembers` (existing keys retained); the report also returns `posGiftCardsNotInHhh` (mapped gift-card-type POS members with no HHH card; creating them is #568 Phase 4). Routes:
- `POST` / `DELETE /api/admin/gift-cards/[id]/pos-link` — body `{ memberNumber }` for POST; guard `performance.giftcards.redeem`; venue-scoped live card; validates the member against the cached read-only `GET /api/members` list, mapped GIFT CARDS types only; 409 when another live card (manual or automatic match) already claims the member; 422 invalid/unknown/non-gift-card type; appends `POS_LINK` / `POS_UNLINK` history (`lib/gift-card-history.ts`).
- `GET /api/admin/customer-memberships/gift-cards/pos-link/members?q=` — guard `performance.giftcards.view`; cached, PII-stripped, capped picker over the same read-only member list.
- `GET /api/admin/customer-memberships/gift-cards/pos-link` — additive fields above (existing keys retained).

Still **read-only to SwiftPOS** — no vendor writes; manual link never renames `GiftCard.number` and does not change the #553 CSV export (`GiftCardPosLinkPanel` notes this). Future #568 Phase 3 sync should resolve the POS member as `GiftCard.swiftPosMemberNumber ?? GiftCard.number`. `SOP-SWIFTPOS.md` and `NAVIGATION.md` updated; `AGENTS.md` untouched in the PR.

- **Deploy note:** additive nullable `GiftCard.swiftPosMemberNumber Int?`; `prisma db push` only, no backfill.

### Shared SwiftPOS family includes linked receivers with outbound scope off (#577 - PR #582)

- `liveSharedSwiftPosFamilyVenueIds` (`lib/clock-transfer.server.ts`) and `lib/swiftpos-venue-locations.server.ts` (location-ownership mode + save-conflict family) now match `resolveSwiftPosVenue`: the root must be live/active, master sharing on, `SWIFTPOS` scope on and not chained; a linked receiver only needs to be live/active, `sharingEnabled === true` and `sharedSwiftPosVenueId = root`. A receiver's own `sharingScopes.swiftpos` is outbound-only and not an acceptance gate. Inactive/deleted/gate-off receivers still excluded. Clock transfer targets and `SHARED` location ownership now include scope-off receivers. Docs: `README.md`, `SOP-SWIFTPOS.md`, help articles. No schema/permission/API change.

### ResDiary feedback report CSV import (#576 - PR #584)

- RESDIARY CSV preset now maps `Review Date/Time` -> `receivedAt`, `Visit Date/Time` -> `serviceDate`, and the composite `Ratings` cell. When a ratings cell carries a recognised canonical dimension label (`Likely To Recommend`, `Food And Drink`, `Atmosphere`, `Service`, `Value For Money`), `parseFeedbackRatingsCell` parses each `Label: value` dimension (trailing ` Rating` stripped), sets the overall `rating` to the average of the five dimensions to 1 dp, and stores the other four as `FeedbackItem.subscores`. Plain or colon-containing plain cells fall back to `parseFeedbackRating` unchanged.
- `FeedbackImportValues.subscores` flows through the preview payload and `POST /api/admin/feedback/import` (`parseFeedbackSubscores`); `FeedbackImportModal` preview shows parsed subscores; subscores are excluded from the idempotency key. No schema/permission change. Docs `README.md` and `NAVIGATION.md` updated.

### Parking pay/extend surfaces on kiosk and worker view (#545 - PR #585)

**Parking pay/extend surfaces on kiosk and worker view (#545).** `POST /api/worker/parking` now mirrors the local-duplicate 409 contract when Scan2Pay `registerParking` reports `ALREADY_ACTIVE` for a plate with no local row (e.g. a plate started only at the 90-minute kiosk, which stores no plate): response is 409 with `alreadyActive: true`, `existingKind`, `existingExpiry`, `extendUrl`, `registration` and `result`; the blocking `ParkingRegistration` row is still written with status `ALREADY_ACTIVE`, and its computed `expiresAt` is not shown as the expiry. Worker `/w/parking`: the guest form shows **PAY FOR TIME USED** / **EXTEND MY SESSION** links up front as soon as a valid plate is entered, and every `TODAY'S REGISTRATIONS` row carries a static **PAY / EXTEND ON SCAN2PAY** link to `buildSelectTimeUrl(...)` (no per-row vendor probe) plus the EXTEND PREVIOUS / NEW SESSION warning — `ALREADY_ACTIVE` rows read `EXISTING SESSION TODAY`. Kiosk `/park`: already-registered plates show two side-by-side QR panels (**PAY FOR TIME USED** / **EXTEND MY SESSION**) when EXPIRED or vendor state unknown, or one **EXTEND MY SESSION** QR panel while LIVE; all panels share the single Scan2Pay SelectTime QR (the vendor exposes no per-intent URL) with distinct instruction copy and the NEW SESSION warning; fresh registrations keep the single QR. Docs: `README.md`, `NAVIGATION.md`, `free-the-carpark` help article. No schema, migration or permission changes.

### SwiftPOS report range clip + manual run backfill (#578 - PR #586)

- `GET /api/admin/swiftpos/sales/report`: `groupBy=day` rows are clipped server-side to `from..to` after per-location merge/restriction; vendor `totals`/`adjustments` stay untouched and the response adds `outsideRange { count, gross }` + `N DAY ROWS OUTSIDE MM-DD..MM-DD HIDDEN — DAY BUCKETS USE SOLD TIME, TOTALS USE RECEIPT TIME`. Other groups and non-date keys are untouched. `/admin/sales` shows hidden count/gross above the table, auto-runs on date preset / `DateNav` picker changes, and shows a stale-selection hint when groupBy/locations change without running.
- `POST /api/admin/swiftpos/sales/runs` accepts optional `{ from, to }` trading-day keys (both/neither, ordered, max 31 days) for manual range backfill: oldest→newest, reuses `runVenueSalesPull` (`MANUAL`) for missing/FAILED/PARTIAL only, skips COMPLETE and soft-deleted rows, returns `days[]` + `summary` + range-filtered history (limit 100). No-range POST is the existing single-day RETRY unchanged.
- `GET /api/admin/swiftpos/sales/runs` accepts optional `from`/`to` (trading-day range) and `limit` (1–100; default latest 10). `lastRun` is the overall newest run; only `lastCompletedRun` includes a stored report.
- Backfill range end dates are bounded to the venue's last completed trading day (`to > lastCompletedTradingDayKey(now, timezone, tradingDayStart)` → 400 `TO MUST NOT BE AFTER <date>`, mirrored client-side from `runsState.lastCompletedTradingDay`), so the in-progress/future trading day can never be stored COMPLETE and block the next scheduled morning pull. The Settings summary shows the applied `{ from, to }` from the response, not the live inputs.
- Settings → SWIFT POS → SALES adds RUN HISTORY & RANGE BACKFILL (FROM/TO, BACKFILL RANGE, FILTER/CLEAR RUNS, per-day summary, run list) and labels the stored on-open report as last completed trading day only with a link to `/admin/sales`. No schema change; cron 7-day catch-up and no-auto-retry rules unchanged. Docs: `SOP-SWIFTPOS.md`, `NAVIGATION.md`.

## 2026-12-22 BATCH 5 - GIFT-CARD USED-NUMBER RECONCILE AND CLOCK ROLE/LOCATION EDIT (PR #588, #589)

### Gift cards - SwiftPOS used-number reconcile (#581 - PR #588)

- **SwiftPOS gift-card used-number reconcile (#581):** `GiftCard` has additive nullable provenance columns `swiftPosReconciledAt` / `swiftPosReconciledSource` (`POS_BALANCE` | `MANUAL`) / `swiftPosReconciledBy`. Reconciled cards are marked `ISSUED` (amount = POS points snapshot, 1 point = $1, or `$0`; `issuedAt` null; no PDF; `POS_RECONCILED` history event) and are read-only in HHH — redeem/reset/replace/status edits are blocked ("REDEEM IN SWIFT POS") until #568 Phase 3. Admin and worker lists show a `USED IN SWIFT POS` badge; the worker detail hides redeem/reset.
- **Reconcile routes:** `GET /api/admin/gift-cards/reconcile-pos` (preview, `performance.giftcards.view`, `?year=&allYears=1&refresh=1`) and `POST /api/admin/gift-cards/reconcile-pos` (apply `{ cardIds }`, `performance.giftcards.redeem`, cap 500, venue-scoped, `no-store`, idempotent conditional DRAFT→ISSUED). Preview reuses the cached read-only `GET /api/members` report; default scope is the current venue year (ALL YEARS widens it); only `pointsBalance > 0` is preselected (`0` is ambiguous, null/absent fails closed); manual selection/range apply works with POS disconnected. Nothing is written to SwiftPOS and nothing auto-issues.
- **Next-number convention changed (#581):** `nextDraft()` considers only current venue-year or older DRAFTs (future-year DRAFTs wait); when no eligible DRAFT remains, issuing premakes the next current-year number (e.g. `20260201`) rather than taking a 2027 DRAFT. `GET /api/admin/gift-cards/next-number` returns `draft` and `nextNumber`.
- **Deploy:** additive `prisma db push` for the three nullable `GiftCard` columns, no backfill. Docs updated: `README.md`, `NAVIGATION.md`, `SOP-SWIFTPOS.md`.

### Clock role + SwiftPOS location on transfer and edit (#580 - PR #589)

- **`lib/clock-rate.ts`** (new, pure, Prisma-free): `previewClockRole`, `roleOptionsForPositions`, `previewBaseRate` mirror payroll's `StaffPosition -> Position -> Staff base` precedence and mark `held` (whether the person holds a `StaffPosition` row — unheld roles pay base rate). Shared by `transfer-targets`, `options` and tests.
- **`lib/clock-transfer.ts`**: `isClockPositionAvailableAtVenue` (position exists, `deletedAt == null`, `isActive !== false`, `venueId` matches) and `buildClockPositionEdit` (returns `positionId`, `changed`, audit `{field:'positionId'}`; unchanged writes nothing and emits no audit).
- **`lib/swiftpos-venue-locations.ts`**: `swiftPosLocationOptionsForScope` lists selectable SwiftPOS locations per venue scope (SHARED = live-family locations claimed by exactly one venue; conflicts and unclaimed excluded; SINGLE = configured locations, else all cached lookup locations; numeric-id sorted).
- **API (additive, no schema change, no new permission keys):**
  - `GET /api/admin/timeclock/transfer-targets`: each target adds `positions: [{ id, name, rate, held }]` (active non-deleted destination-venue positions) and `baseRate`; preview adds `held`; hidden pay stripped via existing `stripStaffPayFields` / `canViewHiddenPay`.
  - `POST /api/admin/timeclock/[id]/transfer`: optional `positionId` (`string | null`). When present, validated against the destination venue (400 `POSITION_NOT_AVAILABLE_AT_VENUE`); `null` = no role/base rate; omitted keeps `resolveClockPosition`. Audited through existing `buildClockTransferWrites`; SwiftPOS location snapshot unchanged.
  - `PUT /api/admin/timeclock/[id]`: optional `positionId` (validated against the clock's venue, audited `positionId` row, approval unchanged) and optional `swiftPosLocationId` (SwiftPOS-source clocks only; validated via the venue's SwiftPOS location scope; in SHARED mode a location owned by another venue returns 409 `DUPLICATE_CLOCK` when that venue already holds the same `swiftPosClockId`; audited `swiftPosLocationId` / `swiftPosLocationName`; venue, source and `swiftPosClockId` unchanged, no SwiftPOS write). Closed/paid pay periods now block **every** effective clock edit (clockIn/clockOut/breaks/note/role/SwiftPOS location) with 409 `PAY_PERIOD_CLOSED`.
  - New `GET /api/admin/timeclock/options?venueId=&staffId=&positionId=`: guard `team.clocks.view`, venue-scoped via `requireScopedVenueId`; returns `positions` (active venue roles with person rate previews), `baseRate`, `current` role preview and `swiftPosLocations`; hidden-pay stripped. Deliberately not `/api/admin/positions` (that route requires `training.playbook.view` and ignores the manager venue lock).
  - `GET /api/admin/timeclock`: rows include `position { id, name }`.
- **UI (`ClocksClient`)**: TRANSFER modal Role select defaults to the destination roster role and resets on venue change, with old -> new ROLE/RATE preview (`—` for hidden pay) and a **PAYS BASE RATE** warning when the person does not hold the role; EDIT CLOCK modal adds a Role select (current role + resolved rate) and a SwiftPOS location select for SwiftPOS clocks; ROLE column shows the clock's own role with staff-position fallback. `+ ADD CLOCK` stays roster-resolved.
- **Permissions unchanged**: transfer role override under `team.clocks.transfer`; clock edit/role/location under `team.clocks.manual`. Docs updated: `README.md`, `NAVIGATION.md`, help `articles.ts`.

## 2026-12-22 BATCH 6 - GIFT-CARD GUIDES, SWIFTPOS MAPPING AND MISSING-CARD DISCOVERY (PR #591)

### Gift-card guides, SwiftPOS mapping and missing-card discovery (#568 - PR #591)

Additive schema `GuideAreaLink` (+ `GuideArea.GIFT_CARDS`) and consumer-scoped `Venue.swiftPosGiftCardConfig` (never copied to a shared SwiftPOS source). Guides on /admin/gift-cards: GET/POST /api/admin/gift-cards/guides, DELETE /api/admin/gift-cards/guides/[id] (training.playbook.view/.edit; manager venue-locked; guide DELETE cleans links; panel hidden on 403). Settings -> SWIFT POS -> GIFT CARDS edits purchase products/master groups, redemption finalisers and media -> funding-source mapping (ON_SITE/WOOCOMMERCE/COMPLIMENTARY/INTERNAL_ACCOUNT/OTHER + required label; UNMAPPED display-only/rejected; saved-not-live shown as SAVED (NOT IN SWIFTPOS LIST)); lookups via cached GET /api/admin/swiftpos/gift-cards/lookups (performance.giftcards.view; OK/PARTIAL states); ALL VENUES read-only. Missing cards: GET/POST /api/admin/gift-cards/missing-pos (performance.giftcards.view/.issue; cap 500; reuse posGiftCardsNotInHhh; collision flags incl. soft-deleted; confirm-only create ISSUED amount = positive POS points (1pt=$1) else $0, redeemedAmount 0, issuedAt null, no PDF, POS_RECONCILED history 'CREATED FROM SWIFT POS', provenance source POS_BALANCE/POS_MISSING, idempotent, no SwiftPOS writes). Phase 3 waits for SwiftDOSnet#98; deploy is additive `prisma db push` only. Note: Next build needs >4 GB Node heap on current tree (pass with NODE_OPTIONS=--max-old-space-size=8192).

## 2026-12-22 BATCH 7 - REVIEW REQUEST TEMPLATES, SENDING AND HISTORY (PR #593)

### Review requests - templates, sending & history (#537 - PR #593)

`/admin/feedback` gains a **REQUESTS** tab behind `feedback.requests.view` / `.manage` (OWNER inherits via all keys; other presets unchanged; voucher actions also need `performance.giftcards.view` / `.issue`). Additive schema: enums `ReviewRequestChannel`/`ReviewRequestStatus`; models `ReviewRequestTemplate`, `ReviewRequest` (snapshots, history, `idempotencyKey`, `recipientPhone`, `voucherClaimedAt`), `ReviewRequestOptOut`; `Venue.googleReviewUrl` + `Venue.reviewRequestCooldownDays` (default 30, clamped 1-365, blank resets 30); `GiftCard` back-relation only. Pure libs: `lib/review-requests.ts`, `lib/review-request-compliance.ts` (hard 422 on rating-gating / incentive-conditional copy; neutral default template is a code constant, not seeded), `lib/review-requests-report.ts`; server `lib/review-requests.server.ts`. Routes under `/api/admin/feedback/review-request-templates*`, `/review-requests*` (+ `/[id]/send`), `/review-request-opt-outs`; `GET /api/admin/feedback` also returns `permissions.canViewRequests`/`canManageRequests` (the page computes these server-side so a requests-only manager still sees REQUESTS, with a clear `feedback.inbox.view` notice on the inbox), `/api/admin/feedback/[id]` returns `canManageRequests`, `/api/admin/customers/[id]` returns `canRequestReview`; `PUT /api/admin/venues/[id]` validates the Google review URL + cooldown; customer merge re-points `ReviewRequest`/`ReviewRequestOptOut`. Compliance: `POST /review-requests` enforces eligibility - linked booking/event must be COMPLETED and a WooOrder COMPLETED/FINALISED, within the 30-day recency window, else 422 `NOT_ELIGIBLE`/`OUT_OF_WINDOW`/`VISIT_DATE_REQUIRED`; bare recipient-only requests rejected (no manual composer - start from Customer/Event/Feedback); visit date comes from the qualifying record or validated explicit input (never fabricated); rating/sentiment never read (1-star eligible). One request per recipient per venue per cooldown (default 30 days); opt-outs keyed by normalised email/phone per venue, DECLINED auto-upserts EVERY known email/phone key; EMAIL via per-request nodemailer SMTP (SENT only after success; failure logs EMAIL_FAILED and stays REQUESTED; resend keeps original `sentAt` and logs `EMAIL RESENT`), PRINT copy sheet, LINK plain Google URL + manual statuses (no tracked redirect); voucher defaults to NONE, EXISTING links a same-venue ISSUED/SENT card read-only, ISSUE_NEW requires `confirmIssue`, only when unlinked, takes an atomic claim then reuses `issuePremade`; reminders stored at 0 (no automation).

## 2026-12-22 BATCH 8 - SWIFTPOS GIFT-CARD ACTIVITY SYNC (#568 PHASE 3) (PR #596)

### SwiftPOS gift-card activity sync (#568 Phase 3, #595 - PR #596)

- Additive schema only (`prisma db push`, no backfill): enums `GiftCardPosEventKind` / `GiftCardPosEventStatus`; models `GiftCardPosEvent` (append-only ledger, `@@unique([venueId, externalKey])`, 64-bit ids as strings, sanitised detail), `GiftCardPosSyncState` (per-venue purchase/redemption cursors + 30-min stale run lock), `GiftCardPosSyncRun` (audit/counts/summary); nullable `GiftCard.swiftPosPointsBalance` / `swiftPosBalanceSyncedAt`.
- Pure `lib/gift-card-pos-activity.ts` + server `lib/gift-card-pos-sync.server.ts`; read-only GETs to SwiftDOSnet `GET /api/gift-card-activity` (contract section 5.11), `/api/members`, `/api/products` - never writes to SwiftPOS/WooCommerce. Preview writes nothing; apply inserts ledger first then optimistic conditional card update + history in one transaction.
- Replays: candidate externalKeys are resolved against `GiftCardPosEvent` BEFORE planning; already-recorded/overlap events are excluded from simulation and counted as duplicates separately (P2002 race duplicates also counted), so replay + new events plan correctly and a replay-only run is COMPLETE with duplicates accounted.
- Apply model: single purchase on missing/DRAFT creates/activates ISSUED with Phase 4 POS-balance seed; single purchase on existing card confirms/reconciles against POS `Member_Points` (1 pt = $1). Multi-event cards are simulated chronologically on local state (purchase adds, redemption deducts, DRAFT activates, missing card created) and the FINAL balance is reconciled once against the POS snapshot - events that fully explain the POS delta emit no false drift warning; residual differences are patched into the last APPLIED event with a reconcile warning. Redemptions use existing status rules (partial keeps ISSUED/SENT, zero -> REDEEMED); over-redemption/unknown cards may go negative to mirror SwiftPOS; negative lines/tenders auto-apply as REVERSAL; WOOCOMMERCE tenders link an unambiguous WooOrder best-effort (label fallback); new cards get best-effort `syncGiftCardMembership`. #581 reconciled cards receive POS activity while manual HHH redeem/reset/replace stay blocked. Card anchor = header `memberNumber`; raw tender card fields evidence-only booleans, never stored/logged. History: `POS_PURCHASE`, `POS_REDEMPTION`, `POS_CONFIRMED`, `POS_REVERSAL`.
- Streams/cursors: purchase stream sends `product` with exact InventoryCode casing resolved from `/api/products` (omitted safely if unresolved or if master groups are also mapped - receipt-level filters are AND); single numeric `masterGroup` fallback only when no product codes; redemption sends `media`. Cursor pages limit 500, 200-page cap persists cursor as PARTIAL, stuck cursor (`hasMore` with same/missing nextCursor or no rows) errors; cursor/lastCursor only advance after a successful page with nextCursor; 48 h overlap after success; initial backfill last 90 days (`syncStartDate` narrows); member balance failure never fails run; fail-soft per event/venue.
- Routes: `GET/POST /api/admin/gift-cards/pos-sync` (`performance.giftcards.view` for GET/PREVIEW, `.redeem` for APPLY, managers venue-locked, 409 busy/disabled/not-connected/incomplete, friendly 404 naming build); `GET/POST /api/cron/swiftpos-gift-cards` (`CRON_SECRET`, `?force=1`); internal cron self-gated daily after venue sales pull time. Status precedence: mapping readiness (DISABLED/CONFIG_INCOMPLETE) before NOT_CONNECTED. UI: `GiftCardPosSyncPanel` on `/admin/gift-cards` (LAST SYNC, APPLIED/SKIPPED/CONFLICT/UNMAPPED, unmapped finalisers, drift rows, warnings/errors, PREVIEW incl. duplicates, SYNC NOW).

## 2026-12-23 BATCH - NEXT BUILD HEAP AND GIFT-CARD MEMBERSHIP-GROUP SCOPE (#598, #599)

### Next build Node heap for the image workflow (#598 - PR #601)

- `apps/web/Dockerfile` builder stage sets `ENV NODE_OPTIONS=--max-old-space-size=8192` before `cd apps/web && npm run build` (runner stage unchanged); `.github/workflows/ci.yml` Build step adds `NODE_OPTIONS: '--max-old-space-size=8192'`; `scripts/agent/check.ps1 -Build` appends `--max-old-space-size=8192` to any existing `NODE_OPTIONS` and restores the previous value in `finally`. Turbo passes `NODE_OPTIONS` through and no other build path invokes `next build`. Fixes the `Build and publish image` Docker-build OOM on develop that blocked `:develop` since batch 5. No schema/API/UI change.

### SwiftPOS gift-card membership-group scope (#599 - PR #600)

- Additive nullable `CustomerGroup.swiftPosGroupCode Int?` (`prisma db push`, no backfill; NULL = all groups) scopes gift-card membership to a SwiftPOS `Membership_Group`; editable as **GROUP CODE** (blank = all groups; `0` is a valid code) in Settings → SWIFT POS → MEMBERS (`SwiftPosMembersPanel`). `/api/admin/swiftpos/members` accepts `swiftPosGroupCode`; customer-group / swiftpos-members views expose `mapping.groupCode`; blank/null clears, invalid non-blank normalises to null. `normaliseSwiftPosMapping(input, existing?)` preserves omitted SwiftPOS mapping fields on `customer-groups/[id]` PUT and `/api/admin/swiftpos/members` PUT so a Customer Databases save cannot reset the mapping.
- Pure `matchesGiftCardGroup` / `isGiftCardMember` in `lib/swiftpos-members.ts` require the mapped `Membership_Type` AND exact `Membership_Group` when scoped (null/unknown group fails closed; in-scope wrong type/status still resolves and flags mismatch); applied to the link report counters / `posGiftCardsNotInHhh` (missing-pos + reconcile previews), card-number auto-match (manual links included), the picker (`pos-link/members`) and manual LINK validation (422 out of scope). After deploy set GIFT CARDS GROUP CODE = 0 (owner confirmed group 0 = gift-card database; group 1 = RAYC member database, 20240001–20240100). Docs: `SOP-SWIFTPOS.md`, `NAVIGATION.md`.

## 2026-12-24 BATCH - GIFT-CARD ADMIN, SWIFTPOS ACTIVITY SCOPE AND WOOCOMMERCE GIFT-CARD PURCHASES (#603, #604, #608, #609, #610)

### SwiftPOS gift-card activity sync membership scope (#603 - PR #606)

- `lib/gift-card-pos-sync.server.ts` loads the venue's GIFT CARDS `CustomerGroup` mapping alongside the single cached `/api/members` read and builds `giftCardMemberNumbers` via `isGiftCardMember` (mapped `Membership_Type` active/removed + `swiftPosGroupCode` scope; group `0` = gift cards, group `1` = RAYC, Event Rooms type 5 out of scope). The balance map stays over all members so drift rows are unchanged.
- Pure planner `lib/gift-card-pos-activity.ts` (`planGiftCardPosEvents` option `giftCardMemberNumbers`, passed by both PREVIEW and APPLY) skips any event whose receipt-header `memberNumber` is not a mapped POS gift-card member: ledger `SKIPPED` / `NOT_GIFT_CARD_MEMBER`, `cardNumber: null`, no card create/update (purchase, redemption or reversal), no history and no per-event warning; `buildUnmapped` excludes those events. In-scope gift-card members keep the existing apply rules.
- `/api/members` failure/auth now fails closed: PREVIEW/APPLY abort with `MEMBERS_UNAVAILABLE` (502; auth sets `authFailed`) — no events/cards/ledger writes and cursors not advanced; APPLY marks the run `FAILED`. Supersedes #595's "member balance failure never fails run". A build whose payload omits `pointsBalance` (`fields.pointsBalance === false`) still applies in-scope events with the existing membersWarning and skips balance/drift checks. `GIFT_CARD_MAPPING_SELECT` is exported from `lib/swiftpos-members.server.ts` for reuse. Docs: `SOP-SWIFTPOS.md`. No schema change.

### Gift Cards admin popups + remaining balance (#604 - PR #607)

On `/admin/gift-cards` the **GIFT CARD GUIDES**, **SWIFT POS LINK** and **SWIFT POS RECONCILE** panels are now lazy-mounted `Modal` popups opened from top buttons (`bare` prop on the three panels skips their outer `Panel`; one popup at a time; close on CLOSE/overlay/Escape). **GIFT CARD SETTINGS** links to `/admin/settings?tab=swiftpos`. Card rows show the remaining balance (`remainingBalance()`, e.g. `$51.00 LEFT`, plus muted `OF $101.00` when redeemed) instead of the face value. `Modal` now tracks open modals so Escape only closes the topmost one (nested `GuidePopup` closes first). Print Profiles, Missing Cards and Activity Sync remain below the list. `NAVIGATION.md`, `README.md` and help article `gift-cards-admin` wording updated.

### WooCommerce gift-card category link + plugin 0.6.0 (#608 - PR #611)

- `/admin/gift-cards` top **WOOCOMMERCE** popup (`GiftCardWooSettingsPanel`) edits `Venue.giftCardWooCategoryId` / `giftCardWooCategoryName` by hand (numeric id + name, no Woo REST calls) via `GET/PUT /api/admin/gift-cards/woo-settings` (guards `performance.giftcards.view` / `.issue`, manager venue-locked, venue-scoped; positive whole-number id, name ≤ 100 chars, blank id unlinks + clears both; GET also returns `canEdit`). `/api/public/config` serves `giftCardCategoryId` / `giftCardCategoryName` for the plugin.
- WordPress plugin v0.6.0 (`resources/WooPlugin`): removed the retired CONNECT/DISCONNECT pairing, webhook setup (`class-hospo-ops-woo-setup.php`) and the matching `class-hospo-ops-api.php` methods; settings pointer is now **Settings → GENERAL → EXTERNAL API** and TEST CONNECTION shows the linked gift-card category (`NOT LINKED` when none). Checkout gift message and order-email PDF/admin box/resend still use `giftCardCategoryId` from `/api/public/config`; unlinked category = no gift-card behaviour.
- Docs: `SOP-WOOCOMMERCE.md` marks the retired two-way sync vs the current gift-card-only flow; `README.md`, `NAVIGATION.md` and the `gift-cards-admin` help article updated. No schema change.

### Woo gift-card purchase sync + SwiftPOS awaiting state (#609 - PR #612)

Additive Prisma: `GiftCardWooPurchaseStatus` (`PENDING | ISSUED | CANCELLED | VOIDED`), `GiftCardWooPurchase` (`venueId`, store `wooOrderId`, `orderNumber`, `paid`/`paidAt`, `customerName`/`customerEmail`, `message`, expected `amount`, `refundedTotal`, `currency`, `lines` JSON snapshot, `warning`, `giftCardId` unique, `issuedAt`/`cancelledAt`/`voidedAt`, timestamps, soft delete; `@@unique([venueId, wooOrderId])`, index `(venueId, status)`) + `Venue`/`GiftCard` back-relations. No new `GiftCard` columns, no `WooOrder` stubs, `GiftCard.wooOrderId` untouched (`prisma db push` only, no backfill).
- Plugin v0.7.0 pushes gift-card orders with the venue API key to `POST /api/public/woocommerce/gift-card-orders` (Bearer venue API key, strict capped payload/line/string/amount limits, bounded streaming body reader, idempotent per venue+order, never downgrades ISSUED/VOIDED; full refund/cancel cancels PENDING or voids the issued card, partial refunds set `warning`; REDEEMED/EXPIRED left unchanged with purchase VOIDED + warning). Plugin schedules background pushes on order created/paid/status change/refund via `wp_schedule_single_event` (never blocks checkout), stores retry flag/error/synced-at order meta, retries 15 min later, and adds wp-admin order-box SYNC NOW / RETRY SYNC.
- Admin routes: `GET /api/admin/gift-cards/purchases` (`.view`, venue-scoped, derived `wooCreditState` + `canIssue`/`canVoid`), `POST .../purchases/[id]/issue` (`.issue`, manager venue-locked, paid only; claims the PENDING purchase first — 5-minute stale claims are reclaimed — then `issuePremade` with summed gift amount/customer/message, links the purchase, logs history, compensates on link failure), `POST .../purchases/[id]/void` (`.redeem`; voids the linked card/retires the number, cancels pending, refuses REDEEMED/EXPIRED). Every purchase transition is a conditional `updateMany` on the expected status (+ paid/giftCardId/issuedAt guards) with bounded retries → 409 busy.
- `/admin/gift-cards` has a lazy **WOO PURCHASES** popup; `/api/admin/gift-cards` and `[id]/detail` expose `wooOrderNumber`/`wooPurchase`/`wooCreditState`; `/api/public/orders/[wooOrderId]/gift-card-pdf` resolves purchase→card first (404 pending/cancelled/voided, legacy `WooOrder` fallback; lazy PDF repair + `SENT` only for DRAFT/ISSUED, REDEEMED/EXPIRED untouched; admin send route same guard).
- SwiftPOS controls the credit (owner Q1=B): after issue the card shows its expected face amount as `AWAITING SWIFT POS CREDIT`; redeem/reset/replace/amount/status edits are blocked for any card with a linked purchase (incl. VOIDED/CANCELLED; only explicit VOID/delete remains) server-side and hidden in admin/worker UI; the existing SwiftPOS activity sync snapshot (`swiftPosPointsBalance`/`swiftPosBalanceSyncedAt`, no sync-engine edits) derives `SWIFT POS CONFIRMED` (drift `EXPECTED $X → SWIFT POS $Y (RECONCILED)`). `resetGiftCardToDraft` clears the SwiftPOS snapshot/reconcile fields. Pure `lib/gift-card-woo-purchases.ts` + server `lib/gift-card-woo-purchases.server.ts`; docs `SOP-WOOCOMMERCE.md` (incl. manual WP/Woo staging checklist), `README.md`, `NAVIGATION.md`. Custom amount is #610.

### WooCommerce custom-amount gift cards (#610 - PR #613)

Plugin v0.8.0 adds a per-product **Custom amount gift card** setting (`_hospo_custom_amount_enabled` + `_min`/`_max`/`_step` meta; defaults $10/$500/$1, bounded 0.01–10,000) via `resources/WooPlugin/includes/class-hospo-ops-custom-amount.php`. Classic/Divi checkout renders `_hospo_custom_amount[<cart key>]` per custom line; Blocks/Store API (WooCommerce 8.9+) uses additional field `hospo-ops/gift-card-amount` (location `order`) + extension update callback `hospo-ops-custom-amount` (one field per cart — same amount for all custom-amount lines; classic/Divi works on older Woo). Server validates blank/min/max/step and sets the Woo line price in `woocommerce_before_calculate_totals` (posted price never trusted), stores item meta `_hospo_gift_card_amount`, reprices totals; Store API checkout aborts with a 400 `RouteException` (`hospo_ops_custom_amount_invalid`) when a custom-amount line has no valid submitted/stored amount. Purchase push line carries `customAmount`; app `lib/gift-card-woo-purchases.ts` strictly parses optional bounded `customAmount` (validated after rounding) into the line snapshot (no schema change); expected card amount remains summed line totals incl. tax; mixed fixed + custom lines still combine into one card; refund rules unchanged (#609). `SOP-WOOCOMMERCE.md` documents the flow + manual staging checklist.

## 2026-12-24 BATCH - FEEDBACK STARS, REVIEW KIT, RATING-ONLY AND GOOGLE BUSINESS PROFILE API SYNC (#615, #616, #617, #618)

### Feedback star glyphs (#615 - PR #619)

- `lib/feedback.ts` adds pure `starRating(rating, scale)` and `components/admin/FeedbackStars.tsx` renders a 5-slot star track (`full` / `half` / `empty`, half by CSS-clipped overlay) beside the unchanged `formatRating()` numeric text in its own text node. Wired into `FeedbackClient.tsx` inbox rows, `FeedbackDetail.tsx` rating line and `FeedbackImportModal.tsx` preview rows.
- Only `ratingScale` 5 or 10 render stars (5/10-point mapped to a 5-star track, values clamped and snapped down to the nearest half so stars never overstate; e.g. 4.8/5 -> 4.5, 9/10 -> 4.5); null rating/scale and other scales stay numeric-only. Accessible wrapper `role="img"` with `aria-label` (`4 out of 5 stars`); glyph slots `aria-hidden`. No schema/API change.

### Feedback -> REQUESTS Review Kit (#616 - PR #620)

- **Feedback -> REQUESTS Review Kit (#616):** read-only `ReviewRequestKitPanel` mounted at the top of `ReviewRequestsPanel` shows the venue's `Venue.googleReviewUrl` as a server-rendered QR on a white card (`DISPLAY LARGE` full-screen modal, `DOWNLOAD PNG` as `<venue-slug>-google-review-qr.png`, `COPY LINK`) plus a copyable neutral email template (`COPY SUBJECT` / `COPY BODY`) built by `buildReviewKitEmailCopy()` (`REVIEW_KIT_EMAIL_SUBJECT` / `REVIEW_KIT_EMAIL_BODY` in `lib/review-requests.ts`). It never creates or sends a `ReviewRequest`; aggregate view shows a select-single-venue notice, and a venue with no URL set links to Settings -> GENERAL -> REVIEW REQUESTS.
- **New route:** `GET /api/admin/feedback/review-request-qr?venueId=` - guard `feedback.requests.view`, venue-scoped via `resolveFeedbackReadVenueIds` (MANAGER locked to effective venue; ADMIN must name one accessible venue). Single venue only: 400 aggregate/all, 404 missing venue, 422 blank Google review URL or QR generation failure; returns `{ venueId, url, qrDataUrl }` (server-rendered 600px QR via `qrcode`). Read-only: no schema change, no writes, no new env vars/permission key. `README.md` and `NAVIGATION.md` updated; `AGENTS.md` not edited in the PR.

### Rating-only customer feedback (#618 - PR #621)

- Rating-only customer feedback (valid rating, no review text) is accepted across the CSV parser (`lib/feedback-sources.ts`, preview label `RATING ONLY - NO REVIEW TEXT`), the shared connector review builder (`lib/feedback-adapter.ts` `buildReview`) and the import commit route (`app/api/admin/feedback/import/route.ts`). Rows with neither text nor a valid rating are still skipped; a recognised date is still required.
- `FeedbackItem.body` stores `''` for rating-only items (no schema change; `body` stays non-null `String`). Inbox/detail UI render `RATING ONLY - NO REVIEW TEXT` via `FEEDBACK_RATING_ONLY_PLACEHOLDER` in `lib/feedback.ts`.
- `README.md` updated to document rating-only CSV/connector imports.

### Feedback Google Business Profile API sync (#617 - PR #622)

- Google SOURCES connector has an official Business Profile API v4.9 path (`lib/feedback-google-api.ts` pure + `lib/feedback-google-api.server.ts` OAuth/budget/paging); public Maps URL scraping and CSV import remain fallbacks. API path runs when `googleApiEnabled`, mapped account/location and a decryptable token exist; otherwise the public-page path is untouched.
- Routes (guard `feedback.inbox.import`, venue-scoped): `GET /api/admin/feedback/google/connect` (Google OAuth 2.0, scope `business.manage`, offline/consent, HMAC-signed state + nonce cookie), `GET /api/admin/feedback/google/callback` (verifies state/nonce/session/venue grant, encrypts tokens, explicitly revives a soft-deleted GOOGLE row), `PUT/DELETE /api/admin/feedback/google/connection` (explicit mapping/locationName/syncFromDate/apiEnabled save; DELETE clears tokens/mapping best-effort revokes and never deletes items or the public URL fallback), `GET /api/admin/feedback/google/locations` (account/location picker). OAuth callback returns `tab=sources&google=connected|error&reason=...&venueId=...` (never tokens).
- `FeedbackConnector` additive columns: `googleAccountId`, `googleLocationId`, `googleLocationName`, `googleAccessToken`/`googleRefreshToken` (AES-256-GCM envelopes via `lib/secret-encryption.server.ts`), `googleTokenExpiresAt`, `googleConnectedAt`, `googleSyncFromDate` (@db.Date), `googleApiEnabled`, `googleRequestDayKey`/`googleRequestDayCount`, `googleRequestMonthKey`/`googleRequestMonthCount`, `googleBackfillPageToken`/`googleBackfillSkip`/`googleBackfillStopAfterPage`. Tokens are never logged/rendered/returned; GET exposes only non-secret connection + budget usage fields.
- Sync/cron: same daily 09:00 internal cron (`feedbackSync`) and `GET/POST /api/cron/feedback` (`CRON_SECRET`, `?force=1` never bypasses budget). Newest-first `pageSize=50` (`GOOGLE_REVIEWS_ORDER_BY` isolated to verify against the approved Google project), 10-page safety cap, stops on known stored review IDs or `googleSyncFromDate` (quiet day ~1 reviews request, plus token refresh only when expired). Persists page-by-page insert-only (100-created cap); a persisted backlog cursor (`googleBackfillPageToken`/`Skip`/`StopAfterPage`) resumes after cap/page/budget interruption ignoring known-ID stops until exhausted or `googleSyncFromDate`, then clears for normal incremental sync. Rating-only reviews import with `body: ''` and the same `GOOGLE:ext:<reviewId>` key; insert-only, existing/soft-deleted keys skipped, triage/notes/links untouched. Errors map to `AUTH` (`NOT AUTHORISED - RECONNECT GOOGLE`), `API` (403/404), HTTP/retry-after/backoff; `FeedbackAdapterErrorCode` gained `AUTH | API | BUDGET`.
- Budget/pacing: `GOOGLE_REVIEWS_DAILY_REQUEST_LIMIT` (default 100) and `GOOGLE_REVIEWS_MONTHLY_REQUEST_LIMIT` (default 1000), per-venue UTC day/month counters atomically reserved before every server-side Google HTTP call (token exchange/refresh/revoke, accounts/locations, every reviews page), sequential ~1s pacing; invalid/blank -> defaults. Cap hit makes zero further Google calls, sets connector ERROR `REQUEST LIMIT REACHED - DAILY/MONTHLY GOOGLE API BUDGET (used/limit)`, `nextAttemptAt` at the next UTC window rollover and a SyncLog `errorCode: BUDGET` counts/reason row.
- UI/docs/env: GOOGLE SOURCES card adds API status chip, `API REQUESTS TODAY x/y · THIS MONTH y/y`, CONNECT/DISCONNECT, LOAD LOCATIONS picker, SYNC FROM date, API enable toggle, SAVE API, callback query notice and disabled-source ENABLE+SAVE hint; public URL + CSV fallback copy stays. Env: `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, optional `GOOGLE_OAUTH_REDIRECT_URI` (default `<APP_URL>/api/admin/feedback/google/callback`), plus both request limits; compose passes them through. Google Cloud project needs Basic API Access approved (quota 0 QPM until then). Docs updated in `README.md` and `NAVIGATION.md`; deploy is additive `prisma db push` for the new `FeedbackConnector` columns (no backfill).

## 2026-12-28 BATCH - STAFF POSITION GROUPS, SALES/BUDGET AND LIVE-STAFF TRADING DAY (#624, #625, #626, #627, #628, #629, #632)

### Whole-month budget in SALES VS BUDGET (#624 - PR #641)

- Additive JSON fields on `GET /api/admin/swiftpos/sales/summary?pace=1`: `pace.monthToDate.monthEnd`, `pace.monthToDate.monthTarget` (live `BudgetPeriod.totalBudget`) and `pace.monthToDate.monthAllocated` (whole-month sum of live REVENUE `BudgetDayAllocation`s across the trading-day month). Client parsing tolerates their absence (null); no schema change; same `performance.budget.view` gate and GST-inclusive gross.
- `lib/sales-pace.ts` adds the whole-month helper (target vs allocated difference flag, `% OF MONTH ACHIEVED` via `computeBudgetAchievement`, `$ REMAINING`); `SalesPaceWidget` MONTH TO DATE block shows whole-month target, allocated total only when it differs (with mismatch flag), % achieved and remaining, mirrored in the ALL VENUES combined strip via `summariseAllVenuesSalesPace` (sums only venues with a month budget). Widget help + dashboard help updated.

### Actual vs budget day-by-day on the sales report (#625 - PR #643)

- `GET /api/admin/swiftpos/sales/report`: additive `budget` block on OK responses for `groupBy=day` only - `{ access, state, from?, to?, total?, missingDayCount?, days?: [{ date, amount, closed }] }` with states `NO_ACCESS` / `NO_BUDGET` / `ZERO_BUDGET` / `OK`. `NO_ACCESS` carries no amounts. Gated by `performance.budget.view` at the resolved venue, loaded after the vendor cache (never enters the ~60 s cache entry); permission/DB failure degrades to `{ access: false, state: 'NO_ACCESS' }`.
- `loadSwiftPosBudgetRange` (`lib/swiftpos-sales-summary.server.ts`): one venue-scoped query of live `BudgetPeriod` + live `REVENUE` categories across `from..to`; closed days `$0.00`, missing days `null` (excluded from the total, counted in `missingDayCount`), multi-month ranges summed. `lib/swiftpos-sales-report-budget.ts` is the pure/client-safe brain (normaliser, state builder, variance / achieved %, full calendar day grid, chart overlay series); keep it Prisma-free.
- `/admin/sales`: BUDGET / VARIANCE / ACHIEVED % columns on the daily table (also RECONCILE -> BY DAY), chart budget line overlay (y-axis includes budget), new **BUDGET** view mode beside REPORT / RECONCILE (forces `groupBy=day`, range summary + full day grid + chart), widget-matching state copy, and the venue-wide caveat `BUDGET IS VENUE-WIDE — NOT SPLIT BY SWIFT POS LOCATION` under explicit or configured location scope. Help/docs: new `sales-reports` help article, explainer ACTUAL VS BUDGET item, `README.md` / `NAVIGATION.md` / `SOP-SWIFTPOS.md` updated. No schema, migration, permission or vendor-call change.

### Venue and shared source on both sales graphs (#626 - PR #642)

- `SwiftPosSalesSummaryView` adds `sharedFrom: string | null` and `normaliseView` in `lib/swiftpos-sales-summary.ts` keeps the server's existing `sharedFrom` (trimmed; blank/absent -> null). No API shape change: both single-venue routes and ALL VENUES rows already returned it; ALL VENUES totals/exclusion rules unchanged.
- `SalesPaceWidget` single-venue branch shows the active venue name and a `SHARED FROM <source>` badge when shared; `SalesReportChart` / `SalesReportClient` show the venue name + `SHARED FROM <source>` in the `GROSS BY DAY — CHART` block (report header unchanged). No schema change.

### LIVE STAFF follows the whole trading day (#627 - PR #639)

- LIVE STAFF now follows the venue trading day everywhere: `Venue.swiftPosTradingDayStart` (shared SwiftPOS source config wins over the receiver's setting, default 06:00-06:00). Additive `tradingDay { date, start, label }` on `GET /api/admin/dashboard/live-staff` and `tradingDayStart` input on `buildLiveStaffView`; the same `dayKey` drives clock/roster query bounds, `Shift.date` (`tradingDayKeyToDate`) and `fetchClerkSales(dayKey, dayKey)`.
- Session list includes ACTIVE and COMPLETED sessions: `LiveStaffClockedRow` adds optional `status`, `clockOutAt`, `clockOutLocal`, `awaitingCommit`; `LiveStaffTimeClockState` adds `committedClosedCount` / `finishedCount`. LIVE STAFF's SwiftPOS timeclock read spans D..D+1 and maps `finished` + closed `committed` rows read-only (never imported), suppressing closed vendor rows matching any local `TimeClock.swiftPosClockId` (own/shared-family venue, including soft-deleted rows). Per-row hours/cost use the full session span while totals stay clipped to the trading day; `clockedInCount` stays active-only in compact/ALL VENUES views. No schema change; no SwiftPOS writes.

### Today-only pending sales on open tabs (#628 - PR #638)

- `loadPendingSales` / `aggregatePendingSales` (`lib/swiftpos-pending-sales.ts`, `.server.ts`) now sum only today's line `value` items on still-open tabs since the venue trading-day start (`tradingDayKey` + `resolveSwiftPosTradingDayStart`, default 06:00): unzoned `addedAt >= "${dayKey} ${start}:00"` boundary, with negative-qty reversals retained additively on `KitchenDocket.reversalLines` and netted on their day. `pendingSales` adds `tradingDay { date, start }` and per-table `todayValue` (client normaliser falls back to legacy `saleTotal`); `total`/`tableCount` reset at the boundary; cache/freshness/soft-fail unchanged (day window applied post-cache). No schema change; read-only vendor GETs only.
- `PendingSalesBlock` / `SwiftPosSalesWidget` copy updated (`TODAY'S ITEMS ON OPEN TABLES`, `TODAY'S ITEMS SINCE 06:00 · TRADING DAY <date>`, `N TABLES WITH TODAY'S ITEMS`); `combineAllVenuesPendingSales` passes the new fields. `README.md` and `SOP-SWIFTPOS.md` updated.

### Live labour % including unconfirmed sales (#629 - PR #640)

- `GET /api/admin/dashboard/live-staff` adds `totals.labourPercentIncludingUnconfirmed` and `totals.unconfirmedSalesGross` (single-venue, compact rows, ALL VENUES totals) = actual wage cost / (confirmed clerk sales + today's pending sales from `loadPendingSales`), shown only when pending is `available` and `freshness.level === 'LIVE'`; stale/unknown/snapshot/unavailable hides it. ALL VENUES predicted % requires every contributing venue to have usable pending; no per-clerk SPLH change; stripped under the existing `wages && clocks && pos` gate.
- Widget help id added: `LIVE_STAFF.LABOUR_PCT_INCL_UNCONFIRMED`; UI labels `LABOUR % — CONFIRMED` and `LABOUR % — INCL. UNCONFIRMED`. No Prisma schema or migration change.

### Staff page grouped by position (#632 - PR #637)

- `/admin/team?tab=staff` (`StaffClient`) now groups by position by default, matching AVAILABILITY: reuses `lib/staff-groups.ts` (`buildStaffGroups` / `groupByPosition` / `reorderSubset` / `insertSubset`) with colour/count group headers, a trailing `NO POSITION` group (unassigned, ADMIN, ADMIN_ONLY), multi-position staff once under their highest-ranked position, and a `GROUP BY POSITION` toggle back to the flat table (profile filter unchanged).
- Group header drag persists `Position.sortOrder` via `POST /api/admin/positions/reorder` (optimistic revert + error) and is disabled under ALL VENUES (duplicate labels disambiguated by venue name); grouped row drag reorders within the same group only (crossing groups is a no-op), still persisting `Staff.sortOrder` via `/api/admin/staff/reorder`. `team.staff.edit` added to the `REORDER_GRANTS` list in `app/api/admin/positions/reorder/route.ts`. No schema or API payload change.

## 2026-12-28 BATCH 2 - ACCESS UNIFICATION AND TABLE PLAN BUILDER REVAMP (#631, #633, #634, #635)

### Access role and worker profile unification (#631 - PR #645)

- **Access model**: admin-side access comes only from live per-venue `AccessRole`/`StaffAccessRole` permission keys — no `ADMIN` bypass and no `Staff.role`/`restricted`/legacy manual-permission gate. Worker-app access comes only from live per-venue `WorkerProfile`/`StaffWorkerProfile`; no assignment = deny all. `workProfile` is roster visibility only; `payHidden` + `team.payroll.viewhidden` stays the hide-pay control. `#449` removed: admin accounts may hold positions/sections.
- **Sessions/venue scope**: session `availableVenueIds` is built from live Access Role venues (not role labels). `canUseAllVenues` requires 2+ accessible venues; ALL VENUES is a read-only aggregate and mutations use `requireScopedVenueId` (`VENUE_REQUIRED`). Route permissions are checked at the target record venue with `staffHasPermission`, not only active-venue `guardAccess`.
- **Key routes/guards**: Staff GET/POST/PUT/DELETE/restore check target home venue + per-venue `team.staff.access` for shared venues/role/profile assignments; worker-profiles GET filters venues by `team.staff.access`; area transfer requires `settings.sharing.manage`/`settings.system.manage` at both source and target; parking, venue-shares, reports, feedback/customer lists, floorplan helpers and other record routes filter/check per target venue; new venue creation writes the Worker Profile migration marker.
- **Migration/seed**: `npm run db:migrate-access-unification` runs after db push and before seed; per-venue marker rows prevent reruns from rewriting post-migration edits, and venue creation/seed write markers for new venues. Seeded roles: OWNER, FULL MANAGER, H&S OFFICER; default profiles plus FLOOR ESSENTIALS for the H&S demo manager.
- **Staff UI**: Access Role + Worker Profile are chosen per venue in the Staff edit modal; shared-staff rows are read-only at receiving venues (switch to home venue).
- **Review hardening** (`70623a56`, `6f83fa98`, `dfef1b64`): venue-scope and access-escalation guards across admin routes, per-venue permission checks, cross-venue transfer guards, and migration-marker gaps closed.

### Snap-only, join on demand and auto-arrange (#633 - PR #646)

- Snapping is flush-only with a zoom-aware screen-pixel range (`snapThresholdForView` in `lib/floorplan-pointer.ts`: 22 px converted through the current view, clamped 15-90 cm) and a clear drop/target highlight on canvas (target outline; gold when Shift will join). Snapping never auto-joins: joining happens only via **Shift on drop** (`pickJoinTarget`/`shouldJoin`) or the **GROUP** button, and overlapping placements never join.
- GROUP/UNGROUP are local undoable mutations (`pushHistory`, temp `new_group_*` ids); SAVE materialises temp groups via `POST .../groups`, persists membership via the items PUT, and soft-deletes any setup group left with zero live members.
- GROUP auto-arranges same-furniture tables into a neat run/block (`arrangeTablesNeatly`: deterministic, rotation preserved, clamped to room) with derived merged-perimeter chairs (null `seatingDensity` falls back to `tables.length × chairCount`).
- Multi-select/grouped drags move every moving placement live in `floorplan-pixi.tsx` (own selection/group excluded from snap/join candidates; one history step); groups rotate as a unit around their centroid (`rotateSetupSelected`).
- Shared group-render helpers (`lib/floorplan-inventory.ts` `computeGroupRender`) handle rectangle/circle/polygon unions; single-member groups fall back to normal per-item chairs. The worker floor plan renders grouped outlines/chairs and default per-item chairs, and the worker setup GET returns additive `seatingDensity`/`maxHeadChairs`.
- Admin group POST/PUT routes validate the resolved furniture key (`furnitureItemId ?? tableProfileId`, non-null, all same) instead of the deprecated `tableProfileId` only.

### Table plan builder UI cleanup and canvas fixes (#635 - PR #647)

- Labels use clamped screen-pixel targets (`labelFontPx`, 9-24 px ÷ `pxScale`) with resolution compensation (`labelResolution(pxScale, renderer.resolution)`) so they stay screen-constant and crisp through zoom; `textScale` multiplies the screen-px target.
- One unified chair-footprint renderer for base/setup/group chairs (real `chairWidth×chairDepth`, default 45 cm); the dead bracket/round style selector is removed.
- `45°` toggle now switches rotation-handle snap between 45° and 15° (still GRID-gated). Eight resize handles on a singly selected placement persist via existing `PUT /api/admin/furniture/[id]` (furniture master; confirm warns that every placement resizes; no schema change). Polygon zone vertex handles update `zones[].vertices` + bbox (min 3 vertices, zone mode only).
- Interactions: Space+left-drag pan plus a PAN toggle (middle-mouse kept), FIT/SEL zoom, window-level shortcuts (Ctrl/Cmd+A/D/C/V/G, Ctrl+Shift+G, Escape, Delete; ignored while typing in inputs), double-click label inline rename/table number (`label`/`assignedNumber`), canvas context menu (duplicate/delete/group/ungroup/rotate 90°), status bar (cursor cm, zoom %, selection tray).
- Right panel split by mode (BASE PLAN vs TABLE LAYOUT) with collapsible sections; the underlay panel test ids/controls stay rendered when collapsed.
- SAVE keeps the undo history by remapping temp client ids (`new_*`/`new_setup_*`/`new_group_*`) to real DB ids in every past/future snapshot via `remapHistoryIds` (`lib/floorplan-history.ts`).
- Worker setup GET returns additive `chairWidth`/`chairDepth` (from the furniture's chair item, default 45 cm).

### Table-top place-setting preview and live item totals (#634 - PR #648)

- New pure `lib/table-top.ts`: `layoutTableTop`/`fitTableTopView` auto-arranged place-setting layout (per-chair place settings, centre per-table items; rectangle/circle/polygon) and `computeSetupItemTotals` built on `tallySetupRequirements` extracted from `calculateSetupInventory`. No stored BOM positions and no schema change — `perChair` classifies place settings vs centre items.
- Additive optional `name`/`unit` on `FurnitureView.bomItems` / `TableProfileBomItem`, populated by `toFurnitureView`; existing clients ignore them and the saved BOM payload is unchanged.
- Shared `components/TableTopPreview.tsx` used by `FurnitureShapeEditor` and the planner's selected single-table card; chairs use the canvas offset `max(4, chair depth / 2)`.
- Planner right panel shows live `INVENTORY TOTALS` via `SetupInventoryPanel({ activeSetupId, totals })` (required/available/shortage updated live as tables change); `calculateSetupInventory` signature/output unchanged.

## 2026-12-29 - SWIFTPOS PRINT-GROUP DOCKET SCOPING (#630 - PR #650)

### SwiftPOS print-group docket scoping (#630 - PR #650)

- Additive consumer-venue-scoped models `SwiftPosPrintGroup`, `SwiftPosPrintGroupCategory`, `SwiftPosPrinter`, `SwiftPosPrinterPrintGroup` (+ `Venue` relations; guards `ops.menus.view` / `ops.menus.edit`; `prisma db push` only, no backfill).
- Routes `/api/admin/swiftpos/print-groups` (GET/POST, `/[id]` PUT/DELETE, `/[id]/categories` POST, `/[id]/categories/[categoryId]` DELETE, `/import` POST) and `/api/admin/swiftpos/printers` (GET/POST, `/[id]` PUT/DELETE).
- Dockets API stays backward compatible: additive `printGroups` + per-line `printGroupId`; resolution order manual category (via short-cached product catalogue, fetched only when category mappings exist) -> raw `printGroupNumber` -> raw label -> `UNMAPPED`; instructions follow their dish.
- Print-group scope is stored per device/venue in localStorage `hospo:dockets:printGroup:<venueId>` (`ALL / PASS`, HOSPO groups, `UNMAPPED`); the `UNMAPPED` bucket is kept visible so orders are never lost; removed groups fall back to `ALL`.
- Board location filter is client-side only on `locationNumber` and keeps untagged tickets visible (`NO LOCATION` badge + `UNTAGGED KEPT` note); the dashboard location filter is unchanged with new note wording `OPEN DOCKETS SHOW ALL LOCATIONS`.
- SwiftDOSnet `GET /api/print-groups` (§5.12) is the primary print-group source with a tolerant old-build fallback to `/api/lookups` + `/api/product-filters` + `/api/products`; `printerMapping.available` is false, so printers are managed locally.

## 2026-12-30 - SUPPLIER ORDERING/DELIVERY TERMS (#656 - PR #658)

### Supplier ordering/delivery terms (#656 - PR #658)

- Additive `Supplier` fields: `deliveryDays Int[] @default([])` / `orderingDays Int[] @default([])` (stored 0=Sun..6=Sat, UI/PDF Mon-first), nullable `minimumDeliverySpend`, `minimumOrderQty`, `freightCharge`, `freightFreeThreshold` (Float), and `repName/repRole/repEmail/repPhone` (one main rep per supplier). `prisma db push` only, no backfill/seed.
- Pure Prisma-free `lib/supplier-terms.ts` owns weekday/money/qty parsing, Mon-first labels, `describeSupplierTerms` and non-blocking `purchaseOrderTermWarnings`.
- `POST /api/admin/suppliers` + patch-style `PUT /api/admin/suppliers/[id]` validate the 10 fields (400 on invalid; `null`/`[]`/blank clears; omitted untouched).
- Ops → Inventory & Stocktake → Suppliers (`SuppliersClient`) has Mon-first day toggles, money/qty inputs, rep section, live terms summary and inline errors, plus `⬇ PDF`; `/api/admin/suppliers/pdf` (`lib/supplier-list-pdf.ts`, guard `ops.inventory.view`, same venue scoping as suppliers GET) renders an A4 landscape directory of non-deleted suppliers (inactive marked, notes omitted).
- NEW PO (`PurchaseOrdersClient`) shows `purchaseOrderTermWarnings` under the supplier picker (subtotal ex GST, summed draft qty) — SAVE PO is never blocked and freight is never auto-added.
- `/api/worker/deliveries` exposes the 6 term fields (no rep) and `WorkerDeliveriesClient` shows the terms summary.
- Shared `SupplierSettingsLink` (`MANAGE SUPPLIERS →`) sits beside supplier pickers in purchase orders, invoice import, inventory, admin deliveries and food-safety record forms, and in `SupplierCertificatesPanel`.

## 2026-12-30 - MPI FOOD CONTROL PLAN EXPIRY CAPTURE (#660 - PR #668)

### MPI food control plan expiry capture (#660 - PR #668)

- `lib/mpi-register.ts` / `lib/mpi-register.server.ts` now resolve FCP/NP expiry by following each row's site-detail → parent registration-detail chain (`jsfcljs` follow-up POSTs with refreshed ViewState, no `AJAXREQUEST`, same-origin, merged cookies).
- Parents are deduped per lookup, capped at 15 with concurrency 3, 5 s per POST / 8 s overall; successful expiries are cached in-process for 30 min (cleared by `resetMpiRegisterCache()`); any failure falls back to null expiry without changing `OK`/diagnostics.
- Slash dates (`7/08/2027`, `07/08/2027`) parse day-first into `YYYY-MM-DD`, rejecting invalid dates; Food Importer parsing is unchanged.
- `registerResultToCertificate` now carries FCP `expiresOn`; the certificate modal already renders `EXPIRES <date>` for rows with an expiry date. No schema change.

## 2026-12-30 - SUPPLIER DELIVERY GUIDE WITH SHARE LINK AND PDF (#661 - PR #669)

### Supplier delivery guide share link and PDF (#661 - PR #669)

- Additive `Guide` columns: `shareToken String? @unique`, `shareEnabled Boolean @default(false)`, `deliveryLocation String?` (`prisma db push` only).
- Sharing is only allowed for live `PUBLISHED` `SUPPLIER_INFO` guides via `POST/DELETE /api/admin/guides/[id]/share` (guard `training.playbook.edit` + venue scope); responses return server-built `shareUrl` + `shareEnabled`, never the raw token.
- Public read-only access: `GET /api/public/guides/[token]` (whitelisted payload, `Cache-Control: no-store`) + `/pdf` (`?inline=1`, supplier PDF variant; every failure 404) and the no-login page `/g/[token]` (`SupplierGuideShareClient` + `GuideReaderContent` `variant="supplier"`).
- Shared PDF data builder in `lib/guide-pdf-build.server.ts` used by admin and public PDF routes (`GuidePdfData` gains `deliveryLocation` + `variant: 'supplier' | 'admin'`; supplier variant omits step-link rows, internal meta lines and uploaded PDF attachments).
- Strip `shareToken` from admin/worker guide payloads; clear share on delete and when `guideType` changes away from `SUPPLIER_INFO`; supplier share state exposed in `/api/admin/suppliers` + `SuppliersClient`; `GuidesClient` adds `DELIVERY LOCATION` + share panel (generate/copy/regenerate/revoke).
- Phase 2 (`GuideStepMarker` floor-plan markers + `supplierDeliveryInstructionsUrl` PO-email helper) is not built.

## 2026-12-30 - SUPPLIER GROUPS, SUMMARY CARDS AND GROUPABLE TABLE (#663 - PR #676)

### Supplier master groups and worker supplier cards (#663 - PR #676)

- Additive `SupplierGroup` (venue-scoped, unique uppercase `name` spanning soft deletes with revive-in-place, required owning `departmentId`, `sortOrder`, `isActive`, timestamps, soft delete) + `SupplierGroupMember` (hard join, unique supplier/group, cascade). UI label `MASTER GROUP`.
- Routes `/api/admin/supplier-groups` GET/POST, `/[id]` PUT/DELETE, `/department-options` GET; guards `ops.inventory.view/create/edit/delete`; same venue resolution as suppliers; duplicate live name 409; delete clears memberships; POST/PUT validate boolean `isActive`.
- Supplier GET adds sorted live `groups`; POST/PUT accept patch-style `groupIds` (omitted untouched, `[]` clears, live same-venue validated, transactional).
- Ops → Inventory & Stocktake → Suppliers header `LIST | TABLE | GROUPS` (default LIST), `SupplierGroupsPanel`, `SupplierDirectoryTable`, supplier form master-group multi-select; PDF adds `MASTER GROUP` column; pure helper `lib/supplier-groups.ts`; reuse `lib/supplier-terms.ts`.
- Worker deliveries: `/w/deliveries` shows read-only `WorkerSupplierCards` grouped by active master group + `UNGROUPED`; `/api/worker/deliveries` adds `groups` (live active) + `canViewSupplierContacts`, exposing contact/rep fields only with new worker key `worker.deliveries.contacts` (under DELIVERIES, implies view; in full/all-screens preset, excluded from floor-essentials/kitchen-crew; in `NEW_WORKER_KEYS`). `notes` never exposed.
- Boot migration `db:migrate-worker-delivery-contacts` grants the key only to live profiles that hold every pre-existing worker key AND have no existing row for the key (live or soft-deleted — revoked stays revoked); wired in `docker-entrypoint.sh`. Backup restore order includes `SupplierGroup` after `Department`, `SupplierGroupMember` after `Supplier`. No P&L/ledger fields yet.

## 2026-12-30 - GUIDES TEMPLATE BLOCKS AND TEMPLATE INDEX (#664 - PR #672)

### Copyable guide template blocks and template index (#664 - PR #672)

- Additive `GuideStep.isTemplate Boolean @default(false)` + `templateSubject String?` (`content` = template body; subject is copy metadata only, never printed in PDFs; `prisma db push` only).
- Pure Prisma-free `lib/guide-templates.ts` is the `{{token}}` engine (`{{venue.*}}`, `{{supplier.*}}`, `{{date.today}}`, bare manual tokens; unresolved fields stay literal; unknown dotted-token authoring warnings; built-in template registry). `lib/guide-templates.server.ts` builds `templateContext` from `Venue`, active `Service`/`ServiceSlot` hours (closed days split groups, no SUN→MON wrap), same-venue guide-linked `Supplier` rows (`Supplier.dropOffGuideId`) and venue-local today; reader/list payloads add `templateContext` only when template steps exist.
- `GuideReaderContent` / `GuideTemplateCopy`: COPY on every step, `TEMPLATE` badge + COPY SUBJECT / COPY BODY, COPIED feedback, fill-in modal for manual/missing tokens (supplier picker when several linked suppliers exist); shared across admin preview/`GuidePopup` and worker reader; nothing is auto-sent.
- `GuidesClient` / `WorkerGuideEditor` add MARK AS TEMPLATE, optional EMAIL SUBJECT, token hints/warnings; `lib/guides.server.ts` persists `isTemplate` / trimmed `templateSubject`.
- `lib/guide-change.ts`: template subject changes are significant (`STEP n TEMPLATE SUBJECT CHANGED`); toggling `isTemplate` alone is cosmetic.
- Training hub adds `TEMPLATES` (`/admin/training?tab=templates`, `GuideTemplatesIndex` reusing `GET /api/admin/guides`): searchable venue-wide template steps with copy controls + open-guide, link-only built-in template cards (licence email, duty manager notice, review request), collection request card still `PLANNED (#662)`.
- Supplier public share payload whitelist (#661) still needs `isTemplate`/`templateSubject`/`templateContext` added if supplier-side template copy is required.

## 2026-12-30 - GUIDE IMPORT STEP CONTENT FIX (#673 - PR #678)

### Guide import keeps step content and order (#673 - PR #678)

- `POST /api/admin/import/guides` accepts the parser's `contentHtml` step field (preferred when non-empty, falls back to plain `content`).
- Applied to CREATE and UPDATE/REVIVE paths including REPLACE STEPS; recreated steps are ordered `0..n-1` via `guideStepsCreate(cleanSteps)`.
- Existing imported guides with empty step content can be repaired by re-importing with UPDATE + REPLACE STEPS (no migration needed). No schema change.

## 2026-12-30 - FLAKY PRINT PROFILES AND PDF CONVENTION TESTS (#674 - PR #675)

### Stabilise flaky PrintProfilesPanel and PDF convention tests (#674 - PR #675)

- Test-only: `PrintProfilesPanel.test.tsx` awaits the builder (`findByLabelText('Profile name')`) after the profile list renders instead of a sync query racing the follow-up `useEffect([profiles])`; the two file-tree scan tests in `pdf-viewer-convention.test.ts` carry an explicit 30 s timeout. No app behaviour change.

## 2026-12-30 - SUPPLIER LEAD TIME, DELIVERY WINDOW AND ORDER CUT-OFF (#677 - PR #682)

### Supplier lead time, delivery window and order cut-off (#677 - PR #682)

- Additive nullable `Supplier` fields `leadTimeDays Int?`, `deliveryWindowFrom/To String?` (`HH:mm`, both-or-neither, `to > from`), `deliveryMethod SupplierDeliveryMethod?` (`SELF_DELIVERY | COURIER | OTHER`), `orderCutoffDay Int?` + `orderCutoffTime String?` (both-or-neither; day 0=Sun..6=Sat, UI Mon-first), `orderingMethods SupplierOrderingMethod[] @default([])` (`HOSPO_APP | OTHER_APP | EMAIL | TEXT | PORTAL | PHONE`), `orderingUrl String?` (http/https only), `orderingNotes String?`; `prisma db push` only, no backfill/seed.
- `lib/supplier-terms.ts` owns parsing/validation/describe helpers (`describeLeadTime`, `describeDeliveryWindow`, `describeDeliveryMethod`, `describeOrderCutoff`, `describeOrderingMethods`) and extends `describeSupplierTerms` + `purchaseOrderTermWarnings`.
- Admin POST/PUT validate all fields; PUT merges partial window/cut-off updates with stored values. Exposed on Ops → Inventory & Stocktake → SUPPLIERS form/summary/TABLE, PDF (`LEAD TIME`/`WINDOW` columns, method in DELIVERS, cut-off/methods in ORDERS), worker `/api/worker/deliveries` (not contact-gated) + supplier cards, and NEW PO warnings (non-blocking). Portal credentials remain separate (#679).

## 2026-12-30 - SUPPLIER ORDERING ACCOUNT CREDENTIALS (#679 - PR #683)

### Secure supplier ordering account credentials (#679 - PR #683)

- Additive `SupplierOrderingAccount` (venue-scoped, multiple per supplier, `passwordEncrypted` via `encryptSecret`, `sortOrder`, soft delete; write-only API: blank/omitted keeps, `clearPassword` clears, password + clear 400, tampered envelope 409) + append-only `SupplierCredentialReveal` audit rows (`venueId`, `accountId`, `supplierId`, `actorId`, `createdAt`; no password stored).
- New system-only permission `ops.inventory.credentials` (`SUPPLIER ORDERING CREDENTIALS`, under `ops.inventory`, implies `ops.inventory.view` via `completeGrantSet`, excluded from `fullManagerPermissionKeys()`, OWNER-only by default) gates account CRUD, credential metadata fields (URL/username/notes) and audited reveal; list metadata stays visible to `ops.inventory.view`.
- Routes `/api/admin/supplier-accounts` (GET/POST), `/[id]` (PUT/DELETE soft delete), `/[id]/reveal` (POST, `Cache-Control: no-store`, audit inserted before returning, fail-closed); venue-scoped, 403 without the permission, 404 cross-venue/soft-deleted. Pure `lib/supplier-accounts.ts` + `lib/supplier-accounts.server.ts`.
- `SupplierOrderingAccountsPanel` in `SuppliersClient` (masked password, REVEAL/HIDE, COPY USERNAME/PASSWORD via reveal, OPEN PORTAL, `+ ADD ACCOUNT`, `CREDENTIALS HIDDEN — OWNER ACCESS REQUIRED` when `canManage` is false). Supplier delete soft-deletes accounts; accounts/credentials never appear in supplier list/detail/PDF, `/api/worker/deliveries`, worker cards or logs.
- Both tables in `RESTORE_ORDER` after `Supplier` (account, then reveal). `prisma db push` only, no backfill/seed. (Superseded: `RESTORE_ORDER` was later removed by dynamic `pg_constraint` FK ordering in #653/PR #657 — this note and the later `RESTORE_ORDER` mentions below are historical; future tables need no manual order entry.)

## 2026-12-30 - SUPPLIER DELIVERY EXCEPTIONS ON THE CALENDAR (#680 - PR #684)

### Supplier delivery exceptions and calendar overlay (#680 - PR #684)

- Additive `SupplierDeliveryException` (enums `SupplierDeliveryExceptionKind` `NO_DELIVERY|SPECIAL_DELIVERY|CHANGED_TIME`, `SupplierDeliveryExceptionSource` `MANUAL|ICS|PUBLIC_HOLIDAY`; `venueId`, `supplierId`, `date @db.Date`, `timeFrom?`/`timeTo?` `"HH:mm"`, `replacementDate @db.Date?`, `note?` ≤500, timestamps, `deletedAt`; `@@unique([supplierId, date])` spanning soft deletes — create revives in place; indexes `(venueId, date)`, `(supplierId)`; inverse relations on `Venue`/`Supplier`). `prisma db push` only, no backfill.
- Pure `lib/supplier-deliveries.ts` (`resolveSupplierDeliveries` overlay: live exception overrides weekly `deliveryDays` — `NO_DELIVERY` suppresses and emits additive `MOVED_IN` on `replacementDate` unless the destination date has its own `NO_DELIVERY`; `SPECIAL_DELIVERY`/`CHANGED_TIME` use exception window → supplier delivery window → none; public holidays never auto-suppressed; UTC day keys, `getUTCDay()` 0=Sun); server half `lib/supplier-deliveries.server.ts`.
- Routes `GET/POST /api/admin/supplier-delivery-exceptions` (range payload + bulk create, 409 live conflicts), `PUT/DELETE /api/admin/supplier-delivery-exceptions/[id]`, `GET .../holidays` (reads `PublicHoliday`, no payroll grant), `POST .../ics` (preview only, 100 KB cap, 90-day horizon, max 200); mutations use strict `requireScopedVenueId`; guards `ops.inventory.view` / `ops.inventory.edit`.
- `/admin/calendar` optional `SUPPLIER DELIVERIES` overlay (separate fetch; `/api/admin/calendar` payload untouched) with clickable chips → quick modal (`MOVE TO DATE` / `CHANGE TIME` / `NO DELIVERY`) and day-modal `SUPPLIER DELIVERIES` section (`EDIT` / `REMOVE` / `+ SPECIAL DELIVERY`); Ops → Inventory & Stocktake → SUPPLIERS `SupplierDeliveryExceptionsPanel` (add single/multi-date, apply public holidays per supplier, `.ics` paste/upload preview → commit). Worker `/w/calendar` unchanged. Backup restore needs no `RESTORE_ORDER` edit (unlisted fallback after `Venue`/`Supplier`).

## 2026-12-30 - PRIVATE SUPPLIER PORTAL LINK AND DASHBOARD (#681 - PR #685)

### Private supplier portal link and dashboard (#681 - PR #685)

- Additive `Supplier.portalShareTokenHash String? @unique` (sha256 only via `hashApiKey`; raw token returned once), `portalShareEnabled Boolean @default(false)`, `portalShareCreatedAt DateTime?`; `prisma db push` only, no backfill.
- Admin routes `POST/DELETE /api/admin/suppliers/[id]/portal-link` (`ops.inventory.edit`, strict `requireScopedVenueId`, `no-store`, returns one-time `/s/<token>`) and `GET /api/admin/suppliers/[id]/portal-preview` (`ops.inventory.view`).
- Public `GET /api/public/suppliers/[token]` + `/s/[token]` page; shared whitelist in `lib/supplier-portal.ts` / `lib/supplier-portal.server.ts`, rendered by `SupplierPortalDashboard` / `SupplierPortalPanel`.
- Public payload is supplier+venue scoped: contact/rep, terms+schedule, future exceptions (no note/source), SENT/PARTIALLY_RECEIVED/RECEIVED POs (no notes), received deliveries (no H&S temps/verdicts/photos/staff), published shared drop-off guide link/PDF — never supplier notes, credentials/ordering accounts, certificates, or other suppliers/venues; ordering notes/URL shown as non-secret supplier terms.
- Admin supplier payloads expose only derived `portalEnabled`/`portalSharedAt` (hash stripped); 404 for invalid/revoked/disabled/deleted/inactive links; `no-store` everywhere.

## 2026-12-30 - KEG COLLECTION TALLY AND SUPPLIER PICKUPS (#662 - PR #686)

### Keg collection tally, partners and supplier pickups (#662 - PR #686)

- Additive `CollectionPartner`, `CollectionPickup`, `CollectionPickupLine` + `CollectionPickupStatus` enum; `InventoryItem` gains `kegSizeLitres`, `kegBrand`, `collectionPartnerId`; `prisma db push` only, no backfill/seed.
- Pure `lib/keg-tally.ts` (`StockBalance.qty` wins, `openingBalanceQty` fallback; no ledger writes), `lib/collection-pickups.ts` (transitions `REQUESTED → BOOKED|COLLECTED|CANCELLED`, `BOOKED → COLLECTED|CANCELLED`; stamps; line/date parsing; contact resolution), `lib/collection-email.ts` (`Akarana Collection` copy/mailto template with approved venue constants).
- Routes `/api/admin/collection-partners` (+ `/[id]`), `/api/admin/collection-pickups` (+ `/[id]` PATCH actions/edits, DELETE `REQUESTED` only), `/api/admin/keg-tally`; inventory POST/PUT validate keg fields.
- Inventory KEGS tab (`KegCollectionsPanel`) shows tally, pickups and partner manager; item form KEG / COLLECTION block; #661 supplier pickup guide link uses `guideShareLinkForRow` only when the partner guide is live + PUBLISHED + shared. Delete blockers: staff `COLLECTIONS`, inventory `COLLECTION_PICKUP`.
- `RESTORE_ORDER` fixed so `Guide` precedes `Supplier`/`CollectionPartner`, `CollectionPartner` precedes `InventoryItem`/`SupplierItemCode`, then `CollectionPickup`/`CollectionPickupLine`. Marking a pickup `COLLECTED` does not move stock.

## 2026-12-30 - STAFF DIRECTORY CONTACT DETAILS AND CALL LOGGING (#665 - PR #687)

### Staff directory contacts, emergency contacts and call logging (#665 - PR #687)

- Additive `Staff` six nullable contact/emergency columns (`phone`, `contactEmail`, `address`, `emergencyContactName`, `emergencyContactPhone`, `emergencyContactRelationship`); new venue-scoped `StaffCall` (`staffId` = person called, `calledById` = caller) added to `RESTORE_ORDER` after `Staff` and counted by the `CALLS` permanent-delete blocker (`staff-usage`); `prisma db push` only, no backfill.
- Pure `lib/staff-contact.ts` (trim/normalise/validate, `telHref` sanitised to `[0-9+]`) + `lib/staff-calls.ts` / `lib/staff-calls.server.ts`.
- Worker keys split under `worker.team`: `worker.team.view`, `worker.team.contacts` (contact details, emergency contacts, call history) and `worker.team.call` (LOG CALL); each action implies only `view`, neither implies the other; both excluded from floor/kitchen presets and flagged by the new-permission review strip. Admin contact data uses `team.staff.contacts` (read; write also needs `team.staff.edit`), fresh `OWNER` only.
- Admin staff routes guard contacts server-side (stripped from JSON without `team.staff.contacts`; writes 403/422) with `canViewContacts`/`canEditContacts`; `StaffClient`/`StaffEditModal` gain CONTACT DETAILS + EMERGENCY CONTACT blocks; Team staff list search includes contact fields and `ADMIN_ONLY` staff.
- Shared summary adds a CONTACT DETAILS box gated by admin `team.staff.contacts` or worker `worker.team.contacts` (admin summary includes `ADMIN_ONLY`, worker path never does); call history newest first; `canLogCall` worker-only.
- `POST /api/worker/staff-directory/[id]/calls` (`requireWorkerKey(session, 'worker.team.call')`) logs at the session venue with the session caller; target must be operational + in venue scope, not self/`ADMIN_ONLY`; `calledAt` defaults to now and rejects >5 min future; note trimmed ≤500; `StaffSummaryPanel` LOG CALL refreshes the summary.
- Existing roles/profiles do not auto-gain the new keys (fresh seed `OWNER` gets `team.staff.contacts`).

## 2026-12-30 - PRODUCT MODEL (#666 - PRs #688, #689, #690, #691, #694)

### Phase 1 — Serving options with POS code, price and price periods (#666 - PR #688)

- Additive `MenuItemServe.swiftPosId String?` + `price Float?` (GST-incl; null → `MenuItem.price`); new `MenuItemServePricePeriod` (`menuItemServeId` cascade, `label?`, `price`, `dayOfWeek 0–6`, `fromTime`/`toTime` `"HH:mm"`, `toTime` null = end of day, `sortOrder`, timestamps, `@@unique([menuItemServeId, dayOfWeek, fromTime])`, replace-set, no soft delete); `prisma db push` only, no backfill.
- Pure `lib/serve-pricing.ts` (`cleanServePricePeriods`, `effectiveServePrice` → `{ price, source PERIOD|SERVE|PRODUCT, label }`, venue-local input, no clock reads); shared window validator in `lib/menu-availability.ts`.
- `PUT /api/admin/menu-items/[id]/serves` diffs by serve id (id present → update, omitted existing → soft-deleted, no id → create) and accepts `swiftPosId`, `price`, `pricePeriods[]`; `MenuItemServesEditor` adds POS CODE, PRICE, PRICE PERIODS; reference table SERVE summary shows price/periods; `MENUS.md` §2/§6 updated. Display/reference only until #671 promotions sync; consumption adopts in Phase 5.

### Phase 2a — Made products can be stocked and counted (#666 - PR #689)

- Additive `Recipe.stockItemId String? @unique` → `InventoryItem` (reverse `InventoryItem.recipeStock Recipe?`; 1:1 spans soft deletes — revive-or-unlink on reuse/delete); built-in `MADE / PREP` inventory category (`ensureMadePrepCategory`); `prisma db push` only, no backfill.
- Routes `POST/DELETE /api/admin/recipes/[id]/stock-item` (`ops.recipes.edit` + `ops.inventory.create`, strict venue scope): POST creates/reuses/revives a backing `InventoryItem` (name from recipe, `MADE / PREP` default, `unit`/`countingUnitId` from yield unit, opening `totalQty`, optional `costPrice`), requires a `COUNT` yield unit in v1, 409 `THIS RECIPE IS ALREADY STOCKED` when linked to a live item, same-name reuse requires count-compatible unit, clears stale links; DELETE uses `unstockBlockers` (`UNSTOCK_BLOCKING_KINDS` in `lib/inventory-usage.ts` — blocks only live authoring links RECIPE/SERVE/MENU_OPTION/MENU_LINE/PRODUCT_LINK/FLOOR_PLAN_*/SUPPLIER_CODE/FURNITURE_BOM, ignores stocktake/PO/invoice/delivery/price/alias/pickup/task and its own RECIPE_STOCK).
- Recipe DELETE 409 while stocked; recipe PUT rejects non-COUNT yield-unit changes while stocked.
- `GET /api/admin/recipes` includes `stockItem` (category + `stockBalance` + `deletedAt`); Recipes UI shows STOCKED/on-hand (`StockBalance.qty` else `totalQty`), STOCK THIS RECIPE modal, UNSTOCK, blocker labels via `apiErrorText`.
- Drawdown: `explodeRecipeForDrawdown` stops at stocked recipes, draws backing items in yield units, warns short/unknown/mismatch/missing (canonical unit labels); wired into `order-drawdown.server.ts` + `stock-posting.server.ts` previews. `explodeRecipe`/`menu-cogs.server.ts` unchanged for COGS; `findInventoryBlockers` adds `RECIPE_STOCK` (permanent purge counts soft-deleted recipes). No ledger writes; Phase 2b MAKE BATCH waits on #116 P1.

### Phase 3 — Add/remove modifiers tied to the parent product (#666 - PR #690)

- Additive `MenuItemOptionChoice.action String?` (`ADD | REMOVE`, null = ADD; `prisma db push` only, no backfill).
- Pure `lib/menu-options.ts`: `OptionAction`, `normaliseOptionAction`, signed `normalisePriceDelta`/`normaliseSignedPriceDelta` (negative delta allowed for REMOVE only; ADD floors negatives to 0), `formatPriceDelta` renders `-$2.00`; validation requires a component target for REMOVE and rejects negative ADD; `resolveOptionCode(parent, code)` resolves a SwiftPOS code per parent product → `OPTION` (with action/delta) / `AMBIGUOUS` / `PARENT` / `NONE` (single matching choice takes precedence over the parent's own code; duplicates under one parent are AMBIGUOUS, never guessed).
- Drawdown: `loadChoiceDrawdowns` selects `action` live by choice id (no order snapshot schema change) and carries `DrawdownChoice.action`; `choiceDrawdownMap` signs REMOVE negatives; `mergeDrawdown(base, choices, multiplier?, warnings?)` applies ADD pass then REMOVE pass (order-independent), subtracts REMOVE from the parent build clamped at 0, warns `REMOVE_NOT_IN_BUILD` / `REMOVE_CLAMPED`; `stock-posting.server.ts` order preview and `inventory/reconcile` (per-line base from that line's own `explodedIngredients`; payload now includes `warnings`) surface them as `UNRESOLVED_RECIPE` `OPTION — …` warnings; composes with Phase 2a made-stock `explodeRecipeForDrawdown`.
- `lib/order-options.ts` `normaliseOrderOptions` keeps signed snapshot deltas; `toOption` honours the live action.
- `PUT /api/admin/menu-items/[id]/options` persists `action` (`null` for ADD) and validates REMOVE target/negative-delta rules; `GET` returns `action`; old payloads without action still work.
- UI: `MenuItemOptionsEditor` per-choice ADD/REMOVE toggle + signed price delta input (REMOVE→ADD resets negatives to 0); `MenuItemsClient` OPTIONS button on each product row (not shared rows) and selected-product action bar; `OrderOptionPicker` and `EventShareClient` show negative deltas. `MENUS.md` §12 updated.

### Phase 4 — One PRODUCTS page (#666 - PR #691)

- Additive, no schema change. New `GET /api/admin/products` (`ops.inventory.view`, `resolveScopedVenueId` venue scope, optional `?kind=ALL|PURCHASED|MADE|SOLD`) aggregates stock `InventoryItem` (excluding furniture, equipment categories and made-recipe backing items), `Recipe` (build lines one level + sub-recipe target, yield, optional stocked backing item) and `MenuItem` (local + live shared-in via `MenuItemVenue`/PRODUCTS scope, receiving-venue price override; gift-card categories hidden) into `{ venueId, products }`. Each card carries `kind` (`PURCHASED`/`MADE`/`SOLD`), build, used-in (recipe lines, serves, option choices, menus with `legacyStockLine`, products), serves (label, target, `swiftPosId`, `price`, `pricePeriods`), option groups (`action`, signed `priceDelta`, `swiftPosCode`), POS codes, prices/sizes, stock on hand (`StockBalance.qty` else `totalQty`), supplier, keg/collection partner and usage counts. New pure `lib/products.ts`.
- New ops inventory sub-tab `products` (first tab; default stays `inventory`) + read-only `ProductsClient`: ALL/PURCHASED/MADE/SOLD filters, name/POS-code search, inline SERVES/OPTIONS open existing editors, links to MENU ITEMS/RECIPES/INVENTORY; shared products read-only.
- Menu builder hides adding stock items to menus; existing `MenuMenuItem.inventoryItemId` lines stay readable/saved with a `LEGACY STOCK LINE` flag (`MenuBuilder`, `MenuLineEditor`); `MenuItem.variations` untouched. Docs: `NAVIGATION.md`, `MENUS.md`, help `inventory`/`menus`.

### Phase 5 — POS consumption of the new model (#666 - PR #694)

- No schema change. `matchSalesToItems` matches sale codes against `MenuItem.swiftPosId` **and** `MenuItemServe.swiftPosId` (case-insensitive, single ownership registry): a unique serve match carries `serveId`/`serveLabel` and draws only that serve; a product match keeps `serveId: null` and expands every serve; any code claimed by >1 product/serve is ambiguous and reported, never guessed.
- `findDuplicateSwiftPosCodes`/`SalesMatch.duplicates` and menu-links reports (`buildProductLinks` linked/duplicates/orphans + orphan CSV + `SwiftPosMenuLinks` serve badge, no product UNLINK for serve codes) include serve codes; menu-links GET selects live serves.
- `computeSwiftPosConsumption` loads serve `id`/`label`/`swiftPosId`, draws only the matched serve for a serve code, and uses `explodeRecipeForDrawdown` for recipe serves (made-stock backing item drawn in yield units, warnings appended to `errors`); #667 REMOVE/ADD option-code drawdown composes via the shared `loadChoiceDrawdowns` + `choiceDrawdownMap` tally.
- `buildSalesReportPayload` selects serve `id`/`swiftPosId` and narrows `serveSummary` to the matched serve. Docs: `MENUS.md` §2/§3.3/§8/§12, `SOP-SWIFTPOS.md`, help `menus`.

## 2026-12-30 - SWIFTPOS CREATION FLOWS LINK A SERVE AND MODIFIER CODES (#667 - PRs #692, #693)

### SwiftPOS creation flows link a serve (#667 - PR #692)

- No schema change. Pure defaults in `lib/menu-serves.ts` (`defaultMadeServe(recipeId)`, `defaultStockServe(inventoryItemId, uomId)`).
- Batch `POST /api/admin/swiftpos/menu-links/import`: RECIPE → MADE serve; STOCK/RETAIL → 1:1 EACH serve; every applied row resolves the EACH yield unit; `created.serves` counts all serves; RECIPE/STOCK/RETAIL rows include `serveId`; conflict/replay (`CODE_TAKEN`) and all-or-nothing unchanged.
- `POST /api/admin/swiftpos/menu-links/create-recipe` creates the MADE serve in the same tx and returns `serveId`. `POST /api/admin/menu-items` creates a MADE serve in the tx when `swiftPosId` + `recipeId` (plain SwiftPOS/recipe-less and non-SwiftPOS unchanged).
- Docs updated: `SwiftPosImportModal`, `MENUS.md` §8, README, NAVIGATION, help `settings` article, `SOP-SWIFTPOS`.

### SwiftPOS modifier codes, matching, rollup and consumption (#667 - PR #693)

- No schema change. Option codes are product-owned: `MenuItemOptionChoice.swiftPosCode` must be unique across live choices in the venue and must not match any live `MenuItem.swiftPosId`; `PUT /api/admin/menu-items/[id]/options` 400s on duplicates/collisions (app-level; soft deletes ignored; existing duplicates readable until edited). Shared helper `buildOptionCodeOwnership` in `lib/menu-options.ts`.
- SwiftPOS sales rollup (`lib/swiftpos-composition.ts`): ownership-based `ambiguous` (multi-owner or product-code collision → no `attributedQty`/standalone claim, rung + caveat); optional SwiftDOSnet #109 passthrough fields on `SwiftPosSale` (`instruction`, `parentInventoryCode`, `parentLineCounter`); exact `parentInventoryCode` rungs when present.
- KVS (`lib/kvs-prep-totals.ts`): composition map keeps all owners per key (single stays bare, shared keys become arrays; PARENT entries carry `itemId`); `buildKvsCookTotals` resolves shared keys by parent context (`parentDetailId`/`parentLineCounter`/`parentInventoryCode` preferred over preceding-dish), unresolved shared modifiers surface as `ambiguous` unmatched, never guessed; `DocketLine` gains parent fields (`lib/swiftpos-dockets.ts`); `KitchenDocketsClient` shows `· AMBIGUOUS`.
- SwiftPOS consumption (`lib/swiftpos-consumption.server.ts`): no longer serves-only — matched product sales keep the serves path (a parent sale never expands its options); unmatched rows with exactly one live option-choice owner draw via `loadChoiceDrawdowns` + `choiceDrawdownMap` at `sale.qty` (stock/recipe/child targets; composes with #666 Phase 3 REMOVE sign and Phase 2a made stock); ambiguous/multi-owner or product-code-colliding codes are reported in `errors` and not drawn; unattributable instruction rows reported; non-positive net tallies dropped. Product-match precedence kept.
- Docs: `MENUS.md` §8/§12, `SOP-SWIFTPOS.md`, help articles (`inventory`/`menus`/`orders`) updated; README/NAVIGATION had no matching wording.

## 2026-12-30 - SWIFTPOS PROMOTIONS, DISCOUNTS AND HAPPY HOURS IMPORT (#671 - PR #696)

### SwiftPOS promotions import and applied-discount reporting (#671 - PR #696)

- Additive `SwiftPosPromotion` (consumer-venue-scoped; `SwiftPosPromotionSection` enum `PROMOTION | HAPPY_HOUR | DISCOUNT | MIX_MATCH | COMBO | PRICE_LEVEL`, raw vendor `externalId`/`kind`/`detail`/`raw`, unzoned local string dates/times, `@@unique([venueId, section, externalId])`, soft delete) + `SwiftPosPromotionSyncState` (claim lock + last status/error/counts); both restored after `Venue`; `prisma db push` only, no backfill.
- Pure `lib/swiftpos-promotions.ts` (tolerant six-section parser, lifecycle `ACTIVE | UPCOMING | ENDED` on wall-clock strings, `planPromotionSync` create/update/unchanged/deactivate; truncated/malformed never deactivates); `lib/swiftpos-promotions.server.ts` `syncVenuePromotions({ venueId, trigger })` (identity check, claim lock, fetch, plan, upsert transaction reviving soft-deleted in place, stamps state; returns `OK | NOT_AVAILABLE | AUTH_FAILED | FAILED | BUSY`, no vendor writes).
- Vendor `fetchPromotions(connection)` in `lib/swiftpos.server.ts` — `GET /api/promotions` (§5.13), 404 mapped to `NOT_AVAILABLE`.
- Route `GET/POST /api/admin/swiftpos/promotions` (`ops.menus.view` / `ops.menus.edit`, strict venue gate on POST, MANAGER venue-locked, honest 404 copy naming the SwiftDOSnet gap).
- Settings → SWIFT POS → PROMOTIONS panel (`SwiftPosPromotions.tsx`): six tabs, lifecycle chips, last sync/error, REFRESH, ALL VENUES read-only.
- Sales report: `/api/admin/swiftpos/sales/report` sends `?discounts=true` and parses/merges additive `discounts: [{ kind, id, lines, receipts, amount }]` + `promotionPricing` (merged across location calls; null on older builds/restricted subsets) into payload/UI; `SalesReportExplainer` gets DISCOUNTS copy. Totals, reconciliation and stock consumption are unchanged — discount rows never draw stock.
- Docs: `SOP-SWIFTPOS.md`, `MENUS.md` §8, `README.md`, `NAVIGATION.md`, help `sales-reports`.

## 2026-12-30 - PRODUCT MODEL HELP ARTICLE AND FLOWCHART (#670 - PR #697)

### Heavenly Help product model article and flowchart (#670 - PR #697, PR A)

- New `product-model` help article in `apps/web/content/help/articles.ts`: `PRODUCT MODEL & SETUP`, category `OPS`, audience `ADMIN`, `sortOrder: 95`; documents the shipped product model (Purchased / Made / Sold, serving options + price periods, ADD/REMOVE modifiers, menus, consumption, PRODUCTS page, SwiftPOS create/link).
- New image `/help/product-model-flowchart.png` (1800×2860, ~272 KB; exported from the PROPOSED panel of `.agent/product-flowchart-compare.html` at 2x, wording updated to shipped #666/#667/#671 behaviour; source HTML is gitignored).
- Cross-references (plain bold title `PRODUCT MODEL & SETUP`) added in `inventory`, `ops-menu`, `menu-training` and `settings`; `lib/help.test.ts` asserts article metadata, image/alt, key terms and cross-references. No schema/API/seed/permission changes. PR B adds real UI screenshots + captions and closes #670.

## 2026-12-31 - BACKUP RESTORE + BOOT SEED SAFETY (#652–#655 - PRs #657, #700)

### JSON restore timestamps, FK ordering and REPLACE default (#652–#654 - PR #657)

- `POST /api/admin/backup/restore` stays JSON-only (SQL refused 422) and accepts a case-insensitive `mode`: **`replace` (default)** truncates every public dumpable table except `_prisma_migrations` (including tables absent from the backup) and reloads all rows in one transaction with explicit Prisma timeout/`maxWait`; a failure rolls back and clears `restored`/`skipped`/`rowsRestored`/`warnings`; uploads are only written after a successful replace with traversal/reserved-name guards.
- **`merge`** inserts rows by id in FK order, batched 200 rows/statement: `Venue` keeps `ON CONFLICT (id) DO UPDATE` (per-row fallback for duplicate ids in one batch), other tables use bare `ON CONFLICT DO NOTHING`; conflicts are counted per model in `skipped` instead of aborting the table; non-dumpable payload keys are rejected.
- **Timestamps (#652):** restore preserves `createdAt`/`updatedAt`/`deletedAt` from backup rows; a missing NOT NULL timestamp injects `now()` and a missing NOT NULL boolean injects `false` only when the column has no DB default (so `@updatedAt` never becomes NULL on raw INSERTs). `String[]` columns restore as PostgreSQL arrays.
- **FK ordering (#653):** columns/tables come from one `information_schema.columns` query and one `pg_constraint` FK query; tables are ordered from live FK metadata (`RESTORE_ORDER` is removed — cycles or FK-query failure fall back to backup order and are reported in `warnings`). Self-referencing FKs (Venue `shared*VenueId`, `Task.parentTaskId`, …) use a two-phase insert-then-UPDATE (NULL self-FKs, then UPDATE after all rows exist); a non-null self-FK falls back to dependency order with a warning. Future tables need no manual order entry.
- **Response/UI (#654):** response keeps `success`/`type`/`models`/`restored`/`failed`/`uploads` and adds `mode`, `rowsRestored`, `skipped` (`{model, skipped}[]`), `warnings`. Settings → GENERAL → BACKUP & RESTORE has a REPLACE (default) / MERGE selector with destructive confirm copy, sends `mode`, renders per-model `failed` from error responses plus per-model `skipped` and `warnings`, uses a mode-aware success message (no `RE-SEEDING RECOMMENDED` after replace), and always clears loading (including non-JSON error bodies).
- No schema change in PR #657. The updated paragraph is in the Backup/restore section above. A real-Postgres smoke test of `resources/backup-2026-12-29-1604.json` remains a human verification step (DB SQL catalog queries are mocked in unit tests).

### Boot-seed guard after restore (#655 - PR #700)

- Additive `BackupSettings.restoredAt DateTime?` on the global singleton (`id 'global'`), stamped by `POST /api/admin/backup/restore` after every successful `replace` or `merge` restore; failed/rolled-back restores never set it. A marker-write failure only appends a `warnings` entry (`RESTORE MARKER NOT SAVED — BOOT SEED WILL RELY ON DATA CHECKS (…)`) and does not fail a committed restore. `prisma db push` only, no backfill/migration.
- Pure Prisma-free `apps/web/lib/demo-seed-guard.ts`: shared `SEED_STAFF` identities/emails (admin `…0020`, `-00d0-` boh/foh/hs/chef), `findSeedEmailConflicts` (any `Staff` row, including soft-deleted, holding a seed email on another id), `decideDemoSeed` (skip reasons `RESTORED` | `REAL_VENUES` | `SEED_EMAIL_CONFLICT`).
- `packages/db/prisma/seed.ts` calls the guard at the top of `main()` before `cleanupLegacyData()` or any write: on skip it logs one `[seed] skipped: <REASON> — …` line and returns (exit 0) with zero writes; demo staff upserts reuse `SEED_STAFF`. `docker-entrypoint.sh` is unchanged (`db:seed` still runs every boot; `db:seed-help` still runs).
- Skip precedence: `restoredAt` set (`RESTORED`) → any live non-demo venue (`REAL_VENUES`) → seed email conflict (`SEED_EMAIL_CONFLICT`). Clear `BackupSettings.restoredAt` (NULL) to allow demo seeding again on a demo-only DB. Demo seeding is now fresh/demo-only-DB only; `cleanupLegacyData()` no longer runs on real/restored datasets. `BackupSettings` is part of the dump, so a restored backup's old `restoredAt` is overwritten with `now`; `prisma db push --force-reset` clears the table, so the marker is gone and a fresh seed runs. README updated.

## 2027-01-02 - INVENTORY BARCODES + WORKER SCAN LOOKUP (#703 - PR #711)

### Inventory barcodes and worker scan lookup (#703 - PR #711)

- Additive `InventoryItemBarcode` model (`venueId`, `inventoryItemId`, `code String`, optional `label`, timestamps, soft delete; `@@unique([venueId, code])` spanning soft-deleted rows, indexes on item/venue; cascade from `InventoryItem`). Codes are strings end to end: leading zeros preserved, whitespace/control chars stripped, printable ASCII, max 64; a 12-digit numeric UPC-A is normalised to its 13-digit GTIN-13 equivalent (zero-pad), other formats verbatim. Multiple codes per item (optional EACH / CASE label, max 32 chars uppercase) but unique per venue. Pure helpers in `lib/inventory-barcodes.ts`; DB revive/reassign rules in `lib/inventory-barcodes.server.ts` (live on another item in the venue → 409 `BARCODE_IN_USE`; soft-deleted → revive + reassign; same item → label update; never a delete blocker, hard delete cascades).
- Admin: inventory GET includes live `barcodes`; POST accepts `barcodes?: { code, label? }[]` (409 on conflict); PUT replace-set sync (`undefined` untouched, `[]` clears). `InventoryClient` has a BARCODES section (text inputs, never `type=number`).
- Worker permission area `inventory`: `worker.inventory.view` (VIEW INVENTORY ITEMS & BARCODES) and `worker.inventory.edit` (ADD / REMOVE BARCODES & LINK SCANNED CODES), both in `floor-essentials` and `kitchen-crew` presets; both listed in `NEW_WORKER_KEYS` in `access-unification-migration.ts` so the legacy backfill baseline does not grant them (existing profiles gain them via the new-permission review prompt). Worker page `/w/inventory` gated by `worker.inventory.view` → `WorkerInventoryClient` (scan bar, searchable list, product detail, unknown-code state + LINK TO PRODUCT with edit); dashboard INVENTORY tile + gated hamburger entry. `BarcodeScanner` dynamically imports `@zxing/browser` + `@zxing/library` (approved dependencies): live `getUserMedia` scan on a secure context; insecure origin / denied camera / no `mediaDevices` falls back to `<input type="file" accept="image/*" capture="environment">` photo decode + manual entry. The scanner keeps `onDetected` in a ref so parent re-renders do not restart the camera.
- Worker API under `/api/worker/inventory/**` (all `requireWorkerKey`, venue-scoped): `GET /api/worker/inventory` (`?q=`, `{ items, canEdit }`), `GET /api/worker/inventory/[id]`, `GET /api/worker/inventory/lookup?code=` (normalises; known → item; unknown → 404 `{ error: 'NOT FOUND', code }`; soft-deleted barcode/item never resolves), `POST /api/worker/inventory/[id]/barcodes` (edit; 409 `BARCODE_IN_USE`), `DELETE /api/worker/inventory/[id]/barcodes/[barcodeId]` (edit; soft delete). `getInventoryUsageDetail(itemId)` added beside `findInventoryBlockers` in `lib/inventory-usage.server.ts` (recipes, linked menu products, serves direct/recipe with how-to-serve, menus); client types + `summariseInventoryUsage` in `lib/inventory-usage.ts`.
- Deploy: additive `prisma db push` only, no backfill. Out of scope: stocktake/receiving scan flows, printed QR labels, create-product-from-barcode / Open Food Facts (#704), stock ledger, supplier SKUs, admin barcode scanning.

## 2027-01-02 - SUPPLIER INVOICE PDF IMPORT + PACK-SIZE RECEIVING (#710 - PR #713)

### Supplier invoice PDF import + pack-size receiving (#710 - PR #713)

- **PDF extraction:** `pdfjs-dist` must stay in `experimental.serverComponentsExternalPackages` (`next.config.mjs`) because pdf.js loads its fake worker relative to its own module; `lib/pdf-text.server.ts` also imports `pdfjs-dist/legacy/build/pdf.worker.mjs` explicitly and seeds `globalThis.pdfjsWorker`. Routes validate uploads via `lib/pdf-upload.ts` (`%PDF-` magic, 25 MB) and return JSON `400/413/422 { error, detail }` instead of empty 500s; uploads are extracted before any write and the import route writes the file only after template resolution (no orphan on failure/no-template).
- **Template `linePattern`:** `InvoiceTemplateConfig` gains an optional `linePattern` regex for single-space column invoices. Required named groups: `description`, `qty`, `unitPrice`, `lineTotal`; optional `sku`, `unit`. Max 500 chars; `columns` may be omitted when `linePattern` is set. Invalid/overlong saved patterns fall back to column mode with an issue. Header and `lineRegion` anchors now match line starts first (word boundary) then legacy substrings; `GST` skips `GST no.`, `TOTAL` skips `SUB TOTAL`, and trailing `*0*` markers are stripped. Existing column templates work unchanged.
- **Pack sizes / receiving:** new pure `lib/pack-size.ts` (`parsePackSize`, `classifyContainer`, `computePackConversion`) parses `24X330ML`, `6X1L`, `500G`, etc. and normalises plural containers (`BOTTLES`, `CANS`, `CARTONS`, `BOXES`, `CASE n`); `CTN` = MULTI, `BOT`/`EACH` = SINGLE, missing/unknown unit = MULTI assumed. Preview lines add `unit` + `conversion`; invoice preview/detail and the PO receive modal show `PACK / VOLUME` conversions (the detail view hides assumed description-only conversions). PO `[id]` GET includes line `uom` + `inventoryItem` metadata. On PO receive, `DeliveryItem.qty`/`unit` stores the converted item-unit quantity when conversion resolves (e.g. 4 CTN → 31.68 `LITRE` / 96 `EACH`), raw fallback otherwise; `PurchaseOrderLine.receivedQty` stays in ordered units. Worker/manual delivery flows keep raw qty/unit (no pack context).
- **Deploy:** image rebuild only (`next.config.mjs` is build-time); no Prisma schema change or migration.

## 2027-01-02 - WORKER CREATE-FROM-BARCODE + ON-HAND STOCK (#704 - PR #715)

### Worker inventory create-from-barcode and on-hand stock (#704 - PR #715)

- **On-hand stock**: `lib/inventory-stock.ts` (`resolveOnHand`) — live `StockBalance` wins, else `InventoryItem.totalQty` (same rule as RecipesClient). `GET /api/worker/inventory` list items and `GET /api/worker/inventory/[id]` detail include additive `onHand: { qty, unit }`; those selects also read `totalQty`/`stockBalance`. Worker list rows and detail show `ON HAND {qty} {unit}`.
- **Permission**: creating products reuses `worker.inventory.edit` — no new key. Its label is now `ADD PRODUCTS, ADD / REMOVE BARCODES & LINK SCANNED CODES` (registry + test updated; presets unchanged; no new key in `NEW_WORKER_KEYS`). This supersedes the #703 note's label and its “create-product-from-barcode out of scope” line.
- **Routes** (all worker-guarded, Venue = session venue):
  - `POST /api/worker/inventory` (`worker.inventory.edit`) — worker create; accepts only name/categoryId/unit/storageType/totalQty/defaultParLevel/allergyInfo/imageUrls/barcodes (remote image URLs must be http/https, max 2048 chars, max 10; max 10 barcodes; name max 120, unit default EA, storageType AMBIENT|CHILLED|FROZEN; totalQty/defaultParLevel capped at int32 max). Pre-checks `findBarcodeConflicts`, creates item, `syncItemBarcodes`; `BarcodeConflictError` race soft-deletes the fresh item and returns 409 `{ error: 'BARCODE IN USE', code: 'BARCODE_IN_USE', conflicts: [{ code, itemId, itemName }] }`. Returns 201 `{ item: { ...created, barcodes, onHand } }`. Opening `totalQty` writes `totalQty` only (no ledger posting, #116).
  - `GET /api/worker/inventory/categories` (`worker.inventory.edit`) — `ensureBuiltInInventoryCategories(prisma)` then live global built-ins + venue categories, ordered built-ins first then name; returns `{ categories: [{ id, name, tab, isBuiltIn }] }`.
  - `GET /api/worker/inventory/open-food-facts?code=` (`worker.inventory.edit`) — read-only. Invalid code 400; live code already on a live venue item → 409 `{ error: 'BARCODE IN USE', code: 'BARCODE_IN_USE', item: { id, name } }` (no OFF call); else 200 `{ code, status: 'found'|'no_match'|'unavailable', draft, source?: 'open-food-facts' }`.
- **Barcode conflict rule**: `findBarcodeConflicts` / `addBarcodeToItem` in `lib/inventory-barcodes.server.ts` now only treat barcodes on **live** items as conflicts — a live barcode on a soft-deleted item is reassigned/revived like the soft-deleted code path (fixes the dead-end where a worker got a 409 pointing at a deleted product).
- **Open Food Facts**: pure `lib/open-food-facts.ts` (`isLookupableBarcode` = 8/12/13/14 digits only; `parseOpenFoodFactsResponse`; `composeProductName`); server-only `lib/open-food-facts.server.ts` — `GET https://world.openfoodfacts.org/api/v2/product/<code>.json?fields=...`, `User-Agent: HospoOps/1.0 (+APP_URL)`, `Accept: application/json`, `cache: 'no-store'`, `AbortSignal.timeout(6000)`, no API key, no retries; 404/`status:0` → `no_match`, 429/5xx/invalid JSON/network/timeout → `unavailable`; 10-min in-memory cache (max 200 entries) for found/no_match only; non-GTIN skips the network. Never import the server half from a client component.
- **Mapping**: brand (no column) is folded into NAME on save via `composeProductName`; quantity/ingredients/categories are read-only lookup hints; allergens prefill `allergyInfo`; OFF image is stored as a remote URL in `imageUrls` only while KEEP IMAGE is ticked (no download/re-host); lookup never saves — explicit SAVE only.
- **Worker UI**: `components/worker/WorkerInventoryCreateForm.tsx` (manual + scan via existing `BarcodeScanner`; LOOK UP; statuses LOOKING UP / PREFILLED / NO MATCH / LOOKUP UNAVAILABLE; duplicate → `ALREADY LINKED TO <NAME>` + OPEN PRODUCT; success opens new detail). `WorkerInventoryClient.tsx`: `+ CREATE PRODUCT` in list header and `CREATE PRODUCT` on the unknown-code NOT FOUND panel, both hidden without `canEdit` (`worker.inventory.edit`).
- **Tests**: mocked-fetch OFF helper tests, route tests for all new endpoints + updated #703 exact-shape tests for `onHand`, component tests for client/form. No schema change, no migration, no new dependency, no new env var.
- **Out of scope**: admin create-from-barcode UI (helper reusable), stock ledger posting, receiving/stocktake scan flows, image re-hosting, README/NAVIGATION updates (they still describe the pre-#704 label).

## 2027-01-02 - SUPPLIERS MOVED TO OPS INVENTORY HUB (#709 - PR #724)

### Suppliers moved to Ops → Inventory & Stocktake (#709 - PR #724)

- `OPS_SUB_TABS.inventory` adds `{ id: 'suppliers', label: 'SUPPLIERS' }` after INVOICES (before AUTOMATION); `SETTINGS_TABS` drops `suppliers` and `SettingsClient` no longer imports/renders `SuppliersClient`.
- `SuppliersClient` mounts from `OpsClient` for `area=inventory&sub=suppliers`, keeping the ALL VENUES guard (the page-level `VenueScopeNotice` covers it — panel renders only when a venue is selected; no second body banner). Permissions/APIs/venue scoping unchanged; the pre-existing `SuppliersClient` venueId quirk is preserved as a follow-up.
- Shared URL helper `SUPPLIERS_HREF = hubUrl('/admin/ops', 'inventory', 'suppliers')` in `lib/hub-tabs.ts`, used by `SupplierSettingsLink` (component name kept, href updated) and `INVENTORY_BLOCKER_HREF.SUPPLIER_CODE` / `SUPPLIER_ALIAS`. `/admin/suppliers` and `/admin/settings?tab=suppliers` redirect to the new tab via `hubRedirect` (settings redirect runs before the session read, strict string compare on `tab`, `forwardSearch` keeps extra params).
- Docs/help updated in the PR: `NAVIGATION.md` (Settings now 13 tabs; SUPPLIERS under Ops inventory; redirect table), `README.md`, `PLAYBOOK-GUIDE-BUILDER.md`, `apps/web/content/help/articles.ts` (9 references updated; Settings bullet now `UNITS, QR CODES`).

## 2027-01-02 - UNITS OF MEASURE MOVED TO OPS INVENTORY HUB (#718 - PR #726)

### Units of measure moved to Ops → Inventory & Stocktake (#718 - PR #726)

- `OPS_SUB_TABS.inventory` adds `{ id: 'uoms', label: 'UNITS OF MEASURE' }` after PANTRY BIBLE (before STOCKTAKE); `SETTINGS_TABS` drops `uoms` and `SettingsClient` no longer imports/renders `UomsClient`.
- `UomsClient` (file stays at `app/admin/(protected)/uoms/UomsClient.tsx`) mounts from `OpsClient` for `area=inventory&sub=uoms` only when a venue is selected (single page-level `VenueScopeNotice`; no duplicate body banner). Permissions/APIs/venue scoping unchanged; the pre-existing `UomsClient` venueId quirk (unqualified `/api/admin/uoms` fetch reads/writes the session home venue) is preserved as a follow-up.
- Shared URL helper `UOMS_HREF = hubUrl('/admin/ops', 'inventory', 'uoms')` in `lib/hub-tabs.ts` beside `SUPPLIERS_HREF` (used by tests; no app component links to the UOM URL yet). `/admin/uoms` and `/admin/settings?tab=uoms` redirect to the new tab via `hubRedirect` (settings redirect runs before the session read, strict string compare on `tab`, `forwardSearch` keeps extra params).
- Docs/help updated in the PR: `NAVIGATION.md` (Settings now 12 tabs; UNITS OF MEASURE under Ops inventory; redirect table), `README.md` (one-line note under UNITS OF MEASURE), `apps/web/content/help/articles.ts` (2 references updated; Settings bullet now `QR CODES`).

## 2027-01-02 - ADMIN DASHBOARD BLOCK GRID + MOBILE LAYOUT (#707 - PR #728)

### Admin dashboard block grid (#707 - PR #728)

- `apps/web/lib/dashboard-grid.ts` (pure, Prisma-free) owns the block-grid maths (12 desktop / 4 mobile columns, `GRID_ROW_HEIGHT`/`GRID_GAP`, `layoutForView`, `compactItems`, `moveItem`, `resizeItem`, `mergeVisibleItems`, `packItems`, `nextFreeSlot`, `pixelDeltaToCells`) and is unit-tested in `dashboard-grid.test.ts`. Do not add grid/dnd dependencies. `moveItem`/`resolveWithAnchor` removes the anchor, compacts the other items, re-inserts the anchor at its target y (winning same-y ties) then settles; `settleItems` carries a non-decreasing `minY` floor so later items never leapfrog earlier ones — downward drag reorders/swaps, upward moves push colliding items below, dropping into empty space compacts with no gap.
- `Staff.dashboardLayout` JSON is now v2: `{ version: 2, desktop: { items: [{ id, x, y, w, h }], hidden }, mobile: { items, hidden }, settings }` (desktop 12 columns, mobile 4; `settings` stays shared, incl. `swiftposLocations.locations` / legacy `swiftposSales.locations`). `parseDashboardLayout` in `lib/dashboard-widgets.ts` migrates legacy `{ order, hidden, settings }` into the default grid (full → w=12, half → w=6, mobile w=4; per-widget default heights in `WIDGET_DEFAULT_HEIGHTS`), canonicalises `LIVE_FLOOR → LIVE_STAFF`, drops unknown/duplicate ids, appends missing widgets into the first free slot, clamps malformed geometry and falls back to legacy/default on malformed v2. `isDefaultDashboardLayout` compares both views' items + hidden + settings; PUT `/api/admin/dashboard/layout` accepts legacy or v2 and persists canonical v2 (GET returns v2; `DbNull` only for fully default). Default and legacy-migrated layouts pack greedily in registry order (`nextFreeSlot` with a non-decreasing `minY`) so no later widget sits above an earlier one.
- `DashboardClient` uses `CUSTOMIZE` as edit mode: drag/resize handles, overlays, drop placeholder and hide/show chooser (`DESKTOP LAYOUT` / `MOBILE LAYOUT`) only exist in edit mode; the grid is locked otherwise. Breakpoint is `matchMedia('(min-width: 1024px)')` (defaults to desktop for SSR/first paint); edits and hidden state mutate the active view only. `DashboardGrid.tsx` handles pointer drag/resize (mouse + touch, `setPointerCapture`, `touch-action: none` on handles only, pointerId guard + `onLostPointerCapture` cancel, stable DOM order during drag) with keyboard arrow/Shift-arrow fallback and saves on change (PUT); RESET restores default layout for both views + settings. SwiftPOS polling gates read the active view's hidden state, and switching breakpoint refetches any SwiftPOS source that becomes visible. Hidden, grant-unavailable and unconfigured SwiftPOS widgets occupy no grid space. Help article `dashboard` "Customise the layout" and `NAVIGATION.md` `/admin` Overview document the new behaviour. Worker dashboard tiles are out of scope.

## 2027-01-02 - STAFF TABLE READABILITY + BULK EDIT (#708 - PR #730)

### Staff table readability + bulk edit (#708 - PR #730)

- Team → STAFF (`StaffClient`) POSITIONS chips are `text-sm font-semibold uppercase text-white bg-grey-dark` with a 2px position-colour left bar (`GET /api/admin/staff` `STAFF_SELECT` now also returns `positions[].position.colour`); the table uses token-only hover/striping/selection states (`hover:bg-grey-dark`, `odd:bg-grey-dark/40`, `bg-info/15`, `divide-y-2`, `thead bg-grey-dark border-b-2`) and stronger group headers (`bg-grey-dark border-y-2`, accent bar, bold label, count chip) — readable in dark and light themes (never use `bg-black/*` / `bg-white/*` overlays for row states).
- Selection (`StaffClient`): per-row checkbox column + `SELECT ALL STAFF` header + per-group `SELECT GROUP <label>` in grouped mode. Only rows passing `canManageRow` (`activeVenueId && !s.shared && s.venueId === activeVenueId`) are selectable — shared staff disabled, nothing selectable under ALL VENUES; selection is pruned to visible editable rows on search/profile filter/load; bulk batches cap at 50 ids. Bulk bar shows `N SELECTED`, `CLEAR SELECTION`, `BULK EDIT`.
- `StaffBulkEditModal` (new) is a 3-step flow (edit → per-person confirmation → per-person results) with every field defaulting to NO CHANGE. Bulk-editable: Work Profile, per-venue Access Role / Worker Profile (home + shared venues in the selection; applied only where the person belongs, `skippedVenues` reported), Department (hidden when Work Profile = ADMIN_ONLY), Positions add/remove (merged server-side preserving existing rows/rates/hidden pay), Employment Type, Status. Excluded: pay, PIN/password, email/contact, identity, sections, shared venues (`venueIds`). Confirmation warns on skipped venues/missing email/missing PIN; results show `X UPDATED · Y FAILED`; full success closes+clears+reloads; partial failure keeps only failed ids selected.
- API: `POST /api/admin/staff/bulk` (`team.staff.edit`; `requireScopedVenueId` → ALL VENUES 400 `VENUE_REQUIRED`; access-sensitive changes on the batch — work profile change, non-empty access role/profile entries, access-holder status change — also need `team.staff.access`; forbidden fields 422; shape validated before any write). Per-person logic is shared with `PUT /api/admin/staff/[id]` via `lib/staff-update.server.ts` (`updateStaffMember`) so permission/credential/assignment/hidden-pay rules cannot drift; `positionsAdd`/`positionsRemove` are bulk-only (PUT stays full-replace); `fail()` carries `skippedVenues` on post-filter failures. Response `{ ok, applied, failed, results: [{ id, name, ok, error?, skippedVenues? }] }`; each person saved independently; no schema change.
- Docs: `staff-profiles` help article ("Reading the staff table", "Bulk edit staff"), `staff-access-roles` pointer, `NAVIGATION.md` Team → Roster & Pay row.

## 2027-01-02 - MERGE DUPLICATE INVENTORY ITEMS (#705 - PR #732)

### Inventory item merge (#705 - PR #732)

- **Schema (additive, `prisma db push` only, no backfill):** generic `MergeEntityType` enum (`INVENTORY_ITEM`, `RECIPE`, `UNIT_OF_MEASURE`, `MEMBER`) + `RecordMergeEvent` audit table (`venueId`, `entityType`, `masterId`, `masterLabel`, `duplicateIds String[]`, `actorId?`, `actorName?`, `masterBefore Json`, `masterAfter Json`, `duplicates Json`, `moved Json`, `conflicts Json?`, timestamps + soft delete; indexes `(venueId, entityType, createdAt)` and `(masterId)`). No FK to master/losers, mirroring `StaffPurgeEvent`. `Venue.recordMergeEvents` back-relation.
- **Wave 1 scope:** `InventoryItem` only (recipes/UoM/members/customers/staff merges are follow-ups; enum ready).
- **Pure planner** `lib/inventory-merge.ts`: master-default field choices with blank auto-fill, per-field overrides (`{ field: { sourceId } }`), `totalQty` SUM default (`__SUM__`), reference counts, fingerprint (`id + updatedAt`), collision rules, warnings, hard blocks, ordered deletes/repoints/updates and deterministic 3+ duplicate ops. Client-safe.
- **Server** `lib/inventory-merge.server.ts`: loads all references (including soft-deleted rows carrying FKs), previews, and applies in one `$transaction` (timeout 15s): deletes → re-points → updates → master patch → conditional duplicate soft-delete (`where deletedAt: null`, count mismatch → `STALE_PREVIEW` rollback) → `RecordMergeEvent` (`masterLabel` = post-patch name). 409 `STALE_PREVIEW` / `MERGE_BLOCKED`; 422 validation; 404 missing; 409 hidden; 403 cross-venue. Reuses `ops.inventory.edit` + `ops.inventory.delete` (no new key).
- **Collision handling:** barcodes union live codes onto master (soft-deleted codes stay on loser); storage locations/menu links/service suppliers/floor-plan elements/legacy BOM/menu lines/training step links dedupe with master preference; stocktake and collection lines sum quantities (recompute variance); menu serves and recipe lines re-point with duplicate-target warnings; supplier codes prefer the single `isPreferred` row else master; furniture BOM re-points both columns, dedupes pairs and drops self-BOM; chair self-reference cleared; guide step links (`ITEM`) re-point/dedupe; stocked recipe transfers when single, hard-blocks when shared (incl. soft-deleted recipe rows); stock ledger rows (`StockMovement`/`StockBalance`) hard-block.
- **Routes:** `POST /api/admin/inventory/merge/preview`, `POST /api/admin/inventory/merge/apply`; `requireScopedVenueId` (ALL VENUES 400 `VENUE_REQUIRED`), same-venue only.
- **Restore guard:** `POST /api/admin/inventory/[id]/restore` returns 409 `ITEM_MERGED` for duplicates listed in an `INVENTORY_ITEM` merge event — merge is not undoable in-app; the InventoryClient restore panel surfaces the error inline.
- **UI:** `InventoryMergeModal` 4-step wizard (MASTER → FIELDS side-by-side with `KEEP FOR <FIELD>` overrides → CONFIRM conflicts/warnings/hard blocks → DONE) launched from `InventoryClient` INVENTORY list checkboxes + `MERGE (n)` (enabled at 2+) and edit-form `MERGE WITH…` with same-venue duplicate picker. `OpsClient.tsx` untouched.
- **Help:** `inventory` Heavenly Help article documents merging duplicates.
- **Tests:** pure planner, server transaction path, preview/apply route tests (401/403/400/404/409/422/200), modal component tests, InventoryClient launch points, restore guard test. Full local gate `scripts/agent/check.ps1 -Build` passed (1299 files / 14822 tests, build OK).

## 2027-01-02 - SHARED VENUE CLOSED DAYS (#706 - PR #734)

### Venue closed days (#706 - PR #734)

- `VenueClosedDay` is the single venue-level operating closure (`venueId`, `date @db.Date`, `label?`, `affectsTasks/affectsCalendar/affectsRoster/affectsBudget` default true, `createdById?`, `deletedAt?`, `@@unique([venueId, date])` spanning soft-deleted rows so reopen/re-close revives the same row). `BudgetDay.isWorkingDay` is only a synchronised projection written by `lib/closed-days.server.ts` (`saveVenueClosure`, one `$transaction`: upsert/revive or soft-delete closure + sync live-period BudgetDay rows; budget-affected close forces `isWorkingDay=false`, `pinnedAmount=null`, REVENUE zeroed; reopen or budget deselected sets `isWorkingDay=true` — #295 reopen semantics, amounts regenerate next save). Budget period creation (`POST /api/admin/budget`, `sync-breakdowns`) seeds new days from live budget closures.
- Pure rules live in `lib/closed-days.ts` (Prisma-free): areas, `parseClosurePayload`, `isTaskExpectedOnDate` (wraps untouched `isTaskDueOnDate`), `describeClosedDay`, `buildClosedDayImpactCopy`; `lib/closed-days.server.ts` holds loaders (incl. per-venue key maps) and preview impact counts; `lib/closed-days-access.server.ts` reuses existing grants — read: any of `calendar.calendar.view` / `team.roster.view` / `performance.budget.view`; write: any of `calendar.calendar.edit` / `team.roster.edit` / `performance.budget.edit` (no new permission key).
- Routes: `GET/PUT /api/admin/closed-days`, `GET /api/admin/closed-days/preview`, `DELETE /api/admin/closed-days/[id]`. Additive payloads: budget GET `closedDays` + budget PUT optional `closures` (legacy `days[].isWorkingDay` transitions still create/reopen closures); calendar per-day `closedDay` + task-closed `dutiesRequired:false` (single venue only); roster `closedDays` (roster-affected only); worker calendar `closedDays`; worker tasks `closedDay`; dashboard `venueStats[].closedDay`/`closedToday`; overdue and meeting metrics pass per-venue closed task keys into `computeMissedTasks`; followups/meeting-metrics/task-groups skip task-closed dates.
- UI: shared `ClosedDayModal` (budget staged via SAVE/GENERATE; calendar immediate write; budget locked checked from budget), calendar/roster badges, roster soft confirm on shift save (never blocks/deletes shifts; roster-deselected operational days show nothing extra), worker banners/markers. `DashboardClient.tsx`/`lib/dashboard-widgets.ts` untouched (dashboard closed state is server-data only).
- Boot backfill `db:migrate-closed-days` (after `db push`, before seed; idempotent `update: {}` — never overwrites/resurrects existing or soft-deleted rows) maps live `BudgetDay.isWorkingDay=false` to all-areas closures with the budget label. Reporting derives from TASKS + BUDGET; `ServiceException`/`PublicHoliday` intentionally untouched. Help: `closed-days` article. Deploy: additive `prisma db push` + the new boot migration.

## 2027-01-02 - INVOICE MATCHING + CREATE PRODUCT FROM LINE + ALLERGENS (#717 - PR #736)

### Supplier invoice matching + create product (#717 slice 1 - PR #736)

- Invoice preview match control (`InvoiceLineMatchPicker`, `lib/invoice-product-search.ts`): per-line invoice context (SKU, pack hint) and match badge (`MATCHED · SKU/ALIAS/FUZZY`, `MANUAL MATCH`, `UNMATCHED / NEW`, `AMBIGUOUS — PICK AN ITEM`); searchable product picker shows `CATEGORY > ITEM · UNIT · STORAGE`. `SupplierInvoicesClient` now keeps `category`, `storageType`, `unit`, `barcodes` from `/api/admin/inventory`. CONFIRM SKUs / CONFIRM ALIASES unchanged.
- CREATE PRODUCT from an invoice line (`InvoiceCreateProductForm`, pure prefill in `lib/invoice-prefill.ts`): prefilled editable form — description → name with brand folded via `composeProductName`, pack hint/unit from `parsePackSize`, keyword category/storage suggestion, cost price from line unit price **always ex-GST**, barcode only when the supplier SKU is a GTIN (12-digit UPC-A → GTIN-13; non-GTIN like `29208` → blank). Saving links the line immediately in the preview (persisted on COMMIT).
- `POST /api/admin/supplier-invoices/import/create-product`: guards `ops.purchasing.create` **and** `ops.inventory.create` (venue-scoped via `resolvePurchasingVenue`); one transaction creates `InventoryItem` (`totalQty`/`defaultParLevel` 0, `supplierId` invoice supplier) + barcodes via `syncItemBarcodes` (409 `BARCODE_IN_USE` + `conflicts`; barcode helpers accept an optional tx client), upserts `SupplierItemCode` (`purchasePrice` ex-GST) when a SKU exists and `SupplierItemAlias` (`normaliseInvoiceText(description)`, source `IMPORT`). Never changes stock or writes price movements.
- Open Food Facts allergen lookup (never during EXTRACT & PREVIEW; never saves): `GET /api/admin/supplier-invoices/open-food-facts?venueId=&code=|q=&brand=` guarded `ops.purchasing.view`, read-only, `Cache-Control: no-store`. Barcode lookup first when the code is a GTIN; otherwise Search-a-licious name/brand search (`search.openfoodfacts.org`, `page_size=5`) returns candidates the user picks (top hit never auto-applied). `lib/open-food-facts.ts` adds `parseOpenFoodFactsSearchResponse` + `buildAllergenSearchQuery`; `lib/open-food-facts.server.ts` adds `searchOpenFoodFactsByName` (same UA/6 s timeout/`no-store`/10-min cache, found+no_match cached, unavailable not). `lib/allergen-mapping.ts` maps EU tags to the canonical 24-allergen list and keeps unmapped tags as free text in `allergyInfo` (200-char cap). Form auto-looks up a GTIN on open; otherwise `LOOK UP ALLERGENS`; statuses `FOUND ON OPEN FOOD FACTS — CHECK BEFORE SAVING` / `NO MATCH — ENTER ALLERGENS` / `LOOKUP UNAVAILABLE — ENTER ALLERGENS`; every field editable; no-match/unavailable falls back to manual entry.
- Slice 2 (#720): received-invoice view, ordered vs received, `pricesIncludeTax` toggle and local volume linking — not implemented here; no schema change in slice 1.
- Follow-up: #704 worker create form still stores raw OFF allergen tags; optionally reuse `mapOpenFoodFactsAllergens` there. `TREE NUTS`/`NUTS` OFF tags stay free text (not expanded).

## 2027-01-02 - MULTI-LINE INVOICE BLOCKS + HARDENED ANCHORS (#722 - PR #738)

### Supplier invoice templates: blockPattern and anchor hardening (#722 - PR #738)

- `SupplierInvoiceTemplate.config` (`Json`, no schema change) accepts optional `blockPattern`: JS regex source ≤500 chars compiled with `gm`, matched repeatedly over the line-region text (non-blank, non-ignored lines trimmed and joined with `\n`). Required named groups `description`, `qty`, `unitPrice`, `lineTotal`; optional `sku`, `skuLine`, `unit`. If `lineTotal` does not participate in a match it defaults to `round2(qty * unitPrice)`; `supplierSku = sku || skuLine`; `unit` is uppercased. A valid `blockPattern` takes precedence over `linePattern`/`columns`; invalid pattern emits an issue and falls back; valid zero-match emits `blockPattern matched no item blocks` and 0 lines. Parse loop guards zero-length matches and caps at 500 blocks.
- Header/region anchors are punctuation/connector tolerant (`Sub-Total` ↔ `SubTotal`), `firstToken` strips leading ellipsis/colon separator runs, and money header fields prefer a money-like line-start candidate (currency symbol, decimal fraction, thousands grouping) before legacy strict/substring tiers. Word-boundary matching means anchors like `TOTAL` no longer match inside `SUBTOTAL` in the legacy fallback either.
- `lineRegion`: missing `start` is a non-fatal issue (parse from top); missing `end` is an issue and yields 0 lines (`lineRegion.end "<anchor>" not found — no lines parsed`).
- `ignorePatterns` remain case-insensitive substrings; a leading `^` is stripped (no regex support). Avoid broad substrings such as `Asahi` that match product descriptions — use e.g. `Asahi Beverages`.
- Existing stored templates are not auto-upgraded: the live `Asahi Template` V1 (columns-only) still yields 0 lines; re-run LEARN TEMPLATE and save V2 with `blockPattern` and narrow substring `ignorePatterns`.

## 2027-01-03 - EDIT/DELETE COMMITTED SUPPLIER INVOICES (#719 - PR #740)

### Committed supplier invoice edit/delete (#719 - PR #740)

- `GET /api/admin/supplier-invoices/[id]` now returns additive `canEdit`/`canDelete` (from `staffHasPermission` at the resolved venue) and `deliveries[].items { id, itemName, qty, unit, purchaseOrderLineId }`; `SupplierInvoicesClient` shows EDIT/DELETE per flags (view-only unchanged; locked shows disabled EDIT + `LOCKED: <STATUS> — NO EDITS`; DELETE hidden on PAID).
- New `SupplierInvoiceEditModal` edits header (number/dates/currency/notes/linked PO/status) and lines (description, SKU, qty, unit price, matched item, PO line, receipt line; add/remove with undo; live totals; change summary + two-step confirm with dirty-discard on CANCEL/ESC/backdrop; client-side qty>0/price≥0 checks); `uomId` passes through unchanged (#720 owns UOM/pack and `pricesIncludeTax`). Supplier and PDF replacement are not editable (out of scope).
- Pure `lib/invoice-status.ts` centralises derivation/transitions/date/line validation and is shared with `commitSupplierInvoice` (commit behaviour unchanged).
- Rules: `PAID`/`CANCELLED` terminal (PUT 409 `INVOICE_LOCKED`); `APPROVED` edits require `confirmApprovedEdit: true` (else 409 `APPROVED_CONFIRM_REQUIRED`) and demote to the derived `DRAFT/PENDING_MATCH/MATCHED/VARIANCE` unless the same save explicitly transitions to `PAID`/`CANCELLED`; manual transitions limited to `APPROVED`/`PAID`/`CANCELLED` (`DRAFT..VARIANCE → APPROVED|CANCELLED`, `APPROVED → PAID|CANCELLED`, invalid 409 `INVALID_STATUS_TRANSITION`); derived statuses never accepted from clients.
- PUT validates number uniqueness incl. soft-deleted rows (409 with `invoiceId` for live, clear message for deleted; P2002 race mapped to 409), dates (`parseInvoiceDate`), empty/duplicate/unknown lines, description ≤200, qty > 0, unitPrice ≥ 0, `uomId` belongs to the venue or is a built-in (400), inventory item / delivery item / PO line ownership (400; PO change clears stale `purchaseOrderLineId`), re-derives each line `matchStatus` + invoice status/totals server-side, and soft-deletes removed lines; PO change/unlink without `lines` reconciles existing lines (clears stale links, re-derives status). DELETE blocks `PAID`, requires `confirmApproved=true` for `APPROVED`, stays a soft delete (number remains reserved).
- Tests: `lib/invoice-status.test.ts`, `supplier-invoices/[id]/route.test.ts`, `SupplierInvoiceEditModal.test.tsx`, `SupplierInvoicesClient.test.tsx`; commit/import tests unchanged. Help: `purchasing` article gained “Edit or delete a committed invoice”; `NAVIGATION.md` INVOICES updated. No schema change. Audit trail deferred to its own issue.

## 2027-01-03 - RECEIVED-INVOICE VIEW, TAX TOGGLE AND LOCAL VOLUME LINKING (#720 - PR #742)

### Received-invoice view, tax toggle and local volume linking (#720 - PR #742)

- **Additive schema:** `SupplierInvoice.pricesIncludeTax Boolean @default(false)` (`prisma db push` on boot, no migration/backfill). GST stays fixed at 15%: `invoiceTotals(lines, { pricesIncludeTax })` (inclusive: `total = round2(Σ qty×price)`, `subtotal = round2(total/1.15)`, `gst = round2(total − subtotal)` so subtotal + gst === total; exclusive branch unchanged) and new `invoiceLineTax` in `lib/purchasing-api.ts`. Stored `SupplierInvoiceLine.unitPrice`/`lineTotal` remain as printed (gross when inclusive); `InventoryItem.costPrice` and `SupplierItemCode.purchasePrice` stay ex-GST.
- **Flag threading:** commit/import/from-import/apply/verify/change sets accept the flag optionally (default false; `verify` compares only when the key is present so older change sets still pass).
- **API:** `GET /api/admin/supplier-invoices/[id]` returns `pricesIncludeTax`, derived `receivedDate` (latest PO `Delivery.deliveredAt`, invoice deliveries fallback), line `uom`/`inventoryItem`/`purchaseOrderLine`, PO `orderedAt`/`deliveries`; `PUT [id]` accepts `pricesIncludeTax` boolean (400 otherwise), recomputes totals on line changes or flag change (flag-only recomputes from live lines) and its response now also carries `canEdit`/`canDelete`/`receivedDate` parity with GET.
- **Derivation:** qty ordered = PO line `qty` else invoice qty; qty received = PO `receivedQty` when > 0 else invoice qty; variance badge on mismatch; brand shows a dash (no schema source).
- **UI:** new shared `ReceivedInvoiceTable` replaces the committed-invoice detail line list — header (supplier, order no/date, invoice no/date, due date, received date, invoice total), SUBTOTAL/GST/TOTAL, `ITEM COSTS INCLUDE TAX` toggle, columns Code · Description · Brand · Unit · Qty ordered · Qty received · Unit cost · Tax · Total cost, per-line `LOCAL UNIT` select (`/api/admin/uoms`) with `PACK / VOLUME` pack conversion via the new `computePackConversion` `targetUom` override. Toggle/UoM saves PUT `pricesIncludeTax` + every live line (preserving id/SKU/description/qty/unitPrice/matchStatus/PO line/receipt link/uomId) so nothing is soft-deleted; optimistic recompute rolls back with an inline error; controls are disabled on PAID/CANCELLED/APPROVED (hint `APPROVED — USE EDIT TO CONFIRM CHANGES`); `/api/admin/uoms` 403 falls back to read-only unit labels. `SupplierInvoiceEditModal` totals respect `pricesIncludeTax`. PDF viewer `KNOWN_SURFACES` entry moved to `ReceivedInvoiceTable`.
- **Docs:** `purchasing` help article "Received invoice view" + `NAVIGATION.md` INVOICES note.
