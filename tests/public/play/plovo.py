import numpy as np,sys,json,torch,torch.nn as nn,multiprocessing as mp
import tcn
M='002,003,004,005,006,007,008,011,012,013,014'.split(',');PR=['010','015']
CFG=json.loads(sys.argv[2]) if len(sys.argv)>2 else {}
def feats(n):
    x,y=tcn.base(n)
    if CFG.get('nofault'):
        T=json.load(open(f'truth{n}.json'));st=np.load(f'F{n}.npz')['steps'];y=np.zeros(len(st),np.float32)
        for a,b in T['points']: y[(st>=a)&(st<=b)]=1
    if CFG.get('target')=='serve':
        T=json.load(open(f'truth{n}.json'));st=np.load(f'F{n}.npz')['steps'];y=np.zeros(len(st),np.float32)
        for a,b in T['points']+T['faults']: y[(st>=a-0.5)&(st<=a+1.5)]=1
    if CFG.get('extra'):
        d=np.load(f'F{n}.npz');m=d['mot']
        # motion change between consecutive seconds and its local mean
        dm=np.r_[np.zeros((1,25)),np.diff(np.log1p(m/(np.median(m[:,-1])+1e-4)),axis=0)]
        x=np.concatenate([x,np.abs(dm).astype(np.float32)],1)
    if CFG.get('pos'):
        x=np.concatenate([x,np.load(f'pos{n}.npy')],1)
    return x,y
class Net(nn.Module):
    def __init__(s,d,h,dil,drop):
        super().__init__();L=[nn.Conv1d(d,h,1)]
        for dl in dil: L+=[nn.Conv1d(h,h,3,padding=dl,dilation=dl),nn.GELU(),nn.Dropout(drop)]
        L+=[nn.Conv1d(h,1,1)];s.f=nn.Sequential(*L)
    def forward(s,x): return s.f(x.transpose(1,2)).squeeze(1)
def train(D,seed):
    torch.set_num_threads(1);torch.manual_seed(seed);np.random.seed(seed)
    X=np.concatenate([x for x,_ in D]);mu=X.mean(0);sd=X.std(0)+1e-6
    net=Net(X.shape[1],CFG.get('h',32),CFG.get('dil',[1,2,4,8,1]),CFG.get('drop',0.2));opt=torch.optim.AdamW(net.parameters(),CFG.get('lr',3e-3),weight_decay=CFG.get('wd',1e-2))
    seqs=[(torch.tensor((x-mu)/sd),torch.tensor(y)) for x,y in D];L=CFG.get('L',240)
    for e in range(CFG.get('ep',300)):
        net.train()
        for x,y in seqs:
            T=len(x);LL=min(T,L);i=np.random.randint(0,T-LL+1);xx=x[i:i+LL][None]
            if CFG.get('noise'): xx=xx+CFG['noise']*torch.randn_like(xx)
            loss=nn.functional.binary_cross_entropy_with_logits(net(xx),y[i:i+LL][None],pos_weight=torch.tensor(CFG.get('pw',1.0)));opt.zero_grad();loss.backward();opt.step()
    net.eval();return net,mu,sd
def job(args):
    hold,seed=args;X=CFG.get('trainx',[]);D={n:feats(n) for n in M+PR+X}
    tr=[D[m] for m in M+X if m!=hold];net,mu,sd=train(tr,seed);out={}
    with torch.no_grad():
        for n in ([hold] if hold!='ALL' else PR):
            out[n]=torch.sigmoid(net(torch.tensor((D[n][0]-mu)/sd)[None])[0]).numpy()
    return hold,seed,out
if __name__=='__main__':
    S=CFG.get('seeds',3);s0=CFG.get('seed0',0);jobs=[(h,s) for h in M+['ALL'] for s in range(s0,s0+S)]
    with mp.Pool(4) as pool: R=pool.map(job,jobs)
    P={}
    for h,s,o in R:
        for n,p in o.items(): P.setdefault(n,[]).append(p)
    P={n:np.mean(v,0) for n,v in P.items()};np.save(sys.argv[1],P,allow_pickle=True)
    if CFG.get('target')=='serve': sys.exit(0)
    from evalall import evaluate
    for kw in [dict(hi=0.5,lo=0.3,nohit=True,pp=2,pq=3,sm=0),dict(hi=0.5,lo=0.3,nohit=True,pp=2,pq=3,sm=0,sl=True)]:
        a,b=evaluate(P,'F',kw,verbose=False);print(json.dumps(CFG),'sl' if kw.get('sl') else 'nosl','A %.3f B %.3f'%(a,b),flush=True)
