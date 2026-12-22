import Foundation
import AVFoundation
import CoreML
import CoreVideo
import Accelerate

/// 端末でのボール追跡（cut/ball.js の track と同じ手順を Core ML で）。
/// 動画は AVAssetReader（端末のハードウェアデコーダ）で読み、ボール検出モデル（TrackNet と同じ重みの Ball.mlpackage）は
/// Core ML（Neural Engine があればそれ）で動かす。ブラウザ版（WebAssembly）は 1 フレームに数秒かかり、メモリも 1.5 GB を超えて
/// アプリが落ちたので、アプリではこちらを使う。
///
/// - 範囲 crop（1920x1080 換算）を 960x480 に縮めて入れる（コートとその上の空中）。
/// - ボールが見つかったら、次のフレームは予測位置の周りの 320x128 だけを見る（速い）。見失ったら全体を見る。
/// - 結果は [t, u, v]（u, v は元動画の 1920x1080 換算の画素、見つからなければ nil）。30fps の格子の時刻ごと。
///
/// UIKit や Capacitor を使わないので、Mac のコマンドラインでも同じコードを動かして確かめられる（tests/native/）。
public final class BallTracker {
    public struct Crop { public var x, y, w, h: Double
        public init(x: Double, y: Double, w: Double, h: Double) { self.x = x; self.y = y; self.w = w; self.h = h } }
    public struct Stats { public var frames = 0, roiRuns = 0, fullRuns = 0, found = 0
        public var decodeSec = 0.0, prepSec = 0.0, modelSec = 0.0, totalSec = 0.0 }
    public struct Point { public var t: Double; public var u: Double?; public var v: Double? }

    static let FPS = 30.0
    static let RW = 320, RH = 128, FW = 960, FH = 480

    let model: MLModel
    let roiIn: MLMultiArray, fullIn: MLMultiArray
    /// 見失っている間の全体探索の間隔（1 = 毎フレーム。2 以上なら見失って 3 フレーム後からは n フレームに 1 回）
    public var lostEvery = 1
    /// 球を探すのは every フレームに 1 回（2 なら 15fps。モデルの計算が半分。公開データでバウンドの F1 0.95 → 0.94、IN/OUT の一致 0.99 → 0.97）
    public var every = 1
    /// 同じ所に stillMin 回続けて出た塊（ボールかご・転がっているボール）を外す。0 で使わない（ball.js の stillMin と同じ）
    public var stillMin = 0
    private var still: [(x: Double, y: Double, n: Int, last: Int)] = []
    private var curI = 0
    public var cancelled = false

    public init(compiledModel url: URL, computeUnits: MLComputeUnits = .all) throws {
        let cfg = MLModelConfiguration()
        cfg.computeUnits = computeUnits
        model = try MLModel(contentsOf: url, configuration: cfg)
        roiIn = try MLMultiArray(shape: [1, 9, NSNumber(value: Self.RH), NSNumber(value: Self.RW)], dataType: .float32)
        fullIn = try MLMultiArray(shape: [1, 9, NSNumber(value: Self.FH), NSNumber(value: Self.FW)], dataType: .float32)
    }

    /// Ball.mlpackage をコンパイルして Application Support に置く（初回だけ数秒）。name を変えると作り直す
    public static func compiledModel(package: URL, name: String) throws -> URL {
        let fm = FileManager.default
        let dir = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let dest = dir.appendingPathComponent(name + ".mlmodelc")
        if fm.fileExists(atPath: dest.path) { return dest }
        let tmp = try MLModel.compileModel(at: package)
        try? fm.removeItem(at: dest)
        do { try fm.moveItem(at: tmp, to: dest) } catch { try fm.copyItem(at: tmp, to: dest) }
        return dest
    }

    // ---- 1 フレーム分の前処理（crop → 960x480 → B, G, R の 0-1 の平面） ----

    final class Planes {
        let data: UnsafeMutablePointer<Float>   // [3][FH][FW]
        init() { data = .allocate(capacity: 3 * BallTracker.FW * BallTracker.FH) }
        deinit { data.deallocate() }
    }
    private var scaled: UnsafeMutableRawPointer? = nil   // FW*FH*4（BGRA）
    private var plane8: UnsafeMutableRawPointer? = nil   // FW*FH*4（B, G, R, A の 8 bit 平面）

    private func prepare(_ pb: CVPixelBuffer, crop: Crop, into out: Planes) {
        let FW = Self.FW, FH = Self.FH
        if scaled == nil { scaled = .allocate(byteCount: FW * FH * 4, alignment: 64); plane8 = .allocate(byteCount: FW * FH * 4, alignment: 64) }
        CVPixelBufferLockBaseAddress(pb, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
        let W = CVPixelBufferGetWidth(pb), H = CVPixelBufferGetHeight(pb), rb = CVPixelBufferGetBytesPerRow(pb)
        guard let base = CVPixelBufferGetBaseAddress(pb) else { return }
        let sx = max(0, min(W - 1, Int((crop.x * Double(W) / 1920).rounded())))
        let sy = max(0, min(H - 1, Int((crop.y * Double(H) / 1080).rounded())))
        let sw = max(1, min(W - sx, Int((crop.w * Double(W) / 1920).rounded())))
        let sh = max(1, min(H - sy, Int((crop.h * Double(H) / 1080).rounded())))
        var src = vImage_Buffer(data: base.advanced(by: sy * rb + sx * 4), height: vImagePixelCount(sh), width: vImagePixelCount(sw), rowBytes: rb)
        var dst = vImage_Buffer(data: scaled, height: vImagePixelCount(FH), width: vImagePixelCount(FW), rowBytes: FW * 4)
        vImageScale_ARGB8888(&src, &dst, nil, vImage_Flags(kvImageNoFlags))
        let n = FW * FH
        func pl(_ k: Int) -> vImage_Buffer { vImage_Buffer(data: plane8!.advanced(by: k * n), height: vImagePixelCount(FH), width: vImagePixelCount(FW), rowBytes: FW) }
        var p0 = pl(0), p1 = pl(1), p2 = pl(2), p3 = pl(3)
        vImageConvert_ARGB8888toPlanar8(&dst, &p0, &p1, &p2, &p3, vImage_Flags(kvImageNoFlags))   // メモリ順 B, G, R, A
        for c in 0..<3 {
            var pc = pl(c)
            var f = vImage_Buffer(data: out.data.advanced(by: c * n), height: vImagePixelCount(FH), width: vImagePixelCount(FW), rowBytes: FW * 4)
            vImageConvert_Planar8toPlanarF(&pc, &f, 1.0, 0.0, vImage_Flags(kvImageNoFlags))
        }
    }

    // ---- 検出 ----

    /// 3 フレーム（新しい順）の (x0, y0, w, h) をモデルに入れ、ボールの中心（960x480 の画素）を返す
    private func detect(_ f: [Planes], x0: Int, y0: Int, w: Int, h: Int, pred: (Double, Double)?, stats: inout Stats) throws -> (Double, Double)? {
        let FW = Self.FW, FH = Self.FH
        let arr = (w == FW && h == FH) ? fullIn : roiIn
        let dst = arr.dataPointer.assumingMemoryBound(to: Float.self)
        let t0 = Date()
        for k in 0..<3 {
            for c in 0..<3 {
                let src = f[k].data.advanced(by: c * FW * FH)
                let d = dst.advanced(by: (k * 3 + c) * w * h)
                if w == FW { d.update(from: src.advanced(by: y0 * FW), count: w * h) }
                else { for y in 0..<h { d.advanced(by: y * w).update(from: src.advanced(by: (y0 + y) * FW + x0), count: w) } }
            }
        }
        let t1 = Date()
        let out = try model.prediction(from: MLDictionaryFeatureProvider(dictionary: ["frames": MLFeatureValue(multiArray: arr)]))
        stats.modelSec += Date().timeIntervalSince(t1); stats.prepSec += t1.timeIntervalSince(t0)
        if w == FW { stats.fullRuns += 1 } else { stats.roiRuns += 1 }
        guard let s = out.featureValue(for: "score")?.multiArrayValue else { return nil }
        let st = s.strides.map { $0.intValue }, sy = st[st.count - 2], sx = st[st.count - 1]
        var mask = [Bool](repeating: false, count: w * h)
        if s.dataType == .float32 {
            let p = s.dataPointer.assumingMemoryBound(to: Float.self)
            for y in 0..<h { for x in 0..<w where p[y * sy + x * sx] > 0 { mask[y * w + x] = true } }
        } else {   // Float16（符号ビットが 0 で 0 でなければ正）
            let p = s.dataPointer.assumingMemoryBound(to: UInt16.self)
            for y in 0..<h { for x in 0..<w { let b = p[y * sy + x * sx]; if b & 0x8000 == 0 && b != 0 { mask[y * w + x] = true } } }
        }
        // 塊の重心。予測位置があり塊が複数なら 40 画素以内で一番近い塊、なければ一番大きな塊（ball.js と同じ）
        var seen = [Bool](repeating: false, count: w * h)
        var blobs: [(n: Int, x: Double, y: Double)] = []
        var stack: [Int] = []
        for i in 0..<(w * h) where mask[i] && !seen[i] {
            stack.removeAll(keepingCapacity: true); stack.append(i); seen[i] = true
            var n = 0, sxs = 0, sys = 0
            while let j = stack.popLast() {
                let x = j % w, y = j / w; n += 1; sxs += x; sys += y
                for dy in -1...1 { for dx in -1...1 {
                    let xx = x + dx, yy = y + dy
                    if xx < 0 || yy < 0 || xx >= w || yy >= h { continue }
                    let k = yy * w + xx
                    if mask[k] && !seen[k] { seen[k] = true; stack.append(k) }
                } }
            }
            blobs.append((n, Double(sxs) / Double(n) + Double(x0), Double(sys) / Double(n) + Double(y0)))
        }
        if stillMin > 0 {
            for b in blobs {
                if let k = still.firstIndex(where: { abs($0.x - b.x) <= 4 && abs($0.y - b.y) <= 4 }) {
                    still[k].x = b.x; still[k].y = b.y; still[k].n += 1; still[k].last = curI
                } else { still.append((b.x, b.y, 1, curI)) }
            }
            still.removeAll { curI - $0.last > 60 }
            blobs.removeAll { b in still.contains { $0.n >= stillMin && abs($0.x - b.x) <= 4 && abs($0.y - b.y) <= 4 } }
        }
        if blobs.isEmpty { return nil }
        if let p = pred, blobs.count > 1 {
            var best: (Double, Double)? = nil, dn = 40.0
            for b in blobs { let d = hypot(b.x - p.0, b.y - p.1); if d <= dn { dn = d; best = (b.x, b.y) } }
            if let b = best { return b }
        }
        var big = blobs[0]
        for b in blobs where b.n > big.n { big = b }
        return (big.x, big.y)
    }

    // ---- 追跡 ----

    /// t0〜t1 秒のボール位置
    public func track(url: URL, t0: Double, t1: Double, crop: Crop, progress: ((Double) -> Void)? = nil) throws -> (points: [Point], stats: Stats) {
        let T = Date()
        var stats = Stats()
        let asset = AVURLAsset(url: url)
        guard let vt = asset.tracks(withMediaType: .video).first else { throw NSError(domain: "BallTracker", code: 1, userInfo: [NSLocalizedDescriptionKey: "動画のトラックがありません"]) }
        let reader = try AVAssetReader(asset: asset)
        let out = AVAssetReaderTrackOutput(track: vt, outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA])
        out.alwaysCopiesSampleData = false
        reader.add(out)
        let start = max(0, t0 - 0.2)
        reader.timeRange = CMTimeRange(start: CMTime(seconds: start, preferredTimescale: 600), end: CMTime(seconds: t1 + 0.5, preferredTimescale: 600))
        guard reader.startReading() else { throw reader.error ?? NSError(domain: "BallTracker", code: 2, userInfo: [NSLocalizedDescriptionKey: "動画を読めません"]) }
        defer { if reader.status == .reading { reader.cancelReading() } }

        let FW = Double(Self.FW), FH = Double(Self.FH), RW = Self.RW, RH = Self.RH
        let total = max(1.0, ((t1 - t0) * Self.FPS).rounded())
        var ring: [Planes] = [Planes(), Planes(), Planes()]   // 古い順
        var filled = 0
        var hist: [(i: Int, x: Double, y: Double)] = []
        var res: [Point] = []
        var n = 0, lost = 0
        still.removeAll()
        var nextGrid = t0
        var last: (t: Double, pb: CVPixelBuffer)? = nil

        func emit(_ pb: CVPixelBuffer, _ tg: Double) throws {
            let a = Date()
            let oldest = ring.removeFirst(); prepare(pb, crop: crop, into: oldest); ring.append(oldest)
            stats.prepSec += Date().timeIntervalSince(a)
            filled = min(3, filled + 1)
            if filled < 3 { n += 1; return }
            let i = n; n += 1
            if every > 1 && i % every != 0 { progress?(min(1, Double(n) / total)); return }   // この時刻は球を探さない（3 コマの並びは毎フレーム更新する）
            let f = [ring[2], ring[1], ring[0]]   // 新しい順
            curI = i
            var pos: (Double, Double)? = nil, pred: (Double, Double)? = nil
            let recent = hist.filter { i - $0.i <= 2 * max(1, every) }
            if let b = recent.last {
                let a = recent.count >= 2 ? recent[recent.count - 2] : nil
                let k = Double(i - b.i)
                let vx = a != nil ? (b.x - a!.x) / Double(max(1, b.i - a!.i)) : 0, vy = a != nil ? (b.y - a!.y) / Double(max(1, b.i - a!.i)) : 0
                let px = b.x + vx * k, py = b.y + vy * k; pred = (px, py)
                let x0 = Int(min(max(px - Double(RW) / 2, 0), FW - Double(RW)).rounded()), y0 = Int(min(max(py - Double(RH) / 2, 0), FH - Double(RH)).rounded())
                pos = try detect(f, x0: x0, y0: y0, w: RW, h: RH, pred: pred, stats: &stats)
            }
            if pos == nil {
                if lostEvery <= 1 || lost < 3 || lost % lostEvery == 0 {
                    pos = try detect(f, x0: 0, y0: 0, w: Self.FW, h: Self.FH, pred: pred, stats: &stats)
                }
            }
            if let p = pos { hist.append((i, p.0, p.1)); if hist.count > 8 { hist.removeFirst(hist.count - 8) }; lost = 0; stats.found += 1 } else { lost += 1 }
            let t = (tg * 1e4).rounded() / 1e4
            if let p = pos {
                res.append(Point(t: t, u: ((crop.x + p.0 * crop.w / FW) * 10).rounded() / 10, v: ((crop.y + p.1 * crop.h / FH) * 10).rounded() / 10))
            } else { res.append(Point(t: t, u: nil, v: nil)) }
            stats.frames += 1
            progress?(min(1, Double(n) / total))
        }

        // 30fps の格子の各時刻に、一番近いフレームを使う（ball.js の frames と同じ）
        func handle(_ pb: CVPixelBuffer, _ t: Double) throws {
            if let l = last {
                let mid = (l.t + t) / 2
                while nextGrid <= t1 + 1e-9 && nextGrid <= mid {
                    if abs(l.t - nextGrid) < 1 / Self.FPS { try emit(l.pb, nextGrid) }
                    nextGrid += 1 / Self.FPS
                }
            }
            last = (t, pb)
        }
        while !cancelled {
            var done = false
            try autoreleasepool {
                let a = Date()
                guard let sb = out.copyNextSampleBuffer() else { done = true; return }
                stats.decodeSec += Date().timeIntervalSince(a)
                guard let pb = CMSampleBufferGetImageBuffer(sb) else { return }
                let t = CMSampleBufferGetPresentationTimeStamp(sb).seconds
                try handle(pb, t)
                if nextGrid > t1 + 1e-9 { done = true }
            }
            if done { break }
        }
        if reader.status == .failed { throw reader.error ?? NSError(domain: "BallTracker", code: 3, userInfo: [NSLocalizedDescriptionKey: "動画の読み込みに失敗しました"]) }
        if let l = last, !cancelled {
            while nextGrid <= t1 + 1e-9 && abs(l.t - nextGrid) < 1 / Self.FPS { try emit(l.pb, nextGrid); nextGrid += 1 / Self.FPS }
        }
        stats.totalSec = Date().timeIntervalSince(T)
        return (res, stats)
    }
}

/// 指定した時刻のフレームを小さくして取り出す（ポイント判定 cut/play.js 用）。AVAssetImageGenerator は HDR の HEVC も読める。
/// 各時刻以降 after 秒以内で一番取り出しやすいフレーム（キーフレーム）。gray なら明るさ（0.299R+0.587G+0.114B）、でなければ RGBA
public final class FrameGrabber {
    let gen: AVAssetImageGenerator
    let w: Int, h: Int
    let ctx: CGContext?
    public init(url: URL, w: Int, h: Int, after: Double) {
        self.w = w; self.h = h
        gen = AVAssetImageGenerator(asset: AVURLAsset(url: url))
        gen.appliesPreferredTrackTransform = false   // WebCodecs と同じ（回転しない）
        gen.maximumSize = CGSize(width: w, height: h)
        gen.requestedTimeToleranceBefore = .zero
        gen.requestedTimeToleranceAfter = CMTime(seconds: after, preferredTimescale: 600)
        ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        ctx?.interpolationQuality = .medium
    }
    public func grab(_ t: Double, gray: Bool) -> (bytes: [UInt8], t: Double)? {
        var actual = CMTime.zero
        guard let g = ctx, let img = try? gen.copyCGImage(at: CMTime(seconds: t, preferredTimescale: 600), actualTime: &actual) else { return nil }
        g.clear(CGRect(x: 0, y: 0, width: w, height: h))
        g.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
        guard let p = g.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
        if !gray { return (Array(UnsafeBufferPointer(start: p, count: w * h * 4)), actual.seconds) }
        var out = [UInt8](repeating: 0, count: w * h)
        for j in 0..<(w * h) {
            let i = j * 4
            // 1 つの式にすると新しい Xcode が型を決めきれずに止まる
            let r: Double = 0.299 * Double(p[i])
            let gr: Double = 0.587 * Double(p[i + 1])
            let b: Double = 0.114 * Double(p[i + 2])
            let y: Double = (r + gr + b).rounded()
            out[j] = UInt8(min(255.0, y))
        }
        return (out, actual.seconds)
    }
}
