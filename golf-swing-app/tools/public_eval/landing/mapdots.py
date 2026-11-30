"""New dots on SwingVision's shot map (one dot per shot, drawn where the ball landed): time, court position, filled (in) / ring (out).
Map geometry (same in every video, crop 300x360 at x=1620, y=0): baselines y 63.5 / 305, net 184.5, centre x 148.5,
0.0601 m/px across, 0.0982 m/px along. Court coords: x lateral (m, + right as seen on the map), y from the bottom baseline (m)."""
import sys, os, subprocess, json, numpy as np
from collections import deque
from scipy import ndimage
vid = sys.argv[1]; D = os.path.dirname(os.path.abspath(__file__))
url = 'https://huggingface.co/datasets/BrianGuo/Tennis_Data/resolve/main/%s.mp4' % vid
W, H, FPS, K = 300, 360, 5, 7
X0, Y0, Y1, SX, SY = 148.5, 63.5, 305.0, 0.0601, 0.0982
roi = np.zeros((H, W), bool); roi[40:330, 30:270] = True          # the court drawing and a margin for out balls
p = subprocess.Popen(['ffmpeg', '-v', 'error', '-i', url, '-an', '-vf', 'fps=%d,crop=%d:%d:1620:0' % (FPS, W, H), '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], stdout=subprocess.PIPE)
buf = deque(); ref = None; dots = []; i = 0
st = ndimage.generate_binary_structure(2, 2)
def dotlike(a):  # saturated colour or bright white
    mx, mn = a.max(2), a.min(2); return (((mx - mn) > 70) & (mx > 110)) | (mn > 200)
while True:
    b = p.stdout.read(W * H * 3)
    if len(b) < W * H * 3: break
    buf.append(np.frombuffer(b, np.uint8).reshape(H, W, 3).astype(np.int16)); i += 1
    if len(buf) < K: continue
    f = buf[0]
    stable = all(np.abs(f - g).max(2)[roi].mean() < 3 for g in list(buf)[1:])
    if stable:
        if ref is None: ref = f
        else:
            ch = (np.abs(f - ref).max(2) > 60) & dotlike(f) & roi
            lab, n = ndimage.label(ch, st)
            for k in range(1, n + 1):
                m = lab == k; area = int(m.sum())
                if area < 18 or area > 400: continue
                ys, xs = np.nonzero(m); cy, cx = ys.mean(), xs.mean()
                r = max(xs.max() - xs.min(), ys.max() - ys.min()) / 2 + 0.5
                fill = area / (np.pi * r * r)
                dots.append(dict(t=round((i - K) / FPS, 2), cx=round(float(cx), 1), cy=round(float(cy), 1), area=area,
                                 filled=bool(fill > 0.55), x=round(float((cx - X0) * SX), 2), y=round(float((Y1 - cy) * SY), 2)))
            ref = f
    buf.popleft()
p.wait()
json.dump(dots, open(os.path.join(D, 'dots_%s.json' % vid), 'w'))
print(vid, 'dots', len(dots), 'filled', sum(d['filled'] for d in dots), flush=True)
