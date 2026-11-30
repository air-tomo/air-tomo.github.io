"""Score changes on the overlay -> point ends; '2nd Serve' appearing -> fault. Then score our cut against them."""
import sys, os, json, numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
import swing, tennis
D = os.path.dirname(os.path.abspath(__file__))
DIG = (slice(50, 190), slice(330, 480)); STA = (slice(222, 265), slice(20, 440))

def load(vid):
    z = np.load(os.path.join(D, vid + '_score.npz')); H, W = z['shape']
    return np.unpackbits(z['m'], axis=1)[:, :H * W].reshape(-1, H, W).astype(bool), int(z['fps'])

def changes(M, fps, reg, min_px=120, min_on=40, stab=60, hold_sec=4):
    """A new value counts only if it stays the same for hold_sec and differs from the last held value."""
    R = M[:, reg[0], reg[1]]; K = int(hold_sec * fps)
    ev, ref = [], None
    t = 0
    while t < len(R) - K:
        a = R[t]
        if a.sum() < min_on: t += 1; continue
        if all((a ^ R[t + k]).sum() <= stab for k in range(1, K)):
            if ref is None: ref = a
            elif (a ^ ref).sum() > min_px: ev.append(t / fps); ref = a
            t += K // 2
        else: t += 1
    return np.array(ev)

GAME = [(slice(55, 98), slice(345, 392)), (slice(138, 182), slice(345, 392))]

def windows(M, fps):
    """Runs where the scoreboard is shown (between points) -> [(t0, t1, digit mask, status mask)]"""
    on = np.array([all(60 < m[r].sum() < 450 for r in GAME) for m in M])
    out, t = [], 0
    while t < len(on):
        if not on[t]: t += 1; continue
        u = t
        while u < len(on) and on[u]: u += 1
        mid = M[(t + u) // 2]
        out.append((t / fps, u / fps, mid[DIG], mid[STA]))
        t = u
    return out

def truth(vid, merge=2.0, min_len=2.0, feeds=False):
    """Rallies: stretches where SwingVision shows its scoreboard (it appears with a shot and fades a few s after play stops).
    With <vid>_panel.npy, stretches whose shot panel only ever shows white text (a feed between points) are dropped."""
    M, fps = load(vid); W = windows(M, fps)
    out = []
    for t0, t1, d, st in W:
        if out and t0 - out[-1][1] < merge: out[-1] = (out[-1][0], t1)
        else: out.append((t0, t1))
    out = [w for w in out if w[1] - w[0] >= min_len]
    pf = os.path.join(D, vid + '_panel.npy')
    if os.path.exists(pf):
        P = np.load(pf); keep, fed = [], []
        for a, b in out:
            seg = P[int(a * fps):int(b * fps) + 1]
            col = seg[:, 1].max() if len(seg) else 0; wht = seg[:, 0].max() if len(seg) else 0
            (fed if (col < 300 and wht > 300) else keep).append((a, b))
        return (keep, fed) if feeds else keep
    return (out, []) if feeds else out

def score(vid, settings=None, verbose=True, env=None):
    play = truth(vid)
    env = np.load(os.path.join(D, vid + '_env.npy')) if env is None else env
    dur = len(env) * swing.HOP_SEC
    r = tennis.analyze(env, dur, settings or tennis.TennisSettings()); seg = r['segments']
    ov = lambda x, y: max(0, min(x[1], y[1]) - max(x[0], y[0]))
    miss = [p for p in play if not any(ov(p, s) >= 1.0 for s in seg)]
    false = [s for s in seg if not any(ov(p, s) >= 0.5 for p in play)]
    cover = sum(sum(ov(p, s) for s in seg) for p in play) / max(1e-9, sum(p[1] - p[0] for p in play))
    res = dict(vid=vid, min=round(dur / 60, 1), rallies=len(play), segments=len(seg), missed=len(miss), false=len(false),
               rally_time_covered=round(cover, 3), kept=round(sum(b - a for a, b in seg) / dur, 2))
    if verbose: print(json.dumps(res))
    return res, dict(play=play, seg=seg, miss=miss, false=false)

if __name__ == '__main__':
    for v in sys.argv[1:]: score(v)
