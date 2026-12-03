# SwingVision shot popups (right side, under the minimap): about 1 s after each tracked shot a dark box shows
# the shot type and speed. For a serve the second line reads "Serve" (5 letters) in orange or blue; rally shots
# are longer words (Forehand, Backhand) or green/yellow. Used only to build the ground truth (truth6.py).
import numpy as np,colorsys
BOX=(slice(74,94),slice(326,382))   # in the 384x216 keyframes from grab.sh
def keyframes(n):
    t=np.array(sorted(float(x.strip(',')) for x in open(f'kt{n}.txt').read().split() if x.strip(',')))
    K=np.memmap(f'k{n}.rgb',np.uint8,'r').reshape(-1,216,384,3);return t[:len(K)],K
def hues(n):
    t,K=keyframes(n);R=K[:,BOX[0],BOX[1]].astype(np.float32)
    dark=(R.max(3)<60).mean((1,2));mx=R.max(3);mn=R.min(3);col=((mx-mn)>60)&(mx>120)
    H=np.full(len(t),-1.0)
    for i in np.where((dark>0.4)&(col.sum((1,2))>=10))[0]:
        p=R[i][col[i]].mean(0)/255;H[i]=colorsys.rgb_to_hsv(*p)[0]*360
    return t,dark>0.4,H
def width(K,i):
    """width in pixels of the coloured second line of the popup"""
    R=K[i,BOX[0],BOX[1]].astype(np.int16);mx=R.max(2);mn=R.min(2);col=((mx-mn)>60)&(mx>120)
    rows=np.where(col.any(1))[0]
    if len(rows)==0: return 0
    mid=(rows.min()+rows.max())/2;cs=np.where(col[int(mid)+1:].any(0))[0]
    return cs.max()-cs.min()+1 if len(cs) else 0
def isserve(h,w): return 11<=w<=14 and (20<h<40 or 185<h<235)
def onsets(t,H):
    return [i for i in range(1,len(t)) if H[i]>=0 and (H[i-1]<0 or abs(H[i]-H[i-1])>8)]
def serve_times(n,off=1.0):
    t,pop,H=hues(n);_,K=keyframes(n)
    return [float(t[i]-off) for i in onsets(t,H) if isserve(H[i],width(K,i))]
