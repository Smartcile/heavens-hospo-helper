# Standard Operating Procedure: WooCommerce Integration Setup

---

## Status: WooCommerce sync is retired — gift cards only

> **RETIRED:** HOSPO OPS no longer syncs products, menus, orders, customers or
> auto-seating with WooCommerce (#60 Phase 0). The old app endpoints and screens
> for WooCommerce settings, CONNECT pairing, webhooks, product/order pull and
> push, the sync dashboard, pending-payment orders and the variable gift-card
> product editor were removed. The WordPress plugin no longer creates
> WooCommerce REST API keys or webhooks.
>
> Everything below under the **RETIRED** headings is historical reference only —
> do not follow those steps on current builds.

## Current flow: gift-card-only plugin (v0.8.0+)

The WordPress plugin (`resources/WooPlugin`) talks only to the HOSPO OPS app
with a venue API key. It never writes to the store and holds no WooCommerce
REST credentials.

### 1. Link the store's gift-card category in HOSPO OPS

1. In **WooCommerce → Products → Categories**, find the category that holds
   the store's gift-card products. Copy its numeric **category id** (it is in
   the edit URL) and its **name**.
2. In HOSPO OPS open **Admin → Gift Cards** (`/admin/gift-cards`) and click the
   top **WOOCOMMERCE** button.
3. Enter the **GIFT CARD CATEGORY ID** and **CATEGORY NAME** by hand and click
   **SAVE LINK**. No WooCommerce connection is used.
   - The route is `GET/PUT /api/admin/gift-cards/woo-settings`; listing needs
     `performance.giftcards.view`, saving needs `performance.giftcards.issue`.
     Managers are locked to their active venue; ADMINs must pick a venue
     (`ALL VENUES` is refused). The id must be a positive whole number and the
     name is trimmed (max 100 characters).
   - **Leave the id blank and save to unlink** — the name is cleared too.
4. `/api/public/config` serves the stored link to the plugin as
   `giftCardCategoryId` / `giftCardCategoryName` (the `Venue.giftCardWooCategoryId`
   / `giftCardWooCategoryName` columns).

### 2. Configure the WordPress plugin

1. Install/update the plugin from `resources/WooPlugin` (v0.8.0+).
2. In WordPress Admin open **HOSPO OPS** in the admin menu.
3. Enter the **HOSPO OPS APP URL** and an **API KEY** generated in HOSPO OPS at
   **Settings → GENERAL → EXTERNAL API** for that venue (named e.g.
   `WEBSITE PLUGIN`; shown once). Click **SAVE**.
4. Click **TEST CONNECTION** — it fetches `/api/public/config`, shows the venue
   and its active services, and now also shows the linked gift-card category
   (`NOT LINKED` when none is set).
5. There is no CONNECT / DISCONNECT button and no webhook setup any more.

### 3. How gift cards behave on the store

- **Linked category:** a cart containing a product from that category shows
  the optional **Gift card message** field at checkout (saved on the order as
  `_hospo_gift_card_message`).
- **Order emails:** issue the card in HOSPO OPS from the pushed purchase
  (**Admin → Gift Cards → WOO PURCHASES → ISSUE**, on a PAID purchase with the
  customer details, summed amount and message already filled in). The customer
  and admin new-order emails for a paid store order then attach the card's PDF
  fetched from the app (`/api/public/orders/<orderId>/gift-card-pdf`). While the
  purchase is still pending the endpoint returns 404, so the email sends
  without a PDF; resending after ISSUE attaches it.
- **Order edit screen:** a paid order in the linked category shows a **GIFT
  CARD** box with **VIEW GIFT CARD PDF**, **RESEND GIFT CARD EMAIL** and
  **SYNC NOW / RETRY SYNC** (the resend is the same flow used after a card is
  replaced in the app). An unpaid order says the PDF is issued once payment is
  confirmed and the card is issued in the app. The box also shows the last
  sync status/error.
- **Unlinked category:** no checkout gift-message field, no purchase push, no
  PDF attachment, no admin gift box and no resend. The plugin never guesses by
  SKU or product name.
- **Dining details / booking widget:** the checkout dining-details fields and
  booking-only widget (`[hospo_booking]`) are unchanged; note that the app no
  longer imports those store orders because order sync is retired.

### 4. WooCommerce gift-card purchases (v0.7.0+)

Gift-card orders push **directly from the plugin to the app** with the venue
API key — no WooCommerce REST keys, no CONNECT, no webhooks.

> **PDF resolution + legacy orders:** the public endpoint
> (`/api/public/orders/[wooOrderId]/gift-card-pdf`) resolves a
> `GiftCardWooPurchase` row **first**, and only falls back to a legacy
> `WooOrder` link when no purchase row exists for that store order id. A
> legacy order pushed after upgrade is therefore governed by its purchase row
> (404 while PENDING/CANCELLED/VOIDED) even if an older card still points at
> its `WooOrder` link.

1. The plugin schedules a background push (~5 s, never blocks checkout) when
   an order is created, paid, changes status or is refunded, **only** when the
   order contains a gift-card line from the linked category and the category
   is linked. It pushes
   `POST /api/public/woocommerce/gift-card-orders` with the store order id,
   status, paid/paidAt, customer name/email, gift-card message, order total,
   refunded total and a snapshot of the gift-card lines.
2. The app strictly validates and caps the payload and idempotently records
   one `GiftCardWooPurchase` per `(venueId, wooOrderId)`:
   - `PENDING` (paid or unpaid) — shows in **Gift Cards → WOO PURCHASES**
     (top **WOO PURCHASES** button popup) as `PAID — READY TO ISSUE` or
     `UNPAID`.
   - **ISSUE** (needs `performance.giftcards.issue`, paid only) consumes the
     next premade card via `issuePremade` with the summed gift-line amount,
     customer and message, links it to the purchase and logs history. No
     `WooOrder` stub is created and `GiftCard.wooOrderId` stays null; the
     admin card list still shows the purchase order number (`WOO #...`).
   - **SwiftPOS controls the credit (Q1=B).** After ISSUE the card shows its
     expected face value and **AWAITING SWIFT POS CREDIT** — it is not
     spendable in HHH: redeem/reset/replace and amount/status edits are
     blocked server-side (admin + worker), and the card list/modal/worker UI
     show the badge and hide redeem. Staff load/redeem the credit in SwiftPOS
     against the card number. Once the existing SwiftPOS gift-card activity
     sync records a POS balance snapshot on the card
     (`swiftPosBalanceSyncedAt` / `swiftPosPointsBalance`), the derived state
     flips to **SWIFT POS CONFIRMED** (or `EXPECTED $X → SWIFT POS $Y
     (RECONCILED)` on balance drift). No `GiftCard` columns were added for
     this and the sync engine is unchanged.
   - **VOID** (needs `performance.giftcards.redeem`): manually voids the card
     (number retired, history keeps `REMOVE/ADJUST CREDIT IN SWIFT POS IF
     ALREADY LOADED`); a pending purchase is cancelled without consuming a
     number. Never credited stays awaiting until voided.
3. **Refund / cancel** from the store:
   - full refund or `cancelled` / `refunded` / `failed` status before issue →
     purchase `CANCELLED` (no number consumed); a later PAID push can revive
     it to `PENDING`;
   - after issue → the linked card is set `VOIDED`, the purchase `VOIDED`
     (terminal) and history is logged; a card already `REDEEMED`/`EXPIRED`
     is left untouched with a warning for manual review;
   - partial refunds only record `refundedTotal` and flag the purchase for
     review (never auto-void).
4. **Retry:** a failed push sets `_hospo_gift_card_sync_needs_retry` and an
   error message on the order, schedules a retry in 15 minutes, and the
   wp-admin order box shows **RETRY SYNC** / **SYNC NOW**. The plugin never
   blocks checkout or order status changes on the app being reachable.
5. Gift-card products are detected by the linked category only. Products in
   that category can optionally offer a **custom amount** (see section 5);
   everything else in the category keeps its normal fixed price.
6. **Custom-amount gift cards (#610, plugin v0.8.0+)** are documented in
   section 5.

### 5. Custom-amount gift cards (v0.8.0+)

A product in the linked GIFT CARDS category can let the customer choose the
card amount instead of a fixed price. **Fixed denominations stay as the
variable product**; mixed fixed + custom lines in one order still combine into
one card as before.

1. **Per-product setting** — open the product in WordPress Admin → **Product
   data → General** → tick **Custom amount gift card** and set **Minimum
   amount ($)** / **Maximum amount ($)** / **Amount step ($)** (defaults
   $10 / $500 / $1; bounded 0.01–10,000, max is raised to min if needed).
   The setting only takes effect while the product is in the venue's linked
   GIFT CARDS category — an unlinked category or a non-gift product behaves as
   a normal WooCommerce product.
2. **Checkout field**
   - **Classic / Divi checkout:** the HOSPO OPS checkout section (auto or the
     Divi module) shows a number field per custom-amount cart line, named
     `_hospo_custom_amount[<cart item key>]`, prefilled with the product price
     when that is a valid amount, otherwise the minimum. Set the product's
     regular price to a sensible in-range value so the cart page also shows a
     real default. The frontend script validates blank/min/max/step
     immediately, blocks submit while invalid and triggers `update_checkout`
     so the order review total updates.
   - **WooCommerce Blocks / Store API checkout:** an additional checkout field
     (`hospo-ops/gift-card-amount`, registered in the `order` location; one
     amount field applied to every custom-amount line in the cart) syncs the
     cart through the Store API extension update callback
     (`hospo-ops-custom-amount`) so the block's totals update; the field is
     hidden when the cart has no custom-amount gift cards.
     - **Minimum WooCommerce version:** the Blocks custom-amount field uses the
       additional checkout fields API (`location => 'order'`,
       `woocommerce_validate_additional_field`) and requires **WooCommerce
       8.9+** (the Store API update callback/extension field support exists
       from ~8.6, full validation hooks from 8.7–8.9). On older WooCommerce
       the Blocks custom-amount field is not registered — **classic/Divi
       checkout still supports custom amounts**.
     - **One-field limit on Blocks:** the Blocks checkout exposes a single
       amount field, so if a cart has more than one custom-amount line the
       same per-card amount applies to all of them (classic/Divi renders one
       amount field per custom-amount line). Fixed denominations + one custom
       line still combine into one card as usual.
3. **Server-side validation + price** — the posted amount is validated against
   the product's min/max/step (blank, non-dollar, out-of-range and off-step
   values are rejected with a checkout error). A posted price is never
   trusted: the plugin sets the WooCommerce line price to the validated
   amount itself (`woocommerce_before_calculate_totals`), for classic checkout
   and the Store API checkout alike. On Blocks/Store API checkout a missing,
   blank or invalid amount **aborts the request** with a 400 validation error
   from `woocommerce_store_api_checkout_update_customer_from_request` (on
   released WooCommerce `validate_cart()` runs before that hook and optional
   empty fields skip field validation, so the abort is what blocks a direct
   checkout POST; it also recalculates totals after applying a submitted
   amount so a tampered POST cannot leave the order priced at a stale amount).
4. **Order meta + push payload** — the validated amount is saved on the order
   line as `_hospo_gift_card_amount` and the purchase push line carries
   `customAmount` alongside the existing line snapshot. The app's strict
   parser validates `customAmount` as a bounded positive amount (≤ $10,000)
   and keeps it in the line snapshot (no new database columns); the purchase's
   expected card value remains the sum of the saved line totals — one card,
   including mixed fixed + custom lines.
5. **GST / tax** — the line total saved/pushed is the WooCommerce line total
   including tax (`get_total() + get_total_tax()`), so the app's expected card
   value follows the order total as before. If the store's prices are entered
   tax-exclusive, the customer pays the entered amount plus tax and the card's
   expected value is that gross line total; with tax-inclusive pricing the
   card value equals the entered amount.
6. **Refunds / cancellations** follow the #609 rules unchanged: full
   refund/cancel before issue cancels the pending purchase (no number
   consumed), after issue voids the linked card (credit removal is manual in
   SwiftPOS), and partial refunds only flag the purchase for review.

**Manual staging checklist (plugin, v0.8.0).** No PHPUnit harness exists in
this repo — after deploying, on WordPress + WooCommerce:

- [ ] Link the GIFT CARDS category in the app; TEST CONNECTION shows it.
- [ ] Place and pay a fixed-denomination gift-card order → within seconds
      **WOO PURCHASES** shows `PAID — READY TO ISSUE` with the expected
      amount/customer/message; checkout was not delayed.
- [ ] Unpaid order (e.g. COD/bank transfer) → `UNPAID`; ISSUE is disabled.
      Mark paid → push flips it to paid.
- [ ] ISSUE → card issued with expected amount, `AWAITING SWIFT POS CREDIT`;
      admin card list shows `WOO #<order>`; paid order email attaches the PDF
      (and the order box **VIEW GIFT CARD PDF** works). RESEND works.
- [ ] Load credit in SwiftPOS for the card number → run the SwiftPOS
      activity sync → card flips to `SWIFT POS CONFIRMED` (or reconciled
      drift); worker card view shows the badge and no redeem controls.
- [ ] Cancel/refund before issue → `CANCELLED` (no number consumed). Refund
      after issue → card `VOIDED`; order emails no longer attach a PDF.
      Partial refund → warning flag only. Refund a REDEEMED card → left
      unchanged with warning.
- [ ] Disconnect/block the app URL temporarily → order still places; sync
      failure flag appears on the order; reconnect and **RETRY SYNC** clears
      it.
- [ ] **Custom amount (classic + Divi):** enable **Custom amount gift card**
      on a product in the linked GIFT CARDS category (e.g. min $10, max $500,
      step $5). Add it to the cart → checkout shows the amount field prefilled
      from the product price/minimum; blank / below-min / above-max / off-step
      values are blocked client-side and server-side; a valid amount (e.g.
      $75) updates the order review total and charges exactly that (plus any
      tax per store settings); the order pushes a purchase with expected
      amount $75 and `customAmount: 75` on the line; ISSUE creates the $75
      card/PDF.
- [ ] **Custom amount (Blocks/Store API):** on the block checkout the
      additional gift-card amount field appears only for custom-amount carts;
      entering an amount updates the block totals; blank/invalid values are
      blocked by the server validation. Delete the custom-amount product from
      the cart → the field no longer shows and normal checkouts are unaffected.
- [ ] **Custom amount (Blocks blank/invalid bypass check):** on a custom-amount
      cart, submit the Store API checkout (`POST /wp-json/wc/store/v1/checkout`
      with the field empty/omitted, or with a below-min / above-max / off-step
      value) → the request must be rejected with a 400 error naming the amount
      problem; no order is created, the regular/product base price is not
      charged, and no purchase is pushed. A valid value must charge and store
      that exact amount even if the request's amount differs from a previously
      synced cart value (totals and line meta agree). Requires WooCommerce 8.9+
      for the Blocks custom-amount field; on older WooCommerce use classic/Divi
      (verify the field does not render on Blocks there).
- [ ] **Mixed fixed + custom cart:** add a fixed gift-card product + a
      custom-amount product (e.g. $100 + $75) → one purchase, expected amount
      $175, one card issued for the summed value; `customAmount` is set only on
      the custom line.
- [ ] **Unlinked category:** unlink the GIFT CARDS category in the app → the
      custom-amount product no longer shows an amount field and charges its
      normal product price (behaves as a plain WooCommerce product).
- [ ] Refund/cancel a custom-amount order before issue → purchase CANCELLED;
      refund after issue → card VOIDED; partial refund → warning only.
- [ ] `php -l` every changed PHP file.

### What is retired

Two-way product/order sync, CONNECT pairing, webhooks
(`/api/public/woocommerce/connect`, `/api/webhooks/woocommerce`), the sync
dashboard, order field mapping, scheduled sync endpoints, pending-payment
orders, the variable gift-card product editor, and auto-seating. HOSPO OPS
never writes products, prices, statuses or customers back to WooCommerce.

---

## RETIRED — How the old sync worked (historical reference)

> **RETIRED (#60 Phase 0).** The table and notes below describe the removed
> two-way integration. No current build pulls or pushes products/orders, logs
> sync events or accepts WooCommerce webhooks.

| Flow | Mechanism | Speed |
|------|-----------|-------|
| Orders (Woo → HOSPO OPS) | Webhook + built-in 15-minute REST API pull | Instant / 15 min worst case |
| Products (Woo → HOSPO OPS) | Webhooks + built-in 15-minute pull | Instant / 15 min worst case |
| Products (HOSPO OPS → Woo) | Automatic push on save (auto-creates on WooCommerce if needed) + manual PUSH button | Instant |
| Order status (HOSPO OPS → Woo) | Automatic push on status change | Instant |
| Payments | **WooCommerce only** — HOSPO OPS records what was paid, never takes money | — |

**What arrives with an order (2026-07):**
- **Customer details** are deduped into **Admin → Customers** on every sync —
  matched by email, then phone (country-code and formatting agnostic). The same
  person ordering online, by phone, and via the booking form stays one record.
- **Service date, time slot, party size, allergy note and fulfillment type** are
  read from the order's custom fields using the mapping in Phase 2b.
- **Payment method and paid time** are mirrored from WooCommerce.
- **Internal progress** (`IN PREP`, `READY`, `HANDED OVER`…) is HOSPO OPS's own
  and is **never overwritten by a sync** — a webhook or 15-minute pull will not
  reset what the kitchen has marked.
- **Manual orders** raised in HOSPO OPS stay local and are never pushed to Woo.

**Product sync refinements (2026-07):**
- **Categories** are stored as numeric IDs, not names — ensures reliable push-back to WooCommerce.
- **Category picker** shows a dropdown of all existing WooCommerce categories — names in the UI, IDs under the hood. Both the Recipes & Menu Items page and the Menu Items page use this.
- **Featured images** are downloaded from WooCommerce and stored locally on pull.
- **Product images** can be uploaded via ADD IMAGE in the recipe LINK TO WOO section or menu item WOOCOMMERCE SYNC section — served locally and pushed back to WooCommerce (relative URLs auto-resolved to absolute).
- **Short description** field is synced both ways — pulled from WooCommerce's `short_description` (product excerpt) and pushed back on save.
- **Variable products** — toggle VARIABLE PRODUCT in the recipe LINK TO WOO section, add size/pricing rows. On push, the product becomes a variable product on WooCommerce with these size options. Variation prices sync back to WooCommerce automatically on save when a Woo Variation ID is present (pulled from the store). Pulling products also fetches variation data.
- **Images** are downloaded with content-addressed filenames to prevent duplicate uploads. Images over 2 MB are kept as remote URLs.
- **Images, prices, categories, short descriptions, and variation prices** are all pushed back to WooCommerce on save.
- **New products auto-create on WooCommerce** — if a menu item has no `wooProductId` (freshly created locally), the push POSTs it as a new product on WooCommerce and stores the returned product ID automatically.
- **Woo Product ID is read-only** in the UI — auto-generated as `max(existing) + 1` when creating a new item, then updated with the real WooCommerce ID after the first push.
- **HTML entities decoded** on pull (`&amp;` → `&`) so names like "SALT & PEPPER" don't double-encode on push-back.

Every sync event (in both directions) is recorded on the **SYNC dashboard**
(**HOSPO OPS → Setup & Config → Settings → SYNC**), including errors — use it to watch the integration
live while testing.

The scheduler is **built into the app container** — there is nothing to
configure on the host machine, so this works on any Docker host or managed
platform (Portainer, Railway, Render, Fly.io, etc.).

> **Already running an older version?** See
> [Updating an Existing Deployment](#updating-an-existing-deployment-pre-two-way-sync-versions)
> below — the upgrade is a re-pull plus three new webhooks.

---

## RETIRED — Phase 1: Pair the store (one click)

> **RETIRED.** CONNECT / DISCONNECT and the plugin's REST key + webhook
> creation were removed in #60 Phase 0 / plugin 0.6.0. For current setup see
> **Current flow** above (app URL + API key from Settings → GENERAL → EXTERNAL
> API; link the gift-card category at Gift Cards → WOOCOMMERCE).

The WordPress plugin did the whole WooCommerce side for you — no REST keys to
copy, no webhooks to hand-create.

1. In the app, generate an API key for the venue: **Settings → WOOCOMMERCE →
   EXTERNAL API → + GENERATE** (name it e.g. `WEBSITE PLUGIN`) and copy it —
   it is shown once.
2. Log into **WordPress Admin** (`/wp-admin`) and open **HOSPO OPS** in the
   admin menu.
3. Enter the **HOSPO OPS APP URL** (e.g. `https://hospo.example.com`) and the
   **API KEY**, then click **SAVE**.
4. Click **TEST CONNECTION** — you should see your venue and its services.
5. Click **CONNECT TO HOSPO OPS**. The plugin creates a Read/Write WooCommerce
   REST API key, registers it with the app, and creates the four
   order/product webhooks with the app-issued secret. The pairing panel then
   shows the venue, the masked key/secret, and each webhook's status.

The app's **Settings → WOOCOMMERCE** section shows `MANAGED BY PLUGIN` and is
read-only while paired (ORDER FIELD MAPPING stays editable). **MANUAL
OVERRIDE** hands the credentials back to you; the plugin takes over again on
its next connect.

- **RE-CONNECT (ROTATE CREDENTIALS)** — mints a fresh key and webhook secret,
  updates the webhooks, and revokes the previous key.
- **DISCONNECT** — revokes the key, removes the HOSPO OPS webhooks and clears
  the app's credentials.

> **Older plugin (pre-0.5.0)?** Use the manual fallback at the end of this
> document. The plugin adopts webhooks named `HOSPO OPS …` on its next
> connect, so upgrading later is seamless.

---

## RETIRED — Phase 2: Order Field Mapping (required for the Orders page)

The date an order is **for**, its time slot, party size and any allergy note
arrive as custom fields (`meta_data`) on the WooCommerce order. The key depends
on which plugin you use **and on the label you gave the field** — so it is
mapped, not hardcoded.

### Install a date plugin

If you are not already collecting an order date, install
**[Order Delivery Date for WooCommerce – Lite](https://wordpress.org/plugins/order-delivery-date-for-woocommerce/)**
(free, Tyche Softwares). It writes `_orddd_lite_timestamp`. The Pro version adds
time slots and per-slot order caps, which is worth it for catering.

### Map the fields

1. Go to **Settings → WOOCOMMERCE → ORDER FIELD MAPPING**.
2. Each row takes a comma-separated list of candidate keys, tried in order.
   Leave a row blank to use the defaults.
3. Click **SAVE WOOCOMMERCE**.

| Field | Defaults tried |
|-------|----------------|
| SERVICE DATE | `_orddd_lite_timestamp`, `_orddd_timestamp`, `delivery_date`, `pickup_date`, `fulfillment_date`, `event_date` |
| SERVICE TIME | `orddd_time_slot`, `_orddd_timeslot`, `delivery_time`, `pickup_time`, `time_slot` |
| PARTY SIZE | `party_size`, `guests`, `number_of_guests`, `pax` |
| ALLERGY NOTE | `allergies`, `allergens`, `dietary_requirements`, `dietary` |
| FULFILLMENT TYPE | `fulfillment_type`, `order_type`, `service_type` |

Matching ignores case, spaces, underscores and dashes — `Delivery Date`,
`delivery_date` and `deliverydate` are the same key.

### Finding the real key

Place a test order on the store, then pull orders on `/admin/settings?tab=sync`. If the
Orders page banners **"N ORDERS HAVE NO SERVICE DATE"**, the mapping is wrong.
To find the actual key, open the order in WooCommerce REST
(`/wp-json/wc/v3/orders/<id>`) and look at the `meta_data` array — or check the
plugin's own documentation for its meta key.

> **Dates are read day-first.** `15/08/2026` is 15 August, not 8 March. Unix
> timestamps (seconds or milliseconds) and ISO dates are also accepted, and a
> slot like `"6:00 PM - 6:30 PM"` is stored as its start time, `18:00`.

---

## RETIRED — Phase 3: Webhooks (automatic)

CONNECT in Phase 1 creates all four webhooks with the app-issued secret —
nothing to do here. For reference, they are:

| # | Name | Topic | Purpose |
|---|------|-------|---------|
| 1 | `HOSPO OPS Order Sync` | `Order updated` | Instant order sync (fires on creation and updates) |
| 2 | `HOSPO OPS Product Created` | `Product created` | Instant product import |
| 3 | `HOSPO OPS Product Updated` | `Product updated` | Instant product changes |
| 4 | `HOSPO OPS Product Deleted` | `Product deleted` | Removes the linked menu item |

All share: **Status** `Active`, **Delivery URL**
`https://<your-app-domain>/api/webhooks/woocommerce`, **API Version**
`WP REST API Integration v3`, and the pairing's webhook secret. The HOSPO OPS
plugin page shows each webhook's status and failure count.

> **Note:** The product webhooks give you near-instant product sync. Even if a
> webhook delivery fails, the built-in 15-minute product pull catches up
> automatically.

---

## RETIRED — Phase 4: Scheduling (built-in — nothing to do)

The app container runs its own internal scheduler:

- **Product pull** — every 15 minutes (backstop for the product webhooks)
- **Order pull** — every 15 minutes (backstop for the order webhooks)
- **Expiry scan** — daily at 03:00 (`DEFAULT_TIMEZONE`, default Pacific/Auckland)

No host crontab, no external scheduler, no OS access required. This works
out-of-the-box on any Docker deployment.

### Optional: use an external scheduler instead

If you prefer to control scheduling externally (Linux crontab, AWS
EventBridge, etc.):

1. Set `INTERNAL_CRON=false` in your deployment env.
2. Set a `CRON_SECRET` (generate with `openssl rand -base64 32`).
3. Schedule GET requests with an `Authorization: Bearer <YOUR_CRON_SECRET>`
   header:

   ```cron
   # Product sync — 2:00 AM daily
   0 2 * * * curl -s -o /dev/null -H "Authorization: Bearer <YOUR_CRON_SECRET>" https://<your-app-domain>/api/cron/woocommerce-sync
   # Order sync — 2:30 AM daily
   30 2 * * * curl -s -o /dev/null -H "Authorization: Bearer <YOUR_CRON_SECRET>" https://<your-app-domain>/api/cron/woocommerce-orders-sync
   # Expiry scan — 3:00 AM daily
   0 3 * * * curl -s -o /dev/null -H "Authorization: Bearer <YOUR_CRON_SECRET>" https://<your-app-domain>/api/cron/expiry-scan
   ```

---

## RETIRED — Phase 5: Verify Setup (use the SYNC dashboard)

Open **HOSPO OPS → Setup & Config → Settings → SYNC** (`/admin/settings?tab=sync`). The activity feed auto-refreshes
every 10 seconds and shows every pull, push, and webhook — errors in red.

1. Click **↓ PULL PRODUCTS NOW** — you should see a `PULLED N PRODUCTS...`
   SUCCESS row, and the imported products under **Recipes & Menu Items**.
2. Click **↓ PULL ORDERS NOW** — historical orders populate the **Orders** page.
3. Open **Orders** and set the date to a day you know has orders. If the page is
   empty but a yellow banner reads **"N ORDERS HAVE NO SERVICE DATE"**, the sync
   worked but the **order field mapping** is wrong — go back to Phase 2b.
4. Create a test order in WooCommerce — an `ORDER #... SYNCED (ORDER.UPDATED)`
   WEBHOOK row appears within seconds, and the order shows on **Orders** on its
   service date.
5. Check the order's detail drawer — the customer's name, phone and email should
   be there, and **Admin → Customers** should show them exactly once (order the
   same person again with a differently formatted phone number to confirm no
   duplicate appears).
6. Edit a product in WooCommerce — a `PRODUCT #... UPDATED FROM WEBHOOK` row
   appears and the menu item updates.
7. Edit a linked menu item's price in HOSPO OPS — a `PUSHED ... TO WOOCOMMERCE`
   row appears and the price changes on the store.
8. Change an order's **WOOCOMMERCE STATUS** in the detail drawer — a
   `PUSHED ORDER #... STATUS` row appears and the WooCommerce order updates.
   (The **PROGRESS** buttons above it are internal and deliberately do *not*
   push — they are your kitchen/floor state, not the store's.)
9. Verify the **WOOCOMMERCE** section in **Settings** shows `LAST SYNC: <timestamp>`.
10. Link each imported product to a **Recipe** to enable inventory explosion on
    order.

---

## RETIRED — Updating an Existing Deployment (pre two-way-sync versions)

Already running HOSPO OPS with the old WooCommerce integration (daily cron +
order webhook only)? Follow these steps to upgrade. Your existing integration
credentials, orders, and menu items are untouched.

### 1. Pull the new image and redeploy

- **Portainer (Repository stack):** open the stack → **Pull and redeploy**.
  The compose file is re-read from the repo, so the new settings come with it.
- **Plain docker compose:**

  ```bash
  cd heavens-hospo-helper
  git pull
  docker compose pull
  docker compose up -d
  ```

The new `SyncLog` database table is created automatically on container start
(`prisma db push` runs in the entrypoint) — no manual migration needed.

### 2. docker-compose / environment changes

| Setting | Change needed |
|---------|---------------|
| `INTERNAL_CRON` | **Nothing** — new optional variable, defaults to `true` (scheduler on). Only set it (to `false`) if you want to keep your external cron setup. |
| `CRON_SECRET` | Now **optional**. Previously required for the product sync — the internal scheduler doesn't use it. Keep it only if you keep external cron jobs. |
| Compose file itself | If you maintain a **modified copy** of `docker-compose.yml`, add the new env line to the `app` service: `INTERNAL_CRON: ${INTERNAL_CRON:-true}`. Stock compose users get this automatically via `git pull` / stack re-pull. |

> **Heads up:** if your image tag is pinned (e.g. `IMAGE_TAG=v1.x`), bump it —
> `latest` (or `develop`) includes the two-way sync.

### 3. Remove the old host crontab entries

The old SOP had you add curl jobs to the host crontab (2:00 AM product sync,
3:00 AM expiry scan). The internal scheduler now covers both, so remove them:

```bash
crontab -e
# delete the two lines hitting /api/cron/woocommerce-sync and /api/cron/expiry-scan
```

(Leaving them is harmless — the endpoints are idempotent — but redundant.)

### 4. Add the new product webhooks in WooCommerce

**Easiest:** update the WordPress plugin (0.5.0+) and click **RE-CONNECT
(ROTATE CREDENTIALS)** on the HOSPO OPS page — it creates any missing
webhooks, adopts the existing `HOSPO OPS Order Sync`, and rotates the
credentials. Prefer the manual route? Add webhooks **2–4** from Phase 3
(`Product created` / `Product updated` / `Product deleted`) using the **same
Webhook Secret** so product changes sync instantly instead of overnight.

### 5. Verify

Open **HOSPO OPS → Setup & Config → Settings → SYNC** and run
through Phase 5. Container logs should show `[internal-cron] started` on boot,
and a product pull appears in the feed within ~15 seconds of startup.

---

## RETIRED — Troubleshooting (old two-way sync)

| Issue | Check |
|-------|-------|
| `Delivery URL returned response code: 401` when SAVING a webhook in wp-admin | Update HOSPO OPS — older versions rejected WooCommerce's unsigned activation ping. Current versions acknowledge it (a `WEBHOOK ACTIVATION PING ACKNOWLEDGED` row appears on `/admin/settings?tab=sync`). After updating, re-save the webhook and set its Status back to Active. |
| CONNECT TO HOSPO OPS fails | The app must be reachable from WordPress at the configured APP URL. The plugin revokes the key it just created when the app call fails, so re-trying is safe. Check the API key belongs to the right venue. |
| Webhooks show Disabled/Paused after CONNECT | WooCommerce disables a webhook after 5 consecutive delivery failures. Fix app reachability (or the delivery URL, if the app moved), then RE-CONNECT. |
| App shows MANAGED BY PLUGIN and the keys need editing | Click **MANUAL OVERRIDE** in Settings → WOOCOMMERCE, then save. The plugin takes over again on its next CONNECT. |
| Nothing on the SYNC dashboard | Verify the integration is ACTIVE in Settings and credentials are saved. Check container logs for `[internal-cron] started`. |
| Orders sync but the Orders page is empty / banner says "N ORDERS HAVE NO SERVICE DATE" | The sync is fine — the **order field mapping** is wrong, so we cannot tell what day the order is for. Go to **Settings → WooCommerce → ORDER FIELD MAPPING** and set the SERVICE DATE key to whatever your date plugin actually writes (see Phase 2 for how to find it). Re-pull orders afterwards. |
| Order date is a day out, or 15/08 imported as 8 March | Day-first formats are handled, but check the plugin isn't emitting a timezone-shifted local time. Prefer a plugin that writes a unix timestamp (e.g. `_orddd_lite_timestamp`). |
| Same customer appearing twice in Admin → Customers | Matching is by email first, then phone. Two records mean neither matched — usually one order had no email and a phone typo. Merge by correcting the contact details on the order (this re-runs the match). Note customers are **per venue** by design, so the same person at two venues is intentionally two records. |
| Kitchen marked an order IN PREP and it reset | Should not happen — sync never touches internal progress. If it does, check nobody is editing the order through the old `/api/admin/orders/foh` endpoint or a script. |
| Orders not appearing | Click **↓ PULL ORDERS NOW** on `/admin/settings?tab=sync` to fetch historical orders via the REST API. For webhook issues, look for red `WEBHOOK REJECTED` rows on `/admin/settings?tab=sync`. `SIGNATURE DID NOT MATCH` means the webhook Secret in WordPress doesn't exactly match the Webhook Secret in Settings. No rows at all → verify the Delivery URL is reachable from WordPress (WooCommerce → Settings → Advanced → Webhooks → Logs). |
| Webhooks blocked behind Cloudflare Access | Add a **Bypass** policy for `/api/webhooks/*` — WordPress can't pass a Cloudflare login. The endpoint is HMAC-verified by the app itself. |
| Products not syncing instantly | Verify the three product webhooks from Phase 3 exist and are Active. The 15-minute pull will still catch changes. |
| Product pull empty / PULL FAILED | Click the event row on `/admin/settings?tab=sync` — the dark detail box shows the exact response. `HTTP 401`: many hosts strip the Authorization header; the app automatically retries with query-string auth, so a persistent 401 means the Consumer Key/Secret are wrong (re-paste BOTH in Settings — masked dots keep the old value) or lack Read/Write permission. Also check STORE URL has no trailing slash. |
| `woocommerce_rest_cannot_view` (WordPress behind Cloudflare Tunnel / proxy) | WordPress can't detect HTTPS (`is_ssl()` is false), so WooCommerce rejects plain credentials. The app automatically falls back to OAuth 1.0a signed requests, which work regardless. You can also fix WordPress itself — add to `wp-config.php` above `/* That's all */`: `if (isset($_SERVER['HTTP_X_FORWARDED_PROTO']) && $_SERVER['HTTP_X_FORWARDED_PROTO'] === 'https') { $_SERVER['HTTPS'] = 'on'; }` |
| `PRODUCT UPSERT FAILED ... MenuItem_recipeId_fkey` | Fixed in current versions (imported products no longer require a recipe). Update the app — the schema change applies automatically on redeploy. |
| Pushes failing (`PUSH FAILED — HTTP 401`) | Consumer Key permissions must be `Read/Write`, not `Read`. |
| Categories showing as numbers | Fixed in current versions — categories are now pulled and stored as names. To update existing items, re-pull products. |
| Sync loops (same change bouncing back and forth) | Should not happen — pushes are stamped with `_updated_by: hospo-ops` and echo webhooks within 2 minutes are skipped (logged as `SKIPPED — ECHO OF OUR OWN PUSH`). |
| 401 Unauthorized on /api/cron | Verify `CRON_SECRET` env var is set and matches the `Authorization: Bearer` header exactly. |
| Secrets masked after save | This is by design. To update a secret, type the new value in the password field and save. Leaving it as dots preserves the existing secret. |

---

## RETIRED — Auto-Seating (Optional)

When a WooCommerce order includes `partySize` and `fulfillmentDate` in its `meta_data`:

1. The webhook creates a `CalendarEvent` for the fulfillment date.
2. A `FloorPlanSetup` is generated on the venue's default floor plan.
3. Tables are auto-assigned from available `TableProfile` pools using a greedy fit algorithm.
4. All tables are grouped into a `TableGroup` on the PixiJS canvas.
5. The order shows `✓` (seated) on the Orders dashboard.

---

## RETIRED — Manual fallback (pre-0.5.0 plugins)

Only needed if you can't update the WordPress plugin. Updating is strongly
preferred — the current plugin adopts these webhooks and keys on its next
CONNECT.

### Create the REST API key by hand

1. Log into **WordPress Admin** (`/wp-admin`).
2. Navigate to **WooCommerce → Settings → Advanced → REST API**.
3. Click **Add Key**.
   - **Description:** `HOSPO OPS`
   - **User:** Select an admin-level user.
   - **Permissions:** `Read/Write`
4. Click **Generate API Key**.
5. Copy the **Consumer Key** and **Consumer Secret**. Keep this tab open.

> **Note:** `Read/Write` permissions are required — HOSPO OPS pushes product
> and order-status changes back to WooCommerce.

### Configure the app

1. Log into the **HOSPO OPS Admin** dashboard.
2. Navigate to **Settings → WOOCOMMERCE**.
3. Enter the **STORE URL**, **CONSUMER KEY**, **CONSUMER SECRET** and a
   **WEBHOOK SECRET** (a new random string), toggle **ACTIVE**, and click
   **SAVE WOOCOMMERCE**.

### Create the webhooks by hand

Create each webhook from the Phase 3 table in **WordPress Admin → WooCommerce
→ Settings → Advanced → Webhooks → Add Webhook**, using the **same Webhook
Secret** you entered in the app, Delivery URL
`https://<your-app-domain>/api/webhooks/woocommerce`, and API Version
`WP REST API Integration v3`.
