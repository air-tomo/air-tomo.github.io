/*
 * ゴルフのフォームチェック: 骨格（MediaPipe Pose の 33 点）から、構え・トップ・インパクト・フィニッシュを見つけ、
 * 構えのときの自分の骨格を基準に「理想の位置」と比べる。右打ち・左打ちは撮った向きと手の位置から自動で判断する。
 *
 * 骨格の点の番号（MediaPipe）: 0 鼻、7・8 耳、11・12 肩、13・14 ひじ、15・16 手首、23・24 腰、25・26 ひざ、27・28 足首
 * フレーム: { t: 秒, p: [[x, y, 見えている度合い], ...33] | null }（x, y は画素）
 *
 * 基準はレッスンで一般的な目安（数値は体の大きさ＝肩の中心から腰の中心までの長さ に対する割合）:
 *  - 頭: インパクトで構えの位置から上下・左右とも 体幹の 10〜12% 以内（起き上がり・沈み込み・突っ込みをしない）
 *  - 前傾: 後方から見て、構えの前傾角をインパクトまで保つ（8 度以内）
 *  - 腰: 後方から見て、インパクトで腰がボール側へ出ない（体幹の 10% 以内。出るのは「起き上がり」のもと）
 *  - トップの左腕: ひじの角度 160 度以上（伸びている）
 */
(function (root) {
  'use strict';

  const NOSE = 0, EAR_L = 7, EAR_R = 8, SH_L = 11, SH_R = 12, EL_L = 13, EL_R = 14, WR_L = 15, WR_R = 16, HIP_L = 23, HIP_R = 24;
  const LIMITS = { head: 0.12, headUp: 0.10, spine: 8, hip: 0.10, arm: 160 };

  const mid = function (p, a, b) { return [(p[a][0] + p[b][0]) / 2, (p[a][1] + p[b][1]) / 2]; };
  const dist = function (a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); };
  function head(p) {
    // 耳の中点（見えていなければ鼻）。前傾で鼻は動きやすいので耳を優先する
    if (p[EAR_L][2] > 0.5 && p[EAR_R][2] > 0.5) return mid(p, EAR_L, EAR_R);
    if (p[EAR_L][2] > 0.5) return [p[EAR_L][0], p[EAR_L][1]];
    if (p[EAR_R][2] > 0.5) return [p[EAR_R][0], p[EAR_R][1]];
    return [p[NOSE][0], p[NOSE][1]];
  }
  // 背骨の傾き（腰の中心 → 肩の中心が、真上から何度傾いているか。ボール側へ倒れると正）
  function spineAngle(p, ballSide) {
    const h = mid(p, HIP_L, HIP_R), s = mid(p, SH_L, SH_R);
    return Math.atan2((s[0] - h[0]) * ballSide, h[1] - s[1]) * 180 / Math.PI;
  }
  function elbowAngle(p, sh, el, wr) {
    const a = [p[sh][0] - p[el][0], p[sh][1] - p[el][1]], b = [p[wr][0] - p[el][0], p[wr][1] - p[el][1]];
    const c = (a[0] * b[0] + a[1] * b[1]) / (Math.hypot(a[0], a[1]) * Math.hypot(b[0], b[1]) + 1e-9);
    return Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI;
  }

  /* t0〜t1 のコマの骨格を、点ごとの中央値でまとめる（1 コマのぶれで判定が変わらないように）。t は代表のコマの時刻 */
  function medianPose(ok, center, t0, t1) {
    const fs = ok.filter(function (f) { return f.t >= t0 - 1e-6 && f.t <= t1 + 1e-6; });
    if (fs.length < 2) return center;
    const med = function (a) { a.sort(function (x, y) { return x - y; }); const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
    const p = center.p.map(function (q, k) {
      return [0, 1, 2].map(function (c) { return med(fs.map(function (f) { return f.p[k][c]; })); });
    });
    return { t: center.t, p: p };
  }

  /*
   * 構え・トップ・インパクト・フィニッシュのフレームを選ぶ。impactT は打球音の時刻。
   * あわせて、撮った向き（後方 behind ／ 正面 front）、ボールのある側、右打ち・左打ち（前の腕）を決める
   */
  function phases(frames, impactT) {
    const ok = frames.filter(function (f) { return f.p; });
    if (ok.length < 10) return null;
    const near = function (t) { return ok.reduce(function (a, f) { return Math.abs(f.t - t) < Math.abs(a.t - t) ? f : a; }); };
    const impact = near(impactT);
    const pre = ok.filter(function (f) { return f.t < impactT - 0.05 && f.t > impactT - 1.5; });
    if (!pre.length) return null;
    const both = function (f) { return (f.p[WR_L][1] + f.p[WR_R][1]) / 2; };
    const highest = function (y) { return pre.reduce(function (a, f) { return y(f) < y(a) ? f : a; }); };
    // まず両手首の平均で、だいたいのトップ
    const top0 = highest(both);
    // 構え: トップの 0.3〜1.5 秒前で、手首が一番低いところのうち最後（テークバックの始まりの直前）。
    // それより前はワッグルや歩いている所が入るので見ない
    const before = ok.filter(function (f) { return f.t < top0.t - 0.3 && f.t > top0.t - 1.5; });
    let address = before.length ? before.reduce(function (a, f) { return both(f) > both(a) ? f : a; }) : near(top0.t - 1);
    const low = both(address);
    before.forEach(function (f) { if (f.t > address.t && both(f) > low - 0.02 * (f.p[23][1] - f.p[11][1])) address = f; });

    // 向き・ボールの側・右打ち／左打ち
    const A = address.p, torso = dist(mid(A, SH_L, SH_R), mid(A, HIP_L, HIP_R));
    const hipA = mid(A, HIP_L, HIP_R), handA = mid(A, WR_L, WR_R);
    const ballSide = handA[0] >= hipA[0] ? 1 : -1;
    const view = Math.abs(A[SH_L][0] - A[SH_R][0]) / torso < 0.45 ? 'behind' : 'front';
    let right;
    if (view === 'behind') right = ballSide > 0;   // 右打ちを後ろから撮ると、ボールは体の右側に見える
    else right = mid(top0.p, WR_L, WR_R)[0] < hipA[0];   // 正面から: 右打ちのトップは手が画面の左（本人の右）
    const lead = right ? { sh: SH_L, el: EL_L, wr: WR_L } : { sh: SH_R, el: EL_R, wr: WR_R };

    // トップ: 前の手首（右打ちは左手首）が一番高いところ。後ろの手首は切り返しで高く見えることがある
    const top = highest(function (f) { return f.p[lead.wr][1]; });
    const finish = near(Math.min(ok[ok.length - 1].t, impactT + 0.8));
    // 判定に使う骨格は前後のコマの中央値: 構えは止まっている直前 0.2 秒、ほかは前後 0.03 秒
    return { address: medianPose(ok, address, address.t - 0.2, address.t), top: medianPose(ok, top, top.t - 0.03, top.t + 0.03),
      impact: medianPose(ok, impact, impact.t - 0.03, impact.t + 0.03), finish: medianPose(ok, finish, finish.t - 0.03, finish.t + 0.03),
      view: view, ballSide: ballSide, handed: right ? 'right' : 'left', lead: lead, torso: torso };
  }

  /* チェック: [{ id, name, ok, value, ideal, message }] と、描くための基準 */
  /*
   * 判定は 3 段階: ok（目安の内）・warn（目安を少し超えた: 1.25 倍まで。△ ぎりぎり）・ng（はっきり外れた ×）。
   * 目安ちょうど付近の値で ○ と × が入れ替わらないように
   */
  function grade(over) { return over <= 1 ? 'ok' : over <= 1.25 ? 'warn' : 'ng'; }

  // 外れたときの練習方法（レッスンで一般的なもの）
  const DRILLS = {
    headUp: '練習: 構えたときの頭の高さに目印（帽子のつばの先など）を決め、インパクトまでその高さのまま振る。ハーフスイングから',
    headSide: '練習: 頭の位置を動かさないよう、ボールの少し後ろを見たまま打つ。ハーフスイングで、フィニッシュまで顔を残す',
    spine: '練習: お尻の後ろに椅子やゴルフバッグを置き、お尻を付けたまま振る（前傾が起きると離れる）',
    hip: '練習: お尻のすぐ後ろに椅子やゴルフバッグを置き、インパクトでお尻が離れないように振る（壁ドリル）',
    arm: '練習: 左手だけでクラブを持ち、ひじを伸ばしたまま肩の高さまで上げる素振り。慣れたら両手で',
  };

  function check(ph) {
    const A = ph.address.p, I = ph.impact.p, T = ph.top.p;
    const torso = ph.torso, ballSide = ph.ballSide, view = ph.view, L = ph.lead;
    const hipA = mid(A, HIP_L, HIP_R);
    const out = [];
    const pct = function (x) { return Math.round(x * 100); };
    const add = function (id, name, value, level, okMsg, badMsg) {
      out.push({ id: id, name: name, value: value, level: level, ok: level === 'ok',
        message: level === 'ok' ? okMsg : (level === 'warn' ? '目安ぎりぎりです。' : '') + badMsg,
        drill: level === 'ok' ? null : DRILLS[id] });
    };

    const hA = head(A), hI = head(I);
    const up = (hA[1] - hI[1]) / torso;            // 正: 起き上がり
    add('headUp', 'インパクトの頭の高さ', up, grade(Math.abs(up) / LIMITS.headUp), '構えの高さを保てています',
      up > 0 ? '頭が上がっています（体幹の ' + pct(up) + '%）。前傾を保ったまま打ちましょう'
        : '頭が沈んでいます（体幹の ' + pct(-up) + '%）。ひざを曲げすぎないように');
    const side = (hI[0] - hA[0]) * ballSide / torso;   // 後方: 正はボール側（突っ込み）。正面: 左右のずれ
    add('headSide', 'インパクトの頭の左右', side, grade(Math.abs(side) / LIMITS.head), '頭の位置が動いていません',
      view === 'behind' ? (side > 0 ? '頭がボール側に突っ込んでいます（体幹の ' + pct(side) + '%）' : '頭がボールから離れています（体幹の ' + pct(-side) + '%。体が起き上がっています）')
        : '頭が左右に ' + pct(Math.abs(side)) + '% 動いています（体の軸がぶれています）');

    if (view === 'behind') {
      const sA = spineAngle(A, ballSide), sI = spineAngle(I, ballSide), d = sI - sA;
      const deg = '（構え ' + Math.round(sA) + '° → インパクト ' + Math.round(sI) + '°）';
      add('spine', '前傾の角度', d, grade(Math.abs(d) / LIMITS.spine), '構えの前傾を保てています' + deg,
        d < 0 ? '前傾が ' + Math.round(-d) + '° 起きています' + deg + '。体が起き上がると手元が浮き、スライスやトップの原因に'
          : '前傾が ' + Math.round(d) + '° 深くなっています' + deg);
      const hipI = mid(I, HIP_L, HIP_R), hm = (hipI[0] - hipA[0]) * ballSide / torso;
      add('hip', 'インパクトの腰の位置', hm, grade(hm / LIMITS.hip), '腰がボール側に出ていません',
        '腰がボール側に出ています（体幹の ' + pct(hm) + '%）。お尻を後ろに残したまま回りましょう');
    }

    const arm = elbowAngle(T, L.sh, L.el, L.wr), arm1 = ph.handed === 'right' ? '左' : '右';
    if (T[L.el][2] > 0.4 && T[L.wr][2] > 0.4) {
      const lack = LIMITS.arm - arm;   // 足りない角度（10 度までは △）
      add('arm', 'トップの' + arm1 + '腕', arm, lack <= 0 ? 'ok' : lack <= 10 ? 'warn' : 'ng', arm1 + '腕が伸びています（' + Math.round(arm) + '°）',
        arm1 + 'ひじが曲がっています（' + Math.round(arm) + '°）。' + arm1 + '腕を伸ばしたまま上げると、軌道が安定します');
    }
    return { view: view, ballSide: ballSide, torso: torso, handed: ph.handed, items: out };
  }

  const EDGES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32]];

  /*
   * 1 場面を描く: 自分の骨格（黄）と、構えを基準にした理想の位置（緑）。外れている所は赤。
   * which: 'address' | 'top' | 'impact' | 'finish'、sx・sy は画素 → キャンバスの倍率
   */
  function draw(ctx, ph, res, which, sx, sy) {
    const P = ph[which].p, A = ph.address.p, S = function (q) { return [q[0] * sx, q[1] * sy]; };
    const lw = Math.max(2, 3 * sx * 2), r0 = res.torso * sx;
    const bad = {};
    res.items.forEach(function (it) { if (it.level !== 'ok') bad[it.id] = it.level; });
    ctx.save();
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const green = 'rgba(80, 230, 120, 0.95)', yellow = 'rgba(255, 215, 40, 0.95)', red = 'rgba(255, 70, 60, 0.95)';
    if (which === 'impact' || which === 'top') {
      // 頭: 構えの位置を中心にした許容の円
      const hA = S(head(A));
      ctx.setLineDash([8 * sx * 2, 6 * sx * 2]);
      ctx.strokeStyle = green; ctx.lineWidth = lw;
      ctx.beginPath(); ctx.arc(hA[0], hA[1], r0 * LIMITS.head, 0, Math.PI * 2); ctx.stroke();
      if (res.view === 'behind') {
        // 前傾: 構えの背骨の線（腰から肩へ）を、今の腰の位置に置く
        const hipA = mid(A, HIP_L, HIP_R), shA = mid(A, SH_L, SH_R), hipP = mid(P, HIP_L, HIP_R);
        const a = S(hipP), b = S([hipP[0] + (shA[0] - hipA[0]) * 1.25, hipP[1] + (shA[1] - hipA[1]) * 1.25]);
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
        // 腰: 構えの腰の位置（縦の線）
        const x = hipA[0] * sx;
        ctx.beginPath(); ctx.moveTo(x, (hipA[1] - res.torso * 0.6) * sy); ctx.lineTo(x, (hipA[1] + res.torso * 0.6) * sy); ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    // 自分の骨格
    ctx.strokeStyle = yellow; ctx.lineWidth = lw;
    EDGES.forEach(function (e) {
      if (P[e[0]][2] < 0.3 || P[e[1]][2] < 0.3) return;
      const a = S(P[e[0]]), b = S(P[e[1]]);
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    });
    const orange = 'rgba(255, 160, 40, 0.95)';
    const mark = function (q, level) {
      const s = S(q);
      ctx.fillStyle = level === 'ng' ? red : level === 'warn' ? orange : yellow;
      ctx.beginPath(); ctx.arc(s[0], s[1], lw * (level ? 2.2 : 1.4), 0, Math.PI * 2); ctx.fill();
    };
    if (which === 'impact') {
      mark(head(P), bad.headUp === 'ng' || bad.headSide === 'ng' ? 'ng' : bad.headUp || bad.headSide);
      if (res.view === 'behind') mark(mid(P, HIP_L, HIP_R), bad.hip);
    }
    if (which === 'top') mark(P[ph.lead.el], bad.arm);
    ctx.restore();
  }

  const GolfPose = { phases: phases, check: check, draw: draw, head: head, LIMITS: LIMITS };
  if (typeof module !== 'undefined' && module.exports) module.exports = GolfPose;
  else root.GolfPose = GolfPose;
})(typeof self !== 'undefined' ? self : this);
