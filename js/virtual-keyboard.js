// On-screen keyboard for installations without a physical one.
//
// It is a plain text deck (digits, QWERTY, space, backspace, enter) that types
// into the spotlight's search field. It carries no application shortcuts on
// purpose: `Enter` is here because it is the only way to pick a result, and the
// magnifier button doubles as the way out of the search (there is no `ESC`).
//
// The deck lives inside `#spotlight-box`, so it is shown and hidden with the
// search itself; `js/search.js` only flips the `has-keyboard` class that turns
// the results into a scrolling pane above the keys.
import { IS_TOUCHSCREEN_ONLY } from './params.js';

const SEARCH_INPUT_ID = 'search-input';

function searchInput() {
  return document.getElementById(SEARCH_INPUT_ID);
}

// Inserting through the value + an `input` event (rather than synthesising
// keydowns) is what keeps the existing search pipeline working: the debounce,
// the live dimming and the query all hang off that event.
function insertText(text) {
  const input = searchInput();
  if (!input) return;

  // A previous tap may have moved the focus (e.g. onto a result); typing should
  // always land in the query.
  if (document.activeElement !== input) {
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? input.value.length;
  input.setRangeText(text, start, end, 'end');
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function backspace() {
  const input = searchInput();
  if (!input) return;

  if (document.activeElement !== input) input.focus();

  const start = input.selectionStart ?? 0;
  const end = input.selectionEnd ?? 0;
  if (start === end) {
    if (start === 0) return;
    input.setRangeText('', start - 1, start, 'end');
  } else {
    input.setRangeText('', start, end, 'end');
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

// Reuses the spotlight's own Enter handler (`selectCurrent`) by dispatching the
// event it listens for.
function enter() {
  const input = searchInput();
  if (!input) return;
  input.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Enter',
    bubbles: true,
    cancelable: true,
  }));
}

function pressKey(key) {
  if (key === 'Backspace') backspace();
  else if (key === 'Enter') enter();
  else insertText(key);
}

export function initVirtualKeyboard() {
  const deck = document.getElementById('virtual-keyboard');
  if (!deck) return;

  // Wired only for a touch screen: with a real keyboard the deck would be
  // second-class input, and its CSS would take the results dropdown away.
  if (!IS_TOUCHSCREEN_ONLY) {
    deck.hidden = true;
    return;
  }

  // Act on pointerdown, like a hardware key: it is immediate on touch and it
  // also means preventDefault() can stop the tap from taking the focus away
  // from the search field (without it the caret disappears and the next
  // characters land nowhere).
  deck.addEventListener('pointerdown', (event) => {
    const key = event.target.closest('button[data-key]');
    if (!key) return;
    event.preventDefault();
    event.stopPropagation();
    pressKey(key.dataset.key);
  });

  // Belt and braces: keep a synthesised click from reaching the global click
  // handler, which raycasts into the scene.
  deck.addEventListener('click', (event) => event.stopPropagation());
}
