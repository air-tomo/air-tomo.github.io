// iPhone と同じ体の検出（VNDetectHumanBodyPoseRequest）で、手前の選手の関節を 1 秒 8 回書き出す。
//   pose <video>  → {"A":[...], "B":[...], "C":[...], "sec":処理秒}。1 コマ = COCO の順の 17 点 [x, y, 自信]（960×540 の座標）、見えなければ []
//   A: 画面全体だけ（今のアプリ。ServeScan.nearPlayer と同じ選び方）
//   B: 見失ったら、直前にいた所のまわりを拡大して探し直し、それでも無ければ画面の下 6 割を左右に分けて探す
//   C: いつも、直前にいた所のまわりを拡大したものを優先する
//   D: C と同じ考えで、画面全体を見るのは 1 秒に 1 回と見失った時だけ（1 コマの検出は 1 回で済む）
import Foundation
import AVFoundation
import Vision
import CoreImage

typealias J = VNHumanBodyPoseObservation.JointName
let coco: [J] = [.nose, .leftEye, .rightEye, .leftEar, .rightEar, .leftShoulder, .rightShoulder, .leftElbow, .rightElbow, .leftWrist, .rightWrist, .leftHip, .rightHip, .leftKnee, .rightKnee, .leftAnkle, .rightAnkle]
struct Person { var h: Double; var midX: Double; var bottom: Double; var k: [Double] }
let ctx = CIContext()

/// rect は CIImage の座標（左下が 0）。nil なら画面全体。2 辺の短い方が 512 px 以上になるように拡大する
func find(_ img: CIImage, _ rect: CGRect?) -> Person? {
    let full = img.extent
    let r = (rect ?? full).intersection(full).integral
    if r.width < 16 || r.height < 16 { return nil }
    var im = img.cropped(to: r).transformed(by: CGAffineTransform(translationX: -r.minX, y: -r.minY))
    if rect != nil {
        let s = max(1.0, 512.0 / min(r.width, r.height))
        im = im.transformed(by: CGAffineTransform(scaleX: s, y: s))
    }
    guard let cg = ctx.createCGImage(im, from: im.extent) else { return nil }
    let req = VNDetectHumanBodyPoseRequest()
    do { try VNImageRequestHandler(cgImage: cg, options: [:]).perform([req]) } catch { return nil }
    var best: Person? = nil
    for o in req.results ?? [] {
        guard let pts = try? o.recognizedPoints(.all) else { continue }
        func pos(_ p: VNRecognizedPoint) -> (Double, Double) {
            let x = Double(r.minX) + Double(p.location.x) * Double(r.width)
            let y = Double(r.minY) + Double(p.location.y) * Double(r.height)
            return (x / Double(full.width), 1 - y / Double(full.height))
        }
        let seen = pts.values.filter { $0.confidence >= 0.3 }.map { pos($0) }
        guard let top = seen.map({ $0.1 }).min(), let bottom = seen.map({ $0.1 }).max(), bottom > 0.46, bottom - top > 0.05 else { continue }
        let xs = seen.map { $0.0 }
        if let b = best, b.h >= bottom - top { continue }
        var k: [Double] = []
        for j in coco {
            if let p = pts[j] {
                let q = pos(p)
                k.append((q.0 * 9600).rounded() / 10); k.append((q.1 * 5400).rounded() / 10); k.append((Double(p.confidence) * 100).rounded() / 100)
            } else { k.append(0); k.append(0); k.append(0) }
        }
        best = Person(h: bottom - top, midX: ((xs.min() ?? 0) + (xs.max() ?? 0)) / 2, bottom: bottom, k: k)
    }
    return best
}

let args = CommandLine.arguments
guard args.count >= 2 else { print("usage: pose <video>"); exit(1) }
let t0 = Date()
let asset = AVURLAsset(url: URL(fileURLWithPath: args[1]))
guard let vt = asset.tracks(withMediaType: .video).first else { exit(1) }
let reader = try AVAssetReader(asset: asset)
let W = abs(vt.naturalSize.width), H = abs(vt.naturalSize.height), scale = min(1.0, 960.0 / max(W, 1))
let out = AVAssetReaderTrackOutput(track: vt, outputSettings: [
    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
    kCVPixelBufferWidthKey as String: Int(W * scale), kCVPixelBufferHeightKey as String: Int(H * scale)])
reader.add(out)
reader.startReading()
var A: [[Double]] = [], B: [[Double]] = [], C: [[Double]] = [], D: [[Double]] = []
var next = 0.0, last: Person? = nil, lastT = -9.0
var lastD: Person? = nil, lastDT = -9.0
while let sb = out.copyNextSampleBuffer() {
    let t = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sb))
    if t + 1e-6 < next { continue }
    next += 0.125
    while next <= t { A.append([]); B.append([]); C.append([]); D.append([]); next += 0.125 }
    guard let pb = CMSampleBufferGetImageBuffer(sb) else { A.append([]); B.append([]); C.append([]); D.append([]); continue }
    autoreleasepool {
        let img = CIImage(cvPixelBuffer: pb), w = Double(img.extent.width), h = Double(img.extent.height)
        let a = find(img, nil)
        var c: Person? = nil
        if let l = last, t - lastT < 2 {
            let s = max(l.h * h * 2, 120), cy = h - (l.bottom - l.h / 2) * h
            c = find(img, CGRect(x: l.midX * w - s / 2, y: cy - s / 2, width: s, height: s))
        }
        let b = a ?? c
        var d: Person? = nil
        if let l = lastD, t - lastDT < 2 {
            let s = max(l.h * h * 2, 120), cy = h - (l.bottom - l.h / 2) * h
            d = find(img, CGRect(x: l.midX * w - s / 2, y: cy - s / 2, width: s, height: s))
        }
        // 1 秒に 1 回は全体も見て、もっと手前（大きい）の人がいれば乗り換える
        if D.count % 8 == 0, let x = a, x.h > 1.25 * (d?.h ?? 0) { d = x }
        if d == nil { d = a }
        if let x = d { lastD = x; lastDT = t }
        D.append(d?.k ?? [])
        if let x = b { last = x; lastT = t }
        A.append(a?.k ?? []); B.append(b?.k ?? []); C.append((c ?? b)?.k ?? [])
    }
}
let o: [String: Any] = ["A": A, "B": B, "C": C, "D": D, "sec": Date().timeIntervalSince(t0)]
print(String(data: try JSONSerialization.data(withJSONObject: o), encoding: .utf8)!)
