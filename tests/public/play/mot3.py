"""recompute F*.npz 'mot' with the app's cell rasterization (pixel centre inside quad, edges included)"""
import numpy as np,sys
_a=sys.argv;sys.argv=[_a[0]];import feats as F;sys.argv=_a
D=5.485;L=23.77;GW,GH=320,180
def masks(c):
    Hm=F.homog([[-D,0],[D,0],[D,L],[-D,L]],c);Y,X=np.mgrid[0:GH,0:GW].astype(float);X+=0.5;Y+=0.5;ms=[]
    for yi in range(len(F.YB)-1):
        for xi in range(len(F.XB)-1):
            q=[]
            for (x,y) in [(F.XB[xi],F.YB[yi]),(F.XB[xi+1],F.YB[yi]),(F.XB[xi+1],F.YB[yi+1]),(F.XB[xi],F.YB[yi+1])]:
                p=Hm@[x,y,1];q.append((p[0]/p[2]*GW/1920,p[1]/p[2]*GW/1920))
            pos=np.zeros(X.shape,bool);neg=np.zeros(X.shape,bool)
            for i in range(4):
                a=q[i];b=q[(i+1)%4];cr=(b[0]-a[0])*(Y-a[1])-(b[1]-a[1])*(X-a[0]);pos|=cr>1e-9;neg|=cr<-1e-9
            ms.append(~(pos&neg))
    return ms
def over():
    o=np.zeros((GH,GW),bool);o[:int(GH*0.27),:int(GW*0.27)]=True;o[:int(GH*0.45),int(GW*0.84):]=True;o[int(GH*0.85):,int(GW*0.72):]=True;return o
def run(n):
    k,t,dur=F.load(n);d=dict(np.load(f'F{n}.npz'));ov=over()
    ms=[m&~ov for m in masks(d['corners'])];area=np.array([max(1,m.sum()) for m in ms])
    idx=np.clip(np.searchsorted(t,d['steps']),0,len(t)-1);mot=np.zeros((len(idx),25));prev=None
    for s,i in enumerate(idx):
        g=F.gray(k[i])
        if prev is not None:
            dd=np.abs(g-prev)>18;mot[s,:-1]=[(dd&m).sum() for m in ms]/area;mot[s,-1]=(dd&~ov).mean()
        prev=g
    d['mot_pil']=d.get('mot_pil',d['mot']);d['mot']=mot;np.savez(f'F{n}.npz',**d);print(n,flush=True)
if __name__=='__main__':
    for n in sys.argv[1:]: run(n)
