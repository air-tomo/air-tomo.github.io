// flymain W H FPS T0 < 明るさだけの生の動画 > 軌跡の JSON（[[始, 終, 点数, [x, y, ...]], ...]。x・y は割合）
#include "../../../apps/cut-app/ios/App/App/FlyScan.h"
#include <stdio.h>
#include <stdlib.h>
int main(int c, char **v) {
    int w = atoi(v[1]), h = atoi(v[2]), i = 0; double fps = atof(v[3]), t0 = atof(v[4]); uint8_t *b = malloc((size_t)w * h);
    FlyScan *s = fly_new(w, h);
    while (fread(b, 1, (size_t)w * h, stdin) == (size_t)w * h) fly_push(s, b, w, t0 + i++ / fps);
    int n = fly_finish(s); printf("[");
    for (int k = 0; k < n; k++) { double o[3]; int m = fly_track(s, k, o); printf("%s[%.3f,%.3f,%d,[", k ? ",\n" : "", o[0], o[1], m);
        for (int j = 0; j < m; j++) { float p[2]; fly_point(s, k, j, p); printf("%s%.4f,%.4f", j ? "," : "", p[0], p[1]); } printf("]]"); }
    printf("]\n"); fly_free(s); free(b); return 0;
}
