"""公開データ（TrackNet のテニス 10 試合・95 クリップ・バウンド 523 個に正解付き）で、cut/overlay.js のバウンド検出と IN/OUT を測る。

使い方:  python3 tests/public/eval_bounces.py   （初回はネットから Label.csv とコマを数 MB だけ取ってくる。要 pip install remotezip）
- コートの 4 隅は cut/overlay.js の autoCourt で自動で求める（試合ごとに一番点の高いクリップのもの）。見つからない試合は飛ばす
- 球の位置は正解の座標を使う（球の検出ではなく、バウンドの判定だけを測る）
- 打球の時刻: gthits = 正解の打球を全部渡す / nohits = 渡さない（アプリでは打球音から。拾えない打球もある）
動画・データはリポジトリに入れない（キャッシュは ~/.cache/tennis-public）。
"""
import glob, json, os, subprocess, sys
import numpy as np

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
CACHE = os.path.expanduser("~/.cache/tennis-public")
URL = "https://huggingface.co/datasets/oweng/tracknet_preprocessd_data/resolve/main/tennis.zip"


def fetch():
    if glob.glob(CACHE + "/tennis/Dataset/game*/Clip*/Label.csv"):
        return
    from remotezip import RemoteZip
    z = RemoteZip(URL)
    names = z.namelist()
    for c in sorted(set(x.rsplit("/", 1)[0] for x in names if x.endswith("Label.csv"))):
        z.extract(c + "/Label.csv", CACHE)
        jp = sorted(x for x in names if x.startswith(c + "/") and x.endswith(".jpg"))
        z.extract(jp[-1], CACHE)


def courts():
    from PIL import Image
    out = {}
    for d in sorted(glob.glob(CACHE + "/tennis/Dataset/game*/Clip*")):
        im = np.asarray(Image.open(sorted(glob.glob(d + "/*.jpg"))[-1]).convert("RGBA").resize((480, 270)))
        f = CACHE + "/frame.rgba"; im.tofile(f)
        js = "const O=require(process.argv[1]);console.log(JSON.stringify(O.autoCourt(require('fs').readFileSync(process.argv[2]),480,270)))"
        out[d] = json.loads(subprocess.check_output(["node", "-e", js, ROOT + "/cut/overlay.js", f]))
    return out


EVAL = r"""
const fs=require('fs');const O=require(process.argv[2]);const courts=JSON.parse(fs.readFileSync(process.argv[3]));
const best={};for(const [d,c] of Object.entries(courts)){const g=d.split('/').slice(-2)[0];if(c&&c.corners&&(!best[g]||c.score>best[g].score))best[g]=c;}
for(const mode of ['gthits','nohits']){
 let TP=0,FP=0,FN=0,ok=0,n=0;
 for(const d of Object.keys(courts).sort()){
  const g=d.split('/').slice(-2)[0];if(!best[g])continue;const court=O.courtFromCorners(best[g].corners);
  const L=fs.readFileSync(d+'/Label.csv','utf8').trim().split('\n').slice(1).map(l=>l.split(','));
  const track=[],gt=[],hits=[];
  L.forEach((r,i)=>{const t=i/30,v=r[1]!=='0'&&r[2]!=='';track.push(v?[t,+r[2]*1.5,+r[3]*1.5]:[t,null,null]);
   if(r[4]==='2'&&v&&!(gt.length&&t-gt[gt.length-1][0]<0.15))gt.push([t,+r[2]*1.5,+r[3]*1.5]);if(r[4]==='1')hits.push({t,loud:false});});
  const B=O.findBounces(track,court,mode==='nohits'?[]:hits),used=new Set();
  for(const b of B){const k=gt.findIndex((x,j)=>!used.has(j)&&Math.abs(x[0]-b.t)<=0.1);
   if(k<0){FP++;continue;}used.add(k);TP++;const q=O.apply(court.Hinv,gt[k][1],gt[k][2]);n++;if(O.call(q[0],q[1],false)===b.call)ok++;}
  FN+=gt.length-used.size;}
 const P=TP/(TP+FP),R=TP/(TP+FN);
 console.log(mode.padEnd(7),'games',Object.keys(best).length,'TP',TP,'FP',FP,'FN',FN,'precision',P.toFixed(2),'recall',R.toFixed(2),'F1',(2*P*R/(P+R)).toFixed(2),'IN/OUT agree',(ok/n).toFixed(2));
}
"""

if __name__ == "__main__":
    fetch()
    cf = CACHE + "/courts.json"
    json.dump(courts(), open(cf, "w"))
    js = CACHE + "/eval.js"; open(js, "w").write(EVAL)
    subprocess.run(["node", js, ROOT + "/cut/overlay.js", cf], check=True)
