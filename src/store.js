// データの保存（JSON 1ファイル + 表紙画像フォルダ）
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MEDIA_FIELDS = ['音楽', '映像'];
const NDC_NAMES = {
  '0': '総記', '1': '哲学・宗教', '2': '歴史・地理', '3': '社会科学', '4': '自然科学',
  '5': '技術・工学', '6': '産業', '7': '芸術・スポーツ', '8': '言語', '9': '文学',
};
const UNKNOWN_FIELD = '未分類';

function newId() {
  return crypto.randomBytes(6).toString('hex');
}

function fieldFromNdc(ndc) {
  if (!ndc) return '';
  const d = String(ndc).trim().replace(/^[^0-9]*/, '')[0];
  return NDC_NAMES[d] || '';
}

class Store {
  constructor(dataDir) {
    this.setDir(dataDir);
  }

  setDir(dataDir) {
    this.dir = dataDir;
    this.file = path.join(dataDir, 'library.json');
    this.coverDir = path.join(dataDir, 'covers');
    fs.mkdirSync(this.coverDir, { recursive: true });
    this.data = this._load();
  }

  _load() {
    const empty = { version: 1, books: [], inbox: [], locations: ['未整理の山'], fields: [...Object.values(NDC_NAMES), ...MEDIA_FIELDS], shelves: [], plan: null, series: {} };
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const data = { ...empty, ...raw };
      for (const f of MEDIA_FIELDS) if (!data.fields.includes(f)) data.fields.push(f);
      return data;
    } catch (e) {
      if (e.code !== 'ENOENT') {
        // 壊れていたら退避してから空で始める
        try { fs.copyFileSync(this.file, this.file + '.broken-' + Date.now()); } catch (_) {}
      }
      return empty;
    }
  }

  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  // ---------- 本 ----------
  listBooks() { return this.data.books; }

  getBook(id) { return this.data.books.find(b => b.id === id); }

  // ISBN（本）か JAN（CD・DVD など）で探す
  findByIsbn(code) {
    if (!code) return null;
    return this.data.books.find(b => b.isbn === code || b.jan === code) || null;
  }

  normalizeBook(b) {
    const now = new Date().toISOString();
    const field = (b.field && b.field !== UNKNOWN_FIELD ? b.field : '') || fieldFromNdc(b.ndc) || UNKNOWN_FIELD;
    return {
      id: b.id || newId(),
      isbn: b.isbn || '',
      jan: b.jan || '',
      media: b.media || '本',
      title: (b.title || '').trim() || '（タイトル不明）',
      subtitle: b.subtitle || '',
      authors: Array.isArray(b.authors) ? b.authors.filter(Boolean) : (b.authors ? [b.authors] : []),
      publisher: b.publisher || '',
      pubdate: b.pubdate || '',
      ndc: b.ndc || '',
      field,
      keywords: Array.isArray(b.keywords) ? [...new Set(b.keywords.filter(Boolean))] : [],
      location: b.location || '',
      status: b.status || '未読',
      copies: b.copies || 1,
      note: b.note || '',
      cover: b.cover || '',
      pages: b.pages || '',
      series: b.series || '',          // 叢書・レーベル（例：角川文庫）
      seriesName: b.seriesName || '',  // 作品のシリーズ（例：ONE PIECE）
      volume: b.volume == null ? null : b.volume,
      volumeLabel: b.volumeLabel || '',
      seriesManual: !!b.seriesManual,
      ccode: b.ccode || '',
      heightCm: b.heightCm || 0,
      size: b.size || '',
      addedAt: b.addedAt || now,
      updatedAt: now,
    };
  }

  addBook(b) {
    const book = this.normalizeBook(b);
    if (book.location) this.addLocation(book.location);
    this.data.books.unshift(book);
    this.save();
    return book;
  }

  updateBook(id, patch) {
    const i = this.data.books.findIndex(b => b.id === id);
    if (i < 0) return null;
    const merged = { ...this.data.books[i], ...patch, id };
    if (patch.ndc !== undefined && patch.field === undefined && !this.data.books[i].fieldEdited) {
      merged.field = fieldFromNdc(patch.ndc) || merged.field;
    }
    if (patch.field !== undefined) merged.fieldEdited = true;
    merged.updatedAt = new Date().toISOString();
    if (merged.location) this.addLocation(merged.location);
    this.data.books[i] = merged;
    this.save();
    return merged;
  }

  deleteBook(id) {
    const b = this.getBook(id);
    this.data.books = this.data.books.filter(x => x.id !== id);
    if (b && b.cover && !this.data.books.some(x => x.cover === b.cover) && !this.data.inbox.some(x => x.book && x.book.cover === b.cover)) {
      try { fs.unlinkSync(path.join(this.coverDir, b.cover)); } catch (_) {}
    }
    this.save();
  }

  addLocation(name) {
    name = (name || '').trim();
    if (name && !this.data.locations.includes(name)) {
      this.data.locations.push(name);
    }
  }

  // ---------- 取り込み待ち ----------
  listInbox() { return this.data.inbox; }

  addInbox(item) {
    const it = { id: newId(), createdAt: new Date().toISOString(), status: 'ready', ...item };
    this.data.inbox.unshift(it);
    this.save();
    return it;
  }

  updateInbox(id, patch) {
    const i = this.data.inbox.findIndex(x => x.id === id);
    if (i < 0) return null;
    this.data.inbox[i] = { ...this.data.inbox[i], ...patch };
    this.save();
    return this.data.inbox[i];
  }

  removeInbox(id) {
    this.data.inbox = this.data.inbox.filter(x => x.id !== id);
    this.save();
  }

  // 取り込み待ち → 本棚
  acceptInbox(id, overrides = {}) {
    const it = this.data.inbox.find(x => x.id === id);
    if (!it || !it.book) return null;
    const src = { ...it.book, ...overrides };
    if (!src.location && it.location) src.location = it.location;
    const dup = this.findByIsbn(src.isbn || src.jan);
    let book;
    if (dup && !overrides.asNew) {
      book = this.updateBook(dup.id, { copies: (dup.copies || 1) + 1 });
    } else {
      book = this.addBook(src);
    }
    this.removeInbox(id);
    return book;
  }

  stats() {
    const count = (getter) => {
      const m = new Map();
      for (const b of this.data.books) {
        const vals = [].concat(getter(b) || []);
        for (const v of vals) {
          if (!v) continue;
          m.set(v, (m.get(v) || 0) + (b.copies || 1));
        }
      }
      return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, n }));
    };
    return {
      total: this.data.books.reduce((s, b) => s + (b.copies || 1), 0),
      titles: this.data.books.length,
      inbox: this.data.inbox.filter(x => x.book).length,
      fields: count(b => b.field || UNKNOWN_FIELD),
      authors: count(b => b.authors),
      publishers: count(b => b.publisher),
      keywords: count(b => b.keywords),
      locations: count(b => b.location || '置き場所なし'),
      statuses: count(b => b.status),
      media: count(b => b.media || '本'),
    };
  }
}

module.exports = { Store, fieldFromNdc, NDC_NAMES, UNKNOWN_FIELD, newId };
