#!/bin/bash
# corners.sh <video> <out.json>: autoCourt (cut/overlay.js) on a frame 2 s in, 480x270 -> corners in 1920x1080 or null
O=$(cd "$(dirname "$0")/../../../cut" && pwd)/overlay.js
ffmpeg -nostdin -v error -y -ss 2 -i "$1" -frames:v 1 -vf scale=480:270 -f rawvideo -pix_fmt rgba "$2.rgba"
node -e "const O=require('$O');const r=O.autoCourt(require('fs').readFileSync('$2.rgba'),480,270);require('fs').writeFileSync('$2',JSON.stringify(r&&r.corners?r.corners:null))"
rm -f "$2.rgba"
