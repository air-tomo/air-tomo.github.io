// Golf Replay: cut/（公開中のページ）を www/ にコピーして、アプリ用の native.js を読み込ませる。
// アプリの中身はページと同じなので、cut/ を直せばアプリも同じように直る。
const fs = require('fs'), path = require('path');
const SRC = path.join(__dirname, '..', '..', 'cut'), OUT = path.join(__dirname, 'www');
const FILES = ['index.html', 'app.js', 'detect.js', 'mp4.js', 'worker.js', 'ball.js', 'motion.js', 'overlay.js', 'play.js', 'play_model.js', 'rally_model.js', 'rally_net.js', 'pose_net.js', 'play_model_ball.js', 'golftrace.js', 'golfpose.js'];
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
// Golf Replay ではテニスの球の検出モデルは使わない（apps/cut-app にだけある）
if (fs.existsSync(path.join(__dirname, 'native', 'Ball.mlpackage'))) fs.cpSync(path.join(__dirname, 'native', 'Ball.mlpackage'), path.join(OUT, 'ball', 'Ball.mlpackage'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'vendor'), { recursive: true });
const NM = path.join(__dirname, 'node_modules');
fs.copyFileSync(path.join(NM, 'mp4-muxer', 'build', 'mp4-muxer.js'), path.join(OUT, 'vendor', 'mp4-muxer.js'));
// ゴルフのフォームチェック（cut/golfpose.js）: 骨格検出の MediaPipe Tasks Vision（Apache 2.0）とモデルを端末に入れる。
// モデルは初回のビルドでダウンロードして native/ に置く（リポジトリには入れない）
const MP = path.join(NM, '@mediapipe', 'tasks-vision'), MPO = path.join(OUT, 'vendor', 'mediapipe');
fs.mkdirSync(path.join(MPO, 'wasm'), { recursive: true });
fs.copyFileSync(path.join(MP, 'vision_bundle.mjs'), path.join(MPO, 'vision_bundle.mjs'));
// FilesetResolver.forVisionTasks は既定で vision_wasm_internal.*（モジュール版でない方）だけを使う
for (const f of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm']) fs.copyFileSync(path.join(MP, 'wasm', f), path.join(MPO, 'wasm', f));
const POSE_MODEL = path.join(__dirname, 'native', 'pose_landmarker_full.task');
const POSE_URL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';
let html = fs.readFileSync(path.join(OUT, 'index.html'), 'utf8');
if (!html.includes('native.js')) html = html.replace('<script src="mp4.js"></script>', '<script src="capacitor.js"></script>\n<script src="native.js"></script>\n<script src="mp4.js"></script>');
if (!html.includes('capacitor.js') || !html.includes('native.js')) throw new Error('index.html: could not insert capacitor.js / native.js');
// Golf Replay: アプリの中ではゴルフ固定（cut/app.js が <html data-app="golf"> を見る）
if (!/<html lang="ja">/.test(html)) throw new Error('index.html: <html lang="ja"> が見つかりません');
html = html.replace('<html lang="ja">', '<html lang="ja" data-app="golf">');
fs.writeFileSync(path.join(OUT, 'index.html'), html);
(async function () {
  if (!fs.existsSync(POSE_MODEL)) {
    const r = await fetch(POSE_URL);
    if (!r.ok) throw new Error('骨格のモデルをダウンロードできませんでした: ' + r.status + ' ' + POSE_URL);
    fs.writeFileSync(POSE_MODEL, Buffer.from(await r.arrayBuffer()));
  }
  fs.copyFileSync(POSE_MODEL, path.join(MPO, 'pose_landmarker_full.task'));
  console.log('www/ ready:', fs.readdirSync(OUT).join(', '));
})().catch(function (e) { console.error(e); process.exit(1); });
