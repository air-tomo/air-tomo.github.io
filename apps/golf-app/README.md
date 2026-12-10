# Golf Replay（iOS / Android）

公開中のページ `cut/` のゴルフモードを [Capacitor](https://capacitorjs.com/) でアプリにしたもの。作りは `apps/cut-app`（Tennis Replay）と同じで、
`npm run build` が `cut/` を `www/` にコピーし、`<html data-app="golf">` を付けてゴルフ固定にし、アプリ用の `native.js` を足す。

- 中身: 打球音でスイングを切り出す（打球の 3 秒前〜2 秒後）、フォームチェック（骨格と理想の位置、`cut/golfpose.js`）、球筋（β、`cut/golftrace.js`）
- 骨格検出の MediaPipe とモデルは `npm run build` が `www/vendor/mediapipe/` に入れる（モデルは初回のビルドでダウンロード）。アプリは外部に通信しない
- Android テスト版（apk）: `npm ci && npm run android && (cd android && ./gradlew assembleDebug)`（JDK 21・Android SDK 36）
  → `android/app/build/outputs/apk/debug/app-debug.apk`
- iOS: Mac で `npm ci && npm run ios && npx cap open ios` → Xcode で Signing & Capabilities の Team を選ぶ。バンドル ID は `io.github.airtomo.golfreplay`
- iOS では写真ライブラリから動画を変換せずに受け取る（`ios/App/App/SceneDelegate.swift` の VideoPicker）
- ストア掲載文の下書き: `handoff/specs/golf-replay-store.md`、プライバシーポリシー: https://air-tomo.github.io/golf/privacy.html
- アイコンは今は Tennis Replay と同じ（差し替えは別の作業）

撮り方のおすすめ: スマホを三脚・スタンドで固定し、飛球線の後ろか体の正面から、頭からクラブの先まで入るように音ありで撮る。
