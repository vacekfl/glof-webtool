/* The map with background, scale bar and drawing library. */

import {$, state} from './common.js';

export const map = L.map('map', {
  zoomControl: false, keyboard: false, zoomSnap: 0, zoomDelta: 1, wheelPxPerZoomLevel: 90,
  center: [70, -42], zoom: 4, maxZoom: 18, worldCopyJump: true});
L.control.zoom({position: 'bottomright'}).addTo(map);
L.control.scale({imperial: false, maxWidth: 160, position: 'bottomleft'}).addTo(map);
map.attributionControl.setPrefix('Leaflet');
L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  {maxZoom: 18, attribution: 'Powered by Esri | Esri, Vantor, Earthstar Geographics, and the GIS User Community'}).addTo(map);
// No tooltips: they follow the pointer and hide the edge that is being traced.
map.pm.setGlobalOptions({tooltips: false, allowSelfIntersection: false, limitMarkersToCount: 200});

// Shared by all large layers: a second canvas would keep the mouse from the first.
export const canvas = L.canvas({padding: 0.3});

new ResizeObserver(() => map.invalidateSize({animate: false})).observe($('mapArea'));

export const isDrawing = () => map.pm.globalDrawModeEnabled();

// ------------------------------------------------------- outline of the site
let boundary = null;
export function drawBoundary() {
  boundary?.remove();
  boundary = null;
  if (!state.site || !$('showBoundary').checked) return;
  const line = (style) => L.geoJSON(state.site.shape,
    {style: {fill: false, interactive: false, ...style}, pmIgnore: true, snapIgnore: true});
  // Light line on a dark one: visible on snow and on dark water.
  boundary = L.layerGroup([line({color: '#10202c', weight: 4, opacity: 0.55}),
    line({color: '#7fe9ff', weight: 1.8, dashArray: '7 5'})]).addTo(map);
}
$('showBoundary').addEventListener('change', drawBoundary);

export function zoomToSite() {
  map.fitBounds(L.geoJSON(state.site.shape).getBounds().pad(0.35), {animate: false, maxZoom: 15});
}

// ------------------------------------------------------ same scale for all
// "1:50 000" follows the usual convention of 96 pixels per inch. With the size of
// the screen, the scale is exact. The zoom level makes up for the stretching of
// the web map towards the poles.
const INCH = 0.0254;
const METRES_PER_PIXEL_AT_EQUATOR = 156543.03392;

function pixelSize() {
  const diagonal = parseFloat($('screenSize').value);
  if (!(diagonal > 0)) return INCH / 96;
  return diagonal * INCH / Math.hypot(screen.width, screen.height);
}

export function applyScale() {
  const scale = +$('scale').value;
  if (!scale) return;
  const latitude = map.getCenter().lat * Math.PI / 180;
  map.setZoom(Math.log2(METRES_PER_PIXEL_AT_EQUATOR * Math.cos(latitude) / (scale * pixelSize())),
    {animate: false});
}

export function describeScale() {
  const scale = +$('scale').value;
  $('scaleText').textContent = 'Scale: ' + (scale ? $('scale').selectedOptions[0].text : 'free');
  $('scaleInfo').textContent = scale ? `One screen pixel is ${(scale * pixelSize()).toFixed(1)} m.` : '';
}
for (const id of ['scale', 'screenSize']) {
  $(id).addEventListener('change', () => { describeScale(); applyScale(); });
}
