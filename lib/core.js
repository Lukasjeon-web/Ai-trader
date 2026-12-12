// AI Trader website: server side. Holds the API keys so visitors need none.
// Endpoints: GET /api/config, POST /api/tool (prices + web search), POST /api/claude (Opus, streamed).
import Anthropic from '@anthropic-ai/sdk';

const env = k => (process.env[k] || '').trim();
const MODEL = 'claude-opus-5-5';
const LIMIT_PER_HOUR = +env('LIMIT_PER_HOUR') || 20;     // Opus requests per visitor (IP) per hour
const DAILY_LIMIT = +env('DAILY_LIMIT') || 150;          // Opus requests per server instance per day
const TOOL_LIMIT_PER_HOUR = +env('TOOL_LIMIT_PER_HOUR') || 400;
const PARALLEL_URL = env('PARALLEL_API_URL') || 'https://api.parallel.ai/v1/search';
const AV_URL = env('ALPHA_VANTAGE_URL') || 'https://www.alphavantage.co/query';
// The page only ever sends these four kinds of prompt; anything else is refused so the endpoint
// can't be used as a free general-purpose chatbot.
const PROMPTS = ['You are a disciplined swing trader', 'You are a careful equity research assistant', "You are the trader's AI analyst", 'Translate each string in the JSON array below'];
const AV_TOOLS = new Set(['TIME_SERIES_DAILY', 'TIME_SERIES_WEEKLY_ADJUSTED', 'DIGITAL_CURRENCY_DAILY', 'FX_DAILY', 'FX_WEEKLY', 'SYMBOL_SEARCH']);
const FETCH_HOSTS = new Set(['query1.finance.yahoo.com', 'query2.finance.yahoo.com']);

let client = null;
const anthropic = () => (client ||= new Anthropic());

class SiteError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }

/* ---------- helpers ---------- */
// Visitor IP for the per-hour limit. Vercel sets x-real-ip itself; behind another proxy (Render, Railway, Fly)
// set TRUST_PROXY=1 and the last x-forwarded-for hop (added by that proxy) is used. Otherwise the socket address.
const ipOf = req => {
  const h = req.headers, xff = String(h['x-forwarded-for'] || '').split(',').map(x => x.trim()).filter(Boolean);
  if (process.env.VERCEL) return String(h['x-real-ip'] || xff[0] || req.socket?.remoteAddress || 'unknown');
  if (process.env.TRUST_PROXY === '1' && xff.length) return xff[xff.length - 1];
  return req.socket?.remoteAddress || 'unknown';
};
const readBody = async req => {
  if (req.body && typeof req.body === 'object') return req.body;            // already parsed (Vercel)
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 4e6) throw new SiteError(413, 'too_big', 'The request is too large.'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new SiteError(400, 'bad_request', 'The request could not be read.'); }
};
const sendJSON = (res, status, obj) => { res.statusCode = status; res.setHeader('content-type', 'application/json; charset=utf-8'); res.setHeader('cache-control', 'no-store'); res.end(JSON.stringify(obj)); };
const fail = (res, e) => {
  const se = e instanceof SiteError ? e : new SiteError(500, 'site_error', (e && e.message) || 'Something went wrong on the server.');
  if (!(e instanceof SiteError)) console.error(e);
  sendJSON(res, se.status, { error: { code: se.code, message: se.message } });
};
const checkAccess = req => {
  const code = env('ACCESS_CODE');
  if (code && String(req.headers['x-access-code'] || '') !== code) throw new SiteError(401, 'access_code', 'This site needs an access code. Type it in the box at the top of the page.');
};
const hits = new Map();
let day = { d: '', n: 0 };
const limit = (key, perHour) => {
  const now = Date.now(), a = (hits.get(key) || []).filter(t => now - t < 3600e3);
  if (a.length >= perHour) throw new SiteError(429, 'site_limit', `You reached this site's limit of ${perHour} AI requests per hour. Try again later.`);
  a.push(now); hits.set(key, a);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some(t => now - t < 3600e3)) hits.delete(k);
};
const dailyCap = () => {
  const d = new Date().toISOString().slice(0, 10); if (day.d !== d) day = { d, n: 0 };
  if (day.n >= DAILY_LIMIT) throw new SiteError(429, 'site_limit', "This site reached today's AI limit. Try again tomorrow.");
  day.n++;
};
const cache = new Map();
const cached = async (key, ms, fn) => {
  const hit = cache.get(key); if (hit && Date.now() - hit.t < ms) return hit.v;
  const v = await fn(); cache.set(key, { t: Date.now(), v });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return v;
};
const withTimeout = (ms) => AbortSignal.timeout(ms);

/* ---------- GET /api/config ---------- */
export const handleConfig = (req, res) => sendJSON(res, 200, {
  claude: !!env('ANTHROPIC_API_KEY'), av: !!env('ALPHA_VANTAGE_API_KEY'), search: !!env('PARALLEL_API_KEY'), accessCode: !!env('ACCESS_CODE'), limitPerHour: LIMIT_PER_HOUR
});

/* ---------- POST /api/tool ---------- */
const alphaVantage = async (tool, input) => {
  const key = env('ALPHA_VANTAGE_API_KEY');
  if (!key) throw new SiteError(400, 'server_not_connected', 'Alpha Vantage is not set up on this site.');
  if (!AV_TOOLS.has(tool)) throw new SiteError(400, 'bad_request', 'Unknown price request.');
  const q = new URLSearchParams({ function: tool }); for (const [k, v] of Object.entries(input || {})) if (/^[a-z_]+$/.test(k) && v != null) q.set(k, String(v).slice(0, 40)); q.set('apikey', key);
  const url = `${AV_URL}?${q}`;
  return cached(url.replace(key, ''), 30 * 60e3, async () => {
    const r = await fetch(url, { signal: withTimeout(25000) });
    const text = await r.text();
    if (input && input.datatype === 'csv' && !/^\s*[{[]/.test(text)) return { result: text };
    try { return JSON.parse(text); } catch { return { result: text }; }
  });
};
const webFetch = async input => {
  const urls = (Array.isArray(input && input.urls) ? input.urls : []).slice(0, 4);
  const results = [], errors = [];
  await Promise.all(urls.map(async u => {
    let url; try { url = new URL(u); } catch { errors.push({ url: u, error: 'bad url' }); return; }
    if (url.protocol !== 'https:' || !FETCH_HOSTS.has(url.hostname)) { errors.push({ url: u, error: 'This site only fetches finance data.' }); return; }
    try {
      const out = await cached(url.href, 2 * 60e3, async () => {
        const r = await fetch(url.href, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; AITrader/1.0)', accept: 'application/json,text/plain,*/*' }, signal: withTimeout(20000) });
        return { status: r.status, text: await r.text() };
      });
      if (out.status >= 400) errors.push({ url: u, http_status_code: out.status });
      else results.push({ url: u, full_content: out.text });
    } catch (e) { errors.push({ url: u, error: String(e && e.message || e) }); }
  }));
  return { results, errors };
};
const webSearch = async input => {
  const key = env('PARALLEL_API_KEY');
  if (!key) return { results: [], note: 'no_search_key' };
  const search_queries = (Array.isArray(input && input.search_queries) ? input.search_queries : []).map(s => String(s).slice(0, 200)).filter(Boolean).slice(0, 5);
  if (!search_queries.length) throw new SiteError(400, 'bad_request', 'No search terms.');
  const body = { objective: String((input && input.objective) || '').slice(0, 2000) || undefined, search_queries, mode: 'basic', client_model: MODEL };
  return cached(JSON.stringify(body), 15 * 60e3, async () => {
    const r = await fetch(PARALLEL_URL, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key }, body: JSON.stringify(body), signal: withTimeout(30000) });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new SiteError(502, 'ps_error', (j && j.error && j.error.message) || `Search failed (${r.status}).`);
    return { results: (j && j.results) || [] };
  });
};
export const handleTool = async (req, res) => {
  try {
    if (req.method !== 'POST') throw new SiteError(405, 'bad_request', 'Use POST.');
    checkAccess(req); limit('tool:' + ipOf(req), TOOL_LIMIT_PER_HOUR);
    const { server, tool, input } = await readBody(req);
    let out;
    if (server === 'Alpha Vantage MCP Server') out = await alphaVantage(tool, input);
    else if (server === 'Parallel Search' && tool === 'web_fetch') out = await webFetch(input);
    else if (server === 'Parallel Search' && tool === 'web_search') out = await webSearch(input);
    else throw new SiteError(400, 'bad_request', 'Unknown tool.');
    sendJSON(res, 200, out);
  } catch (e) { fail(res, e); }
};

/* ---------- POST /api/claude (streams NDJSON lines) ---------- */
const claudeError = e => {
  if (e instanceof SiteError) return e;
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return new SiteError(502, 'site_key', "This site's Claude API key is missing or not working. The site owner needs to check it.");
  if (e instanceof Anthropic.RateLimitError) return new SiteError(429, 'rate_limited', 'Claude is busy right now. Wait a minute and try again.');
  if (e instanceof Anthropic.APIError && e.status === 529) return new SiteError(503, 'rate_limited', 'Claude is busy right now. Wait a minute and try again.');
  if (e instanceof Anthropic.APIError && /credit balance/i.test(e.message || '')) return new SiteError(502, 'site_credit', "This site's Anthropic account is out of credit. The site owner needs to add credit.");
  if (e instanceof Anthropic.APIUserAbortError || (e && e.name === 'AbortError')) return new SiteError(499, 'cancelled', 'Stopped');
  console.error(e);
  return new SiteError(502, 'site_error', (e && e.message) || 'Claude could not answer.');
};
export const handleClaude = async (req, res) => {
  let started = false;
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const line = o => res.write(JSON.stringify(o) + '\n');
  try {
    if (req.method !== 'POST') throw new SiteError(405, 'bad_request', 'Use POST.');
    checkAccess(req);
    if (!env('ANTHROPIC_API_KEY')) throw new SiteError(503, 'site_key', "This site's Claude API key is missing or not working. The site owner needs to check it.");
    const { prompt, images, effort } = await readBody(req);
    if (typeof prompt !== 'string' || !PROMPTS.some(p => prompt.startsWith(p))) throw new SiteError(400, 'bad_request', 'This request is not one the site makes.');
    if (prompt.length > 150000) throw new SiteError(413, 'too_big', 'The request is too large.');
    const imgs = (Array.isArray(images) ? images : []).slice(0, 2).filter(d => typeof d === 'string' && d.length < 2e6 && /^[A-Za-z0-9+/=]+$/.test(d.slice(0, 200)));
    limit('claude:' + ipOf(req), LIMIT_PER_HOUR); dailyCap();
    const stream = anthropic().beta.messages.stream({
      model: MODEL,
      max_tokens: 32000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',                       // if Opus declines for policy reasons, Anthropic's recommended model answers instead
      output_config: { effort: ['low', 'medium', 'high'].includes(effort) ? effort : 'high' },
      messages: [{ role: 'user', content: [...imgs.map(data => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } })), { type: 'text', text: prompt }] }]
    }, { signal: ac.signal });
    res.statusCode = 200; res.setHeader('content-type', 'application/x-ndjson; charset=utf-8'); res.setHeader('cache-control', 'no-store'); res.setHeader('x-accel-buffering', 'no');
    started = true;
    let text = '';
    for await (const ev of stream) {
      if (ev.type === 'content_block_start' && ev.content_block.type === 'fallback') { text = ''; line({ reset: true }); }
      else if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') { text += ev.delta.text; line({ d: ev.delta.text }); }
    }
    const msg = await stream.finalMessage();
    if (msg.stop_reason === 'refusal') throw new SiteError(422, 'refusal', 'Claude declined to answer this request.');
    line({ done: true, text, model: msg.model, stop: msg.stop_reason });
    res.end();
  } catch (e) {
    const se = claudeError(e);
    if (se.code === 'cancelled' && res.destroyed) return;
    if (started) { try { line({ error: { code: se.code, message: se.message } }); res.end(); } catch {} }
    else sendJSON(res, se.status, { error: { code: se.code, message: se.message } });
  }
};
