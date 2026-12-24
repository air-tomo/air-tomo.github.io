#!/usr/bin/env bash
# テストをまとめて動かす。  bash tests/run_all.sh
# 必要: Python 3（numpy・opencv・scipy）、Node.js、ffmpeg、playwright（Chromium）
set -u
cd "$(dirname "$0")/.."
status=0
run() { echo "== $1"; shift; "$@" || status=1; echo; }
run "court analysis: browser = Python (IMG_0131, 56 clips)" node golf-swing-app/tools/court3d/test_rally.js
run "cut (hit sounds): parity on 5 videos + scores on 4" python3 tests/test_cut.py
run "landing positions + out-of-picture prediction" python3 tests/test_landing.py
run "app end to end (synthetic video, file input and iOS URL path)" node tests/test_app.js
run "no-movement clips (changeover / empty court) by keyframes" node tests/test_motion.js
run "ball overlay: court homography and bounces (synthetic)" node tests/test_overlay.js
run "court lines read from the video, no corner tapping" node tests/test_courtview.js
run "points from video + sound (cut/play.js): Python parity, segments, practice, browser run" node tests/test_play.js
run "cut a video that was already cut (edit lists)" node tests/test_recut.js
run "flying ball tracks (FlyScan.c) and clip fixes" node tests/test_fly.js
if [ $status -eq 0 ]; then echo "ALL OK"; else echo "SOME TESTS FAILED"; fi
exit $status
