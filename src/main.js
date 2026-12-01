const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, Menu, Notification } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { Store, fieldFromNdc, UNKNOWN_FIELD, newId } = require('./store');
const lookup = require('./lookup');
const { readBooksFromPhoto, readShelfFromPhoto, classifyBooks, adviseArrangement, groupSeries, seriesCatalog, recommendBooks } = require('./vision');
const planner = require('./planner');
const { startServer, lanAddresses } = require('./server');

let win = null;
let quitting = false;
let store = null;
let server = null;
let settings = null;
const jobs = []; // 写真の処理状況（メモリのみ）
const bulk = { running: false, done: 0, total: 0, label: '', result: '' }; // まとめて処理の進み具合

// ---------------- 設定 ----------------
const SETTINGS_FILE = () => path.join(app.getPath('userData'), 'settings.json');

function loadSettings() {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(SETTINGS_FILE(), 'utf8')); } catch (_) {}
  const out = {
    dataDir: s.dataDir || path.join(app.getPath('userData'), 'library'),
    port: s.port || 8765,
    token: s.token || crypto.randomBytes(12).toString('hex'),
    model: s.model || 'claude-sonnet-5-5',
    autoClassify: s.autoClassify !== false,
    autoCovers: s.autoCovers === true,             // 表紙を起動時に自動で探す（既定：手動）
    autoSeries: s.autoSeries !== false,            // シリーズのまとめ・全巻リスト・新刊チェックを自動で
    seriesCheckDays: Number(s.seriesCheckDays) > 0 ? Number(s.seriesCheckDays) : 7,
    recommend: s.recommend || 'auto',              // off | simple | ai | auto（キーがあれば ai）
    apiKeyEnc: s.apiKeyEnc || '',
    apiKeyPlain: s.apiKeyPlain || '',
    rakutenAppId: s.rakutenAppId || '',
    rakutenReferer: s.rakutenReferer || '',
    rakutenKeyEnc: s.rakutenKeyEnc || '',
    rakutenKeyPlain: s.rakutenKeyPlain || '',
  };
  return out;
}

function saveSettings() {
  fs.mkdirSync(path.dirname(SETTINGS_FILE()), { recursive: true });
  fs.writeFileSync(SETTINGS_FILE(), JSON.stringify(settings, null, 2));
}

function getApiKey() {
  if (settings.apiKeyEnc && safeStorage.isEncryptionAvailable()) {
    try { return safeStorage.decryptString(Buffer.from(settings.apiKeyEnc, 'base64')); } catch (_) {}
  }
  return settings.apiKeyPlain || process.env.ANTHROPIC_API_KEY || '';
}

// 楽天ウェブサービスのアプリID・アクセスキー（任意：本・CD・DVDの情報と表紙が増える）
function getSecret(name) {
  const enc = settings[name + 'Enc'];
  if (enc && safeStorage.isEncryptionAvailable()) {
    try { return safeStorage.decryptString(Buffer.from(enc, 'base64')); } catch (_) {}
  }
  return settings[name + 'Plain'] || '';
}
function setSecret(name, value) {
  value = (value || '').trim();
  settings[name + 'Enc'] = '';
  settings[name + 'Plain'] = '';
  if (!value) return;
  if (safeStorage.isEncryptionAvailable()) settings[name + 'Enc'] = safeStorage.encryptString(value).toString('base64');
  else settings[name + 'Plain'] = value;
}
function rakutenCreds() {
  const accessKey = getSecret('rakutenKey');
  return settings.rakutenAppId && accessKey ? { appId: settings.rakutenAppId, accessKey, referer: settings.rakutenReferer || '' } : null;
}
const lookupIsbnC = (isbn) => lookup.lookupIsbn(isbn, rakutenCreds());
const lookupJanC = (jan) => lookup.lookupJan(jan, rakutenCreds());

function setApiKey(key) {
  key = (key || '').trim();
  settings.apiKeyEnc = '';
  settings.apiKeyPlain = '';
  if (!key) return;
  if (safeStorage.isEncryptionAvailable()) {
    settings.apiKeyEnc = safeStorage.encryptString(key).toString('base64');
  } else {
    settings.apiKeyPlain = key;
  }
}

function publicSettings() {
  return {
    dataDir: settings.dataDir,
    port: settings.port,
    model: settings.model,
    hasApiKey: !!getApiKey(),
    autoClassify: settings.autoClassify !== false,
    autoCovers: settings.autoCovers === true,
    autoSeries: settings.autoSeries !== false,
    seriesCheckDays: settings.seriesCheckDays || 7,
    recommend: settings.recommend || 'auto',
    rakutenAppId: settings.rakutenAppId || '',
    rakutenReferer: settings.rakutenReferer || '',
    hasRakuten: !!rakutenCreds(),
    rakutenError: lookup.getLastRakutenError(),
  };
}

// ---------------- 変更通知 ----------------
function notify() {
  if (win && !win.isDestroyed()) win.webContents.send('changed');
}

function snapshot() {
  return {
    books: store.listBooks(),
    inbox: store.listInbox(),
    locations: store.data.locations,
    fields: [...store.data.fields, UNKNOWN_FIELD],
    stats: store.stats(),
    jobs: jobs.slice(0, 20),
    bulk,
    shelves: store.data.shelves || [],
    seriesMeta: store.data.series || {},
    daily: settings.recommend === 'off' ? null : store.data.daily || null,
    plan: store.data.plan || null,
    photoDir: photoDir(),
    coverDir: store.coverDir,
    settings: publicSettings(),
  };
}

// ---------------- 写真の保存 ----------------
function photoDir() {
  const d = path.join(store.dir, 'photos');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function savePhoto(dataUrl) {
  const m = dataUrl.match(/^data:(image\/[a-z+]+);base64,(.*)$/);
  if (!m) throw new Error('写真の形式が正しくありません');
  const ext = m[1].includes('png') ? 'png' : 'jpg';
  const file = `${Date.now()}-${newId()}.${ext}`;
  fs.writeFileSync(path.join(photoDir(), file), Buffer.from(m[2], 'base64'));
  return { file, mediaType: m[1], base64: m[2] };
}

function cleanupPhotos() {
  const used = new Set(store.listInbox().map(x => x.photo).filter(Boolean));
  for (const sh of store.data.shelves || []) if (sh.photo) used.add(sh.photo);
  for (const j of jobs) if (j.status !== 'done' && j.status !== 'error') used.add(j.photo);
  let files = [];
  try { files = fs.readdirSync(photoDir()); } catch (_) {}
  for (const f of files) {
    if (!used.has(f)) { try { fs.unlinkSync(path.join(photoDir(), f)); } catch (_) {} }
  }
}

// ---------------- バーコード読み取り（Mac画面側のChromiumで実行） ----------------
let barcodeSeq = 0;
function detectBarcodes(dataUrl) {
  return new Promise((resolve, reject) => {
    if (!win || win.isDestroyed()) return reject(new Error('Hondana のウィンドウが閉じています'));
    const reqId = `bc-${++barcodeSeq}`;
    const timer = setTimeout(() => {
      ipcMain.removeAllListeners(`barcode-result:${reqId}`);
      reject(new Error('バーコード読み取りがタイムアウトしました'));
    }, 45000);
    ipcMain.once(`barcode-result:${reqId}`, (_e, result) => {
      clearTimeout(timer);
      if (result && result.error) reject(new Error(result.error));
      else resolve((result && result.codes) || []);
    });
    win.webContents.send('detect-barcodes', { reqId, dataUrl });
  });
}

// ---------------- 書誌から本データを作る ----------------
async function bookFromMeta(meta, extra = {}) {
  let cover = '';
  const urls = meta.coverUrls && meta.coverUrls.length ? meta.coverUrls : lookup.coverCandidates(meta.isbn, meta.coverUrl ? [meta.coverUrl] : []);
  if (urls.length) cover = await lookup.downloadCover(urls, store.coverDir, meta.isbn || meta.jan || newId());
  const media = meta.media || '本';
  const ccode = meta.ccode || extra.ccode || '';
  const heightCm = Number(meta.heightCm) || 0;
  return {
    isbn: meta.isbn || '',
    jan: meta.jan || '',
    media,
    title: meta.title || '',
    subtitle: meta.subtitle || '',
    authors: meta.authors || [],
    publisher: meta.publisher || '',
    pubdate: meta.pubdate || '',
    ndc: meta.ndc || '',
    field: meta.field || lookup.mediaField(media) || fieldFromNdc(meta.ndc) || lookup.fieldFromCcode(ccode) || meta.googleField || UNKNOWN_FIELD,
    keywords: meta.keywords || [],
    pages: meta.pages || '',
    series: meta.series || '',
    seriesHints: meta.seriesHints || [],
    ccode,
    heightCm,
    size: lookup.sizeFromHeight(heightCm),
    coverTriedAt: new Date().toISOString(),
    cover,
    sources: meta.sources || [meta.source].filter(Boolean),
  };
}

function inboxHasIsbn(code) {
  if (!code) return null;
  return store.listInbox().find(x => x.book && (x.book.isbn === code || x.book.jan === code));
}

async function addIsbnToInbox({ isbn, location, photo, jobId, source, ccode }) {
  const i13 = lookup.toIsbn13(isbn);
  if (!i13) {
    const jan = lookup.toJan(isbn);
    if (jan) return addJanToInbox({ jan, location, photo, jobId, source });
    return { error: `「${isbn}」は ISBN・JAN の形式ではありません` };
  }
  const already = inboxHasIsbn(i13);
  if (already) return { item: already, skipped: '取り込み待ちに既にあります' };
  let meta = null;
  try { meta = await lookupIsbnC(i13); } catch (_) {}
  const dup = store.findByIsbn(i13);
  let item;
  if (!meta) {
    item = store.addInbox({
      status: 'notfound', source: source || 'isbn', location, photo, jobId,
      book: { isbn: i13, title: '', authors: [], publisher: '', field: lookup.fieldFromCcode(ccode) || UNKNOWN_FIELD, ccode: ccode || '', keywords: [] },
      message: '書誌情報が見つかりませんでした。手で入力してください',
    });
  } else {
    item = store.addInbox({
      status: 'ready', source: source || 'isbn', location, photo, jobId,
      book: await bookFromMeta(meta, { ccode }),
      duplicateOf: dup ? { id: dup.id, title: dup.title, copies: dup.copies || 1 } : null,
    });
  }
  notify();
  return { item };
}

// CD・DVD など（JANコード）
async function addJanToInbox({ jan, location, photo, jobId, source }) {
  const already = inboxHasIsbn(jan);
  if (already) return { item: already, skipped: '取り込み待ちに既にあります' };
  let meta = null;
  try { meta = await lookupJanC(jan); } catch (_) {}
  if (meta && meta.isbn && meta.media === '本') return addIsbnToInbox({ isbn: meta.isbn, location, photo, jobId, source });
  const dup = store.findByIsbn(jan);
  let item;
  if (!meta) {
    item = store.addInbox({
      status: 'notfound', source: source || 'jan', location, photo, jobId,
      book: { jan, media: 'CD', title: '', authors: [], publisher: '', field: '音楽', keywords: [] },
      message: rakutenCreds()
        ? 'JANコードで情報が見つかりませんでした。種類・タイトルを手で入力してください'
        : 'JANコードで情報が見つかりませんでした（DVD・国内盤CDは、設定で楽天ブックスのアプリIDを入れると見つかりやすくなります）',
    });
  } else {
    item = store.addInbox({
      status: 'ready', source: source || 'jan', location, photo, jobId,
      book: await bookFromMeta(meta),
      duplicateOf: dup ? { id: dup.id, title: dup.title, copies: dup.copies || 1 } : null,
    });
  }
  notify();
  return { item };
}

async function addTitleToInbox({ detected, location, photo, jobId }) {
  const jan = lookup.toJan(detected.isbn);
  if (jan) return addJanToInbox({ jan, location, photo, jobId, source: 'spine' });
  if (detected.media && detected.media !== '本') {
    // CD・DVD は読み取った内容のまま候補にする
    const book = { jan: '', media: detected.media, title: detected.title, authors: detected.author ? [detected.author] : [], publisher: detected.publisher || '', field: lookup.mediaField(detected.media) || UNKNOWN_FIELD, keywords: [] };
    const dupM = store.listBooks().find(b => b.title === book.title && b.media === book.media);
    const item = store.addInbox({ status: 'ready', source: 'spine', location, photo, jobId, book, detected, message: '写真の文字から読み取りました。内容を確認してください', duplicateOf: dupM ? { id: dupM.id, title: dupM.title, copies: dupM.copies || 1 } : null });
    notify();
    return { item };
  }
  const i13 = lookup.toIsbn13(detected.isbn);
  if (i13) return addIsbnToInbox({ isbn: i13, location, photo, jobId, source: 'spine' });
  let cands = [];
  try { cands = await lookup.searchByTitle(detected.title, detected.author); } catch (_) {}
  let book;
  let status = 'ready';
  let message = '';
  if (cands.length) {
    const first = cands[0];
    let meta = null;
    if (first.isbn) { try { meta = await lookupIsbnC(first.isbn); } catch (_) {} }
    book = await bookFromMeta(meta || { ...first, coverUrls: first.isbn ? [`https://ndlsearch.ndl.go.jp/thumbnail/${first.isbn}.jpg`] : [] });
    if (inboxHasIsbn(book.isbn)) return { skipped: '取り込み待ちに既にあります' };
    if (cands.length > 1) message = `候補が${cands.length}件あります。違う場合は選び直してください`;
  } else {
    status = 'notfound';
    message = '書誌情報が見つかりませんでした。読み取った内容で登録できます';
    book = { isbn: '', title: detected.title, authors: detected.author ? [detected.author] : [], publisher: detected.publisher || '', field: UNKNOWN_FIELD, keywords: [] };
  }
  const dup = book.isbn ? store.findByIsbn(book.isbn) : store.listBooks().find(b => b.title === book.title);
  const item = store.addInbox({
    status, source: 'spine', location, photo, jobId, book, message,
    detected, candidates: cands,
    duplicateOf: dup ? { id: dup.id, title: dup.title, copies: dup.copies || 1 } : null,
  });
  notify();
  return { item };
}

// 上段（978…ISBN）と下段（192…Cコード）のバーコードを組にする
function pairBarcodes(codes) {
  const norm = codes.map(c => (typeof c === 'string' ? { v: c } : c));
  const isbnCodes = [];
  const seen = new Set();
  for (const c of norm) {
    const i = lookup.toIsbn13(c.v);
    if (i && !seen.has(i)) { seen.add(i); isbnCodes.push({ ...c, isbn: i }); }
    else if (i) { const prev = isbnCodes.find(x => x.isbn === i); if (prev && prev.x == null && c.x != null) Object.assign(prev, { x: c.x, y: c.y }); }
  }
  const ccs = norm.filter(c => lookup.ccodeFromBarcode(c.v));
  const ccodes = {};
  if (isbnCodes.length === 1 && ccs.length >= 1 && new Set(ccs.map(c => c.v)).size === 1) {
    ccodes[isbnCodes[0].isbn] = lookup.ccodeFromBarcode(ccs[0].v);
  } else {
    // 位置が分かるときは、ISBN のすぐ下にある 192 バーコードを対応させる
    for (const c of ccs) {
      if (c.x == null) continue;
      let best = null, bestD = Infinity;
      for (const i of isbnCodes) {
        if (i.x == null) continue;
        const dy = c.y - i.y;
        const d = Math.hypot(c.x - i.x, dy) + (dy < 0 ? 0.3 : 0);
        if (d < bestD) { bestD = d; best = i; }
      }
      if (best && bestD < 0.25 && !ccodes[best.isbn]) ccodes[best.isbn] = lookup.ccodeFromBarcode(c.v);
    }
  }
  const jans = [...new Set(norm.map(c => lookup.toJan(c.v)).filter(Boolean))];
  return { isbns: isbnCodes.map(x => x.isbn), ccodes, jans };
}

// ---------------- 写真の処理キュー ----------------
let queue = Promise.resolve();

function onPhoto({ dataUrl, mode, location }) {
  if (mode === 'shelf') return onShelfPhoto({ dataUrl });
  const saved = savePhoto(dataUrl);
  const job = { id: newId(), photo: saved.file, mode, location, status: 'queued', message: '順番待ち', found: 0, createdAt: new Date().toISOString() };
  jobs.unshift(job);
  if (jobs.length > 50) jobs.length = 50;
  notify();
  queue = queue.then(() => processPhoto(job, saved)).catch(() => {});
  return job;
}

async function processPhoto(job, saved) {
  const set = (patch) => { Object.assign(job, patch); notify(); };
  try {
    let useVision = job.mode === 'spine';
    if (job.mode === 'barcode') {
      set({ status: 'reading', message: 'バーコードを読み取り中' });
      const codes = await detectBarcodes(`data:${saved.mediaType};base64,${saved.base64}`);
      const { isbns, ccodes, jans } = pairBarcodes(codes);
      const total = isbns.length + jans.length;
      if (total) {
        set({ status: 'searching', message: `${total}点分のバーコードを検出（本${isbns.length}・CD/DVDなど${jans.length}）。情報を検索中` });
        let n = 0;
        for (const isbn of isbns) {
          const r = await addIsbnToInbox({ isbn, location: job.location, photo: job.photo, jobId: job.id, source: 'barcode', ccode: ccodes[isbn] });
          if (r.item && !r.skipped) n++;
        }
        for (const jan of jans) {
          const r = await addJanToInbox({ jan, location: job.location, photo: job.photo, jobId: job.id, source: 'barcode' });
          if (r.item && !r.skipped) n++;
        }
        set({ status: 'done', found: n, message: `${n}点を取り込み待ちに追加しました` + (n < total ? `（${total - n}点は追加済み）` : '') });
        return;
      }
      if (getApiKey()) {
        useVision = true;
        set({ message: 'バーコードが見つからないため、写真の文字から読み取ります' });
      } else {
        set({ status: 'error', message: 'バーコードが見つかりませんでした。本は裏表紙（978…）、CD・DVDはケース裏のバーコードを大きめに撮ってください' });
        return;
      }
    }
    if (useVision) {
      set({ status: 'reading', message: '写真から書名を読み取り中（Claude）' });
      const list = await readBooksFromPhoto({ apiKey: getApiKey(), model: settings.model, base64: saved.base64, mediaType: saved.mediaType });
      if (!list.length) { set({ status: 'error', message: '本を読み取れませんでした。背表紙が読める距離で撮ってください' }); return; }
      set({ status: 'searching', message: `${list.length}冊を読み取り。書誌を検索中` });
      let n = 0;
      for (const d of list) {
        const r = await addTitleToInbox({ detected: d, location: job.location, photo: job.photo, jobId: job.id });
        if (r.item && !r.skipped) n++;
        set({ message: `${list.length}冊中 ${n}冊を検索済み` });
      }
      set({ status: 'done', found: n, message: `${n}冊を取り込み待ちに追加しました` });
    }
  } catch (e) {
    set({ status: 'error', message: e.message || String(e) });
  } finally {
    cleanupPhotos();
  }
}

// ---------------- 取り込み待ちの操作 ----------------
function accept(id, overrides) {
  const book = store.acceptInbox(id, overrides);
  if (book) { assignSeries(book); book.seriesAuto = 1; }
  cleanupPhotos();
  notify();
  if (book && (book.field || UNKNOWN_FIELD) === UNKNOWN_FIELD) scheduleAutoClassify();
  return book;
}

function reject(id) {
  store.removeInbox(id);
  cleanupPhotos();
  notify();
}

async function choose(id, index) {
  const it = store.listInbox().find(x => x.id === id);
  if (!it || !it.candidates || !it.candidates[index]) return null;
  const c = it.candidates[index];
  let meta = null;
  if (c.isbn) { try { meta = await lookupIsbnC(c.isbn); } catch (_) {} }
  const book = await bookFromMeta(meta || { ...c, coverUrls: c.isbn ? [`https://ndlsearch.ndl.go.jp/thumbnail/${c.isbn}.jpg`] : [] });
  const dup = book.isbn ? store.findByIsbn(book.isbn) : null;
  const r = store.updateInbox(id, { book, status: 'ready', chosen: index, duplicateOf: dup ? { id: dup.id, title: dup.title, copies: dup.copies || 1 } : null });
  notify();
  return r;
}

// ---------------- 書誌・表紙の取り直し ----------------
async function refreshBook(id, { coverOnly = false } = {}) {
  const b = store.getBook(id);
  if (!b) return null;
  if (!b.isbn && b.jan) {
    let meta = null;
    try { meta = await lookupJanC(b.jan); } catch (_) {}
    if (!meta) return store.updateBook(id, { coverTriedAt: new Date().toISOString() });
    const nb = await bookFromMeta(meta);
    const patch = { coverTriedAt: nb.coverTriedAt };
    if (nb.cover && !b.coverManual) patch.cover = nb.cover;
    if (!coverOnly) Object.assign(patch, { title: nb.title || b.title, authors: nb.authors.length ? nb.authors : b.authors, publisher: nb.publisher || b.publisher, pubdate: nb.pubdate || b.pubdate, media: nb.media || b.media });
    else for (const k of ['publisher', 'pubdate']) if (!b[k] && nb[k]) patch[k] = nb[k];
    return store.updateBook(id, patch);
  }
  if (!b.isbn) {
    const t = lookup.cleanTitle(b.title);
    return t !== b.title ? store.updateBook(id, { title: t }) : b;
  }
  const meta = await lookupIsbnC(b.isbn);
  if (!meta) {
    const patch = { title: lookup.cleanTitle(b.title), coverTriedAt: new Date().toISOString(), seriesHints: b.seriesHints || [] };
    if (!b.cover) {
      const cover = await lookup.downloadCover(lookup.coverCandidates(b.isbn), store.coverDir, b.isbn);
      if (cover) patch.cover = cover;
    }
    return store.updateBook(id, patch);
  }
  const nb = await bookFromMeta(meta, { ccode: b.ccode });
  let patch;
  if (coverOnly) {
    // 表紙を探すついでに、空いている情報（分野・分類番号・大きさなど）も埋める
    patch = { cover: nb.cover, coverTriedAt: nb.coverTriedAt, title: lookup.cleanTitle(b.title) };
    for (const k of ['ndc', 'ccode', 'series', 'pages', 'heightCm', 'size', 'publisher', 'pubdate']) if (!b[k] && nb[k]) patch[k] = nb[k];
    patch.seriesHints = nb.seriesHints || []; // 空でも記録する（記録しないと起動のたびに探し直してしまう）
    // 以前「叢書」に入れていた作品シリーズ名（デルトラ・クエストなど）はレーベル以外なら直す
    if (b.series && !lookup.isLabelSeries(b.series)) patch.series = nb.series || '';
    if (!(b.authors && b.authors.length) && nb.authors.length) patch.authors = nb.authors;
    if ((b.field || UNKNOWN_FIELD) === UNKNOWN_FIELD && !b.fieldEdited && nb.field && nb.field !== UNKNOWN_FIELD) patch.field = nb.field;
    if (nb.keywords.length) patch.keywords = [...new Set([...(b.keywords || []), ...nb.keywords])];
  } else {
    patch = { ...nb, location: b.location, status: b.status, note: b.note, copies: b.copies };
  }
  if (!nb.cover || b.coverManual) delete patch.cover;
  if (!coverOnly) {
    patch.keywords = [...new Set([...(b.keywords || []), ...(nb.keywords || [])])];
    if (b.fieldEdited || (nb.field === UNKNOWN_FIELD && b.field && b.field !== UNKNOWN_FIELD)) delete patch.field;
  }
  const fieldEdited = b.fieldEdited;
  const r = store.updateBook(id, patch);
  if (fieldEdited) store.updateBook(id, { fieldEdited: true });
  return r;
}

async function runBulkRefresh(onlyMissing) {
  if (bulk.running) return;
  const DAY = 24 * 3600 * 1000;
  const targets = store.listBooks().filter(b => {
    if (!onlyMissing) return true;
    const stale = !b.coverTriedAt || Date.now() - new Date(b.coverTriedAt).getTime() > 7 * DAY;
    return (!b.cover && stale) || ((b.isbn || b.jan) && !b.coverTriedAt) || (b.isbn && !Array.isArray(b.seriesHints)) || lookup.cleanTitle(b.title) !== b.title;
  });
  if (!targets.length) return;
  Object.assign(bulk, { running: true, done: 0, total: targets.length, label: onlyMissing ? '表紙を探しています' : '書誌と表紙を取り直しています', result: '' });
  notify();
  let covers = 0;
  for (const b of targets) {
    const had = !!b.cover;
    try {
      const r = await refreshBook(b.id, { coverOnly: onlyMissing });
      if (r && !r.seriesManual) assignSeries(r, { save: false });
      if (r && r.cover && !had) covers++;
    } catch (_) {}
    bulk.done++;
    if (bulk.done % 3 === 0 || bulk.done === bulk.total) notify();
    await new Promise(r => setTimeout(r, 250)); // 相手のサーバーに負担をかけないよう少し間をあける
  }
  const noCover = store.listBooks().filter(b => !b.cover).length;
  bulk.running = false;
  const unknown = store.listBooks().filter(b => (b.field || UNKNOWN_FIELD) === UNKNOWN_FIELD).length;
  bulk.result = `${targets.length}冊を確認し、表紙を${covers}枚見つけました` + (noCover ? `。まだ表紙のない本が${noCover}冊あります（本の詳細から画像を選べます）` : '');
  if (unknown && !getApiKey()) bulk.result += `。未分類が${unknown}冊あります（設定で Claude API キーを入れると自動で分類します）`;
  notify();
  scheduleAutoClassify(1500);
}

// ---------------- AIで分野を推定 ----------------
async function aiClassify(ids, { throwErrors = false, auto = false } = {}) {
  if (bulk.running) return 0;
  const targets = store.listBooks().filter(b => (ids ? ids.includes(b.id) : (b.field || UNKNOWN_FIELD) === UNKNOWN_FIELD) && !b.fieldEdited);
  if (!targets.length) return 0;
  Object.assign(bulk, { running: true, done: 0, total: targets.length, label: 'AIで分野を推定中', result: '' });
  notify();
  let n = 0;
  try {
    for (let i = 0; i < targets.length; i += 50) {
      const part = targets.slice(i, i + 50);
      const res = await classifyBooks({ apiKey: getApiKey(), model: settings.model, books: part, extraFields: store.data.fields });
      for (const r of res) {
        const b = store.getBook(r.id);
        if (!b || b.fieldEdited) continue;
        const field = r.field || fieldFromNdc(r.ndc);
        if (field) { store.updateBook(r.id, { field, ndc: b.ndc || r.ndc, fieldByAI: true }); n++; }
      }
      bulk.done = Math.min(targets.length, i + 50);
      notify();
    }
    bulk.result = (auto ? '未分類だった' : '') + `${n}冊の分野をAIで推定しました（違っていたら本の詳細から直せます）`;
  } catch (e) {
    bulk.result = 'AIでの分野の推定に失敗しました：' + e.message;
    if (throwErrors) throw e;
  } finally {
    bulk.running = false;
    notify();
  }
  return n;
}

// 未分類の本が増えたら、少し待ってからまとめてAIで推定する（設定でオフにできる）
let autoClassifyTimer = null;
function scheduleAutoClassify(delay = 4000) {
  if ((settings.autoClassify === false && settings.autoSeries === false) || !getApiKey()) return;
  clearTimeout(autoClassifyTimer);
  autoClassifyTimer = setTimeout(async () => {
    if (bulk.running) { scheduleAutoClassify(5000); return; }
    const ids = settings.autoClassify === false ? [] : store.listBooks().filter(b => (b.field || UNKNOWN_FIELD) === UNKNOWN_FIELD && !b.fieldEdited && !b.aiTried).map(b => b.id);
    if (ids.length) {
      await aiClassify(ids, { auto: true });
      for (const id of ids) { const b = store.getBook(id); if (b && (b.field || UNKNOWN_FIELD) === UNKNOWN_FIELD) b.aiTried = true; }
      store.save();
    }
    // シリーズ：まだ AI に見せていない本を調べる（初回は全部の本の見直しになる）
    if (settings.autoSeries === false) return;
    const sids = store.listBooks().filter(b => (b.media || '本') === '本' && !b.seriesManual && !b.seriesAITried).map(b => b.id);
    if (sids.length) {
      const first = !store.listBooks().some(b => b.seriesAITried);
      try { await aiGroupSeries(first ? undefined : sids, { auto: true }); } catch (_) {}
    }
    checkUncatalogued();
  }, delay);
}

// ---------------- シリーズ ----------------
function seriesMeta(name) {
  if (!store.data.series) store.data.series = {};
  if (!store.data.series[name]) store.data.series[name] = { name, status: '追いかけ中', want: [], skip: [], notified: [], known: null };
  return store.data.series[name];
}

// 既にあるシリーズ名と表記ゆれがあれば、そちらに合わせる
function canonicalSeriesName(name) {
  const key = lookup.seriesKey(name);
  const hit = store.listBooks().find(b => b.seriesName && lookup.seriesKey(b.seriesName) === key);
  return hit ? hit.seriesName : name;
}

// 自動でシリーズ・巻数を付ける（手で決めた本・AIが決めた本はそのまま）
// ① 図書館・版元のシリーズ情報（「デルトラ・クエスト ; 1」）② 書名の巻数（「ONE PIECE 105」）
function assignSeries(book, { save = true } = {}) {
  if (!book || book.seriesManual || book.seriesByAI) return false;
  const pv = lookup.parseVolume(book.title);
  let patch = null;
  const hint = (book.seriesHints || []).find(h => h.num != null) || (book.seriesHints || [])[0];
  if (hint) {
    const num = hint.num != null ? hint.num : pv.num;
    patch = { seriesName: canonicalSeriesName(hint.name), volume: num, volumeLabel: num != null ? (hint.num != null ? String(num) : pv.label) : '' };
  } else if (pv.num != null) {
    patch = { seriesName: canonicalSeriesName(pv.base), volume: pv.num, volumeLabel: pv.label };
  } else {
    // 巻数のない1巻目（例：「ONE PIECE」）が既存シリーズと同名なら 1巻扱い
    const key = lookup.seriesKey(book.title);
    const hit = store.listBooks().find(b => b.id !== book.id && b.seriesName && lookup.seriesKey(b.seriesName) === key);
    if (hit) patch = { seriesName: hit.seriesName, volume: 1, volumeLabel: '1' };
  }
  if (!patch) return false;
  if (book.seriesName === patch.seriesName && book.volume === patch.volume) return false;
  Object.assign(book, patch);
  if (save) store.save();
  return true;
}

function assignAllSeries() {
  let n = 0;
  for (const b of store.listBooks()) if (!b.seriesAuto) { if (assignSeries(b, { save: false })) n++; b.seriesAuto = 1; }
  store.save();
  if (n) notify();
  return n;
}

function seriesBooks(name) {
  return store.listBooks().filter(b => b.seriesName === name);
}

// シリーズの全巻情報を作る：AI の全巻リスト（全巻数・完結）＋図書館・楽天（ISBN・刊行日・発売予定）
async function buildSeriesInfo(name, meta, books, author) {
  let r = { volumes: [], checkedAt: new Date().toISOString(), sources: [] };
  let netOk = true;
  try { r = await lookup.seriesVolumes(name, author, rakutenCreds()); } catch (_) { netOk = false; }
  let catalog = meta.catalog;
  const ownedSig = books.map(b => b.id).sort().join(',');
  const MONTH = 30 * 24 * 3600 * 1000;
  if (getApiKey() && (!catalog || catalog.ownedSig !== ownedSig || Date.now() - new Date(catalog.at).getTime() > MONTH)) {
    try {
      catalog = await seriesCatalog({ apiKey: getApiKey(), model: settings.model, name, author, owned: books.map(b => ({ title: b.title, publisher: b.publisher, volume: b.volume })) });
      Object.assign(catalog, { at: new Date().toISOString(), ownedSig });
      meta.catalog = catalog;
    } catch (_) {}
  }
  if (catalog && catalog.volumes.length) {
    const works = netOk ? await lookup.authorWorks(author) : [];
    r.volumes = lookup.mergeCatalog(catalog, r.volumes, works);
    r.total = catalog.volumes.length;
    r.completed = catalog.completed;
    r.confidence = catalog.confidence;
    r.sources = [...(r.sources || []), 'AIの全巻リスト'];
    rematchOwned(name, catalog);
  } else if (!netOk) {
    throw new Error('シリーズの情報を取得できませんでした');
  }
  return r;
}

// 持っている本の巻番号を、全巻リストの番号に合わせる（手で決めた本はそのまま）
function rematchOwned(name, catalog) {
  const k = (t) => lookup.seriesKey(lookup.cleanTitle(t));
  for (const b of seriesBooks(name)) {
    if (b.seriesManual) continue;
    let num = null;
    const o = catalog.owned.find(x => x.title === b.title) || catalog.owned.find(x => k(x.title) === k(b.title));
    if (o) num = o.num;
    else {
      const hits = catalog.volumes.filter(v => k(v.title).length >= 2 && (k(b.title).includes(k(v.title)) || k(v.title).includes(k(b.title))));
      const lab = (b.title.match(/(上|中|下)\s*$/) || [])[1];
      const hit = hits.find(v => lab && v.label === lab) || (hits.length === 1 ? hits[0] : null);
      if (hit) num = hit.num;
    }
    if (num == null) continue;
    Object.assign(b, { volume: num, volumeLabel: String(num) });
  }
}

// 既刊・発売予定を調べ、まだ知らせていない新刊を通知する
async function checkSeries(names, { silent = false } = {}) {
  if (bulk.running) throw new Error('ほかの処理が終わってからもう一度押してください');
  const list = names && names.length ? names : [...new Set(store.listBooks().map(b => b.seriesName).filter(Boolean))].filter(n => (seriesMeta(n).status || '追いかけ中') === '追いかけ中');
  if (!list.length) return { checked: 0, news: [] };
  Object.assign(bulk, { running: true, done: 0, total: list.length, label: 'シリーズの新刊を調べています', result: '' });
  notify();
  const news = [];
  let failed = 0;
  for (const name of list) {
    const meta = seriesMeta(name);
    const books = seriesBooks(name);
    const author = (books.find(b => b.authors && b.authors[0]) || {}).authors?.[0] || '';
    try {
      const r = await buildSeriesInfo(name, meta, books, author);
      meta.known = r;
      const ownedMax = Math.max(0, ...books.map(b => Number(b.volume) || 0));
      const recent = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
      for (const v of r.volumes) {
        // 通知するのは、持っている最新巻より後の「60日以内に出た巻」と「発売予定の巻」だけ
        const fresh = v.upcoming || (v.pubdate && v.pubdate >= recent);
        if (fresh && v.num > ownedMax && !meta.notified.includes(v.num) && !meta.skip.includes(v.num)) {
          news.push({ series: name, ...v });
          meta.notified.push(v.num);
        }
      }
    } catch (_) {
      failed++;
    }
    bulk.done++;
    store.save();
    notify();
    await new Promise(r => setTimeout(r, 600));
  }
  bulk.running = false;
  bulk.result = `${list.length}シリーズを調べました` + (news.length ? `。新刊・未所持の新しい巻が${news.length}件あります` : '。新しい巻はありませんでした') + (failed ? `（${failed}件は取得できませんでした）` : '');
  notify();
  if (news.length && Notification.isSupported()) {
    const head = news.slice(0, 3).map(n => `『${n.series}』${n.label || n.num}巻${n.upcoming ? `（${n.pubdate} 発売予定）` : ''}`).join('\n');
    new Notification({ title: silent ? 'Hondana：シリーズの新刊があります' : 'Hondana：新刊チェック', body: head + (news.length > 3 ? `\nほか${news.length - 3}件` : '') }).show();
  }
  return { checked: list.length, news };
}

// まだ全巻リストのないシリーズを調べる（AI でまとめた直後など）
function checkUncatalogued() {
  if (!getApiKey() || settings.autoSeries === false) return;
  const names = [...new Set(store.listBooks().map(b => b.seriesName).filter(Boolean))].filter(n => !seriesMeta(n).catalog);
  if (names.length) checkSeries(names, { silent: true }).catch(() => {});
}

// 自動の新刊チェック：設定した日数（既定7日）より前に調べた「追いかけ中」のシリーズを、ほかの処理が終わってから静かに調べる。
// 起動時と、起動中は6時間ごとに確かめる。
function scheduleSeriesCheck(delay = 20000) {
  clearTimeout(scheduleSeriesCheck.t);
  scheduleSeriesCheck.t = setTimeout(async () => {
    if (settings.autoSeries === false) return;
    if (bulk.running) { scheduleSeriesCheck(60000); return; }
    const span = (settings.seriesCheckDays || 7) * 24 * 3600 * 1000;
    const names = [...new Set(store.listBooks().map(b => b.seriesName).filter(Boolean))].filter(n => {
      const m = seriesMeta(n);
      return (m.status || '追いかけ中') === '追いかけ中' && (!m.known || Date.now() - new Date(m.known.checkedAt).getTime() > span);
    });
    if (names.length) { try { await checkSeries(names, { silent: true }); } catch (_) {} }
  }, delay);
}
setInterval(() => { if (store && settings) scheduleSeriesCheck(1000); }, 6 * 3600 * 1000);

// AI でシリーズを決める。ids を省くと「全部の本を見直す」（手で決めた本は除く）
async function aiGroupSeries(ids, { auto = false } = {}) {
  if (bulk.running) throw new Error('ほかの処理が終わってからもう一度押してください');
  const reviewAll = !ids;
  const coll = new Intl.Collator('ja');
  const targets = store.listBooks()
    .filter(b => (b.media || '本') === '本' && !b.seriesManual && (reviewAll || ids.includes(b.id)))
    .sort((a, b) => coll.compare((a.authors || [])[0] || '', (b.authors || [])[0] || '') || coll.compare(a.title, b.title)); // 同じ著者を同じ回に入れる
  if (!targets.length) return 0;
  Object.assign(bulk, { running: true, done: 0, total: targets.length, label: reviewAll ? 'AIでシリーズを見直しています' : 'AIで新しい本のシリーズを調べています', result: '' });
  notify();
  let n = 0;
  const decided = new Set();
  try {
    const CHUNK = 150;
    for (let i = 0; i < targets.length; i += CHUNK) {
      const part = targets.slice(i, i + CHUNK);
      const existing = [...new Set(store.listBooks().filter(b => b.seriesName && (b.seriesManual || b.seriesByAI)).map(b => b.seriesName))].slice(0, 200);
      const groups = await groupSeries({ apiKey: getApiKey(), model: settings.model, books: part, existing });
      for (const g of groups) {
        const name = canonicalSeriesName(g.series);
        for (const it of g.items) {
          const b = store.getBook(it.id);
          if (!b || b.seriesManual) continue;
          const v = it.volume;
          const label = v == null ? '' : Number.isInteger(v) ? String(v) : `${Math.floor(v)}下`;
          Object.assign(b, { seriesName: name, volume: v, volumeLabel: label, seriesByAI: true, seriesAITried: true });
          decided.add(b.id);
          n++;
        }
      }
      for (const b of part) b.seriesAITried = true;
      bulk.done = Math.min(targets.length, i + CHUNK);
      notify();
    }
    if (reviewAll) {
      // AI がシリーズではないと判断した本は、自動で付けたシリーズを外す
      for (const b of targets) {
        if (!decided.has(b.id) && b.seriesName && !b.seriesManual) Object.assign(b, { seriesName: '', volume: null, volumeLabel: '', seriesByAI: true });
      }
    }
    store.save();
    bulk.result = `${n}冊をシリーズにまとめました（違っていたら本の詳細で直せます。手で直した本は変わりません）`;
  } catch (e) {
    bulk.result = 'シリーズのまとめに失敗しました：' + e.message;
    if (!auto) throw e;
  } finally {
    bulk.running = false;
    notify();
  }
  return n;
}

// ---------------- 今日のおすすめ ----------------
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// 日付から決まる乱数（同じ日は同じ結果、「ほかの本にする」で変わる）
function seeded(seed) {
  let h = 2166136261;
  for (const ch of seed) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  return () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return ((h >>> 0) % 100000) / 100000; };
}

// 本の中から候補に点数を付ける（ネット不要）
function scoreCandidates(seed, exclude = new Set()) {
  const books = store.listBooks();
  const rnd = seeded(seed);
  const readVols = new Map(); // シリーズ → 読み終えた巻
  for (const b of books) if (b.seriesName && b.status === '読了' && b.volume != null) {
    if (!readVols.has(b.seriesName)) readVols.set(b.seriesName, new Set());
    readVols.get(b.seriesName).add(Number(b.volume));
  }
  const recentlyPicked = new Set(((store.data.dailyHistory) || []).slice(-14).flatMap(d => d.ids || []));
  const out = [];
  for (const b of books) {
    if ((b.media || '本') !== '本') continue;
    if (!['未読', '読書中', '積読解消待ち'].includes(b.status || '未読')) continue;
    let score = rnd() * 4;
    let hint = '';
    if (b.status === '読書中') { score += 5; hint = '読みかけの本'; }
    if (b.seriesName && b.volume != null) {
      const read = readVols.get(b.seriesName);
      const v = Number(b.volume);
      if (read && (read.has(v - 1) || read.has(v - 0.5))) { score += 6; hint = `『${b.seriesName}』の続き（${b.volumeLabel || v}巻）`; }
      else if (read && read.size) score -= 3; // 前の巻をまだ読んでいない
      else if (v === 1) { score += 1.5; hint = hint || `シリーズ『${b.seriesName}』の1巻目`; }
      else score -= 2; // 前の巻を読んでいないシリーズの途中の巻は控えめに
    }
    const days = (Date.now() - new Date(b.addedAt || Date.now()).getTime()) / 864e5;
    score += Math.min(2, days / 180); // 長く積んである本を少し優先
    if (recentlyPicked.has(b.id)) score -= 3; // 最近おすすめした本は控えめに
    if (exclude.has(b.id)) score -= 20;       // 「ほかの本にする」で外した本
    out.push({ b, score, hint });
  }
  return out.sort((a, b) => b.score - a.score);
}

function simpleReason(c) {
  const b = c.b;
  if (c.hint) return c.hint + 'です。';
  const age = Math.floor((Date.now() - new Date(b.addedAt || Date.now()).getTime()) / 864e5);
  if (age > 60) return `登録してから${age}日、まだ読んでいない本です。${b.field && b.field !== UNKNOWN_FIELD ? `${b.field}の本で気分を変えてみては。` : ''}`;
  return `${b.field && b.field !== UNKNOWN_FIELD ? b.field + 'の' : ''}まだ読んでいない本から選びました。`;
}

let dailyBusy = false;
async function makeDaily({ reroll = false } = {}) {
  const mode0 = settings.recommend || 'auto';
  if (mode0 === 'off') { store.data.daily = null; store.save(); notify(); return null; }
  const today = todayStr();
  const cur = store.data.daily;
  if (!reroll && cur && cur.date === today && cur.mode !== 'changed' && cur.picks && cur.picks.length) return cur;
  if (dailyBusy) return cur;
  dailyBusy = true;
  try {
    const n = reroll ? ((cur && cur.date === today && cur.n) || 0) + 1 : 0;
    const shown = new Set(reroll && cur && cur.date === today ? [...(cur.shown || []), ...(cur.picks || []).map(p => p.id)] : []);
    const scored = scoreCandidates(`${today}#${n}`, shown);
    if (!scored.length) { store.data.daily = { date: today, picks: [], mode: 'simple', n, empty: true }; store.save(); notify(); return store.data.daily; }
    const useAI = (mode0 === 'ai' || mode0 === 'auto') && getApiKey();
    let picks = null;
    let mode = 'simple';
    if (useAI) {
      try {
        const cands = scored.slice(0, 40).map(c => ({ ...c.b, hint: c.hint }));
        const recent = store.listBooks().filter(b => b.status === '読了').sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')).slice(0, 12);
        const wd = '日月火水木金土'[new Date().getDay()];
        picks = await recommendBooks({ apiKey: getApiKey(), model: settings.model, candidates: cands, recent, date: `${today}（${wd}）` });
        if (picks.length) mode = 'ai'; else picks = null;
      } catch (_) { picks = null; }
    }
    if (!picks) picks = scored.slice(0, 3).map(c => ({ id: c.b.id, reason: simpleReason(c) }));
    store.data.daily = { date: today, picks, mode, n, shown: [...shown] };
    store.data.dailyHistory = [...(store.data.dailyHistory || []).filter(d => d.date !== today), { date: today, ids: picks.map(p => p.id) }].slice(-30);
    store.save();
    notify();
    return store.data.daily;
  } finally {
    dailyBusy = false;
  }
}

// ---------------- 本棚の写真 ----------------
async function onShelfPhoto({ dataUrl }) {
  const saved = savePhoto(dataUrl);
  const sh = { id: newId(), name: `本棚${(store.data.shelves || []).length + 1}`, photo: saved.file, rows: [], status: 'reading', notes: '', createdAt: new Date().toISOString() };
  store.data.shelves = [...(store.data.shelves || []), sh];
  store.save(); notify();
  const update = (patch) => {
    store.data.shelves = store.data.shelves.map(s => (s.id === sh.id ? { ...s, ...patch } : s));
    store.save(); notify();
  };
  if (!getApiKey()) {
    update({ status: 'manual', rows: [{ width: 80, height: 30 }, { width: 80, height: 30 }, { width: 80, height: 30 }], notes: 'Claude API キーがないため寸法を読み取れません。段の幅と高さを入力してください' });
    return sh;
  }
  queue = queue.then(async () => {
    try {
      const r = await readShelfFromPhoto({ apiKey: getApiKey(), model: settings.model, base64: saved.base64, mediaType: saved.mediaType });
      update({ status: 'ready', name: r.name || sh.name, rows: r.rows, depth: r.depth, confidence: r.confidence, notes: r.notes });
    } catch (e) {
      update({ status: 'manual', rows: [{ width: 80, height: 30 }], notes: e.message });
    }
  }).catch(() => {});
  return sh;
}

// ---------------- 書き出し ----------------
function csvCell(v) {
  const s = Array.isArray(v) ? v.join(' / ') : String(v == null ? '' : v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(books) {
  const cols = [['title', '書名'], ['subtitle', '副題'], ['authors', '著者'], ['publisher', '出版社'], ['pubdate', '出版年月'], ['isbn', 'ISBN'], ['field', '分野'], ['ndc', 'NDC'], ['keywords', 'キーワード'], ['location', '置き場所'], ['status', '状態'], ['copies', '冊数'], ['note', 'メモ'], ['addedAt', '登録日']];
  const lines = [cols.map(c => c[1]).join(',')];
  for (const b of books) lines.push(cols.map(c => csvCell(b[c[0]])).join(','));
  return '﻿' + lines.join('\n');
}

function toMarkdown(books) {
  const by = new Map();
  for (const b of books) {
    const f = b.field || UNKNOWN_FIELD;
    if (!by.has(f)) by.set(f, []);
    by.get(f).push(b);
  }
  const esc = (s) => String(s || '').replace(/\|/g, '\\|');
  let md = `# お家図書館\n\n${books.length}タイトル（${new Date().toLocaleDateString('ja-JP')} 時点）\n`;
  for (const [f, list] of [...by.entries()].sort((a, b) => b[1].length - a[1].length)) {
    md += `\n## ${f}（${list.length}）\n\n| 書名 | 著者 | 出版社 | 年 | キーワード | 置き場所 |\n|---|---|---|---|---|---|\n`;
    for (const b of list) {
      md += `| ${esc(b.title)} | ${esc((b.authors || []).join('、'))} | ${esc(b.publisher)} | ${esc((b.pubdate || '').slice(0, 4))} | ${esc((b.keywords || []).join('、'))} | ${esc(b.location)} |\n`;
    }
  }
  return md;
}

// ---------------- LANサーバー ----------------
async function restartServer() {
  if (server) { try { server.close(); } catch (_) {} server = null; }
  try {
    server = await startServer({
      port: settings.port,
      token: settings.token,
      handlers: {
        getState: () => ({
          inbox: store.listInbox(),
          jobs: jobs.slice(0, 10),
          locations: store.data.locations,
          fields: [...store.data.fields, UNKNOWN_FIELD],
          total: store.stats().total,
          hasApiKey: !!getApiKey(),
        }),
        coverPath: (f) => path.join(store.coverDir, f),
        onPhoto,
        onIsbn: ({ isbn, location }) => addIsbnToInbox({ isbn, location, source: 'isbn' }),
        accept,
        reject,
        choose,
      },
    });
    return null;
  } catch (e) {
    return e.code === 'EADDRINUSE' ? `ポート ${settings.port} が使用中です。設定でポート番号を変えてください` : e.message;
  }
}

let serverError = null;

// ---------------- ウィンドウ ----------------
function createWindow() {
  win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 960,
    minHeight: 600,
    title: 'Hondana',
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#f6f1e7',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false, // 隠れていてもバーコード読み取りを動かす
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('close', (e) => {
    // ウィンドウを閉じてもスマホからの取り込みを続けられるよう、隠すだけにする
    if (!quitting) { e.preventDefault(); win.hide(); }
  });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}

function registerIpc() {
  ipcMain.handle('get-all', () => snapshot());
  ipcMain.handle('update-book', (_e, id, patch) => {
    if ('seriesName' in patch || 'volume' in patch) {
      patch.seriesManual = true;
      if ('seriesName' in patch) patch.seriesName = String(patch.seriesName || '').trim();
      if ('volume' in patch) {
        const pv = lookup.parseVolume('x ' + String(patch.volume || '').trim());
        patch.volume = pv.num; patch.volumeLabel = pv.num != null ? pv.label : '';
      }
    }
    const r = store.updateBook(id, patch);
    if (r && 'title' in patch && !r.seriesManual) assignSeries(r);
    notify();
    return r;
  });
  ipcMain.handle('add-book', (_e, b) => { const r = store.addBook(b); assignSeries(r); r.seriesAuto = 1; store.save(); notify(); return r; });

  // ---- シリーズ ----
  ipcMain.handle('series-check', (_e, names) => checkSeries(names));
  ipcMain.handle('daily', (_e, reroll) => makeDaily({ reroll: !!reroll }));
  ipcMain.handle('series-ai-group', async () => {
    const n = await aiGroupSeries(undefined);
    checkUncatalogued();
    return n;
  });
  ipcMain.handle('series-update', (_e, name, patch) => {
    const meta = seriesMeta(name);
    if (patch.status) meta.status = patch.status;
    const toggle = (arr, v) => (arr.includes(v) ? arr.filter(x => x !== v) : [...arr, v]);
    if (patch.toggleWant != null) meta.want = toggle(meta.want || [], patch.toggleWant);
    if (patch.toggleSkip != null) meta.skip = toggle(meta.skip || [], patch.toggleSkip);
    if (patch.rename && patch.rename.trim() && patch.rename.trim() !== name) {
      const to = patch.rename.trim();
      for (const b of seriesBooks(name)) { b.seriesName = to; b.seriesManual = true; }
      store.data.series[to] = { ...meta, name: to };
      delete store.data.series[name];
    }
    if (patch.dissolve) {
      for (const b of seriesBooks(name)) Object.assign(b, { seriesName: '', volume: null, volumeLabel: '', seriesManual: true });
      delete store.data.series[name];
    }
    store.save(); notify();
    return true;
  });
  // 持っていない巻を「持っている」として取り込み待ちへ
  ipcMain.handle('series-own', async (_e, name, num) => {
    const meta = seriesMeta(name);
    const v = meta.known && meta.known.volumes.find(x => x.num === num);
    meta.want = (meta.want || []).filter(x => x !== num);
    store.save();
    if (v && v.isbn) return addIsbnToInbox({ isbn: v.isbn, source: 'series' });
    const sample = seriesBooks(name)[0] || {};
    const label = v ? v.label : String(num);
    const item = store.addInbox({ status: 'ready', source: 'series', book: { title: `${name} ${label}`, authors: sample.authors || [], publisher: sample.publisher || '', field: sample.field || UNKNOWN_FIELD, keywords: [], seriesName: name, volume: num, volumeLabel: label, seriesManual: true } });
    notify();
    return { item };
  });
  ipcMain.handle('delete-book', (_e, id) => { store.deleteBook(id); notify(); return true; });
  ipcMain.handle('relookup-book', async (_e, id) => {
    const r = await refreshBook(id);
    notify();
    return r;
  });
  ipcMain.handle('refresh-all', (_e, onlyMissing) => { runBulkRefresh(!!onlyMissing); return true; });
  ipcMain.handle('set-cover', (_e, id, dataUrl) => {
    const m = String(dataUrl || '').match(/^data:image\/([a-z+]+);base64,(.*)$/);
    if (!m) throw new Error('画像の形式が正しくありません');
    const b = store.getBook(id);
    if (!b) return null;
    const file = `${b.isbn || b.id}-${Date.now().toString(36)}.${m[1].includes('png') ? 'png' : 'jpg'}`;
    fs.writeFileSync(path.join(store.coverDir, file), Buffer.from(m[2], 'base64'));
    if (b.cover && b.cover !== file) { try { fs.unlinkSync(path.join(store.coverDir, b.cover)); } catch (_) {} }
    const r = store.updateBook(id, { cover: file, coverManual: true });
    notify();
    return r;
  });
  ipcMain.handle('ai-classify', (_e, ids) => aiClassify(ids, { throwErrors: true }));

  // ---- 本棚と並べ方 ----
  ipcMain.handle('shelf-photo', (_e, dataUrl) => onShelfPhoto({ dataUrl }));
  ipcMain.handle('shelf-add', (_e, shelf) => {
    const sh = { id: newId(), name: shelf.name || `本棚${(store.data.shelves || []).length + 1}`, rows: shelf.rows || [{ width: 80, height: 30 }], status: 'ready', createdAt: new Date().toISOString() };
    store.data.shelves = [...(store.data.shelves || []), sh];
    store.save(); notify();
    return sh;
  });
  ipcMain.handle('shelf-update', (_e, id, patch) => {
    store.data.shelves = (store.data.shelves || []).map(s => (s.id === id ? { ...s, ...patch } : s));
    store.save(); notify();
  });
  ipcMain.handle('shelf-delete', (_e, id) => {
    store.data.shelves = (store.data.shelves || []).filter(s => s.id !== id);
    store.save(); cleanupPhotos(); notify();
  });
  ipcMain.handle('plan-make', (_e, opts) => {
    const shelves = (store.data.shelves || []).filter(s => !opts.shelfIds || opts.shelfIds.includes(s.id));
    if (!shelves.length) throw new Error('先に本棚を登録してください');
    const plan = planner.makePlan(store.listBooks(), shelves, opts);
    plan.opts = opts;
    store.data.plan = plan;
    store.save(); notify();
    return plan;
  });
  ipcMain.handle('plan-apply', () => {
    const plan = store.data.plan;
    if (!plan) return 0;
    let n = 0;
    const seen = new Set();
    for (const r of plan.rows) {
      const loc = `${r.shelfName} ${r.row}段目`;
      for (const x of r.books) {
        if (seen.has(x.id)) continue;
        seen.add(x.id);
        const b = store.getBook(x.id);
        if (b && b.location !== loc) { b.location = loc; b.updatedAt = new Date().toISOString(); n++; }
        store.addLocation(loc);
      }
    }
    store.save(); notify();
    return n;
  });
  ipcMain.handle('plan-advice', async (_e, wish) => {
    const plan = store.data.plan;
    if (!plan) throw new Error('先に「並べ方を提案」を押してください');
    const shelves = (store.data.shelves || []).filter(s => plan.rows.some(r => r.shelfId === s.id));
    const photos = [];
    for (const sh of shelves) {
      if (!sh.photo) continue;
      try {
        const buf = fs.readFileSync(path.join(photoDir(), sh.photo));
        photos.push({ base64: buf.toString('base64'), mediaType: sh.photo.endsWith('.png') ? 'image/png' : 'image/jpeg' });
      } catch (_) {}
    }
    const text = await adviseArrangement({ apiKey: getApiKey(), model: settings.model, summary: planner.planSummary(plan, shelves, store.stats()), wish, photos });
    store.data.plan.advice = { text, wish: wish || '', at: new Date().toISOString() };
    store.save(); notify();
    return text;
  });

  ipcMain.handle('add-isbn', (_e, isbn, location) => addIsbnToInbox({ isbn, location, source: 'isbn' }));
  ipcMain.handle('search-title', (_e, title, author) => lookup.searchByTitle(title, author));
  ipcMain.handle('add-candidate', async (_e, cand, location) => {
    if (cand.isbn) return addIsbnToInbox({ isbn: cand.isbn, location, source: 'search' });
    const book = await bookFromMeta(cand);
    const item = store.addInbox({ status: 'ready', source: 'search', location, book });
    notify();
    return { item };
  });
  ipcMain.handle('add-photo', (_e, dataUrl, mode, location) => onPhoto({ dataUrl, mode, location }));
  ipcMain.handle('accept-inbox', (_e, id, overrides) => accept(id, overrides || {}));
  ipcMain.handle('accept-all', () => {
    let n = 0;
    for (const it of [...store.listInbox()]) {
      if (it.status === 'ready' && !it.duplicateOf && it.book && it.book.title) { accept(it.id, {}); n++; }
    }
    return n;
  });
  ipcMain.handle('reject-inbox', (_e, id) => reject(id));
  ipcMain.handle('update-inbox', (_e, id, bookPatch, extra) => {
    const it = store.listInbox().find(x => x.id === id);
    if (!it) return null;
    const r = store.updateInbox(id, { book: { ...it.book, ...bookPatch }, ...(extra || {}) });
    notify();
    return r;
  });
  ipcMain.handle('choose-candidate', (_e, id, idx) => choose(id, idx));
  ipcMain.handle('clear-jobs', () => { for (let i = jobs.length - 1; i >= 0; i--) if (['done', 'error'].includes(jobs[i].status)) jobs.splice(i, 1); notify(); });

  ipcMain.handle('add-location', (_e, name) => { store.addLocation(name); store.save(); notify(); return store.data.locations; });
  ipcMain.handle('rename-location', (_e, from, to) => {
    to = (to || '').trim();
    if (!to) return;
    for (const b of store.listBooks()) if (b.location === from) b.location = to;
    store.data.locations = [...new Set(store.data.locations.map(l => (l === from ? to : l)))];
    store.save(); notify();
  });
  ipcMain.handle('add-field', (_e, name) => {
    name = (name || '').trim();
    if (name && !store.data.fields.includes(name)) { store.data.fields.push(name); store.save(); notify(); }
    return store.data.fields;
  });

  ipcMain.handle('mobile-info', async () => {
    let urls = [];
    let qr = '';
    let error = serverError;
    try {
      urls = lanAddresses().map(a => `http://${a.address}:${settings.port}/m?t=${settings.token}`);
    } catch (e) {
      error = 'Wi-Fi のアドレスを取得できませんでした：' + e.message;
    }
    if (urls[0]) {
      try {
        qr = await require('qrcode').toDataURL(urls[0], { margin: 1, width: 320, color: { dark: '#2b2118', light: '#ffffff' } });
      } catch (e) {
        console.error('QR generation failed', e);
      }
    }
    if (!server && !error) error = 'スマホ用のサーバーが起動していません。設定でポート番号を変えて保存してみてください';
    return { urls, qr, error };
  });
  ipcMain.handle('reset-token', async () => {
    settings.token = crypto.randomBytes(12).toString('hex');
    saveSettings();
    serverError = await restartServer();
    return true;
  });

  ipcMain.handle('save-settings', async (_e, s) => {
    if (s.apiKey !== undefined) setApiKey(s.apiKey);
    if (s.model) settings.model = s.model;
    if (s.autoClassify !== undefined) settings.autoClassify = !!s.autoClassify;
    if (s.autoCovers !== undefined) settings.autoCovers = !!s.autoCovers;
    if (s.autoSeries !== undefined) settings.autoSeries = !!s.autoSeries;
    if (s.seriesCheckDays !== undefined) settings.seriesCheckDays = Math.max(1, Math.min(365, Number(s.seriesCheckDays) || 7));
    if (s.recommend !== undefined && s.recommend !== settings.recommend) { settings.recommend = s.recommend; if (store.data.daily) store.data.daily.mode = 'changed'; }
    if (s.rakutenAppId !== undefined) settings.rakutenAppId = String(s.rakutenAppId).trim();
    if (s.rakutenReferer !== undefined) settings.rakutenReferer = String(s.rakutenReferer).trim();
    if (s.rakutenKey !== undefined) setSecret('rakutenKey', s.rakutenKey);
    let restart = false;
    if (s.port && Number(s.port) !== settings.port) { settings.port = Number(s.port); restart = true; }
    if (s.dataDir && s.dataDir !== settings.dataDir) {
      settings.dataDir = s.dataDir;
      store.setDir(settings.dataDir);
    }
    saveSettings();
    if (restart) serverError = await restartServer();
    scheduleAutoClassify(1000); // キーを入れた・自動分類をオンにしたときは、すぐ未分類を分類する
    if (settings.autoSeries !== false) scheduleSeriesCheck(5000);
    makeDaily().catch(() => {});
    notify();
    return publicSettings();
  });
  ipcMain.handle('choose-data-dir', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], message: '本のデータを保存するフォルダを選んでください（既にデータがあればそれを読み込みます）' });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('open-data-dir', () => shell.openPath(store.dir));

  ipcMain.handle('export', async (_e, format) => {
    const books = store.listBooks();
    const ext = format === 'md' ? 'md' : format === 'json' ? 'json' : 'csv';
    const r = await dialog.showSaveDialog(win, { defaultPath: `お家図書館-${new Date().toISOString().slice(0, 10)}.${ext}` });
    if (r.canceled || !r.filePath) return null;
    const body = ext === 'md' ? toMarkdown(books) : ext === 'json' ? JSON.stringify(store.data, null, 2) : toCsv(books);
    fs.writeFileSync(r.filePath, body);
    return r.filePath;
  });
}

app.whenReady().then(async () => {
  settings = loadSettings();
  saveSettings();
  store = new Store(settings.dataDir);
  registerIpc();
  // 標準メニュー（コピー＆ペースト・開発者ツール ⌥⌘I など）
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'editMenu' },
    { label: '表示', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }] },
    { role: 'windowMenu' },
  ]));
  createWindow();
  serverError = await restartServer();
  // 表紙のない本・整理番号つきの書名を起動時に自動で直す
  assignAllSeries();
  if (settings.autoCovers) setTimeout(() => runBulkRefresh(true), 3000); // 表紙探しは設定で「自動」のときだけ
  scheduleSeriesCheck();
  setTimeout(() => makeDaily().catch(() => {}), 1500); // 今日のおすすめ（日付が変わっていたら作り直す）
  setInterval(() => { if (store.data.daily && store.data.daily.date !== todayStr()) makeDaily().catch(() => {}); }, 30 * 60 * 1000);
  setTimeout(() => scheduleAutoClassify(1000), 30000); // 分野・シリーズ・全巻リストの自動処理
  app.on('activate', () => { if (win) win.show(); else createWindow(); });
});

app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
