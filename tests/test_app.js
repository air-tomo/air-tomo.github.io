/*
 * アプリ（apps/cut-app の www = cut/ の中身）を本物のブラウザで最初から最後まで動かすテスト。
 * 合成した動画（打球音のクリックで 3 つのラリー）を ffmpeg で作り、テニスを選ぶ → 撮り方ガイド → 動画を選ぶ →
 * 検出 → 書き出し まで。iOS アプリと同じ「URL で少しずつ読む」経路（MP4.urlFile）も通す。
 *   node tests/test_app.js       （ffmpeg と playwright が必要）
 */
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http');

const ROOT = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cutapp-'));
const fails = [];
function check(name, ok, msg) { console.log((ok ? '  ok   ' : '  FAIL ') + name + ': ' + msg); if (!ok) fails.push(name); }

// 60 秒の合成動画: ラリー 3 本（各 5〜6 打、2 秒間隔）を間隔をあけて置く
const rallies = [[5, 6], [24, 5], [44, 6]];
const hits = [];
rallies.forEach(([t0, n]) => { for (let i = 0; i < n; i++) hits.push(t0 + i * 2 + (i % 2 ? 0.1 : 0)); });
const click = hits.map((h) => `between(t,${h},${(h + 0.012).toFixed(3)})*sin(2*PI*1800*t)*0.9`).join('+');
const video = path.join(tmp, 'match.mp4');
// 画面の下半分で人の大きさの四角が左右に動く（cut/motion.js が「人の動きなし」と判断しないように）
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x2f6e9e:s=640x360:r=30:d=60',
  '-f', 'lavfi', '-i', 'color=c=white:s=40x90:r=30:d=60',
  '-f', 'lavfi', '-i', `aevalsrc='${click}+0.004*(random(0)-0.5)':s=44100:d=60`,
  '-filter_complex', "[0][1]overlay=x='300+250*sin(t*1.3)':y=250[v]", '-map', '[v]', '-map', '2:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-b:a', '128k', '-shortest', video]);

execFileSync('node', [path.join(ROOT, 'apps', 'cut-app', 'build.js')]);
const www = path.join(ROOT, 'apps', 'cut-app', 'www');
fs.copyFileSync(video, path.join(www, '_test_match.mp4'));

// 部分読み出し（Range）に応じる小さなサーバー（iOS アプリの読み方と同じ）
const server = http.createServer((req, res) => {
  const p = path.join(www, decodeURIComponent(req.url.split('?')[0]));
  if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  const size = fs.statSync(p).size, type = p.endsWith('.html') ? 'text/html' : p.endsWith('.js') ? 'text/javascript' : 'video/mp4';
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  if (m) { const a = +m[1], b = m[2] ? +m[2] : size - 1; res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${a}-${b}/${size}`, 'Content-Length': b - a + 1 }); fs.createReadStream(p, { start: a, end: b }).pipe(res); }
  else { res.writeHead(200, { 'Content-Type': type, 'Content-Length': size }); fs.createReadStream(p).pipe(res); }
}).listen(0);

async function run(page, pick) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://localhost:${server.address().port}/index.html`);
  await page.evaluate(() => { try { localStorage.clear(); } catch (e) {} });
  await page.reload();
  await page.click('button[data-mode="tennis"] >> nth=0');
  await pick(page);
  const asked = await page.isVisible('#kindPick');
  await page.click('#loadBtn');
  // 確認画面をはさまず、保存・共有の画面まで自動で進む
  await page.waitForSelector('#stepDone:not([hidden]), #stepReview:not([hidden]), #error:not([hidden])', { timeout: 120000 });
  const review = await page.isVisible('#stepDone');
  const done = review ? await page.getAttribute('#doneSummary', 'aria-label') : 'error: ' + await page.textContent('#error');
  const label = review ? await page.textContent('#exportBtn') : done;
  return { review, label, done, asked, errors };
}

(async () => {
  const b = await chromium.launch();
  try {
    // 1) ふつうのファイル選択（ガイドが出る → 「動画を選ぶ」）
    let page = await b.newPage({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
    let guideShown = false;
    let r = await run(page, async (p) => {
      await p.click('#fileLabel');
      guideShown = await p.isVisible('#guide');
      const [chooser] = await Promise.all([p.waitForEvent('filechooser'), p.click('#guidePick')]);
      await chooser.setFiles(video);
    });
    check('guide before picking', guideShown, guideShown ? '撮り方ガイドが出た' : '出なかった');
    const n = r.review ? +(/（(\d+) 本/.exec(r.label) || [0, 0])[1] : 0;
    check('detect (file input)', n === 3, r.label.trim());
    check('export (file input)', /^完成/.test(r.done), r.done.trim());
    check('asks what to make after picking', r.asked, r.asked ? '試合・サーブ集・ストローク集を選べる' : '出なかった');
    // 完成のあと: 最長ラリーだけの動画を作り、元のハイライトに戻れる。3 本しかないのでベスト3 は出さない
    const secs = () => page.evaluate(() => new Promise((res) => { const v = document.getElementById('outVideo'); const f = () => res(v.duration); if (v.readyState >= 1) f(); else v.onloadedmetadata = f; }));
    const full = await secs(), top3 = await page.isVisible('#moreTop3');
    await page.click('#moreLongest');
    await page.waitForFunction(() => !document.getElementById('stepDone').hidden && document.getElementById('doneTitle').textContent === '最長ラリー', null, { timeout: 60000 });
    const one = await secs();
    await page.click('#backBtn');
    const back = await secs(), t1 = await page.textContent('#doneTitle');
    check('longest rally, then back to the highlight', !top3 && one > 5 && one < full * 0.6 && Math.abs(back - full) < 0.1 && /ハイライト/.test(t1), [full, one, back].map((x) => x.toFixed(1)).join(' → ') + ' 秒・' + t1);
    // 直して作り直す
    await page.click('#fixBtn');
    await page.locator('#clips li.clip input.tick').first().uncheck();
    const again = await page.textContent('#exportBtn');
    await page.click('#exportBtn');
    await page.waitForSelector('#stepDone:not([hidden]), #error:not([hidden])', { timeout: 60000 });
    const less = await secs();
    check('fix and make again', /作り直す（2 本/.test(again) && less < full - 5, again.trim() + '・' + less.toFixed(1) + ' 秒');
    await page.click('#fixBtn'); await page.click('#allOnBtn'); await page.click('#exportBtn');
    await page.waitForSelector('#stepDone:not([hidden]), #error:not([hidden])', { timeout: 60000 });
    // 記録（試合のまとめ）・ホーム・成績・共有画像
    const hist = await page.evaluate(() => JSON.parse(localStorage.getItem('cut.history.v1') || '[]'));
    const h0 = hist[0] || {};
    check('match saved to history', hist.length === 1 && h0.points === 3 && h0.longest === 6 && (h0.shots || []).join() === '6,5,6',
      JSON.stringify({ n: hist.length, points: h0.points, longest: h0.longest, shots: h0.shots }));
    await page.click('#tabHome');
    const feed = await page.locator('#homeLatest .latest').count();
    const week = await page.textContent('#weekStats');
    check('home lists the match', feed === 1 && /試合1/.test(week), 'feed ' + feed + '・' + week.trim());
    await page.click('#homeRecords');
    const rec = await page.textContent('#recordsBody');
    check('records page', /最長ラリー\s*6 打/.test(rec), rec.replace(/\s+/g, ' ').slice(0, 60));
    await page.click('#tabHome');
    await page.click('#homeLatest button:has-text("共有画像")');
    await page.waitForSelector('#shareSheet:not([hidden])');
    const png = await page.evaluate(() => new Promise((res) => { const i = document.getElementById('shareImg'); const f = () => res([i.naturalWidth, i.naturalHeight]); if (i.complete && i.naturalWidth) f(); else i.onload = f; }));
    check('share image 9:16', png[0] === 1080 && png[1] === 1920, png.join('x'));
    check('no page errors', !r.errors.length, r.errors.join(' | ') || 'なし');
    // 保存した試合を開き直す（アプリを閉じた後と同じ: ページを読み直す）。動画を選び直すと、解析し直さずに開く
    await page.goto(`http://localhost:${server.address().port}/index.html`);
    await page.click('button[data-mode="tennis"] >> nth=0', { timeout: 2000 }).catch(() => {});
    await page.evaluate(() => document.getElementById('tabHome').click());
    await page.waitForSelector('#homeLatest .latest');
    // 写真のボタンでない所を触っても何も起きない。丸いボタン → 元の動画が無いわけ → 「同じ動画を選ぶ」で初めて動画選びが開く
    let early = 0; const onCh = () => { early++; };
    page.on('filechooser', onCh);
    await page.click('#homeLatest .latest-pic', { position: { x: 12, y: 12 } });
    await page.waitForTimeout(500);
    const still = await page.isVisible('#stepHome') && !(await page.isVisible('#reopenSheet'));
    await page.click('#homeLatest .play');
    await page.waitForSelector('#reopenSheet:not([hidden])');
    await page.waitForTimeout(300);
    check('home: only buttons open a match, no picker before asking', still && !early, still + ' / ' + early + ' 回');
    page.off('filechooser', onCh);
    const [ch2] = await Promise.all([page.waitForEvent('filechooser'), page.click('#reopenPick')]);
    await ch2.setFiles(video);
    await page.waitForSelector('#stepReview:not([hidden]), #error:not([hidden])', { timeout: 60000 });
    const lab2 = (await page.isVisible('#stepReview')) ? await page.textContent('#exportBtn') : await page.textContent('#error');
    check('reopen saved match (pick again)', /（3 本/.test(lab2), lab2.trim());
    // 抜けたポイントを手で足し、1 本外して、直した結果（修正データ）を書き出す
    await page.evaluate(() => { document.getElementById('settingsBox').open = true; document.getElementById('srcVideo').currentTime = 36; });
    await page.waitForTimeout(300);
    await page.click('#addPointBtn');
    const nAdd = await page.locator('#clips li.clip').count();
    await page.locator('#clips li.clip input.tick').first().uncheck();
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.click('#fixDataBtn')]);
    const fix = JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
    check('add point + export corrections', nAdd === 4 && fix.kind === 'tennis-replay-corrections' && fix.auto.length === 3 && fix.final.length === 4 &&
      fix.final.filter((x) => !x[2]).length === 1 && fix.hits.length >= 15 && fix.env.length > 1000,
      'clips ' + nAdd + '・auto ' + fix.auto.length + '・final ' + fix.final.length + '・hits ' + fix.hits.length + '・env ' + fix.env.length);
    await page.close();

    // シングルス / ダブルス: 選んだ方を覚え、設定の欄にも同じものが出る
    page = await b.newPage({ viewport: { width: 390, height: 844 } });
    r = await run(page, async (p) => {
      const before = await p.isVisible('#sidePick');
      await p.evaluate((size) => window.CutApp.setFile(MP4.urlFile('/_test_match.mp4', size, 'match.mp4', 'video/mp4')), fs.statSync(video).size);
      const on = () => p.evaluate(() => document.querySelector('input[name="pickSide"]:checked').value);
      const first = await on();
      await p.click('#sidePick label:has(input[value="doubles"])');
      check('singles / doubles choice', !before && first === 'singles' && await on() === 'doubles', first + ' → ' + await on());
    });
    const side = await page.evaluate(() => ({ set: document.querySelector('input[name="setSide"]:checked').value, saved: JSON.parse(localStorage.getItem('cut.settings.v2.tennis')).doubles, old: !!document.getElementById('set_doubles') }));
    check('doubles is remembered', r.review && side.set === 'doubles' && side.saved === true && !side.old && !r.errors.length, JSON.stringify(side));
    await page.close();

    // サーブ集: 選んだ切り出し方で作り、試合の記録には入れない
    page = await b.newPage({ viewport: { width: 390, height: 844 } });
    r = await run(page, async (p) => {
      await p.evaluate((size) => window.CutApp.setFile(MP4.urlFile('/_test_match.mp4', size, 'match.mp4', 'video/mp4')), fs.statSync(video).size);
      await p.click('#kindPick label:has(input[value="serves"])');
      check('button follows the choice', /サーブ集/.test(await p.textContent('#loadBtn')), await p.textContent('#loadBtn'));
    });
    const st = await page.textContent('#doneTitle'), nh = await page.evaluate(() => JSON.parse(localStorage.getItem('cut.history.v1') || '[]').length);
    check('serve collection', /サーブ集/.test(st) && /（3 本/.test(r.label) && nh === 0 && !(await page.isVisible('#moreLongest')) && !r.errors.length, st + '・' + r.label.trim() + '・記録 ' + nh + '・' + r.errors.join());
    await page.close();

    // 2) iOS アプリと同じ URL 読み（MP4.urlFile、Range で少しずつ）
    page = await b.newPage({ viewport: { width: 390, height: 844 } });
    const size = fs.statSync(video).size;
    r = await run(page, async (p) => {
      await p.evaluate((size) => window.CutApp.setFile(MP4.urlFile('/_test_match.mp4', size, 'match.mp4', 'video/mp4')), size);
    });
    const n2 = r.review ? +(/（(\d+) 本/.exec(r.label) || [0, 0])[1] : 0;
    check('detect (URL / Range, iOS path)', n2 === 3, r.label.trim());
    check('export (URL / Range, iOS path)', /^完成/.test(r.done), r.done.trim());
    // アプリ: 動画が端末に残っていれば、タップだけで開く
    await page.goto(`http://localhost:${server.address().port}/index.html`);
    await page.click('button[data-mode="tennis"] >> nth=0', { timeout: 2000 }).catch(() => {});
    await page.evaluate(() => document.getElementById('tabHome').click());
    await page.waitForSelector('#homeLatest .latest');
    await page.click('#homeLatest .play');
    await page.waitForSelector('#stepReview:not([hidden]), #error:not([hidden])', { timeout: 60000 });
    const lab3 = (await page.isVisible('#stepReview')) ? await page.textContent('#exportBtn') : await page.textContent('#error');
    check('reopen saved match (video still on device)', /（3 本/.test(lab3), lab3.trim());
  } finally {
    await b.close(); server.close();
    fs.rmSync(path.join(www, '_test_match.mp4'), { force: true }); fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log('test_app:', fails.length ? 'NG ' + fails.join(', ') : 'OK');
  process.exit(fails.length ? 1 : 0);
})();
