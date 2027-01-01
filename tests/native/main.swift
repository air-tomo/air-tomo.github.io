// Mac のコマンドラインで、アプリと同じ BallTracker.swift を動かす（.github/workflows/ios-ball.yml）。
// usage: balltrack <Ball.mlpackage> <video> <t0> <t1> <x> <y> <w> <h> [all|cpu|gpu] [lostEvery]  -> JSON（track と stats）
import Foundation
import CoreML
import CoreGraphics

let a = CommandLine.arguments
// usage: balltrack render <video> <track.json> <out.mp4>  -> 軌道つき動画（2 秒の位置に試しのバウンド IN）
// usage: balltrack grab <video> <seconds> <out.bin>  -> 1 秒ごとの明るさ 320x180（ポイント判定の入力）と時間
if a.count > 1 && a[1] == "grab" {
  let g = FrameGrabber(url: URL(fileURLWithPath: a[2]), w: 320, h: 180, after: 1.5)
  let T = Date(); var all = Data(), got = 0, ts: [Double] = []
  for s in 1..<Int(Double(a[3])!) {
    if let r = g.grab(Double(s), gray: true) { all.append(contentsOf: r.bytes); got += 1; ts.append(r.t) } else { all.append(Data(count: 320 * 180)); ts.append(-1) }
  }
  try all.write(to: URL(fileURLWithPath: a[4]))
  var u = rusage(); getrusage(RUSAGE_SELF, &u)
  print("grab ok", got, "frames", "sec", Date().timeIntervalSince(T), "peakMB", Double(u.ru_maxrss) / 1048576, "times", ts.prefix(12).map { ($0 * 100).rounded() / 100 })
  exit(0)
}
if a.count > 1 && a[1] == "render" {
  let d = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: a[3]))) as! [String: Any]
  let tr = (d["track"] as! [[Any]]).compactMap { p -> (t: Double, u: Double, v: Double)? in
    guard let u = p[1] as? Double, let v = p[2] as? Double else { return nil }; return ((p[0] as! NSNumber).doubleValue, u, v) }
  let b0 = tr.first { $0.t >= 2 } ?? tr[0]
  let ring = (0...40).map { k -> CGPoint in let q = Double(k) / 40 * 2 * Double.pi; return CGPoint(x: b0.u + 30 * cos(q), y: b0.v + 12 * sin(q)) }
  let seg = OverlayRenderer.Segment(t0: 0, t1: tr.last!.t, track: tr, bounces: [OverlayRenderer.Bounce(t: b0.t, u: b0.u, v: b0.v, x: 1, y: 20, call: "IN", ring: ring)])
  let T = Date()
  let r = try OverlayRenderer().render(url: URL(fileURLWithPath: a[2]), segs: [seg, seg], court: true, out: URL(fileURLWithPath: a[4]))
  var u = rusage(); getrusage(RUSAGE_SELF, &u)
  print("render ok", r.duration, "sec", Date().timeIntervalSince(T), "peakMB", Double(u.ru_maxrss) / 1048576)
  exit(0)
}
let units: MLComputeUnits = a.count > 9 ? (a[9] == "cpu" ? .cpuOnly : a[9] == "gpu" ? .cpuAndGPU : .all) : .all
if #available(macOS 14.0, *) { FileHandle.standardError.write(("devices: \(MLModel.availableComputeDevices)\n").data(using: .utf8)!) }
let T = Date()
let compiled = try BallTracker.compiledModel(package: URL(fileURLWithPath: a[1]), name: "Ball-cli-\(ProcessInfo.processInfo.processIdentifier)")
let tr = try BallTracker(compiledModel: compiled, computeUnits: units)
let loadSec = Date().timeIntervalSince(T)
if a.count > 10 { tr.lostEvery = Int(a[10]) ?? 1 }
if let v = ProcessInfo.processInfo.environment["STILL"] { tr.stillMin = Int(v) ?? 0 }   // アプリは 8
if let v = ProcessInfo.processInfo.environment["EVERY"] { tr.every = max(1, Int(v) ?? 1) }   // アプリは 2
let r = try tr.track(url: URL(fileURLWithPath: a[2]), t0: Double(a[3])!, t1: Double(a[4])!,
                     crop: BallTracker.Crop(x: Double(a[5])!, y: Double(a[6])!, w: Double(a[7])!, h: Double(a[8])!))
let s = r.stats
let out: [String: Any] = [
  "track": r.points.map { p -> [Any] in [p.t, p.u.map { $0 as Any } ?? NSNull(), p.v.map { $0 as Any } ?? NSNull()] },
  "stats": ["loadSec": loadSec, "frames": s.frames, "roiRuns": s.roiRuns, "fullRuns": s.fullRuns, "found": s.found,
            "decodeSec": s.decodeSec, "prepSec": s.prepSec, "modelSec": s.modelSec, "totalSec": s.totalSec,
            "peakMB": { var u = rusage(); getrusage(RUSAGE_SELF, &u); return Double(u.ru_maxrss) / 1048576 }()]
]
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: out))
try? FileManager.default.removeItem(at: compiled)
