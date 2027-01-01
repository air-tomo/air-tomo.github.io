# fin.py pt out.onnx out.mlpackage bias : 仕上げ（最大値の差 + bias > 0 が球）
import sys,torch,onnx,numpy as np,time,os
import tnet_onnx as tnet
from onnxconverter_common import float16
B=float(sys.argv[4]);M=os.path.join(os.path.dirname(os.path.abspath(__file__)),'../../../cut/bench/model_fp16.onnx')
class S(torch.nn.Module):
    def __init__(s,m):super().__init__();s.m=m
    def forward(s,x):y=s.m(x);return y[:,128:].amax(1)-y[:,:128].amax(1)+B
class W(torch.nn.Module):
    def __init__(s,q):super().__init__();s.q=q
    def forward(s,x):return (s.q(x)>0).to(torch.uint8)*255
m=tnet.load(M);m.load_state_dict(torch.load(sys.argv[1]));q=S(m).eval();w=W(q).eval()
torch.onnx.export(w,torch.rand(1,9,256,640),sys.argv[2]+'.f32',input_names=['frames'],output_names=['heat'],opset_version=17,dynamic_axes={'frames':{2:'h',3:'w'},'heat':{1:'h',2:'w'}},dynamo=False)
onnx.save(float16.convert_float_to_float16(onnx.load(sys.argv[2]+'.f32'),keep_io_types=True),sys.argv[2]);os.remove(sys.argv[2]+'.f32')
import onnxruntime as ort
x=np.load(os.environ.get('VAL','va.npz'))['X'][:12].astype(np.float32)/255;s=ort.InferenceSession(sys.argv[2]);o=ort.InferenceSession(M)
a=np.concatenate([s.run(None,{'frames':x[i:i+1]})[0].reshape(1,128,320) for i in range(12)])
with torch.no_grad():b=w(torch.tensor(x)).numpy()
print('違う画素',(a!=b).sum(),'球の画素',(b>0).sum(),a.dtype,os.path.getsize(sys.argv[2]))
for k in range(2):
    for n,r in (('新',s),('今',o)):
        t=time.time();[r.run(None,{'frames':x[i:i+1]}) for i in range(8)];print(n,round((time.time()-t)/8,3))
import coremltools as ct
tr=torch.jit.trace(q,torch.rand(1,9,128,320));sh=ct.EnumeratedShapes(shapes=[[1,9,128,320],[1,9,480,960]],default=[1,9,128,320])
ml=ct.convert(tr,inputs=[ct.TensorType(name='frames',shape=sh,dtype=np.float32)],outputs=[ct.TensorType(name='score',dtype=np.float32)],minimum_deployment_target=ct.target.iOS15,compute_precision=ct.precision.FLOAT16,convert_to='mlprogram')
ml.short_description='Ball detector. score > 0 = ball pixel';ml.save(sys.argv[3]);print('coreml ok')
