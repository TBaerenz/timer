import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// Standard CRC32 table for valid PNG chunks
const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter: None
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function mix(a, b, t) {
  return a + (b - a) * t;
}

function sdfRoundRect(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - (hw - r);
  const dy = Math.abs(py - cy) - (hh - r);
  const mx = Math.max(dx, 0);
  const my = Math.max(dy, 0);
  return Math.hypot(mx, my) + Math.min(Math.max(dx, dy), 0) - r;
}

function sdfSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = clamp01((pax * bax + pay * bay) / (bax * bax + bay * bay));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function renderIcon(size, { maskable = false, rounded = true } = {}) {
  const buf = Buffer.alloc(size * size * 4);
  const cx = size / 2;
  const cy = size / 2;
  const scale = maskable ? 0.68 : rounded ? 0.84 : 0.92;
  const ringRadius = (size * 0.36) * (scale / 0.84);
  const strokeWidth = Math.max(size * 0.068 * (scale / 0.84), size <= 24 ? 2.2 : 3);
  const halfStroke = strokeWidth / 2;
  const cornerRadius = rounded ? size * 0.225 : 0;
  const aa = Math.max(1.0, size * 0.008);

  // Arc from 12 o'clock (-PI/2) clockwise 270 degrees to 9 o'clock (PI)
  const arcStart = -Math.PI / 2;
  const arcEnd = Math.PI; // 270° clockwise sweep
  const capStartX = cx + Math.cos(arcStart) * ringRadius;
  const capStartY = cy + Math.sin(arcStart) * ringRadius;
  const capEndX = cx + Math.cos(arcEnd) * ringRadius;
  const capEndY = cy + Math.sin(arcEnd) * ringRadius;

  // Clock hands
  const hand1Len = ringRadius * 0.56;
  const hand2Len = ringRadius * 0.44;
  const hand2Angle = Math.PI * 0.19; // ~4 o'clock
  const handWidth = Math.max(size * 0.044 * (scale / 0.84), size <= 24 ? 1.5 : 2.2);
  const handHalf = handWidth / 2;
  const dotRadius = Math.max(size * 0.036 * (scale / 0.84), size <= 24 ? 1.2 : 2);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;

      // Background mask
      let bgAlpha = 1;
      if (rounded && !maskable) {
        const dRect = sdfRoundRect(px, py, cx, cy, size / 2, size / 2, cornerRadius);
        bgAlpha = clamp01(0.5 - dRect / aa);
      }

      if (bgAlpha <= 0) {
        continue;
      }

      // Subtle radial dark obsidian background
      const distNorm = Math.min(1, Math.hypot(px - cx, py - cy * 0.88) / (size * 0.72));
      let r = mix(24, 9, distNorm);
      let g = mix(28, 11, distNorm);
      let b = mix(38, 15, distNorm);

      // Subtle inner border glow for rounded icons
      if (rounded && !maskable && size >= 48) {
        const dEdge = Math.abs(sdfRoundRect(px, py, cx, cy, size / 2 - 1, size / 2 - 1, cornerRadius - 1));
        const borderAlpha = clamp01(0.5 - dEdge / Math.max(1.2, size * 0.006)) * 0.12;
        r = mix(r, 255, borderAlpha);
        g = mix(g, 255, borderAlpha);
        b = mix(b, 255, borderAlpha);
      }

      // Track ring
      const dCenter = Math.hypot(px - cx, py - cy);
      const dRing = Math.abs(dCenter - ringRadius) - halfStroke;
      const trackAlpha = clamp01(0.5 - dRing / aa) * 0.16;
      r = mix(r, 240, trackAlpha);
      g = mix(g, 245, trackAlpha);
      b = mix(b, 255, trackAlpha);

      // Active gradient arc (270 deg clockwise from 12 o'clock to 9 o'clock)
      let angle = Math.atan2(py - cy, px - cx);
      if (angle < -Math.PI / 2) {
        angle += Math.PI * 2;
      }
      const inArc = angle >= arcStart && angle <= arcEnd;
      const dCapStart = Math.hypot(px - capStartX, py - capStartY) - halfStroke;
      const dCapEnd = Math.hypot(px - capEndX, py - capEndY) - halfStroke;
      const dArc = inArc ? dRing : Math.min(dCapStart, dCapEnd);
      const arcAlpha = clamp01(0.5 - dArc / aa);
      if (arcAlpha > 0) {
        const t = clamp01((px / size) * 0.55 + (py / size) * 0.45);
        // Cool sky-cyan (#38bdf8) to indigo-violet (#818cf8)
        const ar = mix(56, 129, t);
        const ag = mix(189, 140, t);
        const ab = mix(248, 248, t);
        r = mix(r, ar, arcAlpha);
        g = mix(g, ag, arcAlpha);
        b = mix(b, ab, arcAlpha);
      }

      // Hands (skip tiny second hand detail at 16px only if cramped; keep crisp!)
      const dHand1 = sdfSegment(px, py, cx, cy, cx, cy - hand1Len) - handHalf;
      const dHand2 =
        size >= 24
          ? sdfSegment(
              px,
              py,
              cx,
              cy,
              cx + Math.cos(hand2Angle) * hand2Len,
              cy + Math.sin(hand2Angle) * hand2Len,
            ) - handHalf * 0.88
          : 999;
      const handsAlpha = clamp01(0.5 - Math.min(dHand1, dHand2) / aa);
      if (handsAlpha > 0) {
        r = mix(r, 248, handsAlpha);
        g = mix(g, 250, handsAlpha);
        b = mix(b, 252, handsAlpha);
      }

      // Center accent dot
      const dDot = dCenter - dotRadius;
      const dotAlpha = clamp01(0.5 - dDot / aa);
      if (dotAlpha > 0) {
        r = mix(r, 56, dotAlpha);
        g = mix(g, 189, dotAlpha);
        b = mix(b, 248, dotAlpha);
      }

      const idx = (y * size + x) * 4;
      buf[idx] = Math.round(r);
      buf[idx + 1] = Math.round(g);
      buf[idx + 2] = Math.round(b);
      buf[idx + 3] = Math.round(bgAlpha * 255);
    }
  }

  return encodePng(size, size, buf);
}

function writePng(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, data);
  console.log(`Generated ${filePath} (${data.length} bytes)`);
}

writePng('public/pwa-192x192.png', renderIcon(192, { maskable: false, rounded: true }));
writePng('public/pwa-512x512.png', renderIcon(512, { maskable: false, rounded: true }));
writePng('public/pwa-maskable-512x512.png', renderIcon(512, { maskable: true, rounded: false }));
writePng('public/apple-touch-icon.png', renderIcon(180, { maskable: false, rounded: false }));

writePng('extension/icons/icon-16.png', renderIcon(16, { maskable: false, rounded: true }));
writePng('extension/icons/icon-48.png', renderIcon(48, { maskable: false, rounded: true }));
writePng('extension/icons/icon-128.png', renderIcon(128, { maskable: false, rounded: true }));
