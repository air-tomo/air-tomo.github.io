// ServeScan.swift（低い位置の動画で手前の選手のサーブを探す）を Mac で動かして、見つけた時刻を JSON で出す。
//   serves <video>  → {"t":[...], "sec": 処理秒, "body": 1 コマごとの体の形, "move": 動き}
import Foundation
let args = CommandLine.arguments
guard args.count >= 2 else { print("usage: serves <video>"); exit(1) }
let t0 = Date()
let s = ServeScan()
let t = try s.scan(url: URL(fileURLWithPath: args[1]))
let o: [String: Any] = ["t": t.map { ($0 * 100).rounded() / 100 }, "sec": Date().timeIntervalSince(t0), "body": s.body, "move": s.move]
print(String(data: try JSONSerialization.data(withJSONObject: o), encoding: .utf8)!)
