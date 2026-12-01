# Hondana — お家図書館

家にある本・CD・DVD を一覧にして、分野・著者・出版社・キーワード・置き場所・シリーズで管理する Mac アプリです。
スマホで撮った写真から登録でき、表紙や分野は自動で付きます。データはすべて自分の Mac の中に保存されます。

![Hondana の紹介](docs/hondana-intro.png)

![Hondana でできること](docs/hondana-features.png)

## できること

- **スマホで撮って登録**：裏表紙のバーコードを撮ると、1枚に何冊写っていても読み取ります。背表紙の写真から書名を読み取ることもできます（Claude API キーが必要）。スマホはアプリ不要で、Mac に表示される QR コードを読むだけです（同じ Wi-Fi 内）。
- **表紙・書誌・分野を自動取得**：openBD・国立国会図書館サーチ・Google Books・版元ドットコムなどから取得します。分野は日本十進分類（NDC）や C コードから決め、決まらない本は AI が推定します。
- **CD・DVD・Blu-ray**：ケース裏のバーコードから登録（MusicBrainz・楽天ブックス）。
- **シリーズ管理**：持っている巻・持っていない巻、全巻数、完結・続刊、新刊と発売予定、買う予定リスト。
- **統計**：分野別・著者別・出版社別・置き場所別に、どれだけ持っているかがわかります。
- **本棚と並べ方**：本棚の写真から段の寸法を読み取り、分野・著者・大きさごとの並べ方を図で提案します。
- **今日の一冊**：積んである本から、シリーズの続きや読みかけの本を中心に毎日おすすめします。

## 必要なもの

- macOS（Apple シリコン / Intel）
- [Node.js](https://nodejs.org/) 20 以上
- 任意：[Claude API キー](https://console.anthropic.com/)（背表紙・本棚の写真の読み取り、AI による分類・シリーズ・おすすめ）
- 任意：[楽天ウェブサービス](https://webservice.rakuten.co.jp/) のアプリID・アクセスキー（DVD・国内盤 CD の情報、新刊の発売予定）

キーがなくても、バーコードでの登録・表紙・分野・統計・シリーズの基本機能は使えます。

## 入れ方

```bash
cd Hondana
bash scripts/install.sh   # 依存パッケージを入れ、.app を作って /Applications に入れて起動します
```

開発中は `npm install && npm start` でも起動できます。
API キーなどは、アプリ右上の ⚙︎（設定）から入れてください（Mac のキーチェーンで暗号化して保存されます）。

## 使い方

1. 右上の「📱 スマホで取り込む」を押し、表示された QR コードをスマホのカメラで読み取ります。
2. 置き場所（例：リビングの山）を選び、裏表紙のバーコードを撮ります。
3. 読み取った本は「取り込み待ち」に並ぶので、確認して「本棚に追加」します。

ISBN・JAN の手入力、書名での検索、Mac にある写真のドラッグ＆ドロップでも登録できます。

## データとプライバシー

- 本のデータは `~/Library/Application Support/Hondana/library/`（`library.json` と表紙画像）に保存されます。設定で保存先を変えられます。
- CSV・Markdown・JSON に書き出せます（設定画面）。
- 書誌や表紙を調べるときは、ISBN や書名を各サービス（openBD・国立国会図書館・Google Books・版元ドットコム・Amazon の書影・MusicBrainz・楽天）に問い合わせます。AI の機能を使うときは、書名や写真を Claude API に送ります。
- スマホ用のページは同じ Wi-Fi 内だけで使え、URL に含まれる鍵がないと開けません。

## GitHub で管理する場合

```bash
bash scripts/git-setup.sh   # gh でログインしていれば非公開リポジトリ「Hondana」を作って上げます
```

本のデータ（`library.json`・表紙・写真・設定・書き出したファイル）は `.gitignore` で除外し、コミット前のチェック（`.githooks/pre-commit`）でも止めます。

## しくみ

| ファイル | 役割 |
|---|---|
| `src/main.js` | Electron 本体。取り込みの処理、シリーズ、おすすめ、設定 |
| `src/server.js` | スマホ用の LAN 内 Web サーバー（ポート 8765、鍵付き URL） |
| `src/lookup.js` | ISBN・JAN の検証、書誌・表紙・シリーズの検索 |
| `src/vision.js` | Claude API を使う処理（写真の読み取り・分類・シリーズ・おすすめ） |
| `src/planner.js` | 本棚への並べ方の計算 |
| `src/renderer/` | Mac の画面（バーコードは macOS の Vision、使えなければ ZXing で読み取り） |
| `src/mobile/index.html` | スマホの取り込みページ |
