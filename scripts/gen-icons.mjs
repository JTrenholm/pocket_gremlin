import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const PALETTE = {
  '.': [0x13, 0x12, 0x10, 0xff], // dark charcoal paperback background
  B: [0x24, 0x22, 0x1e, 0xff], // subtle dark beanie / rim
  H: [0x33, 0x30, 0x2a, 0xff], // beanie cuff highlight
  G: [0x4a, 0xde, 0x80, 0xff], // bright gremlin skin / pointy ears
  D: [0x22, 0xc5, 0x5e, 0xff], // shaded gremlin skin
  M: [0x09, 0x09, 0x08, 0xff], // black bandit domino mask
  E: [0xf5, 0x9e, 0x0b, 0xff], // sharp amber eyes
  W: [0xea, 0xe6, 0xdc, 0xff], // cheeky toothy grin / eye glint
  L: [0xd9, 0x77, 0x06, 0xff], // amber loot glint / corner accent
};

const GRID = [
  '................',
  '.BBBBBBBBBBBBBB.',
  '.B....HHHH....B.',
  '.B...HHHHHH...B.',
  '.B..BBBBBBBB..B.',
  '.B..GGGGGGGG..B.',
  '.BGGMWEMMWEMGGB.',
  '.B.DMMMGGMMMD.B.',
  '.B..GGGGGGGG..B.',
  '.B..GMWMMWMG..B.',
  '.B...DDDDDD.E.B.',
  '.B..BHHHHB.LELB.',
  '.B..BBBBBB.LLLB.',
  '.B..BBBBBB.LL.B.',
  '.BBBBBBBBBBBBBB.',
  '................',
];

if (GRID.length !== 16 || GRID.some((row) => row.length !== 16)) {
  throw new Error('Icon pixel grid must be strictly 16x16.');
}

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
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

function encodePng(size) {
  const scale = size / 16;
  if (!Number.isInteger(scale) || scale <= 0) {
    throw new Error(`Icon size ${size} must be a positive multiple of 16.`);
  }

  const rowStride = 1 + size * 4;
  const raw = Buffer.alloc(size * rowStride);

  for (let y = 0; y < size; y += 1) {
    const srcRow = GRID[Math.floor(y / scale)];
    const rowOffset = y * rowStride;
    raw[rowOffset] = 0x00; // PNG filter type 0 (None)
    for (let x = 0; x < size; x += 1) {
      const ch = srcRow[Math.floor(x / scale)];
      const rgba = PALETTE[ch] ?? PALETTE['.'];
      const pxOffset = rowOffset + 1 + x * 4;
      raw[pxOffset] = rgba[0];
      raw[pxOffset + 1] = rgba[1];
      raw[pxOffset + 2] = rgba[2];
      raw[pxOffset + 3] = rgba[3];
    }
  }

  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth 8
  ihdr[9] = 6; // color type 6 (RGBA)
  ihdr[10] = 0; // compression 0
  ihdr[11] = 0; // filter 0
  ihdr[12] = 0; // interlace 0

  const idat = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

const publicDir = path.resolve(process.cwd(), 'public');
fs.mkdirSync(publicDir, { recursive: true });

for (const size of [192, 512]) {
  const outPath = path.join(publicDir, `icon-${size}.png`);
  const png = encodePng(size);
  fs.writeFileSync(outPath, png);
  console.log(`Generated ${path.relative(process.cwd(), outPath)} (${png.length} bytes)`);
}
