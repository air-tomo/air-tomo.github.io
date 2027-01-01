# 基準を変えながら、見つけた割合と余計な点を並べる（1 コマに 1 点: 一番大きい点だけを使ったときの正しさも）
import sys,os,numpy as np,torch,cv2
import tnet_onnx as tnet
torch.set_num_threads(int(os.environ.get('TH','4')));D=np.load(sys.argv[1]);N=len(D['X']);ids=np.random.default_rng(0).permutation(N)[:int(os.environ.get('N','500'))]
for p in sys.argv[2:]:
    m=tnet.load(os.path.join(os.path.dirname(os.path.abspath(__file__)),'../../../cut/bench/model_fp16.onnx'))
    if p!='orig':m.load_state_dict(torch.load(p))
    m.eval();R={}
    with torch.no_grad():
        for a in range(0,len(ids),8):
            I=ids[a:a+8];P=torch.softmax(m(torch.tensor(D['X'][I].astype(np.float32)/255)),1)[:,128:].sum(1).numpy()
            for i,q in zip(I,P):
                for th in (.2,.35,.5,.65,.8,.9):
                    n,l,st,c=cv2.connectedComponentsWithStats((q>=th).astype(np.uint8));d=[np.hypot(c[k][0]-D['Y'][i][0],c[k][1]-D['Y'][i][1]) for k in range(1,n)];r=R.setdefault((int(D['Z'][i]),th),[0,0,0,0]);r[0]+=1;r[1]+=any(x<8 for x in d);r[2]+=sum(x>=8 for x in d);r[3]+=bool(d) and d[int(np.argmax(st[1:,4]))]<8
    for z in [z for z in (1,0) if (z,.5) in R]:print(os.path.basename(p),'  易難'[z*1+2],' '.join('%.2f:%.2f/%.2f/最大%.2f'%(th,R[z,th][1]/R[z,th][0],R[z,th][2]/R[z,th][0],R[z,th][3]/R[z,th][0]) for th in (.2,.35,.5,.65,.8,.9)),flush=True)
