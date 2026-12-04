#!/bin/bash
# run.sh <dir>: TrackNet frames (all clips) -> 1920x1080 mp4 -> the app's tracker (../racketvision/track.py) with the game's autoCourt corners
# needs: python3 tests/public/eval_bounces.py run once (writes ~/.cache/tennis-public/courts.json and Label.csv files); 2.6 GB download; ~5 h CPU
set -e; H=$(cd "$(dirname "$0")" && pwd); E="$1"; mkdir -p "$E/out"
[ -d "$E/frames/tennis" ] || { curl -sL https://huggingface.co/datasets/oweng/tracknet_preprocessd_data/resolve/main/tennis.zip -o "$E/tennis.zip"; unzip -q "$E/tennis.zip" -d "$E/frames"; rm "$E/tennis.zip"; }
python3 -I -c "
import json,sys;C=json.load(open(sys.argv[1]));best={}
for d,c in C.items():
    g=d.split('/')[-2]
    if c and c.get('corners') and (g not in best or c['score']>best[g]['score']): best[g]=c
json.dump({g:c['corners'] for g,c in best.items()},open(sys.argv[2]+'/corners.json','w'))
for g in best: json.dump(best[g]['corners'],open(sys.argv[2]+'/out/'+g+'.corners.json','w'))" "$HOME/.cache/tennis-public/courts.json" "$E"
for d in "$E"/frames/tennis/Dataset/game*/Clip*; do g=$(basename "$(dirname "$d")"); c=$(basename "$d"); o="$E/out/${g}_$c.track.json"
  [ -f "$o" ] && continue; [ -f "$E/out/$g.corners.json" ] || continue
  ffmpeg -nostdin -v error -y -framerate 30 -pattern_type glob -i "$d/*.jpg" -vf scale=1920:1080 -c:v libx264 -crf 18 -preset veryfast "$E/tmp.mp4" < /dev/null
  python3 "$H/../racketvision/track.py" "$E/tmp.mp4" "$o" "$E/out/$g.corners.json" < /dev/null; echo "done ${g}_$c"
done
