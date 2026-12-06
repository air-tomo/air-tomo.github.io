# strict ① and time ratio after excluding clips the LOVO fault classifier flags (logistic on len, gaps, side)
import numpy as np,json,seg2,torch,sys
Ps=[np.load(f'Pc2_{k}.npy',allow_pickle=True).item() for k in 'abcd']
V=[n for n in sorted(Ps[0]) if n not in('010','015') and json.load(open(f'truth{n}.json'))['kind']=='match']
kw=dict(hi=0.5,lo=0.45,nohit=True,pp=2,pq=2,sm=0,merge=2,lmerge=4,llen=3)
TH=float(sys.argv[1]) if len(sys.argv)>1 else 0.8
def clipfeat(n):
    T=json.load(open(f'truth{n}.json'));d=np.load(f'F{n}.npz');st=d['steps'];p=np.mean([P[n] for P in Ps],0);mot=d['mot']
    C=[c for c in seg2.segment(st,p,np.array([]),shortloud=(st,d['aud'][:,3]),**kw) if c['on']]
    def side(c):
        i0=np.searchsorted(st,c['start']+1.0);w=mot[max(0,i0-1):i0+2].sum(0)
        return np.sign((w[2]-w[1]) if (w[1]+w[2])>(w[21]+w[22]) else -(w[22]-w[21]))
    S=[side(c) for c in C];F=[f[0] for f in T.get('faults',[])];out=[]
    for i,c in enumerate(C):
        gn=C[i+1]['start']-c['end'] if i+1<len(C) else 60;gp=c['start']-C[i-1]['end'] if i else 60
        same=float(i+1<len(C) and S[i]==S[i+1])
        real=any(e>c['start'] and s<c['end'] for s,e in T['points']);fl=any(c['start']-1<=f<=c['end'] for f in F)
        out.append(([np.log(c['end']-c['start']),np.log1p(min(gn,60)),np.log1p(min(gp,60)),same],1 if (fl and not real) else 0 if real else -1))
    return T,C,out
D={n:clipfeat(n) for n in V}
def fit(Xt,Yt,l2=0.001):
    mu=Xt.mean(0);sd=Xt.std(0)+1e-6;x=torch.tensor((Xt-mu)/sd,dtype=torch.float32);y=torch.tensor(Yt,dtype=torch.float32);w=torch.zeros(x.shape[1],requires_grad=True);b=torch.zeros(1,requires_grad=True)
    opt=torch.optim.LBFGS([w,b],max_iter=300)
    def cl():
        opt.zero_grad();l=torch.nn.functional.binary_cross_entropy_with_logits(x@w+b,y)+l2*(w*w).sum();l.backward();return l
    opt.step(cl);return lambda Z:torch.sigmoid(torch.tensor((np.array(Z)-mu)/sd,dtype=torch.float32)@w+b).detach().numpy()
ok=ok0=0;tt=ct=ct0=0;N=0
for n in V:
    tr=[(f,y) for m in V if m!=n for f,y in D[m][2] if y>=0];f=fit(np.array([a for a,_ in tr]),np.array([b for _,b in tr]))
    T,C,out=D[n];pr=f([a for a,_ in out]);keep=[c for c,q in zip(C,pr) if q<=TH]
    tt+=sum(e-s for s,e in T['points']);ct+=sum(c['end']-c['start'] for c in keep);ct0+=sum(c['end']-c['start'] for c in C)
    for CC,acc in ((keep,1),(C,0)):
        for s,e in T['points']:
            cs=[c for c in CC if c['end']>s and c['start']<e]
            g=len(cs)==1 and s-3<=cs[0]['start']<=s+0.5 and e-1<=cs[0]['end']<=e+4
            if acc: ok+=g
            else: ok0+=g
    N+=len(T['points'])
print('TH',TH,'strict before %d/%d after %d/%d'%(ok0,N,ok,N),'time ratio before %.2f after %.2f'%(ct0/tt,ct/tt))
