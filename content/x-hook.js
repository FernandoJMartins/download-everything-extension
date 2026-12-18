/* BaixaTudo — X/Twitter (mundo PRINCIPAL da página, document_start).
   O app do X recebe da própria API (GraphQL) a lista de MP4 de cada tweet carregado — inclusive
   logado e com conteúdo sensível, que a API pública de embed não entrega. Este script só OBSERVA
   essas respostas (não altera nada) e guarda, por tweet, o melhor MP4 em window.__btXVideos. */
(() => {
  'use strict';
  if (window.__btXHook) return;
  window.__btXHook = true;
  const store = window.__btXVideos = window.__btXVideos || {};

  function screenName(t) {
    try {
      const u = t.core && t.core.user_results && t.core.user_results.result;
      return (u && ((u.core && u.core.screen_name) || (u.legacy && u.legacy.screen_name))) || '';
    } catch { return ''; }
  }
  function takeTweet(t) {
    if (!t || typeof t !== 'object') return;
    // formato GraphQL ({rest_id, legacy:{...}}) ou v1.1 (o próprio tweet com id_str/extended_entities)
    const legacy = t.legacy || (t.tweet && t.tweet.legacy) || (t.id_str && t.extended_entities ? t : null);
    const id = (legacy && legacy.id_str) || t.rest_id;
    const media = legacy && legacy.extended_entities && legacy.extended_entities.media;
    if (!id || !Array.isArray(media)) return;
    const user = screenName(t.tweet || t) || (t.user && t.user.screen_name) || (t.core && t.core.screen_name) || '';
    media.forEach((m, i) => {
      const vars = ((m.video_info && m.video_info.variants) || []).filter(v => v.content_type === 'video/mp4' && v.url);
      if (!vars.length) return;
      vars.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      const key = id + (media.length > 1 ? '_' + (i + 1) : '');
      const prevUser = store[key] && store[key].user;
      store[key] = {
        id, user: user || prevUser || '', text: (legacy.full_text || legacy.text || (store[key] && store[key].text) || ''), url: vars[0].url, alts: vars.slice(1).map(v => v.url), poster: m.media_url_https || '',
        duration: m.video_info.duration_millis ? m.video_info.duration_millis / 1000 : 0, multi: media.length > 1, n: i + 1
      };
    });
  }
  function walk(o, depth) {
    if (!o || typeof o !== 'object' || depth > 40) return;
    if (Array.isArray(o)) { for (const x of o) walk(x, depth + 1); return; }
    if ((o.legacy && (o.rest_id || o.legacy.id_str)) || (o.id_str && o.extended_entities)) takeTweet(o);
    else if (o.__typename === 'TweetWithVisibilityResults' && o.tweet) takeTweet(o.tweet);
    for (const k in o) { const v = o[k]; if (v && typeof v === 'object') walk(v, depth + 1); }
  }
  // x.com/i/api/…, api.x.com/graphql/…, api.x.com/1.1/…, api.twitter.com/…
  const isApi = (u) => /\/i\/api\/|\/\/api\.(x|twitter)\.com\/|\/graphql\//.test(String(u || ''));
  const handleText = (txt) => { try { if (txt && txt.indexOf('video_info') >= 0) walk(JSON.parse(txt), 0); } catch { /* ignora */ } };

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input, init) {
      const p = origFetch.apply(this, arguments);
      try {
        const url = typeof input === 'string' ? input : (input && input.url);
        if (isApi(url)) p.then(r => r.clone().text()).then(handleText).catch(() => {});
      } catch { /* ignora */ }
      return p;
    };
  }
  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      if (isApi(url)) {
        this.addEventListener('load', () => {
          try {
            const rt = this.responseType;
            if (!rt || rt === 'text') handleText(this.responseText);
            else if (rt === 'json') { if (this.response) walk(this.response, 0); }
            else if (rt === 'arraybuffer' && this.response) handleText(new TextDecoder().decode(this.response));
            else if (rt === 'blob' && this.response) this.response.text().then(handleText).catch(() => {});
          } catch { /* ignora */ }
        });
      }
    } catch { /* ignora */ }
    return origOpen.apply(this, arguments);
  };
})();
