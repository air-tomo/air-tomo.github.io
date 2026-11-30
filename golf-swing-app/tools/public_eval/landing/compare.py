"""Our bounces (post.json from runball.py) vs SwingVision's shot-map dots (dots_<vid>.json).
Each dot appears a little after its bounce; pair every dot with the nearest earlier bounce of ours within MAXLAG s.
The map's orientation (which baseline is near the camera, left/right) is chosen as the one that fits best."""
import sys, json, numpy as np
vid, post = sys.argv[1], sys.argv[2]
MAXLAG = float(sys.argv[3]) if len(sys.argv) > 3 else 4.0
dots = []
for d in json.load(open('dots_%s.json' % vid)):          # a dot fades in over a few frames: keep the first of near-identical ones
    if dots and d['t'] - dots[-1]['t'] < 0.8 and abs(d['x'] - dots[-1]['x']) < 1.0 and abs(d['y'] - dots[-1]['y']) < 1.0: continue
    dots.append(d)
P = json.load(open(post))
bs = []
for k, c in P.items():
    for b in c.get('bounces', []):
        if b.get('court') is not None: bs.append((b['t'], b['court'][0], b['court'][1], b.get('call')))
    for b in c.get('predicted', []):
        if b.get('court') is not None: bs.append((b['t'], b['court'][0], b['court'][1], 'PRED'))
bs.sort()
B = np.array([[b[0], b[1], b[2]] for b in bs]) if bs else np.zeros((0, 3))
L = 23.77
def inside(x, y): return abs(x) <= 4.115 and 0 <= y <= L
def run(sx, flip, lag_lo=0.0, verbose=False):
    pairs = []
    for d in dots:
        x = sx * d['x']; y = (L - d['y']) if flip else d['y']
        m = (B[:, 0] <= d['t'] - lag_lo) & (B[:, 0] >= d['t'] - MAXLAG) if len(B) else []
        if not len(B) or not m.any(): continue
        cand = B[m]; j = np.argmin(np.hypot(cand[:, 1] - x, cand[:, 2] - y))
        pairs.append((d, cand[j], x, y))
    if not pairs: return None
    dx = np.array([p[1][1] - p[2] for p in pairs]); dy = np.array([p[1][2] - p[3] for p in pairs])
    dist = np.hypot(dx, dy)
    agree = np.mean([inside(p[1][1], p[1][2]) == p[0]['filled'] for p in pairs])
    r = dict(sx=sx, flip=flip, dots=len(dots), paired=len(pairs), med_dist=round(float(np.median(dist)), 2),
             within1m=round(float(np.mean(dist < 1.0)), 2), within2m=round(float(np.mean(dist < 2.0)), 2),
             med_dx=round(float(np.median(dx)), 2), med_dy=round(float(np.median(dy)), 2),
             in_out_agree=round(float(agree), 2), lag_med=round(float(np.median([p[0]['t'] - p[1][0] for p in pairs])), 2))
    if verbose: print(json.dumps(r))
    return r, pairs
best = None
for sx in (1, -1):
    for flip in (False, True):
        r = run(sx, flip)
        if r and (best is None or r[0]['med_dist'] < best[0]['med_dist']): best = r
        if r: print('orientation sx=%d flip=%s: median distance %.2f m, paired %d' % (sx, flip, r[0]['med_dist'], r[0]['paired']))
print('our bounces', len(B), 'dots', len(dots))
print('BEST', json.dumps(best[0]))
json.dump([dict(dot=p[0], ours=list(map(float, p[1])), dx=float(p[1][1] - p[2]), dy=float(p[1][2] - p[3])) for p in best[1]],
          open('pairs_%s.json' % vid, 'w'))
