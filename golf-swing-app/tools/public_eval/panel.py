"""Shot panel (bottom right of the map): white text = feed (ball handed over), coloured text = a real shot. 2 fps counts."""
import sys, os, subprocess, numpy as np, time
vid = sys.argv[1]; D = os.path.dirname(os.path.abspath(__file__))
url = 'https://huggingface.co/datasets/BrianGuo/Tennis_Data/resolve/main/%s.mp4' % vid
W, H = 300, 140; t = time.time()
p = subprocess.Popen(['ffmpeg','-v','error','-i',url,'-an','-vf','fps=2,crop=%d:%d:1620:330,format=rgb24' % (W, H),'-f','rawvideo','-'], stdout=subprocess.PIPE)
out = []
while True:
    b = p.stdout.read(W * H * 3)
    if len(b) < W * H * 3: break
    a = np.frombuffer(b, np.uint8).reshape(H, W, 3)[55:125, 25:170].astype(np.int16)
    mx, mn = a.max(2), a.min(2)
    out.append((int((mn > 205).sum()), int(((mx > 170) & (mx - mn > 90)).sum())))
p.wait()
np.save(os.path.join(D, vid + '_panel.npy'), np.array(out, np.int32))
print(vid, 'panel done', len(out), round(time.time() - t), 's', flush=True)
