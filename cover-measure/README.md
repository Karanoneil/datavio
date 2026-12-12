# CoverFit: measure furniture with a phone and preview the cover in 3D

A phone web app for a covers business. The customer picks **Sofa, Dining table or Dining chair**,
measures it with their phone, sees a **360° 3D model with your fabric on it**, and sends you the
sizes. It works in the browser, so there's nothing to install, and it can be opened from your
website, a QR code, WhatsApp, or embedded in a mini-app.

## How customers measure

The home page has **one big "Scan my furniture" button**:
- **On iPhone, once the App Clip is published** (`appClipURL` in `src/config.js`), it opens the camera straight away. Pro models get a LiDAR 3D scan; other iPhones get AR tape. See `ios-lidar/README.md`.
- **Until then, or on other phones,** it opens a chooser (sofa, table or chair) with the best method for that phone first: AR tape (Android), video walk-around, photos, uploading a 3D scan, or typing sizes.

A single **Upload** button takes anything: a 3D scan (GLB/OBJ/PLY/USDZ/STL), a video, or photos. Videos are turned into the 12 sharpest frames in the browser, with no upload and no outside service, and the customer marks sizes on them. 3D scans that come in tilted or upside down are levelled automatically by finding the floor. Photo-made scans with no real size, such as KIRI, Luma or photogrammetry, are detected; the customer enters **one** tape size and every other size is scaled from it.

| Method | Phones | What the customer does | Expected accuracy |
|---|---|---|---|
| **3D scan** | iPhone 12 Pro or newer **Pro** (LiDAR): our App Clip (`ios-lidar/`, opened from a link, no install) or any scanner app (Polycam, 3d Scanner App, Scaniverse) → Upload. Photo-based scans (KIRI, Luma) from any phone also work, with one tape size for scale | Walk round the furniture once. Every size is measured, plus the footprint outline, chaise side and size, arms, and L/rounded shapes. A 30-second tape check confirms or corrects all sizes | ±1–2.5 cm on synthetic scans with 1 cm noise. **Not yet validated on real scans** (see PLAN.md §7) |
| **AR tape** | Android + Chrome (ARCore phones), and every iPhone inside the CoverScan App Clip | Point the camera, tap two points. Each size is taken 3×; the app keeps the middle value and asks for another if readings disagree by >2%. | typically ±1–3% at 1–3 m (depends on phone and lighting) |
| **Photo or video + A4 sheet** | **All phones, including iPhone** | Tape 1 or 2 A4/Letter sheets flat on the furniture, take one photo, tap the sheet corners and the two ends. Corners snap to the paper edges automatically. | the app **shows its own ± for every photo**; ±0.5–1.6% in tests with 2 sheets / 1 sheet |
| **Tape measure** | All | Type the numbers in. | best (±0.5 cm) |

Every size is tagged with where it came from (3D scan / AR / photo / tape / *not measured*), and
that tag goes into the order you receive. You'll always know which numbers to double-check.

### Why there's no credit-card reference
The maths was tested on simulated phone photos. A credit card (8.5 cm) used to measure a 2 m
sofa magnifies every 1-pixel tap error about 25×, giving ±25% or worse. An A4 sheet with
automatic edge snapping gives ±1–1.6%; two sheets side by side give ±0.5–0.8%. So the app
only offers A4 and Letter sheets.

### Why the cover preview is built from measurements (not the raw scan)
A cover maker needs the key sizes and the outline, not a lumpy mesh. The scan is *measured*
(`src/scan/analyze.js`), and the 3D cover is rebuilt from those sizes (including a chaise or a
one-arm end), so what the customer sees **is** the size you'll cut. The raw scan stays linked in
the order (`?scan=<id>`) so your team can check it.

## What the customer gets
- Live 3D preview that updates as they measure: rotate 360°, pinch-zoom, sizes labelled on the model.
- Your fabric catalogue (colours/patterns or your own fabric photos), shown at real pattern scale.
- Toggle **Cover on / off** to compare.
- **View in your room**: Quick Look on iPhone; a `.glb` 3D file download on Android/desktop.
- **Send measurements** to you: share sheet (WhatsApp, email…) with a picture of the 3D model
  attached, or a WhatsApp/email link, with a reference code like `CF-7K2QX`.

What you receive per item: each measured size in cm and inches with its source and accuracy,
the **finished cover size** (measured + 2 cm ease), and a **fabric estimate** in metres
(for quoting, not a cutting plan).

## 1. Brand it (5 minutes)
Edit **`src/config.js`**: shop name, tagline, WhatsApp number (digits with country code),
email, and your fabric list. To use real fabric photos, put square, tileable images in
`public/fabrics/` and reference them as `image: '/fabrics/your-file.jpg'` with `repeatCm`.

## 2. Run it on your computer
```bash
cd cover-measure
npm install
npm test          # 14 checks of the measurement maths
npm run dev       # opens on http://localhost:5173
```
Phones need **HTTPS** for the camera and AR, so test on a phone with the deployed link (step 3).

## 3. Put it online (free)
The app is a static site: `npm run build` creates a `dist/` folder.
- **Netlify (easiest):** go to app.netlify.com/drop and drag the `dist` folder onto the page.
  You get an `https://…netlify.app` link straight away. Add your own domain later if you want.
- **Vercel / Cloudflare Pages / GitHub Pages:** root directory `cover-measure`,
  build command `npm run build`, output directory `dist`.

Then put the link (or a QR code of it) on product pages: “Not sure of your size? Measure with your phone.”

## 4. Prove the accuracy yourself before launch
Don't rely on anyone's claims, mine included. This takes about an hour:
1. Pick 3 sofas, 2 tables and 3 chairs. Measure every size with a steel tape. That's your truth.
2. Measure each size again with **AR** (Android) and with **Photo** (iPhone and Android),
   following the on-screen tips.
3. In a spreadsheet: error % = |app − tape| ÷ tape. Your target is ≤5% on every size (≥95% accurate).
4. If photo results show ±>3% in red or amber, use 2 sheets and stand closer. If AR readings
   keep disagreeing, add light and move slower.

## Honest limits
- **iPhone has no web AR.** Safari doesn't support WebXR, so iPhone users use Photo mode
  (just as accurate when the sheet is placed well) or the optional LiDAR app.
- Photo mode measures accurately **only on the plane the sheet is on**. Each size's
  instructions say where to tape the sheet. Measuring across different depths in one photo will be wrong.
- Soft, rounded furniture has no sharp edge. Expect ±1 cm of “where does the arm end”,
  whatever the method.
- Shapes covered: straight sofas (1–4 seat cushions), rectangular/oval/round tables, dining chairs.
  L-shaped/corner sofas and recliners need extra dimension sets (a natural next step).
- AR tape and phone camera behaviour can't be tested in a cloud browser. They were written to
  the WebXR standard, but test them on your own Android phone (step 4).

## Files
```
src/config.js         your shop settings (edit this)
src/geometry.js       measurement maths: homography, edge snapping, accuracy estimate
src/furniture.js      sizes per furniture type, checks, cover size + fabric estimate
src/models.js         3D models built from sizes, fabric patterns
src/viewer.js         360° viewer, labels, GLB/USDZ export
src/ar-measure.js     AR tape (WebXR, Android Chrome)
src/photo-measure.js  photo + sheet measuring (all phones)
src/main.js           screens and order sending
src/scan/analyze.js   3D scan → sizes, outline, chaise/arms (pure JS, unit-tested)
src/scan/scan-ui.js   scan review screen: load GLB/OBJ/PLY/STL/USDZ, tape check, outline SVG
netlify/functions/    /api/scans: stores furniture-only scans (Netlify Blobs)
PLAN.md               product plan: customer pain points, roadmap, validation, costs
test/                 automated tests (npm test)
ios-lidar/            iPhone LiDAR App Clip (written, not yet compiled) + setup guide
```
