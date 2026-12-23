/* Finding, showing and stepping through the satellite images. */

import {$, askJson, busy, clearMessages, dateOf, message, NAMES, on, showError, siteKey, state, tell, timeOf} from './common.js';
import {map} from './map.js';
import {drawTimeline, setTimelineRows} from './timeline.js';

const TILES_VALID = 3 * 3600e3;     // Earth Engine tile addresses expire after some hours
const SLOW = 5000;                  // show an image after this time even if tiles are missing
const CREDITS = {S: 'Contains modified Copernicus Sentinel data', L: 'Landsat: USGS/NASA',
  M: 'Landsat: USGS/NASA', A: 'ASTER: NASA/METI'};
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December'];

// ----------------------------------------------------------------- filters
for (const [id, month] of [['fromMonth', 6], ['toMonth', 10]]) {
  $(id).replaceChildren(...MONTHS.map((name, i) => new Option(name, i + 1)));
  $(id).value = month;
}
const satellites = () => [...document.querySelectorAll('#satellites input:checked')]
  .flatMap((input) => input.value.split(' '));

export function updateFilters() {
  const chosen = satellites();
  for (const element of document.querySelectorAll('[data-for]')) {
    element.hidden = !chosen.some((satellite) => satellite.startsWith(element.dataset.for));
  }
  updateHint();
}

function searchRequest() {
  return {
    site: siteKey(state.site), satellites: satellites(),
    filters: {
      from_year: +$('fromYear').value, to_year: +$('toYear').value,
      from_month: +$('fromMonth').value, to_month: +$('toMonth').value,
      cloud: $('cloud').value === '' ? 100 : +$('cloud').value,
      s1_months: $('s1Months').checked, s1_mode: $('s1Mode').value, tier2: $('tier2').checked},
  };
}

let loadedWith = '';        // search that led to the images in the list
let loading = false;
/** Name or radius were changed after the point was chosen. */
const pointChanged = () => state.site?.kind === 'point'
  && (+$('radius').value !== state.site.radius_km
    || ($('pointName').value.trim() && $('pointName').value.trim() !== state.site.id));

function updateHint() {
  $('load').disabled = !state.site || !satellites().length || loading;
  $('loadHint').textContent = loading ? 'Searching… This takes a few seconds.'
    : !state.site ? 'Choose a point or a lake first.'
      : pointChanged() ? 'Click Use coordinates to apply the new name or radius.'
      : !satellites().length ? 'Choose at least one satellite.'
        : loadedWith && loadedWith !== JSON.stringify(searchRequest()) ? 'The settings have changed. Load again.'
          : loadedWith ? `${state.images.length} images found.` : '';
}
for (const input of document.querySelectorAll('.section input, .section select')) {
  input.addEventListener('change', updateFilters);
}

// ------------------------------------------------------------------ search
let searches = 0;
export async function load() {
  if (!state.site) return;
  const mine = ++searches;
  const search = searchRequest();
  loading = true;
  updateHint();
  try {
    const images = await askJson('/api/images', search);
    if (mine !== searches) return;       // another location was chosen meanwhile
    const before = state.images[state.chosen];
    forgetImages();
    state.images = images;
    loadedWith = JSON.stringify(search);
    $('dock').hidden = !images.length;
    clearMessages();
    if (!images.length) {
      message('No images found. Try more months, more satellites or a higher cloud cover.', 'error');
      return;
    }
    fillStepThrough();
    setTimelineRows();
    // Stay at the same date if only the filters changed.
    show(before ? nearest(before.ts) : nextInList(-1, +1));
  } catch (error) {
    if (mine === searches) showError(error, {text: 'Try again', run: load});
  } finally {
    if (mine === searches) { loading = false; updateHint(); }
  }
}
$('load').onclick = load;
on('load', load);

function forgetImages() {
  for (const {layer} of layers.values()) layer.remove();
  layers.clear();
  removeNdwi();
  clearTimeout(delayed);
  busy('');
  state.images = [];
  state.chosen = state.shown = -1;
  tell('image', null);
}

on('site', () => {
  searches += 1;
  loading = false;
  loadedWith = '';
  forgetImages();
  $('dock').hidden = true;
  updateHint();
});

// ---------------------------------------------------------- which image next
const GROUPS = {'': 'All satellites', S2: 'Sentinel-2', L: 'Landsat', S1: 'Sentinel-1', AST: 'ASTER'};
export const groupOf = (image) => (/^(L|MSS)/.test(image.sat) ? 'L' : image.sat);

function fillStepThrough() {
  const before = $('stepThrough').value;
  const present = new Set(state.images.map(groupOf));
  $('stepThrough').replaceChildren(...Object.entries(GROUPS)
    .filter(([group]) => !group || present.has(group)).map(([group, name]) => new Option(name, group)));
  $('stepThrough').value = present.has(before) ? before : '';
}
export const isInList = (image) => !$('stepThrough').value || groupOf(image) === $('stepThrough').value;

function nextInList(from, step) {
  for (let i = from + step; i >= 0 && i < state.images.length; i += step) {
    if (isInList(state.images[i])) return i;
  }
  return null;
}
export function nearest(time) {
  let best = null;
  state.images.forEach((image, i) => {
    if (isInList(image) && (best === null
        || Math.abs(image.ts - time) < Math.abs(state.images[best].ts - time))) best = i;
  });
  return best;
}
export const step = (direction) => show(nextInList(state.chosen, direction));

/** Same day of the year, one year earlier or later. */
export function stepYear(direction) {
  const image = state.images[state.chosen];
  if (!image) return;
  const date = new Date(image.ts);
  date.setUTCFullYear(date.getUTCFullYear() + direction);
  const found = nearest(date.getTime());
  // In a gap of the archive the nearest image can lie in the wrong direction.
  if (found !== null && Math.sign(found - state.chosen) === direction) show(found);
}
$('stepThrough').onchange = () => {
  const image = state.images[state.chosen];
  if (image && !isInList(image)) show(nearest(image.ts));
  updateSteps();
  drawTimeline();
};
$('previous').onclick = () => step(-1);
$('next').onclick = () => step(+1);

/** Reads 2019-08-01, 20190801, 01.08.2019 and 1/8/2019 (day first). */
function readDate(text) {
  const year = text.match(/^(\d{4})[-/.]?(\d{2})[-/.]?(\d{2})$/);
  const day = text.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/);
  if (!year && !day) return null;
  const [y, m, d] = year ? year.slice(1) : day.slice(1).reverse();
  const time = Date.UTC(y, m - 1, d, 12);
  return new Date(time).getUTCMonth() === m - 1 ? time : null;     // refuses 31 February
}
$('goTo').onchange = () => {
  const text = $('goTo').value.trim();
  if (!text) return;
  const time = readDate(text);
  if (time === null) { message('Please write the date as 2019-08-01 or 01.08.2019.', 'error'); return; }
  clearMessages();
  show(nearest(time));
  $('goTo').value = '';
  $('goTo').blur();
};

// -------------------------------------------------------------- show images
const addresses = new Map();    // image and layer -> {url, time}
const layers = new Map();       // number of the image -> {layer, ready}
let delayed = 0;
let lastStep = 0;

async function tileAddress(image, layer = 'image') {
  const key = `${image.ids} ${layer}`;
  const known = addresses.get(key);
  if (known && Date.now() - known.time < TILES_VALID) return known.url;
  const {url} = await askJson('/api/tiles', {ids: image.ids, sat: image.sat, pols: image.pols, layer});
  addresses.set(key, {url, time: Date.now()});
  return url;
}

/** Tile layer of an image; it stays invisible until it is complete. */
function layerOf(i) {
  if (layers.has(i)) return layers.get(i);
  const image = state.images[i];
  const entry = {layer: L.tileLayer('', {maxZoom: 18, zIndex: 10, opacity: 0,
    attribution: CREDITS[image.sat[0]]})};
  let renewed = false;
  entry.layer.on('tileerror', async () => {
    if (renewed) return;
    renewed = true;          // the address may have expired: ask for a new one, once
    addresses.delete(`${image.ids} image`);
    try { entry.layer.setUrl(await tileAddress(image)); } catch { /* the image stays incomplete */ }
  });
  entry.ready = tileAddress(image).then((url) => new Promise((resolve) => {
    if (layers.get(i) !== entry) { resolve(); return; }
    entry.layer.setUrl(url, true);
    entry.layer.once('load', resolve);
    setTimeout(resolve, SLOW);
    entry.layer.addTo(map);
  }));
  layers.set(i, entry);
  entry.ready.catch(() => { if (layers.get(i) === entry) layers.delete(i); });
  return entry;
}

function keepLayers(...numbers) {
  for (const [i, {layer}] of layers) {
    if (!numbers.includes(i)) { layer.remove(); layers.delete(i); }
  }
}

export function show(i) {
  if (i === null || i === undefined || !state.images[i]) return;
  if (i === state.chosen && i === state.shown) return;
  const direction = Math.sign(i - state.chosen) || 1;
  state.chosen = i;
  describe();
  drawTimeline();
  tell('image', state.images[i]);
  // While a key is held down, only the last image is requested.
  const fast = Date.now() - lastStep < 220;
  lastStep = Date.now();
  clearTimeout(delayed);
  if (fast && !layers.has(i)) delayed = setTimeout(() => fetchAndShow(i, direction), 220);
  else fetchAndShow(i, direction);
}

async function fetchAndShow(i, direction) {
  const images = state.images;
  const current = () => state.images === images && state.chosen === i;
  const entry = layerOf(i);
  try {
    await entry.ready;
    if (!current()) return;
    entry.layer.setOpacity(1);
    state.shown = i;
    keepLayers(i);
    describe();
    tell('image', images[i]);
    showNdwi();
    const next = nextInList(i, direction);
    if (next !== null) layerOf(next).ready.catch(() => {});      // ready for the next step
  } catch (error) {
    if (!current()) return;
    removeNdwi();
    keepLayers();              // no old picture below the new date
    state.shown = -1;
    describe(true);
    tell('image', images[i]);
    showError(error, {text: 'Try again', run: () => show(i)});
  }
}

function describe(failed = false) {
  const image = state.images[state.chosen];
  const waiting = state.shown !== state.chosen && !failed;
  $('dock').classList.toggle('loading', waiting);
  busy(waiting ? `Loading ${dateOf(image)}…` : '');
  $('badge').textContent = NAMES[image.sat];
  $('badge').className = 'badge ' + image.sat;
  $('imageDate').textContent = `${dateOf(image)} ${timeOf(image)}`;
  $('imageText').textContent = [
    `${state.chosen + 1} of ${state.images.length}`,
    image.cloud !== null ? `${image.cloud} % cloud` : '',
    image.sat === 'S1' ? `${image.mode} ${image.pols.join('+')}` : '',
    image.ids.length > 1 ? `${image.ids.length} tiles` : '',
    image.partial ? 'covers only a part' : '',
    image.tier === 'T2' ? 'Tier 2, position uncertain' : '',
    failed ? 'could not be shown' : ''].filter(Boolean).join('  ·  ');
  updateSteps();
}
function updateSteps() {
  $('previous').disabled = nextInList(state.chosen, -1) === null;
  $('next').disabled = nextInList(state.chosen, +1) === null;
}

// -------------------------------------------------------------------- NDWI
export const hasWaterIndex = (image) => /^(S2|L\d)/.test(image?.sat || '');
let ndwi = null;
function removeNdwi() { ndwi?.remove(); ndwi = null; }

async function showNdwi() {
  removeNdwi();
  const image = state.images[state.shown];
  if (!$('showNdwi').checked || !hasWaterIndex(image)) return;
  try {
    const url = await tileAddress(image, 'ndwi');
    if (image !== state.images[state.shown] || !$('showNdwi').checked) return;
    removeNdwi();
    ndwi = L.tileLayer(url, {maxZoom: 18, zIndex: 20, opacity: 0.55}).addTo(map);
  } catch (error) { showError(error); }
}
$('showNdwi').onchange = showNdwi;

