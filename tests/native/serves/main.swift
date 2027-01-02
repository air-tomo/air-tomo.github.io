// ServeScan.swift（低い位置の動画で手前の選手のサーブを探す）を Mac で動かして、見つけた時刻を JSON で出す。
//   serves <video>  → {"t":[...], "sec": 処理秒}
//   serves <video> all  → アプリの cut/detect.js に渡す値も全部（手上げ・動き・位置・手首の速さ・体の形・ボールの軌跡）
import Foundation
let args = CommandLine.arguments
guard args.count >= 2 else { print("usage: serves <video>"); exit(1) }
let t0 = Date()
let s = ServeScan()
if args.count > 3 && args[3] == "plain" { s.rescue = false }
if args.count > 3 && args[3] == "full" { s.every = 1 }   // 体の向きを全部のコマで見る（比べるとき）
s.testCrowd = args.count > 2
let t = try s.scan(url: URL(fileURLWithPath: args[1]))
var o: [String: Any] = ["t": t.map { ($0 * 100).rounded() / 100 }, "sec": Date().timeIntervalSince(t0)]
if args.count > 2 {
    o["arms"] = s.arms; o["move"] = s.move; o["spots"] = s.spots; o["wrist"] = s.wristSpeed; o["body"] = s.body; o["flights"] = s.flights; o["how"] = s.how; o["joints"] = s.joints; o["people"] = s.people; o["boxes"] = s.boxes; o["boxesZoom"] = s.boxesZoom
}
print(String(data: try JSONSerialization.data(withJSONObject: o), encoding: .utf8)!)
