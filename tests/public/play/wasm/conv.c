// cut/detect.js conv1d の中身（WebAssembly SIMD）。build.sh で作り、できた文字列を cut/conv_wasm.js に入れる。
// m 本 → n 本、幅 K = 1・3・5、間隔 d の 1 次元の畳み込み。A は時刻の前後に pad ずつ 0 を足した長さ L の列が m 本
#include <wasm_simd128.h>
void conv(const float *restrict w, const float *restrict b, const float *restrict A, float *restrict o, int n, int m, int K, int d, int T, int L) {
    for (int s = 0; s < T; s += 256) {                 // 手がかりの列がキャッシュに収まる長さに区切る
        int e = s + 256 < T ? s + 256 : T;
        for (int c = 0; c < n; c++) {
            const float *W = w + c * m * K; float *O = o + c * T; int t = s;
            for (; t + 16 <= e; t += 16) {
                v128_t r0 = wasm_f32x4_splat(b[c]), r1 = r0, r2 = r0, r3 = r0;
                for (int j = 0; j < m; j++) for (int k = 0; k < K; k++) {
                    v128_t v = wasm_v128_load32_splat(W + j * K + k); const float *p = A + j * L + t + k * d;
                    r0 = wasm_f32x4_add(r0, wasm_f32x4_mul(v, wasm_v128_load(p))); r1 = wasm_f32x4_add(r1, wasm_f32x4_mul(v, wasm_v128_load(p + 4)));
                    r2 = wasm_f32x4_add(r2, wasm_f32x4_mul(v, wasm_v128_load(p + 8))); r3 = wasm_f32x4_add(r3, wasm_f32x4_mul(v, wasm_v128_load(p + 12)));
                }
                wasm_v128_store(O + t, r0); wasm_v128_store(O + t + 4, r1); wasm_v128_store(O + t + 8, r2); wasm_v128_store(O + t + 12, r3);
            }
            for (; t < e; t++) {
                float v = b[c];
                for (int j = 0; j < m; j++) for (int k = 0; k < K; k++) v += W[j * K + k] * A[j * L + t + k * d];
                O[t] = v;
            }
        }
    }
}
