// Minimal PNG encoder for exact RGBA byte output. canvas.toBlob('image/png')
// (and putImageData/getImageData) round-trip through Chrome's premultiplied-
// alpha internal pixel storage, which is lossy for any pixel whose alpha
// isn't 255 — empirically confirmed only ~alpha/255 distinct levels survive
// per color channel. That silently corrupts discrete data like labPBR's
// specular metal index (byte 234 vs 235 = a different metal) whenever a
// pixel also carries a custom emission value. This bypasses canvas/toBlob
// entirely so the bytes written are exactly the bytes given.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = new TextEncoder().encode(type);
  const body = new Uint8Array(typeBytes.length + data.length);
  body.set(typeBytes, 0);
  body.set(data, typeBytes.length);

  const out = new Uint8Array(4 + body.length + 4);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  out.set(body, 4);
  view.setUint32(4 + body.length, crc32(body), false);
  return out;
}

function concatBytes(parts) {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/**
 * Encodes exact RGBA bytes as an (uncompressed-filter, 8-bit, non-
 * interlaced) PNG. `rgba` is a Uint8Array/Uint8ClampedArray of length
 * width*height*4. Returns an ArrayBuffer.
 */
export async function encodeExactPng(width, height, rgba) {
  const stride = width * 4;
  const raw = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;  // filter type: None
    raw.set(rgba.subarray(y * stride, y * stride + stride), rowStart + 1);
  }

  // 'deflate' here is the zlib (RFC 1950) format PNG's IDAT requires —
  // not 'deflate-raw' (RFC 1951, no wrapper) or 'gzip'.
  const compressedStream = new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'));
  const compressed = new Uint8Array(await new Response(compressedStream).arrayBuffer());

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // color type: RGBA
  ihdr[10] = 0;  // compression method
  ihdr[11] = 0;  // filter method
  ihdr[12] = 0;  // interlace method

  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const png = concatBytes([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', new Uint8Array(0)),
  ]);

  return png.buffer;
}
