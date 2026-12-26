# net.py 種 組(0-5, 6=全部) フォルダ : 手前の選手の骨格（毎秒 8 枚）の動きだけで「プレー中か」を 0.5 秒ごとに当てる
import json,sys,os,time,re,numpy as np,torch,torch.nn as nn
from sklearn.metrics import roc_auc_score as auc
torch.set_num_threads(1);S=os.path.dirname(os.path.abspath(__file__))+'/';sd,fo=int(sys.argv[1]),int(sys.argv[2]);out=S+sys.argv[3]+'/';os.makedirs(out,exist_ok=True)
K=dict(a.split('=') for a in sys.argv[4:]);ch=int(K.get('ch',64));ep=int(K.get('ep',2500));NF=6;dr=.2;q=64
u=open(S+'rally_net.py').read();exec(re.search(r"^W=\('sh'.*$",u,re.M).group(0))
J=json.load(open(S+'list.json'));V={}
for i,v in J.items():
    if not os.path.exists(S+K.get('m','m')+'/%s.npy'%i):continue
    v=dict(v);v['grp']=v['grp'] or grp(i);x=np.load(S+K.get('m','m')+'/%s.npy'%i);n=len(x)//4;x=x[:4*n];t=.25+np.arange(n)*.5;y=np.zeros(n,np.float32)
    for a,b in v['p']:y=np.maximum(y,np.clip((np.minimum(t+.25,b)-np.maximum(t-.25,a))/.5,0,1))
    m=((t>=v['A'])&(t<=v['E'])).astype(np.float32)
    for a,b in v['mk']:m[(t>=a)&(t<=b)]=0
    V[i]=dict(v,x=x,y=y,m=m,n=n)
SW=[0,2,1,4,3,6,5,8,7,10,9,12,11,14,13,16,15]
def feat(x):   # 骨格の形・見えるか・形の速さ・体の中心の速さ（身長で割る）。画面のどこにいるかは入れない
    on=x[:,54:55];h=np.maximum(x[:,53:54],.02);vis=x[:,34:51];d=np.zeros((len(x),36),np.float32);both=on[1:]*on[:-1]
    c=np.concatenate([x[:,51:52]*960/540/h,x[:,52:53]/h],1);w=np.concatenate([vis,vis],1)
    d[1:,:34]=np.clip((x[1:,:34]-x[:-1,:34])*4*w[1:]*w[:-1]*both,-2,2);d[1:,34:]=np.clip((c[1:]-c[:-1])*4,-2,2)*both
    return np.concatenate([x[:,:34]*2,vis,d,on,h*3],1).T
def half(x):   # 1 枚おきに見て、間は前後の真ん中で埋めた形（アプリの ServeScan.fill と同じ）
    x=x.copy();a=x[:-2:2];b=x[2::2];n=min(len(a),len(b));a=a[:n];b=b[:n];on=a[:,54:55]*b[:,54:55];v=a[:,34:51]*b[:,34:51];w=np.concatenate([v,v],1)
    c=np.zeros((n,55),np.float32);c[:,:34]=(a[:,:34]+b[:,:34])/2*w;c[:,34:51]=v;c[:,51:54]=(a[:,51:54]+b[:,51:54])/2;c[:,54:]=1;x[1:2*n:2]=c*on
    if len(x)%2==0:x[-1]=0
    return x
def aug(x,rs):
    x=half(x) if rs.rand()<.6 else x.copy();j=x[:,34:51]
    if rs.rand()<.5:
        x[:,:17]=-x[:,SW];x[:,17:34]=x[:,[17+k for k in SW]];x[:,34:51]=j[:,SW];x[:,51]=np.where(x[:,54]>0,1-x[:,51],0)
    x[:,:17]*=np.exp(rs.randn()*.1);x[:,17:34]*=np.exp(rs.randn()*.07);x[:,53]*=np.exp(rs.randn()*.3);x[:,:34]+=rs.randn(len(x),34)*rs.uniform(0,.02)
    z=rs.rand(len(x),17)<rs.choice([0,.1,.2,.3]);z|=(rs.rand(17)<rs.choice([0,.1,.2]))[None];x[:,34:51][z]=0;x[:,:17][z]=0;x[:,17:34][z]=0
    if rs.rand()<.3:
        a=rs.randint(len(x));x[a:a+rs.randint(4,40)]=0
    return x
class R(nn.Module):
    def __init__(s,c,d):super().__init__();s.a=nn.Conv1d(c,2*c,3,padding=d,dilation=d);s.n=nn.GroupNorm(4,c);s.d=nn.Dropout(dr)
    def forward(s,x):u,v=s.a(s.d(s.n(x))).chunk(2,1);return x+torch.tanh(u)*torch.sigmoid(v)
class N(nn.Module):
    def __init__(s):super().__init__();s.a=nn.Conv1d(89,ch,3,1,1);s.b=nn.Sequential(R(ch,1),R(ch,2),R(ch,4));s.p=nn.Conv1d(ch,ch,4,4);s.c=nn.Sequential(R(ch,1),R(ch,2));s.o=nn.Conv1d(ch,1,1)
    def forward(s,x):return s.o(torch.relu(s.c(torch.relu(s.p(s.b(s.a(x)))))))[:,0]
G=sorted({v['grp'] for v in V.values() if v['set']=='tr'});sz={g:sum(v['grp']==g for v in V.values() if v['set']=='tr') for g in G};F=[[] for _ in range(NF)];ld=[0]*NF
for g in sorted(G,key=lambda g:(-sz[g],g)):k=int(np.argmin(ld));F[k].append(g);ld[k]+=sz[g]
hold=set(F[fo]) if fo<NF else set();TR=[i for i,v in V.items() if v['set']=='tr' and v['grp'] not in hold and v['sc']]
torch.manual_seed(sd*10+fo);rs=np.random.RandomState(sd*10+fo);m=N();opt=torch.optim.AdamW(m.parameters(),3e-3,weight_decay=.05);sch=torch.optim.lr_scheduler.OneCycleLR(opt,3e-3,total_steps=ep);T0=time.time()
for k in range(ep):
    X=[];Y=[];M=[]
    for _ in range(24):
        v=V[TR[rs.randint(len(TR))]];on=np.flatnonzero(v['m'])
        for _ in range(20):
            a=rs.randint(max(0,on[0]-5),max(1,min(v['n']-q-1,on[-1]-q//2)))
            if v['m'][a:a+q].sum()>10:break
        x=v['x'][4*a:4*(a+q)]
        if len(x)<4*q:x=np.pad(x,((0,4*q-len(x)),(0,0)))
        P=lambda z:np.pad(z[a:a+q],(0,max(0,q-len(z[a:a+q]))));X.append(feat(aug(x,rs)));Y.append(P(v['y']));M.append(P(v['m']))
    X=torch.tensor(np.array(X),dtype=torch.float32);Y=torch.tensor(np.array(Y));M=torch.tensor(np.array(M));o=m(X)
    l=(nn.functional.binary_cross_entropy_with_logits(o,Y,reduction='none')*M).sum()/M.sum();opt.zero_grad();l.backward();nn.utils.clip_grad_norm_(m.parameters(),1.);opt.step();sch.step()
    if k%500==499:print(k+1,'%.3f'%l.item(),'%.0f秒'%(time.time()-T0),flush=True)
m.eval();torch.save(m.state_dict(),out+'%d_%d.pt'%(sd,fo));O={}
with torch.no_grad():
    for i,v in V.items():
        if v['set']=='te' or v['grp'] in hold or fo==NF:O[i]=m(torch.tensor(feat(v['x'])[None],dtype=torch.float32))[0].numpy()
np.savez_compressed(out+'%d_%d.npz'%(sd,fo),**O)
def s(st):
    a=[auc(V[i]['y'][V[i]['m']>0]>.5,O[i][V[i]['m']>0]) for i in O if V[i]['set']==st and V[i]['sc'] and 0<V[i]['y'][V[i]['m']>0].mean()<1];return '%s %d本 %.3f'%(st,len(a),np.mean(a)) if a else ''
print('結果',sd,fo,s('tr') if fo<NF else '',s('te'),'%.0f秒'%(time.time()-T0))
