# rough court corners from the player poses (the benchmark has no video): near/far ankles and body heights (1.8 m)
# usage: python3 court_from_pose.py <tennis-bounce-hit-benchmark checkout>
import json,glob,numpy as np,sys,os
out={}
for f in sorted(glob.glob(sys.argv[1]+'/data/fixtures/*_event.json')):
    c=f.split('/')[-1][:-11];d=json.load(open(f));W,H=d['width'],d['height']
    near=[];far=[]
    for P in d['players_per_frame']:
        if not P: continue
        rows=[]
        for p in P:
            b=p['box'];k=np.array(p['kps_xy']);cf=np.array(p['kps_conf'])
            if cf[15]<0.3 and cf[16]<0.3: continue
            ay=max(k[15][1],k[16][1]);ax=(k[15][0]+k[16][0])/2;h=ay-b[1]
            rows.append((ay,ax,h))
        if len(rows)>=2:
            rows.sort();far.append(rows[0]);near.append(rows[-1])
        elif len(rows)==1 and rows[0][0]>H*0.6: near.append(rows[0])
    near=np.array(near);far=np.array(far) if far else None
    yn=np.percentile(near[:,0],60);xn=np.median(near[:,1]);pn=np.median(near[:,2])/1.8
    if far is not None and len(far)>20:
        yf=np.percentile(far[:,0],40);xf=np.median(far[:,1]);pf=np.median(far[:,2])/1.8
    else: yf=yn-0.35*H;xf=xn;pf=pn*0.35
    D=5.485
    out[c]=dict(corners=[[xn-D*pn,yn],[xn+D*pn,yn],[xf+D*pf,yf],[xf-D*pf,yf]],n_near=len(near),n_far=0 if far is None else len(far))
    print(c,np.round(out[c]['corners']).astype(int).tolist(),len(near),0 if far is None else len(far))
json.dump(out,open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'court.json'),'w'))
