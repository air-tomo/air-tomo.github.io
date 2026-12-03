import numpy as np,json,sys
from train import feat,fit,pred,auc
def labels(n,steps):
    T=json.load(open(f'truth{n}.json'));y=np.zeros(len(steps))
    for a,b in T['points']+T['faults']: y[(steps>=a)&(steps<=b)]=1
    return y
def data(n,ball=False):
    X,_=feat(n,ball=ball);st=np.load(f'F{n}.npz')['steps'];return X,labels(n,st)
def lovo(vids,ball=False,l2=1.0):
    D={n:data(n,ball) for n in vids};P={}
    for n in vids:
        M=fit(np.concatenate([D[m][0] for m in vids if m!=n]),np.concatenate([D[m][1] for m in vids if m!=n]),l2=l2);P[n]=pred(M,D[n][0])
        y=D[n][1]
        print(n,'AUC %.3f'%(auc(P[n][y==1],P[n][y==0]) if y.any() and (y==0).any() else -1),'pos %.2f predpos %.2f'%(y.mean(),(P[n]>0.5).mean()),flush=True)
    return P
if __name__=='__main__':
    V=sys.argv[1].split(',');P=lovo(V,ball='ball' in sys.argv);np.save(sys.argv[2],P,allow_pickle=True)
