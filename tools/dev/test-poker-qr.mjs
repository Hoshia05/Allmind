import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeQr, qrSvg } from '../../public/xylem/poker-qr.js';

// ISO/IEC 18004 Table 9 for Version 1..12, ECC Level M
const VERSION_TABLE = [
  null,
  { size: 21, totalCw: 26, ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0, maxBytes: 14, align: [] },
  { size: 25, totalCw: 44, ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0, maxBytes: 26, align: [6, 18] },
  { size: 29, totalCw: 70, ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0, maxBytes: 42, align: [6, 22] },
  { size: 33, totalCw: 100, ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0, maxBytes: 62, align: [6, 26] },
  { size: 37, totalCw: 134, ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0, maxBytes: 84, align: [6, 30] },
  { size: 41, totalCw: 172, ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0, maxBytes: 106, align: [6, 34] },
  { size: 45, totalCw: 196, ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0, maxBytes: 122, align: [6, 22, 38] },
  { size: 49, totalCw: 242, ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39, maxBytes: 152, align: [6, 24, 42] },
  { size: 53, totalCw: 292, ecPerBlock: 22, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37, maxBytes: 180, align: [6, 26, 46] },
  { size: 57, totalCw: 346, ecPerBlock: 26, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44, maxBytes: 213, align: [6, 28, 50] },
  { size: 61, totalCw: 404, ecPerBlock: 30, g1Blocks: 1, g1Data: 50, g2Blocks: 4, g2Data: 51, maxBytes: 251, align: [6, 30, 54] },
  { size: 65, totalCw: 466, ecPerBlock: 22, g1Blocks: 6, g1Data: 36, g2Blocks: 2, g2Data: 37, maxBytes: 287, align: [6, 32, 58] },
];

// GF(256) tables with primitive polynomial 0x11D
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}
function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function bchSyndrome(val, gen, dataBits, totalBits) {
  let rem = val;
  for (let i = totalBits - 1; i >= totalBits - dataBits; i--) {
    if ((rem >> i) & 1) {
      rem ^= gen << (i - (totalBits - dataBits));
    }
  }
  return rem;
}

function maskFn(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: throw new Error(`bad mask ${mask}`);
  }
}

function buildFunctionMask(version, size) {
  const fn = new Uint8Array(size * size);
  const setFn = (r, c) => {
    if (r >= 0 && r < size && c >= 0 && c < size) fn[r * size + c] = 1;
  };
  // Finders + separators (8x8 corners, 8x8 at bottom-left, 8x8 at top-right)
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      setFn(r, c);
      setFn(r, size - 8 + c);
      setFn(size - 8 + r, c);
    }
  }
  // Timing
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i);
    setFn(i, 6);
  }
  // Dark module
  setFn(4 * version + 9, 8);
  // Format areas
  for (let i = 0; i < 9; i++) {
    setFn(8, i);
    setFn(i, 8);
  }
  for (let i = 0; i < 8; i++) {
    setFn(8, size - 8 + i);
  }
  for (let i = 0; i < 7; i++) {
    setFn(size - 7 + i, 8);
  }
  // Alignment patterns
  const align = VERSION_TABLE[version].align;
  for (const ar of align) {
    for (const ac of align) {
      if ((ar <= 8 && ac <= 8) || (ar <= 8 && ac >= size - 8) || (ar >= size - 8 && ac <= 8)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) setFn(ar + dr, ac + dc);
      }
    }
  }
  // Version info areas
  if (version >= 7) {
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        setFn(size - 11 + j, i);
        setFn(i, size - 11 + j);
      }
    }
  }
  return fn;
}

function parseSvgToMatrix(svg) {
  const vb = /viewBox="0 0 (\d+) (\d+)"/.exec(svg);
  assert.ok(vb, 'missing viewBox');
  const N = Number(vb[1]);
  assert.equal(Number(vb[2]), N, 'square viewBox');
  const pathMatch = /<path[^>]*\sd="([^"]+)"/.exec(svg);
  assert.ok(pathMatch, 'missing <path d="...">');
  const d = pathMatch[1];
  const quiet = 4;
  const size = N - quiet * 2;
  const mat = new Uint8Array(size * size);
  const re = /M(\d+) (\d+)h(\d+)v1h-(\d+)z/g;
  let m;
  while ((m = re.exec(d)) !== null) {
    const x = Number(m[1]) - quiet;
    const y = Number(m[2]) - quiet;
    const run = Number(m[3]);
    assert.equal(Number(m[4]), run, 'run mismatch in path');
    for (let dx = 0; dx < run; dx++) {
      assert.ok(x + dx >= 0 && x + dx < size && y >= 0 && y < size, 'module out of bounds');
      mat[y * size + (x + dx)] = 1;
    }
  }
  return { size, modules: mat };
}

function decodeAndVerifyQr(modules, size) {
  const version = (size - 17) / 4;
  assert.equal(version % 1, 0, 'valid size');
  const spec = VERSION_TABLE[version];
  assert.ok(spec, `version ${version} in table`);
  const get = (r, c) => modules[r * size + c];

  // Read both copies of format info
  // Copy 1: top-left: bits 14..0
  // (8,0)..(8,5), (8,7), (8,8), (7,8), (5,8)..(0,8)
  const fmtCoords1 = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  let fmt1 = 0;
  for (const [r, c] of fmtCoords1) fmt1 = (fmt1 << 1) | get(r, c);
  const fmt1Unmasked = fmt1 ^ 0x5412;
  assert.equal(bchSyndrome(fmt1Unmasked, 0x537, 5, 15), 0, 'format copy 1 BCH syndrome zero');

  // Copy 2: bottom-left (size-1..size-7, 8) + top-right (8, size-8..size-1)
  const fmtCoords2 = [
    [size - 1, 8], [size - 2, 8], [size - 3, 8], [size - 4, 8], [size - 5, 8], [size - 6, 8], [size - 7, 8],
    [8, size - 8], [8, size - 7], [8, size - 6], [8, size - 5], [8, size - 4], [8, size - 3], [8, size - 2], [8, size - 1],
  ];
  let fmt2 = 0;
  for (const [r, c] of fmtCoords2) fmt2 = (fmt2 << 1) | get(r, c);
  assert.equal(fmt2, fmt1, 'both format copies match');

  const eccLevel = (fmt1Unmasked >> 13) & 0b11;
  const mask = (fmt1Unmasked >> 10) & 0b111;
  assert.equal(eccLevel, 0b00, 'ECC Level M (00)');

  if (version >= 7) {
    let v1 = 0;
    let v2 = 0;
    for (let i = 5; i >= 0; i--) {
      for (let j = 2; j >= 0; j--) {
        v1 = (v1 << 1) | get(size - 11 + j, i);
        v2 = (v2 << 1) | get(i, size - 11 + j);
      }
    }
    assert.equal(v1, v2, 'both version info copies match');
    assert.equal(v1 >> 12, version, 'version bits match version');
    assert.equal(bchSyndrome(v1, 0x1f25, 6, 18), 0, 'version BCH syndrome zero');
  }

  // Extract bits in serpentine order
  const fnMask = buildFunctionMask(version, size);
  const bits = [];
  let dir = -1; // -1 = up, +1 = down
  let col = size - 1;
  while (col > 0) {
    if (col === 6) col--;
    for (let i = 0; i < size; i++) {
      const r = dir === -1 ? size - 1 - i : i;
      for (const c of [col, col - 1]) {
        if (!fnMask[r * size + c]) {
          const bit = get(r, c) ^ (maskFn(mask, r, c) ? 1 : 0);
          bits.push(bit);
        }
      }
    }
    col -= 2;
    dir *= -1;
  }

  // Group into codewords
  const codewords = [];
  for (let i = 0; i + 8 <= bits.length && codewords.length < spec.totalCw; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    codewords.push(b);
  }
  assert.equal(codewords.length, spec.totalCw, 'exact total codeword count');

  // De-interleave blocks
  const totalBlocks = spec.g1Blocks + spec.g2Blocks;
  const blocks = [];
  for (let i = 0; i < spec.g1Blocks; i++) blocks.push({ data: new Array(spec.g1Data), ec: new Array(spec.ecPerBlock) });
  for (let i = 0; i < spec.g2Blocks; i++) blocks.push({ data: new Array(spec.g2Data), ec: new Array(spec.ecPerBlock) });

  let idx = 0;
  const maxData = Math.max(spec.g1Data, spec.g2Data);
  for (let colIdx = 0; colIdx < maxData; colIdx++) {
    for (let b = 0; b < totalBlocks; b++) {
      if (colIdx < blocks[b].data.length) {
        blocks[b].data[colIdx] = codewords[idx++];
      }
    }
  }
  for (let colIdx = 0; colIdx < spec.ecPerBlock; colIdx++) {
    for (let b = 0; b < totalBlocks; b++) {
      blocks[b].ec[colIdx] = codewords[idx++];
    }
  }
  assert.equal(idx, spec.totalCw, 'consumed all codewords');

  // Check GF(256) Reed-Solomon syndromes == 0 for every block
  for (let b = 0; b < totalBlocks; b++) {
    const poly = [...blocks[b].data, ...blocks[b].ec];
    for (let j = 0; j < spec.ecPerBlock; j++) {
      const root = GF_EXP[j];
      let syn = 0;
      for (const coeff of poly) {
        syn = gfMul(syn, root) ^ coeff;
      }
      assert.equal(syn, 0, `RS syndrome[${j}] zero on V${version} block ${b}`);
    }
  }

  // Concatenate data bytes and decode Byte mode
  const dataBytes = [];
  for (const b of blocks) dataBytes.push(...b.data);
  const dataBits = [];
  for (const byte of dataBytes) {
    for (let i = 7; i >= 0; i--) dataBits.push((byte >> i) & 1);
  }

  const readBits = (offset, n) => {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | dataBits[offset + i];
    return v;
  };
  const mode = readBits(0, 4);
  assert.equal(mode, 0b0100, 'Byte mode 0100');
  const countBits = version <= 9 ? 8 : 16;
  const byteLen = readBits(4, countBits);
  const out = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) {
    out[i] = readBits(4 + countBits + i * 8, 8);
  }
  return new TextDecoder().decode(out);
}

test('ISO/IEC 18004 structural invariants across Versions 1..12', () => {
  for (let v = 1; v <= 12; v++) {
    const spec = VERSION_TABLE[v];
    // Pick a payload length that lands on version v
    const prevMax = v === 1 ? 0 : VERSION_TABLE[v - 1].maxBytes;
    const len = prevMax + 1;
    const text = 'A'.repeat(len);
    const res = encodeQr(text);
    assert.equal(res.version, v, `expected V${v} for ${len} bytes`);
    assert.equal(res.size, spec.size);
    assert.equal(res.modules.length, spec.size * spec.size);

    const get = (r, c) => res.modules[r * res.size + c];

    // 1. Finder patterns (7x7) + 1-module light separators
    for (const [fr, fc] of [[0, 0], [0, res.size - 7], [res.size - 7, 0]]) {
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 7; c++) {
          const border = r === 0 || r === 6 || c === 0 || c === 6;
          const inner = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          assert.equal(get(fr + r, fc + c), border || inner ? 1 : 0, `finder at (${fr},${fc}) (${r},${c})`);
        }
      }
    }
    // Separators
    for (let i = 0; i < 8; i++) {
      assert.equal(get(7, i), 0);
      assert.equal(get(i, 7), 0);
      assert.equal(get(7, res.size - 8 + i), 0);
      assert.equal(get(i, res.size - 8), 0);
      assert.equal(get(res.size - 8, i), 0);
      assert.equal(get(res.size - 8 + i, 7), 0);
    }

    // 2. Timing patterns
    for (let i = 8; i < res.size - 8; i++) {
      const expected = i % 2 === 0 ? 1 : 0;
      assert.equal(get(6, i), expected, `row timing at ${i}`);
      assert.equal(get(i, 6), expected, `col timing at ${i}`);
    }

    // 3. Dark module at (col=8, row=4V+9)
    assert.equal(get(4 * v + 9, 8), 1, 'dark module');

    // 4. Alignment patterns
    for (const ar of spec.align) {
      for (const ac of spec.align) {
        if ((ar <= 8 && ac <= 8) || (ar <= 8 && ac >= res.size - 8) || (ar >= res.size - 8 && ac <= 8)) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const expected = (Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0)) ? 1 : 0;
            assert.equal(get(ar + dr, ac + dc), expected, `align (${ar},${ac}) (${dr},${dc})`);
          }
        }
      }
    }

    // 5. Full round-trip decode & RS syndrome check
    const decoded = decodeAndVerifyQr(res.modules, res.size);
    assert.equal(decoded, text, `round-trip V${v}`);
  }
});

test('round-trip SVG -> matrix -> RS -> UTF-8 URL for all target URL classes', () => {
  const urls = [
    'https://a.co/t/',
    'https://poker.example.com/aNRwgy8yfYhe1234/',
    'https://desktop-streaming-pc.tail1a2b3c.ts.net/aNRwgy8yfYhe1234/',
    `https://long-tunnel-subdomain.example-streaming.ts.net/${'x'.repeat(148)}/aNRwgy8yfYhe1234/`, // 218+ bytes -> V10+
    'https://example.com/' + '한글'.repeat(10), // UTF-8 multibyte
    'M'.repeat(287), // Max V12 capacity
  ];

  for (const url of urls) {
    const svg = qrSvg(url);
    const { size, modules } = parseSvgToMatrix(svg);
    const decoded = decodeAndVerifyQr(modules, size);
    assert.equal(decoded, url, `SVG round-trip failed for length ${url.length}`);
  }
});

test('SVG contract, escaping, LRU cache, and input validation', () => {
  const url = 'https://poker.example.com/aNRwgy8yfYhe1234/';
  const svg1 = qrSvg(url, { label: '테스트 <QR> & "코드"' });
  const svg2 = qrSvg(url, { label: '테스트 <QR> & "코드"' });
  assert.equal(svg1, svg2, 'cached repeat returns identical string');

  assert.match(svg1, /^<svg[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg1, /viewBox="0 0 41 41"/); // V4 (33) + 4*2 = 41
  assert.match(svg1, /shape-rendering="crispEdges"/);
  assert.match(svg1, /role="img"/);
  assert.match(svg1, /aria-label="테스트 &lt;QR&gt; &amp; &quot;코드&quot;"/);
  assert.match(svg1, /<rect width="41" height="41" fill="#ffffff"\/>/);
  assert.equal((svg1.match(/<path /g) || []).length, 1, 'single merged <path>');
  assert.doesNotMatch(svg1.replace('http://www.w3.org/2000/svg', ''), /<script|http:\/\/|https:\/\//); // no embedded URLs or scripts

  // Evict cache (>8 entries) and verify still works
  for (let i = 0; i < 12; i++) {
    const s = qrSvg(`https://example.com/${i}`);
    const { size, modules } = parseSvgToMatrix(s);
    assert.equal(decodeAndVerifyQr(modules, size), `https://example.com/${i}`);
  }

  // Input validation
  assert.throws(() => encodeQr(''));
  assert.throws(() => encodeQr(null));
  assert.throws(() => encodeQr('A'.repeat(288)));
  assert.throws(() => qrSvg(''));
  assert.throws(() => qrSvg('A'.repeat(288)));
});
