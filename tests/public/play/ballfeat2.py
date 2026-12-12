# bf{n}.npy: per feature step (F{n}.npz steps), ball features from the whole-match 15fps track (Actions artifacts in ../ga)
import numpy as np,json,glob,sys,os
G=os.environ.get('BALL_DIR','ga');C=json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'../racketvision/corners_bg.json')))
for n in sys.argv[1:]:
    tr=[]
    for f in sorted(glob.glob(f'{G}/ball_{n}_*.json')):
        d=json.load(open(f));tr+= [[r[0]+d['t0'],r[1],r[2]] for r in d['track']]
    tr.sort(key=lambda r:r[0]);t=np.array([r[0] for r in tr]);seen=np.array([r[1] is not None for r in tr])
    q=C[n];w=np.hypot(q[1][0]-q[0][0],q[1][1]-q[0][1])
    sp=np.zeros(len(tr))
    for i in range(1,len(tr)):
        a,b=tr[i-1],tr[i]
        if a[1] is not None and b[1] is not None and 0<b[0]-a[0]<=0.25: sp[i]=np.hypot(b[1]-a[1],b[2]-a[2])/(b[0]-a[0])/w
    st=np.load(f'F{n}.npz')['steps'];X=np.zeros((len(st),5),np.float32)
    for j,s in enumerate(st):
        m=(t>=s-0.5)&(t<s+0.5)
        if not m.any(): continue
        X[j]=[seen[m].mean(),(sp[m]>0.19).mean(),np.median(sp[m]),sp[m].max(),(sp[m]>0.5).mean()]
    X[:,2:4]=np.minimum(X[:,2:4],3)
    np.save(f'bf{n}.npy',X);print(n,len(tr),X.mean(0).round(3))
