# Second pass over truth5.py's output, using the shot popups (popup.py):
# 1. serve attempts the scoreboard pulse misses (1st-serve faults, double faults: no rally, so no pulse) -> faults
# 2. a "point" with no serve at its start that follows the previous point within 8 s is the same rally
#    (the pulse paused for more than 3 s) -> joined to the previous point
# usage: python3 truth5.py 002 && python3 truth6.py 002
import json,sys
from popup import serve_times
def add(n):
    T=json.load(open(f'truth{n}.json'));sv=serve_times(n)
    S=T['points']+T['faults'];new=[]
    for s in sv:
        if any(a-2.5<=s<=b+0.5 for a,b in S+new): continue
        new.append([s,s+2.0])
    T['faults']=sorted(T['faults']+new);T['popup_faults']=len(new)
    segs=sorted([[a,b,'p'] for a,b in T['points']]+[[a,b,'f'] for a,b in T['faults']]);out=[];joined=0
    for a,b,k in segs:
        if out and k=='p' and out[-1][2]=='p' and not any(a-1.5<=s<=a+2 for s in sv) and a-out[-1][1]<8:
            out[-1][1]=max(out[-1][1],b);joined+=1;continue
        out.append([a,b,k])
    T['points']=[[a,b] for a,b,k in out if k=='p'];T['faults']=[[a,b] for a,b,k in out if k=='f'];T['joined']=joined
    return T
if __name__=='__main__':
    for n in sys.argv[1:]:
        T=add(n);json.dump(T,open(f'truth{n}.json','w'));print(n,len(T['points']),len(T['faults']),'+',T['popup_faults'],'joined',T['joined'])
