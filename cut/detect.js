/*
 * 打球音の検出と、ゴルフのスイング／テニスのラリーの切り出し区間の計算。
 * golf-swing-app/swing.py・tennis.py と同じ方法・同じ初期値。
 */
(function (root) {
  'use strict';

  const SR = 22050; // 解析用のサンプルレート
  const HOP = 110; // 包絡線のフレーム間隔 (約5ms)
  const HOP_SEC = HOP / SR;

  // ---- 音量の包絡線 ----

  function createAccumulator(durationSec) {
    const n = Math.ceil(durationSec / HOP_SEC) + 2;
    return { sum: new Float64Array(n), count: new Uint16Array(n) };
  }

  /* 動画の startSample サンプル目から始まる PCM を加える。打球音は鋭い広帯域の衝撃音なので、
     差分をとって風切り音や話し声などの低域成分を抑える。先頭 skip サンプルは捨てる。 */
  function accumulate(acc, pcm, startSample, skip) {
    const n = acc.sum.length;
    for (let k = Math.max(1, skip || 0); k < pcm.length; k++) {
      const f = Math.floor((startSample + k) / HOP);
      if (f < 0) continue;
      if (f >= n) break;
      const d = pcm[k] - pcm[k - 1];
      acc.sum[f] += d * d;
      acc.count[f]++;
    }
  }

  function envelope(acc) {
    const n = acc.sum.length;
    const env = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      env[i] = 10 * Math.log10((acc.count[i] ? acc.sum[i] / acc.count[i] : 0) + 1e-10);
    }
    return env;
  }

  // numpy.percentile と同じ線形補間（sorted は昇順）
  function percentileSorted(sorted, q) {
    if (!sorted.length) return 0;
    const pos = (sorted.length - 1) * q / 100;
    const lo = Math.floor(pos), hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }
  function percentile(values, q) {
    return percentileSorted(Float64Array.from(values).sort(), q);
  }

  /* 長い動画でも速いよう、間引いた点で中央値を求めて線形補間する */
  function movingMedian(x, size) {
    const step = Math.max(1, size >> 3), half = size >> 1, n = x.length;
    const centers = [], values = [];
    for (let c = 0; c < n; c += step) {
      centers.push(c);
      values.push(percentileSorted(x.slice(Math.max(0, c - half), Math.min(n, c + half + 1)).sort(), 50));
    }
    const out = new Float32Array(n);
    let k = 0;
    for (let i = 0; i < n; i++) {
      while (k + 1 < centers.length && centers[k + 1] <= i) k++;
      if (k + 1 >= centers.length) { out[i] = values[k]; continue; }
      const r = (i - centers[k]) / (centers[k + 1] - centers[k]);
      out[i] = values[k] + (values[k + 1] - values[k]) * r;
    }
    return out;
  }

  /* 設定に関係なく使える値を先に計算しておく（設定を変えたときの再計算を一瞬にするため） */
  function prepare(env) {
    const n = env.length;
    const background = movingMedian(env, Math.floor(2.0 / HOP_SEC));
    const prominence = new Float32Array(n), attack = new Float32Array(n);
    const af = Math.max(1, Math.floor(0.015 / HOP_SEC));
    for (let i = 0; i < n; i++) {
      prominence[i] = env[i] - background[i];
      attack[i] = env[i] - env[i >= af ? i - af : 0];
    }
    const top = percentileSorted(Float32Array.from(env).sort(), 99.9);
    return { env: env, prominence: prominence, attack: attack, top: top, duration: n * HOP_SEC };
  }

  function frameToSec(i) { return Math.round((i + 0.5) * HOP_SEC * 1000) / 1000; }

  /* 打球音の時刻 (秒) と強さ (背景からの dB) */
  function detectHits(prep, sensitivity, minGapSec) {
    const s = Math.min(10, Math.max(1, Math.round(sensitivity)));
    const promDb = 30 - 1.8 * s; // 感度 5 で 21dB
    const attackDb = 18 - 1.0 * s; // 感度 5 で 13dB
    // 遠くのコートや打席の小さな音は無視する
    const floor = prep.top - (40 - 2 * s);
    const minGap = Math.max(1, Math.floor(minGapSec / HOP_SEC));
    const env = prep.env, prom = prep.prominence, att = prep.attack;

    const times = [], strengths = [];
    let groupLast = -Infinity, peak = -1;
    const flush = function () {
      if (peak >= 0) { times.push(frameToSec(peak)); strengths.push(Math.round(prom[peak] * 10) / 10); }
    };
    for (let i = 0; i < env.length; i++) {
      if (!(prom[i] > promDb && att[i] > attackDb && env[i] > floor)) continue;
      if (i - groupLast >= minGap) { flush(); peak = i; } else if (env[i] > env[peak]) peak = i;
      groupLast = i;
    }
    flush();
    return { times: times, strengths: strengths };
  }

  function fmt(sec) {
    sec = Math.max(0, Math.floor(sec));
    const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
    const p = function (x) { return (x < 10 ? '0' : '') + x; };
    return h ? h + ':' + p(m) + ':' + p(s) : m + ':' + p(s);
  }

  // ---- ゴルフ ----

  const GOLF = { preSec: 3, postSec: 2, sensitivity: 5, minIntervalSec: 5 };

  /* ゴルフの打球: 打球音を大きい順に選び、選んだ打球の前後 minIntervalSec 以内の音は除く。
     （近い音を順につなぐと、スイングの間の小さな音（振り抜き・隣の打席）で何回分もが 1 回にまとまってしまう）
     golf-swing-app/swing.py の detect_impacts と同じ */
  function golfImpacts(prep, st) {
    const h = detectHits(prep, st.sensitivity, 0.3);
    const order = h.times.map(function (t, i) { return i; }).sort(function (a, b) { return h.strengths[b] - h.strengths[a] || a - b; });
    const picked = [];
    order.forEach(function (i) {
      if (picked.every(function (j) { return Math.abs(h.times[i] - h.times[j]) >= st.minIntervalSec; })) picked.push(i);
    });
    return picked.map(function (i) { return h.times[i]; }).sort(function (a, b) { return a - b; });
  }

  function golfClips(prep, st) {
    const impacts = golfImpacts(prep, st);
    const clips = [];
    impacts.forEach(function (t, i) {
      const start = Math.max(0, t - st.preSec), end = Math.min(prep.duration, t + st.postSec);
      if (end - start < 0.2) return;
      const last = clips[clips.length - 1];
      if (last && start <= last.end) { last.end = Math.max(last.end, end); last.last = i; }
      else clips.push({ start: start, end: end, first: i, last: i, at: t });
    });
    clips.forEach(function (c) {
      c.label = c.first === c.last ? 'スイング ' + (c.first + 1) : 'スイング ' + (c.first + 1) + '〜' + (c.last + 1);
      c.detail = '打球 ' + fmt(c.at);
    });
    return { clips: clips, count: impacts.length, unit: 'スイング', hitCount: impacts.length };
  }

  // ---- テニス ----
  // ポイントはサーブから始まる（golf-swing-app/tennis.py と同じ組み立て方）
  // 1. 間隔の短い打球を1つのラリーにまとめる（ラリー中は 1〜3 秒、ポイント間は 20〜25 秒）
  // 2. サーブ前のボールつき（1 秒未満のリズムで続く、サーブより小さい音）を除き、最初の打球をサーブとする
  // 3. フォルト（サーブ1打だけ）のすぐ後にセカンドサーブが続けば同じポイント。1st と 2nd は同じ選手が同じ場所から
  //    打つので音の大きさがほぼ同じ。セカンドサーブより明らかに小さい音（ボールつき・隣のコートの打球）はフォルトではない
  // 4. 各サーブのトス（約 1.5 秒前）から最後の打球の少し後までを残す

  const JOIN_GAP_SEC = 6.0;  // ラリー内の間（打球を拾えなかったとき）はこれ以下。ポイントの間はダブルスでもこれより長い
  const TENNIS = {
    preSec: 1.5, postSec: 3.0, sensitivity: 7, maxShotGapSec: 5, minHits: 2, keepServeOnly: true,
    secondServeGapSec: 12, mergeGapSec: 3,
  };
  const HIT_MIN_GAP_SEC = 0.3; // これより近い打球音は同じ1打（反響など）
  const QUIET_HIT_DB = 12; // ラリーの典型的な打球より、これ以上小さい音は前後から除く
  const BOUNCE_GAP_SEC = 1.0; // サーブ前のボールつきの間隔
  const BOUNCE_QUIETER_DB = 3; // ボールつきはサーブよりこれ以上小さい
  const MAX_FAULT_HITS = 2; // フォルトの打球数（サーブ＋相手が打ち返した1打まで）
  // フォルトとみなす音の大きさの差（1st − 2nd、元の音量 dB）。実際の試合動画で、本当のフォルトは -1.0〜+2.3dB、
  // サーブ直前のボールつきや隣のコートの打球を誤ってフォルトとした例は -3.3〜-9.4dB だった
  const FAULT_QUIETER_DB = 3.0; // 1st がこれより小さければフォルトではない（ボールつき・隣のコートの音）
  const QUIET_POINT_DB = 3.5; // 2 打以上あっても、どれも大きな打球よりこれ以上小さければポイントではない（ポイント間の返球・隣のコート・物音）
  const FAULT_LOUDER_DB = 7.0; // 1st がこれより大きければ、後ろはセカンドサーブではない（物音など）。セカンドは軽く打つので 1st より小さく聞こえる
  // ポイントの合間にカメラの近くでボールを拾う音・足音・ボールつきが 1〜2 秒おきに続くと、前のラリーと次のサーブが
  // つながってしまう（実際の試合動画で、ポイント間が 12 秒しかない場面）。大きな打球（手前の選手の打球）が
  // これだけの間なく、小さな音だけが続いたあとの大きな打球は、新しいポイントのサーブ（またはリターン）とする
  const LOUD_BELOW_TOP_DB = 6.0; // 大きな打球: 動画内の打球の上位 10% の音量から、これ以内
  const SERVE_PAUSE_SEC = 9.0; // ラリー中、手前の選手は 2〜4 秒ごとに打つ（弱い打球が続いても 8 秒未満だった）
  const PRE_SERVE_SEC = 1.6; // 新しいポイントの大きな打球の直前、これ以内の小さな音は奥の選手のサーブとして残す
  const RALLY_TAIL_SEC = 2.5; // 最後の大きな打球のあと、これ以内の小さな音は前のポイントの続き（奥の選手の最後の打球）

  function trimQuiet(g) {
    const ref = percentile(g.map(function (h) { return h.s; }), 75);
    while (g.length > 1 && g[0].s < ref - QUIET_HIT_DB) g = g.slice(1);
    while (g.length > 1 && g[g.length - 1].s < ref - QUIET_HIT_DB) g = g.slice(0, -1);
    return g;
  }

  /* サーブ前のボールつきを除き、そこで区切る（フォルト後にボールをついてセカンドサーブを打つ場合も分かれる） */
  // ボールつきは小さな音なので、大きな打球（loud 以上）が混じっていればボールつきではない（サーブ・バウンド・リターンも 1 秒未満で続く）
  function splitAtServes(g, loud) {
    const out = [];
    let start = 0, i = 0;
    while (i < g.length) {
      let j = i;
      while (j + 1 < g.length && g[j + 1].t - g[j].t < BOUNCE_GAP_SEC) j++;
      let loudest = -Infinity, loudestLv = -Infinity;
      for (let k = i; k <= j; k++) { loudest = Math.max(loudest, g[k].s); loudestLv = Math.max(loudestLv, g[k].lv); }
      if (j > i && j + 1 < g.length && loudest < g[j + 1].s - BOUNCE_QUIETER_DB && (loud == null || loudestLv < loud)) {
        if (i > start) out.push(g.slice(start, i));
        start = i = j + 1;
      } else {
        i = j + 1;
      }
    }
    out.push(g.slice(start));
    return out.filter(function (x) { return x.length; });
  }

  /* 小さな音だけが SERVE_PAUSE_SEC 以上続いたあとの大きな打球で区切る。間の小さな音（ボール拾い・足音）は除く */
  function splitAtPauses(g, loud) {
    const out = [];
    let cur = [], lastLoud = null;
    g.forEach(function (h) {
      if (h.lv >= loud) {
        const since = h.t - (lastLoud !== null ? lastLoud : cur.length ? cur[0].t : h.t);
        if (cur.length && since >= SERVE_PAUSE_SEC) {
          const prev = lastLoud;
          const tail = cur.filter(function (x) { return prev !== null && x.t - prev <= RALLY_TAIL_SEC; });
          if (tail.length) out.push(tail);
          cur = cur.filter(function (x) { return h.t - x.t <= PRE_SERVE_SEC; });
        }
        lastLoud = h.t;
      }
      cur.push(h);
    });
    out.push(cur);
    return out.filter(function (x) { return x.length; });
  }

  /* levels は各打球の元の音量 (dB)、strengths は背景からの差 */
  function findPoints(times, strengths, st, levels) {
    levels = levels || strengths;
    let groups = [];
    times.forEach(function (t, i) {
      const g = groups[groups.length - 1], h = { t: t, s: strengths[i], lv: levels[i] };
      if (g && t - g[g.length - 1].t <= st.maxShotGapSec) g.push(h);
      else groups.push([h]);
    });
    const loud = levels.length ? percentile(levels, 90) - LOUD_BELOW_TOP_DB : 0;
    groups = [].concat.apply([], groups.map(function (g) { return splitAtPauses(g, loud); }));
    groups = [].concat.apply([], groups.map(function (g) { return splitAtServes(g, loud); })).map(trimQuiet);

    const multi = groups.filter(function (g) { return g.length >= Math.max(2, st.minHits); });
    // サーブだけの打球は、他のラリーの1打目（サーブ）並みに大きい音かで物音と区別する（奥側のサーブも拾えるよう小さめを基準に）
    const serveLevel = multi.length ? percentile(multi.map(function (g) { return g[0].s; }), 20) - 3 : null;
    const isServe = function (g) { return serveLevel !== null && g[0].s >= serveLevel; };
    const part = function (g, fault) { return { start: g[0].t, end: g[g.length - 1].t, hits: g.length, fault: fault }; };

    const points = [];
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i], next = groups[i + 1];
      const beforeServe = next && g.length <= MAX_FAULT_HITS && next[0].t - g[g.length - 1].t <= st.secondServeGapSec;
      const diff = beforeServe ? g[0].lv - next[0].lv : 0;
      // サーブの直前の小さな音（ボールつき・隣のコートの打球）。ポイントには入れない
      let loudest = -Infinity;
      g.forEach(function (h) { loudest = Math.max(loudest, h.lv); });
      if (beforeServe && loudest < loud && loudest - next[0].lv < -FAULT_QUIETER_DB) continue;
      if (beforeServe && isServe(g) && diff <= FAULT_LOUDER_DB) {
        const first = part(g, true), second = part(next, false);
        points.push({ start: first.start, end: second.end, hits: first.hits + second.hits, parts: [first, second] });
        i++;
        continue;
      }
      if (g.length >= 2 && loudest < loud - QUIET_POINT_DB) continue;
      if (g.length >= st.minHits || (g.length === 1 && st.keepServeOnly && isServe(g))) {
        const p = part(g, false);
        points.push({ start: p.start, end: p.end, hits: p.hits, parts: [p] });
      }
    }
    return joinPoints(points);
  }

  /* 打球の間が 5 秒を少し超えただけで分かれたラリー（ロブ・奥の打球を拾えなかった）を 1 つのポイントに戻す。
     フォルト→セカンドサーブのポイントはそのまま */
  function joinPoints(points) {
    const out = [];
    points.forEach(function (p) {
      const q = out[out.length - 1];
      if (q && p.parts.length === 1 && p.start - q.end <= JOIN_GAP_SEC) {
        const last = q.parts[q.parts.length - 1];
        q.end = last.end = p.end; q.hits += p.hits; last.hits += p.hits;
      } else if (q && p.hits === 1 && p.start - q.end < 8) {
        // ポイントが終わって 8 秒以内の 1 打だけ（ボールを返す音など）。次のサーブには早すぎる
      } else out.push(p);
    });
    return out;
  }

  /* 小さな打球音（感度 +3 で拾える音: 奥の選手の打球、ネットに出た手前の選手の軽い打球）でポイントを補う。
     低い位置から撮ると奥の打球が小さく、ラリーの最後の数打を落としてポイントの途中で切れていた（自分の試合動画 8 分・14 ポイントで 4 本）
     1. フォルトとしたサーブのあとに小さな音が続いて 3 打以上のラリーになっていれば、フォルトではなく 1 つのポイント（次は別のポイント）
     2. 最後の打球のあと、小さな音が WEAK_GAP_SEC 以内の間で続く間はラリーの続き（次のポイントの 1.5 秒前まで） */
  const WEAK_GAP_SEC = 4.0;
  function extendWithWeakHits(points, weak) {
    const chainEnd = function (t, limit) {
      let last = t;
      for (let i = 0; i < weak.length; i++) {
        const w = weak[i];
        if (w <= last) continue;
        if (w - last > WEAK_GAP_SEC || w >= limit) break;
        last = w;
      }
      return last;
    };
    const out = [];
    points.forEach(function (p) {
      if (p.parts.length === 2 && p.parts[0].fault) {
        const f = p.parts[0], sec = p.parts[1];
        const e = chainEnd(f.end, sec.start - 1.5);
        const n = weak.filter(function (w) { return w >= f.start - 0.05 && w <= e + 0.05; }).length;
        if (n >= 3 && sec.start - e > JOIN_GAP_SEC) {
          const a = { start: f.start, end: f.end, hits: f.hits, fault: false };
          out.push({ start: a.start, end: a.end, hits: a.hits, parts: [a] });
          out.push({ start: sec.start, end: sec.end, hits: sec.hits, parts: [sec] });
          return;
        }
        // 小さな打球音がフォルトから次の打球まで切れずに続いていれば、フォルトではなく 1 つのラリー（大きな音を取りこぼしただけ）
        if (n >= 3 && sec.start - e <= WEAK_GAP_SEC) {
          const a = { start: f.start, end: sec.end, hits: f.hits + sec.hits, fault: false };
          out.push({ start: a.start, end: a.end, hits: a.hits, parts: [a] });
          return;
        }
      }
      out.push(p);
    });
    out.forEach(function (p, i) {
      const next = out[i + 1], limit = next ? next.start - 1.5 : Infinity, last = p.parts[p.parts.length - 1];
      const e = chainEnd(p.end, limit);
      if (e > p.end) { last.end = p.end = e; }
    });
    return out;
  }

  /* 低い位置から撮った動画: ポイントの頭の 1〜2 打のあと FAULT_GAP_SEC 以上あいて次の打球があれば、頭はフォルトのサーブとして外し、
     セカンドサーブから始める。間に小さな打球音もないときだけ（ラリー中は返球の音を取りこぼして 5 秒以上あくことがある）。自分たちの試合 25 ポイントで、ぴったり 13 → 16 本
     終わりのボールつき（0.5 秒ほどの間隔で 4 回以上）も、ポイントのあとの片付けなので外す
     終わりの余白: 最後の打球のあと 2 秒まで（高い所からは 3 秒。2.5 秒だとボール拾いが入る。4 本 46 ポイントで終わりの中央値 +1.2 → +0.7 秒）。最後に間をあけた 1 打（ボールを返す音）も外す
     （34 ポイント: ぴったり 23 → 25 本、終わりが 3 秒以上長いもの 6 → 3 本、途中で切れるものは 0 のまま） */
  const FAULT_GAP_SEC = 4.5, DRIBBLE_GAP_SEC = 0.55, LONE_GAP_SEC = 3.5, LOW_POST_SEC = 2.0, FAR_SERVE_STRENGTH = 16;
  function dropFaultServes(points, times, weak) {
    const G = FAULT_GAP_SEC;
    // 間に小さな打球音もない（＝ラリーが続いていない）ときだけ
    const quiet = function (a, b) { return !weak.some(function (w) { return w > a + 0.3 && w < b - 0.3; }); };
    const quietN = function (a, b) { return weak.filter(function (w) { return w > a + 0.3 && w < b - 0.3; }).length < 3; }; // 間に小さな音が 3 つ以上あればラリーは続いている
    return points.map(function (p) {
      let parts = p.parts;
      const a = { start: p.start, end: p.end, hits: p.hits }, hs = times.filter(function (t) { return t >= a.start - 0.05 && t <= a.end + 0.05; });
      for (let k = 1; k <= 2 && k < hs.length; k++) {
        if (hs[k] - hs[k - 1] >= G && quiet(hs[k - 1], hs[k])) { parts = [{ start: hs[k], end: a.end, hits: Math.max(1, a.hits - k), fault: false }]; break; }
      }
      {
        // 終わりのボールつき（0.5 秒以下の間隔で 4 回以上続く音）は、ポイントのあとの片付け（3 回だとネット際の速いボレーの打ち合いを切った）
        const q0 = parts[parts.length - 1], ws = weak.filter(function (t) { return t >= q0.start - 0.05 && t <= q0.end + 0.05; });
        let j = ws.length - 1; while (j > 0 && ws[j] - ws[j - 1] <= DRIBBLE_GAP_SEC) j--;
        if (ws.length - j >= 4 && j > 0 && ws[j] - ws[j - 1] >= 1.2) { const e = ws[j - 1]; parts = parts.slice(0, -1).concat([Object.assign({}, q0, { end: e })]); }
      }
      {
        // 終わりの、3.5 秒以上あけてぽつんと 1 打は、ポイントのあとにボールを相手へ返した音なので外す
        const q1 = parts[parts.length - 1], hl = times.filter(function (t) { return t >= q1.start - 0.05 && t <= q1.end + 0.05; }), n = hl.length;
        if (n >= 3 && hl[n - 1] - hl[n - 2] >= LONE_GAP_SEC && quietN(hl[n - 2], hl[n - 1])) parts = parts.slice(0, -1).concat([Object.assign({}, q1, { end: hl[n - 2], hits: Math.max(1, q1.hits - 1) })]);
      }
      if (parts === p.parts) return p;
      return { start: parts[0].start, end: parts[parts.length - 1].end, hits: parts.reduce(function (n, q) { return n + q.hits; }, 0), parts: parts };
    });
  }

  /* 映像と組み合わせる（低い位置から撮った動画）: 区間の終わりの方の打球音のうち、その時刻に映像がほとんど動いていない
     （その区間の中の動きの中央値の 2 割未満）ものはラリーの音ではない（ポイント後にボールを返す・拾う音、隣のコートの音）とみなし、
     最後の「動きのある打球音」の post 秒後で終える。motion: {steps, tot}（cut/play.js の 1 秒ごとの画面全体の動き）
     自分たちの試合 34 ポイント: 終わりが 2 秒以上長いもの 11 → 6 本、ぴったり 25 → 26 本、途中で切れるものは 0 のまま */
  const MOTION_QUIET = 0.2;
  function trimByMotion(clips, weak, motion, dur, post) {
    const st = motion.steps, tot = motion.tot;
    if (!st || !tot || st.length !== tot.length || !st.length) return;
    const at = function (t) { let i = 0, j = st.length - 1; while (i < j) { const m = (i + j) >> 1; if (st[m] < t) i = m + 1; else j = m; } return i; };
    clips.forEach(function (c, k) {
      const core = [];
      for (let i = at(c.start + 1.5); i < st.length && st[i] <= c.end - 2.5; i++) core.push(tot[i]);
      if (core.length < 2) return;
      core.sort(function (a, b) { return a - b; });
      const lim = MOTION_QUIET * core[core.length >> 1];
      // 打球の時刻 t の動き: t 以降で最初の時刻と次の時刻（1 秒前の画像との差なので、打った直後の動きが入る）の大きい方
      const mw = function (t) { const i = at(t); return Math.max(tot[i] || 0, i + 1 < tot.length && st[i + 1] <= t + 1 ? tot[i + 1] : 0); };
      const ws = weak.filter(function (t) { return t >= c.start + 1 && t <= c.end - 1; });
      let j = ws.length - 1;
      while (j > 0 && mw(ws[j]) < lim) j--;
      if (j < 0) return;
      const e = Math.min(dur, ws[j] + post);
      if (e < c.end && e > c.start + 1) c.end = e;
    });
  }

  /* 始まりも映像と組み合わせる: 最初の打球の前 3 秒以内に、映像が止まった状態（動画全体の動きの中央値の 8 割未満）から動き出していて、
     その動き出しに重なる打球音があれば、それがサーブ（音の判定ではサーブ前のボールつきとして落としていた）。そこから始める
     （34 ポイント: ぴったり 26 → 27 本） */
  const START_BACK_SEC = 3, START_MOTION = 0.8;
  // 奥の選手のサーブは音が小さく、最初の大きな打球より前に落ちる。最初の打球の 1.2〜3.5 秒前に
  // はっきりした小さな打球音（強さ 16 以上）があり、その 1 秒前に音がなければ（ボールつきではない）、
  // そこまで 2 打までさかのぼって始める
  function startByFarServe(clips, times, weak, pre) {
    const w = weak.times.filter(function (t, i) { return weak.strengths[i] >= FAR_SERVE_STRENGTH; });
    clips.forEach(function (c, k) {
      const prev = k ? clips[k - 1].end : -Infinity;
      const first = times.find(function (t) { return t >= c.start - 0.01 && t <= c.end; });
      if (first === undefined) return;
      let cur = first;
      for (let step = 0; step < 2; step++) {
        const cand = w.filter(function (t) { return t < cur - 1.2 && t >= cur - 3.5 && t > prev + 1; });
        if (!cand.length) break;
        const t = cand[cand.length - 1];
        if (weak.times.some(function (u) { return u < t && u > t - 1; })) break;
        cur = t;
      }
      const s = Math.max(prev, cur - Math.min(pre, 1.5));
      if (cur < first && s < c.start) { c.start = s; c.at = cur; }
    });
  }

  // 区間の頭 3 秒以上、映像のモデルがポイントではないと見ていて（0.05 未満）、そのあとはっきりポイントと
  // 見ている（0.3 以上）なら、頭はサーブ前の歩き・ボールつきかフォルト。映像が上がる 2.5 秒前より後の
  // 最初の打球から始める（映像は 1 秒遅れ）
  function startByVideo(clips, times, motion, pre) {
    clips.forEach(function (c) {
      let mx = 0, rise = null;
      motion.steps.forEach(function (t, i) {
        if (t < c.start || t > c.end + 1) return;
        mx = Math.max(mx, motion.p[i]);
        if (rise === null && motion.p[i] >= 0.05) rise = t;
      });
      if (mx < 0.3 || rise === null || rise - c.start < 3) return;
      const h = times.filter(function (t) { return t >= rise - 2.5 && t < c.end; });
      if (!h.length) return;
      const s = h[0] - Math.min(pre, 1.5);
      if (s > c.start) { c.start = s; c.at = h[0]; }
    });
  }

  const LONE_VIDEO_P = 0.03, LONE_LOUD = 25;
  const END_VIDEO_PEAK = 0.5, END_VIDEO_LOW = 0.15, END_VIDEO_HOLD_SEC = 3, END_RALLY_GAP_SEC = 3;
  // ポイントのあと、ボールを拾いに行く間の音（拾うときに打つ・つく音）で区間が延びるのを止める。
  // 区間の中で映像の判定がはっきりポイントと見たあと、3 秒以上ずっとポイントではないと見ている所の音は使わない（強い打球が 3 秒以内に続いていればラリー中なので切らない）
  function endByVideo(clips, times, weak, motion, post) {
    clips.forEach(function (c) {
      let mx = 0, lastHi = null;
      motion.steps.forEach(function (t, i) {
        if (t < c.start || t > c.end) return;
        mx = Math.max(mx, motion.p[i]);
        if (motion.p[i] >= END_VIDEO_LOW) lastHi = t;
      });
      if (mx < END_VIDEO_PEAK || lastHi === null) return;
      const cut = lastHi + END_VIDEO_HOLD_SEC;
      if (cut >= c.end - post) return;
      // 切る所に、強い打球が続く（打ち合いのリズムがある）ならラリーは続いている
      const after = times.filter(function (t) { return t > cut && t <= c.end; });
      for (let i = 1; i < after.length; i++) if (after[i] - after[i - 1] < END_RALLY_GAP_SEC) return;
      const all = times.concat(weak || []).filter(function (t) { return t >= c.at && t <= cut; });
      if (!all.length) return;
      const e = Math.max.apply(null, all) + post;
      if (e < c.end) c.end = e;
    });
  }

  function startByMotion(clips, times, motion, pre) {
    const st = motion.steps, tot = motion.tot;
    if (!st || !tot || st.length !== tot.length || st.length < 3) return;
    const sorted = tot.slice().sort(function (a, b) { return a - b; }), lim = START_MOTION * sorted[sorted.length >> 1];
    clips.forEach(function (c, k) {
      const h0 = c.at, prevEnd = k ? clips[k - 1].end : -Infinity;
      let i = -1;
      for (let j = 0; j < st.length && st[j] <= Math.floor(h0); j++) i = j;
      if (i < 1 || st[i] < h0 - START_BACK_SEC) return;
      if (tot[i] < lim && (i + 1 >= tot.length || tot[i + 1] < lim)) return;
      while (i > 0 && st[i] > h0 - START_BACK_SEC && tot[i - 1] >= lim) i--;
      const rise = st[i] - 1;
      if (rise >= h0 - 0.6) return;
      const pool = times.filter(function (t) { return t >= rise - 0.5 && t < h0 - 0.4 && t > prevEnd + 1; });
      if (!pool.length) return;
      const ns = Math.max(prevEnd, pool[0] - pre);
      if (ns < c.start) c.start = ns;
    });
  }

  function tennisClips(prep, st) {
    const hits = detectHits(prep, st.sensitivity, HIT_MIN_GAP_SEC);
    // 打球の時刻から包絡線のフレームに戻して、元の音量を読む
    const levels = hits.times.map(function (t) {
      return prep.env[Math.min(prep.env.length - 1, Math.round(t / HOP_SEC - 0.5))];
    });
    let points = findPoints(hits.times, hits.strengths, st, levels);
    // 低い位置から撮った動画だけ（高い所からの公開の試合動画では、隣のコートの音でラリーが伸びすぎる: 音だけの正解 28 → 14 / 74）
    const weakRes = st.weakHits ? detectHits(prep, Math.min(10, st.sensitivity + 3), HIT_MIN_GAP_SEC) : null;
    const weak = weakRes ? weakRes.times : null;
    if (st.weakHits) points = dropFaultServes(extendWithWeakHits(points, weak), hits.times, weak);
    const clips = [];
    points.forEach(function (p, pi) {
      p.parts.forEach(function (part, ki) {
        const start = Math.max(0, part.start - st.preSec), end = Math.min(prep.duration, part.end + (st.weakHits ? Math.min(st.postSec, LOW_POST_SEC) : st.postSec));
        const last = clips[clips.length - 1];
        const samePoint = last && last.members[last.members.length - 1][0] === pi;
        if (last && samePoint && start - last.end < st.mergeGapSec) {
          last.end = Math.max(last.end, end);
          last.members.push([pi, ki]);
        } else {
          // 別のポイントはつなげない。前後の余白が重なるときは、前の最後の打球と次の最初の打球の真ん中で分ける
          let s0 = start;
          if (last && s0 < last.end) {
            const cut = (last.lastHit + part.start) / 2;
            last.end = Math.min(last.end, cut);
            s0 = Math.max(s0, cut);
          }
          clips.push({ start: s0, end: end, at: part.start, members: [[pi, ki]] });
        }
        clips[clips.length - 1].lastHit = part.end;
      });
    });
    if (st.weakHits && st.motion) {
      trimByMotion(clips, weak, st.motion, prep.duration, Math.min(st.postSec, LOW_POST_SEC));
      startByMotion(clips, hits.times, st.motion, st.preSec);
      if (st.motion.p) startByVideo(clips, hits.times, st.motion, st.preSec);
      if (st.motion.p) endByVideo(clips, hits.times, weak, st.motion, Math.min(st.postSec, LOW_POST_SEC));
    }
    if (st.weakHits) startByFarServe(clips, hits.times, weakRes, st.preSec);
    clips.forEach(function (c) {
      const first = c.members[0], last = c.members[c.members.length - 1];
      const p = points[first[0]];
      // この区間に入っている打球の数（画面の「打数」・ラリーの長さに使う）
      c.hits = c.members.reduce(function (n, m) { return n + points[m[0]].parts[m[1]].hits; }, 0);
      if (first[0] !== last[0]) {
        c.label = 'ポイント ' + (first[0] + 1) + '〜' + (last[0] + 1);
        c.detail = 'ポイントの間が短いためつなげています';
      } else if (c.members.length === 1 && p.parts.length > 1) {
        const part = p.parts[first[1]];
        c.label = 'ポイント ' + (first[0] + 1) + (part.fault ? '・1st サーブ（フォルト）' : '・セカンドサーブ');
        c.detail = part.hits + ' 打';
      } else {
        c.label = 'ポイント ' + (first[0] + 1);
        c.detail = p.hits + ' 打' + (p.parts.length > 1 ? '（フォルト→セカンドサーブ）' : p.hits === 1 ? '（サーブのみ）' : '');
      }
    });
    // 打球が 1 回だけで、映像の判定が最初から最後までポイントではないと見ている区間は外す（誰もいないコートで隣のコートの音、
    // ポイントの間に歩きながらボールをつく音）。大きな音の 1 打はサーブのことがあるので残す
    const kept = st.weakHits && st.motion && st.motion.p ? clips.filter(function (c) {
      if (c.hits !== 1) return true;
      let mx = 0, loud = 0;
      st.motion.steps.forEach(function (t, i) { if (t >= c.start && t <= c.end) mx = Math.max(mx, st.motion.p[i]); });
      hits.times.forEach(function (t, i) { if (t >= c.start && t <= c.end) loud = Math.max(loud, hits.strengths[i]); });
      return mx >= LONE_VIDEO_P || loud >= LONE_LOUD;
    }) : clips;
    return { clips: kept, count: points.length, unit: 'ポイント', points: points, hitCount: hits.times.length };
  }

  // ---- 練習動画: サーブ集・ストローク集 ----
  // ポイントの組み立て（tennisClips と同じ: ボールつきを除いた各ラリーの最初の打球がサーブ、フォルトも 1 本のサーブ）を使う。
  // サーブ: トスから打った後まで。ストローク: ラリーの途中（サーブ以外）の打球のうち音の大きい（＝カメラに近い、手前の人の）打球
  // ranges（映像でのポイント判定 cut/play.js の区間。始まりはサーブの約 2 秒前）があればそれを使う。
  // 公開の試合 11 本でサーブ（フォルト含む）の 7 割を拾い、拾ったものの 8 割が本物（音だけだと約 5 割・4 割）
  function tennisShots(prep, st, kind, ranges) {
    const hits = detectHits(prep, st.sensitivity, HIT_MIN_GAP_SEC).times;
    const lv = hits.map(function (t) { return prep.env[Math.min(prep.env.length - 1, Math.round(t / HOP_SEC - 0.5))]; });
    const loud = hits.length ? percentile(lv, 90) - 6 : 0;
    const parts = [];
    if (ranges && ranges.length) ranges.forEach(function (r) {
      let i = 0; while (i < hits.length && hits[i] < r.start) i++;
      if (i < hits.length && hits[i] <= r.start + 3) parts.push({ start: hits[i], end: r.end });
    });
    else tennisClips(prep, st).points.forEach(function (p) { p.parts.forEach(function (q) { parts.push(q); }); });
    const pick = [];
    parts.forEach(function (q) {
      if (kind === 'serves') { pick.push(q.start); return; }
      hits.forEach(function (t, i) { if (t > q.start + 0.2 && t <= q.end + 1e-3 && lv[i] >= loud) pick.push(t); });
    });
    return kind === 'serves' ? shotClips(pick, 2.5, 1.5, 'サーブ', prep.duration, hits.length) : shotClips(pick, 1.2, 0.9, 'ストローク', prep.duration, hits.length);
  }
  // 打球の時刻から 1 本ずつの区間を作る（重なるものはつなぐ）
  function shotClips(times, pre, post, name, dur, hitCount) {
    const clips = [];
    times.slice().sort(function (x, y) { return x - y; }).forEach(function (t) {
      const start = Math.max(0, t - pre), end = Math.min(dur, t + post);
      const last = clips[clips.length - 1];
      if (last && start < last.end) { last.end = end; last.n++; return; }
      clips.push({ start: start, end: end, at: t, n: 1 });
    });
    clips.forEach(function (c, i) { c.label = name + ' ' + (i + 1); c.detail = (c.n > 1 ? c.n + ' 打・' : '') + '打球 ' + fmt(c.at); });
    return { clips: clips, count: clips.length, unit: name, hitCount: hitCount };
  }

  // サーブ集: 切り出したポイント（1st サーブのフォルトも含む）の始まりと、手前の選手が腕を上げた所（arms）から集める。
  // arms はネット際のスマッシュや汗をふく動きも拾うので、足がベースラインの近くか後ろのものだけ足す。コートが分からなければ全部。
  // 打つ時刻は、腕を上げた終わりの 0.2 秒後 → 最初の打球音 → 始まりの 1.5 秒後 の順に決める
  const SERVE_FOOT = 0.12;   // ベースラインより手前に入ってよい幅（コートの画面での縦の長さに対する割合）
  function serveShots(points, hits, weak, arms, court, dur) {
    const A = (arms || []).slice();
    const first = function (L, c) { return L.filter(function (t) { return t >= c.start && t <= c.start + 4; })[0]; };
    const T = points.map(function (c) {
      const a = A.filter(function (a) { return a[0] >= c.start - 1 && a[0] <= c.start + 4; })[0];
      if (a) return a[1] + 0.2;
      const t = first(hits, c), w = t === undefined ? first(weak || [], c) : t;
      return w === undefined ? c.start + 1.5 : w;
    });
    const base = function (x) {   // 手前のベースラインの、横の位置 x での高さ
      const l = court[0], r = court[1];
      return l[1] + (r[1] - l[1]) * Math.min(1, Math.max(0, (x - l[0]) / ((r[0] - l[0]) || 1)));
    };
    A.forEach(function (a) {
      if (!a[2] || T.some(function (t) { return Math.abs(t - a[1] - 0.2) < 3; })) return;
      if (court && a[4] !== undefined && a[4] < base(a[3]) - SERVE_FOOT * (Math.max(court[0][1], court[1][1]) - Math.min(court[2][1], court[3][1]))) return;
      T.push(a[1] + 0.2);
    });
    return shotClips(T, 2.5, 1.5, 'サーブ', dur, hits.length);
  }

  // 低い位置から撮った動画: 手前の選手のサーブ（手首が頭より上・その前は足が止まっている。iPhone の体の向き検出で見つける）で区間を直す。
  //  ・区間の始まりの前後 3 秒にサーブがあれば、始まりをサーブの 1 秒前にする
  //  ・どの区間にも入っていないサーブの後に打球音が 3 回以上続けば（間が 4 秒以内）、サーブの 1 秒前から最後の打球音の 2 秒後までを足す
  // 自分たちの試合 4 本と知らない会場 1 本（53 ポイント）で、正しく切れた数 42 → 44・取りこぼし 4 → 1・余分 7 → 9
  // ボールつき（手前の選手が立ったままボールをつく・持って歩く）の音を区間から外す。
  // wsp: 1 秒に fps 回の、手前の選手の手首の速さ（体の高さ/コマ、-1 は不明）。ServeScan.swift が出す。
  // 音の小さな打球が 0.5〜1.6 秒おきに 3 回以上続き、どれも打球の前後 0.5 秒で手首がほとんど動いていなければボールつき。
  // ボールつきだけの区間は外し、区間の終わりがボールつきなら、その前の最後の打球で終える
  function tapTimes(weak, wsp, fps, th) {
    th = th || 0.12;
    const sp = function (t) {
      const i = Math.round(t * fps); let m = -1, n = 0;
      for (let j = Math.max(1, i - 4); j <= Math.min(wsp.length - 1, i + 4); j++) if (wsp[j] >= 0) { n++; if (wsp[j] > m) m = wsp[j]; }
      return n >= 3 ? m : null;
    };
    const F = weak.map(sp), out = [];
    let i = 0;
    while (i < weak.length) {
      let j = i;
      while (j < weak.length && F[j] !== null && F[j] < th && (j === i || (weak[j] - weak[j - 1] >= 0.5 && weak[j] - weak[j - 1] <= 1.6))) j++;
      if (j - i >= 3) for (let k = i; k < j; k++) out.push(weak[k]);
      i = Math.max(j, i + 1);
    }
    return out;
  }
  function dropTaps(clips, weak, wsp, fps, th) {
    if (!wsp || !wsp.length || !clips) return clips;
    const taps = tapTimes(weak, wsp, fps || 8, th);
    if (!taps.length) return clips;
    const isTap = function (t) { return taps.some(function (x) { return Math.abs(x - t) < 0.05; }); };
    const out = [];
    clips.forEach(function (c) {
      const inC = weak.filter(function (t) { return t >= c.start && t <= c.end; });
      const real = inC.filter(function (t) { return !isTap(t); });
      if (inC.length - real.length >= 3 && real.length <= 1) return; // ボールつきだけ
      const last = real.length ? real[real.length - 1] : null;
      const tail = inC.filter(function (t) { return last !== null && t > last && isTap(t); });
      if (tail.length && c.end > last + LOW_POST_SEC) c = Object.assign({}, c, { end: last + LOW_POST_SEC });
      out.push(c);
    });
    return out;
  }
  function withServes(clips, serves, hits, weak) {
    if (!serves || !serves.length) return clips;
    const C = clips.slice();
    serves.forEach(function (s, k) {
      const nx = k + 1 < serves.length ? serves[k + 1] : Infinity;
      const c = C.find(function (c) { return s >= c.start - 3 && s <= c.start + 3; });
      if (c) { c.start = Math.max(0, s - 1); c.serve = s; return; }
      const inside = C.find(function (c) { return s > c.start && s < c.end; });
      if (inside) {
        // 区間の途中にサーブ: 前に打球が 1〜2 回しかなければ、前は 1st サーブのフォルト。セカンドサーブから始める
        // （ラリーの途中のスマッシュなどは、前に 3 回以上打っているので動かさない）
        // 小さな音（奥の選手の打球）も数える。サーブ直前 3 秒はボールつきなので数えない。フォルトから次のサーブまでは
        // 歩いて戻ってボールをつくので 7 秒以上かかる（サーブ＆ボレーの高いボレーを 2 本目のサーブと間違えないため）
        const before = (weak || hits).filter(function (t) { return t >= inside.start && t < s - 3; }).length;
        if (before <= 2 && s - inside.start > 7) { inside.start = Math.max(0, s - 1); inside.serve = s; inside.hits = Math.max(1, (inside.hits || 0) - before); }
        return;
      }
      let e = s, n = 0;
      for (let i = 0; i < hits.length; i++) {
        const t = hits[i];
        if (t < s - 0.3) continue;
        if (t >= nx - 0.5 || t - e > 4) break;
        e = t; n++;
      }
      if (n < 3) return;
      // たどった打球が次の区間まで続いていたら同じラリー。別々に足すと、同じ場面が 2 回流れる
      const same = C.filter(function (c) { return c.start > s && c.start < e; }).sort(function (a, b) { return a.start - b.start; })[0];
      if (same) {
        same.hits = hits.filter(function (t) { return t >= s - 0.3 && t <= Math.max(same.end, e + 2); }).length;
        same.start = Math.max(0, s - 1); same.end = Math.max(same.end, e + 2); same.serve = s;
      } else C.push({ start: Math.max(0, s - 1), end: e + 2, hits: n, serve: s, fromServe: true });
    });
    C.sort(function (a, b) { return a.start - b.start; });
    return C;
  }

  // 飛んでいるボールの軌跡（FlyScan.c。[始まり, 終わり, 点の数, [x, y, …]]、x・y は画面の幅・高さに対する割合）から、
  // 自分のコートの上を飛んだものだけを残す。court は 4 隅（手前左・手前右・奥右・奥左、割合）
  const FLY_MIN = 7;             // 点の数（1 秒 30 コマで 0.2 秒以上）
  function courtFlights(fly, court) {
    return (fly || []).filter(function (f) {
      const p = f[3], n = p.length / 2;
      if (f[2] < FLY_MIN || Math.hypot((p[2 * n - 2] - p[0]) * 16 / 9, p[2 * n - 1] - p[1]) < 0.055) return false;
      if (!court) return true;
      const nl = court[0], nr = court[1], fr = court[2], fl = court[3];
      let k = 0;
      for (let i = 0; i < n; i++) {
        const y = Math.min(Math.max(p[2 * i + 1], fl[1]), nl[1]), u = (y - fl[1]) / (nl[1] - fl[1]);
        const a = fl[0] + (nl[0] - fl[0]) * u, b = fr[0] + (nr[0] - fr[0]) * u, m = 0.12 * (b - a);
        if (p[2 * i] >= a - m && p[2 * i] <= b + m) k++;
      }
      return k >= 0.7 * n;
    }).sort(function (a, b) { return a[0] - b[0]; });
  }
  // 打球音の区間を、飛んでいるボールで直す（低い位置からの動画）。
  //   始まり: すぐ前（2 秒以内）に飛んだ球があれば、そこまでさかのぼる（奥の選手のサーブは音が小さく、打球音だけだと遅れる）
  //   終わり: 最後の打球のあと 2.5 秒以内に飛んだ球があれば、そこまで延ばす
  //   外す: 打球 1 回だけで、球が 1 つも飛んでいない区間（物音・ボール拾い）
  // 自分たちの試合 4 本と公開の試合 2 本の 66 ポイントで、正しく切れた数 48 → 53、余計な区間 12 → 8
  function withFlights(clips, fly, court) {
    const F = courtFlights(fly, court);
    if (!clips || F.length < 5) return clips;   // 暗い・カメラが揺れるなどで見えていない
    const C = clips.map(function (c) { return Object.assign({}, c); }).sort(function (a, b) { return a.start - b.start; });
    C.forEach(function (c, k) {
      const lo = k ? C[k - 1].end + 0.5 : 0;
      let s = c.start + 1, moved = false;
      for (let i = F.length - 1; i >= 0; i--) {
        if (F[i][0] >= s || F[i][0] < lo) continue;
        if (F[i][1] < s - 2) break;
        s = F[i][0]; moved = true;
        if (c.start - s > 5) break;
      }
      if (moved && s - 1 < c.start) c.start = Math.max(0, lo, s - 1);
    });
    C.forEach(function (c, k) {
      const hi = k + 1 < C.length ? C[k + 1].start - 0.3 : Infinity;
      let e = c.end - 2, moved = false;
      for (let i = 0; i < F.length; i++) {
        const f = F[i];
        if (f[0] < c.start) continue;
        if (f[0] > hi || (f[0] > e + 2.5 && f[0] > c.end)) break;
        if (f[1] > e) { e = f[1]; moved = true; }
      }
      if (moved && e + 1.5 > c.end) c.end = Math.min(hi, e + 1.5);
    });
    return C.filter(function (c) { return (c.hits || 0) > 1 || c.serve || F.some(function (f) { return f[1] > c.start && f[0] < c.end; }); });
  }

  // 手前の選手のサーブ（手が頭より上に上がった時刻）と、そのあと飛び続ける球から区間を作る。
  // いつもの方法（映像のモデル・打球音）が合っていない動画だけで使う。正解なしで見分ける:
  //   ・手を上げた直後に球の軌跡が見える（7 割以上）→ 球がよく見える動画。低い位置（audio。打球音で切っている）ならこれだけで使う
  //   ・高い位置（映像のモデル）では、さらに、サーブといつもの区間の始まりが合うのが 5.5 割未満のとき（奥のサーブから続くラリー中の手上げは数えない）
  // 公開の試合: Middleborough 戦（作り方を決めた動画）で 13 ポイント中 2 → 11、Norwell 戦（作り方を固定して採点）で 7 ポイント中 3 → 6。
  // 切り替えの基準はこの 2 本も見て決めた。いつもの方法が合っている公開の試合では切り替わらない
  // arms: [始まり, 終わり, 直前に足が止まっていたか] の並び（ServeScan.swift）。使わないときは null を返す
  function serveClips(arms, F) {
    const S = [];
    arms.forEach(function (a) {
      const l = S[S.length - 1];
      if (l && (a[0] < l.serve + 2 || (a[0] < l.end - 1 && !(a[2] && a[0] - l.last > 1)))) return;   // 振り直し・ラリー中のスマッシュ
      let e = a[1] + 0.8, n = 0;
      for (let i = 0; i < F.length; i++) {
        if (F[i][1] <= a[0]) continue;
        if (F[i][0] > e + (n ? 2 : 1.5)) break;
        e = Math.max(e, F[i][1]); n++;
      }
      if (n) S.push({ start: Math.max(0, a[0] - 1), end: e + 1.5, serve: a[0], last: e, flights: n });
    });
    // 短く終わって 12 秒以内に次のサーブ → 1st サーブのフォルト
    return S.filter(function (c, i) { return !(S[i + 1] && S[i + 1].serve - c.serve < 12 && c.last - c.serve < 3.5); });
  }
  // 球が見えない動画（白い建物が背景など）用: 手前の選手のサーブと、そのあと続く打球音（間が 2.7 秒以内）で区切る。
  // 12 秒以内に次のサーブがあれば 1st サーブのフォルト。いつもの区間が当てにならないときだけ使う。正解なしで見分ける:
  //   ・サーブの直後に球が見えるのが 4 割未満で、打球音が聞こえるのは 8 割以上
  //   ・いつもの区間が時間の 45% 以上を占める（ふつうの試合は 2〜4 割。ポイントの合間まで入っている）
  //   ・始まりも終わりも合ういつもの区間が、サーブの半分未満
  // 公開の試合（Randolph 対 Abington のダブルス。作り方を決めた動画）で 10 ポイント中 1 → 8。ほかの試合 19 本では切り替わらない
  function byServeSound(clips, arms, F, hits) {
    if (!clips.length || !hits || !hits.length) return null;
    const near = function (a, list, at) { return list.some(function (x) { return at(x) > a[0] + 0.2 && at(x) < a[1] + 1.2; }); };
    const seen = arms.filter(function (a) { return near(a, F, function (f) { return f[0] + 0.4; }); }).length / arms.length;
    const heard = arms.filter(function (a) { return near(a, hits, function (t) { return t; }); }).length / arms.length;
    if (seen >= 0.4 || heard < 0.8) return null;
    let sum = 0, lo = Infinity, hi = 0;
    clips.forEach(function (c) { sum += c.end - c.start; lo = Math.min(lo, c.start); hi = Math.max(hi, c.end); });
    if (sum < 0.45 * (hi - lo)) return null;
    let S = [];
    arms.forEach(function (a) {
      const l = S[S.length - 1];
      if (l && (a[0] < l.serve + 2 || (a[0] < l.end - 1 && !(a[2] && a[0] - l.last > 1)))) return;
      let e = a[1], n = 0;
      for (let i = 0; i < hits.length; i++) {
        if (hits[i] <= a[0] + 0.2) continue;
        if (hits[i] > (n ? e + 2.7 : a[1] + 1.5)) break;
        e = hits[i]; n++;
      }
      if (n) S.push({ start: Math.max(0, a[0] - 1), end: e + 1.8, serve: a[0], last: e, flights: n });
    });
    S = S.filter(function (c, i) { return !(S[i + 1] && S[i + 1].serve - c.serve < 12); });
    const strong = S.filter(function (c) { return c.flights >= 3 && c.last - c.serve >= 2.5; });
    if (strong.length < 6) return null;
    const ok = strong.filter(function (c) {
      return clips.some(function (b) { const d = c.serve - b.start; return d > -0.5 && d < 4 && Math.abs(b.end - c.end) < 4; });
    }).length;
    return ok / strong.length < 0.5 ? S : null;
  }
  function byNearServes(clips, arms, fly, court, hits, audio) {
    if (!clips || !court || !arms || !arms.length) return null;
    const F = courtFlights(fly, court), Q = audio ? byServeSound(clips, arms, F, hits) : null;
    if (Q) return mergeServes(clips, Q, F, hits);
    const S = serveClips(arms, F);
    const strong = S.filter(function (c) { return c.flights >= 2 && c.last - c.serve >= 2.5; });
    if (strong.length < 8) return null;
    const seen = arms.filter(function (a) { return F.some(function (f) { return f[0] > a[0] - 0.2 && f[0] < a[1] + 1.2; }); }).length / arms.length;
    if (seen < 0.7) return null;
    if (!audio) {
      let ok = 0, n = 0;
      strong.forEach(function (c) {
        if (clips.some(function (b) { const d = c.serve - b.start; return d > -0.5 && d < 4; })) { ok++; n++; return; }
        const q = clips.filter(function (b) { return c.last > b.start && c.serve < b.end; })[0];
        if (q && q.start <= c.serve && F.filter(function (f) { return f[0] > q.start && f[1] < c.serve - 0.3; }).length >= 0.35 * (c.serve - q.start)) return;
        n++;
      });
      if (!n || ok / n >= 0.55) return null;
    }
    return mergeServes(clips, S, F, hits);
  }
  function mergeServes(clips, S, F, hits) {
    const out = S.map(function (c) {
      return { start: c.start, end: c.end, serve: c.serve, at: c.serve, fromServe: true, hits: (hits || []).filter(function (t) { return t >= c.start && t <= c.end; }).length };
    });
    // 手前のサーブと重ならない区間（奥の選手のサーブなど）はそのまま残す。
    // ただし 1 ゲームの間は同じ人がサーブするので、30 秒以内に続く手前のサーブにはさまれた区間に、もう 1 ポイント入る余地はない（フォルト・球出し）
    clips.forEach(function (b) {
      const m = S.filter(function (c) { return c.end > b.start && c.start < b.end; });
      if (!m.length) {
        const i = S.findIndex(function (c) { return c.start >= b.end; });
        if (!(i > 0 && S[i].serve - S[i - 1].serve < 30)) out.push(b);
        return;
      }
      const s = m[0].start;
      if (s - b.start > 4 && F.filter(function (f) { return f[0] > b.start && f[1] < s; }).length >= 3) out.push(Object.assign({}, b, { end: s }));
    });
    return out.sort(function (a, b) { return a.start - b.start; });
  }

  // 高い位置からの動画で、いつもの区間が取りこぼした手前の選手のサーブ（エース・リターンミスなどの短いポイント）を足す。
  // 腕を上げてすぐ球が飛び、14 秒以内に次のサーブも区間も来ない所。次が来るなら 1st サーブのフォルトなので足さない。
  // 区間のすぐ後（10 秒以内）に手前のサーブがまた出て、そこからも区間が始まる短い区間は 1st サーブのフォルト（fault を付けて返す）
  function addNearServes(clips, arms, fly, court) {
    if (!clips || !court || !arms || !arms.length) return clips;
    const F = courtFlights(fly, court).slice().sort(function (a, b) { return a[0] - b[0]; });
    const S = arms.filter(function (a) { return a[2] && F.some(function (f) { return f[0] > a[0] - 0.2 && f[0] < a[1] + 1.2; }); });
    // 左右の見分けは、両側からのサーブがそれぞれ 25% 以上ある動画だけで使う（コートの推定がずれると片側ばかりになる）
    const sides = S.map(function (a) { return serveSide(a, court); }).filter(function (x) { return x; });
    const left = sides.filter(function (x) { return x < 0; }).length;
    const sc = sides.length >= 4 && Math.min(left, sides.length - left) >= 0.25 * sides.length ? court : null;
    const add = [];
    S.forEach(function (a) {
      if (clips.some(function (c) { return c.end > a[0] - 0.5 && c.start < a[1] + 0.5; }) || add.some(function (c) { return a[0] < c.end; })) return;
      let e = a[1] + 0.8, n = 0;
      for (let i = 0; i < F.length; i++) {
        if (F[i][1] <= a[0]) continue;
        if (F[i][0] > e + (n ? 2 : 1.2)) break;
        e = Math.max(e, F[i][1]); n++;
      }
      const soon = function (t) { return t > a[0] + 3 && t < a[0] + 14; };
      if (!n) return;
      // 立った側が分かれば、次のサーブが反対側ならポイント、同じ側ならフォルト。分からないときは次までの時間で決める
      const sd = nextSide(a, S, sc);
      if (sd > 0 || (!sd && (S.some(function (b) { return soon(b[0]); }) || clips.some(function (c) { return soon(c.start + 1.5); })))) return;
      add.push({ start: Math.max(0, a[0] - 1), end: Math.max(e + 1, a[0] + 3), serve: a[0], at: a[0], fromServe: true });
    });
    const out = clips.concat(add).sort(function (a, b) { return a.start - b.start; });
    return sideFaults(out.map(function (c, i) {
      const nx = out[i + 1], st = c.serve || c.start + 1.5;
      if (!nx || c.end - c.start > 7) return c;
      const again = S.some(function (b) { return b[0] > st + 4 && b[0] < st + 10 && b[0] > c.end - 1 && nx.start < b[0] + 1 && nx.end > b[0]; });
      return again ? Object.assign({}, c, { fault: true }) : c;
    }), S, sc);
  }
  // 腕上げの S（上げる前に 2 秒ほど足が止まっていた）は、トスの前に足を動かす人のサーブで付かない。
  // 高い位置の動画では足の場所が正確に分かるので、ベースラインのすぐ後ろで LONG_ARM 秒以上腕を上げていればサーブとみなす
  const LONG_ARM = 0.9;
  function longServes(arms, court) {
    if (!arms || !court) return arms;
    const n = court[0], r = court[1], fr = court[2], fl = court[3], W = 10.97, L = 23.77;
    // コート（m）→ 画面 の射影。足の点を戻すため、逆行列で画面 → コートにする
    const dx1 = r[0] - fr[0], dx2 = fl[0] - fr[0], sx = n[0] - r[0] + fr[0] - fl[0];
    const dy1 = r[1] - fr[1], dy2 = fl[1] - fr[1], sy = n[1] - r[1] + fr[1] - fl[1];
    const d = dx1 * dy2 - dx2 * dy1;
    if (Math.abs(d) < 1e-12) return arms;
    const g = (sx * dy2 - dx2 * sy) / d, h = (dx1 * sy - sx * dy1) / d;
    const a = r[0] - n[0] + g * r[0], b = fl[0] - n[0] + h * fl[0], c = n[0];
    const e = r[1] - n[1] + g * r[1], f = fl[1] - n[1] + h * fl[1], k = n[1];
    return arms.map(function (q) {
      if (q[2] || q.length < 5 || !(q[1] - q[0] >= LONG_ARM) || !(q[3] >= 0) || !(q[4] >= 0)) return q;
      const x = q[3], y = q[4];
      const u = (f - k * h) * x + (c * h - b) * y + (b * k - c * f), v = (k * g - e) * x + (a - c * g) * y + (c * e - a * k), w = (e * h - f * g) * x + (b * g - a * h) * y + (a * f - b * e);
      const X = (u / w - 0.5) * W, Y = v / w * L;
      return Math.abs(X) < 4.6 && Y > -1.2 && Y < 0.2 ? [q[0], q[1], 1].concat(q.slice(3)) : q;
    });
  }
  // 手前のベースラインで、足がセンターマークのどちら側か（-1 左・1 右・0 分からない）。a: [始まり, 終わり, 足が止まっていたか, 足 x, 足 y]
  // court: 手前左・手前右・奥右・奥左（画面の割合）。両サイドラインの交わる点から足を通る線を引き、ベースラインの真ん中と比べる
  function serveSide(a, court) {
    if (!court || a.length < 5 || !(a[3] >= 0) || !(a[4] >= 0)) return 0;
    const cross = function (p, q, r, s) {
      const d = (p[0] - q[0]) * (r[1] - s[1]) - (p[1] - q[1]) * (r[0] - s[0]);
      if (Math.abs(d) < 1e-9) return null;
      const m = p[0] * q[1] - p[1] * q[0], n = r[0] * s[1] - r[1] * s[0];
      return [(m * (r[0] - s[0]) - (p[0] - q[0]) * n) / d, (m * (r[1] - s[1]) - (p[1] - q[1]) * n) / d];
    };
    const v = cross(court[0], court[3], court[1], court[2]), mid = cross(court[0], court[2], court[1], court[3]);
    if (!v || !mid) return 0;
    const c = cross(v, mid, court[0], court[1]), f = cross(v, [a[3], a[4]], court[0], court[1]);
    if (!c || !f) return 0;
    const x = (f[0] - c[0]) / Math.abs(court[1][0] - court[0][0]) * 2;   // サイドラインで ±1
    return Math.abs(x) < SIDE_MIN || Math.abs(x) > 1.2 ? 0 : Math.sign(x);
  }
  const SIDE_MIN = 0.05, SIDE_SEC = 25;
  // 次の手前のサーブ（25 秒以内）が同じ側なら 1（フォルトの打ち直し）、反対側なら -1（ポイントが終わった）、分からなければ 0
  // コートの中（ネットから SERVE_BACK m より近く）で手を上げただけの所は、サーブではないので数えない
  const SERVE_BACK = 10;
  function atBase(court) {
    const dist = court && netDistance(court);
    return function (q) { return !dist || !(q[4] > 0) || dist(q[3], q[4]) >= SERVE_BACK; };
  }
  function nextSide(a, S, court) {
    const base = atBase(court), b = S.filter(function (q) { return q[2] && q[0] > a[0] + 4 && base(q); })[0];
    return b && b[0] - a[0] < SIDE_SEC ? serveSide(a, court) * serveSide(b, court) : 0;
  }
  // サーブの後の短い区間で、次のサーブが同じ側から: 1st サーブのフォルト。
  // 高い位置からの動画だけで使う（低い位置はコートの推定がずれやすく、自分たちの試合 1 本で本物のポイントを 3 本外した）。
  // 公開の試合 11 本の手前のサーブで、フォルトの次は 53 回中 49 回が同じ側、ポイントの次は 126 回中 121 回が反対側だった
  function sideFaults(clips, arms, court) {
    if (!clips || !arms || !court) return clips;
    const base = atBase(court);
    return clips.map(function (c) {
      if (c.fault || c.end - c.start > 9) return c;
      const m = arms.filter(function (a) { return a[2] && a[0] > c.start - 1 && a[0] < c.end - 1; });
      if (!m.length || m[0][0] > c.start + 4) return c;
      const a = m[m.length - 1], next = arms.filter(function (q) { return q[2] && q[0] > a[0] + 4 && base(q); })[0];
      return next && next[0] > c.end - 1 && nextSide(a, arms, court) > 0 ? Object.assign({}, c, { fault: true }) : c;
    });
  }

  // 低い位置: コートの推定に頼らず、足の横の位置（画面の割合）が次のサーブとほぼ同じなら 1st サーブのフォルト。
  // ポイントごとに立つ側が入れ替わるので、ポイントの次は離れた位置から打つ。入れ替わりが見えない動画（離れた位置の組が 3 回未満）では使わない
  const FOOT_SAME = 0.05, FOOT_APART = 0.1;
  // 2 つのサーブの立ち位置の横の差。コートが分かれば実際の距離で比べ、0.7 m を FOOT_SAME（画面の幅の 5%）と同じとみなす。
  // 打ち直しは 75 組中 71 組が 0.5 m 以内、次のポイントは 40 組すべてが 0.9 m 以上。画面の割合だと、手前と奥の足の位置やカメラの横ずれで 0.065〜0.1 になる打ち直しがあった
  // コートの幅（ダブルスの線の 1 m 外）より外なら、となりのコートを見つけている動画なので、画面の割合で比べる
  const FOOT_M = 0.7, FOOT_WIDE = 6.5;
  function footGap(court) {
    const side = court && netDistance(court, true);
    return function (a, b) {
      if (side && a[4] > 0 && b[4] > 0) {
        const p = side(a[3], a[4]), q = side(b[3], b[4]);
        if (Math.abs(p) <= FOOT_WIDE && Math.abs(q) <= FOOT_WIDE) return Math.abs(p - q) * FOOT_SAME / FOOT_M;
      }
      return Math.abs(a[3] - b[3]);
    };
  }
  // 2 本目のサーブになりうるか。ポイントの途中や後に、コートの中で一瞬だけ手を上げた所（スマッシュなど）は、
  // 前後の位置もずれているので数えない（サーブのトスは 0.4 秒以上手が上がる）
  const RAISE_MIN = 0.4;
  function mayServe(a, q) { return !(a[4] > 0 && q[4] > 0) || Math.abs(q[4] - a[4]) < FOOT_SAME || q[1] - q[0] >= RAISE_MIN; }
  // low（低い位置）では、立つ側が替わるのを 1 回見ていれば使う。3 回要ると、10 分に数回しか手前のサーブが無い動画（ダブルスなど）で働かない
  function footFaults(clips, arms, low, court) {
    const gap = footGap(court), S = (arms || []).filter(function (a) { return a[2] && a[3] > 0; });
    let apart = 0;
    for (let i = 1; i < S.length; i++) if (S[i][0] - S[i - 1][0] > 4 && S[i][0] - S[i - 1][0] < 60 && gap(S[i], S[i - 1]) > (court ? FOOT_SAME * 0.9 / FOOT_M : FOOT_APART)) apart++;
    if (!clips || apart < (low ? 1 : 3)) return clips;
    const second = [], out = clips.map(function (c) {
      if (c.fault) return c;
      const m = S.filter(function (a) { return a[0] > c.start - 1 && a[0] < c.end - 1; });
      // 低い位置では区間の頭にボールつきが長めに入るので、サーブからの長さで見る
      if (!m.length || m[0][0] > c.start + (low ? 10 : 4.5) || (low ? c.end - m[0][0] > 8 : c.end - c.start > 9)) return c;
      const a = m[m.length - 1], b = (low ? arms : S).filter(function (q) {
        // 2 本目は足が動いていても、同じ所からならサーブとみる（低い位置だけ）
        return q[0] > a[0] + 4 && q[0] > c.end - 1 && q[3] > 0 && mayServe(a, q) && (q[2] || gap(q, a) < FOOT_SAME);
      })[0];
      if (!b || b[0] - a[0] >= SIDE_SEC || gap(a, b) >= FOOT_SAME) return c;
      second.push(b[0]);
      return Object.assign({}, c, { fault: true });
    });
    // 低い位置: 打ち直しの 2nd サーブはポイントかダブルフォルトなので、必ず残す。区間が無ければ足す
    if (low) second.forEach(function (t) {
      if (!out.some(function (c) { return !c.fault && c.end > t - 1 && c.start < t + 4; })) out.push({ start: t - 1.5, end: t + 4, hits: 0 });
    });
    return out.sort(function (a, b) { return a.start - b.start; });
  }

  /* 低い位置: 手前の選手がサーブしたのに区間が無い所を足す。25 秒以内に同じ所からもう一度サーブしていれば 1st のフォルトなので、2nd の方を足す。
     打球音が無ければサーブの前の素振りやトスのやり直し。音がほとんど入っていない動画では、手を上げていた長さで見る。
     足がいつもの所（中央値）よりかなり上に見えるのは、隣や奥のコートの選手 */
  function isSilent(hits, dur) { return hits.length < dur / 60 * 2; }   // 打球音が 1 分に 2 回も無い: 音がほとんど入っていない動画
  function loneServes(clips, arms, hits, dur, court) {
    if (!clips || !arms) return clips;
    const gap = footGap(court);
    const S = arms.filter(function (a) { return a[2] && a[3] > 0; }), out = clips.slice();
    if (S.length < 4) return clips;
    const ys = S.map(function (a) { return a[4]; }).sort(function (x, y) { return x - y; }), y0 = ys[ys.length >> 1];
    const silent = isSilent(hits, dur);
    S.forEach(function (a) {
      if (a[4] < y0 - 0.08) return;
      // 打ち直していれば、最後の 1 本を見る
      let l = a;
      arms.forEach(function (q) { if (q[3] > 0 && q[0] > l[0] + 2 && q[0] < l[0] + SIDE_SEC && gap(q, a) < FOOT_SAME && mayServe(a, q)) l = q; });
      const t = l[0];
      if (out.some(function (c) { return c.end > a[0] - 1 && c.start < t + 4; })) return;
      const n = hits.filter(function (h) { return h > t - 0.3 && h < t + 4; });
      if (silent ? l[1] - l[0] < 0.25 : !n.some(function (h) { return h < t + 1.5; })) return;
      out.push({ start: Math.max(0, t - 1.5), end: Math.min(dur, t + 4), hits: n.length, serve: t, fromServe: true });
    });
    return out.sort(function (x, y) { return x.start - y.start; });
  }

  /* 低い位置: 相手（奥）の 1st サーブのフォルト。手前の選手が構えていた所と同じ所で、12 秒以内にまた構えたら、前の短い区間（9 秒以下）はフォルト。
     レシーブの左右はポイントごとに替わるので、同じ側で続けて構えるのはサーブの打ち直しのときだけ。手前がサーブした区間は footFaults で見る */
  function returnFaults(clips, arms, move, spots) {
    if (!clips || !move || !spots) return clips;
    const mid = function (a) { a = a.slice().sort(function (x, y) { return x - y; }); return a[a.length >> 1]; };
    const ready = function (k) {   // 1.5 秒足を止めている所の [x, y, 体の高さ]
      const w = move.slice(k, k + 3);
      if (w.length < 3 || w.some(function (x) { return !(x >= 0) || x > 0.1; })) return null;
      const p = spots.slice(k, k + 3).filter(function (q) { return q && q[2] > 0; });
      return p.length ? [0, 1, 2].map(function (i) { return mid(p.map(function (q) { return q[i]; })); }) : null;
    };
    return clips.map(function (c) {
      if (c.fault || c.end - c.start > 9 || (arms || []).some(function (a) { return a[2] && a[0] > c.start - 1 && a[0] < c.end; })) return c;
      // 打ち直しなら 25 秒以内に次の区間がある。無ければ、ポイントのあと同じ所で立ち止まっただけ
      const next = clips.find(function (n) { return n.start > c.end && n.start - c.start < SIDE_SEC; });
      if (!next) return c;
      const near = function (t) { let p = null; for (let k = Math.max(0, Math.round((t - 3) * 2)); k <= (t + 3) * 2; k++) p = ready(k) || p; return p; };
      const p0 = near(c.start), p1 = near(next.start);
      if (!p0) return c;
      // 次の区間で別の所に構えていれば、間に同じ所を通っただけで、ポイントが終わっている
      if (p1 && Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) >= 0.6 * p0[2]) return c;
      for (let k = Math.max(0, Math.round((c.end - 1) * 2)); k < (c.end + 12) * 2; k++) {
        const q = ready(k);
        if (q && Math.hypot(q[0] - p0[0], q[1] - p0[1]) < 0.6 * p0[2]) return Object.assign({}, c, { fault: true });
      }
      return c;
    });
  }

  /* 区間の始まりに手前の選手がいた所と、次の区間（25 秒以内）の始まりにいた所がほぼ同じなら、相手の 1st サーブのフォルト。
     ポイントの後は構える側が左右で替わる。returnFaults と違い、完全に止まっていなくてもよい。
     距離は体の高さを 1 とする。調整用の動画で、フォルトなど要らない区間は 1.3 以下、本物のポイントは 2.2 以上に分かれた。
     いつも同じ所で打つ動画（練習など）で外さないよう、続く 2 区間で離れて構えたのが SPOT_TURNS 回以上あり、
     同じ所だったのがその SPOT_MOST 倍以下の動画だけで使う。
     - どちらもネットから SPOT_BACK m 以上離れていること。次の区間がポイントの後に歩いているだけの所だと、たまたま近くて本物を 2 本外した
     - 区間の途中で手前の選手がネットから SPOT_IN m（サービスライン付近）より前へ出ていたら、ラリーをしているので外さない
     - 前の区間の終わりから SPOT_GAP 秒たたずに始まる区間は外さない。1 つのラリーが割れた後ろ半分で、始まりの位置は構えた所ではない
     - 次が手前のサーブなら SPOT_GAME 秒以内だけ。ゲームの最後のポイントと次のゲームの最初は、同じ側になることがある */
  const SPOT_SAME = 1.5, SPOT_APART = 2, SPOT_LONG = 10, SPOT_TURNS = 1, SPOT_MOST = 3, SPOT_BACK = 9, SPOT_GAME = 20, SPOT_GAP = 1, SPOT_STILL = 0.25, SPOT_IN = 7;
  function sameSpotFaults(clips, arms, spots, court, move) {
    if (!clips || !spots || !court || !move) return clips;
    const dist = netDistance(court), wide = netDistance(court, true), right = function (p) { return wide(p[0] * 9 / 16, p[1]) > 0; };
    const back = function (p) { return dist(p[0] * 9 / 16, p[1]) >= SPOT_BACK; };
    const serve = function (a, b) { return (arms || []).some(function (q) { return q[2] && q[0] > a && q[0] < b; }); };
    const mid = function (a) { a.sort(function (x, y) { return x - y; }); return a[a.length >> 1]; };
    // 始まりの 1 秒前から 4 秒後までで、いちばん足が止まっている 1.5 秒の [x, y, 体の高さ]。歩いて移動している所の位置を使わない
    const at = function (t) {
      let best = null, low = SPOT_STILL;
      for (let k = Math.max(0, Math.ceil((t - 1) * 2)); k + 2 <= (t + 4) * 2; k++) {
        const w = move.slice(k, k + 3), P = spots.slice(k, k + 3);
        if (w.length < 3 || w.some(function (x) { return !(x >= 0); }) || P.some(function (p) { return !p || !(p[2] > 0); })) continue;
        const m = (w[0] + w[1] + w[2]) / 3;
        if (m < low) { low = m; best = P; }
      }
      return best && [0, 1, 2].map(function (i) { return mid(best.map(function (p) { return p[i]; })); });
    };
    const real = clips.filter(function (c) { return !c.fault; }).sort(function (a, b) { return a.start - b.start; });
    const pos = real.map(function (c) { return at(c.start); });
    const far = real.map(function (c, i) {
      const p = pos[i], q = pos[i + 1];
      return p && q && real[i + 1].start - c.start < SIDE_SEC ? Math.hypot(q[0] - p[0], q[1] - p[1]) / ((p[2] + q[2]) / 2) : null;
    });
    const turns = far.filter(function (d) { return d !== null && d > SPOT_APART; }).length;
    if (turns < SPOT_TURNS || far.filter(function (d) { return d !== null && d < SPOT_SAME; }).length > SPOT_MOST * turns) return clips;
    return clips.map(function (c) {
      const i = real.indexOf(c);
      if (i < 0 || far[i] === null || far[i] >= SPOT_SAME || c.end - c.start > SPOT_LONG || !back(pos[i]) || !back(pos[i + 1])) return c;
      if (right(pos[i]) !== right(pos[i + 1])) return c;   // 中央の線をまたいで替わったら、次のポイント（サーブは中央の線のすぐ右と左から打つので、体の大きさで測ると近く見える）
      if (serve(c.start - 1, c.end)) return c;   // 手前のサーブは footFaults / sideFaults で見る
      for (let k = Math.ceil(c.start * 2); k <= c.end * 2; k++) if (spots[k] && spots[k][2] > 0 && dist(spots[k][0] * 9 / 16, spots[k][1]) < SPOT_IN) return c;
      if (i > 0 && c.start - real[i - 1].end < SPOT_GAP) return c;
      const n = real[i + 1].start;
      if (n - c.start > SPOT_GAME && serve(n - 1, n + 4)) return c;
      return Object.assign({}, c, { fault: true });
    });
  }

  // コートの 4 隅 [手前左, 手前右, 奥右, 奥左]（画面に対する割合）→ 点 (x, y) のネットまでの距離（m。手前が正、奥が負）を返す関数
  // side が真なら、代わりにコートの中央の線からの横の距離（m。右が正）
  function netDistance(court, side) {
    const a = court[0], b = court[1], c = court[2], d = court[3];
    const sx = a[0] - b[0] + c[0] - d[0], sy = a[1] - b[1] + c[1] - d[1];
    const ux = b[0] - c[0], uy = b[1] - c[1], vx = d[0] - c[0], vy = d[1] - c[1], D = ux * vy - vx * uy;
    const g = (sx * vy - vx * sy) / D, h = (ux * sy - sx * uy) / D;
    const m = [b[0] - a[0] + g * b[0], d[0] - a[0] + h * d[0], a[0], b[1] - a[1] + g * b[1], d[1] - a[1] + h * d[1], a[1], g, h, 1];
    return function (x, y) {   // 逆行列の 2・3 行目だけ使う
      const v = (m[5] * m[6] - m[3] * m[8]) * x + (m[0] * m[8] - m[2] * m[6]) * y + (m[2] * m[3] - m[0] * m[5]);
      const w = (m[3] * m[7] - m[4] * m[6]) * x + (m[1] * m[6] - m[0] * m[7]) * y + (m[0] * m[4] - m[1] * m[3]);
      if (side) return 10.97 * (((m[4] * m[8] - m[5] * m[7]) * x + (m[2] * m[7] - m[1] * m[8]) * y + (m[1] * m[5] - m[2] * m[4])) / w - 0.5);
      return 23.77 * (0.5 - v / w);
    };
  }
  /* ダブルスか: 切り出した区間の中で、手前のコートに 2 人いるコマを数える（シングルスでは 1 人しかいない）。
     people は体の検出、boxes は人の枠で見つけた人（ServeScan.swift）。どちらも [秒, x, 一番下の y, 高さ, 次の人の x, …] の並びで、x は横÷縦を掛けた値。
     公開の試合 16 本（2 分ずつ）で、2 人いたコマは体の検出でダブルス 0〜33%・シングルス 0%、人の枠で 17〜92%・0〜3% */
  const PAIR = { back: 18, side: 7.5, min: 3, rate: 0.02, box: 0.1 };
  function nearPair(people, boxes, clips, court) {
    return pairRows(people, clips, court, PAIR.rate).pair || pairRows(boxes, clips, court, PAIR.box).pair;
  }
  // 返り値は { n: 見たコマ, two: 2 人いたコマ, pair: ダブルスとみるか }
  function pairRows(people, clips, court, rate) {
    const o = { n: 0, two: 0, pair: false };
    if (!people || !court) return o;
    const back = netDistance(court), side = netDistance(court, true);
    people.forEach(function (p) {
      if (!clips.some(function (c) { return p[0] >= c.start && p[0] <= c.end; })) return;
      const q = [], own = [];
      for (let k = 1; k + 2 < p.length; k += 3) q.push([p[k], p[k + 1], p[k + 2]]);
      // 重なっている枠は同じ人（大きいほうを残す）
      q.sort(function (a, b) { return b[2] - a[2]; }).forEach(function (a) {
        if (!own.some(function (b) { return Math.abs(a[0] - b[0]) < 0.5 * b[2] && a[1] > b[1] - 1.1 * b[2]; })) own.push(a);
      });
      o.n++;
      if (own.filter(function (a) {
        const x = a[0] * 9 / 16, b = back(x, a[1]);
        return b > 0.3 && b < PAIR.back && Math.abs(side(x, a[1])) < PAIR.side;
      }).length >= 2) o.two++;
    });
    o.pair = o.two >= PAIR.min && o.two >= rate * o.n;
    return o;
  }
  /* 手前の選手が画面の外にいる間は、奥の選手を手前の選手と取り違えることがある（低い位置の動画で 4〜18% の時間）。
     足もとがネットより FAR_SIDE m 以上奥にあるコマを「見えない」にした { move, spots, body, wsp } を返す（元の値は変えない）。
     境目を 0 にすると、ネット際で足が隠れた手前の選手まで消える */
  const FAR_SIDE = 4;
  function nearOnly(court, t, fps) {
    if (!court || !t || !t.spots || !t.move) return t;
    const dist = netDistance(court), r = fps / 2, o = { spots: t.spots.slice(), move: t.move.slice(), body: t.body && t.body.slice(), wsp: t.wsp && t.wsp.slice() };
    t.spots.forEach(function (p, k) {
      if (!p || !(p[2] > 0) || !(dist(p[0] * 9 / 16, p[1]) <= -FAR_SIDE)) return;
      o.spots[k] = null;
      if (k < o.move.length) o.move[k] = -1;
      if (k) o.move[k - 1] = -1;
      for (let i = Math.max(0, Math.round((k - 0.5) * r)); i < Math.round((k + 0.5) * r); i++) {
        if (o.body && i < o.body.length) o.body[i] = o.body[i].map(function () { return BODY_NONE; });
        if (o.wsp && i < o.wsp.length) o.wsp[i] = -1;
      }
    });
    return o;
  }
  /* カメラの近くでボールをつく音: 0.2〜0.5 秒おきに、そろった間隔で 4 回以上続く大きな音。[最初, 最後] の並びを返す。
     ラリーの打球がこの速さで続くことは無い（自分たちの試合 7 本ではポイント中 0 回・外 10 回以上） */
  function fastTaps(hits) {
    const out = [], h = hits || [];
    for (let k = 0; k + 1 < h.length;) {
      let a = h[k + 1] - h[k], b = a, m = k + 1;
      if (a < 0.2 || a > 0.5) { k++; continue; }
      while (m + 1 < h.length) {
        const x = h[m + 1] - h[m];
        if (x < 0.2 || x > 0.5 || Math.max(b, x) / Math.min(a, x) > 1.5) break;
        a = Math.min(a, x); b = Math.max(b, x); m++;
      }
      if (m - k >= 3) { out.push([h[k], h[m]]); k = m; } else k++;
    }
    return out;
  }
  function inTaps(taps, t) { return taps.some(function (q) { return t >= q[0] - 0.05 && t <= q[1] + 0.05; }); }
  // 打球のあとでボールをつき始めたら、そこで区間を終える（そのあとに打球らしい音が 3 回以上あれば切らない）。ボールつきだけの区間は外す
  function cutAtTaps(clips, hits, sounds) {
    const taps = fastTaps(hits);
    if (!clips || !taps.length) return clips;
    const rest = (sounds || hits).filter(function (t) { return !inTaps(taps, t); });
    const n = function (a, b) { return rest.filter(function (t) { return t >= a && t <= b; }).length; };
    return clips.map(function (c) {
      if (c.fault) return c;
      const q = taps.find(function (q) { return q[0] > c.start + 2 && q[0] < c.end; });
      if (!q || n(q[1], c.end) > 2 || !hits.some(function (t) { return t >= c.start && t < q[0] - 0.1; }) || c.end <= q[0] + 0.3) return c;
      return Object.assign({}, c, { end: q[0] + 0.3 });
    }).filter(function (c) {
      return c.fault || !taps.some(function (q) { return q[0] >= c.start - 1 && q[0] < c.end; }) || n(c.start, c.end) > 1;
    });
  }

  /* ファーストサーブのフォルトが頭に付いたままの区間を、セカンドサーブから始める。
     区間の始まりから 3〜12 秒後に、手前の選手がもう一度ベースラインの後ろで足を止めてサーブの構えに入っていて、
     そこまでの打球が 5 回以下・直前 0.6 秒に打球が無ければ、打ち直し。足がコートの中（ラリー中の高い球など）なら使わない。
     手を上げた所に打球音があるか、区間の頭でも手前の選手がサーブしている時だけ（リターンをミスして頭を抱えた選手をサーブと間違えた）。
     court は手前左・手前右・奥右・奥左（画面の割合）。コートが分からない動画では何もしない */
  const SECOND_MIN = 3, SECOND_MAX = 12, SECOND_HITS = 5, SECOND_QUIET = 0.6, SECOND_FOOT = -0.02;
  // 1 本目のサーブが見えていて、同じ立ち位置（画面の幅の 5% 以内）からの打ち直しなら、足の高さの条件はゆるくてよい。
  // カメラが低いと、足の位置が少しずれるだけでコートの中に見える（自分たちの試合で、打ち直し 2 回が -0.09・-0.12 になった）
  const SECOND_SAME = 0.05, SECOND_FOOT_SAME = -0.15, SECOND_APART = 0.05, SECOND_BALLS = 5;
  function fromSecondServe(clips, arms, court, hits, fly) {
    if (!clips || !court || !arms) return clips;
    const gap = footGap(court), l = court[0], r = court[1], tall = Math.max(l[1], r[1]) - Math.min(court[2][1], court[3][1]);
    const foot = function (a) {
      return (a[4] - (l[1] + (r[1] - l[1]) * Math.min(1, Math.max(0, (a[3] - l[0]) / ((r[0] - l[0]) || 1))))) / tall;
    };
    const all = arms.filter(function (a) { return a[2] && a[4] > 0 && foot(a) >= SECOND_FOOT_SAME; });
    const S = all.filter(function (a) {
      return foot(a) >= SECOND_FOOT || all.some(function (b) { return a[0] - b[0] >= SECOND_MIN && a[0] - b[0] <= SECOND_MAX && gap(a, b) < SECOND_SAME; });
    });
    return clips.map(function (c) {
      if (c.fault) return c;
      let s = c.start, moved = false;
      S.forEach(function (a) {
        if (a[0] < s + SECOND_MIN || a[0] > s + SECOND_MAX || a[0] > c.end - 1) return;
        const h = hits.filter(function (t) { return t >= s && t < a[0] - 0.2; });
        if (h.length > SECOND_HITS || (h.length && a[0] - h[h.length - 1] < SECOND_QUIET)) return;
        // 間に球が何本も飛んでいれば、ラリーの途中で手を上げただけ（打ち直しは 3 本以下、切り過ぎた 1 件は 7 本）
        if ((fly || []).filter(function (f) { return f[1] > s + 1 && f[0] < a[0] - 0.5; }).length >= SECOND_BALLS) return;
        // 1 本目のサーブが見えていて、立ち位置が違うなら打ち直しではない（ポイントの後に手を上げただけ）
        if (all.some(function (b) { return b !== a && b[0] > c.start - 1.5 && b[0] < c.start + 2.5 && b[0] < a[0] - 2 && gap(a, b) >= SECOND_APART; })) return;
        if (!hits.some(function (t) { return t > a[1] - 0.4 && t < a[1] + 1.2; }) &&
          !all.some(function (b) { return b !== a && b[0] > c.start - 1.5 && b[0] < c.start + 2.5 && b[0] < a[0] - 2; })) return;
        s = a[0] - 1; moved = true;
      });
      if (!moved) return c;
      const o = Object.assign({}, c, { start: s });
      delete o.core;
      if (c.serve !== undefined) o.serve = s + 1;
      if (c.at !== undefined) o.at = s;
      if (c.hits !== undefined) o.hits = hits.filter(function (t) { return t >= s && t <= c.end; }).length;
      return o;
    });
  }

  /* ポイントの終わり（アウトやネットになった所）が映る前に切れないよう、区間の終わりを pad 秒延ばす。
     切れた直後 0.7 秒以内に打球（小さい音も含む）があれば、まだ続いているので、その 1.5 秒後まで映す。次のサーブの前では延ばさない。
     高さ約 1m の自分たちの試合で、終わりが 0.5 秒以上映らないポイントは 27 → 7（pad 1）、
     2.7m までの公開試合で 7 → 1、それより高い公開試合で 14 → 6（pad 0.5） */
  const END_NEAR = 0.7, END_AFTER = 1.5;
  function showEnds(clips, sounds, arms, pad, dur) {
    if (!clips) return clips;
    return clips.map(function (c) {
      if (c.fault) return c;
      const next = Math.min.apply(null, [dur || Infinity].concat(clips.map(function (d) { return d.start > c.start ? d.start : Infinity; })));
      const h = (sounds || []).find(function (t) { return t > c.end && t <= c.end + END_NEAR; });
      const serve = (arms || []).some(function (a) { return a[2] && a[0] > c.end - 1 && a[0] < c.end + END_AFTER; });
      const e = Math.min(next, h !== undefined && !serve ? Math.max(c.end + pad, h + END_AFTER) : c.end + pad);
      return e > c.end ? Object.assign({}, c, { end: e }) : c;
    });
  }

  /* 終わった後に何も起きていない尻尾を切る（showEnds・cutAtTaps の後で使う）。どちらも、球が飛んでいるのが見える間は切らない。
     - 手前の選手が画面からいなくなり、打球音（感度 7）も無いまま GONE_MIN 秒以上たって終わる: いなくなった TAIL_AFTER 秒後まで
     - 小さい音も含めて打球音が無いまま SILENT_MIN 秒以上たって終わる: 最後の音の SILENT_AFTER 秒後まで
     打球音が 1 つも無い区間（音の入っていない動画など）は何もしない。
     src: { hits, weak, fly, move, court }。move は 0.5 秒ごとの手前の選手の動き（映っていない所は負） */
  const GONE_MIN = 2.5, TAIL_AFTER = 2, SILENT_MIN = 6, SILENT_AFTER = 2.5;
  function endsWhenQuiet(clips, src) {
    if (!clips || !src || !src.hits || !src.fly) return clips;
    const F = src.court ? courtFlights(src.fly, src.court) : src.fly, M = src.move || [];
    const last = function (list, c) { let v = null; (list || []).forEach(function (t) { if (t >= c.start && t <= c.end) v = t; }); return v; };
    const ball = function (a, b) { return F.some(function (f) { return f[0] > a && f[0] < b; }); };
    return clips.map(function (c) {
      if (c.fault) return c;
      let e = c.end;
      const h = last(src.hits, c), w = last(src.weak, c);
      if (h !== null && M.length) {
        let i = Math.min(Math.floor(c.end * 2), M.length - 1);
        while (i >= 0 && i / 2 > h && M[i] < 0) i--;
        const g = Math.max((i + 1) / 2, h);
        if (c.end - g >= GONE_MIN && !ball(g + 0.5, c.end)) e = Math.min(e, g + TAIL_AFTER);
      }
      if (w !== null && c.end - w >= SILENT_MIN && !ball(w + SILENT_AFTER, c.end)) e = Math.min(e, w + SILENT_AFTER);
      return e < c.end ? Object.assign({}, c, { end: e }) : c;
    });
  }

  /* 低い位置: 後ろにいた手前の選手がネット際（3m 以内）まで来て 1 秒いて、そのまま区間の終わりまで後ろ（8m より遠く）へ戻らなければ、
     ポイントは終わっていて、ボールを取りに行っている。ネット際に着いた NET_STAY 秒後で切る。
     0.5 秒後だと、ネットに詰めて打ち合う本物のポイントを 2 つ途中で切っていた（自分たちの試合 95 ポイント中 84 → 82） */
  const NET_STAY = 2.5;
  function endsAtNet(clips, spots, court, hits) {
    if (!clips || !spots || !court) return clips;
    const dist = netDistance(court);
    return clips.map(function (c) {
      if (c.fault) return c;
      const s0 = Math.floor(c.start * 2), X = [];
      for (let k = s0; k < c.end * 2; k++) { const q = spots[k]; X.push(q && q[2] > 0 ? dist(q[0] * 9 / 16, q[1]) : null); }
      let n = 0, far = false;
      for (let i = 0; i < X.length; i++) {
        const x = X[i];
        if (x === null) continue;
        if (x > 8) far = true;
        n = x > -4 && x < 3 ? n + 1 : 0;
        if (n !== 2 || !far || i < 4 || X.slice(i).some(function (q) { return q !== null && q > 8; })) continue;
        const end = Math.min(c.end, (s0 + i - 1) / 2 + NET_STAY), o = Object.assign({}, c, { end: end });
        // 着いたあとも打球音が続く（5 回以上・1 秒に 0.8 回以上）なら、ネット際でボレーをしている
        const v = (hits || []).filter(function (t) { return t > end && t <= c.end; }).length;
        if (v >= 5 && v >= 0.8 * (c.end - end)) return c;
        if (hits) o.hits = hits.filter(function (t) { return t >= c.start && t <= end; }).length;
        return o;
      }
      return c;
    });
  }

  /* 低い位置: 奥の選手のサーブを探す区間（FarServeScan.swift に渡す）。手前のサーブで始まる区間とフォルトは見ない。区間の頭から 12 秒だけ */
  function farWindows(clips, arms) {
    const out = [];
    (clips || []).forEach(function (c) {
      if (c.fault || nearStart(c, arms)) return;
      // 直前の足の動きを見るため 3 秒前から
      const a = Math.max(0, c.start - 3), b = Math.min(c.end, c.start + 13), l = out[out.length - 1];
      if (l && a <= l[1]) l[1] = Math.max(l[1], b); else out.push([a, b]);
    });
    return out;
  }
  function nearStart(c, arms) { return (arms || []).some(function (a) { return a[2] && a[0] > c.start - 1 && a[0] < c.start + 4; }); }

  /* 低い位置: 相手（奥）のサーブが見つかった区間は、その 1 秒前から始める。far は FarServeScan の
     [始まり, 終わり, コマ数, 直前の足の動き（体の高さ比）, 足の x, 体の高さ]。足を止めてから 2 コマ以上腕を上げたものだけをサーブとみなす。
     1st フォルトのあと同じ所から打ち直していれば（間の打球 3 回まで）、最後のサーブに合わせる */
  function startsAtFarServe(clips, far, hits, arms) {
    if (!clips || !far || !far.length) return clips;
    const S = far.filter(function (f) { return f[2] >= 2 && f[3] >= 0 && f[3] <= 0.2; });
    const n = function (a, b) { return hits.filter(function (t) { return t > a && t < b; }).length; };
    return clips.map(function (c) {
      if (c.fault || nearStart(c, arms)) return c;
      const In = S.filter(function (f) { return f[0] > c.start - 1 && f[0] < Math.min(c.start + 12, c.end - 1.5); });
      if (!In.length || n(c.start, In[0][0] - 0.5) > 3) return c;
      let e = In[0];
      In.slice(1).forEach(function (f) {
        if (f[0] - e[0] > 3 && f[4] >= 0 && e[4] >= 0 && Math.abs(f[4] - e[4]) < 0.8 * e[5] && n(e[0] + 0.5, f[0] - 0.5) <= 3) e = f;
      });
      if (e[0] - 1 <= c.start + 0.7) return c;
      const o = Object.assign({}, c, { start: e[0] - 1 });
      o.hits = n(o.start - 1e-6, c.end + 1e-6);
      return o;
    });
  }

  /* 低い位置: 相手のサーブを待って手前の選手が構えている時間が長い区間は、動き出し（レシーブ）の 3 秒前から始める。
     体が動くより前に腕だけで返すことがあるので、2 秒前だとサーブが切れる。
     区間の頭から 3.5 秒以上ずっと見えていて動かず（0.5 秒に体の高さの 0.2 倍未満）、手前のサーブも無いときだけ。
     低い位置 12 本で、いらない場面 -12 秒、プレーは削れない */
  function startsAtMove(clips, move, arms, hits) {
    if (!clips || !move) return clips;
    return clips.map(function (c) {
      if (c.fault) return c;
      for (let k = Math.ceil(c.start * 2); k < c.end * 2 - 4; k++) {
        if (!(move[k] >= 0)) return c;
        if (move[k] < 0.2) continue;
        if (!(move[k + 1] >= 0.2 || move[k + 2] >= 0.2 || move[k] >= 0.4)) return c;   // 一瞬だけ動いた
        if (k / 2 - c.start < 3.5 || (arms || []).some(function (a) { return a[2] && a[0] > c.start - 1 && a[0] < k / 2; })) return c;
        const o = Object.assign({}, c, { start: k / 2 - 3 });
        if (hits) o.hits = hits.filter(function (t) { return t >= o.start && t <= c.end; }).length;
        return o;
      }
      return c;
    });
  }

  /* 低い位置: ポイントの間が静かな動画（区間の外の音が毎秒 0.35 回未満）だけ、区間のあとも打球らしい音（小さい音も含む）が
     2.1 秒以内に続くあいだ終わりを延ばす。長いラリーの後半で奥の打球音が小さくなり、途中で切れるのを防ぐ。
     隣のコートの音が多い動画では、よそのラリーまで延びてしまうので使わない。
     短いポイントのあとの拾う音などで延びないよう、打球 4 回以上の区間で、音がさらに 2 回以上続くときだけ。
     低い位置 12 本のうち静かなのは 5 本（毎秒 0.10〜0.27 回）、残りは 0.45 回以上 */
  function endsAtRhythm(clips, hits, weak, arms) {
    if (!clips || !clips.length || !hits) return clips;
    const E = [];
    hits.concat(weak || []).sort(function (a, b) { return a - b; }).forEach(function (t) { if (!E.length || t - E[E.length - 1] > 0.25) E.push(t); });
    const lo = Math.min.apply(null, clips.map(function (c) { return c.start; })), hi = Math.max.apply(null, clips.map(function (c) { return c.end; }));
    const near = function (t) { return clips.some(function (c) { return t >= c.start - 1 && t <= c.end + 6; }); };
    let sec = 0;
    for (let t = lo; t < hi; t += 0.5) if (!near(t)) sec += 0.5;
    if (sec < 20 || E.filter(function (t) { return t > lo && t < hi && !near(t); }).length / sec >= 0.35) return clips;
    return clips.map(function (c) {
      if (c.fault || hits.filter(function (t) { return t >= c.start && t <= c.end; }).length < 4) return c;
      const next = Math.min.apply(null, clips.map(function (d) { return d.start > c.start ? d.start - 0.5 : Infinity; }));
      let l = -1, k = 0;
      for (let i = 0; i < E.length; i++) {
        const t = E[i];
        if (t < c.start) continue;
        if (t <= c.end) { l = t; continue; }
        if (l < 0 || t - l > 2.1 || t > next || t > c.end + 20) break;
        if ((arms || []).some(function (a) { return a[2] && a[0] > c.end - 1 && a[0] < t; })) break;   // 次のサーブ
        l = t; k++;
      }
      if (k < 2 || Math.min(next, l + 0.5) <= c.end) return c;
      const o = Object.assign({}, c, { end: Math.min(next, l + 0.5) });
      o.hits = hits.filter(function (t) { return t >= o.start && t <= o.end; }).length;
      return o;
    });
  }

  /* 試合の途中だと分かる区間。返り値は clips と同じ並びの true / false。練習とみなして外す前に確かめる。
       ・手前の選手のサーブで始まる、または前に手前のサーブが 2 本以上ある
       ・相手のサーブを受けるとき、手前の選手は 1 ポイントごとに右と左へ交互に立つ（真ん中から 1.6 m 以上）。その並びの中にある
     公開の試合 31 本で、練習とみなして外した 4 本・15 区間は、全部が本物のポイントを含んでいた
     （45 秒つづいたラリー、打球音の小さい屋内、となりのコートの球が飛び続ける会場での相手のサービスゲーム）。
     spots は 0.5 秒ごとの [体の真ん中の x × 横÷縦, 一番下の y, 体の高さ] */
  const STAND_M = 1.6, STAND_RUN = 3;
  /* 45 秒以上、休みなく続く打ち合い。2 人で打ち合えば 1.5 秒に 1 打ほどなので、1 秒に 0.6 打より少なければ練習ではなく、
     ポイントと次のポイントがつながった区間（公開の試合 2 本で 0.40・0.52 打。どちらも本物のポイントを含んでいた） */
  function longRally(c) { const d = c.end - c.start; return d >= 45 && (c.hits || 0) >= Math.max(20, 0.6 * d); }
  function inMatch(clips, arms, spots, court, aspect) {
    const serves = (arms || []).filter(function (a) { return a[2]; });
    const ok = clips.map(function (c) {
      return serves.some(function (a) { return a[0] > c.start - 2 && a[0] < c.start + 5; }) || serves.filter(function (a) { return a[0] < c.start; }).length >= 2;
    });
    if (!court || !spots || !spots.length) return ok;
    const side = netDistance(court, true);
    const at = clips.map(function (c) {
      const v = [];
      for (let i = Math.round(c.start * 2); i < (c.start + 3) * 2; i++) if (spots[i] && spots[i].length) v.push(side(spots[i][0] / (aspect || 16 / 9), spots[i][1]));
      v.sort(function (x, y) { return x - y; });
      const m = v.length ? v[v.length >> 1] : 0;
      return Math.abs(m) >= STAND_M && Math.abs(m) <= FOOT_WIDE ? Math.sign(m) : 0;
    });
    // 左右が交互に続くところ。間が 1 分より空いたら別に数える
    for (let i = 0; i < clips.length; i++) {
      let j = i;
      while (at[j] && j + 1 < clips.length && at[j + 1] === -at[j] && clips[j + 1].start - clips[j].start < 90) j++;
      if (j - i + 1 >= STAND_RUN) for (let k = i; k <= j; k++) ok[k] = true;
      i = Math.max(i, j - 1);
    }
    return ok;
  }

  // 試合前の打ち合いの終わり（秒）。動画の頭から 3 分以上、球が休みなく飛び続けていて、サーブで始まる区間がほとんど無いときだけ返す。
  // 頭の 3 分のうち球が飛んでいる割合（3 秒きざみ）: 打ち合い 2 本は 0.65・0.72、試合 17 本は 1 本を除いて 0.57 以下。
  // その 1 本（0.65）は、手前の選手のサーブが並んでいるので分かれる。無い・決められないときは 0
  function warmupEnd(clips, arms, fly, court, dur) {
    if (!clips || !arms || !court || !fly || !fly.length || !(dur >= 300)) return 0;
    const F = courtFlights(fly, court);
    const dens = function (a, w) {
      let k = 0; const m = Math.round(w / 3);
      for (let u = 0; u < m; u++) if (F.some(function (f) { return f[1] > a + u * 3 && f[0] < a + u * 3 + 3; })) k++;
      return k / m;
    };
    const served = function (c) { return arms.some(function (a) { return a[0] > c.start - 2 && a[0] < c.start + 5; }); };
    if (dens(0, 180) < 0.62) return 0;
    let t = 180;
    // 1 分半の窓で見ていき、球が途切れるか、1 分のうちに手前のサーブが 2 本出たら終わり。
    // すぐ相手のサービスゲームが始まると行き過ぎるので、45 秒戻す（打ち合いの直後に試合 19 本をつないだ想定で、外した本物のポイントは 0）
    while (t + 15 <= dur && dens(t - 75, 90) >= 0.5 && arms.filter(function (a) { return a[0] > t - 45 && a[0] < t + 15; }).length < 2) t += 15;
    t -= 45;
    const c = clips.filter(function (x) { return x.end <= t; });
    if (c.length && c.filter(served).length / c.length >= 0.3) return 0;
    return t > 900 || dur - t < 240 ? 0 : t;   // 15 分より長い・残りがほとんど無いなら、試合前ではなく練習の動画。外さない
  }

  // ===== 「今ラリー中か」を 1 秒ごとに当てる小さなモデル =====
  // いつもの方法は規則を足してきたので、初めての会場・撮り方で外れやすい（打球音が入っていない動画では 1 本も切れない）。
  // 飛んでいる球・打球音・サーブの手・手前の選手の動きをまとめて見るモデル（ロジスティック回帰、cut/rally_model.js）で区間を作り、
  // いつもの方法とあまり重ならない動画だけ、そちらに切り替える。重なる動画は、始まりと終わりが正確ないつもの方法のまま
  const RALLY_AGREE = 0.5;                 // 重なり（両方がラリーと言う秒数 ÷ どちらかが言う秒数）がこれより小さければ切り替える
  // 低い位置: 重なり 0.48〜0.63 の 4 本は切り替えたほうが、始まりと終わりが合うポイントが多く（21→29・3→6・7→8・3→7）、要らない場面も減る。
  // 0.72・0.78 の 2 本（自分たちの試合）はいつもの方法のほうが良い（19 対 12・19 対 16）
  const RALLY_AGREE_LOW = 0.65;
  const RALLY_SHIFT = [-5, -2, 2, 5];      // 前後のこの秒数ずらした所の手がかりも見る
  // 手前の選手が画面から外れて動きが分からない秒。0 にすると「立ち止まっている＝合間」と同じ扱いになり、ラリーが途切れる。
  // 夜の試合（28% の時間で選手が見えない）で 8 割以上入る数 31 → 34 / 46、他の動画では変わらないか少し良い
  const MOVE_UNKNOWN = 0.1;
  // 1 秒ごとの手がかり。move は 0.5 秒ごとの手前の選手の動き（体の高さに対する割合、-1 は不明）
  function rallyFeatures(F, hits, weak, arms, move, dur) {
    const gs = F.map(function (f) { return f[0]; });
    const ev = function (a, t, w) { let k = 0; for (let i = 0; i < a.length; i++) if (a[i] >= t - w && a[i] < t + w) k++; return k; };
    const rate = function (a) { return Math.max(0.3, a.length / dur * 10); };
    const rg = rate(gs), rh = rate(hits), rw = rate(weak), X = [];
    for (let s = 0; s < dur; s++) {
      const t = s + 0.5;
      let cov = 0, m = 0, n = 0;
      F.forEach(function (f) { cov += Math.max(0, Math.min(f[1], t + 3) - Math.max(f[0], t - 3)); });
      for (let k = 2 * s; k < 2 * s + 2; k++) if (move && move[k] >= 0) { m += move[k]; n++; }
      X.push([Math.sqrt(ev(gs, t, 1.5)), Math.sqrt(ev(gs, t, 4)), Math.sqrt(ev(gs, t, 8) / rg),
        Math.sqrt(ev(hits, t, 1.5)), Math.sqrt(ev(hits, t, 4)), Math.sqrt(ev(hits, t, 8) / rh), Math.sqrt(ev(weak, t, 4) / rw),
        cov / 6, n ? Math.min(m / n, 0.5) : (move ? MOVE_UNKNOWN : 0),
        arms.some(function (a) { return a[2] && a[0] > t - 3 && a[0] < t + 1; }) ? 1 : 0,
        arms.some(function (a) { return a[2] && a[0] > t - 8 && a[0] < t - 2; }) ? 1 : 0]);
    }
    return X;
  }
  // 体の形と音の強さの手がかり（1 秒ごとに 9 個）。撮り方や体の検出の癖で値の大きさが変わるので、体の 7 個は動画ごとに真ん中と幅をそろえる
  // body: 1 秒 fps コマの [両手の間, 肩の幅, 足の幅, 腰の低さ, 手の高さ, 体の高さ]（BODY_NONE は不明）。wsp: 手首の速さ（-1 は不明）
  const BODY_NONE = -9;
  function rallyExtra(prep, body, wsp, fps, dur) {
    if (!prep || !body || !body.length || !wsp) return null;
    const at = function (a, q) { if (!a.length) return 0; const i = q * (a.length - 1), k = Math.floor(i); return a[k] + (a[Math.min(k + 1, a.length - 1)] - a[k]) * (i - k); };
    const up = function (a) { return a.sort(function (x, y) { return x - y; }); };
    const hm = at(up(body.map(function (b) { return b[5]; }).filter(function (h) { return h > 0; })), 0.5) || 1;
    const n = Math.ceil(dur), cols = [[], [], [], [], [], [], []];
    for (let s = 0; s < n; s++) {
      const a = Math.round(s * fps), b = Math.round((s + 1) * fps);
      const w = wsp.slice(a, b).filter(function (x) { return x >= 0; });
      cols[0].push(w.length ? Math.min(2, Math.max.apply(null, w)) : null);
      for (let j = 0; j < 6; j++) {
        let q = 0, k = 0;
        for (let i = a; i < b && i < body.length; i++) {
          const x = body[i][j];
          if (x === undefined || x === BODY_NONE || (j === 5 && !(x > 0))) continue;
          q += j === 5 ? Math.log(x / hm) : x; k++;
        }
        cols[j + 1].push(k ? q / k : null);
      }
    }
    const norm = cols.map(function (c) {
      const g = up(c.filter(function (x) { return x !== null; })), m = at(g, 0.5);
      const f = up(c.map(function (x) { return x === null ? m : x; }).slice()), d = Math.max(1e-3, at(f, 0.75) - at(f, 0.25)), mid = at(f, 0.5);
      return c.map(function (x) { return Math.max(-3, Math.min(3, ((x === null ? m : x) - mid) / d)); });
    });
    const P = prep.prominence, hop = prep.duration / P.length, loud = [];
    for (let s = 0; s < n; s++) {
      const w = Array.from(P.subarray(Math.floor(s / hop), Math.floor((s + 1) / hop))).sort(function (x, y) { return y - x; }), k = Math.min(5, w.length);
      loud.push(k ? [w[0], w.slice(0, 5).reduce(function (x, y) { return x + y; }, 0) / k] : [0, 0]);
    }
    const top = Math.max(1, at(up(loud.map(function (x) { return x[0]; })), 0.9));
    return loud.map(function (x, s) { return norm.map(function (c) { return c[s]; }).concat([Math.max(-1, x[0] / top), Math.max(-1, x[1] / top)]); });
  }
  // 使う重み: 体の形と音の強さもある時は全部使うもの、無ければカメラが高い時だけ、いろいろな会場で学習したもの
  // コートの白線を見つけられなかった動画: コートの広さで球を絞れないので、画面全体を「コート」とみなす。
  // 隣のコートの球や揺れる木も「飛んでいる球」に数えてしまうので、球を使うモデル（full）と使わないモデル（blind）を半分ずつ混ぜる。
  // コートが見つからなかったことにした調整用 36 本・384 ポイントで、余計な区間 67→41、正しく切れた数 358→364
  const NO_COURT = [[-1, 1], [2, 1], [2, 0], [-1, 0]];
  function mixRally(A, B) {
    const K = B.k, KA = A.k || 11, sa = [0].concat(A.shift || RALLY_SHIFT), sb = [0].concat(B.shift || RALLY_SHIFT);
    const S = sb.concat(sa.filter(function (d) { return sb.indexOf(d) < 0; })), n = S.length * K;
    const w = new Array(n).fill(0), mu = new Array(n).fill(0), sd = new Array(n).fill(1);
    let w0 = 0;
    [[A, KA, sa], [B, K, sb]].forEach(function (q) {
      const m = q[0], k = q[1];
      w0 += m.w0 / 2;
      q[2].forEach(function (d, j) {
        const J = S.indexOf(d) * K;
        for (let i = 0; i < k; i++) { const c = m.w[j * k + i] / m.sd[j * k + i] / 2; w[J + i] += c; w0 -= c * m.mu[j * k + i]; }
      });
    });
    return { w0: w0, bias: B.bias, sw: B.sw, k: K, shift: S.slice(1), w: w, mu: mu, sd: sd };
  }
  /* 球がほとんど見えない動画（画質・金網・低く斜めの撮り方など。1 分に BALLS_MIN 本未満）では、球を使わずに学習した blind に替える。
     高さ 1.5 m 未満では、打球音だけの方法の方がポイントを落とさないので替えない */
  const BALLS_MIN = 3;
  function fewBalls(src) { return !!(src && src.fly && src.court) && courtFlights(src.fly, src.court).length < src.dur / 60 * BALLS_MIN; }
  function forBalls(M, src) {
    if (!M || !M.blind || !src || !src.extra || src.near || src.nocourt || !fewBalls(src)) return M;
    return M.unseen || (M.unseen = Object.assign({}, M, { full: M.blind, high: M.blind, blind: null, any: null, nearMix: null, noBalls: true }));
  }
  function rallyModel(M, src) {
    if (src.nocourt) return M.any || (M.any = M.blind ? mixRally(M.full, Object.assign({}, M.blind, { bias: M.full.bias })) : mixRally(M, M.full));
    if (src.near) return src.extra && M.near ? M.nearMix || (M.nearMix = mixRally(M, M.near)) : M;   // 高さ 1.5 m 未満
    return (src.extra && M.full) || (!src.low && M.high) || M;
  }
  // コートが見つからない動画の区間。体の動き・飛んでいる球・打球音からラリー中を見分ける。作れなければ null（打球音だけの方法に戻る）
  function noCourtClips(src, M) {
    if (!M || !M.full || !src || !src.extra || !src.arms) return null;
    src = Object.assign({}, src, { low: true, nocourt: true, court: NO_COURT });
    let c = rallyClips([], src, M);
    if (!c || !c.length) return null;
    c = footFaults(loneServes(c, src.arms, src.hits, src.dur, src.court), src.arms, true, src.court);
    c = startsAtMove(returnFaults(c, src.arms, src.move, src.spots), src.move, src.arms, src.hits);
    return endsAtRhythm(c, src.hits, src.weak, src.arms);
  }
  function rallyInput(F, src, M) {
    const X = rallyFeatures(F, src.hits, src.weak, src.arms || [], src.move, src.dur);
    return M.k > 11 ? X.map(function (x, i) { return x.concat(src.extra[Math.min(i, src.extra.length - 1)]); }) : X;
  }
  // 手がかり → ラリーの区間 [始まり, 終わり]。M = { w0, w: [55 個], mu, sd, bias, sw }
  // 1 秒ごとの「ラリー中らしさ」（対数オッズ）
  function rallyScores(X, M) {
    const K = M.k || 11;
    return X.map(function (_, i) {
      let z = M.w0 + M.bias;
      [0].concat(M.shift || RALLY_SHIFT).forEach(function (d, j) {
        const x = X[i + d];
        for (let k = 0; k < K; k++) { const q = j * K + k; z += M.w[q] * ((x ? x[k] : 0) - M.mu[q]) / M.sd[q]; }
      });
      return Math.max(-9.21, Math.min(9.21, z));
    });
  }
  function rallySegments(X, M) {
    const lo = rallyScores(X, M), n = lo.length;
    if (!n) return [];
    // 出入りに sw の手間賃をかけて、細切れにならない一番もっともらしい並びを選ぶ
    let a = 0, b = lo[0] - M.sw; const back = [[0, 1]];
    for (let i = 1; i < n; i++) {
      const s0 = a >= b - M.sw ? 0 : 1, s1 = b >= a - M.sw ? 1 : 0;
      const na = Math.max(a, b - M.sw), nb = Math.max(b, a - M.sw) + lo[i];
      back.push([s0, s1]); a = na; b = nb;
    }
    let s = b > a ? 1 : 0; const on = new Array(n);
    for (let i = n - 1; i >= 0; i--) { on[i] = s; s = back[i][s]; }
    const out = [];
    for (let i = 0; i < n; i++) if (on[i]) { let j = i; while (j < n && on[j]) j++; if (j - i >= 2) out.push([Math.max(0, i - 0.5), Math.min(n, j + 0.5)]); i = j; }
    return out;
  }
  // すぐ後ろ（1 秒以内）に続く短い区間（4 秒以下）は、同じポイントが割れたもの。つなぐ
  function joinShort(clips) {
    const out = [];
    (clips || []).forEach(function (c) {
      const p = out[out.length - 1];
      if (p && !p.fault && !c.fault && c.start - p.end <= 1 && Math.min(c.end - c.start, p.end - p.start) <= 4) {
        out[out.length - 1] = Object.assign({}, p, { end: Math.max(p.end, c.end), hits: (p.hits || 0) + (c.hits || 0) });
      } else out.push(c);
    });
    return out;
  }
  /* 低い位置: 手前の選手が画面から外れるとラリーの判定が途切れ、始まりが遅れる。区間の頭の打球から 1.6 秒以内の間隔で
     さかのぼれる打球があれば、そこ（0.8 秒前）から始める。最大 6 秒・前の区間には重ねない。
     夜の試合 44 ポイントで 8 割以上入る数 28 → 32、他の低い位置 13 本でも悪くならない。高い位置では要らない場面が増えるので使わない */
  function startsByHits(R, hits) {
    R.forEach(function (c, i) {
      const lo = i ? R[i - 1].end : -Infinity, from = c.start;
      let l = hits.find(function (t) { return t >= from - 0.5 && t <= c.end; });
      if (l === undefined || l >= from + 1.6) return;
      for (;;) {
        const q = hits.filter(function (t) { return t < l - 0.45 && t >= l - 1.6; }).pop();
        if (q === undefined || q < from - 6 || q < lo) break;
        l = q;
      }
      c.start = Math.max(0, lo, Math.min(from, l - 0.8));
    });
    return R;
  }
  /* 低い位置: 区間の頭 8 秒の中に、足を止めた手前のサーブがあれば、その 1.5 秒前から始める。サーブ前にボールをつく音を打球と見て、
     始まりが前に延びるのを直す。低い位置 8 本で始まりが変わった 6 か所はどれも正解に近づき、入らなくなったポイントは無い */
  function startsAtServe(R, arms) {
    R.forEach(function (c) {
      const a = (arms || []).find(function (q) { return q[2] && q[0] > c.start + 1.5 && q[0] < Math.min(c.start + 8, c.end - 1.5); });
      if (a) c.start = a[0] - 1.5;
    });
    return R;
  }
  /* 低い位置: 打球音も飛ぶ球も QUIET_GAP 秒途切れたら、ポイントはそこで終わり。最後の音・球のあとは QUIET_TAIL 秒まで。
     ただし、ふだんから音も球も少ししか拾えない動画（区間の中で毎秒 QUIET_RATE 個未満）では、途切れても終わったとは言えないので何もしない。
     途切れている間も「ラリー中らしさ」の平均が QUIET_ALIVE 以上なら、拾えなかっただけなので切らない */
  const QUIET_GAP = 3.5, QUIET_TAIL = 2, QUIET_RATE = 1.5, QUIET_ALIVE = 0.8;
  const NEXT_HITS = 3, NEXT_SEC = 5, NEXT_SCORE = 1;
  function endsAtSilence(R, hits, F, z) {
    const all = hits.concat.apply(hits, F.map(function (f) { return [f[0], f[1]]; })).sort(function (a, b) { return a - b; });
    const within = function (s, t) { return all.filter(function (q) { return q >= s && q <= t; }); };
    let n = 0, len = 0;
    R.forEach(function (c) { n += within(c.start, c.end).length; len += c.end - c.start; });
    if (!len || n / len < QUIET_RATE) return R;
    const next = [];
    const alive = function (a, b) {
      const w = z ? z.slice(Math.floor(a), Math.ceil(b)) : [];
      return w.length > 0 && w.reduce(function (p, q) { return p + q; }, 0) >= QUIET_ALIVE * w.length;
    };
    const cut = function (c) {
      const e = within(c.start, c.end), end = c.end;
      if (e.length < 2) return;
      let i = 0;
      while (i + 1 < e.length && !(e[i + 1] - e[i] > QUIET_GAP && e[i] - c.start > 2 && !alive(e[i], e[i + 1]))) i++;
      c.end = Math.min(c.end, e[i] + QUIET_TAIL);
      // 途切れた後ろに、らしさの高い所が続いていれば次のポイント。一緒に捨てずに別の区間として残す
      if (!z || e.length - i - 1 < NEXT_HITS) return;
      const s = Math.max(c.end, e[i + 1] - 1), w = z.slice(Math.floor(s), Math.ceil(end));
      if (end - s < NEXT_SEC || w.reduce(function (p, q) { return p + q; }, 0) < NEXT_SCORE * w.length) return;
      const more = { start: s, end: end };
      next.push(more); cut(more);
    };
    R.forEach(cut);
    next.forEach(function (c) { R.push(c); });
    R.sort(function (a, b) { return a.start - b.start; });
    return R;
  }
  /* 低い位置: 手前の選手が画面の外にいる間は、ラリーの前半が抜けやすい。打球音か飛ぶ球が 3.2 秒以内に続いている限り、最大 8 秒さかのぼる。
     延ばす所の 4 割以上で選手が見えず、球が 1 本以上飛んでいる時だけ（合間のボールつきでは延ばさない） */
  function startsWhileHidden(R, hits, F, move) {
    const E = hits.concat.apply(hits, F.map(function (f) { return [f[0], f[1]]; })).sort(function (a, b) { return a - b; });
    R.forEach(function (c, i) {
      const from = i ? R[i - 1].end : 0;
      let l = E.find(function (t) { return t >= c.start && t <= c.end; });
      if (l === undefined) return;
      for (let k = E.length - 1; k >= 0; k--) {
        const t = E[k];
        if (t >= l - 0.3) continue;
        if (t < l - 3.2 || t <= from || c.start - t > 8) break;
        l = t;
      }
      let hid = 0, n = 0;
      for (let s = Math.floor(l); s < c.start; s++) { n++; if (!(move[2 * s] >= 0) && !(move[2 * s + 1] >= 0)) hid++; }
      if (l < c.start && hid / n >= 0.4 && F.some(function (f) { return f[0] >= l - 0.3 && f[0] < c.start; })) c.start = Math.max(0, from, Math.min(c.start, l - 0.8));
    });
    return R;
  }
  /* 低い位置: 手前の選手が画面の外に出たままのラリー。打球音が 0.9〜2.4 秒おきに 7 回以上続き（真ん中の間隔 1.1 秒以上。ボールつきはもっと速い）、
     その半分以上の時間で選手が見えない所。選手が見えている所まで広げると、隣のコートの打ち合いを大量に拾うのでやらない */
  function hiddenRallies(hits, move, dur) {
    const out = []; let r = [];
    const flush = function () {
      const q = r; r = [];
      if (q.length < 7) return;
      const g = q.slice(1).map(function (t, i) { return t - q[i]; }).sort(function (a, b) { return a - b; });
      let hid = 0, n = 0;
      for (let s = Math.floor(q[0]); s <= q[q.length - 1]; s++) { n++; if (!(move[2 * s] >= 0) && !(move[2 * s + 1] >= 0)) hid++; }
      if (g[g.length >> 1] >= 1.1 && hid / n >= 0.5) out.push({ start: Math.max(0, q[0] - 0.8), end: Math.min(dur, q[q.length - 1] + 1.2) });
    };
    hits.filter(function (t, i) { return !i || t - hits[i - 1] > 0.45; }).forEach(function (t) {
      const d = r.length ? t - r[r.length - 1] : 1;
      if (d < 0.9 || d > 2.4) flush();
      r.push(t);
    });
    flush();
    return out;
  }
  // 手前の選手が見えないうちに 5 秒以内途切れ、その間に打球音がある所は、同じラリー。つなぐ
  function joinHidden(clips, hits, move) {
    const out = [];
    clips.forEach(function (c) {
      const p = out[out.length - 1];
      if (p && c.start - p.end <= 5) {
        let hid = 0, n = 0;
        for (let s = Math.floor(p.end); s < c.start; s++) { n++; if (!(move[2 * s] >= 0) && !(move[2 * s + 1] >= 0)) hid++; }
        if ((!n || hid / n >= 0.5) && hits.filter(function (t) { return t > p.end - 1 && t < c.start + 1; }).length >= 2) { p.end = Math.max(p.end, c.end); return; }
      }
      out.push(Object.assign({}, c));
    });
    return out;
  }
  /* 30 秒以上なにも切り出していない所は、間にポイントがあった見込みが高い。らしさが一番高い所が 1.5 以上で球も飛んでいれば足す。
     基準を 1 に下げると、足した 9 か所のうち本物は 2 つだけ */
  function fillGaps(clips, X, F, M, dur) {
    const z = rallyScores(X, M), out = clips.slice();
    const go = function (a, b, depth) {
      if (b - a < 30 || depth > 3) return;
      let p = -1;
      for (let s = Math.ceil(a) + 6; s < b - 6 && s < z.length; s++) if (p < 0 || z[s] > z[p]) p = s;
      if (p < 0 || z[p] < 1.5) return;
      let l = p, r = p;
      while (l - 1 > a + 2 && z[l - 1] >= z[p] - 1.5) l--;
      while (r + 1 < b - 2 && z[r + 1] >= z[p] - 1.5) r++;
      const pad = r - l + 2 < 3 ? 1 : 0, c = { start: l - 0.5 - pad, end: r + 1.5 + pad };
      if (!F.some(function (f) { return f[0] >= c.start - 1 && f[0] <= c.end + 1; })) return;
      out.push(c); go(a, c.start, depth + 1); go(c.end, b, depth + 1);
    };
    for (let i = 0; i <= clips.length; i++) go(i ? clips[i - 1].end : 0, i < clips.length ? clips[i].start : dur, 0);
    return out.sort(function (a, b) { return a.start - b.start; });
  }
  // 長い区間の途中で手前の選手が足を止めてサーブしていたら、そこから次のポイント
  function splitAtServe(clips, arms) {
    const out = [];
    clips.forEach(function (c) {
      let s = c.start;
      arms.forEach(function (a) { if (a[2] && a[0] - s >= 12 && c.end - a[0] >= 4) { out.push({ start: s, end: a[0] - 3 }); s = a[0] - 1.5; } });
      out.push({ start: s, end: c.end });
    });
    return out;
  }
  /* 低い位置: 相手（奥）のサーブで始まる短いポイント。奥のサーブは小さくて見えないので、手前の選手が 3.5 秒じっと構えたあと急に動き出した所を
     リターンとみる。近くで球が飛び、らしさが 0.3 以上（5 秒以上構えていたら -0.5 以上）で、まだ区間が無い所を足す。
     レシーブする側はポイントごとに左右が替わるので、16 秒以内に同じ所で構え直したら 1st サーブのフォルト。足さない。
     spots は 0.5 秒ごとの手前の選手の [真ん中の x, 一番下の y, 体の高さ]（どれも画面の高さに対する割合。見えない所は null） */
  function addReturns(clips, z, F, move, spots, silent, floor) {
    const out = clips.slice(), STILL = 0.1, seen = function (x) { return x >= 0; };
    const mid = function (a) { a = a.slice().sort(function (x, y) { return x - y; }); return a[a.length >> 1]; };
    const at = function (a, b) {
      const p = spots.slice(Math.round(a), Math.round(b)).filter(function (q) { return q && q[2] > 0; });
      return p.length ? [0, 1, 2].map(function (i) { return mid(p.map(function (q) { return q[i]; })); }) : null;
    };
    let last = -9;
    for (let k = 7; k < move.length - 3; k++) {
      const a = move.slice(k - 7, k).filter(seen), b = move.slice(k, k + 3).filter(seen), t = k / 2;
      if (a.length < 6 || !b.length || !(move[k] > STILL) || t - last < 3) continue;
      if (a.sort(function (x, y) { return x - y; })[Math.floor(0.8 * a.length)] > STILL || Math.max.apply(null, b) < 0.2) continue;
      last = t;
      if (out.some(function (c) { return c.end + 2 > t && c.start - 2 < t + 2; })) continue;
      let p = -1;
      for (let s = Math.max(0, Math.floor(t) - 2); s <= t + 4 && s < z.length; s++) if (p < 0 || z[s] > z[p]) p = s;
      let r = 0;   // 5 秒以上構えていたら、らしさは低くてよい
      while (r < k && move[k - 1 - r] >= 0 && move[k - 1 - r] <= 0.12) r++;
      if (p < 0 || !F.some(function (f) { return f[0] > t - 2 && f[0] < t + 3; })) continue;
      // 4.5 秒以上構えてから急に動いたら、らしさは -1.3 まででよい（動きが大きすぎるのは、別の人に移っただけ）
      const jump = Math.max.apply(null, b), sharp = r >= 9 && jump >= 0.4 && jump < 3;
      if (z[p] < Math.min(sharp ? -1.3 : 9, (r >= 10 ? -0.5 : 0.3) - (silent ? 1 : 0))) continue;
      if (floor !== undefined && z[p] < floor) continue;
      const p0 = at(k - 5, k);
      if (!p0) continue;
      let again = false;
      for (let j = k + 6; j < k + 32 && !again; j++) {
        const w = move.slice(j, j + 3);
        if (w.length < 3 || w.some(function (x) { return !(x >= 0) || x > STILL; })) continue;
        const q = at(j, j + 3);
        again = !!q && Math.hypot(q[0] - p0[0], q[1] - p0[1]) < 0.6 * p0[2];
      }
      if (!again) out.push({ start: Math.max(0, t - 2), end: Math.max(t + 3, p + 2) });
    }
    return out.sort(function (a, b) { return a.start - b.start; });
  }
  /* 高い位置でも、リターンだけで終わる短いポイントを足す。いつもの区間もモデルの区間も、サーブとリターンの 2 打だけだと短すぎて出ない。
     見分け方は低い位置と同じで、らしさ（2 つのモデルの平均）が 0 以上の所だけ。
     調整用 74 ポイントで 67 → 68・余計な区間は増えず。正解の無い公開試合も含めた 27 本で 17 か所を足し、
     映像で見ると 13 か所が本物らしく、余計が 2、見分けられないのが 2。0 未満の 4 か所は本物 1・余計 2・不明 1 だったので足さない */
  function fillReturns(clips, src, M) {
    if (!M || !src || src.low || !src.fly || !src.move || !src.spots || !src.court || !(src.dur >= RALLY_MIN)) return clips;
    const F = courtFlights(src.fly, src.court);
    if (fewBalls(src)) return clips;
    const a = rallyScores(rallyInput(F, src, M), M), b = M.full && src.extra ? rallyScores(rallyInput(F, src, M.full), M.full) : a;
    return addReturns(clips, a.map(function (x, i) { return (x + (b[i] === undefined ? x : b[i])) / 2; }), F, src.move, src.spots, false, 0);
  }
  /* 手前の選手の足が 5 秒以上ほぼ止まっている間は、ラリーではない（次のサーブを待っている）。そこで区間を 2 つに分ける。
     待ちながらラケットを回していると、球や打球音と間違えて区間がつながってしまう。
     正解つきの 358 ポイントで、これだけ止まっていたものは 0 本。相手のサーブは足が動き出す前なので、後ろの区間は 4 秒前から始める。
     後ろにはっきりしたラリー（z は 1 秒ごとの「ラリー中らしさ」）がある時だけ分ける。無ければ、終わりは今までの切り方に任せる */
  const REST_SEC = 5, REST_STILL = 0.12, REST_BLIP = 0.25, REST_RATE = 0.85, REST_TAIL = 1, REST_HEAD = 4, REST_KEEP = 2, REST_NEXT = 2;
  function restIn(move, a, b) {   // a〜b 秒で、いちばん長く止まっている所 [始, 終]
    const B = Math.min(move.length, Math.floor(b * 2));
    let best = null;
    for (let i = Math.max(0, Math.ceil(a * 2)); i < B; i++) {
      if (!(move[i] >= 0 && move[i] <= REST_STILL)) continue;
      let n = 0;
      for (let j = i; j < B && move[j] >= 0 && move[j] <= REST_BLIP; j++) {
        if (move[j] > REST_STILL) continue;
        n++;
        if (n >= REST_RATE * (j - i + 1) && (j - i + 1) / 2 >= REST_SEC && (!best || j + 1 - i > (best[1] - best[0]) * 2)) best = [i / 2, (j + 1) / 2];
      }
    }
    return best;
  }
  function splitAtRest(clips, move, z) {
    if (!clips || !move || !z) return clips;
    const next = function (a, b) { return z.slice(Math.floor(a), Math.ceil(b)).some(function (x) { return x >= REST_NEXT; }); };
    const out = [], todo = clips.slice();
    while (todo.length) {
      const c = todo.shift(), r = c.fault ? null : restIn(move, c.start, c.end);
      if (!r || !next(r[1], c.end)) { out.push(c); continue; }
      const a = Object.assign({}, c, { end: r[0] + REST_TAIL }), b = Object.assign({}, c, { start: r[1] - REST_HEAD });
      todo.unshift(b);
      if (a.end - a.start >= REST_KEEP + REST_TAIL) out.push(a);
    }
    return out;
  }
  const QUIET_HITS = 7, QUIET_FEW = 4, QUIET_BIAS = 1.5;
  // いつもの区間と重ならない動画なら、モデルの区間を返す。重なる・材料が足りないなら null
  // これより短い動画は、動画内の割合が落ち着かないので使わない（秒）。動画を 2 分ずつに切っても、使う方が正しく切れた数が多かった（1 分では変わらない）
  const RALLY_MIN = 90;
  function rallyClips(clips, src, M) {
    if (!M || !src || !src.fly || !src.move || !src.court || !(src.dur >= RALLY_MIN)) return null;
    M = forBalls(M, src);
    if (!M.noBalls && fewBalls(src)) return null;     // 球がほとんど見えていない動画では当てにならない
    M = rallyModel(M, src);
    const F = courtFlights(src.fly, src.court);
    // 音がほとんど入っていない動画の、まれな音は雑音。無いものとして扱う（リターンを足す基準も下げる）
    const silent = !!src.low && isSilent(src.hits, src.dur);
    if (silent) src = Object.assign({}, src, { hits: [], weak: [] });
    else if (src.low) {
      // 打球音が少ししか入っていない動画は、音の手がかりが無い分だけ「らしさ」が全体に低く出る。その分を足す（1 分に 7 回から効き始め、4 回以下で全部）。
      // 前は 8 回を境に一度に足していて、8.4 回・8.7 回の試合が少し静かになるだけで、いらない場面が 1.4 倍に増えるところだった
      const few = Math.min(1, (QUIET_HITS - src.hits.length / (src.dur / 60)) / (QUIET_HITS - QUIET_FEW));
      if (few > 0) M = Object.assign({}, M, { bias: M.bias + QUIET_BIAS * few });
      // カメラの近くでボールをつく音は打球に数えない
      const taps = fastTaps(src.hits), real = function (t) { return !inTaps(taps, t); };
      if (taps.length) src = Object.assign({}, src, { hits: src.hits.filter(real), weak: (src.weak || []).filter(real) });
    }
    const X = rallyInput(F, src, M), S = rallySegments(X, M);
    if (S.length < 3) return null;
    let both = 0, any = 0;
    for (let t = 0.5; t < src.dur; t++) {
      const a = clips.some(function (c) { return !c.fault && t >= c.start && t <= c.end; }), b = S.some(function (c) { return t >= c[0] && t <= c[1]; });
      if (a && b) both++;
      if (a || b) any++;
    }
    // 低い位置で体の形と音の強さも使える動画は、重なっていても必ずモデルの区間にする（当たりかたがいつもの方法より良い）
    if (any && both / any >= (src.low ? RALLY_AGREE_LOW : RALLY_AGREE) && !(src.low && src.extra)) return null;
    const R = S.map(function (c) { return { start: c[0], end: Math.min(src.dur, c[1]) }; });
    if (src.low) endsAtSilence(startsAtServe(startsWhileHidden(startsByHits(R, src.hits), src.hits, F, src.move), src.arms), src.hits, F, rallyScores(X, M));
    if (src.low) hiddenRallies(src.hits, src.move, src.dur).forEach(function (c) { if (!R.some(function (r) { return r.end > c.start && r.start < c.end; })) R.push(c); });
    // モデルが取りこぼした短いポイント: 手前のサーブのすぐ後に球が飛んでいて、次のサーブがすぐ来ない所を足す（初めての公開試合 10 本・140 区間で 97→99）
    const more = addNearServes(R, (src.arms || []).map(function (a) { return a.slice(0, 3); }), src.fly, src.court)
      .filter(function (c) { return !c.fault && !R.some(function (r) { return r.end > c.start && r.start < c.end; }); });
    let all = R.concat(more).sort(function (a, b) { return a.start - b.start; });
    if (src.low) all = splitAtServe(fillGaps(joinHidden(all, src.hits, src.move), X, F, M, src.dur), src.arms || []);
    if (src.low && src.spots) all = addReturns(all, rallyScores(X, M), F, src.move, src.spots, silent);
    all = splitAtRest(all, src.move, rallyScores(X, M));
    return all.map(function (c) {
      return { start: c.start, end: Math.min(src.dur, c.end), hits: src.hits.filter(function (t) { return t >= c.start && t <= c.end; }).length, rally: true };
    });
  }

  // 高い位置: いつもの区間の頭で「ラリー中らしさ」が 0 に届かない所（ボールつき・構え）を、2 秒だけ残して削る
  function trimHeads(clips, src, M) {
    if (!M || !M.high || !src || src.low || !src.fly || !src.move || !src.court || !(src.dur >= 240)) return clips;
    const F = courtFlights(src.fly, src.court);
    if (fewBalls(src)) return clips;
    M = rallyModel(M, src);
    const z = rallyScores(rallyInput(F, src, M), M);
    return clips.map(function (c) {
      if (c.fault) return c;
      const q = Math.min(z.length, Math.ceil(c.end)) - 1;
      let p = Math.max(0, Math.floor(c.start));
      while (p < q && z[p] < 0) p++;
      return p < q && p - 2 > c.start && c.end - (p - 2) >= 2.5 ? Object.assign({}, c, { start: p - 2 }) : c;
    });
  }

  /* 相手の 1st サーブのフォルトが頭に付いた区間: 「ラリー中らしさ」が一度上がって AGAIN_LOW 以下まで下がり、8 秒以内に前の山より AGAIN_UP 以上高く上がる。
     その谷から始める。サーブの打ち直しには 5 秒はかかるので、それより手前の谷は見ない（本物のサーブの頭を削った）。
     調整用（得点表示つきの公開試合 4 本を含む）で、2.7m 以上の前が 4 秒より長い区間 12 → 8 本、正しく切れた数は同じ */
  const AGAIN_MIN = 5, AGAIN_MAX = 13, AGAIN_LOW = -0.2, AGAIN_UP = 1;
  /* 高い位置で、いつもの方法が選んだ区間はラリーの途中で終わることがある（モデルの区間に切り替わらなかった動画）。
     調整用の 2.7m 以上 120 ポイントで、正しく切れた数 109 → 112・途中で切れる 7 → 4。1.5〜2.5 のどれでも同じ */
  const STILL_ON = 2;
  // 区間の前後の、ラリー中らしくない所を削る。体の形と音の強さの手がかり（src.extra）がある動画だけ
  // 高さ 1.5 m 未満（src.near）では、本物の端まで削れることがあるので使わない
  // 低い位置は点数 0 未満を削って前後 1 秒残す。高い位置は -0.5 未満を削って 2 秒残す（きつくすると本物のポイントが欠けた）
  // 見つけたサーブ（c.serve）は残す
  function trimIdle(clips, src, M) {
    if (!M || !M.full || !src || src.near || !src.extra || !src.fly || !src.move || !src.court) return clips;
    M = forBalls(M, src);
    const F = courtFlights(src.fly, src.court), z = rallyScores(rallyInput(F, src, M.full), M.full), z0 = src.low || !M.w ? null : rallyScores(rallyInput(F, src, M), M);
    const th = src.low ? 0 : -0.5, pad = src.low ? 1 : 2;
    return clips.map(function (c) {
      if (c.fault) return c;
      const a = Math.max(0, Math.floor(c.start)), b = Math.min(z.length, Math.ceil(c.end)) - 1;
      let p = a, q = b;
      while (p <= b && z[p] < th) p++;
      while (q >= a && z[q] < th) q--;
      if (p > q) return c;
      let s = Math.max(c.start, p - pad);
      if (c.serve !== undefined && c.serve >= c.start) s = Math.min(s, Math.max(c.start, c.serve - 1));
      let e = Math.min(c.end, q + 1 + pad);
      // 頭に付いた 1st サーブのフォルト: 谷の後から始める
      let again = -1;
      for (let t = p + AGAIN_MIN; t <= Math.min(p + AGAIN_MAX, q - 2); t++) {
        const pre = Math.max.apply(null, z.slice(p, t)), post = Math.max.apply(null, z.slice(t + 1, Math.min(q, t + 8) + 1));
        if (z[t] <= AGAIN_LOW && post - z[t] >= 2 && post >= pre + AGAIN_UP) again = t;
      }
      if (again >= 0) s = Math.max(s, again + 1);
      // 高い位置: 2 つのモデルがどちらもラリー中と見ている間は終えない
      if (z0) {
        const next = Math.min.apply(null, clips.map(function (d) { return d.start > c.start ? d.start - 1 : Infinity; }));
        let k = Math.ceil(e) - 1;
        while (k + 1 < z.length && Math.min(z[k + 1], z0[k + 1]) >= STILL_ON) k++;
        if (k > e) e = Math.max(e, Math.min(next, src.dur, k + 1));
      }
      if (e - s < 3 || (s === c.start && e === c.end)) return c;
      const o = Object.assign({}, c, { start: s, end: e });
      if (again >= 0) { delete o.serve; delete o.core; }
      return o;
    });
  }

  /* 終わった後が長い区間を切る。「ラリー中らしさ」が、その区間の一番高い所の TAIL_DROP 倍を最後に超えてから TAIL_KEEP 秒だけ残す。
     隣のコートの音や球で点数が 0 の少し上に残り、区間が 5〜15 秒続くことがある。0 を境目にした trimIdle では切れない。
     2 つのモデル（体の形を使うもの・使わないもの）の高い方を見て、両方が下がった時だけ切る。片方だけだと、手前の選手が画面から出た時に途中で切れる。
     調整用 242 区間で、ポイントの後が 4 秒より長いもの 45 → 29 本、正しく切れた数は同じ（0.2〜0.3 倍・2.5〜3.5 秒のどれでも減らない） */
  const TAIL_DROP = 0.25, TAIL_KEEP = 3;
  function cutTails(clips, src, M) {
    if (!M || !M.full || !src || !src.extra || !src.fly || !src.move || !src.court || !(src.dur >= RALLY_MIN)) return clips;
    M = forBalls(M, src);
    const F = courtFlights(src.fly, src.court), a = rallyScores(rallyInput(F, src, M.full), M.full), b = rallyScores(rallyInput(F, src, M), M);
    const z = a.map(function (x, i) { return Math.max(x, b[i]); });
    // 「ラリー中らしさ」がずっとマイナスで、打球音もコートの上を飛ぶ球も無い区間は、何も起きていない所。外す
    const alive = function (c) {
      return Math.max.apply(null, z.slice(Math.max(0, Math.floor(c.start)), Math.floor(c.end) + 1)) >= 0 ||
        (src.hits || []).some(function (t) { return t >= c.start && t <= c.end; }) || F.some(function (f) { return f[0] < c.end && f[1] > c.start; });
    };
    return clips.filter(function (c) { return c.fault || alive(c); }).map(function (c) {
      if (c.fault) return c;
      const s = Math.max(0, Math.floor(c.start)), w = z.slice(s, Math.floor(c.end) + 1), top = Math.max.apply(null, w);
      if (!(top > 0)) return c;
      let q = w.length - 1;
      while (w[q] < TAIL_DROP * top) q--;
      const e = s + q + 1 + TAIL_KEEP;
      return e < c.end ? Object.assign({}, c, { end: e }) : c;
    });
  }

  /* 球がもう飛んでいないのに、選手の動きや物音だけで点数が高いまま続く後ろを切る（高さ 1.5〜2.7 m）。
     最後に飛んだ球から何秒待つかは動画ごとに決める: ラリー中（点数 BALL_Z より上）に球が途切れていた長さの 95% の所。球が見えにくい動画では長く待つ。
     その後に、区間の一番高い点数の BALL_TOP 倍を超える所があれば切らない。
     切る所の直前・直後に大きい打球音があれば、球を見失っただけでまだ続いているので、音のたびに BALL_HIT[2] 秒待つ。
     調整用 119 ポイントで、ポイントの後が 301 → 251 秒、正しく切れた数・見逃しは同じ。2.7 m 以上は奥の球を見失いやすく、減るのは 15 秒だけで本物を 1 つ欠いたので使わない */
  const BALL_Z = 2, BALL_Q = 0.95, BALL_MIN = 2.5, BALL_MAX = 6, BALL_TOP = 0.6, BALL_CUT = 1, BALL_HIT = [0.5, 1, 2];
  function endsAfterBall(clips, src, M) {
    if (!M || !M.full || !src || !src.low || !src.extra || !src.fly || !src.move || !src.court || !(src.dur >= RALLY_MIN) || fewBalls(src)) return clips;
    const F = courtFlights(src.fly, src.court), z = rallyScores(rallyInput(F, src, M.full), M.full), gap = [];
    // c の始まりから t までに飛んだ、最後の球の終わり（無ければ null）
    const last = function (c, t) { let e = null; F.forEach(function (f) { if (f[0] < t && f[1] > c.start && (e === null || f[1] > e)) e = f[1]; }); return e; };
    clips.forEach(function (c) {
      if (c.fault) return;
      for (let t = Math.floor(c.start) + 2; t < Math.min(z.length, Math.floor(c.end)); t++) {
        if (z[t] > BALL_Z) { const e = last(c, t + 0.5); gap.push(Math.max(0, t + 0.5 - (e === null ? c.start : e))); }
      }
    });
    if (gap.length <= 20) return clips;
    gap.sort(function (a, b) { return a - b; });
    const wait = Math.min(BALL_MAX, Math.max(BALL_MIN, gap[Math.floor((gap.length - 1) * BALL_Q)]));
    return clips.map(function (c) {
      const l = c.fault ? null : last(c, c.end);
      if (l === null) return c;
      let e = l + wait;
      (src.hits || []).forEach(function (h) { if (h > l && h < c.end && h > e - BALL_HIT[1] && h <= e + BALL_HIT[0]) e = Math.max(e, h + BALL_HIT[2]); });
      const s = Math.max(0, Math.floor(c.start)), top = Math.max.apply(null, z.slice(s, Math.floor(c.end) + 1));
      if (c.end - e < BALL_CUT) return c;
      if (z.slice(Math.ceil(e), Math.floor(c.end) + 1).some(function (v) { return v > BALL_TOP * top; })) return c;
      return Object.assign({}, c, { end: e });
    });
  }

  /* 高さ 1.5 m 未満の尻尾: 「ラリー中らしさ」が DEAD_Z 以下のまま小さい打球音も無く終わる所は、DEAD_KEEP 秒だけ残して切る。
     調整用 96 ポイントで 7 区間が 0.5〜2.6 秒短くなり、正しく切れた数・早切れは同じ。残すのを 1.5 秒にしたり、聞く音を大きい音だけにすると、ポイントの終わりが映らない所が増えた */
  const DEAD_Z = -1.5, DEAD_KEEP = 2;
  function cutDead(clips, src, M) {
    if (!M || !src || !src.fly || !src.move || !src.court || !(src.dur >= RALLY_MIN)) return clips;
    const z = rallyScores(rallyInput(courtFlights(src.fly, src.court), src, M), M);
    return clips.map(function (c) {
      if (c.fault) return c;
      let i = Math.min(z.length, Math.ceil(c.end));
      while (i - 1 > c.start && z[i - 1] <= DEAD_Z) i--;
      (src.weak || []).forEach(function (t) { if (t >= c.start && t <= c.end) i = Math.max(i, t); });
      const e = i + DEAD_KEEP;
      return c.end - e >= 0.5 && e - c.start >= 3 ? Object.assign({}, c, { end: e }) : c;
    });
  }

  /* 切り出した区間のうち、ポイントが入っていないもの（歩き・ボール拾い・ボール出し）の印。区間ごとに true / false。
     打球音・飛んでいる球・手前の選手・「ラリー中らしさ」に、奥の選手のあたりの動き（Play の motion.far）を足して見る。
     奥の動きを足さないと、本物を失わずに外せる空の区間は 7 本 → 1 本に減る。 src.extra（体の形と音の強さ）は高さに関わらず要る */
  function deadClips(clips, src, motion, M) {
    const none = clips.map(function () { return false; }), K = M && M.dead;
    if (!K || !M.full || !src || !src.extra || !src.fly || !src.move || !src.court || !motion || !motion.far || !motion.steps.length || !(src.dur >= RALLY_MIN) || fewBalls(src)) return none;
    const z = deadScores(clips, src, motion, M);
    return clips.map(function (c, i) { return !c.fault && z[i] < K.th; });
  }
  /* 手前のコートに選手がいない区間（チェンジコート・ポイントのあと・となりのコートの打ち合い）の印。区間ごとに true / false。
     手前の選手がネットから ABSENT.back m 以上手前・コートの中央から side m 以内に見えたコマ（0.5 秒ごと）を数え、
     始まりの 4 秒に 1 コマ以下で、区間全体でも 7 割以下のものを選ぶ。ふだん（7 割以上の区間）は始まりに見えている動画でだけ使う。
     目の高さ（1.5 m 未満）の動画は、手前の選手が画面の外で打つことがあるので使わない（src.near）。
     公開の試合と自分の試合で、当てはまったのは余計な区間 14 本・本物 0 本（本物は 491 本）。
     始まりの 4 秒の立ち位置（中央値）がサービスライン（ネットから box m）より前の区間も選ぶ。ポイントは後ろで始まるので、
     そこにいるのはボールを拾う・握手をする・歩いている場面（余計 7 本・本物 0 本。本物で一番前は 7.8 m）。
     外すのは len 秒以下の区間だけ。iPhone の体の検出（Vision）は手前の選手を見失うことが多く、ダブルスでは前衛を手前の選手と見るので、
     長さを見ないと iPhone の値で本物（9〜20 秒）が 3 本消えた。「いない」の方は、選手が見えているコマが seen 以上の動画だけで使う */
  const ABSENT = { back: 5, side: 8.8, head: 8, few: 1, most: 0.7, usual: 0.7, clips: 4, box: 6.4, len: 7, seen: 0.75 };
  function absentClips(clips, src) {
    const none = clips.map(function () { return false; }), A = ABSENT;
    if (!src || !src.court || !src.spots || src.near) return none;
    const back = netDistance(src.court), side = netDistance(src.court, true);
    const inBox = clips.map(function (c) {
      const k = Math.floor(c.start * 2), d = src.spots.slice(k, k + A.head).filter(function (p) { return p && p[2] > 0; }).map(function (p) { return back(p[0] * 9 / 16, p[1]); }).sort(function (a, b) { return a - b; });
      return !c.fault && c.end - c.start <= A.len && d.length >= A.head / 2 && d[d.length >> 1] < A.box;
    });
    const here = src.spots.map(function (p) { return p && p[2] > 0 && back(p[0] * 9 / 16, p[1]) >= A.back && Math.abs(side(p[0] * 9 / 16, p[1])) <= A.side ? 1 : 0; });
    const sum = function (a) { return a.reduce(function (x, y) { return x + y; }, 0); };
    const w = clips.map(function (c) { return here.slice(Math.floor(c.start * 2), Math.floor(c.end * 2)); });
    const live = w.filter(function (_, i) { return !clips[i].fault; });
    if (live.length < A.clips) return none;
    if (src.spots.filter(function (p) { return p && p[2] > 0; }).length < A.seen * src.spots.length) return inBox;
    if (live.filter(function (x) { return sum(x.slice(0, A.head)) >= 3; }).length < A.usual * live.length) return inBox;
    return clips.map(function (c, i) { return inBox[i] || !c.fault && c.end - c.start <= A.len && w[i].length > 0 && sum(w[i].slice(0, A.head)) <= A.few && sum(w[i]) <= A.most * w[i].length; });
  }
  /* 選手の歩き方から、ポイントではない区間（コートに歩いて入ってくる・ネット際にいる・握手・ポイント後の軽い返球）を見分ける印。区間ごとに true / false。
     余る区間を写真で見ると、構えて止まる時間がなく、一方向へゆっくり歩いている場面がほとんどだった。
     deadClips の 29 個の手がかりに、手前の選手の位置の動き方 18 個（walkMoves）を足し、たくさんの決定木の多数決（M.walk）で決める。
     調整用（1.5 m 以上 36 本、軌跡 5 通り、会場ごとに抜いて採点）で空 112 本中 24・本物 0、テスト用で空 140 本中 41・本物 0（「不在」だけだと 18 と 18）。
     目の高さ（1.5 m 未満）の動画は、選手が画面の外で打つので使わない */
  function walkClips(clips, src, motion, M) {
    const none = clips.map(function () { return false; }), K = M && M.walk;
    if (!K || !M.dead || !M.full || !src || src.near || !src.extra || !src.fly || !src.move || !src.spots || !src.court || !motion || !motion.far || !motion.steps.length || !(src.dur >= RALLY_MIN) || fewBalls(src)) return none;
    const p = walkScores(clips, src, motion, M);
    return clips.map(function (c, i) { return !c.fault && p[i] < K.th; });
  }
  function walkScores(clips, src, motion, M) {
    const A = deadInputs(clips, src, motion, M);
    return treeVotes(M.walk, clips.map(function (c, i) { return A[i].concat(walkMoves(c, src)); }));
  }
  // 決定木の多数決（0〜1）。分からない値はふだんの値（med）とみなす
  function treeVotes(K, X) {
    const T = K.trees || (K.trees = growTrees(K));
    return X.map(function (v) {
      const x = v.map(function (q, j) { return q === q && q !== null ? q : K.med[j]; });
      return T.reduce(function (s, t) { while (t.length > 1) t = x[t[0]] <= t[1] ? t[2] : t[3]; return s + t[0]; }, 0) / T.length;
    });
  }
  // 木は「枝か葉か＋手がかりの番号」1 文字と値 2 文字を、左の枝から順に並べた文字列（tests/public/play/README.md）
  function growTrees(K) {
    const S = K.code, B = 90, at = function (k) { const c = S.charCodeAt(k) - 35; return c > 56 ? c - 1 : c; };   // 「\\」を飛ばした 35〜125
    let i = 0;
    const node = function () {
      const f = at(i), v = (at(i + 1) * B + at(i + 2)) / (B * B - 1); i += 3;
      if (f === B - 1) return [v];
      const l = node(), r = node();
      return [f, K.lo[f] + v * (K.hi[f] - K.lo[f]), l, r];
    };
    const out = [];
    while (i < S.length) out.push(node());
    return out;
  }
  /* 手前の選手の位置の動き方 18 個（分からない値は null）。spots は 0.5 秒ごと、wsp は手首の速さ */
  function walkMoves(c, src) {
    const back = netDistance(src.court), side = netDistance(src.court, true), S = src.spots, k0 = Math.floor(c.start * 2), k1 = Math.ceil(c.end * 2), n = Math.max(1, k1 - k0);
    const at = function (a, b) {
      const o = [];
      for (let k = Math.max(0, a); k < b && k < S.length; k++) {
        const p = S[k];
        if (!p || !(p[2] > 0)) continue;
        const y = back(p[0] * 9 / 16, p[1]), x = side(p[0] * 9 / 16, p[1]);
        if (isFinite(y) && isFinite(x) && y > -2 && y < 25 && Math.abs(x) < 15) o.push([k / 2, x, y]);
      }
      return o;
    };
    const up = function (a) { return a.slice().sort(function (p, q) { return p - q; }); };
    const med = function (a) { return a.length ? up(a)[a.length >> 1] : null; };
    const X = function (p) { return p[1]; }, Y = function (p) { return p[2]; }, far = function (p, q) { return Math.hypot(p[1] - q[1], p[2] - q[2]); };
    const P = at(k0, k1), H = at(k0, k0 + 6), B = at(k0 - 6, k0), L = P.length, v = [];
    let path = 0;
    for (let i = 1; i < L; i++) path += Math.min(4, far(P[i], P[i - 1]));
    for (let i = 2; i < L; i++) { const t = P[i][0] - P[i - 2][0]; if (t <= 1.5) v.push(far(P[i], P[i - 2]) / t); }
    const vs = up(v), net = L > 1 ? far(P[L - 1], P[0]) : null, fps = src.wspFps || 8;
    const all = up((src.wsp || []).filter(function (x) { return x >= 0; })), top = all.length ? all[Math.floor(all.length * 0.97)] : 1;
    const w = up((src.wsp || []).slice(Math.floor(c.start * fps), Math.ceil(c.end * fps)).filter(function (x) { return x >= 0; })).reverse();
    return [L / n, H.length / 6, med(H.map(Y)), med(P.map(Y)), L ? Math.min.apply(null, P.map(Y)) : null, L > 1 ? P[0][2] - P[L - 1][2] : null,
      med(H.map(function (p) { return Math.abs(p[1]); })), net, path / n, net === null ? null : net / (path + 1),
      vs.length ? vs[vs.length >> 1] : null, vs.length ? vs[Math.floor(vs.length * 0.9)] : null, v.filter(function (x) { return x < 0.6; }).length / Math.max(1, v.length),
      H.length > 3 ? far(H[H.length - 1], H[0]) : null, w.length ? w[0] / top : null, w.length > 8 ? w[8] / top : null,
      P.filter(function (p) { return p[2] < 6.4; }).length / Math.max(1, L),
      B.length > 2 && H.length ? Math.hypot(med(B.map(X)) - med(H.map(X)), med(B.map(Y)) - med(H.map(Y))) : null];
  }
  /* 切り出しが丸ごと逃したポイントを拾う。1 秒ごとの点（rallyScores）が MISS.low を超えたのに区間にならなかった所を候補にし、
     deadInputs・walkMoves の 47 個に、前後の区間との関係 19 個（missedNear）を足して、決定木の多数決（M.miss）で選ぶ。
     一番効くのは構える側。ポイントごとに左右が替わるので、前後の区間が同じ側で候補だけ反対なら、間に 1 ポイントあったと分かる。
     clips はフォルト扱いの区間も含めた一覧。足す区間 [{ start, end }] を返す */
  const MISS = { low: -1, head: 1, tail: 2, len: 3 };
  function missedSpans(clips, z) {
    let R = [];
    for (let i = 0; i < z.length;) {
      if (!(z[i] > MISS.low)) { i++; continue; }
      let j = i;
      while (j < z.length && z[j] > MISS.low) j++;
      R.push([i, j]); i = j;
    }
    clips.forEach(function (c) {
      R = [].concat.apply([], R.map(function (s) {
        if (Math.min(s[1], c.end) <= Math.max(s[0], c.start)) return [s];
        return [[s[0], Math.min(s[1], c.start)], [Math.max(s[0], c.end), s[1]]].filter(function (x) { return x[1] - x[0] >= 1; });
      }));
    });
    return R.map(function (r) { return { start: Math.max(0, r[0] - MISS.head), end: Math.max(r[0] + MISS.len, r[1] + MISS.tail) }; });
  }
  function missedNear(spans, clips, src, z) {
    const back = netDistance(src.court), side = netDistance(src.court, true), K = clips.slice().sort(function (a, b) { return a.start - b.start; });
    const P = src.spots.map(function (p) {
      if (!p || !(p[2] > 0)) return null;
      const y = back(p[0] * 9 / 16, p[1]), x = side(p[0] * 9 / 16, p[1]);
      return isFinite(x) && isFinite(y) && y > 4 && y < 25 && Math.abs(x) < 12 ? [x, y] : null;
    });
    const mid = function (a) { a.sort(function (x, y) { return x - y; }); return a[a.length >> 1]; };
    // a〜b 秒の間で一番止まっている 1 秒の [横, 奥行き, 動いた量]
    const still = function (a, b) {
      let best = null, low = 9;
      for (let k = Math.round(Math.max(0, a) * 2); k <= Math.round(b * 2); k++) {
        const q = P.slice(k, k + 3);
        if (q.length < 3 || !q[0] || !q[1] || !q[2]) continue;
        const m = (Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]) + Math.hypot(q[2][0] - q[1][0], q[2][1] - q[1][1])) / 2;
        if (m < low) { low = m; best = [mid(q.map(function (p) { return p[0]; })), mid(q.map(function (p) { return p[1]; })), m]; }
      }
      return best;
    };
    // 同じ側なら正、反対側なら負（m）
    const same = function (u, w) { return u && w ? (u[0] * w[0] > 0 ? 1 : -1) * Math.min(Math.abs(u[0]), Math.abs(w[0]), 3) : null; };
    const top = function (a) { return a.length ? Math.max.apply(null, a) : null; };
    return spans.map(function (c) {
      const e = K.filter(function (k) { return k.start < c.start - 0.01 && k.end <= c.end; }).pop(), n = K.filter(function (k) { return k.start >= c.end - 1; })[0];
      const a = still(c.start - 1.5, c.start + 2.5), p = e && still(e.start - 1, e.start + 3), q = n && still(n.start - 1, n.start + 3);
      const arm = (src.arms || []).filter(function (r) { return r[0] > c.start - 1 && r[0] < c.end; });
      const count = function (l) { return l.filter(function (t) { return t > c.start && t < c.end; }).length; };
      return [e ? Math.min(60, c.start - e.end) : 60, n ? Math.min(60, n.start - c.end) : 60, same(p, a), same(a, q), same(p, q),
        a ? a[2] : null, a ? a[1] : null, a ? Math.abs(a[0]) : null, p && a ? Math.abs(p[0] - a[0]) : null, q && a ? Math.abs(q[0] - a[0]) : null,
        count(src.weak), courtFlights(src.fly, src.court).filter(function (f) { return f[1] > c.start && f[0] < c.end; }).length,
        arm.length, arm.filter(function (r) { return r[2]; }).length, arm.length ? arm[0][0] - c.start : null,
        top(z.slice(Math.max(0, Math.floor(c.start) - 4), Math.floor(c.start) + 1)), top(z.slice(Math.floor(c.start), Math.ceil(c.end))), count(src.hits), c.end - c.start];
    });
  }
  // 候補と手がかり。使えない動画では空
  function missedInputs(clips, src, motion, M) {
    if (!M || !M.full || !src || !src.extra || !src.fly || !src.move || !src.spots || !src.court || !motion || !motion.far || !motion.steps.length || !(src.dur >= RALLY_MIN)) return { spans: [], x: [] };
    const z = rallyScores(rallyInput(courtFlights(src.fly, src.court), src, M.full), M.full), spans = missedSpans(clips, z);
    if (!spans.length) return { spans: [], x: [] };
    const A = deadInputs(spans, src, motion, M), N = missedNear(spans, clips, src, z);
    return { spans: spans, x: spans.map(function (c, i) { return A[i].concat(walkMoves(c, src), N[i]); }) };
  }
  function missedPoints(clips, src, motion, M) {
    const K = M && M.miss;
    if (!K || !src || fewBalls(src)) return [];
    const I = missedInputs(clips, src, motion, M), p = treeVotes(K, I.x), L = clips.slice().sort(function (a, b) { return a.start - b.start; });
    return I.spans.filter(function (_, i) { return p[i] >= K.th; }).map(function (c) {
      // となりの区間には重ねない
      const e = L.filter(function (k) { return k.start < c.start; }).pop(), n = L.filter(function (k) { return k.start >= c.start; })[0];
      return { start: e ? Math.max(c.start, Math.min(e.end, c.end)) : c.start, end: Math.min(c.end, n ? n.start : src.dur) };
    }).filter(function (c) { return c.end - c.start >= 1.5; });
  }
  /* ポイントが終わった後の待ち時間を切る。区間の中を 0.5 秒ごとに見て「もう終わっているか」を決定木（M.over、勾配ブースティング）で当て、
     その後ずっと「終わった」なら、そこから OVER.wait 秒で切る。手がかりは 57 個: 最後の打球・球からの時間、この先に残る打球・球・点数、
     手前の選手の歩く速さと位置、手首の速さ、奥の動き、打球の間隔からの遅れ、次の区間までの時間など（overInputs の順）。
     clips は残す区間、all はフォルトや外した区間も含めた一覧 */
  const OVER = { from: 2, step: 0.5, wait: 1.5, keep: 0.8 };
  // from・to: 区間の始まりから何秒目〜何秒目を見るか（省くと 2 秒目から最後まで）
  function overInputs(clips, all, src, motion, M, from, to) {
    const back = netDistance(src.court), side = netDistance(src.court, true), F = courtFlights(src.fly, src.court), z = rallyScores(rallyInput(F, src, M.full), M.full);
    const P = src.spots.map(function (p) {
      if (!p || !(p[2] > 0)) return null;
      const y = back(p[0] * 9 / 16, p[1]), x = side(p[0] * 9 / 16, p[1]);
      return isFinite(x) && isFinite(y) && y > -2 && y < 25 && Math.abs(x) < 15 ? [x, y] : null;
    });
    const up = function (a) { return a.slice().sort(function (x, y) { return x - y; }); }, max = function (a) { return a.length ? Math.max.apply(null, a) : null; };
    const mean = function (a) { return a.length ? a.reduce(function (x, y) { return x + y; }, 0) / a.length : null; };
    const wsp = src.wsp || [], fps = src.wspFps || 8, seen = up(wsp.filter(function (x) { return x >= 0; })), top = seen.length ? seen[Math.floor(seen.length * 0.97)] : 1;
    const wrist = function (a, b) { const m = max(wsp.slice(Math.max(0, Math.floor(a * fps)), Math.ceil(b * fps)).filter(function (x) { return x >= 0; })); return m === null ? null : m / top; };
    const body = function (a, b) { return mean(src.move.slice(Math.max(0, Math.floor(a * 2)), Math.ceil(b * 2)).filter(function (x) { return x !== null && x >= 0; }).map(function (x) { return Math.min(2, x); })); };
    const st = motion.steps, q75 = motion.far.map(function (v) { return up(v)[Math.floor(v.length * 0.75)] + 1e-4; });
    const far = function (k, a, b) { const o = []; st.forEach(function (t, i) { if (t >= a && t < b) o.push(Math.min(5, motion.far[k][i] / q75[k])); }); return mean(o); };
    const at = function (t) { return P[Math.round(t * 2)] || null; };
    const speed = function (a, b) { const u = at(a), w = at(b); return u && w ? Math.hypot(u[0] - w[0], u[1] - w[1]) / (b - a) : null; };
    const fore = function (a, b) { const u = at(a), w = at(b); return u && w ? w[1] - u[1] : null; };
    const score = function (a, b) { return max(z.slice(Math.max(0, Math.floor(a)), Math.max(0, Math.ceil(b)))); };
    const count = function (l, a, b) { return l.filter(function (h) { return h > a && h <= b; }).length; };
    const rise = function (f) { return f[3][f[3].length - 1] - f[3][1]; };
    return clips.map(function (c) {
      const best = score(c.start, c.end), hits = src.hits.filter(function (h) { return h >= c.start - 1; }), weak = src.weak.filter(function (h) { return h >= c.start - 1; });
      const fly = F.filter(function (f) { return f[1] > c.start; }), next = all.filter(function (k) { return k.start >= c.end - 0.01; }).reduce(function (m, k) { return Math.min(m, k.start); }, Infinity);
      const T = [], X = [];
      for (let t = Math.ceil((c.start + (from === undefined ? OVER.from : from)) * 2) / 2; t <= Math.min(c.end + 0.01, c.start + (to || Infinity)); t += OVER.step) {
        const h = hits.filter(function (x) { return x <= t; }).pop(), w = weak.filter(function (x) { return x <= t; }).pop(), f = fly.filter(function (x) { return x[0] <= t; }).pop();
        const flown = function (a, b) { return F.filter(function (x) { return x[0] > a && x[0] <= b; }).length; }, now = z[Math.min(z.length - 1, Math.floor(t))], p = at(t);
        const past = hits.filter(function (x) { return x <= t + 0.05; }), gaps = up(past.slice(1).map(function (x, i) { return x - past[i]; }).filter(function (x) { return x > 0.5 && x < 3; }));
        const after = src.hits.filter(function (x) { return x > t + 0.05; })[0], around = src.hits.filter(function (x) { return x > t - 6 && x <= t + 4; });
        const ahead = F.filter(function (x) { return x[0] > t && x[0] < t + 5; });
        let run = 0, there = 0;
        for (let u = t; u < t + 4; u += 0.5) run = Math.max(run, speed(u, u + 1) || 0);
        for (let u = t; u <= t + 4; u += 0.5) there += at(u) ? 1 / 9 : 0;
        T.push(t);
        X.push([t - c.start, h === undefined ? 20 : t - h, w === undefined ? 20 : t - w, f ? Math.max(0, t - f[1]) : 20, f && f[1] > t ? 1 : 0,
          f ? rise(f) : null, f ? f[3][f[3].length - 1] : null, f ? f[3][f[3].length - 2] : null, f ? f[1] - f[0] : null,
          count(src.hits, t, t + 1.5), count(src.hits, t + 1.5, t + 4), count(src.weak, t, t + 1.5), count(src.weak, t + 1.5, t + 4), count(src.hits, t - 4, t), count(src.weak, t - 4, t),
          flown(t, t + 1.5), flown(t + 1.5, t + 4), flown(t - 4, t),
          now, now / Math.max(0.5, best), score(t - 3, t), score(t + 1, t + 2), score(t + 2, t + 4), score(t + 4, t + 7), best,
          speed(t - 1, t), speed(t, t + 1), speed(t + 1, t + 2), speed(t, t + 3), fore(t, t + 3), fore(t - 1.5, t), p ? p[1] : null, p ? Math.abs(p[0]) : null,
          body(t - 1.5, t), body(t, t + 1.5), body(t + 1.5, t + 4), wrist(t - 1.5, t), wrist(t, t + 1.5), wrist(t + 1.5, t + 4),
          far(0, t - 1.5, t), far(0, t, t + 1.5), far(0, t + 1.5, t + 4), far(1, t - 1.5, t), far(1, t, t + 1.5), far(1, t + 1.5, t + 4), Math.min(30, next - t),
          t + 1 < c.end + 1 ? score(t + 1, c.end + 1) : -9, count(src.hits, t + 0.3, c.end), count(src.weak, t + 0.3, c.end), F.filter(function (x) { return x[0] > t && x[0] < c.end; }).length, c.end - t,
          Math.min(9, ((after === undefined ? t + 20 : after) - (past.length ? past[past.length - 1] : c.start)) / (gaps.length ? gaps[gaps.length >> 1] : 1.4)),
          around.filter(function (x, i) { return i && x - around[i - 1] < 0.75; }).length,
          mean(fly.filter(function (x) { return x[0] <= t; }).slice(-3).map(function (x) { return Math.abs(rise(x)); })), max(ahead.map(function (x) { return Math.abs(rise(x)); })) || 0, run, there]);
      }
      return { t: T, x: X };
    });
  }
  function canTrim(clips, src, motion, M) {
    return !!(clips.length && M.full && src && src.extra && src.fly && src.move && src.spots && src.court && motion && motion.far && motion.steps.length && src.dur >= RALLY_MIN && !fewBalls(src));
  }
  // 勾配ブースティング: 木の値の合計を 0〜1 にする
  function boostScores(K, X) {
    return treeVotes(K, X).map(function (v) { return 1 / (1 + Math.exp(-(K.base + K.n * (K.leaf[0] + v * (K.leaf[1] - K.leaf[0]))))); });
  }
  /* サーブの前の待ち時間（歩いて位置につく・球をつく）を切る。区間のはじめの 10 秒を 0.5 秒ごとに見て「もう始まっているか」を当て（M.begin）、
     「まだ」が続く間だけ始まりを遅らせる。サーブの構えが切れないように BEGIN.pad 秒手前から残す。
     手がかりは overInputs の 57 個と、次の打球・球・腕上げまでの時間など 12 個 */
  const BEGIN = { to: 10, pad: 0.75, least: 2 };
  function beginInputs(clips, all, src, motion, M) {
    const F = courtFlights(src.fly, src.court);
    const near = function (x) { return Math.min(12, x); };
    return overInputs(clips, all, src, motion, M, 0, BEGIN.to).map(function (q, n) {
      const c = clips[n], arms = (src.arms || []).filter(function (a) { return a[0] > c.start - 3 && a[0] < c.start + 14; });
      const prev = all.filter(function (k) { return k.end <= c.start + 0.01; }).reduce(function (m, k) { return Math.max(m, k.end); }, -99);
      return { t: q.t, x: q.x.map(function (x, k) {
        const t = q.t[k], later = function (h) { return h > t; };
        const hit = src.hits.filter(later)[0], weak = src.weak.filter(later)[0], fly = F.filter(function (f) { return f[0] > t; })[0];
        const arm = arms.filter(function (a) { return a[0] > t; })[0], past = arms.filter(function (a) { return a[0] <= t; }).pop(), long = arms.filter(function (a) { return a[2] && a[0] > t - 0.6; })[0];
        return x.concat([hit ? near(hit - t) : 12, weak ? near(weak - t) : 12, fly ? near(fly[0] - t) : 12, arm ? arm[0] - t : 12, past ? t - past[0] : 12, long ? long[0] - t : 12, arm && arm[2] ? 1 : 0, Math.min(60, t - prev),
          hit ? src.hits.filter(function (h) { return h >= hit && h < hit + 5; }).length : 0, fly ? F.filter(function (f) { return f[0] >= fly[0] && f[0] < fly[0] + 5; }).length : 0,
          src.hits.filter(function (h) { return h > c.start - 0.5 && h <= t; }).length, F.filter(function (f) { return f[0] > c.start - 0.5 && f[0] <= t; }).length]);
      }) };
    });
  }
  // 区間ごとの新しい始まり
  function beginStarts(clips, all, src, motion, M) {
    const K = M && M.begin;
    if (!K || !canTrim(clips, src, motion, M)) return clips.map(function (c) { return c.start; });
    return beginInputs(clips, all, src, motion, M).map(function (q, i) {
      const c = clips[i], p = boostScores(K, q.x);
      let j = 0;
      while (j < p.length && p[j] < K.th) j++;
      return j ? Math.max(c.start, Math.min(c.end - BEGIN.least, q.t[j - 1] + OVER.step - BEGIN.pad)) : c.start;
    });
  }
  /* 途中で切れたポイントを延ばす・つなぐ。区間の終わりから、次の残す区間の始まり（最大 MORE.look 秒先）までを見て、終わりの所で
     「まだ終わっていない」（M.more の点が K.low 未満）なら、K.th を超える所まで延ばす。次の区間まで超えなければ、同じポイントとしてつなぐ。
     手がかりは overInputs の 57 個と、前後の構える側・間の腕上げ・間のフォルトなど 9 個 */
  const MORE = { look: 12, back: 3, pad: 0.5, gap: 0.4 };
  function moreInputs(clips, all, src, motion, M) {
    const z = rallyScores(rallyInput(courtFlights(src.fly, src.court), src, M.full), M.full), faults = all.filter(function (k) { return k.fault; });
    const wide = clips.map(function (c) {
      const next = clips.filter(function (k) { return k.start >= c.end - 0.01; }).sort(function (a, b) { return a.start - b.start; })[0] || null;
      return { start: c.start, end: Math.min(src.dur - 1, c.end + MORE.look, next ? next.start : Infinity), next: next };
    });
    return overInputs(wide, all, src, motion, M).map(function (q, i) {
      const c = clips[i], w = wide[i], T = [], X = [];
      if (w.end - c.end < MORE.gap) return { t: T, x: X, end: c.end, next: null };
      const n = missedNear([{ start: w.start, end: w.end }], all.filter(function (k) { return k.start !== c.start; }), src, z)[0];
      q.t.forEach(function (t, k) {
        if (t < c.end - MORE.back) return;
        const arm = (src.arms || []).filter(function (a) { return a[0] > c.end - 1 && a[0] <= t + 1; });
        T.push(t);
        X.push(q.x[k].concat([t - c.end, w.next ? w.next.start - c.end : 30, n[3], n[4], n[2], arm.length, arm.filter(function (a) { return a[2]; }).length,
          faults.some(function (f) { return f.start < t + 1 && f.end > c.end; }) ? 1 : 0, w.next ? w.next.end - w.next.start : 0]));
      });
      return { t: T, x: X, end: w.end, next: w.next };
    });
  }
  // 区間ごとに { end: 新しい終わり, join: つなぐ次の区間（無ければ null）}
  function moreEnds(clips, all, src, motion, M) {
    const K = M && M.more, same = clips.map(function (c) { return { end: c.end, join: null }; });
    if (!K || !canTrim(clips, src, motion, M)) return same;
    return moreInputs(clips, all, src, motion, M).map(function (q, i) {
      const p = boostScores(K, q.x), c = clips[i];
      let j = -1;
      while (j + 1 < q.t.length && q.t[j + 1] <= c.end + 0.01) j++;
      if (j < 0 || p[j] >= K.low) return same[i];
      while (j < p.length && p[j] < K.th) j++;
      if (j < p.length) return { end: Math.max(c.end, Math.min(q.end, q.t[j] + MORE.pad)), join: null };
      return { end: q.end, join: q.next && q.end >= q.next.start - 0.01 ? q.next : null };
    });
  }
  /* 前後の待ち時間を切り（beginStarts・overEnds）、途中で切れたものを延ばす・つなぐ（moreEnds）。どれも直す前の区間から決める。
     clips をその場で直し、前の区間につないで要らなくなった区間の配列を返す */
  function trimClips(clips, all, src, motion, M) {
    const heads = beginStarts(clips, all, src, motion, M), ends = overEnds(clips, all, src, motion, M), more = moreEnds(clips, all, src, motion, M);
    const gone = [], order = clips.map(function (_, i) { return i; }).sort(function (a, b) { return clips[b].start - clips[a].start; });
    // 後ろの区間から直す。3 つ以上に割れたラリーも 1 本になる
    order.forEach(function (i) {
      const c = clips[i], next = more[i].join;
      let e = more[i].end > c.end ? more[i].end : ends[i];
      if (next) { e = Math.max(e, next.end); c.hits = (c.hits || 0) + (next.hits || 0); gone.push(next); }
      if (e - heads[i] >= BEGIN.least) c.start = heads[i];
      c.end = e;
    });
    return gone;
  }
  // 区間ごとの新しい終わり（切らないものは今のまま）
  function overEnds(clips, all, src, motion, M) {
    const K = M && M.over, ends = clips.map(function (c) { return c.end; });
    if (!K || !canTrim(clips, src, motion, M)) return ends;
    return overInputs(clips, all, src, motion, M).map(function (q, i) {
      const p = boostScores(K, q.x);
      let j = p.length;
      while (j > 0 && p[j - 1] >= K.th * OVER.keep) j--;
      for (; j + 1 < p.length; j++) if (p[j] >= K.th && p[j + 1] >= K.th) return Math.min(ends[i], q.t[j] + OVER.wait);
      return ends[i];
    });
  }
  /* 前後の流れを丸ごと見て「プレー中か」を当てるモデル（cut/rally_net.js、1 次元の畳み込みネット）。0.5 秒ごとに、
     打球音・飛んでいる球・手前の選手の位置と体の動き・映像の動き・サーブの腕上げをまとめて見る（前後 30 秒ほど）。
     学習は tests/public/play/rally_net.py。手がかりの計算はここが正（学習もこの関数の値を使う）。分からない値は null */
  const NET_STEP = 0.5, NET_MISS = [6, 12, 15, 16, 19, 22, 23];
  function netInputs(src, body, prep, motion) {
    const n = Math.floor(src.dur / NET_STEP), fps = src.wspFps || 8, F = courtFlights(src.fly, src.court), wsp = src.wsp || [];
    // コートが分からない動画（motion も無い）は、コートを使う手がかりを「分からない」にする
    const none = function () { return NaN; }, back = src.court ? netDistance(src.court) : none, side = src.court ? netDistance(src.court, true) : none;
    if (!motion) motion = { steps: [], far: [[], []] };
    const high = function (a) { const s = Float32Array.from(a).sort(); return s[Math.floor(s.length * 0.97)] || 1; };
    const box = function (l, at) { const o = Array.from({ length: n }, function () { return []; }); l.forEach(function (x) { const k = Math.floor(at(x) / NET_STEP); if (k >= 0 && k < n) o[k].push(x); }); return o; };
    const self = function (x) { return x; }, first = function (x) { return x[0]; };
    const hits = box(src.hits, self), weak = box(src.weak, self), arms = box(src.arms || [], first), born = box(F, first), air = Array.from({ length: n }, function () { return []; });
    F.forEach(function (f) { for (let k = Math.max(0, Math.floor(f[0] / NET_STEP)); k < n && k * NET_STEP < f[1]; k++) air[k].push(f); });
    const loud = [prep.prominence, prep.attack].map(function (a) { return { a: a, q: high(a), hop: prep.duration / a.length }; });
    const top = high(wsp.filter(function (x) { return x >= 0; })), far = motion.far.map(function (a) { const m = high(a); return a.map(function (x) { return x / m; }); });
    const tot = high(motion.tot || [1]), near = new Int32Array(n).fill(-1);
    motion.steps.forEach(function (s, i) { for (let k = Math.max(0, Math.floor((s - 1) / NET_STEP)); k < Math.min(n, (s + 1.5) / NET_STEP); k++) { const t = k * NET_STEP + 0.25; if (Math.abs(s - t) <= 1 && (near[k] < 0 || Math.abs(s - t) < Math.abs(motion.steps[near[k]] - t))) near[k] = i; } });
    const out = [], cap = function (x, a, b) { return isFinite(x) ? Math.max(a, Math.min(b, x)) : null; };
    for (let k = 0; k < n; k++) {
      const t = k * NET_STEP, b = t + NET_STEP, x = [hits[k].length, weak[k].length];
      loud.forEach(function (l) { let m = 0; for (let j = Math.floor(t / l.hop), e = Math.min(l.a.length, b / l.hop); j < e; j++) if (l.a[j] > m) m = l.a[j]; x.push(Math.min(2, m / l.q)); });
      const f = air[k][air[k].length - 1], p = f && f[3], e = p ? p.length : 0;
      x.push(Math.min(1, 2 * air[k].reduce(function (s, g) { return s + Math.min(b, g[1]) - Math.max(t, g[0]); }, 0)), born[k].length);
      x.push(f ? p[e - 1] - p[1] : null, f ? Math.abs(p[e - 2] - p[0]) : null, f ? (p[e - 1] - p[1]) / Math.max(0.05, f[1] - f[0]) : null, f ? p[e - 1] : null, f ? f[2] / 20 : null);
      const s = src.spots[k], on = s && s[2] > 0, mv = src.move[k];
      x.push(on ? 1 : 0, on ? cap(side(s[0] * 9 / 16, s[1]) / 8, -1.5, 1.5) : null, on ? cap(back(s[0] * 9 / 16, s[1]) / 12, -0.25, 2) : null, on ? s[2] : null, mv >= 0 && mv !== null ? Math.min(2, mv) : null);
      const B = (body || []).slice(Math.round(t * fps), Math.round(b * fps));
      for (let i = 0; i < 6; i++) { const v = B.filter(function (q) { return q && q[5] > 0 && q[i] !== undefined && q[i] !== BODY_NONE; }); x.push(v.length ? v.reduce(function (a, q) { return a + q[i]; }, 0) / v.length : null); }
      const w = wsp.slice(Math.round(t * fps), Math.round(b * fps)).filter(function (q) { return q >= 0; });
      x.push(w.length ? Math.min(2, Math.max.apply(null, w) / top) : null);
      const i = near[k];
      x.push(i < 0 ? null : Math.min(2, far[0][i]), i < 0 ? null : Math.min(2, far[1][i]), i < 0 || !motion.p ? null : motion.p[i], i < 0 || !motion.tot ? null : Math.min(2, motion.tot[i] / tot));
      const c = src.extra[Math.min(src.extra.length - 1, Math.floor(t))];
      for (let j = 0; j < 9; j++) x.push(c ? c[j] : null);
      x.push(arms[k].length ? 1 : 0, arms[k].some(function (a) { return a[2]; }) ? 1 : 0);
      out.push(x);
    }
    return out;
  }
  // 重みは 1 個 1 文字（90 段階）で、層ごとに最小値と幅を持つ
  function netTensors(N) {
    if (N.nets) return N.nets;
    let k = 0;
    const read = function (n, r) { const o = new Float32Array(n); for (let i = 0; i < n; i++) { const c = N.code.charCodeAt(k++) - 35; o[i] = r[0] + (c > 56 ? c - 1 : c) / 89 * r[1]; } return o; };
    return N.nets = N.range.map(function (R) {
      let j = 0;
      const t = function (n) { return read(n, R[j++]); }, C = N.ch;
      const net = { iw: t(C * N.inputs), ib: t(C), b: N.lay.map(function (d) { return { d: d, aw: t(2 * C * C * 5), ab: t(2 * C), nw: t(C), nb: t(C), bw: t(C * C), bb: t(C) }; }) };
      net.ow = t(3 * C); net.ob = t(3);
      return net;
    });
  }
  // x: 手がかり × 時刻を 1 列に並べたもの。返り値: [プレー中, 終わりの直後, 始まりの前後] の点（ロジット）
  /* 1 次元の畳み込み（m 本 → n 本、幅 K = 1・3・5、間隔 d）。両端は 0 とみなす。a の前後に 0 を足しておき、
     時刻を 512 ずつに区切って、2 本分をまとめて足す（1 つずつ足すより数倍速い。値は丸めの差しか変わらない） */
  /* 同じ計算を WebAssembly SIMD で行う（cut/conv_wasm.js）。使えない端末（iOS 16.4 より前など）では null を返し、下の書き方で計算する */
  let fastConv;
  function convFast(w, b, a, n, m, K, d, T) {
    const pad = (K >> 1) * d, L = T + 2 * pad;
    try {
      if (fastConv === undefined) {
        const s = typeof ConvWasm !== 'undefined' ? ConvWasm : typeof require === 'function' && typeof module !== 'undefined' ? require('./conv_wasm.js') : null;
        fastConv = s ? new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(atob(s), function (c) { return c.charCodeAt(0); }))).exports : null;
      }
      if (!fastConv) return null;
      const base = (fastConv.__heap_base.value + 15) & ~15, all = w.length + b.length + m * L + n * T, M = fastConv.memory;
      if (M.buffer.byteLength < base + 4 * all) M.grow(Math.ceil((base + 4 * all - M.buffer.byteLength) / 65536));
      const f = new Float32Array(M.buffer, base, all), ib = w.length, ia = ib + b.length, io = ia + m * L;
      f.set(w, 0); f.set(b, ib);
      if (pad) f.fill(0, ia, io);
      for (let j = 0; j < m; j++) f.set(a.subarray(j * T, (j + 1) * T), ia + j * L + pad);
      fastConv.conv(base, base + 4 * ib, base + 4 * ia, base + 4 * io, n, m, K, d, T, L);
      return f.slice(io, io + n * T);
    } catch (e) { fastConv = null; return null; }
  }
  function conv1d(w, b, a, n, m, K, d, T) { return convFast(w, b, a, n, m, K, d, T) || convPlain(w, b, a, n, m, K, d, T); }
  function convPlain(w, b, a, n, m, K, d, T) {
    const pad = (K >> 1) * d, L = T + 2 * pad, o = new Float32Array(n * T), A = pad ? new Float32Array(m * L) : a;
    if (pad) for (let j = 0; j < m; j++) A.set(a.subarray(j * T, (j + 1) * T), j * L + pad);
    for (let s = 0; s < T; s += 512) {
      const e = Math.min(T, s + 512), len = e - s;
      for (let c = 0; c < n; c++) {
        const at = c * T + s, B = b[c];
        for (let t = 0; t < len; t++) o[at + t] = B;
        for (let j = 0; j < m; j += 2) {
          const two = j + 1 < m, i = (c * m + j) * K, p = j * L + s, q = two ? p + L : p;
          const a0 = w[i], b0 = two ? w[i + K] : 0;
          if (K === 1) { for (let t = 0; t < len; t++) o[at + t] += a0 * A[p + t] + b0 * A[q + t]; continue; }
          const a1 = w[i + 1], a2 = w[i + 2], b1 = two ? w[i + K + 1] : 0, b2 = two ? w[i + K + 2] : 0, p1 = p + d, p2 = p1 + d, q1 = q + d, q2 = q1 + d;
          for (let t = 0; t < len; t++) o[at + t] += a0 * A[p + t] + a1 * A[p1 + t] + a2 * A[p2 + t] + b0 * A[q + t] + b1 * A[q1 + t] + b2 * A[q2 + t];
          if (K === 5) {
            const a3 = w[i + 3], a4 = w[i + 4], b3 = two ? w[i + 8] : 0, b4 = two ? w[i + 9] : 0, p3 = p2 + d, p4 = p3 + d, q3 = q2 + d, q4 = q3 + d;
            for (let t = 0; t < len; t++) o[at + t] += a3 * A[p3 + t] + a4 * A[p4 + t] + b3 * A[q3 + t] + b4 * A[q4 + t];
          }
        }
      }
    }
    return o;
  }
  function netRun(net, C, x, inputs, T) {
    const mix = function (w, b, a, n, m) { return conv1d(w, b, a, n, m, 1, 1, T); };   // 幅 1
    const h = mix(net.iw, net.ib, x, C, inputs);
    net.b.forEach(function (B) {
      const g = new Float32Array(C * T), G = C / 4;
      for (let q = 0; q < 4; q++) {
        let m = 0, v = 0;
        for (let i = q * G * T; i < (q + 1) * G * T; i++) m += h[i];
        m /= G * T;
        for (let i = q * G * T; i < (q + 1) * G * T; i++) v += (h[i] - m) * (h[i] - m);
        const s = 1 / Math.sqrt(v / (G * T) + 1e-5);
        for (let c = q * G; c < (q + 1) * G; c++) for (let t = 0; t < T; t++) g[c * T + t] = (h[c * T + t] - m) * s * B.nw[c] + B.nb[c];
      }
      const two = conv1d(B.aw, B.ab, g, 2 * C, C, 5, B.d, T);
      const u = two.subarray(0, C * T), w = two.subarray(C * T);
      for (let i = 0; i < u.length; i++) u[i] = Math.tanh(u[i]) / (1 + Math.exp(-w[i]));
      const o = mix(B.bw, B.bb, u, C, C);
      for (let i = 0; i < h.length; i++) h[i] += o[i];
    });
    for (let i = 0; i < h.length; i++) if (h[i] < 0) h[i] = 0;
    const o = mix(net.ow, net.ob, h, 3, C);
    return [0, 1, 2].map(function (c) { return o.subarray(c * T, (c + 1) * T); });
  }
  // コートが分からない動画・球がほとんど見えない動画でも使える（学習のときに、その手がかりを消した例を半分ほど混ぜてある）
  function netBlind(src) { return courtFlights(src.fly, src.court).length < src.dur / 60 * BALLS_MIN; }
  function canNet(src, body, motion, N) {
    return !!(N && src && src.extra && src.move && src.spots && src.wsp && body && body.length && src.dur >= RALLY_MIN && (!src.court || (motion && motion.far && motion.steps.length)));
  }
  // ダブルスを選んだときは、ダブルス用の重み（cut/doubles_net.js）を使う。返り値は netScores に渡す [N, E]。骨格だけを見る部分は共通
  function netFor(doubles, N, E, W) {
    if (!doubles || !W) return [N, E];
    if (E && !(W.pose && W.poseOf === E)) { W.pose = Object.assign({}, E, { rally: W.rally, lift: W.lift }); W.poseOf = E; }
    return [W.plain, E ? W.pose : null];
  }
  /* E は骨格の点も使うモデル（cut/pose_net.js）。骨格（src.joints）が分かるときだけ N と平均する。
     調整用で、正しく切れた数といらない秒をそろえて比べると、丸ごとの見逃しと余計な区間が減った（docs/tennis-plan.md） */
  function netScores(src, body, prep, motion, N, E) {
    const X = netInputs(src, body, prep, src.court ? motion : null), T = X.length, D = X[0].length;
    if (netBlind(src)) X.forEach(function (r) { for (let i = 4; i < 11; i++) r[i] = null; });
    const h = src.court ? src.height : 0, kind = !(h > 0) ? 0 : h < 1.5 ? 1 : h < 2.7 ? 2 : 3;
    const run = function (N, miss, D) {
      const x = new Float32Array(N.inputs * T), out = [0, 1, 2].map(function () { return new Float64Array(T); }), nets = netTensors(N);
      X.forEach(function (r, t) {
        for (let i = 0; i < D; i++) { const v = r[i]; if (v !== null && v === v) x[i * T + t] = Math.max(-4, Math.min(4, (v - N.mu[i]) / N.sd[i])); }
        miss.forEach(function (i, k) { if (r[i] === null || r[i] !== r[i]) x[(D + k) * T + t] = 1; });
        x[(D + miss.length + kind) * T + t] = 1;
      });
      nets.forEach(function (net) { netRun(net, N.ch, x, N.inputs, T).forEach(function (o, c) { for (let t = 0; t < T; t++) out[c][t] += o[t] / nets.length; }); });
      return out;
    };
    const out = run(N, NET_MISS, D);
    if (!E || !src.joints || !src.joints.length) return out;
    const z = poseScores(src.joints, E), n = z.length;   // その 0.5 秒の点と、前後 1 秒の平均
    X.forEach(function (r, t) {
      let v = NaN, m = NaN;
      if (t < n) { v = z[t]; m = 0; for (let k = -2; k <= 2; k++) m += z[Math.max(0, Math.min(n - 1, t + k))] / 5; }
      r.push(v, m);
    });
    const two = run(E.rally, NET_MISS.concat([D, D + 1]), D + 2);
    return out.map(function (o, c) { return o.map(function (v, t) { return (v + two[c][t]) / 2 + (c ? 0 : E.lift); }); });
  }
  /* 手前の選手の骨格（毎秒 8 枚、17 点）の動きだけで「プレー中か」を 0.5 秒ごとに当てる小さなモデル（cut/pose_net.js）。
     joints は 1 コマごとの [x, y, …]（画面の高さに対する割合。見えない点は -1、選手が見えないコマは空） */
  const POSE_FPS = 8, POSE_PER = 4;
  function poseInputs(joints) {
    const T = Math.floor(joints.length / POSE_PER) * POSE_PER, x = new Float32Array(89 * T), clip = function (v, m) { return Math.max(-m, Math.min(m, v)); };
    let last = null;
    for (let t = 0; t < T; t++) {
      const r = joints[t], seen = [];
      if (r) for (let k = 0; k < 17; k++) if (r[2 * k] > -0.99 && r[2 * k + 1] > -0.99) seen.push(k);
      if (seen.length < 4) { last = null; continue; }
      const xs = seen.map(function (k) { return r[2 * k]; }), ys = seen.map(function (k) { return r[2 * k + 1]; });
      const l = Math.min.apply(null, xs), g = Math.max.apply(null, xs), u = Math.min.apply(null, ys), b = Math.max.apply(null, ys);
      const h = Math.max(8 / 540, b - u), cx = (l + g) / 2, cy = (u + b) / 2, H = Math.max(h, 0.02), now = { p: new Float64Array(34), on: new Uint8Array(34), x: cx / H, y: b / H };
      seen.forEach(function (k) { now.p[k] = clip((r[2 * k] - cx) / h, 1); now.p[17 + k] = clip((r[2 * k + 1] - cy) / h, 1); now.on[k] = now.on[17 + k] = 1; });
      for (let i = 0; i < 34; i++) {
        x[i * T + t] = 2 * now.p[i];
        if (i < 17) x[(34 + i) * T + t] = now.on[i];
        if (last && last.on[i] && now.on[i]) x[(51 + i) * T + t] = clip((now.p[i] - last.p[i]) * 4, 2);
      }
      if (last) { x[85 * T + t] = clip((now.x - last.x) * 4, 2); x[86 * T + t] = clip((now.y - last.y) * 4, 2); }
      x[87 * T + t] = 1; x[88 * T + t] = 3 * h;
      last = now;
    }
    return { x: x, T: T };
  }
  function poseTensors(N) {
    if (N.nets) return N.nets;
    let k = 0;
    const C = N.ch, code = N.code;
    return N.nets = N.range.map(function (R) {
      let j = 0;
      const t = function (n) { const r = R[j++], o = new Float32Array(n); for (let i = 0; i < n; i++) { const c = code.charCodeAt(k++) - 35; o[i] = r[0] + (c > 56 ? c - 1 : c) / 89 * r[1]; } return o; };
      const block = function (d) { return { d: d, w: t(2 * C * C * 3), b: t(2 * C), nw: t(C), nb: t(C) }; };
      const net = { iw: t(C * 89 * 3), ib: t(C) };
      net.fast = N.fast.map(block); net.pw = t(C * C * POSE_PER); net.pb = t(C); net.slow = N.slow.map(block); net.ow = t(C); net.ob = t(1);
      return net;
    });
  }
  function poseRun(net, C, x, T) {
    const conv = function (w, b, a, n, m, d, T) { return conv1d(w, b, a, n, m, 3, d, T); };
    const block = function (B, h, T) {
      const g = new Float32Array(C * T), G = C / 4;
      for (let q = 0; q < 4; q++) {
        let m = 0, v = 0;
        for (let i = q * G * T; i < (q + 1) * G * T; i++) m += h[i];
        m /= G * T;
        for (let i = q * G * T; i < (q + 1) * G * T; i++) v += (h[i] - m) * (h[i] - m);
        const s = 1 / Math.sqrt(v / (G * T) + 1e-5);
        for (let c = q * G; c < (q + 1) * G; c++) for (let t = 0; t < T; t++) g[c * T + t] = (h[c * T + t] - m) * s * B.nw[c] + B.nb[c];
      }
      const o = conv(B.w, B.b, g, 2 * C, C, B.d, T);
      for (let i = 0; i < C * T; i++) h[i] += Math.tanh(o[i]) / (1 + Math.exp(-o[C * T + i]));
      return h;
    };
    let h = conv(net.iw, net.ib, x, C, 89, 1, T);
    net.fast.forEach(function (B) { h = block(B, h, T); });
    const n = T / POSE_PER, z = new Float32Array(C * n), out = new Float64Array(n).fill(net.ob[0]);
    for (let c = 0; c < C; c++) for (let t = 0; t < n; t++) {
      let v = net.pb[c];
      for (let j = 0; j < C; j++) for (let k = 0; k < POSE_PER; k++) v += net.pw[(c * C + j) * POSE_PER + k] * h[j * T + t * POSE_PER + k];
      z[c * n + t] = Math.max(0, v);
    }
    let y = z;
    net.slow.forEach(function (B) { y = block(B, y, n); });
    for (let c = 0; c < C; c++) for (let t = 0; t < n; t++) out[t] += net.ow[c] * Math.max(0, y[c * n + t]);
    return out;
  }
  function poseScores(joints, N) {
    const q = poseInputs(joints), nets = poseTensors(N), o = new Float64Array(q.T / POSE_PER);
    if (q.T) nets.forEach(function (net) { poseRun(net, N.ch, q.x, q.T).forEach(function (v, i) { o[i] += v / nets.length; }); });
    return o;
  }
  // 点から区間を作る。区間の切り替えには手間賃（turn）をかけ、始まり・終わりらしい所だけ安くする
  const NET = { turn: 3.5, bias: 2.25, pre: 0.5, post: 0.75, head: -1.5, tail: -1.5, peak: -0.5, end: 0.5, start: 0.5, save: -1.5, sure: 3.5, wide: [0.25, 0.5] };
  // wide: コートが分からない動画。始まりと終わりがぼやけるので、余白を少し広くとる
  function netSpans(P, dur, wide) {
    const n = P[0].length, back = new Uint8Array(2 * n), on = new Uint8Array(n), C = [];
    let a = 0, b = 0;
    for (let t = 0; t < n; t++) {
      const off = b + Math.min(0, -NET.turn + NET.end * (P[1][t] + 2)), go = a + Math.min(0, -NET.turn + NET.start * (P[2][t] + 2));
      if (off > a) back[2 * t] = 1;
      if (b >= go) back[2 * t + 1] = 1;
      const l = 0.5 * (P[0][t] + NET.bias), na = Math.max(a, off), nb = Math.max(go, b) + l;
      a = na; b = nb;
    }
    for (let t = n - 1, k = b > a ? 1 : 0; t >= 0; t--) { on[t] = k; k = back[2 * t + k]; }
    for (let i = 0; i < n; i++) {
      if (!on[i]) continue;
      let j = i, m = -Infinity;
      while (j < n && on[j]) m = Math.max(m, P[0][j++]);
      if (m > NET.peak) {
        let s = i, e = j - 1;
        while (P[0][s] <= Math.min(NET.head, m - 0.3)) s++;
        while (P[0][e] <= Math.min(NET.tail, m - 0.3)) e--;
        C.push({ start: s * NET_STEP - NET.pre - (wide ? NET.wide[0] : 0), end: (e + 1) * NET_STEP + NET.post + (wide ? NET.wide[1] : 0) });
      }
      i = j;
    }
    for (let i = 1; i < C.length; i++) if (C[i - 1].end > C[i].start) C[i - 1].end = C[i].start = (C[i - 1].end + C[i].start) / 2;
    return C.map(function (c) { return { start: Math.max(0, c.start), end: Math.min(dur, c.end) }; }).filter(function (c) { return c.end - c.start > 1.5; });
  }
  /* 2 つ以上のポイントが 1 本につながった区間を分ける。間のボール拾いや次のサーブの構えまで残ってしまうため。
     点が low 未満のまま sec 秒以上続き、前後どちらにもプレーらしい所（点が peak より上）がある所で切る。
     手前の選手が画面の外にいるまま続くラリーでも点は 7 秒ほど下がるので、選手が見えている時間が seen 未満なら far 秒以上のときだけ。
     手前の選手の次のサーブ（トス）が直後にあるときは serve 秒で分ける。
     調整用の試合で当てはまった 8 か所は、映像ですべて別々のポイント（またはフォルトと次のサーブ）だった */
  const SPLIT = { low: -1, sec: 6, far: 10, seen: 0.5, peak: 0, serve: 4, toss: 0.3 };
  function netSplit(spans, P, spots, arms, court) {
    const z = P[0], out = [], base = atBase(court);
    // 手前の選手がベースラインの後ろで足を止めてトスを上げた所。その直前なら、短い谷でも次のポイントの始まり
    const S = (arms || []).filter(function (a) { return a[2] && a[1] - a[0] >= SPLIT.toss && a[3] > 0 && base(a); });
    const top = function (a, b) { let m = -Infinity; for (let t = a; t < b; t++) m = Math.max(m, z[t]); return m; };
    spans.forEach(function (s) {
      const a = Math.max(0, Math.round(s.start / NET_STEP)), b = Math.min(z.length, Math.round(s.end / NET_STEP));
      let from = a, start = s.start;
      for (let t = a; t < b; t++) {
        if (!(z[t] < SPLIT.low)) continue;
        let e = t, seen = 0;
        while (e < b && z[e] < SPLIT.low) { if (spots && spots[e] && spots[e][2] > 0) seen++; e++; }
        const sec = (e - t) * NET_STEP;
        const toss = sec >= SPLIT.serve && S.some(function (a) { return a[0] > e * NET_STEP - 1.5 && a[0] < e * NET_STEP + 2; });
        if (e < b && (toss || sec >= SPLIT.far || sec >= SPLIT.sec && seen >= SPLIT.seen * (e - t)) && top(from, t) > SPLIT.peak && top(e, b) > SPLIT.peak) {
          out.push({ start: start, end: t * NET_STEP + NET.post });
          start = e * NET_STEP - NET.pre; from = e;
        }
        t = e;
      }
      out.push({ start: start, end: s.end });
    });
    return out;
  }
  /* 今までの方法で残した区間 clips と合わせる。モデルの区間を使い、今までの方法だけが見つけた区間は、点が低すぎなければ残す。
     返り値: { spans: 残す区間, keep: clips のうちそのまま残すもの } */
  function netMerge(clips, P, dur, faults, wide, spots, arms, court) {
    // 1st サーブのフォルトと見分けた区間が半分以上を占めるものは使わない（調整用で余計な区間 38→23、正しく切れた数 409→408）
    const spans = netSplit(netSpans(P, dur, wide), P, spots, arms, court).filter(function (s) {
      return netPeak(P, s) >= NET.sure || (faults || []).reduce(function (t, f) { return t + Math.max(0, Math.min(f.end, s.end) - Math.max(f.start, s.start)); }, 0) < 0.5 * (s.end - s.start);
    });
    const keep = clips.filter(function (c) {
      if (spans.some(function (s) { return Math.min(s.end, c.end) > Math.max(s.start, c.start); })) return false;
      return netPeak(P, c) > NET.save;
    });
    return { spans: spans.concat(netTurns(spans.concat(keep), P, spots, court, dur)).sort(function (a, b) { return a.start - b.start; }), keep: keep };
  }
  /* 見逃したポイントを足す。ポイントが終わると手前の選手の構える側は左右が入れ替わる。入れ替わったのに間に区間が 1 つも無く、
     点が少しは上がっている（NET.peak より上）所を、点の山の前後で切り出す。奥のサーブをリターン 1 球で終えた短いポイントに多い。
     構え: ベースラインの近くで 2 秒以上、ほとんど動かない所。中央寄り（middle m 未満）は左右が決まらないので使わない */
  const TURN = { still: 2, side: 0.7, deep: 1.5, near: 9.5, far: 16, middle: 1.2, wide: 6.5, apart: 3, gap: 40, edge: -3 };
  function netTurns(taken, P, spots, court, dur) {
    if (!spots || !court) return [];
    const depth = netDistance(court), side = netDistance(court, true), z = P[0], R = [], out = [];
    const at = spots.map(function (p) { const x = p && p[0] * 9 / 16; return p && p[2] > 0 ? [side(x, p[1]), depth(x, p[1])] : null; });
    for (let a = 0, b; a < at.length; a = b + 1) {
      b = a;
      if (!at[a]) continue;
      let x0 = at[a][0], x1 = x0, y0 = at[a][1], y1 = y0;
      while (at[b + 1]) {
        const q = at[b + 1];
        if (Math.max(x1, q[0]) - Math.min(x0, q[0]) > TURN.side || Math.max(y1, q[1]) - Math.min(y0, q[1]) > TURN.deep) break;
        x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); b++;
      }
      const x = (x0 + x1) / 2, y = (y0 + y1) / 2;
      if ((b - a) * NET_STEP >= TURN.still && y > TURN.near && y < TURN.far && Math.abs(x) > TURN.middle && Math.abs(x) < TURN.wide) R.push({ a: a, b: b, x: x });
    }
    for (let k = 1; k < R.length; k++) {
      const A = R[k - 1], B = R[k];
      if (A.x * B.x >= 0 || Math.abs(A.x - B.x) < TURN.apart || (B.a - A.b) * NET_STEP > TURN.gap) continue;
      if (taken.some(function (c) { return c.end > A.a * NET_STEP + 0.5 && c.start < B.a * NET_STEP + 1; })) continue;
      let top = A.a;
      for (let t = A.a; t <= B.a && t < z.length; t++) if (z[t] > z[top]) top = t;
      if (!(z[top] > NET.peak)) continue;
      let i = top, j = top;
      while (i > 0 && z[i - 1] > TURN.edge) i--;
      while (j + 1 < z.length && z[j + 1] > TURN.edge) j++;
      // となりの区間とは重ねない
      const t = top * NET_STEP, lo = taken.reduce(function (m, c) { return c.start < t ? Math.max(m, c.end) : m; }, 0);
      const hi = taken.reduce(function (m, c) { return c.start >= t ? Math.min(m, c.start) : m; }, dur);
      out.push({ start: Math.max(lo, i * NET_STEP - NET.pre), end: Math.min(hi, (j + 1) * NET_STEP + NET.post) });
    }
    return out;
  }
  /* 高さ 1.5 m 未満: 手前の選手が画面の外に出たまま続くラリー。モデルは「選手がいない＝プレー中ではない」とみて落とすことがあるので、
     大きい打球音が 2.6 秒以内の間で 8 回以上続き（真ん中の間隔は 1 秒以上。ボールつきはもっと速い）、その 7 割以上の時間で選手が見えない所を足す。
     調整用 137 ポイントで正しく切れた数 129→131・余計な区間は増えない（回数を 7〜10 に変えても同じ）。もっと高いカメラでは隣のコートの打ち合いを拾うので使わない */
  const HIDE = { low: 1.5, gap: 2.6, same: 0.45, hits: 8, away: 0.7, mid: 1, pre: 0.8, post: 1.2 };
  function netHidden(spans, src) {
    if (!(src.height > 0 && src.height < HIDE.low) || !src.spots) return [];
    const out = []; let r = [];
    const flush = function () {
      const q = r; r = [];
      if (q.length < HIDE.hits) return;
      const g = q.slice(1).map(function (t, i) { return t - q[i]; }).sort(function (a, b) { return a - b; });
      let n = 0, away = 0;
      for (let k = Math.floor(q[0] / NET_STEP); k <= Math.floor(q[q.length - 1] / NET_STEP); k++) { const s = src.spots[k]; n++; if (!(s && s[2] > 0)) away++; }
      const mid = g.length % 2 ? g[g.length >> 1] : (g[g.length / 2 - 1] + g[g.length / 2]) / 2;
      if (mid >= HIDE.mid && away >= HIDE.away * n) out.push({ start: Math.max(0, q[0] - HIDE.pre), end: Math.min(src.dur, q[q.length - 1] + HIDE.post) });
    };
    src.hits.forEach(function (t) {
      const d = r.length ? t - r[r.length - 1] : 1;
      if (d <= HIDE.same) return;
      if (d > HIDE.gap) flush();
      r.push(t);
    });
    flush();
    return out.filter(function (c) { return !spans.some(function (s) { return s.end > c.start && s.start < c.end; }); });
  }
  function netPeak(P, c) {   // 区間の中でいちばん高い点
    const i = Math.max(0, Math.floor(c.start / NET_STEP)), j = Math.max(i + 1, Math.floor(c.end / NET_STEP));
    return Math.max.apply(null, Array.from(P[0].subarray(i, j)));
  }
  /* モデルの区間のうち、1st サーブのフォルト。次のサーブが同じ所（同じ側）からなら打ち直しなので、前の短い区間はポイントではない。
     ただし、モデルがラリーだと強く確信している区間（NET.sure 以上）は、立ち位置の読み違いとみて外さない
     （調整用: 正しく外したフォルトは 3.3 以下、間違えて外した本物は 3.8 以上が多い。例外は 2 か所）。
     arms は高い位置なら longServes を通したもの。返り値は spans のうちフォルトのもの */
  function netFaults(spans, arms, low, court, P) {
    const tag = spans.map(function (s, i) { return { start: s.start, end: s.end, of: i }; });
    const r = low ? footFaults(tag, arms, true, court) : sideFaults(footFaults(tag, arms, false, court), arms, court);
    return (r || []).filter(function (c) { return c.fault && c.of !== undefined; }).map(function (c) { return spans[c.of]; }).filter(function (c) { return !P || netPeak(P, c) < NET.sure; });
  }
  /* モデルの区間のうち、ポイントではなさそうなもの（1st サーブのフォルト・ボール出しなど）。点の高さ・長さ・前後の間隔に加えて、
     手前の選手の立つ側を前後の区間と比べる。ポイントごとに左右が替わるので、すぐ次の区間が同じ側から始まれば打ち直し。
     netFaults と違い、サーブの腕上げが見えていない区間（奥の選手のサーブなど）にも使える。
     アプリの流れでの調整用（シングルス、iPhone の値）で余計な区間 5→4・正しく切れた数 216 のまま。しきい値を -0.4 にすると余計はもっと減るが、テスト専用で本物が減った。
     学習は tests/public/play/net_real.py。P は netScores、X は netInputs の結果。返り値は spans のうち外すもの */
  const REAL = {
    th: -1, w0: -0.5840,
    w: [0.3463, 0.1943, 0.2219, 0.368, 0.05537, -0.004972, 0.02445, -0.01028, -0.07527, 0.008011, 0.02403, 0.04053, -0.1764, 0.8416, -0.7716, 1.307, -1.284, 0.5077, 0.7289, 0.08177, -0.5383, -1.476, -0.2441, 0.3648, -0.3661, 0.3058, 0.1544, 0.3058, -0.3661, 0.1544, 0.3058, -0.3661],
  };
  function netRealInputs(spans, P, X) {
    const S = spans.slice().sort(function (a, b) { return a.start - b.start; }), n = P[0].length;
    const most = function (a, i, j) { let m = -Infinity; for (let k = Math.max(0, i); k < Math.min(n, j); k++) m = Math.max(m, a[k]); return m; };
    // 始まりの前 1 秒から後 2.5 秒の真ん中の値
    const at = function (t, i) {
      const k = Math.floor(t / NET_STEP), q = X.slice(Math.max(0, k - 2), Math.max(0, k + 5)).map(function (r) { return r[i]; }).filter(function (v) { return v !== null && v === v; }).sort(function (a, b) { return a - b; });
      return q.length < 3 ? NaN : (q[(q.length - 1) >> 1] + q[q.length >> 1]) / 2;
    };
    const side = S.map(function (c) { return at(c.start, 12); });
    return S.map(function (c, i) {
      const a = Math.max(0, Math.floor(c.start / NET_STEP)), z = Math.max(a + 1, Math.floor(c.end / NET_STEP)), p = S[i - 1], q = S[i + 1];
      const before = p ? Math.min(60, c.start - p.end) : 60, after = q ? Math.min(60, q.start - c.end) : 60, me = side[i], sp = p ? side[i - 1] : NaN, sn = q ? side[i + 1] : NaN;
      let sum = 0; for (let k = a; k < Math.min(z, n); k++) sum += P[0][k];
      const rows = X.slice(a, z + 2), count = function (j) { return rows.reduce(function (t, r) { return t + (r[j] || 0); }, 0); };
      const pair = [Math.abs(me), me * sp, me * sn, sp * sn, Math.abs(me - sn), Math.abs(me - sp), Math.abs(sp - sn),
        Math.sign(me * sn) * (after < 25 ? 1 : 0), Math.sign(me * sp) * (before < 25 ? 1 : 0)];
      const x = [most(P[0], a, z), sum / Math.max(1, Math.min(z, n) - a), most(P[2], a - 1, a + 4), most(P[1], Math.max(a, z - 4), z + 2), c.end - c.start, before, after,
        most(P[0], a - 30, Math.max(1, a)), z < n ? most(P[0], z, z + 30) : -6, count(0), count(5), count(36), count(37), at(c.start, 13)].concat(pair, pair.map(function (v) { return v === v ? 0 : 1; }));
      return { of: c, x: x.map(function (v) { return isFinite(v) ? v : 0; }) };
    });
  }
  function netUnreal(spans, P, X) {
    return netRealInputs(spans, P, X).filter(function (q) {
      return q.x.reduce(function (t, v, i) { return t + REAL.w[i] * v; }, REAL.w0) <= REAL.th;
    }).map(function (q) { return q.of; });
  }
  /* 1 つの区間に 1st サーブのフォルトと 2nd サーブがつながって入っていたら、2nd サーブから始める。
     手前の選手が同じ所から 3.5〜20 秒あけてもう一度サーブし、そのあいだにモデルの点が一度はっきり下がっているとき
     （調整用で当てはまった 11 か所は全部がフォルト。奥の選手のサーブはラリー中の構えと見分けられないので使わない） */
  const RESERVE = { near: 0.04, dip: -1, from: 3.5, to: 20, pre: 1 };
  function netStarts(spans, arms, court, P) {
    const gap = footGap(court);
    return spans.map(function (s) {
      const m = (arms || []).filter(function (a) { return a[2] && a[3] >= 0 && a[0] > s.start - 1 && a[0] < s.end - 1.5; }), a = m[0];
      if (!a || a[0] > s.start + 4) return s;
      const b = m.filter(function (q) { return q[0] > a[0] + RESERVE.from && q[0] < a[0] + RESERVE.to && gap(a, q) < RESERVE.near; }).pop();
      if (!b) return s;
      const low = Math.min.apply(null, Array.from(P[0].subarray(Math.max(0, Math.round(a[0] / NET_STEP)), Math.round(b[0] / NET_STEP))));
      return low < RESERVE.dip ? { start: Math.max(s.start, b[0] - RESERVE.pre), end: s.end } : s;
    });
  }
  function deadScores(clips, src, motion, M) {
    const K = M.dead;
    // 分からない値は平均とみなす
    return deadInputs(clips, src, motion, M).map(function (x) {
      return x.reduce(function (o, q, i) { return o + (q === q ? K.w[i] * (q - K.mu[i]) / K.sd[i] : 0); }, K.w0);
    });
  }
  function deadInputs(clips, src, motion, M) {
    const F = courtFlights(src.fly, src.court), z = rallyScores(rallyInput(F, src, M.full), M.full);
    const st = motion.steps, T = Math.floor(st[st.length - 1]) + 8;
    // 1 秒ごとの値にそろえ、その動画の上から 1/4 の値を 1 とする
    const at = function (v) {
      const s = v.slice().sort(function (a, b) { return a - b; }), h = (s.length - 1) * 0.75, i0 = Math.floor(h);
      const n = s[i0] + (h - i0) * ((s[i0 + 1] === undefined ? s[i0] : s[i0 + 1]) - s[i0]) + 1e-4, u = v.map(function (x) { return Math.min(5, x / n); }), o = [];
      for (let t = 0, j = 0; t < T; t++) {
        while (j + 1 < st.length && st[j + 1] <= t) j++;
        if (t <= st[0]) o.push(u[0]);
        else if (j + 1 >= st.length) o.push(u[u.length - 1]);
        else o.push(u[j] + (u[j + 1] - u[j]) * (t - st[j]) / (st[j + 1] - st[j]));
      }
      return o;
    };
    const near = motion.far[0], back = motion.far[1];
    const G = [near.map(function (x, i) { return x + back[i]; }), back, near].map(at);
    const mean = function (a) { return a.length ? a.reduce(function (s, x) { return s + x; }, 0) / a.length : NaN; };
    const max = function (a) { return a.length ? Math.max.apply(null, a) : NaN; };
    const med = function (a) { if (!a.length) return NaN; const s = a.slice().sort(function (x, y) { return x - y; }), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
    return clips.map(function (c) {
      const s = c.start, e = c.end, a = Math.floor(s), b = Math.floor(e) + 1, zz = z.slice(a, b);
      const inside = function (l) { return l.filter(function (t) { return t >= s && t <= e; }).length; };
      const fl = F.map(function (q) { return Math.max(0, Math.min(q[1], e) - Math.max(q[0], s)); });
      const mv = src.move.slice(Math.floor(s * 2), Math.floor(e * 2)).filter(function (x) { return x !== null && x >= 0; }).map(function (x) { return Math.min(2, x); });
      const x = [e - s, max(zz), mean(zz), mean(zz.slice().sort(function (p, q) { return q - p; }).slice(0, 3)), inside(src.hits), inside(src.weak),
        fl.reduce(function (p, q) { return p + q; }, 0), fl.filter(function (q) { return q > 0; }).length, mean(mv), max(mv),
        (src.arms || []).some(function (q) { return q[0] >= s - 1 && q[0] <= s + 3; }) ? 1 : 0];
      G.forEach(function (g) {
        const y = g.slice(a, b);
        x.push(mean(y), max(y), med(y), y.length ? Math.min.apply(null, y) : NaN, mean(g.slice(Math.max(0, a - 3), a + 1)), mean(g.slice(b, b + 3)));
      });
      return x;
    });
  }

  const Detect = {
    deadClips: deadClips, absentClips: absentClips, deadScores: deadScores,
    SR: SR, HOP_SEC: HOP_SEC, GOLF: GOLF, TENNIS: TENNIS,
    createAccumulator: createAccumulator, accumulate: accumulate, envelope: envelope, prepare: prepare,
    netInputs: netInputs, poseInputs: poseInputs, poseScores: poseScores, canNet: canNet, netScores: netScores, netFor: netFor, netSpans: netSpans, netSplit: netSplit, netTurns: netTurns, netMerge: netMerge, netHidden: netHidden, netFaults: netFaults, netRealInputs: netRealInputs, netUnreal: netUnreal, netStarts: netStarts, walkClips: walkClips, missedPoints: missedPoints, missedInputs: missedInputs, overInputs: overInputs, overEnds: overEnds, beginInputs: beginInputs, beginStarts: beginStarts, moreInputs: moreInputs, moreEnds: moreEnds, trimClips: trimClips, walkScores: walkScores, deadInputs: deadInputs, walkMoves: walkMoves, detectHits: detectHits, fillReturns: fillReturns, cutDead: cutDead, golfClips: golfClips, tennisClips: tennisClips, tennisShots: tennisShots, serveShots: serveShots, fmt: fmt, withServes: withServes, dropTaps: dropTaps, tapTimes: tapTimes, withFlights: withFlights, longServes: longServes, byNearServes: byNearServes, addNearServes: addNearServes, sideFaults: sideFaults, footFaults: footFaults, returnFaults: returnFaults, netDistance: netDistance, nearOnly: nearOnly, nearPair: nearPair, pairRows: pairRows, endsAtNet: endsAtNet, showEnds: showEnds, endsWhenQuiet: endsWhenQuiet, sameSpotFaults: sameSpotFaults, fromSecondServe: fromSecondServe, fastTaps: fastTaps, cutAtTaps: cutAtTaps, startsAtMove: startsAtMove, endsAtRhythm: endsAtRhythm, farWindows: farWindows, startsAtFarServe: startsAtFarServe, loneServes: loneServes, serveSide: serveSide, warmupEnd: warmupEnd, inMatch: inMatch, longRally: longRally, conv1d: conv1d, convFast: convFast, convPlain: convPlain, serveClips: serveClips, rallyFeatures: rallyFeatures, rallyExtra: rallyExtra, rallySegments: rallySegments, rallyClips: rallyClips, splitAtRest: splitAtRest, trimHeads: trimHeads, trimIdle: trimIdle, cutTails: cutTails, endsAfterBall: endsAfterBall, noCourtClips: noCourtClips, mixRally: mixRally, startsByHits: startsByHits, startsAtServe: startsAtServe, endsAtSilence: endsAtSilence, hiddenRallies: hiddenRallies, joinHidden: joinHidden, fillGaps: fillGaps, splitAtServe: splitAtServe, addReturns: addReturns, rallyScores: rallyScores, startsWhileHidden: startsWhileHidden, joinShort: joinShort, courtFlights: courtFlights,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Detect;
  else root.Detect = Detect;
})(typeof self !== 'undefined' ? self : this);
