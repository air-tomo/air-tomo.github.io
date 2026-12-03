import numpy as np,json
from collections import Counter
def why(T,C):
    on=[c for c in C if c['on']];serves=[p[0] for p in T['points']];R=[]
    for k,(s,e) in enumerate(T['points']):
        nxt=serves[k+1] if k+1<len(serves) else 1e9
        fl=[f[0] for f in T.get('faults',[]) if s-15<f[0]<s];early=min([s]+fl)-4.0
        cs=[c for c in on if c['start']<=s+0.5 and c['end']>s+0.5]
        ov=[c for c in on if c['end']>s and c['start']<e]
        if not ov: R.append('miss');continue
        if not cs: R.append('late_start');continue
        c=cs[0]
        if c['start']<early: R.append('early/merged_prev');continue
        if c['end']<min(e-5,nxt-1): R.append('end_early' if not any(x['start']>s+0.5 and x['start']<e for x in on) else 'split');continue
        if c['end']>=nxt: R.append('end_late/merged_next');continue
        if any(x['start']>s+0.5 and x['start']<min(e-5,nxt-1) for x in on): R.append('split2');continue
        R.append('ok')
    return R
