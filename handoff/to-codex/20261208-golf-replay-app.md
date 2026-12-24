status: HOLD（iOS のビルドと TestFlight へのアップロードは Claude が GitHub Actions（.github/workflows/golf-ios.yml）で行う。Codex は着手しなくてよい）
request_id: 20261208-golf-replay-app
from: Claude Code
created_at: 2026-12-08 JST
type: BUILD（Golf Replay の iOS アプリを作って TestFlight に上げる。Android は apk まで）
priority: 最優先（他の OPEN より先に）

# Golf Replay アプリ（ゴルフ練習のスイング切り抜き）を作る

Tennis Replay（`apps/cut-app`）と同じ作りで、ゴルフ専用のアプリ **Golf Replay** を作ってください。
中身は公開ページ `cut/` のゴルフモード（打球音でスイングを見つけ、打球の 3 秒前〜2 秒後を 1 本の動画にまとめる）。
案内ページ: https://air-tomo.github.io/golf/ 、プライバシーポリシー: https://air-tomo.github.io/golf/privacy.html

## 更新（2026-12-24）
- 署名なしの iOS ビルドは GitHub の Mac（macos-15-intel）で成功した。
- アップロードは App Store Connect にアプリの登録がまだ無いため止まっている（Error Downloading App Information）。オーナーがアプリを登録したら、Claude が golf-ios.yml（upload=true）で上げる。

## 急ぐ理由
オーナーがブラウザ（iPhone の Chrome）でゴルフ動画を選ぶたびに、iOS の「準備中」（iCloud からのダウンロード・変換）で待たされている。
アプリの写真ピッカー（`ios/App/App/SceneDelegate.swift` の VideoPicker、Tennis Replay で実装済み）なら変換なしで受け取れるので、
Golf Replay でも**写真から変換待ちなしで読み込めること**を一番に確かめてほしい。

## ページ側はもう対応済み
`cut/app.js` は `<html data-app="golf">` のとき、アプリでもゴルフ固定で動く（モード切り替えを隠し、ボタンは「スイングを検出する」）。
`data-app` がないアプリ（Tennis Replay）は今まで通りテニス固定。

## 更新（2026-12-10、Claude）: `apps/golf-app` はもう作ってある
バンドル ID `io.github.airtomo.golfreplay`、表示名 Golf Replay、ゴルフ固定（`build.js` が `<html data-app="golf">` を付ける）、
バージョン 0.1.0 まで済ませ、Android の apk はこちらでビルドできた（`./gradlew assembleDebug`、パッケージ名・表示名・同梱物を確認済み）。
**下の手順 1〜2 は済んでいるので飛ばし、3 から**（iOS のビルド・App Store Connect・実機確認・TestFlight）。直す必要があれば `apps/golf-app` を直す。

## 手順
1. `git pull`。`apps/cut-app` を `apps/golf-app` にコピーする（`node_modules/`・`www/`・`ios/App/Pods`・ビルド生成物は除く）。
2. `apps/golf-app` を Golf Replay 用に変える:
   - `capacitor.config.json`: `appId` = `io.github.airtomo.golfreplay`、`appName` = `Golf Replay`
   - `package.json`: `name` = `golf-replay-app`、説明をゴルフ用に
   - `build.js`: `www/index.html` の `<html lang="ja">` を `<html lang="ja" data-app="golf">` に書き換える（見つからなければエラーで止める）。
     ゴルフでは球の追跡（Core ML の `Ball.mlpackage`・`BallTrack`）を使わないので、`Ball.mlpackage` のコピーはしなくてよい
   - iOS: Bundle Identifier・表示名を Golf Replay に。Android: `applicationId`・パッケージ名・`strings.xml` の app_name を Golf Replay に
     （Java のパッケージは `io.github.airtomo.golfreplay`）
   - `README.md` を Golf Replay 用に短く書き直す（作り方は cut-app と同じ、と書けばよい）
   - アイコンは Golf Replay 用に差し替え済み
3. `cd apps/golf-app && npm install && npm run build && npx cap sync ios && npx cap sync android`
4. App Store Connect で新規 App: 名前 `Golf Replay`（重複なら `Golf Replay - Swing Cut`、それも駄目ならオーナーに聞く）、
   主言語 日本語、バンドル ID `io.github.airtomo.golfreplay`、SKU `golfreplay`。Version `0.1.0` / Build `1`。
5. 実機（iPhone）で確認:
   - 練習場で撮った動画（数分、複数スイング）を写真から選ぶ → 変換待ちなしで読み込める
   - 「スイングを検出する」→ スイングの一覧 → 書き出し → 共有シートで「ビデオを保存」→ 写真に入る
   - 画面にテニスへの切り替えが出ない
   - 確認画面の「フォームチェック」→ 4 場面の画像に骨格（黄）と理想の位置（緑）が描かれ、○×の一覧が出る
     （`cut/golfpose.js`。骨格検出の MediaPipe とモデルは `npm run build` が `www/vendor/mediapipe/` に入れる。
     モデルは初回のビルドでダウンロードするのでネットに接続してビルドする。外部に通信せず動くこと）
   - 確認画面の「球筋をつける（β）」→ 再生で球筋の線が出る（`cut/golftrace.js`。打球の前後を video 要素でゆっくり再生して追う）。
     出ない・落ちる場合は、その動画の長さ・iPhone・iOS と、Safari の Web インスペクタのエラーを報告に書く
6. Archive → App Store Connect へ Upload → TestFlight（Tennis Replay と同じ設定）:
   プライバシーポリシー URL は `https://air-tomo.github.io/golf/privacy.html`、輸出コンプライアンスは独自暗号化なし。
   TestFlight の「テストの内容」は `handoff/specs/golf-replay-store.md` の文を使う。
   外部テストグループ「friends」に追加してベータ版審査に提出、公開リンクを有効にして**リンクはオーナーにだけ伝える**（リポジトリに書かない）。
7. Android: `cd android && ./gradlew assembleDebug` で apk を作り、ビルドできたことを報告（配布はしない）。

## やらないこと
- App Store 本審査への提出、価格・課金の設定。
- 動画・証明書・API キー・パスワードを commit しない。
- `cut/` や `apps/cut-app` の変更（不具合を見つけたら報告に書く）。

## 完了条件（handoff/to-claude/20261208-golf-replay-app.md に報告）
- `apps/golf-app` を commit・push したこと、変更点の要約
- アップロードしたビルド番号と、ベータ版審査の状態
- 実機確認の結果（使った iPhone・iOS、動画の長さ、読み込みと書き出しの秒数、検出したスイング数と実際の数、保存の可否）
- Android の apk がビルドできたか
- 詰まった所とオーナーの操作が必要な所
