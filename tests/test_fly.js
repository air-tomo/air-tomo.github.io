// 飛んでいるボールの軌跡（FlyScan.c）と、それで区間を直す処理（Detect.withFlights）。合成した絵と区間で確かめる
const { execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
global.self = global;
const D = require('../cut/detect.js');
let bad = 0;
const check = (n, ok, d) => { console.log((ok ? '  ok   ' : '  NG   ') + n + ': ' + d); if (!ok) bad++; };

// 1) C: 灰色の背景に、飛ぶ球（小さい点）と歩く人（大きい四角）
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fly-')), bin = path.join(dir, 'fly');
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));   // 溜まるとディスクがいっぱいになる
execFileSync('cc', ['-O2', '-o', bin, path.join(__dirname, 'public/fly/flymain.c'), path.join(__dirname, '../apps/cut-app/ios/App/App/FlyScan.c'), '-lm']);
const W = 960, H = 540, N = 60, raw = Buffer.alloc(W * H * N, 90);
const box = (f, x, y, w, h, v) => { for (let j = Math.round(y); j < y + h; j++) for (let i = Math.round(x); i < x + w; i++) if (i >= 0 && i < W && j >= 0 && j < H) raw[f * W * H + j * W + i] = v; };
for (let f = 0; f < N; f++) {
  box(f, 200 + f * 3, 250, 60, 160, 30);
  if (f >= 10 && f < 40) box(f, 480 + (f - 10) * 5, 100 + (f - 10) * 4, 4, 4, 220);
}
const tr = JSON.parse(execFileSync(bin, [W, H, 30, 100].map(String), { input: raw, maxBuffer: 1e8 }));
const b = tr.filter((r) => r[2] >= 20)[0];
check('ball track found', !!b && Math.abs(b[0] - 100.33) < 0.1 && Math.abs(b[1] - 101.3) < 0.1 && Math.abs(b[3][0] * W - 482) < 8, JSON.stringify(b && b.slice(0, 3)));
check('walking person is not a ball', tr.filter((r) => r[3][1] * H > 260 && r[2] >= 7).length === 0, tr.length + ' 本');
const still = JSON.parse(execFileSync(bin, [W, H, 30, 0].map(String), { input: Buffer.alloc(W * H * 10, 90) }));
check('still picture has no track', still.length === 0, still.length + ' 本');

// 2) 区間を直す
const court = [[0.1, 0.9], [0.9, 0.9], [0.65, 0.3], [0.35, 0.3]];
const fl = (t, x) => { const p = []; for (let i = 0; i < 15; i++) p.push((x || 0.45) + i * 0.008, 0.2 + i * 0.01); return [t, t + 0.5, 15, p]; };
const clips = [{ start: 20, end: 28, hits: 4 }, { start: 50, end: 53, hits: 1 }, { start: 70, end: 80, hits: 5 }];
const F = [fl(19.3), fl(22), fl(24), fl(28.3), fl(72), fl(75), fl(51, 0.02)];
const r = D.withFlights(clips, F, court);
check('start goes back to the serve', Math.abs(r[0].start - 18.3) < 0.01, r[0].start);
check('end follows the last flight', Math.abs(r[0].end - 30.3) < 0.01, r[0].end);
check('one noise without a ball is dropped (neighbour court ignored)', r.length === 2, r.map((c) => c.start).join(' '));
check('too few flights: unchanged', D.withFlights(clips, F.slice(0, 3), court) === clips, 'そのまま');
// 3) アプリがコートの 4 隅を同じ座標（1920×1080）で渡しているか
const app = fs.readFileSync(path.join(__dirname, '../cut/app.js'), 'utf8');
check('app passes corners as 1920x1080', /withFlights\(clips, state\.fly, state\.courtPx && state\.courtPx\.map\(function \(p\) \{ return \[p\[0\] \/ 1920, p\[1\] \/ 1080\]/.test(app), 'cut/app.js');
// 4) サーブと球の軌跡で作り直す区間
const arms = [], F2 = [], T2 = [];
for (let k = 0; k < 10; k++) {
  const t = 30 + k * 30;
  if (k === 3) { arms.push([t - 8, t - 7.7, 1]); F2.push(fl(t - 7.5)); }        // 1st サーブのフォルト
  arms.push([t, t + 0.4, 1]); T2.push(t);
  for (let j = 0; j < 5; j++) F2.push(fl(t + 0.6 + j * 1.5));
}
const good = T2.map((t) => ({ start: t - 1.5, end: t + 8, hits: 4 })), off = T2.map((t) => ({ start: t - 9, end: t + 15, hits: 4 }));
const far = { start: 400, end: 410, hits: 5 };
const nw = D.byNearServes(off.concat([far]), arms, F2, court, [31, 33], false);
check('bad clips are rebuilt from the serves', !!nw && nw.length === 11 && T2.every((t, i) => Math.abs(nw[i].start - (t - 1)) < 0.01 && Math.abs(nw[i].end - (t + 8.6)) < 0.01), nw && nw.length);
check('first-serve fault is dropped, far clip is kept', !!nw && !nw.some((c) => c.start < 113 && c.start > 105) && nw[10] === far, 'ok');
check('good clips are left alone', D.byNearServes(good, arms, F2, court, [], false) === null, 'null');
check('low camera: used whenever the ball is visible', !!D.byNearServes(good, arms, F2, court, [], true), 'ok');
check('ball not visible: left alone', D.byNearServes(off, arms, F2.slice(0, 12), court, [], true) === null, 'null');
// サーブ集: ポイントの始まり（腕 → 打球音 → 始まり+1.5 秒）と、ベースラインの後ろで腕を上げた所。ネット際のスマッシュは入れない
const sCourt = [[0.1, 0.9], [0.9, 0.9], [0.7, 0.4], [0.3, 0.4]];
const shots = D.serveShots([{ start: 10, end: 20 }, { start: 40, end: 50 }, { start: 70, end: 80 }], [43, 45], [], [[11, 12, 1, 0.5, 0.92], [30, 30.5, 1, 0.5, 0.95], [60, 60.5, 1, 0.5, 0.6], [90, 90.5, 0, 0.5, 0.95]], sCourt, 100).clips.map(function (c) { return +c.at.toFixed(1); });
check('serve collection: arms, sound, start, extra serve; no smash', JSON.stringify(shots) === JSON.stringify([12.2, 30.7, 43, 71.5]), JSON.stringify(shots));
// 5) 球が見えない動画: いつもの区間が長すぎて合わないときだけ、サーブと打球音の続きで区切る
const snd = [], long = [];
T2.forEach((t) => { for (let j = 0; j < 4; j++) snd.push(t + 0.7 + j * 2); long.push({ start: t - 9, end: t + 15, hits: 4 }); });
const q = D.byNearServes(long, arms, [], court, snd, true);
check('ball not visible, clips too long: rebuilt from serve + sound', !!q && q.length === 10 && T2.every((t, i) => Math.abs(q[i].start - (t - 1)) < 0.01 && Math.abs(q[i].end - (t + 8.5)) < 0.01), q && q.length);
check('ball not visible, clips fine: left alone', D.byNearServes(good, arms, [], court, snd, true) === null, 'null');
check('no sound after serves: left alone', D.byNearServes(long, arms, [], court, [31, 33], true) === null, 'null');
const mid = { start: T2[0] + 12, end: T2[0] + 18, hits: 3 }, close = arms.map((a) => a.slice());
const f3 = F2.concat([]); const nm = D.byNearServes(off.slice(1).concat([mid]), close.map((a) => [a[0] * 0.9, a[1] * 0.9, 1]), f3.map((f) => [f[0] * 0.9, f[1] * 0.9, f[2], f[3]]), court, [], true);
check('clip squeezed between two serves of one game is dropped', !!nm && nm.indexOf(mid) < 0, nm && nm.length);
// 6) 試合前の打ち合い: 頭の 5 分は休みなく球が飛び、そのあと 30 秒ごとのポイント
const wf = [], wc = [], wa = [];
for (let t = 1; t < 300; t += 4) wf.push(fl(t));
for (let t = 10; t < 290; t += 40) wc.push({ start: t, end: t + 8, hits: 4 });
for (let k = 0; k < 20; k++) { const t = 330 + k * 30; wa.push([t, t + 0.4, 1]); wc.push({ start: t - 1, end: t + 8, hits: 4 }); for (let j = 0; j < 4; j++) wf.push(fl(t + 0.6 + j * 1.5)); }
const we = D.warmupEnd(wc, wa, wf, court, 1200);
check('warm-up before the match is found', we >= 200 && we <= 300, we);
check('serves in the first minutes: not a warm-up', D.warmupEnd(wc, wc.map((c) => [c.start + 1, c.start + 1.4, 1]), wf, court, 1200) === 0, 0);
check('match from the start: nothing removed', D.warmupEnd(wc.slice(7), wa, wf.slice(75), court, 1200) === 0, 0);
check('practice video: nothing removed', D.warmupEnd(wc, [], wf, court, 400) === 0, 0);
{ // 長い打ち合いだけを練習とみなす。打球がまばらな長い区間は、ポイントがつながったもの
  const c = (d, hits) => D.longRally({ start: 10, end: 10 + d, hits });
  check('only a dense long rally counts as warm-up', c(60, 45) && !c(50.5, 20) && !c(52, 27) && !c(40, 40), [c(60, 45), c(50.5, 20), c(52, 27), c(40, 40)].join(' '));
}
{ // ダブルス: 切り出した区間の中で、手前のコートに 2 人いるコマが続けてあるときだけ
  const court = [[0.1, 0.9], [0.9, 0.9], [0.65, 0.4], [0.35, 0.4]], clips = [{ start: 10, end: 30 }], k = 16 / 9;
  const rows = (t0, n, ...who) => Array.from({ length: n }, (x, i) => [t0 + i * 0.5].concat(...who));
  const a = [0.5 * k, 0.88, 0.3], b = [0.4 * k, 0.6, 0.15], far = [0.5 * k, 0.42, 0.08], out = [0.02 * k, 0.6, 0.2];
  const pair = (r, b) => D.nearPair(r, b || null, clips, court), twice = [0.52 * k, 0.87, 0.25];
  const got = [pair(rows(10, 40, a, b)), pair(rows(10, 40, a)), pair(rows(10, 40, a, far)), pair(rows(10, 40, a, out)), pair(rows(40, 40, a, b)), pair(rows(10, 2, a, b)), pair(null), pair(null, rows(10, 40, a, b)), pair(null, rows(10, 40, a, twice)), pair(null, rows(10, 3, a, b).concat(rows(11.5, 37, a)))];
  check('doubles only when two stand on the near court during points', got.join() === 'true,false,false,false,false,false,false,true,false,false', got.join(' '));
}
{ // モデルの計算: WebAssembly でも、JavaScript だけで計算しても同じ値になる
  const r = (n) => Float32Array.from({ length: n }, (x, i) => Math.sin(i * 12.9898) * 2), far = [];
  [[7, 5, 1, 1, 613], [8, 6, 3, 4, 300], [6, 7, 5, 16, 1037], [4, 3, 5, 2, 9]].forEach(([n, m, K, d, T]) => {
    const v = [r(n * m * K), r(n), r(m * T), n, m, K, d, T], f = D.convFast(...v), p = D.convPlain(...v);
    far.push(f && f.length === p.length ? Math.max(...p.map((x, i) => Math.abs(x - f[i]))) : 9);
  });
  check('fast convolution gives the same values', Math.max(...far) < 2e-5, far.join(' '));
}
{ // 練習とみなして外す前に、試合の途中かを見る: 相手のサーブを受けて左右交互に立つ・手前のサーブで始まる
  const cs = [0, 30, 60, 100].map((t) => ({ start: t, end: t + 8 })), L = [court[0][0] + 0.05, court[0][1]], R = [court[1][0] - 0.05, court[1][1]];
  const stand = (f) => { const o = []; cs.forEach((c, k) => { for (let i = 0; i < 8; i++) { const q = f(k); o[c.start * 2 + i] = [q[0] * 16 / 9, q[1], 0.3]; } }); return Array.from(o, (x) => x || null); };
  const mid = [(L[0] + R[0]) / 2, L[1]];
  check('receiving from alternating sides is a match', D.inMatch(cs, [], stand((k) => (k % 2 ? L : R)), court).every(Boolean), 'ok');
  check('standing in the middle or on one side is not proof of a match', !D.inMatch(cs, [], stand(() => mid), court).some(Boolean) && !D.inMatch(cs, [], stand(() => L), court).some(Boolean), 'ok');
  check('a clip that starts with a near serve is a match', D.inMatch(cs, [[31, 31.5, 1]], null, court).join() === 'false,true,false,false', 'ok');
}
// 7) 高い位置: 取りこぼした手前のサーブを足し、1st サーブのフォルトを外す
const an = D.addNearServes([{ start: 98.5, end: 104 }, { start: 200, end: 210 }], [[100, 100.4, 1], [108, 108.4, 1], [150, 150.4, 1], [190, 190.4, 1]],
  [fl(100.6), fl(108.6), fl(109.8), fl(150.6), fl(151.8), fl(190.6)], court);
check('missed near serve becomes a point', an.some((c) => c.start === 149 && !c.fault), an.length);
check('second serve added, first one marked as a fault', an[0].fault === true && an.some((c) => c.start === 107 && !c.fault), an.map((c) => c.start).join(' '));
check('serve followed by a clip soon is a fault: not added', !an.some((c) => c.start === 189), 'ok');
// 8) サーブの左右: 次も同じ側ならフォルト、反対側ならポイント
check('serve side from the feet', D.serveSide([0, 0, 1, 0.4, 0.92], court) === -1 && D.serveSide([0, 0, 1, 0.6, 0.92], court) === 1 && D.serveSide([0, 0, 1, 0.5, 0.92], court) === 0 && D.serveSide([0, 0, 1], court) === 0, 'ok');
const at = (t, x) => [t, t + 0.4, 1, x, 0.92], R8 = 0.6, L8 = 0.4;
const sa = [at(100, R8), at(118, R8), at(140, L8), at(160, R8), at(172, L8), at(200, R8)], sf = [];
sa.forEach((a) => sf.push(fl(a[0] + 0.6), fl(a[0] + 1.8)));
const sr = D.addNearServes([{ start: 99, end: 104 }, { start: 117, end: 125 }, { start: 139, end: 146 }, { start: 171, end: 180 }, { start: 199, end: 206 }], sa, sf, court);
check('same side again: first one is a fault', sr[0].fault === true && !sr[1].fault && !sr[2].fault, sr.map((c) => c.start + (c.fault ? 'F' : '')).join(' '));
check('other side 12 s later: a short point is added', sr.some((c) => c.start === 159 && !c.fault), 'ok');
const one = D.addNearServes([{ start: 99, end: 104 }, { start: 117, end: 125 }], sa.map((a) => [a[0], a[1], 1, R8, 0.92]), sf, court);
check('all serves on one side: sides are not trusted', !one[0].fault, 'ok');
{ // ポイントの後、コートの中で手を上げただけの所は「同じ側からの打ち直し」に数えない
  const c1 = [{ start: 99, end: 104 }], a1 = at(100, R8), inside = [115, 115.4, 1, 0.55, 0.65], again = at(115, R8);
  check('raising a hand inside the court is not a second serve', !D.sideFaults(c1, [a1, inside], court)[0].fault, 'ok');
  check('serving again from the same side is still a fault', D.sideFaults(c1, [a1, inside, again], court)[0].fault === true, 'ok');
}
{ // 低い位置: ポイントの後に一瞬だけ手を上げた所（スマッシュなど）は打ち直しに数えない。トスのように長く上げていれば、位置が少しずれても打ち直し
  const S1 = [[10, 10.5, 1, 0.4, 0.92], [40, 40.5, 1, 0.6, 0.92], [100, 100.5, 1, 0.6, 0.92]], c1 = [{ start: 99, end: 104 }];
  const f = (q) => D.footFaults(c1, S1.concat([q]), true)[0].fault === true;
  check('a quick reach inside the court is not a second serve', !f([115, 115.2, 0, 0.61, 0.78]), 'ok');
  check('a serve from the same spot is a second serve', f([115, 115.2, 1, 0.61, 0.91]) && f([115, 115.8, 0, 0.61, 0.83]), 'ok');
}
// 9) ラリー中かを当てるモデル: いつもの区間が合っていない動画だけ切り替える
const RM = require('../cut/rally_model.js');
check('model size matches the features', RM.w.length === 55 && RM.mu.length === 55 && RM.sd.length === 55, RM.w.length);
const rf = [], rh = [], rt = [];
for (let t = 40; t < 560; t += 40) { rt.push(t); for (let j = 0; j < 7; j++) { rf.push(fl(t + j * 1.4)); rh.push(t + j * 1.4); } }
const rsrc = { fly: rf, court: court, arms: rt.map((t) => [t - 0.5, t - 0.1, 1]), move: Array(1200).fill(0.05).map((v, i) => rt.some((t) => i / 2 >= t && i / 2 < t + 10) ? 0.4 : v), dur: 600, hits: rh, weak: rh };
const rc = D.rallyClips([], rsrc, RM) || [];
check('no clips at all: the model makes them', rc.length === rt.length && rc.every((c, i) => Math.abs(c.start - rt[i]) < 4 && c.end > rt[i] + 6 && c.end < rt[i] + 16), rc.length + ' / ' + rt.length);
const ra = D.rallyClips([], Object.assign({}, rsrc, { fly: rf.concat([fl(20.5), fl(21.7)]), arms: rsrc.arms.concat([[20, 20.4, 1]]) }), RM) || [];
check('a short point missed by the model is added from the serve', ra.length === rt.length + 1 && ra[0].start <= 20, ra.length);
check('high camera uses its own weights, low camera does not', RM.high.w.length === 11 * (RM.high.shift.length + 1) && JSON.stringify(D.rallyClips([], rsrc, RM)) === JSON.stringify(D.rallyClips([], rsrc, RM.high)) && JSON.stringify(D.rallyClips([], Object.assign({}, rsrc, { low: true }), RM)) === JSON.stringify(D.rallyClips([], Object.assign({}, rsrc, { low: true }), Object.assign({}, RM, { high: null }))), 'high ' + RM.high.w.length);
{
  const r0 = D.rallySegments(D.rallyFeatures(D.courtFlights(rf, court), rsrc.hits, rsrc.weak, rsrc.arms, rsrc.move, rsrc.dur), RM.high)[1];
  const c = { start: r0[0] - 12, end: r0[1] }, hi = D.trimHeads([c], rsrc, RM)[0], lo = D.trimHeads([c], Object.assign({}, rsrc, { low: true }), RM)[0];
  check('high camera: waiting before the serve is cut, low camera is left alone', hi.start > c.start + 5 && hi.start < r0[0] + 1 && hi.end === c.end && lo.start === c.start, c.start + ' → ' + hi.start);
}
check('clips that agree are kept', D.rallyClips(rt.map((t) => ({ start: t - 1, end: t + 11 })), rsrc, RM) === null, 'そのまま');
check('no ball seen or no court: unchanged', D.rallyClips([], Object.assign({}, rsrc, { fly: rf.slice(0, 4) }), RM) === null && D.rallyClips([], Object.assign({}, rsrc, { court: null }), RM) === null, 'そのまま');
{ // 体の形と音の強さも使う重み
  const n = 100, prep = { prominence: new Float32Array(n * 100).fill(1), duration: n };
  const body = [], wsp = [];
  for (let i = 0; i < n * 8; i++) { const play = i >= 400; body.push(play ? [0.2, 0.3, 0.5, 0.4, 0.1, 0.3] : [0.1, 0.2, 0.2, 0.6, 0, 0.3]); wsp.push(play ? 0.5 : 0.05); }
  body[3] = [-9, -9, -9, -9, -9, -9]; wsp[3] = -1;
  const ex = D.rallyExtra(prep, body, wsp, 8, n);
  check('body shape and loudness: 9 finite values per second, wrist speed rises in play', ex.length === n && ex.every((r) => r.length === 9 && r.every(Number.isFinite)) && ex[80][0] > ex[10][0], ex[80].map((v) => v.toFixed(2)).join(' '));
  check('no body data: no extra values', D.rallyExtra(prep, [], wsp, 8, n) === null && D.rallyExtra(prep, null, wsp, 8, n) === null, 'ok');
  const z = Array(600).fill(Array(9).fill(0));
  check('full weights are used only with the extra values', RM.full.w.length === 20 * (RM.full.shift.length + 1) && RM.full.mu.length === RM.full.w.length && RM.full.sd.every((v) => v > 0) &&
    JSON.stringify(D.rallyClips([], Object.assign({}, rsrc, { extra: null }), RM)) === JSON.stringify(D.rallyClips([], rsrc, RM)) && Array.isArray(D.rallyClips([], Object.assign({}, rsrc, { extra: z }), RM)), RM.full.w.length);
  { // コートの白線が見つからない動画: 2 つの重みを混ぜて、体の動き・球・打球音で区間を作る
    const A = D.rallyFeatures([], [], [], [], null, 30).map((x, i) => x.map((v, j) => ((i * 7 + j * 3) % 5) / 5)), X = A.map((x, i) => x.concat(Array(9).fill(0).map((v, j) => ((i * 3 + j) % 7) / 7 - 0.4)));
    const mean = (a, b) => a.map((v, i) => (v + b[i]) / 2), raw = (m, x) => D.rallyScores(x, Object.assign({}, m, { bias: 0 }));
    const got = raw(D.mixRally(RM, RM.full), X), want = mean(raw(RM, A), raw(RM.full, X));
    check('mixed weights give the average score', got.every((v, i) => Math.abs(want[i]) > 4 || Math.abs(v - want[i]) < 1e-6), got[10].toFixed(3) + ' / ' + want[10].toFixed(3));
    { // カメラの高さ 1.5 m 未満: いつもの重みと低い動画向けの重みの平均。体の形が無ければいつもの重みのまま
      const N = RM.near, nr = Object.assign({}, rsrc, { low: true, near: true, extra: z }), c0 = [{ start: 92, end: 120 }];
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b), only = Object.assign({}, RM, D.mixRally(RM, N), { full: RM.full, near: null, nearMix: null });
      check('near weights: sizes are right', N.w.length === 20 * (N.shift.length + 1) && N.mu.length === N.w.length && N.sd.length === N.w.length && N.sd.every((v) => v > 0), N.w.length);
      check('a camera below 1.5 m uses the average of the two models', same(D.rallyClips([], nr, RM), D.rallyClips([], Object.assign({}, nr, { near: false }), Object.assign({}, only, { full: D.mixRally(RM, N) }))), 'ok');
      check('below 1.5 m the idle trim is off, and without body data nothing changes', D.trimIdle(c0, nr, RM) === c0 && same(D.rallyClips([], Object.assign({}, nr, { extra: null }), RM), D.rallyClips([], Object.assign({}, rsrc, { low: true }), RM)), 'ok');
      check('app marks low videos below 1.5 m', /near: lowCam\(\) && Overlay\.cameraHeight\(state\.courtPx\) < 1\.5, extra: extraNow\(\)/.test(fs.readFileSync(path.join(__dirname, '../cut/app.js'), 'utf8')), 'cut/app.js');
    }
    const nc = Object.assign({}, rsrc, { court: null, extra: z }), r = D.noCourtClips(nc, RM);
    check('no court found: clips are made without the court', Array.isArray(r) && r.length >= 3 && r.every((c) => c.end > c.start), r && r.length);
    check('no court and no body data: back to hit sounds', D.noCourtClips(Object.assign({}, nc, { extra: null }), RM) === null && D.noCourtClips(Object.assign({}, nc, { dur: 60 }), RM) === null, 'null');
    const cut = 150, sh = Object.assign({}, nc, { dur: cut, fly: nc.fly.filter((f) => f[1] < cut), hits: nc.hits.filter((t) => t < cut), weak: nc.weak.filter((t) => t < cut), arms: nc.arms.filter((a) => a[1] < cut), move: nc.move.slice(0, 2 * cut), extra: nc.extra.slice(0, cut) }), rs = D.noCourtClips(sh, RM);
    check('a video of two and a half minutes is cut the same way', Array.isArray(rs) && rs.length >= 2 && rs.every((c) => c.end <= cut), rs && rs.length);
  }
  { // 前後のラリー中らしくない所を削る（重みは「手首の速さ」だけの見本）
    const w = Array(20).fill(0), M1 = { full: { w0: -1, bias: 0, sw: 1.5, k: 20, shift: [], w: w.map((v, i) => i === 11 ? 2 : 0), mu: Array(20).fill(0), sd: Array(20).fill(1) } };
    const ex2 = Array.from({ length: 600 }, (v, i) => Array(9).fill(0).map((q, j) => j === 0 && i >= 100 && i < 110 ? 1 : 0));
    const go = (low, c, e) => D.trimIdle([c], Object.assign({}, rsrc, { low: low, extra: e === undefined ? ex2 : e }), M1)[0];
    const L = go(true, { start: 92, end: 120 }), H = go(false, { start: 92, end: 120 }), V = go(true, { start: 92, end: 120, serve: 95 }), N = go(true, { start: 92, end: 120 }, null), F = go(true, { start: 92, end: 120, fault: true }), E = go(true, { start: 200, end: 210 });
    check('idle seconds around a point are cut, the serve is kept, nothing without the extra values', L.start === 99 && L.end === 111 && H.start === 98 && H.end === 112 && V.start === 94 && N.start === 92 && N.end === 120 && F.end === 120 && E.start === 200 && E.end === 210, [L, H, V].map((c) => c.start + '-' + c.end).join(' '));
    { // 頭に付いた 1st サーブのフォルトを谷で切り離す。高い位置は、2 つのモデルが続いていると見ている間は終えない
      const lev = (o) => Array.from({ length: 600 }, (v, i) => Array(9).fill(0).map((q, j) => j === 0 ? (o[i] === undefined ? 0 : o[i]) : 0));
      const base = (b) => Object.assign({ w0: b, bias: 0, sw: 1.5, k: 11, shift: [], w: Array(11).fill(0), mu: Array(11).fill(0), sd: Array(11).fill(1) }, M1);
      const at = (o, c, low, b, more) => D.trimIdle([c].concat(more || []), Object.assign({}, rsrc, { low: !!low, extra: lev(o) }), base(b === undefined ? 3 : b))[0];
      const two = (gap) => { const o = {}; o[100] = o[101] = 1; for (let t = 102 + gap; t < 110 + gap; t++) o[t] = 2; return o; };
      const c = { start: 99, end: 119, serve: 100, core: [100, 119] };
      const A = at(two(6), c, true), B = at(two(6), c), near2 = at(two(2), c, true), same2 = at({ 100: 2, 101: 2, 108: 2, 109: 2, 110: 2 }, c, true);
      check('a first serve at the head is cut off at the dip', A.start === 108 && B.start === 108 && A.serve === undefined && !A.core && c.serve === 100, A.start + ' ' + B.start);
      check('a dip right after the serve or an equal second peak is kept', near2.start === 99 && same2.start === 99, near2.start + ' ' + same2.start);
      const on = {}; for (let t = 100; t < 120; t++) on[t] = 2;
      const s = { start: 100, end: 110 };
      check('high camera: a clip does not end while both models see play', at(on, s).end === 120 && at(on, s, true).end === 110 && at(on, s, false, -1).end === 110 && at(on, s, false, 3, [{ start: 116, end: 125 }]).end === 115 && at(on, Object.assign({ fault: true }, s)).end === 110,
        [at(on, s).end, at(on, s, true).end, at(on, s, false, -1).end, at(on, s, false, 3, [{ start: 116, end: 125 }]).end].join(' '));
    }
    { // 点数が 0 の少し上に残り続ける後ろを切る。2 つのモデルの両方が下がった時だけ
      const flat = (z0) => ({ w0: z0, bias: 0, sw: 1.5, k: 11, shift: [], w: Array(11).fill(0), mu: Array(11).fill(0), sd: Array(11).fill(1) });
      const full = { w0: 0.5, bias: 0, sw: 1.5, k: 20, shift: [], w: w.map((v, i) => i === 11 ? 5 : 0), mu: Array(20).fill(0), sd: Array(20).fill(1) };
      const ct = (z0, c, e) => D.cutTails([c], Object.assign({}, rsrc, { low: true, extra: e === undefined ? ex2 : e }), Object.assign(flat(z0), { full: full }))[0].end;
      const c1 = { start: 98, end: 125 };
      check('a long weak tail is cut 3 s after the play', ct(-5, c1) === 113, ct(-5, c1));
      check('the tail stays when the other model still sees play, for faults, short tails and without the extra values', ct(4, c1) === 125 && ct(-5, Object.assign({ fault: true }, c1)) === 125 && ct(-5, { start: 98, end: 112 }) === 112 && ct(-5, c1, null) === 125 && ct(-5, { start: 200, end: 220 }) === 220, 'そのまま');
      { // 何も起きていない区間: 点数がずっとマイナスで、打球音も球も無い
        const dead = (hits, fly, c, z0) => D.cutTails([c || { start: 50, end: 58 }], Object.assign({}, rsrc, { low: false, extra: rsrc.move && Array.from({ length: Math.ceil(rsrc.dur) }, () => Array(9).fill(0)), hits: hits, weak: [], fly: fly }), Object.assign(flat(z0 === undefined ? -3 : z0), { full: Object.assign({}, full, { w0: -3 }) })).length;
        const ball = [fl(53)], many = [];
        for (let t = 150; t < 240; t += 3) many.push(fl(t));
        check('a clip with no play, no hit and no ball is dropped', dead([], many) === 0, dead([], many));
        check('a hit, a flying ball, a fault or a good score keeps it', dead([54], many) === 1 && dead([], many.concat(ball)) === 1 && dead([], many, { start: 50, end: 58, fault: true }) === 1 && dead([], many, null, 2) === 1,
          [dead([54], many), dead([], many.concat(ball)), dead([], many, { start: 50, end: 58, fault: true }), dead([], many, null, 2)].join(' '));
      }
      { // 球がもう飛んでいない後ろを切る
        const lv = Array.from({ length: 600 }, () => Array(9).fill(0));
        for (let t = 40; t < 560; t += 40) for (let j = 0; j < 22; j++) lv[t + j][0] = j < 9 ? 1 : 0.4;
        const m2 = Object.assign(flat(0), { full: Object.assign({}, full, { w0: 0, w: full.w.map((v, i) => i === 11 ? 5 : 0) }) });
        const cs = rt.map((t) => ({ start: t - 1, end: t + 18 })), ea = (o, c) => D.endsAfterBall(c || cs, Object.assign({}, rsrc, { low: true, extra: lv }, o), m2);
        const lastEnd = Math.max(...rf.filter((f) => f[0] > 40 && f[0] < 58).map((f) => f[1])), A = ea({});
        check('the clip ends a few seconds after the last ball', A.every((c, i) => c.end < cs[i].end && c.start === cs[i].start) && A[0].end >= lastEnd + 2.5 && A[0].end <= lastEnd + 6, A[0].end + ' last ball ' + lastEnd);
        { // 切る所の直前に大きい打球音があれば、もう少し待つ。球のずっと後の音では延ばさない
          const e0 = A[0].end, near = ea({ hits: [e0 - 0.3] })[0].end, far = ea({ hits: [e0 + 1.5] })[0].end;
          check('a loud hit right at the cut keeps the clip going', Math.abs(near - Math.min(cs[0].end, e0 + 1.7)) < 0.01 && far <= e0 + 0.01, [e0, near, far].join(' '));
        }
        for (let t = 40; t < 560; t += 40) for (let j = 9; j < 22; j++) lv[t + j][0] = 1;
        check('a high score after the last ball, a high camera or a fault keeps the end', ea({}).every((c, i) => c.end === cs[i].end) && ea({ low: false })[0].end === cs[0].end && ea({}, cs.map((c) => Object.assign({ fault: true }, c)))[0].end === cs[0].end, ea({})[0].end);
      }
      check('app cuts after the last ball only at 1.5 m or higher', /return src \? Detect\.endsAfterBall\(quiet, src, RallyModel\) : quiet;/.test(app), 'cut/app.js');
      check('app does not cut the tails below 1.5 m', /const src = near \? null : rallySrc\(\);\s+const done = src \? Detect\.cutTails/.test(app), 'cut/app.js');
      check('app cuts the long tails after showing the ends', /const done = src \? Detect\.cutTails\(cut, /.test(app), 'cut/app.js');
    }
    check('app cuts the idle seconds in both paths', /return showEnds\(trimIdle\(list\)\)\.map/.test(app) && /list = trimIdle\(fillReturns\(list\)\);[\s\S]{0,400}list = showEnds\(list\);/.test(app), 'cut/app.js');
  }
}
check('app keeps its own clips when the whole match was ball-tracked', /list = \(!pl\.ball && rallySwitch\(list\)\) \|\| trimHeads\(Detect\.joinShort\(list\)\)/.test(app), 'cut/app.js');
const sh = D.startsByHits([{ start: 20, end: 26 }, { start: 40, end: 50 }, { start: 53, end: 60 }], [15.5, 17, 18.4, 19.8, 21, 30, 36, 40.5, 42, 51, 52.2, 53.5]);
check('low camera: a late start goes back over hits that keep coming, not into the clip before', Math.abs(sh[0].start - 14.7) < 1e-9 && sh[1].start === 39.7 && Math.abs(sh[2].start - 50.2) < 1e-9, sh.map((c) => c.start.toFixed(1)).join(' '));
check('app says when the camera is low', /return \{ low: lowCam\(\),/.test(app), 'cut/app.js');
const ft = [[10, .6], [40, .2], [70, .6], [82, .61], [110, .2], [140, .6]].map((a) => [a[0], a[0] + 0.4, 1, a[1], 0.8]), fc = ft.map((a) => ({ start: a[0] - 1, end: a[0] + 5 }));
const ff = D.footFaults(fc, ft).map((c) => (c.fault ? 'F' : '-')).join('');
check('low camera: serving again from the same spot means the first was a fault', ff === '--F---', ff);
check('low camera: a player who never changes sides is left alone', !D.footFaults(fc, ft.map((a) => [a[0], a[1], 1, 0.6, 0.8])).some((c) => c.fault), 'そのまま');
// モデルの区間と重なり 0.58 になるように、頭を 58% だけ残した区間
const half = rc.map((c) => ({ start: c.start, end: c.start + (c.end - c.start) * 0.58 }));
const swH = D.rallyClips(half, rsrc, RM), swL = D.rallyClips(half, Object.assign({}, rsrc, { low: true }), RM);
check('low camera switches at a higher overlap', swH === null && !!swL, (swH ? '切替' : 'そのまま') + ' / ' + (swL ? '切替' : 'そのまま'));
const mx = D.rallyFeatures([], [], [], [], [-1, -1, 0, 0], 2).map((x) => x[8]);
check('player out of the picture is not the same as standing still', mx[0] === 0.1 && mx[1] === 0, mx.join(' '));
const sv = D.startsAtServe([{ start: 10, end: 25 }, { start: 40, end: 60 }, { start: 70, end: 80 }], [[16, 16.4, 1], [52, 52.4, 1], [74, 74.4, 0]]).map((c) => c.start).join(' ');
check('low camera: starts at the serve, not at the ball bouncing before it', sv === '14.5 40 70', sv);
const beat = (a, b) => { const o = []; for (let t = a; t <= b; t += 0.5) o.push(t); return o; };
const qe = (h) => D.endsAtSilence([{ start: 10, end: 30 }, { start: 50, end: 60 }], h, []).map((c) => c.end).join(' ');
check('low camera: the point ends where hits and ball both stop', qe(beat(10, 20).concat(beat(26, 29), beat(50, 60))) === '22 60', qe(beat(10, 20).concat(beat(26, 29), beat(50, 60))));
check('silence means nothing when little is heard anyway', qe([11, 14, 20, 26, 51, 55]) === '30 60', qe([11, 14, 20, 26, 51, 55]));
// 途切れた後ろに、らしさの高い所が 5 秒以上続いていれば、捨てずに別の区間として残す
{
  const h = beat(10, 14).concat(beat(20, 28), beat(50, 60)), on = (v) => Array.from({ length: 70 }, (_, i) => (i >= 14 && i < 19 ? 0 : v));   // 途切れている間は点が低い
  const go = (z) => D.endsAtSilence([{ start: 9, end: 30 }, { start: 50, end: 60 }], h, [], z).map((c) => c.start + '-' + c.end).join(' ');
  { // 音も球も拾えていない間も点が高ければ切らない
    const q = beat(10, 14).concat([14.2, 14.4, 14.6, 14.8, 15, 19, 19.2, 19.4, 19.6, 19.8, 20, 20.2, 20.4]), f = (v) => D.endsAtSilence([{ start: 9.5, end: 21 }], q, [], Array.from({ length: 40 }, () => v)).map((c) => c.start + '-' + c.end).join(' ');
    check('silence inside a rally that still looks alive does not end the point', f(1) === '9.5-21' && f(0.2) === '9.5-17', f(1) + ' / ' + f(0.2));
  }
  check('a second point after a silent gap is kept', go(on(3)) === '9-16 19-30 50-60', go(on(3)));
  check('a quiet tail with a low score is still dropped', go(on(0)) === '9-16 50-60', go(on(0)));
}
const run = (n, d) => Array.from({ length: n }, (_, i) => 10 + i * d), hid = Array(80).fill(-1), seen = Array(80).fill(0.1);
const hr = [[run(9, 1.4), hid], [run(9, 1.4), seen], [run(9, 0.95), hid], [run(5, 1.4), hid]].map((q) => D.hiddenRallies(q[0], q[1], 40).length).join(' ');
check('low camera: steady hits while the player is out of the picture are a rally', hr === '1 0 0 0', hr);
{
  const none = Array(80).fill([]), there = Array(80).fill([0.5, 0.8, 0.3]), odd = [10, 12, 12.8, 14.3, 15.8, 18.3, 19.3, 21, 22.8, 23.8];
  const go = (hits, spots, height, spans) => D.netHidden(spans || [], { hits, spots, height, dur: 40 }).map((c) => c.start.toFixed(1) + '-' + c.end.toFixed(1)).join(' ');
  const r = [go(odd, none, 1), go(odd, there, 1), go(odd, none, 2), go(odd, none, null), go(run(10, 0.6), none, 1), go(run(6, 1.4), none, 1), go(odd, none, 1, [{ start: 20, end: 30 }])].join(' | ');
  check('very low camera: a rally played with the near player out of the picture is added', r === '9.2-25.0 |  |  |  |  |  | ', r);
}
const wh = [[hid, [[16, 16.4]]], [seen, [[16, 16.4]]], [hid, []]].map((q) => D.startsWhileHidden([{ start: 20, end: 30 }], [13, 15, 18, 21, 23], q[1], q[0])[0].start.toFixed(1)).join(' ');
check('low camera: a rally that began while the player was out of the picture starts earlier', wh === '12.2 20.0 20.0', wh);
const two = () => [{ start: 5, end: 12 }, { start: 16, end: 24 }], jh = [[[12, 14], hid], [[12, 14], seen], [[], hid]].map((q) => D.joinHidden(two(), q[0], q[1]).length).join(' ');
check('low camera: a rally cut while the player is out of the picture is joined', jh === '1 2 2', jh);
const ss = D.splitAtServe([{ start: 10, end: 60 }], [[14, 14.4, 1], [30, 30.4, 0], [40, 40.4, 1]]).map((c) => c.start + '-' + c.end).join(' ');
check('low camera: a serve deep inside a long clip starts the next point', ss === '10-37 38.5-60', ss);
const GM = { w0: 0, bias: 0, w: Array(55).fill(0), mu: Array(55).fill(0), sd: Array(55).fill(1) }; GM.w[0] = 1;
const gz = (v) => Array.from({ length: 60 }, (_, i) => [i >= 28 && i < 32 ? v : -3].concat(Array(10).fill(0))), gf = [[29, 29.5]];
const gg = [D.fillGaps([], gz(2), gf, GM, 60), D.fillGaps([], gz(1), gf, GM, 60), D.fillGaps([], gz(2), [], GM, 60), D.fillGaps([{ start: 0, end: 22 }, { start: 38, end: 60 }], gz(2), gf, GM, 60)].map((c) => c.length).join(' ');
check('low camera: a likely point in a long empty stretch is added', gg === '1 0 0 2', gg);
// 10 秒まで構えて動き出す（リターン）。その後、同じ所 / 反対側で構え直す
const rmv = Array.from({ length: 80 }, (_, k) => (k < 20 ? 0.02 : k < 30 ? 0.4 : 0.02));
const rsp = (x) => Array.from({ length: 80 }, (_, k) => [k < 20 ? 0.5 : x, 0.8, 0.3]);
const rgo = (sp, f, c) => D.addReturns(c || [], Array(40).fill(1), f, rmv, sp).length;
const rr = [rgo(rsp(1.2), [[11, 11.4]]), rgo(rsp(0.52), [[11, 11.4]]), rgo(rsp(1.2), []), rgo(rsp(1.2), [[11, 11.4]], [{ start: 9, end: 14 }])].join(' ');
check('low camera: a return after standing ready is a point, unless the player lines up again at the same spot (fault)', rr === '1 0 0 1', rr);
const rz = (still, z) => { const m = rmv.map((x, k) => (k < 20 && k >= 20 - still * 2 ? 0.02 : k < 20 ? 0.13 : Math.min(x, 0.3))); return D.addReturns([], Array(40).fill(z), [[11, 11.4]], m, rsp(1.2)).length; };
const rzr = [rz(10, -0.4), rz(3.5, -0.4), rz(3.5, 0.4), rz(10, -0.6)].join(' ');
check('low camera: a long wait before moving needs less evidence', rzr === '1 0 1 0', rzr);
const lf = [[20, .2], [58, .6], [70, .61], [100, .2]].map((x, i) => [x[0], x[0] + 0.4, i === 2 ? 0 : 1, x[1], 0.8]);
const lfc = [{ start: 50, end: 63 }, { start: 69, end: 75 }], lfr = [D.footFaults(lfc, lf, true), D.footFaults([{ start: 50, end: 72 }], lf, true)].map((l) => l.map((c) => (c.fault ? 'F' : '-')).join('')).join(' ');
check('low camera: fault after long ball bouncing, second serve while stepping', lfr === 'F- -', lfr);
// 10 秒: ポイント / 50→58 秒: 1st フォルトと 2nd / 100 秒: 音なし（素振り）/ 130 秒: 隣のコート / 160 秒: 区間あり
const ls = [[10, .6, .8], [50, .2, .8], [58, .2, .8], [100, .6, .8], [130, .3, .5], [160, .2, .8]].map((x) => [x[0], x[0] + 0.4, 1, x[1], x[2]]);
const lsh = [10.4, 12, 50.3, 58.3, 60, 130.3, 160.3];
const lsr = D.loneServes([{ start: 159, end: 166 }], ls, lsh, 200).map((c) => c.start + '-' + c.end + '/' + c.hits).join(' ');
check('low camera: a serve without a clip is added (second serve after a fault, not a neighbour court)', lsr === '8.5-14/2 56.5-62/2 159-166/undefined', lsr);
check('app adds lone serves only for a low camera', /lowCam\(\) \? Detect\.loneServes\(/.test(app), 'cut/app.js');
{ // 高い位置でも、リターンだけの短いポイントを足す
  const M = (z) => ({ w0: z, bias: 0, w: Array(55).fill(0), mu: Array(55).fill(0), sd: Array(55).fill(1) });
  const mv = Array.from({ length: 240 }, (_, k) => rmv[k] === undefined ? 0.02 : rmv[k]), sp = mv.map((_, k) => rsp(1.2)[Math.min(k, 79)]);
  const src = (o) => Object.assign({ low: false, fly: [fl(11), fl(60), fl(80), fl(100), fl(110), fl(115)], move: mv, spots: sp, court: [[0.1, 0.9], [0.9, 0.9], [0.7, 0.15], [0.3, 0.15]], arms: [], hits: [], weak: [], dur: 120 }, o);
  const n = (z, o) => D.fillReturns([], src(o), M(z)).length;
  const got = [n(1), n(0.1), n(-0.1), n(1, { low: true }), n(1, { spots: null }), n(1, { court: null }), n(1, { dur: 60 }), D.fillReturns([{ start: 9, end: 14 }], src(), M(1)).length].join(' ');
  check('high camera: a short return point is added only where play is likely', got === '1 1 0 0 0 0 0 1', got);
}
{ // 高さ 1.5 m 未満: らしさが低く音も無い尻尾を切る
  const M = (z) => ({ w0: z, bias: 0, w: Array(55).fill(0), mu: Array(55).fill(0), sd: Array(55).fill(1) });
  const src = (weak) => ({ low: true, fly: [], move: Array(240).fill(0.1), court: [[0.1, 0.9], [0.9, 0.9], [0.7, 0.15], [0.3, 0.15]], arms: [], hits: [], weak: weak, dur: 120 });
  const go = (z, weak, c) => D.cutDead([Object.assign({ start: 10, end: 30 }, c)], src(weak), M(z))[0].end;
  const got = [go(-3, [12, 20]), go(-3, [12, 29]), go(-1, [12, 20]), go(-3, [12, 20], { fault: true }), D.cutDead([{ start: 10, end: 30 }], null, M(-3))[0].end].join(' ');
  check('low camera: a tail with no sound and little sign of play is cut', got === '22 30 30 30 30', got);
}
const sil = [undefined, true].map((q) => D.addReturns([], Array(40).fill(-1.2), [[11, 11.4]], rmv.map((x) => Math.min(x, 0.3)), rsp(1.2), q).length).join(' ');
check('low camera: without sound, a return needs less evidence', sil === '0 1', sil);
const shp = (j, z, f) => D.addReturns([], Array(40).fill(z), f, rmv.map((x) => (x === 0.4 ? j : x)), rsp(1.2)).length;
const shr = [shp(0.5, -1.2, [[11, 11.4]]), shp(0.3, -1.2, [[11, 11.4]]), shp(4, -1.2, [[11, 11.4]]), shp(0.5, -1.2, []), shp(0.5, -1.5, [[11, 11.4]])].join(' ');
check('low camera: a sharp move after a long wait needs less evidence, but not a tracking jump or no ball', shr === '1 0 0 0 0', shr);
// 球がほとんど見えない動画: 球を使わずに学習した blind で切る。高さ 1.5 m 未満・体の手がかりが無い動画・球が見えている動画では使わない
{
  const zero = Array.from({ length: Math.ceil(rsrc.dur) }, () => Array(RM.blind.k - 11).fill(0));
  const RB = Object.assign({}, RM, { full: null, high: null, near: null }), noFly = Object.assign({}, rsrc, { fly: [], low: true, extra: zero });
  const use = (o) => { let n = 0; const b = Object.assign({}, RM.blind); Object.defineProperty(b, 'w', { get() { n++; return RM.blind.w; } }); D.rallyClips([], Object.assign({}, noFly, o), Object.assign({}, RM, { blind: b, unseen: null })); return n > 0; };
  const got = [use({}), use({ near: true }), use({ extra: null }), use({ fly: rsrc.fly })].join(' ');
  check('few balls seen: the model trained without the ball is used, only from 1.5 m up', got === 'true false false false', got);
}
const quietSrc = (h) => JSON.stringify(D.rallyClips([], Object.assign({}, rsrc, { low: true, hits: h, weak: h }), RM));
// 打球音が 1 分に 2〜8 回しか入っていない低い動画は「らしさ」に 1.5 足す（高い位置では足さない）
{
  const few = []; for (let i = 0; i < 40; i++) few.push(i * 15 + 3);
  const S = (bias) => D.rallySegments(D.rallyFeatures(D.courtFlights(rf, court), few, few, rsrc.arms, rsrc.move, 600), Object.assign({}, RM, { bias: RM.bias + bias }));
  const sum = (a) => a.reduce((q, c) => q + c[1] - c[0], 0), want = sum(S(1.5)), plain = sum(S(0));
  const got = (D.rallyClips([], Object.assign({}, rsrc, { hits: few, weak: few }), RM) || []).reduce((q, c) => q + c.end - c.start, 0);
  const low = (D.rallyClips([], Object.assign({}, rsrc, { low: true, hits: few, weak: few }), RM) || []);
  const covered = S(1.5).filter((c) => low.some((l) => l.start < c[0] + 3 && l.end > c[1] - 3)).length;
  check('few hit sounds: more lenient (low camera only)', want > plain && got < want && covered === S(1.5).length && sum(low.map((c) => [c.start, c.end])) > plain, plain.toFixed(0) + ' → ' + want.toFixed(0) + ' 秒');
}
check('low camera: a few stray sounds in a silent video change nothing', quietSrc([33, 101]) === quietSrc([]), 'そのまま');
// 手前 y=0.9・奥 y=0.5 のコート。ネット（中央）は対角線の交点
const nc = [[0.1, 0.9], [0.9, 0.9], [0.65, 0.5], [0.35, 0.5]], nd = D.netDistance(nc), ny = 0.9 - 0.4 * 0.8 / 1.1;
check('net distance on the court plane', Math.abs(nd(0.5, 0.9) - 11.885) < 1e-6 && Math.abs(nd(0.5, 0.5) + 11.885) < 1e-6 && Math.abs(nd(0.5, ny)) < 1e-6 && Math.abs(nd(0.2, 0.9) - 11.885) < 1e-6, [nd(0.5, 0.9), nd(0.5, ny)].join(' '));
const ns = (a) => Array.from({ length: 40 }, (_, k) => [0.9, a(k / 2) ? ny + 0.01 : 0.9, 0.3]);
const ne = (a) => D.endsAtNet([{ start: 2, end: 14 }], ns(a), nc, [3, 6, 12]).map((c) => c.end + '/' + c.hits).join(' ');
const ner = [ne((t) => t >= 9), ne((t) => t >= 6 && t < 9), ne(() => true), ne(() => false)].join(' ');
check('low camera: the point ends when the player walks up to the net and stays, not when coming back or starting there', ner === '11.5/2 14/undefined 14/undefined 14/undefined', ner);
const nev = D.endsAtNet([{ start: 2, end: 14 }], ns((t) => t >= 9), nc, [3, 6, 10, 11, 12, 12.2, 12.6, 13, 13.4, 13.8])[0].end;
check('low camera: volleys at the net are not cut', nev === 14, nev);
{ // 奥の選手を手前の選手と取り違えたコマは「見えない」。ネット際の手前の選手（誤差で少し奥に見える）は残す
  const far = ny - 0.05, edge = nd(0.5, ny - 0.012), sp = [0.9, far, far, ny - 0.012, 0.9].map((y) => [0.9, y, 0.3]);
  const src = { spots: sp, move: [0.1, 0.2, 0.3, 0.4, 0.5], body: Array.from({ length: 20 }, () => [1, 1, 1, 1, 1, 1]), wsp: Array(20).fill(0.5) }, o = D.nearOnly(nc, src, 8);
  const got = [o.spots.map((p) => (p ? 1 : 0)).join(''), o.move.join(' '), o.body.map((b) => (b[0] === -9 ? 0 : 1)).join(''), o.wsp.filter((x) => x < 0).length].join(' | ');
  check('low camera: frames where the far player was taken for the near one are dropped', edge < 0 && edge > -4 && nd(0.5, far) < -4 && got === '10011 | -1 -1 -1 0.4 0.5 | 11000000001111111111 | 8' && src.move[1] === 0.2 && D.nearOnly(null, src, 8) === src, edge.toFixed(1) + ' ' + got);
}
check('app drops far-player frames only for a low camera', /Detect\.nearOnly\(k\[0\] && state\.courtPx/.test(app) && /const k = \[lowCam\(\),/.test(app), 'cut/app.js');
check('app cuts walking to the net only for a low camera', /lowCam\(\) && state\.courtPx\) list = Detect\.endsAtNet\(/.test(app), 'cut/app.js');
{ // 1st サーブのフォルトが頭に付いた区間は 2nd サーブから
  const ct = [[0.1, 0.9], [0.9, 0.9], [0.7, 0.4], [0.3, 0.4]], a = (t, y, x) => [t, t + 1, 1, x || 0.5, y];
  const go = (arms, hits, c, k) => D.fromSecondServe([Object.assign({ start: 10, end: 30, hits: 9 }, c)], arms, k === undefined ? ct : k, hits)[0];
  const f = [a(11, 0.92), a(18, 0.92)], h = [12, 19, 21, 23];
  const r = go(f, h, { serve: 12, core: [10, 30] });
  check('second serve: starts at the retry', r.start === 17 && r.end === 30 && r.hits === 3 && r.serve === 18 && !r.core, JSON.stringify(r));
  { const B = (n) => Array.from({ length: n }, (_, i) => [12.2 + i * 0.8, 12.6 + i * 0.8]), G = (n) => D.fromSecondServe([{ start: 10, end: 30, hits: 9 }], f, ct, h, B(n))[0].start;
    check('second serve: balls flying in between mean the rally goes on', G(6) === 10 && G(3) === 17, G(6) + ' ' + G(3)); }
  check('second serve: no court, no change', go(f, h, {}, null).start === 10, '');
  check('second serve: feet inside the court is a rally shot', go([a(11, 0.92), a(18, 0.7)], h).start === 10, '');
  check('second serve: long rally before it is kept', go(f, [12, 13, 14, 15, 16, 17, 19]).start === 10, '');
  check('second serve: a hit just before it is kept', go(f, [12, 17.7, 19]).start === 10, '');
  check('second serve: hands on head without a hit or a first serve', go([a(18, 0.92)], [12]).start === 10 && go([a(18, 0.92)], [12, 19]).start === 17, '');
  // カメラが低いと足がコートの中に見える（ここでは -0.1）。1 本目と同じ立ち位置なら打ち直し、違う位置なら使わない
  check('second serve: low camera, same spot as the first serve', go([a(11, 0.85, 0.4), a(18, 0.85, 0.42)], h).start === 17, '');
  check('second serve: low camera, another spot is kept', go([a(11, 0.85, 0.4), a(18, 0.85, 0.6)], h).start === 10, '');
  check('second serve: arms up at another spot after the first serve is not a retry', go([a(11, 0.92, 0.43), a(18, 0.92, 0.55)], h).start === 10 && go([a(11, 0.92, 0.43), a(18, 0.92, 0.47)], h).start === 17, '');
  check('second serve: faults are left alone', go(f, h, { fault: true }).start === 10, '');
  const app = require('fs').readFileSync(__dirname + '/../cut/app.js', 'utf8');
  check('app starts clips at the second serve', /clips = Detect\.fromSecondServe\(clips, armsNow\(\)/.test(app), 'cut/app.js');
}

{ // 相手の 1st サーブのフォルト: 次の区間でも手前の選手が同じ所でレシーブしている
  const ct = [[0.1, 0.9], [0.9, 0.9], [0.7, 0.4], [0.3, 0.4]], T = [10, 22, 45, 68, 91, 114];
  // 区間ごとの立ち位置（x は 540 で割った値）。既定は 1・2 本目だけ同じで、あとは左右が替わる
  const go = (xs, o) => {
    o = o || {};
    const spots = [], move = [];
    T.forEach((t, i) => { for (let k = (t - 2) * 2; k <= (t + 8) * 2; k++) { spots[k] = [xs[i], (o.y || {})[i] || 0.92, 0.2]; move[k] = o.move === undefined ? 0.05 : o.move; } });
    if (o.run) for (let k = 27; k < 30; k++) spots[k] = [xs[0], 0.5, 0.1];
    for (let k = 0; k < 260; k++) { spots[k] = spots[k] || null; move[k] = move[k] === undefined ? -1 : move[k]; }
    return D.sameSpotFaults(T.map((t, i) => ({ start: t, end: t + (i === 0 && o.long ? 11 : 6), hits: 2 })), o.arms || [], spots, o.court === undefined ? ct : o.court, move).map((c) => (c.fault ? 1 : 0)).join('');
  };
  const R = 1.4, L = 0.4, turn = [R, R, L, R, L, R];
  check('same spot: the first of two receives is a fault', go(turn) === '100000', go(turn));
  check('same spot: a player who never changes sides is practising', go([R, R, R, R, R, R]) === '000000', '');
  check('same spot: a long rally, a run to the net and a near serve are kept', go(turn, { long: true }) === '000000' && go(turn, { run: true }) === '000000' && go(turn, { arms: [[11, 12, 1, 0.8, 0.92]] }) === '000000', '');
  check('same spot: the next clip near the net or a walking player proves nothing', go(turn, { y: { 1: 0.6 } }) === '000000' && go(turn, { move: 0.5 }) === '000000', '');
  // 中央の線（この高さでは x = 0.89）をまたいで替わったら次のポイント。サーブは線のすぐ右と左から打つので、体の大きさで測ると近い
  check('same spot: a server moving across the centre mark is a new point', go([0.99, 0.79, L, R, L, R]) === '000000' && go([0.99, 1.04, L, R, L, R]) === '100000', go([0.99, 0.79, L, R, L, R]) + ' ' + go([0.99, 1.04, L, R, L, R]));
  // 割れたラリーの後ろ半分（前の区間とつながって始まる）は、次も同じ所でもフォルトとみなさない
  const half = (gap) => { const spots = [], move = []; for (let k = 0; k < 160; k++) { spots[k] = [k < 100 ? R : L, 0.92, 0.2]; move[k] = 0.05; }
    return D.sameSpotFaults([[4, 14 - gap], [14, 20], [30, 45], [52, 58]].map((q) => ({ start: q[0], end: q[1], hits: 2 })), [], spots, ct, move).map((c) => (c.fault ? 1 : 0)).join(''); };
  check('same spot: the second half of a split rally is kept', half(0) === '1000' && half(3) === '1100', half(0) + ' ' + half(3));
  check('same spot: one change of sides is enough to use it', go([R, R, L, R, L, L]).slice(0, 2) === '10' && go([R, R, L, L, L, L]) === '000000', go([R, R, L, R, L, L]) + ' ' + go([R, R, L, L, L, L]));
  check('same spot: without the court nothing changes', go(turn, { court: null }) === '000000', '');
  const app = require('fs').readFileSync(__dirname + '/../cut/app.js', 'utf8');
  check('app drops the far first-serve faults before showing the ends', /clips = Detect\.sameSpotFaults\(clips, armsNow\(\), nearNow\(\)\.spots,[\s\S]{0,200}Detect\.fromSecondServe/.test(app), 'cut/app.js');
}

{ // 終わった後に選手も音も球も無い尻尾を切る
  const mv = (from) => Array.from({ length: 80 }, (_, i) => i / 2 >= from ? -1 : 0.3), F = (t) => [[t, t + 0.5, 9, [0.1, 0.5, 0.5, 0.3, 0.9, 0.5]]];
  const go = (src, c) => D.endsWhenQuiet([Object.assign({ start: 10, end: 30, hits: 4 }, c)], Object.assign({ hits: [12, 20], weak: [12, 20], fly: [], move: mv(99), court: null }, src))[0].end;
  check('quiet: player gone is cut 2 s later', go({ move: mv(22), weak: [12, 20, 28] }) === 24, String(go({ move: mv(22), weak: [12, 20, 28] })));
  check('quiet: player gone but the ball still flies', go({ move: mv(22), weak: [12, 20, 28], fly: F(26) }) === 30, '');
  check('quiet: player gone but a clear hit later', go({ move: mv(22), hits: [12, 20, 29], weak: [12, 20, 29] }) === 30, '');
  check('quiet: six silent seconds are cut 2.5 s after the last sound', go({}) === 22.5, String(go({})));
  check('quiet: silent but the ball still flies', go({ fly: F(26) }) === 30, '');
  check('quiet: a clip without any sound is kept', go({ hits: [], weak: [] }) === 30, '');
  check('quiet: a fault is left alone', go({}, { fault: true }) === 30, '');
  const app = require('fs').readFileSync(__dirname + '/../cut/app.js', 'utf8');
  check('app trims quiet tails', /const quiet = Detect\.endsWhenQuiet\(done,[\s\S]{0,300}if \(near && [^\n]*return Detect\.cutDead\(quiet, rallySrc\(\), RallyModel\);/.test(app), 'cut/app.js');
  check('app looks for first-serve faults again after the rally model', /list = trimIdle\(fillReturns\(list\)\);[\s\S]{0,300}Detect\.sideFaults\(list, armsNow\(\)/.test(app), 'cut/app.js');
}

{ // 区間の終わりを、ポイントの終わりが映るところまで延ばす
  const go = (snd, arms, c, dur) => D.showEnds(c || [{ start: 2, end: 10 }], snd, arms || [], 1, dur || 60).map((x) => x.end).join(' ');
  const g = [go([]), go([9.8, 10.4]), go([11.2]), go([10.4], [[11, 11.3, 1]]), go([10.4], [], [{ start: 2, end: 10 }, { start: 11.2, end: 20 }]), go([], [], null, 10.3), go([10.4], [], [{ start: 2, end: 10, fault: true }])].join(' / ');
  check('the end of a point is shown: a little longer, and past a hit right after the cut, but never into the next serve or clip', g === '11 / 11.9 / 11 / 11 / 11.2 21 / 10.3 / 10', g);
  check('app shows the ends without a court too', /list = showEnds\(list\);/.test(app), 'cut/app.js');
  const same = rt.map((t) => ({ start: t - 1, end: t + 11 })), ex = Array.from({ length: 600 }, () => Array(9).fill(0));
  check('low camera with body data always uses the model', D.rallyClips(same, Object.assign({}, rsrc, { low: true }), RM) === null && Array.isArray(D.rallyClips(same, Object.assign({}, rsrc, { low: true, extra: ex }), RM)), 'モデル');
}
{ // 立ち位置は実際の距離で比べる: 斜めから撮った動画で後ろに下がって打ち直すと、画面では横に 5% 以上ずれるが、コートの上では動いていない
  const court = [[0.35, 0.8], [1, 0.8], [0.4, 0.3], [0.25, 0.3]], C = [{ start: 9, end: 14 }, { start: 18, end: 26 }, { start: 38, end: 46 }];
  const side = D.netDistance(court, true), at = function (m, y) { let a = 0, b = 1; for (let i = 0; i < 40; i++) { const x = (a + b) / 2; if (side(x, y) < m) a = x; else b = x; } return a; };
  const A = [[10, 10.6, 1, at(-0.9, 0.82), 0.82], [19, 19.6, 1, at(-0.9, 0.92), 0.92], [39, 39.6, 1, at(0.9, 0.82), 0.82]], dx = Math.abs(A[0][3] - A[1][3]);
  const f = function (ct) { return D.footFaults(C, A, true, ct).map(function (c) { return c.fault ? 1 : 0; }).join(''); };
  check('serve repeated from the same spot on the court is a fault, even when it moved on screen', dx > 0.05 && f(court) === '100' && f(null) === '000', dx.toFixed(3) + ' ' + f(court) + ' ' + f(null));
}
{ // 手前のコートに選手がいない区間（チェンジコート・となりのコートの打ち合い）
  const court = [[0.05, 0.9], [0.95, 0.9], [0.64, 0.3], [0.36, 0.3]], C = [10, 30, 50, 70, 90].map(function (t) { return { start: t, end: t + 7 }; });
  const at = function (gone, x) { return Array.from({ length: 240 }, function (_, k) { return k / 2 >= gone[0] && k / 2 < gone[1] ? x : [0.9, 0.9, 0.4]; }); };
  const go = function (spots, near) { return D.absentClips(C, { court: court, spots: spots, near: near }).map(Number).join(''); };
  check('nobody on the near side: that clip is dropped', go(at([48, 60], null)) === '00100', go(at([48, 60], null)));
  check('player walking on the next court counts as nobody', go(at([48, 60], [1.75, 0.5, 0.2])) === '00100', go(at([48, 60], [1.75, 0.5, 0.2])));
  check('player comes back after 4 s and rallies: kept when seen most of the time', go(at([50, 52], null)) === '00000', go(at([50, 52], null)));
  check('clip starts with the player inside the service box (picking up a ball): dropped', go(at([50, 54], [0.9, 0.36, 0.2])) === '00100' && go(at([52.5, 54], [0.9, 0.36, 0.2])) === '00000', go(at([50, 54], [0.9, 0.36, 0.2])));
  check('a long clip is never dropped for a missing player (the detector may have lost them)', D.absentClips(C.map(function (c) { return { start: c.start, end: c.end + 2 }; }), { court: court, spots: at([48, 60], null) }).every(function (x) { return !x; }), 'ok');
  check('eye-level camera, or player rarely seen: nothing is dropped', go(at([48, 60], null), true) === '00000' && go(at([0, 80], null)) === '00000', 'ok');
}
{ // ポイントが入っていない区間（奥の選手のあたりの動きも見る）
  const RM = require('../cut/rally_model.js'), n = 200, all = (v) => Array.from({ length: n }, () => v), court = [[0.1, 0.95], [0.9, 0.95], [0.65, 0.4], [0.35, 0.4]];
  const live = (t) => t >= 20 && t < 32, K = RM.dead;
  const hits = [21, 22.4, 23.9, 25.2, 26.6, 28, 29.4], F = hits.concat([150, 151.5, 153, 154.5, 156, 157.5]).map((t) => [t + 0.1, t + 1, 30, [0.5, 0.7, 0.5, 0.6, 0.5, 0.45]]);   // 別のラリーの球も入れて、球が見えている動画にする
  const src = { low: true, court, fly: F, arms: [[20, 2, true]], move: Array.from({ length: n * 2 }, (_, i) => (live(i / 2) ? 0.4 : 0.1)), extra: Array.from({ length: n }, (_, i) => RM.full.mu.slice(11, 20).map((m, k) => m + (live(i) ? RM.full.sd[11 + k] * Math.sign(RM.full.w[11 + k]) : 0))), dur: n, hits, weak: hits };
  const far = Array.from({ length: n }, (_, i) => (live(i) ? 0.2 : 0.01)), mo = { steps: Array.from({ length: n }, (_, i) => i), far: [far, far] };
  { // 前後の流れを丸ごと見るモデル（cut/rally_net.js）
    const N = require('../cut/rally_net.js'), body = all([0.5, 0.4, 0.3, 0.5, 0.4, 0.3]).concat(all([0.5, 0.4, 0.3, 0.5, 0.4, 0.3])), prep = { prominence: new Float32Array(2000).fill(1), attack: new Float32Array(2000).fill(1), duration: n };
    const src = Object.assign({}, { fly: Array.from({ length: 40 }, (_, i) => [i * 5, i * 5 + 1, 30, [0.5, 0.7, 0.5, 0.6, 0.5, 0.45]]), hits: [21, 23], weak: [21, 23, 40], arms: [[20, 2, true]], court, wspFps: 8, extra: all(all(0).slice(0, 9)) }, { spots: all([0.9, 0.9, 0.2]).concat(all([0.9, 0.9, 0.2])), move: all(0.1).concat(all(0.1)), wsp: all(0.2), height: 3, dur: n }), m2 = Object.assign({ p: far, tot: far }, mo);
    const X = D.netInputs(src, body, prep, m2);
    check('net: 38 clues every half second, one column per weight', X.length === 2 * n && X.every((x) => x.length === 38) && N.inputs === 38 + 7 + 4 && N.mu.length === 38 && N.sd.length === 38, X.length + ' x ' + X[0].length);
    const P = D.netScores(src, body, prep, m2, N);
    check('net: the packed weights give finite scores for every step', P.length === 3 && P.every((p) => p.length === 2 * n && p.every(isFinite)) && N.code.length === N.range.length * (32 * 49 + 32 + 5 * (64 * 32 * 5 + 64 + 64 + 32 * 32 + 32) + 99), N.code.length + ' 個');
    check('net: not used without the body or, on a known court, the far motion', D.canNet(src, body, m2, N) && !D.canNet(src, null, m2, N) && !D.canNet(src, body, { steps: mo.steps }, N) && !D.canNet(src, body, null, N), '');
    { // コートの白線が見つからない・球がほとんど見えない動画でも使える
      const nc = Object.assign({}, src, { court: null }), nb = Object.assign({}, src, { fly: [] }), Y = D.netInputs(nc, body, prep, null), Q = D.netScores(nc, body, prep, null, N), Z = D.netScores(nb, body, prep, m2, N);
      check('net: without a court the court clues are unknown and the scores are still finite', D.canNet(nc, body, null, N) && Y.every((x) => x.length === 38 && [12, 13, 23, 24, 25, 26].every((i) => x[i] === null)) && Q.every((p) => p.length === 2 * n && p.every(isFinite)), '');
      check('net: works when almost no ball is seen', D.canNet(nb, body, m2, N) && Z.every((p) => p.every(isFinite)) && Math.abs(Z[0][50] - P[0][50]) > 1e-6, '');
    }
    { // 手前の選手の骨格の動きも使うモデル（cut/pose_net.js）
      const E = require('../cut/pose_net.js'), J = Array.from({ length: 8 * n }, (_, i) => (i % 80 < 8 ? [] : Array.from({ length: 34 }, (_, k) => (k % 2 ? 0.6 + 0.02 * (k >> 1) : 0.9 + 0.01 * Math.sin(i * (live(i / 8) ? 1.5 : 0.1) + k)))));
      const z = D.poseScores(J, E), Q = D.netScores(Object.assign({}, src, { joints: J }), body, prep, m2, N, E), R = D.netScores(src, body, prep, m2, N, E), T = D.netScores(Object.assign({}, src, { joints: J.slice(0, 800) }), body, prep, m2, N, E);
      check('pose: one finite score every half second', z.length === 2 * n && z.every(isFinite) && D.poseScores([], E).length === 0, z.length + '');
      check('pose: the joints change the scores, and without joints nothing changes', Q.every((p) => p.length === 2 * n && p.every(isFinite)) && Math.abs(Q[0][50] - P[0][50]) > 1e-6 && R[0].every((v, i) => v === P[0][i]), '');
      { // ダブルスを選んだときだけ、ダブルス用の重みに切り替わる
        const W = require('../cut/doubles_net.js'), one = D.netFor(false, N, E, W), two = D.netFor(true, N, E, W), js = Object.assign({}, src, { joints: J });
        const A = D.netScores(js, body, prep, m2, two[0], two[1]), B = D.netScores(src, body, prep, m2, two[0], two[1]), C = D.netScores(js, body, prep, m2, one[0], one[1]);
        check('doubles: its own weights only when doubles is chosen', one[0] === N && one[1] === E && D.netFor(true, N, E, null)[0] === N && D.netFor(true, N, null, W)[1] === null &&
          [A, B].every((q) => q.every((p) => p.length === 2 * n && p.every(isFinite))) && Math.abs(A[0][50] - Q[0][50]) > 1e-6 && Math.abs(B[0][50] - P[0][50]) > 1e-6 && C[0].every((v, i) => v === Q[0][i]), '');
      }
      check('pose: works when the joints end before the video', T.every((p) => p.length === 2 * n && p.every(isFinite)), '');
    }
    const p = new Float64Array(2 * n).fill(-5), z = new Float64Array(2 * n).fill(-6); for (let i = 40; i < 56; i++) p[i] = 4; for (let i = 120; i < 130; i++) p[i] = 3; p[300] = -1.2;
    const S = D.netSpans([p, z, z], n);
    check('net: scores become clips with a little room', S.length === 2 && Math.abs(S[0].start - 19.5) < 0.6 && Math.abs(S[0].end - 28.75) < 0.6, JSON.stringify(S));
    { // つながった 2 ポイントを、間の谷で分ける。選手が見えない短い谷と、片側にラリーが無い谷では分けない
      const cut = (low, seen, late, arms) => { const q = new Float64Array(2 * n).fill(-5); for (let i = 40; i < 100; i++) q[i] = i < 56 ? 4 : i < 56 + low * 2 ? -2 : late; return D.netSplit([{ start: 19.5, end: 50 }], [q, z, z], Array.from({ length: 2 * n }, () => [0.5, 0.8, seen]), arms, null).map((c) => c.start + '-' + c.end).join(' '); };
      const r = [cut(7, 0.3, 4), cut(7, 0, 4), cut(11, 0, 4), cut(5, 0.3, 4), cut(5, 0.3, 4, [[33, 33.6, 1, 0.5, 0.8]]), cut(5, 0.3, 4, [[33, 33.1, 1, 0.5, 0.8]]), cut(7, 0.3, -0.5)].map((x) => x.split(' ').length).join('');
      check('net: two points joined in one clip are split at the long quiet part', r === '2121211', r);
    }
    { // 構える側が左右入れ替わったのに、間に区間が無い: 点が少し上がっていれば足す。同じ側・点が低い・もう区間がある所では足さない
      const ct = [[0.1, 0.8], [0.9, 0.8], [0.6, 0.35], [0.4, 0.35]];
      const turn = (x2, top, taken) => { const q = new Float64Array(2 * n).fill(-6); for (let i = 58; i < 63; i++) q[i] = top;
        const sp = Array.from({ length: 2 * n }, (_, i) => i >= 40 && i < 60 ? [0.75 * 16 / 9, 0.82, 0.3] : i >= 76 && i < 100 ? [x2 * 16 / 9, 0.82, 0.3] : [0.5, 0.5, 0]);
        return D.netTurns(taken, [q, z, z], sp, ct, n).map((c) => c.start + '-' + c.end).join(' '); };
      const r = [turn(0.25, 0.2, []), turn(0.75, 0.2, []), turn(0.25, -2, []), turn(0.25, 0.2, [{ start: 28, end: 33 }]), turn(0.25, 0.2, [{ start: 12, end: 19 }])];
      check('net: a side change with no clip in between gets one', r.join('/') === '28.5-32.25////28.5-32.25', r.join('/'));
    }
    const old = [{ start: 22, end: 27 }, { start: 148, end: 153 }, { start: 170, end: 175 }], M = D.netMerge(old, [p, z, z], n, [{ start: 59, end: 66 }]);
    { // 前の段階でフォルトとされた所でも、モデルが強く確信していれば残す
      const w = Float64Array.from(p, (x, i) => i >= 118 && i <= 132 && x > 0 ? 3.8 : x), M2 = D.netMerge(old, [w, z, z], n, [{ start: 59, end: 66 }]);
      check('net: a clip the net is sure about survives an old fault mark', M2.spans.some((c) => c.start < 61 && c.end > 62), JSON.stringify(M2.spans));
    }
    { // アプリの applyNet をそのまま動かす
      const code = app.slice(app.indexOf('  function applyNet() {'), app.indexOf('  // ポイントが入っていなさそうな区間（歩き'));
      const rows = (side) => Array.from({ length: 2 * n }, (_, i) => { const r = new Array(38).fill(0); r[12] = side(i / 2); r[13] = 0.9; return r; });
      const run = function (clips, arms, noCourt, more) {
        const state = { mode: 'tennis', courtPx: noCourt ? null : [[0, 1]], motion: noCourt ? null : mo, prep: { duration: n }, clips: clips, points: [], count: 0, settings: { tennis: { doubles: !!(more && more.doubles) } } };
        new Function('state', 'rallySrc', 'netNow', 'RallyNet', 'Detect', 'armsNow', 'lowCam', 'courtRel', 'plainSrc', 'Overlay', 'nearNow', code + '\napplyNet();')(state, () => Object.assign({ hits: [21, 23, 150] }, more), () => [more && more.p || p, z, z], N, Object.assign({}, D, more && more.side ? { netInputs: () => rows(more.side) } : { netInputs: () => [], netUnreal: () => [] }), () => arms || [], () => true, () => null, () => ({ hits: [21, 23, 150] }), { cameraHeight: () => 1 }, () => ({ body: [] }));
        return state;
      };
      const C = (a, b, o) => Object.assign({ start: a, end: b, on: true, hits: 1, label: 'ポイント 1', detail: '1 打' }, o);
      const r = run([C(22, 27), C(59, 66, { on: false, fault: true }), C(100, 105), C(148, 153)]);
      const away = run([C(22, 27), C(101, 104)], [], false, { dur: n, spots: [], hits: Array.from({ length: 10 }, (_, i) => 100 + 1.5 * i) }).clips.filter((c) => c.on).map((c) => c.start.toFixed(1) + '-' + c.end.toFixed(1) + '/' + c.hits).join(' ');
      check('app: a rally with the near player out of a very low picture is added once', /(^| )99\.2-114\.7\/10( |$)/.test(away) && !/ 101\.0-/.test(away), away);
      check('app: clips follow the net, faults stay, a very low clip is only switched off', r.clips.length === 4 && r.clips[0].start < 20 && r.clips[0].hits === 2 && r.clips[0].detail === '2 打' && r.clips[1].fault && !r.clips[1].on && r.clips[2].dead && !r.clips[2].on && r.clips[3].on && r.count === 2 && r.points.length === 2, JSON.stringify(r.clips.map((c) => [c.start, c.end, c.on])));
      { // 作り直した区間のあと、同じ所からもう一度サーブ → 1st サーブのフォルト
        const sv = (t, x) => [t, t + 0.8, true, x, 0.9], f = run([], [sv(58, 0.4), sv(61, 0.4), sv(74, 0.4), sv(100, 0.6)]), g = run([], [sv(61, 0.4), sv(74, 0.6), sv(100, 0.4)]);
        { // モデルが強く確信しているラリーは、次のサーブが同じ所からに見えても外さない
          const sp = [{ start: 20, end: 26 }, { start: 40, end: 46 }], ar = [[20.5, 21, 1, 0.4, 0.8], [40.5, 41, 1, 0.4, 0.8], [70, 71, 1, 0.7, 0.8]];
          const lo = [new Float64Array(120).fill(1)], hi = [new Float64Array(120).fill(1)]; hi[0][44] = 3.8;
          const x = D.netFaults(sp, ar, true, null, lo), y = D.netFaults(sp, ar, true, null, hi);
          check('net: a rally the net is sure about is not called a fault', x.length === 1 && x[0] === sp[0] && y.length === 0, x.length + ' / ' + y.length);
        }
        { // フォルトと 2nd サーブが 1 本につながった区間は、2nd サーブから始める。間で点が下がらないものと、離れた所からのものは変えない
          const sp = [{ start: 20, end: 40 }], ar = (x) => [[20.5, 21, 1, 0.4, 0.8], [30.5, 31, 1, x, 0.8]], dip = [new Float64Array(120).fill(1)], flat = [new Float64Array(120).fill(1)];
          dip[0][50] = -2;
          const s = [D.netStarts(sp, ar(0.41), null, dip), D.netStarts(sp, ar(0.41), null, flat), D.netStarts(sp, ar(0.6), null, dip)].map((q) => q[0].start);
          check('net: a clip holding a fault and the second serve starts at the second serve', s[0] === 29.5 && s[1] === 20 && s[2] === 20, s.join(' '));
        }
        check('app: a remade clip followed by a serve from the same spot is a first-serve fault', f.clips.length === 2 && f.clips[1].fault && !f.clips[1].on && f.count === 1 && g.count === 2, JSON.stringify(f.clips) + ' / ' + g.count);
      }
      { // コートなし: 余白を少し広く、フォルトの印は使わない
        const w = run([C(59, 66, { on: false, fault: true }), C(148, 153)], [], true);
        check('app: without a court the net is used with a little more room', w.count === 3 && Math.abs(w.clips[0].start - 19.25) < 0.01 && Math.abs(w.clips[0].end - 29.25) < 0.01 && w.clips[1].on && !w.clips[1].fault, JSON.stringify(w.clips.map((c) => [c.start, c.end, c.on])));
      }
      { // 弱い区間のすぐ次が同じ側から始まれば外し、反対側からなら残す。ダブルスとコートなしでは使わない
        const weak = Float64Array.from({ length: 2 * n }, (_, i) => (i >= 40 && i < 50 ? 2.5 : i >= 76 && i < 96 || i >= 140 && i < 160 ? 5 : -6));
        const same = (t) => (t < 60 ? 0.6 : -0.6), flip = (t) => (t < 32 ? -0.6 : t < 60 ? 0.6 : -0.6);
        const U = (side, more, noCourt) => run([], [], noCourt, Object.assign({ p: weak, side: side }, more)).clips.filter((c) => c.on).length;
        const g = [U(same), U(flip), U(same, { doubles: true }), U(same, {}, true)];
        check('app: a weak clip followed by a serve from the same side is switched off (singles with a court only)', g.join(' ') === '2 3 3 3', g.join(' '));
      }
      const q = run([C(22, 27), C(50, 58, { on: false, practice: true }), C(148, 153)]);
      check('app: nothing is added next to practice', q.clips.filter((c) => c.on).length === 2, JSON.stringify(q.clips.map((c) => [c.start, c.end, c.on])));
    }
    check('net: a first-serve fault stays out, an old clip stays unless the score is very low', M.spans.length === 1 && M.keep.length === 1 && M.keep[0] === old[1], JSON.stringify(M));
  }
  const c = [{ start: 19, end: 32 }, { start: 100, end: 106 }, { start: 100, end: 106, fault: true }];
  const z = D.deadScores(c, src, mo, RM), d = D.deadClips(c, src, mo, RM);
  check('a clip without play scores lower than a rally', z[0] > z[1] + 2 && !d[0], z.map((x) => x.toFixed(2)).join(' '));
  check('dead clip rule follows the threshold and never touches faults', d[1] === (z[1] < K.th) && d[2] === false, d.join(' '));
  check('few balls seen: clips are not judged dead', !D.deadClips(c, Object.assign({}, src, { fly: [] }), mo, RM).some(Boolean), 'そのまま');
  check('no far-player motion (old matches): nothing is dropped', !D.deadClips(c, src, { steps: mo.steps }, RM).some(Boolean) && !D.deadClips(c, Object.assign({}, src, { extra: null }), mo, RM).some(Boolean), 'ok');
  { // 歩き方から見る外し（walkClips）
    const W = RM.walk, base = Object.assign({}, src, { wsp: all(0.2), wspFps: 1 });
    const at = (f) => Array.from({ length: n * 2 }, (_, i) => f(i / 2));
    const stay = at(() => [0.5 * 16 / 9, 0.9, 0.2]), walk = at((t) => (t >= 100 && t < 106 ? [0.5 * 16 / 9, 0.95 - (t - 100) * 0.08, 0.2] : [0.5 * 16 / 9, 0.9, 0.2]));
    const m0 = D.walkMoves(c[1], Object.assign({}, base, { spots: stay })), m1 = D.walkMoves(c[1], Object.assign({}, base, { spots: walk }));
    check('walking forward shows up in the position features', W.med.length === 47 && m1.length === 18 && m0[5] === 0 && m1[5] > 5 && m0[12] === 1 && m1[12] < 0.5, m0[5] + ' → ' + m1[5].toFixed(1) + ' m');
    const p = D.walkScores(c, Object.assign({}, base, { spots: walk }), mo, RM), w = D.walkClips(c, Object.assign({}, base, { spots: walk }), mo, RM);
    check('walk trees decode and a rally scores higher than walking', W.trees.length === 400 && p.every((x) => x > 0 && x < 1) && p[0] > p[1] && !w[0] && w[2] === false, p.map((x) => x.toFixed(2)).join(' '));
    check('walk rule follows the threshold', w[1] === (p[1] < W.th), p[1].toFixed(2) + ' / ' + W.th);
    { // 丸ごと逃したポイントを拾う（missedPoints）
      const side = at((t) => [(t < 60 || t >= 100 ? 0.75 : 0.25) * 16 / 9, 0.9, 0.2]), E = [{ start: 60, end: 68 }, { start: 90, end: 98 }], src2 = Object.assign({}, base, { spots: side });
      const I = D.missedInputs(E, src2, mo, RM), i = I.spans.findIndex((q) => q.start < 21 && q.end > 30), K = RM.miss, th = K.th;
      check('missed points: a stretch with a rally score but no clip is a candidate, with 66 clues', i >= 0 && I.x[i].length === 66 && K.med.length === 66, JSON.stringify(I.spans));
      check('missed points: the receiving side before and after is measured', I.x[i][47 + 3] < 0 && I.x[i][47 + 2] === null, String(I.x[i].slice(47, 52)));
      K.th = 0; const got = D.missedPoints(E, src2, mo, RM); K.th = 1.1; const none = D.missedPoints(E, src2, mo, RM); K.th = th;
      check('missed points: found points never overlap other clips and follow the threshold', got.length > 0 && none.length === 0 && got.every((q) => q.end - q.start >= 1.5 && E.every((e) => q.end <= e.start || q.start >= e.end)), JSON.stringify(got));
      check('missed points: a stretch already in a clip or marked as a fault is not added again', !D.missedInputs([{ start: 15, end: 40, fault: true }], src2, mo, RM).spans.some((q) => q.start < 30 && q.end > 24), '');
      check('missed points: without the far motion, the body or the balls nothing is added', !D.missedPoints(E, src2, { steps: mo.steps }, RM).length && !D.missedPoints(E, Object.assign({}, src2, { extra: null }), mo, RM).length && !D.missedPoints(E, Object.assign({}, src2, { fly: [] }), mo, RM).length, '');
      const app = require('fs').readFileSync(__dirname + '/../cut/app.js', 'utf8');
      check('app adds missed points before dropping empty ones', /applyPractice\(\);\s+addMissed\(\);\s+applyDead\(\);/.test(app), 'cut/app.js');
    }
    { // 終わった後の待ち時間を切る（overEnds）
      const E = [{ start: 19, end: 48 }], src3 = Object.assign({}, base, { spots: stay }), q = D.overInputs(E, E, src3, mo, RM)[0], K = RM.over, th = K.th;
      check('over: 57 clues every half second from 2 s after the start', q.t[0] === 21 && q.t[1] === 21.5 && q.x.every((x) => x.length === 57) && K.med.length === 57, q.t.length + ' 個');
      check('over: time since the last hit grows after the rally, hits still to come fall to zero', q.x[q.t.indexOf(40)][1] > 10 && q.x[q.t.indexOf(40)][47] === 0 && q.x[0][47] > 3, '');
      // この合成データは選手がずっと立ったままで点が 0.6 までしか上がらないので、基準を 0.5 にして切る場所だけを見る
      K.th = 0.5; const e = D.overEnds(E, E, src3, mo, RM)[0]; K.th = th;
      check('over: the quiet tail is cut but the rally is kept', e > 31 && e < 37, String(e));
      K.th = 1.1; const same = D.overEnds(E, E, src3, mo, RM)[0]; K.th = th;
      check('over: nothing is cut when the point never looks finished, or clues are missing', same === 48 && D.overEnds(E, E, Object.assign({}, src3, { fly: [] }), mo, RM)[0] === 48 && D.overEnds(E, E, src3, { steps: mo.steps }, RM)[0] === 48, '');
      const G = [{ start: 12, end: 36 }], b = D.beginInputs(G, G, src3, mo, RM)[0], N = RM.begin, h0 = D.beginStarts(G, G, src3, mo, RM)[0];
      check('begin: 69 clues for the first 10 seconds', b.t[0] === 12 && b.t[b.t.length - 1] === 22 && b.x.every((x) => x.length === 69) && N.med.length === 69 && b.x[0][57] === 9, b.t.length + ' 個');
      check('begin: the wait before the serve is cut but the serve (20 s) is kept', h0 > 14 && h0 < 20, String(h0));
      check('begin: without the balls nothing is cut', D.beginStarts(G, G, Object.assign({}, src3, { fly: [] }), mo, RM)[0] === 12, '');
      // 途中で切れたラリーを延ばす・つなぐ（この合成データでも、19 秒からのラリーは 30 秒過ぎまで続く）
      const two = () => [{ start: 19, end: 24, hits: 3 }, { start: 27, end: 33, hits: 4 }], W = RM.more, low = W.low, up = W.th, L = two();
      const w = D.moreInputs(L, L, src3, mo, RM);
      check('more: 66 clues from 3 s before the end up to the next clip', w[0].t[0] === 21 && w[0].end === 27 && w[0].x.every((x) => x.length === 66) && W.med.length === 66 && w[1].end === 45, w[0].t.length + ' 個');
      W.low = 1.1; W.th = 1.1; const j = D.moreEnds(L, L, src3, mo, RM);
      check('more: never finished until the next clip means one point', j[0].join === L[1] && j[1].join === null, '');
      const g = D.trimClips(L, L, src3, mo, RM);
      check('trim: joined clips become one, with the hits added up', g.length === 1 && g[0] === L[1] && L[0].end >= 33 && L[0].hits === 7 && L[0].start >= 19, JSON.stringify(L[0]));
      W.low = 0; W.th = up; const s2 = two(), k2 = D.moreEnds(s2, s2, src3, mo, RM); W.low = low;
      check('more: a finished point is left alone', k2.every((x, i) => x.end === s2[i].end && !x.join), '');
      check('more: without the balls nothing changes', D.moreEnds(two(), two(), Object.assign({}, src3, { fly: [] }), mo, RM).every((x) => !x.join), '');
      const app = require('fs').readFileSync(__dirname + '/../cut/app.js', 'utf8');
      check('app cuts the tails after dropping empty clips', /applyDead\(\);\s+cutOver\(\);\s+applyNet\(\);[^}]*Detect\.nearPair\([^]*?return redetect\(\);\s+\}\s+numberClips\(\);/.test(app), 'cut/app.js');
    }
    const off = (o, m) => !D.walkClips(c, Object.assign({}, base, { spots: walk }, o), m || mo, RM).some(Boolean);
    check('walk rule stays off: eye level, few balls, no positions, no far motion', off({ near: true }) && off({ fly: [] }) && off({ spots: null }) && off({}, { steps: mo.steps }), 'ok');
  }
  check('model sizes', K.w.length === 29 && K.mu.length === 29 && K.sd.length === 29 && K.sd.every((x) => x > 0), K.w.length);
  check('play keeps the far-player motion, app keeps dead clips in the list', /far: \[16, 20\]/.test(fs.readFileSync(path.join(__dirname, '../cut/play.js'), 'utf8')) && /c\.on = false; c\.dead = true/.test(app), 'cut/play.js, cut/app.js');
}
{ // カメラの近くでボールをつく音
  const h = [3, 4.2, 5.6, 8, 8.4, 8.8, 9.2, 20, 20.4, 20.8, 21.2, 30, 31.2, 32.4, 33.6], c = [{ start: 2, end: 12 }, { start: 19.5, end: 24 }, { start: 29, end: 35 }];
  const g = JSON.stringify(D.fastTaps(h)) + ' ' + D.cutAtTaps(c, h, h).map((x) => x.start + '-' + x.end).join(' ');
  check('fast even taps are ball bouncing: the clip ends there, taps alone are no point, a rally is kept', g === '[[8,9.2],[20,21.2]] 2-8.3 29-35', g);
  const go = D.cutAtTaps([{ start: 2, end: 15 }], h.slice(0, 7).concat([11, 12.2, 13.4]), null)[0].end;
  check('taps in the middle of play do not cut the rest', go === 15, go);
  check('app ends the clips at the taps', /!lowCam\(\) \? list : Detect\.cutAtTaps\(list/.test(app), 'cut/app.js');
}
// 構えて待つ（7 秒まで）→ 動き出す
const sm = (t, v) => Array.from({ length: 60 }, (_, k) => (k / 2 >= t ? 0.5 : v)), sc = [{ start: 1, end: 14 }];
const smr = [D.startsAtMove(sc, sm(7, 0.05), [], [2, 6, 8]), D.startsAtMove(sc, sm(3, 0.05), []), D.startsAtMove(sc, sm(7, -1), []), D.startsAtMove(sc, sm(7, 0.05), [[2, 2.4, 1]])].map((c) => c[0].start + '/' + c[0].hits).join(' ');
check('low camera: waiting for the serve is cut to 3 s before the return, not when unseen or serving', smr === '4/2 1/undefined 1/undefined 1/undefined', smr);
// 奥のサーブ（足を止めて腕を上げる）に始まりを合わせる
const frc = [{ start: 10, end: 30 }], frh = [12, 20.5, 22, 24];
const frs = (far, h, arms) => D.startsAtFarServe(frc, far, h || frh, arms || [])[0].start;
const frr = [frs([[14, 14.5, 4, 0.05, 0.5, 0.09]]), frs([[12, 12.5, 4, 0.05, 0.5, 0.09], [20, 20.5, 4, 0.05, 0.52, 0.09]]), frs([[12, 12.5, 4, 0.05, 0.5, 0.09], [20, 20.5, 4, 0.05, 0.9, 0.09]]),
  frs([[14, 14.5, 4, 0.5, 0.5, 0.09]]), frs([[14, 14, 1, 0.05, 0.5, 0.09]]), frs([[20, 20.5, 4, 0.05, 0.5, 0.09]], [11, 13, 15, 17]), frs([[14, 14.5, 4, 0.05, 0.5, 0.09]], frh, [[11, 11.5, 1, 0.5, 0.9]])].join(' ');
check('far serve: start 1 s before it, at the 2nd serve from the same spot, never in a rally / moving / near serve', frr === '13 19 11 10 10 10 10', frr);
check('far serve windows: heads of clips without a near serve, merged', JSON.stringify(D.farWindows([{ start: 1, end: 6 }, { start: 8, end: 40 }, { start: 60, end: 70 }, { start: 90, end: 95, fault: true }], [[61, 61.5, 1]])) === '[[0,21]]');
check('app uses the far serve only for a low camera', /if \(lowCam\(\)\) list = Detect\.startsAtFarServe\(/.test(app) && /if \(!lowCam\(\) \|\| !state\.courtPx/.test(app), 'cut/app.js');
// 静かな動画だけ、打球の音が続くあいだ終わりを延ばす
const qrc = [{ start: 10, end: 20 }, { start: 80, end: 90 }], qrh = [11, 13, 15, 17, 19, 81, 83, 89], qrw = [20.8, 22.5, 24.1, 27];
const re1 = (w, a) => D.endsAtRhythm(qrc, qrh, w, a || [])[0].end;
const noisy = []; for (let t = 27; t < 80; t += 1) noisy.push(t);
const rer = [re1(qrw), re1(qrw.concat(noisy)), re1(qrw, [[21.5, 22, 1]]), re1([]), D.endsAtRhythm([qrc[0], { start: 23, end: 26 }, qrc[1]], qrh, qrw, [])[0].end].join(' ');
check('quiet video: the end follows the rhythm, not in a noisy one, stops at a serve / next clip', rer === '24.6 20 20 20 22.5', rer);
check('app follows the rhythm only for a low camera', /if \(lowCam\(\)\) list = Detect\.endsAtRhythm\(/.test(app), 'cut/app.js');
check('app cuts the wait only for a low camera', /if \(lowCam\(\)\) list = Detect\.startsAtMove\(/.test(app), 'cut/app.js');
const f2 = D.footFaults(fc.filter((c, i) => i !== 3), ft, true);
check('low camera: the second serve after a fault is always kept', f2[2].fault && f2[3].start === 80.5 && !f2[3].fault, f2.map((c) => c.start + (c.fault ? 'F' : '')).join(' '));
// 構える（0〜10 秒）→ 動く → 構え直す（15 秒〜）。同じ所ならフォルト、反対側・次の区間が無い・手前のサーブなら残す
const rq = [{ start: 9, end: 14 }, { start: 22, end: 30 }];
const rfa = (c, a, sp) => D.returnFaults(c, a, rmv, sp).map((x) => (x.fault ? 'F' : '-')).join('');
const rfr = [rfa(rq, [], rsp(0.52)), rfa(rq, [], rsp(1.2)), rfa(rq.slice(0, 1), [], rsp(0.52)), rfa(rq, [[10, 10.4, 1, 0.5, 0.8]], rsp(0.52)), rfa(rq, [], null)].join(' ');
check('low camera: receiver lines up again at the same spot = first-serve fault', rfr === 'F- -- - -- --', rfr);
// 同じ所で少し立ち止まっても、次の区間で反対側に構えていれば、ポイントは終わっている（フォルトではない）
const rpass = Array.from({ length: 80 }, (_, k) => [k < 20 ? 0.5 : k < 36 ? 0.52 : 1.2, 0.8, 0.3]);
check('low camera: a stop at the same spot is not a fault when the next clip starts from the other side', rfa(rq, [], rpass) === '--', rfa(rq, [], rpass));
// 足が 5 秒以上止まっていて、後ろにはっきりしたラリーがあれば、そこで区間を分ける。無い・短い・見えていない（-1）・後ろにラリーが無いなら分けない
const rest = (stop, v, late) => D.splitAtRest([{ start: 10, end: 40, hits: 5 }], Array.from({ length: 100 }, (_, k) => (k >= 32 && k < 32 + stop * 2 ? v : 0.4)), Array.from({ length: 50 }, (_, t) => (t >= 12 && t < 16) || (late && t >= 28 && t < 36) ? 3 : -2)).map((c) => c.start + '-' + c.end).join(' ');
const rst = [rest(10, 0.03, true), rest(3, 0.03, true), rest(10, -1, true), rest(10, 0.03, false)].join(' / ');
check('a long stand-still between a fault and the next serve splits the clip', rst === '10-17 22-40 / 10-40 / 10-40 / 10-40', rst);
const js = D.joinShort([{ start: 10, end: 13, hits: 1 }, { start: 13.5, end: 20, hits: 4 }, { start: 21, end: 30, hits: 3 }]);
check('a point cut in two is joined', js.length === 2 && js[0].end === 20 && js[0].hits === 5, js.map((c) => c.start + '-' + c.end).join(' '));
// 高い位置: ベースラインのすぐ後ろで長く腕を上げていれば、足が止まっていなくてもサーブ。コートの中や短い腕上げは変えない
{
  const hc = [[0.1, 0.8], [0.9, 0.8], [0.6, 0.35], [0.4, 0.35]];
  const ls = D.longServes([[10, 11.2, 0, 0.6, 0.805], [30, 30.4, 0, 0.6, 0.805], [50, 51.2, 0, 0.6, 0.5], [70, 71, 0], [90, 90.2, 1, 0.6, 0.5]], hc).map((a) => a[2]);
  if (ls.join() !== '1,0,0,0,1') throw new Error('longServes ' + ls.join());
}
console.log(bad ? 'test_fly: NG' : 'test_fly: OK');
{
  // サーブからたどった打球が、すぐ後ろの区間まで続いていたら 1 つにつなぐ（同じラリーを 2 回流さない）
  const c = D.withServes([{ start: 106.2, end: 119.2, hits: 8 }], [101.5], [102.4, 106, 107.7, 109.7, 111.7, 113.9, 115.6], null);
  check('a serve that runs into the next clip joins it', c.length === 1 && c[0].start === 100.5 && c[0].end === 119.2 && c[0].hits === 7, JSON.stringify(c));
  const d = D.withServes([{ start: 130, end: 140, hits: 4 }], [101.5], [102.4, 104, 107], null);
  check('a serve far from the next clip stays its own clip', d.length === 2 && d[0].end === 109, JSON.stringify(d));
}
process.exit(bad ? 1 : 0);
