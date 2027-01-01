/*
 * 球の軌道・落下点・IN/OUT を焼き込んだ動画（β）。
 *  1. コートの 4 隅（ダブルスの外側の角）から、コート（メートル）→ 画面（1920x1080 換算の画素）の射影変換を作る
 *  2. Ball.track の球の位置から、画面上の V 字（落ちて跳ね返る点）をバウンドとして拾う
 *     （golf-swing-app/tools/court3d/tn_post.py の clean / find_bounces と public_eval/landing/filt.py と同じ考え方）
 *  3. 区間ごとに動画をデコードして描き足し、H.264 にエンコードして MP4 にする（音声は元の AAC をそのまま入れる）
 * コートの座標: x は左右（中央 0、右が正）、y は手前のベースラインから奥へ（0〜23.77 m）。
 */
(function (root) {
  'use strict';

  const L = 23.77, HALF_D = 5.485, HALF_S = 4.115, NET_Y = 11.885;
  // タップしてもらう順番: 手前左、手前右、奥右、奥左（ダブルスの外側の角）
  const CORNERS = [[-HALF_D, 0], [HALF_D, 0], [HALF_D, L], [-HALF_D, L]];

  // ---- 射影変換 ----

  function solve(A, b) {               // ガウスの消去法（8x8）
    const n = b.length, M = A.map(function (r, i) { return r.concat([b[i]]); });
    for (let c = 0; c < n; c++) {
      let p = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      const t = M[c]; M[c] = M[p]; M[p] = t;
      if (Math.abs(M[c][c]) < 1e-12) return null;
      for (let r = 0; r < n; r++) {
        if (r === c) continue;
        const f = M[r][c] / M[c][c];
        for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
      }
    }
    return M.map(function (r, i) { return r[n] / r[i]; });
  }
  /* src[i] → dst[i]（4 組）の 3x3 行列（行ごとの 9 要素） */
  function homography(src, dst) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const x = src[i][0], y = src[i][1], u = dst[i][0], v = dst[i][1];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    const h = solve(A, b);
    return h ? h.concat([1]) : null;
  }
  function apply(H, x, y) {
    const w = H[6] * x + H[7] * y + H[8];
    return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
  }
  function invert(H) {
    const a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7], i = H[8];
    const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
    const det = a * A + b * B + c * C;
    return [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map(function (x) { return x / det; });
  }
  /* タップした 4 隅（画面の画素、1920x1080 換算）から、コート→画面 と 画面→コート */
  function courtFromCorners(px) {
    const H = homography(CORNERS, px);
    return H ? { H: H, Hinv: invert(H) } : null;
  }

  // ---- バウンド ----

  /* 前後のフレームのどちらからも 80px 以上離れた点（誤検出）を除く */
  // 球の位置の外れ: 前後とつながらない短いかたまり（2 コマまで）。追跡が一瞬だけ人やラインに飛んだところ
  // 速い球は 1 コマで 80px より大きく動く。前後の動きと速さがそろっていれば（跳ねて上下が逆になってもよい）飛んだ点ではなく同じ球
  function steady(P, i) {
    const p = P[i], q = P[i - 1], du = p[1] - q[1], dv = p[2] - q[2], dt = p[0] - q[0];
    if (!BP.link || dt >= 0.1 || Math.hypot(du, dv) > 250) return false;
    return [[P[i - 2], q], [p, P[i + 1]]].some(function (e) {
      if (!e[0] || !e[1] || e[1][0] - e[0][0] >= 0.1) return false;
      const k = dt / (e[1][0] - e[0][0]), eu = (e[1][1] - e[0][1]) * k, ev = (e[1][2] - e[0][2]) * k;
      return Math.hypot(eu - du, Math.min(Math.abs(ev - dv), Math.abs(ev + dv))) <= BP.link;
    });
  }
  function clean(track) {
    const P = track.filter(function (p) { return p[1] !== null; }), ch = [];
    P.forEach(function (p, i) {
      const q = P[i - 1];
      if (q && p[0] - q[0] < 0.1 && (Math.hypot(p[1] - q[1], p[2] - q[2]) <= 80 || steady(P, i))) ch[ch.length - 1].push(p); else ch.push([p]);
    });
    const out = [];
    ch.forEach(function (c, k) {
      const a = ch[k - 1], b = ch[k + 1];
      const near = function (d, t) { return d && d.length >= 3 && Math.abs(t) < 0.2; };
      if (c.length <= 2 && (near(a, c[0][0] - (a && a[a.length - 1][0])) || near(b, (b && b[0][0]) - c[c.length - 1][0]))) return;
      out.push.apply(out, c);
    });
    return out;
  }
  function fit(pts, k) {                // 直線（最小二乗）: k=1 は u、k=2 は v を時刻で
    const n = pts.length; let st = 0, sv = 0, stt = 0, stv = 0;
    pts.forEach(function (p) { st += p[0]; sv += p[k]; stt += p[0] * p[0]; stv += p[0] * p[k]; });
    const a = (n * stv - st * sv) / Math.max(1e-12, n * stt - st * st);
    return [a, (sv - a * st) / n];
  }
  function call(x, y, doubles) {
    if (Math.abs(y - NET_Y) < 0.8) return 'NET';
    return Math.abs(x) <= (doubles ? HALF_D : HALF_S) && y >= 0 && y <= L ? 'IN' : 'OUT';
  }
  /*
   * track: [[t, u, v|null], ...]（1920x1080 換算）、court: courtFromCorners の結果、
   * hits: [{ t, loud }]（打球音。loud は手前の選手の大きな音）
   */
  const BP = { back: 3, backT: 2.2, fly: 1, chainT: 2.3, serve: 1, chain: 1, dribble: 1, minMs: 1.3, ref: 100, th: 250, up: 600, up2: 450, du2: 400, link: 60, again: 0.6, drag: 0.2, duDrag: 1400, hitWin: 0, du: 700, win: 0.35, pre: 1.5, tail: 2, one: 0, netT: 0.35, netD: 2, play: 3, rest: 6, lineD: 1 };   // 1m の画素数の基準・バウンドとみなす減速（相当 px/s）・手前の打球とみなす上向きの速さ・打球とみなす横の速さの変化・球が途切れたときに傾きを測る幅（秒）・打つ直前のバウンドの閾値（th の倍）
  /* 隣のコートの球: 途切れずにつながった軌道のうち、どの点を地面に写しても自分のコートの横（ダブルスのサイドライン + 2.5m）より外のもの。
     空中の球は地面に写すとカメラから遠く・外側にずれるので、自分の球なら低いところ（バウンド）のどこかで内側に入る */
  function dropOtherCourts(P, court) {
    const out = []; let ch = [];
    const flush = function () {
      if (ch.length < 4 || ch.some(function (p) { const g = apply(court.Hinv, p[1], p[2]); return Math.abs(g[0]) <= HALF_D + 2.5 && g[1] > -6 && g[1] < L + 6; })) out.push.apply(out, ch);
      ch = [];
    };
    P.forEach(function (p, i) {
      const q = P[i - 1];
      if (q && !(p[0] - q[0] < 0.3 && (Math.hypot(p[1] - q[1], p[2] - q[2]) <= 150 || steady(P, i)))) flush();
      ch.push(p);
    });
    flush();
    return out;
  }
  /* 飛んでいる球の線（[t0, t1, ?, [x, y, …（0-1）]]）どうしの谷: 落ちる線が終わった所から 0.2 秒以内に、上がる線が同じ位置・同じ横の速さで始まる */
  function flyBounces(fly, court) {
    const F = fly.filter(function (f) { return f[3] && f[3].length >= 6; }).map(function (f) {
      const n = f[3].length / 2, o = [];
      for (let i = 0; i < n; i++) o.push([f[0] + (f[1] - f[0]) * i / (n - 1), f[3][2 * i] * 1920, f[3][2 * i + 1] * 1080]);
      return o;
    });
    const out = [];
    F.forEach(function (a) {
      const e = a[a.length - 1], A = a.slice(-5), av = fit(A, 2), au = fit(A, 1);
      const g = apply(court.Hinv, e[1], e[2]), p = apply(court.H, g[0] - 0.5, g[1]), q = apply(court.H, g[0] + 0.5, g[1]);
      const k = BP.ref / Math.max(5, Math.hypot(q[0] - p[0], q[1] - p[1]));
      if (!(av[0] * k > 300)) return;
      F.forEach(function (b) {
        const gap = b[0][0] - e[0];
        if (b === a || gap < -0.04 || gap > 0.2) return;
        const B = b.slice(0, 5), bv = fit(B, 2), bu = fit(B, 1);
        if (!(bv[0] * k < -50 && (av[0] - bv[0]) * k > 500 && Math.abs(au[0] - bu[0]) * k < 400)) return;
        const t = (bv[1] - av[1]) / (av[0] - bv[0]);
        if (t < e[0] - 0.06 || t > b[0][0] + 0.06) return;
        const u1 = au[0] * t + au[1], u2 = bu[0] * t + bu[1];
        if (Math.abs(u1 - u2) * k > 40) return;
        const u = (u1 + u2) / 2, v = av[0] * t + av[1], m = apply(court.Hinv, u, v);
        out.push({ t: t, u: u, v: v, x: m[0], y: m[1] });
      });
    });
    out.sort(function (x, y) { return x.t - y.t; });
    return out.filter(function (b, i) { return !i || b.t - out[i - 1].t > 0.2; });
  }
  function inBox(x, y) { return Math.abs(x) <= HALF_S && Math.abs(y - NET_Y) <= 6.40 && Math.abs(y - NET_Y) > 0; }
  function findBounces(track, court, hits, opts) {
    const doubles = !!(opts && opts.doubles);
    const P = BP.chain ? dropOtherCourts(clean(track), court) : clean(track), out = [];
    const loud = hits.filter(function (h) { return h.loud; }).map(function (h) { return h.t; });
    const allHits = hits.map(function (h) { return h.t; });
    // 球が下へ動く速さが急に落ちたところ（V 字・手前の折れ曲がりの両方）。公開データ（TrackNet、523 バウンド）で決めた
    const slope = function (i, side) {
      const q = [];
      for (let j = i; j >= 0 && j < P.length && (Math.abs(P[j][0] - P[i][0]) <= 0.16 || (q.length < 3 && Math.abs(P[j][0] - P[i][0]) <= BP.win)); j += side) q.push(P[j]);
      return q.length >= 3 ? fit(q, 2)[0] : null;
    };
    // 画面上の速さを、その場所のコートの大きさ（1m が何画素か）で割って m/s 相当にする（奥のバウンドは画面上で小さい）
    const ppm = function (m) {
      const g = apply(court.Hinv, m[1], m[2]), a = apply(court.H, g[0] - 0.5, g[1]), b = apply(court.H, g[0] + 0.5, g[1]);
      return Math.max(5, Math.hypot(b[0] - a[0], b[1] - a[1]));
    };
    const slopeU = function (i, side) {
      const q = [];
      for (let j = i; j >= 0 && j < P.length && Math.abs(P[j][0] - P[i][0]) <= 0.16; j += side) q.push(P[j]);
      return fit(q, 1)[0];
    };
    const sc = P.map(function (m, i) {
      const sa = slope(i, -1), sb = slope(i, 1);
      if (sa === null || sb === null) return { s: 0 };
      const k = BP.ref / ppm(m);
      const ua = slopeU(i, -1), ub = slopeU(i, 1);
      // 同じ向きのまま遅くなっただけ（跳ねて減速）なら drag。打球なら向きが変わるか速くなる
      return { s: (sa - sb) * k, after: sb * k, du: Math.abs(ua - ub) * k, drag: ua * ub > 0 && Math.abs(ub) < Math.abs(ua) && Math.abs(ub) > BP.drag * Math.abs(ua) };
    });
    const cand = [];
    // バウンドではない折れ曲がり: 手前の選手の打球（跳ねた直後に上〔奥〕へ速く動く）・横の速さが急に変わるもの（バウンドでは横の速さはほぼそのまま）
    const struck = P.map(function (m, i) {
      if (!(sc[i].s > BP.th)) return true;
      if ((sc[i].after < -BP.up || (sc[i].after < -BP.up2 && sc[i].du > BP.du2 && !sc[i].drag)) && apply(court.Hinv, m[1], m[2])[1] < NET_Y) return true;
      return sc[i].du > (sc[i].drag ? BP.duDrag : BP.du);
    });
    for (let i = 0; i < P.length; i++) {
      const m = P[i];
      if (struck[i]) continue;
      let peak = true;
      for (let j = Math.max(0, i - 3); j <= Math.min(P.length - 1, i + 3); j++) if (sc[j].s > sc[i].s) peak = false;
      if (!peak) continue;
      // 打球音と同時の折れ曲がりは捨てない（hitWin 0）: 実際の音ではバウンドの音も打球音として拾われ、正しいバウンドを捨てていた
      if (BP.hitWin && allHits.some(function (h) { return Math.abs(m[0] - h) < BP.hitWin; })) continue;
      cand.push(i);
    }
    // 打つ直前のバウンド: 跳ねてすぐ打たれると、跳ねた後の傾きに打球が混ざって見逃す。打球の直前までの点だけで測り直す
    if (BP.pre) allHits.forEach(function (h) {
      let best = -1, bs = BP.th * BP.pre;
      for (let i = 0; i < P.length; i++) {
        if (P[i][0] < h - 0.3 || P[i][0] > h - 0.06) continue;
        const q = [];
        for (let j = i; j < P.length && P[j][0] < h - 0.02; j++) q.push(P[j]);
        const sa = slope(i, -1);
        if (q.length < 3 || sa === null) continue;
        const v = (sa - fit(q, 2)[0]) * BP.ref / ppm(P[i]);
        if (v > bs) { bs = v; best = i; }
      }
      if (best >= 0 && cand.every(function (j) { return Math.abs(P[j][0] - P[best][0]) > 0.15; })) { cand.push(best); sc[best] = { s: bs, after: 0, du: 0 }; }
    });
    cand.sort(function (x, y) { return x - y; });
    const picked = [];
    cand.slice().sort(function (x, y) { return sc[y].s - sc[x].s; }).forEach(function (i) {
      if (picked.every(function (j) { return Math.abs(P[i][0] - P[j][0]) >= 0.3; })) picked.push(i);
    });
    picked.sort(function (x, y) { return x - y; });
    for (const i of picked) {
      const m = P[i];
      let t1 = m[0], u1 = m[1], v1 = m[2];
      // 一番低いフレームを取り逃がしていることがあるので、落ちてくる線と上がっていく線の交点にする
      const pre = P.slice(Math.max(0, i - 3), i + 1).filter(function (q) { return t1 - q[0] < 0.25; });
      const post = P.slice(i, i + 4).filter(function (q) { return q[0] - t1 < 0.25; });
      if (pre.length >= 2 && post.length >= 2) {
        const fx = fit(pre, 1), fy = fit(pre, 2), gx = fit(post, 1), gy = fit(post, 2);
        if (Math.abs(fy[0] - gy[0]) > 1e-6) {
          const tc = (gy[1] - fy[1]) / (fy[0] - gy[0]);
          if (tc >= pre[0][0] - 0.05 && tc <= post[post.length - 1][0] + 0.05) { t1 = tc; u1 = fx[0] * tc + fx[1]; v1 = fy[0] * tc + fy[1]; }
        }
      }
      const g = apply(court.Hinv, u1, v1), x = g[0], y = g[1];
      if (Math.abs(x) > HALF_D + 2 || y < -6 || y > L + 6) continue;                              // コートの外の動き・隣のコート
      if (out.length && t1 - out[out.length - 1].t < 0.35) continue;
      // 同じ側で続けて落ちるには早すぎる: 跳ねた球をすぐ打ったところ
      if (out.length && t1 - out[out.length - 1].t < BP.again && (y < NET_Y) === (out[out.length - 1].y < NET_Y)) continue;
      // サーブ前のボールつき: 最初の打球（サーブ）より前の、ベースライン近くのバウンド。
      // 打球音を拾えなかった場面で本物のバウンドを消さないよう、2 回目のバウンドなどは打球音では外さない
      if ((y > 22.3 || y < 2.0) && allHits.length && t1 < allHits[0] - 0.05) continue;
      out.push({ t: t1, u: u1, v: v1, x: x, y: y, call: call(x, y, doubles) });
    }
    // 転がっている球・止まりかけの球（ポイント後）: バウンドの前後 0.35 秒の球の速さ（コート上の m/s 換算）が minMs より遅いものは外す（公開データの本物のバウンドは 1.3 m/s 未満がない）
    if (BP.minMs) {
      for (let i = out.length - 1; i >= 0; i--) {
        const b = out[i], p0 = apply(court.H, b.x, b.y), p1 = apply(court.H, b.x + 1, b.y), ppm = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
        const sp = P.filter(function (p) { const d = Math.abs(p[0] - b.t); return d > 0.03 && d <= 0.35; })
          .map(function (p) { return Math.hypot(p[1] - b.u, p[2] - b.v) / Math.abs(p[0] - b.t); }).sort(function (a, c) { return a - c; });
        if (sp.length >= 3 && sp[sp.length >> 1] / ppm < BP.minMs) out.splice(i, 1);
      }
    }
    // ボールつき（打球音がなくても）: ベースライン近くの同じ所（横 2m・奥行き 4m 以内）に 1.2 秒以内の間隔で 3 回以上続くバウンドは、打ち合いではありえないので外す
    if (BP.dribble) {
      const keep = out.map(function () { return true; });
      for (let i = 0; i < out.length;) {
        let j = i;
        while (j + 1 < out.length && out[j + 1].t - out[j].t < 1.2 && Math.abs(out[j + 1].x - out[i].x) < 2 && Math.abs(out[j + 1].y - out[i].y) < 4) j++;   // 奥行きは低いカメラだとずれやすいので 4m
        if (j - i + 1 >= 3 && (out[i].y < 5.5 || out[i].y > L - 5.5)) for (let k = i; k <= j; k++) keep[k] = false;   // ボールをつくのはベースライン近く
        i = j + 1;
      }
      for (let i = out.length - 1; i >= 0; i--) if (!keep[i]) out.splice(i, 1);
    }
    // 手前に落ちる速い球は、球の追跡が奥の動かない点に取られて見失いやすい。飛んでいる球の線（FlyScan）の谷で補う
    if (BP.fly && opts && opts.fly && track.length) {
      const a = track[0][0], z = track[track.length - 1][0];
      flyBounces(opts.fly, court).forEach(function (b) {
        if (b.t < a || b.t > z || Math.abs(b.x) > HALF_D + 1.5 || b.y < -3 || b.y > L + 3) return;
        if (out.some(function (q) { const d = Math.abs(q.t - b.t); return d < 0.35 || (d < BP.again && (q.y < NET_Y) === (b.y < NET_Y)); })) return;
        b.call = call(b.x, b.y, doubles); out.push(b);
      });
      out.sort(function (x, y) { return x.t - y.t; });
    }
    // ネットにかかった球: 打球音の直後（netT 秒以内）にネットのすぐ近く（netD m 以内）で落ちた球は、ネットを越えられずに落ちたもの
    if (BP.netT) out.forEach(function (b) {
      if (Math.abs(b.y - L / 2) < BP.netD && allHits.some(function (h) { return b.t - h > 0 && b.t - h < BP.netT; })) b.call = 'NET';
    });
    // ポイント後: 最後の打球音から tail 秒より後のバウンドは、ポイントが終わった後の球なので外す（公開データでも最後の打球の後の最初のバウンドは 2.2 秒以内。one=1 で最後の打球の後の 2 つ目以降も外す）
    const inSeg = track.length ? allHits.filter(function (h) { return h >= track[0][0] && h <= track[track.length - 1][0]; }) : [];   // アプリは動画全体の打球音を渡すので区間内だけ
    if (BP.tail && inSeg.length) {
      const last = inSeg[inSeg.length - 1];
      let n = 0;
      for (let i = 0; i < out.length; i++) {
        if (out[i].t <= last) continue;
        // 打球音を拾えない動画もある: 前の落下点からネットの反対側へ続いていれば、ラリーの途中とみて残す
        const q = out[i - 1], rally = BP.chainT && q && out[i].t - q.t < BP.chainT && out[i].t - q.t > 0.6 && (q.y < NET_Y) !== (out[i].y < NET_Y);
        if ((out[i].t - last > BP.tail && !rally) || (BP.one && n >= 1)) { out.splice(i, 1); i--; } else n++;
      }
    }
    // 落ちたあともプレーが続いたか: 区間が rest 秒以上残っているか、2 回以上打ち合って play 秒以上残っている
    // （ポイントが終わると、区間は終わりの数秒後で切れる）
    const end = track.length ? track[track.length - 1][0] : 0, hitAt = allHits.slice().sort(function (x, y) { return x - y; });
    const playsOn = function (b) {
      const on = hitAt.filter(function (h) { return h > b.t && h < end; }), left = end - b.t;
      // そのあとネットの反対側に球が落ちている（打ち返された）
      const back = BP.back && left > BP.back && out.some(function (q) { return q.call === 'IN' && q.t - b.t > 0.6 && q.t - b.t < BP.backT && (q.y < NET_Y) !== (b.y < NET_Y); });
      return left > BP.rest || back || (left > BP.play && on.length > 1 && on[0] - b.t < 2.5 && on[1] - on[0] < 2.5);
    };
    // サーブ: ポイント最初の打球（opts.serve、なければ区間の始め 3 秒以内の最初の打球音）の後の最初のバウンドが
    // どちらのサービスボックスにも入っていなければフォルト（OUT）
    const t0 = track.length ? track[0][0] : 0;
    const quiet = !allHits.some(function (h) { return h >= t0 - 4 && h < t0 - 0.2; });      // 区間の前に打球音がない（ラリーの途中から始まっていない）
    const sv = opts && opts.serve != null ? opts.serve : quiet ? allHits.find(function (h) { return h >= t0 - 0.2 && h <= t0 + 3; }) : null;
    if (sv != null && BP.serve) {
      const b = out.find(function (b) { return b.t > sv + 0.2 && b.t < sv + 2.0; });
      if (b) {
        b.serve = true;
        if (!inBox(b.x, b.y) && !playsOn(b)) b.call = 'OUT';
      }
    }
    // opts.raw: 区間の終わりを OUT・NET で決める側（Play.endByBounces）は、このあとで区間を切るので、ここでは直さない
    // プレーが続いたのに OUT・NET の落下点は誤り。線から lineD m 以内なら位置のずれとみて IN、それより遠ければ別の球や追い間違いとみて外す
    for (let i = out.length - 1; i >= 0; i--) {
      const b = out[i];
      if (b.call === 'IN' || (opts && opts.raw) || !playsOn(b)) continue;
      const wide = Math.max(Math.abs(b.x) - (opts && opts.doubles ? HALF_D : HALF_S), -b.y, b.y - L);
      if (wide <= BP.lineD) b.call = 'IN'; else out.splice(i, 1);
    }
    return out;
  }

  // ---- 描画 ----
  function drawTrack(track, court) { return court && BP.chain ? dropOtherCourts(clean(track), court) : clean(track); }

  const LIME = '#C8F135', ORANGE = '#FF9640', WHITE = '#FFFFFF';
  function drawFrame(ctx, t, seg, court, s, W, H) {
    // 球の軌道（直前 0.6 秒）
    // 誤検出の飛び点と、隣のコートの球の軌道は描かない（IN/OUT の判定で外した球を映像にも出さない）
    const src = seg.clean || (seg.clean = drawTrack(seg.track, court));
    const tr = src.filter(function (p) { return p[0] > t - 0.6 && p[0] <= t + 1e-3; });
    ctx.lineCap = 'round';
    for (let j = 1; j < tr.length; j++) {
      if (tr[j][0] - tr[j - 1][0] > 0.15 || Math.hypot(tr[j][1] - tr[j - 1][1], tr[j][2] - tr[j - 1][2]) > 160) continue;
      ctx.strokeStyle = 'rgba(200,241,53,' + (j / tr.length).toFixed(2) + ')';
      ctx.lineWidth = 6 * s;
      ctx.beginPath(); ctx.moveTo(tr[j - 1][1] * s, tr[j - 1][2] * s); ctx.lineTo(tr[j][1] * s, tr[j][2] * s); ctx.stroke();
    }
    const cur = tr[tr.length - 1];
    const prv = tr[tr.length - 2];
    if (cur && t - cur[0] < 0.1 && prv && Math.hypot(cur[1] - prv[1], cur[2] - prv[2]) < 160) {
      ctx.strokeStyle = LIME; ctx.lineWidth = 4 * s;
      ctx.beginPath(); ctx.arc(cur[1] * s, cur[2] * s, 11 * s, 0, Math.PI * 2); ctx.stroke();
    }
    if (!court) return drawBrand(ctx, s, W, H);     // コートが分からないときは軌道だけ
    // バウンド: コート上の輪と IN / OUT（1.5 秒）
    seg.bounces.forEach(function (b) {
      if (!(b.t <= t && t < b.t + 1.5)) return;
      const col = b.call === 'IN' ? LIME : ORANGE;
      ctx.strokeStyle = col; ctx.lineWidth = 5 * s; ctx.beginPath();
      for (let k = 0; k <= 40; k++) {
        const a = k / 40 * Math.PI * 2, p = apply(court.H, b.x + 0.35 * Math.cos(a), b.y + 0.35 * Math.sin(a));
        if (k) ctx.lineTo(p[0] * s, p[1] * s); else ctx.moveTo(p[0] * s, p[1] * s);
      }
      ctx.stroke();
      const label = b.call === 'NET' ? 'ネット' : b.call;
      ctx.font = '900 ' + Math.round(34 * s) + 'px "Hiragino Sans", "Noto Sans JP", sans-serif';
      ctx.lineWidth = 6 * s; ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.strokeText(label, b.u * s + 22 * s, b.v * s - 30 * s);
      ctx.fillStyle = col; ctx.fillText(label, b.u * s + 22 * s, b.v * s - 30 * s);
    });
    // 右上: コートを上から見た図と、このラリーの落下点
    drawMap(ctx, seg.bounces, t, W - 210 * s - 24 * s, 24 * s, s);
    drawBrand(ctx, s, W, H);
  }
  /* コートを上から見た図（幅 210・高さ 400 を s 倍）と落下点。t までのバウンドを描き、いま（1.5 秒以内）落ちた所は大きく。
     IN は塗り、OUT は輪。上に IN・OUT の数。書き出しの右上、一覧の再生中、完成画面の試合全体の図で使う */
  function drawMap(ctx, bounces, t, x0, y0, s) {
    const PW = 210 * s, PH = 400 * s, M = 20 * s, HEAD = 40 * s;
    const mc = function (x, y) { return [x0 + M + (x + HALF_D) / (2 * HALF_D) * (PW - 2 * M), y0 + PH - M - y / L * (PH - HEAD - 2 * M)]; };
    ctx.fillStyle = 'rgba(10,13,11,.82)';
    ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x0, y0, PW, PH, 16 * s); else ctx.rect(x0, y0, PW, PH); ctx.fill();
    ctx.fillStyle = 'rgba(46,110,70,.55)';
    const c0 = mc(-HALF_D, L), c1 = mc(HALF_D, 0); ctx.fillRect(c0[0], c0[1], c1[0] - c0[0], c1[1] - c0[1]);
    ctx.strokeStyle = 'rgba(235,240,235,.9)'; ctx.lineWidth = 2 * s;
    [[-HALF_D, 0, HALF_D, 0], [-HALF_D, L, HALF_D, L], [-HALF_D, 0, -HALF_D, L], [HALF_D, 0, HALF_D, L], [-HALF_S, 0, -HALF_S, L], [HALF_S, 0, HALF_S, L],
      [-HALF_S, 5.485, HALF_S, 5.485], [-HALF_S, 18.285, HALF_S, 18.285], [0, 5.485, 0, 18.285]].forEach(function (l) {
      const p = mc(l[0], l[1]), q = mc(l[2], l[3]); ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); ctx.stroke();
    });
    ctx.lineWidth = 3 * s; const n0 = mc(-5.9, NET_Y), n1 = mc(5.9, NET_Y); ctx.beginPath(); ctx.moveTo(n0[0], n0[1]); ctx.lineTo(n1[0], n1[1]); ctx.stroke();
    let nIn = 0, nOut = 0;
    bounces.forEach(function (b) {
      if (b.t > t) return;
      if (b.call === 'IN') nIn++; else nOut++;
      const p = mc(Math.max(-6, Math.min(6, b.x)), Math.max(-1.5, Math.min(25, b.y)));
      const fresh = t - b.t < 1.5, r = (fresh ? 10 : 6) * s;
      ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, Math.PI * 2);
      if (b.call === 'IN') { ctx.fillStyle = LIME; ctx.fill(); } else { ctx.strokeStyle = ORANGE; ctx.lineWidth = 3 * s; ctx.stroke(); }
      if (fresh) { ctx.strokeStyle = WHITE; ctx.lineWidth = 2 * s; ctx.beginPath(); ctx.arc(p[0], p[1], r + 4 * s, 0, Math.PI * 2); ctx.stroke(); }
    });
    ctx.font = '900 ' + Math.round(24 * s) + 'px "Hiragino Sans", "Noto Sans JP", sans-serif';
    ctx.fillStyle = LIME; ctx.fillText('IN ' + nIn, x0 + 16 * s, y0 + 30 * s);
    ctx.textAlign = 'right'; ctx.fillStyle = ORANGE; ctx.fillText('OUT ' + nOut, x0 + PW - 16 * s, y0 + 30 * s); ctx.textAlign = 'left';
  }
  // 右下: アプリ名（右上はコートの図）
  function drawBrand(ctx, s, W, H) {
    ctx.font = '800 ' + Math.round(22 * s) + 'px "Hiragino Sans", "Noto Sans JP", sans-serif';
    ctx.textAlign = 'right'; ctx.fillStyle = WHITE; ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.lineWidth = 4 * s;
    ctx.strokeText('TENNIS REPLAY', W - 24 * s, H - 24 * s); ctx.fillText('TENNIS REPLAY', W - 24 * s, H - 24 * s);
    ctx.textAlign = 'left';
  }

  // ---- 書き出し ----

  const SAMPLE_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  /*
   * opts: { reader, info, segs: [{ t0, t1, track, bounces }], court, onProgress(0-1) }
   * 戻り値: { blob, duration }
   */
  async function render(opts) {
    const MP4 = root.MP4, Ball = root.Ball, Muxer = root.Mp4Muxer;
    if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined') throw new Error('この端末では動画を作り直せません（WebCodecs が使えません）');
    const info = opts.info, v = info.video, a = info.audio, reader = opts.reader;
    const cfg = Ball.decoderConfig(v);
    const OW = Math.min(1920, cfg.codedWidth) & ~1, OH = Math.round(cfg.codedHeight * OW / cfg.codedWidth / 2) * 2;
    const s = OW / 1920;
    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(OW, OH) : Object.assign(document.createElement('canvas'), { width: OW, height: OH });
    const ctx = canvas.getContext('2d');
    const ac = a && a.codec === 'mp4a' ? MP4.aacConfig(a) : null;
    const target = new Muxer.ArrayBufferTarget();
    const muxer = new Muxer.Muxer({
      target: target, fastStart: 'in-memory', firstTimestampBehavior: 'offset',
      video: { codec: 'avc', width: OW, height: OH },
      audio: ac ? { codec: 'aac', numberOfChannels: ac.channels, sampleRate: SAMPLE_RATES[ac.freqIndex] } : undefined,
    });
    let encErr = null;
    const enc = new VideoEncoder({ output: function (chunk, meta) { muxer.addVideoChunk(chunk, meta); }, error: function (e) { encErr = e; } });
    const encCfg = { codec: 'avc1.640028', width: OW, height: OH, bitrate: 10e6, framerate: 30 };
    if (VideoEncoder.isConfigSupported) {
      const sup = await VideoEncoder.isConfigSupported(encCfg);
      if (!sup.supported) encCfg.codec = 'avc1.42E028';
    }
    enc.configure(encCfg);
    const audioDesc = ac ? new Uint8Array([((ac.profile + 1) << 3) | (ac.freqIndex >> 1), ((ac.freqIndex & 1) << 7) | (ac.channels << 3)]) : null;
    let firstAudio = true, outT = 0, frameNo = 0;
    const total = opts.segs.reduce(function (x, g) { return x + g.t1 - g.t0; }, 0) || 1;
    const pts = function (i) { return v.times[i] + (v.cts ? v.cts[i] / v.timescale : 0); };

    for (const seg of opts.segs) {
      let i0 = 0;
      for (let i = 0; i < v.count; i++) { if (v.times[i] > seg.t0) break; if (!v.sync || v.sync[i]) i0 = i; }
      let i1 = v.count; for (let i = i0; i < v.count; i++) if (v.times[i] > seg.t1 + 0.5) { i1 = i; break; }
      const pending = []; let decErr = null;
      const dec = new VideoDecoder({ output: function (f) { pending.push(f); }, error: function (e) { decErr = e; } });
      dec.configure(cfg);
      const base = outT;
      const handle = async function (f) {
        const t = f.timestamp / 1e6;
        if (t < seg.t0 - 1e-3 || t > seg.t1) { f.close(); return; }
        ctx.drawImage(f, 0, 0, OW, OH);
        f.close();
        drawFrame(ctx, t, seg, opts.court, s, OW, OH);
        const vf = new VideoFrame(canvas, { timestamp: Math.round((base + t - seg.t0) * 1e6), duration: Math.round(1e6 / 30) });
        enc.encode(vf, { keyFrame: frameNo++ % 60 === 0 });
        vf.close();
        while (enc.encodeQueueSize > 4) await sleep(2);
        if (opts.onProgress) opts.onProgress(Math.min(1, (base + t - seg.t0) / total));
      };
      const drain = async function (all) {
        pending.sort(function (x, y) { return x.timestamp - y.timestamp; });
        while (pending.length > (all ? 0 : 4)) await handle(pending.shift());   // B フレームの並べ替えのため少し溜める
      };
      for (let i = i0; i < i1; i++) {
        if (decErr) throw decErr;
        if (encErr) throw encErr;
        const data = await reader.read(v.offsets[i], v.sizes[i]);
        dec.decode(new EncodedVideoChunk({ type: (!v.sync || v.sync[i]) ? 'key' : 'delta', timestamp: Math.round(pts(i) * 1e6), data: data }));
        while (dec.decodeQueueSize > 8) await sleep(1);
        await drain(false);
      }
      await dec.flush();
      await drain(true);
      dec.close();
      // 音声: 区間の AAC フレームをそのまま
      if (ac) {
        const j0 = MP4.firstGE(a.times, seg.t0);
        for (let j = j0; j < a.count && a.times[j] < seg.t1; j++) {
          if (a.hidden && a.hidden[j]) continue;
          const data = await reader.read(a.offsets[j], a.sizes[j]);
          const meta = firstAudio ? { decoderConfig: { codec: 'mp4a.40.' + (ac.profile + 1), numberOfChannels: ac.channels, sampleRate: SAMPLE_RATES[ac.freqIndex], description: audioDesc } } : undefined;
          muxer.addAudioChunkRaw(data, 'key', Math.round((base + a.times[j] - seg.t0) * 1e6), Math.round(a.durs[j] / a.timescale * 1e6), meta);
          firstAudio = false;
        }
      }
      outT += seg.t1 - seg.t0;
    }
    await enc.flush();
    if (encErr) throw encErr;
    enc.close();
    muxer.finalize();
    if (opts.onProgress) opts.onProgress(1);
    return { blob: new Blob([target.buffer], { type: 'video/mp4' }), duration: outT };
  }

  const Overlay = { _bp: BP, CORNERS: CORNERS, homography: homography, apply: apply, invert: invert, courtFromCorners: courtFromCorners,
    clean: clean, drawTrack: drawTrack, findBounces: findBounces, call: call, drawFrame: drawFrame, drawMap: drawMap, render: render };
  if (typeof module !== 'undefined' && module.exports) module.exports = Overlay;
  else root.Overlay = Overlay;
})(typeof self !== 'undefined' ? self : this);

/*
 * コートの自動検出: 1 枚のフレームから白線を拾い、直線を見つけて、コートの線の図と一番よく重なる射影変換を探す。
 * 横向きの線 2 本（ベースライン・サービスラインのどれか）と、斜めの線 2 本（サイドラインのどれか）の組み合わせを全部試し、
 * 図の線を画面に写したときに白線の上に乗る割合で選ぶ。戻り値: ダブルスの 4 隅（1920x1080 換算）と score、見つからなければ null
 */
(function (root) {
  'use strict';
  const O = typeof module !== 'undefined' && module.exports && module.exports.homography ? module.exports : root.Overlay;
  const L = 23.77, D = 5.485, S = 4.115, SV = 6.40;
  const HL = [0, L / 2 - SV, L / 2 + SV, L];                 // 横の線（手前ベースライン・手前/奥サービスライン・奥ベースライン）
  const VL = [-D, -S, S, D];                                 // サイドライン
  const MODEL = [[-D, 0, D, 0], [-D, L, D, L], [-D, 0, -D, L], [D, 0, D, L], [-S, 0, -S, L], [S, 0, S, L],
    [-S, L / 2 - SV, S, L / 2 - SV], [-S, L / 2 + SV, S, L / 2 + SV], [0, L / 2 - SV, 0, L / 2 + SV]];

  /* rgba（w x h）→ 白線の画素（明るく色が薄く、両隣より明るい細い線） */
  function whiteMask(rgba, w, h, ct) {
    ct = ct || 22;
    const Y = new Float32Array(w * h), m = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
      Y[i] = Math.min(r, g, b);     // 白線は 3 色とも明るい（クレー・緑・青のコートはどれかの色が暗い）。土で汚れた線も拾える
    }
    const k = Math.max(2, Math.round(w / 240));
    for (let y = k; y < h - k; y++) for (let x = k; x < w - k; x++) {
      const i = y * w + x, v = Y[i];
      if (v < 120) continue;
      const hx = v - Math.max(Y[i - k], Y[i + k]) > ct, vy = v - Math.max(Y[i - k * w], Y[i + k * w]) > ct;
      if (hx || vy) m[i] = 1;
    }
    return m;
  }

  /* ハフ変換で直線（rho, theta）を強い順に */
  function hough(m, w, h, maxLines) {
    const NT = 180, diag = Math.ceil(Math.hypot(w, h)), NR = diag * 2;
    const acc = new Uint32Array(NT * NR), cs = [], sn = [];
    for (let t = 0; t < NT; t++) { cs.push(Math.cos(t * Math.PI / NT)); sn.push(Math.sin(t * Math.PI / NT)); }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!m[y * w + x]) continue;
      for (let t = 0; t < NT; t++) acc[t * NR + Math.round(x * cs[t] + y * sn[t]) + diag]++;
    }
    const lines = [], minVotes = Math.round(w / 12);
    for (let n = 0; n < maxLines * 4 && lines.length < maxLines; n++) {
      let best = 0, bi = -1;
      for (let i = 0; i < acc.length; i++) if (acc[i] > best) { best = acc[i]; bi = i; }
      if (best < minVotes) break;
      const t = Math.floor(bi / NR), r = bi % NR - diag;
      // 近い線をまとめて消す
      for (let dt = -6; dt <= 6; dt++) for (let dr = -8; dr <= 8; dr++) {
        const tt = (t + dt + NT) % NT, rr = (dt + t < 0 || dt + t >= NT ? -r : r) + dr + diag;
        if (rr >= 0 && rr < NR) acc[tt * NR + rr] = 0;
      }
      lines.push({ theta: t * Math.PI / NT, rho: r, votes: best });
    }
    return lines;
  }
  function meet(a, b) {
    const d = Math.cos(a.theta) * Math.sin(b.theta) - Math.sin(a.theta) * Math.cos(b.theta);
    if (Math.abs(d) < 1e-6) return null;
    return [(a.rho * Math.sin(b.theta) - b.rho * Math.sin(a.theta)) / d, (b.rho * Math.cos(a.theta) - a.rho * Math.cos(b.theta)) / d];
  }

  // 手前半分の線（奥の半分はネットに隠れたり、細く潰れて写ったりする。低い位置からの撮影）
  const NEAR = [[-D, 0, D, 0], [-D, 0, -D, L / 2], [D, 0, D, L / 2], [-S, 0, -S, L / 2], [S, 0, S, L / 2], [-S, L / 2 - SV, S, L / 2 - SV], [0, L / 2 - SV, 0, L / 2]];
  function score(H, m, w, h, model) {
    let on = 0, n = 0;
    for (const l of (model || MODEL)) {
      const steps = 40;
      for (let k = 0; k <= steps; k++) {
        const p = O.apply(H, l[0] + (l[2] - l[0]) * k / steps, l[1] + (l[3] - l[1]) * k / steps);
        const x = Math.round(p[0]), y = Math.round(p[1]);
        if (!(x >= 1 && y >= 1 && x < w - 1 && y < h - 1)) continue;
        n++;
        if (m[y * w + x] || m[y * w + x + 1] || m[y * w + x - 1] || m[(y + 1) * w + x] || m[(y - 1) * w + x]) on++;
      }
    }
    return n < 120 ? 0 : on / n * Math.min(1, n / 250);
  }

  // 線 l の上の点（画面の中だけ）のうち白線の上にある数
  function lineSupport(H, m, w, h, l) {
    let on = 0, n = 0;
    for (let k = 0; k <= 40; k++) {
      const p = O.apply(H, l[0] + (l[2] - l[0]) * k / 40, l[1] + (l[3] - l[1]) * k / 40);
      const x = Math.round(p[0]), y = Math.round(p[1]);
      if (!(x >= 1 && y >= 1 && x < w - 1 && y < h - 1)) continue;
      n++; if (m[y * w + x] || m[y * w + x + 1] || m[y * w + x - 1] || m[(y + 1) * w + x] || m[(y - 1) * w + x]) on++;
    }
    return { on: on, n: n };
  }
  /*
   * 低い位置（地面近く・ネットより低いくらい）から撮ったコート。サイドラインもほぼ横に寝て写り、奥の半面は数画素に潰れるので、
   * 上の探し方（横の線とサイドラインを傾きで分ける）では見つからない。カメラは左右に傾いておらず、コートの縦方向を向いているとして:
   *   横の線はすべて水平で、行 v は v - yh = k / (Y + Zc)（Zc: カメラからベースラインまで、yh: 地平線）
   *   サイドラインはすべて消失点 (u0, yh) を通り、(u - u0) / (v - yh) = B (X - Xc)
   *   → H = [[Bk, u0, u0 Zc - Bk Xc], [0, yh, yh Zc + k], [0, 1, Zc]]
   * 傾きが逆の線 2 本の交点を消失点の候補にし、水平な線 2 本に横の線（ベースライン・サービスライン）を、消失点を通る線 2 本にサイドラインを
   * 当てて全部試す。点数は手前の半面の線ごとの「線の上 − 線から 4 画素ずらした所」の白線の割合（砂などで一面に白い所を線と取り違えない）。
   * 線が無いはずの所（アレーのサービスライン、センターラインの手前、ベースラインより手前のサイドライン）に白線があれば減点。
   */
  const NEARL = [[-D, 0, D, 0], [-D, 0, -D, L / 2], [D, 0, D, L / 2], [-S, 0, -S, L / 2], [S, 0, S, L / 2], [-S, L / 2 - SV, S, L / 2 - SV], [0, L / 2 - SV, 0, L / 2]];
  const NEG = [[S + 0.2, L / 2 - SV, D - 0.2, L / 2 - SV], [-D + 0.2, L / 2 - SV, -S - 0.2, L / 2 - SV], [0, 0.6, 0, L / 2 - SV - 0.6],
    [-D, -0.5, -D, -3], [D, -0.5, D, -3], [-S, -0.5, -S, -3], [S, -0.5, S, -3],
    // 手前のベースラインが、コートの角より外へ続いている（柱などの縦の線をサイドラインと取り違えた）
    [-D - 0.3, 0, -D - 2.5, 0], [D + 0.3, 0, D + 2.5, 0]];
  function contrast(H, m, w, h, l) {
    const hit = function (x, y) { return (m[y * w + x] || m[(y - 1) * w + x] || m[(y + 1) * w + x] || m[y * w + x - 1] || m[y * w + x + 1]) ? 1 : 0; };
    const a = O.apply(H, l[0], l[1]), b = O.apply(H, l[2], l[3]);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!(len > 0) || len > 4 * w) return null;
    const nx = -(b[1] - a[1]) / len * 4, ny = (b[0] - a[0]) / len * 4, steps = Math.ceil(len);
    let on = 0, off = 0, n = 0;
    for (let k = 0; k <= steps; k++) {
      const p = O.apply(H, l[0] + (l[2] - l[0]) * k / steps, l[1] + (l[3] - l[1]) * k / steps);
      const x = Math.round(p[0]), y = Math.round(p[1]);
      if (!(x >= 5 && y >= 5 && x < w - 5 && y < h - 5)) continue;
      n++; on += hit(x, y); off += 0.5 * (hit(Math.round(x + nx), Math.round(y + ny)) + hit(Math.round(x - nx), Math.round(y - ny)));
    }
    return { c: n ? (on - off) / n : 0, n: n };
  }
  function lowScore(H, m, w, h) {
    let total = 0;
    for (let i = 0; i < NEARL.length; i++) {
      const r = contrast(H, m, w, h, NEARL[i]);
      // 手前のベースラインとサービスラインは、はっきり白線の上にあること
      if ((i === 0 || i === 5) && !(r && r.n >= 0.2 * w && r.c >= (i === 0 ? 0.3 : 0.15))) return 0;
      // センターライン（短く写る）は長さで割り引かない
      if (r && r.n >= 6) total += r.c * Math.min(1, r.n / ((i === 6 ? 0.02 : 0.08) * w)) * (i === 6 ? 2 : 1);
    }
    // ネットの白帯（中央 0.914 m、ポスト 1.07 m）。H の形から焦点距離 f = Bk、カメラの高さ k / f が分かるので、帯の写る行が決まる
    const yh = H[4], Zc = H[8], k = H[5] - yh * Zc, f = H[0];
    const net = function (X, Z) { const dd = L / 2 + Zc; return [(H[0] * X + H[1] * L / 2 + H[2]) / dd, yh + (k - f * Z) / dd]; };
    const tape = function (a, b) {
      let on = 0, n = 0;
      for (let q = 0; q <= 40; q++) {
        const t = q / 40, X = a + (b - a) * t, Z = 0.914 + 0.156 * Math.abs(X) / 6.4, p = net(X, Z), x = Math.round(p[0]), y = Math.round(p[1]);
        if (!(x >= 2 && y >= 2 && x < w - 2 && y < h - 2)) continue;
        n++; if (m[y * w + x] || m[(y - 1) * w + x] || m[(y + 1) * w + x]) on++;
      }
      return n >= 10 ? on / n : 0;
    };
    total += 2 * 0.5 * (tape(-6.4, 0) + tape(0, 6.4));
    for (let i = 0; i < NEG.length; i++) {
      const r = contrast(H, m, w, h, NEG[i]);
      if (r && r.n >= 4) total -= Math.max(0, r.c) * Math.min(1, r.n / 10);
    }
    return total / (NEARL.length + 3);
  }
  const FMIN = 0.3;
  function lowCourt(m, lines, w, h) {
    const YS = HL, XS = VL;
    const dev = function (l) { return Math.abs(l.theta - Math.PI / 2); };
    const dist = function (l, p) { return Math.abs(p[0] * Math.cos(l.theta) + p[1] * Math.sin(l.theta) - l.rho); };
    // 水平な線の行: 行ごとの白線画素（横に 3 画素以上続くもの）の数の山。ハフ変換だと近くの傾いた線とまとめられて行がずれる
    const cnt = new Float32Array(h);
    for (let y = 1; y < h - 1; y++) {
      let c = 0;
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if ((m[i] || m[i - w] || m[i + w]) && (m[i - 1] || m[i - 1 - w] || m[i - 1 + w]) && (m[i + 1] || m[i + 1 - w] || m[i + 1 + w])) c++;
      }
      cnt[y] = c;
    }
    const rows = [];
    for (let y = 3; y < h - 3; y++) {
      let peak = cnt[y] >= 0.15 * w;
      for (let d = -3; d <= 3 && peak; d++) if (d && (cnt[y + d] > cnt[y] || (cnt[y + d] === cnt[y] && d < 0))) peak = false;
      if (peak) rows.push({ y: y, c: cnt[y] });
    }
    rows.sort(function (a, b) { return b.c - a.c; });
    rows.length = Math.min(rows.length, 12);
    const slo = lines.filter(function (l) { return dev(l) >= 0.05; });
    const neg = slo.filter(function (l) { return l.theta < Math.PI / 2; }).slice(0, 10);
    const pos = slo.filter(function (l) { return l.theta > Math.PI / 2; }).slice(0, 10);
    const vps = [];
    neg.forEach(function (a) {
      pos.forEach(function (b) {
        const p = meet(a, b);
        if (!p || !(p[0] > 0.1 * w && p[0] < 0.9 * w && p[1] > 0 && p[1] < 0.75 * h)) return;
        if (vps.every(function (q) { return Math.hypot(q[0] - p[0], q[1] - p[1]) > 3; })) vps.push(p);
      });
    });
    let best = null;
    const thr = 1.5 + 0.004 * w;
    vps.forEach(function (vp) {
      const u0 = vp[0], yh = vp[1];
      const hs = rows.map(function (r) { return r.y; }).filter(function (y) { return y > yh + 2 && y < h; });
      // 消失点を通る線の (u - u0) / (v - yh)
      const ts = slo.filter(function (l) { return dist(l, vp) < thr; }).map(function (l) {
        const v = yh + 100; return ((l.rho - v * Math.sin(l.theta)) / Math.cos(l.theta) - u0) / 100;
      }).sort(function (a, b) { return a - b; });
      for (let a = 0; a < hs.length; a++) for (let b = 0; b < hs.length; b++) {
        if (hs[b] <= hs[a] + 2) continue;                     // b が手前（下）
        const p = hs[b] - yh, q = hs[a] - yh;
        for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) {   // 手前の線 YS[i]、奥の線 YS[j]
          const Zc = (q * YS[j] - p * YS[i]) / (p - q);
          if (!(Zc > 0.5 && Zc < 40)) continue;
          const k = p * (YS[i] + Zc);
          for (let c = 0; c < ts.length; c++) for (let d = c + 1; d < ts.length; d++) {
            for (let x1 = 0; x1 < 4; x1++) for (let x2 = x1 + 1; x2 < 4; x2++) {
              if (XS[x2] - XS[x1] < 2) continue;
              const B = (ts[d] - ts[c]) / (XS[x2] - XS[x1]), Xc = XS[x1] - ts[c] / B;
              if (!(B > 0) || Math.abs(Xc) > 30) continue;
              if (B * k * 2 * D / Zc < 0.25 * w) continue;          // 手前のベースラインのコート幅が画面の 1/4 以上
              const H = [B * k, u0, u0 * Zc - B * k * Xc, 0, yh, yh * Zc + k, 0, 1, Zc];
              // 焦点距離 f = Bk が iPhone のカメラらしい範囲（超広角〜標準: 画面の幅の FMIN〜1.2 倍）
              const f = B * k;
              if (!(f > FMIN * w && f < 1.2 * w)) continue;
              // ネットの中央が画面の中ほどにあり、手前のベースラインからネットまでが画面の高さの 5% 以上
              const pn = O.apply(H, 0, L / 2), pb = O.apply(H, 0, 0);
              if (!(pn[0] > 0.15 * w && pn[0] < 0.85 * w && pn[1] > 0.1 * h && pn[1] < 0.85 * h && pb[1] - pn[1] > 0.05 * h)) continue;
              // 手前のベースラインの真ん中が画面の端に来るのは、コートを半面横にずらした取り違え（ベースラインが字幕や人で隠れると起きる）。
              // 正しく見つかった動画では、真ん中はどれも画面の幅の 0.43〜0.60 にあった
              if (!(pb[0] > 0.2 * w && pb[0] < 0.8 * w)) continue;
              const sc = lowScore(H, m, w, h);
              if (!best || sc > best.score) best = { score: sc, H: H };
            }
          }
        }
      }
    });
    return best;
  }

  const MAX_HEIGHT = 30;   // m。公開試合 119 本は 0.3〜6.4 m、スコア表示をコートと取り違えた 1 本だけ 550 m
  function autoCourt(rgba, w, h) {
    const m = whiteMask(rgba, w, h);
    const lines = hough(m, w, h, 24);
    // 横向き（|傾き| < 約 20°）と、それ以外（サイドライン）
    const horiz = lines.filter(function (l) { return Math.abs(l.theta - Math.PI / 2) < 0.35; });
    // カメラが少し傾くと手前のサイドラインが 20° より寝るので、14° から先はサイドラインの候補にも入れる
    const side = lines.filter(function (l) { return Math.abs(l.theta - Math.PI / 2) >= 0.25; });
    let best = null;
    // ha: 奥の横線、hb: 手前の横線、sides: サイドラインの候補。点数は「コート全体」と「手前半分」の線の重なりの平均
    const tryPair = function (ha, hb, sides) {
      for (let c = 0; c < sides.length; c++) for (let d = 0; d < sides.length; d++) {
        if (c === d) continue;
        const pts = [meet(hb, sides[c]), meet(hb, sides[d]), meet(ha, sides[d]), meet(ha, sides[c])];
        if (pts.some(function (p) { return !p || Math.abs(p[0]) > 4 * w || Math.abs(p[1]) > 4 * h; })) continue;
        if (pts[0][0] >= pts[1][0] || pts[3][0] >= pts[2][0]) continue;     // c が左
        for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) {          // 横: 手前 HL[i]、奥 HL[j]
          for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) {      // 縦: 左 VL[p]、右 VL[q]
            if (VL[q] - VL[p] < 2) continue;
            const H = O.homography([[VL[p], HL[i]], [VL[q], HL[i]], [VL[q], HL[j]], [VL[p], HL[j]]], pts);
            if (!H) continue;
            // 写したコートが、画面の中でそれらしい大きさ・形か（点に潰れた解などを除く）
            const cq = O.CORNERS.map(function (cc) { return O.apply(H, cc[0], cc[1]); });
            const farW = cq[2][0] - cq[3][0], nearW = cq[1][0] - cq[0][0];
            if (!(farW > 0.15 * w && nearW >= farW && cq[3][1] > -0.1 * h && cq[2][1] > -0.1 * h)) continue;
            // 手前の 2 角は奥の 2 角より十分下、ベースラインはほぼ水平、サイドラインは奥へすぼまる
            if (Math.min(cq[0][1], cq[1][1]) - Math.max(cq[2][1], cq[3][1]) < 0.2 * h) continue;
            if (Math.abs(cq[0][1] - cq[1][1]) > 0.12 * h || Math.abs(cq[2][1] - cq[3][1]) > 0.08 * h) continue;
            if (!(cq[0][0] < cq[3][0] && cq[1][0] > cq[2][0])) continue;
            // カメラの高さがありえない「コート」は取り違え（スコア表示の枠など、奥へすぼまらない四角）
            if (!(O.cameraHeight(cq) <= MAX_HEIGHT)) continue;
            // 手前のベースラインが画面の中に写るはずなのに白線が無いなら、取り違え（手前のベースラインをサービスラインと見るなど）
            const nb = lineSupport(H, m, w, h, NEAR[0]);
            if (nb.n >= 10 && nb.on < 0.4 * nb.n) continue;
            const sc = 0.5 * score(H, m, w, h) + 0.5 * score(H, m, w, h, NEAR);
            if (!best || sc > best.score) best = { score: sc, H: H };
          }
        }
      }
    };
    for (let a = 0; a < horiz.length; a++) for (let b = 0; b < horiz.length; b++) {
      if (a === b) continue;
      const ha = horiz[a], hb = horiz[b];
      // a が画面の上（奥）
      if (ha.rho / Math.sin(ha.theta) >= hb.rho / Math.sin(hb.theta)) continue;
      tryPair(ha, hb, side);
    }
    // よく合わなければ: 奥の横線（サービスライン）が薄くて見つからないことがあるので、強い横線 2 本それぞれと平行な線を
    // その上に 3 画素ごとに置いて、奥の線の候補にする（強いサイドライン 8 本まで）
    if (!best || best.score < 0.6) {
      const sideTop = side.slice().sort(function (p, q) { return q.votes - p.votes; }).slice(0, 8);
      horiz.slice().sort(function (p, q) { return q.votes - p.votes; }).slice(0, 2).forEach(function (hb) {
        const y0 = hb.rho / Math.sin(hb.theta);
        for (let dy = Math.round(0.08 * h); dy < 0.6 * h && y0 - dy > 0; dy += 3) {
          tryPair({ theta: hb.theta, rho: hb.rho - dy * Math.sin(hb.theta) }, hb, sideTop);
        }
      });
    }
    // 見つからなければ、低い位置から撮ったコートとして探す（点数 0.25 以上で採用。点数は 0.5 を足して上の探し方とそろえる）
    // 低い位置からは線が細く汚れて薄く写るので、白線の差のしきい値を下げた画像で探す。上の探し方で 0.5 を少し超える
    // 取り違え（ネットの下端や手前のサービスラインを奥の線と見る）があるので、0.7 未満なら必ず試す。上の探し方の点数より 0.2 低い所までなら、低い位置からの方を採る
    if (!best || best.score < 0.7) {
      const m2 = whiteMask(rgba, w, h, 12);
      const lo = lowCourt(m2, hough(m2, w, h, 48), w, h);
      if (lo && lo.score >= 0.25 && (!best || best.score < 0.5 || lo.score > best.score - 0.2)) best = { score: 0.5 + lo.score, H: lo.H, low: true };
    }
    if (!best || best.score < 0.5) return best ? { score: best.score, corners: null } : null;
    const k = 1920 / w;
    const corners = O.CORNERS.map(function (c) { const p = O.apply(best.H, c[0], c[1]); return [p[0] * k, p[1] * k]; });
    // 低い位置かどうかは、見つけ方ではなくカメラの高さで決める（公開試合: 2.9 m 未満は、低い位置用の手順の方が 187 か所中 152 → 169 と良い）
    // 低い位置用の探し方で見つかっても、高さが 3.5 m 以上なら高い位置（公開試合 m06: 高さ 4.4 m で、高い位置用の手順なら 8 か所中 3 → 5）
    return { score: best.score, low: O.isLow(corners, best.low), corners: corners };
  }
  /*
   * コートの角・斜め後ろから撮ったコート。手前のベースラインもサイドラインも大きく傾き、片方のサイドラインが内側へ倒れて写るので、
   * autoCourt の「ベースラインはほぼ水平・サイドラインは両側からすぼまる」では見つからない。autoCourt がどの場面でも見つけられなかったときだけ使う。
   * 直線 2 本（横の線）× 2 本（縦の線）に図の線を当て、普通のカメラで撮れる形（焦点距離・左右の傾き・高さ・手前と奥）だけを残し、
   * 線ごとの「線の上 − 少しずらした所」の白線の割合で選ぶ
   */
  const FULL = MODEL.slice(0, 6).concat([MODEL[6], MODEL[7], [0, L / 2 - SV, 0, L / 2], [0, L / 2, 0, L / 2 + SV]]);
  function plausible(H, w, h) {
    // 主点を画面の中央、画素は正方形とする
    const cx = w / 2, cy = h / 2;
    const x1 = H[0] - cx * H[6], y1 = H[3] - cy * H[6], z1 = H[6], x2 = H[1] - cx * H[7], y2 = H[4] - cy * H[7], z2 = H[7];
    if (Math.abs(z1 * z2) < 1e-12) return null;
    const f2 = -(x1 * x2 + y1 * y2) / (z1 * z2);
    if (!(f2 > 0.16 * w * w && f2 < 2.6 * w * w)) return null;
    const n1 = (x1 * x1 + y1 * y1) / f2 + z1 * z1, n2 = (x2 * x2 + y2 * y2) / f2 + z2 * z2;
    if (!(Math.abs(Math.log(n1 / n2)) < 0.45)) return null;
    // 地平線の傾き（消失点 2 つを結ぶ線）
    const ax = x1 / z1, ay = y1 / z1, bx = x2 / z2, by = y2 / z2;
    if (Math.abs(ax - bx) < 1 || Math.abs((ay - by) / (ax - bx)) > 0.12) return null;
    // カメラの位置（コートの座標）: H = K [r1 r2 t]、C = -R^T t
    const f = Math.sqrt(f2), sc = 1 / Math.sqrt((n1 + n2) / 2);
    const r1 = [x1 / f * sc, y1 / f * sc, z1 * sc], r2 = [x2 / f * sc, y2 / f * sc, z2 * sc];
    const t = [(H[2] - cx * H[8]) / f * sc, (H[5] - cy * H[8]) / f * sc, H[8] * sc];
    const r3 = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
    const dot = function (a) { return -(a[0] * t[0] + a[1] * t[1] + a[2] * t[2]); };
    return { x: dot(r1), y: dot(r2), z: Math.abs(dot(r3)), up: r3[1] * (dot(r3) > 0 ? 1 : -1) };
  }
  // 影の中の白線も拾い（明るさの下限を下げ、周りとの比で見る）、木や柵のように細かい模様が密集した所を消す
  function shadeMask(rgba, w, h) {
    const Y = new Float32Array(w * h), m = new Uint8Array(w * h), I = new Int32Array((w + 1) * (h + 1));
    for (let i = 0; i < w * h; i++) Y[i] = Math.min(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
    for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
      const i = y * w + x, v = Y[i];
      if (v < 45) continue;
      const hx = Math.max(Y[i - 2], Y[i + 2]), vy = Math.max(Y[i - 2 * w], Y[i + 2 * w]), b = Math.min(hx, vy);
      if (v - b > Math.max(8, 0.13 * v)) m[i] = 1;
    }
    for (let y = 0; y < h; y++) for (let x = 0, r = 0; x < w; x++) { r += m[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + r; }
    const R = 7, out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!m[y * w + x]) continue;
      const x0 = Math.max(0, x - R), x1 = Math.min(w, x + R + 1), y0 = Math.max(0, y - R), y1 = Math.min(h, y + R + 1);
      const c = I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0];
      if (c < 0.27 * (x1 - x0) * (y1 - y0)) out[y * w + x] = 1;
    }
    return out;
  }
  function obliqueCourt(rgba, w, h, mask) {
    const m = mask || shadeMask(rgba, w, h), lines = hough(m, w, h, 26);
    // 短い線にも票が入るように、線どうしの向きは問わない（縦横の分け方は下の形の条件で決まる）
    let best = null;
    const N = lines.length, slope = function (l) { return Math.cos(l.theta) / (Math.sin(l.theta) || 1e-9); };
    const on = function (x, y) { x = Math.round(x); y = Math.round(y); return x >= 1 && y >= 1 && x < w - 1 && y < h - 1 ? (m[y * w + x] || m[y * w + x + 1] || m[y * w + x - 1] || m[(y + 1) * w + x] || m[(y - 1) * w + x] ? 1 : 0) : -1; };
    const PROBE = []; FULL.slice(0, 7).concat([FULL[8]]).forEach(function (l) { for (let k = 1; k < 8; k++) PROBE.push([l[0] + (l[2] - l[0]) * k / 8, l[1] + (l[3] - l[1]) * k / 8]); });
    const cand = [];
    for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) {                    // 横の線: a が手前、b が奥
      if (a === b || Math.abs(slope(lines[a])) > 0.9 || Math.abs(slope(lines[b])) > 0.9) continue;
      for (let c = 0; c < N; c++) for (let d = 0; d < N; d++) {                  // 縦の線: c が左、d が右
        if (c === d || c === a || c === b || d === a || d === b) continue;
        const p0 = meet(lines[a], lines[c]), p1 = meet(lines[a], lines[d]), p2 = meet(lines[b], lines[d]), p3 = meet(lines[b], lines[c]);
        if (!p0 || !p1 || !p2 || !p3) continue;
        const P = [p0, p1, p2, p3];
        if (P.some(function (p) { return Math.abs(p[0]) > 2.5 * w || Math.abs(p[1]) > 2.5 * h; })) continue;
        if (p0[0] >= p1[0] - 5 || p3[0] >= p2[0] - 5 || p0[1] <= p3[1] + 3 || p1[1] <= p2[1] + 3) continue;
        // 凸で同じ回り
        let ok = true;
        for (let k = 0; k < 4 && ok; k++) { const u = P[k], v = P[(k + 1) % 4], q = P[(k + 2) % 4]; ok = (v[0] - u[0]) * (q[1] - v[1]) - (v[1] - u[1]) * (q[0] - v[0]) < -20; }
        if (!ok) continue;
        const U = O.homography([[0, 0], [1, 0], [1, 1], [0, 1]], P);
        if (!U) continue;
        for (let i = 0; i < 3; i++) for (let j = i + 1; j < 4; j++) for (let p = 0; p < 3; p++) for (let q = p + 1; q < 4; q++) {
          if (VL[q] - VL[p] < 2) continue;
          const sx = 1 / (VL[q] - VL[p]), sy = 1 / (HL[j] - HL[i]), tx = -VL[p] * sx, ty = -HL[i] * sy;
          const H = [U[0] * sx, U[1] * sy, U[0] * tx + U[1] * ty + U[2], U[3] * sx, U[4] * sy, U[3] * tx + U[4] * ty + U[5], U[6] * sx, U[7] * sy, U[6] * tx + U[7] * ty + U[8]];
          const cam = plausible(H, w, h);
          // カメラは手前のベースラインの後ろ 0〜20 m、横は 20 m まで、高さ 0.7〜12 m
          if (!cam || !(cam.z > 0.7 && cam.z < 12 && cam.y < 1 && cam.y > -20 && Math.abs(cam.x) < 20)) continue;
          let hit = 0, n = 0;
          for (let k = 0; k < PROBE.length; k++) { const e = O.apply(H, PROBE[k][0], PROBE[k][1]), o = on(e[0], e[1]); if (o >= 0) { n++; hit += o; } }
          if (n < 24 || hit < 0.55 * n) continue;
          cand.push({ s: hit / n * Math.min(1, n / 40), H: H, cam: cam });
        }
      }
    }
    cand.sort(function (x, y) { return y.s - x.s; });
    cand.slice(0, 400).forEach(function (c) {
      const sc = obliqueScore(c.H, m, w, h);
      if (!best || sc > best.score) best = { score: sc, H: c.H, cam: c.cam };
    });
    if (!best) return null;
    const k = 1920 / w, corners = O.CORNERS.map(function (c) { const p = O.apply(best.H, c[0], c[1]); return [p[0] * k, p[1] * k]; });
    return { score: best.score, corners: best.score >= OBLIQUE_NEW ? corners : null, all: corners, cam: best.cam, low: O.isLow(corners, true), oblique: true };
  }
  // 見直しに使う点数（7 場面の中央値）。0.64 でピックルボールの線に引っかかった取り違えがあり、正しいものは 0.79 以上だった
  const OBLIQUE_MIN = 0.7, OBLIQUE_GAIN = 0.15;
  // コートがまったく見つかっていないときの合格点。初めて見る公開試合では 0.6 以上ならほぼ白線に重なり、0.55〜0.6 には怪しいものが混じった
  const OBLIQUE_NEW = 0.6;
  /*
   * 金網ごしに撮った動画: 網の目の間が細かい白い模様に見えて、柵の横棒などをコートと取り違える。
   * 暗くて細い網だけを埋める（色ごとに、半径 2 画素の最大 → 最小）。白線は明るいので残る
   */
  function closeMesh(d, w, h) {
    const R = 2, n = w * h, out = new Uint8ClampedArray(n * 4).fill(255);
    const a = new Uint8Array(n), b = new Uint8Array(n);
    const run = function (src, dst, max, dx, dy) {
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        let v = src[y * w + x];
        for (let k = -R; k <= R; k++) {
          const u = src[Math.min(h - 1, Math.max(0, y + k * dy)) * w + Math.min(w - 1, Math.max(0, x + k * dx))];
          if (max ? u > v : u < v) v = u;
        }
        dst[y * w + x] = v;
      }
    };
    for (let c = 0; c < 3; c++) {
      for (let i = 0; i < n; i++) a[i] = d[i * 4 + c];
      run(a, b, true, 1, 0); run(b, a, true, 0, 1); run(a, b, false, 1, 0); run(b, a, false, 0, 1);
      for (let i = 0; i < n; i++) out[i * 4 + c] = a[i];
    }
    return out;
  }
  // 網らしさ: 15 画素の升のうち、暗くて細いものが適度に入っている升の割合。公開試合などの 164 本で、金網ごしの 4 本は 0.70 以上、ほかは 0.57 以下
  const MESH = 0.65;
  function meshRatio(d, c, w, h) {
    const B = 15, low = function (q, p) { return Math.min(q[p], q[p + 1], q[p + 2]); };
    let k = 0, n = 0;
    for (let y = 0; y + B <= h; y += B) for (let x = 0; x + B <= w; x += B) {
      let q = 0;
      for (let j = 0; j < B; j++) for (let i = 0; i < B; i++) { const p = ((y + j) * w + x + i) * 4; if (low(c, p) - low(d, p) > 25) q++; }
      n++; if (q > 0.1 * B * B && q < 0.75 * B * B) k++;
    }
    return k / n;
  }
  /*
   * autoCourt の結果 best（無ければ null）を、同じ場面 frames（RGBA）で見直す。斜め用の探し方で見つけたコートが、
   * 場面の中央値で OBLIQUE_MIN 以上白線に合い、今のコートよりはっきり良いときだけ差し替える
   */
  function betterCourt(frames, w, h, best) {
    const mid = function (a) { a.sort(function (x, y) { return x - y; }); return a[a.length >> 1]; };
    const refine = function (c) {
      let v = fit(c);
      for (let st = 32; st >= 4; st /= 2) for (let go = true, n = 0; go && n < 12; n++) {
        go = false;
        for (let i = 0; i < 8; i++) for (let sg = -1; sg <= 1; sg += 2) {
          const t = c.map(function (p) { return p.slice(); });
          t[i >> 1][i & 1] += sg * st * (i & 1 ? 0.25 : 1);
          const u = fit(t);
          if (u > v + 1e-6) { c = t; v = u; go = true; }
        }
      }
      return { c: c, v: v };
    };
    let raw = frames.filter(function (d) { return d; });
    if (!raw.length) return best;
    const shut = raw.map(function (d) { return closeMesh(d, w, h); });
    const mesh = mid(raw.map(function (d, i) { return meshRatio(d, shut[i], w, h); })) >= MESH;
    if (mesh) raw = shut;
    const F = raw.map(function (d) { return mesh ? whiteMask(d, w, h, 12) : shadeMask(d, w, h); });
    const fit = function (corners) {
      const H = O.homography(O.CORNERS, corners.map(function (p) { return [p[0] * w / 1920, p[1] * w / 1920]; }));
      return H ? mid(F.map(function (m) { return obliqueScore(H, m, w, h); })) : 0;
    };
    if (mesh) {   // 網を埋めた絵で探し直し、白線により良く合う方を採る
      raw.forEach(function (d) {
        const r = autoCourt(d, w, h);
        if (r && r.corners) { r.fit = fit(r.corners); if (!best || !best.corners || r.fit > (best.fit === undefined ? fit(best.corners) : best.fit)) best = r; }
      });
    }
    // 低い位置用の探し方は「カメラが左右に傾いていない」と決めているので、4 隅を少しずつ動かして白線に合わせる。
    // ダブルスとシングルスのサイドラインの取り違えもあるので、左右それぞれ 1 本ずらした所からも始める
    if (mesh && best && best.corners) {
      const H0 = O.homography(O.CORNERS, best.corners), X = [D, S, 2 * D - S];
      let v = fit(best.corners);
      X.forEach(function (l) {
        X.forEach(function (r) {
          let c = [[-l, 0], [r, 0], [r, L], [-l, L]].map(function (p) { return O.apply(H0, p[0], p[1]); }), u = refine(c);
          if (u.v > v + 0.01) { v = u.v; best = Object.assign({}, best, { corners: u.c, low: O.isLow(u.c, best.low) }); }
        });
      });
    }
    const now = best && best.corners ? fit(best.corners) : 0;
    if (now > 1 - OBLIQUE_GAIN) return best;
    const min = best && best.corners ? OBLIQUE_MIN : OBLIQUE_NEW;
    let top = null;
    for (let i = 0; i < F.length; i++) {
      const r = obliqueCourt(null, w, h, F[i]);
      if (!r || r.score < min) continue;
      const s = fit(r.corners);
      if (!top || s > top.score) top = { score: s, corners: r.corners, low: O.isLow(r.corners, false), oblique: true };
    }
    if (top && top.score >= min && top.score >= now + OBLIQUE_GAIN) return top;
    // 金網ごしは網の目を線と間違えやすい。白線に合っていないコートは使わない（正しい 4 本は 0.76 以上、間違いは 0.35）
    return mesh && now < OBLIQUE_NEW ? null : best;
  }
  function obliqueScore(H, m, w, h) {
    let total = 0, wt = 0;
    for (let i = 0; i < NEARL.length; i++) {
      const r = contrast(H, m, w, h, NEARL[i]), g = Math.min(1, (r ? r.n : 0) / (0.12 * w));
      if ((i === 0 || i === 5) && !(r && r.n >= 0.12 * w && r.c >= 0.25)) return 0;
      if (!r || r.n < 6) continue;
      total += r.c * g; wt += g;
    }
    if (wt < 4) return 0;
    for (let i = 0; i < NEG.length; i++) {
      const r = contrast(H, m, w, h, NEG[i]);
      if (r && r.n >= 4) total -= Math.max(0, r.c) * Math.min(1, r.n / 10) * 0.7;
    }
    return total / wt;
  }

  const LOWCAM = 2.7;
  O.isLow = function (corners, lowSearch) { return O.cameraHeight(corners) < (lowSearch ? 3.5 : LOWCAM); };
  // カメラの高さ（m）: 手前のベースラインから地平線（サイドラインの交点）までの画素数 ÷ ベースラインの 1 m の画素数。4 隅は 手前左・手前右・奥右・奥左
  O.cameraHeight = function (c) {
    const s1 = (c[3][1] - c[0][1]) / (c[3][0] - c[0][0]), s2 = (c[2][1] - c[1][1]) / (c[2][0] - c[1][0]);
    const x = (c[1][1] - c[0][1] + s1 * c[0][0] - s2 * c[1][0]) / (s1 - s2), y = c[0][1] + s1 * (x - c[0][0]);
    const h = ((c[0][1] + c[1][1]) / 2 - y) / (Math.hypot(c[1][0] - c[0][0], c[1][1] - c[0][1]) / (2 * D));
    return h > 0 ? h : Infinity;
  };

  O.autoCourt = autoCourt;
  O.obliqueCourt = obliqueCourt;
  O.betterCourt = betterCourt;
  O.closeMesh = closeMesh;
  O.shadeMask = shadeMask; O.whiteMask = whiteMask; O.hough = hough; O.meet = meet;   // cut/courtview.js で使う
})(typeof self !== 'undefined' ? self : this);
