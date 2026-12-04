# tracker output (run.sh) vs RacketVision ball labels: recall/precision within 12 and 25 px (1920x1080), per clip and pooled
# usage: python3 -I score.py <dir>
import json, glob, csv, subprocess, sys, numpy as np
from fractions import Fraction
D = sys.argv[1]
def fps(n): return float(Fraction(subprocess.check_output(['ffprobe', '-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=r_frame_rate', '-of', 'csv=p=0', f'{D}/{n}.mp4']).decode().strip()))
R = [12, 25]; T = {r: [0, 0, 0] for r in R}; k = 0
for f in sorted(glob.glob(D + '/out/*.track.json')):
    n = f.split('/')[-1][:-11]; J = json.load(open(f)); tr = J['track']; t = np.array([x[0] for x in tr]); F = fps(n); C = {r: [0, 0, 0] for r in R}
    for g in csv.DictReader(open(f'{D}/{n}_ball.csv')):
        tg = int(g['Frame']) / F; i = int(np.argmin(np.abs(t - tg)))
        if abs(t[i] - tg) > 1 / 50: continue          # labels at 60 fps, track on a 30 fps grid
        u, v = tr[i][1], tr[i][2]; vis = int(g['Visibility']) == 1
        for r in R:
            if vis and u is not None and np.hypot(u - float(g['X']), v - float(g['Y'])) <= r: C[r][0] += 1
            elif vis: C[r][1] += 1; C[r][2] += u is not None
            elif u is not None: C[r][2] += 1
    for r in R: T[r] = [a + b for a, b in zip(T[r], C[r])]
    tp, fn, fp = C[12]; k += 1
    print('%-14s R %.2f P %.2f  court %s' % (n, tp / max(1, tp + fn), tp / max(1, tp + fp), 'auto' if J['crop'] != dict(x=320, y=120, w=1280, h=512) else 'none'))
for r in R:
    tp, fn, fp = T[r]; print('%dpx: recall %.2f precision %.2f (tp %d fn %d fp %d) clips %d' % (r, tp / max(1, tp + fn), tp / max(1, tp + fp), tp, fn, fp, k))
