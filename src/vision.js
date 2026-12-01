// Claude API を使う処理：背表紙の読み取り・本棚の寸法推定・分野の推定・並べ方の相談
async function callClaude({ apiKey, model, content, maxTokens = 4000 }) {
  if (!apiKey) throw new Error('この機能には Claude API キーの設定が必要です（設定画面から入力）');
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: model || 'claude-sonnet-5-5', max_tokens: maxTokens, messages: [{ role: 'user', content }] }),
    signal: AbortSignal.timeout(180000),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(`Claude API エラー: ${(j.error && j.error.message) || res.status}`);
  return (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
}

function pickJson(text, open = '[') {
  const close = open === '[' ? ']' : '}';
  const a = text.indexOf(open);
  const b = text.lastIndexOf(close);
  if (a < 0 || b < a) return null;
  try { return JSON.parse(text.slice(a, b + 1)); } catch (_) { return null; }
}

const image = (base64, mediaType) => ({ type: 'image', source: { type: 'base64', media_type: mediaType || 'image/jpeg', data: base64 } });

// ---------- 背表紙・表紙から本を読む ----------
const BOOKS_PROMPT = `この写真には本・CD・DVD・Blu-ray などが写っています（積まれた背表紙、棚、表紙、ケースなど）。
写っているものを1点ずつすべて読み取り、次の JSON 配列だけを出力してください。説明文は不要です。
[{"type": "本|CD|DVD|Blu-ray|ゲーム|その他", "title": "書名・作品名", "author": "著者・アーティスト・出演者（読めなければ空文字）", "publisher": "出版社・レーベル（読めなければ空文字）", "isbn": "ISBN・JANコードが写っていれば数字、なければ空文字"}]
- 日本語の背表紙は縦書きです。シリーズ名ではなくその本の書名を入れてください。巻数があれば書名に含めてください。
- 文庫の整理番号（例：つ-29-1）は書名に入れないでください。
- 一部しか読めない本も、読めた範囲で入れてください。本が写っていなければ [] を出力してください。`;

async function readBooksFromPhoto({ apiKey, model, base64, mediaType }) {
  const text = await callClaude({ apiKey, model, content: [image(base64, mediaType), { type: 'text', text: BOOKS_PROMPT }] });
  const arr = pickJson(text, '[') || [];
  return arr.filter(x => x && x.title).map(x => ({
    title: String(x.title).trim(),
    author: String(x.author || '').trim(),
    publisher: String(x.publisher || '').trim(),
    isbn: String(x.isbn || '').trim(),
    media: ['本', 'CD', 'DVD', 'Blu-ray', 'ゲーム', 'その他'].includes(x.type) ? x.type : '本',
  }));
}

// ---------- 本棚の写真から段の寸法を推定 ----------
const SHELF_PROMPT = `この写真は家の本棚です（空でも本が入っていても構いません）。
本棚の段の構成と、各段の内寸（本を置ける幅と高さ）を推定し、次の JSON だけを出力してください。
{"name": "本棚の呼び名（例：白い本棚、壁の棚）", "rows": [{"width_cm": 数値, "height_cm": 数値, "note": "気づいたこと（空文字可）"}], "depth_cm": 数値, "confidence": "high|medium|low", "notes": "推定の根拠や注意（日本語で短く）"}
- rows は上の段から順に並べてください。扉付きや引き出しの段は note に書き、本を置けない段は height_cm を 0 にしてください。
- 寸法の手がかりとして、写っている本の大きさを使ってください（文庫は高さ約15cm、新書約17.5cm、単行本（四六判）約19cm、A5判約21cm、雑誌・B5約26cm、本の厚みは文庫で約1.5cm）。
- 一般的なカラーボックスは段の内寸が幅約42cm・高さ約30cm、一般的な本棚の幅は60cm・80cm・90cm前後です。
- 読み取れない場合も、最も可能性が高い値を入れて confidence を low にしてください。`;

async function readShelfFromPhoto({ apiKey, model, base64, mediaType }) {
  const text = await callClaude({ apiKey, model, content: [image(base64, mediaType), { type: 'text', text: SHELF_PROMPT }], maxTokens: 2000 });
  const j = pickJson(text, '{');
  if (!j || !Array.isArray(j.rows)) throw new Error('本棚の段を読み取れませんでした。正面から全体が入るように撮ってください');
  return {
    name: String(j.name || '本棚').trim(),
    rows: j.rows.map(r => ({ width: Math.round(Number(r.width_cm) || 0), height: Math.round(Number(r.height_cm) || 0), note: String(r.note || '') })).filter(r => r.width > 0),
    depth: Math.round(Number(j.depth_cm) || 0),
    confidence: j.confidence || 'low',
    notes: String(j.notes || ''),
  };
}

// ---------- 分野の推定 ----------
const FIELDS = ['総記', '哲学・宗教', '歴史・地理', '社会科学', '自然科学', '技術・工学', '産業', '芸術・スポーツ', '言語', '文学'];

async function classifyBooks({ apiKey, model, books, extraFields = [] }) {
  const choices = [...FIELDS, ...extraFields.filter(f => !FIELDS.includes(f))];
  const lines = books.map((b, i) => `${i}\t${b.title}\t${(b.authors || []).join('、')}\t${b.publisher || ''}\t${b.series || ''}`).join('\n');
  const prompt = `次の本それぞれについて、日本十進分類法(NDC)の分類番号（3桁程度）と、分野を下の選択肢から1つ選んでください。
選択肢：${choices.join(' / ')}
（ライトノベル・小説・エッセイ・詩は「文学」、漫画・画集・料理・スポーツ・趣味は「芸術・スポーツ」）
番号\t書名\t著者\t出版社\tシリーズ
${lines}

次の JSON 配列だけを出力してください：[{"i": 番号, "ndc": "913.6", "field": "文学"}]`;
  const text = await callClaude({ apiKey, model, content: [{ type: 'text', text: prompt }], maxTokens: 8000 });
  const arr = pickJson(text, '[') || [];
  return arr.filter(x => x && Number.isInteger(x.i) && books[x.i]).map(x => ({ id: books[x.i].id, ndc: String(x.ndc || ''), field: choices.includes(x.field) ? x.field : '' }));
}

// ---------- 並べ方の相談 ----------
async function adviseArrangement({ apiKey, model, summary, wish, photos = [] }) {
  const content = [
    ...photos.slice(0, 3).map(p => image(p.base64, p.mediaType)),
    { type: 'text', text: `あなたは家の本棚の整理が得意な司書です。次の蔵書と本棚の情報をもとに、日本語で具体的な並べ方を提案してください。
- まず結論（どの段に何を置くか）を段ごとに短く。続けて理由とコツを3〜6個の箇条書きで。
- 写真があれば本棚の様子（光の当たり方、扉、手の届きやすさ）も考慮してください。
- 入りきらない本がある場合は、減らす候補の選び方か、追加で必要な収納（幅・段の高さ）を数値で示してください。
- 見出しと箇条書きを使った Markdown で、全体で600字程度にまとめてください。

${summary}

本人の希望：${wish || '（特になし）'}` },
  ];
  return callClaude({ apiKey, model, content, maxTokens: 3000 });
}

// ---------- シリーズのまとめ ----------
async function groupSeries({ apiKey, model, books, existing = [] }) {
  const lines = books.map((b, i) => [i, b.title, (b.authors || []).join('、'), b.publisher || '', (b.seriesHints || []).map(h => h.name + (h.num != null ? ' ; ' + h.num : '')).join(' / ')].join('\t')).join('\n');
  const prompt = `あなたは日本の書籍に詳しい司書です。次の蔵書の一覧から、同じ「作品シリーズ」に属する本を見つけ、シリーズ名と刊行順の巻番号を付けてください。
ルール：
- 作品のシリーズとは、同じ世界・登場人物で続いていく本のまとまりです（例：デルトラ・クエスト、デルフィニア戦記、守り人シリーズ、白狐魔記、ロードス島戦記、アリソン、古王国記〈アブホーセン〉、ハリー・ポッター）。各巻に別の書名が付いていても同じシリーズにしてください（例：「精霊の守り人」「闇の守り人」→ 守り人シリーズ）。
- 文庫・新書・ノベルスなどのレーベル（角川文庫、C★NOVELS、偕成社ワンダーランドなど）はシリーズではありません。
- シリーズ名は日本で一般的に使われる名前にしてください。既にあるシリーズ名：${existing.length ? existing.join('、') : '（なし）'}。同じシリーズならこの名前を使ってください。
- volume はシリーズ全体での刊行順の通し番号（第1部・第2部などがある場合も通しで）。上下巻・同じ作品の分冊は、上=その番号、下=その番号+0.5 のように小数で表してください。わからなければ null。
- 文庫版と単行本版など同じ巻が複数あっても、それぞれに同じ volume を付けてください。
- 単発の本（シリーズに属さない本）は出力しないでください。
- 「図書館のシリーズ情報」は参考です（レーベルが混ざっていることがあります）。

番号\t書名\t著者\t出版社\t図書館のシリーズ情報
${lines}

次の JSON 配列だけを出力してください：[{"series": "シリーズ名", "items": [{"i": 番号, "volume": 1}]}]`;
  const text = await callClaude({ apiKey, model, content: [{ type: 'text', text: prompt }], maxTokens: 12000 });
  const arr = pickJson(text, '[') || [];
  return arr.filter(g => g && g.series && Array.isArray(g.items)).map(g => ({
    series: String(g.series).trim(),
    items: g.items.filter(x => x && Number.isInteger(x.i) && books[x.i]).map(x => ({ id: books[x.i].id, volume: x.volume === null || x.volume === undefined || !Number.isFinite(Number(x.volume)) ? null : Number(x.volume) })),
  })).filter(g => g.items.length);
}

// ---------- シリーズの全巻リスト ----------
async function seriesCatalog({ apiKey, model, name, author, owned = [] }) {
  const ownedLines = owned.map(b => `- ${b.title}${b.publisher ? `（${b.publisher}）` : ''}${b.volume != null ? ` ← いま ${b.volume} 巻としている` : ''}`).join('\n');
  const prompt = `あなたは日本の書籍に詳しい司書です。シリーズ「${name}」（著者：${author || '不明'}）の、日本語版の全巻リストを作ってください。
- 刊行順に、外伝・短編集も含めてすべての巻を並べ、1から通し番号を付けてください（第1部・第2部などがあっても通しで）。外伝には side: true を付けてください。
- 同じ作品の上下巻・分冊は別の巻として、label に「上」「下」などを入れてください。
- 版によって巻の分け方が違う場合は、持っている本の出版社・版に合わせてください。持っている本：
${ownedLines || '（なし）'}
- まだ続いているシリーズは、あなたが知っている最新の巻まで並べ、completed を false にしてください。
- 知らないシリーズや自信がない場合は confidence を low にし、わかる範囲だけ出してください。でっち上げないでください。

次の JSON だけを出力してください：
{"series": "${name}", "completed": true, "confidence": "high|medium|low", "volumes": [{"num": 1, "title": "日本語版の書名", "label": "", "year": 2006, "side": false}], "owned": [{"title": "持っている本の書名そのまま", "num": 1}]}
owned には、持っている本それぞれが volumes の何番に当たるかを入れてください。`;
  const text = await callClaude({ apiKey, model, content: [{ type: 'text', text: prompt }], maxTokens: 8000 });
  const j = pickJson(text, '{');
  if (!j || !Array.isArray(j.volumes)) throw new Error('全巻リストを作れませんでした');
  return {
    completed: j.completed === true,
    confidence: j.confidence || 'low',
    volumes: j.volumes.filter(v => v && Number.isFinite(Number(v.num)) && v.title).map(v => ({
      num: Number(v.num), title: String(v.title).trim(), label: String(v.label || '').trim(), year: v.year ? String(v.year) : '', side: !!v.side,
    })),
    owned: (j.owned || []).filter(x => x && x.title && Number.isFinite(Number(x.num))).map(x => ({ title: String(x.title), num: Number(x.num) })),
  };
}

// ---------- 今日のおすすめ ----------
async function recommendBooks({ apiKey, model, candidates, recent, date }) {
  const lines = candidates.map((b, i) => `${i}\t${b.title}\t${(b.authors || []).join('、')}\t${b.field || ''}\t${b.status}${b.seriesName ? `\t${b.seriesName}${b.volume != null ? ' ' + b.volume + '巻' : ''}` : ''}${b.hint ? `\t(${b.hint})` : ''}`).join('\n');
  const prompt = `今日は ${date} です。家の本棚にある「まだ読んでいない本」から、今日読むのにおすすめの本を3冊選んでください。
- 季節・曜日、最近読み終えた本とのつながり、シリーズの続き、気分転換になる組み合わせなどを考えてください。
- 1冊目がいちばんのおすすめです。理由は、その本の内容に触れながら日本語で1〜2文（60字程度）で。押しつけがましくなく、読みたくなる書き方で。
最近読み終えた本：${recent.length ? recent.map(b => b.title).join('、') : '（なし）'}

番号\t書名\t著者\t分野\t状態\tシリーズ
${lines}

次の JSON 配列だけを出力してください：[{"i": 番号, "reason": "理由"}]`;
  const text = await callClaude({ apiKey, model, content: [{ type: 'text', text: prompt }], maxTokens: 1500 });
  const arr = pickJson(text, '[') || [];
  return arr.filter(x => x && Number.isInteger(x.i) && candidates[x.i]).slice(0, 3).map(x => ({ id: candidates[x.i].id, reason: String(x.reason || '').trim() }));
}

module.exports = { recommendBooks, seriesCatalog, groupSeries, readBooksFromPhoto, readShelfFromPhoto, classifyBooks, adviseArrangement };
