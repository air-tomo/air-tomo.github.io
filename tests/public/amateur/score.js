// score.js <id>...: the app's clip rules on out/<id>.json, compared with truth/<id>.json ({points:[[serve,end],...]})
const fs = require('fs'), path = require('path'); global.self = global;
const ROOT = require('path').resolve(__dirname, '../../..'), D = require(ROOT + '/cut/detect.js'), P = require(ROOT + '/cut/play.js');
function envOf(id) { const b = fs.readFileSync(path.join(process.env.DATA || '/tmp/amateur', 'v', id + '.f32')); const pcm = new Float32Array(b.buffer, b.byteOffset, b.length / 4);
  const acc = D.createAccumulator(pcm.length / 22050); D.accumulate(acc, pcm, 0, 0); return D.envelope(acc); }
const st = Object.assign({ skipServePractice: true }, D.TENNIS);
function appClips(r, prep, o) {
  o = o || {};
  const audio = D.tennisClips(prep, st);
  let pl = r.clips, via = 'video';
  if (r.low && !o.noAudio && !o.forceAudio) { via = 'audioLow'; }
  else if (!pl || o.audioOnly) { via = 'audio'; }
  else if (pl.length < 0.3 * audio.count) via = 'audio(few)';
  let C;
  if (via === 'audioLow') C = D.tennisClips(prep, Object.assign({}, st, { weakHits: true, motion: r.motion })).clips.map(c => ({ start: c.start, end: c.end, hits: c.hits, on: !c.fault, fault: c.fault }));
  else if (via !== 'video') C = audio.clips.map(c => ({ start: c.start, end: c.end, hits: c.hits, on: true }));
  else {
    const hits = D.detectHits(prep, st.sensitivity, 0.3).times, dur = prep.duration;
    const src = (r.low || o.forceAudio) && !o.noAudio ? P.withAudio(pl, hits, audio.clips, dur, o.wa) : o.ext ? P.extendEnds(pl, hits, dur, r.motion) : pl;
    C = src.map(c => { const a = Math.max(0, c.start), b = Math.min(dur, c.end); return { start: a, end: b, hits: hits.filter(t => t >= a && t <= b).length, on: !c.fault, fault: c.fault }; });
  }
  C.forEach(c => { if (!c.fault && c.end - c.start >= 45 && c.hits >= 20) c.on = false; });
  let i = 0;
  while (i < C.length) { let j = i; while (j < C.length && C[j].hits <= 2 && (j === i || C[j].start - C[j - 1].start <= 30)) j++;
    const run = C.slice(i, j); if (run.length >= 5 && run.filter(c => c.hits === 1).length >= 4) run.forEach(c => { c.on = false; }); i = Math.max(j, i + 1); }
  // アプリ（app.js playClips）と同じ 1st フォルト外し（低い位置のみ）
  if (via === 'audioLow') for (let k = 0; k + 1 < C.length; k++) {
    const c = C[k];
    if (c.on && !c.fault && c.hits <= 2 && c.end - c.start < 10 && C[k + 1].start - c.start < 10 && C[k + 1].start - c.end >= 3) c.on = false;
  }
  return { via, clips: C.filter(c => c.on) };
}
function evaluate(C, T) {
  const ov = (c, p) => c.end > p[0] && c.start < p[1];
  let ok = 0, lateStart = 0, earlyEnd = 0;
  T.forEach(p => { const m = C.filter(c => ov(c, p)); if (!m.length) return;
    const s = Math.min(...m.map(c => c.start)), e = Math.max(...m.map(c => c.end));
    if (s > p[0] + 0.5) lateStart++; if (e < p[1] - 1) earlyEnd++;
    if (s >= p[0] - 3 && s <= p[0] + 0.5 && e >= p[1] - 1 && e <= p[1] + 4) ok++; });
  const miss = T.filter(p => !C.some(c => ov(c, p))).length, extra = C.filter(c => !T.some(p => ov(c, p))).length;
  const tl = T.reduce((a, p) => a + p[1] - p[0], 0), len = C.reduce((a, c) => a + c.end - c.start, 0);
  return { n: T.length, clips: C.length, ok, miss, lateStart, earlyEnd, extra, x: +(len / tl).toFixed(2) };
}
module.exports = { appClips, evaluate, envOf };
if (require.main === module) {
  const tot = {};
  for (const id of process.argv.slice(2)) {
    const r = JSON.parse(fs.readFileSync(path.join(process.env.DATA || '/tmp/amateur', 'out', id + '.json'))), T = JSON.parse(fs.readFileSync(path.join(__dirname, 'truth', id + '.json'))).points;
    const prep = D.prepare(envOf(id));
    for (const [name, o] of [['app', {}], ['audio', { audioOnly: 1 }], ['video', { noAudio: 1 }], ['video+aud', { forceAudio: 1 }]]) {
      const a = appClips(r, prep, o), e = evaluate(a.clips, T);
      console.log(id.padEnd(10), name.padEnd(10), a.via.padEnd(10), JSON.stringify(e));
      tot[name] = tot[name] || {}; for (const k in e) if (k !== 'x') tot[name][k] = (tot[name][k] || 0) + e[k];
    }
  }
  console.log(JSON.stringify(tot));
}
