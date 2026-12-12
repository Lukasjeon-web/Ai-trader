// Website adapter: gives the page the same `window.claude.use('mcp' | 'sample')` interface it had on claude.ai,
// but every call goes to this site's own server (/api/*), which holds the API keys.
(() => {
  const site = window.__site = { claude: true, av: false, search: false, accessCode: false, ready: false };
  const cfg = fetch('/api/config', { cache: 'no-store' }).then(r => r.json()).then(c => Object.assign(site, c, { ready: true })).catch(() => Object.assign(site, { ready: true }));
  // Footer: name the news source and AI this site actually uses (the page translates it in Korean mode).
  cfg.then(() => {
    const n = document.getElementById('srcNote'); if (!n || !site.ai) return;
    const news = site.searchKind === 'parallel' ? 'Parallel web search' : 'Google News and Naver', ai = site.ai === 'claude' ? 'Claude Opus by Anthropic' : 'Google Gemini';
    n.textContent = `Prices: Yahoo Finance. News: ${news}. AI: ${ai}. Analysis only, not financial advice: nothing here is a recommendation to buy or sell.`;
  });
  const KEY = 'aiTraderAccess';
  const headers = () => ({ 'content-type': 'application/json', 'x-access-code': localStorage.getItem(KEY) || '' });
  cfg.then(() => {
    const box = document.getElementById('acode'); if (!box || !site.accessCode) return;
    box.hidden = false; box.value = localStorage.getItem(KEY) || '';
    box.addEventListener('input', () => localStorage.setItem(KEY, box.value.trim()));
  });
  const toErr = async res => {
    let j = null; try { j = await res.json(); } catch {}
    return Object.assign(new Error((j && j.error && j.error.message) || `The server answered ${res.status}.`), { code: (j && j.error && j.error.code) || 'site_error' });
  };
  const aborted = e => e && (e.name === 'AbortError' || e.code === 'cancelled');
  const stopped = () => Object.assign(new Error('Stopped'), { code: 'cancelled' });
  const memo = new Map();
  const mcp = {
    async callTool(server, tool, input, opts = {}) {
      await cfg;
      const k = JSON.stringify([server, tool, input]), ttl = opts.cache && opts.cache.staleTime, hit = memo.get(k);
      if (ttl && hit && Date.now() - hit.t < ttl) return { payload: hit.v, cache: true };
      let res;
      try { res = await fetch('/api/tool', { method: 'POST', headers: headers(), body: JSON.stringify({ server, tool, input }), signal: opts.signal }); }
      catch (e) { if (aborted(e)) throw stopped(); throw Object.assign(new Error('Could not reach the server. Check your connection.'), { code: 'site_error' }); }
      if (!res.ok) throw await toErr(res);
      const v = await res.json();
      if (ttl) { memo.set(k, { t: Date.now(), v }); if (memo.size > 200) memo.delete(memo.keys().next().value); }
      return { payload: v };
    }
  };
  const b64 = blob => new Promise((ok, bad) => { const fr = new FileReader(); fr.onload = () => ok(String(fr.result).split(',')[1] || ''); fr.onerror = bad; fr.readAsDataURL(blob); });
  const sample = async (prompt, opts = {}) => {
    await cfg;
    const images = await Promise.all((opts.images || []).filter(Boolean).map(b64));
    let res;
    try { res = await fetch('/api/claude', { method: 'POST', headers: headers(), body: JSON.stringify({ prompt, images, effort: opts.effort || 'high' }), signal: opts.signal }); }
    catch (e) { if (aborted(e)) throw stopped(); throw Object.assign(new Error('Could not reach the server. Check your connection.'), { code: 'site_error' }); }
    if (!res.ok) throw await toErr(res);
    const rd = res.body.getReader(), dec = new TextDecoder();
    let buf = '', text = '', fin = null;
    try {
      for (;;) {
        const { value, done } = await rd.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const ln = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!ln) continue;
          const m = JSON.parse(ln);
          if (m.error) throw Object.assign(new Error(m.error.message), { code: m.error.code });
          if (m.reset) text = '';
          if (m.d) { text += m.d; if (opts.onText) opts.onText({ text }); }
          if (m.done) fin = m;
        }
      }
    } catch (e) { if (aborted(e)) throw stopped(); throw e; }
    if (!fin) throw Object.assign(new Error('The answer was cut off. Try again.'), { code: 'site_error' });
    return { text: fin.text, modelApplied: fin.model };
  };
  sample.limits = async () => ({ images: true });
  window.claude = { use: async name => name === 'mcp' ? mcp : name === 'sample' ? sample : null };
})();
