# ポイントではない区間を見分ける式（cut/detect.js の REAL）を学習する。
# 使い方: python3 net_real.py 表.json
#   表.json = [{"g": 会場, "x": Detect.netRealInputs の 32 個の値, "y": 1 本物 / 0 余計}, …]
#   x の P は、その会場を抜いて学習した netScores の点を使う（学習に使った会場の点だと高く出すぎる）。動画と正解は公開しない。
import json
import sys

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

rows = json.load(open(sys.argv[1]))
g = np.array([r['g'] for r in rows])
x = np.array([r['x'] for r in rows], float)
y = np.array([r['y'] for r in rows])


def fit(a, b):
    m = make_pipeline(StandardScaler(), LogisticRegression(C=0.03, max_iter=3000)).fit(a, b)
    w = m[1].coef_[0] / m[0].scale_
    return m[1].intercept_[0] - (w * m[0].mean_).sum(), w


out = np.zeros(len(y))   # 会場を 8 組に分け、抜いた会場で確かめる
names = np.random.RandomState(3).permutation(sorted(set(g)))
for k in range(8):
    t = np.isin(g, names[k::8])
    if not t.any():
        continue
    w0, w = fit(x[~t], y[~t])
    out[t] = w0 + x[t] @ w
for th in (-2, -1.5, -1, -0.7, -0.4):
    print(th, '外す: 本物', ((out <= th) & (y == 1)).sum(), '余計', ((out <= th) & (y == 0)).sum())
w0, w = fit(x, y)
print('w0: %.4f,\nw: %s' % (w0, [float('%.4g' % v) for v in w]))
