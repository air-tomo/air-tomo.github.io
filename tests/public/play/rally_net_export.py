# 重みの書き出し（unet.py の z1〜z6）
import sys,json,numpy as np,torch
sys.argv=['x','1','tmp','ch=32'];src=open('rally_net.py').read().split("def fit(")[0];exec(src)
NM=['z1','z2','z3','z4','z5','z6'];code=[];rng=[];ch_=lambda c:chr(c+35 if c<57 else c+36)
for n in NM:
    d=torch.load(S+n+'.pt');o=['i.weight','i.bias'];
    for k in range(5):o+=['b.%d.%s'%(k,x) for x in('a.weight','a.bias','n.weight','n.bias','b.weight','b.bias')]
    o+=['o.weight','o.bias'];assert set(o)==set(d);R=[]
    for k in o:
        w=d[k].numpy().ravel();lo=float(w.min());sp=max(float(w.max())-lo,1e-9);R.append([float('%.6g'%lo),float('%.6g'%sp)]);code.append(''.join(ch_(int(round((v-lo)/sp*89))) for v in w))
    rng.append(R)
r=lambda a:json.dumps([float('%.5g'%x) for x in a]).replace(' ','');c=''.join(code);inp=d['i.weight'].shape[1]
open('../../../cut/rally_net.js','w').write("/* プレー中かを前後の流れごと見て当てるモデルの重み（Detect.netScores）。1 次元の畳み込みネット 6 個の平均。\n   学習: tests/public/play/rally_net.py（調整用 55 本。公開の試合が大半）。作り直すときはこのファイルごと置き換える */\n(function (root) {\n  const N = { inputs: %d, ch: 32, lay: [1, 2, 4, 8, 16],\n    mu: %s,\n    sd: %s,\n    range: %s,\n    code: %s };\n  if (typeof module !== 'undefined' && module.exports) module.exports = N;\n  else root.RallyNet = N;\n})(typeof self !== 'undefined' ? self : this);\n"%(inp,r(mu),r(sg),json.dumps(rng).replace(' ',''),json.dumps(c)))
print(len(c),inp)
