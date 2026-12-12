// Run the website on any Node host (Render, Railway, Fly.io, a VPS, or your own computer):
//   npm install && npm start      then open http://localhost:8787
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// Load .env if present (simple KEY=value lines), without overriding real environment variables.
if (existsSync(path.join(here, '.env'))) for (const l of readFileSync(path.join(here, '.env'), 'utf8').split(/\r?\n/)) {
  const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/); if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
}
const { handleConfig, handleTool, handleClaude } = await import('./lib/core.js');
const PUB = path.join(here, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/api/config') return handleConfig(req, res);
  if (url.pathname === '/api/tool') return handleTool(req, res);
  if (url.pathname === '/api/claude') return handleClaude(req, res);
  let p; try { p = decodeURIComponent(url.pathname); } catch { res.statusCode = 400; return res.end('Bad request'); }
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(PUB, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(PUB)) { res.statusCode = 403; return res.end('Forbidden'); }
  try { const data = await readFile(file); res.setHeader('content-type', TYPES[path.extname(file)] || 'application/octet-stream'); res.end(data); }
  catch { res.statusCode = 404; res.end('Not found'); }
});
server.requestTimeout = 0; server.headersTimeout = 65000;
const port = +process.env.PORT || 8787;
server.listen(port, () => console.log(`AI Trader running on http://localhost:${port}`));
