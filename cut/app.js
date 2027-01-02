/* 画面の操作。動画の解析と書き出しはすべて iPhone（ブラウザ）の中で行う。 */
(function () {
  'use strict';
  const $ = function (id) { return document.getElementById(id); };
  const fmt = Detect.fmt;

  const TEXT = {
    golf: { title: 'スイングを切り抜く', lead: '練習動画から打球音でスイングを見つけ、1本の動画にまとめます。', load: 'スイングを検出する' },
    tennis: { title: '動画を追加', lead: '試合も練習も、見たいところだけをつなぎます。', load: 'ハイライトを作る' },
  };
  // 切り出し方。動画を選んだ直後に決めてもらう（試合か練習かは動画だけでは分からない）
  const KINDS = {
    points: { name: 'ハイライト', load: 'ハイライトを作る', busy: 'ポイントを切り取っています' },
    serves: { name: 'サーブ集', load: 'サーブ集を作る', busy: 'サーブを集めています' },
    strokes: { name: 'ストローク集', load: 'ストローク集を作る', busy: 'ストロークを集めています' },
  };
  const SETTINGS = {
    golf: [
      { key: 'preSec', label: '打球の前', note: 'スイング開始を含める秒数', type: 'number', min: 0, max: 15, step: 0.5, unit: '秒' },
      { key: 'postSec', label: '打球の後', note: 'フォロースルーを含める秒数', type: 'number', min: 0, max: 15, step: 0.5, unit: '秒' },
      { key: 'sensitivity', label: '検出感度', note: '見逃す→上げる／誤検出→下げる', type: 'range', min: 1, max: 10, step: 1 },
      { key: 'minIntervalSec', label: '最短の打球間隔', note: 'これより近い音は同じスイング扱い', type: 'number', min: 1, max: 60, step: 1, unit: '秒' },
    ],
    tennis: [
      { key: 'preSec', label: 'サーブの前', note: 'トスからサーブを打つまでの秒数', type: 'number', min: 0, max: 15, step: 0.5, unit: '秒' },
      { key: 'postSec', label: 'ポイントの後', note: '最後の打球のあとに残す秒数', type: 'number', min: 0, max: 15, step: 0.5, unit: '秒' },
      { key: 'sensitivity', label: '検出感度', note: 'ラリーが途切れる→上げる／余計な場面が入る→下げる', type: 'range', min: 1, max: 10, step: 1 },
      { key: 'maxShotGapSec', label: 'ラリーの打球間隔', note: 'これより長く打球がなければポイント終了', type: 'number', min: 1, max: 15, step: 0.5, unit: '秒' },
      { key: 'minHits', label: '最少打球数', note: 'これ未満の打球数は物音とみなして除外', type: 'number', min: 1, max: 10, step: 1, unit: '回' },
      { key: 'keepServeOnly', label: 'サーブだけのポイントも残す', note: 'エースなど（大きな打球音のみ）', type: 'checkbox' },
      { key: 'skipServePractice', label: 'サーブ練習を外す', note: '打球 1〜2 回の区間が短い間隔で 5 回以上続いたら外す', type: 'checkbox' },
      { key: 'secondServeGapSec', label: 'セカンドサーブまで', note: 'フォルト後この秒数以内のサーブは同じポイント', type: 'number', min: 0, max: 60, step: 1, unit: '秒' },
    ],
  };
  const NUDGE = 0.5;

  const state = {
    mode: 'golf', file: null, reader: null, info: null, prep: null, keyframeSec: 0,
    settings: { golf: Object.assign({}, Detect.GOLF), tennis: Object.assign({ skipServePractice: true, doubles: false }, Detect.TENNIS) },
    clips: [], points: null, count: 0, unit: '', srcUrl: null, outUrl: null, outFile: null, wake: null, queue: null, stopAt: null,
    matchId: null, matchThumb: null, cancelled: false, screen: null,
    pickKind: 'points', cutKind: 'points', mainOut: null,   // mainOut: 最初に作った動画（ベスト3 などを作った後に戻れるように取っておく）
  };

  // ---- 端末に覚えておく設定（使えなくても動くように） ----
  function load(key) { try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; } }
  function save(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; } }
  const SETTINGS_KEY = 'cut.settings.v2.'; // 初期値を変えたときは番号を上げて、古い保存値を使わない
  ['golf', 'tennis'].forEach(function (m) { Object.assign(state.settings[m], load(SETTINGS_KEY + m) || {}); });

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  // 大きな数字の上に小さなラベル。unit は数字の後ろに小さく
  function stat(label, value, unit, hi) {
    const d = el('div', 'stat');
    d.appendChild(el('span', '', label));
    const b = el('b', hi ? 'hi' : '', value);
    if (unit) b.appendChild(el('small', '', unit));
    d.appendChild(b);
    return d;
  }
  function bars(box, shots, highlight) {
    box.innerHTML = '';
    const max = Math.max.apply(null, shots.concat([1]));
    let topDone = false;
    shots.forEach(function (s) {
      const i = el('i');
      i.style.height = Math.max(6, s / max * 100) + '%';
      if (highlight && s === max && !topDone) { i.className = 'top'; topDone = true; }
      box.appendChild(i);
    });
  }
  function minutes(sec) { return sec >= 60 ? [String(Math.round(sec / 60)), '分'] : [String(Math.round(sec)), '秒']; }

  const SCREENS = ['stepHome', 'stepRecords', 'stepFriends', 'stepSelect', 'stepProgress', 'stepReview', 'stepDone'];
  function show(id) {
    state.screen = id;
    SCREENS.forEach(function (s) { $(s).hidden = s !== id; });
    // 下のタブ（ホーム・＋・友達）は、テニスのホーム・成績・友達・完成の画面で出す
    const tabs = id === 'stepHome' || id === 'stepRecords' || id === 'stepFriends' || (id === 'stepDone' && state.mode === 'tennis');
    document.body.classList.toggle('tabs', tabs);
    $('tabHome').classList.toggle('active', id === 'stepHome' || id === 'stepRecords');
    $('tabFriends').classList.toggle('active', id === 'stepFriends');
    if (id === 'stepHome') renderHome();
    if (id === 'stepRecords') renderRecords();
    if (id !== 'stepDone') $('outVideo').pause();
    window.scrollTo(0, 0);
  }
  // テニスは「記録」が入口、ゴルフ（ページ版）は動画を選ぶ画面が入口
  function home() { show(state.mode === 'tennis' ? 'stepHome' : 'stepSelect'); }

  function setProgress(ratio, step) {
    // テニスの検出中は、裏の段階（音・映像・球・サーブ）をまとめて 0〜100% の 1 本にする。表示は 1 つの文言だけ
    if (progBand) { ratio = progBand[0] + Math.min(1, Math.max(0, ratio)) * (progBand[1] - progBand[0]); step = cutLabel(); }
    ratio = Math.max(ratio, progMax); progMax = ratio;    // 途中で戻らない
    $('bar').value = ratio * 100;
    $('ringPct').textContent = Math.floor(ratio * 100);
    if (step) $('step').textContent = step;
  }
  function cutLabel() { return KINDS[state.cutKind || 'points'].busy; }
  let progBand = null, progMax = 0;
  function band(a, b) { progBand = [a, b]; }

  function showError(message) {
    show('stepProgress');
    $('error').textContent = message;
    $('error').hidden = false;
    $('retryBtn').hidden = false;
    $('progressHint').hidden = true;
    $('cancelBtn').hidden = true;
    releaseWake();
  }

  async function keepAwake() {
    try { if (navigator.wakeLock) state.wake = await navigator.wakeLock.request('screen'); } catch (e) { /* 対応していない端末 */ }
  }
  function releaseWake() {
    if (state.wake) state.wake.release().catch(function () {});
    state.wake = null;
  }

  // ---- モード ----

  function setMode(mode) {
    state.mode = mode;
    document.body.classList.toggle('mode-tennis', mode === 'tennis');
    save('cut.mode', mode);
    $('title').textContent = TEXT[mode].title;
    $('lead').textContent = TEXT[mode].lead;
    $('loadBtn').textContent = mode === 'tennis' ? KINDS[state.pickKind].load : TEXT[mode].load;
    document.title = mode === 'tennis' ? 'Tennis Replay' : 'Golf Replay';
    document.querySelectorAll('.modes button').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-mode') === mode);
    });
    renderSettings();
    if (!state.file) setFile(null);
    if (state.prep) redetect();
  }
  document.querySelectorAll('.modes button').forEach(function (b) {
    b.addEventListener('click', function () { setMode(b.getAttribute('data-mode')); });
  });

  // ---- 1. 動画を選んで解析 ----

  function setPickKind(kind) {
    state.pickKind = kind;
    document.querySelectorAll('input[name="pickKind"]').forEach(function (r) { r.checked = r.value === kind; });
    if (state.mode === 'tennis') $('loadBtn').textContent = KINDS[kind].load;
  }
  document.querySelectorAll('input[name="pickKind"]').forEach(function (r) {
    r.addEventListener('change', function () { if (r.checked) setPickKind(r.value); });
  });

  // シングルスかダブルスか。選んだ方を覚えておき、試合の記録にも残す（IN/OUT のサイドラインに使う）
  function setDoubles(on, keep) {
    const st = state.settings.tennis;
    st.doubles = !!on;
    if (!keep) save(SETTINGS_KEY + 'tennis', st);
    document.querySelectorAll('input[name="pickSide"], input[name="setSide"]').forEach(function (r) { r.checked = (r.value === 'doubles') === st.doubles; });
  }
  document.querySelectorAll('input[name="pickSide"], input[name="setSide"]').forEach(function (r) {
    r.addEventListener('change', function () {
      if (!r.checked) return;
      setDoubles(r.value === 'doubles');
      if (r.name === 'setSide' && state.prep) { state.sideByHand = true; state.sideAuto = false; scheduleRedetect(); }
    });
  });
  setDoubles(state.settings.tennis.doubles, true);

  // 動画を選ぶ: テニスでは最初に撮り方ガイドを出す（「次からは表示しない」まで）。
  // アプリ（apps/cut-app/native.js）は NativePick で写真ライブラリから変換なしで受け取る
  function pickVideo() {
    if (window.NativePick) window.NativePick();
    else $('file').click();
  }
  function startPick() {
    if (state.mode === 'tennis' && !load('cut.guideSeen')) showGuide(true);
    else pickVideo();
  }
  function showGuide(thenPick) {
    state.guidePick = thenPick;
    $('guidePick').textContent = thenPick ? '動画を選ぶ' : 'わかった';
    $('guide').hidden = false;
  }
  function closeGuide() {
    if ($('guideSkip').checked) save('cut.guideSeen', true);
    $('guide').hidden = true;
  }
  $('fileLabel').addEventListener('click', startPick);
  $('guideLink').addEventListener('click', function () { showGuide(false); });
  $('guidePick').addEventListener('click', function () { const p = state.guidePick; closeGuide(); if (p) pickVideo(); });
  $('guideClose').addEventListener('click', closeGuide);
  $('guide').addEventListener('click', function (e) { if (e.target === $('guide')) closeGuide(); });
  // 下の「＋」: 動画を選ぶ画面に移って、そのまま選択を始める
  $('heroStart').addEventListener('click', function () { $('addBtn').click(); });
  $('heroGuide').addEventListener('click', function () { showGuide(false); });
  $('addBtn').addEventListener('click', function () { state.reopen = null; setPickKind('points'); setDoubles((load(SETTINGS_KEY + 'tennis') || {}).doubles, true); show('stepSelect'); startPick(); });
  $('tabHome').addEventListener('click', function () { show('stepHome'); });
  $('tabFriends').addEventListener('click', function () { show('stepFriends'); });
  $('homeRecords').addEventListener('click', function () { show('stepRecords'); });
  $('recordsBack').addEventListener('click', function () { show('stepHome'); });
  $('selectBack').addEventListener('click', function () { show('stepHome'); });

  $('file').addEventListener('change', function () { setFile($('file').files[0]); });
  // アプリ（apps/cut-app/native.js）が写真ライブラリから受け取った動画もここに来る
  window.CutApp = {
    setFile: function (f) {
      if (state.mode === 'tennis' && f && state.screen !== 'stepSelect') show('stepSelect');
      setFile(f);
    },
  };
  function setFile(f) {
    if (f && state.reopen) {
      const ro = state.reopen;
      if (!ro.rec.file || ro.rec.file.size === f.size) { restoreMatch(ro.x, ro.rec, f); return; }
      state.reopen = null;
      alert('別の動画のようです。この動画は新しい試合として解析します。');
    }
    state.file = f || null;
    $('fileLabel').textContent = f ? f.name + '（' + formatSize(f.size) + '）' : (state.mode === 'tennis' ? '動画を選ぶ' : 'タップして動画を選択');
    $('fileLabel').classList.toggle('selected', !!f);
    $('loadBtn').disabled = !f;
    $('kindPick').hidden = !f;
    $('sidePick').hidden = !f;
  }

  function formatSize(bytes) {
    return bytes >= 1024 * 1024 * 1024 ? (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB' : (bytes / 1024 / 1024).toFixed(1) + ' MB';
  }

  let audioCtx = null;
  function decodeAudio(bytes) {
    // 解析用に 22.05kHz に変換してデコードする
    audioCtx = audioCtx || new OfflineAudioContext(1, 1, Detect.SR);
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    return new Promise(function (resolve, reject) {
      const done = function (audio) {
        const out = new Float32Array(audio.getChannelData(0));
        for (let c = 1; c < audio.numberOfChannels; c++) {
          const ch = audio.getChannelData(c);
          for (let i = 0; i < out.length; i++) out[i] += ch[i];
        }
        if (audio.numberOfChannels > 1) for (let i = 0; i < out.length; i++) out[i] /= audio.numberOfChannels;
        resolve(out);
      };
      const p = audioCtx.decodeAudioData(buf, done, reject);
      if (p && p.catch) p.catch(reject);
    });
  }

  // 途中経過の数（見つけた打球・ポイント）。読み終わった部分だけで検出してみる。重いので間隔をあけて
  let liveNext = 0, liveGap = 2500;
  function liveCount(acc, sec) {
    const now = Date.now();
    if (now < liveNext) return;
    const t0 = now;
    try {
      const f = Math.min(acc.sum.length, Math.floor(sec / Detect.HOP_SEC));
      if (f < 200) return;
      const prep = Detect.prepare(Detect.envelope({ sum: acc.sum.subarray(0, f), count: acc.count.subarray(0, f) }));
      showLive(state.mode === 'tennis' ? Detect.tennisClips(prep, state.settings.tennis) : Detect.golfClips(prep, state.settings.golf));
    } catch (e) { /* 目安なので失敗しても続ける */ }
    const spent = Date.now() - t0;
    liveNext = Date.now() + Math.max(liveGap, spent * 8);
  }
  function showLive(r) {
    $('liveHits').textContent = r ? String(r.hitCount) : '–';
    $('livePoints').textContent = r ? String(r.count) : '–';
  }

  async function extractAudio(onProgress) {
    const a = state.info.audio;
    const acc = Detect.createAccumulator(state.info.duration);
    const cfg = a.codec === 'mp4a' ? MP4.aacConfig(a) : null;
    if (cfg) {
      // 約30秒ずつ取り出してデコードする（長い動画でもメモリを使いすぎない）
      const per = Math.max(1, Math.round(30 / a.frameSec)), overlap = 8;
      for (let i0 = 0, i1 = 0; i0 < a.count; i0 = i1) {
        if (state.cancelled) throw new Error('cancelled');
        // つなぎ編集された動画: 見せない音は飛ばし、つなぎ目をまたがずに取り出す（またぐと、そこから先の時刻がずれる）
        if (a.hidden && a.hidden[i0]) { i1 = i0 + 1; continue; }
        i1 = Math.min(a.count, i0 + per);
        if (a.hidden) for (let i = i0 + 1; i < i1; i++) if (a.hidden[i] || Math.abs(a.times[i] - a.times[i - 1] - a.durs[i - 1] / a.timescale) > 0.002) { i1 = i; break; }
        const p0 = Math.max(0, i0 - overlap), lead = a.hidden ? (i0 - p0) * a.frameSec : a.times[i0] - a.times[p0];
        const pcm = await decodeAudio(await MP4.adts(state.reader, a, cfg, p0, i1));
        Detect.accumulate(acc, pcm, Math.round((a.times[i0] - lead) * Detect.SR), Math.round(lead * Detect.SR));
        onProgress(i1 / a.count);
        if (i1 < a.count) liveCount(acc, a.times[i1 - 1]);
      }
    } else {
      if (state.file.size > 800 * 1024 * 1024) {
        throw new Error('この動画の音声形式（' + a.codec + '）は大きなファイルに対応していません。');
      }
      Detect.accumulate(acc, await decodeAudio(new Uint8Array(await state.file.arrayBuffer())), 0, 0);
      onProgress(1);
    }
    return acc;
  }

  function measureKeyframes(v) {
    if (!v.sync) return v.frameSec;
    const gaps = [];
    let last = -1;
    for (let i = 0; i < v.count && gaps.length < 200; i++) {
      if (!v.sync[i]) continue;
      if (last >= 0) gaps.push(v.times[i] - v.times[last]);
      last = i;
    }
    if (!gaps.length) return v.duration;
    gaps.sort(function (x, y) { return x - y; });
    return gaps[gaps.length >> 1];
  }

  function startProgress(step, detecting) {
    show('stepProgress');
    $('error').hidden = true;
    $('retryBtn').hidden = true;
    const live = detecting && (state.mode !== 'tennis' || (state.cutKind || 'points') === 'points');
    $('cancelBtn').hidden = !detecting;
    $('liveStats').hidden = !live;
    $('liveNote').hidden = !live;
    $('liveUnit').textContent = state.mode === 'tennis' ? 'ポイント' : 'スイング';
    $('progFile').hidden = true;   // 動画の長さは、分かってから出す
    showLive(null);
    progBand = null; progMax = 0;
    setProgress(0, step);
    keepAwake();
  }

  $('loadBtn').addEventListener('click', async function () {
    state.cancelled = false;
    state.cutKind = state.mode === 'tennis' ? state.pickKind : 'points';
    state.prep = null; state.mainOut = null;
    liveNext = Date.now() + 1500;
    startProgress(state.mode === 'tennis' ? cutLabel() : '動画を読み込んでいます', true);
    const took = state.took = { t0: Date.now(), at: Date.now(), parts: [] };
    const lap = function (name) { const n = Date.now(); took.parts.push([name, (n - took.at) / 1000]); took.at = n; };
    try {
      state.reader = MP4.fileReader(state.file);
      try {
        state.info = await MP4.parse(state.reader);
      } catch (e) {
        throw new Error('この動画は読み込めません（iPhone の MOV / MP4 に対応）。' + (e.message || ''));
      }
      if (!state.info.video) throw new Error('映像が見つかりません。');
      if (!state.info.audio) throw new Error('音声がありません。打球音で検出するため、音声付きの動画を選んでください。');
      state.keyframeSec = measureKeyframes(state.info.video);
      $('progDur').textContent = fmt(state.info.duration);
      $('progFile').hidden = false;

      const tennisVideo = state.mode === 'tennis' && window.Play;
      const audioPart = tennisVideo ? 0.5 : 0.95;
      if (tennisVideo) band(0, 0.3);
      state.courtPx = null; state.courtLow = false; state.markCourt = null; state.courtMasks = null; state.trackMemo = null; state.trackOf = null;
      state.play = null; state.motion = null; state.ballTrack = null; state.serves = null; state.wsp = null; state.fly = null; state.arms = null; state.move = null; state.spots = null; state.body = null; state.joints = null; state.people = state.boxes = null; state.sideByHand = state.sideAuto = false; state.extra = null; state.net = null; state.far = null;
      // サーブ探し（iPhone アプリ）は他の解析を待たずに進められるので、最初から裏で走らせておく
      let serveP = 0, serveShown = false;
      const serveJob = tennisVideo ? scanServes(function (r) { serveP = r; if (serveShown) setProgress(r); }) : null;
      const acc = await extractAudio(function (r) { setProgress(tennisVideo ? r : r * audioPart, '打球音を探しています'); });
      if (!tennisVideo) setProgress(audioPart + 0.01, '検出しています');
      await new Promise(function (r) { setTimeout(r, 0); });
      state.env = Detect.envelope(acc);
      state.prep = Detect.prepare(state.env);
      state.emptyCache = {};
      lap('音');
      if (tennisVideo) {
        band(0.3, 0.6);
        await analyzeVideo(function (r) { setProgress(r); }, null);
        lap('映像');
        if (state.cancelled) throw new Error('cancelled');
        band(0.6, 0.9);
        serveShown = true; setProgress(serveP);
        await serveJob;
        if (state.cancelled) throw new Error('cancelled');
        if (state.serves === null) await scanServes(function (r) { setProgress(r); });   // 同時に走らせて失敗した端末では、単独でもう一度
        if (state.cancelled) throw new Error('cancelled');
        lap('体と球の残り');
        band(0.9, 0.95);
        await ballIfNeeded(function (r) { setProgress(r); });
        if (state.cancelled) throw new Error('cancelled');
        await scanFar();
        lap('奥のサーブ');
        if (state.cancelled) throw new Error('cancelled');
        setProgress(1);
      }

      if (state.srcUrl && state.srcUrl.indexOf('blob:') === 0) URL.revokeObjectURL(state.srcUrl);
      state.srcUrl = state.file.remote ? state.file.url : URL.createObjectURL(state.file);
      $('srcVideo').src = state.srcUrl;
      state.matchId = Date.now();
      state.matchThumb = null;
      redetect();
      // テニス: 確認画面をはさまず、そのまま動画を作って保存・共有の画面へ。1 本も見つからないときだけ、設定を変えられる確認画面を出す
      if (tennisVideo) {
        band(0.95, 1);
        await state.emptyJob;      // 人の動きのない区間を外してから
        if (state.cancelled) throw new Error('cancelled');
        const on = state.clips.filter(function (c) { return c.on; });
        if (on.length) {
          lap('区間');
          const out = await cutVideo(on, '_cut');
          if (state.cancelled) throw new Error('cancelled');
          lap('書き出し');
          progBand = null; releaseWake();
          showDone(out.file, Object.assign({ main: true, count: on.length }, out.stats));
          return;
        }
        progBand = null;
      }
      releaseWake();
      show('stepReview');
    } catch (e) {
      progBand = null;
      if (useNativeBall() && NativeBall.cancel) NativeBall.cancel().catch(function () { /* 動いていなければ何もしない */ });   // 裏のサーブ探しも止める
      if (state.cancelled) { releaseWake(); show('stepSelect'); return; }
      console.error(e);
      showError(e.message || String(e));
    }
  });
  $('cancelBtn').addEventListener('click', function () { state.cancelled = true; $('step').textContent = 'キャンセルしています';
    if (useNativeBall() && NativeBall.cancel) NativeBall.cancel().catch(function () { /* 動いていなければ何もしない */ });   // iPhone 側の解析もすぐ止める（止めないと終わるまで数分待たされる）
  });

  $('retryBtn').addEventListener('click', function () { show(!state.prep ? 'stepSelect' : state.mode === 'tennis' && state.mainOut ? 'stepDone' : 'stepReview'); });

  // ---- 2. 試合の詳細（確認・調整） ----

  function renderSettings() {
    const box = $('settings');
    box.innerHTML = '';
    const st = state.settings[state.mode];
    SETTINGS[state.mode].forEach(function (def) {
      const row = el('div', 'row');
      const label = document.createElement('label');
      label.htmlFor = 'set_' + def.key;
      label.textContent = def.label + ' ';
      const val = document.createElement('b');
      if (def.type === 'range') { val.textContent = st[def.key]; label.appendChild(val); }
      label.appendChild(el('small', '', def.note));
      const input = document.createElement('input');
      input.type = def.type;
      input.id = 'set_' + def.key;
      if (def.type === 'checkbox') input.checked = !!st[def.key];
      else {
        input.min = def.min; input.max = def.max; input.step = def.step; input.value = st[def.key];
        if (def.type === 'number') input.inputMode = 'decimal';
      }
      input.addEventListener(def.type === 'number' ? 'change' : 'input', function () {
        let v;
        if (def.type === 'checkbox') v = input.checked;
        else {
          v = parseFloat(input.value);
          if (isNaN(v)) v = Detect[state.mode.toUpperCase()][def.key];
          v = Math.min(def.max, Math.max(def.min, v));
          if (def.type === 'range') val.textContent = v;
        }
        st[def.key] = v;
        save(SETTINGS_KEY + state.mode, state.sideAuto ? Object.assign({}, st, { doubles: false }) : st);   // 自動で切り替えたダブルスは、この動画だけ
        scheduleRedetect();
      });
      row.appendChild(label);
      if (def.type === 'number') {
        const wrap = document.createElement('span');
        wrap.appendChild(input);
        wrap.appendChild(document.createTextNode(' ' + def.unit));
        row.appendChild(wrap);
      } else row.appendChild(input);
      box.appendChild(row);
    });
  }

  let redetectTimer = null;
  function scheduleRedetect() {
    clearTimeout(redetectTimer);
    redetectTimer = setTimeout(redetect, 150);
  }

  // 映像も 1 秒ごとに見て、ポイントの区間を決める（cut/play.js）。うまくいかない動画は打球音だけの方法に戻る。
  // うまくいかなかった理由は確認画面に出す（コートが見つからなければ、タップで指定してやり直せる）
  async function analyzeVideo(onProgress, corners) {
    const run = async function (grab) {
      try {
        return await Play.analyze({
          reader: state.reader, info: state.info, prep: state.prep, grab: grab, corners: corners,
          onCourt: function (c, low) { state.courtPx = c; state.courtLow = !!low; },
          onProgress: onProgress, cancelled: function () { return state.cancelled; }
        });
      } catch (e) { console.warn(e); return null; }
    };
    state.play = await run(null);
    state.playVia = state.play ? 'web' : '';
    // ブラウザの部分で読めない動画（iPhone の HDR の HEVC など）は、端末から映像を受け取ってやり直す
    if (!state.play && !state.cancelled && useNativeBall()) { state.play = await run(nativeGrab); if (state.play) state.playVia = 'native'; }
    state.playReason = '';
    if (!state.play) state.playReason = state.courtPx || corners ? 'fail' : 'nocourt';
    // 撮り方がモデルの想定と大きく違うと、ポイントをほとんど見つけられない。打球音の方法の 3 割未満なら使わない
    // 映像の動き（打球音と組み合わせる）は、映像での判定を使わないときも残す
    state.motion = state.play && state.play.motion ? state.play.motion : null;
    if (state.play) {
      const audioCount = Detect.tennisClips(state.prep, state.settings.tennis).count;
      if (state.play.clips.length < 0.3 * audioCount) { console.warn('Play: too few points', state.play.clips.length, audioCount); state.play = null; state.playReason = 'few'; }
    }
    state.playNote = !state.playReason || state.courtLow ? '' :
      state.playReason === 'nocourt' ? 'コートの線が見つからず、打球音だけで切り出しました。余計な場面が混じることがあります。' :
      state.playReason === 'few' ? '映像からは判定できず、打球音だけで切り出しました。' :
      '映像を読めず、打球音だけで切り出しました。';
  }
  // 高い位置からの動画: 映像で決めた区間の最後 8 秒で球を追い（10 秒と同じ 193 / 228・6 秒だと 188 に下がる）、球が速く飛んでいた最後の時刻を覚えておく（playClips で終わりを詰める）。
  // 終わりが 4〜7 秒遅れる区間が多かった。学習に使っていない公開の試合で厳しい採点 184 → 193 / 228（tests/public/play/README.md）
  async function refineEndsByBall(onProgress) {
    if (!state.play || state.courtLow || !state.courtPx || state.mode !== 'tennis') return;
    const cs = state.play.clips.filter(function (c) { return !c.fault; });
    if (!cs.length) return;
    let det;
    try { det = await ensureBall(); } catch (e) { console.warn('ball', e); return; }
    const q = state.courtPx, width = Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]);
    const crop = Ball.cropFromCorners(state.courtPx), ends = {};
    for (let k = 0; k < cs.length; k++) {
      if (state.cancelled) return;
      const c = cs[k], w = { start: Math.max(c.start, c.end - 8), end: c.end };
      const onP = function (r) { onProgress((k + r) / cs.length, 'ポイントの終わりを球で確かめています（' + (k + 1) + ' / ' + cs.length + '）'); };
      try {
        const track = det ? await Ball.track(state.reader, state.info, w.start, w.end, det, onP, crop, BALL_EVERY, BALL_STILL) : await trackNative(w, crop, onP);
        const b = Play.ballEnd(track, width);
        if (b !== null) ends[c.end.toFixed(1)] = +b.toFixed(2);
      } catch (e) { console.warn('ballEnd', e); return; }
    }
    state.play.ballEnds = ends;
  }
  // 前後の流れを見るモデル（applyNet）が使える動画では、試合全体の球は追わない。追っても切り出しは変わらず
  // （公開の試合 11 本・187 ポイント: どちらも 182）、時間だけがかかる。使えない動画（ブラウザ版・サーブ探しに失敗した端末）だけ追う
  async function ballIfNeeded(onProgress) {
    const src = state.motion && state.motion.far && rallySrc();
    if (src && state.body && typeof RallyNet !== 'undefined' && netNow(src)) return;
    if (!await rescoreByBall(onProgress) && !state.cancelled) await refineEndsByBall(onProgress);
  }
  // 高い位置からの動画（iPhone アプリ）: 試合全体の球を追い、球の動きも入力にしたモデルで判定し直す（Play.rescoreWithBall）。
  // 学習に使っていない公開の試合で厳しい採点 180 → 207 / 228（終わりを球で詰めるだけだと 193）。球が速く飛んでいるかは、ポイント中かどうかをいちばん直接示す
  // ブラウザは試合全体の球の検出が遅すぎるので、これまでどおり区間の最後だけ球で詰める
  async function rescoreByBall(onProgress) {
    if (!state.play || state.courtLow || !state.courtPx || state.mode !== 'tennis' || !window.PlayModelBall || !useNativeBall() || !state.file.nativePath) return false;
    const q = state.courtPx, width = Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]);
    const dur = state.info.duration || 0;
    if (!(dur > 0)) return false;
    try {
      const t0 = Date.now();
      const track = await trackNative({ start: 0, end: dur }, Ball.cropFromCorners(state.courtPx), function (r) { onProgress(r, '球の動きでポイントを確かめています'); });
      if (state.cancelled) return false;
      state.ballTrack = { court: JSON.stringify(state.courtPx), track: track };   // 落下点・IN/OUT の書き出しで使い回す（追い直さない）
      const r = Play.rescoreWithBall(state.play, track, width);
      console.log('rescoreByBall ' + JSON.stringify({ sec: Math.round((Date.now() - t0) / 1000), dur: Math.round(dur), before: state.play.clips.length, after: r ? r.clips.length : null }));
      if (!r || !r.clips.length) return false;
      // ネット・サイドアウトでラリーが終わったところで区間を終える（ネットへ球を拾いに行くところを入れない）
      const court = Overlay.courtFromCorners(state.courtPx);
      if (court) r.clips = Play.endByBounces(r.clips, track, function (seg) { return Overlay.findBounces(seg, court, [], { raw: true }); }, width, { doubles: !!state.settings.tennis.doubles });
      state.play = r; state.motion = r.motion;
      return true;
    } catch (e) { console.warn('rescoreByBall', e); return false; }
  }
  // iPhone アプリ: 手前の選手のサーブと飛んでいる球を探す（ServeScan.swift）。低い位置は打球音の区間を直し（Detect.withServes）、
  // いつもの方法が合っていない動画は、サーブと球の軌跡で区間を作り直す（Detect.byNearServes）
  async function scanServes(onProgress) {
    state.serves = null; state.wsp = null; state.fly = null; state.arms = null; state.move = null; state.spots = null; state.body = null; state.joints = null; state.extra = null; state.net = null; state.far = null;
    const run = state.serveRun = {};
    if (state.mode !== 'tennis' || !useNativeBall() || !state.file.nativePath || !NativeBall.serves) return;
    const sub = await NativeBall.addListener('servesProgress', function (e) { onProgress(e.p, 'サーブを探しています'); });
    try {
      const t0 = Date.now();
      const r = await NativeBall.serves({ path: state.file.nativePath });
      if (state.serveRun !== run) return;   // 待っている間に別の動画の解析が始まった
      state.serves = r.t || [];
      if (state.took) state.took.prof = r.prof || null;
      state.body = r.body || null; state.joints = r.joints || null; state.people = r.people || null; state.boxes = r.boxes || null; state.wsp = r.w || null; state.wspFps = r.fps || 8; state.fly = r.fly || null; state.arms = r.arms || null; state.move = r.move || null; state.spots = r.spots ? r.spots.map(function (p) { return p.length === 3 ? p : null; }) : null;
      console.log('serves ' + JSON.stringify({ sec: Math.round((Date.now() - t0) / 1000), n: state.serves.length, fly: (state.fly || []).length }));
    } catch (e) { console.warn('serves', e); }
    finally { sub.remove(); }
  }
  // 低い位置: 奥の選手のサーブを、元の画質の奥のコート付近だけを見て探す（FarServeScan.swift）。手前のサーブで始まらない区間の頭だけを見る。
  // 失敗しても今までの区間のまま
  async function scanFar() {
    if (!lowCam() || !state.courtPx || !state.prep || !useNativeBall() || !NativeBall.farServes) return;
    try {
      const t0 = Date.now(), court = state.courtPx.map(function (p) { return [p[0] / 1920, p[1] / 1080]; });
      const windows = Detect.farWindows(lowClips(state.settings.tennis).clips, state.arms);
      if (!windows.length || state.cancelled) return;
      const r = await NativeBall.farServes({ path: state.file.nativePath, windows: windows, court: court, maxSec: 60 + 0.1 * state.prep.duration });
      state.far = r.far || null;
      console.log('far ' + JSON.stringify({ sec: Math.round((Date.now() - t0) / 1000), windows: windows.length, looked: r.looked, seen: r.seen, n: (state.far || []).length }));
    } catch (e) { console.warn('farServes', e); }
  }
  async function retryWithCorners() {
    const dur = state.info.duration || 60;
    startProgress('コートの線を読み取っています', false);
    let r = null;
    try { r = await readCourt([0.1, 0.25, 0.4, 0.55, 0.7, 0.85].map(function (k) { return dur * k; })); } catch (e) { console.warn(e); }
    const c = r && r.sure && !r.kept ? r.corners : await askCourt(dur * 0.4, r && r.corners, r && r.M, 'この位置で判定し直す', 'やめる');
    if (!c) { releaseWake(); show('stepReview'); return; }
    state.courtPx = c; state.courtLow = Overlay.isLow(c); state.markCourt = c; state.courtMasks = r ? r.M : null; state.trackMemo = null;
    startProgress(cutLabel(), false);
    band(0, 0.5);
    await analyzeVideo(function (r) { setProgress(r); }, c);
    band(0.5, 0.9);
    await scanServes(function (r) { setProgress(r); });
    band(0.9, 1);
    await ballIfNeeded(function (r) { setProgress(r); });
    await scanFar();
    progBand = null;
    releaseWake();
    show('stepReview');
    saveAnalysis();
    redetect();
  }

  // 地面近く（ベースラインの後ろの低い所）から撮った動画。映像のモデル（高い位置からの動画で学習）はポイントを半分ほど取りこぼし、
  // 区間も短くなるので、打球音だけで切り出し、小さな打球音でラリーの終わりを延ばす（自分たちの試合 3 本: 映像＋音 7 / 18 → 音だけ 9 / 18・取りこぼし 0）
  function lowCam() { return !!state.courtLow && state.mode === 'tennis'; }

  function redetect() {
    if (!state.prep) return;
    stopPreview();
    const st = state.settings[state.mode];
    const kind = state.mode === 'tennis' ? (state.cutKind || 'points') : '';
    // サーブ集・ストローク集も、まず試合としての切り出しを最後まで済ませ、そのポイントから集める
    const shots = kind === 'serves' || kind === 'strokes';
    if (shots) state.cutKind = 'points';
    const r = state.mode === 'tennis' ? pointClips(st) : Detect.golfClips(state.prep, st);
    document.querySelectorAll('#kindChips .chip').forEach(function (b) { b.classList.toggle('on', b.dataset.kind === (kind || 'points')); });
    state.clips = r.clips.map(function (c) { if (c.on === undefined) c.on = true; return c; });
    state.points = r.points || null;
    state.count = r.count;
    state.unit = r.unit;
    applyEmpty();
    applyPractice();
    addMissed();
    applyDead();
    cutOver();
    applyNet();
    // 「ダブルス」の選び忘れ: シングルスのままだと本物のポイントを外すことがあるので、この動画だけ切り替えてやり直す（検出の設定で戻せる）
    if (state.mode === 'tennis' && !state.settings.tennis.doubles && !state.sideByHand && !state.sideAuto &&
      Detect.nearPair(state.people, state.boxes, state.clips.filter(function (c) { return c.on && !c.fault; }), courtRel())) {
      state.sideAuto = true; state.cutKind = kind;
      setDoubles(true, true);
      return redetect();
    }
    numberClips();
    if (shots) {
      state.cutKind = kind;
      const q = shotCollection(kind, st);
      state.clips = q.clips.map(function (c) { if (c.on === undefined) c.on = true; return c; });
      state.points = q.points || null; state.count = q.count; state.unit = q.unit;
      applyEmpty();
    }
    // 自動で出した区間を覚えておく（修正データの書き出しで、手で直した結果と並べる）
    state.auto = state.clips.map(function (c) { return [+c.start.toFixed(2), +c.end.toFixed(2), c.on ? 1 : 0]; });
    renderClips();
    state.emptyJob = checkEmpty();
  }

  function pointClips(st) {
    return lowCam() ? lowClips(st) : state.play ? playClips(state.play, st) : noCourtClips() || Detect.tennisClips(state.prep, st);
  }
  // サーブ集・ストローク集。切り出したポイントをもとに集める（サーブ集は外した 1st サーブのフォルトも入れる）。
  // 腕の動きが取れていない時（ブラウザ版など）のサーブは、今までどおり打球音の間隔で探す
  function shotCollection(kind, st) {
    // 外した区間のうち、練習（サーブ練習・ラリー練習）とフォルトは使い、歩きやボール拾いは使わない
    const C = state.clips.filter(function (c) { return c.on || c.fault || c.practice; });
    if (kind === 'strokes') return Detect.tennisShots(state.prep, st, kind, C.filter(function (c) { return !c.fault; }));
    if (!state.arms || !state.arms.length) return Detect.tennisShots(state.prep, st, kind, state.play ? state.play.clips : null);
    return Detect.serveShots(C, Detect.detectHits(state.prep, 7, 0.3).times, Detect.detectHits(state.prep, 10, 0.3).times, armsNow(),
      state.courtPx ? state.courtPx.map(function (p) { return [p[0] / 1920, p[1] / 1080]; }) : null, state.prep.duration);
  }

  // 低い位置から撮った動画: 打球音の区間を、見つけたサーブで直す（始まりをサーブに合わせ、打球音の区間から漏れたポイントを足す）
  function lowClips(st) {
    const r = Detect.tennisClips(state.prep, Object.assign({}, st, { weakHits: true }));
    if (!(state.serves && state.serves.length) && !(state.fly && state.fly.length)) return r;
    const hits = Detect.detectHits(state.prep, st.sensitivity, 0.3).times;
    const weak = Detect.detectHits(state.prep, Math.min(10, st.sensitivity + 3), 0.3).times;
    let clips = Detect.withServes(r.clips, state.serves, hits, weak);
    // ボールつき・ボールを持って歩く場面を外す（手首の速さは ServeScan.swift が出す）
    if (state.wsp && Detect.dropTaps) clips = Detect.dropTaps(clips, weak, nearNow().wsp, state.wspFps || 8, 0.15);
    // 飛んでいるボールで始まりと終わりを直し、球が飛んでいない短い区間を外す（軌跡は FlyScan.c が出す）
    // コートの 4 隅は 1920×1080 の座標
    if (state.fly) clips = Detect.withFlights(clips, state.fly, state.courtPx && state.courtPx.map(function (p) { return [p[0] / 1920, p[1] / 1080]; }));
    clips = nearServeClips(clips, hits, true) || clips;
    const faults = function (list) {   // 次のサーブが同じ足の位置から: 1st サーブのフォルト。外して一覧に残す（押せば戻せる）
      list = Detect.footFaults(list, armsNow(), lowCam(), courtRel());
      if (lowCam()) list = Detect.returnFaults(list, armsNow(), nearNow().move, nearNow().spots);
      if (lowCam()) list = Detect.startsAtFarServe(list, state.far, hits, armsNow());   // 相手のサーブに始まりを合わせる
      if (lowCam()) list = Detect.startsAtMove(list, nearNow().move, armsNow(), hits);   // 構えて待っている時間を切る
      if (lowCam()) list = Detect.endsAtRhythm(list, hits, weak, armsNow());   // 静かな動画: 長いラリーが途中で切れないように
      if (lowCam() && state.courtPx) list = Detect.endsAtNet(list, nearNow().spots, state.courtPx.map(function (p) { return [p[0] / 1920, p[1] / 1080]; }), hits);   // ネットへボールを取りに行く場面を切る
      return showEnds(trimIdle(list)).map(function (c) {
        return c.fault ? Object.assign(c, { on: false, label: 'フォルト？', detail: (c.hits || 0) + ' 打（1st サーブのフォルトらしいので外しました）' }) : c;
      });
    };
    const lone = function (list) { return lowCam() ? Detect.loneServes(list, armsNow(), Detect.detectHits(state.prep, 7, 0.3).times, state.prep.duration, courtRel()) : list; };
    let rally = rallySwitch(clips);
    if (rally) {
      rally = lone(rally);
      rally = faults(rally);
      const real = rally.filter(function (c) { return !c.fault; });
      rally.forEach(function (c) { c.at = c.start; });
      real.forEach(function (c, i) { c.label = 'ポイント ' + (i + 1); c.detail = c.hits + ' 打'; });
      return Object.assign({}, r, { clips: rally, count: real.length, points: real.map(function (c) { return { hits: c.hits, parts: [{ start: c.start, end: c.end, hits: c.hits }] }; }) });
    }
    clips = lone(clips);
    clips.forEach(function (c) {
      if (!c.fromServe) return;
      c.at = c.serve; c.label = 'ポイント（サーブから）'; c.detail = c.hits + ' 打・サーブ ' + Detect.fmt(c.serve);
    });
    clips = faults(clips);
    return Object.assign({}, r, { clips: clips, count: clips.filter(function (c) { return !c.fault; }).length });
  }
  // コートの白線を見つけられなかった動画: 打球音だけに頼らず、体の動きと飛んでいる球も使う（Detect.noCourtClips）
  function noCourtClips() {
    if (state.courtPx || !state.arms || !state.fly || !state.move || typeof RallyModel === 'undefined') return null;
    let list = Detect.noCourtClips({ extra: extraNow(), fly: state.fly, arms: state.arms, move: state.move, spots: state.spots, dur: state.prep.duration,
      hits: Detect.detectHits(state.prep, 7, 0.3).times, weak: Detect.detectHits(state.prep, 10, 0.3).times }, RallyModel);
    if (!list) return null;
    list = showEnds(list);
    const real = list.filter(function (c) { return !c.fault; });
    if (!real.length) return null;
    list.forEach(function (c) {
      c.at = c.start;
      if (c.fault) Object.assign(c, { on: false, label: 'フォルト？', detail: (c.hits || 0) + ' 打（1st サーブのフォルトらしいので外しました）' });
    });
    real.forEach(function (c, i) { c.label = 'ポイント ' + (i + 1); c.detail = c.hits + ' 打'; });
    if (state.playReason === 'nocourt') state.playNote = 'コートの線が見つかりませんでした。線を合わせると、より正確になります。';
    return { clips: list, count: real.length, unit: 'ポイント', points: real.map(function (c) { return { hits: c.hits, parts: [{ start: c.start, end: c.end, hits: c.hits }] }; }) };
  }
  // いつもの方法が合っていない動画だけ、手前のサーブと球の軌跡で作り直した区間を返す（合っていれば null）
  function nearServeClips(clips, hits, audio) {
    if (!state.arms || !state.fly || !state.courtPx) return null;
    return Detect.byNearServes(clips, armsNow(), state.fly, state.courtPx.map(function (p) { return [p[0] / 1920, p[1] / 1080]; }), hits, audio);
  }
  // いつもの区間が、ラリー中かを当てるモデルとあまり重ならない動画（初めての会場・音が入っていない動画など）は、モデルの区間に切り替える
  // 高い位置の動画は、トスの前に足を動かす人のサーブも拾う
  function armsNow() {
    return lowCam() || !state.courtPx ? state.arms : Detect.longServes(state.arms, state.courtPx.map(function (p) { return [p[0] / 1920, p[1] / 1080]; }));
  }
  // 体の形と音の強さの手がかり。1 回だけ計算して、試合の記録にはこれを残す（元の体の形は大きいので残さない）
  function extraNow() {
    if (state.body && state.prep) {   // コートの位置を直したら計算し直す（記録から開いた試合は、残してある値のまま）
      const n = nearNow();
      if (!state.extra || state.extraOf !== n) { state.extra = Detect.rallyExtra(state.prep, n.body, n.wsp, state.wspFps || 8, state.prep.duration); state.extraOf = n; }
    }
    return state.extra || null;
  }
  // 手前の選手の動き・位置・体の形。低い位置では、奥の選手と取り違えたコマを除く（Detect.nearOnly）。コートの位置が変わるまで使い回す。
  // 高い位置では効果が無く、テスト専用の動画で本物のポイントを 1 つ失ったので、そのまま使う
  let nearMemo = null;
  function nearNow() {
    const k = [lowCam(), state.courtPx, state.move, state.spots, state.body, state.wsp];
    if (!nearMemo || nearMemo.k.some(function (x, i) { return x !== k[i]; })) {
      nearMemo = { k: k, v: Detect.nearOnly(k[0] && state.courtPx && state.courtPx.map(function (p) { return [p[0] / 1920, p[1] / 1080]; }),
        { move: state.move, spots: state.spots, body: state.body, wsp: state.wsp }, state.wspFps || 8) };
    }
    return nearMemo.v;
  }
  // 手前左・手前右・奥右・奥左（画面に対する割合）。コートが分からなければ null
  function courtRel() { return state.courtPx ? state.courtPx.map(function (p) { return [p[0] / 1920, p[1] / 1080]; }) : null; }
  function rallySrc() {
    if (!state.arms || !state.fly || !state.move || !state.courtPx || typeof RallyModel === 'undefined') return null;
    // 高さ 1.5 m 未満は、低い動画に合わせて学習したモデルといつものモデルの平均を使う（near）
    return { low: lowCam(), near: lowCam() && Overlay.cameraHeight(state.courtPx) < 1.5, extra: extraNow(),
      fly: state.fly, court: state.courtPx.map(function (p) { return [p[0] / 1920, p[1] / 1080]; }), arms: armsNow(), move: nearNow().move, spots: nearNow().spots, wsp: nearNow().wsp, wspFps: state.wspFps || 8, dur: state.prep.duration,
      hits: Detect.detectHits(state.prep, 7, 0.3).times, weak: Detect.detectHits(state.prep, 10, 0.3).times };
  }
  // コートの白線が見つからない動画で、前後の流れを見るモデル（applyNet）に渡す手がかり
  function plainSrc() {
    if (!state.arms || !state.fly || !state.move || !state.body) return null;
    return { extra: extraNow(), fly: state.fly, court: null, arms: state.arms, move: state.move, spots: state.spots, wsp: state.wsp, wspFps: state.wspFps || 8, dur: state.prep.duration,
      hits: Detect.detectHits(state.prep, 7, 0.3).times, weak: Detect.detectHits(state.prep, 10, 0.3).times };
  }
  function rallySwitch(clips) {
    const src = rallySrc();
    return src && Detect.rallyClips(clips, src, RallyModel);
  }
  function trimHeads(clips) {
    const src = rallySrc();
    return src ? Detect.trimHeads(clips, src, RallyModel) : clips;
  }
  function fillReturns(clips) {
    const src = rallySrc();
    return src ? Detect.fillReturns(clips, src, RallyModel) : clips;
  }
  function trimIdle(clips) {
    const src = rallySrc();
    return src ? Detect.trimIdle(clips, src, RallyModel) : clips;
  }
  // ポイントの終わりが映る前に切れないように延ばす。高さ 1.5 m 未満は球が見えにくく終わりが早めに出るので、長めに 1 秒
  function showEnds(clips) {
    const near = !!state.courtPx && Overlay.cameraHeight(state.courtPx) < 1.5;
    const sounds = Detect.detectHits(state.prep, 10, 0.3).times;
    // 相手の 1st サーブのフォルト: 次の区間でも同じ所でレシーブしている
    clips = Detect.sameSpotFaults(clips, armsNow(), nearNow().spots, state.courtPx && state.courtPx.map(function (p) { return [p[0] / 1920, p[1] / 1080]; }), nearNow().move);
    // 1st サーブのフォルトが頭に付いた区間は、2nd サーブから始める
    clips = Detect.fromSecondServe(clips, armsNow(), state.courtPx && state.courtPx.map(function (p) { return [p[0] / 1920, p[1] / 1080]; }), Detect.detectHits(state.prep, 7, 0.3).times, state.fly);
    const list = Detect.showEnds(clips, sounds, state.arms, near ? 1 : 0.5, state.prep.duration);
    // カメラの近くでボールをつく音で終える。高い位置では音が遠く、得が無かったので使わない
    const cut = state.courtPx && !lowCam() ? list : Detect.cutAtTaps(list, Detect.detectHits(state.prep, 7, 0.3).times, sounds);
    // 終わった後が長い区間を切る。高さ 1.5 m 未満は遠い打球が小さく、選手も画面の外に出て、ラリー中でも「らしさ」が下がるので使わない（正しく切れた数 86 → 83）
    const src = near ? null : rallySrc();
    const done = src ? Detect.cutTails(cut, Object.assign(src, { extra: extraNow() }), RallyModel) : cut;
    // 選手がいなくなった・音も球も無いまま続く尻尾を切る
    const quiet = Detect.endsWhenQuiet(done, { hits: Detect.detectHits(state.prep, 7, 0.3).times, weak: sounds, fly: state.fly, move: nearNow().move,
      court: state.courtPx && state.courtPx.map(function (p) { return [p[0] / 1920, p[1] / 1080]; }) });
    if (near && typeof RallyModel !== 'undefined') return Detect.cutDead(quiet, rallySrc(), RallyModel);
    // 球がもう飛んでいない後ろを切る（src は 1.5 m 未満では null）
    return src ? Detect.endsAfterBall(quiet, src, RallyModel) : quiet;
  }
  // 映像で決めた区間（cut/play.js）を一覧の形にする。打数は区間の中の打球音の数
  function playClips(pl, st) {
    const hits = Detect.detectHits(state.prep, st.sensitivity, 0.3).times, dur = state.prep.duration;
    let k = 0;
    // 地面近くから撮った動画は映像のモデル（高い位置からの動画で学習）が取りこぼすので、打球音で補う（cut/play.js withAudio）
    // 高い位置からの動画は映像の区間をそのまま使う。終わりを打球音と動きで延ばす処理（Play.extendEnds）は、
    // 学習に使っていない公開の試合 11 本（228 ポイント）で厳しい採点 184 → 170 と下がったので使わない
    // 高い位置からの動画は、終わりを球の動きで詰める（refineEndsByBall で区間の最後 8 秒の球を追ってある場合）
    const src = state.courtLow && Play.withAudio ? Play.withAudio(pl.clips, hits, Detect.tennisClips(state.prep, st).clips, dur)
      : Play.trimByBall ? Play.trimByBall(pl.clips, pl.ballEnds, 3) : pl.clips;
    const byServe = nearServeClips(src.filter(function (c) { return !c.fault; }), hits, false);
    // 切り替えないときは、取りこぼした手前のサーブだけを足す（足した所に重なる「フォルト？」の区間は置き換える）
    let list = byServe || src;
    if (!byServe && !state.courtLow && state.arms && state.fly && state.courtPx) {
      const real = Detect.addNearServes(src.filter(function (c) { return !c.fault; }), armsNow(), state.fly, state.courtPx.map(function (p) { return [p[0] / 1920, p[1] / 1080]; }));
      list = real.concat(src.filter(function (c) { return c.fault && !real.some(function (r) { return r.end > c.start && r.start < c.end; }); }))
        .sort(function (a, b) { return a.start - b.start; });
    }
    // 試合全体の球を追えた高い位置の動画（pl.ball）では切り替えない: 初めての公開試合 6 本・83 区間で 58→60 と変わらず、見逃しは 9→14 に増えた
    list = (!pl.ball && rallySwitch(list)) || trimHeads(Detect.joinShort(list));
    list = trimIdle(fillReturns(list));
    // ラリーのモデルの区間に置き換わると 1st サーブのフォルトの印が消えるので、ここでもう一度見分ける（次のサーブが同じ側から）
    if (!state.courtLow && state.courtPx) list = Detect.sideFaults(list, armsNow(), state.courtPx.map(function (p) { return [p[0] / 1920, p[1] / 1080]; }));
    list = showEnds(list);
    const clips = list.map(function (c) {
      const a = Math.max(0, c.start), b = Math.min(dur, c.end);
      const n = hits.filter(function (t) { return t >= a && t <= b; }).length;
      // ファーストサーブのフォルトだけらしい区間は外しておく（一覧には残るので戻せる）
      if (c.fault) return { start: a, end: b, at: c.core ? c.core[0] : c.serve !== undefined ? c.serve : a, hits: n, on: false, fault: true, label: 'フォルト？', detail: n + ' 打（フォルトらしいので外しました）' };
      k++;
      return {
        start: a, end: b, at: c.core ? c.core[0] : c.serve === undefined ? a : c.serve, hits: n, rally: !!c.rally,
        label: 'ポイント ' + k, detail: n + ' 打'
      };
    });
    // ファーストサーブのフォルト: 打球 1〜2 回だけの短い区間のすぐ後（開始どうし 20 秒以内）に次の区間が始まるのは、
    // フォルトのあとのセカンドサーブ。ポイントの間は 20 秒以上あくので、エースやリターンミスとは分けられる
    // （自分たちの試合 4 本・47 ポイントで、本物のポイントを外すものは 0、余計な区間 2 本が外れる）
    // 高い位置からの動画では使わない（公開の試合 11 本で、エース・リターンミスの本物のポイントを 7 本外した。228 本中 210 → 202）
    if (state.courtLow) for (let i = 0; i + 1 < clips.length; i++) {
      const c = clips[i];
      if (!c.rally && !c.fault && c.hits <= 2 && c.end - c.start < 10 && clips[i + 1].start - c.start < 10 && clips[i + 1].start - c.end >= 3) {
        Object.assign(c, { on: false, fault: true, label: 'フォルト？', detail: c.hits + ' 打（1st サーブのフォルトらしいので外しました）' });
      }
    }
    k = 0; clips.forEach(function (c) { if (!c.fault) { k++; c.label = 'ポイント ' + k; } });
    const real = clips.filter(function (c) { return !c.fault; });
    const points = real.map(function (c) { return { hits: c.hits, parts: [{ start: c.at, end: c.end, hits: c.hits }] }; });
    // 動画全体を「練習」と決めて全部外すことはしない（サーブの左右の見分けは、地面近くから撮ると当てにならず、試合が 0 本になった）
    return { clips: clips, count: real.length, unit: 'ポイント', points: points };
  }

  // サーブ練習: 打球 1〜2 回の短い区間が、短い間隔（開始どうし 30 秒以内）で 5 回以上続く（うち 4 回以上はサーブだけ）。
  // 試合のサービスゲームでエースやリターンミスが 5 本続くことはまれなので、外しておく（一覧には残るので戻せる）
  document.querySelectorAll('#kindChips .chip').forEach(function (b) {
    b.addEventListener('click', function () { state.cutKind = b.dataset.kind; redetect(); });
  });
  function applyPractice() {
    if (state.cutKind === 'serves' || state.cutKind === 'strokes') return;
    applyWarmup();
    if (state.mode !== 'tennis' || !state.settings.tennis.skipServePractice) return;
    const C = state.clips;
    let i = 0;
    while (i < C.length) {
      let j = i;
      while (j < C.length && !C[j].rally && (C[j].hits || 0) <= 2 && (j === i || C[j].start - C[j - 1].start <= 30)) j++;
      const run = C.slice(i, j);
      // サーブ練習は 7〜10 秒おきに打つ。それより間が空くのは、打球音が小さくてラリーの打球を拾えていない試合
      const gaps = run.slice(1).map(function (c, k) { return c.start - run[k].start; }).sort(function (a, b) { return a - b; });
      if (run.length >= 5 && gaps[gaps.length >> 1] <= 12 && run.filter(function (c) { return c.hits === 1; }).length >= 4) {
        run.forEach(function (c) { c.on = false; c.practice = true; });
      }
      i = Math.max(j, i + 1);
    }
  }

  // 切り出しが丸ごと逃したポイントを足す（Detect.missedPoints）。元の映像の動きが要るので、ここで一覧に入れる
  function addMissed() {
    if (state.mode !== 'tennis' || state.cutKind === 'serves' || state.cutKind === 'strokes' || !state.motion || !state.motion.far) return;
    const src = rallySrc();
    if (!src) return;
    const hits = src.hits, last = function (c) { return state.clips.filter(function (k) { return k.start <= c.start; }).pop(); };
    const more = Detect.missedPoints(state.clips, Object.assign(src, { extra: extraNow() }), state.motion, RallyModel)
      .filter(function (c) { const e = last(c), n = state.clips.filter(function (k) { return k.start > c.start; })[0]; return !(e && e.practice) && !(n && n.practice); })
      .map(function (c) { return { start: c.start, end: c.end, on: true, found: true, hits: hits.filter(function (t) { return t >= c.start && t <= c.end; }).length }; });
    if (!more.length) return;
    const byStart = function (a, b) { return a.start - b.start; };
    state.clips = state.clips.concat(more).sort(byStart);
    state.count += more.length;
    if (state.points) state.points = state.points.concat(more.map(function (c) { return { hits: c.hits, parts: [{ start: c.start, end: c.end, hits: c.hits }] }; }))
      .sort(function (a, b) { return a.parts[0].start - b.parts[0].start; });
  }

  // 足したり、つないだりした後で、ポイントの番号と打数の表示を付け直す
  function numberClips() {
    if (state.mode !== 'tennis' || state.cutKind === 'serves' || state.cutKind === 'strokes') return;
    let k = 0;
    state.clips.forEach(function (c) {
      if (c.fault) return;
      k++;
      if (!c.label || /^ポイント \d+$/.test(c.label)) c.label = 'ポイント ' + k;
      if (!c.detail || /^\d+ 打$/.test(c.detail)) c.detail = (c.hits || 0) + ' 打';
    });
  }

  // サーブの前と、ポイントが終わった後の待ち時間を切り、途中で切れたラリーを延ばす・つなぐ（Detect.trimClips）
  function cutOver() {
    if (state.mode !== 'tennis' || state.cutKind === 'serves' || state.cutKind === 'strokes' || !state.motion || !state.motion.far) return;
    const src = rallySrc(), live = state.clips.filter(function (c) { return c.on && !c.fault; });
    if (!src || !live.length) return;
    Object.assign(src, { extra: extraNow() });
    const starts = new Map(live.map(function (c) { return [c, c.start]; }));
    const gone = Detect.trimClips(live, state.clips.slice(), src, state.motion, RallyModel);
    if (!gone.length) return;
    // 前の区間につないだ分は一覧から消し、打数は前の区間に足してある
    state.clips = state.clips.filter(function (c) { return gone.indexOf(c) < 0; });
    state.count -= gone.length;
    if (state.points) gone.forEach(function (g) {
      const i = state.points.findIndex(function (p) { return p.parts[0].start === starts.get(g); });
      if (i > 0) { state.points[i - 1].hits += state.points[i].hits; state.points.splice(i, 1); }
    });
  }

  // 前後の流れを丸ごと見るモデル（cut/rally_net.js）の点。計算に数秒かかるので使い回す。記録から開いた試合は、残してある点を使う
  function netNow(src) {
    const pair = !!state.settings.tennis.doubles, n = nearNow(), k = [n, state.prep, state.motion, state.fly, state.courtPx, pair];
    if (state.body && !(state.net && state.netOf && state.netOf.every(function (x, i) { return x === k[i]; }))) {
      const h = state.courtPx ? Overlay.cameraHeight(state.courtPx) : null, all = Object.assign({}, src, { height: h, arms: state.arms, joints: state.joints });
      state.net = Detect.canNet(all, n.body, state.motion, RallyNet) ? Detect.netScores.apply(null, [all, n.body, state.prep, state.motion].concat(
        Detect.netFor(pair, RallyNet, typeof PoseNet !== 'undefined' ? PoseNet : null, typeof DoublesNet !== 'undefined' ? DoublesNet : null))) : null;
      state.netOf = k;
    }
    return state.net;
  }
  /* 切り出しの仕上げ。モデルの区間に置き換え、今までの方法だけが見つけた区間は、点が低すぎなければ残す（Detect.netMerge）。
     外した区間は一覧に残るので戻せる。テスト専用の公開試合（iPhone の値 21 本・180 ポイント）で
     正しく切れた数 161→167、丸ごと見逃し 13→8、余計な区間 20→7、割れたポイント 3→0、いらない場面は 3 割減った */
  function applyNet() {
    if (state.mode !== 'tennis' || state.cutKind === 'serves' || state.cutKind === 'strokes' || typeof RallyNet === 'undefined') return;
    // コートの白線が見つからない動画は、コートを使わない手がかりだけで見る
    const wide = !state.courtPx, src = wide ? plainSrc() : state.motion && state.motion.far && rallySrc(), P = src && netNow(src);
    if (!P) return;
    const old = state.clips, real = old.filter(function (c) { return !c.fault && !c.practice; }), live = real.filter(function (c) { return c.on; });
    const lap = function (a, b) { return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start)); };
    const most = function (list, s) { return list.reduce(function (m, c) { return lap(c, s) > (m ? lap(m, s) : 0) ? c : m; }, null); };
    const next = function (s) { return [old.filter(function (c) { return c.start <= s.start; }).pop(), old.filter(function (c) { return c.start > s.start; })[0]]; };
    const m = Detect.netMerge(live, P, state.prep.duration, wide ? [] : old.filter(function (c) { return c.fault; }), wide);
    const made = Detect.netStarts(m.spans, armsNow(), courtRel(), P).filter(function (s) {   // 練習と見分けた所には足さない
      return most(live, s) || !next(s).some(function (c) { return c && c.practice; });
    }).map(function (s) {
      const from = most(live, s), n = src.hits.filter(function (t) { return t >= s.start && t <= s.end; }).length;
      return Object.assign({}, from || { found: true }, { start: s.start, end: s.end, hits: n, on: true, detail: n + ' 打' });
    });
    // 作り直した区間で、もう一度サーブの打ち直しを見る（コートが分かっていれば横の実際の距離、分からなければ画面の割合で比べる）
    Detect.netFaults(made.concat(m.keep), armsNow(), wide || lowCam(), courtRel(), P).forEach(function (c) {
      Object.assign(c, { fault: true, on: false, label: 'フォルト？', detail: (c.hits || 0) + ' 打（1st サーブのフォルトらしいので外しました）' });
    });
    // 点と長さ、立つ側の入れ替わりから、ポイントではなさそうなものを外す（一覧には残るので戻せる）。
    // コートが分からない動画では立つ側が分からず、ダブルスでは本物まで外した（テスト専用で見逃し 11→16）ので使わない
    if (!wide && !state.settings.tennis.doubles) Detect.netUnreal(made.concat(m.keep).filter(function (c) { return !c.fault; }), P, Detect.netInputs(Object.assign({}, src, { arms: state.arms }), nearNow().body, state.prep, state.motion)).forEach(function (c) {
      c.on = false; c.dead = true;
    });
    // 手前の選手が画面の外にいるままのラリー（低いカメラだけ）
    Detect.netHidden(made.concat(m.keep), Object.assign({}, src, { height: wide ? null : Overlay.cameraHeight(state.courtPx) })).forEach(function (s) {
      if (next(s).some(function (c) { return c && c.practice; })) return;
      const n = src.hits.filter(function (t) { return t >= s.start && t <= s.end; }).length;
      made.push(Object.assign({}, most(live, s) || { found: true }, { start: s.start, end: s.end, hits: n, on: true, detail: n + ' 打' }));
    });
    // 置き換えた区間は一覧から消す。モデルが「プレーではない」とみた区間は、外して残す
    const rest = old.filter(function (c) {
      if (m.keep.indexOf(c) >= 0) return true;
      if (made.reduce(function (t, s) { return t + lap(c, s); }, 0) > (live.indexOf(c) >= 0 ? 0 : 0.5 * (c.end - c.start))) return false;
      if (live.indexOf(c) >= 0) { c.on = false; c.dead = true; }
      return true;
    });
    state.clips = rest.concat(made).sort(function (a, b) { return a.start - b.start; });
    const now = state.clips.filter(function (c) { return c.on && !c.fault; });
    state.count = now.length;
    if (state.points) state.points = now.map(function (c) { return { hits: c.hits || 0, parts: [{ start: c.start, end: c.end, hits: c.hits || 0 }] }; });
  }

  // ポイントが入っていなさそうな区間（歩き・ボール拾い・ボール出し）は外しておく（Detect.deadClips）。一覧には残るので戻せる。
  // 4 割以上が当てはまる動画は、カメラの位置などが想定と違うとみて使わない
  // 手前のコートに選手がいない区間（Detect.absentClips）も同じ扱い
  function applyDead() {
    if (state.mode !== 'tennis' || state.cutKind === 'serves' || state.cutKind === 'strokes') return;
    const src = rallySrc();
    if (!src) return;
    const drop = function (dead) {
      if (dead.filter(Boolean).length > 0.4 * state.clips.length) return;
      state.clips.forEach(function (c, i) { if (dead[i]) { c.on = false; c.dead = true; } });
    };
    drop(Detect.absentClips(state.clips, src));
    if (!state.motion || !state.motion.far) return;
    const more = Object.assign(src, { extra: extraNow(), arms: state.arms });
    drop(Detect.deadClips(state.clips, more, state.motion, RallyModel));
    drop(Detect.walkClips(state.clips, more, state.motion, RallyModel));
  }

  // 試合前のラリー練習（ウォームアップ）: 45 秒以上、休みなくつづく打ち合い（Detect.longRally）
  function applyWarmup() {
    const real = state.mode === 'tennis' ? Detect.inMatch(state.clips, armsNow(), state.spots && nearNow().spots, courtRel()) : [];
    state.clips.forEach(function (c, i) {
      if (!c.fault && !real[i] && Detect.longRally(c)) { c.on = false; c.practice = true; c.practiceKind = 'ラリー練習（ウォームアップ）'; }
    });
    // 動画の頭から続く打ち合い（サーブで始まらない）
    if (state.mode !== 'tennis' || !state.arms || !state.fly || !state.courtPx) return;
    const end = Detect.warmupEnd(state.clips, armsNow(), state.fly, state.courtPx.map(function (p) { return [p[0] / 1920, p[1] / 1080]; }), state.prep.duration);
    if (end && !state.clips.some(function (c, i) { return real[i] && c.end <= end; })) state.clips.forEach(function (c) {
      if (!c.fault && c.end <= end) { c.on = false; c.practice = true; c.practiceKind = 'ラリー練習（ウォームアップ）'; }
    });
  }

  // 人の動きのない区間（チェンジコート中・空のコート）は最初から外しておく（cut/motion.js）。外した区間も一覧に残るので、戻せる
  const clipKey = function (c) { return c.start.toFixed(2) + '-' + c.end.toFixed(2); };
  function applyEmpty() {
    const cache = state.emptyCache || {};
    state.clips.forEach(function (c) { if (cache[clipKey(c)] === true) { c.on = false; c.empty = true; } });
  }
  async function checkEmpty() {
    if (state.mode !== 'tennis' || !window.Motion || !state.info || !state.reader) return;
    state.emptyCache = state.emptyCache || {};
    const token = state.emptyToken = (state.emptyToken || 0) + 1;
    const todo = state.clips.filter(function (c) { return !(clipKey(c) in state.emptyCache); });
    if (!todo.length) return;
    let res;
    try { res = await Motion.emptyClips(state.reader, state.info, todo, null, state.playVia === 'native' || (useNativeBall() && state.playReason === 'fail') ? nativeGrab : null); } catch (e) { console.warn(e); return; }
    todo.forEach(function (c, i) { state.emptyCache[clipKey(c)] = res[i]; });
    // 区間の 4 割以上が「動きなし」になるのは、カメラの位置が想定と違う（遠すぎる・人が下半分に映らない）とき。使わない
    const judged = Object.keys(state.emptyCache).map(function (k) { return state.emptyCache[k]; }).filter(function (x) { return x !== null; });
    if (judged.length >= 5 && judged.filter(Boolean).length > 0.4 * judged.length) {
      Object.keys(state.emptyCache).forEach(function (k) { state.emptyCache[k] = null; });
      return;
    }
    if (token !== state.emptyToken) return;
    applyEmpty();
    renderClips();
  }

  // ラリーの数字。打数は打球音の数（ポイントごと）。フォルト→セカンドサーブは 2 本のサーブも数える
  function rallyStats() {
    const shots = (state.points || []).map(function (p) { return p.hits; });
    const total = shots.reduce(function (a, b) { return a + b; }, 0);
    return {
      shots: shots,
      longest: shots.length ? Math.max.apply(null, shots) : 0,
      avg: shots.length ? total / shots.length : 0,
      serveOnly: shots.filter(function (s) { return s === 1; }).length,
    };
  }

  // 試合は名前を付けず、「試合のハイライト」と日付で見せる
  const MATCH_TITLE = '試合のハイライト';
  function cutTitle() { return state.cutKind === 'serves' ? 'サーブ集' : state.cutKind === 'strokes' ? 'ストローク集' : MATCH_TITLE; }
  function matchDate(ts, withTime) {
    const d = new Date(ts);
    const p = function (x) { return (x < 10 ? '0' : '') + x; };
    return (d.getMonth() + 1) + '月' + d.getDate() + '日' + (withTime ? ' ' + d.getHours() + ':' + p(d.getMinutes()) : '');
  }

  function renderSummary() {
    const on = state.clips.filter(function (c) { return c.on; });
    const total = on.reduce(function (s, c) { return s + c.end - c.start; }, 0);
    const dur = state.info.duration;
    const tennis = state.mode === 'tennis';
    const box = $('summary');
    box.innerHTML = '';
    const cut = minutes(Math.max(0, dur - total));
    box.appendChild(stat(tennis ? 'ポイント' : 'スイング', String(state.count), '', true));
    box.appendChild(stat('ハイライト', fmt(total)));
    box.appendChild(stat('カット', cut[0], cut[1]));
    if (tennis) {
      const r = rallyStats();
      box.appendChild(stat('最長ラリー', String(r.longest), '打'));
      box.appendChild(stat('平均ラリー', r.avg.toFixed(1), '打'));
      box.appendChild(stat('サーブのみ', String(r.serveOnly)));
      bars($('rallyChart'), r.shots, true);
      $('rallyChart').setAttribute('aria-label', 'ポイントごとの打数: ' + r.shots.join('、'));
      $('matchMeta').textContent = matchDate(state.matchId) + '・元の動画 ' + fmt(dur);
      $('matchTitle').textContent = cutTitle();
    } else {
      $('matchMeta').textContent = '元の動画 ' + fmt(dur);
      $('matchTitle').textContent = '';
    }
    const pn = $('playNote');
    if (pn) {
      const note = [state.playNote, state.sideAuto && state.settings.tennis.doubles ? '手前に 2 人いたので、ダブルスとして切り出しました。違うときは「検出の設定」でシングルスに戻せます。' : ''].filter(Boolean).join('\n');
      pn.hidden = !(tennis && note); pn.textContent = note;
      if (tennis && state.playReason) {
        const b = el('button', 'chip', state.playReason === 'nocourt' ? 'コートの線を読み取り直す' : 'コートの線を確かめて判定し直す');
        b.type = 'button'; b.style.marginTop = '8px'; b.onclick = retryWithCorners;
        pn.appendChild(document.createElement('br')); pn.appendChild(b);
      }
    }
    const kn = $('keyNote');
    kn.hidden = !(state.keyframeSec > 0.6);
    kn.textContent = '画質も画角も元のまま書き出します。区間の前後は、動画の区切り（約 ' + state.keyframeSec.toFixed(1) + ' 秒ごと）に合わせて少し広がります。';
    $('exportBtn').textContent = tennis ? (state.mainOut ? 'この内容で作り直す' : KINDS[state.cutKind || 'points'].load) + '（' + on.length + ' 本）' : '書き出す（' + on.length + ' 本・' + fmt(total) + '）';
    $('exportBtn').disabled = !on.length;
    $('theadName').textContent = tennis ? 'ポイント' : 'スイング';
    if (tennis) saveMatch(total);
  }

  // ---- 記録（試合ごとの小さなまとめを端末に保存） ----
  const HISTORY_KEY = 'cut.history.v1';
  function history() { const h = load(HISTORY_KEY); return Array.isArray(h) ? h : []; }
  function currentRecord(total) {
    const r = rallyStats();
    return {
      id: state.matchId, date: state.matchId,
      points: state.count, highlight: Math.round(total), duration: Math.round(state.info.duration),
      longest: r.longest, avg: Math.round(r.avg * 10) / 10, serveOnly: r.serveOnly,
      shots: r.shots.slice(0, 300), thumb: state.matchThumb,
    };
  }
  // 試合を後から開き直せるよう、解析結果（音の包絡線など）を IndexedDB に置く。動画そのものは置かない
  function idb() {
    return new Promise(function (res, rej) {
      if (!window.indexedDB) return rej(new Error('no indexedDB'));
      const r = indexedDB.open('cut-matches', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('m'); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
  }
  async function idbPut(id, v) {
    try { const db = await idb(); db.transaction('m', 'readwrite').objectStore('m').put(v, id); } catch (e) { /* 開き直せないだけ */ }
  }
  async function idbGet(id) {
    try {
      const db = await idb();
      return await new Promise(function (res) { const q = db.transaction('m').objectStore('m').get(id); q.onsuccess = function () { res(q.result || null); }; q.onerror = function () { res(null); }; });
    } catch (e) { return null; }
  }
  // その試合の最初の 1 回はすぐ、あとは操作が落ち着いてから。アプリを離れるときは待たずに残す
  let analysisTimer = null, analysisJob = null, analysisId = null;
  function flushAnalysis() { clearTimeout(analysisTimer); const j = analysisJob; analysisJob = null; if (j) j(); }
  document.addEventListener('visibilitychange', function () { if (document.hidden) flushAnalysis(); });
  function saveAnalysis() {
    if (!state.matchId || !state.env) return;
    const id = state.matchId, f = state.file;
    clearTimeout(analysisTimer);
    analysisJob = function () {
      idbPut(id, {
        env: state.env, emptyCache: state.emptyCache || {},
        off: state.clips.filter(function (c) { return !c.on; }).map(clipKey),
        on: state.clips.filter(function (c) { return c.on; }).map(clipKey),
        file: f ? { name: f.name, size: f.size, url: f.remote ? f.url : null, type: f.type } : null,
        doubles: !!state.settings.tennis.doubles, court: state.courtPx || null, courtLow: !!state.courtLow, markCourt: state.markCourt || null, serves: state.serves || null, far: state.far || null, wsp: state.wsp || null, wspFps: state.wspFps || 8, fly: state.fly || null, arms: state.arms || null, move: state.move || null, spots: state.spots || null, extra: extraNow(), net: state.net || null,
        play: state.play ? Object.assign({}, state.play, { rescore: undefined }) : null, motion: state.motion || null,   // rescore（関数）は IndexedDB に入らない
      });
    };
    if (analysisId !== id) { analysisId = id; flushAnalysis(); } else analysisTimer = setTimeout(flushAnalysis, 400);
  }
  function saveMatch(total) {
    if (!state.matchId || !state.points) return;
    saveAnalysis();
    const rec = currentRecord(total);
    const list = history().filter(function (x) { return x.id !== rec.id; });
    list.unshift(rec);
    list.sort(function (a, b) { return b.date - a.date; });
    if (!save(HISTORY_KEY, list.slice(0, 100))) {
      // 容量が足りないときはサムネイルを古いものから外す
      list.forEach(function (x, k) { if (k > 0) x.thumb = null; });
      save(HISTORY_KEY, list.slice(0, 100));
    }
  }
  function currentTotal() {
    return state.clips.filter(function (c) { return c.on; }).reduce(function (s, c) { return s + c.end - c.start; }, 0);
  }

  function weekStart(ts) {
    const d = new Date(ts);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - (d.getDay() + 6) % 7);   // 月曜はじまり
    return d.getTime();
  }
  const WEEK_MS = 7 * 24 * 3600 * 1000;

  const COURT_SVG = '<svg viewBox="0 0 120 90" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><path d="M8 84 L112 84 L84 26 L36 26 Z M20 84 L42 26 M100 84 L78 26 M28 62 L92 62 M39 38 L81 38 M60 62 L60 38" fill="none" stroke="rgba(255,255,255,.55)" stroke-width="1"/><path d="M25 50 L95 50" stroke="#fff" stroke-width="1.6"/></svg>';
  const SHARE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 15V3M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>';
  const FEED_MAX = 5;
  let feedAll = false;
  function fillPic(box, x) {
    if (x.thumb) { const img = el('img'); img.alt = ''; img.src = x.thumb; box.appendChild(img); }
    else box.innerHTML = COURT_SVG;
  }
  // ホーム。記録があれば 直近の試合 → 今週 → ラリーの伸び → これまでの試合。なければ紹介（homeHero）
  function renderHome() {
    const list = history();
    const has = !!list.length;
    $('homeHero').hidden = has; $('homeRecords').hidden = !has;
    $('homeNow').hidden = !has; $('homeLatest').hidden = !has; $('homeLog').hidden = !has;
    $('homeLatest').innerHTML = ''; $('feed').innerHTML = '';
    const more = $('feedMore'); if (more) more.remove();
    // 見出しは、アプリを開いて最初の 1 回だけ打ち込む
    if (!heroTyped) { heroTyped = true; typeIn($(has ? 'homeTitle' : 'heroTitle')); }
    if (!has) return;
    $('homeDate').textContent = dayLabel(list[0], list);
    renderLatest(list[0]);
    renderWeek(list);
    renderTrend(list);
    const past = list.slice(1);
    $('homePast').hidden = !past.length;
    $('pastCount').textContent = past.length + ' 試合';
    (feedAll ? past : past.slice(0, FEED_MAX)).forEach(function (x) { $('feed').appendChild(matchRow(x, list)); });
    if (!feedAll && past.length > FEED_MAX) {
      const b = el('button', 'feed-more', 'すべて見る（' + past.length + ' 試合）');
      b.type = 'button'; b.id = 'feedMore';
      b.addEventListener('click', function () { feedAll = true; renderHome(); });
      $('homePast').appendChild(b);
    }
  }
  // 見出しを 1 文字ずつ打つ。文字の場所は先に取っておくので、下の物は動かない
  let heroTyped = false;
  function typeIn(h) {
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    h.setAttribute('aria-label', h.textContent);
    const chars = [];
    Array.from(h.childNodes).forEach(function (n) {
      if (n.nodeType !== 3) return;
      Array.from(n.textContent).forEach(function (c) { const i = el('i', 'wait', c); chars.push(i); h.insertBefore(i, n); });
      n.remove();
    });
    const caret = el('span', 'caret');
    h.insertBefore(caret, chars[0]);
    let k = 0;
    const next = function () {
      const c = chars[k++];
      c.className = '';
      c.after(caret);
      if (k < chars.length) setTimeout(next, /[、。]/.test(c.textContent) ? 380 : 90 + Math.random() * 60);
    };
    setTimeout(next, 350);
  }
  function renderLatest(x) {
    const card = el('div', 'latest');
    // 押せるのは丸いボタンだけ（写真のどこを触っても開くと、触っただけで動画選びが始まることがあった）
    const pic = el('div', 'latest-pic');
    fillPic(pic, x);
    const play = el('button', 'play');
    play.type = 'button';
    play.setAttribute('aria-label', matchDate(x.date) + 'の試合を開く');
    play.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15a1 1 0 0 0 1.5.9l12-7.5a1 1 0 0 0 0-1.8l-12-7.5A1 1 0 0 0 7 4.5z"/></svg>';
    pic.appendChild(play);
    play.addEventListener('click', function () { openMatch(x); });
    card.appendChild(pic);
    const st = el('div', 'stats');
    st.appendChild(stat('ポイント', String(x.points || 0)));
    st.appendChild(stat('最長ラリー', String(x.longest || 0), '打', true));
    st.appendChild(stat('平均', x.avg ? (+x.avg).toFixed(1) : '–', x.avg ? '打' : ''));
    card.appendChild(st);
    if (x.shots && x.shots.length) {
      const b = el('div', 'bars');
      bars(b, x.shots, true);
      b.setAttribute('role', 'img'); b.setAttribute('aria-label', 'ポイントごとの打数');
      card.appendChild(b);
    }
    const foot = el('div', 'latest-foot');
    foot.appendChild(el('span', '', fmt(x.duration || 0) + ' の動画を ' + fmt(x.highlight || 0) + ' に'));
    const sh = el('button', '', '共有画像');
    sh.type = 'button';
    sh.addEventListener('click', function () { openShare(x); });
    foot.appendChild(sh);
    card.appendChild(foot);
    $('homeLatest').appendChild(card);
  }
  function renderWeek(list) {
    const ws = weekStart(Date.now());
    const week = list.filter(function (x) { return x.date >= ws; });
    const sum = function (k) { return week.reduce(function (s, x) { return s + (x[k] || 0); }, 0); };
    const box = $('weekStats');
    box.innerHTML = '';
    const hl = minutes(sum('highlight'));
    box.appendChild(stat('試合', String(week.length)));
    box.appendChild(stat('ポイント', String(sum('points'))));
    box.appendChild(stat('ハイライト', hl[0], hl[1]));
    const days = $('weekDays');
    days.innerHTML = '';
    const today = (new Date().getDay() + 6) % 7;
    ['月', '火', '水', '木', '金', '土', '日'].forEach(function (l, i) {
      const played = week.some(function (x) { return (new Date(x.date).getDay() + 6) % 7 === i; });
      days.appendChild(el('div', (played ? 'on' : '') + (i === today ? ' today' : ''), l));
    });
    $('weekNote').textContent = week.length ? '' : '今週はまだ試合がありません';
  }
  // 直近 8 試合の最長ラリー（古い順）。2 試合から出す
  function renderTrend(list) {
    const L = list.slice(0, 8).reverse();
    $('homeTrend').hidden = L.length < 2;
    const box = $('trend');
    box.innerHTML = '';
    const max = Math.max.apply(null, L.map(function (x) { return x.longest || 0; }).concat([1]));
    L.forEach(function (x, k) {
      const d = el('div', k === L.length - 1 ? 'now' : '');
      d.appendChild(el('b', '', String(x.longest || 0)));
      const i = el('i'); i.style.height = Math.max(4, (x.longest || 0) / max * 78) + 'px'; d.appendChild(i);
      const dt = new Date(x.date);
      d.appendChild(el('span', '', (dt.getMonth() + 1) + '/' + dt.getDate()));
      box.appendChild(d);
    });
    box.setAttribute('aria-label', '試合ごとの最長ラリー: ' + L.map(function (x) { return matchDate(x.date) + ' ' + (x.longest || 0) + '打'; }).join('、'));
  }
  // 日付。同じ日に 2 試合あるときだけ時刻も出す
  function dayLabel(x, list) {
    const d = matchDate(x.date);
    return matchDate(x.date, list.some(function (y) { return y !== x && matchDate(y.date) === d; }));
  }
  function matchRow(x, list) {
    const li = el('li', 'match');
    const pic = el('div', 'pic'); fillPic(pic, x); li.appendChild(pic);
    const t = el('div', 't');
    t.appendChild(el('b', '', dayLabel(x, list)));
    const s = el('span', '');
    s.appendChild(el('em', '', String(x.points || 0))); s.appendChild(document.createTextNode(' ポイント・最長 '));
    s.appendChild(el('em', '', String(x.longest || 0))); s.appendChild(document.createTextNode(' 打'));
    t.appendChild(s); li.appendChild(t);
    const sh = el('button', 'share'); sh.type = 'button'; sh.innerHTML = SHARE_SVG; sh.setAttribute('aria-label', matchDate(x.date) + 'の試合の共有画像を作る');
    sh.addEventListener('click', function () { openShare(x); });
    const op = el('button', 'open', '開く'); op.type = 'button'; op.setAttribute('aria-label', matchDate(x.date) + 'の試合を開く');
    op.addEventListener('click', function () { openMatch(x); });
    li.appendChild(op);
    li.appendChild(sh);
    return li;
  }

  // 保存した試合を開く。解析結果は IndexedDB から戻すので解析し直さない。動画は端末に残っていればそのまま、
  // なければ同じ動画を選び直してもらう（大きさで同じ動画か確かめる）
  async function openMatch(x) {
    if (x.id === state.matchId && state.prep) { if (state.mainOut) showDone(state.mainOut.file, state.mainOut.stats); else show('stepReview'); return; }
    const rec = await idbGet(x.id);
    if (!rec || !rec.env) {
      alert('この試合は前のバージョンで保存したため、開けません。もう一度動画を選んで解析してください。');
      return;
    }
    if (rec.file && rec.file.url) {
      try {
        const r = await fetch(rec.file.url, { headers: { Range: 'bytes=0-0' } });
        if (r.ok) { await restoreMatch(x, rec, MP4.urlFile(rec.file.url, rec.file.size, rec.file.name, rec.file.type)); return; }
      } catch (e) { /* 残っていない */ }
    }
    // 元の動画が無い。いきなり動画選びを開かず、わけを出して、ボタンを押したときだけ選んでもらう
    $('reopenText').textContent = 'この試合の元の動画（' + fmt(x.duration || 0) + '）は、アプリの中に残っていません。同じ動画をもう一度選ぶと、解析し直さずに開けます。';
    $('reopenPick').onclick = function () {
      $('reopenSheet').hidden = true;
      state.reopen = { x: x, rec: rec };
      show('stepSelect');
      $('fileLabel').textContent = 'この試合の元の動画（' + fmt(x.duration || 0) + '）を選んでください';
      pickVideo();
    };
    $('reopenSheet').hidden = false;
  }
  $('reopenClose').addEventListener('click', function () { $('reopenSheet').hidden = true; });
  $('reopenSheet').addEventListener('click', function (e) { if (e.target === $('reopenSheet')) $('reopenSheet').hidden = true; });
  async function restoreMatch(x, rec, f) {
    state.reopen = null;
    startProgress('試合を開いています', false);
    try {
      state.file = f;
      state.reader = MP4.fileReader(f);
      state.info = await MP4.parse(state.reader);
      state.keyframeSec = measureKeyframes(state.info.video);
      state.env = rec.env;
      state.prep = Detect.prepare(rec.env);
      state.emptyCache = rec.emptyCache || {};
      state.cutKind = 'points'; state.mainOut = null;
      if (rec.doubles !== undefined) setDoubles(rec.doubles, true);
      state.courtPx = rec.court || null; state.courtLow = !!rec.courtLow; state.markCourt = rec.markCourt || null; state.courtMasks = null; state.trackMemo = null; state.trackOf = null;
      state.play = rec.play || null; state.ballTrack = null; state.serves = rec.serves || null; state.far = rec.far || null; state.wsp = rec.wsp || null; state.wspFps = rec.wspFps || 8; state.fly = rec.fly || null; state.arms = rec.arms || null; state.move = rec.move || null; state.spots = rec.spots || null; state.body = null; state.people = state.boxes = null; state.sideByHand = state.sideAuto = false; state.joints = null; state.extra = rec.extra || null; state.net = rec.net || null; state.netOf = null;
      state.motion = rec.motion || (rec.play && rec.play.motion) || null;
      if (state.srcUrl && state.srcUrl.indexOf('blob:') === 0) URL.revokeObjectURL(state.srcUrl);
      state.srcUrl = f.remote ? f.url : URL.createObjectURL(f);
      $('srcVideo').src = state.srcUrl;
      state.matchId = x.id;
      state.matchThumb = x.thumb || null;
      releaseWake();
      redetect();
      const off = {}, on = {};
      (rec.off || []).forEach(function (k) { off[k] = true; });
      (rec.on || []).forEach(function (k) { on[k] = true; });
      state.clips.forEach(function (c) { const k = clipKey(c); if (off[k]) c.on = false; else if (on[k]) c.on = true; });
      renderClips();
      show('stepReview');
    } catch (e) {
      console.error(e);
      showError('試合を開けませんでした。' + (e.message || ''));
    }
  }

  function renderRecords() {
    const list = history();
    const body = $('recordsBody');
    body.innerHTML = '';
    if (!list.length) {
      const e = el('div', 'empty');
      e.appendChild(el('b', '', '記録がたまると、ここに自己ベストが出ます'));
      e.appendChild(document.createTextNode('最長ラリー・1試合のポイント数・連続週などを、保存した試合のまとめから計算します。'));
      body.appendChild(e);
      return;
    }
    const byDate = list.slice().sort(function (a, b) { return a.date - b.date; });
    // 最長ラリー。最新の試合で更新したら大きく出す
    let best = null, prevBest = 0;
    byDate.forEach(function (x, k) {
      if (!best || x.longest > best.longest) { if (k === byDate.length - 1 && best) prevBest = best.longest; best = x; }
    });
    const latest = byDate[byDate.length - 1];
    if (best && best === latest && prevBest && latest.longest > prevBest) {
      const pb = el('div', 'pb');
      pb.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M7 6H4v2a3 3 0 0 0 3 3M17 6h3v2a3 3 0 0 1-3 3"/></svg>';
      const t = el('div');
      t.appendChild(el('small', '', '自己ベスト更新'));
      t.appendChild(el('b', '', '最長ラリー ' + latest.longest + '打'));
      t.appendChild(el('span', '', matchDate(latest.date) + '・これまでの記録は ' + prevBest + '打'));
      pb.appendChild(t);
      body.appendChild(pb);
    }

    // 連続週（毎週 1 試合以上）
    const weeks = {};
    list.forEach(function (x) { weeks[weekStart(x.date)] = true; });
    const ws = weekStart(Date.now());
    let cur = weeks[ws] ? ws : weekStart(ws - WEEK_MS / 2), streak = 0;
    while (weeks[cur]) { streak++; cur = weekStart(cur - WEEK_MS / 2); }
    let bestStreak = 0, run = 0;
    Object.keys(weeks).map(Number).sort(function (a, b) { return a - b; }).forEach(function (w, k, arr) {
      run = k && weekStart(w - WEEK_MS / 2) === arr[k - 1] ? run + 1 : 1;
      bestStreak = Math.max(bestStreak, run);
    });
    const sb = el('div', 'block');
    const sh = el('div', 'streak-head');
    sh.appendChild(el('div', 'section-title', '連続週'));
    sh.appendChild(el('span', '', '毎週1試合以上'));
    sb.appendChild(sh);
    const big = el('div', 'big', String(streak));
    big.appendChild(el('small', '', '週'));
    sb.appendChild(big);
    const grid = el('div', 'weeks');
    grid.setAttribute('aria-label', '直近 8 週の記録');
    for (let k = 7; k >= 0; k--) {
      let w = ws;
      for (let n = 0; n < k; n++) w = weekStart(w - WEEK_MS / 2);
      grid.appendChild(el('i', (weeks[w] ? 'on' : '') + (k === 0 ? ' now' : '')));
    }
    sb.appendChild(grid);
    body.appendChild(sb);

    // 自己ベスト
    const most = list.reduce(function (a, x) { return x.points > a.points ? x : a; }, list[0]);
    const hl = list.reduce(function (s, x) { return s + (x.highlight || 0); }, 0);
    const bb = el('div', 'block');
    bb.appendChild(el('div', 'section-title', '自己ベスト'));
    const rows = el('ul', 'rows');
    [['最長ラリー', best.longest + ' 打'], ['1試合のポイント数', String(most.points)], ['記録した試合', String(list.length)],
     ['ハイライトの合計', fmt(hl)]].forEach(function (r) {
      const li = el('li', '', r[0]);
      li.appendChild(el('b', '', r[1]));
      rows.appendChild(li);
    });
    bb.appendChild(rows);
    body.appendChild(bb);

    // バッジ
    const gb = el('div', 'block');
    gb.appendChild(el('div', 'section-title', 'バッジ'));
    const badges = el('div', 'badges');
    [['10', 'ラリー10打', best.longest >= 10], ['20', 'ラリー20打', best.longest >= 20], ['4', '4週連続', bestStreak >= 4],
     ['10', '10試合', list.length >= 10]].forEach(function (g) {
      const b = el('div', 'badge' + (g[2] ? ' got' : ''));
      b.appendChild(el('div', '', g[0]));
      b.appendChild(el('span', '', g[1]));
      b.setAttribute('aria-label', g[1] + (g[2] ? '（達成）' : '（未達成）'));
      badges.appendChild(b);
    });
    gb.appendChild(badges);
    body.appendChild(gb);
  }

  // ポイントのサムネイル: 見えない video でその時刻に移動して 1 コマ描く（1 つずつ順番に）
  const thumbQueue = [];
  let thumbVideo = null, thumbBusy = false;
  function queueThumb(c, img) { thumbQueue.push([c, img]); if (!thumbBusy) nextThumb(); }
  function nextThumb() {
    const job = thumbQueue.shift();
    if (!job || !state.srcUrl) { thumbBusy = false; return; }
    thumbBusy = true;
    const c = job[0], img = job[1];
    if (c.thumb) { img.src = c.thumb; return nextThumb(); }
    if (!thumbVideo || thumbVideo.dataset.src !== state.srcUrl) {
      thumbVideo = document.createElement('video');
      thumbVideo.muted = true; thumbVideo.playsInline = true; thumbVideo.preload = 'auto';
      thumbVideo.src = state.srcUrl; thumbVideo.dataset.src = state.srcUrl;
    }
    const v = thumbVideo;
    let done = false;
    const finish = function () {
      if (done) return; done = true;
      v.removeEventListener('seeked', draw);
      setTimeout(nextThumb, 0);
    };
    const draw = function () {
      try {
        const cv = document.createElement('canvas');
        cv.width = 320; cv.height = Math.round(320 * (v.videoHeight || 9) / (v.videoWidth || 16));
        cv.getContext('2d').drawImage(v, 0, 0, cv.width, cv.height);
        c.thumb = cv.toDataURL('image/jpeg', 0.7);
        img.src = c.thumb;
      } catch (e) { /* 描けなくても一覧は使える */ }
      finish();
    };
    v.addEventListener('seeked', draw);
    setTimeout(finish, 4000);
    const go = function () { try { v.currentTime = Math.min(c.end, c.start + 1.5); } catch (e) { finish(); } };
    if (v.readyState >= 1) go(); else v.addEventListener('loadedmetadata', go, { once: true });
  }

  function longestClip() {
    let best = -1, n = -1;
    state.clips.forEach(function (c, i) { if ((c.hits || 0) > n) { n = c.hits || 0; best = i; } });
    return best;
  }

  function renderClips() {
    const list = $('clips');
    list.innerHTML = '';
    const top = state.mode === 'tennis' ? longestClip() : -1;
    state.clips.forEach(function (c, i) { list.appendChild(clipItem(c, i, i === top)); });
    if (!state.clips.length) {
      const li = el('li', 'empty');
      li.textContent = state.mode === 'tennis'
        ? 'ラリーが見つかりませんでした。「検出の設定」で感度を上げるか、最少打球数を下げてください。'
        : '打球音が見つかりませんでした。「検出の設定」で感度を上げてください。';
      list.appendChild(li);
      $('settingsBox').open = true;
    }
    // 記録用のサムネイル（最長ラリーの場面）
    if (state.mode === 'tennis' && top >= 0 && !state.matchThumb) {
      const id = state.matchId;
      queueThumb(state.clips[top], { set src(v) { if (state.matchId === id && !state.matchThumb) { state.matchThumb = v; saveMatch(currentTotal()); } } });
    }
    renderSummary();
  }

  function clipItem(c, i, isLongest) {
    const li = el('li', 'clip' + (c.on ? '' : ' off') + (isLongest ? ' longest' : ''));
    li.id = 'clip' + i;

    const top = el('div', 'top');
    const main = el('button', 'rowmain');
    main.type = 'button';
    main.setAttribute('aria-label', c.label + ' を再生');
    main.appendChild(el('span', 'no', String(i + 1)));
    const what = el('span', 'what');
    what.appendChild(el('b', '', isLongest ? c.label + '・最長ラリー' : c.label));
    const detail = el('small');
    const updateDetail = function () {
      detail.textContent = (c.empty ? '人の動きなし（外しました）・' : c.dead ? 'ポイントではなさそう（外しました）・' : '') + (c.practice ? (c.practiceKind || 'サーブ練習') + '（外しました）・' : '') + (state.mode === 'tennis' && c.detail === c.hits + ' 打' ? '' : c.detail + '・') + fmt(c.start) + '〜' + fmt(c.end) +
        (c.trace ? (c.trace.track.length ? '・球筋あり' : '・球筋なし') : '') + formBadge(c);
    };
    updateDetail();
    what.appendChild(detail);
    main.appendChild(what);
    main.addEventListener('click', function () { playHighlights(i); });
    const shots = el('span', 'col-shots', c.hits != null ? String(c.hits) : '–');
    const len = el('span', 'col-len', fmt(c.end - c.start));
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.className = 'tick';
    chk.checked = c.on;
    chk.setAttribute('aria-label', c.label + ' を書き出す');
    chk.addEventListener('change', function () { c.on = chk.checked; li.classList.toggle('off', !c.on); renderSummary(); });
    top.appendChild(main);
    top.appendChild(shots);
    top.appendChild(len);
    top.appendChild(chk);

    // 開始・終了の微調整（たたんでおく）
    const adj = el('details', 'adj');
    adj.appendChild(el('summary', '', '開始・終了を調整'));
    const trim = el('div', 'trim');
    const nudge = function (label, edge, delta) {
      const b = el('button', '', label);
      b.type = 'button';
      b.addEventListener('click', function () {
        const dur = state.info.duration;
        if (edge === 'start') c.start = Math.min(c.end - NUDGE, Math.max(0, c.start + delta));
        else c.end = Math.max(c.start + NUDGE, Math.min(dur, c.end + delta));
        updateDetail();
        len.textContent = fmt(c.end - c.start);
        renderSummary();
        startPreview([i], edge === 'end' ? Math.max(c.start, c.end - 2) : null);
      });
      return b;
    };
    trim.appendChild(document.createTextNode('開始'));
    trim.appendChild(nudge('−' + NUDGE, 'start', -NUDGE));
    trim.appendChild(nudge('+' + NUDGE, 'start', NUDGE));
    trim.appendChild(el('span', 'gap'));
    trim.appendChild(document.createTextNode('終了'));
    trim.appendChild(nudge('−' + NUDGE, 'end', -NUDGE));
    trim.appendChild(nudge('+' + NUDGE, 'end', NUDGE));
    // 試合前の練習（サーブ練習など）をまとめて外す
    if (i > 0) {
      const before = el('button', 'before', 'これより前をすべて外す');
      before.type = 'button';
      before.addEventListener('click', function () {
        state.clips.forEach(function (x, k) { if (k < i) x.on = false; });
        renderClips();
        const e = $('clip' + i);
        if (e) e.scrollIntoView({ block: 'center' });
      });
      trim.appendChild(before);
    }
    adj.appendChild(trim);

    li.appendChild(top);
    li.appendChild(adj);
    return li;
  }

  // 元の動画で区間を再生する。複数渡すと続けて再生する（書き出し後のイメージ確認）
  function startPreview(indices, from) {
    stopPreview();
    if (!indices.length) return;
    state.queue = indices.slice();
    playNext(from);
  }
  function playNext(from) {
    const video = $('srcVideo');
    document.querySelectorAll('.clip.playing').forEach(function (e) { e.classList.remove('playing'); });
    if (!state.queue || !state.queue.length) { stopPreview(); return; }
    const i = state.queue.shift();
    const c = state.clips[i];
    state.stopAt = c.end;
    state.current = i;
    const e = $('clip' + i);
    if (e) { e.classList.add('playing'); if (state.queue.length || from == null) e.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
    updateHlBar();
    $('nowPlaying').textContent = c.label + (c.hits != null && state.mode === 'tennis' ? '・' + c.hits + '打' : '');
    video.currentTime = from != null ? from : c.start;
    const p = video.play();
    // 自動再生が音ありで止められたら、消音で流す（画面をタップすれば音が出る）
    if (p && p.catch) p.catch(function () { video.muted = true; const q = video.play(); if (q && q.catch) q.catch(function () {}); });
  }
  function stopPreview() {
    state.queue = null;
    state.stopAt = null;
    state.current = null;
    if ($('hlBar')) $('hlBar').hidden = true;
    if ($('mapCanvas')) $('mapCanvas').hidden = true;
    $('nowPlaying').textContent = '';
    document.querySelectorAll('.clip.playing').forEach(function (e) { e.classList.remove('playing'); });
  }
  // 一覧で再生中: 落下点を出した区間なら、右上にコートの図（いまの時刻までの落下点）
  function drawPreviewMap() {
    const cv = $('mapCanvas'), c = state.current != null ? state.clips[state.current] : null;
    const on = !!(c && c.bounces && c.bounces.length && Overlay.drawMap);
    cv.hidden = !on;
    if (!on) return;
    const g = cv.getContext('2d'); g.clearRect(0, 0, cv.width, cv.height);
    Overlay.drawMap(g, c.bounces, $('srcVideo').currentTime, 0, 0, 1);
  }
  $('srcVideo').addEventListener('timeupdate', drawPreviewMap);
  $('srcVideo').addEventListener('timeupdate', function () {
    const video = $('srcVideo');
    if (state.stopAt == null || video.currentTime < state.stopAt) return;
    if (state.queue && state.queue.length) playNext();
    else { video.pause(); stopPreview(); }
  });

  // ハイライト: 選んだポイントを続けて流す。from を渡すと、そのポイントから（選んでいなくても）流す
  function playHighlights(from) {
    const idx = [];
    state.clips.forEach(function (c, i) { if ((c.on || i === from) && (from == null || i >= from)) idx.push(i); });
    if (!idx.length) return;
    startPreview(idx);
  }
  $('playAllBtn').addEventListener('click', function () { playHighlights(); });
  $('playAllBtnTop').addEventListener('click', function () { playHighlights(); });
  // 再生中のポイント: 前・次・このポイントを入れる/外す
  $('hlPrev').addEventListener('click', function () {
    const cur = state.current; if (cur == null) return;
    const prev = []; state.clips.forEach(function (c, i) { if (c.on && i < cur) prev.push(i); });
    playHighlights(prev.length ? prev[prev.length - 1] : cur);
  });
  $('hlNext').addEventListener('click', function () {
    const cur = state.current; if (cur == null) return;
    const next = []; state.clips.forEach(function (c, i) { if (c.on && i > cur) next.push(i); });
    if (next.length) playHighlights(next[0]); else { $('srcVideo').pause(); stopPreview(); }
  });
  $('hlToggle').addEventListener('click', function () {
    const cur = state.current; if (cur == null) return;
    const c = state.clips[cur]; c.on = !c.on;
    const e = $('clip' + cur);
    if (e) { e.classList.toggle('off', !c.on); const t = e.querySelector('.tick'); if (t) t.checked = c.on; }
    renderSummary(); updateHlBar();
  });
  function updateHlBar() {
    const cur = state.current, bar = $('hlBar');
    bar.hidden = cur == null || state.mode !== 'tennis';
    if (cur == null) return;
    const on = state.clips.filter(function (c) { return c.on; }).length;
    const pos = state.clips.slice(0, cur + 1).filter(function (c) { return c.on; }).length;
    const c = state.clips[cur];
    $('hlPos').textContent = (c.on ? pos + ' / ' + on : '外したポイント') + '・' + c.label + (c.hits != null ? '・' + c.hits + '打' : '');
    $('hlToggle').textContent = c.on ? 'このポイントを外す' : 'このポイントを入れる';
    $('hlToggle').classList.toggle('on', !c.on);
  }
  function selectAll(v) { state.clips.forEach(function (c) { c.on = v; }); renderClips(); }
  $('allOnBtn').addEventListener('click', function () { selectAll(true); });
  $('allOnBtn2').addEventListener('click', function () { selectAll(true); });
  $('allOffBtn').addEventListener('click', function () { selectAll(false); });
  $('reviewBack').addEventListener('click', function () {
    stopPreview(); $('srcVideo').pause();
    if (state.mode === 'tennis' && state.mainOut) show('stepDone'); else home();
  });

  // ---- 3. 書き出し ----

  function outputName(suffix) {
    const base = state.file.name.replace(/\.[^.]+$/, '');
    const ftyp = state.info.ftyp;
    const quicktime = !ftyp || String.fromCharCode(ftyp[8], ftyp[9], ftyp[10], ftyp[11]) === 'qt  ';
    return { name: base + (suffix || '_cut') + (quicktime ? '.mov' : '.mp4'), type: quicktime ? 'video/quicktime' : 'video/mp4' };
  }

  function exportInWorker(segments, name, keep) {
    return new Promise(function (resolve, reject) {
      const worker = new Worker('worker.js');
      worker.onmessage = function (e) {
        const m = e.data;
        if (m.type === 'progress') setProgress(m.progress, '書き出しています');
        else if (m.type === 'done') { worker.terminate(); resolve(m); }
        else if (m.type === 'no-storage') { worker.terminate(); resolve(null); }
        else if (m.type === 'error') { worker.terminate(); reject(new Error(m.message)); }
      };
      worker.onerror = function (e) { worker.terminate(); reject(new Error(e.message || '書き出しに失敗しました')); };
      worker.postMessage({ file: state.file.remote ? state.file.toMessage() : state.file, segments: segments, name: name, keep: !!keep });
    });
  }

  // 保存領域が使えない場合（プライベートブラウズなど）はメモリ上で作る。短い動画向け
  async function exportInMemory(segments) {
    const parts = [], starts = [];
    let pos = 0;
    const writer = {
      get position() { return pos; },
      write: async function (u8) { parts.push(u8); starts.push(pos); pos += u8.byteLength; },
      patch: async function (at, u8) {
        for (let k = 0; k < parts.length; k++) {
          if (at >= starts[k] && at + u8.length <= starts[k] + parts[k].length) { parts[k].set(u8, at - starts[k]); return; }
        }
      },
    };
    const stats = await MP4.mux(state.reader, state.info, segments, writer, function (p) { setProgress(p, '書き出しています'); });
    return { parts: parts, stats: stats };
  }

  // 選んだ区間をつないだ動画を作る（再エンコードなし）。keep: 前に作った動画を残す
  async function cutVideo(clips, suffix, keep) {
    const segments = clips.map(function (c) { return [c.start, c.end]; }), out = outputName(suffix);
    let result = await exportInWorker(segments, out.name, keep);
    if (result) return { file: new File([result.file], out.name, { type: out.type }), stats: result.stats };
    result = await exportInMemory(segments);
    return { file: new File(result.parts, out.name, { type: out.type }), stats: result.stats };
  }
  async function makeCut(clips, suffix, opt) {
    stopPreview();
    $('srcVideo').pause();
    if (!clips.length) return;
    startProgress('書き出しています', false);
    try {
      const out = await cutVideo(clips, suffix, !opt.main);
      releaseWake();
      showDone(out.file, Object.assign({ count: clips.length }, opt, out.stats));
    } catch (e) {
      console.error(e);
      showError('書き出しに失敗しました: ' + (e.message || e));
    }
  }
  function onClips() { return state.clips.filter(function (c) { return c.on; }); }
  $('exportBtn').addEventListener('click', function () { makeCut(onClips(), '_cut', { main: true }); });
  // 完成したあとに作れるもの: ベスト3・最長ラリー（打数の多い順。動画の中では試合の順に並べる）
  function topClips(n) {
    return onClips().sort(function (a, b) { return (b.hits || 0) - (a.hits || 0) || (b.end - b.start) - (a.end - a.start); })
      .slice(0, n).sort(function (a, b) { return a.start - b.start; });
  }
  $('moreTop3').addEventListener('click', function () { makeCut(topClips(3), '_best3', { title: 'ベスト3ラリー' }); });
  $('moreLongest').addEventListener('click', function () { makeCut(topClips(1), '_longest', { title: '最長ラリー' }); });
  function renderMore() {
    const on = onClips(), points = (state.cutKind || 'points') === 'points', top = topClips(1)[0];
    $('moreTop3').hidden = !points || on.length < 4;
    $('moreLongest').hidden = !points || on.length < 2;
    $('moreLongestNote').textContent = top && top.hits ? top.hits + ' 打' : '';
    $('trackPick').hidden = !points;
    $('trackAllLabel').textContent = points ? 'すべて（' + on.length + ' 本・時間がかかります）' : '';
  }

  // ---- 球の軌道・落下点・IN/OUT つき（β、cut/overlay.js） ----
  const IN_APP = document.documentElement.classList.contains('native-app');
  const ORT_BASE = IN_APP ? new URL('vendor/', location.href).href : 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/';
  const MUXER_URL = IN_APP ? 'vendor/mp4-muxer.js' : 'https://cdn.jsdelivr.net/npm/mp4-muxer@5.2.2/build/mp4-muxer.js';
  const MODEL_URL = IN_APP ? 'model_fp16.onnx' : 'bench/model_fp16.onnx';
  function loadScript(src) {
    return new Promise(function (res, rej) {
      const sc = document.createElement('script'); sc.src = src; sc.onload = res;
      sc.onerror = function () { rej(new Error('読み込めませんでした: ' + src)); };
      document.head.appendChild(sc);
    });
  }
  let ballDetector = null;
  // iPhone アプリ: ボール検出は端末の Core ML で動かす（apps/cut-app/ios/App/App/BallTracker.swift）。
  // ブラウザ用（ONNX Runtime Web の WebAssembly）は iPhone では 1 フレームに数秒・メモリ 1.5 GB 超で、アプリが落ちた
  const NativeBall = (function () {
    const C = window.Capacitor;
    return IN_APP && C && C.registerPlugin && C.getPlatform && C.getPlatform() === 'ios' ? C.registerPlugin('BallTrack') : null;
  })();
  const useNativeBall = function () { return !!(NativeBall && state.file && state.file.nativePath); };
  // ポイント判定の映像: iPhone アプリでは端末からフレームを受け取る（cut/play.js analyzeGrab）
  async function nativeGrab(times, w, h, gray, after) {
    const r = await NativeBall.frames({ path: state.file.nativePath, times: times, w: w, h: h, gray: gray, after: after || 1.5 });
    return r.data.map(function (b) {
      if (!b) return null;
      const s = atob(b), u = new Uint8ClampedArray(s.length);
      for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
      return u;
    });
  }
  // 球は 2 フレームに 1 回探す（15fps）。公開データ（TrackNet、456 バウンド）で 30fps と比べてバウンドの F1 0.95 → 0.94、IN/OUT の一致 0.99 → 0.97 で、計算は半分
  const BALL_EVERY = 2;
  const BALL_STILL = 8;      // 同じ所に 8 回（約 0.5 秒）続けて出たもの（落ちている球・かご）は、プレー中の球とみない
  // 解析のときに試合全体の球を追ってあれば（rescoreByBall・同じコートの角）、その区間を切り出す。同じ追い方（BALL_EVERY・lostEvery 3）なので結果は同じ
  function ballFromWhole(c) {
    const B = state.ballTrack;
    if (!B || B.court !== JSON.stringify(state.courtPx) || !B.track.length) return null;
    const tr = B.track.filter(function (r) { return r[0] >= c.start && r[0] <= c.end; });
    return tr.length ? tr : null;
  }
  async function trackNative(c, crop, onP) {
    const sub = await NativeBall.addListener('progress', function (e) { onP(e.p); });
    try {
      const r = await NativeBall.track({ path: state.file.nativePath, t0: c.start, t1: c.end, crop: crop, lostEvery: 3, every: BALL_EVERY, stillMin: BALL_STILL });   // 見失っている間の全体探索は 3 フレームに 1 回（Mac で確かめて結果はほぼ同じ・全体探索は 4 割減）
      console.log('BallTrack ' + JSON.stringify(r.stats));
      return r.t.map(function (t, i) { return r.u[i] < 0 ? [t, null, null] : [t, r.u[i], r.v[i]]; });
    } finally { sub.remove(); }
  }
  // iPhone アプリ: 軌道つき動画も端末で作る（OverlayRenderer.swift）。ブラウザの WebCodecs は iPhone の動画（HDR の HEVC）を
  // 読めず「Decoder failure」で止まった
  async function renderNative(segs, court, onP) {
    const S = segs.map(function (g) {
      return { t0: g.t0, t1: g.t1, track: Overlay.drawTrack(g.track, court).filter(function (p) { return p[1] !== null; }),
        bounces: g.bounces.map(function (b) {
          const ring = [];
          for (let k = 0; k <= 40; k++) { const a = k / 40 * Math.PI * 2; ring.push(Overlay.apply(court.H, b.x + 0.35 * Math.cos(a), b.y + 0.35 * Math.sin(a))); }
          return { t: b.t, u: b.u, v: b.v, x: b.x, y: b.y, call: b.call, ring: ring };
        }) };
    });
    const sub = await NativeBall.addListener('progress', function (e) { onP(e.p); });
    try {
      const r = await NativeBall.render({ path: state.file.nativePath, segs: JSON.stringify(S), court: !!court });
      const blob = await (await fetch(window.Capacitor.convertFileSrc(r.path))).blob();
      return { blob: blob, duration: r.duration };
    } finally { sub.remove(); }
  }
  async function ensureBall() {
    if (!window.Mp4Muxer) await loadScript(MUXER_URL);
    if (useNativeBall()) return null;
    if (IN_APP) throw new Error('この動画は端末のボール検出で読めません（写真ライブラリから選び直してください）');
    if (!window.ort) await loadScript(ORT_BASE + 'ort.webgpu.min.js');
    window.ort.env.wasm.wasmPaths = ORT_BASE;
    window.ort.env.wasm.numThreads = 1;
    if (!ballDetector) ballDetector = await Ball.createDetector(window.ort, MODEL_URL);
    return ballDetector;
  }

  // 動画のフレームから白線を探して、コートの 4 隅を自動で求める（見つからなければ null）
  function seekTo(video, t) {
    return new Promise(function (resolve) {
      if (Math.abs(video.currentTime - t) < 0.05 && video.readyState >= 2) return resolve();
      const tid = setTimeout(resolve, 4000);
      video.addEventListener('seeked', function () { clearTimeout(tid); resolve(); }, { once: true });
      video.currentTime = t;
    });
  }
  // 動画の何場面かからコートの位置を読み取る（cut/courtview.js）。今わかっている位置より明らかに合うときだけ差し替わる
  async function readCourt(times) {
    const video = $('srcVideo');
    if (!video || typeof CourtView === 'undefined') return null;
    video.pause();
    const cv = document.createElement('canvas'); cv.width = 480; cv.height = 270;
    const g = cv.getContext('2d', { willReadFrequently: true }), seen = [];
    for (const t of times) {
      await seekTo(video, t);
      if (video.readyState < 2) continue;
      g.drawImage(video, 0, 0, 480, 270);
      seen.push(g.getImageData(0, 0, 480, 270).data);
    }
    const r = await CourtView.read(seen, state.courtPx);
    console.log('court ' + JSON.stringify({ frames: seen.length, sure: r.sure, kept: !!r.kept, score: Math.round(r.score * 100) / 100 }));
    return r;
  }
  function courtTimes(clips) {
    const dur = state.info.duration || 0, t = clips.slice(0, 3).map(function (c) { return c.start + 1; });
    return t.concat([0.15, 0.5, 0.85].map(function (k) { return dur * k; }));
  }

  // ---- コートの線を確かめて直す ----
  // 読み取った線を映像に重ねて出す。合っていればそのまま、ずれていたら丸を引っぱる（指を離すと近くの白線に吸い付く）。
  // 角を 1 つずつタップしてもらうのは、スマホの画面では無理だった
  function askCourt(t, corners, M, okLabel, skipLabel) {
    return new Promise(async function (resolve) {
      const video = $('srcVideo');
      await seekTo(video, t);
      const vw = video.videoWidth || 1920, vh = video.videoHeight || 1080;
      const cv = $('cornerCanvas'), g = cv.getContext('2d');
      cv.width = 1280; cv.height = Math.round(1280 * vh / vw);
      const sc = cv.width / 1920;
      const frame = document.createElement('canvas'); frame.width = cv.width; frame.height = cv.height;
      try { frame.getContext('2d').drawImage(video, 0, 0, cv.width, cv.height); } catch (e) { /* 描けなくても続ける */ }
      const found = !!corners && !!CourtView.handles(corners), first = found ? corners : CourtView.guess();
      let now, pts, px, drag = null;
      const place = function (c) {
        now = c; pts = CourtView.handles(c) || pts;
        const H = Overlay.homography(Overlay.CORNERS, c);
        px = pts.map(function (p) { return Overlay.apply(H, p[0], p[1]); });
      };
      const note = function (text) { $('cornerStep').textContent = text; };
      const lines = function (c) {
        const H = Overlay.homography(Overlay.CORNERS, c);
        g.beginPath();
        CourtView.LINES.forEach(function (l) {
          if (l[2]) return;
          const a = Overlay.apply(H, l[0], l[1]), b = Overlay.apply(H, l[3], l[4]);
          g.moveTo(a[0] * sc, a[1] * sc); g.lineTo(b[0] * sc, b[1] * sc);
        });
        g.stroke();
      };
      const draw = function () {
        g.drawImage(frame, 0, 0);
        g.strokeStyle = 'rgba(0,0,0,.55)'; g.lineWidth = 8; lines(now);
        g.strokeStyle = '#C8F135'; g.lineWidth = 4; lines(now);
        px.forEach(function (p, i) {
          g.beginPath(); g.arc(p[0] * sc, p[1] * sc, 34, 0, Math.PI * 2);
          g.fillStyle = drag && drag.i === i ? 'rgba(200,241,53,.2)' : 'rgba(200,241,53,.4)'; g.fill();
          g.lineWidth = 6; g.strokeStyle = '#fff'; g.stroke();
        });
        if (!drag || drag.i < 0) return;
        // 虫めがね: 指で隠れる所を、反対側の上に大きく出す
        const p = px[drag.i], R = 190, z = 2.6, x = p[0] * sc, y = p[1] * sc, cx = x < cv.width / 2 ? cv.width - R - 16 : R + 16, cy = R + 16;
        g.save(); g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.clip();
        g.fillStyle = '#000'; g.fillRect(cx - R, cy - R, 2 * R, 2 * R);
        g.translate(cx - x * z, cy - y * z); g.scale(z, z);
        g.drawImage(frame, 0, 0); g.strokeStyle = '#C8F135'; g.lineWidth = 1.4; lines(now);
        g.restore();
        g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.lineWidth = 6; g.strokeStyle = '#fff'; g.stroke();
      };
      const at = function (e) { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * 1920, (e.clientY - r.top) / r.width * 1920, 1920 / r.width]; };
      cv.onpointerdown = function (e) {
        const q = at(e); let i = -1, best = 48 * q[2];         // 丸から指 1 本ぶん（48 pt）まで。それより遠ければ全体を動かす
        px.forEach(function (p, k) { const d = Math.hypot(p[0] - q[0], p[1] - q[1]); if (d < best) { best = d; i = k; } });
        drag = { i: i, x: q[0], y: q[1], px: px.map(function (p) { return p.slice(); }) };
        try { cv.setPointerCapture(e.pointerId); } catch (x) { /* 無くても動く */ }
        draw();
      };
      cv.onpointermove = function (e) {
        if (!drag) return;
        const q = at(e), dx = q[0] - drag.x, dy = q[1] - drag.y;
        const next = drag.px.map(function (p, k) { return drag.i < 0 || drag.i === k ? [p[0] + dx, p[1] + dy] : p; });
        const c = CourtView.fromHandles(pts, next);
        if (c) { px = next; now = c; draw(); }                 // 裏返るなど、コートの形にならない所へは動かさない
      };
      cv.onpointerup = cv.onpointercancel = function () {
        if (!drag) return;
        drag = null;
        const c = CourtView.snap((M || []).slice(0, 3), now, pts, 45);
        if (c) { place(c); note('白線に合わせました。'); } else note('線がコートに重なるまで、丸を引っぱって合わせてください。');
        draw();
      };
      const done = function (v) { $('cornerSheet').hidden = true; cv.onpointerdown = cv.onpointermove = cv.onpointerup = cv.onpointercancel = null; resolve(v); };
      $('cornerUndo').onclick = function () { place(first); draw(); };
      $('cornerSkip').textContent = skipLabel; $('cornerSkip').onclick = function () { done(null); };
      $('cornerOk').textContent = okLabel; $('cornerOk').onclick = function () { done(now); };
      $('cornerTitle').textContent = found ? 'コートの線は合っていますか？' : 'コートの線を合わせてください';
      note(found ? '映像から読み取った線です。合っていればそのまま進めます。ずれていたら、丸を引っぱって直してください。'
        : 'この映像からは線を読み取れませんでした。丸を引っぱって、線をコートに重ねてください。近づけると白線に吸い付きます。');
      place(first); draw();
      $('cornerSheet').hidden = false;
    });
  }

  function trackClips() {
    const scope = document.querySelector('input[name="trackScope"]:checked').value;
    if (scope === 'all' || (state.cutKind || 'points') !== 'points') return onClips();
    return topClips(scope === 'one' ? 1 : 3);
  }
  $('trackBtn').addEventListener('click', function () {
    $('outVideo').pause();
    $('trackLowNote').hidden = !state.courtLow;    // 地面近くからの動画は、自分の試合で落下点を 20 個中 3 個しか取れなかった（2026-12-10）
    $('trackSheet').hidden = false;
  });
  $('trackClose').addEventListener('click', function () { $('trackSheet').hidden = true; });
  $('trackGo').addEventListener('click', function () { $('trackSheet').hidden = true; makeTrack(trackClips()); });
  // できた動画の線がずれていたとき: 線だけ直して作り直す（追い終わった球は使い回す）
  $('courtFix').addEventListener('click', async function () {
    $('outVideo').pause();
    const clips = state.trackOf || trackClips();
    if (!clips.length) return;
    const c = await askCourt(clips[0].start + 1, state.markCourt || state.courtPx, state.courtMasks, 'この位置で作り直す', 'やめる');
    if (!c) return;
    state.markCourt = c; saveAnalysis();
    makeTrack(clips);
  });
  async function makeTrack(clips) {
    if (!clips.length) return;
    // コートの線は映像から読み取る。はっきり読めたら何も聞かない。自信が無いときだけ、読み取った線を見せて確かめてもらう。
    // 切り出しに使ったコート（state.courtPx）はここでは変えない（変えると、できている区間まで変わる）
    if (!state.markCourt) {
      startProgress('コートの線を読み取っています', false);
      let r = null;
      try { r = await readCourt(courtTimes(clips)); } catch (e) { console.warn(e); }
      state.courtMasks = r ? r.M : null;
      if (r && r.sure) state.markCourt = r.corners;
      else state.markCourt = await askCourt(clips[0].start + 1, r && r.corners, r && r.M, 'この位置で作る', 'IN／OUT なしで作る');
      if (state.markCourt) saveAnalysis();
    }
    const mark = state.markCourt || state.courtPx, court = mark ? Overlay.courtFromCorners(mark) : null;
    const memo = state.trackMemo || (state.trackMemo = {});
    state.trackOf = clips;
    startProgress('準備しています', false);
    try {
      const det = await ensureBall();
      // 打球音（手前の選手の大きな音は、ラケットで打った V 字をバウンドと間違えないために使う）
      const hr = Detect.detectHits(state.prep, 6, 0.3);
      const lv = hr.times.map(function (t) { return state.prep.env[Math.min(state.prep.env.length - 1, Math.round(t / Detect.HOP_SEC))]; });
      const sorted = lv.slice().sort(function (a, b) { return a - b; });
      const loudLv = (sorted[Math.floor(sorted.length * 0.9)] || 0) - 6;
      const hits = hr.times.map(function (t, i) { return { t: t, loud: lv[i] >= loudLv }; });
      const segs = [], t0 = performance.now();
      for (let k = 0; k < clips.length; k++) {
        const c = clips[k];
        const onP = function (r) {
          const done = (k + r) / clips.length, sec = (performance.now() - t0) / 1000;
          const left = done > 0.02 && sec > 5 ? sec * (1 - done) / done : 0;
          setProgress(done * 0.75, '動画を作っています' + (left ? '（残り約 ' + (left < 90 ? Math.ceil(left / 10) * 10 + ' 秒' : Math.ceil(left / 60) + ' 分') + '）' : ''));
        };
        const crop = Ball.cropFromCorners(mark), key = c.start.toFixed(2) + '-' + c.end.toFixed(2);
        const track = memo[key] = memo[key] || (mark === state.courtPx ? ballFromWhole(c) : null) || (det ? await Ball.track(state.reader, state.info, c.start, c.end, det, onP, crop, BALL_EVERY, BALL_STILL) : await trackNative(c, crop, onP));
        segs.push({ t0: c.start, t1: c.end, track: track, bounces: court ? Overlay.findBounces(track, court, hits, { doubles: !!state.settings.tennis.doubles, serve: c.serve, fly: state.fly }) : [] });
        if (court) c.bounces = segs[k].bounces;     // 一覧で再生するときも右上にコートの図を出す
      }
      const onR = function (x) { setProgress(0.75 + x * 0.25, '動画を作っています'); };
      const r = det ? await Overlay.render({ reader: state.reader, info: state.info, segs: segs, court: court, onProgress: onR }) : await renderNative(segs, court, onR);
      releaseWake();
      const name = state.file.name.replace(/\.[^.]+$/, '') + '_ball.mp4';
      showDone(new File([r.blob], name, { type: 'video/mp4' }), { duration: r.duration, noCourt: !court, ball: true, count: segs.length,
        bounces: court ? [].concat.apply([], segs.map(function (g) { return g.bounces; })) : null });
    } catch (e) {
      console.error(e);
      showError('球の軌道つき動画を作れませんでした: ' + (e.message || e));
    }
  }

  // 作るのにかかった時間と内訳。iPhone のどの処理が遅いかを確かめるためのもの
  function renderTook(on) {
    const k = state.took, box = $('tookBox');
    box.hidden = !on || !k || !k.parts.length;
    if (box.hidden) return;
    const sec = function (s) { s = Math.round(s); return s < 60 ? s + '秒' : Math.floor(s / 60) + '分' + (s % 60 ? s % 60 + '秒' : ''); };
    const p = k.prof, line = k.parts.filter(function (q) { return q[1] >= 0.5; }).map(function (q) { return q[0] + ' ' + sec(q[1]); }).join('・');
    $('tookAll').textContent = '作るのにかかった時間 ' + sec((k.at - k.t0) / 1000);
    $('tookParts').textContent = line + (p ? '／体と球の検出 ' + sec(p.all) + '（読み込み ' + sec(p.read) + '・体の待ち ' + sec(p.poseWait) + '・球の待ち ' + sec(p.flyWait) + '）' : '');
  }
  function showDone(file, stats) {
    state.outFile = file;
    if (stats.main) state.mainOut = { file: file, stats: stats };
    if (state.outUrl) URL.revokeObjectURL(state.outUrl);
    state.outUrl = URL.createObjectURL(file);
    $('outVideo').src = state.outUrl;
    $('downloadLink').href = state.outUrl;
    $('downloadLink').download = file.name;
    const on = state.clips.filter(function (c) { return c.on; }).length;
    // 見出し: 何ができたか。テニスは下に日付
    const tennis = state.mode === 'tennis';
    $('doneTitle').textContent = stats.title || (stats.ball ? (tennis ? '落下点・IN/OUT' : '球筋つきスイング集') : tennis ? cutTitle() : 'スイング集');
    $('doneDate').hidden = !tennis;
    $('doneDate').textContent = tennis ? matchDate(state.matchId) : '';
    const box = $('doneSummary');
    box.innerHTML = '';
    box.appendChild(stat(state.unit, String(stats.count || on), '本', true));
    box.appendChild(stat('長さ', fmt(stats.duration)));
    box.appendChild(stat('ファイル', formatSize(file.size)));
    if (stats.noCourt) box.appendChild(stat('IN／OUT', '判定なし'));
    $('courtFix').hidden = !(stats.ball && state.mode === 'tennis');
    $('courtFix').textContent = stats.noCourt ? 'コートの線を合わせて IN／OUT をつける' : 'コートの線がずれているので直す';
    // 落下点・IN/OUT つきのときは、この動画全部の落下点をコートの図で
    const mm = $('matchMap');
    mm.hidden = !stats.bounces;
    if (stats.bounces) { const g = mm.getContext('2d'); g.clearRect(0, 0, mm.width, mm.height); Overlay.drawMap(g, stats.bounces, Infinity, 0, 0, 2); }
    box.setAttribute('aria-label', '完成: ' + fmt(stats.duration) + '・' + formatSize(file.size) + '（元 ' + fmt(state.info.duration) + '）');
    $('doneHead').hidden = tennis && !!stats.main;      // 最初に作った動画の画面からは、下のタブかボタンで移る
    $('backBtn').setAttribute('aria-label', tennis ? KINDS[state.cutKind || 'points'].name + 'に戻る' : '調整に戻る');
    if (tennis) { renderMore(); renderSummary(); }
    renderTook(!!stats.main);
    show('stepDone');
  }

  // 端末に保存して OS の共有画面を開く（アプリ）／共有できるブラウザは共有、それ以外はダウンロード
  // ---- 修正データの書き出し（切り出しの精度改善用） ----
  // 自動の区間と手で直した区間、判定に使った数値（音の強さ・画面の動き・映像の判定）だけを JSON にする。
  // 動画・音声そのものは入れない。送るかどうかは本人が共有シートで決める
  function correctionData() {
    const r2 = function (v) { return Math.round(v * 1000) / 1000; };
    const h = Detect.detectHits(state.prep, 6, 0.3);
    const m = state.motion;
    return {
      kind: 'tennis-replay-corrections', v: 1, made: new Date().toISOString().slice(0, 10),
      duration: r2(state.prep.duration), low: !!state.courtLow, court: !!state.courtPx, via: state.playVia || '',
      cut: state.cutKind || 'points', doubles: !!state.settings.tennis.doubles,
      auto: state.auto || [],
      final: state.clips.map(function (c) { return [r2(c.start), r2(c.end), c.on ? 1 : 0]; }),
      hits: h.times.map(function (t, i) { return [r2(t), r2(h.strengths[i])]; }),
      hop: Detect.HOP_SEC, env: Array.from(state.prep.env, function (x) { return Math.round(x * 1e4) / 1e4; }),
      motion: m ? { steps: m.steps, p: m.p || null, tot: m.tot || null } : null,
    };
  }
  function addPointHere() {
    const t = $('srcVideo').currentTime || 0, dur = state.info.duration;
    const c = { start: Math.max(0, t - 3), end: Math.min(dur, t + 8), on: true, hits: null, label: '追加したポイント', detail: '手で追加', added: true };
    state.clips.push(c);
    state.clips.sort(function (a, b) { return a.start - b.start; });
    renderClips();
    const e = $('clip' + state.clips.indexOf(c));
    if (e) e.scrollIntoView({ block: 'center' });
  }
  if ($('addPointBtn')) $('addPointBtn').addEventListener('click', function () { if (state.prep) addPointHere(); });
  if ($('fixDataBtn')) $('fixDataBtn').addEventListener('click', async function () {
    if (!state.prep) return;
    const name = (state.file ? state.file.name.replace(/\.[^.]+$/, '') : 'match') + '_corrections.json';
    const f = new File([JSON.stringify(correctionData())], name, { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name;
    await shareFile(f, $('fixDataBtn'), a);
  });

  async function shareFile(f, button, fallbackLink) {
    if (window.NativeSave) {      // アプリ（apps/cut-app/native.js）
      const label = button.textContent;
      button.disabled = true;
      try { await window.NativeSave(f, function (r) { button.textContent = '準備中 ' + Math.round(r * 100) + '%'; }); }
      catch (e) { alert('保存に失敗しました: ' + (e.message || e)); }
      button.disabled = false; button.textContent = label;
      return;
    }
    if (navigator.canShare && navigator.canShare({ files: [f] })) {
      try { await navigator.share({ files: [f] }); } catch (e) { /* キャンセル */ }
    } else {
      fallbackLink.click();
    }
  }
  $('shareBtn').addEventListener('click', function () { shareFile(state.outFile, $('shareBtn'), $('downloadLink')); });
  // 写真に直接保存（iPhone アプリ）。使えないときは「共有」から保存してもらう
  if (window.NativePhotos) {
    $('saveBtn').hidden = false; $('shareBtn').className = 'secondary'; $('shareBtn').textContent = '共有';
    $('saveBtn').parentNode.classList.add('two');
    $('saveBtn').addEventListener('click', async function () {
      const b = $('saveBtn'), f = state.outFile, label = '写真に保存';
      b.disabled = true;
      try {
        await window.NativePhotos(f, function (r) { b.textContent = '保存中 ' + Math.round(r * 100) + '%'; });
        b.textContent = '保存しました';
        setTimeout(function () { if (b.textContent === '保存しました') b.textContent = label; }, 2500);
      } catch (e) { b.textContent = label; alert(e.message || '写真に保存できませんでした。「共有」から保存できます。'); }
      b.disabled = false;
    });
  }
  $('backBtn').addEventListener('click', function () {
    if (state.mode === 'tennis' && state.mainOut) showDone(state.mainOut.file, state.mainOut.stats); else show('stepReview');
  });
  $('fixBtn').addEventListener('click', function () { show('stepReview'); });
  $('newBtn').addEventListener('click', function () {
    state.prep = null;
    state.clips = [];
    $('file').value = '';
    $('file').dispatchEvent(new Event('change'));
    show('stepSelect');
  });

  // ---- 共有画像（9:16 の PNG） ----

  function loadImage(src) {
    return new Promise(function (resolve) {
      if (!src) return resolve(null);
      const img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { resolve(null); };
      img.src = src;
    });
  }

  async function drawShare(rec) {
    const W = 1080, H = 1920, cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    const NUM = '"Barlow Condensed", -apple-system, sans-serif';
    try { await document.fonts.load('800 200px "Barlow Condensed"', '0123456789:'); } catch (e) { /* 読めなければ端末の書体 */ }
    const FONT = '-apple-system, BlinkMacSystemFont, "Hiragino Sans", "Noto Sans JP", sans-serif';
    g.fillStyle = '#0A0A0A';
    g.fillRect(0, 0, W, H);
    const img = await loadImage(rec.thumb);
    if (img) {
      // 画面いっぱいに切り抜いて、文字が読めるよう暗くする
      const s = Math.max(W / img.width, H / img.height), w = img.width * s, h = img.height * s;
      g.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
      const shade = g.createLinearGradient(0, 0, W, 0);
      shade.addColorStop(0, 'rgba(10,10,10,0.82)'); shade.addColorStop(1, 'rgba(10,10,10,0.42)');
      g.fillStyle = shade;
      g.fillRect(0, 0, W, H);
    }
    const X = 84;
    g.textBaseline = 'alphabetic';
    g.fillStyle = '#C8F135';
    g.font = '800 46px ' + FONT;
    g.fillText(MATCH_TITLE, X, 200);
    g.fillStyle = '#D6D6D6';
    g.font = '500 36px ' + FONT;
    g.fillText(matchDate(rec.date), X, 254);

    const big = function (label, value, unit, y) {
      g.fillStyle = '#D6D6D6';
      g.font = '600 38px ' + FONT;
      g.fillText(label, X, y);
      g.fillStyle = '#FFFFFF';
      g.font = '800 232px ' + NUM;
      g.fillText(value, X - 6, y + 196);
      if (unit) {
        const w = g.measureText(value).width;
        g.font = '800 64px ' + FONT;
        g.fillText(unit, X + w + 14, y + 196);
      }
    };
    big('ポイント', String(rec.points), '', 420);
    big('最長ラリー', String(rec.longest), '打', 760);
    big('ハイライト', fmt(rec.highlight), '', 1100);

    // ラリーの長さ（1 ポイント 1 本）
    const shots = rec.shots || [];
    const bx = X, by = 1760, bw = 470, bh = 170;
    if (shots.length) {
      const max = Math.max.apply(null, shots.concat([1])), gap = shots.length > 60 ? 2 : 6;
      const w = Math.min(60, Math.max(2, (bw - gap * (shots.length - 1)) / shots.length));
      const top = shots.indexOf(max);
      shots.forEach(function (s, k) {
        g.fillStyle = k === top ? '#C8F135' : 'rgba(200,241,53,0.45)';
        const h = Math.max(8, s / max * bh);
        g.fillRect(bx + k * (w + gap), by - h, w, h);
      });
      g.fillStyle = '#D6D6D6';
      g.font = '500 30px ' + FONT;
      g.fillText('ラリーの長さ', bx, by - bh - 24);
    }
    g.fillStyle = '#FFFFFF';
    g.font = '800 48px ' + NUM;
    g.textAlign = 'right';
    if ('letterSpacing' in g) g.letterSpacing = '6px';
    g.fillText('TENNIS REPLAY', W - X, by);
    return new Promise(function (resolve) { cv.toBlob(resolve, 'image/png'); });
  }

  let shareUrl = null, shareImgFile = null;
  async function openShare(rec) {
    if (!rec) return;
    const blob = await drawShare(rec);
    if (!blob) return;
    shareImgFile = new File([blob], 'tennis-replay-' + matchDate(rec.date).replace(/[月日]/g, '-').replace(/-$/, '') + '.png', { type: 'image/png' });
    if (shareUrl) URL.revokeObjectURL(shareUrl);
    shareUrl = URL.createObjectURL(blob);
    $('shareImg').src = shareUrl;
    $('shareDl').href = shareUrl;
    $('shareDl').download = shareImgFile.name;
    $('shareSheet').hidden = false;
  }
  function currentShare() { return state.matchId && state.points ? currentRecord(currentTotal()) : null; }
  $('reviewShare').addEventListener('click', function () { openShare(currentShare()); });
  $('doneShareImg').addEventListener('click', function () { openShare(currentShare()); });
  $('shareClose').addEventListener('click', function () { $('shareSheet').hidden = true; });
  $('shareImgBtn').addEventListener('click', function () { shareFile(shareImgFile, $('shareImgBtn'), $('shareDl')); });

  // ---- ゴルフの球筋（β、cut/golftrace.js） ----
  // 打球の前後を別の video でゆっくり再生し、1 コマずつ白さの画像にして GolfTrace に渡す。
  // 追跡は続いたコマが要るので、1 コマの処理が間に合う速さまで再生を遅くする（コマが飛ぶと打ち出しを見失う）。
  // WebCodecs は iPhone の HDR 動画を読めないので、Safari でも読める video 要素から取り出す
  const TRACE_SHORT = 1080;   // 解析する画像の短い辺（これより大きい動画は縮める。小さくすると遠くの球を見失う）
  function waitEvent(target, name, ms) {
    return new Promise(function (resolve, reject) {
      const tid = setTimeout(function () { reject(new Error('動画の読み込みが止まりました')); }, ms || 15000);
      target.addEventListener(name, function () { clearTimeout(tid); resolve(); }, { once: true });
    });
  }
  async function seekVideo(v, t) {
    if (Math.abs(v.currentTime - t) < 1e-3 && v.readyState >= 2) return;
    const p = waitEvent(v, 'seeked');
    v.currentTime = t;
    await p;
  }
  async function traceClip(c, onP) {
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    v.setAttribute('playsinline', '');
    v.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
    document.body.appendChild(v);
    try {
      const meta = waitEvent(v, 'loadedmetadata');
      v.src = $('srcVideo').currentSrc || state.srcUrl;
      await meta;
      const k = Math.min(1, TRACE_SHORT / Math.min(v.videoWidth, v.videoHeight));
      const W = Math.round(v.videoWidth * k), H = Math.round(v.videoHeight * k);
      const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
      const g = cv.getContext('2d', { willReadFrequently: true });
      const gray = new Uint8Array(W * H);
      const tr = GolfTrace.create(c.at);
      const t0 = Math.max(0, c.at - 0.45), t1 = Math.min(state.info.duration || Infinity, c.at + 4.2);
      const times = [];
      const grab = function (t) {
        times.push(t);
        g.drawImage(v, 0, 0, W, H);
        // 追跡は前のコマの画像も使うので、コマごとに新しい配列にする
        tr.push({ t: t, w: W, h: H, gray: GolfTrace.whiteness(g.getImageData(0, 0, W, H).data, W, H, t < c.at - 0.32 ? gray : null) });
        onP(Math.min(1, Math.max(0, (t - t0) / (t1 - t0))));
      };
      await seekVideo(v, t0);
      if (v.requestVideoFrameCallback) {
        await new Promise(function (resolve, reject) {
          const frameSec = (state.info.video && state.info.video.frameSec) || 1 / 30;
          const cb = function (now, m) {
            try {
              const started = performance.now();
              if (m.mediaTime >= t0 - 1e-3) grab(m.mediaTime);
              // 次のコマまでの時間（frameSec / 速さ）が処理時間の 1.5 倍以上になるように速さを決める
              const spent = (performance.now() - started) / 1000;
              v.playbackRate = Math.max(0.0625, Math.min(0.5, frameSec / (spent * 1.5 + 1e-3)));
              if (!tr.wantsMore() || m.mediaTime >= t1 || v.ended) { v.pause(); resolve(); return; }
              v.requestVideoFrameCallback(cb);
            } catch (e) { v.pause(); reject(e); }
          };
          v.requestVideoFrameCallback(cb);
          v.addEventListener('ended', function () { resolve(); }, { once: true });
          v.playbackRate = 0.25;
          const p = v.play();
          if (p && p.catch) p.catch(reject);
        });
      } else {
        const step = (state.info.video && state.info.video.frameSec) || 1 / 30;
        for (let t = t0; t <= t1 && tr.wantsMore(); t += step) { await seekVideo(v, t); grab(v.currentTime); }
      }
      const res = tr.result();
      if (window.__golfTraceDebug) window.__golfTraceDebug.push({ at: c.at, times: times, result: res });   // 調べる用
      return res;
    } finally {
      v.pause(); v.removeAttribute('src'); v.load(); v.remove();
    }
  }

  // 再生中の動画の上に、今のスイングの球筋を描く
  const traceCv = $('traceCanvas'), traceCtx = traceCv.getContext('2d');
  function traceRect() {
    const v = $('srcVideo'), cw = v.clientWidth, ch = v.clientHeight;
    if (!v.videoWidth || !cw) return null;
    const k = Math.min(cw / v.videoWidth, ch / v.videoHeight), dw = v.videoWidth * k, dh = v.videoHeight * k;
    return { cw: cw, ch: ch, ox: (cw - dw) / 2, oy: (ch - dh) / 2, dw: dw, dh: dh };
  }
  function currentTraced() {
    const c = state.current != null ? state.clips[state.current] : null;
    return c && c.trace && c.trace.track.length ? c : null;
  }
  function drawTrace() {
    requestAnimationFrame(drawTrace);
    if (state.mode !== 'golf' || $('stepReview').hidden) return;
    const r = traceRect(), c = currentTraced(), dpr = window.devicePixelRatio || 1;
    if (!r) return;
    if (traceCv.width !== Math.round(r.cw * dpr) || traceCv.height !== Math.round(r.ch * dpr)) {
      traceCv.width = Math.round(r.cw * dpr); traceCv.height = Math.round(r.ch * dpr);
      traceCv.style.width = r.cw + 'px'; traceCv.style.height = r.ch + 'px';
    }
    traceCtx.setTransform(1, 0, 0, 1, 0, 0);
    traceCtx.clearRect(0, 0, traceCv.width, traceCv.height);
    $('traceImgBtn').hidden = !c;
    $('traceVideoBtn').hidden = !(useNativeBall() && state.clips.some(function (x) { return x.on && x.trace && x.trace.track.length; }));
    if (!c) return;
    traceCtx.setTransform(dpr, 0, 0, dpr, r.ox * dpr, r.oy * dpr);
    GolfTrace.draw(traceCtx, c.trace.track, $('srcVideo').currentTime, r.dw / c.trace.w, r.dh / c.trace.h, { width: Math.max(2.5, r.dw / 160) });
  }
  if (window.GolfTrace) requestAnimationFrame(drawTrace);

  $('traceBtn').addEventListener('click', async function () {
    if (!window.GolfTrace) return;
    stopPreview(); $('srcVideo').pause();
    const list = [];
    state.clips.forEach(function (c, i) { if (c.on && c.at != null) list.push(i); });
    if (!list.length) return;
    startProgress('球筋を追っています', false);
    let found = 0;
    try {
      for (let n = 0; n < list.length; n++) {
        const c = state.clips[list[n]];
        c.trace = await traceClip(c, function (r) {
          setProgress((n + r) / list.length, '球筋を追っています（' + (n + 1) + ' / ' + list.length + ' スイング）');
        });
        if (c.trace.track.length) found++;
      }
    } catch (e) {
      console.error(e);
      showError('球筋を追えませんでした: ' + (e.message || e));
      return;
    }
    releaseWake();
    show('stepReview');
    renderClips();
    $('nowPlaying').textContent = list.length + ' スイング中 ' + found + ' スイングで球筋が見つかりました';
    const first = list.find(function (i) { return state.clips[i].trace.track.length; });
    if (first != null) startPreview([first]);
  });

  // 球筋つき動画（アプリだけ）: 端末で書き出す（OverlayRenderer.swift の tracer。iPhone の HDR 動画は WebCodecs で読めない）。
  // 座標はテニスと同じく、表示の横幅を 1920 とした画素で渡す
  $('traceVideoBtn').addEventListener('click', async function () {
    const clips = state.clips.filter(function (c) { return c.on && c.trace && c.trace.track.length; });
    if (!clips.length || !useNativeBall()) return;
    stopPreview(); $('srcVideo').pause();
    startProgress('球筋つきの動画を作っています', false);
    const segs = clips.map(function (c) {
      const k = 1920 / c.trace.w;
      return { t0: c.start, t1: c.end, tracer: true, bounces: [],
        track: c.trace.track.map(function (p) { return [p[0], p[1] * k, p[2] * k]; }) };
    });
    const sub = await NativeBall.addListener('progress', function (e) { setProgress(e.p, '球筋つきの動画を作っています'); });
    try {
      const r = await NativeBall.render({ path: state.file.nativePath, segs: JSON.stringify(segs), court: false });
      const blob = await (await fetch(window.Capacitor.convertFileSrc(r.path))).blob();
      releaseWake();
      const name = state.file.name.replace(/\.[^.]+$/, '') + '_shot.mp4';
      showDone(new File([blob], name, { type: 'video/mp4' }), { duration: r.duration, ball: true, count: segs.length });
    } catch (e) {
      console.error(e);
      showError('球筋つきの動画を作れませんでした: ' + (e.message || e));
    } finally { sub.remove(); }
  });

  // 球筋の画像: 球が見えなくなったところのコマに、球筋を全部描いて保存する
  $('traceImgBtn').addEventListener('click', async function () {
    const c = currentTraced();
    if (!c) return;
    const v = $('srcVideo'), tr = c.trace.track, tEnd = tr[tr.length - 1][0];
    stopPreview(); v.pause();
    await seekVideo(v, Math.min(c.end, tEnd));
    const cv = document.createElement('canvas'); cv.width = v.videoWidth; cv.height = v.videoHeight;
    const g = cv.getContext('2d');
    g.drawImage(v, 0, 0);
    GolfTrace.draw(g, tr, Infinity, cv.width / c.trace.w, cv.height / c.trace.h, { width: Math.max(4, cv.width / 140) });
    const blob = await new Promise(function (ok) { cv.toBlob(ok, 'image/jpeg', 0.92); });
    const f = new File([blob], (state.file ? state.file.name.replace(/\.[^.]+$/, '') : 'golf') + '_shot.jpg', { type: 'image/jpeg' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name;
    await shareFile(f, $('traceImgBtn'), a);
  });

  // ---- ゴルフのフォームチェック（cut/golfpose.js。骨格は MediaPipe Pose、Apache 2.0） ----
  // アプリは端末に入れたもの（apps/cut-app/build.js が vendor/mediapipe/ に置く）、ページは CDN から読む
  const MP_BASE = IN_APP ? new URL('vendor/mediapipe/', location.href).href : 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0/';
  const POSE_MODEL = IN_APP ? new URL('vendor/mediapipe/pose_landmarker_full.task', location.href).href
    : 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';
  let poseLm = null, poseTs = 0;   // MediaPipe に渡す時刻（ミリ秒）。同じモデルには増え続ける時刻を渡す必要がある
  async function ensurePose() {
    if (poseLm) return poseLm;
    const vision = await import(MP_BASE + 'vision_bundle.mjs');
    const files = await vision.FilesetResolver.forVisionTasks(MP_BASE + 'wasm');
    const make = function (delegate) {
      return vision.PoseLandmarker.createFromOptions(files, { baseOptions: { modelAssetPath: POSE_MODEL, delegate: delegate }, runningMode: 'VIDEO', numPoses: 1 });
    };
    try { poseLm = await make('GPU'); } catch (e) { console.warn(e); poseLm = await make('CPU'); }
    return poseLm;
  }

  // 打球の 2.5 秒前〜1 秒後をゆっくり再生して、コマごとの骨格を取る。終わったら 4 場面の画像を作る
  async function poseClip(c, onP) {
    const lm = await ensurePose();
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.setAttribute('playsinline', '');
    v.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
    document.body.appendChild(v);
    try {
      const meta = waitEvent(v, 'loadedmetadata');
      v.src = $('srcVideo').currentSrc || state.srcUrl;
      await meta;
      const W = v.videoWidth, H = v.videoHeight;
      const t0 = Math.max(0, c.at - 2.5), t1 = Math.min(state.info.duration || Infinity, c.at + 1.0);
      const frames = [];
      await seekVideo(v, t0);
      // MediaPipe に渡す時刻は、スイングをまたいでも増え続ける必要がある（前のスイングを後から調べても止まらないように）。
      // スイングごとに、前回の最後より 1 秒先から始める
      const base = poseTs + 1000 - Math.round(t0 * 1000);
      // 最初の 1 回はモデルの準備で時間がかかるので、再生する前に済ませる（その間にコマを取りこぼさないように）
      poseTs += 500;
      lm.detectForVideo(v, poseTs);
      const grab = function (t) {
        let ts = base + Math.round(t * 1000);
        if (ts <= poseTs) ts = poseTs + 1;
        poseTs = ts;
        const r = lm.detectForVideo(v, ts);
        const q = r && r.landmarks && r.landmarks[0];
        frames.push({ t: t, p: q ? q.map(function (k) { return [k.x * W, k.y * H, k.visibility == null ? 1 : k.visibility]; }) : null });
        onP(Math.min(1, Math.max(0, (t - t0) / (t1 - t0))) * 0.9);
      };
      if (v.requestVideoFrameCallback) {
        await new Promise(function (resolve, reject) {
          const frameSec = (state.info.video && state.info.video.frameSec) || 1 / 30;
          const cb = function (now, m) {
            try {
              const started = performance.now();
              if (m.mediaTime >= t0 - 1e-3) grab(m.mediaTime);
              const spent = (performance.now() - started) / 1000;
              v.playbackRate = Math.max(0.0625, Math.min(1, frameSec / (spent * 1.5 + 1e-3)));   // Chrome は 0.0625 倍より遅くできない
              if (m.mediaTime >= t1 || v.ended) { v.pause(); resolve(); return; }
              v.requestVideoFrameCallback(cb);
            } catch (e) { v.pause(); reject(e); }
          };
          v.requestVideoFrameCallback(cb);
          v.addEventListener('ended', function () { resolve(); }, { once: true });
          v.playbackRate = 0.15;   // ゆっくり始めて、処理が間に合えば速くする
          const p = v.play();
          if (p && p.catch) p.catch(reject);
        });
      } else {
        const step = (state.info.video && state.info.video.frameSec) || 1 / 30;
        for (let t = t0; t <= t1; t += step) { await seekVideo(v, t); grab(v.currentTime); }
      }
      const ph = GolfPose.phases(frames, c.at);
      if (window.__golfPoseDebug) window.__golfPoseDebug.push({ at: c.at, frames: frames, ph: ph });   // 調べる用
      if (!ph) throw new Error('体が写っていないか、スイングの場面が見つかりませんでした（全身が入るように撮ってください）');
      const res = GolfPose.check(ph);
      // 4 場面の画像（短い辺 360px）
      const k = 360 / Math.min(W, H), CW = Math.round(W * k), CH = Math.round(H * k);
      const shots = [];
      for (const which of ['address', 'top', 'impact', 'finish']) {
        await seekVideo(v, ph[which].t);
        const cv = document.createElement('canvas'); cv.width = CW; cv.height = CH;
        const g = cv.getContext('2d');
        g.drawImage(v, 0, 0, CW, CH);
        GolfPose.draw(g, ph, res, which, k, k);
        shots.push({ which: which, canvas: cv });
      }
      onP(1);
      return { phases: ph, result: res, shots: shots };
    } finally {
      v.pause(); v.removeAttribute('src'); v.load(); v.remove();
    }
  }

  const PHASE_NAMES = { address: '構え', top: 'トップ', impact: 'インパクト', finish: 'フィニッシュ' };
  // スイング一覧に出すフォームチェックの結果（× と △ の数）
  function formBadge(c) {
    if (!c.form) return c.formFailed ? '・フォーム調べられず' : '';
    const items = c.form.result.items;
    const ng = items.filter(function (it) { return it.level === 'ng'; }).length, wn = items.filter(function (it) { return it.level === 'warn'; }).length;
    return '・フォーム ' + (ng || wn ? [ng ? '×' + ng : '', wn ? '△' + wn : ''].filter(Boolean).join(' ') : 'すべて○');
  }
  let formShown = null;   // 詳細を出しているスイング

  // 1 スイングの結果を 1 枚の画像にする（4 場面＋○×の一覧）。写真に保存・LINE などで送れる
  function formImage(c) {
    const fc = c.form, sh = fc.shots, cw = sh[0].canvas.width, chh = sh[0].canvas.height;
    const W = cw * 2 + 30, pad = 10, lineH = 30;
    const g0 = document.createElement('canvas').getContext('2d');
    g0.font = '20px sans-serif';
    // 一覧の行を、画像の幅で折り返す
    const lines = [];
    fc.result.items.forEach(function (it) {
      const head = (it.level === 'ok' ? '○ ' : it.level === 'warn' ? '△ ' : '× ') + it.name + '：';
      let cur = head;
      Array.from(it.message).forEach(function (ch) {
        if (g0.measureText(cur + ch).width > W - 2 * pad) { lines.push({ t: cur, level: it.level }); cur = '　'; }
        cur += ch;
      });
      lines.push({ t: cur, level: it.level });
    });
    const H = 56 + (chh + 34) * 2 + lines.length * lineH + 64;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    g.fillStyle = '#111'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#fff'; g.font = 'bold 24px sans-serif';
    g.fillText('フォームチェック・' + c.label + '（' + viewName(fc.result) + '）', pad, 36);
    sh.forEach(function (s, k) {
      const x = pad + (k % 2) * (cw + 10), y = 56 + Math.floor(k / 2) * (chh + 34);
      g.drawImage(s.canvas, x, y);
      g.fillStyle = '#bbb'; g.font = '18px sans-serif';
      g.fillText(PHASE_NAMES[s.which], x + 4, y + chh + 24);
    });
    let y = 56 + (chh + 34) * 2 + 16;
    g.font = '20px sans-serif';
    lines.forEach(function (l) {
      g.fillStyle = l.level === 'ok' ? '#7fdc9a' : l.level === 'warn' ? '#f2c14e' : '#ff8a80';
      g.fillText(l.t, pad, y + 20); y += lineH;
    });
    g.fillStyle = '#777'; g.font = '16px sans-serif';
    g.fillText('緑: 構えを基準にした理想の位置　黄: 実際の骨格　Golf Replay', pad, H - 14);
    return cv;
  }
  $('formShare').addEventListener('click', async function () {
    if (!formShown || !formShown.form) return;
    const cv = formImage(formShown);
    const blob = await new Promise(function (ok) { cv.toBlob(ok, 'image/jpeg', 0.92); });
    const f = new File([blob], (state.file ? state.file.name.replace(/\.[^.]+$/, '') : 'golf') + '_form.jpg', { type: 'image/jpeg' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name;
    await shareFile(f, $('formShare'), a);
  });
  let formList = [];   // まとめに並べるスイング（clips の番号）
  function viewName(r) { return (r.view === 'behind' ? '後方から' : '正面から') + '・' + (r.handed === 'left' ? '左打ち' : '右打ち'); }

  // 1 スイングの詳細: 4 場面の画像と ○× の一覧
  function showFormDetail(c) {
    const fc = c.form;
    formShown = c;
    $('formShare').hidden = false;
    $('formSummaryBox').hidden = true;
    $('formDetailBox').hidden = false;
    $('formBack').hidden = formList.length < 2;
    const box = $('formPhases'); box.innerHTML = '';
    fc.shots.forEach(function (s) {
      const fig = el('figure');
      fig.appendChild(s.canvas);
      fig.appendChild(el('figcaption', '', PHASE_NAMES[s.which]));
      box.appendChild(fig);
    });
    const list = $('formItems'); list.innerHTML = '';
    fc.result.items.forEach(function (it) {
      const li = el('li', it.level);
      li.appendChild(el('span', 'mark', it.level === 'ok' ? '○' : it.level === 'warn' ? '△' : '×'));
      const txt = el('span');
      txt.appendChild(el('b', '', it.name));
      txt.appendChild(document.createTextNode(it.message));
      if (it.drill) txt.appendChild(el('small', 'drill', it.drill.replace('左手', fc.result.handed === 'left' ? '右手' : '左手')));
      li.appendChild(txt);
      list.appendChild(li);
    });
    $('formTitle').textContent = c.label + '（' + viewName(fc.result) + '）';
    $('formSheet').hidden = false;
    $('formSheet').querySelector('.sheet').scrollTop = 0;
  }

  // まとめ: チェックごとに、外れたスイングの数（多い順）と、スイングの一覧
  function showFormSummary() {
    const done = formList.map(function (i) { return state.clips[i]; }).filter(function (c) { return c.form; });
    formShown = null;
    $('formShare').hidden = true;
    $('formSummaryBox').hidden = false;
    $('formDetailBox').hidden = true;
    const stats = {};
    done.forEach(function (c) {
      c.form.result.items.forEach(function (it) {
        const s = stats[it.id] || (stats[it.id] = { name: it.name, ng: 0, warn: 0, n: 0, msg: null, drill: it.drill });
        if (!s.drill) s.drill = it.drill;
        s.n++;
        if (it.level === 'ng') { s.ng++; s.msg = it.message.replace(/^目安ぎりぎりです。/, ''); }
        else if (it.level === 'warn') { s.warn++; if (!s.msg) s.msg = it.message.replace(/^目安ぎりぎりです。/, ''); }
      });
    });
    const sum = $('formSummary'); sum.innerHTML = '';
    const score = function (s) { return (s.ng + s.warn * 0.4) / s.n; };
    Object.keys(stats).map(function (k) { return stats[k]; }).sort(function (a, b) { return score(b) - score(a); }).forEach(function (s) {
      // 半分以上が × なら ×、× と △ で半分以上なら △
      const level = s.ng / s.n >= 0.5 ? 'ng' : (s.ng + s.warn) / s.n >= 0.5 ? 'warn' : 'ok';
      const li = el('li', level);
      li.appendChild(el('span', 'mark', level === 'ok' ? '○' : level === 'warn' ? '△' : '×'));
      const txt = el('span');
      const counts = [s.ng ? '× ' + s.ng : '', s.warn ? '△ ' + s.warn : ''].filter(Boolean).join('・');
      txt.appendChild(el('b', '', s.name + '　' + (counts ? s.n + ' 回中 ' + counts : 'すべて ○')));
      if (s.msg) txt.appendChild(document.createTextNode(s.msg.replace(/（[^）]*）/g, '')));
      if (level !== 'ok' && s.drill) txt.appendChild(el('small', 'drill', s.drill));
      li.appendChild(txt);
      sum.appendChild(li);
    });
    const sw = $('formSwings'); sw.innerHTML = '';
    formList.forEach(function (i) {
      const c = state.clips[i], li = el('li'), b = el('button');
      b.type = 'button';
      b.appendChild(el('span', '', c.label + (c.at != null ? '（' + fmt(c.at) + '）' : '')));
      if (c.form) {
        const ng = c.form.result.items.filter(function (it) { return it.level === 'ng'; }).length;
        const wn = c.form.result.items.filter(function (it) { return it.level === 'warn'; }).length;
        b.appendChild(el('span', ng || wn ? 'ngs' : 'allok', ng || wn ? [ng ? '× ' + ng : '', wn ? '△ ' + wn : ''].filter(Boolean).join(' ') : 'すべて ○'));
        b.addEventListener('click', function () { showFormDetail(c); });
      } else {
        b.appendChild(el('span', 'ngs', '調べられませんでした'));
        b.disabled = true;
      }
      li.appendChild(b);
      sw.appendChild(li);
    });
    $('formTitle').textContent = 'フォームチェック・' + done.length + ' スイングのまとめ';
    $('formSheet').hidden = false;
    $('formSheet').querySelector('.sheet').scrollTop = 0;
  }
  $('formBack').addEventListener('click', showFormSummary);
  $('formClose').addEventListener('click', function () { $('formSheet').hidden = true; });

  // 選んでいるスイングを全部調べる（調べたものは覚えておく）。1 本だけなら詳細を、2 本以上ならまとめを出す
  $('formBtn').addEventListener('click', async function () {
    if (!window.GolfPose) return;
    stopPreview(); $('srcVideo').pause();
    formList = [];
    state.clips.forEach(function (c, i) { if (c.on && c.at != null) formList.push(i); });
    if (!formList.length) return;
    const todo = formList.filter(function (i) { return !state.clips[i].form && !state.clips[i].formFailed; });
    if (todo.length) {
      startProgress('骨格を調べています', false);
      const t0 = performance.now();
      for (let n = 0; n < todo.length; n++) {
        const c = state.clips[todo[n]];
        try {
          c.form = await poseClip(c, function (r) {
            const done = (n + r) / todo.length, sec = (performance.now() - t0) / 1000;
            const left = done > 0.05 && sec > 5 ? sec * (1 - done) / done : 0;
            setProgress(done, '骨格を調べています（' + (n + 1) + ' / ' + todo.length + ' スイング' + (left ? '・残り約 ' + (left < 90 ? Math.ceil(left / 10) * 10 + ' 秒' : Math.ceil(left / 60) + ' 分') : '') + '）');
          });
        } catch (e) {
          console.error(e);
          c.formFailed = e.message || String(e);
          if (formList.length === 1) { showError('フォームチェックできませんでした: ' + c.formFailed); return; }
        }
      }
      releaseWake();
      show('stepReview');
    }
    renderClips();   // 一覧に結果の印を出す
    const ok = formList.filter(function (i) { return state.clips[i].form; });
    if (!ok.length) {
      const why = formList.map(function (i) { return state.clips[i].formFailed; }).filter(Boolean)[0] || '';
      showError('フォームチェックできませんでした（全身が写るように撮ってください）' + (why ? ': ' + why : ''));
      return;
    }
    if (formList.length === 1) showFormDetail(state.clips[ok[0]]);
    else showFormSummary();
  });

  // アプリは 1 つのモード専用: Tennis Replay はテニス、Golf Replay（apps/golf-app、<html data-app="golf">）はゴルフ。
  // ?mode=tennis / ?mode=golf（Tennis Replay・Golf Replay の案内ページからのリンク）もそのモードだけで使う
  const askTennis = /[?&]mode=tennis\b/.test(location.search);
  const askGolf = !askTennis && (/[?&]mode=golf\b/.test(location.search) || document.documentElement.dataset.app === 'golf');
  if (askTennis) document.documentElement.classList.add('tennis-link');   // 案内から来たらモードの切り替えを出さない
  if (askGolf) document.documentElement.classList.add('golf-link');
  const native = document.documentElement.classList.contains('native-app');
  setMode(askGolf ? 'golf' : native || askTennis ? 'tennis' : load('cut.mode') === 'tennis' ? 'tennis' : 'golf');
  home();
})();
