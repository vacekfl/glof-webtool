/* Drawing an outline, extracting water, saving, and the list of saved outlines. */

import {$, ask, askJson, busy, dateOf, LABEL_COLOURS, message, NAMES, on, showError, siteKey, state, tell} from './common.js';
import {applyScale, canvas, isDrawing, map} from './map.js';
import {hasWaterIndex, show} from './images.js';
import {beforeLeaving, stopPicking} from './site.js';

/* The outline that is being made. It keeps the image and the site it was made on, so
 * that it is saved with the right date even if another image is shown later.
 *   {layer, site, image, source, ndwi, nir, history}; history holds the earlier shapes */
let outline = null;
let startedOn = null;       // site and image when the drawing began
let water = null;           // extracted polygons: {layer, image, ndwi, nir}
let extracting = false;
let saving = false;

const visibleImage = () => (state.shown === state.chosen ? state.images[state.shown] : undefined);
const label = () => document.querySelector('input[name=label]:checked').value;
export const setLabel = (value) => {
  document.querySelector(`input[name=label][value=${value}]`).checked = true;
  colourOutline();
};

// ------------------------------------------------------------- current outline
function begin(layer, details) {
  const previous = outline;
  outline?.layer.remove();
  outline = {layer, history: [], ...details};
  layer.options.pmIgnore = false;
  layer.addTo(map);
  // Extracted polygons touch themselves in pixel corners; the server repairs that.
  layer.pm.enable({allowSelfIntersection: true, limitMarkersToCount: 200, snappable: false});
  let before = layer.toGeoJSON().geometry;
  layer.on('pm:edit', () => {
    outline.history.push(before);
    before = layer.toGeoJSON().geometry;
  });
  colourOutline();
  updateTools();
  if (previous && !details.quiet) {
    const {layer: old, ...rest} = previous;
    message('The outline was replaced.', '', {text: 'Undo',
      run: () => { if (state.site === rest.site) begin(copy(old.toGeoJSON().geometry), {...rest, quiet: true}); }});
  }
}
const copy = (geometry) => L.geoJSON(geometry).getLayers()[0];

/** Replace the shape of the current outline and keep everything else. */
function reshape(geometry, history) {
  const {layer, ...details} = outline;
  layer.remove();
  outline = null;
  begin(copy(geometry), {...details});
  outline.history = history;
}

function colourOutline() {
  outline?.layer.setStyle({color: LABEL_COLOURS[label()], weight: 3, opacity: 1, fillOpacity: 0.08});
}
for (const input of document.querySelectorAll('input[name=label]')) input.onchange = colourOutline;

function forgetOutline() {
  outline?.layer.remove();
  outline = null;
  $('notes').value = '';
  updateTools();
}

export function undo() {
  if (isDrawing()) { map.pm.Draw.Polygon._removeLastVertex(); return; }
  if (!outline?.history.length) return;
  const history = outline.history.slice();
  reshape(history.pop(), history);
}

const mayDiscard = () => (!outline && !isDrawing()) || confirm(outline
  ? `The outline of ${dateOf(outline.image)} is not saved. Discard it?`
  : 'The drawing is not finished. Discard it?');
beforeLeaving(() => {
  if (!mayDiscard()) return false;
  cancelDrawing();
  forgetOutline();
  return true;
});
window.addEventListener('beforeunload', (event) => { if (outline || isDrawing()) event.preventDefault(); });

$('discard').onclick = () => { if (mayDiscard()) forgetOutline(); };

function updateTools() {
  const image = visibleImage();
  $('draw').disabled = !image && !isDrawing();
  $('draw').classList.toggle('on', isDrawing());
  $('extract').disabled = !hasWaterIndex(image) || extracting || isDrawing();
  $('extract').title = image && !hasWaterIndex(image)
    ? 'Only possible with Sentinel-2 and Landsat 4–9. Please draw the outline.' : '';
  $('fill').disabled = !outline || !hasHoles(outline.layer.toGeoJSON().geometry);
  $('clearWater').disabled = !water;
  $('save').disabled = saving;
  $('outlineBar').hidden = !outline;
  if (!outline) return;
  $('outlineText').textContent = `${NAMES[outline.image.sat]} ${dateOf(outline.image)}`;
  $('outlineText').title = 'The outline is saved with this date';
}
on('image', updateTools);

on('site', () => { cancelDrawing(); forgetOutline(); clearWater(); listSaved(); });

// ------------------------------------------------------------------- drawing
export function startDrawing() {
  if (isDrawing()) { cancelDrawing(); return; }
  const image = visibleImage();
  if (!image) return;
  stopPicking();
  startedOn = {site: state.site, image};
  applyScale();
  map.pm.enableDraw('Polygon', {snappable: false,
    templineStyle: {color: '#00c853'}, hintlineStyle: {color: '#00c853', dashArray: '5 5'},
    pathOptions: {color: '#00c853'}});
  updateTools();
}
export function cancelDrawing() {
  const was = isDrawing();
  if (was) map.pm.disableDraw();
  updateTools();
  return was;
}
$('draw').onclick = startDrawing;
// The date is that of the image on which the first point was set.
map.on('pm:drawstart', ({workingLayer}) => workingLayer.once('pm:vertexadded', () => {
  startedOn.image = state.images[state.shown] ?? startedOn.image;
}));
map.on('pm:drawend', () => setTimeout(() => {
  if (water && water.image !== visibleImage()) clearWater();
  updateTools();
}));
map.on('pm:create', ({layer}) => {
  const guide = water?.image === startedOn.image ? water : null;
  map.pm.disableDraw();
  begin(layer, {...startedOn, source: guide ? 'manual_ndwi_guided' : 'manual', ndwi: guide?.ndwi, nir: guide?.nir});
});

// ---------------------------------------------------------------- fill holes
const rings = (geometry) => (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates);
const hasHoles = (geometry) => rings(geometry).some((polygon) => polygon.length > 1);
export function fillHoles() {
  if (!outline) return;
  const geometry = outline.layer.toGeoJSON().geometry;
  if (!hasHoles(geometry)) return;
  const outer = rings(geometry).map((polygon) => [polygon[0]]);
  const history = [...outline.history, geometry];
  reshape(outer.length === 1 ? {type: 'Polygon', coordinates: outer[0]}
    : {type: 'MultiPolygon', coordinates: outer}, history);
  message('Holes were filled. Backspace brings them back.');
}
$('fill').onclick = fillHoles;

// ------------------------------------------------------------- extract water
function clearWater() { water?.layer.remove(); water = null; updateTools(); }
$('clearWater').onclick = clearWater;

export async function extractWater() {
  const image = visibleImage(), site = state.site;
  if (!hasWaterIndex(image) || extracting || isDrawing()) return;
  const ndwi = +$('ndwi').value, nir = +$('nir').value;
  extracting = true;
  updateTools();
  busy('Extracting water…');
  try {
    const found = await askJson('/api/water', {site: siteKey(site), ids: image.ids, sat: image.sat, ndwi, nir});
    if (state.site !== site || visibleImage() !== image) return;      // the user moved on
    clearWater();
    if (!found.features.length) {
      message('No water found. Lower the NDWI limit or raise the near-infrared limit (⚙).', 'error');
      return;
    }
    const layer = L.geoJSON(found, {
      style: {color: '#ff2fd0', weight: 2, fillOpacity: 0.12},
      renderer: canvas, pmIgnore: true,
      onEachFeature: (feature, polygon) => polygon.on('click', () => {
        if (isDrawing()) return;       // only a guide while drawing
        if (outline?.history.length || outline?.source.startsWith('manual')) {
          message('Save or discard the present outline first.');
          return;
        }
        begin(copy(feature.geometry), {site, image, source: 'ndwi_extract', ndwi, nir, quiet: true});
        message(`Polygon of ${feature.properties.area_km2.toFixed(2)} km² selected. Drag points to correct it.`);
      })}).addTo(map);
    water = {layer, image, ndwi, nir};
    message(`${found.features.length} water polygons${found.more ? ' (only the largest)' : ''}. Click one to use it, or draw on top.`);
  } catch (error) { showError(error); }
  finally { extracting = false; busy(''); updateTools(); }
}
$('extract').onclick = extractWater;
// Extracted polygons belong to one image.
on('image', (image) => { if (water && image !== water.image && !isDrawing()) clearWater(); });

// ---------------------------------------------------------------------- save
export async function save(replace = false) {
  if (!outline || saving || isDrawing()) return;
  const sent = outline;
  let replaceIt = false;
  saving = true;
  updateTools();
  try {
    const result = await askJson('/api/outlines', {
      site: siteKey(sent.site), replace,
      scene: {ids: sent.image.ids, sat: sent.image.sat, ts: sent.image.ts},
      outline: {geometry: sent.layer.toGeoJSON().geometry, label: label(), source: sent.source,
        edited: sent.history.length > 0, ndwi: sent.ndwi ?? null, nir: sent.nir ?? null, notes: $('notes').value}});
    if (outline === sent) forgetOutline();
    clearWater();
    message(`Outline saved (${result.area_km2.toFixed(2)} km²).`, 'good');
    listSaved();
    tell('outlines changed');
  } catch (error) {
    if (error.code === 'exists') replaceIt = confirm(`${error.message} Replace it?`);
    else showError(error);
  } finally { saving = false; updateTools(); }
  if (replaceIt) await save(true);
}
$('save').onclick = () => save();

// ------------------------------------------------------------ saved outlines
const savedLayer = L.layerGroup();
function showSaved() { if ($('showSaved').checked) savedLayer.addTo(map); else savedLayer.remove(); }
$('showSaved').addEventListener('change', showSaved);

async function listSaved() {
  const site = state.site;
  let rows = [];
  if (site) try { rows = await askJson('/api/outlines/list', {site: siteKey(site)}); }
  catch (error) { showError(error); return; }
  if (state.site !== site) return;
  savedLayer.clearLayers();
  $('savedCount').textContent = rows.length ? `(${rows.length})` : '';
  $('savedList').replaceChildren(...rows.map((row) => {
    const layer = L.geoJSON(row.geometry, {interactive: false, pmIgnore: true, snapIgnore: true,
      style: {color: LABEL_COLOURS[row.label], weight: 2, fillOpacity: 0.05}}).addTo(savedLayer);
    const line = document.createElement('div');
    line.className = 'saved';
    const open = document.createElement('button');
    const colour = document.createElement('i');
    colour.className = 'key';
    colour.style.background = LABEL_COLOURS[row.label];
    const area = document.createElement('small');
    area.textContent = `${row.area_km2.toFixed(2)} km²`;
    open.append(colour, `${row.date} ${row.label.replace('-drainage', '')}`, area);
    open.title = `${NAMES[row.satellite]}${row.notes ? '. ' + row.notes : ''}. Click to show it.`;
    open.onclick = () => {
      if (!$('showSaved').checked) $('showSaved').click();
      map.fitBounds(layer.getBounds().pad(0.3), {animate: false});
      const i = state.images.findIndex((image) => image.ids[0] === row.image_id.split(';')[0]);
      if (i >= 0) show(i);
    };
    const remove = document.createElement('button');
    remove.className = 'icon';
    remove.textContent = '×';
    remove.title = 'Delete this outline';
    remove.setAttribute('aria-label', `Delete the outline of ${row.date}`);
    remove.onclick = async () => {
      if (!confirm(`Delete the ${row.label} outline of ${row.date}? This cannot be undone.`)) return;
      try { await ask('/api/outlines/' + row.id, undefined, 'DELETE'); } catch (error) { showError(error); }
      listSaved();
      tell('outlines changed');
    };
    line.append(open, remove);
    return line;
  }));
  if (!rows.length) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent = site ? 'None for this location yet.' : '';
    $('savedList').append(empty);
  }
  showSaved();
  tell('outlines listed', rows);
}

// -------------------------------------------------------------------- export
for (const button of document.querySelectorAll('[data-export]')) {
  button.onclick = async () => {
    $('exportMenu').hidePopover();
    const here = 'site' in button.dataset;
    if (here && !state.site) { message('Choose a location first.', 'error'); return; }
    try {
      const answer = await ask('/api/export',
        {format: button.dataset.export, site: here ? siteKey(state.site) : null});
      const link = document.createElement('a');
      link.href = URL.createObjectURL(await answer.blob());
      link.download = answer.headers.get('X-File-Name');
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    } catch (error) { showError(error); }
  };
}
updateTools();
