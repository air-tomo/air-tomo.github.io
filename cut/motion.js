/*
 * 人の動きのない区間（チェンジコート中・空のコート）を見つける。
 *
 * 打球音だけだと、チェンジコートで選手がベンチにいる間に聞こえる隣のコートの打球や、ポイント間の物音を
 * ポイントと間違えることがある（公開されている試合 6 本で、余計な区間の約 4 割がこれ）。
 * 各区間のキーフレーム（約 1 秒ごと、単独でデコードできるので速い）を 160×90 の白黒に縮め、
 * 画面の下半分（手前のコート）で 1 秒前から変わった画素の割合を見る。一度も 0.4% を超えなければ
 * 「人の動きなし」とする。
 * 実測（公開試合 6 本・本物のラリー 201 区間）: 本物のラリーの最小値は 7.8‰（1 区間だけ 0 があったが
 * 時速 36km の軽い打球 1 本）。自分たちの動画（真後ろ・低い位置、ほぼ地面の高さ）でも本物の区間は消えない。
 */
(function (root) {
  'use strict';
  const W = 160, H = 90;
  const DIFF = 18;          // 画素の明るさがこれ以上変われば「変わった」
  const EMPTY = 4 / 1000;   // 下半分で変わった画素の割合の最大がこれ未満なら人の動きなし
  const NEAR_FROM = 0.55;   // 画面のこの高さより下を見る（手前のコート）
  const MAX_CLIP_SEC = 25;  // これより長い区間は見ない（余計な区間はどれも 25 秒以下だった）
  const MIN_KEYS = 3;       // キーフレームがこれより少なければ判断しない
  const MAX_KEY_GAP = 3;    // キーフレームの間隔がこれより長い動画では判断しない

  function keyframes(v, a, b) {
    const out = [];
    for (let i = 0; i < v.count; i++) {
      const t = v.times[i];
      if (t > b) break;
      if (t >= a && (!v.sync || v.sync[i])) out.push(i);
    }
    return out;
  }

  /* 区間ごとに true（人の動きなし）/ false / null（判断しない）を返す */
  async function emptyClips(reader, info, clips, onProgress, grab) {
    const v = info.video;
    if (v && grab) return emptyGrab(v, clips, onProgress, grab);
    if (!v || typeof VideoDecoder === 'undefined' || !root.Ball) return clips.map(function () { return null; });
    let cfg;
    try {
      cfg = root.Ball.decoderConfig(v);
      const sup = await VideoDecoder.isConfigSupported(cfg);
      if (!sup || !sup.supported) return clips.map(function () { return null; });
    } catch (e) { return clips.map(function () { return null; }); }
    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(W, H) : Object.assign(document.createElement('canvas'), { width: W, height: H });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const y0 = Math.floor(H * NEAR_FROM);
    const gray = function () {
      const d = ctx.getImageData(0, y0, W, H - y0).data, g = new Uint8Array(d.length / 4);
      for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
      return g;
    };
    const out = [];
    for (let k = 0; k < clips.length; k++) {
      const c = clips[k];
      let res = null;
      const keys = c.end - c.start <= MAX_CLIP_SEC ? keyframes(v, c.start, c.end) : [];
      let ok = keys.length >= MIN_KEYS;
      for (let i = 1; ok && i < keys.length; i++) if (v.times[keys[i]] - v.times[keys[i - 1]] > MAX_KEY_GAP) ok = false;
      if (ok) {
        const frames = [];
        let error = null;
        const dec = new VideoDecoder({
          output: function (f) { ctx.drawImage(f, 0, 0, W, H); frames.push({ t: f.timestamp, g: gray() }); f.close(); },
          error: function (e) { error = e; }
        });
        try {
          dec.configure(cfg);
          for (const i of keys) {
            const data = await reader.read(v.offsets[i], v.sizes[i]);
            dec.decode(new EncodedVideoChunk({ type: 'key', timestamp: Math.round(v.times[i] * 1e6), data: data }));
          }
          await dec.flush();
        } catch (e) { error = e; }
        try { dec.close(); } catch (e) { /* 閉じ済み */ }
        if (!error && frames.length >= MIN_KEYS) {
          frames.sort(function (a, b) { return a.t - b.t; });
          let most = 0;
          for (let i = 1; i < frames.length; i++) {
            const a = frames[i - 1].g, b = frames[i].g;
            let n = 0;
            for (let j = 0; j < a.length; j++) if (Math.abs(a[j] - b[j]) > DIFF) n++;
            most = Math.max(most, n / a.length);
          }
          res = most < EMPTY;
        }
      }
      out.push(res);
      if (onProgress) onProgress((k + 1) / clips.length);
    }
    return out;
  }

  /* iPhone アプリ: フレームを端末から受け取る（grab(times, w, h, gray, after) → [Uint8ClampedArray|null]。cut/play.js analyzeGrab と同じ） */
  async function emptyGrab(v, clips, onProgress, grab) {
    const y0 = Math.floor(H * NEAR_FROM), out = [];
    for (let k = 0; k < clips.length; k++) {
      const c = clips[k];
      let res = null;
      const keys = c.end - c.start <= MAX_CLIP_SEC ? keyframes(v, c.start, c.end) : [];
      let ok = keys.length >= MIN_KEYS;
      for (let i = 1; ok && i < keys.length; i++) if (v.times[keys[i]] - v.times[keys[i - 1]] > MAX_KEY_GAP) ok = false;
      if (ok) {
        const fr = (await grab(keys.map(function (i) { return v.times[i]; }), W, H, true, 0.05)).filter(Boolean);
        if (fr.length >= MIN_KEYS) {
          let most = 0;
          for (let i = 1; i < fr.length; i++) {
            const a = fr[i - 1], b = fr[i];
            let n = 0;
            for (let j = y0 * W; j < W * H; j++) if (Math.abs(a[j] - b[j]) > DIFF) n++;
            most = Math.max(most, n / ((H - y0) * W));
          }
          res = most < EMPTY;
        }
      }
      out.push(res);
      if (onProgress) onProgress((k + 1) / clips.length);
    }
    return out;
  }

  const Motion = { emptyClips: emptyClips, EMPTY: EMPTY, MAX_CLIP_SEC: MAX_CLIP_SEC };
  if (typeof module !== 'undefined' && module.exports) module.exports = Motion;
  else root.Motion = Motion;
})(typeof self !== 'undefined' ? self : this);
