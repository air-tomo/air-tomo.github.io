# svtruth.py <id>: SwingVision score box (top left) shown = a serve in play. Same score in the next box = fault/let (not a point)
import sys,subprocess,json,numpy as np
id=sys.argv[1]
raw=subprocess.run(['ffmpeg','-nostdin','-v','error','-i',f'v/{id}.mp4','-vf','fps=2,crop=330:64:0:14','-f','rawvideo','-pix_fmt','gray','-'],capture_output=True).stdout
a=np.frombuffer(raw,np.uint8).reshape(-1,64,330)
vis=np.median(a[:,4:58,10:300].reshape(len(a),-1),axis=1)<50
iv=[];s=None
for i,v in enumerate(vis):
  if v and s is None: s=i
  if not v and s is not None: iv.append([s,i]); s=None
if s is not None: iv.append([s,len(vis)])
m=[]
for x in iv:
  if m and x[0]-m[-1][1]<5: m[-1][1]=x[1]
  else: m.append(x)
h=json.load(open(f'lab/{id}.hits.json'))
m=[x for x in m if x[1]-x[0]>=4 and any(x[0]/2-1<=t<=x[1]/2+1 for t in h)]
def sig(x):
  # frame 1 s into the box (the slide-in is over); digits = bright pixels in the right 40% of the dark box
  f=a[min(x[0]+2,x[1]-1)].astype(int)
  dark=(f<50).mean(0)>0.5; cols=np.where(dark)[0]
  if len(cols)<50: return None
  r=cols.max(); l=cols.min(); w=r-l
  d=f[:, int(r-0.4*w):r] > 150
  return d
def same(p,q):
  if p is None or q is None: return False
  best=0
  for sh in range(-6,7):
    n=min(p.shape[1],q.shape[1])-abs(sh)-1
    if n<20: continue
    A=p[:, max(0,sh):max(0,sh)+n]; B=q[:, max(0,-sh):max(0,-sh)+n]
    u=(A|B).sum(); best=max(best,(A&B).sum()/u if u else 0)
  return best>0.8
S=[sig(x) for x in m]
pts=[];faults=[]
for k,x in enumerate(m):
  iv2=[x[0]/2,x[1]/2]
  if k+1<len(m) and m[k+1][0]-x[1]<60 and same(S[k],S[k+1]): faults.append(iv2)
  else: pts.append(iv2)
json.dump({'points':pts,'faults':faults,'src':'swingvision score box'},open(f'truth/{id}.json','w')); print(id,len(pts),'faults',len(faults))
