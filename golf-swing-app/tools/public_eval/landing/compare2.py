"""Shot-map dots vs our bounces, with a time window: recall (dots we also found), position error, IN/OUT agreement.
Only dots inside the clips that were processed count. Map orientation: bottom = near baseline, no mirror (found by compare.py)."""
import sys, json, numpy as np
vid, post, match = sys.argv[1], sys.argv[2], sys.argv[3]
TW = float(sys.argv[4]) if len(sys.argv) > 4 else 0.6
L = 23.77
dots = []
for d in json.load(open('dots_%s.json' % vid)):
    if dots and d['t'] - dots[-1]['t'] < 0.8 and abs(d['x'] - dots[-1]['x']) < 1.0 and abs(d['y'] - dots[-1]['y']) < 1.0: continue
    dots.append(d)
P = json.load(open(post)); M = json.load(open(match))['clips']
done = [(c['start'], c['end']) for c in M if str(c['clip']) in P and P[str(c['clip'])].get('ball') is not None]
done = [(M[int(k)]['start'], M[int(k)]['end']) for k in P]
dots = [d for d in dots if any(a - 0.3 <= d['t'] - 0.1 <= b + 0.3 for a, b in done)]
B = []
for k, c in P.items():
    for b in c.get('bounces', []) + c.get('predicted', []):
        if b.get('court') is not None: B.append((b['t'], b['court'][0], b['court'][1], b.get('kind', 'pred')))
B.sort(); used = set(); pairs = []
for d in dots:
    best = None
    for j, b in enumerate(B):
        if j in used or abs(b[0] - (d['t'] - 0.1)) > TW: continue
        dist = np.hypot(b[1] - d['x'], b[2] - d['y'])
        if best is None or dist < best[0]: best = (dist, j)
    if best is not None and best[0] < 4.0:
        used.add(best[1]); pairs.append((d, B[best[1]]))
inside = lambda x, y: abs(x) <= 4.115 and 0 <= y <= L
dx = np.array([b[1] - d['x'] for d, b in pairs]); dy = np.array([b[2] - d['y'] for d, b in pairs]); dist = np.hypot(dx, dy)
far = np.array([d['y'] > 11.885 for d, b in pairs])
res = dict(clips=len(done), dots=len(dots), found=len(pairs), recall=round(len(pairs) / max(1, len(dots)), 2),
           ours_total=len(B), ours_unmatched=len(B) - len(used),
           med_err=round(float(np.median(dist)), 2) if len(dist) else None,
           near_med_err=round(float(np.median(dist[~far])), 2) if (~far).any() else None,
           far_med_err=round(float(np.median(dist[far])), 2) if far.any() else None,
           bias_x=round(float(np.median(dx)), 2) if len(dx) else None, bias_y=round(float(np.median(dy)), 2) if len(dy) else None,
           in_out_agree=round(float(np.mean([inside(b[1], b[2]) == d['filled'] for d, b in pairs])), 2) if pairs else None)
print(json.dumps(res))
json.dump([dict(t=d['t'], dot=[d['x'], d['y'], d['filled']], ours=list(b)) for d, b in pairs], open('pairs2_%s.json' % vid, 'w'))
missed = [d for d in dots if not any(d is p[0] for p in pairs)]
print('missed dots (t, x, y):', [(d['t'], d['x'], d['y']) for d in missed][:30])
