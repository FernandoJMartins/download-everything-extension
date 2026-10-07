/* BaixaTudo — manipulação de MP4 fragmentado (fMP4/CMAF) sem dependências.
   - combine([video, audio]) junta faixas separadas (HLS com áudio à parte, DASH) num único .mp4
   - combine([stream]) limpa um stream único (remove sidx/styp, zera o tempo inicial)
   Cada "stream" é uma lista de pedaços { data: Uint8Array, offset: posição original no arquivo }.
   Expõe globalThis.BTMp4. */
(() => {
  'use strict';

  const u32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
  const w32 = (b, o, v) => { b[o] = (v >>> 24) & 255; b[o + 1] = (v >>> 16) & 255; b[o + 2] = (v >>> 8) & 255; b[o + 3] = v & 255; };
  const u64 = (b, o) => u32(b, o) * 4294967296 + u32(b, o + 4);
  const w64 = (b, o, v) => { w32(b, o, Math.floor(v / 4294967296)); w32(b, o + 4, v >>> 0); };
  const fourcc = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

  function boxes(b, start = 0, end = b.length) {
    const out = [];
    let p = start;
    while (p + 8 <= end) {
      let size = u32(b, p);
      const type = fourcc(b, p + 4);
      let hdr = 8;
      if (size === 1) { if (p + 16 > end) break; size = u64(b, p + 8); hdr = 16; }
      else if (size === 0) size = end - p;
      if (size < hdr || p + size > end) break; // caixa truncada
      out.push({ type, start: p, size, hdr, end: p + size });
      p += size;
    }
    return out;
  }
  const kidsOf = (b, box) => boxes(b, box.start + box.hdr, box.end);
  const child = (b, box, type) => kidsOf(b, box).find(x => x.type === type) || null;

  function makeBox(type, parts) {
    let len = 8;
    for (const p of parts) len += p.length;
    const out = new Uint8Array(len);
    w32(out, 0, len);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    let o = 8;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }

  function drmError() {
    const e = new Error('Conteúdo protegido por DRM — não é possível baixar.');
    e.fatal = true; e.drm = true;
    return e;
  }

  function trackInfo(b, trak) {
    const tkhd = child(b, trak, 'tkhd');
    if (!tkhd) throw new Error('trak sem tkhd');
    const v = b[tkhd.start + tkhd.hdr];
    const idOff = tkhd.start + tkhd.hdr + 4 + (v === 1 ? 16 : 8);
    let timescale = 0, handler = '';
    const mdia = child(b, trak, 'mdia');
    if (mdia) {
      const mdhd = child(b, mdia, 'mdhd');
      if (mdhd) { const mv = b[mdhd.start + mdhd.hdr]; timescale = u32(b, mdhd.start + mdhd.hdr + 4 + (mv === 1 ? 16 : 8)); }
      const hdlr = child(b, mdia, 'hdlr');
      if (hdlr) handler = fourcc(b, hdlr.start + hdlr.hdr + 8);
    }
    return { id: u32(b, idOff), idOff, timescale, handler };
  }

  function hasDrm(b, moov) {
    const CONTAINERS = ['trak', 'mdia', 'minf', 'stbl', 'mvex', 'edts'];
    const walk = (box) => {
      for (const k of kidsOf(b, box)) {
        if (k.type === 'pssh' || k.type === 'sinf') return true;
        if (k.type === 'stsd') {
          for (const e of boxes(b, k.start + k.hdr + 8, k.end)) if (/^enc[vast]$/.test(e.type)) return true;
        } else if (CONTAINERS.includes(k.type) && walk(k)) return true;
      }
      return false;
    };
    return walk(moov);
  }

  function parseStream(chunks) {
    const s = { ftyp: null, moov: null, frags: [] };
    let cur = null;
    for (const c of chunks) {
      if (!c || !c.data || !c.data.length) continue;
      const b = c.data;
      for (const bx of boxes(b)) {
        if (bx.type === 'ftyp') { if (!s.ftyp) s.ftyp = b.subarray(bx.start, bx.end); }
        else if (bx.type === 'moov') { if (!s.moov) s.moov = { b, box: bx }; }
        else if (bx.type === 'moof') {
          cur = { moof: b.subarray(bx.start, bx.end), hdr: bx.hdr, mdats: [], oldPos: (c.offset || 0) + bx.start };
          s.frags.push(cur);
        } else if (bx.type === 'mdat') { if (cur) cur.mdats.push(b.subarray(bx.start, bx.end)); }
        // styp, sidx, ssix, prft, emsg, free, skip, mfra… são descartados
      }
    }
    return s;
  }

  function fragInfos(m, hdr) {
    const out = [];
    for (const traf of boxes(m, hdr, m.length).filter(x => x.type === 'traf')) {
      const tfhd = child(m, traf, 'tfhd');
      if (!tfhd) continue;
      const inf = { tfhdStart: tfhd.start + tfhd.hdr };
      inf.flags = u32(m, inf.tfhdStart) & 0xffffff;
      inf.trackId = u32(m, inf.tfhdStart + 4);
      const tfdt = child(m, traf, 'tfdt');
      if (tfdt) {
        inf.tfdtV = m[tfdt.start + tfdt.hdr];
        inf.tfdtOff = tfdt.start + tfdt.hdr + 4;
        inf.bmdt = inf.tfdtV === 1 ? u64(m, inf.tfdtOff) : u32(m, inf.tfdtOff);
      }
      out.push(inf);
    }
    return out;
  }

  function defaultFtyp() {
    const enc = (s) => Uint8Array.from(s, ch => ch.charCodeAt(0));
    const minor = new Uint8Array(4); w32(minor, 0, 512);
    return makeBox('ftyp', [enc('isom'), minor, enc('isom'), enc('iso6'), enc('iso2'), enc('avc1'), enc('mp41')]);
  }

  /**
   * Junta 1..N streams fMP4 num único arquivo. Retorna lista de Uint8Array (para new Blob()).
   */
  function combine(streamsChunks) {
    const S = streamsChunks.map(parseStream);
    for (const s of S) {
      if (!s.moov) throw new Error('Segmento de inicialização (moov) ausente');
      if (hasDrm(s.moov.b, s.moov.box)) throw drmError();
    }
    const used = new Set();
    const traks = [], trexes = [];
    let mvhd = null, mehd = null, others = [];
    S.forEach((s, si) => {
      const b = s.moov.b;
      const kids = kidsOf(b, s.moov.box);
      s.remap = new Map();
      s.tsMap = new Map();
      for (const t of kids.filter(k => k.type === 'trak')) {
        const info = trackInfo(b, t);
        let nid = info.id;
        if (!nid || used.has(nid)) { nid = 1; while (used.has(nid)) nid++; }
        used.add(nid);
        s.remap.set(info.id, nid);
        s.tsMap.set(nid, info.timescale);
        const copy = b.slice(t.start, t.end);
        w32(copy, info.idOff - t.start, nid);
        traks.push(copy);
      }
      const mvex = kids.find(k => k.type === 'mvex');
      if (!mvex) throw new Error('MP4 não fragmentado');
      for (const k of kidsOf(b, mvex)) {
        if (k.type === 'trex') {
          const c = b.slice(k.start, k.end);
          const id = u32(c, k.hdr + 4);
          if (s.remap.has(id)) w32(c, k.hdr + 4, s.remap.get(id));
          trexes.push(c);
        } else if (k.type === 'mehd' && si === 0) mehd = b.slice(k.start, k.end);
      }
      if (si === 0) {
        const mb = kids.find(k => k.type === 'mvhd');
        if (!mb) throw new Error('moov sem mvhd');
        mvhd = b.slice(mb.start, mb.end);
        others = kids.filter(k => !['mvhd', 'trak', 'mvex', 'pssh'].includes(k.type)).map(k => b.slice(k.start, k.end));
      }
    });
    w32(mvhd, mvhd.length - 4, Math.max(0, ...used) + 1); // next_track_ID
    const moov = makeBox('moov', [mvhd, ...others, ...traks, makeBox('mvex', [...(mehd ? [mehd] : []), ...trexes])]);
    const ftyp = (S[0].ftyp && S[0].ftyp.slice()) || (S[1] && S[1].ftyp && S[1].ftyp.slice()) || defaultFtyp();

    // Fragmentos: renumera trilhas e calcula o tempo de cada um
    const lists = S.map((s) => s.frags.map((f) => {
      const m = f.moof.slice();
      const infos = fragInfos(m, f.hdr);
      let time = null;
      for (const inf of infos) {
        const nid = s.remap.has(inf.trackId) ? s.remap.get(inf.trackId) : inf.trackId;
        if (nid !== inf.trackId) { w32(m, inf.tfhdStart + 4, nid); inf.trackId = nid; }
        const ts = s.tsMap.get(nid);
        if (inf.bmdt != null && ts) { const t = inf.bmdt / ts; if (time === null || t < time) time = t; }
      }
      return { m, hdr: f.hdr, infos, mdats: f.mdats, oldPos: f.oldPos, time, tsMap: s.tsMap };
    }));

    // Faz o arquivo começar em 0s (mantendo o sincronismo entre as faixas)
    let base = Infinity;
    for (const l of lists) for (const fr of l) if (fr.time != null && fr.time < base) base = fr.time;
    if (isFinite(base) && base > 0) {
      for (const l of lists) for (const fr of l) for (const inf of fr.infos) {
        if (inf.bmdt == null) continue;
        const ts = fr.tsMap.get(inf.trackId);
        if (!ts) continue;
        const nv = Math.max(0, inf.bmdt - Math.round(base * ts));
        if (inf.tfdtV === 1) w64(fr.m, inf.tfdtOff, nv); else w32(fr.m, inf.tfdtOff, nv >>> 0);
      }
    }

    // Intercala por tempo (ou proporcionalmente, se faltar tfdt)
    const haveTimes = lists.every(l => l.every(fr => fr.time != null));
    const merged = lists
      .flatMap((l, li) => l.map((fr, i) => ({ fr, k: haveTimes ? fr.time : i / Math.max(1, l.length), li, i })))
      .sort((a, b) => (a.k - b.k) || (a.li - b.li) || (a.i - b.i))
      .map(x => x.fr);

    const out = [ftyp, moov];
    let pos = ftyp.length + moov.length;
    let seq = 1;
    for (const fr of merged) {
      const mfhd = boxes(fr.m, fr.hdr, fr.m.length).find(x => x.type === 'mfhd');
      if (mfhd) w32(fr.m, mfhd.start + mfhd.hdr + 4, seq++);
      for (const inf of fr.infos) {
        if (inf.flags & 1) { // base-data-offset absoluto → corrige para a nova posição
          const off = inf.tfhdStart + 8;
          w64(fr.m, off, u64(fr.m, off) + (pos - fr.oldPos));
        }
      }
      out.push(fr.m);
      pos += fr.m.length;
      for (const d of fr.mdats) { out.push(d); pos += d.length; }
    }
    if (!merged.length) throw new Error('Nenhum fragmento de mídia encontrado');
    return out;
  }

  /** Tipos de trilha presentes ('vide', 'soun'…) num stream fMP4. */
  function trackKinds(chunks) {
    const s = parseStream(chunks);
    if (!s.moov) return [];
    const b = s.moov.b;
    return kidsOf(b, s.moov.box).filter(k => k.type === 'trak').map(t => { try { return trackInfo(b, t).handler; } catch { return ''; } });
  }

  function isDrmProtected(chunks) {
    const s = parseStream(chunks.slice(0, 1));
    return !!(s.moov && hasDrm(s.moov.b, s.moov.box));
  }

  /** Posição onde começa o MPEG-TS (alguns sites colocam um cabeçalho falso de imagem antes). */
  function findTsStart(b) {
    const lim = Math.min(b.length - 377, 8192);
    for (let i = 0; i < lim; i++) {
      if (b[i] === 0x47 && b[i + 188] === 0x47 && b[i + 376] === 0x47) return i;
    }
    return -1;
  }

  function sniff(b) {
    if (!b || b.length < 8) return 'unknown';
    const t = fourcc(b, 4);
    if (['ftyp', 'styp', 'moof', 'moov', 'sidx', 'mdat', 'free', 'prft', 'emsg', 'skip'].includes(t)) return 'fmp4';
    if (b[0] === 0x47 && (b.length < 189 || b[188] === 0x47)) return 'ts';
    if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'webm';
    if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) { // ID3 → áudio "empacotado" (AAC/MP3)
      const size = ((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f);
      const o = 10 + size;
      if (b[o] === 0xff && (b[o + 1] & 0xf6) === 0xf0) return 'aac';
      if (b[o] === 0xff && (b[o + 1] & 0xe0) === 0xe0) return 'mp3';
      return 'aac';
    }
    if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'aac';
    if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return 'mp3';
    if (b.length > 400 && findTsStart(b) >= 0) return 'ts';
    return 'unknown';
  }

  globalThis.BTMp4 = { combine, trackKinds, isDrmProtected, sniff, findTsStart, boxes, drmError };
})();
