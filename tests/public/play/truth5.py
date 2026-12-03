import numpy as np,json,sys
def load(n):
    t=np.array([float(x) for x in open(f'kt{n}.txt').read().replace(',',' ').split()])
    S=np.memmap(f's{n}.rgb',np.uint8,'r');F=len(S)//(130*380*3);S=S[:F*130*380*3].reshape(F,130,380,3);return t[:F],S
def build(n,dbg=False):
    t,S=load(n);F=len(t)
    B=S[:,12:20,20:130].astype(np.float32).mean((1,2,3))
    import scipy.ndimage as nd
    hidden=nd.maximum_filter1d(B,121)
    vis=B<0.6*hidden
    st=np.where(vis,0,-1)
    def same(x,y): return max(B[x],B[y])/max(1e-3,min(B[x],B[y]))<1.4
    W=S[:,10:110,165:250].min(3)>200
    tog=[i for i in range(1,F) if vis[i] and vis[i-1] and max(B[i],B[i-1])/max(1e-3,min(B[i],B[i-1]))>=2 and abs(B[i]-B[i-1])>=4]
    segs=[]
    for i in tog:
        if segs and t[i]-t[segs[-1][1]]<=3.1: segs[-1][1]=i
        else: segs.append([i,i])
    out=[]
    for a,b in segs:
        # start: board appearance if within 2.5 s before first toggle
        j=a
        while j-1>=0 and vis[j-1] and t[a]-t[j-1]<=2.5: j-=1
        s=t[j] if (j==0 or not vis[j-1]) else t[a]-1.0
        out.append([float(s),float(t[b]+0.5),a,b])
    pts=[];faults=[]
    for k,(s,e,a,b) in enumerate(out):
        nxt=out[k+1] if k+1<len(out) else None
        # compare digits at end of this seg vs start of next seg, same pulse state
        ch=None
        if nxt:
            i1=[i for i in range(max(0,a-2),min(F,a+6)) if st[i]>=0 and t[i]>=s]
            i2=[i for i in range(nxt[2],min(F,nxt[2]+6)) if st[i]>=0]
            best=None
            for x in i1:
                for y in i2:
                    if same(x,y):
                        d=int((W[x]^W[y]).sum());best=d if best is None else min(best,d)
            ch=best
        changed= ch is None or ch>60
        if dbg: print('%.1f-%.1f ch %s'%(s,e,ch))
        if nxt and not changed and nxt[0]-e<20 and e-s<8: faults.append([s,e])
        else: pts.append([s,e])
    # board shown without pulse but with new minimap shots -> point the pulse missed
    import os
    mp=f'mm{n}.json'
    if os.path.exists(mp):
        ev=[e for e in json.load(open(mp))['ev'] if e[1]!='blue']
        runs=[];i=0
        while i<F:
            if vis[i]:
                j=i
                while j+1<F and vis[j+1]: j+=1
                if t[j]-t[i]>=0.9: runs.append((float(t[i]),float(t[j])))
                i=j+1
            else: i+=1
        allseg=pts+faults
        for a,b in runs:
            if any(x[0]-1.5<b and x[1]+1.5>a for x in allseg): continue
            # a fault serve never becomes a live rally, so the board shows without pulsing; SwingVision marks it with a ring
            if any(e[1]=='ring' and a-0.5<=e[0]<=b+3 for e in ev): faults.append([a,b])
        faults.sort()
    return {'video':n,'points':pts,'faults':faults,'kind':'match' if len(pts)>=5 else 'practice','src':'pulse'}
if __name__=='__main__':
    for n in [a for a in sys.argv[1:] if not a.startswith('-')]:
        T=build(n,'-v' in sys.argv);json.dump(T,open(f'truth{n}.json','w'));print(n,len(T['points']),len(T['faults']))
