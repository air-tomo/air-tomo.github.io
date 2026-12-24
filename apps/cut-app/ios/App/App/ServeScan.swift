import Foundation
import AVFoundation
import Vision
import CoreVideo

/// 低い位置から撮った動画で、手前の選手のサーブの時刻を探す（cut/detect.js withServes で区間を直す）。
/// 1 秒に 8 回、iPhone の体の向き検出（VNDetectHumanBodyPoseRequest）で手前の選手の手首と頭を見て、
///   ・手首が頭より上（体の高さの 5% 以上）
///   ・その 2 秒前〜0.25 秒前に足が止まっている（足の動きが体の高さの 15% 未満）
/// をサーブとする。3 秒以内に続いたものは 1 回にまとめる。
/// 公開の試合 1 本と自分たちの試合 4 本で、同じ決まり（別の姿勢推定モデル）がポイントの始まりの 41 本中 40 本を捉えた
final class ServeScan {
    struct Frame { let t: Double; let h: Double; let footX: Double; let footY: Double; let up: Bool; let wrists: [(Double, Double)?]; let midX: Double; let bottom: Double; let shape: [Double] }
    var cancelled = false
    let fps: Double = 8

    /// 最後に調べた動画の、1 コマごとの手首の速さ（体の高さ/コマ、-1 は不明）。cut/detect.js dropTaps がボールつきを外すのに使う
    var wristSpeed: [Double] = []
    /// 飛んでいるボールの軌跡 [始まり, 終わり, 点の数, [x, y, …]]（FlyScan.c。cut/detect.js withFlights が区間を直すのに使う）
    var flights: [[Any]] = []

    /// 手が頭より上に上がっていた間 [始まり, 終わり, 直前に足が止まっていたか(1/0), 足の x, 足の y]。足が見えなければ最後の 2 つは無い。0.6 秒以内の途切れはつなぐ（cut/detect.js byNearServes）
    var arms: [[Double]] = []

    /// 0.5 秒ごとの、手前の選手の動き（体の高さに対する割合、-1 は不明）。cut/detect.js rallyClips がラリー中かを当てるのに使う
    var move: [Double] = []
    /// 0.5 秒ごとの、手前の選手の [体の真ん中の x, 一番下の y, 体の高さ]。どれも画面の高さに対する割合。見えない所は空。cut/detect.js addReturns がリターンの構えを見分けるのに使う
    var spots: [[Double]] = []

    /// 1 コマごとの手前の選手の体の形 [両手の間, 肩の幅, 足の幅, 腰の低さ, 手の高さ, 体の高さ, 肩の向き, 腰の向き]（-9 は不明）。cut/detect.js rallyExtra が使う
    /// 向き: 右肩（右腰）が画面で左肩（左腰）より右にあれば +（背中がこちら＝ネット向き）、- なら顔がこちら。cut/detect.js deadClips が使う
    var body: [[Double]] = []

    func scan(url: URL, progress: ((Double) -> Void)? = nil) throws -> [Double] {
        let asset = AVURLAsset(url: url)
        guard let vt = asset.tracks(withMediaType: .video).first else { return [] }
        let dur = CMTimeGetSeconds(asset.duration)
        let reader = try AVAssetReader(asset: asset)
        // 小さくして読む（明るさの面をボール探しに、画像を体の向き検出に使う。ボール探しは 960 px 幅で確かめた）
        let sz = vt.naturalSize.applying(vt.preferredTransform)
        let W = abs(sz.width), H = abs(sz.height)
        let scale = min(1.0, 960.0 / max(W, 1))
        let out = AVAssetReaderTrackOutput(track: vt, outputSettings: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
            kCVPixelBufferWidthKey as String: Int(W * scale), kCVPixelBufferHeightKey as String: Int(H * scale)])
        out.alwaysCopiesSampleData = false
        reader.add(out)
        reader.startReading()
        let orient = ServeScan.orientation(vt.preferredTransform)
        var frames: [Frame?] = []
        var next = 0.0
        flights = []
        // 横向きの動画だけ（縦向きは使わない）。60 コマの動画も 1 秒 30 コマにそろえる
        let useFly = orient == .up || orient == .down
        var fly: OpaquePointer? = nil
        var flyNext = 0.0
        defer { fly_free(fly) }
        while let sb = out.copyNextSampleBuffer() {
            if cancelled { reader.cancelReading(); return [] }
            let t = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sb))
            if useFly && t + 0.004 >= flyNext, let pb = CMSampleBufferGetImageBuffer(sb) {
                flyNext = max(flyNext + 1.0 / 30, t)
                CVPixelBufferLockBaseAddress(pb, .readOnly)
                if fly == nil { fly = fly_new(Int32(CVPixelBufferGetWidthOfPlane(pb, 0)), Int32(CVPixelBufferGetHeightOfPlane(pb, 0))) }
                if let y = CVPixelBufferGetBaseAddressOfPlane(pb, 0) {
                    fly_push(fly, y.assumingMemoryBound(to: UInt8.self), Int32(CVPixelBufferGetBytesPerRowOfPlane(pb, 0)), t)
                }
                CVPixelBufferUnlockBaseAddress(pb, .readOnly)
            }
            if t + 1e-6 < next { continue }
            next += 1 / fps
            while next <= t { frames.append(nil); next += 1 / fps }
            guard let pb = CMSampleBufferGetImageBuffer(sb) else { frames.append(nil); continue }
            frames.append(autoreleasepool { ServeScan.nearPlayer(pb, orient: orient, t: t, aspect: Double(W / max(H, 1))) })
            if dur > 0 && frames.count % 40 == 0 { progress?(min(1, t / dur)) }
        }
        if let f = fly { flights = ServeScan.collect(f, flip: orient == .down) }
        arms = ServeScan.armsUp(frames, fps: fps, aspect: Double(W / max(H, 1)))
        wristSpeed = ServeScan.wristSpeed(frames, aspect: Double(W / max(H, 1)))
        move = ServeScan.bodyMove(frames, aspect: Double(W / max(H, 1)))
        body = frames.map { $0?.shape ?? [-9, -9, -9, -9, -9, -9, -9, -9] }
        spots = ServeScan.bodySpots(frames, aspect: Double(W / max(H, 1)))
        return ServeScan.serves(frames, fps: fps, aspect: Double(W / max(H, 1)))
    }

    static func collect(_ f: OpaquePointer, flip: Bool) -> [[Any]] {
        var out: [[Any]] = []
        let n = fly_finish(f)
        for k in 0..<n {
            var o = [Double](repeating: 0, count: 3)
            let m = fly_track(f, k, &o)
            var xy: [Double] = []
            for i in 0..<m {
                var p = [Float](repeating: 0, count: 2)
                fly_point(f, k, i, &p)
                for v in p { xy.append((Double(flip ? 1 - v : v) * 10000).rounded() / 10000) }
            }
            out.append([(o[0] * 1000).rounded() / 1000, (o[1] * 1000).rounded() / 1000, Int(m), xy])
        }
        return out
    }

    /// 画面下側（足が画面の 46% より下）にいる一番大きい人の、手首・頭・足
    static func nearPlayer(_ pb: CVPixelBuffer, orient: CGImagePropertyOrientation, t: Double, aspect: Double) -> Frame? {
        let req = VNDetectHumanBodyPoseRequest()
        let h = VNImageRequestHandler(cvPixelBuffer: pb, orientation: orient, options: [:])
        do { try h.perform([req]) } catch { return nil }
        var best: Frame? = nil
        for o in req.results ?? [] {
            guard let pts = try? o.recognizedPoints(.all) else { continue }
            // Vision の座標は下が 0・上が 1。画面の座標（上が 0）に直す
            func y(_ k: VNHumanBodyPoseObservation.JointName) -> Double? {
                guard let p = pts[k], p.confidence >= 0.3 else { return nil }
                return 1 - Double(p.location.y)
            }
            func x(_ k: VNHumanBodyPoseObservation.JointName) -> Double? {
                guard let p = pts[k], p.confidence >= 0.3 else { return nil }
                return Double(p.location.x)
            }
            let ys = pts.values.filter { $0.confidence >= 0.3 }.map { 1 - Double($0.location.y) }
            guard let top = ys.min(), let bottom = ys.max(), bottom > 0.46 else { continue }
            let height = bottom - top
            guard height > 0.05 else { continue }
            let xs = pts.values.filter { $0.confidence >= 0.3 }.map { Double($0.location.x) }
            let heads = [VNHumanBodyPoseObservation.JointName.nose, .leftEye, .rightEye, .leftEar, .rightEar].compactMap { y($0) }
            let wrists = [VNHumanBodyPoseObservation.JointName.leftWrist, .rightWrist].compactMap { y($0) }
            var up = false
            if let head = heads.min(), let w = wrists.min() { up = head - w > 0.05 * height }
            let ax = [x(.leftAnkle), x(.rightAnkle)].compactMap { $0 }, ay = [y(.leftAnkle), y(.rightAnkle)].compactMap { $0 }
            let fx = ax.isEmpty ? .nan : ax.reduce(0, +) / Double(ax.count)
            let fy = ay.isEmpty ? .nan : ay.reduce(0, +) / Double(ay.count)
            let wr: [(Double, Double)?] = [VNHumanBodyPoseObservation.JointName.leftWrist, .rightWrist].map { k in
                if let a = x(k), let b = y(k) { return (a, b) } else { return nil } }
            let shape = ServeScan.bodyShape(x, y, height: height, aspect: aspect)
            if best == nil || height > best!.h { best = Frame(t: t, h: height, footX: fx, footY: fy, up: up, wrists: wr, midX: ((xs.min() ?? 0) + (xs.max() ?? 0)) / 2, bottom: bottom, shape: shape) }
        }
        return best
    }

    /// 体の形（長さは体の高さに対する割合。x は横÷縦を掛けて高さにそろえる）
    static func bodyShape(_ x: (VNHumanBodyPoseObservation.JointName) -> Double?, _ y: (VNHumanBodyPoseObservation.JointName) -> Double?, height: Double, aspect: Double) -> [Double] {
        func r(_ v: Double) -> Double { return (v * 1000).rounded() / 1000 }
        func mean(_ a: [Double]) -> Double { return a.reduce(0, +) / Double(a.count) }
        var o: [Double] = [-9, -9, -9, -9, -9, r(height), -9, -9]
        if let ax = x(.leftWrist), let ay = y(.leftWrist), let bx = x(.rightWrist), let by = y(.rightWrist) {
            let dx: Double = (ax - bx) * aspect, dy: Double = ay - by
            o[0] = r((dx * dx + dy * dy).squareRoot() / height)
        }
        if let a = x(.leftShoulder), let b = x(.rightShoulder) { o[1] = r(abs(a - b) * aspect / height); o[6] = r((b - a) * aspect / height) }
        if let a = x(.leftHip), let b = x(.rightHip) { o[7] = r((b - a) * aspect / height) }
        if let a = x(.leftAnkle), let b = x(.rightAnkle) { o[2] = r(abs(a - b) * aspect / height) }
        let hip: [Double] = [y(.leftHip), y(.rightHip)].compactMap { $0 }
        let sho: [Double] = [y(.leftShoulder), y(.rightShoulder)].compactMap { $0 }
        let ank: [Double] = [y(.leftAnkle), y(.rightAnkle)].compactMap { $0 }
        let wri: [Double] = [y(.leftWrist), y(.rightWrist)].compactMap { $0 }
        if let low = ank.max(), !hip.isEmpty, !sho.isEmpty {
            let torso: Double = max(low - mean(sho), height * 0.02)
            o[3] = r((low - mean(hip)) / torso)
            if let top = wri.min() { o[4] = r((mean(hip) - top) / torso) }
        }
        return o
    }

    static func serves(_ F: [Frame?], fps: Double, aspect: Double) -> [Double] {
        var out: [Double] = []
        var last = -9.0
        for (i, f) in F.enumerated() {
            guard let f = f, f.up else { continue }
            let t = f.t
            let isNew = t - last > 3
            last = t
            guard isNew else { continue }
            if ServeScan.still(F, i, fps: fps, aspect: aspect) { out.append(t) }
        }
        return out
    }

    /// 直前（2 秒前〜0.25 秒前）に足が止まっていたか
    static func still(_ F: [Frame?], _ i: Int, fps: Double, aspect: Double) -> Bool {
        let pre = F[max(0, i - Int(2 * fps))..<max(0, i - 2)].compactMap { $0 }.filter { !$0.footX.isNaN && !$0.footY.isNaN }
        guard pre.count >= 3 else { return false }
        let hs = pre.map { $0.h }.sorted(), hm = hs[hs.count / 2]
        let xs = pre.map { $0.footX }, ys = pre.map { $0.footY }
        // 足の x は画面の幅、y は高さに対する割合なので、x に横÷縦を掛けてそろえる
        // 足首は 1 コマだけ飛ぶことがあるので、両端の 1 割を除いた幅で見る（公開の試合で手前のサーブの見逃しが減る）
        func span(_ a: [Double]) -> Double { let b = a.sorted(), n = Double(b.count - 1); return b[Int((n * 0.9).rounded())] - b[Int((n * 0.1).rounded())] }
        let mv = max(span(xs) * aspect, span(ys)) / hm
        return mv < 0.2
    }

    static func armsUp(_ F: [Frame?], fps: Double, aspect: Double) -> [[Double]] {
        var out: [[Double]] = []
        for (i, f) in F.enumerated() {
            guard let f = f, f.up else { continue }
            if let l = out.last, f.t - l[1] < 0.6 { out[out.count - 1][1] = f.t; continue }
            var a: [Double] = [f.t, f.t, ServeScan.still(F, i, fps: fps, aspect: aspect) ? 1 : 0]
            // 上げ始めまでの 1 秒の足の位置（真ん中の値）。コートのどちら側からのサーブかを見る
            let pre = F[max(0, i - Int(fps))...i].compactMap { $0 }.filter { !$0.footX.isNaN && !$0.footY.isNaN }
            if !pre.isEmpty {
                let xs = pre.map { $0.footX }.sorted(), ys = pre.map { $0.footY }.sorted()
                a.append((xs[xs.count / 2] * 10000).rounded() / 10000)
                a.append((ys[ys.count / 2] * 10000).rounded() / 10000)
            }
            out.append(a)
        }
        return out
    }

    /// 4 コマ（0.5 秒）ごとの、体の真ん中の x と一番下の y の動き。x は横÷縦を掛けて高さにそろえる
    static func bodyMove(_ F: [Frame?], aspect: Double) -> [Double] {
        var out: [Double] = []
        var i = 0
        while i < F.count {
            if i + 4 < F.count, let f = F[i], let g = F[i + 4] {
                let dx = (f.midX - g.midX) * aspect, dy = f.bottom - g.bottom
                out.append(((dx * dx + dy * dy).squareRoot() / ((f.h + g.h) / 2) * 1000).rounded() / 1000)
            } else { out.append(-1) }
            i += 4
        }
        return out
    }

    static func bodySpots(_ F: [Frame?], aspect: Double) -> [[Double]] {
        var out: [[Double]] = []
        var i = 0
        while i < F.count {
            if let f = F[i] {
                let x: Double = (f.midX * aspect * 1000).rounded() / 1000
                let y: Double = (f.bottom * 1000).rounded() / 1000
                let h: Double = (f.h * 1000).rounded() / 1000
                out.append([x, y, h])
            } else { out.append([]) }
            i += 4
        }
        return out
    }

    /// 隣り合うコマで、左右の手首のうち大きく動いた方の動き（体の高さに対する割合）。x は横÷縦を掛けて高さにそろえる
    static func wristSpeed(_ F: [Frame?], aspect: Double) -> [Double] {
        var out = [Double](repeating: -1, count: F.count)
        guard F.count > 1 else { return out }
        for i in 1..<F.count {
            guard let f = F[i - 1], let g = F[i] else { continue }
            let h = (f.h + g.h) / 2
            var m = -1.0
            for k in 0..<2 {
                if let a = f.wrists[k], let b = g.wrists[k] {
                    let dx = (a.0 - b.0) * aspect, dy = a.1 - b.1
                    m = max(m, (dx * dx + dy * dy).squareRoot() / h)
                }
            }
            out[i] = (m * 1000).rounded() / 1000
        }
        return out
    }

    static func orientation(_ t: CGAffineTransform) -> CGImagePropertyOrientation {
        if t.b == 1 && t.c == -1 { return .right }
        if t.b == -1 && t.c == 1 { return .left }
        if t.a == -1 && t.d == -1 { return .down }
        return .up
    }
}
