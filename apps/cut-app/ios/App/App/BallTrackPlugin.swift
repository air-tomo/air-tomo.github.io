import Foundation
import Capacitor
import CoreML
import CoreGraphics
import AVFoundation

/// JS から端末のボール追跡（BallTracker.swift）を呼ぶ。
///   const r = await BallTrack.track({ path, t0, t1, crop: {x, y, w, h} })   // r.t, r.u, r.v（見つからない時刻は u = v = -1）
/// 進み具合は 'progress' イベント（{ p: 0〜1 }）。cancel() で止める。
@objc(BallTrackPlugin)
public class BallTrackPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "BallTrackPlugin"
    public let jsName = "BallTrack"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "track", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "render", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "frames", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "serves", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "farServes", returnType: CAPPluginReturnPromise)
    ]
    private var renderer: OverlayRenderer?
    private let queue = DispatchQueue(label: "balltrack", qos: .userInitiated)
    /// サーブ探しは、球の追跡と同時に走らせる
    private let serveQueue = DispatchQueue(label: "servescan", qos: .userInitiated)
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
        let every = call.getInt("every") ?? 1
        let stillMin = call.getInt("stillMin") ?? 0
        queue.async {
            do {
                let tr = try self.loadTracker()
                tr.cancelled = false
                tr.lostEvery = lostEvery
                tr.every = every
                tr.stillMin = stillMin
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

    /// 低い位置から撮った動画で、手前の選手のサーブの時刻を探す（ServeScan.swift）。
    ///   BallTrack.serves({ path }) → { t: [秒...], w: 手首の速さ, fly: ボールの軌跡 }。進み具合は 'servesProgress' イベント（{ p: 0〜1 }）
    @objc func serves(_ call: CAPPluginCall) {
        guard let path = call.getString("path") else { call.reject("path がありません"); return }
        let url = path.hasPrefix("file:") ? (URL(string: path) ?? URL(fileURLWithPath: path)) : URL(fileURLWithPath: path)
        serveQueue.async {
            let s = ServeScan()
            self.serveScan = s
            var lastSent = -1
            do {
                let t = try s.scan(url: url) { p in
                    let pct = Int(p * 100)
                    if pct != lastSent { lastSent = pct; self.notifyListeners("servesProgress", data: ["p": p]) }
                }
                self.serveScan = nil
                if s.cancelled { call.reject("cancelled", "CANCELLED"); return }
                call.resolve(["t": t, "w": s.wristSpeed, "fps": s.fps, "fly": s.flights, "arms": s.arms, "move": s.move, "spots": s.spots, "body": s.body, "joints": s.joints, "people": s.people, "boxes": s.boxes, "prof": s.prof])
            } catch {
                self.serveScan = nil
                call.reject("サーブを探せませんでした: " + error.localizedDescription)
            }
        }
    }
    private var serveScan: ServeScan?

    /// 奥の選手のサーブを、渡された区間だけで探す（FarServeScan.swift）。
    ///   BallTrack.farServes({ path, windows: [[a, b]...], court: [[x, y] ×4] }) → { far: [[始まり, 終わり, コマ数, 直前の足の動き, 足の x, 体の高さ]...], looked, seen }
    @objc func farServes(_ call: CAPPluginCall) {
        func rows(_ k: String) -> [[Double]] {
            (call.getArray(k) ?? []).compactMap { ($0 as? [Any])?.compactMap { ($0 as? NSNumber)?.doubleValue } }
        }
        guard let path = call.getString("path") else { call.reject("path がありません"); return }
        let windows = rows("windows"), court = rows("court")
        guard court.count == 4, court.allSatisfy({ $0.count == 2 }) else { call.reject("court がありません"); return }
        let url = path.hasPrefix("file:") ? (URL(string: path) ?? URL(fileURLWithPath: path)) : URL(fileURLWithPath: path)
        serveQueue.async {
            let s = FarServeScan()
            s.maxSec = call.getDouble("maxSec") ?? .infinity
            self.farScan = s
            do {
                let r = try s.scan(url: url, windows: windows, court: court)
                self.farScan = nil
                if s.cancelled { call.reject("cancelled", "CANCELLED"); return }
                call.resolve(["far": r, "looked": s.looked, "seen": s.seen])
            } catch {
                self.farScan = nil
                call.reject("奥のサーブを探せませんでした: " + error.localizedDescription)
            }
        }
    }
    private var farScan: FarServeScan?

    @objc func cancel(_ call: CAPPluginCall) {
        serveScan?.cancelled = true
        farScan?.cancelled = true
        current?.cancelled = true
        renderer?.cancel()
        call.resolve()
    }

    /// 球の軌道つき動画を書き出す（OverlayRenderer.swift）。
    ///   BallTrack.render({ path, segs: JSON 文字列 [{t0, t1, track: [[t,u,v]...], bounces: [{t,u,v,x,y,call,ring:[[u,v]...]}]}], court })
    ///   → { path（書き出した mp4 の file:// URL）, duration }
    @objc func render(_ call: CAPPluginCall) {
        guard let path = call.getString("path"), let js = call.getString("segs"),
              let arr = (try? JSONSerialization.jsonObject(with: Data(js.utf8))) as? [[String: Any]] else { call.reject("引数が足りません"); return }
        let url = path.hasPrefix("file:") ? (URL(string: path) ?? URL(fileURLWithPath: path)) : URL(fileURLWithPath: path)
        let court = call.getBool("court") ?? false
        func d(_ x: Any?) -> Double { (x as? NSNumber)?.doubleValue ?? 0 }
        let segs: [OverlayRenderer.Segment] = arr.map { o in
            let tr = (o["track"] as? [[Any]] ?? []).compactMap { p -> (t: Double, u: Double, v: Double)? in
                p.count >= 3 && p[1] is NSNumber && p[2] is NSNumber ? (d(p[0]), d(p[1]), d(p[2])) : nil }
            let bs = (o["bounces"] as? [[String: Any]] ?? []).map { b in
                OverlayRenderer.Bounce(t: d(b["t"]), u: d(b["u"]), v: d(b["v"]), x: d(b["x"]), y: d(b["y"]), call: b["call"] as? String ?? "",
                                       ring: (b["ring"] as? [[Any]] ?? []).map { CGPoint(x: d($0.first), y: d($0.count > 1 ? $0[1] : nil)) })
            }
            return OverlayRenderer.Segment(t0: d(o["t0"]), t1: d(o["t1"]), track: tr, bounces: bs)
        }
        let out = FileManager.default.temporaryDirectory.appendingPathComponent("ball_\(Int(Date().timeIntervalSince1970)).mp4")
        queue.async {
            let r = OverlayRenderer()
            self.renderer = r
            var lastSent = -1
            do {
                let res = try r.render(url: url, segs: segs, court: court, out: out) { p in
                    let pct = Int(p * 100)
                    if pct != lastSent { lastSent = pct; self.notifyListeners("progress", data: ["p": p]) }
                }
                self.renderer = nil
                call.resolve(["path": res.url.absoluteString, "duration": res.duration])
            } catch {
                self.renderer = nil
                call.reject("球の軌道つき動画を作れませんでした: " + error.localizedDescription)
            }
        }
    }

    /// ポイント判定（cut/play.js analyze）用に、指定した時刻のフレームを小さくして返す。
    /// ブラウザの WebCodecs は iPhone の HDR の HEVC を読めないことがあり、そのとき映像を使わず音だけで判定していた。
    ///   BallTrack.frames({ path, times: [秒...], w, h, gray, after })
    ///   → { data: [base64（gray なら w*h の明るさ 0-255、でなければ w*h*4 の RGBA）...], t: [実際の時刻...] }
    ///   各時刻以降 after 秒以内で一番取り出しやすいフレーム（キーフレーム）を使う
    @objc func frames(_ call: CAPPluginCall) {
        guard let path = call.getString("path") else { call.reject("path がありません"); return }
        let url = path.hasPrefix("file:") ? (URL(string: path) ?? URL(fileURLWithPath: path)) : URL(fileURLWithPath: path)
        let times = (call.getArray("times") ?? []).compactMap { ($0 as? NSNumber)?.doubleValue }
        let w = call.getInt("w") ?? 320, h = call.getInt("h") ?? 180, gray = call.getBool("gray") ?? true
        let after = call.getDouble("after") ?? 1.5
        frameQueue.async {
            let gen = self.grabber(url, w: w, h: h, after: after)
            var data: [String] = [], ts: [Double] = []
            for t in times {
                if let r = gen.grab(t, gray: gray) { data.append(Data(r.bytes).base64EncodedString()); ts.append(r.t) }
                else { data.append(""); ts.append(-1) }
            }
            call.resolve(["data": data, "t": ts])
        }
    }
    private let frameQueue = DispatchQueue(label: "frames", qos: .userInitiated)
    private var grab: (String, FrameGrabber)? = nil
    private func grabber(_ url: URL, w: Int, h: Int, after: Double) -> FrameGrabber {
        let key = "\(url.absoluteString)|\(w)x\(h)|\(after)"
        if let g = grab, g.0 == key { return g.1 }
        let g = FrameGrabber(url: url, w: w, h: h, after: after)
        grab = (key, g)
        return g
    }
}
