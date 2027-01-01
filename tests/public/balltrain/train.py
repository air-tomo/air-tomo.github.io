# train2.py data.npz out.pt steps : 球らしさ（128 以上の級の確率の和）を、中心は 1・周りの輪は無視・外は 0 として学ぶ
import sys,os,time,numpy as np,torch
import tnet_onnx as tnet
torch.set_num_threads(int(os.environ.get('TH','2')));DD=[np.load(f) for f in sys.argv[1].split(',')];X=np.concatenate([d['X'] for d in DD]);Y=np.concatenate([d['Y'] for d in DD]);Z=np.concatenate([np.where(d['V']=='rv',2,d['Z']) for d in DD]);Y[Z==1]-=(.73,.8);Y[Z==0]-=(0,-.41)
O=os.path.join(os.path.dirname(os.path.abspath(__file__)),'../../../cut/bench/model_fp16.onnx');m=tnet.load(O);FZ=int(os.environ.get('FREEZE','4'));C=[l for l in m.L if isinstance(l,tnet.B)]
for b in C[:FZ]:
    for p in b.parameters():p.requires_grad=False
if os.environ.get('INIT'):m.load_state_dict(torch.load(os.environ['INIT']))
opt=torch.optim.Adam([p for p in m.parameters() if p.requires_grad],lr=float(os.environ.get('LR','2e-5')));W=float(os.environ.get('FG','.02'));KD=float(os.environ.get('KD','1'))

m.train()
for q in m.modules():
    if isinstance(q,torch.nn.BatchNorm2d):q.eval()
LR=float(os.environ.get('LR','2e-5'));HN=float(os.environ.get('HN','.005'))
yy,xx=np.mgrid[0:128,0:320];rng=np.random.default_rng(0);H,E=np.nonzero(Z==1)[0],np.nonzero(Z==0)[0];Q=np.nonzero(Z==2)[0];la=[];t0=time.time();B=4
for s in range(int(sys.argv[3])):
    I=np.concatenate([rng.choice(H,2),rng.choice(E,1),rng.choice(Q if len(Q) else E,1)]);x=X[I].astype(np.float32)/255;y=Y[I].copy()
    if rng.random()<.5:x=x[:,:,:,::-1].copy();y[:,0]=319-y[:,0]
    x=np.clip(x*rng.uniform(.8,1.2)+rng.uniform(-.06,.06),0,1).astype(np.float32);x=torch.tensor(x)
    d=torch.tensor(np.stack([np.hypot(xx-a,yy-b) for a,b in y]).astype(np.float32));z=m(x);lp=torch.log_softmax(z,1);hi=torch.logsumexp(lp[:,128:],1);lo=torch.logsumexp(lp[:,:128],1)
    fg=d<=1.9;bg=d>4
    # 中心は今のモデルの山の形（242・220・135…）にも寄せる。外は今のモデルの出力をまねる（今の見え方を忘れない）
    tg=(242*torch.exp(-d**2/6.8)).round().long().clamp(0,255);ce=-lp.gather(1,tg[:,None])[:,0]

    loss=W*(-hi[fg].mean()*1.0+ce[fg].mean()*.3)+(-lo[bg]).mean()*KD+ce[d>6].mean()*KD
    hn=torch.stack([torch.topk((-lo[k])[d[k]>6],60)[0].mean() for k in range(len(d))]).mean();loss=loss+HN*hn
    for g in opt.param_groups:g['lr']=LR*min(1,(s+1)/20)*.5*(1+np.cos(np.pi*s/int(sys.argv[3])))
    opt.zero_grad();loss.backward();opt.step();la.append([-hi[fg].mean().item(),-lo[bg].mean().item(),hn.item()])
    if s%20==19:print(s+1,np.round(np.mean(la[-20:],0),5),round(time.time()-t0),flush=True);torch.save(m.state_dict(),sys.argv[2])
