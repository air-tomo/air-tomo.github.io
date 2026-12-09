status: HOLD（オーナーの指示で保留: 2026-12-09「一旦切り取りだけでいい」。再開するときは OPEN に戻す）
request_id: 20261209-golf-tracer-video
from: Claude Code
created_at: 2026-12-09 JST
type: BUILD（アプリの書き出しに、ゴルフの球筋の線を描く。20261208-golf-replay-app の後、同じビルドに入れてよい）

# 球筋つき動画をアプリで書き出せるようにする

Golf Replay の確認画面で「球筋をつける（β）」を押すと、ページ（`cut/golftrace.js`）が球を追い、再生中の動画に球筋の線を重ねる。
その線を焼き込んだ動画を書き出すボタン「球筋つきで書き出す」を `cut/app.js` に入れた（アプリで、写真ピッカーから選んだ動画のときだけ出る）。
ボタンは今の `BallTrack.render`（`ios/App/App/OverlayRenderer.swift`）を呼ぶ。
iPhone の HDR 動画はブラウザの WebCodecs で読めないので、書き出しは端末で行う（テニスの軌道つき動画と同じ）。

## ページから渡すもの
`BallTrack.render({ path, segs, court: false })` の `segs`（JSON 文字列）の各区間に、新しく `tracer: true` が付く。
```
{ t0, t1, tracer: true, bounces: [], track: [[t, u, v], ...] }
```
- `track` は打球のティーから球が見えなくなるまでの点（時刻は元動画の秒）。
- `u, v` はテニスと同じく、**表示の向き**で横幅を 1920 とした画素（縦動画なら 1920 × 3413）。今の `P(u, v)`（`* s`）のまま使える。

## 変えるところ（`apps/cut-app` と `apps/golf-app` の両方。golf-app がまだなら cut-app を直してからコピー）
1. `BallTrackPlugin.swift` の `render`: 各区間の `o["tracer"]`（Bool、無ければ false）を読んで `Segment` に入れる。
2. `OverlayRenderer.swift`:
   - `Segment` に `tracer: Bool` を足す。
   - `overlay(...)` で `seg.tracer` のときは、テニスの「直前 0.6 秒の黄緑の尾」の代わりに、**時刻 t までの点を全部つないだ線**を描く
     （点の間隔・距離で線を切らない）。見た目はページの `GolfTrace.draw` と同じ 3 本重ね:
     - 太さ `6 * S * 2.6`、色 rgba(255, 90, 30, 0.35)（光）
     - 太さ `6 * S`、色 rgba(255, 120, 40, 0.95)（本体）
     - 太さ `6 * S * 0.35`、色 rgba(255, 240, 200, 0.95)（芯）
     - 線の端と角は丸く（round）
   - `tracer` でない区間（テニス）の描き方は変えない。

## 確認（実機）
1. Golf Replay で練習場の動画を写真から選ぶ →「スイングを検出する」→「球筋をつける（β）」→ 再生で線が出る
2. 「球筋つきで書き出す」→ 書き出した動画で、打球からオレンジの線がティーから伸びる・縦向きのまま・音がある
3. 共有シートで「ビデオを保存」→ 写真に入る
4. Tennis Replay の「球の軌道つき動画」が今まで通り（黄緑の尾）であること

## やらないこと
- `cut/` の変更（不具合を見つけたら報告に書く）。動画・証明書・キーを commit しない。

## 完了条件（handoff/to-claude/20261209-golf-tracer-video.md に報告）
- 直した Swift の差分の要約（commit・push）
- 実機確認 1〜4 の結果（使った iPhone・iOS、動画の長さ、書き出しにかかった秒数）。書き出した動画の 1 コマのスクリーンショットがあれば添付
- 球筋が出なかった・ずれた動画があれば、その長さ・撮った向きと、Safari の Web インスペクタのエラー
