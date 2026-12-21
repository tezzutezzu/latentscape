// Search engine (inverted index) and its UI controller.
import { S } from './state.js';
import { IS_TOUCHSCREEN_ONLY } from './params.js';
import { updateSelectionDim } from './scene.js';
import { t } from './i18n.js';

class SearchEngine {
  constructor(data) {
    this.data = data;
    this.buildIndex();
    this.cache = new Map();
    this.popularSearches = [];
  }

  buildIndex() {
    this.searchIndex = [];
    this.invertedIndex = new Map();

    for (const [idx, item] of this.data.entries()) {
      const searchText = item.search_text || '';
      const tokens = item.search_tokens || [];
      const caption = item.caption || '';
      const filename = item.filename || '';
      const keywords = item.keywords || [];
      this.searchIndex.push({
        index: idx,
        text: searchText,
        tokens: new Set(tokens),
        caption: caption,
        filename: filename,
        keywords: keywords
      });

      for (const token of tokens) {
        if (!this.invertedIndex.has(token)) {
          this.invertedIndex.set(token, new Set());
        }
        this.invertedIndex.get(token).add(idx);
      }
    }
  }

  search(query, topK = 20) {
    if (!query || query.length < 1) return [];

    const cacheKey = query.toLowerCase();
    if (this.cache.has(cacheKey)) {
      return this.cache.get(cacheKey);
    }

    const terms = query.toLowerCase().split(/\s+/).filter(t => t.length > 0);
    const docScores = new Map();

    for (const term of terms) {
      const exactMatches = this.invertedIndex.get(term) || new Set();

      for (const item of this.searchIndex) {
        let score = 0;
        let matched = false;

        if (item.tokens.has(term)) {
          score += 2;
          matched = true;
        }

        for (const token of item.tokens) {
          if (token.includes(term) && term.length > 2) {
            const ratio = term.length / token.length;
            if (ratio > 0.3) {
              score += ratio;
              matched = true;
            }
          }
        }

        if (item.caption.toLowerCase().includes(term)) {
          score += 1.5;
          matched = true;
        }

        if (item.filename.toLowerCase().includes(term)) {
          score += 1;
          matched = true;
        }

        if (matched) {
          docScores.set(item.index, (docScores.get(item.index) || 0) + score);
        }
      }
    }

    const results = Array.from(docScores.entries())
      .map(([index, score]) => ({ index, score }))
      .filter(r => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);

    this.cache.set(cacheKey, results);
    return results;
  }

  getSuggestions(query, limit = 10000) {
    if (!query || query.length < 1) return [];

    const term = query.toLowerCase();
    const suggestions = new Map();

    for (const item of this.searchIndex) {
      for (const token of item.tokens) {
        if (token.startsWith(term) && token.length > term.length) {
          suggestions.set(token, (suggestions.get(token) || 0) + 1);
        }
      }
    }

    for (const search of this.popularSearches) {
      if (search.startsWith(term) && !suggestions.has(search)) {
        suggestions.set(search, 10);
      }
    }
    return Array.from(suggestions.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([word]) => word);
  }

  trackSearch(query) {
    this.popularSearches.unshift(query);
    if (this.popularSearches.length > 50) {
      this.popularSearches = [...new Set(this.popularSearches)].slice(0, 50);
    }
  }

  getImageData(index) {
    return this.data[index];
  }
}

class SearchUIController {
  constructor(searchEngine, focusImageFn) {
    this.searchEngine = searchEngine;
    this.focusImage = focusImageFn;
    this.modal = document.getElementById('spotlight-modal');
    this.box = document.getElementById('spotlight-box');
    this.backdrop = document.getElementById('spotlight-backdrop');
    this.input = document.getElementById('search-input');
    this.results = document.getElementById('search-results');
    this.resultsList = document.getElementById('search-results-list');
    this.loading = document.getElementById('search-loading');
    this.stats = document.getElementById('search-stats');
    this.shortcut = document.getElementById('search-shortcut');
    this.debounceTimer = null;
    this.selectedIndex = -1;

    this.setupEvents();
    this.makeDraggable();
    this.updateShortcut();
  }

  setupEvents() {
    this.input.addEventListener('input', () => {
      clearTimeout(this.debounceTimer);
      const query = this.input.value;

      // Dim the scene straight off the keystroke instead of waiting for the
      // debounce: at 200ms plus a first-character suggestion phase, hooking this
      // to the rendered results left the landscape fully lit the whole time the
      // user was typing.
      this.applyLiveDim(query);

      if (query.length < 1) {
        this.results.style.display = 'none';
        this.stats.style.display = 'none';
        return;
      }

      if (query.length < 2) {
        this.showSuggestions(query);
        return;
      }

      this.debounceTimer = setTimeout(() => {
        this.performSearch(query);
      }, 200);
    });

    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        this.navigate(e.key === 'ArrowDown' ? 1 : -1);
      }

      if (e.key === 'Enter') {
        e.preventDefault();
        this.selectCurrent();
      }
    });

    // The magnifier mirrors the ⌘K shortcut, and doubles as the way out: this
    // installation has no physical keyboard, so "ESC closes the spotlight" is
    // not reachable.
    const searchBtn = document.getElementById('search-btn');
    if (searchBtn) {
      searchBtn.addEventListener('click', () => {
        if (this.modal && !this.modal.classList.contains('hidden')) this.close();
        else this.open();
      });
    }

    // The ✕ in the top bar: the visible way out for a pointer, keyboard or not.
    const closeBtn = document.getElementById('close-search');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => this.close());
    }

    document.addEventListener('keydown', (e) => {
      // Esc closes the spotlight. stopPropagation keeps the event from reaching
      // ui.js's window handler (which resets the camera view on Esc).
      if (e.key === 'Escape' && this.modal && !this.modal.classList.contains('hidden')) {
        e.preventDefault();
        e.stopPropagation();
        this.close();
        return;
      }

      // ⌘K / Ctrl+K only opens the spotlight; it never closes it.
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (this.modal && this.modal.classList.contains('hidden')) {
          this.open();
        }
      } else if (e.key === '/' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        this.open();
      }
    });
  }

  open() {
    if (!this.modal) return;
    this.modal.classList.remove('hidden');
    // With the on-screen keyboard the box carries the keys, so the results
    // become a scrolling pane instead of a dropdown (css/style.css).
    if (this.box && IS_TOUCHSCREEN_ONLY) {
      this.box.classList.add('has-keyboard');
    }
    // Re-center the box — it only becomes position:fixed after a drag.
    if (this.box) {
      this.box.style.position = '';
      this.box.style.left = '';
      this.box.style.top = '';
    }
    this.clearHighlightSet();
    setTimeout(() => {
      this.input.focus();
      this.input.select();
    }, 50);
  }

  close() {
    if (!this.modal) return;
    this.modal.classList.add('hidden');
    if (this.box) this.box.classList.remove('has-keyboard');
    if (this.results) this.results.style.display = 'none';
    if (this.stats) this.stats.style.display = 'none';
    if (this.input) this.input.blur();
    this.selectedIndex = -1;
    this.clearHighlightSet();
  }

  // Make the spotlight box draggable by its header handle. The box starts
  // flex-centered; on the first drag it switches to position:fixed so it can
  // be moved freely (clamped to stay at least partially on screen).
  makeDraggable() {
    const handle = document.getElementById('spotlight-drag-handle');
    if (!handle || !this.box) return;

    let dragging = false;
    let offsetX = 0, offsetY = 0, boxW = 0, boxH = 0;

    const onDown = (e) => {
      if (e.button !== undefined && e.button !== 0) return; // left button only
      // The ✕ lives in the handle: a press on it must not start a drag (the
      // pointer capture would swallow the click).
      if (e.target instanceof Element && e.target.closest('button')) return;
      dragging = true;
      const rect = this.box.getBoundingClientRect();
      offsetX = e.clientX - rect.left;
      offsetY = e.clientY - rect.top;
      boxW = rect.width;
      boxH = rect.height;
      this.box.style.position = 'fixed';
      this.box.style.left = rect.left + 'px';
      this.box.style.top = rect.top + 'px';
      handle.setPointerCapture(e.pointerId);
      handle.classList.add('dragging');
    };

    const onMove = (e) => {
      if (!dragging) return;
      const margin = 60; // keep at least this many px of the box visible
      const minLeft = margin - boxW;
      const maxLeft = window.innerWidth - margin;
      const minTop = margin - boxH;
      const maxTop = window.innerHeight - margin;
      this.box.style.left = Math.min(Math.max(e.clientX - offsetX, minLeft), maxLeft) + 'px';
      this.box.style.top = Math.min(Math.max(e.clientY - offsetY, minTop), maxTop) + 'px';
    };

    const onUp = (e) => {
      if (!dragging) return;
      dragging = false;
      if (handle.hasPointerCapture(e.pointerId)) {
        handle.releasePointerCapture(e.pointerId);
      }
      handle.classList.remove('dragging');
    };

    handle.addEventListener('pointerdown', onDown);
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  }

  // Keep the images returned by the current search undimmed in the scene.
  setHighlightSet(indices) {
    S.highlightSet = indices && indices.size > 0 ? indices : null;
    updateSelectionDim();
  }

  // Dimming follows the live query rather than the rendered result list, so it
  // tracks every keystroke (including the 1-character suggestion phase, where no
  // result list exists yet). search() caches per query, so the debounced
  // performSearch() reuses this exact match set instead of scanning again.
  applyLiveDim(query) {
    const trimmed = query.trim();
    if (!trimmed) {
      this.clearHighlightSet();
      return;
    }
    const matches = this.searchEngine.search(trimmed, 10000);
    this.setHighlightSet(new Set(matches.map(r => r.index)));
  }

  clearHighlightSet() {
    if (S.highlightSet !== null) {
      S.highlightSet = null;
      updateSelectionDim();
    }
  }

  updateShortcut() {
    const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
    this.shortcut.textContent = isMac ? '⌘K' : 'Ctrl+K';
  }

  async performSearch(query) {
    this.showLoading(true);

    try {
      const results = this.searchEngine.search(query, 10000);
      this.searchEngine.trackSearch(query);

      if (results.length === 0) {
        this.showEmpty(t('search.empty'));
        return;
      }

      this.renderResults(results, query);
      this.stats.textContent = t('search.results', { count: results.length });
      this.stats.style.display = 'block';

    } catch (error) {
      console.error('Search error:', error);
      this.showEmpty(t('search.error'));
    } finally {
      this.showLoading(false);
    }
  }

  showSuggestions(query) {
    const suggestions = this.searchEngine.getSuggestions(query);
    // No clearHighlightSet() here: the live dim already reflects this query, and
    // wiping it would relight the landscape the moment a suggestion list opens.

    if (suggestions.length === 0) {
      // Keep the spotlight open — only Esc dismisses it.
      this.results.style.display = 'none';
      this.stats.style.display = 'none';
      return;
    }

    const html = suggestions.map(s =>
      `<div class="search-suggestion" data-query="${s}">🔍 ${s}</div>`
    ).join('');

    this.resultsList.innerHTML = `
      <div class="search-category">Suggestions</div>
      <div class="search-suggestions">${html}</div>
    `;
    this.results.style.display = 'block';
    this.resultsList.querySelectorAll('.search-suggestion').forEach(el => {
      el.addEventListener('click', () => {
        const query = el.dataset.query;
        this.input.value = query;
        this.performSearch(query);
      });
    });
  }

  renderResults(results, query) {
    const terms = query.toLowerCase().split(/\s+/);

    const html = results.map((result, idx) => {
      const item = this.searchEngine.getImageData(result.index);
      const filename = item.filename || `Image ${result.index}`;
      const caption = item.caption || '';

      let highlightedCaption = caption;
      for (const term of terms) {
        const regex = new RegExp(`(${term})`, 'gi');
        highlightedCaption = highlightedCaption.replace(regex, '<span class="highlight">$1</span>');
      }

      const scorePct = Math.min(Math.round((result.score / terms.length) * 25), 100);

      return `
        <div class="search-result-item" data-instance="${result.index}" data-index="${idx}">
          <div class="result-info">
            <div class="result-name">${filename}</div>
            <div class="result-caption">${highlightedCaption || t('search.noCaption')}</div>
          </div>
          <div class="result-score">${scorePct}%</div>
        </div>
      `;
    }).join('');

    this.resultsList.innerHTML = html;
    this.results.style.display = 'block';
    this.selectedIndex = -1;

    // Select every image returned by this search in the 3D scene.
    this.setHighlightSet(new Set(results.map(r => r.index)));

    this.resultsList.querySelectorAll('.search-result-item').forEach(el => {
      el.addEventListener('click', () => {
        const instanceId = parseInt(el.dataset.instance);
        this.focusImage(instanceId);
        // Stay open so the scene stays interactive; only Esc dismisses.
        this.input.blur();
      });
    });
  }

  showEmpty(message) {
    this.clearHighlightSet(); // no images match → nothing to highlight
    this.resultsList.innerHTML = `
      <div class="search-empty">
        <div class="icon">🔍</div>
        ${message}
      </div>
    `;
    this.results.style.display = 'block';
    this.stats.style.display = 'none';
  }

  showLoading(show) {
    this.loading.style.display = show ? 'block' : 'none';
  }

  navigate(direction) {
    const items = this.resultsList.querySelectorAll('.search-result-item');
    if (items.length === 0) return;

    if (this.selectedIndex >= 0 && this.selectedIndex < items.length) {
      items[this.selectedIndex].classList.remove('selected');
    }

    this.selectedIndex = (this.selectedIndex + direction + items.length) % items.length;
    items[this.selectedIndex].classList.add('selected');
    items[this.selectedIndex].scrollIntoView({ block: 'nearest' });
  }

  selectCurrent() {
    if (this.selectedIndex >= 0) {
      const items = this.resultsList.querySelectorAll('.search-result-item');
      if (this.selectedIndex < items.length) {
        items[this.selectedIndex].click();
      }
    }
  }
}

export function initSearch(focusImage) {
  const engine = new SearchEngine(S.catalogData);
  const ui = new SearchUIController(engine, focusImage);
  return ui;
}
