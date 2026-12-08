/*
 * ゴルフの球筋（ショットトレーサー）: 打球の前後のフレームから、ティーの球と飛んでいく球を追う。
 * フレームは表示の向き（縦動画なら縦）の「白さ」の画像で渡す（{ t: 秒, gray: Uint8Array, w, h }）。
 * 白さ = 画素の R・G・B のいちばん小さい値（whiteness）。白い球は大きく、明るい黄緑のマットや芝は小さくなるので、
 * 普通の明るさ（白黒）では見分けにくい球とマットがはっきり分かれる。
 * ブラウザでは動画を再生しながら 1 コマずつ渡し、Node のテストでは ffmpeg で取り出した画像を渡す。
 *
 *  1. ティーの球: 打つ 0.3 秒前にあって 0.35 秒後に消えた、明るく丸い小さな点
 *  2. 打ち出し: ティーから同じ向きに遠ざかっていく明るい点（ブレた白い筋）が 3 コマ続いたところ
 *  3. 追跡: 速度から次の位置を予測し、少し前のコマとの差（球だけが新しく明るくなった所）で探す。
 *     球が遠ざかると数画素まで小さくなるので、予測の近くだけを見る
 */
(function (root) {
  'use strict';

  const BEFORE = 0.3, AFTER = 0.35;     // ティーの球を探す: 打球の何秒前と何秒後を比べるか
  const BG_LAG = 0.13;                  // 追跡で背景として使うコマ（何秒前）
  const MAX_FLIGHT = 4.0;               // 打球から何秒まで追うか
  const MISS_LIMIT = 4;                 // 何コマ続けて見失ったら終わりにするか

  // 長方形の中で mask が 1 の画素のかたまり（4 近傍）を集める
  function blobs(mask, w, x0, y0, x1, y1) {
    const seen = new Uint8Array((x1 - x0) * (y1 - y0)), out = [], stack = [];
    const W = x1 - x0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const k = (y - y0) * W + (x - x0);
        if (seen[k] || !mask(x, y)) continue;
        let area = 0, sx = 0, sy = 0, minX = x, maxX = x, minY = y, maxY = y;
        seen[k] = 1; stack.push(x, y);
        while (stack.length) {
          const py = stack.pop(), px = stack.pop();
          area++; sx += px; sy += py;
          if (px < minX) minX = px; if (px > maxX) maxX = px; if (py < minY) minY = py; if (py > maxY) maxY = py;
          const nb = [px - 1, py, px + 1, py, px, py - 1, px, py + 1];
          for (let n = 0; n < 8; n += 2) {
            const qx = nb[n], qy = nb[n + 1];
            if (qx < x0 || qx >= x1 || qy < y0 || qy >= y1) continue;
            const q = (qy - y0) * W + (qx - x0);
            if (seen[q] || !mask(qx, qy)) continue;
            seen[q] = 1; stack.push(qx, qy);
          }
        }
        out.push({ x: sx / area, y: sy / area, area: area, bw: maxX - minX + 1, bh: maxY - minY + 1,
          border: minX === 0 || minY === 0 || maxX === w - 1 });
      }
    }
    return out;
  }

  /* ティーの球の候補: 打つ前にあって打った後に消えた、明るく丸い点（よさそうな順）。
     白い靴なども同じように見えるので、本当の球は打ち出しが見つかるかで決める */
  function findTee(before, after) {
    const w = before.w, h = before.h, B = before.gray, A = after.gray;
    const s = Math.max(w, h) / 1920;
    const rMin = 2.5 * s, rMax = 45 * s;
    const mask = function (x, y) { const i = y * w + x; return B[i] > 140 && B[i] - A[i] > 35; };
    const out = [];
    for (const b of blobs(mask, w, 0, 0, w, h)) {
      const r = Math.sqrt(b.area / Math.PI);
      if (r < rMin || r > rMax || b.border) continue;
      const aspect = Math.max(b.bw, b.bh) / Math.min(b.bw, b.bh), fill = b.area / (b.bw * b.bh);
      if (aspect > 1.8 || fill < 0.45) continue;
      let score = fill / aspect * Math.sqrt(b.area);
      if (b.y < h * 0.35) score *= 0.3;   // 球は地面にあるので、画面の上の方は疑わしい
      out.push({ x: b.x, y: b.y, r: r, score: score });
    }
    return out.sort(function (p, q) { return q.score - p.score; }).slice(0, 6);
  }

  // 背景との差が大きい小さな点（球の候補）
  function candidates(f, bg, x0, y0, x1, y1, thr, minBright, maxArea) {
    const w = f.w, G = f.gray, Bg = bg.gray, scale = bg.w / f.w;
    const bgAt = scale === 1 ? function (i) { return Bg[i]; }
      : function (i, x, y) { return Bg[Math.floor(y * scale) * bg.w + Math.floor(x * scale)]; };
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(f.w, Math.ceil(x1)); y1 = Math.min(f.h, Math.ceil(y1));
    if (x1 <= x0 || y1 <= y0) return [];
    const mask = function (x, y) { const i = y * w + x; return G[i] > minBright && G[i] - bgAt(i, x, y) > thr; };
    return blobs(mask, w, x0, y0, x1, y1).filter(function (b) { return b.area <= maxArea; });
  }

  const angle = function (ax, ay, bx, by) {
    const d = Math.atan2(ay, ax) - Math.atan2(by, bx);
    return Math.abs(Math.atan2(Math.sin(d), Math.cos(d)));
  };

  /* 打ち出し直後の 3 コマ: ティーから同じ向きに遠ざかり、上へ上がっていく点の並び */
  function findLaunch(frames, tee, after, impactT) {
    const cands = frames.map(function (f, k) {
      const span = tee.y;   // ティーより上の全体
      // 背景: 打球 0.35 秒後のコマ。ただしそのコマにも飛んでいる球が写っているので、時刻が近いコマは少し前のコマを使う
      let bg = after;
      if (after.t - f.t < 0.1) for (let j = k; j >= 0; j--) if (frames[j].t <= f.t - BG_LAG) { bg = frames[j]; break; }
      return candidates(f, bg, tee.x - span * 1.2 - 6 * tee.r, 0, tee.x + span * 1.2 + 6 * tee.r, tee.y - tee.r, 30, 120, Math.pow(tee.r * 4, 2))
        .filter(function (c) {
          const up = tee.y - c.y;
          return up > 1.5 * tee.r && Math.abs(c.x - tee.x) <= up * 1.2 + 6 * tee.r;
        });
    });
    // 条件に合う 3 点の並びを集め、その先のコマでも滑らかに飛び続けた長さで選ぶ。
    // 球は十数コマ同じ調子で飛び続けるが、手やクラブはフィニッシュで止まったり向きを変えたりする
    const chains = [];
    for (let a = 0; a + 2 < frames.length && frames[a].t < impactT + 0.15; a++) {
      if (frames[a].t < impactT - 0.012) continue;   // 打つ前（ダウンスイングのクラブ）は球ではない
      for (const c1 of cands[a]) {
        const d1 = Math.hypot(c1.x - tee.x, c1.y - tee.y), dx1 = c1.x - tee.x, dy1 = c1.y - tee.y;
        for (const c2 of cands[a + 1]) {
          const d2 = Math.hypot(c2.x - tee.x, c2.y - tee.y);
          if (d2 <= d1 + tee.r * 0.5 || angle(c2.x - tee.x, c2.y - tee.y, dx1, dy1) > 0.3) continue;
          // 球は遠ざかるほど画面上の動きが小さくなる（横から撮っても一定）ので、1 コマの移動はティーからの距離を超えない。
          // スイング中のクラブ（シャフト）はティーの近くを一瞬で大きく動くので、ここで除ける
          if (Math.hypot(c2.x - c1.x, c2.y - c1.y) > d1 * 1.2 + tee.r) continue;
          const v1 = (d2 - d1) / (frames[a + 1].t - frames[a].t);
          for (const c3 of cands[a + 2]) {
            const d3 = Math.hypot(c3.x - tee.x, c3.y - tee.y);
            if (d3 <= d2 || angle(c3.x - c2.x, c3.y - c2.y, c2.x - c1.x, c2.y - c1.y) > 0.45) continue;
            const v2 = (d3 - d2) / (frames[a + 2].t - frames[a + 1].t);
            if (v2 < v1 * 0.4 || v2 > v1 * 1.6) continue;
            // 3 点を逆向きに延ばした線がティーを通る（ティーから飛び出した球）
            const ux = c3.x - c1.x, uy = c3.y - c1.y, len = Math.hypot(ux, uy);
            const tx = tee.x - c1.x, ty = tee.y - c1.y;
            if (len < 1 || (tx * ux + ty * uy) >= 0) continue;
            if (Math.abs(tx * uy - ty * ux) / len > Math.max(3 * tee.r, 0.08 * d1)) continue;
            const pts = [[frames[a].t, c1.x, c1.y], [frames[a + 1].t, c2.x, c2.y], [frames[a + 2].t, c3.x, c3.y]];
            const ext = extend(pts, a + 3);
            chains.push({ at: a, pts: ext, len: ext.length - 3 });
          }
        }
      }
    }
    // 3 点の並びを、その先のコマへ延ばす（延ばした点を含めて返す）
    function extend(pts, k) {
      let misses = 0, p = pts.slice();
      for (; k < frames.length && misses <= 2; k++) {
        const q1 = p[p.length - 1], v = velocity(p), sx = v[0], sy = v[1];   // 直近 4 点の速度（1 点のずれに強い）
        const dt = frames[k].t - q1[0], step = Math.hypot(sx, sy) * dt;
        const px = q1[1] + sx * dt, py = q1[2] + sy * dt, R = Math.max(1.5 * tee.r, 0.6 * step);
        let best = null;
        for (const c of cands[k]) {
          const e = Math.hypot(c.x - px, c.y - py);
          if (e > R) continue;
          const mx = c.x - q1[1], my = c.y - q1[2], m = Math.hypot(mx, my);
          if (m < 0.15 * step || m > 1.5 * step + tee.r || angle(mx, my, sx, sy) > 0.5) continue;
          if (!best || e < best.e) best = { e: e, c: c };
        }
        if (!best) { misses++; continue; }
        misses = 0;
        p.push([frames[k].t, best.c.x, best.c.y]);
      }
      return p;
    }
    if (!chains.length) return null;
    // 長く続いた並び → 遠くまで動いた並び（球はティーから大きく離れていく。手や腕は短い） → 早く始まった並び
    const travel = function (c) { const p = c.pts, q = p[p.length - 1]; return Math.hypot(q[1] - p[0][1], q[2] - p[0][2]); };
    chains.sort(function (x, y) { return y.len - x.len || travel(y) - travel(x) || x.at - y.at; });
    const out = chains[0].pts.slice();
    out.chains = chains;   // 調べる用
    return out;
  }

  // 最近の数点を直線で当てはめた速度（画素/秒）
  function velocity(track) {
    const pts = track.slice(-4), n = pts.length;
    if (n < 2) return [0, 0];
    let st = 0, sx = 0, sy = 0, stt = 0, stx = 0, sty = 0;
    pts.forEach(function (p) { st += p[0]; sx += p[1]; sy += p[2]; stt += p[0] * p[0]; stx += p[0] * p[1]; sty += p[0] * p[2]; });
    const den = n * stt - st * st;
    return den === 0 ? [0, 0] : [(n * stx - st * sx) / den, (n * sty - st * sy) / den];
  }

  /*
   * 打球の時刻（音で検出）と、その前後のフレームを順に受け取って球を追う。
   *   const tr = GolfTrace.create(impactT); frames.forEach(tr.push); tr.result()
   * result: { tee: {x, y, r} | null, track: [[t, x, y], ...]（ティー → 見えなくなるまで）, w, h }
   */
  function create(impactT) {
    let before = null, after = null, tee = null, w = 0, h = 0, done = false, failed = null, miss = 0;
    const early = [], ring = [], track = [];
    const fail = function (why) { failed = why; done = true; };

    function bgFor(t) {
      // BG_LAG 秒以上前のうち一番新しいコマ（球が今の位置にまだ来ていない背景）
      for (let k = ring.length - 1; k >= 0; k--) if (ring[k].t <= t - BG_LAG) return ring[k];
      return ring.length ? ring[0] : null;
    }
    function step(f) {
      if (!track.length) return;
      const last = track[track.length - 1], v = velocity(track.slice(1));   // ティーの点は速度に入れない（打ち出しで大きく跳ぶ）
      const dt = f.t - last[0], px = last[1] + v[0] * dt, py = last[2] + v[1] * dt;
      const speed = Math.hypot(v[0], v[1]) * Math.max(dt, 1 / 60);
      const r = Math.max(8 * w / 1080, 2.5 * speed * Math.min(2, Math.max(1, miss + 1)));
      if (px < -r || py < -r || px > w + r || py > h + r) return fail(null);
      const bg = bgFor(f.t);
      if (!bg) return;
      // 球は滑らかに飛ぶ: 急に向きを変えたり速くなったりする点（クラブ・手・体）は採らない
      const cs = candidates(f, bg, px - r, py - r, px + r, py + r, 18, 60, 400 * Math.pow(w / 1080, 2)).filter(function (q) {
        const mx = q.x - last[1], my = q.y - last[2], m = Math.hypot(mx, my);
        if (speed < 4 * w / 1080) return m < 12 * w / 1080;
        return m < 2.2 * speed + 4 && angle(mx, my, v[0], v[1]) < 0.6;
      });
      if (!cs.length) { if (++miss >= MISS_LIMIT) done = true; return; }
      let c = cs[0];
      cs.forEach(function (q) { if (Math.hypot(q.x - px, q.y - py) < Math.hypot(c.x - px, c.y - py)) c = q; });
      miss = 0;
      track.push([f.t, c.x, c.y]);
    }

    return {
      push: function (f) {
        if (done) return;
        w = f.w; h = f.h;
        if (f.t <= impactT - BEFORE) { before = f; return; }
        if (f.t < impactT - 0.02) return;
        if (!tee) {
          // 打球からティーの球が消えたと分かるまでのコマを取っておく
          if (f.t < impactT + AFTER) { early.push(f); return; }
          after = f;
          if (!before) return fail('打つ前の映像が足りません');
          const tees = findTee(before, after);
          if (!tees.length) return fail('ティーの球が見つかりません');
          // 球らしい順に試して、打ち出しが見つかった最初の候補をティーの球とする
          let launch = null;
          for (const c of tees) {
            launch = findLaunch(early, c, after, impactT);
            if (launch) { tee = c; break; }
          }
          if (!launch) return fail('打ち出した球が見つかりません');
          // 打ち出しの並びは、取っておいたコマの中で延ばしてある。その先のコマから追う
          track.push([Math.min(impactT, launch[0][0] - 1 / 120), tee.x, tee.y]);
          launch.forEach(function (p) { track.push(p); });
          const lastT = launch[launch.length - 1][0];
          early.forEach(function (e) { ring.push(e); });
          for (const e of early) { if (e.t > lastT) { step(e); if (done) break; } }
          early.length = 0;
        }
        if (done) return;
        if (f.t > impactT + MAX_FLIGHT) { done = true; return; }
        step(f);
        ring.push(f);
        while (ring.length > 30) ring.shift();
      },
      wantsMore: function () { return !done; },
      result: function () {
        return { tee: tee, track: tee && track.length > 4 ? smooth(track) : [], w: w, h: h, failed: failed };
      },
    };
  }

  // 描く線を滑らかにする（1 コマごとの位置のぶれを隣と平均する。ティーと最後の点はそのまま）
  function smooth(track) {
    let p = track.map(function (q) { return q.slice(); });
    for (let pass = 0; pass < 2; pass++) {
      const q = p.map(function (x) { return x.slice(); });
      for (let k = 2; k < p.length - 1; k++) {
        q[k][1] = 0.25 * p[k - 1][1] + 0.5 * p[k][1] + 0.25 * p[k + 1][1];
        q[k][2] = 0.25 * p[k - 1][2] + 0.5 * p[k][2] + 0.25 * p[k + 1][2];
      }
      p = q;
    }
    return p;
  }

  /*
   * 球筋を描く。track は表示の向きの画素、sx・sy はキャンバスへの倍率。t までの部分を、光る線で描く
   */
  function draw(ctx, track, t, sx, sy, opts) {
    const pts = track.filter(function (p) { return p[0] <= t + 1e-3; });
    if (pts.length < 2) return;
    const lw = (opts && opts.width) || Math.max(3, 6 * sx);
    ctx.save();
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const path = function () {
      ctx.beginPath();
      ctx.moveTo(pts[0][1] * sx, pts[0][2] * sy);
      for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k][1] * sx, pts[k][2] * sy);
    };
    path(); ctx.strokeStyle = 'rgba(255, 90, 30, 0.35)'; ctx.lineWidth = lw * 2.6; ctx.stroke();
    path(); ctx.strokeStyle = 'rgba(255, 120, 40, 0.95)'; ctx.lineWidth = lw; ctx.stroke();
    path(); ctx.strokeStyle = 'rgba(255, 240, 200, 0.95)'; ctx.lineWidth = lw * 0.35; ctx.stroke();
    ctx.restore();
  }

  /* RGBA（canvas の getImageData）から白さの画像を作る */
  function whiteness(rgba, w, h, out) {
    const g = out || new Uint8Array(w * h);
    for (let i = 0, j = 0; j < g.length; i += 4, j++) {
      const r = rgba[i], gg = rgba[i + 1], b = rgba[i + 2];
      g[j] = r < gg ? (r < b ? r : b) : (gg < b ? gg : b);
    }
    return g;
  }

  const GolfTrace = { create: create, findTee: findTee, draw: draw, whiteness: whiteness, _findLaunch: findLaunch, _candidates: candidates };
  if (typeof module !== 'undefined' && module.exports) module.exports = GolfTrace;
  else root.GolfTrace = GolfTrace;
})(typeof self !== 'undefined' ? self : this);
