import numpy as np,glob,sys
def auc(p,q): 
    p=np.asarray(p);q=np.sort(np.asarray(q));return np.mean((np.searchsorted(q,p,'left')+np.searchsorted(q,p,'right'))/2/len(q))
def feat(n,K=4,ball=True):
    d=np.load(f'F{n}.npz');m=d['mot'];a=d['aud'].copy()
    from ballfeat import bfeat
    B=bfeat(n,d['steps'],d['corners']) if ball else None
    # normalize motion by video median of total motion
    base=np.median(m[:,-1])+1e-4
    m=np.log1p(m/base)
    a[:,2]=a[:,2]-np.median(a[:,2])
    x=np.concatenate([m,a]+([B[:,:7]] if B is not None else []),1)
    T=len(x);X=[]
    for o in range(-K,K+1):
        X.append(x[np.clip(np.arange(T)+o,0,T-1)])
    X=np.concatenate(X+[np.stack([x[max(0,i-8):i+9].mean(0) for i in range(T)]),np.stack([x[max(0,i-8):i+9].max(0) for i in range(T)])],1)
    return X,d['sb'].astype(float)
def fit(X,y,l2=1.0,it=300,lr=0.1):
    mu=X.mean(0);sd=X.std(0)+1e-6;Z=(X-mu)/sd;w=np.zeros(Z.shape[1]);b=0.
    for _ in range(it):
        p=1/(1+np.exp(-(Z@w+b)));g=Z.T@(p-y)/len(y)+l2*w/len(y);w-=lr*g*10;b-=lr*(p-y).mean()*10
    return mu,sd,w,b
def pred(M,X):
    mu,sd,w,b=M;return 1/(1+np.exp(-(((X-mu)/sd)@w+b)))
if __name__=='__main__':
    vids=sys.argv[1:];D={n:feat(n) for n in vids}
    for n in vids:
        Xtr=np.concatenate([D[m][0] for m in vids if m!=n]);ytr=np.concatenate([D[m][1] for m in vids if m!=n])
        M=fit(Xtr,ytr);p=pred(M,D[n][0]);y=D[n][1]
        acc=((p>0.5)==y).mean()
        print(n,'AUC %.2f'%(auc(p[y==1],p[y==0]) if y.any() else -1),'acc %.2f'%acc,'pos frac %.2f'%y.mean(),'pred pos %.2f'%(p>0.5).mean())
