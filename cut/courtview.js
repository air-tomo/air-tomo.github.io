/*
 * コートの位置を映像から読み取る（落下点・IN/OUT 用）。角を指でタップしてもらう代わり。
 *
 * カメラの位置（横・奥行き・高さ）・向き・画角の 7 つの数を仮に決めると、コートの線とネットの上端がどこに写るかが決まる。
 * 映像から拾った線の組み合わせで仮のカメラを作り、写るはずの線が実際の白線に一番よく重なるものを選ぶ。
 * 角が画面の外に出ていても、残りの線とネットで決まる（cut/overlay.js の autoCourt は手前のベースラインの中央付近が写っている前提）。
 *
 * 使うのは Overlay の線の拾い方（shadeMask / whiteMask / hough）と射影変換。座標は 480×270 の画素、外とやりとりする 4 隅は幅 1920 換算
 */
(function (root) {
  'use strict';
  const O = root.Overlay || (typeof require !== 'undefined' ? require('./overlay.js') : null);
  const C = {};
  const W = 480, H = 270, D = 5.485, SG = 4.115, L = 23.77, NET = L / 2, SV = NET - 6.4, POST = 6.4, XS = [-D, -SG, SG, D];
  // 写るはずの線: [x, y, 高さ, x, y, 高さ, 重み]。最後の 2 本はネットの上端（端 1.07 m・中央 0.914 m）
  const LINES = [[-D, 0, 0, D, 0, 0, 1.5], [-D, 0, 0, -D, NET, 0, 1], [D, 0, 0, D, NET, 0, 1], [-SG, 0, 0, -SG, NET, 0, 1], [SG, 0, 0, SG, NET, 0, 1],
    [-SG, SV, 0, SG, SV, 0, 0.7], [0, SV, 0, 0, NET, 0, 0.5], [-POST, NET, 1.07, 0, NET, 0.914, 1], [0, NET, 0.914, POST, NET, 1.07, 1]];
  // 線が無いはずの所（ベースラインの延長、ダブルスのレーンの中など）。ここに白線があれば取り違え
  const NONE = [[-D - 0.3, 0, 0, -D - 2.5, 0, 0], [D + 0.3, 0, 0, D + 2.5, 0, 0], [-D, -0.5, 0, -D, -3, 0], [D, -0.5, 0, D, -3, 0], [-SG, -0.5, 0, -SG, -3, 0], [SG, -0.5, 0, SG, -3, 0],
    [SG + 0.2, SV, 0, D - 0.2, SV, 0], [-D + 0.2, SV, 0, -SG - 0.2, SV, 0], [0, 0.6, 0, 0, SV - 0.6, 0], [-POST - 0.25, NET, 1.07, -POST - 1.3, NET, 1.07], [POST + 0.25, NET, 1.07, POST + 1.3, NET, 1.07]];
  C.LINES = LINES.concat([[-D, NET, 0, -D, L, 0, 0], [D, NET, 0, D, L, 0, 0], [-SG, NET, 0, -SG, L, 0, 0], [SG, NET, 0, SG, L, 0, 0], [-D, L, 0, D, L, 0, 0], [-SG, L - SV, 0, SG, L - SV, 0, 0], [0, NET, 0, 0, L - SV, 0, 0]]);

  // カメラ: [横, 奥行き（ベースラインの後ろは負）, 高さ, 左右の向き, 下向き, 傾き, 焦点距離（画素）]
  function camera(p) {
    const cy = Math.cos(p[3]), sy = Math.sin(p[3]), cp = Math.cos(p[4]), sp = Math.sin(p[4]), cr = Math.cos(p[5]), sr = Math.sin(p[5]);
    const r = [cy, -sy, 0], d = [-sy * sp, -cy * sp, -cp];
    return { p: p, f: p[6], F: [sy * cp, cy * cp, -sp], R: r.map(function (v, i) { return cr * v + sr * d[i]; }), W: d.map(function (v, i) { return cr * v - sr * r[i]; }) };
  }
  const dot = function (a, x, y, z) { return a[0] * x + a[1] * y + a[2] * z; };
  function project(c, x, y, z) {
    const a = x - c.p[0], b = y - c.p[1], e = z - c.p[2], q = dot(c.F, a, b, e);
    return q < 0.3 ? null : [c.f * dot(c.R, a, b, e) / q + W / 2, c.f * dot(c.W, a, b, e) / q + H / 2];
  }
  C.camera = camera; C.project = project;
  C.corners = function (p) {
    const c = camera(p), k = 1920 / W, q = O.CORNERS.map(function (v) { return project(c, v[0], v[1], 0); });
    return q.every(Boolean) ? q.map(function (v) { return [v[0] * k, v[1] * k]; }) : null;
  };

  // 砂や芝の細かい模様を消す: 21 画素のまっすぐな並びのうち 14 画素以上が白い所だけ残す
  const BARS = [];
  for (let a = 0; a < 24; a++) { const o = []; for (let k = -10; k <= 10; k++) o.push(Math.round(k * Math.sin(a * Math.PI / 24)) * W + Math.round(k * Math.cos(a * Math.PI / 24))); BARS.push(o); }
  function clean(m) {
    const out = new Uint8Array(W * H);
    for (let y = 10; y < H - 10; y++) for (let x = 10; x < W - 10; x++) {
      const i = y * W + x;
      if (!m[i]) continue;
      for (let a = 0; a < 24; a++) { let n = 0; const o = BARS[a]; for (let k = 0; k < 21; k++) n += m[i + o[k]]; if (n >= 14) { out[i] = 1; break; } }
    }
    return out;
  }
  C.masks = function (rgba) { return [clean(O.shadeMask(rgba, W, H)), clean(O.whiteMask(rgba, W, H, 12))]; };

  // 1 本の線の合い具合: 線の上の白さ − すぐ両側の白さ
  function contrast(c, m, l, fine) {
    const a = project(c, l[0], l[1], l[2]), b = project(c, l[3], l[4], l[5]);
    if (!a || !b) return null;
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    if (!(len > 3) || len > 6 * W) return null;
    const nx = -dy / len * 4, ny = dx / len * 4, st = Math.ceil(len);
    const side = fine ? 0.5 : 1;      // 仕上げでは、1 画素ずれた所は半分だけ数える
    const hit = function (x, y) { const i = Math.round(y) * W + Math.round(x); return m[i] ? 1 : m[i - 1] || m[i + 1] || m[i - W] || m[i + W] ? side : 0; };
    let on = 0, off = 0, n = 0;
    for (let k = 0; k <= st; k++) {
      const x = a[0] + dx * k / st, y = a[1] + dy * k / st;
      if (!(x >= 6 && y >= 6 && x < W - 6 && y < H - 6)) continue;
      n++; on += hit(x, y); off += 0.5 * (hit(x + nx, y + ny) + hit(x - nx, y - ny));
    }
    return { c: n ? (on - off) / n : 0, n: n };
  }
  function score(c, m, fine) {
    let t = 0, w = 0;
    for (let i = 0; i < LINES.length; i++) {
      const r = contrast(c, m, LINES[i], fine);
      if (i === 0 && !(r && r.n >= 0.12 * W && r.c >= 0.25)) return 0;      // 手前のベースラインは必ず要る
      if (!r || r.n < 6) continue;
      const g = Math.min(1, r.n / (0.08 * W)) * LINES[i][6];
      t += r.c * g; w += g;
    }
    if (w < 4) return 0;
    for (let i = 0; i < NONE.length; i++) { const r = contrast(c, m, NONE[i], fine); if (r && r.n >= 4) t -= Math.max(0, r.c) * Math.min(1, r.n / 10) * 0.7; }
    return t / w;
  }
  function tape(c, m) {
    let a = 0, n = 0;
    for (let i = 7; i < 9; i++) { const r = contrast(c, m, LINES[i]); if (r) { a += r.c * r.n; n += r.n; } }
    return n >= 0.1 * W ? a / n : 0;
  }
  const mid = function (a) { a.sort(function (x, y) { return x - y; }); return a[a.length >> 1]; };
  // 何場面かの中央値（選手が線を隠す場面があるため）。M: masks() の配列
  const over = function (M, f, p, fine) { const c = camera(p); return M.length ? mid(M.map(function (m) { return Math.max(f(c, m[0], fine), f(c, m[1], fine)); })) : 0; };
  C.fit = function (M, p) { return over(M, score, p); };
  C.tape = function (M, p) { return over(M, tape, p); };

  const STEP = [0.4, 0.6, 0, 0.012, 0.008, 0.01, 0];
  function climb(p, s, f, first, last) {
    for (let k = first || 1; k >= (last || 0.12); k /= 2) for (let go = true, n = 0; go && n < 8; n++) {
      go = false;
      for (let i = 0; i < 7; i++) for (let g = -1; g <= 1; g += 2) {
        const t = p.slice();
        t[i] += g * k * (i === 2 ? 0.06 * p[2] : i === 6 ? 0.05 * p[6] : STEP[i]);
        if (t[6] < 0.38 * W || t[6] > 1.7 * W || Math.abs(t[5]) > 0.06) continue;
        const u = f(t);
        if (u > s + 1e-6) { p = t; s = u; go = true; }
      }
    }
    return { s: s, p: p };
  }
  // 仕上げ: 何場面か全部で、1 画素より細かく合わせる
  function polish(M, p) {
    const f = function (q) { return over(M, score, q, true); };
    return climb(p, f(p), f, 0.25, 0.03).p;
  }
  // 1 場面の線からカメラの候補を作る: 奥へ向かう 2 本の交点（消える点）と焦点距離で向きが決まり、横の線 1 本との交わりの幅で高さと位置が決まる
  function find(m) {
    const lines = O.hough(m, W, H, 30), slope = function (l) { return -Math.cos(l.theta) / (Math.sin(l.theta) || 1e-9); };
    const base = lines.filter(function (l) { return Math.abs(slope(l)) < 0.35; }), side = lines.filter(function (l) { return Math.abs(slope(l)) > 0.12; });
    const cand = [];
    for (let i = 0; i < side.length; i++) for (let j = 0; j < side.length; j++) {
      if (i === j) continue;
      const v = O.meet(side[i], side[j]);
      if (!v || v[1] > 0.62 * H || v[1] < -0.5 * H || Math.abs(v[0] - W / 2) > 1.2 * W) continue;
      const pair = [];
      base.forEach(function (b) {
        if (b === side[i] || b === side[j]) return;
        const p0 = O.meet(b, side[i]), p1 = O.meet(b, side[j]);
        if (p0 && p1 && p0[0] < p1[0] - 0.12 * W && p0[1] >= v[1] + 0.05 * H && p1[1] >= v[1] + 0.05 * H) pair.push([p0, p1]);
      });
      if (!pair.length) continue;
      for (let ro = -0.03; ro < 0.04; ro += 0.03) [0.42, 0.6, 0.7, 0.8, 0.95, 1.2, 1.5].forEach(function (ff) {
        const f = ff * W, u = (v[0] - W / 2) * Math.cos(ro) - (v[1] - H / 2) * Math.sin(ro), w = (v[0] - W / 2) * Math.sin(ro) + (v[1] - H / 2) * Math.cos(ro);
        const pi = Math.atan(-w / f), ya = Math.atan(-u * Math.cos(pi) / f);
        if (Math.abs(ya) > 0.9 || pi > 0.6) return;
        const c = camera([0, 0, 0, ya, pi, ro, f]);
        const ground = function (q) {                          // カメラの高さを 1 としたときの地面の点
          const a = (q[0] - W / 2) / f, b = (q[1] - H / 2) / f, z = c.R[2] * a + c.W[2] * b + c.F[2];
          return z < -0.01 ? [(c.R[0] * a + c.W[0] * b + c.F[0]) / -z, (c.R[1] * a + c.W[1] * b + c.F[1]) / -z] : null;
        };
        pair.forEach(function (q) {
          const a = ground(q[0]), b = ground(q[1]);
          if (!a || !b || !(b[0] > a[0]) || Math.abs(b[1] - a[1]) > 0.06 * (b[0] - a[0])) return;
          for (let l = 0; l < 3; l++) for (let r = l + 1; r < 4; r++) {
            const z = (XS[r] - XS[l]) / (b[0] - a[0]), x = XS[l] - z * a[0];
            if (!(z > 0.7 && z < 12) || Math.abs(x) >= 16) continue;
            [0, SV].forEach(function (y0) {
              const y = y0 - z * (a[1] + b[1]) / 2;
              if (!(y < 1 && y > -20)) return;
              const p = [x, y, z, ya, pi, ro, f], s = score(camera(p), m);
              if (s > 0.2) cand.push({ s: s, p: p });
            });
          }
        });
      });
    }
    cand.sort(function (a, b) { return b.s - a.s; });
    const top = [];
    for (let i = 0; i < cand.length && top.length < 8; i++) {
      const q = cand[i].p;
      if (top.every(function (t) { return Math.abs(t.p[0] - q[0]) > 0.7 || Math.abs(t.p[2] - q[2]) > 0.25 * q[2] || Math.abs(t.p[3] - q[3]) > 0.05; })) top.push(cand[i]);
    }
    return top.map(function (t) { return climb(t.p, t.s, function (p) { return score(camera(p), m); }); }).sort(function (a, b) { return b.s - a.s; }).slice(0, 3);
  }

  // 4 隅（幅 1920 換算）に一番近いカメラ
  C.fromCorners = function (corners) {
    const q = corners.map(function (p) { return [p[0] * W / 1920, p[1] * W / 1920]; });
    const err = function (p) {
      const c = camera(p); let e = 0;
      for (let i = 0; i < 4; i++) { const r = project(c, O.CORNERS[i][0], O.CORNERS[i][1], 0); if (!r) return 1e9; e += (i < 2 ? 1 : 2) * (Math.pow(r[0] - q[i][0], 2) + Math.pow(r[1] - q[i][1], 2)); }
      return e;
    };
    const all = [];
    [0.42, 0.6, 0.8, 1.1, 1.5].forEach(function (f) { [-6, -2, 0, 2, 6].forEach(function (x) { [-3, -8, -14].forEach(function (y) { [1, 2, 4, 7].forEach(function (z) { const p = [x, y, z, 0, 0.15, 0, f * W]; all.push([err(p), p]); }); }); }); });
    all.sort(function (a, b) { return a[0] - b[0]; });
    const st = [1, 1.5, 0.5, 0.08, 0.05, 0.02, 0.1 * W];
    let best = null;
    all.slice(0, 4).forEach(function (a) {
      let e = a[0], p = a[1];
      for (let k = 1; k > 0.002; k *= 0.6) for (let go = true, n = 0; go && n < 30; n++) {
        go = false;
        for (let i = 0; i < 7; i++) for (let g = -1; g <= 1; g += 2) { const t = p.slice(); t[i] += g * st[i] * k; const u = err(t); if (u < e) { e = u; p = t; go = true; } }
      }
      if (!best || e < best.e) best = { e: e, p: p };
    });
    return best.p;
  };

  /*
   * 合格の目安。手元の 173 本（自分たちの試合と公開試合）で重ねて見た結果:
   * SURE 以上でネットの上端も合っていれば、ほぼ白線どおり（外れは場面が切り替わる編集済みの動画と、魚眼レンズのゆがみ）。
   * ネットが合わないもの（0.1 以下）は隣のコートや壁の線を拾っていた。SURE 未満は人に見てもらう
   */
  const SURE = 0.5, TAPE = 0.2;
  /*
   * frames: 480×270 の RGBA を何場面か。had: 今わかっている 4 隅（無ければ null）。
   * 戻り値 { corners, sure, score, M }。sure が true なら確認なしで使ってよい。今のコートより明らかに良いときだけ差し替える
   */
  C.read = async function (frames, had) {
    const M = [], idle = function () { return new Promise(function (ok) { setTimeout(ok, 0); }); };
    for (const d of frames) if (d) { M.push(C.masks(d)); await idle(); }
    let best = null;
    for (const m of M) for (let k = 0; k < 2; k++) {
      find(m[k]).forEach(function (r) { const s = C.fit(M, r.p); if (!best || s > best.score) best = { score: s, p: r.p }; });
      await idle();
    }
    const now = had ? C.fit(M, C.fromCorners(had)) : 0;
    if (best) { best.p = polish(M, best.p); best.corners = C.corners(best.p); best.tape = C.tape(M, best.p); }
    const ok = !!(best && best.corners && best.score >= SURE && best.tape >= TAPE && O.courtFromCorners(best.corners));
    if (had && !(ok && (now < 0.1 || (best.score >= 0.65 && best.score >= now + 0.2)))) return { corners: had, sure: true, kept: true, score: now, M: M };
    return { corners: best && best.corners && best.score >= 0.2 ? best.corners : null, sure: ok, score: best ? best.score : 0, M: M };
  };
  // 何も読めなかったときの置き始め: 後ろから 1.6 m の高さで撮った形
  C.guess = function () { return C.corners([0, -6, 1.6, 0, 0.2, 0, 0.8 * W]); };

  // 引っぱる丸を置く所: 画面の中に見えている、線の交わる所から 4 つ（手前 2 つ・奥 2 つ）
  C.handles = function (corners) {
    const T = O.homography(O.CORNERS, corners.map(function (p) { return [p[0] / 1920, p[1] / 1080]; }));
    if (!T) return null;
    const seen = function (x, y) { const q = O.apply(T, x, y); return q[0] > 0.03 && q[0] < 0.97 && q[1] > 0.04 && q[1] < 0.96; };
    const row = function (y, xs) {
      let l = null, r = null;
      xs.forEach(function (x) { if (seen(x, y)) { if (l === null) l = x; r = x; } });
      if (l === null || l === r) return null;
      const a = O.apply(T, l, y), b = O.apply(T, r, y);
      return Math.abs(b[0] - a[0]) > 0.12 ? [[l, y], [r, y]] : null;
    };
    const near = row(0, [-D, -SG, -2, 0, 2, SG, D]) || row(SV, [-D, -SG, 0, SG, D]);
    if (!near) return null;
    const far = row(NET, [-D, -SG, 0, SG, D]) || row(L, [-D, -SG, 0, SG, D]);
    return far ? [near[0], near[1], far[1], far[0]] : null;
  };
  // 丸の位置（幅 1920 換算）→ 4 隅
  C.fromHandles = function (pts, px) {
    const T = O.homography(pts, px);
    const q = T && O.CORNERS.map(function (c) { return O.apply(T, c[0], c[1]); });
    return q && O.courtFromCorners(q) && q[0][0] < q[1][0] && q[3][0] < q[2][0] && q[0][1] > q[3][1] && q[1][1] > q[2][1] ? q : null;
  };
  // 指で大まかに合わせた 4 隅を、近くの白線に吸い付ける。線とネットの上端の点ごとに、直角の向きで一番近い白い所までのずれを測り、
  // そのずれが小さくなるようにカメラの 7 つの数を動かす（最小二乗）を、探す幅を狭めながらくり返す。
  // 丸が（幅 1920 換算で）move より動くなら吸い付けない
  function ends(p) { const c = camera(p); return LINES.map(function (l) { const a = project(c, l[0], l[1], l[2]), b = project(c, l[3], l[4], l[5]); return a && b ? [a, b] : null; }); }
  function offsets(M, E, reach) {
    const out = [];
    let seen = 0;
    E.forEach(function (e, i) {
      if (!e) return;
      const a = e[0], dx = e[1][0] - a[0], dy = e[1][1] - a[1], len = Math.hypot(dx, dy);
      if (!(len > 8) || len > 8 * W) return;
      const nx = -dy / len, ny = dx / len, st = Math.ceil(len / 3);
      for (let k = 1; k < st; k++) {
        const x = a[0] + dx * k / st, y = a[1] + dy * k / st;
        if (!(x >= 11 && y >= 11 && x < W - 11 && y < H - 11)) continue;
        for (let m = 0; m < M.length; m++) {
          const at = function (d) { return M[m][Math.round(y + ny * d) * W + Math.round(x + nx * d)]; };
          seen++;
          for (let d = 0; d <= reach; d++) {
            const g = at(d) ? 1 : at(-d) ? -1 : 0;
            if (!g) continue;
            let u = g * d, v = g * d;                          // 線の太さの真ん中
            while (u < reach && at(u + 1)) u++;
            while (v > -reach && at(v - 1)) v--;
            out.push({ i: i, r: k / st, o: (u + v) / 2, nx: nx, ny: ny, w: LINES[i][6] * (1 - d / (reach + 1)) });
            break;
          }
        }
      }
    });
    return { list: out, rate: seen ? out.length / seen : 0 };
  }
  function solve(A, b) {
    const n = b.length;
    for (let i = 0; i < n; i++) {
      let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
      if (Math.abs(A[p][i]) < 1e-12) return null;
      const t = A[i]; A[i] = A[p]; A[p] = t; const u = b[i]; b[i] = b[p]; b[p] = u;
      for (let r = i + 1; r < n; r++) { const f = A[r][i] / A[i][i]; for (let c = i; c < n; c++) A[r][c] -= f * A[i][c]; b[r] -= f * b[i]; }
    }
    const x = new Array(n);
    for (let i = n - 1; i >= 0; i--) { let v = b[i]; for (let c = i + 1; c < n; c++) v -= A[i][c] * x[c]; x[i] = v / A[i][i]; }
    return x;
  }
  C.snap = function (M, corners, pts, move) {
    const m = M.map(function (x) { return x[1]; }), k = W / 1920, G = O.homography(O.CORNERS, corners);
    if (!m.length || !G) return null;
    const start = C.fromCorners(corners), SD = [2, 3, 1, 0.1, 0.1, 0.02, 0.15 * W], EPS = [0.01, 0.02, 0.01, 0.0005, 0.0005, 0.0005, 0.5];
    let p = start;
    for (const reach of [9, 9, 9, 8, 7, 6, 5, 4, 3, 3, 3]) {
      const E = ends(p), f = offsets(m, E, reach).list;
      if (f.length < 60) return null;
      const near = EPS.map(function (e, i) { const t = p.slice(); t[i] += e; return ends(t); });
      const A = SD.map(function (sd, i) { const r = new Array(7).fill(0); r[i] = 0.1 * f.length / (sd * sd); return r; });   // 元の位置から離れすぎないように
      const b = SD.map(function (sd, i) { return 0.1 * f.length / (sd * sd) * ((i === 5 ? 0 : start[i]) - p[i]); });
      f.forEach(function (e) {
        const J = near.map(function (n, i) {
          const a = E[e.i], c = n[e.i]; if (!c) return 0;
          return ((1 - e.r) * ((c[0][0] - a[0][0]) * e.nx + (c[0][1] - a[0][1]) * e.ny) + e.r * ((c[1][0] - a[1][0]) * e.nx + (c[1][1] - a[1][1]) * e.ny)) / EPS[i];
        });
        for (let i = 0; i < 7; i++) { b[i] += e.w * J[i] * e.o; for (let j = 0; j < 7; j++) A[i][j] += e.w * J[i] * J[j]; }
      });
      const d = solve(A, b);
      if (!d) return null;
      p = p.map(function (v, i) { return v + d[i]; });
      if (!(p[2] > 0.3 && p[6] > 0.3 * W && p[6] < 2.5 * W)) return null;
    }
    const was = offsets(m, ends(start), 1).rate, now = offsets(m, ends(p), 1).rate, q = C.corners(p);
    if (!q || now < 0.45 || now < was + 0.1) return null;     // 白線が見えていない、または、もう合っている: 指で合わせたままにする
    const T = O.homography(O.CORNERS, q);
    return pts.every(function (v) { const a = O.apply(G, v[0], v[1]), b = O.apply(T, v[0], v[1]); return Math.hypot(a[0] - b[0], a[1] - b[1]) < move; }) ? q : null;
  };
  root.CourtView = C;
  if (typeof module !== 'undefined' && module.exports) module.exports = C;
})(typeof self !== 'undefined' ? self : this);
