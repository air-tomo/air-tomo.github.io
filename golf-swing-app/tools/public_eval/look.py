"""Frames for our-only segments (FALSE?) and SwingVision-only rallies (MISSED?) of one match -> look_<vid>.jpg"""
import sys, subprocess, os, numpy as np
from concurrent.futures import ThreadPoolExecutor
from PIL import Image, ImageDraw
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import truth
vid = sys.argv[1]; r, info = truth.score(vid)
url = 'https://huggingface.co/datasets/BrianGuo/Tennis_Data/resolve/main/%s.mp4' % vid
items = [('FALSE? %.0f-%.0f' % (a, b), a + 1.7) for a, b in info['false']] + [('MISSED? %.0f-%.0f' % (a, b), (a + b) / 2) for a, b in info['miss']]
os.makedirs('lk', exist_ok=True)
def g(it):
    f = 'lk/%s_%.1f.jpg' % (vid, it[1]); subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', '%.2f' % it[1], '-i', url, '-frames:v', '1', '-vf', 'scale=384:-1', f]); return f
with ThreadPoolExecutor(6) as ex: fs = list(ex.map(g, items))
w, h, cols = 384, 216, 5; rows = (len(items) + cols - 1) // cols
s = Image.new('RGB', (cols * w, rows * (h + 20))); d = ImageDraw.Draw(s)
for k, ((lab, t), f) in enumerate(zip(items, fs)):
    x, y = (k % cols) * w, (k // cols) * (h + 20)
    try: s.paste(Image.open(f).resize((w, h)), (x, y + 20))
    except Exception: pass
    d.text((x + 4, y + 4), lab, fill=(255, 255, 0))
s.save('look_%s.jpg' % vid)
