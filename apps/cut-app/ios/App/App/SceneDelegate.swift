import UIKit
import Capacitor
import Photos
import PhotosUI
import UniformTypeIdentifiers

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = AppBridgeViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

/// アプリ専用のプラグインを登録する
class AppBridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(VideoPickerPlugin())
        bridge?.registerPluginInstance(BallTrackPlugin())
    }
}

/// 写真ライブラリから動画を「変換せずに」受け取る。
/// ブラウザの選択画面は HEVC をブラウザ用の形式に変換するため長い試合だと数分かかるが、
/// PHPicker の .current 指定なら元のファイルがそのまま来る（iPhone 内にあればほぼ一瞬。iCloud のみの動画はダウンロードの時間だけ）。
@objc(VideoPickerPlugin)
public class VideoPickerPlugin: CAPPlugin, CAPBridgedPlugin, PHPickerViewControllerDelegate {
    public let identifier = "VideoPickerPlugin"
    public let jsName = "VideoPicker"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "pick", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveVideo", returnType: CAPPluginReturnPromise)
    ]
    private var pending: CAPPluginCall?

    /// 作った動画を写真アプリに足す（足すだけの許可。写真の中身は見ない）
    @objc func saveVideo(_ call: CAPPluginCall) {
        guard let path = call.getString("path") else { call.reject("path がありません"); return }
        let url = path.hasPrefix("file:") ? (URL(string: path) ?? URL(fileURLWithPath: path)) : URL(fileURLWithPath: path)
        PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
            guard status == .authorized || status == .limited else {
                call.reject("写真への保存が許可されていません。設定 → アプリ → Tennis Replay → 写真 で許可するか、「共有」から保存してください。")
                return
            }
            PHPhotoLibrary.shared().performChanges({
                PHAssetCreationRequest.forAsset().addResource(with: .video, fileURL: url, options: nil)
            }, completionHandler: { ok, error in
                if ok { call.resolve() } else { call.reject("写真に保存できませんでした: \(error?.localizedDescription ?? "")") }
            })
        }
    }

    @objc func pick(_ call: CAPPluginCall) {
        pending = call
        DispatchQueue.main.async {
            var config = PHPickerConfiguration()
            config.filter = .videos
            config.selectionLimit = 1
            config.preferredAssetRepresentationMode = .current   // 変換しない
            let picker = PHPickerViewController(configuration: config)
            picker.delegate = self
            self.bridge?.viewController?.present(picker, animated: true)
        }
    }

    public func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard let call = pending else { return }
        pending = nil
        guard let provider = results.first?.itemProvider else {
            call.resolve(["cancelled": true])
            return
        }
        notifyListeners("loading", data: [:])
        let started = Date()
        var observer: NSKeyValueObservation?
        var lastSent = -1
        let progress = provider.loadFileRepresentation(forTypeIdentifier: UTType.movie.identifier) { url, error in
            observer?.invalidate()
            guard let url = url else {
                call.reject("動画を読み込めませんでした: \(error?.localizedDescription ?? "")")
                return
            }
            // 渡された URL はこの中だけ有効なので、アプリの一時フォルダへ「移す」（コピーし直すと数 GB をもう一度書くので遅い）
            let fm = FileManager.default
            let dir = fm.temporaryDirectory.appendingPathComponent("picked", isDirectory: true)
            try? fm.removeItem(at: dir)
            try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
            // 拡張子は小文字に（Capacitor が .mov/.mp4 を動画として扱い、部分読み出し（Range）に応じるため）
            let name = url.deletingPathExtension().lastPathComponent + "." + url.pathExtension.lowercased()
            let dest = dir.appendingPathComponent(name)
            do {
                do { try fm.moveItem(at: url, to: dest) } catch { try fm.copyItem(at: url, to: dest) }
                let size = (try? fm.attributesOfItem(atPath: dest.path)[.size] as? NSNumber)?.int64Value ?? 0
                call.resolve(["path": dest.absoluteString, "name": name, "size": size,
                              "seconds": Date().timeIntervalSince(started)])
            } catch {
                call.reject("動画をコピーできませんでした: \(error.localizedDescription)")
            }
        }
        // iCloud からのダウンロードや端末内のコピーの進み具合（%）を画面に出す
        observer = progress.observe(\.fractionCompleted, options: [.new]) { [weak self] p, _ in
            let pct = Int(p.fractionCompleted * 100)
            if pct != lastSent {
                lastSent = pct
                self?.notifyListeners("progress", data: ["percent": pct])
            }
        }
    }
}
