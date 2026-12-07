# usage: python3 strict.py P1.npy [P2.npy ...]  (LOVO predictions saved by plovo.py; default Pc2_a..d.npy)
# strict ①: a point is OK only if one clip covers it with start in [serve-3, serve+0.5] and end in [end-1, end+4]
import numpy as np,json,seg2,sys
def segs(n,p,kw):
    d=np.load(f'F{n}.npz');st=d['steps']
    return seg2.segment(st,p,np.array([]),shortloud=(st,d['aud'][:,3]),**kw)
def strict(T,C,pre=3,post=4):
    on=[c for c in C if c['on']];ok=0;so=[];eo=[]
    FL=[f[0] for f in T.get('faults',[])]
    for s,e in T['points']:
        s0=min([s]+[f for f in FL if s-10<=f<s])   # a first-serve fault right before may be in the clip
        cs=[c for c in on if c['end']>s and c['start']<e]
        if len(cs)!=1: continue
        c=cs[0];so.append(s-c['start']);eo.append(c['end']-e)
        ok+= (s0-pre<=c['start']<=s+0.5) and (e-1<=c['end']<=e+post)
    tp=sum(e-s for s,e in T['points']);cp=sum(c['end']-c['start'] for c in on)
    return ok,len(T['points']),so,eo,tp,cp
if __name__=='__main__':
    Ps=[np.load(f,allow_pickle=True).item() for f in (sys.argv[1:] or [f'Pc2_{k}.npy' for k in 'abcd'])]
    kw=dict(hi=0.5,lo=0.45,nohit=True,pp=2,pq=2,sm=0,merge=2,lmerge=4,llen=3)   # app settings (cut/play.js)
    A=[0,0];SO=[];EO=[];TP=CP=0
    for n in sorted(Ps[0]):
        if n in ('010','015'):continue
        T=json.load(open(f'truth{n}.json'))
        if T['kind']!='match':continue
        p=np.mean([P[n] for P in Ps],0);r=strict(T,segs(n,p,kw))
        A[0]+=r[0];A[1]+=r[1];SO+=r[2];EO+=r[3];TP+=r[4];CP+=r[5];print(n,r[0],'/',r[1],'clip/truth time %.0f/%.0f'%(r[5],r[4]))
    print('strict',A,'start lead median %.1f p90 %.1f'%(np.median(SO),np.percentile(SO,90)),'end lag median %.1f p90 %.1f'%(np.median(EO),np.percentile(EO,90)),'time ratio %.2f'%(CP/TP))
