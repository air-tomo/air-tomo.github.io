# 球を追うモデルの学習し直し

素人の試合の動画で見失う「手前に来た速い球」を、正解を手で付けずに学ぶ。

1. `.github/workflows/iatrack.yml` で、今のモデルの追跡を作る
2. `gap.py`: 途切れ（0.1〜0.6 秒）を、前後の点から 1 本の放物線か、落ちる線と上がる線の交点でつなぐ
3. `label.py`: つないだ位置の近くで、前後 2 コマと違う小さな点に合わせ、なめらかに続くものだけ正解にする
4. `build.py out.npz id[:番号]…`: 途切れのコマ（難しい）と、よく追えているコマ（易しい）を 320x128×3 コマで切り出す
5. `train.py a.npz,b.npz out.pt 手数`: 球の中心は「球」、4 画素より外は「球でない」、その間は使わない。いちばん球らしい背景の点を重めに直す
6. `score.py va.npz out.pt orig`: 基準ごとの見つけた割合・余計な点・一番大きい点の正しさ（学習に使わない会場で測る）
7. `export.py out.pt model_fp16.onnx Ball.mlpackage 2.4`: Web 用と iPhone 用。2.4 は余計な点の数から決めた基準

- 大きくぼやけた正解（ガウス）で全部の級を教える方法は、球があっても言い切れなくなり、見つけた割合が 62% → 10% に落ちた。使わない
- 動画と切り出した画はリポジトリに入れない。学習に使える会場・テスト専用の会場は `docs/tennis-plan.md` の分け方に従う。放送（TrackNet）は評価だけ
- 学習に使った公開の材料: Internet Archive の表示の無い素人の試合と、RacketVision（MIT）

## いまのモデル（ビルド 194）

- 元の重みは 2027-01-01 より前の `cut/bench/model_fp16.onnx`（git の履歴にある）。学習: Internet Archive の試合 16 本・2768 組と RacketVision 1000 組
- 検証（学習に使わない会場）: Norton 2 本・Carmel 1 本
- `train.py`・`score.py`・`export.py` は、元の重みを環境変数 `ORIG` で受け取る: `git show 443d5f1:cut/bench/model_fp16.onnx > orig.onnx`（いまの `cut/bench/model_fp16.onnx` は出力の形が違うので使えない）。続きから学ぶときは `INIT=前の.pt`
