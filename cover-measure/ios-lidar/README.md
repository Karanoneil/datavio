# CoverScan: the iPhone camera app and App Clip

**Status:** a complete Xcode project. GitHub Actions compiles it on every push (`.github/workflows/ios-build.yml`): `BUILD SUCCEEDED`, 0 warnings, arm64, App Clip embedded.
It has **not yet run on a real iPhone**. That needs your Apple developer account to sign it; see below.

## What the customer experiences

When they tap **Scan** (a link, QR code, NFC tag, or the button on your site), the App Clip card slides up. They tap **Open**. There is no install and no account, and the camera opens immediately.

| Phone | What happens |
|---|---|
| iPhone 12 Pro or newer **Pro** (LiDAR) | **3D scan.** Tap the furniture, walk around it for 30–60 s while a ring fills and a live mesh appears, then tap Done. The mesh, with no photos, is uploaded and CoverFit opens with every size measured, chaise/arms/L-shape detected, and the cover shown on it in 3D. |
| Any other iPhone (iOS 17+) | **AR tape.** For each size, aim the crosshair at one end and tap, then at the other end and tap, watching the live distance. CoverFit then opens with the sizes filled in. |
| Anyone, from the **More ways** menu | Switch between scan and AR tape, choose sofa, table or chair, or jump to the web app for **photo, video or upload** or **type sizes**. |

## Project layout

```
project.yml            XcodeGen spec: app "CoverScan" + App Clip "CoverScanClip"
App/CoverScanApp.swift  @main of the full app
Clip/CoverScanClipApp.swift  @main of the App Clip (reads ?type= from the invocation URL)
Shared/Config.swift     web URL, upload limits, furniture types and size keys (same as the web app)
Shared/RootView.swift   picks LiDAR scan or AR tape, "More ways" menu
Shared/LidarScan.swift  LiDAR scanning flow (aim → walk round → upload)
Shared/ARMeasure.swift  AR tape flow (crosshair raycast, live distance)
Shared/PLYWriter.swift  mesh capture, crop to the furniture, binary PLY, upload
```

## Build and run it yourself (Mac with Xcode 16+)

```bash
brew install xcodegen
cd cover-measure/ios-lidar
xcodegen generate          # creates CoverScan.xcodeproj
open CoverScan.xcodeproj
```

1. In both targets → *Signing & Capabilities*, choose your team. If `com.coverfit.*` is taken, change the bundle IDs in `project.yml` (keep the clip as `<app id>.Clip`).
2. Plug in an iPhone and run the **CoverScan** scheme to test the scan and AR tape. To test the clip, run the **CoverScanClip** scheme.
3. Set `Config.webAppURL` in `Shared/Config.swift` if your site is not `coverfit-measure.netlify.app`.

## Publish the App Clip (so "Scan" opens the camera from a link)

1. **Apple Developer Program**, $99/year.
2. **Website file.** Create `public/.well-known/apple-app-site-association` with:
   ```json
   { "appclips": { "apps": ["TEAMID.com.coverfit.CoverScan.Clip"] }, "applinks": { "details": [] } }
   ```
   Replace TEAMID with your team ID, then redeploy.
3. **App Store Connect.**
   - Upload the build (Xcode → Product → Archive).
   - Create the default App Clip experience.
   - Add an advanced experience for `https://<your-domain>/scan`.
4. **Web app.** Set `appClipURL: 'https://<your-domain>/scan'` in `src/config.js` and redeploy. On iPhones the big **Scan my furniture** button then opens the camera directly. Until then it opens the chooser: video, photos, upload or type sizes.
5. Before review, test with *Settings → Developer → App Clips Testing → Local Experiences* on the phone.

## What it sends

- **LiDAR:** a binary PLY mesh of the furniture area only: a 2.2 m circle, up to 1.6 m high, in metres, Y up, ≤ 4.4 MB (it is thinned to points if bigger). Sent to `POST /api/scans` with the headers `x-source: appclip` and `x-lidar: 1`, then the app opens `/?scan=<id>`.
- **AR tape:** no upload. It opens `/?type=sofa&width=…&depth=…&src=ar`.
- No photos and no personal data.

## Honest limits

- **Accuracy is not yet proven on real furniture.** On synthetic LiDAR scans with 1 cm noise, the engine measures every size to within about 2 cm. Before promising "95%" to customers, do a tape comparison on about 10 real sofas.
- **Hard surfaces.** Dark velvet, black leather, glossy surfaces, throws, and sofas pushed against a wall scan less well. Sizes the engine is unsure of are marked "check", and the customer can tape them.
- **AR tape on non-LiDAR iPhones** is usually within 1–3 cm on clear edges, but it depends on tapping the right point. It is less precise on soft, rounded arms.
- **Signing and App Store review** need your Apple account. CI only proves that it compiles.
