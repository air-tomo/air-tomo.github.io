/*
 * アプリ（iOS / Android）のときだけ使う部分。ページ版では何もしない。
 * ブラウザの「ダウンロード」や「共有」はアプリの中では動かないので、
 * 書き出した動画をいったん端末のキャッシュに保存して、OS の共有画面（写真に保存・LINE など）を開く。
 */
(function () {
  'use strict';
  const C = window.Capacitor;
  const native = !!(C && C.isNativePlatform && C.isNativePlatform());
  document.documentElement.classList.toggle('native-app', native);
  if (!native) return;
  const Filesystem = C.registerPlugin('Filesystem'), Share = C.registerPlugin('Share');

  function toBase64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }

  // iPhone: 写真ライブラリから変換なしで受け取る（VideoPicker は ios/App/App/SceneDelegate.swift）。
  // ブラウザの選択画面は動画をブラウザ用に変換するので、長い試合だと数分待たされる
  if (C.getPlatform && C.getPlatform() === 'ios') {
    const Picker = C.registerPlugin('VideoPicker');
    const TIP_KEY = 'cut.icloudTipSeen';
    const seen = function () { try { return localStorage.getItem(TIP_KEY) === '1'; } catch (e) { return false; } };

    // 取り込みが遅い原因（iCloud からのダウンロード）と、速くする設定の案内。初回と、取り込みに時間がかかったときに出す
    function showTip(reason, then) {
      let back = document.getElementById('icloudTip');
      if (!back) {
        back = document.createElement('div');
        back.className = 'sheet-back'; back.id = 'icloudTip';
        back.innerHTML =
          '<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="icloudTipTitle">' +
          '<h2 id="icloudTipTitle">長い試合をすぐ読み込むために</h2>' +
          '<ul class="checks">' +
          '<li><b>設定 → 写真</b> →「<b>ダウンロードしてオリジナルを保持</b>」<br><span class="hint">iCloud 写真がオンのときだけ</span></li>' +
          '<li><b>設定 → カメラ → ビデオ撮影</b> →「<b>1080p/30 fps</b>」</li>' +
          '</ul>' +
          '<button type="button" class="primary" id="icloudTipOk">わかった</button>' +
          '<label class="again"><input type="checkbox" id="icloudTipSkip"> 次からは表示しない</label>' +
          '</div>';
        document.body.appendChild(back);
      }
      document.getElementById('icloudTipSkip').checked = true;
      back.hidden = false;
      document.getElementById('icloudTipOk').onclick = function () {
        if (document.getElementById('icloudTipSkip').checked) { try { localStorage.setItem(TIP_KEY, '1'); } catch (e) { /* 保存できなくてもよい */ } }
        back.hidden = true;
        if (then) then();
      };
    }

    async function pick() {
      const label = document.getElementById('fileLabel');
      const before = label.textContent;
      label.textContent = '写真ライブラリを開いています…';
      let chosenAt = 0;
      const openedAt = Date.now();
      const sub = await Picker.addListener('loading', function () { chosenAt = Date.now(); label.textContent = '動画を読み込んでいます…'; });
      // iCloud にしかない動画はダウンロードが入るので、% を出す
      const sub2 = await Picker.addListener('progress', function (e) {
        label.textContent = '動画を読み込んでいます… ' + e.percent + '%' + (e.percent < 100 ? '（iCloud の動画はダウンロードを含みます）' : '');
      });
      try {
        const r = await Picker.pick();
        if (r.cancelled) { label.textContent = before; return; }
        const f = window.MP4.urlFile(C.convertFileSrc(r.path), r.size, r.name, /\.mp4$/i.test(r.name) ? 'video/mp4' : 'video/quicktime');
        f.nativePath = r.path;   // 端末のボール追跡（BallTrack）がファイルを直接読むため
        window.CutApp.setFile(f);
        // 選んでからの時間。iOS によっては選択画面の中でダウンロードするので、開いてからの時間が長いときも出す
        const secs = chosenAt ? (Date.now() - chosenAt) / 1000 : 0, total = (Date.now() - openedAt) / 1000;
        if (secs > 15 || total > 90) {
          showTip('今の動画は取り込みに時間がかかりました' + (secs > 15 ? '（' + Math.round(secs) + ' 秒）' : '') + '。動画が iPhone に無く、iCloud からダウンロードしていたためです（解析の時間ではありません）。次から速くするには:');
        }
      } catch (err) {
        label.textContent = before;
        alert(err.message || String(err));
      } finally { sub.remove(); sub2.remove(); }
    }

    window.NativePick = function () {
      if (seen()) return pick();
      showTip('試合の動画が iPhone に無く iCloud にだけあると、選んだあと iPhone へのダウンロードを待つことになります（40 分の試合で数分かかることも）。先にこう設定しておくと、すぐ読み込めます:', pick);
    };
  }

  // シミュレーターで画面を撮るとき（.github/workflows/ios-sim.yml）だけ: キャッシュに uidemo.txt（画面の名前）があれば、
  // その画面まで自動で進める。ふだんはこのファイルが無いので何もしない
  (async function () {
    let step;
    try { step = (await Filesystem.readFile({ path: 'uidemo.txt', directory: 'CACHE', encoding: 'utf8' })).data.trim(); } catch (e) { console.log('[uidemo] none: ' + (e && e.message)); return; }
    console.log('[uidemo] step=' + step);
    const $ = (id) => document.getElementById(id);
    const until = (ok) => new Promise((res) => { const t = setInterval(() => { if (ok()) { clearInterval(t); res(); } }, 200); });
    const t0 = Date.now();
    await until(() => (window.CutApp && document.readyState === 'complete') || Date.now() - t0 > 15000);
    if (!window.CutApp) { document.body.insertAdjacentHTML('afterbegin', '<p style="background:#c00;color:#fff;padding:8px">uidemo: CutApp=' + typeof window.CutApp + ' MP4=' + typeof window.MP4 + ' ready=' + document.readyState + '</p>'); return; }
    if (step === 'guide') { $('fileLabel').click(); return; }
    if (step === 'start') return;
    const uri = (await Filesystem.getUri({ path: 'demo.mp4', directory: 'CACHE' })).uri;
    const size = (await Filesystem.stat({ path: 'demo.mp4', directory: 'CACHE' })).size;
    window.CutApp.setFile(window.MP4.urlFile(C.convertFileSrc(uri), size, 'match.mp4', 'video/mp4'));
    await new Promise((r) => setTimeout(r, 300));
    $('loadBtn').click();
    if (step === 'review') { await until(() => !$('stepDone').hidden || !$('stepReview').hidden); await new Promise((r) => setTimeout(r, 500)); if (!$('stepDone').hidden) $('fixBtn').click(); }
  })();

  // 端末のキャッシュに書き、場所を返す。大きな動画でもメモリを使いすぎないよう、4MB ずつ。同じ動画なら書き直さない
  let staged = null;
  async function stage(file, onProgress) {
    if (staged && staged.file === file) return staged.uri;
    const path = 'export/' + file.name, CH = 4 * 1024 * 1024;
    staged = null;
    try { await Filesystem.deleteFile({ path: path, directory: 'CACHE' }); } catch (e) { /* なければよい */ }
    for (let off = 0; off < file.size; off += CH) {
      const bytes = new Uint8Array(await file.slice(off, off + CH).arrayBuffer());
      const data = toBase64(bytes);
      if (off === 0) await Filesystem.writeFile({ path: path, data: data, directory: 'CACHE', recursive: true });
      else await Filesystem.appendFile({ path: path, data: data, directory: 'CACHE' });
      if (onProgress) onProgress(Math.min(1, (off + CH) / file.size));
    }
    const uri = (await Filesystem.getUri({ path: path, directory: 'CACHE' })).uri;
    staged = { file: file, uri: uri };
    return uri;
  }
  window.NativeSave = async function (file, onProgress) {
    const uri = await stage(file, onProgress);
    try { await Share.share({ title: file.name, files: [uri] }); } catch (e) { /* キャンセル */ }
    return true;
  };
  // iPhone: 共有画面を通さず、写真アプリに直接保存する（SceneDelegate.swift の saveVideo）
  if (C.getPlatform && C.getPlatform() === 'ios') {
    const Photos = C.registerPlugin('VideoPicker');
    window.NativePhotos = async function (file, onProgress) { await Photos.saveVideo({ path: await stage(file, onProgress) }); };
  }
})();
