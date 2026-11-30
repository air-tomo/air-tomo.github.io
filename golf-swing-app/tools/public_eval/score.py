"""Ground truth from SwingVision's scoreboard overlay: white-text masks of the score digits and the status line (2 fps)."""
import sys, os, subprocess, numpy as np, time, json
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
import swing
vid = sys.argv[1]; D = os.path.dirname(os.path.abspath(__file__))
url = 'https://huggingface.co/datasets/BrianGuo/Tennis_Data/resolve/main/%s.mp4' % vid
t = time.time()
envf = os.path.join(D, vid + '_env.npy')
if not os.path.exists(envf):
    dur = float(subprocess.check_output(['ffprobe','-v','error','-show_entries','format=duration','-of','csv=p=0',url]).decode())
    np.save(envf, swing.audio_envelope(url, dur).astype(np.float32))
W, H = 480, 280
p = subprocess.Popen(['ffmpeg','-v','error','-i',url,'-an','-vf','fps=2,crop=%d:%d:0:0,format=gray' % (W, H),'-f','rawvideo','-'], stdout=subprocess.PIPE)
ms = []
while True:
    b = p.stdout.read(W * H)
    if len(b) < W * H: break
    ms.append(np.packbits(np.frombuffer(b, np.uint8).reshape(H, W) > 200))
p.wait()
np.savez_compressed(os.path.join(D, vid + '_score.npz'), m=np.array(ms), shape=(H, W), fps=2)
print(vid, 'score done', len(ms), round(time.time() - t), 's', flush=True)
