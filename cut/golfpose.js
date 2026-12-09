/*
 * ゴルフのフォームチェック: 骨格（MediaPipe Pose の 33 点）から、構え・トップ・インパクト・フィニッシュを見つけ、
 * 構えのときの自分の骨格を基準に「理想の位置」と比べる。右打ちを想定（左打ちは左右を入れ替える）。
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

  const NOSE = 0, EAR_L = 7, EAR_R = 8, SH_L = 11, SH_R = 12, EL_L = 13, WR_L = 15, WR_R = 16, HIP_L = 23, HIP_R = 24;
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

  /* 構え・トップ・インパクト・フィニッシュのフレームを選ぶ。impactT は打球音の時刻 */
  function phases(frames, impactT) {
    const ok = frames.filter(function (f) { return f.p; });
    if (ok.length < 10) return null;
    const near = function (t) { return ok.reduce(function (a, f) { return Math.abs(f.t - t) < Math.abs(a.t - t) ? f : a; }); };
    const impact = near(impactT);
    // トップ: 打つ前 1.5 秒以内で、左手首（右打ちの前の手）が一番高いところ
    const pre = ok.filter(function (f) { return f.t < impactT - 0.05 && f.t > impactT - 1.5; });
    if (!pre.length) return null;
    const wristY = function (f) { return f.p[WR_L][1]; };
    const top = pre.reduce(function (a, f) { return wristY(f) < wristY(a) ? f : a; });
    // 構え: トップより前で、手首が一番低く、ほとんど動いていないところ（テークバックの始まりの直前）
    const before = ok.filter(function (f) { return f.t < top.t - 0.3; });
    let address = before.length ? before.reduce(function (a, f) { return wristY(f) > wristY(a) ? f : a; }) : near(top.t - 1);
    // 一番低い所のうち最後（テークバックの直前）
    const low = wristY(address);
    before.forEach(function (f) { if (f.t > address.t && wristY(f) > low - 0.02 * (f.p[23][1] - f.p[11][1])) address = f; });
    const finish = near(Math.min(ok[ok.length - 1].t, impactT + 0.8));
    return { address: address, top: top, impact: impact, finish: finish };
  }

  /* チェック: [{ id, name, ok, value, ideal, message }] と、描くための基準 */
  function check(ph) {
    const A = ph.address.p, I = ph.impact.p, T = ph.top.p;
    const torso = dist(mid(A, SH_L, SH_R), mid(A, HIP_L, HIP_R));
    // ボールのある側: 構えで手首が腰より前（画面のどちら側）にある方
    const hipA = mid(A, HIP_L, HIP_R), handA = mid(A, WR_L, WR_R);
    const ballSide = handA[0] >= hipA[0] ? 1 : -1;
    // 後方から（肩が重なって見える）か、正面から（肩幅が広く見える）か
    const shoulderW = Math.abs(A[SH_L][0] - A[SH_R][0]) / torso;
    const view = shoulderW < 0.45 ? 'behind' : 'front';
    const out = [];
    const pct = function (x) { return Math.round(x * 100); };

    const hA = head(A), hI = head(I);
    const up = (hA[1] - hI[1]) / torso;            // 正: 起き上がり
    out.push({ id: 'headUp', name: 'インパクトの頭の高さ', ok: Math.abs(up) <= LIMITS.headUp, value: up,
      message: Math.abs(up) <= LIMITS.headUp ? '構えの高さを保てています'
        : up > 0 ? '頭が上がっています（体幹の ' + pct(up) + '%）。前傾を保ったまま打ちましょう'
          : '頭が沈んでいます（体幹の ' + pct(-up) + '%）。ひざを曲げすぎないように' });
    const side = (hI[0] - hA[0]) * ballSide / torso;   // 後方: 正はボール側（突っ込み）。正面: 目標側へのずれ
    out.push({ id: 'headSide', name: 'インパクトの頭の左右', ok: Math.abs(side) <= LIMITS.head, value: side,
      message: Math.abs(side) <= LIMITS.head ? '頭の位置が動いていません'
        : view === 'behind' ? (side > 0 ? '頭がボール側に突っ込んでいます' : '頭がボールから離れています（体が起き上がっています）')
          : '頭が左右に ' + pct(Math.abs(side)) + '% 動いています（体の軸がぶれています）' });

    if (view === 'behind') {
      const sA = spineAngle(A, ballSide), sI = spineAngle(I, ballSide), d = sI - sA;
      out.push({ id: 'spine', name: '前傾の角度', ok: Math.abs(d) <= LIMITS.spine, value: d,
        message: Math.abs(d) <= LIMITS.spine ? '構えの前傾を保てています（構え ' + Math.round(sA) + '° → インパクト ' + Math.round(sI) + '°）'
          : d < 0 ? '前傾が ' + Math.round(-d) + '° 起きています（構え ' + Math.round(sA) + '° → インパクト ' + Math.round(sI) + '°）。体が起き上がると手元が浮き、スライスやトップの原因に'
            : '前傾が ' + Math.round(d) + '° 深くなっています' });
      const hipI = mid(I, HIP_L, HIP_R), hm = (hipI[0] - hipA[0]) * ballSide / torso;
      out.push({ id: 'hip', name: 'インパクトの腰の位置', ok: hm <= LIMITS.hip, value: hm,
        message: hm <= LIMITS.hip ? '腰がボール側に出ていません'
          : '腰がボール側に出ています（体幹の ' + pct(hm) + '%）。お尻を後ろに残したまま回りましょう' });
    }

    const arm = elbowAngle(T, SH_L, EL_L, WR_L);
    if (T[EL_L][2] > 0.4 && T[WR_L][2] > 0.4) {
      out.push({ id: 'arm', name: 'トップの左腕', ok: arm >= LIMITS.arm, value: arm,
        message: arm >= LIMITS.arm ? '左腕が伸びています（' + Math.round(arm) + '°）'
          : '左ひじが曲がっています（' + Math.round(arm) + '°）。左腕を伸ばしたまま上げると、軌道が安定します' });
    }
    return { view: view, ballSide: ballSide, torso: torso, items: out };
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
    res.items.forEach(function (it) { if (!it.ok) bad[it.id] = true; });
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
    const mark = function (q, isBad) {
      const s = S(q);
      ctx.fillStyle = isBad ? red : yellow;
      ctx.beginPath(); ctx.arc(s[0], s[1], lw * (isBad ? 2.2 : 1.4), 0, Math.PI * 2); ctx.fill();
    };
    if (which === 'impact') {
      mark(head(P), bad.headUp || bad.headSide);
      if (res.view === 'behind') mark(mid(P, HIP_L, HIP_R), bad.hip);
    }
    if (which === 'top') mark(P[EL_L], bad.arm);
    ctx.restore();
  }

  const GolfPose = { phases: phases, check: check, draw: draw, head: head, LIMITS: LIMITS };
  if (typeof module !== 'undefined' && module.exports) module.exports = GolfPose;
  else root.GolfPose = GolfPose;
})(typeof self !== 'undefined' ? self : this);
