/*
 * 映像でポイントを決める処理（cut/play.js）の確認。
 *   1. Python（tests/public/play/）と同じ数になるか: 合成した白黒画像の動き・サーブ位置のヒストグラム、
 *      公開されている試合 1 本（BrianGuo/Tennis_Data 002）の 1 秒ごとの特徴からの確率（tests/data/play_ref.json）
 *   2. 区間の作り方・練習の判定（合成した確率・サーブ位置）
 *   3. 本物のブラウザで合成動画（コートの白線・動く四角）から最後まで動くか（キーフレームのデコード・コートの角・確率の長さ）
 *   node tests/test_play.js       （3 は ffmpeg と playwright が必要）
 */
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const Play = require(path.join(ROOT, 'cut', 'play.js'));
const PlayModel = require(path.join(ROOT, 'cut', 'play_model.js'));
const Detect = require(path.join(ROOT, 'cut', 'detect.js'));
const fails = [];
function check(name, ok, msg) { console.log((ok ? '  ok   ' : '  FAIL ') + name + ': ' + msg); if (!ok) fails.push(name); }
// 打球音で補う（地面近くの撮影）: 映像がラリーの途中から始めた区間は最初の打球の 2 秒前へ、映像が逃した 6 打以上の打ち合いは足す
{
  const W = require('../cut/play.js').withAudio;
  const hits = [10, 11.5, 13, 14.5, 16, 17.5, 60, 61.4, 62.8, 64.2, 65.6, 67, 68.4, 100];
  const out = W([{ start: 12.5, end: 20, core: [14, 18] }], hits, [{ start: 8, end: 20, hits: 6 }, { start: 58, end: 70, hits: 7 }, { start: 98, end: 102, hits: 1 }], 120);
  check('withAudio: earlier start and a missed rally added', out.length === 2 && out[0].start === 8 && out[1].start === 58 && Math.abs(out[1].end - 70.9) < 1e-6,
    JSON.stringify(out.map((c) => [c.start, +c.end.toFixed(2)])));
}

// 球の追跡: 同じ所から動かない塊（ボールかご）は外し、動く塊は残す
{
  global.self = global; const Ball = require('../cut/ball.js');
  const st = { min: 3, i: 0, list: [] }, kept = [];
  for (let i = 0; i < 6; i++) { st.i = i; kept.push(Ball.dropStill(st, [{ x: 10, y: 10, n: 20 }, { x: 50 + i * 10, y: 5, n: 3 }]).map((b) => b.x)); }
  check('ball: still blob dropped after 3 frames', kept[1].length === 2 && kept[2].length === 1 && kept[5][0] === 100, JSON.stringify(kept));
}

const REF = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'play_ref.json')));

// ---- 1. Python と同じ数 ----
function synth(k) {
  const g = new Float32Array(Play.GW * Play.GH);
  for (let y = 0; y < Play.GH; y++) for (let x = 0; x < Play.GW; x++) {
    g[y * Play.GW + x] = Math.fround(128 + 100 * Math.sin(x * 0.07 * (k + 1) + y * 0.05 * (k + 2)) * Math.cos(y * 0.031 * (k + 1)));
  }
  return g;
}
{
  const geo = Play.geometry(REF.corners), step = Play.stepper(geo);
  step(synth(0));
  let md = 0, hd = 0;
  REF.synth.forEach(function (r, i) {
    const o = step(synth(i + 1));
    for (let k = 0; k < 25; k++) md = Math.max(md, Math.abs(o.mot[k] - r.mot[k]));
    for (let b = 0; b < Play.NB; b++) hd += Math.abs(o.hn[b] - r.hn[b]) + Math.abs(o.hf[b] - r.hf[b]);
  });
  check('motion rows = Python', md < 0.01, 'max diff ' + md.toFixed(4) + '（画素の境目の丸めの差まで）');
  check('serve-side histograms = Python', hd <= 4, 'L1 ' + hd);
}
{
  const p = Play.predict(PlayModel, Play.inputs(REF.mot, REF.aud));
  let md = 0;
  for (let t = 0; t < p.length; t++) md = Math.max(md, Math.abs(p[t] - REF.p[t]));
  check('probabilities = Python (public match 002, ' + p.length + ' s)', p.length === REF.p.length && md < 2e-3, 'max diff ' + md.toExponential(2));
  const clips = Play.segment(REF.steps, p, REF.aud.map(function (r) { return r[3]; }));
  check('public match 002: clips', clips.length >= 28 && clips.length <= 40, clips.length + ' 区間（正解はポイント 23・フォルトのサーブ 12）');
}

// ---- 2. 区間・練習 ----
{
  const steps = [], p = [];
  for (let s = 1; s <= 60; s++) { steps.push(s); p.push((s >= 10 && s <= 15) || (s >= 18 && s <= 25) ? 0.9 : (s === 16 ? 0.45 : s === 40 ? 0.7 : 0.1)); }
  const c = Play.segment(steps, p);
  check('segment: hysteresis + 2 s pre / 2 s post', c.length === 1 && c[0].start === 8 && c[0].end === 27,
    JSON.stringify(c.map(function (x) { return [x.start, x.end]; })) + '（40 秒の 1 秒だけの山は短すぎて外す）');
  const loud = steps.map(function (s) { return s === 40 ? 1 : 0; });
  const c2 = Play.segment(steps, p, loud);
  check('segment: a short peak with a loud hit is kept (ace / return error)', c2.length === 2 && c2[1].start === 38 && c2[1].end === 42,
    JSON.stringify(c2.map(function (x) { return [x.start, x.end]; })));
  // 長い山どうしの 3 秒の切れ目はつなぐ（ラリーの途中で確率が下がっただけ）。1 秒の山の後の 3 秒の切れ目はつながない
  const pk = function (rs) { return steps.map(function (s) { return rs.some(function (r) { return s >= r[0] && s <= r[1]; }) ? 0.9 : 0.05; }); };
  const c3 = Play.segment(steps, pk([[5, 12], [16, 25]])), c4 = Play.segment(steps, pk([[5, 5], [9, 20]]), steps.map(function (s) { return s === 5 ? 1 : 0; }));
  check('segment: a 3 s dip between two long peaks is one point, not after a 1 s peak', c3.length === 1 && c3[0].start === 3 && c3[0].end === 27 && c4.length === 2,
    JSON.stringify([c3, c4].map(function (c) { return c.map(function (x) { return [x.start, x.end]; }); })));
  // フォルトだけの区間: 短く（7 秒）、3 秒後に同じ側から次のサーブ → フォルト。長い区間（20 秒）や、次まで 25 秒空く短い区間（エース）はフォルトにしない
  {
    const z = []; for (let s = 0; s < 120; s++) z.push(new Float32Array(25));
    const st = z.map(function (_, i) { return i; });
    const f = Play.markFaults(st, z, [{ start: 10, end: 17 }, { start: 20, end: 40 }, { start: 65, end: 72 }, { start: 97, end: 110 }]).map(function (c) { return c.fault; });
    check('faults: a short clip with the next serve 3 s later from the same side is a fault; long clips and an ace before a 25 s gap are not', f.join() === 'true,false,false,false', f.join());
  }
  // サーブの左右: 区間ごとに手前の左右へ動きを入れる
  const N = 240, mot = [], hn = [], hf = [];
  for (let s = 0; s < N; s++) { mot.push(new Float32Array(25)); hn.push(new Int32Array(Play.NB)); hf.push(new Int32Array(Play.NB)); }
  // 20 秒ごとのポイント（サーブ 20 秒間隔）
  let clips = [0, 20, 40, 60, 80, 100, 120, 140, 160, 180].map(function (s) { return { start: s + 1, end: s + 8 }; });
  const put = function (alternate) {
    for (let s = 0; s < N; s++) { mot[s].fill(0); hn[s].fill(0); hf[s].fill(0); }
    clips.forEach(function (c, k) {
      const right = alternate ? k % 2 === 0 : true;
      for (let j = c.start; j < c.start + 3; j++) { mot[j][right ? 2 : 1] = 0.3; hn[j][right ? 90 : 30] = 50; }
    });
  };
  const steps2 = []; for (let s = 1; s <= N; s++) steps2.push(s);
  put(true);
  const a1 = Play.alternation(steps2, mot, hn, hf, clips);
  put(false);
  const a2 = Play.alternation(steps2, mot, hn, hf, clips);
  check('alternation: match (left/right every point) vs practice (same side)', a1 > 0.9 && a2 < 0.1, a1.toFixed(2) + ' / ' + a2.toFixed(2) + '（閾値 ' + Play.PRACTICE_ALT + '）');
  // 1 ゲームだけ（6 ポイント）の短い動画は、同じ側ばかりに見えても練習と決めつけない
  const a4 = Play.alternation(steps2, mot, hn, hf, clips.slice(0, 6));
  check('alternation: too few points to call it practice', a4 >= Play.PRACTICE_ALT, a4.toFixed(2) + '（' + Play.PRACTICE_MIN_PAIRS + ' 組未満）');
  // フォルトの後の 2nd サーブ（12 秒後に同じ側）は数えない
  const pts = clips;
  clips = [];
  pts.forEach(function (c, k) { clips.push(c); if (k === 2) clips.push({ start: c.start + 12, end: c.start + 17 }); });
  const put2 = function () {
    for (let s = 0; s < N; s++) { mot[s].fill(0); hn[s].fill(0); hf[s].fill(0); }
    let k = 0;
    clips.forEach(function (c, i) {
      if (i > 0 && c.start - clips[i - 1].start < 18) k--;   // 同じ側からもう一度
      const right = k % 2 === 0; k++;
      for (let j = c.start; j < c.start + 3; j++) { mot[j][right ? 2 : 1] = 0.3; hn[j][right ? 90 : 30] = 50; }
    });
  };
  put2();
  const a3 = Play.alternation(steps2, mot, hn, hf, clips);
  check('alternation: a 2nd serve from the same side after a fault is not counted', a3 > 0.9, a3.toFixed(2));
}

// ---- 3. ブラウザ ----
let chromium = null;
try { chromium = require('playwright').chromium; } catch (e) { /* なし */ }
// 球の動きで終わりを詰める: 速く飛ぶ球（幅 2000px の 0.19 倍 = 380px/秒より速い）が 3 回続いた最後の時刻 + 3 秒
{
  const tr = [];
  for (let i = 0; i <= 60; i++) { const t = 100 + i / 15; tr.push(t < 103 ? [t, 500 + 60 * i, 400] : [t, 2300 + i, 400]); }   // 103 秒まで飛んで、あとはほぼ止まる
  tr.splice(10, 1, [tr[10][0], null, null]);
  const b = Play.ballEnd(tr, 2000);
  check('ballEnd: last fast ball', b !== null && Math.abs(b - 102.93) < 0.1, String(b));
  const cs = Play.trimByBall([{ start: 90, end: 110 }, { start: 101.5, end: 104 }, { start: 50, end: 60 }], { '110.0': b, '104.0': 102.9 }, 3);
  check('trimByBall: ends 3 s after the last fast ball', Math.abs(cs[0].end - (b + 3)) < 1e-6, cs[0].end.toFixed(2));
  check('trimByBall: never extends, never cuts near the start, leaves others', cs[1].end === 104 && cs[2].end === 60, cs[1].end + ' ' + cs[2].end);
  // 球の特徴（学習の ballfeat2.py と同じ）: 103 秒までは速く飛び、そのあとほぼ止まる
  const f = Play.ballFeatures(tr, 2000, [101, 104, 200]);
  check('ballFeatures: flying ball is seen and fast', f[0][0] > 0.9 && f[0][1] > 0.8 && f[0][4] === 0 && f[0][2] > 0.4, JSON.stringify(f[0]));
  check('ballFeatures: still ball is slow, no track gives zeros', f[1][1] === 0 && f[1][0] === 1 && f[2].every(function (x) { return x === 0; }), JSON.stringify(f[1]) + JSON.stringify(f[2]));
  // 球も入力にしたモデルで判定し直す（rescore が無ければ null）
  const MB = require(path.join(ROOT, 'cut', 'play_model_ball.js'));
  check('ball model: 59 inputs', MB.nets[0][0].i === 59);
  // ネット・サイドアウトでラリーが終わったら 2 秒後で区間を終える（その後の IN や速い球があれば終えない）
  {
    const trk = []; for (let i = 0; i < 300; i++) trk.push([10 + i / 15, 500, 400]);   // 止まった球（速い球なし）
    const bz = function (list) { return function () { return list; }; };
    const IN = function (t) { return { t: t, x: 0, y: 5, call: 'IN' }; };
    const c0 = [{ start: 10, end: 30 }];
    const a = Play.endByBounces(c0, trk, bz([IN(12), IN(13.5), { t: 15, x: 0.2, y: 11.9, call: 'NET' }]), 2000);
    check('endByBounces: ends 2 s after a net ball', a[0].end === 17 && a[0].endCall === 'NET', String(a[0].end));
    const b = Play.endByBounces(c0, trk, bz([IN(12), IN(13.5), { t: 15, x: 5, y: 10, call: 'OUT' }, IN(17)]), 2000);
    check('endByBounces: rally went on (IN soon after) keeps the end', b[0].end === 30);
    const d = Play.endByBounces(c0, trk, bz([IN(12), IN(13.5), { t: 15, x: 0, y: 27, call: 'OUT' }]), 2000);
    check('endByBounces: long out behind the far baseline is not used', d[0].end === 30);
  }
  check('rescoreWithBall: needs a fresh analysis', Play.rescoreWithBall({ clips: [], motion: { steps: [1] } }, tr, 2000) === null);
}

(async () => {
  if (!chromium) { console.log('  skip browser test (no playwright)'); return finish(); }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'play-'));
  process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));   // 溜まるとディスクがいっぱいになる
  const video = path.join(tmp, 'p.mp4');
  // 緑の地面に白いコートの線（tests/test_overlay.js と同じ形）、20〜40 秒だけ人くらいの四角が手前のベースラインの上を動く
  const O = require(path.join(ROOT, 'cut', 'overlay.js'));
  const W = 1280, Hh = 720, k = 1920 / W, truth = [[-209, 938], [1905, 940], [1163, 355], [657, 347]];
  const Hc = O.homography(O.CORNERS, truth.map((p) => [p[0] / k, p[1] / k]));
  const img = Buffer.alloc(W * Hh * 3);
  for (let i = 0; i < W * Hh; i++) { img[i * 3] = 60; img[i * 3 + 1] = 110; img[i * 3 + 2] = 70; }
  const L = 23.77, D = 5.485, S = 4.115, SV = 6.40;
  const segs = [[-D, 0, D, 0], [-D, L, D, L], [-D, 0, -D, L], [D, 0, D, L], [-S, 0, -S, L], [S, 0, S, L],
    [-S, L / 2 - SV, S, L / 2 - SV], [-S, L / 2 + SV, S, L / 2 + SV], [0, L / 2 - SV, 0, L / 2 + SV]];
  for (const l of segs) for (let j = 0; j <= 6000; j++) {
    const p = O.apply(Hc, l[0] + (l[2] - l[0]) * j / 6000, l[1] + (l[3] - l[1]) * j / 6000);
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const x = Math.round(p[0]) + dx, y = Math.round(p[1]) + dy;
      if (x >= 0 && y >= 0 && x < W && y < Hh) { const i = (y * W + x) * 3; img[i] = img[i + 1] = img[i + 2] = 235; }
    }
  }
  const court = path.join(tmp, 'court.ppm');
  fs.writeFileSync(court, Buffer.concat([Buffer.from('P6\n' + W + ' ' + Hh + '\n255\n'), img]));
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-loop', '1', '-framerate', '30', '-t', '60', '-i', court,
    '-f', 'lavfi', '-i', 'color=c=0xd04040:s=40x110:r=30:d=60',
    '-filter_complex', "[0][1]overlay=x='if(between(t,20,40),300+mod(t*120,600),-200)':y=520",
    '-c:v', 'libx264', '-g', '15', '-keyint_min', '15', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', '-t', '60', video]);
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(req.url.split('?')[0]).slice(1);
    const p = name === 'p.mp4' ? video : name === 'page.html' ? null : path.join(ROOT, 'cut', name);
    if (p === null) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<!doctype html>' + ['mp4.js', 'detect.js', 'ball.js', 'overlay.js', 'courtview.js', 'play_model.js', 'play.js'].map(function (f) { return '<script src="' + f + '"></script>'; }).join(''));
    }
    if (!fs.existsSync(p)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': p.endsWith('.js') ? 'text/javascript' : 'video/mp4' }); fs.createReadStream(p).pipe(res);
  }).listen(0);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:' + server.address().port + '/page.html');
    const r = await page.evaluate(async function () {
      const blob = await (await fetch('p.mp4')).blob();
      const reader = MP4.fileReader(blob), info = await MP4.parse(reader);
      // 音: 静か（打球なし）
      const env = new Float32Array(Math.ceil(60 / Detect.HOP_SEC)).fill(-60);
      const prep = Detect.prepare(env);
      let court = null;
      const res = await Play.analyze({ reader: reader, info: info, prep: prep, onCourt: function (c) { court = c; } });
      return res && { n: res.p.length, want: Math.floor(prep.duration) - 1, court: court, clips: res.clips.length, pmax: Math.max.apply(null, Array.from(res.p)) };
    });
    check('browser: runs to the end on a synthetic video', !!r && r.n === r.want, r ? r.n + ' 秒分の確率・区間 ' + r.clips : 'null');
    check('browser: court corners found from keyframes', !!(r && r.court), r && r.court ? JSON.stringify(r.court.map(function (p) { return p.map(Math.round); })) : 'none');
  } finally { await browser.close(); server.close(); }
  finish();
})().catch(function (e) { console.error(e); fails.push('exception'); finish(); });

function finish() {
  if (fails.length) { console.log('FAILED: ' + fails.join(', ')); process.exitCode = 1; } else console.log('all play tests passed');
}
