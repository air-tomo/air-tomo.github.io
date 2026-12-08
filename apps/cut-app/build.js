// cut/（公開中のページ）を www/ にコピーして、アプリ用の native.js を読み込ませる。
// アプリの中身はページと同じなので、cut/ を直せばアプリも同じように直る。
const fs = require('fs'), path = require('path');
const SRC = path.join(__dirname, '..', '..', 'cut'), OUT = path.join(__dirname, 'www');
const FILES = ['index.html', 'app.js', 'detect.js', 'mp4.js', 'worker.js', 'ball.js', 'motion.js', 'overlay.js', 'play.js', 'play_model.js', 'golftrace.js'];
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
for (const f of FILES) fs.copyFileSync(path.join(SRC, f), path.join(OUT, f));
// Capacitor のプラグイン（保存・共有）をまとめた小さなファイル
fs.copyFileSync(path.join(__dirname, 'native.js'), path.join(OUT, 'native.js'));
// registerPlugin などは @capacitor/core（JS 側）にある。端末側が入れるのは土台だけなので、これを読み込まないと
// native.js のプラグイン（写真から変換なしで選ぶ・保存・共有）が一つも動かない
fs.copyFileSync(path.join(__dirname, 'node_modules', '@capacitor', 'core', 'dist', 'capacitor.js'), path.join(OUT, 'capacitor.js'));
// 球の軌道つき動画（β）: アプリではボール検出を端末の Core ML で動かす（ios/App/App/BallTracker.swift）。
// ブラウザ用の ONNX Runtime Web は iPhone では遅すぎてメモリも足りず落ちたので、アプリには入れない
fs.cpSync(path.join(__dirname, 'native', 'Ball.mlpackage'), path.join(OUT, 'ball', 'Ball.mlpackage'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'vendor'), { recursive: true });
const NM = path.join(__dirname, 'node_modules');
fs.copyFileSync(path.join(NM, 'mp4-muxer', 'build', 'mp4-muxer.js'), path.join(OUT, 'vendor', 'mp4-muxer.js'));
let html = fs.readFileSync(path.join(OUT, 'index.html'), 'utf8');
if (!html.includes('native.js')) html = html.replace('<script src="mp4.js"></script>', '<script src="capacitor.js"></script>\n<script src="native.js"></script>\n<script src="mp4.js"></script>');
if (!html.includes('capacitor.js') || !html.includes('native.js')) throw new Error('index.html: could not insert capacitor.js / native.js');
fs.writeFileSync(path.join(OUT, 'index.html'), html);
console.log('www/ ready:', fs.readdirSync(OUT).join(', '));
