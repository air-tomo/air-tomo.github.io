"""Filter raw bounces: (1) on or near the court, (2) not a second bounce of the same ball (< GAP s after a bounce, no hit between)."""
import sys, json, numpy as np
sys.path.insert(0, '' + __import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)), '..', '..', '..') + ''); import swing
d, out = sys.argv[1], sys.argv[2]; XM, YLO, YHI, GAP = [float(x) for x in sys.argv[3:7]]
DRIB = float(sys.argv[7]) if len(sys.argv) > 7 else 99.0   # near a baseline and this long after the last hit: the server bouncing the ball
env = np.load(d + '/env.npy'); h = np.array(swing.detect_hits(env, 7, 0.3)[0])
R = json.load(open(d + '/raw_bounces.json')); res = {}
for k, v in R.items():
    keep = []
    for b in sorted(v['bounces'], key=lambda b: b['t']):
        x, y = b['court']
        if abs(x) > XM or not (YLO <= y <= YHI): continue
        prev = h[h < b['t'] - 0.05]
        if (y > 22.3 or y < 2.0) and (b['t'] - prev.max() if len(prev) else 99) > DRIB: continue
        if keep and b['t'] - keep[-1]['t'] < GAP and not ((h > keep[-1]['t'] + 0.05) & (h < b['t'] - 0.05)).any(): continue
        keep.append(b)
    res[k] = {'bounces': keep, 'predicted': []}
json.dump(res, open(out, 'w'))
