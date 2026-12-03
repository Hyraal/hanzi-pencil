(() => {
'use strict';

const DAY = 86400000;
const INTERVALS = [0, 1, 2, 4, 8, 16, 32, 64]; // giorni per box
const LEARNED_BOX = 3;
const STORE_KEY = 'hanzi-srs-v1';
const OPT_KEY = 'hanzi-opts-v1';
const REVIEW_CAP = 40;
const LOG_KEY = 'hanzi-log-v1';  // { 'AAAA-MM-GG': { t: secondi, n: scritture, nw: nuovi } }
const ITEM_CAP = 120;            // al massimo 2 minuti contati per carattere/parola
const SENT_KEY = 'hanzi-sent-v1'; // { frase: ultima volta scritta (ms) }
const SENT_SESSION = 5;

let CHARS = [], WORDS = [], SENTS = [], BYCHAR = {}, STROKES = {}, CATS = [];
let sentLog = {};
let srs = {};                // { char: {b, d, n, e} }
let opts = { pencil: null, sawStylus: false, perSession: 8, mode: 'chars', goalNew: 5, hidePy: false }; // pencil null = automatico
// caratteri e parole condividono lo stesso srs: le chiavi non si sovrappongono (le parole hanno 2+ caratteri)
const isWords = () => opts.mode === 'words';
const isSents = () => opts.mode === 'sents';
const items = () => isWords() ? WORDS : CHARS;

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

// ---------- storage ----------
function load(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(srs)); localStorage.setItem(OPT_KEY, JSON.stringify(opts)); localStorage.setItem(SENT_KEY, JSON.stringify(sentLog)); } catch {}
}

// ---------- registro di studio (tempo e scritture per giorno) ----------
let log = {};
const dayKey = (ms = Date.now()) => { const d = new Date(ms - 4 * 3600e3); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function logAdd(field, v = 1) {
  const e = log[dayKey()] || (log[dayKey()] = { t: 0, n: 0, nw: 0 });
  e[field] = (e[field] || 0) + v;
  try { localStorage.setItem(LOG_KEY, JSON.stringify(log)); } catch {}
}
// il tempo scorre solo con un esercizio aperto e l'app in primo piano
let tickAt = null, itemTime = 0;
function tickStart() { tickAt = Date.now(); }
function tick() {
  if (tickAt === null) return;
  const s = Math.min((Date.now() - tickAt) / 1000, ITEM_CAP - itemTime);
  if (s > 0) { itemTime += s; logAdd('t', Math.round(s * 10) / 10); }
  tickAt = Date.now();
}
function tickStop() { tick(); tickAt = null; }
setInterval(tick, 15000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) tickStop();
  else if (($('#practice').classList.contains('active') && cur && !cur.done) || $('#errors').classList.contains('active')) tickStart();
});

// ---------- SRS ----------
const endOfToday = () => { const d = new Date(); d.setHours(23, 59, 59, 999); return d.getTime(); };
const startOfDay = (ms) => { const d = new Date(ms); d.setHours(4, 0, 0, 0); return d.getTime(); };

function grade(c, mistakes, revealed) {
  const s = srs[c] || { b: 0, d: 0, n: 0, e: 0 };
  s.n++; s.e += mistakes;
  const wasLearned = s.b >= LEARNED_BOX;
  let q;
  if (revealed || mistakes > 3) { q = 'fail'; s.b = 1; }
  else if (mistakes === 0) { q = 'good'; s.b = Math.min(s.b + 1, INTERVALS.length - 1); }
  else { q = 'ok'; s.b = Math.max(s.b, 1); }
  const days = q === 'good' ? INTERVALS[s.b] : 1;
  s.d = startOfDay(Date.now() + days * DAY);
  // ultimi 5 esiti (0 perfetto, 1 con errori, 2 da riscrivere) e ricadute su caratteri già imparati
  s.h = [...(s.h || []), { good: 0, ok: 1, fail: 2 }[q]].slice(-5);
  s.relapse = q === 'fail' && wasLearned;
  if (s.relapse) s.r = (s.r || 0) + 1;
  srs[c] = s; save();
  return q;
}
const status = c => { const s = srs[c]; return !s ? 0 : s.b >= LEARNED_BOX ? 2 : 1; };
const dueList = () => items().filter(x => srs[x.c] && srs[x.c].d <= endOfToday())
  .sort((a, b) => srs[a.c].d - srs[b.c].d).map(x => x.c);

const dueAll = () => CHARS.concat(WORDS).filter(x => srs[x.c] && srs[x.c].d <= endOfToday()).length;

// ---------- obiettivo del giorno: N nuovi + nessun ripasso in scadenza ----------
function checkGoal() { // true se raggiunto proprio adesso
  const e = log[dayKey()];
  if (!e || e.g || (e.nw || 0) < opts.goalNew || dueAll()) return false;
  e.g = 1; try { localStorage.setItem(LOG_KEY, JSON.stringify(log)); } catch {}
  return true;
}

// ---------- frasi: solo quelle fatte di caratteri già studiati ----------
const HANS = /[\u4e00-\u9fff]/g;
function readySents() {
  const known = new Set(Object.keys(srs).flatMap(k => [...k]));
  return SENTS.filter(x => x.l === tab && [...x.c].every(ch => known.has(ch) && STROKES[ch]));
}
// prima le frasi mai scritte (in ordine casuale), poi quelle scritte da più tempo
const pickSents = n => shuffle(readySents()).sort((a, b) => (sentLog[a.c] || 0) - (sentLog[b.c] || 0)).slice(0, n).map(x => x.c);

// ---------- home: il quaderno ----------
let tab = 1;
// sbagliato di recente: un "da riscrivere" o due esiti con errori negli ultimi 3 ripassi
// (per i dati vecchi senza storico resta la regola sulla media degli errori)
const isHard = s => s.h ? (() => { const last = s.h.slice(-3); return last.includes(2) || last.filter(v => v > 0).length >= 2; })()
  : s.n >= 2 && s.e / s.n >= 1.5;
const hardSet = () => new Set(Object.entries(srs).filter(([, s]) => isHard(s)).map(([c]) => c));
const hardList = () => items().filter(x => srs[x.c] && isHard(srs[x.c])).map(x => x.c);

// ---------- ricerca: hanzi, pinyin (con o senza toni, anche zhun3) o italiano ----------
const plain = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/ü|v/g, 'u').replace(/[\s'’·0-9-]/g, '');
const HAN = /[\u4e00-\u9fff]/;
function search(q) {
  q = q.trim(); if (!q) return [];
  const han = HAN.test(q), pq = plain(q), lq = q.toLowerCase();
  const toned = /[\u0300\u0301\u0304\u030c]/.test(q.normalize('NFD')); // solo i 4 toni, non la dieresi di ü
  const hits = [];
  for (const x of CHARS.concat(WORDS)) {
    let score = 0;
    if (han) { if (x.c === q) score = 100; else if (x.c.includes(q)) score = 60 - x.c.length; }
    else {
      const px = plain(x.p);
      if (toned && !x.p.normalize('NFC').toLowerCase().replace(/\s/g, '').includes(q.normalize('NFC').toLowerCase().replace(/\s/g, ''))) score = 0;
      else if (px === pq) score = 90; else if (pq && px.startsWith(pq)) score = 70; else if (pq.length >= 2 && px.includes(pq)) score = 40;
      if (!score && lq.length >= 3) {
        const words = x.m.toLowerCase().split(/[^a-zàèéìòù']+/);
        if (words.includes(lq)) score = 50; else if (x.m.toLowerCase().includes(lq)) score = 30;
      }
    }
    if (score) hits.push([score - [...x.c].length * 0.1 - (x.l - 1) * 0.05, x]);
  }
  return hits.sort((a, b) => b[0] - a[0]).slice(0, 120).map(h => h[1]);
}

function renderHome() {
  const due = isSents() ? 0 : dueList().length;
  $('#fieldDue').textContent = dueAll();
  checkGoal();
  const today = log[dayKey()] || {};
  $('#fieldGoal').textContent = today.g ? '完成' : `${Math.min(today.nw || 0, opts.goalNew)}/${opts.goalNew}`;
  $('#fieldGoal').classList.toggle('reached', !!today.g);
  $('#btnStats').textContent = fmtMin((log[dayKey()] || {}).t || 0);
  $('#fieldLevel').textContent = 'HSK ' + tab;
  $$('[data-mode]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.mode === opts.mode)));
  const W = isWords(), f = W ? 'e' : 'i';
  $$('[data-tab]').forEach(b => b.setAttribute('aria-selected', String(+b.dataset.tab === tab)));
  $('#btnReview').hidden = isSents();
  $('#btnReview').disabled = due === 0;
  $('#btnReview').textContent = due ? `Ripassa ${due}` : 'Niente da ripassare';
  const nh = CHARS.concat(WORDS).filter(x => srs[x.c] && isHard(srs[x.c])).length;
  $('#btnHard').hidden = nh === 0;
  $('#btnHard').textContent = `Sbagliati ${nh}`;

  if (isSents()) return renderSents();
  const list = items().filter(x => x.l === tab);
  const seen = list.filter(x => srs[x.c]).length;
  const learned = list.filter(x => status(x.c) === 2).length;
  const left = list.length - seen;
  $('#tally').innerHTML = `<b>${learned}</b>/${list.length} imparat${f}` + (seen - learned ? ` · ${seen - learned} in studio` : '');
  $('#btnLearn').disabled = left === 0;
  $('#btnLearn').textContent = left ? `Impara ${Math.min(opts.perSession, left)} nuov${f}` : 'Livello completato';

  const q = $('#search').value.trim(), found = q ? search(q) : null;
  if (found) $('#tally').innerHTML = found.length ? `<b>${found.length}</b> risultat${found.length === 1 ? 'o' : 'i'}` : 'Nessun risultato';
  const hard = hardSet();
  const sheet = $('#sheet'); sheet.innerHTML = ''; sheet.classList.remove('sents'); sheet.classList.toggle('words', W || !!found); sheet.classList.toggle('found', !!found);
  const frag = document.createDocumentFragment();
  let lastK = null;
  for (const x of found || list) {
    if (!found && x.k !== lastK) { // titolo della categoria
      lastK = x.k;
      const inCat = list.filter(y => y.k === x.k), h = document.createElement('h3');
      h.className = 'cat';
      h.innerHTML = `${(CATS.find(c => c[0] === x.k) || [, x.k])[1]} <span>${inCat.filter(y => status(y.c) === 2).length}/${inCat.length}</span>`;
      frag.append(h);
    }
    const b = document.createElement('button');
    b.className = 'cell s' + status(x.c) + (hard.has(x.c) ? ' hard' : '') + (W || found ? ' wd' : '') + (x.w ? ' wr' : '');
    const h = document.createElement('span'), py = document.createElement('span');
    h.className = 'h'; h.textContent = x.c; py.className = 'py'; py.textContent = x.p;
    b.append(h, py);
    if (found) { const m = document.createElement('span'); m.className = 'm'; m.textContent = `HSK${x.l} · ${x.m}`; b.append(m); }
    b.setAttribute('aria-label', `${x.c} ${x.p}, ${x.m}`);
    b.onclick = () => startSession([x.c], 'single');
    frag.append(b);
  }
  sheet.append(frag);
  fillRows();
  $('#optPencil').checked = stylusOnly();
  // su un telefono senza Pencil l'opzione non serve
  $('#optPencil').closest('label').hidden = !opts.sawStylus && opts.pencil === null && matchMedia('(max-width: 700px)').matches;
  $('#optNew').value = String(opts.perSession);
  $('#optGoal').value = String(opts.goalNew);
}
function renderSents() {
  const ready = readySents(), q = $('#search').value.trim().toLowerCase();
  const shown = q ? ready.filter(x => x.z.includes(q) || x.m.toLowerCase().includes(q)) : ready;
  $('#tally').innerHTML = `<b>${shown.length}</b> fras${shown.length === 1 ? 'e' : 'i'}`;
  $('#btnLearn').disabled = !ready.length;
  $('#btnLearn').textContent = ready.length ? `Scrivi ${Math.min(SENT_SESSION, ready.length)} frasi` : 'Nessuna frase pronta';
  const sheet = $('#sheet'); sheet.innerHTML = ''; sheet.classList.remove('words', 'found'); sheet.classList.add('sents');
  const frag = document.createDocumentFragment();
  for (const x of shown) {
    const b = document.createElement('button'); b.className = 'sn' + (sentLog[x.c] ? ' did' : '');
    const h = document.createElement('span'), m = document.createElement('span');
    h.className = 'h'; h.textContent = x.z; m.className = 'm'; m.textContent = x.m;
    b.append(h, m); b.onclick = () => startSession([x.c], 'sent');
    frag.append(b);
  }
  sheet.append(frag);
  $('#optPencil').checked = stylusOnly();
  $('#optNew').value = String(opts.perSession);
  $('#optGoal').value = String(opts.goalNew);
}

function show(id) {
  $$('.screen').forEach(s => s.classList.toggle('active', s.id === id));
  window.scrollTo(0, 0);
  if (id === 'home') { fillRows(); tickStop(); }
}
// completa l'ultima riga di ogni categoria con caselle vuote, così la griglia resta chiusa
function fillRows() {
  const sheet = $('#sheet');
  sheet.querySelectorAll('.blank').forEach(b => b.remove());
  const cols = getComputedStyle(sheet).gridTemplateColumns.split(' ').filter(Boolean).length;
  if (!sheet.offsetParent || cols < 2 || sheet.classList.contains('sents')) return; // pagina non visibile: si rifà quando torna visibile
  const W = sheet.classList.contains('words');
  const blank = () => { const b = document.createElement('span'); b.className = 'cell blank' + (W ? ' wd' : ''); b.innerHTML = '<span class="h"></span><span class="py">&nbsp;</span>'; return b; };
  let run = 0;
  const flush = before => { const miss = run % cols ? cols - run % cols : 0; for (let i = 0; i < miss; i++) sheet.insertBefore(blank(), before); run = 0; };
  for (const el of [...sheet.children]) {
    if (el.classList.contains('cat')) flush(el); else run++;
  }
  flush(null);
}

// ---------- session ----------
let queue = [], qIndex = 0, total = 0, writer = null, cur = null, results = {};

function startSession(chars, kind) {
  queue = [];
  if (kind === 'review' || kind === 'sent') chars.forEach(c => queue.push({ c, stage: 'recall' }));
  else chars.forEach(c => queue.push({ c, stage: srs[c] ? 'recall' : 'trace' })); // 'trace' = nuovo: prima l'animazione
  total = queue.length; qIndex = 0; results = { good: 0, ok: 0, fail: 0, relapses: [], goal: false };
  $('#practice').classList.toggle('sent', kind === 'sent');
  show('practice');
  nextItem();
}

function nextItem() {
  tickStop(); itemTime = 0;
  if (qIndex >= queue.length) return finish();
  cur = { ...queue[qIndex++], k: 0, mistakes: 0, revealed: false, done: false };
  $('#sessBar').style.width = ((qIndex - 1) / total * 100) + '%';
  $('#sessCount').textContent = `${Math.min(qIndex, total)} / ${total}`;
  renderItem();
  tickStart();
}

const curChar = () => [...cur.c][cur.k];
const multi = () => [...cur.c].length > 1;

// caratteri e parole: per ogni carattere 4 caselle 2x2 = ricalco (controllo), a memoria (controllo), 2 libere
// frasi: una griglia per carattere, affiancate, ciascuna con controllo
const MI = '<svg class="mi" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><line x1="0" y1="50" x2="100" y2="50"/><line x1="50" y1="0" x2="50" y2="100"/><line x1="0" y1="0" x2="100" y2="100"/><line x1="100" y1="0" x2="0" y2="100"/></svg>';
const FREE = [2, 3]; // indici delle caselle libere nella griglia 2x2
let boards = [];
function boardSize(n) {
  if ($('#practice').classList.contains('sent')) { // frasi: caselle da 120-180 px che vanno a capo
    const w = $('.practice-body').clientWidth, max = Math.min(n, Math.max(1, Math.floor(w / (w < 700 ? 110 : 130)))); // telefono: 3 per riga
    const cols = Math.ceil(n / Math.ceil(n / max)); // righe bilanciate: 9 = 5+4, non 8+1
    const s = Math.floor(Math.min(180, w / cols));
    $('#boards').style.maxWidth = s * cols + 2 + 'px';
    return s;
  }
  $('#boards').style.maxWidth = '';
  const phone = matchMedia('(max-width: 700px)').matches;
  const stacked = matchMedia('(orientation: portrait), (max-width: 820px)').matches;
  const bodyW = $('.practice-body').clientWidth;
  const maxH = phone ? innerHeight * 0.62 : stacked ? innerHeight * 0.5 : innerHeight - 190; // due righe di caselle
  const avail = phone ? innerWidth - 24 : stacked ? Math.min(bodyW, 640) : bodyW - 480; // 440 margine + 40 spazio
  return Math.floor(Math.min(320, maxH / 2, avail / 2));
}
function buildBoards() {
  const box = $('#boards'), sent = !!BYCHAR[cur.c].s, n = sent ? [...cur.c].length : 4, s = boardSize(sent ? n : 2);
  box.classList.toggle('grid', !sent);
  box.querySelectorAll('.board').forEach(b => b.remove());
  boards = Array.from({ length: n }, (_, i) => {
    const b = document.createElement('div');
    b.className = 'board' + (!sent && FREE.includes(i) ? ' free' : ''); b.style.width = b.style.height = s + 'px';
    b.innerHTML = MI + '<div class="writer"></div>';
    if (!sent && FREE.includes(i)) {
      const svg = document.createElementNS(SVGNS, 'svg');
      svg.setAttribute('class', 'inkl'); svg.setAttribute('viewBox', '0 0 100 100'); b.append(svg);
    }
    box.insertBefore(b, $('#stamp'));
    return b;
  });
  $('#order').style.maxWidth = Math.min(Math.max(s * (sent ? n : 2), 320), $('.practice-body').clientWidth) + 'px';
}
const activeIdx = () => cur.grid ? (cur.ph === 'A' ? 0 : cur.ph === 'B' ? 1 : -1) : cur.k;
function markBoards() { const a = activeIdx(); boards.forEach((b, i) => b.classList.toggle('now', boards.length > 1 && !cur.done && i === a)); }
function showWritten(i, ch = [...cur.c][i]) { // carattere già scritto (serve dopo un ridimensionamento)
  const b = boards[i], s = b.clientWidth;
  HanziWriter.create(b.querySelector('.writer'), ch, {
    width: s, height: s, padding: Math.round(s * 0.06), strokeColor: css('--ink'), radicalColor: null,
    charDataLoader: (ch, onLoad, onErr) => STROKES[ch] ? onLoad(STROKES[ch]) : onErr(new Error('no data ' + ch)),
  });
}

function css(v) { return getComputedStyle(document.documentElement).getPropertyValue(v).trim(); }

function makeWriter(c, outline, i = cur.k) {
  const b = boards[i], el = b.querySelector('.writer'); el.innerHTML = ''; el.dataset.c = c;
  const size = b.clientWidth;
  writer = HanziWriter.create(el, c, {
    width: size, height: size, padding: Math.round(size * 0.06),
    showCharacter: false, showOutline: outline,
    strokeColor: css('--ink'), outlineColor: css('--trace'), radicalColor: null,
    highlightColor: css('--red'), drawingColor: css('--ink'),
    drawingWidth: Math.max(10, size / 28), strokeAnimationSpeed: 1.2, delayBetweenStrokes: 180,
    showHintAfterMisses: 3, highlightOnComplete: true,
    charDataLoader: (ch, onLoad, onErr) => STROKES[ch] ? onLoad(STROKES[ch]) : onErr(new Error('no data ' + ch)),
  });
}

const SVGNS = 'http://www.w3.org/2000/svg';
function renderOrder(c, visible) {
  const box = $('#order'); box.innerHTML = ''; box.hidden = !visible;
  if (!visible) return;
  const strokes = STROKES[c].strokes;
  strokes.forEach((_, k) => {
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('viewBox', '-70 -70 1164 1164');
    const g = document.createElementNS(SVGNS, 'g');
    g.setAttribute('transform', 'translate(0,900) scale(1,-1)');
    for (let i = 0; i <= k; i++) {
      const p = document.createElementNS(SVGNS, 'path');
      p.setAttribute('d', strokes[i]); if (i === k) p.setAttribute('class', 'last');
      g.append(p);
    }
    svg.append(g); box.append(svg);
  });
  markOrder(0);
}
function markOrder(i) { $$('#order svg').forEach((s, k) => s.classList.toggle('now', k === i)); }

function stamp(ch) {
  const el = $('#stamp');
  el.classList.remove('on'); el.textContent = ch; el.classList.toggle('small', ch.length > 1);
  void el.offsetWidth; if (ch) el.classList.add('on');
}

// casella con controllo: ricalco (A, o frase con aiuto) o a memoria (B, frase)
const tracing = () => cur.grid ? cur.ph === 'A' : false;
function startQuiz() {
  const isTrace = tracing();
  writer.quiz({
    showHintAfterMisses: isTrace ? 1 : 3,
    leniency: isTrace ? 1.8 : 1.5, // tolleranza su posizione e dimensione del tratto (l'ordine resta controllato)
    onMistake: () => { if (!isTrace) cur.mistakes++; fb(isTrace ? 'Segui il tratto rosso' : `Sbagliato (${cur.mistakes})`, 'bad'); },
    onCorrectStroke: (d) => { markOrder(d.strokeNum + 1); fb('', ''); },
    onComplete: () => charDone(),
  });
}
function charDone() {
  if (cur.charDone) return; cur.charDone = true;
  if (cur.grid && cur.ph === 'A') { // ricalco fatto: si passa alla casella a memoria
    cur.ph = 'B'; fb('', '');
    setTimeout(() => { if ($('#practice').classList.contains('active') && cur.ph === 'B') startPhase(); }, 250);
    return;
  }
  if (cur.grid) { // a memoria fatto: restano le caselle libere
    cur.ph = 'free'; markBoards(); renderOrder(curChar(), false);
    if (cur.k < [...cur.c].length - 1) { fb('', ''); $('#btnReveal').hidden = true; $('#btnNext').hidden = false; return; }
    return complete();
  }
  if (cur.k < [...cur.c].length - 1 && !cur.done) {
    cur.k++; markBoards(); fb('', '');
    setTimeout(() => { if ($('#practice').classList.contains('active') && !cur.done) renderChar(); }, 250);
  } else complete();
}

function renderItem() {
  const x = BYCHAR[cur.c];
  cur.grid = !x.s;
  $('#stage').textContent = x.s ? 'Frase' : cur.stage === 'trace' ? 'Nuovo' : cur.retry ? 'Secondo tentativo' : (srs[cur.c] && queue.every(q => q.stage === 'recall') ? 'Ripasso' : 'A memoria');
  $('#pinyin').textContent = x.p;
  $('#meaning').textContent = x.m;
  $('#btnPy').hidden = !x.s; $('#sayWord').classList.toggle('veiled', !!x.s && opts.hidePy);
  $('.example').hidden = !!x.s;
  if (!x.s) {
    $('#exZh').textContent = x.ez.split(x.c).join('〇'.repeat([...x.c].length));
    $('#exPy').textContent = x.ep;
    $('#exIt').textContent = x.ei;
  }
  $('#btnNext').hidden = true;
  $('#btnCheck').hidden = !cur.grid;
  $('#btnReveal').hidden = false;
  $('#btnReveal').textContent = 'Aiuto';
  fb('', '');
  stamp('');
  if (cur.grid) { cur.ph = 'A'; cur.anim = cur.stage === 'trace'; }
  renderChar();
}

function renderChar() {
  cur.help = (cur.help || 0) + 1; // annulla un aiuto ancora in corso sul carattere precedente
  buildBoards();
  if (cur.grid) {
    if (multi()) $('#stage').textContent = $('#stage').textContent.replace(/ · \d+\/\d+$/, '') + ` · ${cur.k + 1}/${[...cur.c].length}`;
    if (!(cur.ink && cur.ink.k === cur.k)) { cur.ink = Object.assign([[], []], { k: cur.k }); cur.checked = false; }
    FREE.forEach((bi, j) => { cur.ink[j].forEach(st => inkPath(boards[bi].querySelector('.inkl'), st)); if (cur.checked) overlay('ans', bi); });
    return startPhase();
  }
  for (let i = 0; i < cur.k; i++) showWritten(i);
  cur.charDone = false;
  markBoards();
  renderOrder(curChar(), false);
  makeWriter(curChar(), false);
  startQuiz();
}
// griglia: prepara le caselle A e B secondo la fase raggiunta
function startPhase() {
  const c = curChar();
  cur.charDone = false; markBoards();
  if (cur.ph !== 'A') showWritten(0, c);
  if (cur.ph === 'free') { showWritten(1, c); renderOrder(c, false); $('#btnReveal').hidden = true; return; }
  $('#btnReveal').hidden = cur.ph === 'A';
  renderOrder(c, cur.ph === 'A');
  makeWriter(c, cur.ph === 'A', cur.ph === 'A' ? 0 : 1);
  if (cur.ph === 'A' && cur.anim) { cur.anim = false; writer.animateCharacter({ onComplete: () => { writer.hideCharacter({ duration: 200 }); startQuiz(); } }); }
  else startQuiz();
}

// ---------- caselle libere: inchiostro senza controllo, Verifica sovrappone il carattere giusto ----------
function overlay(cls, i) { boards[i].insertAdjacentHTML('beforeend', charSvg(curChar(), cls)); }
const inkD = st => st.length === 1 ? `M${st[0][0]} ${st[0][1]}l0 0`
  : 'M' + st[0].join(' ') + st.slice(1).map((p, k) => { const q = st[k]; return `Q${q[0]} ${q[1]} ${(q[0] + p[0]) / 2} ${(q[1] + p[1]) / 2}`; }).join('') + 'L' + st[st.length - 1].join(' ');
function inkPath(svg, st) {
  const p = document.createElementNS(SVGNS, 'path'); p.setAttribute('d', inkD(st)); svg.append(p); return p;
}
let inkAct = null; // { i, st, path, id }
const boardAt = (x, y) => boards.findIndex(b => { const r = b.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; });
function inkPt(i, x, y) {
  const r = boards[i].getBoundingClientRect();
  return [Math.round((x - r.left) / r.width * 1000) / 10, Math.round((y - r.top) / r.height * 1000) / 10];
}
function inkStart(x, y, id) {
  if (!cur || !cur.grid || inkAct) return false;
  const i = boardAt(x, y), j = FREE.indexOf(i);
  if (j < 0) return false;
  if (cur.checked) { cur.checked = false; boards.forEach(b => b.querySelectorAll('.cs.ans').forEach(e => e.remove())); } // si riscrive: via il confronto
  const st = [inkPt(i, x, y)]; cur.ink[j].push(st);
  inkAct = { i, st, id, path: inkPath(boards[i].querySelector('.inkl'), st) };
  return true;
}
function inkMove(x, y) {
  if (!inkAct) return;
  const p = inkPt(inkAct.i, x, y), l = inkAct.st[inkAct.st.length - 1];
  if (Math.hypot(p[0] - l[0], p[1] - l[1]) < 0.6) return;
  inkAct.st.push(p); inkAct.path.setAttribute('d', inkD(inkAct.st));
}
function inkEnd() { inkAct = null; }
function clearFree() {
  cur.ink = Object.assign([[], []], { k: cur.k }); cur.checked = false; inkAct = null;
  FREE.forEach(i => { boards[i].querySelector('.inkl').innerHTML = ''; boards[i].querySelectorAll('.cs').forEach(e => e.remove()); });
}
function check() {
  if (!cur.grid) return;
  cur.checked = !cur.checked; // secondo tocco: toglie il confronto
  FREE.forEach(i => { boards[i].querySelectorAll('.cs.ans').forEach(e => e.remove()); if (cur.checked) overlay('ans', i); });
}

function complete() {
  if (cur.done) return; cur.done = true;
  tick(); logAdd('n');
  if (cur.graded) { fb('', ''); $('#btnNext').hidden = false; markBoards(); return; }
  cur.graded = true;
  if (cur.stage === 'trace') logAdd('nw');
  const x = BYCHAR[cur.c];
  if (!x.s) $('#exZh').textContent = x.ez;
  if (x.s) { // frase: solo pratica, niente SRS
    const q = cur.revealed || cur.mistakes > 3 ? 'fail' : cur.mistakes ? 'ok' : 'good';
    results[q]++; sentLog[cur.c] = Date.now(); save();
    stamp({ good: '优', ok: '良', fail: '再写' }[q]);
    fb(q === 'ok' ? (cur.mistakes === 1 ? '1 errore' : `${cur.mistakes} errori`) : '', q === 'fail' ? 'bad' : 'ok');
  } else if (cur.retry) {
    // secondo tentativo nella stessa sessione: solo pratica, il ripasso resta fissato a domani
    const ok = cur.mistakes === 0 && !cur.revealed; stamp(ok ? '好' : '再写');
    fb('', '');
  } else {
    const q = grade(cur.c, cur.mistakes, cur.revealed);
    results[q]++;
    if (srs[cur.c].relapse) results.relapses.push(cur.c);
    stamp({ good: '优', ok: '良', fail: '再写' }[q]);
    const msg = { good: '', ok: cur.mistakes === 1 ? '1 errore' : `${cur.mistakes} errori`,
      fail: srs[cur.c].relapse ? 'Ricaduta' : '' }[q];
    fb(msg, q === 'fail' ? 'bad' : 'ok');
    if (q === 'fail') { queue.push({ c: cur.c, stage: 'recall', retry: true }); total++; }
  }
  markBoards();
  if ($('#order').hidden && !multi()) renderOrder(curChar(), true);
  markOrder(-1);
  $('#btnReveal').hidden = true;
  $('#btnNext').hidden = false;
}

function finish() {
  tickStop();
  results.goal = checkGoal();
  renderHome();
  const n = results.good + results.ok + results.fail;
  $('#doneTitle').textContent = n ? 'Sessione finita' : 'Sessione interrotta';
  $('#doneStamp').textContent = !n ? '停' : results.fail === 0 && results.ok === 0 ? '优' : results.fail === 0 ? '良' : '好';
  $('#doneText').textContent = n
    ? `优 ${results.good} · 良 ${results.ok} · 再写 ${results.fail}` : '';
  if (results.goal) { $('#doneStamp').textContent = '完成'; $('#doneTitle').textContent = 'Obiettivo di oggi'; }
  $('#doneStamp').classList.toggle('small', results.goal);
  if (results.relapses.length) $('#doneText').textContent += ` · ricadute: ${results.relapses.join(' ')}`;
  show('done');
}

// ---------- 错字本: per ogni sbagliato modello, 3 ricalchi e caselle a mano libera ----------
const TZ = '<svg class="tzg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><line x1="0" y1="50" x2="100" y2="50"/><line x1="50" y1="0" x2="50" y2="100"/></svg>';
const TRACE_N = 3, FREE_N = 6, CLEAN_NEEDED = 3;
const clean = {}; // { voce: [scritture pulite a mano libera per ogni carattere] }
function charSvg(ch, cls) {
  const st = STROKES[ch]; if (!st) return '';
  return `<svg class="cs ${cls}" viewBox="-60 -60 1144 1144" aria-hidden="true"><g transform="translate(0,900) scale(1,-1)">${st.strokes.map(d => `<path d="${d}"/>`).join('')}</g></svg>`;
}
function errCols() { return Math.max(4, Math.min(8, Math.floor($('#errPage').clientWidth / 120))); } // caselle da ~120 px: piu' piccole la Pencil non e' precisa
function renderErrors() {
  const page = $('#errPage'), list = CHARS.concat(WORDS).filter(x => srs[x.c] && isHard(srs[x.c]));
  $('#errCount').textContent = list.length || '';
  page.innerHTML = '';
  if (!list.length) { page.innerHTML = '<p class="small">Nessun errore da ripassare.</p>'; return; }
  const cols = errCols();
  const box = (cls, ch, inner, data = {}) => {
    const b = document.createElement('div'); b.className = 'tz ' + cls; b.innerHTML = TZ + inner + '<div class="w"></div>';
    Object.assign(b.dataset, { ch, ...data }); return b;
  };
  for (const x of list) {
    const sec = document.createElement('section'); sec.className = 'eitem' + (clean[x.c] && clean[x.c].every(n => n >= CLEAN_NEEDED) ? ' cleared' : '');
    sec.dataset.item = x.c;
    sec.innerHTML = `<h3 class="eh"><span class="ehz">${x.c}</span><span class="epy">${x.p}</span><span class="em">${x.m}</span></h3>`;
    [...x.c].forEach((ch, i) => {
      if (x.c.length > 1 && BYCHAR[ch]) sec.insertAdjacentHTML('beforeend', `<p class="rpy">${BYCHAR[ch].p}</p>`);
      const row = document.createElement('div'); row.className = 'tzrow'; row.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
      row.append(box('model', ch, charSvg(ch, 'm')));
      for (let k = 0; k < TRACE_N; k++) row.append(box('trace', ch, charSvg(ch, 't'), { item: x.c, i }));
      const tot = Math.ceil((1 + TRACE_N + FREE_N) / cols) * cols; // righe sempre piene
      for (let k = 1 + TRACE_N; k < tot; k++) row.append(box('free', ch, '', { item: x.c, i }));
      sec.append(row);
    });
    page.append(sec);
  }
}
// crea il quiz della casella solo quando la tocchi (molte caselle = troppe istanze da tenere aperte)
function boxWriter(b) {
  if (b.quizP) return b.quizP;
  const trace = b.classList.contains('trace'), size = b.clientWidth, el = b.querySelector('.w');
  let mistakes = 0;
  const w = HanziWriter.create(el, b.dataset.ch, {
    width: size, height: size, padding: Math.round(size * 0.06), showCharacter: false, showOutline: trace,
    strokeColor: css('--ink'), outlineColor: css('--trace'), radicalColor: null, highlightColor: css('--red'), drawingColor: css('--ink'),
    drawingWidth: Math.max(6, size / 18), showHintAfterMisses: trace ? 1 : 3, highlightOnComplete: false,
    charDataLoader: (ch, onLoad, onErr) => STROKES[ch] ? onLoad(STROKES[ch]) : onErr(new Error('no data ' + ch)),
  });
  b.quizP = w.quiz({
    leniency: trace ? 1.8 : 1.6,
    onMistake: () => { mistakes++; },
    onComplete: () => {
      b.dataset.done = '1'; b.classList.add(mistakes ? 'bad' : 'ok');
      tick(); itemTime = 0; logAdd('n');
      const item = b.dataset.item;
      if (b.classList.contains('free') && !mistakes && item) {
        const c = clean[item] || (clean[item] = [...item].map(() => 0));
        c[+b.dataset.i]++;
        if (c.every(n => n >= CLEAN_NEEDED)) {
          const s = srs[item]; s.h = [...(s.h || []), 0, 0, 0].slice(-5); save(); // non più "sbagliato di recente"
          const sec = b.closest('.eitem'); sec.classList.add('cleared');
          $('#errCount').textContent = CHARS.concat(WORDS).filter(x => srs[x.c] && isHard(srs[x.c])).length || '';
        }
      }
    },
  }).then(() => { if (trace) { const cs = b.querySelector('.cs'); if (cs) cs.remove(); } return el.querySelector('svg'); });
  return b.quizP;
}
let eAct = null;
const fireXY = (type, x, y, target) => target.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true, buttons: 1 }));
function onErrTouch(e) {
  // il tocco originale non deve arrivare a Hanzi Writer: riceve solo la copia mouse (altrimenti ogni tratto arriva due volte)
  if (e.target.closest && e.target.closest('.tz')) e.stopPropagation();
  if (e.type === 'touchstart') {
    if (eAct) { e.preventDefault(); return; }               // palmo mentre si scrive
    const t = pickTouch(e.changedTouches); if (!t) return;   // dito in modalità Pencil: scorre la pagina
    const b = document.elementFromPoint(t.clientX, t.clientY)?.closest('.tz.trace, .tz.free');
    if (!b || b.dataset.done) return;                        // fuori dalle caselle: scorre
    e.preventDefault();
    const a = eAct = { id: t.identifier, svg: null, queue: [['mousedown', t.clientX, t.clientY]], ended: false };
    boxWriter(b).then(svg => {
      a.svg = svg;
      for (const [type, x, y] of a.queue) fireXY(type, x, y, type === 'mouseup' ? document : svg);
      if (a.ended && eAct === a) eAct = null;
    });
  } else {
    if (!eAct) return;
    const t = [...e.changedTouches].find(t => t.identifier === eAct.id); if (!t) return;
    e.preventDefault();
    const type = e.type === 'touchmove' ? 'mousemove' : 'mouseup';
    if (eAct.svg) fireXY(type, t.clientX, t.clientY, type === 'mouseup' ? document : eAct.svg); else eAct.queue.push([type, t.clientX, t.clientY]);
    if (type === 'mouseup') { if (eAct.svg) eAct = null; else eAct.ended = true; }
  }
}
['touchstart', 'touchmove', 'touchend', 'touchcancel'].forEach(t => $('#errPage').addEventListener(t, onErrTouch, { capture: true, passive: false }));
// mouse (Mac): la prima pressione su una casella nuova crea il quiz e poi la inoltra
$('#errPage').addEventListener('mousedown', e => {
  const b = e.target.closest('.tz.trace, .tz.free');
  if (!b || b.dataset.done || b.quizP) return;
  e.preventDefault(); e.stopPropagation();
  boxWriter(b).then(svg => fireXY('mousedown', e.clientX, e.clientY, svg));
}, true);

// ---------- pronuncia: voce cinese di sistema (funziona anche offline) ----------
let zhVoice = null;
const canSpeak = 'speechSynthesis' in window;
function pickVoice() {
  const v = speechSynthesis.getVoices();
  const cn = v.filter(x => /^zh[-_]CN/i.test(x.lang));
  // Tingting/Lili sono le voci mandarine standard di Apple; Eddy, Flo, Grandpa… sono voci "di personaggio"
  zhVoice = ['Tingting', 'Lili', 'Lilian', 'Yue'].map(n => cn.find(x => x.name.startsWith(n))).find(Boolean)
    || cn.find(x => x.localService) || cn[0] || v.find(x => /^zh/i.test(x.lang)) || null;
}
if (canSpeak) { pickVoice(); speechSynthesis.addEventListener('voiceschanged', pickVoice); }
function say(text) {
  if (!canSpeak || !text) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'zh-CN'; if (zhVoice) u.voice = zhVoice; u.rate = 0.8;
  speechSynthesis.speak(u);
}

// ---------- progressi ----------
const fmtMin = s => { const m = Math.round(s / 60); return m < 60 ? m + '′' : Math.floor(m / 60) + 'h' + String(m % 60).padStart(2, '0'); };
const fmtLong = s => { const m = Math.round(s / 60); return s > 0 && m < 1 ? 'meno di 1 min' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const scr = n => `${n} ${n === 1 ? 'scrittura' : 'scritture'}`;
const studied = e => e && (e.t >= 30 || e.n > 0);
function renderStats() {
  const today = log[dayKey()] || { t: 0, n: 0, nw: 0 };
  const days = Object.values(log).filter(studied);
  const totT = days.reduce((a, e) => a + e.t, 0), totN = days.reduce((a, e) => a + e.n, 0);
  let streak = 0, ms = Date.now();
  if (!studied(log[dayKey(ms)])) ms -= DAY; // oggi non ancora fatto: la serie conta fino a ieri
  while (studied(log[dayKey(ms)])) { streak++; ms -= DAY; }
  $('#kpis').innerHTML = [
    ['Oggi', fmtLong(today.t), scr(today.n)],
    ['Serie', `${streak} ${streak === 1 ? 'giorno' : 'giorni'}`, ''],
    ['Totale', fmtLong(totT), scr(totN)],
    ['Giorni', days.length, days.length ? `media ${fmtLong(totT / days.length)}` : ''],
  ].map(([k, v, s]) => `<div class="kpi"><dt>${k}</dt><dd>${v}</dd><small>${s}</small></div>`).join('');

  // calendario: 26 settimane, colonne da lunedì
  const WEEKS = 26, heat = $('#heat'), months = $('#months');
  heat.innerHTML = ''; months.innerHTML = '';
  const now = new Date(Date.now() - 4 * 3600e3); now.setHours(12, 0, 0, 0);
  const start = new Date(now); start.setDate(start.getDate() - ((start.getDay() + 6) % 7) - (WEEKS - 1) * 7);
  heat.style.gridTemplateColumns = months.style.gridTemplateColumns = `repeat(${WEEKS}, var(--hc))`;
  // quadratini grandi quanto basta a riempire la pagina (tra 16 e 34 px)
  const ww = $('.heat-wrap').clientWidth - 4; // meno il margine interno
  $('.heat-wrap').style.setProperty('--hc', Math.max(16, Math.min(34, Math.floor((ww - 4 * (WEEKS - 1)) / WEEKS))) + 'px');
  const MESI = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];
  let lastMonth = -1, lastLabel = -9;
  for (let i = 0; i < WEEKS * 7; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i);
    if (i % 7 === 0) {
      const m = document.createElement('span');
      const col = i / 7, d7 = new Date(d); d7.setDate(d.getDate() + 6); // il mese si scrive sulla settimana in cui inizia
      if (d7.getMonth() !== lastMonth && col - lastLabel >= 3) { m.textContent = MESI[d7.getMonth()]; lastLabel = col; }
      lastMonth = d7.getMonth();
      months.append(m);
    }
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const b = document.createElement('button');
    if (d > now) { b.className = 'future'; b.disabled = true; heat.append(b); continue; }
    const e = log[key], min = e ? e.t / 60 : 0;
    b.className = 'l' + (!studied(e) ? 0 : min < 5 ? 1 : min < 15 ? 2 : min < 30 ? 3 : 4) + (key === dayKey() ? ' today' : '') + (e && e.g ? ' goal' : '');
    const label = d.toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'short' });
    b.setAttribute('aria-label', label);
    b.onclick = () => { $('#heatInfo').textContent = studied(e) ? `${label}: ${fmtLong(e.t)}, ${scr(e.n)}, ${e.nw || 0} nuovi${e.g ? ' · 完成' : ''}` : `${label}: nessuno studio`; };
    heat.append(b);
  }
  const wrap = $('.heat-wrap'); wrap.scrollLeft = wrap.scrollWidth;

  // avanzamento per livello
  const bar = (title, list) => {
    const L = list.filter(x => status(x.c) === 2).length, S = list.filter(x => status(x.c) === 1).length, T = list.length;
    return `<div class="bar"><p><b>${title}</b> <span>${L}/${T}</span></p>
      <div class="track"><i class="b2" style="width:${L / T * 100}%"></i><i class="b1" style="width:${S / T * 100}%"></i></div></div>`;
  };
  $('#bars').innerHTML = bar('Caratteri HSK 1', CHARS.filter(x => x.l === 1)) + bar('Caratteri HSK 2', CHARS.filter(x => x.l === 2))
    + bar('Parole HSK 1', WORDS.filter(x => x.l === 1)) + bar('Parole HSK 2', WORDS.filter(x => x.l === 2));
}

function fb(t, cls) { const f = $('#feedback'); f.textContent = t; f.className = 'feedback ' + (cls || ''); }
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// ---------- input: Apple Pencil -> mouse events for Hanzi Writer ----------
// Hanzi Writer legge touches[0]: con il palmo appoggiato prenderebbe il punto sbagliato.
// Intercetto i touch in fase di capture e inoltro solo il tocco scelto come eventi mouse.
let activeTouch = null;
const stylusOnly = () => opts.pencil === null ? opts.sawStylus : opts.pencil;
function pickTouch(list) {
  if (!opts.sawStylus && [...list].some(t => t.touchType === 'stylus')) { opts.sawStylus = true; save(); $('#optPencil').checked = stylusOnly(); }
  const only = stylusOnly();
  for (const t of list) if (!only || t.touchType === 'stylus') return t;
  return null;
}
function fire(type, t, target) {
  target.dispatchEvent(new MouseEvent(type, { clientX: t.clientX, clientY: t.clientY, bubbles: true, cancelable: true, buttons: 1 }));
}
let activeSvg = null;
function onTouch(e) {
  e.preventDefault(); e.stopPropagation();
  if (!cur) return;
  if (e.type === 'touchstart') {
    if (activeTouch !== null || inkAct) return;
    const t = pickTouch(e.changedTouches); if (!t) return;
    if (inkStart(t.clientX, t.clientY, t.identifier)) return; // casella libera
    // nelle caselle con controllo si scrive solo in quella attiva
    const a = activeIdx(); if (a < 0 || cur.done || boardAt(t.clientX, t.clientY) !== a) return;
    const svg = boards[a].querySelector('.writer svg'); if (!svg) return;
    activeTouch = t.identifier; activeSvg = svg; fire('mousedown', t, svg);
  } else if (inkAct) {
    const t = [...e.changedTouches].find(t => t.identifier === inkAct.id); if (!t) return;
    if (e.type === 'touchmove') inkMove(t.clientX, t.clientY); else inkEnd();
  } else {
    const t = [...e.changedTouches].find(t => t.identifier === activeTouch); if (!t) return;
    if (e.type === 'touchmove') fire('mousemove', t, activeSvg);
    else { fire('mouseup', t, document); activeTouch = null; }
  }
}
const boardsEl = $('#boards');
// mouse (Mac) per la scrittura libera
boardsEl.addEventListener('mousedown', e => { if (cur && cur.grid && e.isTrusted && inkStart(e.clientX, e.clientY, 'm')) e.preventDefault(); });
window.addEventListener('mousemove', e => { if (inkAct && inkAct.id === 'm') inkMove(e.clientX, e.clientY); });
window.addEventListener('mouseup', () => { if (inkAct && inkAct.id === 'm') inkEnd(); });
['touchstart', 'touchmove', 'touchend', 'touchcancel'].forEach(t => boardsEl.addEventListener(t, onTouch, { capture: true, passive: false }));
document.addEventListener('gesturestart', e => e.preventDefault());

// ---------- wiring ----------
$('#btnReview').onclick = () => { const d = dueList(); if (d.length) startSession(d.slice(0, REVIEW_CAP), 'review'); };
$('#btnHard').onclick = () => { show('errors'); renderErrors(); tickStart(); };
$$('[data-tab]').forEach(b => b.onclick = () => { tab = +b.dataset.tab; $('#search').value = ''; renderHome(); });
let sT; $('#search').addEventListener('input', () => { clearTimeout(sT); sT = setTimeout(renderHome, 150); });
$('#search').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') { e.target.value = ''; renderHome(); } });
$$('[data-mode]').forEach(b => b.onclick = () => { opts.mode = b.dataset.mode; save(); $('#search').value = ''; renderHome(); });
$('#btnLearn').onclick = () => {
  if (isSents()) { const s = pickSents(SENT_SESSION); if (s.length) startSession(s, 'sent'); return; }
  const fresh = items().filter(x => x.l === tab && !srs[x.c]).slice(0, opts.perSession).map(x => x.c);
  if (fresh.length) startSession(fresh, 'learn');
};
$('#sayWord').onclick = () => cur && say(BYCHAR[cur.c].z || cur.c);
$('#btnPy').onclick = () => { opts.hidePy = !opts.hidePy; save(); $('#sayWord').classList.toggle('veiled', opts.hidePy); };
$('#sayEx').onclick = () => cur && say(BYCHAR[cur.c].ez);
if (!canSpeak) $$('.say .spk').forEach(s => s.remove());
$('#btnStats').onclick = $('#btnStats2').onclick = () => { show('stats'); renderStats(); };
$$('[data-back]').forEach(b => b.onclick = () => { renderHome(); show('home'); });
$('#btnExit').onclick = () => { tickStop(); inkAct = null; if (writer) writer.cancelQuiz(); if (results.good + results.ok + results.fail) finish(); else { renderHome(); show('home'); } };
$('#btnNext').onclick = () => {
  if (cur && cur.grid && !cur.done && cur.ph === 'free' && cur.k < [...cur.c].length - 1) { // carattere successivo della parola
    cur.k++; cur.ph = 'A'; cur.anim = cur.stage === 'trace'; $('#btnNext').hidden = true; fb('', ''); return renderChar();
  }
  nextItem();
};
$('#btnCheck').onclick = () => check();
const quizOpen = () => cur && !cur.done && !cur.charDone && activeIdx() >= 0;
$('#btnAnim').onclick = () => {
  if (!writer || !quizOpen()) return;
  if (!tracing()) cur.revealed = true;
  writer.cancelQuiz();
  writer.animateCharacter({ onComplete: () => { if (quizOpen()) { writer.hideCharacter({ duration: 200 }); startQuiz(); } } });
};
$('#btnRestart').onclick = () => {
  if (!cur) return;
  if (cur.grid) clearFree();
  if (cur.done) { // ripetizione libera dell'intera voce, senza nuovo voto
    cur.graded = true; cur.done = false; cur.k = 0; if (cur.grid) { cur.ph = 'A'; cur.anim = false; }
    stamp(''); fb('', ''); $('#btnNext').hidden = true; return renderChar();
  }
  if (!writer || !quizOpen()) return;
  cur.charDone = false; writer.cancelQuiz(); writer.hideCharacter(); startQuiz();
};
// aiuto = sbirciata: carattere e ordine dei tratti per 2 secondi, poi si scrive a memoria
const HELP_MS = 2000;
$('#btnReveal').onclick = () => {
  if (!writer || !quizOpen() || tracing()) return;
  cur.revealed = true; const h = ++cur.help, w = writer;
  w.showOutline(); renderOrder(curChar(), true); fb('', '');
  setTimeout(() => { if (cur.help === h && writer === w && !cur.charDone) { w.hideOutline(); $('#order').hidden = true; } }, HELP_MS);
};
$('#optPencil').onchange = e => { opts.pencil = e.target.checked; save(); };
$('#optNew').onchange = e => { opts.perSession = +e.target.value; save(); renderHome(); };
$('#optGoal').onchange = e => { opts.goalNew = +e.target.value; save(); renderHome(); };

const dlg = $('#backup');
$('#btnBackup').onclick = () => { $('#backupText').value = JSON.stringify({ srs, log, sent: sentLog }); dlg.showModal(); };
$('#btnClose').onclick = () => dlg.close();
$('#btnCopy').onclick = async () => { try { await navigator.clipboard.writeText($('#backupText').value); $('#btnCopy').textContent = 'Copiato ✓'; } catch { $('#backupText').select(); } };
$('#btnRestore').onclick = () => {
  try {
    const d = JSON.parse($('#backupText').value);
    if (typeof d === 'object' && d) {
      if (d.sent) sentLog = d.sent;
      if (d.srs) { srs = d.srs; if (d.log) { log = d.log; localStorage.setItem(LOG_KEY, JSON.stringify(log)); } } else srs = d; // anche i backup vecchi (solo srs)
      save(); renderHome(); dlg.close();
    }
  }
  catch { $('#btnRestore').textContent = 'Testo non valido'; }
};

let rT; window.addEventListener('resize', () => {
  clearTimeout(rT);
  rT = setTimeout(() => {
    if ($('#home').classList.contains('active')) fillRows();
    if ($('#errors').classList.contains('active')) renderErrors();
    if ($('#practice').classList.contains('active') && cur && (cur.grid || !cur.done)) { inkAct = null; activeTouch = null; renderChar(); }
  }, 250);
});

// ---------- boot ----------
(async () => {
  log = load(LOG_KEY, {});
  srs = load(STORE_KEY, {}); opts = { ...opts, ...load(OPT_KEY, {}) }; sentLog = load(SENT_KEY, {});
  const [chars, words, strokes, cats] = await Promise.all(['chars', 'words', 'strokes', 'cats'].map(f => fetch(`data/${f}.json`).then(r => r.json())));
  CATS = cats;
  // ordine per categoria: la griglia e "Impara nuovi" procedono tema per tema
  const ord = Object.fromEntries(cats.map((c, i) => [c[0], i]));
  const byCat = L => L.map((x, i) => [x, i]).sort((a, b) => (ord[a[0].k] - ord[b[0].k]) || (a[1] - b[1])).map(p => p[0]);
  CHARS = byCat(chars); WORDS = byCat(words); STROKES = strokes; CHARS.concat(WORDS).forEach(x => BYCHAR[x.c] = x);
  // frasi d'esempio come esercizio a sé: si scrivono solo i caratteri cinesi, la punteggiatura resta nel testo
  for (const x of CHARS.concat(WORDS)) {
    const c = (x.ez.match(HANS) || []).join('');
    if (c.length < 2 || BYCHAR[c]) continue;
    BYCHAR[c] = { c, z: x.ez, p: x.ep, m: x.ei, l: x.l, s: 1 }; SENTS.push(BYCHAR[c]);
  }
  renderHome();
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch {}
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
})();
})();
