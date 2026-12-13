/*
 * ブラウザでのボール検出（iPhone / Android）。
 * 動画のデータを WebCodecs でデコードし、ボール検出モデル（TrackNet と同じ構造の ONNX）を
 * ONNX Runtime Web（WebGPU、なければ WebAssembly）で動かして、各フレームのボール位置を出す。
 * golf-swing-app/tools/court3d/tn_roi.py と同じ手順（ボールが見つかったら次のフレームは周辺だけを見る）。
 *
 * 使い方:
 *   const det = await Ball.createDetector(ort, modelUrlOrBuffer);
 *   const pts = await Ball.track(reader, info, t0, t1, det, onProgress);   // [[t, u, v|null], ...]（元動画の画素）
 */
(function (root) {
  'use strict';

  // 解析する範囲（1920x1080 の動画の中央 1280x512 = コートとその上の空中）を 640x256 にして入れる
  const CROP = { x: 320, y: 120, w: 1280, h: 512 };
  const IW = 640, IH = 256, RW = 320, RH = 128, FPS = 30;

  // ---- デコーダの設定（MP4 / MOV のサンプル記述から） ----

  function u32(b, o) { return ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3]; }
  function findBox(b, start, end, type) {
    for (let o = start; o + 8 <= end;) {
      const size = u32(b, o), t = String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]);
      if (size < 8) break;
      if (t === type) return { start: o, end: o + size, body: o + 8 };
      o += size;
    }
    return null;
  }
  function hex2(n) { return (n < 16 ? '0' : '') + n.toString(16).toUpperCase(); }
  /* track.stsdBox（mp4.js の parse 結果）から VideoDecoder の設定を作る */
  function decoderConfig(track) {
    const b = track.stsdBox;               // stsd: header(8) + version/flags(4) + count(4) + sample entry
    const entry = 16, entrySize = u32(b, entry), fmt = String.fromCharCode(b[entry + 4], b[entry + 5], b[entry + 6], b[entry + 7]);
    const width = (b[entry + 32] << 8) | b[entry + 33], height = (b[entry + 34] << 8) | b[entry + 35];
    const kids = entry + 8 + 78;
    if (fmt === 'avc1' || fmt === 'avc3') {
      const c = findBox(b, kids, entry + entrySize, 'avcC');
      const d = b.slice(c.body, c.end);
      return { codec: 'avc1.' + hex2(d[1]) + hex2(d[2]) + hex2(d[3]), description: d, codedWidth: width, codedHeight: height };
    }
    if (fmt === 'hvc1' || fmt === 'hev1') {
      const c = findBox(b, kids, entry + entrySize, 'hvcC');
      const d = b.slice(c.body, c.end);
      const space = ['', 'A', 'B', 'C'][d[1] >> 6], tier = (d[1] >> 5) & 1, profile = d[1] & 31;
      let compat = u32(d, 2), rev = 0;
      for (let i = 0; i < 32; i++) { rev = (rev << 1) | (compat & 1); compat >>>= 1; }
      const cons = []; for (let i = 6; i < 12; i++) cons.push(d[i]);
      while (cons.length && cons[cons.length - 1] === 0) cons.pop();
      const codec = fmt + '.' + space + profile + '.' + (rev >>> 0).toString(16).toUpperCase() + '.' + (tier ? 'H' : 'L') + d[12] +
        (cons.length ? '.' + cons.map(function (x) { return x.toString(16).toUpperCase(); }).join('.') : '');
      return { codec: codec, description: d, codedWidth: width, codedHeight: height };
    }
    throw new Error('この動画の形式（' + fmt + '）はまだ解析できません');
  }

  // ---- フレームを 30fps で取り出す ----

  /* t0〜t1 秒のフレームを 30fps 相当で取り出し、onFrame(t, rgba Uint8ClampedArray IW*IH*4) を呼ぶ */
  async function frames(reader, info, t0, t1, onFrame, crop) {
    crop = crop || CROP;
    const IW = crop.w / 2, IH = crop.h / 2;
    const v = info.video, cfg = decoderConfig(v);
    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(IW, IH) : Object.assign(document.createElement('canvas'), { width: IW, height: IH });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const sx = crop.x * cfg.codedWidth / 1920, sy = crop.y * cfg.codedHeight / 1080;
    const sw = crop.w * cfg.codedWidth / 1920, sh = crop.h * cfg.codedHeight / 1080;
    // 開始時刻より前の最後のキーフレームからデコードする
    let i0 = 0;
    for (let i = 0; i < v.count; i++) { if (v.times[i] > t0) break; if (!v.sync || v.sync[i]) i0 = i; }
    let i1 = v.count; for (let i = i0; i < v.count; i++) if (v.times[i] > t1 + 0.5) { i1 = i; break; }
    const pending = [];
    let error = null;
    const dec = new VideoDecoder({ output: function (f) { pending.push(f); }, error: function (e) { error = e; } });
    dec.configure(cfg);
    let nextGrid = t0, last = null;
    const emit = async function (item, tg) {
      ctx.drawImage(item.frame, sx, sy, sw, sh, 0, 0, IW, IH);
      await onFrame(tg, ctx.getImageData(0, 0, IW, IH).data);
    };
    // 30fps の格子の各時刻に、一番近いフレームを使う（前のフレームと今のフレームの中点より前の格子は前のフレーム）
    const handle = async function (f) {
      const t = f.timestamp / 1e6;
      if (last) {
        const mid = (last.t + t) / 2;
        while (nextGrid <= t1 + 1e-9 && nextGrid <= mid) {
          if (Math.abs(last.t - nextGrid) < 1 / FPS) await emit(last, nextGrid);
          nextGrid += 1 / FPS;
        }
        last.frame.close();
      }
      last = { t: t, frame: f };
    };
    for (let i = i0; i < i1; i++) {
      if (error) throw error;
      const data = await reader.read(v.offsets[i], v.sizes[i]);
      const pts = v.times[i] + (v.cts ? v.cts[i] / v.timescale : 0);
      dec.decode(new EncodedVideoChunk({ type: (!v.sync || v.sync[i]) ? 'key' : 'delta', timestamp: Math.round(pts * 1e6), data: data }));
      while (dec.decodeQueueSize > 8) await new Promise(function (r) { setTimeout(r, 1); });
      while (pending.length) { pending.sort(function (a, b) { return a.timestamp - b.timestamp; }); await handle(pending.shift()); }
    }
    await dec.flush();
    pending.sort(function (a, b) { return a.timestamp - b.timestamp; });
    while (pending.length) await handle(pending.shift());
    while (last && nextGrid <= t1 && Math.abs(last.t - nextGrid) < 1 / FPS) { await emit(last, nextGrid); nextGrid += 1 / FPS; }
    if (last) last.frame.close();
    dec.close();
  }

  // ---- ボール検出モデル ----

  async function createDetector(ort, model) {
    let session = null, ep = '';
    for (const e of ['webgpu', 'wasm']) {
      try { session = await ort.InferenceSession.create(model, { executionProviders: [e], graphOptimizationLevel: 'all' }); ep = e; break; } catch (err) { console.warn('ball model ' + e + ': ' + (err && err.message)); }
    }
    if (!session) throw new Error('この端末ではボール検出を動かせません');
    return { ort: ort, session: session, ep: ep };
  }
  /* 3 フレーム（新しい順、BGR、0-1）を (x0, y0, w, h) で切り出してモデルに入れ、ボールの中心（入力画素）を返す */
  async function detect(det, f0, f1, f2, x0, y0, w, h, IW, pred, still) {
    IW = IW || 640;
    const inp = new Float32Array(9 * w * h), plane = w * h;
    [f0, f1, f2].forEach(function (f, k) {
      for (let y = 0; y < h; y++) {
        let o = ((y0 + y) * IW + x0) * 4, p = y * w;
        for (let x = 0; x < w; x++, o += 4, p++) {
          inp[(k * 3) * plane + p] = f[o + 2] / 255;      // B
          inp[(k * 3 + 1) * plane + p] = f[o + 1] / 255;  // G
          inp[(k * 3 + 2) * plane + p] = f[o] / 255;      // R
        }
      }
    });
    const out = await det.session.run({ frames: new det.ort.Tensor('float32', inp, [1, 9, h, w]) });
    // TrackNet: 0-255 のクラス番号（128 以上がボール）。軽量モデル（train_small.py）: 0-1 の確率（0.5 以上）
    const heat = out.heat.data, thr = heat instanceof Float32Array ? 0.5 : 128;
    // しきい値以上の画素の塊の重心。予測位置 pred（入力画素）があり塊が複数なら、40 画素以内で一番近い塊、なければ一番大きな塊
    const seen = new Uint8Array(w * h), blobs = [];
    for (let i = 0; i < w * h; i++) {
      if (heat[i] < thr || seen[i]) continue;
      const stack = [i]; seen[i] = 1; let n = 0, sx = 0, sy = 0;
      while (stack.length) {
        const j = stack.pop(), x = j % w, y = (j - x) / w; n++; sx += x; sy += y;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const k = yy * w + xx; if (!seen[k] && heat[k] >= thr) { seen[k] = 1; stack.push(k); }
        }
      }
      blobs.push({ n: n, x: sx / n + x0, y: sy / n + y0 });
    }
    if (still) blobs = dropStill(still, blobs);
    if (!blobs.length) return null;
    if (pred && blobs.length > 1) {
      let near = null, dn = 40;
      blobs.forEach(function (b) { const d = Math.hypot(b.x - pred[0], b.y - pred[1]); if (d <= dn) { dn = d; near = b; } });
      if (near) return [near.x, near.y];
    }
    let best = blobs[0];
    blobs.forEach(function (b) { if (b.n > best.n) best = b; });
    return [best.x, best.y];
  }

  /* 0.5 秒ほど同じ所から動かない塊（ボールかご・転がっているボール）は、打ち合いの球ではないので外す。
     still = { min: 何回続いたら外すか, i: いまのフレーム番号, list: [[x, y, 回数, 最後のフレーム]] } */
  function dropStill(still, blobs) {
    blobs.forEach(function (b) {
      const e = still.list.find(function (e) { return Math.abs(e[0] - b.x) <= 4 && Math.abs(e[1] - b.y) <= 4; });
      if (e) { e[0] = b.x; e[1] = b.y; e[2]++; e[3] = still.i; } else still.list.push([b.x, b.y, 1, still.i]);
    });
    still.list = still.list.filter(function (e) { return still.i - e[3] <= 60; });
    return blobs.filter(function (b) {
      return !still.list.some(function (e) { return e[2] >= still.min && Math.abs(e[0] - b.x) <= 4 && Math.abs(e[1] - b.y) <= 4; });
    });
  }

  /* t0〜t1 秒のボール位置。ボールが見つかったら、次は予測位置の周辺（画面の 1/4）だけを見る */
  /* 球を探す範囲（1920x1080 換算）。コートの 4 隅から、コート全体とその上の空中が入る範囲。幅・高さは 64 の倍数（半分にしてモデルへ） */
  function cropFromCorners(px) {
    if (!px) return CROP;
    const xs = px.map(function (p) { return p[0]; }), ys = px.map(function (p) { return p[1]; });
    let x0 = Math.max(0, Math.min.apply(null, xs) - 120), x1 = Math.min(1920, Math.max.apply(null, xs) + 120);
    let y0 = Math.max(0, Math.min.apply(null, ys) - 260), y1 = Math.min(1080, Math.max.apply(null, ys) + 60);
    const w = Math.min(1920, Math.max(640, Math.ceil((x1 - x0) / 64) * 64)), h = Math.min(1024, Math.max(256, Math.ceil((y1 - y0) / 64) * 64));
    x0 = Math.max(0, Math.min(1920 - w, Math.round((x0 + x1 - w) / 2)));
    y0 = Math.max(0, Math.min(1080 - h, Math.round((y0 + y1 - h) / 2)));
    return { x: x0, y: y0, w: w, h: h };
  }

  // every: 球を探すのは every フレームに 1 回（2 なら 15fps。モデルの計算が半分。公開データでバウンドの F1 0.95 → 0.94）
  // stillMin: 同じ所に stillMin 回続けて出た塊を外す（0 / 省略で使わない。テストの track.py の STATIC と同じ）
  async function track(reader, info, t0, t1, det, onProgress, crop, every, stillMin) {
    crop = crop || CROP; every = every || 1;
    const still = stillMin ? { min: stillMin, i: 0, list: [] } : null;
    const IW = crop.w / 2, IH = crop.h / 2;
    const buf = [], hist = [], res = [];
    let n = 0;
    const total = Math.max(1, Math.round((t1 - t0) * FPS));
    await frames(reader, info, t0, t1, async function (t, rgba) {
      buf.push(rgba); if (buf.length > 3) buf.shift();
      if (buf.length < 3) { n++; return; }
      const i = n++;
      if (every > 1 && i % every) { if (onProgress) onProgress(Math.min(1, n / total)); return; }
      let pos = null, pred = null;
      if (still) still.i = i;
      const recent = hist.filter(function (h) { return i - h[0] <= 2 * every; });
      if (recent.length) {
        const a = recent.length >= 2 ? recent[recent.length - 2] : null, b = recent[recent.length - 1];
        const k = i - b[0];
        const vx = a ? (b[1] - a[1]) / Math.max(1, b[0] - a[0]) : 0, vy = a ? (b[2] - a[2]) / Math.max(1, b[0] - a[0]) : 0;
        const px = b[1] + vx * k, py = b[2] + vy * k; pred = [px, py];
        const x0 = Math.round(Math.min(Math.max(px - RW / 2, 0), IW - RW)), y0 = Math.round(Math.min(Math.max(py - RH / 2, 0), IH - RH));
        pos = await detect(det, buf[2], buf[1], buf[0], x0, y0, RW, RH, IW, pred, still);
      }
      if (!pos) pos = await detect(det, buf[2], buf[1], buf[0], 0, 0, IW, IH, IW, pred, still);
      if (pos) hist.push([i, pos[0], pos[1]]);
      res.push([Math.round(t * 1e4) / 1e4].concat(pos ? [Math.round((crop.x + pos[0] * 2) * 10) / 10, Math.round((crop.y + pos[1] * 2) * 10) / 10] : [null, null]));
      if (onProgress) onProgress(Math.min(1, n / total));
    }, crop);
    return res;
  }

  const Ball = { decoderConfig: decoderConfig, frames: frames, createDetector: createDetector, detect: detect, dropStill: dropStill, track: track, cropFromCorners: cropFromCorners, CROP: CROP };
  if (typeof module !== 'undefined' && module.exports) module.exports = Ball;
  else root.Ball = Ball;
})(typeof self !== 'undefined' ? self : this);
