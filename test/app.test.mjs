// End-to-end tests with simulated Microsoft, Google and Azure OpenAI services.
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';

const env = {
  SESSION_SECRET: 'test-secret-'.padEnd(48, 'x'),
  BASE_URL: 'http://localhost:3999',
  MS_CLIENT_ID: 'ms-client', MS_CLIENT_SECRET: 'ms-secret',
  GOOGLE_CLIENT_ID: 'g-client', GOOGLE_CLIENT_SECRET: 'g-secret',
  AZURE_OPENAI_ENDPOINT: 'https://spark-test.openai.azure.com/',
  AZURE_OPENAI_API_KEY: 'azure-key', AZURE_OPENAI_DEPLOYMENT: 'spark-model',
  COMPANY_NAME: 'Spark & Co', CONTACT_EMAIL: 'hello@example.com',
};

const { createApp } = await import('../server.js');
const { seal, open, initKey } = await import('../lib/crypto.js');
const { dayRange } = await import('../lib/time.js');
const { normalize } = await import('../lib/ai.js');

const app = createApp(env);
const server = app.listen(0);
const port = server.address().port;
const local = `http://127.0.0.1:${port}`;
test.after(() => server.close());

// ---- simulated outside services ----
const realFetch = globalThis.fetch;
const calls = [];
const fakeJwt = (claims) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`;
let msRefreshMode = 'ok';
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.startsWith(local)) return realFetch(url, init);
  calls.push({ url: u, init });
  const body = String(init.body || '');
  if (u.includes('login.microsoftonline.com') && u.endsWith('/token')) {
    if (body.includes('grant_type=authorization_code')) return json({ refresh_token: 'ms-rt-1', access_token: 'ms-at', id_token: fakeJwt({ name: 'Jeon Kim', preferred_username: 'jeon@contoso.com' }) });
    if (msRefreshMode === 'expired') return json({ error: 'invalid_grant', error_description: 'expired' }, 400);
    return json({ access_token: 'ms-at-2', refresh_token: 'ms-rt-2' });
  }
  if (u === 'https://oauth2.googleapis.com/token') {
    if (body.includes('grant_type=authorization_code')) return json({ refresh_token: 'g-rt-1', access_token: 'g-at', id_token: fakeJwt({ name: 'Jeon Kim', email: 'jeon@gmail.com' }) });
    return json({ access_token: 'g-at-2' });
  }
  if (u.startsWith('https://oauth2.googleapis.com/revoke')) return new Response('', { status: 200 });
  if (u.startsWith('https://graph.microsoft.com/v1.0/me/messages')) {
    return json({ value: [{ subject: 'Supplier contract', from: { emailAddress: { name: 'Mina Park', address: 'mina@contoso.com' } }, receivedDateTime: new Date().toISOString(), bodyPreview: 'Please sign by 5 PM today.', isRead: false, flag: { flagStatus: 'flagged' }, importance: 'high', inferenceClassification: 'focused' }] });
  }
  if (u.startsWith('https://graph.microsoft.com/v1.0/me/calendarView')) {
    const s = new Date(Date.now() + 3600e3).toISOString().replace('Z', '');
    const e = new Date(Date.now() + 7200e3).toISOString().replace('Z', '');
    return json({ value: [{ subject: 'Budget review', start: { dateTime: s, timeZone: 'UTC' }, end: { dateTime: e, timeZone: 'UTC' }, location: { displayName: 'Room 4B' }, isAllDay: false, isCancelled: false }] });
  }
  if (u.startsWith('https://graph.microsoft.com/v1.0/me/chats')) {
    return json({ value: [{ topic: null, chatType: 'oneOnOne', lastMessagePreview: { createdDateTime: new Date().toISOString(), isDeleted: false, from: { user: { displayName: 'Daniel Choi' } }, body: { content: '<p>Site visit moved to <b>Friday</b>?</p>' } } }] });
  }
  if (u.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages?')) return json({ messages: [{ id: 'm1' }] });
  if (u.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages/m1')) {
    return json({ id: 'm1', snippet: 'Your Jeju room is held until Wednesday.', internalDate: String(Date.now()), labelIds: ['UNREAD', 'INBOX'], payload: { headers: [{ name: 'From', value: '"Harbourview Hotel" <stay@hotel.example>' }, { name: 'Subject', value: 'Reservation on hold' }] } });
  }
  if (u.startsWith('https://www.googleapis.com/calendar/v3/calendars/primary/events')) {
    return json({ items: [{ summary: 'Dinner with the Kims', start: { dateTime: new Date(Date.now() + 5 * 3600e3).toISOString() }, end: { dateTime: new Date(Date.now() + 7 * 3600e3).toISOString() }, location: 'Hannam-dong' }] });
  }
  if (u === 'https://spark-test.openai.azure.com/openai/v1/chat/completions') {
    const req = JSON.parse(body);
    if (req.response_format?.type === 'json_object') {
      return json({ choices: [{ message: { content: JSON.stringify({
        headline: 'Sign the supplier contract before five.',
        spoken: 'Mina needs your signature by 5 PM.',
        stats: { mail: 1, meetings: 1, chat: 1 },
        priorities: [{ title: 'Sign the contract', why: 'Mina asked; due 5 PM', when: 'Today', level: 'high' }],
        schedule: [{ time: '10:30', end: '11:30', title: 'Budget review', where: 'Room 4B' }],
        mail: [{ from: 'Mina Park', gist: 'Signature needed by 5 PM' }],
        chat: [{ from: 'Daniel Choi', gist: 'Confirm Friday site visit' }],
        notes: [],
      }) } }] });
    }
    return json({ choices: [{ message: { content: 'Mina Park is waiting on your signature.' } }] });
  }
  return json({ error: 'unexpected ' + u }, 500);
};

// ---- helpers ----
function cookiesFrom(res, jar = {}) {
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(';');
    const i = pair.indexOf('=');
    const k = pair.slice(0, i), v = pair.slice(i + 1);
    if (v) jar[k] = v; else delete jar[k];
  }
  return jar;
}
const cookieHeader = (jar) => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
const post = (path, body, jar, origin = env.BASE_URL) => realFetch(local + path, {
  method: 'POST', redirect: 'manual',
  headers: { 'content-type': 'application/json', cookie: cookieHeader(jar), origin },
  body: JSON.stringify(body),
});
async function signIn(provider, jar) {
  const start = await realFetch(`${local}/auth/${provider}`, { redirect: 'manual' });
  assert.equal(start.status, 302);
  const loc = new URL(start.headers.get('location'));
  cookiesFrom(start, jar);
  const cb = await realFetch(`${local}/auth/${provider}/callback?code=abc&state=${loc.searchParams.get('state')}`, { redirect: 'manual', headers: { cookie: cookieHeader(jar) } });
  cookiesFrom(cb, jar);
  return { start, loc, cb };
}

// ---- tests ----
test('encryption round-trips and rejects tampering', () => {
  initKey(env.SESSION_SECRET);
  const sealed = seal({ rt: 'abc' });
  assert.deepEqual(open(sealed), { rt: 'abc' });
  assert.equal(open(sealed.slice(0, -2) + 'AA'), null);
  assert.equal(open(seal({ exp: Date.now() - 1 })), null);
});

test('day range follows the user time zone', () => {
  const r = dayRange('Asia/Seoul', new Date('2026-12-14T03:00:00Z'));
  assert.equal(r.start.toISOString(), '2026-12-13T15:00:00.000Z');
  assert.equal(r.end.toISOString(), '2026-12-14T15:00:00.000Z');
});

test('AI output is cleaned and clamped', () => {
  const n = normalize({ headline: 'x'.repeat(500), priorities: [{ title: 'A', level: 'weird' }, { title: '' }], stats: { mail: -3 } });
  assert.equal(n.headline.length, 140);
  assert.equal(n.priorities.length, 1);
  assert.equal(n.priorities[0].level, 'low');
  assert.equal(n.stats.mail, null);
});

test('home page and account status load', async () => {
  const home = await realFetch(local + '/');
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /Spark/);
  assert.match(home.headers.get('content-security-policy'), /script-src 'self'/);
  const me = await (await realFetch(local + '/api/me')).json();
  assert.equal(me.accounts.microsoft.available, true);
  assert.equal(me.accounts.microsoft.connected, false);
  assert.equal(me.ai, true);
});

test('summary needs a connected account', async () => {
  const r = await post('/api/brief', { tz: 'Asia/Seoul' }, {});
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error, 'no_accounts');
});

test('Microsoft sign-in uses PKCE and read-only scopes', async () => {
  const jar = {};
  const { loc, cb } = await signIn('microsoft', jar);
  assert.equal(loc.host, 'login.microsoftonline.com');
  assert.equal(loc.searchParams.get('code_challenge_method'), 'S256');
  assert.match(loc.searchParams.get('scope'), /Mail\.Read Calendars\.Read Chat\.Read/);
  assert.doesNotMatch(loc.searchParams.get('scope'), /Write|Send/);
  assert.equal(cb.headers.get('location'), '/?connected=microsoft#sources');
  assert.ok(jar['spark_microsoft.0']);
  const me = await (await realFetch(local + '/api/me', { headers: { cookie: cookieHeader(jar) } })).json();
  assert.equal(me.accounts.microsoft.connected, true);
  assert.equal(me.accounts.microsoft.email, 'jeon@contoso.com');
});

test('callback with a wrong state is refused', async () => {
  const jar = {};
  const start = await realFetch(`${local}/auth/microsoft`, { redirect: 'manual' });
  cookiesFrom(start, jar);
  const cb = await realFetch(`${local}/auth/microsoft/callback?code=abc&state=wrong`, { redirect: 'manual', headers: { cookie: cookieHeader(jar) } });
  assert.equal(cb.headers.get('location'), '/?auth_error=microsoft#sources');
});

test('Start my day reads Microsoft and Google and returns a summary', async () => {
  const jar = {};
  await signIn('microsoft', jar);
  await signIn('google', jar);
  calls.length = 0;
  const r = await post('/api/brief', { tz: 'Asia/Seoul', lang: 'en', name: 'Jeon', sources: ['microsoft', 'google'] }, jar);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.brief.headline, 'Sign the supplier contract before five.');
  assert.equal(j.brief.priorities[0].level, 'high');
  const ai = calls.find((c) => c.url.includes('/openai/v1/chat/completions'));
  assert.equal(ai.init.headers['api-key'], 'azure-key');
  const sent = JSON.parse(ai.init.body);
  assert.equal(sent.model, 'spark-model');
  const prompt = sent.messages.map((m) => m.content).join('\n');
  for (const s of ['Mina Park', 'Budget review', 'Daniel Choi', 'Harbourview Hotel', 'Dinner with the Kims']) assert.match(prompt, new RegExp(s));
  assert.doesNotMatch(prompt, /<p>|<b>/, 'chat HTML is stripped');
  assert.ok(calls.some((c) => c.url.includes('gmail.googleapis.com')));
  assert.ok(r.headers.getSetCookie().some((c) => c.startsWith('spark_microsoft.0=v1.')), 'rotated Microsoft token is saved');
});

test('requests from another site are blocked', async () => {
  const jar = {};
  await signIn('microsoft', jar);
  const r = await post('/api/brief', { tz: 'UTC' }, jar, 'https://evil.example');
  assert.equal(r.status, 403);
});

test('an expired Microsoft sign-in is cleared', async () => {
  const jar = {};
  await signIn('microsoft', jar);
  msRefreshMode = 'expired';
  const r = await post('/api/brief', { tz: 'UTC', sources: ['microsoft'] }, jar);
  msRefreshMode = 'ok';
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.accounts.microsoft.connected, false);
  assert.ok(j.brief.notes.some((n) => /sign in again/.test(n)));
});

test('Ask returns a short answer', async () => {
  const jar = {};
  await signIn('microsoft', jar);
  const r = await post('/api/ask', { question: 'Who needs a reply?', history: [], brief: { headline: 'x' }, tz: 'UTC', sources: ['microsoft'] }, jar);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).answer, 'Mina Park is waiting on your signature.');
});

test('disconnecting Google revokes access and clears the cookie', async () => {
  const jar = {};
  await signIn('google', jar);
  calls.length = 0;
  const r = await post('/auth/google/disconnect', {}, jar);
  assert.equal(r.status, 200);
  assert.ok(calls.some((c) => c.url.startsWith('https://oauth2.googleapis.com/revoke')));
  assert.ok(r.headers.getSetCookie().some((c) => c.startsWith('spark_google.0=;')));
  assert.equal((await r.json()).accounts.google.connected, false);
});

test('privacy and terms pages are filled in', async () => {
  for (const p of ['/privacy', '/terms']) {
    const html = await (await realFetch(local + p)).text();
    assert.doesNotMatch(html, /\{\{/);
    assert.match(html, /hello@example\.com/);
  }
  const raw = await realFetch(local + '/privacy.html', { redirect: 'manual' });
  assert.equal(raw.status, 301);
});
