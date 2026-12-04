// findBounces (cut/overlay.js) on the CourtSide benchmark ball tracks (no video): writes preds_<mode>/<clip>.json
// usage: node run.js nohit|gthit <benchmark checkout>   (gthit: ground-truth hit times stand in for the app's hit sounds)
const fs = require('fs'), path = require('path');
const O = require(path.join(__dirname, '..', '..', '..', 'cut', 'overlay.js'));
const X = process.argv[3] + '/data';
const W = __dirname, mode = process.argv[2] || 'nohit';
const C = JSON.parse(fs.readFileSync(path.join(W, 'court.json')));
fs.mkdirSync(path.join(W, 'preds_' + mode), { recursive: true });
for (const clip of Object.keys(C)) {
  const d = JSON.parse(fs.readFileSync(`${X}/fixtures/${clip}_event.json`));
  const gt = JSON.parse(fs.readFileSync(`${X}/gt/${clip}.events_gt.json`));
  const fps = d.fps, tr = [];
  d.kalman_centers.forEach((p, i) => { if (p && d.kalman_is_real[i]) tr.push([i / fps, p[0], p[1]]); });
  const court = O.courtFromCorners(C[clip].corners);
  const hits = mode === 'gthit' ? gt.events.filter((e) => e.label === 'H').map((e) => ({ t: e.frame / fps, loud: true })) : [];
  const b = O.findBounces(tr, court, hits);
  fs.writeFileSync(path.join(W, `preds_${mode}/${clip}.json`), JSON.stringify(b.map((x) => ({ frame: Math.round(x.t * fps), call: x.call }))));
}
