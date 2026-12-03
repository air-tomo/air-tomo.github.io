"""tests/data/play_ref.json: Python reference numbers for tests/test_play.js (no video data, only derived numbers)
  - synthetic 320x180 grey frames (formula in test_play.js) -> motion rows and serve-side histograms (app rasterization)
  - one public match (BrianGuo/Tennis_Data 002): per-second motion + sound features and the model probabilities
run in the data directory: python3 make_fixture.py <repo>/tests/data/play_ref.json"""
import numpy as np,json,sys,torch
sys.argv,out=[sys.argv[0]],sys.argv[1]
import mot3,tcn
from side2 import Vid3
D=5.485;L=23.77;GW,GH=320,180
def synth(k):
    Y,X=np.mgrid[0:GH,0:GW].astype(np.float64)
    return (128+100*np.sin(X*0.07*(k+1)+Y*0.05*(k+2))*np.cos(Y*0.031*(k+1))).astype(np.float32)
c=np.load('F002.npz')['corners'];ov=mot3.over();ms=[m&~ov for m in mot3.masks(c)];area=np.array([max(1,m.sum()) for m in ms])
v=Vid3.__new__(Vid3)
from ballfeat import homog
Hi=np.linalg.inv(homog([[-D,0],[D,0],[D,L],[-D,L]],c));vv,uu=np.mgrid[0:180,0:320];P=np.stack([(uu.ravel()+0.5)*6,(vv.ravel()+0.5)*6,np.ones(uu.size)])
G=Hi@P;gx=(G[0]/G[2]).reshape(180,320);gy=(G[1]/G[2]).reshape(180,320)
near=(gy>-8)&(gy<1.5)&(np.abs(gx)<6);far=(gy>22.3)&(gy<34)&(np.abs(gx)<6);bn=np.clip(((gx+6)/12*120).astype(int),0,119)
rows=[]
for k in range(1,3):
    a,b=synth(k-1),synth(k);dd=np.abs(b-a)>18
    mot=list(((np.array([(dd&m).sum() for m in ms]))/area))+[float((dd&~ov).mean())]
    d2=np.abs(b-a)>25
    rows.append({'mot':[float(x) for x in mot],'hn':np.bincount(bn[d2&near],minlength=120).tolist(),'hf':np.bincount(bn[d2&far],minlength=120).tolist()})
d=np.load('F002.npz');x,_=tcn.base('002',extra=True)
M=json.load(open('play_model.json'));nets=[]
for s in range(len(M['nets'])):
    net=tcn.Net(x.shape[1]);net.load_state_dict(torch.load(f'final{s}.pt'));net.eval();nets.append(net)
mu=np.array(M['mu'],np.float32);sd=np.array(M['sd'],np.float32)
p=np.mean([tcn.predict((n,mu,sd),x) for n in nets],0)
json.dump({'corners':c.tolist(),'synth':rows,'steps':d['steps'].tolist(),'mot':np.round(d['mot'],6).tolist(),'aud':np.round(d['aud'],5).tolist(),'p':np.round(p,5).tolist()},open(out,'w'),separators=(',',':'))
print('wrote',out)
