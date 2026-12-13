import { defineConfig } from 'vite';
import { STORE } from './src/config.js';

// App Clip wiring from src/config.js: Apple's domain file + Safari's App Clip banner.
// Nothing is emitted until the Apple IDs are filled in.
function appClip() {
  const { appleTeamId: team, appClipBundleId: clip, appStoreId: appId } = STORE;
  return {
    name: 'app-clip',
    generateBundle() {
      if (!team || !clip) return;
      this.emitFile({
        type: 'asset',
        fileName: '.well-known/apple-app-site-association',
        source: JSON.stringify({ appclips: { apps: [`${team}.${clip}`] }, applinks: { details: [] } }, null, 2),
      });
    },
    transformIndexHtml(html) {
      if (!appId || !clip) return html;
      return html.replace('</head>', `  <meta name="apple-itunes-app" content="app-id=${appId}, app-clip-bundle-id=${clip}, app-clip-display=card">\n</head>`);
    },
  };
}

// HTTPS is required for camera + WebXR on phones. `npm run dev` serves on your LAN;
// for phone testing use the deployed HTTPS URL (see README).
export default defineConfig({ plugins: [appClip()], build: { target: 'es2022', chunkSizeWarningLimit: 1200 } });
