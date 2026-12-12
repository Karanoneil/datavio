import Foundation

/// ✏️ Shop settings for the capture app.
enum Config {
    /// Your deployed CoverFit web app (it does all measuring and shows the cover in 3-D).
    static let webAppURL = URL(string: "https://coverfit-measure.netlify.app")!
    /// The scan store accepts up to 4.5 MB per upload.
    static let maxUploadBytes = 4_400_000
    /// Area kept around the tapped furniture (metres). Big enough for a 3.5 m sectional.
    static let cropRadius: Float = 2.2
    /// Height kept above the floor (metres).
    static let cropHeight: Float = 1.6
}

/// The furniture types and the sizes the web app expects (keys must match src/furniture.js).
enum FurnitureKind: String, CaseIterable, Identifiable {
    case sofa, table, chair
    var id: String { rawValue }
    var label: String {
        switch self {
        case .sofa: return "Sofa"
        case .table: return "Table"
        case .chair: return "Chair"
        }
    }

    struct Size: Identifiable {
        let key: String
        let label: String
        let how: String
        /// vertical = floor to a point (height); otherwise straight-line distance on the floor plane
        let vertical: Bool
        var id: String { key }
    }

    var sizes: [Size] {
        switch self {
        case .sofa:
            return [
                Size(key: "width", label: "Overall width", how: "Outside of the left arm → outside of the right arm", vertical: false),
                Size(key: "depth", label: "Overall depth", how: "Front of the arm → back of the sofa", vertical: false),
                Size(key: "height", label: "Back height", how: "Aim at the floor, then the top of the backrest", vertical: true),
                Size(key: "seatHeight", label: "Seat height", how: "Aim at the floor, then the top front of the seat", vertical: true),
                Size(key: "armHeight", label: "Arm height", how: "Aim at the floor, then the top of the arm", vertical: true),
                Size(key: "armWidth", label: "Arm width", how: "Outside → inside of one arm", vertical: false),
                Size(key: "seatDepth", label: "Seat depth", how: "Front edge of the seat → where it meets the backrest", vertical: false),
            ]
        case .table:
            return [
                Size(key: "length", label: "Top length", how: "One end of the top → the other (diameter if round)", vertical: false),
                Size(key: "width", label: "Top width", how: "Front edge → back edge of the top", vertical: false),
                Size(key: "height", label: "Table height", how: "Aim at the floor, then the top surface", vertical: true),
            ]
        case .chair:
            return [
                Size(key: "seatWidth", label: "Seat width", how: "Left edge → right edge of the seat", vertical: false),
                Size(key: "seatDepth", label: "Seat depth", how: "Front edge → back of the seat", vertical: false),
                Size(key: "seatHeight", label: "Seat height", how: "Aim at the floor, then the top of the seat", vertical: true),
                Size(key: "backHeight", label: "Backrest height", how: "Aim at the seat, then the top of the backrest", vertical: true),
                Size(key: "backWidth", label: "Backrest width", how: "Left edge → right edge of the backrest", vertical: false),
            ]
        }
    }
}

/// What the link / QR code asked for, e.g. https://…/scan?type=table
final class LaunchContext: ObservableObject {
    @Published var kind: FurnitureKind = .sofa

    func handle(_ url: URL) {
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        if let t = items.first(where: { $0.name == "type" })?.value, let k = FurnitureKind(rawValue: t) {
            kind = k
        }
    }
}
