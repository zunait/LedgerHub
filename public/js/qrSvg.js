(function () {
  // Minimal zero-dependency QR Code SVG generator (ISO/IEC 18004, Byte mode, ECC-L, Versions 1-6)
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255];

  function gfMul(a, b) {
    return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGenerator(ecCount) {
    let poly = [1];
    for (let i = 0; i < ecCount; i += 1) {
      const next = new Array(poly.length + 1).fill(0);
      for (let j = 0; j < poly.length; j += 1) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
      }
      poly = next;
    }
    return poly;
  }

  function rsCompute(data, ecCount) {
    const gen = rsGenerator(ecCount);
    const out = new Array(data.length + ecCount).fill(0);
    for (let i = 0; i < data.length; i += 1) out[i] = data[i];
    for (let i = 0; i < data.length; i += 1) {
      const coef = out[i];
      if (coef !== 0) {
        for (let j = 0; j < gen.length; j += 1) {
          out[i + j] ^= gfMul(gen[j], coef);
        }
      }
    }
    return out.slice(data.length);
  }

  // Versions 1-6 ECC-L specs: [size, dataBytes, ecBytesPerBlock, blocks, alignmentCenters]
  const SPECS = {
    1: [21, 19, 7, 1, []],
    2: [25, 34, 10, 1, [6, 18]],
    3: [29, 55, 15, 1, [6, 22]],
    4: [33, 80, 20, 1, [6, 26]],
    5: [37, 108, 26, 1, [6, 30]],
    6: [41, 136, 18, 2, [6, 34]],
  };

  function encodeBits(bytes, version) {
    const [, dataCap, ecPerBlock, blocks] = SPECS[version];
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i -= 1) bits.push((val >>> i) & 1);
    };
    pushBits(0b0100, 4); // Byte mode
    pushBits(bytes.length, 8);
    for (const b of bytes) pushBits(b, 8);
    const maxBits = dataCap * 8;
    pushBits(0, Math.min(4, maxBits - bits.length));
    while (bits.length % 8 !== 0) bits.push(0);
    const padBytes = [0xec, 0x11];
    let p = 0;
    while (bits.length < maxBits) {
      pushBits(padBytes[p % 2], 8);
      p += 1;
    }
    const data = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
      data.push(byte);
    }

    const blockSize = Math.floor(data.length / blocks);
    const dataBlocks = [];
    const ecBlocks = [];
    for (let b = 0; b < blocks; b += 1) {
      const slice = data.slice(b * blockSize, (b + 1) * blockSize);
      dataBlocks.push(slice);
      ecBlocks.push(rsCompute(slice, ecPerBlock));
    }

    const codewords = [];
    for (let i = 0; i < blockSize; i += 1) {
      for (let b = 0; b < blocks; b += 1) codewords.push(dataBlocks[b][i]);
    }
    for (let i = 0; i < ecPerBlock; i += 1) {
      for (let b = 0; b < blocks; b += 1) codewords.push(ecBlocks[b][i]);
    }
    return codewords;
  }

  function makeFormatBits(mask) {
    const data = (0b01 << 3) | mask; // ECC-L = 01
    let d = data << 10;
    for (let i = 14; i >= 10; i -= 1) {
      if ((d >>> i) & 1) d ^= 0x537 << (i - 10);
    }
    return ((data << 10) | d) ^ 0x5412;
  }

  function buildMatrix(text) {
    const bytes = new TextEncoder().encode(String(text || ''));
    let version = 1;
    while (version <= 6 && bytes.length + 2 > SPECS[version][1]) version += 1;
    if (version > 6) version = 6;

    const [size, , , , alignCenters] = SPECS[version];
    const grid = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
    const fixed = Array.from({ length: size }, () => new Uint8Array(size));

    const setFixed = (r, c, v) => {
      if (r >= 0 && r < size && c >= 0 && c < size) {
        grid[r][c] = v ? 1 : 0;
        fixed[r][c] = 1;
      }
    };

    const drawFinder = (top, left) => {
      for (let dr = -1; dr <= 7; dr += 1) {
        for (let dc = -1; dc <= 7; dc += 1) {
          const r = top + dr;
          const c = left + dc;
          if (r < 0 || r >= size || c < 0 || c >= size) continue;
          const on =
            dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 &&
            (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setFixed(r, c, on);
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    for (let i = 8; i < size - 8; i += 1) {
      setFixed(6, i, i % 2 === 0);
      setFixed(i, 6, i % 2 === 0);
    }

    for (const r0 of alignCenters) {
      for (const c0 of alignCenters) {
        if ((r0 < 9 && c0 < 9) || (r0 < 9 && c0 > size - 10) || (r0 > size - 10 && c0 < 9)) continue;
        for (let dr = -2; dr <= 2; dr += 1) {
          for (let dc = -2; dc <= 2; dc += 1) {
            const on = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
            setFixed(r0 + dr, c0 + dc, on);
          }
        }
      }
    }

    setFixed(size - 8, 8, 1); // Dark module

    // Reserve format strips
    for (let i = 0; i <= 8; i += 1) {
      if (!fixed[8][i]) fixed[8][i] = 1;
      if (!fixed[i][8]) fixed[i][8] = 1;
    }
    for (let i = size - 8; i < size; i += 1) {
      fixed[8][i] = 1;
      fixed[i][8] = 1;
    }

    const codewords = encodeBits(bytes.slice(0, SPECS[version][1] - 2), version);
    const bitStream = [];
    for (const cw of codewords) {
      for (let i = 7; i >= 0; i -= 1) bitStream.push((cw >>> i) & 1);
    }

    let bitIdx = 0;
    let upward = true;
    for (let col = size - 1; col >= 1; col -= 2) {
      if (col === 6) col -= 1;
      for (let i = 0; i < size; i += 1) {
        const r = upward ? size - 1 - i : i;
        for (let dx = 0; dx < 2; dx += 1) {
          const c = col - dx;
          if (!fixed[r][c]) {
            const rawBit = bitIdx < bitStream.length ? bitStream[bitIdx] : 0;
            bitIdx += 1;
            const maskBit = (r + c) % 2 === 0 ? 1 : 0; // Mask 0
            grid[r][c] = rawBit ^ maskBit;
          }
        }
      }
      upward = !upward;
    }

    const fmt = makeFormatBits(0);
    for (let i = 0; i <= 5; i += 1) grid[8][i] = (fmt >>> (14 - i)) & 1;
    grid[8][7] = (fmt >>> 8) & 1;
    grid[8][8] = (fmt >>> 7) & 1;
    grid[7][8] = (fmt >>> 6) & 1;
    for (let i = 9; i <= 14; i += 1) grid[14 - i][8] = (fmt >>> (14 - i)) & 1;

    for (let i = 0; i < 8; i += 1) grid[8][size - 1 - i] = (fmt >>> i) & 1;
    for (let i = 0; i < 7; i += 1) grid[size - 1 - i][8] = (fmt >>> (14 - i)) & 1;

    return { size, grid };
  }

  function createQrSvg(text, displaySize = 188) {
    const { size, grid } = buildMatrix(text);
    const pad = 2;
    const total = size + pad * 2;
    const parts = [];
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (grid[r][c] === 1) parts.push(`M${c + pad},${r + pad}h1v1h-1z`);
      }
    }
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${total} ${total}`);
    svg.setAttribute('width', String(displaySize));
    svg.setAttribute('height', String(displaySize));
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Scannable loan confirmation QR code');
    svg.style.display = 'block';
    svg.style.borderRadius = '12px';
    svg.style.background = '#FFFFFF';

    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', parts.join(''));
    path.setAttribute('fill', '#0F172A');
    svg.appendChild(path);
    return svg;
  }

  window.LedgerQr = { createQrSvg };
})();
