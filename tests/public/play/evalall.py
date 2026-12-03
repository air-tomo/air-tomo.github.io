import numpy as np,json,seg2,sys
from combo import score
from side2 import Vid3 as Vid, alt as _alt
_V={}
def alternation(n,C,st,mot):
    if n not in _V: _V[n]=Vid(n)
    v=_V[n]
    S=[c['start'] for c in C];return (_alt([v.side(c['start']) for c in C],S)+_alt([v.side_grid(c['start']) for c in C],S))/2
def evaluate(P,pre='F',kw=None,prac=0.60,verbose=True):
    kw=kw or dict(hi=0.6,lo=0.4,nohit=True,pp=2,pq=3,sm=0);A=[0,0];B=[0,0];rows=[]
    for n in sorted(P):
        T=json.load(open(f'truth{n}.json'));st=np.load(f'{pre}{n}.npz')['steps'];mot=np.load(f'F{n}.npz')['mot'];stF=np.load(f'F{n}.npz')['steps']
        C=seg2.segment(st,P[n],np.array([]),**kw)
        alt=alternation(n,C,stF,mot)
        if len(C)>=4 and alt<prac:
            for c in C: c['on']=False
        a,na,b,nb,f=score(T,C);A[0]+=a;A[1]+=na;B[0]+=b;B[1]+=nb;rows.append('%s %d/%d %d/%d alt%.2f'%(n,a,na,b,nb,alt))
    r='A %.1f%% B %.1f%%'%(100*A[0]/max(1,A[1]),100*B[0]/B[1])
    if verbose: print(kw,r,rows,flush=True)
    return A[0]/A[1],B[0]/B[1]
if __name__=='__main__':
    P=np.load(sys.argv[1],allow_pickle=True).item();pre=sys.argv[2] if len(sys.argv)>2 else 'F'
    evaluate(P,pre)
