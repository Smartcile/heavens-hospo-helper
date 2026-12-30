# HOSPO OPS — Menus, products, serves & consumption

This is the design note for how **menus, products, stock and sales consumption**
fit together — where it is today, where it is going, and the rules we must
enforce. It is a living document; keep it in sync as the build progresses.

> Short version: a **Menu groups products**. Each product carries **one serve
> spec** that says how selling it eats stock. That serve spec *is* the POS link.
> It is authored from the **Menus page**, not a separate mapping screen.

---

## 1 · The five layers (what exists today)

```
① STOCK            what we buy / hold          → InventoryItem
   IVANOV VODKA · LIME JUICE · HAVANA ESPRESSO · KEG - BRB HAZY · SAUV BLANC BOTTLE
        │  ingredients (UOM + qty)
        ▼
② BUILD            how a drink is assembled    → Recipe + RecipeLineItem
   MARGARITA BUILD = 30ml Blanco Tequila + 15ml Triple Sec + Lime + Simple Syrup
        │
        ▼
③ PRODUCT          the thing on the menu       → MenuItem
   "MARGARITA" $21 · recipe=MARGARITA BUILD · description · allergens · image
        │  membership (MenuMenuItem)
        ▼
④ GROUP            the menu                    → Menu (+ MenuMenuItem)
   "AKARANA COCKTAILS" → [Margarita, Espresso Martini, Aperol Spritz…]
        │  row source
        ▼
⑤ REFERENCE        the interactive table       → Guide (PRODUCT_REFERENCE)
   ITEM | PRICE | DESC | GLASSWARE | SERVE | METHOD | …
```

All five already exist. Layer ⑤ now **sources its rows from a Menu** (v1) and each
product carries a **serve spec** — the app's POS item link — that also drives the
table's **SERVE METHOD / SERVE SIZE** columns (both built — see §5). What remains
is the consumption engine that turns exported sales into stock deductions (§5
later).

### What the reference table does today

- Rows can still be hand-added one product at a time (`+ ADD ITEM`), but a table
  can also declare a **source menu** and pull that menu's products in with
  **SYNC FROM MENU**. `GET /api/admin/guides/link-targets` returns the flat
  venue product list (`MENU_ITEM`) **and** each menu with its ordered product ids
  (`MENU: [{ value, label, itemIds }]`).
- `Guide.sourceMenuId` records the source menu (provenance + re-sync). Sync is
  **additive** — `mergeMenuRows` (`lib/reference-table.ts`, pure) appends a row
  per menu item not already present, so hand-added off-menu rows and typed cells
  are never lost. Rows stay plain `GuideTableRow`; the read/render/PDF paths are
  unchanged. `scopedMenuId` (`lib/guides.server.ts`) validates the source on save.
- Each `GuideTableRow` links one `MenuItem` (`menuItemId`) and stores manual
  `cells`. Derived columns (`ReferenceColumn.type === 'MENU_FIELD'`) read live
  from the product: **NAME / PRICE / DESCRIPTION / IMAGE / DIETARY /
  TASTING_NOTES / VINTAGE / HOW_TO_SERVE / EQUIPMENT / BUILD / SIZES**
  (`lib/reference-table.ts`). `lib/reference-table.server.ts` batch-loads them.
- **RECIPE BUILD** (`BUILD`) shows the recipe name then its **direct**
  `RecipeLineItem` lines (`1.5 KILOGRAM BEEF MINCE`), one per line. It is never
  exploded — a sub-recipe stays one line — and a product with no recipe is
  blank. **PRICE BY SIZE** (`SIZES`) shows every `MenuItem.variations` size as
  `GLASS $12.00`, one per line; a product with no sizes is blank (never the base
  price).
- From a **saved menu** the builder header's **REFERENCE TABLE →** opens the
  table whose `Guide.sourceMenuId` matches; with `training.playbook.create` it
  otherwise starts a new `PRODUCT_REFERENCE` guide prefilled with that menu's
  products. Nothing is written until SAVE GUIDE, so the shortcut never
  duplicates a table. A view-only manager (no CREATE) sees the shortcut only
  for a menu that already has a table, and a direct `?menu=` link explains the
  missing table instead of prefilling an editor whose SAVE would 403.

> **Deploy:** `Guide.sourceMenuId` is a nullable column — schema-only, ships via
> `db push` (no migration script).

---

## 2 · The target: one serve spec per product

The problem with a separate "POS links" screen (how Loaded does it) is that the
same relationship — *"this product draws this much from this stock item"* — is
the thing that (a) renders the reference table's SERVE/METHOD columns, (b)
decrements stock when sold, and (c) maps a POS sale back to a product. Doing it
in three places invites drift.

**Unified into one serve spec, owned by the product and authored on the Menus
page (built — `MenuItemServe`, §5; per-serve pricing #666 Phase 1):**

```
Menu ── groups ──► MenuItem (the product)
                       │
                       └── SERVE SPEC
                             • stock item it draws from
                             • qty + UOM            (e.g. 400 mL, or 1 EA)
                             • method               MADE | DRAUGHT | POURED | BOTTLED | WINE | …
                             • recipe link          (when MADE)
                             • POS code             product `MenuItem.swiftPosId` and/or `MenuItemServe.swiftPosId`
                             • own price            optional GST-incl `MenuItemServe.price` (null → MenuItem.price)
                             • price periods        weekly time-based prices (`MenuItemServePricePeriod`)
```

Each serving option can now carry its own SwiftPOS code and price, so one
product can model GLASS / CARAFE / BOTTLE or 400ML / 1.4L without duplicate menu
items, all drawing from the same base stock. A sale matches the product code or
a serve code (#666 Phase 5): a serve-code match draws only that serve, a
product-code match draws every serve. **Price periods**
(`MenuItemServePricePeriod`: `dayOfWeek` 0=Sun..6=Sat, venue-local `fromTime`
"HH:mm", optional `toTime` null = end of day, `price`, optional `label`) are a
weekly happy-hour schedule. They are replaced wholesale with the serve on save
(no soft delete, like `MenuServingWindow`), validated by the shared window rules
in `lib/serve-pricing.ts` (`cleanServePricePeriods`), and resolved by
`effectiveServePrice(serve, periods, dayOfWeek, timeHHmm)` — precedence
`PERIOD → SERVE → PRODUCT`; the caller supplies venue-local day/time (no clock
read inside). They are currently **display/reference metadata only** (the
SwiftPOS feed rings its own prices; importing SwiftPOS promotion/happy-hour
rules from `/api/promotions` is a follow-up, #671).

### Made products can be stocked and counted (#666 Phase 2a, built 2026-12)

A made recipe can become an ordinary stock item through `Recipe.stockItemId
String? @unique` → `InventoryItem` (reverse relation `recipeStock`):

- **Authoring — STOCK THIS RECIPE:** `POST /api/admin/recipes/[id]/stock-item`
  (guards `ops.recipes.edit` + `ops.inventory.create`, strict
  `requireScopedVenueId`). It creates or reuses a backing `InventoryItem` — name
  from the recipe, built-in `MADE / PREP` category by default (a category picker
  may choose a venue or built-in category), `unit` / `countingUnitId` from the
  recipe's yield unit, opening `totalQty`, optional `costPrice` — and links
  `Recipe.stockItemId`. v1 restricts stocked made products to **COUNT (EA)**
  yield units (stocktake counts are whole numbers). Already linked to a live
  item → 409 `THIS RECIPE IS ALREADY STOCKED`. Soft-deleted backing items and
  soft-deleted same-name items are revived in place; a stale link from a
  soft-deleted recipe is cleared before re-linking (`@unique` spans soft-deleted
  rows). `DELETE /api/admin/recipes/[id]/stock-item` unlinks while the item is
  unreferenced elsewhere (409 `IN USE` + blockers otherwise); `DELETE
  /api/admin/recipes/[id]` refuses a stocked recipe (unstock first).
- **Inventory + stocktake:** it is an ordinary `InventoryItem`, so stocktake,
  the ledger, serves, recipe lines and option targets work unchanged.
  `findInventoryBlockers` adds `RECIPE_STOCK` — a live recipe blocks soft-delete,
  and a permanent purge also counts soft-deleted recipes because the FK still
  exists. The Recipes page shows a STOCKED badge, backing-item link and on-hand
  (`StockBalance.qty` when present, else `totalQty`).
- **Drawdown vs COGS:** `explodeRecipeForDrawdown` (`lib/inventory-engine.ts`)
  stops at a stocked recipe (top-level or child) and draws its backing stock
  item in yield units, warning on a short or unknown on-hand balance and never
  silently exploding the ingredients. The order/stock previews
  (`lib/order-drawdown.server.ts`, `lib/stock-posting.server.ts`) use it.
  `explodeRecipe` is unchanged for COGS (standard cost still sums ingredients;
  `lib/menu-cogs.server.ts`). Drawdown is compute-only — no
  `StockMovement`/`StockBalance` writes until MAKE BATCH (#116 P1, Phase 2b).
  SwiftPOS consumption uses `explodeRecipeForDrawdown` too (#666 Phase 5), and
  reports its made-stock warnings in `consumption.errors`.

### One PRODUCTS page (#666 Phase 4, built 2026-12)

`Ops → Inventory & Stocktake → PRODUCTS` is the read-only single catalogue
across the three product kinds:

- **PURCHASED** — a live stock `InventoryItem` that is not furniture/equipment
  and not a made recipe's backing stock item.
- **MADE** — a live `Recipe` (with its optional stocked backing item — see
  Phase 2a above).
- **SOLD** — a live `MenuItem`, local or shared in from another venue via
  `MenuItemVenue` (receiving-venue price override applied; shared products
  show `SHARED FROM <venue>` and stay read-only). Gift-card categories are
  hidden (same rule as the menu-items list).

`GET /api/admin/products` (guard `ops.inventory.view`, `resolveScopedVenueId`
venue scope, optional `?kind=ALL|PURCHASED|MADE|SOLD`) aggregates stock items,
recipes and menu items in a few batched queries and returns
`{ venueId, products }`. Each `ProductCard` carries build (recipe lines one
level + `childRecipe` sub-recipe target), used-in (recipe lines, serves,
option choices, menus — legacy stock menu lines are flagged `legacyStockLine`
— and products), serves (label, target, `swiftPosId`, `price`,
`pricePeriods`), option groups (choices with `action` ADD/REMOVE, signed
`priceDelta`, `swiftPosCode`), POS codes (product + serves + choices),
prices/sizes, stock on hand (`StockBalance.qty` when a live row exists, else
`totalQty`), supplier, keg/collection partner, and usage counts. The page
filters ALL / PURCHASED / MADE / SOLD and searches name + POS codes; inline
SERVES / OPTIONS buttons open the existing `MenuItemServesEditor` /
`MenuItemOptionsEditor` modals and links jump to the MENU ITEMS / RECIPES /
INVENTORY tabs. Read-only v1 — no schema change.

**Menus — stock lines are legacy:** the menu builder's ADD PRODUCT search no
longer lists stock items (`MenuBuilder`), and an existing `MenuMenuItem`
`inventoryItemId` line stays readable and editable with a `LEGACY STOCK LINE`
flag (`MenuBuilder`, `MenuLineEditor`). No schema drop, no data migration —
new drinks should be a MENU ITEM with serving options (POS code + price per
serve) instead.

### Consumption vs serve — the terminology

- **Serve spec** = *how a sold item maps to stock* (the input).
- **Consumption** = *the stock deduction event* (the output: sale → stock down).

They are two sides of one coin. The POS/sales feed supplies the **sale**; Hospo
Ops owns the **serve**, and therefore the consumption.

```
POS sale (from the SQL export)        SERVED AS              CONSUMES
  "Margarita  × 3"          ──────►  recipe MARGARITA  ──────►  90ml tequila, 45ml triple sec…
  "RAY C Beer × 2 (400ml)"  ──────►  DRAUGHT 400ml     ──────►  800ml from the keg
  "Heineken   × 1"          ──────►  BOTTLED (1 EA)    ──────►  1 bottle
```

### Consumption types (drives the extra fields + the table columns)

| Type | Examples | Carries |
|---|---|---|
| **MADE** | Margarita, Latte, Smoothie, Iced Coffee | a linked `Recipe` |
| **DRAUGHT** | Tap Beer 400ml / 1.4L | serve size(s) + keg stock item |
| **POURED** | Spirits / Liqueurs 30ml | serve size + bottle stock item |
| **BOTTLED / CANNED** | Heineken 330ml, Coke | serve size (1 EA) + unit stock item |
| **WINE** | Glass / Carafe / Bottle | sizes + bottle stock item |
| **WATER / SOFT** | Voyage Water, Peach Iced Tea | product + sizes |

---

## 3 · The rules we must enforce (the "logic")

Loaded's recipe editor lets you pick **any** unit for any line (a "Keg" of juice)
with no validation. Ours must not. Our engine is already smarter — it just isn't
gated at author time.

### 3.1 UOM kind must match — ✅ enforced

`UomKind = VOLUME (mL) | MASS (g) | COUNT (ea)` (`lib/unit-convert.ts`).

- A recipe/ingredient line may only use a UOM whose kind the target allows — its
  own kind plus any bridge: density (`densityGramsPerMl`) reaches VOLUME↔MASS, a
  unit weight (`weightPerUnitGrams`) reaches COUNT↔MASS.
- `allowedKinds` / `uomsForItem` (pure) drive the editor's unit dropdowns
  (`RecipesClient.tsx`), and the recipe **POST/PUT routes reject** an incompatible
  line server-side (`lib/recipe-line-kinds.server.ts`) — so it can't be bypassed
  from any path.

### 3.2 A serve may not exceed / contradict its stock item

| Stock item | Kind | Legal serve | Illegal serve |
|---|---|---|---|
| Heineken 330ml bottle | COUNT (1 EA) | "1 bottle" | "1 cup" (VOLUME) → blocked |
| Keg — RAYC | VOLUME (e.g. 50,000 mL) | 400 mL / 1,400 mL | "1 EA" → blocked |
| Gin bottle (1 L) | VOLUME (1,000 mL) | 30 mL | "1 EA" → blocked |
| Flour | MASS (g) | 1 CUP *if* density set | 1 CUP with no density → flagged |

So the serve-size control must only offer UOMs **of the same kind** as the stock
item. Related field already present: `InventoryItem.yieldPercentage` (pour loss:
foam/head/spill a keg or bottle doesn't yield 100%).

### 3.3 POS id on the product and serves — ✅ built

`MenuItem.swiftPosId` holds the product's SwiftPOS `Inventory_Code`, and
`MenuItemServe.swiftPosId` (optional, #666 Phase 1) holds a serving option's own
code — both map a sold POS line to stock (#666 Phase 5: a serve-code match draws
only that serve; a product-code match draws all its serves). `Venue.swiftPosBaseUrl`
holds the SwiftDOSnet base URL. See §8.

---

## 4 · What to copy from Loaded, and what not to

Seen in the Loaded knowledge-base screens:

| Loaded screen | Keep | Avoid |
|---|---|---|
| **Manage Stock Items** (grouped, Default Supplier / Count By / Order By / Forecast+LIVE) | grouping + count/order UOM + live price — we already have this shape | — |
| **Item modal — Supplier Codes** (several suppliers, "Default For Supplier") | multi-supplier per item — we have `SupplierItemCode` + `InventoryItem.alternativeSupplierIds` | hiding suppliers behind a single "default" |
| **Recipe editor** (Qty \| Unit \| Description, any unit) | the simple row shape | letting any unit through — enforce §3.1 |
| **Manage POS Item Links** (POS Item → Stock Item + Qty, COGS) | the *relationship* it captures | a separate mapping page — do it from the Menus page via the serve spec |

---

## 5 · Build order

### v1 — Reference table from a Menu — ✅ BUILT

1. ✅ A `PRODUCT_REFERENCE` guide declares a **source menu** (`Guide.sourceMenuId`)
   and pulls its products in with **SYNC FROM MENU**. Hand-added off-menu rows
   are kept.
2. ✅ `link-targets` returns `MENU` (each menu + its ordered product ids) and the
   flat `MENU_ITEM` list. `mergeMenuRows` does the additive merge; the editor
   persists the source on save.
3. ✅ Remaining derived column sources: **RECIPE BUILD** (the recipe name + its
   direct `RecipeLineItem` lines) and **PRICE BY SIZE** (Glass / Carafe / Bottle)
   from `MenuItem.variations` — one column each, both default columns.
4. ✅ Surface from the **Menus page** as an entry point: **REFERENCE TABLE →**
   on a saved menu (opens the matching table, else a prefilled new one).

### Serve spec — the app's POS item link — ✅ BUILT

5. ✅ **`MenuItemServe`** (method + qty + unit + one linked stock item **or**
   recipe), authored on the **Menus page** (each menu item's **SERVES** button →
   `MenuItemServesEditor`). One product can carry several serves (tap beer
   400ML / 1.4L, wine GLASS / CARAFE / BOTTLE). API
   `GET/PUT /api/admin/menu-items/[id]/serves` (replaces the set) **enforces the
   unit-kind rule server-side** — a pour whose unit kind differs from the stock
   item's is rejected (the bottle-as-a-cup guard). Pure `lib/menu-serves.ts`.
6. ✅ The reference table gained **SERVE METHOD** + **SERVE SIZE** derived columns
   (`ReferenceColumnType` `METHOD` / `SERVE`), read from the product's serves by
   `reference-table.server.ts` `loadMenuItemIndex`; `link-targets` returns the
   full product + serve summary for the editor.
7. ✅ `MenuItem.swiftPosId` (the SwiftPOS `Inventory_Code`) so POS sales map to a
   product, plus `Venue.swiftPosBaseUrl` — see §8.
8. ✅ Hard-gated the **UOM kind** in the **recipe editor** too (§3.1) — the unit
   dropdowns now offer only dimensions the ingredient allows (`allowedKinds` /
   `uomsForItem`), and the recipe POST/PUT routes reject an incompatible line
   (`lib/recipe-line-kinds.server.ts`). The "recipes allow anything" gap is closed.

### Next — consumption (see §8)

9. ✅ Ingest SwiftPOS sales from **SwiftDOSnet** (§8) → match `swiftPosId` → explode
   each serve (recipe or pour) → reconcile against on-hand
   (`lib/swiftpos-consumption.server.ts`; `lib/inventory-engine.ts` + the existing
   `/api/admin/inventory/reconcile` do the same for Woo orders). **Built** — the
   Settings → SWIFT POS tab runs it; auto-deduct is pending (Phase 0 of #116
   ships a read-only ledger preview — see §8).

---

## 6 · Open decisions

- **Where the serve spec lives:** on the product (one truth everywhere) vs.
  per-menu (happy-hour/promo sizes). Recommendation: **on the product** — POS
  sales are attributed to products, not menus, so per-menu serves would make
  consumption ambiguous. Menus handle *pricing*, not *consumption*.
- **Per-variation prices** in the reference table (wine Glass/Carafe/Bottle):
  **resolved** — one **PRICE BY SIZE** column reading `MenuItem.variations`
  live (one line per size), because size labels differ per product and would
  leave per-size columns blank on most rows.
- **Happy-hour / time-based prices:** modelled per serve as
  `MenuItemServePricePeriod` with a serve-level `price` fallback (#666 Phase 1).
  The schedule is authored on the serve (and can be shown in the reference
  table's SERVE column); it does **not** drive checkout/POS/receipts. SwiftPOS
  is the source of truth for its happy-hour rules — syncing
  `/api/promotions` price rules into the periods (raw vendor ids/days/prices)
  is the planned follow-up (#671) rather than making the local schedule the
  source of truth.

## 7 · Worked example — Akarana Beverage Menu

Source: `mock_data/Beverage Menu.pdf`. Groups to create as menus: TAP BEER,
BOTTLE BEER, SPIRITS, LIQUEURS, COFFEE, TEA, SMOOTHIES, SOFT DRINKS, JUICES,
WINE (by varietal), COCKTAILS, MOCKTAILS.

```
MENU: BEVERAGE — TAP BEER
┌────────────────────────┬───────┬───────┬──────────┬──────────┐
│ ITEM (product)         │ 400ML │ 1.4L  │ METHOD   │ STOCK    │
├────────────────────────┼───────┼───────┼──────────┼──────────┤
│ Asahi 5%               │ 16.50 │ 56.00 │ DRAUGHT  │ KEG-ASAHI│
│ Sawmill Pilsner 4.8%   │ 16.00 │ 52.00 │ DRAUGHT  │ KEG-PILS │
└────────────────────────┴───────┴───────┴──────────┴──────────┘

MENU: BEVERAGE — COCKTAILS
┌──────────────────┬──────┬──────────────────────────────┬──────────────┐
│ ITEM             │PRICE │ BUILD (from recipe)          │ GLASSWARE    │
├──────────────────┼──────┼──────────────────────────────┼──────────────┤
│ Margarita        │ 21   │ Blanco Tequila, Triple Sec,  │ Coupe        │
│                  │      │ Lime, Simple Syrup           │              │
│ Espresso Martini │ 21   │ Vodka, Espresso, Crème de    │ Martini      │
│                  │      │ Cacao, Caramel               │              │
└──────────────────┴──────┴──────────────────────────────┴──────────────┘
```

---

## 8 · SwiftPOS sales → consumption (via SwiftDOSnet)

The POS feed comes from **SwiftDOSnet** — a separate service that mirrors SwiftPOS
(MS SQL) into a Postgres warehouse (`raw` schema) and serves it over a local HTTP
API. **HOSPO OPS is the client**; it never touches SwiftPOS directly.

### The contract

One call gives per-product sales for an inclusive date range:

```
GET {SWIFTDOSNET}/api/analytics/sales?groupBy=product&from=YYYY-MM-DD&to=YYYY-MM-DD
→ { groupBy, rows: [{ Key, Label, Gross, Net, Gst, Receipts, Qty, Avg }], totals }
```

- `Key`   = SwiftPOS `Inventory_Code` (`EJItemsTable.InventoryCode` = `ProductTable.Inventory_Code`)
- `Label` = product description (from `ProductTable`)
- `Qty`   = quantity sold. SwiftDOSnet already excludes voids, `Qty = 0` lines,
  `Ø%` system lines and modifier print-groups (0 / 20) — so a row is a real sale.

### The mapping

```
POS sale line ── InventoryCode ──► MenuItem.swiftPosId ──────► every serve ──► stock drawdown
                               └─► MenuItemServe.swiftPosId ──► that serve ──► stock drawdown
```

- `MenuItem.swiftPosId` holds the product's SwiftPOS code and
  `MenuItemServe.swiftPosId` (#666 Phase 1) a serve's own code; `Venue.swiftPosBaseUrl`
  holds the SwiftDOSnet base URL. A sale with no matching product or serve is the
  **mapping gap** to fix (set a `swiftPosId`). A code carried by more than one
  product/serve is **ambiguous** and reported — never guessed.

### Built

- `lib/swiftpos.ts` (pure): `parseSalesReport` + `matchSalesToItems`
  (case-insensitive code match against `MenuItem.swiftPosId` **and**
  `MenuItemServe.swiftPosId`; a serve match carries `serveId`/`serveLabel`, a
  product match leaves `serveId` null; returns matched + unmatched + totals, and
  reports duplicate local codes across products/serves as `duplicates` +
  `ambiguous` sales rather than silently picking one) + `salesDateRangeError`
  (`YYYY-MM-DD`, `from <= to`).
- `lib/swiftpos.server.ts`: `fetchProductSales(baseUrl, from, to)`.
- `lib/swiftpos-consumption.server.ts` `computeSwiftPosConsumption` — the
  **stock drawdown**: for each matched sale, a **serve-code match draws only
  that serve**; a **product-code match expands every serve** (`serve.qty ×
  soldQty`). MADE → `explodeRecipeForDrawdown` (a stocked made recipe draws its
  backing stock item in yield units and adds short/unknown on-hand warnings to
  `errors` instead of exploding); POURED / DRAUGHT / BOTTLED / WINE → the linked
  stock item, via `canonicalQty` in `lib/unit-convert.ts`, using the same
  grams-when-bridged rule as the recipe engine) and reconcile against on-hand.
  A duplicate code across products/serves is reported in `errors` and never
  drawn. A matched parent sale never expands the parent product's option groups
  (no double draw). Since #667, an **unmatched** sale row whose code is owned
  by exactly one live option choice draws that choice through the shared
  `loadChoiceDrawdowns` + `choiceDrawdownMap` helpers (multiplier = sold qty;
  stock, recipe and child-product targets compose with local orders, including
  signed REMOVE choices). Precedence: an exact product/serve match keeps its
  drawdown path; a code shared by `>1` choice or colliding with a product code
  is reported in `errors` and never guessed/drawn. Print-group 0/20 instruction
  rows that the aggregate feed cannot attribute are reported only. SwiftDOSnet
  #109 line fields (`parentInventoryCode` / `parentLineCounter` / `instruction`)
  are passed through and preferred when the feed exposes them (the
  product-grouped aggregate feed normally omits them). The set-menu rollup lives
  in `lib/swiftpos-composition.ts` (§12).
- `GET /api/admin/swiftpos/sales?from=&to=` (guard `ops.inventory.view`, MANAGER
  scoped): pulls + matches; add `&drawdown=1` to also get the drawdown +
  per-item variance + any expansion errors.

### Built (UI)

- **Settings → SWIFT POS** tab (`components/admin/SwiftPosSalesClient.tsx`,
  added to `SETTINGS_TABS`): set the SwiftDOSnet base URL (saved via
  `PUT /api/admin/venues/[id]` `swiftPosBaseUrl`), pick a date range, and **RUN**
  the pull. Shows the sold/matched products, the **unmatched mapping gaps**, and
  the **stock drawdown** vs on-hand (negative variance in red) + expansion
  problems. Read-only. The set-menu rollup (#461) adds **SET MENU / COMPOSITION**
  under the matched sales when composition choices exist (§12).

### Built (staff sync, 2026-10-22; PIN-on-link 2026-10-29; automation #311 2026-12)

- **Settings → SWIFT POS → STAFF SYNC** (`SwiftPosStaffSync`): pulls clerks from
  SwiftDOSnet `GET /api/lookups` and links them to `Staff.swiftPosId`. Each clerk
  is LINKED (exact code), SUGGESTED or NEW.
- **Suggestion ladder:** EMAIL (HIGH) → EMPLOYEE NUMBER (HIGH, only when the
  vendor lookup supplies one) → EXACT NAME (MEDIUM). Only active, unlinked staff
  are suggested; ambiguity is reported (`AMBIGUOUS — n STAFF MATCH`) rather than
  guessed, and one staff member is suggested to only one clerk. `Staff` gained an
  optional `employeeNumber` column (exposed in the staff form STAFF SYNC IDS),
  never auto-filled from a clerk list.
- **Runs + audit:** `SwiftPosStaffSyncRun` persists each refresh (MANUAL/CRON,
  OK/FAILED, clerk/new/renamed/missing counts, the last OK clerk snapshot and
  the diff). The first OK run saves the baseline; a failed run never wipes it.
  The internal cron runs a clerk snapshot daily at 07:00 (venue-local day
  dedupe) and **never links, creates or unlinks staff**. `SwiftPosStaffLinkEvent`
  audits every manual LINK/UNLINK/CREATE (actor, before/after, `pinSet` and the
  plain-English warning — never a PIN hash).
- **Bulk link:** `LINK ALL SUGGESTED (n)` confirms the pair list + a PIN
  forecast, then posts `clerkIds` (cap 20). The server re-resolves suggestions
  from a fresh lookup, so stale/ambiguous/already-linked rows are skipped and
  reported instead of linking the wrong person.
- LINK/UNLINK update the staff row; CREATE makes a floor `STAFF` profile using
  the clerk number as the 1–4 digit worker PIN (bcrypt-hashed, collision-checked
  at the venue). LINK also sets the PIN from the clerk id (or the typed override)
  when the staff has **no** PIN; an existing PIN is never overwritten — the
  response reports `PIN ALREADY SET FROM CLERK ID` / `EXISTING PIN KEPT`, and a
  PIN clash links without changing it. A clerk missing from the feed is never
  auto-unlinked. Pure rules in `lib/swiftpos-staff.ts` (`parseClerks`,
  `splitClerkName`, `buildClerkRows`, `diffClerks`, `planBulkLinkPairs`,
  `forecastLinkPin`, `validClerkPin`); server half in
  `lib/swiftpos-staff.server.ts`.
- Routes: `GET /api/admin/swiftpos/staff` (`team.staff.view`; adds `hasPin`,
  `lastRun`, `runs`, `recentEvents`), `POST /api/admin/swiftpos/staff`
  (`team.staff.view` for REFRESH, `team.staff.edit` for LINK/UNLINK/BULK_LINK,
  `team.staff.create` for CREATE) and `GET/POST /api/cron/swiftpos-staff`
  (`CRON_SECRET`, `?force=1`). Server-side only — SwiftDOSnet is never called
  from the browser.

### Built (menu-item linking, 2026-10-27; bulk linking #309, 2026-12)

- **Settings → SWIFT POS → MENU LINKS** (`SwiftPosMenuLinks`): every SwiftPOS
  product grouped by its POS category (collapsible), search + category filter,
  linked/unlinked counts, and LINK/UNLINK per row. Orphan codes (local codes
  missing from the POS master) and duplicate codes (one code on several local
  products/serves — neither `swiftPosId` is unique) are surfaced, never silently
  resolved. Reports include **serve codes** (`MenuItemServe.swiftPosId`, #666
  Phase 5): a serve-coded row shows the serve and its label (the serve code is
  edited on the product's serving options, not through the product LINK/UNLINK
  control).
- **Bulk link + reports (#309)**: `BULK LINK` opens `SwiftPosBulkLinkModal` —
  unlinked POS rows with a search, one local-product picker per row,
  `SUGGEST MATCHES` (exact code-as-name → exact description → Jaccard ≥ 0.5 /
  Levenshtein ≥ 0.75; ambiguous ties are left blank and never preselected;
  orphan-coded relinks only when the catalogue is complete), a live
  `N READY · M REPLACE · K CONFLICT` preview and APPLY gated on zero conflicts.
  The main row picker also preselects a non-ambiguous suggestion with a
  `SUGGESTED` hint (still one explicit LINK click). The
  `UNMATCHED SWIFT POS PRODUCTS (n)` report and the `ORPHAN CODES` box each have
  a `⬇ CSV` export (client-side; orphan CSV is disabled when the catalogue is
  truncated).
- `lib/swiftpos-products.ts` (pure): exported `codeKey`; `parseProducts` (paged
  envelope `{ rows, hasMore, total }`, camel/Pascal, short flags),
  `buildProductLinks` (case-insensitive, linked/unlinked/orphans/duplicates —
  including `MenuItemServe.swiftPosId` serve codes) and `groupProductsByCategory`.
  7 tests.
- `lib/swiftpos-link-planner.ts` (pure, client-safe): `codeKey` (re-exported
  single source), `findCodeHolder` / `codeConflictMessage`, `planBulkLinks`
  (`READY | REPLACE | NOOP | CONFLICT` + `CODE_TAKEN` / `CODE_REPEATED` /
  `ITEM_REPEATED` / `UNKNOWN_ITEM` / `BLANK_CODE`), `suggestProductLinks`,
  `unmatchedProductsCsv`, `orphanCodesCsv`, `menuLinkCsvFilename` and
  `MAX_BULK_LINKS = 200`. Reused by the bulk route and product import (#379).
- `fetchProducts(baseUrl)` pages `/api/products` at 100/page up to 2,000 rows
  and reports `truncated`; the fetch helper surfaces SwiftDOSnet problem
  `title`/`detail` text.
- Routes: `GET /api/admin/swiftpos/menu-links` (`ops.menus.view`) and `PUT`
  (`ops.menus.edit`). PUT writes `MenuItem.swiftPosId` only (no Woo push) and
  409s when another local product already holds the code (same shared conflict
  helper/message as bulk). `POST /api/admin/swiftpos/menu-links/bulk`
  (`ops.menus.edit`, MANAGER active-venue locked) accepts
  `{ venueId?, pairs: [{ menuItemId, inventoryCode }] }`: 422 on malformed /
  empty / blank / > 200 pairs, 409 `CODE CONFLICT` with every conflict (unknown
  or foreign ids included as `UNKNOWN_ITEM`) and **zero writes**, otherwise one
  transaction writing only `MenuItem.swiftPosId` (`updateMany` per READY/REPLACE
  row; NOOP skipped; a row that vanished mid-flight is reported `skipped`).
  Returns `{ ok, applied, replaced, noop, skipped }`. Bulk is local-only — no
  SwiftDOSnet call and no Woo push. `swiftPosId` stays non-unique (no schema
  change): concurrent writers can still create a duplicate, and the DUPLICATE
  report is the safety net. The product-info popup on a menu line also edits the
  code through the same single PUT route.

### Built (import from SwiftPOS, 2026-12 — #379)

- **Settings → SWIFT POS → MENU LINKS → `IMPORT`** (`SwiftPosImportModal`):
  opens for the unlinked SwiftPOS rows matching the screen's current search +
  category filters. Tick rows and pick **CREATE RECIPE** or **CREATE STOCK
  ITEM** per row (or `ALL RECIPES` / `ALL STOCK ITEMS`); discontinued products
  are hidden behind a `SHOW DISCONTINUED` toggle, and `active === false` shows
  an `INACTIVE` warning chip. Both stay selectable with a warning and are never
  server-blocked. Preview shows the proposed UPPERCASE local name, live
  `N READY · M CONFLICT` counts, conflict messages (with a `LINK IT INSTEAD`
  hint when a local product already has the name), and disables APPLY while
  any row conflicts or a required inventory category is missing. A 409 lists
  the server conflicts inline; success toasts + reloads.
- **What each row creates (#667 — every target links a serve):**
  - **CREATE RECIPE** — `Recipe { venueId, name, yieldQty: 1, yieldUnitId: EACH,
    instructions: null, prepTime: null }` (no lines) + `MenuItem { venueId,
    name, price, recipeId, swiftPosId = inventoryCode, wooProductId: null }` +
    a MADE `MenuItemServe` (`lib/menu-serves.ts` `defaultMadeServe`: `method:
    'MADE'`, `recipeId`, `qty: 1`, `uomId: null`, `label: null`, `sortOrder:
    0`) so a POS sale consumes the recipe.
  - **CREATE STOCK ITEM** — `InventoryItem { venueId, name, categoryId, unit:
    'EA', defaultParLevel: 0, totalQty: 0 }` + `MenuItem { venueId, name, price,
    recipeId: null, swiftPosId = inventoryCode, wooProductId: null }` + a 1:1
    EACH `MenuItemServe` (`defaultStockServe`: `method: 'OTHER'`,
    `inventoryItemId`, `qty: 1`, `uomId` EACH from `resolveYieldUnit`,
    `label: null`, `sortOrder: 0`) so a sale draws the stock item. No
    `MenuItemInventoryItem`, menu membership, Woo push or notice is created.
  - **RETAIL** — unchanged: `InventoryItem` + recipe-less `MenuItem` + a 1:1
    EACH `MenuItemServe` (same shape as STOCK).
  - Names are `(description || inventoryCode)`, whitespace-collapsed and
    UPPERCASE; the POS price is copied as-is when finite and ≥ 0, else 0.
    `MenuItem` is active and on no menu.
- **Inventory category (stock rows):** the modal shows a required single
  category selector when any selected row is STOCK — no silent default. It is
  prefilled with the most common exact case-insensitive match between the
  selected POS rows' `category` / `masterGroupName` / `printGroupName` and the
  venue's + built-in categories, otherwise blank; APPLY is blocked until
  chosen. The server validates the category is a live venue-owned or built-in
  category (`deletedAt: null`, `isActive: true`).
- **Built-ins shared:** `lib/inventory-category-defaults.server.ts`
  (`BUILT_IN_INVENTORY_CATEGORIES`, `ensureBuiltInInventoryCategories`) and
  `lib/uom-builtins.server.ts` (`BUILT_IN_UOMS`, `ensureBuiltInUoms`,
  `resolveYieldUnit`) — shared with the existing category/UOM GETs. The import
  transaction ensures built-in categories and, whenever any row is applied,
  resolves/ensures the `EACH` (COUNT, baseUnit `ea`) yield unit (preferring a
  venue-scoped EACH, else the global built-in, creating built-ins if missing)
  — RECIPE uses it as the recipe yield unit, STOCK/RETAIL as the serve UOM —
  so a fresh venue works.
- **Conflicts — blocking + skip/report (no reuse, no copy):**
  `BLANK_CODE`, `CODE_TAKEN` (a live `MenuItem` already holds the code,
  case-insensitive via shared `codeKey`/`findCodeHolder`), `CODE_REPEATED`,
  `NAME_REPEATED`, `RECIPE_NAME_EXISTS`, `INVENTORY_NAME_EXISTS`,
  `MENU_ITEM_NAME_EXISTS`, `CATEGORY_REQUIRED`, `UNKNOWN_CATEGORY`. Soft-deleted
  rows are ignored. Nothing is written while any selected row conflicts; the
  conflict row must be unticked to proceed (mirroring bulk link).
- **Pure planner** — `lib/swiftpos-import-planner.ts` (client-safe):
  `suggestLocalName`, `normaliseImportPrice`, `suggestInventoryCategoryId`,
  `planProductImports` (per-row `READY | CONFLICT`, conflicts, `DISCONTINUED` /
  `INACTIVE` warnings, counts, `canApply`) and `MAX_BULK_LINKS` reuse. 17 tests.
- **Route `POST /api/admin/swiftpos/menu-links/import`** (new): 401; guards
  `ops.menus.create` always, plus `ops.recipes.create` when any RECIPE row and
  `ops.inventory.create` when any STOCK row (403 on the first failure); strict
  venue gate `requireScopedVenueId` (MANAGER active venue locked, ADMIN ALL
  VENUES is 400 `SELECT A VENUE IN THE LEFT PANEL`); 422 on malformed/empty
  rows, over `MAX_BULK_LINKS` (200), blank code, invalid target, or STOCK
  without `categoryId`. One `$transaction`: ensure built-in categories, fresh
  read of live MenuItems/Recipes/InventoryItems/Categories, re-run
  `planProductImports`; any conflict returns **409 `{ error: 'IMPORT
  CONFLICTS', conflicts }` with zero writes** (all-or-nothing), otherwise
  creates the rows (including the linked serve after each `MenuItem`) and
  returns `{ ok: true, created: { recipes, inventoryItems, menuItems, serves },
  rows }` with `serveId` on every RECIPE/STOCK/RETAIL row. Replaying the same
  import hits `CODE_TAKEN`. No
  SwiftDOSnet call, no Woo push, no schema change (`recipe`/`inventoryItem`/
  `menuItem` names and `MenuItem.swiftPosId` stay non-unique; the transaction
  re-read narrows the race and the DUPLICATE report remains the safety net).
- **Additive GET context:** `GET /api/admin/swiftpos/menu-links` now includes
  `import: { canCreateRecipe, canCreateStock, recipes, inventoryItems,
  categories }` (flags via `canAccessAtVenue` at the resolved venue:
  `menus.create && recipes.create` / `menus.create && inventory.create`; live
  venue lists + seeded live venue/built-in categories) so the modal preview
  needs no extra call. Existing payload keys are unchanged.

### Built (create product / recipe from a menu-links row, 2026-12 — #420)

- **Per-row CREATE PRODUCT / CREATE RECIPE** on each unlinked row in
  `SwiftPosMenuLinks` (beside the picker + LINK; linked rows keep UNLINK only).
  Both actions require the linking grant `ops.menus.edit` (`canLink`) **and**
  the create grants: CREATE PRODUCT needs `ops.menus.create`
  (`import.canCreateProduct`); CREATE RECIPE needs `ops.menus.create` +
  `ops.recipes.create` (`import.canCreateRecipe`). Missing grants hide the
  button. The picker/LINK, BULK LINK and IMPORT are unchanged.
- **`SwiftPosCreateProductModal`** — read-only SwiftPOS code, NAME
  (`suggestLocalName`, editable), PRICE (`normaliseImportPrice`), DESCRIPTION,
  SHORT DESCRIPTION, ATTACH RECIPE select, allergens (`AllergenPicker`),
  product image upload (`/api/admin/upload` + preview/paste), variable sizes.
  Prefills from the row, warns on discontinued/inactive rows, validates through
  the shared pure helper, disables SAVE while saving or on a validation
  conflict, and shows a 409 inline with a `LINK IT INSTEAD` hint. Save posts
  `POST /api/admin/menu-items` with `venueId`, `swiftPosId` and the product
  fields; success toasts `PRODUCT CREATED & LINKED TO <code>` and reloads the
  list so the row flips to LINKED. When a recipe is attached, the create also
  writes the MADE serve in the same transaction (#667).
- **`SwiftPosCreateRecipeModal`** — one shared name for the recipe + menu item
  (prefilled from the row, editable), PRICE, YIELD QTY (1), YIELD UNIT (EACH
  default), PREP (MIN), INSTRUCTIONS, SHORT DESCRIPTION and optional ingredient
  lines (inventory item / sub-recipe / pantry + qty + UOM, add/remove — the
  same line shape as `RecipesClient`; UOM options respect the target's unit
  kind/density bridges). Save posts the atomic create-recipe route; success
  toasts `RECIPE CREATED & LINKED TO <code>` and reloads.
- **`POST /api/admin/menu-items`** accepts an optional `swiftPosId` (trimmed;
  blank = null). When present: also requires `ops.menus.edit`; runs
  `findCodeHolder` + duplicate normalised name check against live venue
  `MenuItem`s **inside the create transaction**; 409 with zero writes
  (`codeConflictMessage` holder message, or `A LOCAL PRODUCT WITH THIS NAME
  ALREADY EXISTS — LINK IT INSTEAD`). Writes `swiftPosId` on create; requests
  without `swiftPosId` are unchanged (including `wooProductId` auto-generation).
  When `swiftPosId` **and** `recipeId` are supplied, a MADE `MenuItemServe`
  (`defaultMadeServe`) is created in the same transaction (#667); a plain
  SwiftPOS product with no recipe stays unchanged (no serve yet).
- **New route `POST /api/admin/swiftpos/menu-links/create-recipe`** — 401;
  guards `ops.menus.create`, `ops.recipes.create`, `ops.menus.edit` (403 on the
  first failure); strict `requireScopedVenueId` (MANAGER active venue locked;
  ADMIN ALL VENUES is 400 `SELECT A VENUE IN THE LEFT PANEL`); 422 validation
  (blank name/code, invalid price, yield qty ≤ 0, invalid prep time, invalid
  yield unit, line qty/unit/target completeness) plus `checkRecipeLineUnits`;
  409 `{ error }` code/name conflicts with zero writes. One `$transaction`:
  fresh read of live menu items + recipes + live venue/global UOMs, conflict
  check, resolve the yield unit (`resolveYieldUnit` ensures built-in EACH when
  blank), create the `Recipe` with nested `RecipeLineItem`s and the `MenuItem`
  (`recipeId`, `swiftPosId`, `price`, `wooProductId: null`, `isActive: true`,
  descriptions/dietary as supplied) and its MADE `MenuItemServe`
  (`defaultMadeServe`, #667), returning `{ ok: true, recipeId, menuItemId,
  serveId }`. No SwiftDOSnet call, no Woo push, no schema change.
- **Pure `lib/swiftpos-create.ts`** (client-safe) — `prefillProductFromSwiftPosRow`,
  `prefillRecipeFromSwiftPosRow`, `parseCreatePrice`, `validateProductCreate`
  and `validateRecipeCreate` reusing `suggestLocalName`, `normaliseImportPrice`,
  `normaliseImportKey`, `findCodeHolder` and `codeConflictMessage`.
- **Additive GET context:** `GET /api/admin/swiftpos/menu-links` adds top-level
  `canLink` (`ops.menus.edit` at the resolved venue) and widens `import` with
  `canCreateProduct`, `uoms` (venue + global, deduped with venue precedence),
  `ingredientReferences` (pantry, venue + global), richer `inventoryItems`
  (`unit`, `densityGramsPerMl`, `weightPerUnitGrams`, `allergyInfo`) and
  `recipes` (`yieldUnit.kind`). It also lazily ensures built-in UOMs alongside
  the built-in categories. Existing keys/flags are unchanged.

### Built (richer product create, retail import, ledger category + edit link, 2026-12 - #465)

- **Edit a linked product from MENU LINKS:** each linked row item now carries
  `PRODUCT INFO` (opens `MenuItemDetailsModal` for that product; view-only with
  no SAVE when the viewer lacks `ops.menus.edit`) and `OPEN IN MENU ITEMS` (opens
  `/admin/ops?tab=inventory&sub=menu-items&product=<id>`, where `MenuItemsClient`
  selects the product once loaded). Duplicate linked products get one set of
  actions per product; unlinked rows are unchanged.
- **Batch IMPORT (`POST /api/admin/swiftpos/menu-links/import` + `SwiftPosImportModal`):**
  - New per-row target `RETAIL` - creates an `InventoryItem` (`unit: 'EA'`,
    category, `totalQty: 0`) + a recipe-less `MenuItem` + a 1:1
    `MenuItemServe` (`method: 'OTHER'`, `inventoryItemId`, `qty: 1`, `uomId`
    EACH from `resolveYieldUnit`, `sortOrder: 0`) so a retail sale draws stock.
    `STOCK` now creates the same 1:1 EACH serve (#667); RECIPE creates a MADE
    serve. RETAIL uses the same conflict rules and required category as STOCK
    and additionally requires `ops.menus.edit` in addition to
    `ops.menus.create` + `ops.inventory.create`; the GET payload adds
    `import.canCreateRetail`.
  - Per-row `localName` (trimmed/whitespace-collapsed/UPPERCASE; blank falls
    back to `suggestLocalName`), editable `price`, and a per-row inventory
    category (`categoryId`) for STOCK/RETAIL; the batch category selector is the
    fill-all default. The modal offers `RETAIL — STOCK ITEM + 1:1 SERVE` and
    `ALL RETAIL` only when `canCreateRetail`, and posts the edited name/price/
    category. Response adds `created.serves` (every target) and row `serveId`
    for RECIPE/STOCK/RETAIL rows.
  - All-or-nothing transaction, 409 `IMPORT CONFLICTS` with zero writes, no
    SwiftDOSnet call, no Woo push. Per-row `CREATE PRODUCT` with a recipe
    creates the MADE serve (#667); a plain product (no recipe) has no serve
    picker yet (link-only).
- **Product ledger category (`MenuItem.ledgerCategory String?`, additive
  `db push`):** free text, stored trimmed/UPPERCASE (whitespace collapsed, max
  80). Edited on the product form in MENU ITEMS and in PRODUCT INFO (datalist
  of existing venue categories). Accepted by `POST /api/admin/menu-items` and
  `PUT /api/admin/menu-items/[id]` (empty/null clears); returned on local and
  shared items (shared items are source-owned and read-only in MENU ITEMS).
- **Sales by ledger category:** `lib/swiftpos-category-rollup.ts`
  (`rollupSalesByLedgerCategory`) groups matched sales by the product's
  `ledgerCategory` with `UNCATEGORISED` / `UNMATCHED` / `AMBIGUOUS` buckets so
  rows reconcile to the overall total, plus `totals` and `complete` (false when
  the report is partial or truncated). `buildSalesReportPayload` adds
  `categoryRollups` from the existing item read (no extra vendor call, computed
  on request, nothing stored). Settings -> SWIFT POS -> SALES renders
  `SALES BY LEDGER CATEGORY` (category, products, units, gross, net, % of
  total) under SOLD - MATCHED; a notice shows when no products carry a category;
  older stored reports without the field hide the section. Per-category budget
  pace is a later follow-up (`BudgetCategory`/`BudgetLine` unchanged).

### Built (kitchen dockets, 2026-10-27)

- **Ops → Orders → DOCKETS** (`/admin/ops?tab=orders&sub=dockets`): live open
  sales from SwiftDOSnet `GET /api/table-tracking/kitchen-dockets`, one card per
  docket with table/booking, covers, clerk, terminal and opened time. Lines show
  quantity, seat and print group; instruction/modifier lines are nested.
  Auto-refreshes every 5 s by default (venue setting 5–60 s, #312) only while
  the tab is visible, with manual REFRESH and 30 / 60 / 120 min / ALL LINES
  windows.
- `lib/swiftpos-dockets.ts` (pure): `parseKitchenDockets` (bare array,
  camel/Pascal, drops malformed rows) and `docketWindow` — unzoned venue-local
  `YYYY-MM-DD HH:mm` strings. The feed's `opened`/`addedAt` are unzoned
  wall-clock, so they are rendered as-is. 8 tests.
- Route `GET /api/admin/swiftpos/dockets?venueId=&minutes=` (`orders.orders.view`,
  default 60) proxies the feed, 400s when the venue has no base URL and 502s
  with the SwiftDOSnet problem detail.

### Built (live staff widget, #369)

- **Dashboard → LIVE STAFF** (replaces `LIVE_FLOOR`; legacy saved layouts map
  `LIVE_FLOOR` → `LIVE_STAFF`): the venue trading day's sessions — ACTIVE and
  COMPLETED — with name, role, venue-local clock in/out, elapsed/paid hours and
  estimated wage cost, the trading day's PUBLISHED roster (LATE / NO SHOW /
  OUTSIDE ROSTER flags), whole-trading-day rostered vs actual hours/cost +
  variance + labour % of sales, linked SwiftPOS clerk sales/SPLH for the
  trading day (including completed SwiftPOS committed rows and finished Touch
  shifts awaiting commit, read-only) and the unlinked-clerk count with a
  Settings → SWIFT POS → STAFF SYNC shortcut. A local active clock still wins
  over an active SwiftPOS row; closed vendor rows already in a local
  `TimeClock` are suppressed.
- `lib/live-staff.ts` (pure): trading-day clock/roster shaping, rate precedence
  (`StaffPosition → Position → Staff`), trading-day-window-clipped and
  break-prorated actual totals, case-insensitive `Staff.swiftPosId` clerk
  matching, SPLH = attributed sales ÷ actual paid hours (null at 0 hours),
  labour % = actual cost ÷ total sales, unlinked clerk count, and server-side
  permission stripping (`stripLiveStaffView`).
- `lib/swiftpos.ts` `parseClerkSalesReport` + `lib/swiftpos.server.ts`
  `fetchClerkSales` call `GET /api/analytics/sales?groupBy=clerk&from=day&to=day`
  (default ALL locations/terminals; 1,000-row cap + `truncated`; vendor `totals`
  kept as the full-set total and never reconciled against a capped page).
- Route `GET /api/admin/dashboard/live-staff` (`no-store`, session auth; under
  ADMIN ALL VENUES (`isAllVenuesScope`) returns 200 `state: 'ALL_VENUES'` with
  one compact row per accessible venue and combined totals instead of the home
  venue; other scopes still use `requireScopedVenueId` and `needsVenue` /
  `VENUE_REQUIRED` when no venue resolves). The ALL payload omits full
  clocked-in/roster/sales lists per venue, checks grants per venue, excludes
  `SHARED FROM` receivers from combined totals, omits combined wage fields
  when a contributing venue lacks `team.payroll.view`, and isolates per-venue
  failures into `AUTH_FAILED`/`UNAVAILABLE`/`ERROR` rows. The POS pull (clerk sales + `/api/lookups` clerks)
  uses the shared #374 ~60 s route cache keyed by venue + local day + non-secret
  connection fingerprint, success-only, `refresh=1` bypass, original
  `fetchedAt` preserved. Permission stripping at the resolved venue via
  `canAccessAtVenue`: `team.payroll.view` for all wage/dollar fields and labour
  %, `team.clocks.view` for clock detail, `team.roster.view` for roster detail,
  `ops.inventory.view` for POS sales/SPLH, `team.staff.view` for unlinked
  clerks. Vendor failures (no URL, identity blocked, auth failed, unreachable)
  become widget statuses; no vendor writes and no schema change.

### Built (guest covers, 2026-12 — #310)

- **Settings → SWIFT POS → COVERS** (`SwiftPosCoversPanel`): guest covers from
  SwiftDOSnet `GET /api/analytics/covers`, with from/to, groupBy (`day`,
  `month`, `dow`, `hour`, `location`, `terminal`, `clerk`), single-select
  location/terminal filters (from the cached lookups), clerk/table number
  inputs (`table` 0 = counter/straight sale), optional compareFrom/compareTo
  and a table with previous-window values/deltas. Null ratios render as `—`;
  a truncated response is banner-labelled; the panel states the receipt-header
  caveat: covers are a receipt-header fact, so counter and takeaway receipts
  carry none — never invent a head-count.
- `lib/swiftpos-covers.ts` (pure): `parseCoversReport` (camel/Pascal tolerant,
  preserves null ratios, `comparison` or null, zero totals fallback),
  `parseCoversQuery` / `coversQueryError` (strict 400s: unsupported
  `media`/`category`/`product` filters, unknown `groupBy`, repeated/comma
  filters, invalid dates and a bad/unbounded/overlapping comparison),
  `buildCoversQueryParams` and `mergeCoversComparison` (by key).
- `lib/swiftpos.server.ts` `fetchCoversReport` + reusable
  `lib/swiftpos-covers.server.ts` `runSwiftPosCoversReport` (venue/identity
  guards; vendor 400 pass-through; vendor 404 → 502 `COVERS REPORT NOT
  AVAILABLE ON THIS SWIFTDOSNET BUILD`; vendor 500/network → 502 unavailable —
  never an empty report; auth 401/403 → the existing `AUTH FAILED — CHECK THE
  SWIFTPOS TOKEN` mapping).
- Route `GET /api/admin/swiftpos/covers` (guard `ops.inventory.view`, MANAGER
  venue-locked via `resolveScopedVenueId`, identity/token guard before the
  cache, blank dates default to venue-local today, ~60 s shared cache keyed by
  venue + query + connection fingerprint, success-only, `?refresh=1` bypass,
  original `fetchedAt` preserved). Read-only; no new token, schema or env var.

### Built (dashboard sales by location, 2026-12 — #315)

- **Dashboard → SALES TODAY — BY LOCATION** (`SWIFTPOS_SALES`, half-width, after
  TODAY'S ORDERS): today's SwiftPOS sales grouped by POS location from
  SwiftDOSnet `GET /api/analytics/sales?groupBy=location&from=<trading-day>&to=<trading-day>`.
  Shows total gross (GST inclusive), net, receipts and average plus per-location
  rows. **#443 supersedes the original per-card chips**: the shared dashboard
  location filter sends repeated `location=` params, rows/totals are limited to
  the venue's configured locations (out-of-config rows dropped, totals
  recomputed from kept rows), and the selection persists in
  `Staff.dashboardLayout.settings.swiftposLocations.locations` (legacy
  `swiftposSales.locations` fallback; empty = all). Filtered totals are summed
  from the selected rows only, never from the all-location vendor totals.
  `COMPLETE` / `PARTIAL` / `TRUNCATED` is shown honestly: a truncated row page
  still uses the vendor `totals` for the all-locations figures (unconfigured
  venues), and a truncated page missing vendor totals is marked
  partial/incomplete. Hidden without `ops.inventory.view`; under ADMIN ALL
  VENUES shows one block per accessible venue plus a combined total strip
  (`PARTIAL TOTAL` when a venue is unavailable, `SHARED FROM` receivers
  excluded), NO ACCESS / UNAVAILABLE rows and the location filter applied per
  venue; no URL, identity blocked, auth failure and vendor outage
  states are handled without fake empty sales. `LAST UPDATED` is the vendor
  read time (venue timezone) and failures keep the last good data.
- **`Venue.swiftPosSalesRefreshMinutes Int? @default(5)`** (additive): the
  widget refresh cadence in whole minutes 1–60, validated on
  `PUT /api/admin/venues/[id]` (blank/null → 5, invalid → 422), clamped on
  read, edited in Settings → SWIFT POS as **SALES REFRESH (MIN)**. The #374
  coordinator keeps its 60 s shared tick for local sources and fetches the
  summary only when this cadence is due; manual REFRESH sends `?refresh=1`.
  The slow source does not hold the dashboard header `LAST UPDATED` back.
- **`lib/swiftpos-grouped.ts`** (pure): `parseGroupedSales` (camel/Pascal
  tolerant, rows/totals/truncated, missing/null numbers, malformed rows
  dropped, `groupBy` mismatch flagged so day rows are never rendered as
  locations; declared `truncated` wins, otherwise a 1,000-row page is
  truncated), `sumGroupedSalesRows` and `summariseGroupedSales` (vendor
  `totals` always win; truncated rows are never summed into a complete total).
- **`lib/swiftpos.server.ts` `fetchGroupedSales`** + reusable
  `lib/swiftpos-sales-summary.server.ts` `runSwiftPosLocationSales`
  (connection/Bearer auth reused; vendor 401/403 → AUTH_FAILED, 5xx/network →
  502 unavailable, groupBy contract drift → ERROR; read-only, no vendor
  writes).
- **Route `GET /api/admin/swiftpos/sales/summary`**: session → `guardAccess`
  (`ops.inventory.view`) → ADMIN ALL VENUES with no explicit `venueId` → 200
  `state: 'ALL_VENUES'` (one row per accessible venue reusing the single-venue
  logic/caches, venue-scoped grants, combined totals excluding `SHARED FROM`
  receivers, isolated `NO_ACCESS`/`NOT_CONFIGURED`/`AUTH_FAILED`/`ERROR` rows,
  location filter per venue), otherwise strict `requireScopedVenueId` (MANAGER
  venue-locked; legacy `SELECT_VENUE` never falls back to the home venue) →
  `canAccessAtVenue` at the returned venue → venue-local trading day from
  `swiftPosTradingDayStart` → identity guard BEFORE the ~60 s shared route
  cache (venue + date + non-secret connection fingerprint, success-only,
  single-flight, `?refresh=1` bypass, `fetchedAt`/`cached`) → today's location
  rows + totals + cached location options + `refreshMinutes`. Expected states
  are 200 `{ state }`: `OK`, `NOT_CONFIGURED`, `SELECT_VENUE`, `AUTH_FAILED`,
  `ERROR`; vendor 5xx is 502. Token/base URL never leave the server.
- **`lib/swiftpos-sales-summary.ts`** (pure): summary response classifier,
  location filter helpers and average per receipt; `parseDashboardLayout` now
  parses/keeps `settings` backward-compatibly and `isDefaultDashboardLayout`
  protects settings-only saves in `PUT /api/admin/dashboard/layout`.
  Tests: `swiftpos-grouped`, `swiftpos-sales-summary`, summary route, layout
  route, `SwiftPosSalesWidget`, `DashboardClient`, `SwiftPosSalesClient`,
  venues `[id]` PUT.

### Built (dashboard sales vs budget pace, 2026-12 — #370)

- **Dashboard → SALES VS BUDGET** (`SALES_PACE`, half-width, after SALES TODAY —
  BY LOCATION): today's SwiftPOS gross/net/receipts/avg from the same summary
  route with `?pace=1`, compared against the day's budgeted `REVENUE`
  allocation (`BudgetDay` + `BudgetDayAllocation`) paced **linearly** across the
  24 h venue trading day (`Venue.swiftPosTradingDayStart`, default 06:00). The
  card states the assumption: expected-to-date = budget × elapsed fraction;
  variance $ and %, AHEAD / BEHIND / ON TRACK (±5% band), a real zero budget is
  `ZERO BUDGET`, a missing budget day shows `NO BUDGET SET`, and a viewer
  without `performance.budget.view` sees `NO BUDGET ACCESS` with sales still
  shown. The pace block's percentage is labelled **`BUDGET ACHIEVED`** (#442;
  these are revenue targets to achieve, not costs used). Alongside the pace
  block the card shows **TODAY — BUDGET ACHIEVEMENT** (today's full budget,
  actual sales, signed variance coloured above/below, % achieved) and **MONTH TO
  DATE** (range caption e.g. `1 DEC – 15 DEC`, budget to date, actual sales,
  signed variance, % achieved; `NO MONTH BUDGET SET` without month days; a
  zero-budget month shows variance = actual and `—`; a month-to-date sales
  failure shows a local `MONTH-TO-DATE SALES UNAVAILABLE` note without flipping
  the widget to PARTIAL). Month-to-date follows the venue-local **trading-day**
  date key so pre-06:00 on the 1st stays in the prior month. Also renders the
  vendor `groupBy=hour` intraday series as 24 bars showing elapsed hours only
  (#496; buckets after the current venue-local hour render zero-height, current
  hour highlighted). The vendor buckets by sold time while its range filter is
  receipt time, so date-only bounds can return sales for later hours; a
  non-zero future-hour bucket is not charted and shows an amber note naming the
  hidden hours + amount (capped, `+N MORE`) with the money still in today's
  gross, never silently dropped (`currentHour: null` draws all 24). Plus
  COMPLETE / PARTIAL / TRUNCATED and LAST UPDATED. The budget reads are local DB only, scoped to
  `period: { venueId, deletedAt: null }` and live `REVENUE` categories; no
  schema change and no SwiftPOS writes.
- **Route extension `GET /api/admin/swiftpos/sales/summary?pace=1`**: same
  guards/identity-before-cache order as #315. The hourly read is a second
  `GET /api/analytics/sales?groupBy=hour&from=<trading-day>&to=<trading-day>`
  call cached separately (~60 s, keyed by venue + date + `groupBy=hour` +
  non-secret connection fingerprint, success-only, `?refresh=1` bypasses both).
  A plain summary request never makes the hourly call. One half failing (or
  hourly `groupBy` contract drift) returns 200 `OK` with `partial: true` and
  the available half — location failure falls back to hourly vendor totals with
  empty location rows; only both failing maps to `AUTH_FAILED`/`ERROR`/502.
  When the viewer has `performance.budget.view` **and** a month budget exists,
  one extra read-only `GET /api/analytics/sales?groupBy=day&from=<monthStart>&to=<tradingDay>`
  call supplies month-to-date actual gross, cached separately in the same ~60 s
  cache (key = venue + date + `{ from, to, groupBy: 'day' }` + fingerprint,
  success-only, `?refresh=1` bypasses all three). MTD failure / `groupBy` drift
  only sets `monthToDate.actualGross: null, salesOk: false` (never ERROR/PARTIAL
  for the widget, no top-level `complete`/`partial` change). Response adds
  `pace: { hourly, hourTruncated, hourPartial, hourOk, locationPartial,
  currentHour, nowClock, elapsedFraction, tradingDayStart, budgetAccess,
  budget, monthToDate }` where `monthToDate` is
  `{ from, to, budgetAmount, actualGross, salesOk, salesPartial? } | null`.
- **`lib/sales-pace.ts`** (pure, Prisma-free, client-safe): `computeSalesPace`
  (budget null/zero/ahead/behind/on-track, ±5% band, elapsed clamp,
  `budgetAchievedPercent`), `computeBudgetAchievement` (full-budget
  achievement for today and month-to-date: actual, budget, variance,
  variancePercent, achievedPercent, remaining, NO_BUDGET/ZERO_BUDGET rules),
  `monthToDateCaption` (`1 DEC – 15 DEC`),
  `tradingDayElapsedFraction(now, tz, start)` (injectable clock),
  `buildHourlySalesSeries` / `parseHourBucket` / `summariseFutureHours`
  (24 buckets 00..23, tolerant `6`/`06`/`06:00`/range keys, duplicate hours
  summed, current hour flagged, hours after `currentHour` flagged `isFuture`,
  non-zero future buckets summarised for the amber note)
  and `parseSalesPacePayload` (tolerant `monthToDate` → null when
  absent/malformed). `lib/swiftpos-trading-day.ts` exports
  `monthStartKeyForTradingDay`. `lib/swiftpos-sales-summary.ts` parses the
  optional `pace` block; `lib/swiftpos-sales-summary.server.ts` adds
  `runSwiftPosHourSales`, `runSwiftPosDaySales` and
  `loadSwiftPosBudgetRevenue` / `loadSwiftPosBudgetMonthToDate` (venue-scoped
  budget queries, never the roster-metrics unscoped variant; closed days count
  $0, null when no budget days exist). `SalesPaceWidget` is
  wired into the #374 coordinator as its own non-blocking source on the
  venue's `swiftPosSalesRefreshMinutes` cadence (paused when hidden, manual
  REFRESH sends `?pace=1&refresh=1`, last-good data retained on failure) and
  hidden in the grid and CUSTOMIZE without `ops.inventory.view`.
- **Service opening-hours pacing (#495, built 2026-12):** pure
  `lib/service-windows.ts` adds `openWindowMinutes`, `openElapsedMinutes`,
  `openElapsedFraction` (0 before first open, frozen between services, 1 after
  last close), `firstOpenTime` / `lastCloseTime` and `describeServiceWindows`
  (`11:30–14:30, 17:00–21:00`); `lib/service-windows.server.ts`
  `loadVenueServiceWindows(venueId, dateKey)` loads active non-deleted
  `Service` rows with slots + exceptions, sets `configured` only when a
  service has a slot or exception, and unions windows via
  `serviceWindowsForDate`. On `?pace=1` the summary route (fail-soft; services
  read only on pace requests) adds `pace.openHours: { mode: SERVICES | CLOSED |
  FALLBACK, configured, closed, windows, totalMinutes, elapsedOpenMinutes,
  firstOpen, lastClose, caption }`: SERVICES paces `elapsedFraction` from open
  windows, sets `tradingDayStart` to the first open and labels
  `TRADING DAY <date> · SERVICES 11:30–14:30, 17:00–21:00` (plus
  `· DAY BOUNDARY 06:00` when the first open differs from
  `Venue.swiftPosTradingDayStart`); CLOSED returns `elapsedFraction: 0` with
  label `NO SERVICE HOURS TODAY`; FALLBACK keeps the legacy 06:00 24-hour
  pace. `pace.openHours` is parsed tolerantly (`null` for legacy payloads) and
  `salesPaceAssumption` / `salesPaceElapsedCaption` select the wording.
  `SalesPaceWidget` shows `LINEAR PACE — ASSUMES EVEN SALES ACROSS SERVICE
  HOURS`, `% ELAPSED AS OF <time> (SERVICES <caption>)`,
  `CLOSED — NO SERVICE HOURS TODAY — NO PACE` (no AHEAD/BEHIND badge; budget
  achievement + month-to-date still render), a FALLBACK note linking to
  `/admin/ops?tab=menu&sub=services`, and shades the opening windows on the
  hourly chart with first-open / last-close axis labels. `tradingDay` date key
  and scheduled pull boundary stay `Venue.swiftPosTradingDayStart`; vendor
  `from`/`to` reads stay date-only (no schema change, no SwiftPOS writes).

### Built (dashboard covers vs bookings, 2026-12 — #371)

- **Dashboard → COVERS VS BOOKINGS** (`COVERS`, half-width, after SALES VS
  BUDGET): today's SwiftPOS guest covers against local booked pax from
  `GET /api/admin/dashboard/covers`. Shows **booked pax**, **POS covers**,
  **walk-ins** (signed POS covers − booked pax, never clamped — negative shows
  as a warning), **receipts** and **spend per cover** (`gross ÷ covers`, `—`
  at zero covers) plus adult/child when present. Covers are a receipt-header
  fact: counter/takeaway receipts carry none, so zero covers with receipts
  shows a counter/takeaway note and never invents heads. `COMPLETE` /
  `PARTIAL` / `TRUNCATED` + `LAST UPDATED HH:mm` use the shared #373
  `DataFreshness`/`describeCompleteness` primitive; PARTIAL means the local
  booked-pax half was unreadable (walk-ins null). Hidden when SwiftPOS is not
  connected and in the grid/CUSTOMIZE without `ops.inventory.view` (restricted
  managers need `ops.inventory.view` at the venue — 403 otherwise); under ADMIN
  ALL VENUES shows one row per accessible venue plus a combined total strip,
  `SHARED FROM` receivers excluded, NO ACCESS / UNAVAILABLE rows and the
  location filter applied per venue.
  No URL, identity blocked (`AUTH_FAILED`), vendor error (502 `ERROR`, last
  good data retained) and empty states are handled without fake numbers. The
  #374 coordinator runs it as a non-blocking source on the venue's
  `swiftPosSalesRefreshMinutes` cadence, paused when hidden; manual REFRESH
  sends `?refresh=1`.
- **Booked pax rules.** Local `Booking.partySize` for the venue + trading-day
  date, excluding `CANCELLED` / `NO_SHOW` and `source = EVENT` (a BEO pushed
  into bookings duplicates `Event.guestCount`), plus `Event.guestCount` for
  `CONFIRMED` / `IN_PROGRESS` / `COMPLETED` only. Soft-deleted rows excluded. A
  booked-pax read failure degrades to PARTIAL with the POS half still shown.
- **Trading-day assumption.** "Today" is the venue-local trading day from
  `Venue.swiftPosTradingDayStart` (default 06:00) via `lib/swiftpos-trading-day`;
  the vendor covers query is `from=to=<trading-day>&groupBy=day` and local
  bookings/events match that same date key. The card states the trading day and
  the receipt-header caveat. The vendor day buckets use its 05:00 window, so
  the one-hour edge is the documented boundary assumption.
- **Route `GET /api/admin/dashboard/covers`**: session → `guardAccess`
  (`ops.inventory.view`) → ADMIN ALL VENUES with no explicit `venueId` → 200
  `state: 'ALL_VENUES'` (one row per accessible venue reusing the single-venue
  logic/caches, venue-scoped grants, combined totals excluding `SHARED FROM`
  receivers, isolated `NO_ACCESS`/`NOT_CONFIGURED`/`AUTH_FAILED`/`ERROR` rows,
  location filter per venue), otherwise strict `requireScopedVenueId` (MANAGER
  venue-locked; legacy `SELECT_VENUE` never falls back to the home venue) →
  `canAccessAtVenue` at the resolved venue → venue/trading day → identity guard
  BEFORE the cache. Reuses the #310 `runSwiftPosCoversReport` helper/parser and
  the SAME `swiftPosCoversCache` (~60 s, success-only, single-flight, key =
  `swiftpos:covers` + venue + the same today query + non-secret connection
  fingerprint, `?refresh=1` bypass, original `fetchedAt`/`cached`), so a
  dashboard read and a Settings COVERS read of the same day share one vendor
  call. Expected 200 states: `OK`, `NOT_CONFIGURED`, `SELECT_VENUE`,
  `AUTH_FAILED`, `ERROR`; vendor failures are 502 `{ state: 'ERROR' }` (never a
  fake empty report). Token/base URL never leave the server; read-only, no
  schema change or SwiftPOS writes.
- **`lib/covers-vs-bookings.ts`** (pure, client-safe): `buildCoversOverview`
  (walk-ins, spend per cover, zero-denominator nulls, counter-only flag,
  partial/truncated/complete), `spendPerCover`, `walkInDifference`,
  `bookedPaxBookingWhere` / `bookedPaxEventWhere` / `sumBookedPax`, and
  `parseCoversResponse`. Tests: `covers-vs-bookings`, dashboard covers route,
  `CoversWidget`, `DashboardClient`, `dashboard-widgets`, admin dashboard page.

### Built (shared dashboard SwiftPOS location filter, 2026-12 — #443)

- **Shared dashboard filter bar.** `DashboardClient` renders
  `SwiftPosLocationFilter` once above the widget grid: `ALL` plus the venue's
  configured SwiftPOS locations (`swiftPosLocationOptions` from
  `GET /api/admin/dashboard/widgets`, limited to `Venue.swiftPosLocationIds`;
  empty config = every `/api/lookups` location). Selection applies to every
  SwiftPOS-backed widget — `SWIFT POS_SALES`, `SALES_PACE`, `COVERS`,
  `LIVE_STAFF`, `LIVE_DOCKETS` and `DATA_HEALTH` — and is persisted per user in
  `Staff.dashboardLayout.settings.swiftposLocations.locations` (legacy
  `swiftposSales.locations` read as fallback). Changing the selection updates the
  source URLs and calls `refreshAll()`.
- **Venue configured locations.** Additive `Venue.swiftPosLocationIds
  String[] @default([])` (deploy: `prisma db push` only, no backfill), edited
  in **Settings → SWIFT POS → SALES** as **VENUE LOCATIONS** chips with **SAVE
  VENUE LOCATIONS**; `PUT /api/admin/venues/[id]` validates whole location
  numbers 1–32767 (422 otherwise). `sales/summary` `locationOptions` and the
  `SWIFT POS_SALES` rows/totals are limited to configured locations: even with
  no `location=` selection, out-of-config vendor rows are dropped and totals
  are recomputed from the kept rows (a truncated vendor page marks the subset
  partial); an empty config leaves all vendor rows/totals unchanged. The
  configured list scopes the returned summary rows/totals even for an explicit
  `location=` selection (an out-of-config location yields no row); `location=`
  params are still validated 1–32767 on every route. Shared SwiftPOS venues
  keep their own configured locations (consumer-scoped).
- **Query contract + fan-out.** The four SwiftPOS dashboard routes accept
  repeated `location=` params (`Location_Number` 1–32767, max 16, strict 422 on
  blank/non-numeric/out-of-range/over-cap — never silently dropped; deduped and
  sorted for cache keys): `sales/summary` (location, hour and month-to-date
  `groupBy=day` reads), `dashboard/covers`, `dashboard/live-staff` and
  `swiftpos/dockets`. SwiftDOSnet takes one location per call, so multi-select
  fans out one vendor call per location, strictly bounded to **4 concurrent**
  calls (`mapWithConcurrency(..., SWIFTPOS_REPORT_CONCURRENCY, ...)` in
  `sales/summary`, `dashboard/covers` and `dashboard/live-staff`), caches per
  location / selection, merges rows/totals (averages and ratios recomputed,
  null at zero denominators) and propagates `partial`/`truncated` — one failed
  location call never becomes a complete total. Responses add additive
  `appliedLocations`.
- **Widget scope.** `SWIFTPOS_SALES` and `SALES_PACE` scope sales by the
  selection while the budget stays venue-wide (`SALES: <locations> · BUDGET:
  VENUE-WIDE (NO PER-LOCATION BUDGET)`); `COVERS` scopes POS covers while local
  booked pax stays venue-wide (`POS COVERS: <locations> · BOOKED PAX:
  VENUE-WIDE`); `LIVE_STAFF` scopes SwiftPOS clocks, clerk sales, SPLH and
  unlinked clerks (via the #444 ignored-clerk + location→clerk-group mapping
  filters) while local HOSPO clocks, roster and cost stay venue-wide (SPLH /
  labour % caption states the mix; untagged SwiftPOS clocks stay visible with a
  note and are never silently dropped); `LIVE_DOCKETS` filters paid/straight
  dockets by `Receipt.LocationNumber` while open-table dockets stay unfiltered
  with an `OPEN DOCKETS SHOW ALL LOCATIONS` note (open-table dockets now carry
  a vendor location, shown on cards, #630); `DATA_HEALTH` is
  connection/warehouse-wide with a `CONNECTION
  HEALTH — VENUE-WIDE` caption when filtered. Empty selection keeps the exact
  legacy rendering. Tests: `swiftpos-location-filter`, `live-staff`,
  `live-staff` route, `swiftpos-dockets` + route, `covers-vs-bookings` + route,
  `swiftpos-sales-summary` + summary route, `dashboard-widgets` + widgets
  route, layout route, venues `[id]` route, widget components,
  `SwiftPosSalesClient`, `DashboardClient`.

### Live smoke test (2026-10-29)

SwiftDOSnet (`swiftdosnet-web` + `swiftdosnet-postgres` + `swiftpos-sql`) was
reached from the app container via `http://host.docker.internal:5080`. Staff sync
listed clerks, menu links listed the product catalogue, kitchen dockets rendered,
and the linked worker PIN verified against the SwiftPOS clerk id. Everything
remains read-only; no stock was mutated.

### Built (connection contract + identity, 2026-11 — PR 1 of #221)

- **Base URL validation.** `PUT /api/admin/venues/[id]` runs
  `normaliseSwiftPosBaseUrl` (`lib/swiftpos-connection.ts`): http/https only,
  host required, optional proxy path, no userinfo/query/hash, ports 1433/1434
  rejected, `sqlserver:`/`mssql:`/`tcp:`/`file:` rejected (422). HHH only ever
  talks HTTP to SwiftDOSnet, never SQL Server.
- **Identity handshake.** `GET /api/version` is expected to return
  `{ service: "SwiftDOSNet", apiVersion: "1", authMode }`
  (`SWIFTPOS_API_VERSION = '1'`). `parseSwiftPosVersion` classifies it:
  `OK` (including vendor `authMode: token` when HHH has a configured token);
  `MISSING` (older build — amber, data proceeds); `MISMATCH` (wrong
  service/version or unsupported `authMode` — data routes 409); `AUTH_REQUIRED`
  (vendor `authMode: token` and no HHH token — 409
  `AUTH REQUIRED — TOKEN NOT CONFIGURED`, no doomed 401). `UNREACHABLE` lets the
  data call fail with its normal 502. `lib/swiftpos-identity.server.ts` caches
  the result for 5 minutes (keyed by base URL + an auth fingerprint) and guards
  the **sales, staff, menu-links and dockets** routes.
- **Health check.** `GET/POST /api/admin/swiftpos/health` (guard
  `ops.inventory.view`): POST runs identity + `/api/lookups` reachability and
  caches the snapshot on `Venue.swiftPosLastCheckAt` / `swiftPosLastCheckOk` /
  `swiftPosLastCheck Json?`; GET returns that cache. A failed check is cached
  too. `/api/diagnostics` is not used.
- **Sales hardening.** `GET /api/admin/swiftpos/sales` now uses
  `resolveScopedVenueId` (same rule as staff/menu-links/dockets), validates
  `from`/`to` as `YYYY-MM-DD` with `from <= to` (400), and reports duplicate
  local `swiftPosId` codes (`duplicates`) plus the affected sales
  (`ambiguous`) instead of silently matching one product. The drawdown reports
  those ambiguous sales as errors.
- **Docs.** `SOP-SWIFTPOS.md` covers the contract split, identity semantics,
  auth staging, the HHH-only-over-HTTP rule and the smoke-test plan.

### Built (observability, 2026-12 — PR 2 of #221)

- **Health detail.** The check probes `/api/health` (per-source freshness /
  worker state) and falls back to `/api/status?limit=1` (`lastSyncAt`), labelled
  `HEALTH ENDPOINT NOT AVAILABLE — STATUS FALLBACK`; when neither exists it
  records `HEALTH: NOT AVAILABLE` (the current vendor build). `/api/diagnostics`
  is never called. Health never makes a reachable link fail.
- **Settings strip.** `SwiftPosSalesClient` shows a status strip driven by the
  cached `GET /api/admin/swiftpos/health` (verdict, last message, identity
  status, lookups counts, health line, `LAST CHECKED`, effective URL) with
  **TEST CONNECTION** forcing the `POST` (against the saved URL). Amber for a
  `MISSING` identity while lookups answer; red for `MISMATCH` /
  `AUTH_REQUIRED` (no token configured) / `UNREACHABLE` or a failed check; green
  only for `OK` (with `AUTH TOKEN` in token mode).
  `NOT CONFIGURED` and `NO ACCESS TO SWIFT POS HEALTH` are neutral grey.
- **Daily check.** The internal cron runs `runSwiftPosHealthChecks` at 04:00 in
  `DEFAULT_TIMEZONE`; one check per configured non-demo venue per **venue-local**
  day, and no network calls when no venue has a URL. One venue throwing is
  recorded and the run continues.
- **Dashboard ATTENTION.** `GET /api/admin/dashboard/widgets` returns
  `swiftPosHealth`; ATTENTION shows `SWIFT POS LINK — …` when the last check
  failed or is older than 36 h (never for a venue with no URL).

### Built (multi-location sales, 2026-12 — PR 3 of #221)

- **Filters.** `GET /api/admin/swiftpos/sales` accepts repeatable `location`
  (SwiftPOS `Location_Number`, **not** the name) and `terminal` values (commas
  work too); a bad value is a 400 so a location is never silently dropped. The
  labels come from `/api/lookups`, cached on the health snapshot `options`, so
  the picker needs no extra POS call.
- **Request plan.** `lib/swiftpos-multi.ts` (pure, client-safe):
  `buildSalesReportPlan` builds the cartesian product, **cap 16**
  (422 `TOO MANY LOCATION/TERMINAL COMBINATIONS` over it), and
  `mapWithConcurrency` fans out with **concurrency 4**. The plan takes a
  `repeatableLocation` option so the future vendor parameter collapses the
  N-call merge into one call per terminal — no UI change.
- **Merge.** Rows merge by **uppercased `inventoryCode`** (qty/gross/net summed);
  `mergeSalesReport` returns the combined rows plus one `groups[]` row per call
  (label, ok, totalQty, rows, truncation, error). `parseSalesReportEnvelope`
  reads the vendor's 1,000-row cap: a declared `truncated` wins, and a full
  1,000-row page is treated as truncated while the flag is absent.
- **Partial failure.** A failed combination is excluded from the totals and
  reported (`partial: true`, `complete: false`, `failures[]`); all failing is a
  502; an auth failure (401/403) aborts the whole report. A range wider than
  **31 days** adds a `warnings[]` entry.
- **UI.** Settings → SWIFT POS → SALES: location/terminal chips (ALL by default,
  `CLEAR FILTERS`), a live `N CALLS · MAX 16` count, a `PULLING N CALLS…` state,
  `SCOPE / CALLS / DURATION / COMPLETE` on the summary, a **BY LOCATION /
  TERMINAL** table, and the `PARTIAL` / `TRUNCATED` banners. The PR 2 connection
  strip stays mounted above the section tabs.
- **Docs.** `SOP-SWIFTPOS.md` §5 covers the filters, the cap, partial-failure
  semantics and the truncation rule.

### Built (Bearer auth, 2026-12 — PR 5 of #221)

- **Schema.** `Venue.swiftPosAuthMode` (`SwiftPosAuthMode`: `NONE` | `TOKEN`,
  default `NONE`) and `Venue.swiftPosAuthToken` (nullable, write-only). The
  token is AES-256-GCM encrypted with `lib/secret-encryption.server.ts`; an
  undecryptable value is treated as "not configured", never thrown or logged.
- **One HTTP path.** `SwiftPosConnection { baseUrl, authMode, authToken }`
  (`lib/swiftpos-connection.ts`); every call — lookups, products, product sales,
  kitchen dockets, health/status probes and `/api/version` — injects
  `Authorization: Bearer <token>` when mode is `TOKEN` and a token resolved. The
  token never appears in a URL, a log or an error body.
- **Identity.** `parseSwiftPosVersion` / `resolveSwiftPosIdentity` treat vendor
  `authMode: token` + a configured HHH token as `OK` (`AUTH TOKEN`); without a
  token it is `AUTH_REQUIRED` (`AUTH REQUIRED — TOKEN NOT CONFIGURED`). Vendor
  `authMode: none` stays `OK` even with a token saved. The 5-minute cache stays
  keyed by base URL but carries an auth fingerprint, so a saved token/mode
  change bypasses it.
- **Error mapping.** A typed `SwiftPosHttpError` distinguishes
  `AUTH_REQUIRED` / `AUTH_INVALID` / `SCOPE_DENIED`; health, sales, staff,
  menu-links and dockets return **502**
  `AUTH FAILED — CHECK THE SWIFTPOS TOKEN` (`authFailed: true`, `vendorCode`),
  never a generic 502 and never the vendor body. Dockets stop their 30 s
  auto-refresh on an auth failure until REFRESH succeeds.
- **Settings.** `AUTH MODE` selector + write-only token field; GET responses
  return only `{ authConfigured, authHint: "****1234" }`. Blank save keeps the
  stored token; **CLEAR TOKEN** removes it; saving re-runs TEST CONNECTION.
- **Tests.** Pure connection/header/mask/identity/auth-error tests, route 401/403
  tests for all five surfaces, venue read/write redaction tests, and component
  tests for the write-only field and the dockets pause.

### Stock ledger — preview only (Phase 0 of #116, built 2026-12-15)

The deduction design is fixed and the ledger models exist, but **nothing posts
yet**:

- `StockPosting` / `StockMovement` / `StockBalance` (additive `db push`) — one
  atomic, reversible posting event; one **signed Float** movement per stock item
  in the item's canonical unit (grams via the density / unit-weight bridge, else
  base units — the `explodeRecipe` rule); a per-item balance cache.
  `InventoryItem.totalQty` stays the furniture / physical-count field and is
  never decremented by a posting.
- `lib/stock-ledger.ts` (pure) owns the canonical unit, the movement sign per
  source, the idempotency keys (`stock:<venue>:ORDER:<orderId>` and
  `…:ORDER:DAY:<date>`, `…:SWIFTPOS_SALES:<from>..<to>`,
  `…:STOCKTAKE:<recordId>`, `…:REVERSAL:<postingId>`) and the preview shape.
  `lib/stock-posting.ts` owns the warning rules: furniture is never deducted, a
  receiving venue selling a shared product is skipped, a recipe-less product
  only falls back to a single serve, and negative stock is warned (never
  clamped).
- `GET /api/admin/stock-posting/preview?source=ORDER|SWIFTPOS_SALES|STOCKTAKE`
  (guard `ops.inventory.view`) computes the lines LIVE from `explodeRecipe` plus
  the selected option drawdowns — never the frozen `explodedIngredients` blob —
  and returns the opening balance (ledger row, else `totalQty`), the balance
  each movement would leave, the warnings and the proposed posting key.
  **Read-only: no posting, no movement, no balance and no `totalQty` write.**
- Inventory → **STOCK PREVIEW** opens the drawer. There is deliberately no
  POST/APPLY button; P1 adds manager-approved day-close posting, reversal and
  the ON HAND column.

### Built (token rotation UI + audit, 2026-12 — #313)

- **Additive column.** `Venue.swiftPosTokenUpdatedAt DateTime?` (no backfill) is
  stamped only when a non-blank token is written; cleared by CLEAR TOKEN;
  mode-only / blank-token / URL saves leave it untouched.
- **API.** Venue GET/PUT return `tokenUpdatedAt` (ISO or null) alongside
  `authConfigured` / `authHint` — never the token or ciphertext.
  `GET/POST /api/admin/swiftpos/health` carry the same `tokenUpdatedAt`.
- **Pure helper.** `SWIFTPOS_TOKEN_ROTATION_DAYS = 90` and
  `swiftPosTokenRotationState(tokenUpdatedAt, now, thresholdDays)` in
  `lib/swiftpos-connection.ts`: `{ ageDays, stale, message }`; a null/invalid
  stamp is UNKNOWN (never 0 days) and `stale` is strictly > 90 days.
- **Settings UI.** Settings → SWIFT POS gets a **TOKEN ROTATION** panel:
  `LAST UPDATED: DD-MM-YYYY (N DAYS AGO)`, masked hint, amber reminder when a
  token is > 90 days old, and the numbered `hhh-a` → `hhh-b` runbook (create
  `hhh-b`, paste + SAVE AUTH, confirm green / `AUTH TOKEN`, remove `hhh-a`).
  Blank keeps the token, CLEAR TOKEN remains, and TEST CONNECTION still runs
  after save. No token is ever rendered; the vendor token stays the only
  credential HHH writes.

### Built (near-real-time kitchen dockets + freshness, 2026-12 — #312)

- **Server cache/loader.** `lib/swiftpos-dockets.server.ts` reuses the #374
  shared dockets cache (~4 s, single-flight, `?refresh=1` bypass) and adds a
  separate ~10 s cache for the best-effort vendor `/api/health` probe. Keys stay
  venue + minutes + connection fingerprint; a thrown dockets error is never
  cached. Returns `{ dockets, from, to, fetchedAt, freshness, cached }`.
- **Freshness marker.** Reads only the `/api/health` `sources[]` row named
  `tabletracking` (exported `parseHealthSources` / `parseHealthCheckedAt` in
  `lib/swiftpos-connection.ts`): `fresh`/`running` → `LIVE`, `stale` or
  `unknown`+`lastError` → `STALE`, `unknown` → `UNKNOWN`, `disabled` →
  `SNAPSHOT`, missing row/health unavailable → `UNKNOWN`. Top-level `ok`, the
  `raw` source and docket dates never decide the verdict. Vendor error text is
  not echoed.
- **Route.** `GET /api/admin/swiftpos/dockets` adds `refreshSeconds`,
  `fetchedAt`, `freshness`, `cached` (keeps `generatedAt`/`from`/`to`) and
  `Cache-Control: no-store`; auth/grant/venue/identity guards and the 502
  `authFailed` mapping are unchanged.
- **Setting.** Additive `Venue.swiftPosDocketRefreshSeconds Int @default(5)`
  (whole seconds 5–60 validated on `PUT /api/admin/venues/[id]` with 400, clamped
  on read) edited as **DOCKET REFRESH (S)** in Settings → SWIFT POS.
- **Client.** `KitchenDocketsClient` polls via `useLiveRefresh` every
  `refreshSeconds` (default 5 s), pauses when the tab is hidden, refreshes on
  visibility/focus, manual REFRESH sends `?refresh=1`, and shows
  `● LIVE` / `● LIVE · SYNCING` / `● SNAPSHOT` / `● STALE` / `● UNKNOWN` plus an
  amber fetched-at warning when not live. `UPDATED` comes from `fetchedAt`.
  No SSE hub (out of scope); the cached poll holds the 5 s requirement.

### Built (KVS live dockets — straight/table-0 sales + per-dish states + dietary, 2026-12 — #396)

- **Dual feed.** `GET /api/admin/swiftpos/dockets` keeps open-table sales from
  SwiftDOSnet `GET /api/table-tracking/kitchen-dockets` (`dockets`, unchanged)
  and adds completed table-0 / straight sales from
  `GET /api/table-tracking/paid-dockets` (`straightDockets`, additive). The paid
  source pages 100/page to a bounded cap of **5 pages** with an overall ~9 s
  deadline (`truncated` reported; partial rows returned on deadline), dedupes
  receipts by `transactionKey` and stops paging when a page yields no new keys
  (guards a vendor ignoring `page`). Open dockets, paid paging and the health
  probe run concurrently (`Promise.allSettled`); an open-feed error still
  rejects and is never cached, paid still fails soft. Open-table
  `transactionKey` keeps the exact vendor id string (64-bit safe past 2^53)
  while numeric `transactionId` stays for compatibility. The paid
  source sends no `includeCleared`, and **never** calls `/clear` or `/restore` —
  read-only GETs only. `minutes=0` (`ALL LINES`) caps paid receipts to a rolling 24 h
  (venue-local) while open-table dockets stay all open. Straight tickets are
  normalised into the same client shape with `source: STRAIGHT` and labelled
  **`COUNTER / TAKEAWAY`**, never `TABLE 0`; the parser is tolerant
  (camel/Pascal, bare-array fallback, `lineCounter` as `lineKey`, additive
  `totalValue`, effective `pageSize`, page beyond the last). `paid-dockets` is
  **live** in the SwiftDOSnet v1 contract §5.6 (Smartcile/SwiftDOSnet#63):
  `lines[]` are raw unfiltered `EJItemsTable` journal rows, so HHH classifies
  them before rendering — `Ø`/`COMMENTS` system/comment rows, cleared/void text
  (`[CLEARED]`, `Cleared…`, `Item moved…`, `Transfer…`), zero-quantity cleared
  rows, discounts and negative-quantity reversals are dropped (reversals still
  counted in `hiddenReversals`), genuine modifiers (print group 0 / null / 20)
  survive as indented `instruction` rows, and the rest are sorted by numeric
  `lineCounter`. A receipt left with no surviving rows is dropped.
  `straight.clearedBefore` is rendered as a compact `CLEARED BEFORE <time>`
  notice. The paid source still **fails soft** — a 404/500/auth failure returns
  the open dockets plus `straight.available=false`/`straight.error` and a clear
  `STRAIGHT SALES UNAVAILABLE` notice on the board. `dockets` stays
  backward-compatible for the dashboard widget.
- **HHH-local KVS line states.** Additive model `SwiftPosDocketLineState`
  keyed by `(venueId, source, transactionId, lineKey)` — `lineKey` is the open
  `detailId` or paid `lineCounter`, both stored as **String** (vendor
  transaction ids are 64-bit); `status` reuses `KitchenStatus`
  (`PENDING/COOKING/READY/SERVED`), plus `statusAt`, plain `statusById`
  attribution, soft delete and a unique key spanning deleted rows
  (upsert/revive). New `PATCH /api/admin/swiftpos/dockets/status`
  (`orders.orders.status`; reads stay `orders.orders.view`) is venue-scoped,
  stores nothing in SwiftPOS, validates source/ids/status, caps
  `transactionId` at 64 and `lineKey` at 32 characters (400, after trim),
  retries a concurrent-create `P2002` once as an update (else 409), keeps the
  existing timestamp/actor on a same-status repeat, and soft-deletes the row on
  `PENDING` (undo). States are joined **after** the ~4 s vendor cache so a bump
  is visible on the next 5 s poll; the daily 08:00 internal-cron job soft-deletes
  stale line states older than 7 days (no hard delete; safely beyond the 24 h
  paid cap). Completed straight tickets stay in `straightDockets` (no server
  hide): the client hides them in ALL/OPEN and shows them under DONE with the
  highlighted SERVED button tappable to undo. A state/dietary DB hiccup degrades
  gracefully (accepted trade-off, #415 item 8; board still renders).
- **Dietary/allergen map.** `lib/docket-dietary.ts` (+ `.server.ts`) batch-loads
  the local venue's live `MenuItem` rows with `swiftPosId`, matches them to
  docket `inventoryCode` trim + case-insensitively in memory, and unions
  `dietaryInfo` (`parseAllergens`) with recipe-derived allergens
  (`inheritedAllergensFromRecipe`) across duplicate codes. Unknown/unlinked
  codes stay neutral; the route returns the additive `dietary` map.
- **KVS board.** `KitchenDocketsClient` keeps the #312 freshness marker,
  window selector and 5 s `useLiveRefresh`, and adds per-dish
  COOK/READY/SERVED buttons (optimistic write, rollback + error on failure,
  who/when + waiting age), ALL/OPEN/DONE ticket filter, station/print-group
  filter (blank = UNSTATIONED), ticket age from the wall-clock anchor, allergen
  badges, indented instruction lines without status buttons, and
  unavailable/truncated notices. Open and straight tickets merge oldest-first by
  the wall-clock anchor (`opened`, else earliest line `addedAt`, invalid last,
  stable tiebreak). A straight ticket only counts as done from confirmed state
  (payload or saved PATCH response), so it never vanishes while a SERVED PATCH
  is in flight; tapping SERVED under DONE posts `PENDING` and returns it to
  OPEN. `canUpdate` hides the buttons when the viewer lacks
  `orders.orders.status`.
- **Deploy:** additive `prisma db push` only (new table + enum reuse
  `KitchenStatus`); no backfill, no local data migration, no SwiftPOS writes,
  no stock posting. Tests cover paid parsing/paging/refunds, dual-fetch soft
  fail + cache + post-cache state merge, PATCH scoping/no-op/undo/revive,
  dietary unions, and the KVS component.

### Built (KVS course headers, instruction chips, allergens + HHH-local holds, 2026-12 — #464)

- **Course / print-group sections.** `lib/swiftpos-dockets.ts`
  `docketCourseSections` groups lines into ordered print-group sections
  (first-seen print-group order, vendor order preserved inside each section,
  raw first-seen print-group label + per-section dish count; headers hidden when
  a ticket has one group). Instructions stay attached to the dish above when
  their print group is blank or matches the dish above; a different print group
  joins its own section. Pure `docketSplitHints` flags 2+ open-table tickets at
  the same table/booking sharing a print group with an
  `SPLIT HINT · N TICKETS · <GROUPS>` card badge (HHH-local heuristic; straight
  tickets excluded).
- **Line-level STATION filter.** Ticket inclusion is unchanged
  (`docketMatchesStation`), but other-station lines inside a shown ticket render
  dimmed with an `OTHER STATION` tag; `UNSTATIONED` behaves the same for blank
  print groups (`docketStationMatches` / `docketLineMatchesStation`).
- **Instruction chips + allergen union.** `lib/docket-instructions.ts`
  `parseDocketInstruction` conservatively classifies plate counts (`N`,
  `N PLATES`, `PLATES N`, `N X PLATES`, 1–99), hold phrases (LINE vs TICKET
  scope) and exact `ALLERGENS` lexicon names; everything else is GENERIC and
  the raw description is always rendered verbatim (`GLUTEN FREE` / `NUTS` stay
  generic). `annotateDocketInstructionLines` stamps additive `DocketLine` fields
  (`instructionKind`, `plateCount`, `instructionHoldScope`,
  `instructionAllergens`). Instruction rows show a `PLATES ×N` badge and a
  `HOLD` / `HOLD · WHOLE DOCKET` chip, and their recognised allergens merge
  onto the dish chip row (`mergeDocketAllergenChips`,
  `docketDishInstructionAllergens`) in warning style while local menu allergens
  stay gold; orphan allergen instructions show their own chip.
- **HHH-local holds.** Additive `prisma db push` only, no backfill:
  `SwiftPosDocketLineState.heldAt`/`heldById` (line hold) and
  `SwiftPosDocketHold` keyed `(venueId, source, transactionId)` (unique across
  soft deletes) for whole-ticket `HOLD ALL`. `PATCH
  /api/admin/swiftpos/dockets/status` accepts `action: HOLD|UNHOLD`,
  `target: LINE|TICKET` with the same guard (`orders.orders.status`), venue
  scope, caps, no-op, and P2002 retry as status writes; status writes never
  clear the hold, a PENDING status undo on a held line keeps it live, and
  UNHOLD on a hold-only row soft-deletes it. `loadDocketLineStates` keeps held
  PENDING rows; `loadDocketTicketHolds` merges ticket holds after the vendor
  cache; the daily prune also soft-deletes stale ticket holds. Board: dish
  `HOLD`/`UNHOLD`, header `HOLD ALL`/`UNHOLD ALL`, `HELD` chip + dim on held
  lines, `ON HOLD` chip, held lines excluded from the waiting-age alert, and a
  held straight ticket stays visible after every dish is SERVED.
- **Deploy:** additive `prisma db push` only (two nullable columns + one table);
  no backfill or migration. No SwiftPOS writes, no stock posting. Tests cover
  course grouping/attachments, station matching, split hints, instruction
  parser, allergen union, hold derivation/alert/straight-completion exclusion,
  loader/prune, PATCH hold scoping/no-op/undo/revive, and the KVS component.

### Built (KVS cook totals — $0 modifiers + component portions, 2026-12 — #467 PR4)

- **Additive `composition` map on `GET /api/admin/swiftpos/dockets`.** Pure
  `lib/kvs-prep-totals.ts` `buildKvsCompositionMap` (with the server loader
  `lib/kvs-prep-totals.server.ts` reading the local venue's live `MenuItem`
  option groups/choices/child products) maps normalised keys to
  `{ role: PARENT | COMPONENT, productName, choiceName, parent: { itemId,
  productName } | null, componentQty?, quantityBasis?, choiceId?, itemId? }`
  (a single owner stays a bare entry; a shared key becomes an array of every
  owner — #667, no first-wins):
  the parent product's `swiftPosId` -> PARENT (carrying its local `itemId`),
  each choice's `swiftPosCode` ($0 PLU / instruction text) and child product
  `swiftPosId` -> COMPONENT. A component entry wins when a key is shared with a
  parent product code (a standalone sale still counts as its own dish). Loaded
  **post-cache** alongside `dietary` (best-effort — a local DB error degrades
  to `{}`), never cached with the vendor read. No schema change, no SwiftPOS
  writes.
- **Pure `buildKvsCookTotals`.** An explicit SwiftDOSnet #109 parent link
  (`parentDetailId` on kitchen dockets, `parentLineCounter` on paid lines) or
  `parentInventoryCode` is preferred; otherwise attaches instruction / `$0`
  component lines to the nearest preceding dish in the same print group (blank
  instruction print group follows the dish above; a different print group
  never attaches, as in #464 `docketCourseSections`); matches choices by
  `swiftPosCode` against the line's PLU text / description / code and child
  products by `swiftPosId`. A shared modifier/instruction key resolves against
  the preceding dish's parent `itemId`; with no unique matching owner it is
  listed as an ambiguous unmatched modifier instead of guessed. Aggregates
  open-table + in-window straight tickets into parent dish rows and
  modifier/component portion rows (e.g. `FRIES ×12`, `HALF-FRY ×3`, set-menu
  mains/desserts/platters). A component portion contributes `parent line qty ×
  componentQty` (same documented basis rule as the sales rollup: `PER_COVER` =
  parent sold qty, `PER_ITEM` = one per set sale). A component line with no
  preceding dish is counted as its own dish row. **SERVED lines are excluded**
  (including a SERVED parent's attached instructions/component lines). The
  STATION filter is respected (attached lines ride their parent's station).
  Unrecognised instruction text is listed separately as `UNMATCHED MODIFIERS`
  (count weighted by parent line qty), never silently dropped. System rows are
  ignored.
- **Board.** `KitchenDocketsClient` renders a read-only **COOK TOTALS** panel
  computed client-side from the same 5 s poll (`DISHES` + `MODIFIERS /
  PORTIONS`, plus `UNMATCHED MODIFIERS`); no printing, no new route. Caption
  states `OPEN + PAID IN WINDOW · SERVED EXCLUDED` and
  `STATION FILTER APPLIED` when a station is selected. Attribution is an
  HHH-local heuristic (SwiftPOS reports no vendor parent-line id).
- **Tests:** `lib/kvs-prep-totals.test.ts` (map build, attribution, basis
  expansion, print-group boundary, SERVED exclusion, station filter, unmatched,
  standalone component), `lib/kvs-prep-totals.server.test.ts`,
  `swiftpos-dockets.server.test.ts` (post-cache composition + failure),
  dockets route `composition`, and the `KitchenDocketsClient` cook-totals
  panel.

### Built (shared vendor response cache, 2026-12 — #374)

- **Server-side short cache** (`lib/server-ttl-cache.ts`,
  `lib/swiftpos-route-cache.server.ts`) wraps only the SwiftPOS vendor reads in
  `GET /api/admin/swiftpos/sales` (**~60 s**) and
  `GET /api/admin/swiftpos/dockets` (**~4 s**). It is keyed by resolved venue +
  normalised query + a non-secret connection fingerprint (base URL + auth mode +
  a truncated token hash — the raw token is never in a key), uses single-flight
  de-duplication so concurrent managers share one vendor call, and caches only
  successful reads (a thrown loader or `ok: false` report is never stored).
  In-process only (one cache per app instance; no Redis / new table).
- **Guards and metadata.** Auth, grant, venue scoping and the identity handshake
  (`MISMATCH` / `AUTH_REQUIRED` → 409) run **before** the cache on both routes,
  so a cached hit can never skip them. `?refresh=1` bypasses the cache for a
  manual refresh. Responses keep the original vendor read time — sales adds
  `fetchedAt`, dockets keeps `generatedAt`/`from`/`to` from the cached fetch and
  (since #312) adds `fetchedAt`, `freshness` and `cached`.
  `drawdown` is local post-processing and does not split the sales cache.
- **Dashboard coordinator (#374).** `DashboardClient` registers its live sources
  (`/dashboard`, `/overdue`, `/dashboard/widgets`) on one shared refresh
  coordinator (`lib/use-dashboard-refresh.ts`): ~60 s cadence re-armed after the
  tick work settles, paused while the tab is hidden, due-source refresh on
  focus/visibility-change, manual **REFRESH** (future vendor sources pass the
  cache-bypass flag), per-source abort/stale guard and a one-shot layout fetch.
  A transient failure keeps the last good data and shows `REFRESH FAILED —
  SHOWING HH:mm DATA`; the header shows `LAST UPDATED HH:mm`.

### Built (trading day + scheduled morning pull, 2026-12 — #123)

- **Per-venue settings.** `Venue.swiftPosTradingDayStart` (`HH:mm`, default
  `06:00`) and `Venue.swiftPosSalesPullTime` (`HH:mm`, default `06:05`),
  editable in **Settings → SWIFT POS → SALES** (HH:mm validated, blank → default,
  malformed → 422). A saved SwiftDOSnet URL is the opt-in (no enable toggle).
- **Trading-day range.** Blank `from`/`to` on `GET /api/admin/swiftpos/sales`
  default to the venue's current trading day (`TRADING DAY <date> · 06:00–06:00`)
  instead of calendar today; explicit dates are unchanged. Pure helpers in
  `lib/swiftpos-trading-day.ts` (venue-local clock via `Intl`, DST/month/year
  rollovers, `tradingDayKey`, `lastCompletedTradingDayKey`, `isSalesPullDue`,
  caption + time normalisers). The vendor `from`/`to` stay date-only, so HHH
  picks the day key but cannot re-bucket 00:00–06:00 lines — verify against
  SwiftPOS's 06:00 day-end report in the #221 smoke test.
- **Run log + cache.** Additive `SwiftPosSalesRun` (`RUNNING | COMPLETE |
  PARTIAL | FAILED`, unique `[venueId, tradingDay]`, soft delete, attempts,
  duration/calls/warnings/error, `triggeredBy CRON|MANUAL`, actor, shaped
  `report` JSON). One row per day is the idempotency claim (unique insert or
  conditional `updateMany` reclaim of a stale `RUNNING` row older than 30 min,
  max 2 attempts). Manual RETRY re-runs `FAILED`/`PARTIAL` in place and keeps
  the last good report; `COMPLETE` returns **409 `ALREADY PULLED`**. `FAILED`
  is never auto-retried.
- **Scheduler.** Internal cron every tick (self-gated from the DB per venue):
  due at the venue-local pull time, pulls the just-closed trading day
  (`from = to = lastCompletedTradingDayKey`), catches up one missing day per
  tick within 7 days, skips demo/inactive/no-URL venues, isolates failures,
  makes no calls when none are configured. External fallback:
  `GET/POST /api/cron/swiftpos-sales` (`CRON_SECRET`, `?force=1` bypasses the
  pull-time gate only). Routes: `GET/POST /api/admin/swiftpos/sales/runs`
  (`ops.inventory.view`, MANAGER venue-locked) for history/state + manual RETRY.
- **UI + dashboard.** SALES shows the TRADING DAY / SALES PULL TIME editor, a
  LAST PULL strip (status, trading day, finished age, calls, duration, warnings,
  error, RETRY) and the stored morning report on open with an `AS PULLED <time>`
  badge. Dashboard ATTENTION adds `SWIFT POS SALES — <error>` (red for FAILED,
  amber for PARTIAL/TRUNCATED or a missing day once the venue has history;
  suppressed while `SWIFT POS LINK` is showing; quiet on a never-run venue).
- **Shared builder.** `buildSalesReportPayload()` in `lib/swiftpos-sales.server.ts`
  shapes the manual route and scheduled pull from the same code; nothing is
  written to SwiftDOSnet or stock. Deploy: additive `db push` only, no backfill.

### Built (print-group scoped live dockets + local print groups, 2026-12 - #630)

- **Local print groups + printers (HOSPO-owned).** Additive models
  `SwiftPosPrintGroup`, `SwiftPosPrintGroupCategory`, `SwiftPosPrinter` and
  `SwiftPosPrinterPrintGroup` (consumer-venue-scoped, `prisma db push` only, no
  backfill). Settings → SWIFT POS → **PRINT GROUPS** (`SwiftPosPrintGroups`)
  creates/renames/deletes groups (optional SwiftPOS print-group number),
  assigns/moves SwiftPOS product categories (category key `#<categoryNumber>`,
  fallback normalised name; optional label; one group per category), and shows
  what SwiftDOSnet has (`GET /api/print-groups`, §5.12; old builds fall back to
  `/api/lookups` + `/api/product-filters` + `/api/products`). **IMPORT / COPY
  FROM SWIFTPOS** copies missing groups/categories idempotently and never moves
  an existing mapping (a manual move wins). `printerMapping.available` is false
  in v1, so printers (name + attached print groups) are managed locally for
  future device/screen routing — no print driver yet. Routes under
  `/api/admin/swiftpos/print-groups` (+ `/[id]`, `/[id]/categories`,
  `/[id]/categories/[categoryId]`, `/import`) and
  `/api/admin/swiftpos/printers` (+ `/[id]`), guarded `ops.menus.view` /
  `ops.menus.edit`. Deploy: additive `db push` only.
- **Docket print-group resolution + scoping.** Raw `printGroupNumber` is kept on
  every line (open-table + paid; 0/20 included) and `parseProducts` reads
  `printGroup` + `stockCategory`. `lib/docket-print-groups.ts` resolves a line to
  a HOSPO group: **manual category mapping** (via a short-cached SwiftPOS
  product catalogue, fetched only when a venue has category mappings) → line
  `printGroupNumber` → line `printGroup` label → `null` (UNMAPPED); instructions
  follow their dish. `GET /api/admin/swiftpos/dockets` resolves post-cache,
  best-effort (DB/catalogue failure degrades to UNMAPPED) and adds `printGroups`
  + per-line `printGroupId`. The DOCKETS board and dashboard **LIVE KITCHEN
  DOCKETS** widget each get a PRINT GROUP selector (`ALL / PASS`, each HOSPO
  group, `UNMAPPED`) remembered per device/browser in localStorage keyed per
  venue (a missing/removed group falls back to ALL / PASS); a scoped screen
  shows only that group's lines, hides tickets with none, and the widget
  summary/cook totals respect the scope. Unmapped lines stay visible under
  `UNMAPPED`.
- **Location stopgap.** Docket cards show the location name (`locationName`,
  fallback `LOCATION <n>`). The DOCKETS board adds a client-side **LOCATION**
  filter that keeps untagged tickets (`NO LOCATION` badge + `UNTAGGED KEPT`
  note) rather than dropping them; the dashboard location filter is unchanged
  (paid receipts only) with updated wording `OPEN DOCKETS SHOW ALL LOCATIONS`.

### Built (promotions / discounts / happy hours import + discount reporting, 2026-12 - #671)

- **Definitions imported read-only** from SwiftDOSnet `GET /api/promotions`
  (contract §5.13, SwiftDOSnet #107/#108/#110): six sections — `promotions`
  (nested `items`), `happyHours` (nested `items`), `discounts`, `mixAndMatch`
  (+ `familyProducts`), `combos` (+ `links`/`sizes`) and `priceLevels`. Raw
  vendor values/ids/types are kept verbatim (no invented enums; blank CSV
  locations are not "all"). Additive, consumer-scoped models
  `SwiftPosPromotion` (`section` discriminator + `externalId`, normalised core
  window/items/detail + `raw` full row, soft delete, unique
  `[venueId, section, externalId]`) and `SwiftPosPromotionSyncState` (claim
  lock + last sync outcome/counts). `prisma db push` only, no backfill; both
  tables restore after `Venue`.
- **Pure brain + sync.** `lib/swiftpos-promotions.ts` parses the envelope
  tolerantly (camel/Pascal; malformed/missing sections flagged), computes
  `ACTIVE | UPCOMING | ENDED` from unzoned venue-local wall-clock fields (no
  `new Date()` on vendor strings) and plans create/update/unchanged/revive/
  deactivate (deactivate only on a complete, clean fetch).
  `lib/swiftpos-promotions.server.ts` `syncVenuePromotions` resolves the
  source, checks identity, claims the lock, fetches `GET /api/promotions`,
  writes in one transaction and returns `OK | NOT_AVAILABLE | AUTH_FAILED |
  FAILED | BUSY`. Routes `GET/POST /api/admin/swiftpos/promotions`
  (`ops.menus.view` / `ops.menus.edit`, strict venue scope on POST). Settings
  → SWIFT POS → **PROMOTIONS** shows the six sections, counts, lifecycle chip
  and last sync/error; ALL VENUES is read-only; an older build shows the
  honest NOT AVAILABLE copy.
- **Discount reporting (stock unchanged).** `GET /api/admin/swiftpos/sales/report`
  sends `?discounts=true` and surfaces the additive `discounts`
  (`[{ kind, id, lines, receipts, amount }]`) and nullable `promotionPricing`
  blocks on the `/admin/sales` report + explainer; totals/reconciliation are
  unchanged. Discount / Kids Eat Free lines are already negative child lines
  inside product gross and **never draw stock** — consumption still expands
  only matched product/serve lines.

### Still to do

1. **Tailscale onboarding + API-only filter** documented (§8 of
   `SOP-SWIFTPOS.md`); the vendor USB kit / wizard rebuild remains
   `Smartcile/SwiftDOSnet#42` / `#61`.
2. **Posting itself** (P1 of #116) — the ledger models and a read-only preview
   are built; day-close posting, reversal, the ON HAND column and the
   `ops.inventory.movements` / `ops.inventory.adjust` grants are not. Nothing
   mutates `totalQty` (it stays the physical count).
3. **Vendor day boundary** — the trading-day setting and pull are built (#123),
   but SwiftDOSnet's `from`/`to` are date-only, so HHH cannot re-bucket
   00:00–06:00 lines. The 06:00 day-boundary check remains a #221 smoke-test
   follow-up; if the vendor is calendar-date only, raise a paired SwiftDOSnet
   issue for a trading-day offset / time params.
4. **Repeatable `location`** — flip `REPEATABLE_LOCATION` in the sales route once
   the vendor ships `?location=1&location=2`, so a multi-location report is one
   call per terminal instead of one per combination.

> **Important:** SwiftPOS's own `RecipeTable` / `EJRecipeUsageTable` are **empty**,
> so SwiftPOS does not supply recipe drawdown — consumption must be computed here
> from our serve spec. Do not expect the POS to hand it over.

---

## 9 · The menu builder — groups, stock lines, sizes & live preview (built 2026-10-06)

The Menus page was rebuilt from a modal into a **full-width builder** with a
**live plain-text preview** on the right (the printed-menu look — groups, items
and their size/price columns). See `components/admin/MenuBuilder.tsx` +
`MenuPreview.tsx`.

### Model

- **`MenuGroup`** — a grouping *inside* a menu ("TAP BEER", "PIZZA"). Purely
  presentational: it orders and labels the lines. Soft-deleted; removing one
  un-groups its lines.
- **`MenuMenuItem` is now polymorphic** — a line is EITHER a product
  (`menuItemId`) OR a stock item (`inventoryItemId`), never both. It also
  carries `groupId` and, for **stock lines**, `sizeOptions` JSON
  (`[{ label, price }]`). **#666 Phase 4:** adding new stock lines is hidden
  in the builder and existing `inventoryItemId` lines are flagged
  `LEGACY STOCK LINE` (still readable/saved) — new drinks should be a product
  with serving options. No schema drop or data migration.
- **Product sizes live on the product** (`MenuItem.variations`, shared across
  every menu it is on) — authored here or in the recipe editor, and pushed to
  WooCommerce as variations. Stock-line sizes live on the line (`sizeOptions`).
- Pure brain: **`lib/menu-lines.ts`** (`cleanSizes`, `variationSizes`,
  `lineSizes`, `groupMenuLines`, `formatSizePrice`) — Prisma-free, shared by the
  builder, the preview and the server. `lib/menu-lines.server.ts` holds the
  `menuInclude` + `shapeMenuLine` read shape.

### "ITEM LINKS" (was "LINK TO WOO")

The recipe editor's `LINK TO WOO` section is renamed **ITEM LINKS** and now
brackets the whole POS relationship in one place: the WooCommerce product
(category, image, variable sizes), the **SwiftPOS code** (`MenuItem.swiftPosId`,
now editable + saved through the recipe route) and the **serve spec**
(`MenuItemServesEditor`) so consumption is authored where the product is.

### Routes

| Route | Methods | Purpose |
|---|---|---|
| `/api/admin/menus` | GET | Menus with groups + shaped lines (product **or** stock) |
| `/api/admin/menus/[id]` | PUT | Save groups + lines (diffed by id; temp group ids resolved) |
| `/api/admin/menus/options` | GET | Products **and** inventory for the builder's ADD ITEM search (one `ops.menus.view` guard) |
| `/api/admin/menus/cogs` | POST | Batch COGS per product (`{ menuItemIds }` → `{ cogs }`) for the builder |
| `/api/admin/menu-items/[id]/sizes` | PUT | Save a product's shared size/price options (merges `wooVariationId`, pushes) |

### Serving days & hours (#470, built 2026-12)

A menu can declare optional weekly serving windows in **`MenuServingWindow`**
(`menuId`, `dayOfWeek` 0=Sun..6=Sat, `fromTime` "HH:mm", nullable `toTime`
"HH:mm", unique `[menuId, dayOfWeek, fromTime]`; rows replaced wholesale on save,
no soft delete). **Zero windows = always available**, so existing menus are
unchanged. Times are venue-local wall clock, no overnight wrap (`toTime` must
be after `fromTime`; blank `toTime` = end of day).

- Pure brain **`lib/menu-availability.ts`** — `validateServingWindows`,
  `isMenuServedAt` (inclusive boundaries; empty = served), `describeMenuServing`
  (`MON–FRI 11:30–14:30 · SAT–SUN 09:00–14:00`), `describeNextMenuServing`
  (`OPENS THU 11:30`), `menuServingViolation` (timed or date-only). Adds
  `OUTSIDE_SERVING_HOURS` to `ViolationKind` in `lib/menu-rules.ts`.
- `POST/PUT /api/admin/menus` accept `servingWindows` (invalid → 400; PUT
  omitted = untouched, `[]` = clear, array = replace, handled even when
  `groups`/`items` are omitted). `menuInclude` returns the ordered windows.
- Menu list shows the serving summary (`ALWAYS AVAILABLE` when none) and an
  amber `CLOSED NOW · OPENS …` badge for an active menu outside its hours
  (venue timezone). The builder has a `SERVING HOURS` section (`ALWAYS
  AVAILABLE` default, per-day toggles + FROM/TO rows, live `AVAILABLE NOW` /
  `NOT AVAILABLE NOW — OPENS …` line).
- **Orders hard-block:** `POST /api/admin/orders` appends the
  `OUTSIDE_SERVING_HOURS` violation to the existing 422 `violations[]` shape;
  `NewOrderModal` shows it in MENU RULES and disables CREATE ORDER. A
  missing/unparseable `serviceTime` falls back to the date-only check.
- **Events/BEO warn only** (`EventBuilder`, `WorkerEventsClient`, menu pickers in
  `BeoBlockEditor` / `EventTemplatesPanel`) — serving labels + an amber warning,
  never blocking save/push or `event-booking`. Guides show the label in the
  source-menu picker only. Public API filtering is handled by the service link
  (#471, below).
- Deploy: additive `prisma db push` only (`MenuServingWindow`); no backfill.

### Service menus — availability restrictions (#471, built 2026-12)

A `Service` can attach zero or more local menus through the additive
**`ServiceMenu`** junction (`serviceId`, `menuId`, `sortOrder`, `createdAt`,
`deletedAt`; unique `[serviceId, menuId]`, index `[menuId]`; soft link revived
in place on re-add). Existing services have zero attachments, so nothing
changes until a menu is attached.

- **Rule (D1)** — a menu attached to at least one live (active, not deleted)
  service is offered only while one of those services runs on the date (union;
  `ServiceSlot` + `ServiceException` honoured). A menu attached to no live
  service stays unrestricted; inactive/soft-deleted services count as not
  running. Pure brain **`lib/service-menus.ts`**: `normaliseMenuIds`,
  `serviceRunsOnDate`, `menuAvailabilityOnDate`, `describeMenuServices`,
  `menuRestrictionWarning` and the read-shape helpers; server glue
  `lib/service-menus.server.ts` holds the shared includes, live-venue menu
  validation and the transactional link replace.
- **Admin API** — `GET /api/admin/services` and `[id]` include
  `menus: [{ id, name }]`; `PUT /api/admin/services/[id]` accepts optional
  `menuIds` (omitted = untouched, `[]` = clear, array = replace; every id must
  be a live menu in the service's venue, else 400). `GET /api/admin/menus` and
  `[id]` (plus `/api/worker/events/refs` and guide link targets) add
  `services: [{ id, name }]` for live active services.
- **Public API** — `/api/public/config` and `/api/public/availability` add per
  service `menus: [{ id, name, description, minPax, maxPax, pricingMode,
  pricePerPerson }]` from live attached menus in the service's venue ordered by
  `Menu.sortOrder, name`; inactive/deleted/cross-venue menus are excluded.
  `/api/public/availability` returns `menus: []` for a closed service date.
  `wooCategoryId` / `wooCategoryName` / `menuName` are unchanged.
- **Admin UI** — `ServicesClient` modal has a MENUS checklist (fail-soft: a 403
  on the venue menu list leaves existing attachments untouched and omits
  `menuIds` from the save); service cards show `n MENUS: …`.
- **Advisory elsewhere (D2/D3)** — `NewOrderModal` labels services and shows an
  advisory warning when a restricted menu's services are not running on the
  order date (never 422s/blocks save); event/BEO/worker-event menu pickers and
  the guide source-menu picker badge restricted menus (`SERVICES: …`).
- Deploy: additive `prisma db push` only (`ServiceMenu`); no backfill.

### Inventory deep form

The dead `QTY` inputs beside COUNTING UOM / ORDERING UOM were removed — the
counting unit is canonical and only **PAR LEVEL** carries a number (in the
counting unit).

---

## 10 · Item-list redesign + COGS (built 2026-10-07)

The builder was reworked into a **group → item list** with no nested box chrome:

- **Flat sections, no blocks.** Menu name / status / description / Woo category
  sit at the top with plain spacing; groups are a coloured header + indented item
  rows. The old per-line bordered card and the inline SIZES sub-panel are gone.
- **PAX is opt-in.** A `PAX RANGE: ON/OFF` toggle reveals MIN/MAX; off (the
  default) stores `null`, `null`.
- **Drag-and-drop.** Item rows are HTML5-draggable: drop on another row to
  reorder (and adopt its group), or on a group header to re-file. `UNGROUPED`
  is a drop target too. `↑`/`↓` still reorder groups.
- **List prices + COGS per row.** Each product row shows its list prices and
  `COGS $x.xx · M n%`; `EDIT` opens `MenuLineEditor` — a focused popup that
  edits the fields the menu owns (price, sizes, min/max, group, active), shows
  COGS vs the ex-GST price, and offers `ITEM LINK` (the serve spec).

### COGS — `lib/menu-cogs.ts` + `lib/menu-cogs.server.ts`

Pure brain + DB half. `costPrice` is taken as the price for **one
`InventoryItem.unit`** (`$8.50 / KILOGRAM`, `$5.20 / LITRE`, `$0.45 / EACH`).
`explodeRecipe` reports each ingredient canonically (GRAMS when the item has a
density / unit-weight bridge, else the line dimension's base unit); the pure
`costOfCanonicalQty` converts that to the item's cost unit (bridging through
density / unit weight when the cost unit's dimension differs). A product with a
linked **recipe** is costed per yield unit; otherwise its **first serve** (a
stock pour or a recipe) is costed. `POST /api/admin/menus/cogs` batches it for
the ids the builder is showing, so a menu page never explodes every recipe up
front. `priceExGst` (15% NZ default) and `grossMarginPct` render the comparison.

## 11 · Menu import from a PDF — contract, editable preview & idempotency (Phase 1, built 2026-11)

The app has no backend LLM. `⬆ IMPORT MENU` (Menus page) implements the same
copy-paste pattern as the Pantry Bible density helper:

1. Copy the generated prompt (or download it as `.md`) into any LLM with the PDF
   menu attached.
2. Paste the JSON answer back (or load a `.md`/`.json`/`.txt` file).
3. Review and **edit** the preview before importing: AREA/GROUP, sizes and
   detected option deltas per item, rename groups/items, move items between
   groups, reorder groups/items, include/skip per line. Selection is keyed by a
   stable generated draft id, so renaming a row never loses its tick.
4. Import into a **new** menu or append to an **existing** menu. A summary card
   shows `created / matched / lines added / lines updated / skipped` and the
   warnings.

### The import contract (`lib/menu-import.ts`)

Each item carries `name`, `price`, `description`, optional `sizes`
(`[{ label, price }]`) and optional `options`
(`[{ name, required, min, max, choices: [{ name, priceDelta }] }]`). Groups carry
`name` + `area`; when the answer comes back **flat**, item-level `group` / `area`
buckets the rows. Prices and deltas are parsed tolerantly (`$3`, `+3`, `3.00`).
One product is kept per **normalised name** (trimmed, internal whitespace
collapsed, uppercased). The parser returns **structured issues** for a missing
price, missing description, missing size price, missing group and duplicate
names, plus the `MATCH` / `NEW` / `AMBIGUOUS` badges.

### Dietary is not imported

`dietary` was removed from the prompt, parser, preview and route. Allergens come
from the product/recipe, never from an LLM answer. Matched products keep their
stored `dietaryInfo`; new products start blank. The preview and summary both show
**DIETARY NOT IMPORTED**.

### Options are imported (Phase 3)

Parsed option groups/choices are mapped onto the product option model (§12).
Each group is sanitised with `lib/menu-options.ts` (`normaliseOptionGroups` +
`validateOptionGroup`); an invalid group (no choices, `maxSelect` beyond the
choice count, etc.) is **skipped and reported** in the summary warnings.

- **New products** get every valid group and choice.
- **Matched products** are **additive upsert by name**: missing groups and
  missing choices are created, soft-deleted rows are revived by their unique
  key, and the product's existing curated groups/choices are never overwritten
  or removed. Re-importing the same answer creates no duplicate option rows.
- The preview/summary no longer say options are "not yet imported"; the result
  card reports `optionGroupsAdded / optionChoicesAdded / optionsSkipped`.

### What gets written

- New products: `name`, `price` (falls back to the first size price), `description`,
  `variations` built from the imported sizes with `isVariable: true`, and their
  parsed option groups/choices.
- Matched products (same normalised name) keep their current price, description,
  allergens and curated options; no duplicate product or duplicate option is
  created, and only missing option groups/choices are added.
- `Menu`, `MenuGroup`, `MenuMenuItem`. A **re-import upserts the
  `(menuId, menuItemId)` line**, so it re-files/reorders the existing line instead
  of skipping it. Only lines included in the preview are touched.
- The response is the summary `{ menuId, created, matched, linesAdded,
  linesUpdated, skipped, optionGroupsAdded, optionChoicesAdded, optionsSkipped,
  warnings }`.
- Several existing products sharing the normalised name are reported
  **AMBIGUOUS** and skipped — never guessed.

### What does NOT happen

No WooCommerce writes (`wooProductId` stays null and the route never calls
`pushProduct`), no recipes, no stock drawdown, no dietary writes. Options are
price-only (no per-choice recipe/inventory links yet). New products surface
under **INVENTORY → MENU ITEMS** so a recipe/serve can be attached later.
Prices are GST-inclusive NZD. Re-importing the same answer produces 0 created
products, 0 new lines and 0 new option rows; counts only move when the edited
preview re-files/reorders a line or genuinely adds a missing option.

## 12 · Product option groups & choices (Phase 2, built 2026-11)

A product can carry **option groups** with **choices** that either **ADD** or
**REMOVE** a component — the Fish & Chips case: `SIDE: FRIES $0 / SALAD $0 /
FRIES + SALAD +$3` alongside `NO FRIES −$2`. Options belong to the **product**
(`MenuItem`), not the menu line, so every menu that shows the product shares the
same choices (matching how sizes and serves work).

### Models

- **`MenuItemOptionGroup`** — `menuItemId`, `name`, `minSelect` (default 0),
  `maxSelect` (default 1), `quantityBasis` (`PER_ITEM` default | `PER_COVER`,
  null = `PER_ITEM`), `sortOrder`, soft delete. Unique `(menuItemId, name)`.
- **`MenuItemOptionChoice`** — `groupId`, `name`, `priceDelta` (default 0),
  `action` (`ADD` | `REMOVE`, null = `ADD`; free-text like `quantityBasis`),
  `isDefault` (default false), `sortOrder`, soft delete. Unique `(groupId, name)`.
  Additive component-target fields (#461/#467): **one** target per choice —
  `menuItemId` (child product, set-menu component), `recipeId` (modifier recipe)
  or `inventoryItemId` + `qty` + `uomId` (direct stock drawdown) — plus
  `componentQty` (multiplier, default 1) and `swiftPosCode` (the `$0` PLU /
  instruction key SwiftPOS rings the component through). No target = a plain
  no-op choice for ADD; **a REMOVE choice requires a target**. `#666 Phase 3`
  adds `action` as an additive nullable column (`prisma db push` only).

Selection is expressed with `minSelect`/`maxSelect`:

| min | max | Meaning |
|---|---|---|
| 0 | 1 | Optional single choice (default) |
| 1 | 1 | Required single choice |
| 0 | n | Choose up to `n` |
| 1 | n | Choose between 1 and `n` |

Rules: `minSelect >= 0`, `maxSelect >= 1`, `minSelect <= maxSelect`,
`maxSelect <= number of choices`, and at most **one** `isDefault` when
`maxSelect === 1`. ADD upcharges are `priceDelta >= 0` (negative or invalid
input is floored to 0); REMOVE choices may carry a negative delta (e.g.
NO FRIES −$2) and `formatPriceDelta` renders the minus sign. REMOVE requires
one component target (product, recipe or stock item).

### Authoring

- Each product menu line's **EDIT → OPTIONS** opens `MenuItemOptionsEditor`,
  and **INVENTORY → MENU ITEMS** has an **OPTIONS** button on each product row
  (plus the selected product's action bar) that opens the same editor (#666
  Phase 3). The editor adds/renames/reorders/removes groups and choices, sets
  MIN/MAX, the per-choice **ADD / REMOVE** toggle, the signed price delta and
  the default. Editing a saved group/choice also shows the **QTY BASIS** toggle
  (PER ITEM / PER COVER) and, per choice, the **COMPONENT TARGET** picker
  (stock item / recipe / product, grouped and searchable), the target QTY,
  and the **$0 POS CODE** (PLU / instruction). Saving replaces the product's
  whole option set.
- `GET/PUT /api/admin/menu-items/[id]/options` (`ops.menus.view` / `ops.menus.edit`,
  MANAGER venue-locked). The GET returns each choice's `action`. The PUT is a
  **replace-set**: omitted groups/choices are soft-deleted, and a returning
  group/choice is **revived by its unique key** instead of failing on the
  unique constraint. Omitted `action` = ADD (stored `null`); REMOVE without a
  target is a 400. Component targets are venue-checked (missing/foreign
  product, recipe, stock item or unit → 400). **Option POS codes are
  product-owned (#667):** a `swiftPosCode` may belong to only one live choice
  and must not collide with any live product `swiftPosId` (including its own
  parent) — duplicates within the product, across venue products or against a
  product code are rejected with a 400 UPPERCASE error; soft-deleted rows are
  ignored and existing duplicates stay readable until edited. `buildOptionCodeOwnership`
  computes the same ownership table used by the rollup and consumption.
- `GET /api/admin/menu-items/[id]/options/targets` returns the narrow picker
  lists (venue products excluding the parent, recipes, stock items, units).
- Pure brain: `lib/menu-options.ts` (`normaliseOptionGroups`,
  `validateOptionGroups` — one target per choice, qty > 0, component qty > 0,
  REMOVE target required, negative delta on REMOVE only,
  `normaliseOptionAction`, `normalisePriceDelta` / `normaliseSignedPriceDelta`,
  `normaliseQuantityBasis` / `describeQuantityBasis`, `describeOptionGroup`,
  `describeOptionRule`, `formatPriceDelta`, `summariseOptionChoices`,
  `defaultOptionChoice`, and `resolveOptionCode(parent, code)` — interprets a
  SwiftPOS code per parent product: one live choice match → `OPTION` with its
  action/delta, several → `AMBIGUOUS`, the parent's own `swiftPosId` → `PARENT`,
  otherwise `NONE`).
- Menu read shapes carry `options` (`lib/menu-lines.ts` `ShapedMenuLine` /
  `lib/menu-lines.server.ts` `menuInclude`), and both `MenuLineEditor` and the
  live `MenuPreview` render the group rule + choices + deltas.

### Component drawdown (#461/#467, built 2026-12)

The **component carries the stock** — the parent keeps its own recipe/serves for
base items. Local order / reconcile / stock-posting preview drawdown resolves all
three targets through the shared loader `lib/order-drawdown.server.ts` +
`lib/order-drawdown.ts`: a `MENU_ITEM` choice draws via the child product's
recipe or single stock serve × `componentQty`, a `RECIPE` choice explodes the
recipe × `componentQty`, and an `INVENTORY_ITEM` choice draws `qty`/`uom` as
before. `loadChoiceDrawdowns` reads `action` live by choice id (no order
snapshot schema change) and carries it into `choiceDrawdownMap` /
`mergeDrawdown` with a sign: an ADD choice adds its component, a REMOVE choice
subtracts it from the parent's base build (including made-stock items drawn by
`explodeRecipeForDrawdown`), clamped at 0 with a warning when the parent build
did not contain the component or the removal exceeds it. Signed deltas survive
`normaliseOrderOptions` (`lib/order-options.ts`), so a REMOVE snapshot keeps its
negative price delta. A child product with no recipe/serve, or with several
serves and no recipe, is reported as an `UNRESOLVED_RECIPE` warning in the stock
preview rather than silently no-oping. **SwiftPOS consumption** matches a sale
code against `MenuItem.swiftPosId` or `MenuItemServe.swiftPosId` (#666 Phase
5): a serve-code match draws only that serve, a product-code match expands all
its serves (a parent sale never expands its option groups — no double draw),
and a code shared across products/serves is reported in `errors` and not
drawn. A matched recipe serve uses `explodeRecipeForDrawdown` (made-stock
rule) with its warnings in `errors`. Since #667 it additionally draws an
**unmatched** sale row whose code resolves to exactly one live option choice
through the same `loadChoiceDrawdowns` + `choiceDrawdownMap` helpers (stock,
recipe and child-product targets, signed ADD/REMOVE); a code claimed by more
than one choice or colliding with a product code is reported in `errors` and
not drawn.
`PER_COVER` means parent sold qty for POS and line qty for local orders; a
shared platter "serves 6 = one per set sale" is a single `PER_ITEM` component
quantity.

### SwiftPOS composition rollup (#461, built 2026-12)

`lib/swiftpos-composition.ts` (pure) groups matched product-sales rows under a
parent set-menu product: the parent's qty/gross/net are **left unchanged**, and
each component target (child product by `menuItemId`, or a `$0` choice matched
by its `swiftPosCode` against a matched sales row code) is nested with rung qty,
expected qty (`parent qty × componentQty`), attributed qty (bounded by expected)
and standalone qty (rung beyond expected, flagged with a caveat). Since #667
code ownership is computed from local products + choices: a choice whose code
is claimed by `>1` choice/product or collides with a product `swiftPosId` is
marked `ambiguous` and never claims `attributedQty` (rung + caveat shown).
When a sales row carries `parentInventoryCode` (SwiftDOSnet #109 line context)
the exact parent's rung is used instead of the global code total. Shared
components across parents, ambiguous codes, unmatched targets with no code, and
partial/truncated reports are surfaced as caveats — nothing is summed into the
parent total. Computed on request in `buildSalesReportPayload`
(`compositionRollups`, from the same local item read — no extra vendor call, no
persistence) and shown by `SwiftPosSalesClient` as a **SET MENU / COMPOSITION**
section (hidden when there are no groups). Per-receipt "where sold" is deferred
until the SwiftDOSnet endpoint; KVS cook totals (#467 PR4, after #464) are
built — see the KVS cook-totals section under §8.

### Import mapping & demo data (Phases 3–4, built 2026-11)

The PDF import now maps parsed options onto these rows (§11) and the demo seed
creates `FISH & CHIPS` with a required `SIDE` group (`FRIES $0 / SALAD $0 /
FRIES + SALAD +$3.00`) using fixed demo UUIDs. Re-running the seed revives the
demo rows instead of duplicating them.

### Not in Phases 2–4

Order/POS selection, kitchen modifiers, per-choice recipe/stock drawdown and
WooCommerce pushes remain out of scope (Phase 5, deferred). Component targets,
the SwiftPOS composition rollup and KVS cook totals landed later in
#461/#467; persisted receipts (PR 3) remain deferred until the SwiftDOSnet
historical receipt-lines endpoint.

## 13 — Event menu pricing: units, yields, minimums and lead times (#192, built 2026-11)

An event menu is sold in mixed units, so a BEO line now carries a **unit**
instead of being a bare `{ menuItemId, qty }`:

| Unit | Quantity | Example |
|---|---|---|
| `EACH` | the stored count | canapés, walk-n-fork items |
| `PER_PERSON` | the event's guest count (falls back to the stored count) | a 2/3-course set menu |
| `PER_PLATTER` | the stored platter count | a platter that "serves 4–6" |

**Money stays live.** A line stores only non-cash facts (`unit`, `servesMin`,
`servesMax`) in the block config and in `MenuItem` / `Menu` metadata; every total
is recomputed from the live `MenuItem.price` / `Menu.pricePerPerson` — the one
exception is an authored choice `priceDelta` (see the design note below).

**Product metadata (additive, nullable):** `MenuItem.pricingMode`
(`EACH | PER_PERSON | PER_PLATTER`) is the default unit for a new line,
`servesMin`/`servesMax` is the platter yield, `minQty` is the product default
minimum for a direct event line, and `leadTimeDays` is the notice required
before the event date. All null = today's behaviour.

**Packages reuse `Menu` + `MenuGroup`** (no separate package tables):
`Menu.pricingMode` + `Menu.pricePerPerson` make a menu a per-head set menu.
An event whose bound `Menu` is `PER_PERSON` gets **one** automatic priced line at
`pricePerPerson × guestCount` (unit `PER_PERSON`); a purged menu is reported as
a violation, never priced at $0. `MenuGroup.minSelect`/`maxSelect` describe how
many dishes the guest must / may pick. Those picks author on the priced block as
`config.packageChoices` and price on that same automatic line — they are
**included** in the per-head price, and a pick carrying a `priceDelta` adds it
on top. A second priced set-menu product line is never created for the picks; a
legacy per-line `choices` snapshot is folded into the package line, so a bound
menu cannot be charged twice.

**Design note — the one non-live cash fact.** Every price is live except a
choice's `priceDelta`. A pick's upcharge is a stored snapshot (a manual
"premium main +$8") captured when the pick is authored, exactly like an order
option snapshot; it is deliberately not re-read from a catalogue so a later
price change cannot silently rewrite an accepted quote. Everything else
(`MenuItem.price`, `Menu.pricePerPerson`) stays live.

**Rules.**
- A menu line's `MenuMenuItem.minQty` is authoritative over the product's
  `MenuItem.minQty` when the product is on the menu.
- Minimums apply only when something is ordered, and are **reported, never
  clamped** — a minimum breach does not silently change the total.
- Lead time compares the venue-local event date to today.
- A purged product or package is skipped and reported, never priced at $0.

**Readers.** The BEO PDF and the customer share page render the unit and yield
("3 PLATTERS · SERVES 4-6") and group the total by PER PERSON / PER PLATTER /
EACH. The KITCHEN copy keeps the platter counts with no money; the CLIENT copy
never shows internal minimums or lead times. The pre-order push (`WooOrder`)
does **not** opt into package pricing and is out of scope for #192.


