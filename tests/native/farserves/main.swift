import Foundation
// farserves <mp4> <コートの 4 隅 x,y ×4（画面に対する割合）> <区間 a-b,a-b,...> [ずらす秒] : 奥の選手のサーブ
let A = CommandLine.arguments
let c = A[2].split(separator: ",").compactMap { Double($0) }
let wins = A[3].split(separator: ",").map { $0.split(separator: "-").compactMap { Double($0) } }
let s = FarServeScan(), t0 = Date()
let r = try! s.scan(url: URL(fileURLWithPath: A[1]), windows: wins, court: stride(from: 0, to: 8, by: 2).map { [c[$0], c[$0 + 1]] })
print("見たコマ \(s.looked) 体の向きが取れた \(s.seen) 秒 \(Int(Date().timeIntervalSince(t0)))")
for x in r { print(x.map { String(format: "%.2f", $0) }.joined(separator: " ")) }
