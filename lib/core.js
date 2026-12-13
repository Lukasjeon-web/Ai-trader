// AI Trader website: server side. Holds the API keys so visitors need none.
// Endpoints: GET /api/config, POST /api/tool (prices + news search), POST /api/claude (the AI, streamed).
// AI: Google Gemini (GEMINI_API_KEY, free tier available) or Claude Opus (ANTHROPIC_API_KEY).
// News: Parallel search if PARALLEL_API_KEY is set, otherwise free Google News headlines plus Naver (Korean news with article text, key numbers).
import Anthropic from '@anthropic-ai/sdk';

const env = k => (process.env[k] || '').trim();
const MODEL = 'claude-opus-5-5';
// Limits: a number caps it, 0 (or unset for the AI limits) means no limit.
const lim = (k, d) => { const v = env(k); if (v === '') return d; const x = Math.floor(+v); return isFinite(x) && x > 0 ? x : 0; };
const LIMIT_PER_HOUR = lim('LIMIT_PER_HOUR', 0);          // AI requests per visitor (IP) per hour
const DAILY_LIMIT = lim('DAILY_LIMIT', 0);                // AI requests per server instance per day
const TOOL_LIMIT_PER_HOUR = lim('TOOL_LIMIT_PER_HOUR', 400); // price and news requests per visitor per hour
const PARALLEL_URL = env('PARALLEL_API_URL') || 'https://api.parallel.ai/v1/search';
const AV_URL = env('ALPHA_VANTAGE_URL') || 'https://www.alphavantage.co/query';
const GEMINI_URL = env('GEMINI_API_URL') || 'https://generativelanguage.googleapis.com';
const GEMINI_MODEL = env('GEMINI_MODEL') || 'gemini-3.8-flash';
// Free-tier quotas are counted per model, so when one model's free quota runs out the next one answers.
// All of these are free on the Gemini free tier (ai.google.dev/gemini-api/docs/pricing).
const GEMINI_MODELS = [GEMINI_MODEL, ...(env('GEMINI_FALLBACK_MODELS') || 'gemini-4-hydrogen,gemini-3.6-flash,gemini-3.5-flash-lite').split(',').map(x => x.trim()).filter(Boolean)]
  .filter((m, i, a) => a.indexOf(m) === i);
const NEWS_URL = env('NEWS_RSS_URL') || 'https://news.google.com/rss/search';
const NAVER_AC = env('NAVER_AC_URL') || 'https://ac.stock.naver.com', NAVER_M = env('NAVER_M_URL') || 'https://m.stock.naver.com';
const NAVER_API = env('NAVER_API_URL') || 'https://api.stock.naver.com', NAVER_NEWS = env('NAVER_NEWS_URL') || 'https://n.news.naver.com';
// Which AI answers: free Gemini. Claude costs money, so it is used only when AI_PROVIDER=claude is set on purpose.
const provider = () => {
  const want = env('AI_PROVIDER').toLowerCase();
  if (want === 'claude' && env('ANTHROPIC_API_KEY')) return 'claude';
  return env('GEMINI_API_KEY') ? 'gemini' : '';
};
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
  if (!perHour) return;
  const now = Date.now(), a = (hits.get(key) || []).filter(t => now - t < 3600e3);
  if (a.length >= perHour) throw new SiteError(429, 'site_limit', `You reached this site's limit of ${perHour} AI requests per hour. Try again later.`);
  a.push(now); hits.set(key, a);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some(t => now - t < 3600e3)) hits.delete(k);
};
const dailyCap = () => {
  if (!DAILY_LIMIT) return;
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
export const handleConfig = (req, res) => {
  const ai = provider();
  sendJSON(res, 200, {
    claude: !!ai, ai, model: ai === 'gemini' ? GEMINI_MODEL : ai === 'claude' ? MODEL : '',
    av: !!env('ALPHA_VANTAGE_API_KEY'), search: true, searchKind: env('PARALLEL_API_KEY') ? 'parallel' : 'news',
    accessCode: !!env('ACCESS_CODE'), limitPerHour: LIMIT_PER_HOUR
  });
};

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
// Free news: Google News RSS headlines for each query (Korean queries search Korean news).
const unent = s => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n)).replace(/&amp;/g, '&').trim();
const tag = (x, t) => { const m = x.match(new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`)); return m ? unent(m[1]) : ''; };
const googleNews = q => cached('news:' + q, 15 * 60e3, async () => {
  const ko = /[\uAC00-\uD7A3]/.test(q);
  const url = `${NEWS_URL}?q=${encodeURIComponent(q + ' when:30d')}&` + (ko ? 'hl=ko&gl=KR&ceid=KR:ko' : 'hl=en-US&gl=US&ceid=US:en');
  const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; AITrader/1.0)' }, signal: withTimeout(15000) });
  if (!r.ok) return [];
  const xml = await r.text();
  return (xml.match(/<item>[\s\S]*?<\/item>/g) || []).slice(0, 12).map(it => {
    const source = tag(it, 'source'), t = tag(it, 'title'), title = source && t.endsWith(' - ' + source) ? t.slice(0, -(source.length + 3)) : t;
    const d = new Date(tag(it, 'pubDate')), date = isNaN(d) ? '' : d.toISOString().slice(0, 10);
    return { url: tag(it, 'link'), title, source, publish_date: date, excerpts: [`${title}${source ? ` (${source}${date ? ', ' + date : ''})` : ''}`] };
  }).filter(x => x.title && /^https:\/\//.test(x.url));
});
// Naver Finance (free, public): Korean names for stocks worldwide, Korean news with article text,
// and key numbers (market cap, PER, foreign/institution buying, broker targets).
const NAVER_HEADERS = { 'user-agent': 'Mozilla/5.0 (compatible; AITrader/1.0)', referer: 'https://m.stock.naver.com/' };
const nvJson = (url, ttl) => cached('nv:' + url, ttl, async () => {
  const r = await fetch(url, { headers: NAVER_HEADERS, signal: withTimeout(10000) });
  if (!r.ok) throw new Error(`Naver ${r.status}`);
  return r.json();
});
const nvAc = (q, target = 'stock,index') => nvJson(`${NAVER_AC}/ac?q=${encodeURIComponent(q)}&target=${target}`, 24 * 3600e3).then(j => (j && j.items) || []);
const ymd = s => { const m = String(s || '').match(/^(\d{4})-?(\d{2})-?(\d{2})/); return m ? `${m[1]}-${m[2]}-${m[3]}` : ''; };
const hhmm = s => { const m = String(s || '').match(/^\d{8}(\d{2})(\d{2})/); return m ? ` ${m[1]}:${m[2]}` : ''; };
const flat = s => unent(s).replace(/\s+/g, ' ').trim();
const kstToday = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
// Naver index codes → Yahoo symbols.
const NV_INDEX = { KOSPI: '^KS11', KOSDAQ: '^KQ11', KPI200: '^KS200', '.IXIC': '^IXIC', '.NDX': '^NDX', '.INX': '^GSPC', '.DJI': '^DJI', '.HSI': '^HSI', '.N225': '^N225', '.SOX': '^SOX' };
const NV_NATION = { KOR: '한국', USA: '미국', JPN: '일본', HKG: '홍콩', CHN: '중국', VNM: '베트남' };
// A Naver search item → the symbol the page understands (Yahoo style), or '' when the page can't chart it.
const yahooOf = x => {
  const code = String(x.code || ''), rc = String(x.reutersCode || '');
  if (x.category === 'index') return NV_INDEX[rc] || NV_INDEX[code] || '';
  if (/\(CNY\)/.test(x.name || '')) return '';
  if (x.nationCode === 'KOR') return /^\d{6}$/.test(code) ? code : '';
  if (x.nationCode === 'USA') return /^[A-Z][A-Z0-9]{0,6}( [A-Z])?$/.test(code) ? code.replace(' ', '.') : '';
  if (x.nationCode === 'JPN') return /^[0-9][0-9A-Z]{3}$/.test(code) ? code + '.T' : '';
  if (x.nationCode === 'HKG') return /^\d{4}\.HK$/.test(rc) ? rc : '';
  if (x.nationCode === 'CHN') return /^\d{6}\.(SS|SZ)$/.test(rc) ? rc : '';
  if (x.nationCode === 'VNM') return /^[A-Z0-9]{2,5}\.(HM|HN)$/.test(rc) ? rc.replace(/\.(HM|HN)$/, '.VN') : '';
  return '';
};
// Things people type in Korean that are not company names.
const KO_ALIAS = {
  비트코인: ['BTC-USD', '비트코인', '코인'], 이더리움: ['ETH-USD', '이더리움', '코인'], 리플: ['XRP-USD', '리플', '코인'], 솔라나: ['SOL-USD', '솔라나', '코인'],
  도지코인: ['DOGE-USD', '도지코인', '코인'], 에이다: ['ADA-USD', '에이다', '코인'],
  금: ['GC=F', '금 선물', '선물'], 금값: ['GC=F', '금 선물', '선물'], 은: ['SI=F', '은 선물', '선물'], 원유: ['CL=F', 'WTI 원유 선물', '선물'], 유가: ['CL=F', 'WTI 원유 선물', '선물'],
  달러: ['USD/KRW', '원/달러 환율', '환율'], 환율: ['USD/KRW', '원/달러 환율', '환율'], 원달러: ['USD/KRW', '원/달러 환율', '환율'], 달러환율: ['USD/KRW', '원/달러 환율', '환율'],
  엔화: ['JPY/KRW', '원/엔 환율', '환율'], 유로: ['EUR/KRW', '원/유로 환율', '환율'],
  나스닥: ['^IXIC', '나스닥 종합지수', '지수'], 다우: ['^DJI', '다우존스 지수', '지수'], 다우존스: ['^DJI', '다우존스 지수', '지수'], 에스앤피: ['^GSPC', 'S&P 500', '지수'],
  닛케이: ['^N225', '닛케이 225', '지수'], 니케이: ['^N225', '닛케이 225', '지수']
};
// Korean (or any) name → listings anywhere Naver covers: 엔비디아 → NVDA, 텐센트 → 0700.HK, 삼성전자 → 005930.
const naverCodes = name => cached('nvac:' + name, 24 * 3600e3, async () => {
  const norm = s => String(s || '').replace(/\s+/g, '').toLowerCase(), key = norm(name);
  let items = await nvAc(name).catch(() => []);
  if (!items.length && /\s/.test(name)) items = await nvAc(name.replace(/\s+/g, '')).catch(() => []);
  const all = items.map(x => ({ x, sym: yahooOf(x) })).filter(o => o.sym);
  let exact = all.filter(o => norm(o.x.name) === key);
  // "마이크로소프트" is MSFT, not also its Hong Kong line; keep the Korean or US listing when there is one.
  const home = exact.filter(o => o.x.nationCode === 'KOR' || o.x.nationCode === 'USA' || o.x.category === 'index');
  if (home.length === 1) exact = home;
  const al = KO_ALIAS[key];
  const inc = all.filter(o => norm(o.x.name).includes(key));
  const pick = al ? [] : exact.length ? exact : inc.length ? inc : all;
  const out = pick.slice(0, 8).map(({ x, sym }) => {
    const kr = x.nationCode === 'KOR', idx = x.category === 'index';
    return {
      url: kr ? `https://finance.naver.com/item/main.naver?code=${x.code}` : idx ? 'https://m.stock.naver.com/' : `https://m.stock.naver.com/worldstock/stock/${x.reutersCode}/total`,
      title: `${x.name} ${x.code}`, source: 'Naver Finance', publish_date: '', symbol: sym, kname: x.name, region: idx ? '지수' : NV_NATION[x.nationCode] || '',
      excerpts: [`${x.name}(${x.code}) ${x.typeName || ''}`.trim()]
    };
  });
  if (al) out.unshift({ url: 'https://m.stock.naver.com/', title: al[1], source: 'Naver Finance', publish_date: '', symbol: al[0], kname: al[1], region: al[2], excerpts: [`${al[1]} (${al[0]})`] });
  return out;
});
const naverMovers = () => cached('nvup', 10 * 60e3, async () => {
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const lists = await Promise.all([['KOSPI', '코스피'], ['KOSDAQ', '코스닥']].map(async ([mk, ko]) => {
    const r = await fetch(`${NAVER_M}/api/stocks/up/${mk}?page=1&pageSize=60`, { headers: NAVER_HEADERS, signal: withTimeout(10000) });
    if (!r.ok) return null;
    const j = await r.json().catch(() => null);
    const rows = ((j && j.stocks) || []).filter(x => x.stockEndType === 'stock' && /^\d{6}$/.test(x.itemCode)).slice(0, 15);
    if (!rows.length) return null;
    return { url: `https://m.stock.naver.com/domestic/index/${mk}/total`, title: `${ko} 상승률 상위 종목 (${today})`, source: 'Naver Finance', publish_date: today,
      excerpts: rows.map(x => `${x.stockName}(${x.itemCode}) ${ko} +${x.fluctuationsRatio}% 종가 ${x.closePrice}원, 거래대금 ${x.accumulatedTradingValueKrwHangeul || ''}`.trim()) };
  }));
  return lists.filter(Boolean);
});
// Full text of a Naver news article, so the AI reads the story and not just the headline.
const naverArticle = (oid, aid) => cached(`nva:${oid}/${aid}`, 6 * 3600e3, async () => {
  const r = await fetch(`${NAVER_NEWS}/mnews/article/${oid}/${aid}`, { headers: { 'user-agent': NAVER_HEADERS['user-agent'] }, signal: withTimeout(8000) });
  if (!r.ok) return '';
  const m = (await r.text()).match(/<article[^>]*id="dic_area"[^>]*>([\s\S]*?)<\/article>/);
  return m ? flat(m[1].replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ').replace(/<br\s*\/?>/g, ' ')).slice(0, 5000) : '';
});
const around = (text, name, n) => { const k = name ? text.indexOf(name) : -1, s = k > 120 ? k - 120 : 0; return text.slice(s, s + n); };
const naverKrInfo = code => nvJson(`${NAVER_M}/api/stock/${code}/integration`, 30 * 60e3);
// Korean stock: Naver's news list for the code (all Korean outlets), top stories with article text.
const naverStockNews = async code => {
  const [info, list] = await Promise.all([naverKrInfo(code).catch(() => ({})), nvJson(`${NAVER_M}/api/news/stock/${code}?pageSize=30&page=1`, 10 * 60e3)]);
  const name = (info && info.stockName) || '';
  const items = (Array.isArray(list) ? list : []).map(c => c && c.items && c.items[0] && { ...c.items[0], n: c.total || 1 }).filter(x => x && x.title);
  const on = name ? items.filter(x => (flat(x.titleFull || x.title) + flat(x.body)).includes(name)) : items;
  const pick = (on.length >= 3 ? on : items).slice(0, 8);
  return Promise.all(pick.map(async (x, i) => {
    const m = String(x.mobileNewsUrl || '').match(/article\/(\d{3})\/(\d{6,12})/), oid = m ? m[1] : x.officeId, aid = m ? m[2] : x.articleId;
    const ok = /^\d{3}$/.test(oid || '') && /^\d{6,12}$/.test(aid || '');
    const title = flat(x.titleFull || x.title), date = ymd(x.datetime);
    const full = ok && i < 5 ? await naverArticle(oid, aid).catch(() => '') : '';
    return {
      url: ok ? `https://n.news.naver.com/mnews/article/${oid}/${aid}` : `https://m.stock.naver.com/domestic/stock/${code}/news`, title, source: x.officeName || '네이버 뉴스', publish_date: date,
      excerpts: [`${title} (${x.officeName || ''}, ${date}${hhmm(x.datetime)}${x.n > 1 ? `, 같은 소식 기사 ${x.n}건` : ''})`, full ? around(full, name, 520) : flat(x.body)]
    };
  }));
};
// Korean stock: key numbers, 5 days of foreign/institution buying, broker reports and target price.
const naverKrFacts = async code => {
  const d = await naverKrInfo(code), nm = d.stockName || code, url = `https://m.stock.naver.com/domestic/stock/${code}/total`, today = kstToday();
  const out = [];
  const ti = (d.totalInfos || []).map(x => `${x.key} ${x.value}`).join(', '), cs = d.consensusInfo;
  const cons = cs && cs.priceTargetMean ? `증권사 평균 목표주가 ${cs.priceTargetMean}원, 투자의견 평균 ${cs.recommMean}/5(4=매수) (${cs.createDate || ''})` : '';
  if (ti) out.push({ url, title: `${nm}(${code}) 주요 수치`, source: 'Naver Finance', publish_date: today, excerpts: [`${nm}(${code}) ${ti}.`, cons] });
  const deal = (d.dealTrendInfos || []).slice(0, 5).map(x => `${ymd(x.bizdate)} 외국인 ${x.foreignerPureBuyQuant}주, 기관 ${x.organPureBuyQuant}주, 개인 ${x.individualPureBuyQuant}주 (종가 ${x.closePrice}원, 외국인 보유 ${x.foreignerHoldRatio})`);
  if (deal.length) out.push({ url, title: `${nm}(${code}) 최근 투자자별 순매수`, source: 'Naver Finance', publish_date: ymd(d.dealTrendInfos[0].bizdate), excerpts: [deal.join('; ')] });
  const rs = (d.researches || []).slice(0, 5).map(x => `${ymd(x.wdt)} ${x.bnm} "${flat(x.tit)}"`);
  if (rs.length) out.push({ url: `https://finance.naver.com/research/company_list.naver?searchType=itemCode&itemCode=${code}`, title: `${nm}(${code}) 최근 증권사 리포트`, source: 'Naver Finance', publish_date: ymd(d.researches[0].wdt), excerpts: [rs.join('; ')] });
  return out;
};
// Foreign stock: Yahoo symbol → Naver's Reuters code (NVDA → NVDA.O, 0700.HK, 7203.T, 600519.SS).
const naverRc = y => cached('nvrc:' + y, 24 * 3600e3, async () => {
  const s = String(y).toUpperCase();
  let m = s.match(/^(\d{1,5})\.HK$/); if (m) return String(+m[1]).padStart(4, '0') + '.HK';
  if (/^[0-9][0-9A-Z]{3}\.T$/.test(s) || /^\d{6}\.(SS|SZ)$/.test(s)) return s;
  m = s.match(/^([A-Z][A-Z0-9]{0,6})(?:[.\-]([A-Z]))?(?:\.VN)?$/); if (!m) return '';
  const want = s.replace(/-/g, '.'), items = await nvAc(m[2] ? `${m[1]} ${m[2]}` : m[1], 'stock').catch(() => []);
  const hit = items.find(x => yahooOf(x) === want);
  return hit ? hit.reutersCode : '';
});
const shortKo = n => String(n || '').replace(/\s*(Class [A-Z]|ADR|보통주)$/i, '').trim();
// Foreign stock: Korean-language news (Reuters in Korean via Naver) that names the company.
const naverWorldNews = async rc => {
  const [info, list] = await Promise.all([nvJson(`${NAVER_API}/stock/${rc}/basic`, 30 * 60e3).catch(() => ({})), nvJson(`${NAVER_API}/news/worldStock/${rc}?pageSize=30&page=1`, 10 * 60e3)]);
  const kname = shortKo(info && info.stockName), items = (Array.isArray(list) ? list : []).filter(x => x && x.tit);
  const on = kname ? items.filter(x => (x.tit + ' ' + (x.subcontent || '')).includes(kname)) : [];
  const pick = [...on.slice(0, 6), ...(on.length < 3 ? items.filter(x => !on.includes(x)).slice(0, 2) : [])];
  return {
    kname, items: pick.map(x => {
      const date = ymd(x.dt), src = x.ohnm || '로이터';
      return { url: `https://m.stock.naver.com/worldstock/stock/${rc}/news`, title: flat(x.tit), source: `${src} (한국어)`, publish_date: date, excerpts: [`${flat(x.tit)} (${src}, ${date}${hhmm(x.dt)})`, flat(x.subcontent)] };
    })
  };
};
const naverWorldFacts = async rc => {
  const d = await nvJson(`${NAVER_API}/stock/${rc}/basic`, 30 * 60e3);
  const ti = (d.stockItemTotalInfos || []).map(x => `${x.key} ${x.value}`).join(', ');
  if (!ti) return [];
  const cur = (d.currencyType && d.currencyType.code) || '';
  return [{ url: `https://m.stock.naver.com/worldstock/stock/${rc}/total`, title: `${d.stockName || rc}${d.stockNameEng ? ` (${d.stockNameEng})` : ''} 주요 수치`, source: 'Naver Finance', publish_date: ymd(d.localTradedAt) || kstToday(),
    excerpts: [`${d.stockName || rc}: 종가 ${d.closePrice} ${cur} (${d.localTradedAt || ''}), ${ti}.`] }];
};
const newsSearch = async (queries, objective = '') => {
  const nm = objective.match(/^(.{1,30}) 주식의 한국거래소 6자리 종목코드$/);
  if (nm) { const hits = await naverCodes(nm[1].trim()).catch(() => []); if (hits.length) return { results: hits, source: 'naver' }; }
  // The page's news/facts requests name the stock in a fixed form; use Naver for those.
  const krNews = objective.match(/^최근 2주간 .{0,60}?\((\d{6})\) 주가 관련 뉴스/), krFacts = objective.match(/^.{0,60}?\((\d{6})\) 핵심 정보:/);
  const wNews = objective.match(/^Latest news from the past two weeks about .+ \(([A-Z0-9.\-]{1,14})\) and its share price/), wFacts = objective.match(/^Key facts for .+ \(([A-Z0-9.\-]{1,14})\): sector, market cap/);
  const naverP = (async () => {
    try {
      if (krNews) return { items: await naverStockNews(krNews[1]) };
      if (krFacts) return { items: await naverKrFacts(krFacts[1]) };
      if (wNews || wFacts) {
        const rc = await naverRc((wNews || wFacts)[1]);
        if (!rc) return { items: [] };
        if (wFacts) return { items: await naverWorldFacts(rc) };
        const w = await naverWorldNews(rc);
        return { items: w.items, ko: w.kname ? googleNews(`${w.kname} 주가`).catch(() => []) : null };
      }
    } catch (e) { console.error('Naver lookup failed:', e.message); }
    return { items: [] };
  })();
  const movers = /[가-힣]/.test(objective) && /강하게 오른 종목|급등|신고가/.test(objective) ? await naverMovers().catch(() => []) : [];
  const [lists, nv] = await Promise.all([Promise.all(queries.slice(0, 3).map(q => googleNews(q).catch(() => []))), naverP]);
  if (nv.ko) lists.push(await nv.ko);
  const extra = nv.items || [];
  // Take from each query's list in turn, so Korean and English headlines both make it in.
  const seen = new Set(extra.map(x => x.title.toLowerCase())), out = [];
  for (let i = 0; i < 12; i++) for (const l of lists) { const x = l[i]; if (x && !seen.has(x.title.toLowerCase())) { seen.add(x.title.toLowerCase()); out.push(x); } }
  const keep = out.slice(0, extra.length ? Math.max(5, 15 - extra.length) : 15).sort((a, b) => (b.publish_date || '').localeCompare(a.publish_date || ''));
  return { results: [...movers, ...extra, ...keep], source: extra.length ? 'naver+google_news' : 'google_news' };
};
const webSearch = async input => {
  const key = env('PARALLEL_API_KEY');
  const search_queries = (Array.isArray(input && input.search_queries) ? input.search_queries : []).map(s => String(s).slice(0, 200)).filter(Boolean).slice(0, 5);
  if (!search_queries.length) throw new SiteError(400, 'bad_request', 'No search terms.');
  const objective = String((input && input.objective) || '').slice(0, 2000);
  if (!key) return newsSearch(search_queries, objective);
  const body = { objective: String((input && input.objective) || '').slice(0, 2000) || undefined, search_queries, mode: 'basic', client_model: provider() === 'gemini' ? GEMINI_MODEL : MODEL };
  try {
    return await cached(JSON.stringify(body), 15 * 60e3, async () => {
      const r = await fetch(PARALLEL_URL, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key }, body: JSON.stringify(body), signal: withTimeout(30000) });
      const j = await r.json().catch(() => null);
      if (!r.ok) throw new SiteError(502, 'ps_error', (j && j.error && j.error.message) || `Search failed (${r.status}).`);
      return { results: (j && j.results) || [] };
    });
  } catch (e) { console.error('Parallel search failed, using Google News:', e.message); return newsSearch(search_queries, objective); }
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

/* ---------- Gemini (streamGenerateContent over SSE) ---------- */
const REFUSE = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION', 'IMAGE_SAFETY']);
// e.next: another free model may still answer (this one's quota ran out, it is busy, or it doesn't exist any more).
const geminiHttpError = (status, j) => {
  const msg = (j && j.error && j.error.message) || '', st = (j && j.error && j.error.status) || '';
  if (status === 401 || status === 403 || /api key/i.test(msg)) return new SiteError(502, 'site_key', "This site's Gemini API key is missing or not working. The site owner needs to check it.");
  if (status === 429 || st === 'RESOURCE_EXHAUSTED') return Object.assign(new SiteError(429, 'rate_limited', "The site's free AI limit is used up for now. Try again in a few minutes, or tomorrow."), { next: true, quota: true });
  if (status >= 500) return Object.assign(new SiteError(503, 'rate_limited', 'The AI is busy right now. Wait a minute and try again.'), { next: true });
  return Object.assign(new SiteError(502, 'site_error', msg || `The AI could not answer (${status}).`), { next: status === 400 || status === 404 });
};
const geminiRest = new Map();                 // model → time until which it is tried last (its free quota ran out)
const geminiStream = async opts => {
  const now = Date.now(), order = [...GEMINI_MODELS.filter(m => !(geminiRest.get(m) > now)), ...GEMINI_MODELS.filter(m => geminiRest.get(m) > now)];
  let last;
  for (const m of order) {
    let wrote = false;
    try { const out = await geminiOnce(m, { ...opts, onText: d => { wrote = true; opts.onText(d); } }); geminiRest.delete(m); return out; }
    catch (e) {
      last = e;
      if (wrote || !e.next || (opts.signal && opts.signal.aborted)) throw e;
      if (e.quota) geminiRest.set(m, Date.now() + 10 * 60e3);
      console.error(`Gemini ${m} can't answer now (${e.status}: ${e.message.slice(0, 80)}); trying the next free model.`);
    }
  }
  throw last;
};
const geminiOnce = async (MODEL_ID, { prompt, imgs, effort, signal, onText }) => {
  const url = `${GEMINI_URL}/v1beta/models/${encodeURIComponent(MODEL_ID)}:streamGenerateContent?alt=sse`;
  const body = {
    contents: [{ role: 'user', parts: [...imgs.map(data => ({ inlineData: { mimeType: 'image/png', data } })), { text: prompt }] }],
    generationConfig: { maxOutputTokens: 32768, thinkingConfig: { thinkingLevel: ['low', 'medium', 'high'].includes(effort) ? effort : 'high' } }
  };
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': env('GEMINI_API_KEY') }, body: JSON.stringify(body), signal });
  if (!r.ok) throw geminiHttpError(r.status, await r.json().catch(() => null));
  const dec = new TextDecoder();
  let buf = '', text = '', model = MODEL_ID, finish = '', blocked = '';
  const take = ln => {
    if (!ln.startsWith('data:')) return;
    let j; try { j = JSON.parse(ln.slice(5).trim()); } catch { return; }
    if (j.error) throw geminiHttpError(j.error.code || 500, j);
    if (j.modelVersion) model = j.modelVersion;
    if (j.promptFeedback && j.promptFeedback.blockReason) blocked = j.promptFeedback.blockReason;
    const c = j.candidates && j.candidates[0]; if (!c) return;
    for (const part of (c.content && c.content.parts) || []) if (typeof part.text === 'string' && !part.thought && part.text) { text += part.text; onText(part.text); }
    if (c.finishReason) finish = c.finishReason;
  };
  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true });
    let i; while ((i = buf.indexOf('\n')) >= 0) { const ln = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1); take(ln); }
  }
  take(buf.trim());
  if (blocked || (REFUSE.has(finish) && !text.trim())) throw new SiteError(422, 'refusal', 'The AI declined to answer this request.');
  return { text, model, stop: finish === 'MAX_TOKENS' ? 'max_tokens' : 'end_turn' };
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
    const ai = provider();
    if (!ai) throw new SiteError(503, 'site_key', "This site's AI key is missing. The site owner needs to add GEMINI_API_KEY (free) or ANTHROPIC_API_KEY.");
    const { prompt, images, effort } = await readBody(req);
    if (typeof prompt !== 'string' || !PROMPTS.some(p => prompt.startsWith(p))) throw new SiteError(400, 'bad_request', 'This request is not one the site makes.');
    if (prompt.length > 150000) throw new SiteError(413, 'too_big', 'The request is too large.');
    const imgs = (Array.isArray(images) ? images : []).slice(0, 2).filter(d => typeof d === 'string' && d.length < 2e6 && /^[A-Za-z0-9+/=]+$/.test(d.slice(0, 200)));
    limit('claude:' + ipOf(req), LIMIT_PER_HOUR); dailyCap();
    const startStream = () => { res.statusCode = 200; res.setHeader('content-type', 'application/x-ndjson; charset=utf-8'); res.setHeader('cache-control', 'no-store'); res.setHeader('x-accel-buffering', 'no'); started = true; };
    if (ai === 'gemini') {
      const out = await geminiStream({ prompt, imgs, effort, signal: ac.signal, onText: d => { if (!started) startStream(); line({ d }); } });
      if (!started) startStream();
      line({ done: true, text: out.text, model: out.model, stop: out.stop });
      return res.end();
    }
    const stream = anthropic().beta.messages.stream({
      model: MODEL,
      max_tokens: 32000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',                       // if Opus declines for policy reasons, Anthropic's recommended model answers instead
      output_config: { effort: ['low', 'medium', 'high'].includes(effort) ? effort : 'high' },
      messages: [{ role: 'user', content: [...imgs.map(data => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } })), { type: 'text', text: prompt }] }]
    }, { signal: ac.signal });
    startStream();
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
