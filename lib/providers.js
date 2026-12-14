// OAuth 2.0 authorization-code flow with PKCE for Microsoft and Google.
export function providers(env) {
  const tenant = env.MS_TENANT || 'organizations';
  return {
    microsoft: {
      id: 'microsoft',
      name: 'Microsoft 365',
      enabled: Boolean(env.MS_CLIENT_ID && env.MS_CLIENT_SECRET),
      clientId: env.MS_CLIENT_ID,
      clientSecret: env.MS_CLIENT_SECRET,
      authUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
      tokenUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
      // Read-only: profile, mail, calendar and Teams chats.
      scope: 'openid profile email offline_access User.Read Mail.Read Calendars.Read Chat.Read',
      extra: { response_mode: 'query', prompt: 'select_account' },
    },
    google: {
      id: 'google',
      name: 'Google',
      enabled: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      revokeUrl: 'https://oauth2.googleapis.com/revoke',
      // Read-only: profile, Gmail and Google Calendar.
      scope: 'openid email profile https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.readonly',
      extra: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
    },
  };
}

export function authorizeUrl(p, { redirectUri, state, challenge }) {
  const url = new URL(p.authUrl);
  const params = {
    client_id: p.clientId, response_type: 'code', redirect_uri: redirectUri, scope: p.scope,
    state, code_challenge: challenge, code_challenge_method: 'S256', ...p.extra,
  };
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

async function tokenRequest(p, params) {
  const body = new URLSearchParams({ client_id: p.clientId, client_secret: p.clientSecret, ...params });
  const res = await fetch(p.tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(json.error_description || json.error || `Token request failed (${res.status})`);
    err.code = json.error || 'token_error';
    err.status = res.status;
    throw err;
  }
  return json;
}

const msScope = (p) => (p.id === 'microsoft' ? { scope: p.scope } : {});

export const exchangeCode = (p, { code, redirectUri, verifier }) =>
  tokenRequest(p, { grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier, ...msScope(p) });

export const refreshToken = (p, rt) =>
  tokenRequest(p, { grant_type: 'refresh_token', refresh_token: rt, ...msScope(p) });

// The ID token comes straight from the provider's token endpoint over TLS,
// so its claims can be read without re-checking the signature.
export function idClaims(idToken) {
  try {
    return JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return {};
  }
}

export async function revoke(p, token) {
  if (!p.revokeUrl || !token) return;
  try {
    await fetch(p.revokeUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
    });
  } catch { /* best effort */ }
}
