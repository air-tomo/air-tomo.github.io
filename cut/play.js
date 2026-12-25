/*
 * テニス: 動画全体を 1 秒ごとに見て「ポイント中」かどうかを判定し、ポイントの区間を切り出す。
 * 練習（ラリー練習・サーブ練習）の動画なら、区間を全部外す。
 *
 * 打球音だけで区切ると、ポイントの間の打球（ボール出し・隣のコート）や、短いポイント（エース・リターンミス）の扱いで
 * 区切りがずれやすい。そこで、
 *   1. 1 秒ごとのキーフレームを 320×180 の白黒にし、1 秒前から変わった画素の割合をコートの 24 区画ごとに数える（コートの角から）
 *   2. 同じ 1 秒の打球音（数・強さ・音量）
 *   3. 1 の 1 秒前からの変化の大きさ
 * の 54 個の数を、時間方向に畳み込む小さなモデル（重みは play_model.js、24 個の平均。学習ではポイントの取りこぼしを余計な 1 秒の 2 倍に数える）に入れて、1 秒ごとの「ポイント中」の確率を出す。
 * 確率が 0.5 を超えたところから 0.3 を下回るまでを 1 区間とし、前 2 秒・後 3 秒をつける。2 秒未満の短い山は、
 * 強い打球音があるときだけ残す（エース・リターンミスなどの短いポイント）。フォルトのサーブも 1 区間になる。
 *
 * 練習かどうか: 試合ではサーブの位置がポイントごとに左右交互に変わる（デュースサイド・アドサイド）。
 * 各区間の始めにベースライン付近で動いた場所の左右を見て、隣どうしの区間で左右が入れ替わる割合が 0.60 未満なら練習とみなす
 * （始まりが 18 秒未満しか離れていない組は、フォルトの後の 2nd サーブで同じ側かもしれないので数えない）。
 *
 * 精度（公開されている一般の人の試合 11 本＋練習 2 本、学習に使っていない動画で評価。tests/public/play/README.md）:
 *   ポイントごとに 1 区間で、サーブの 3 秒前〜0.5 秒後に始まり、ポイントの終わりの 1 秒前〜4 秒後に終わった割合 79%（181/228）。
 *   ファーストサーブのフォルトだけの区間は markFaults で半分ほどを外す（本物のポイントを外す誤りは 228 本中 4 本、外したものは一覧から戻せる）。
 *   甘い採点（サーブの 4 秒前から次のサーブの前まで可）では 95.2%（打球音だけの方法は 66%）、
 *   区間ごとの「サーブを含む（ポイント・フォルト）／含まない（練習・余計）」の正解率 97.4%（同 56%）、練習 2 本はどちらも練習と判定。
 * tests/public/play/ の Python と同じ計算（同じ入力なら同じ結果、tests/test_play.js で照合）。
 * 撮り方が想定と大きく違ってポイントをほとんど見つけられないとき（打球音の方法の 3 割未満）や、コートが見つからないときは、
 * 打球音だけの方法に戻る（cut/app.js）。
 */
(function (root) {
  'use strict';

  const GW = 320, GH = 180;          // 白黒画像の大きさ
  const DIFF = 18;                   // 明るさがこれ以上変われば「動いた」画素
  const SIDE_DIFF = 25;              // サーブ位置を見るときの閾値
  const NB = 120;                    // サーブ位置の横方向のヒストグラムのビン数（-6〜6 m）
  const XB = [-9, -4.5, 0, 4.5, 9], YB = [-6, 0, 6.4, 11.885, 17.4, 23.77, 29.8];
  const DW = 5.485, CL = 23.77;      // シングルスコートの半幅・長さ (m)
  const HI = 0.5, LO = 0.45, MERGE_SEC = 2, LONG_MERGE_SEC = 4, LONG_SEC = 3, MIN_SEC = 2, PRE_SEC = 2, POST_SEC = 2;
  const PRACTICE_ALT = 0.60;
  const PRACTICE_MIN_PAIRS = 8;     // 左右を比べられる組がこれ未満（1 ゲームだけの短い動画など）は、練習と決めつけない
  const SAME_SERVE_GAP = 18;         // 前の区間の始めからこれ未満で始まる区間は、フォルト後の 2nd サーブ（同じ側）かもしれないので数えない
  const MAX_KEY_GAP = 1.5;           // キーフレームの間隔の中央値がこれより長い動画では使わない（1 秒ごとに見られない）

  // ---- 幾何 ----
  function solve(A, b) {
    const n = b.length, M = A.map(function (r, i) { return r.concat([b[i]]); });
    for (let c = 0; c < n; c++) {
      let p = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      const tmp = M[c]; M[c] = M[p]; M[p] = tmp;
      if (Math.abs(M[c][c]) < 1e-12) return null;
      for (let r = 0; r < n; r++) {
        if (r === c) continue;
        const f = M[r][c] / M[c][c];
        for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
      }
    }
    return M.map(function (r, i) { return r[n] / r[i]; });
  }
  /* src の点を dst に写す 3×3 行列 */
  function homography(src, dst) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const x = src[i][0], y = src[i][1], u = dst[i][0], v = dst[i][1];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    const h = solve(A, b);
    return h && [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1]];
  }
  function apply(H, x, y) {
    const w = H[2][0] * x + H[2][1] * y + H[2][2];
    return [(H[0][0] * x + H[0][1] * y + H[0][2]) / w, (H[1][0] * x + H[1][1] * y + H[1][2]) / w];
  }
  function inv3(m) {
    const a = m[0][0], b = m[0][1], c = m[0][2], d = m[1][0], e = m[1][1], f = m[1][2], g = m[2][0], h = m[2][1], i = m[2][2];
    const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g, det = a * A + b * B + c * C;
    return [[A / det, -(b * i - c * h) / det, (b * f - c * e) / det],
            [B / det, (a * i - c * g) / det, -(a * f - c * d) / det],
            [C / det, -(a * h - b * g) / det, (a * e - b * d) / det]];
  }
  /* 凸四角形の中（辺の上を含む）か */
  function inQuad(q, x, y) {
    let sgn = 0;
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4];
      const cr = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
      if (Math.abs(cr) < 1e-9) continue;
      const s = cr > 0 ? 1 : -1;
      if (sgn && s !== sgn) return false;
      sgn = s;
    }
    return true;
  }

  /* corners: コートの角 [手前左, 手前右, 奥右, 奥左]（幅 1920 に換算した画素） */
  function geometry(corners) {
    const H = homography([[-DW, 0], [DW, 0], [DW, CL], [-DW, CL]], corners);
    if (!H) return null;
    const s = GW / 1920, N = GW * GH;
    // 画面の隅の重ね表示（スコア・ロゴなど）は見ない
    const over = new Uint8Array(N);
    for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
      if ((y < Math.floor(GH * 0.27) && x < Math.floor(GW * 0.27)) || (y < Math.floor(GH * 0.45) && x >= Math.floor(GW * 0.84)) ||
          (y >= Math.floor(GH * 0.85) && x >= Math.floor(GW * 0.72))) over[y * GW + x] = 1;
    }
    const cells = [], area = [];
    for (let yi = 0; yi < YB.length - 1; yi++) for (let xi = 0; xi < XB.length - 1; xi++) {
      const q = [[XB[xi], YB[yi]], [XB[xi + 1], YB[yi]], [XB[xi + 1], YB[yi + 1]], [XB[xi], YB[yi + 1]]].map(function (p) {
        const r = apply(H, p[0], p[1]); return [r[0] * s, r[1] * s];
      });
      const idx = [];
      let x0 = GW, x1 = 0, y0 = GH, y1 = 0;
      q.forEach(function (p) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); });
      for (let y = Math.max(0, Math.floor(y0) - 1); y <= Math.min(GH - 1, Math.ceil(y1)); y++) {
        for (let x = Math.max(0, Math.floor(x0) - 1); x <= Math.min(GW - 1, Math.ceil(x1)); x++) {
          if (!over[y * GW + x] && inQuad(q, x + 0.5, y + 0.5)) idx.push(y * GW + x);
        }
      }
      cells.push(Int32Array.from(idx)); area.push(Math.max(1, idx.length));
    }
    // サーブ位置: 各画素の地面の横位置 (m)、手前・奥のベースライン付近
    const Hi = inv3(H), bin = new Int16Array(N).fill(-1), zone = new Uint8Array(N);
    for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
      const g = apply(Hi, (x + 0.5) * 6, (y + 0.5) * 6), gx = g[0], gy = g[1];
      if (!(Math.abs(gx) < 6)) continue;
      const z = gy > -8 && gy < 1.5 ? 1 : gy > 22.3 && gy < 34 ? 2 : 0;
      if (!z) continue;
      zone[y * GW + x] = z;
      bin[y * GW + x] = Math.min(NB - 1, Math.max(0, Math.floor((gx + 6) / 12 * NB)));
    }
    return { cells: cells, area: area, bin: bin, zone: zone, over: over };
  }

  /* 1 秒ごとの白黒画像（Float32Array, GW×GH）を順に入れると、動きの 25 個の数とサーブ位置のヒストグラムを返す */
  /* lag: 何枚前の画像と比べるか（0.5 秒ごとのモデルは 2 枚前 = 1 秒前） */
  function stepper(geo, lag) {
    lag = lag || 1;
    const hist = [];
    return function (g) {
      const prev = hist.length >= lag ? hist[hist.length - lag] : null;
      const mot = new Float32Array(25), hn = new Int32Array(NB), hf = new Int32Array(NB);
      if (prev) {
        const N = GW * GH, moved = new Uint8Array(N);
        let total = 0;
        for (let i = 0; i < N; i++) {
          const d = Math.abs(g[i] - prev[i]);
          if (d > DIFF) moved[i] = 1;
          if (d > SIDE_DIFF && geo.zone[i]) (geo.zone[i] === 1 ? hn : hf)[geo.bin[i]]++;
        }
        geo.cells.forEach(function (c, k) {
          let n = 0;
          for (let j = 0; j < c.length; j++) n += moved[c[j]];
          mot[k] = n / geo.area[k];
        });
        // 全体: 重ね表示の部分を除いた動いた画素 / 全画素
        for (let i = 0; i < N; i++) if (moved[i] && !geo.over[i]) total++;
        mot[24] = total / N;
      }
      hist.push(g); if (hist.length > lag) hist.shift();
      return { mot: mot, hn: hn, hf: hf };
    };
  }

  function median(arr) {
    if (!arr.length) return NaN;
    const s = Float64Array.from(arr).sort(), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function percentile(arr, q) {
    const s = Float64Array.from(arr).sort(), pos = (s.length - 1) * q / 100, lo = Math.floor(pos), hi = Math.ceil(pos);
    return s[lo] + (s[hi] - s[lo]) * (pos - lo);
  }

  /* 打球音の 4 個の数（1 秒ごと）: 数・最大の強さ・音量の中央値・強い打球の数 */
  function audioFeatures(Detect, prep, steps, w) {
    w = w || 0.5;   // 各時刻の前後 w 秒（0.5 秒ごとのモデルは 0.25）
    const env = prep.env, HS = Detect.HOP_SEC;
    const hits = Detect.detectHits(prep, 7, 0.3).times;
    const hl = hits.map(function (t) { return env[Math.min(env.length - 1, Math.round(t / HS - 0.5))]; });
    const loud = hl.length ? percentile(hl, 90) - 6 : 0;
    return steps.map(function (T) {
      let n = 0, mx = -Infinity, nl = 0;
      for (let i = 0; i < hits.length; i++) {
        if (hits[i] >= T - w && hits[i] < T + w) { n++; mx = Math.max(mx, hl[i] - loud); if (hl[i] >= loud) nl++; }
      }
      const e = env.subarray(Math.max(0, Math.floor((T - w) / HS)), Math.max(0, Math.floor((T + w) / HS)));
      // ラリーが続いているか: 直前の打球から・次の打球までの秒数（30 秒まで）と、前後 2 秒の打球の数
      const j = searchsorted(hits, T);
      const last = j > 0 ? T - hits[j - 1] : 30, next = j < hits.length ? hits[j] - T : 30;
      let c = 0;
      for (let i = searchsorted(hits, T - 2); i < hits.length && hits[i] <= T + 2; i++) c++;
      return [n, n ? mx : -30, e.length ? median(e) : -60, nl, Math.log1p(Math.min(30, Math.max(0, last))), Math.log1p(Math.min(30, Math.max(0, next))), Math.log1p(c)];
    });
  }

  // ---- モデル ----
  function f32(b64) {
    const bin = typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('binary');
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return new Float32Array(u.buffer);
  }
  let cached = null;
  function loadModel(M) {
    if (cached && cached.src === M) return cached;
    if (M._loaded) return (cached = M._loaded);
    cached = {
      src: M, mu: f32(M.mu), sd: f32(M.sd),
      nets: M.nets.map(function (L) { return L.map(function (l) { return { o: l.o, i: l.i, k: l.k, d: l.d, w: f32(l.w), b: f32(l.b) }; }); })
    };
    try { Object.defineProperty(M, '_loaded', { value: cached, enumerable: false, configurable: true }); } catch (e) { /* frozen */ }
    return cached;
  }
  function erf(x) {
    const s = x < 0 ? -1 : 1; x = Math.abs(x);
    const t = 1 / (1 + 0.3275911 * x);
    return s * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x));
  }
  /* x: チャンネル×時間 (Float32Array の配列) */
  function conv(l, x, T) {
    const pad = l.d * (l.k - 1) / 2, out = [];
    for (let o = 0; o < l.o; o++) {
      const y = new Float32Array(T).fill(l.b[o]);
      for (let i = 0; i < l.i; i++) {
        const xi = x[i];
        for (let k = 0; k < l.k; k++) {
          const w = l.w[(o * l.i + i) * l.k + k], off = k * l.d - pad;
          if (!w) continue;
          const t0 = Math.max(0, -off), t1 = Math.min(T, T - off);
          for (let t = t0; t < t1; t++) y[t] += w * xi[t + off];
        }
      }
      out.push(y);
    }
    return out;
  }
  function gelu(x) {
    x.forEach(function (y) { for (let t = 0; t < y.length; t++) y[t] = 0.5 * y[t] * (1 + erf(y[t] / Math.SQRT2)); });
    return x;
  }
  /* X: 時間×29 の配列（正規化前） → 1 秒ごとの確率 */
  function predict(M, X) {
    const m = loadModel(M), T = X.length, C = m.mu.length, p = new Float32Array(T);
    const x0 = [];
    for (let c = 0; c < C; c++) {
      const a = new Float32Array(T);
      for (let t = 0; t < T; t++) a[t] = (X[t][c] - m.mu[c]) / m.sd[c];
      x0.push(a);
    }
    m.nets.forEach(function (L) {
      let x = x0;
      L.forEach(function (l, li) {
        x = conv(l, x, T);
        if (li > 0 && li < L.length - 1) x = gelu(x);
      });
      for (let t = 0; t < T; t++) p[t] += 1 / (1 + Math.exp(-x[0][t])) / m.nets.length;
    });
    return p;
  }
  /* 動き (T×25) と打球音 (T×4) をモデルの入力にする: 動きは動画全体の中央値で割って log(1+x)、音量は中央値を引く。
     続けて、動き 25 個の 1 秒前からの変化の大きさ（最初の 1 秒は 0）。モデルは先頭から自分の入力の数だけ使う */
  function inputs(mot, aud, dim) {
    dim = dim || 54;
    const base = median(mot.map(function (r) { return r[24]; })) + 1e-4;
    const am = median(aud.map(function (r) { return r[2]; }));
    let prev = null;
    return mot.map(function (r, t) {
      const x = new Array(dim);
      for (let k = 0; k < 25; k++) x[k] = Math.log1p(r[k] / base);
      x[25] = aud[t][0]; x[26] = aud[t][1]; x[27] = aud[t][2] - am; x[28] = aud[t][3];
      for (let k = 0; k < 25; k++) x[29 + k] = prev ? Math.abs(x[k] - prev[k]) : 0;
      if (dim > 54) { x[54] = aud[t][4]; x[55] = aud[t][5]; x[56] = aud[t][6]; }
      prev = x;
      return x;
    });
  }

  // ---- 区間 ----
  /* loud: 1 秒ごとの強い打球の数（無ければ短い山は全部捨てる） */
  function segment(steps, p, loud) {
    const segs = [];
    let i = 0;
    while (i < p.length) {
      if (p[i] >= HI) {
        let a = i, b = i;
        while (a > 0 && p[a - 1] >= LO) a--;
        while (b + 1 < p.length && p[b + 1] >= LO) b++;
        segs.push([steps[a], steps[b]]); i = b + 1;
      } else i++;
    }
    const merged = [];
    segs.forEach(function (s) {
      const last = merged[merged.length - 1];
      const gap = last ? s[0] - last[1] : Infinity;
      // 長い山どうしの短い切れ目は、ラリーの途中で確率が少し下がっただけ（公開の 11 本で ① 219 → 221/228）
      if (gap <= MERGE_SEC || (gap <= LONG_MERGE_SEC && last[1] - last[0] >= LONG_SEC && s[1] - s[0] >= LONG_SEC)) last[1] = s[1]; else merged.push(s.slice());
    });
    const clips = merged.filter(function (s) {
      if (s[1] - s[0] >= MIN_SEC) return true;
      if (!loud) return false;
      for (let i = 0; i < steps.length; i++) if (steps[i] >= s[0] - 1 && steps[i] <= s[1] + 1 && loud[i] > 0) return true;
      return false;
    })
      .map(function (s) { return { start: s[0] - PRE_SEC, end: s[1] + POST_SEC, core: s.slice() }; });
    for (let k = 1; k < clips.length; k++) {
      if (clips[k].start < clips[k - 1].end) { const m = (clips[k].start + clips[k - 1].end) / 2; clips[k - 1].end = m; clips[k].start = m; }
    }
    return clips;
  }
  function searchsorted(a, x) { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < x) lo = m + 1; else hi = m; } return lo; }
  /* 区間の始めにどちら側（左右）で動きがあったか（中央の 2 区画）。サーブの左右の目安 */
  function gridSide(steps, mot, c) {
    const i0 = searchsorted(steps, c.start + 1.0), w = new Float64Array(25);
    for (let i = Math.max(0, i0 - 1); i < Math.min(steps.length, i0 + 2); i++) for (let k = 0; k < 25; k++) w[k] += mot[i][k];
    return Math.sign((w[1] + w[2]) > (w[21] + w[22]) ? w[2] - w[1] : -(w[22] - w[21]));
  }
  /* ファーストサーブのフォルトだけの区間らしさ。短く、次の区間がすぐ来て、次も同じ側からのサーブ。
     公開の試合動画 11 本（フォルト 130・ポイント 227）のロジスティック回帰。1 本ずつ外して測ると 0.8 超でフォルト 74 本を外し、本物のポイントの誤りは 4 本 */
  const FAULT_W = [11.275, -4.625, -0.907, -0.125, 1.270], FAULT_P = 0.8;
  function markFaults(steps, mot, clips) {
    const S = clips.map(function (c) { return gridSide(steps, mot, c); });
    clips.forEach(function (c, i) {
      const gn = i + 1 < clips.length ? clips[i + 1].start - c.end : 60, gp = i ? c.start - clips[i - 1].end : 60;
      const same = i + 1 < clips.length && S[i] === S[i + 1] ? 1 : 0;
      const z = FAULT_W[0] + FAULT_W[1] * Math.log(Math.max(0.5, c.end - c.start)) + FAULT_W[2] * Math.log1p(Math.min(Math.max(gn, 0), 60)) + FAULT_W[3] * Math.log1p(Math.min(Math.max(gp, 0), 60)) + FAULT_W[4] * same;
      c.fault = 1 / (1 + Math.exp(-z)) > FAULT_P;
    });
    return clips;
  }
  /* 隣どうしの区間でサーブの左右が入れ替わる割合（2 通りの見方の平均） */
  function alternation(steps, mot, hn, hf, clips) {
    const pix = [], grid = [];
    clips.forEach(function (c) {
      // 区間の始めの 2 秒にベースライン付近で動いた場所の横位置の中央値
      const j0 = searchsorted(steps, c.start + 0.5), Hn = new Int32Array(NB), Hf = new Int32Array(NB);
      for (let j = j0 + 1; j < Math.min(steps.length, j0 + 3); j++) for (let b = 0; b < NB; b++) { Hn[b] += hn[j][b]; Hf[b] += hf[j][b]; }
      const sum = function (h) { let s = 0; for (let b = 0; b < NB; b++) s += h[b]; return s; };
      const med = function (h) { const tot = sum(h); let c2 = 0; for (let b = 0; b < NB; b++) { c2 += h[b]; if (c2 >= tot / 2) return (b + 0.5) / NB * 12 - 6; } return 0; };
      const sn = sum(Hn), sf = sum(Hf);
      pix.push(j0 + 1 >= steps.length || (sn < 5 && sf < 5) ? 0 : sn >= sf ? Math.sign(med(Hn)) : -Math.sign(med(Hf)));
      // 区画の動き: 中央の 2 区画（左・右）
      const i0 = searchsorted(steps, c.start + 1.0), w = new Float64Array(25);
      for (let i = Math.max(0, i0 - 1); i < Math.min(steps.length, i0 + 2); i++) for (let k = 0; k < 25; k++) w[k] += mot[i][k];
      grid.push(Math.sign((w[1] + w[2]) > (w[21] + w[22]) ? w[2] - w[1] : -(w[22] - w[21])));
    });
    const alt = function (s) {
      let n = 0, k = 0;
      for (let i = 1; i < s.length; i++) if (s[i] && s[i - 1] && clips[i].start - clips[i - 1].start >= SAME_SERVE_GAP) { n++; if (s[i] !== s[i - 1]) k++; }
      return n >= PRACTICE_MIN_PAIRS ? k / n : 1;
    };
    return (alt(pix) + alt(grid)) / 2;
  }


  /*
   * 映像で決めた区間を打球音で補う（撮り方がモデルの学習と違うと、ポイントを取りこぼしたり、ラリーの途中から始まったりする）
   *  - 始まり: 区間の始めより前に、間隔 GAP 秒以内で続く打球音があれば、その最初の打球（サーブ）の PRE 秒前まで広げる
   *  - 取りこぼし: 打球音の区間（Detect.tennisClips）で 3 打以上・映像の区間と重ならないものを足す（最後の打球の POST 秒後まで）
   * clips: [{start, end, core, fault}]、hits: 打球の時刻（昇順）、audio: tennisClips の clips
   */
  function withAudio(clips, hits, audio, dur, o) {
    o = o || {};
    const GAP = o.gap || 2, PRE = 2, POST = 2.5, BACK = o.back || 10, MINH = o.minHits || 6, AFTER = o.after || 0.8;
    const out = clips.map(function (c) {
      const s = c.core ? c.core[0] : c.start + 2;
      let i = 0; while (i < hits.length && hits[i] < s) i++;
      // s の直後の打球から前へたどる
      // ラリーの途中から始まっているときだけ（始めの直後に打球がある）
      let j = i < hits.length && hits[i] - s < AFTER ? i : -1, first = null;
      if (j >= 0) {
        first = hits[j];
        while (j > 0 && hits[j] - hits[j - 1] < GAP && s - hits[j - 1] < BACK) { j--; first = hits[j]; }
      }
      const c2 = Object.assign({}, c);
      if (!o.noExt && first !== null && first - PRE < c.start) c2.start = Math.max(0, first - PRE);
      // 終わり: 重なる打球音の区間がもっと後まで続いていれば、そこまで伸ばす（ラリーの途中で切れないように）
      if (o.extendEnd) (audio || []).forEach(function (a) { if (!a.fault && a.start < c2.end && a.end > c2.end) c2.end = Math.min(dur, a.end); });
      return c2;
    });
    (audio || []).forEach(function (a) {
      if ((a.hits || 0) < MINH) return;
      if (out.some(function (c) { return c.end > a.start && c.start < a.end; })) return;
      const hs = hits.filter(function (t) { return t >= a.start && t <= a.end; });
      if (hs.length < MINH) return;
      out.push({ start: Math.max(0, hs[0] - PRE), end: Math.min(dur, hs[hs.length - 1] + POST), core: [hs[0], hs[hs.length - 1]], audio: true });
    });
    out.sort(function (a, b) { return a.start - b.start; });
    for (let k = 1; k < out.length; k++) if (out[k].start < out[k - 1].end) out[k].start = out[k - 1].end;
    return out.filter(function (c) { return c.end - c.start > 1; });
  }

  /*
   * 映像で決めた区間の終わりを打球音で延ばす（高い位置から撮った動画）: 映像の判定はラリーの最後の打球の直後に区間を閉じがちなので、
   * 区間の中の最後の打球から、1.5 秒以内の間隔で続く打球をたどり（区間の終わりから 6 秒まで・次の区間の 0.5 秒前まで）、その 2 秒後まで延ばす
   * 公開の試合 3 本（73 ポイント）: 始まり・終わりとも合う 59 → 62
   */
  // 最後の打球から 1.5 秒以内に次の打球があれば区間を延ばす。3 秒以内でも、その間ずっと画面が
  // ポイント中と同じくらい動いていれば（選手が走っている）ラリーが続いているとみなす
  function extendEnds(clips, hits, dur, motion) {
    const GAP = 1.5, GAP_MOVING = 3, POST = 2, MAXX = 6;
    const tot = function (a, b) {
      const v = [];
      if (motion) motion.steps.forEach(function (t, j) { if (t >= a && t <= b) v.push(motion.tot[j]); });
      return v;
    };
    return clips.map(function (c, i) {
      const nx = clips[i + 1], lim = nx ? nx.start - 0.5 : dur;
      let last = null;
      for (let k = 0; k < hits.length; k++) if (hits[k] >= c.start && hits[k] <= c.end) last = hits[k];
      if (last === null) return c;
      const core = tot(c.start, c.end).sort(function (a, b) { return a - b; });
      const med = core.length ? core[core.length >> 1] : Infinity;
      for (let k = 0; k < hits.length; k++) {
        const t = hits[k];
        if (t <= last) continue;
        if (t >= lim || t - c.end > MAXX) break;
        const g = t - last;
        if (g > GAP) {
          const gap = tot(last + 0.5, t + 1);
          if (g > GAP_MOVING || !gap.length || Math.min.apply(null, gap) < med) break;
        }
        last = t;
      }
      const e = Math.min(lim, last + POST);
      return trimEnd(e > c.end ? Object.assign({}, c, { end: e }) : c, hits, motion, POST);
    });
  }
  // 打球が 3 秒以上途切れ、そのあと区間の終わりまで映像のモデルがはっきりポイントと見ていない（0.6 未満）なら、
  // ポイントは途切れる前の打球で終わっていて、残りはボール出しや歩き。そこで切る
  function trimEnd(c, hits, motion, post) {
    if (!motion || !motion.p) return c;
    const hs = hits.filter(function (t) { return t >= c.start && t <= c.end; });
    if (hs.length < 3) return c;
    for (let k = 1; k < hs.length; k++) {
      if (hs[k] - hs[k - 1] < 3) continue;
      let mx = 0;
      motion.steps.forEach(function (t, i) { if (t >= hs[k - 1] + 1.5 && t <= c.end) mx = Math.max(mx, motion.p[i]); });
      const e = hs[k - 1] + post;
      return mx < 0.6 && e < c.end ? Object.assign({}, c, { end: e }) : c;
    }
    return c;
  }

  /* 特徴（動き・ヒストグラム・音）から区間と練習かどうかを出す（ブラウザでも Node のテストでも同じ） */
  function fromFeatures(M, Detect, prep, steps, rows) {
    const mot = rows.map(function (r) { return r.mot; });
    const half = M.step === 0.5;
    const aud = audioFeatures(Detect, prep, steps, half ? 0.25 : 0.5);
    const p = predict(M, inputs(mot, aud, M.nets[0][0].i));
    const clips0 = segment(steps, p, aud.map(function (r) { return r[3]; }));
    // サーブの左右・フォルトは 1 秒ごとの行で見る（0.5 秒ごとのときは整数秒の行。1 秒前との差なので 1 秒ごとのときと同じ）
    const k1 = []; steps.forEach(function (s, i) { if (!half || Math.abs(s - Math.round(s)) < 1e-6) k1.push(i); });
    const st1 = k1.map(function (i) { return steps[i]; }), r1 = k1.map(function (i) { return rows[i]; }), mot1 = r1.map(function (r) { return r.mot; });
    const clips = markFaults(st1, mot1, clips0);
    const alt = alternation(st1, mot1, r1.map(function (r) { return r.hn; }), r1.map(function (r) { return r.hf; }), clips);
    // motion（各時刻の画面全体の動きの量）は、地面近くから撮った動画で打球音と組み合わせるのに使う（Detect.tennisClips の st.motion）
    // 試合全体の球の動き（ballFeatures）が分かったら、球も入力にしたモデルで判定し直す（rescoreWithBall）。保存しない
    const X = inputs(mot, aud, 54), loud = aud.map(function (r) { return r[3]; });
    const again = function (bf) {
      const MB = root.PlayModelBall;
      if (!MB || !bf || bf.length !== X.length) return null;
      const pb = predict(MB, X.map(function (x, t) { return x.concat(bf[t]); }));
      const cb = markFaults(st1, mot1, segment(steps, pb, loud));
      return { p: pb, clips: cb, alt: alternation(st1, mot1, r1.map(function (r) { return r.hn; }), r1.map(function (r) { return r.hf; }), cb) };
    };
    return { p: p, clips: clips, alt: alt, practice: alt < PRACTICE_ALT, rescore: again, motion: { steps: steps.slice(), tot: mot.map(function (r) { return +r[24].toFixed(4); }),
      // 奥の選手のあたり（奥のコートの後ろ半分・ベースラインの後ろ）の動き。ポイントの入っていない区間を見分けるのに使う（Detect.deadClips）
      far: [16, 20].map(function (k) { return mot.map(function (r) { return +(r[k] + r[k + 1] + r[k + 2] + r[k + 3]).toFixed(4); }); }), p: Array.from(p, function (x) { return +x.toFixed(3); }) } };
  }

  // ---- 動画から（ブラウザ: WebCodecs でキーフレームだけデコード） ----
  // 角が画面の外にあるなどで見つからなかったコートと、白線に合っていないコートを読み取り直す（cut/courtview.js）。
  // 正解のある動画のうちコートが変わる 6 本・38 ポイントで、正しく切れた数 34 → 34、余計な区間 4 → 2（2026-12-24）
  async function viewCourt(frames, best) {
    if (!root.CourtView) return best;
    try {
      const f = frames.filter(Boolean), had = best && best.corners;
      const r = await root.CourtView.read(f.length > 5 ? [0, 1, 2, 3, 4].map(function (k) { return f[Math.round(k * (f.length - 1) / 4)]; }) : f, had || null);
      return r.sure && !r.kept ? { corners: r.corners, score: r.score, low: root.Overlay.isLow(r.corners), view: true } : best;
    } catch (e) { console.warn('viewCourt', e); return best; }
  }

  /* opts: reader, info, prep（打球音の解析結果）, corners（無ければ映像から探す）, onCourt, onProgress, cancelled */
  async function analyze(opts) {
    const reader = opts.reader, info = opts.info, v = info && info.video;
    const M = opts.model || root.PlayModel, Detect = opts.Detect || root.Detect;
    if (opts.grab && M && Detect && opts.prep) return analyzeGrab(opts, M, Detect);
    if (!v || !M || !Detect || !opts.prep || typeof VideoDecoder === 'undefined' || !root.Ball) return null;
    const keys = [];
    for (let i = 0; i < v.count; i++) if (!v.sync || v.sync[i]) keys.push(i);
    if (keys.length < 10) return null;
    const gaps = [];
    for (let i = 1; i < keys.length; i++) gaps.push(v.times[keys[i]] - v.times[keys[i - 1]]);
    if (median(gaps) > MAX_KEY_GAP) return null;
    let cfg;
    try {
      cfg = root.Ball.decoderConfig(v);
      const sup = await VideoDecoder.isConfigSupported(cfg);
      if (!sup || !sup.supported) return null;
    } catch (e) { return null; }
    const mk = function (w, h) { return typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h }); };
    let sink = null, error = null;
    const dec = new VideoDecoder({ output: function (f) { try { sink(f); } finally { f.close(); } }, error: function (e) { error = e; } });
    const decodeKey = async function (i) {
      const data = await reader.read(v.offsets[i], v.sizes[i]);
      dec.decode(new EncodedVideoChunk({ type: 'key', timestamp: Math.round(v.times[i] * 1e6), data: data }));
      await dec.flush();
      if (error) throw error;
    };
    let result = null;
    try {
      dec.configure(cfg);
      // コートの角: 動画の 10〜90% の 7 か所で探して一番それらしいもの（cut/overlay.js）
      let corners = opts.corners || null;
      if (!corners && root.Overlay && root.Overlay.autoCourt) {
        const c2 = mk(480, 270), g2 = c2.getContext('2d', { willReadFrequently: true });
        let best = null; const seen = [];
        sink = function (f) {
          g2.drawImage(f, 0, 0, 480, 270);
          const d = g2.getImageData(0, 0, 480, 270).data, r = root.Overlay.autoCourt(d, 480, 270);
          seen.push(d);
          if (r && r.corners && (!best || r.score > best.score)) best = r;
        };
        for (let k = 0; k < 7; k++) {
          await decodeKey(keys[Math.floor(keys.length * (0.1 + 0.8 * k / 6))]);
          if (opts.onProgress) opts.onProgress(0.02 * k / 6);
        }
        if (root.Overlay.betterCourt) best = root.Overlay.betterCourt(seen, 480, 270, best);   // 斜めから撮った動画・ずれたコートの見直し
        best = await viewCourt(seen, best);
        corners = best && best.corners;
        if (corners && opts.onCourt) opts.onCourt(corners, !!best.low);
      }
      const geo = corners && geometry(corners);
      if (!geo) throw new Error('court not found');
      const dur = opts.prep.duration, steps = [], half = M.step === 0.5;
      if (half) for (let s = 1; s < Math.floor(dur) - 1e-9; s += 0.5) steps.push(s);
      else for (let s = 1; s < Math.floor(dur); s++) steps.push(s);
      // 各秒: その時刻以降で最初のキーフレーム
      const kt = keys.map(function (i) { return v.times[i]; });
      const pick = steps.map(function (s) { return keys[Math.min(keys.length - 1, searchsorted(kt, s))]; });
      const canvas = mk(GW, GH), ctx = canvas.getContext('2d', { willReadFrequently: true });
      const grays = new Map();
      sink = function (f) {
        ctx.drawImage(f, 0, 0, GW, GH);
        const d = ctx.getImageData(0, 0, GW, GH).data, g = new Float32Array(GW * GH);
        for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        grays.set(f.timestamp, g);
      };
      const step = stepper(geo, half ? 2 : 1), rows = [];
      if (half) {
        // 0.5 秒ごと: 全フレームを順にデコードし、各時刻以降で最初のフレームを使う
        dec.close();
        rows.push.apply(rows, await decodeSteps(reader, v, cfg, steps, ctx, step, opts));
      }
      const BATCH = half ? Infinity : 16;   // 16 枚ずつデコードしてから使う（1 枚ずつ待つより速い）
      for (let s0 = 0; !half && s0 < steps.length; s0 += BATCH) {
        const s1 = Math.min(steps.length, s0 + BATCH), want = [];
        for (let s = s0; s < s1; s++) if (want.indexOf(pick[s]) < 0) want.push(pick[s]);
        for (const i of want) {
          const ts = Math.round(v.times[i] * 1e6);
          if (grays.has(ts)) continue;
          const data = await reader.read(v.offsets[i], v.sizes[i]);
          dec.decode(new EncodedVideoChunk({ type: 'key', timestamp: ts, data: data }));
        }
        await dec.flush();
        if (error) throw error;
        for (let s = s0; s < s1; s++) {
          const g = grays.get(Math.round(v.times[pick[s]] * 1e6));
          if (!g) throw new Error('frame missing at ' + v.times[pick[s]]);
          rows.push(step(g));
        }
        // 次のまとまりの最初の秒が同じキーフレームを使うことがあるので、最後の 1 枚だけ残す
        const keep = Math.round(v.times[pick[s1 - 1]] * 1e6);
        Array.from(grays.keys()).forEach(function (k) { if (k !== keep) grays.delete(k); });
        if (opts.onProgress) opts.onProgress(0.02 + 0.98 * s1 / steps.length);
        if (opts.cancelled && opts.cancelled()) throw new Error('cancelled');
      }
      result = fromFeatures(M, Detect, opts.prep, steps, rows);
      result.corners = corners;
    } catch (e) { console.warn('Play.analyze', e); result = null; }
    try { if (dec.state !== 'closed') dec.close(); } catch (e) { /* 閉じ済み */ }
    if (result && opts.onProgress) opts.onProgress(1);
    return result;
  }

  /*
   * iPhone アプリ: フレームは端末（AVFoundation）から受け取る。opts.grab(times, w, h, gray, after) → [Uint8ClampedArray|null]
   * （gray なら w*h の明るさ、でなければ RGBA。各時刻以降 after 秒以内のキーフレーム）。
   * WebCodecs は iPhone の HDR の HEVC を読めないことがあり、そのときは映像を使わず音だけで判定していた
   */
  async function analyzeGrab(opts, M, Detect) {
    try {
      const dur = opts.prep.duration, half = M.step === 0.5;
      let corners = opts.corners || null;
      if (!corners && root.Overlay && root.Overlay.autoCourt) {
        const ts = []; for (let k = 0; k < 7; k++) ts.push(dur * (0.1 + 0.8 * k / 6));
        const fr = await opts.grab(ts, 480, 270, false, 1.5);
        let best = null;
        fr.forEach(function (d) {
          if (!d) return;
          const r = root.Overlay.autoCourt(d, 480, 270);
          if (r && r.corners && (!best || r.score > best.score)) best = r;
        });
        if (root.Overlay.betterCourt) best = root.Overlay.betterCourt(fr, 480, 270, best);   // 斜めから撮った動画・ずれたコートの見直し
        best = await viewCourt(fr, best);
        corners = best && best.corners;
        if (corners && opts.onCourt) opts.onCourt(corners, !!best.low);
      }
      if (opts.onProgress) opts.onProgress(0.02);
      const geo = corners && geometry(corners);
      if (!geo) throw new Error('court not found');
      const steps = [];
      if (half) for (let s = 1; s < Math.floor(dur) - 1e-9; s += 0.5) steps.push(s);
      else for (let s = 1; s < Math.floor(dur); s++) steps.push(s);
      const step = stepper(geo, half ? 2 : 1), rows = [], BATCH = 60;
      let last = null, got = 0;
      for (let s0 = 0; s0 < steps.length; s0 += BATCH) {
        const fr = await opts.grab(steps.slice(s0, s0 + BATCH), GW, GH, true, half ? 0.1 : 1.5);
        fr.forEach(function (d) {
          if (d) { const g = new Float32Array(GW * GH); for (let j = 0; j < g.length; j++) g[j] = d[j]; last = g; got++; }
          if (!last) throw new Error('no frame');
          rows.push(step(last));
        });
        if (opts.onProgress) opts.onProgress(0.02 + 0.98 * Math.min(1, (s0 + BATCH) / steps.length));
        if (opts.cancelled && opts.cancelled()) throw new Error('cancelled');
      }
      if (got < 0.8 * steps.length) throw new Error('too few frames ' + got + '/' + steps.length);
      const result = fromFeatures(M, Detect, opts.prep, steps, rows);
      result.corners = corners;
      if (opts.onProgress) opts.onProgress(1);
      return result;
    } catch (e) { console.warn('Play.analyze (native frames)', e); return null; }
  }

  /* 全フレームを順にデコードして、steps の各時刻以降で最初のフレームの灰色画像から行を作る */
  async function decodeSteps(reader, v, cfg, steps, ctx, step, opts) {
    const rows = [], pending = [];
    let error = null, k = 0;
    const dec = new VideoDecoder({ output: function (f) { pending.push(f); }, error: function (e) { error = e; } });
    dec.configure(cfg);
    const gray = function (f) {
      ctx.drawImage(f, 0, 0, GW, GH);
      const d = ctx.getImageData(0, 0, GW, GH).data, g = new Float32Array(GW * GH);
      for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      return g;
    };
    const handle = function (f) {
      const t = f.timestamp / 1e6;
      if (k < steps.length && t >= steps[k] - 1e-4) {
        const g = gray(f);
        while (k < steps.length && t >= steps[k] - 1e-4) { rows.push(step(g)); k++; }
      }
      f.close();
    };
    const drain = function () { pending.sort(function (a, b) { return a.timestamp - b.timestamp; }); while (pending.length > 4) handle(pending.shift()); };
    try {
      for (let i = 0; i < v.count && k < steps.length; i++) {
        if (error) throw error;
        const data = await reader.read(v.offsets[i], v.sizes[i]);
        const pts = v.times[i] + (v.cts ? v.cts[i] / v.timescale : 0);
        dec.decode(new EncodedVideoChunk({ type: (!v.sync || v.sync[i]) ? 'key' : 'delta', timestamp: Math.round(pts * 1e6), data: data }));
        while (dec.decodeQueueSize > 8) await new Promise(function (r) { setTimeout(r, 1); });
        drain();
        if (i % 60 === 0) {
          if (opts.onProgress) opts.onProgress(0.02 + 0.98 * k / steps.length);
          if (opts.cancelled && opts.cancelled()) throw new Error('cancelled');
        }
      }
      await dec.flush();
      if (error) throw error;
      pending.sort(function (a, b) { return a.timestamp - b.timestamp; });
      while (pending.length) handle(pending.shift());
    } finally { pending.forEach(function (f) { f.close(); }); try { dec.close(); } catch (e) { /* 閉じ済み */ } }
    // 動画の終わりで足りない時刻は最後の行を繰り返す
    while (rows.length && rows.length < steps.length) rows.push(rows[rows.length - 1]);
    if (rows.length < steps.length) throw new Error('no frames');
    return rows;
  }


  // ポイントの終わりを球の動きで詰める（高い位置から撮った動画）。区間の最後 8 秒で球を追い（track: [[t,u,v|null]]）、
  // 球が速く飛んでいた最後の時刻を返す。速さはコートの手前のベースラインの画面上の幅（px）で割って、撮り方の大きさによらなくする。
  // 学習に使っていない公開の試合で決めた: 幅の 0.19 倍/秒より速い動きが 3 回続いた最後の時刻（tests/public/play/README.md）
  function ballEnd(track, widthPx, opts) {
    const o = opts || {}, V = (o.v || 0.19) * widthPx, RUN = o.run || 3;
    const pts = track.filter(function (r) { return r[1] !== null && r[1] !== undefined; });
    let end = null, run = 0, prev = null;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], dt = b[0] - a[0];
      if (!(dt > 0 && dt <= 0.25 && Math.hypot(b[1] - a[1], b[2] - a[2]) / dt > V)) continue;
      run = prev !== null && b[0] - prev <= 0.25 ? run + 1 : 1; prev = b[0];
      if (run >= RUN) end = b[0];
    }
    return end;
  }
  // ends: { 区間の終わり（0.1 秒に丸めた文字列）: 球が速く飛んでいた最後の時刻 }。最後の速い球から post 秒で終える（延ばしはしない）
  function trimByBall(clips, ends, post) {
    if (!ends) return clips;
    const P = post === undefined ? 3 : post;
    return clips.map(function (c) {
      const b = ends[c.end.toFixed(1)];
      if (b === undefined || b === null || b < c.start + 2 || b + P >= c.end) return c;
      return Object.assign({}, c, { end: b + P, ballEnd: b });
    });
  }

  /* 試合全体の球の軌跡 track ([秒, x, y] / 見えないとき [秒, null, null]) から、モデルの各時刻 steps の球の特徴 5 個を作る。
     [s-0.5, s+0.5) の間で: 見えた割合・速い（手前のベースラインの幅 widthPx の 0.19 倍/秒より速い）割合・速さの中央値・最大（3 で頭打ち）・とても速い（0.5 倍）割合。
     学習（tests/public/play/ballfeat2.py）と同じ計算 */
  function ballFeatures(track, widthPx, steps) {
    const t = [], seen = [], sp = [];
    track.forEach(function (r, i) {
      t.push(r[0]); const ok = r[1] !== null && r[1] !== undefined; seen.push(ok ? 1 : 0);
      let v = 0;
      const a = track[i - 1];
      if (i > 0 && ok && a[1] !== null && a[1] !== undefined) { const dt = r[0] - a[0]; if (dt > 0 && dt <= 0.25) v = Math.hypot(r[1] - a[1], r[2] - a[2]) / dt / widthPx; }
      sp.push(v);
    });
    let lo = 0;
    return steps.map(function (s) {
      while (lo < t.length && t[lo] < s - 0.5) lo++;
      let hi = lo; while (hi < t.length && t[hi] < s + 0.5) hi++;
      if (hi === lo) return [0, 0, 0, 0, 0];
      const v = sp.slice(lo, hi), n = v.length;
      let sn = 0, f1 = 0, f2 = 0, mx = 0;
      for (let k = lo; k < hi; k++) sn += seen[k];
      v.forEach(function (x) { if (x > 0.19) f1++; if (x > 0.5) f2++; if (x > mx) mx = x; });
      const o = v.slice().sort(function (a, b) { return a - b; });
      const med = n % 2 ? o[(n - 1) / 2] : (o[n / 2 - 1] + o[n / 2]) / 2;
      return [sn / n, f1 / n, Math.min(med, 3), Math.min(mx, 3), f2 / n];
    });
  }
  /* 映像で判定した結果 play を、球の特徴を足したモデルで判定し直す（区間・フォルト・左右も作り直す）。できなければ null */
  function rescoreWithBall(play, track, widthPx) {
    if (!play || !play.rescore || !play.motion || !track || !track.length || !(widthPx > 0)) return null;
    const r = play.rescore(ballFeatures(track, widthPx, play.motion.steps));
    if (!r) return null;
    return Object.assign({}, play, { p: r.p, clips: r.clips, alt: r.alt, practice: r.alt < PRACTICE_ALT, ball: true, ballEnds: null,
      motion: Object.assign({}, play.motion, { p: Array.from(r.p, function (x) { return +x.toFixed(3); }) }) });
  }

  /* 球が落ちた所で区間を終える（高い位置・試合全体の球を追ってあるとき）。ネットにかかった、またはサイドラインのはっきり外に落ちた（OUT）あと、
     4 秒は IN のバウンドが無く、1.5 秒は球が速く飛ばなければ、ラリーはそこで終わったとみなし、その 2 秒後で区間を終える（延ばさない）。
     ラリーがあったこと（その前に IN が 2 回）も条件にする。奥の選手がベースラインの後ろで打った瞬間は「後ろへのアウト」に見えやすいので、後ろのアウトは使わない。
     bounces(seg): Overlay.findBounces の結果（{t, x, y, call}・コートの座標は m、ネットからの向きは Overlay と同じ）。
     学習に使っていない公開の試合で厳しい採点 207 → 210 / 228、終わりが 3 秒を超えて遅い区間 24 → 18（tests/public/play/README.md） */
  function endByBounces(clips, track, bounces, widthPx, opts) {
    const o = opts || {}, HALF = o.doubles ? 5.485 : 4.115, L = 23.77, W = 4, FG = 1.5, POST = 2;
    return clips.map(function (c) {
      if (c.fault) return c;
      const seg = track.filter(function (r) { return r[0] >= c.start && r[0] <= c.end; });
      if (seg.length < 10) return c;
      const B = bounces(seg);
      const ev = B.filter(function (b) {
        if (b.t < c.start + 2) return false;
        const net = b.call === 'NET', wide = b.call === 'OUT' && Math.abs(b.x) > HALF + 0.3 && b.y > 0 && b.y < L;
        if (!net && !wide) return false;
        if (B.filter(function (q) { return q.call === 'IN' && q.t < b.t; }).length < 2) return false;
        if (B.some(function (q) { return q.call === 'IN' && q.t > b.t && q.t <= b.t + W; })) return false;
        return ballEnd(seg.filter(function (r) { return r[0] > b.t + 0.7 && r[0] <= b.t + FG; }), widthPx) === null;
      });
      if (!ev.length || ev[0].t + POST >= c.end) return c;
      return Object.assign({}, c, { end: ev[0].t + POST, endCall: ev[0].call });
    });
  }

  const Play = {
    GW: GW, GH: GH, NB: NB, PRACTICE_ALT: PRACTICE_ALT, PRACTICE_MIN_PAIRS: PRACTICE_MIN_PAIRS, SAME_SERVE_GAP: SAME_SERVE_GAP,
    homography: homography, geometry: geometry, stepper: stepper, audioFeatures: audioFeatures, inputs: inputs,
    predict: predict, segment: segment, alternation: alternation, markFaults: markFaults, fromFeatures: fromFeatures, analyze: analyze, withAudio: withAudio, extendEnds: extendEnds,
    ballEnd: ballEnd, trimByBall: trimByBall, ballFeatures: ballFeatures, rescoreWithBall: rescoreWithBall, endByBounces: endByBounces
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Play;
  else root.Play = Play;
})(typeof self !== 'undefined' ? self : this);
