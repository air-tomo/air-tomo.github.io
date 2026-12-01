"""Landing depth error of a small ball model at the hand-measured bounces of IMG_0131 (tests/data/IMG_0131_bounce_bottoms.json).

  python3 eval_landing.py VIDEO MODEL.pt [MODEL2.pt ...]

At each bounce time: the 3 frames (30 fps) ending at the bounce, the model on the full-width band y 300..1004; the peak nearest the
measured ball centre (within 60 px, else the strongest) is put on the ground plane (camera data/IMG_0131_cam.npz, ball centre 0.033 m
above the ground) and its court depth is compared with the measured depth of the ball's lowest pixel (bottom_y).
Same geometry as tests/test_landing.py; only the ball position comes from the model instead of the stored centre.
"""
import json, os, subprocess, sys
import numpy as np, torch
from train_small import SmallNet

HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
video, models = sys.argv[1], sys.argv[2:]
cam = np.load(os.path.join(HERE, "data", "IMG_0131_cam.npz")); K, R, t = cam["K"], cam["R"], cam["t"]
B = json.load(open(os.path.join(ROOT, "tests", "data", "IMG_0131_bounce_bottoms.json")))["bounces"]
Y0, H, W = 300, 704, 1920


def ground(u, v, z=0.033):
    Rt = R.T; C = -Rt @ t; d = Rt @ np.linalg.inv(K) @ np.array([u, v, 1.0]); s = (z - C[2]) / d[2]; return C + s * d


def frames(tb):
    raw = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-ss", "%.4f" % (tb - 2 / 30 - 0.004), "-i", video, "-frames:v", "3",
                          "-vf", "fps=30,scale=%d:1080,crop=%d:%d:0:%d" % (W, W, H, Y0), "-f", "rawvideo", "-pix_fmt", "bgr24", "-"],
                         capture_output=True, check=True).stdout
    return [np.frombuffer(raw[k * W * H * 3:(k + 1) * W * H * 3], np.uint8).reshape(H, W, 3) for k in range(3)]


cache = [frames(b["t"]) for b in B]
for path in models:
    m = SmallNet(); m.load_state_dict(torch.load(path, map_location="cpu", weights_only=True)); m.eval()
    errs, px = [], []
    for b, fr in zip(B, cache):
        x = np.concatenate([fr[2], fr[1], fr[0]], 2).astype(np.float32).transpose(2, 0, 1)[None] / 255
        with torch.no_grad(): hm = torch.sigmoid(m(torch.from_numpy(x)))[0].numpy()
        cand = []
        h2 = hm.copy()
        for _ in range(5):
            j = int(np.argmax(h2)); yy, xx = divmod(j, W); v = float(h2[yy, xx])
            if v < 0.3: break
            cand.append((v, xx, yy + Y0)); h2[max(0, yy - 12):yy + 12, max(0, xx - 12):xx + 12] = 0
        if not cand: errs.append(np.nan); px.append(np.nan); continue
        u0, v0 = b["uv"]
        near = [c for c in cand if np.hypot(c[1] - u0, c[2] - v0) <= 60]
        c = min(near, key=lambda c: np.hypot(c[1] - u0, c[2] - v0)) if near else cand[0]
        px.append(float(np.hypot(c[1] - u0, c[2] - v0))); errs.append(float(ground(c[1], c[2])[1] - b["bottom_y"]))
    e = np.array(errs); ok = ~np.isnan(e)
    print(json.dumps({"model": path, "bounces": len(B), "found": int(ok.sum()),
                      "depth_err_median_m": round(float(np.median(e[ok])), 3), "abs_depth_err_median_m": round(float(np.median(np.abs(e[ok]))), 3),
                      "abs_depth_err_p90_m": round(float(np.percentile(np.abs(e[ok]), 90)), 3),
                      "px_from_stored_centre_median": round(float(np.nanmedian(px)), 2)}))
