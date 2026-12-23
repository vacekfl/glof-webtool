/* Start of the page, keyboard shortcuts and small explanations. */

import {$, message, rememberInputs, showError} from './common.js';
import {applyScale, describeScale} from './map.js';
import {checkAccount} from './account.js';
import {load, step, stepYear, updateFilters} from './images.js';
import {startSites, stepLake, stopPicking} from './site.js';
import {cancelDrawing, extractWater, fillHoles, save, setLabel, startDrawing, undo} from './outline.js';

// ---------------------------------------------------------------- shortcuts
// [key, shown as, explanation, action]
const SHORTCUTS = [
  ['ArrowLeft', '←', 'Previous image', () => step(-1)],
  ['ArrowRight', '→', 'Next image', () => step(+1)],
  ['PageUp', 'Page ↑', 'Same date one year earlier', () => stepYear(-1)],
  ['PageDown', 'Page ↓', 'Same date one year later', () => stepYear(+1)],
  ['Shift+ArrowLeft', 'Shift ←', 'Previous lake', () => stepLake(-1)],
  ['Shift+ArrowRight', 'Shift →', 'Next lake', () => stepLake(+1)],
  ['l', 'L', 'Load images', load],
  ['d', 'D', 'Draw an outline', startDrawing],
  ['e', 'E', 'Extract water', extractWater],
  ['f', 'F', 'Fill holes', fillHoles],
  ['Backspace', '⌫', 'Undo the last point or change (also Ctrl Z)', undo],
  ['1', '1', 'Label: pre-drainage', () => setLabel('pre-drainage')],
  ['2', '2', 'Label: post-drainage', () => setLabel('post-drainage')],
  ['s', 'S', 'Save the outline', () => save()],
  ['o', 'O', 'Show or hide saved outlines', () => $('showSaved').click()],
  ['z', 'Z', 'Zoom to the chosen scale', applyScale],
  ['Escape', 'Esc', 'Cancel picking or drawing', () => stopPicking() || cancelDrawing()],
  ['?', '?', 'Show this list', () => $('shortcuts').showModal()],
];
const REPEATABLE = new Set(['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown']);

document.addEventListener('keydown', (event) => {
  if (document.querySelector('dialog[open]')) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z'
      && !event.target.matches('input[type=text], input[type=search], input[type=number]')) {
    undo();
    event.preventDefault();
    return;
  }
  if (event.ctrlKey || event.altKey || event.metaKey) return;
  if (event.key === 'Escape' && document.querySelector(':popover-open')) return;
  // Keys belong to a field while the user types in it.
  if (event.key !== 'Escape'
      && event.target.matches('select, input:not([type=checkbox], [type=radio])')) return;
  const arrow = event.key.startsWith('Arrow');
  const key = (event.shiftKey && arrow ? 'Shift+' : '') + (event.key.length === 1 ? event.key.toLowerCase() : event.key);
  const shortcut = SHORTCUTS.find(([name]) => name === key);
  if (!shortcut || (event.repeat && !REPEATABLE.has(key))) return;
  event.preventDefault();
  shortcut[3]();
});

for (const [, shown, explanation] of SHORTCUTS) {
  const key = document.createElement('dt'), text = document.createElement('dd');
  key.append(Object.assign(document.createElement('kbd'), {textContent: shown}));
  text.textContent = explanation;
  $('shortcuts').querySelector('dl').append(key, text);
}
$('helpButton').onclick = () => $('shortcuts').showModal();
$('panelButton').onclick = () => $('panel').classList.toggle('closed');

// Lists keep the keyboard after a choice; give it back to the shortcuts.
document.addEventListener('change', (event) => { if (event.target.matches('select')) event.target.blur(); });

// ------------------------------------------- explanations next to their button
for (const note of document.querySelectorAll('[popover]')) {
  note.addEventListener('toggle', (event) => {
    if (event.newState !== 'open') return;
    const button = document.querySelector(`[popovertarget=${note.id}]`).getBoundingClientRect();
    const {width, height} = note.getBoundingClientRect();
    note.style.left = `${Math.max(8, Math.min(button.left, innerWidth - width - 8))}px`;
    note.style.top = `${Math.max(8, button.bottom + 6 + height < innerHeight ? button.bottom + 6 : button.top - height - 6)}px`;
  });
}

// -------------------------------------------------------------------- start
rememberInputs();
describeScale();
updateFilters();
startSites().catch(showError);
checkAccount().then((status) => {
  for (const id of ['fromYear', 'toYear']) {
    $(id).min = status.first_year;
    $(id).max = status.this_year;
  }
  if (!$('toYear').value) $('toYear').value = status.this_year;
  updateFilters();
}).catch(showError);
window.addEventListener('unhandledrejection', (event) => message(String(event.reason?.message || event.reason), 'error'));
