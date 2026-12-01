/* Hondana — 画面 */
// window.api は preload.js が用意する（同名の const を宣言すると Electron では起動時にエラーになる）
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const STATUSES = ['未読', '読書中', '読了', '積読解消待ち', '手放す予定'];
const MEDIA = ['本', 'CD', 'DVD', 'Blu-ray', 'ゲーム', 'その他'];
const MEDIA_ICON = { '本': '📖', CD: '💿', DVD: '📀', 'Blu-ray': '📀', 'ゲーム': '🎮', 'その他': '📦' };
const isBook = (b) => !b.media || b.media === '本';
// 種類に合わせた項目名
const L = (b) => isBook(b)
  ? { author: '著者', publisher: '出版社', code: 'ISBN', title: '書名' }
  : { author: b.media === 'CD' ? 'アーティスト' : '出演・監督', publisher: 'レーベル', code: 'JAN', title: 'タイトル' };
const FIELD_COLORS = {
  '総記': '#6b7b8c', '哲学・宗教': '#7a5c8e', '歴史・地理': '#9a6a3a', '社会科学': '#3f6e8c', '自然科学': '#2f7d6b',
  '技術・工学': '#4d6b3a', '産業': '#8a7a2e', '芸術・スポーツ': '#b0574a', '言語': '#5b6fb0', '文学': '#a2486e', '未分類': '#8f8070',
  '音楽': '#3a6f8f', '映像': '#5a4a7a',
};

const state = {
  data: null,
  view: 'books',            // books | inbox | stats | index
  indexTab: 'authors',      // authors | publishers | keywords
  indexSort: 'count',
  filters: {},              // field, location, status, author, publisher, keyword
  q: '',
  sort: 'added',
  layout: localStorage.getItem('layout') || 'grid',
  selected: null,
  pendingRender: false,
};

// ---------------- ユーティリティ ----------------
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function hashColor(s) {
  if (FIELD_COLORS[s]) return FIELD_COLORS[s];
  let h = 0;
  for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `hsl(${h % 360} 32% 42%)`;
}
function coverUrl(file) {
  if (!file || !state.data) return '';
  return 'file://' + encodeURI(state.data.coverDir + '/' + file).replace(/#/g, '%23').replace(/\?/g, '%3F');
}
function coverHtml(b) {
  const url = coverUrl(b.cover);
  if (url) return `<img src="${esc(url)}" loading="lazy" alt="" class="${isBook(b) ? '' : 'fit'}">`;
  const color = hashColor(b.field || '未分類');
  return `<div class="ph" style="background:${color}">${isBook(b) ? '' : `<div class="a">${MEDIA_ICON[b.media] || ''} ${esc(b.media)}</div>`}<div class="t">${esc(b.title || '（無題）')}</div><div class="a">${esc((b.authors || []).join('、'))}</div></div>`;
}
function splitList(s) {
  return String(s || '').split(/[、,，;；\n]/).map(x => x.trim()).filter(Boolean);
}
function cleanErr(e) {
  return String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
// 想定外のエラーも画面に出す（「押しても何も起きない」を防ぐ）
window.addEventListener('error', (e) => toast('エラー：' + cleanErr(e.error || e.message), 6000));
window.addEventListener('unhandledrejection', (e) => toast('エラー：' + cleanErr(e.reason), 6000));

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, ms);
}
function locationOptions(current) {
  const locs = state.data.locations || [];
  const all = current && !locs.includes(current) ? [...locs, current] : locs;
  return `<option value="">（置き場所なし）</option>` + all.map(l => `<option ${l === current ? 'selected' : ''}>${esc(l)}</option>`).join('');
}
function fieldOptions(current) {
  const fs = state.data.fields || [];
  const all = current && !fs.includes(current) ? [...fs, current] : fs;
  return all.map(f => `<option ${f === current ? 'selected' : ''}>${esc(f)}</option>`).join('');
}
async function fileToDataUrl(file, maxSide = 2600) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const s = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * s);
    c.height = Math.round(img.naturalHeight * s);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.88);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---------------- データ ----------------
async function refresh() {
  state.data = await api.getAll();
  if (state.selected && !state.data.books.find(b => b.id === state.selected)) state.selected = null;
  const ae = document.activeElement;
  const editing = ae && ['INPUT', 'TEXTAREA', 'SELECT'].includes(ae.tagName) && (ae.closest('#content') || ae.closest('#drawer'));
  renderSidebar();
  if (editing) { state.pendingRender = true; return; }
  render();
}
document.addEventListener('focusout', () => {
  setTimeout(() => {
    const ae = document.activeElement;
    const editing = ae && ['INPUT', 'TEXTAREA', 'SELECT'].includes(ae.tagName) && (ae.closest('#content') || ae.closest('#drawer'));
    if (state.pendingRender && !editing) { state.pendingRender = false; render(); }
  }, 50);
});

function filteredBooks() {
  const f = state.filters;
  const q = state.q.trim().toLowerCase();
  let list = state.data.books.filter(b => {
    if (f.field && (b.field || '未分類') !== f.field) return false;
    if (f.location !== undefined && (b.location || '') !== f.location) return false;
    if (f.status && b.status !== f.status) return false;
    if (f.author && !(b.authors || []).includes(f.author)) return false;
    if (f.publisher && b.publisher !== f.publisher) return false;
    if (f.keyword && !(b.keywords || []).includes(f.keyword)) return false;
    if (f.media && (b.media || '本') !== f.media) return false;
    if (f.series && b.seriesName !== f.series) return false;
    if (q) {
      const hay = [b.title, b.subtitle, (b.authors || []).join(' '), b.publisher, (b.keywords || []).join(' '), b.isbn, b.jan, b.media, b.seriesName, b.note, b.location, b.field].join(' ').toLowerCase();
      if (!q.split(/\s+/).every(w => hay.includes(w))) return false;
    }
    return true;
  });
  const coll = new Intl.Collator('ja');
  const by = {
    added: (a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''),
    title: (a, b) => coll.compare(a.title, b.title),
    author: (a, b) => coll.compare((a.authors || [])[0] || '￿', (b.authors || [])[0] || '￿'),
    pubdate: (a, b) => (b.pubdate || '').localeCompare(a.pubdate || ''),
    field: (a, b) => coll.compare(a.field || '', b.field || '') || coll.compare(a.title, b.title),
    series: (a, b) => coll.compare(a.seriesName || '\uffff' + a.title, b.seriesName || '\uffff' + b.title) || (Number(a.volume) || 0) - (Number(b.volume) || 0),
  }[state.sort];
  return list.sort(by);
}

function setFilter(key, value) {
  state.view = 'books';
  if (value === null) delete state.filters[key];
  else state.filters[key] = value;
  render();
  renderSidebar();
}

// ---------------- サイドバー ----------------
function renderSidebar() {
  const d = state.data;
  const s = d.stats;
  const f = state.filters;
  const busy = d.jobs.some(j => !['done', 'error'].includes(j.status));
  const item = (label, n, on, attrs, extra = '') =>
    `<div class="side-item ${on ? 'on' : ''}" ${attrs}><span class="label">${extra}${esc(label)}</span><span class="n">${n}</span></div>`;
  const noFilter = !Object.keys(f).length;
  let h = '';
  h += `<div class="side-h">本棚</div>`;
  h += item('すべての本', `${s.total}冊`, state.view === 'books' && noFilter, 'data-act="all"');
  h += `<div class="side-item ${state.view === 'inbox' ? 'on' : ''}" data-act="inbox"><span class="label">取り込み待ち ${busy ? '<span class="spin"></span>' : ''}</span>${s.inbox ? `<span class="n badge">${s.inbox}</span>` : '<span class="n">0</span>'}</div>`;
  h += item('統計', '', state.view === 'stats', 'data-act="stats"');
  const seriesNames = new Set(d.books.map(b => b.seriesName).filter(Boolean));
  const newsCount = seriesNames.size ? computeSeries().filter(x => x.newer.length || x.upcoming.length).length : 0;
  h += `<div class="side-item ${state.view === 'series' ? 'on' : ''}" data-act="series"><span class="label">シリーズ</span>${newsCount ? `<span class="n badge" title="新刊・発売予定のあるシリーズ">新${newsCount}</span>` : `<span class="n">${seriesNames.size || ''}</span>`}</div>`;
  h += item('本棚と並べ方', (d.shelves || []).length ? `${d.shelves.length}台` : '', state.view === 'shelf', 'data-act="shelf"');

  const mediaCounts = new Map((s.media || []).map(x => [x.name, x.n]));
  if ([...mediaCounts.keys()].some(m => m !== '本')) {
    h += `<div class="side-h">種類</div>`;
    for (const name of MEDIA) {
      if (!mediaCounts.get(name)) continue;
      h += item(name, mediaCounts.get(name), state.view === 'books' && f.media === name, `data-media="${esc(name)}"`, `<span style="margin-right:6px">${MEDIA_ICON[name]}</span>`);
    }
  }
  h += `<div class="side-h">分野</div>`;
  const fieldCounts = new Map(s.fields.map(x => [x.name, x.n]));
  const fieldNames = [...new Set([...s.fields.map(x => x.name)])];
  for (const name of fieldNames) {
    h += item(name, fieldCounts.get(name) || 0, state.view === 'books' && f.field === name, `data-field="${esc(name)}"`, `<span class="dot" style="background:${hashColor(name)}"></span>`);
  }

  h += `<div class="side-h">置き場所 <button data-act="add-location" title="置き場所を追加">＋</button></div>`;
  const locCounts = new Map(s.locations.map(x => [x.name, x.n]));
  for (const name of d.locations) {
    h += item(name, locCounts.get(name) || 0, state.view === 'books' && f.location === name, `data-location="${esc(name)}"`);
  }
  if (locCounts.get('置き場所なし')) h += item('置き場所なし', locCounts.get('置き場所なし'), state.view === 'books' && f.location === '', 'data-location=""');

  h += `<div class="side-h">読書状態</div>`;
  const stCounts = new Map(s.statuses.map(x => [x.name, x.n]));
  for (const name of STATUSES) {
    if (!stCounts.get(name) && !['未読', '読書中', '読了'].includes(name)) continue;
    h += item(name, stCounts.get(name) || 0, state.view === 'books' && f.status === name, `data-status="${esc(name)}"`);
  }

  h += `<div class="side-h">索引</div>`;
  h += item('著者', s.authors.length, state.view === 'index' && state.indexTab === 'authors', 'data-index="authors"');
  h += item('出版社', s.publishers.length, state.view === 'index' && state.indexTab === 'publishers', 'data-index="publishers"');
  h += item('キーワード', s.keywords.length, state.view === 'index' && state.indexTab === 'keywords', 'data-index="keywords"');

  const sb = $('#sidebar');
  sb.innerHTML = h;
  sb.onclick = async (e) => {
    const el = e.target.closest('[data-act],[data-field],[data-location],[data-status],[data-index],[data-media]');
    if (!el) return;
    const ds = el.dataset;
    if (ds.act === 'all') { state.filters = {}; state.q = ''; $('#q').value = ''; state.view = 'books'; }
    else if (ds.act === 'inbox') state.view = 'inbox';
    else if (ds.act === 'stats') state.view = 'stats';
    else if (ds.act === 'shelf') state.view = 'shelf';
    else if (ds.act === 'series') { state.view = 'series'; state.seriesOpen = null; }
    else if (ds.act === 'add-location') { promptModal('置き場所を追加', '例：リビングの山、段ボール1、寝室の本棚2段目', async (v) => { await api.addLocation(v); }); return; }
    else if (ds.media !== undefined) { state.view = 'books'; state.filters = { media: ds.media }; }
    else if (ds.field !== undefined) { state.view = 'books'; state.filters = { field: ds.field }; }
    else if (ds.location !== undefined) { state.view = 'books'; state.filters = { location: ds.location }; }
    else if (ds.status !== undefined) { state.view = 'books'; state.filters = { status: ds.status }; }
    else if (ds.index) { state.view = 'index'; state.indexTab = ds.index; }
    render();
    renderSidebar();
  };
}

// ---------------- メイン ----------------
function render() {
  const c = $('#content');
  if (!state.data) return;
  if (state.view === 'inbox') renderInbox(c);
  else if (state.view === 'shelf') renderShelf(c);
  else if (state.view === 'series') renderSeries(c);
  else if (state.view === 'stats') renderStats(c);
  else if (state.view === 'index') renderIndex(c);
  else renderBooks(c);
  renderBulk();
  renderDrawer();
}

// まとめて処理の進み具合（表紙探し・AI分類）
function renderBulk() {
  const b = state.data.bulk || {};
  let bar = $('#bulk');
  if (!b.running && !b.result) { if (bar) bar.remove(); return; }
  if (!bar) { bar = document.createElement('div'); bar.id = 'bulk'; bar.className = 'bulk'; $('#content').prepend(bar); }
  else if (bar.parentElement !== $('#content') || $('#content').firstElementChild !== bar) $('#content').prepend(bar);
  bar.innerHTML = b.running
    ? `<span class="spin"></span> ${esc(b.label)}… ${b.done}/${b.total}<span class="track"><span class="fill" style="width:${b.total ? (b.done / b.total) * 100 : 0}%"></span></span>`
    : `✓ ${esc(b.result)} <button class="ghost" id="bulk-x">✕</button>`;
  const x = $('#bulk-x', bar);
  if (x) x.onclick = () => { state.data.bulk.result = ''; bar.remove(); };
}

const FILTER_LABEL = { series: 'シリーズ', media: '種類', field: '分野', location: '置き場所', status: '状態', author: '著者', publisher: '出版社', keyword: 'キーワード' };

function renderBooks(c) {
  const list = filteredBooks();
  const chips = Object.entries(state.filters).map(([k, v]) =>
    `<span class="chip">${FILTER_LABEL[k]}：${esc(v === '' ? 'なし' : v)}<button data-unfilter="${k}">×</button></span>`).join('');
  const title = state.filters.series || state.filters.media || state.filters.field || state.filters.location || state.filters.author || state.filters.publisher || state.filters.keyword || state.filters.status || 'すべての本';
  const copies = list.reduce((s, b) => s + (b.copies || 1), 0);
  const noCover = state.data.books.filter(b => !b.cover).length;
  const unclassified = list.filter(b => (b.field || '未分類') === '未分類').length;
  const busy = state.data.bulk && state.data.bulk.running;
  const extras = [
    noCover && !busy ? `<button id="find-covers" title="表紙のない本の表紙をもう一度探します">🖼 表紙を探す（${noCover}冊）</button>` : '',
    unclassified && !busy ? `<button id="ai-classify" title="書名・著者から分野を推定します（Claude API キーが必要）">✨ 未分類${unclassified}冊の分野をAIで推定</button>` : '',
  ].join('');
  let h = `<div class="toolbar">
    <h2>${esc(title === '' ? '置き場所なし' : title)}</h2><span class="count">${list.length}タイトル${copies !== list.length ? `・${copies}冊` : ''}</span>
    ${chips}
    <span class="spacer"></span>
    ${extras}
    <select id="sort">
      <option value="added">登録が新しい順</option><option value="title">書名順</option><option value="author">著者順</option>
      <option value="pubdate">出版が新しい順</option><option value="field">分野順</option><option value="series">シリーズ・巻順</option>
    </select>
    <div class="seg"><button data-layout="grid" class="${state.layout === 'grid' ? 'on' : ''}">表紙</button><button data-layout="list" class="${state.layout === 'list' ? 'on' : ''}">リスト</button></div>
  </div>`;

  h += dailyCard();
  if (!state.data.books.length) {
    h += `<div class="empty"><div class="big">まだ本がありません</div>
      右上の「📱 スマホで取り込む」から、積んである本の裏表紙や CD・DVD のケース裏のバーコードを撮ってみてください。<br>
      1枚の写真に何冊写っていても読み取ります。背表紙の写真からも取り込めます（設定で Claude API キーが必要）。<br>
      Mac に保存した写真をこの画面にドロップしても取り込めます。</div>`;
  } else if (!list.length) {
    h += `<div class="empty">条件に合う本がありません</div>`;
  } else if (state.layout === 'grid') {
    h += `<div class="grid">` + list.map(b => `
      <div class="book ${state.selected === b.id ? 'sel' : ''}" data-id="${b.id}">
        <div class="cover-wrap">${coverHtml(b)}${(b.copies || 1) > 1 ? `<span class="copies">×${b.copies}</span>` : ''}${!isBook(b) && b.cover ? `<span class="media-tag">${esc(b.media)}</span>` : ''}</div>
        <div class="meta"><div class="t">${esc(b.title)}</div><div class="a">${esc((b.authors || []).join('、'))}</div></div>
      </div>`).join('') + `</div>`;
  } else {
    h += `<table class="list"><thead><tr><th></th><th>書名</th><th>著者・アーティスト</th><th>出版社・レーベル</th><th>年</th><th>分野</th><th>キーワード</th><th>置き場所</th><th>状態</th></tr></thead><tbody>` +
      list.map(b => `<tr data-id="${b.id}" class="${state.selected === b.id ? 'sel' : ''}">
        <td><div class="mini">${b.cover ? `<img src="${esc(coverUrl(b.cover))}" loading="lazy">` : ''}</div></td>
        <td>${isBook(b) ? '' : `<span class="tag">${esc(b.media)}</span>`}<b>${esc(b.title)}</b>${b.subtitle ? `<div class="tag" style="background:none;padding:0">${esc(b.subtitle)}</div>` : ''}</td>
        <td>${esc((b.authors || []).join('、'))}</td><td>${esc(b.publisher)}</td><td>${esc((b.pubdate || '').slice(0, 4))}</td>
        <td><span class="dot" style="background:${hashColor(b.field)}"></span>${esc(b.field)}</td>
        <td>${(b.keywords || []).slice(0, 4).map(k => `<span class="tag">${esc(k)}</span>`).join('')}</td>
        <td>${esc(b.location)}</td><td>${esc(b.status)}${(b.copies || 1) > 1 ? ` ×${b.copies}` : ''}</td></tr>`).join('') + `</tbody></table>`;
  }
  c.innerHTML = h;
  $('#sort', c).value = state.sort;
  bindDaily(c);
  const fc = $('#find-covers', c);
  if (fc) fc.onclick = () => api.refreshAll(true);
  const ac = $('#ai-classify', c);
  if (ac) ac.onclick = async () => {
    if (!state.data.settings.hasApiKey) { toast('設定で Claude API キーを入れると使えます'); openSettings(); return; }
    const ids = list.filter(b => (b.field || '未分類') === '未分類').map(b => b.id);
    try { await api.aiClassify(ids); } catch (e) { toast(cleanErr(e), 5000); }
  };
  $('#sort', c).onchange = (e) => { state.sort = e.target.value; render(); };
  c.onclick = (e) => {
    const un = e.target.closest('[data-unfilter]');
    if (un) { setFilter(un.dataset.unfilter, null); return; }
    const lay = e.target.closest('[data-layout]');
    if (lay) { state.layout = lay.dataset.layout; localStorage.setItem('layout', state.layout); render(); return; }
    const card = e.target.closest('[data-id]');
    if (card) { state.selected = state.selected === card.dataset.id ? null : card.dataset.id; render(); }
  };
}

// ---------------- 今日のおすすめ ----------------
function dailyCard() {
  const d = state.data.daily;
  const noFilter = !Object.keys(state.filters).length && !state.q.trim();
  if (!d || !noFilter || !d.picks || !d.picks.length) return '';
  if (localStorage.getItem('hideDaily') === d.date) {
    return `<div class="daily-mini"><button class="ghost" id="daily-show">📖 今日のおすすめを表示</button></div>`;
  }
  const items = d.picks.map(p => ({ ...p, b: state.data.books.find(x => x.id === p.id) })).filter(p => p.b);
  if (!items.length) return '';
  const [main, ...alts] = items;
  const b = main.b;
  return `<div class="daily">
    <div class="cover-wrap" data-daily-open="${b.id}">${coverHtml(b)}</div>
    <div class="dbody">
      <div class="dhead">📖 今日の一冊 <span class="hint">${esc(d.date)}${d.mode === 'ai' ? '・AIのおすすめ' : ''}</span>
        <span style="flex:1"></span><button class="ghost" id="daily-reroll" title="ほかの本を選び直す">↻ ほかの本にする</button><button class="ghost" id="daily-hide" title="今日は隠す">✕</button></div>
      <div class="dtitle" data-daily-open="${b.id}">${esc(b.title)}</div>
      <div class="sub">${esc((b.authors || []).join('、'))}${b.seriesName ? `・${esc(b.seriesName)}${b.volume != null ? ` ${esc(b.volumeLabel || b.volume)}巻` : ''}` : ''}</div>
      <p class="dreason">${esc(main.reason)}</p>
      <div class="row-btns" style="margin-top:4px">
        ${b.status === '読書中' ? '<span class="tag">読書中</span>' : `<button class="primary" data-daily-start="${b.id}">読み始める</button>`}
        <button data-daily-open="${b.id}">詳しく</button>
      </div>
      ${alts.length ? `<div class="dalts">ほかには：${alts.map(a => `<span class="dalt" data-daily-open="${a.b.id}" title="${esc(a.reason)}">${esc(a.b.title)}</span>`).join('')}</div>` : ''}
    </div></div>`;
}

function bindDaily(c) {
  const rr = $('#daily-reroll', c);
  if (rr) rr.onclick = async (e) => { e.stopPropagation(); rr.disabled = true; rr.textContent = '選んでいます…'; try { await api.daily(true); } catch (err) { toast(cleanErr(err)); } };
  const hd = $('#daily-hide', c);
  if (hd) hd.onclick = (e) => { e.stopPropagation(); localStorage.setItem('hideDaily', state.data.daily.date); render(); };
  const sh = $('#daily-show', c);
  if (sh) sh.onclick = (e) => { e.stopPropagation(); localStorage.removeItem('hideDaily'); render(); };
  $$('[data-daily-start]', c).forEach(el => el.onclick = async (e) => { e.stopPropagation(); await api.updateBook(el.dataset.dailyStart, { status: '読書中' }); toast('読書中にしました。楽しんで！'); });
  $$('[data-daily-open]', c).forEach(el => el.onclick = (e) => { e.stopPropagation(); state.selected = el.dataset.dailyOpen; render(); });
}

// ---------------- 詳細（右側） ----------------
function renderDrawer() {
  const dr = $('#drawer');
  const b = state.view === 'books' && state.selected && state.data.books.find(x => x.id === state.selected);
  if (!b) { dr.hidden = true; return; }
  dr.hidden = false;
  dr.innerHTML = `
    <button class="ghost close-x" id="dr-close">✕</button>
    <div class="head">
      <div class="cover-wrap pick" id="dr-cover" title="クリックで表紙の画像を選ぶ（ドロップも可）">${coverHtml(b)}<span class="pick-label">表紙を変更</span></div>
      <div><h3>${esc(b.title)}</h3><div class="sub">${esc((b.authors || []).join('、'))}</div><div class="sub">${esc(b.publisher)} ${esc(b.pubdate)}</div>${b.series ? `<div class="sub">${esc(b.series)}</div>` : ''}${b.fieldByAI ? '<div class="sub">分野はAIの推定です</div>' : ''}${b.seriesByAI && !b.seriesManual ? '<div class="sub">シリーズはAIがまとめました</div>' : ''}</div>
    </div>
    <div class="form">
      <label>種類</label><select data-k="media">${MEDIA.map(x => `<option ${x === (b.media || '本') ? 'selected' : ''}>${x}</option>`).join('')}</select>
      <label>${L(b).title}</label><input data-k="title" value="${esc(b.title)}">
      <label>副題</label><input data-k="subtitle" value="${esc(b.subtitle)}">
      <label>シリーズ</label><div style="display:flex;gap:6px"><input data-k="seriesName" value="${esc(b.seriesName || '')}" list="dl-series" placeholder="なし" style="flex:1"><input data-k="volume" value="${esc(b.volumeLabel || (b.volume != null ? b.volume : ''))}" placeholder="巻" style="width:56px"></div>
      <label>${L(b).author}</label><input data-k="authors" value="${esc((b.authors || []).join('、'))}" placeholder="「、」区切り">
      <label>${L(b).publisher}</label><input data-k="publisher" value="${esc(b.publisher)}" list="dl-pub">
      <label>出版年月</label><input data-k="pubdate" value="${esc(b.pubdate)}" placeholder="2024-05">
      ${isBook(b) ? `<label>ISBN</label><input data-k="isbn" value="${esc(b.isbn)}">` : `<label>JAN</label><input data-k="jan" value="${esc(b.jan)}">`}
      <label>分野</label><div style="display:flex;gap:6px"><select data-k="field" style="flex:1">${fieldOptions(b.field)}</select><button id="dr-newfield" title="分野を追加">＋</button></div>
      ${isBook(b) ? `<label>NDC</label><input data-k="ndc" value="${esc(b.ndc)}" placeholder="日本十進分類 例 913.6">` : ''}
      <label>キーワード</label><input data-k="keywords" value="${esc((b.keywords || []).join('、'))}" placeholder="「、」区切り">
      <label>置き場所</label><select data-k="location">${locationOptions(b.location)}</select>
      <label>状態</label><select data-k="status">${STATUSES.map(s => `<option ${s === b.status ? 'selected' : ''}>${s}</option>`).join('')}</select>
      ${isBook(b) ? '' : `<label>枚数</label><input data-k="discs" type="number" min="1" value="${b.discs || 1}">`}
      ${!isBook(b) ? '' : `<label>判型</label><select data-k="size"><option value="">自動（${esc(b.heightCm ? b.heightCm + 'cm' : '不明')}）</option>${['文庫', '新書', '四六判', 'A5', '菊判', 'B5', '大型'].map(x => `<option ${x === b.size ? 'selected' : ''}>${x}</option>`).join('')}</select>`}
      <label>冊数</label><input data-k="copies" type="number" min="1" value="${b.copies || 1}">
      <label>メモ</label><textarea data-k="note">${esc(b.note)}</textarea>
    </div>
    <datalist id="dl-series">${[...new Set(state.data.books.map(x => x.seriesName).filter(Boolean))].map(n => `<option>${esc(n)}</option>`).join('')}</datalist>
    <datalist id="dl-pub">${state.data.stats.publishers.map(p => `<option>${esc(p.name)}</option>`).join('')}</datalist>
    <div class="row-btns">
      ${(b.authors || []).map(a => `<button class="ghost" data-go-author="${esc(a)}">${esc(a)} の本</button>`).join('')}
      ${b.seriesName ? `<button class="ghost" data-go-series="${esc(b.seriesName)}">📚 ${esc(b.seriesName)}</button>` : ''}
      ${b.publisher ? `<button class="ghost" data-go-pub="${esc(b.publisher)}">${esc(b.publisher)} の本</button>` : ''}
    </div>
    <div class="row-btns">
      ${b.isbn ? '<button id="dr-relookup">書誌を取り直す</button>' : ''}
      <span style="flex:1"></span>
      <button class="danger" id="dr-delete">削除</button>
    </div>
    <div class="sub" style="margin-top:12px">登録 ${esc((b.addedAt || '').slice(0, 10))}${b.sources ? '・情報元 ' + esc(b.sources.join(', ')) : ''}</div>`;

  $$('[data-k]', dr).forEach(el => {
    el.onchange = async () => {
      const k = el.dataset.k;
      let v = el.value;
      if (k === 'authors' || k === 'keywords') v = splitList(v);
      if (k === 'copies' || k === 'discs') v = Math.max(1, Number(v) || 1);
      const patch = { [k]: v };
      // 種類を変えたら、分野が既定（音楽・映像・未分類）のときだけ合わせる
      if (k === 'media') {
        const def = { CD: '音楽', DVD: '映像', 'Blu-ray': '映像', 'ゲーム': 'ゲーム' }[v];
        if (def && ['未分類', '音楽', '映像', 'ゲーム'].includes(b.field || '未分類')) patch.field = def;
      }
      await api.updateBook(b.id, patch);
    };
  });
  $('#dr-close').onclick = () => { state.selected = null; render(); };
  const pickCover = async (file) => {
    if (!file || !file.type.startsWith('image/')) return;
    await api.setCover(b.id, await fileToDataUrl(file, 900));
    toast('表紙を変更しました');
  };
  const dc = $('#dr-cover');
  dc.onclick = () => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/*';
    inp.onchange = () => pickCover(inp.files[0]);
    inp.click();
  };
  dc.ondragover = (e) => { e.preventDefault(); e.stopPropagation(); };
  dc.ondrop = (e) => { e.preventDefault(); e.stopPropagation(); dragDepth = 0; $('#dropzone').hidden = true; pickCover(e.dataTransfer.files[0]); };
  $('#dr-newfield').onclick = () => promptModal('分野を追加', '例：機械学習、料理、絵本', async (v) => {
    await api.addField(v);
    await api.updateBook(b.id, { field: v });
  });
  $('#dr-delete').onclick = async () => {
    if (!confirm(`「${b.title}」を削除しますか？`)) return;
    await api.deleteBook(b.id);
    state.selected = null;
  };
  const rl = $('#dr-relookup');
  if (rl) rl.onclick = async () => {
    rl.disabled = true; rl.textContent = '取得中…';
    try { await api.relookupBook(b.id); toast('書誌情報を更新しました'); }
    catch (e) { toast(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); rl.disabled = false; rl.textContent = '書誌を取り直す'; }
  };
  dr.onclick = (e) => {
    const a = e.target.closest('[data-go-author]');
    if (a) { state.filters = { author: a.dataset.goAuthor }; state.view = 'books'; render(); renderSidebar(); }
    const gs = e.target.closest('[data-go-series]');
    if (gs) { state.view = 'series'; state.seriesOpen = gs.dataset.goSeries; render(); renderSidebar(); return; }
    const p = e.target.closest('[data-go-pub]');
    if (p) { state.filters = { publisher: p.dataset.goPub }; state.view = 'books'; render(); renderSidebar(); }
  };
}

// ---------------- 取り込み待ち ----------------
const JOB_ST = { queued: '待機中', reading: '読み取り中', searching: '検索中', done: '完了', error: 'エラー' };

function renderInbox(c) {
  const d = state.data;
  const items = d.inbox;
  const addable = items.filter(it => it.status === 'ready' && !it.duplicateOf && it.book && it.book.title).length;
  let h = `<div class="toolbar"><h2>取り込み待ち</h2><span class="count">${items.length}件</span><span class="spacer"></span>
    ${d.jobs.some(j => ['done', 'error'].includes(j.status)) ? '<button class="ghost" id="clear-jobs">処理履歴を消す</button>' : ''}
    <button class="primary" id="accept-all" ${addable ? '' : 'disabled'}>確認済みとしてまとめて追加（${addable}冊）</button></div>`;
  if (d.jobs.length) {
    h += `<div class="jobs">` + d.jobs.map(j => `<div class="job ${j.status}">
      <span class="st">${['queued', 'reading', 'searching'].includes(j.status) ? '<span class="spin"></span> ' : ''}${JOB_ST[j.status] || j.status}</span>
      <span class="msg">${j.mode === 'spine' ? '背表紙' : 'バーコード'}${j.location ? '・' + esc(j.location) : ''}：${esc(j.message)}</span>
      <span class="sub" style="color:var(--ink-3);font-size:11px">${new Date(j.createdAt).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}</span></div>`).join('') + `</div>`;
  }
  if (!items.length) {
    h += `<div class="empty"><div class="big">取り込み待ちの本はありません</div>スマホで写真を撮ると、ここに候補が並びます。内容を確認して本棚に追加してください。</div>`;
  } else {
    h += `<div class="inbox">` + items.map(it => {
      const b = it.book || {};
      const cands = it.candidates || [];
      return `<div class="icard ${it.status === 'notfound' ? 'notfound' : ''}" data-iid="${it.id}">
        <div class="cover-wrap">${coverHtml(b)}</div>
        <div class="body">
          <div class="line-t"><select data-b="media" class="media-sel">${MEDIA.map(x => `<option ${x === (b.media || '本') ? 'selected' : ''}>${MEDIA_ICON[x]} ${x}</option>`).join('')}</select>
          <input class="title" data-b="title" value="${esc(b.title)}" placeholder="${L(b).title}"></div>
          <div class="two">
            <input data-b="authors" value="${esc((b.authors || []).join('、'))}" placeholder="${L(b).author}（「、」区切り）">
            <input data-b="publisher" value="${esc(b.publisher)}" placeholder="${L(b).publisher}">
          </div>
          <div class="two">
            <select data-b="field">${fieldOptions(b.field || '未分類')}</select>
            <select data-loc>${locationOptions(it.location)}</select>
          </div>
          <input data-b="keywords" value="${esc((b.keywords || []).join('、'))}" placeholder="キーワード（「、」区切り）">
          <div class="info">${[b.isbn && 'ISBN ' + b.isbn, b.jan && 'JAN ' + b.jan, b.pubdate, b.ndc && 'NDC ' + b.ndc, it.detected && `読み取り：「${it.detected.title}」${it.detected.author ? ' ' + it.detected.author : ''}`].filter(Boolean).map(esc).join('・')}</div>
          ${it.message ? `<div class="note">${esc(it.message)}</div>` : ''}
          ${it.duplicateOf ? `<div class="note">すでに本棚にあります（${esc(it.duplicateOf.title)}・${it.duplicateOf.copies}冊）。追加すると冊数が増えます</div>` : ''}
          ${cands.length > 1 ? `<select data-cand><option value="">別の候補を選ぶ…</option>${cands.map((x, i) => `<option value="${i}" ${it.chosen === i ? 'selected' : ''}>${esc(x.title)}／${esc((x.authors || []).join('、'))}／${esc(x.publisher)} ${esc((x.pubdate || '').slice(0, 4))}</option>`).join('')}</select>` : ''}
          <div class="btns"><button class="ghost" data-reject>除外</button><button class="primary" data-accept>${it.duplicateOf ? '冊数を増やす' : '本棚に追加'}</button></div>
        </div></div>`;
    }).join('') + `</div>`;
  }
  c.innerHTML = h;
  const aa = $('#accept-all', c);
  if (aa) aa.onclick = async () => { const n = await api.acceptAll(); toast(`${n}冊を本棚に追加しました`); };
  const cj = $('#clear-jobs', c);
  if (cj) cj.onclick = () => api.clearJobs();

  $$('.icard', c).forEach(card => {
    const id = card.dataset.iid;
    $$('[data-b]', card).forEach(el => {
      el.onchange = () => {
        const k = el.dataset.b;
        let v = el.value;
        if (k === 'authors' || k === 'keywords') v = splitList(v);
        const patch = { [k]: v };
        if (k === 'media') {
          v = v.replace(/^\S+\s/, ''); patch.media = v;
          const def = { CD: '音楽', DVD: '映像', 'Blu-ray': '映像', 'ゲーム': 'ゲーム' }[v];
          if (def) patch.field = def;
        }
        const extra = k === 'title' && v ? { status: 'ready' } : {};
        api.updateInbox(id, patch, extra);
      };
    });
    $('[data-loc]', card).onchange = (e) => api.updateInbox(id, {}, { location: e.target.value });
    const cs = $('[data-cand]', card);
    if (cs) cs.onchange = async (e) => { if (e.target.value !== '') { cs.disabled = true; await api.chooseCandidate(id, Number(e.target.value)); } };
    $('[data-reject]', card).onclick = () => api.rejectInbox(id);
    $('[data-accept]', card).onclick = async () => {
      const t = $('[data-b="title"]', card).value.trim();
      if (!t) { toast('書名を入れてください'); return; }
      await api.acceptInbox(id, {});
    };
  });
}

// ---------------- 統計 ----------------
function bars(list, key, limit = 12) {
  if (!list.length) return '<div class="sub" style="color:var(--ink-3)">まだデータがありません</div>';
  const max = Math.max(...list.map(x => x.n));
  return list.slice(0, limit).map(x => `<div class="bar-row" data-f="${key}" data-v="${esc(x.name)}" title="${esc(x.name)}：${x.n}冊">
    <span class="name">${key === 'field' ? `<span class="dot" style="background:${hashColor(x.name)}"></span>` : ''}${esc(x.name)}</span>
    <span class="track"><span class="fill" style="display:block;width:${(x.n / max) * 100}%;${key === 'field' ? `background:${hashColor(x.name)}` : ''}"></span></span>
    <span class="num">${x.n}</span></div>`).join('') + (list.length > limit ? `<div class="sub" style="color:var(--ink-3);margin-top:4px">ほか ${list.length - limit} 件</div>` : '');
}

function renderStats(c) {
  const s = state.data.stats;
  const read = (s.statuses.find(x => x.name === '読了') || {}).n || 0;
  let h = `<div class="toolbar"><h2>統計</h2><span class="count">どの分野のどんな本がどれだけあるか</span></div>
  <div class="kpis">
    <div class="kpi"><div class="v">${s.total}</div><div class="l">冊（${s.titles}タイトル）</div></div>
    <div class="kpi"><div class="v">${s.authors.length}</div><div class="l">著者</div></div>
    <div class="kpi"><div class="v">${s.publishers.length}</div><div class="l">出版社</div></div>
    <div class="kpi"><div class="v">${s.total ? Math.round(read / s.total * 100) : 0}<span style="font-size:16px">%</span></div><div class="l">読了率（${read}冊）</div></div>
  </div>
  <div class="panels">
    <div class="panel"><h4>分野別</h4>${bars(s.fields, 'field', 20)}</div>
    <div class="panel"><h4>置き場所別</h4>${bars(s.locations.map(x => ({ ...x, name: x.name })), 'location', 15)}</div>
    <div class="panel"><h4>よく持っている著者</h4>${bars(s.authors, 'author', 15)}</div>
    <div class="panel"><h4>よく持っている出版社</h4>${bars(s.publishers, 'publisher', 15)}</div>
    <div class="panel"><h4>読書状態</h4>${bars(s.statuses, 'status', 10)}</div>
    ${(s.media || []).some(x => x.name !== '本') ? `<div class="panel"><h4>種類別</h4>${bars(s.media, 'media', 10)}</div>` : ''}
    <div class="panel"><h4>キーワード</h4><div class="cloud">${s.keywords.slice(0, 60).map(k => {
      const max = s.keywords[0].n;
      return `<span data-f="keyword" data-v="${esc(k.name)}" style="font-size:${12 + Math.round((k.n / max) * 10)}px">${esc(k.name)}</span>`;
    }).join('') || '<span style="color:var(--ink-3);cursor:default">まだありません</span>'}</div></div>
  </div>`;
  c.innerHTML = h;
  c.onclick = (e) => {
    const el = e.target.closest('[data-f]');
    if (!el) return;
    let v = el.dataset.v;
    if (el.dataset.f === 'location' && v === '置き場所なし') v = '';
    state.filters = { [el.dataset.f]: v };
    state.view = 'books';
    render(); renderSidebar();
  };
}

// ---------------- 索引（著者・出版社・キーワード） ----------------
function renderIndex(c) {
  const s = state.data.stats;
  const map = { authors: ['著者', s.authors, 'author'], publishers: ['出版社', s.publishers, 'publisher'], keywords: ['キーワード', s.keywords, 'keyword'] };
  const [label, list0, key] = map[state.indexTab];
  const coll = new Intl.Collator('ja');
  const list = [...list0].sort(state.indexSort === 'name' ? (a, b) => coll.compare(a.name, b.name) : (a, b) => b.n - a.n);
  c.innerHTML = `<div class="toolbar"><h2>${label}</h2><span class="count">${list.length}件</span>
    <input id="idx-q" placeholder="${label}を絞り込み" style="width:220px"><span class="spacer"></span>
    <div class="seg"><button data-isort="count" class="${state.indexSort === 'count' ? 'on' : ''}">冊数順</button><button data-isort="name" class="${state.indexSort === 'name' ? 'on' : ''}">名前順</button></div></div>
    <div class="index-list">${list.map(x => `<div class="side-item" data-v="${esc(x.name)}"><span class="label">${esc(x.name)}</span><span class="n">${x.n}</span></div>`).join('') || '<div class="empty">まだありません</div>'}</div>`;
  $('#idx-q', c).oninput = (e) => {
    const q = e.target.value.trim().toLowerCase();
    $$('.index-list .side-item', c).forEach(el => { el.style.display = el.dataset.v.toLowerCase().includes(q) ? '' : 'none'; });
  };
  c.onclick = (e) => {
    const so = e.target.closest('[data-isort]');
    if (so) { state.indexSort = so.dataset.isort; render(); return; }
    const el = e.target.closest('[data-v]');
    if (el) { state.filters = { [key]: el.dataset.v }; state.view = 'books'; render(); renderSidebar(); }
  };
}

// ---------------- シリーズ ----------------
state.seriesTab = 'all';
state.seriesOpen = null;
const KANJI_LABEL = { 1: '上', 1.5: '中', 2: '下' };

function compactNums(nums, labelOf) {
  // 上・下などの巻はそのまま並べる
  if (nums.some(n => labelOf(n) !== String(n))) return nums.map(labelOf).join('・');
  const out = [];
  const ints = nums.filter(n => Number.isInteger(n)).sort((a, b) => a - b);
  for (let i = 0; i < ints.length; i++) {
    let j = i;
    while (j + 1 < ints.length && ints[j + 1] === ints[j] + 1) j++;
    out.push(j - i >= 2 ? `${ints[i]}〜${ints[j]}` : j === i ? `${ints[i]}` : `${ints[i]}, ${ints[j]}`);
    i = j;
  }
  for (const n of nums.filter(n => !Number.isInteger(n))) out.push(labelOf(n));
  return out.join(', ');
}

function computeSeries() {
  const d = state.data;
  const today = new Date().toISOString().slice(0, 10);
  const groups = new Map();
  for (const b of d.books) {
    if (!b.seriesName) continue;
    if (!groups.has(b.seriesName)) groups.set(b.seriesName, []);
    groups.get(b.seriesName).push(b);
  }
  const list = [];
  for (const [name, books] of groups) {
    const meta = (d.seriesMeta || {})[name] || {};
    const want = meta.want || [], skip = meta.skip || [];
    const known = (meta.known && meta.known.volumes) || [];
    const owned = new Map();
    for (const b of books) if (b.volume != null) owned.set(Number(b.volume), b);
    const extras = books.filter(b => b.volume == null);
    const isKanji = [...books.map(b => b.volumeLabel), ...known.map(v => v.label)].filter(Boolean).every(l => /^(上|中|下|前編|後編|前篇|後篇)$/.test(l)) && (owned.size || known.length);
    const knownMap = new Map(known.map(v => [v.num, v]));
    const halfPair = (n) => Number.isInteger(n) && (owned.has(n + 0.5) || knownMap.has(n + 0.5));
    const labelOf = (n) => (halfPair(n) ? `${n}上` : '') || (owned.get(n) && owned.get(n).volumeLabel) || (knownMap.get(n) && knownMap.get(n).label) || (isKanji ? KANJI_LABEL[n] : '') || String(n);
    const nums = new Set([...owned.keys(), ...knownMap.keys()]);
    if (isKanji) { nums.add(1); nums.add(2); }
    else {
      const intMax = Math.max(0, ...[...nums].filter(Number.isInteger));
      if (intMax <= 300) for (let i = 1; i <= intMax; i++) nums.add(i);
    }
    const ownedMax = Math.max(0, ...owned.keys());
    const slots = [...nums].sort((a, b) => a - b).map(n => {
      const k = knownMap.get(n);
      const st = owned.has(n) ? 'owned' : skip.includes(n) ? 'skip' : k && (k.upcoming || (k.pubdate && k.pubdate > today)) ? 'upcoming' : 'missing';
      return { num: n, label: labelOf(n), status: st, book: owned.get(n), info: k, want: want.includes(n) };
    });
    // 未所持 = 出ているのに持っていない巻／新刊 = そのうち60日以内に出た巻
    const recent = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
    const missing = slots.filter(s => s.status === 'missing').map(s => s.num);
    const newer = slots.filter(s => s.status === 'missing' && s.num > ownedMax && s.info && s.info.pubdate && s.info.pubdate >= recent).map(s => s.num);
    const upcoming = slots.filter(s => s.status === 'upcoming');
    const authorCount = {};
    for (const b of books) for (const a of b.authors || []) authorCount[a] = (authorCount[a] || 0) + 1;
    const author = Object.entries(authorCount).sort((a, b) => b[1] - a[1]).map(x => x[0])[0] || '';
    const latestOwned = [...owned.entries()].sort((a, b) => b[0] - a[0])[0];
    const publishedMax = Math.max(ownedMax, ...known.filter(v => !(v.upcoming || (v.pubdate && v.pubdate > today))).map(v => v.num));
    list.push({
      name, books, extras, meta, status: meta.status || '追いかけ中', author, slots, missing, newer, upcoming, labelOf,
      ownedCount: owned.size, publishedMax, checkedAt: meta.known && meta.known.checkedAt,
      total: meta.known && meta.known.total, completed: meta.known && meta.known.completed, confidence: meta.known && meta.known.confidence,
      sideCount: known.filter(v => v.side).length,
      cover: (latestOwned && latestOwned[1].cover) ? latestOwned[1] : books.find(b => b.cover) || books[0],
      wantSlots: slots.filter(s => s.want && s.status !== 'owned'),
    });
  }
  const coll = new Intl.Collator('ja', { numeric: true });
  return list.sort((a, b) => (b.newer.length + b.upcoming.length > 0) - (a.newer.length + a.upcoming.length > 0) || coll.compare(a.name, b.name));
}

function seriesCard(s) {
  const chips = [];
  if (s.missing.length) chips.push(`<span class="schip warn">未所持 ${esc(compactNums(s.missing, s.labelOf))}巻</span>`);
  if (s.newer.length) chips.push(`<span class="schip new">新刊 ${esc(compactNums(s.newer, s.labelOf))}巻</span>`);
  for (const u of s.upcoming.slice(0, 2)) chips.push(`<span class="schip soon">${esc(u.label)}巻 ${esc((u.info && u.info.pubdate) || '')} 発売予定</span>`);
  if (s.status === '完結') chips.push('<span class="schip">完結</span>');
  return `<div class="scard" data-series="${esc(s.name)}">
    <div class="cover-wrap">${coverHtml(s.cover)}</div>
    <div class="sbody">
      <div class="sname">${esc(s.name)}</div>
      <div class="sub">${esc(s.author)}</div>
      <div class="sprog"><b>${s.ownedCount}</b>冊所持${s.total ? ` ／ 全${s.total}巻${s.completed ? '（完結）' : '（続刊中）'}` : s.publishedMax ? ` ／ 既刊 ${esc(s.labelOf(s.publishedMax))}巻まで` : ''}${s.total && s.confidence === 'low' ? ' <span class="hint">※AIの自信低</span>' : ''}</div>
      <div class="vbar">${s.slots.slice(0, 60).map(x => `<span class="v ${x.status}" title="${esc(x.label)}巻：${{ owned: '持っている', missing: '持っていない', upcoming: '発売予定', skip: '持たない' }[x.status]}"></span>`).join('')}${s.slots.length > 60 ? '<span class="hint">…</span>' : ''}</div>
      <div class="schips">${chips.join('')}</div>
    </div></div>`;
}

function renderSeries(c) {
  const d = state.data;
  const all = computeSeries();
  if (state.seriesOpen && all.find(s => s.name === state.seriesOpen)) return renderSeriesDetail(c, all.find(s => s.name === state.seriesOpen));
  state.seriesOpen = null;
  const tabs = { all: 'すべて', gap: '未所持あり', news: '新刊・発売予定', following: '追いかけ中', done: '完結' };
  const filt = {
    all: () => true, gap: s => s.missing.length, news: s => s.newer.length || s.upcoming.length,
    following: s => s.status === '追いかけ中', done: s => s.status === '完結',
  }[state.seriesTab];
  const list = all.filter(filt);
  const unseries = d.books.filter(b => !b.seriesName && isBook(b)).length;
  const wants = all.flatMap(s => s.wantSlots.map(w => ({ s, w })));
  let h = `<div class="toolbar"><h2>シリーズ</h2><span class="count">${all.length}シリーズ</span>
    <div class="seg">${Object.entries(tabs).map(([k, v]) => `<button data-stab="${k}" class="${state.seriesTab === k ? 'on' : ''}">${v}</button>`).join('')}</div>
    <span class="spacer"></span>
    ${d.books.length >= 2 ? `<button id="se-ai" title="全部の本のシリーズと巻の順番を AI が見直します（手で直した本はそのまま。Claude API キーが必要）">✨ AIでシリーズを見直す</button>` : ''}
    <button class="primary" id="se-check" title="追いかけ中のシリーズの既刊・発売予定を調べます">🔔 新刊をチェック</button></div>`;
  if (wants.length) {
    h += `<div class="panel"><h4>🛒 買う予定（${wants.length}）</h4><div class="wants">${wants.map(({ s, w }) => `<div class="want">
      <span><b>${esc(s.name)}</b> ${esc(w.label)}巻 ${w.info && w.info.pubdate ? `<span class="hint">${esc(w.info.pubdate)}${w.status === 'upcoming' ? ' 発売予定' : ''}</span>` : ''}</span>
      <span><button class="ghost" data-own="${esc(s.name)}|${w.num}">買った</button><button class="ghost" data-want="${esc(s.name)}|${w.num}">外す</button></span></div>`).join('')}</div></div>`;
  }
  if (!all.length) {
    h += `<div class="empty"><div class="big">シリーズはまだありません</div>
      図書館のシリーズ情報（「デルトラ・クエスト ; 1」など）や書名の巻数（「ONE PIECE 105」）から自動でまとめます。<br>
      「✨ AIでシリーズを見直す」を押すと、各巻に別の書名が付くシリーズ（守り人シリーズなど）も AI がまとめて順番を付けます。</div>`;
  } else if (!list.length) {
    h += `<div class="empty">該当するシリーズはありません</div>`;
  } else {
    h += `<div class="series-grid">${list.map(seriesCard).join('')}</div>`;
  }
  h += `<p class="hint" style="margin-top:14px">既刊は国立国会図書館、発売予定は楽天ブックス（設定でアプリIDを入れた場合）で調べます。追いかけ中のシリーズは、起動時に1週間ごとに自動で調べ、新しい巻があれば通知します。</p>`;
  c.innerHTML = h;
  const ai = $('#se-ai', c);
  if (ai) ai.onclick = async () => {
    if (!d.settings.hasApiKey) { toast('設定で Claude API キーを入れると使えます'); return; }
    if (!confirm('全部の本について、AI がシリーズ名と巻の順番を見直します。\n書名から自動で付けたシリーズは置き換わります（本の詳細で手で直したものはそのままです）。')) return;
    try { await api.seriesAiGroup(); } catch (e) { toast(cleanErr(e), 5000); }
  };
  $('#se-check', c).onclick = async () => {
    try { const r = await api.seriesCheck(null); if (!r.checked) toast('追いかけ中のシリーズがありません'); } catch (e) { toast(cleanErr(e), 5000); }
  };
  c.onclick = async (e) => {
    const tab = e.target.closest('[data-stab]');
    if (tab) { state.seriesTab = tab.dataset.stab; render(); return; }
    const own = e.target.closest('[data-own]');
    if (own) { const [n, v] = own.dataset.own.split('|'); await api.seriesOwn(n, Number(v)); toast('取り込み待ちに入れました'); return; }
    const wt = e.target.closest('[data-want]');
    if (wt) { const [n, v] = wt.dataset.want.split('|'); await api.seriesUpdate(n, { toggleWant: Number(v) }); return; }
    const card = e.target.closest('[data-series]');
    if (card) { state.seriesOpen = card.dataset.series; render(); }
  };
}

function renderSeriesDetail(c, s) {
  const st = { owned: '持っている', missing: '持っていない', upcoming: '発売予定', skip: '持たない' };
  let h = `<div class="toolbar"><button class="ghost" id="sd-back">← シリーズ一覧</button>
    <input id="sd-name" class="sd-name" value="${esc(s.name)}" title="シリーズ名（変更できます）">
    <span class="count">${esc(s.author)}</span><span class="spacer"></span>
    <select id="sd-status">${['追いかけ中', '完結', '様子見'].map(x => `<option ${x === s.status ? 'selected' : ''}>${x}</option>`).join('')}</select>
    <button id="sd-books">本の一覧で見る</button><button class="primary" id="sd-check">🔔 このシリーズを調べる</button></div>
    <p class="hint">${s.ownedCount}冊所持${s.total ? `・全${s.total}巻${s.sideCount ? `（うち外伝${s.sideCount}）` : ''}${s.completed ? '・完結' : '・続刊中'}` : s.publishedMax ? `・既刊 ${esc(s.labelOf(s.publishedMax))}巻まで` : ''}${s.total && s.confidence === 'low' ? '・<span class="err">全巻リストは AI の自信が低いので、実際と違う可能性があります</span>' : ''}${s.checkedAt ? `・${new Date(s.checkedAt).toLocaleDateString('ja-JP')} に確認` : '・まだ既刊を調べていません'}</p>
    <div class="slots">${s.slots.map(x => {
      const info = x.info || {};
      if (x.status === 'owned') return `<div class="slot owned" data-book="${x.book.id}" title="${esc(x.book.title)}"><div class="cover-wrap">${coverHtml(x.book)}</div><div class="sl">${esc(x.label)}</div></div>`;
      return `<div class="slot ${x.status}">
        <div class="ghostcover">${info.coverUrl && /^https:/.test(info.coverUrl) ? '' : ''}<span class="gl">${esc(x.label)}</span>${info.title ? `<span class="gt">${esc(info.title)}</span>` : ''}${info.side ? '<span class="gs">外伝</span>' : ''}<span class="gs">${st[x.status]}</span>${info.pubdate ? `<span class="gd">${esc(info.pubdate)}</span>` : ''}</div>
        <div class="sbtn">
          <button class="ghost ${x.want ? 'on' : ''}" data-want="${x.num}" title="買う予定に入れる">${x.want ? '★' : '☆'}</button>
          <button class="ghost" data-own="${x.num}" title="持っている（取り込み待ちに入れる）">✓</button>
          <button class="ghost" data-skip="${x.num}" title="${x.status === 'skip' ? '持たない設定を戻す' : 'この巻は持たない（欠けとして数えない）'}">${x.status === 'skip' ? '↺' : '－'}</button>
        </div></div>`;
    }).join('')}</div>
    ${s.extras.length ? `<h4 style="margin-top:18px">巻数のない本</h4><div class="slots">${s.extras.map(b => `<div class="slot owned" data-book="${b.id}" title="${esc(b.title)}"><div class="cover-wrap">${coverHtml(b)}</div><div class="sl" style="font-size:11px">${esc(b.title)}</div></div>`).join('')}</div>` : ''}
    <p class="hint" style="margin-top:14px">☆ 買う予定に入れる／✓ 持っている（取り込み待ちへ）／－ この巻は持たない。巻数や所属は本の詳細で直せます。</p>
    <div class="row-btns"><span style="flex:1"></span><button class="ghost danger" id="sd-dissolve">このシリーズのまとめを解除</button></div>`;
  c.innerHTML = h;
  $('#sd-back', c).onclick = () => { state.seriesOpen = null; render(); };
  $('#sd-name', c).onchange = async (e) => { const to = e.target.value.trim(); if (to && to !== s.name) { await api.seriesUpdate(s.name, { rename: to }); state.seriesOpen = to; } };
  $('#sd-status', c).onchange = (e) => api.seriesUpdate(s.name, { status: e.target.value });
  $('#sd-books', c).onclick = () => { state.view = 'books'; state.filters = { series: s.name }; state.sort = 'series'; render(); renderSidebar(); };
  $('#sd-check', c).onclick = async () => { try { const r = await api.seriesCheck([s.name]); toast(r.news.length ? `新しい巻が${r.news.length}件あります` : '新しい巻はありませんでした'); } catch (e) { toast(cleanErr(e), 5000); } };
  $('#sd-dissolve', c).onclick = async () => { if (confirm(`「${s.name}」のまとめを解除しますか？（本は消えません）`)) { await api.seriesUpdate(s.name, { dissolve: true }); state.seriesOpen = null; } };
  c.onclick = async (e) => {
    const b = e.target.closest('[data-book]');
    if (b) { state.view = 'books'; state.filters = { series: s.name }; state.sort = 'series'; state.selected = b.dataset.book; render(); renderSidebar(); return; }
    const w = e.target.closest('[data-want]');
    if (w) return api.seriesUpdate(s.name, { toggleWant: Number(w.dataset.want) });
    const sk = e.target.closest('[data-skip]');
    if (sk) return api.seriesUpdate(s.name, { toggleSkip: Number(sk.dataset.skip) });
    const o = e.target.closest('[data-own]');
    if (o) { await api.seriesOwn(s.name, Number(o.dataset.own)); toast('取り込み待ちに入れました。確認して本棚に追加してください'); }
  };
}

// ---------------- 本棚と並べ方 ----------------
const STRATEGIES = { field: '分野ごと', author: '著者ごと', size: '大きさ（判型）ごと', location: '今の置き場所ごと' };
state.planOpts = JSON.parse(localStorage.getItem('planOpts') || '{"strategy":"field","bigBottom":true,"spare":0.1}');
state.openRow = null;

function photoUrl(file) {
  return file ? 'file://' + encodeURI(state.data.photoDir + '/' + file).replace(/#/g, '%23').replace(/\?/g, '%3F') : '';
}

function mdLite(md) {
  const lines = esc(md).split('\n');
  let out = '', inList = false;
  for (let line of lines) {
    line = line.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
    const h = line.match(/^(#{1,4})\s+(.*)/);
    const li = line.match(/^\s*(?:[-*・]|\d+\.)\s+(.*)/);
    if (li) { if (!inList) { out += '<ul>'; inList = true; } out += `<li>${li[1]}</li>`; continue; }
    if (inList) { out += '</ul>'; inList = false; }
    if (h) out += `<h5>${h[2]}</h5>`;
    else if (line.trim()) out += `<p>${line}</p>`;
  }
  return out + (inList ? '</ul>' : '');
}

function shelfCard(sh) {
  const busy = sh.status === 'reading';
  return `<div class="shelf-card" data-sid="${sh.id}">
    ${sh.photo ? `<img class="shelf-photo" src="${esc(photoUrl(sh.photo))}" alt="">` : '<div class="shelf-photo none">写真なし</div>'}
    <div class="shelf-body">
      <div class="line"><input class="sh-name" value="${esc(sh.name)}" ${busy ? 'disabled' : ''}><button class="ghost danger sh-del" title="この本棚を削除">削除</button></div>
      ${busy ? '<div class="hint"><span class="spin"></span> 写真から段の数と寸法を読み取っています…</div>' : `
      <table class="rows"><thead><tr><th>段</th><th>幅 cm</th><th>高さ cm</th><th></th></tr></thead><tbody>
        ${(sh.rows || []).map((r, i) => `<tr><td>${i + 1}段目</td><td><input type="number" min="0" data-ri="${i}" data-rk="width" value="${r.width}"></td><td><input type="number" min="0" data-ri="${i}" data-rk="height" value="${r.height}"></td><td><button class="ghost" data-rdel="${i}" title="この段を消す">✕</button></td></tr>${r.note ? `<tr class="rnote"><td></td><td colspan="3">${esc(r.note)}</td></tr>` : ''}`).join('')}
      </tbody></table>
      <div class="line"><button class="ghost sh-addrow">＋ 段を追加</button><span style="flex:1"></span>${sh.confidence ? `<span class="hint">読み取りの確からしさ：${{ high: '高', medium: '中', low: '低' }[sh.confidence] || sh.confidence}</span>` : ''}</div>`}
      ${sh.notes ? `<div class="hint">${esc(sh.notes)}</div>` : ''}
      ${!busy && sh.photo ? '<div class="hint">寸法は写真からの推定です。メジャーで測った値に直すと提案が正確になります。</div>' : ''}
    </div></div>`;
}

function shelfDrawing(plan) {
  const maxW = Math.max(...plan.rows.map(r => r.width), 40);
  const scale = Math.min(9, 720 / maxW);
  const byShelf = new Map();
  for (const r of plan.rows) {
    if (!byShelf.has(r.shelfId)) byShelf.set(r.shelfId, { name: r.shelfName, rows: [] });
    byShelf.get(r.shelfId).rows.push(r);
  }
  let h = '';
  for (const [sid, sh] of byShelf) {
    h += `<div class="plan-shelf"><h4>${esc(sh.name)}</h4><div class="cabinet" style="width:${maxW * scale + 16}px">`;
    for (const r of sh.rows) {
      const key = `${sid}:${r.row}`;
      h += `<div class="prow" data-row="${key}" style="width:${r.width * scale}px;height:${r.height * scale}px" title="${r.row}段目 幅${r.width}×高さ${r.height}cm">` +
        r.books.map(x => {
          const w = Math.max(3, (x.thickness / 10) * scale);
          const hh = Math.min(r.height, x.height) * scale;
          return `<span class="spine" style="width:${w}px;height:${hh}px;background:${hashColor(x.field)}" title="${esc(x.title)}（${esc(x.size)}）">${w >= 11 ? `<i>${esc(x.title)}</i>` : ''}</span>`;
        }).join('') + `</div>`;
      h += `<div class="prow-label" data-row="${key}"><b>${r.row}段目</b> ${r.groups.map(g => `${esc(g.name)} ${g.n}冊`).join('・') || '空き'} <span class="hint">埋まり ${r.fill}%</span></div>`;
      if (state.openRow === key) {
        h += `<ol class="prow-list">${r.books.map(x => `<li>${esc(x.title)} <span class="hint">${esc((x.authors || []).join('、'))}</span></li>`).join('')}</ol>`;
      }
    }
    h += `</div></div>`;
  }
  return h;
}

function renderShelf(c) {
  const d = state.data;
  const shelves = d.shelves || [];
  const plan = d.plan;
  const o = state.planOpts;
  let h = `<div class="toolbar"><h2>本棚と並べ方</h2><span class="count">本棚の段の寸法から、${d.stats.total}冊の置き方を提案します</span><span class="spacer"></span>
    <button id="sh-photo">📷 本棚の写真を読み込む</button><button id="sh-manual">＋ 寸法を入力して追加</button></div>`;
  if (!shelves.length) {
    h += `<div class="empty"><div class="big">本棚を登録しましょう</div>
      スマホの取り込みページで「本棚を撮る」を選んで本棚の正面を撮るか、上のボタンから写真を読み込んでください。<br>
      写真から段の数と各段の幅・高さを読み取ります（Claude API キーが必要）。キーがなくても寸法を手で入れれば提案できます。</div>`;
    c.innerHTML = h;
  } else {
    h += `<div class="shelves">${shelves.map(shelfCard).join('')}</div>`;
    h += `<div class="panel plan-ctrl">
      <div class="line"><b>並べ方</b>
        <select id="pl-strategy">${Object.entries(STRATEGIES).map(([k, v]) => `<option value="${k}" ${o.strategy === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
        <label><input type="checkbox" id="pl-big" ${o.bigBottom ? 'checked' : ''}> 大きい本は下の段に</label>
        <label>余裕 <select id="pl-spare">${[0, 0.1, 0.2, 0.3].map(v => `<option value="${v}" ${o.spare == v ? 'selected' : ''}>${v * 100}%</option>`).join('')}</select></label>
        <label><input type="checkbox" id="pl-noout" ${o.excludeOut ? 'checked' : ''}> 「手放す予定」は除く</label>
        <span style="flex:1"></span><button class="primary" id="pl-make">並べ方を提案</button></div>
      <div class="hint">大きさのわからない本は、文庫・新書は書名や叢書名から、それ以外は単行本（高さ19cm）として計算します。「書誌と表紙をすべて取り直す」と大きさの情報が増えます。</div>
    </div>`;
    if (plan) {
      const t = plan.totals;
      h += `<div class="panel plan">
        <div class="line"><h4 style="margin:0">提案：${STRATEGIES[plan.strategy]}</h4><span class="hint">${new Date(plan.createdAt).toLocaleString('ja-JP')}</span><span style="flex:1"></span>
          <button id="pl-apply" title="各本の置き場所を「本棚名 ○段目」にします">この並べ方で置き場所を更新</button></div>
        <p>${t.books}冊・背の幅の合計 約<b>${t.needCm}cm</b> ／ 本棚の幅の合計 <b>${t.capacityCm}cm</b>。${t.guessed ? `（${t.guessed}冊は大きさを推定）` : ''}
        ${plan.overflow.length ? `<span class="err">${plan.overflow.length}冊（約${t.overflowCm}cm）が入りきりません。高さ${Math.ceil(t.overflowTallestCm + 2)}cm以上・幅${t.overflowCm}cmぶんの段があれば収まります。</span>` : '<b>すべて収まります。</b>'}</p>
        <div class="legend">${[...new Set(plan.rows.flatMap(r => r.books.map(x => x.field)))].map(f => `<span><span class="dot" style="background:${hashColor(f)}"></span>${esc(f)}</span>`).join('')}</div>
        ${shelfDrawing(plan)}
        ${plan.overflow.length ? `<details class="overflow"><summary>入りきらない本（${plan.overflow.length}冊）</summary><ul>${plan.overflow.map(x => `<li>${esc(x.title)} <span class="hint">${esc(x.group)}・${esc(x.size)}</span></li>`).join('')}</ul></details>` : ''}
      </div>
      <div class="panel">
        <h4>AIに並べ方を相談</h4>
        <div class="line"><input id="pl-wish" placeholder="希望（例：よく読む本と研究の本は目の高さに。漫画は下の段。シリーズはまとめたい）" value="${esc((plan.advice && plan.advice.wish) || '')}"><button id="pl-advice" ${d.settings.hasApiKey ? '' : 'disabled title="設定で Claude API キーを入れると使えます"'}>相談する</button></div>
        <div id="pl-advice-out" class="advice">${plan.advice ? mdLite(plan.advice.text) : '<span class="hint">本棚の写真・蔵書の分野や大きさ・上の配置案をもとに、段ごとの置き方とコツを提案します。</span>'}</div>
      </div>`;
    }
    c.innerHTML = h;
  }

  const pickShelfPhoto = () => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/*'; inp.multiple = true;
    inp.onchange = async () => { for (const f of inp.files) await api.shelfPhoto(await fileToDataUrl(f)); };
    inp.click();
  };
  $('#sh-photo', c).onclick = pickShelfPhoto;
  $('#sh-manual', c).onclick = () => api.shelfAdd({ rows: [{ width: 80, height: 30 }, { width: 80, height: 30 }, { width: 80, height: 30 }, { width: 80, height: 30 }, { width: 80, height: 35 }] });

  $$('.shelf-card', c).forEach(card => {
    const id = card.dataset.sid;
    const sh = shelves.find(s => s.id === id);
    const nm = $('.sh-name', card);
    nm.onchange = () => api.shelfUpdate(id, { name: nm.value.trim() || sh.name });
    $('.sh-del', card).onclick = () => { if (confirm(`「${sh.name}」を削除しますか？`)) api.shelfDelete(id); };
    $$('[data-rk]', card).forEach(inp => inp.onchange = () => {
      const rows = sh.rows.map(r => ({ ...r }));
      rows[Number(inp.dataset.ri)][inp.dataset.rk] = Math.max(0, Number(inp.value) || 0);
      api.shelfUpdate(id, { rows });
    });
    $$('[data-rdel]', card).forEach(b => b.onclick = () => api.shelfUpdate(id, { rows: sh.rows.filter((_, i) => i !== Number(b.dataset.rdel)) }));
    const ar = $('.sh-addrow', card);
    if (ar) ar.onclick = () => { const last = sh.rows[sh.rows.length - 1] || { width: 80, height: 30 }; api.shelfUpdate(id, { rows: [...sh.rows, { width: last.width, height: last.height }] }); };
  });

  const mk = $('#pl-make', c);
  if (mk) mk.onclick = async () => {
    const opts = { strategy: $('#pl-strategy', c).value, bigBottom: $('#pl-big', c).checked, spare: Number($('#pl-spare', c).value), excludeOut: $('#pl-noout', c).checked };
    state.planOpts = opts;
    localStorage.setItem('planOpts', JSON.stringify(opts));
    try { await api.planMake({ ...opts, excludeStatuses: opts.excludeOut ? ['手放す予定'] : [] }); } catch (e) { toast(cleanErr(e)); }
  };
  const ap = $('#pl-apply', c);
  if (ap) ap.onclick = async () => {
    if (!confirm('提案のとおりに、各本の置き場所を「本棚名 ○段目」に書き換えます。よろしいですか？')) return;
    const n = await api.planApply();
    toast(`${n}冊の置き場所を更新しました`);
  };
  const adv = $('#pl-advice', c);
  if (adv) adv.onclick = async () => {
    adv.disabled = true;
    $('#pl-advice-out', c).innerHTML = '<span class="hint"><span class="spin"></span> 考えています…（30秒ほどかかります）</span>';
    try { await api.planAdvice($('#pl-wish', c).value.trim()); }
    catch (e) { $('#pl-advice-out', c).innerHTML = `<span class="err">${esc(cleanErr(e))}</span>`; adv.disabled = false; }
  };
  c.onclick = (e) => {
    const r = e.target.closest('[data-row]');
    if (r) { state.openRow = state.openRow === r.dataset.row ? null : r.dataset.row; render(); }
  };
}

// ---------------- モーダル ----------------
function openModal(html, onMount) {
  $('#modal').innerHTML = html;
  $('#modal-bg').hidden = false;
  if (onMount) onMount($('#modal'));
}
function closeModal() { $('#modal-bg').hidden = true; $('#modal').innerHTML = ''; }
$('#modal-bg').addEventListener('mousedown', (e) => { if (e.target.id === 'modal-bg') closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#modal-bg').hidden) closeModal(); });

function promptModal(title, placeholder, onOk) {
  openModal(`<h3>${esc(title)}</h3><div class="line"><input id="pm-v" placeholder="${esc(placeholder)}"></div>
    <div class="foot"><button id="pm-cancel">やめる</button><button class="primary" id="pm-ok">追加</button></div>`, (m) => {
    const inp = $('#pm-v', m);
    inp.focus();
    const ok = async () => { const v = inp.value.trim(); if (!v) return; await onOk(v); closeModal(); };
    $('#pm-ok', m).onclick = ok;
    inp.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) ok(); };
    $('#pm-cancel', m).onclick = closeModal;
  });
}

async function openMobile() {
  openModal(`<h3>スマホで取り込む</h3><p class="hint"><span class="spin"></span> 準備中…</p>`);
  let info;
  try {
    info = await api.mobileInfo();
  } catch (e) {
    info = { urls: [], qr: '', error: cleanErr(e) };
  }
  info.urls = info.urls || [];
  openModal(`<h3>スマホで取り込む</h3>
    ${info.error ? `<p class="err">${esc(info.error)}</p>` : ''}
    ${info.urls.length ? `<div class="qr">${info.qr ? `<img src="${info.qr}" alt="QR">` : '<div class="hint" style="width:200px">QRコードを作れませんでした。下のアドレスをスマホのブラウザに入力してください</div>'}
      <ol>
        <li>スマホを Mac と<b>同じ Wi-Fi</b> につなぐ</li>
        <li>スマホのカメラでこの QR を読み取って開く</li>
        <li>開いたページを「ホーム画面に追加」しておくと次から1タップ</li>
        <li>置き場所を選んで、裏表紙のバーコードを撮る（何冊並べてもOK）</li>
      </ol></div>
      <div class="url">${esc(info.urls[0])}</div>
      ${info.urls.length > 1 ? `<div class="hint" style="margin-top:6px">つながらないときは別のアドレス：${info.urls.slice(1).map(esc).join('<br>')}</div>` : ''}
      <p class="hint">Hondana を起動している間だけ使えます（ウィンドウを閉じても、Dock に残っていれば動きます）。<br>
      このアドレスには鍵（t=…）が入っていて、知らない人は開けません。漏れたかもと思ったら鍵を作り直してください。<br>
      初回は Mac に「受信接続を許可しますか？」と出たら「許可」を選んでください。</p>`
      : info.error ? '' : '<p class="err">Wi-Fi のアドレスが見つかりません。Mac が Wi-Fi につながっているか確認してください。</p>'}
    <div class="foot"><button id="m-reset">鍵を作り直す</button><button class="primary" id="m-close">閉じる</button></div>`, (m) => {
    $('#m-close', m).onclick = closeModal;
    $('#m-reset', m).onclick = async () => {
      if (!confirm('鍵を作り直すと、スマホに保存したページは使えなくなります。新しい QR から開き直してください。')) return;
      await api.resetToken();
      openMobile();
    };
  });
}

function openAdd(tab = 'isbn') {
  const loc = `<select id="ad-loc">${locationOptions(state.filters.location || '')}</select>`;
  const tabs = [['isbn', 'ISBN・JAN'], ['title', '書名で探す'], ['photo', '写真から'], ['manual', '手で入力']];
  const body = {
    isbn: `<div class="line"><textarea id="ad-isbn" rows="4" style="flex:1" placeholder="9784003101018（本の ISBN）&#10;4988002000000（CD・DVD の JAN）&#10;複数は改行かスペースで区切る（ハイフン可・ISBN-10も可）"></textarea></div>
      <div class="line"><span class="hint">置き場所</span>${loc}<span style="flex:1"></span><button class="primary" id="ad-go">取り込む</button></div>`,
    title: `<div class="line"><input id="ad-t" placeholder="書名"><input id="ad-a" placeholder="著者（任意）" style="max-width:160px"><button class="primary" id="ad-go">探す</button></div>
      <div class="line"><span class="hint">置き場所</span>${loc}</div><div class="cands" id="ad-cands"></div>`,
    photo: `<p class="hint">Mac にある写真を選びます（この画面に直接ドロップしてもOK）。</p>
      <div class="line"><label><input type="radio" name="ad-mode" value="barcode" checked> 裏表紙のバーコード</label>
      <label><input type="radio" name="ad-mode" value="spine"> 背表紙・表紙の文字${state.data.settings.hasApiKey ? '' : '（要 API キー）'}</label></div>
      <div class="line"><input type="file" id="ad-file" accept="image/*" multiple></div>
      <div class="line"><span class="hint">置き場所</span>${loc}<span style="flex:1"></span><button class="primary" id="ad-go">取り込む</button></div>`,
    manual: `<div class="form">
      <label>種類</label><select id="mn-media">${MEDIA.map(x => `<option>${x}</option>`).join('')}</select>
      <label>タイトル</label><input id="mn-title">
      <label>著者・アーティスト</label><input id="mn-authors" placeholder="「、」区切り">
      <label>出版社・レーベル</label><input id="mn-pub">
      <label>分野</label><select id="mn-field">${fieldOptions('未分類')}</select>
      <label>キーワード</label><input id="mn-kw" placeholder="「、」区切り">
      <label>置き場所</label>${loc}</div>
      <div class="foot"><button class="primary" id="ad-go">本棚に追加</button></div>`,
  }[tab];
  openModal(`<h3>本・CD・DVDを追加</h3><div class="tabs">${tabs.map(([k, l]) => `<button data-tab="${k}" class="${k === tab ? 'on' : ''}">${l}</button>`).join('')}</div>${body}`, (m) => {
    $$('[data-tab]', m).forEach(b => b.onclick = () => openAdd(b.dataset.tab));
    const go = $('#ad-go', m);
    const location = () => $('#ad-loc', m).value;
    if (tab === 'isbn') {
      $('#ad-isbn', m).focus();
      go.onclick = async () => {
        const raw = $('#ad-isbn', m).value.split(/[\s,、]+/).map(x => x.replace(/-/g, '')).filter(Boolean);
        if (!raw.length) return;
        go.disabled = true; go.textContent = '検索中…';
        let ok = 0; const errs = [];
        for (const x of raw) {
          const r = await api.addIsbn(x, location());
          if (r.error) errs.push(r.error); else if (!r.skipped) ok++;
        }
        closeModal();
        state.view = 'inbox'; render(); renderSidebar();
        toast(`${ok}冊を取り込み待ちに追加しました` + (errs.length ? `（${errs.length}件は形式エラー）` : ''));
      };
    }
    if (tab === 'title') {
      $('#ad-t', m).focus();
      const search = async () => {
        const t = $('#ad-t', m).value.trim();
        if (!t) return;
        const box = $('#ad-cands', m);
        box.innerHTML = '<div class="hint"><span class="spin"></span> 国立国会図書館などで検索中…</div>';
        const list = await api.searchTitle(t, $('#ad-a', m).value.trim());
        if (!list.length) { box.innerHTML = '<div class="hint">見つかりませんでした。「手で入力」から登録できます。</div>'; return; }
        box.innerHTML = list.map((x, i) => `<div class="cand"><div><div class="ct">${esc(x.title)}</div>
          <div class="cs">${esc((x.authors || []).join('、'))}／${esc(x.publisher)} ${esc((x.pubdate || '').slice(0, 4))} ${x.isbn ? '・ISBN ' + esc(x.isbn) : ''}</div></div>
          <button data-ci="${i}">追加</button></div>`).join('');
        $$('[data-ci]', box).forEach(btn => btn.onclick = async () => {
          btn.disabled = true; btn.textContent = '追加中…';
          await api.addCandidate(list[Number(btn.dataset.ci)], location());
          btn.textContent = '取り込み待ちへ ✓';
        });
      };
      go.onclick = search;
      $('#ad-t', m).onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) search(); };
    }
    if (tab === 'photo') {
      go.onclick = async () => {
        const files = [...$('#ad-file', m).files];
        if (!files.length) return;
        const mode = $('input[name="ad-mode"]:checked', m).value;
        go.disabled = true;
        for (const f of files) await api.addPhoto(await fileToDataUrl(f), mode, location());
        closeModal();
        state.view = 'inbox'; render(); renderSidebar();
        toast(`${files.length}枚の写真を処理しています`);
      };
    }
    if (tab === 'manual') {
      $('#mn-title', m).focus();
      go.onclick = async () => {
        const title = $('#mn-title', m).value.trim();
        if (!title) { toast('書名を入れてください'); return; }
        const media = $('#mn-media', m).value;
        let field = $('#mn-field', m).value;
        if (field === '未分類') field = { CD: '音楽', DVD: '映像', 'Blu-ray': '映像', 'ゲーム': 'ゲーム' }[media] || field;
        await api.addBook({ media, field: field, title, authors: splitList($('#mn-authors', m).value), publisher: $('#mn-pub', m).value.trim(), keywords: splitList($('#mn-kw', m).value), location: location() });
        closeModal();
        toast('本棚に追加しました');
      };
    }
  });
}

function openSettings() {
  const s = state.data.settings;
  openModal(`<h3>設定・書き出し</h3>
    <div class="form">
      <label>Claude API キー</label><input id="st-key" type="password" placeholder="${s.hasApiKey ? '設定済み（変更する場合のみ入力）' : 'sk-ant-…（背表紙の読み取りに使用）'}">
      <label>モデル</label><input id="st-model" value="${esc(s.model)}">
      <label>楽天 アプリID</label><input id="st-rk-id" value="${esc(s.rakutenAppId || '')}" placeholder="任意：CD・DVD・本の情報と表紙が増えます">
      <label>楽天 アクセスキー</label><input id="st-rk-key" type="password" placeholder="${s.hasRakuten ? '設定済み（変更する場合のみ入力）' : 'accessKey'}">
      <label>許可したURL</label><input id="st-rk-ref" value="${esc(s.rakutenReferer || '')}" placeholder="アプリ登録時に入れた WebサイトURL（例 https://hondana.local/）">
      <label>自動分類</label><label style="color:var(--ink-2)"><input type="checkbox" id="st-auto" ${s.autoClassify !== false ? 'checked' : ''}> 分野が決まらない本は AI で自動的に分類する</label>
      <label>表紙</label><select id="st-covers"><option value="manual" ${!s.autoCovers ? 'selected' : ''}>手動（「表紙を探す」ボタンで探す）</option><option value="auto" ${s.autoCovers ? 'selected' : ''}>自動（起動時に表紙のない本を探す）</option></select>
      <label>シリーズ</label><div style="display:flex;gap:6px;align-items:center"><select id="st-series" style="flex:1"><option value="auto" ${s.autoSeries !== false ? 'selected' : ''}>自動（まとめる・全巻リスト・新刊チェック）</option><option value="manual" ${s.autoSeries === false ? 'selected' : ''}>手動（シリーズ画面のボタンで）</option></select>
        <input id="st-sdays" type="number" min="1" max="365" value="${s.seriesCheckDays || 7}" style="width:64px" title="新刊を自動で調べる間隔"><span class="hint">日ごと</span></div>
      <label>今日のおすすめ</label><select id="st-rec">
        <option value="auto" ${(s.recommend || 'auto') === 'auto' ? 'selected' : ''}>表示する（API キーがあれば AI が理由つきで選ぶ）</option>
        <option value="simple" ${s.recommend === 'simple' ? 'selected' : ''}>表示する（AI を使わずライブラリから選ぶ）</option>
        <option value="off" ${s.recommend === 'off' ? 'selected' : ''}>表示しない</option></select>
      <label>保存先</label><div style="display:flex;gap:6px;min-width:0"><input id="st-dir" value="${esc(s.dataDir)}" readonly style="flex:1"><button id="st-choose">変更</button></div>
      <label>ポート</label><input id="st-port" type="number" value="${s.port}">
    </div>
    ${s.rakutenError ? `<p class="err" style="font-size:12px">${esc(s.rakutenError)}</p>` : ''}
    <p class="hint">楽天ウェブサービス（webservice.rakuten.co.jp）で「アプリID発行」をすると、アプリIDとアクセスキーが無料でもらえます。
    アプリの種類を「Webアプリケーション」にした場合は、そこで登録した WebサイトURL を「許可したURL」に入れてください。
    CD は楽天がなくても MusicBrainz で調べますが、DVD・Blu-ray や国内盤 CD は楽天があると見つかりやすくなります。<br>
    API キーは Mac のキーチェーンで暗号化して保存します。バーコードでの取り込みにはキーは不要です。<br>
    保存先を Syncthing で同期しているフォルダ（例：ResearchVault の中）にすると、Android からも library.json を参照できます。</p>
    <div class="row-btns"><button id="st-refresh" title="全部の本の書名・著者・分野・表紙を取り直します（手で直した分野・自分で選んだ表紙はそのまま）">書誌と表紙をすべて取り直す</button></div>
    <div class="row-btns"><button id="st-open">保存先を開く</button><span style="flex:1"></span>
      <button data-exp="csv">CSV（Excel用）</button><button data-exp="md">Markdown</button><button data-exp="json">JSON（バックアップ）</button></div>
    <div class="foot"><button id="st-cancel">閉じる</button><button class="primary" id="st-save">保存</button></div>`, (m) => {
    $('#st-cancel', m).onclick = closeModal;
    $('#st-open', m).onclick = () => api.openDataDir();
    $('#st-refresh', m).onclick = () => { api.refreshAll(false); closeModal(); toast('取り直しを始めました'); };
    $('#st-choose', m).onclick = async () => { const d = await api.chooseDataDir(); if (d) $('#st-dir', m).value = d; };
    $$('[data-exp]', m).forEach(b => b.onclick = async () => { const p = await api.exportData(b.dataset.exp); if (p) toast('書き出しました：' + p, 4000); });
    $('#st-save', m).onclick = async () => {
      const patch = { autoCovers: $('#st-covers', m).value === 'auto', autoSeries: $('#st-series', m).value === 'auto', seriesCheckDays: Number($('#st-sdays', m).value) || 7, recommend: $('#st-rec', m).value, rakutenAppId: $('#st-rk-id', m).value.trim(), rakutenReferer: $('#st-rk-ref', m).value.trim(), autoClassify: $('#st-auto', m).checked, model: $('#st-model', m).value.trim(), port: Number($('#st-port', m).value), dataDir: $('#st-dir', m).value };
      const key = $('#st-key', m).value.trim();
      if (key) patch.apiKey = key;
      const rk = $('#st-rk-key', m).value.trim();
      if (rk) patch.rakutenKey = rk;
      await api.saveSettings(patch);
      closeModal();
      toast('保存しました');
    };
  });
}

// ---------------- ドラッグ＆ドロップ ----------------
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { if ([...e.dataTransfer.types].includes('Files')) { dragDepth++; $('#dropzone').hidden = false; } });
window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('#dropzone').hidden = true; });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0; $('#dropzone').hidden = true;
  const files = [...e.dataTransfer.files].filter(f => f.type.startsWith('image/'));
  if (!files.length) return;
  for (const f of files) await api.addPhoto(await fileToDataUrl(f), 'barcode', state.filters.location || '');
  state.view = 'inbox'; render(); renderSidebar();
  toast(`${files.length}枚の写真を処理しています`);
});

// ---------------- 起動 ----------------
$('#btn-mobile').onclick = openMobile;
$('#btn-add').onclick = () => openAdd('isbn');
$('#btn-settings').onclick = openSettings;
$('#q').addEventListener('input', (e) => {
  state.q = e.target.value;
  if (state.view !== 'books') { state.view = 'books'; renderSidebar(); }
  render();
});

api.onDetectBarcodes((dataUrl) => window.detectIsbnBarcodes(dataUrl));
api.onChanged(() => { clearTimeout(refresh._t); refresh._t = setTimeout(refresh, 80); });
refresh();
