// Small cookie helpers. Sealed values are split across up to four cookies
// because Microsoft refresh tokens can be close to the 4 KB cookie limit.
import { seal, open } from './crypto.js';

const CHUNK = 3600;
const MAX_CHUNKS = 4;

export function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

const attrs = (maxAgeSec, secure) =>
  `Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}; Max-Age=${maxAgeSec}`;

function append(res, list) {
  const prev = res.getHeader('Set-Cookie');
  const arr = prev ? (Array.isArray(prev) ? prev : [prev]) : [];
  res.setHeader('Set-Cookie', [...arr.filter((c) => !list.some((n) => c.split('=')[0] === n.split('=')[0])), ...list]);
}

export function setSecure(res, name, obj, { maxAgeSec, secure }) {
  const value = seal(obj);
  const chunks = [];
  for (let i = 0; i < value.length; i += CHUNK) chunks.push(value.slice(i, i + CHUNK));
  if (chunks.length > MAX_CHUNKS) throw new Error('Cookie value too large');
  const list = [];
  for (let i = 0; i < MAX_CHUNKS; i++) {
    list.push(i < chunks.length ? `${name}.${i}=${chunks[i]}; ${attrs(maxAgeSec, secure)}` : `${name}.${i}=; ${attrs(0, secure)}`);
  }
  append(res, list);
}

export function getSecure(req, name) {
  const c = parseCookies(req);
  let value = '';
  for (let i = 0; i < MAX_CHUNKS; i++) {
    const part = c[`${name}.${i}`];
    if (!part) break;
    value += part;
  }
  return value ? open(value) : null;
}

export function clearSecure(res, name, { secure }) {
  const list = [];
  for (let i = 0; i < MAX_CHUNKS; i++) list.push(`${name}.${i}=; ${attrs(0, secure)}`);
  append(res, list);
}
