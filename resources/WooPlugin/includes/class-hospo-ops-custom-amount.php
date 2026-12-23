<?php
/**
 * Custom-amount gift cards (HOSPO OPS #610, phase 3 of #605).
 *
 * A product in the venue's linked GIFT CARDS category can enable "allow
 * custom amount" with min/max/step product meta. Checkout then shows an
 * amount field (classic checkout + the Divi module, or an additional checkout
 * field on the WooCommerce Blocks/Store API checkout). The entered amount is
 * validated server-side (blank / min / max / step) and the plugin sets the
 * WooCommerce line price to that amount itself — a posted price is never
 * trusted. The amount is stored on the order item as `_hospo_gift_card_amount`
 * and the purchase push payload carries it as `customAmount` on the line.
 *
 * Fixed denominations stay as the variable product; a cart with fixed and
 * custom-amount lines still pushes one purchase whose expected card value is
 * the sum of the lines (the app issues one card). Only products in the linked
 * GIFT CARDS category are affected — unlinked / disabled products behave as
 * normal WooCommerce products.
 */
class Hospo_Ops_Custom_Amount {

	const META_ENABLED = '_hospo_custom_amount_enabled';
	const META_MIN     = '_hospo_custom_amount_min';
	const META_MAX     = '_hospo_custom_amount_max';
	const META_STEP    = '_hospo_custom_amount_step';

	/** Order item meta read by Hospo_Ops_Gift_Cards::build_order_payload(). */
	const ORDER_ITEM_META = '_hospo_gift_card_amount';

	/** Cart item data key holding the validated amount for the current cart. */
	const CART_KEY = 'hospo_custom_amount';

	/** Classic checkout field name (array keyed by cart item key). */
	const FIELD = '_hospo_custom_amount';

	/** WooCommerce Blocks additional checkout field + Store API callback. */
	const BLOCKS_FIELD     = 'hospo-ops/gift-card-amount';
	const UPDATE_NAMESPACE = 'hospo-ops-custom-amount';

	/** Mirrors the app's MAX_GIFT_CARD_AMOUNT. */
	const MAX_AMOUNT = 10000;

	const DEFAULT_MIN  = 10;
	const DEFAULT_MAX  = 500;
	const DEFAULT_STEP = 1;

	public static function init() {
		// Product data panel: allow custom amount + min/max/step.
		add_action( 'woocommerce_product_options_general_product_data', array( __CLASS__, 'render_product_fields' ) );
		add_action( 'woocommerce_process_product_meta', array( __CLASS__, 'save_product_fields' ), 10, 2 );

		// Classic checkout (shortcode + Divi module).
		add_action( 'woocommerce_checkout_update_order_review', array( __CLASS__, 'on_update_order_review' ), 10, 1 );
		add_action( 'woocommerce_checkout_process', array( __CLASS__, 'validate_classic_checkout' ) );
		add_filter( 'woocommerce_before_calculate_totals', array( __CLASS__, 'apply_cart_prices' ), 20, 1 );
		add_action( 'woocommerce_checkout_create_order_line_item', array( __CLASS__, 'save_order_item_meta' ), 10, 4 );

		// Store API / Blocks checkout.
		add_action( 'woocommerce_blocks_loaded', array( __CLASS__, 'register_blocks_update_callback' ) );
		add_action( 'woocommerce_init', array( __CLASS__, 'register_blocks_field' ) );
		add_action( 'woocommerce_store_api_cart_errors', array( __CLASS__, 'store_api_cart_errors' ), 10, 2 );
		add_action( 'woocommerce_store_api_checkout_update_customer_from_request', array( __CLASS__, 'store_api_apply_request' ), 10, 2 );
		add_action( 'woocommerce_store_api_checkout_update_order_from_request', array( __CLASS__, 'store_api_save_order_item_meta' ), 20, 2 );
		add_action( 'woocommerce_validate_additional_field', array( __CLASS__, 'validate_blocks_field' ), 10, 3 );
	}

	// ── Product settings ─────────────────────────────────────────────────

	/**
	 * Product data → General: allow custom amount toggle + min/max/step.
	 */
	public static function render_product_fields() {
		global $post;
		$product_id = $post && isset( $post->ID ) ? (int) $post->ID : 0;
		$rules      = self::parse_rules(
			get_post_meta( $product_id, self::META_ENABLED, true ),
			get_post_meta( $product_id, self::META_MIN, true ),
			get_post_meta( $product_id, self::META_MAX, true ),
			get_post_meta( $product_id, self::META_STEP, true )
		);
		$enabled = 'yes' === get_post_meta( $product_id, self::META_ENABLED, true );

		echo '<div class="options_group hospo-ops-custom-amount">';
		echo '<input type="hidden" name="hospo_custom_amount_form" value="1" />';
		woocommerce_wp_checkbox(
			array(
				'id'          => self::META_ENABLED,
				'label'       => 'Custom amount gift card',
				'description' => 'Let the customer enter the gift-card amount at checkout (HOSPO OPS).',
				'value'       => $enabled ? 'yes' : '',
			)
		);
		woocommerce_wp_text_input(
			array(
				'id'                => self::META_MIN,
				'label'             => 'Minimum amount ($)',
				'type'              => 'number',
				'value'             => self::format_amount( $rules['min'] ),
				'custom_attributes' => array(
					'min'  => '0.01',
					'max'  => (string) self::MAX_AMOUNT,
					'step' => '0.01',
				),
				'description'       => 'Lowest amount a customer can enter.',
				'desc_tip'          => true,
			)
		);
		woocommerce_wp_text_input(
			array(
				'id'                => self::META_MAX,
				'label'             => 'Maximum amount ($)',
				'type'              => 'number',
				'value'             => self::format_amount( $rules['max'] ),
				'custom_attributes' => array(
					'min'  => '0.01',
					'max'  => (string) self::MAX_AMOUNT,
					'step' => '0.01',
				),
				'description'       => 'Highest amount a customer can enter.',
				'desc_tip'          => true,
			)
		);
		woocommerce_wp_text_input(
			array(
				'id'                => self::META_STEP,
				'label'             => 'Amount step ($)',
				'type'              => 'number',
				'value'             => self::format_amount( $rules['step'] ),
				'custom_attributes' => array(
					'min'  => '0.01',
					'max'  => (string) self::MAX_AMOUNT,
					'step' => '0.01',
				),
				'description'       => 'Amounts must be the minimum plus whole steps of this value (e.g. $10 + $5 steps).',
				'desc_tip'          => true,
			)
		);
		echo '<p class="form-field hospo-ops-custom-amount-hint" style="margin:0 12px 12px 162px;"><span class="description">Only products in the venue\'s linked GIFT CARDS category (Gift Cards &rarr; WOOCOMMERCE in HOSPO OPS) use this. The entered amount becomes the WooCommerce line price; fixed denominations stay as the variable product.</span></p>';
		echo '</div>';
	}

	/**
	 * Save the product data settings. Bounds are clamped server-side.
	 */
	public static function save_product_fields( $post_id, $product = null ) {
		if ( ! isset( $_POST['hospo_custom_amount_form'] ) ) { // phpcs:ignore WordPress.Security.NonceVerification.Missing
			return; // Our product panel was not part of this save (quick edit / REST / import).
		}
		$enabled = isset( $_POST[ self::META_ENABLED ] ) ? 'yes' : 'no'; // phpcs:ignore WordPress.Security.NonceVerification.Missing
		$min     = isset( $_POST[ self::META_MIN ] ) ? wp_unslash( $_POST[ self::META_MIN ] ) : ''; // phpcs:ignore WordPress.Security.NonceVerification.Missing,WordPress.Security.ValidatedSanitizedInput.InputNotSanitized
		$max     = isset( $_POST[ self::META_MAX ] ) ? wp_unslash( $_POST[ self::META_MAX ] ) : ''; // phpcs:ignore WordPress.Security.NonceVerification.Missing,WordPress.Security.ValidatedSanitizedInput.InputNotSanitized
		$step    = isset( $_POST[ self::META_STEP ] ) ? wp_unslash( $_POST[ self::META_STEP ] ) : ''; // phpcs:ignore WordPress.Security.NonceVerification.Missing,WordPress.Security.ValidatedSanitizedInput.InputNotSanitized
		$rules   = self::parse_rules( $enabled, $min, $max, $step );

		update_post_meta( $post_id, self::META_ENABLED, $enabled );
		update_post_meta( $post_id, self::META_MIN, self::format_amount( $rules['min'] ) );
		update_post_meta( $post_id, self::META_MAX, self::format_amount( $rules['max'] ) );
		update_post_meta( $post_id, self::META_STEP, self::format_amount( $rules['step'] ) );
	}

	/**
	 * Normalise the product meta into bounded rules. Disabled products still
	 * keep their saved bounds so toggling the checkbox back on is lossless.
	 */
	private static function parse_rules( $enabled, $raw_min, $raw_max, $raw_step ) {
		$min  = self::clean_number( $raw_min, self::DEFAULT_MIN );
		$max  = self::clean_number( $raw_max, self::DEFAULT_MAX );
		$step = self::clean_number( $raw_step, self::DEFAULT_STEP );

		if ( $min < 0.01 ) {
			$min = 0.01;
		}
		if ( $min > self::MAX_AMOUNT ) {
			$min = self::MAX_AMOUNT;
		}
		if ( $max < 0.01 ) {
			$max = 0.01;
		}
		if ( $max > self::MAX_AMOUNT ) {
			$max = self::MAX_AMOUNT;
		}
		if ( $max < $min ) {
			$max = $min;
		}
		if ( $step < 0.01 ) {
			$step = self::DEFAULT_STEP;
		}
		if ( $step > self::MAX_AMOUNT ) {
			$step = self::MAX_AMOUNT;
		}

		return array(
			'enabled' => 'yes' === $enabled,
			'min'     => round( $min, 2 ),
			'max'     => round( $max, 2 ),
			'step'    => round( $step, 2 ),
		);
	}

	private static function clean_number( $raw, $default ) {
		if ( is_string( $raw ) || is_numeric( $raw ) ) {
			$value = function_exists( 'wc_format_decimal' ) ? wc_format_decimal( trim( (string) $raw ) ) : trim( (string) $raw );
			if ( '' !== $value && is_numeric( $value ) ) {
				return (float) $value;
			}
		}
		return (float) $default;
	}

	private static function format_amount( $value ) {
		return number_format( (float) $value, 2, '.', '' );
	}

	private static function format_money( $value ) {
		$symbol = '$';
		if ( function_exists( 'get_woocommerce_currency_symbol' ) ) {
			$raw = get_woocommerce_currency_symbol();
			if ( is_string( $raw ) && '' !== $raw ) {
				$symbol = html_entity_decode( wp_strip_all_tags( $raw ), ENT_QUOTES, 'UTF-8' );
			}
		}
		return $symbol . number_format( (float) $value, 2, '.', '' );
	}

	// ── Rules + validation ───────────────────────────────────────────────

	/**
	 * Rules for a product (resolves a variation to its parent). Returns null
	 * unless the product has "allow custom amount" enabled.
	 *
	 * @return array|null
	 */
	public static function product_rules( $product_or_id ) {
		$product_id = 0;
		if ( is_object( $product_or_id ) ) {
			if ( method_exists( $product_or_id, 'get_parent_id' ) && $product_or_id->get_parent_id() ) {
				$product_id = (int) $product_or_id->get_parent_id();
			} elseif ( method_exists( $product_or_id, 'get_id' ) ) {
				$product_id = (int) $product_or_id->get_id();
			}
		} elseif ( is_numeric( $product_or_id ) ) {
			$product_id = (int) $product_or_id;
		}
		if ( $product_id <= 0 ) {
			return null;
		}
		if ( 'yes' !== get_post_meta( $product_id, self::META_ENABLED, true ) ) {
			return null;
		}
		return self::parse_rules(
			'yes',
			get_post_meta( $product_id, self::META_MIN, true ),
			get_post_meta( $product_id, self::META_MAX, true ),
			get_post_meta( $product_id, self::META_STEP, true )
		);
	}

	/** True when the product (or its parent variation) sits in the linked GIFT CARDS category. */
	public static function product_in_gift_card_category( $product ) {
		if ( ! $product || ! method_exists( $product, 'get_category_ids' ) ) {
			return false;
		}
		if ( ! class_exists( 'Hospo_Ops_Booking_Widget' ) ) {
			return false;
		}
		$config = Hospo_Ops_Booking_Widget::cached_config();
		$cat    = ! is_wp_error( $config ) && ! empty( $config['giftCardCategoryId'] ) ? (string) $config['giftCardCategoryId'] : '';
		if ( '' === $cat ) {
			return false;
		}
		$lookup = $product;
		$parent_id = method_exists( $product, 'get_parent_id' ) ? (int) $product->get_parent_id() : 0;
		if ( $parent_id && function_exists( 'wc_get_product' ) ) {
			$parent = wc_get_product( $parent_id );
			if ( $parent ) {
				$lookup = $parent;
			}
		}
		foreach ( $lookup->get_category_ids() as $cid ) {
			if ( (string) $cid === $cat ) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Rules when the product is an active custom-amount gift card (enabled +
	 * linked category), otherwise null.
	 *
	 * @return array|null
	 */
	public static function product_offers_custom_amount( $product ) {
		if ( ! $product ) {
			return null;
		}
		if ( ! self::product_in_gift_card_category( $product ) ) {
			return null;
		}
		return self::product_rules( $product );
	}

	/**
	 * Rules for a cart item's product, or null when it is not custom-amount.
	 *
	 * @return array|null
	 */
	private static function cart_item_rules( $cart_item ) {
		if ( ! is_array( $cart_item ) || ! isset( $cart_item['data'] ) || ! is_object( $cart_item['data'] ) ) {
			return null;
		}
		return self::product_offers_custom_amount( $cart_item['data'] );
	}

	private static function item_name( $cart_item ) {
		$name = '';
		if ( is_array( $cart_item ) && isset( $cart_item['data'] ) && is_object( $cart_item['data'] ) && method_exists( $cart_item['data'], 'get_name' ) ) {
			$name = (string) $cart_item['data']->get_name();
		}
		if ( '' === $name ) {
			$name = 'gift card';
		}
		$name = wp_strip_all_tags( $name );
		if ( function_exists( 'mb_substr' ) ) {
			$name = mb_substr( $name, 0, 100 );
		} else {
			$name = substr( $name, 0, 100 );
		}
		return $name;
	}

	/**
	 * Validate a customer-entered amount (string/number) against the product
	 * rules. Blank, junk, out-of-range and off-step values are all rejected.
	 *
	 * @return array{ok:bool,amount:float,error:string}
	 */
	public static function validate_amount( $raw, $rules, $label = '' ) {
		$name = '' !== trim( (string) $label ) ? trim( (string) $label ) : 'gift card';
		$text = is_scalar( $raw ) ? trim( (string) $raw ) : '';
		if ( '' === $text ) {
			return array(
				'ok'     => false,
				'amount' => 0.0,
				'error'  => sprintf( 'Please enter a gift card amount for %s.', $name ),
			);
		}
		if ( ! preg_match( '/^\d+(?:\.\d{1,2})?$/', $text ) ) {
			return array(
				'ok'     => false,
				'amount' => 0.0,
				'error'  => sprintf( 'Gift card amount for %s must be a dollar amount (e.g. 50 or 50.00).', $name ),
			);
		}
		$amount = round( (float) $text, 2 );
		$min    = (float) $rules['min'];
		$max    = (float) $rules['max'];
		$step   = (float) $rules['step'];

		if ( $amount <= 0 || $amount > self::MAX_AMOUNT ) {
			return array(
				'ok'     => false,
				'amount' => $amount,
				'error'  => sprintf( 'Gift card amount for %s must be between %s and %s.', $name, self::format_money( $min ), self::format_money( $max ) ),
			);
		}
		if ( $amount < $min || $amount > $max ) {
			return array(
				'ok'     => false,
				'amount' => $amount,
				'error'  => sprintf( 'Gift card amount for %s must be between %s and %s.', $name, self::format_money( $min ), self::format_money( $max ) ),
			);
		}
		if ( $step > 0 && abs( $amount - $min ) > 0.0001 ) {
			$steps = ( $amount - $min ) / $step;
			if ( abs( $steps - round( $steps ) ) > 0.000001 ) {
				return array(
					'ok'     => false,
					'amount' => $amount,
					'error'  => sprintf( 'Gift card amount for %s must be in steps of %s from %s.', $name, self::format_money( $step ), self::format_money( $min ) ),
				);
			}
		}
		return array(
			'ok'     => true,
			'amount' => $amount,
			'error'  => '',
		);
	}

	// ── Cart helpers ─────────────────────────────────────────────────────

	public static function cart_has_custom_amount( $cart = null ) {
		if ( null === $cart ) {
			if ( ! function_exists( 'WC' ) || ! isset( WC()->cart ) || ! WC()->cart ) {
				return false;
			}
			$cart = WC()->cart;
		}
		if ( ! is_object( $cart ) || ! method_exists( $cart, 'get_cart' ) ) {
			return false;
		}
		foreach ( $cart->get_cart() as $item ) {
			if ( self::cart_item_rules( $item ) ) {
				return true;
			}
		}
		return false;
	}

	/** @return array|null First custom-amount cart line (key, rules, name, qty). */
	private static function first_custom_line() {
		if ( ! function_exists( 'WC' ) || ! isset( WC()->cart ) || ! WC()->cart ) {
			return null;
		}
		foreach ( WC()->cart->get_cart() as $key => $item ) {
			$rules = self::cart_item_rules( $item );
			if ( ! $rules ) {
				continue;
			}
			return array(
				'key'   => $key,
				'rules' => $rules,
				'name'  => self::item_name( $item ),
				'qty'   => isset( $item['quantity'] ) ? max( 1, (int) $item['quantity'] ) : 1,
			);
		}
		return null;
	}

	/** Localised rules for the Blocks checkout script (null-safe off-cart). */
	public static function script_data() {
		$line = self::first_custom_line();
		if ( ! $line ) {
			return array( 'enabled' => false );
		}
		return array(
			'enabled' => true,
			'label'   => $line['name'],
			'min'     => $line['rules']['min'],
			'max'     => $line['rules']['max'],
			'step'    => $line['rules']['step'],
		);
	}

	private static function field_default_amount( $rules, $product, $stored = null ) {
		if ( null !== $stored && '' !== $stored ) {
			$check = self::validate_amount( $stored, $rules );
			if ( $check['ok'] ) {
				return $check['amount'];
			}
		}
		$price = is_object( $product ) && method_exists( $product, 'get_price' ) ? (float) $product->get_price() : 0.0;
		if ( $price > 0 ) {
			$check = self::validate_amount( self::format_amount( $price ), $rules );
			if ( $check['ok'] ) {
				return $check['amount'];
			}
		}
		return (float) $rules['min'];
	}

	// ── Classic checkout rendering ───────────────────────────────────────

	/**
	 * The custom-amount inputs for the classic/Divi checkout section. One
	 * number field per custom-amount cart line; named so the whole checkout
	 * form posts them (`_hospo_custom_amount[<cart item key>]`).
	 */
	public static function render_checkout_fields() {
		if ( ! function_exists( 'WC' ) || ! isset( WC()->cart ) || ! WC()->cart || WC()->cart->is_empty() ) {
			return '';
		}
		$html = '';
		foreach ( WC()->cart->get_cart() as $key => $item ) {
			$rules = self::cart_item_rules( $item );
			if ( ! $rules ) {
				continue;
			}
			$product = isset( $item['data'] ) ? $item['data'] : null;
			$name    = self::item_name( $item );
			$qty     = isset( $item['quantity'] ) ? max( 1, (int) $item['quantity'] ) : 1;
			$stored  = isset( $item[ self::CART_KEY ] ) ? $item[ self::CART_KEY ] : null;
			$value   = self::field_default_amount( $rules, $product, $stored );
			$input_id = 'hospo_custom_amount_' . sanitize_key( (string) $key );
			$label    = $qty > 1 ? sprintf( 'Gift card amount per card — %s ($)', $name ) : sprintf( 'Gift card amount — %s ($)', $name );
			$hint     = sprintf(
				'%s – %s, in %s steps%s.',
				self::format_money( $rules['min'] ),
				self::format_money( $rules['max'] ),
				self::format_money( $rules['step'] ),
				$qty > 1 ? ' per card' : ''
			);

			ob_start();
			?>
			<div class="hospo-ops-field hospo-ops-custom-amount-field" data-hospo-custom-amount-wrap>
				<label class="hospo-ops-label" for="<?php echo esc_attr( $input_id ); ?>"><?php echo esc_html( $label ); ?></label>
				<input
					type="number"
					id="<?php echo esc_attr( $input_id ); ?>"
					name="<?php echo esc_attr( self::FIELD . '[' . $key . ']' ); ?>"
					value="<?php echo esc_attr( self::format_amount( $value ) ); ?>"
					min="<?php echo esc_attr( self::format_amount( $rules['min'] ) ); ?>"
					max="<?php echo esc_attr( self::format_amount( $rules['max'] ) ); ?>"
					step="<?php echo esc_attr( self::format_amount( $rules['step'] ) ); ?>"
					inputmode="decimal"
					autocomplete="off"
					required
					data-hospo-custom-amount
					data-min="<?php echo esc_attr( self::format_amount( $rules['min'] ) ); ?>"
					data-max="<?php echo esc_attr( self::format_amount( $rules['max'] ) ); ?>"
					data-step="<?php echo esc_attr( self::format_amount( $rules['step'] ) ); ?>"
					data-label="<?php echo esc_attr( $name ); ?>"
				/>
				<p class="hospo-ops-hint"><?php echo esc_html( $hint ); ?> Enter the amount you want on the card; the line price becomes this amount.</p>
				<p class="hospo-ops-error" data-hospo-custom-amount-error hidden></p>
			</div>
			<?php
			$html .= ob_get_clean();
		}
		return $html;
	}

	// ── Classic checkout server handling ─────────────────────────────────

	/**
	 * Update-order-review AJAX: validate posted custom amounts, persist the
	 * valid ones into cart item data and recalculate so the review shows the
	 * amount the customer will actually pay.
	 */
	public static function on_update_order_review( $post_data ) {
		if ( ! function_exists( 'WC' ) || ! isset( WC()->cart ) || ! WC()->cart || WC()->cart->is_empty() ) {
			return;
		}
		$posted = array();
		if ( is_string( $post_data ) && '' !== $post_data ) {
			$parsed = array();
			parse_str( $post_data, $parsed );
			if ( isset( $parsed[ self::FIELD ] ) && is_array( $parsed[ self::FIELD ] ) ) {
				$posted = $parsed[ self::FIELD ];
			}
		}
		if ( empty( $posted ) ) {
			return;
		}
		$cart   = WC()->cart;
		$custom = false;
		foreach ( $cart->get_cart() as $key => $item ) {
			$rules = self::cart_item_rules( $item );
			if ( ! $rules ) {
				continue;
			}
			$custom = true;
			if ( ! array_key_exists( $key, $posted ) ) {
				continue;
			}
			$raw   = is_scalar( $posted[ $key ] ) ? sanitize_text_field( (string) $posted[ $key ] ) : '';
			$check = self::validate_amount( $raw, $rules, self::item_name( $item ) );
			if ( $check['ok'] ) {
				$cart->cart_contents[ $key ][ self::CART_KEY ] = $check['amount'];
			} else {
				unset( $cart->cart_contents[ $key ][ self::CART_KEY ] );
			}
		}
		if ( ! $custom ) {
			return;
		}
		$cart->set_session();
		$cart->calculate_totals();
	}

	/**
	 * Place-order validation for classic checkout: every custom-amount line
	 * must post a valid in-range, on-step amount (blank / missing included).
	 */
	public static function validate_classic_checkout() {
		if ( ! function_exists( 'WC' ) || ! isset( WC()->cart ) || ! WC()->cart || WC()->cart->is_empty() ) {
			return;
		}
		$cart   = WC()->cart;
		$posted = isset( $_POST[ self::FIELD ] ) && is_array( $_POST[ self::FIELD ] ) ? wp_unslash( $_POST[ self::FIELD ] ) : array(); // phpcs:ignore WordPress.Security.NonceVerification.Missing
		$valid  = true;
		$custom = false;
		$changed = false;

		foreach ( $cart->get_cart() as $key => $item ) {
			$rules = self::cart_item_rules( $item );
			if ( ! $rules ) {
				continue;
			}
			$custom = true;
			$name   = self::item_name( $item );
			$raw    = '';
			if ( array_key_exists( $key, $posted ) ) {
				$raw = is_scalar( $posted[ $key ] ) ? sanitize_text_field( (string) $posted[ $key ] ) : '';
			}
			$check = self::validate_amount( $raw, $rules, $name );
			if ( ! $check['ok'] ) {
				$valid = false;
				wc_add_notice( $check['error'], 'error' );
				continue;
			}
			$current = isset( $cart->cart_contents[ $key ][ self::CART_KEY ] ) ? (float) $cart->cart_contents[ $key ][ self::CART_KEY ] : null;
			if ( null === $current || abs( $current - $check['amount'] ) > 0.0001 ) {
				$changed = true;
			}
			$cart->cart_contents[ $key ][ self::CART_KEY ] = $check['amount'];
		}

		if ( $custom && $valid && $changed ) {
			$cart->set_session();
			$cart->calculate_totals();
		}
	}

	/**
	 * Set the WooCommerce line price to the validated amount server-side.
	 * Runs for classic checkout + Store API cart recalculation; a posted
	 * price is never used, only the cart item's validated custom amount.
	 */
	public static function apply_cart_prices( $cart ) {
		if ( ! is_object( $cart ) || ! method_exists( $cart, 'get_cart' ) || $cart->is_empty() ) {
			return;
		}
		if ( is_admin() && ! wp_doing_ajax() ) {
			return;
		}
		$posted = null;
		if ( isset( $_POST[ self::FIELD ] ) && is_array( $_POST[ self::FIELD ] ) ) { // phpcs:ignore WordPress.Security.NonceVerification.Missing
			$posted = wp_unslash( $_POST[ self::FIELD ] ); // phpcs:ignore WordPress.Security.NonceVerification.Missing,WordPress.Security.ValidatedSanitizedInput.InputNotSanitized
		}
		foreach ( $cart->get_cart() as $key => $item ) {
			$rules = self::cart_item_rules( $item );
			if ( ! $rules ) {
				continue;
			}
			$name   = self::item_name( $item );
			$amount = null;

			// Posted value (classic place-order request) wins and is validated.
			if ( is_array( $posted ) && array_key_exists( $key, $posted ) ) {
				$raw   = is_scalar( $posted[ $key ] ) ? sanitize_text_field( (string) $posted[ $key ] ) : '';
				$check = self::validate_amount( $raw, $rules, $name );
				if ( $check['ok'] ) {
					$amount = $check['amount'];
					$cart->cart_contents[ $key ][ self::CART_KEY ] = $amount;
				} else {
					unset( $cart->cart_contents[ $key ][ self::CART_KEY ] );
				}
			}

			// Stored value (update-order-review / Blocks cart extension update).
			if ( null === $amount && isset( $cart->cart_contents[ $key ][ self::CART_KEY ] ) ) {
				$check = self::validate_amount( $cart->cart_contents[ $key ][ self::CART_KEY ], $rules, $name );
				if ( $check['ok'] ) {
					$amount = $check['amount'];
				}
			}

			if ( null !== $amount && isset( $item['data'] ) && is_object( $item['data'] ) && method_exists( $item['data'], 'set_price' ) ) {
				$item['data']->set_price( $amount );
				// Make sure the copy stored in the cart contents is repriced too.
				if ( isset( $cart->cart_contents[ $key ]['data'] ) && is_object( $cart->cart_contents[ $key ]['data'] ) && $cart->cart_contents[ $key ]['data'] !== $item['data'] ) {
					$cart->cart_contents[ $key ]['data']->set_price( $amount );
				}
			}
		}
	}

	/**
	 * Store the validated amount on the order line item (`_hospo_gift_card_amount`)
	 * so the pushed purchase payload carries it and the admin can audit it.
	 */
	public static function save_order_item_meta( $item, $cart_item_key, $values, $order ) {
		if ( ! is_object( $item ) || ! method_exists( $item, 'update_meta_data' ) ) {
			return;
		}
		$rules = self::cart_item_rules( $values );
		if ( ! $rules ) {
			return;
		}
		$name   = self::item_name( $values );
		$amount = null;
		if ( isset( $values[ self::CART_KEY ] ) ) {
			$check = self::validate_amount( $values[ self::CART_KEY ], $rules, $name );
			if ( $check['ok'] ) {
				$amount = $check['amount'];
			}
		}
		if ( null === $amount && isset( $_POST[ self::FIELD ][ $cart_item_key ] ) ) { // phpcs:ignore WordPress.Security.NonceVerification.Missing
			$raw   = is_scalar( $_POST[ self::FIELD ][ $cart_item_key ] ) ? sanitize_text_field( wp_unslash( (string) $_POST[ self::FIELD ][ $cart_item_key ] ) ) : ''; // phpcs:ignore WordPress.Security.NonceVerification.Missing
			$check = self::validate_amount( $raw, $rules, $name );
			if ( $check['ok'] ) {
				$amount = $check['amount'];
			}
		}
		if ( null !== $amount ) {
			$item->update_meta_data( self::ORDER_ITEM_META, self::format_amount( $amount ) );
		}
	}

	// ── Store API / Blocks checkout ──────────────────────────────────────

	/**
	 * Register the cart extension update callback on `woocommerce_blocks_loaded`
	 * (the Store API extension registry is ready then; fires on plugins_loaded).
	 */
	public static function register_blocks_update_callback() {
		if ( function_exists( 'woocommerce_store_api_register_update_callback' ) ) {
			woocommerce_store_api_register_update_callback(
				array(
					'namespace' => self::UPDATE_NAMESPACE,
					'callback'  => array( __CLASS__, 'blocks_update_callback' ),
				)
			);
		}
	}

	/**
	 * Register the Blocks checkout additional field on `woocommerce_init`
	 * (after `after_setup_theme`, the supported registration point for the
	 * CheckoutFields API; newer WooCommerce rejects very early registration).
	 * Registered when the cart is not hydrated yet OR holds a custom-amount
	 * line — the Blocks script hides the field on non-custom carts.
	 */
	public static function register_blocks_field() {
		$cart_ready = function_exists( 'WC' ) && isset( WC()->cart ) && WC()->cart && ! WC()->cart->is_empty();
		if ( $cart_ready && ! self::cart_has_custom_amount( WC()->cart ) ) {
			return;
		}
		if ( ! class_exists( 'Automattic\WooCommerce\Blocks\Package' ) ||
			! class_exists( 'Automattic\WooCommerce\Blocks\Domain\Services\CheckoutFields' ) ) {
			return;
		}

		$fields = \Automattic\WooCommerce\Blocks\Package::container()
			->get( \Automattic\WooCommerce\Blocks\Domain\Services\CheckoutFields::class );

		$line = $cart_ready ? self::first_custom_line() : null;
		$label = $line
			? sprintf( 'Gift card amount — %s ($)', $line['name'] )
			: 'Gift card amount ($)';

		$fields->register_checkout_field(
			array(
				'id'         => self::BLOCKS_FIELD,
				'label'      => $label,
				'location'   => 'order',
				'type'       => 'text',
				'required'   => false,
				'attributes' => array(
					'data-hospo-custom-amount' => '1',
				),
			)
		);
	}

	/**
	 * `cart/extensions` update callback: a Blocks checkout field change posts
	 * the entered amount here; validate it and store it in cart item data so
	 * the cart totals recalculate with the new line price. Invalid input
	 * clears the stored amount (the client shows the inline error; checkout
	 * validates the submitted field server-side).
	 */
	public static function blocks_update_callback( $data ) {
		if ( ! function_exists( 'WC' ) || ! isset( WC()->cart ) || ! WC()->cart || WC()->cart->is_empty() ) {
			return;
		}
		$cart = WC()->cart;
		$raw  = is_array( $data ) && isset( $data['amount'] ) && is_scalar( $data['amount'] ) ? (string) $data['amount'] : '';
		$valid = array();
		$failed = false;
		foreach ( $cart->get_cart() as $key => $item ) {
			$rules = self::cart_item_rules( $item );
			if ( ! $rules ) {
				continue;
			}
			$check = self::validate_amount( $raw, $rules, self::item_name( $item ) );
			if ( ! $check['ok'] ) {
				$failed = true;
				break;
			}
			$valid[ $key ] = $check['amount'];
		}
		if ( $failed || empty( $valid ) ) {
			foreach ( $cart->get_cart() as $key => $item ) {
				if ( self::cart_item_rules( $item ) ) {
					unset( $cart->cart_contents[ $key ][ self::CART_KEY ] );
				}
			}
		} else {
			foreach ( $valid as $key => $amount ) {
				$cart->cart_contents[ $key ][ self::CART_KEY ] = $amount;
			}
		}
		$cart->set_session();
	}

	/**
	 * Store API cart validation: a stored custom amount must still be valid
	 * (e.g. product rules changed or a tampered session). Used on cart reads
	 * and checkout; checkout requests with a missing/invalid submitted or
	 * stored amount are aborted in `store_api_apply_request()` because
	 * WooCommerce runs `validate_cart()` before that hook on released
	 * versions, so this action cannot block an optional-empty field on its own.
	 */
	public static function store_api_cart_errors( $errors, $cart ) {
		if ( ! is_object( $cart ) || ! method_exists( $cart, 'get_cart' ) ) {
			return;
		}
		foreach ( $cart->get_cart() as $key => $item ) {
			$rules = self::cart_item_rules( $item );
			if ( ! $rules ) {
				continue;
			}
			if ( isset( $cart->cart_contents[ $key ][ self::CART_KEY ] ) && '' !== $cart->cart_contents[ $key ][ self::CART_KEY ] ) {
				$check = self::validate_amount( $cart->cart_contents[ $key ][ self::CART_KEY ], $rules, self::item_name( $item ) );
				if ( ! $check['ok'] && is_object( $errors ) && method_exists( $errors, 'add' ) ) {
					$errors->add( 'hospo_ops_custom_amount_invalid', $check['error'] );
				}
			}
		}
	}

	/** Clear the validated custom amounts stored on all custom cart lines. */
	private static function clear_stored_cart_amounts( $cart ) {
		if ( ! is_object( $cart ) || ! isset( $cart->cart_contents ) || ! is_array( $cart->cart_contents ) ) {
			return;
		}
		foreach ( $cart->cart_contents as $key => $item ) {
			if ( self::cart_item_rules( $item ) ) {
				unset( $cart->cart_contents[ $key ][ self::CART_KEY ] );
			}
		}
		if ( method_exists( $cart, 'set_session' ) ) {
			$cart->set_session();
		}
	}

	/**
	 * Abort a Store API checkout request with a validation error. Throwing the
	 * Store API RouteException from `woocommerce_store_api_checkout_update_customer_from_request`
	 * reliably stops order creation before payment on every supported
	 * WooCommerce version (no reliance on a later cart-validation pass).
	 */
	private static function abort_store_api_checkout( $message ) {
		$message = (string) $message;
		if ( class_exists( 'Automattic\WooCommerce\StoreApi\Exceptions\RouteException' ) ) {
			throw new \Automattic\WooCommerce\StoreApi\Exceptions\RouteException(
				'hospo_ops_custom_amount_invalid',
				$message,
				400
			);
		}
		if ( class_exists( 'Automattic\WooCommerce\Blocks\StoreApi\Exceptions\RouteException' ) ) {
			throw new \Automattic\WooCommerce\Blocks\StoreApi\Exceptions\RouteException(
				'hospo_ops_custom_amount_invalid',
				$message,
				400
			);
		}
		throw new \RuntimeException( $message ); // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped
	}

	/**
	 * Extract the Blocks checkout field value from a Store API request.
	 */
	private static function blocks_field_from_request( $request ) {
		$additional = null;
		if ( is_object( $request ) && method_exists( $request, 'get_param' ) ) {
			$additional = $request->get_param( 'additional_fields' );
		} elseif ( is_array( $request ) && isset( $request['additional_fields'] ) ) {
			$additional = $request['additional_fields'];
		}
		if ( is_array( $additional ) && array_key_exists( self::BLOCKS_FIELD, $additional ) ) {
			$value = $additional[ self::BLOCKS_FIELD ];
			return is_scalar( $value ) ? (string) $value : '';
		}
		return null;
	}

	/**
	 * Store API checkout request: validate + apply the submitted Blocks field
	 * value to the custom-amount cart lines BEFORE order creation. Released
	 * WooCommerce runs `validate_cart()` (`woocommerce_store_api_cart_errors`)
	 * before this hook, and `validate_callback` skips optional empty fields —
	 * so any missing/blank/invalid amount aborts the request here with a Store
	 * API RouteException (400) instead of relying on a later validation pass.
	 * Valid values are stored, totals are recalculated (so a tampered POST
	 * cannot leave the order priced with a stale amount), and the line meta
	 * later follows the same effective amount.
	 */
	public static function store_api_apply_request( $customer, $request ) {
		if ( ! function_exists( 'WC' ) || ! isset( WC()->cart ) || ! WC()->cart || WC()->cart->is_empty() ) {
			return;
		}
		$cart = WC()->cart;
		if ( ! self::cart_has_custom_amount( $cart ) ) {
			return;
		}
		$raw = self::blocks_field_from_request( $request );

		if ( null !== $raw ) {
			$valid = array();
			foreach ( $cart->get_cart() as $key => $item ) {
				$rules = self::cart_item_rules( $item );
				if ( ! $rules ) {
					continue;
				}
				$check = self::validate_amount( $raw, $rules, self::item_name( $item ) );
				if ( ! $check['ok'] ) {
					self::clear_stored_cart_amounts( $cart );
					self::abort_store_api_checkout( $check['error'] );
				}
				$valid[ $key ] = $check['amount'];
			}
			foreach ( $valid as $key => $amount ) {
				$cart->cart_contents[ $key ][ self::CART_KEY ] = $amount;
			}
			$cart->set_session();
			if ( method_exists( $cart, 'calculate_totals' ) ) {
				$cart->calculate_totals();
			}
			return;
		}

		// Field omitted from the request (optional empty field or a draft flow):
		// every custom-amount line must still have a valid stored amount.
		foreach ( $cart->get_cart() as $key => $item ) {
			$rules = self::cart_item_rules( $item );
			if ( ! $rules ) {
				continue;
			}
			$stored = isset( $cart->cart_contents[ $key ][ self::CART_KEY ] ) ? $cart->cart_contents[ $key ][ self::CART_KEY ] : null;
			$check  = self::validate_amount( $stored, $rules, self::item_name( $item ) );
			if ( ! $check['ok'] ) {
				self::clear_stored_cart_amounts( $cart );
				self::abort_store_api_checkout( $check['error'] );
			}
		}
	}

	/**
	 * Additional-field validation (Blocks CheckoutFields): the submitted
	 * amount must be present and valid for every custom-amount cart line.
	 */
	public static function validate_blocks_field( $errors, $field_key, $field_value ) {
		if ( self::BLOCKS_FIELD !== $field_key ) {
			return;
		}
		if ( ! function_exists( 'WC' ) || ! isset( WC()->cart ) || ! WC()->cart || WC()->cart->is_empty() ) {
			return;
		}
		$raw = is_scalar( $field_value ) ? (string) $field_value : '';
		foreach ( WC()->cart->get_cart() as $item ) {
			$rules = self::cart_item_rules( $item );
			if ( ! $rules ) {
				continue;
			}
			$check = self::validate_amount( $raw, $rules, self::item_name( $item ) );
			if ( ! $check['ok'] ) {
				if ( is_object( $errors ) && method_exists( $errors, 'add' ) ) {
					$errors->add( 'hospo_ops_custom_amount_invalid', $check['error'] );
				}
				return;
			}
		}
	}

	/**
	 * Persist `_hospo_gift_card_amount` on the Blocks order's custom-amount
	 * line items (the line price was set by `apply_cart_prices()` from the
	 * validated cart amount before totals were calculated). When the request
	 * omits the field, fall back to the stored cart amount matched to each
	 * order line by product + variation id (never an arbitrary other line).
	 */
	public static function store_api_save_order_item_meta( $order, $request ) {
		if ( ! is_object( $order ) || ! method_exists( $order, 'get_items' ) ) {
			return;
		}
		$raw = self::blocks_field_from_request( $request );
		$stored_by_line = array();
		$stored_all     = array();
		if ( function_exists( 'WC' ) && isset( WC()->cart ) && WC()->cart ) {
			foreach ( WC()->cart->get_cart() as $key => $cart_item ) {
				$rules = self::cart_item_rules( $cart_item );
				if ( ! $rules ) {
					continue;
				}
				if ( ! isset( WC()->cart->cart_contents[ $key ][ self::CART_KEY ] ) || '' === WC()->cart->cart_contents[ $key ][ self::CART_KEY ] ) {
					continue;
				}
				$check = self::validate_amount( WC()->cart->cart_contents[ $key ][ self::CART_KEY ], $rules, self::item_name( $cart_item ) );
				if ( ! $check['ok'] ) {
					continue;
				}
				$pid = isset( $cart_item['product_id'] ) ? (int) $cart_item['product_id'] : 0;
				$vid = isset( $cart_item['variation_id'] ) ? (int) $cart_item['variation_id'] : 0;
				$line_key = $pid . ':' . $vid;
				if ( ! isset( $stored_by_line[ $line_key ] ) ) {
					$stored_by_line[ $line_key ] = array();
				}
				$stored_by_line[ $line_key ][] = $check['amount'];
				$stored_all[]                  = $check['amount'];
			}
		}
		foreach ( $order->get_items() as $item ) {
			if ( ! method_exists( $item, 'get_product' ) || ! method_exists( $item, 'update_meta_data' ) ) {
				continue;
			}
			$product = $item->get_product();
			$rules   = $product ? self::product_offers_custom_amount( $product ) : null;
			if ( ! $rules ) {
				continue;
			}
			$name   = method_exists( $item, 'get_name' ) ? wp_strip_all_tags( (string) $item->get_name() ) : 'gift card';
			$amount = null;
			if ( null !== $raw ) {
				$check = self::validate_amount( $raw, $rules, $name );
				if ( $check['ok'] ) {
					$amount = $check['amount'];
				}
			}
			if ( null === $amount ) {
				$pid = method_exists( $item, 'get_product_id' ) ? (int) $item->get_product_id() : 0;
				$vid = method_exists( $item, 'get_variation_id' ) ? (int) $item->get_variation_id() : 0;
				$line_key = $pid . ':' . $vid;
				if ( isset( $stored_by_line[ $line_key ] ) ) {
					foreach ( $stored_by_line[ $line_key ] as $candidate ) {
						$check = self::validate_amount( $candidate, $rules, $name );
						if ( $check['ok'] ) {
							$amount = $check['amount'];
							break;
						}
					}
				} elseif ( 1 === count( $stored_all ) ) {
					// One custom-amount cart line and one order line whose ids did not match.
					$check = self::validate_amount( $stored_all[0], $rules, $name );
					if ( $check['ok'] ) {
						$amount = $check['amount'];
					}
				}
			}
			if ( null !== $amount ) {
				$item->update_meta_data( self::ORDER_ITEM_META, self::format_amount( $amount ) );
				if ( method_exists( $item, 'save' ) ) {
					$item->save();
				}
			}
		}
	}
}

Hospo_Ops_Custom_Amount::init();
