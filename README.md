# AI Trader website

A public version of the AI Trader page. Anyone can open it in a browser, type a
ticker (AAPL, 005930, 삼성전자, BTC, USD/KRW...) and get charts, news, a quick
scorecard and a Claude Opus trade plan, in English or 한국어. Visitors don't need a
claude.ai account or any keys. The site's server holds your keys and makes the calls.

Everything a visitor triggers is billed to **your** accounts, so read
"Protect your bill" before you share the link.

## What you need

| Key | Needed? | What it does | Where to get it |
|---|---|---|---|
| `ANTHROPIC_API_KEY` | Required | Claude Opus writes the plans, the challenge replies, the 추천 ideas and the translations | Claude Console, platform.claude.com, then API keys. Console credits are separate from a claude.ai subscription. |
| `PARALLEL_API_KEY` | Recommended | News, "Facts from the web", Korean name search and the 추천 section | platform.parallel.ai, then API keys |
| `ALPHA_VANTAGE_API_KEY` | Optional | Not needed. Prices come from Yahoo Finance by default. If set, the markets Alpha Vantage covers (US, Canada, UK, Germany, India, China, Brazil, crypto, forex) use it first. | alphavantage.co |

Without a Parallel key the site still works, but plans are made from the charts
only and 추천 says that news search is not set up.

## What it costs

Rough figures, check current prices before you launch:

- One analysis is one Opus call with two chart images: about $0.10 to $0.30.
- One "Challenge the plan" message: about $0.05 to $0.20.
- Switching language on a finished plan: a few cents.
- 추천 ideas: one Opus call (about $0.10 to $0.30) plus 2 to 3 searches.
- Parallel search: a fraction of a cent per search, 2 to 3 searches per analysis.
- Hosting on Vercel Hobby or Render free: $0 for light traffic.

Claude Opus 5.5 is billed at $4 per million input tokens and $20 per million output tokens.

## Protect your bill (do this first)

1. **Set a spend limit in the Claude Console.** Open platform.claude.com, go to
   Settings, then Limits, and set a monthly spend limit you are comfortable with.
   With prepaid credits and auto-reload turned off, the site simply stops answering
   when the credits run out.
2. **Keep the site's own limits** (environment variables, defaults shown):
   - `LIMIT_PER_HOUR=20`: AI requests per visitor (IP address) per hour.
   - `DAILY_LIMIT=150`: AI requests per server instance per day, for everyone together.
   - `TOOL_LIMIT_PER_HOUR=400`: price and search requests per visitor per hour.
3. **Optional: add an access code.** Set `ACCESS_CODE=something-secret` and the page
   shows an "Access code" box. Only people you give the code to can use the site.
   Good for a private beta with friends.

The site's limits live in the server's memory. On Vercel each running instance
counts separately, and the counts reset when an instance restarts, so treat them
as speed bumps. The Console spend limit is the real cap.

## Deploy on Vercel (easiest)

You need a free Vercel account and Node.js 20 or newer on your computer.

1. Unzip this folder and open a terminal in it.
2. Run `npx vercel` and follow the prompts (log in, create a new project, keep the
   default settings). This makes a preview deployment.
3. In the Vercel dashboard open the project, then Settings, then Environment
   Variables, and add `ANTHROPIC_API_KEY`, `PARALLEL_API_KEY` and any limits you
   want to change. Apply them to Production.
4. Run `npx vercel --prod`. Vercel prints your public address,
   like `https://ai-trader-yourname.vercel.app`.

Prefer GitHub? Push this folder to a repository, then in Vercel choose
Add New, then Project, import the repository and add the same environment
variables before you deploy. Every push redeploys.

The included `vercel.json` serves `public/` as the site and gives the `api/`
functions up to 300 seconds, which long Opus answers can need.

## Deploy on Render, Railway, Fly.io or a VPS

Any host that runs Node 20+ works:

- Build command: `npm install`
- Start command: `npm start`
- Environment variables: the keys above, plus `TRUST_PROXY=1` so the per-visitor
  limit sees real visitor addresses behind the host's proxy.
- The server listens on `PORT` (the host sets it; 8787 locally).

Note that Render's free web services sleep when idle, so the first visit after a
quiet spell takes a little longer.

## Run it on your own computer

```
cp .env.example .env      # then put your keys in .env
npm install
npm start                 # open http://localhost:8787
```

## All settings

| Variable | Default | Meaning |
|---|---|---|
| `ANTHROPIC_API_KEY` | none | Required. Your Claude API key. |
| `PARALLEL_API_KEY` | none | News and web facts, name search, 추천. |
| `ALPHA_VANTAGE_API_KEY` | none | Optional price source for markets it covers. |
| `ACCESS_CODE` | none | If set, visitors must type this code to use the site. |
| `LIMIT_PER_HOUR` | 20 | AI requests per visitor per hour. |
| `DAILY_LIMIT` | 150 | AI requests per server instance per day. |
| `TOOL_LIMIT_PER_HOUR` | 400 | Price and search requests per visitor per hour. |
| `TRUST_PROXY` | off | Set to 1 on Render, Railway, Fly.io and similar hosts. Not needed on Vercel. |
| `PORT` | 8787 | Port for `npm start`. |

## How it works

- `public/index.html` is the same page as the claude.ai artifact. `public/web.js`
  connects it to this site's server instead of claude.ai.
- `lib/core.js` is the server. It only runs the requests the page itself makes:
  Yahoo Finance chart, quote, search and screener addresses, Parallel search,
  a fixed list of Alpha Vantage functions, and Opus prompts that start the way the
  page's prompts start. Anything else is refused, so the site can't be used as a
  free general-purpose Claude or web proxy.
- `api/*.js` are the Vercel functions; `server.js` runs the same code on any Node host.
- Model: `claude-opus-5-5`, with Anthropic's server-side fallback turned on. If
  Opus declines a request, Anthropic's recommended fallback model answers instead,
  and the plan shows which model wrote it.
- Answers stream to the browser as they are written.

## Updating the page

If the artifact page changes, rebuild the site's page from it:

```
python3 tools/build_from_artifact.py path/to/artifact/index.html public/index.html
```

Then redeploy.

## Before you go public

- **Not financial advice.** The page says so on every plan. It is an analysis
  tool; it does not place trades.
- **Local rules.** In some countries, publishing buy and sell calls to the public
  can count as investment advice that needs registration. In Korea, for example,
  check whether the service needs a 유사투자자문업 report to the Financial
  Services Commission. Keeping the site private with `ACCESS_CODE` avoids most of this.
- **Yahoo data.** Prices use Yahoo Finance's public web endpoints. They are free
  and unofficial, can change or rate-limit without notice, and Yahoo's terms limit
  commercial use. For a busy or commercial site, switch to a licensed data provider.
