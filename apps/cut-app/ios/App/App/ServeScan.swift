import Foundation
import AVFoundation
import Vision
import CoreVideo
import CoreImage

/// 低い位置から撮った動画で、手前の選手のサーブの時刻を探す（cut/detect.js withServes で区間を直す）。
/// 1 秒に 8 回、iPhone の体の向き検出（VNDetectHumanBodyPoseRequest）で手前の選手の手首と頭を見て、
///   ・手首が頭より上（体の高さの 5% 以上）
///   ・その 2 秒前〜0.25 秒前に足が止まっている（足の動きが体の高さの 15% 未満）
/// をサーブとする。3 秒以内に続いたものは 1 回にまとめる。
/// 公開の試合 1 本と自分たちの試合 4 本で、同じ決まり（別の姿勢推定モデル）がポイントの始まりの 41 本中 40 本を捉えた
final class ServeScan {
    struct Frame { let t: Double; let h: Double; let footX: Double; let footY: Double; let up: Bool; let wrists: [(Double, Double)?]; let midX: Double; let bottom: Double; let shape: [Double]; var joints: [Double] = [] }
    /// 1 コマで見つけた人（別々のコマを同時に見るので、コマごとに持つ）
    final class People { var list: [Double] = [] }
    var cancelled = false
    /// 見失ったコマを拡大して探し直すか（比べるときだけ切る）
    var rescue = true
    /// 1 コマごとの見つけ方（0 なし・1 画面全体・2 直前の選手の周り・3 人の枠を拡大・4 人の枠だけ）。確かめるときに見る
    var how: [Int] = []
    private let ctx = CIContext(options: [.useSoftwareRenderer: false])
    let fps: Double = 8
    /// 体の向きを何枚おきに見るか。2 なら 1 秒に 4 回だけ見て、間のコマは前後の真ん中で埋める（fill）。
    /// パソコンの体の検出で間引いて試した結果: テスト専用 30 本（228 ポイント・5 回の平均）で正しく切れた数は 221.4 → 220.8、
    /// 丸ごと見逃しは 5.4 → 6.0。ほかのテスト 179 ポイントは 172 → 174
    var every = 2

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

    /// 1 コマごとの手前の選手の体の形 [両手の間, 肩の幅, 足の幅, 腰の低さ, 手の高さ, 体の高さ]（-9 は不明）。cut/detect.js rallyExtra が使う
    var body: [[Double]] = []

    /// 1 コマごとの手前の選手の骨格 17 点（鼻・目・耳・肩・ひじ・手首・腰・ひざ・足首。左右の順）を [x, y, x, y, …] で。
    /// x は横÷縦を掛けて画面の高さに対する割合にそろえる。はっきり見えない点は -1、選手が見えないコマは空
    var joints: [[Double]] = []

    /// 0.5 秒ごとの、画面全体で見つけた人全員 [秒, 真ん中の x, 一番下の y, 体の高さ, 次の人の x, …]。x は横÷縦を掛けて高さにそろえる。
    /// 手前のコートに 2 人いるか（ダブルスか）を見るのに使う
    var people: [[Double]] = []

    /// 2 秒ごとの、人の枠 [秒, 真ん中の x, 一番下の y, 高さ, …]（people と同じ並び）。体の検出より小さい人に強い。
    /// boxes は画面全体、boxesZoom はネットのあたり（画面の真ん中の帯）を拡大して探したもの。testCrowd のときだけ取る（比べるため）
    var testCrowd = false
    var boxes: [[Double]] = [], boxesZoom: [[Double]] = []

    /// どこで時間がかかったか（秒）。read は動画を読む、poseWait / flyWait は体の検出・ボール探しの空きを待った時間、all は全体
    var prof: [String: Double] = [:]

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
        var next = 0.0, slot = 0
        flights = []
        how = []
        // 横向きの動画だけ（縦向きは使わない）。60 コマの動画も 1 秒 30 コマにそろえる
        let useFly = orient == .up || orient == .down
        var fly: OpaquePointer? = nil
        var flyNext = 0.0
        let aspect = Double(W / max(H, 1))
        // 「動画を読む」「球を探す」「体の向きを見る」を同時に進める。中身と順番は 1 コマずつ順にやるのと同じなので、結果は変わらない。
        // 画面全体の体の向きは前のコマに左右されないので数コマ同時に、直前の選手を使う探し直しは seq で時刻の順に行う
        let flyQ = DispatchQueue(label: "serve.fly", qos: .userInitiated), seq = DispatchQueue(label: "serve.seq", qos: .userInitiated)
        let poseQ = DispatchQueue(label: "serve.pose", qos: .userInitiated, attributes: .concurrent)
        let flyRoom = DispatchSemaphore(value: 8), poseRoom = DispatchSemaphore(value: 4)   // ためておくコマの上限（メモリを使いすぎない）
        final class First { var f: Frame? = nil; let all = People(); var box: [Double] = [], boxZoom: [Double] = []; let ready = DispatchSemaphore(value: 0) }
        func drain() { flyQ.sync {}; seq.sync {} }
        defer { drain(); fly_free(fly) }
        let began = CFAbsoluteTimeGetCurrent()
        var readSec = 0.0, poseWait = 0.0, flyWait = 0.0
        func timed(_ sum: inout Double, _ f: () -> Void) { let a = CFAbsoluteTimeGetCurrent(); f(); sum += CFAbsoluteTimeGetCurrent() - a }
        func read() -> CMSampleBuffer? { let a = CFAbsoluteTimeGetCurrent(); defer { readSec += CFAbsoluteTimeGetCurrent() - a }; return out.copyNextSampleBuffer() }
        while let sb = read() {
            if cancelled { reader.cancelReading(); return [] }
            let t = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sb))
            if useFly && t + 0.004 >= flyNext, let pb = CMSampleBufferGetImageBuffer(sb) {
                flyNext = max(flyNext + 1.0 / 30, t)
                timed(&flyWait) { flyRoom.wait() }
                flyQ.async {
                    CVPixelBufferLockBaseAddress(pb, .readOnly)
                    if fly == nil { fly = fly_new(Int32(CVPixelBufferGetWidthOfPlane(pb, 0)), Int32(CVPixelBufferGetHeightOfPlane(pb, 0))) }
                    if let y = CVPixelBufferGetBaseAddressOfPlane(pb, 0) {
                        fly_push(fly, y.assumingMemoryBound(to: UInt8.self), Int32(CVPixelBufferGetBytesPerRowOfPlane(pb, 0)), t)
                    }
                    CVPixelBufferUnlockBaseAddress(pb, .readOnly)
                    flyRoom.signal()
                }
            }
            if t + 1e-6 < next { continue }
            next += 1 / fps
            var skipped = 0
            while next <= t { skipped += 1; next += 1 / fps }
            let at = slot + skipped   // このコマの番号
            slot = at + 1
            guard at % max(1, every) == 0, let pb = CMSampleBufferGetImageBuffer(sb) else { skipped += 1; seq.async { for _ in 0..<skipped { frames.append(nil); self.how.append(0) } }; continue }
            timed(&poseWait) { poseRoom.wait() }
            let first = First()
            poseQ.async {
                autoreleasepool { first.f = self.cancelled ? nil : ServeScan.nearPlayer(VNImageRequestHandler(cvPixelBuffer: pb, orientation: orient, options: [:]), in: CGRect(x: 0, y: 0, width: 1, height: 1), t: t, aspect: aspect, near: nil, all: at % 4 == 0 ? first.all : nil) }
                if self.testCrowd && at % 16 == 0 && !self.cancelled {
                    autoreleasepool {
                        let im = CIImage(cvPixelBuffer: pb).oriented(orient)
                        first.box = ServeScan.humanBoxes(VNImageRequestHandler(ciImage: im, options: [:]), in: CGRect(x: 0, y: 0, width: 1, height: 1), aspect: aspect)
                        for x in [0.1, 0.45] {
                            if let (h, r) = self.zoom(im, CGRect(x: x, y: 0.3, width: 0.45, height: 0.45)) { first.boxZoom += ServeScan.humanBoxes(h, in: r, aspect: aspect) }
                        }
                    }
                }
                first.ready.signal()
            }
            seq.async {
                first.ready.wait()
                for _ in 0..<skipped { frames.append(nil); self.how.append(0) }
                if !self.cancelled {
                    if self.testCrowd && at % 16 == 0 {
                        self.boxes.append([(t * 100).rounded() / 100] + first.box); self.boxesZoom.append([(t * 100).rounded() / 100] + first.boxZoom)
                    }
                    if !first.all.list.isEmpty { self.people.append([(t * 100).rounded() / 100] + first.all.list) }
                    frames.append(autoreleasepool { self.find(pb, first: first.f, orient: orient, t: t, aspect: aspect, last: frames.suffix(12).reversed().compactMap { $0 }.first) })
                    if dur > 0 && at % 40 == 0 { progress?(min(1, t / dur)) }
                }
                poseRoom.signal()
            }
        }
        drain()
        if cancelled { return [] }
        prof = ["read": readSec, "poseWait": poseWait, "flyWait": flyWait, "all": CFAbsoluteTimeGetCurrent() - began]
        if let f = fly { flights = ServeScan.collect(f, flip: orient == .down) }
        if every == 2 { ServeScan.fill(&frames, fps: fps, aspect: aspect) }
        arms = ServeScan.armsUp(frames, fps: fps, aspect: Double(W / max(H, 1)))
        wristSpeed = ServeScan.wristSpeed(frames, aspect: Double(W / max(H, 1)))
        move = ServeScan.bodyMove(frames, aspect: Double(W / max(H, 1)))
        body = frames.map { $0?.shape ?? [-9, -9, -9, -9, -9, -9] }
        joints = frames.map { $0?.joints ?? [] }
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

    /// 手前の選手を探す。画面全体で見て、いなければ（または直前の選手から急に離れた小さい人しかいなければ）拡大して探し直す。
    /// 公開の試合 4 本で、手前の選手が見えるコマは 58〜84% → 86〜99%（パソコンの姿勢推定では 94〜100%。金網ごしの 1 本は 17% → 37%、パソコン 48%）
    private func find(_ pb: CVPixelBuffer, first f: Frame?, orient: CGImagePropertyOrientation, t: Double, aspect: Double, last: Frame?) -> Frame? {
        // l は直前（1.5 秒以内）の選手。f がそこから体 1 つ半より離れていて、しかも小さければ別の人とみる
        let l = last.flatMap { t - $0.t <= 1.5 ? $0 : nil }
        func gone(_ f: Frame, _ l: Frame) -> Bool { return abs(f.midX - l.midX) * aspect > 1.5 * l.h && f.h < 0.75 * l.h }
        if let f = f, l == nil || !gone(f, l!) { how.append(1); return f }
        if !rescue { how.append(f == nil ? 0 : 1); return f }
        let im = CIImage(cvPixelBuffer: pb).oriented(orient)
        // 1. 直前の選手の周り
        if let l = l {
            let w = 3.2 * l.h / aspect, top = l.bottom - 1.7 * l.h, bot = l.bottom + 0.5 * l.h
            if let (h, r) = zoom(im, CGRect(x: l.midX - w / 2, y: 1 - bot, width: w, height: bot - top)), let g = ServeScan.nearPlayer(h, in: r, t: t, aspect: aspect, near: l) { how.append(2); return g }
        }
        if let f = f { how.append(1); return f }
        // 2. 人の枠を探して拡大。1.5 秒以上だれも見えていない間（コートチェンジなど）は 0.5 秒に 1 回だけ。見つかれば次のコマからは 1 で追える
        if l == nil && how.count % 4 != 0 { how.append(0); return nil }
        let req = VNDetectHumanRectanglesRequest()
        req.upperBodyOnly = false
        do { try VNImageRequestHandler(ciImage: im, options: [:]).perform([req]) } catch { how.append(0); return nil }
        var box: CGRect? = nil
        for o in req.results ?? [] where o.confidence >= 0.4 {
            let q = o.boundingBox, foot = 1 - Double(q.minY), tall = Double(q.height)
            guard tall > 0.055, foot > 0.46 || tall > 0.22 else { continue }
            if box == nil || q.height > box!.height { box = q }
        }
        guard let b = box else { how.append(0); return nil }
        let bh = Double(b.height), w = max(1.6 * bh / aspect, Double(b.width) * 1.6)
        if let (h, r) = zoom(im, CGRect(x: Double(b.midX) - w / 2, y: Double(b.minY) - 0.2 * bh, width: w, height: 1.7 * bh)), let g = ServeScan.nearPlayer(h, in: r, t: t, aspect: aspect, near: nil) { how.append(3); return g }
        // 3. 姿勢が取れなければ、位置と大きさだけ。枠は頭のてっぺんから靴底までなので、鼻〜足首の点に合わせて縮める
        how.append(4)
        let hh = 0.9 * bh
        return Frame(t: t, h: hh, footX: .nan, footY: .nan, up: false, wrists: [nil, nil], midX: Double(b.midX), bottom: 1 - Double(b.minY) - 0.04 * bh, shape: [-9, -9, -9, -9, -9, (hh * 1000).rounded() / 1000])
    }

    private static func humanBoxes(_ h: VNImageRequestHandler, in r: CGRect, aspect: Double) -> [Double] {
        let req = VNDetectHumanRectanglesRequest()
        req.upperBodyOnly = false
        do { try h.perform([req]) } catch { return [] }
        return (req.results ?? []).filter { $0.confidence >= 0.4 }.flatMap { o -> [Double] in
            let b = o.boundingBox
            return [Double(r.minX + b.midX * r.width) * aspect, 1 - Double(r.minY + b.minY * r.height), Double(b.height * r.height)].map { ($0 * 1000).rounded() / 1000 }
        }
    }

    /// 画面の一部（Vision の座標: 下が 0・上が 1）を切り出して拡大する。返すのは画像と、実際に切り出した範囲
    private func zoom(_ im: CIImage, _ want: CGRect) -> (VNImageRequestHandler, CGRect)? {
        let r = want.intersection(CGRect(x: 0, y: 0, width: 1, height: 1)), e = im.extent
        guard !r.isNull, r.width > 0.01, r.height > 0.01 else { return nil }
        let q = CGRect(x: e.minX + r.minX * e.width, y: e.minY + r.minY * e.height, width: r.width * e.width, height: r.height * e.height).integral
        let k = min(4, max(1, 448 / max(q.width, q.height)))
        let c = im.cropped(to: q).transformed(by: CGAffineTransform(translationX: -q.minX, y: -q.minY)).transformed(by: CGAffineTransform(scaleX: k, y: k))
        guard let g = ctx.createCGImage(c, from: CGRect(x: 0, y: 0, width: (q.width * k).rounded(.down), height: (q.height * k).rounded(.down))) else { return nil }
        return (VNImageRequestHandler(cgImage: g, options: [:]), CGRect(x: (q.minX - e.minX) / e.width, y: (q.minY - e.minY) / e.height, width: q.width / e.width, height: q.height / e.height))
    }

    /// 画面下側（足が画面の 46% より下）にいる一番大きい人の、手首・頭・足。
    /// 1.5 m より低いカメラでは、手前の選手の足が 46% より上に来ることがある（足元が金網やネットで隠れたときも）。背が画面の 2 割を超える人は奥の選手ではないので、足の位置によらず入れる
    /// r は h の画像が画面のどこか（Vision の座標）。near があれば、その選手の近くにいる同じくらいの大きさの人だけ
    static func nearPlayer(_ h: VNImageRequestHandler, in r: CGRect, t: Double, aspect: Double, near: Frame?, all: People? = nil) -> Frame? {
        let req = VNDetectHumanBodyPoseRequest()
        do { try h.perform([req]) } catch { return nil }
        var best: Frame? = nil
        for o in req.results ?? [] {
            guard let pts = try? o.recognizedPoints(.all) else { continue }
            // Vision の座標は下が 0・上が 1。画面の座標（上が 0）に直す
            func y(_ k: VNHumanBodyPoseObservation.JointName) -> Double? {
                guard let p = pts[k], p.confidence >= 0.3 else { return nil }
                return 1 - Double(r.minY + p.location.y * r.height)
            }
            func x(_ k: VNHumanBodyPoseObservation.JointName) -> Double? {
                guard let p = pts[k], p.confidence >= 0.3 else { return nil }
                return Double(r.minX + p.location.x * r.width)
            }
            let ys = pts.values.filter { $0.confidence >= 0.3 }.map { 1 - Double(r.minY + $0.location.y * r.height) }
            if let all = all, let u = ys.min(), let b = ys.max(), b - u > 0.05 {
                let px = pts.values.filter { $0.confidence >= 0.3 }.map { Double(r.minX + $0.location.x * r.width) }
                all.list += [((px.min() ?? 0) + (px.max() ?? 0)) / 2 * aspect, b, b - u].map { ($0 * 1000).rounded() / 1000 }
            }
            guard let top = ys.min(), let bottom = ys.max(), bottom > 0.46 || bottom - top > 0.2 else { continue }
            let height = bottom - top
            guard height > 0.05 else { continue }
            let xs = pts.values.filter { $0.confidence >= 0.3 }.map { Double(r.minX + $0.location.x * r.width) }
            if let l = near, let a = xs.min(), let b = xs.max(), abs((a + b) / 2 - l.midX) * aspect > 1.5 * l.h || height < 0.5 * l.h || height > 2 * l.h { continue }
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
            if best == nil || height > best!.h { best = Frame(t: t, h: height, footX: fx, footY: fy, up: up, wrists: wr, midX: ((xs.min() ?? 0) + (xs.max() ?? 0)) / 2, bottom: bottom, shape: shape, joints: ServeScan.skeleton.flatMap { k -> [Double] in
                guard let a = x(k), let b = y(k) else { return [-1, -1] }
                return [(a * aspect * 10000).rounded() / 10000, (b * 10000).rounded() / 10000]
            }) }
        }
        return best
    }

    /// 見ていない奇数番目のコマを、前後のコマの真ん中で埋める。どちらかに骨格が無ければ空のまま
    static func fill(_ F: inout [Frame?], fps: Double, aspect: Double) {
        guard F.count > 2 else { return }
        for i in stride(from: 1, to: F.count - 1, by: 2) {
            guard F[i] == nil, let a = F[i - 1], let b = F[i + 1], a.joints.count == 34, b.joints.count == 34 else { continue }
            var j = [Double](repeating: -1, count: 34)
            for k in 0..<17 where a.joints[2 * k + 1] > -0.99 && b.joints[2 * k + 1] > -0.99 && a.joints[2 * k] > -0.99 && b.joints[2 * k] > -0.99 {
                j[2 * k] = (a.joints[2 * k] + b.joints[2 * k]) / 2
                j[2 * k + 1] = (a.joints[2 * k + 1] + b.joints[2 * k + 1]) / 2
            }
            func at(_ n: VNHumanBodyPoseObservation.JointName) -> (Double, Double)? {
                guard let k = skeleton.firstIndex(of: n), j[2 * k + 1] > -0.99 else { return nil }
                return (j[2 * k] / aspect, j[2 * k + 1])
            }
            let h = (a.h + b.h) / 2
            let heads = [VNHumanBodyPoseObservation.JointName.nose, .leftEye, .rightEye, .leftEar, .rightEar].compactMap { at($0)?.1 }
            let hands: [(Double, Double)?] = [at(.leftWrist), at(.rightWrist)], feet = [at(.leftAnkle), at(.rightAnkle)].compactMap { $0 }
            var up = false
            if let head = heads.min(), let w = hands.compactMap({ $0?.1 }).min() { up = head - w > 0.05 * h }
            let n = Double(feet.count)
            j = j.map { ($0 * 10000).rounded() / 10000 }
            F[i] = Frame(t: (a.t + b.t) / 2, h: h, footX: feet.isEmpty ? .nan : feet.map { $0.0 }.reduce(0, +) / n, footY: feet.isEmpty ? .nan : feet.map { $0.1 }.reduce(0, +) / n,
                         up: up, wrists: hands, midX: (a.midX + b.midX) / 2, bottom: (a.bottom + b.bottom) / 2,
                         shape: bodyShape({ at($0)?.0 }, { at($0)?.1 }, height: h, aspect: aspect), joints: j)
        }
    }

    static let skeleton: [VNHumanBodyPoseObservation.JointName] = [.nose, .leftEye, .rightEye, .leftEar, .rightEar, .leftShoulder, .rightShoulder, .leftElbow, .rightElbow,
        .leftWrist, .rightWrist, .leftHip, .rightHip, .leftKnee, .rightKnee, .leftAnkle, .rightAnkle]

    /// 体の形（長さは体の高さに対する割合。x は横÷縦を掛けて高さにそろえる）
    static func bodyShape(_ x: (VNHumanBodyPoseObservation.JointName) -> Double?, _ y: (VNHumanBodyPoseObservation.JointName) -> Double?, height: Double, aspect: Double) -> [Double] {
        func r(_ v: Double) -> Double { return (v * 1000).rounded() / 1000 }
        func mean(_ a: [Double]) -> Double { return a.reduce(0, +) / Double(a.count) }
        var o: [Double] = [-9, -9, -9, -9, -9, r(height)]
        if let ax = x(.leftWrist), let ay = y(.leftWrist), let bx = x(.rightWrist), let by = y(.rightWrist) {
            let dx: Double = (ax - bx) * aspect, dy: Double = ay - by
            o[0] = r((dx * dx + dy * dy).squareRoot() / height)
        }
        if let a = x(.leftShoulder), let b = x(.rightShoulder) { o[1] = r(abs(a - b) * aspect / height) }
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
