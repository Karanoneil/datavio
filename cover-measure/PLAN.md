# CoverFit: product plan for scan-to-custom-cover (US, iPhone-first)

## 1. What goes wrong today when people buy a custom cover

| # | Customer pain (what actually happens) | Cost to you |
|---|---|---|
| 1 | **"Where do I measure from?"** Arm-to-arm outside or inside? Does depth include the back cushions? Each shop defines it differently. | Wrong sizes, so remakes |
| 2 | **Measuring a 9 ft sofa alone** with a tape that keeps slipping. They round, guess, or give up. | Abandoned carts |
| 3 | **Their sofa isn't a box.** Chaise, L-sectional, one-arm piece, rolled or flared arms, curved back, recliner, T-cushions. Forms ask for "width × depth × height". | Poor fit, so returns and bad reviews |
| 4 | **Fear of paying for a cover that won't fit.** Custom usually means non-returnable, so many never order. | Low conversion |
| 5 | **"Will this colour/pattern look right in my room?"** | Low conversion, colour returns |
| 6 | **Back-and-forth.** The shop emails "please send photos of the arms" and the order stalls for days. | Staff time, lost orders |
| 7 | **Price and fabric quantity unknown until a human quotes.** | Drop-off |

## 2. How CoverFit answers each one

| Pain | What the app does | Status |
|---|---|---|
| 1 Where to measure | Each size has a one-line "how to measure", shown as a labelled line on a 3-D model of *their* furniture | ✅ live |
| 2 Measuring alone | **3-D scan** (iPhone Pro LiDAR): walk round it once and every size is measured. Otherwise **photo + Letter sheet** (one person, ~2 min), **AR tape** (Android) or tape | ✅ upload of scans + photo + tape live; App Clip written, not yet built |
| 3 Odd shapes | Scan engine finds the footprint (rectangle / L / rounded / custom), **chaise side and size**, **one-arm / armless**, depth sections, and the outline side lengths. The 3-D preview rebuilds as a chaise sofa automatically | ✅ (sofa chaise/arms). Recliners, curved backs, T-cushions: see §5 |
| 4 Fit anxiety | Confidence on every size ("scan ✓", "check", "please tape-measure"); a 30-second **tape check** that confirms or corrects every size; the shop gets a **link to the scan** to verify before cutting | ✅ |
| 5 Look | Cover shown on their furniture in 360°, fabric swatches or upload their own, pattern scale, **"View in your room"** (AR Quick Look on iPhone) | ✅ |
| 6 Back-and-forth | One message carries: every size and its source, finished cover sizes with ease, the outline, chaise/arm notes, a 3-D picture and the scan link | ✅ |
| 7 Price | Fabric metres estimated instantly | ✅ metres; ❌ price ($/m and labour are yours to add) |

## 3. Customer journey (iPhone, US)

1. An ad or product page shows **"Scan your sofa – 60 seconds"** with a QR code / button.
2. **iPhone Pro** → App Clip opens → tap the sofa → walk round → Done → web app with all sizes.
   **Other iPhones / Android** → web app → choose sofa → photo + Letter sheet or tape (Android: AR tape).
   **Has a scanner app already** → "Upload a 3D scan" (GLB/OBJ/PLY/USDZ from Polycam, 3d Scanner App, Scaniverse).
3. Review the 3-D cover, pick a fabric, optionally tape-check one size.
4. Send: native share sheet → your WhatsApp/email (or your checkout once integrated).
5. Your team opens the scan link, checks it, and cuts.

## 4. Architecture

```
iPhone Pro (App Clip, ARKit LiDAR mesh) ──PLY──┐
Scanner apps (GLB/OBJ/PLY/USDZ) ──upload───────┤
                                               ▼
Web app (Vite + three.js, runs on any phone) ── analyze.js: floor, walls, clutter removal,
   │                                            orientation, sizes, outline, chaise, arms
   ├── POST /api/scans  (Netlify Function + Netlify Blobs: furniture-only mesh, unguessable id)
   ├── 3-D cover preview, AR Quick Look / GLB
   └── order message → WhatsApp / email / share sheet
```

Privacy: the web app uploads **only the furniture's points** (the room and photos stay on the phone). The App Clip uploads a ~2 m crop with no images.

## 5. Honest gaps and limits

- **Not validated on real scans yet.** Synthetic tests: ±2.5 cm with 1 cm noise, including L-sectionals at any rotation. Real LiDAR, soft fabric and dark velvet will be worse. Run the validation in §7 before advertising a number. "95 % accuracy" on a 200 cm sofa means ±10 cm, which is far looser than the ~2 cm a fitted cover needs. Quote **centimetres/inches**, not percent.
- **App Clip not compiled.** It needs a Mac, Xcode, the $99/yr developer account, and App Store review (typically 1–3 days).
- **Shapes not modelled in the 3-D preview yet:** recliners (moving footrest), curved/round sofas (the outline *is* measured and sent, but the preview stays rectangular), T-shaped cushions, wingback chairs, ottomans, U-shaped sectionals (detected as "custom" with the outline). Your pattern makers get the outline SVG for these.
- **Non-LiDAR iPhones cannot do a true 3-D scan** in a browser or app at cover-grade accuracy. Photo + Letter sheet is their best option (±1–2 % measured in tests).
- **No checkout/pricing.** Orders go by message. Shopify/WooCommerce integration is the next build if you sell there.
- **Scan storage has no expiry or admin page.** Add a retention policy (e.g. delete after 90 days) and say so in your privacy policy.

## 6. Roadmap

| Phase | What | Effort | Cost |
|---|---|---|---|
| **0 (now)** | Web app live: upload scan, photo, tape, AR (Android), 3-D preview, order message | Done | Netlify free tier |
| **1 (2–4 wks)** | Validate on 10+ real sofas/tables/chairs (§7); set WhatsApp/email + fabrics in `config.js`; your prices → instant quote | Your time + ~1–2 dev days | $0 |
| **2 (3–6 wks)** | Build and ship the App Clip (iOS dev with a Mac); QR on packaging and ads | ~1–2 weeks iOS dev | $99/yr + dev time |
| **3** | Shopify/Woo checkout with the measurement attached; staff review page for scans; retention policy | ~1–2 weeks | — |
| **4** | Recliner / curved / U-sectional preview models; cushion style options; learn corrections from your returns data | Ongoing | — |

## 7. Validation before you promise accuracy

1. Take 10 pieces (mix of 3-seat, sectional with chaise, loveseat, dining table, 2 chairs). Tape-measure each size twice; average.
2. Scan each one with a Pro iPhone (scanner app upload now, App Clip later), from two different starting points.
3. Record the difference for each size. Publish what you see: e.g. "95 % of sizes within 2 cm". Set **ease** (`EASE_CM`) and the tape-check thresholds from the worst cases.
4. Repeat for photo mode on a non-Pro iPhone.

## 8. Metrics to watch

- Measure → order conversion, by method (scan / photo / tape)
- Share of orders where staff changed a size after reviewing the scan
- Remake/return rate for fit, before vs after
- Share of US visitors on LiDAR iPhones (decides how much to invest in the App Clip)
