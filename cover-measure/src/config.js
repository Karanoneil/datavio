// ✏️ EDIT THIS FILE to brand the app for your shop. Nothing else needs changing.
export const STORE = {
  name: 'CoverFit',
  tagline: 'Measure your furniture. See your cover. Order a perfect fit.',
  // Orders are sent here. WhatsApp: full international number, digits only (e.g. 919812345678).
  whatsapp: '',
  email: '',
  // Your fabric catalogue. pattern: plain | stripes | check | herringbone | floral
  // Or give `image: '/fabrics/velvet-navy.jpg'` (put the file in public/fabrics/) plus `repeatCm`.
  fabrics: [
    { id: 'linen-oat', name: 'Linen – Oat', color: '#d9cdb8', pattern: 'plain' },
    { id: 'velvet-navy', name: 'Velvet – Navy', color: '#22304f', pattern: 'plain' },
    { id: 'cotton-grey', name: 'Cotton – Slate', color: '#6b7280', pattern: 'herringbone', accent: '#9ca3af' },
    { id: 'stripe-sea', name: 'Stripe – Sea', color: '#e8eef2', pattern: 'stripes', accent: '#2b6a8f' },
    { id: 'check-sage', name: 'Check – Sage', color: '#c9d3bf', pattern: 'check', accent: '#6d7f5c' },
    { id: 'floral-rose', name: 'Floral – Rose', color: '#f3e6e4', pattern: 'floral', accent: '#b5566b' },
  ],
  // iPhone LiDAR capture: your App Clip / app link (see ios-lidar/README.md). Leave '' until it is live;
  // customers can still upload a scan from a free scanner app (3d Scanner App, Polycam, Scaniverse).
  appClipURL: '',      // e.g. 'https://coverfit-measure.netlify.app/scan'
  appleTeamId: '',     // developer.apple.com → Membership, e.g. 'A1B2C3D4E5'
  appClipBundleId: '', // e.g. 'com.yourshop.CoverScan.Clip'
  appStoreId: '',      // optional: numeric Apple ID of the full app, shows Safari's App Clip banner
  defaultRepeatCm: 25, // real-world size of one pattern repeat
};
