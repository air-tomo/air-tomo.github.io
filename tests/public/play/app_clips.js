// app_clips.js <id>…: 実際のアプリ（apps/cut-app/www）を Chromium で動かし、iPhone 側の部品（サーブ探し）だけを
// ios-scan で取った値に差し替えて、最後に残る区間を出す。アプリの規則を直したときに、前の結果と比べるための道具。
//   DATA/v/<id>.mp4    動画（960x540・音つき）
//   DATA/scan/<id>.json ios-scan の出力（tests/native/serves/main.swift … all）
//   DATA/memo/<id>.json 取り出した値（自動で残る）。MEMO=1 で、映像を読まずにこれで計算し直す（1 本 1〜2 秒）。detect.js・app.js の規則やモデルを直したときに使う
//   DATA/out/<id>.json  結果 { clips: [[始まり, 終わり]…], all, court, low, height }
// 並べて動かすときは、先に 1 回だけ build.js を動かして NOBUILD=1 を付ける（www を同時に作り直すと壊れる）。
// 奥のサーブ探し（farServes）と球の追跡は差し替えが無いので「失敗した」ことにする（アプリは無しで続ける）。
const fs = require('fs'), path = require('path'), http = require('http');
const { chromium } = require('playwright');
const ROOT = path.resolve(__dirname, '../../..'), DATA = process.env.DATA || '/tmp/app_clips', WWW = path.join(ROOT, 'apps/cut-app/www');
if (!process.env.NOBUILD) require('child_process').execFileSync('node', [path.join(ROOT, 'apps/cut-app/build.js')]);
fs.mkdirSync(path.join(DATA, 'out'), { recursive: true }); fs.mkdirSync(path.join(DATA, 'memo'), { recursive: true });
// ダブルスの試合は、アプリで「ダブルス」を選んだときと同じ設定で解析する
const PAIRS = new Set(JSON.parse(fs.readFileSync(path.join(__dirname, 'matches.json'), 'utf8')).filter(function (m) { return m.doubles; }).map(function (m) { return m.id; }));
const KEEP = ['people', 'boxes', 'info', 'env', 'prep', 'motion', 'play', 'courtPx', 'courtLow', 'markCourt', 'serves', 'far', 'wsp', 'wspFps', 'fly', 'arms', 'move', 'spots', 'body', 'joints', 'extra', 'emptyCache'];
function swap(s, a, b) { if (s.split(a).length !== 2) throw new Error('app.js の形が変わった: ' + a); return s.replace(a, function () { return b; }); }
function appJs() {
  let s = fs.readFileSync(path.join(WWW, 'app.js'), 'utf8');
  s = swap(s, 'state.reader = MP4.fileReader(state.file);\n', "state.file.nativePath = '/x.mp4'; state.reader = MP4.fileReader(state.file);\n");
  return swap(s, 'async function cutVideo(clips, suffix, keep) {', 'async function cutVideo(clips, suffix, keep) { window.__out = state; return new Promise(function () {});')
    .replace('  function redetect() {', '  window.__redo = async function (v) { Object.assign(state, v); redetect(); await state.emptyJob; window.__out = state; };\n  function redetect() {');
}
const server = http.createServer(function (req, res) {
  const u = decodeURIComponent(req.url.split('?')[0]), p = path.join(WWW, u);
  if (u === '/app.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(appJs()); }
  if (u === '/capacitor.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(''); }   // 下の差し替えを上書きしない
  if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': p.endsWith('.html') ? 'text/html' : p.endsWith('.js') ? 'text/javascript' : p.endsWith('.css') ? 'text/css' : 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
}).listen(0);
function stub(scan) {
  // 型つきの配列も元の型のまま残す
  window.__pack = function (o) { return JSON.stringify(o, function (k, v) { return ArrayBuffer.isView(v) ? { __t: v.constructor.name, a: Array.from(v) } : v; }); };
  window.__unpack = function (t) { return JSON.parse(t, function (k, v) { return v && v.__t ? new window[v.__t](v.a) : v; }); };
  const off = function () { return Promise.reject(new Error('差し替えなし')); }, none = function () { return Promise.resolve({}); };
  const ball = { addListener: function () { return Promise.resolve({ remove: function () {} }); }, cancel: none, frames: off, track: off, render: off, farServes: off,
    serves: function () { return Promise.resolve({ t: scan.t, w: scan.wrist, fps: 8, fly: scan.flights, arms: scan.arms, move: scan.move, spots: scan.spots, people: scan.people, boxes: scan.boxes, body: scan.body, joints: scan.joints }); } };
  const other = new Proxy({}, { get: function (o, k) { return k === 'then' ? undefined : k === 'addListener' ? ball.addListener : none; } });
  window.Capacitor = { getPlatform: function () { return 'ios'; }, isNativePlatform: function () { return true; }, isPluginAvailable: function () { return false; }, convertFileSrc: function (s) { return s; },
    registerPlugin: function (n) { return n === 'BallTrack' ? ball : other; }, Plugins: {} };
}
(async function () {
  const b = await chromium.launch();
  for (const id of process.argv.slice(2)) {
    const t0 = Date.now(), scan = JSON.parse(fs.readFileSync(path.join(DATA, 'scan', id + '.json'))), log = [];
    const page = await b.newPage({ viewport: { width: 390, height: 844 } });
    page.on('pageerror', function (e) { log.push('E ' + e.message); });
    page.on('console', function (m) { if (m.type() === 'warning' || m.type() === 'error') log.push(m.text().slice(0, 160)); });
    await page.addInitScript(stub, scan);
    await page.goto('http://localhost:' + server.address().port + '/index.html');
    await page.evaluate(function () { try { localStorage.clear(); } catch (e) { /* 使えなければそのまま */ } });
    await page.reload();
    await page.evaluate(function () { document.querySelector('button[data-mode="tennis"]').click(); });   // アプリでは隠れている
    // AUTO=1: ダブルスの選び忘れ。アプリが自分で見分けるかを見る
    if (PAIRS.has(id) && !process.env.AUTO) await page.evaluate(function () { const r = document.querySelector('input[name="pickSide"][value="doubles"]'); r.checked = true; r.dispatchEvent(new Event('change')); });
    const memo = path.join(DATA, 'memo', id + '.json');
    if (process.env.MEMO) await page.evaluate(function (t) { const v = window.__unpack(t); return window.__redo(v); }, fs.readFileSync(memo, 'utf8'));
    else {
      await page.setInputFiles('#file', path.join(DATA, 'v', id + '.mp4'));
      await page.evaluate(function () { document.getElementById('loadBtn').click(); });
    }
    await page.waitForFunction(function () { return window.__out || !document.getElementById('stepReview').hidden || !document.getElementById('error').hidden; }, null, { timeout: 1500000 });
    if (!process.env.MEMO) fs.writeFileSync(memo, await page.evaluate(function (keep) { const o = {}; keep.forEach(function (k) { if (window.__out) o[k] = window.__out[k]; }); return window.__pack(o); }, KEEP));
    const r = await page.evaluate(function () {
      const s = window.__out;
      if (!s) return { clips: [], error: document.getElementById('error').hidden ? null : document.getElementById('error').textContent };
      const g = function (c) { return [+c.start.toFixed(2), +c.end.toFixed(2)]; };
      return { clips: s.clips.filter(function (c) { return c.on; }).map(g), off: s.clips.filter(function (c) { return !c.on; }).map(function (c) { return g(c).concat(c.fault ? 'フォルト' : c.practice ? '練習' : c.dead ? 'プレーではない' : c.empty ? '人の動きなし' : 'その他', c.detail || ''); }), took: s.took && s.took.parts, pair: !!s.sideAuto, court: s.courtPx, low: s.courtLow, net: !!s.net, play: !!s.play,
        height: s.courtPx && window.Overlay && Overlay.cameraHeight ? Overlay.cameraHeight(s.courtPx) : null, 
        has: { extra: !!s.extra, motion: !!s.motion, far: !!(s.motion && s.motion.far), steps: s.motion && s.motion.steps ? s.motion.steps.length : 0, body: (s.body || []).length, wsp: (s.wsp || []).length, spots: (s.spots || []).length, move: (s.move || []).length, kind: s.cutKind, mode: s.mode, net: typeof RallyNet, playReason: s.playReason } };
    });
    r.log = Array.from(new Set(log)).slice(0, 12);
    fs.writeFileSync(path.join(DATA, 'out', id + '.json'), JSON.stringify(r));
    console.log(id, ((Date.now() - t0) / 1000).toFixed(0) + '秒', '区間', r.clips.length, 'コート', !!r.court, '低い', r.low, r.height && r.height.toFixed(2), 'モデル', r.net, r.error || '', r.log.join(' / ').slice(0, 300));
    await page.close();
  }
  await b.close(); server.close();
})().catch(function (e) { console.error(e); process.exit(1); });
