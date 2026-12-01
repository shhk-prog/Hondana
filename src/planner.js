// 本棚への並べ方を考える（ネット不要・決まった手順で計算）
const { SIZE_HEIGHT, sizeFromHeight } = require('./lookup');

const FIELD_ORDER = ['総記', '哲学・宗教', '歴史・地理', '社会科学', '自然科学', '技術・工学', '産業', '芸術・スポーツ', '言語', '文学', '未分類'];
const coll = new Intl.Collator('ja', { numeric: true });

// 本1冊の高さ(cm)と厚み(mm)を見積もる
// CD・DVD などのケースの大きさ（高さcm・厚みmm）
const MEDIA_DIMS = { CD: [14.2, 10], DVD: [19, 14], 'Blu-ray': [17.2, 12], 'ゲーム': [17, 12] };

function bookDims(b) {
  const md = MEDIA_DIMS[b.media];
  if (md) {
    const n = Math.max(1, Number(b.discs) || 1);
    return { size: b.media, height: md[0], thickness: md[1] + (n > 2 ? (n - 2) * 5 : 0), guessed: false };
  }
  let size = b.size || '';
  let height = Number(b.heightCm) || 0;
  const hint = `${b.series || ''} ${b.publisher || ''}`;
  if (!size && height) size = sizeFromHeight(height);
  if (!size) {
    if (/文庫/.test(hint)) size = '文庫';
    else if (/新書/.test(hint)) size = '新書';
  }
  if (!height) height = SIZE_HEIGHT[size] || 19;
  if (!size) size = sizeFromHeight(height) || '四六判';
  const pages = Number(b.pages) || (size === '文庫' ? 300 : size === '新書' ? 240 : 280);
  const soft = size === '文庫' || size === '新書';
  const thick = Math.max(5, Math.round(pages * (soft ? 0.045 : 0.06) + (soft ? 2 : 5)));
  return { size, height, thickness: thick, guessed: !(b.heightCm || b.size) };
}

function groupKey(b, strategy) {
  if (strategy === 'author') return (b.authors && b.authors[0]) || '著者不明';
  if (strategy === 'size') return bookDims(b).size;
  if (strategy === 'location') return b.location || '置き場所なし';
  return b.field || '未分類';
}

function sortGroups(keys, strategy, counts) {
  if (strategy === 'field') return keys.sort((a, b) => (FIELD_ORDER.indexOf(a) + 1 || 99) - (FIELD_ORDER.indexOf(b) + 1 || 99) || coll.compare(a, b));
  if (strategy === 'size') {
    const order = ['文庫', '新書', '四六判', 'A5', '菊判', 'B5', '大型', 'CD', 'Blu-ray', 'DVD', 'ゲーム'];
    return keys.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  }
  return keys.sort((a, b) => counts[b] - counts[a] || coll.compare(a, b));
}

function sortInGroup(list) {
  // 著者 → シリーズ（巻順）→ 書名 の順に並べる
  return list.sort(({ b: a }, { b }) =>
    coll.compare((a.authors || [])[0] || '', (b.authors || [])[0] || '') ||
    coll.compare(a.seriesName || '', b.seriesName || '') ||
    (Number(a.volume) || 0) - (Number(b.volume) || 0) ||
    coll.compare(a.series || '', b.series || '') ||
    coll.compare(a.title || '', b.title || ''));
}

/**
 * books: 本の配列, shelves: [{id, name, rows:[{width(cm), height(cm)}]}]
 * opts: { strategy: 'field'|'author'|'size'|'location', bigBottom: bool, spare: 0.0-0.3, includeStatuses: [] }
 */
function makePlan(books, shelves, opts = {}) {
  const strategy = opts.strategy || 'field';
  const spare = opts.spare == null ? 0.1 : opts.spare; // 各段に残す余裕（割合）
  const bigBottom = opts.bigBottom !== false;

  const rows = [];
  for (const sh of shelves) {
    (sh.rows || []).forEach((r, i) => {
      if (!(r.width > 0 && r.height > 0)) return;
      rows.push({ shelfId: sh.id, shelfName: sh.name, row: i + 1, width: r.width, height: r.height, capMm: r.width * 10 * (1 - spare), usedMm: 0, books: [] });
    });
  }

  // 冊数ぶん展開
  const items = [];
  for (const b of books) {
    if (opts.excludeStatuses && opts.excludeStatuses.includes(b.status)) continue;
    const d = bookDims(b);
    for (let c = 0; c < (b.copies || 1); c++) items.push({ b, ...d });
  }

  // グループ分け
  const groups = new Map();
  for (const it of items) {
    const k = groupKey(it.b, strategy);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }
  const counts = Object.fromEntries([...groups].map(([k, v]) => [k, v.length]));
  const keys = sortGroups([...groups.keys()], strategy, counts);

  // 本棚に余裕があるときは、上の段に詰め込まず全部の段へ均等に散らす（あとで増えた本も入れやすい）
  const totalNeed = items.reduce((s, x) => s + x.thickness, 0);
  const totalCap = rows.reduce((s, r) => s + r.capMm, 0);
  const evenRatio = totalCap ? Math.min(1, Math.max(0.35, (totalNeed / totalCap) * 1.08)) : 1;
  for (const r of rows) { r.fullCap = r.capMm; r.capMm = r.capMm * evenRatio; }

  const fits = (row, it) => it.height + 1 <= row.height && row.usedMm + it.thickness <= row.capMm;
  const pending = [];
  let cursor = 0;
  for (const k of keys) {
    const list = groups.get(k);
    for (const it of sortInGroup(list)) {
      const tall = it.height > 21;
      let target = -1;
      if (tall && bigBottom) {
        // 大きく重い本は下の段から
        for (let i = rows.length - 1; i >= 0; i--) if (fits(rows[i], it)) { target = i; break; }
      } else {
        for (let i = cursor; i < rows.length; i++) if (fits(rows[i], it)) { target = i; break; }
        if (target < 0) for (let i = 0; i < cursor; i++) if (fits(rows[i], it)) { target = i; break; }
      }
      if (target < 0) { pending.push({ it, k }); continue; }
      const r = rows[target];
      r.books.push({ id: it.b.id, title: it.b.title, authors: it.b.authors || [], field: it.b.field || '未分類', group: k, size: it.size, height: it.height, thickness: it.thickness, cover: it.b.cover || '' });
      r.usedMm += it.thickness;
      // 幅が足りずに次の段へ進んだときだけカーソルを進める（高さで飛んだ大きな本はカーソルを動かさない）
      if (target > cursor && it.height + 1 <= rows[cursor].height) cursor = target;
    }
  }

  // 均等配分で入らなかった本は、段の容量いっぱいまで使って入れ直す
  const overflow = [];
  for (const r of rows) r.capMm = r.fullCap;
  for (const { it, k } of pending) {
    const tall = it.height > 21 && bigBottom;
    const order = tall ? [...rows.keys()].reverse() : [...rows.keys()];
    const target = order.find(i => fits(rows[i], it));
    if (target == null) { overflow.push({ id: it.b.id, title: it.b.title, group: k, size: it.size, thickness: it.thickness, height: it.height }); continue; }
    const r = rows[target];
    r.books.push({ id: it.b.id, title: it.b.title, authors: it.b.authors || [], field: it.b.field || '未分類', group: k, size: it.size, height: it.height, thickness: it.thickness, cover: it.b.cover || '' });
    r.usedMm += it.thickness;
  }

  // 段ごとの見出し（その段に多いグループ）
  for (const r of rows) {
    const c = {};
    for (const x of r.books) c[x.group] = (c[x.group] || 0) + 1;
    r.groups = Object.entries(c).sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, n }));
    r.fill = r.width ? Math.round((r.usedMm / (r.width * 10)) * 100) : 0;
  }

  // 足りない収納の目安
  const needMm = overflow.reduce((s, x) => s + x.thickness, 0);
  const tallest = overflow.reduce((m, x) => Math.max(m, x.height), 0);
  const totalMm = items.reduce((s, x) => s + x.thickness, 0);
  const capMm = rows.reduce((s, r) => s + r.width * 10, 0);
  const sizeCount = {};
  for (const it of items) sizeCount[it.size] = (sizeCount[it.size] || 0) + 1;

  return {
    strategy, createdAt: new Date().toISOString(),
    rows: rows.map(({ capMm: _c, fullCap: _f, ...r }) => r),
    overflow,
    totals: {
      books: items.length,
      placed: items.length - overflow.length,
      needCm: Math.round(totalMm / 10),
      capacityCm: Math.round(capMm / 10),
      overflowCm: Math.round(needMm / 10),
      overflowTallestCm: tallest,
      guessed: items.filter(x => x.guessed).length,
      sizes: sizeCount,
    },
  };
}

// AI に渡す要約
function planSummary(plan, shelves, stats) {
  const t = plan.totals;
  let s = `蔵書：${t.books}冊（背の合計 約${t.needCm}cm）。判型：${Object.entries(t.sizes).map(([k, v]) => `${k}${v}冊`).join('、')}${t.guessed ? `（うち${t.guessed}冊は大きさを推定）` : ''}\n`;
  s += `分野別：${stats.fields.map(f => `${f.name}${f.n}`).join('、')}\n`;
  s += `よく持っている著者：${stats.authors.slice(0, 10).map(f => `${f.name}${f.n}`).join('、')}\n`;
  s += `本棚：${shelves.map(sh => `${sh.name}（${sh.rows.map((r, i) => `${i + 1}段目 幅${r.width}×高さ${r.height}cm`).join('、')}）`).join(' / ')}（合計の幅 ${t.capacityCm}cm）\n`;
  s += `自動で作った配置案（${{ field: '分野ごと', author: '著者ごと', size: '大きさごと', location: '今の置き場所ごと' }[plan.strategy]}）：\n`;
  for (const r of plan.rows) s += `- ${r.shelfName} ${r.row}段目（高さ${r.height}cm）：${r.groups.map(g => `${g.name}${g.n}冊`).join('、') || '空き'}／埋まり${r.fill}%\n`;
  if (plan.overflow.length) s += `入りきらない本：${plan.overflow.length}冊（約${t.overflowCm}cm、最大の高さ${t.overflowTallestCm}cm）\n`;
  return s;
}

module.exports = { makePlan, planSummary, bookDims };
