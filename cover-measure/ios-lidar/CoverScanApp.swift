// CoverScan — iPhone LiDAR capture for CoverFit (App Clip + full app share this file).
//
// STATUS: written without Xcode — not compiled or run yet. Expect small fixes on first build.
//
// Flow (about 30–60 seconds for the customer):
//   1. Customer taps your link / QR / NFC tag → App Clip card → "Open" (no install, no account).
//   2. Points the phone at the furniture and taps it once.
//   3. Walks slowly around it; a ring fills as each side is seen (live mesh shows what is captured).
//   4. Taps "Done" → only the furniture area (not the room, no camera images) is uploaded
//      as a 3-D mesh → Safari opens CoverFit with the scan, which measures every size,
//      detects chaise / arms / L-shapes, and shows the cover on the furniture in 3-D.
//
// Phones without LiDAR (non-Pro iPhones) are sent straight to the web app's photo / tape flow.
// The web app does ALL measuring — this app only captures, so measurement logic lives in one
// place (src/scan/analyze.js) and is unit-tested there.

import SwiftUI
import ARKit
import RealityKit

// ✏️ Your deployed web app.
let webAppURL = URL(string: "https://coverfit-measure.netlify.app")!
let maxUploadBytes = 4_400_000          // server limit is 4.5 MB
let cropRadius: Float = 2.2             // metres around the tapped point (largest sectionals ≈ 3.5 m)
let cropHeight: Float = 1.6             // metres above the floor

@main
struct CoverScanApp: App {
    @State private var furnitureType: String? = nil
    var body: some Scene {
        WindowGroup {
            RootView(furnitureType: $furnitureType)
                // App Clip invocation URL, e.g. https://coverfit-measure.netlify.app/scan?type=sofa
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    guard let url = activity.webpageURL,
                          let q = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return }
                    furnitureType = q.first(where: { $0.name == "type" })?.value
                }
        }
    }
}

struct RootView: View {
    @Binding var furnitureType: String?
    var body: some View {
        if ARWorldTrackingConfiguration.supportsSceneReconstruction(.mesh) {
            ScanScreen(furnitureType: furnitureType)
        } else {
            NoLidarView()
        }
    }
}

// MARK: - No LiDAR → web app (photo / tape)

struct NoLidarView: View {
    @Environment(\.openURL) private var openURL
    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: "ruler").font(.system(size: 48))
            Text("This iPhone has no depth scanner").font(.title3.bold())
            Text("3-D scanning needs an iPhone Pro (12 Pro or newer). You can still measure in a couple of minutes with a photo or a tape measure.")
                .multilineTextAlignment(.center).foregroundStyle(.secondary)
            Button("Measure with photo or tape") { openURL(webAppURL) }
                .buttonStyle(.borderedProminent)
        }.padding(32)
    }
}

// MARK: - Scan screen

@MainActor
final class ScanModel: NSObject, ObservableObject, ARSessionDelegate {
    enum Step { case aim, walk, uploading, failed(String) }
    @Published var step: Step = .aim
    @Published var coverage: Double = 0         // 0…1, share of the 12 viewing directions seen
    @Published var tip: String = "Point at the furniture and tap it"
    var arView: ARView?
    private(set) var anchor: SIMD3<Float>? = nil
    private var seen = Set<Int>()
    private var floorY: Float? = nil

    func start(_ view: ARView) {
        arView = view
        let cfg = ARWorldTrackingConfiguration()
        cfg.sceneReconstruction = .mesh
        cfg.planeDetection = [.horizontal]
        cfg.environmentTexturing = .none
        view.session.delegate = self
        view.session.run(cfg)
        view.debugOptions.insert(.showSceneUnderstanding) // live mesh = what has been captured
        view.environment.sceneUnderstanding.options = []
    }

    func tap(at p: CGPoint) {
        guard case .aim = step, let v = arView else { return }
        guard let hit = v.raycast(from: p, allowing: .estimatedPlane, alignment: .any).first else {
            tip = "Couldn't see that — move back a little and tap the furniture again"; return
        }
        let t = hit.worldTransform.columns.3
        anchor = SIMD3(t.x, t.y, t.z)
        step = .walk
        tip = "Walk slowly all the way round, about 1–2 m away"
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    }

    nonisolated func session(_ session: ARSession, didUpdate frame: ARFrame) {
        let cam = frame.camera.transform.columns.3
        let tracking = frame.camera.trackingState
        Task { @MainActor in self.update(camera: SIMD3(cam.x, cam.y, cam.z), tracking: tracking) }
    }

    nonisolated func session(_ session: ARSession, didAdd anchors: [ARAnchor]) {
        let ys = anchors.compactMap { a -> Float? in
            guard let p = a as? ARPlaneAnchor, p.alignment == .horizontal else { return nil }
            return p.transform.columns.3.y
        }
        Task { @MainActor in for y in ys { self.floorY = min(self.floorY ?? y, y) } }
    }

    private func update(camera c: SIMD3<Float>, tracking: ARCamera.TrackingState) {
        guard case .walk = step, let a = anchor else { return }
        if case .limited(let why) = tracking {
            tip = why == .excessiveMotion ? "Slow down a little" : "Need more light / texture — keep moving slowly"
            return
        }
        let d = SIMD2(c.x - a.x, c.z - a.z)
        let dist = simd_length(d)
        if dist < 0.6 { tip = "Step back a bit"; return }
        if dist > 3.5 { tip = "Come a bit closer"; return }
        let bin = Int(((atan2(d.y, d.x) + .pi) / (2 * .pi) * 12).rounded(.down)) % 12
        if seen.insert(bin).inserted { UISelectionFeedbackGenerator().selectionChanged() }
        coverage = Double(seen.count) / 12
        tip = coverage >= 0.75 ? "Great — tap Done (or keep going for the back)" : "Keep walking round — \(Int(coverage * 100))% seen"
    }

    // MARK: export + upload

    func finish(openURL: @escaping (URL) -> Void) {
        guard let v = arView, let a = anchor else { return }
        step = .uploading
        tip = "Uploading your scan…"
        let meshes = v.session.currentFrame?.anchors.compactMap { $0 as? ARMeshAnchor } ?? []
        let floor = floorY ?? (a.y - 0.5)
        v.session.pause()
        Task.detached {
            let ply = PLYWriter.crop(meshes: meshes, center: a, floorY: floor)
            do {
                let id = try await Uploader.upload(ply)
                await MainActor.run { openURL(webAppURL.appending(queryItems: [URLQueryItem(name: "scan", value: id)])) }
            } catch {
                await MainActor.run { self.step = .failed(error.localizedDescription) }
            }
        }
    }
}

struct ScanScreen: View {
    var furnitureType: String?
    @StateObject private var model = ScanModel()
    @Environment(\.openURL) private var openURL

    var body: some View {
        ZStack {
            ARContainer(model: model).ignoresSafeArea()
            VStack {
                Text(model.tip)
                    .font(.headline).padding(12)
                    .background(.ultraThinMaterial, in: Capsule()).padding(.top, 12)
                Spacer()
                switch model.step {
                case .aim:
                    Image(systemName: "plus.viewfinder").font(.system(size: 64, weight: .light)).foregroundStyle(.white)
                    Spacer()
                case .walk:
                    HStack(spacing: 24) {
                        ZStack {
                            Circle().stroke(.white.opacity(0.3), lineWidth: 8)
                            Circle().trim(from: 0, to: model.coverage).stroke(.green, style: StrokeStyle(lineWidth: 8, lineCap: .round)).rotationEffect(.degrees(-90))
                            Text("\(Int(model.coverage * 100))%").font(.caption.bold()).foregroundStyle(.white)
                        }.frame(width: 64, height: 64)
                        Button("Done") { model.finish { openURL($0) } }
                            .buttonStyle(.borderedProminent).controlSize(.large)
                            .disabled(model.coverage < 0.5)
                    }.padding(.bottom, 40)
                case .uploading:
                    ProgressView().controlSize(.large).padding(.bottom, 60)
                case .failed(let msg):
                    VStack(spacing: 8) {
                        Text("Upload failed: \(msg)").foregroundStyle(.white)
                        Button("Measure with photo or tape instead") { openURL(webAppURL) }.buttonStyle(.borderedProminent)
                    }.padding().background(.black.opacity(0.6), in: RoundedRectangle(cornerRadius: 12)).padding(.bottom, 40)
                }
            }
        }
    }
}

struct ARContainer: UIViewRepresentable {
    let model: ScanModel
    func makeUIView(context: Context) -> ARView {
        let v = ARView(frame: .zero, cameraMode: .ar, automaticallyConfigureSession: false)
        model.start(v)
        v.addGestureRecognizer(UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tap(_:))))
        return v
    }
    func updateUIView(_ uiView: ARView, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(model: model) }
    final class Coordinator: NSObject {
        let model: ScanModel
        init(model: ScanModel) { self.model = model }
        @MainActor @objc func tap(_ g: UITapGestureRecognizer) { model.tap(at: g.location(in: g.view)) }
    }
}

// MARK: - Crop the LiDAR mesh to the furniture area and write binary PLY (metres, Y up)

enum PLYWriter {
    static func crop(meshes: [ARMeshAnchor], center c: SIMD3<Float>, floorY: Float) -> Data {
        var verts: [SIMD3<Float>] = []
        var faces: [(UInt32, UInt32, UInt32)] = []
        for m in meshes {
            let g = m.geometry, T = m.transform
            let vs = g.vertices
            var remap = [Int32](repeating: -1, count: vs.count)
            for i in 0..<vs.count {
                let p = vs.buffer.contents().advanced(by: vs.offset + vs.stride * i).assumingMemoryBound(to: (Float, Float, Float).self).pointee
                let w = T * SIMD4(p.0, p.1, p.2, 1)
                let dx = w.x - c.x, dz = w.z - c.z
                // keep the furniture plus a ring of floor (the web app uses the floor as height zero)
                guard dx * dx + dz * dz < cropRadius * cropRadius, w.y > floorY - 0.15, w.y < floorY + cropHeight else { continue }
                remap[i] = Int32(verts.count)
                verts.append(SIMD3(w.x, w.y, w.z))
            }
            let f = g.faces
            let ib = f.buffer.contents()
            func idx(_ k: Int) -> Int {
                f.bytesPerIndex == 4 ? Int(ib.load(fromByteOffset: k * 4, as: UInt32.self)) : Int(ib.load(fromByteOffset: k * 2, as: UInt16.self))
            }
            for t in 0..<f.count {
                let a = remap[idx(3 * t)], b = remap[idx(3 * t + 1)], d = remap[idx(3 * t + 2)]
                if a >= 0, b >= 0, d >= 0 { faces.append((UInt32(a), UInt32(b), UInt32(d))) }
            }
        }
        // mesh if it fits, otherwise an evenly thinned point cloud (both are read by the web app)
        let meshBytes = 200 + verts.count * 12 + faces.count * 13
        if meshBytes <= maxUploadBytes { return write(verts, faces) }
        let keep = max(1, Int((Double(verts.count * 12) / Double(maxUploadBytes - 200)).rounded(.up)))
        return write(stride(from: 0, to: verts.count, by: keep).map { verts[$0] }, [])
    }

    static func write(_ v: [SIMD3<Float>], _ f: [(UInt32, UInt32, UInt32)]) -> Data {
        var head = "ply\nformat binary_little_endian 1.0\ncomment CoverScan LiDAR, metres, Y up\nelement vertex \(v.count)\nproperty float x\nproperty float y\nproperty float z\n"
        if !f.isEmpty { head += "element face \(f.count)\nproperty list uchar uint vertex_indices\n" }
        head += "end_header\n"
        var d = Data(head.utf8)
        d.reserveCapacity(d.count + v.count * 12 + f.count * 13)
        for p in v { for x in [p.x, p.y, p.z] { withUnsafeBytes(of: x.bitPattern.littleEndian) { d.append(contentsOf: $0) } } }
        for t in f {
            d.append(3)
            for i in [t.0, t.1, t.2] { withUnsafeBytes(of: i.littleEndian) { d.append(contentsOf: $0) } }
        }
        return d
    }
}

// MARK: - Upload to the CoverFit scan store (Netlify function /api/scans)

enum Uploader {
    struct Reply: Decodable { let id: String }
    static func upload(_ body: Data) async throws -> String {
        var req = URLRequest(url: webAppURL.appending(path: "api/scans"))
        req.httpMethod = "POST"
        req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        req.setValue("appclip", forHTTPHeaderField: "x-source")
        req.setValue("1", forHTTPHeaderField: "x-lidar")
        req.setValue("scan.ply", forHTTPHeaderField: "x-filename")
        req.timeoutInterval = 60
        let (data, res) = try await URLSession.shared.upload(for: req, from: body)
        guard (res as? HTTPURLResponse)?.statusCode == 200 else {
            throw NSError(domain: "CoverScan", code: (res as? HTTPURLResponse)?.statusCode ?? -1,
                          userInfo: [NSLocalizedDescriptionKey: "server said \((res as? HTTPURLResponse)?.statusCode ?? -1)"])
        }
        return try JSONDecoder().decode(Reply.self, from: data).id
    }
}
