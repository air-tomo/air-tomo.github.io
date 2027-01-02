import AVFoundation
import CoreImage
import Foundation
import Vision

/// 奥の選手のサーブ（手首が頭より上）を探す。低い位置から撮った動画で、相手のサーブに区間の始まりを合わせるのに使う（cut/detect.js startsAtFarServe）。
/// 奥の選手は小さく、960 px 幅に縮めるとつぶれて見えないので、元の画質（幅 1920 px まで）の奥のコート付近だけを切り出し、
///   1. 1 秒に 4 回、人の四角を探して奥のベースライン付近の人を選ぶ
///   2. 1 秒に 8 回、その人だけを大きく切り出して体の向きを見る
/// 時間がかかるので、渡された区間（windows）だけを見る。
final class FarServeScan {
    struct Frame { let t: Double; let up: Double; let footX: Double; let footY: Double; let h: Double }
    let fps: Double = 8
    var cancelled = false
    /// 見たコマの数と、奥の選手の体の向きが取れたコマの数
    var looked = 0, seen = 0
    /// 確かめる用: 1 コマごとの様子を書き出す（nil なら何もしない）
    var trace: ((String) -> Void)? = nil
    var crop: [Double] = [1.6, 0.5, 1.8, 320]
    /// ここまでの秒数で打ち切り、見つけた分だけを返す（解析が長くなりすぎないように）
    var maxSec = Double.infinity
    private let ctx = CIContext(options: [.cacheIntermediates: false])

    /// court: コートの 4 隅（手前左・手前右・奥右・奥左の x, y。画面に対する割合、上が 0）
    /// 返り値: [始まり, 終わり, コマ数, 直前の足の動き（体の高さ比、不明は -1）, 足の x（画面の高さ比）, 体の高さ（同）]
    func scan(url: URL, windows: [[Double]], court: [[Double]], progress: ((Double) -> Void)? = nil) throws -> [[Double]] {
        let asset = AVURLAsset(url: url)
        guard court.count == 4, let vt = asset.tracks(withMediaType: .video).first else { return [] }
        let sz = vt.naturalSize.applying(vt.preferredTransform)
        let W0 = abs(sz.width), H0 = abs(sz.height)
        guard W0 > H0, H0 > 0 else { return [] }      // 横向きの動画だけ
        let scale = min(1.0, 1920.0 / W0), W = Double((W0 * scale).rounded()), H = Double((H0 * scale).rounded())
        let xl = min(court[2][0], court[3][0]) * W, xr = max(court[2][0], court[3][0]) * W, w = xr - xl
        let fy = (court[2][1] + court[3][1]) / 2 * H, ph = 1.75 / 10.97 * w      // ph: 奥のベースラインに立つ人の高さ
        guard ph >= 30 else { return [] }             // 小さすぎて見分けられない
        let ax = max(0, xl - 0.3 * w), bx = min(W, xr + 0.3 * w), ah = (bx - ax) * 0.6
        let ay = max(0, fy - ah * 0.6), by = min(H, ay + ah)
        let area = CGRect(x: ax, y: ay, width: bx - ax, height: by - ay)
        let total = windows.reduce(0) { $0 + max(0, $1[1] - $1[0]) }
        final class Part { var out: [[Double]] = []; var looked = 0, seen = 0 }
        /// 1 つの区間を見る。ほかの区間の結果に左右されない
        func look(_ win: [Double]) throws -> Part {
            let part = Part()
            let reader = try AVAssetReader(asset: asset)
            reader.timeRange = CMTimeRange(start: CMTime(seconds: max(0, win[0]), preferredTimescale: 600), end: CMTime(seconds: win[1], preferredTimescale: 600))
            let o = AVAssetReaderTrackOutput(track: vt, outputSettings: [
                kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
                kCVPixelBufferWidthKey as String: Int(W), kCVPixelBufferHeightKey as String: Int(H)])
            o.alwaysCopiesSampleData = false
            reader.add(o)
            guard reader.startReading() else { return part }
            let flip = vt.preferredTransform.a < 0     // 180 度回して撮った動画
            var F: [Frame?] = [], next = max(0, win[0]), k = 0
            var box: CGRect? = nil, boxT = -9.0
            while let sb = o.copyNextSampleBuffer() {
                if cancelled { reader.cancelReading(); return part }
                let t = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sb))
                if t + 1e-6 < next { continue }
                next += 1 / fps
                while next <= t { F.append(nil); next += 1 / fps }
                guard let pb = CMSampleBufferGetImageBuffer(sb) else { F.append(nil); continue }
                part.looked += 1
                autoreleasepool {
                    var im = CIImage(cvPixelBuffer: pb)
                    if flip { im = im.oriented(.down) }
                    if k % 2 == 0, let b = person(im, area, H: H, xl: xl, xr: xr, fy: fy, ph: ph, last: t - boxT <= 1.5 ? box : nil) { box = b; boxT = t }
                    k += 1
                    if let tr = trace, let b = box { tr(String(format: "%.2f 枠 %.0f,%.0f %.0fx%.0f 古さ %.2f", t, b.minX, b.minY, b.width, b.height, t - boxT)) }
                    if let b = box, t - boxT <= 1.5, let f = pose(im, b, H: H, ph: ph, t: t) { part.seen += 1; F.append(f) } else { F.append(nil) }
                }
            }
            part.out = FarServeScan.arms(F, fps: fps, H: H)
            if trace != nil { for u in [0.05, 0.1] { trace?("  しきい値 \(u): " + FarServeScan.arms(F, fps: fps, H: H, minUp: u).map { String(format: "%.2f/%.0f/%.2f", $0[0], $0[2], $0[3]) }.joined(separator: " ")) } }
            return part
        }
        // 区間どうしは別々に見られるので、2 つずつ同時に進める（動画を読む・切り出す・体の向きを見るが重なって、待ち時間が減る）。
        // 並びは区間の順のまま。様子を書き出すときは 1 つずつ
        let wins = windows.filter { $0.count == 2 && $0[1] > $0[0] }
        var parts = [Part?](repeating: nil, count: wins.count), failed: Error? = nil, next = 0, done = 0.0
        let lock = NSLock(), began = Date()
        DispatchQueue.concurrentPerform(iterations: trace == nil ? 2 : 1) { _ in
            while true {
                lock.lock()
                let k = next
                next += 1
                let stop = k >= wins.count || failed != nil || cancelled || Date().timeIntervalSince(began) > maxSec
                lock.unlock()
                if stop { return }
                do {
                    let p = try autoreleasepool { try look(wins[k]) }
                    lock.lock()
                    parts[k] = p
                    done += wins[k][1] - wins[k][0]
                    let r = total > 0 ? min(1, done / total) : 1
                    lock.unlock()
                    progress?(r)
                } catch { lock.lock(); failed = error; lock.unlock() }
            }
        }
        if let e = failed { throw e }
        if cancelled { return [] }
        for p in parts { looked += p?.looked ?? 0; seen += p?.seen ?? 0 }
        return parts.flatMap { $0?.out ?? [] }
    }

    private func cut(_ im: CIImage, _ r: CGRect, H: Double, to width: Double) -> CGImage? {
        // CIImage は下が 0
        let q = CGRect(x: r.minX, y: H - r.maxY, width: r.width, height: r.height), s = width / r.width
        let c = im.clampedToExtent().cropped(to: q).transformed(by: CGAffineTransform(translationX: -q.minX, y: -q.minY)).transformed(by: CGAffineTransform(scaleX: s, y: s))
        return ctx.createCGImage(c, from: CGRect(x: 0, y: 0, width: width.rounded(), height: (r.height * s).rounded()))
    }

    /// 奥のベースライン付近の人。足がコート側にある人、直前に見ていた人の近くを優先する
    private func person(_ im: CIImage, _ a: CGRect, H: Double, xl: Double, xr: Double, fy: Double, ph: Double, last: CGRect?) -> CGRect? {
        guard let g = cut(im, a, H: H, to: a.width) else { return nil }
        let req = VNDetectHumanRectanglesRequest()
        req.upperBodyOnly = false
        do { try VNImageRequestHandler(cgImage: g, options: [:]).perform([req]) } catch { return nil }
        var best: CGRect? = nil, bs = Double.infinity
        for o in req.results ?? [] where o.confidence >= 0.25 {
            let b = o.boundingBox
            let r = CGRect(x: a.minX + b.minX * a.width, y: a.minY + (1 - b.maxY) * a.height, width: b.width * a.width, height: b.height * a.height)
            let h = Double(r.height), foot = Double(r.maxY), x = Double(r.midX), m = 0.2 * (xr - xl)
            guard abs(foot - fy) < 0.9 * ph, h > 0.55 * ph, h < 1.9 * ph, x > xl - m, x < xr + m else { continue }
            var s = -(foot - fy) / ph
            // 腕を上げると見失いやすい。離れた別の人には移らず、直前の枠をしばらく使う（呼ぶ側で 1.5 秒まで）
            if let l = last { let d = abs(x - Double(l.midX)) / ph; if d > 1 { continue }; s += d }
            if s < bs { bs = s; best = r }
        }
        return best
    }

    private func pose(_ im: CIImage, _ b: CGRect, H: Double, ph: Double, t: Double) -> Frame? {
        // 上げた腕が切れないように上を広めに取る。c = 幅・上の余白・高さ（体の高さ比）・拡大後の幅
        let h = Double(b.height), c = crop, w = max(Double(b.width) * 1.4, h * c[0])
        let r = CGRect(x: Double(b.midX) - w / 2, y: Double(b.minY) - c[1] * h, width: w, height: c[2] * h)
        guard let g = cut(im, r, H: H, to: c[3]) else { return nil }
        let req = VNDetectHumanBodyPoseRequest()
        do { try VNImageRequestHandler(cgImage: g, options: [:]).perform([req]) } catch { return nil }
        var best: Frame? = nil, bh = 0.0
        for o in req.results ?? [] {
            guard let pts = try? o.recognizedPoints(.all) else { continue }
            func p(_ k: VNHumanBodyPoseObservation.JointName) -> CGPoint? {
                guard let q = pts[k], q.confidence >= 0.15 else { return nil }
                return CGPoint(x: Double(r.minX) + Double(q.location.x) * w, y: Double(r.minY) + (1 - Double(q.location.y)) * Double(r.height))
            }
            let all = VNHumanBodyPoseObservation.JointName.self
            let heads = [all.nose, all.leftEye, all.rightEye, all.leftEar, all.rightEar, all.neck].compactMap { p($0) }.map { Double($0.y) }
            let wrists = [all.leftWrist, all.rightWrist].compactMap { p($0) }.map { Double($0.y) }
            let ys = pts.keys.compactMap { p($0) }.map { Double($0.y) }
            if let tr = trace {
                tr(String(format: "%.2f h%.0f ", t, h) + [all.nose, all.neck, all.leftWrist, all.rightWrist, all.leftElbow, all.rightElbow, all.leftAnkle, all.root].map { k in pts[k].map { String(format: "%.2f/%.2f", 1 - Double($0.location.y), $0.confidence) } ?? "-" }.joined(separator: " "))
            }
            guard let hd = heads.min(), let wr = wrists.min(), let top = ys.min(), let bot = ys.max(), bot - top > bh else { continue }
            bh = bot - top
            // 足の位置は人の枠の下で見る（足首の点は小さい人だと飛ぶ）
            best = Frame(t: t, up: (hd - wr) / ph, footX: Double(b.midX), footY: Double(b.maxY), h: h)
        }
        return best
    }

    static func arms(_ F: [Frame?], fps: Double, H: Double, minUp: Double = 0) -> [[Double]] {
        var out: [[Double]] = []
        for (i, f) in F.enumerated() {
            guard let f = f, f.up > minUp else { continue }
            if let l = out.last, f.t - l[1] < 0.9 { out[out.count - 1][1] = f.t; out[out.count - 1][2] += 1; continue }
            // 2 秒前〜0.25 秒前の足の動き
            let pre = F[max(0, i - Int(2 * fps))..<max(0, i - Int(0.25 * fps))].compactMap { $0 }.filter { !$0.footX.isNaN }
            var mv = -1.0
            if pre.count >= 6 {
                func span(_ a: [Double]) -> Double { let s = a.sorted(); return s[Int(Double(s.count - 1) * 0.9)] - s[Int(Double(s.count - 1) * 0.1)] }
                let hs = pre.map { $0.h }.sorted()
                mv = max(span(pre.map { $0.footX }), span(pre.map { $0.footY })) / max(1, hs[hs.count / 2])
            }
            out.append([f.t, f.t, 1, (mv * 100).rounded() / 100, f.footX.isNaN ? -1 : f.footX / H, f.h / H])
        }
        return out
    }
}
