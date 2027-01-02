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
typedef struct { int a, b, y, up; } Run;      // 1 行の中で続く点 a〜b
typedef struct { int n, x0, x1, y0, y1; double sx, sy; } Blob;
struct FlyScan {
    int w, h, k, nf, W; uint8_t *g[3], *a, *line; uint16_t *c; uint64_t *m, *b; double t[3];
    Run *run; int cr; Blob *blob;
    Trk *pool; Trk **trk, **free_; int nt, nfree; Done *done; int nd, cd;
};
FlyScan *fly_new(int w, int h) {
    FlyScan *s = calloc(1, sizeof *s); size_t N = (size_t)w * h;
    s->w = w; s->h = h; s->W = (w + 63) / 64;
    for (int i = 0; i < 3; i++) s->g[i] = calloc(N, 1);
    s->a = malloc(N); s->line = calloc((size_t)s->W * 64, 1); s->c = calloc(w, sizeof(uint16_t));
    s->m = calloc((size_t)s->W * h, 8); s->b = calloc((size_t)s->W * h, 8);
    s->cr = 4096; s->run = malloc(sizeof(Run) * s->cr); s->blob = malloc(sizeof(Blob) * s->cr);
    s->pool = malloc(sizeof(Trk) * MAXL); s->trk = malloc(sizeof(Trk *) * MAXL); s->free_ = malloc(sizeof(Trk *) * MAXL);
    for (int i = 0; i < MAXL; i++) s->free_[i] = &s->pool[i];
    s->nfree = MAXL;
    return s;
}
// 3×3 の最大（mx = 1）・最小（0）を 1 回（m → m）。1 点 1 ビットで持ち、64 点ずつまとめて計算する。
// 左右の端の点は横には広げず縮めない。上下の端は自分の行で補う
static void morph(FlyScan *s, int mx) {
    int W = s->W, h = s->h, w = s->w, e = w - 1; uint64_t *m = s->m, *b = s->b;
    uint64_t rest = w % 64 ? (1ull << (w % 64)) - 1 : ~0ull;
    for (int y = 0; y < h; y++) {
        const uint64_t *restrict p = m + (size_t)y * W; uint64_t *restrict o = b + (size_t)y * W;
        for (int i = 0; i < W; i++) {
            uint64_t v = p[i], l = v << 1 | (i ? p[i - 1] >> 63 : 0), r = v >> 1 | (i < W - 1 ? p[i + 1] << 63 : 0);
            o[i] = mx ? v | l | r : v & l & r;
        }
        o[0] = (o[0] & ~1ull) | (p[0] & 1);
        o[e / 64] = (o[e / 64] & ~(1ull << (e % 64))) | (p[e / 64] & (1ull << (e % 64)));
        o[W - 1] &= rest;
    }
    for (int y = 0; y < h; y++) {
        const uint64_t *restrict p = b + (size_t)(y ? y - 1 : 0) * W, *restrict q = b + (size_t)y * W, *restrict r = b + (size_t)(y < h - 1 ? y + 1 : y) * W;
        uint64_t *restrict o = m + (size_t)y * W;
        if (mx) for (int i = 0; i < W; i++) o[i] = p[i] | q[i] | r[i];
        else for (int i = 0; i < W; i++) o[i] = p[i] & q[i] & r[i];
    }
}
static void closeTrk(FlyScan *s, const Trk *q) {
    if (q->n < 5) return;
    float dx = q->x[q->n - 1] - q->x[0], dy = q->y[q->n - 1] - q->y[0];
    if (dx * dx + dy * dy < 25 * 25) return;
    if (s->nd == s->cd) { s->cd = s->cd ? s->cd * 2 : 256; s->done = realloc(s->done, sizeof(Done) * s->cd); }
    Done *d = &s->done[s->nd++]; d->n = q->n; d->t0 = q->t[0]; d->t1 = q->t[q->n - 1]; d->xy = malloc(sizeof(float) * 2 * q->n);
    for (int i = 0; i < q->n; i++) { d->xy[2 * i] = q->x[i] / s->w; d->xy[2 * i + 1] = q->y[i] / s->h; }
}
static int byLen(const void *a, const void *b) { const Trk *p = *(Trk *const *)a, *q = *(Trk *const *)b; return p->n != q->n ? q->n - p->n : p->f - q->f; }
static void link(FlyScan *s, const float *px, const float *py, int np, int fr, double t) {
    uint8_t used[MAXP + 1] = {0}; int k = 0;
    qsort(s->trk, s->nt, sizeof(Trk *), byLen);      // 軌跡そのもの（1 本 5 KB）は動かさず、並びだけを替える
    for (int i = 0; i < s->nt; i++) {
        Trk *q = s->trk[i]; int n = q->n, gap = fr - q->fr[n - 1], bj = -1; float x = q->x[n - 1], y = q->y[n - 1], best = 1e9f, lim;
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
        if (keep) s->trk[k++] = q; else s->free_[s->nfree++] = q;
    }
    for (int j = 0; j < np && k < MAXL; j++) if (!used[j]) { Trk *q = s->trk[k++] = s->free_[--s->nfree]; q->n = 1; q->f = fr * 1000 + j; q->x[0] = px[j]; q->y[0] = py[j]; q->fr[0] = fr; q->t[0] = t; }
    s->nt = k;
}
static int root(Run *r, int i) { while (r[i].up != i) { r[i].up = r[r[i].up].up; i = r[i].up; } return i; }
// 8 近傍でつながる点のかたまり。行ごとの「続く点」をつないで数える。並びは、かたまりの最初の点の順。返すのは小さなかたまりの数（MAXP より多ければ MAXP + 1）
static int blobs(FlyScan *s, float *px, float *py) {
    int W = s->W, h = s->h, w = s->w, n = 0, prev = 0, prevEnd = 0;
    for (int y = 1; y < h - 1; y++) {
        uint64_t *m = s->m + (size_t)y * W; int start = n;
        m[0] &= ~1ull; m[(w - 1) / 64] &= ~(1ull << ((w - 1) % 64));
        int q = prev, x = 0;
        while (x < w) {
            uint64_t v = m[x / 64] >> (x % 64);
            if (!v) { x = (x / 64 + 1) * 64; continue; }
            int a = x + __builtin_ctzll(v), b = a;
            while (1) {                                // 1 が続く終わり
                uint64_t z = ~m[b / 64] >> (b % 64);
                if (z) { b += __builtin_ctzll(z); break; }
                b = (b / 64 + 1) * 64;
                if (b >= w) { b = w; break; }
            }
            if (n == s->cr) { s->cr *= 2; s->run = realloc(s->run, sizeof(Run) * s->cr); s->blob = realloc(s->blob, sizeof(Blob) * s->cr); }
            Run *r = s->run; r[n] = (Run){a, b - 1, y, n};
            while (q < prevEnd && r[q].b < a - 1) q++;
            for (int k = q; k < prevEnd && r[k].a <= b; k++) { int i = root(r, k), j = root(r, n); if (i < j) r[j].up = i; else r[i].up = j; }
            n++; x = b + 1;
        }
        prev = start; prevEnd = n;
    }
    Run *r = s->run; Blob *B = s->blob; int np = 0;
    for (int i = 0; i < n; i++) {                      // 親はいつも自分より前
        int k = root(r, i), c = r[i].b - r[i].a + 1; Blob *o = &B[k];
        if (k == i) *o = (Blob){0, r[i].a, r[i].b, r[i].y, r[i].y, 0, 0};
        o->n += c; o->sx += (double)(r[i].a + r[i].b) * c / 2; o->sy += (double)r[i].y * c;
        if (r[i].a < o->x0) o->x0 = r[i].a;
        if (r[i].b > o->x1) o->x1 = r[i].b;
        o->y1 = r[i].y;
    }
    for (int i = 0; i < n && np <= MAXP; i++) {
        if (r[i].up != i) continue;
        const Blob *o = &B[i];
        if (o->n >= 3 && o->n <= 260 && o->x1 - o->x0 < 33 && o->y1 - o->y0 < 33) { if (np < MAXP) { px[np] = (float)(o->sx / o->n); py[np] = (float)(o->sy / o->n); } np++; }
    }
    return np;
}
// 16 点ずつまとめて計算する。アプリのビルド（-Os）では普通に書いても自動でまとめてくれないので、ベクトル型で書く
typedef uint8_t V8 __attribute__((vector_size(16)));
typedef uint16_t V16 __attribute__((vector_size(16)));
typedef uint8_t H8 __attribute__((vector_size(8)));
#define GET(T, p) ({ T v_; memcpy(&v_, (p), sizeof v_); v_; })
#define PUT(p, v) do { __typeof__(v) v_ = (v); memcpy((p), &v_, sizeof v_); } while (0)
// 前後のコマとの差の小さい方
static void diff(const uint8_t *A, const uint8_t *B, const uint8_t *C, uint8_t *a, int N) {
    int i = 0;
    for (; i + 16 <= N; i += 16) {
        V8 x = GET(V8, A + i), y = GET(V8, B + i), z = GET(V8, C + i), k = (V8)(y > x), p = ((y - x) & k) | ((x - y) & ~k);
        k = (V8)(y > z); V8 q = ((y - z) & k) | ((z - y) & ~k);
        k = (V8)(p < q); PUT(a + i, (p & k) | (q & ~k));
    }
    for (; i < N; i++) {
        uint8_t p = B[i] > A[i] ? B[i] - A[i] : A[i] - B[i], q = B[i] > C[i] ? B[i] - C[i] : C[i] - B[i];
        a[i] = p < q ? p : q;
    }
}
// 3×3 の合計がしきい値を超える点を 1 にする（左右の端は 0 のまま）
static void over(const uint8_t *p, const uint8_t *q, const uint8_t *r, uint16_t *c, uint8_t *l, int w) {
    int x = 0;
    for (; x + 8 <= w; x += 8) PUT(c + x, __builtin_convertvector(GET(H8, p + x), V16) + __builtin_convertvector(GET(H8, q + x), V16) + __builtin_convertvector(GET(H8, r + x), V16));
    for (; x < w; x++) c[x] = (uint16_t)(p[x] + q[x] + r[x]);
    const V16 lim = {THR * 9, THR * 9, THR * 9, THR * 9, THR * 9, THR * 9, THR * 9, THR * 9};
    for (x = 1; x + 8 <= w - 1; x += 8) {
        V16 s = GET(V16, c + x - 1) + GET(V16, c + x) + GET(V16, c + x + 1);
        PUT(l + x, __builtin_convertvector((V16)(s > lim) & 1, H8));
    }
    for (; x < w - 1; x++) l[x] = c[x - 1] + c[x] + c[x + 1] > THR * 9;
}
void fly_push(FlyScan *s, const uint8_t *yp, int stride, double t) {
    int w = s->w, h = s->h, W = s->W, N = w * h;
    uint8_t *o = s->g[0]; s->g[0] = s->g[1]; s->g[1] = s->g[2]; s->g[2] = o;
    s->t[0] = s->t[1]; s->t[1] = s->t[2]; s->t[2] = t;
    for (int y = 0; y < h; y++) memcpy(o + (size_t)y * w, yp + (size_t)y * stride, w);
    if (++s->nf < 3) return;
    diff(s->g[0], s->g[1], s->g[2], s->a, N);
    const uint8_t *a = s->a;
    memset(s->m, 0, (size_t)W * 8); memset(s->m + (size_t)(h - 1) * W, 0, (size_t)W * 8);
    for (int y = 1; y < h - 1; y++) {
        uint8_t *l = s->line; uint64_t *m = s->m + (size_t)y * W;
        over(a + (size_t)(y - 1) * w, a + (size_t)y * w, a + (size_t)(y + 1) * w, s->c, l, w);
        for (int i = 0; i < W; i++) {                  // 8 点ずつビットに詰める
            uint64_t v = 0, z;
            for (int k = 0; k < 8; k++) { memcpy(&z, l + i * 64 + k * 8, 8); v |= ((z * 0x0102040810204080ull) >> 56) << (k * 8); }
            m[i] = v;
        }
    }
    for (int i = 0; i < 4; i++) morph(s, 1);
    for (int i = 0; i < 4; i++) morph(s, 0);
    float px[MAXP + 1], py[MAXP + 1]; int np = blobs(s, px, py);
    link(s, px, py, np > MAXP ? 0 : np, s->nf - 2, s->t[1]);
}
int fly_finish(FlyScan *s) { for (int i = 0; i < s->nt; i++) closeTrk(s, s->trk[i]); s->nt = 0; return s->nd; }
int fly_track(const FlyScan *s, int k, double o[3]) { const Done *d = &s->done[k]; o[0] = d->t0; o[1] = d->t1; o[2] = d->n; return d->n; }
void fly_point(const FlyScan *s, int k, int i, float o[2]) { o[0] = s->done[k].xy[2 * i]; o[1] = s->done[k].xy[2 * i + 1]; }
void fly_free(FlyScan *s) {
    if (!s) return;
    for (int i = 0; i < 3; i++) free(s->g[i]);
    for (int i = 0; i < s->nd; i++) free(s->done[i].xy);
    free(s->a); free(s->line); free(s->c); free(s->m); free(s->b); free(s->run); free(s->blob); free(s->pool); free(s->trk); free(s->free_); free(s->done); free(s);
}
