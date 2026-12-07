/**
 * 纯 Node.js macOS 图标生成器（零原生依赖）。
 * 生成：
 * - build/icon.png (512x512)
 * - build/icon.icns (128/256/512/1024 嵌入 PNG 的标准 Apple ICNS)
 * - build/tray-iconTemplate.png (22x22) & @2x (44x44) — macOS 菜单栏单色自适应图标
 * - build/tray-active.png (22x22) & @2x (44x44) — 已连接状态翡翠绿图标
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.resolve(__dirname, '../build');
fs.mkdirSync(buildDir, { recursive: true });

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * 编码标准 Apple ICNS 容器（ic07=128, ic08=256, ic09=512, ic10=1024）
 */
function encodeICNS(entries) {
  const chunks = entries.map(({ type, png }) => {
    const header = Buffer.alloc(8);
    header.write(type, 0, 4, 'ascii');
    header.writeUInt32BE(png.length + 8, 4);
    return Buffer.concat([header, png]);
  });
  const totalLen = 8 + chunks.reduce((sum, c) => sum + c.length, 0);
  const fileHeader = Buffer.alloc(8);
  fileHeader.write('icns', 0, 4, 'ascii');
  fileHeader.writeUInt32BE(totalLen, 4);
  return Buffer.concat([fileHeader, ...chunks]);
}

function clamp(v, min = 0, max = 1) {
  return Math.max(min, Math.min(max, v));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function sdRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  const out = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inside = Math.min(Math.max(qx, qy), 0);
  return out + inside - r;
}

function pointInTri(px, py, ax, ay, bx, by, cx, cy) {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function inBolt(nx, ny, scale = 1) {
  const sx = nx / scale;
  const sy = ny / scale;
  const top = pointInTri(sx, sy, 0.09, -0.52, -0.35, 0.06, 0.06, 0.06);
  const bot = pointInTri(sx, sy, -0.09, 0.52, 0.35, -0.06, -0.06, -0.06);
  return top || bot;
}

/**
 * 渲染 macOS 应用图标（遵循 macOS Big Sur+ 规范：留约 10% 外边距以匹配系统 Dock 视觉大小）
 */
function renderAppIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const samples = size >= 512 ? 2 : 4;
  const palette = {
    c1: [255, 255, 255],
    c2: [236, 239, 244],
    border: [203, 209, 219],
    glyph: [24, 24, 27],
    ring: [226, 232, 240],
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rAcc = 0, gAcc = 0, bAcc = 0, aAcc = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const u = (x + (sx + 0.5) / samples) / size;
          const v = (y + (sy + 0.5) / samples) / size;
          const nx = u * 2 - 1;
          const ny = v * 2 - 1;

          // macOS App Icon 留白约 10%，圆角比例约 22.5%
          const dBox = sdRoundedBox(nx, ny, 0.80, 0.80, 0.36);
          const bgAlpha = 1 - smoothstep(-0.015, 0.015, dBox);

          if (bgAlpha > 0.001) {
            const grad = clamp(u * 0.45 + v * 0.75);
            let r = lerp(palette.c1[0], palette.c2[0], grad);
            let g = lerp(palette.c1[1], palette.c2[1], grad);
            let b = lerp(palette.c1[2], palette.c2[2], grad);

            const borderBand = 1 - smoothstep(0.0, 0.075, Math.abs(dBox + 0.035));
            r = lerp(r, palette.border[0], borderBand * 0.72);
            g = lerp(g, palette.border[1], borderBand * 0.72);
            b = lerp(b, palette.border[2], borderBand * 0.72);

            const dist = Math.hypot(nx, ny);
            const ringMask = Math.exp(-Math.pow((dist - 0.55) / 0.038, 2)) * 0.45;
            r = lerp(r, palette.ring[0], ringMask);
            g = lerp(g, palette.ring[1], ringMask);
            b = lerp(b, palette.ring[2], ringMask);

            if (inBolt(nx, ny, 0.9)) {
              r = palette.glyph[0];
              g = palette.glyph[1];
              b = palette.glyph[2];
            }

            rAcc += r * bgAlpha;
            gAcc += g * bgAlpha;
            bAcc += b * bgAlpha;
            aAcc += bgAlpha;
          }
        }
      }

      const total = samples * samples;
      const a = aAcc / total;
      const idx = (y * size + x) * 4;
      if (a > 0) {
        buf[idx] = Math.round(rAcc / aAcc);
        buf[idx + 1] = Math.round(gAcc / aAcc);
        buf[idx + 2] = Math.round(bAcc / aAcc);
        buf[idx + 3] = Math.round(a * 255);
      }
    }
  }
  return encodePNG(size, size, buf);
}

/**
 * 渲染 macOS 菜单栏图标：
 * - template: 纯黑透明矢量轮廓（配合 setTemplateImage(true) 自动反色）
 * - active: 翡翠绿 (#10a37f) 实心闪电，明确提示代理已接管
 */
function renderMenuBarIcon(size, mode) {
  const buf = Buffer.alloc(size * size * 4);
  const samples = 4;
  const color = mode === 'active' ? [16, 163, 127] : [0, 0, 0];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let aAcc = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const u = (x + (sx + 0.5) / samples) / size;
          const v = (y + (sy + 0.5) / samples) / size;
          const nx = u * 2 - 1;
          const ny = v * 2 - 1;

          // 外框圆角环 + 中央闪电（在 22pt 菜单栏中清晰锐利）
          const dOuter = sdRoundedBox(nx, ny, 0.78, 0.78, 0.36);
          const dInner = sdRoundedBox(nx, ny, 0.62, 0.62, 0.24);
          const ringAlpha = (1 - smoothstep(-0.04, 0.04, dOuter)) * smoothstep(-0.04, 0.04, dInner);
          const boltAlpha = inBolt(nx, ny, 1.08) ? 1 : 0;

          aAcc += mode === 'active'
            ? Math.max(ringAlpha * 0.55, boltAlpha)
            : Math.max(ringAlpha * 0.85, boltAlpha);
        }
      }
      const alpha = clamp(aAcc / (samples * samples));
      const idx = (y * size + x) * 4;
      if (alpha > 0.005) {
        buf[idx] = color[0];
        buf[idx + 1] = color[1];
        buf[idx + 2] = color[2];
        buf[idx + 3] = Math.round(alpha * 255);
      }
    }
  }
  return encodePNG(size, size, buf);
}

const icon128 = renderAppIcon(128);
const icon256 = renderAppIcon(256);
const icon512 = renderAppIcon(512);
const icon1024 = renderAppIcon(1024);

fs.writeFileSync(path.join(buildDir, 'icon.png'), icon512);
fs.writeFileSync(
  path.join(buildDir, 'icon.icns'),
  encodeICNS([
    { type: 'ic07', png: icon128 },
    { type: 'ic08', png: icon256 },
    { type: 'ic09', png: icon512 },
    { type: 'ic10', png: icon1024 },
  ])
);

fs.writeFileSync(path.join(buildDir, 'tray-iconTemplate.png'), renderMenuBarIcon(22, 'template'));
fs.writeFileSync(path.join(buildDir, 'tray-iconTemplate@2x.png'), renderMenuBarIcon(44, 'template'));
fs.writeFileSync(path.join(buildDir, 'tray-active.png'), renderMenuBarIcon(22, 'active'));
fs.writeFileSync(path.join(buildDir, 'tray-active@2x.png'), renderMenuBarIcon(44, 'active'));

console.log('Generated macOS Clashi icons (icon.icns + Retina MenuBar icons) in build/');
