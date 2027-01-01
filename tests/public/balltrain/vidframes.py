import json,sys,subprocess,numpy as np,cv2
import gap
S=gap.S
def pos(g,t):
    k,a,b,p=g
    if k=='放物線':m,u,v=p;return np.polyval(u,t-m),np.polyval(v,t-m)
    ts,fa,fb=p;f=fa if t<=ts else fb;return np.polyval(f[0],t),np.polyval(f[1],t)
def frames(i,t0,n):
    p=subprocess.run(['ffmpeg','-nostdin','-v','error','-ss','%.4f'%t0,'-i',S+'v/'+i+'.mp4','-frames:v',str(n),'-vf','fps=30','-f','rawvideo','-pix_fmt','bgr24','-'],capture_output=True).stdout
    return np.frombuffer(p,np.uint8).reshape(-1,540,960,3)
