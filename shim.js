/* Connects The Friday Night Game to free services when it runs on Netlify:
   Supabase (games, scores, videos), a Netlify function that calls Gemini (AI),
   the browser's own voice (voiceover) and normal file downloads (PDFs). */
(function(){
  const C = window.FNG_CONFIG || null;
  const ready = C ? Promise.resolve({ url: C.supabaseUrl || '', key: C.supabaseKey || '', ai: !!(C.supabaseUrl && C.supabaseKey) }) : fetch('/api/config').then(r => r.json()).catch(() => ({}));
  window.__base = (C && C.base) || null;
  window.__baseUrl = location.origin + (window.__base || location.pathname.replace(/index\.html$/, ''));
  const lsGet = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
  let uid = lsGet('fng-id'); if (!uid) { uid = 'p' + Math.random().toString(36).slice(2, 12); lsSet('fng-id', uid); }
  const clone = x => JSON.parse(JSON.stringify(x));
  function merge(a, b){ for (const k in b){ if (b[k] && typeof b[k]==='object' && !Array.isArray(b[k]) && a[k] && typeof a[k]==='object' && !Array.isArray(a[k])) merge(a[k], b[k]); else a[k] = b[k]; } return a; }

  async function makeDb(cfg){
    const auth = /^eyJ/.test(cfg.key) ? { Authorization: 'Bearer ' + cfg.key } : {};
    const H = Object.assign({ apikey: cfg.key, 'Content-Type': 'application/json' }, auth);
    const base = cfg.url.replace(/\/$/, '') + '/rest/v1/docs';
    const err = code => { const e = new Error(code); e.code = code; return e; };
    async function call(url, opts){ let r; try { r = await fetch(url, opts); } catch (e) { throw err('unavailable'); } if (!r.ok) throw err(r.status===429?'resource_exhausted':r.status>=500?'unavailable':'invalid_argument'); const t = await r.text(); return t ? JSON.parse(t) : null; }
    const parentOf = p => p.split('/').slice(0, -1).join('/');
    const getRow = async p => (await call(base + '?select=data&path=eq.' + encodeURIComponent(p), { headers: H }))[0];
    const put = (p, d) => call(base, { method: 'POST', headers: Object.assign({ Prefer: 'resolution=merge-duplicates,return=minimal' }, H), body: JSON.stringify({ path: p, parent: parentOf(p), data: d, updated_at: new Date().toISOString() }) });
    const listeners = new Set();
    const poke = () => listeners.forEach(f => f());
    setInterval(() => { if (!document.hidden) poke(); }, 3000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) poke(); });
    const snap = (p, row) => ({ id: p.split('/').pop(), exists: !!row, data: () => row ? clone(row.data) : undefined, metadata: { fromCache: false, hasPendingWrites: false } });
    function watch(load, next, error){
      let last = null, dead = false;
      const run = async () => { try { const v = await load(); const k = JSON.stringify(v.key); if (k !== last){ last = k; next(v.snap); } } catch (e) { if (e.code === 'invalid_argument'){ dead = true; listeners.delete(run); error && error(e); } } };
      listeners.add(run); run();
      return () => { dead = true; listeners.delete(run); };
    }
    function doc(p){
      return { id: p.split('/').pop(), path: p,
        get: async () => snap(p, await getRow(p)),
        set: async d => { await put(p, clone(d)); poke(); },
        update: async d => { const row = await getRow(p); if (!row) throw err('invalid_argument'); await put(p, merge(row.data, clone(d))); poke(); },
        delete: async () => { await call(base + '?path=eq.' + encodeURIComponent(p), { method: 'DELETE', headers: H }); poke(); },
        onSnapshot: (next, error) => watch(async () => { const row = await getRow(p); return { key: row ? row.data : null, snap: snap(p, row) }; }, next, error),
        collection: c => coll(p + '/' + c) };
    }
    function coll(c, filters){
      filters = filters || [];
      const fetchAll = async () => {
        const rows = await call(base + '?select=path,data&parent=eq.' + encodeURIComponent(c), { headers: H });
        const docs = rows.filter(r => filters.every(([f, v]) => r.data && r.data[f] === v)).map(r => snap(r.path, r));
        return docs;
      };
      const q = {
        path: c,
        doc: id => doc(c + '/' + (id || Math.random().toString(36).slice(2))),
        add: async d => { const r = doc(c + '/' + Math.random().toString(36).slice(2)); await r.set(d); return r; },
        where: (f, op, v) => coll(c, filters.concat([[f, v]])),
        orderBy: () => q, limit: () => q,
        get: async () => { const docs = await fetchAll(); return { docs, size: docs.length, empty: !docs.length, docChanges: () => [], metadata: { fromCache: false } }; },
        onSnapshot: (next, error) => watch(async () => { const docs = await fetchAll(); return { key: docs.map(d => [d.id, d.data()]), snap: { docs, size: docs.length, empty: !docs.length, docChanges: () => [], metadata: { fromCache: false } } }; }, next, error)
      };
      return q;
    }
    return { doc, collection: c => coll(c) };
  }

  const sample = Object.assign(async (input, opts) => { const v = await sample.raw(input, opts); return { text: v, truncated: false }; }, {
    raw: async (input, opts) => {
      const prompt = typeof input === 'string' ? input : input.map(m => m.content).join('\n\n');
      if (C && C.supabaseUrl && C.supabaseKey) {
        let lastErr;
        for (let i = 0; i < 2; i++) {
          let r, j;
          try {
            r = await fetch(C.supabaseUrl.replace(/\/$/, '') + '/functions/v1/ai', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json', apikey: C.supabaseKey }, /^eyJ/.test(C.supabaseKey) ? { Authorization: 'Bearer ' + C.supabaseKey } : {}), body: JSON.stringify({ prompt, search: !!(opts && opts.search), topics: (opts && opts.topics) || [] }), signal: opts && opts.signal });
            j = await r.json().catch(() => ({}));
          } catch (err) { if (err && err.name === 'AbortError') throw err; lastErr = err; continue; }
          if (r.ok) return j.text || '';
          lastErr = new Error(j.error || 'AI error'); lastErr.code = r.status === 429 ? 'rate_limited' : 'unavailable';
          if (r.status < 500) throw lastErr;
        }
        throw lastErr || new Error('AI error');
      }
      const r = await fetch('/api/ai', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt }), signal: opts && opts.signal });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { const e = new Error(j.error || 'AI error'); e.code = r.status === 429 ? 'rate_limited' : 'unavailable'; throw e; }
      return j.text || '';
    },
    json: async (input, opts) => { const t = await sample.raw(input, opts); const m = t.match(/[\[{][\s\S]*[\]}]/); return JSON.parse(m ? m[0] : t); }
  });

  const caps = ready.then(async cfg => {
    const out = {};
    if (cfg.url && cfg.key){
      out.db = await makeDb(cfg);
      const H = Object.assign({ apikey: cfg.key }, /^eyJ/.test(cfg.key) ? { Authorization: 'Bearer ' + cfg.key } : {});
      const store = cfg.url.replace(/\/$/, '') + '/storage/v1/object';
      window.__blobBase = store + '/public/videos/';
      out.assets = { upload: async blob => {
        if (blob.size > 45 * 1024 * 1024) { const e = new Error('Video too large (45 MB max)'); e.code = 'too_large'; throw e; }
        const ext = ((blob.name || '').split('.').pop() || 'mp4').toLowerCase().replace(/[^a-z0-9]/g, '') || 'mp4';
        const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + '.' + ext;
        const r = await fetch(store + '/videos/' + id, { method: 'POST', headers: Object.assign({ 'Content-Type': blob.type || 'video/mp4' }, H), body: blob });
        if (!r.ok) throw new Error('Upload failed');
        return { id, url: window.__blobBase + id, sizeBytes: blob.size, contentType: blob.type };
      } };
    }
    if (cfg.ai) out.sample = sample;
    return out;
  });

  const user = {
    id: async () => uid,
    me: async () => ({ id: uid, name: lsGet('fng-name') || '' }),
    can: async () => true,
    canEdit: async () => lsGet('fng-host') === '1',
    isOwner: async () => lsGet('fng-host') === '1',
    profiles: async () => ({})
  };
  const downloads = { save: async ({ filename, data }) => {
    const blob = data instanceof Blob ? data : new Blob([data]);
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    return { status: 'saved' };
  } };
  const tts = ('speechSynthesis' in window) ? {
    speak: (text, o) => new Promise((res, rej) => { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.lang = 'en-GB'; u.rate = (o && o.rate) || 1; const v = speechSynthesis.getVoices().find(v => /en-GB/i.test(v.lang)); if (v) u.voice = v; u.onend = res; u.onerror = () => rej({ code: 'unavailable' }); speechSynthesis.speak(u); }),
    stop: () => speechSynthesis.cancel()
  } : null;

  window.claude = { use: async name => {
    if (name === 'user') return user;
    if (name === 'downloads') return downloads;
    if (name === 'tts') return tts;
    const c = await caps; return c[name] || null;
  } };
})();
