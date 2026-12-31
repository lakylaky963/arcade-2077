import test from 'node:test';
import assert from 'node:assert/strict';
import { solve } from './solver.js';
import { findGrid, readClues, GLYPH } from './reader.js';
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
