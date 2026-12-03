import numpy as np,json,os
D=5.485;L=23.77
def homog(src,dst):
    A=[]
    for (x,y),(u,v) in zip(src,dst): A+= [[x,y,1,0,0,0,-u*x,-u*y,-u],[0,0,0,x,y,1,-v*x,-v*y,-v]]
    _,_,V=np.linalg.svd(np.array(A));return V[-1].reshape(3,3)
def bfeat(n,steps,corners):
    f='ball%s.json'%n
    if not os.path.exists(f): return None
    R=json.load(open(f))['res'];t=np.array([r[0] for r in R])
    Hm=homog([[-D,0],[D,0],[D,L],[-D,L]],corners);Hi=np.linalg.inv(Hm)
    rows=[]
    for r in R:
        c=[q for q in r[1] if q[0]>=200]
        if not c: rows.append([0,0,0,0,0,0]);continue
        v,x,y,a=c[0];g=Hi@[x,y,1];gx,gy=g[0]/g[2],g[1]/g[2]
        inside=float(abs(gx)<8 and -6<gy<30)
        rows.append([1,inside,np.clip(gy,-10,35)/L,np.clip(abs(gx),0,12)/D,len(c),y/1080])
    rows=np.array(rows,float)
    # align to feature steps (1s); nearest triplet time
    idx=np.clip(np.searchsorted(t,steps),0,len(t)-1);ok=np.abs(t[idx]-steps)<1.0
    B=rows[idx]*ok[:,None]
    # movement between consecutive seconds (ball seen both)
    mv=np.zeros(len(steps))
    for i in range(1,len(steps)):
        if B[i,0] and B[i-1,0]: mv[i]=np.hypot((B[i,2]-B[i-1,2])*L,(B[i,3]-B[i-1,3])*D)
    return np.concatenate([B,mv[:,None]/10,ok[:,None].astype(float)],1)
