# rally_net.py 種 出力 [設定 k=v…]: 前後の流れを丸ごと見るモデル。調整用は会場ごとに抜いて採点、テスト用は全部で学習したもの。
# 出荷: 種 1〜6、ch=32 sa=.2 na=.3 ep=45 fd=.25 wd=.2。un*.json は同じ動画をコートなしとして書き出したもの（mc の割合で混ぜる）、球を消した例は mb の割合
import json,sys,os,numpy as np,torch,torch.nn as nn,time
from sklearn.metrics import roc_auc_score
torch.set_num_threads(1);S=os.path.dirname(os.path.abspath(__file__))+'/';sd=int(sys.argv[1]);out=sys.argv[2];K=dict(a.split('=') for a in sys.argv[3:])
ch=int(K.get('ch',48));ep=int(K.get('ep',60));dr=float(K.get('dr',.25));NF=int(K.get('nf',8));fd=float(K.get('fd',.1));wi=float(K.get('wi',1));noz=int(K.get('noz',1));app=int(K.get('app',0));sa=float(K.get('sa',0));na=float(K.get('na',.15));BSZ=int(K.get('bs',32));LN=int(K.get('ln',160));LR=float(K.get('lr',4e-3));wd=float(K.get('wd',.02));lay=[int(x) for x in K.get('lay','1,2,4,8,16').split(',')]
W=('sh','sj','sk');grp=lambda i:'BRHS' if i[0]=='m' and i!='m31' else 'OA' if i[0] in 'ny' or i=='w5' else 'WHS' if i in W or i in('s5','sc') else 'fr' if i[:2]=='fr' or i=='r51' else 'KO' if i in('ib02s','ib03ms','ib04ms') else 'SV' if i[:2]=='sv' else i
L=lambda n:json.load(open(S+'u'+n+'.json'))
TR={n:L(n) for n in('to','ta','tb','tc','td','ti','tv')};TE={n:L(n) for n in('so','sa','sb','sc','sd','si','ad')}
raw=lambda v:np.array([[np.nan if a is None else a for a in r] for r in v['X']],np.float32)
R=np.vstack([raw(v) for v in TR['to']+TR['ti']]);med=np.nanmedian(R,0);mu=np.nanmean(R,0);sg=np.nanstd(R,0)+1e-3;C=R.shape[1]
def mask(v,t):   # 学習に使う秒。mk = 正解を決められない区間（得点表示と合わない下書きなど）
    m=((t>=v['A'])&(t<=v['E'])).astype(np.float32)
    for a,b in v.get('mk',[]):m[(t>=a)&(t<=b)]=0
    return m
def prep(v):
    x=raw(v);n=np.isnan(x);z=np.clip((x-mu)/sg,-4,4);z[n]=0
    t=v['t0']+.25+np.arange(len(x))*.5;y=np.zeros(len(x),np.float32);
    for a,b in v['p']:y=np.maximum(y,np.clip((np.minimum(t+.25,b)-np.maximum(t-.25,a))/.5,0,1))
    h=v['h'];g=[float(h is None),float(h is not None and h<1.5),float(h is not None and 1.5<=h<2.7),float(h is not None and h>=2.7)]
    return dict(id=v['id'],d=v['d'],g=v.get('grp') or grp(v['id']),t=t,x=np.concatenate([z,n[:,[6,12,15,16,19,22,23]].astype(np.float32),np.tile(np.array(g,np.float32),(len(x),1))],1).T,y=y,m=mask(v,t))
NT={n:L('n'+n) for n in('to','ta','tb','tc','td','ti')};NE={'ns'+k:L('ns'+k) for k in 'di'}
def noball(x):x=x.copy();x[4:11]=0;x[C]=1;return x
P={n:[prep(v) for v in q] for q_ in(TR,TE) for n,q in q_.items()}
for n in P:
    for j,v in enumerate(P[n]):v['k']='%s/%d'%(n,j)
MC=float(K.get('mc',.55));MB=float(K.get('mb',.5))
class B(nn.Module):
    def __init__(s,c,d):
        super().__init__();s.a=nn.Conv1d(c,2*c,5,padding=2*d,dilation=d);s.n=nn.GroupNorm(4,c);s.b=nn.Conv1d(c,c,1);s.d=nn.Dropout(dr)
    def forward(s,x):
        u,v=s.a(s.n(x)).chunk(2,1);return x+s.b(s.d(torch.tanh(u)*torch.sigmoid(v)))
class N(nn.Module):
    def __init__(s,c0):
        super().__init__();s.i=nn.Conv1d(c0,ch,1);s.b=nn.Sequential(*[B(ch,d) for d in lay]);s.o=nn.Conv1d(ch,3,1)   # プレー中・終わりから2秒以内・始まりの前後
    def forward(s,x):return s.o(torch.relu(s.b(s.i(x))))
def fit(ids_out,seed):
    torch.manual_seed(seed);rs=np.random.RandomState(seed);V={}
    for n in('to','ta','tb','tc','td','ti','tv'):
        for v in P[n]:
            if v['g'] not in ids_out:V.setdefault(v['id'],{}).setdefault('i' if n=='ti' else 'p',[]).append(v)
    for i,q in NIDX.items():
        if i not in V and next(iter(q.values()))[0]['g'] not in ids_out:V[i]=q
    I=sorted(V);C0=P['to'][0]['x'].shape[0];m=N(C0);opt=torch.optim.AdamW(m.parameters(),2e-3,weight_decay=wd);BS=BSZ;st=ep*max(1,len(I)*6//BS);sch=torch.optim.lr_scheduler.OneCycleLR(opt,LR,total_steps=st)
    for k in range(st):
        X=[];Y=[];M=[]
        for i in rs.choice(I,BS):
            q=V[i];s='i' if 'i' in q and rs.rand()<wi/(1+wi) else 'p';v=q[s][rs.randint(len(q[s]))];on=np.flatnonzero(v['m']);a=rs.randint(max(0,on[0]-20),max(on[0]-19,on[-1]-LN+20));u=rs.rand();
            if u<MC and i in NIDX and s in NIDX[i]:v=NIDX[i][s][rs.randint(len(NIDX[i][s]))]
            xx=noball(v['x']) if rs.rand()<MB else v['x'];on=np.flatnonzero(v['m']);a=rs.randint(max(0,on[0]-20),max(on[0]-19,on[-1]-LN+20));x=xx[:,a:a+LN].copy();n=x.shape[1]
            x[:C]=x[:C]*(1+rs.randn(C,1)*sa)+rs.randn(C,1)*na+rs.randn(C,n)*.1
            if fd:x[:C][rs.rand(C)<fd]=0
            pad=LN-n;X.append(np.pad(x,((0,0),(0,pad))));y=v['y'][a:a+LN];Y.append(np.pad(y,(0,pad)));M.append(np.pad(v['m'][a:a+LN],(0,pad)))
        X=torch.tensor(np.array(X),dtype=torch.float32);Y=torch.tensor(np.array(Y),dtype=torch.float32);M=torch.tensor(np.array(M),dtype=torch.float32)
        E=torch.zeros_like(Y);H=torch.zeros_like(Y);y1=(Y>.5).float();e=torch.nn.functional.pad(y1[:,:-1]*(1-y1[:,1:]),(1,0));h=torch.nn.functional.pad((1-y1[:,:-1])*y1[:,1:],(1,0))
        for j in range(4):E[:,j:]=torch.maximum(E[:,j:],e[:,:LN-j]);
        for j in range(3):H[:,j:]=torch.maximum(H[:,j:],h[:,:LN-j])
        o=m(X);bce=nn.functional.binary_cross_entropy_with_logits
        l=(bce(o[:,0],Y,reduction='none')+.3*bce(o[:,1],E,reduction='none')+.3*bce(o[:,2],H,reduction='none'))*M;l=l.sum()/M.sum()
        opt.zero_grad();l.backward();nn.utils.clip_grad_norm_(m.parameters(),1.);opt.step();sch.step()
    return m.eval()
def run(m,v):
    with torch.no_grad():return m(torch.tensor(v['x'][None],dtype=torch.float32))[0].numpy()
G=sorted({v['id'] if 0 else grp(v['id']) for v in NT['to']}|{v['g'] for v in P['to']}|{v['g'] for v in P['ti']}|{v['g'] for v in P['tv']});rs=np.random.RandomState(7);sz={g:sum(v['g']==g for v in P['to']+P['tv']) for g in G};F=[[] for _ in range(NF)];ld=[0]*NF
for g in sorted(G,key=lambda g:-sz[g]):k=int(np.argmin(ld));F[k].append(g);ld[k]+=sz[g]
O={};t=time.time()
NP={'n'+n:[prep(v) for v in q] for n,q in NT.items()};NP.update({n:[prep(v) for v in q] for n,q in NE.items()})
for n in NP:
    for j,v in enumerate(NP[n]):v['k']='%s/%d'%(n,j)
BP={'b'+n:[dict(v,x=noball(v['x']),k='b'+v['k']) for v in q] for n,q in list(P.items())+list(NP.items()) if n in('td','ti','sd','si','ntd','nti','nsd','nsi')}
NIDX={};
for n,q in NP.items():
    if n[1]=='t':
        for v in q:NIDX.setdefault(v['id'],{}).setdefault('i' if n=='nti' else 'p',[]).append(v)

for k,f in enumerate(F):
    m=fit(set(f),sd*100+k)
    for n in TR:
        for v in P[n]:
            if v['g'] in f:O[v['k']]=run(m,v)
    for n,q in list(NP.items())+list(BP.items()):
        for v in q:
            if v['g'] in f and n[-2]=='t':O[v['k']]=run(m,v)
m=fit(set(),sd*100+99)
for n in TE:
    for v in P[n]:O[v['k']]=run(m,v)
for n,q in list(NP.items())+list(BP.items()):
    for v in q:
        if n[-2]=='s':O[v['k']]=run(m,v)
P.update(NP);P.update(BP)
np.savez_compressed(S+out+'.npz',**O);torch.save(m.state_dict(),S+out+'.pt')
def auc(n,q=None):
    A=[(O[v['k']][0][v['m']>0],v['y'][v['m']>0]>.5,v['x'][0][v['m']>0]) for v in P[n]];s,y,z=[np.concatenate(c) for c in zip(*A)];return '%s %.3f(%.3f)'%(n,roc_auc_score(y,s),roc_auc_score(y,z))
print(out,sys.argv[3:],' '.join(auc(n) for n in('td','ti','btd','bti','ntd','nti','bntd','bnti','sd','si','bsd','bsi','nsd','nsi','bnsd','bnsi')),'%.0f秒'%(time.time()-t),flush=True)
