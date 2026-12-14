/* Spark & Co front end. Talks only to this site's own server. */
(() => {
'use strict';
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem('spark.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('spark.' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};
const prefs = {
  name: store.get('name', ''), lang: store.get('lang', 'en'), voice: store.get('voice', ''),
  rate: Number(store.get('rate', 1)) || 1, auto: store.get('auto', true), autoBrief: store.get('autoBrief', true),
};
const tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } })();

const SOURCES = [
  { id: 'microsoft', name: 'Microsoft 365', short: 'Microsoft', covers: 'Outlook · Calendar · Teams' },
  { id: 'google', name: 'Google', short: 'Google', covers: 'Gmail · Calendar' },
];
const S = {};
const incl = store.get('include', {});
for (const s of SOURCES) S[s.id] = { state: 'checking', include: incl[s.id] !== false, name: '', email: '' };

const framed = (() => { try { return window.self !== window.top; } catch { return true; } })();
let brief = null, busy = false, ctl = null, chat = [], menuOpen = false, aboutOpen = false, aiReady = true;

/* ---------- server calls ---------- */
async function api(path, body, signal) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
    signal,
  });
  let json = {};
  try { json = await res.json(); } catch { /* empty */ }
  if (!res.ok) {
    const err = new Error(json.message || `HTTP ${res.status}`);
    err.status = res.status; err.code = json.error;
    throw err;
  }
  return json;
}

/* ---------- smooth scroll ---------- */
let lenis = null;
if (window.Lenis && !reduce) {
  try {
    lenis = new window.Lenis({ duration: 1.3, easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)), smoothWheel: true });
    const raf = (t) => { lenis.raf(t); requestAnimationFrame(raf); };
    requestAnimationFrame(raf);
  } catch { lenis = null; }
}
function go(sel) {
  const el = typeof sel === 'string' ? document.querySelector(sel) : sel;
  if (!el) return;
  if (lenis) lenis.scrollTo(el, { offset: el.id === 'top' ? 0 : -90 });
  else el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth' });
}
function syncHold() {
  const hold = menuOpen || aboutOpen || !$('#sheet').hidden;
  if (lenis) hold ? lenis.stop() : lenis.start();
  else document.documentElement.style.overflow = hold ? 'hidden' : '';
}

/* ---------- reveals ---------- */
function split(el) {
  let i = 0, html = '';
  for (const n of [...el.childNodes]) {
    const isEm = n.nodeType === 1;
    for (const part of (n.textContent || '').split(/(\s+)/)) {
      if (!part) continue;
      if (/^\s+$/.test(part)) { html += ' '; continue; }
      const w = esc(part);
      html += `<span class="w"><span style="--i:${i++}">${isEm ? `<em>${w}</em>` : w}</span></span>`;
    }
  }
  el.innerHTML = html;
  el.classList.add('mask');
}
const io = new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
}, { rootMargin: '0px 0px -8% 0px' });
function watch(root) {
  for (const el of (root || document).querySelectorAll('.rv,.mask:not(#headline),.hair,.pri li,.feed li')) if (!el.classList.contains('in')) io.observe(el);
}
for (const h of document.querySelectorAll('[data-split]')) split(h);

/* ---------- small helpers ---------- */
function setState(text, mode) { $('#state').textContent = text || ''; document.body.classList.toggle('thinking', mode === 'thinking'); }
function help(text) { const h = $('#help'); if (!text) { h.hidden = true; return; } h.textContent = text; h.hidden = false; }
function countTo(el, n) {
  n = Math.max(0, Math.round(Number(n) || 0));
  if (reduce) { el.textContent = n; return; }
  const t0 = performance.now(), from = Number(el.textContent) || 0;
  const step = (t) => { const k = Math.min(1, (t - t0) / 900); el.textContent = Math.round(from + (n - from) * (1 - (1 - k) ** 3)); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
function dateLine() {
  $('#dateL').textContent = new Date().toLocaleDateString('en-US', { weekday: 'long', day: 'numeric', month: 'long' }) + ' — Your personal assistant';
}
dateLine(); setInterval(dateLine, 60000);
const linked = () => SOURCES.filter((s) => S[s.id].state === 'linked');
const active = () => linked().filter((s) => S[s.id].include);
const greetWord = () => { const h = new Date().getHours(); return h < 5 || h >= 18 ? 'evening.' : h < 12 ? 'morning.' : 'afternoon.'; };
const idleLine = () => (linked().length ? 'Press the spark. Your assistant will read your day.' : 'Connect your accounts below, then press the spark.');

/* ---------- accounts ---------- */
function applyAccounts(acc) {
  for (const s of SOURCES) {
    const a = acc?.[s.id];
    if (!a) continue;
    S[s.id].state = !a.available ? 'unavailable' : a.connected ? 'linked' : 'ready';
    S[s.id].name = a.name || '';
    S[s.id].email = a.email || '';
  }
  renderSources();
}
function renderSources() {
  $('#srcs').innerHTML = SOURCES.map((s) => {
    const st = S[s.id];
    const on = st.state === 'linked';
    const label = st.state === 'checking' ? 'Checking' : st.state === 'unavailable' ? 'Not set up yet' : on ? (st.include ? 'In use' : 'Paused') : 'Connect';
    const cls = ['src', on ? 'on' : '', on && !st.include ? 'off' : '', st.state === 'checking' ? 'busy' : ''].filter(Boolean).join(' ');
    const cursor = on ? (st.include ? 'PAUSE' : 'RESUME') : st.state === 'ready' ? 'CONNECT' : '';
    return `<button class="${cls}" data-c="${s.id}" ${cursor ? `data-cursor="${cursor}"` : ''} aria-label="${esc(s.name)}: ${esc(label)}" ${st.state === 'unavailable' ? 'disabled' : ''}><b>${esc(s.name)}</b><span class="ml st"><i></i>${esc(on && st.email ? st.email : label)}</span></button>`;
  }).join('');
  const off = SOURCES.filter((s) => S[s.id].state === 'unavailable');
  $('#warn').textContent = off.length === SOURCES.length ? 'Sign-in is not set up on this server yet' : '';
  $('#warn').hidden = !$('#warn').textContent;
  $('#pips').innerHTML = SOURCES.map((s) => `<i class="${S[s.id].state === 'linked' ? 'on' : ''}"></i>`).join('');
  if (!brief) $('#spoken').textContent = idleLine();
  renderAccList();
}
function renderAccList() {
  const box = $('#accList');
  if (!box) return;
  box.innerHTML = SOURCES.map((s) => {
    const st = S[s.id];
    const right = st.state === 'linked'
      ? `<button type="button" class="lnk danger" data-dc="${s.id}">Disconnect</button>`
      : st.state === 'unavailable' ? '<span class="ml">Not set up</span>'
        : `<a class="lnk" href="/auth/${s.id}">Connect <span aria-hidden="true">→</span></a>`;
    const sub = st.state === 'linked' ? (st.email || st.name || 'Connected') : s.covers;
    return `<div class="it"><span>${esc(s.name)}<small>${esc(sub)}</small></span>${right}</div>`;
  }).join('');
}
async function loadMe() {
  try {
    const j = await api('/api/me');
    aiReady = j.ai !== false;
    applyAccounts(j.accounts);
    maybeAuto();
  } catch {
    for (const s of SOURCES) S[s.id].state = 'unavailable';
    renderSources();
    help('Could not reach the Spark server.');
  }
}
function tapSource(id) {
  const st = S[id];
  if (!st || st.state === 'checking' || st.state === 'unavailable') return;
  if (st.state === 'linked') {
    st.include = !st.include;
    const o = {}; for (const s of SOURCES) o[s.id] = S[s.id].include;
    store.set('include', o);
    renderSources();
    return;
  }
  if (framed) { window.open(`${location.origin}/auth/${id}`, '_blank', 'noopener'); return; }
  st.state = 'checking'; renderSources();
  location.href = `/auth/${id}`;
}
async function disconnect(id) {
  try {
    const j = await api(`/auth/${id}/disconnect`, {});
    applyAccounts(j.accounts);
  } catch { help('Could not disconnect. Try again.'); }
}

/* ---------- render ---------- */
function setHeadline(text) {
  const h = $('#headline');
  const words = String(text || 'You’re all set.').trim().split(/\s+/);
  h.innerHTML = words.map((w, i) => { const x = esc(w); return `<span class="w"><span style="--i:${i}">${i === words.length - 1 && words.length > 1 ? `<em>${x}</em>` : x}</span></span>`; }).join(' ');
  h.classList.add('mask'); h.classList.remove('in'); void h.offsetWidth;
  if (!document.getElementById('pre')) requestAnimationFrame(() => h.classList.add('in'));
}
function render(b) {
  brief = b;
  const none = (t) => `<li><b class="empty"><em>${esc(t)}</em></b></li>`;
  if (!b) {
    const g = greetWord();
    setHeadline(prefs.name ? `Good ${g.replace('.', ',')} ${prefs.name}.` : `Good ${g}`);
    $('#spoken').textContent = idleLine();
    $('#spkB').hidden = true;
    for (const id of ['sMail', 'sMeet', 'sChat']) $('#' + id).textContent = '—';
    $('#pri').innerHTML = '<li><span class="n">—</span><b class="empty"><em>Nothing yet.</em></b><span class="ml"></span><small>Your priorities appear once your assistant has read your day.</small></li>';
    $('#sch').innerHTML = '<article class="ev"><span class="ml">Today</span><span class="tm"><em>—</em></span><div><b>Your day appears here.</b></div></article>';
    $('#mailL').innerHTML = none('Nothing yet.'); $('#chat').innerHTML = none('Nothing yet.');
    watch($('main'));
    return;
  }
  setHeadline(b.headline);
  $('#spoken').textContent = b.spoken || '';
  $('#spkB').hidden = !canSpeak || !b.spoken;
  const st = b.stats || {}, num = (v, f) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : f);
  countTo($('#sMail'), num(st.mail, (b.mail || []).length));
  countTo($('#sMeet'), num(st.meetings, (b.schedule || []).length));
  countTo($('#sChat'), num(st.chat, (b.chat || []).length));
  $('#pri').innerHTML = (b.priorities || []).slice(0, 6).map((p, i) => {
    const l = ['high', 'medium'].includes(p.level) ? p.level : '';
    return `<li class="${l}" style="--d:${i * 0.08}s"><span class="n">${['i', 'ii', 'iii', 'iv', 'v', 'vi'][i]}.</span><b>${esc(p.title)}</b><span class="ml">${esc(p.when || '')}</span>${p.why ? `<small>${esc(p.why)}</small>` : ''}</li>`;
  }).join('') || '<li><span class="n">—</span><b class="empty"><em>All clear.</em></b></li>';
  const nm = new Date().getHours() * 60 + new Date().getMinutes();
  const mins = (t) => { const m = /(\d{1,2}):(\d{2})/.exec(String(t || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
  const sch = (b.schedule || []).slice().sort((x, y) => (mins(x.time) ?? -1) - (mins(y.time) ?? -1));
  const endOf = (e) => mins(e.end) ?? (mins(e.time) ?? 0) + 30;
  const nextI = sch.findIndex((e) => mins(e.time) != null && endOf(e) > nm);
  $('#sch').innerHTML = sch.map((e, i) => `<article class="ev${i === nextI ? ' next' : ''}${mins(e.time) != null && endOf(e) <= nm ? ' past' : ''}"><span class="ml">${esc(e.where || '')}</span><span class="tm">${esc(e.time)}</span><div><span class="ml nx"><i></i>Next</span><b>${esc(e.title)}</b>${e.end ? `<span class="ml until">Until ${esc(e.end)}</span>` : ''}</div></article>`).join('')
    || '<article class="ev"><span class="ml">Today</span><span class="tm"><em>Free.</em></span><div><b>No engagements.</b></div></article>';
  const nx = $('#sch .next'), rl = $('#sch');
  if (nx) rl.scrollLeft = Math.max(0, nx.offsetLeft - rl.offsetLeft - (parseFloat(getComputedStyle(rl).paddingLeft) || 0));
  $('#mailL').innerHTML = (b.mail || []).map((m, i) => `<li style="--d:${i * 0.08}s"><b>${esc(m.from)}</b><small>${esc(m.gist)}</small></li>`).join('') || none('Nothing pressing.');
  $('#chat').innerHTML = (b.chat || []).map((m, i) => `<li style="--d:${i * 0.08}s"><b>${esc(m.from)}</b><small>${esc(m.gist)}</small></li>`).join('') || none('Nothing waiting.');
  watch($('main'));
}

/* ---------- start my day ---------- */
async function runBrief() {
  if (busy) { if (ctl) ctl.abort(); return; }
  help(null);
  const src = active();
  if (!src.length) { help(linked().length ? 'Turn on at least one account below.' : 'Connect an account first.'); go('#sources'); return; }
  if (!aiReady) { help('The AI service is not set up on this server yet.'); return; }
  busy = true; setState('Reading your day', 'thinking'); $('#goB').setAttribute('aria-label', 'Stop');
  ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 120000);
  try {
    const j = await api('/api/brief', { tz, lang: prefs.lang, name: prefs.name, sources: src.map((s) => s.id) }, ctl.signal);
    if (j.accounts) applyAccounts(j.accounts);
    render(j.brief);
    const notes = (j.brief.notes || []).join(' ');
    setState('Updated ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    if (notes) help(notes);
    if (prefs.auto) speak(j.brief.spoken);
  } catch (e) {
    if (e.name === 'AbortError') setState('');
    else if (e.code === 'no_accounts') { help('Connect an account first.'); loadMe(); }
    else setState(e.message || 'Try again');
  } finally {
    clearTimeout(timer); busy = false; document.body.classList.remove('thinking'); $('#goB').setAttribute('aria-label', 'Start my day');
  }
}

/* ---------- ask ---------- */
function addMsg(cls, text) { const p = document.createElement('p'); p.className = cls; p.textContent = text; $('#thread').appendChild(p); return p; }
async function ask(q) {
  q = q.trim();
  if (!q) return;
  $('#q').value = '';
  addMsg('you', q);
  const el = addMsg('ai', '…');
  const src = active();
  if (!src.length) { el.textContent = 'Connect an account below and I can read your day for you.'; return; }
  chat.push({ role: 'user', content: q });
  try {
    const j = await api('/api/ask', { question: q, history: chat.slice(-9, -1), brief, tz, lang: prefs.lang, name: prefs.name, sources: src.map((s) => s.id) });
    if (j.accounts) applyAccounts(j.accounts);
    el.textContent = j.answer || '…';
    chat.push({ role: 'assistant', content: j.answer || '' });
    if (prefs.auto) speak(j.answer);
  } catch (e) {
    chat.pop();
    el.textContent = e.message || 'Please try again.';
  }
}

/* ---------- voice (device speech) ---------- */
const canSpeak = 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
const langPrefix = () => (prefs.lang === 'ko' ? 'ko' : 'en');
function voices() { return canSpeak ? speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith(langPrefix())) : []; }
function pickVoice() { const list = voices(); return list.find((v) => v.voiceURI === prefs.voice) || list.find((v) => v.default) || list[0] || null; }
function setSpeaking(on) { document.body.classList.toggle('speaking', on); $('#spkL').textContent = on ? 'Stop' : 'Listen'; }
function speak(text) {
  if (!canSpeak || !text) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(String(text).slice(0, 2000));
  const v = pickVoice();
  if (v) { u.voice = v; u.lang = v.lang; } else u.lang = prefs.lang === 'ko' ? 'ko-KR' : 'en-US';
  u.rate = prefs.rate;
  u.onstart = () => setSpeaking(true);
  u.onend = u.onerror = () => setSpeaking(false);
  speechSynthesis.speak(u);
}
function fillVoices() {
  const sel = $('#voiceSel');
  if (!sel) return;
  sel.innerHTML = '<option value="">Automatic</option>' + voices().map((v) => `<option value="${esc(v.voiceURI)}">${esc(v.name)}</option>`).join('');
  sel.value = voices().some((v) => v.voiceURI === prefs.voice) ? prefs.voice : '';
}
if (canSpeak) speechSynthesis.addEventListener?.('voiceschanged', fillVoices);
$('#spkB').addEventListener('click', () => { if (document.body.classList.contains('speaking')) { speechSynthesis.cancel(); setSpeaking(false); return; } if (brief) speak(brief.spoken); });

/* ---------- dictation (device speech recognition) ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const mic = $('#mic');
let rec = null, listening = false, base = '';
if (SR) mic.hidden = false;
mic.addEventListener('click', () => {
  if (!SR) return;
  if (listening && rec) { rec.stop(); return; }
  rec = new SR();
  rec.lang = prefs.lang === 'ko' ? 'ko-KR' : 'en-US';
  rec.interimResults = true;
  base = $('#q').value ? $('#q').value + ' ' : '';
  rec.onresult = (e) => { let t = ''; for (const r of e.results) t += r[0].transcript; $('#q').value = base + t; };
  rec.onend = () => { listening = false; mic.classList.remove('on'); };
  rec.onerror = () => { listening = false; mic.classList.remove('on'); };
  try { rec.start(); listening = true; mic.classList.add('on'); } catch { /* already started */ }
});

/* ---------- events ---------- */
$('#goB').addEventListener('click', runBrief);
$('#srcs').addEventListener('click', (e) => { const b = e.target.closest('button[data-c]'); if (b) tapSource(b.dataset.c); });
$('#askF').addEventListener('submit', (e) => { e.preventDefault(); ask($('#q').value); });
const rail = $('#sch');
const stepRail = (d) => { const c = rail.querySelector('.ev'); const w = c ? c.getBoundingClientRect().width + 18 : 300; rail.scrollBy({ left: d * w, behavior: reduce ? 'auto' : 'smooth' }); };
$('#prevB').addEventListener('click', () => stepRail(-1));
$('#nextB').addEventListener('click', () => stepRail(1));
rail.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') { e.preventDefault(); stepRail(-1); } else if (e.key === 'ArrowRight') { e.preventDefault(); stepRail(1); } });
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href^="#"]');
  if (!a) return;
  const h = a.getAttribute('href');
  if (h.length < 2) return;
  e.preventDefault();
  if (menuOpen) setMenu(false);
  if (aboutOpen) setAbout(false);
  go(h);
});

/* menu */
function setMenu(on) {
  menuOpen = on; $('#menu').classList.toggle('open', on); $('#menuB').setAttribute('aria-expanded', String(on));
  for (const el of [$('main'), $('footer')]) el.inert = on || aboutOpen;
  syncHold();
  if (on) setTimeout(() => $('#menuX').focus(), 300); else $('#menuB').focus();
}
$('#menuB').addEventListener('click', () => setMenu(true));
$('#menuX').addEventListener('click', () => setMenu(false));
$('#menuSet').addEventListener('click', () => { setMenu(false); openSheet(); });

/* about */
function setAbout(on) {
  aboutOpen = on; $('#about').classList.toggle('open', on); $('#logoB').setAttribute('aria-expanded', String(on));
  for (const el of [$('main'), $('footer')]) el.inert = on || menuOpen;
  syncHold();
  if (on) setTimeout(() => $('#aboutX').focus(), 350); else $('#logoB').focus();
}
$('#logoB').addEventListener('click', () => setAbout(true));
$('#aboutX').addEventListener('click', () => setAbout(false));
$('#menuAbout').addEventListener('click', () => { setMenu(false); setAbout(true); });
$('#footAbout').addEventListener('click', () => setAbout(true));

/* settings */
const sheet = $('#sheet');
let savedT = 0, nameT = 0;
function saved() { const l = $('#savedL'); l.textContent = 'Saved'; l.classList.add('on'); clearTimeout(savedT); savedT = setTimeout(() => { l.textContent = 'Changes save automatically'; l.classList.remove('on'); }, 1400); }
function setPref(k, v) { prefs[k] = v; store.set(k, v); saved(); }
function paintSeg(id, attr, val) { for (const b of document.querySelectorAll(`#${id} button`)) b.setAttribute('aria-pressed', String(String(b.dataset[attr]) === String(val))); }
function paintSettings() {
  $('#nameI').value = prefs.name; $('#autoC').checked = Boolean(prefs.auto); $('#autoB').checked = Boolean(prefs.autoBrief);
  paintSeg('rateSeg', 'r', prefs.rate); paintSeg('langSeg', 'l', prefs.lang);
  $('#gVoice').hidden = !canSpeak;
  fillVoices(); renderAccList();
}
function openSheet() { paintSettings(); sheet.hidden = false; syncHold(); setTimeout(() => $('#closeS').focus(), 50); }
function closeSheet() { sheet.hidden = true; syncHold(); $('#setB').focus(); }
$('#setB').addEventListener('click', openSheet);
$('#footSet').addEventListener('click', openSheet);
$('#closeS').addEventListener('click', closeSheet);
sheet.addEventListener('click', (e) => {
  if (e.target === sheet) closeSheet();
  const d = e.target.closest('button[data-dc]');
  if (d) disconnect(d.dataset.dc);
});
$('#nameI').addEventListener('input', () => { clearTimeout(nameT); nameT = setTimeout(() => { setPref('name', $('#nameI').value.trim()); if (!brief) render(null); }, 350); });
$('#autoC').addEventListener('change', (e) => setPref('auto', e.target.checked));
$('#autoB').addEventListener('change', (e) => setPref('autoBrief', e.target.checked));
$('#voiceSel').addEventListener('change', (e) => { setPref('voice', e.target.value); preview(); });
const SAMPLE_LINE = { en: 'Good morning. I’m Spark, your personal assistant.', ko: '좋은 아침입니다. 저는 당신의 비서, 스파크예요.' };
const preview = () => speak(SAMPLE_LINE[prefs.lang] || SAMPLE_LINE.en);
$('#rateSeg').addEventListener('click', (e) => { const b = e.target.closest('button[data-r]'); if (!b) return; setPref('rate', Number(b.dataset.r)); paintSeg('rateSeg', 'r', prefs.rate); preview(); });
$('#langSeg').addEventListener('click', (e) => { const b = e.target.closest('button[data-l]'); if (!b) return; setPref('lang', b.dataset.l); paintSeg('langSeg', 'l', prefs.lang); fillVoices(); });
$('#testV').addEventListener('click', preview);
$('#clearC').addEventListener('click', () => { chat = []; $('#thread').innerHTML = ''; saved(); });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!sheet.hidden) closeSheet(); else if (aboutOpen) setAbout(false); else if (menuOpen) setMenu(false);
});

/* ---------- parallax ---------- */
const stage = $('#stage'), sw = $('#sparkwrap'), hc = $('#hc');
let ticking = false;
function onScroll() {
  if (ticking || reduce) return;
  ticking = true;
  requestAnimationFrame(() => {
    const y = window.scrollY, vh = innerHeight;
    if (y < vh * 1.2) {
      stage.style.transform = `translate3d(0,${y * 0.35}px,0)`;
      sw.style.transform = `translate(-50%,calc(-50% + ${y * 0.22}px))`;
      hc.style.transform = `translate3d(0,${y * 0.12}px,0)`;
      hc.style.opacity = String(Math.max(0, 1 - y / (vh * 0.75)));
    }
    ticking = false;
  });
}
if (lenis) lenis.on('scroll', onScroll); else addEventListener('scroll', onScroll, { passive: true });

/* ---------- cursor + magnetic ---------- */
if (!reduce && matchMedia('(hover:hover) and (pointer:fine)').matches) {
  document.body.classList.add('cur');
  const c = $('#cursor'), lab = $('#curL');
  let x = -100, y = -100, tx = -100, ty = -100;
  addEventListener('pointermove', (e) => { tx = e.clientX; ty = e.clientY; }, { passive: true });
  (function loop() { x += (tx - x) * 0.2; y += (ty - y) * 0.2; c.style.transform = `translate3d(${x}px,${y}px,0)`; requestAnimationFrame(loop); })();
  document.addEventListener('pointerover', (e) => {
    const t = e.target.closest('[data-cursor]');
    const h = !t && e.target.closest('a,button,input,select,label');
    c.classList.toggle('big', Boolean(t)); c.classList.toggle('hov', Boolean(h));
    lab.textContent = t ? t.dataset.cursor : '';
  });
  document.addEventListener('pointerleave', () => { tx = ty = -100; });
  for (const m of document.querySelectorAll('.mag')) {
    m.addEventListener('pointermove', (e) => { const r = m.getBoundingClientRect(); m.style.transform = `translate(${(e.clientX - (r.left + r.width / 2)) * 0.18}px,${(e.clientY - (r.top + r.height / 2)) * 0.18}px)`; });
    m.addEventListener('pointerleave', () => { m.style.transform = ''; });
  }
}

/* ---------- start on open ---------- */
function maybeAuto() {
  if (!prefs.autoBrief || busy || !aiReady || !active().length) return;
  const last = Number(store.get('lastAuto', 0)) || 0;
  if (Date.now() - last < 30 * 60 * 1000) return;
  store.set('lastAuto', Date.now());
  runBrief();
}

/* ---------- keys ---------- */
document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || menuOpen || aboutOpen || !sheet.hidden) return;
  if (/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(document.activeElement?.tagName || '')) return;
  if (e.key === 's' || e.key === 'S') { e.preventDefault(); runBrief(); }
  else if (e.key === '/') { e.preventDefault(); $('#q').focus(); }
});

/* ---------- return from sign-in ---------- */
(function readReturn() {
  const p = new URLSearchParams(location.search);
  const ok = p.get('connected'), bad = p.get('auth_error');
  const name = (id) => SOURCES.find((s) => s.id === id)?.name || 'Account';
  if (ok) { setState(`${name(ok)} connected`); store.set('lastAuto', 0); }
  if (bad) help(`${name(bad)} sign-in didn’t finish. Try again, or ask your IT team to approve Spark.`);
  if (ok || bad) history.replaceState(null, '', location.pathname + location.hash);
  if (framed) help('For sign-in, open Spark in its own tab: ' + location.origin);
})();

/* ---------- boot ---------- */
if (framed) {
  document.addEventListener('click', (e) => { const a = e.target.closest('a[href^="/auth/"]'); if (a) { e.preventDefault(); window.open(location.origin + a.getAttribute('href'), '_blank', 'noopener'); } });
}
render(null);
renderSources();
watch();
loadMe();

/* ---------- preloader ---------- */
const pre = $('#pre');
let seen = false;
try { seen = sessionStorage.getItem('spark.pre') === '1'; sessionStorage.setItem('spark.pre', '1'); } catch { /* storage unavailable */ }
function done() { if (pre && pre.parentNode) pre.remove(); $('#headline').classList.add('in'); }
if (reduce || seen) done();
else { setTimeout(() => pre.classList.add('open'), 850); setTimeout(() => $('#headline').classList.add('in'), 1150); setTimeout(done, 2100); }
})();
