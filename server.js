// Spark & Co web server.
// Serves the site, handles Microsoft and Google sign-in, reads each person's
// data on request and asks Azure OpenAI for a summary. There is no database:
// sign-in lives in an encrypted cookie in the person's own browser.
import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { initKey, randomToken, pkceChallenge } from './lib/crypto.js';
import { getSecure, setSecure, clearSecure } from './lib/cookies.js';
import { providers, authorizeUrl, exchangeCode, refreshToken, idClaims, revoke } from './lib/providers.js';
import { readMicrosoft } from './lib/microsoft.js';
import { readGoogle } from './lib/google.js';
import { aiConfig, writeSummary, answerQuestion } from './lib/ai.js';
import { validTz, dayRange } from './lib/time.js';
import { allow } from './lib/limits.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ACCOUNT_MAX_AGE = 60 * 60 * 24 * 90; // 90 days
const cookieName = (id) => `spark_${id}`;

export function createApp(env = process.env) {
  let secret = env.SESSION_SECRET;
  if (!secret || secret.length < 32) {
    console.warn('[spark] SESSION_SECRET is missing or short; using a temporary one. People will be signed out when the server restarts.');
    secret = randomToken(48);
  }
  initKey(secret);
  const port = Number(env.PORT) || 3000;
  // On Render, RENDER_EXTERNAL_URL is set automatically to the site's address.
  const BASE = String(env.BASE_URL || env.RENDER_EXTERNAL_URL || `http://localhost:${port}`).replace(/\/+$/, '');
  const ORIGIN = new URL(BASE).origin;
  const SECURE = BASE.startsWith('https://');
  const PROV = providers(env);
  const AI = aiConfig(env);
  const COMPANY = env.COMPANY_NAME || 'Spark & Co';
  const CONTACT = env.CONTACT_EMAIL || '';
  // On Hugging Face Spaces the site is also shown inside huggingface.co, so allow that frame.
  const FRAMERS = env.SPACE_ID ? ["'self'", 'https://huggingface.co'] : ["'none'"];

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        formAction: ["'self'", 'https://login.microsoftonline.com', 'https://accounts.google.com'],
        frameAncestors: FRAMERS,
        baseUri: ["'self'"],
        objectSrc: ["'none'"],
        upgradeInsecureRequests: SECURE ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    frameguard: env.SPACE_ID ? false : { action: 'deny' },
  }));
  app.use(express.json({ limit: '200kb' }));

  const sameOrigin = (req, res, next) => {
    const origin = req.get('origin');
    if (origin && origin !== ORIGIN) return res.status(403).json({ error: 'bad_origin', message: 'Request blocked.' });
    next();
  };
  const limited = (name, max) => (req, res, next) => {
    if (!allow(`${name}:${req.ip}`, max, 60 * 60 * 1000)) {
      return res.status(429).json({ error: 'rate_limited', message: 'Too many requests. Try again later.' });
    }
    next();
  };
  const fail = (res, status, error, message) => res.status(status).json({ error, message });

  function accountsFor(req) {
    const out = {};
    for (const p of Object.values(PROV)) {
      const c = p.enabled ? getSecure(req, cookieName(p.id)) : null;
      out[p.id] = { available: p.enabled, connected: Boolean(c), name: c?.name || '', email: c?.email || '' };
    }
    return out;
  }

  // ----- sign-in -----
  app.get('/auth/:provider', (req, res) => {
    const p = PROV[req.params.provider];
    if (!p || !p.enabled) return res.status(404).send('This sign-in is not set up.');
    const state = randomToken(24);
    const verifier = randomToken(48);
    setSecure(res, 'spark_oauth', { p: p.id, state, verifier, exp: Date.now() + 10 * 60 * 1000 }, { maxAgeSec: 600, secure: SECURE });
    res.redirect(authorizeUrl(p, { redirectUri: `${BASE}/auth/${p.id}/callback`, state, challenge: pkceChallenge(verifier) }));
  });

  app.get('/auth/:provider/callback', async (req, res) => {
    const p = PROV[req.params.provider];
    const pending = getSecure(req, 'spark_oauth');
    clearSecure(res, 'spark_oauth', { secure: SECURE });
    if (!p || !p.enabled) return res.redirect('/');
    const back = (q) => res.redirect(`/?${q}=${p.id}#sources`);
    if (req.query.error || !req.query.code) return back('auth_error');
    if (!pending || pending.p !== p.id || pending.state !== req.query.state) return back('auth_error');
    try {
      const tokens = await exchangeCode(p, { code: String(req.query.code), redirectUri: `${BASE}/auth/${p.id}/callback`, verifier: pending.verifier });
      if (!tokens.refresh_token) return back('auth_error');
      const claims = idClaims(tokens.id_token);
      setSecure(res, cookieName(p.id), {
        rt: tokens.refresh_token,
        name: claims.name || '',
        email: claims.email || claims.preferred_username || '',
      }, { maxAgeSec: ACCOUNT_MAX_AGE, secure: SECURE });
      back('connected');
    } catch (e) {
      console.error(`[auth] ${p.id} sign-in failed:`, e.code || e.message);
      back('auth_error');
    }
  });

  app.post('/auth/:provider/disconnect', sameOrigin, async (req, res) => {
    const p = PROV[req.params.provider];
    if (!p) return fail(res, 404, 'unknown_provider', 'Unknown account type.');
    const c = getSecure(req, cookieName(p.id));
    clearSecure(res, cookieName(p.id), { secure: SECURE });
    if (c?.rt) await revoke(p, c.rt);
    res.json({ ok: true, accounts: { ...accountsFor(req), [p.id]: { available: p.enabled, connected: false, name: '', email: '' } } });
  });

  // ----- API -----
  app.get('/api/me', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ accounts: accountsFor(req), ai: AI.enabled });
  });

  // Swap the stored refresh token for a short-lived access token.
  async function accessToken(req, res, id) {
    const p = PROV[id];
    const c = p.enabled ? getSecure(req, cookieName(id)) : null;
    if (!c) return { missing: true };
    try {
      const t = await refreshToken(p, c.rt);
      if (t.refresh_token && t.refresh_token !== c.rt) {
        setSecure(res, cookieName(id), { ...c, rt: t.refresh_token }, { maxAgeSec: ACCOUNT_MAX_AGE, secure: SECURE });
      }
      return { token: t.access_token, account: c };
    } catch (e) {
      if (e.status === 400 || e.status === 401) {
        clearSecure(res, cookieName(id), { secure: SECURE });
        return { expired: true };
      }
      throw e;
    }
  }

  async function gather(req, res, { sources, tz, wide }) {
    const now = new Date();
    const today = dayRange(tz, now);
    const calRange = wide ? dayRange(tz, now, 0, 7) : today;
    const since = new Date(now.getTime() - (wide ? 3 : 1) * 24 * 60 * 60 * 1000);
    const data = { mail: [], events: [], chats: [], notes: [] };
    const expired = [];
    await Promise.all(sources.map(async (id) => {
      const a = await accessToken(req, res, id);
      if (a.missing) return;
      if (a.expired) { expired.push(id); data.notes.push(`${PROV[id].name} needs you to sign in again.`); return; }
      const part = id === 'microsoft'
        ? await readMicrosoft(a.token, { tz, mailSince: since, calStart: calRange.start, calEnd: calRange.end, chatSince: since, myName: a.account.name })
        : await readGoogle(a.token, { tz, mailDays: wide ? 3 : 1, calStart: calRange.start, calEnd: calRange.end });
      data.mail.push(...part.mail);
      data.events.push(...part.events);
      data.chats.push(...(part.chats || []));
      data.notes.push(...part.notes);
    }));
    return { data, expired };
  }

  function readRequest(req) {
    const b = req.body || {};
    const accounts = accountsFor(req);
    const wanted = Array.isArray(b.sources) ? b.sources : Object.keys(PROV);
    return {
      sources: wanted.filter((id) => accounts[id]?.connected),
      tz: validTz(String(b.tz || 'UTC')),
      lang: b.lang === 'ko' ? 'ko' : 'en',
      name: String(b.name || '').slice(0, 40),
    };
  }

  function aiFailure(res, e) {
    if (e.name === 'AbortError') return fail(res, 504, 'timeout', 'That took too long. Try again.');
    if (e.code === 'ai_filtered') return fail(res, 422, 'ai_filtered', 'The AI service declined part of this content.');
    if (e.code === 'ai_busy') return fail(res, 429, 'ai_busy', 'The AI service is busy. Try again shortly.');
    console.error('[ai]', e.status || '', e.message);
    return fail(res, 502, 'ai_error', 'Could not reach the AI service. Try again.');
  }

  app.post('/api/brief', sameOrigin, limited('brief', 30), async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const r = readRequest(req);
    if (!r.sources.length) return fail(res, 401, 'no_accounts', 'Connect an account first.');
    if (!AI.enabled) return fail(res, 503, 'ai_not_configured', 'The AI service is not set up yet.');
    try {
      const { data } = await gather(req, res, { ...r, wide: false });
      const summary = await writeSummary(AI, data, { ...r, signal: AbortSignal.timeout(90000) });
      res.json({ brief: summary, accounts: accountsAfter(req, res) });
    } catch (e) {
      aiFailure(res, e);
    }
  });

  app.post('/api/ask', sameOrigin, limited('ask', 120), async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const r = readRequest(req);
    const question = String(req.body?.question || '').trim();
    if (!question) return fail(res, 400, 'empty', 'Ask a question.');
    if (!r.sources.length) return fail(res, 401, 'no_accounts', 'Connect an account first.');
    if (!AI.enabled) return fail(res, 503, 'ai_not_configured', 'The AI service is not set up yet.');
    try {
      const { data } = await gather(req, res, { ...r, wide: true });
      const answer = await answerQuestion(AI, data, { ...r, signal: AbortSignal.timeout(60000) }, {
        question,
        history: Array.isArray(req.body?.history) ? req.body.history : [],
        summary: req.body?.brief,
      });
      res.json({ answer, accounts: accountsAfter(req, res) });
    } catch (e) {
      aiFailure(res, e);
    }
  });

  // Account status after this request (cookies cleared during it count as gone).
  function accountsAfter(req, res) {
    const a = accountsFor(req);
    const set = [].concat(res.getHeader('Set-Cookie') || []);
    for (const id of Object.keys(a)) {
      if (set.some((c) => c.startsWith(`${cookieName(id)}.0=;`))) a[id] = { ...a[id], connected: false, name: '', email: '' };
    }
    return a;
  }

  // ----- pages -----
  const page = (file) => async (req, res) => {
    const html = (await readFile(path.join(DIR, 'public', file), 'utf8'))
      .replaceAll('{{COMPANY}}', escapeHtml(COMPANY))
      .replaceAll('{{CONTACT}}', CONTACT ? `<a href="mailto:${escapeHtml(CONTACT)}">${escapeHtml(CONTACT)}</a>` : 'the contact address on our website')
      .replaceAll('{{BASE}}', escapeHtml(BASE));
    res.type('html').send(html);
  };
  app.get(['/privacy.html', '/terms.html'], (req, res) => res.redirect(301, req.path.replace('.html', '')));
  app.get('/privacy', page('privacy.html'));
  app.get('/terms', page('terms.html'));
  app.get('/healthz', (req, res) => res.json({ ok: true }));
  app.use(express.static(path.join(DIR, 'public'), {
    index: 'index.html',
    setHeaders: (res, file) => { if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache'); },
  }));
  app.use((req, res) => res.status(404).sendFile(path.join(DIR, 'public', 'index.html')));

  app.locals.config = { BASE, SECURE, providers: Object.fromEntries(Object.values(PROV).map((p) => [p.id, p.enabled])), ai: AI.enabled };
  return app;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = createApp();
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, () => {
    const c = app.locals.config;
    console.log(`Spark & Co is running at ${c.BASE}`);
    console.log(`  Microsoft sign-in: ${c.providers.microsoft ? 'ready' : 'not set up'}`);
    console.log(`  Google sign-in:    ${c.providers.google ? 'ready' : 'not set up'}`);
    console.log(`  Azure OpenAI:      ${c.ai ? 'ready' : 'not set up'}`);
  });
}
