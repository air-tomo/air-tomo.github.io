#!/bin/bash
# prep.sh <url> <id>: 960x540 30fps H.264 (keyframe every 15) without audio + 22050 Hz mono float PCM
set -e; D=$(dirname "$0")/v; u="$1"; id="$2"
[ -f "$D/$id.mp4" ] || ffmpeg -nostdin -v error -y -i "$u" -map 0:v:0 -vf "scale=960:540:force_original_aspect_ratio=decrease,pad=960:540:(ow-iw)/2:(oh-ih)/2,fps=30" -c:v libx264 -preset veryfast -crf 30 -g 15 -keyint_min 15 -sc_threshold 0 -pix_fmt yuv420p -an "$D/$id.tmp.mp4" && mv "$D/$id.tmp.mp4" "$D/$id.mp4"
[ -f "$D/$id.f32" ] || ffmpeg -nostdin -v error -y -i "$u" -map 0:a:0 -ac 1 -ar 22050 -f f32le "$D/$id.f32"
echo "$id $(du -h "$D/$id.mp4" | cut -f1) $(du -h "$D/$id.f32" | cut -f1)"
