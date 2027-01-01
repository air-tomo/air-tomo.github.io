# build.py out.npz ids… : 途切れの正解（難しい）と、よく追えている所（易しい）の 320x128 の切り抜き 3 コマ
import sys,json,os,numpy as np,gap,vidframes,label
S=gap.S;X=[];Y=[];Z=[];V=[];rng=np.random.default_rng(0);NE=int(os.environ.get('EASY','90'))
def add(F,j,x,y,z,i):
    x0=int(np.clip(round(x-160+rng.integers(-110,111)),0,640));y0=int(np.clip(round(y-64+rng.integers(-40,41)),0,412))
    if not(0<=x-x0<320 and 0<=y-y0<128):return
    X.append(np.concatenate([F[j-q][y0:y0+128,x0:x0+320].transpose(2,0,1) for q in range(3)],0));Y.append((x-x0,y-y0));Z.append(z);V.append(i)
for a in sys.argv[2:]:
    i,_,part=a.partition(':');f=S+'bt/ball_%s_%s.json'%(i,part or 0);d=json.load(open(f));T=[[r[0]+d['t0'],r[1],r[2]] for r in d['track']];n0=len(X)
    G=[g for g in gap.gaps(T) if g[0]!='不明'];L=label.label(i,G)
    for _,q in L:
        k0=q[0][0]-2
        if k0<0:continue
        F=vidframes.frames(i,k0/30,q[-1][0]-k0+1)
        for k,x,y in q:
            if k-k0<len(F):add(F,k-k0,x,y,1,i)
    n1=len(X);R=[c for c in gap.runs(T) if len(c)>=8]
    for c in [R[k] for k in rng.permutation(len(R))[:NE//3]]:
        k0=round(c[0][0]*30)-2
        if k0<0:continue
        F=vidframes.frames(i,k0/30,round(c[-1][0]*30)-k0+1)
        for r in [c[k] for k in rng.permutation(len(c))[:3]]:
            j=round(r[0]*30)-k0
            if 2<=j<len(F):add(F,j,r[1]/2,r[2]/2,0,i)
    print(a,'難',n1-n0,'易',len(X)-n1,flush=True)
np.savez(sys.argv[1],X=np.array(X,np.uint8),Y=np.array(Y,np.float32),Z=np.array(Z),V=np.array(V));print(len(X))
