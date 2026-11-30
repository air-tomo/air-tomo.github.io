"""Court-area motion for each of our segments (low-res frames at 4 fps), labelled with truth."""
import sys, os, subprocess, numpy as np, json
from concurrent.futures import ThreadPoolExecutor
D = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, D); import truth
W, H, FPS = 160, 90, 4
def frames(url, a, b):
    p = subprocess.run(['ffmpeg', '-v', 'error', '-ss', '%.2f' % a, '-t', '%.2f' % (b - a), '-i', url, '-an', '-vf',
                        'fps=%d,scale=%d:%d,format=gray' % (FPS, W, H), '-f', 'rawvideo', '-'], capture_output=True)
    return np.frombuffer(p.stdout, np.uint8).reshape(-1, H, W).astype(np.int16)
def feat(F):
    if len(F) < 3: return dict(motion=0, peak=0, far=0, near=0)
    d = np.abs(np.diff(F, axis=0)) > 18                  # changed pixels between frames 0.25 s apart
    d[:, :int(H * 0.3), :] = False                       # sky, scoreboard and shot map (they appear and fade)
    d[:, int(H * 0.3):int(H * 0.47), int(W * 0.84):] = False   # shot-type panel
    far = d[:, int(H * 0.3):int(H * 0.55), :].reshape(len(d), -1).mean(1)
    near = d[:, int(H * 0.55):, :].reshape(len(d), -1).mean(1)
    pk = lambda x: round(float(np.percentile(x, 90)) * 1000, 2)
    return dict(motion=round(float(np.median(near + far)) * 1000, 2), peak=max(pk(far), pk(near)), far=pk(far), near=pk(near))
def run(vid):
    url = 'https://huggingface.co/datasets/BrianGuo/Tennis_Data/resolve/main/%s.mp4' % vid
    r, info = truth.score(vid, verbose=False)
    play = info['play']; ov = lambda x, y: max(0, min(x[1], y[1]) - max(x[0], y[0]))
    def one(s):
        F = frames(url, s[0], s[1]); np.save(os.path.join(D, 'fr', '%s_%d.npy' % (vid, round(s[0]))), F.astype(np.uint8)); f = feat(F); f.update(vid=vid, a=round(s[0]), b=round(s[1]), ok=any(ov(p, s) >= 0.5 for p in play)); return f
    with ThreadPoolExecutor(4) as ex: return list(ex.map(one, info['seg']))
if __name__ == '__main__':
    os.makedirs(os.path.join(D, 'fr'), exist_ok=True); out = []
    for v in sys.argv[1:]: out += run(v)
    json.dump(out, open(os.path.join(D, 'motion_%s.json' % '_'.join(sys.argv[1:])), 'w'))
    for good in (True, False):
        m = sorted(x['motion'] for x in out if x['ok'] == good); print('ok' if good else 'BAD', len(m), 'motion', m[:12], '...', m[-5:])
