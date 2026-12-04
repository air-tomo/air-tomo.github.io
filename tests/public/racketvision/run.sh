#!/bin/bash
# run.sh <dir>: corners (autoCourt) + tracker on every clip in <dir>/list.txt -> <dir>/out/
H=$(cd "$(dirname "$0")" && pwd); D="$1"; mkdir -p "$D/out"
while read m r; do n=${m}_$r; [ -f "$D/$n.mp4" ] || continue; [ -f "$D/out/$n.track.json" ] && continue
  "$H/corners.sh" "$D/$n.mp4" "$D/out/$n.corners.json" < /dev/null > /dev/null
  python3 "$H/track.py" "$D/$n.mp4" "$D/out/$n.track.json" "$D/out/$n.corners.json" < /dev/null; echo "done $n"
done < "$D/list.txt"
