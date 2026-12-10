/* BaixaTudo — interface (popup e modo "aba grande") */
'use strict';
const BT = globalThis.BT;
const BTM = globalThis.BTM;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const SVG = (p) => `<svg viewBox="0 0 24 24">${p}</svg>`;
const ICON = {
  download: SVG('<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>'),
  open: SVG('<path d="M14 4h6v6"/><path d="M20 4 10 14"/><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/>'),
  copy: SVG('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>'),
  check: SVG('<path d="m5 12 5 5 9-10"/>'),
  image: SVG('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>'),
  video: SVG('<rect x="3" y="5" width="14" height="14" rx="2"/><path d="m17 10 4-2v8l-4-2"/>'),
  audio: SVG('<path d="M9 18V6l11-2v12"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>'),
  stream: SVG('<path d="M4.9 16.1a10 10 0 0 1 0-8.2"/><path d="M19.1 7.9a10 10 0 0 1 0 8.2"/><path d="M8.5 14a5 5 0 0 1 0-4"/><path d="M15.5 10a5 5 0 0 1 0 4"/><circle cx="12" cy="12" r="1.5"/>'),
  x: SVG('<path d="M6 6l12 12M18 6 6 18"/>'),
  retry: SVG('<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 4v5h-5"/>'),
  zip: SVG('<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z"/><path d="M10 7h1M10 10h1M10 13h1"/><rect x="9.5" y="15" width="2" height="3" rx=".5"/>')
};

const S = {
  tab: null,
  settings: { ...BT.DEFAULT_SETTINGS },
  items: [],
  byKey: new Map(),
  kind: 'all',
  search: '',
  sort: 'page',
  selected: new Set(),
  hidden: new Set(),
  cards: new Map(),
  frames: [],
  sniffed: [],
  analyzed: new Set(),
  probed: new Set(),
  visible: [],
  lastClicked: null,
  scrolling: false,
  jobs: [],
  dlProgress: new Map(),
  renderTimer: null
};

init();

/* =========================================================================
   Inicialização
   ========================================================================= */
async function init() {
  bindUI();
  try {
    const { settings } = await chrome.storage.sync.get('settings');
    S.settings = BT.loadSettings(settings);
    if (settings && settings.folder !== S.settings.folder) saveSettings();
  } catch { /* padrão */ }
  applySettingsToUI();

  const params = new URLSearchParams(location.search);
  if (params.get('tab')) {
    document.body.classList.add('full');
    try { S.tab = await chrome.tabs.get(+params.get('tab')); } catch { S.tab = null; }
    $('#btnExpand').hidden = true;
  } else {
    const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
    S.tab = t || null;
  }
  watchJobs();

  if (!S.tab || !/^(https?|file):/i.test(S.tab.url || '')) {
    $('#site').textContent = 'página não suportada';
    showEmpty('Esta página não pode ser vasculhada', 'Páginas internas do navegador (chrome://, edge://, loja de extensões) bloqueiam extensões. Abra um site e tente de novo.');
    ['#btnDeep', '#btnRescan', '#btnDownload'].forEach(s => { $(s).disabled = true; });
    return;
  }
  $('#site').textContent = BT.hostOf(S.tab.url) + (S.tab.title ? ' — ' + S.tab.title : '');
  $('#site').title = S.tab.url;
  await scan();
}

function bindUI() {
  $('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('.tab');
    if (!b) return;
    S.kind = b.dataset.k;
    $$('.tab').forEach(t => t.classList.toggle('active', t === b));
    render();
  });
  $('#minSize').addEventListener('change', (e) => { S.settings.minSize = +e.target.value; saveSettings(); render(); });
  $('#bestOnly').addEventListener('change', (e) => { S.settings.bestOnly = e.target.checked; saveSettings(); render(); });
  $('#search').addEventListener('input', (e) => { S.search = e.target.value.trim(); scheduleRender(120); });
  $('#sort').addEventListener('change', (e) => { S.sort = e.target.value; render(); });
  $('#btnRescan').addEventListener('click', () => scan());
  $('#btnDeep').addEventListener('click', deepScan);
  $('#statusStop').addEventListener('click', stopDeepScan);
  $('#btnExpand').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('popup/popup.html?tab=' + S.tab.id) });
    window.close();
  });
  $('#btnSettings').addEventListener('click', () => openSettings(true));
  $('#settingsClose').addEventListener('click', () => openSettings(false));
  $('#backdrop').addEventListener('click', () => openSettings(false));
  $('#btnDownload').addEventListener('click', () => {
    if (S.selected.size) downloadList([...S.selected].map(k => S.byKey.get(k)), true);
    else downloadList(S.visible.slice(), false);
  });
  $('#btnZip').addEventListener('click', () => {
    if (S.selected.size) downloadList([...S.selected].map(k => S.byKey.get(k)), true, true);
    else downloadList(S.visible.slice(), false, true);
  });
  $('#selAll').addEventListener('change', (e) => {
    if (e.target.checked) S.visible.forEach(it => S.selected.add(it.key));
    else S.visible.forEach(it => S.selected.delete(it.key));
    S.visible.forEach(updateCard);
    updateFooter();
  });
  $('#grid').addEventListener('click', onGridClick);
  $('#jobsToggle').addEventListener('click', () => openJobs(!$('#jobs').classList.contains('open')));
  $('#btnFolder').addEventListener('click', () => chrome.downloads.showDefaultFolder());
  $('#btnClearJobs').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'clear-jobs' }));
  $('#jobsList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-jact]');
    if (!b) return;
    const id = b.closest('.job').dataset.id;
    chrome.runtime.sendMessage({ type: b.dataset.jact === 'cancel' ? 'cancel-job' : 'retry-job', id });
  });

  // Configurações
  $('#setFolder').addEventListener('change', (e) => { S.settings.folder = e.target.value.trim(); saveSettings(); });
  $('#setUpgrade').addEventListener('change', (e) => { S.settings.upgrade = e.target.checked; saveSettings(); rebuild(); });
  $('#setConvert').addEventListener('change', (e) => { S.settings.convertTs = e.target.checked; saveSettings(); });
  $('#setAds').addEventListener('change', (e) => { S.settings.skipAds = e.target.checked; saveSettings(); rebuild(); });
  $('#setSaveAs').addEventListener('change', (e) => { S.settings.saveAs = e.target.checked; saveSettings(); });
  $('#setOverlay').addEventListener('change', (e) => { S.settings.overlay = e.target.checked; saveSettings(); });
  $('#setConc').addEventListener('change', (e) => {
    S.settings.concurrency = Math.max(1, Math.min(16, +e.target.value || 6));
    e.target.value = S.settings.concurrency;
    saveSettings();
  });
  $('#btnForget').addEventListener('click', async () => {
    try {
      await chrome.scripting.executeScript({ target: { tabId: S.tab.id, allFrames: true }, func: () => { if (globalThis.__btScan) globalThis.__btScan({ reset: true }); } });
    } catch { /* ok */ }
    await chrome.runtime.sendMessage({ type: 'clear-sniffed', tabId: S.tab.id });
    S.cards.clear(); S.selected.clear(); S.hidden.clear(); S.analyzed.clear(); S.probed.clear(); S.byKey = new Map();
    openSettings(false);
    scan(true);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#settings').hidden) { openSettings(false); e.preventDefault(); }
    const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement && document.activeElement.tagName);
    if (!typing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      S.visible.forEach(it => S.selected.add(it.key));
      S.visible.forEach(updateCard);
      updateFooter();
    }
  });
}

function applySettingsToUI() {
  const ms = $('#minSize');
  if (![...ms.options].some(o => +o.value === +S.settings.minSize)) {
    const o = document.createElement('option');
    o.value = S.settings.minSize; o.textContent = S.settings.minSize + 'px+';
    ms.appendChild(o);
  }
  ms.value = String(S.settings.minSize);
  $('#bestOnly').checked = !!S.settings.bestOnly;
  $('#setFolder').value = S.settings.folder || '';
  $('#setUpgrade').checked = !!S.settings.upgrade;
  $('#setConvert').checked = S.settings.convertTs !== false;
  $('#setAds').checked = !!S.settings.skipAds;
  $('#setSaveAs').checked = !!S.settings.saveAs;
  $('#setOverlay').checked = S.settings.overlay !== false;
  $('#setConc').value = S.settings.concurrency || 6;
}
function saveSettings() { chrome.storage.sync.set({ settings: S.settings }).catch(() => {}); }
function openSettings(open) { $('#settings').hidden = !open; $('#backdrop').hidden = !open; }

/* =========================================================================
   Varredura
   ========================================================================= */
const SCAN_FILES = ['lib/common.js', 'content/scanner.js'];
const scanFunc = (o) => (globalThis.__btScan ? globalThis.__btScan(o) : null);

async function scan(quiet) {
  if (!S.tab) return;
  if (!quiet) setBusy(true, 'Vasculhando a página…');
  const tabId = S.tab.id;
  let frames = [];
  S.scanError = null;
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: SCAN_FILES });
    frames = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: scanFunc, args: [{}] });
  } catch (e) {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: SCAN_FILES });
      frames = await chrome.scripting.executeScript({ target: { tabId }, func: scanFunc, args: [{}] });
    } catch (e2) { S.scanError = (e2 && e2.message) || String(e2); }
  }
  // Pergunta aos players (JW Player, video.js…) qual é o vídeo de conteúdo (separa de anúncios)
  try {
    const probes = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, world: 'MAIN', func: BT.probePlayersInPage });
    frames = BT.mergePlayerResults(frames || [], probes);
  } catch { /* página sem acesso */ }
  try {
    if ((frames || []).some(f => f && f.result && ((f.result.tweets && f.result.tweets.length) || (f.result.redgifs && f.result.redgifs.length)))) await chrome.runtime.sendMessage({ type: 'ensure-cors' });
    let hooked = [];
    if (/(^|\.)(x|twitter)\.com$/.test(BT.hostOf(S.tab.url))) {
      try { const [h] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: BT.probeXInPage }); hooked = (h && h.result) || []; } catch { /* ok */ }
    }
    frames = await BT.addTwitterItems(frames, hooked);
    frames = await BT.addRedgifsItems(frames);
  } catch { /* ok */ }
  let sniffed = [];
  try {
    const r = await chrome.runtime.sendMessage({ type: 'get-sniffed', tabId });
    if (Array.isArray(r)) sniffed = r;
  } catch { /* ok */ }
  S.frames = frames || [];
  S.sniffed = sniffed;
  await rebuild();
  if (!quiet) setBusy(false);
  updateEmpty();
}

async function rebuild() {
  if (!S.tab) return;
  const prev = S.byKey;
  const items = BT.collect(S.frames, S.sniffed, S.settings, S.tab.url);
  for (const it of items) {
    const p = prev.get(it.key);
    if (!p) continue;
    if (p.measured) { it.w = p.w; it.h = p.h; it.measured = true; it.approx = false; }
    for (const k of ['size', 'duration', 'label', 'drm', 'live', 'broken', 'ci', 'mime', 'quality', 'err', 'measuring', 'dead']) {
      if (p[k] != null && p[k] !== '' && p[k] !== 0 && (it[k] == null || it[k] === 0 || it[k] === '')) it[k] = p[k];
    }
  }
  S.items = items;
  S.byKey = new Map(items.map(it => [it.key, it]));
  for (const k of [...S.selected]) if (!S.byKey.has(k)) S.selected.delete(k);

  // Referer correto antes de carregar miniaturas (evita bloqueio anti-hotlink)
  const pairs = [];
  const seen = new Set();
  for (const it of items) {
    const ref = it.referer || S.tab.url;
    for (const u of [...it.candidates, it.thumb]) {
      if (!u || !/^https?:/i.test(u)) continue;
      let h;
      try { h = new URL(u).hostname; } catch { continue; }
      if (seen.has(h)) continue;
      seen.add(h);
      pairs.push({ url: u, referer: ref });
    }
  }
  try { await chrome.runtime.sendMessage({ type: 'ensure-referers', pairs }); } catch { /* ok */ }
  render();
  analyzeStreams();
  probeSizes();
  measureImages();
}

async function deepScan() {
  if (S.scrolling) return stopDeepScan();
  S.scrolling = true;
  const btn = $('#btnDeep');
  btn.classList.add('active');
  btn.querySelector('span').textContent = 'Parar varredura';
  setBusy(true, 'Rolando a página para carregar tudo (lazy-load / scroll infinito)…', true);
  const tabId = S.tab.id;
  const poll = setInterval(() => { if (S.scrolling) scan(true); }, 4000);
  // No modo "aba grande" a página do site fica oculta e o navegador pausa o carregamento
  // preguiçoso; traz a aba do site para frente durante a rolagem.
  const full = document.body.classList.contains('full');
  let selfTab = null;
  if (full) {
    try { selfTab = await chrome.tabs.getCurrent(); await chrome.tabs.update(tabId, { active: true }); } catch { /* ok */ }
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: SCAN_FILES });
    await chrome.scripting.executeScript({
      target: { tabId },
      func: (o) => (globalThis.__btAutoScroll ? globalThis.__btAutoScroll(o) : null),
      args: [{ maxSteps: 150, delay: 650 }]
    });
  } catch (e) {
    toast('Falha na varredura profunda: ' + ((e && e.message) || e), true);
  }
  if (selfTab) { try { await chrome.tabs.update(selfTab.id, { active: true }); } catch { /* ok */ } }
  clearInterval(poll);
  S.scrolling = false;
  btn.classList.remove('active');
  btn.querySelector('span').textContent = 'Varredura profunda';
  setBusy(true, 'Vasculhando a página…');
  await scan(true);
  setBusy(false);
  updateEmpty();
  toast(`Varredura concluída: ${S.items.length} mídia(s) encontrada(s)`);
}
async function stopDeepScan() {
  try { await chrome.scripting.executeScript({ target: { tabId: S.tab.id }, func: () => { globalThis.__btStopScroll = true; } }); } catch { /* ok */ }
}

/* =========================================================================
   Renderização
   ========================================================================= */
function scheduleRender(ms = 300) {
  clearTimeout(S.renderTimer);
  S.renderTimer = setTimeout(render, ms);
}

function render() {
  clearTimeout(S.renderTimer);
  const base = BT.filterItems(S.items, {
    kind: 'all', minSize: S.settings.minSize, bestOnly: S.settings.bestOnly, skipAds: S.settings.skipAds, hidden: S.hidden
  });
  const counts = { all: base.length, image: 0, video: 0, audio: 0, stream: 0 };
  for (const it of base) counts[BT.tabOf(it)]++;
  counts.video += counts.stream; // a aba Vídeos também mostra os streams
  for (const b of $$('[data-c]')) b.textContent = counts[b.dataset.c] || 0;

  let vis = S.kind === 'all' ? base : base.filter(it => BT.inTab(it, S.kind));
  if (S.search) {
    const q = S.search.toLowerCase();
    vis = vis.filter(it => (it.url + ' ' + (it.name || '') + ' ' + (it.label || '')).toLowerCase().includes(q));
  }
  if (S.sort === 'big') {
    const area = (it) => (it.w && it.h ? it.w * it.h : 0) || (it.quality ? it.quality * it.quality * 1.78 : 0) || (it.size || 0) / 4;
    vis = vis.slice().sort((a, b) => area(b) - area(a));
  } else if (S.sort === 'type') {
    const order = { stream: 0, video: 1, audio: 2, image: 3 };
    vis = vis.slice().sort((a, b) => order[BT.tabOf(a)] - order[BT.tabOf(b)]);
  }
  // O vídeo principal da página sempre primeiro
  vis = vis.filter(it => it.main).concat(vis.filter(it => !it.main));
  S.visible = vis;

  const grid = $('#grid');
  const frag = document.createDocumentFragment();
  for (const it of vis) frag.appendChild(cardFor(it));
  grid.replaceChildren(frag);

  updateEmpty();
  updateFooter();
}

function updateEmpty() {
  if (S.visible.length || !$('#status').hidden || !S.tab) { if (S.visible.length) $('#empty').hidden = true; return; }
  if (S.scanError && !S.items.length) showEmpty('Não foi possível ler esta página', S.scanError);
  else if (S.items.length) showEmpty('Nada com esses filtros', 'Diminua o tamanho mínimo, troque de aba ou desative "Só a melhor qualidade".');
  else showEmpty('Nenhuma mídia encontrada ainda', 'Use a Varredura profunda, role a página ou dê play nos vídeos para que eles sejam detectados.');
}

function showEmpty(title, text) {
  $('#emptyTitle').textContent = title;
  $('#emptyText').textContent = text;
  $('#empty').hidden = false;
}

function cardFor(it) {
  let el = S.cards.get(it.key);
  if (!el) {
    el = buildCard(it);
    S.cards.set(it.key, el);
  }
  updateCard(it);
  return el;
}

function phIcon(it) { return ICON[BT.tabOf(it)] || ICON.image; }

function buildCard(it) {
  const el = document.createElement('div');
  el.className = 'card';
  el.dataset.key = it.key;
  el.innerHTML = `
    <div class="thumb">
      <div class="ph">${phIcon(it)}</div>
      <span class="badge kind"></span>
      <span class="badge main" hidden>★ PRINCIPAL</span>
      <span class="badge q"></span>
      <button class="sel" data-act="sel" title="Selecionar">${ICON.check}</button>
      <div class="acts">
        <button data-act="dl" title="Baixar só este">${ICON.download}</button>
        <button data-act="open" title="Abrir em nova aba">${ICON.open}</button>
        <button data-act="copy" title="Copiar link">${ICON.copy}</button>
      </div>
    </div>
    <div class="info"><div class="name"></div><div class="meta"><span class="dim"></span><span class="size"></span></div></div>`;
  loadThumb(el, it.key);
  return el;
}

const cur = (key) => S.byKey.get(key);
const isHttp = (u) => /^https?:/i.test(u || '');

function loadThumb(el, key) {
  const it = cur(key);
  if (!it) return;
  const box = el.querySelector('.thumb');
  const addImg = (src, onload, onerror) => {
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.decoding = 'async';
    img.alt = '';
    img.addEventListener('load', () => { box.classList.add('loaded'); if (onload) onload(img); });
    img.addEventListener('error', () => { if (onerror) onerror(img); else img.remove(); });
    img.src = src;
    box.prepend(img);
    return img;
  };
  if (it.kind === 'image') {
    const local = it.url.startsWith('blob:') || it.viaPage;
    const src = it.url.startsWith('data:') ? it.url : local ? it.thumb : it.candidates[it.ci || 0];
    if (!src) return;
    addImg(src, (img) => {
      if (!local) onMeasured(key, img.naturalWidth, img.naturalHeight);
    }, (img) => {
      const c = cur(key);
      if (!c || local || !isHttp(img.src)) return;
      const ci = (c.ci || 0) + 1;
      if (ci < c.candidates.length) { c.ci = ci; img.src = c.candidates[ci]; }
      else { c.broken = true; updateCard(c); }
    });
  } else if (it.thumb && (it.thumb.startsWith('data:') || isHttp(it.thumb))) {
    addImg(it.thumb);
  } else if (it.kind === 'video' && isHttp(it.url) && !it.viaPage && !it.mse) {
    videoObserver.observe(el);
  }
}

/* Pré-visualização de vídeos sob demanda (só quando o card aparece na tela) */
const videoQueue = [];
let videoActive = 0;
const videoObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    videoObserver.unobserve(e.target);
    videoQueue.push(e.target);
  }
  pumpVideo();
}, { root: document.querySelector('#grid'), rootMargin: '200px' });
function pumpVideo() {
  while (videoActive < 3 && videoQueue.length) {
    const el = videoQueue.shift();
    const it = cur(el.dataset.key);
    if (!it) continue;
    videoActive++;
    const box = el.querySelector('.thumb');
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'metadata';
    v.playsInline = true;
    let finished = false;
    const done = () => { if (finished) return; finished = true; videoActive--; pumpVideo(); };
    const timer = setTimeout(done, 12000);
    v.addEventListener('loadedmetadata', () => {
      const c = cur(el.dataset.key);
      if (c) {
        if (v.videoWidth) { c.w = v.videoWidth; c.h = v.videoHeight; if (!c.quality) c.quality = v.videoHeight; }
        if (isFinite(v.duration)) c.duration = v.duration;
        updateCard(c);
      }
      try { v.currentTime = Math.min(1.5, (v.duration || 3) / 3); } catch { /* ok */ }
    });
    v.addEventListener('seeked', () => { box.classList.add('loaded'); clearTimeout(timer); done(); });
    v.addEventListener('error', () => { clearTimeout(timer); v.remove(); done(); });
    v.src = it.candidates[it.ci || 0];
    box.prepend(v);
  }
}

function kindLabel(it) {
  if (it.kind === 'hls') return 'HLS';
  if (it.kind === 'dash') return 'DASH';
  const e = (BT.extOf(it.url) || BT.extFromMime(it.mime) || '').toUpperCase();
  if (e && e !== 'M3U8' && e !== 'MPD') return e === 'JPEG' ? 'JPG' : e;
  return it.kind === 'image' ? 'IMG' : it.kind === 'audio' ? 'ÁUDIO' : 'VÍDEO';
}
function qualityLabel(it) {
  if (it.drm) return 'DRM';
  if (it.mse) return 'STREAM';
  if (it.kind === 'image') return '';
  const parts = [];
  const q = it.quality || (it.kind === 'video' ? it.h : 0);
  if (q) parts.push(q >= 2160 ? '4K' : q + 'p');
  else if (it.label && it.label.length <= 12 && !/^(hls|dash)$/i.test(it.label)) parts.push(it.label);
  if (it.live) parts.push('AO VIVO');
  return parts.join(' • ');
}
function displayName(it) {
  if (it.url.startsWith('data:')) return 'imagem embutida';
  const n = BT.baseNameFromUrl(it.url);
  if (it.name && /(^|\.)video\.twimg\.com$/.test(BT.hostOf(it.url))) return it.name; // X: "usuário id"
  // ex.: "playlist.m3u8" → título do vídeo (ou da página, que é o nome usado ao salvar)
  if (n && BT.isGenericName(n)) { const t = it.name || (it.main && S.tab && S.tab.title); if (t) return t; }
  if (n && !/[{}]/.test(n) && n.length < 140) return n;
  return it.name || (it.url.startsWith('blob:') ? 'arquivo da página' : BT.hostOf(it.url));
}
function dimText(it) {
  const p = [];
  if (it.w && it.h) p.push((it.approx && !it.measured ? '≈' : '') + it.w + '×' + it.h);
  if (it.duration) p.push(BT.formatDuration(it.duration));
  if (!p.length && it.kind === 'image' && !it.measured && !it.broken) p.push('…');
  return p.join(' • ');
}

function updateCard(it) {
  if (!it) return;
  const el = S.cards.get(it.key);
  if (!el) return;
  el.className = 'card k-' + BT.tabOf(it) + (S.selected.has(it.key) ? ' selected' : '') + (it.broken ? ' broken' : '');
  el.querySelector('.kind').textContent = kindLabel(it);
  el.querySelector('.main').hidden = !it.main;
  const q = el.querySelector('.q');
  q.textContent = qualityLabel(it);
  q.classList.toggle('drm', !!it.drm);
  q.classList.toggle('warn', !!it.mse && !it.drm);
  el.querySelector('.name').textContent = displayName(it);
  el.querySelector('.dim').textContent = dimText(it);
  el.querySelector('.size').textContent = BT.formatBytes(it.size);
  el.title = (it.url.startsWith('data:') ? 'imagem embutida (data:)' : it.url) + (it.mse ? '\n\nVídeo em stream: baixe pela aba "Streams".' : '');
}

function onMeasured(key, w, h) {
  const it = cur(key);
  if (!it || !w || !h) return;
  it.w = w; it.h = h; it.measured = true; it.approx = false;
  updateCard(it);
  if (S.settings.minSize && Math.max(w, h) < S.settings.minSize) scheduleRender(400);
}

/* =========================================================================
   Seleção / ações
   ========================================================================= */
function onGridClick(e) {
  const card = e.target.closest('.card');
  if (!card) return;
  const it = cur(card.dataset.key);
  if (!it) return;
  const actEl = e.target.closest('[data-act]');
  const act = actEl && actEl.dataset.act;
  if (act === 'dl') return downloadList([it], true);
  if (act === 'open') return openItem(it);
  if (act === 'copy') return copyItem(it);
  toggleSelect(it, e.shiftKey);
}
function toggleSelect(it, range) {
  if (range && S.lastClicked && S.lastClicked !== it.key) {
    const keys = S.visible.map(x => x.key);
    const a = keys.indexOf(S.lastClicked), b = keys.indexOf(it.key);
    if (a >= 0 && b >= 0) {
      const [s, t] = a < b ? [a, b] : [b, a];
      for (let i = s; i <= t; i++) S.selected.add(keys[i]);
      S.visible.forEach(updateCard);
      S.lastClicked = it.key;
      return updateFooter();
    }
  }
  if (S.selected.has(it.key)) S.selected.delete(it.key); else S.selected.add(it.key);
  S.lastClicked = it.key;
  updateCard(it);
  updateFooter();
}
function updateFooter() {
  const n = S.selected.size;
  const all = $('#selAll');
  const allSel = S.visible.length > 0 && S.visible.every(it => S.selected.has(it.key));
  all.checked = allSel;
  all.indeterminate = n > 0 && !allSel;
  $('#selInfo').textContent = n ? `${n} selecionado(s)` : `${S.visible.length} item(ns) na lista`;
  $('#btnDownloadText').textContent = n ? `Baixar selecionados (${n})` : `Baixar tudo (${S.visible.length})`;
  $('#btnDownload').disabled = !n && !S.visible.length;
  $('#btnZipText').textContent = n ? `ZIP dos selecionados (${n})` : `Baixar como ZIP (${S.visible.length})`;
  $('#btnZip').disabled = !n && !S.visible.length;
}
function openItem(it) {
  const u = it.candidates[it.ci || 0];
  if (!isHttp(u)) return toast('Este item só existe dentro da página (blob/data) — use o botão de baixar.');
  chrome.tabs.create({ url: u, active: false });
}
async function copyItem(it) {
  try { await navigator.clipboard.writeText(it.candidates[it.ci || 0]); toast('Link copiado'); }
  catch { toast('Não foi possível copiar', true); }
}

async function downloadList(list, explicit, asZip) {
  list = list.filter(Boolean);
  const mse = list.filter(it => it.mse && it.kind !== 'image');
  if (mse.length) {
    list = list.filter(it => !mse.includes(it));
    toast(mse.length + ' vídeo(s) tocam por stream: baixe os itens da aba "Streams".');
  }
  const drm = list.filter(it => it.drm);
  if (drm.length) {
    list = list.filter(it => !it.drm);
    toast(drm.length + ' item(ns) com DRM foram ignorados.');
  }
  if (!list.length) { if (!mse.length && !drm.length) toast('Nada para baixar.'); return; }

  if (!explicit && S.settings.minSize > 0) {
    const unk = list.filter(it => it.kind === 'image' && !it.measured && !it.viaPage && !it.url.startsWith('blob:') && (!it.w || it.approx));
    if (unk.length) {
      setBusy(true, `Conferindo o tamanho de ${unk.length} imagem(ns)…`);
      let done = 0;
      await poolRun(unk, 8, async (it) => {
        await measureOne(it);
        done++;
        $('#statusText').textContent = `Conferindo tamanhos… ${done}/${unk.length}`;
      });
      setBusy(false);
      list = list.filter(it => it.kind !== 'image' || !(it.w && it.h) || Math.max(it.w, it.h) >= S.settings.minSize);
      render();
    }
  }
  if (!list.length) return toast('Nenhuma mídia atende ao tamanho mínimo.');

  const btn = $(asZip ? '#btnZip' : '#btnDownload');
  btn.disabled = true;
  try {
    const r = await chrome.runtime.sendMessage({
      type: asZip ? 'download-zip' : 'download', tabId: S.tab.id, pageUrl: S.tab.url, title: S.tab.title, items: list.map(BT.toPayload)
    });
    if (r && r.ok === false) throw new Error(r.error || 'erro');
    toast(asZip ? `🗜 Montando um ZIP com ${list.length} item(ns)…` : `⬇ ${list.length} download(s) na fila`);
    openJobs(true);
  } catch (e) {
    toast('Erro ao iniciar: ' + ((e && e.message) || e), true);
  } finally {
    btn.disabled = false;
    updateFooter();
  }
}

/* =========================================================================
   Medições e análises em segundo plano
   ========================================================================= */
async function poolRun(list, n, fn) {
  let i = 0;
  const worker = async () => { while (i < list.length) { const it = list[i++]; try { await fn(it); } catch { /* ok */ } } };
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, worker));
}

function measureOne(it) {
  return new Promise((resolve) => {
    const c = cur(it.key) || it;
    if (c.measured || c.broken || !(isHttp(c.candidates[0]) || c.url.startsWith('data:'))) return resolve();
    const img = new Image();
    let ci = c.ci || 0;
    let finished = false;
    const done = () => { if (!finished) { finished = true; clearTimeout(t); resolve(); } };
    const t = setTimeout(done, 15000);
    img.onload = () => { c.ci = ci; onMeasured(c.key, img.naturalWidth, img.naturalHeight); done(); };
    img.onerror = () => {
      ci++;
      if (ci < c.candidates.length && isHttp(c.candidates[ci])) img.src = c.candidates[ci];
      else { c.broken = true; updateCard(c); done(); }
    };
    img.src = c.url.startsWith('data:') ? c.url : c.candidates[ci];
  });
}

let measuring = false;
async function measureImages() {
  if (measuring) return;
  measuring = true;
  try {
    for (;;) {
      const todo = S.items.filter(it => it.kind === 'image' && !it.measured && !it.broken && !it.measureTried && !it.viaPage &&
        (isHttp(it.candidates[0]) || it.url.startsWith('data:'))).slice(0, 24);
      if (!todo.length) break;
      todo.forEach(it => { it.measureTried = true; });
      await poolRun(todo, 6, measureOne);
    }
  } finally { measuring = false; }
  scheduleRender(200);
}

async function probeSizes() {
  const todo = S.items.filter(it => (it.kind === 'video' || it.kind === 'audio') && !it.size && !it.viaPage && !S.probed.has(it.key) &&
    isHttp(it.candidates[0])).slice(0, 80);
  todo.forEach(it => S.probed.add(it.key));
  await poolRun(todo, 4, async (it) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 10000);
    try {
      const r = await fetch(it.candidates[0], { headers: { Range: 'bytes=0-0' }, credentials: 'include', signal: ctl.signal });
      const m = /\/(\d+)\s*$/.exec(r.headers.get('content-range') || '');
      let total = m ? +m[1] : 0;
      if (!total && r.status === 200) total = +r.headers.get('content-length') || 0;
      const ct = (r.headers.get('content-type') || '').split(';')[0];
      const c = cur(it.key);
      if (c) {
        if (BT.isHtmlMime(ct) || r.status === 404 || r.status === 410) {
          // Não é um vídeo/áudio de verdade (página, bloqueio ou link quebrado): tira da lista
          c.dead = true;
          S.selected.delete(c.key);
          scheduleRender(150);
        } else {
          if (total) c.size = total;
          if (ct && !c.mime && !BT.isGenericMime(ct)) c.mime = ct;
          updateCard(c);
        }
      }
      ctl.abort();
    } catch { /* ok */ } finally { clearTimeout(t); }
  });
  if (S.sort === 'big') scheduleRender();
}

async function analyzeStreams() {
  const todo = S.items.filter(it => (it.kind === 'hls' || it.kind === 'dash') && !S.analyzed.has(it.key));
  todo.forEach(it => S.analyzed.add(it.key));
  await poolRun(todo, 3, async (it) => {
    try {
      const res = await fetch(it.url, { credentials: 'include' });
      const txt = await res.text();
      const c = cur(it.key) || it;
      if (it.kind === 'hls') {
        const pl = BTM.parseM3U8(txt, it.url);
        if (pl.master) {
          for (const v of pl.variants) S.hidden.add(v.uri);
          for (const m of pl.media) if (m.uri) S.hidden.add(m.uri);
          const best = BTM.pickBestVariant(pl);
          if (best) {
            c.quality = best.height || 0;
            if (best.width) { c.w = best.width; c.h = best.height; }
            c.label = best.height ? best.height + 'p' : Math.round(best.bandwidth / 1000) + ' kbps';
          }
          let drm = pl.drm;
          try {
            const p2 = BTM.parseM3U8(await (await fetch(best.uri, { credentials: 'include' })).text(), best.uri);
            c.duration = p2.duration; c.live = p2.live; drm = p2.drm;
          } catch { /* ok */ }
          c.drm = drm;
        } else {
          c.duration = pl.duration; c.live = pl.live; c.drm = pl.drm; c.label = c.label || 'HLS';
        }
      } else {
        const m = BTM.parseMpd(txt, it.url);
        const v = m.video[0];
        c.quality = (v && v.height) || 0;
        if (v && v.width) { c.w = v.width; c.h = v.height; }
        c.label = v && v.height ? v.height + 'p' : (m.audio.length ? 'áudio' : 'DASH');
        c.duration = m.duration; c.drm = m.drm; c.live = m.live;
      }
      updateCard(c);
    } catch {
      const c = cur(it.key);
      if (c) { c.err = true; updateCard(c); }
    }
  });
  if (todo.length) render();
}

/* =========================================================================
   Painel de downloads
   ========================================================================= */
function watchJobs() {
  chrome.storage.session.get('jobs').then(r => renderJobs(r.jobs || [])).catch(() => {});
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'session' && ch.jobs) renderJobs(ch.jobs.newValue || []); });
  setInterval(pollDownloads, 1000);
}
function openJobs(open) { $('#jobs').classList.toggle('open', open); }
function jobTab(kind) { return kind === 'hls' || kind === 'dash' ? 'stream' : (kind || 'image'); }
function statusLabel(j, pct) {
  switch (j.status) {
    case 'queued': return j.attempt > 1 ? `nova tentativa ${j.attempt}/3` : 'na fila';
    case 'running': return pct > 0 ? pct + '%' : 'baixando';
    case 'done': return 'concluído ✓';
    case 'error': return 'falhou';
    case 'canceled': return 'cancelado';
    default: return j.status;
  }
}
function jobRow(j) {
  const p = S.dlProgress.has(j.id) ? S.dlProgress.get(j.id) : (j.progress || 0);
  const pct = Math.round(p * 100);
  const note = j.status === 'error' ? j.error : (j.status === 'running' || j.status === 'queued') ? (j.note || '')
    : (j.status === 'done' ? (j.info || (j.size ? BT.formatBytes(j.size) : '')) : '');
  const indet = j.status === 'running' && !pct ? ' indet' : '';
  const acts = (j.status === 'running' || j.status === 'queued') ? `<button data-jact="cancel" title="Cancelar">${ICON.x}</button>`
    : (j.status === 'error' || j.status === 'canceled') ? `<button data-jact="retry" title="Tentar de novo">${ICON.retry}</button>` : '';
  return `<div class="job st-${esc(j.status)}${indet}" data-id="${esc(j.id)}">
    <div class="job-ic k-${jobTab(j.kind)}">${ICON[jobTab(j.kind)] || ICON.image}</div>
    <div class="job-main">
      <div class="job-top"><span class="job-name" title="${esc(j.name)}">${esc(j.name)}${j.label ? ' <span class="muted">' + esc(j.label) + '</span>' : ''}</span><span class="job-st">${statusLabel(j, pct)}</span></div>
      <div class="bar"><i style="width:${pct}%"></i></div>
      ${note ? `<div class="job-note${j.info && j.status === 'done' ? ' info' : ''}" title="${esc(note)}">${esc(note)}</div>` : ''}
    </div>
    <div class="job-acts">${acts}</div>
  </div>`;
}
function renderJobs(list) {
  S.jobs = list.slice().sort((a, b) => b.ts - a.ts);
  const act = S.jobs.filter(j => j.status === 'running' || j.status === 'queued').length;
  const ok = S.jobs.filter(j => j.status === 'done').length;
  const er = S.jobs.filter(j => j.status === 'error').length;
  $('#jobsCount').innerHTML = S.jobs.length
    ? `${act ? `<span class="c-run">${act} ativo(s)</span> · ` : ''}${ok} concluído(s)${er ? ` · <span class="c-err">${er} falha(s)</span>` : ''}`
    : 'nenhum';
  $('#jobsList').innerHTML = S.jobs.slice(0, 200).map(jobRow).join('') || '<div class="jobs-empty">Nenhum download ainda.</div>';
}
async function pollDownloads() {
  const running = S.jobs.filter(j => j.status === 'running' && j.downloadId != null);
  if (!running.length) return;
  for (const j of running) {
    try {
      const [d] = await chrome.downloads.search({ id: j.downloadId });
      if (!d) continue;
      const p = d.totalBytes > 0 ? d.bytesReceived / d.totalBytes : 0;
      S.dlProgress.set(j.id, p);
      const row = document.querySelector(`.job[data-id="${CSS.escape(j.id)}"]`);
      if (row) {
        const pct = Math.round(p * 100);
        row.querySelector('.bar i').style.width = pct + '%';
        row.querySelector('.job-st').textContent = statusLabel(j, pct);
        row.classList.toggle('indet', !pct);
        let noteEl = row.querySelector('.job-note');
        const txt = BT.formatBytes(d.bytesReceived) + (d.totalBytes > 0 ? ' / ' + BT.formatBytes(d.totalBytes) : '');
        if (!noteEl) { noteEl = document.createElement('div'); noteEl.className = 'job-note'; row.querySelector('.job-main').appendChild(noteEl); }
        noteEl.textContent = txt;
      }
    } catch { /* ok */ }
  }
}

/* =========================================================================
   Utilidades de interface
   ========================================================================= */
function setBusy(on, text, stoppable) {
  $('#status').hidden = !on;
  if (text) $('#statusText').textContent = text;
  $('#statusStop').hidden = !stoppable;
  if (on) $('#empty').hidden = true;
}
let toastTimer = null;
function toast(msg, isErr) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('err', !!isErr);
  t.hidden = false;
  t.style.animation = 'none';
  void t.offsetWidth;
  t.style.animation = '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3800);
}
