#!/bin/bash
cd "${DATA:-.}"
i=$1
[ -f s$i.done ] && exit 0
nice ffmpeg -v error -y -reconnect 1 -reconnect_streamed 1 -reconnect_delay_max 10 -skip_frame nokey -i https://huggingface.co/datasets/BrianGuo/Tennis_Data/resolve/main/$i.mp4 \
  -map 0:v -vsync vfr -vf "crop=760:260:0:0,scale=380:130" -f rawvideo -pix_fmt rgb24 s$i.rgb 2>>errs$i.log && touch s$i.done; echo done $i
