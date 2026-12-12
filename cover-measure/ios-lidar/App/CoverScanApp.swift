import SwiftUI

/// Full app (the App Store "parent" of the App Clip). Same experience as the clip.
@main
struct CoverScanApp: App {
    @StateObject private var launch = LaunchContext()
    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(launch)
                .onOpenURL { launch.handle($0) }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { a in
                    if let u = a.webpageURL { launch.handle(u) }
                }
        }
    }
}
