// Nonogram solver: line-by-line deduction, then guess and backtrack. No AI.
export const FILLED = 1, EMPTY = 2; // bit flags; a cell value of 0 means unknown

/** Every value each cell can still take given the clue, or null when the clue cannot fit. */
export function lineOptions(cells, clue) {
  const n = cells.length, can = new Array(n).fill(0), memo = new Map();
  const go = (i, j) => {
    if (i >= n) return j === clue.length;
    const key = i * 64 + j;
    if (memo.has(key)) return memo.get(key);
    let ok = false;
    if (cells[i] !== FILLED && go(i + 1, j)) { can[i] |= EMPTY; ok = true; }
    const end = i + clue[j];
    if (j < clue.length && end <= n && !cells.slice(i, end).includes(EMPTY) && cells[end] !== FILLED && go(end + 1, j + 1)) {
      for (let c = i; c < end; c++) can[c] |= FILLED;
      if (end < n) can[end] |= EMPTY;
      ok = true;
    }
    memo.set(key, ok);
    return ok;
  };
  return go(0, 0) ? can : null;
}

/** Fills in everything single lines prove. Returns -1, or the index of a line (rows, then columns) that cannot fit. */
export function propagate(grid, rows, cols) {
  const R = rows.length, C = cols.length;
  const dirty = new Set(Array.from({ length: R + C }, (_, i) => i));
  for (const k of dirty) {
    dirty.delete(k);
    const isRow = k < R;
    const line = isRow ? grid[k] : grid.map((r) => r[k - R]);
    const can = lineOptions(line, isRow ? rows[k] : cols[k - R]);
    if (!can) return k;
    can.forEach((v, i) => {
      if (v === 3 || line[i] === v) return;
      if (isRow) grid[k][i] = v; else grid[i][k - R] = v;
      dirty.add(isRow ? R + i : i);
    });
  }
  return -1;
}

/** -> { solutions: up to 2 grids of booleans, gaveUp }. Two solutions means the clues are ambiguous. */
export function solve(rows, cols, budgetMs = 3000) {
  const solutions = [], stop = Date.now() + budgetMs;
  let gaveUp = false;
  const search = (grid) => {
    if (Date.now() > stop) { gaveUp = true; return; }
    if (propagate(grid, rows, cols) >= 0) return;
    const r = grid.findIndex((row) => row.includes(0));
    if (r < 0) { solutions.push(grid.map((row) => row.map((v) => v === FILLED))); return; }
    const c = grid[r].indexOf(0);
    for (const v of [FILLED, EMPTY]) {
      if (solutions.length > 1 || gaveUp) return;
      const next = grid.map((row) => row.slice());
      next[r][c] = v;
      search(next);
    }
  };
  search(rows.map(() => cols.map(() => 0)));
  return { solutions, gaveUp };
}
