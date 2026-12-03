#!/bin/bash
cd "${DATA:-.}"
i=$1
[ -f k$i.done ] && exit 0
ffmpeg -v error -y -i https://huggingface.co/datasets/BrianGuo/Tennis_Data/resolve/main/$i.mp4 -map 0:a -ac 1 -ar 16000 a$i.wav 2>>err$i.log &
ffmpeg -v error -y -skip_frame nokey -i https://huggingface.co/datasets/BrianGuo/Tennis_Data/resolve/main/$i.mp4 \
  -map 0:v -vsync vfr -vf "scale=384:216" -f rawvideo -pix_fmt rgb24 k$i.rgb 2>>err$i.log
ffprobe -v error -skip_frame nokey -select_streams v -show_entries frame=pts_time -of csv=p=0 https://huggingface.co/datasets/BrianGuo/Tennis_Data/resolve/main/$i.mp4 > kt$i.txt 2>>err$i.log
wait
touch k$i.done; echo done $i
