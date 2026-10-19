const https = require('https');
const fs = require('fs');
const express = require('express');
const path = require('path');

const app = express();

const sslOptions = {
  cert: fs.readFileSync(process.env.WEB_SSL_CRT || "./ssl/localssl.crt"),
  key: fs.readFileSync(process.env.WEB_SSL_KEY || "./ssl/localssl.key"),
};

const PORT = process.env.WEB_PORT || process.env.PORT || 3000;

https.createServer(sslOptions, app).listen(PORT, () => {
  console.log(`HTTPS server running on port ${PORT}`);
});

// ─── Public LLM guide endpoints ──────────────────────────────────────────────
// Unauthenticated, GET-only endpoints exposing the generated
// "how to build a mission" guide for third-party LLMs. The guide is produced
// by `npm run build:llm-guide` into build/how_to_build_a_mission/; when it was
// not built every route answers 404 (never index.html).
//
//   GET /how_to_build_a_mission                     -> index.md (text/markdown)
//   GET /how_to_build_a_mission/schema.json
//   GET /how_to_build_a_mission/examples/<file>.json
//   GET /llms.txt                                   -> llms.txt (text/plain)
//
// These are registered BEFORE express.static so the per-IP rate limit, open
// CORS and cache headers apply — otherwise static would serve the JSON files
// directly and bypass them.
const LLM_GUIDE_DIR = path.join(__dirname, 'build', 'how_to_build_a_mission');
const LLM_GUIDE_RATE_LIMIT = 60;              // requests
const LLM_GUIDE_RATE_WINDOW_MS = 60 * 1000;   // per minute, per IP
const LLM_GUIDE_CACHE_CONTROL = 'public, max-age=300';
const llmGuideHits = new Map();               // ip -> { count, resetAt }

function fn_llmGuideRateLimit(req, res, next) {
  const now = Date.now();
  if (llmGuideHits.size > 10000) {
    for (const [key, entry] of llmGuideHits) {
      if (now >= entry.resetAt) llmGuideHits.delete(key);
    }
  }
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  let entry = llmGuideHits.get(ip);
  if (!entry || now >= entry.resetAt) {
    entry = { count: 0, resetAt: now + LLM_GUIDE_RATE_WINDOW_MS };
    llmGuideHits.set(ip, entry);
  }
  entry.count += 1;
  if (entry.count > LLM_GUIDE_RATE_LIMIT) {
    res.set('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
    return res.status(429).type('text/plain').send('rate limit exceeded');
  }
  next();
}

function fn_llmGuideHeaders(res, contentType) {
  res.set({
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET',
    'Cache-Control': LLM_GUIDE_CACHE_CONTROL,
    'Content-Type': contentType,
  });
}

function fn_sendGuideFile(res, fileRelPath, contentType) {
  const filePath = path.join(LLM_GUIDE_DIR, fileRelPath);
  if (!fs.existsSync(filePath)) {
    fn_llmGuideHeaders(res, 'text/plain; charset=utf-8');
    return res.status(404).send('not found');
  }
  fn_llmGuideHeaders(res, contentType);
  res.sendFile(filePath);
}

const LLM_GUIDE_PATHS = [
  '/how_to_build_a_mission',
  '/how_to_build_a_mission/*',
  '/llms.txt',
];

app.options(LLM_GUIDE_PATHS, (req, res) => {
  fn_llmGuideHeaders(res, 'text/plain; charset=utf-8');
  res.set('Access-Control-Allow-Headers', 'Content-Type');
  res.status(204).end();
});

app.get('/how_to_build_a_mission', fn_llmGuideRateLimit, (req, res) => {
  fn_sendGuideFile(res, 'index.md', 'text/markdown; charset=utf-8');
});

app.get('/how_to_build_a_mission/index.md', fn_llmGuideRateLimit, (req, res) => {
  fn_sendGuideFile(res, 'index.md', 'text/markdown; charset=utf-8');
});

app.get('/how_to_build_a_mission/schema.json', fn_llmGuideRateLimit, (req, res) => {
  fn_sendGuideFile(res, 'schema.json', 'application/json');
});

app.get('/how_to_build_a_mission/examples/:file', fn_llmGuideRateLimit, (req, res) => {
  const file = req.params.file;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/.test(file)) {
    fn_llmGuideHeaders(res, 'text/plain; charset=utf-8');
    return res.status(404).send('not found');
  }
  fn_sendGuideFile(res, path.join('examples', file), 'application/json');
});

app.get('/llms.txt', fn_llmGuideRateLimit, (req, res) => {
  fn_sendGuideFile(res, 'llms.txt', 'text/plain; charset=utf-8');
});

// anything else under the guide namespace is a real 404, never index.html
app.get('/how_to_build_a_mission/*', fn_llmGuideRateLimit, (req, res) => {
  fn_llmGuideHeaders(res, 'text/plain; charset=utf-8');
  res.status(404).send('not found');
});
// ─── end public LLM guide endpoints ──────────────────────────────────────────

app.use(express.static(path.join(__dirname, 'build')));

// ─── OpenSky proxy ───────────────────────────────────────────────────────────
// OpenSky's API does not send CORS headers for third-party origins, so browser
// fetch() is blocked. This proxy forwards requests server-side (no CORS in
// Node.js) and keeps OAuth2 credentials server-side (out of the browser bundle).
//
//   GET  /opensky/api/states/all?...   -> https://opensky-network.org/api/states/all?...
//   POST /opensky/token                -> https://auth.opensky-network.org/.../token
//
// Credentials are read from public/config.local.json (gitignored) at startup.
const OPENSKY_API = 'https://opensky-network.org/api';
const OPENSKY_TOKEN_URL = 'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token';

// ─── Config loading ──────────────────────────────────────────────────────────
// Loads public/config.json and public/config.local.json (the latter overrides the
// former). A *missing* file is fine (soft notice). A file that EXISTS but cannot
// be parsed is a real error: we highlight it LOUDLY and abort startup so a broken
// config is never silently ignored.
function fn_loadConfigFile(fileRelPath) {
  const absPath = path.join(__dirname, fileRelPath);
  let raw;
  try {
    raw = fs.readFileSync(absPath, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') {
      console.log(`[config] ${fileRelPath} not found (skipping)`);
      return {};
    }
    // Any other read error (permissions, I/O...) is loud.
    console.error('\n' + '='.repeat(79));
    console.error(' CONFIG ERROR  ::  could not read ' + fileRelPath);
    console.error(' path: ' + absPath);
    console.error(' error: ' + e.message);
    console.error('='.repeat(79) + '\n');
    throw e;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    console.error('\n' + '#'.repeat(79));
    console.error('########  CONFIG PARSE ERROR  ########################################################');
    console.error('##');
    console.error('##  file:   ' + fileRelPath);
    console.error('##  path:   ' + absPath);
    console.error('##  error:  ' + e.message);
    console.error('##');
    console.error('##  Fix the JSON syntax in this file and restart the server.');
    console.error('##  The server will NOT start while a config file is malformed.');
    console.error('#'.repeat(79) + '\n');
    throw e;
  }
  console.log(`[config] loaded ${fileRelPath} OK (${Object.keys(parsed).length} top-level key(s))`);
  return parsed;
}

let mergedConfig = {};
try {
  mergedConfig = Object.assign(
    {},
    fn_loadConfigFile('public/config.json'),
    fn_loadConfigFile('public/config.local.json')   // local overrides base
  );
} catch (e) {
  console.error('FATAL: aborting startup due to config error above.');
  process.exit(1);
}

let openskyCreds = { clientId: '', clientSecret: '' };
{
  const osc = (mergedConfig.CONST_ADSB_CONFIG && mergedConfig.CONST_ADSB_CONFIG.OPENSKY) || {};
  openskyCreds.clientId = osc.CLIENT_ID || '';
  openskyCreds.clientSecret = osc.CLIENT_SECRET || '';
  if (!openskyCreds.clientId || !openskyCreds.clientSecret) {
    console.log('[config] No OpenSky credentials found (anonymous mode)');
  } else {
    console.log('[config] OpenSky credentials loaded (authenticated mode)');
  }
}

function fn_forwardJson(proxyRes, res) {
  let body = '';
  proxyRes.on('data', (chunk) => { body += chunk; });
  proxyRes.on('end', () => {
    res.status(proxyRes.statusCode || 502)
       .set('Content-Type', proxyRes.headers['content-type'] || 'application/json')
       .send(body);
  });
}

// Proxy: OpenSky states API (GET)
// Forwards the browser-supplied Authorization header (bearer token from
// /opensky/token) so OpenSky sees an authenticated request and applies the
// higher rate limit. Without this the request goes anonymous and hits 429.
app.get('/opensky/api/*', (req, res) => {
  const targetUrl = OPENSKY_API + req.url.replace('/opensky/api', '');
  const fwdHeaders = {};
  if (req.headers['authorization']) fwdHeaders['Authorization'] = req.headers['authorization'];
  const proxyReq = https.get(targetUrl, { headers: fwdHeaders }, (proxyRes) => fn_forwardJson(proxyRes, res));
  proxyReq.on('error', (e) => res.status(502).json({ error: e.message }));
});

// Proxy: OpenSky OAuth2 token (POST, server-side only)
app.post('/opensky/token', express.urlencoded({ extended: false }), (req, res) => {
  const clientId = req.body.client_id || openskyCreds.clientId;
  const clientSecret = req.body.client_secret || openskyCreds.clientSecret;
  if (!clientId || !clientSecret) {
    return res.status(400).json({ error: 'missing OpenSky credentials' });
  }
  const payload = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
  }).toString();

  const proxyReq = https.request(OPENSKY_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': Buffer.byteLength(payload),
    },
  }, (proxyRes) => fn_forwardJson(proxyRes, res));
  proxyReq.on('error', (e) => res.status(502).json({ error: e.message }));
  proxyReq.write(payload);
  proxyReq.end();
});
// ─── end OpenSky proxy ───────────────────────────────────────────────────────

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'build', 'index.html'));
});
