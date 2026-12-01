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
    window.NativePick = async function () {
      const label = document.getElementById('fileLabel');
      const before = label.textContent;
      label.textContent = '写真ライブラリを開いています…';
      const sub = await Picker.addListener('loading', function () { label.textContent = '動画を読み込んでいます…'; });
      // iCloud にしかない動画はダウンロードが入るので、% を出す
      const sub2 = await Picker.addListener('progress', function (e) {
        label.textContent = '動画を読み込んでいます… ' + e.percent + '%' + (e.percent < 100 ? '（iCloud の動画はダウンロードを含みます）' : '');
      });
      try {
        const r = await Picker.pick();
        if (r.cancelled) { label.textContent = before; return; }
        window.CutApp.setFile(window.MP4.urlFile(C.convertFileSrc(r.path), r.size, r.name, /\.mp4$/i.test(r.name) ? 'video/mp4' : 'video/quicktime'));
      } catch (err) {
        label.textContent = before;
        alert(err.message || String(err));
      } finally { sub.remove(); sub2.remove(); }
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
    if (step === 'done') { await until(() => !$('stepReview').hidden); await new Promise((r) => setTimeout(r, 500)); $('exportBtn').click(); }
  })();

  // 大きな動画でもメモリを使いすぎないよう、4MB ずつ書く
  window.NativeSave = async function (file, onProgress) {
    const path = 'export/' + file.name, CH = 4 * 1024 * 1024;
    try { await Filesystem.deleteFile({ path: path, directory: 'CACHE' }); } catch (e) { /* なければよい */ }
    for (let off = 0; off < file.size; off += CH) {
      const bytes = new Uint8Array(await file.slice(off, off + CH).arrayBuffer());
      const data = toBase64(bytes);
      if (off === 0) await Filesystem.writeFile({ path: path, data: data, directory: 'CACHE', recursive: true });
      else await Filesystem.appendFile({ path: path, data: data, directory: 'CACHE' });
      if (onProgress) onProgress(Math.min(1, (off + CH) / file.size));
    }
    const uri = (await Filesystem.getUri({ path: path, directory: 'CACHE' })).uri;
    try { await Share.share({ title: file.name, files: [uri] }); } catch (e) { /* キャンセル */ }
    return true;
  };
})();
