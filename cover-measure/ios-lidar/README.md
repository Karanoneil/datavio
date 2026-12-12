# CoverScan: iPhone LiDAR capture (App Clip)

**Status: written without Xcode. Not compiled or run yet.** Expect a few small compile fixes on the first build.
The web side it talks to (`/api/scans`, `?scan=<id>`, the PLY reader and the measuring engine) is built and tested.

## What the customer experiences

1. They tap a link (your site, an email, an SMS), scan a QR code, or tap an NFC tag. An **App Clip card** slides up. They tap **Open**: no App Store, no install, no account.
2. The camera opens. They point at the sofa and tap it once.
3. They walk slowly round it for 30–60 seconds. A ring fills as each side is seen, and a live mesh shows what has been captured.
4. They tap **Done**. Only the furniture area is uploaded (a ~2 m circle and up to 1.6 m high), as a 3-D mesh with **no camera photos**. Safari then opens CoverFit, which:
   - measures every size,
   - detects a chaise, one-arm pieces and L-shapes,
   - shows the cover on their furniture in 3-D,
   - lets them check any size with a tape before ordering.

On iPhones **without LiDAR** (every non-Pro model), the clip skips scanning and opens the web app's photo/tape flow instead.

## Why an App Clip and not just a web link

Safari on iPhone has no WebXR and no access to the LiDAR depth sensor. A plain web link cannot do a real 3-D scan on an iPhone. An App Clip is the closest thing to "a link that opens the camera": it launches instantly from a URL with nothing to install.

| | App Clip (this) | Web link only | Ask customer to use a free scanner app (Polycam / 3d Scanner App) |
|---|---|---|---|
| Real 3-D scan on iPhone | ✅ (Pro models) | ❌ | ✅ (Pro models) |
| Customer hassle | Lowest: tap, scan, done | Lowest, but photo/tape only | Install an app, export a file, upload it |
| Your cost | $99/yr Apple dev + a Mac + a few days of iOS dev | $0 | $0 |
| Works today | After build + App Store review | ✅ | ✅ (upload already works in CoverFit) |

**Recommendation:** go live now with the web app. "Upload a 3D scan" already works with the free scanner apps, and photo/tape covers everyone else. Build the App Clip next, once you see how many customers have Pro iPhones.

## Build steps (needs a Mac with Xcode 16+ and an iPhone 12 Pro or newer Pro)

1. **Apple Developer Program**: $99/year, at developer.apple.com.
2. **Full app first.** Apple only allows an App Clip inside a regular app.
   - Xcode → New Project → iOS App (SwiftUI), name `CoverScan`, iOS 17+.
   - Replace the generated Swift file with `CoverScanApp.swift`, and set `webAppURL` to your domain.
   - Info.plist: `NSCameraUsageDescription` = "Scan your furniture to measure it for a cover".
   - Required device capability: `arkit`. Don't require LiDAR; the code handles phones without it.
3. **Add the App Clip target.** File → New → Target → App Clip. Add `CoverScanApp.swift` to that target too: the same code runs in both. Remove the `@main` from one of the targets, or give each its own tiny `App` struct.
   - Keep the clip under Apple's size limit (currently 15 MB for iOS 17+). This code is tiny.
4. **Associated Domains.** On both targets, add `appclips:coverfit-measure.netlify.app` (or your own domain).
5. **Website file.** Create `public/.well-known/apple-app-site-association` (no extension; served as JSON):
   ```json
   { "appclips": { "apps": ["TEAMID.com.yourshop.CoverScan.Clip"] },
     "applinks": { "details": [] } }
   ```
   Replace `TEAMID` and the bundle ID with yours. Redeploy the site.
6. **App Store Connect.**
   - Upload the build.
   - Create the **default App Clip experience** (header image, "Scan" button).
   - Add an **advanced experience** for `https://<your-domain>/scan` so QR codes and links open the clip.
7. **In the web app**, set `appClipURL: 'https://<your-domain>/scan?type=sofa'` in `src/config.js`. The home page then shows **Start iPhone scan**. Optionally add this to `index.html` to get Safari's App Clip banner:
   ```html
   <meta name="apple-itunes-app" content="app-id=YOUR_APP_ID, app-clip-bundle-id=com.yourshop.CoverScan.Clip, app-clip-display=card">
   ```
8. **Test.** Use Xcode's "App Clip Local Experiences" (Settings → Developer on the phone) to test the link before review.

## What it sends

- A binary PLY mesh of the cropped area: metres, Y up, ≤ 4.4 MB. If the mesh is bigger, it is thinned to a point cloud.
- Headers: `x-source: appclip`, `x-lidar: 1`.
- The server stores it under an unguessable 32-character ID and returns it. The clip then opens `https://<domain>/?scan=<id>`.

## Honest limits

- **Accuracy.** LiDAR mesh noise is typically about 1 cm. Our engine measured synthetic scans with 1 cm noise to within ~2 cm on every size. **Real scans have not been tested yet.** Do the 10-sofa tape comparison in the main README before promising a number to customers.
- **Soft, hidden shapes.** Soft cushions, rolled arms and throws change shape. Dark velvet or black leather and shiny surfaces scan poorly, and LiDAR can't see under a sofa or behind it if it is against a wall. The web app marks those sizes "check" and offers a 30-second tape check, which corrects every size.
- **Device support.** Only iPhone 12 Pro / Pro Max and newer **Pro** models (and iPad Pro) have LiDAR. Everyone else gets photo/tape.
