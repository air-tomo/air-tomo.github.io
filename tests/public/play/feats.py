import os
"""per-video: keyframes (384x216 rgb, ~2fps) -> 1 s steps: labels (scoreboard), court corners, motion grid, audio."""
import numpy as np,json,os,sys,subprocess
from PIL import Image,ImageDraw
sys.path.insert(0,os.path.join(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','..','..'),'golf-swing-app'));import swing
W0,H0=384,216;FS=W0*H0*3
GW,GH=320,180
XB=[-9,-4.5,0,4.5,9];YB=[-6,0,6.4,11.885,17.4,23.77,29.8]
def load(n):
    k=np.memmap(f'k{n}.rgb',np.uint8,'r');k=k[:len(k)//FS*FS].reshape(-1,H0,W0,3)
    dur=os.path.getsize(f'a{n}.wav')/32000
    if os.path.exists(f'k{n}.done') and os.path.exists(f'kt{n}.txt'):
        t=np.array(sorted(float(x.strip(',')) for x in open(f'kt{n}.txt').read().split() if x.strip(',')));
        if len(t)!=len(k): t=np.linspace(0,dur,len(k),endpoint=False)
    else: t=np.linspace(0,dur,len(k),endpoint=False)
    return k,t,dur
def scoreboard(k,t):
    r=k[:,8:30,10:90].astype(np.int16);w=(r.min(axis=3)>185).mean(axis=(1,2));return w
def homog(src,dst):
    A=[]
    for (x,y),(u,v) in zip(src,dst): A+= [[x,y,1,0,0,0,-u*x,-u*y,-u],[0,0,0,x,y,1,-v*x,-v*y,-v]]
    _,_,V=np.linalg.svd(np.array(A));return V[-1].reshape(3,3)
def corners(k,n):
    best=None
    for i in np.linspace(len(k)*0.1,len(k)*0.9,7).astype(int):
        im=np.asarray(Image.fromarray(np.array(k[i])).resize((480,270),Image.BICUBIC).convert('RGBA'));im.tofile(f'cf{n}.rgba')
        r=json.loads(subprocess.check_output(['node','-e',"const O=require('"+os.path.join(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','..','..'),'cut','overlay.js').replace(os.sep,'/')+"');console.log(JSON.stringify(O.autoCourt(require('fs').readFileSync('cf%s.rgba'),480,270)))"%n]))
        if r and r.get('corners') and (best is None or r['score']>best['score']): best=r
    return best
def cellmasks(c):
    D=5.485;L=23.77;Hm=homog([[-D,0],[D,0],[D,L],[-D,L]],c);ms=[]
    for yi in range(len(YB)-1):
        for xi in range(len(XB)-1):
            poly=[]
            for (x,y) in [(XB[xi],YB[yi]),(XB[xi+1],YB[yi]),(XB[xi+1],YB[yi+1]),(XB[xi],YB[yi+1])]:
                p=Hm@[x,y,1];poly.append((p[0]/p[2]*GW/1920,p[1]/p[2]*GH/1080))
            m=Image.new('L',(GW,GH));ImageDraw.Draw(m).polygon(poly,fill=1);ms.append(np.array(m,bool))
    return ms
def gray(f):  # same as app: drawImage to 160x90 then luminance
    im=Image.fromarray(np.array(f)).resize((GW,GH),Image.BILINEAR);a=np.asarray(im).astype(np.float32)
    return 0.299*a[:,:,0]+0.587*a[:,:,1]+0.114*a[:,:,2]
def build(n):
    k,t,dur=load(n)
    sbm=scoreboard(k,t)
    c=corners(k,n)
    cs=c['corners'] if c else [[-200,930],[1920,950],[1160,355],[655,348]]
    ms=cellmasks(cs)
    over=np.zeros((GH,GW),bool);over[:int(GH*0.27),:int(GW*0.27)]=True;over[:int(GH*0.45),int(GW*0.84):]=True;over[int(GH*0.85):,int(GW*0.72):]=True
    ms=[m&~over for m in ms];area=np.array([max(1,m.sum()) for m in ms])
    # 1 s steps: take keyframes nearest to integer seconds
    steps=np.arange(1,int(dur))
    idx=np.searchsorted(t,steps);idx=np.clip(idx,0,len(t)-1)
    G=[gray(k[i]) for i in idx]
    mot=np.zeros((len(steps),len(ms)+1))
    for s in range(1,len(steps)):
        d=np.abs(G[s]-G[s-1])>18
        mot[s,:-1]=[(d&m).sum() for m in ms]/area
        mot[s,-1]=(d&~over).mean()
    # labels from scoreboard (on = mean<70) at step time
    sb_on=np.interp(steps,t,((sbm>=0.006)&(sbm<0.035)).astype(float))>0.5
    env=np.fromfile(f'env{n}.f32',np.float32) if os.path.exists(f'env{n}.f32') else None
    if env is None:
        env=np.asarray(swing.audio_envelope(f'a{n}.wav',dur),np.float32);env.tofile(f'env{n}.f32')
    ht,hs=swing.detect_hits(env,7,0.3);ht=np.array(ht);hl=np.array([env[min(len(env)-1,int(round(x/swing.HOP_SEC-0.5)))] for x in ht])
    loud=np.percentile(hl,90)-6 if len(hl) else 0
    aud=np.zeros((len(steps),4))
    for s,T in enumerate(steps):
        m=(ht>=T-0.5)&(ht<T+0.5);aud[s,0]=m.sum();aud[s,1]=(hl[m]-loud).max() if m.any() else -30
        e=env[int((T-0.5)/swing.HOP_SEC):int((T+0.5)/swing.HOP_SEC)];aud[s,2]=np.median(e) if len(e) else -60;aud[s,3]=(m&(hl>=loud)).sum()
    np.savez(f'F{n}.npz',steps=steps,mot=mot,aud=aud,sb=sb_on,sbm=sbm,t=t,corners=np.array(cs),court_ok=c is not None,loud=loud)
    print(n,'steps',len(steps),'court',c and round(c['score'],2),'sb frac %.2f'%sb_on.mean())
for n in sys.argv[1:]: build(n)
