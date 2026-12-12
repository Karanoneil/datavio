import SwiftUI
import ARKit
import RealityKit

/// LiDAR 3-D scan: tap the furniture once, walk round it, Done → upload → web app measures it.
@MainActor
final class ScanModel: NSObject, ObservableObject, ARSessionDelegate {
    enum Step: Equatable { case aim, walk, uploading, failed(String) }

    @Published var step: Step = .aim
    @Published var coverage: Double = 0 // share of the 12 viewing directions seen
    @Published var tip = "Point at the furniture and tap it"

    private weak var arView: ARView?
    private var anchor: SIMD3<Float>?
    private var seen = Set<Int>()
    private var floorY: Float?

    func start(_ view: ARView) {
        arView = view
        let cfg = ARWorldTrackingConfiguration()
        cfg.sceneReconstruction = .mesh
        cfg.planeDetection = [.horizontal]
        view.session.delegate = self
        view.session.run(cfg)
        view.debugOptions.insert(.showSceneUnderstanding) // live mesh = what has been captured
    }

    func tap(at p: CGPoint) {
        guard step == .aim, let v = arView else { return }
        guard let hit = v.raycast(from: p, allowing: .estimatedPlane, alignment: .any).first else {
            tip = "Couldn't see that — step back a little and tap the furniture again"
            return
        }
        let t = hit.worldTransform.columns.3
        anchor = SIMD3(t.x, t.y, t.z)
        step = .walk
        tip = "Walk slowly all the way round, about 1–2 m away"
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    }

    nonisolated func session(_ session: ARSession, didUpdate frame: ARFrame) {
        let c = frame.camera.transform.columns.3
        var limited: String? = nil
        if case .limited(let why) = frame.camera.trackingState {
            limited = why == .excessiveMotion ? "Slow down a little" : "Keep moving slowly — more light helps"
        }
        let cam = SIMD3<Float>(c.x, c.y, c.z)
        Task { @MainActor in self.update(camera: cam, limited: limited) }
    }

    nonisolated func session(_ session: ARSession, didAdd anchors: [ARAnchor]) {
        let ys: [Float] = anchors.compactMap { a in
            guard let p = a as? ARPlaneAnchor, p.alignment == .horizontal else { return nil }
            return p.transform.columns.3.y
        }
        Task { @MainActor in
            for y in ys { self.floorY = min(self.floorY ?? y, y) }
        }
    }

    private func update(camera c: SIMD3<Float>, limited: String?) {
        guard step == .walk, let a = anchor else { return }
        if let limited { tip = limited; return }
        let d = SIMD2<Float>(c.x - a.x, c.z - a.z)
        let dist = simd_length(d)
        if dist < 0.6 { tip = "Step back a bit"; return }
        if dist > 3.5 { tip = "Come a bit closer"; return }
        let bin = Int((atan2(d.y, d.x) + .pi) / (2 * .pi) * 12) % 12
        if seen.insert(bin).inserted { UISelectionFeedbackGenerator().selectionChanged() }
        coverage = Double(seen.count) / 12
        tip = coverage >= 0.75 ? "Great — tap Done (or keep going round the back)" : "Keep walking round — \(Int(coverage * 100))% seen"
    }

    func restart() {
        anchor = nil; seen = []; coverage = 0; step = .aim
        tip = "Point at the furniture and tap it"
        if let v = arView, let cfg = v.session.configuration { v.session.run(cfg, options: [.resetTracking, .removeExistingAnchors]) }
    }

    func finish(open: @escaping (URL) -> Void) {
        guard let v = arView, let a = anchor else { return }
        step = .uploading
        tip = "Uploading your scan…"
        let meshes = v.session.currentFrame?.anchors.compactMap { $0 as? ARMeshAnchor } ?? []
        let floor = floorY ?? (a.y - 0.5)
        v.session.pause()
        let parts = meshes.map { MeshPart(anchor: $0) } // copy out of ARKit buffers on the main thread
        Task.detached(priority: .userInitiated) {
            let ply = PLYWriter.crop(parts: parts, center: a, floorY: floor)
            do {
                let id = try await Uploader.upload(ply)
                let url = Config.webAppURL.appending(queryItems: [URLQueryItem(name: "scan", value: id)])
                await MainActor.run { open(url) }
            } catch {
                await MainActor.run { self.step = .failed(error.localizedDescription) }
            }
        }
    }
}

struct ScanScreen: View {
    let kind: FurnitureKind
    @StateObject private var model = ScanModel()
    @Environment(\.openURL) private var openURL

    var body: some View {
        ZStack {
            ARContainer(onMake: { model.start($0) }, onTap: { model.tap(at: $0) }).ignoresSafeArea()
            VStack {
                Text(model.tip)
                    .font(.headline).multilineTextAlignment(.center).padding(12)
                    .background(.ultraThinMaterial, in: Capsule())
                    .padding(.top, 110).padding(.horizontal, 16)
                Spacer()
                bottom.padding(.bottom, 40)
            }
        }
    }

    @ViewBuilder private var bottom: some View {
        switch model.step {
        case .aim:
            VStack(spacing: 8) {
                Image(systemName: "plus.viewfinder").font(.system(size: 64, weight: .light)).foregroundStyle(.white)
                Text("3-D scan · \(kind.label)").font(.caption.bold()).foregroundStyle(.white)
            }
        case .walk:
            HStack(spacing: 24) {
                ZStack {
                    Circle().stroke(.white.opacity(0.3), lineWidth: 8)
                    Circle().trim(from: 0, to: model.coverage)
                        .stroke(.green, style: StrokeStyle(lineWidth: 8, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                    Text("\(Int(model.coverage * 100))%").font(.caption.bold()).foregroundStyle(.white)
                }.frame(width: 64, height: 64)
                Button("Restart") { model.restart() }.buttonStyle(.bordered).tint(.white)
                Button("Done") { model.finish { openURL($0) } }
                    .buttonStyle(.borderedProminent).controlSize(.large)
                    .disabled(model.coverage < 0.5)
            }
        case .uploading:
            ProgressView("Uploading…").tint(.white).foregroundStyle(.white)
        case .failed(let msg):
            VStack(spacing: 8) {
                Text("Upload failed: \(msg)").foregroundStyle(.white).multilineTextAlignment(.center)
                Button("Try again") { model.restart() }.buttonStyle(.bordered).tint(.white)
                Button("Measure with photo or tape instead") { openURL(Config.webAppURL) }.buttonStyle(.borderedProminent)
            }
            .padding().background(.black.opacity(0.6), in: RoundedRectangle(cornerRadius: 12)).padding(.horizontal)
        }
    }
}
