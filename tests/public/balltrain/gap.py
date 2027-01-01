# 追跡の途切れ（0.07〜0.6 秒）を前後の道すじで補えるか数える。つなぎ方: 1 本の放物線 / 落ちる線と上がる線の交点（バウンド）
import json,os,sys,numpy as np
S=os.environ.get('BT','.')+'/'
def runs(T):
    P=[r for r in T if r[1] is not None];o=[]
    for r in P:
        if o and r[0]-o[-1][-1][0]<.1 and np.hypot(r[1]-o[-1][-1][1],r[2]-o[-1][-1][2])<160:o[-1].append(r)
        else:o.append([r])
    return [c for c in o if len(c)>=4]
def fit(c):t=np.array([r[0] for r in c]);return np.polyfit(t,[r[1] for r in c],1),np.polyfit(t,[r[2] for r in c],min(2,len(c)-2) if len(c)>4 else 1)
def gaps(T):
    R=runs(T);o=[]
    for a,b in zip(R,R[1:]):
        g=b[0][0]-a[-1][0]
        if not .1<g<=.6:continue
        A,B=a[-6:],b[:6];fa,fb=fit(A),fit(B);c=A+B;t=np.array([r[0] for r in c]);m=t.mean()
        pu=np.polyfit(t-m,[r[1] for r in c],2);pv=np.polyfit(t-m,[r[2] for r in c],2)
        e=max(np.abs(np.polyval(pu,t-m)-[r[1] for r in c]).max(),np.abs(np.polyval(pv,t-m)-[r[2] for r in c]).max())
        if e<14:o.append(('放物線',a[-1][0],b[0][0],(m,pu.tolist(),pv.tolist())));continue
        # バウンド: 交点の時刻と、そのときの横の位置のずれ
        ts=np.linspace(a[-1][0],b[0][0],60);d=np.polyval(fa[1],ts)-np.polyval(fb[1],ts);k=int(np.argmin(np.abs(d)));du=abs(np.polyval(fa[0],ts[k])-np.polyval(fb[0],ts[k]))
        va=np.polyval(np.polyder(fa[1]),ts[k]);vb=np.polyval(np.polyder(fb[1]),ts[k])
        if abs(d[k])<15 and du<40 and va>50 and vb<-20:o.append(('バウンド',a[-1][0],b[0][0],(ts[k],[x.tolist() for x in fa],[x.tolist() for x in fb])))
        else:o.append(('不明',a[-1][0],b[0][0],(e,du,va,vb)))
    return o
if __name__=='__main__':
    for i in 'nk1 yc oa03 wb1 ya fr11 ch1 nk2'.split():
        T=json.load(open(S+'bt/ball_%s_0.json'%i))['track'];G=gaps(T);n={}
        for g in G:n.setdefault(g[0],[0,0]);n[g[0]][0]+=1;n[g[0]][1]+=round((g[2]-g[1])*30)-1
        print(i,{k:'%d か所・%d コマ'%tuple(v) for k,v in n.items()})
