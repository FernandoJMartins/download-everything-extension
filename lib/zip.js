/* BaixaTudo — gerador de ZIP sem dependências (método "store": fotos e vídeos já são comprimidos).
   Suporta ZIP64 (arquivos/compactados > 4 GB) e nomes UTF-8 (acentos).
   Expõe globalThis.BTZip = { crc32, crcOfParts, build, uniqueName }. */
(() => {
  'use strict';

  const TABLE = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c;
    }
    return t;
  })();

  /** CRC-32 incremental: crc32(dados, crcAnterior). */
  function crc32(buf, prev = 0) {
    let c = prev ^ -1;
    for (let i = 0, n = buf.length; i < n; i++) c = TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  }

  /** CRC e tamanho de uma lista de partes (Uint8Array ou Blob). */
  async function crcOfParts(parts, onProgress) {
    let crc = 0, size = 0;
    for (const p of parts) {
      if (p instanceof Blob) {
        const STEP = 16 * 1024 * 1024;
        for (let o = 0; o < p.size; o += STEP) {
          const b = new Uint8Array(await p.slice(o, o + STEP).arrayBuffer());
          crc = crc32(b, crc);
          size += b.length;
          if (onProgress) onProgress(size);
        }
      } else {
        crc = crc32(p, crc);
        size += p.length;
        if (onProgress) onProgress(size);
      }
    }
    return { crc, size };
  }

  function dosDateTime(d) {
    return {
      time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
      date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
    };
  }

  function writer(len) {
    const u8 = new Uint8Array(len);
    const dv = new DataView(u8.buffer);
    return {
      u8,
      w16: (o, v) => dv.setUint16(o, v, true),
      w32: (o, v) => dv.setUint32(o, v >>> 0, true),
      w64: (o, v) => { dv.setUint32(o, v % 4294967296, true); dv.setUint32(o + 4, Math.floor(v / 4294967296), true); }
    };
  }
  function zip64Extra(fields) {
    const w = writer(4 + 8 * fields.length);
    w.w16(0, 0x0001);
    w.w16(2, 8 * fields.length);
    fields.forEach((v, i) => w.w64(4 + i * 8, v));
    return w.u8;
  }

  /**
   * entries: [{ name, parts: (Uint8Array|Blob)[], crc, size }]
   * Retorna as partes do arquivo .zip (para new Blob(partes)).
   */
  function build(entries, opts = {}) {
    const enc = new TextEncoder();
    const { time, date } = dosDateTime(new Date());
    const LIMIT = opts.forceZip64 ? 0 : 0xFFFFFFFF;
    const out = [];
    const central = [];
    let offset = 0;
    for (const e of entries) {
      const name = enc.encode(e.name);
      const big = e.size >= LIMIT;
      const farOff = offset >= LIMIT;
      const lx = big ? zip64Extra([e.size, e.size]) : new Uint8Array(0);
      const lh = writer(30 + name.length + lx.length);
      lh.w32(0, 0x04034b50);
      lh.w16(4, big ? 45 : 20);
      lh.w16(6, 0x0800); // nomes em UTF-8
      lh.w16(8, 0);      // store
      lh.w16(10, time);
      lh.w16(12, date);
      lh.w32(14, e.crc);
      lh.w32(18, big ? 0xFFFFFFFF : e.size);
      lh.w32(22, big ? 0xFFFFFFFF : e.size);
      lh.w16(26, name.length);
      lh.w16(28, lx.length);
      lh.u8.set(name, 30);
      lh.u8.set(lx, 30 + name.length);
      out.push(lh.u8, ...e.parts);

      const cf = [];
      if (big) cf.push(e.size, e.size);
      if (farOff) cf.push(offset);
      const cx = cf.length ? zip64Extra(cf) : new Uint8Array(0);
      const ch = writer(46 + name.length + cx.length);
      ch.w32(0, 0x02014b50);
      ch.w16(4, 45);
      ch.w16(6, cf.length ? 45 : 20);
      ch.w16(8, 0x0800);
      ch.w16(10, 0);
      ch.w16(12, time);
      ch.w16(14, date);
      ch.w32(16, e.crc);
      ch.w32(20, big ? 0xFFFFFFFF : e.size);
      ch.w32(24, big ? 0xFFFFFFFF : e.size);
      ch.w16(28, name.length);
      ch.w16(30, cx.length);
      ch.w16(32, 0);
      ch.w16(34, 0);
      ch.w16(36, 0);
      ch.w32(38, 0);
      ch.w32(42, farOff ? 0xFFFFFFFF : offset);
      ch.u8.set(name, 46);
      ch.u8.set(cx, 46 + name.length);
      central.push(ch.u8);
      offset += lh.u8.length + e.size;
    }
    const cdStart = offset;
    let cdSize = 0;
    for (const c of central) cdSize += c.length;
    out.push(...central);
    const n = entries.length;
    const need64 = !!opts.forceZip64 || n >= 0xFFFF || cdStart >= 0xFFFFFFFF || cdSize >= 0xFFFFFFFF;
    if (need64) {
      const z = writer(56);
      z.w32(0, 0x06064b50);
      z.w64(4, 44);
      z.w16(12, 45);
      z.w16(14, 45);
      z.w32(16, 0);
      z.w32(20, 0);
      z.w64(24, n);
      z.w64(32, n);
      z.w64(40, cdSize);
      z.w64(48, cdStart);
      const loc = writer(20);
      loc.w32(0, 0x07064b50);
      loc.w32(4, 0);
      loc.w64(8, cdStart + cdSize);
      loc.w32(16, 1);
      out.push(z.u8, loc.u8);
    }
    const eo = writer(22);
    eo.w32(0, 0x06054b50);
    eo.w16(4, 0);
    eo.w16(6, 0);
    eo.w16(8, need64 ? 0xFFFF : n);
    eo.w16(10, need64 ? 0xFFFF : n);
    eo.w32(12, need64 ? 0xFFFFFFFF : cdSize);
    eo.w32(16, need64 ? 0xFFFFFFFF : cdStart);
    eo.w16(20, 0);
    out.push(eo.u8);
    return out;
  }

  /** Evita nomes repetidos dentro do ZIP: "foto.jpg", "foto (2).jpg"… */
  function uniqueName(name, used) {
    let candidate = name;
    const dot = name.lastIndexOf('.');
    const stem = dot > name.lastIndexOf('/') ? name.slice(0, dot) : name;
    const ext = dot > name.lastIndexOf('/') ? name.slice(dot) : '';
    for (let i = 2; used.has(candidate.toLowerCase()); i++) candidate = `${stem} (${i})${ext}`;
    used.add(candidate.toLowerCase());
    return candidate;
  }

  globalThis.BTZip = { crc32, crcOfParts, build, uniqueName };
})();
