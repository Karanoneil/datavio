import SwiftUI
import ARKit
import RealityKit

/// AR tape for every ARKit iPhone (no LiDAR needed): aim the crosshair, set two points per size.
/// Each size is guided ("Outside of the left arm → …"); results open the web app pre-filled.
@MainActor
final class ARMeasureModel: NSObject, ObservableObject, ARSessionDelegate {
    @Published var kind: FurnitureKind
    @Published var index = 0
    @Published var values: [String: Double] = [:] // cm
    @Published var first: SIMD3<Float>?
    @Published var live: Double? // cm, from the first point to the crosshair
    @Published var ready = false
    @Published var message: String?

    private weak var arView: ARView?
    private var markers: [AnchorEntity] = []
    private var lastLive = Date.distantPast

    init(kind: FurnitureKind) { self.kind = kind }

    var size: FurnitureKind.Size? { index < kind.sizes.count ? kind.sizes[index] : nil }
    var done: Bool { index >= kind.sizes.count }

    func start(_ v: ARView) {
        arView = v
        let cfg = ARWorldTrackingConfiguration()
        cfg.planeDetection = [.horizontal, .vertical]
        if ARWorldTrackingConfiguration.supportsSceneReconstruction(.mesh) { cfg.sceneReconstruction = .mesh }
        v.session.delegate = self
        v.session.run(cfg)
    }

    func setKind(_ k: FurnitureKind) {
        kind = k; index = 0; values = [:]; clearMarkers()
    }

    /// Point under the screen centre (the crosshair).
    private func aim() -> SIMD3<Float>? {
        guard let v = arView else { return nil }
        let c = CGPoint(x: v.bounds.midX, y: v.bounds.midY)
        let hit = v.raycast(from: c, allowing: .existingPlaneGeometry, alignment: .any).first
            ?? v.raycast(from: c, allowing: .estimatedPlane, alignment: .any).first
        guard let h = hit else { return nil }
        let t = h.worldTransform.columns.3
        return SIMD3<Float>(t.x, t.y, t.z)
    }

    private func distanceCm(_ a: SIMD3<Float>, _ b: SIMD3<Float>, vertical: Bool) -> Double {
        let d = b - a
        let m = vertical ? abs(d.y) : simd_length(SIMD2<Float>(d.x, d.z))
        return Double(m) * 100
    }

    nonisolated func session(_ session: ARSession, didUpdate frame: ARFrame) {
        var ok = false
        if case .normal = frame.camera.trackingState { ok = true }
        Task { @MainActor in self.tick(trackingOK: ok) }
    }

    private func tick(trackingOK: Bool) {
        ready = trackingOK
        guard let a = first, let s = size, Date().timeIntervalSince(lastLive) > 0.1 else { return }
        lastLive = Date()
        if let b = aim() { live = distanceCm(a, b, vertical: s.vertical) }
    }

    func setPoint() {
        guard let s = size else { return }
        guard let p = aim() else { message = "Can't find a surface there — move the phone slowly"; return }
        message = nil
        addMarker(p)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        if let a = first {
            values[s.key] = (distanceCm(a, p, vertical: s.vertical) * 10).rounded() / 10
            first = nil; live = nil; index += 1
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in self?.clearMarkers() }
        } else {
            first = p
        }
    }

    func undo() {
        if first != nil { first = nil; live = nil; clearMarkers(); return }
        if index > 0 { index -= 1; if let s = size { values[s.key] = nil } }
    }

    func skip() { first = nil; live = nil; clearMarkers(); index += 1 }

    private func addMarker(_ p: SIMD3<Float>) {
        guard let v = arView else { return }
        let a = AnchorEntity(world: p)
        a.addChild(ModelEntity(mesh: .generateSphere(radius: 0.01), materials: [SimpleMaterial(color: .systemYellow, isMetallic: false)]))
        v.scene.addAnchor(a)
        markers.append(a)
    }

    private func clearMarkers() {
        markers.forEach { $0.removeFromParent() }
        markers = []
    }

    /// Web app URL with every size filled in, e.g. ?type=sofa&width=212.4&…&src=ar
    func resultURL() -> URL {
        var q = [URLQueryItem(name: "type", value: kind.rawValue), URLQueryItem(name: "src", value: "ar")]
        for s in kind.sizes { if let v = values[s.key] { q.append(URLQueryItem(name: s.key, value: String(format: "%.1f", v))) } }
        return Config.webAppURL.appending(queryItems: q)
    }
}

struct ARMeasureScreen: View {
    @StateObject private var model: ARMeasureModel
    @EnvironmentObject private var launch: LaunchContext
    @Environment(\.openURL) private var openURL

    init(kind: FurnitureKind) { _model = StateObject(wrappedValue: ARMeasureModel(kind: kind)) }

    var body: some View {
        ZStack {
            ARContainer(onMake: { model.start($0) }).ignoresSafeArea()
            if !model.done {
                Image(systemName: "plus").font(.system(size: 34, weight: .thin)).foregroundStyle(.white)
                    .shadow(radius: 2)
            }
            VStack(spacing: 12) {
                header.padding(.top, 110)
                Spacer()
                controls.padding(.bottom, 32)
            }.padding(.horizontal, 16)
        }
        .onChange(of: launch.kind) { _, k in model.setKind(k) }
    }

    @ViewBuilder private var header: some View {
        VStack(spacing: 4) {
            if let s = model.size {
                Text("\(model.index + 1)/\(model.kind.sizes.count) · \(s.label)").font(.headline)
                Text(model.first == nil ? "Aim at the start: \(s.how)" : "Now aim at the end point").font(.subheadline)
                if let live = model.live { Text(String(format: "%.1f cm", live)).font(.title.bold().monospacedDigit()) }
            } else {
                Text("All sizes measured").font(.headline)
            }
            if let m = model.message { Text(m).font(.caption).foregroundStyle(.yellow) }
            if !model.ready { Text("Move the phone slowly to start").font(.caption) }
        }
        .foregroundStyle(.white).multilineTextAlignment(.center)
        .padding(12).frame(maxWidth: .infinity)
        .background(.black.opacity(0.45), in: RoundedRectangle(cornerRadius: 14))
    }

    @ViewBuilder private var controls: some View {
        VStack(spacing: 10) {
            if !model.values.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack {
                        ForEach(model.kind.sizes.filter { model.values[$0.key] != nil }) { s in
                            Text("\(s.label): \(String(format: "%.1f", model.values[s.key] ?? 0))")
                                .font(.caption.bold()).padding(.horizontal, 10).padding(.vertical, 6)
                                .background(.ultraThinMaterial, in: Capsule())
                        }
                    }
                }
            }
            if model.done {
                Button { openURL(model.resultURL()) } label: {
                    Text("See my cover →").font(.headline).frame(maxWidth: .infinity)
                }.buttonStyle(.borderedProminent).controlSize(.large)
            } else {
                HStack(spacing: 12) {
                    Button("Undo") { model.undo() }.buttonStyle(.bordered).tint(.white)
                    Button { model.setPoint() } label: {
                        Text(model.first == nil ? "Set start" : "Set end").font(.headline).frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent).controlSize(.large).disabled(!model.ready)
                    Button("Skip") { model.skip() }.buttonStyle(.bordered).tint(.white)
                }
                if !model.values.isEmpty {
                    Button("Finish with these sizes") { openURL(model.resultURL()) }.font(.footnote).tint(.white)
                }
            }
        }
    }
}
