#!/bin/bash
# fetch.sh <dir>: RacketVision tennis test clips (first 30 of info/test.json) + ball labels into <dir>
set -e; mkdir -p "$1"; cd "$1"
B=https://huggingface.co/datasets/linfeng302/RacketVision/resolve/main/tennis
curl -sL $B/info/test.json -o test.json
python3 -I -c "import json;T=json.load(open('test.json'));open('list.txt','w').write('\n'.join(f'{m} {r}' for m,r in T[:30])+'\n')"
while read m r; do curl -sfL $B/videos/${m}_$r.mp4 -o ${m}_$r.mp4 || rm -f ${m}_$r.mp4; curl -sfL $B/all/$m/csv/${r}_ball.csv -o ${m}_${r}_ball.csv || true; done < list.txt
