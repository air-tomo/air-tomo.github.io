"""F1 of a small ball model (train_crops.py, .pt) against ball positions checked by eye (tests/data/*_ball_truth.json).

  python3 eval_truth.py TRUTH.json FRAMES_DIR MODEL.pt [MODEL2.pt ...] [--y0 8 --h 1072] [--tol 4]

FRAMES_DIR/w<T0>/0001.jpg ... : the frames of each window, decoded as `ffmpeg -ss T0 -i VIDEO -vf fps=30 -q:v 2` (file k = frame k-1).
Only frames listed in the truth are scored (every one has a visible ball): TP = the model's peak within TOL px,
FP = a peak farther away, FN = no peak.  precision = TP/(TP+FP), recall = TP/(TP+FN).
Also prints the time per frame (CPU / MPS, the full-width y0..y0+h band).
--mask x0,y0,x1,y1 (repeatable, full-frame pixels) zeroes the heat there before the peak is taken: for burned-in graphics that the
app's own input never has (e.g. the SwingVision overlay in the BrianGuo videos: --mask 1620,0,1920,480 --mask 0,0,460,230 --mask 1400,930,1920,1080).
"""
import argparse, json, os, time
import cv2, numpy as np, torch
from train_small import SmallNet, peak

ap = argparse.ArgumentParser()
ap.add_argument("truth"); ap.add_argument("frames"); ap.add_argument("models", nargs="+")
ap.add_argument("--y0", type=int, default=8); ap.add_argument("--h", type=int, default=1072)
ap.add_argument("--tol", type=float, default=4.0); ap.add_argument("--thr", type=float, default=0.5)
ap.add_argument("--device", default="cpu")
ap.add_argument("--mask", action="append", default=[], help="x0,y0,x1,y1 in full-frame pixels")
a = ap.parse_args()
T = json.load(open(a.truth))
for path in a.models:
    m = SmallNet(); m.load_state_dict(torch.load(path, map_location="cpu", weights_only=True)); m.eval().to(a.device)
    tp = fp = fn = 0; dist = []; t_run = 0.0; n_run = 0
    for t0, frames in T["windows"].items():
        d = os.path.join(a.frames, "w" + t0)
        for i, (x, y) in sorted(((int(k), v) for k, v in frames.items())):
            ring = [cv2.imread(os.path.join(d, "%04d.jpg" % (j + 1)))[a.y0:a.y0 + a.h] for j in (i - 2, i - 1, i)]
            inp = np.concatenate([ring[2], ring[1], ring[0]], 2).astype(np.float32).transpose(2, 0, 1)[None] / 255
            s = time.time()
            with torch.no_grad(): heat = torch.sigmoid(m(torch.from_numpy(inp).to(a.device)))[0].cpu().numpy()
            t_run += time.time() - s; n_run += 1
            for r in a.mask:
                x0, y0, x1, y1 = map(int, r.split(","))
                heat[max(0, y0 - a.y0):max(0, y1 - a.y0), x0:x1] = 0
            q = peak(heat, a.thr)
            if q is None: fn += 1; continue
            e = float(np.hypot(q[0] - x, q[1] + a.y0 - y)); dist.append(e)
            if e <= a.tol: tp += 1
            else: fp += 1
    p = tp / max(1, tp + fp); r = tp / max(1, tp + fn); f1 = 2 * p * r / max(1e-9, p + r)
    hit = [e for e in dist if e <= a.tol]
    print(json.dumps({"model": path, "mask": a.mask, "frames": tp + fp + fn, "tp": tp, "fp": fp, "fn": fn, "precision": round(p, 3), "recall": round(r, 3),
                      "f1": round(f1, 3), "median_err_px_of_hits": round(float(np.median(hit)), 2) if hit else None,
                      "ms_per_frame_%s_1920x%d" % (a.device, a.h): round(1000 * t_run / max(1, n_run), 1)}))
