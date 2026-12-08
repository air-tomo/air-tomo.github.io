# sheet2.py <id> <hits.json> [crop x,y,w,h on 960x540]: 1 thumbnail per second (320x180), 5 x 12 = 1 minute per image; red marks = hit sounds
import sys,json,subprocess,numpy as np
from PIL import Image,ImageDraw
id=sys.argv[1]; hits=json.load(open(sys.argv[2])); crop=sys.argv[3] if len(sys.argv)>3 else '960:540:0:0'
w,h,x0,y0=map(int,crop.split(':'))
raw=subprocess.run(['ffmpeg','-nostdin','-v','error','-i',f'v/{id}.mp4','-vf',f'fps=1,crop={w}:{h}:{x0}:{y0},scale=320:180','-f','rawvideo','-pix_fmt','rgb24','-'],capture_output=True).stdout
F=np.frombuffer(raw,np.uint8).reshape(-1,180,320,3); n=len(F)
for m in range(0,(n+59)//60):
  W=Image.new('RGB',(320*5,192*12)); d=ImageDraw.Draw(W)
  for k in range(60):
    t=m*60+k
    if t>=n: break
    x,y=(k%5)*320,(k//5)*192
    W.paste(Image.fromarray(F[t]),(x,y)); d.rectangle([x,y,x+44,y+14],fill=(0,0,0)); d.text((x+2,y+1),'%d:%02d'%(t//60,t%60),fill=(255,255,0))
    for hh in hits:
      if t<=hh<t+1: xx=x+int((hh-t)*320); d.rectangle([xx-3,y+181,xx+3,y+191],fill=(255,50,50))
  W.save(f'lab/{id}_s{m:02d}.jpg',quality=75)
print(n)
