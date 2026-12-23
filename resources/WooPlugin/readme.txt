=== HOSPO OPS ===
Contributors: hospo-ops
Tags: woocommerce, booking, reservations, restaurant
Requires at least: 6.0
Tested up to: 6.6
Requires PHP: 7.4
Stable tag: 0.8.0
License: GPL-2.0-or-later

Dated ordering + table bookings for WooCommerce, driven by your HOSPO OPS venue.

== Description ==

Connects your WooCommerce store to a HOSPO OPS venue. Customers pick a
**service** (e.g. FRIDAY MENU), a **date**, a **time slot** and a **party
size** at checkout. The order lands in the app on its service date with the
service attached — and because dining is dine-in only, picking the date and
time **is** the booking: a real reservation is created in the app, seated on
the service's table plan.

Also includes a **booking-only widget** (table reservations with no food
order and no payment) that works as a shortcode, a sidebar widget, and a
Gutenberg block — all placeable anywhere in Divi.

The app is the single source of truth: services, days, times, and cover
capacities are all configured in HOSPO OPS and served to the plugin
automatically. There is nothing to configure here beyond the app URL and
API key (generated in the app at **Settings → GENERAL → EXTERNAL API**).

**Gift cards:** link the store's GIFT CARDS category in the app at **Gift
Cards → WOOCOMMERCE** (category id + name). Products in that category get the
optional gift-card message field at checkout. Gift-card orders push to the app
in the background (order created / paid / status change / refund) and appear
under **Gift Cards → WOO PURCHASES** as pending purchases — staff issue the
premade card once the order is paid, and the issued PDF is attached to order
emails. SwiftPOS controls the credit: the card shows its expected face value
and awaits SwiftPOS credit until the POS activity sync confirms the balance;
refunds/cancellations cancel a pending purchase or void the issued card. The
wp-admin order box shows the sync state with **SYNC NOW** / **RETRY SYNC**.
With no category linked, the plugin does no gift-card work at all.

**Custom-amount gift cards:** on a product in the linked GIFT CARDS category,
open **Product data → General** and tick **Custom amount gift card** with a
minimum, maximum and step. Checkout then collects the amount (classic/Divi
checkout field or the WooCommerce Blocks checkout field) and the plugin sets
the WooCommerce line price to the validated amount server-side — fixed
denominations stay as the variable product. The explicit amount rides the
pushed purchase line and mixed fixed + custom lines still sum into one card.

The old two-way product/order sync and **one-click CONNECT/webhook pairing**
were retired — the plugin never creates WooCommerce REST API keys or webhooks,
and nothing is pulled from or pushed to the store.

== Installation ==

1. Upload the `hospo-ops` folder to `/wp-content/plugins/` (or zip and
   upload via Plugins → Add New).
2. Activate the plugin.
3. Open **HOSPO OPS** in the admin menu.
4. Enter your app URL and the API key from the app (Settings → GENERAL →
   EXTERNAL API).
5. Click **TEST CONNECTION** — you should see your venue and its services.
6. For gift cards, link the store's GIFT CARDS category in the app at
   **Gift Cards → WOOCOMMERCE** (category id + name). Without a linked
   category, gift-card checkout messages and order-email PDFs are off.

== Usage ==

**Checkout:** the "Dining details" section appears on the WooCommerce
checkout page automatically once the app is connected and has active
services. When the venue has linked a gift-card category, a cart containing a
product from that category shows the optional **Gift card message** field.
Gift-card orders push to the app in the background as pending purchases;
staff issue the card in the app (Gift Cards → WOO PURCHASES), paid order
emails attach the issued PDF, and the wp-admin order box shows the sync state
with **SYNC NOW** / **RETRY SYNC**.

**Booking-only widget:** drop the `[hospo_booking]` shortcode into any
page (Divi Text/Code module, Theme Builder, etc.), or use the "HOSPO OPS
Booking" sidebar widget or Gutenberg block.

== Frequently Asked Questions ==

= Where are services and time slots configured? =

In the HOSPO OPS app — Admin → Services. The plugin renders whatever the
app serves.

= Does this plugin take payments? =

No. Payments stay 100% in WooCommerce. The plugin only attaches dining
details to the order, and the booking-only widget creates free
reservations in the app.

== Changelog ==

= 0.8.0 =
* Custom-amount gift cards (#610): per-product **Custom amount gift card**
  setting with min/max/step on products in the linked GIFT CARDS category.
* Classic/Divi checkout shows an amount field per custom-amount line; WooCommerce
  Blocks/Store API checkout shows the additional amount field and updates the
  cart through the Store API extension callback (requires WooCommerce 8.9+ for
  the Blocks additional checkout field/validation API; classic/Divi works on
  older WooCommerce; Blocks has one amount field applied to every custom line).
* Server-side validation of blank / min / max / step; a missing/blank/invalid
  Blocks checkout amount aborts the Store API request (400) and submitted
  totals are recalculated. The plugin sets the
  WooCommerce line price to the validated amount (never trusts a posted price),
  stores `_hospo_gift_card_amount` on the order item and pushes `customAmount`
  on the purchase line. Mixed fixed + custom lines combine into one card.

= 0.7.0 =
* Gift-card purchase sync: orders containing the linked GIFT CARDS category
  push to the app in the background on order created / paid / status change /
  refund (`POST /api/public/woocommerce/gift-card-orders`) as pending
  purchases; checkout never waits on the app.
* Admin order box shows sync state with SYNC NOW / RETRY SYNC; failed pushes
  keep a retry flag and schedule a retry.
* Issued cards are linked to the purchase in the app (expected face amount,
  awaiting SwiftPOS credit); refunds/cancellations cancel a pending purchase or
  void the issued card. Paid order emails still attach the app-issued PDF.
* No full custom-amount option yet (phase 3).

= 0.6.0 =
* Removed the retired one-click CONNECT / DISCONNECT pairing and webhook
  setup (those app routes were removed in HOSPO OPS #60).
* Settings now point to **Settings → GENERAL → EXTERNAL API** for the venue
  API key; the connection test also shows the linked gift-card category.
* Gift-card checkout message and order-email PDF behaviour uses the gift-card
  category linked in the app at **Gift Cards → WOOCOMMERCE** (served by
  `/api/public/config`); with no category linked there is no gift-card
  behaviour.

= 0.5.0 =
* One-click pairing: CONNECT creates a Read/Write WooCommerce REST API key,
  registers it with the HOSPO OPS app and creates the four order/product
  webhooks with the app-issued secret. RE-CONNECT rotates the key and
  secret; DISCONNECT revokes both. Existing hand-made HOSPO OPS webhooks
  are adopted instead of duplicated.

= 0.4.0 =
* Gift cards: PDFs for orders containing the venue's GIFT CARDS category
  product are attached to the customer emails (processing / completed /
  on-hold / invoice) and the admin new-order email automatically.
* Checkout: optional gift card message field shown when the cart contains a
  gift card product — printed on the gift card PDF.
* The app serves the linked category id via /api/public/config.

= 0.3.3 =
* Fix: the admin order edit screen preloads the saved date's time slots and
  highlights the saved booking time as a selected pill (previously the time
  only existed as a hidden input until a date was clicked).

= 0.3.2 =
* Fix: the admin order edit screen now shows the saved booking time — a
  "BOOKED FOR: <date> @ <time>" line at the top of the DINING DETAILS panel
  (the time used to exist only as a hidden input until a date was clicked).

= 0.3.1 =
* Fix: dining details lost on Divi checkout pages built from the separate
  WooCommerce modules (billing / order details / payment info) — each
  renders its own form.checkout, and the section was relocated into the
  billing form while the order submits from the payment form. The section
  now moves into the form holding #payment, above the review section.

= 0.2.0 =
* Service boxes + date buttons rendered server-side (visible without JS)
* Assets always load on the frontend; version bumped to bust stale caches
* Google-style restyle: party number box, date button pills, service boxes
* Divi modules load on et_builder_ready (fixes fatal on Divi 5)
* Divi module for checkout dining details + settings toggle
* Cart menu detection: "your menu" tag on matching services

= 0.1.0 =
* First release: settings + connection test, checkout dining details,
  booking-only widget (shortcode / widget / block).
