/* Helpers and the state that all parts of the page share. */

export const $ = (id) => document.getElementById(id);

export const state = {
  site: null,       // {kind, id, name, region, lon, lat, radius_km, shape}
  images: [],       // images of the site, oldest first
  chosen: -1,       // number of the image the user asked for
  shown: -1,        // number of the image that is visible on the map
};

// ------------------------------------------------------------------ events
const listeners = {};
export const on = (event, action) => (listeners[event] ??= []).push(action);
export const tell = (event, value) => (listeners[event] || []).forEach((action) => action(value));

// ------------------------------------------------------------------ server
export async function ask(path, body, method) {
  let answer;
  try {
    answer = await fetch(path, body === undefined ? {method: method || 'GET'} : {
      method: method || 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(body)});
  } catch {
    throw new Error('The tool does not answer. Is its window still open?');
  }
  if (answer.ok) return answer;
  const details = await answer.json().catch(() => ({}));
  const error = new Error(details.message || `Error ${answer.status}`);
  Object.assign(error, details);
  if (['signin', 'project'].includes(error.code) && !path.startsWith('/api/account')) {
    tell('account problem', error);
  }
  throw error;
}
export const askJson = async (...request) => (await ask(...request)).json();

/** The part of a site that the server needs to find it again. */
export const siteKey = ({kind, id, lon, lat, radius_km}) =>
  kind === 'lake' ? {kind, id, lon, lat} : {kind, id, lon, lat, radius_km};

// ---------------------------------------------------------------- messages
/** Short message on the map. Errors stay until they are closed or a new location is chosen. */
export function message(text, kind = '', action = null) {
  const box = document.createElement('div');
  box.className = `message ${kind}`;
  if (kind === 'error') box.setAttribute('role', 'alert');
  const add = (tag, content, onclick) => {
    const element = document.createElement(tag);
    element.textContent = content;
    if (onclick) element.onclick = onclick;
    box.append(element);
    return element;
  };
  add('span', text);
  if (action) add('button', action.text, () => { box.remove(); action.run(); });
  const close = add('button', '×', () => box.remove());
  close.className = 'icon';
  close.setAttribute('aria-label', 'Close message');
  // A new message replaces the earlier hints and an error with the same text.
  for (const old of [...$('messages').children]) {
    if (!old.classList.contains('error') || old.firstChild.textContent === text) old.remove();
  }
  $('messages').append(box);
  while ($('messages').children.length > 3) $('messages').firstChild.remove();
  if (kind !== 'error') setTimeout(() => box.remove(), action ? 10000 : 5000);
}

export const clearMessages = () => $('messages').replaceChildren();
on('site', clearMessages);

/** Show an error, unless the sign-in window already explains it. */
export function showError(error, action) {
  if (error.code !== 'signin' && error.code !== 'project') message(error.message, 'error', action);
}

export function busy(text) {
  $('busy').hidden = !text;
  $('busy').textContent = text || '';
}

// ------------------------------------------------------------------- dates
export const dateOf = (image) => new Date(image.ts).toISOString().slice(0, 10);
export const timeOf = (image) => new Date(image.ts).toISOString().slice(11, 16);

export const LABEL_COLOURS = {'pre-drainage': '#0a7cff', 'post-drainage': '#e8590c'};

export const NAMES = {S2: 'Sentinel-2', S1: 'Sentinel-1', L9: 'Landsat 9', L8: 'Landsat 8',
  L7: 'Landsat 7', L5: 'Landsat 5', L4: 'Landsat 4', MSS: 'Landsat MSS', AST: 'ASTER'};

// ---------------------------------------------- inputs that are remembered
const storageKey = (input) => 'glof-webtool ' + (input.id || input.value);
export function rememberInputs() {
  for (const input of document.querySelectorAll('[data-keep]')) {
    const field = input.matches('details') ? 'open' : input.type === 'checkbox' ? 'checked' : 'value';
    const stored = localStorage.getItem(storageKey(input));
    if (stored !== null) input[field] = field === 'value' ? stored : stored === 'true';
    input.addEventListener(field === 'open' ? 'toggle' : 'change', () => localStorage.setItem(storageKey(input), input[field]));
  }
}
