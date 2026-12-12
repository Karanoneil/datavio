// Video → the sharpest still frames, spread over the clip, ready to measure on.
// The customer records one walk-around video (with the Letter/A4 sheet on the furniture);
// we keep ~12 frames from different angles so each size can be measured on the best view.

const SAMPLE_W = 320; // sharpness is judged on a small copy (fast)
const OUT_MAX = 2400; // kept frames are stored at up to this size (sheet edges stay crisp)

function waitFor(el, ev, ms = 8000) {
  return new Promise((res, rej) => {
    const t = setTimeout(() => { cleanup(); rej(new Error(`Video ${ev} timed out`)); }, ms);
    const ok = () => { cleanup(); res(); };
    const bad = () => { cleanup(); rej(new Error('This video could not be read in the browser. Try recording again with the normal camera (not slow-mo / cinematic).')); };
    const cleanup = () => { clearTimeout(t); el.removeEventListener(ev, ok); el.removeEventListener('error', bad); };
    el.addEventListener(ev, ok, { once: true });
    el.addEventListener('error', bad, { once: true });
  });
}

/** Variance of the Laplacian: higher = sharper (motion blur and focus hunting score low). */
export function sharpness(gray, w, h) {
  let sum = 0, sum2 = 0, n = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const l = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w];
    sum += l; sum2 += l * l; n++;
  }
  const m = sum / n;
  return sum2 / n - m * m;
}

/**
 * @param {File|Blob} file video
 * @param {{count?: number, onProgress?: (p: number) => void}} o
 * @returns {Promise<{frames: {blob: Blob, url: string, t: number, score: number}[], duration: number}>}
 */
export async function extractFrames(file, { count = 12, onProgress } = {}) {
  const src = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto'; v.crossOrigin = 'anonymous';
  v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
  v.src = src;
  try {
    await waitFor(v, 'loadeddata', 15000);
    // iOS Safari only paints frames after playback has started once
    try { await v.play(); v.pause(); } catch { /* autoplay blocked: seeking still works on most browsers */ }
    const duration = v.duration;
    if (!Number.isFinite(duration) || duration <= 0) throw new Error('Could not read the video length.');
    if (duration < 2) throw new Error('That video is very short — record 20–60 seconds walking slowly around the furniture.');
    const vw = v.videoWidth, vh = v.videoHeight;
    if (!vw || !vh) throw new Error('This video could not be decoded here.');

    const sw = SAMPLE_W, sh = Math.round(SAMPLE_W * vh / vw);
    const small = document.createElement('canvas'); small.width = sw; small.height = sh;
    const sctx = small.getContext('2d', { willReadFrequently: true });
    const N = Math.min(90, Math.max(count * 3, Math.round(duration * 3)));
    const cands = [];
    for (let i = 0; i < N; i++) {
      const t = Math.min(duration - 0.05, (i + 0.5) * duration / N);
      v.currentTime = t;
      await waitFor(v, 'seeked');
      sctx.drawImage(v, 0, 0, sw, sh);
      const px = sctx.getImageData(0, 0, sw, sh).data;
      const g = new Float32Array(sw * sh);
      for (let k = 0; k < sw * sh; k++) g[k] = (0.299 * px[4 * k] + 0.587 * px[4 * k + 1] + 0.114 * px[4 * k + 2]) / 255;
      cands.push({ t, score: sharpness(g, sw, sh) });
      onProgress?.(0.8 * (i + 1) / N);
    }
    // best frame in each of `count` time slices → different angles, all sharp
    const picks = [];
    const per = Math.max(1, Math.floor(cands.length / count));
    for (let s = 0; s < cands.length; s += per) {
      const slice = cands.slice(s, s + per);
      picks.push(slice.reduce((a, b) => (b.score > a.score ? b : a)));
    }
    const best = Math.max(...picks.map((p) => p.score));
    const kept = picks.filter((p) => p.score > best * 0.2).slice(0, count); // drop badly blurred slices

    const scale = Math.min(1, OUT_MAX / Math.max(vw, vh));
    const big = document.createElement('canvas');
    big.width = Math.round(vw * scale); big.height = Math.round(vh * scale);
    const bctx = big.getContext('2d');
    const frames = [];
    for (let i = 0; i < kept.length; i++) {
      v.currentTime = kept[i].t;
      await waitFor(v, 'seeked');
      bctx.drawImage(v, 0, 0, big.width, big.height);
      const blob = await new Promise((r) => big.toBlob(r, 'image/jpeg', 0.92));
      frames.push({ blob, url: URL.createObjectURL(blob), t: kept[i].t, score: kept[i].score });
      onProgress?.(0.8 + 0.2 * (i + 1) / kept.length);
    }
    return { frames, duration };
  } finally {
    v.removeAttribute('src'); v.load();
    URL.revokeObjectURL(src);
  }
}
