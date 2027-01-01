/* cut/overlay.js: コートの射影変換と、球の位置からのバウンド検出（合成データ）。node tests/test_overlay.js */
const O = require('../cut/overlay.js');
const fails = [];
function check(name, ok, info) { console.log((ok ? '  ok   ' : '  NG   ') + name + ': ' + info); if (!ok) fails.push(name); }

const corners = [[-209, 938], [1905, 940], [1163, 355], [657, 347]];
const court = O.courtFromCorners(corners);
const back = O.CORNERS.map((c) => O.apply(court.H, c[0], c[1]));
const err = Math.max.apply(null, back.map((p, i) => Math.hypot(p[0] - corners[i][0], p[1] - corners[i][1])));
check('corners map back', err < 1e-6, err.toExponential(1) + ' px');
const g = O.apply(court.Hinv, ...O.apply(court.H, 1.5, 7.0));
check('inverse', Math.hypot(g[0] - 1.5, g[1] - 7.0) < 1e-6, g.map((x) => x.toFixed(3)).join(', '));

// 合成: 奥のコートの (1.0, 18.0) と手前の (-2.0, 4.0) に落ちる球。画面上では落ちてきて（v が増え）跳ね返る（v が減る）
function path(t0, land, n) {
  const p = O.apply(court.H, land[0], land[1]), out = [];
  for (let i = -n; i <= n; i++) out.push([+(t0 + i / 30).toFixed(4), p[0] + i * 4, p[1] - Math.abs(i) * 9]);
  return out;
}
const track = path(2.0, [1.0, 18.0], 8).concat(path(3.4, [-2.0, 4.0], 8)).concat(path(4.8, [4.7, 10.0], 8));
const hits = [{ t: 1.2, loud: false }, { t: 2.7, loud: true }, { t: 4.1, loud: false }];
const b = O.findBounces(track, court, hits);
const s = b.map((x) => x.t.toFixed(2) + ' (' + x.x.toFixed(1) + ',' + x.y.toFixed(1) + ') ' + x.call).join(' / ');
check('bounces found', b.length === 3, s);
check('IN / OUT', b.length === 3 && b[0].call === 'IN' && b[1].call === 'IN' && b[2].call === 'OUT', s);
check('position', b.length && Math.hypot(b[0].x - 1.0, b[0].y - 18.0) < 0.3, b.length ? b[0].x.toFixed(2) + ', ' + b[0].y.toFixed(2) : '-');
// 手前の選手が打った球（手前のコートで下へ来て、打たれて上へ速く戻る）はバウンドにしない（打球音がなくても）
{
  const p = O.apply(court.H, 1.0, 1.0), tr = [];
  for (let i = -8; i <= 8; i++) tr.push([+(3 + i / 30).toFixed(4), p[0] + i * 3, i <= 0 ? p[1] + i * 6 : p[1] - i * 40]);
  const b3 = O.findBounces(tr, court, []);
  check('near player hit is not a bounce', b3.length === 0, b3.length + ' bounce(s)');
}
// 合成画像（緑の地面に白線）からコートの 4 隅を自動で見つける
{
  const W = 480, Hh = 270, k = 1920 / W;
  const truth = [[-209, 938], [1905, 940], [1163, 355], [657, 347]];
  const Hc = O.homography(O.CORNERS, truth.map((p) => [p[0] / k, p[1] / k]));
  const img = new Uint8ClampedArray(W * Hh * 4);
  for (let i = 0; i < W * Hh; i++) { img[i * 4] = 60; img[i * 4 + 1] = 110; img[i * 4 + 2] = 70; img[i * 4 + 3] = 255; }
  const L = 23.77, D = 5.485, S = 4.115, SV = 6.40;
  const segs = [[-D, 0, D, 0], [-D, L, D, L], [-D, 0, -D, L], [D, 0, D, L], [-S, 0, -S, L], [S, 0, S, L],
    [-S, L / 2 - SV, S, L / 2 - SV], [-S, L / 2 + SV, S, L / 2 + SV], [0, L / 2 - SV, 0, L / 2 + SV]];
  for (const l of segs) for (let j = 0; j <= 2000; j++) {
    const p = O.apply(Hc, l[0] + (l[2] - l[0]) * j / 2000, l[1] + (l[3] - l[1]) * j / 2000);
    const x = Math.round(p[0]), y = Math.round(p[1]);
    if (x >= 0 && y >= 0 && x < W && y < Hh) { const i = (y * W + x) * 4; img[i] = img[i + 1] = img[i + 2] = 235; }
  }
  const r = O.autoCourt(img, W, Hh);
  const err = r && r.corners ? Math.max(...r.corners.map((c, i) => Math.hypot(c[0] - truth[i][0], c[1] - truth[i][1]))) : Infinity;
  check('auto court corners', err < 40, r ? 'score ' + r.score.toFixed(2) + ' err ' + err.toFixed(0) + 'px' : 'null');
}
// 低い位置から: 奥の半分はネットの陰で見えず、手前のサービスラインも薄くて一部しか写らない
{
  const W = 480, Hh = 270, k = 1920 / W;
  const truth = [[85, 939], [1873, 907], [1145, 628], [738, 635]];
  const Hc = O.homography(O.CORNERS, truth.map((p) => [p[0] / k, p[1] / k]));
  const img = new Uint8ClampedArray(W * Hh * 4);
  for (let i = 0; i < W * Hh; i++) { img[i * 4] = 50; img[i * 4 + 1] = 90; img[i * 4 + 2] = 110; img[i * 4 + 3] = 255; }
  const L = 23.77, D = 5.485, S = 4.115, SV = 6.40;
  const segs = [[-D, 0, D, 0], [-D, 0, -D, L / 2], [D, 0, D, L / 2], [-S, 0, -S, L / 2], [S, 0, S, L / 2],
    [-S, L / 2 - SV, -1.5, L / 2 - SV], [0, L / 2 - SV, 0, L / 2]];
  for (const l of segs) for (let j = 0; j <= 2000; j++) {
    const p = O.apply(Hc, l[0] + (l[2] - l[0]) * j / 2000, l[1] + (l[3] - l[1]) * j / 2000);
    const x = Math.round(p[0]), y = Math.round(p[1]);
    if (x >= 0 && y >= 0 && x < W && y < Hh) { const i = (y * W + x) * 4; img[i] = img[i + 1] = img[i + 2] = 235; }
  }
  const r = O.autoCourt(img, W, Hh);
  const near = r && r.corners ? Math.max(...[0, 1].map((i) => Math.hypot(r.corners[i][0] - truth[i][0], r.corners[i][1] - truth[i][1]))) : Infinity;
  const far = r && r.corners ? Math.max(...[2, 3].map((i) => Math.hypot(r.corners[i][0] - truth[i][0], r.corners[i][1] - truth[i][1]))) : Infinity;
  check('auto court from a low camera (far half hidden)', near < 40 && far < 160, r ? 'score ' + r.score.toFixed(2) + ' near err ' + near.toFixed(0) + 'px, far ' + far.toFixed(0) + 'px' : 'null');
}
// カメラが少し傾いて、手前の左のサイドラインが 20° より寝る（公開試合の実例の 4 隅）。照明の柱も立っている
{
  const W = 480, Hh = 270, k = 1920 / W, L = 23.77, D = 5.485, S = 4.115, SV = 6.40;
  const truth = [[42, 918], [2130, 980], [1352, 680], [898, 682]];
  const Hc = O.homography(O.CORNERS, truth.map((p) => [p[0] / k, p[1] / k]));
  const img = new Uint8ClampedArray(W * Hh * 4);
  for (let i = 0; i < W * Hh; i++) { img[i * 4] = 50; img[i * 4 + 1] = 90; img[i * 4 + 2] = 150; img[i * 4 + 3] = 255; }
  const dot = (x, y) => { if (x >= 0 && y >= 0 && x < W && y < Hh) { const i = (y * W + x) * 4; img[i] = img[i + 1] = img[i + 2] = 235; } };
  for (const l of [[-D, 0, D, 0], [-D, 0, -D, L], [D, 0, D, L], [-S, 0, -S, L], [S, 0, S, L], [-S, L / 2 - SV, S, L / 2 - SV], [0, L / 2 - SV, 0, L / 2]]) for (let j = 0; j <= 2000; j++) {
    const p = O.apply(Hc, l[0] + (l[2] - l[0]) * j / 2000, l[1] + (l[3] - l[1]) * j / 2000);
    dot(Math.round(p[0]), Math.round(p[1]));
  }
  for (let y = 20; y < 170; y++) { dot(229, y); dot(230, y); }
  const r = O.autoCourt(img, W, Hh);
  const err = r && r.corners ? Math.max(...r.corners.map((c, i) => Math.hypot(c[0] - truth[i][0], c[1] - truth[i][1]))) : Infinity;
  check('auto court from a tilted low camera', err < 60 && r.low, r ? 'err ' + err.toFixed(0) + 'px low ' + r.low : 'null');
  const h = O.cameraHeight(truth);
  check('camera height from the corners', h > 1.5 && h < 2.2, h.toFixed(2) + ' m');
  // 高さ 4.4 m（公開試合と同じくらい）のコートは、低い位置用の探し方で見つかっても「高い」。3 m なら見つけ方しだい
  const at = (hc) => [[-D, 0], [D, 0], [D, L], [-D, L]].map((q) => [960 + 1400 * q[0] / (q[1] + 8), 300 + 1400 * hc / (q[1] + 8)]);
  check('a high camera is not low even if found by the low search', !O.isLow(at(4.4), true) && O.isLow(at(3), true) && !O.isLow(at(3), false) && O.isLow(at(1.8), false), O.cameraHeight(at(4.4)).toFixed(2) + ' m');
}
// 地面近く（高さ 0.85 m、ベースラインの 6 m 後ろ）から撮ったコート: サイドラインもほぼ横に寝て、奥の半面は数画素に潰れる。
// 手前は砂で一面に白い点がある（クレー・砂入り人工芝）。ネットの白帯も描く
{
  const W = 480, Hh = 270, k = 1920 / W, L = 23.77, D = 5.485, S = 4.115, SV = 6.40;
  const f = 336, hc = 0.85, Zc = 6, yh = 115, u0 = 240;
  const P = (X, Y, Z) => [u0 + f * X / (Y + Zc), yh + f * (hc - (Z || 0)) / (Y + Zc)];
  const img = new Uint8ClampedArray(W * Hh * 4);
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, sand = y > yh + 8 && rnd() < 0.05 * (y - yh) / (Hh - yh);
    img[i] = sand ? 200 : 40; img[i + 1] = sand ? 205 : 60; img[i + 2] = sand ? 230 : 150; img[i + 3] = 255;
  }
  const line = (a, b) => { for (let j = 0; j <= 3000; j++) {
    const t = j / 3000, p = P(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);
    const x = Math.round(p[0]), y = Math.round(p[1]);
    if (x >= 0 && y >= 0 && x < W && y < Hh) { const i = (y * W + x) * 4; img[i] = img[i + 1] = img[i + 2] = 235; }
  } };
  [[-D, 0, D, 0], [-D, 0, -D, L], [D, 0, D, L], [-S, 0, -S, L], [S, 0, S, L], [-S, L / 2 - SV, S, L / 2 - SV], [0, L / 2 - SV, 0, L / 2 + SV],
    [-S, L / 2 + SV, S, L / 2 + SV], [-D, L, D, L]].forEach((l) => line([l[0], l[1], 0], [l[2], l[3], 0]));
  line([-6.4, L / 2, 1.07], [0, L / 2, 0.914]); line([0, L / 2, 0.914], [6.4, L / 2, 1.07]);
  const truth = O.CORNERS.map((c) => P(c[0], c[1]).map((v) => v * k));
  const r = O.autoCourt(img, W, Hh);
  const near = r && r.corners ? Math.max(...[0, 1].map((i) => Math.hypot(r.corners[i][0] - truth[i][0], r.corners[i][1] - truth[i][1]))) : Infinity;
  const far = r && r.corners ? Math.max(...[2, 3].map((i) => Math.hypot(r.corners[i][0] - truth[i][0], r.corners[i][1] - truth[i][1]))) : Infinity;
  check('auto court from ground level (camera 0.85 m)', near < 40 && far < 40, r ? 'score ' + r.score.toFixed(2) + ' near err ' + near.toFixed(0) + 'px, far ' + far.toFixed(0) + 'px' : 'null');
}
// コートの線が見つからない動画: 軌道だけ描く（IN／OUT・コートの図なし）で落ちない
{
  const calls = [];
  const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : (...a) => calls.push(k)), set: (t, k, v) => { t[k] = v; return true; } });
  let ok = true;
  try { O.drawFrame(ctx, 1.0, { track: [[0.9, 100, 100], [0.95, 110, 105], [1.0, 120, 110]], bounces: [] }, null, 1, 1920, 1080); } catch (e) { ok = false; }
  check('draw without a court (track only)', ok && calls.includes('stroke') && !calls.includes('roundRect'), calls.length + ' calls');
}
// コートの角の後ろから斜めに撮った動画: ふつうの探し方では見つからず、見直し（betterCourt）で見つかる。正しいコートは差し替えない
{
  const W = 480, Hh = 270, k = 1920 / W, truth = [[4, 798], [1026, 1192], [1712, 636], [1158, 578]];
  const Hc = O.homography(O.CORNERS, truth.map((p) => [p[0] / k, p[1] / k])), img = new Uint8ClampedArray(W * Hh * 4);
  for (let i = 0; i < W * Hh; i++) { img[i * 4] = 50; img[i * 4 + 1] = 90; img[i * 4 + 2] = 110; img[i * 4 + 3] = 255; }
  const L = 23.77, D = 5.485, S = 4.115, SV = 6.40;
  for (const l of [[-D, 0, D, 0], [-D, L, D, L], [-D, 0, -D, L], [D, 0, D, L], [-S, 0, -S, L], [S, 0, S, L], [-S, L / 2 - SV, S, L / 2 - SV], [-S, L / 2 + SV, S, L / 2 + SV], [0, L / 2 - SV, 0, L / 2 + SV]]) for (let j = 0; j <= 2000; j++) {
    const p = O.apply(Hc, l[0] + (l[2] - l[0]) * j / 2000, l[1] + (l[3] - l[1]) * j / 2000), x = Math.round(p[0]), y = Math.round(p[1]);
    if (x >= 0 && y >= 0 && x < W && y < Hh) { const i = (y * W + x) * 4; img[i] = img[i + 1] = img[i + 2] = 235; }
  }
  const a = O.autoCourt(img, W, Hh), r = O.betterCourt([img, img, img], W, Hh, null);
  const err = r && r.corners ? Math.max(...r.corners.map((c, i) => Math.hypot(c[0] - truth[i][0], c[1] - truth[i][1]))) : Infinity;
  check('court filmed from behind the corner', !(a && a.corners) && err < 60, r ? 'score ' + r.score.toFixed(2) + ' err ' + err.toFixed(0) + 'px' : 'null');
  const good = { score: 0.9, corners: truth };
  check('a good court is kept', O.betterCourt([img], W, Hh, good) === good, 'kept');
  const plain = new Uint8ClampedArray(W * Hh * 4).fill(90);
  check('no court in the picture: none', O.betterCourt([plain], W, Hh, null) === null, 'null');
}
// 金網ごしに低い位置（1.4 m）から撮った動画: 網と柵の横棒があっても、網を埋めて正しいコートを見つける
{
  const W = 480, Hh = 270, k = 1920 / W, truth = [[-196, 536], [1892, 540], [1092, 352], [520, 340]];
  const Hc = O.homography(O.CORNERS, truth.map((p) => [p[0] / k, p[1] / k])), img = new Uint8ClampedArray(W * Hh * 4);
  const set = (x, y, r, g, b) => { if (x >= 0 && y >= 0 && x < W && y < Hh) { const i = (y * W + x) * 4; img[i] = r; img[i + 1] = g; img[i + 2] = b; img[i + 3] = 255; } };
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) set(x, y, 140, 160, 140);
  const L = 23.77, D = 5.485, S = 4.115, SV = 6.40;
  for (const l of [[-D, 0, D, 0], [-D, L, D, L], [-D, 0, -D, L], [D, 0, D, L], [-S, 0, -S, L], [S, 0, S, L], [-S, L / 2 - SV, S, L / 2 - SV], [-S, L / 2 + SV, S, L / 2 + SV], [0, L / 2 - SV, 0, L / 2 + SV]]) for (let j = 0; j <= 2000; j++) {
    const p = O.apply(Hc, l[0] + (l[2] - l[0]) * j / 2000, l[1] + (l[3] - l[1]) * j / 2000);
    set(Math.round(p[0]), Math.round(p[1]), 235, 235, 235);
  }
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) if ((x + y) % 16 < 2 || (x - y + 480) % 16 < 2 || (y > 240 && y < 252)) set(x, y, 30, 30, 35);
  let a = O.autoCourt(img, W, Hh);
  const r = O.betterCourt([img, img, img], W, Hh, a && a.corners ? a : null);
  const err = r && r.corners ? Math.max(...r.corners.map((c, i) => Math.hypot(c[0] - truth[i][0], c[1] - truth[i][1]))) : Infinity;
  check('court filmed through a chain-link fence', err < 60, r ? 'err ' + err.toFixed(0) + 'px' : 'null');
  // 同じ金網ごしでも、白線がほとんど写っていない場面で、よそのコートを渡されたら使わない
  const bare = new Uint8ClampedArray(img);
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; if (bare[i] > 200) { bare[i] = 140; bare[i + 1] = 160; bare[i + 2] = 140; } }
  const bad = { corners: [[-40, 700], [1149, 692], [1219, 492], [734, 489]], score: 1 };
  check('a wrong court behind a fence is dropped', O.betterCourt([bare, bare, bare], W, Hh, bad) === null, 'null');
}
// 左上のスコア表示の枠（ほぼ長方形）は、コートと取り違えない
{
  const W = 480, Hh = 270, img = new Uint8ClampedArray(W * Hh * 4);
  for (let i = 0; i < W * Hh; i++) { img[i * 4] = 60; img[i * 4 + 1] = 110; img[i * 4 + 2] = 160; img[i * 4 + 3] = 255; }
  const box = [[20, 200], [180, 200], [179, 40], [21, 40]], Hc = O.homography(O.CORNERS, box), L = 23.77, D = 5.485, S = 4.115, SV = 6.40;
  for (const l of [[-D, 0, D, 0], [-D, L, D, L], [-D, 0, -D, L], [D, 0, D, L], [-S, 0, -S, L], [S, 0, S, L], [-S, L / 2 - SV, S, L / 2 - SV], [-S, L / 2 + SV, S, L / 2 + SV], [0, L / 2 - SV, 0, L / 2 + SV]]) for (let j = 0; j <= 2000; j++) {
    const p = O.apply(Hc, l[0] + (l[2] - l[0]) * j / 2000, l[1] + (l[3] - l[1]) * j / 2000), i = (Math.round(p[1]) * W + Math.round(p[0])) * 4;
    img[i] = img[i + 1] = img[i + 2] = 235;
  }
  const r = O.autoCourt(img, W, Hh);
  check('a flat frame (scoreboard) is not a court', O.cameraHeight(box) > 30 && !(r && r.corners && O.cameraHeight(r.corners) > 30), O.cameraHeight(box).toFixed(0) + ' m');
}
{ // プレーが続いたのに OUT: 線の近くなら IN、遠ければ外す。区間の残りが短ければ OUT のまま。raw なら直さない
  const mk = (dx, rest) => {   // 横 dx m に落ちて跳ねる球のあと、rest 秒だけ球の見えない区間が続く
    const t = [];
    for (let i = 0; i <= 24; i++) { const k = (i - 12) / 12, p = O.apply(court.H, dx, 17 + 3 * k); t.push([i / 30, p[0], p[1] - 130 * Math.abs(k)]); }
    for (let i = 25; i / 30 <= 0.4 + rest; i++) t.push([i / 30, null, null]);
    return t;
  };
  const call = (dx, rest, hits, o) => O.findBounces(mk(dx, rest), court, (hits || []).map((h) => ({ t: h })), Object.assign({ serve: -9 }, o)).map((x) => x.call).join(' ') || '-';
  const r = [call(4.5, 2), call(4.5, 8), call(6.5, 2), call(6.5, 8), call(4.5, 4, [1, 2.2]), call(4.5, 4, [1]), call(4.5, 8, [], { raw: true })];
  check('OUT while the rally goes on', r.join(',') === 'OUT,IN,OUT,-,IN,OUT,OUT', r.join(','));
}
{ // 1 コマ（1/15 秒）で 80px より大きく動く速い球も、つながった道すじとして扱う。飛んだ点は今までどおり除く。跳ねてすぐ打った所は数えない
  // 公開の試合で実際に見逃した道すじ（手前へ落ちてくる球。落ちる直前だけ 1 コマ 80px を超える）
  const slow = O.courtFromCorners([[-113, 642], [1038, 859], [1771, 570], [1184, 542]]);
  const a = O.findBounces([[0.067, 1607, 470], [0.133, 1561, 461], [0.2, 1514, 456], [0.267, 1465, 452], [0.333, 1413, 450], [0.4, 1359, 450], [0.467, 1302, 454], [0.533, 1241, 462], [0.6, 1179, 472], [0.667, 1113, 488], [0.733, 1043, 506], [0.8, 973, 529], [0.867, 895, 558], [0.933, 815, 592], [1, 737, 626], [1.067, 691, 599], [1.133, 647, 578], [1.2, 603, 564], [1.267, 557, 556], [1.333, 509, 551]], slow, [], { serve: -9 });
  check('fast ball near the camera', a.length === 1 && Math.abs(a[0].t - 1) < 0.1, a.map((b) => b.t.toFixed(2) + ' ' + b.y.toFixed(1)).join(' / ') || '-');
  const two = path(1.0, [-2.0, 4.0], 7).concat(path(1.5, [-2.2, 3.0], 7)).sort((x, y) => x[0] - y[0]);
  const c = O.findBounces(two, court, [], { serve: -9 });
  check('no second bounce on the same side within 0.6 s', c.length === 1, c.length + ' bounce(s)');
}
{ // OUT のすぐ後に反対側へ落ちていれば（打ち返された）プレーは続いている。反対側に落ちなければ OUT のまま
  const hop = (t0, x, y) => { const o = []; for (let i = -7; i <= 7; i++) { const k = i / 7, p = O.apply(court.H, x, y + 2 * k); o.push([t0 + i / 30, p[0], p[1] - 90 * Math.abs(k)]); } return o; };
  const end = (t) => { const o = []; for (let i = 1; i <= 15; i++) o.push([t + i / 15, null, null]); return o; };
  const f = (tr) => O.findBounces(tr, court, [], { serve: -9 }).map((b) => b.call).join(' ');
  const r = [f(hop(1, 4.5, 18).concat(end(4.0))), f(hop(1, 4.5, 18).concat(hop(2.5, 0, 5), end(4.0)))];
  check('OUT is dropped when the ball comes back', r[0] === 'OUT' && r[1] === 'IN IN', r.join(' / '));
}
{ // 追跡が見失った落下点を、飛んでいる球の線の谷で補う。反対向きの線・離れた線では足さない
  const line = (t0, t1, x0, x1, y, h0, h1) => { const o = []; for (let i = 0; i <= 4; i++) { const k = i / 4, p = O.apply(court.H, x0 + (x1 - x0) * k, y); o.push(p[0] / 1920, (p[1] - (h0 + (h1 - h0) * k)) / 1080); } return [t0, t1, 0, o]; };
  const tr = []; for (let i = 0; i < 60; i++) tr.push([i / 15, null, null]);
  const down = line(1.0, 1.3, -2, -2.2, 4, 200, 5), up = line(1.33, 1.63, -2.2, -2.4, 4, 5, 120), far = line(1.33, 1.63, 2.2, 2.4, 4, 5, 120);
  const n = (fly) => O.findBounces(tr, court, [], { serve: -9, fly: fly });
  const a = n([down, up]);
  check('bounce from flight lines', a.length === 1 && Math.abs(a[0].x + 2.2) < 0.4 && Math.abs(a[0].y - 4) < 0.6 && a[0].call === 'IN', a.map((b) => b.t.toFixed(2) + ' ' + b.x.toFixed(1) + ',' + b.y.toFixed(1) + ' ' + b.call).join(' / ') || '-');
  check('no bounce from unrelated lines', n([down, far]).length === 0 && n([down]).length === 0 && n(null).length === 0, n([down, far]).length + '');
}
console.log('test_overlay:', fails.length ? 'NG ' + fails.join(', ') : 'OK');
process.exit(fails.length ? 1 : 0);
