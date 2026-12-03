import numpy as np,sys
_a=sys.argv;sys.argv=[_a[0]];import feats as F;sys.argv=_a
from ballfeat import homog
D=5.485;L=23.77
class Vid2:
    """app-equivalent: grays (320x180) of the keyframe used for each integer-second step"""
    def __init__(s,n):
        k,t,dur=F.load(n);d=np.load(f'F{n}.npz');s.st=d['steps'];s.mot=d['mot']
        s.idx=np.clip(np.searchsorted(t,s.st),0,len(t)-1);s.k=k
        Hi=np.linalg.inv(homog([[-D,0],[D,0],[D,L],[-D,L]],d['corners']))
        vv,uu=np.mgrid[0:180,0:320];P=np.stack([(uu.ravel()+0.5)*6,(vv.ravel()+0.5)*6,np.ones(uu.size)])
        G=Hi@P;s.gx=(G[0]/G[2]).reshape(180,320);gy=(G[1]/G[2]).reshape(180,320)
        s.near=(gy>-8)&(gy<1.5)&(np.abs(s.gx)<6);s.far=(gy>22.3)&(gy<34)&(np.abs(s.gx)<6);s.cache={}
    def g(s,j):
        if j not in s.cache: s.cache[j]=F.gray(s.k[s.idx[j]])
        return s.cache[j]
    def side(s,start):
        j0=int(np.searchsorted(s.st,start+0.5));J=[j for j in range(j0,j0+3) if j<len(s.st)]
        if len(J)<2: return 0
        dd=np.zeros((180,320),bool)
        for a,b in zip(J[:-1],J[1:]): dd|=np.abs(s.g(b)-s.g(a))>25
        A=dd&s.near;B=dd&s.far
        if A.sum()<5 and B.sum()<5: return 0
        if A.sum()>=B.sum(): return np.sign(np.median(s.gx[A]))
        return -np.sign(np.median(s.gx[B]))
    def side_grid(s,start):
        i0=int(np.searchsorted(s.st,start+1.0));w=s.mot[max(0,i0-1):i0+2].sum(0)
        return np.sign((w[2]-w[1]) if (w[1]+w[2])>(w[21]+w[22]) else -(w[22]-w[21]))
def alt(s,starts=None,gap=18):
    # pairs that start within `gap` s may be a fault and the 2nd serve from the same side: not counted
    ok=lambda i: starts is None or starts[i]-starts[i-1]>=gap
    x=[s[i]!=s[i-1] for i in range(1,len(s)) if s[i] and s[i-1] and ok(i)];return np.mean(x) if len(x)>=2 else 1.0
NB=120  # gx histogram bins over [-6,6)
class Vid3(Vid2):
    """per-step histograms of gx for changed pixels (thr 25) in near/far zones: what the app can keep while streaming"""
    def hists(s):
        if hasattr(s,'Hn'): return
        n=len(s.st);s.Hn=np.zeros((n,NB),np.int32);s.Hf=np.zeros((n,NB),np.int32)
        bn=np.clip(((s.gx+6)/12*NB).astype(int),0,NB-1)
        for j in range(1,n):
            dd=np.abs(s.g(j)-s.g(j-1))>25;s.cache={j:s.cache[j]}
            s.Hn[j]=np.bincount(bn[dd&s.near],minlength=NB);s.Hf[j]=np.bincount(bn[dd&s.far],minlength=NB)
    def side(s,start):
        s.hists();j0=int(np.searchsorted(s.st,start+0.5));J=[j for j in range(j0+1,j0+3) if j<len(s.st)]
        if not J: return 0
        hn=s.Hn[J].sum(0);hf=s.Hf[J].sum(0)
        def med(h):
            c=np.cumsum(h);k=int(np.searchsorted(c,c[-1]/2));return (k+0.5)/NB*12-6
        if hn.sum()<5 and hf.sum()<5: return 0
        if hn.sum()>=hf.sum(): return np.sign(med(hn))
        return -np.sign(med(hf))
