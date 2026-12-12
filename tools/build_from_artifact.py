"""Build public/index.html for the website from the claude.ai artifact page.

Usage: python3 tools/build_from_artifact.py ../web/index.html public/index.html
The artifact page talks to claude.ai (window.claude.use). The website keeps that code and adds
public/web.js, which answers the same calls through this site's own /api server.
"""
import sys
src, dst = sys.argv[1], sys.argv[2]
s = open(src, encoding='utf-8').read()
def rep(a, b, cnt=1):
    global s
    c = s.count(a)
    assert c == cnt, (c, a[:100])
    s = s.replace(a, b)
import re
# head: plain meta description, favicon, adapter script
s, k = re.subn(r'<meta name="claude:search" content="[^"]*">',
  '<meta name="description" content="AI Trader: type any stock, ETF, crypto or currency ticker (US, Korea and more) and get live charts, news and a Claude Opus trade plan you can challenge, in English or Korean. Analysis only, not financial advice.">\n'
  '<meta property="og:title" content="AI Trader"><meta property="og:description" content="Type a ticker, get charts, news and an AI trade plan. English / 한국어.">\n'
  '<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 32 32%22%3E%3Crect width=%2232%22 height=%2232%22 rx=%226%22 fill=%22%230b0b0b%22/%3E%3Cpath d=%22M5 22l7-7 5 4 10-10%22 stroke=%22%235fe39a%22 stroke-width=%223%22 fill=%22none%22/%3E%3C/svg%3E">', s)
assert k == 1
rep('<script>\n{\nconst AV =', '<script src="web.js"></script>\n<script>\n{\nconst AV =')
# access code box (shown only when the site owner sets ACCESS_CODE)
rep('<div class="links" id="links"></div></div>', '<input id="acode" type="password" autocomplete="off" placeholder="Access code" aria-label="Access code" hidden style="max-width:150px;min-height:40px"><div class="links" id="links"></div></div>')
# footer
rep('<p class="note">Prices: Alpha Vantage first, then Yahoo Finance through Parallel Search for other markets (Korea, Japan, Hong Kong, Australia, Europe and more) or when Alpha Vantage is out of requests. News and facts: Parallel web search. Analysis only, not financial advice.</p>',
    '<p class="note" id="srcNote">Prices: Yahoo Finance. News: Google News. AI: Google Gemini. Analysis only, not financial advice: nothing here is a recommendation to buy or sell.</p>')
# website: no per-browser Alpha Vantage quota line; Yahoo unless the site has an Alpha Vantage key
rep("const showQuota = () => {", "const showQuota = () => { if (window.__site) { $('quota').textContent = ''; return; }")
rep("const loadPrices = async r => {\n  if (r.src === 'av') {", "const useAV = r => r.src === 'av' && !(window.__site && !window.__site.av);\nconst loadPrices = async r => {\n  if (useAV(r)) {")
rep("step('px', 'run', r.src === 'av' ? 'Loading · Alpha Vantage' : 'Loading 2 years · Yahoo');", "step('px', 'run', useAV(r) ? 'Loading · Alpha Vantage' : 'Loading 2 years · Yahoo');")
rep("const loadNews = async r => {\n", "const loadNews = async r => {\n  if (window.__site && window.__site.ready && !window.__site.search) return { news: [], facts: [], note: 'News search is not set up on this site yet, so this plan is from the charts only.' };\n")
rep("  if (psDown) { iStat('추천 needs the Parallel Search connector. Add it in claude.ai Settings → Connectors, then try again.', true); return; }",
    "  if (psDown || (window.__site && window.__site.ready && !window.__site.search)) { iStat('추천 needs news search, which is not set up on this site yet.', true); return; }")
rep("const explain = e => {\n  const c = e && e.code;", "const explain = e => {\n  const c = e && e.code;\n  if (['site_key', 'site_credit', 'site_limit', 'access_code', 'refusal', 'too_big', 'bad_request', 'rate_limited'].includes(c)) return e.message;")
rep("setStatus('Connecting to Alpha Vantage and Claude…');", "setStatus('Starting…');")
# the site's server fetches Yahoo itself
rep("src: 'Yahoo via Parallel' }", "src: 'Yahoo Finance' }", 3)
# free news results carry the publisher's name; show it instead of news.google.com
rep('source: host(x.url)', 'source: x.source || host(x.url)', 2)
# Korean name search covers every market Naver lists (엔비디아 → NVDA, 텐센트 → 0700.HK), not only Korean codes
rep("date: x.publish_date || '', text: (x.excerpts || []).join(' ').replace(/\\s+/g, ' ').slice(0, 700) }));", "date: x.publish_date || '', text: (x.excerpts || []).join(' ').replace(/\\s+/g, ' ').slice(0, 700), symbol: String(x.symbol || ''), kname: String(x.kname || ''), region: String(x.region || '') }));")
rep("  const res = await webSearch(`${q} 주식의 한국거래소 6자리 종목코드`, [`${q} 종목코드`, `${q} 주가`], 24 * 60);\n", "  const res = await webSearch(`${q} 주식의 한국거래소 6자리 종목코드`, [`${q} 종목코드`, `${q} 주가`], 24 * 60);\n  const direct = res.filter(x => /^[A-Z0-9^][A-Z0-9.\\-=\\/^]{0,15}$/.test(x.symbol));\n  if (direct.length) return direct.slice(0, 8).map(x => ({ sym: x.symbol, name: /^\\d{6}$/.test(x.symbol) ? x.kname || q : '', kname: x.kname || q, region: x.region || '' }));\n")
rep("ms.forEach(x => remember([{ ...x, sym: x.sym + '.KS' }, { ...x, sym: x.sym + '.KQ' }]));", "ms.forEach(x => remember(/^\\d{6}$/.test(x.sym) ? [{ ...x, sym: x.sym + '.KS' }, { ...x, sym: x.sym + '.KQ' }] : [x]));")
rep("`<button type=\"button\" data-t=\"${esc(x.sym)}\">${esc(x.sym)} · ${esc(x.name)} · Korea</button>`", "`<button type=\"button\" data-t=\"${esc(x.sym)}\">${esc(x.sym)} · ${esc(x.kname || x.name)} · ${esc(x.region || L('Korea', '한국'))}</button>`")
# one clear match (삼성전자, 엔비디아): analyze it right away instead of asking to pick
rep("      const ms = await searchSymbols(r.q);\n", "      const ms = await searchSymbols(r.q);\n      if (ms.length === 1) { setTimeout(() => { $('tk').value = ms[0].sym; $('dym').innerHTML = ''; $('form').requestSubmit(); }, 0); return; }\n")
rep('<button type="button" class="ex">삼성전자</button>.</p>', '<button type="button" class="ex">삼성전자</button> · <button type="button" class="ex">엔비디아</button> · <button type="button" class="ex">테슬라</button>.</p>')
# parents and other first-time visitors: open in Korean on Korean devices (a saved choice still wins)
rep("let LANG = store.get('aiTraderLang') === 'ko' ? 'ko' : 'en';", "let LANG = (store.get('aiTraderLang') || (/^ko\\b/i.test(navigator.language || '') ? 'ko' : 'en')) === 'ko' ? 'ko' : 'en';")
# phone home screen: app name, icon and colour
s = s.replace('<link rel="icon" ', '<link rel="manifest" href="manifest.webmanifest"><link rel="apple-touch-icon" href="icon-180.png"><meta name="theme-color" content="#0b0b0b"><meta name="apple-mobile-web-app-title" content="AI Trader">\n<link rel="icon" ', 1)
# Korean for the website-only text
rep("const KOP = [", """Object.assign(KO, {
  "This site's Gemini API key is missing or not working. The site owner needs to check it.": '이 사이트의 Gemini API 키가 없거나 작동하지 않습니다. 사이트 운영자가 확인해야 합니다.',
  "The site's free AI limit is used up for now. Try again in a few minutes, or tomorrow.": '이 사이트의 무료 AI 사용량을 지금은 다 썼습니다. 몇 분 뒤나 내일 다시 시도하세요.',
  'The AI is busy right now. Wait a minute and try again.': 'AI가 지금 바쁩니다. 잠시 뒤 다시 시도하세요.',
  'The AI declined to answer this request.': 'AI가 이 요청에 답하지 않았습니다.',
  "This site's AI key is missing. The site owner needs to add GEMINI_API_KEY (free) or ANTHROPIC_API_KEY.": '이 사이트의 AI 키가 없습니다. 사이트 운영자가 GEMINI_API_KEY(무료) 또는 ANTHROPIC_API_KEY를 추가해야 합니다.',
  'Access code': '접근 코드', 'Starting…': '시작하는 중…',
  'News search is not set up on this site yet, so this plan is from the charts only.': '이 사이트에는 아직 뉴스 검색이 설정되지 않아 이 플랜은 차트만 보고 만들었습니다.',
  '추천 needs news search, which is not set up on this site yet.': '추천에는 뉴스 검색이 필요한데, 이 사이트에는 아직 설정되지 않았습니다.',
  "This site's Claude API key is missing or not working. The site owner needs to check it.": '이 사이트의 Claude API 키가 없거나 작동하지 않습니다. 사이트 운영자가 확인해야 합니다.',
  "This site's Anthropic account is out of credit. The site owner needs to add credit.": '이 사이트의 Anthropic 계정 크레딧이 떨어졌습니다. 사이트 운영자가 크레딧을 충전해야 합니다.',
  "This site reached today's AI limit. Try again tomorrow.": '이 사이트의 오늘 AI 사용 한도에 도달했습니다. 내일 다시 시도하세요.',
  'This site needs an access code. Type it in the box at the top of the page.': '이 사이트는 접근 코드가 필요합니다. 페이지 맨 위 칸에 입력하세요.',
  'Claude declined to answer this request.': 'Claude가 이 요청에 답하지 않았습니다.', 'The request is too large.': '요청이 너무 큽니다.', 'This request is not one the site makes.': '이 사이트에서 보내는 요청이 아닙니다.',
  'Could not reach the server. Check your connection.': '서버에 연결하지 못했습니다. 인터넷 연결을 확인하세요.', 'The answer was cut off. Try again.': '답변이 중간에 끊겼습니다. 다시 시도하세요.'
});
KO_SITE_PATTERNS: null;
const KOP = [
  [/^You reached this site's limit of (\\d+) AI requests per hour\\. Try again later\\.$/, '이 사이트의 시간당 AI 요청 한도($1회)에 도달했습니다. 나중에 다시 시도하세요.'],
  [/^Prices: Yahoo Finance\\. News: (.+?)\\. AI: (.+?)\\. Analysis only, not financial advice: nothing here is a recommendation to buy or sell\\.$/, '가격: Yahoo Finance. 뉴스: $1. AI: $2. 분석용일 뿐 투자 조언이 아니며, 어떤 내용도 매수나 매도 권유가 아닙니다.'],""")
s = s.replace("KO_SITE_PATTERNS: null;\n", "")
# the site's AI can be Gemini or Claude, so the page says "AI" instead of "Opus"
s = s.replace('a Claude Opus trade plan', 'an AI trade plan').replace('Opus', 'AI')
assert 'Opus' not in s
open(dst, 'w', encoding='utf-8').write(s)
print('built', dst, len(s))
