# play_model.json (export.py) -> cut/play_model.js (float32 weights as base64)
# usage: python3 make_model_js.py <repo>/cut/play_model.js
import json,numpy as np,base64,sys
M=json.load(open('play_model.json'))
def b64(a): return base64.b64encode(np.asarray(a,np.float32).tobytes()).decode()
nets=[]
for layers in M['nets']:
    L=[]
    for l in layers:
        w=np.asarray(l['w'],np.float32);L.append({'o':w.shape[0],'i':w.shape[1],'k':w.shape[2],'d':l['d'],'w':b64(w),'b':b64(l['b'])})
    nets.append(L)
out={'version':2,'mu':b64(M['mu']),'sd':b64(M['sd']),'nets':nets}
s=('/* 1 秒ごとの「ポイント中」確率モデルの重み（cut/play.js が使う）。公開されている一般の人の試合 11 本で学習（tests/public/play/）*/\n'
   '(function (root) { root.PlayModel = '+json.dumps(out,separators=(',',':'))+'; if (typeof module !== "undefined" && module.exports) module.exports = root.PlayModel; })(typeof self !== "undefined" ? self : this);\n')
open(sys.argv[1],'w').write(s);print(len(s))
