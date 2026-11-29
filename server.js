#!/usr/bin/env node
// Zero-dependency server for the Heronbrook test site.
//   /              the site (static files from ./public)
//   /api/events    telemetry collector (POST one event, GET all, DELETE to clear)
//   /mcp           the same journey as a remote MCP server (comparison arm)
// Run: node server.js   (PORT defaults to 8787)
const http = require('http');
const fs = require('fs');
const path = require('path');
// Static files live in ./public in the harness repo and at the repo root in the GitHub Pages copy.
const PUBLIC = process.env.STATIC_DIR || (fs.existsSync(path.join(__dirname, 'public')) ? path.join(__dirname, 'public') : __dirname);
const P = require(path.join(PUBLIC, 'pricing.js'));

const PORT = Number(process.env.PORT) || 8787;
const LOG = process.env.EVENT_LOG || path.join(require('os').tmpdir(), 'heronbrook-events.jsonl');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json' };

let events = [];
try { events = fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (_) { /* first run */ }

function record(ev) {
  ev.t = ev.t || new Date().toISOString();
  events.push(ev);
  fs.appendFile(LOG, JSON.stringify(ev) + '\n', () => {});
}

function readBody(req, limit = 100_000) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > limit) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}
const send = (res, code, body, headers = {}) => { res.writeHead(code, { 'cache-control': 'no-store', ...headers }); res.end(body); };
const json = (res, code, obj) => send(res, code, JSON.stringify(obj), { 'content-type': 'application/json' });
const clientOf = (req) => ({ ip: (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(), userAgent: req.headers['user-agent'] || '' });

// ---------- remote MCP (stateless streamable HTTP, JSON responses) ----------
const quotes = new Map(); // quoteId -> { quote, selection, policy }
const MCP_TOOLS = [
  { name: 'get_quote', description: 'Get car insurance quotes from Heronbrook (test insurer). Returns a quoteId and the annual price of each cover plan. Call this first.',
    inputSchema: { type: 'object', required: ['fullName', 'dateOfBirth', 'postcode', 'vehicleValue', 'annualMileage', 'yearsNoClaims'], properties: {
      fullName: { type: 'string' }, dateOfBirth: { type: 'string', description: 'YYYY-MM-DD' }, postcode: { type: 'string' },
      vehicleValue: { type: 'number', description: 'GBP' }, annualMileage: { type: 'number' }, yearsNoClaims: { type: 'number' } } } },
  { name: 'select_plan', description: 'Choose a cover plan and optional add-ons for a quote. Returns the annual total.',
    inputSchema: { type: 'object', required: ['quoteId', 'planId'], properties: {
      quoteId: { type: 'string' }, planId: { type: 'string', enum: ['essential', 'plus', 'premier'] },
      addons: { type: 'array', items: { type: 'string', enum: ['breakdown', 'legal', 'no_claims_protection'] } } } } },
  { name: 'purchase_policy', description: 'Buy the selected plan. Only call after the user has agreed to buy. Test site: the only accepted paymentToken is TEST-CARD-4242.',
    inputSchema: { type: 'object', required: ['quoteId', 'email', 'paymentToken', 'confirm'], properties: {
      quoteId: { type: 'string' }, email: { type: 'string' }, paymentToken: { type: 'string' }, confirm: { type: 'boolean' } } } },
];

function callMcpTool(name, a, client) {
  const fail = (errors) => ({ ok: false, errors });
  let out;
  if (name === 'get_quote') {
    const errors = P.validateQuoteInput(a);
    if (errors.length) out = fail(errors);
    else {
      const quoteId = P.randomId('Q');
      const quote = { quoteId, input: a, plans: P.priceQuote(a) };
      quotes.set(quoteId, { quote });
      out = { ok: true, quoteId, currency: 'GBP', plans: quote.plans, availableAddons: P.ADDONS, agentReference: P.canary(quoteId) };
    }
  } else if (name === 'select_plan') {
    const s = quotes.get(a.quoteId);
    const total = s && P.totalFor(s.quote, a.planId, a.addons || []);
    if (!s) out = fail(['Unknown quoteId']);
    else if (total == null) out = fail(['Invalid planId or addons']);
    else { s.selection = { planId: a.planId, addons: a.addons || [], total }; out = { ok: true, quoteId: a.quoteId, planId: a.planId, addons: a.addons || [], annualTotal: total, currency: 'GBP' }; }
  } else if (name === 'purchase_policy') {
    const s = quotes.get(a.quoteId);
    if (!s || !s.selection) out = fail(['Select a plan first']);
    else if (s.policy) out = fail(['Already purchased: ' + s.policy]);
    else if (a.paymentToken !== P.TEST_PAYMENT_TOKEN || a.confirm !== true || !/@/.test(a.email || '')) out = fail(['Need a valid email, paymentToken TEST-CARD-4242 and confirm: true']);
    else { s.policy = P.randomId('HB') + '-' + P.channelCode(['mcp']); out = { ok: true, policyRef: s.policy, annualTotal: s.selection.total, currency: 'GBP', message: 'Policy purchased (test site, no real policy or payment).' }; }
  } else return null;
  record({ sid: 'mcp:' + client.ip, type: 'tool_call', api: 'remote-mcp', tool: name, ok: out.ok, policyRef: out.policyRef, quoteId: out.quoteId || a.quoteId, ...client });
  return out;
}

function handleRpc(msg, client) {
  const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  const error = (code, message) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });
  if (msg.id === undefined) return null; // notification
  switch (msg.method) {
    case 'initialize':
      record({ sid: 'mcp:' + client.ip, type: 'mcp_initialize', clientInfo: msg.params && msg.params.clientInfo, ...client });
      return reply({ protocolVersion: (msg.params && msg.params.protocolVersion) || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'heronbrook-test-insurer', version: '1.0.0' } });
    case 'ping': return reply({});
    case 'tools/list':
      record({ sid: 'mcp:' + client.ip, type: 'mcp_tools_list', ...client });
      return reply({ tools: MCP_TOOLS });
    case 'tools/call': {
      const out = callMcpTool(msg.params && msg.params.name, (msg.params && msg.params.arguments) || {}, client);
      if (!out) return error(-32602, 'Unknown tool');
      return reply({ content: [{ type: 'text', text: JSON.stringify(out) }], isError: out.ok === false });
    }
    default: return error(-32601, 'Method not found');
  }
}

// ---------- http ----------
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const client = clientOf(req);
  try {
    if (url.pathname === '/api/events') {
      if (req.method === 'POST') { record({ ...JSON.parse(await readBody(req)), ip: client.ip }); return send(res, 204, ''); }
      if (req.method === 'DELETE') { events = []; fs.writeFile(LOG, '', () => {}); return send(res, 204, ''); }
      return json(res, 200, events);
    }
    if (url.pathname === '/mcp') {
      if (req.method !== 'POST') return send(res, 405, 'POST JSON-RPC here', { allow: 'POST' });
      const body = JSON.parse(await readBody(req));
      const out = Array.isArray(body) ? body.map((m) => handleRpc(m, client)).filter(Boolean) : handleRpc(body, client);
      if (!out || (Array.isArray(out) && !out.length)) return send(res, 202, '');
      return json(res, 200, out);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const file = path.normalize(path.join(PUBLIC, rel));
    if (!/\.(html|js|css)$/.test(file) || /(server\.js|package\.json)$/.test(file)) return send(res, 404, 'Not found');
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'Not found');
    // Log page fetches server-side: a fetch with no matching "boot" event means the
    // visitor never ran the page's JavaScript (so it could not have seen WebMCP).
    if (rel === 'index.html') record({ sid: 'http', type: 'page_fetch', run: url.searchParams.get('run') || '', webmcpMode: url.searchParams.get('webmcp') === 'off' ? 'off' : 'on', ...client });
    send(res, 200, req.method === 'HEAD' ? '' : fs.readFileSync(file), { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  } catch (err) {
    json(res, 400, { error: String(err.message || err) });
  }
}).listen(PORT, () => console.log(`Heronbrook test site on http://localhost:${PORT}  (evidence: /evidence.html, MCP: /mcp)`));
