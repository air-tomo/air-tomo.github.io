import numpy as np,json,subprocess,sys,os
from train import feat,fit,pred
def ov(a,b): return max(0,min(a[1],b[1])-max(a[0],b[0]))
def score(T,C):
    on=[c for c in C if c['on']];serves=[p[0] for p in T['points']];a_ok=0;fails=[]
    if T['kind']=='match':
        for k,(s,e) in enumerate(T['points']):
            nxt=serves[k+1] if k+1<len(serves) else 1e9
            cs=[c for c in on if c['start']<=s+0.5 and c['end']>s+0.5]
            fl=[f[0] for f in T.get('faults',[]) if s-15<f[0]<s]
            early=min([s]+fl)-4.0
            ok=len(cs)==1 and cs[0]['start']>=early and cs[0]['end']>=min(e-5,nxt-1) and cs[0]['end']<nxt and not any(c['start']>s+0.5 and c['start']<min(e-5,nxt-1) for c in on)
            a_ok+=ok
            if not ok: fails.append(round(s))
    allsv=serves+[f[0] for f in T.get('faults',[])]
    b_ok=sum((T['kind']=='match' and any(c['start']-0.5<=s<=c['end'] for s in allsv))==c['on'] for c in C)
    return a_ok,len(serves),b_ok,len(C),fails
def clips(n):
    return json.loads(subprocess.check_output(['node','clips.js',f'env{n}.f32']))['clips']
def post(C,steps,p,keep=0.5,low=0.25,gap=4):
    out=[]
    for c in C:
        m=(steps>=c['start'])&(steps<=c['end'])
        if not m.any(): out.append(dict(c,on=False));continue
        ps=p[m];st=steps[m]
        # split at runs of low prob >= gap
        parts=[];cur=[st[0],None];run=0
        segs=[];s0=st[0];lowrun=[]
        i=0;bounds=[]
        while i<len(ps):
            if ps[i]<low:
                j=i
                while j<len(ps) and ps[j]<low: j+=1
                if j-i>=gap and i>0 and j<len(ps): bounds.append((st[i],st[j-1]))
                i=j
            else: i+=1
        a=c['start']
        for (g0,g1) in bounds:
            out.append(dict(c,start=a,end=g0+0.5)); a=g1-0.5
        out.append(dict(c,start=a,end=c['end']))
    for c in out:
        m=(steps>=c['start'])&(steps<=c['end'])
        c['on']=bool(m.any() and p[m].mean()>=keep and c.get('on',True))
        c['p']=float(p[m].mean()) if m.any() else 0
    return out
if __name__=='__main__':
    vids=sys.argv[1:];D={n:feat(n) for n in vids};P={}
    for n in vids:
        M=fit(np.concatenate([D[m][0] for m in vids if m!=n]),np.concatenate([D[m][1] for m in vids if m!=n]));P[n]=pred(M,D[n][0])
    for kw in [dict(keep=0.0,low=-1),dict(keep=0.3,low=-1),dict(keep=0.4,low=-1),dict(keep=0.4,low=0.2),dict(keep=0.5,low=0.2),dict(keep=0.4,low=0.3,gap=3)]:
        A=[0,0];Bc=[0,0];rows=[]
        for n in vids:
            T=json.load(open(f'truth{n}.json'));steps=np.load(f'F{n}.npz')['steps']
            C=post(clips(n),steps,P[n],**kw);a,na,b,nb,f=score(T,C);A[0]+=a;A[1]+=na;Bc[0]+=b;Bc[1]+=nb;rows.append('%s A%d/%d B%d/%d'%(n,a,na,b,nb))
        print(kw,'A %.1f%% B %.1f%%'%(100*A[0]/A[1],100*Bc[0]/Bc[1]),' | '.join(rows))
