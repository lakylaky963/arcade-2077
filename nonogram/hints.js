// Turns the next logical step into a lesson: which line to look at, which technique, and why it works.
import { lineOptions, propagate, FILLED, EMPTY } from './solver.js?v=20270101c';

const sum = (clue) => clue.reduce((a, b) => a + b, 0);
const list = (words) => words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** [2,3,4,7] -> "squares 3–5 and 8" (1-based). */
function squares(idx) {
  const runs = [];
  for (const i of idx) { const last = runs.at(-1); if (last && last[1] === i - 1) last[1] = i; else runs.push([i, i]); }
  return `${idx.length === 1 ? 'square' : 'squares'} ${list(runs.map(([a, b]) => (a === b ? `${a + 1}` : `${a + 1}–${b + 1}`)))}`;
}

/** Every way the clue still fits, as lists of block starts; stops after max. First result = everything as far left as possible. */
function placements(cells, clue, max) {
  const out = [], n = cells.length, dead = new Set();
  const go = (pos, j, starts) => {
    if (j === clue.length) { if (cells.indexOf(FILLED, pos) >= 0) return false; out.push(starts); return true; }
    const key = pos * 64 + j;
    if (dead.has(key)) return false;
    let any = false;
    for (let s = pos; s + clue[j] <= n && out.length < max; s++) {
      const end = s + clue[j];
      if (!cells.slice(s, end).includes(EMPTY) && cells[end] !== FILLED && go(end + 1, j + 1, [...starts, s])) any = true;
      if (cells[s] === FILLED) break;
    }
    if (!any && out.length < max) dead.add(key);
    return any;
  };
  go(0, 0, []);
  return out;
}

/** All techniques that make progress on one line: { name, weight, filled, empty, nudge, why, ways }. */
function techniques(cells, clue, line, isRow) {
  const n = cells.length, options = lineOptions(cells, clue);
  if (!options || !options.some((v, i) => v !== 3 && !cells[i])) return [];
  const found = [];
  const add = (name, weight, idx, value, nudge, why, ways = []) => {
    const fresh = [...new Set(idx)].filter((i) => !cells[i]).sort((a, b) => a - b);
    if (fresh.length) found.push({ name, weight, filled: value === FILLED ? fresh : [], empty: value === EMPTY ? fresh : [], nudge, why: why(squares(fresh)), ways });
  };
  const all = cells.map((_, i) => i), blank = !cells.some(Boolean), need = sum(clue) + Math.max(0, clue.length - 1);
  const clueText = clue.join(' ');

  if (cells.filter((v) => v === FILLED).length === sum(clue)) {
    add('Finished line', 2, all, EMPTY, `Count the filled squares in ${line} and compare with its numbers.`,
      () => clue.length ? `Every square for ${clueText} is already filled, so the rest must be empty. Crossing them out helps the lines going the other way.` : 'There are no numbers here, so the whole line is empty.');
    return found;
  }
  if (need === n && blank) {
    const gaps = clue.length - 1, starts = placements(cells, clue, 1)[0];
    const filled = starts.flatMap((s, j) => Array.from({ length: clue[j] }, (_, k) => s + k));
    add('Perfect fit', 3, filled, FILLED, `Add up the numbers in ${line}, plus one empty square between each. How much room is left?`,
      () => `${clue.join(' + ')}${gaps ? ` + ${plural(gaps, 'gap')}` : ''} = ${n}, the whole line. There is only one way to place it.`, [{ label: 'Only way', starts }]);
    if (found.length) found[0].empty = all.filter((i) => !filled.includes(i));
    return found;
  }

  const left = placements(cells, clue, 1)[0];
  const right = placements([...cells].reverse(), [...clue].reverse(), 1)[0].map((s, j) => n - s - clue[clue.length - 1 - j]).reverse();
  const [near, far] = isRow ? ['left', 'right'] : ['up', 'down'];

  // Slide everything both ways: squares a number covers both times are filled, squares nothing ever touches are empty.
  const overlap = clue.flatMap((len, j) => all.slice(right[j], left[j] + len)).filter((i) => !cells[i]);
  const unreached = all.filter((i) => !cells[i] && !clue.some((len, j) => i >= left[j] && i < right[j] + len));
  const sure = clue.flatMap((len, j) => { const both = all.slice(right[j], left[j] + len); return both.some((i) => !cells[i]) ? [`the ${len} covers ${squares(both)}`] : []; });
  const spare = n - need, big = Math.max(...clue);
  if (left.every((s, j) => s === right[j])) {
    found.push({
      name: 'One way left', weight: 2, filled: overlap, empty: unreached, ways: [{ label: 'Only way', starts: left }],
      nudge: `With the marks already in ${line}, ${clue.length > 1 ? 'its numbers have' : 'its number has'} only one place left to go. Can you find it?`,
      why: `Try to move ${clue.length > 1 ? 'any number' : `the ${clue[0]}`} one square either way: it hits a cross, misses a filled square, or runs off the edge. So the whole line is settled.`,
    });
    return found;
  }
  if (overlap.length || unreached.length) found.push({
    name: overlap.length ? 'Overlap' : 'Out of reach', weight: overlap.length ? 2 : 1.3, filled: overlap, empty: unreached,
    ways: [{ label: `Far ${near}`, starts: left }, { label: `Far ${far}`, starts: right }],
    nudge: !overlap.length ? `Some squares in ${line} are too far away for any of its numbers. Which ones?`
      : blank ? `The numbers in ${line} take up at least ${need} of its ${n} squares, so they can only slide by ${spare}. Is any number bigger than ${spare}?`
        : `The marks already in ${line} leave its numbers less room to move. Slide them as far as they go each way. What stays covered?`,
    why: [
      `Push everything as far ${near} as it goes, then as far ${far}.`,
      overlap.length && `Both times ${list(sure)}, so filling there is safe.`,
      overlap.length && blank && `Shortcut: number minus spare room gives the sure squares, like ${big} − ${spare} = ${big - spare}.`,
      unreached.length && `Nothing ever lands on ${squares(unreached)}, so cross ${unreached.length > 1 ? 'them' : 'it'} out.`,
    ].filter(Boolean).join(' '),
  });

  const beside = [], runs = [];
  for (let a = 0; a < n; a++) {
    if (cells[a] !== FILLED || cells[a - 1] === FILLED) continue;
    let b = a; while (cells[b] === FILLED) b++;
    const owners = clue.filter((len, j) => left[j] <= a && right[j] + len >= b);
    if (!owners.every((len) => len === b - a)) continue;
    const ends = [a - 1, b].filter((i) => i >= 0 && i < n && !cells[i]);
    if (ends.length) { beside.push(...ends); runs.push(`${squares(all.slice(a, b))} already make${b - a === 1 ? 's' : ''} a complete ${b - a}`); }
  }
  add('Closed block', 1.5, beside, EMPTY, `A number in ${line} is already complete. What has to come right next to it?`,
    (s) => `In ${line}, ${list(runs)}. Numbers never touch, so ${s} must be empty.`);

  const small = [], spaces = [];
  for (let a = 0; a < n; a++) {
    if (cells[a] === EMPTY || (a && cells[a - 1] !== EMPTY)) continue;
    let b = a; while (b < n && cells[b] !== EMPTY) b++;
    if (cells.slice(a, b).includes(FILLED) || clue.some((len, j) => Math.max(a, left[j]) + len <= b && right[j] >= a)) continue;
    small.push(...all.slice(a, b)); spaces.push(b - a);
  }
  add('Gap too small', 1.4, small, EMPTY, `Look at the spaces between crosses in ${line}. Would each one hold a number that belongs there?`,
    (s) => `No number that could go there fits in a space of ${list([...new Set(spaces)].map(String))}, so ${s} must be empty.`);

  // Everything else a single line can prove.
  const ways = placements(cells, clue, 7), few = ways.length < 7;
  const filled = all.filter((i) => !cells[i] && options[i] === FILLED), empty = all.filter((i) => !cells[i] && options[i] === EMPTY);
  found.push({
    name: 'Compare every way', weight: 0.9, filled, empty,
    nudge: `Try each way ${clueText} can still fit in ${line}. Some squares come out the same every time.`,
    why: `${few ? `It fits only ${plural(ways.length, 'way')}` : 'It still fits many ways, but they agree on some squares'}: ${list([filled.length && `${squares(filled)} always filled`, empty.length && `${squares(empty)} always empty`].filter(Boolean))}.`,
    ways: few ? ways.map((starts, i) => ({ label: `Way ${i + 1}`, starts })) : [],
  });
  return found;
}

const lineName = (row, i, clue) => `${row ? 'row' : 'column'} ${i + 1} (${clue.join(' ') || 0})`;

/**
 * The most useful next step for a grid of 0 / FILLED / EMPTY, or null when it is complete.
 * -> { name, nudge, why, ways, clue, row, col, cells: [[r, c, value]], also }; row or col is undefined unless it is the line to look at.
 */
export function nextHint(grid, rows, cols, solution) {
  if (!grid.some((r) => r.includes(0))) return null;
  const steps = [];
  const look = (isRow, i, cells, clue) => {
    for (const t of techniques(cells, clue, lineName(isRow, i, clue), isRow)) {
      const at = (value) => (k) => (isRow ? [i, k, value] : [k, i, value]);
      steps.push({ ...t, clue, [isRow ? 'row' : 'col']: i, cells: [...t.filled.map(at(FILLED)), ...t.empty.map(at(EMPTY))] });
    }
  };
  rows.forEach((clue, r) => look(true, r, grid[r], clue));
  cols.forEach((clue, c) => look(false, c, grid.map((r) => r[c]), clue));
  const best = steps.sort((a, b) => b.cells.length * b.weight - a.cells.length * a.weight)[0] || whatIf(grid, rows, cols, solution);

  // Lines this step completes get their crosses right away, so they don't cost a hint each.
  const after = grid.map((r) => r.slice()), also = [];
  for (const [r, c, v] of best.cells) after[r][c] = v;
  const { cells: crossed, finished } = crossFinished(after, rows, cols);
  const cells = [...best.cells, ...crossed];
  if (finished.length) also.push(`All numbers are now placed in ${list(finished)}, so the rest there is crossed out.`);
  const open = (s) => (s.row !== undefined ? after[s.row] : after.map((r) => r[s.col])).includes(0);
  const same = steps.filter((s) => s !== best && s.name === best.name && s.name !== 'Finished line' && open(s));
  if (same.length) also.push(`The same trick works on ${list(same.slice(0, 3).map((s) => lineName(s.row !== undefined, s.row ?? s.col, s.clue)))}. Try it there before the next hint.`);
  return { ...best, cells, also };
}

/** Crosses out the rest of every line whose numbers are all placed. Changes grid; returns what it did. */
export function crossFinished(grid, rows, cols) {
  const cells = [], finished = [];
  const finish = (isRow, i, clue) => {
    const line = isRow ? grid[i] : grid.map((r) => r[i]);
    if (!line.includes(0) || line.filter((v) => v === FILLED).length !== sum(clue)) return;
    line.forEach((v, k) => { if (!v) cells.push(isRow ? [i, k, EMPTY] : [k, i, EMPTY]); });
    finished.push(`${isRow ? 'row' : 'column'} ${i + 1}`);
  };
  rows.forEach((clue, r) => finish(true, r, clue));
  cols.forEach((clue, c) => finish(false, c, clue));
  for (const [r, c, v] of cells) grid[r][c] = v;
  return { cells, finished };
}

/** No single line helps: assume one square and follow it to a contradiction. */
function whatIf(grid, rows, cols, solution) {
  const open = grid.flatMap((row, r) => row.flatMap((v, c) => (v ? [] : [[r, c]])));
  for (const [r, c] of open) {
    const truth = solution[r][c] ? FILLED : EMPTY, trial = grid.map((row) => row.slice());
    trial[r][c] = 3 - truth;
    const broken = propagate(trial, rows, cols);
    if (broken < 0) continue;
    const isRow = broken < rows.length, i = isRow ? broken : broken - rows.length;
    return {
      name: 'What if?', ways: [], cells: [[r, c, truth]],
      nudge: `No single line gives anything new right now. Look at row ${r + 1}, column ${c + 1} and ask: what if it were ${truth === FILLED ? 'empty' : 'filled'}?`,
      why: `If it were ${truth === FILLED ? 'empty' : 'filled'}, following the lines from there leaves ${lineName(isRow, i, isRow ? rows[i] : cols[i])} with no way to fit. So it must be ${truth === FILLED ? 'filled' : 'empty'}.`,
    };
  }
  const [r, c] = open[0], filled = solution[r][c];
  return {
    name: 'Look far ahead', ways: [], cells: [[r, c, filled ? FILLED : EMPTY]],
    nudge: 'This spot needs thinking many steps ahead, or the puzzle has more than one answer.',
    why: `There is no short reason here, so this one comes from the solution: row ${r + 1}, column ${c + 1} is ${filled ? 'filled' : 'empty'}.`,
  };
}
