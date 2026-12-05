'use strict';

/**
 * 把 build/icon-*.png 合成多尺寸 build/icon.ico
 * 使用 PNG-in-ICO 格式（Windows Vista 及以上原生支持）
 */
const fs = require('fs');
const path = require('path');

const buildDir = path.join(__dirname, '..', 'build');
const sizes = [16, 32, 48, 64, 128, 256];

const images = sizes
  .map((size) => {
    const file = path.join(buildDir, `icon-${size}.png`);
    if (!fs.existsSync(file)) return null;
    return { size, data: fs.readFileSync(file) };
  })
  .filter(Boolean);

if (!images.length) {
  console.error('找不到 icon-*.png，请先运行图标生成步骤');
  process.exit(1);
}

const count = images.length;
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(count, 4);

let offset = 6 + 16 * count;
const entries = [];
for (const img of images) {
  const e = Buffer.alloc(16);
  e.writeUInt8(img.size >= 256 ? 0 : img.size, 0); // width
  e.writeUInt8(img.size >= 256 ? 0 : img.size, 1); // height
  e.writeUInt8(0, 2);  // color count
  e.writeUInt8(0, 3);  // reserved
  e.writeUInt16LE(1, 4);   // planes
  e.writeUInt16LE(32, 6);  // bit count
  e.writeUInt32LE(img.data.length, 8);
  e.writeUInt32LE(offset, 12);
  offset += img.data.length;
  entries.push(e);
}

const ico = Buffer.concat([header, ...entries, ...images.map((i) => i.data)]);
const out = path.join(buildDir, 'icon.ico');
fs.writeFileSync(out, ico);
console.log('已生成', out, ico.length, 'bytes,', count, '个尺寸');
