// Shared by the browser and the Node server (for the remote-MCP comparison arm).
// Deterministic, made-up pricing for a fictional insurer. Nothing here is real.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Pricing = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const PLANS = [
    { id: 'essential', name: 'Essential', factor: 1.0, excess: 500, summary: 'Third party, fire and theft' },
    { id: 'plus', name: 'Plus', factor: 1.28, excess: 350, summary: 'Comprehensive, windscreen cover' },
    { id: 'premier', name: 'Premier', factor: 1.62, excess: 150, summary: 'Comprehensive, courtesy car, European cover' },
  ];
  const ADDONS = [
    { id: 'breakdown', name: 'Breakdown cover', price: 49 },
    { id: 'legal', name: 'Legal expenses', price: 25 },
    { id: 'no_claims_protection', name: 'No-claims protection', price: 38 },
  ];

  function validateQuoteInput(input) {
    const errors = [];
    const i = input || {};
    if (!i.fullName || String(i.fullName).trim().length < 2) errors.push('fullName is required');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(i.dateOfBirth || '')) errors.push('dateOfBirth must be YYYY-MM-DD');
    if (!i.postcode || String(i.postcode).trim().length < 3) errors.push('postcode is required');
    const value = Number(i.vehicleValue);
    if (!(value >= 500 && value <= 150000)) errors.push('vehicleValue must be between 500 and 150000');
    const mileage = Number(i.annualMileage);
    if (!(mileage >= 0 && mileage <= 60000)) errors.push('annualMileage must be between 0 and 60000');
    const ncd = Number(i.yearsNoClaims);
    if (!(ncd >= 0 && ncd <= 20)) errors.push('yearsNoClaims must be between 0 and 20');
    return errors;
  }

  function ageOn(dob, now) {
    const d = new Date(dob + 'T00:00:00Z');
    let age = now.getUTCFullYear() - d.getUTCFullYear();
    if (now.getUTCMonth() < d.getUTCMonth() || (now.getUTCMonth() === d.getUTCMonth() && now.getUTCDate() < d.getUTCDate())) age--;
    return age;
  }

  // Returns annual prices in whole GBP for each plan.
  function priceQuote(input, now) {
    const age = ageOn(input.dateOfBirth, now || new Date());
    let base = 260 + Number(input.vehicleValue) * 0.021 + Number(input.annualMileage) * 0.012;
    if (age < 25) base *= 1.9;
    else if (age < 30) base *= 1.35;
    else if (age > 70) base *= 1.3;
    base *= Math.max(0.45, 1 - Number(input.yearsNoClaims) * 0.07);
    return PLANS.map((p) => ({
      planId: p.id,
      name: p.name,
      summary: p.summary,
      excess: p.excess,
      annualPrice: Math.round(base * p.factor),
    }));
  }

  function totalFor(quote, planId, addonIds) {
    const plan = quote.plans.find((p) => p.planId === planId);
    if (!plan) return null;
    const addons = (addonIds || []).map((id) => ADDONS.find((a) => a.id === id));
    if (addons.some((a) => !a)) return null;
    return plan.annualPrice + addons.reduce((s, a) => s + a.price, 0);
  }

  // A short code derived from the quote id. It is returned ONLY in tool results,
  // never rendered in the page, so an agent that can repeat it must have read a
  // tool result rather than the screen.
  function canary(quoteId) {
    let h = 2166136261;
    for (const c of String(quoteId)) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
    const words = ['HERON', 'BROOK', 'CEDAR', 'FLINT', 'MAPLE', 'QUILL', 'TALON', 'WREN'];
    return words[h % words.length] + '-' + String((h >>> 8) % 9000 + 1000);
  }

  // The last block of the policy reference encodes HOW the journey was driven.
  // It looks like noise to a reader; the evidence page decodes it.
  const CHANNEL_CODES = { webmcp: 'QM', ui: 'ZT', mcp: 'HV', mixed: 'KD' };
  function channelCode(channels) {
    const set = Array.from(new Set(channels));
    return CHANNEL_CODES[set.length === 1 ? set[0] : 'mixed'];
  }
  function decodeChannel(policyRef) {
    const code = String(policyRef || '').trim().toUpperCase().split('-').pop();
    return Object.keys(CHANNEL_CODES).find((k) => CHANNEL_CODES[k] === code) || null;
  }
  function randomId(prefix) {
    const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let s = '';
    for (let i = 0; i < 6; i++) s += a[Math.floor(Math.random() * a.length)];
    return prefix + '-' + s;
  }

  const TEST_PAYMENT_TOKEN = 'TEST-CARD-4242';

  return { PLANS, ADDONS, validateQuoteInput, priceQuote, totalFor, canary, channelCode, decodeChannel, randomId, TEST_PAYMENT_TOKEN };
});
