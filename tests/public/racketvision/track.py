# cut/ball.js track() in Python (same model, crop, 30 fps grid, ROI search) on a video file -> [[t,u,v|None]]
# usage: python3 track.py <video> <out.json> [corners.json]
import sys, os, json, subprocess, numpy as np, onnxruntime as ort
M = os.environ.get('MODEL') or os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../../cut/bench/model_fp16.onnx')
RW, RH, FPS = 320, 128, 30
def crop_from_corners(px):
    if not px: return dict(x=320, y=120, w=1280, h=512)
    xs = [p[0] for p in px]; ys = [p[1] for p in px]
    x0 = max(0, min(xs) - 120); x1 = min(1920, max(xs) + 120); y0 = max(0, min(ys) - 260); y1 = min(1080, max(ys) + 60)
    w = min(1920, max(640, int(np.ceil((x1 - x0) / 64) * 64))); h = min(1024, max(256, int(np.ceil((y1 - y0) / 64) * 64)))
    x0 = max(0, min(1920 - w, round((x0 + x1 - w) / 2))); y0 = max(0, min(1080 - h, round((y0 + y1 - h) / 2)))
    return dict(x=x0, y=y0, w=w, h=h)
def blob(heat, thr):
    from scipy import ndimage
    lab, n = ndimage.label(heat >= thr, structure=np.ones((3, 3)))
    if n == 0: return None
    sizes = ndimage.sum(np.ones_like(lab), lab, range(1, n + 1)); cs = ndimage.center_of_mass(np.ones_like(lab), lab, range(1, n + 1))
    return [(float(sz), c[1], c[0]) for sz, c in zip(sizes, cs)]
def main():
    vid, out = sys.argv[1], sys.argv[2]; corners = json.load(open(sys.argv[3])) if len(sys.argv) > 3 else None
    c = crop_from_corners(corners); IW, IH = c['w'] // 2, c['h'] // 2
    so = ort.SessionOptions(); th = int(os.environ.get('THREADS', '0'))
    if th: so.intra_op_num_threads = th; so.inter_op_num_threads = 1
    s = ort.InferenceSession(M, so, providers=['CPUExecutionProvider'])
    p = subprocess.Popen(['ffmpeg', '-nostdin', '-v', 'error', '-i', vid, '-vf', f"fps={FPS},crop={c['w']}:{c['h']}:{c['x']}:{c['y']},scale={IW}:{IH}",
                          '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-'], stdout=subprocess.PIPE)
    buf, hist, res, n = [], [], [], 0
    SEL = os.environ.get('SEL', 'near'); DMAX = float(os.environ.get('DMAX', '40')); EVERY = int(os.environ.get('EVERY', '1'))  # app: 2 (15fps)
    LOST = int(os.environ.get('LOST', '1')); lost = 0
    STATIC = int(os.environ.get('STATIC', '0')); still = []; cur = [0]  # app: full-frame search only every 3rd step while lost
    def det(f0, f1, f2, x0, y0, w, h, pred=None):
        inp = np.concatenate([f[y0:y0 + h, x0:x0 + w].transpose(2, 0, 1) for f in (f0, f1, f2)], 0)[None].astype(np.float32) / 255
        heat = s.run(None, {'frames': inp})[0].reshape(h, w)
        thr = 0.5 if heat.dtype == np.float32 and heat.max() <= 1.0 else int(os.environ.get('THR', '128'))
        B = blob(heat, thr)
        if not B: return None
        B = [(sz, x + x0, y + y0) for sz, x, y in B]
        if STATIC:                                   # blobs that stay put for ~0.5 s (ball basket, a ball lying still) are not the ball in play
            for sz, x, y in B:
                e = next((e for e in still if abs(e[0] - x) <= 4 and abs(e[1] - y) <= 4), None)
                if e: e[2] += 1; e[3] = cur[0]; e[0] = x; e[1] = y
                else: still.append([x, y, 1, cur[0]])
            still[:] = [e for e in still if cur[0] - e[3] <= 60]
            B = [b for b in B if not any(e[2] >= STATIC and abs(e[0] - b[1]) <= 4 and abs(e[1] - b[2]) <= 4 for e in still)]
            if not B: return None
        if SEL == 'near' and pred is not None and len(B) > 1:
            d = [np.hypot(x - pred[0], y - pred[1]) for sz, x, y in B]; k = int(np.argmin(d))
            if d[k] <= DMAX: return B[k][1], B[k][2]
        b = max(B); return b[1], b[2]
    while True:
        raw = p.stdout.read(IW * IH * 3)
        if len(raw) < IW * IH * 3: break
        buf.append(np.frombuffer(raw, np.uint8).reshape(IH, IW, 3))
        if len(buf) > 3: buf.pop(0)
        t = n / FPS
        if len(buf) < 3: n += 1; continue
        i = n; n += 1; pos = None; cur[0] = i
        if EVERY > 1 and i % EVERY: continue
        recent = [h for h in hist if i - h[0] <= 2 * EVERY]
        if recent:
            a = recent[-2] if len(recent) >= 2 else None; b = recent[-1]; k = i - b[0]
            vx = (b[1] - a[1]) / max(1, b[0] - a[0]) if a else 0; vy = (b[2] - a[2]) / max(1, b[0] - a[0]) if a else 0
            px, py = b[1] + vx * k, b[2] + vy * k
            x0 = round(min(max(px - RW / 2, 0), IW - RW)); y0 = round(min(max(py - RH / 2, 0), IH - RH))
            pos = det(buf[2], buf[1], buf[0], x0, y0, RW, RH, (px, py))
        if pos is None:
            lost += 1
            if recent or lost % LOST == 1 or LOST == 1: pos = det(buf[2], buf[1], buf[0], 0, 0, IW, IH, (px, py) if recent else None)
        if pos is not None: lost = 0
        if pos is not None: hist.append((i, pos[0], pos[1]))
        res.append([round(t, 4)] + ([round(c['x'] + pos[0] * 2, 1), round(c['y'] + pos[1] * 2, 1)] if pos is not None else [None, None]))
    json.dump({'crop': c, 'track': res}, open(out, 'w'))
main()
