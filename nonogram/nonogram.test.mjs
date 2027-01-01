import test from 'node:test';
import assert from 'node:assert/strict';
import { solve } from './solver.js';
import { findGrid, readClues, readMarks, GLYPH } from './reader.js';
import { nextHint } from './hints.js';
import templates from './digits.js';

// FOOD - Level 12
const rows = [[5, 1], [1, 2], [4], [3, 2], [1, 4], [4], [2], [1], [1, 1], [2, 3]];
const cols = [[5, 2], [1, 2, 1], [4], [3], [1, 2], [4], [4], [2, 1], [1], [1, 3]];
const runs = (line) => line.map((v) => (v ? 1 : 0)).join('').split(/0+/).filter(Boolean).map((s) => s.length);

test('solves a 10x10 with one answer that matches every clue', () => {
  const { solutions } = solve(rows, cols);
  assert.equal(solutions.length, 1);
  assert.deepEqual(solutions[0].map(runs), rows);
  assert.deepEqual(cols.map((_, c) => runs(solutions[0].map((r) => r[c]))), cols);
});

test('reports ambiguous, impossible and empty-line puzzles', () => {
  assert.equal(solve([[1], [1]], [[1], [1]]).solutions.length, 2);
  assert.equal(solve([[2], [2]], [[1], [1]]).solutions.length, 0);
  assert.deepEqual(solve([[], [2]], [[1], [1]]).solutions, [[[false, false], [true, true]]]);
});

test('finds the grid and reads the clues from pixels, including two-digit numbers', () => {
  const w = 1000, h = 1600, cell = 64, gx = 330, gy = 700, img = { g: new Uint8Array(w * h).fill(30), w, h };
  const R = rows.with(7, [10]), px = (x, y, v) => { img.g[y * w + x] = Math.max(img.g[y * w + x], v); };
  for (let i = 0; i <= 10; i++) for (let k = 0; k <= 640; k++) for (let t = 0; t < 3; t++) { px(gx + k, gy + i * cell + t, 180); px(gx + i * cell + t, gy + k, 180); }
  const digit = (d, x, y) => { // 32 px tall, right edge at x; returns its left edge
    const glyph = templates.find((t) => t[0] === d)[1];
    const used = [...Array(GLYPH).keys()].filter((c) => glyph.some((v, i) => i % GLYPH === c && v > 7));
    const [a, b] = [used[0], used.at(-1) + 1];
    for (let j = 0; j < 32; j++) for (let i = 0; i < (b - a) * 2; i++) px(x - (b - a) * 2 + i, y + j, 30 + glyph[(j >> 1) * GLYPH + a + (i >> 1)] * 15);
    return x - (b - a) * 2;
  };
  R.forEach((clue, r) => { let x = gx - 14; for (const n of clue.toReversed()) { for (const d of String(n).split('').reverse()) x = digit(+d, x, gy + r * cell + 16) - 5; x -= 18; } });
  cols.forEach((clue, c) => clue.toReversed().forEach((n, k) => digit(n, gx + c * cell + 42, gy - 46 - k * 40)));
  const grid = findGrid(img);
  assert.deepEqual([grid.cols, grid.rows], [10, 10]);
  assert.ok(Math.abs(grid.x - gx) < 4 && Math.abs(grid.y - gy) < 4 && Math.abs(grid.cell - cell) < 1);
  const read = readClues(img, grid, templates);
  assert.deepEqual(read.rows.map((l) => l.nums), R);
  assert.deepEqual(read.cols.map((l) => l.nums), cols);
});

test('hints: every step is true, makes progress and reaches the solution', () => {
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const names = {};
  const walk = (R, C) => {
    const { solutions } = solve(R, C);
    if (solutions.length !== 1) return;
    const marks = R.map(() => C.map(() => 0));
    for (let steps = 0, h; (h = nextHint(marks, R, C, solutions[0])); steps++) {
      assert.ok(steps < R.length * C.length && h.cells.length && h.nudge && h.why && !/undefined|NaN/.test(h.nudge + h.why + h.also));
      names[h.name] = (names[h.name] || 0) + 1;
      for (const [r, c, v] of h.cells) { assert.equal(v === 1, solutions[0][r][c], `${h.name}: ${h.why}`); marks[r][c] = v; }
      for (const w of h.ways) assert.equal(w.starts.length, h.clue.length);
    }
    assert.deepEqual(marks.map((r) => r.map((v) => v === 1)), solutions[0]);
  };
  walk(rows, cols);
  for (let k = 0; k < 300; k++) {
    const h = 5 + (k % 11), w = 5 + (k % 16), g = Array.from({ length: h }, () => Array.from({ length: w }, () => rnd() < 0.58));
    walk(g.map(runs), g[0].map((_, c) => runs(g.map((r) => r[c]))));
  }
  for (const n of ['Finished line', 'Perfect fit', 'One way left', 'Overlap', 'Closed block', 'Out of reach', 'Gap too small', 'Compare every way', 'What if?']) assert.ok(names[n], `${n} never used`);
});

test('reads filled and crossed squares, in dark and light themes, and an untouched board as empty', () => {
  const want = [[1, 2, 0], [0, 0, 1], [2, 0, 0]], cell = 40, w = 160, h = 160;
  for (const [page, empty, fill, cross] of [[16, 16, 180, 60], [30, 55, 130, 120], [245, 255, 60, 150]]) for (const touched of [true, false]) {
    const img = { g: new Uint8Array(w * h).fill(page), w, h };
    for (let y = 0; y < 120; y++) for (let x = 0; x < 120; x++) {
      const v = touched ? want[Math.floor(y / cell)][Math.floor(x / cell)] : 0, i = x % cell, j = y % cell;
      const stroke = v === 2 && i > 9 && i < 31 && (Math.abs(i - j) < 3 || Math.abs(i + j - cell) < 3);
      img.g[(y + 20) * w + x + 20] = i < 2 || j < 2 ? 100 : v === 1 ? fill : stroke ? cross : empty;
    }
    assert.deepEqual(readMarks(img, { x: 20, y: 20, cell, cols: 3, rows: 3 }), touched ? want : want.map((r) => r.map(() => 0)));
  }
});
