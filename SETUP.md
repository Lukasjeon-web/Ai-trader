# Spark & Co website: setup

Spark is a personal assistant on its own website. People sign in with **Microsoft 365** (Outlook, Calendar, Teams) or **Google** (Gmail, Calendar), press the blue spark, and Spark tells them what matters today, out loud if they like. They can then ask follow-up questions by typing or speaking.

- **AI:** Microsoft Azure OpenAI, in your own Azure account.
- **Read-only:** Spark can't send, change or delete anything.
- **No database:** nothing is stored on the server. Each person's sign-in is kept in an encrypted cookie in their own browser.
- **Hosting:** a small Node.js app on Render (free plan), deployed from this GitHub project.

---

## What you need

| | What | Cost |
|---|---|---|
| 1 | An **Azure** account with an **Azure OpenAI** resource and a chat-model deployment | Pay per use |
| 2 | A **Microsoft Entra** app registration (for Microsoft sign-in) | Free |
| 3 | A **Google Cloud** OAuth client (for Google sign-in, optional) | Free; see the Google note below |
| 4 | A **Render** account, where the site runs | Free plan |

---

## Step 1: Azure OpenAI

1. In the Azure portal, create an **Azure OpenAI** resource (it may appear under **Azure AI Foundry**).
2. Deploy a chat model, for example a current GPT "mini" model, and note its **deployment name**.
3. From the resource's **Keys and Endpoint** page, copy the **endpoint** and a **key**.
4. Keep them for Step 5.

Spark calls the v1 Chat Completions API (`/openai/v1/chat/completions`) and asks for JSON output, so pick a model that supports JSON mode.

## Step 2: Microsoft sign-in

1. Azure portal → **Microsoft Entra ID** → **App registrations** → **New registration**.
2. **Name:** Spark.
3. **Supported account types:**
   - For your own company only, pick **single tenant**, then set `MS_TENANT` to your tenant ID.
   - For any company, pick **multitenant** and keep `MS_TENANT=organizations`.
4. **Redirect URI:** platform **Web**, address `https://YOUR-SITE.onrender.com/auth/microsoft/callback`. Add `http://localhost:3000/auth/microsoft/callback` too, for testing.
5. **Certificates & secrets** → **New client secret**. Keep the secret value and the **Application (client) ID** for Step 5.

Shortcut: `bash create-microsoft-signin.sh https://YOUR-SITE.onrender.com` in Azure Cloud Shell does steps 1 to 6 and prints both values.
6. **API permissions** → Microsoft Graph → **Delegated**. Add:
   - `User.Read`, `Mail.Read`, `Calendars.Read`, `Chat.Read`
   - `offline_access`, `openid`, `profile`, `email`
7. If your company's settings stop people approving apps themselves, select **Grant admin consent**.

Teams chats only work with work or school accounts, not personal Microsoft accounts.

## Step 3: Google sign-in (optional)

1. Google Cloud console → create a project.
2. **APIs & Services** → enable the **Gmail API** and the **Google Calendar API**.
3. **OAuth consent screen:**
   - Type **External**.
   - Add the scopes `gmail.readonly` and `calendar.readonly`.
   - Add your Privacy page (`https://YOUR-SITE.onrender.com/privacy`) and Terms page.
4. **Credentials** → **Create OAuth client ID** → type **Web application**. Add the redirect URI `https://YOUR-SITE.onrender.com/auth/google/callback`, plus the `localhost` version.
5. Keep the client ID and secret for Step 5.

**Important:** while the app is in **Testing** mode, only the test users you add (up to 100) can sign in. To open Gmail access to everyone, Google requires app verification. Because Gmail is a restricted scope, that includes an independent security assessment, which takes time and costs money. Microsoft sign-in has no such step.

## Step 4: Run it on your computer (optional)

```bash
npm install
cp .env.example .env      # then fill in .env
npm start                 # open http://localhost:3000
npm test                  # optional: 13 automated checks
```

The console shows whether Microsoft, Google and Azure OpenAI are ready. Anything not set up is shown as "Not set up yet" on the site.

## Step 5: Add your keys on Render

The site runs on Render's free plan. To switch on sign-in and the AI, open the **Render Dashboard**, choose the **spark-co** service, then **Environment**. Fill in:

| Name | Value |
|---|---|
| `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_DEPLOYMENT` | From Step 1 |
| `MS_CLIENT_ID`, `MS_CLIENT_SECRET` | From Step 2. Or run `bash create-microsoft-signin.sh https://YOUR-SITE.onrender.com` in Azure Cloud Shell, which prints both |
| `MS_TENANT` | Already `organizations`. Change it to your tenant ID to allow only your company |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional, from Step 3 |
| `CONTACT_EMAIL` | Shown on the Privacy and Terms pages |

Save, and Render restarts the site. `SESSION_SECRET` is created for you automatically.

**Free plan note:** the site goes to sleep after 15 minutes without visitors. The next visit wakes it in about a minute. Render's paid plans stay awake.

---

## How it works

| Address | What it does |
|---|---|
| `/` | The Spark page |
| `/auth/microsoft`, `/auth/google` | Sign in (OAuth with PKCE). The refresh token is sealed with AES-256-GCM into an HttpOnly cookie |
| `/auth/<provider>/disconnect` | Clears the cookie; for Google, also revokes access |
| `/api/me` | Which accounts this browser has connected |
| `/api/brief` | Reads the last 24 hours of mail and chats plus today's calendar, then asks Azure OpenAI for the summary |
| `/api/ask` | Answers a question from the last 3 days of mail and chats plus the next 7 days of calendar |
| `/privacy`, `/terms` | Legal pages, filled in with `COMPANY_NAME` and `CONTACT_EMAIL` |

**Security**
- Read-only permissions only.
- Sign-in uses state and PKCE checks.
- Cookies are encrypted, HttpOnly and SameSite=Lax.
- Requests from other sites are rejected.
- Strict security headers (CSP), and rate limits on the AI endpoints.
- Email text is treated as data. The AI has no tools, so it cannot act on instructions hidden in an email.

**Voice:** reading aloud and speaking questions use the browser's built-in speech features. Voice input works in Chrome, Edge and Safari; the mic button is hidden where it isn't supported.

## Files

```
server.js            web server and routes
lib/providers.js     Microsoft and Google sign-in
lib/microsoft.js     reads Outlook mail, calendar and Teams chats (Microsoft Graph)
lib/google.js        reads Gmail and Google Calendar
lib/ai.js            Azure OpenAI summary and answers
lib/crypto.js        cookie encryption
public/              the website (index.html, app.js, privacy.html, terms.html, logo)
test/                automated tests with simulated services
```

## Before you launch

- Fill in `CONTACT_EMAIL` and have someone qualified review the Privacy and Terms pages for your country.
- Payments are not included yet. Stripe can be added later for the $10 a month plan.
- Third-party code: Lenis smooth scrolling (MIT licence, `public/vendor/LENIS-LICENSE.txt`).
