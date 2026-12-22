// 低い位置から撮った動画で、飛んでいるボールの軌跡を探す（cut/detect.js withFlights で区間を直す）。
//   1. 真ん中のコマと前後のコマの差の、小さい方を取る（動いた物だけが、真ん中のコマの位置に残る）
//   2. 近い点をまとめて、小さなかたまりだけを残す（人は大きいので落ちる）
//   3. 同じ速さで続くかたまりをつなぐ。5 コマ以上つながったものを軌跡とする
// tests/public/fly/flymain.c が同じコードを Linux で動かして確かめる
#include "FlyScan.h"
#include <stdlib.h>
#include <string.h>
#include <math.h>
#define MAXP 150      // 1 コマの点。これより多いコマは、カメラが揺れたか明るさが変わったとみて捨てる
#define MAXL 400      // つなぎ中の軌跡
#define MAXN 240      // 1 本の軌跡の点
#define THR 7
typedef struct { int n, f; float x[MAXN], y[MAXN]; int fr[MAXN]; double t[MAXN]; } Trk;
typedef struct { int n; float *xy; double t0, t1; } Done;
struct FlyScan {
    int w, h, k, nf; uint8_t *g[3], *m, *a, *b; double t[3];
    int *stack; Trk *trk; int nt; Done *done; int nd, cd;
};
FlyScan *fly_new(int w, int h) {
    FlyScan *s = calloc(1, sizeof *s); size_t N = (size_t)w * h;
    s->w = w; s->h = h;
    for (int i = 0; i < 3; i++) s->g[i] = malloc(N);
    s->m = malloc(N); s->a = malloc(N); s->b = malloc(N); s->stack = malloc(N * sizeof(int));
    s->trk = malloc(sizeof(Trk) * MAXL);
    return s;
}
static void row3(const uint8_t *restrict p, uint8_t *restrict o, int w, int mx) {   // 横 3 点の最大・最小
    if (mx) for (int x = 1; x < w - 1; x++) { uint8_t v = p[x - 1] > p[x] ? p[x - 1] : p[x]; o[x] = v > p[x + 1] ? v : p[x + 1]; }
    else for (int x = 1; x < w - 1; x++) { uint8_t v = p[x - 1] < p[x] ? p[x - 1] : p[x]; o[x] = v < p[x + 1] ? v : p[x + 1]; }
    o[0] = p[0]; o[w - 1] = p[w - 1];
}
static void col3(const uint8_t *restrict p, const uint8_t *restrict q, const uint8_t *restrict r, uint8_t *restrict o, int w, int mx) {
    if (mx) for (int x = 0; x < w; x++) { uint8_t v = p[x] > q[x] ? p[x] : q[x]; o[x] = v > r[x] ? v : r[x]; }
    else for (int x = 0; x < w; x++) { uint8_t v = p[x] < q[x] ? p[x] : q[x]; o[x] = v < r[x] ? v : r[x]; }
}
static void morph(FlyScan *s, int mx) {   // 3×3 を 1 回（m → m）
    int w = s->w, h = s->h;
    for (int y = 0; y < h; y++) row3(s->m + y * w, s->a + y * w, w, mx);
    for (int y = 0; y < h; y++) col3(s->a + (y ? y - 1 : 0) * w, s->a + y * w, s->a + (y < h - 1 ? y + 1 : y) * w, s->m + y * w, w, mx);
}
static void closeTrk(FlyScan *s, const Trk *q) {
    if (q->n < 5) return;
    float dx = q->x[q->n - 1] - q->x[0], dy = q->y[q->n - 1] - q->y[0];
    if (dx * dx + dy * dy < 25 * 25) return;
    if (s->nd == s->cd) { s->cd = s->cd ? s->cd * 2 : 256; s->done = realloc(s->done, sizeof(Done) * s->cd); }
    Done *d = &s->done[s->nd++]; d->n = q->n; d->t0 = q->t[0]; d->t1 = q->t[q->n - 1]; d->xy = malloc(sizeof(float) * 2 * q->n);
    for (int i = 0; i < q->n; i++) { d->xy[2 * i] = q->x[i] / s->w; d->xy[2 * i + 1] = q->y[i] / s->h; }
}
static int byLen(const void *a, const void *b) { const Trk *p = a, *q = b; return p->n != q->n ? q->n - p->n : p->f - q->f; }
static void link(FlyScan *s, const float *px, const float *py, int np, int fr, double t) {
    uint8_t used[MAXP + 1] = {0}; int k = 0;
    qsort(s->trk, s->nt, sizeof(Trk), byLen);
    for (int i = 0; i < s->nt; i++) {
        Trk *q = &s->trk[i]; int n = q->n, gap = fr - q->fr[n - 1], bj = -1; float x = q->x[n - 1], y = q->y[n - 1], best = 1e9f, lim;
        if (n > 1) {
            float d = q->fr[n - 1] - q->fr[n - 2], vx = (x - q->x[n - 2]) / d, vy = (y - q->y[n - 2]) / d;
            lim = 2.5f + 0.3f * hypotf(vx, vy);
            for (int j = 0; j < np; j++) if (!used[j]) { float e = hypotf(px[j] - x - vx * gap, py[j] - y - vy * gap); if (e < best) { best = e; bj = j; } }
        } else {
            lim = 40;
            for (int j = 0; j < np; j++) if (!used[j]) { float e = hypotf(px[j] - x, py[j] - y); if (e > 2.5f && e < best) { best = e; bj = j; } }
        }
        int keep = 0;
        if (bj >= 0 && best <= lim && n < MAXN) { q->x[n] = px[bj]; q->y[n] = py[bj]; q->fr[n] = fr; q->t[n] = t; q->n++; used[bj] = 1; keep = 1; }
        else if (gap <= 1) keep = 1;
        else closeTrk(s, q);
        if (keep) { if (k != i) s->trk[k] = *q; k++; }
    }
    for (int j = 0; j < np && k < MAXL; j++) if (!used[j]) { Trk *q = &s->trk[k++]; q->n = 1; q->f = fr * 1000 + j; q->x[0] = px[j]; q->y[0] = py[j]; q->fr[0] = fr; q->t[0] = t; }
    s->nt = k;
}
void fly_push(FlyScan *s, const uint8_t *yp, int stride, double t) {
    int w = s->w, h = s->h, N = w * h;
    uint8_t *o = s->g[0]; s->g[0] = s->g[1]; s->g[1] = s->g[2]; s->g[2] = o;
    s->t[0] = s->t[1]; s->t[1] = s->t[2]; s->t[2] = t;
    for (int y = 0; y < h; y++) memcpy(o + y * w, yp + (size_t)y * stride, w);
    if (++s->nf < 3) return;
    const uint8_t *restrict A = s->g[0], *restrict B = s->g[1], *restrict C = s->g[2]; uint8_t *restrict a = s->a;
    for (int i = 0; i < N; i++) {
        uint8_t p = B[i] > A[i] ? B[i] - A[i] : A[i] - B[i], q = B[i] > C[i] ? B[i] - C[i] : C[i] - B[i];
        a[i] = p < q ? p : q;
    }
    memset(s->m, 0, N);
    for (int y = 1; y < h - 1; y++) {
        const uint8_t *restrict p = a + (y - 1) * w, *restrict q = a + y * w, *restrict r = a + (y + 1) * w; uint8_t *restrict m = s->m + y * w;
        for (int x = 1; x < w - 1; x++) {
            uint16_t v = (uint16_t)(p[x - 1] + p[x] + p[x + 1] + q[x - 1] + q[x] + q[x + 1] + r[x - 1] + r[x] + r[x + 1]);
            m[x] = v > THR * 9 ? 255 : 0;
        }
    }
    for (int i = 0; i < 4; i++) morph(s, 1);
    for (int i = 0; i < 4; i++) morph(s, 0);
    // かたまり（8 近傍）
    float px[MAXP + 1], py[MAXP + 1]; int np = 0; uint8_t *m = s->m; memset(m, 0, w); memset(m + N - w, 0, w);
    for (int y = 1; y < h - 1; y++) { m[y * w] = 0; m[y * w + w - 1] = 0; }
    for (int i = 0; i < N && np <= MAXP; i++) {
        if (!m[i]) { uint64_t z; while (i + 8 < N && (memcpy(&z, m + i, 8), z == 0)) i += 8; if (!m[i]) continue; }
        int sp = 0, n = 0, x0 = w, x1 = 0, y0 = h, y1 = 0; double sx = 0, sy = 0; s->stack[sp++] = i; m[i] = 0;
        while (sp) {
            int c = s->stack[--sp], x = c % w, y = c / w; n++; sx += x; sy += y;
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
            for (int dy = -1; dy <= 1; dy++) for (int dx = -1; dx <= 1; dx++) { int d = c + dy * w + dx; if (m[d]) { m[d] = 0; s->stack[sp++] = d; } }
        }
        if (n >= 3 && n <= 260 && x1 - x0 < 33 && y1 - y0 < 33) { if (np < MAXP) { px[np] = (float)(sx / n); py[np] = (float)(sy / n); } np++; }
    }
    link(s, px, py, np > MAXP ? 0 : np, s->nf - 2, s->t[1]);
}
int fly_finish(FlyScan *s) { for (int i = 0; i < s->nt; i++) closeTrk(s, &s->trk[i]); s->nt = 0; return s->nd; }
int fly_track(const FlyScan *s, int k, double o[3]) { const Done *d = &s->done[k]; o[0] = d->t0; o[1] = d->t1; o[2] = d->n; return d->n; }
void fly_point(const FlyScan *s, int k, int i, float o[2]) { o[0] = s->done[k].xy[2 * i]; o[1] = s->done[k].xy[2 * i + 1]; }
void fly_free(FlyScan *s) {
    if (!s) return;
    for (int i = 0; i < 3; i++) free(s->g[i]);
    for (int i = 0; i < s->nd; i++) free(s->done[i].xy);
    free(s->m); free(s->a); free(s->b); free(s->stack); free(s->trk); free(s->done); free(s);
}
