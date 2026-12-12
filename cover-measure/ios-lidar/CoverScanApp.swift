// CoverScan — optional iPhone Pro / iPad Pro (LiDAR) companion for the CoverFit web app.
// Scans the room with Apple RoomPlan, lists detected sofas / tables / chairs with their
// outer dimensions, and opens the web app with those sizes pre-filled.
//
// ⚠️ Starter code: written against the iOS 17 RoomPlan API but NOT compiled in the
// environment it was written in. Open in Xcode 15+, fix any small API drift, run on a
// LiDAR device (iPhone 12 Pro or newer Pro, iPad Pro). See README.md in this folder.
import SwiftUI
import RoomPlan

// ✏️ Your deployed web-app URL (HTTPS)
let webAppURL = "https://YOUR-SITE.netlify.app/"

@main
struct CoverScanApp: App {
    var body: some Scene { WindowGroup { ContentView() } }
}

struct Detected: Identifiable {
    let id = UUID()
    let type: String          // sofa | table | chair
    let size: simd_float3     // metres: x = width, y = height, z = depth

    var title: String {
        String(format: "%@ – %.0f × %.0f × %.0f cm", type.capitalized,
               size.x * 100, size.z * 100, size.y * 100)
    }

    /// Only the outer box is reliable from RoomPlan; detail sizes (arm, seat) are
    /// measured in the web app.
    var link: URL? {
        let w = Double(size.x * 100), d = Double(size.z * 100), h = Double(size.y * 100)
        var q: [String: Double]
        switch type {
        case "sofa":  q = ["width": w, "depth": d, "height": h]
        case "table": q = ["length": max(w, d), "width": min(w, d), "height": h]
        default:      q = ["seatWidth": w]
        }
        var c = URLComponents(string: webAppURL)
        c?.queryItems = [URLQueryItem(name: "type", value: type), URLQueryItem(name: "src", value: "lidar")]
            + q.map { URLQueryItem(name: $0.key, value: String(format: "%.1f", $0.value)) }
        return c?.url
    }
}

struct ContentView: View {
    @State private var scanning = false
    @State private var found: [Detected] = []

    var body: some View {
        NavigationStack {
            VStack(spacing: 16) {
                if !RoomCaptureSession.isSupported {
                    Text("This device has no LiDAR scanner. Use the CoverFit web app's photo mode instead.")
                        .multilineTextAlignment(.center).padding()
                } else if scanning {
                    ScanView { objects in found = objects; scanning = false }
                        .ignoresSafeArea()
                } else {
                    List(found) { item in
                        Button(item.title) { if let u = item.link { UIApplication.shared.open(u) } }
                    }
                    .overlay { if found.isEmpty { Text("Scan the room slowly, pointing at the furniture from all sides.").multilineTextAlignment(.center).padding() } }
                    Button("Start scan") { scanning = true }
                        .buttonStyle(.borderedProminent).padding()
                }
            }
            .navigationTitle("CoverScan")
        }
    }
}

/// Hosts Apple's RoomCaptureView. Tap "Done" to finish; results are filtered to furniture.
struct ScanView: UIViewControllerRepresentable {
    var onDone: ([Detected]) -> Void
    func makeUIViewController(context: Context) -> ScanController { ScanController(onDone: onDone) }
    func updateUIViewController(_ vc: ScanController, context: Context) {}
}

final class ScanController: UIViewController, RoomCaptureViewDelegate {
    private var captureView: RoomCaptureView!
    private let onDone: ([Detected]) -> Void

    init(onDone: @escaping ([Detected]) -> Void) { self.onDone = onDone; super.init(nibName: nil, bundle: nil) }
    required init?(coder: NSCoder) { fatalError("not used") }
    func encode(with coder: NSCoder) {}

    override func viewDidLoad() {
        super.viewDidLoad()
        captureView = RoomCaptureView(frame: view.bounds)
        captureView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        captureView.delegate = self
        view.addSubview(captureView)
        let done = UIButton(type: .system, primaryAction: UIAction(title: "Done") { [weak self] _ in
            self?.captureView.captureSession.stop()
        })
        done.configuration = .filled()
        done.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(done)
        NSLayoutConstraint.activate([
            done.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            done.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -20),
        ])
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        captureView.captureSession.run(configuration: RoomCaptureSession.Configuration())
    }

    func captureView(shouldPresent roomDataForProcessing: CapturedRoomData, error: Error?) -> Bool { true }

    func captureView(didPresent processedResult: CapturedRoom, error: Error?) {
        let items: [Detected] = processedResult.objects.compactMap { obj in
            switch obj.category {
            case .sofa:  return Detected(type: "sofa", size: obj.dimensions)
            case .table: return Detected(type: "table", size: obj.dimensions)
            case .chair: return Detected(type: "chair", size: obj.dimensions)
            default:     return nil
            }
        }
        onDone(items)
    }
}
