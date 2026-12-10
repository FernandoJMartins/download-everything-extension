/* BaixaTudo — botão "baixar" que aparece sobre vídeos e imagens ao passar o mouse.
   Um clique baixa direto na melhor qualidade (mesma lógica da extensão). Mundo isolado. */
(() => {
  'use strict';
  if (window.__btOverlay) return;
  window.__btOverlay = true;
  const BT = globalThis.BT;
  // Quadros de anúncio (iframes de propaganda) não ganham botão
  if (BT && BT.isAdUrl && BT.isAdUrl(location.href)) return;

  let enabled = true;
  try {
    chrome.storage.sync.get('settings').then(({ settings }) => { enabled = !settings || settings.overlay !== false; });
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area === 'sync' && ch.settings) enabled = !ch.settings.newValue || ch.settings.newValue.overlay !== false;
      if (!enabled) hide();
    });
  } catch { /* contexto da extensão invalidado */ }

  // Botão dentro de um shadow DOM (o CSS do site não interfere)
  const host = document.createElement('div');
  host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;top:0;left:0;display:none';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>
    button{all:initial;box-sizing:border-box;display:flex;align-items:center;gap:6px;height:34px;padding:0 12px 0 10px;border-radius:17px;
      cursor:pointer;font:600 12.5px system-ui,-apple-system,"Segoe UI",sans-serif;color:#fff;
      background:linear-gradient(135deg,rgba(124,92,255,.95),rgba(34,211,238,.95));box-shadow:0 4px 16px rgba(0,0,0,.45);transition:transform .12s,filter .12s}
    button:hover{transform:scale(1.06);filter:brightness(1.08)}
    button.busy{opacity:.85;cursor:progress} button.ok{background:#16a34a} button.err{background:#dc2626}
    svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}
  </style><button title="BaixaTudo: baixar na melhor qualidade"><svg viewBox="0 0 24 24"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg><span>Baixar</span></button>`;
  const btn = root.querySelector('button');
  const label = root.querySelector('span');
  const mount = () => { if (!host.isConnected) (document.body || document.documentElement).appendChild(host); };

  let target = null;
  let hideTimer = null;
  let busy = false;

  const AD_AREA = /(^|[\s_-])(ad|ads|advert|advertisement|banner|banners|sponsor|sponsored|promo|publicidade|patrocinado)([\s_-]|$)/i;
  /** Banner/anúncio: servidor de anúncio, formato de faixa ou dentro de uma área marcada como anúncio. */
  function looksLikeAd(el) {
    const src = el.currentSrc || el.src || '';
    if (src && BT && BT.isAdUrl && BT.isAdUrl(src)) return true;
    const r = el.getBoundingClientRect();
    if (el.tagName === 'IMG' && (r.width / Math.max(1, r.height) > 4 || r.height / Math.max(1, r.width) > 4)) return true;
    for (let n = el, i = 0; n && i < 6; n = n.parentElement, i++) {
      const tag = (n.id || '') + ' ' + (typeof n.className === 'string' ? n.className : '') + ' ' + (n.getAttribute && (n.getAttribute('aria-label') || ''));
      if (AD_AREA.test(tag)) return true;
      if (n.tagName === 'A' && n.href && BT && BT.isAdUrl && BT.isAdUrl(n.href)) return true;
    }
    return false;
  }
  function eligible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    let ok = false;
    if (el.tagName === 'VIDEO') ok = r.width >= 160 && r.height >= 90;
    else if (el.tagName === 'IMG') ok = r.width >= 120 && r.height >= 120 && (el.naturalWidth || 0) >= 200 && (el.naturalHeight || 0) >= 150;
    return ok && !looksLikeAd(el);
  }
  /** A imagem é a miniatura de um vídeo? (o vídeo está no mesmo bloco, por baixo dela) */
  function videoBehind(img) {
    const a = img.getBoundingClientRect();
    const area = Math.max(1, a.width * a.height);
    for (let n = img.parentElement, i = 0; n && n !== document.body && i < 5; n = n.parentElement, i++) {
      for (const v of n.querySelectorAll('video')) {
        if (!eligible(v)) continue;
        const b = v.getBoundingClientRect();
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 0 && h > 0 && (w * h) / area >= 0.6) return v; // o vídeo ocupa a mesma área da imagem
      }
    }
    return null;
  }
  // Vídeo sempre tem prioridade sobre imagem (miniaturas e camadas por cima do player)
  function mediaAt(x, y) {
    let img = null;
    for (const el of document.elementsFromPoint(x, y)) {
      if (el === host) return null;
      if (el.tagName === 'VIDEO' && eligible(el)) return el;
      if (!img && el.tagName === 'IMG' && eligible(el)) img = el;
    }
    if (img) return videoBehind(img) || img;
    return null;
  }
  function place() {
    if (!target || !target.isConnected) return hide();
    const r = target.getBoundingClientRect();
    if (r.bottom < 0 || r.top > innerHeight) return hide();
    host.style.top = Math.max(4, r.top + 8) + 'px';
    host.style.left = Math.max(4, Math.min(innerWidth - 110, r.right - 104)) + 'px';
    host.style.display = 'block';
  }
  function show(el) {
    if (busy && target !== el) return;
    clearTimeout(hideTimer);
    if (target !== el) { target = el; setState('', 'Baixar'); }
    mount();
    place();
  }
  function hide() {
    if (busy) return;
    host.style.display = 'none';
    target = null;
  }
  function setState(cls, text) { btn.className = cls; label.textContent = text; }

  let raf = 0;
  document.addEventListener('mousemove', (e) => {
    if (!enabled || raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (e.composedPath && e.composedPath().includes(host)) { clearTimeout(hideTimer); return; }
      const el = mediaAt(e.clientX, e.clientY);
      if (el) show(el);
      else if (target && !busy) { clearTimeout(hideTimer); hideTimer = setTimeout(hide, 600); }
    });
  }, { passive: true, capture: true });
  addEventListener('scroll', () => { if (target) place(); }, { passive: true, capture: true });
  addEventListener('resize', () => { if (target) place(); }, { passive: true });

  /* X/Twitter: id do tweet que contém a mídia */
  function tweetIdFor(el) {
    if (!/(^|\.)(x|twitter)\.com$/.test(location.hostname)) return null;
    const art = el.closest('article');
    const links = art ? art.querySelectorAll('a[href*="/status/"]') : [];
    for (const a of links) { const m = (a.getAttribute('href') || '').match(/\/status\/(\d+)/); if (m) return m[1]; }
    const m = location.pathname.match(/\/status\/(\d+)/);
    return m ? m[1] : null;
  }
  /* RedGifs: id do vídeo (página própria ou iframe) */
  function redgifsIdFor() {
    if (!/(^|\.)redgifs\.com$/.test(location.hostname)) return null;
    const m = /\/(?:ifr|watch|i)\/([a-z]+)/i.exec(location.pathname);
    return m ? m[1].toLowerCase() : null;
  }

  btn.addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!target || busy) return;
    const el = target;
    busy = true;
    setState('busy', 'Baixando…');
    try {
      const url = el.currentSrc || el.src || (el.querySelector && el.querySelector('source') && el.querySelector('source').src) || '';
      // Miniatura de vídeo do X (antes do play não existe <video>): é vídeo, não imagem
      const xThumb = el.tagName === 'IMG' && /(_video_thumb|tweet_video_thumb)\//.test(url);
      const isVideo = el.tagName === 'VIDEO' || xThumb;
      let raw = null;
      if (!xThumb) {
        try { raw = globalThis.__btBestFor ? globalThis.__btBestFor(url) : null; } catch { raw = null; }
        if (!raw && url) raw = { url, kind: isVideo ? 'video' : 'image', referer: location.href, viaPage: url.startsWith('blob:') };
      }
      const r = await chrome.runtime.sendMessage({
        type: 'quick-download', raw, kind: isVideo ? 'video' : 'image',
        tweetId: isVideo ? tweetIdFor(el) : null,
        redgifsId: el.tagName === 'VIDEO' ? redgifsIdFor() : null,
        pageUrl: location.href, title: document.title
      });
      if (r && r.ok) setState('ok', 'Baixando ✓');
      else setState('err', (r && r.error) ? 'Não deu' : 'Erro');
      if (r && !r.ok && r.error) btn.title = r.error;
    } catch (err) {
      setState('err', 'Erro');
      btn.title = String(err && err.message || err);
    }
    setTimeout(() => { busy = false; btn.title = 'BaixaTudo: baixar na melhor qualidade'; setState('', 'Baixar'); if (target !== el) hide(); }, 2200);
  }, true);
})();
