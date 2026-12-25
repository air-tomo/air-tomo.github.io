/*
 * cut/courtview.js: コートの線を映像から読み取り、角のタップなしで落下点・IN/OUT つき動画を作る。
 *   node tests/test_courtview.js        （後半の画面のテストに ffmpeg と playwright が必要）
 *   node tests/test_courtview.js --fast （計算だけ）
 */
const O = require('../cut/overlay.js'), C = require('../cut/courtview.js');
const { execFileSync } = require('child_process');
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http');
const ROOT = path.resolve(__dirname, '..'), W = 480, H = 270, fails = [];
function check(name, ok, msg) { console.log((ok ? '  ok   ' : '  FAIL ') + name + ': ' + msg); if (!ok) fails.push(name); }

// 緑の地面・細かい砂の模様・白い線とネット（s 倍の大きさ）。p: カメラ
function picture(p, s, seed) {
  const w = W * s, h = H * s, img = new Uint8ClampedArray(w * h * 4), c = C.camera(p), hz = C.project(c, p[0] + 1000 * Math.sin(p[3]), p[1] + 1000 * Math.cos(p[3]), 0)[1] * s;
  let r = seed; const rnd = () => (r = (r * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4, n = rnd() < 0.06 ? 60 : rnd() * 16, g = y < hz; img[i] = (g ? 120 : 60) + n; img[i + 1] = (g ? 150 : 120) + n; img[i + 2] = (g ? 190 : 80) + n; img[i + 3] = 255; }
  if (!p.none) C.LINES.filter((l, i) => !p.only || p.only.indexOf(i) >= 0).forEach((l) => {
    const n = 3000;
    for (let k = 0; k <= n; k++) {
      const q = C.project(c, l[0] + (l[3] - l[0]) * k / n, l[1] + (l[4] - l[1]) * k / n, l[2] + (l[5] - l[2]) * k / n);
      if (!q) continue;
      for (let dy = 0; dy < s * 1.5; dy++) for (let dx = 0; dx < s * 1.5; dx++) { const x = Math.round(q[0] * s + dx), y = Math.round(q[1] * s + dy); if (x >= 0 && y >= 0 && x < w && y < h) { const i = (y * w + x) * 4; img[i] = img[i + 1] = img[i + 2] = 235; } }
    }
  });
  return img;
}
// 画面の中に見えている線の交点でのずれ（幅 1920 換算）
const gap = (a, b) => { const A = O.homography(O.CORNERS, a), B = O.homography(O.CORNERS, b), pts = C.handles(b); return Math.max(...pts.map((v) => { const x = O.apply(A, v[0], v[1]), y = O.apply(B, v[0], v[1]); return Math.hypot(x[0] - y[0], x[1] - y[1]); })); };

const CUT = [3.4, -7, 1.8, -0.08, 0.28, 0.02, 0.8 * W];      // 手前の左の角が画面の外（実際に読み取れなかった撮り方）
(async () => {
  for (const [name, p] of [['near-left corner outside the frame', CUT], ['behind the centre, 2.5 m', [0, -8, 2.5, 0, 0.2, 0, 0.8 * W]], ['from the left, 4 m', [-4, -9, 4, 0.25, 0.27, -0.01, 0.9 * W]]]) {
    const truth = C.corners(p), r = await C.read([1, 2, 3].map((k) => picture(p, 1, k * 77)), null), d = r.corners ? gap(r.corners, truth) : Infinity;
    check('read: ' + name, r.sure && d < 20, 'score ' + r.score.toFixed(2) + '・ずれ ' + d.toFixed(0) + ' px');
  }
  // コートの端から低く斜めに撮り、奥へ向かう線が 1 本しか見えない（ベースライン・左のシングルスの線・サービスライン・ネットの上端だけ）
  const one = [-4.4, -6.5, 1.8, 0.47, 0.03, -0.03, 0.81 * W]; one.only = [0, 3, 5, 7, 8];
  const low = await C.read([1, 2, 3].map((k) => picture(one, 1, k * 77)), null), lt = low.corners ? gap(low.corners, C.corners(one)) : Infinity;
  check('read: low diagonal view with a single side line', low.sure && lt < 40, 'score ' + low.score.toFixed(2) + '・ずれ ' + lt.toFixed(0) + ' px');
  const none = CUT.slice(); none.none = true;
  const blank = await C.read([1, 2].map((k) => picture(none, 1, k * 91)), null);
  check('no lines: not sure', !blank.sure, 'score ' + blank.score.toFixed(2));
  const F = [1, 2, 3].map((k) => picture(CUT, 1, k * 77)), truth = C.corners(CUT);
  const kept = await C.read(F, truth), fixed = await C.read(F, C.corners([0, -8, 4, 0, 0.3, 0, 0.8 * W]));
  check('a good court is kept, a wrong one replaced', kept.kept && fixed.sure && !fixed.kept && gap(fixed.corners, truth) < 20, kept.score.toFixed(2) + ' / ' + fixed.score.toFixed(2));
  // 指で大まかに合わせた線が、白線に吸い付く。遠ければ動かさない
  const pts = C.handles(truth), T = O.homography(O.CORNERS, truth), at = (k) => pts.map((v, i) => { const q = O.apply(T, v[0], v[1]); return [q[0] + k * (i % 2 ? 1 : -1), q[1] + k * 0.6]; });
  const t0 = Date.now(), near = C.fromHandles(pts, at(25)), snap = near && C.snap(kept.M, near, pts, 45), ms = Date.now() - t0;
  check('dragged lines snap to the white lines', !!snap && gap(snap, truth) < gap(near, truth) * 0.6, near ? gap(near, truth).toFixed(0) + ' → ' + (snap ? gap(snap, truth).toFixed(0) : '×') + ' px・' + ms + ' ms' : '×');
  check('handles are inside the frame', pts.every((v) => { const q = O.apply(T, v[0], v[1]); return q[0] > 0 && q[0] < 1920 && q[1] > 0 && q[1] < 1080; }), JSON.stringify(pts.map((v) => v.map((x) => +x.toFixed(1)))));
  check('lines turned over are refused', C.fromHandles(pts, [at(0)[1], at(0)[0], at(0)[2], at(0)[3]]) === null, 'null');
  if (process.argv.indexOf('--fast') < 0) await screens();
  console.log(fails.length ? 'NG: ' + fails.join(', ') : 'OK');
  process.exit(fails.length ? 1 : 0);
})();

async function screens() {
  const { chromium } = require('playwright');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'courtview-')), shots = process.env.SHOTS;
  const click = [5, 7, 9, 11, 13].map((h) => `between(t,${h},${h + 0.012})*sin(2*PI*1800*t)*0.9`).join('+');
  const make = (name, p) => {
    const f = path.join(tmp, name + '.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', '1920x1080', '-i', '-', '-f', 'lavfi', '-i', `aevalsrc='${click}+0.004*(random(0)-0.5)':s=44100:d=20`,
      '-f', 'lavfi', '-i', 'color=c=0x203080:s=40x110:r=30:d=20', '-filter_complex', "[0]loop=loop=599:size=1,fps=30,scale=960:540[a];[a][2]overlay=x='430+260*sin(t*1.3)':y=300[v]", '-map', '[v]', '-map', '1:a', '-t', '20', '-g', '30', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', f], { input: Buffer.from(picture(p, 4, 5).buffer) });
    return f;
  };
  const files = process.env.VIDEO ? process.env.VIDEO.split(',') : [make('court', CUT), make('blank', none())];
  const server = http.createServer((q, r) => {
    const u = decodeURIComponent(q.url.split('?')[0]), p = u === '/muxer.js' ? path.join(ROOT, 'apps/cut-app/node_modules/mp4-muxer/build/mp4-muxer.js') : path.join(ROOT, 'cut', u);
    if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'Content-Type': p.endsWith('.html') ? 'text/html' : p.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' }); fs.createReadStream(p).pipe(r);
  }).listen(0);
  const b = await chromium.launch();
  const open = async (file) => {
    const page = await b.newPage({ viewport: { width: 393, height: 852 }, deviceScaleFactor: shots ? 2 : 1 }), errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`http://localhost:${server.address().port}/index.html`);
    await page.addScriptTag({ url: '/muxer.js' });
    // 球の検出は重いので、決まった動きを返す代わりのものにする
    await page.evaluate(() => {
      window.ort = { env: { wasm: {} } }; window.tracked = 0;
      Ball.createDetector = async () => ({});
      Ball.track = async (rd, info, a, z) => { window.tracked++; const o = []; for (let t = a; t < z; t += 1 / 30) { const k = (t - a) % 2; o.push([t, 700 + 200 * k, 500 + 260 * Math.abs(k - 1)]); } return o; };
      document.querySelector('button[data-mode="tennis"]').click();
    });
    await page.click('#fileLabel');
    const [ch] = await Promise.all([page.waitForEvent('filechooser'), page.click('#guidePick')]);
    await ch.setFiles(file);
    await page.click('#loadBtn');
    await page.waitForSelector('#stepDone:not([hidden]), #error:not([hidden])', { timeout: 120000 });
    await page.click('#trackBtn'); await page.click('#trackGo');
    return { page, errors };
  };
  const made = (page) => page.waitForFunction(() => !document.getElementById('stepDone').hidden && /IN\/OUT/.test(document.getElementById('doneTitle').textContent), null, { timeout: 60000 });
  const jobs = [async () => {
    // 1) 線がはっきり読めた: 何も聞かずに IN/OUT つきができる。あとから線だけ直せて、球は追い直さない
    const { page, errors } = await open(files[0]);
    let asked = false; const w = setInterval(async () => { try { asked = asked || await page.isVisible('#cornerSheet'); } catch (e) { /* 閉じた後 */ } }, 100);
    await made(page); clearInterval(w);
    const sum = await page.textContent('#doneSummary'), n = await page.evaluate(() => window.tracked);
    check('court read: no question asked', !asked && !/判定なし/.test(sum), asked ? '聞いた' : '聞かずにできた');
    if (shots) await page.screenshot({ path: path.join(shots, 'done.png') });
    await page.click('#courtFix'); await page.waitForSelector('#cornerSheet:not([hidden])'); await page.waitForTimeout(300);
    if (shots) await page.screenshot({ path: path.join(shots, 'fix.png') });
    await page.click('#cornerOk'); await page.waitForTimeout(100); await made(page);
    check('fix the lines without tracking again', await page.evaluate(() => window.tracked) === n && !errors.length, n + ' 回・' + (errors.join(' | ') || 'エラーなし'));
  }, async () => {
    // 2) 線が読めない: 線を引っぱる画面が出る。角を順番にタップする必要はなく、そのまま作ることも、IN/OUT なしもできる
    const { page, errors } = await open(files[1]);
    await page.waitForSelector('#cornerSheet:not([hidden])', { timeout: 60000 }); await page.waitForTimeout(300);
    const box = await page.locator('#cornerCanvas').boundingBox(), px = () => page.evaluate(() => { const c = document.getElementById('cornerCanvas'); return c.toDataURL().length + ':' + c.toDataURL().slice(-4000, -3000); });
    const ok = await page.isEnabled('#cornerOk'), before = await px();
    if (shots) await page.screenshot({ path: path.join(shots, 'ask.png') });
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.9); await page.mouse.down(); await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.8, { steps: 4 });
    if (shots) await page.screenshot({ path: path.join(shots, 'drag.png') });
    await page.mouse.up(); const after = await px();
    await page.click('#cornerUndo'); const undo = await px();
    check('no court: lines to drag, not corners to tap', ok && before !== after && undo === before, 'すぐ作れる ' + ok + '・動く ' + (before !== after) + '・戻る ' + (undo === before));
    await page.click('#cornerSkip'); await made(page);
    check('no court: can go on without IN/OUT', /判定なし/.test(await page.textContent('#doneSummary')) && !errors.length, errors.join(' | ') || 'できた');
  }];
  try { await Promise.all(jobs.map((j) => j())); } finally { await b.close(); server.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
  function none() { const p = CUT.slice(); p.none = true; return p; }
}
