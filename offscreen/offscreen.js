/* BaixaTudo — motor de download (documento offscreen).
   Baixa streams HLS/DASH segmento a segmento, descriptografa AES-128, converte TS→MP4 (mux.js),
   junta vídeo+áudio separados (BTMp4) e entrega o arquivo final para o service worker salvar. */
'use strict';
const BT = globalThis.BT;
const BTM = globalThis.BTM;
const BTMp4 = globalThis.BTMp4;
const MAX_JOBS = 2;   // streams HLS/DASH simultâneos
const MAX_FILES = 6;  // arquivos simples simultâneos
const queue = [];
const running = new Map(); // id -> AbortController
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return false;
  switch (msg.type) {
    case 'start':
      if (!running.has(msg.job.id) && !queue.some(j => j.id === msg.job.id)) queue.push(msg.job);
      pump();
      sendResponse({ ok: true });
      break;
    case 'cancel': {
      const i = queue.findIndex(j => j.id === msg.id);
      if (i >= 0) queue.splice(i, 1);
      const c = running.get(msg.id);
      if (c) c.abort();
      sendResponse({ ok: true });
      break;
    }
    case 'revoke':
      try { URL.revokeObjectURL(msg.blobUrl); } catch { /* ok */ }
      sendResponse({ ok: true });
      break;
    case 'ping':
      sendResponse({ ok: true, busy: running.size + queue.length });
      break;
    default:
      sendResponse({ ok: false });
  }
  return false;
});

const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => null);
const errMsg = (e) => (e && e.name === 'AbortError') ? 'Cancelado' : String((e && e.message) || e || 'Erro');

const runningModes = new Map(); // id -> mode
function pump() {
  for (;;) {
    let streams = 0;
    for (const m of runningModes.values()) if (m !== 'file') streams++;
    const files = runningModes.size - streams;
    const idx = queue.findIndex(j => (j.mode === 'file' ? files < MAX_FILES : streams < MAX_JOBS));
    if (idx < 0) break;
    const job = queue.splice(idx, 1)[0];
    const ctl = new AbortController();
    running.set(job.id, ctl);
    runningModes.set(job.id, job.mode);
    runJob(job, ctl)
      .then((r) => send({ type: 'off-done', id: job.id, warn: (r && r.warn) || '' }))
      .catch((e) => {
        console.warn('[BaixaTudo]', job.mode, job.url, e);
        return send({ type: 'off-fail', id: job.id, error: errMsg(e), fatal: !!(e && (e.fatal || e.name === 'AbortError')) });
      })
      .finally(() => { running.delete(job.id); runningModes.delete(job.id); pump(); });
  }
}

function makeCtx(job, ctl) {
  let lastT = 0;
  return {
    job,
    signal: ctl.signal,
    conc: Math.max(1, Math.min(16, +(job.settings && job.settings.concurrency) || 6)),
    progress(p, note, force) {
      const now = Date.now();
      if (!force && now - lastT < 350) return;
      lastT = now;
      send({ type: 'off-progress', id: job.id, progress: Math.max(0, Math.min(1, p)), note });
    },
    referer: (urls) => sendReferers(urls, job.referer)
  };
}

async function sendReferers(urls, referer) {
  const byHost = new Map();
  for (const u of urls || []) {
    if (!u || !/^https?:/i.test(u)) continue;
    try { const h = new URL(u).hostname; if (!byHost.has(h)) byHost.set(h, u); } catch { /* ignora */ }
  }
  if (byHost.size) await send({ type: 'off-referer', pairs: [...byHost.values()].map(url => ({ url, referer })) });
}

async function runJob(job, ctl) {
  const ctx = makeCtx(job, ctl);
  if (job.mode === 'zip') return runZip(ctx);
  const outs = job.mode === 'hls' ? await getHls(ctx) : job.mode === 'dash' ? await getDash(ctx) : await getFile(ctx);
  ctx.progress(0.98, 'Salvando…', true);
  await saveOutputs(ctx, outs);
  return null;
}

/* ---------------- Rede ---------------- */
function abortErr() { const e = new Error('Cancelado'); e.name = 'AbortError'; e.fatal = true; return e; }

async function fetchRes(url, { range, signal, tries = 4 } = {}) {
  let lastErr = null;
  for (let i = 0; i < tries; i++) {
    if (signal && signal.aborted) throw abortErr();
    try {
      const headers = {};
      if (range) headers.Range = `bytes=${range[0]}-${range[1]}`;
      const res = await fetch(url, { headers, credentials: 'include', signal });
      if (res.ok) return res;
      lastErr = new Error('HTTP ' + res.status);
      if ([400, 401, 403, 404, 410, 451].includes(res.status) && i >= 1) break;
    } catch (e) {
      if (signal && signal.aborted) throw abortErr();
      lastErr = e;
    }
    await sleep(400 * (i + 1) * (i + 1));
  }
  throw lastErr || new Error('Falha de rede');
}
async function fetchBytes(url, range, signal) {
  const res = await fetchRes(url, { range, signal });
  let b = new Uint8Array(await res.arrayBuffer());
  if (range && res.status === 200 && b.length > range[1]) b = b.subarray(range[0], range[1] + 1);
  return b;
}
async function fetchText(url, signal) {
  const res = await fetchRes(url, { signal });
  return res.text();
}
/**
 * Baixa uma URL inteira com progresso. Com asBlobs=true, vai empacotando em Blobs de ~32 MB
 * (o navegador pode guardá-los em disco), para vídeos grandes não estourarem a memória.
 * head = primeiros bytes (para conferir se é mídia de verdade).
 */
async function fetchStream(url, signal, onProgress, asBlobs) {
  const res = await fetchRes(url, { signal, tries: 3 });
  const total = +res.headers.get('content-length') || 0;
  const mime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!res.body) {
    const b = new Uint8Array(await res.arrayBuffer());
    return { parts: [b], size: b.length, mime, head: b.subarray(0, 1024) };
  }
  const parts = [], packed = [];
  let got = 0, pending = 0, head = null;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!head) {
      head = value.subarray(0, 1024);
      if (asBlobs && BT.looksLikeHtml(head)) { try { reader.cancel(); } catch { /* ok */ } return { parts: [], size: value.length, mime, head }; }
    }
    parts.push(value);
    got += value.length;
    pending += value.length;
    if (asBlobs && pending >= 32 * 1024 * 1024) { packed.push(new Blob(parts.splice(0))); pending = 0; }
    if (onProgress) onProgress(got, total);
  }
  return { parts: asBlobs ? packed.concat(parts) : parts, size: got, mime, head: head || new Uint8Array(0) };
}
function concat(parts) {
  if (parts.length === 1) return parts[0];
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Executa fn(i) para i em [0, count) com n workers; para tudo no primeiro erro. */
async function pool(n, count, fn, signal) {
  const results = new Array(count);
  let next = 0, failed = null;
  const worker = async () => {
    while (!failed && next < count) {
      if (signal && signal.aborted) throw abortErr();
      const i = next++;
      try { results[i] = await fn(i); } catch (e) { failed = failed || e; throw e; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, count) }, worker));
  return results;
}

/* ---------------- HLS ---------------- */
function hexToBytes(hex) {
  hex = String(hex).replace(/^0x/i, '').padStart(32, '0');
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}
function seqIv(seq) {
  const iv = new Uint8Array(16);
  let n = seq;
  for (let i = 15; i >= 8 && n > 0; i--) { iv[i] = n % 256; n = Math.floor(n / 256); }
  return iv;
}

async function downloadPlaylist(ctx, pl, tick) {
  const keys = new Map();
  const getKey = (k) => {
    if (!keys.has(k.uri)) {
      keys.set(k.uri, (async () => {
        const raw = await fetchBytes(k.uri, null, ctx.signal);
        if (raw.length !== 16) throw new Error('Chave AES-128 inválida');
        return crypto.subtle.importKey('raw', raw, { name: 'AES-CBC' }, false, ['decrypt']);
      })());
    }
    return keys.get(k.uri);
  };
  const decrypt = async (data, key, seq) => {
    if (!key || key.method !== 'AES-128') return data;
    const ck = await getKey(key);
    const iv = key.iv ? hexToBytes(key.iv) : seqIv(seq);
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, ck, data));
  };
  let init = null;
  const firstMap = (pl.segments.find(s => s.map) || {}).map;
  if (firstMap) {
    let d = await fetchBytes(firstMap.uri, firstMap.range, ctx.signal);
    if (firstMap.key && firstMap.key.method === 'AES-128' && firstMap.key.iv) d = await decrypt(d, firstMap.key, 0);
    init = { data: d, offset: firstMap.range ? firstMap.range[0] : 0 };
  }
  const segs = await pool(ctx.conc, pl.segments.length, async (i) => {
    const s = pl.segments[i];
    let d = await fetchBytes(s.uri, s.range, ctx.signal);
    if (s.key && s.key.method === 'AES-128') d = await decrypt(d, s.key, s.seq);
    tick();
    return { data: d, offset: s.range ? s.range[0] : 0 };
  }, ctx.signal);
  return { init, segs };
}

async function getHls(ctx) {
  const { job, signal } = ctx;
  ctx.progress(0, 'Lendo playlist…', true);
  await ctx.referer([job.url]);
  let pl = BTM.parseM3U8(await fetchText(job.url, signal), job.url);
  let audioPl = null, label = '';
  for (let depth = 0; pl.master && depth < 2; depth++) {
    const best = BTM.pickBestVariant(pl);
    if (!best) { if (pl.drm) throw BTMp4.drmError(); throw new Error('A playlist não tem variantes de vídeo'); }
    const aud = BTM.pickAudioRendition(pl, best);
    await ctx.referer([best.uri, aud && aud.uri]);
    if (best.height) label = best.height + 'p';
    pl = BTM.parseM3U8(await fetchText(best.uri, signal), best.uri);
    if (aud) audioPl = BTM.parseM3U8(await fetchText(aud.uri, signal), aud.uri);
  }
  if (pl.drm || (audioPl && audioPl.drm)) throw BTMp4.drmError();
  if (!pl.segments.length) throw new Error('A playlist não tem segmentos');
  if (pl.live) label = (label ? label + ' • ' : '') + 'ao vivo (trecho atual)';

  const urls = [];
  for (const p of [pl, audioPl]) {
    if (!p) continue;
    for (const s of p.segments) { urls.push(s.uri); if (s.key && s.key.uri) urls.push(s.key.uri); if (s.map) urls.push(s.map.uri); }
  }
  await ctx.referer(urls);

  const total = pl.segments.length + (audioPl ? audioPl.segments.length : 0);
  let done = 0;
  const tick = () => {
    done++;
    ctx.progress(0.93 * done / total, `${label ? label + ' • ' : ''}segmentos ${done}/${total}`);
  };
  const v = await downloadPlaylist(ctx, pl, tick);
  const a = audioPl && audioPl.segments.length ? await downloadPlaylist(ctx, audioPl, tick) : null;
  ctx.progress(0.95, 'Montando o arquivo…', true);
  await sleep(0);
  const outs = assemble(job, v, a);
  return outs;
}

function transmux(segs, keepOriginal) {
  const tm = new muxjs.mp4.Transmuxer({ keepOriginalTimestamps: !!keepOriginal });
  let init = null;
  const out = [];
  tm.on('data', (seg) => {
    if (!init && seg.initSegment && seg.initSegment.byteLength) init = new Uint8Array(seg.initSegment);
    if (seg.data && seg.data.byteLength) out.push({ data: seg.data, offset: 0 });
  });
  for (const s of segs) {
    let d = s.data;
    const k = BTMp4.findTsStart(d);
    if (k > 0) d = d.subarray(k);
    tm.push(d);
    tm.flush();
  }
  if (!init || !out.length) throw new Error('A conversão TS→MP4 não gerou dados');
  return [{ data: init, offset: 0 }, ...out];
}

const TYPE_EXT = { ts: 'ts', fmp4: 'mp4', aac: 'aac', mp3: 'mp3', webm: 'webm', unknown: 'ts' };
const TYPE_MIME = { ts: 'video/mp2t', fmp4: 'video/mp4', aac: 'audio/aac', mp3: 'audio/mpeg', webm: 'video/webm', unknown: 'application/octet-stream' };

function rawParts(type, chunks) {
  if (type !== 'ts') return chunks.map(c => c.data);
  return chunks.map((c) => { const k = BTMp4.findTsStart(c.data); return k > 0 ? c.data.subarray(k) : c.data; });
}
function cleanMp4(chunks) {
  try { return BTMp4.combine([chunks]); } catch (e) { if (e && e.drm) throw e; return chunks.map(c => c.data); }
}

function assemble(job, v, a) {
  const convert = !(job.settings && job.settings.convertTs === false);
  const first = (x) => x && ((x.init && x.init.data) || (x.segs[0] && x.segs[0].data));
  const vType = BTMp4.sniff(first(v));
  const aType = a ? BTMp4.sniff(first(a)) : null;
  const vChunks = [v.init, ...v.segs].filter(Boolean);
  const aChunks = a ? [a.init, ...a.segs].filter(Boolean) : null;

  const toMp4 = (type, chunks, segs, keepTs) => {
    if (type === 'fmp4') return chunks;
    if ((type === 'ts' || type === 'aac' || type === 'mp3' || type === 'unknown') && convert && typeof muxjs !== 'undefined') {
      try { return transmux(segs, keepTs); } catch (e) { console.warn('[BaixaTudo] transmux', e); }
    }
    return null;
  };
  const vMp4 = toMp4(vType, vChunks, v.segs, !!a);
  const aMp4 = a ? toMp4(aType, aChunks, a.segs, true) : null;

  if (vMp4 && aMp4) {
    try { return [{ parts: BTMp4.combine([vMp4, aMp4]), ext: 'mp4', mime: 'video/mp4' }]; }
    catch (e) { if (e && e.drm) throw e; console.warn('[BaixaTudo] combine', e); }
  }
  if (vMp4 && !a) {
    let kinds = [];
    try { kinds = BTMp4.trackKinds(vMp4); } catch { /* ok */ }
    const audioOnly = kinds.length > 0 && kinds.every(k => k === 'soun');
    return [{ parts: cleanMp4(vMp4), ext: audioOnly ? 'm4a' : 'mp4', mime: audioOnly ? 'audio/mp4' : 'video/mp4' }];
  }
  // Não deu para juntar/converter: entrega os arquivos como vieram
  const outs = [];
  outs.push(vMp4 ? { parts: cleanMp4(vMp4), ext: 'mp4', mime: 'video/mp4' }
    : { parts: rawParts(vType, vChunks), ext: TYPE_EXT[vType] || 'ts', mime: TYPE_MIME[vType] });
  if (a) {
    outs.push(aMp4 ? { parts: cleanMp4(aMp4), ext: 'm4a', mime: 'audio/mp4', suffix: ' (audio)' }
      : { parts: rawParts(aType, aChunks), ext: aType === 'ts' || aType === 'unknown' ? 'ts' : TYPE_EXT[aType], mime: TYPE_MIME[aType], suffix: ' (audio)' });
  }
  return outs;
}

/* ---------------- DASH ---------------- */
async function getDash(ctx) {
  const { job, signal } = ctx;
  ctx.progress(0, 'Lendo manifesto…', true);
  await ctx.referer([job.url]);
  const mpd = BTM.parseMpd(await fetchText(job.url, signal), job.url);
  if (mpd.drm) throw BTMp4.drmError();
  const v = mpd.video[0] || null;
  const a = mpd.audio[0] || null;
  if (!v && !a) throw new Error('O manifesto não tem faixas de vídeo/áudio');
  for (const r of [v, a]) {
    if (r && !r.segments.length) throw new Error(mpd.live ? 'Transmissão ao vivo não suportada' : 'Não foi possível montar a lista de segmentos');
  }
  const reps = [v, a].filter(Boolean);
  await ctx.referer(reps.flatMap(r => [r.init && r.init.url, ...r.segments.map(s => s.url)]));
  const label = v && v.height ? v.height + 'p' : '';
  const totalUnits = reps.reduce((n, r) => n + (r.single ? 1 : r.segments.length), 0);
  let done = 0;
  const note = (extra) => `${label ? label + ' • ' : ''}${extra}`;

  const dlRep = async (rep) => {
    if (rep.single) {
      const r = await fetchStream(rep.segments[0].url, signal, (got, total) => {
        ctx.progress(0.93 * (done + (total ? got / total : 0)) / totalUnits, note(BT.formatBytes(got) + (total ? ' / ' + BT.formatBytes(total) : '')));
      });
      done++;
      return { chunks: [{ data: concat(r.parts), offset: 0 }], mime: rep.mime || r.mime };
    }
    const chunks = [];
    if (rep.init) chunks.push({ data: await fetchBytes(rep.init.url, rep.init.range, signal), offset: rep.init.range ? rep.init.range[0] : 0 });
    const segs = await pool(ctx.conc, rep.segments.length, async (i) => {
      const s = rep.segments[i];
      const d = await fetchBytes(s.url, s.range, signal);
      done++;
      ctx.progress(0.93 * done / totalUnits, note(`segmentos ${done}/${totalUnits}`));
      return { data: d, offset: s.range ? s.range[0] : 0 };
    }, signal);
    return { chunks: chunks.concat(segs), mime: rep.mime };
  };

  const vd = v ? await dlRep(v) : null;
  const ad = a ? await dlRep(a) : null;
  ctx.progress(0.95, 'Montando o arquivo…', true);
  await sleep(0);
  const isMp4 = (d) => !!d && BTMp4.sniff(d.chunks[0] && d.chunks[0].data) === 'fmp4';
  const outs = [];
  if (vd && ad && isMp4(vd) && isMp4(ad)) {
    try { outs.push({ parts: BTMp4.combine([vd.chunks, ad.chunks]), ext: 'mp4', mime: 'video/mp4' }); }
    catch (e) { if (e && e.drm) throw e; console.warn('[BaixaTudo] combine', e); }
  }
  if (!outs.length) {
    if (vd) {
      outs.push(isMp4(vd) ? { parts: cleanMp4(vd.chunks), ext: 'mp4', mime: 'video/mp4' }
        : { parts: vd.chunks.map(c => c.data), ext: BT.extFromMime(vd.mime) || 'webm', mime: vd.mime || 'video/webm' });
    }
    if (ad) {
      const suffix = vd ? ' (audio)' : '';
      outs.push(isMp4(ad) ? { parts: cleanMp4(ad.chunks), ext: 'm4a', mime: 'audio/mp4', suffix }
        : { parts: ad.chunks.map(c => c.data), ext: BT.extFromMime(ad.mime) || 'weba', mime: ad.mime || 'audio/webm', suffix });
    }
  }
  return outs;
}

/* ---------------- Arquivo simples (fallback com Referer/cookies) ---------------- */
async function getFile(ctx) {
  const { job, signal } = ctx;
  ctx.progress(0, 'Baixando (modo alternativo)…', true);
  await ctx.referer([job.url]);
  const r = await fetchStream(job.url, signal, (got, total) => {
    ctx.progress(total ? got / total : 0, BT.formatBytes(got) + (total ? ' / ' + BT.formatBytes(total) : ''));
  }, true);
  if (BT.looksLikeHtml(r.head)) throw new Error('O site devolveu uma página (HTML) em vez do arquivo');
  if (!r.size) throw new Error('Arquivo vazio');
  const mime = r.mime && !BT.isGenericMime(r.mime) && !BT.isHtmlMime(r.mime) && !r.mime.startsWith('text/') ? r.mime : job.mime;
  const ext = BT.extFor({ kind: job.kind, mime }, job.url);
  return [{ parts: r.parts, ext }];
}

/* ---------------- Entrega ---------------- */
async function saveOutputs(ctx, outs) {
  for (const o of outs) {
    if (ctx.signal.aborted) throw abortErr();
    // O tipo do blob segue a extensão final, para o navegador nunca renomear para .htm/.txt
    const blob = new Blob(o.parts, { type: BT.mimeForExt(o.ext) });
    const blobUrl = URL.createObjectURL(blob);
    const filename = BT.sanitize(ctx.job.baseName + (o.suffix || ''), 150) + '.' + o.ext;
    const r = await send({ type: 'off-save', id: ctx.job.id, blobUrl, filename, size: blob.size });
    if (!r || !r.ok) {
      URL.revokeObjectURL(blobUrl);
      throw new Error((r && r.error) || 'Não foi possível salvar o arquivo');
    }
    setTimeout(() => { try { URL.revokeObjectURL(blobUrl); } catch { /* ok */ } }, 60 * 60 * 1000);
  }
}

/* ---------------- ZIP ---------------- */
const ZIP_DIR = { image: 'fotos', video: 'videos', hls: 'videos', dash: 'videos', audio: 'audios' };

/** Contexto de um item dentro do ZIP: o progresso dele vira uma fração do progresso total. */
function subCtx(ctx, it, i, n) {
  const job = Object.assign({}, ctx.job, {
    url: it.url, kind: it.kind, mime: it.mime || '', referer: it.referer || ctx.job.referer, baseName: it.baseName
  });
  return {
    job,
    signal: ctx.signal,
    conc: ctx.conc,
    progress(p, note, force) {
      ctx.progress(0.96 * (i + Math.max(0, Math.min(1, p))) / n, `Item ${i + 1}/${n}${note ? ' • ' + note : ''}`, force);
    },
    referer: (urls) => sendReferers(urls, job.referer)
  };
}

function packer() {
  const packed = [], cur = [];
  let pending = 0;
  return {
    push(u8) {
      cur.push(u8);
      pending += u8.length;
      if (pending >= 32 * 1024 * 1024) { packed.push(new Blob(cur.splice(0))); pending = 0; }
    },
    finish: () => packed.concat(cur)
  };
}
function b64ToBytes(b64) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(b64);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Lê uma mídia que só existe dentro da página (blob:, service worker do site) em pedaços. */
async function pageOutputs(sub, it) {
  const tabId = sub.job.tabId;
  const frameId = it.frameId || 0;
  if (tabId == null) throw new Error('aba de origem indisponível');
  const key = 'bt' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  sub.progress(0, 'lendo pela página…', true);
  const r = await send({ type: 'off-pagefetch', tabId, frameId, url: it.url, key });
  if (!r || !r.ok) throw new Error((r && r.error) || 'falha ao ler pela página');
  const pk = packer();
  const CH = 8 * 1024 * 1024;
  try {
    for (let off = 0; off < r.size; off += CH) {
      if (sub.signal.aborted) throw abortErr();
      const c = await send({ type: 'off-pagechunk', tabId, frameId, key, offset: off, len: CH });
      if (!c || !c.ok || typeof c.b64 !== 'string') throw new Error('falha ao transferir da página');
      pk.push(b64ToBytes(c.b64));
      const got = Math.min(r.size, off + CH);
      sub.progress(got / r.size, BT.formatBytes(got) + ' / ' + BT.formatBytes(r.size));
    }
  } finally {
    send({ type: 'off-pagefree', tabId, frameId, key });
  }
  const mime = String(r.type || '').toLowerCase();
  const ext = (!BT.isGenericMime(mime) && BT.extFromMime(mime)) || BT.extFor({ kind: it.kind, mime: it.mime }, it.url);
  return [{ parts: pk.finish(), ext }];
}

/** Baixa um item do ZIP pelo melhor caminho disponível. */
async function itemOutputs(sub, it) {
  if (it.mse) throw new Error('vídeo em stream (MSE): use o item da aba Streams');
  if (it.kind === 'hls') return getHls(sub);
  if (it.kind === 'dash') return getDash(sub);
  const isAbort = (e) => e && e.name === 'AbortError';
  const local = it.url.startsWith('blob:');
  if (local || it.viaPage) {
    try { return await pageOutputs(sub, it); } catch (e) { if (local || isAbort(e)) throw e; }
  }
  let lastErr = null;
  for (const u of (it.candidates && it.candidates.length ? it.candidates : [it.url])) {
    if (!/^(https?|data):/i.test(u)) continue;
    sub.job.url = u;
    try { return await getFile(sub); } catch (e) { if (isAbort(e)) throw e; lastErr = e; }
  }
  if (!it.viaPage && sub.job.tabId != null && /^https?:/i.test(it.url)) {
    try { return await pageOutputs(sub, it); } catch (e) { if (isAbort(e)) throw e; lastErr = lastErr || e; }
  }
  throw lastErr || new Error('não foi possível baixar');
}

async function runZip(ctx) {
  const items = ctx.job.items || [];
  const n = items.length;
  if (!n) throw new Error('Nenhum item para compactar');
  const useDirs = new Set(items.map(it => ZIP_DIR[it.kind] || 'outros')).size > 1;
  const used = new Set();
  const entries = [];
  const failed = [];
  let total = 0;
  ctx.progress(0, `Preparando ${n} item(ns)…`, true);
  for (let i = 0; i < n; i++) {
    if (ctx.signal.aborted) throw abortErr();
    const it = items[i];
    const sub = subCtx(ctx, it, i, n);
    try {
      const outs = await itemOutputs(sub, it);
      for (const o of outs) {
        const dir = useDirs ? (ZIP_DIR[it.kind] || 'outros') + '/' : '';
        const name = BTZip.uniqueName(dir + (BT.sanitize(it.baseName + (o.suffix || ''), 140) || 'arquivo') + '.' + o.ext, used);
        sub.progress(1, 'conferindo…');
        const { crc, size } = await BTZip.crcOfParts(o.parts);
        entries.push({ name, parts: o.parts, crc, size });
        total += size;
      }
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      const where = it.url.startsWith('data:') ? 'imagem embutida' : it.url;
      failed.push(`${it.baseName}  —  ${errMsg(e)}  —  ${where}`);
    }
  }
  const ok = entries.length;
  if (!ok) throw new Error('Nenhum item pôde ser baixado' + (failed.length ? ' (' + failed[0].split('  —  ')[1] + ')' : ''));
  if (failed.length) {
    const txt = new TextEncoder().encode('Itens que não puderam ser baixados:\r\n\r\n' + failed.join('\r\n') + '\r\n');
    entries.push({ name: BTZip.uniqueName('falhas.txt', used), parts: [txt], crc: BTZip.crc32(txt), size: txt.length });
  }
  ctx.progress(0.97, `Gerando o ZIP (${BT.formatBytes(total)})…`, true);
  const parts = BTZip.build(entries);
  ctx.progress(0.99, 'Salvando…', true);
  await saveOutputs(ctx, [{ parts, ext: 'zip' }]);
  return {
    warn: `${ok} arquivo(s) • ${BT.formatBytes(total)}` + (failed.length ? ` • ${failed.length} falharam (veja falhas.txt)` : '')
  };
}
