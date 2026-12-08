// Mac のコマンドラインで、アプリと同じ BallTracker.swift を動かす（.github/workflows/ios-ball.yml）。
// usage: balltrack <Ball.mlpackage> <video> <t0> <t1> <x> <y> <w> <h> [all|cpu|gpu] [lostEvery]  -> JSON（track と stats）
import Foundation
import CoreML

let a = CommandLine.arguments
let units: MLComputeUnits = a.count > 9 ? (a[9] == "cpu" ? .cpuOnly : a[9] == "gpu" ? .cpuAndGPU : .all) : .all
if #available(macOS 14.0, *) { FileHandle.standardError.write(("devices: \(MLModel.availableComputeDevices)\n").data(using: .utf8)!) }
let T = Date()
let compiled = try BallTracker.compiledModel(package: URL(fileURLWithPath: a[1]), name: "Ball-cli-\(ProcessInfo.processInfo.processIdentifier)")
let tr = try BallTracker(compiledModel: compiled, computeUnits: units)
let loadSec = Date().timeIntervalSince(T)
if a.count > 10 { tr.lostEvery = Int(a[10]) ?? 1 }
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
