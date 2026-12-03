import numpy as np,sys,tcn
M='002,003,004,005,006,007,008,011,012,013,014'.split(',');PR=['010','015']
D={n:tcn.base(n) for n in M+PR};P={};S=int(sys.argv[2]) if len(sys.argv)>2 else 3
for n in M:
    P[n]=np.mean([tcn.predict(tcn.train([D[m] for m in M if m!=n],seed=s),D[n][0]) for s in range(S)],0);y=D[n][1]
    print(n,'AUC %.3f'%tcn.auc(P[n][y==1],P[n][y==0]),flush=True)
nets=[tcn.train([D[m] for m in M],seed=s) for s in range(S)]
for n in PR: P[n]=np.mean([tcn.predict(N,D[n][0]) for N in nets],0);print(n,'predpos %.2f'%(P[n]>0.5).mean())
np.save(sys.argv[1],P,allow_pickle=True)
