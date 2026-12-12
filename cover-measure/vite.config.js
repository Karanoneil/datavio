import { defineConfig } from 'vite';
// HTTPS is required for camera + WebXR on phones. `npm run dev` serves on your LAN;
// for phone testing use the deployed HTTPS URL (see README).
export default defineConfig({ build: { target: 'es2022', chunkSizeWarningLimit: 1200 } });
