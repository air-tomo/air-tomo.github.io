import Foundation
import AVFoundation
import CoreImage
import CoreGraphics
import CoreText

/// 球の軌道・落下点・IN/OUT を描いた動画を端末で作る（cut/overlay.js の drawFrame / render と同じ絵）。
/// ブラウザ（WebCodecs）では iPhone の動画（HDR の HEVC など）を読めず「Decoder failure」で止まったので、
/// アプリでは AVFoundation（端末のデコーダ・エンコーダ）で、選んだ区間をつないで絵を重ねて書き出す。
/// 座標は 1920x1080 換算（BallTracker と同じ）。UIKit を使わないので Mac でも動かして確かめられる（tests/native/）。
public final class OverlayRenderer {
    public struct Bounce { public var t, u, v, x, y: Double; public var call: String; public var ring: [CGPoint] }
    public struct Segment { public var t0, t1: Double; public var track: [(t: Double, u: Double, v: Double)]; public var bounces: [Bounce] }

    static let L = 23.77, HALF_D = 5.485, HALF_S = 4.115, NET_Y = 11.885
    static let lime = CGColor(red: 200 / 255, green: 241 / 255, blue: 53 / 255, alpha: 1)
    static let orange = CGColor(red: 1, green: 150 / 255, blue: 64 / 255, alpha: 1)

    public var cancelled = false
    private var session: AVAssetExportSession?

    public init() {}

    public func cancel() { cancelled = true; session?.cancelExport() }

    /// segs をつないで書き出す。戻り値は書き出した mp4
    public func render(url: URL, segs: [Segment], court: Bool, out: URL, progress: ((Double) -> Void)? = nil) throws -> (url: URL, duration: Double) {
        let asset = AVURLAsset(url: url)
        guard let vt = asset.tracks(withMediaType: .video).first else { throw err("動画のトラックがありません") }
        let at = asset.tracks(withMediaType: .audio).first
        let comp = AVMutableComposition()
        guard let cv = comp.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid) else { throw err("動画を作れません") }
        let ca = at != nil ? comp.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid) : nil
        var cursor = CMTime.zero
        var starts: [Double] = []
        let dur = asset.duration.seconds
        for s in segs {
            let a = max(0, s.t0), b = min(dur, s.t1)
            if b <= a { starts.append(cursor.seconds); continue }
            let r = CMTimeRange(start: CMTime(seconds: a, preferredTimescale: 600), end: CMTime(seconds: b, preferredTimescale: 600))
            try cv.insertTimeRange(r, of: vt, at: cursor)
            if let at = at, let ca = ca { try? ca.insertTimeRange(r, of: at, at: cursor) }
            starts.append(cursor.seconds)
            cursor = cursor + r.duration
        }
        cv.preferredTransform = vt.preferredTransform
        let total = cursor.seconds
        if total <= 0 { throw err("書き出す区間がありません") }

        let ns = vt.naturalSize.applying(vt.preferredTransform)
        let NW = abs(ns.width), NH = abs(ns.height)
        let OW = Double(Int(min(1920, NW)) & ~1), OH = Double(Int((NH * OW / NW / 2).rounded()) * 2)
        let k = OW / NW, s = OW / 1920
        let ciScale = CGAffineTransform(scaleX: k, y: k)

        let vc = AVMutableVideoComposition(asset: comp) { req in
            var src = req.sourceImage
            if abs(k - 1) > 1e-6 { src = src.transformed(by: ciScale) }
            let ct = req.compositionTime.seconds
            var i = 0
            while i + 1 < starts.count && ct >= starts[i + 1] - 1e-4 { i += 1 }
            let seg = segs[i], t = seg.t0 + (ct - starts[i])
            if let ov = OverlayRenderer.overlay(t: t, seg: seg, court: court, s: s, W: Int(OW), H: Int(OH)) {
                req.finish(with: ov.composited(over: src).cropped(to: CGRect(x: 0, y: 0, width: OW, height: OH)), context: nil)
            } else {
                req.finish(with: src.cropped(to: CGRect(x: 0, y: 0, width: OW, height: OH)), context: nil)
            }
        }
        vc.renderSize = CGSize(width: OW, height: OH)
        vc.frameDuration = CMTime(value: 1, timescale: 30)
        // HDR（HLG / Dolby Vision）の動画も、どこでも再生できる普通の色（SDR）で書き出す
        vc.colorPrimaries = AVVideoColorPrimaries_ITU_R_709_2
        vc.colorTransferFunction = AVVideoTransferFunction_ITU_R_709_2
        vc.colorYCbCrMatrix = AVVideoYCbCrMatrix_ITU_R_709_2

        try? FileManager.default.removeItem(at: out)
        // HEVC（H.264 の約半分の大きさ。H.264 の 1080p だと 1 分 100 MB を超え、保存・共有が重い）。使えなければ H.264
        let ok = AVAssetExportSession.exportPresets(compatibleWith: comp)
        let hevc = OW >= 1920 ? AVAssetExportPresetHEVC1920x1080 : AVAssetExportPresetHEVCHighestQuality
        let preset = ok.contains(hevc) ? hevc : (OW >= 1920 ? AVAssetExportPreset1920x1080 : AVAssetExportPresetHighestQuality)
        guard let ex = AVAssetExportSession(asset: comp, presetName: preset) else { throw err("書き出しを始められません") }
        ex.outputURL = out
        ex.outputFileType = .mp4
        ex.videoComposition = vc
        ex.shouldOptimizeForNetworkUse = true
        session = ex
        let done = DispatchSemaphore(value: 0)
        ex.exportAsynchronously { done.signal() }
        while done.wait(timeout: .now() + 0.25) == .timedOut {
            if cancelled { ex.cancelExport() }
            progress?(Double(ex.progress))
        }
        session = nil
        if cancelled || ex.status == .cancelled { throw err("cancelled") }
        guard ex.status == .completed else { throw ex.error ?? err("書き出しに失敗しました") }
        progress?(1)
        return (out, total)
    }

    private func err(_ m: String) -> NSError { NSError(domain: "OverlayRenderer", code: 1, userInfo: [NSLocalizedDescriptionKey: m]) }

    // ---- 1 フレームの絵（overlay.js の drawFrame と同じ） ----

    static func overlay(t: Double, seg: Segment, court: Bool, s: Double, W: Int, H: Int) -> CIImage? {
        guard let cs = CGColorSpace(name: CGColorSpace.sRGB),
              let g = CGContext(data: nil, width: W, height: H, bitsPerComponent: 8, bytesPerRow: 0, space: cs,
                                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        g.translateBy(x: 0, y: CGFloat(H)); g.scaleBy(x: 1, y: -1)   // 上が y=0（canvas と同じ）
        let S = CGFloat(s)
        func P(_ u: Double, _ v: Double) -> CGPoint { CGPoint(x: u * s, y: v * s) }
        g.setLineCap(.round)
        // 球の軌道（直前 0.6 秒）
        let tr = seg.track.filter { $0.t > t - 0.6 && $0.t <= t + 1e-3 }
        if tr.count > 1 {
            for j in 1..<tr.count {
                let a = tr[j - 1], b = tr[j]
                if b.t - a.t > 0.15 || hypot(b.u - a.u, b.v - a.v) > 160 { continue }
                g.setStrokeColor(lime.copy(alpha: CGFloat(Double(j) / Double(tr.count)))!)
                g.setLineWidth(6 * S)
                g.move(to: P(a.u, a.v)); g.addLine(to: P(b.u, b.v)); g.strokePath()
            }
            let cur = tr[tr.count - 1], prv = tr[tr.count - 2]
            if t - cur.t < 0.1 && hypot(cur.u - prv.u, cur.v - prv.v) < 160 {
                g.setStrokeColor(lime); g.setLineWidth(4 * S)
                g.addEllipse(in: CGRect(x: cur.u * s - 11 * s, y: cur.v * s - 11 * s, width: 22 * s, height: 22 * s)); g.strokePath()
            }
        }
        if court {
            // バウンド: コート上の輪と IN / OUT（1.5 秒）
            for b in seg.bounces where b.t <= t && t < b.t + 1.5 {
                let col = b.call == "IN" ? lime : orange
                g.setStrokeColor(col); g.setLineWidth(5 * S)
                if let f = b.ring.first {
                    g.move(to: CGPoint(x: f.x * S, y: f.y * S))
                    for p in b.ring.dropFirst() { g.addLine(to: CGPoint(x: p.x * S, y: p.y * S)) }
                    g.strokePath()
                }
                text(g, b.call == "NET" ? "ネット" : b.call, at: P(b.u + 22, b.v - 30), size: 34 * S, weight: "W9", fill: col, right: false, stroke: CGColor(gray: 0, alpha: 0.85), sw: 6 * S)
            }
            // 右上: コートを上から見た図と、このラリーの落下点（IN は塗り、OUT は輪。いま落ちた所は大きく）
            let PW = 210 * s, PH = 400 * s, M = 20 * s, HEAD = 40 * s, x0 = Double(W) - PW - 24 * s, y0 = 24 * s
            func mc(_ x: Double, _ y: Double) -> CGPoint { CGPoint(x: x0 + M + (x + HALF_D) / (2 * HALF_D) * (PW - 2 * M), y: y0 + PH - M - y / L * (PH - HEAD - 2 * M)) }
            g.setFillColor(CGColor(red: 10 / 255, green: 13 / 255, blue: 11 / 255, alpha: 0.82))
            g.addPath(CGPath(roundedRect: CGRect(x: x0, y: y0, width: PW, height: PH), cornerWidth: 16 * S, cornerHeight: 16 * S, transform: nil)); g.fillPath()
            let c0 = mc(-HALF_D, L), c1 = mc(HALF_D, 0)
            g.setFillColor(CGColor(red: 46 / 255, green: 110 / 255, blue: 70 / 255, alpha: 0.55)); g.fill(CGRect(x: c0.x, y: c0.y, width: c1.x - c0.x, height: c1.y - c0.y))
            g.setStrokeColor(CGColor(red: 235 / 255, green: 240 / 255, blue: 235 / 255, alpha: 0.9)); g.setLineWidth(2 * S)
            let lines: [[Double]] = [[-HALF_D, 0, HALF_D, 0], [-HALF_D, L, HALF_D, L], [-HALF_D, 0, -HALF_D, L], [HALF_D, 0, HALF_D, L], [-HALF_S, 0, -HALF_S, L], [HALF_S, 0, HALF_S, L],
                                     [-HALF_S, 5.485, HALF_S, 5.485], [-HALF_S, 18.285, HALF_S, 18.285], [0, 5.485, 0, 18.285]]
            for l in lines { g.move(to: mc(l[0], l[1])); g.addLine(to: mc(l[2], l[3])); g.strokePath() }
            g.setLineWidth(3 * S); g.move(to: mc(-5.9, NET_Y)); g.addLine(to: mc(5.9, NET_Y)); g.strokePath()
            var nIn = 0, nOut = 0
            for b in seg.bounces where b.t <= t {
                if b.call == "IN" { nIn += 1 } else { nOut += 1 }
                let p = mc(max(-6, min(6, b.x)), max(-1.5, min(25, b.y)))
                let fresh = t - b.t < 1.5, rr = (fresh ? 10 : 6) * S
                let r = CGRect(x: p.x - rr, y: p.y - rr, width: 2 * rr, height: 2 * rr)
                if b.call == "IN" { g.setFillColor(lime); g.fillEllipse(in: r) } else { g.setStrokeColor(orange); g.setLineWidth(3 * S); g.strokeEllipse(in: r) }
                if fresh { g.setStrokeColor(CGColor(gray: 1, alpha: 1)); g.setLineWidth(2 * S); g.strokeEllipse(in: r.insetBy(dx: -4 * S, dy: -4 * S)) }
            }
            text(g, "IN \(nIn)", at: CGPoint(x: x0 + 16 * s, y: y0 + 30 * s), size: 24 * S, weight: "W9", fill: lime, right: false, stroke: CGColor(gray: 0, alpha: 0), sw: 0)
            text(g, "OUT \(nOut)", at: CGPoint(x: x0 + PW - 16 * s, y: y0 + 30 * s), size: 24 * S, weight: "W9", fill: orange, right: true, stroke: CGColor(gray: 0, alpha: 0), sw: 0)
        }
        // 右下: アプリ名（右上はコートの図）
        text(g, "TENNIS REPLAY", at: CGPoint(x: Double(W) - 24 * s, y: Double(H) - 24 * s), size: 22 * S, weight: "W8", fill: CGColor(gray: 1, alpha: 1), right: true, stroke: CGColor(gray: 0, alpha: 0.6), sw: 4 * S)
        guard let img = g.makeImage() else { return nil }
        return CIImage(cgImage: img)
    }

    /// 縁取り文字（at はベースラインの左端、right なら右端）
    static func text(_ g: CGContext, _ s: String, at p: CGPoint, size: CGFloat, weight: String, fill: CGColor, right: Bool, stroke: CGColor, sw: CGFloat) {
        let font = CTFontCreateWithName(("HiraginoSans-" + weight) as CFString, size, nil)
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: s, attributes: [
            NSAttributedString.Key(kCTFontAttributeName as String): font,
            NSAttributedString.Key(kCTForegroundColorFromContextAttributeName as String): true]))
        let w = CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
        g.saveGState()
        g.textMatrix = CGAffineTransform(scaleX: 1, y: -1)   // 上下を反転した座標系で文字が逆さにならないように
        let x = right ? p.x - w : p.x
        g.setLineJoin(.round)
        g.setStrokeColor(stroke); g.setLineWidth(sw); g.setTextDrawingMode(.stroke)
        g.textPosition = CGPoint(x: x, y: p.y); CTLineDraw(line, g)
        g.setFillColor(fill); g.setTextDrawingMode(.fill)
        g.textPosition = CGPoint(x: x, y: p.y); CTLineDraw(line, g)
        g.restoreGState()
    }
}
