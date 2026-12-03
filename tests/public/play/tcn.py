import numpy as np,json,sys,torch,torch.nn as nn
from train2 import labels
from train import auc
torch.set_num_threads(4)
def base(n,ball=False,extra=False):
    d=np.load(f'F{n}.npz');m=d['mot'];a=d['aud'].copy()
    m=np.log1p(m/(np.median(m[:,-1])+1e-4));a[:,2]=a[:,2]-np.median(a[:,2])
    x=[m,a]
    if extra: x.append(np.abs(np.r_[np.zeros((1,25)),np.diff(m,axis=0)]))   # change of motion from 1 s before
    if ball:
        from ballfeat import bfeat
        B=bfeat(n,d['steps'],d['corners']);x.append(B[:,:7] if B is not None else np.zeros((len(m),7)))
    return np.concatenate(x,1).astype(np.float32),labels(n,d['steps']).astype(np.float32)
class Net(nn.Module):
    def __init__(s,d,h=32):
        super().__init__()
        L=[nn.Conv1d(d,h,1)]
        for dl in [1,2,4,8,1]:
            L+=[nn.Conv1d(h,h,3,padding=dl,dilation=dl),nn.GELU(),nn.Dropout(0.2)]
        L+=[nn.Conv1d(h,1,1)];s.f=nn.Sequential(*L)
    def forward(s,x): return s.f(x.transpose(1,2)).squeeze(1)
def train(D,ep=300,seed=0,pw=1.0):
    torch.manual_seed(seed)
    X=np.concatenate([x for x,_ in D]);mu=X.mean(0);sd=X.std(0)+1e-6
    net=Net(X.shape[1]);opt=torch.optim.AdamW(net.parameters(),3e-3,weight_decay=1e-2)
    seqs=[(torch.tensor((x-mu)/sd),torch.tensor(y)) for x,y in D]
    for e in range(ep):
        net.train()
        for x,y in seqs:
            T=len(x);L=min(T,240);i=np.random.randint(0,T-L+1)
            xx=x[i:i+L][None];yy=y[i:i+L][None]
            loss=nn.functional.binary_cross_entropy_with_logits(net(xx),yy,pos_weight=torch.tensor(pw));opt.zero_grad();loss.backward();opt.step()
    net.eval();return net,mu,sd
def predict(M,x):
    net,mu,sd=M
    with torch.no_grad(): return torch.sigmoid(net(torch.tensor((x-mu)/sd)[None])[0]).numpy()
if __name__=='__main__':
    V=sys.argv[1].split(',');ball='ball' in sys.argv;D={n:base(n,ball) for n in V};P={}
    for n in V:
        ps=[]
        for seed in range(3):
            M=train([D[m] for m in V if m!=n],seed=seed);ps.append(predict(M,D[n][0]))
        P[n]=np.mean(ps,0);y=D[n][1]
        print(n,'AUC %.3f'%(auc(P[n][y==1],P[n][y==0]) if y.any() else -1),'predpos %.2f'%(P[n]>0.5).mean(),flush=True)
    np.save(sys.argv[2],P,allow_pickle=True)
