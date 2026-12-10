/* BaixaTudo — scanner injetado nas páginas (mundo isolado da extensão).
   Define globalThis.__btScan, __btAutoScroll e __btBestFor. Depende de lib/common.js (BT). */
(() => {
  'use strict';
  if (globalThis.__btScan) return;
  const BT = globalThis.BT;

  const FULL_ATTRS = ['data-full', 'data-full-src', 'data-fullsrc', 'data-full-url', 'data-fullsize', 'data-large', 'data-large-src',
    'data-large_image', 'data-zoom', 'data-zoom-image', 'data-zoom-src', 'data-hi-res-src', 'data-hires', 'data-highres', 'data-orig',
    'data-orig-file', 'data-original-src', 'data-big', 'data-bigimg', 'data-src-large', 'data-raw', 'data-hd', 'data-hq', 'data-max'];
  const LAZY_ATTRS = ['data-src', 'data-original', 'data-lazy-src', 'data-lazy', 'data-url', 'data-actualsrc', 'data-echo', 'data-img',
    'data-image', 'data-pagespeed-lazy-src', 'data-lazyload', 'data-delayed-url', 'data-file', 'data-ll-src', 'data-defer-src',
    'data-lazy-load', 'lazy-src', 'data-srcimg', 'data-thumb'];
  const SRCSET_ATTRS = ['srcset', 'data-srcset', 'data-lazy-srcset', 'data-src-set', 'data-original-set'];
  const VIDEO_ATTRS = ['data-src', 'data-video', 'data-video-src', 'data-video-url', 'data-hls', 'data-hls-src', 'data-mp4', 'data-mp4-src',
    'data-url', 'data-file', 'data-stream', 'data-source', 'data-high', 'data-hd', 'data-sd', 'data-webm'];
  const WEAK_SRC = new Set(['attr', 'script', 'perf', 'css']);

  const groupIds = new WeakMap();
  let gseq = 0;
  const gid = (el) => {
    let g = groupIds.get(el);
    if (!g) { g = 'e' + (++gseq) + Math.random().toString(36).slice(2, 6); groupIds.set(el, g); }
    return g;
  };
  let store = { href: '', map: new Map() };
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  function abs(u, base) {
    if (u == null) return null;
    u = String(u).trim();
    if (!u || u === '#' || /^(javascript|about|mailto|tel):/i.test(u)) return null;
    if (u.startsWith('data:')) return /^data:(image|video|audio)\//i.test(u) && u.length > 1200 && u.length < 3e6 ? u : null;
    try {
      const x = new URL(u, base || document.baseURI);
      if (!/^(https?|blob):$/.test(x.protocol)) return null;
      if (x.protocol !== 'blob:') x.hash = '';
      return x.href;
    } catch { return null; }
  }
  const looksUrl = (v) => v && v.length < 4000 && !/^\s*[{[]/.test(v) && /[./]/.test(v) && !/\s/.test(v.trim());

  function parseSrcset(s) {
    const out = [];
    let i = 0;
    const n = s.length;
    while (i < n) {
      while (i < n && /[\s,]/.test(s[i])) i++;
      if (i >= n) break;
      const st = i;
      while (i < n && !/\s/.test(s[i])) i++;
      let url = s.slice(st, i);
      let desc = '';
      if (/,$/.test(url)) url = url.replace(/,+$/, '');
      else {
        const ds = i;
        while (i < n && s[i] !== ',') i++;
        desc = s.slice(ds, i).trim();
        i++;
      }
      let w = 0, x = 0;
      for (const d of desc.split(/\s+/)) {
        const m = /^([\d.]+)([wxh])$/i.exec(d);
        if (m) { if (m[2].toLowerCase() === 'w') w = +m[1]; else if (m[2].toLowerCase() === 'x') x = +m[1]; }
      }
      const a = abs(url);
      if (a) out.push({ url: a, w, x: x || (w ? 0 : 1) });
    }
    return out;
  }
  function bestSrcset(s) {
    const list = parseSrcset(s);
    if (!list.length) return null;
    return list.sort((a, b) => (b.w - a.w) || (b.x - a.x))[0];
  }

  function deepAll(limit = 80000) {
    const out = [];
    const stack = [document];
    const openOrClosed = globalThis.chrome && chrome.dom && chrome.dom.openOrClosedShadowRoot;
    while (stack.length && out.length < limit) {
      const r = stack.pop();
      for (const el of r.querySelectorAll('*')) {
        out.push(el);
        let sr = el.shadowRoot;
        if (!sr && openOrClosed && el.tagName.includes('-')) { try { sr = openOrClosed(el); } catch { sr = null; } }
        if (sr) stack.push(sr);
      }
    }
    return out;
  }

  function canvasThumb(el) {
    try {
      const W = el.naturalWidth || el.videoWidth, H = el.naturalHeight || el.videoHeight;
      if (!W || !H) return null;
      const s = Math.min(1, 260 / Math.max(W, H));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(W * s));
      c.height = Math.max(1, Math.round(H * s));
      c.getContext('2d').drawImage(el, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.72);
    } catch { return null; } // canvas "contaminado" (outra origem)
  }

  /* Mídia da mesma origem sem extensão de arquivo (ex.: Telegram Web "stream/…", "progressive/…"):
     costuma ser servida pelo service worker da página — fora da página o servidor devolve o HTML do app. */
  function isSWStream(url) {
    try {
      const u = new URL(url);
      if (u.origin !== location.origin) return false;
      return /\/(stream|progressive|download)\b/i.test(u.pathname) || !BT.extOf(url);
    } catch { return false; }
  }

  /* ---------------- Elementos ---------------- */
  function handleImg(img, add, consumed) {
    const cands = [];
    const push = (u, score, w) => { const a = abs(u); if (a) cands.push({ url: a, score, w: w || 0 }); };
    for (const a of FULL_ATTRS) { const v = img.getAttribute(a); if (v && looksUrl(v)) push(v, 5); }
    const sets = [];
    for (const a of SRCSET_ATTRS) { const v = img.getAttribute(a); if (v) sets.push(v); }
    const pic = img.parentElement && img.parentElement.tagName === 'PICTURE' ? img.parentElement : null;
    if (pic) for (const s of pic.querySelectorAll('source')) for (const a of SRCSET_ATTRS) { const v = s.getAttribute(a); if (v) sets.push(v); }
    for (const v of sets) { const b = bestSrcset(v); if (b) push(b.url, b.w ? 4 : 3, b.w); }
    for (const a of LAZY_ATTRS) { const v = img.getAttribute(a); if (v && looksUrl(v)) push(v, 2); }
    const cur = img.currentSrc || img.getAttribute('src');
    const curAbs = abs(cur);
    if (curAbs) cands.push({ url: curAbs, score: 1, w: img.naturalWidth || 0 });
    const srcAbs = abs(img.getAttribute('src'));
    if (srcAbs && srcAbs !== curAbs) cands.push({ url: srcAbs, score: 0, w: 0 });
    if (!cands.length) return null;
    for (const c of cands) consumed.add(c.url);

    cands.sort((a, b) => (b.score - a.score) || (b.w - a.w));
    let best = cands[0];
    if (best.score >= 3 && curAbs && img.naturalWidth > (best.w || 0) && best.w) best = cands.find(c => c.url === curAbs) || best;
    const isCur = best.url === curAbs;
    let w = 0, h = 0;
    if (isCur && img.complete && img.naturalWidth) {
      w = img.naturalWidth; h = img.naturalHeight;
      if (w <= 3 && h <= 3) return null; // pixel de rastreamento
    } else if (best.w && img.naturalWidth) {
      w = best.w; h = Math.round(img.naturalHeight * best.w / img.naturalWidth);
    }
    const alts = [...new Set(cands.map(c => c.url))].filter(u => u !== best.url && !u.startsWith('data:'));
    const item = {
      url: best.url, kind: 'image', w, h, approx: !isCur, src: 'img', alts,
      name: (img.alt || img.title || '').trim().slice(0, 100)
    };
    if (best.url.startsWith('blob:')) { item.viaPage = true; item.thumb = isCur ? canvasThumb(img) : null; }

    const a = img.closest('a[href]');
    if (a) {
      const href = abs(a.getAttribute('href'));
      const k = href && BT.kindFromUrl(href);
      if (href && href !== best.url && (k === 'image' || k === 'video' || k === 'hls')) {
        add({ url: href, kind: k, thumb: item.thumb || (best.url.startsWith('blob:') ? null : best.url), name: item.name, src: 'link-full' });
        item.thumbOf = href;
      }
    }
    add(item);
    return item;
  }

  function frameThumb(v) {
    if (!v.videoWidth || v.readyState < 2) return null;
    return canvasThumb(v);
  }

  function handleMediaEl(v, add, consumed) {
    const isAudio = v.tagName === 'AUDIO';
    const baseKind = isAudio ? 'audio' : 'video';
    const g = gid(v);
    const poster = abs(v.getAttribute('poster') || v.getAttribute('data-poster'));
    const curAbs = abs(v.currentSrc || v.getAttribute('src'));
    const found = [];
    const push = (u, q, type, label) => {
      const url = abs(u);
      if (!url) return;
      let kind = BT.kindFromUrl(url);
      if (type) { if (/mpegurl/i.test(type)) kind = 'hls'; else if (/dash/i.test(type)) kind = 'dash'; }
      if (!kind || kind === 'image') kind = baseKind;
      found.push({ url, kind, q, label });
    };
    if (curAbs) push(curAbs, v.videoHeight || 0, '', '');
    const srcAttr = v.getAttribute('src');
    if (srcAttr) push(srcAttr, 0, '', '');
    // Atributos data-* só contam se apontarem para um arquivo de mídia (muitos guardam a URL da página)
    for (const a of VIDEO_ATTRS) {
      const val = v.getAttribute(a);
      const u = val && looksUrl(val) ? abs(val) : null;
      const k = u && BT.kindFromUrl(u);
      if (k && k !== 'image') push(val, BT.qualityOf(a), '', '');
    }
    for (const s of v.querySelectorAll('source')) {
      const val = s.getAttribute('src') || s.getAttribute('data-src');
      if (!val) continue;
      const lbl = ['res', 'label', 'size', 'data-res', 'data-quality', 'data-label', 'title', 'quality', 'height', 'data-size']
        .map(x => s.getAttribute(x)).filter(Boolean).join(' ');
      let q = BT.qualityOf(lbl);
      if (!q) {
        const n = parseInt(s.getAttribute('res') || s.getAttribute('size') || s.getAttribute('height') || s.getAttribute('data-res') || '', 10);
        if (n >= 100 && n <= 4320) q = n;
      }
      push(val, q, s.getAttribute('type') || '', lbl);
    }
    const dur = isFinite(v.duration) ? v.duration : 0;
    const thumb = poster || (isAudio ? null : frameThumb(v));
    const name = (v.title || v.getAttribute('aria-label') || '').trim().slice(0, 100);
    // Prévia de hover (miniatura que toca muda, em loop, sem controles) x player principal
    const tags = ((v.className && v.className.baseVal !== undefined ? v.className.baseVal : v.className) || '') + ' ' + (v.id || '') +
      ' ' + ((v.parentElement && v.parentElement.className) || '');
    const w = v.clientWidth || 0;
    const preview = !isAudio && (/(preview|trailer|teaser|hover|thumb)/i.test(tags) ||
      (v.loop && (v.muted || v.hasAttribute('muted')) && !v.controls && w < 480));
    const inPlayerFrame = window !== window.top && w >= window.innerWidth * 0.7;
    const main = !isAudio && !preview && (w >= 400 || inPlayerFrame || (v.controls && w >= 240));
    // Tocando via MSE (blob:): a resolução real vale para o stream (HLS/DASH) declarado no mesmo player
    const playingMse = curAbs && curAbs.startsWith('blob:') && v.videoHeight;
    const seen = new Set();
    for (const o of found) {
      if (seen.has(o.url)) continue;
      seen.add(o.url);
      consumed.add(o.url);
      const isCur = o.url === curAbs;
      const it = {
        url: o.url, kind: o.kind, group: g, thumb, name, duration: dur, src: baseKind,
        quality: o.q || BT.qualityOf(o.url) || (isCur ? v.videoHeight : 0),
        w: isCur ? v.videoWidth : 0, h: isCur ? v.videoHeight : 0,
        label: o.label ? o.label.slice(0, 24) : '',
        main: main && !o.url.startsWith('blob:'), preview: preview || undefined
      };
      if (playingMse && (o.kind === 'hls' || o.kind === 'dash') && !it.quality) {
        it.quality = v.videoHeight; it.w = v.videoWidth; it.h = v.videoHeight;
      }
      if (o.url.startsWith('blob:')) it.viaPage = true;
      else if (isSWStream(o.url)) it.viaPage = true;
      add(it);
    }
    if (poster) { consumed.add(poster); add({ url: poster, kind: 'image', src: 'poster', name: name || 'poster' }); }
  }

  function handleLink(a, add) {
    const raw = a.getAttribute('href');
    const href = abs(raw);
    if (!href) return;
    let k = BT.kindFromUrl(href);
    const dl = a.getAttribute('download');
    if (!k && dl) k = BT.kindFromUrl('https://x/' + dl);
    if (!k) return;
    add({
      url: href, kind: k, src: 'link', viaPage: href.startsWith('blob:'),
      name: (dl || a.title || a.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 100)
    });
  }

  function bgUrls(value) {
    const out = [];
    if (!value || value === 'none' || !value.includes('url(')) return out;
    const re = /url\(\s*(['"]?)(.*?)\1\s*\)/g;
    let m;
    while ((m = re.exec(value))) out.push(m[2]);
    return out;
  }

  function scanAttrs(el, add, consumed) {
    for (const at of el.attributes) {
      const n = at.name, v = at.value;
      if (n === 'class' || n === 'id' || n === 'style' || !v || v.length < 5 || v.length > 300000) continue;
      if (n.endsWith('srcset')) {
        const b = bestSrcset(v);
        if (b && !consumed.has(b.url)) add({ url: b.url, kind: BT.kindFromUrl(b.url) || 'image', src: 'attr', w: b.w || 0 });
        continue;
      }
      if (!BT.MEDIA_HINT_RE.test(v)) continue;
      if (looksUrl(v)) {
        const a = abs(v);
        const k = a && BT.kindFromUrl(a);
        if (k) { if (!consumed.has(a)) add({ url: a, kind: k, src: 'attr', preview: (k === 'video' && PREVIEW_ATTR.test(n)) || undefined }); continue; }
      }
      for (const u of BT.extractMediaUrls(v, document.baseURI)) if (!consumed.has(u)) add({ url: u, kind: BT.kindFromUrl(u), src: 'attr', preview: PREVIEW_ATTR.test(n) || undefined });
    }
  }
  const PREVIEW_ATTR = /(trailer|preview|teaser|hover|sample|thumb)/i;

  /* ---------------- Varredura ---------------- */
  globalThis.__btScan = async (opts = {}) => {
    if (store.href !== location.href) store = { href: location.href, map: new Map() };
    if (opts.reset) store.map.clear();
    const map = store.map;
    let weak = 0;
    const add = (it) => {
      if (!it || !it.url || !it.kind) return;
      const prev = map.get(it.url);
      if (prev) {
        if ((it.w || 0) * (it.h || 0) > (prev.w || 0) * (prev.h || 0)) { prev.w = it.w; prev.h = it.h; prev.approx = it.approx; }
        for (const k of ['quality', 'duration', 'size']) if ((it[k] || 0) > (prev[k] || 0)) prev[k] = it[k];
        for (const k of ['thumb', 'name', 'group', 'label', 'thumbOf']) if (!prev[k] && it[k]) prev[k] = it[k];
        if (it.alts) prev.alts = [...new Set([...(prev.alts || []), ...it.alts])].filter(u => u !== prev.url);
        if (WEAK_SRC.has(prev.src) && !WEAK_SRC.has(it.src)) { prev.src = it.src; if (it.viaPage) prev.viaPage = true; }
        if (it.main) { prev.main = true; prev.preview = undefined; }
        else if (!it.preview && !prev.main) prev.preview = undefined;
        return;
      }
      if (map.size > 8000) return;
      if (WEAK_SRC.has(it.src) && ++weak > 2500) return;
      it.referer = location.href;
      map.set(it.url, it);
    };
    const consumed = new Set();
    const els = deepAll();
    const css = opts.css !== false && els.length < 50000;

    // 1) elementos principais primeiro (para que o "consumed" já esteja preenchido)
    for (const el of els) {
      try {
        const tag = el.tagName;
        if (tag === 'IMG') handleImg(el, add, consumed);
        else if (tag === 'VIDEO' || tag === 'AUDIO') handleMediaEl(el, add, consumed);
        else if (tag === 'A') handleLink(el, add);
      } catch { /* continua */ }
    }
    // 2) atributos genéricos, fundos CSS, <embed>, <object>, SVG <image>
    for (const el of els) {
      try {
        const tag = el.tagName;
        if (tag === 'EMBED' || tag === 'OBJECT' || tag === 'image' || tag === 'IMAGE' || (tag === 'INPUT' && el.type === 'image')) {
          const u = abs(el.getAttribute('src') || el.getAttribute('data') || el.getAttribute('href') || el.getAttribute('xlink:href'));
          const k = u && (BT.kindFromUrl(u) || (tag.toLowerCase() === 'image' || tag === 'INPUT' ? 'image' : null));
          if (k && !consumed.has(u)) add({ url: u, kind: k, src: 'attr' });
        }
        if (tag !== 'SCRIPT' && tag !== 'STYLE' && tag !== 'LINK' && tag !== 'META') scanAttrs(el, add, consumed);
        const inline = el.getAttribute('style');
        const urls = inline ? bgUrls(inline) : [];
        if (css) {
          const cs = getComputedStyle(el);
          for (const u of bgUrls(cs.backgroundImage)) urls.push(u);
        }
        for (const u of urls) {
          const a = abs(u);
          if (!a || consumed.has(a)) continue;
          const k = BT.kindFromUrl(a) || 'image';
          if (k === 'image') add({ url: a, kind: 'image', src: 'css' });
        }
      } catch { /* continua */ }
    }
    // 3) meta tags (Open Graph, Twitter, schema.org)
    for (const m of document.querySelectorAll('meta[property], meta[name], meta[itemprop]')) {
      const key = (m.getAttribute('property') || m.getAttribute('name') || m.getAttribute('itemprop') || '').toLowerCase();
      if (!/^(og:image(:url|:secure_url)?|og:video(:url|:secure_url)?|og:audio(:url|:secure_url)?|twitter:image(:src)?|twitter:player:stream|contenturl|thumbnailurl|image)$/.test(key)) continue;
      const url = abs(m.getAttribute('content'));
      if (!url) continue;
      let k = BT.kindFromUrl(url);
      if (!k) {
        if (/video|stream|contenturl/.test(key) || /audio/.test(key)) continue; // geralmente é a URL de um player, não do arquivo
        k = 'image';
      }
      add({ url, kind: k, src: 'meta', main: (k !== 'image' && /video/.test(key)) || undefined });
    }
    for (const l of document.querySelectorAll('link[rel~="image_src"], link[rel="preload"][as="image"], link[rel="preload"][as="video"], link[rel="preload"][as="fetch"]')) {
      const url = abs(l.getAttribute('href'));
      const k = url && (BT.kindFromUrl(url) || (l.getAttribute('as') === 'image' ? 'image' : null));
      if (k && !consumed.has(url)) add({ url, kind: k, src: 'meta' });
    }
    // 3b) dados estruturados (schema.org VideoObject): indicam o vídeo principal da página
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const walk = (o, depth) => {
          if (!o || typeof o !== 'object' || depth > 8) return;
          if (Array.isArray(o)) { o.forEach(x => walk(x, depth + 1)); return; }
          const types = [].concat(o['@type'] || []);
          if (types.some(t => /VideoObject/i.test(String(t)))) {
            const thumb = abs([].concat(o.thumbnailUrl || o.thumbnail || [])[0]);
            for (const key of ['contentUrl', 'contentURL', 'url']) {
              const u = typeof o[key] === 'string' ? abs(o[key]) : null;
              const k = u && BT.kindFromUrl(u);
              if (k && k !== 'image') add({ url: u, kind: k, src: 'meta', main: true, thumb: thumb || undefined, name: String(o.name || '').slice(0, 100) });
            }
          }
          for (const val of Object.values(o)) if (val && typeof val === 'object') walk(val, depth + 1);
        };
        walk(JSON.parse(s.textContent), 0);
      } catch { /* JSON inválido */ }
    }
    // 4) scripts embutidos / JSON / <noscript> / <template>
    for (const s of document.querySelectorAll('script:not([src]), noscript, template')) {
      try {
        const t = s.tagName === 'TEMPLATE' ? s.innerHTML : s.textContent;
        if (!t || t.length < 12) continue;
        for (const u of BT.extractMediaUrls(t.slice(0, 3e6), document.baseURI)) {
          if (!consumed.has(u)) add({ url: u, kind: BT.kindFromUrl(u), src: 'script', quality: BT.qualityOf(u) });
        }
      } catch { /* continua */ }
    }
    // 5) recursos já carregados pela página (inclui o que veio por XHR/fetch)
    try {
      for (const e of performance.getEntriesByType('resource')) {
        const u = e.name;
        if (!/^https?:/.test(u) || consumed.has(u)) continue;
        let k = BT.kindFromUrl(u);
        if (!k && (e.initiatorType === 'video' || e.initiatorType === 'audio')) k = e.initiatorType;
        if (!k) continue;
        if (k !== 'hls' && k !== 'dash' && BT.isSegmentUrl(u)) continue;
        const size = e.decodedBodySize || e.encodedBodySize || 0;
        if (k === 'image' && size && size < 2500) continue;
        add({ url: u, kind: k, src: 'perf', size });
      }
    } catch { /* continua */ }

    // 6) blobs: descobre tamanho/tipo e marca vídeos MSE (que não podem ser lidos diretamente)
    const blobs = [...map.values()].filter(it => it.url.startsWith('blob:') && !it.probed).slice(0, 300);
    await Promise.all(blobs.map(async (it) => {
      it.probed = true;
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 2000);
      try {
        const r = await fetch(it.url, { signal: ctl.signal });
        it.size = +r.headers.get('content-length') || it.size || 0;
        const ct = (r.headers.get('content-type') || '').split(';')[0];
        if (ct) { it.mime = ct; const k = BT.kindFromMime(ct); if (k === 'image' || k === 'video' || k === 'audio') it.kind = k; }
        ctl.abort();
      } catch {
        if (it.kind === 'image') it.dead = true; else it.mse = true;
      } finally { clearTimeout(t); }
    }));

    // Reddit: v.redd.it/<id>/HLSPlaylist.m3u8 e DASHPlaylist.mpd são o mesmo vídeo (mostra um só);
    // numa página de post, é o vídeo principal
    if (/(^|\.)reddit\.com$/.test(location.hostname)) {
      const post = /\/comments\//.test(location.pathname);
      for (const it of map.values()) {
        const m = /^https:\/\/v\.redd\.it\/([a-z0-9]+)\//i.exec(it.url);
        if (!m || (it.kind !== 'hls' && it.kind !== 'dash' && it.kind !== 'video')) continue;
        it.group = 'reddit-' + m[1];
        if (it.kind === 'hls') it.quality = it.quality || 1; // preferido (traz o áudio junto)
        if (post) it.main = true;
      }
      for (const el of document.querySelectorAll('shreddit-player, shreddit-player-2')) {
        const u = abs(el.getAttribute('src') || '');
        const k = u && BT.kindFromUrl(u);
        if (k === 'hls' || k === 'dash') {
          const m = /v\.redd\.it\/([a-z0-9]+)\//i.exec(u);
          add({ url: u, kind: k, src: 'video', group: m ? 'reddit-' + m[1] : undefined, main: post || undefined, thumb: abs(el.getAttribute('poster') || '') || undefined, quality: k === 'hls' ? 1 : 0 });
        }
      }
    }
    const items = [];
    for (const it of map.values()) {
      if (it.dead) continue;
      items.push({
        url: it.url, kind: it.kind, w: it.w || 0, h: it.h || 0, approx: !!it.approx, name: it.name || '', src: it.src,
        alts: it.alts || undefined, thumb: it.thumb || undefined, thumbOf: it.thumbOf || undefined, group: it.group || undefined,
        quality: it.quality || 0, duration: it.duration || 0, label: it.label || '', viaPage: !!it.viaPage, mse: !!it.mse,
        size: it.size || 0, mime: it.mime || '', referer: it.referer,
        main: !!it.main || undefined, preview: (!it.main && !!it.preview) || undefined
      });
    }
    // RedGifs: IDs em iframes/links/embeds (o HD é resolvido pela extensão via API)
    let redgifs, redgifsMain;
    {
      const RG = /redgifs\.com\/(?:ifr|watch|i)\/([a-z]+)/i;
      const found = new Set();
      const mainSet = new Set();
      const post = /reddit\.com$/.test(location.hostname) ? /\/comments\//.test(location.pathname) : /redgifs\.com$/.test(location.hostname);
      for (const el of document.querySelectorAll('iframe[src*="redgifs.com"], a[href*="redgifs.com"], shreddit-embed, [data-url*="redgifs.com"], [src*="redgifs.com/ifr"]')) {
        const s = el.getAttribute('src') || el.getAttribute('href') || el.getAttribute('data-url') || el.getAttribute('html') || '';
        const m = RG.exec(s) || RG.exec(el.outerHTML.slice(0, 3000));
        if (m) { found.add(m[1].toLowerCase()); if (post && (el.tagName === 'IFRAME' || el.tagName === 'SHREDDIT-EMBED')) mainSet.add(m[1].toLowerCase()); }
      }
      const self = /redgifs\.com$/.test(location.hostname) && RG.exec(location.href);
      if (self) { found.add(self[1].toLowerCase()); mainSet.add(self[1].toLowerCase()); }
      if (found.size) { redgifs = [...found]; redgifsMain = [...mainSet]; }
    }
    // X / Twitter: IDs dos tweets com vídeo (o vídeo em si é resolvido pela extensão)
    let tweets, tweetMain;
    if (/(^|\.)(x|twitter)\.com$/.test(location.hostname)) {
      store.tweets = store.tweets || new Set();
      const sm = location.pathname.match(/\/status\/(\d+)/);
      tweetMain = sm ? sm[1] : undefined;
      for (const art of document.querySelectorAll('article')) {
        // vídeo, player ou miniatura de vídeo (o X às vezes só mostra a imagem até dar play)
        if (!art.querySelector('video, [data-testid="videoPlayer"], [data-testid="videoComponent"], [data-testid="previewInterstitial"], img[src*="_video_thumb"], img[src*="tweet_video_thumb"]')) continue;
        for (const a of art.querySelectorAll('a[href*="/status/"]')) {
          const m = (a.getAttribute('href') || '').match(/\/status\/(\d+)/);
          if (m) store.tweets.add(m[1]);
        }
      }
      if (tweetMain) store.tweets.add(tweetMain); // tweet aberto: sempre consulta (sem vídeo, a API só não devolve nada)
      tweets = [...store.tweets];
    }
    return { href: location.href, title: document.title, items, tweets, tweetMain, redgifs, redgifsMain };
  };

  /* ---------------- Rolagem automática (carrega lazy-load / scroll infinito) ---------------- */
  function findScroller() {
    const doc = document.scrollingElement || document.documentElement;
    if (doc.scrollHeight > window.innerHeight * 1.3) return doc;
    let best = null, bestArea = 0;
    for (const el of document.querySelectorAll('div, main, section, ul, article')) {
      if (el.clientHeight < 200 || el.scrollHeight <= el.clientHeight + 60) continue;
      const oy = getComputedStyle(el).overflowY;
      if (oy !== 'auto' && oy !== 'scroll' && oy !== 'overlay') continue;
      const area = el.clientWidth * el.clientHeight;
      if (area > bestArea) { bestArea = area; best = el; }
    }
    return best || doc;
  }
  globalThis.__btAutoScroll = async (opts = {}) => {
    globalThis.__btStopScroll = false;
    const maxSteps = opts.maxSteps || 120, delay = opts.delay || 650;
    const sc = findScroller();
    const isDoc = sc === document.scrollingElement || sc === document.documentElement || sc === document.body;
    const top = () => (isDoc ? window.scrollY : sc.scrollTop);
    const max = () => (isDoc ? document.documentElement.scrollHeight - window.innerHeight : sc.scrollHeight - sc.clientHeight);
    const go = (y) => { if (isDoc) window.scrollTo(0, y); else sc.scrollTop = y; };
    const start = top();
    const up = !isDoc && max() > 0 && start >= max() - 60; // apps de chat (ex.: Telegram) carregam o histórico para cima
    const step = (isDoc ? window.innerHeight : sc.clientHeight) * 0.85;
    let stable = 0, lastMax = max(), steps = 0;
    for (; steps < maxSteps && !globalThis.__btStopScroll; steps++) {
      go(up ? top() - step : top() + step);
      await sleep(delay);
      if (steps % 3 === 2) { try { await globalThis.__btScan({ css: false }); } catch { /* ok */ } }
      const atEnd = up ? top() <= 2 : top() >= max() - 2;
      if (atEnd) {
        await sleep(delay * 1.6);
        const m = max();
        const still = up ? top() <= 2 : top() >= m - 2;
        if (m <= lastMax + 2 && still) { if (++stable >= 2) break; } else stable = 0;
        lastMax = m;
      }
    }
    await globalThis.__btScan({});
    if (!up) go(start);
    return { steps };
  };

  /* ---------------- Melhor versão de um elemento (menu de contexto) ---------------- */
  globalThis.__btBestFor = (url) => {
    const el = deepAll().find(e => (e.tagName === 'IMG' || e.tagName === 'VIDEO' || e.tagName === 'AUDIO') &&
      (e.currentSrc === url || e.src === url || [...e.querySelectorAll('source')].some(s => s.src === url)));
    if (!el) return null;
    const list = [];
    const add = (it) => list.push(it);
    if (el.tagName === 'IMG') handleImg(el, add, new Set());
    else handleMediaEl(el, add, new Set());
    const full = list.find(x => x.src === 'link-full' && x.kind === 'image');
    if (full) return Object.assign(full, { referer: location.href });
    const media = list.filter(x => x.src !== 'poster').sort((a, b) => (b.quality || b.h || 0) - (a.quality || a.h || 0));
    const r = media[0] || null;
    if (r) r.referer = location.href;
    return r;
  };
})();
