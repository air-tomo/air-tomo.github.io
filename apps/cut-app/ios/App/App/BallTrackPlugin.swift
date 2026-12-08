import Foundation
import Capacitor
import CoreML

/// JS から端末のボール追跡（BallTracker.swift）を呼ぶ。
///   const r = await BallTrack.track({ path, t0, t1, crop: {x, y, w, h} })   // r.t, r.u, r.v（見つからない時刻は u = v = -1）
/// 進み具合は 'progress' イベント（{ p: 0〜1 }）。cancel() で止める。
@objc(BallTrackPlugin)
public class BallTrackPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "BallTrackPlugin"
    public let jsName = "BallTrack"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "track", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise)
    ]
    private let queue = DispatchQueue(label: "balltrack", qos: .userInitiated)
    private var tracker: BallTracker?
    private var current: BallTracker?

    private func loadTracker() throws -> BallTracker {
        if let t = tracker { return t }
        guard let pkg = Bundle.main.url(forResource: "Ball", withExtension: "mlpackage", subdirectory: "public/ball") else {
            throw NSError(domain: "BallTrack", code: 1, userInfo: [NSLocalizedDescriptionKey: "ボール検出モデルが見つかりません"])
        }
        let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "0"
        let url = try BallTracker.compiledModel(package: pkg, name: "Ball-" + build)
        let t = try BallTracker(compiledModel: url)
        tracker = t
        return t
    }

    @objc func track(_ call: CAPPluginCall) {
        guard let path = call.getString("path") else { call.reject("path がありません"); return }
        let url = path.hasPrefix("file:") ? (URL(string: path) ?? URL(fileURLWithPath: path)) : URL(fileURLWithPath: path)
        let t0 = call.getDouble("t0") ?? 0, t1 = call.getDouble("t1") ?? 0
        let c = call.getObject("crop") ?? [:]
        func num(_ k: String, _ d: Double) -> Double { (c[k] as? NSNumber)?.doubleValue ?? d }
        let crop = BallTracker.Crop(x: num("x", 320), y: num("y", 120), w: num("w", 1280), h: num("h", 512))
        let lostEvery = call.getInt("lostEvery") ?? 1
        queue.async {
            do {
                let tr = try self.loadTracker()
                tr.cancelled = false
                tr.lostEvery = lostEvery
                self.current = tr
                var lastSent = -1
                let r = try tr.track(url: url, t0: t0, t1: t1, crop: crop) { p in
                    let pct = Int(p * 100)
                    if pct != lastSent { lastSent = pct; self.notifyListeners("progress", data: ["p": p]) }
                }
                self.current = nil
                if tr.cancelled { call.reject("cancelled", "CANCELLED"); return }
                let s = r.stats
                call.resolve([
                    "t": r.points.map { $0.t },
                    "u": r.points.map { $0.u ?? -1 },
                    "v": r.points.map { $0.v ?? -1 },
                    "stats": ["frames": s.frames, "roiRuns": s.roiRuns, "fullRuns": s.fullRuns, "found": s.found,
                              "decodeSec": s.decodeSec, "prepSec": s.prepSec, "modelSec": s.modelSec, "totalSec": s.totalSec]
                ])
            } catch {
                self.current = nil
                call.reject("ボールを追えませんでした: " + error.localizedDescription)
            }
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        current?.cancelled = true
        call.resolve()
    }
}
