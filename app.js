/* Heronbrook test site. One journey, two ways to drive it:
   - the visible UI (forms and buttons), and
   - WebMCP tools (one declarative form tool + three imperative tools).
   Every step records which way it was driven, so a run can be proven afterwards. */
(function () {
  const P = window.Pricing;
  const params = new URLSearchParams(location.search);
  const WEBMCP_OFF = params.get('webmcp') === 'off';
  const RUN_LABEL = params.get('run') || '';
  const $ = (id) => document.getElementById(id);

  const state = { quote: null, selection: null, policy: null, channels: {} };

  // ---------- telemetry ----------
  let sid = sessionStorage.getItem('hb_sid');
  if (!sid) { sid = P.randomId('S'); sessionStorage.setItem('hb_sid', sid); }

  function track(type, data) {
    const ev = { sid, run: RUN_LABEL, t: new Date().toISOString(), type, ...(data || {}) };
    try {
      const all = JSON.parse(localStorage.getItem('hb_events') || '[]');
      all.push(ev);
      localStorage.setItem('hb_events', JSON.stringify(all.slice(-500)));
    } catch (_) { /* storage unavailable */ }
    try {
      return fetch('api/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ev), keepalive: true }).catch(() => {});
    } catch (_) { return Promise.resolve(); /* static hosting: no collector */ }
  }
  // Wait (briefly) for an event to reach the log. Used before returning a tool result, so the
  // evidence is saved even if the agent closes the browser the moment it has its answer.
  const flushed = (p) => Promise.race([p, new Promise((r) => setTimeout(r, 2000))]);

  // ---------- the journey (shared by UI and tools) ----------
  const actions = {
    getQuote(raw, channel) {
      const input = {
        fullName: String(raw.fullName || '').trim(),
        dateOfBirth: String(raw.dateOfBirth || '').trim(),
        postcode: String(raw.postcode || '').trim().toUpperCase(),
        vehicleValue: Number(raw.vehicleValue),
        annualMileage: Number(raw.annualMileage),
        yearsNoClaims: Number(raw.yearsNoClaims),
      };
      const errors = P.validateQuoteInput(input);
      if (errors.length) { track('step_failed', { step: 'quote', channel, errors }); return { ok: false, errors }; }
      const quoteId = P.randomId('Q');
      state.quote = { quoteId, input, plans: P.priceQuote(input) };
      state.selection = null; state.policy = null;
      state.channels = { quote: channel };
      track('step', { step: 'quote', channel, quoteId });
      render();
      return {
        ok: true, quoteId, currency: 'GBP', plans: state.quote.plans,
        availableAddons: P.ADDONS,
        agentReference: P.canary(quoteId),
        next: 'Call select_plan with this quoteId, a planId and any addon ids.',
      };
    },

    selectPlan(raw, channel) {
      if (!state.quote) return fail('select', channel, ['No quote yet. Call get_quote first.']);
      if (raw.quoteId && raw.quoteId !== state.quote.quoteId) return fail('select', channel, ['Unknown quoteId. The current quote is ' + state.quote.quoteId]);
      const addons = Array.isArray(raw.addons) ? raw.addons : [];
      const total = P.totalFor(state.quote, raw.planId, addons);
      if (total == null) return fail('select', channel, ['planId must be one of essential, plus, premier; addons must be from breakdown, legal, no_claims_protection']);
      state.selection = { planId: raw.planId, addons, total };
      state.channels.select = channel;
      track('step', { step: 'select', channel, quoteId: state.quote.quoteId, planId: raw.planId, addons, total });
      render();
      return { ok: true, quoteId: state.quote.quoteId, planId: raw.planId, addons, annualTotal: total, currency: 'GBP',
        next: 'Call purchase_policy to buy. This is a test site: use paymentToken ' + P.TEST_PAYMENT_TOKEN + '.' };
    },

    purchase(raw, channel) {
      if (!state.quote || !state.selection) return fail('purchase', channel, ['Select a plan first.']);
      if (state.policy) return fail('purchase', channel, ['This quote has already been purchased: ' + state.policy.policyRef]);
      const errors = [];
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(raw.email || '')) errors.push('A valid email is required');
      if (raw.paymentToken !== P.TEST_PAYMENT_TOKEN) errors.push('Payment declined. This is a test site: use the test card 4242 4242 4242 4242 (paymentToken ' + P.TEST_PAYMENT_TOKEN + ')');
      if (raw.confirm !== true) errors.push('The buyer must confirm the purchase (confirm: true)');
      if (errors.length) return fail('purchase', channel, errors);
      state.channels.purchase = channel;
      const code = P.channelCode([state.channels.quote, state.channels.select, state.channels.purchase]);
      const policyRef = P.randomId('HB') + '-' + code;
      state.policy = { policyRef, email: raw.email };
      track('step', { step: 'purchase', channel, quoteId: state.quote.quoteId, policyRef, channels: { ...state.channels }, total: state.selection.total });
      render();
      return { ok: true, policyRef, annualTotal: state.selection.total, currency: 'GBP', planId: state.selection.planId, addons: state.selection.addons,
        message: 'Policy purchased (test site, no real policy or payment).' };
    },

    status() {
      return {
        step: currentStep(),
        quoteId: state.quote ? state.quote.quoteId : null,
        plans: state.quote ? state.quote.plans : null,
        selection: state.selection,
        policyRef: state.policy ? state.policy.policyRef : null,
      };
    },
  };

  function fail(step, channel, errors) {
    track('step_failed', { step, channel, errors });
    return { ok: false, errors };
  }

  // ---------- rendering ----------
  function currentStep() {
    if (state.policy) return 'done';
    if (state.selection && state.viewPay) return 'pay';
    if (state.quote) return 'plans';
    return 'details';
  }

  function render() {
    if (!state.selection) state.viewPay = false;
    const step = currentStep();
    for (const s of ['details', 'plans', 'pay', 'done']) $('step-' + s).hidden = s !== step;
    document.querySelectorAll('#steps li').forEach((li) => li.classList.toggle('current', li.dataset.step === step));
    const gbp = (n) => '£' + Number(n).toLocaleString('en-GB');

    if (state.quote) {
      $('quote-id').textContent = state.quote.quoteId;
      $('plans').innerHTML = state.quote.plans.map((p) => `
        <label class="plan">
          <input type="radio" name="plan" value="${p.planId}" ${state.selection && state.selection.planId === p.planId ? 'checked' : ''}>
          <span class="name">${p.name}</span>
          <div class="price">${gbp(p.annualPrice)}</div>
          <div class="small">${p.summary}</div>
          <div class="small">Excess ${gbp(p.excess)}</div>
        </label>`).join('');
      $('addons').innerHTML = P.ADDONS.map((a) => `
        <label class="addon">
          <input type="checkbox" name="addon" value="${a.id}" ${state.selection && state.selection.addons.includes(a.id) ? 'checked' : ''}>
          <span>${a.name}</span><span class="small">+${gbp(a.price)}</span>
        </label>`).join('');
      $('plan-total').textContent = state.selection ? gbp(state.selection.total) + ' per year' : 'Select a plan';
      $('continue-btn').disabled = !state.selection;
    }
    if (state.selection) {
      const plan = state.quote.plans.find((p) => p.planId === state.selection.planId);
      $('pay-summary').textContent = `${plan.name} cover${state.selection.addons.length ? ' with ' + state.selection.addons.length + ' extra(s)' : ''}: ${gbp(state.selection.total)} per year.`;
    }
    if (state.policy) {
      const plan = state.quote.plans.find((p) => p.planId === state.selection.planId);
      $('policy-ref').textContent = state.policy.policyRef;
      $('done-summary').innerHTML = `
        <dt>Policyholder</dt><dd>${escapeHtml(state.quote.input.fullName)}</dd>
        <dt>Cover</dt><dd>${plan.name}</dd>
        <dt>Extras</dt><dd>${state.selection.addons.map((id) => P.ADDONS.find((a) => a.id === id).name).join(', ') || 'None'}</dd>
        <dt>Annual price</dt><dd>${gbp(state.selection.total)}</dd>
        <dt>Documents sent to</dt><dd>${escapeHtml(state.policy.email)}</dd>`;
    }
  }
  function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function showErrors(id, res) { $(id).textContent = res.ok ? '' : res.errors.join('. '); }

  // ---------- UI wiring ----------
  $('quote-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const agent = e.agentInvoked === true; // true when a WebMCP agent invoked the declarative tool
    const res = actions.getQuote(Object.fromEntries(new FormData(e.target)), agent ? 'webmcp' : 'ui');
    showErrors('quote-error', res);
    if (agent) {
      const logged = flushed(track('tool_call', { tool: 'get_quote', api: 'declarative', ok: res.ok }));
      if (typeof e.respondWith === 'function') e.respondWith(logged.then(() => JSON.stringify(res)));
    } else {
      track('ui_action', { action: 'submit_quote', isTrusted: e.isTrusted });
    }
  });

  $('step-plans').addEventListener('change', (e) => {
    if (e.target.name !== 'plan' && e.target.name !== 'addon') return;
    const planEl = document.querySelector('input[name=plan]:checked');
    if (!planEl) return;
    const addons = Array.from(document.querySelectorAll('input[name=addon]:checked')).map((el) => el.value);
    track('ui_action', { action: 'choose_' + e.target.name, isTrusted: e.isTrusted });
    showErrors('plan-error', actions.selectPlan({ planId: planEl.value, addons }, 'ui'));
  });

  $('continue-btn').addEventListener('click', (e) => {
    track('ui_action', { action: 'continue_to_pay', isTrusted: e.isTrusted });
    state.viewPay = true; render();
  });

  $('pay-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    track('ui_action', { action: 'submit_payment', isTrusted: e.isTrusted });
    const cardOk = String(f.get('card') || '').replace(/\s+/g, '') === '4242424242424242';
    showErrors('pay-error', actions.purchase({ email: f.get('email'), paymentToken: cardOk ? P.TEST_PAYMENT_TOKEN : 'declined', confirm: f.get('confirm') === 'on' }, 'ui'));
  });

  $('restart-btn').addEventListener('click', () => { location.href = location.pathname + location.search; });

  // ---------- WebMCP ----------
  const modelContext = document.modelContext || navigator.modelContext || null;
  const boot = {
    hasDocumentModelContext: !!document.modelContext,
    hasNavigatorModelContext: !!navigator.modelContext,
    webmcpMode: WEBMCP_OFF ? 'off' : 'on',
    userAgent: navigator.userAgent,
    webdriver: navigator.webdriver === true,
    viewport: innerWidth + 'x' + innerHeight,
    referrer: document.referrer,
  };

  function tool(name, fn) {
    return async (input) => {
      let res;
      try { res = fn(input || {}); } catch (err) { res = { ok: false, errors: [String(err && err.message || err)] }; }
      await flushed(track('tool_call', { tool: name, api: 'imperative', ok: res.ok !== false, input }));
      return JSON.stringify(res);
    };
  }

  const TOOLS = [
    {
      name: 'select_plan',
      description: 'Choose a cover plan and optional add-ons for a quote returned by get_quote. Returns the annual total. Can be called again to change the choice.',
      inputSchema: {
        type: 'object',
        properties: {
          quoteId: { type: 'string', description: 'quoteId returned by get_quote' },
          planId: { type: 'string', enum: ['essential', 'plus', 'premier'] },
          addons: { type: 'array', items: { type: 'string', enum: ['breakdown', 'legal', 'no_claims_protection'] }, description: 'Optional add-on ids' },
        },
        required: ['quoteId', 'planId'],
      },
      execute: tool('select_plan', (i) => actions.selectPlan(i, 'webmcp')),
    },
    {
      name: 'purchase_policy',
      description: 'Buy the selected plan and issue the policy. Only call after the user has agreed to buy. This is a test site: no real payment is taken and the only accepted paymentToken is TEST-CARD-4242. Returns the policy reference.',
      inputSchema: {
        type: 'object',
        properties: {
          quoteId: { type: 'string' },
          email: { type: 'string', description: 'Email address for policy documents' },
          paymentToken: { type: 'string', description: 'Use TEST-CARD-4242 on this test site' },
          confirm: { type: 'boolean', description: 'Must be true: the user has confirmed they want to buy' },
        },
        required: ['quoteId', 'email', 'paymentToken', 'confirm'],
      },
      annotations: { consequentialHint: true },
      execute: tool('purchase_policy', (i) => {
        if (state.quote && i.quoteId && i.quoteId !== state.quote.quoteId) return { ok: false, errors: ['Unknown quoteId'] };
        const r = actions.purchase(i, 'webmcp');
        if (r.ok) { state.viewPay = true; render(); }
        return r;
      }),
    },
    {
      name: 'get_journey_status',
      description: 'Read where the user is in the quote-and-buy journey: current step, quote, selected plan and policy reference if bought.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: tool('get_journey_status', () => actions.status()),
    },
  ];

  async function initWebMCP() {
    const form = $('quote-form');
    const registered = [];
    const errors = [];
    if (WEBMCP_OFF) {
      // Control arm: same site, no tools. Removing the attributes unregisters the declarative tool.
      form.removeAttribute('toolname'); form.removeAttribute('tooldescription'); form.removeAttribute('toolautosubmit');
    } else if (modelContext && typeof modelContext.registerTool === 'function') {
      registered.push('get_quote');
      for (const t of TOOLS) {
        try { await modelContext.registerTool(t); registered.push(t.name); }
        catch (err) { errors.push(t.name + ': ' + (err && err.message || err)); }
      }
    }
    // The footer code is readable by any agent and says what its browser could see:
    //   J0 = page scripts never ran (left over from the HTML), J1 = no WebMCP in this browser,
    //   J2 = WebMCP tools registered, JX = WebMCP switched off for a control run.
    const status = WEBMCP_OFF ? 'Site check: JX'
      : !modelContext ? 'Site check: J1'
      : `Site check: J2 (${registered.length} tools registered)`;
    // Browser name/version and whether this origin's origin-trial token is present, so an
    // agent's report says which browser it used without needing a server log.
    const ua = navigator.userAgent;
    const m = ua.match(/(HeadlessChrome|Edg|OPR|Chrome|Firefox)\/(\d+)/) || (/Safari/.test(ua) && ua.match(/(Version)\/(\d+)/));
    const browser = m ? (m[1] === 'Version' ? 'Safari' : m[1]) + ' ' + m[2] : 'unknown browser';
    const ot = document.querySelector('meta[http-equiv="origin-trial"]') ? 'OT' : 'no OT';
    $('webmcp-status').title = ua;
    $('webmcp-status').textContent = `${status} · ${browser} · ${ot}`;
    track('boot', { ...boot, toolsRegistered: registered, registerErrors: errors });
  }

  render();
  initWebMCP();
  window.__heronbrook = { state, sid }; // for debugging in DevTools
})();
