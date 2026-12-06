import numpy as np,json,sys
sys.path.insert(0,'/home/user/air-tomo.github.io/golf-swing-app');import swing
from train import feat,fit,pred
from combo import score
def hitlist(n):
    env=np.fromfile(f'env{n}.f32',np.float32);t,_=swing.detect_hits(env,7,0.3);return np.array(t)
def segment(steps,p,ht,hi=0.6,lo=0.35,sm=1,minlen=2,pre=1.5,post=3.0,merge=2,fault=0,flen=5,hb=2.5,ha=1.5,nohit=False,pp=1.0,pq=1.0,shortloud=None,slmin=0.5,lmerge=0,llen=3):
    q=np.convolve(p,np.ones(2*sm+1)/(2*sm+1),'same') if sm else p
    segs=[];i=0
    while i<len(q):
        if q[i]>=hi:
            a=i
            while a>0 and q[a-1]>=lo: a-=1
            b=i
            while b+1<len(q) and q[b+1]>=lo: b+=1
            segs.append([steps[a],steps[b]]);i=b+1
        else: i+=1
    out=[]
    for a,b in segs:
        if out and (a-out[-1][1]<=merge or (lmerge and a-out[-1][1]<=lmerge and out[-1][1]-out[-1][0]>=llen and b-a>=llen) or (fault and a-out[-1][1]<=fault and out[-1][1]-out[-1][0]<=flen)): out[-1][1]=b
        else: out.append([a,b])
    C=[]
    for a,b in out:
        if b-a<minlen:
            if shortloud is None: continue
            m=(shortloud[0]>=a-1)&(shortloud[0]<=b+1)
            if not (shortloud[1][m]>0).any(): continue
        h=ht[(ht>=a-hb)&(ht<=b+ha)]
        if nohit: s=a-pp;e=b+pq
        else: s=(h[0]-pre) if len(h) else a-pp; e=(h[-1]+post) if len(h) else b+pq
        C.append({'start':float(s),'end':float(e),'on':True})
    # no overlaps
    for i in range(1,len(C)):
        if C[i]['start']<C[i-1]['end']: m=(C[i]['start']+C[i-1]['end'])/2;C[i-1]['end']=m;C[i]['start']=m
    return C
if __name__=='__main__':
    vids=sys.argv[1:];D={n:feat(n) for n in vids};P={};H={n:hitlist(n) for n in vids}
    for n in vids:
        M=fit(np.concatenate([D[m][0] for m in vids if m!=n]),np.concatenate([D[m][1] for m in vids if m!=n]));P[n]=pred(M,D[n][0])
    np.save('P.npy',P,allow_pickle=True)
    for kw in [dict(),dict(hi=0.7,lo=0.4),dict(hi=0.5,lo=0.3),dict(hi=0.6,lo=0.35,sm=0),dict(hi=0.6,lo=0.45,merge=0)]:
        A=[0,0];B=[0,0];rows=[]
        for n in vids:
            T=json.load(open(f'truth{n}.json'));steps=np.load(f'F{n}.npz')['steps']
            C=segment(steps,P[n],H[n],**kw);a,na,b,nb,f=score(T,C);A[0]+=a;A[1]+=na;B[0]+=b;B[1]+=nb;rows.append('%s A%d/%d B%d/%d'%(n,a,na,b,nb))
        print(kw,'A %.1f%% B %.1f%%'%(100*A[0]/A[1],100*B[0]/B[1]),' | '.join(rows))
