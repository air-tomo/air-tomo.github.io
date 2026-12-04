# usage: python3 score.py <benchmark checkout> nohit gthit paper
# own matcher (same rule as the benchmark's README): greedy 1-1 nearest within round(0.15*fps), bounce class only.
# GT bounces tagged serve/toss/far/dead/offscreen/replay are excluded; a prediction matched to one is ignored.
import json,sys,os
X=sys.argv[1]
W=os.path.dirname(os.path.abspath(__file__))
EX={'serve','toss','far','dead','offscreen','replay'}
def score(P,gt,fps):
    tol=round(0.15*fps);G=[(e['frame'],e.get('tag') in EX) for e in gt if e['label']=='B']
    pairs=sorted((abs(p-g[0]),i,j) for i,p in enumerate(P) for j,g in enumerate(G) if abs(p-g[0])<=tol)
    ui=set();uj=set();tp=0;ign=0
    for _,i,j in pairs:
        if i in ui or j in uj: continue
        ui.add(i);uj.add(j)
        if G[j][1]: ign+=1
        else: tp+=1
    ngt=sum(1 for g in G if not g[1]);return tp,len(P)-tp-ign,ngt-tp
man=json.load(open(X+'/eval/manifest.json'))['clips']
for mode in sys.argv[2:]:
    T=[0,0,0];print('==',mode)
    for c in man:
        gt=json.load(open(f"{X}/data/gt/{c['clip']}.events_gt.json"));fps=gt['fps']
        if mode=='paper':
            pr=json.load(open(X+'/eval/'+c['pred']))
            P=[b['frame'] for b in pr['bounces']] if 'bounces' in pr else [e['frame'] for e in pr['events'] if e['label'].upper().startswith('B')]
        else: P=[e['frame'] for e in json.load(open(f"{W}/preds_{mode}/{c['clip']}.json"))]
        tp,fp,fn=score(P,gt['events'],fps);T=[T[0]+tp,T[1]+fp,T[2]+fn]
        print('  %-14s %-5s tp %2d fp %2d fn %2d  %s'%(c['clip'],c['split'],tp,fp,fn,c.get('camera','')))
    P=T[0]/max(1,T[0]+T[1]);R=T[0]/max(1,T[0]+T[2]);print('  pooled P %.2f R %.2f F1 %.2f'%(P,R,2*P*R/max(1e-9,P+R)))
