// The Visualizzazione menu in the top-left panel.
//
// It is the visible control; the native #toggle-3d and #model-select stay in
// the DOM because js/ui.js owns the state and the keyboard shortcuts. The menu
// writes them and fires `change`; it reads them back on every frame because
// ui.js also moves them without events (startup, G, entering and leaving
// Cronologia).
export function initViewMenu() {
  const menu = document.getElementById('af-menu');
  const toggle3D = document.getElementById('toggle-3d');
  const modelSelect = document.getElementById('model-select');
  if (!menu || !toggle3D || !modelSelect) return;

  const toggle = document.getElementById('af-toggle');
  const dropdown = document.getElementById('af-dropdown');
  if (!toggle || !dropdown) return;

  // Keys handled here must not also reach the scene: arrows step between
  // images and Esc resets the view.
  const keep = (e) => {
    e.preventDefault();
    e.stopPropagation();
  };

  // --- State comes from the real controls --------------------------------
  function currentState() {
    const sort = modelSelect.value;
    // Cronologia has neither 3D nor 2D: both stay selectable, neither checked.
    const view = sort === 'grid' ? null : (toggle3D.checked ? '3d' : '2d');
    return { view, sort };
  }

  // --- Row 1: 3D / 2D ------------------------------------------------------
  const viewBtns = [...menu.querySelectorAll('[data-view]')];

  function renderView(view) {
    toggle.dataset.state = view || 'none';
    // Cronologia has no 3D/2D choice: the switch leaves the card entirely.
    menu.classList.toggle('is-chronology', view === null);
    viewBtns.forEach((button, i) => {
      const on = button.dataset.view === view;
      button.setAttribute('aria-checked', on);
      // With nothing selected, Tab reaches the first button only.
      button.tabIndex = on || (view === null && i === 0) ? 0 : -1;
    });
  }

  function setView(view) {
    if (view === currentState().view) return;
    toggle3D.checked = view === '3d';
    toggle3D.dispatchEvent(new Event('change', { bubbles: true }));
    sync();
  }

  viewBtns.forEach((button, i) => {
    // It reads as a switch: clicking the active entry flips to the other.
    button.addEventListener('click', () => {
      const { view } = currentState();
      setView(view === button.dataset.view
        ? (view === '3d' ? '2d' : '3d')
        : button.dataset.view);
    });
    button.addEventListener('keydown', (e) => {
      if (!['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      keep(e);
      const step = (e.key === 'ArrowRight' || e.key === 'ArrowDown') ? 1 : -1;
      const next = viewBtns[(i + step + viewBtns.length) % viewBtns.length];
      setView(next.dataset.view);
      next.focus();
    });
  });

  // --- Row 2: the view selector -------------------------------------------
  const items = [...dropdown.querySelectorAll('.af-item')];
  const options = items.map(item => item.querySelector('.af-option'));
  let isOpen = false;
  let closeTimer = null;

  const selectedIndex = () =>
    Math.max(0, options.findIndex(o => o.getAttribute('aria-selected') === 'true'));

  function renderSort(value) {
    options.forEach((option, i) => {
      const on = option.dataset.value === value;
      option.setAttribute('aria-selected', on);
      items[i].classList.toggle('is-selected', on);
    });
    syncFocusable();
  }

  // Closed, Tab reaches only the selected option.
  function syncFocusable() {
    const selected = selectedIndex();
    options.forEach((option, i) => {
      const reachable = isOpen || i === selected;
      option.tabIndex = reachable ? 0 : -1;
      if (reachable) option.removeAttribute('aria-hidden');
      else option.setAttribute('aria-hidden', 'true');
    });
    dropdown.setAttribute('aria-expanded', isOpen);
  }

  function open() {
    clearTimeout(closeTimer);
    isOpen = true;
    dropdown.classList.add('is-open');
    syncFocusable();
  }

  function close(returnFocus) {
    clearTimeout(closeTimer);
    isOpen = false;
    dropdown.classList.remove('is-open');
    syncFocusable();
    if (returnFocus) options[selectedIndex()].focus({ preventScroll: true });
  }

  function choose(i) {
    const value = options[i].dataset.value;
    if (value !== modelSelect.value) {
      modelSelect.value = value;
      modelSelect.dispatchEvent(new Event('change', { bubbles: true }));
    }
    sync();
    // Let the dot be seen moving, then close at leisure.
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => close(true), 260);
  }

  options.forEach((option, i) => {
    option.addEventListener('click', () => {
      if (!isOpen) open();
      else choose(i);
    });
    option.addEventListener('keydown', (e) => {
      if (!isOpen) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          keep(e);
          open();
        }
        return;
      }
      if (e.key === 'ArrowDown') { keep(e); options[(i + 1) % options.length].focus(); }
      if (e.key === 'ArrowUp') { keep(e); options[(i - 1 + options.length) % options.length].focus(); }
      if (e.key === 'Escape') { keep(e); close(true); }
      if (e.key === 'Tab') close(false);
    });
  });

  // A tap or click anywhere else closes the list.
  document.addEventListener('pointerdown', (e) => {
    if (isOpen && !dropdown.contains(e.target)) close(false);
  }, true);

  // --- Mirror the controls, including the changes made without events ------
  let last = '';
  function sync() {
    const state = currentState();
    const key = `${state.view}|${state.sort}`;
    if (key === last) return;
    last = key;
    renderView(state.view);
    renderSort(state.sort);
  }

  (function loop() {
    sync();
    requestAnimationFrame(loop);
  })();
}
