/* BaixaTudo — utilitários compartilhados (background, popup, offscreen e scanner).
   Script clássico: expõe tudo em globalThis.BT. */
(() => {
  'use strict';
  const BT = {};

  /* ---------------- Tipos de mídia ---------------- */
  const EXT_KIND = Object.create(null);
  'jpg jpeg jpe jfif pjpeg pjp png apng gif webp avif bmp svg heic heif tif tiff'.split(' ').forEach(e => { EXT_KIND[e] = 'image'; });
  'mp4 m4v webm mov mkv avi flv f4v ogv 3gp wmv mpg mpeg gifv'.split(' ').forEach(e => { EXT_KIND[e] = 'video'; });
  'mp3 m4a aac ogg oga opus wav flac weba wma mka'.split(' ').forEach(e => { EXT_KIND[e] = 'audio'; });
  EXT_KIND.m3u8 = 'hls'; EXT_KIND.m3u = 'hls'; EXT_KIND.mpd = 'dash';
  BT.EXT_KIND = EXT_KIND;

  const MIME_EXT = {
    'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/pjpeg': 'jpg', 'image/png': 'png', 'image/apng': 'png', 'image/gif': 'gif',
    'image/webp': 'webp', 'image/avif': 'avif', 'image/svg+xml': 'svg', 'image/bmp': 'bmp', 'image/heic': 'heic', 'image/tiff': 'tif',
    'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/x-matroska': 'mkv', 'video/ogg': 'ogv',
    'video/x-flv': 'flv', 'video/3gpp': '3gp', 'video/x-msvideo': 'avi', 'video/x-m4v': 'm4v',
    'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/ogg': 'ogg',
    'audio/opus': 'opus', 'audio/webm': 'weba', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/flac': 'flac', 'audio/x-flac': 'flac'
  };
  BT.extFromMime = (mime) => MIME_EXT[String(mime || '').toLowerCase().split(';')[0].trim()] || '';
  const EXT_MIME = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
    svg: 'image/svg+xml', bmp: 'image/bmp', heic: 'image/heic', tif: 'image/tiff', tiff: 'image/tiff',
    mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', ogv: 'video/ogg',
    flv: 'video/x-flv', '3gp': 'video/3gpp', avi: 'video/x-msvideo', ts: 'video/mp2t',
    mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/opus', weba: 'audio/webm',
    wav: 'audio/wav', flac: 'audio/flac', zip: 'application/zip'
  };
  /** Tipo MIME "honesto" para salvar o arquivo (evita o navegador trocar a extensão para .htm/.txt). */
  BT.mimeForExt = (ext) => EXT_MIME[String(ext || '').toLowerCase()] || 'application/octet-stream';
  BT.isHtmlMime = (mime) => /^(text\/html|application\/xhtml\+xml)/i.test(String(mime || '').trim());
  /** O conteúdo é uma página HTML (bloqueio anti-hotlink, login, app do site) em vez de mídia? */
  BT.looksLikeHtml = (bytes) => {
    if (!bytes || !bytes.length) return false;
    let s = '';
    const n = Math.min(bytes.length, 1024);
    for (let i = 0; i < n; i++) s += String.fromCharCode(bytes[i]);
    s = s.replace(/^\xEF\xBB\xBF/, '').trimStart().toLowerCase();
    if (!s.startsWith('<')) return false;
    return /^<(!doctype\s+html|html|head|body|meta|title|script|!--|div|p\b|a\b|center|h1)/.test(s) || s.includes('<html');
  };

  /** Extensão "de mídia" de uma URL (olha o caminho e parâmetros como ?format=jpg / ?mimeType=video/mp4). */
  BT.extOf = (url) => {
    let u;
    try { u = new URL(url); } catch { return ''; }
    if (!/^https?:$/.test(u.protocol)) return '';
    const segs = u.pathname.split('/');
    const last = segs[segs.length - 1] || '';
    const m = last.match(/\.([a-z0-9]{2,5})$/i);
    const e1 = m ? m[1].toLowerCase() : '';
    if (EXT_KIND[e1]) return e1;
    const fmt = (u.searchParams.get('format') || u.searchParams.get('fm') || u.searchParams.get('ext') || '').toLowerCase();
    if (EXT_KIND[fmt]) return fmt;
    const mt = u.searchParams.get('mimeType') || u.searchParams.get('mime_type') || u.searchParams.get('mime') || '';
    if (MIME_EXT[mt.toLowerCase()]) return MIME_EXT[mt.toLowerCase()];
    if (!e1) {
      // ex.: /images/a/ab/Foto.png/revision/latest
      for (let i = segs.length - 2; i >= 0; i--) {
        const mm = segs[i].match(/\.([a-z0-9]{2,5})$/i);
        if (mm && EXT_KIND[mm[1].toLowerCase()]) return mm[1].toLowerCase();
      }
    }
    return e1;
  };

  BT.kindFromUrl = (url) => {
    if (!url) return null;
    if (url.startsWith('data:')) {
      const m = /^data:(image|video|audio)\//i.exec(url);
      return m ? m[1].toLowerCase() : null;
    }
    return EXT_KIND[BT.extOf(url)] || null;
  };

  BT.kindFromMime = (mime) => {
    mime = String(mime || '').toLowerCase().split(';')[0].trim();
    if (!mime) return null;
    if (mime.includes('mpegurl')) return 'hls';
    if (mime === 'application/dash+xml') return 'dash';
    if (mime === 'video/mp2t' || mime.endsWith('/iso.segment')) return 'segment';
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('audio/')) return 'audio';
    return null;
  };
  BT.isGenericMime = (mime) => /^(|application\/(octet-stream|xml|x-unknown|force-download|download|binary|unknown)|binary\/octet-stream|text\/(plain|xml))$/i
    .test(String(mime || '').split(';')[0].trim());

  /** Pedaços de stream (HLS/DASH) que não fazem sentido baixar sozinhos. */
  BT.isSegmentUrl = (url) => {
    let u;
    try { u = new URL(url); } catch { return false; }
    const p = u.pathname.toLowerCase();
    if (/\.(ts|m4s|m4f|cmfv|cmfa|cmft|fmp4)$/.test(p)) return true;
    if (/(?:^|[/_.-])(?:seg|segment|frag|fragment|chunk)[-_]?\d+/.test(p)) return true;
    if (/\/(vid|aud)\/(?:[a-z0-9]+\/)?\d+\/\d+\//.test(p) && /twimg\.com$/.test(u.hostname)) return true; // fragmentos do X
    if (/\/range\/\d+-\d+/.test(p) || /\/bytes?=\d+-\d+/.test(p)) return true;
    const r = u.searchParams.get('range');
    return !!(r && /^\d+-\d+$/.test(r));
  };

  /** Trailer/prévia de hover (ex.: trailer_nome.mp4, /previews/…) — não é o vídeo completo. */
  BT.looksLikePreviewUrl = (url) => {
    try {
      const p = new URL(url).pathname.toLowerCase();
      return /(^|[/_.-])(trailers?|previews?|teasers?|samples?|thumbs?|hover|preview_?\d*)([/_.-]|$)/.test(p);
    } catch { return false; }
  };

  /** Remove parâmetros que fazem o servidor devolver só um pedaço (Instagram/Facebook). */
  BT.normalizeMediaUrl = (url) => {
    if (!url || !/^https?:/i.test(url)) return url;
    try {
      const u = new URL(url);
      u.hash = '';
      if (u.searchParams.has('bytestart') || u.searchParams.has('byteend')) {
        u.searchParams.delete('bytestart');
        u.searchParams.delete('byteend');
      }
      return u.href;
    } catch { return url; }
  };

  BT.hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
  /** Sites cujo CDN só aceita o próprio Referer (ex.: RedGifs devolve 403 com o Referer do Reddit). */
  BT.refererOverride = (url) => {
    const h = BT.hostOf(url);
    if (/(^|\.)redgifs\.com$/.test(h)) return 'https://www.redgifs.com/';
    return null;
  };
  BT.refererFor = (ref) => {
    try {
      const u = new URL(ref);
      return /^https?:$/.test(u.protocol) ? u.origin + '/' : null;
    } catch { return null; }
  };

  /* ---------------- Qualidade ---------------- */
  BT.qualityOf = (s) => {
    if (!s) return 0;
    s = String(s).toLowerCase();
    const m = s.match(/(?:^|[^0-9])(4320|2160|1440|1080|720|540|480|360|240|144)p?(?![0-9])/);
    if (m) return +m[1];
    if (/\b8k\b/.test(s)) return 4320;
    if (/\b(4k|uhd)\b/.test(s)) return 2160;
    if (/\b(qhd|2k)\b/.test(s)) return 1440;
    if (/\b(fhd|fullhd|full[ _-]hd)\b/.test(s)) return 1080;
    if (/\bhd\b/.test(s)) return 720;
    if (/\bsd\b/.test(s)) return 480;
    if (/\b(ld|low|mobile)\b/.test(s)) return 240;
    return 0;
  };

  /* ---------------- Anúncios / rastreadores ---------------- */
  const AD_HOSTS = [
    'doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'google-analytics.com', 'googletagmanager.com',
    'googletagservices.com', 'adservice.google.com', 'imasdk.googleapis.com', 'adnxs.com', 'advertising.com', 'taboola.com',
    'outbrain.com', 'criteo.com', 'criteo.net', 'amazon-adsystem.com', 'adsrvr.org', 'rubiconproject.com', 'pubmatic.com',
    'openx.net', 'scorecardresearch.com', 'quantserve.com', 'moatads.com', 'casalemedia.com', 'smartadserver.com', 'yieldmo.com',
    'adform.net', 'bidswitch.net', 'media.net', 'teads.tv', 'zemanta.com', 'revcontent.com', 'mgid.com', 'crwdcntrl.net',
    'exoclick.com', 'exosrv.com', 'exdynsrv.com', 'trafficjunky.net', 'trafficjunky.com', 'trafficfactory.biz', 'juicyads.com',
    'adsterra.com', 'popads.net', 'popcash.net', 'propellerads.com', 'ero-advertising.com', 'tsyndicate.com', 'trafficstars.com',
    'realsrv.com', 'magsrv.com', 'a-ads.com', 'adtng.com', 'adspyglass.com', 'hilltopads.net', 'clickadu.com', 'onclickads.net',
    'adcash.com', 'plugrush.com', 'adxpansion.com', 'twinrdsrv.com', 'bat.bing.com', 'ads-twitter.com', 'analytics.twitter.com',
    'ads.yahoo.com', 'adsco.re', 'admaven.com', 'pixel.facebook.com', 'connect.facebook.net', 'pornhub-ads', 'adskeeper.com',
    'richpartners.net', 'clickaine.com', 'adsession.com', 'bngpt.com', 'syndication.realsrv.com', 'a.realsrv.com',
    'maxfullad.com', 'xtraffix.com', 'sources.network', 'tributary.network'
  ];
  BT.isAdUrl = (url) => {
    let u;
    try { u = new URL(url); } catch { return false; }
    const h = u.hostname;
    if (AD_HOSTS.some(d => h === d || h.endsWith('.' + d))) return true;
    return /(^|\/)(ads|adserver|adservers|advert|adverts|advertisement|banners?|sponsored|popunder|preroll|vast|vpaid)(\/|$)/i.test(u.pathname) ||
      /^\/www\/delivery\//i.test(u.pathname); // servidores de anúncio OpenX/Revive
  };

  /* ---------------- Versão original/maior de imagens ---------------- */
  /** Retorna candidatos do melhor para o pior; o último é sempre a URL original. */
  BT.upgradeCandidates = (url) => {
    const out = [];
    const push = (x) => { if (x && !out.includes(x)) out.push(x); };
    let u;
    try { u = new URL(url); } catch { return [url]; }
    if (!/^https?:$/.test(u.protocol)) return [url];
    const h = u.hostname, p = u.pathname;
    try {
      // X / Twitter
      if (h === 'pbs.twimg.com' && /^\/(media|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb|card_img)\//.test(p)) {
        if (/:[a-z0-9]+$/i.test(p)) push(url.replace(/:[a-z0-9]+(?=$|\?)/i, ':orig'));
        else { const x = new URL(url); x.searchParams.set('name', 'orig'); push(x.href); x.searchParams.set('name', '4096x4096'); push(x.href); }
      }
      // Pinterest
      if (h === 'i.pinimg.com') {
        const m = p.match(/^\/(\d+x\d*|\d*x\d+)\//);
        if (m) { push(url.replace('/' + m[1] + '/', '/originals/')); push(url.replace('/' + m[1] + '/', '/1200x/')); }
      }
      // Reddit
      if (h === 'preview.redd.it') push('https://i.redd.it' + p);
      // Google (Blogger, Fotos, Play, YouTube avatars)
      if (/(^|\.)googleusercontent\.com$|(^|\.)ggpht\.com$/.test(h)) {
        if (/=[a-z]\d[^/]*$/i.test(p + u.search) || /=[swh]\d+/.test(url)) push(url.replace(/=[^=/?#]*$/, '=s0'));
        else if (/\/s\d+(-[a-z0-9-]+)?\//.test(p)) push(url.replace(/\/s\d+(-[a-z0-9-]+)?\//, '/s0/'));
        else if (/\/w\d+-h\d+[^/]*\//.test(p)) push(url.replace(/\/w\d+-h\d+[^/]*\//, '/s0/'));
      }
      // Wikipédia / Wikimedia
      if (h === 'upload.wikimedia.org' && p.includes('/thumb/')) push(url.replace('/thumb/', '/').replace(/\/[^/]+$/, ''));
      // Imgur
      if (h === 'i.imgur.com') {
        const m = p.match(/^\/([a-zA-Z0-9]{7})[sbtmlh]\.(jpe?g|png|gif|webp)$/);
        if (m) push(`https://i.imgur.com/${m[1]}.${m[2]}`);
        if (/\.gifv$/i.test(p)) push(url.replace(/\.gifv(?=$|\?)/i, '.mp4'));
      }
      // Tumblr
      if (/(^|\.)media\.tumblr\.com$/.test(h)) {
        if (/\/s\d+x\d+(_c\d)?\//.test(p)) push(url.replace(/\/s\d+x\d+(_c\d)?\//, '/s2048x3072/'));
        else if (/_\d{2,4}\.(jpe?g|png|gif|webp)$/i.test(p)) push(url.replace(/_\d{2,4}(\.(?:jpe?g|png|gif|webp))(?=$|\?)/i, '_1280$1'));
      }
      // Flickr
      if (/(^|\.)staticflickr\.com$/.test(h) && /_[mnzcqst]\.jpg$/i.test(p)) push(url.replace(/_[mnzcqst]\.jpg(?=$|\?)/i, '_b.jpg'));
      // Amazon
      if (/(^|\.)(media-amazon|ssl-images-amazon|images-amazon)\.com$/.test(h)) push(url.replace(/\._[^/]*_\.(jpe?g|png|gif|webp)(?=$|\?)/i, '.$1'));
      // eBay
      if (h === 'i.ebayimg.com') push(url.replace(/s-l\d+\./, 's-l1600.'));
      // YouTube thumbs
      if (/^i\d?\.ytimg\.com$/.test(h)) push(url.replace(/\/(default|mqdefault|hqdefault|sddefault|hq720)(_[^./]*)?\.(jpg|webp)(\?.*)?$/, '/maxresdefault.jpg'));
      // Shopify
      if (/(^|\.)cdn\.shopify\.com$/.test(h) || p.includes('/cdn/shop/')) {
        const x = new URL(url.replace(/_(\d+x\d*|\d*x\d+|pico|icon|thumb|small|compact|medium|large|grande)(@\dx)?(?=\.(jpe?g|png|gif|webp)(\?|$))/i, ''));
        x.searchParams.delete('width'); x.searchParams.delete('height'); x.searchParams.delete('crop');
        push(x.href);
      }
      // Cloudinary
      if (h === 'res.cloudinary.com') push(url.replace(/\/(image|video)\/upload\/(?:[^/]*[a-z]_[^/]*\/)+(?=v\d+\/)/, '/$1/upload/'));
      // CDNs que aceitam remover parâmetros de redimensionamento
      if (/^i\d\.wp\.com$/.test(h) || /\.imgix\.net$/.test(h) || h === 'images.unsplash.com' || h === 'cdn.sanity.io' ||
          h === 'images.ctfassets.net' || /(^|\.)wp\.com$/.test(h)) {
        const x = new URL(url);
        ['w', 'h', 'width', 'height', 'resize', 'fit', 'crop', 'q', 'quality', 'auto', 'dpr', 'ssl', 'strip', 'zoom'].forEach(k => x.searchParams.delete(k));
        push(x.href);
      }
      // RedGifs: Nome-mobile.mp4 (SD) e Nome-silent.mp4 (sem áudio) -> Nome.mp4 (HD)
      if (/(^|\.)(media|thumbs\d*)\.redgifs\.com$/.test(h) && /-(mobile|silent)\.mp4$/i.test(p)) push(url.replace(/-(mobile|silent)\.mp4(?=$|\?)/i, '.mp4'));
      // RedGifs: stream sd.m3u8 -> hd.m3u8
      if (h === 'api.redgifs.com' && /\/sd\.m3u8$/i.test(p)) push(url.replace(/\/sd\.m3u8(?=$|\?)/i, '/hd.m3u8'));
      // Erome (miniaturas)
      if (/(^|\.)erome\.com$/.test(h) && p.includes('/thumbs/')) push(url.replace('/thumbs/', '/'));
      // WordPress e afins: foto-300x200.jpg → foto.jpg
      if (/-\d{2,5}x\d{2,5}\.(jpe?g|png|gif|webp)$/i.test(p)) push(url.replace(/-\d{2,5}x\d{2,5}(\.(?:jpe?g|png|gif|webp))(?=$|\?)/i, '$1'));
      // Escala @1x → @2x
      if (/@1x\.(jpe?g|png|webp)$/i.test(p)) push(url.replace(/@1x(\.(?:jpe?g|png|webp))(?=$|\?)/i, '@2x$1'));
    } catch { /* regras são best-effort */ }
    push(url);
    return out;
  };

  /* ---------------- Nomes de arquivo ---------------- */
  const GENERIC_NAME = /^(index|master|playlist|chunklist|manifest|media|video|videos|videoplayback|default|file|download|stream|get|view|embed|play|player|hls|dash|output|prog_index|progressive|document|blob|audio|mp4|master_?\w{0,8}|index_?\d*|playlist_?\d*)$/i;
  BT.sanitize = (s, max = 120) => {
    s = String(s || '')
      .replace(/[\u0000-\u001f\u007f<>:"/\\|?*\u200b-\u200f\u2028-\u202e\ufeff]+/g, ' ')
      .replace(/[~]+/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[.\s]+|[.\s]+$/g, '');
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)) s = '_' + s;
    if (s.length > max) s = s.slice(0, max).trim().replace(/[.\s]+$/g, '');
    return s;
  };
  BT.baseNameFromUrl = (url) => {
    try {
      const u = new URL(url);
      if (!/^https?:$/.test(u.protocol)) return '';
      let seg = u.pathname.split('/').filter(Boolean).pop() || '';
      try { seg = decodeURIComponent(seg); } catch { /* mantém */ }
      return seg.replace(/\.[a-z0-9]{2,5}$/i, '');
    } catch { return ''; }
  };
  BT.isGenericName = (n) => !n || n.length < 2 || GENERIC_NAME.test(n) || /^[\d_-]{1,3}$/.test(n) || /[{}]/.test(n) || n.length > 110;
  /** Nome de arquivo com cara de código aleatório (hash, id, uuid…) — não serve como nome. */
  BT.isRandomName = (n) => {
    n = String(n || '');
    if (!n) return true;
    if (/^[0-9a-f]{8,}$/i.test(n) || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(n) || /^\d{5,}$/.test(n)) return true;
    if (/\s/.test(n)) return false;
    // partes sem espaço misturando letras e números, ou maiúsculas/minúsculas embaralhadas (aeoVUvTgj4wHShhN)
    const parts = n.split(/[-_.]+/).filter(Boolean);
    const rnd = (p) => p.length >= 6 && ((/\d/.test(p) && /[a-z]/i.test(p) && !/^\d+(p|k|x\d+)$/i.test(p)) ||
      ((p.match(/[a-z][A-Z]|[A-Z]{2}[a-z]/g) || []).length >= 3));
    return parts.length > 0 && parts.filter(rnd).join('').length >= n.replace(/[-_.]/g, '').length * 0.6;
  };
  /** Título da página sem o nome do site ("Vídeo X - Site", "Fulano no X: \"texto\" / X"). */
  BT.cleanTitle = (t, pageUrl) => {
    t = String(t || '').replace(/\s+/g, ' ').trim();
    const site = BT.hostOf(pageUrl || '').split('.')[0];
    for (let i = 0; i < 2; i++) {
      const m = /^(.{8,}?)\s+[|\-–—\/:•·]\s+([^|\-–—\/]{1,40})$/.exec(t);
      if (!m) break;
      const tail = m[2].toLowerCase().replace(/\s+/g, '');
      if (tail.length <= 25 || (site && tail.includes(site.toLowerCase()))) t = m[1].trim(); else break;
    }
    return t.replace(/^\(\d+\)\s*/, ''); // "(3) Título" (contador de notificações)
  };
  BT.makeBaseName = (item, ctx = {}) => {
    let n = BT.baseNameFromUrl(item.url);
    const title = BT.cleanTitle(ctx.title, ctx.pageUrl);
    const own = String(item.name || '').trim();
    if (BT.isGenericName(n) || BT.isRandomName(n) || /(^|\.)video\.twimg\.com$/.test(BT.hostOf(item.url))) {
      // ordem: nome próprio da mídia (título do vídeo, tweet…) > título da página > site
      n = (own.length >= 3 ? own : '') || title || BT.hostOf(ctx.pageUrl) || 'midia';
      n = n.slice(0, 100);
      if (ctx.index && !item.main) n += ' ' + String(ctx.index).padStart(3, '0');
    }
    return BT.sanitize(n, 120) || 'midia';
  };
  BT.extFor = (item, url) => {
    url = url || item.url || '';
    if (url.startsWith('data:')) {
      const dm = BT.extFromMime(url.slice(5, url.search(/[;,]/)));
      if (dm) return dm;
    }
    const e = BT.extOf(url);
    if (e && EXT_KIND[e] && e !== 'm3u8' && e !== 'm3u' && e !== 'mpd' && e !== 'gifv') return e === 'jpe' ? 'jpg' : e;
    const m = BT.extFromMime(item.mime);
    if (m) return m;
    if (item.kind === 'image') return 'jpg';
    if (item.kind === 'audio') return 'mp3';
    return 'mp4';
  };
  BT.folderFrom = (pattern, pageUrl, title) => {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const site = BT.hostOf(pageUrl) || 'site';
    const p = String(pattern || '')
      .replace(/\{site\}/gi, site)
      .replace(/\{title\}/gi, BT.sanitize(title || '', 60) || site)
      .replace(/\{date\}/gi, date);
    return p.split(/[\\/]+/).map(s => BT.sanitize(s, 80)).filter(s => s && s !== '.' && s !== '..').join('/');
  };

  /* ---------------- Extração de URLs de texto (scripts, JSON, atributos) ---------------- */
  const EXT_RE = 'jpe?g|jfif|png|apng|gif|webp|avif|bmp|svg|heic|tiff?|mp4|m4v|webm|mov|mkv|avi|flv|ogv|3gp|wmv|mpe?g|mp3|m4a|aac|ogg|oga|opus|wav|flac|weba|m3u8|mpd';
  BT.MEDIA_HINT_RE = new RegExp('\\.(' + EXT_RE + ')', 'i');
  const ABS_RE = /(?:https?:)?\/\/[^\s"'<>\\^`{|}]+/gi;
  const REL_RE = new RegExp('["\'(=]\\s*(\\/[^\\s"\'<>\\\\^`{|}()]+?\\.(?:' + EXT_RE + ')(?:\\?[^\\s"\'<>\\\\^`{|}()]*)?)(?=["\')\\s,])', 'gi');
  BT.extractMediaUrls = (text, base) => {
    const out = new Set();
    if (!text) return out;
    if (text.length > 4e6) text = text.slice(0, 4e6);
    if (!BT.MEDIA_HINT_RE.test(text)) return out;
    text = text.replace(/\\u002[fF]/g, '/').replace(/\\\//g, '/').replace(/\\u0026/g, '&').replace(/&amp;/g, '&');
    for (const m of text.matchAll(ABS_RE)) {
      let u = m[0].replace(/[.,;:!)\]]+$/, '');
      if (u.startsWith('//')) u = 'https:' + u;
      if (u.length < 2048 && BT.kindFromUrl(u)) out.add(u);
    }
    for (const m of text.matchAll(REL_RE)) {
      if (m[1].startsWith('//')) continue;
      try { const u = new URL(m[1], base).href; if (BT.kindFromUrl(u)) out.add(u); } catch { /* ignora */ }
    }
    return out;
  };

  /* ---------------- Configurações ---------------- */
  BT.DEFAULT_SETTINGS = {
    folder: 'BaixaTudo',
    minSize: 150,
    bestOnly: true,
    upgrade: true,
    convertTs: true,
    skipAds: true,
    saveAs: false,
    concurrency: 6,
    overlay: true
  };

  /** Configurações salvas + padrões. Troca o padrão antigo ("BaixaTudo/{site}", duas pastas) por uma pasta só. */
  BT.loadSettings = (saved) => {
    const s = Object.assign({}, BT.DEFAULT_SETTINGS, saved || {});
    if (s.folder === 'BaixaTudo/{site}') s.folder = BT.DEFAULT_SETTINGS.folder;
    return s;
  };

  /* ---------------- Itens: preparar, mesclar, filtrar ---------------- */
  BT.prepareItem = (raw, settings) => {
    const it = Object.assign({}, raw);
    if (/^https?:/i.test(it.url)) it.url = BT.normalizeMediaUrl(it.url);
    it.ad = !!(settings.skipAds && BT.isAdUrl(it.url));
    const c = settings.upgrade ? BT.upgradeCandidates(it.url) : [it.url];
    for (const a of raw.alts || []) if (a && !c.includes(a)) c.push(a);
    it.candidates = c;
    it.ci = 0;
    it.key = c[0];
    delete it.alts;
    if (raw.thumbOf) it.thumbOfKey = settings.upgrade ? BT.upgradeCandidates(raw.thumbOf)[0] : raw.thumbOf;
    if (raw.src === 'player') it.fromPlayer = true;
    if (it.kind === 'video' && !it.main && /^https?:/i.test(it.url) && BT.looksLikePreviewUrl(it.url)) it.preview = true;
    return it;
  };
  BT.mergeItem = (a, b) => {
    if ((b.w || 0) * (b.h || 0) > (a.w || 0) * (a.h || 0)) { a.w = b.w; a.h = b.h; a.approx = b.approx; }
    for (const k of ['quality', 'size', 'duration']) if ((b[k] || 0) > (a[k] || 0)) a[k] = b[k];
    for (const k of ['thumb', 'name', 'group', 'mime', 'label', 'thumbOfKey']) if (!a[k] && b[k]) a[k] = b[k];
    if (b.mse) a.mse = true;
    if (b.main) { a.main = true; a.preview = false; }
    if ((b.src === 'redgifs' || b.src === 'twitter') && a.src !== b.src) { a.src = b.src; a.url = b.url; if (b.name) a.name = b.name; } // versão da API (HD) prevalece
    if (b.fromPlayer) { a.fromPlayer = true; a.frameId = b.frameId; a.referer = b.referer || a.referer; }
    if (!b.preview && !a.main) a.preview = false;
    if (a.src === 'net' && b.src !== 'net') { a.src = b.src; a.frameId = b.frameId; a.referer = b.referer || a.referer; a.viaPage = b.viaPage; }
    for (const c of b.candidates || []) if (!a.candidates.includes(c)) a.candidates.push(c);
    return a;
  };
  BT.collect = (frameResults, sniffed, settings, pageUrl) => {
    const map = new Map();
    const add = (raw) => {
      if (!raw || !raw.url || !raw.kind) return;
      const it = BT.prepareItem(raw, settings);
      const prev = map.get(it.key);
      if (prev) BT.mergeItem(prev, it); else map.set(it.key, it);
    };
    for (const fr of frameResults || []) {
      const r = fr && fr.result;
      if (!r || !Array.isArray(r.items)) continue;
      for (const raw of r.items) add(Object.assign({}, raw, { frameId: fr.frameId || 0, referer: raw.referer || r.href || pageUrl }));
    }
    for (const raw of sniffed || []) add(Object.assign({}, raw, { src: 'net' }));
    const items = [...map.values()];

    // O que o player informou (src 'player') é o conteúdo: em quadros com player, qualquer outro
    // vídeo marcado como principal (ex.: anúncio pré-vídeo tocando no mesmo <video>) perde o selo.
    const playerFrames = new Set(items.filter(it => it.fromPlayer).map(it => it.frameId || 0));
    for (const it of items) {
      if (it.main && !it.fromPlayer && playerFrames.has(it.frameId || 0)) it.main = false;
    }
    // RedGifs: com o MP4 HD resolvido pela API, os streams do player embutido são redundantes
    if (items.some(it => it.src === 'redgifs')) {
      for (const it of items) if (it.src !== 'redgifs' && (it.kind === 'hls' || it.kind === 'dash') && /(^|\.)redgifs\.com$/.test(BT.hostOf(it.url))) it.dead = true;
    }
    // X: com o MP4 já resolvido pela API, os streams/pedaços do video.twimg.com são redundantes
    if (items.some(it => it.src === 'twitter')) {
      for (const it of items) if (it.src !== 'twitter' && /(^|\.)video\.twimg\.com$/.test(BT.hostOf(it.url))) it.dead = true;
    }
    // Nenhum principal, mas um único stream na página? É ele.
    const vids = items.filter(it => !it.ad && !it.preview && (it.kind === 'video' || it.kind === 'hls' || it.kind === 'dash') && !it.mse);
    if (!vids.some(it => it.main)) {
      const streams = vids.filter(it => it.kind === 'hls' || it.kind === 'dash');
      if (streams.length === 1) streams[0].main = true;
    }
    return items;
  };

  /**
   * Executado no mundo PRINCIPAL de cada quadro: pergunta aos players conhecidos (JW Player,
   * video.js, Clappr, Flowplayer) qual é o vídeo de conteúdo — eles separam conteúdo de anúncio.
   * Precisa ser autocontido (é serializado pelo chrome.scripting).
   */
  BT.probePlayersInPage = function probePlayersInPage() {
    const out = [];
    const push = (file, extra) => {
      try {
        if (!file || typeof file !== 'string') return;
        const u = new URL(file, location.href).href;
        if (/^https?:/.test(u)) out.push(Object.assign({ url: u }, extra));
      } catch { /* ignora */ }
    };
    try {
      if (typeof window.jwplayer === 'function') {
        for (let i = 0; i < 12; i++) {
          let p;
          try { p = window.jwplayer(i); } catch { break; }
          if (!p || typeof p.getPlaylist !== 'function') break;
          for (const item of (p.getPlaylist() || [])) {
            const srcs = item.sources && item.sources.length ? item.sources : [{ file: item.file, label: item.label, type: item.type }];
            for (const s of srcs) push(s.file, { type: s.type || '', label: s.label || '', title: item.title || '', image: item.image || '', player: 'jwplayer' });
          }
        }
      }
    } catch { /* ignora */ }
    try {
      const vjs = window.videojs;
      if (vjs && typeof vjs.getPlayers === 'function') {
        for (const p of Object.values(vjs.getPlayers() || {})) {
          if (!p || typeof p.currentSources !== 'function') continue;
          const poster = typeof p.poster === 'function' ? p.poster() : '';
          for (const s of (p.currentSources() || [])) push(s.src, { type: s.type || '', label: s.label || s.res || '', image: poster || '', player: 'videojs' });
        }
      }
    } catch { /* ignora */ }
    try {
      const cp = window.player;
      if (window.Clappr && cp && cp.options) {
        const srcs = [].concat(cp.options.sources || cp.options.source || []);
        for (const s of srcs) push(typeof s === 'string' ? s : s && s.source, { player: 'clappr', image: cp.options.poster || '' });
      }
    } catch { /* ignora */ }
    try {
      if (typeof window.flowplayer === 'function') {
        const api = window.flowplayer();
        const v = api && api.video;
        if (v) for (const s of (v.sources || [{ src: v.src, type: v.type }])) push(s && s.src, { type: (s && s.type) || '', player: 'flowplayer' });
      }
    } catch { /* ignora */ }
    return out.slice(0, 50);
  };

  /* ---------------- X / Twitter ----------------
     O vídeo do X toca por stream (blob/MSE). A API pública de embed (cdn.syndication.twimg.com)
     lista os MP4 de cada tweet em várias qualidades: pegamos o de maior bitrate. */
  /** "@usuário - texto do tweet" (sem links), ou "@usuário id" se não houver texto. */
  BT.tweetName = (user, text, id) => {
    const txt = String(text || '').replace(/https?:\/\/\S+/g, '').replace(/[@#]\w+/g, (m) => m.slice(1)).replace(/\s+/g, ' ').trim().slice(0, 80);
    return '@' + (user || 'x') + ' - ' + (txt || id);
  };
  BT.twitterToken = (id) => ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
  BT.fetchTwitterVideos = async (ids, mainId) => {
    const out = [];
    const take = (t, fallbackId) => {
      if (!t || !Array.isArray(t.mediaDetails)) return;
      const tid = t.id_str || fallbackId;
      const user = (t.user && t.user.screen_name) || 'x';
      t.mediaDetails.forEach((m, i) => {
        const vars = ((m.video_info && m.video_info.variants) || []).filter(v => v.content_type === 'video/mp4' && v.url);
        if (!vars.length) return;
        vars.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
        const best = vars[0];
        const res = /\/(\d+)x(\d+)\//.exec(best.url);
        out.push({
          url: best.url, kind: 'video', src: 'twitter', thumb: m.media_url_https || undefined,
          w: res ? +res[1] : 0, h: res ? +res[2] : 0, quality: res ? Math.min(+res[1], +res[2]) : 0,
          name: BT.tweetName(user, t.text, tid) + (t.mediaDetails.length > 1 ? ' ' + (i + 1) : ''),
          duration: m.video_info.duration_millis ? m.video_info.duration_millis / 1000 : 0,
          main: !!mainId && tid === mainId, referer: 'https://x.com/',
          alts: vars.slice(1).map(v => v.url)
        });
      });
    };
    await Promise.all([...new Set(ids)].slice(0, 60).map(async (id) => {
      try {
        const r = await fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=pt&token=${BT.twitterToken(id)}`);
        if (!r.ok) return;
        const j = await r.json();
        take(j, id);
        if (j.quoted_tweet) take(j.quoted_tweet);
      } catch (e) { if (globalThis.BT_DEBUG) console.warn(e); /* tweet privado/apagado */ }
    }));
    return out;
  };
  /* RedGifs: pela API (token temporário), pega sempre a versão HD do vídeo. */
  BT.fetchRedgifs = async (ids, mainIds) => {
    const out = [];
    if (!ids.length) return out;
    let token;
    try { token = (await (await fetch('https://api.redgifs.com/v2/auth/temporary')).json()).token; } catch { return out; }
    await Promise.all([...new Set(ids)].slice(0, 40).map(async (id) => {
      try {
        const r = await fetch('https://api.redgifs.com/v2/gifs/' + id.toLowerCase(), { headers: { Authorization: 'Bearer ' + token } });
        if (!r.ok) return;
        const g = (await r.json()).gif;
        const u = g && g.urls;
        if (!u || !(u.hd || u.sd)) return;
        out.push({
          url: u.hd || u.sd, kind: 'video', src: 'redgifs', thumb: u.poster || u.thumbnail || undefined,
          w: g.width || 0, h: g.height || 0, quality: Math.min(g.width || 0, g.height || 0), duration: g.duration || 0,
          name: 'redgifs ' + g.id, main: !!(mainIds && mainIds.includes(id.toLowerCase())), referer: 'https://www.redgifs.com/',
          alts: [u.sd, u.silent].filter(Boolean)
        });
      } catch { /* removido/privado */ }
    }));
    return out;
  };
  BT.addRedgifsItems = async (frames) => {
    const ids = [], mains = [];
    for (const f of frames || []) {
      const r = f && f.result;
      if (!r || !Array.isArray(r.redgifs)) continue;
      ids.push(...r.redgifs);
      if (r.redgifsMain) mains.push(...r.redgifsMain);
    }
    if (!ids.length) return frames;
    const vids = await BT.fetchRedgifs(ids, mains);
    const top = frames.find(f => f && f.result && Array.isArray(f.result.items));
    if (top && vids.length) top.result.items.push(...vids);
    return frames;
  };

  /** Mundo PRINCIPAL: devolve o que o ouvinte (content/x-hook.js) guardou das respostas do próprio X. */
  BT.probeXInPage = function probeXInPage() { return Object.values(window.__btXVideos || {}).slice(-300); };

  /** Acrescenta os vídeos do X aos resultados: primeiro o que o próprio X carregou (logado, sensível),
      depois a API pública de embed para os tweets que faltarem. */
  BT.addTwitterItems = async (frames, hooked) => {
    const top = (frames || []).find(f => f && f.result && Array.isArray(f.result.tweets));
    if (!top) return frames;
    const mainId = top.result.tweetMain;
    const vids = [];
    const have = new Set();
    for (const h of hooked || []) {
      if (!h || !h.url) continue;
      have.add(h.id);
      const res = /\/(\d+)x(\d+)\//.exec(h.url);
      vids.push({
        url: h.url, kind: 'video', src: 'twitter', thumb: h.poster || undefined,
        w: res ? +res[1] : 0, h: res ? +res[2] : 0, quality: res ? Math.min(+res[1], +res[2]) : 0,
        name: BT.tweetName(h.user, h.text, h.id) + (h.multi ? ' ' + h.n : ''), duration: h.duration || 0,
        main: !!mainId && h.id === mainId, referer: 'https://x.com/', alts: h.alts || []
      });
    }
    const missing = (top.result.tweets || []).filter(id => !have.has(id));
    if (missing.length) vids.push(...await BT.fetchTwitterVideos(missing, mainId));
    if (!vids.length) return frames;
    top.result.items.push(...vids);
    for (const it of top.result.items) {
      if (it.src === 'twitter') continue;
      if (it.mse || (it.url || '').startsWith('blob:') || /(^|\.)video\.twimg\.com$/.test(BT.hostOf(it.url))) it.dead = true;
    }
    return frames;
  };

  /** Junta o resultado dos players (por quadro) aos resultados do scanner. */
  BT.mergePlayerResults = (frames, probes) => {
    const byFrame = new Map((frames || []).map(f => [f.frameId || 0, f]));
    for (const pr of probes || []) {
      const list = pr && Array.isArray(pr.result) ? pr.result : [];
      if (!list.length) continue;
      const fid = pr.frameId || 0;
      let fr = byFrame.get(fid);
      if (!fr || !fr.result) { fr = { frameId: fid, result: { href: '', title: '', items: [] } }; frames.push(fr); byFrame.set(fid, fr); }
      for (const p of list) {
        const t = String(p.type || '').toLowerCase();
        let kind = /mpegurl|hls|m3u8/.test(t) ? 'hls' : /dash|mpd/.test(t) ? 'dash' : BT.kindFromUrl(p.url);
        if (!kind || kind === 'image') kind = 'video';
        // O JW Player numera as fontes sem nome ("0", "1"…): isso não é qualidade
        const label = /^\d{1,2}$/.test(String(p.label || '').trim()) ? '' : String(p.label || '').trim();
        fr.result.items.push({
          url: p.url, kind, src: 'player', main: true, quality: BT.qualityOf(label) || BT.qualityOf(p.url),
          label: label.slice(0, 24), name: String(p.title || '').slice(0, 100), thumb: p.image || undefined,
          referer: fr.result.href || undefined
        });
      }
    }
    return frames;
  };

  BT.tabOf = (it) => (it.kind === 'hls' || it.kind === 'dash') ? 'stream' : it.kind;
  /** A aba "Vídeos" também mostra os streams (para o usuário, um stream é o vídeo). */
  BT.inTab = (it, tab) => tab === 'all' || BT.tabOf(it) === tab || (tab === 'video' && BT.tabOf(it) === 'stream');
  BT.rank = (it) => {
    const q = it.quality || it.h || 0;
    return q * 1e13 + (it.size || 0) + (it.w || 0) * (it.h || 0);
  };
  const Q_TOKEN = /(^|[^0-9])(4320|2160|1440|1080|720|540|480|360|240|144)p?(?![0-9])/g;
  BT.groupKey = (it) => {
    if (it.group && /^reddit-/.test(it.group)) return 'g:' + it.group; // HLS e DASH do mesmo vídeo
    if (it.group) return it.kind + ':' + it.group;
    if ((it.kind === 'video' || it.kind === 'audio') && /^https?:/.test(it.url)) {
      const base = it.url.split('?')[0];
      const stem = base.replace(Q_TOKEN, '$1{q}');
      if (stem !== base) return it.kind + ':s:' + stem;
    }
    return null;
  };
  /**
   * o = { kind, minSize, bestOnly, skipAds, search, hidden:Set, strictUnknown }
   */
  BT.filterItems = (items, o) => {
    let list = items.filter(it => !(o.skipAds && it.ad) && !it.dead);
    if (o.bestOnly) {
      const keys = new Set(list.map(it => it.key));
      list = list.filter(it => !(it.thumbOfKey && it.thumbOfKey !== it.key && keys.has(it.thumbOfKey)));
      if (o.hidden && o.hidden.size) list = list.filter(it => !o.hidden.has(it.url));
      // Trailers/prévias de outros vídeos (miniaturas que tocam ao passar o mouse)
      list = list.filter(it => !it.preview);
      if (list.some(it => it.kind === 'hls' || it.kind === 'dash')) list = list.filter(it => !it.mse);
      const best = new Map();
      for (const it of list) {
        const g = BT.groupKey(it);
        if (!g) continue;
        const cur = best.get(g);
        if (!cur || BT.rank(it) > BT.rank(cur)) best.set(g, it);
      }
      list = list.filter(it => { const g = BT.groupKey(it); return !g || best.get(g) === it; });
    }
    if (o.minSize > 0) {
      list = list.filter(it => {
        if (it.kind !== 'image') return true;
        if (it.w && it.h) return Math.max(it.w, it.h) >= o.minSize;
        if (o.strictUnknown) return ['img', 'link', 'link-full', 'meta', 'poster'].includes(it.src);
        return true;
      });
    }
    if (o.kind && o.kind !== 'all') list = list.filter(it => BT.inTab(it, o.kind));
    if (o.search) {
      const q = o.search.toLowerCase();
      list = list.filter(it => (it.url + ' ' + (it.name || '') + ' ' + (it.label || '')).toLowerCase().includes(q));
    }
    return list;
  };
  BT.toPayload = (it) => ({
    url: it.candidates[it.ci || 0] || it.url,
    candidates: it.candidates.slice(it.ci || 0),
    kind: it.kind, name: it.name || '', referer: it.referer || '', frameId: it.frameId || 0,
    viaPage: !!it.viaPage, mse: !!it.mse, mime: it.mime || '', label: it.label || '', size: it.size || 0, main: !!it.main
  });

  /* ---------------- Formatação ---------------- */
  BT.formatBytes = (n) => {
    if (!n || n < 0) return '';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (i === 0 ? n : n.toFixed(n < 10 ? 1 : 0)) + ' ' + u[i];
  };
  BT.formatDuration = (s) => {
    if (!s || !isFinite(s)) return '';
    s = Math.round(s);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
    const p = (x) => String(x).padStart(2, '0');
    return h ? `${h}:${p(m)}:${p(ss)}` : `${m}:${p(ss)}`;
  };

  globalThis.BT = BT;
})();
