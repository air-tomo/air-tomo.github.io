// 飛んでいるボールの軌跡を、続く 3 コマの明るさの差だけで探す（カメラは固定）。FlyScan.c を参照
#ifndef FLYSCAN_H
#define FLYSCAN_H
#include <stdint.h>
typedef struct FlyScan FlyScan;
FlyScan *fly_new(int w, int h);
/// 明るさの画像を 1 コマ渡す（stride は 1 行のバイト数）。t は秒
void fly_push(FlyScan *s, const uint8_t *y, int stride, double t);
/// 途中の軌跡を閉じて、見つけた数を返す
int fly_finish(FlyScan *s);
/// k 番目の軌跡: out = {始まりの秒, 終わりの秒, 点の数}。戻り値は点の数
int fly_track(const FlyScan *s, int k, double out[3]);
/// k 番目の軌跡の i 番目の点（画面の幅・高さに対する割合）
void fly_point(const FlyScan *s, int k, int i, float out[2]);
void fly_free(FlyScan *s);
#endif
