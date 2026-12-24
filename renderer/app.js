'use strict';

const api = window.companion;
const $ = (id) => document.getElementById(id);

// Per-window conveniences (layout, sort, open folders). Never required for correctness.
const prefs = {
  get(key, fallback) {
    try {
      const value = localStorage.getItem(key);
      return value === null ? fallback : JSON.parse(value);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // storage unavailable: fine
    }
  },
};

// ---------------------------------------------------------------------------
// Themes (src/themes.json, shared with FlosForge Radar). Main sets nativeTheme.themeSource
// from the System / Light / Dark setting, so prefers-color-scheme already follows it here.

let themes = null; // [{ id, name, group, description, monospace, light, dark }]
let themeGroups = []; // [{ id, name, description }], in the order the Themes page lists them
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
const THEME_VARS = {
  '--background': 'background',
  '--surface': 'surface',
  '--surface-alt': 'surfaceAlt',
  '--hover': 'accent',
  '--text': 'foreground',
  '--muted': 'muted',
  '--border': 'border',
  '--input': 'border',
  '--primary': 'primary',
  '--on-primary': 'onPrimary',
  '--sidebar': 'sidebar',
  '--ring': 'primary',
};

const themeFor = (id) => themes?.find((t) => t.id === id) ?? themes?.[0];

function applyTheme() {
  const theme = current && themeFor(current.appearance.theme);
  if (!theme) return;
  const palette = darkQuery.matches ? theme.dark : theme.light;
  const root = document.documentElement;
  for (const [cssVar, key] of Object.entries(THEME_VARS)) root.style.setProperty(cssVar, palette[key]);
  // Notebooks (most of what's shown) take the theme's accent; PDFs and EPUBs keep their colours.
  root.style.setProperty('--type-notebook', palette.primary);
  if (theme.monospace) root.style.setProperty('--font', 'var(--mono)');
  else root.style.removeProperty('--font');
  root.dataset.theme = theme.id;
  // Dark pages: black ink becomes the theme's text colour, white paper its background.
  const ink = hexChannels(theme.dark.foreground);
  const paper = hexChannels(theme.dark.background);
  ['r', 'g', 'b'].forEach((c, i) => $(`page-dark-${c}`).setAttribute('tableValues', `${ink[i]} ${paper[i]}`));
  const darkPages = darkQuery.matches ? current.appearance.darkPages : 'off';
  root.classList.toggle('dark-pages-notebooks', darkPages === 'notebooks');
  root.classList.toggle('dark-pages-all', darkPages === 'all');
}

/** #RRGGBB as three 0–1 numbers. */
const hexChannels = (hex) => [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(4));

/** Whether the reader draws this note's pages dark: the setting, unless flipped for this note. */
function readerPagesDark() {
  if (!reading || !darkQuery.matches || annot) return false; // annotating: on white, as the PDF will be
  if (reading.darkPages !== undefined) return reading.darkPages;
  const setting = current.appearance.darkPages;
  return setting === 'all' || (setting === 'notebooks' && typeClass(reading.doc.fileType) === 'notebook');
}

darkQuery.addEventListener('change', () => {
  applyTheme();
  renderAppearance();
  renderReader();
});

let current = null; // latest state from main
let library = null; // { folders, docs } from the tablet, or from the save-to folder
let librarySource = null; // 'tablet' | 'local' (the notes saved in the save-to folder, offline)
let index = null; // lookups derived from library
let libraryError = null;
let libraryLoading = false;
let libraryAddress = null; // address the library was loaded from (null: from the folder)
let localLoadedFor = null; // save-to folder the offline library was last read from
// id -> what this computer has for the note's current version (see localNotes in main.js):
// { thumb?, pages?, tablet?, pdf?, indexed? }
let local = {};

const RECENT_DAYS = 30;

// How the notes list looks. Settings → Appearance → General keeps the defaults; the View menu changes this
// window until the app restarts (or its "Make default" saves them).
const VIEW_CHOICES = {
  layout: ['grid', 'list', 'compact'],
  thumbSize: ['m', 's', 'l'],
  groupBy: ['none', 'folder', 'month', 'type'],
  subfolders: ['tiles', 'mixed', 'sections'], // a folder's subfolders: tiles above, mixed in first, or a section each
  startView: ['all', 'favorites', 'recent', 'last'],
  pageSize: ['all', '50', '100', '200'], // notes per page: all in one, or a page at a time
};
const VIEW_OPTIONS = ['layout', 'thumbSize', 'groupBy', 'subfolders', 'pageSize']; // the ones the View menu changes

function loadViewDefaults() {
  // Earlier versions remembered the layout buttons as they were clicked.
  const saved = prefs.get('viewDefaults', null) ?? { layout: prefs.get('layout', 'grid') };
  return Object.fromEntries(Object.entries(VIEW_CHOICES).map(([key, choices]) => [key, choices.includes(saved[key]) ? saved[key] : choices[0]]));
}
let viewDefaults = loadViewDefaults();

// Zoom in the reader: 'page' (fit a whole page), 'width' (fit the width) or a number (1: 100%).
// The default (Settings → Appearance → General → Reading, or Make Default in the reader's zoom
// menu) can also be 'last': the zoom used last, in any note.
function validZoom(zoom, fallback) {
  if (zoom === 'page' || zoom === 'width') return zoom;
  return typeof zoom === 'number' && zoom >= 0.25 && zoom <= 3 ? Math.round(zoom * 100) / 100 : fallback;
}
const savedZoomDefault = prefs.get('zoomDefault', 'page');
let zoomDefault = savedZoomDefault === 'last' ? 'last' : validZoom(savedZoomDefault, 'page');
let lastZoom = validZoom(prefs.get('lastZoom', 'page'), 'page');

function setZoomDefault(zoom) {
  zoomDefault = zoom === 'last' ? 'last' : validZoom(zoom, 'page');
  prefs.set('zoomDefault', zoomDefault);
}

function zoomLabel(zoom) {
  if (zoom === 'last') return 'the zoom used last';
  return typeof zoom === 'number' ? `${Math.round(zoom * 100)}%` : zoom === 'width' ? 'fit width' : 'fit page';
}

// Tags from the tablet: shown on notes and pages, searched and filtered by (Settings → Appearance → General).
let tagsOn = prefs.get('tags', true) !== false;

/** Where the library opens: the start-up view setting, or the last place shown. */
function startView() {
  if (viewDefaults.startView !== 'last') return { kind: viewDefaults.startView };
  const last = prefs.get('lastView', null);
  if (last?.kind === 'folder' && typeof last.id === 'string') return { kind: 'folder', id: last.id };
  return ['favorites', 'recent', ...(tagsOn ? ['tags'] : [])].includes(last?.kind) ? { kind: last.kind } : { kind: 'all' };
}

const ui = {
  page: 'library', // library | settings | about
  view: startView(), // all | favorites | recent | tags | folder (+id)
  search: '',
  searchInView: false, // false: search everything; true: only the current view
  type: 'any',
  modified: 'any',
  favoritesOnly: false,
  tags: new Set(), // tag keys picked: notes that have them all
  tagSort: prefs.get('tagSort', 'used') === 'name' ? 'name' : 'used', // the Tags view's list
  tagFind: '', // and its Find a tag
  tagsAll: false, // it lists every tag, not just the first ones
  includeSubfolders: true,
  sort: prefs.get('sort', 'modified-desc'),
  layout: viewDefaults.layout, // grid | list | compact (a list without pictures)
  thumbSize: viewDefaults.thumbSize, // s | m | l, in the grid
  groupBy: viewDefaults.groupBy, // none | folder | month | type
  subfolders: viewDefaults.subfolders, // tiles | mixed | sections
  pageSize: viewDefaults.pageSize, // all | 50 | 100 | 200 notes per page
  listPage: 0, // the page shown, from 0; back to 0 when the list changes (see renderResults)
  expanded: new Set(prefs.get('expanded', [])),
  folderFilter: '', // the sidebar's Find a folder
  treeDensity: prefs.get('treeDensity', 'comfortable') === 'compact' ? 'compact' : 'comfortable',
  folderNav: prefs.get('folderNav', 'tree') === 'explorer' ? 'explorer' : 'tree', // the sidebar's folders: a tree, or an explorer
  treeLines: prefs.get('treeLines', true) !== false, // lines down from open folders in the tree
  explorerAt: null, // the folder whose subfolders the explorer lists (null: the top level)
  railOpen: prefs.get('readerRail', true), // the reader's page strip
  panelOpen: prefs.get('readerPanel', tagsOn) === true, // the reader's side panel: tags, related notes, details
  panelTab: prefs.get('readerPanelTab', 'tags'), // tags | related | details
  panelWidth: prefs.get('readerPanelWidth', null), // px; see panelWidth()
  openInGrid: prefs.get('readerGrid', false) === true, // notes open on a grid of their pages
  selectMode: prefs.get('selectMode', 'one'), // one: click selects one note (⌘/Ctrl adds); many: clicks add
  sidebarCollapsed: prefs.get('sidebarCollapsed', false), // folded into a strip of icons
  settingsTab: prefs.get('settingsTab', 'tablet'), // tablet | downloads | privacy | appearance
  settingsSubtab: prefs.get('settingsSubtab', 'general'), // Appearance: general | themes
};
const selected = new Set(); // doc ids, kept across views
let shown = []; // docs currently rendered, in order
let lastClicked = null; // for shift-click ranges

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const fold = (text) =>
  String(text ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
const TYPE_LABEL = { notebook: 'Notebook', pdf: 'PDF', epub: 'EPUB' };
const typeLabel = (type) => TYPE_LABEL[type] ?? type.toUpperCase();
const KNOWN_TYPES = ['notebook', 'pdf', 'epub'];
const typeClass = (type) => (KNOWN_TYPES.includes(type) ? type : 'notebook');

function timeOf(doc) {
  const t = doc.modified ? Date.parse(doc.modified) : NaN;
  return Number.isNaN(t) ? null : t;
}
function daysAgo(doc) {
  const t = timeOf(doc);
  return t === null ? null : (Date.now() - t) / 86400000;
}
function relativeDate(doc) {
  const t = timeOf(doc);
  if (t === null) return '';
  const days = (t - Date.now()) / 86400000;
  if (Math.abs(days) < 1) {
    const hours = Math.round(days * 24);
    return hours === 0 ? 'just now' : relative.format(hours, 'hour');
  }
  if (Math.abs(days) < 30) return relative.format(Math.round(days), 'day');
  if (Math.abs(days) < 365) return relative.format(Math.round(days / 30), 'month');
  return relative.format(Math.round(days / 365), 'year');
}
const fullDate = (doc) => (timeOf(doc) === null ? '' : dateFormat.format(timeOf(doc)));
const folderLabel = (doc) => (doc.folders.length ? doc.folders.join(' / ') : 'My files');
const hostOf = (address) => address.replace(/^https?:\/\//, '');

const ICONS = {
  up: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>',
  folder:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4l2 2h9A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/></svg>',
  notebook:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5.5" y="3" width="13" height="18" rx="1.5"/><path d="M8.5 8h7M8.5 11.5h7M8.5 15h4"/></svg>',
  pdf: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l4.5 4.5V20a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M14 3v4.5h4.5"/></svg>',
  epub: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5C6.5 4 9.5 4 12 5.5v14c-2.5-1.5-5.5-1.5-8 0zM20 5.5C17.5 4 14.5 4 12 5.5v14c2.5-1.5 5.5-1.5 8 0z"/></svg>',
  all: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/></svg>',
  favorites:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 4 2.4 4.9 5.4.8-3.9 3.8.9 5.4L12 16.4 7.2 18.9l.9-5.4-3.9-3.8 5.4-.8z"/></svg>',
  recent: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/></svg>',
  tags: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11.2V5a1 1 0 0 1 1-1h6.2a2 2 0 0 1 1.4.6l6.9 6.9a1.6 1.6 0 0 1 0 2.3l-5.7 5.7a1.6 1.6 0 0 1-2.3 0l-6.9-6.9a2 2 0 0 1-.6-1.4z"/><circle cx="8.3" cy="8.3" r="1.1"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>',
};
const iconFor = (type) => ICONS[type] ?? ICONS.notebook;

/** Builds an element; `html` is only ever one of the static ICONS above. */
function el(tag, { className, text, html, attrs } = {}, children = []) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (html) node.innerHTML = html;
  if (text !== undefined) node.append(document.createTextNode(text));
  for (const [key, value] of Object.entries(attrs ?? {})) node.setAttribute(key, value);
  node.append(...children);
  return node;
}

const tile = (type) => el('span', { className: `tile tile-${type === 'folder' ? 'folder' : typeClass(type)}`, html: iconFor(type) });

// ---------------------------------------------------------------------------
// Library

function buildIndex({ folders, docs }) {
  const folderById = new Map(folders.map((f) => [f.id, f]));
  const childFolders = new Map();
  const docsIn = new Map();
  const push = (map, key, value) => (map.get(key) ?? map.set(key, []).get(key)).push(value);
  folders.forEach((f) => push(childFolders, f.parentId, f));
  docs.forEach((d) => push(docsIn, d.parentId, d));
  for (const list of childFolders.values()) list.sort((a, b) => collator.compare(a.name, b.name));

  const descendants = (id) => {
    const ids = new Set([id]);
    const stack = [id];
    while (stack.length) {
      for (const child of childFolders.get(stack.pop()) ?? []) {
        ids.add(child.id);
        stack.push(child.id);
      }
    }
    return ids;
  };
  const totals = new Map();
  const total = (id) => {
    if (!totals.has(id)) {
      let n = docsIn.get(id)?.length ?? 0;
      for (const child of childFolders.get(id) ?? []) n += total(child.id);
      totals.set(id, n);
    }
    return totals.get(id);
  };
  folders.forEach((f) => total(f.id));
  const haystack = new Map(docs.map((d) => [d.id, fold(`${d.name} ${d.folders.join(' ')}`)]));
  return { folderById, childFolders, docsIn, descendants, totals, haystack, docById: new Map(docs.map((d) => [d.id, d])) };
}

/** cached: take what a sync just listed instead of listing the tablet again. */
let libraryListedAt = 0; // when the tablet was last listed (loadLibrary)

async function loadLibrary(cached = false) {
  if (libraryLoading) return;
  libraryLoading = true;
  libraryError = null;
  render();
  const address = current?.tabletAddress;
  const result = await api.library(cached === true);
  libraryLoading = false;
  if (result.error) libraryError = result.error;
  else {
    setLibrary(result.library, 'tablet', address);
    libraryListedAt = Date.now();
  }
  render();
  refreshLocal();
}

/**
 * Lists the tablet again if the list is older than `minAgeMs` and the tablet is free: notes
 * deleted, added or renamed on the tablet show up when you come back to the window.
 */
function relistIfStale(minAgeMs) {
  const free = current?.status === 'ok' && !current.job && !current.reading && !libraryLoading;
  if (free && library && librarySource === 'tablet' && Date.now() - libraryListedAt > minAgeMs) loadLibrary();
}

/**
 * No tablet: shows the notes saved in the save-to folder, if there are any (else the connect
 * page stays). Read once per folder; the tablet's library replaces it when it connects.
 */
async function loadLocalLibrary() {
  const destination = current?.destination;
  localLoadedFor = destination;
  const result = await api.localLibrary();
  // The tablet connected, or the folder changed, meanwhile.
  if (result.error || current?.destination !== destination) return;
  if (library && librarySource !== 'local') return;
  if (result.library.docs.length) {
    setLibrary(result.library, 'local', null);
  } else if (library) {
    // Another folder, with nothing saved in it yet.
    [library, librarySource, index, local] = [null, null, null, {}];
  }
  render();
  refreshLocal();
}

function setLibrary(lib, source, address) {
  library = lib;
  librarySource = source;
  libraryAddress = address;
  index = buildIndex(library);
  indexTags();
  // Drop selections and a folder view that no longer exist.
  for (const id of selected) if (!index.docById.has(id)) selected.delete(id);
  if (ui.view.kind === 'folder' && !index.folderById.has(ui.view.id)) {
    // The folder the app opened in may only be on the tablet: show it once the tablet's notes are in.
    if (source === 'local' && !startFolder && ui.view.id === startView().id) startFolder = ui.view;
    ui.view = { kind: 'all' };
  } else if (startFolder && ui.view.kind === 'all' && index.folderById.has(startFolder.id)) {
    ui.view = startFolder;
  }
  if (source === 'tablet') startFolder = null;
}
let startFolder = null; // see setLibrary

// ---------------------------------------------------------------------------
// Thumbnails and search text. Notes downloaded (or opened) on this computer get page 1 drawn
// with pdf.js, and their text indexed for search, in the background, one at a time; the main
// process keeps both per note version. Other notes show the tablet's own thumbnail, where the
// firmware has one.

let thumbsRunning = false;
let renderQueued = false;

function renderSoon() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    if (ui.page === 'library' && library) renderLibrary();
    if (current) renderDownloads(); // "Get n Thumbnails" counts follow too
  });
}

async function refreshLocal() {
  if (!library) return;
  refreshTags();
  const docs = library.docs.filter((d) => d.modified).map(({ id, name, modified }) => ({ id, name, modified }));
  const result = await api.localNotes(docs);
  if (result.error || !library) return;
  local = result.notes;
  renderSoon();
  drawThumbnails();
  fetchTabletThumbnails();
}

// A PDF here still to draw a thumbnail from (with its page count), or to index.
const needsWork = (note) => note?.pdf && !note.failed && (!note.pages || !note.indexed);

async function drawThumbnails() {
  if (thumbsRunning) return;
  thumbsRunning = true;
  try {
    await pdfViewReady();
    for (;;) {
      // Only notes in the list shown now: one downloaded just before the list reloads waits for
      // the next round, instead of stopping the others.
      const id = Object.keys(local).find((key) => needsWork(local[key]) && index?.docById.has(key));
      const doc = id && index.docById.get(id);
      if (!doc) break;
      const note = local[id];
      try {
        const file = await api.readNote(note.pdf);
        if (file.error) throw new Error(file.error);
        if (!note.pages) {
          // pdf.js takes over the bytes it's given: hand it a copy, the text needs them too.
          const { image, pages } = await window.renderPdfThumbnail(file.bytes.slice());
          const saved = await api.saveThumbnail({ id, name: doc.name, modified: doc.modified }, image, pages);
          if (saved.error) throw new Error(saved.error);
          Object.assign(note, saved, { tablet: false });
        }
        if (!note.indexed) {
          const text = await window.extractPdfText(file.bytes);
          const saved = await api.saveText({ id, modified: doc.modified }, text);
          if (saved.error) throw new Error(saved.error);
          note.indexed = true;
          if (searching()) searchText(); // it may match now
        }
      } catch (err) {
        console.warn('Thumbnail or text failed for', doc.name, err);
        note.failed = true; // don't retry until the next refresh
      }
      renderSoon();
    }
  } finally {
    thumbsRunning = false;
  }
}

let tabletThumbsRunning = false;
let tabletThumbsUnsupported = false; // this tablet's firmware has no /thumbnail
const tabletThumbMisses = new Set(); // "id@modified" the tablet had no thumbnail for

/** Asks the tablet for the thumbnails of notes that have none here, the ones shown first. */
async function fetchTabletThumbnails() {
  if (tabletThumbsRunning || tabletThumbsUnsupported || !library) return;
  tabletThumbsRunning = true;
  const lib = library;
  try {
    while (library === lib && canDownload()) {
      const batch = [];
      const seen = new Set();
      for (const d of [...shown, ...lib.docs]) {
        if (batch.length >= 12) break;
        if (seen.has(d.id)) continue;
        seen.add(d.id);
        // A note with a PDF here gets its thumbnail drawn from that instead.
        if (d.modified && !local[d.id]?.thumb && !local[d.id]?.pdf && !tabletThumbMisses.has(`${d.id}@${d.modified}`)) batch.push(d);
      }
      if (!batch.length) break;
      const result = await api.tabletThumbnails(batch.map(({ id, modified }) => ({ id, modified })));
      if (result.error || library !== lib) break;
      for (const [id, thumb] of Object.entries(result.thumbs)) local[id] = { ...local[id], thumb, tablet: true };
      for (const id of result.failed) {
        const doc = index.docById.get(id);
        if (doc) tabletThumbMisses.add(`${id}@${doc.modified}`);
      }
      renderSoon();
      if (result.unsupported) tabletThumbsUnsupported = true;
      if (result.unsupported || result.paused || !(Object.keys(result.thumbs).length + result.failed.length)) break;
    }
  } finally {
    tabletThumbsRunning = false;
  }
}

// ---------------------------------------------------------------------------
// Tags put on notebooks and pages on the tablet. The main process reads them from the .rmdoc
// backups (src/tags.js); here they're looked up by key, so "Maths" and "maths" are one tag.

const TAGS_AT_FIRST = 40; // in the Tags view, before Show all
let tagResult = null; // { backups, notes: { [id]: { modified, tags, pages } } }; null: not read yet
// For the notes listed: id -> { names: Map(key -> { key, name, whole, pages }), pages: Map(page -> names),
// text (folded, for searching), old: the note changed since the backup its tags are from }.
let tagged = new Map();
let tagNames = new Map(); // key -> the name as it's written most

const tagKey = (name) => name.normalize('NFC').toLowerCase();

let tagsVersion = 0; // counts the changes to these

function indexTags() {
  tagsVersion++;
  tagged = new Map();
  tagNames = new Map();
  const spellings = new Map(); // key -> Map(name -> times)
  for (const doc of tagsOn && tagResult && library ? library.docs : []) {
    const found = tagResult.notes[doc.id];
    if (!found) continue;
    const names = new Map();
    const add = (name, page) => {
      const key = tagKey(name);
      const tag = names.get(key) ?? names.set(key, { key, name, whole: false, pages: [] }).get(key);
      if (page === null) tag.whole = true;
      else if (!tag.pages.includes(page)) tag.pages.push(page);
      const times = spellings.get(key) ?? spellings.set(key, new Map()).get(key);
      times.set(name, (times.get(name) ?? 0) + 1);
    };
    for (const name of found.tags) add(name, null);
    for (const [page, list] of found.pages) for (const name of list) add(name, page);
    const text = fold([...names.values()].map((t) => t.name).join('\n'));
    tagged.set(doc.id, { names, pages: new Map(found.pages), text, old: found.modified !== doc.modified });
  }
  for (const [key, times] of spellings) tagNames.set(key, [...times].sort((a, b) => b[1] - a[1])[0][0]);
  for (const key of ui.tags) if (!tagNames.has(key)) ui.tags.delete(key);
}

async function refreshTags() {
  if (!tagsOn || !library) return;
  const result = await api.tags();
  if (result.error || !tagsOn) return;
  if (tagResult && JSON.stringify(result) === JSON.stringify(tagResult)) return;
  tagResult = result;
  indexTags();
  render();
}

/** The Show tags setting. Off: nothing about tags is shown, searched or read. */
function setTagsOn(on) {
  tagsOn = on;
  prefs.set('tags', on);
  tagResult = null;
  indexTags();
  ui.tags.clear();
  if (!on && ui.view.kind === 'tags') ui.view = { kind: 'all' };
  render();
  refreshTags();
}

/** Every search word is in the note's name, folders or tags; one that starts with # can be in its tags. */
function matchesWords(doc, words) {
  const names = index.haystack.get(doc.id);
  const tags = tagged.get(doc.id)?.text ?? '';
  return words.every((w) => names.includes(w) || (tags !== '' && tags.includes(w.startsWith('#') ? w.slice(1) : w)));
}

/** The tags the search words are about: with all of them in the name, or else with any. */
function searchedTags(tags) {
  const words = searching() ? terms().map((w) => (w.startsWith('#') ? w.slice(1) : w.length > 1 ? w : '')).filter(Boolean) : [];
  if (!words.length) return [];
  const all = tags.filter((t) => words.every((w) => fold(t.name).includes(w)));
  return all.length ? all : tags.filter((t) => words.some((w) => fold(t.name).includes(w)));
}

/** A note's tags that were picked or searched for. */
function tagHits(doc) {
  const tags = [...(tagged.get(doc.id)?.names.values() ?? [])];
  const searched = new Set(searchedTags(tags));
  return tags.filter((t) => ui.tags.has(t.key) || searched.has(t));
}

/** The pages with those tags; with several picked, the pages that have them all if there are any. */
function pageHits(hits) {
  const pages = [...new Set(hits.flatMap((t) => t.pages))].sort((a, b) => a - b);
  const picked = hits.filter((t) => ui.tags.has(t.key));
  const withAll = pages.filter((page) => picked.every((t) => t.whole || t.pages.includes(page)));
  return withAll.length ? withAll : pages;
}

/** The tags of `docs`, with how many of them have each: [{ key, name, count }], picked ones first. */
function tagCounts(docs, sort = 'used') {
  const counts = new Map([...ui.tags].map((key) => [key, 0]));
  for (const doc of docs) for (const key of tagged.get(doc.id)?.names.keys() ?? []) counts.set(key, (counts.get(key) ?? 0) + 1);
  const byName = (a, b) => collator.compare(a.name, b.name);
  return [...counts]
    .map(([key, count]) => ({ key, name: tagNames.get(key) ?? key, count }))
    .sort((a, b) => ui.tags.has(b.key) - ui.tags.has(a.key) || (sort === 'used' && b.count - a.count) || byName(a, b));
}

function pickTag(key) {
  ui.tags.has(key) ? ui.tags.delete(key) : ui.tags.add(key);
  lastClicked = null;
  render();
}

function clearTags() {
  ui.tags.clear();
  lastClicked = null;
  render();
}

/** From the reader: every note with this tag. */
function openTag(key) {
  if (!closeReader()) return;
  clearSearch();
  ui.tags = new Set([key]);
  setView({ kind: 'tags' });
}

/** A click on something inside a card or row that doesn't select or open the note. */
function onOwnClick(node, act) {
  node.addEventListener('click', (event) => {
    event.stopPropagation();
    act();
  });
  node.addEventListener('dblclick', (event) => event.stopPropagation());
  return node;
}

function pagesText(pages) {
  const some = pages.slice(0, 12).join(', ');
  return `page${pages.length === 1 ? '' : 's'} ${some}${pages.length > 12 ? '…' : ''}`;
}

function tagChip(name, { key, whole = true, on = false, count, title }) {
  const attrs = { type: 'button', 'data-tag': key, 'aria-pressed': String(on), title };
  const chip = el('button', { className: `tag${whole ? '' : ' page-tag'}${name.length <= 8 ? ' short' : ''}`, attrs }, [el('span', { className: 'tag-name', text: name })]);
  if (count !== undefined) chip.append(el('span', { className: 'tag-count', text: String(count) }));
  return chip;
}

/** A note's tags for its card or row, `max` of them, and the pages found by tag. Empty: no tags. */
function noteTags(doc, max) {
  const info = tagged.get(doc.id);
  if (!info) return [];
  const hits = tagHits(doc);
  const order = [...info.names.values()].sort(
    (a, b) => hits.includes(b) - hits.includes(a) || b.whole - a.whole || b.pages.length - a.pages.length || collator.compare(a.name, b.name)
  );
  const row = el('div', { className: 'tag-row' });
  for (const t of order.slice(0, max)) {
    const where = [t.whole ? 'the whole note' : '', t.pages.length ? pagesText(t.pages) : ''].filter(Boolean).join(' and ');
    const title = `${t.name}: on ${where}${info.old ? ' (before its last change)' : ''}`;
    row.append(onOwnClick(tagChip(t.name, { key: t.key, whole: t.whole, on: hits.includes(t), title }), () => pickTag(t.key)));
  }
  if (order.length > max) {
    row.append(el('span', { className: 'tag-more', text: `+${order.length - max}`, attrs: { title: order.slice(max).map((t) => t.name).join(', ') } }));
  }
  const pages = pageHits(hits);
  if (!pages.length) return [row];
  return [row, el('div', { className: 'tag-pages' }, [el('span', { text: pages.length === 1 ? 'Page' : 'Pages' }), ...pageButtons(pages, 4, (page) => openReader(doc, page))])];
}

/** Buttons that open these pages, `max` of them. */
function pageButtons(pages, max, open) {
  const shownPages = pages.length === max + 1 ? pages : pages.slice(0, max); // no "+1": the page itself fits there
  const buttons = shownPages.map((page) =>
    onOwnClick(el('button', { className: 'page-link', text: String(page), attrs: { type: 'button', title: `Open page ${page}` } }), () => open(page))
  );
  if (pages.length > shownPages.length) {
    buttons.push(el('span', { className: 'tag-more', text: `+${pages.length - shownPages.length}`, attrs: { title: `Also on ${pagesText(pages.slice(shownPages.length))}` } }));
  }
  return buttons;
}

/** Above the notes: every tag in the Tags view, those found by a search, or the picked ones. */
function renderTagPanel() {
  const browsing = ui.view.kind === 'tags' && !searching();
  let tags = [];
  let label = '';
  if (browsing) {
    tags = tagCounts(shown, ui.tagSort);
    const find = fold(ui.tagFind.trim());
    if (find) tags = tags.filter((t) => fold(t.name).includes(find));
  } else {
    const all = tagNames.size ? tagCounts(ui.tags.size ? shown : library.docs) : [];
    const words = searching() ? searchedTags(all) : [];
    tags = all.filter((t) => ui.tags.has(t.key) || (words.length <= 60 && words.includes(t))).slice(0, 24);
    label = tags.some((t) => !ui.tags.has(t.key)) ? 'Matching tags' : 'Tagged';
  }
  const panel = $('tag-panel');
  panel.hidden = browsing ? !tagNames.size : !tags.length;
  if (panel.hidden) return;
  panel.classList.toggle('browsing', browsing);
  $('tag-panel-tools').hidden = !browsing;
  $('tag-panel-label').hidden = browsing;
  $('tag-panel-label').textContent = label;
  renderChoices($('tag-sort'), ui.tagSort);

  const cloud = $('tag-cloud');
  const focused = cloud.contains(document.activeElement) ? document.activeElement.dataset.tag : null;
  const few = browsing && !ui.tagsAll && !ui.tagFind.trim() && tags.length > TAGS_AT_FIRST + 5;
  const nodes = (few ? tags.slice(0, TAGS_AT_FIRST) : tags).map((t) => {
    const on = ui.tags.has(t.key);
    const chip = tagChip(t.name, { key: t.key, on, count: t.count, title: on ? `Stop filtering by ${t.name}` : `Only notes tagged ${t.name}` });
    // A check mark, not a cross: it filters by the tag. Nothing here can take a tag off a note.
    if (on) chip.prepend(el('span', { className: 'tag-check', text: '✓', attrs: { 'aria-hidden': 'true' } }));
    chip.addEventListener('click', () => pickTag(t.key));
    return chip;
  });
  if (ui.tags.size) {
    const clear = el('button', { className: 'link', text: 'Clear filter', attrs: { type: 'button', id: 'tag-clear', title: 'Stop filtering by tag' } });
    clear.addEventListener('click', clearTags);
    nodes.splice(tags.filter((t) => ui.tags.has(t.key)).length, 0, clear); // right after the picked ones
  }
  if (browsing && !ui.tagFind.trim() && tags.length > TAGS_AT_FIRST + 5) {
    const more = el('button', { className: 'link', text: few ? `Show all ${tags.length}` : 'Show fewer', attrs: { type: 'button', 'data-tag': '*' } });
    more.addEventListener('click', () => {
      ui.tagsAll = !ui.tagsAll;
      renderTagPanel();
    });
    nodes.push(more);
  }
  if (!nodes.length) nodes.push(el('span', { className: 'muted', text: 'No tag by that name' }));
  cloud.replaceChildren(...nodes);
  if (focused) [...cloud.children].find((n) => n.dataset.tag === focused)?.focus({ preventScroll: true });
}

/** The toolbar's Tags menu: the tags of the notes shown, to narrow them by. */
function renderTagsMenu() {
  if (!$('tags-menu').matches(':popover-open')) return;
  const find = fold($('tags-menu-find').value.trim());
  const tags = tagCounts(shown).filter((t) => fold(t.name).includes(find));
  const list = $('tags-menu-list');
  const focused = list.contains(document.activeElement) ? document.activeElement.dataset.tag : null;
  list.replaceChildren(
    ...tags.map((t) => {
      const on = ui.tags.has(t.key);
      const item = el('button', { className: 'tags-menu-item', attrs: { type: 'button', role: 'checkbox', 'aria-checked': String(on), 'data-tag': t.key } }, [
        el('span', { className: `check-box${on ? ' checked' : ''}`, attrs: { 'aria-hidden': 'true' } }),
        el('span', { className: 'tag-name', text: t.name }),
        el('span', { className: 'count', text: String(t.count) }),
      ]);
      item.addEventListener('click', () => pickTag(t.key));
      return item;
    })
  );
  if (!tags.length) list.append(el('span', { className: 'muted', text: find ? 'No tag by that name' : 'No tags on these notes' }));
  $('tags-menu-clear').disabled = !ui.tags.size;
  if (focused) [...list.children].find((n) => n.dataset.tag === focused)?.focus({ preventScroll: true });
}

// ---------------------------------------------------------------------------
// Searching the text inside notes (the main process searches its index)

let textHits = { query: '', hits: new Map() }; // id -> snippet, for the current versions
let textSearchTimer = null;

function searchText() {
  clearTimeout(textSearchTimer);
  const query = ui.search.trim();
  if (!query) {
    textHits = { query: '', hits: new Map() };
    return;
  }
  textSearchTimer = setTimeout(async () => {
    const result = await api.searchText(query);
    if (result.error || ui.search.trim() !== query || !index) return;
    const hits = new Map();
    for (const [id, hit] of Object.entries(result.hits)) {
      if (index.docById.get(id)?.modified === hit.modified) hits.set(id, hit.snippet);
    }
    textHits = { query, hits };
    render();
  }, 200);
}

/** The matching text, if this note was found by its text rather than its name. */
function textMatch(doc) {
  if (!searching() || textHits.query !== ui.search.trim() || !textHits.hits.has(doc.id)) return null;
  const words = terms();
  return matchesWords(doc, words) ? null : textHits.hits.get(doc.id);
}

// ---------------------------------------------------------------------------
// Filtering

function inView(docs, view) {
  switch (view.kind) {
    case 'favorites':
      return docs.filter((d) => d.favorite);
    case 'recent':
      return docs.filter((d) => (daysAgo(d) ?? Infinity) <= RECENT_DAYS);
    case 'tags':
      return docs.filter((d) => tagged.has(d.id));
    case 'folder': {
      const ids = folderIncludesSubfolders() ? index.descendants(view.id) : new Set([view.id]);
      return docs.filter((d) => ids.has(d.parentId));
    }
    default:
      return docs;
  }
}

const searching = () => ui.search.trim() !== '';
const globalSearch = () => searching() && !ui.searchInView;
const terms = () => fold(ui.search).split(/\s+/).filter(Boolean);
const filtersActive = () => ui.type !== 'any' || ui.modified !== 'any' || ui.favoritesOnly || ui.tags.size > 0;

/** Every filter except type (the type chips show counts for this set). */
function scopedDocs() {
  let docs = library.docs;
  if (!globalSearch()) docs = inView(docs, ui.view);
  if (ui.favoritesOnly) docs = docs.filter((d) => d.favorite);
  if (ui.tags.size) docs = docs.filter((d) => [...ui.tags].every((key) => tagged.get(d.id)?.names.has(key)));
  if (ui.modified !== 'any') {
    docs = docs.filter((d) => {
      const days = daysAgo(d);
      if (days === null) return false;
      return ui.modified === 'older365' ? days > 365 : days <= Number(ui.modified);
    });
  }
  if (searching()) {
    const words = terms();
    const byText = textHits.query === ui.search.trim() ? textHits.hits : new Map();
    docs = docs.filter((d) => byText.has(d.id) || matchesWords(d, words));
  }
  return docs;
}

function sortDocs(docs) {
  const byName = (a, b) => collator.compare(a.name, b.name);
  const byTime = (a, b) => (timeOf(a) ?? 0) - (timeOf(b) ?? 0);
  const compare = {
    'modified-desc': (a, b) => byTime(b, a) || byName(a, b),
    'modified-asc': (a, b) => byTime(a, b) || byName(a, b),
    'name-asc': byName,
    'name-desc': (a, b) => byName(b, a),
    'folder-asc': (a, b) => collator.compare(folderLabel(a), folderLabel(b)) || byName(a, b),
  }[ui.sort];
  return [...docs].sort(compare ?? byName);
}

function clearFilters() {
  ui.type = 'any';
  ui.modified = 'any';
  ui.favoritesOnly = false;
  ui.tags.clear();
  clearSearch();
  render();
}

function clearSearch() {
  ui.search = '';
  $('search').value = '';
  searchText();
}

function setView(view) {
  closeReader();
  ui.page = 'library';
  ui.view = view;
  startFolder = null;
  prefs.set('lastView', view); // for "Open at start: last place"
  if (view.kind === 'folder') {
    // Reveal it in the tree.
    for (let f = index.folderById.get(view.id); f?.parentId; f = index.folderById.get(f.parentId)) ui.expanded.add(f.parentId);
    prefs.set('expanded', [...ui.expanded]);
  }
  lastClicked = null;
  $('results').scrollTop = 0;
  render();
}

// ---------------------------------------------------------------------------
// Rendering: sidebar

/** Marks an element as a place to drop files for uploading into `folder` ({ id, name }; id null = top level). */
function dropFolder(node, folder) {
  node.dataset.dropFolder = folder.id ?? '';
  node.dataset.dropName = folder.name;
  return node;
}

function navItem({ icon, label, count, active, onClick, onDoubleClick, depth = 0, twisty, drop }) {
  const button = el('button', { className: `nav-item${active ? ' active' : ''}`, attrs: { type: 'button', title: label } }); // the title: for the folded sidebar, and long names
  if (drop) dropFolder(button, drop);
  button.style.setProperty('--depth', depth);
  if (twisty) button.append(twisty);
  button.append(el('span', { className: 'nav-icon', html: ICONS[icon] ?? iconFor(icon) }), el('span', { className: 'nav-label', text: label }));
  if (count !== undefined) button.append(el('span', { className: 'count', text: String(count) }));
  if (active) button.setAttribute('aria-current', 'page');
  button.addEventListener('click', onClick);
  if (onDoubleClick) button.addEventListener('dblclick', onDoubleClick);
  return el('li', {}, [button]);
}

const JOB_STATUS = { thumbnails: 'Getting thumbnails', upload: 'Uploading', combine: 'Combining', sync: 'Syncing', encrypt: 'Encrypting', decrypt: 'Decrypting' };
// A sync that is only looking for changes stays out of the way: no strip, no busy buttons.
const quietJob = (job) => job?.kind === 'sync' && (job.phase === 'listing' || job.stopping);

const STATUS = {
  checking: { label: 'Checking…', dot: '' },
  ok: { label: 'Connected', dot: 'ok' },
  busy: { label: 'Not responding', dot: 'warn' },
  offline: { label: 'Not connected', dot: '' },
};

function renderSidebar() {
  const { status, tabletAddress } = current;
  const job = quietJob(current.job) ? null : current.job;
  const info = STATUS[status] ?? STATUS.checking;
  const dot = job ? 'ok' : info.dot;
  $('status-dot').className = `status-dot ${dot}`;
  $('device-card').dataset.state = dot || 'off';
  $('device-name').textContent = current.tabletName ?? (tabletAddress === current.defaultAddress ? 'reMarkable' : hostOf(tabletAddress));
  $('device-name').title = hostOf(tabletAddress);
  $('status-label').textContent = job ? (JOB_STATUS[job.kind] ?? 'Downloading') : info.label;
  const notes = library ? plural(library.docs.length, 'note') : '';
  $('status-detail').textContent = job
    ? job.phase === 'listing'
      ? 'Finding notebooks…'
      : `${job.current} of ${job.total}${job.name ? ` · ${job.name}` : ''}`
    : libraryLoading
      ? 'Reading your notes…'
      : library && librarySource === 'local' && status !== 'ok'
        ? `${notes} saved on this computer`
        : library && status !== 'ok' && status !== 'checking'
          ? `${notes} from last time`
          : library && status === 'ok'
          ? `${notes} on the tablet`
          : status === 'ok' || status === 'checking'
            ? ''
            : 'Plug it in with USB';
  $('status-detail').title = $('status-detail').textContent;
  const progress = job && job.phase !== 'listing' && job.total > 0;
  $('device-progress').hidden = !progress;
  if (progress) $('device-progress-bar').style.width = `${Math.round((100 * job.current) / job.total)}%`;
  $('refresh').disabled = status !== 'ok' || Boolean(job && job.kind !== 'sync') || libraryLoading;
  $('refresh').classList.toggle('spinning', libraryLoading);
  $('refresh').title = libraryLoading ? 'Reading your notes…' : status === 'ok' ? 'Reload the notes from the tablet' : 'Reload: needs the tablet connected';
  $('folder-name').textContent = current.destinationDisplay.split(/[\\/]/).filter(Boolean).pop() ?? current.destinationDisplay;
  $('open-folder').title = `Open ${current.destinationDisplay}, where downloads are saved`;
  $('nav-settings').classList.toggle('active', ui.page === 'settings');
  $('nav-settings').title = `Settings (${MOD},)`;
  $('nav-lock').hidden = !current.lock.enabled;
  $('nav-lock').title = `Lock FlosForge ArEm Buddy (${MOD}L)`;
  $('nav-about').classList.toggle('active', ui.page === 'about');
  $('nav-about').setAttribute('aria-current', ui.page === 'about' ? 'page' : 'false');
  // Folded into icons, the card's details are in a tooltip on the tablet icon.
  document.querySelector('.device-icon').title = [$('device-name').textContent, $('status-label').textContent, $('status-detail').textContent]
    .filter(Boolean)
    .join(' · ');

  const lib = ui.page === 'library';
  const items = [
    { icon: 'all', label: 'All notes', view: { kind: 'all' }, drop: { id: null, name: 'My files' } },
    { icon: 'favorites', label: 'Favorites', view: { kind: 'favorites' } },
    { icon: 'recent', label: 'Recently modified', view: { kind: 'recent' } },
  ];
  if (tagNames.size) items.push({ icon: 'tags', label: 'Tags', view: { kind: 'tags' }, count: tagNames.size });
  $('nav-library').replaceChildren(
    ...items.map((item) =>
      navItem({
        ...item,
        count: item.count ?? (library ? inView(library.docs, item.view).length : undefined),
        active: lib && !globalSearch() && ui.view.kind === item.view.kind,
        onClick: () => {
          clearSearch();
          setView(item.view);
        },
      })
    )
  );

  const tree = $('nav-folders');
  tree.replaceChildren();
  $('folders-head').hidden = !library;
  const compact = ui.treeDensity === 'compact';
  const explorer = ui.folderNav === 'explorer';
  tree.classList.toggle('compact', compact);
  tree.classList.toggle('lines', ui.treeLines && !explorer);
  tree.classList.toggle('explorer', explorer);
  tree.setAttribute('role', explorer ? 'list' : 'tree');
  for (const button of $('tree-density').querySelectorAll('button')) {
    const on = button.dataset.density === ui.treeDensity;
    button.setAttribute('aria-checked', String(on));
    button.setAttribute('aria-pressed', String(on));
  }
  $('folder-filter-box').hidden = !library?.folders.length;
  if (!library) return;
  // Find a folder: the folders whose name matches, at any depth, under their parents (shown
  // open, and dimmed when they don't match themselves). The tree's own open/closed state stays.
  const query = fold(ui.folderFilter.trim());
  if (explorer) return renderExplorer(tree, query, lib);
  const matches = new Set();
  const shown = new Set();
  if (query) {
    for (const folder of library.folders) {
      if (!fold(folder.name).includes(query)) continue;
      matches.add(folder.id);
      for (let f = folder; f; f = index.folderById.get(f.parentId)) shown.add(f.id);
    }
  }
  const addFolders = (parentId, depth, parentList) => {
    for (const folder of index.childFolders.get(parentId) ?? []) {
      if (query && !shown.has(folder.id)) continue;
      const hasChildren = (index.childFolders.get(folder.id) ?? []).length > 0;
      const open = query ? (index.childFolders.get(folder.id) ?? []).some((c) => shown.has(c.id)) : ui.expanded.has(folder.id);
      const twisty = el('span', {
        className: `twisty${hasChildren ? '' : ' none'}${open ? ' open' : ''}`,
        html: hasChildren ? ICONS.chevron : '',
        attrs: hasChildren ? { role: 'button', 'aria-label': open ? 'Collapse' : 'Expand' } : {},
      });
      twisty.addEventListener('click', (event) => {
        if (!hasChildren) return;
        event.stopPropagation();
        open ? ui.expanded.delete(folder.id) : ui.expanded.add(folder.id);
        prefs.set('expanded', [...ui.expanded]);
        renderSidebar();
      });
      const li = navItem({
        icon: 'folder',
        label: folder.name,
        count: index.totals.get(folder.id),
        active: lib && !globalSearch() && ui.view.kind === 'folder' && ui.view.id === folder.id,
        depth,
        twisty,
        drop: folder,
        onClick: () => {
          clearSearch();
          setView({ kind: 'folder', id: folder.id });
        },
        // Double-click opens (or closes) its subfolders in the tree.
        onDoubleClick: hasChildren
          ? () => {
              ui.expanded.has(folder.id) ? ui.expanded.delete(folder.id) : ui.expanded.add(folder.id);
              prefs.set('expanded', [...ui.expanded]);
              renderSidebar();
            }
          : undefined,
      });
      li.setAttribute('role', 'treeitem');
      if (hasChildren) li.setAttribute('aria-expanded', String(open));
      if (query) {
        const button = li.firstChild;
        if (matches.has(folder.id)) markMatch(button.querySelector('.nav-label'), folder.name, query);
        else button.classList.add('tree-context');
      }
      parentList.append(li);
      if (hasChildren && open) {
        const group = el('ul', { attrs: { role: 'group' } });
        group.style.setProperty('--depth', depth); // where its tree line runs
        li.append(group);
        addFolders(folder.id, depth + 1, group);
      }
    }
  };
  addFolders(null, 0, tree);
  if (!library.folders.length) tree.append(el('li', { className: 'muted nav-empty', text: 'No folders' }));
  else if (query && !matches.size) tree.append(el('li', { className: 'muted nav-empty', text: 'No folder by that name' }));
}

/**
 * The sidebar's folders as an explorer: one folder's subfolders at a time, under a row to go Up
 * and a row for the folder itself. It follows the open folder: a folder with subfolders lists
 * them; one without stays in its parent's list. Find a folder lists every match with its path.
 */
function renderExplorer(tree, query, lib) {
  const activeId = lib && !globalSearch() && ui.view.kind === 'folder' ? ui.view.id : null;
  const open = (folder) => {
    clearSearch();
    setView(folder ? { kind: 'folder', id: folder.id } : { kind: 'all' });
  };
  const childrenOf = (id) => index.childFolders.get(id) ?? [];

  if (query) {
    const found = folderMatches(query);
    for (const folder of found) {
      const li = navItem({
        icon: 'folder',
        label: folder.name,
        count: index.totals.get(folder.id),
        active: folder.id === activeId,
        drop: folder,
        onClick: () => {
          clearFolderFilter();
          open(folder);
        },
      });
      const button = li.firstChild;
      button.classList.add('with-path');
      button.title = folder.path.join(' / ');
      const label = button.querySelector('.nav-label');
      markMatch(label, folder.name, query);
      const name = el('span', { className: 'nav-name' }, [...label.childNodes]);
      label.replaceChildren(name, el('span', { className: 'nav-path', text: folder.path.slice(0, -1).join(' / ') || 'My files' }));
      tree.append(li);
    }
    if (!found.length) tree.append(el('li', { className: 'muted nav-empty', text: 'No folder by that name' }));
    return;
  }

  if (ui.view.kind === 'folder' && index.folderById.has(ui.view.id)) {
    const folder = index.folderById.get(ui.view.id);
    ui.explorerAt = childrenOf(folder.id).length ? folder.id : folder.parentId;
  } else if (ui.view.kind === 'all') {
    ui.explorerAt = null;
  }
  if (ui.explorerAt !== null && !index.folderById.has(ui.explorerAt)) ui.explorerAt = null;
  const here = ui.explorerAt === null ? null : index.folderById.get(ui.explorerAt);

  if (here) {
    const parent = here.parentId === null ? null : index.folderById.get(here.parentId);
    const upName = parent?.name ?? 'My files';
    const up = navItem({ icon: 'up', label: upName, drop: parent ?? { id: null, name: 'My files' }, onClick: () => open(parent) });
    up.firstChild.classList.add('explorer-up');
    up.firstChild.title = `Up to ${upName}`;
    up.firstChild.setAttribute('aria-label', `Up to ${upName}`);
    const self = navItem({ icon: 'folder', label: here.name, count: index.totals.get(here.id), active: here.id === activeId, drop: here, onClick: () => open(here) });
    self.firstChild.classList.add('explorer-here');
    self.firstChild.title = here.path.join(' / ');
    tree.append(up, self);
  }
  for (const folder of childrenOf(here?.id ?? null)) {
    const deeper = childrenOf(folder.id).length > 0;
    const li = navItem({
      icon: 'folder',
      label: folder.name,
      count: index.totals.get(folder.id),
      active: folder.id === activeId,
      depth: here ? 1 : 0,
      drop: folder,
      onClick: () => open(folder),
    });
    if (deeper) {
      li.firstChild.append(el('span', { className: 'drill', html: ICONS.chevron, attrs: { 'aria-hidden': 'true' } }));
      li.firstChild.title = `${folder.name} (has subfolders)`;
    }
    tree.append(li);
  }
  if (!library.folders.length) tree.append(el('li', { className: 'muted nav-empty', text: 'No folders' }));
}

/** Folders whose name has `query` (folded), in the tree's order: parents before their subfolders. */
function folderMatches(query) {
  const found = [];
  const walk = (parentId) => {
    for (const folder of index.childFolders.get(parentId) ?? []) {
      if (fold(folder.name).includes(query)) found.push(folder);
      walk(folder.id);
    }
  };
  walk(null);
  return found;
}

function clearFolderFilter() {
  ui.folderFilter = '';
  $('folder-filter').value = '';
}

/** Highlights where `query` (folded) is in a label's text, when folding kept its length. */
function markMatch(label, name, query) {
  const at = fold(name).indexOf(query);
  if (at < 0 || fold(name).length !== name.length) return;
  label.replaceChildren(name.slice(0, at), el('mark', { text: name.slice(at, at + query.length) }), name.slice(at + query.length));
}

/** The first folder the filter finds, in the tree's order (parents before their subfolders). */
function firstFolderMatch() {
  const query = fold(ui.folderFilter.trim());
  return query && library ? (folderMatches(query)[0] ?? null) : null;
}

// ---------------------------------------------------------------------------
// Rendering: page head and toolbar

function viewTitle() {
  if (ui.view.kind === 'folder') return index.folderById.get(ui.view.id)?.name ?? 'Folder';
  return { all: 'All notes', favorites: 'Favorites', recent: 'Recently modified', tags: 'Tags' }[ui.view.kind];
}

// Shows the breadcrumb whole if it fits, else "My files / … / parent /" (or "My files / … /"):
// the steps nearest the top fold away first, and the "…" goes to the deepest of them.
function fitCrumbs() {
  const crumbs = $('page-crumbs');
  if (crumbs.hidden) return;
  const steps = [...crumbs.querySelectorAll('.crumb-step:not(.crumb-more)')];
  const more = crumbs.querySelector('.crumb-more');
  for (const step of steps) step.hidden = false;
  more.hidden = true;
  const folded = [];
  for (let i = 0; i < steps.length && crumbs.scrollWidth > crumbs.clientWidth + 1; i++) {
    steps[i].hidden = true;
    folded.push(steps[i].dataset.name);
    more.target = steps[i].dataset.id;
    more.hidden = false;
  }
  more.querySelector('.crumb').title = folded.join(' / ');
}

new ResizeObserver(() => fitCrumbs()).observe(document.querySelector('#library-view .page-head'));

function renderHead(scoped) {
  const crumbs = $('page-crumbs');
  crumbs.replaceChildren();
  crumbs.hidden = true;
  const count = shown.length;
  const of = (total) => (count !== total ? `${count} of ${total} notes` : plural(count, 'note'));
  let title = viewTitle();
  let subtitle;

  if (globalSearch()) {
    title = 'Search';
    const byText = shown.filter((d) => textMatch(d) !== null).length;
    subtitle = `${plural(count, 'result')} for “${ui.search.trim()}”${byText ? `, ${byText} by text inside` : ''}`;
  } else if (ui.view.kind === 'folder') {
    const chain = [];
    for (let f = index.folderById.get(ui.view.id); f; f = index.folderById.get(f.parentId)) chain.unshift(f);
    const crumb = (label, onClick) => {
      const node = el('button', { className: 'crumb', text: label, attrs: { type: 'button', title: label } });
      node.addEventListener('click', onClick);
      return node;
    };
    const sep = () => el('span', { className: 'crumb-sep', text: '/' });
    // The middle steps fold into "…" when the line is short of room (fitCrumbs).
    const more = el('span', { className: 'crumb-step crumb-more', attrs: { hidden: '' } });
    more.append(sep(), crumb('…', () => more.target && setView({ kind: 'folder', id: more.target })));
    crumbs.append(crumb('My files', () => setView({ kind: 'all' })), more);
    for (const f of chain.slice(0, -1)) {
      const step = el('span', { className: 'crumb-step' });
      step.dataset.id = f.id;
      step.dataset.name = f.name;
      step.append(sep(), crumb(f.name, () => setView({ kind: 'folder', id: f.id })));
      crumbs.append(step);
    }
    crumbs.append(sep());
    crumbs.hidden = false;
    const hasSubfolders = (index.childFolders.get(ui.view.id) ?? []).length > 0;
    subtitle = `${of(inView(library.docs, ui.view).length)}${!hasSubfolders ? '' : folderIncludesSubfolders() ? ', including subfolders' : ' directly in this folder'}`;
  } else if (ui.view.kind === 'favorites') {
    subtitle = `${of(inView(library.docs, ui.view).length)} you starred on the tablet`;
  } else if (ui.view.kind === 'recent') {
    subtitle = `${of(inView(library.docs, ui.view).length)} edited in the past ${RECENT_DAYS} days`;
  } else if (ui.view.kind === 'tags') {
    subtitle = `${of(tagged.size)} with tags`;
  } else {
    subtitle =
      librarySource === 'local'
        ? `${of(library.docs.length)} saved on this computer · Tablet not connected`
        : `${of(library.docs.length)} on your tablet`;
  }
  if (searching() && !globalSearch()) subtitle += ` · matching “${ui.search.trim()}”`;
  $('page-title').textContent = title;
  $('page-subtitle').textContent = subtitle;
  fitCrumbs();
  document.title = `${title} – FlosForge ArEm Buddy`;

  // Type chips, counted over everything but the type filter.
  const types = KNOWN_TYPES.filter((t) => library.docs.some((d) => d.fileType === t));
  const chips = [{ type: 'any', label: 'All', n: scoped.length }].concat(
    types.length > 1 ? types.map((t) => ({ type: t, label: `${typeLabel(t)}s`, n: scoped.filter((d) => d.fileType === t).length })) : []
  );
  $('type-chips').replaceChildren(
    ...chips.map(({ type, label, n }) => {
      const chip = el('button', { className: 'chip', attrs: { type: 'button', 'aria-pressed': String(ui.type === type) } });
      if (type !== 'any') {
        const dot = el('span', { className: 'dot', attrs: { 'aria-hidden': 'true' } });
        dot.style.background = `var(--type-${type})`;
        chip.append(dot);
      }
      chip.title = label;
      chip.append(el('span', { className: 'chip-label', text: label }), el('span', { className: 'count', text: String(n) }));
      chip.addEventListener('click', () => {
        ui.type = type;
        render();
      });
      return chip;
    })
  );

  const inFolder = ui.view.kind === 'folder';
  $('favorites-count').textContent = String(scoped.filter((d) => d.favorite).length);
  $('filter-favorites').setAttribute('aria-pressed', String(ui.favoritesOnly));
  $('filter-favorites').hidden = ui.view.kind === 'favorites' && !globalSearch();
  $('filter-tags').hidden = !tagNames.size || (ui.view.kind === 'tags' && !searching());
  $('filter-tags').setAttribute('aria-pressed', String(ui.tags.size > 0));
  $('tags-count').textContent = ui.tags.size ? String(ui.tags.size) : '';
  renderTagsMenu();
  // Mixed in shows a folder's own notes, sections everything below it: the toggle is for tiles.
  const subfolderToggle = inFolder && !globalSearch() && subfolderMode() === 'tiles' && (index.childFolders.get(ui.view.id) ?? []).length > 0;
  $('filter-subfolders').hidden = !subfolderToggle;
  $('filter-subfolders').textContent = ui.includeSubfolders ? 'Only this folder' : 'Include subfolders';
  $('filter-scope').hidden = !searching() || ui.view.kind === 'all';
  $('filter-scope').textContent = `Only in “${viewTitle()}”`;
  $('filter-scope').setAttribute('aria-pressed', String(ui.searchInView));
  $('filter-modified').value = ui.modified;
  $('filter-clear').hidden = !filtersActive() && !searching();
  $('sort').value = ui.sort;
  for (const layout of VIEW_CHOICES.layout) $(`layout-${layout}`).setAttribute('aria-pressed', String(ui.layout === layout));
  renderViewMenu();
}

/** The View menu (sizes, grouping, subfolders) and Settings → Appearance: buttons carry data-value. */
function renderChoices(group, value, disabled = false) {
  for (const button of group.querySelectorAll('button[data-value]')) {
    const on = button.dataset.value === value;
    button.setAttribute('aria-pressed', String(on));
    button.setAttribute('aria-checked', String(on));
    button.disabled = disabled;
  }
}

function renderViewMenu() {
  const menu = $('view-menu');
  for (const group of menu.querySelectorAll('[data-view-option]')) {
    const key = group.dataset.viewOption;
    renderChoices(group, ui[key], (key === 'thumbSize' && ui.layout !== 'grid') || (key === 'groupBy' && subfolderMode() === 'sections'));
  }
  const mode = subfolderMode();
  $('view-size-note').textContent = ui.layout === 'grid' ? '' : 'For the grid.';
  $('view-group-note').textContent = mode === 'sections' ? 'Here the notes are in a section per subfolder.' : '';
  $('view-subfolders-note').textContent = mode ? '' : 'For folders and All notes.';
  const same = VIEW_OPTIONS.every((key) => ui[key] === viewDefaults[key]);
  $('view-make-default').disabled = same;
  $('view-make-default').title = same ? 'These are the defaults' : 'Open the library like this from now on';
}

// ---------------------------------------------------------------------------
// Rendering: results

/**
 * How this view shows folders: 'tiles' (a strip above the notes), 'mixed' (folders first, among
 * the notes) or 'sections' (all notes below, a section per subfolder). Null where there are none
 * to show: Favorites, Recently modified and searches.
 */
function subfolderMode() {
  if (globalSearch() || (ui.view.kind !== 'folder' && ui.view.kind !== 'all')) return null;
  return ui.subfolders;
}

/** Whether a folder view lists the notes in its subfolders too. */
function folderIncludesSubfolders() {
  const mode = subfolderMode();
  return mode === 'sections' || (mode !== 'mixed' && ui.includeSubfolders);
}

/** The folders listed in this view (strip or folder items), and the strip's label. */
function viewFolders() {
  if (searching()) {
    const words = terms();
    return { folders: library.folders.filter((f) => words.every((w) => fold(f.path.join(' ')).includes(w))), label: 'Matching folders' };
  }
  const mode = subfolderMode();
  if (!mode || mode === 'sections' || filtersActive()) return { folders: [], label: '' };
  return { folders: index.childFolders.get(ui.view.kind === 'folder' ? ui.view.id : null) ?? [], label: 'Folders' };
}

const folderMeta = (folder) => {
  const subfolders = (index.childFolders.get(folder.id) ?? []).length;
  return [plural(index.totals.get(folder.id), 'note'), subfolders ? plural(subfolders, 'folder') : ''].filter(Boolean).join(' · ');
};

function openFolder(folder) {
  if (globalSearch()) clearSearch();
  setView({ kind: 'folder', id: folder.id });
}

/** Subfolders of the open folder (top-level folders in All notes), or folders matching the search. */
function renderFolderStrip(folders, label) {
  const strip = $('subfolders');
  strip.hidden = folders.length === 0;
  strip.replaceChildren(
    el('div', { className: 'subfolders-label', text: label }),
    ...folders.slice(0, 60).map((folder) => {
      const button = el('button', { className: 'folder-tile', attrs: { type: 'button', title: folder.path.join(' / ') } }, [
        tile('folder'),
        el('span', { className: 'folder-tile-text' }, [el('strong', { text: folder.name }), el('span', { text: folderMeta(folder) })]),
      ]);
      dropFolder(button, folder);
      button.addEventListener('click', () => openFolder(folder));
      return button;
    })
  );
}

/** A folder among the notes (Mixed in): one click opens it. */
function folderCard(folder) {
  const node = el('article', { className: 'note folder-card', attrs: { tabindex: '0', role: 'button', title: folder.path.join(' / ') } }, [
    el('div', { className: 'note-thumb folder-thumb' }, [tile('folder')]),
    el('div', { className: 'note-body' }, [
      el('div', { className: 'note-title', text: folder.name }),
      el('div', { className: 'note-meta', text: folderMeta(folder) }),
    ]),
  ]);
  return folderItem(dropFolder(node, folder), folder);
}

function folderRow(folder) {
  const tr = el('tr', { className: 'folder-row', attrs: { tabindex: '0', role: 'button', title: folder.path.join(' / ') } }, [
    el('td', { className: 'col-check' }),
    el('td', {}, [el('span', { className: 'row-name' }, [tile('folder'), el('strong', { text: folder.name })])]),
    el('td', { className: 'muted', text: folderMeta(folder) }),
    el('td', { className: 'col-type' }, [el('span', { className: 'type-label', text: 'Folder' })]),
    el('td', { className: 'col-date' }),
  ]);
  return folderItem(dropFolder(tr, folder), folder);
}

function folderItem(node, folder) {
  node.addEventListener('click', () => openFolder(folder));
  node.addEventListener('keydown', (event) => {
    if (event.target === node && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      openFolder(folder);
    }
  });
  return node;
}

const monthFormat = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
const GROUP_TYPE_LABEL = { notebook: 'Notebooks', pdf: 'PDFs', epub: 'EPUBs' };

/**
 * The sorted notes, in groups: [{ key, label, folder?, docs }]. One group without a label when
 * nothing groups them. Sections per subfolder (in a folder, or All notes) beat Group by.
 */
function groupDocs(docs) {
  const groups = new Map();
  const add = (key, make, doc) => (groups.get(key) ?? groups.set(key, { key, ...make(), docs: [] }).get(key)).docs.push(doc);

  if (subfolderMode() === 'sections') {
    const rootId = ui.view.kind === 'folder' ? ui.view.id : null;
    // The subfolder of the open folder that a note is in (or below), or the open folder itself.
    const sectionOf = (folderId) => {
      let f = index.folderById.get(folderId);
      while (f && f.parentId !== rootId) f = index.folderById.get(f.parentId);
      return f ?? null;
    };
    const order = [rootId, ...(index.childFolders.get(rootId) ?? []).map((f) => f.id)];
    for (const doc of docs) {
      const folder = doc.parentId === rootId ? null : sectionOf(doc.parentId);
      add(
        folder?.id ?? rootId,
        () =>
          folder
            ? { label: folder.name, folder, detail: folderMeta(folder) }
            : { label: rootId ? `In ${index.folderById.get(rootId).name}` : 'Not in a folder' },
        doc
      );
    }
    return order.filter((key) => groups.has(key)).map((key) => groups.get(key));
  }

  switch (ui.groupBy) {
    case 'folder':
      for (const doc of docs) {
        const folder = index.folderById.get(doc.parentId);
        add(doc.parentId ?? null, () => ({ label: folder ? folder.path.join(' / ') : 'My files', folder }), doc);
      }
      return [...groups.values()].sort((a, b) => (a.key === null) - (b.key === null) || collator.compare(a.label, b.label));
    case 'month': {
      for (const doc of docs) {
        const t = timeOf(doc);
        const date = t === null ? null : new Date(t);
        const key = date ? date.getFullYear() * 12 + date.getMonth() : -1;
        add(key, () => ({ label: date ? monthFormat.format(date) : 'No date' }), doc);
      }
      const oldestFirst = ui.sort === 'modified-asc';
      return [...groups.values()].sort((a, b) => (a.key === -1) - (b.key === -1) || (oldestFirst ? a.key - b.key : b.key - a.key));
    }
    case 'type': {
      for (const doc of docs) add(doc.fileType, () => ({ label: GROUP_TYPE_LABEL[doc.fileType] ?? doc.fileType.toUpperCase() }), doc);
      const rank = (key) => (KNOWN_TYPES.includes(key) ? KNOWN_TYPES.indexOf(key) : KNOWN_TYPES.length);
      return [...groups.values()].sort((a, b) => rank(a.key) - rank(b.key) || collator.compare(a.label, b.label));
    }
    default:
      return docs.length ? [{ key: 'all', label: null, docs }] : [];
  }
}

/** A group's heading; a section per subfolder opens its folder. */
function groupHead(group, tag, total = group.docs.length) {
  const count = el('span', { className: 'group-count', text: plural(total, 'note') });
  let title;
  if (group.folder && subfolderMode() === 'sections') {
    title = el('button', { className: 'group-title link-like', attrs: { type: 'button', title: `Open ${group.folder.path.join(' / ')}` } }, [
      tile('folder'),
      el('span', { text: group.label }),
    ]);
    title.addEventListener('click', () => openFolder(group.folder));
    dropFolder(title, group.folder);
  } else {
    title = el('span', { className: 'group-title' }, [el('span', { text: group.label })]);
  }
  const head = el('div', { className: 'group-head' }, [title, count]);
  if (tag === 'tr') return el('tr', { className: 'group-row' }, [el('td', { attrs: { colspan: '5' } }, [head])]);
  return head;
}

function toggleSelection(doc, event) {
  const position = shown.indexOf(doc);
  // Checkboxes, ⌘/Ctrl-click and "Many" mode add to the selection; otherwise a click picks one.
  const additive =
    ui.selectMode === 'many' || event?.metaKey || event?.ctrlKey || event?.target?.matches?.('input[type="checkbox"]');
  if (event?.shiftKey && lastClicked !== null && shown[lastClicked]) {
    const [from, to] = [Math.min(lastClicked, position), Math.max(lastClicked, position)];
    const select = !selected.has(doc.id);
    if (!additive) selected.clear();
    for (const d of shown.slice(from, to + 1)) select || !additive ? selected.add(d.id) : selected.delete(d.id);
  } else if (additive) {
    selected.has(doc.id) ? selected.delete(doc.id) : selected.add(doc.id);
  } else {
    const onlyThis = selected.size === 1 && selected.has(doc.id);
    selected.clear();
    if (!onlyThis) selected.add(doc.id);
  }
  lastClicked = position;
  renderResults();
  renderDownloads();
}

function folderButton(doc) {
  const button = el('button', { className: 'folder-link', text: folderLabel(doc), attrs: { type: 'button', title: 'Show folder' } });
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    clearSearch();
    setView(doc.parentId ? { kind: 'folder', id: doc.parentId } : { kind: 'all' });
  });
  return button;
}

const lastPageText = (doc) => (doc.lastPage ? `Last open on page ${doc.lastPage}` : '');

function card(doc) {
  const isSelected = selected.has(doc.id);
  const box = el('input', { className: 'note-check', attrs: { type: 'checkbox', 'aria-label': `Select ${doc.name}` } });
  box.checked = isSelected;
  box.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleSelection(doc, event);
  });

  const type = typeClass(doc.fileType);
  const info = local[doc.id];
  const picture = info?.thumb
    ? el('img', { className: 'note-image', attrs: { src: info.thumb, alt: '', decoding: 'async', draggable: 'false', 'data-type': type } })
    : tile(doc.fileType);
  const thumb = el('div', { className: `note-thumb${info?.thumb ? ' has-image' : ''}` }, [
    picture,
    el('span', { className: `note-type tile-${type}`, text: typeLabel(doc.fileType) }),
    box,
  ]);
  if (doc.favorite) thumb.append(el('span', { className: 'note-fav', text: '★', attrs: { title: 'Favorite', 'aria-label': 'Favorite' } }));

  const pagesText = info?.pages ? plural(info.pages, 'page') : doc.lastPage ? `open at p. ${doc.lastPage}` : '';
  const meta = [relativeDate(doc), pagesText].filter(Boolean).join(' · ');
  const node = el(
    'article',
    { className: `note${isSelected ? ' selected' : ''}`, attrs: { tabindex: '0', 'aria-selected': String(isSelected), title: 'Double-click to open' } },
    [
      thumb,
      el('div', { className: 'note-body' }, [
        el('div', { className: 'note-title', text: doc.name, attrs: { title: doc.name } }),
        folderButton(doc),
        el('div', { className: 'note-meta', text: meta, attrs: { title: [fullDate(doc), lastPageText(doc)].filter(Boolean).join('\n') } }),
      ]),
    ]
  );
  const snippet = textMatch(doc);
  node.querySelector('.note-body').append(...noteTags(doc, { s: 1, m: 2, l: 3 }[ui.thumbSize]));
  if (snippet) node.querySelector('.note-body').append(el('div', { className: 'note-snippet', text: snippet, attrs: { title: 'Found in the text of this note' } }));
  node.addEventListener('click', (event) => toggleSelection(doc, event));
  node.addEventListener('dblclick', () => openReader(doc)); // the two clicks' toggles cancel out
  node.addEventListener('keydown', (event) => {
    if (event.target !== node) return;
    if (event.key === ' ') {
      event.preventDefault();
      toggleSelection(doc, event);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      openReader(doc);
    }
  });
  return node;
}

function row(doc) {
  const isSelected = selected.has(doc.id);
  const box = el('input', { attrs: { type: 'checkbox', 'aria-label': `Select ${doc.name}` } });
  box.checked = isSelected;
  box.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleSelection(doc, event);
  });
  const thumbUrl = local[doc.id]?.thumb;
  const picture = thumbUrl ? el('img', { className: 'row-thumb', attrs: { src: thumbUrl, alt: '', decoding: 'async', draggable: 'false' } }) : tile(doc.fileType);
  const name = el('span', { className: 'row-name' }, [picture, el('strong', { text: doc.name })]);
  if (doc.favorite) name.append(el('span', { className: 'star', text: '★', attrs: { title: 'Favorite' } }));
  name.append(...noteTags(doc, 3));
  const snippet = textMatch(doc);
  const nameCell = snippet ? [name, el('div', { className: 'row-snippet', text: snippet, attrs: { title: 'Found in the text of this note' } })] : [name];
  const dot = el('span', { className: 'dot' });
  dot.style.background = `var(--type-${typeClass(doc.fileType)})`;
  const tr = el('tr', { className: isSelected ? 'selected' : '', attrs: { title: 'Double-click to open' } }, [
    el('td', { className: 'col-check' }, [box]),
    el('td', {}, nameCell),
    el('td', {}, [folderButton(doc)]),
    el('td', { className: 'col-type' }, [el('span', { className: 'type-label' }, [dot, document.createTextNode(typeLabel(doc.fileType))])]),
    el('td', { className: 'col-date muted', text: fullDate(doc), attrs: { title: lastPageText(doc) } }),
  ]);
  tr.addEventListener('click', (event) => toggleSelection(doc, event));
  tr.addEventListener('dblclick', () => openReader(doc));
  return tr;
}

function renderSelectMode() {
  for (const button of $('select-mode').querySelectorAll('button')) {
    const on = button.dataset.mode === ui.selectMode;
    button.setAttribute('aria-pressed', String(on));
    button.setAttribute('aria-checked', String(on));
  }
}

function renderSelectToggle() {
  const picked = shown.filter((d) => selected.has(d.id)).length;
  const all = shown.length > 0 && picked === shown.length;
  $('select-toggle-label').textContent = all ? 'Deselect all' : 'Select all';
  $('select-toggle').title = $('select-toggle-label').textContent;
  $('select-toggle-box').className = `check-box${all ? ' checked' : picked ? ' mixed' : ''}`;
  $('select-toggle').disabled = shown.length === 0;
  $('select-toggle').title = all ? `Deselect the ${plural(shown.length, 'note')} shown` : `Select the ${plural(shown.length, 'note')} shown (\u2318A)`;
}

let lastListKey = null; // what the list showed, to know when it changed (back to page 1)

/** Previous (-1) or Next (1) page of notes. */
function turnPage(step) {
  ui.listPage += step;
  renderResults();
  $('results').scrollTop = 0;
}

function renderResults() {
  renderSelectToggle();
  renderSelectMode();
  renderTagPanel();
  const { folders, label } = viewFolders();
  const mixed = subfolderMode() === 'mixed' && !searching();
  renderFolderStrip(mixed ? [] : folders, label);
  // A page at a time, if Notes per page says so. A different list starts on its first page.
  const size = ui.pageSize === 'all' ? Infinity : Number(ui.pageSize);
  const pages = Math.max(1, Math.ceil(shown.length / size));
  const listKey = JSON.stringify([ui.view, ui.search, ui.searchInView, [...ui.tags], ui.type, ui.modified, ui.favoritesOnly, ui.includeSubfolders, ui.sort, ui.groupBy, ui.subfolders, ui.pageSize]);
  if (listKey !== lastListKey) ui.listPage = 0;
  lastListKey = listKey;
  ui.listPage = Math.min(Math.max(0, ui.listPage), pages - 1);
  const onPage = pages > 1 ? shown.slice(ui.listPage * size, (ui.listPage + 1) * size) : shown;
  const items = mixed && ui.listPage === 0 ? folders.slice(0, 200) : [];
  const groups = groupDocs(onPage);
  // A group split over pages still says how many notes it has in all.
  const groupTotals = pages > 1 ? new Map(groupDocs(shown).map((g) => [g.key, g.docs.length])) : null;
  const grid = ui.layout === 'grid';
  const any = shown.length > 0 || items.length > 0;
  $('grid').hidden = !grid || !any;
  $('grid').dataset.size = ui.thumbSize;
  $('table-wrap').hidden = grid || !any;
  $('table-wrap').classList.toggle('compact', ui.layout === 'compact');
  const nodes = [];
  if (grid) {
    nodes.push(...items.map(folderCard));
    for (const group of groups) {
      if (group.label !== null) nodes.push(groupHead(group, 'div', groupTotals?.get(group.key)));
      nodes.push(...group.docs.map(card));
    }
    $('grid').replaceChildren(...nodes);
  } else {
    nodes.push(...items.map(folderRow));
    for (const group of groups) {
      if (group.label !== null) nodes.push(groupHead(group, 'tr', groupTotals?.get(group.key)));
      nodes.push(...group.docs.map(row));
    }
    $('rows').replaceChildren(...nodes);
  }
  $('pager').hidden = pages <= 1;
  if (pages > 1) {
    const first = ui.listPage * size + 1;
    $('pager-text').textContent = `Page ${ui.listPage + 1} of ${pages} · ${first}–${Math.min(shown.length, first + size - 1)} of ${plural(shown.length, 'note')}`;
    $('pager-prev').disabled = ui.listPage === 0;
    $('pager-next').disabled = ui.listPage === pages - 1;
  }
  const all = shown.length > 0 && shown.every((d) => selected.has(d.id));
  $('select-all').checked = all;
  $('select-all').indeterminate = !all && shown.some((d) => selected.has(d.id));

  $('empty').hidden = shown.length > 0;
  if (shown.length === 0) {
    const narrowed = filtersActive() || searching();
    $('empty-text').textContent = narrowed
      ? 'No notes match your search and filters.'
      : ui.view.kind === 'favorites'
        ? 'No favorites yet. Star notes on your tablet and they’ll show up here.'
        : ui.view.kind === 'tags'
        ? tagResult ? 'No tags in your .rmdoc backups. Tag notebooks or pages on the tablet, then download them.' : 'Reading your tags…'
        : ui.view.kind === 'folder' && (!$('subfolders').hidden || items.length)
          ? 'No notes directly in this folder.'
          : 'No notes here.';
    $('empty-action').hidden = !narrowed;
    $('empty-action').textContent = 'Clear search and filters';
    $('empty-action').onclick = clearFilters;
  }
}

function renderLibrary() {
  if (!library) {
    $('page-crumbs').hidden = true;
    $('page-title').textContent = 'Library';
    $('page-subtitle').textContent = libraryLoading ? 'Reading your notes from the tablet…' : '';
    $('type-chips').replaceChildren();
    $('subfolders').hidden = true;
    $('tag-panel').hidden = true;
    $('filter-tags').hidden = true;
    $('grid').hidden = true;
    $('table-wrap').hidden = true;
    $('empty').hidden = false;
    $('empty-text').textContent = libraryError ? `Couldn’t load your notes: ${libraryError}.` : 'Loading your notes…';
    $('empty-action').hidden = !libraryError;
    $('empty-action').textContent = 'Try again';
    $('empty-action').onclick = loadLibrary;
    return;
  }
  const scoped = scopedDocs();
  // In the order they appear, group by group, so Shift-click ranges follow the screen.
  shown = groupDocs(sortDocs(ui.type === 'any' ? scoped : scoped.filter((d) => d.fileType === ui.type))).flatMap((g) => g.docs);
  renderHead(scoped);
  renderResults();
}

// ---------------------------------------------------------------------------
// Rendering: connect page

const IS_MAC = navigator.userAgent.includes('Mac');

/** Turns a connection error code into a sentence, with the likely fix. */
function describeProblem(code) {
  const map = {
    EHOSTUNREACH: IS_MAC
      ? 'no route to the tablet (EHOSTUNREACH). If a browser on this Mac can open the address, macOS is blocking this app: allow it in System Settings → Privacy & Security → Local Network.'
      : 'no route to the tablet (EHOSTUNREACH). Check the cable.',
    ENETUNREACH: 'no network route to the tablet (ENETUNREACH). Check the cable.',
    ECONNREFUSED: 'the tablet refused the connection (ECONNREFUSED). Is the USB web interface on?',
    ETIMEDOUT: 'no answer within 2 seconds (ETIMEDOUT).',
    EPERM: IS_MAC
      ? 'the system refused the connection (EPERM). Allow this app in System Settings → Privacy & Security → Local Network.'
      : 'the system refused the connection (EPERM).',
    EACCES: 'the system refused the connection (EACCES).',
  };
  return map[code] ?? code;
}

function renderConnect() {
  const { status, tabletAddress } = current;
  const busy = status === 'busy';
  $('connect-title').textContent = busy ? 'Your tablet isn’t responding' : 'Connect your tablet';
  $('connect-reason').textContent = busy
    ? 'It’s connected, but its web interface doesn’t answer. It may be asleep, or still exporting a PDF from an interrupted download. Wake it up and wait a moment. If it stays like this, turn Settings → Storage → USB web interface off and on again, or replug the cable.'
    : status === 'checking'
      ? 'Looking for your tablet…'
      : 'ArEm reads your notes through the tablet’s USB web interface.';
  $('connect-steps').hidden = busy;
  $('connect-searching').textContent = `Checking ${hostOf(tabletAddress)} every few seconds`;
  $('connect-problem').hidden = !current.problem;
  $('connect-problem').textContent = current.problem ? `Last check: ${describeProblem(current.problem)}` : '';
}

// ---------------------------------------------------------------------------
// Settings page

let settingsAddressShown = null; // the saved address last put in the field

function setAddressStatus(text, kind = '') {
  $('address-status').className = `form-status ${kind}`;
  $('address-status').textContent = text;
}

// Settings tabs: each card says which tab it's on (data-tab); the others are hidden.
// Appearance has sub-tabs too (data-subtab on its cards).
const SETTINGS_TABS = ['tablet', 'downloads', 'privacy', 'appearance'];
const SETTINGS_SUBTABS = { appearance: ['general', 'themes'] };

function renderSettingsTabs() {
  if (ui.settingsTab === 'library') [ui.settingsTab, ui.settingsSubtab] = ['appearance', 'general']; // where the notes list went
  if (!SETTINGS_TABS.includes(ui.settingsTab)) ui.settingsTab = 'tablet';
  const subtabs = SETTINGS_SUBTABS[ui.settingsTab] ?? [];
  if (subtabs.length && !subtabs.includes(ui.settingsSubtab)) ui.settingsSubtab = subtabs[0];
  for (const tab of $('settings-tabs').querySelectorAll('[role="tab"]')) {
    const on = tab.dataset.tab === ui.settingsTab;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
  }
  $('settings-subtabs').hidden = !subtabs.length;
  for (const tab of $('settings-subtabs').querySelectorAll('[role="tab"]')) {
    const on = tab.dataset.subtab === ui.settingsSubtab;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
  }
  for (const card of $('settings-body').querySelectorAll('.settings-card')) {
    card.hidden = card.dataset.tab !== ui.settingsTab || (card.dataset.subtab !== undefined && card.dataset.subtab !== ui.settingsSubtab);
  }
  const page = subtabs.length ? `${ui.settingsTab}-${ui.settingsSubtab}` : ui.settingsTab;
  for (const column of $('settings-body').querySelectorAll('.settings-column')) column.hidden = column.dataset.page !== page;
  $('settings-body').setAttribute('aria-labelledby', subtabs.length ? `settings-subtab-${ui.settingsSubtab}` : `settings-tab-${ui.settingsTab}`);
}

/** Opens Settings, on `tab` (and its `subtab`) if given; otherwise where it was last. */
function openSettings(tab, subtab) {
  closeReader();
  if (tab === 'library') [tab, subtab] = ['appearance', 'general'];
  if ((tab && tab !== ui.settingsTab) || (subtab && subtab !== ui.settingsSubtab)) {
    if (tab) ui.settingsTab = tab;
    if (subtab) ui.settingsSubtab = subtab;
    prefs.set('settingsTab', ui.settingsTab);
    prefs.set('settingsSubtab', ui.settingsSubtab);
    $('settings-body').scrollTop = 0;
  }
  ui.page = 'settings';
  render();
}

$('settings-tabs').addEventListener('click', (event) => {
  const tab = event.target.closest('[role="tab"]');
  if (tab) openSettings(tab.dataset.tab);
});
$('settings-subtabs').addEventListener('click', (event) => {
  const tab = event.target.closest('[role="tab"]');
  if (tab) openSettings(ui.settingsTab, tab.dataset.subtab);
});
$('settings-subtabs').addEventListener('keydown', (event) => {
  const list = SETTINGS_SUBTABS[ui.settingsTab] ?? [];
  const at = list.indexOf(ui.settingsSubtab);
  const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: list.length - 1 }[event.key];
  if (next === undefined || !list.length) return;
  event.preventDefault();
  openSettings(ui.settingsTab, list[(next + list.length) % list.length]);
  $(`settings-subtab-${ui.settingsSubtab}`).focus();
});
// Arrow keys (and Home / End) move between the tabs, as in a tab list.
$('settings-tabs').addEventListener('keydown', (event) => {
  const at = SETTINGS_TABS.indexOf(ui.settingsTab);
  const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: SETTINGS_TABS.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  openSettings(SETTINGS_TABS[(next + SETTINGS_TABS.length) % SETTINGS_TABS.length]);
  $(`settings-tab-${ui.settingsTab}`).focus();
});

function renderSettings() {
  renderSettingsTabs();
  for (const group of $('settings-body').querySelectorAll('[data-view-default]')) renderChoices(group, viewDefaults[group.dataset.viewDefault]);
  for (const group of $('sidebar-settings').querySelectorAll('[data-sidebar-setting]')) renderChoices(group, ui[group.dataset.sidebarSetting]);
  renderZoomDefault();
  $('side-panel').checked = ui.panelOpen;
  $('side-panel-note').textContent = `${tagsOn ? 'Tags, related notes and details' : 'Details'}, on the right. Also a button in the note's toolbar.`;
  renderChoices($('pages-view'), ui.openInGrid ? 'grid' : ui.railOpen ? 'sidebar' : 'hidden');
  renderTagSettings();
  $('tree-lines').checked = ui.treeLines;
  $('tree-lines').disabled = ui.folderNav !== 'tree';
  $('tree-lines-row').classList.toggle('disabled', ui.folderNav !== 'tree');
  $('tree-lines-note').textContent =
    ui.folderNav === 'tree' ? 'Lines down from open folders, to follow the levels.' : 'For the tree: the explorer shows one level at a time.';
  const state = current;
  if (settingsAddressShown !== state.tabletAddress) {
    $('address').value = state.tabletAddress;
    settingsAddressShown = state.tabletAddress;
  }
  const info = STATUS[state.status] ?? STATUS.checking;
  $('settings-dot').className = `status-dot ${info.dot}`;
  $('settings-status-text').textContent = info.label;
  $('default-address').textContent = state.defaultAddress;
  $('destination').textContent = state.destinationDisplay;
  $('destination').title = state.destination;
  $('skip-unchanged').checked = state.skipUnchanged;
  $('rmdoc-backups').checked = state.rmdocBackups;
  $('backups-folder-row').hidden = !state.rmdocBackups;
  $('backups-folder-change').hidden = state.backupsFolder.choice !== 'custom';
  const beside = state.backupsFolder.choice === 'beside';
  $('backups-folder-path').textContent = beside ? 'In the same folders as the notes.' : state.backupsFolder.display;
  $('backups-folder-path').classList.toggle('path', !beside);
  $('backups-folder-path').title = state.backupsFolder.path;
  $('keep-versions').checked = state.keepVersions;
  $('auto-download').checked = state.autoDownload;
  $('remember-window').checked = state.rememberWindow;
  renderAutoSync();

  // Changing the address or folder mid-download would split one run across two targets.
  // (A sync steps aside for these.)
  const busy = Boolean(state.job) && state.job.kind !== 'sync';
  const atDefault = state.isDefaultAddress && $('address').value.trim() === state.defaultAddress;
  $('save').disabled = busy;
  $('choose-destination').disabled = busy;
  for (const id of ['skip-unchanged', 'rmdoc-backups', 'backups-folder-change', 'keep-versions', 'auto-download', 'auto-sync', 'auto-sync-minutes']) $(id).disabled = busy;
  renderChoices($('backups-folder'), state.backupsFolder.choice, busy);
  $('reset').disabled = busy || atDefault;
  $('save-log').disabled = !canDownload();
  $('save-log').title = canDownload() ? 'Save the tablet log to a file' : 'Needs the tablet connected, and no download running';
  renderTablets();
  $('busy-note').textContent = busy ? 'A download is running: changes are paused until it finishes.' : '';
  $('busy-note').hidden = !busy;
  renderVaultSettings();
  renderLockSettings();
  renderAppearance();
}

/** Appearance → General → Tags: the switch, and where the tags come from. */
function renderTagSettings() {
  $('show-tags').checked = tagsOn;
  const backupsOn = current.rmdocBackups;
  $('tags-status').hidden = !tagsOn;
  const found = tagNames.size ? `${plural(tagNames.size, 'tag')} on ${plural(tagged.size, 'note')}.` : '';
  let text;
  if (!backupsOn) text = found ? `${found} New ones need .rmdoc backups, which are off.` : 'They come with .rmdoc backups, which are off.';
  else if (found) text = `${found} New ones show up after the next download.`;
  else if (tagResult?.backups) text = `None in your ${plural(tagResult.backups, '.rmdoc backup')} yet. Tag something on the tablet, then download it.`;
  else text = 'They show up after your next download, with the .rmdoc backups.';
  $('tags-status-text').textContent = text;
  $('tags-backups').hidden = backupsOn;
  $('tags-backups').disabled = Boolean(current.job) && current.job.kind !== 'sync';
}

/** Appearance → General → Reading: the zoom notes open at. */
function renderZoomDefault() {
  const fixed = typeof zoomDefault === 'number';
  renderChoices($('zoom-default'), fixed ? 'size' : zoomDefault);
  $('zoom-size-row').hidden = !fixed;
  if (!fixed) return;
  const select = $('zoom-size');
  // A size from the reader's Make Default (after a pinch, say) may not be on the list.
  const sizes = [...new Set([0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, zoomDefault])].sort((a, b) => a - b);
  select.replaceChildren(...sizes.map((z) => el('option', { text: zoomLabel(z), attrs: { value: String(z) } })));
  select.value = String(zoomDefault);
}

/** Saved tablets: the one in use is marked; the others can be switched to. */
function renderTablets() {
  const { tablets, tabletAddress, job } = current;
  $('tablet-list').hidden = tablets.length === 0;
  $('tablet-empty').hidden = tablets.length > 0;
  $('tablet-list').replaceChildren(
    ...tablets.map((tablet) => {
      const inUse = tablet.address === tabletAddress;
      const use = inUse ? el('span', { className: 'status-pill', text: 'In use' }) : el('button', { text: 'Use', attrs: { type: 'button' } });
      if (!inUse) use.disabled = Boolean(job);
      if (!inUse) use.addEventListener('click', async () => {
        const result = await api.useTablet(tablet.address);
        if (result?.error) return setTabletStatus(result.error, 'error');
        settingsAddressShown = null;
        setTabletStatus(`Using ${tablet.name}.`, 'ok');
      });
      const remove = el('button', { className: 'link', text: 'Remove', attrs: { type: 'button' } });
      remove.addEventListener('click', () => api.removeTablet(tablet.address));
      return el('li', { className: inUse ? 'in-use' : '' }, [
        el('span', { className: 'tablet-text' }, [el('strong', { text: tablet.name }), el('code', { text: tablet.address })]),
        use,
        remove,
      ]);
    })
  );
  const saved = tablets.find((t) => t.address === tabletAddress);
  $('tablet-name').placeholder = saved ? `Rename “${saved.name}”` : 'Name for the tablet address, e.g. Paper Pro';
}

function setTabletStatus(text, kind = '') {
  $('tablet-status').className = `form-status ${kind}`;
  $('tablet-status').textContent = text;
}

// ---------------------------------------------------------------------------
// Appearance (in Settings): the mode, and every theme by group, each in light and dark.

/** The --t-* colours a miniature or a card is drawn with. */
function paletteVars(node, p) {
  for (const [name, value] of Object.entries({
    '--t-bg': p.background,
    '--t-surface': p.surface,
    '--t-alt': p.surfaceAlt,
    '--t-fg': p.foreground,
    '--t-muted': p.muted,
    '--t-border': p.border,
    '--t-primary': p.primary,
    '--t-on-primary': p.onPrimary,
    '--t-sidebar': p.sidebar,
  })) {
    node.style.setProperty(name, value);
  }
}

/** A miniature of the app in one palette: sidebar, title, three notes and a button. */
function themeMiniature(p, label, inUse) {
  const mini = el('span', { className: `theme-mini${inUse ? ' in-use' : ''}`, attrs: { 'aria-hidden': 'true' } }, [
    el('span', { className: 'tm-sidebar' }, [el('i', { className: 'tm-accent' }), el('i'), el('i'), el('i')]),
    el('span', { className: 'tm-main' }, [
      el('i', { className: 'tm-title' }),
      el('span', { className: 'tm-notes' }, [el('i'), el('i'), el('i')]),
      el('span', { className: 'tm-foot' }, [el('span', { className: 'tm-caption', text: label }), el('i', { className: 'tm-button' })]),
    ]),
  ]);
  paletteVars(mini, p);
  return mini;
}

let themesShown = ''; // what the theme cards were last drawn for, so state updates don't redraw them

function renderAppearance() {
  if (!themes || !current) return;
  const { mode, theme: selectedId } = current.appearance;
  for (const button of document.querySelectorAll('.mode-group button')) {
    const on = button.dataset.mode === mode;
    button.setAttribute('aria-pressed', String(on));
    button.setAttribute('aria-checked', String(on));
  }
  for (const button of $('dark-pages-group').querySelectorAll('button')) {
    const on = button.dataset.darkPages === current.appearance.darkPages;
    button.setAttribute('aria-pressed', String(on));
    button.setAttribute('aria-checked', String(on));
  }
  const dark = darkQuery.matches;
  const key = `${mode}|${selectedId}|${dark}|${themes.length}`;
  if (key === themesShown) return;
  themesShown = key;
  const hadFocus = $('theme-groups').contains(document.activeElement);
  const modeText = mode === 'system' ? `your computer is in ${dark ? 'dark' : 'light'} mode` : `the app is set to ${mode}`;
  $('appearance-subtitle').textContent = `${themes.length} colour themes. Each card shows a theme in light and dark; you see the ${dark ? 'dark' : 'light'} one, as ${modeText}.`;
  const groups = [...themeGroups];
  for (const t of themes) if (!groups.some((g) => g.id === t.group)) groups.push({ id: t.group, name: 'More', description: '' });
  $('theme-groups').replaceChildren(
      ...groups.map((group) =>
        el('section', { className: 'theme-group' }, [
          el('div', { className: 'theme-group-head' }, [el('h3', { text: group.name }), el('p', { className: 'muted', text: group.description })]),
          el('div', { className: 'theme-grid' },
            themes.filter((t) => t.group === group.id).map((t) => {
              const selected = t.id === selectedId;
              const card = el('button', {
                className: `theme-card${selected ? ' selected' : ''}`,
                attrs: { type: 'button', role: 'radio', 'aria-checked': String(selected), tabindex: selected ? '0' : '-1', 'data-theme': t.id, title: t.description },
              });
              paletteVars(card, dark ? t.dark : t.light);
              const name = el('strong', { text: t.name });
              if (t.monospace) name.classList.add('mono');
              card.append(
                el('span', { className: 'theme-minis' }, [themeMiniature(t.light, 'Light', !dark), themeMiniature(t.dark, 'Dark', dark)]),
                el('span', { className: 'theme-label' }, [name, el('span', { text: t.description })])
              );
              if (selected) card.append(el('span', { className: 'theme-check', text: '✓', attrs: { 'aria-hidden': 'true' } }));
              card.addEventListener('click', () => api.setAppearance({ theme: t.id }));
              return card;
            })
          ),
        ])
      )
  );
  if (hadFocus) $('theme-groups').querySelector('.theme-card.selected')?.focus();
}

// The theme cards are one radio group: arrow keys move to the next or previous theme and pick it.
$('theme-groups').addEventListener('keydown', (event) => {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
  if (!step || !event.target.classList?.contains('theme-card')) return;
  event.preventDefault();
  const cards = [...$('theme-groups').querySelectorAll('.theme-card')];
  const next = cards[(cards.indexOf(event.target) + step + cards.length) % cards.length];
  next.focus();
  api.setAppearance({ theme: next.dataset.theme });
});

for (const button of document.querySelectorAll('.mode-group button')) {
  button.addEventListener('click', () => api.setAppearance({ mode: button.dataset.mode }));
}
for (const button of $('dark-pages-group').querySelectorAll('button')) {
  button.addEventListener('click', () => api.setAppearance({ darkPages: button.dataset.darkPages }));
}

$('address').addEventListener('input', () => {
  setAddressStatus('');
  renderSettings();
});
$('test').addEventListener('click', async () => {
  $('test').disabled = true;
  setAddressStatus('Testing…');
  try {
    const result = await api.testAddress($('address').value);
    if (result.error) setAddressStatus(result.error, 'error');
    else if (result.found) setAddressStatus(`Found a reMarkable at ${result.address}.`, 'ok');
    else if (result.status === 'ok') setAddressStatus(`${result.address} responds, but not like a reMarkable: ${result.detail}`, 'warn');
    else if (result.status === 'busy') setAddressStatus(`Something is at ${result.address} but not responding (a sleeping or busy tablet does this).`, 'warn');
    else setAddressStatus(`Nothing responded at ${result.address}: ${describeProblem(result.problem ?? 'no answer')}`, 'warn');
  } finally {
    $('test').disabled = false;
  }
});
$('address-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const result = await api.saveAddress($('address').value);
  if (result.error) return setAddressStatus(result.error, 'error');
  settingsAddressShown = null; // show the normalised form
  setAddressStatus(`Saved. Using ${result.state.tabletAddress}.`, 'ok');
});
$('reset').addEventListener('click', async () => {
  const result = await api.resetAddress();
  if (result.error) return setAddressStatus(result.error, 'error');
  settingsAddressShown = null;
  setAddressStatus(`Reset to ${result.state.tabletAddress}.`, 'ok');
});
$('choose-destination').addEventListener('click', () => api.chooseDestination());
$('open-destination').addEventListener('click', () => api.openDestination());
$('skip-unchanged').addEventListener('change', () => api.setSkipUnchanged($('skip-unchanged').checked));
for (const [id, flag] of [
  ['rmdoc-backups', 'rmdocBackups'],
  ['keep-versions', 'keepVersions'],
  ['auto-download', 'autoDownload'],
  ['auto-sync', 'autoSync'],
  ['remember-window', 'rememberWindow'],
]) {
  $(id).addEventListener('change', () => api.setFlag(flag, $(id).checked));
}
/** 'beside', 'subfolder' or 'choose' (asks for a folder). Backups already saved move along. */
async function changeBackupsFolder(choice) {
  setFormStatus('backups-folder-status', '');
  const result = await api.setBackupsFolder(choice);
  if (result?.error) setFormStatus('backups-folder-status', result.error, 'error');
  renderSettings(); // cancelled or refused: what's in use stays marked
}
$('backups-folder').addEventListener('click', (event) => {
  const choice = event.target.closest('button[data-value]')?.dataset.value;
  if (choice) changeBackupsFolder(choice === 'custom' ? 'choose' : choice);
});
$('backups-folder-change').addEventListener('click', () => changeBackupsFolder('choose'));
$('tablet-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = $('tablet-name').value.trim();
  const result = await api.saveTablet(name, $('address').value);
  if (result?.error) return setTabletStatus(result.error, 'error');
  $('tablet-name').value = '';
  setTabletStatus(`Saved “${name}”.`, 'ok');
});
$('save-log').addEventListener('click', async () => {
  $('save-log').disabled = true;
  setLogStatus('Getting the log from the tablet…');
  try {
    const result = await api.saveTabletLog();
    if (result?.error) setLogStatus(`Couldn’t save the log: ${result.error}`, 'error');
    else if (result?.saved) setLogStatus(`Saved the tablet log to ${result.saved}.`, 'ok');
    else setLogStatus('');
  } finally {
    renderSettings();
  }
});

function setLogStatus(text, kind = '') {
  $('log-status').className = `form-status ${kind}`;
  $('log-status').textContent = text;
}

// ---------------------------------------------------------------------------
// Keep in sync, encryption and app lock (Settings), and the lock and password screens

const MOD = navigator.userAgent.includes('Mac') ? '⌘' : 'Ctrl+';
for (const node of document.querySelectorAll('.mod-key')) node.textContent = MOD;

function minutesLabel(minutes) {
  return minutes === 60 ? '1 hour' : plural(minutes, 'minute');
}

function renderAutoSync() {
  const select = $('auto-sync-minutes');
  if (select.options.length !== current.syncMinutesChoices.length) {
    select.replaceChildren(...current.syncMinutesChoices.map((m) => el('option', { text: minutesLabel(m), attrs: { value: String(m) } })));
  }
  select.value = String(current.autoSyncMinutes);
  $('auto-sync').checked = current.autoSync;
  $('auto-sync-options').hidden = !current.autoSync;
  const last = current.lastSyncAt;
  const ago = last ? Math.round((Date.now() - last) / 60000) : null;
  $('auto-sync-last').textContent =
    ago === null ? 'Not checked yet.' : ago < 1 ? 'Last checked just now.' : `Last checked ${relative.format(-ago, 'minute')}.`;
}
$('auto-sync-minutes').addEventListener('change', () => api.setSyncMinutes(Number($('auto-sync-minutes').value)));

function setFormStatus(id, text, kind = '') {
  $(id).className = `form-status ${kind}`;
  $(id).textContent = text;
}

function renderVaultSettings() {
  const v = current.vault;
  const job = current.job;
  const converting = job && (job.kind === 'encrypt' || job.kind === 'decrypt');
  const busy = jobRunning();
  let label;
  let dot = '';
  let detail;
  if (v.error) {
    [label, dot, detail] = ['Unreadable', 'warn', `The encryption settings in the save-to folder can’t be read: ${v.error}.`];
  } else if (!v.enabled) {
    [label, detail] = ['Off', `Notes in ${current.destinationDisplay} are saved as normal PDFs.`];
  } else if (converting) {
    const what = job.kind === 'encrypt' ? 'Encrypting' : 'Decrypting';
    [label, dot, detail] = [what, 'ok', job.total ? `${what} ${job.current} of ${job.total}…` : `${what}…`];
  } else if (!v.unlocked) {
    [label, dot, detail] = ['Locked', 'warn', 'Enter the password to read and save notes.'];
  } else if (v.status !== 'ready') {
    [label, dot, detail] = ['Unfinished', 'warn', `${v.status === 'encrypting' ? 'Encrypting' : 'Decrypting'} the folder didn’t finish. Close any app using its files, then try again.`];
  } else {
    label = 'On';
    dot = 'ok';
    detail =
      v.names === 'hidden'
        ? `Notes in ${current.destinationDisplay} are encrypted, and so are their names: the folder only holds files with meaningless names. Browse them here.`
        : `Notes in ${current.destinationDisplay} are encrypted (.arem files); folder and note names stay readable.`;
    detail += ' Thumbnails and search text are encrypted too.';
  }
  $('vault-dot').className = `status-dot ${dot}`;
  $('vault-status-text').textContent = label;
  $('vault-detail').textContent = detail;
  $('vault-actions-off').hidden = v.enabled;
  $('vault-actions-on').hidden = !v.enabled || converting;
  $('vault-enable').disabled = busy;
  $('vault-change-row').hidden = Boolean(v.error);
  $('vault-retry-row').hidden = !(v.error || (v.unlocked && v.status !== 'ready'));
  $('vault-disable-row').hidden = Boolean(v.error) || v.status === 'decrypting';
  for (const id of ['vault-change', 'vault-retry', 'vault-disable']) $(id).disabled = busy;
  $('vault-remember-row').hidden = !v.enabled || !v.unlocked || !v.canRemember;
  $('vault-remember').checked = v.remembered;
  // "Encrypting…" / "Decrypting…" notes go once it's done (the result strip says how it went).
  if (!converting && $('vault-form-status').dataset.progress) {
    delete $('vault-form-status').dataset.progress;
    setFormStatus('vault-form-status', '');
  }
}

function renderLockSettings() {
  const lock = current.lock;
  $('lock-enabled').checked = lock.enabled;
  $('lock-dot').className = `status-dot ${lock.enabled ? 'ok' : ''}`;
  $('lock-status-text').textContent = lock.enabled ? 'On' : 'Off';
  $('lock-options').hidden = !lock.enabled;
  $('lock-touchid-row').hidden = !lock.touchIdAvailable;
  $('lock-touchid').checked = lock.touchId;
  $('lock-idle').value = String(lock.idleMinutes);
  $('lock-sleep').checked = lock.onSleep;
}

// A small form in #dialog. fields: [{ id, type: 'password' | 'text' | 'textarea' | 'choice' | 'check',
// label, hint, options: [{ value, label, hint }], value, disabled, autocomplete, required }]. onSubmit(values) resolves
// to an error message to show (the dialog stays open), or nothing to close it.
let dialogDone = null;

function openDialog({ title, intro, fields, confirm, onSubmit }) {
  closeDialog();
  $('dialog-title').textContent = title;
  $('dialog-ok').textContent = confirm;
  $('dialog-ok').disabled = false;
  $('dialog-cancel').disabled = false;
  setFormStatus('dialog-error', '', 'error');
  const body = $('dialog-body');
  body.replaceChildren();
  for (const text of [].concat(intro ?? [])) body.append(el('p', { className: 'muted', text }));
  for (const field of fields) {
    if (field.type === 'password' || field.type === 'text' || field.type === 'textarea') {
      const input =
        field.type === 'textarea'
          ? el('textarea', { attrs: { id: `f-${field.id}`, rows: '5' } })
          : el('input', { attrs: { type: field.type, id: `f-${field.id}`, autocomplete: field.autocomplete ?? 'off', spellcheck: 'false' } });
      if (field.value !== undefined) input.value = field.value;
      const label = el('label', { className: 'field' }, [el('span', { text: field.label }), input]);
      if (field.hint) label.append(el('span', { className: 'muted hint', text: field.hint }));
      body.append(label);
    } else if (field.type === 'choice') {
      const group = el('div', { className: 'field', attrs: { role: 'radiogroup', 'aria-label': field.label } }, [el('span', { text: field.label })]);
      for (const option of field.options) {
        const radio = el('input', { attrs: { type: 'radio', name: `f-${field.id}`, value: option.value } });
        radio.checked = option.value === field.value;
        group.append(el('label', { className: 'choice' }, [radio, el('span', {}, [el('strong', { text: option.label }), el('span', { className: 'muted hint', text: option.hint })])]));
      }
      body.append(group);
    } else if (field.type === 'check') {
      const box = el('input', { attrs: { type: 'checkbox', id: `f-${field.id}` } });
      box.checked = Boolean(field.value);
      box.disabled = Boolean(field.disabled);
      body.append(el('label', { className: `check-row${field.disabled ? ' disabled' : ''}` }, [box, el('span', { text: field.label })]));
    }
  }
  const values = () =>
    Object.fromEntries(
      fields.map((f) => [
        f.id,
        f.type === 'choice' ? body.querySelector(`input[name="f-${f.id}"]:checked`)?.value ?? null : f.type === 'check' ? $(`f-${f.id}`).checked : $(`f-${f.id}`).value,
      ])
    );
  $('dialog').hidden = false;
  const first = body.querySelector('input:not([type="radio"]):not(:disabled), textarea');
  first?.focus();
  if (first?.type === 'text') first.select();
  return new Promise((resolve) => {
    dialogDone = async (submitted) => {
      if (!submitted) return finish(false);
      $('dialog-ok').disabled = true;
      $('dialog-cancel').disabled = true;
      setFormStatus('dialog-error', '', 'error');
      const previous = $('dialog-ok').textContent;
      $('dialog-ok').textContent = 'Working…';
      try {
        const error = await onSubmit(values());
        if (error) return setFormStatus('dialog-error', error, 'error');
        finish(true);
      } finally {
        $('dialog-ok').textContent = previous;
        $('dialog-ok').disabled = false;
        $('dialog-cancel').disabled = false;
      }
    };
    function finish(ok) {
      dialogDone = null;
      $('dialog').hidden = true;
      for (const input of body.querySelectorAll('input[type="password"]')) input.value = '';
      resolve(ok);
    }
  });
}

function closeDialog() {
  dialogDone?.(false);
}

$('dialog-form').addEventListener('submit', (event) => {
  event.preventDefault();
  dialogDone?.(true);
});
$('dialog-cancel').addEventListener('click', () => dialogDone?.(false));

/** Checks a new password (or passcode) and its repeat; returns the problem, if any. */
function newSecretProblem(secret, repeat, min, word) {
  if ([...(secret ?? '')].length < min) return `Use at least ${min} characters for the ${word}.`;
  if (secret !== repeat) return `The two ${word}s are different.`;
  return null;
}

// ---- Encryption

$('vault-enable').addEventListener('click', async () => {
  const v = current.vault;
  const done = await openDialog({
    title: 'Encrypt the notes folder',
    intro: [
      `Every note ArEm has saved in ${current.destinationDisplay} is encrypted now, and every download after it. Files of your own in the folder are left as they are, and nothing changes on the tablet.`,
      'The password is the only key. If you forget it, these notes can’t be recovered.',
    ],
    confirm: 'Encrypt',
    fields: [
      { id: 'password', type: 'password', label: 'Password', autocomplete: 'new-password', hint: `At least ${v.minPassword} characters. A long passphrase is best.` },
      { id: 'repeat', type: 'password', label: 'Password again', autocomplete: 'new-password' },
      {
        id: 'names',
        type: 'choice',
        label: 'Names',
        value: 'hidden',
        options: [
          { value: 'hidden', label: 'Hide names too', hint: 'The folder only holds files with meaningless names: nobody can see what your notes are called. Browse them in ArEm.' },
          { value: 'visible', label: 'Keep names readable', hint: 'Folders and file names stay (e.g. Work/Sketches.pdf.arem), so you can find a note by hand. Anyone who can see the folder sees the titles.' },
        ],
      },
      ...(v.canRemember ? [{ id: 'remember', type: 'check', label: 'Remember the password on this computer (system keychain)', value: false }] : []),
      { id: 'understood', type: 'check', label: 'I understand that if I forget this password, my notes in this folder can’t be recovered.' },
    ],
    onSubmit: async ({ password, repeat, names, remember, understood }) => {
      const problem = newSecretProblem(password, repeat, v.minPassword, 'password');
      if (problem) return problem;
      if (!understood) return 'Tick the box to confirm you understand there’s no recovery.';
      const result = await api.vaultEnable(password, names, remember === true);
      return result?.error;
    },
  });
  if (done) {
    setFormStatus('vault-form-status', 'Encrypting the notes folder. You can keep using the app.', 'ok');
    $('vault-form-status').dataset.progress = '1';
  }
});

$('vault-change').addEventListener('click', async () => {
  const v = current.vault;
  const done = await openDialog({
    title: 'Change the encryption password',
    intro: 'The notes aren’t re-encrypted: only the key that opens them is locked with the new password. Other computers will need the new password too.',
    confirm: 'Change Password',
    fields: [
      { id: 'current', type: 'password', label: 'Current password', autocomplete: 'current-password' },
      { id: 'password', type: 'password', label: 'New password', autocomplete: 'new-password', hint: `At least ${v.minPassword} characters.` },
      { id: 'repeat', type: 'password', label: 'New password again', autocomplete: 'new-password' },
    ],
    onSubmit: async ({ current: old, password, repeat }) => {
      const problem = newSecretProblem(password, repeat, v.minPassword, 'password');
      if (problem) return problem;
      return (await api.vaultChangePassword(old, password))?.error;
    },
  });
  if (done) setFormStatus('vault-form-status', 'Password changed.', 'ok');
});

$('vault-disable').addEventListener('click', async () => {
  const done = await openDialog({
    title: 'Turn off encryption',
    intro: `The notes in ${current.destinationDisplay} are decrypted back into normal PDFs, readable by any app (and by anyone who can see the folder).`,
    confirm: 'Decrypt',
    fields: [{ id: 'password', type: 'password', label: 'Password', autocomplete: 'current-password' }],
    onSubmit: async ({ password }) => (await api.vaultDisable(password))?.error,
  });
  if (done) {
    setFormStatus('vault-form-status', 'Decrypting the notes folder.', 'ok');
    $('vault-form-status').dataset.progress = '1';
  }
});

$('vault-retry').addEventListener('click', async () => {
  const result = await api.vaultRetry();
  setFormStatus('vault-form-status', result?.error ?? '', result?.error ? 'error' : '');
});

$('vault-remember').addEventListener('change', async () => {
  const result = await api.vaultRemember($('vault-remember').checked);
  setFormStatus('vault-form-status', result?.error ?? '', result?.error ? 'error' : '');
});

// The password screen for an encrypted folder.
let vaultScreenShown = false;

function renderVaultScreen() {
  const v = current.vault;
  const show = !current.locked && v.enabled && !v.unlocked;
  $('vault-screen').hidden = !show;
  if (!show) {
    vaultScreenShown = false;
    return;
  }
  $('vault-screen-text').textContent = v.error
    ? `Its encryption settings can’t be read: ${v.error}. Choose another folder, or put the folder’s .arem-vault.json back.`
    : `Enter the password for ${current.destinationDisplay} to read and save notes.`;
  $('vault-password').hidden = Boolean(v.error);
  $('vault-unlock').hidden = Boolean(v.error);
  $('vault-screen-remember-row').hidden = Boolean(v.error) || !v.canRemember;
  if (!vaultScreenShown) {
    vaultScreenShown = true;
    $('vault-password').value = '';
    setFormStatus('vault-error', '', 'error');
    $('vault-password').focus();
  }
}

$('vault-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const password = $('vault-password').value;
  if (!password) return $('vault-password').focus();
  $('vault-unlock').disabled = true;
  setFormStatus('vault-error', 'Checking…', '');
  try {
    const result = await api.vaultUnlock(password, $('vault-screen-remember').checked);
    if (result?.error) {
      setFormStatus('vault-error', result.error, 'error');
      $('vault-password').select();
    } else {
      $('vault-password').value = '';
      setFormStatus('vault-error', '', 'error');
    }
  } finally {
    $('vault-unlock').disabled = false;
  }
});
$('vault-other-folder').addEventListener('click', async () => {
  const result = await api.chooseDestination();
  if (result?.error) setFormStatus('vault-error', result.error, 'error');
});

// ---- App lock

$('lock-enabled').addEventListener('change', async () => {
  const turningOn = $('lock-enabled').checked;
  $('lock-enabled').checked = current.lock.enabled; // until it's done
  const min = current.lock.minPasscode;
  const done = turningOn
    ? await openDialog({
        title: 'Lock with a passcode',
        intro: `The app will ask for it when it starts, after it’s been left idle, and when you lock it (${MOD}L).`,
        confirm: 'Turn On',
        fields: [
          { id: 'passcode', type: 'password', label: 'Passcode', autocomplete: 'new-password', hint: `At least ${min} characters.` },
          { id: 'repeat', type: 'password', label: 'Passcode again', autocomplete: 'new-password' },
        ],
        onSubmit: async ({ passcode, repeat }) => newSecretProblem(passcode, repeat, min, 'passcode') ?? (await api.lockSet(passcode))?.error,
      })
    : await openDialog({
        title: 'Turn off the app lock',
        confirm: 'Turn Off',
        fields: [{ id: 'passcode', type: 'password', label: 'Passcode', autocomplete: 'current-password' }],
        onSubmit: async ({ passcode }) => (await api.lockDisable(passcode))?.error,
      });
  if (done) setFormStatus('lock-form-status', turningOn ? `The app lock is on. ${MOD}L locks it now.` : 'The app lock is off.', 'ok');
});

$('lock-change').addEventListener('click', async () => {
  const min = current.lock.minPasscode;
  const done = await openDialog({
    title: 'Change the passcode',
    confirm: 'Change Passcode',
    fields: [
      { id: 'current', type: 'password', label: 'Current passcode', autocomplete: 'current-password' },
      { id: 'passcode', type: 'password', label: 'New passcode', autocomplete: 'new-password', hint: `At least ${min} characters.` },
      { id: 'repeat', type: 'password', label: 'New passcode again', autocomplete: 'new-password' },
    ],
    onSubmit: async ({ current: old, passcode, repeat }) => newSecretProblem(passcode, repeat, min, 'passcode') ?? (await api.lockSet(passcode, old))?.error,
  });
  if (done) setFormStatus('lock-form-status', 'Passcode changed.', 'ok');
});

$('lock-touchid').addEventListener('change', async () => {
  const result = await api.lockSettings({ touchId: $('lock-touchid').checked });
  if (result?.cancelled) $('lock-touchid').checked = current.lock.touchId;
  if (result?.error) setFormStatus('lock-form-status', result.error, 'error');
});
$('lock-idle').addEventListener('change', () => api.lockSettings({ idleMinutes: Number($('lock-idle').value) }));
$('lock-sleep').addEventListener('change', () => api.lockSettings({ onSleep: $('lock-sleep').checked }));
$('lock-now').addEventListener('click', () => api.lockNow());
$('nav-lock').addEventListener('click', () => api.lockNow());

// The lock screen. Touch ID is offered once each time it locks, when the window has focus.
let lockShown = false;
let touchIdAsked = false;

function renderLockScreen() {
  const locked = Boolean(current.locked);
  document.body.classList.toggle('locked', locked);
  $('lock-screen').hidden = !locked;
  $('lock-touchid-button').hidden = !current.lock.touchId;
  if (locked && !lockShown) {
    lockShown = true;
    touchIdAsked = false;
    closeDialog();
    setForgotMode(false);
    askTouchId();
  } else if (!locked) {
    lockShown = false;
  }
}

async function askTouchId(force = false) {
  if (!current?.locked || !current.lock.touchId || (touchIdAsked && !force) || !document.hasFocus()) return;
  touchIdAsked = true;
  const result = await api.lockTouchId();
  if (result?.error) setFormStatus('lock-error', result.error, 'error');
}
window.addEventListener('focus', () => {
  askTouchId();
  relistIfStale(15000); // back from the tablet, perhaps having deleted or added notes there
});
$('lock-touchid-button').addEventListener('click', () => askTouchId(true));

// "Forgot the passcode?": the same field takes the notes folder's encryption password instead.
let forgotMode = false;

function setForgotMode(on) {
  forgotMode = on;
  $('lock-hint').textContent = on
    ? 'Enter the encryption password of your notes folder. It removes the app lock; you can set a new passcode in Settings.'
    : 'Enter your passcode to continue.';
  $('lock-passcode').placeholder = on ? 'Encryption password' : 'Passcode';
  $('lock-passcode').setAttribute('aria-label', $('lock-passcode').placeholder);
  $('lock-unlock').textContent = on ? 'Remove Lock' : 'Unlock';
  $('lock-forgot').textContent = on ? 'Use the passcode' : 'Forgot the passcode?';
  $('lock-passcode').value = '';
  setFormStatus('lock-error', '', 'error');
  $('lock-passcode').focus();
}

$('lock-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const passcode = $('lock-passcode').value;
  if (!passcode) return $('lock-passcode').focus();
  $('lock-unlock').disabled = true;
  try {
    const result = forgotMode ? await api.lockForgot(passcode) : await api.lockUnlock(passcode);
    if (result?.removed) setFormStatus('lock-form-status', 'The app lock was removed. Turn it on again to set a new passcode.', 'ok');
    if (result?.error) {
      setFormStatus('lock-error', result.error, 'error');
      $('lock-passcode').select();
    } else {
      $('lock-passcode').value = '';
    }
  } finally {
    $('lock-unlock').disabled = false;
  }
});

$('lock-forgot').addEventListener('click', async () => {
  if (forgotMode) return setForgotMode(false);
  if (!current.vault.enabled || current.vault.error) {
    const result = await api.lockForgot('');
    const file = result?.configFile ?? 'config.json in the app’s settings folder';
    setFormStatus(
      'lock-error',
      `The passcode can’t be recovered. To remove the lock, quit the app, open ${file} in a text editor, delete the "lock" entry, and start the app again.`,
      ''
    );
    return;
  }
  setForgotMode(true);
});

// ---------------------------------------------------------------------------
// Downloads (header button, selection bar, activity strip)

// A sync doesn't count: it steps aside for whatever the user starts (see yieldSync in main.js).
const jobRunning = () => Boolean(current?.job) && current.job.kind !== 'sync';
const notesLocked = () => Boolean(current?.vault.enabled && (!current.vault.unlocked || current.vault.status !== 'ready'));
const canDownload = () => current?.status === 'ok' && !jobRunning() && !current.reading && !notesLocked();
const noteTarget = (d) => ({ type: 'notebook', id: d.id, name: d.name, folders: d.folders, modified: d.modified, fileType: d.fileType, favorite: d.favorite });
const selectedNeedingThumbnails = () =>
  [...selected].map((id) => index?.docById.get(id)).filter((d) => d && d.modified && !local[d.id]?.thumb);
let dismissedResultAt = null;

/** Where Upload (and dropped files) go: the open folder, else the top level. */
function uploadTarget() {
  if (library && ui.view.kind === 'folder' && !globalSearch()) {
    const folder = index.folderById.get(ui.view.id);
    if (folder) return { id: folder.id, name: folder.name };
  }
  return { id: null, name: 'My files' };
}

function reportRejected(rejected) {
  if (rejected?.length) alert(`Only PDF, EPUB and .rmdoc files can go on the tablet. Skipped:\n${rejected.join('\n')}`);
}

/** What the header's download button does in the current view. */
function viewDownload() {
  if (!library) return null;
  if (ui.view.kind === 'folder' && !searching() && !filtersActive()) {
    const folder = index.folderById.get(ui.view.id);
    const target = { type: 'folder', id: folder.id, name: folder.name, folders: folder.path.slice(0, -1) };
    return { label: 'Download Folder', request: { targets: [target] } };
  }
  if (ui.view.kind === 'all' && !searching() && !filtersActive()) return { label: 'Download All', request: { all: true } };
  return { label: `Download ${shown.length} Shown`, request: { targets: shown.map(noteTarget) }, empty: shown.length === 0 };
}

function renderDownloads() {
  const action = viewDownload();
  $('download-view-label').textContent = action?.label ?? 'Download All';
  $('upload').disabled = !canDownload() || !library;
  $('upload').title = `Upload PDFs, EPUBs or .rmdoc files to \u201c${uploadTarget().name}\u201d (or drop them on the window)`;
  $('download-view').disabled = !canDownload() || !action || Boolean(action.empty);

  const count = selected.size;
  const shownIds = new Set(shown.map((d) => d.id));
  const hiddenCount = [...selected].filter((id) => !shownIds.has(id)).length;
  $('selection-bar').hidden = count === 0;
  $('selection-count').textContent = `${count} selected${hiddenCount ? ` (${hiddenCount} not shown)` : ''}`;
  $('download-selected').textContent = `Download ${plural(count, 'Note')}`;
  $('download-selected').disabled = !canDownload() || count === 0;
  const needThumbs = selectedNeedingThumbnails();
  $('thumbs-selected-label').textContent = needThumbs.length ? `Get ${plural(needThumbs.length, 'Thumbnail')}` : 'Thumbnails ready';
  $('thumbs-selected').disabled = !canDownload() || needThumbs.length === 0;
  $('combine-selected').disabled = !canDownload() || count < 2;

  renderActivity();
  if (reading?.state === 'ready') renderReaderDownload();
}

function displayDestination(destination) {
  return destination === current.destination ? current.destinationDisplay : destination;
}

function renderActivity() {
  const job = quietJob(current.job) ? null : current.job;
  const result = current.lastResult;
  const showResult = !job && Boolean(result) && result.at !== dismissedResultAt;
  $('activity').hidden = !job && !showResult;
  $('activity').classList.toggle('error', Boolean(showResult && (!result.ok || result.summary?.failed.length)));
  $('activity-spinner').hidden = !job;
  $('activity-icon').hidden = Boolean(job);
  $('stop').hidden = !job;
  $('activity-open').hidden = Boolean(job);
  $('activity-dismiss').hidden = Boolean(job);
  $('progress-bar').hidden = !job;
  $('result-failures').hidden = true;

  if (job) {
    const bar = $('progress-bar');
    let text;
    if (job.phase === 'listing') {
      text = 'Finding notebooks…';
      bar.removeAttribute('value'); // indeterminate
    } else if (job.phase === 'converting' && !job.total) {
      text = { encrypt: 'Encrypting the notes folder…', decrypt: 'Decrypting the notes folder…' }[job.kind] ?? 'Moving the backups…';
      bar.removeAttribute('value');
    } else if (job.phase === 'combining') {
      text = `Combining into ${job.name}\u2026`;
      bar.removeAttribute('value');
    } else {
      const verb = { thumbnails: 'Getting thumbnail', upload: 'Uploading', combine: 'Getting PDF', sync: 'Syncing', encrypt: 'Encrypting', decrypt: 'Decrypting', 'move-backups': 'Moving backup' }[job.kind] ?? 'Downloading';
      text = job.name ? `${verb} ${job.current} of ${job.total}: ${job.name}` : `${verb}s\u2026`;
      bar.max = job.total || 1;
      bar.value = Math.max(0, job.current - 1);
    }
    $('activity-text').textContent = job.stopping ? `${text} (stopping after this one)` : text;
    $('stop').disabled = job.stopping;
    $('stop').hidden = job.phase === 'combining' || job.phase === 'converting'; // can't be interrupted (converting resumes next time)
    return;
  }
  if (!showResult) return;

  const s = result.summary;
  const saved = s ? s.downloaded : 0;
  const where = displayDestination(result.destination);
  let text;
  $('activity-open').textContent = 'Open folder';
  if (result.kind === 'encrypt' || result.kind === 'decrypt') {
    const done = result.kind === 'encrypt' ? 'Encrypted' : 'Decrypted';
    if (!result.ok) text = `${result.kind === 'encrypt' ? 'Encrypting' : 'Decrypting'} the notes folder didn’t finish: ${result.error}.`;
    else text = `${done} ${plural(s.downloaded, 'file')} in ${where}.`;
  } else if (result.kind === 'move-backups') {
    if (!result.ok) text = `Moving the backups didn’t finish: ${result.error}.`;
    else {
      text = `Moved ${plural(s.downloaded, '.rmdoc backup')} to ${current.backupsFolder.path === result.destination ? current.backupsFolder.display : result.destination}.`;
      if (s.failed.length) text += ` ${s.failed.length} couldn’t be moved.`;
    }
    $('activity-open').hidden = true; // that button opens the save-to folder
  } else if (result.kind === 'combine') {
    if (!result.ok) text = `Combining failed: ${result.error}.`;
    else if (s.stopped) text = 'Combining stopped. Nothing was saved.';
    else {
      text = `Combined ${plural(s.downloaded, 'note')} (${plural(result.pages, 'page')}) into ${result.fileDisplay}`;
      text += s.failed.length ? `; ${s.failed.length} left out.` : '.';
      $('activity-open').textContent = 'Show file';
    }
    $('activity-open').hidden = !result.ok || s.stopped;
  } else if (result.kind === 'upload') {
    const parts = [];
    if (!result.ok) parts.push(`Upload failed: ${result.error}`);
    if (saved) parts.push(`Uploaded ${plural(saved, 'file')} to \u201c${result.folder}\u201d`);
    if (s?.failed.length) parts.push(`${s.failed.length} failed`);
    text = (parts.join(', ') || 'Nothing uploaded') + (s?.stopped ? ' (stopped early).' : '.');
    $('activity-open').hidden = true;
  } else if (result.kind === 'thumbnails') {
    const parts = [];
    if (!result.ok) parts.push(`Getting thumbnails failed: ${result.error}`);
    if (saved) parts.push(`Got ${plural(saved, 'thumbnail')}`);
    if (s?.unchanged) parts.push(`${s.unchanged} already had one`);
    if (s?.failed.length) parts.push(`${s.failed.length} failed`);
    text = (parts.join(', ') || 'Nothing to do') + (s?.stopped ? ' (stopped early).' : '.');
    $('activity-open').hidden = true; // nothing went to the save-to folder
  } else if (!result.ok) {
    text = `Download failed: ${result.error}.${saved ? ` ${plural(saved, 'PDF')} saved to ${where} before that.` : ''}`;
  } else if (s.total === 0) {
    text = 'No notebooks found in the selection.';
  } else {
    const parts = [`Saved ${plural(saved, 'PDF')} to ${where}`];
    if (s.backups) parts.push(`${plural(s.backups, '.rmdoc backup')}`);
    if (s.unchanged) parts.push(`${s.unchanged} unchanged`);
    if (s.failed.length) parts.push(`${s.failed.length} failed`);
    text = parts.join(', ') + (s.stopped ? ' (stopped early).' : '.');
    if (s.backupsUnavailable) text += ' This tablet can’t export .rmdoc files, so no backups were saved.';
    if (s.backupsFolderMissing) text += ' The folder for .rmdoc backups isn’t there, so none were saved: connect its drive, or choose another in Settings → Downloads.';
  }
  if (result.kind === 'download' && result.auto === 'sync') text = `Synced with the tablet. ${text}`;
  else if (result.kind === 'download' && result.auto) text = `Tablet connected. ${text}`;
  $('activity-text').textContent = text;

  const failures = s?.failed ?? [];
  $('result-failures').hidden = failures.length === 0;
  $('result-failures-summary').textContent = `Show ${plural(failures.length, 'failed note')}`;
  $('result-failures-list').replaceChildren(...failures.map((f) => el('li', { text: `${f.name}: ${f.error}` })));
}

async function startDownload(request) {
  const result = await api.startDownload(request);
  if (result?.error) alert(result.error);
}

// ---------------------------------------------------------------------------
// Reader (pages are drawn by pdf-view.mjs with pdf.js)

let reading = null; // { doc, state: 'loading' | 'ready' | 'error', file?, error?, pages? }
let readerTimer = null;
let viewer = null;
let readerDownloadAt = null; // when the reader's Download button was used, to show its result

function pdfViewReady() {
  return window.PdfView ? Promise.resolve() : new Promise((resolve) => window.addEventListener('pdfview-ready', resolve, { once: true }));
}

function readerElapsed() {
  const started = current?.reading?.id === reading?.doc.id ? current.reading.startedAt : null;
  return started ? Math.round((Date.now() - started) / 1000) : 0;
}

function renderReaderTools() {
  if (!viewer || reading?.state !== 'ready') return;
  sizeEditor(); // an open text box follows the zoom
  $('reader-page').textContent = `Page ${viewer.current} of ${viewer.pageCount}`;
  $('zoom-level').textContent = `${Math.round(viewer.scale * 100)}%`;
  $('zoom-level').title = `Zoom: ${zoomLabel(viewer.zoom)}. Click for more`;
  const zoom = validZoom(viewer.zoom, 'page');
  if (!viewer.pinching && zoom !== lastZoom) {
    lastZoom = zoom;
    prefs.set('lastZoom', zoom);
  }
  renderZoomMenu();
  renderPanel();
}

function renderZoomMenu() {
  if (!viewer) return;
  const zoom = validZoom(viewer.zoom, 'page');
  for (const group of $('zoom-menu').querySelectorAll('[role="radiogroup"]')) renderChoices(group, String(zoom));
  $('zoom-default-note').textContent = `Notes open at ${zoomLabel(zoomDefault)}.`;
  $('zoom-make-default').disabled = zoom === zoomDefault;
}

/** The open note's tags; its page tags only if they're of the version that's open. */
function readerTags() {
  const info = tagged.get(reading?.doc.id);
  if (!info) return null;
  const byPage = !info.old || reading.outdated;
  return { names: info.names, pages: byPage ? info.pages : new Map(), byPage };
}

/** The page strip and grid: a page's tags under its number (the strip has room for how many). */
function tagRail() {
  const pages = readerTags()?.pages;
  for (const { n, button } of viewer.railItems) {
    const names = pages?.get(n) ?? [];
    button.querySelector('.rail-tags')?.remove();
    button.setAttribute('aria-label', names.length ? `Page ${n}, tagged ${names.join(', ')}` : `Page ${n}`);
    button.title = names.join(', ');
    if (!names.length) continue;
    const max = names.length === 4 ? 4 : 3;
    button.append(
      el('span', { className: 'rail-tags' }, [
        el('span', { className: 'rail-tag-count' }, [el('span', { html: ICONS.tags }), document.createTextNode(String(names.length))]),
        ...names.slice(0, max).map((name) => el('span', { className: 'tag page-tag', text: name })),
        ...(names.length > max ? [el('span', { className: 'tag-more', text: `+${names.length - max}` })] : []),
      ])
    );
  }
}

// The side panel, on the right: Tags, Related and Details. In a narrow window it lies over the
// pages, and only opens when asked to.
const PANEL_WIDTH = { standard: 300, min: 240, max: 560 }; // px
const narrowReader = matchMedia('(max-width: 1000px)'); // = the panel's in app.css
const panelWidth = (width) => Math.round(Math.min(PANEL_WIDTH.max, Math.max(PANEL_WIDTH.min, Number(width) || PANEL_WIDTH.standard)));
const PANEL_TABS = ['tags', 'related', 'details'];

function panelShown() {
  return reading?.state === 'ready' && Boolean(narrowReader.matches ? reading.panelOver : ui.panelOpen);
}

function showPanel(on) {
  if (reading?.state !== 'ready') return;
  if (narrowReader.matches) reading.panelOver = on;
  else {
    ui.panelOpen = on;
    prefs.set('readerPanel', on);
  }
  renderReader();
}

function setPanelWidth(width) {
  ui.panelWidth = panelWidth(width);
  prefs.set('readerPanelWidth', ui.panelWidth);
  renderPanel();
}

/** The tab shown: with tags off, there's only Details. */
const panelTab = () => (!tagsOn ? 'details' : PANEL_TABS.includes(ui.panelTab) ? ui.panelTab : 'tags');

function setPanelTab(tab) {
  ui.panelTab = tab;
  prefs.set('readerPanelTab', tab);
  $('panel-body').scrollTop = 0;
  renderPanel();
}

function renderPanel() {
  const open = panelShown();
  $('reader-panel').hidden = !open;
  $('reader-panel-toggle').hidden = reading?.state !== 'ready';
  $('reader-panel-toggle').setAttribute('aria-pressed', String(open));
  $('reader-panel-toggle').title = `${open ? 'Hide' : 'Show'} ${tagsOn ? 'tags and details' : 'details'} (I)`;
  $('reader-panel-toggle').setAttribute('aria-label', $('reader-panel-toggle').title);
  if (!open || !viewer) return;
  const width = panelWidth(ui.panelWidth);
  $('reader-panel').style.width = `${width}px`;
  for (const [name, value] of [['valuenow', width], ['valuemin', PANEL_WIDTH.min], ['valuemax', PANEL_WIDTH.max]]) $('panel-grip').setAttribute(`aria-${name}`, String(value));
  const tab = panelTab();
  for (const button of $('panel-tabs').children) {
    const on = button.dataset.panel === tab;
    button.hidden = !tagsOn && button.dataset.panel !== 'details';
    button.setAttribute('aria-selected', String(on));
    button.tabIndex = on ? 0 : -1;
  }
  for (const name of PANEL_TABS) $(`panel-${name}`).hidden = name !== tab;
  // Drawn again only when something in it changed: scrolling pages shouldn't take the focus from it.
  const page = tab === 'tags' ? viewer.current : null;
  const drawn = [tab, tagsVersion, page, reading.pages, reading.outdated, $('panel-find').value, reading.details, current.status];
  if (reading.panelDrawn?.every((value, i) => value === drawn[i])) return;
  reading.panelDrawn = drawn;
  if (tab === 'tags') renderPanelTags();
  else if (tab === 'related') renderPanelRelated();
  else renderPanelDetails();
}

const panelTagChip = (name, on = false) => {
  const button = tagChip(name, { key: tagKey(name), on, title: `Show every note tagged ${name}` });
  button.removeAttribute('aria-pressed'); // it goes there, it isn't a switch
  button.addEventListener('click', () => openTag(tagKey(name)));
  return button;
};

/** The notebook's own tags, the current page's, and the pages of every tag. */
function renderPanelTags() {
  const info = readerTags();
  const fill = (id, names) => {
    $(id).parentElement.hidden = !names.length;
    $(id).replaceChildren(...names.map((name) => panelTagChip(name)));
  };
  const all = [...(info?.names.values() ?? [])].sort((a, b) => collator.compare(a.name, b.name));
  fill('panel-tags-note', all.filter((t) => t.whole).map((t) => t.name));
  $('panel-tags-here').textContent = `Page ${viewer.current}`;
  fill('panel-tags-page', info?.pages.get(viewer.current) ?? []);

  const onPages = all.filter((t) => t.pages.length);
  $('panel-tags-list').parentElement.hidden = !onPages.length;
  $('panel-find-box').hidden = onPages.length < 10;
  const find = onPages.length < 10 ? '' : fold($('panel-find').value.trim());
  const rows = onPages.filter((t) => fold(t.name).includes(find));
  $('panel-tags-list').replaceChildren(
    ...rows.map((t) => {
      const pages = info.byPage ? t.pages.filter((n) => n <= viewer.pageCount) : [];
      return el('div', { className: 'reader-tag' }, [panelTagChip(t.name), el('span', { className: 'tag-pages' }, pageButtons(pages, 12, goToPage))]);
    })
  );
  if (!rows.length) $('panel-tags-list').append(el('span', { className: 'muted', text: 'No tag by that name' }));
  $('panel-tags-old').hidden = !info || info.byPage;
  $('panel-tags-none').hidden = all.length > 0;
  $('panel-tags-how').hidden = !all.length;
  $('panel-tags-none').textContent = current.rmdocBackups
    ? 'No tags on this note. Add them on the tablet, then download it again.'
    : 'No tags here. They come with .rmdoc backups, which are off: turn them on in Settings → Downloads.';
}

/**
 * Notes that share tags with this one: [{ doc, shared: [name] }], the closest first. A tag that few
 * notes have says more than one that's everywhere.
 */
function relatedNotes(id, max = 12) {
  const mine = tagged.get(id)?.names;
  if (!mine) return [];
  const counts = new Map([...mine.keys()].map((key) => [key, 0]));
  for (const { names } of tagged.values()) for (const key of counts.keys()) if (names.has(key)) counts.set(key, counts.get(key) + 1);
  const weight = (key) => Math.log((tagged.size + 1) / counts.get(key));
  const found = [];
  for (const [other, { names }] of tagged) {
    const shared = other === id ? [] : [...mine.keys()].filter((key) => names.has(key)).sort((a, b) => weight(b) - weight(a));
    if (shared.length) found.push({ doc: index.docById.get(other), shared: shared.map((key) => tagNames.get(key)), score: shared.reduce((sum, key) => sum + weight(key), 0) });
  }
  return found.sort((a, b) => b.score - a.score || collator.compare(a.doc.name, b.doc.name)).slice(0, max);
}

function renderPanelRelated() {
  const related = relatedNotes(reading.doc.id);
  $('panel-related').replaceChildren(
    el('p', { className: 'muted', text: related.length ? 'Notes with the most tags in common, rare ones first.' : 'No other note shares a tag with this one.' }),
    ...related.map(({ doc, shared }) => {
      const picture = local[doc.id]?.thumb
        ? el('img', { className: 'row-thumb', attrs: { src: local[doc.id].thumb, alt: '', decoding: 'async', draggable: 'false' } })
        : tile(doc.fileType);
      const names = shared.slice(0, 3).join(', ') + (shared.length > 3 ? ` +${shared.length - 3}` : '');
      const button = el('button', { className: 'related-note', attrs: { type: 'button', title: `${doc.name}\n${folderLabel(doc)}\nIn common: ${shared.join(', ')}` } }, [
        picture,
        el('span', { className: 'related-text' }, [el('strong', { text: doc.name }), el('span', { className: 'muted', text: folderLabel(doc) }), el('span', { className: 'related-tags', text: names })]),
      ]);
      button.addEventListener('click', () => openReader(doc));
      return button;
    })
  );
}

function sizeLabel(bytes) {
  if (bytes < 1000) return `${bytes} bytes`;
  const [value, unit] = bytes < 1e6 ? [bytes / 1e3, 'KB'] : [bytes / 1e6, 'MB'];
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${unit}`;
}

/** Asks the main process where the open note is saved; the panel shows it when it's known. */
async function loadDetails() {
  const mine = reading;
  const result = await api.noteDetails(mine.doc.id);
  if (reading !== mine) return;
  mine.details = result;
  renderPanel();
}

function renderPanelDetails() {
  const { doc, details } = reading;
  const facts = (rows) =>
    el('dl', { className: 'facts' }, rows.filter(([, value]) => value).flatMap(([name, value]) => [el('dt', { text: name }), typeof value === 'string' ? el('dd', { text: value }) : el('dd', {}, [value])]));
  const folder = el('button', { className: 'link', text: folderLabel(doc), attrs: { type: 'button', title: 'Show folder' } });
  folder.addEventListener('click', () => {
    if (!closeReader()) return;
    clearSearch();
    setView(doc.parentId ? { kind: 'folder', id: doc.parentId } : { kind: 'all' });
  });
  const saved = (which, name) => {
    const file = details?.[which];
    if (!file) return null;
    const show = el('button', { className: 'link', text: 'Show in Folder', attrs: { type: 'button' } });
    show.addEventListener('click', async () => {
      const result = await api.revealNote(doc.id, which);
      if (result?.error) alert(result.error);
    });
    return el('div', { className: 'saved-file' }, [
      el('strong', { text: file.size === null ? name : `${name} · ${sizeLabel(file.size)}` }),
      el('span', { className: 'muted path', text: file.path }),
      show,
    ]);
  };
  const files = [saved('pdf', 'PDF'), saved('backup', '.rmdoc backup')].filter(Boolean);
  const savedAt = details?.savedAt && !Number.isNaN(Date.parse(details.savedAt)) ? dateFormat.format(new Date(details.savedAt)) : '';
  $('panel-details').replaceChildren(
    facts([
      ['Folder', folder],
      ['Type', typeLabel(doc.fileType)],
      ['Pages', reading.pages ? String(reading.pages) : ''],
      ['Modified', fullDate(doc)],
      ['Last open', doc.lastPage ? `Page ${doc.lastPage}` : ''],
      ['Favorite', doc.favorite ? 'Yes' : ''],
      ['Downloaded', savedAt],
    ]),
    el('div', { className: 'panel-section' }, [
      el('strong', { text: 'On this computer' }),
      ...(files.length ? files : [el('span', { className: 'muted', text: details ? details.error ?? 'Not downloaded. Download saves it to your notes folder.' : 'Looking…' })]),
    ])
  );
}

/** To a page of the open note, from the side panel. */
function goToPage(n) {
  if (narrowReader.matches && reading.panelOver) showPanel(false); // it covers the pages
  if (gridShown()) showGrid(false);
  viewer.goTo(n);
}

// The grid of a note's pages is the page strip, laid over the pages (.reader-rail.grid).
const GRID_THUMB_WIDTH = 190; // px, = .reader-rail.grid .rail-thumb in app.css

function gridShown() {
  return reading?.state === 'ready' && (reading.pages ?? 0) > 1 && reading.grid && !annot;
}

function showGrid(on) {
  if (!reading || (on && annot)) return;
  reading.grid = on;
  reading.gridFirst &&= on; // opened on the grid, and still there: Esc closes the note
  renderReader();
  viewer?.revealCurrent();
  if (gridShown()) $('reader-rail').querySelector('.rail-page.current')?.focus({ preventScroll: true });
  else $('reader-pages').focus({ preventScroll: true });
}

/** Arrow keys, Home and End move between the grid's pages (Enter opens one, as for any button). */
function moveInGrid(key) {
  const pages = [...$('reader-rail').querySelectorAll('.rail-page')];
  const columns = pages.filter((p) => p.offsetTop === pages[0].offsetTop).length;
  const focused = pages.indexOf(document.activeElement);
  const at = focused >= 0 ? focused : viewer.current - 1;
  const to = { ArrowRight: at + 1, ArrowLeft: at - 1, ArrowDown: at + columns, ArrowUp: at - columns, Home: 0, End: pages.length - 1 }[key];
  if (to === undefined) return false;
  pages[to]?.focus();
  return true;
}

function renderReaderDownload() {
  const job = current.job;
  const mine = readerDownloadAt !== null;
  const result = current.lastResult;
  const done = mine && !job && result && result.kind === 'download' && result.at >= readerDownloadAt;
  $('reader-download-label').textContent = job && mine ? 'Downloading…' : 'Download';
  $('reader-download').disabled = !canDownload();
  $('reader-download').title = `Save to ${current.destinationDisplay}`;

  // Short, so the note's title keeps its room; the details are in the tooltip.
  let saved = '';
  let detail = '';
  let failed = false;
  if (done && (!result.ok || result.summary?.failed.length)) {
    [saved, detail, failed] = ['Download failed', result.error ?? result.summary.failed[0].error, true];
  } else if (done && result.summary?.downloaded) {
    [saved, detail] = ['Saved \u2713', `Saved to ${displayDestination(result.destination)}`];
  } else if (done && result.summary?.unchanged) {
    [saved, detail] = ['Already saved', `Unchanged since it was saved to ${displayDestination(result.destination)}`];
  }
  $('reader-saved').textContent = saved;
  $('reader-saved').title = detail;
  $('reader-saved').hidden = !saved;
  $('reader-saved').classList.toggle('error', failed);
  $('reader-saved-open').hidden = !saved || failed;
}

function renderReader() {
  const open = Boolean(reading);
  $('reader').hidden = !open;
  if (!open) return void ($('annot-bar').hidden = true);
  const { doc, state } = reading;
  const ready = state === 'ready';
  $('reader-name').textContent = doc.name;
  $('reader-meta').textContent = [
    folderLabel(doc),
    reading.pages ? plural(reading.pages, 'page') : '',
    fullDate(doc),
    reading.outdated ? 'Older saved copy (tablet not connected)' : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const multiPage = ready && (reading.pages ?? 0) > 1;
  const grid = gridShown();
  $('reader-pages').hidden = !ready;
  $('reader-pages').inert = grid; // it's under the grid
  $('reader-rail').hidden = !multiPage || !(ui.railOpen || grid);
  $('reader-rail').classList.toggle('grid', grid);
  viewer?.setThumbWidth(grid ? GRID_THUMB_WIDTH : undefined);
  $('reader-views').hidden = !multiPage;
  const strip = ui.railOpen && !grid;
  $('reader-rail-toggle').setAttribute('aria-pressed', String(strip));
  $('reader-rail-toggle').title = strip ? 'Hide the page sidebar' : 'Pages in a sidebar';
  $('reader-grid-toggle').setAttribute('aria-pressed', String(grid));
  $('reader-grid-toggle').disabled = Boolean(annot);
  $('reader-grid-toggle').title = grid ? 'Back to the page (G)' : 'All pages in a grid (G)';
  $('reader-grid-toggle').setAttribute('aria-label', $('reader-grid-toggle').title);
  $('reader-zoom').hidden = grid;
  $('reader-rail-toggle').setAttribute('aria-label', $('reader-rail-toggle').title);
  $('reader-state').hidden = ready;
  $('reader-tools').hidden = !ready;
  $('reader-external').hidden = !ready;
  $('reader-print').hidden = !ready;
  $('reader-png').hidden = !ready;
  // Dark pages, and the button that flips them for this note (only in dark mode).
  const dark = readerPagesDark();
  $('reader').classList.toggle('dark-pages', dark);
  $('reader-dark').hidden = !ready || !darkQuery.matches || Boolean(annot); // annotating is on white pages
  $('reader-dark').setAttribute('aria-pressed', String(dark));
  $('reader-dark').title = dark ? 'Show this note on white pages' : 'Show this note on dark pages';
  $('reader-dark').setAttribute('aria-label', $('reader-dark').title);
  $('reader-download').hidden = !ready;
  // Annotating: PDFs only (a notebook would come back to the tablet as a PDF, not a notebook).
  $('reader-annotate').hidden = !ready || typeClass(doc.fileType) !== 'pdf' || !reading.pages;
  $('annot-bar').hidden = !annot;
  $('reader-annotate').setAttribute('aria-pressed', String(Boolean(annot)));
  renderAnnotStatus();
  $('reader-spinner').hidden = state !== 'loading';
  $('reader-action').hidden = ready;

  if (ready && reading.pages && reading.tagsOf !== tagged) {
    reading.tagsOf = tagged;
    tagRail();
  }
  renderPanel();
  if (ready) {
    renderReaderTools();
    renderReaderDownload();
  } else {
    $('reader-saved').hidden = true;
    $('reader-saved-open').hidden = true;
  }
  if (state === 'loading') {
    const seconds = readerElapsed();
    $('reader-message').textContent = current?.status === 'ok' ? 'Exporting from your tablet…' : 'Opening the saved copy…';
    $('reader-hint').textContent =
      seconds >= 20
        ? `${seconds} s so far. Long notebooks take a while; if nothing happens, the tablet may not be exporting at all.`
        : 'The tablet renders the PDF first.';
    $('reader-action').textContent = 'Cancel';
  } else if (state === 'error') {
    $('reader-message').textContent = `Couldn’t open this note: ${reading.error}.`;
    $('reader-hint').textContent = '';
    $('reader-action').textContent = 'Try again';
  }
}

/** Opens a note; with `page`, at that page. */
async function openReader(doc, page = null) {
  if (jobRunning()) return alert('Wait for the download to finish.');
  if (!stopAnnotating()) return;
  // Without the tablet, the main process opens the copy saved on this computer, if any.
  viewer?.close();
  const onGrid = ui.openInGrid && page === null;
  const mine = { doc, page, state: 'loading', grid: onGrid, gridFirst: onGrid };
  reading = mine;
  readerDownloadAt = null;
  renderReader();
  clearInterval(readerTimer);
  readerTimer = setInterval(() => reading?.state === 'loading' && renderReader(), 1000);

  const fail = (error) => {
    Object.assign(mine, { state: 'error', error });
    renderReader();
  };
  const result = await api.openNote({ id: doc.id, name: doc.name, modified: doc.modified });
  if (reading !== mine) return; // closed or replaced meanwhile
  clearInterval(readerTimer);
  if (result.cancelled) return closeReader();
  if (result.error) return fail(result.error);

  const file = await api.readNote(result.path);
  if (reading !== mine) return;
  if (file.error) return fail(file.error);

  // Show the page area first, so the viewer can measure it to fit the pages.
  Object.assign(mine, { state: 'ready', file: result.path, outdated: Boolean(result.outdated) });
  renderReader();
  await pdfViewReady();
  viewer ??= new window.PdfView($('reader-pages'), { onChange: renderReaderTools, rail: $('reader-rail') });
  viewer.zoom = zoomDefault === 'last' ? lastZoom : zoomDefault;
  try {
    mine.pages = await viewer.open(file.bytes);
  } catch (err) {
    if (reading === mine) fail(`the PDF couldn’t be displayed (${err.message})`);
    return;
  }
  if (reading !== mine) return;
  renderReader();
  if (page !== null) viewer.goTo(page);
  viewer.revealCurrent();
  if (gridShown()) showGrid(true);
  else $('reader-pages').focus();
  loadDetails();
  if (!local[doc.id]?.thumb) refreshLocal(); // it now has a PDF here
}

/** Closes the reader; returns false if the user keeps unsaved annotations open instead. */
function closeReader() {
  if (!reading) return true;
  if (!stopAnnotating()) return false;
  if (reading.state === 'loading') api.cancelOpenNote();
  if ($('zoom-menu').matches(':popover-open')) $('zoom-menu').hidePopover();
  reading = null;
  readerDownloadAt = null;
  clearInterval(readerTimer);
  viewer?.close();
  renderReader();
  return true;
}

$('reader-back').addEventListener('click', closeReader);
$('reader-dark').addEventListener('click', () => {
  if (!reading) return;
  reading.darkPages = !readerPagesDark();
  renderReader();
});
$('reader-action').addEventListener('click', () => {
  if (!reading) return;
  if (reading.state === 'loading') closeReader();
  else openReader(reading.doc, reading.page);
});
$('reader-external').addEventListener('click', () => reading?.file && api.openExternally(reading.file));

// Printing: the pages are drawn as images into #print-sheet, which is all that prints (app.css).
let printing = false;
const PRINT_TITLE = `Print (${navigator.userAgent.includes('Mac') ? '\u2318P' : 'Ctrl+P'})`;
$('reader-print').title = PRINT_TITLE;

function clearPrintSheet() {
  for (const img of $('print-sheet').querySelectorAll('img')) URL.revokeObjectURL(img.src);
  $('print-sheet').replaceChildren();
}
window.addEventListener('afterprint', clearPrintSheet);

async function printNote() {
  if (printing || !viewer || reading?.state !== 'ready' || !reading.pages) return;
  const mine = reading;
  const button = $('reader-print');
  printing = true;
  button.disabled = true;
  try {
    const images = await viewer.printImages({
      onProgress: (n, total) => (button.title = `Preparing page ${n} of ${total}\u2026`),
    });
    if (reading !== mine) return images.forEach((image) => URL.revokeObjectURL(image.url));
    clearPrintSheet();
    const pages = images.map(({ url }) => el('div', { className: 'print-page' }, [el('img', { attrs: { src: url, alt: '' } })]));
    $('print-sheet').replaceChildren(...pages);
    await Promise.all(pages.map((page) => page.firstChild.decode().catch(() => {})));
    // The print dialog and the job are named after the document.
    const title = document.title;
    document.title = mine.doc.name;
    try {
      window.print();
    } finally {
      document.title = title;
    }
  } catch (err) {
    if (reading === mine) alert(`Couldn\u2019t print this note: ${err.message}.`);
  } finally {
    printing = false;
    button.disabled = false;
    button.title = PRINT_TITLE;
  }
}
$('reader-print').addEventListener('click', printNote);

let exportingPng = false;
const PNG_TITLE = 'Export pages as PNG images';

async function exportPng() {
  if (exportingPng || !viewer || reading?.state !== 'ready' || !reading.pages) return;
  const mine = reading;
  const button = $('reader-png');
  const folder = await api.choosePngFolder(mine.doc.name);
  if (folder.error) return alert(folder.error);
  if (!folder.token || reading !== mine) return;
  exportingPng = true;
  button.disabled = true;
  try {
    await viewer.pngPages({
      dpi: 200,
      onPage: async (n, total, blob) => {
        button.title = `Exporting page ${n} of ${total}\u2026`;
        const written = await api.writePngPage(folder.token, n, total, new Uint8Array(await blob.arrayBuffer()));
        if (written?.error) throw new Error(written.error);
      },
    });
    api.showPngExport(folder.token);
  } catch (err) {
    if (reading === mine) alert(`Couldn\u2019t export the pages: ${err.message}.`);
  } finally {
    exportingPng = false;
    button.disabled = false;
    button.title = PNG_TITLE;
  }
}
$('reader-png').addEventListener('click', exportPng);
$('reader-rail-toggle').addEventListener('click', () => {
  ui.railOpen = gridShown() || !ui.railOpen; // from the grid: to the page, with the sidebar
  prefs.set('readerRail', ui.railOpen);
  if (reading) reading.grid = false;
  renderReader();
  if (ui.railOpen) viewer?.revealCurrent();
});
$('reader-grid-toggle').addEventListener('click', () => showGrid(!gridShown()));
$('reader-rail').addEventListener('click', (event) => {
  const page = gridShown() && event.target.closest('.rail-page');
  if (!page) return;
  showGrid(false);
  requestAnimationFrame(() => viewer?.goTo(Number(page.dataset.page))); // now that the page has its room
});
$('zoom-in').addEventListener('click', () => viewer?.zoomIn());
$('zoom-out').addEventListener('click', () => viewer?.zoomOut());
$('zoom-menu').addEventListener('click', (event) => {
  const value = event.target.closest('button[data-value]')?.dataset.value;
  if (value) viewer?.setZoom(Number(value) || value);
});
$('zoom-make-default').addEventListener('click', () => {
  if (!viewer) return;
  setZoomDefault(viewer.zoom);
  renderZoomMenu();
});
$('reader-panel-toggle').addEventListener('click', () => showPanel(!panelShown()));
$('panel-close').addEventListener('click', () => {
  showPanel(false);
  $('reader-panel-toggle').focus();
});
$('panel-find').addEventListener('input', renderPanel);
narrowReader.addEventListener('change', () => renderReader());
$('panel-tabs').addEventListener('click', (event) => {
  const tab = event.target.closest('[data-panel]')?.dataset.panel;
  if (tab) setPanelTab(tab);
});
$('panel-tabs').addEventListener('keydown', (event) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (!step) return;
  event.preventDefault();
  event.stopPropagation(); // not to the next page
  const tabs = [...$('panel-tabs').children].filter((b) => !b.hidden);
  const next = tabs[(tabs.findIndex((b) => b.dataset.panel === panelTab()) + step + tabs.length) % tabs.length];
  setPanelTab(next.dataset.panel);
  next.focus();
});
// Dragging the panel's edge resizes it; so do ← and → on it. Double-click: the standard width.
$('panel-grip').addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  event.preventDefault();
  const grip = $('panel-grip');
  const right = $('reader-panel').getBoundingClientRect().right;
  grip.setPointerCapture(event.pointerId);
  grip.classList.add('dragging');
  const move = (e) => {
    // Kept as it goes: the pages fit themselves to the new width, and that draws the panel again.
    ui.panelWidth = panelWidth(right - e.clientX);
    renderPanel();
  };
  const end = () => {
    grip.removeEventListener('pointermove', move);
    grip.removeEventListener('pointerup', end);
    grip.removeEventListener('pointercancel', end);
    grip.classList.remove('dragging');
    setPanelWidth(ui.panelWidth);
  };
  grip.addEventListener('pointermove', move);
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
});
$('panel-grip').addEventListener('dblclick', () => setPanelWidth(null));
$('panel-grip').addEventListener('keydown', (event) => {
  const step = { ArrowLeft: 20, ArrowRight: -20 }[event.key];
  if (!step) return;
  event.preventDefault();
  event.stopPropagation();
  setPanelWidth(panelWidth(ui.panelWidth) + step);
});
$('zoom-open-settings').addEventListener('click', () => {
  $('zoom-menu').hidePopover();
  openSettings('appearance', 'general');
  $('reading-settings').scrollIntoView({ block: 'nearest' });
});
$('reader-download').addEventListener('click', async () => {
  if (!reading) return;
  readerDownloadAt = Date.now();
  renderReaderDownload();
  const result = await api.startDownload({ targets: [noteTarget(reading.doc)] });
  if (result?.error) {
    readerDownloadAt = null;
    alert(result.error);
  }
});
$('reader-saved-open').addEventListener('click', () => api.openDestination());
$('open-folder').addEventListener('click', async () => {
  const result = await api.openDestination();
  if (result?.error) alert(result.error);
});

// ---------------------------------------------------------------------------
// Annotating PDFs. Each page gets an SVG layer (its viewBox is the page at 100%, so it zooms
// with the page); items are kept in those units and turned into PDF coordinates on Save, where
// main.js (src/annotate.js) writes them in: ink, shapes and text into the page, comments as PDF
// comments. The tablet can't replace a document over USB, so Save uploads a new one.

const SVG_NS = 'http://www.w3.org/2000/svg';
const ANNOT_TOOLS = ['browse', 'pen', 'highlighter', 'eraser', 'text', 'line', 'arrow', 'rect', 'ellipse', 'note'];
const TOOL_KEYS = { v: 'browse', p: 'pen', h: 'highlighter', e: 'eraser', t: 'text', l: 'line', a: 'arrow', r: 'rect', o: 'ellipse', c: 'note' };
const INK_COLORS = [
  ['#1f2328', 'Black'],
  ['#2563eb', 'Blue'],
  ['#dc2626', 'Red'],
  ['#15803d', 'Green'],
  ['#ea580c', 'Orange'],
  ['#7c3aed', 'Purple'],
];
const MARKER_COLORS = [
  ['#fde047', 'Yellow'],
  ['#86efac', 'Green'],
  ['#93c5fd', 'Blue'],
  ['#f9a8d4', 'Pink'],
  ['#fdba74', 'Orange'],
];
const NOTE_COLORS = [
  ['#fcd34d', 'Yellow'],
  ['#86efac', 'Green'],
  ['#93c5fd', 'Blue'],
  ['#f9a8d4', 'Pink'],
];
// Sizes in PDF points: line widths, or the text size.
const ANNOT_SIZES = {
  ink: [
    [1, 'Fine'],
    [2, 'Medium'],
    [4, 'Bold'],
  ],
  marker: [
    [8, 'Narrow'],
    [14, 'Medium'],
    [22, 'Wide'],
  ],
  text: [
    [10, 'Small'],
    [14, 'Medium'],
    [20, 'Large'],
  ],
};
const MARKER_OPACITY = 0.5;
const NOTE_SIZE = 20; // pt, as src/annotate.js draws the comment icon
const TEXT_FONT = 'Helvetica, Arial, sans-serif'; // what the PDF gets, when it has the characters
const LINE_HEIGHT = 1.2;
const FIRST_BASELINE = 0.85; // × size below a text box's top

const toolColors = (tool) => (tool === 'highlighter' ? MARKER_COLORS : tool === 'note' ? NOTE_COLORS : INK_COLORS);
const toolSizes = (tool) => (tool === 'highlighter' ? ANNOT_SIZES.marker : tool === 'text' ? ANNOT_SIZES.text : ANNOT_SIZES.ink);

let annot = null; // while annotating: { tool, color: {tool}, size: {tool}, pages: Map(n → items), undo, redo, dirty, layers: Map(n → svg), editor }
const annotPrefs = prefs.get('annotate', {}); // last tool, colours and sizes

function annotating() {
  return Boolean(annot);
}

function startAnnotating() {
  if (!viewer || reading?.state !== 'ready' || annot) return;
  reading.grid = false; // annotating is on the pages
  const color = {};
  const size = {};
  for (const tool of ANNOT_TOOLS) {
    const colors = toolColors(tool).map(([c]) => c);
    const sizes = toolSizes(tool).map(([s]) => s);
    color[tool] = colors.includes(annotPrefs.color?.[tool]) ? annotPrefs.color[tool] : colors[0];
    size[tool] = sizes.includes(annotPrefs.size?.[tool]) ? annotPrefs.size[tool] : sizes[1];
  }
  const tool = ANNOT_TOOLS.includes(annotPrefs.tool) ? annotPrefs.tool : 'pen';
  annot = { tool, color, size, pages: new Map(), undo: [], redo: [], dirty: false, saved: null, layers: new Map(), editor: null };
  for (let n = 1; n <= viewer.pageCount; n++) addLayer(n);
  renderReader();
  renderAnnotBar();
}

/** Ends annotating; asks first if there's unsaved work. Returns false if the user kept it. */
function stopAnnotating({ ask = true } = {}) {
  if (!annot) return true;
  commitEditor();
  if (ask && annot.dirty && !confirm('Discard your annotations? They haven’t been saved.')) return false;
  for (const layer of annot.layers.values()) layer.remove();
  annot = null;
  renderAnnotBar();
  renderReader();
  return true;
}

function saveAnnotPrefs() {
  prefs.set('annotate', { tool: annot.tool, color: annot.color, size: annot.size });
  Object.assign(annotPrefs, prefs.get('annotate', {}));
}

function addLayer(n) {
  const info = viewer.pageInfo(n);
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.classList.add('annot-layer');
  svg.setAttribute('viewBox', `0 0 ${info.width} ${info.height}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.dataset.page = String(n);
  svg.addEventListener('pointerdown', (event) => onLayerDown(event, n, svg));
  info.el.append(svg);
  annot.layers.set(n, svg);
  drawLayer(n);
}

const itemsOn = (n) => annot.pages.get(n) ?? [];

/** Records the state for undo, then sets page n's items. */
function changePage(n, items) {
  annot.undo.push(new Map(annot.pages));
  if (annot.undo.length > 200) annot.undo.shift();
  annot.redo = [];
  setItems(n, items);
}

function setItems(n, items) {
  if (items.length) annot.pages.set(n, items);
  else annot.pages.delete(n);
  annot.dirty = true;
  annot.saved = null;
  drawLayer(n);
  renderAnnotBar();
}

function undoRedo(from, to) {
  if (!annot || !from.length) return;
  commitEditor();
  to.push(new Map(annot.pages));
  const before = annot.pages;
  annot.pages = from.pop();
  annot.dirty = true;
  annot.saved = null;
  for (const n of new Set([...before.keys(), ...annot.pages.keys()])) drawLayer(n);
  renderAnnotBar();
}
const undo = () => annot && undoRedo(annot.undo, annot.redo);
const redo = () => annot && undoRedo(annot.redo, annot.undo);

// ---- drawing on screen

function svgEl(name, attrs = {}) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

/** A smooth path through the points (through the midpoints, as src/annotate.js draws it). */
function inkPath(points) {
  const f = (n) => Math.round(n * 100) / 100;
  if (points.length === 1) return `M ${f(points[0][0])} ${f(points[0][1])} l 0.01 0`;
  if (points.length < 3) return `M ${points.map(([x, y]) => `${f(x)} ${f(y)}`).join(' L ')}`;
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const at = ([x, y]) => `${f(x)} ${f(y)}`;
  let d = `M ${at(points[0])} L ${at(mid(points[0], points[1]))}`;
  for (let i = 1; i < points.length - 1; i++) d += ` Q ${at(points[i])} ${at(mid(points[i], points[i + 1]))}`;
  return `${d} L ${at(points[points.length - 1])}`;
}

/** The outline of a shape as points (what's drawn and what's saved). */
function shapePoints(item) {
  const [ax, ay] = item.a;
  const [bx, by] = item.b;
  switch (item.shape) {
    case 'rect':
      return [
        [ax, ay],
        [bx, ay],
        [bx, by],
        [ax, by],
      ];
    case 'ellipse': {
      const [cx, cy, rx, ry] = [(ax + bx) / 2, (ay + by) / 2, Math.abs(bx - ax) / 2, Math.abs(by - ay) / 2];
      return Array.from({ length: 72 }, (_, i) => [cx + rx * Math.cos((i / 72) * 2 * Math.PI), cy + ry * Math.sin((i / 72) * 2 * Math.PI)]);
    }
    default:
      return [item.a, item.b];
  }
}

/** The two sides of an arrow's head, at b. */
function arrowHead(item) {
  const [ax, ay] = item.a;
  const [bx, by] = item.b;
  const angle = Math.atan2(by - ay, bx - ax);
  const length = Math.max(8, item.width * 4);
  const side = (turn) => [bx - length * Math.cos(angle + turn), by - length * Math.sin(angle + turn)];
  return [side(Math.PI / 7), [bx, by], side(-Math.PI / 7)];
}

const textLines = (item) => item.text.split('\n');

function measureText(text, size) {
  const context = (measureText.canvas ??= document.createElement('canvas')).getContext('2d');
  context.font = `${size}px ${TEXT_FONT}`;
  const lines = text.split('\n');
  return { width: Math.max(...lines.map((line) => context.measureText(line).width), size * 0.5), height: lines.length * size * LINE_HEIGHT };
}

function itemNode(item) {
  const stroke = { stroke: item.color, 'stroke-width': item.width, fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
  switch (item.kind) {
    case 'ink':
      return svgEl('path', { d: inkPath(item.points), ...stroke, ...(item.tool === 'highlighter' ? { opacity: MARKER_OPACITY, class: 'marker' } : {}) });
    case 'shape': {
      const points = shapePoints(item);
      const g = svgEl('g');
      const tag = item.shape === 'rect' || item.shape === 'ellipse' ? 'polygon' : 'polyline';
      g.append(svgEl(tag, { points: points.map((p) => p.join(',')).join(' '), ...stroke }));
      if (item.shape === 'arrow') g.append(svgEl('polyline', { points: arrowHead(item).map((p) => p.join(',')).join(' '), ...stroke }));
      return g;
    }
    case 'text': {
      const text = svgEl('text', { fill: item.color, 'font-size': item.size, 'font-family': TEXT_FONT, class: 'annot-text' });
      textLines(item).forEach((line, i) => {
        const span = svgEl('tspan', { x: item.x, y: item.y + item.size * (FIRST_BASELINE + LINE_HEIGHT * i) });
        span.textContent = line || ' ';
        text.append(span);
      });
      return text;
    }
    case 'note': {
      const s = NOTE_SIZE;
      const g = svgEl('g', { class: 'annot-note', transform: `translate(${item.x} ${item.y})` });
      g.append(
        svgEl('path', { d: `M1 1H${s - 1}V${s - 6}L${s - 6} ${s - 1}H1Z`, fill: item.color, stroke: '#403818', 'stroke-width': 0.8 }),
        svgEl('path', { d: 'M4.5 7H13M4.5 10.5H15.5M4.5 14H15.5', stroke: '#403818', 'stroke-width': 0.8 })
      );
      const title = svgEl('title');
      title.textContent = item.text;
      g.append(title);
      g.addEventListener('click', (event) => {
        if (annot?.tool !== 'browse') return; // the comment tool opens it from pointerdown
        event.stopPropagation();
        editNote(Number(g.closest('svg').dataset.page), item);
      });
      return g;
    }
  }
  return svgEl('g');
}

function drawLayer(n) {
  const layer = annot?.layers.get(n);
  if (!layer) return;
  const items = itemsOn(n);
  // Highlighter under the ink, as in the saved PDF.
  const order = [...items.filter((i) => i.tool === 'highlighter'), ...items.filter((i) => i.tool !== 'highlighter')];
  layer.replaceChildren(...order.filter((i) => i !== annot.editor?.item).map(itemNode));
}

// ---- pointer input

/** The pointer's spot on page n, in the layer's units (the page at 100%). */
function layerPoint(svg, event) {
  const box = svg.getBoundingClientRect();
  const [, , width, height] = svg.getAttribute('viewBox').split(' ').map(Number);
  return [((event.clientX - box.left) * width) / box.width, ((event.clientY - box.top) * height) / box.height];
}

function onLayerDown(event, n, svg) {
  if (!annot || event.button !== 0) return;
  const tool = annot.tool;
  if (tool === 'browse') return;
  event.preventDefault();
  commitEditor();
  const start = layerPoint(svg, event);
  if (tool === 'text') return editText(n, hitItem(n, start, 0, (i) => i.kind === 'text') ?? null, start);
  if (tool === 'note') {
    const hit = hitItem(n, start, 0, (i) => i.kind === 'note');
    return editNote(n, hit, hit ? null : [start[0] - NOTE_SIZE / 2, start[1] - NOTE_SIZE / 2]);
  }
  svg.setPointerCapture(event.pointerId);
  const color = annot.color[tool];
  const width = annot.size[tool];
  let live = null;
  let points = [start];
  let erased = false;
  const before = itemsOn(n);

  const move = (e) => {
    const list = e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e];
    for (const sample of list) {
      const p = layerPoint(svg, sample);
      if (tool === 'eraser') {
        const keep = itemsOn(n).filter((item) => !hits(item, p, 4));
        if (keep.length !== itemsOn(n).length) {
          if (!erased) {
            annot.undo.push(new Map(annot.pages)); // one undo step per stroke of the eraser
            annot.redo = [];
          }
          erased = true;
          setItems(n, keep);
        }
        continue;
      }
      const last = points[points.length - 1];
      if (tool === 'pen' || tool === 'highlighter') {
        if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= 0.6) points.push(p);
      } else {
        points = [start, e.shiftKey ? constrain(start, p, tool) : p];
      }
    }
    if (tool === 'eraser') return;
    live?.remove();
    live = itemNode(draft());
    svg.append(live);
  };
  const draft = () =>
    tool === 'pen' || tool === 'highlighter'
      ? { kind: 'ink', tool, color, width, points: [...points] }
      : { kind: 'shape', shape: tool, color, width, a: points[0], b: points[points.length - 1] };
  const up = () => {
    svg.removeEventListener('pointermove', move);
    svg.removeEventListener('pointerup', up);
    svg.removeEventListener('pointercancel', up);
    live?.remove();
    if (tool === 'eraser') return;
    const item = draft();
    if (item.kind === 'shape' && Math.hypot(item.b[0] - item.a[0], item.b[1] - item.a[1]) < 2) return; // a click, not a shape
    item.points &&= simplify(item.points, 0.25);
    changePage(n, [...before, item]);
  };
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerup', up);
  svg.addEventListener('pointercancel', up);
  if (tool === 'eraser') move(event);
}

/** Shift: lines and arrows snap to 45°, rectangles and ellipses become squares and circles. */
function constrain([ax, ay], [bx, by], tool) {
  const dx = bx - ax;
  const dy = by - ay;
  if (tool === 'rect' || tool === 'ellipse') {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    return [ax + Math.sign(dx || 1) * side, ay + Math.sign(dy || 1) * side];
  }
  const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  const length = Math.hypot(dx, dy);
  return [ax + length * Math.cos(angle), ay + length * Math.sin(angle)];
}

/** Drops points closer than `tolerance` to the line between their neighbours (Ramer–Douglas–Peucker). */
function simplify(points, tolerance) {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [from, to] = stack.pop();
    let worst = 0;
    let at = -1;
    for (let i = from + 1; i < to; i++) {
      const d = segmentDistance(points[i], points[from], points[to]);
      if (d > worst) [worst, at] = [d, i];
    }
    if (worst > tolerance) {
      keep[at] = 1;
      stack.push([from, at], [at, to]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

function segmentDistance([px, py], [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function polylineDistance(p, points, closed = false) {
  if (points.length === 1) return Math.hypot(p[0] - points[0][0], p[1] - points[0][1]);
  let best = Infinity;
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i++) best = Math.min(best, segmentDistance(p, points[i], points[(i + 1) % points.length]));
  return best;
}

/** Whether the spot p (within `radius`) touches the item. */
function hits(item, p, radius) {
  const inBox = (x, y, w, h) => p[0] >= x - radius && p[0] <= x + w + radius && p[1] >= y - radius && p[1] <= y + h + radius;
  switch (item.kind) {
    case 'ink':
      return polylineDistance(p, item.points) <= item.width / 2 + radius;
    case 'shape': {
      const closed = item.shape === 'rect' || item.shape === 'ellipse';
      if (polylineDistance(p, shapePoints(item), closed) <= item.width / 2 + radius) return true;
      return item.shape === 'arrow' && polylineDistance(p, arrowHead(item)) <= item.width / 2 + radius;
    }
    case 'text':
      return inBox(item.x, item.y, item.w, item.h);
    case 'note':
      return inBox(item.x, item.y, NOTE_SIZE, NOTE_SIZE);
  }
  return false;
}

function hitItem(n, p, radius, filter) {
  return [...itemsOn(n)].reverse().find((item) => filter(item) && hits(item, p, radius));
}

// ---- text boxes and comments

/** Opens a text box on page n: `item` to change one, else a new one at `at` (top-left). */
function editText(n, item, at) {
  const info = viewer.pageInfo(n);
  const size = item?.size ?? annot.size.text;
  const color = item?.color ?? annot.color.text;
  const [x, y] = item ? [item.x, item.y] : [at[0], at[1] - size * 0.6];
  const box = el('textarea', { className: 'annot-editor', attrs: { rows: '1', spellcheck: 'true', 'aria-label': 'Text' } });
  box.value = item?.text ?? '';
  Object.assign(box.style, { left: `${(x / info.width) * 100}%`, top: `${(y / info.height) * 100}%`, color, fontFamily: TEXT_FONT });
  box.dataset.size = String(size);
  annot.editor = { n, item, x, y, size, color, box };
  info.el.append(box);
  sizeEditor();
  drawLayer(n); // hides the item being changed
  box.addEventListener('input', sizeEditor);
  box.addEventListener('blur', () => commitEditor());
  box.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' || (event.key === 'Enter' && (event.metaKey || event.ctrlKey))) {
      event.preventDefault();
      event.stopPropagation();
      commitEditor();
    }
  });
  box.addEventListener('pointerdown', (event) => event.stopPropagation());
  requestAnimationFrame(() => box.focus());
}

/** The open text box follows its text, at the page's zoom. */
function sizeEditor() {
  const editor = annot?.editor;
  if (!editor) return;
  const scale = viewer.scale;
  const { width, height } = measureText(editor.box.value || ' ', editor.size);
  Object.assign(editor.box.style, {
    fontSize: `${editor.size * scale}px`,
    width: `${(width + editor.size) * scale}px`,
    height: `${height * scale + 2}px`,
  });
}

function commitEditor() {
  const editor = annot?.editor;
  if (!editor) return;
  annot.editor = null;
  editor.box.remove();
  const text = editor.box.value.replace(/\s+$/, '');
  const others = itemsOn(editor.n).filter((i) => i !== editor.item);
  if (!text) {
    if (editor.item) changePage(editor.n, others);
    else drawLayer(editor.n);
    return;
  }
  if (editor.item?.text === text) return drawLayer(editor.n);
  const { width, height } = measureText(text, editor.size);
  const item = { kind: 'text', text, x: editor.x, y: editor.y, size: editor.size, color: editor.color, w: width, h: height };
  const items = itemsOn(editor.n);
  changePage(editor.n, editor.item ? items.map((i) => (i === editor.item ? item : i)) : [...items, item]);
}

/** A comment: change `item`, or add one with its icon's top-left at `at`. */
async function editNote(n, item, at) {
  let value = null;
  const ok = await openDialog({
    title: item ? 'Comment' : 'Add a comment',
    intro: 'Saved as a PDF comment: PDF apps show its icon and open it. The tablet may not show it.',
    fields: [{ id: 'text', type: 'textarea', label: 'Comment', value: item?.text ?? '' }],
    confirm: item ? 'Save' : 'Add',
    onSubmit: (values) => void (value = values.text.trim()),
  });
  if (!ok || !annot) return;
  const others = itemsOn(n).filter((i) => i !== item);
  if (!value) return item && changePage(n, others); // emptied: removed
  const next = item ? { ...item, text: value } : { kind: 'note', text: value, x: at[0], y: at[1], color: annot.color.note };
  changePage(n, item ? itemsOn(n).map((i) => (i === item ? next : i)) : [...itemsOn(n), next]);
}

// ---- the toolbar

function renderAnnotBar() {
  const on = annotating();
  $('annot-bar').hidden = !on;
  $('reader-annotate').setAttribute('aria-pressed', String(on));
  $('reader').classList.toggle('annotating', on);
  if (!on) return;
  const tool = annot.tool;
  $('reader').dataset.tool = tool;
  for (const button of $('annot-tools').querySelectorAll('button')) {
    const pressed = button.dataset.tool === tool;
    button.setAttribute('aria-checked', String(pressed));
    button.setAttribute('aria-pressed', String(pressed));
  }
  const showColors = !['browse', 'eraser'].includes(tool);
  const colors = showColors ? toolColors(tool) : [];
  $('annot-colors').hidden = !showColors;
  $('annot-colors').replaceChildren(
    ...colors.map(([color, name]) => {
      const swatch = el('button', { className: 'swatch', attrs: { type: 'button', role: 'radio', title: name, 'aria-label': name, 'aria-checked': String(annot.color[tool] === color) } });
      swatch.style.setProperty('--swatch', color);
      swatch.addEventListener('click', () => {
        annot.color[tool] = color;
        saveAnnotPrefs();
        renderAnnotBar();
      });
      return swatch;
    })
  );
  const showSizes = !['browse', 'eraser', 'note'].includes(tool);
  $('annot-sizes').hidden = !showSizes;
  $('annot-sizes').replaceChildren(
    ...(showSizes ? toolSizes(tool) : []).map(([size, name], i) => {
      const button = el('button', { attrs: { type: 'button', role: 'radio', title: name, 'aria-label': name, 'aria-pressed': String(annot.size[tool] === size) } });
      if (tool === 'text') button.append(el('span', { className: 'size-a', text: 'A' }));
      else button.append(el('span', { className: 'size-dot' }));
      button.style.setProperty('--dot', `${[3, 5, 8][i]}px`);
      button.style.setProperty('--glyph', `${[10, 13, 16][i]}px`);
      button.addEventListener('click', () => {
        annot.size[tool] = size;
        saveAnnotPrefs();
        renderAnnotBar();
      });
      return button;
    })
  );
  renderAnnotStatus();
}

const annotCount = () => [...annot.pages.values()].reduce((sum, items) => sum + items.length, 0);

/** Undo, redo, Save and the status line; cheap, so it follows every state update (uploads). */
function renderAnnotStatus() {
  if (!annot) return;
  $('annot-undo').disabled = !annot.undo.length;
  $('annot-redo').disabled = !annot.redo.length;
  $('annot-save').disabled = annotCount() === 0;
  const saved = annot.saved;
  const upload = saved && current.annotatedUploads?.find((u) => u.token === saved.token);
  let text;
  if (saved) {
    const where = `“${saved.name}” to ${saved.folder}`;
    const parts = [];
    if (upload?.status === 'waiting') {
      parts.push(`${current.status !== 'ok' ? 'Uploads once the tablet is connected' : 'Uploads after the current job'}: ${where}`);
    } else if (upload?.status === 'uploading') parts.push(`Uploading ${where}…`);
    else if (upload?.status === 'done') parts.push(`Uploaded ${where} \u2713`);
    else if (upload?.status === 'failed') parts.push(`Upload failed: ${upload.error}`);
    else if (upload?.status === 'local') parts.push('Not on the tablet yet');
    if (saved.copy) parts.push(`Copy saved to ${saved.copy}`);
    text = parts.join(' · ');
  } else {
    text = annot.dirty ? `${plural(annotCount(), 'change')} · not saved` : 'Pick a tool and draw on the pages';
  }
  $('annot-status').textContent = text;
  $('annot-status').title = text;
  // A copy kept only here, or an upload that failed or was stopped, can still go to the tablet.
  $('annot-upload').hidden = !['local', 'failed'].includes(upload?.status);
  const label = `${upload?.status === 'failed' ? 'Try again: upload' : 'Upload'} “${saved?.name}” into ${saved?.folder} on the tablet${current.status === 'ok' ? '' : ', once it’s connected'}`;
  $('annot-upload').title = label;
  $('annot-upload').setAttribute('aria-label', label);
  $('annot-show-copy').hidden = !saved?.copy;
}

function setTool(tool) {
  if (!annot || !ANNOT_TOOLS.includes(tool)) return;
  commitEditor();
  annot.tool = tool;
  saveAnnotPrefs();
  renderAnnotBar();
}

$('reader-annotate').addEventListener('click', () => (annotating() ? stopAnnotating() : startAnnotating()));
$('annot-done').addEventListener('click', () => stopAnnotating());
$('annot-tools').addEventListener('click', (event) => setTool(event.target.closest('button[data-tool]')?.dataset.tool));
$('annot-undo').addEventListener('click', undo);
$('annot-redo').addEventListener('click', redo);
$('annot-save').addEventListener('click', saveAnnotations);
$('annot-show-copy').addEventListener('click', () => api.showAnnotatedCopy());
$('annot-upload').addEventListener('click', async () => {
  const token = annot?.saved?.token;
  if (token) await api.uploadAnnotated(token);
});

// ---- saving

/** A text box as a picture, for characters the PDF's built-in font doesn't have. */
async function textPicture(item) {
  const ratio = 4;
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(item.w * ratio) + 2;
  canvas.height = Math.ceil(item.h * ratio) + 2;
  const context = canvas.getContext('2d');
  context.scale(ratio, ratio);
  context.font = `${item.size}px ${TEXT_FONT}`;
  context.fillStyle = item.color;
  textLines(item).forEach((line, i) => context.fillText(line, 0, item.size * (FIRST_BASELINE + LINE_HEIGHT * i)));
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

const rgbOf = (hex) => hexChannels(hex).map(Number);

/** The annotations in the PDF's coordinates, as src/annotate.js takes them. */
async function annotationsForPdf() {
  const pages = [];
  for (const [n, items] of [...annot.pages].sort((a, b) => a[0] - b[0])) {
    const pdf = ([x, y]) => viewer.toPdfPoint(n, x, y).map((v) => Math.round(v * 100) / 100);
    const rotate = viewer.pageInfo(n).rotate % 360;
    const page = { n, paths: [], texts: [], notes: [] };
    for (const item of items) {
      if (item.kind === 'ink') {
        const marker = item.tool === 'highlighter';
        page.paths.push({ points: item.points.map(pdf), smooth: true, color: rgbOf(item.color), width: item.width, opacity: marker ? MARKER_OPACITY : 1, highlight: marker });
      } else if (item.kind === 'shape') {
        const closed = item.shape === 'rect' || item.shape === 'ellipse';
        page.paths.push({ points: shapePoints(item).map(pdf), closed, color: rgbOf(item.color), width: item.width });
        if (item.shape === 'arrow') page.paths.push({ points: arrowHead(item).map(pdf), color: rgbOf(item.color), width: item.width });
      } else if (item.kind === 'text') {
        const lines = textLines(item).map((text, i) => {
          const [x, y] = pdf([item.x, item.y + item.size * (FIRST_BASELINE + LINE_HEIGHT * i)]);
          return { text, x, y };
        });
        const [x1, y1] = pdf([item.x, item.y]);
        const [x2, y2] = pdf([item.x + item.w, item.y + item.h]);
        const rect = [Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1)];
        page.texts.push({ lines, size: item.size, color: rgbOf(item.color), rotate, rect, png: await textPicture(item) });
      } else if (item.kind === 'note') {
        const [x, y] = pdf([item.x, item.y]);
        page.notes.push({ x, y, text: item.text, color: rgbOf(item.color) });
      }
    }
    pages.push(page);
  }
  return pages;
}

async function saveAnnotations() {
  if (!annot || !reading?.file) return;
  commitEditor();
  const mine = reading;
  const { doc } = mine;
  const connected = current.status === 'ok';
  const folderName = folderLabel(doc);
  const ok = await openDialog({
    title: 'Save the annotated PDF',
    intro: [
      'The tablet keeps the original: over USB a document can be added, but not replaced or deleted. Once the annotated copy is on the tablet, delete the original there if you don’t need it.',
      connected ? '' : 'The tablet isn’t connected: the copy uploads as soon as you connect it, as long as the app stays open.',
    ].filter(Boolean),
    fields: [
      { id: 'name', type: 'text', label: 'Name', value: `${doc.name.replace(/\.pdf$/i, '')} (annotated)` },
      { id: 'upload', type: 'check', label: connected ? `Upload to the tablet, into ${folderName}` : `Upload to the tablet, into ${folderName}, once it’s connected`, value: true },
      { id: 'keepCopy', type: 'check', label: 'Also keep a copy on this computer', value: !connected },
    ],
    confirm: 'Save',
    onSubmit: async (values) => {
      const name = values.name.trim();
      if (!name) return 'Give the PDF a name.';
      if (!values.upload && !values.keepCopy) return 'Choose at least one: upload to the tablet, or keep a copy here.';
      if (reading !== mine || !annot) return 'The note was closed.';
      const result = await api.saveAnnotations({
        file: mine.file,
        name,
        folder: { id: doc.parentId || null, name: folderName },
        upload: values.upload,
        keepCopy: values.keepCopy,
        pages: await annotationsForPdf(),
      });
      if (result?.cancelled) return 'Pick where to keep the copy, or untick “Also keep a copy on this computer”.';
      if (result?.error) return result.error;
      if (!annot) return;
      annot.dirty = false;
      annot.saved = { token: result.token, name, folder: folderName, copy: result.copy ?? null };
    },
  });
  if (ok) renderAnnotBar();
}

// ---------------------------------------------------------------------------

let welcomeClosed = false;

function renderWelcome() {
  $('welcome').hidden = !current.showWelcome || welcomeClosed;
  if (!$('welcome').hidden && !$('welcome').contains(document.activeElement)) $('welcome-ok').focus();
}

function render() {
  if (!current) return;
  const connected = current.status === 'ok' || Boolean(current.job) || Boolean(library);
  $('about-view').hidden = ui.page !== 'about';
  $('about-version').textContent = `Version ${current.version}`;
  $('settings-view').hidden = ui.page !== 'settings';
  $('library-view').hidden = ui.page !== 'library' || !connected;
  $('connect').hidden = ui.page !== 'library' || connected;
  renderSidebar();
  if (ui.page === 'settings') renderSettings();
  else if (connected) renderLibrary();
  else renderConnect();
  renderDownloads();
  renderReader();
  renderWelcome();
  renderLockScreen();
  renderVaultScreen();
}

function onState(state) {
  const wasOk = current?.status === 'ok';
  const downloadEnded = Boolean(current?.job) && !state.job;
  const folderChanged = current && current.destination !== state.destination;
  const libraryChanged = current && current.libraryStamp !== state.libraryStamp; // a sync found changes
  // The encrypted folder was just unlocked (or encrypting/decrypting finished): its notes can be read now.
  const notesOpened = current && notesLocked() && !(state.vault.enabled && (!state.vault.unlocked || state.vault.status !== 'ready'));
  if (current && current.tabletAddress !== state.tabletAddress) {
    // A different tablet: its notes and folder IDs mean nothing here.
    library = null;
    librarySource = null;
    localLoadedFor = null;
    index = null;
    local = {};
    selected.clear();
    ui.view = { kind: 'all' };
    tabletThumbsUnsupported = false;
    tabletThumbMisses.clear();
  }
  current = state;
  applyTheme();
  if (notesOpened) localLoadedFor = null; // read the saved notes again
  render();
  const idle = !state.job || quietJob(state.job);
  const needLibrary = !library || librarySource === 'local' || libraryAddress !== state.tabletAddress;
  const needLocal = (!library || (librarySource === 'local' && (folderChanged || notesOpened))) && localLoadedFor !== state.destination;
  // Listed again on every (re)connection, e.g. after the tablet slept: it may have changed meanwhile.
  if (state.status === 'ok' && idle && (needLibrary || !wasOk)) loadLibrary();
  else if (state.status !== 'ok' && !state.job && needLocal) loadLocalLibrary();
  else if (downloadEnded && state.lastResult?.kind === 'upload' && state.lastResult.summary?.downloaded) loadLibrary();
  else if (libraryChanged && state.status === 'ok') loadLibrary(true); // also refreshes thumbnails
  else if (downloadEnded || folderChanged || notesOpened) refreshLocal();
  if (downloadEnded && reading?.state === 'ready') loadDetails();
}

// ---------------------------------------------------------------------------
// Controls

$('search').addEventListener('input', () => {
  ui.search = $('search').value;
  lastClicked = null;
  searchText();
  render();
});
$('search').addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    clearSearch();
    render();
  }
});
$('search').title = `Search names, folders, tags and the text in notes. #word looks in tags (${navigator.userAgent.includes('Mac') ? '\u2318F' : 'Ctrl+F'})`;

document.addEventListener('keydown', (event) => {
  // The lock and password screens have the keyboard to themselves.
  if (current?.locked || !$('vault-screen').hidden) return;
  if (!$('dialog').hidden) {
    if (event.key === 'Escape') closeDialog();
    return;
  }
  if ($('view-menu').matches(':popover-open') || $('tags-menu').matches(':popover-open')) return; // Escape closes it, and nothing else
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'l' && current?.lock.enabled) {
    event.preventDefault();
    return api.lockNow();
  }
  if (!$('welcome').hidden) {
    if (event.key === 'Escape') $('welcome-ok').click();
    return; // the dialog has the keyboard
  }
  const mod = event.metaKey || event.ctrlKey;
  if (mod && event.key === '\\') {
    event.preventDefault();
    return toggleSidebar();
  }
  if (reading) {
    const key = event.key.toLowerCase();
    const inField = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '');
    if (inField && !mod) return; // typing a text box
    if (annot && mod && key === 'z') {
      event.preventDefault();
      return event.shiftKey ? redo() : undo();
    }
    if (annot && !mod && !event.altKey && TOOL_KEYS[key]) return setTool(TOOL_KEYS[key]);
    if (event.key === 'Escape' && $('reader').querySelector('.view-menu:popover-open')) return; // closes the menu
    if (gridShown()) {
      if (event.key === 'Escape' && !reading.gridFirst) return showGrid(false);
      if (!mod && moveInGrid(event.key)) return event.preventDefault();
      if (mod && ['=', '+', '-', '0', '1', '2'].includes(key)) return event.preventDefault(); // zoom is for the pages
    }
    if (key === 'g' && !mod && !event.altKey && !annot && reading.pages > 1) return showGrid(!gridShown());
    if (key === 'i' && !mod && !event.altKey) return showPanel(!panelShown());
    if (event.key === 'Escape' && narrowReader.matches && panelShown()) return showPanel(false);
    if (event.key === 'Escape') return annot ? setTool('browse') : closeReader();
    if (mod && (key === '=' || key === '+')) {
      event.preventDefault();
      return viewer?.zoomIn();
    }
    if (mod && key === '-') {
      event.preventDefault();
      return viewer?.zoomOut();
    }
    const zoomKey = { 0: 'page', 1: 1, 2: 'width' }[key];
    if (mod && zoomKey) {
      event.preventDefault();
      return viewer?.setZoom(zoomKey);
    }
    if (mod && key === 'p') {
      event.preventDefault();
      return printNote();
    }
    if (!mod && (event.key === 'ArrowRight' || event.key === 'ArrowLeft') && reading.state === 'ready') {
      event.preventDefault();
      return event.key === 'ArrowRight' ? viewer?.next() : viewer?.previous();
    }
    if (!(mod && (key === 'f' || key === ','))) return; // the reader has the keyboard
    closeReader();
  }
  const active = document.activeElement;
  const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(active?.tagName ?? '') && active.type !== 'checkbox';
  if (mod && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    ui.page = 'library';
    render();
    $('search').focus();
    $('search').select();
  } else if (mod && event.key === ',') {
    event.preventDefault();
    openSettings();
  } else if (ui.page === 'library' && mod && event.key.toLowerCase() === 'a' && !typing && library) {
    event.preventDefault();
    shown.forEach((d) => selected.add(d.id));
    render();
  } else if (event.key === 'Escape' && !typing && selected.size) {
    selected.clear();
    render();
  }
});

$('filter-modified').addEventListener('change', () => {
  ui.modified = $('filter-modified').value;
  render();
});
$('filter-favorites').addEventListener('click', () => {
  ui.favoritesOnly = !ui.favoritesOnly;
  render();
});
$('tags-menu').addEventListener('toggle', (event) => {
  if (event.newState !== 'open') return;
  $('tags-menu-find').value = '';
  renderTagsMenu();
  $('tags-menu-find').focus();
});
$('tags-menu-find').addEventListener('input', renderTagsMenu);
$('tags-menu-clear').addEventListener('click', clearTags);
$('tags-menu-all').addEventListener('click', () => {
  $('tags-menu').hidePopover();
  clearSearch();
  setView({ kind: 'tags' });
});
$('tag-sort').addEventListener('click', (event) => {
  const value = event.target.closest('button[data-value]')?.dataset.value;
  if (!value) return;
  ui.tagSort = value;
  prefs.set('tagSort', value);
  renderTagPanel();
});
$('tag-find').addEventListener('input', () => {
  ui.tagFind = $('tag-find').value;
  renderTagPanel();
});
$('tag-find').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  // Enter picks the first tag found (or drops it, if it was picked).
  const first = event.key === 'Enter' && ui.tagFind.trim() ? $('tag-cloud').querySelector('.tag')?.dataset.tag : null;
  if (event.key === 'Enter' && !first) return;
  if (event.key === 'Escape' && !ui.tagFind) return event.target.blur();
  ui.tagFind = event.target.value = '';
  first ? pickTag(first) : renderTagPanel();
});
$('filter-subfolders').addEventListener('click', () => {
  ui.includeSubfolders = !ui.includeSubfolders;
  render();
});
$('filter-scope').addEventListener('click', () => {
  ui.searchInView = !ui.searchInView;
  render();
});
$('filter-clear').addEventListener('click', clearFilters);
$('sort').addEventListener('change', () => {
  ui.sort = $('sort').value;
  prefs.set('sort', ui.sort);
  render();
});
for (const layout of VIEW_CHOICES.layout) {
  $(`layout-${layout}`).addEventListener('click', () => {
    ui.layout = layout;
    render();
  });
}
// The View menu: for this window; "Make default" keeps it (Settings → Appearance has the rest).
$('view-menu').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-value]');
  const key = button?.closest('[data-view-option]')?.dataset.viewOption;
  if (!key || button.disabled) return;
  ui[key] = button.dataset.value;
  render();
});
$('view-make-default').addEventListener('click', () => {
  for (const key of VIEW_OPTIONS) viewDefaults[key] = ui[key];
  prefs.set('viewDefaults', viewDefaults);
  render();
});
$('view-open-settings').addEventListener('click', () => {
  $('view-menu').hidePopover();
  openSettings('appearance', 'general');
});
// Settings → Appearance → General: the library's defaults. A change shows at once, as well as at the next start.
$('settings-body').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-value]');
  const key = button?.closest('[data-view-default]')?.dataset.viewDefault;
  if (!key) return;
  viewDefaults[key] = button.dataset.value;
  prefs.set('viewDefaults', viewDefaults);
  if (key !== 'startView') ui[key] = button.dataset.value;
  render();
});
// Settings → Appearance → General → Sidebar. The spacing is also the switch in the sidebar.
$('sidebar-settings').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-value]');
  const key = button?.closest('[data-sidebar-setting]')?.dataset.sidebarSetting;
  if (!key || ui[key] === button.dataset.value) return;
  ui[key] = button.dataset.value;
  prefs.set(key, ui[key]);
  render();
});
// Settings → Appearance → General → Reading: for the next note opened.
$('zoom-default').addEventListener('click', (event) => {
  const value = event.target.closest('button[data-value]')?.dataset.value;
  if (!value) return;
  if (value !== 'size') setZoomDefault(value);
  else if (typeof zoomDefault !== 'number') setZoomDefault(1);
  renderZoomDefault();
});
$('pages-view').addEventListener('click', (event) => {
  const value = event.target.closest('button[data-value]')?.dataset.value;
  if (!value) return;
  ui.openInGrid = value === 'grid';
  prefs.set('readerGrid', ui.openInGrid);
  if (value !== 'grid') {
    ui.railOpen = value === 'sidebar'; // the same as the reader's sidebar button
    prefs.set('readerRail', ui.railOpen);
  }
  renderSettings();
});
$('side-panel').addEventListener('change', () => {
  ui.panelOpen = $('side-panel').checked;
  prefs.set('readerPanel', ui.panelOpen);
});
$('zoom-size').addEventListener('change', () => {
  setZoomDefault(Number($('zoom-size').value));
  renderZoomDefault();
});
$('show-tags').addEventListener('change', () => setTagsOn($('show-tags').checked));
$('tags-backups').addEventListener('click', () => api.setFlag('rmdocBackups', true));
$('tree-lines').addEventListener('change', () => {
  ui.treeLines = $('tree-lines').checked;
  prefs.set('treeLines', ui.treeLines);
  render();
});
$('pager-prev').addEventListener('click', () => turnPage(-1));
$('pager-next').addEventListener('click', () => turnPage(1));
$('select-all').addEventListener('change', () => {
  if ($('select-all').checked) shown.forEach((d) => selected.add(d.id));
  else shown.forEach((d) => selected.delete(d.id));
  render();
});
$('select-toggle').addEventListener('click', () => {
  const all = shown.length > 0 && shown.every((d) => selected.has(d.id));
  shown.forEach((d) => (all ? selected.delete(d.id) : selected.add(d.id)));
  render();
});
$('thumbs-selected').addEventListener('click', async () => {
  const docs = selectedNeedingThumbnails().map(({ id, name, modified }) => ({ id, name, modified }));
  if (!docs.length) return;
  const result = await api.fetchThumbnails(docs);
  if (result?.error) alert(result.error);
});
$('combine-selected').addEventListener('click', async () => {
  // In the order shown, then any selected notes that aren't shown.
  const ids = new Set([...shown.filter((d) => selected.has(d.id)).map((d) => d.id), ...selected]);
  const order = [...ids].map((id) => index?.docById.get(id)).filter(Boolean);
  const docs = order.filter((d) => d.modified).map((d) => ({ id: d.id, name: d.name, modified: d.modified }));
  if (docs.length < order.length) alert('Notes without a modified date can’t be combined; they’re left out.');
  const result = await api.combine(docs);
  if (result?.error) alert(result.error);
});
$('select-none').addEventListener('click', () => {
  selected.clear();
  render();
});

$('refresh').addEventListener('click', loadLibrary);
$('nav-settings').addEventListener('click', () => openSettings());
$('tree-density').addEventListener('click', (event) => {
  const density = event.target.closest('button[data-density]')?.dataset.density;
  if (!density || density === ui.treeDensity) return;
  ui.treeDensity = density;
  prefs.set('treeDensity', density);
  renderSidebar();
});
$('folder-filter').addEventListener('input', (event) => {
  ui.folderFilter = event.target.value;
  renderSidebar();
});
$('folder-filter').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    const folder = firstFolderMatch();
    if (!folder) return;
    if (ui.folderNav === 'explorer') clearFolderFilter(); // the explorer then shows where it is
    clearSearch();
    setView({ kind: 'folder', id: folder.id });
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation(); // not the reader's or the page's Esc
    if (event.target.value) {
      event.target.value = '';
      ui.folderFilter = '';
      renderSidebar();
    } else event.target.blur();
  }
});
$('sidebar-toggle').addEventListener('click', toggleSidebar);

/** The sidebar, full or folded into a strip of icons (⌘\ / Ctrl+\ switches). */
function applySidebar() {
  document.body.classList.toggle('sidebar-collapsed', ui.sidebarCollapsed);
  const label = ui.sidebarCollapsed ? 'Show the sidebar' : 'Fold the sidebar into icons';
  $('sidebar-toggle').setAttribute('aria-expanded', String(!ui.sidebarCollapsed));
  $('sidebar-toggle').setAttribute('aria-label', label);
  $('sidebar-toggle').title = `${label} (${MOD}\\)`;
}

function toggleSidebar() {
  ui.sidebarCollapsed = !ui.sidebarCollapsed;
  prefs.set('sidebarCollapsed', ui.sidebarCollapsed);
  applySidebar();
}
applySidebar();
$('nav-about').addEventListener('click', () => showPage('about'));

function showPage(page) {
  closeReader();
  ui.page = page;
  render();
}
for (const link of document.querySelectorAll('[data-link]')) {
  link.addEventListener('click', () => api.openLink(link.dataset.link));
}
for (const id of ['about-licenses', 'about-licenses-all']) {
  $(id).addEventListener('click', async () => {
    const result = await api.openLicenses();
    if (result?.error) alert(result.error);
  });
}
$('about-chromium').addEventListener('click', async () => {
  const result = await api.openChromiumLicenses();
  if (result?.error) alert(result.error);
});
$('welcome-ok').addEventListener('click', () => {
  welcomeClosed = true;
  renderWelcome();
  api.welcomeDone();
});
$('check').addEventListener('click', async () => {
  $('check').disabled = true;
  try {
    await api.checkNow();
  } finally {
    $('check').disabled = false;
  }
});
$('change-address').addEventListener('click', () => {
  openSettings('tablet');
  $('address').focus();
});

$('download-view').addEventListener('click', () => {
  const action = viewDownload();
  if (action && !action.empty) startDownload(action.request);
});
$('download-selected').addEventListener('click', () => {
  const targets = [...selected].map((id) => index?.docById.get(id)).filter(Boolean).map(noteTarget);
  startDownload({ targets });
});
$('stop').addEventListener('click', () => api.stopDownload());

for (const button of $('select-mode').querySelectorAll('button')) {
  button.addEventListener('click', () => {
    ui.selectMode = button.dataset.mode;
    prefs.set('selectMode', ui.selectMode);
    renderSelectMode();
  });
}

// "One" mode: a click on empty space clears the selection.
$('results').addEventListener('click', (event) => {
  if (ui.selectMode !== 'one' || !selected.size) return;
  if (event.target.closest('.note, tr, button, input, a, .folder-tile')) return;
  selected.clear();
  renderResults();
  renderDownloads();
});

$('upload').addEventListener('click', async () => {
  const result = await api.chooseUpload(uploadTarget());
  if (result?.error) alert(result.error);
  reportRejected(result?.rejected);
});

// Drag files onto the library to upload them: into the folder tile or sidebar folder they're
// dropped on, else into the folder that's open.
let dragDepth = 0;
let dropHighlight = null;
const draggingFiles = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files');

/** The folder under the pointer that takes dropped files ({ id, name, node }), if any. */
function dropFolderAt(target) {
  const node = target?.closest?.('[data-drop-folder]');
  return node ? { id: node.dataset.dropFolder || null, name: node.dataset.dropName, node } : null;
}

function highlightDrop(node) {
  if (dropHighlight === node) return;
  dropHighlight?.classList.remove('drop-here');
  dropHighlight = node;
  node?.classList.add('drop-here');
}

async function uploadDropped(event, folder) {
  const paths = [...event.dataTransfer.files].map((file) => api.pathForFile(file)).filter(Boolean);
  const result = await api.uploadFiles(paths, { id: folder.id, name: folder.name });
  if (result?.error) alert(result.error);
  reportRejected(result?.rejected);
}

$('library-view').addEventListener('dragenter', (event) => {
  if (!draggingFiles(event) || !canDownload()) return;
  event.preventDefault();
  dragDepth += 1;
  $('drop-overlay').hidden = false;
});
$('library-view').addEventListener('dragover', (event) => {
  if (!draggingFiles(event) || !canDownload()) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
  const folder = dropFolderAt(event.target);
  highlightDrop(folder?.node ?? null);
  $('drop-overlay').classList.toggle('on-folder', Boolean(folder)); // let the folder's highlight show
  $('drop-title').textContent = `Drop to upload to \u201c${(folder ?? uploadTarget()).name}\u201d`;
});
$('library-view').addEventListener('dragleave', (event) => {
  if (!draggingFiles(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    $('drop-overlay').hidden = true;
    highlightDrop(null);
  }
});
$('library-view').addEventListener('drop', async (event) => {
  if (!draggingFiles(event)) return;
  event.preventDefault();
  dragDepth = 0;
  $('drop-overlay').hidden = true;
  highlightDrop(null);
  if (!canDownload()) return;
  uploadDropped(event, dropFolderAt(event.target) ?? uploadTarget());
});

// The sidebar: "All notes" (the top level) and every folder in the tree take drops too.
const sidebarNav = document.querySelector('.sidebar-nav');
sidebarNav.addEventListener('dragover', (event) => {
  if (!draggingFiles(event)) return;
  const folder = library && canDownload() ? dropFolderAt(event.target) : null;
  highlightDrop(folder?.node ?? null);
  event.preventDefault();
  event.dataTransfer.dropEffect = folder ? 'copy' : 'none';
});
sidebarNav.addEventListener('dragleave', (event) => {
  if (!sidebarNav.contains(event.relatedTarget)) highlightDrop(null);
});
sidebarNav.addEventListener('drop', (event) => {
  if (!draggingFiles(event)) return;
  event.preventDefault();
  highlightDrop(null);
  const folder = library && canDownload() ? dropFolderAt(event.target) : null;
  if (folder) uploadDropped(event, folder);
});
// Files dropped anywhere else must not navigate the window to them.
window.addEventListener('dragover', (event) => event.preventDefault());
window.addEventListener('drop', (event) => {
  event.preventDefault();
  highlightDrop(null);
});
$('activity-open').addEventListener('click', () => api.showResult());
$('activity-dismiss').addEventListener('click', () => {
  dismissedResultAt = current.lastResult?.at ?? null;
  renderActivity();
});

api.themes().then((result) => {
  themes = result.themes ?? null;
  themeGroups = result.groups ?? [];
  applyTheme();
  renderAppearance();
});
api.getState().then(onState);
api.onState(onState);
