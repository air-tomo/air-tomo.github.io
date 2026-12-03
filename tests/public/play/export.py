import numpy as np,json,torch,tcn
V='002,003,004,005,006,007,008,011,012,013,014'.split(',')
D=[tcn.base(n) for n in V];out={'mu':None,'sd':None,'nets':[]}
for s in range(3):
    net,mu,sd=tcn.train(D,seed=s)
    out['mu']=mu.round(6).tolist();out['sd']=sd.round(6).tolist()
    layers=[]
    for m in net.f:
        if isinstance(m,torch.nn.Conv1d):
            layers.append({'w':np.round(m.weight.detach().numpy(),5).tolist(),'b':np.round(m.bias.detach().numpy(),5).tolist(),'d':m.dilation[0]})
    out['nets'].append(layers)
    torch.save(net.state_dict(),f'final{s}.pt')
json.dump(out,open('play_model.json','w'),separators=(',',':'))
# reference predictions for parity tests
import numpy as np
P={}
for n in ['002','010']:
    x,_=tcn.base(n);ps=[]
    for s in range(3):
        net=tcn.Net(x.shape[1]);net.load_state_dict(torch.load(f'final{s}.pt'));net.eval();ps.append(tcn.predict((net,np.array(out['mu'],np.float32),np.array(out['sd'],np.float32)),x))
    P[n]=np.mean(ps,0)
np.save('final_ref.npy',P,allow_pickle=True);print('ok')
