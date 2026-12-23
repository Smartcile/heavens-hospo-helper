/* HOSPO OPS — WooCommerce Blocks checkout support.
   The Store API renders our registered fields (service/date/time/party/book)
   as native inputs. This script keeps the options live: service → dates →
   times, fetched from the app. A MutationObserver re-applies the options
   whenever the checkout re-renders, because React rebuilds the selects from
   their registered (static) options. */
(function () {
	'use strict';

	if (!window.wc || !window.wc.blocksCheckout || !window.HospoOps) {
		return;
	}

	var API = {
		ajaxUrl: window.HospoOps.ajaxUrl,
		nonce: window.HospoOps.nonce
	};

	var config = null;
	var state = { serviceId: '', date: '', time: '' };

	var DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
	var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

	function pad(n) { return n < 10 ? '0' + n : '' + n; }

	function dateKey(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }

	function api(action, params) {
		var url = new URL(API.ajaxUrl);
		url.searchParams.set('action', action);
		url.searchParams.set('_wpnonce', API.nonce);
		Object.keys(params).forEach(function (k) { url.searchParams.set(k, params[k]); });
		return fetch(url).then(function (r) {
			return r.json().then(function (data) {
				if (!data.success) {
					throw new Error((data.data && data.data.error) || 'Request failed');
				}
				return data.data;
			});
		});
	}

	function loadConfig() {
		if (config) return Promise.resolve(config);
		return api('hospo_ops_config', {}).then(function (cfg) { config = cfg; return cfg; });
	}

	function availableDatesFor(svc, limit) {
		var out = [];
		var now = new Date();
		for (var i = 1; i <= 30 && out.length < limit; i++) {
			var d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
			var key = dateKey(d);
			var ex = (svc.exceptions || []).filter(function (e) { return e.date === key; })[0];
			if (ex) {
				if (ex.closed) continue;
				if (ex.startTime) { out.push(key); continue; }
				continue;
			}
			if ((svc.slots || []).some(function (s) { return s.dayOfWeek === d.getDay(); })) {
				out.push(key);
			}
		}
		return out;
	}

	function fmtDate(key) {
		var d = new Date(key + 'T00:00:00');
		return DAY_NAMES[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()];
	}

	function fmtTime(hhmm) {
		var parts = hhmm.split(':');
		var h = parseInt(parts[0], 10);
		var m = parts[1] || '00';
		var ampm = h >= 12 ? 'pm' : 'am';
		var hr = h % 12 === 0 ? 12 : h % 12;
		return hr + ':' + m + ' ' + ampm;
	}

	// ── Field lookup (rendered by the Store API) ──

	function findField(name) {
		var escaped = 'hospo-ops/' + name;
		var el = document.querySelector('[name="' + escaped + '"]') ||
			document.querySelector('[id="' + escaped.replace(/\//g, '\\/') + '"]') ||
			document.querySelector('[name$="' + name + '"]');
		return el;
	}

	function setOptions(select, options, placeholder) {
		if (!select) return;
		var current = Array.prototype.map.call(select.options, function (o) { return o.value; }).join(',');
		var wanted = options.map(function (o) { return o.value; }).join(',');
		if (current === wanted) return; // already in the desired state
		var prev = select.value;
		select.innerHTML = '';
		var ph = document.createElement('option');
		ph.value = '';
		ph.textContent = placeholder;
		select.appendChild(ph);
		options.forEach(function (o) {
			var opt = document.createElement('option');
			opt.value = o.value;
			opt.textContent = o.label;
			opt.disabled = !!o.disabled;
			select.appendChild(opt);
		});
		select.value = options.some(function (o) { return o.value === prev; }) ? prev : '';
	}

	// ── Option refresh ──

	function refreshAll() {
		if (!config) return;
		var serviceSel = findField('service');
		var dateSel = findField('date');
		var timeSel = findField('time');
		var partyInput = findField('party');
		var idInput = findField('service_id');
		if (!serviceSel || !dateSel || !timeSel) return;

		// Services.
		setOptions(
			serviceSel,
			config.services.map(function (s) { return { value: s.id, label: s.name }; }),
			'Choose a service…'
		);

		var svc = config.services.filter(function (s) { return s.id === (serviceSel.value || state.serviceId); })[0];
		if (svc) {
			state.serviceId = svc.id;
			var dates = availableDatesFor(svc, 8);
			setOptions(
				dateSel,
				dates.map(function (k) { return { value: k, label: fmtDate(k) }; }),
				'Choose a date…'
			);
			var dateKey_ = dateSel.value || state.date;
			if (dateKey_) {
				state.date = dateKey_;
				loadTimes(dateKey_, state.serviceId).then(function (slots) {
					setOptions(
						timeSel,
						slots.map(function (s) { return { value: s.startTime, label: fmtTime(s.startTime), disabled: !s.available }; }),
						'Choose a time…'
					);
				}).catch(function () {
					setOptions(timeSel, [], 'Choose a time…');
				});
			} else {
				setOptions(timeSel, [], 'Choose a time…');
			}
		} else {
			setOptions(dateSel, [], 'Choose a date…');
			setOptions(timeSel, [], 'Choose a time…');
		}

		if (partyInput && !partyInput.value) partyInput.value = '2';
		if (idInput) idInput.value = state.serviceId;
	}

	function loadTimes(date, serviceId) {
		return api('hospo_ops_availability', { date: date, party: 2 }).then(function (data) {
			var svc = (data.services || []).filter(function (s) { return s.serviceId === serviceId; })[0];
			return svc ? svc.slots : [];
		});
	}

	function bind() {
		var serviceSel = findField('service');
		var dateSel = findField('date');
		var timeSel = findField('time');
		if (!serviceSel || !dateSel || !timeSel) return;

		serviceSel.addEventListener('change', function () {
			state.serviceId = serviceSel.value;
			state.date = '';
			state.time = '';
			refreshAll();
		});
		dateSel.addEventListener('change', function () {
			state.date = dateSel.value;
			state.time = '';
			refreshAll();
		});
		timeSel.addEventListener('change', function () {
			state.time = timeSel.value;
			var idInput = findField('service_id');
			if (idInput) idInput.value = state.serviceId;
		});

		// React rebuilds the selects on re-render — re-apply our options.
		var observer = new MutationObserver(function () {
			refreshAll();
		});
		var root = document.querySelector('.wc-block-checkout');
		if (root) {
			observer.observe(root, { childList: true, subtree: true });
		}
		refreshAll();
	}

	// ── Custom-amount gift cards (#610) ──────────────────────────────────

	var customState = { input: null, timer: null, lastSent: null, pending: null, bypass: false, observer: null };

	function customRules() {
		var c = window.HospoOps && window.HospoOps.customAmount;
		return c && c.enabled ? c : null;
	}

	function findCustomAmountInput() {
		return findField('gift-card-amount') || document.querySelector('[data-hospo-custom-amount]');
	}

	function customValidate(input, rules) {
		var min = parseFloat(rules.min);
		var max = parseFloat(rules.max);
		var step = parseFloat(rules.step);
		var label = rules.label || 'gift card';
		var raw = String(input.value == null ? '' : input.value).trim();
		if (raw === '') return 'Please enter a gift card amount for ' + label + '.';
		if (!/^\d+(\.\d{1,2})?$/.test(raw)) return 'Gift card amount for ' + label + ' must be a dollar amount (e.g. 50 or 50.00).';
		var amount = Math.round(parseFloat(raw) * 100) / 100;
		var money = function (v) { return '$' + Number(v).toFixed(2); };
		if (!(amount >= min) || amount > max) return 'Gift card amount for ' + label + ' must be between ' + money(min) + ' and ' + money(max) + '.';
		if (step > 0) {
			var steps = (amount - min) / step;
			if (Math.abs(steps - Math.round(steps)) > 0.000001) {
				return 'Gift card amount for ' + label + ' must be in steps of ' + money(step) + ' from ' + money(min) + '.';
			}
		}
		return '';
	}

	function showCustomAmountError(input, message) {
		input.setCustomValidity(message || '');
		var err = document.querySelector('[data-hospo-custom-amount-error]');
		if (!err) {
			err = document.createElement('div');
			err.className = 'hospo-ops-block-field-error';
			err.setAttribute('data-hospo-custom-amount-error', '');
			var wrap = input.closest('.wc-block-components-text-input') || input.parentNode;
			if (wrap && wrap.parentNode) wrap.parentNode.insertBefore(err, wrap.nextSibling);
			else if (input.parentNode) input.parentNode.appendChild(err);
		}
		err.textContent = message || '';
		err.hidden = !message;
		if (message) input.setAttribute('aria-invalid', 'true');
		else input.removeAttribute('aria-invalid');
	}

	function hideCustomAmountField(input) {
		var wrap = input.closest('.wc-block-components-text-input') || input.closest('div') || input;
		if (wrap && wrap !== document.body) wrap.style.display = 'none';
	}

	function syncCustomAmount() {
		var rules = customRules();
		var input = customState.input;
		if (!rules || !input) return Promise.resolve(false);
		var msg = customValidate(input, rules);
		if (msg) {
			showCustomAmountError(input, msg);
			return Promise.resolve(false);
		}
		showCustomAmountError(input, '');
		var value = String(input.value == null ? '' : input.value).trim();
		if (value === customState.lastSent) return Promise.resolve(true);
		if (customState.pending) {
			return customState.pending.then(function (ok) {
				if (!ok) return false;
				var latest = customState.input ? String(customState.input.value == null ? '' : customState.input.value).trim() : '';
				if (latest !== customState.lastSent) return syncCustomAmount();
				return true;
			});
		}
		var ec = window.wc && window.wc.blocksCheckout && window.wc.blocksCheckout.extensionCartUpdate;
		if (!ec) {
			customState.lastSent = value;
			return Promise.resolve(true);
		}
		customState.pending = ec({ namespace: 'hospo-ops-custom-amount', data: { amount: value } })
			.then(function () {
				customState.lastSent = value;
				customState.pending = null;
				var latest = customState.input ? String(customState.input.value == null ? '' : customState.input.value).trim() : '';
				if (latest !== value) {
					clearTimeout(customState.timer);
					customState.timer = setTimeout(syncCustomAmount, 200);
				}
				return true;
			})
			.catch(function (err) {
				customState.pending = null;
				var m = (err && (err.message || (err.data && err.data.message))) || 'Could not apply the gift card amount — try again.';
				showCustomAmountError(input, m);
				var processError = window.wc && window.wc.wcBlocksData && window.wc.wcBlocksData.processErrorResponse;
				if (processError) {
					try { processError(err); } catch (e) { /* ignore */ }
				}
				return false;
			});
		return customState.pending;
	}

	function bindCustomAmount() {
		var rules = customRules();
		var input = findCustomAmountInput();
		if (!input) return;
		if (!rules) {
			hideCustomAmountField(input);
			return;
		}
		if (customState.input === input) return;
		customState.input = input;
		customState.lastSent = null;
		input.addEventListener('input', function () {
			clearTimeout(customState.timer);
			customState.timer = setTimeout(syncCustomAmount, 400);
		});
		input.addEventListener('change', function () {
			clearTimeout(customState.timer);
			syncCustomAmount();
		});
		input.addEventListener('blur', function () {
			clearTimeout(customState.timer);
			syncCustomAmount();
		});
		if (String(input.value == null ? '' : input.value).trim() !== '') syncCustomAmount();
	}

	function watchCustomAmount() {
		bindCustomAmount();
		if (customState.observer) return;
		var root = document.querySelector('.wc-block-checkout') || document.body;
		if (!root) return;
		var scheduled = false;
		customState.observer = new MutationObserver(function () {
			if (scheduled) return;
			scheduled = true;
			setTimeout(function () {
				scheduled = false;
				var current = findCustomAmountInput();
				if (!current) return;
				if (!customRules()) {
					hideCustomAmountField(current);
					return;
				}
				if (current !== customState.input) {
					customState.input = null;
					bindCustomAmount();
				}
			}, 80);
		});
		customState.observer.observe(root, { childList: true, subtree: true });
	}

	function initCustomAmount() {
		if (!customRules()) {
			var field = findCustomAmountInput();
			if (field) hideCustomAmountField(field);
		}
		watchCustomAmount();
	}

	// Do not let the Checkout block submit before a valid entered amount has
	// been applied to the cart through the Store API extension callback.
	document.addEventListener('click', function (event) {
		var rules = customRules();
		if (!rules) return;
		var target = event.target;
		var btn = target && target.closest ? target.closest('.wc-block-components-checkout-place-order-button') : null;
		if (!btn) return;
		if (customState.bypass) {
			customState.bypass = false;
			return;
		}
		var input = customState.input || findCustomAmountInput();
		if (!input) return;
		var msg = customValidate(input, rules);
		if (msg) {
			showCustomAmountError(input, msg);
			event.preventDefault();
			event.stopPropagation();
			event.stopImmediatePropagation();
			return;
		}
		var value = String(input.value == null ? '' : input.value).trim();
		if (value !== customState.lastSent || customState.pending) {
			event.preventDefault();
			event.stopPropagation();
			event.stopImmediatePropagation();
			syncCustomAmount().then(function (ok) {
				if (!ok) return;
				var latest = String(input.value == null ? '' : input.value).trim();
				if (latest !== customState.lastSent) return;
				customState.bypass = true;
				btn.click();
			});
		}
	}, true);

	loadConfig().then(function () {
		bind();
	}).catch(function () { /* not configured — fields stay empty */ });

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', initCustomAmount);
	} else {
		initCustomAmount();
	}
})();
