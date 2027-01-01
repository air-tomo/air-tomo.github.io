# TrackNet weights (yastrebksv/TrackNet model_best.pt, the same weights as cut/bench/model_fp16.onnx) -> Core ML for the iPhone app.
# ※ いまの Ball.mlpackage と cut/bench/model_fp16.onnx は、この重みを素人の試合で学習し直したもので、tests/public/balltrain/export.py で作る。これは元の重みから作り直すときだけ使う
# usage: python3 convert_ball.py model_best.pt Ball.mlpackage   (needs torch, coremltools)
# input frames [1,9,H,W] (newest frame first, BGR, 0-1)
# output score [1,H,W] = max(logits[128:]) - max(logits[:128])  (> 0 <=> argmax class >= 128, the ONNX model's ball pixels)
import sys, torch, numpy as np, coremltools as ct
import os; sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', 'golf-swing-app', 'tools', 'court3d')); import tnet
class W(torch.nn.Module):
    def __init__(s, m): super().__init__(); s.m = m
    def forward(s, x):
        y = s.m(x); return y[:, 128:].amax(1) - y[:, :128].amax(1)
m = W(tnet.load(sys.argv[1])).eval()
tr = torch.jit.trace(m, torch.rand(1, 9, 128, 320))
shape = ct.EnumeratedShapes(shapes=[[1, 9, 128, 320], [1, 9, 480, 960]], default=[1, 9, 128, 320])
ml = ct.convert(tr, inputs=[ct.TensorType(name='frames', shape=shape, dtype=np.float32)], outputs=[ct.TensorType(name="score", dtype=np.float32)],
                minimum_deployment_target=ct.target.iOS15, compute_precision=ct.precision.FLOAT16, convert_to='mlprogram')
ml.short_description = 'TrackNet ball detector (yastrebksv/TrackNet weights). score > 0 = ball pixel'
ml.save(sys.argv[2]); print('ok')
