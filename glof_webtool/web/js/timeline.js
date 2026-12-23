/* Timeline below the map: one cell per year, and the chosen year in detail.
 *
 *   2016 | 2017 | 2018 | 2019 | ...     height of the bar = number of images
 *   Jun     Jul     Aug     Sep         one row per satellite group
 */

import {$, dateOf, LABEL_COLOURS, on, state} from './common.js';
import {groupOf, isInList, nearest, show} from './images.js';

const canvas = $('timeline');
const COLOURS = {S2: '--S2', L: '--landsat', S1: '--S1', AST: '--AST'};      // see style.css
const SHORT = {S2: 'S2', L: 'Landsat', S1: 'S1', AST: 'ASTER'};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const YEARS = 25, ROW = 13, LABELS = 16, LEFT = 58;      // heights and left margin in pixels

let groups = [];        // satellite groups with images, one row each
let years = [];         // {year, count}
let marks = [];         // saved outlines: {time, label}
let firstMonth = 0, lastMonth = 12;

/** To be called when the list of images is new. */
export function setTimelineRows() {
  groups = Object.keys(COLOURS).filter((group) => state.images.some((i) => groupOf(i) === group));
  const months = state.images.map((image) => new Date(image.ts).getUTCMonth());
  firstMonth = months.reduce((a, b) => Math.min(a, b), 11);
  lastMonth = months.reduce((a, b) => Math.max(a, b), 0) + 1;
  canvas.style.height = `${YEARS + LABELS + groups.length * ROW + 2}px`;
}
on('outlines listed', (outlines) => {
  marks = outlines.map((outline) => ({time: outline.timestamp_ms, label: outline.label}));
  drawTimeline();
});

const yearOf = (image) => new Date(image.ts).getUTCFullYear();
const chosenYear = () => yearOf(state.images[state.chosen]);
const yearWidth = () => (canvas.clientWidth - LEFT) / years.length;

/** Horizontal position of a time within the chosen year. */
function position(time, year) {
  const start = Date.UTC(year, firstMonth), end = Date.UTC(year, lastMonth);
  return LEFT + (time - start) / (end - start) * (canvas.clientWidth - LEFT);
}

export function drawTimeline() {
  if (!state.images[state.chosen] || !canvas.clientWidth) return;
  const ratio = devicePixelRatio;
  canvas.width = canvas.clientWidth * ratio;
  canvas.height = canvas.clientHeight * ratio;
  const pen = canvas.getContext('2d');
  pen.scale(ratio, ratio);
  pen.font = '11px system-ui, "Segoe UI", sans-serif';
  pen.textBaseline = 'middle';
  const width = canvas.clientWidth, year = chosenYear();
  const style = getComputedStyle(canvas), colour = (name) => style.getPropertyValue(name);
  const groupColours = Object.fromEntries(groups.map((group) => [group, colour(COLOURS[group])]));

  // Years
  const counts = new Map();
  for (const image of state.images) {
    counts.set(yearOf(image), (counts.get(yearOf(image)) || 0) + isInList(image));
  }
  const first = yearOf(state.images[0]), last = yearOf(state.images.at(-1));
  years = Array.from({length: last - first + 1}, (_, i) => first + i);
  const most = Math.max(1, ...counts.values()), cell = yearWidth();
  years.forEach((y, i) => {
    const x = LEFT + i * cell;
    pen.fillStyle = y === year ? colour('--accent') : colour('--year');
    pen.fillRect(x + 1, 0, cell - 2, YEARS - 5);
    const share = (counts.get(y) || 0) / most;
    pen.fillStyle = y === year ? '#9cc7ee' : colour('--year-bar');
    pen.fillRect(x + 1, YEARS - 5, (cell - 2) * share, 3);
    pen.fillStyle = y === year ? '#fff' : colour(counts.get(y) ? '--text' : '--faint');
    pen.textAlign = 'center';
    const text = cell > 32 ? String(y) : cell > 17 ? `’${String(y).slice(2)}` : (y % 5 ? '' : `’${String(y).slice(2)}`);
    pen.fillText(text, x + cell / 2, (YEARS - 5) / 2 + 0.5);
    for (const mark of marks) {
      if (new Date(mark.time).getUTCFullYear() === y) drawMark(pen, x + (mark.label === 'pre-drainage' ? 6 : cell - 6), 7, mark.label);
    }
  });

  // Months of the chosen year
  const bottom = YEARS + groups.length * ROW;
  pen.textAlign = 'center';
  for (let month = firstMonth; month < lastMonth; month++) {
    const x = position(Date.UTC(year, month), year), next = position(Date.UTC(year, month + 1), year);
    pen.fillStyle = colour('--month');
    pen.fillRect(Math.round(x), YEARS, 1, bottom - YEARS + 4);
    pen.fillStyle = colour('--soft');
    pen.fillText(MONTHS[month], (x + next) / 2, bottom + LABELS / 2 + 1);
  }
  groups.forEach((group, row) => {
    const y = YEARS + row * ROW;
    pen.fillStyle = groupColours[group];
    pen.textAlign = 'left';
    pen.fillText(SHORT[group], 0, y + ROW / 2);
    pen.fillStyle = colour('--row');
    pen.fillRect(LEFT, y + 1.5, width - LEFT, ROW - 3);
  });
  for (const image of state.images) {
    if (yearOf(image) !== year) continue;
    pen.globalAlpha = isInList(image) ? 0.85 : 0.2;
    pen.fillStyle = groupColours[groupOf(image)];
    pen.fillRect(position(image.ts, year) - 1, YEARS + groups.indexOf(groupOf(image)) * ROW + 1.5, 2, ROW - 3);
  }
  pen.globalAlpha = 1;
  for (const mark of marks) {
    if (new Date(mark.time).getUTCFullYear() === year) drawMark(pen, position(mark.time, year), bottom + 4, mark.label);
  }

  // The chosen image
  const image = state.images[state.chosen];
  const x = position(image.ts, year), y = YEARS + groups.indexOf(groupOf(image)) * ROW;
  pen.fillStyle = colour('--text');
  pen.fillRect(x - 0.75, YEARS, 1.5, bottom - YEARS + 2);
  pen.fillStyle = groupColours[groupOf(image)];
  pen.strokeStyle = colour('--text');
  pen.lineWidth = 1.5;
  pen.beginPath();
  pen.rect(x - 4, y + 0.5, 8, ROW - 1);
  pen.fill();
  pen.stroke();
}

/** Small triangle for a saved outline. */
function drawMark(pen, x, y, label) {
  pen.fillStyle = LABEL_COLOURS[label];
  pen.strokeStyle = '#fff';
  pen.lineWidth = 1;
  pen.beginPath();
  pen.moveTo(x, y - 4);
  pen.lineTo(x + 4.5, y + 4);
  pen.lineTo(x - 4.5, y + 4);
  pen.closePath();
  pen.stroke();
  pen.fill();
}

// ------------------------------------------------------------------- mouse
/** The image below the pointer: same day in another year, or the nearest one. */
function imageAt(event) {
  const x = event.offsetX - LEFT;
  if (!state.images.length || x < 0) return null;
  if (event.offsetY < YEARS) {
    const year = years[Math.floor(x / yearWidth())];
    if (year === undefined) return null;
    const date = new Date(state.images[state.chosen].ts);
    date.setUTCFullYear(year);
    const found = nearest(date.getTime());
    return found !== null && yearOf(state.images[found]) === year ? found : null;
  }
  const year = chosenYear();
  const start = Date.UTC(year, firstMonth), end = Date.UTC(year, lastMonth);
  const time = start + x / (canvas.clientWidth - LEFT) * (end - start);
  const row = groups[Math.floor((event.offsetY - YEARS) / ROW)];
  let best = null;      // prefer the row that was clicked
  state.images.forEach((image, i) => {
    if (yearOf(image) !== year || !isInList(image) || (row && groupOf(image) !== row)) return;
    if (best === null || Math.abs(image.ts - time) < Math.abs(state.images[best].ts - time)) best = i;
  });
  return best;
}

let pressed = false;
canvas.onpointerdown = (event) => {
  pressed = event.offsetY >= YEARS;
  if (pressed) canvas.setPointerCapture(event.pointerId);
  show(imageAt(event));
};
canvas.onpointermove = (event) => {
  const i = imageAt(event);
  canvas.title = i === null ? '' : dateOf(state.images[i]);
  if (pressed && event.offsetY >= YEARS) show(i);
};
canvas.onpointerup = canvas.onpointercancel = () => { pressed = false; };
new ResizeObserver(drawTimeline).observe(canvas);
addEventListener('theme', drawTimeline);
