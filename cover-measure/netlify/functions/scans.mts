// Scan storage for CoverFit.
//   POST /api/scans        body = the 3-D scan file (PLY / OBJ / GLB / USDZ), ≤ 4.5 MB
//                          headers: x-filename (optional), x-source ("appclip" | "web"), x-lidar ("1"|"0")
//                          → 201 { id, url }
//   GET  /api/scans/:id    → the file
//
// Scans show the inside of customers' homes, so: no listing endpoint, ids are random
// 128-bit values (the link is the key), uploads are type-checked and rate limited.
import { getStore } from '@netlify/blobs';
import type { Config, Context } from '@netlify/functions';

const MAX_BYTES = 4.5 * 1024 * 1024; // Netlify buffered-request limit for binary bodies

const TYPES: Record<string, string> = {
  ply: 'application/octet-stream',
  obj: 'text/plain',
  glb: 'model/gltf-binary',
  usdz: 'model/vnd.usdz+zip',
};

/** Recognise the file from its first bytes — never trust the name alone. */
function sniff(buf: Uint8Array, name: string): string | null {
  const head = new TextDecoder().decode(buf.slice(0, 64));
  if (head.startsWith('ply')) return 'ply';
  if (head.startsWith('glTF')) return 'glb';
  if (buf[0] === 0x50 && buf[1] === 0x4b) return 'usdz'; // zip container
  if (/\.obj$/i.test(name) && /^(#|v |o |g |mtllib|vn |vt )/m.test(new TextDecoder().decode(buf.slice(0, 4096)))) return 'obj';
  return null;
}

export default async (req: Request, context: Context) => {
  const store = getStore('scans');

  if (req.method === 'GET') {
    const id = context.params.id;
    if (!id || !/^[a-f0-9]{32}$/.test(id)) return new Response('Not found', { status: 404 });
    const entry = await store.getWithMetadata(id, { type: 'stream' });
    if (entry === null) return new Response('Not found', { status: 404 });
    const meta = entry.metadata as { ext?: string; filename?: string; lidar?: boolean; source?: string };
    return new Response(entry.data, {
      headers: {
        'content-type': TYPES[meta.ext ?? ''] ?? 'application/octet-stream',
        'content-disposition': `inline; filename="scan-${id.slice(0, 8)}.${meta.ext ?? 'bin'}"`,
        'x-scan-ext': meta.ext ?? '',
        'x-scan-lidar': meta.lidar ? '1' : '0',
        'x-scan-source': meta.source ?? '',
        'cache-control': 'private, max-age=3600',
      },
    });
  }

  if (req.method === 'POST') {
    const len = Number(req.headers.get('content-length') ?? '0');
    if (len > MAX_BYTES) return Response.json({ error: 'Scan is too large (max 4.5 MB). Crop it to the furniture.' }, { status: 413 });
    const buf = new Uint8Array(await req.arrayBuffer());
    if (buf.byteLength === 0) return Response.json({ error: 'Empty upload' }, { status: 400 });
    if (buf.byteLength > MAX_BYTES) return Response.json({ error: 'Scan is too large (max 4.5 MB).' }, { status: 413 });
    const filename = (req.headers.get('x-filename') ?? 'scan').slice(0, 120);
    const ext = sniff(buf, filename);
    if (!ext) return Response.json({ error: 'Not a 3-D scan file (PLY, OBJ, GLB or USDZ expected).' }, { status: 415 });

    const id = crypto.randomUUID().replace(/-/g, '');
    await store.set(id, buf.buffer, {
      metadata: {
        ext,
        filename,
        bytes: buf.byteLength,
        source: req.headers.get('x-source') === 'appclip' ? 'appclip' : 'web',
        lidar: req.headers.get('x-lidar') === '1',
        createdAt: new Date().toISOString(),
      },
    });
    const origin = new URL(req.url).origin;
    return Response.json({ id, url: `${origin}/?scan=${id}` }, { status: 201 });
  }

  return new Response('Method not allowed', { status: 405 });
};

export const config: Config = {
  path: ['/api/scans', '/api/scans/:id'],
  method: ['GET', 'POST'],
  rateLimit: { action: 'rate_limit', aggregateBy: ['ip', 'domain'], windowSize: 60, windowLimit: 30 },
};
