/* BaixaTudo — leitura de playlists HLS (.m3u8) e manifestos DASH (.mpd).
   Script clássico: expõe globalThis.BTM. parseMpd precisa de DOMParser (popup/offscreen). */
(() => {
  'use strict';
  const BTM = {};
  const resolve = (u, base) => { try { return new URL(u, base).href; } catch { return u; } };
  BTM.resolve = resolve;

  function parseAttrs(s) {
    const out = {};
    const re = /([A-Za-z0-9_-]+)\s*=\s*("([^"]*)"|[^,]*)/g;
    let m;
    while ((m = re.exec(s))) out[m[1].toUpperCase()] = m[3] !== undefined ? m[3] : m[2].trim();
    return out;
  }
  function parseByteRange(s, prevEnd) {
    if (!s) return null;
    const [n, o] = String(s).split('@');
    const len = parseInt(n, 10);
    if (!(len > 0)) return null;
    const off = o !== undefined ? parseInt(o, 10) : (prevEnd || 0);
    return [off, off + len - 1];
  }

  /* ======================= HLS ======================= */
  BTM.parseM3U8 = (text, baseUrl) => {
    text = String(text || '').replace(/^\ufeff/, '');
    if (!/^\s*#EXTM3U/.test(text)) throw new Error('O arquivo não é uma playlist M3U8');
    const pl = {
      master: false, variants: [], media: [], segments: [], endList: false, vod: false,
      drm: false, encrypted: false, duration: 0, mediaSequence: 0, live: false
    };
    let pendingVar = null, key = null, map = null, dur = 0, br = null;
    const lastEnd = Object.create(null);
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      if (line[0] === '#') {
        const i = line.indexOf(':');
        const tag = i < 0 ? line : line.slice(0, i);
        const val = i < 0 ? '' : line.slice(i + 1);
        switch (tag) {
          case '#EXT-X-STREAM-INF': pl.master = true; pendingVar = parseAttrs(val); break;
          case '#EXT-X-MEDIA': {
            const a = parseAttrs(val);
            pl.master = true;
            pl.media.push({
              type: (a.TYPE || '').toUpperCase(), groupId: a['GROUP-ID'], name: a.NAME, lang: a.LANGUAGE,
              def: a.DEFAULT === 'YES', auto: a.AUTOSELECT === 'YES', uri: a.URI ? resolve(a.URI, baseUrl) : null
            });
            break;
          }
          case '#EXT-X-SESSION-KEY':
          case '#EXT-X-KEY': {
            const a = parseAttrs(val);
            const method = (a.METHOD || 'NONE').toUpperCase();
            const fmt = (a.KEYFORMAT || 'identity').toLowerCase();
            if (method === 'NONE') { if (tag === '#EXT-X-KEY') key = null; }
            else if (method === 'AES-128' && fmt === 'identity') {
              pl.encrypted = true;
              if (tag === '#EXT-X-KEY') key = { method, uri: resolve(a.URI, baseUrl), iv: a.IV || null };
            } else {
              pl.drm = true; // SAMPLE-AES / FairPlay / Widevine / PlayReady
              if (tag === '#EXT-X-KEY') key = { method, drm: true };
            }
            break;
          }
          case '#EXT-X-MAP': {
            const a = parseAttrs(val);
            map = { uri: resolve(a.URI, baseUrl), range: parseByteRange(a.BYTERANGE, 0), key };
            break;
          }
          case '#EXTINF': dur = parseFloat(val) || 0; break;
          case '#EXT-X-BYTERANGE': br = val; break;
          case '#EXT-X-MEDIA-SEQUENCE': pl.mediaSequence = parseInt(val, 10) || 0; break;
          case '#EXT-X-ENDLIST': pl.endList = true; break;
          case '#EXT-X-PLAYLIST-TYPE': if (/VOD/i.test(val)) pl.vod = true; break;
          default: break;
        }
        continue;
      }
      const uri = resolve(line, baseUrl);
      if (pendingVar) {
        const a = pendingVar;
        pendingVar = null;
        const res = (a.RESOLUTION || '').split('x');
        pl.variants.push({
          uri, bandwidth: +(a.BANDWIDTH || a['AVERAGE-BANDWIDTH'] || 0), width: +res[0] || 0, height: +res[1] || 0,
          codecs: a.CODECS || '', audio: a.AUDIO || null, fps: +a['FRAME-RATE'] || 0
        });
        continue;
      }
      let range = null;
      if (br) { range = parseByteRange(br, lastEnd[uri]); if (range) lastEnd[uri] = range[1] + 1; br = null; }
      pl.segments.push({ uri, duration: dur, key, map, range, seq: pl.mediaSequence + pl.segments.length });
      pl.duration += dur;
      dur = 0;
    }
    pl.live = !pl.master && !pl.endList && !pl.vod;
    return pl;
  };

  BTM.pickBestVariant = (pl) => {
    const vs = pl.variants.filter(v => v.uri);
    if (!vs.length) return null;
    const hasVideo = (v) => v.height > 0 || /avc|hvc|hev|vp0?9|av01|vp8/i.test(v.codecs);
    const pool = vs.some(hasVideo) ? vs.filter(hasVideo) : vs;
    return pool.slice().sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth))[0];
  };
  /** Faixa de áudio separada (quando o vídeo não traz áudio embutido). */
  BTM.pickAudioRendition = (pl, variant) => {
    if (!variant || !variant.audio) return null;
    const list = pl.media.filter(m => m.type === 'AUDIO' && m.groupId === variant.audio);
    if (!list.length) return null;
    const d = list.find(m => m.def) || list.find(m => m.auto) || list[0];
    return d.uri ? d : null;
  };

  /* ======================= DASH ======================= */
  function isoDur(s) {
    if (!s) return 0;
    const m = /^P(?:([\d.]+)Y)?(?:([\d.]+)M)?(?:([\d.]+)W)?(?:([\d.]+)D)?(?:T(?:([\d.]+)H)?(?:([\d.]+)M)?(?:([\d.]+)S)?)?$/.exec(String(s).trim());
    if (!m) return 0;
    const n = (i) => parseFloat(m[i] || 0);
    return n(1) * 31536000 + n(2) * 2592000 + n(3) * 604800 + n(4) * 86400 + n(5) * 3600 + n(6) * 60 + n(7);
  }
  BTM.isoDur = isoDur;
  const kids = (el, name) => Array.from(el.children).filter(c => c.localName === name);
  const kid = (el, name) => kids(el, name)[0] || null;
  const rng = (s) => { if (!s) return null; const m = /^(\d+)-(\d+)$/.exec(String(s).trim()); return m ? [+m[1], +m[2]] : null; };

  BTM.parseMpd = (text, mpdUrl) => {
    const doc = new DOMParser().parseFromString(String(text || ''), 'application/xml');
    const root = doc.documentElement;
    if (!root || root.localName !== 'MPD') throw new Error('Manifesto DASH inválido');
    const baseOf = (el, parentBase) => {
      const b = kid(el, 'BaseURL');
      return b && b.textContent.trim() ? resolve(b.textContent.trim(), parentBase) : parentBase;
    };
    const live = root.getAttribute('type') === 'dynamic';
    const drm = doc.getElementsByTagNameNS('*', 'ContentProtection').length > 0;
    const mpdDur = isoDur(root.getAttribute('mediaPresentationDuration'));
    const mpdBase = baseOf(root, mpdUrl);
    const periods = kids(root, 'Period');
    if (!periods.length) throw new Error('Manifesto DASH sem períodos');

    // Usa o período mais longo (períodos curtos costumam ser anúncios inseridos)
    let period = periods[0], pDur = -1;
    periods.forEach((p, i) => {
      let d = isoDur(p.getAttribute('duration'));
      if (!d) {
        const st = isoDur(p.getAttribute('start'));
        const next = periods[i + 1];
        d = next && next.getAttribute('start') ? isoDur(next.getAttribute('start')) - st : (mpdDur ? mpdDur - st : 0);
      }
      if (d > pDur) { pDur = d; period = p; }
    });
    pDur = Math.max(0, pDur);

    const pBase = baseOf(period, mpdBase);
    const pTpl = kid(period, 'SegmentTemplate');
    const reps = [];
    for (const as of kids(period, 'AdaptationSet')) {
      const asBase = baseOf(as, pBase);
      const asType = as.getAttribute('contentType') || (as.getAttribute('mimeType') || '').split('/')[0];
      const asTpl = kid(as, 'SegmentTemplate'), asList = kid(as, 'SegmentList');
      for (const r of kids(as, 'Representation')) {
        const mime = r.getAttribute('mimeType') || as.getAttribute('mimeType') || '';
        const codecs = r.getAttribute('codecs') || as.getAttribute('codecs') || '';
        let type = r.getAttribute('contentType') || asType || mime.split('/')[0];
        if (!type) type = /avc|hvc|hev|vp0?9|av01|vp8/i.test(codecs) ? 'video' : /mp4a|opus|ac-3|ec-3|vorbis|flac/i.test(codecs) ? 'audio' : '';
        if (type !== 'video' && type !== 'audio') continue;
        const rep = {
          id: r.getAttribute('id') || '', bandwidth: +r.getAttribute('bandwidth') || 0,
          width: +(r.getAttribute('width') || as.getAttribute('width')) || 0,
          height: +(r.getAttribute('height') || as.getAttribute('height')) || 0,
          mime, codecs, type, lang: as.getAttribute('lang') || '', init: null, segments: []
        };
        const base = baseOf(r, asBase);
        const tpl = mergeTpl([pTpl, asTpl, kid(r, 'SegmentTemplate')]);
        const list = kid(r, 'SegmentList') || asList;
        if (tpl) Object.assign(rep, expandTemplate(tpl, rep, base, pDur));
        else if (list) Object.assign(rep, expandList(list, base));
        else { rep.single = true; rep.segments = [{ url: base, range: null }]; }
        reps.push(rep);
      }
    }
    const video = reps.filter(r => r.type === 'video').sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));
    const audio = reps.filter(r => r.type === 'audio').sort((a, b) => b.bandwidth - a.bandwidth);
    return { live, drm, duration: pDur || mpdDur, video, audio };
  };

  function mergeTpl(els) {
    const list = els.filter(Boolean);
    if (!list.length) return null;
    const t = { timeline: null };
    for (const el of list) {
      for (const a of el.attributes) t[a.name] = a.value;
      const tl = kid(el, 'SegmentTimeline');
      if (tl) t.timeline = tl;
    }
    return t;
  }
  function expandTemplate(t, rep, base, pDur) {
    const ts = +t.timescale || 1;
    const start = t.startNumber != null ? +t.startNumber : 1;
    const fill = (s, num, time) => String(s)
      .replace(/\$(RepresentationID|Number|Time|Bandwidth)(?:%0(\d+)d)?\$/g, (m, n, w) => {
        let v = n === 'RepresentationID' ? rep.id : n === 'Number' ? num : n === 'Time' ? time : rep.bandwidth;
        v = String(v);
        return w ? v.padStart(+w, '0') : v;
      })
      .replace(/\$\$/g, '$');
    const init = t.initialization ? { url: resolve(fill(t.initialization, start, 0), base), range: null } : null;
    const segs = [];
    if (t.media) {
      if (t.timeline) {
        let time = 0, num = start;
        const S = kids(t.timeline, 'S');
        for (let i = 0; i < S.length && segs.length < 200000; i++) {
          const s = S[i];
          if (s.hasAttribute('t')) time = +s.getAttribute('t');
          const d = +s.getAttribute('d');
          if (!(d > 0)) continue;
          let r = +(s.getAttribute('r') || 0);
          if (r < 0) {
            const next = S[i + 1];
            const end = next && next.hasAttribute('t') ? +next.getAttribute('t') : (pDur ? pDur * ts : time + d);
            r = Math.max(0, Math.ceil((end - time) / d) - 1);
          }
          for (let k = 0; k <= r; k++) {
            segs.push({ url: resolve(fill(t.media, num, time), base), range: null });
            time += d; num++;
          }
        }
      } else if (+t.duration > 0 && pDur > 0) {
        const d = +t.duration / ts;
        const count = Math.min(200000, Math.ceil(pDur / d - 1e-6));
        for (let k = 0; k < count; k++) segs.push({ url: resolve(fill(t.media, start + k, k * +t.duration), base), range: null });
      }
    }
    return { init, segments: segs };
  }
  function expandList(list, base) {
    const ini = kid(list, 'Initialization');
    const init = ini ? { url: ini.getAttribute('sourceURL') ? resolve(ini.getAttribute('sourceURL'), base) : base, range: rng(ini.getAttribute('range')) } : null;
    const segs = kids(list, 'SegmentURL').map(s => ({
      url: s.getAttribute('media') ? resolve(s.getAttribute('media'), base) : base,
      range: rng(s.getAttribute('mediaRange'))
    }));
    return { init, segments: segs };
  }

  globalThis.BTM = BTM;
})();
