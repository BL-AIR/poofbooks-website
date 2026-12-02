/* Poof Loot: the gift card page, /poof-loot/ (28 Nov 2026; posted cards added 2 Dec 2026).
   Backend: poofbooks-pay (Claude Code), README "Poof Loot gift cards". Decisions: PROJECT-LOG.md → Decisions → Gift cards.
   - Open to everyone since 30 Nov 2026 (Blair: gift cards on sale before books; no longer waits for html.till-open),
     when GET /v1/giftcard/config says on and available (Australian visitors; courtesy only: the Worker's card-country check is the real lock).
   - Email it (as before): recipient name and email and a send date are required before payment (Blair, 28 Nov 2026).
     "Send it to me" uses the buyer's own name and email as the recipient; the send date is still required.
   - Post it (plan: Gift Cards/prompts/posted-poof-loot-plan.md, agreed 2 Dec 2026; brief: cowork-posted-poof-loot.md):
     * In a greeting card: designs come from config.post.greetingCards (only those with stock in Zoho Inventory, copied
       about hourly by the Worker). Pictures are the website's own, matched by SKU: /assets/giftcard/greeting/<SKU>.webp.
       Message up to post.messageMax (300) and a From line up to post.fromMax (40), printed inside under "Dear {name},".
       Goes to anyone at an Australian address.
     * Card only: free postage by regular letter, no tracking (Blair, 2 Dec 21:39), only ever to the buyer (Blair: no plastic card on its own to someone else).
     * No send date for posted cards: config.post.promise is shown instead. SOLD_OUT (409) reloads the designs.
   - Privacy: nothing about the buyer, recipient, address, amount or message goes to analytics or the dataLayer. Nothing is
     stored on the device except the sale source (poof-src, same as the book checkout).
   - Turnstile tokens are single-use: the widget is reset after every use. */
(function () {
  'use strict';
  var STRIPE_PK = 'pk_test_51UIp5DRarfJlhaAL3wOkVFjL3Cd2lmOoTr8H1gYJaATLA7Tygil51E0kYsiKVPCP0aFh2MKnGhzCEae42VOsjN7z003UUDAMY2';
  var TURNSTILE_SITEKEY = '0x4AAAAAAGT_ZwXdP5gYx3AD';
  var STATES = ['ACT', 'NSW', 'NT', 'QLD', 'SA', 'TAS', 'VIC', 'WA'];
  // Address lookup for posted cards (2 Dec 2026): Google Places (New), the same browser key and method as the book checkout
  // (assets/js/checkout.js). Public by design: Google only accepts it from poofbooks.com, for Maps JavaScript + Places (New),
  // with daily caps and a budget alert. Loaded only when someone starts typing a street address; Australia only.
  var PLACES_KEY = 'AIzaSyC9ze8f8niiOvE_0XzcYp-MQPFEPgURlFs';
  var html = document.documentElement;
  function $(s, r) { return (r || document).querySelector(s); }
  function $all(s, r) { return [].slice.call((r || document).querySelectorAll(s)); }

  /* ---------- dates in Melbourne ---------- */
  function melbToday() {
    try { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
    catch (e) { return new Date().toISOString().slice(0, 10); }
  }
  function plusYear(d) { return (Number(d.slice(0, 4)) + 1) + d.slice(4); }
  function niceDate(d) {
    try { return new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(d + 'T00:00:00Z')); }
    catch (e) { return d; }
  }
  // $50, or $12.50 when there are cents (a greeting card's price comes from Inventory and could have cents)
  function dollars(cents) { cents = Math.round(Number(cents) || 0); return '$' + (cents % 100 ? (cents / 100).toFixed(2) : String(cents / 100)); }

  /* ---------- sale source (same rule as the book checkout) ---------- */
  function noteSource() {
    try {
      var q = new URLSearchParams(location.search);
      var src = (q.get('utm_source') || '').toLowerCase(), med = (q.get('utm_medium') || '').toLowerCase(), term = (q.get('utm_term') || '').toLowerCase();
      var plat = '';
      if (src === 'app' && (med === 'ios' || med === 'android')) plat = med;
      else if (src === 'poofbooks_app') plat = term === 'android' ? 'android' : 'ios';
      if (plat) localStorage.setItem('poof-src', JSON.stringify({ s: plat, t: Date.now() }));
    } catch (e) {}
  }
  function saleSource() {
    try {
      var c = JSON.parse(localStorage.getItem('poof-src') || 'null');
      if (c && (c.s === 'ios' || c.s === 'android') && Date.now() - c.t < 7 * 864e5) return c.s;
    } catch (e) {}
    return 'website';
  }

  /* ---------- Turnstile ---------- */
  var ts = { id: null, token: '', waiters: [] };
  function tsRender() {
    if (ts.id !== null || !window.turnstile || !document.getElementById('loot-ts')) return;
    ts.id = window.turnstile.render('#loot-ts', {
      sitekey: TURNSTILE_SITEKEY, action: 'giftcard', appearance: 'interaction-only',
      theme: html.classList.contains('lm') ? 'light' : 'dark',
      callback: function (t) { ts.token = t; ts.waiters.splice(0).forEach(function (f) { f(t); }); },
      'expired-callback': function () { ts.token = ''; },
      'error-callback': function () { ts.token = ''; }
    });
  }
  window.poofTurnstileReady = tsRender;
  function tsToken() {
    tsRender();
    if (ts.token) return Promise.resolve(ts.token);
    return new Promise(function (res) {
      ts.waiters.push(res);
      setTimeout(function () { var k = ts.waiters.indexOf(res); if (k >= 0) { ts.waiters.splice(k, 1); res(''); } }, 15000);
    });
  }
  function tsUsed() { ts.token = ''; try { if (ts.id !== null) window.turnstile.reset(ts.id); } catch (e) {} }

  /* ---------- page state ---------- */
  var form, statusEl, payBtn;
  var pay = { stripe: null, stripeKey: '', checkout: null, actions: null, key: '', els: [] };
  // Poof Loot can run on its own Stripe keys (live before the book checkout): the Worker's config or session reply says which
  // publishable key to use; the built-in test key is only the fallback (29 Nov 2026).
  var cfgPk = '';
  // Posted cards (config.post). null = the Worker doesn't offer posting, so Post it stays hidden.
  var post = null, greetings = [];
  function say(msg, kind) { statusEl.textContent = msg || ''; statusEl.className = 'loot-status' + (kind ? ' ' + kind : ''); }

  function amountCents() {
    var r = $('input[name="amount"]:checked', form);
    if (!r) return 0;
    if (r.value !== 'custom') return Number(r.value);
    var d = Number(String($('#loot-custom').value).trim());
    return Number.isInteger(d) && d >= 20 && d <= 300 ? d * 100 : 0;
  }
  var LETTER = 'Posted within 2 business days by regular letter (no tracking). Allow up to a week to arrive.';
  function way() { var r = $('input[name="way"]:checked', form); return post && r && r.value === 'post' ? 'post' : 'email'; }
  function postKind() { if (way() !== 'post') return ''; var r = $('input[name="postkind"]:checked', form); return r ? r.value : ''; }
  function greeting() {
    if (postKind() !== 'greeting') return null;
    var r = $('input[name="greet"]:checked', form);
    return r ? greetings.filter(function (g) { return g.sku === r.value; })[0] || null : null;
  }
  function greetCents() { var g = greeting(); return g ? Number(g.priceCents) || 0 : 0; }
  function totalCents() { var c = amountCents(); return c ? c + greetCents() : 0; }
  function sendToMe() { return $('#loot-me').checked; }
  function refreshCustomCard() {
    var d = Number(String($('#loot-custom').value).trim());
    $('[data-custom-value]').textContent = (Number.isInteger(d) && d >= 20 && d <= 300) ? '$' + d + ' Book Bucks' : 'Your choice';
  }

  /* ---------- Email it / Post it: which parts of the form show ---------- */
  function shown(el) { return !el.closest('[hidden]'); }
  function applyMode() {
    var w = way(), k = postKind();
    $('[data-email]').hidden = w !== 'email';
    $('[data-post]').hidden = w !== 'post';
    $('[data-greeting]').hidden = k !== 'greeting';
    $('[data-address]').hidden = !k;
    $('[data-aname]').hidden = k !== 'greeting';   // card only: the envelope uses the buyer's own name
    if (k === 'card_only') {
      $('[data-addr-h]').textContent = 'Where we post it to you';
      $('[data-addr-hint]').textContent = 'Your Australian address. We post the card to you, addressed to your name above, so you can give it yourself.';
    } else {
      $('[data-addr-h]').textContent = 'Where we post it';
      $('[data-addr-hint]').textContent = 'An Australian address. Theirs, or yours if you’d rather hand it over.';
    }
    $('[data-buyer-hint]').textContent = k === 'greeting' ? 'For your receipt and the tracking number.' : 'For your receipt.';
    // Card only goes by regular letter (no tracking); the greeting card goes tracked (the Worker's promise).
    var pr = $('[data-promise]'); if (pr && w === 'post') pr.textContent = k === 'card_only' ? LETTER : ((post && post.promise) || 'Posted tracked within 2 business days.');
    // Posted (Blair, 2 Dec 2026): no "From you" (it reads as if you're sending it); a plain "Your details" step just before
    // the address. Emailed cards keep "From you" in its old place. Moved only when it's in the wrong place, so typing keeps focus.
    var buyer = $('[data-buyer]'), spot = w === 'post' ? $('[data-address]') : $('[data-buyer-home]');
    if (w === 'post' ? buyer.nextElementSibling !== spot : buyer.previousElementSibling !== spot) spot.parentNode.insertBefore(buyer, w === 'post' ? spot : spot.nextSibling);
    $('[data-buyer-h]').textContent = w === 'post' ? 'Your details' : 'From you';
    // Number the steps that are showing: 1. Choose a card, 2. How should it arrive? …
    var n = 0;
    $all('.loot-step [data-n]', form).forEach(function (s) { if (shown(s)) s.textContent = (++n) + '. '; });
  }

  /* ---------- greeting card designs (config.post.greetingCards: only designs with stock) ---------- */
  function safeSku(s) { return String(s || '').replace(/[^A-Z0-9-]/gi, ''); }
  function renderGreetings() {
    var box = $('[data-greets]'), keep = (function () { var r = $('input[name="greet"]:checked', form); return r ? r.value : ''; })();
    $all('.loot-greet', box).forEach(function (l) { l.remove(); });
    var prices = greetings.map(function (g) { return Number(g.priceCents) || 0; });
    var same = prices.every(function (p) { return p === prices[0]; });
    greetings.forEach(function (g) {
      var sku = safeSku(g.sku);
      var lab = document.createElement('label'); lab.className = 'loot-greet';
      var inp = document.createElement('input'); inp.type = 'radio'; inp.name = 'greet'; inp.value = g.sku; if (g.sku === keep) inp.checked = true;
      var fig = document.createElement('span'); fig.className = 'lg-img';
      var img = document.createElement('img'); img.src = '/assets/giftcard/greeting/' + sku + '.webp'; img.width = 480; img.height = 677; img.loading = 'lazy';
      img.alt = 'The ' + g.occasion + ' greeting card';
      img.addEventListener('error', function () { img.remove(); fig.classList.add('lg-noimg'); fig.textContent = g.occasion; });
      fig.appendChild(img);
      var name = document.createElement('span'); name.className = 'lg-name'; name.textContent = g.occasion + (same ? '' : ' · ' + dollars(g.priceCents));
      lab.appendChild(inp); lab.appendChild(fig); lab.appendChild(name);
      if (g.caption) { var cap = document.createElement('span'); cap.className = 'lg-cap'; cap.textContent = g.caption; lab.appendChild(cap); }
      box.appendChild(lab);
    });
    box.style.setProperty('--gcols', String(greetings.length <= 4 ? Math.max(1, greetings.length) : Math.ceil(greetings.length / 2)));
    var any = greetings.length > 0;
    $('[data-kind-greeting]').hidden = !any;
    $('[data-no-greetings]').hidden = any;
    if (any) {
      var gp = (same ? '' : 'From ') + dollars(same ? prices[0] : Math.min.apply(null, prices));
      $('[data-greet-price]').textContent = gp + ' all up: the card, your printed message and tracked postage.';
      var gs = $('[data-greet-sub]'); if (gs) gs.textContent = gp + ' covers the greeting card, your message printed inside and tracked postage. The plastic card sits inside.';
    }
    var gk = $('input[name="postkind"][value="greeting"]');
    if (!any && gk.checked) { gk.checked = false; $('input[name="postkind"][value="card_only"]').checked = true; }
    if (any && greetings.length === 1 && !$('input[name="greet"]:checked', form)) $('input[name="greet"]', box).checked = true;
  }
  function loadPost(cfgPost) {
    post = cfgPost && typeof cfgPost === 'object' ? cfgPost : null;
    greetings = post && Array.isArray(post.greetingCards) ? post.greetingCards.filter(function (g) { return g && g.sku && g.occasion; }) : [];
    $('[data-way-post]').hidden = !post;
    if (!post) { $('input[name="way"][value="email"]').checked = true; return; }
    if (post.promise) $('[data-promise]').textContent = post.promise;
    var mm = Number(post.messageMax) || 300, fm = Number(post.fromMax) || 40;
    $('#loot-gmsg').maxLength = mm; $('#loot-gfrom').maxLength = fm;
    var sel = $('#loot-state'), keep = sel.value;
    var states = Array.isArray(post.states) && post.states.length ? post.states : STATES;
    sel.replaceChildren.apply(sel, [new Option('Choose', '')].concat(states.map(function (s) { return new Option(s, s); })));
    if (keep) sel.value = keep;
    renderGreetings();
  }
  function reloadConfig() {
    return fetch('/v1/giftcard/config').then(function (r) { return r.json(); })
      .then(function (c) { if (c && c.post) { loadPost(c.post); applyMode(); preview(); refreshSummary(); } }).catch(function () {});
  }

  /* ---------- Address lookup (Google Places), as on the book checkout ----------
     Type in Street address → pick a suggestion → street, suburb, state and postcode fill in.
     Typing by hand always still works; nothing goes to Google until three characters are typed. */
  var places = null, placesLoading = null;
  function loadPlaces() {
    if (places) return Promise.resolve(places);
    if (placesLoading) return placesLoading;
    placesLoading = new Promise(function (resolve, reject) {
      window.__poofLootPlacesReady = function () {
        google.maps.importLibrary('places').then(function (lib) { places = lib; resolve(lib); }, reject);
      };
      var sc = document.createElement('script');
      sc.src = 'https://maps.googleapis.com/maps/api/js?key=' + PLACES_KEY + '&v=weekly&loading=async&callback=__poofLootPlacesReady';
      sc.async = true; sc.onerror = reject;
      document.head.appendChild(sc);
    }).catch(function (e) { console.warn('[Poof Loot] address lookup unavailable', e); placesLoading = null; throw e; });
    return placesLoading;
  }
  function bindAddressLookup() {
    var input = $('#loot-a1'), token = null, timer = null, seq = 0, active = -1, items = [];
    var list = document.createElement('ul'); list.className = 'addr-suggest'; list.hidden = true;
    list.id = 'loot-addr-suggest'; list.setAttribute('role', 'listbox');
    input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-controls', 'loot-addr-suggest');
    input.setAttribute('autocomplete', 'off');   // our suggestions, not the browser's, on this one box
    input.parentNode.appendChild(list);
    function close() { list.hidden = true; list.innerHTML = ''; items = []; active = -1; }
    function highlight(i) { active = i; [].forEach.call(list.children, function (li, j) { li.setAttribute('aria-selected', j === i ? 'true' : 'false'); }); }
    input.addEventListener('input', function () {
      clearTimeout(timer);
      var q = input.value.trim();
      if (q.length < 3) { close(); return; }
      timer = setTimeout(function () {
        var mine = ++seq;
        loadPlaces().then(function (lib) {
          if (!token) token = new lib.AutocompleteSessionToken();
          return lib.AutocompleteSuggestion.fetchAutocompleteSuggestions({
            input: q, sessionToken: token, includedRegionCodes: ['au'],
            includedPrimaryTypes: ['street_address', 'premise', 'subpremise', 'route']
          });
        }).then(function (r) {
          if (mine !== seq) return;
          items = (r.suggestions || []).map(function (x) { return x.placePrediction; }).filter(Boolean).slice(0, 5);
          list.innerHTML = '';
          if (!items.length) { close(); return; }
          items.forEach(function (p, i) {
            var li = document.createElement('li'); li.setAttribute('role', 'option'); li.textContent = p.text.text;
            li.addEventListener('mousedown', function (ev) { ev.preventDefault(); pick(i); });
            list.appendChild(li);
          });
          list.hidden = false; highlight(-1);
        }).catch(function () { close(); });
      }, 250);
    });
    input.addEventListener('keydown', function (ev) {
      if (list.hidden) return;
      if (ev.key === 'ArrowDown') { ev.preventDefault(); highlight(Math.min(active + 1, items.length - 1)); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); highlight(Math.max(active - 1, 0)); }
      else if (ev.key === 'Enter' && active >= 0) { ev.preventDefault(); pick(active); }
      else if (ev.key === 'Escape') close();
    });
    input.addEventListener('blur', function () { setTimeout(close, 150); });
    function pick(i) {
      var p = items[i]; if (!p) return;
      close();
      var place = p.toPlace();
      place.fetchFields({ fields: ['addressComponents'] }).then(function () {
        token = null;                                        // the session ends with this details call
        var c = {};
        (place.addressComponents || []).forEach(function (a) { a.types.forEach(function (t) { c[t] = a; }); });
        var long = function (t) { return c[t] ? c[t].longText : ''; }, short = function (t) { return c[t] ? c[t].shortText : ''; };
        var street = [long('street_number'), long('route')].filter(Boolean).join(' ');
        if (street) input.value = (long('subpremise') ? long('subpremise') + '/' : '') + street;
        var city = long('locality') || long('sublocality') || long('postal_town') || long('administrative_area_level_2');
        if (city) $('#loot-city').value = city;
        var st = short('administrative_area_level_1'), sel = $('#loot-state');
        if (st && sel.querySelector('option[value="' + st + '"]')) sel.value = st;
        var pc = long('postal_code'); if (pc) $('#loot-pc').value = pc;
        ['#loot-a1', '#loot-city', '#loot-state', '#loot-pc'].forEach(function (id) { $(id).classList.remove('is-error'); });
        form.dispatchEvent(new Event('change'));           // summary, and a fresh payment box if one was open
        ($('#loot-a2').value ? $('#loot-pc') : $('#loot-a2')).focus();
      }).catch(function (e) { console.warn('[Poof Loot] address details failed', e); });
    }
  }

  /* ---------- the inside of the greeting card, as it will be printed ---------- */
  function preview() {
    var mm = $('#loot-gmsg').maxLength > 0 ? $('#loot-gmsg').maxLength : 300, fm = $('#loot-gfrom').maxLength > 0 ? $('#loot-gfrom').maxLength : 40;
    var name = $('#loot-gname').value.trim(), msg = $('#loot-gmsg').value, from = $('#loot-gfrom').value.trim();
    $('[data-li-dear]').textContent = 'Dear ' + (name || '…') + ',';
    $('[data-li-msg]').textContent = msg.trim() ? msg.replace(/\s+$/, '') : 'Your message goes here.';
    $('[data-li-msg]').classList.toggle('li-ghost', !msg.trim());
    $('[data-li-from]').textContent = from;
    $('[data-gcount]').textContent = msg.length + ' / ' + mm;
    $('[data-fcount]').textContent = from.length + ' / ' + fm;
    var t = $('[data-li-text]');
    $('[data-li-warn]').hidden = !(shown(t) && t.scrollHeight > t.clientHeight + 1);
  }

  function refreshSummary() {
    var c = amountCents(), t = $('[data-summary]'), w = way(), k = postKind(), g = greeting();
    if (!c) { t.hidden = true; return; }
    t.hidden = false;
    var lines = $('[data-sum-lines]');
    lines.replaceChildren();
    function b(text) { var e = document.createElement('b'); e.textContent = text; return e; }
    lines.appendChild(b(dollars(c) + ' Book Bucks'));
    if (g) {
      lines.appendChild(document.createTextNode(' + ' + dollars(g.priceCents) + ' ' + g.occasion + ' greeting card, printed and posted tracked = '));
      lines.appendChild(b(dollars(totalCents()) + ' total'));
    } else if (k === 'card_only') lines.appendChild(document.createTextNode(' · free postage by regular letter'));
    var city = $('#loot-city').value.trim(), st = $('#loot-state').value, where = city ? ', ' + city + (st ? ' ' + st : '') : '';
    var who, when;
    if (w === 'post') {
      who = k === 'card_only' ? 'you' + where : k === 'greeting' ? ($('#loot-aname').value.trim() || $('#loot-gname').value.trim() || 'them') + where : 'them';
      $('[data-sum-verb]').textContent = '';
      when = (k === 'card_only' ? 'Posted within 2 business days by regular letter' : (post && post.promise ? post.promise : 'Posted tracked within 2 business days.')).replace(/\.$/, '');
    } else {
      var d = $('#loot-date').value;
      who = sendToMe() ? 'you' : ($('#loot-rname').value.trim() || 'them');
      $('[data-sum-verb]').textContent = 'sent';
      when = d ? (d === melbToday() ? 'today, as soon as it\'s paid' : niceDate(d) + ', 8 am Melbourne time') : 'choose a date';
    }
    $('[data-sum-who]').textContent = who;
    $('[data-sum-when]').textContent = when;
  }

  function fields() {
    return {
      buyerName: $('#loot-bname').value.trim(), buyerEmail: $('#loot-bemail').value.trim(),
      recipientName: $('#loot-rname').value.trim(), recipientEmail: $('#loot-remail').value.trim(),
      message: $('#loot-msg').value.trim(), deliverOn: $('#loot-date').value,
      gName: $('#loot-gname').value.trim(), gMsg: $('#loot-gmsg').value.replace(/\s+$/, '').replace(/^\s*\n/, ''), gFrom: $('#loot-gfrom').value.trim(),
      address: { name: $('#loot-aname').value.trim(), line1: $('#loot-a1').value.trim(), line2: $('#loot-a2').value.trim(), city: $('#loot-city').value.trim(),
                 state: $('#loot-state').value, postcode: $('#loot-pc').value.trim() }
    };
  }
  function okEmail(e) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e); }
  function check() {
    var f = fields(), bad = [], today = melbToday(), w = way(), k = postKind();
    $all('.is-error', form).forEach(function (el) { el.classList.remove('is-error'); });
    function mark(id, label) { $(id).classList.add('is-error'); bad.push(label); }
    if (!amountCents()) { bad.push('an amount ($20 to $300, whole dollars)'); if ($('#a-custom').checked) $('#loot-custom').classList.add('is-error'); }
    if (w === 'email') {
      if (!sendToMe()) {
        if (!f.recipientName) mark('#loot-rname', 'their name');
        if (!okEmail(f.recipientEmail)) mark('#loot-remail', 'their email address');
      }
      if (!f.deliverOn || f.deliverOn < today || f.deliverOn > plusYear(today)) mark('#loot-date', 'a send date from today to a year from now');
    } else {
      if (!k) bad.push('how we post it (in a greeting card, or the card only)');
      if (k === 'greeting') {
        if (!greeting()) { bad.push('a greeting card'); $('[data-greets]').classList.add('is-error'); }
        if (!f.gName) mark('#loot-gname', 'what the card calls them');
        if (!f.address.name) mark('#loot-aname', 'their full name for the envelope');
      }
      if (k) {
        var a = f.address;
        if (!a.line1) mark('#loot-a1', 'the street address');
        if (!a.city) mark('#loot-city', 'the suburb or town');
        if (STATES.indexOf(a.state) < 0 && !(post && post.states && post.states.indexOf(a.state) >= 0)) mark('#loot-state', 'the state');
        if (!/^\d{4}$/.test(a.postcode)) mark('#loot-pc', 'a 4-digit postcode');
      }
    }
    if (!f.buyerName) mark('#loot-bname', 'your name');
    if (!okEmail(f.buyerEmail)) mark('#loot-bemail', 'your email address');
    if (bad.length) { say('Nearly there: please add ' + bad.join(', ') + '.', 'err'); return false; }
    return true;
  }
  function payKey() {
    var f = fields(), w = way(), g = greeting();
    return JSON.stringify(w === 'email'
      ? [w, amountCents(), sendToMe(), f.buyerName, f.buyerEmail, f.recipientName, f.recipientEmail, f.message, f.deliverOn]
      : [w, amountCents(), postKind(), g && g.sku, g && g.priceCents, f.buyerName, f.buyerEmail, f.gName, f.gMsg, f.gFrom, f.address]);
  }
  function sessionBody(human) {
    var f = fields(), base = { amountCents: amountCents(), buyerName: f.buyerName, buyerEmail: f.buyerEmail, turnstile: human || undefined, source: saleSource() };
    if (way() === 'email') {
      var me = sendToMe();
      return Object.assign(base, { recipientName: me ? f.buyerName : f.recipientName, recipientEmail: me ? f.buyerEmail : f.recipientEmail,
        sendToMe: me, message: f.message || undefined, deliverOn: f.deliverOn });
    }
    var k = postKind(), g = greeting();
    // Posted: no recipientEmail or deliverOn (the Worker ignores them). Card only always goes to the buyer.
    return Object.assign(base, { delivery: 'post', postKind: k, sendToMe: k === 'card_only',
      recipientName: k === 'card_only' ? f.buyerName : f.gName,
      greetingSku: g ? g.sku : undefined, message: k === 'greeting' && f.gMsg ? f.gMsg : undefined,
      signOff: k === 'greeting' && f.gFrom ? f.gFrom : undefined,
      // address.name: the proper name for the envelope (greeting card); card only goes to the buyer by name
      address: Object.assign({}, f.address, { name: k === 'greeting' ? f.address.name : f.buyerName }) });
  }

  function resetPayment(why) {
    if (!pay.checkout) return;
    pay.els.forEach(function (e) { try { e.destroy(); } catch (x) {} });
    pay.els = []; pay.checkout = null; pay.actions = null; pay.key = '';
    $('[data-paybox]').hidden = true;
    payBtn.disabled = false; payBtn.textContent = 'Continue to payment';
    if (why) say(why, 'ok');
  }

  var APPEAR_DARK = { theme: 'night', variables: { colorPrimary: '#FF5FA2', colorBackground: '#18122B', colorText: '#F4EFE6',
    colorTextSecondary: '#CFC6E8', colorDanger: '#FF6B6B', borderRadius: '12px', fontFamily: 'DM Sans, system-ui, sans-serif' },
    rules: { '.Input': { border: '1.5px solid #4A3D6E' }, '.Input:focus': { borderColor: '#FF5FA2' } } };
  var APPEAR_LIGHT = { theme: 'stripe', variables: { colorPrimary: '#C2185B', colorBackground: '#FFFFFF', colorText: '#18122B',
    colorDanger: '#C62828', borderRadius: '12px', fontFamily: 'DM Sans, system-ui, sans-serif' } };

  async function openPayment() {
    if (!window.Stripe) { say('Payments aren\'t available just now. You have not been charged.', 'err'); return; }
    payBtn.disabled = true;
    say('Opening the payment box…', 'ok');
    var res, data, w = way();
    var human = await tsToken();
    try {
      res = await fetch('/v1/giftcard/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sessionBody(human)) });
      data = await res.json();
    } catch (e) { tsUsed(); payBtn.disabled = false; say('We couldn\'t reach our payment service just now. You have not been charged.', 'err'); return; }
    tsUsed();
    if (!res.ok || !data || !data.ok) {
      payBtn.disabled = false;
      var code = data && data.code;
      if (code) {
        var map = { AMOUNT: '#loot-custom', BUYER: '#loot-bemail', RECIPIENT: w === 'post' ? '#loot-gname' : '#loot-remail', DATE: '#loot-date' };
        if (map[code]) $(map[code]).classList.add('is-error');
        if (code === 'ADDRESS') ['#loot-a1', '#loot-city', '#loot-state', '#loot-pc'].forEach(function (id) { $(id).classList.add('is-error'); });
        if (code === 'GREETING' || code === 'SOLD_OUT') $('[data-greets]').classList.add('is-error');
        if (code === 'SOLD_OUT') {   // that design has just run out: reload the designs, so it disappears from the page
          var r = $('input[name="greet"]:checked', form); if (r) r.checked = false;
          reloadConfig();
        }
      }
      say((data && data.error) || 'The payment box couldn\'t open. You have not been charged.', 'err');
      return;
    }
    try {
      var pk = (data && data.publishableKey) || cfgPk || STRIPE_PK;
      if (!pay.stripe || pay.stripeKey !== pk) { pay.stripe = window.Stripe(pk); pay.stripeKey = pk; }
      pay.checkout = pay.stripe.initCheckoutElementsSdk({
        clientSecret: data.clientSecret,
        elementsOptions: { appearance: html.classList.contains('lm') ? APPEAR_LIGHT : APPEAR_DARK }
      });
      var pe = pay.checkout.createPaymentElement(); pe.mount('#loot-payment');
      pay.els = [pe];
      var loaded = await pay.checkout.loadActions();
      if (loaded.type !== 'success') throw new Error('loadActions ' + loaded.type);
      pay.actions = loaded.actions;
      pay.key = payKey();
      $('[data-paybox]').hidden = false;
      payBtn.disabled = false; payBtn.textContent = 'Pay ' + dollars(totalCents());
      say(data.test ? 'Test mode: use the Australian test card 4000 0003 6000 0006, any future expiry, any CVC. Nothing is charged.' : '', 'ok');
      $('[data-paybox]').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) {
      console.error('[Poof Loot]', e);
      resetPayment();
      say('The payment box couldn\'t open. Please refresh the page. You have not been charged.', 'err');
    }
  }
  async function confirmPayment() {
    payBtn.disabled = true;
    say('Taking payment…', 'ok');
    try {
      var r = await pay.actions.confirm();          // on success Stripe goes to /poof-loot/thanks/?session_id=...
      if (r && r.type === 'error') {
        say((r.error && r.error.message ? r.error.message + ' ' : 'The payment didn\'t go through. ') + 'You have not been charged.', 'err');
        payBtn.disabled = false;
      }
    } catch (e) {
      console.error('[Poof Loot]', e);
      say('The payment didn\'t go through. You have not been charged.', 'err');
      payBtn.disabled = false;
    }
  }

  function setup(cfg) {
    form = $('#loot-form'); statusEl = $('[data-status]'); payBtn = $('[data-pay]');
    var today = melbToday(), date = $('#loot-date');
    date.min = today; date.max = plusYear(today); if (!date.value) date.value = today;
    var msg = $('#loot-msg'), count = $('[data-count]');
    function counted() { count.textContent = msg.value.length + ' / 200'; }
    msg.addEventListener('input', counted); counted();
    loadPost(cfg && cfg.post);
    // Default (Blair, 2 Dec): Post it, inside a greeting card when one is in stock (else the card on its own). Email stays the fallback when posting is off.
    if (post) {
      $('input[name="way"][value="post"]').checked = true;
      $('input[name="postkind"][value="' + (greetings.length ? 'greeting' : 'card_only') + '"]').checked = true;
    }
    bindAddressLookup();
    $('#loot-me').addEventListener('change', function () { $('[data-to]').hidden = sendToMe(); refreshSummary(); });
    $('#loot-custom').addEventListener('focus', function () { $('#a-custom').checked = true; refreshSummary(); });
    $('#loot-custom').addEventListener('input', function () { $('#a-custom').checked = true; refreshCustomCard(); });
    $('#loot-pc').addEventListener('input', function () { var v = this.value.replace(/\D/g, '').slice(0, 4); if (v !== this.value) this.value = v; });
    // Choosing Post it picks the greeting card when one is in stock, else the card only.
    $all('input[name="way"]', form).forEach(function (r) {
      r.addEventListener('change', function () {
        if (way() === 'post' && !postKind()) $('input[name="postkind"][value="' + (greetings.length ? 'greeting' : 'card_only') + '"]').checked = true;
      });
    });
    function changed(ev) {
      if (ev && ev.target && ev.target.name === 'greet') $('[data-greets]').classList.remove('is-error');
      applyMode(); preview(); refreshSummary();
    }
    form.addEventListener('input', function (ev) {
      changed(ev);
      if (ev.target.classList) ev.target.classList.remove('is-error');
      if (pay.checkout && !ev.target.closest('[data-paybox]') && payKey() !== pay.key) resetPayment('You changed something, so press Continue to payment again.');
    });
    form.addEventListener('change', function (ev) { changed(ev); if (pay.checkout && payKey() !== pay.key) resetPayment('You changed something, so press Continue to payment again.'); });
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (pay.checkout && pay.actions && pay.key === payKey()) { confirmPayment(); return; }
      if (!check()) return;
      openPayment();
    });
    refreshCustomCard(); applyMode(); preview(); refreshSummary();
    tsRender();
    // Before the shelves open, say when Book Bucks can be spent (hides itself from 4 January 2027).
    var sf = $('[data-spend-from]'); if (sf) sf.hidden = melbToday() >= '2027-01-04';
  }

  function show(which, note, cfg) {
    $('[data-loot-loading]').hidden = true;
    $all('[data-loot-open]').forEach(function (el) { el.hidden = which !== 'open'; });
    $('[data-loot-closed]').hidden = which === 'open';
    if (which !== 'open') $('[data-closed-text]').textContent = note;
    if (which === 'open') setup(cfg);
  }

  document.addEventListener('DOMContentLoaded', function () {
    noteSource();
    fetch('/v1/giftcard/config').then(function (r) { return r.json(); }).then(function (c) {
      if (c && c.publishableKey) cfgPk = c.publishableKey;
      if (!c || !c.on) show('closed', 'Poof Loot is coming soon.');
      else if (!c.available) show('closed', 'Poof Loot is for Australian readers for now.');
      else show('open', '', c);
    }).catch(function () { show('closed', 'Poof Loot isn\'t available just now. Please try again later.'); });
  });
})();
