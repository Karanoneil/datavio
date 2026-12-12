# CoverScan (optional iPhone Pro LiDAR companion)

**Status: starter code, not compiled yet.** It needs a Mac with Xcode 15+ and a LiDAR device to build and run.

What it does: scans the room with Apple **RoomPlan**, finds sofas, tables and chairs, reads
each one's outer size (width × depth × height), and opens the CoverFit web app with those
values pre-filled (`?type=sofa&width=…&src=lidar`). The customer then measures the detail
sizes (arm width, seat height…) in the web app.

Build:
1. Xcode → New Project → iOS App (SwiftUI), name `CoverScan`, iOS 17 minimum.
2. Replace the generated Swift file with `CoverScanApp.swift`; set `webAppURL`.
3. Info.plist: add `NSCameraUsageDescription` ("Scan your furniture to measure it").
4. Run on an iPhone 12 Pro or newer **Pro** model / iPad Pro.

Accuracy: RoomPlan gives an object's *bounding box*. Apple doesn't publish a tolerance.
Treat it as a fast first pass, and check it against a tape measure on your own furniture
before you rely on it (see the test plan in the main README).
