// Reads a nonogram screenshot with plain image processing: grid lines -> clue strips -> template matching. No AI.
// Images here are { g: Uint8Array luma, w, h }. A grid is { x, y, cell, cols, rows } in image pixels.
export const GLYPH = 16; // glyphs are GLYPH x GLYPH, scaled to full height and centred

export function toGray({ data, width, height }) {
  const g = new Uint8Array(width * height);
  for (let i = 0; i < g.length; i++) g[i] = data[i * 4] * 0.299 + data[i * 4 + 1] * 0.587 + data[i * 4 + 2] * 0.114;
  return { g, w: width, h: height };
}

// ---------- grid ----------

/** Positions of long straight edges. vertical=true finds vertical lines and returns their x. */
function findLines({ g, w, h }, vertical, threshold) {
  const along = vertical ? h : w, across = vertical ? w : h;
  const stepAlong = vertical ? w : 1, stepAcross = vertical ? 1 : w;
  const minRun = w * 0.3, maxGap = w * 0.02, merge = Math.max(3, w * 0.01);
  const groups = [];
  for (let p = 1; p < across; p++) {
    let start = -1, last = -1, hits = 0, found = false;
    const close = () => { if (start >= 0 && last - start >= minRun && hits >= (last - start) * 0.5) found = true; };
    for (let q = 0; q < along && !found; q++) {
      const i = p * stepAcross + q * stepAlong;
      if (Math.abs(g[i] - g[i - stepAcross]) <= threshold) continue;
      if (start < 0 || q - last > maxGap) { close(); start = q; hits = 0; }
      last = q; hits++;
    }
    close();
    if (!found) continue;
    const tail = groups[groups.length - 1];
    if (tail && p - tail[1] <= merge) tail[1] = p; else groups.push([p, p]);
  }
  return groups.map(([a, b]) => (a + b - 1) / 2);
}

/** Runs of evenly spaced lines: { start, pitch, n } with n cells. */
function findChains(lines, w) {
  const chains = [];
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
    const pitch = lines[j] - lines[i];
    if (pitch < w / 35) continue;
    if (pitch > w / 5) break;
    let end = lines[j], n = 1, hits = 2, missed = 0;
    for (let k = 1; missed < 2; k++) {
      const want = end + ((end - lines[i]) / n) * (missed + 1);
      const hit = lines.find((l) => Math.abs(l - want) < pitch * 0.15);
      if (hit === undefined) { missed++; continue; }
      n += missed + 1; end = hit; hits++; missed = 0;
    }
    if (n < 4 || hits / (n + 1) < 0.8) continue;
    const p = (end - lines[i]) / n, q = hits / (n + 1);
    chains.push({ start: lines[i], pitch: p, n, q });
    // Grid lines can run on through the clue area (left / top), so also offer the last multiple of 5 cells.
    const five = n - (n % 5);
    if (five && five !== n) chains.push({ start: end - five * p, pitch: p, n: five, q });
  }
  return chains;
}

export function findGrid(img) {
  let best = null, bestScore = 0;
  for (const threshold of [40, 20, 10, 5]) {
    const xs = findChains(findLines(img, true, threshold), img.w);
    const ys = findChains(findLines(img, false, threshold), img.w);
    for (const a of xs) for (const b of ys) {
      if (Math.abs(a.pitch - b.pitch) > a.pitch * 0.06) continue;
      const score = a.n * b.n * a.q * b.q * (a.n % 5 ? 1 : 3) * (b.n % 5 ? 1 : 3) * (a.n === b.n ? 1.5 : 1);
      if (score > bestScore * 1.02) {
        bestScore = score;
        best = { x: a.start, y: b.start, cell: (a.pitch + b.pitch) / 2, cols: a.n, rows: b.n };
      }
    }
  }
  return best;
}

// ---------- digits ----------

/** Connected blobs of pixels that differ from bg by more than threshold, inside the box. */
function blobs({ g, w }, box, bg, threshold) {
  const bw = box.x1 - box.x0, bh = box.y1 - box.y0, seen = new Uint8Array(bw * bh), out = [];
  const diff = (i) => Math.abs(g[(box.y0 + Math.floor(i / bw)) * w + box.x0 + (i % bw)] - bg);
  for (let s = 0; s < seen.length; s++) {
    if (seen[s] || diff(s) <= threshold) continue;
    const b = { x0: bw, y0: bh, x1: 0, y1: 0, peak: 0 }, stack = [s];
    seen[s] = 1;
    while (stack.length) {
      const i = stack.pop(), x = i % bw, y = Math.floor(i / bw);
      b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x + 1);
      b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y + 1);
      b.peak = Math.max(b.peak, diff(i));
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy, k = ny * bw + nx;
        if (nx < 0 || ny < 0 || nx >= bw || ny >= bh || seen[k] || diff(k) <= threshold) continue;
        seen[k] = 1; stack.push(k);
      }
    }
    b.edge = b.x0 === 0 || b.y0 === 0 || b.x1 === bw || b.y1 === bh;
    b.x0 += box.x0; b.x1 += box.x0; b.y0 += box.y0; b.y1 += box.y0;
    out.push(b);
  }
  return out;
}

function background({ g, w }, box) {
  const hist = new Uint32Array(256);
  for (let y = box.y0; y < box.y1; y++) for (let x = box.x0; x < box.x1; x++) hist[g[y * w + x]]++;
  return hist.indexOf(Math.max(...hist));
}

/** Scale a blob to a GLYPH x GLYPH array of 0..15 by averaging the pixels under each target cell. */
export function normalise({ g, w }, b, bg) {
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0, scale = bh / GLYPH, out = new Array(GLYPH * GLYPH).fill(0);
  const left = b.x0 + bw / 2 - (GLYPH / 2) * scale;
  const S = 4;
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    for (let k = 0; k < S * S; k++) {
      const x = Math.floor(left + ((i % GLYPH) + ((k % S) + 0.5) / S) * scale);
      const y = Math.floor(b.y0 + (Math.floor(i / GLYPH) + (Math.floor(k / S) + 0.5) / S) * scale);
      if (x >= b.x0 && x < b.x1) sum += Math.min(1, Math.abs(g[y * w + x] - bg) / b.peak);
    }
    out[i] = Math.round((sum / (S * S)) * 15);
  }
  return out;
}

export function similarity(a, b) { // normalised cross-correlation, 1 = identical
  let ma = 0, mb = 0, ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; }
  ma /= a.length; mb /= b.length;
  for (let i = 0; i < a.length; i++) { const p = a[i] - ma, q = b[i] - mb; ab += p * q; aa += p * p; bb += q * q; }
  return ab / Math.sqrt(aa * bb || 1);
}

function classify(glyph, templates) {
  const score = new Array(10).fill(-1);
  for (const [digit, t] of templates) score[digit] = Math.max(score[digit], similarity(glyph, t));
  const digit = score.indexOf(Math.max(...score));
  const second = Math.max(...score.filter((_, d) => d !== digit));
  return { digit, sure: score[digit] > 0.85 && score[digit] - second > 0.03 };
}

export const minLen = (nums) => nums.reduce((a, b) => a + b, 0) + Math.max(0, nums.length - 1);

/** -> { rows: [line], cols: [line] }, line = { nums, sure, glyphs, box }. Templates are [digit, glyph] pairs. */
export function readClues(img, grid, templates) {
  const { x, y, cell, cols, rows } = grid, pad = cell * 0.08;
  const clamp = (v, max) => Math.max(0, Math.min(max, Math.round(v)));
  const box = (x0, y0, x1, y1) => ({ x0: clamp(x0, img.w), y0: clamp(y0, img.h), x1: clamp(x1, img.w), y1: clamp(y1, img.h) });
  const strips = [];
  for (let r = 0; r < rows; r++) strips.push({ row: true, max: cols, box: box(0, y + r * cell + pad, x - 2, y + (r + 1) * cell - pad) });
  const tall = cell * (Math.ceil(rows / 2) * 0.8 + 1);
  for (let c = 0; c < cols; c++) strips.push({ row: false, max: rows, box: box(x + c * cell + pad, y - tall, x + (c + 1) * cell - pad, y - 2) });

  for (const s of strips) {
    s.found = [];
    if (s.box.x1 - s.box.x0 < 4 || s.box.y1 - s.box.y0 < 4) continue;
    s.bg = background(img, s.box);
    for (const rough of blobs(img, s.box, s.bg, 24)) {
      const h = rough.y1 - rough.y0;
      if (rough.edge || h < Math.max(6, cell * 0.15) || h > cell * 0.95) continue;
      // Second pass at half of this blob's own contrast: separates touching digits, copes with dimmed clues.
      s.found.push(...blobs(img, rough, s.bg, rough.peak / 2).filter((b) => b.y1 - b.y0 > h * 0.6 && b.x1 - b.x0 < (b.y1 - b.y0) * 1.3));
    }
  }
  // All clue digits share one height, which filters out icons, titles and speckles.
  const heights = strips.flatMap((s) => s.found.map((b) => b.y1 - b.y0)).sort((a, b) => a - b);
  const H = heights[heights.length >> 1] || 1;

  const lines = strips.map((s) => {
    const near = s.row ? (b) => -b.x1 : (b) => -b.y1; // closest to the grid first
    const sorted = s.found.filter((b) => Math.abs((b.y1 - b.y0) / H - 1) < 0.3).sort((a, b) => near(a) - near(b));
    const kept = [];
    for (const b of sorted) {
      const prev = kept[kept.length - 1];
      if (prev && (s.row ? prev.x0 - b.x1 > H * 2.5 : prev.y0 - b.y1 > H * 1.8)) break;
      kept.push(b);
    }
    const sameNumber = (a, b) => s.row ? b.x0 - a.x1 < H * 0.45 : Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > H * 0.5;
    kept.sort((a, b) => (s.row || sameNumber(a, b) ? a.x0 - b.x0 : a.y0 - b.y0));
    for (const b of kept) { b.glyph = normalise(img, b, s.bg); Object.assign(b, classify(b.glyph, templates)); }
    let nums = [];
    kept.forEach((b, i) => {
      const joined = nums[nums.length - 1] * 10 + b.digit;
      if (i && sameNumber(kept[i - 1], b) && joined >= 10 && joined <= s.max) nums[nums.length - 1] = joined;
      else nums.push(b.digit);
    });
    if (minLen(nums) > s.max && s.row) nums = kept.map((b) => b.digit);
    return {
      nums: nums.filter(Boolean), // a lone 0 means an empty line
      sure: kept.length > 0 && kept.every((b) => b.sure) && minLen(nums) <= s.max,
      glyphs: kept.map((b) => b.glyph), box: s.box,
    };
  });
  return { rows: lines.slice(0, rows), cols: lines.slice(rows) };
}

/** What the player already did: rows of 0 unknown / 1 filled / 2 crossed out, from the look of each square. */
export function readMarks(img, { x, y, cell, cols, rows }) {
  const page = background(img, { x0: 0, y0: 0, x1: img.w, y1: img.h });
  const look = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => {
    // Only the middle of the square, away from grid lines and rounded corners.
    const at = (from, k) => Math.round(from + k * cell);
    const box = {
      x0: Math.max(0, at(x, c + 0.22)), x1: Math.min(img.w, at(x, c + 0.78)),
      y0: Math.max(0, at(y, r + 0.22)), y1: Math.min(img.h, at(y, r + 0.78)),
    };
    const size = (box.x1 - box.x0) * (box.y1 - box.y0);
    if (box.x1 <= box.x0 || box.y1 <= box.y0) return { level: page, drawn: 0 };
    const level = background(img, box);
    let drawn = 0;
    for (let j = box.y0; j < box.y1; j++) for (let i = box.x0; i < box.x1; i++) if (Math.abs(img.g[j * img.w + i] - level) > 12) drawn++;
    return { level, drawn: drawn / size };
  }));
  // Plain squares are untouched or filled. Untouched ones look most like the page; filled ones stand out.
  const plain = look.flat().filter((s) => s.drawn < 0.04).map((s) => s.level);
  const untouched = plain.reduce((best, v) => (Math.abs(v - page) < Math.abs(best - page) ? v : best), plain[0] ?? page);
  const most = Math.max(0, ...plain.map((v) => Math.abs(v - untouched)));
  const isFilled = (v) => Math.abs(v - untouched) > Math.max(25, most / 2);
  return look.map((row) => row.map((s) => (s.drawn >= 0.04 ? 2 : isFilled(s.level) ? 1 : 0)));
}
