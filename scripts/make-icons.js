// Writes the PWA icons into public/icons/ as PNG files. No dependencies: the PNG encoder is below.
// Run with: node scripts/make-icons.js
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, '..', 'public', 'icons');

const BG = [0x0f, 0x11, 0x15]; // #0f1115
const ACCENT = [0x34, 0xd3, 0x99]; // #34d399
const SS = 3; // supersampling grid per pixel (3x3) for smooth edges

/* ---------- PNG encoding ---------- */

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([length, typeBuf, data, crc]);
}

/** rgba: Uint8Array of size*size*4 bytes, row-major. Returns PNG file bytes. */
function encodePng(size, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // no interlace

  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0; // filter type 0 (none)
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }

  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------- Drawing ---------- */

/**
 * Icon geometry, in pixels for an icon of `size`.
 * mode 'any': rounded square background (transparent corners), dumbbell 62% of the width.
 * mode 'maskable': full square background, dumbbell 50% of the width (inside the central 55%).
 */
function drawIcon(size, mode) {
  const rgba = new Uint8Array(size * size * 4);
  const maskable = mode === 'maskable';
  const L = size * (maskable ? 0.5 : 0.62); // dumbbell full length in px
  const cx = size / 2;
  const cy = size / 2;
  const radius = size * 0.22;

  // Dumbbell parts, in units of L from the centre, mirrored left/right:
  // [minDistanceFromCentre, maxDistanceFromCentre, halfHeight]
  const parts = [
    [0, 0.42, 0.05], // bar
    [0.3, 0.38, 0.28], // inner plate (taller)
    [0.4, 0.5, 0.18], // outer plate (shorter)
  ];

  const inDumbbell = (px, py) => {
    const ax = Math.abs((px - cx) / L);
    const ay = Math.abs((py - cy) / L);
    return parts.some(([lo, hi, h]) => ax >= lo && ax <= hi && ay <= h);
  };

  const inBackground = (px, py) => {
    if (maskable) return true;
    const qx = Math.min(Math.max(px, radius), size - radius);
    const qy = Math.min(Math.max(py, radius), size - radius);
    return Math.hypot(px - qx, py - qy) <= radius;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let inside = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS;
          const py = y + (sy + 0.5) / SS;
          if (!inBackground(px, py)) continue;
          const c = inDumbbell(px, py) ? ACCENT : BG;
          inside++;
          r += c[0];
          g += c[1];
          b += c[2];
        }
      }
      const i = (y * size + x) * 4;
      if (inside === 0) continue; // fully transparent
      rgba[i] = Math.round(r / inside);
      rgba[i + 1] = Math.round(g / inside);
      rgba[i + 2] = Math.round(b / inside);
      rgba[i + 3] = Math.round((255 * inside) / (SS * SS));
    }
  }
  return rgba;
}

/* ---------- Output ---------- */

const targets = [
  { file: 'icon-192.png', size: 192, mode: 'any' },
  { file: 'icon-512.png', size: 512, mode: 'any' },
  { file: 'icon-maskable-512.png', size: 512, mode: 'maskable' },
];

mkdirSync(outDir, { recursive: true });
for (const { file, size, mode } of targets) {
  const png = encodePng(size, drawIcon(size, mode));
  const target = path.join(outDir, file);
  writeFileSync(target, png);
  console.log(`Wrote ${target} (${png.length} bytes)`);
}
