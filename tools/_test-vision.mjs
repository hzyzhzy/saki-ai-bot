/**
 * 实测识图链路：现在 vision 配的是本地 qwen3.5-4b（18085），验证它真能出描述（2026-11-30）
 */
import { describeImageDetailed } from '../src/vision.js';

// 造一张 200x120 的 PNG（红底 + 一个白色方块）——不依赖任何图形库
import { deflateSync } from 'node:zlib';

function makePng(w, h) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    raw[row] = 0; // filter none
    for (let x = 0; x < w; x++) {
      const o = row + 1 + x * 3;
      const inBlock = x > w * 0.3 && x < w * 0.7 && y > h * 0.2 && y < h * 0.8;
      raw[o] = inBlock ? 255 : 200;
      raw[o + 1] = inBlock ? 255 : 40;
      raw[o + 2] = inBlock ? 255 : 40;
    }
  }
  const crcTable = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const t = Buffer.from(type, 'ascii');
    const body = Buffer.concat([t, data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const png = makePng(200, 120);
console.log('测试图：', png.length, '字节');
const t0 = Date.now();
const r = await describeImageDetailed(png, { prompt: '这张图里有什么？用一句话说。' });
console.log('耗时', ((Date.now() - t0) / 1000).toFixed(1) + 's');
console.log('model =', r.model, '| skipped =', r.skipped);
console.log('描述 =', JSON.stringify(String(r.text ?? '').slice(0, 200)));
