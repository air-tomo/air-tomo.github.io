// アプリの「修正データを書き出す」で届いた *_corrections.json を読んで、自動の区間がどれだけ合っていたかを測る。
// 本人が直した後の区間（final の on=1）を正解とみなす。動画は使わない。
// usage: node tests/public/corrections/score.js a_corrections.json [b_corrections.json ...]
//   PRE / POST: 始まり・終わりのずれの許容（秒、既定 3 / 4。公開データの採点と同じ）
const fs = require('fs');
const PRE = +(process.env.PRE || 3), POST = +(process.env.POST || 4);

function score(d) {
  const truth = d.final.filter(function (c) { return c[2]; }).map(function (c) { return [c[0], c[1]]; });
  const auto = d.auto.filter(function (c) { return c[2]; }).map(function (c) { return [c[0], c[1]]; });
  const r = { points: truth.length, ok: 0, miss: 0, split: 0, early: 0, late: 0, extra: 0 };
  for (const [s, e] of truth) {
    const m = auto.filter(function (c) { return c[1] > s && c[0] < e; });
    if (!m.length) { r.miss++; continue; }
    if (m.length > 1) { r.split++; continue; }
    const [cs, ce] = m[0];
    const startOk = cs >= s - PRE && cs <= s + 0.5, endOk = ce >= e - 1 && ce <= e + POST;
    if (startOk && endOk) r.ok++;
    else if (!startOk && cs > s + 0.5 || !endOk && ce < e - 1) r.early++;   // 欠けている
    else r.late++;                                                            // 余分に長い
  }
  r.extra = auto.filter(function (c) { return !truth.some(function (t) { return c[1] > t[0] && c[0] < t[1]; }); }).length;
  return r;
}

if (require.main === module) {
  const tot = { points: 0, ok: 0, miss: 0, split: 0, early: 0, late: 0, extra: 0 };
  for (const f of process.argv.slice(2)) {
    const d = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (d.kind !== 'tennis-replay-corrections') { console.log(f, 'skip (kind)'); continue; }
    const r = score(d);
    for (const k in tot) tot[k] += r[k];
    console.log(f, d.low ? 'low' : 'high', d.via || '', JSON.stringify(r));
  }
  console.log('TOTAL', JSON.stringify(tot), tot.points ? (100 * tot.ok / tot.points).toFixed(1) + '%' : '');
}
module.exports = { score };
