# train the app's model on all 11 public matches (inputs: motion 25 + sound 4 + motion change 25, point seconds weighted x2) -> play_model.json
# usage: python3 export.py [nets=6]   (then embed play_model.json in cut/play_model.js as base64, see make_model_js.py)
import numpy as np,json,torch,tcn,sys,multiprocessing as mp
V='002,003,004,005,006,007,008,011,012,013,014'.split(',');N=int(sys.argv[1]) if len(sys.argv)>1 else 6
def job(s):
    torch.set_num_threads(1);np.random.seed(s)
    D=[tcn.base(n,extra=True) for n in V];net,mu,sd=tcn.train(D,seed=s,pw=2.0);torch.save(net.state_dict(),f'final{s}.pt');return mu,sd   # missing a point costs twice a false second
if __name__=='__main__':
    with mp.Pool(4) as pool: R=pool.map(job,range(N))
    mu,sd=R[0];out={'mu':mu.round(6).tolist(),'sd':sd.round(6).tolist(),'nets':[]}
    x,_=tcn.base('002',extra=True)
    for s in range(N):
        net=tcn.Net(x.shape[1]);net.load_state_dict(torch.load(f'final{s}.pt'));layers=[]
        for m in net.f:
            if isinstance(m,torch.nn.Conv1d):
                layers.append({'w':np.round(m.weight.detach().numpy(),5).tolist(),'b':np.round(m.bias.detach().numpy(),5).tolist(),'d':m.dilation[0]})
        out['nets'].append(layers)
    json.dump(out,open('play_model.json','w'),separators=(',',':'));print('nets',N)
