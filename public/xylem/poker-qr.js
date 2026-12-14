// Pure-JS ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level M, Versions 1..12).
// Zero external dependencies; runs identically in Node and browser.

const VERSIONS = [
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

const UTF8 = new TextEncoder();

// GF(256) with primitive polynomial 0x11D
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

const rsGenCache = new Map();
function rsGenerator(degree) {
  let gen = rsGenCache.get(degree);
  if (gen) return gen;
  gen = new Uint8Array(degree + 1);
  gen[0] = 1;
  for (let i = 0; i < degree; i++) {
    const root = GF_EXP[i];
    for (let j = i + 1; j >= 1; j--) {
      gen[j] = gen[j] ^ gfMul(gen[j - 1], root);
    }
  }
  rsGenCache.set(degree, gen);
  return gen;
}

function rsRemainder(data, ecCount) {
  const gen = rsGenerator(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const factor = res[i];
    if (factor !== 0) {
      for (let j = 0; j <= ecCount; j++) {
        res[i + j] ^= gfMul(gen[j], factor);
      }
    }
  }
  return res.slice(data.length);
}

function bchFormat(mask) {
  const data = (0b00 << 3) | (mask & 0b111); // ECC Level M = 00
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function bchVersion(version) {
  let rem = version << 12;
  for (let i = 17; i >= 12; i--) {
    if ((rem >> i) & 1) rem ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | rem;
}

function maskCond(mask, r, c) {
  switch (mask) {
    case 0: return ((r + c) & 1) === 0;
    case 1: return (r & 1) === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (((r >> 1) + Math.floor(c / 3)) & 1) === 0;
    case 5: return ((r * c) & 1) + ((r * c) % 3) === 0;
    case 6: return ((((r * c) & 1) + ((r * c) % 3)) & 1) === 0;
    case 7: return ((((r + c) & 1) + ((r * c) % 3)) & 1) === 0;
    default: return false;
  }
}

function penaltyScore(modules, size) {
  let score = 0;
  // Rule 1: adjacent runs >= 5 in rows and cols
  for (let r = 0; r < size; r++) {
    let runColor = modules[r * size];
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      const v = modules[r * size + c];
      if (v === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = v;
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c++) {
    let runColor = modules[c];
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      const v = modules[r * size + c];
      if (v === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = v;
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 same-color blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r * size + c];
      if (
        v === modules[r * size + c + 1] &&
        v === modules[(r + 1) * size + c] &&
        v === modules[(r + 1) * size + c + 1]
      ) {
        score += 3;
      }
    }
  }

  // Rule 3: finder-like 1011101 with 4 light modules on either side
  for (let r = 0; r < size; r++) {
    for (let c = 0; c <= size - 11; c++) {
      const rowOff = r * size + c;
      if (
        modules[rowOff] === 1 && modules[rowOff + 1] === 0 && modules[rowOff + 2] === 1 &&
        modules[rowOff + 3] === 1 && modules[rowOff + 4] === 1 && modules[rowOff + 5] === 0 &&
        modules[rowOff + 6] === 1 && modules[rowOff + 7] === 0 && modules[rowOff + 8] === 0 &&
        modules[rowOff + 9] === 0 && modules[rowOff + 10] === 0
      ) score += 40;
      if (
        modules[rowOff] === 0 && modules[rowOff + 1] === 0 && modules[rowOff + 2] === 0 &&
        modules[rowOff + 3] === 0 && modules[rowOff + 4] === 1 && modules[rowOff + 5] === 0 &&
        modules[rowOff + 6] === 1 && modules[rowOff + 7] === 1 && modules[rowOff + 8] === 1 &&
        modules[rowOff + 9] === 0 && modules[rowOff + 10] === 1
      ) score += 40;
    }
  }
  for (let c = 0; c < size; c++) {
    for (let r = 0; r <= size - 11; r++) {
      const idx = (k) => modules[(r + k) * size + c];
      if (
        idx(0) === 1 && idx(1) === 0 && idx(2) === 1 && idx(3) === 1 && idx(4) === 1 &&
        idx(5) === 0 && idx(6) === 1 && idx(7) === 0 && idx(8) === 0 && idx(9) === 0 && idx(10) === 0
      ) score += 40;
      if (
        idx(0) === 0 && idx(1) === 0 && idx(2) === 0 && idx(3) === 0 && idx(4) === 1 &&
        idx(5) === 0 && idx(6) === 1 && idx(7) === 1 && idx(8) === 1 && idx(9) === 0 && idx(10) === 1
      ) score += 40;
    }
  }

  // Rule 4: dark module ratio deviation from 50%
  let dark = 0;
  const total = size * size;
  for (let i = 0; i < total; i++) dark += modules[i];
  const pct = (dark * 100) / total;
  const prev5 = Math.floor(Math.abs(pct - 50) / 5);
  score += prev5 * 10;
  return score;
}

function buildBaseMatrix(version, spec) {
  const size = spec.size;
  const modules = new Uint8Array(size * size);
  const isFn = new Uint8Array(size * size);

  const setFn = (r, c, v) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r * size + c] = v;
    isFn[r * size + c] = 1;
  };

  // Finders + 1-module light separators
  const placeFinder = (fr, fc) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        if (r < 0 || r > 6 || c < 0 || c > 6) {
          setFn(fr + r, fc + c, 0);
        } else {
          const border = r === 0 || r === 6 || c === 0 || c === 6;
          const inner = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          setFn(fr + r, fc + c, border || inner ? 1 : 0);
        }
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Alignment patterns
  for (const ar of spec.align) {
    for (const ac of spec.align) {
      if ((ar <= 8 && ac <= 8) || (ar <= 8 && ac >= size - 8) || (ar >= size - 8 && ac <= 8)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
          setFn(ar + dr, ac + dc, dark ? 1 : 0);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    const v = i % 2 === 0 ? 1 : 0;
    setFn(6, i, v);
    setFn(i, 6, v);
  }

  // Dark module
  setFn(4 * version + 9, 8, 1);

  // Reserve format info areas
  for (let i = 0; i < 9; i++) {
    if (!isFn[8 * size + i]) setFn(8, i, 0);
    if (!isFn[i * size + 8]) setFn(i, 8, 0);
  }
  for (let i = 0; i < 8; i++) setFn(8, size - 8 + i, 0);
  for (let i = 0; i < 7; i++) setFn(size - 7 + i, 8, 0);

  // Version info (V >= 7)
  if (version >= 7) {
    const vBits = bchVersion(version);
    let bitIdx = 17;
    for (let i = 5; i >= 0; i--) {
      for (let j = 2; j >= 0; j--) {
        const bit = (vBits >> bitIdx--) & 1;
        setFn(size - 11 + j, i, bit);
        setFn(i, size - 11 + j, bit);
      }
    }
  }

  return { modules, isFn };
}

function writeFormat(modules, size, mask) {
  const fmt = bchFormat(mask);
  const c1 = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  const c2 = [
    [size - 1, 8], [size - 2, 8], [size - 3, 8], [size - 4, 8], [size - 5, 8], [size - 6, 8], [size - 7, 8],
    [8, size - 8], [8, size - 7], [8, size - 6], [8, size - 5], [8, size - 4], [8, size - 3], [8, size - 2], [8, size - 1],
  ];
  for (let i = 0; i < 15; i++) {
    const bit = (fmt >> (14 - i)) & 1;
    modules[c1[i][0] * size + c1[i][1]] = bit;
    modules[c2[i][0] * size + c2[i][1]] = bit;
  }
}

export function encodeQr(text) {
  if (typeof text !== 'string' || text.length === 0) {
    throw new RangeError('QR input must be a non-empty string');
  }
  const bytes = UTF8.encode(text);
  if (bytes.length > 287) {
    throw new RangeError(`QR input exceeds Version 12-M capacity (287 bytes): got ${bytes.length}`);
  }

  let version = 1;
  while (version <= 12 && bytes.length > VERSIONS[version].maxBytes) version++;
  const spec = VERSIONS[version];

  // Encode data bits (Byte mode 0100 + 8/16-bit count + UTF-8 bytes)
  const totalDataCw = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
  const totalDataBits = totalDataCw * 8;
  const bits = [];
  const pushBits = (val, width) => {
    for (let i = width - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);

  // Terminator (up to 4 zero bits)
  const termLen = Math.min(4, totalDataBits - bits.length);
  for (let i = 0; i < termLen; i++) bits.push(0);
  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCw = new Uint8Array(totalDataCw);
  for (let i = 0; i < bits.length / 8; i++) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i * 8 + j];
    dataCw[i] = byte;
  }
  // Alternate pad bytes 0xEC, 0x11
  let padIdx = bits.length / 8;
  for (let k = 0; padIdx < totalDataCw; k++, padIdx++) {
    dataCw[padIdx] = (k & 1) === 0 ? 0xec : 0x11;
  }

  // Split into blocks and compute Reed-Solomon EC codewords
  const blocks = [];
  let offset = 0;
  for (let i = 0; i < spec.g1Blocks; i++) {
    const d = dataCw.slice(offset, offset + spec.g1Data);
    offset += spec.g1Data;
    blocks.push({ data: d, ec: rsRemainder(d, spec.ecPerBlock) });
  }
  for (let i = 0; i < spec.g2Blocks; i++) {
    const d = dataCw.slice(offset, offset + spec.g2Data);
    offset += spec.g2Data;
    blocks.push({ data: d, ec: rsRemainder(d, spec.ecPerBlock) });
  }

  // Interleave data codewords, then EC codewords
  const codewords = new Uint8Array(spec.totalCw);
  let cwIdx = 0;
  const maxDataLen = Math.max(spec.g1Data, spec.g2Data);
  for (let i = 0; i < maxDataLen; i++) {
    for (const b of blocks) {
      if (i < b.data.length) codewords[cwIdx++] = b.data[i];
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const b of blocks) {
      codewords[cwIdx++] = b.ec[i];
    }
  }

  // Place data bits in serpentine order and pick best mask
  const { modules: base, isFn } = buildBaseMatrix(version, spec);
  const size = spec.size;
  const totalBits = codewords.length * 8;

  let bestMask = 0;
  let bestScore = Infinity;
  let bestModules = null;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = new Uint8Array(base);
    let bitPos = 0;
    let dir = -1;
    let col = size - 1;
    while (col > 0) {
      if (col === 6) col--;
      for (let i = 0; i < size; i++) {
        const r = dir === -1 ? size - 1 - i : i;
        for (const c of [col, col - 1]) {
          if (!isFn[r * size + c]) {
            const rawBit = bitPos < totalBits ? (codewords[bitPos >> 3] >> (7 - (bitPos & 7))) & 1 : 0;
            bitPos++;
            candidate[r * size + c] = rawBit ^ (maskCond(mask, r, c) ? 1 : 0);
          }
        }
      }
      col -= 2;
      dir *= -1;
    }
    writeFormat(candidate, size, mask);
    const score = penaltyScore(candidate, size);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestModules = candidate;
    }
  }

  return { version, size, modules: bestModules };
}

function escAttr(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const SVG_CACHE = new Map();
const MAX_CACHE = 8;

export function qrSvg(text, opts = {}) {
  const quiet = Number.isInteger(opts.quiet) && opts.quiet >= 0 ? opts.quiet : 4;
  const label = opts.label ?? '팀 카드 참가 QR 코드';
  const key = `${quiet}\0${label}\0${text}`;
  const hit = SVG_CACHE.get(key);
  if (hit !== undefined) {
    // Refresh LRU order
    SVG_CACHE.delete(key);
    SVG_CACHE.set(key, hit);
    return hit;
  }

  const { size, modules } = encodeQr(text);
  const n = size + quiet * 2;
  let d = '';
  for (let y = 0; y < size; y++) {
    let x = 0;
    while (x < size) {
      if (modules[y * size + x] === 1) {
        let run = 1;
        while (x + run < size && modules[y * size + x + run] === 1) run++;
        d += `M${x + quiet} ${y + quiet}h${run}v1h-${run}z`;
        x += run;
      } else {
        x++;
      }
    }
  }

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" ` +
    `shape-rendering="crispEdges" role="img" aria-label="${escAttr(label)}">` +
    `<rect width="${n}" height="${n}" fill="#ffffff"/>` +
    `<path fill="#000000" d="${d}"/></svg>`;

  if (SVG_CACHE.size >= MAX_CACHE) {
    const oldest = SVG_CACHE.keys().next().value;
    SVG_CACHE.delete(oldest);
  }
  SVG_CACHE.set(key, svg);
  return svg;
}
