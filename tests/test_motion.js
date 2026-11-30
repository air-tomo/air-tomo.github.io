/*
 * 人の動きのない区間の判定（cut/motion.js）を本物のブラウザで確かめる。
 * 合成した動画: 0〜10 秒は止まった画面（チェンジコート・空のコートの代わり）、10〜20 秒は画面の下半分で人の大きさの四角が動く。
 * キーフレームは 1 秒ごと。期待: 止まった区間は「人の動きなし」、動く区間は違う、25 秒より長い区間は判断しない。
 *   node tests/test_motion.js       （ffmpeg と playwright が必要）
 */
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http');

const ROOT = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-'));
const fails = [];
function check(name, ok, msg) { console.log((ok ? '  ok   ' : '  FAIL ') + name + ': ' + msg); if (!ok) fails.push(name); }

const video = path.join(tmp, 'm.mp4');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x2c5e3f:s=640x360:r=30:d=40',
  '-f', 'lavfi', '-i', 'color=c=white:s=40x90:r=30:d=40',
  '-filter_complex', "[0][1]overlay=x='if(between(t,10,20),40+(t-10)*50,-200)':y=250",
  '-c:v', 'libx264', '-g', '30', '-keyint_min', '30', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', video]);

const server = http.createServer((req, res) => {
  const name = decodeURIComponent(req.url.split('?')[0]).slice(1);
  const p = name === 'm.mp4' ? video : name === 'page.html' ? null : path.join(ROOT, 'cut', name);
  if (p === null) { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!doctype html><script src="mp4.js"></script><script src="ball.js"></script><script src="motion.js"></script>'); }
  if (!fs.existsSync(p)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': p.endsWith('.js') ? 'text/javascript' : 'video/mp4' }); fs.createReadStream(p).pipe(res);
}).listen(0);

(async () => {
  const b = await chromium.launch();
  try {
    const page = await b.newPage();
    await page.goto(`http://localhost:${server.address().port}/page.html`);
    const r = await page.evaluate(async () => {
      if (typeof VideoDecoder === 'undefined') return { skip: 'VideoDecoder なし' };
      const blob = await (await fetch('m.mp4')).blob();
      const reader = MP4.fileReader(new File([blob], 'm.mp4', { type: 'video/mp4' }));
      const info = await MP4.parse(reader);
      const sup = await VideoDecoder.isConfigSupported(Ball.decoderConfig(info.video));
      if (!sup.supported) return { skip: 'H.264 のデコードに未対応のブラウザ' };
      return { res: await Motion.emptyClips(reader, info, [{ start: 1, end: 8 }, { start: 11, end: 19 }, { start: 0, end: 39 }]) };
    });
    if (r.skip) { console.log('  skip motion: ' + r.skip); }
    else {
      check('still clip is empty', r.res[0] === true, JSON.stringify(r.res));
      check('moving clip is not empty', r.res[1] === false, JSON.stringify(r.res));
      check('long clip is not judged', r.res[2] === null, JSON.stringify(r.res));
    }
  } finally { await b.close(); server.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
  console.log(fails.length ? 'test_motion: NG ' + fails.join(', ') : 'test_motion: OK');
  process.exit(fails.length ? 1 : 0);
})();
