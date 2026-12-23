<?php
/**
 * Attaches gift card PDFs to WooCommerce order emails.
 *
 * The venue links its WooCommerce GIFT CARDS category in the app
 * (/admin/gift-cards → WOOCOMMERCE) and the category id is served by
 * /api/public/config. When an order contains a product from that category,
 * the staff-issued gift card PDF is fetched from the app and attached to the
 * order emails — the customer emails AND the admin new-order email. With no
 * category linked the plugin does no gift-card work at all.
 *
 * A fetch failure never blocks the email: it logs and sends without the
 * attachment, and a later email (completed order, invoice…) retries.
 */
class Hospo_Ops_Gift_Cards {

	/**
	 * Email ids that carry the gift card PDF. `new_order` is the admin
	 * notification; the rest are customer-facing.
	 */
	const TARGET_EMAIL_IDS = array(
		'new_order',
		'customer_processing_order',
		'customer_completed_order',
		'customer_on_hold_order',
		'customer_invoice',
	);

	/**
	 * Backoff (seconds) between fetch attempts. The store's email usually
	 * fires around the staff-issued card; these delays ride out any brief
	 * delay before the app has the card/PDF (the app generates the PDF lazily
	 * when asked). Sleeps only happen while the fetch is failing, so a
	 * successful first fetch never delays the email.
	 */
	const RETRY_DELAYS = array( 0, 2, 10, 30 );

	public static function init() {
		add_filter( 'woocommerce_email_attachments', array( __CLASS__, 'attach_gift_card_pdf' ), 10, 3 );
		add_action( 'woocommerce_admin_order_data_after_order_details', array( __CLASS__, 'admin_order_gift_card_box' ), 20, 1 );
		add_action( 'wp_ajax_hospo_ops_gift_pdf', array( __CLASS__, 'ajax_download_gift_pdf' ) );
		add_action( 'wp_ajax_hospo_ops_resend_gift_email', array( __CLASS__, 'ajax_resend_gift_email' ) );
		add_action( 'wp_ajax_hospo_ops_sync_gift_order', array( __CLASS__, 'ajax_sync_gift_order' ) );

		// Gift-card purchase push (#609): order created / paid / status change /
		// refund only SCHEDULE a background push — checkout never waits on the
		// app. A failed push keeps a retry flag + schedules a retry; the admin
		// order box also has SYNC NOW / RETRY SYNC.
		add_action( 'woocommerce_new_order', array( __CLASS__, 'schedule_order_sync' ), 20, 1 );
		add_action( 'woocommerce_checkout_order_processed', array( __CLASS__, 'schedule_order_sync' ), 20, 1 );
		add_action( 'woocommerce_store_api_checkout_order_processed', array( __CLASS__, 'schedule_order_sync' ), 20, 1 );
		add_action( 'woocommerce_payment_complete', array( __CLASS__, 'schedule_order_sync' ), 20, 1 );
		add_action( 'woocommerce_order_status_changed', array( __CLASS__, 'on_order_status_changed' ), 20, 4 );
		add_action( 'woocommerce_order_refunded', array( __CLASS__, 'on_order_refunded' ), 20, 2 );
		add_action( 'hospo_ops_push_gift_card_order', array( __CLASS__, 'push_order_sync' ), 10, 1 );
	}

	/** Status change (includes cancelled/refunded/failed) schedules a push. */
	public static function on_order_status_changed( $order_id, $old_status = '', $new_status = '', $order = null ) {
		self::schedule_order_sync( $order_id );
	}

	/** Refund (full or partial) schedules a push so the app can flag/void. */
	public static function on_order_refunded( $order_id, $refund_id = 0 ) {
		self::schedule_order_sync( $order_id );
	}

	/**
	 * Schedule a single background push for a gift-card order. Deduped per
	 * order; never performs an HTTP request during checkout.
	 */
	public static function schedule_order_sync( $order_or_id ) {
		if ( is_object( $order_or_id ) && method_exists( $order_or_id, 'get_id' ) ) {
			$order_id = absint( $order_or_id->get_id() );
		} else {
			$order_id = absint( $order_or_id );
		}
		if ( ! $order_id || ! function_exists( 'wc_get_order' ) ) {
			return;
		}
		$order = wc_get_order( $order_id );
		if ( ! $order || ! self::order_has_gift_card( $order ) ) {
			return;
		}
		if ( ! wp_next_scheduled( 'hospo_ops_push_gift_card_order', array( $order_id ) ) ) {
			wp_schedule_single_event( time() + 5, 'hospo_ops_push_gift_card_order', array( $order_id ) );
		}
	}

	/**
	 * Build the app payload for a gift-card order (gift-card lines only; the
	 * app sums them into one expected card value). Returns null when the
	 * category is unlinked or the order has no gift-card lines.
	 */
	private static function build_order_payload( $order ) {
		$config = Hospo_Ops_Booking_Widget::cached_config();
		if ( is_wp_error( $config ) || empty( $config['giftCardCategoryId'] ) ) {
			return null;
		}
		$cat = (string) $config['giftCardCategoryId'];

		$lines = array();
		foreach ( $order->get_items() as $item ) {
			if ( ! self::item_in_category( $item, $cat ) ) {
				continue;
			}
			$qty = max( 1, (int) $item->get_quantity() );
			$total = (float) $item->get_total() + (float) $item->get_total_tax();
			if ( $total <= 0 ) {
				continue;
			}
			$total = round( $total, 2 );
			$product = $item->get_product();
			$sku = $product && method_exists( $product, 'get_sku' ) ? (string) $product->get_sku() : '';
			$name = function_exists( 'mb_substr' ) ? mb_substr( (string) $item->get_name(), 0, 200 ) : substr( (string) $item->get_name(), 0, 200 );
			$custom_raw = $item->get_meta( '_hospo_gift_card_amount' );
			$custom_amount = null;
			if ( '' !== $custom_raw && null !== $custom_raw && is_numeric( $custom_raw ) ) {
				$custom_amount = round( (float) $custom_raw, 2 );
				if ( $custom_amount <= 0 ) {
					$custom_amount = null;
				}
			}
			$lines[] = array(
				'productId'    => (string) $item->get_product_id(),
				'variationId'  => $item->get_variation_id() ? (string) $item->get_variation_id() : null,
				'name'         => $name,
				'sku'          => $sku !== '' ? (string) $sku : null,
				'qty'          => $qty,
				'unitPrice'    => round( $total / $qty, 2 ),
				'total'        => $total,
				'customAmount' => $custom_amount,
			);
		}
		if ( empty( $lines ) ) {
			return null;
		}

		$paid_at  = null;
		$date_paid = method_exists( $order, 'get_date_paid' ) ? $order->get_date_paid() : null;
		if ( $date_paid ) {
			$paid_at = $date_paid->date( 'c' );
		}
		$name = trim( (string) $order->get_billing_first_name() . ' ' . (string) $order->get_billing_last_name() );
		$message = trim( (string) $order->get_meta( '_hospo_gift_card_message' ) );
		if ( $message !== '' && function_exists( 'mb_substr' ) ) {
			$message = mb_substr( $message, 0, 500 );
		}
		$email = trim( (string) $order->get_billing_email() );
		$currency = (string) $order->get_currency();
		$order_number = method_exists( $order, 'get_order_number' ) ? (string) $order->get_order_number() : (string) $order->get_id();

		return array(
			'orderId'       => (string) $order->get_id(),
			'orderNumber'   => $order_number !== '' ? $order_number : null,
			'status'        => (string) $order->get_status(),
			'paid'          => (bool) $order->is_paid(),
			'paidAt'        => $paid_at,
			'customerName'  => $name !== '' ? $name : null,
			'customerEmail' => $email !== '' ? $email : null,
			'message'       => $message !== '' ? $message : null,
			'currency'      => $currency !== '' ? $currency : null,
			'total'         => round( (float) $order->get_total(), 2 ),
			'refundedTotal' => round( (float) $order->get_total_refunded(), 2 ),
			'lines'         => $lines,
		);
	}

	/** Persist a failed sync (retry flag + short error; never an API key). */
	private static function record_sync_failure( $order, $message ) {
		$order->update_meta_data( '_hospo_gift_card_sync_needs_retry', '1' );
		$order->update_meta_data( '_hospo_gift_card_sync_error', substr( (string) $message, 0, 200 ) );
		$order->save_meta_data();
	}

	/** Persist a successful sync (clear retry flag/error). */
	private static function record_sync_success( $order ) {
		$order->update_meta_data( '_hospo_gift_card_sync_needs_retry', '0' );
		$order->delete_meta_data( '_hospo_gift_card_sync_error' );
		$order->update_meta_data( '_hospo_gift_card_synced_at', current_time( 'mysql', true ) );
		$order->save_meta_data();
	}

	/**
	 * Background/scheduled push (also runs on manual retry). Never throws —
	 * failures keep a retry flag and schedule a retry 15 minutes later.
	 */
	public static function push_order_sync( $order_id ) {
		$order_id = absint( $order_id );
		if ( ! $order_id || ! function_exists( 'wc_get_order' ) ) {
			return;
		}
		$order = wc_get_order( $order_id );
		if ( ! $order || ! self::order_has_gift_card( $order ) ) {
			return;
		}
		$payload = self::build_order_payload( $order );
		if ( ! $payload ) {
			return;
		}
		$result = Hospo_Ops_API::push_gift_card_order( $payload );
		if ( is_wp_error( $result ) ) {
			self::record_sync_failure( $order, $result->get_error_message() );
			self::log( sprintf( 'Gift-card order sync failed for order %d: %s', $order_id, $result->get_error_message() ) );
			if ( ! wp_next_scheduled( 'hospo_ops_push_gift_card_order', array( $order_id ) ) ) {
				wp_schedule_single_event( time() + 15 * MINUTE_IN_SECONDS, 'hospo_ops_push_gift_card_order', array( $order_id ) );
			}
			return;
		}
		self::record_sync_success( $order );
	}

	/**
	 * wp-admin order box: SYNC NOW / RETRY SYNC pushes synchronously and
	 * reports success/failure inline.
	 */
	public static function ajax_sync_gift_order() {
		check_ajax_referer( 'hospo_ops_sync_gift_order' );
		if ( ! current_user_can( 'edit_shop_orders' ) ) {
			wp_die( -1 );
		}
		$order_id = isset( $_POST['order'] ) ? absint( $_POST['order'] ) : ( isset( $_GET['order'] ) ? absint( $_GET['order'] ) : 0 ); // phpcs:ignore WordPress.Security.NonceVerification.Recommended
		$order    = $order_id ? wc_get_order( $order_id ) : null;
		if ( ! $order || ! self::order_has_gift_card( $order ) ) {
			wp_send_json_error( array( 'error' => 'This order is not a gift-card order for the linked category.' ) );
		}
		$payload = self::build_order_payload( $order );
		if ( ! $payload ) {
			wp_send_json_error( array( 'error' => 'No gift-card lines found on this order.' ) );
		}
		$result = Hospo_Ops_API::push_gift_card_order( $payload );
		if ( is_wp_error( $result ) ) {
			self::record_sync_failure( $order, $result->get_error_message() );
			wp_send_json_error( array( 'error' => $result->get_error_message() ) );
		}
		self::record_sync_success( $order );
		wp_send_json_success( array( 'message' => 'Synced to HOSPO OPS.' ) );
	}

	/**
	 * A small box on the wp-admin order edit screen: shows the gift card PDF
	 * once the order is PAID (payment pending → a plain note), with a link
	 * that fetches the issued PDF from the app on demand.
	 */
	public static function admin_order_gift_card_box( $order ) {
		if ( ! $order || ! method_exists( $order, 'get_meta' ) || ! method_exists( $order, 'is_paid' ) ) {
			return;
		}
		if ( ! self::order_has_gift_card( $order ) ) {
			return; // No gift card category product on this order.
		}

		$order = wc_get_order( $order->get_id() );
		if ( ! $order ) {
			return;
		}
		$download_url = add_query_arg(
			array(
				'action'   => 'hospo_ops_gift_pdf',
				'order'    => $order->get_id(),
				'_wpnonce' => wp_create_nonce( 'hospo_ops_gift_pdf' ),
			),
			admin_url( 'admin-ajax.php' )
		);
		$sync_url = add_query_arg(
			array(
				'action'   => 'hospo_ops_sync_gift_order',
				'order'    => $order->get_id(),
				'_wpnonce' => wp_create_nonce( 'hospo_ops_sync_gift_order' ),
			),
			admin_url( 'admin-ajax.php' )
		);
		$needs_retry = '1' === (string) $order->get_meta( '_hospo_gift_card_sync_needs_retry' );
		$sync_error  = (string) $order->get_meta( '_hospo_gift_card_sync_error' );
		$synced_at   = (string) $order->get_meta( '_hospo_gift_card_synced_at' );
		?>
		<div class="hospo-ops-gift-admin" style="margin-top:14px;padding-top:12px;border-top:1px dashed #d0d0d0;">
			<h3 style="font-size:13px;font-weight:600;margin:0 0 8px;">GIFT CARD</h3>
			<p style="font-size:12px;margin:0 0 8px;color:<?php echo $needs_retry ? '#b32d2e' : '#1d2327'; ?>;">
				<?php if ( $needs_retry ) : ?>
					NOT SYNCED TO HOSPO OPS — <?php echo esc_html( $sync_error !== '' ? $sync_error : 'push failed' ); ?>
				<?php elseif ( $synced_at !== '' ) : ?>
					SYNCED TO HOSPO OPS <?php echo esc_html( $synced_at ); ?> UTC. Paid purchases stay pending in the app until staff issue the card; SwiftPOS credit must be loaded/redeemed at the POS.
				<?php else : ?>
					Not synced to HOSPO OPS yet — paid/unpaid status syncs automatically in the background, or click SYNC NOW.
				<?php endif; ?>
			</p>
			<div style="display:flex;gap:8px;flex-wrap:wrap;">
				<button
					type="button"
					id="hospo-ops-sync-gift-<?php echo esc_attr( $order->get_id() ); ?>"
					data-order="<?php echo esc_attr( $order->get_id() ); ?>"
					data-sync-url="<?php echo esc_url( $sync_url ); ?>"
					style="display:inline-block;background:#fff;color:#1d2327;border:1px solid #8c8f94;padding:6px 12px;font-size:12px;text-decoration:none;border-radius:3px;cursor:pointer;"
				>
					<?php echo $needs_retry ? 'RETRY SYNC' : 'SYNC NOW'; ?>
				</button>
			</div>
			<script>
			( function () {
				var btn = document.getElementById( 'hospo-ops-sync-gift-<?php echo esc_js( $order->get_id() ); ?>' );
				if ( ! btn ) { return; }
				btn.addEventListener( 'click', function () {
					btn.disabled = true;
					fetch( btn.getAttribute( 'data-sync-url' ), { credentials: 'same-origin' } )
						.then( function ( r ) { return r.json(); } )
						.then( function ( d ) {
							window.alert( d && d.data && d.data.message ? d.data.message : ( d && d.data && d.data.error ? d.data.error : 'Sync failed — try again.' ) );
							if ( d && d.success ) { window.location.reload(); }
						} )
						.catch( function () { window.alert( 'Sync failed — try again.' ); } )
						.finally( function () { btn.disabled = false; } );
				} );
			} )();
			</script>
		<?php if ( $order->is_paid() ) : ?>
			<p style="font-size:12px;color:#1d2327;margin:8px 0 8px;">
				Payment is confirmed. The gift card is issued in the HOSPO OPS app (Gift Cards -&gt; WOO PURCHASES) and its PDF is available once issued — it also rides the order emails.
			</p>
			<div style="display:flex;gap:8px;flex-wrap:wrap;">
				<a href="<?php echo esc_url( $download_url ); ?>" style="display:inline-block;background:#7f54b3;color:#fff;padding:6px 12px;font-size:12px;text-decoration:none;border-radius:3px;">
					VIEW GIFT CARD PDF
				</a>
				<button
					type="button"
					id="hospo-ops-resend-gift-<?php echo esc_attr( $order->get_id() ); ?>"
					data-order="<?php echo esc_attr( $order->get_id() ); ?>"
					data-nonce="<?php echo esc_attr( wp_create_nonce( 'hospo_ops_resend_gift_email' ) ); ?>"
					style="display:inline-block;background:#fff;color:#1d2327;border:1px solid #8c8f94;padding:6px 12px;font-size:12px;text-decoration:none;border-radius:3px;cursor:pointer;"
				>
					RESEND GIFT CARD EMAIL
				</button>
			</div>
			<script>
			( function () {
				var btn = document.getElementById( 'hospo-ops-resend-gift-<?php echo esc_js( $order->get_id() ); ?>' );
				if ( ! btn ) { return; }
				btn.addEventListener( 'click', function () {
					if ( ! window.confirm( 'Email the gift card PDF to the customer now?' ) ) { return; }
					var url = ajaxurl + '?action=hospo_ops_resend_gift_email&order=' + btn.getAttribute( 'data-order' ) + '&_wpnonce=' + encodeURIComponent( btn.getAttribute( 'data-nonce' ) );
					btn.disabled = true;
					fetch( url, { credentials: 'same-origin' } )
						.then( function ( r ) { return r.json(); } )
						.then( function ( d ) {
							window.alert( d && d.data && d.data.message ? d.data.message : ( d && d.data && d.data.error ? d.data.error : 'Send failed — see WooCommerce logs.' ) );
						} )
						.catch( function () { window.alert( 'Send failed — see WooCommerce logs.' ); } )
						.finally( function () { btn.disabled = false; } );
				} );
			} )();
			</script>
		<?php else : ?>
				<p style="font-size:12px;color:#b32d2e;margin:8px 0 0;">
					Payment pending — synced to HOSPO OPS as unpaid; the gift card PDF is issued once payment is confirmed and staff issue the card in the app.
				</p>
			<?php endif; ?>
		</div>
		<?php
	}

	/**
	 * wp-admin ajax: resend the order's gift card email to the customer. Used
	 * after the app REPLACES a card (void + reissue) so the corrected PDF —
	 * fetched fresh from the app — reaches the customer immediately. WooCommerce
	 * has no API to fire emails, so this is a wp-admin click.
	 */
	public static function ajax_resend_gift_email() {
		check_ajax_referer( 'hospo_ops_resend_gift_email' );
		if ( ! current_user_can( 'edit_shop_orders' ) ) {
			wp_die( -1 );
		}

		$order_id = isset( $_GET['order'] ) ? absint( $_GET['order'] ) : 0; // phpcs:ignore WordPress.Security.NonceVerification.Recommended
		$order    = $order_id ? wc_get_order( $order_id ) : null;
		if ( ! $order || ! $order->is_paid() || ! self::order_has_gift_card( $order ) ) {
			wp_send_json_error( array( 'error' => 'Not available — payment must be confirmed and the order must contain a gift card.' ) );
		}
		if ( ! $order->get_billing_email() ) {
			wp_send_json_error( array( 'error' => 'This order has no customer email address.' ) );
		}

		// The status-appropriate customer email, invoice as the fallback — the
		// gift card PDF rides all of these (see TARGET_EMAIL_IDS).
		$by_status = array(
			'processing' => 'WC_Email_Customer_Processing_Order',
			'completed'  => 'WC_Email_Customer_Completed_Order',
			'on-hold'    => 'WC_Email_Customer_On_Hold_Order',
		);
		$email_id = isset( $by_status[ $order->get_status() ] ) ? $by_status[ $order->get_status() ] : 'WC_Email_Customer_Invoice';

		$mailer = WC()->mailer();
		if ( ! isset( $mailer->emails[ $email_id ] ) ) {
			wp_send_json_error( array( 'error' => 'The ' . $email_id . ' email is not available.' ) );
		}

		$email = $mailer->emails[ $email_id ];
		if ( ! $email->is_enabled() ) {
			$email_id = 'WC_Email_Customer_Invoice';
			if ( ! isset( $mailer->emails[ $email_id ] ) || ! $mailer->emails[ $email_id ]->is_enabled() ) {
				wp_send_json_error( array( 'error' => 'No customer email is enabled for this order (enable the invoice or order emails).' ) );
			}
			$email = $mailer->emails[ $email_id ];
		}

		$email->trigger( $order->get_id() );
		self::log(
			sprintf(
				'Gift card email resent for order %d via %s to %s',
				$order->get_id(),
				$email_id,
				$order->get_billing_email()
			)
		);
		wp_send_json_success( array( 'message' => 'Gift card email sent to ' . $order->get_billing_email() . '.' ) );
	}

	/**
	 * wp-admin ajax: stream the order's gift card PDF (fetched from the app
	 * server-side with the API key — never exposed to the browser).
	 */
	public static function ajax_download_gift_pdf() {
		check_ajax_referer( 'hospo_ops_gift_pdf' );
		if ( ! current_user_can( 'edit_shop_orders' ) ) {
			wp_die( -1 );
		}

		$order_id = isset( $_GET['order'] ) ? absint( $_GET['order'] ) : 0; // phpcs:ignore WordPress.Security.NonceVerification.Recommended
		$order    = $order_id ? wc_get_order( $order_id ) : null;
		if ( ! $order || ! $order->is_paid() || ! self::order_has_gift_card( $order ) ) {
			wp_send_json_error( array( 'error' => 'Not available yet — payment must be confirmed.' ) );
		}

		// Single direct fetch (no email retry loop — the store email already
		// attached a copy; this is the on-demand view).
		$pdf = Hospo_Ops_API::get_order_gift_card_pdf( $order_id );
		if ( is_wp_error( $pdf ) || ! is_file( $pdf ) ) {
			wp_send_json_error(
				array(
					'error' => is_wp_error( $pdf )
						? $pdf->get_error_message()
						: 'Gift card PDF is not ready yet.',
				)
			);
		}

		header( 'Content-Type: application/pdf' );		header( 'Content-Disposition: attachment; filename="Gift Card - Order ' . $order_id . '.pdf"' );
		readfile( $pdf ); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_readfile
		exit;
	}

	/**
	 * Add the gift card PDF to a matching order email.
	 *
	 * @param array  $attachments
	 * @param string $email_id The WC_Email id (e.g. 'customer_processing_order').
	 * @param mixed  $order    The email's object (WC_Order for order emails).
	 * @return array
	 */
	public static function attach_gift_card_pdf( $attachments, $email_id, $order ) {
		if ( ! in_array( $email_id, self::TARGET_EMAIL_IDS, true ) || ! $order ) {
			return $attachments;
		}

		$order_id = is_callable( array( $order, 'get_id' ) ) ? $order->get_id() : 0;
		if ( ! $order_id ) {
			return $attachments;
		}

		$order = wc_get_order( $order_id );
		if ( ! $order || ! self::order_has_gift_card( $order ) ) {
			return $attachments;
		}

		$pdf = self::cached_or_fetch( $order_id );
		if ( is_wp_error( $pdf ) || ! is_file( $pdf ) ) {
			self::log(
				sprintf(
					'Gift card PDF unavailable for order %d — email sent without attachment (%s)',
					$order_id,
					is_wp_error( $pdf ) ? $pdf->get_error_message() : 'file missing'
				)
			);
			return $attachments;
		}

		$attachments[] = $pdf;
		return $attachments;
	}

	/**
	 * Does this order contain a product from the venue's GIFT CARDS category?
	 * Variations carry no categories — resolve to the parent product.
	 */
	private static function order_has_gift_card( $order ) {
		$config = Hospo_Ops_Booking_Widget::cached_config();
		$cat    = ! is_wp_error( $config ) && ! empty( $config['giftCardCategoryId'] ) ? (string) $config['giftCardCategoryId'] : '';
		if ( ! $cat ) {
			return false; // Venue hasn't linked a GIFT CARDS category.
		}

		foreach ( $order->get_items() as $item ) {
			if ( self::item_in_category( $item, $cat ) ) {
				return true;
			}
		}
		return false;
	}

	/** True when an order line's product (or parent, for variations) is in the category. */
	private static function item_in_category( $item, $category_id ) {
		if ( ! $item || ! method_exists( $item, 'get_product' ) ) {
			return false;
		}
		$product = $item->get_product();
		if ( ! $product ) {
			return false;
		}
		$parent_id = method_exists( $product, 'get_parent_id' ) ? $product->get_parent_id() : 0;
		$lookup    = $parent_id ? wc_get_product( $parent_id ) : $product;
		if ( ! $lookup ) {
			$lookup = $product;
		}
		foreach ( $lookup->get_category_ids() as $cid ) {
			if ( (string) $cid === (string) $category_id ) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Fetch the PDF afresh for every email (no file cache).
	 *
	 * The app's public endpoint generates lazily and skips VOIDED cards, so a
	 * refetch is the only way a REPLACED card (void + reissue from the app)
	 * reaches the next order email — a cached path would attach the stale,
	 * voided card's PDF. The retry loop still rides out the payment-confirmed →
	 * card-minted race (a 404 is transient).
	 *
	 * @return string|WP_Error Local file path on success.
	 */
	private static function cached_or_fetch( $order_id ) {
		$pdf = null;
		foreach ( self::RETRY_DELAYS as $delay ) {
			if ( $delay ) {
				sleep( $delay );
			}
			$pdf = Hospo_Ops_API::get_order_gift_card_pdf( $order_id );
			if ( ! is_wp_error( $pdf ) ) {
				return $pdf;
			}
		}
		return $pdf;
	}

	private static function log( $message ) {
		if ( function_exists( 'wc_get_logger' ) ) {
			wc_get_logger()->warning( 'HOSPO OPS: ' . $message, array( 'source' => 'hospo-ops' ) );
		}
	}
}

Hospo_Ops_Gift_Cards::init();
