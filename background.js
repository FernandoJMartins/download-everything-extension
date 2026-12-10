/* BaixaTudo — service worker.
   - Detecta mídia que passa pela rede (vídeos, áudios, playlists HLS/DASH, imagens grandes)
   - Gerencia a fila de downloads com várias estratégias de fallback
   - Ajusta o cabeçalho Referer das requisições da extensão (evita bloqueio anti-hotlink)
   - Menus de contexto */
import './lib/common.js';
import './lib/manifests.js';

const BT = globalThis.BT;
const BTM = globalThis.BTM;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function getSettings() {
  try {
    const { settings } = await chrome.storage.sync.get('settings');
    return BT.loadSettings(settings);
  } catch { return BT.loadSettings(null); }
}

/* =========================================================================
   Referer: regras de sessão do declarativeNetRequest aplicadas somente às
   requisições iniciadas pela própria extensão (popup, motor offscreen).
   Obs.: o gerenciador de downloads do navegador NÃO passa por essas regras,
   por isso mídias protegidas contra hotlink usam o motor offscreen.
   ========================================================================= */
const refRules = new Map(); // host -> { id, referer }
let refLoaded = null;
let refLock = Promise.resolve();
function loadRefRules() {
  if (!refLoaded) {
    refLoaded = chrome.declarativeNetRequest.getSessionRules().then((rules) => {
      for (const r of rules) {
        const host = r.condition && r.condition.requestDomains && r.condition.requestDomains[0];
        const hdr = r.action && r.action.requestHeaders && r.action.requestHeaders[0];
        if (host && hdr && hdr.value) refRules.set(host, { id: r.id, referer: hdr.value });
      }
    }).catch(() => {});
  }
  return refLoaded;
}
function ensureReferers(pairs) {
  const run = async () => {
    await loadRefRules();
    let add = [];
    const remove = [];
    let maxId = 0;
    for (const r of refRules.values()) maxId = Math.max(maxId, r.id);
    for (const p of pairs || []) {
      if (!p || !p.url) continue;
      let host;
      try { const u = new URL(p.url); if (!/^https?:$/.test(u.protocol)) continue; host = u.hostname; } catch { continue; }
      const ref = BT.refererOverride(p.url) || BT.refererFor(p.referer);
      if (!ref) continue;
      const cur = refRules.get(host);
      if (cur && cur.referer === ref) continue;
      const id = cur ? cur.id : ++maxId;
      if (cur) remove.push(id);
      add = add.filter(r => r.id !== id);
      add.push({
        id, priority: 1,
        action: { type: 'modifyHeaders', requestHeaders: [{ header: 'referer', operation: 'set', value: ref }] },
        condition: { requestDomains: [host], initiatorDomains: [chrome.runtime.id] }
      });
      refRules.set(host, { id, referer: ref });
    }
    if (add.length) {
      try { await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [...new Set(remove)], addRules: add }); }
      catch (e) { console.warn('[BaixaTudo] DNR', e); }
    }
  };
  refLock = refLock.then(run, run);
  return refLock;
}

/* API de embed do X (cdn.syndication.twimg.com) só libera leitura para platform.twitter.com:
   libera também para a própria extensão (somente requisições iniciadas por ela). */
const CORS_RULE_ID = 99001;
let corsReady = null;
function ensureCors() {
  if (!corsReady) {
    corsReady = chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [CORS_RULE_ID],
      addRules: [{
        id: CORS_RULE_ID, priority: 2,
        action: { type: 'modifyHeaders', responseHeaders: [{ header: 'access-control-allow-origin', operation: 'set', value: '*' }, { header: 'access-control-allow-credentials', operation: 'remove' }] },
        condition: { requestDomains: ['cdn.syndication.twimg.com', 'api.redgifs.com'], initiatorDomains: [chrome.runtime.id] }
      }]
    }).catch((e) => { corsReady = null; console.warn('[BaixaTudo] CORS', e); });
  }
  return corsReady;
}
ensureCors();

/* =========================================================================
   Sniffer de rede
   ========================================================================= */
const tabMedia = new Map();   // tabId -> Map(url -> item)
const hydrating = new Map();  // tabId -> Promise
const persistTimers = new Map();

function tabMap(tabId) {
  let m = tabMedia.get(tabId);
  if (!m) {
    m = new Map();
    tabMedia.set(tabId, m);
    const key = 'tab_' + tabId;
    hydrating.set(tabId, chrome.storage.session.get(key).then((r) => {
      for (const it of r[key] || []) if (!m.has(it.url)) m.set(it.url, it);
    }).catch(() => {}));
  }
  return m;
}
async function getSniffed(tabId) {
  const m = tabMap(tabId);
  await hydrating.get(tabId);
  return [...m.values()];
}
function schedulePersist(tabId) {
  if (persistTimers.has(tabId)) return;
  persistTimers.set(tabId, setTimeout(() => {
    persistTimers.delete(tabId);
    const m = tabMedia.get(tabId);
    if (m) chrome.storage.session.set({ ['tab_' + tabId]: [...m.values()] }).catch(() => {});
  }, 800));
}
function updateBadge(tabId) {
  const m = tabMedia.get(tabId);
  let n = 0;
  if (m) for (const it of m.values()) if (it.kind !== 'image') n++;
  chrome.action.setBadgeText({ tabId, text: n ? String(Math.min(n, 999)) : '' }).catch(() => {});
}
function resetTab(tabId) {
  tabMedia.set(tabId, new Map());
  hydrating.delete(tabId);
  chrome.storage.session.remove('tab_' + tabId).catch(() => {});
  chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
}

chrome.webRequest.onBeforeRequest.addListener((d) => {
  if (d.tabId >= 0 && d.frameId === 0) resetTab(d.tabId);
}, { urls: ['<all_urls>'], types: ['main_frame'] });

chrome.webRequest.onHeadersReceived.addListener((d) => {
  try {
    if (d.tabId < 0) return;
    if (d.statusCode && (d.statusCode < 200 || d.statusCode >= 400)) return;
    const url = d.url;
    if (!/^https?:/i.test(url)) return;
    let mime = '', len = 0, total = 0;
    for (const h of d.responseHeaders || []) {
      const n = h.name.toLowerCase();
      if (n === 'content-type') mime = String(h.value || '').split(';')[0].trim().toLowerCase();
      else if (n === 'content-length') len = +h.value || 0;
      else if (n === 'content-range') { const m = /\/(\d+)\s*$/.exec(h.value || ''); if (m) total = +m[1]; }
    }
    if (/^text\/html|^application\/(json|javascript)|^text\/(css|javascript)/.test(mime)) return;
    let kind = BT.kindFromMime(mime);
    if (!kind && BT.isGenericMime(mime)) kind = BT.kindFromUrl(url);
    if (!kind) return;
    const segment = kind === 'segment' || BT.isSegmentUrl(url);
    if (segment && kind !== 'hls' && kind !== 'dash') return;
    let size = total || len;
    if (/[?&](bytestart|byteend)=/.test(url)) size = 0;
    if (kind === 'image') {
      if (!(d.type === 'image' || d.type === 'xmlhttprequest' || d.type === 'other')) return;
      if (size < 40000) return;
    }
    if ((kind === 'video' || kind === 'audio') && size && size < 30000 && d.statusCode !== 206) return;
    const nurl = BT.normalizeMediaUrl(url);
    const m = tabMap(d.tabId);
    const prev = m.get(nurl);
    if (prev) { if (size > (prev.size || 0)) { prev.size = size; schedulePersist(d.tabId); } return; }
    if (m.size >= 800) return;
    m.set(nurl, {
      url: nurl, kind, mime, size, src: 'net', ts: Date.now(), frameId: d.frameId,
      referer: d.initiator && d.initiator !== 'null' ? d.initiator + '/' : null
    });
    schedulePersist(d.tabId);
    updateBadge(d.tabId);
  } catch (e) { /* nunca quebrar o listener */ }
}, { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other', 'object', 'image'] }, ['responseHeaders']);

chrome.tabs.onRemoved.addListener((tabId) => {
  tabMedia.delete(tabId);
  hydrating.delete(tabId);
  chrome.storage.session.remove('tab_' + tabId).catch(() => {});
});

/* =========================================================================
   Jobs (fila de downloads)
   ========================================================================= */
const jobs = {};
const blobDls = new Map(); // downloadId -> blobUrl (arquivos montados no offscreen)
const jobsReady = chrome.storage.session.get(['jobs', 'blobDls']).then((r) => {
  for (const j of r.jobs || []) if (!jobs[j.id]) jobs[j.id] = j;
  for (const [k, v] of Object.entries(r.blobDls || {})) blobDls.set(+k, v);
  for (const j of Object.values(jobs)) {
    if (j.status === 'queued' && j.retryAt) setTimeout(() => { if (j.status === 'queued') runStep(j); }, Math.max(0, j.retryAt - Date.now()));
  }
}).catch(() => {});
const apiNames = new Map(); // url -> { filename, jobId }
const dlNames = new Map();  // downloadId -> nome escolhido (vale também ao retomar)
const pagePending = [];     // downloads disparados pela própria página (blob:)
let saveT = null;

function saveJobs() {
  if (saveT) return;
  saveT = setTimeout(() => {
    saveT = null;
    const list = Object.values(jobs).sort((a, b) => a.ts - b.ts);
    if (list.length > 400) {
      for (const j of list.slice(0, list.length - 400)) if (j.status !== 'running' && j.status !== 'queued') delete jobs[j.id];
    }
    chrome.storage.session.set({ jobs: Object.values(jobs), blobDls: Object.fromEntries(blobDls) }).catch(() => {});
  }, 300);
}
function upd(job, patch) {
  if (!job) return;
  Object.assign(job, patch);
  saveJobs();
}
function newId() { return 'j' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

function createJob(it, o) {
  const cands = (it.candidates && it.candidates.length) ? it.candidates : [it.url];
  const chain = [];
  if (it.kind === 'hls' || it.kind === 'dash') {
    chain.push({ t: 'off', mode: it.kind, url: it.url });
  } else if (it.url.startsWith('blob:')) {
    chain.push({ t: 'page', url: it.url });
  } else if (it.viaPage) {
    chain.push({ t: 'page', url: it.url });
    chain.push({ t: 'off', mode: 'file', url: it.url });
  } else {
    const dl = cands.map(u => ({ t: 'dl', url: u }));
    const off = cands.filter(u => /^https?:/.test(u)).map(u => ({ t: 'off', mode: 'file', url: u }));
    // Mídia hospedada em outro domínio (ex.: v11.erome.com numa página de www.erome.com) costuma ter
    // proteção anti-hotlink que exige o Referer: o motor offscreen envia o Referer certo, o gerenciador
    // de downloads do navegador não (e recebe uma página HTML no lugar do vídeo).
    const crossHost = /^https?:/.test(it.url) && BT.hostOf(it.url) !== BT.hostOf(it.referer || o.pageUrl);
    const huge = (it.size || 0) > 1.5 * 1024 * 1024 * 1024; // arquivos gigantes: melhor o gerenciador (grava direto no disco)
    if (crossHost && !huge) chain.push(...off, ...dl);
    else chain.push(...dl, ...off);
    if (o.tabId != null) chain.push({ t: 'page', url: cands[cands.length - 1] });
  }
  const job = {
    id: newId(), ts: Date.now(), name: o.baseName, kind: it.kind, status: 'queued', progress: 0, note: 'Na fila', error: '',
    chain, step: 0, tabId: o.tabId, frameId: it.frameId || 0, folder: o.folder, baseName: o.baseName,
    referer: it.referer || o.pageUrl, mime: it.mime || '', label: it.label || '', mse: !!it.mse,
    saveAs: !!o.settings.saveAs, settings: { convertTs: o.settings.convertTs !== false, concurrency: o.settings.concurrency || 6 }
  };
  jobs[job.id] = job;
  saveJobs();
  return job;
}

function fileNameFor(job, url) {
  return BT.sanitize(job.baseName, 140) + '.' + BT.extFor({ kind: job.kind, mime: job.mime }, url);
}
function fullPath(job, name) { return job.folder ? job.folder + '/' + name : name; }
function stepNote(st) {
  if (st.t === 'dl') return 'Baixando…';
  if (st.t === 'page') return 'Baixando pela página…';
  if (st.mode === 'hls') return 'Lendo playlist HLS…';
  if (st.mode === 'dash') return 'Lendo manifesto DASH…';
  if (st.mode === 'zip') return 'Montando o ZIP…';
  return 'Baixando (modo alternativo)…';
}

async function runStep(job) {
  if (!job || job.status === 'canceled') return;
  const st = job.chain[job.step];
  if (!st) return finish(job, 'error', job.lastError || 'Falhou');
  upd(job, { status: 'running', note: stepNote(st) + (job.attempt > 1 ? ` (tentativa ${job.attempt}/${MAX_ATTEMPTS})` : ''), progress: 0, downloadId: null, resumes: 0, retryAt: 0 });
  try {
    if (st.t === 'dl') await stepDownload(job, st);
    else if (st.t === 'off') await stepOffscreen(job, st);
    else if (st.t === 'page') await enqueuePage(job, st);
  } catch (e) {
    failStep(job, (e && e.message) || String(e));
  }
}
/* ---------- Novas tentativas ----------
   Erros passageiros (rede caiu, servidor ocupado, tempo esgotado) são tentados até 3 vezes;
   erros definitivos (404, acesso negado, DRM, página HTML no lugar da mídia, disco cheio) não. */
const MAX_ATTEMPTS = 3;
const RETRY_DELAYS = [3000, 10000]; // espera antes da 2ª e da 3ª tentativa
const PERMANENT_ERR = /DRM|HTML|MSE|cancelad|USER_CANCELED|USER_SHUTDOWN|FILE_(NO_SPACE|TOO_LARGE|NAME_TOO_LONG|TOO_SHORT|ACCESS_DENIED|VIRUS_INFECTED|BLOCKED|SECURITY_CHECK_FAILED|HASH_MISMATCH)|SERVER_(FORBIDDEN|UNAUTHORIZED|BAD_CONTENT|CERT_PROBLEM)|HTTP 4(0[0-4]|1\d|51)\b|não tem (segmentos|variantes|faixas)|ao vivo não|não é uma playlist|inválid|não suportad|não fragmentad|Nenhum item/i;
const TRANSIENT_ERR = /NETWORK_|SERVER_FAILED|SERVER_NO_RANGE|SERVER_CONTENT_LENGTH_MISMATCH|CRASH|FILE_FAILED|FILE_TRANSIENT_ERROR|Failed to fetch|NetworkError|network|HTTP (5\d\d|429|408)|Falha de rede|interrompid|timed? ?out|tempo esgotado|reset|não respondeu|indisponível|Resposta vazia|transferir|load failed/i;
const isTransient = (err) => !PERMANENT_ERR.test(String(err || '')) && TRANSIENT_ERR.test(String(err || ''));
/** Traduz o erro técnico para o motivo real. */
function friendlyErr(err) {
  const s = String(err || '');
  if (/HTTP (404|410)|SERVER_BAD_CONTENT/.test(s)) return 'Arquivo não encontrado no site (erro 404)';
  if (/HTTP 403|SERVER_FORBIDDEN/.test(s)) return 'O site bloqueou o acesso a este arquivo (erro 403)';
  if (/HTTP 401|SERVER_UNAUTHORIZED/.test(s)) return 'O site exige login para este arquivo (erro 401)';
  if (/HTTP 429/.test(s)) return 'O site limitou o número de downloads (erro 429)';
  if (/HTTP 5\d\d|SERVER_FAILED/.test(s)) return 'O servidor do site está com problema ou fora do ar';
  if (/FILE_NO_SPACE/.test(s)) return 'Sem espaço no disco';
  if (/FILE_(ACCESS_DENIED|NAME_TOO_LONG|BLOCKED)/.test(s)) return 'O Windows não deixou salvar o arquivo (' + s.replace(/^.*(FILE_\w+).*$/, '$1') + ')';
  if (/NETWORK_|Failed to fetch|NetworkError|Falha de rede/i.test(s)) return 'Falha de conexão com o site';
  return s;
}
const shortErr = (err) => friendlyErr(err).slice(0, 70);
/** Erro mais informativo da tentativa: um definitivo (404, DRM…) ou um que não seja o genérico "Failed to fetch". */
function bestErr(errs, fallback) {
  return errs.find(e => PERMANENT_ERR.test(e)) || errs.find(e => !/Failed to fetch|NetworkError/i.test(e)) || fallback;
}

function failStep(job, err, fatal) {
  if (!job || job.status === 'canceled' || job.status === 'done') return;
  job.lastError = err;
  job.errs = [...(job.errs || []), err].slice(-12);
  if (!fatal && job.step < job.chain.length - 1) {
    job.step++;
    saveJobs();
    runStep(job);
    return;
  }
  // Todas as estratégias falharam nesta tentativa: se os erros foram passageiros, recomeça (até 3x).
  // Um erro definitivo (404, 403, DRM, página HTML…) encerra na hora: tentar de novo não adianta.
  const attempt = job.attempt || 1;
  const permanent = job.errs.some(e => PERMANENT_ERR.test(e));
  err = bestErr(job.errs, err);
  if (!fatal && !permanent && attempt < MAX_ATTEMPTS && job.errs.some(isTransient)) {
    const delay = RETRY_DELAYS[attempt - 1] || 10000;
    upd(job, {
      attempt: attempt + 1, step: 0, errs: [], status: 'queued', downloadId: null, progress: 0, retryAt: Date.now() + delay,
      note: `Falhou (${shortErr(err)}). Tentativa ${attempt + 1} de ${MAX_ATTEMPTS} em ${delay / 1000}s…`
    });
    setTimeout(() => { if (jobs[job.id] === job && job.status === 'queued') runStep(job); }, delay);
    return;
  }
  let msg = friendlyErr(err);
  if (job.mse && !fatal) msg = 'Vídeo em stream (MSE): baixe o item da aba "Streams" (HLS/DASH).';
  if (attempt > 1) msg += ` — desisti após ${attempt} tentativas`;
  finish(job, 'error', msg);
}
function finish(job, status, err) {
  upd(job, { status, error: err || '', progress: status === 'done' ? 1 : job.progress, note: '' });
  scheduleOffscreenClose();
}

/* ---------- 1) download direto pelo gerenciador do navegador ---------- */
async function stepDownload(job, st) {
  const filename = fullPath(job, fileNameFor(job, st.url));
  apiNames.set(st.url, { filename, jobId: job.id });
  upd(job, { dlUrl: st.url });
  const id = await chrome.downloads.download({ url: st.url, filename, conflictAction: 'uniquify', saveAs: job.saveAs });
  if (job.chain[job.step] !== st || isRejected(job, id)) return; // já foi descartado (HTML) e seguiu adiante
  upd(job, { downloadId: id });
  // O download pode ter terminado antes de sabermos o id
  const [item] = await chrome.downloads.search({ id }).catch(() => []);
  if (item && job.downloadId === id && job.status === 'running' && job.chain[job.step] === st && !isRejected(job, id)) {
    if (item.state === 'complete') checkCompleted(job, item);
    else if (item.state === 'interrupted') failStep(job, 'Download interrompido: ' + (item.error || 'erro'));
  }
}

const MEDIA_KINDS = new Set(['image', 'video', 'audio']);
const isRejected = (job, id) => !!(job.rejected && job.rejected.includes(id));
const HTML_ERR = 'O site devolveu uma página (HTML) em vez do arquivo — tentando outro método';

/** Descarta um download que veio como página HTML e passa para a próxima estratégia. */
function rejectHtmlDownload(job, id, removeFile) {
  if (isRejected(job, id)) return;
  job.rejected = [...(job.rejected || []), id];
  saveJobs();
  const cleanup = removeFile
    ? chrome.downloads.removeFile(id).catch(() => {})
    : chrome.downloads.cancel(id).catch(() => {});
  cleanup.then(() => chrome.downloads.erase({ id }).catch(() => {}));
  const st = job.chain[job.step];
  if (job.status === 'running' && st && st.t === 'dl' && job.downloadId === id) failStep(job, HTML_ERR);
}

/** Confere o arquivo terminado: se for HTML (bloqueio/redirecionamento), apaga e tenta de novo. */
function checkCompleted(job, item) {
  if (MEDIA_KINDS.has(job.kind) && BT.isHtmlMime(item && item.mime)) rejectHtmlDownload(job, item.id, true);
  else finish(job, 'done');
}

chrome.downloads.onChanged.addListener(async (d) => {
  if (!d.state && !d.error) return;
  await jobsReady;
  const state = d.state && d.state.current;
  const blobUrl = blobDls.get(d.id);
  if (blobUrl && (state === 'complete' || state === 'interrupted')) {
    blobDls.delete(d.id);
    saveJobs();
    sendToOffscreen({ target: 'offscreen', type: 'revoke', blobUrl }, true).catch(() => {});
    scheduleOffscreenClose();
  }
  const job = Object.values(jobs).find(j => j.downloadId === d.id || (j.outDownloads && j.outDownloads.includes(d.id)));
  if (!job || isRejected(job, d.id)) return;
  const st = job.chain[job.step];
  if (job.downloadId === d.id && st && st.t === 'dl') {
    if (state === 'complete') {
      const [item] = await chrome.downloads.search({ id: d.id }).catch(() => []);
      checkCompleted(job, item);
    } else if (state === 'interrupted') {
      const err = (d.error && d.error.current) || 'INTERRUPTED';
      if (err === 'USER_CANCELED') finish(job, 'canceled');
      else if (isTransient(err) && (job.resumes || 0) < MAX_ATTEMPTS - 1) {
        const id = d.id;
        const [it] = await chrome.downloads.search({ id }).catch(() => []);
        if (!it || !it.canResume || !(it.bytesReceived > 0)) { failStep(job, 'Download interrompido: ' + err); return; }
        // A conexão caiu no meio: retoma o mesmo download de onde parou em vez de recomeçar
        job.resumes = (job.resumes || 0) + 1;
        upd(job, { note: `Conexão caiu em ${BT.formatBytes(it.bytesReceived)}. Continuando de onde parou (${job.resumes + 1}/${MAX_ATTEMPTS})…` });
        setTimeout(async () => {
          if (job.downloadId !== id || job.status !== 'running') return;
          try { await chrome.downloads.resume(id); } catch { failStep(job, 'Download interrompido: ' + err); }
        }, 2000 * job.resumes);
      } else failStep(job, 'Download interrompido: ' + err);
    }
  } else if (state === 'interrupted' && job.outDownloads && job.outDownloads.includes(d.id)) {
    const err = (d.error && d.error.current) || 'INTERRUPTED';
    if (err !== 'USER_CANCELED') finish(job, 'error', 'Falha ao salvar o arquivo: ' + err);
  }
});

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  // Downloads da própria extensão: garante o nome/pasta escolhidos
  if (item.byExtensionId === chrome.runtime.id && dlNames.has(item.id)) {
    suggest({ filename: dlNames.get(item.id), conflictAction: 'uniquify' });
    return;
  }
  if (item.byExtensionId === chrome.runtime.id && apiNames.has(item.url)) {
    const { filename, jobId } = apiNames.get(item.url);
    apiNames.delete(item.url);
    dlNames.set(item.id, filename);
    if (dlNames.size > 500) dlNames.delete(dlNames.keys().next().value);
    suggest({ filename, conflictAction: 'uniquify' });
    // Veio uma página HTML no lugar da mídia? Cancela antes de virar um ".htm" e tenta outro método.
    const job = jobId && jobs[jobId];
    if (job && MEDIA_KINDS.has(job.kind) && BT.isHtmlMime(item.mime)) {
      if (job.downloadId == null) job.downloadId = item.id;
      rejectHtmlDownload(job, item.id, false);
    }
    return;
  }
  // Downloads disparados pela página (blob:) a pedido da extensão → coloca na pasta certa
  if (/^(blob|data):/.test(item.url) && pagePending.length) {
    const name = String(item.filename || '').split(/[\\/]/).pop();
    const now = Date.now();
    const idx = pagePending.findIndex(p => now - p.ts < 120000 && name.startsWith(p.base));
    if (idx >= 0) {
      const p = pagePending.splice(idx, 1)[0];
      suggest({ filename: p.folder ? p.folder + '/' + name : name, conflictAction: 'uniquify' });
    }
  }
});

/* ---------- 2) motor offscreen (HLS/DASH e fetch com Referer) ---------- */
const OFF_URL = 'offscreen/offscreen.html';
let creatingOff = null;
let offCloseTimer = null;
async function hasOffscreen() {
  try {
    const ctx = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    return ctx.length > 0;
  } catch { return false; }
}
async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  if (!creatingOff) {
    creatingOff = chrome.offscreen.createDocument({
      url: OFF_URL, reasons: ['BLOBS'],
      justification: 'Montar vídeos HLS/DASH e gerar arquivos para download.'
    }).catch((e) => { if (!/single offscreen/i.test(String(e))) throw e; }).finally(() => { creatingOff = null; });
  }
  await creatingOff;
}
async function sendToOffscreen(msg, noCreate) {
  if (!noCreate) await ensureOffscreen();
  else if (!(await hasOffscreen())) return null;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await chrome.runtime.sendMessage(msg);
      if (r && r.ok !== undefined) return r;
    } catch (e) {
      if (!/Receiving end does not exist|Could not establish connection/i.test(String(e && e.message))) throw e;
    }
    await sleep(100);
  }
  throw new Error('Motor de download não respondeu');
}
async function stepOffscreen(job, st) {
  const r = await sendToOffscreen({
    target: 'offscreen', type: 'start',
    job: {
      id: job.id, mode: st.mode, url: st.url, referer: job.referer, baseName: job.baseName, mime: job.mime, kind: job.kind,
      settings: job.settings, tabId: job.tabId, items: job.zipItems || null
    }
  });
  if (!r || !r.ok) throw new Error('Motor de download indisponível');
}
function scheduleOffscreenClose() {
  clearTimeout(offCloseTimer);
  offCloseTimer = setTimeout(async () => {
    if (blobDls.size) return;
    if (Object.values(jobs).some(j => j.status === 'running' && j.chain[j.step] && j.chain[j.step].t === 'off')) return;
    try {
      const r = await sendToOffscreen({ target: 'offscreen', type: 'ping' }, true);
      if (r && r.busy) return;
      if (await hasOffscreen()) await chrome.offscreen.closeDocument();
    } catch { /* ignore */ }
  }, 90000);
}

/* ---------- 3) download feito de dentro da página (blob:, service workers, ex.: Telegram) ---------- */
const pageQueues = new Map();
function enqueuePage(job, st) {
  const prev = pageQueues.get(job.tabId) || Promise.resolve();
  const p = prev.then(() => stepPage(job, st)).catch((e) => failStep(job, (e && e.message) || String(e)));
  pageQueues.set(job.tabId, p);
  return Promise.resolve();
}

/* Executado no mundo isolado: repassa o progresso da página para o service worker. */
function installRelay() {
  if (globalThis.__btRelay) return;
  globalThis.__btRelay = true;
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d || d.__bt !== 'progress') return;
    try { chrome.runtime.sendMessage({ type: 'page-progress', id: d.id, loaded: d.loaded, total: d.total }).catch(() => {}); } catch { /* ok */ }
  });
}

/* Executado no mundo PRINCIPAL da página: baixa usando o contexto da própria página
   (passa pelo service worker do site e consegue ler URLs blob:). O resultado fica guardado
   na página sob uma chave, para depois ser salvo (pageSaveStored) ou lido em pedaços (pageReadChunk). */
async function pageFetchStore(url, key, jobId) {
  let last = 0;
  const post = (loaded, total) => {
    if (!jobId) return;
    try { window.postMessage({ __bt: 'progress', id: jobId, loaded, total }, '*'); } catch { /* ok */ }
  };
  try {
    const chunks = [];
    let loaded = 0, total = 0, mime = '';
    const readBody = async (res) => {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        loaded += value.length;
        const now = Date.now();
        if (now - last > 400) { last = now; post(loaded, total); }
      }
    };
    if (/^(blob|data):/.test(url)) {
      const res = await fetch(url);
      mime = res.headers.get('content-type') || '';
      total = +res.headers.get('content-length') || 0;
      await readBody(res);
    } else {
      let res = await fetch(url, { headers: { Range: 'bytes=0-' }, credentials: 'include' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      mime = res.headers.get('content-type') || '';
      if (res.status === 206) {
        const m = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(res.headers.get('content-range') || '');
        total = m && m[3] !== '*' ? +m[3] : 0;
        await readBody(res);
        let guard = 0;
        while (total && loaded < total && guard++ < 200000) {
          res = await fetch(url, { headers: { Range: 'bytes=' + loaded + '-' }, credentials: 'include' });
          if (res.status === 200) { chunks.length = 0; loaded = 0; total = +res.headers.get('content-length') || 0; await readBody(res); break; }
          if (res.status !== 206) throw new Error('HTTP ' + res.status);
          const before = loaded;
          await readBody(res);
          if (loaded === before) break;
        }
      } else {
        total = +res.headers.get('content-length') || 0;
        await readBody(res);
      }
    }
    if (!loaded) throw new Error('Resposta vazia');
    post(loaded, total || loaded);
    // Confere os primeiros bytes: se for uma página HTML, não é a mídia
    const head = chunks[0] ? String.fromCharCode.apply(null, chunks[0].subarray(0, 512)) : '';
    const h = head.replace(/^\xEF\xBB\xBF/, '').trimStart().toLowerCase();
    if (h.startsWith('<') && /^<(!doctype\s+html|html|head|body|meta|title|script|!--)/.test(h)) {
      throw new Error('O site devolveu uma página (HTML) em vez do arquivo');
    }
    const type = mime.split(';')[0].trim().toLowerCase();
    const store = window.__btStore || (window.__btStore = new Map());
    store.set(key, new Blob(chunks));
    setTimeout(() => store.delete(key), 30 * 60 * 1000);
    return { ok: true, size: loaded, type };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/* Mundo PRINCIPAL: salva o arquivo guardado (dispara o download pela própria página). */
function pageSaveStored(key, filename, type) {
  const store = window.__btStore;
  const blob = store && store.get(key);
  if (!blob) return { ok: false, error: 'Arquivo não encontrado na página' };
  store.delete(key);
  // Tipo coerente com a extensão (senão o navegador pode renomear para .htm/.txt)
  const href = URL.createObjectURL(new Blob([blob], { type: type || 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 10 * 60 * 1000);
  return { ok: true, size: blob.size };
}

/* Mundo PRINCIPAL: lê um pedaço do arquivo guardado, em base64 (para montar o ZIP). */
function pageReadChunk(key, offset, len) {
  const store = window.__btStore;
  const blob = store && store.get(key);
  if (!blob) return null;
  return new Promise((resolve) => {
    const fr = new FileReader();
    fr.onload = () => { const s = String(fr.result); resolve(s.slice(s.indexOf(',') + 1)); };
    fr.onerror = () => resolve(null);
    fr.readAsDataURL(blob.slice(offset, offset + len));
  });
}

function pageFree(key) {
  if (window.__btStore) window.__btStore.delete(key);
  return true;
}

async function stepPage(job, st) {
  if (job.status === 'canceled') return;
  if (job.tabId == null) throw new Error('A aba de origem não está mais disponível');
  const target = { tabId: job.tabId, frameIds: [job.frameId || 0] };
  const base = BT.sanitize(job.baseName, 140);
  upd(job, { status: 'running', note: 'Baixando pela página…' });
  await chrome.scripting.executeScript({ target, func: installRelay });
  const key = 'p' + job.id;
  const [res] = await chrome.scripting.executeScript({ target, world: 'MAIN', func: pageFetchStore, args: [st.url, key, job.id] });
  const r = res && res.result;
  if (!r || !r.ok) return failStep(job, (r && r.error) || 'Falha ao baixar pela página');
  const mime = !BT.isGenericMime(r.type) && !BT.isHtmlMime(r.type) ? r.type : job.mime;
  const ext = BT.extFromMime(mime) || BT.extFor({ kind: job.kind, mime: job.mime }, st.url);
  pagePending.push({ base, folder: job.folder, ts: Date.now() });
  const [saved] = await chrome.scripting.executeScript({ target, world: 'MAIN', func: pageSaveStored, args: [key, base + '.' + ext, BT.mimeForExt(ext)] });
  if (saved && saved.result && saved.result.ok) { upd(job, { size: r.size }); finish(job, 'done'); }
  else {
    const i = pagePending.findIndex(p => p.base === base);
    if (i >= 0) pagePending.splice(i, 1);
    failStep(job, (saved && saved.result && saved.result.error) || 'Falha ao salvar pela página');
  }
}

/* =========================================================================
   Pedido de download (popup / menu de contexto)
   ========================================================================= */
async function handleDownload({ tabId, pageUrl, title, items }) {
  await jobsReady;
  const settings = await getSettings();
  const folder = BT.folderFrom(settings.folder, pageUrl, title);
  const pairs = [];
  for (const it of items) {
    const ref = it.referer || pageUrl;
    for (const u of (it.candidates && it.candidates.length ? it.candidates : [it.url])) pairs.push({ url: u, referer: ref });
  }
  await ensureReferers(pairs);
  const multi = items.length > 1;
  const created = items.map((it, i) => {
    const baseName = BT.makeBaseName(it, { pageUrl, title, index: multi ? i + 1 : 0 });
    return createJob(it, { tabId, folder, baseName, settings, pageUrl });
  });
  // Dispara em segundo plano, espaçando os downloads diretos para não sobrecarregar o site
  (async () => {
    for (const job of created) {
      if (job.status === 'canceled') continue;
      runStep(job);
      if (job.chain[0].t === 'dl') await sleep(70);
    }
  })();
  return { ok: true, count: items.length };
}

/** Junta vários itens num único .zip (montado pelo motor offscreen). */
async function handleZip({ tabId, pageUrl, title, items }) {
  await jobsReady;
  const settings = await getSettings();
  const folder = BT.folderFrom(settings.folder, pageUrl, title);
  const pairs = [];
  for (const it of items) {
    const ref = it.referer || pageUrl;
    for (const u of (it.candidates && it.candidates.length ? it.candidates : [it.url])) pairs.push({ url: u, referer: ref });
  }
  await ensureReferers(pairs);
  const multi = items.length > 1;
  const zipItems = items.map((it, i) => Object.assign({}, it, {
    referer: it.referer || pageUrl,
    baseName: BT.makeBaseName(it, { pageUrl, title, index: multi ? i + 1 : 0 })
  }));
  const label = BT.sanitize(title || BT.hostOf(pageUrl) || 'BaixaTudo', 90) || 'BaixaTudo';
  const job = {
    id: newId(), ts: Date.now(), name: label, kind: 'zip', status: 'queued', progress: 0, note: 'Na fila', error: '',
    chain: [{ t: 'off', mode: 'zip', url: pageUrl }], step: 0, tabId, frameId: 0, folder, baseName: label,
    referer: pageUrl, mime: 'application/zip', label: items.length + ' itens', saveAs: !!settings.saveAs,
    settings: { convertTs: settings.convertTs !== false, concurrency: settings.concurrency || 6 }, zipItems
  };
  jobs[job.id] = job;
  saveJobs();
  runStep(job);
  return { ok: true, count: items.length };
}

async function scanTab(tabId) {
  const frames = await scanFrames(tabId);
  try {
    const probes = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, world: 'MAIN', func: BT.probePlayersInPage });
    await ensureCors();
    let hooked = [];
    try { const [h] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: BT.probeXInPage }); hooked = (h && h.result) || []; } catch { /* ok */ }
    return await BT.addRedgifsItems(await BT.addTwitterItems(BT.mergePlayerResults(frames, probes), hooked));
  } catch { return frames; }
}

async function scanFrames(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['lib/common.js', 'content/scanner.js'] });
    return await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: (o) => (globalThis.__btScan ? globalThis.__btScan(o) : null), args: [{}]
    });
  } catch {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['lib/common.js', 'content/scanner.js'] });
      return await chrome.scripting.executeScript({ target: { tabId }, func: (o) => (globalThis.__btScan ? globalThis.__btScan(o) : null), args: [{}] });
    } catch { return []; }
  }
}

async function hlsVariantUrls(items, pageUrl) {
  const hidden = new Set();
  for (const it of items.filter(i => i.kind === 'hls').slice(0, 10)) {
    try {
      await ensureReferers([{ url: it.url, referer: it.referer || pageUrl }]);
      const txt = await (await fetch(it.url, { credentials: 'include' })).text();
      const pl = BTM.parseM3U8(txt, it.url);
      if (pl.master) {
        for (const v of pl.variants) hidden.add(v.uri);
        for (const m of pl.media) if (m.uri) hidden.add(m.uri);
      }
    } catch { /* ignora */ }
  }
  return hidden;
}

async function downloadAllFromTab(tab) {
  const settings = await getSettings();
  const frames = await scanTab(tab.id);
  const sniffed = await getSniffed(tab.id);
  const items = BT.collect(frames, sniffed, settings, tab.url);
  const hidden = await hlsVariantUrls(items, tab.url);
  const list = BT.filterItems(items, {
    kind: 'all', minSize: settings.minSize, bestOnly: true, skipAds: settings.skipAds, hidden, strictUnknown: true
  }).filter(it => !it.mse);
  if (!list.length) {
    chrome.action.setBadgeText({ tabId: tab.id, text: '0' }).catch(() => {});
    return { ok: true, count: 0 };
  }
  return handleDownload({ tabId: tab.id, pageUrl: tab.url, title: tab.title, items: list.map(BT.toPayload) });
}

async function bestStreamFor(tabId, pageUrl) {
  const sn = (await getSniffed(tabId)).filter(i => i.kind === 'hls' || i.kind === 'dash').sort((a, b) => b.ts - a.ts);
  if (!sn.length) return null;
  const hidden = await hlsVariantUrls(sn, pageUrl);
  return sn.find(i => !hidden.has(i.url)) || sn[0];
}

/* =========================================================================
   Menus de contexto
   ========================================================================= */
function setupMenus() {
  chrome.action.setBadgeBackgroundColor({ color: '#7c5cff' }).catch(() => {});
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'bt-media', title: 'BaixaTudo: baixar na melhor qualidade', contexts: ['image', 'video', 'audio'] });
    chrome.contextMenus.create({ id: 'bt-link', title: 'BaixaTudo: baixar mídia deste link', contexts: ['link'] });
    chrome.contextMenus.create({ id: 'bt-page', title: 'BaixaTudo: baixar TODAS as mídias desta página', contexts: ['page', 'frame', 'selection'] });
  });
}
chrome.runtime.onInstalled.addListener(setupMenus);
chrome.runtime.onStartup.addListener(setupMenus);

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab || tab.id == null) return;
  const settings = await getSettings();
  try {
    if (info.menuItemId === 'bt-page') {
      chrome.action.setBadgeText({ tabId: tab.id, text: '…' }).catch(() => {});
      const r = await downloadAllFromTab(tab);
      chrome.action.setBadgeText({ tabId: tab.id, text: r.count ? '⬇' + r.count : '0' }).catch(() => {});
      setTimeout(() => updateBadge(tab.id), 6000);
      return;
    }
    const pageUrl = info.frameUrl || info.pageUrl || tab.url;
    let raw = null;
    if (info.menuItemId === 'bt-media' && info.srcUrl) {
      try {
        await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [info.frameId || 0] }, files: ['lib/common.js', 'content/scanner.js'] });
        const [r] = await chrome.scripting.executeScript({
          target: { tabId: tab.id, frameIds: [info.frameId || 0] },
          func: (u) => (globalThis.__btBestFor ? globalThis.__btBestFor(u) : null), args: [info.srcUrl]
        });
        raw = r && r.result;
      } catch { raw = null; }
      if (!raw) {
        const kind = info.mediaType === 'image' ? 'image' : info.mediaType === 'audio' ? 'audio' : 'video';
        raw = { url: info.srcUrl, kind, referer: pageUrl, viaPage: info.srcUrl.startsWith('blob:') };
      }
      raw.frameId = info.frameId || 0;
      if (raw.url.startsWith('blob:') && raw.kind !== 'image') {
        const st = await bestStreamFor(tab.id, tab.url);
        if (st) raw = { url: st.url, kind: st.kind, referer: st.referer || pageUrl, frameId: 0 };
      }
    } else if (info.menuItemId === 'bt-link' && info.linkUrl) {
      raw = { url: info.linkUrl, kind: BT.kindFromUrl(info.linkUrl) || 'video', referer: pageUrl, frameId: info.frameId || 0 };
    }
    if (!raw) return;
    const it = BT.prepareItem(raw, settings);
    await handleDownload({ tabId: tab.id, pageUrl, title: tab.title, items: [BT.toPayload(it)] });
  } catch (e) {
    console.warn('[BaixaTudo] menu', e);
  }
});

/* =========================================================================
   Mensagens
   ========================================================================= */
const handlers = {
  'get-sniffed': (m) => getSniffed(m.tabId),
  'download': (m) => handleDownload(m),
  'download-zip': (m) => handleZip(m),
  'download-all-tab': async (m) => { const tab = await chrome.tabs.get(m.tabId); return downloadAllFromTab(tab); },
  'ensure-referers': async (m) => { await ensureReferers(m.pairs); return { ok: true }; },
  'ensure-cors': async () => { await ensureCors(); return { ok: true }; },
  /* Botão "Baixar" sobre a mídia (content/overlay.js): baixa direto na melhor qualidade */
  'quick-download': async (m, sender) => {
    const tab = sender && sender.tab;
    if (!tab || tab.id == null) return { ok: false, error: 'aba indisponível' };
    const settings = await getSettings();
    const pageUrl = m.pageUrl || tab.url;
    let raw = m.raw || null;
    if (m.tweetId) {
      // X: MP4 de maior qualidade do tweet (dados do próprio X ou API de embed)
      await ensureCors();
      let hooked = [];
      try { const [h] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: BT.probeXInPage }); hooked = (h && h.result) || []; } catch { /* ok */ }
      const frames = [{ frameId: 0, result: { href: pageUrl, items: [], tweets: [m.tweetId], tweetMain: m.tweetId } }];
      await BT.addTwitterItems(frames, hooked.filter(h => h.id === m.tweetId));
      const v = frames[0].result.items.find(i => i.src === 'twitter' && String(i.name || '').includes(m.tweetId));
      if (v) raw = v;
    } else if (m.redgifsId) {
      await ensureCors();
      const v = (await BT.fetchRedgifs([m.redgifsId]))[0];
      if (v) raw = v;
    }
    if (raw && raw.url && raw.url.startsWith('blob:') && raw.kind !== 'image') {
      // vídeo tocando por stream (MSE): usa o stream detectado na rede
      const st = await bestStreamFor(tab.id, tab.url);
      if (st) raw = { url: st.url, kind: st.kind, referer: st.referer || pageUrl, name: m.title };
    }
    if (!raw || !raw.url) return { ok: false, error: 'Não encontrei o arquivo desta mídia. Dê play no vídeo e tente de novo.' };
    raw.frameId = (sender.frameId || 0);
    raw.referer = raw.referer || sender.url || pageUrl;
    const it = BT.prepareItem(raw, settings);
    await handleDownload({ tabId: tab.id, pageUrl, title: m.title || tab.title, items: [BT.toPayload(it)] });
    return { ok: true };
  },
  'clear-sniffed': (m) => { resetTab(m.tabId); return { ok: true }; },
  'cancel-job': async (m) => {
    await jobsReady;
    const job = jobs[m.id];
    if (!job) return { ok: false };
    finish(job, 'canceled', '');
    if (job.downloadId != null) chrome.downloads.cancel(job.downloadId).catch(() => {});
    sendToOffscreen({ target: 'offscreen', type: 'cancel', id: job.id }, true).catch(() => {});
    return { ok: true };
  },
  'retry-job': async (m) => {
    await jobsReady;
    const job = jobs[m.id];
    if (!job) return { ok: false };
    upd(job, { step: 0, status: 'queued', error: '', lastError: '', outDownloads: [], rejected: [], info: '', attempt: 1, errs: [], resumes: 0, retryAt: 0 });
    runStep(job);
    return { ok: true };
  },
  'clear-jobs': async () => {
    await jobsReady;
    for (const j of Object.values(jobs)) if (j.status !== 'running' && j.status !== 'queued') delete jobs[j.id];
    saveJobs();
    return { ok: true };
  },
  'page-progress': async (m) => {
    await jobsReady;
    const job = jobs[m.id];
    if (job && job.status === 'running') {
      upd(job, { progress: m.total ? Math.min(0.99, m.loaded / m.total) : 0, note: BT.formatBytes(m.loaded) + (m.total ? ' / ' + BT.formatBytes(m.total) : '') });
    }
    return { ok: true };
  },
  /* ---- vindas do documento offscreen ---- */
  'off-referer': async (m) => { await ensureReferers(m.pairs); return { ok: true }; },
  'off-progress': async (m) => {
    await jobsReady;
    const job = jobs[m.id];
    if (job && job.status === 'running') upd(job, { progress: m.progress, note: m.note || job.note });
    return { ok: true };
  },
  'off-save': async (m) => {
    await jobsReady;
    const job = jobs[m.id];
    if (!job || job.status === 'canceled') return { ok: false, error: 'cancelado' };
    const filename = fullPath(job, m.filename);
    apiNames.set(m.blobUrl, { filename, jobId: null });
    const dlId = await chrome.downloads.download({ url: m.blobUrl, filename, conflictAction: 'uniquify', saveAs: job.saveAs });
    blobDls.set(dlId, m.blobUrl);
    upd(job, { outDownloads: [...(job.outDownloads || []), dlId], size: (job.size || 0) + (m.size || 0) });
    return { ok: true, downloadId: dlId };
  },
  'off-done': async (m) => {
    await jobsReady;
    const job = jobs[m.id];
    if (job && job.status === 'running') { if (m.warn) job.info = m.warn; finish(job, 'done'); }
    return { ok: true };
  },
  /* ---- ZIP: ler pela página mídias que só existem dentro dela (blob:, service worker) ---- */
  'off-pagefetch': async (m) => {
    const target = { tabId: m.tabId, frameIds: [m.frameId || 0] };
    const [res] = await chrome.scripting.executeScript({ target, world: 'MAIN', func: pageFetchStore, args: [m.url, m.key, null] });
    return (res && res.result) || { ok: false, error: 'falha ao ler pela página' };
  },
  'off-pagechunk': async (m) => {
    const target = { tabId: m.tabId, frameIds: [m.frameId || 0] };
    const [res] = await chrome.scripting.executeScript({ target, world: 'MAIN', func: pageReadChunk, args: [m.key, m.offset, m.len] });
    const b64 = res && res.result;
    return typeof b64 === 'string' ? { ok: true, b64 } : { ok: false, error: 'falha ao transferir da página' };
  },
  'off-pagefree': async (m) => {
    try {
      await chrome.scripting.executeScript({ target: { tabId: m.tabId, frameIds: [m.frameId || 0] }, world: 'MAIN', func: pageFree, args: [m.key] });
    } catch { /* aba fechada */ }
    return { ok: true };
  },
  'off-fail': async (m) => {
    await jobsReady;
    const job = jobs[m.id];
    if (job && job.status === 'running') failStep(job, m.error || 'Falhou', !!m.fatal);
    return { ok: true };
  }
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen') return false;
  const h = handlers[msg.type];
  if (!h) return false;
  Promise.resolve()
    .then(() => h(msg, sender))
    .then((r) => sendResponse(r === undefined ? { ok: true } : r), (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
  return true;
});
