/* 切り出した動画をもう一度読む・切るときに、時刻がずれないか。
   切り出した動画には区間ごとの編集リストがあり、見せないコマが残っている。最初の 1 つしか見ていなかったとき、
   IMG_0131 を切り出した 15 分の動画をもう一度切ると、切る場所が後半で約 40 秒ずれた（2026-12-22）。
   動画は使わず、中身が「元の番号」だけの MP4 を組み立てて、出てきたサンプルの番号と時刻を照らす */
const path = require('path'), MP4 = require(path.join(__dirname, '../cut/mp4.js'));
let bad = 0;
const check = function (name, ok, msg) { console.log((ok ? '  ok   ' : '  FAIL ') + name + (msg ? ': ' + msg : '')); if (!ok) bad++; };
const reader = function (b) { return { size: b.length, read: async function (o, n) { return b.slice(o, o + n); } }; };
const writer = function () {
  let b = new Uint8Array(0);
  return { get position() { return b.length; }, bytes: function () { return b; },
    write: async function (x) { const c = new Uint8Array(b.length + x.length); c.set(b); c.set(x, b.length); b = c; },
    patch: async function (o, x) { b.set(x, o); } };
};
// 30 コマ/秒・GOP 30・B フレームあり（表示の順は 0 2 1 4 3 …）、音声 1024/22050 秒ごと。中身は [種類, 番号]
function source(sec) {
  const n = sec * 30, m = Math.floor(sec * 22050 / 1024), size = 8;
  const file = new Uint8Array((n + m) * size), dv = new DataView(file.buffer);
  const box8 = function (type, len) { const b = new Uint8Array(len); new DataView(b.buffer).setUint32(0, len); for (let i = 0; i < 4; i++) b[4 + i] = type.charCodeAt(i); return b; };
  const track = function (kind, cnt, base, ts, dur, handler) {
    const t = { handler: handler, codec: kind ? 'mp4a' : 'avc1', timescale: ts, count: cnt, sizes: new Uint32Array(cnt).fill(size), offsets: new Float64Array(cnt), durs: new Uint32Array(cnt).fill(dur),
      cts: null, sync: null, times: new Float64Array(cnt), frameSec: dur / ts, duration: cnt * dur / ts, offsetSec: 0, language: 0, matrix: new Uint8Array(36), widthRaw: 0, heightRaw: 0,
      hdlrBox: null, mhdBox: box8(kind ? 'smhd' : 'vmhd', kind ? 16 : 20), dinfBox: box8('dinf', 8), stsdBox: null };
    const h = box8('hdlr', 32); for (let i = 0; i < 4; i++) h[16 + i] = handler.charCodeAt(i); t.hdlrBox = h;
    const sd = box8('stsd', 32); for (let i = 0; i < 4; i++) sd[20 + i] = t.codec.charCodeAt(i); sd[15] = 1; sd[19] = 16; t.stsdBox = sd;
    for (let i = 0; i < cnt; i++) { t.offsets[i] = base + i * size; dv.setUint32(base + i * size, kind); dv.setUint32(base + i * size + 4, i); t.times[i] = i * dur / ts; }
    return t;
  };
  const v = track(0, n, 0, 600, 20, 'vide'), a = track(1, m, n * size, 22050, 1024, 'soun');
  v.sync = new Uint8Array(n); v.cts = new Int32Array(n);
  for (let i = 0; i < n; i++) { v.sync[i] = i % 30 === 0 ? 1 : 0; const g = i % 30; v.cts[i] = g === 0 ? 20 : g % 2 ? (g === 29 ? 20 : 40) : 0; }
  return { file: file, info: { ftyp: null, video: v, audio: a, duration: sec } };
}
// 見えるサンプルの [再生の時刻, 元の時刻]
function shown(file, t, src) {
  const out = [], dv = new DataView(file.buffer, file.byteOffset);
  for (let i = 0; i < t.count; i++) {
    if (t.hidden && t.hidden[i]) continue;
    const id = dv.getUint32(t.offsets[i] + 4), pts = t.times[i] + (t.cts ? t.cts[i] / t.timescale : 0);
    out.push([pts, src.times[id] + (src.cts ? src.cts[id] / src.timescale : 0)]);
  }
  return out;
}
// 再生の時刻 → 元の時刻
const back = function (segs) { return function (t) { for (const s of segs) { const d = s[1] - s[0]; if (t < d) return s[0] + t; t -= d; } return null; }; };
const total = function (segs) { return segs.reduce(function (x, s) { return x + s[1] - s[0]; }, 0); };
function compare(name, file, info, src, f, len) {
  check(name + ' の長さ', Math.abs(info.duration - len) < 0.08, info.duration.toFixed(3) + ' / ' + len.toFixed(3));
  [['映像', info.video, src.video, 0.04], ['音声', info.audio, src.audio, 0.06]].forEach(function (r) {
    let worst = 0, n = 0;
    // 区間の継ぎ目の 1 コマは前後どちらとも取れるので、継ぎ目から 0.06 秒は見ない
    shown(file, r[1], r[2]).forEach(function (p) { if (p[0] < 0.06 || p[0] > len - 0.06) return; const x = f(p[0] - 0.06), y = f(p[0]), z = f(p[0] + 0.06); if (y === null || Math.abs(z - x - 0.12) > 1e-6) return; n++; worst = Math.max(worst, Math.abs(p[1] - y)); });
    check(name + ' の' + r[0], n > 50 && worst <= r[3], n + ' 個・ずれ 最大 ' + worst.toFixed(3) + ' 秒');
    let mono = true; for (let i = 1; i < r[1].count; i++) if (r[1].times[i] < r[1].times[i - 1] - 1e-9) mono = false;
    check(name + ' の' + r[0] + 'の時刻が前から順', mono);
  });
}
(async function () {
  const S = source(120), A = [], W = writer();
  for (let i = 0; i < 12; i++) A.push([3.37 + i * 9.41, 3.37 + i * 9.41 + 4.63]);
  await MP4.mux(reader(S.file), S.info, A, W);
  const f1 = W.bytes(), i1 = await MP4.parse(reader(f1)), b1 = back(A);
  compare('1 回目', f1, i1, S.info, b1, total(A));
  // つなぎ目をまたぐ区間・またがない区間
  const B = [[1.2, 3.1], [3.9, 6.2], [8.5, 15.05], [30.4, 33.3], [44.7, 52.9]], W2 = writer();
  await MP4.mux(reader(f1), i1, B, W2);
  const f2 = W2.bytes(), i2 = await MP4.parse(reader(f2)), b2 = back(B);
  compare('2 回目', f2, i2, S.info, function (t) { const x = b2(t); return x === null ? null : b1(x); }, total(B));
  console.log(bad ? bad + ' FAIL' : 'ALL OK'); process.exit(bad ? 1 : 0);
})();
