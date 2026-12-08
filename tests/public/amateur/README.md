# ポイントの切り出し: 公開のアマチュア動画（いろいろな撮り方）

アプリと同じ流れ（`Play.analyze` を Chromium で動かし、`cut/app.js` と同じ外し方）で切り出し、正解と比べる。動画は入れない（作業用のフォルダ `DATA` に置く）。

| 動画 | 撮り方 | 正解 |
|---|---|---|
| BrianGuo/Tennis_Data（MIT）002 | ベースライン後ろのフェンス・やや高い（SwingVision） | 画面のスコア表示が出ている間 = サーブ〜ポイント終わり。次も同じスコアならフォルト（`svtruth.py`） |
| icanhcorpse/tennis-barokah GH010279・GH010327 | コートの角・低い・GoPro の広角（室内） | まだ（目で付ける） |
| icanhcorpse/tennis-barokah IENUGR001_10251120_C001 | ベースライン後ろ・人の目の高さ・ダブルス | まだ |

2026-12-08 の結果（002、27 ポイント・フォルト 14）:

| 方法 | 始まり・終わりとも合う | 見逃し | 余分 | 長さ（正解の何倍） |
|---|---|---|---|---|
| アプリ（映像） | 25 | 0 | 2 | 1.28 |
| 音だけ | 10 | 1 | 10 | 2.04 |

- GoPro の 2 本は、コートが見つからず（広角で線が曲がる）、打球音もほとんど取れない（1 個・0 個）→ 何も切り出せない
- 人の目の高さ・ダブルスの 1 本は、コートは見つかるが 3 区間だけ

```
cd $DATA && sh <repo>/tests/public/amateur/prep.sh <動画の URL> sv002   # 960x540 の映像と音（v/）
node <repo>/tests/public/amateur/hits.js sv002 && python3 <repo>/tests/public/amateur/svtruth.py sv002
DATA=$DATA node <repo>/tests/public/amateur/run.js sv002 && DATA=$DATA node <repo>/tests/public/amateur/score.js sv002
```
