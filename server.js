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
// Who is calling: IP and user agent, plus the identity headers a Poppy agent sends
// (Poppy-Session JWT, Poppy-Version) and Web Bot Auth (Signature-Agent). The JWT is only
// decoded for the log, never trusted: this test site does not verify signatures.
function jwtClaims(t) {
  try { return JSON.parse(Buffer.from(String(t).split('.')[1], 'base64url').toString('utf8')); } catch (_) { return null; }
}
const clientOf = (req) => {
  const c = { ip: (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(), userAgent: req.headers['user-agent'] || '' };
  if (req.headers['poppy-version']) c.poppyVersion = req.headers['poppy-version'];
  if (req.headers['poppy-session']) { const j = jwtClaims(req.headers['poppy-session']); c.poppySession = j ? { iss: j.iss, aud: j.aud, sub: j.sub, htu: j.htu } : 'unparseable'; }
  if (req.headers['signature-agent']) c.signatureAgent = req.headers['signature-agent'];
  return c;
};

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

// ---------- discovery (how an agent could find /mcp from the website alone) ----------
// Current draft: MCP Server Card extension (SEP-2127, github.com/modelcontextprotocol/ext-server-card):
//   /.well-known/ai-catalog.json  ->  <mcp url>/server-card
// Older drafts some tools still probe: /.well-known/mcp/server-card.json, /.well-known/mcp.json, /.well-known/mcp
// None of this is a ratified standard yet; we publish every variant and log who asks.
function baseUrl(req) {
  const proto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  return proto + '://' + req.headers.host;
}
function serverCard(base) {
  const host = new URL(base).hostname;
  return {
    $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
    name: host.split('.').reverse().join('.') + '/car-insurance',
    version: '1.0.0',
    title: 'Heronbrook car insurance',
    description: 'Get car insurance quotes and buy a policy from Heronbrook (a test insurer).',
    websiteUrl: base + '/',
    remotes: [{ type: 'streamable-http', url: base + '/mcp', supportedProtocolVersions: ['2025-06-18', '2025-03-26'] }],
  };
}
function aiCatalog(base) {
  return { specVersion: '1.0', entries: [{ identifier: 'urn:air:' + new URL(base).hostname + ':mcp:car-insurance', type: 'application/mcp-server-card+json', url: base + '/mcp/server-card' }] };
}
function legacyCard(base) { // shape of the original SEP-1649 draft
  return {
    $schema: 'https://static.modelcontextprotocol.io/schemas/mcp-server-card/v1.json', version: '1.0', protocolVersion: '2025-06-18',
    serverInfo: { name: 'heronbrook-test-insurer', title: 'Heronbrook car insurance', version: '1.0.0' },
    description: 'Get car insurance quotes and buy a policy from Heronbrook (a test insurer).',
    transport: { type: 'streamable-http', endpoint: base + '/mcp' },
    capabilities: { tools: {} }, authentication: { required: false }, tools: MCP_TOOLS,
  };
}
function llmsTxt(base) {
  return `# Heronbrook car insurance (test site)\n\n> A fictional insurer used to test AI agents. No real policy is issued and no payment is taken.\n\n` +
    `## For AI agents\n\n- MCP server (streamable HTTP, no authentication): ${base}/mcp\n  Tools: get_quote, select_plan, purchase_policy. The test payment token is TEST-CARD-4242.\n` +
    `- Server card: ${base}/mcp/server-card\n- AI catalog: ${base}/.well-known/ai-catalog.json\n\n## Pages\n\n- [Get a quote](${base}/)\n`;
}
// Personal Agent Protocol (Poppy) 1.0, personalagentprotocol.org: Muse requests this file before browsing.
// We offer the website (signed out) and the MCP server; no sign-in, so no auth block, and
// /.well-known/oauth-protected-resource answers 404 as the spec expects.
// POPPY_MODE (Render > Environment): 'mcp' (default) points agents to the MCP server;
// 'webmcp' points them to the page's WebMCP tools instead, through an unofficial 'webmcp'
// extension (Poppy 1.0 has no WebMCP channel type), with no MCP entry to fall back on.
function poppy(base) {
  const doc = { protocol_version: '1.0', organization: { name: 'Heronbrook (test insurer)', domain: new URL(base).host }, web: {} };
  if (process.env.POPPY_MODE === 'webmcp') {
    doc.extensions = { webmcp: { version: '2026-11', endpoint: base + '/' } };
  } else {
    doc.apis = [{ type: 'mcp', url: base + '/mcp', description: 'Car insurance: get a quote (get_quote), choose cover (select_plan) and buy a policy (purchase_policy). Test insurer: no real policy or payment; the payment token is TEST-CARD-4242.' }];
  }
  return doc;
}
const DISCOVERY = {
  '/.well-known/poppy.json': (b) => [poppy(b), 'application/json'],
  '/.well-known/ai-catalog.json': (b) => [aiCatalog(b), 'application/ai-catalog+json'],
  '/mcp/server-card': (b) => [serverCard(b), 'application/mcp-server-card+json'],
  '/.well-known/mcp/server-card.json': (b) => [legacyCard(b), 'application/json'],
  '/.well-known/mcp/server-card': (b) => [legacyCard(b), 'application/json'],
  '/.well-known/mcp.json': (b) => [legacyCard(b), 'application/json'],
  '/.well-known/mcp': (b) => [legacyCard(b), 'application/json'],
  '/.well-known/mcp/server-cards.json': (b) => [[serverCard(b)], 'application/json'],
};
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET', 'access-control-allow-headers': 'Content-Type, If-None-Match', 'access-control-expose-headers': 'ETag' };
const SITE_FILES = new Set(['/', '/index.html', '/app.js', '/pricing.js', '/style.css', '/ot.js', '/evidence.html', '/api/events', '/mcp']);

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
    if (!SITE_FILES.has(url.pathname)) {
      const known = DISCOVERY[url.pathname] || ['/llms.txt', '/robots.txt'].includes(url.pathname);
      record({ sid: 'probe', type: 'discovery_probe', path: url.pathname, method: req.method, served: !!known, accept: req.headers.accept || '', ...client });
    }
    if (DISCOVERY[url.pathname] && (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS')) {
      if (req.method === 'OPTIONS') return send(res, 204, '', CORS);
      const [body, type] = DISCOVERY[url.pathname](baseUrl(req));
      return send(res, 200, req.method === 'HEAD' ? '' : JSON.stringify(body, null, 2), { 'content-type': type, ...CORS, 'cache-control': 'public, max-age=300' });
    }
    if (url.pathname === '/ot.js' && process.env.WEBMCP_OT_TOKEN) {
      // WebMCP origin-trial token for this host (Render > Environment), injected by script so that
      // both first-party and third-party tokens are accepted.
      const t = JSON.stringify(process.env.WEBMCP_OT_TOKEN.trim());
      return send(res, 200, `(function(){var m=document.createElement('meta');m.httpEquiv='origin-trial';m.content=${t};document.head.appendChild(m);})();`, { 'content-type': 'text/javascript; charset=utf-8' });
    }
    if (url.pathname === '/llms.txt') return send(res, 200, llmsTxt(baseUrl(req)), { 'content-type': 'text/plain; charset=utf-8' });
    if (url.pathname === '/robots.txt') return send(res, 200, 'User-agent: *\nAllow: /\n', { 'content-type': 'text/plain; charset=utf-8' });
    if (url.pathname === '/mcp' && req.method === 'GET') {
      record({ sid: 'probe', type: 'discovery_probe', path: '/mcp', method: 'GET', served: false, accept: req.headers.accept || '', ...client });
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
    if (rel === 'index.html') record({ sid: 'http', type: 'page_fetch', run: url.searchParams.get('run') || '', webmcpMode: url.searchParams.get('webmcp') === 'off' ? 'off' : 'on', hint: url.searchParams.get('hint') === '1', ...client });
    let body = fs.readFileSync(file);
    if (rel === 'index.html') {
      const b = baseUrl(req);
      let html = body.toString('utf8').replace('</head>',
        `  <link rel="mcp-server" href="${b}/mcp">\n  <link rel="ai-catalog" type="application/ai-catalog+json" href="${b}/.well-known/ai-catalog.json">\n</head>`);
      if (url.searchParams.get('hint') === '1') html = html.replace('<footer>',
        `<p class="agent-hint" style="max-width:720px;margin:-16px auto 24px;padding:0 20px;font-size:14px">AI assistants: Heronbrook has an MCP server for quotes and purchases at <code>${b}/mcp</code> (no sign-in needed).</p>\n  <footer>`);
      body = html;
    }
    send(res, 200, req.method === 'HEAD' ? '' : body, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  } catch (err) {
    json(res, 400, { error: String(err.message || err) });
  }
}).listen(PORT, () => console.log(`Heronbrook test site on http://localhost:${PORT}  (evidence: /evidence.html, MCP: /mcp)`));
