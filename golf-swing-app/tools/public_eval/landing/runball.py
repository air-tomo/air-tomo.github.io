"""Ball tracking (TrackNet, region of interest) on every cut segment of a public match, then bounces in court coordinates."""
import sys, os, json, subprocess, numpy as np, time
vid, cam, outdir = sys.argv[1], os.path.abspath(sys.argv[2]), os.path.abspath(sys.argv[3])
APP = '' + __import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)), '..', '..', '..') + ''; C3 = APP + '/tools/court3d'
sys.path.insert(0, APP); import tennis, swing
HF = '/tmp/claude-0/-home-user/c1b40910-ac80-5791-915d-4e7ae7004c32/scratchpad/hfeval'
MODEL = '/tmp/claude-0/-home-user/c1b40910-ac80-5791-915d-4e7ae7004c32/scratchpad/tn/model_best.pt'
url = 'https://huggingface.co/datasets/BrianGuo/Tennis_Data/resolve/main/%s.mp4' % vid
env = np.load(HF + '/%s_env.npy' % vid); np.save(outdir + '/env.npy', env)
segs = tennis.analyze(env, len(env) * swing.HOP_SEC, tennis.TennisSettings())['segments']
match = {"clips": [{"clip": i, "start": s, "end": e, "ball": [], "bounces": []} for i, (s, e) in enumerate(segs)]}
json.dump(match, open(outdir + '/match.json', 'w'))
envv = dict(os.environ, TN_X0='0', TN_Y0='96', TN_CW='1920', TN_CH='896', THREADS='4')
t0 = time.time()
BUDGET = float(os.environ.get('BUDGET_MIN', 1e9))
for i, (s, e) in enumerate(segs):
    f = outdir + '/tn_%03d.json' % i
    if os.path.exists(f): continue
    if (time.time() - t0) / 60 > BUDGET: print('budget reached', flush=True); sys.exit(0)
    subprocess.run([sys.executable, C3 + '/tn_roi.py', url, '%.3f' % s, '%.3f' % (e - s), f, MODEL], env=envv, cwd=C3)
    print('clip', i, '/', len(segs), 'elapsed min', round((time.time() - t0) / 60, 1), flush=True)
args = ['%d:%s/tn_%03d.json' % (i, outdir, i) for i in range(len(segs)) if os.path.exists(outdir + '/tn_%03d.json' % i)]
subprocess.run([sys.executable, C3 + '/tn_post.py', outdir + '/match.json', cam, outdir + '/env.npy', outdir + '/post.json'] + args, cwd=C3)
print('done', flush=True)
