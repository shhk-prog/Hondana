// 写真から ISBN バーコード（EAN-13, 978/979）を読み取る
// 1) Chromium 内蔵の BarcodeDetector（macOS の Vision を使う。1枚に複数冊でも可）
// 2) 使えない/見つからない場合は ZXing で全体＋分割して読む

(function () {
  function loadImage(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('写真を開けませんでした'));
      img.src = dataUrl;
    });
  }

  function toCanvas(img, sx = 0, sy = 0, sw = img.naturalWidth, sh = img.naturalHeight, maxSide = 2400, rotate = false) {
    const scale = Math.min(1, maxSide / Math.max(sw, sh));
    const w = Math.round(sw * scale), h = Math.round(sh * scale);
    const c = document.createElement('canvas');
    c.width = rotate ? h : w;
    c.height = rotate ? w : h;
    const ctx = c.getContext('2d');
    if (rotate) { ctx.translate(h, 0); ctx.rotate(Math.PI / 2); }
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
    return c;
  }

  function tiles(img) {
    const W = img.naturalWidth, H = img.naturalHeight;
    const out = [];
    // 2x2 と 3x3 の重なりありの分割
    for (const n of [2, 3]) {
      const tw = W / n * 1.4, th = H / n * 1.4;
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
        const x = Math.max(0, Math.min(W - tw, (W / n) * i - (tw - W / n) / 2));
        const y = Math.max(0, Math.min(H - th, (H / n) * j - (th - H / n) / 2));
        out.push([x, y, Math.min(tw, W), Math.min(th, H)]);
      }
    }
    return out;
  }

  const isIsbnLike = (s) => /^\d{12,13}$/.test(s); // 本の ISBN（978…）・下段（192…）・CD/DVD の JAN・輸入盤の UPC

  async function withNative(img) {
    if (!('BarcodeDetector' in window)) return null;
    let det;
    try {
      const fmts = await window.BarcodeDetector.getSupportedFormats();
      if (!fmts.includes('ean_13')) return null;
      det = new window.BarcodeDetector({ formats: ['ean_13', 'upc_a'].filter(f => fmts.includes(f)) });
    } catch (_) { return null; }
    const found = new Map(); // 値 → {v, x, y}（x, y は写真全体に対する 0〜1 の位置）
    const run = async (canvas, withPos) => {
      try {
        const r = await det.detect(canvas);
        for (const x of r) {
          if (!isIsbnLike(x.rawValue)) continue;
          const bb = x.boundingBox;
          const pos = withPos && bb ? { x: (bb.x + bb.width / 2) / canvas.width, y: (bb.y + bb.height / 2) / canvas.height } : {};
          const prev = found.get(x.rawValue);
          if (!prev || (prev.x == null && pos.x != null)) found.set(x.rawValue, { v: x.rawValue, ...pos });
        }
      } catch (_) {}
    };
    await run(toCanvas(img), true);
    await run(toCanvas(img, 0, 0, img.naturalWidth, img.naturalHeight, 2400, true));
    // 小さく写ったバーコードを拾うため分割しても読む
    for (const t of tiles(img)) await run(toCanvas(img, ...t, 1800));
    return [...found.values()];
  }

  function withZxing(img) {
    const Z = window.ZXing;
    if (!Z) return [];
    const hints = new Map();
    hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.UPC_A]);
    hints.set(Z.DecodeHintType.TRY_HARDER, true);
    const reader = new Z.MultiFormatReader();
    reader.setHints(hints);
    const found = new Set();
    const tryCanvas = (c) => {
      try {
        const src = new Z.HTMLCanvasElementLuminanceSource(c);
        const bmp = new Z.BinaryBitmap(new Z.HybridBinarizer(src));
        const r = reader.decode(bmp);
        const t = r.getText();
        if (isIsbnLike(t)) found.add(t);
      } catch (_) {}
    };
    tryCanvas(toCanvas(img, 0, 0, img.naturalWidth, img.naturalHeight, 1600));
    tryCanvas(toCanvas(img, 0, 0, img.naturalWidth, img.naturalHeight, 1600, true));
    for (const t of tiles(img)) {
      tryCanvas(toCanvas(img, ...t, 1200));
      tryCanvas(toCanvas(img, ...t, 1200, true));
    }
    return [...found];
  }

  window.detectIsbnBarcodes = async function (dataUrl) {
    const img = await loadImage(dataUrl);
    const native = await withNative(img);
    if (native && native.some(c => !/^19[1-3]/.test(c.v))) return native;
    return withZxing(img).map(v => ({ v }));
  };
})();
