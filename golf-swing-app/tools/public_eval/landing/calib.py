"""Court calibration from rough doubles corners: refine_court.fit -> camera -> cam.npz + overlay."""
import sys, numpy as np, cv2, json
sys.path.insert(0, '' + __import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)), '..', '..', '..') + '/tools/court3d')
import refine_court as rc
bg, out = sys.argv[1], sys.argv[2]; corners = json.loads(sys.argv[3])
img = cv2.imread(bg); h, w = img.shape[:2]
import os
H, n, err = rc.fit(img, corners, iters=int(os.environ.get("IT", 3)), band=float(os.environ.get("BAND", 6)))
K, R, t, C = rc.camera_from_H(H, w, h)
np.savez(out, K=K, R=R, t=t, H=H)
print('intersections', n, 'max err px', err, 'focal', round(K[0, 0]), 'camera xyz m', np.round(C, 2))
ov = img.copy()
for name, (p, q) in rc.LINES.items():
    a, b = rc.P(H, [p, q]); cv2.line(ov, tuple(int(v) for v in a), tuple(int(v) for v in b), (0, 0, 255), 2)
cv2.imwrite(out.replace('.npz', '_overlay.jpg'), cv2.resize(ov, (960, 540)))
