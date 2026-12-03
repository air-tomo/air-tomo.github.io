# テスト

`bash tests/run_all.sh` でまとめて動く（数十秒）。main への push でも GitHub Actions（`.github/workflows/tests.yml`）が動く。

| テスト | 何を確かめるか |
|---|---|
| `golf-swing-app/tools/court3d/test_rally.js` | 試合解析（バウンド・IN/OUT・サーブ・ポイント）がブラウザ版と Python 版で同じ（IMG_0131 の 56 クリップ・41 ポイント） |
| `tests/test_cut.py` | 打球音の切り出しがブラウザ版と Python 版で同じ（5 本）／1 つの区間に 2 ポイント以上入らない・正解との IoU（IMG_1127・IMG_4562）／IMG_1127 の正解 19 ポイントを取りこぼし 0・余計 0／IMG_0131 のサーブを全部含む／IMG_4562・IMG_8428 の正解（Claude が付けた・人未確認）で取りこぼし 0・余計が増えていない |
| `tests/test_landing.py` | 落下位置が、60 fps で測ったボールの一番下と合う（33 点、ずれ 0.2m 以内）／画面外の落下予測の誤差 |
| `tests/test_motion.js` | 人の動きのない区間（チェンジコート・空のコート）をキーフレームで見つける: 止まった区間は外し、人が動く区間は残し、25 秒より長い区間は判断しない |
| `tests/test_app.js` | アプリの中身を本物のブラウザで: 撮り方ガイド → 動画選択 → 検出 → 書き出し（ファイル選択と iOS の URL 読みの両方） |

データ（`tests/data/`）は音量の包絡線と、目で確かめた正解・測定値だけ。試合の動画そのものは入れない（公開リポジトリのため）。
`BrianGuo011_ball_truth.json` はボール位置の正解（301 コマ、Claude が目で確認・人未確認）。`golf-swing-app/tools/court3d/eval_truth.py` で小さいモデルの F1 を測る。
新しい試合で正解を作ったら `tests/data/<動画名>_truth.json` を足し、`test_cut.py` に採点を足す。

## 公開データでの評価（ネットが要る・CI では動かさない）

| スクリプト | 何を測るか | 結果（2026-12-03） |
|---|---|---|
| `tests/public/eval_bounces.py` | TrackNet の公開テニスデータ（10 試合・95 クリップ・バウンド 523 個）で、`cut/overlay.js` のバウンド検出と IN/OUT。コートは autoCourt で自動（8 試合で取れた） | 打球の時刻あり F1 0.95（P 0.95・R 0.94、前の版 0.63）、なし 0.90。見つけたバウンドの IN/OUT の一致 0.99。正解は visibility 2（一部隠れ）も含め、0.15 秒以内の二重ラベルは 1 つにまとめる |

