/* Choosing the location: a point, or a lake from a GeoPackage. */

import {$, ask, askJson, clearMessages, message, on, showError, state, tell} from './common.js';
import {canvas, drawBoundary, isDrawing, map, zoomToSite} from './map.js';

let file = null;            // the open lake file, as sent by the server
let inRegion = [];          // lakes of the chosen region, in the order of their IDs
let listed = [];            // those of them that match the search text
let counts = {};            // lake ID -> number of saved outlines
let request = 0;            // only the answer to the latest choice counts
let mayLeave = () => true;  // asks about an unsaved outline (set in outline.js)
export const beforeLeaving = (question) => { mayLeave = question; };

const MOST_ROWS = 1000;

// ------------------------------------------------------------------ choose
async function choose(site) {
  if (!mayLeave()) { markSelected(); return false; }
  const mine = ++request;
  try {
    const found = await askJson('/api/site', {site});
    if (mine !== request) return false;
    stopPicking();
    state.site = found;
    $('pointSection').classList.toggle('active', found.kind === 'point');
    $('lakeSection').classList.toggle('active', found.kind === 'lake');
    if (found.kind === 'lake') $('pointName').value = '';
    showTitle();
    tell('site', found);          // the other parts forget the previous location
    drawBoundary();
    zoomToSite();
    markSelected();
    if ($('autoLoad').checked) tell('load');
    return true;
  } catch (error) {
    if (mine === request) showError(error);
    return false;
  }
}

/** The chosen lake is not in the file any more, or its ID now belongs to another lake. */
function forgetLostLake() {
  const {site} = state;
  if (site?.kind !== 'lake' || file?.lakes.some(
    (lake) => lake.id === site.id && lake.lon === site.lon && lake.lat === site.lat)) return;
  request += 1;
  state.site = null;
  $('lakeSection').classList.remove('active');
  $('siteTitle').textContent = 'No location chosen';
  tell('site', null);
  drawBoundary();
}

function showTitle() {
  const {kind, id, name} = state.site;
  const place = lakePosition();
  const lake = kind === 'lake' && file?.lakes.find((l) => l.id === id);
  $('siteTitle').textContent = [
    kind === 'lake' ? `Lake ${id}` : `Point ${id}`, name,
    lake && `${lake.area_km2.toFixed(2)} km²`, kind === 'point' && `radius ${state.site.radius_km} km`,
    lake && place >= 0 ? `${place + 1} of ${inRegion.length}` : ''].filter(Boolean).join('  ·  ');
  $('siteTitle').title = $('siteTitle').textContent;
}

// ------------------------------------------------------------------- point
const pointer = L.circle([0, 0], {radius: 2000, color: '#7fe9ff', weight: 2, fillOpacity: 0.08,
  interactive: false, pmIgnore: true, snapIgnore: true});
let picking = false;

function radius() {
  const value = parseFloat($('radius').value);
  if (!(value >= 0.5 && value <= 50)) throw new Error('Please enter a radius between 0.5 and 50 km.');
  return value;
}

function choosePoint(lat, lon) {
  clearMessages();
  if (Number.isNaN(lat) || Number.isNaN(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    throw new Error('Please enter latitude and longitude in degrees, for example 61.498 and -45.408.');
  }
  return choose({kind: 'point', id: $('pointName').value.trim(), lat, lon, radius_km: radius()});
}

const attempt = (action) => async () => {
  try { await action(); } catch (error) { showError(error); }
};

function startPicking() {
  if (isDrawing()) { message('Finish or cancel the drawing first.'); return; }
  pointer.setRadius(radius() * 1000);
  picking = true;
  $('pickButton').classList.add('on');
  $('map').classList.add('picking');
  message('Click on the centre of the lake. Esc cancels.');
}
export function stopPicking() {
  const was = picking;
  picking = false;
  pointer.remove();
  $('pickButton').classList.remove('on');
  $('map').classList.remove('picking');
  return was;
}

$('pickButton').onclick = attempt(() => (picking ? stopPicking() : startPicking()));
$('usePoint').onclick = attempt(() => choosePoint(parseFloat($('lat').value), parseFloat($('lon').value)));
map.on('mousemove', (event) => { if (picking) pointer.setLatLng(event.latlng).addTo(map); });
map.on('click', attemptClick);
async function attemptClick(event) {
  if (!picking) return;
  const {lat, lng} = event.latlng.wrap();
  $('lat').value = lat.toFixed(5);
  $('lon').value = lng.toFixed(5);
  // A new place must not get the name of the previous point.
  if ($('pointName').value.trim() === state.site?.id) $('pointName').value = '';
  stopPicking();
  try { await choosePoint(+lat.toFixed(5), +lng.toFixed(5)); } catch (error) { showError(error); }
}
for (const id of ['lat', 'lon', 'radius', 'pointName']) {
  $(id).addEventListener('keydown', (event) => { if (event.key === 'Enter') $('usePoint').click(); });
}

let points = [];
$('pointList').onchange = () => {
  const point = points[$('pointList').value];
  $('pointList').value = '';
  if (!point) return;
  $('lat').value = point.lat;
  $('lon').value = point.lon;
  $('radius').value = point.radius_km;
  $('pointName').value = point.id;
  choose(point);
};

// --------------------------------------------------------------- lake file
$('openLakes').onclick = () => $('lakeFile').click();
$('lakeFile').onchange = () => { openFile($('lakeFile').files[0]); $('lakeFile').value = ''; };
$('lakeSection').addEventListener('dragover', (event) => event.preventDefault());
$('lakeSection').addEventListener('drop', (event) => {
  event.preventDefault();
  openFile(event.dataTransfer.files[0]);
});

async function openFile(chosen) {
  if (!chosen || !mayLeave()) return;
  $('openLakes').disabled = true;
  $('openLakes').textContent = 'Reading the file…';
  try {
    const answer = await fetch('/api/lakes/open?name=' + encodeURIComponent(chosen.name),
      {method: 'POST', headers: {'Content-Type': 'application/octet-stream'}, body: chosen});
    const result = await answer.json();
    if (!answer.ok) throw new Error(result.message);
    showFile(result, true);
    $('pointSection').open = false;      // more room for the other sections
    message(`${result.lakes.length} lakes opened.`, 'good');
  } catch (error) { showError(error); }
  finally {
    $('openLakes').disabled = false;
    $('openLakes').textContent = 'Open GeoPackage…';
  }
}

async function changeColumns() {
  if (!mayLeave()) { showFile(file); return; }
  try {
    showFile(await askJson('/api/lakes/columns', {
      layer: $('layer').value,
      // Another layer has other columns, which are then recognised again.
      columns: $('layer').value !== file.layer ? null : {
        id: $('idColumn').value || null, name: $('nameColumn').value || null,
        region: $('regionColumn').value || null}}));
  } catch (error) { showError(error); showFile(file); }
}
for (const id of ['layer', 'idColumn', 'nameColumn', 'regionColumn']) $(id).onchange = changeColumns;

$('closeLakes').onclick = async () => {
  if (!mayLeave()) return;
  try {
    await ask('/api/lakes', undefined, 'DELETE');
    showFile(null);
    $('pointSection').open = true;
  } catch (error) { showError(error); }
};

function fillSelect(select, values, chosen, first) {
  select.replaceChildren(...(first === undefined ? [] : [new Option(first, '')]),
    ...values.map((value) => new Option(value, value)));
  select.value = chosen ?? '';
}

function showFile(opened, zoom = false) {
  file = opened;
  forgetLostLake();
  $('lakeTools').hidden = !file;
  $('openLakes').hidden = !!file;
  if (!file) { inRegion = listed = []; drawLakes(); updateSteppers(); return; }
  $('lakeFileName').textContent = file.file;
  $('lakeFileName').title = file.file;
  $('columns').firstElementChild.textContent =
    `Columns: ${[file.columns.id || 'numbered', file.columns.name, file.columns.region].filter(Boolean).join(', ')}`;
  $('layerRow').hidden = file.layers.length < 2;
  fillSelect($('layer'), file.layers, file.layer);
  fillSelect($('idColumn'), file.all_columns, file.columns.id, 'Number the lakes');
  fillSelect($('nameColumn'), file.all_columns, file.columns.name, 'None');
  fillSelect($('regionColumn'), file.all_columns, file.columns.region, 'None');

  const regions = [...new Set(file.lakes.map((lake) => lake.region).filter(Boolean))].sort();
  $('region').hidden = regions.length < 2;
  fillSelect($('region'), regions, '', 'All regions');
  $('search').value = '';
  filterLakes();
  refreshCounts();
  if (zoom && file.lakes.length) {
    map.fitBounds(L.latLngBounds(file.lakes.map((l) => [l.lat, l.lon])).pad(0.05), {animate: false, maxZoom: 9});
  }
}

const inOrder = new Intl.Collator(undefined, {numeric: true}).compare;
function filterLakes() {
  if (!file) return;
  const region = $('region').value, text = $('search').value.trim().toLowerCase();
  inRegion = file.lakes.filter((lake) => !region || lake.region === region)
    .sort((a, b) => inOrder(a.id, b.id));
  listed = inRegion.filter((lake) => !text || lake.id.toLowerCase().includes(text)
    || lake.name.toLowerCase().includes(text));
  // An exact ID comes first: a search for 3 should not start with 13.
  const exact = listed.findIndex((lake) => lake.id.toLowerCase() === text);
  if (exact > 0) listed.unshift(...listed.splice(exact, 1));
  listLakes();
  drawLakes();
  updateSteppers();
  if (state.site) showTitle();
}
$('region').onchange = () => { $('lakes').scrollTop = 0; filterLakes(); };
$('search').oninput = filterLakes;
$('search').onkeydown = (event) => {
  if (event.key === 'Enter' && listed.length) choose({kind: 'lake', id: listed[0].id});
};

function listLakes() {
  $('lakes').replaceChildren(...listed.slice(0, MOST_ROWS).map((lake) => {
    const row = document.createElement('button');
    row.className = 'lake';
    row.setAttribute('role', 'option');
    row.dataset.id = lake.id;
    row.title = `${lake.id} ${lake.name}`;
    row.tabIndex = -1;        // the search field and Shift + arrow keys serve the keyboard
    const add = (className, text) => {
      const part = document.createElement('span');
      part.className = className;
      part.textContent = text;
      row.append(part);
    };
    add('', lake.id);
    add('name', lake.name);
    if (counts[lake.id]) add('done', `✓ ${counts[lake.id]}`);
    add('', `${lake.area_km2.toFixed(2)} km²`);
    row.onclick = () => choose({kind: 'lake', id: lake.id});
    return row;
  }));
  const finished = listed.filter((lake) => counts[lake.id]).length;
  $('lakeCount').textContent = `${listed.length} ${listed.length === 1 ? 'lake' : 'lakes'}, ${finished} with saved outlines (✓)` +
    (listed.length > MOST_ROWS ? `. The first ${MOST_ROWS} are listed; search to find the others.` : '');
  markSelected();
}

function markSelected() {
  const id = state.site?.kind === 'lake' ? state.site.id : null;
  for (const row of $('lakes').children) {
    const selected = row.dataset.id === id;
    row.setAttribute('aria-selected', selected);
    if (selected) row.scrollIntoView({block: 'nearest'});
  }
  updateSteppers();
}

/** Go to the previous (-1) or next (+1) lake of the region. */
export function stepLake(step) {
  const lake = inRegion[lakePosition() + step];
  if (lake) choose({kind: 'lake', id: lake.id});
}
const lakePosition = () => (state.site?.kind === 'lake'
  ? inRegion.findIndex((lake) => lake.id === state.site.id) : -1);
function updateSteppers() {
  const position = lakePosition();
  $('previousLake').hidden = $('nextLake').hidden = !file;
  $('previousLake').disabled = position <= 0;
  $('nextLake').disabled = position >= inRegion.length - 1;
}
$('previousLake').onclick = () => stepLake(-1);
$('nextLake').onclick = () => stepLake(+1);

// Lakes as dots on the map while it shows a large area.
const dots = L.layerGroup();
function drawLakes() {
  dots.clearLayers();
  for (const lake of inRegion) {
    const text = document.createElement('span');       // text, never HTML from the file
    text.textContent = `${lake.id} ${lake.name}`;
    L.circleMarker([lake.lat, lake.lon], {renderer: canvas, radius: 5, weight: 1.5, color: '#fff',
      fillColor: counts[lake.id] ? '#2e7d32' : '#0b5cad', fillOpacity: 0.95, pmIgnore: true, snapIgnore: true})
      .bindTooltip(text)
      .on('click', () => { if (!picking && !isDrawing()) choose({kind: 'lake', id: lake.id}); })
      .addTo(dots);
  }
  showDots();
}
function showDots() {
  if (map.getZoom() < 10) dots.addTo(map); else dots.remove();
}
map.on('zoomend', showDots);

// ------------------------------------------------------------------- start
async function refreshCounts() {
  try {
    const saved = await askJson('/api/outlines/sites');
    counts = saved.lakes;
    points = saved.points;
    $('earlierPoints').hidden = !points.length;
    $('pointList').replaceChildren(new Option('Choose…', ''),
      ...points.map((point, i) => new Option(`${point.id} (${point.n})`, i)));
    if (file) { listLakes(); drawLakes(); }
  } catch (error) { showError(error); }
}
on('outlines changed', refreshCounts);

export async function startSites() {
  updateSteppers();
  const opened = await askJson('/api/lakes');
  if (opened) showFile(opened, true); else refreshCounts();
}

