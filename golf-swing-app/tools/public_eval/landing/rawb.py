"""Raw bounces (every image V, before the point logic) from the TrackNet tracks -> a post-like json for compare2.py."""
import sys, json, glob, os, numpy as np
C3 = '' + __import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)), '..', '..', '..') + '/tools/court3d'
src = open(C3 + '/tn_post.py').read()
head = src[:src.index('def serve_speed')]                       # imports, ground(), clean(), find_bounces()
sys.argv = ['tn_post', sys.argv[1], sys.argv[2], sys.argv[3], '/dev/null']
outdir = os.path.dirname(os.path.abspath(sys.argv[1])); out_path = sys.argv[4] if len(sys.argv) > 4 else None
g = {'__file__': C3 + '/tn_post.py'}; sys.path.insert(0, C3)
exec(compile(head, 'tn_post_head', 'exec'), g)
res = {}
for f in sorted(glob.glob(outdir + '/tn_*.json')):
    k = int(os.path.basename(f)[3:-5]); P = g['clean'](json.load(open(f)))
    res[str(k)] = {'bounces': g['find_bounces'](P), 'predicted': []}
json.dump(res, open(outdir + '/raw_bounces.json', 'w'))
print('clips', len(res), 'raw bounces', sum(len(v['bounces']) for v in res.values()))
