import SwiftUI
import ARKit
import RealityKit

/// Opens straight into the camera: LiDAR 3-D scan on Pro iPhones, AR tape on every other iPhone.
/// "More ways" switches method or hands over to the web app (photo, video, upload, type sizes).
struct RootView: View {
    enum Mode: Hashable { case lidar, ar }

    @EnvironmentObject private var launch: LaunchContext
    @Environment(\.openURL) private var openURL
    @State private var mode: Mode = RootView.hasLidar ? .lidar : .ar

    static var hasLidar: Bool { ARWorldTrackingConfiguration.supportsSceneReconstruction(.mesh) }

    var body: some View {
        Group {
            if !ARWorldTrackingConfiguration.isSupported {
                NoARView()
            } else {
                ZStack(alignment: .topTrailing) {
                    switch mode {
                    case .lidar: ScanScreen(kind: launch.kind)
                    case .ar: ARMeasureScreen(kind: launch.kind)
                    }
                    Menu {
                        if RootView.hasLidar {
                            Button { mode = .lidar } label: { Label("3-D scan (LiDAR)", systemImage: "cube.transparent") }
                        }
                        Button { mode = .ar } label: { Label("AR tape measure", systemImage: "ruler") }
                        Picker("Furniture", selection: $launch.kind) {
                            ForEach(FurnitureKind.allCases) { Text($0.label).tag($0) }
                        }
                        Button { openURL(webURL("photo")) } label: { Label("Photo, video or upload", systemImage: "photo.on.rectangle") }
                        Button { openURL(webURL("manual")) } label: { Label("Type sizes in", systemImage: "keyboard") }
                    } label: {
                        Label("More ways", systemImage: "ellipsis.circle")
                            .font(.subheadline.bold()).padding(10)
                            .background(.ultraThinMaterial, in: Capsule())
                    }
                    .padding(.top, 60).padding(.trailing, 12)
                }
                .id(mode) // fresh camera session when switching
            }
        }
    }

    private func webURL(_ method: String) -> URL {
        Config.webAppURL.appending(queryItems: [
            URLQueryItem(name: "type", value: launch.kind.rawValue),
            URLQueryItem(name: "method", value: method),
        ])
    }
}

struct NoARView: View {
    @Environment(\.openURL) private var openURL
    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: "ruler").font(.system(size: 48))
            Text("Camera measuring isn't available on this device").font(.title3.bold()).multilineTextAlignment(.center)
            Text("You can still measure in a couple of minutes with a photo or a tape measure.")
                .multilineTextAlignment(.center).foregroundStyle(.secondary)
            Button("Measure with photo or tape") { openURL(Config.webAppURL) }
                .buttonStyle(.borderedProminent)
        }.padding(32)
    }
}

/// Hosts a RealityKit ARView; `onMake` configures the session, `onTap` gets tap locations.
struct ARContainer: UIViewRepresentable {
    let onMake: (ARView) -> Void
    var onTap: ((CGPoint) -> Void)? = nil

    func makeUIView(context: Context) -> ARView {
        let v = ARView(frame: .zero, cameraMode: .ar, automaticallyConfigureSession: false)
        onMake(v)
        let coach = ARCoachingOverlayView()
        coach.session = v.session
        coach.goal = .tracking
        coach.activatesAutomatically = true
        coach.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        coach.frame = v.bounds
        v.addSubview(coach)
        v.addGestureRecognizer(UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tap(_:))))
        return v
    }

    func updateUIView(_ uiView: ARView, context: Context) {}

    static func dismantleUIView(_ uiView: ARView, coordinator: Coordinator) {
        uiView.session.pause()
    }

    func makeCoordinator() -> Coordinator { Coordinator(onTap: onTap) }

    final class Coordinator: NSObject {
        let onTap: ((CGPoint) -> Void)?
        init(onTap: ((CGPoint) -> Void)?) { self.onTap = onTap }
        @objc func tap(_ g: UITapGestureRecognizer) { onTap?(g.location(in: g.view)) }
    }
}
