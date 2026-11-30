# 公開試合での切り出しの採点

Hugging Face の公開データ（BrianGuo/Tennis_Data、MIT ライセンス、高い位置の固定カメラで撮った 15 試合）で、
打球音による切り出し（`golf-swing-app/tennis.py` = `cut/detect.js`）を採点する。動画はダウンロードせずに読む（ffmpeg が `http_proxy` 経由）。

正解の作り方: この動画には SwingVision のスコア表示が焼き込まれていて、**ショットがあると表示され、プレーが止まると数秒で消える**。
表示されている間をラリーとする。右下のショット表示が白い文字（Feed＝ポイント間にボールを渡す打球）だけの間は除く。

```
export http_proxy=$HTTPS_PROXY
./queue.sh 001 002 003      # 音の包絡線 <vid>_env.npy、スコア表示 <vid>_score.npz、ショット表示 <vid>_panel.npy
python3 truth.py 001 002    # 採点: rallies（正解）・missed（取りこぼし）・false（余計）・kept（残した長さ）
python3 motion.py 001 002   # 各区間の手前のコートの動き（cut/motion.js の基準を決めた）
python3 look.py 001         # 食い違った区間の画像（look_001.jpg）で目で確かめる
```

2026-11-30 の結果（6 試合・本物のラリー 201 区間・余計な区間 51）: 余計な区間の多くはチェンジコート中（隣のコートの打球）と空のコート。
音の大きさでは奥の選手のプレーと区別できない（試した 3 つの調整はどれも本物のポイントを落とした）。
キーフレームで手前のコートの動きを見ると、余計な 51 区間のうち 21 区間を外せて、本物のラリーは落とさない（→ `cut/motion.js`）。
