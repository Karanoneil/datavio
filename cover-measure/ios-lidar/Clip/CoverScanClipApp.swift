import SwiftUI

/// App Clip: opened from a link / QR / NFC (e.g. https://coverfit-measure.netlify.app/scan?type=sofa),
/// no install. Goes straight to the camera.
@main
struct CoverScanClipApp: App {
    @StateObject private var launch = LaunchContext()
    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(launch)
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { a in
                    if let u = a.webpageURL { launch.handle(u) }
                }
        }
    }
}
