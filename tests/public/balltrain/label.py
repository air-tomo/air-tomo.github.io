# 補った位置の近くで、前後 2 コマと違う小さな点に吸着させる。途切れごとに、なめらかにつながる分だけ正解にする
import json,sys,numpy as np,cv2,gap,vidframes
S=gap.S
def motion(F,j):
    g=F[j].astype(np.int16);a=np.abs(g-F[j-2]).sum(2);b=np.abs(g-F[j+2]).sum(2);return cv2.GaussianBlur(np.minimum(a,b).astype(np.float32),(0,0),1.2)
def label(i,G):
    out=[]
    for g in G:
        k0,k1=round(g[1]*30),round(g[2]*30);f0=k0-3
        if f0<0:continue
        F=vidframes.frames(i,f0/30,k1-k0+7)
        if len(F)<k1-k0+6:continue
        got=[]
        for k in range(k0,k1+1):
            x,y=vidframes.pos(g,k/30);x/=2;y/=2
            if not(14<x<946 and 14<y<526) or k-f0+2>=len(F):continue
            D=motion(F,k-f0);R=10+4*min(k-k0,k1-k)//3;xi,yi=int(round(x)),int(round(y));x0,y0=max(0,xi-R),max(0,yi-R);W=D[y0:yi+R+1,x0:xi+R+1]
            q=np.unravel_index(W.argmax(),W.shape);pk=W[q];px,py=x0+q[1],y0+q[0]
            ring=D[max(0,py-9):py+10,max(0,px-9):px+10];big=(ring>pk*.5).sum()
            if pk>28 and big<70 and pk>3*np.median(ring)+6:
                m=(W>pk*.5);yy,xx=np.nonzero(m);w=W[m];got.append((k,x0+(xx*w).sum()/w.sum(),y0+(yy*w).sum()/w.sum()))
        n=k1-k0+1
        if len(got)<max(3,.6*n):continue
        t=np.array([q[0] for q in got],float);X=np.array([[q[1],q[2]] for q in got]);ok=np.ones(len(t),bool)
        # 中央値からのずれで、補った道すじと一定のずれのものだけ残す
        P=np.array([[c/2 for c in vidframes.pos(g,k/30)] for k in t]);d=X-P;ok=np.hypot(*(d-np.median(d,0)).T)<6
        if ok.sum()<max(3,.55*n):continue
        out.append((g[0],[(int(k),float(a),float(b)) for (k,a,b),o in zip(got,ok) if o]))
    return out
