import Foundation
import ARKit

/// One LiDAR mesh chunk copied out of ARKit's GPU buffers, in world coordinates (metres, Y up).
struct MeshPart: Sendable {
    var vertices: [SIMD3<Float>]
    var faces: [UInt32] // 3 per triangle

    init(vertices: [SIMD3<Float>], faces: [UInt32]) {
        self.vertices = vertices
        self.faces = faces
    }

    init(anchor: ARMeshAnchor) {
        let g = anchor.geometry, T = anchor.transform
        let vs = g.vertices
        let vbase = vs.buffer.contents()
        var verts: [SIMD3<Float>] = []
        verts.reserveCapacity(vs.count)
        for i in 0..<vs.count {
            let p = vbase.advanced(by: vs.offset + vs.stride * i)
            let x = p.load(as: Float.self)
            let y = p.load(fromByteOffset: 4, as: Float.self)
            let z = p.load(fromByteOffset: 8, as: Float.self)
            let w = T * SIMD4<Float>(x, y, z, 1)
            verts.append(SIMD3<Float>(w.x, w.y, w.z))
        }
        let f = g.faces
        let ib = f.buffer.contents()
        let n = f.count * f.indexCountPerPrimitive
        var idx: [UInt32] = []
        idx.reserveCapacity(n)
        for k in 0..<n {
            if f.bytesPerIndex == 4 {
                idx.append(ib.load(fromByteOffset: k * 4, as: UInt32.self))
            } else {
                idx.append(UInt32(ib.load(fromByteOffset: k * 2, as: UInt16.self)))
            }
        }
        self.init(vertices: verts, faces: idx)
    }
}

/// Crops the scan to the furniture area and writes binary PLY — the format the web app reads.
enum PLYWriter {
    static func crop(parts: [MeshPart], center c: SIMD3<Float>, floorY: Float) -> Data {
        var verts: [SIMD3<Float>] = []
        var faces: [UInt32] = []
        let r2 = Config.cropRadius * Config.cropRadius
        for part in parts {
            var remap = [Int32](repeating: -1, count: part.vertices.count)
            for (i, w) in part.vertices.enumerated() {
                let dx = w.x - c.x, dz = w.z - c.z
                // keep the furniture plus a ring of floor (the web app uses the floor as height zero)
                guard dx * dx + dz * dz < r2, w.y > floorY - 0.15, w.y < floorY + Config.cropHeight else { continue }
                remap[i] = Int32(verts.count)
                verts.append(w)
            }
            var t = 0
            while t + 2 < part.faces.count {
                let a = remap[Int(part.faces[t])], b = remap[Int(part.faces[t + 1])], d = remap[Int(part.faces[t + 2])]
                if a >= 0, b >= 0, d >= 0 { faces.append(contentsOf: [UInt32(a), UInt32(b), UInt32(d)]) }
                t += 3
            }
        }
        // a mesh if it fits; otherwise an evenly thinned point cloud (the web app reads both)
        let meshBytes = 300 + verts.count * 12 + (faces.count / 3) * 13
        if meshBytes <= Config.maxUploadBytes { return write(verts, faces) }
        let keep = max(1, Int((Double(verts.count * 12) / Double(Config.maxUploadBytes - 300)).rounded(.up)))
        let thinned = stride(from: 0, to: verts.count, by: keep).map { verts[$0] }
        return write(thinned, [])
    }

    static func write(_ v: [SIMD3<Float>], _ f: [UInt32]) -> Data {
        var head = "ply\nformat binary_little_endian 1.0\ncomment CoverScan LiDAR, metres, Y up\n"
        head += "element vertex \(v.count)\nproperty float x\nproperty float y\nproperty float z\n"
        if !f.isEmpty { head += "element face \(f.count / 3)\nproperty list uchar uint vertex_indices\n" }
        head += "end_header\n"
        var d = Data(head.utf8)
        d.reserveCapacity(d.count + v.count * 12 + (f.count / 3) * 13)
        func putF(_ x: Float) { withUnsafeBytes(of: x.bitPattern.littleEndian) { d.append(contentsOf: $0) } }
        func putU(_ x: UInt32) { withUnsafeBytes(of: x.littleEndian) { d.append(contentsOf: $0) } }
        for p in v { putF(p.x); putF(p.y); putF(p.z) }
        var t = 0
        while t + 2 < f.count {
            d.append(UInt8(3))
            putU(f[t]); putU(f[t + 1]); putU(f[t + 2])
            t += 3
        }
        return d
    }
}

/// Uploads to the CoverFit scan store (/api/scans) and returns the scan id.
enum Uploader {
    struct Reply: Decodable { let id: String }

    static func upload(_ body: Data) async throws -> String {
        var req = URLRequest(url: Config.webAppURL.appending(path: "api/scans"))
        req.httpMethod = "POST"
        req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        req.setValue("appclip", forHTTPHeaderField: "x-source")
        req.setValue("1", forHTTPHeaderField: "x-lidar")
        req.setValue("scan.ply", forHTTPHeaderField: "x-filename")
        req.timeoutInterval = 60
        let (data, res) = try await URLSession.shared.upload(for: req, from: body)
        let code = (res as? HTTPURLResponse)?.statusCode ?? -1
        guard code == 200 else {
            throw NSError(domain: "CoverScan", code: code, userInfo: [NSLocalizedDescriptionKey: "the server answered \(code)"])
        }
        return try JSONDecoder().decode(Reply.self, from: data).id
    }
}
