# conv.c → cut/conv_wasm.js（clang と wasm-ld が要る）
cd "$(dirname "$0")" && clang --target=wasm32 -msimd128 -O3 -nostdlib -Wl,--no-entry -Wl,--export=conv -Wl,--export=__heap_base -Wl,--strip-all -o /tmp/conv.wasm conv.c &&
{ echo "// モデルの計算（cut/detect.js conv1d）を速くする WebAssembly SIMD。tests/public/play/wasm/conv.c から build.sh で作る。手で直さない"; echo "(function (root) { root.ConvWasm = '$(base64 -w0 /tmp/conv.wasm)'; if (typeof module !== 'undefined') module.exports = root.ConvWasm; })(typeof self !== 'undefined' ? self : this);"; } > ../../../../cut/conv_wasm.js
