// run.js <id>...: the app's point pipeline on v/<id>.mp4 + v/<id>.f32 (Play.analyze in Chromium, then the app's clip rules) -> out/<id>.json
const fs = require('fs'), path = require('path'), http = require('http');
const { chromium } = require('playwright');
const ROOT = require('path').resolve(__dirname, '../../..'), V = path.join(process.env.DATA || '/tmp/amateur', 'v'), OUT = path.join(process.env.DATA || '/tmp/amateur', 'out');
fs.mkdirSync(OUT, { recursive: true });
global.self = global;
const Detect = require(ROOT + '/cut/detect.js');
function envOf(id) {
  const b = fs.readFileSync(path.join(V, id + '.f32')); const pcm = new Float32Array(b.buffer, b.byteOffset, b.length / 4);
  const acc = Detect.createAccumulator ? Detect.createAccumulator(pcm.length / 22050) : null;
  Detect.accumulate(acc, pcm, 0, 0); return Detect.envelope(acc);
}
(async () => {
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(req.url.split('?')[0]).slice(1);
    if (name === 'page.html') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!doctype html>' + ['mp4.js', 'detect.js', 'ball.js', 'overlay.js', 'courtview.js', 'play_model.js', 'play.js'].map(f => '<script src="' + f + '"></script>').join('')); }
    const p = name.endsWith('.mp4') ? path.join(V, name) : path.join(ROOT, 'cut', name);
    if (!fs.existsSync(p)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': p.endsWith('.js') ? 'text/javascript' : 'video/mp4' }); fs.createReadStream(p).pipe(res);
  }).listen(0);
  const browser = await chromium.launch();
  for (const id of process.argv.slice(2)) {
    const t0 = Date.now(), env = envOf(id);
    const page = await browser.newPage();
    page.on('console', m => { if (m.type() === 'warning' || m.type() === 'error') console.log('  [page]', m.text().slice(0, 200)); });
    await page.goto('http://127.0.0.1:' + server.address().port + '/page.html');
    const cf = path.join(V, id + '.corners.json'), corners = fs.existsSync(cf) ? JSON.parse(fs.readFileSync(cf, 'utf8')) : null;   // 手で与えるコートの 4 隅（1920x1080）
    const r = await page.evaluate(async ({ id, env, corners }) => {
      const blob = await (await fetch(id + '.mp4')).blob();
      const reader = MP4.fileReader(blob), info = await MP4.parse(reader);
      const prep = Detect.prepare(Float32Array.from(env));
      let court = corners, low = false;
      let res = null;
      try { res = await Play.analyze({ reader, info, prep, corners, onCourt: (c, l) => { court = c; low = !!l; } }); } catch (e) { console.warn('analyze', e.message); }
      return { court, low, clips: res ? res.clips.map(c => ({ start: c.start, end: c.end, core: c.core, fault: !!c.fault })) : null, practice: res ? res.practice : null, motion: res ? res.motion : null, p: res && res.p ? Array.from(res.p, x => +(+x).toFixed(3)) : null };
    }, { id, env: Array.from(env), corners });
    await page.close();
    fs.writeFileSync(path.join(OUT, id + '.json'), JSON.stringify(r));
    console.log(id, ((Date.now() - t0) / 1000).toFixed(0) + 's', 'court', !!r.court, 'low', r.low, 'clips', r.clips ? r.clips.length : null);
  }
  await browser.close(); server.close();
})();
