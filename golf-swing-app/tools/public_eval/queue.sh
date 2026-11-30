#!/bin/bash
export http_proxy=$HTTPS_PROXY
cd "$(dirname "$0")"
for v in "$@"; do
  [ -f ${v}_score.npz ] || python3 score.py $v >> logq.txt 2>&1
  [ -f ${v}_panel.npy ] || python3 panel.py $v >> logq.txt 2>&1
done
echo "queue $* finished" >> logq.txt
