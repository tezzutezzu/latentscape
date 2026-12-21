// Localisation: one dictionary, one switch.
//
// `LANGUAGE` (js/config.js) picks the language; this module owns every string
// the UI shows. English is the source language: `index.html` and the module
// literals are written in it, and a key missing from the active language falls
// back to it before it falls back to the key itself.
//
// Conventions
// - Keys are `area.name`, **one per line, in both blocks**, so
//   `tests/test_i18n.py` can diff the two dictionaries without a JS runtime.
// - `{placeholder}` is interpolated by `t()`; numbers are formatted with the
//   active locale. A `_one` / `_other` pair is chosen with `Intl.PluralRules`
//   whenever the call passes a numeric `count`.
// - Values contain our own copy only, never user data. The single entry with
//   markup (`error.noCatalogBody`) is applied with `innerHTML` through
//   `data-i18n-html`; everything else goes through `textContent`.
import { LANGUAGE, INSTALLATION } from './config.js';

export const SUPPORTED_LANGUAGES = ['en', 'it'];

const DICT = {
  en: {
    'shell.searchTitle': 'Search (⌘K)',
    'shell.searchLabel': 'Search',
    'shell.searchAria': 'Search',
    'shell.helpTitle': 'Help (?)',
    'shell.helpAria': 'Help',
    'shell.viewLabel': 'View',
    'shell.viewTitle': 'Mode',
    'shell.viewToggleAria': '3D or 2D view',
    'shell.switchTitle': '3D landscape on / 2D map off',
    'shell.switchAria': '3D view',
    'shell.arrowPad': 'Move between images',
    'shell.up': 'Up',
    'shell.down': 'Down',
    'shell.left': 'Left',
    'shell.right': 'Right',
    'shell.overviewAria': 'Back to the overview of the archive',
    'shell.overviewLabel': 'Overview',

    'mode.semantic': 'Semantic',
    'mode.formal': 'Formal',
    'mode.color': 'Color',
    'mode.chronology': 'Chronology',
    'mode.parallax': 'Cartesian',

    'trails.panel': 'Trails',
    'trails.detail': 'Trail details',
    'trails.expand': 'Expand trails',
    'trails.collapse': 'Collapse trails',
    'trails.empty': 'No trails yet.',
    'trails.emptyDetail': 'This trail is empty: select an image on the map, then add it from under the picture.',
    'trails.new': '＋ New Trail',
    'trails.newTitle': 'Start a new trail',
    'trails.addCurrent': '＋ Add to “{name}”',
    'trails.removeImageTitle': 'Remove image from trail',
    'trails.back': '← Back',
    'trails.editTitle': 'Edit trail',
    'trails.nameLabel': 'Name',
    'trails.descriptionLabel': 'Description',
    'trails.descriptionPlaceholder': 'Notes, context, or the story behind this sequence.',
    'trails.editSave': 'Save',
    'trails.editCancel': 'Cancel',
    'trails.cancel': 'Cancel trail',
    'trails.discardEmpty': 'Discard “{name}”?',
    'trails.discardMessage_one': 'Discard “{name}” and its image?',
    'trails.discardMessage_other': 'Discard “{name}” and its {count} images?',
    'trails.stepTitle': 'Image {n}: {filename}',
    'trails.dragHint': 'Drag to reorder. Use Alt+Up or Alt+Down to move.',
    'trails.openTitle': 'Open trail',
    'trails.defaultName': 'Trail {n}',
    'trails.started': '{name} started',
    'trails.toastCount_one': '{name}: {count} image',
    'trails.toastCount_other': '{name}: {count} images',
    'trails.alreadyIn': 'Already in {name}',
    'trails.deletedToast': '{name} deleted',
    'trails.deletedFallback': 'Trail deleted',
    'trails.cardCount_one': '{count} image',
    'trails.cardCount_other': '{count} images',
    'trails.deleteTitle': 'Delete trail',

    'confirm.title': 'Confirm',
    'confirm.ok': 'Confirm',
    'confirm.cancel': 'Cancel',

    'info.close': 'Close info panel',
    'info.caption': 'Caption',
    'info.date': 'Date',
    'info.keywords': 'Tags',
    'info.creator': 'Creator',
    'info.credit': 'Credit',
    'info.location': 'Location',
    'info.digitised': 'Digitised',
    'info.copyright': 'Copyright',
    'info.aiCaption': 'AI caption',
    'info.tags': 'AI tags',

    'search.title': 'Search',
    'search.placeholder': 'Search images by caption, tag or filename...',
    'search.dragToMove': 'Drag to move',
    'search.close': 'Close search',
    'search.empty': 'Nothing here — try a different word.',
    'search.error': 'Search hit a snag — try again.',
    'search.results_one': '{count} result',
    'search.results_other': '{count} results',
    'search.noCaption': 'No caption',

    'vk.label': 'On-screen keyboard',
    'vk.backspace': 'Backspace',
    'vk.space': 'Space',
    'vk.spaceKey': 'space',
    'vk.enter': 'Enter',

    'help.title': 'Controls',
    'help.note': 'Glowing halo = active trail · Colored lines = trails · Idle for 10s = orbit the default view',
    'help.click': 'Zoom into an image',
    'help.drag': 'Rotate view',
    'help.shiftDrag': 'Pan the view',
    'help.scroll': 'Zoom',
    'help.arrows': 'Move to neighboring image',
    'help.esc': 'Step back from the image (twice: reset view)',
    'help.search': 'Search images',
    'help.newTrail': 'Start a new trail',
    'help.addTrail': 'Add current image to trail',
    'help.cycleView': 'Cycle 2D / Grid / 3D view',
    'help.trailsPanel': 'Toggle trails panel',
    'help.debug': 'Toggle render debug panel',
    'help.thisHelp': 'Toggle this help',

    'parallax.presetLabel': 'Preset:',
    'parallax.presetPortrait': 'Portrait vs Landscape',
    'parallax.presetMonochrome': 'Monochrome vs Color',
    'parallax.presetClassical': 'Classical vs Modern',
    'parallax.presetCustom': 'Custom Formula',
    'parallax.axisXTo': 'Axis X: toward',
    'parallax.axisXFrom': 'Axis X: away (optional)',
    'parallax.axisYTo': 'Axis Y: toward',
    'parallax.axisYFrom': 'Axis Y: away (optional)',
    'parallax.none': '(none)',
    'parallax.distortion': 'Distortion: {value}',
    'parallax.distortionPending': 'Distortion: --',
    'parallax.pickWords': 'Pick a word for both axes',
    'parallax.failed': 'Cartesian projection failed',

    'grid.railLabel': 'Jump to decade',
    'grid.jumpTo': 'Jump to {decade}',
    'grid.decade': '{decade}s',

    'error.noCatalogTitle': 'System is Clean & Ready',
    'error.noCatalogBody': 'No catalog found. Put your images in <code>sets/&lt;set&gt;/images/</code> (with full-size copies in <code>images_original/</code>), or import a folder with <code>--from</code>, then build the landscape:',
    'error.stepBuild': '# import, embed, project, pack atlases, bake parallax',
    'error.loadTitle': 'Error loading data',
    'error.loadHint': 'Make sure landscape_catalog_3d.json and atlases/ exist',

    'loader.loading': 'Loading the archive…',


  },

  it: {
    'shell.searchTitle': 'Cerca (⌘K)',
    'shell.searchLabel': 'Cerca',
    'shell.searchAria': 'Cerca',
    'shell.helpTitle': 'Aiuto (?)',
    'shell.helpAria': 'Aiuto',
    'shell.viewLabel': 'Vista',
    'shell.viewTitle': 'Modalità',
    'shell.viewToggleAria': 'Vista 3D o 2D',
    'shell.switchTitle': 'Paesaggio 3D attivo / mappa 2D disattivata',
    'shell.switchAria': 'Vista 3D',
    'shell.arrowPad': 'Sposta tra le immagini',
    'shell.up': 'Su',
    'shell.down': 'Giù',
    'shell.left': 'Sinistra',
    'shell.right': 'Destra',
    'shell.overviewAria': 'Torna alla vista d\'insieme dell\'archivio',
    'shell.overviewLabel': 'Vista d\'insieme',

    'mode.semantic': 'Significato',
    'mode.formal': 'Forma',
    'mode.color': 'Colore',
    'mode.chronology': 'Cronologia',
    'mode.parallax': 'Cartesiana',

    'trails.panel': 'Tracce',
    'trails.detail': 'Dettagli della traccia',
    'trails.expand': 'Espandi le tracce',
    'trails.collapse': 'Riduci le tracce',
    'trails.empty': 'Nessuna traccia.',
    'trails.emptyDetail': "Questa traccia è vuota: seleziona un'immagine sulla mappa, poi aggiungila dal comando sotto la foto.",
    'trails.new': '＋ Nuova traccia',
    'trails.newTitle': 'Avvia una nuova traccia',
    'trails.addCurrent': '＋ Aggiungi a traccia',
    'trails.removeImageTitle': 'Rimuovi immagine dalla traccia',
    'trails.back': '← Indietro',
    'trails.editTitle': 'Modifica traccia',
    'trails.nameLabel': 'Nome',
    'trails.descriptionLabel': 'Descrizione',
    'trails.descriptionPlaceholder': 'Note, contesto o la storia di questa sequenza.',
    'trails.editSave': 'Salva',
    'trails.editCancel': 'Annulla',
    'trails.cancel': 'elimina traccia',
    'trails.discardEmpty': 'Eliminare «{name}»?',
    'trails.discardMessage_one': 'Eliminare «{name}» e la sua immagine?',
    'trails.discardMessage_other': 'Eliminare «{name}» e le sue {count} immagini?',
    'trails.stepTitle': 'Immagine {n}: {filename}',
    'trails.dragHint': 'Trascina per riordinare. Usa Alt+Su o Alt+Giù per spostare.',
    'trails.openTitle': 'Apri traccia',
    'trails.defaultName': 'Traccia {n}',
    'trails.started': '{name} avviata',
    'trails.toastCount_one': '{name}: {count} immagine',
    'trails.toastCount_other': '{name}: {count} immagini',
    'trails.alreadyIn': 'Già presente in {name}',
    'trails.deletedToast': '{name} eliminata',
    'trails.deletedFallback': 'Traccia eliminata',
    'trails.cardCount_one': '{count} immagine',
    'trails.cardCount_other': '{count} immagini',
    'trails.deleteTitle': 'Elimina la traccia',

    'confirm.title': 'Conferma',
    'confirm.ok': 'Conferma',
    'confirm.cancel': 'Annulla',

    'info.close': 'Chiudi il pannello informazioni',
    'info.caption': 'Didascalia',
    'info.date': 'Data',
    'info.keywords': 'Tag',
    'info.creator': 'Autore',
    'info.credit': 'Crediti',
    'info.location': 'Luogo',
    'info.digitised': 'Digitalizzato',
    'info.copyright': 'Copyright',
    'info.aiCaption': 'Didascalia AI',
    'info.tags': 'Tag AI',

    'search.title': 'Cerca',
    'search.placeholder': 'Cerca per didascalia, tag o nome file...',
    'search.dragToMove': 'Trascina per spostare',
    'search.close': 'Chiudi la ricerca',
    'search.empty': "Nessun risultato — prova un'altra parola.",
    'search.error': 'La ricerca ha avuto un problema — riprova.',
    'search.results_one': '{count} risultato',
    'search.results_other': '{count} risultati',
    'search.noCaption': 'Nessuna didascalia',

    'vk.label': 'Tastiera su schermo',
    'vk.backspace': 'Cancella',
    'vk.space': 'Spazio',
    'vk.spaceKey': 'spazio',
    'vk.enter': 'Invio',

    'help.title': 'Comandi',
    'help.note': 'Alone luminoso = traccia attiva · Linee colorate = tracce · 10s di inattività = orbita sulla vista predefinita',
    'help.click': "Ingrandisci un'immagine",
    'help.drag': 'Ruota la vista',
    'help.shiftDrag': 'Sposta la vista',
    'help.scroll': 'Zoom',
    'help.arrows': "Passa all'immagine vicina",
    'help.esc': "Allontanati dall'immagine (due volte: vista iniziale)",
    'help.search': 'Cerca immagini',
    'help.newTrail': 'Avvia una nuova traccia',
    'help.addTrail': "Aggiungi l'immagine corrente alla traccia",
    'help.cycleView': 'Alterna vista 2D / Griglia / 3D',
    'help.trailsPanel': 'Mostra/nascondi il pannello tracce',
    'help.debug': 'Mostra/nascondi il pannello di debug',
    'help.thisHelp': 'Mostra/nascondi questo aiuto',

    'parallax.presetLabel': 'Preset:',
    'parallax.presetPortrait': 'Ritratto vs Paesaggio',
    'parallax.presetMonochrome': 'Monocromatico vs Colore',
    'parallax.presetClassical': 'Classico vs Moderno',
    'parallax.presetCustom': 'Formula personalizzata',
    'parallax.axisXTo': 'Asse X: verso',
    'parallax.axisXFrom': 'Asse X: opposto (facoltativo)',
    'parallax.axisYTo': 'Asse Y: verso',
    'parallax.axisYFrom': 'Asse Y: opposto (facoltativo)',
    'parallax.none': '(nessuno)',
    'parallax.distortion': 'Distorsione: {value}',
    'parallax.distortionPending': 'Distorsione: --',
    'parallax.pickWords': 'Scegli una parola per entrambi gli assi',
    'parallax.failed': 'Proiezione cartesiana non riuscita',

    'grid.railLabel': 'Vai al decennio',
    'grid.jumpTo': 'Vai a {decade}',
    'grid.decade': '{decade}',

    'error.noCatalogTitle': 'Sistema pulito e pronto',
    'error.noCatalogBody': 'Nessun catalogo trovato. Metti le immagini in <code>sets/&lt;set&gt;/images/</code> (con le copie a piena risoluzione in <code>images_original/</code>), oppure importa una cartella con <code>--from</code>, poi costruisci il panorama:',
    'error.stepBuild': '# importa, calcola embedding e proiezioni, impacchetta gli atlas, prepara parallax',
    'error.loadTitle': 'Errore nel caricamento dei dati',
    'error.loadHint': 'Verifica che landscape_catalog_3d.json e atlases/ esistano',

    'loader.loading': 'Caricamento dell\'archivio…',


  },
};

// `?lang=en` is a review switch, not a feature: it lets both languages be
// checked against the same running page without editing js/config.js.
function urlLanguage() {
  try {
    return new URLSearchParams(window.location.search).get('lang');
  } catch {
    return null;
  }
}

function normalize(value) {
  const base = String(value || '').toLowerCase().split('-')[0];
  return SUPPORTED_LANGUAGES.includes(base) ? base : 'en';
}

export const LANG = normalize(urlLanguage() || LANGUAGE);

const pluralRules = new Intl.PluralRules(LANG);
const numberFormat = new Intl.NumberFormat(LANG);

const warned = new Set();

function lookup(key, lang) {
  const dict = DICT[lang];
  return dict && Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : undefined;
}

function interpolate(value, vars) {
  if (!vars) return value;
  return value.replace(/\{(\w+)\}/g, (match, name) => {
    if (!(name in vars)) return match;
    const v = vars[name];
    return typeof v === 'number' ? numberFormat.format(v) : String(v);
  });
}

/**
 * Translate `key`, interpolating `{placeholders}` from `vars`.
 *
 * A numeric `vars.count` also selects the plural form (`key_one` / `key_other`)
 * when that pair exists, so callers never branch on the language. A key missing
 * from the active language falls back to English, then to the key itself — and
 * warns once, so a half-finished translation is visible without being fatal.
 */
export function t(key, vars) {
  if (vars && typeof vars.count === 'number') {
    const plural = lookup(`${key}_${pluralRules.select(vars.count)}`, LANG);
    if (plural !== undefined) return interpolate(plural, vars);
  }

  const value = lookup(key, LANG) ?? lookup(key, 'en');
  if (value !== undefined) return interpolate(value, vars);

  if (!warned.has(key)) {
    warned.add(key);
    console.warn(`[i18n] missing key: ${key}`);
  }
  return key;
}

/**
 * Fill the static markup: `data-i18n` (text), `data-i18n-title`,
 * `data-i18n-aria-label`, `data-i18n-placeholder`, and `data-i18n-html` for the
 * one entry that carries `<code>` markup. The English copy stays in
 * `index.html`, so the page is readable before this runs and if JS fails.
 */
export function applyStaticTranslations(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  root.querySelectorAll('[data-i18n-html]').forEach((el) => {
    el.innerHTML = t(el.dataset.i18nHtml);
  });
  root.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.title = t(el.dataset.i18nTitle);
  });
  root.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
    el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel));
  });
  root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  });
}

/** `<html lang>` and the tab title: both are language-dependent, neither is copy. */
export function setDocumentLanguage() {
  document.documentElement.lang = LANG;
  document.title = INSTALLATION.title;
}
