# AI Trader website

A public version of the AI Trader page. Anyone can open it in a browser, type a
ticker (AAPL, 005930, 삼성전자, BTC, USD/KRW...) and get charts, news, a quick
scorecard and an AI trade plan, in English or 한국어, plus "Challenge the plan" and
추천 stock ideas. Visitors don't need an account or any keys: the site's server holds
your key and makes the calls.

It can run **completely free**: Google Gemini's free tier for the AI, Yahoo Finance
for prices, Google News for headlines, Naver Finance for Korean news with article
text, key numbers (PER, foreign/institution buying, broker targets), Korean name
search for stocks worldwide (엔비디아 → NVDA, 텐센트 → 0700.HK) and Korean top movers,
and Vercel's free Hobby plan for hosting.

## What you need

| Key | Needed? | What it does | Where to get it |
|---|---|---|---|
| `GEMINI_API_KEY` | Required (free) | Google Gemini writes the plans, challenge replies, 추천 ideas and translations | [aistudio.google.com](https://aistudio.google.com), then Get API key. No card needed. |
| `ANTHROPIC_API_KEY` | Optional (paid) | Use Claude Opus instead of Gemini. Sharper plans, about $0.10 to $0.30 each. | platform.claude.com, then API keys (needs prepaid credit) |
| `PARALLEL_API_KEY` | Optional (paid) | Richer web search for news, facts and 추천 instead of Google News headlines | platform.parallel.ai |
| `ALPHA_VANTAGE_API_KEY` | Optional | Not needed; prices come from Yahoo Finance | alphavantage.co |

If both AI keys are set, Claude is used. Set `AI_PROVIDER=gemini` to force Gemini.

## Gemini free tier: what to know

- **Free, with daily limits.** The free tier allows a limited number of requests per
  minute and per day, shared by everyone who uses your site. When it runs out,
  visitors see "The site's free AI limit is used up for now" until it resets
  (daily limits reset at midnight Pacific time). You can see your limits in
  Google AI Studio.
- **Google may use free-tier prompts and answers to improve its products.** Don't put
  anything private into the page.
- The model is `gemini-3.8-flash`. Change it with `GEMINI_MODEL` if Google renames it.

## Deploy on Vercel (free)

1. Open vercel.com/new and choose **Continue with GitHub**.
2. Import this repository.
3. Keep the preset **Other** and the default build settings.
4. Under **Environment Variables**, add `GEMINI_API_KEY` with your key.
5. Press **Deploy**. Vercel shows your address, like `https://ai-trader-xxxx.vercel.app`.

To change a key later: Project → Settings → Environment Variables, then
Deployments → ⋯ → Redeploy.

The included `vercel.json` serves `public/` as the site and gives the `api/`
functions up to 300 seconds for long answers.

## Other hosts (Render, Railway, Fly.io, a VPS)

- Build command: `npm install`
- Start command: `npm start`
- Environment variables: your keys, plus `TRUST_PROXY=1` so the per-visitor limit
  sees real visitor addresses.

## Run it on your own computer

```
cp .env.example .env      # then put your key in .env
npm install
npm start                 # open http://localhost:8787
```

## Limits that protect your quota or bill

| Variable | Default | Meaning |
|---|---|---|
| `LIMIT_PER_HOUR` | 20 | AI requests per visitor (IP address) per hour |
| `DAILY_LIMIT` | 150 | AI requests per server instance per day, everyone together |
| `TOOL_LIMIT_PER_HOUR` | 400 | Price and news requests per visitor per hour |
| `ACCESS_CODE` | none | If set, visitors must type this code to use the site |

These counts live in server memory, so on Vercel they are per instance and reset
when an instance restarts. If you use Claude, also set a monthly spend limit in the
Claude Console (Settings → Limits), which is the real cap.

## How it works

- `public/index.html` is the claude.ai artifact page; `public/web.js` connects it to
  this site's server instead of claude.ai.
- `lib/core.js` is the server. It only runs the requests the page itself makes
  (Yahoo Finance data, news search, a fixed set of prompts), so the site can't be
  used as a free general-purpose chatbot or web proxy.
- `api/*.js` are the Vercel functions; `server.js` runs the same code on any Node host.
- To rebuild the page after the artifact changes:
  `python3 tools/build_from_artifact.py path/to/artifact/index.html public/index.html`

## Before you go public

- **Not financial advice.** The page says so on every plan. It does not place trades.
- **Local rules.** In some countries, publishing buy and sell calls to the public can
  count as investment advice that needs registration. In Korea, check whether the
  service needs a 유사투자자문업 report. `ACCESS_CODE` keeps the site private.
- **Free data sources.** Yahoo Finance, Google News and Naver Finance are used through
  their public web endpoints. They are unofficial, can change or rate-limit without
  notice, and their terms limit commercial use. For a busy or commercial site, use
  licensed data.
