// 書誌情報の検索：openBD・国立国会図書館サーチ(NDL)・Google Books を合わせて使う
const fs = require('fs');
const path = require('path');

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Hondana/0.2 (personal home library)';

const NDC_NAMES = {
  '0': '総記', '1': '哲学・宗教', '2': '歴史・地理', '3': '社会科学', '4': '自然科学',
  '5': '技術・工学', '6': '産業', '7': '芸術・スポーツ', '8': '言語', '9': '文学',
};

// ---------- ISBN ----------
function cleanIsbn(s) {
  return String(s || '').replace(/[^0-9Xx]/g, '').toUpperCase();
}

function isValidIsbn13(s) {
  if (!/^97[89]\d{10}$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(s[i]) * (i % 2 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(s[12]);
}

function isValidIsbn10(s) {
  if (!/^\d{9}[\dX]$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += (s[i] === 'X' ? 10 : Number(s[i])) * (10 - i);
  return sum % 11 === 0;
}

function isbn10to13(s) {
  const body = '978' + s.slice(0, 9);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(body[i]) * (i % 2 ? 3 : 1);
  return body + ((10 - (sum % 10)) % 10);
}

function isbn13to10(s) {
  if (!/^978\d{10}$/.test(s)) return '';
  const body = s.slice(3, 12);
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(body[i]) * (10 - i);
  const c = (11 - (sum % 11)) % 11;
  return body + (c === 10 ? 'X' : String(c));
}

// 入力を ISBN-13 に正規化。不正なら ''
function toIsbn13(input) {
  const s = cleanIsbn(input);
  if (s.length === 13 && isValidIsbn13(s)) return s;
  if (s.length === 10 && isValidIsbn10(s)) return isbn10to13(s);
  return '';
}

// 日本の本の下段バーコード（192 + Cコード4桁 + 価格5桁 + チェック）から Cコードを取り出す
function ccodeFromBarcode(code) {
  const m = String(code || '').match(/^192(\d{4})\d{6}$/);
  return m ? m[1] : '';
}

// ---------- 分野 ----------
function fieldFromNdc(ndc) {
  const d = String(ndc || '').trim().replace(/^[^0-9]*/, '')[0];
  return NDC_NAMES[d] || '';
}

// Cコードの3桁目（内容の大分類）は NDC の第1次区分とほぼ同じ並び
function fieldFromCcode(cc) {
  const s = String(cc || '').replace(/^C/i, '');
  return /^\d{4}$/.test(s) ? (NDC_NAMES[s[2]] || '') : '';
}

const GOOGLE_CAT = [
  [/fiction|literary|poetry|drama/i, '文学'],
  [/comics|graphic novels|art|music|photography|sports|games|cooking|crafts|performing|design|humor/i, '芸術・スポーツ'],
  [/computers|technology|engineering|architecture/i, '技術・工学'],
  [/science|mathematics|medical|nature/i, '自然科学'],
  [/history|travel/i, '歴史・地理'],
  [/philosophy|religion|psychology|self-help|body, mind/i, '哲学・宗教'],
  [/business|economics|law|political|social|education|family/i, '社会科学'],
  [/language|foreign language|study aids/i, '言語'],
];
function fieldFromGoogle(cats) {
  for (const c of cats || []) for (const [re, f] of GOOGLE_CAT) if (re.test(c)) return f;
  return '';
}

// ---------- 判型 ----------
function sizeFromHeight(cm) {
  const h = Number(cm);
  if (!h) return '';
  if (h <= 16) return '文庫';
  if (h <= 18.4) return '新書';
  if (h <= 19.6) return '四六判';
  if (h <= 21.8) return 'A5';
  if (h <= 23.5) return '菊判';
  if (h <= 26.5) return 'B5';
  return '大型';
}
const SIZE_HEIGHT = { '文庫': 15, '新書': 17.5, '四六判': 19, 'A5': 21, '菊判': 22, 'B5': 26, '大型': 30 };

// ---------- 通信 ----------
async function getText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.text();
}

async function getJson(url) {
  return JSON.parse(await getText(url));
}

// ---------- 整形 ----------
const CJK = /[぀-ヿ㐀-鿿＀-￯]/;

function cleanAuthor(a) {
  let s = String(a || '').trim();
  s = s.replace(/[／/](著|作|文|絵|編|編著|監修|訳|翻訳|共著|著・訳|原作|写真|画|イラスト|著者|編集|責任編集)$/, '');
  s = s.replace(/\s*(著|作|編|編著|監修|訳|共著)$/, '');
  s = s.replace(/,\s*\d{3,4}-(\d{3,4})?\s*$/, ''); // 生没年
  s = s.replace(/,\s*$/, '');
  const kata = s.match(/^([ァ-ヶー・]+)[,，]\s*([ァ-ヶー・]+)$/);
  if (kata) s = `${kata[2]}・${kata[1]}`; // 「ニクス, ガース」→「ガース・ニクス」
  else if (CJK.test(s)) s = s.replace(/[,，]\s*/g, '').replace(/\s+/g, ''); // 「夏目, 漱石」→「夏目漱石」
  else if (/^[^,]+,\s*[^,]+$/.test(s)) s = s.replace(/^([^,]+),\s*([^,]+)$/, '$2 $1'); // 「Nix, Garth」→「Garth Nix」
  return s.trim();
}

function splitAuthors(str) {
  if (!str) return [];
  const s = String(str);
  // 「夏目漱石／著 鈴木一郎／訳」形式は空白区切り、それ以外は読点・セミコロン区切り
  const parts = /[／/]/.test(s) ? s.split(/[\s　]+/) : s.split(/[、;；]|\s{2,}/);
  return parts.map(cleanAuthor).filter(x => x && x.length > 0);
}

function uniq(arr) { return [...new Set(arr.filter(Boolean))]; }

function normDate(s) {
  if (!s) return '';
  const m = String(s).match(/(\d{4})\s*[-.\/年]?\s*(\d{1,2})?/);
  if (!m) return '';
  return m[2] ? `${m[1]}-${m[2].padStart(2, '0')}` : m[1];
}

// 文庫の整理番号（つ-29-1, す28-1, 17113 など）は書名に入れない
const SERIES_NO = /^(?:[ぁ-んァ-ヶA-Za-z]{1,2}-?\d{1,4}(?:-\d{1,4}){1,2}|[ぁ-んァ-ヶA-Za-z]{1,2}-\d{1,4}|\d{4,6})$/;
function cleanVolume(v) {
  return String(v || '').split(/\s+/).filter(t => t && !SERIES_NO.test(t)).join(' ');
}
function cleanTitle(t) {
  let s = String(t || '').trim();
  for (let i = 0; i < 2; i++) {
    const m = s.match(/^(.*\S)\s+(\S+)$/);
    if (m && SERIES_NO.test(m[2])) s = m[1]; else break;
  }
  return s;
}
function joinTitle(title, volume) {
  const v = cleanVolume(volume);
  const t = cleanTitle(title);
  if (!v || t.endsWith(v)) return t;
  return `${t} ${v}`;
}

function parseExtent(s) {
  const out = {};
  const p = String(s || '').match(/(\d{2,5})\s*[pｐ頁]/);
  if (p) out.pages = Number(p[1]);
  const h = String(s || '').match(/(\d{2}(?:\.\d)?)\s*cm/);
  if (h) out.heightCm = Number(h[1]);
  return out;
}

function seriesName(s) {
  return String(s || '').split(/\s*;\s*/)[0].trim();
}

// シリーズ名の候補を「レーベル」と「作品シリーズ」に分ける
function splitSeries(list) {
  const parsed = list.map(parseSeriesTitle).filter(Boolean);
  const label = parsed.find(x => x.label);
  const works = parsed.filter(x => !x.label);
  return { series: label ? label.name : '', seriesHints: works.map(({ name, num }) => ({ name, num })) };
}

// 文庫・新書・ノベルスなど「レーベル（叢書）」の名前か（作品のシリーズではない）
const LABEL_RE = /文庫|新書|ノベルス|ノベルズ|novels?|コミックス|comics|ブックス|books?$|選書|叢書|ライブラリ|library|fantasia|ファンタジア|クラシックス|classics|ジュニア|junior|パレット|ポケット|pocket|フォア文庫|青い鳥|つばさ|ミステリ$|C★|★|レーベル|bunko|paperbacks?|全集|講座|シリーズ日本|新書館|ウィングス|wings|kc|ＫＣ/i;
function isLabelSeries(name) {
  return LABEL_RE.test(toHalf(name));
}

// 「デルトラ・クエスト ; 1」「デルフィニア戦記 ; 第1部 2」→ { name, num }
function parseSeriesTitle(str) {
  const parts = String(str || '').split(/\s*;\s*/);
  const name = (parts[0] || '').trim();
  if (!name) return null;
  let num = null;
  const rest = toHalf(parts.slice(1).join(' ')).trim();
  if (rest && !SERIES_NO.test(rest)) {
    const m = rest.match(/(\d{1,4})(?!.*\d)/) || rest.match(/(上|中|下)/);
    if (m) num = KANJI_VOL[m[1]] || Number(m[1]);
  }
  return { name, num, label: isLabelSeries(name) };
}

// ---------- openBD ----------
async function fromOpenBD(isbn) {
  try {
    const arr = await getJson(`https://api.openbd.jp/v1/get?isbn=${isbn}`);
    const r = arr && arr[0];
    if (!r || !r.summary) return null;
    const s = r.summary;
    const dd = (r.onix && r.onix.DescriptiveDetail) || {};
    let subtitle = '';
    let pages = '';
    let heightCm = 0;
    let ccode = '';
    const keywords = [];
    try { subtitle = (dd.TitleDetail.TitleElement.Subtitle || {}).content || ''; } catch (_) {}
    try { const ext = dd.Extent; if (ext && ext[0]) pages = Number(ext[0].ExtentValue) || ''; } catch (_) {}
    try {
      for (const m of dd.Measure || []) {
        if (m.MeasureType === '01') heightCm = Number(m.Measurement) / (m.MeasureUnitCode === 'mm' ? 10 : 1);
      }
    } catch (_) {}
    try {
      for (const x of dd.Subject || []) {
        if (x.SubjectSchemeIdentifier === '78' && x.SubjectCode) ccode = String(x.SubjectCode);
        if (x.SubjectSchemeIdentifier === '20' && x.SubjectHeadingText) {
          keywords.push(...String(x.SubjectHeadingText).split(/[;；,、]/).map(t => t.trim()));
        }
      }
    } catch (_) {}
    let authors = [];
    try { authors = (dd.Contributor || []).map(c => cleanAuthor(c.PersonName && c.PersonName.content)).filter(Boolean); } catch (_) {}
    if (!authors.length) authors = splitAuthors(s.author);
    return {
      isbn,
      title: joinTitle(s.title, s.volume),
      subtitle,
      authors,
      publisher: s.publisher || '',
      pubdate: normDate(s.pubdate),
      ...(() => {
        const names = [s.series];
        try {
          const col = dd.Collection;
          const els = col && col.TitleDetail && col.TitleDetail.TitleElement;
          for (const e of [].concat(els || [])) {
            const t = e.TitleText && (e.TitleText.content || e.TitleText);
            if (t) names.push(e.PartNumber ? `${t} ; ${e.PartNumber}` : String(t));
          }
        } catch (_) {}
        return splitSeries(names.filter(Boolean));
      })(),
      coverUrl: s.cover || '',
      pages,
      heightCm,
      ccode,
      keywords: uniq(keywords).slice(0, 8),
      source: 'openBD',
    };
  } catch (e) {
    return null;
  }
}

// ---------- 国立国会図書館サーチ ----------
function xmlUnescape(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&').trim();
}

function tagAll(xml, tag) {
  const re = new RegExp(`<${tag}(\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g');
  const out = [];
  let m;
  while ((m = re.exec(xml))) out.push({ attrs: m[1] || '', text: xmlUnescape(m[2]) });
  return out;
}

function parseNdlItem(item) {
  const t = (tag) => (tagAll(item, tag)[0] || {}).text || '';
  const subjects = tagAll(item, 'dc:subject');
  let ndc = '';
  for (const pref of ['NDC10', 'NDC9', 'NDC8', 'NDC']) {
    const hit = subjects.find(x => x.attrs.includes(`dcndl:${pref}"`));
    if (hit) { ndc = hit.text; break; }
  }
  const keywords = subjects
    .filter(x => !x.attrs.includes('xsi:type'))
    .map(x => x.text.split(/--/)[0].trim())
    .filter(Boolean);
  const isbns = tagAll(item, 'dc:identifier')
    .filter(x => x.attrs.includes('dcndl:ISBN'))
    .map(x => toIsbn13(x.text))
    .filter(Boolean);
  const creators = tagAll(item, 'dc:creator').map(x => cleanAuthor(x.text)).filter(Boolean);
  const ext = parseExtent(tagAll(item, 'dc:extent').map(x => x.text).join(' ; '));
  return {
    isbn: isbns[0] || '',
    title: joinTitle(t('dc:title'), t('dcndl:volume')),
    subtitle: '',
    authors: creators.length ? creators : splitAuthors(t('author')),
    publisher: t('dc:publisher'),
    pubdate: normDate(t('dcterms:issued') || t('pubDate')),
    ...splitSeries(tagAll(item, 'dcndl:seriesTitle').map(x => x.text)),
    ndc,
    pages: ext.pages || '',
    heightCm: ext.heightCm || 0,
    keywords: uniq(keywords).slice(0, 8),
    link: t('link'),
    source: 'NDL',
  };
}

async function ndlSearch(params) {
  const q = new URLSearchParams({ ...params, cnt: params.cnt || '10' });
  const xml = await getText(`https://ndlsearch.ndl.go.jp/api/opensearch?${q}`);
  return tagAll(xml, 'item').map(x => parseNdlItem(x.text));
}

async function fromNDL(isbn) {
  try {
    const items = await ndlSearch({ isbn, cnt: '5' });
    if (!items.length) return null;
    const base = items[0];
    // 複数ヒット時は NDC・キーワード・大きさを補完
    for (const it of items) {
      for (const k of ['ndc', 'pages', 'heightCm', 'series']) if (!base[k] && it[k]) base[k] = it[k];
      for (const h of it.seriesHints || []) if (!base.seriesHints.some(x => x.name === h.name)) base.seriesHints.push(h);
      base.keywords = uniq([...base.keywords, ...it.keywords]).slice(0, 8);
    }
    base.isbn = isbn;
    base.coverUrl = `https://ndlsearch.ndl.go.jp/thumbnail/${isbn}.jpg`;
    return base;
  } catch (e) {
    return null;
  }
}

// ---------- Google Books ----------
function parseGoogle(v, isbnHint) {
  const vi = v.volumeInfo || {};
  const ids = vi.industryIdentifiers || [];
  const i13 = ids.find(x => x.type === 'ISBN_13');
  const i10 = ids.find(x => x.type === 'ISBN_10');
  const isbn = isbnHint || (i13 && toIsbn13(i13.identifier)) || (i10 && toIsbn13(i10.identifier)) || '';
  const il = vi.imageLinks || {};
  const thumb = il.thumbnail || il.smallThumbnail;
  const h = vi.dimensions && parseFloat(vi.dimensions.height);
  return {
    isbn,
    title: cleanTitle(vi.title || ''),
    subtitle: vi.subtitle || '',
    authors: (vi.authors || []).map(cleanAuthor),
    publisher: vi.publisher || '',
    pubdate: normDate(vi.publishedDate),
    coverUrl: thumb ? thumb.replace(/^http:/, 'https:').replace('&edge=curl', '') : '',
    pages: vi.pageCount || '',
    heightCm: h || 0,
    googleField: fieldFromGoogle(vi.categories),
    keywords: (vi.categories || []).slice(0, 5),
    source: 'Google Books',
  };
}

async function fromGoogle(isbn) {
  try {
    const j = await getJson(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}`);
    if (!j.items || !j.items.length) return null;
    return parseGoogle(j.items[0], isbn);
  } catch (e) {
    return null;
  }
}

// ---------- 統合 ----------
function merge(...srcs) {
  const out = { seriesHints: [], isbn: '', title: '', subtitle: '', authors: [], publisher: '', pubdate: '', series: '', ndc: '', ccode: '', googleField: '', keywords: [], coverUrls: [], pages: '', heightCm: 0, sources: [] };
  for (const s of srcs) {
    if (!s) continue;
    out.sources.push(s.source);
    for (const k of ['isbn', 'title', 'subtitle', 'publisher', 'pubdate', 'series', 'ndc', 'ccode', 'googleField', 'pages', 'heightCm']) {
      if (!out[k] && s[k]) out[k] = s[k];
    }
    if (!out.authors.length && s.authors && s.authors.length) out.authors = s.authors;
    out.keywords = uniq([...out.keywords, ...(s.keywords || [])]);
    if (s.coverUrl) out.coverUrls.push(s.coverUrl);
  }
  out.keywords = out.keywords.slice(0, 10);
  for (const s of srcs) for (const h of (s && s.seriesHints) || []) {
    const prev = out.seriesHints.find(x => seriesKey(x.name) === seriesKey(h.name));
    if (!prev) out.seriesHints.push({ ...h }); else if (prev.num == null && h.num != null) prev.num = h.num;
  }
  out.field = fieldFromNdc(out.ndc) || fieldFromCcode(out.ccode) || out.googleField || '';
  return out;
}

// ---------- JAN（CD・DVD など）----------
function isValidEan13(s) {
  if (!/^\d{13}$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(s[i]) * (i % 2 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(s[12]);
}

// 本以外のバーコード（JAN-13 / 輸入盤の UPC-12）を 13桁に正規化。本・Cコードなら ''
function toJan(input) {
  let s = String(input || '').replace(/\D/g, '');
  if (s.length === 12) s = '0' + s; // UPC-A
  if (!isValidEan13(s)) return '';
  if (/^(97[89]|19[1-3])/.test(s)) return ''; // ISBN・書籍JANの下段（Cコード・価格）
  return s;
}

const MEDIA = ['本', 'CD', 'DVD', 'Blu-ray', 'ゲーム', 'その他'];

// 楽天ブックス総合検索（2026年の刷新後：openapi.rakuten.co.jp ＋ accessKey）
async function fromRakuten(code, creds) {
  if (!creds || !creds.appId || !creds.accessKey) return null;
  try {
    const q = new URLSearchParams({ applicationId: creds.appId, isbnjan: code, format: 'json', formatVersion: '2', hits: '3' });
    const headers = { 'User-Agent': UA, accessKey: creds.accessKey };
    if (creds.referer) { headers.Referer = creds.referer; headers.Origin = creds.referer.replace(/\/+$/, ''); }
    const res = await fetch(`https://openapi.rakuten.co.jp/services/api/BooksTotal/Search/20170404?${q}`, { headers, signal: AbortSignal.timeout(12000) });
    if (!res.ok) { lastRakutenError = `楽天API ${res.status}: ${(await res.text()).slice(0, 160)}`; return null; }
    lastRakutenError = '';
    const j = await res.json();
    const raw = (j.Items || [])[0];
    const it = raw && (raw.Item || raw);
    if (!it || !it.title) return null;
    const g = String(it.booksGenreId || '').split('/')[0];
    const top = g.slice(0, 3);
    let media = { '001': '本', '005': '本', '007': '本', '002': 'CD', '003': 'DVD', '006': 'ゲーム', '004': 'その他' }[top] || '';
    if (media === 'DVD' && /blu-?ray|ブルーレイ/i.test(it.title)) media = 'Blu-ray';
    const people = String(it.artistName || it.author || '').split(/[\/／,、]/).map(cleanAuthor).filter(Boolean);
    const img = (it.largeImageUrl || it.mediumImageUrl || '').replace(/\?_ex=\d+x\d+/, '?_ex=500x500');
    return {
      jan: it.jan || (toJan(code) ? code : ''),
      isbn: toIsbn13(it.isbn) || '',
      media,
      title: cleanTitle(String(it.title).replace(/【[^】]*(?:Blu-ray|DVD|CD)[^】]*】/gi, '').trim()),
      subtitle: it.subTitle || '',
      authors: people.slice(0, 6),
      publisher: it.label || it.publisherName || '',
      pubdate: normDate(it.salesDate),
      coverUrl: img,
      keywords: [],
      source: '楽天ブックス',
    };
  } catch (e) {
    lastRakutenError = '楽天API: ' + e.message;
    return null;
  }
}
let lastRakutenError = '';

// MusicBrainz（音楽CDの無料データベース）＋ Cover Art Archive
async function fromMusicBrainz(jan) {
  try {
    const q = encodeURIComponent(`barcode:${jan.replace(/^0(?=\d{12}$)/, '')} OR barcode:${jan}`);
    const res = await fetch(`https://musicbrainz.org/ws/2/release/?query=${q}&fmt=json&limit=5`, {
      headers: { 'User-Agent': 'Hondana/0.3 ( personal home library app )', Accept: 'application/json' },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return null;
    const j = await res.json();
    const rel = (j.releases || []).find(r => r.barcode && r.barcode.replace(/^0+/, '') === jan.replace(/^0+/, '')) || (j.releases || [])[0];
    if (!rel) return null;
    const fmt = ((rel.media || [])[0] || {}).format || '';
    const media = /blu-?ray/i.test(fmt) ? 'Blu-ray' : /dvd/i.test(fmt) ? 'DVD' : 'CD';
    const artists = (rel['artist-credit'] || []).map(a => a.name || (a.artist && a.artist.name)).filter(Boolean);
    const label = (((rel['label-info'] || [])[0] || {}).label || {}).name || '';
    return {
      jan, media,
      title: rel.title || '',
      authors: artists,
      publisher: label,
      pubdate: normDate(rel.date),
      coverUrl: `https://coverartarchive.org/release/${rel.id}/front-500`,
      keywords: [],
      source: 'MusicBrainz',
    };
  } catch (e) {
    return null;
  }
}

async function lookupJan(code, creds) {
  const jan = toJan(code);
  if (!jan) throw new Error('JANコードの形式が正しくありません');
  const [rk, mb] = await Promise.all([fromRakuten(jan, creds), fromMusicBrainz(jan)]);
  const first = rk || mb;
  if (!first) return null;
  const m = { jan, isbn: '', media: (rk && rk.media) || (mb && mb.media) || 'その他', title: '', subtitle: '', authors: [], publisher: '', pubdate: '', keywords: [], coverUrls: [], sources: [] };
  for (const s of [rk, mb]) {
    if (!s) continue;
    m.sources.push(s.source);
    for (const k of ['title', 'subtitle', 'publisher', 'pubdate', 'isbn']) if (!m[k] && s[k]) m[k] = s[k];
    if (!m.authors.length && s.authors.length) m.authors = s.authors;
    if (s.coverUrl) m.coverUrls.push(s.coverUrl);
  }
  if (m.media === '本' && m.isbn) return lookupIsbn(m.isbn, creds); // 本だった
  m.field = mediaField(m.media);
  return m;
}

// 本以外の既定の分野
function mediaField(media) {
  return { CD: '音楽', DVD: '映像', 'Blu-ray': '映像', 'ゲーム': 'ゲーム' }[media] || '';
}

// ---------- シリーズと巻数 ----------
// 上下巻は 1・2、上中下巻は 1・1.5・2（「中」がなければ欠けにしない）
const KANJI_VOL = { '上': 1, '中': 1.5, '下': 2, '前編': 1, '後編': 2, '前篇': 1, '後篇': 2 };
const KANJI_NUM = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };

function toHalf(s) {
  return String(s || '').replace(/[０-９Ａ-Ｚａ-ｚ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/　/g, ' ');
}

function kanjiToNum(k) {
  if (/^\d+$/.test(k)) return Number(k);
  if (k === '十') return 10;
  const m = k.match(/^([一二三四五六七八九])?十([一二三四五六七八九])?$/);
  if (m) return (m[1] ? KANJI_NUM[m[1]] : 1) * 10 + (m[2] ? KANJI_NUM[m[2]] : 0);
  return KANJI_NUM[k] || null;
}

// 書名からシリーズ名と巻数を取り出す。巻数がなければ num = null
function parseVolume(title) {
  const t = toHalf(cleanTitle(title)).trim();
  const tries = [
    [/^(.*?)[\s:：]*[（(]\s*(上|中|下|前編|後編)\s*[)）]$/, 'k'],
    [/^(.*?)\s+(上|中|下|前編|後編|前篇|後篇)(?:巻)?$/, 'k'],
    [/^(.*?)[\s:：]*[（(]\s*(?:第)?(\d{1,4})\s*(?:巻)?\s*[)）]$/, 'n'],
    [/^(.*?)\s*第\s*(\d{1,4}|[一二三四五六七八九十]{1,3})\s*(?:巻|集|部|話|章)$/, 'n'],
    [/^(.*?)\s*(?:vol|volume|book|no)\.?\s*(\d{1,4})$/i, 'n'],
    [/^(.*?)\s*巻\s*(\d{1,4})$/, 'n'],
    [/^(.*?)\s+(\d{1,4})\s*(?:巻)?$/, 'n'],
    [/^(.*?[^\d\s])(\d{1,3})巻$/, 'n'],
  ];
  for (const [re, kind] of tries) {
    const m = t.match(re);
    if (!m || !m[1].trim()) continue;
    const base = m[1].replace(/[\s:：・\-－—]+$/, '').replace(/第$/, '').trim();
    if (base.length < 1) continue;
    if (kind === 'k') return { base, num: KANJI_VOL[m[2]], label: m[2] };
    const num = kanjiToNum(m[2]);
    if (!num || (num >= 1900 && num <= 2100)) continue; // 西暦は巻数にしない
    return { base, num, label: String(num) };
  }
  return { base: t, num: null, label: '' };
}

// 比べるための正規化（空白・記号・大小文字の違いを無視）
function seriesKey(s) {
  return toHalf(s).toLowerCase().replace(/[\s・:：\-－—～~!！?？。、,.'"「」『』【】\[\]()（）]/g, '');
}

// 国立国会図書館（既刊）＋楽天ブックス（発売予定）でシリーズの巻を調べる
async function seriesVolumes(name, author, creds) {
  const key = seriesKey(name);
  const vols = new Map(); // num → info
  const add = (num, info) => {
    if (num == null) return;
    const prev = vols.get(num);
    if (!prev || (!prev.isbn && info.isbn) || (prev.upcoming && !info.upcoming)) vols.set(num, { ...prev, ...info, num });
  };
  const take = (it, upcoming) => {
    // ① 図書館のシリーズ情報（「デルトラ・クエスト ; 3」）で一致 ② 書名の巻数で一致
    const hint = (it.seriesHints || []).find(h => seriesKey(h.name) === key || seriesKey(h.name).includes(key) || key.includes(seriesKey(h.name)));
    let pv = parseVolume(it.title);
    if (hint) pv = { num: hint.num != null ? hint.num : pv.num, label: hint.num != null ? (Number.isInteger(hint.num) ? String(hint.num) : pv.label) : pv.label };
    else if (seriesKey(pv.base) !== key) return;
    // 書名だけで一致したときは著者も確かめる（カナ表記と英字表記の違いは見逃す）
    const sameScript = (a) => CJK.test(a) === CJK.test(author);
    if (!hint && author && it.authors && it.authors.length && it.authors.some(sameScript) &&
        !it.authors.some(a => seriesKey(a).includes(seriesKey(author)) || seriesKey(author).includes(seriesKey(a)))) return;
    add(pv.num, { label: pv.label, title: it.title, isbn: it.isbn || '', pubdate: it.pubdate || '', coverUrl: it.coverUrl || '', upcoming: !!upcoming });
  };
  let ndlOk = false;
  try {
    const params = { any: name.replace(/シリーズ$/, ''), mediatype: '1', cnt: '200' };
    if (author) params.creator = author;
    let items = await ndlSearch(params);
    if (!items.length && author) { delete params.creator; items = await ndlSearch(params); }
    for (const it of items) take(it, false);
    ndlOk = true;
  } catch (_) {}
  let rakutenOk = false;
  if (creds && creds.appId && creds.accessKey) {
    try {
      const q = new URLSearchParams({ applicationId: creds.appId, keyword: [name, author].filter(Boolean).join(' '), booksGenreId: '001', sort: '-releaseDate', format: 'json', formatVersion: '2', hits: '30' });
      const headers = { 'User-Agent': UA, accessKey: creds.accessKey };
      if (creds.referer) { headers.Referer = creds.referer; headers.Origin = creds.referer.replace(/\/+$/, ''); }
      const res = await fetch(`https://openapi.rakuten.co.jp/services/api/BooksTotal/Search/20170404?${q}`, { headers, signal: AbortSignal.timeout(12000) });
      if (res.ok) {
        const j = await res.json();
        const today = new Date().toISOString().slice(0, 10);
        for (const raw of j.Items || []) {
          const it = raw.Item || raw;
          const pub = fullDate(it.salesDate);
          take({
            title: it.title, isbn: toIsbn13(it.isbn), pubdate: pub,
            authors: String(it.author || '').split(/[\/／,、]/).map(cleanAuthor).filter(Boolean),
            coverUrl: (it.largeImageUrl || '').replace(/\?_ex=\d+x\d+/, '?_ex=400x400'),
          }, pub > today);
        }
        rakutenOk = true;
      }
    } catch (_) {}
  }
  if (!ndlOk && !rakutenOk) throw new Error('シリーズの情報を取得できませんでした');
  const volumes = [...vols.values()].sort((a, b) => a.num - b.num);
  return { volumes, checkedAt: new Date().toISOString(), sources: [ndlOk && 'NDL', rakutenOk && '楽天ブックス'].filter(Boolean) };
}

// 著者の本をまとめて取る（シリーズの全巻リストと突き合わせる用）
async function authorWorks(author) {
  if (!author) return [];
  try { return await ndlSearch({ creator: author, mediatype: '1', cnt: '300' }); } catch (_) { return []; }
}

// AI の全巻リストに、図書館・楽天で見つけた ISBN や刊行日を付ける
function mergeCatalog(catalog, found, works) {
  const k = (t) => seriesKey(cleanTitle(t)).replace(/(上|中|下|前編|後編)$/, '');
  const titleMatch = (a, b) => {
    const x = k(a), y = k(b);
    return x.length >= 2 && y.length >= 2 && (x === y || x.includes(y) || y.includes(x));
  };
  const vols = catalog.volumes.map(v => {
    const lab = v.label && !/^\d+$/.test(v.label) ? v.label : '';
    return { num: v.num, label: String(v.num), part: lab, title: lab && !v.title.endsWith(lab) ? `${v.title} ${lab}` : v.title, pubdate: v.year || '', isbn: '', coverUrl: '', side: v.side, upcoming: false };
  });
  const pool = [...found, ...works.map(w => ({ ...w, num: null }))];
  for (const v of vols) {
    const lab = v.part;
    const cands = pool.filter(it => it.title && titleMatch(it.title, v.title) && (!lab || toHalf(it.title).includes(lab) || !/(上|中|下)$/.test(cleanTitle(it.title))));
    const best = cands.find(c => c.isbn) || cands[0];
    if (best) {
      if (best.isbn) v.isbn = best.isbn;
      if (best.pubdate && (!v.pubdate || best.pubdate.slice(0, 4) === v.pubdate.slice(0, 4) || v.pubdate.length <= 4)) v.pubdate = best.pubdate;
      if (best.coverUrl) v.coverUrl = best.coverUrl;
      if (best.upcoming) v.upcoming = true;
    }
  }
  // AI が知らない新しい巻（全巻リストより後の番号）は、図書館・楽天の結果から足す
  const max = Math.max(0, ...vols.map(v => v.num));
  for (const f of found) {
    if (f.num > max && !vols.some(v => v.num === f.num)) vols.push({ ...f, label: f.label || String(f.num) });
  }
  return vols.sort((a, b) => a.num - b.num);
}

// 「2026年12月04日頃」→「2026-12-04」
function fullDate(s) {
  const m = toHalf(s).match(/(\d{4})\D*(\d{1,2})?\D*(\d{1,2})?/);
  if (!m) return '';
  return [m[1], m[2] && m[2].padStart(2, '0'), m[3] && m[3].padStart(2, '0')].filter(Boolean).join('-');
}

// 表紙の候補 URL（上から順に試す）
function coverCandidates(isbn, known = []) {
  const list = [...known];
  if (isbn) {
    list.push(`https://www.hanmoto.com/bd/img/${isbn}.jpg`);
    list.push(`https://ndlsearch.ndl.go.jp/thumbnail/${isbn}.jpg`);
    list.push(`https://cover.openbd.jp/${isbn}.jpg`);
    const i10 = isbn13to10(isbn);
    if (i10) list.push(`https://images-na.ssl-images-amazon.com/images/P/${i10}.09.LZZZZZZZ.jpg`);
  }
  return uniq(list);
}

async function lookupIsbn(isbnInput, creds) {
  const isbn = toIsbn13(isbnInput);
  if (!isbn) throw new Error('ISBNの形式が正しくありません');
  const [obd, ndl, goo, rk] = await Promise.all([fromOpenBD(isbn), fromNDL(isbn), fromGoogle(isbn), fromRakuten(isbn, creds)]);
  const m = merge(obd, ndl, rk, goo);
  if (!m.title) return null;
  m.isbn = isbn;
  m.media = '本';
  m.coverUrls = coverCandidates(isbn, [obd && obd.coverUrl, rk && rk.coverUrl, goo && goo.coverUrl].filter(Boolean));
  return m;
}

// タイトル（＋著者）から探す：背表紙写真の読み取り結果に使う
async function searchByTitle(title, author) {
  const params = { title, mediatype: '1', cnt: '8' };
  if (author) params.creator = author;
  let items = [];
  try { items = await ndlSearch(params); } catch (_) {}
  if (!items.length && author) {
    try { items = await ndlSearch({ title, mediatype: '1', cnt: '8' }); } catch (_) {}
  }
  if (!items.length) {
    try {
      const q = `intitle:${title}` + (author ? `+inauthor:${author}` : '');
      const j = await getJson(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=5`);
      items = (j.items || []).map(v => parseGoogle(v));
    } catch (_) {}
  }
  // ISBN付きを優先し、同じISBNは1つに
  const seen = new Set();
  const out = [];
  for (const it of items.sort((a, b) => (b.isbn ? 1 : 0) - (a.isbn ? 1 : 0))) {
    const key = it.isbn || it.title + '|' + it.publisher;
    if (seen.has(key)) continue;
    seen.add(key);
    it.field = fieldFromNdc(it.ndc) || it.googleField || '';
    out.push(it);
  }
  return out.slice(0, 5);
}

// 画像の縦横を読む（JPEG/PNG/GIF のヘッダから）
function imageSize(buf) {
  try {
    if (buf[0] === 0x89 && buf[1] === 0x50) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    if (buf[0] === 0x47 && buf[1] === 0x49) return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1];
        const len = buf.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
        }
        i += 2 + len;
      }
    }
  } catch (_) {}
  return null;
}

// 表紙画像をローカルに保存し、ファイル名を返す
async function downloadCover(urls, coverDir, baseName) {
  for (const url of urls || []) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(12000) });
      if (!res.ok) continue;
      const type = res.headers.get('content-type') || '';
      if (type && !type.startsWith('image/') && !type.includes('octet-stream')) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 1500) continue; // 「画像なし」の小さなダミー（1x1 GIF など）を除外
      const size = imageSize(buf);
      if (size && (size.w < 40 || size.h < 50)) continue;
      const ext = buf[0] === 0x89 ? 'png' : 'jpg';
      const file = `${baseName}.${ext}`;
      fs.writeFileSync(path.join(coverDir, file), buf);
      return file;
    } catch (_) {}
  }
  return '';
}

module.exports = {
  authorWorks, mergeCatalog, parseVolume, seriesKey, seriesVolumes, fullDate, parseSeriesTitle, isLabelSeries,
  NDC_NAMES, SIZE_HEIGHT, MEDIA, toJan, lookupJan, mediaField, getLastRakutenError: () => lastRakutenError,
  toIsbn13, isbn13to10, isValidIsbn13, ccodeFromBarcode, fieldFromNdc, fieldFromCcode, fieldFromGoogle, sizeFromHeight,
  cleanAuthor, splitAuthors, cleanTitle, joinTitle, parseExtent, parseNdlItem, tagAll, imageSize,
  lookupIsbn, searchByTitle, downloadCover, coverCandidates,
};
