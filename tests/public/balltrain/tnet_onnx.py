# 今のモデルの ONNX から重みを読んで PyTorch の形に戻す
import torch,torch.nn as nn,onnx
from onnx import numpy_helper
CH=[(9,64),(64,64),'P',(64,128),(128,128),'P',(128,256),(256,256),(256,256),'P',(256,512),(512,512),(512,512),'U',(512,256),(256,256),(256,256),'U',(256,128),(128,128),'U',(128,64),(64,64),(64,256)]
class B(nn.Module):
  def __init__(s,i,o): super().__init__(); s.block=nn.Sequential(nn.Conv2d(i,o,3,padding=1),nn.ReLU(),nn.BatchNorm2d(o))
  def forward(s,x): return s.block(x)
class TN(nn.Module):
  def __init__(s):
    super().__init__(); L=[];k=0
    for c in CH:
      if c=='P': L.append(nn.MaxPool2d(2))
      elif c=='U': L.append(nn.Upsample(scale_factor=2))
      else: k+=1; L.append(B(*c))
    s.L=nn.ModuleList(L)
  def forward(s,x):
    for l in s.L: x=l(x)
    return x  # logits (N,256,H,W)
def load(path):
  m=TN(); W={t.name:torch.tensor(numpy_helper.to_array(t).astype('float32')) for t in onnx.load(path).graph.initializer}
  convs=[l for l in m.L if isinstance(l,B)]; sd={}
  for i,b in enumerate(convs):
    p='m.conv%d.block.'%(i+1)
    b.block[0].weight.data=W[p+'0.weight'];b.block[0].bias.data=W[p+'0.bias']
    bn=b.block[2];bn.weight.data=W[p+'2.weight'];bn.bias.data=W[p+'2.bias'];bn.running_mean.data=W[p+'2.running_mean'];bn.running_var.data=W[p+'2.running_var']
  return m
