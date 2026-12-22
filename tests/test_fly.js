// 飛んでいるボールの軌跡（FlyScan.c）と、それで区間を直す処理（Detect.withFlights）。合成した絵と区間で確かめる
const { execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
global.self = global;
const D = require('../cut/detect.js');
let bad = 0;
const check = (n, ok, d) => { console.log((ok ? '  ok   ' : '  NG   ') + n + ': ' + d); if (!ok) bad++; };

// 1) C: 灰色の背景に、飛ぶ球（小さい点）と歩く人（大きい四角）
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fly-')), bin = path.join(dir, 'fly');
execFileSync('cc', ['-O2', '-o', bin, path.join(__dirname, 'public/fly/flymain.c'), path.join(__dirname, '../apps/cut-app/ios/App/App/FlyScan.c'), '-lm']);
const W = 960, H = 540, N = 60, raw = Buffer.alloc(W * H * N, 90);
const box = (f, x, y, w, h, v) => { for (let j = Math.round(y); j < y + h; j++) for (let i = Math.round(x); i < x + w; i++) if (i >= 0 && i < W && j >= 0 && j < H) raw[f * W * H + j * W + i] = v; };
for (let f = 0; f < N; f++) {
  box(f, 200 + f * 3, 250, 60, 160, 30);
  if (f >= 10 && f < 40) box(f, 480 + (f - 10) * 5, 100 + (f - 10) * 4, 4, 4, 220);
}
const tr = JSON.parse(execFileSync(bin, [W, H, 30, 100].map(String), { input: raw, maxBuffer: 1e8 }));
const b = tr.filter((r) => r[2] >= 20)[0];
check('ball track found', !!b && Math.abs(b[0] - 100.33) < 0.1 && Math.abs(b[1] - 101.3) < 0.1 && Math.abs(b[3][0] * W - 482) < 8, JSON.stringify(b && b.slice(0, 3)));
check('walking person is not a ball', tr.filter((r) => r[3][1] * H > 260 && r[2] >= 7).length === 0, tr.length + ' 本');
const still = JSON.parse(execFileSync(bin, [W, H, 30, 0].map(String), { input: Buffer.alloc(W * H * 10, 90) }));
check('still picture has no track', still.length === 0, still.length + ' 本');

// 2) 区間を直す
const court = [[0.1, 0.9], [0.9, 0.9], [0.65, 0.3], [0.35, 0.3]];
const fl = (t, x) => { const p = []; for (let i = 0; i < 15; i++) p.push((x || 0.45) + i * 0.008, 0.2 + i * 0.01); return [t, t + 0.5, 15, p]; };
const clips = [{ start: 20, end: 28, hits: 4 }, { start: 50, end: 53, hits: 1 }, { start: 70, end: 80, hits: 5 }];
const F = [fl(19.3), fl(22), fl(24), fl(28.3), fl(72), fl(75), fl(51, 0.02)];
const r = D.withFlights(clips, F, court);
check('start goes back to the serve', Math.abs(r[0].start - 18.3) < 0.01, r[0].start);
check('end follows the last flight', Math.abs(r[0].end - 30.3) < 0.01, r[0].end);
check('one noise without a ball is dropped (neighbour court ignored)', r.length === 2, r.map((c) => c.start).join(' '));
check('too few flights: unchanged', D.withFlights(clips, F.slice(0, 3), court) === clips, 'そのまま');
// 3) アプリがコートの 4 隅を同じ座標（1920×1080）で渡しているか
const app = fs.readFileSync(path.join(__dirname, '../cut/app.js'), 'utf8');
check('app passes corners as 1920x1080', /withFlights\(clips, state\.fly, state\.courtPx && state\.courtPx\.map\(function \(p\) \{ return \[p\[0\] \/ 1920, p\[1\] \/ 1080\]/.test(app), 'cut/app.js');
console.log(bad ? 'test_fly: NG' : 'test_fly: OK');
process.exit(bad ? 1 : 0);
