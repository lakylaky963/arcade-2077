import { toGray, findGrid, readClues, readMarks, minLen } from './reader.js?v=20270101c';
import { solve } from './solver.js?v=20270101c';
import { nextHint, crossFinished } from './hints.js?v=20270101c';
import builtIn from './digits.js?v=20270101c';

const $ = (id) => document.getElementById(id);
const photo = $('photo'), ctx = photo.getContext('2d', { willReadFrequently: true });
let img, grid, clues; // current picture (luma), grid position, and what was read from it
let answer, marks, hint, hintNo, explained; // solution, squares found so far (0 / 1 filled / 2 empty), current lesson

// Digits you corrected by hand, remembered on this device so the same game font reads right next time.
let learned = [];
try { learned = JSON.parse(localStorage.getItem('nonogram-digits')) || []; } catch { /* storage blocked: just don't remember */ }

function say(text, bad) {
  $('status').textContent = text;
  $('status').classList.toggle('bad', !!bad);
}

async function load(blob) {
  say('Reading…');
  let bitmap;
  try { bitmap = await createImageBitmap(blob); } catch { say('That file could not be opened as a picture.', true); return; }
  const scale = Math.min(1, 1400 / bitmap.width, 3200 / bitmap.height);
  photo.width = Math.round(bitmap.width * scale);
  photo.height = Math.round(bitmap.height * scale);
  ctx.drawImage(bitmap, 0, 0, photo.width, photo.height);
  img = toGray(ctx.getImageData(0, 0, photo.width, photo.height));
  const found = findGrid(img);
  const cell = photo.width * 0.07;
  grid = found || { x: photo.width * 0.25, y: photo.height * 0.4, cell, cols: 10, rows: 10 };
  $('adjust').open = !found;
  $('cols').value = grid.cols;
  $('rows').value = grid.rows;
  $('result').hidden = false;
  read();
  if (!found) say('No grid found. Set the size and drag the corners below.', true);
}

function read() {
  clues = readClues(img, grid, [...learned, ...builtIn]);
  placeHandles();
  show();
}

function show() {
  const rows = clues.rows.map((l) => l.nums), cols = clues.cols.map((l) => l.nums);
  const total = (lines) => lines.flat().reduce((a, b) => a + b, 0);
  const fits = rows.every((n) => minLen(n) <= cols.length) && cols.every((n) => minLen(n) <= rows.length);
  const t = performance.now();
  // Row and column totals must match; checking first avoids searching a misread puzzle.
  const { solutions, gaveUp } = fits && total(rows) && total(rows) === total(cols) ? solve(rows, cols) : { solutions: [] };
  const ms = Math.max(1, Math.round(performance.now() - t));
  const unsure = [...clues.rows, ...clues.cols].some((l) => !l.sure);
  if (solutions.length === 1) say(`Ready: one answer, found in ${ms} ms.${unsure ? ' Check the orange numbers.' : ''}`, unsure);
  else if (solutions.length) say('More than one answer fits these numbers, so one may be misread. The hints follow one of them.', true);
  else if (gaveUp) say('This one took too long to solve. Check the numbers against your screenshot.', true);
  else if (total(rows) !== total(cols)) say(`Rows add up to ${total(rows)} but columns to ${total(cols)}, so a number is misread. Tap it to fix it.`, true);
  else say('No answer fits these numbers, so at least one is misread. Tap it to fix it.', true);
  answer = solutions[0];
  hint = null;
  hintNo = 0;
  $('coach').hidden = !answer;
  if (!answer) { draw(); return; }
  // With two possible answers, follow the one the player is already on.
  const seen = readMarks(img, grid);
  const wrong = (sol) => seen.flatMap((row, r) => row.flatMap((v, c) => (v && (v === 1) !== sol[r][c] ? [[r, c, v]] : [])));
  if (solutions[1] && wrong(solutions[1]).length < wrong(answer).length) answer = solutions[1];
  start(seen, wrong(answer), rows, cols);
}

/** Continue from the squares already done in the screenshot, leaving out any that contradict the answer. */
function start(seen, mistakes, rows, cols) {
  // A few wrong squares are the player's; many mean the squares were misread, so trust only the numbers.
  const unreadable = mistakes.length > Math.max(3, seen.flat().filter(Boolean).length / 4);
  marks = seen.map((row) => row.map((v) => (unreadable ? 0 : v)));
  for (const [r, c] of mistakes) marks[r][c] = 0;
  const done = marks.flat().filter(Boolean).length, text = [];
  if (unreadable) { text.push("The squares on your board don't match the answer, so these hints use only the numbers and start from an empty board."); mistakes = []; }
  if (done) text.push(`Continuing from your screenshot: ${marks.flat().filter((v) => v === 1).length} filled, ${marks.flat().filter((v) => v === 2).length} crossed out.`);
  if (mistakes.length) {
    const named = mistakes.slice(0, 4).map(([r, c, v]) => `row ${r + 1}, column ${c + 1} should be ${v === 1 ? 'empty' : 'filled'}`);
    text.push(`Check your board: ${named.join('; ')}${mistakes.length > 4 ? `; and ${mistakes.length - 4} more` : ''}.`);
  }
  if (done && crossFinished(marks, rows, cols).cells.length) text.push('Finished lines are crossed out for you.');
  $('progress').textContent = text.join(' ');
  $('progress').hidden = !text.length;
  $('progress').classList.toggle('bad', unreadable || mistakes.length > 0);
  advance();
}

// ---------- hints ----------
function advance() {
  hint = nextHint(marks, clues.rows.map((l) => l.nums), clues.cols.map((l) => l.nums), answer);
  explained = false;
  hintNo++;
  showHint();
}

function showHint() {
  $('hintTitle').textContent = hint ? `Hint ${hintNo}: ${hint.name}` : 'Puzzle complete';
  $('hintNudge').textContent = hint ? hint.nudge : 'That was the last step.';
  $('hintWhy').replaceChildren();
  if (explained) {
    const p = (text) => Object.assign(document.createElement('p'), { textContent: text });
    $('hintWhy').append(p(hint.why), ...hint.ways.map(diagram), ...hint.also.map(p));
  }
  $('more').hidden = !hint;
  $('more').textContent = explained ? 'Next hint' : 'Show me why';
  $('solution').hidden = !hint;
  $('solution').textContent = 'Solution';
  draw(marks, hint, explained);
}

/** One small strip of squares showing where the numbers sit. */
function diagram({ label, starts }) {
  const n = hint.row === undefined ? clues.rows.length : clues.cols.length;
  const row = document.createElement('div'), strip = document.createElement('div');
  row.className = 'way';
  strip.className = 'strip';
  strip.setAttribute('role', 'img');
  strip.setAttribute('aria-label', starts.map((s, j) => `${hint.clue[j]} starts at square ${s + 1}`).join(', '));
  for (let i = 0; i < n; i++) {
    const cell = document.createElement('i'), j = starts.findIndex((s, k) => i >= s && i < s + hint.clue[k]);
    if (j >= 0) { cell.className = j % 2 ? 'b' : 'a'; cell.textContent = hint.clue[j]; }
    strip.append(cell);
  }
  row.append(Object.assign(document.createElement('span'), { textContent: label }), strip);
  return row;
}

$('more').onclick = () => {
  if (explained) { advance(); return; }
  for (const [r, c, v] of hint.cells) marks[r][c] = v;
  explained = true;
  showHint();
};
$('solution').onclick = () => {
  if ($('more').hidden) { showHint(); return; } // back to the lesson
  $('hintTitle').textContent = 'Solution';
  $('hintNudge').textContent = 'Here is the whole picture.';
  $('hintWhy').replaceChildren();
  $('more').hidden = true;
  $('solution').textContent = 'Back to hints';
  draw(answer.map((row) => row.map((on) => (on ? 1 : 2))));
};

function clueButton(line, name) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = line.sure ? '' : 'unsure';
  b.setAttribute('aria-label', `${name}: ${line.nums.join(' ') || 0}. Edit`);
  for (const n of line.nums.length ? line.nums : [0]) b.append(Object.assign(document.createElement('span'), { textContent: n }));
  b.onclick = () => edit(line, name);
  return b;
}

/** cells: 0 unknown / 1 filled / 2 empty. A hint outlines its line, and once explained, its new squares. */
function draw(cells, hint, explained) {
  const fresh = new Set(explained ? hint.cells.map(([r, c]) => `${r},${c}`) : []);
  const board = $('board'), nC = clues.cols.length, nR = clues.rows.length;
  const widest = Math.max(1, ...clues.rows.map((l) => l.nums.join(' ').length));
  const size = nC > 15 ? 9 : nC > 10 ? 11 : 14;
  board.style.setProperty('--clue-size', `${size}px`);
  const clueWidth = widest * size * 0.62 + 14;
  board.style.setProperty('--clue-width', `${clueWidth}px`);
  board.style.setProperty('--cell', `calc((min(100vw, 620px) - ${28 + clueWidth}px) / ${nC})`); // square cells
  board.replaceChildren();
  const head = board.createTHead().insertRow();
  const corner = document.createElement('td');
  corner.className = 'corner';
  corner.style.border = 0;
  head.append(corner);
  clues.cols.forEach((line, c) => {
    const th = document.createElement('th');
    th.style.verticalAlign = 'bottom';
    th.classList.toggle('look', hint?.col === c);
    th.append(clueButton(line, `Column ${c + 1}`));
    head.append(th);
  });
  const body = board.createTBody();
  clues.rows.forEach((line, r) => {
    const tr = body.insertRow(), th = document.createElement('th');
    th.classList.toggle('look', hint?.row === r);
    th.append(clueButton(line, `Row ${r + 1}`));
    tr.append(th);
    for (let c = 0; c < nC; c++) {
      const td = tr.insertCell();
      const v = cells?.[r][c];
      td.classList.toggle('on', v === 1);
      td.classList.toggle('off', v === 2);
      td.classList.toggle('look', hint?.row === r || hint?.col === c);
      td.classList.toggle('new', fresh.has(`${r},${c}`));
      td.classList.toggle('five-x', c % 5 === 0);
      td.classList.toggle('five-y', r % 5 === 0);
      td.classList.toggle('end-x', c === nC - 1);
      td.classList.toggle('end-y', r === nR - 1);
    }
  });
}

// ---------- fixing a clue ----------
function edit(line, name) {
  const { x0, y0, x1, y1 } = line.box, crop = $('crop');
  crop.width = Math.max(1, x1 - x0);
  crop.height = Math.max(1, y1 - y0);
  crop.getContext('2d').drawImage(photo, x0, y0, crop.width, crop.height, 0, 0, crop.width, crop.height);
  $('editTitle').textContent = name;
  $('clue').value = line.nums.join(' ');
  const dialog = $('edit');
  dialog.returnValue = 'cancel';
  dialog.onclose = () => {
    if (dialog.returnValue !== 'save') return;
    const typed = $('clue').value.match(/\d+/g) || [];
    line.nums = typed.map(Number).filter(Boolean);
    line.sure = true;
    const digits = typed.join('');
    if (digits.length === line.glyphs.length) {
      learned = [...line.glyphs.map((g, i) => [+digits[i], g]), ...learned].slice(0, 80);
      try { localStorage.setItem('nonogram-digits', JSON.stringify(learned)); } catch { /* not remembered */ }
    }
    show();
  };
  dialog.showModal();
}

// ---------- moving the grid by hand ----------
function placeHandles() {
  const pc = (v, of) => `${(v / of) * 100}%`;
  const right = grid.x + grid.cell * grid.cols, bottom = grid.y + grid.cell * grid.rows;
  Object.assign($('h0').style, { left: pc(grid.x, photo.width), top: pc(grid.y, photo.height) });
  Object.assign($('h1').style, { left: pc(right, photo.width), top: pc(bottom, photo.height) });
  Object.assign($('frame').style, {
    left: pc(grid.x, photo.width), top: pc(grid.y, photo.height),
    width: pc(right - grid.x, photo.width), height: pc(bottom - grid.y, photo.height),
  });
}

for (const id of ['h0', 'h1']) {
  const handle = $(id);
  handle.onpointerdown = (e) => { handle.setPointerCapture(e.pointerId); e.preventDefault(); };
  handle.onpointermove = (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    const r = photo.getBoundingClientRect(), k = photo.width / r.width;
    const x = (e.clientX - r.left) * k, y = (e.clientY - r.top) * k;
    // Cells are square, so the width sets the cell size and the other corner stays put.
    if (id === 'h0') {
      const right = grid.x + grid.cell * grid.cols, bottom = grid.y + grid.cell * grid.rows;
      grid.cell = Math.max(8, (right - x) / grid.cols, (bottom - y) / grid.rows);
      grid.x = right - grid.cell * grid.cols;
      grid.y = bottom - grid.cell * grid.rows;
    } else {
      grid.cell = Math.max(8, (x - grid.x) / grid.cols, (y - grid.y) / grid.rows);
    }
    placeHandles();
  };
  handle.onpointerup = read;
}
for (const id of ['cols', 'rows']) $(id).onchange = () => {
  const n = Math.max(2, Math.min(30, Math.round(+$(id).value) || 10)), width = grid.cell * grid.cols;
  $(id).value = n;
  grid[id] = n;
  if (id === 'cols') grid.cell = width / n; // same frame, different number of cells
  read();
};

// ---------- getting a picture in ----------
$('file').onchange = (e) => { if (e.target.files[0]) load(e.target.files[0]); e.target.value = ''; };
addEventListener('paste', (e) => {
  const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
  if (file) { e.preventDefault(); load(file); }
});
$('paste').onclick = async () => {
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((t) => t.startsWith('image/'));
      if (type) return load(await item.getType(type));
    }
    say('There is no picture on the clipboard. Copy the screenshot first.', true);
  } catch {
    say('The browser blocked pasting. Allow it, or use Choose photo.', true);
  }
};
