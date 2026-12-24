'use strict';

if (typeof require('electron') === 'string') {
  // Electron is running as plain Node (some IDE terminals export ELECTRON_RUN_AS_NODE=1).
  console.error('Electron APIs unavailable: unset ELECTRON_RUN_AS_NODE and run `npm start` again.');
  process.exit(1);
}

const crypto = require('node:crypto');
const { createWriteStream } = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, powerMonitor, protocol, safeStorage, screen, shell, systemPreferences } = require('electron');

const { RemarkableClient, DEFAULT_BASE_URL, UPLOAD_TYPES, normalizeAddress } = require('./src/remarkable');
const { exportDocuments, fetchPdf, savedCopies, savedFile, savedDetails, localLibrary, markGoneFromTablet, moveBackups } = require('./src/sync');
const { sanitizeFileName } = require('./src/sanitize');
const { Config, FLAGS, SYNC_MINUTES } = require('./src/config');
const { windowBounds, MIN_SIZE } = require('./src/windowstate');
const vault = require('./src/vault');
const { PlainStore, EncryptedStore, backupLocation, convertFolder, BACKUPS_DIR, VERSIONS_DIR } = require('./src/store');
const applock = require('./src/applock');
const { TextIndex } = require('./src/textindex');
const { TagIndex } = require('./src/tags');
const { combinePdfs } = require('./src/combine');
const { parseAnnotations, annotatePdf } = require('./src/annotate');
const { THEMES, GROUPS, themeById } = require('./src/themes');
const { SyncCancelledError, isCancelled, isNetworkError, describeError } = require('./src/errors');

// Only while the window is open, and paused during downloads. Nothing is downloaded unless the
// user clicks Download, or turned on "Download everything when the tablet connects" or "Keep in
// sync while connected".
const STATUS_INTERVAL_MS = 3000;
const { version: APP_VERSION } = require('./package.json');

// What the About page, the welcome dialog and the macOS About panel say.
const ABOUT = {
  tagline: 'Free and open source (MIT). Developed by Dimitrios T. (FlosForge.eu).',
  trademark:
    'reMarkable is a trademark of reMarkable AS. FlosForge ArEm Buddy is an independent project and is not affiliated with, endorsed by or sponsored by reMarkable AS.',
};
// The only pages the app opens in the browser.
const LINKS = {
  flosforge: 'https://flosforge.eu',
  source: 'https://github.com/dimitriostzr/flosforge-arem-rm-tablet-helper',
};

const RENDERER_DIR = path.join(__dirname, 'renderer');
const RENDERER_URL = pathToFileURL(RENDERER_DIR + path.sep).href;
const PRELOAD = path.join(RENDERER_DIR, 'preload.js');
// See scripts/make-icons.mjs: edge to edge for Linux/Windows; on Apple's grid for the Dock.
const APP_ICON = path.join(__dirname, 'resources', 'icon.png');
const DOCK_ICON = path.join(__dirname, 'resources', 'icon-macos.png');

const client = new RemarkableClient();
let tabletAddress = DEFAULT_BASE_URL; // effective address; set from config at startup
let config;
let textIndex; // text inside notes with a PDF here, for search (userData/text)
let tagIndex; // tags in the .rmdoc backups (userData/tags)
// "Download everything when the tablet connects": armed until it has run for this connection.
let autoDownloadArmed = true;
// Thumbnails from the tablet (GET /thumbnail/{ID}): null until one answers, false if the
// firmware has none. Reset when the address changes.
let tabletThumbs = { supported: null, misses: 0 };

const state = {
  status: 'checking', // 'checking' | 'ok' | 'busy' | 'offline' (see RemarkableClient.probe)
  // { kind: 'download' | 'sync' | 'thumbnails' | 'upload' | 'combine' | 'encrypt' | 'decrypt' | 'move-backups',
  //   phase: 'listing' | 'downloading' | 'combining' | 'converting', current, total, name, stopping }
  job: null,
  reading: null, // { id, name, startedAt } while a note is exported for the reader
  lastResult: null, // { ok, summary?, error?, destination, at }
  locked: false, // the app lock is showing
  libraryStamp: 0, // goes up when "Keep in sync" finds the tablet's library changed
  lastSyncAt: null, // when "Keep in sync" last checked the tablet
};

// The notes folder's encryption (see src/vault.js). header: its .arem-vault.json, null if the
// folder isn't encrypted; folderKey/fileKey: while it's unlocked; error: a header that can't be
// read (the folder is then treated as locked, never as unencrypted).
let vaultState = { header: null, folderKey: null, fileKey: null, error: null };

let mainWindow = null;
let statusTimer = null;
let jobAbort = null;
let readAbort = null;
// PDFs handed to the reader (the only ones it may read or open externally) -> the note's name.
const readablePaths = new Map();
let stopRequested = false;
let quitConfirmed = false;

// Last line of defence: log instead of letting Electron show a crash dialog.
process.on('unhandledRejection', (reason) => console.error('[unhandledRejection]', reason));
process.on('uncaughtException', (err) => console.error('[uncaughtException]', err));

// ---------------------------------------------------------------------------
// State shared with the pages

function snapshot() {
  return {
    status: state.status,
    job: state.job,
    lastResult: state.lastResult,
    tabletAddress,
    defaultAddress: DEFAULT_BASE_URL,
    isDefaultAddress: tabletAddress === DEFAULT_BASE_URL,
    destination: config?.destination ?? '',
    destinationDisplay: displayPath(config?.destination ?? ''),
    appearance: config?.appearance ?? { mode: 'system', theme: 'ink', darkPages: 'notebooks' },
    version: APP_VERSION,
    problem: state.status === 'ok' ? null : client.lastProblem ?? null, // why the last check failed
    showWelcome: config ? !config.data.welcomed : false,
    skipUnchanged: config?.skipUnchanged ?? true,
    rmdocBackups: config?.rmdocBackups ?? false,
    backupsFolder: backupsSnapshot(),
    keepVersions: config?.keepVersions ?? false,
    autoDownload: config?.autoDownload ?? false,
    autoSync: config?.autoSync ?? false,
    autoSyncMinutes: config?.autoSyncMinutes ?? 5,
    rememberWindow: config?.rememberWindow ?? true,
    syncMinutesChoices: SYNC_MINUTES,
    lastSyncAt: state.lastSyncAt,
    libraryStamp: state.libraryStamp,
    tablets: config?.tablets ?? [],
    tabletName: config?.tablets.find((t) => t.address === tabletAddress)?.name ?? null,
    reading: state.reading,
    annotatedUploads: annotatedUploads.map(({ token, name, folder, status, error }) => ({ token, name, folder: folder.name, status, error })),
    locked: state.locked,
    lock: lockSnapshot(),
    vault: vaultSnapshot(),
  };
}

/** Where .rmdoc backups go: { choice: 'beside' | 'subfolder' | 'custom', path, display }. */
function backupsSnapshot() {
  const destDir = config?.destination ?? '';
  const { dir, prefix } = backupLocation(destDir, config?.backupsFolder);
  const folder = dir ?? path.join(destDir, prefix.slice(0, -1));
  const choice = !prefix ? 'beside' : prefix === `${BACKUPS_DIR}/` ? 'subfolder' : 'custom';
  return { choice, path: folder, display: displayPath(folder) };
}

function lockSnapshot() {
  const lock = config?.lock;
  return {
    enabled: Boolean(lock?.passcode),
    touchId: Boolean(lock?.touchId && canTouchId()),
    touchIdAvailable: canTouchId(),
    idleMinutes: lock?.idleMinutes ?? 5,
    onSleep: lock?.onSleep ?? true,
    minPasscode: applock.MIN_PASSCODE,
  };
}

function vaultSnapshot() {
  const { header, folderKey, error } = vaultState;
  return {
    enabled: Boolean(header) || Boolean(error),
    unlocked: Boolean(folderKey),
    names: header?.names ?? null,
    status: header?.status ?? null, // 'encrypting' | 'ready' | 'decrypting'
    error,
    remembered: Boolean(header && config?.rememberedKey(header.id)),
    canRemember: canRemember(),
    minPassword: vault.MIN_PASSWORD,
  };
}

function displayPath(p) {
  const home = app.getPath('home');
  return p === home || p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p;
}

function broadcast() {
  const snap = snapshot();
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('state', snap);
}

function setStatus(status) {
  if (status === state.status) return;
  state.status = status;
  const why = status === 'ok' ? '' : ` (${client.lastProblem ?? 'no detail'})`;
  console.log(`${new Date().toISOString()} Tablet ${status} at ${tabletAddress}${why}`);
  if (status === 'offline') autoDownloadArmed = true; // unplugged: the next connect counts again
  broadcast();
  if (status === 'ok') {
    if (flushAnnotatedUploads()) return; // the user asked for these; a download or sync waits its turn
    maybeAutoDownload();
    scheduleSync(SYNC_FIRST_DELAY_MS);
  } else {
    scheduleSync(); // stops it
  }
}

/** Downloads everything once per connection, if that's turned on in Settings. */
function maybeAutoDownload() {
  if (!autoDownloadArmed || !config?.autoDownload || state.job || state.reading || notesBlocked()) return;
  autoDownloadArmed = false;
  console.log('Tablet connected: downloading everything (Download everything when the tablet connects)');
  launch(() => runDownload({ all: true, skipUnchanged: config.skipUnchanged, auto: true }));
}

// ---------------------------------------------------------------------------
// Jobs, and "Keep in sync while connected"

let currentJob = null; // the running job's promise

/** Starts a job (one of the run*Job functions) and keeps its promise, to wait for it. */
function launch(run) {
  const job = run();
  currentJob = job;
  job.finally(() => {
    if (currentJob === job) currentJob = null;
  });
  return job;
}

/**
 * The user wants the tablet (open, download, upload…): a background sync gives way. Listing
 * is abandoned; a notebook being downloaded is finished first (see Stop).
 */
async function yieldSync() {
  if (state.job?.kind !== 'sync') return;
  stopRequested = true;
  if (state.job.phase === 'listing') jobAbort?.abort(new SyncCancelledError());
  setJob({ ...state.job, stopping: true });
  await currentJob?.catch(() => {});
}

const SYNC_FIRST_DELAY_MS = 5000; // after connecting, let the library load first
const SYNC_RETRY_MS = 30000; // something else was running: try again soon
let syncTimer = null;

/** (Re)starts the sync timer: delayMs, or the interval from Settings. Stops it when it can't run. */
function scheduleSync(delayMs) {
  clearTimeout(syncTimer);
  syncTimer = null;
  if (!mainWindow || !config?.autoSync || state.status !== 'ok') return;
  syncTimer = setTimeout(autoSync, delayMs ?? config.autoSyncMinutes * 60000);
}

async function autoSync() {
  syncTimer = null;
  if (!config.autoSync || state.status !== 'ok') return;
  if (state.job || state.reading || notesBlocked()) return scheduleSync(SYNC_RETRY_MS);
  await launch(() => runDownload({ all: true, skipUnchanged: true, auto: 'sync' }));
  scheduleSync();
}

// What the window last got from tablet:library, or a sync listed since: { address, library, signature }.
let latestLibrary = null;

const librarySignature = (lib) =>
  crypto
    .createHash('sha1')
    .update(JSON.stringify([lib.folders.map((f) => [f.id, f.name, f.parentId]), lib.docs.map((d) => [d.id, d.name, d.parentId, d.modified, d.favorite, d.fileType, d.lastPage])]))
    .digest('hex');

/** Keeps the library; with `notify`, tells the window if it changed (it then reloads it). */
function rememberLibrary(lib, { notify = false } = {}) {
  const signature = librarySignature(lib);
  const changed = latestLibrary?.address === tabletAddress && latestLibrary.signature !== signature;
  latestLibrary = { address: tabletAddress, library: lib, signature };
  if (notify && changed) state.libraryStamp += 1;
}

/**
 * After a full listing: notes downloaded here but deleted on the tablet leave the offline list
 * (their PDFs stay). One at a time, and never while another job uses the notes folder; a
 * download waits for it (see runDownload).
 */
let markingGone = Promise.resolve();
let goneCheckAfterJob = null; // a listing that came in while a job had the notes folder
const JOBS_OUTSIDE_NOTES = ['thumbnails', 'upload']; // these don't touch the saved notes' list

function recordTabletNotes(lib, { inSync = false } = {}) {
  markingGone = markingGone.then(async () => {
    if (notesBlocked()) return;
    if (state.job && !inSync && !JOBS_OUTSIDE_NOTES.includes(state.job.kind)) {
      goneCheckAfterJob = lib; // setJob(null) runs it
      return;
    }
    try {
      const changed = await markGoneFromTablet(notesStore(), lib.docs.map((d) => d.id));
      if (changed) console.log(`Saved notes no longer or again on the tablet: ${changed}`);
    } catch (err) {
      console.error('Could not note which saved notes left the tablet', err);
    }
  });
  return markingGone;
}

/**
 * The notes a sync should download: new on the tablet, changed since their copy here
 * (modified, renamed or moved), or whose copy is gone. Notes without a modified date can't be
 * compared, so a sync leaves them to Download.
 */
async function notesToSync(store, docs) {
  const manifest = await store.loadManifest();
  const current = await savedCopies(store, docs);
  return docs.filter((d) => {
    if (!d.modified) return false;
    const entry = manifest.docs[d.id];
    const sameFolders = JSON.stringify(entry?.folders ?? null) === JSON.stringify(d.folders);
    return !current.has(d.id) || entry.name !== d.name || !sameFolders;
  });
}

// ---------------------------------------------------------------------------
// Connection status

/** Probes the tablet now. Resolves to the status; never rejects. */
async function checkStatus() {
  // During a download the tablet is busy exporting; probing would only slow it down.
  if (state.job || state.reading) return state.status;
  const probedAddress = tabletAddress;
  let status = await client.probe();
  // One slow answer right after a good one is usually the tablet's wake quirk (see Waker):
  // confirm before telling the user it isn't responding.
  if (status === 'busy' && state.status === 'ok') status = await client.probe();
  // Ignore a result that raced with an address change.
  if (probedAddress === tabletAddress) setStatus(status);
  return state.status;
}

function startStatusChecks() {
  clearTimeout(statusTimer);
  let checks = 0;
  const tick = async () => {
    const started = Date.now();
    try {
      await checkStatus();
      // The first few checks are logged in full, to diagnose connection problems from a log.
      if (++checks <= 5) console.log(`${new Date().toISOString()} check ${checks}: ${state.status} in ${Date.now() - started} ms${client.lastProblem ? ` (${client.lastProblem})` : ''}`);
    } catch (err) {
      console.error('Connection check failed', err); // must not stop the checks
    }
    if (mainWindow) statusTimer = setTimeout(tick, Math.max(0, STATUS_INTERVAL_MS - (Date.now() - started)));
  };
  tick();
}

// ---------------------------------------------------------------------------
// Downloads

function setJob(job) {
  state.job = job;
  broadcast();
  if (!job) {
    setImmediate(flushAnnotatedUploads); // after the job's own clean-up
    if (goneCheckAfterJob) recordTabletNotes(goneCheckAfterJob);
    goneCheckAfterJob = null;
  }
}

/**
 * request: { all: true } for the whole tablet, or { targets: [{ type, id, name, folders,
 * modified }] } where a folder target means everything inside it. auto: true for "Download
 * everything when the tablet connects", 'sync' for "Keep in sync while connected" (lists the
 * whole tablet, downloads only what's new or changed, and says nothing unless it saved
 * something or something failed).
 */
async function runDownload({ all, targets, skipUnchanged, auto = false }) {
  const destDir = config.destination;
  const syncing = auto === 'sync';
  // The default (Google Drive or Documents) is fixed by the first download, so it can't move
  // later, e.g. on a day Google Drive isn't running, and split the downloads in two.
  if (!config.data.destination) await config.setDestination(destDir).catch(() => {});
  stopRequested = false;
  jobAbort = new AbortController();
  const signal = jobAbort.signal;
  setJob({ kind: syncing ? 'sync' : 'download', phase: 'listing', current: 0, total: 0, name: null, stopping: false });

  try {
    const store = notesStore();
    const docs = [];
    await markingGone;
    if (syncing) {
      const lib = await client.library(signal);
      rememberLibrary(lib, { notify: true });
      await recordTabletNotes(lib, { inSync: true });
      docs.push(...(await notesToSync(store, lib.docs)));
      state.lastSyncAt = Date.now();
      if (!docs.length || stopRequested) return;
    } else if (all) {
      docs.push(...(await client.listDocuments(signal)));
    } else {
      for (const target of targets) {
        if (stopRequested) break;
        if (target.type === 'folder') {
          const folders = [...target.folders, target.name];
          docs.push(...(await client.listDocuments(signal, { folderId: target.id, folders })));
        } else {
          const { id, name, folders, modified, fileType, favorite } = target;
          docs.push({ id, name, folders, modified, fileType, favorite });
        }
      }
    }

    const summary = await exportDocuments({
      client,
      store,
      docs,
      signal,
      skipUnchanged,
      keepVersions: config.keepVersions,
      rmdoc: config.rmdocBackups,
      shouldStop: () => stopRequested,
      onProgress: (progress) => setJob({ ...state.job, phase: 'downloading', ...progress }),
    });
    console.log(syncing ? 'Sync finished' : 'Download finished', { ...summary, destination: destDir });
    if (!syncing || summary.downloaded || summary.failed.length) {
      state.lastResult = { kind: 'download', ok: true, summary, destination: destDir, auto, at: Date.now() };
    }
  } catch (err) {
    // A sync that loses the tablet says nothing: the connection status shows that.
    if (!isCancelled(err) && !(syncing && isNetworkError(err))) {
      console.error(syncing ? 'Sync failed' : 'Download failed', err);
      state.lastResult = { kind: 'download', ok: false, error: describeError(err), summary: err.summary, destination: destDir, auto, at: Date.now() };
    }
  } finally {
    jobAbort = null;
    setJob(null);
    checkStatus();
  }
}

/**
 * Exports the PDFs of these notes ({ id, name, modified }) into the reader's preview cache, so
 * the window can draw their thumbnails. Not a download: nothing goes to the save-to folder.
 * Notes that already have a current PDF here (downloaded or cached) are skipped.
 */
async function runThumbnailJob(docs) {
  stopRequested = false;
  jobAbort = new AbortController();
  const signal = jobAbort.signal;
  const summary = { total: docs.length, downloaded: 0, unchanged: 0, failed: [], stopped: false };
  setJob({ kind: 'thumbnails', phase: 'downloading', current: 0, total: docs.length, name: null, stopping: false });
  try {
    const saved = await savedHere(docs);
    for (const [index, doc] of docs.entries()) {
      if (stopRequested) {
        summary.stopped = true;
        break;
      }
      setJob({ ...state.job, current: index + 1, name: doc.name });
      if (saved.has(doc.id) || (await cachedPreview(doc))) {
        summary.unchanged += 1;
        continue;
      }
      try {
        await fetchPreview(doc, signal);
        summary.downloaded += 1;
      } catch (err) {
        if (isCancelled(err)) throw err;
        if (isNetworkError(err) && !(await client.isReachable())) throw err; // the tablet went away
        summary.failed.push({ id: doc.id, name: doc.name, error: describeError(err) });
      }
    }
    console.log('Thumbnails fetched', summary);
    state.lastResult = { kind: 'thumbnails', ok: true, summary, at: Date.now() };
  } catch (err) {
    if (!isCancelled(err)) {
      console.error('Fetching thumbnails failed', err);
      state.lastResult = { kind: 'thumbnails', ok: false, error: describeError(err), summary, at: Date.now() };
    }
  } finally {
    jobAbort = null;
    setJob(null);
    checkStatus();
  }
}

/** Uploads files (absolute paths, already checked) into a folder ({ id, name }; id null = top level). */
async function runUploadJob(files, folder) {
  stopRequested = false;
  jobAbort = new AbortController();
  const signal = jobAbort.signal;
  const summary = { total: files.length, downloaded: 0, unchanged: 0, failed: [], stopped: false };
  setJob({ kind: 'upload', phase: 'downloading', current: 0, total: files.length, name: null, stopping: false });
  try {
    for (const [index, file] of files.entries()) {
      if (stopRequested) {
        summary.stopped = true;
        break;
      }
      const name = path.basename(file);
      setJob({ ...state.job, current: index + 1, name });
      try {
        await client.upload(file, folder.id, signal);
        summary.downloaded += 1; // "done" count, shared with the other jobs' summaries
      } catch (err) {
        if (isCancelled(err)) throw err;
        if (isNetworkError(err) && !(await client.isReachable())) throw err;
        summary.failed.push({ id: name, name, error: describeError(err) });
      }
    }
    console.log('Upload finished', { ...summary, folder: folder.name });
    state.lastResult = { kind: 'upload', ok: true, summary, folder: folder.name, at: Date.now() };
  } catch (err) {
    if (!isCancelled(err)) {
      console.error('Upload failed', err);
      state.lastResult = { kind: 'upload', ok: false, error: describeError(err), summary, folder: folder.name, at: Date.now() };
    }
  } finally {
    jobAbort = null;
    setJob(null);
    checkStatus();
  }
}

/**
 * A current PDF of each note ({ id, name, modified }): an earlier download, the reader's cache,
 * or a fresh export into that cache. Calls onNote(index, doc) before each.
 * Resolves to [{ doc, file }] and fills `failed`; rejects if the tablet goes away.
 */
async function pdfsFor(docs, { signal, failed, onNote = () => {} }) {
  const saved = await savedHere(docs);
  const found = [];
  for (const [index, doc] of docs.entries()) {
    if (stopRequested) break;
    onNote(index, doc);
    const existing = saved.get(doc.id) ?? (await cachedPreview(doc));
    if (existing) {
      found.push({ doc, file: existing });
      continue;
    }
    try {
      found.push({ doc, file: await fetchPreview(doc, signal) });
    } catch (err) {
      if (isCancelled(err)) throw err;
      if (isNetworkError(err) && !(await client.isReachable())) throw err;
      failed.push({ id: doc.id, name: doc.name, error: describeError(err) });
    }
  }
  return found;
}

/** Joins the PDFs of these notes, in this order, into one PDF at outPath. */
async function runCombineJob(docs, outPath) {
  stopRequested = false;
  jobAbort = new AbortController();
  const signal = jobAbort.signal;
  const summary = { total: docs.length, downloaded: 0, unchanged: 0, failed: [], stopped: false };
  const result = { kind: 'combine', file: outPath, fileDisplay: displayPath(outPath) };
  setJob({ kind: 'combine', phase: 'downloading', current: 0, total: docs.length, name: null, stopping: false });
  try {
    const parts = await pdfsFor(docs, {
      signal,
      failed: summary.failed,
      onNote: (index, doc) => setJob({ ...state.job, current: index + 1, name: doc.name }),
    });
    if (stopRequested) {
      // Stopped while getting the PDFs: nothing is written.
      state.lastResult = { ...result, ok: true, summary: { ...summary, stopped: true }, pages: 0, at: Date.now() };
      return;
    }
    setJob({ ...state.job, phase: 'combining', name: path.basename(outPath) });
    const { pages, failed } = await combinePdfs(
      parts.map(({ doc, file }) => ({ file, name: doc.name })),
      outPath,
      { title: path.basename(outPath, '.pdf'), read: readNoteBytes }
    );
    summary.failed.push(...failed);
    summary.downloaded = parts.length - failed.length;
    console.log('Combined', { ...summary, pages, file: outPath });
    state.lastResult = { ...result, ok: true, summary, pages, at: Date.now() };
  } catch (err) {
    if (!isCancelled(err)) {
      console.error('Combining failed', err);
      state.lastResult = { ...result, ok: false, error: describeError(err), summary, at: Date.now() };
    }
  } finally {
    jobAbort = null;
    setJob(null);
    checkStatus();
  }
}

/** Saves the tablet's own log (GET /log.txt) where the user picks, with a short header. */
async function saveTabletLog(parentWindow) {
  const blocked = uploadBlocked();
  if (blocked) return { error: blocked };
  const today = new Date().toISOString().slice(0, 10);
  const { canceled, filePath } = await dialog.showSaveDialog(parentWindow, {
    title: 'Save the tablet log',
    defaultPath: path.join(app.getPath('downloads'), `reMarkable log ${today}.txt`),
    filters: [{ name: 'Text', extensions: ['txt'] }],
  });
  if (canceled || !filePath) return {};
  const header = [
    `FlosForge ArEm Buddy ${APP_VERSION} on ${process.platform} ${process.getSystemVersion?.() ?? ''}`,
    `Tablet address: ${tabletAddress}`,
    `Saved: ${new Date().toISOString()}`,
    '',
    '',
  ].join('\n');
  const tmp = `${filePath}.part`;
  const log = await client.openLog();
  try {
    await fsp.writeFile(tmp, header);
    await pipeline(log.stream, new Transform({ transform: (chunk, _enc, done) => (log.onChunk(), done(null, chunk)) }), createWriteStream(tmp, { flags: 'a' }));
    await fsp.rename(tmp, filePath);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  } finally {
    log.done();
  }
  shell.showItemInFolder(filePath);
  return { saved: displayPath(filePath) };
}

// PNG export from the reader: the window draws each page and sends it; it's written into the
// folder picked in the dialog (and nowhere else).
let pngExport = null; // { token, dir, base }

async function choosePngFolder(parentWindow, name) {
  const { canceled, filePaths } = await dialog.showOpenDialog(parentWindow, {
    title: 'Choose a folder for the PNGs',
    buttonLabel: 'Export Here',
    defaultPath: app.getPath('downloads'),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (canceled || !filePaths[0]) return {};
  const base = sanitizeFileName(String(name).replace(/\.pdf$/i, ''));
  pngExport = { token: crypto.randomUUID(), dir: filePaths[0], base, first: null };
  return { token: pngExport.token, dir: displayPath(filePaths[0]) };
}

async function writePngPage(token, page, total, bytes) {
  if (!pngExport || token !== pngExport.token) throw new Error('Choose a folder first');
  const pad = String(total).length;
  const file = path.join(pngExport.dir, `${pngExport.base} - page ${String(page).padStart(pad, '0')}.png`);
  await fsp.writeFile(file, bytes);
  pngExport.first ??= file;
  return {};
}

/** Keeps only regular files of a type the tablet accepts. */
async function uploadable(paths) {
  const files = [];
  const rejected = [];
  for (const file of Array.isArray(paths) ? paths.slice(0, 500) : []) {
    if (typeof file !== 'string' || !path.isAbsolute(file)) continue;
    const ext = path.extname(file).slice(1).toLowerCase();
    const stat = await fsp.stat(file).catch(() => null);
    if (stat?.isFile() && UPLOAD_TYPES[ext]) files.push(file);
    else rejected.push(path.basename(file));
  }
  return { files, rejected };
}

function parseFolder(folder) {
  const id = folder?.id === null || isNoteId(folder?.id) ? folder.id : undefined;
  if (id === undefined) throw new Error('Bad folder');
  return { id, name: typeof folder.name === 'string' && folder.name.length < 1000 ? folder.name : 'My files' };
}

function uploadBlocked() {
  if (state.job) return 'Wait for the current job to finish.';
  if (state.reading) return 'Wait for the note you opened to finish exporting.';
  if (state.status !== 'ok') return 'The tablet is not connected.';
  return null;
}

/**
 * Annotated PDFs for the tablet ({ token, file, name, folder, status, error }), in the order
 * they were saved. status: 'local' (kept on this computer only; can still be sent), 'waiting'
 * (goes up as soon as the tablet is free), 'uploading', 'done' or 'failed'. The files live in
 * the temp folder, so a copy that's still waiting is lost on quit (the close dialog says so).
 */
const annotatedUploads = [];

/** Sends the waiting annotated PDFs for one folder, if the tablet is free; true if it started. */
function flushAnnotatedUploads() {
  const waiting = annotatedUploads.filter((u) => u.status === 'waiting');
  if (!waiting.length || uploadBlocked()) return false;
  const folder = waiting[0].folder;
  const batch = waiting.filter((u) => u.folder.id === folder.id);
  for (const u of batch) {
    u.status = 'uploading';
    u.error = null;
  }
  launch(async () => {
    await runUploadJob(
      batch.map((u) => u.file),
      folder
    );
    const result = state.lastResult;
    for (const u of batch) {
      const failed = result?.kind === 'upload' && result.summary?.failed.find((f) => f.id === path.basename(u.file));
      if (result?.kind === 'upload' && result.ok && !failed && !result.summary.stopped) u.status = 'done';
      else if (result?.kind === 'upload' && result.summary?.stopped && !failed) u.status = 'local'; // Stop: the user sends it again
      else {
        u.status = 'failed';
        u.error = failed?.error ?? (result?.kind === 'upload' ? result.error : null) ?? 'The upload was interrupted.';
      }
    }
    broadcast();
  });
  return true;
}

/** Puts an annotated PDF in line for the tablet; it goes up now if the tablet is free. */
function queueAnnotatedUpload(entry) {
  entry.status = 'waiting';
  entry.error = null;
  broadcast();
  flushAnnotatedUploads();
}

/** Validates what the page sent; returns a clean request or throws. */
function parseDownloadRequest(request) {
  const skipUnchanged = request?.skipUnchanged !== false;
  if (request?.all === true) return { all: true, skipUnchanged };
  const isString = (v) => typeof v === 'string' && v.length > 0 && v.length < 1000;
  const targets = Array.isArray(request?.targets) ? request.targets : [];
  const clean = targets
    .filter((t) => (t?.type === 'folder' || t?.type === 'notebook') && isString(t.id) && isString(t.name))
    .map((t) => ({
      type: t.type,
      id: t.id,
      name: t.name,
      folders: Array.isArray(t.folders) ? t.folders.filter(isString) : [],
      modified: isString(t.modified) ? t.modified : null,
      fileType: isString(t.fileType) && t.fileType.length < 20 ? t.fileType : undefined,
      favorite: typeof t.favorite === 'boolean' ? t.favorite : undefined,
    }));
  if (!clean.length) throw new Error('Nothing selected');
  return { targets: clean, skipUnchanged };
}

// ---------------------------------------------------------------------------
// Reading a note in the app

/**
 * The reader's export cache: previews/<id>/<note name>.pdf (the file name shows in "Open in PDF
 * app"), and note.json (its version). With the notes folder encrypted: note.pdf.arem, and the
 * version is encrypted too (see writeCache).
 */
function previewPaths(doc) {
  const dir = path.join(app.getPath('userData'), 'previews', doc.id);
  const name = cacheKey() ? `note.pdf${vault.SUFFIX}` : `${sanitizeFileName(String(doc.name).replace(/\.pdf$/i, ''))}.pdf`;
  return { pdf: path.join(dir, name), meta: path.join(dir, 'note.json') };
}

/** The cached export of this version of the note, if there is one. */
async function cachedPreview(doc) {
  const { pdf, meta } = previewPaths(doc);
  const cached = await readCache(meta)
    .then((bytes) => JSON.parse(bytes.toString('utf8')))
    .catch(() => null);
  const current = cached && doc.modified && cached.modified === doc.modified && cached.name === doc.name;
  return current && (await fsp.stat(pdf).catch(() => null)) ? pdf : null;
}

/** Exports the note from the tablet into the reader's cache. Resolves to the PDF's path. */
async function fetchPreview(doc, signal) {
  const { pdf, meta } = previewPaths(doc);
  const key = cacheKey();
  await fetchPdf({ client, id: doc.id, filePath: pdf, signal, seal: key ? { fileKey: key, tempDir: vaultTempDir() } : undefined });
  await writeCache(meta, JSON.stringify({ modified: doc.modified, name: doc.name }));
  return pdf;
}

/** Current saved copies of these notes (id -> file), or none if the folder can't be read. */
async function savedHere(docs) {
  try {
    return await savedCopies(notesStore(), docs);
  } catch {
    return new Map();
  }
}

/**
 * Finds or makes a PDF of one notebook for the in-app reader: the copy from an earlier
 * download if it's current, else a cached export, else a fresh export from the tablet.
 */
async function openNote(doc) {
  const ready = (file, source) => {
    readablePaths.set(file, doc.name);
    return { path: file, source };
  };

  const saved = (await savedHere([doc])).get(doc.id);
  if (saved) return ready(saved, 'saved');
  const cached = await cachedPreview(doc);
  if (cached) return ready(cached, 'cache');

  readAbort?.abort(new SyncCancelledError()); // only one note at a time
  const controller = new AbortController();
  readAbort = controller;
  state.reading = { id: doc.id, name: doc.name, startedAt: Date.now() };
  broadcast();
  try {
    return ready(await fetchPreview(doc, controller.signal), 'tablet');
  } catch (err) {
    if (isCancelled(err)) return { cancelled: true };
    console.error('Opening note failed', err);
    return { error: describeError(err) };
  } finally {
    if (readAbort === controller) {
      readAbort = null;
      state.reading = null;
      broadcast();
      checkStatus();
      flushAnnotatedUploads();
    }
  }
}

/**
 * With no tablet to ask: whatever copy of the note this computer has, even an older version.
 * `outdated` when the tablet last listed another version than the copy's.
 */
async function openNoteOffline(doc) {
  let found = null;
  try {
    found = await savedFile(notesStore(), doc.id);
  } catch {
    // can't read the folder: try the reader's cache
  }
  if (!found) {
    const { pdf, meta } = previewPaths(doc);
    const cached = await readCache(meta)
      .then((bytes) => JSON.parse(bytes.toString('utf8')))
      .catch(() => null);
    if (cached && (await fsp.stat(pdf).catch(() => null))) found = { file: pdf, modified: cached.modified ?? null };
  }
  if (!found) return { error: 'it isn’t saved on this computer, and the tablet is not connected' };
  readablePaths.set(found.file, doc.name);
  const outdated = Boolean(doc.modified && found.modified && doc.modified !== found.modified);
  return { path: found.file, source: 'saved', outdated };
}

// ---------------------------------------------------------------------------
// Thumbnails: page 1 of notes that have a current PDF on this computer. The window draws
// them with pdf.js; they're stored per note version (id + modified), with the page count.

const isNoteId = (id) => typeof id === 'string' && /^[\w-]{1,100}$/.test(id);
const thumbDir = () => path.join(app.getPath('userData'), 'thumbnails');
const thumbBase = (doc) =>
  path.join(thumbDir(), `${doc.id}-${crypto.createHash('sha1').update(String(doc.modified)).digest('hex').slice(0, 12)}`);

const TABLET_THUMB_TYPES = ['png', 'jpeg', 'webp'];

/** The thumbnail the tablet gave for this version of the note, if there is one. */
async function tabletThumbFile(doc) {
  for (const type of TABLET_THUMB_TYPES) {
    const file = `${thumbBase(doc)}-tablet.${type}`;
    if (await cacheExists(file)) return file;
  }
  return null;
}

/**
 * For each note ({ id, name, modified }), what this computer has for this version:
 *   thumb, pages   a thumbnail drawn from its PDF (pages: the page count)
 *   thumb, tablet  else, the tablet's own thumbnail
 *   pdf            a current PDF, when there's still a thumbnail to draw or text to index
 *   indexed        its text is in the search index
 * Notes with none of these are left out.
 */
async function localNotes(docs) {
  const saved = await savedHere(docs);
  const notes = {};
  await Promise.all(
    docs.map(async (doc) => {
      if (!doc.modified) return; // no way to tell versions apart
      const base = thumbBase(doc);
      const note = {};
      const meta = await readCache(`${base}.json`)
        .then((bytes) => JSON.parse(bytes.toString('utf8')))
        .catch(() => null);
      if (meta && (await cacheExists(`${base}.webp`))) {
        Object.assign(note, { thumb: cacheUrl(`${base}.webp`), pages: meta.pages ?? null });
      } else {
        const fromTablet = await tabletThumbFile(doc);
        if (fromTablet) Object.assign(note, { thumb: cacheUrl(fromTablet), tablet: true });
      }
      note.indexed = await textIndex.has(doc);
      if (!note.pages || !note.indexed) {
        const pdf = saved.get(doc.id) ?? (await cachedPreview(doc));
        if (pdf) {
          readablePaths.set(pdf, doc.name);
          note.pdf = pdf;
        }
      }
      if (note.thumb || note.pdf || note.indexed) notes[doc.id] = note;
    })
  );
  return notes;
}

/** Removes thumbnails of other versions of this note. */
async function dropStaleThumbnails(doc) {
  const keep = path.basename(thumbBase(doc));
  const stale = (await fsp.readdir(thumbDir()).catch(() => [])).filter((f) => f.startsWith(`${doc.id}-`) && !f.startsWith(keep));
  await Promise.all(stale.map((f) => fsp.rm(path.join(thumbDir(), f), { force: true })));
}

/**
 * Fetches the tablet's thumbnails of these notes, one at a time, stopping early if a job
 * starts or a note is opened. Resolves to { thumbs: { id: url }, failed: [id], unsupported?, paused? }.
 */
async function fetchTabletThumbnails(docs) {
  const thumbs = {};
  const failed = [];
  if (tabletThumbs.supported === false) return { thumbs, failed, unsupported: true };
  await fsp.mkdir(thumbDir(), { recursive: true });
  const address = tabletAddress;
  for (const doc of docs) {
    if (state.job || state.reading || state.status !== 'ok' || address !== tabletAddress) return { thumbs, failed, paused: true };
    try {
      const { bytes, type } = await client.fetchThumbnail(doc.id);
      if (address !== tabletAddress) return { thumbs, failed, paused: true };
      tabletThumbs.supported = true;
      await dropStaleThumbnails(doc);
      const file = `${thumbBase(doc)}-tablet.${type}`;
      await writeCache(file, bytes);
      thumbs[doc.id] = cacheUrl(file);
    } catch (err) {
      // A hiccup (timeout, 408, dropped connection) isn't a missing thumbnail: try again later.
      if (isNetworkError(err)) return { thumbs, failed, paused: true };
      failed.push(doc.id);
      // No answer that's an image for the first few notes: this firmware has none.
      const missing = (err.name === 'HttpError' && (err.status === 400 || err.status === 404)) || /not return an image/.test(err.message);
      if (missing && tabletThumbs.supported === null && ++tabletThumbs.misses >= 3) {
        tabletThumbs.supported = false;
        console.log('The tablet has no thumbnails (GET /thumbnail/{ID}); using PDFs only');
        return { thumbs, failed, unsupported: true };
      }
    }
  }
  return { thumbs, failed };
}

async function saveThumbnail(doc, image, pages) {
  const base = thumbBase(doc);
  await fsp.mkdir(thumbDir(), { recursive: true });
  await dropStaleThumbnails(doc);
  await writeCache(`${base}.webp`, image);
  await writeCache(`${base}.json`, JSON.stringify({ pages, name: doc.name }));
  return { thumb: cacheUrl(`${base}.webp`), pages };
}

// ---------------------------------------------------------------------------
// Encrypting the notes folder (see src/vault.js and src/store.js)

const CACHE_SCHEME = 'arem-cache'; // encrypted thumbnails, decrypted for the window on request
const vaultTempDir = () => path.join(app.getPath('userData'), 'vault-tmp'); // downloads before they're encrypted
const openTempDir = () => path.join(app.getPath('temp'), 'FlosForge ArEm Buddy'); // decrypted copies for "Open in PDF app"

class VaultLockedError extends Error {
  constructor(message = 'Unlock the encrypted notes folder first') {
    super(message);
    this.name = 'VaultLockedError';
  }
}

/** Why notes can't be read or saved right now, or null. */
function notesBlocked() {
  const { header, folderKey, error } = vaultState;
  if (error) return `The notes folder's encryption can't be read (${error}).`;
  if (!header) return null;
  if (!folderKey) return 'Unlock the encrypted notes folder first.';
  if (header.status !== 'ready' && !['encrypt', 'decrypt'].includes(state.job?.kind)) {
    return header.status === 'encrypting'
      ? 'Encrypting the notes folder hasn’t finished. Try again in Settings → Encryption.'
      : 'Decrypting the notes folder hasn’t finished. Try again in Settings → Encryption.';
  }
  return null;
}

/** The store the notes are saved in (see src/store.js). Throws while they can't be used. */
function notesStore() {
  const { header, folderKey, error } = vaultState;
  if (error) throw new VaultLockedError(`The notes folder's encryption can't be read (${error})`);
  const { backupsFolder } = config;
  if (!header) return new PlainStore(config.destination, { backupsFolder });
  if (!folderKey) throw new VaultLockedError();
  if (header.status !== 'ready') throw new VaultLockedError('The notes folder is still being encrypted or decrypted');
  return new EncryptedStore(config.destination, { folderKey, names: header.names, tempDir: vaultTempDir(), backupsFolder });
}

/** The key for the app's caches of note content, while the notes folder is encrypted and unlocked. */
const cacheKey = () => (vaultState.header && vaultState.fileKey) || null;

/** Writes a cache file: encrypted (file + .arem) while the notes folder is encrypted. */
async function writeCache(file, data) {
  const key = cacheKey();
  const bytes = Buffer.isBuffer(data) || data instanceof Uint8Array ? Buffer.from(data) : Buffer.from(String(data));
  await fsp.writeFile(key ? `${file}${vault.SUFFIX}` : file, key ? vault.seal(key, bytes) : bytes);
}

async function readCache(file) {
  const key = cacheKey();
  return key ? vault.open(key, await fsp.readFile(`${file}${vault.SUFFIX}`)) : fsp.readFile(file);
}

const cacheExists = async (file) => Boolean(await fsp.stat(cacheKey() ? `${file}${vault.SUFFIX}` : file).catch(() => null));

/** What the window loads a cached thumbnail from. */
function cacheUrl(file) {
  return cacheKey() ? `${CACHE_SCHEME}://thumb/${encodeURIComponent(path.basename(file))}` : pathToFileURL(file).href;
}

/** Serves arem-cache://thumb/<name>: an encrypted thumbnail, decrypted. */
async function serveCache(request) {
  const url = new URL(request.url);
  const name = decodeURIComponent(url.pathname.slice(1));
  const key = cacheKey();
  const type = { webp: 'image/webp', png: 'image/png', jpeg: 'image/jpeg' }[name.split('.').pop()];
  if (state.locked || !key || url.hostname !== 'thumb' || !/^[\w-]+\.(webp|png|jpeg)$/.test(name)) return new Response(null, { status: 403 });
  try {
    const bytes = vault.open(key, await fsp.readFile(path.join(thumbDir(), `${name}${vault.SUFFIX}`)));
    return new Response(bytes, { headers: { 'content-type': type, 'cache-control': 'no-store' } });
  } catch {
    return new Response(null, { status: 404 });
  }
}

/** A note's bytes for the reader: decrypted if the file is encrypted. */
async function readNoteBytes(file) {
  const bytes = await fsp.readFile(file);
  if (!vault.isSealed(bytes)) return bytes;
  const key = cacheKey();
  if (!key) throw new VaultLockedError();
  return vault.open(key, bytes);
}

/**
 * The caches hold note content (exports, thumbnails, text): they're encrypted while the notes
 * folder is. Switching between that and unencrypted (or another encrypted folder) empties them;
 * they're made again as notes are opened.
 */
async function syncCacheMode() {
  const { header, folderKey } = vaultState;
  if (header && !folderKey) return; // wait for the password
  const mode = header ? `vault:${header.id}` : 'plain';
  const key = cacheKey();
  const codec = key ? { suffix: vault.SUFFIX, encode: (b) => vault.seal(key, b), decode: (b) => vault.open(key, b) } : null;
  textIndex.setCodec(codec);
  tagIndex.setCodec(codec);
  if ((config.data.cacheMode ?? 'plain') === mode) return; // (none recorded: plain, as before encryption existed)
  console.log(`Emptying the caches (${config.data.cacheMode ?? 'plain'} -> ${mode})`);
  const userData = app.getPath('userData');
  await Promise.all(['previews', 'thumbnails', 'text', 'tags'].map((dir) => fsp.rm(path.join(userData, dir), { recursive: true, force: true })));
  textIndex.setCodec(codec); // forget what was loaded
  tagIndex.setCodec(codec);
  readablePaths.clear();
  config.data.cacheMode = mode;
  await config.save();
}

// Whether the system keychain can keep the key. Asking safeStorage itself would touch the
// keychain (and can block on a prompt), so only Linux, where it may have no keyring, is checked
// here; safeStorage is used only once the user asks to remember the password.
const canRemember = () => {
  if (process.platform !== 'linux') return true;
  try {
    return !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend());
  } catch {
    return false;
  }
};

async function rememberKey(remember) {
  const { header, folderKey } = vaultState;
  if (!header) return;
  if (remember && folderKey && canRemember()) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer’s keychain isn’t available to keep the password');
    await config.setRememberedKey(header.id, safeStorage.encryptString(folderKey.toString('base64')).toString('base64'));
  } else {
    await config.setRememberedKey(header.id, null);
  }
}

/** Uses this folder key from now on; finishes an interrupted encrypt/decrypt. */
async function useFolderKey(folderKey) {
  vaultState.folderKey = folderKey;
  vaultState.fileKey = vault.subkeys(folderKey).files;
  await syncCacheMode();
  resumeConversion();
}

/**
 * Reads the save-to folder's encryption: none, or locked until the password is given (or a
 * key remembered on this computer opens it). keepKey: the key in use, if it's for this folder.
 */
async function loadVault({ keepKey = null } = {}) {
  vaultState = { header: null, folderKey: null, fileKey: null, error: null };
  try {
    vaultState.header = await vault.readVault(config.destination);
  } catch (err) {
    vaultState.error = describeError(err);
    console.error('Notes folder encryption unreadable', err);
    return;
  }
  const { header } = vaultState;
  if (!header) return syncCacheMode();
  if (keepKey) return useFolderKey(keepKey);
  const remembered = config.rememberedKey(header.id);
  if (remembered && canRemember()) {
    try {
      const folderKey = Buffer.from(safeStorage.decryptString(Buffer.from(remembered, 'base64')), 'base64');
      // The right key opens the manifest (or there's none yet).
      if (header.status === 'ready') await new EncryptedStore(config.destination, { folderKey, names: header.names, tempDir: vaultTempDir() }).loadManifest();
      return useFolderKey(folderKey);
    } catch (err) {
      console.error('The remembered key does not open the notes folder', err);
      await config.setRememberedKey(header.id, null);
    }
  }
}

/** With an interrupted encrypt or decrypt, and the key, finishes it. */
function resumeConversion() {
  const { header, folderKey } = vaultState;
  if (!header || !folderKey || header.status === 'ready' || state.job) return;
  launch(() => runConvertJob(header.status === 'encrypting' ? 'encrypt' : 'decrypt'));
}

/** Encrypts (or decrypts) every note saved in the folder, then marks the folder done. */
async function runConvertJob(kind) {
  const destDir = config.destination;
  const { header, folderKey } = vaultState;
  const { backupsFolder } = config;
  const encrypted = new EncryptedStore(destDir, { folderKey, names: header.names, tempDir: vaultTempDir(), backupsFolder });
  const plain = new PlainStore(destDir, { backupsFolder });
  const [from, to] = kind === 'encrypt' ? [plain, encrypted] : [encrypted, plain];
  const result = { kind, destination: destDir };
  setJob({ kind, phase: 'converting', current: 0, total: 0, name: null, stopping: false });
  try {
    await fsp.mkdir(destDir, { recursive: true });
    const done = await convertFolder({ from, to, onProgress: (p) => setJob({ ...state.job, ...p }) });
    const summary = { total: done.total, downloaded: done.converted, unchanged: 0, failed: done.failed.map((f) => ({ id: f.name, ...f })), stopped: false };
    if (done.failed.length) {
      const verb = kind === 'encrypt' ? 'encrypted' : 'decrypted';
      state.lastResult = { ...result, ok: false, error: `${done.failed.length} of ${done.total} files couldn’t be ${verb}; close any app using them and try again`, summary, at: Date.now() };
      return;
    }
    if (kind === 'encrypt') {
      vaultState.header = { ...header, status: 'ready' };
      await vault.writeVault(destDir, vaultState.header);
    } else {
      await vault.removeVault(destDir);
      await config.setRememberedKey(header.id, null);
      vaultState = { header: null, folderKey: null, fileKey: null, error: null };
      await syncCacheMode();
    }
    console.log(`Notes folder ${kind}ed`, { ...summary, destination: destDir });
    state.lastResult = { ...result, ok: true, summary, at: Date.now() };
  } catch (err) {
    console.error(`Could not ${kind} the notes folder`, err);
    state.lastResult = { ...result, ok: false, error: describeError(err), summary: null, at: Date.now() };
  } finally {
    setJob(null);
  }
}

/** Encrypting and decrypting include the .rmdoc backups, so their own folder has to be there. */
async function checkBackupsFolder() {
  const { dir } = backupLocation(config.destination, config.backupsFolder);
  if (!dir || (await fsp.stat(dir).then((s) => s.isDirectory(), () => false))) return;
  throw new Error(`The folder for .rmdoc backups isn’t there (${displayPath(dir)}). Connect its drive, or choose another folder in Settings → Downloads`);
}

async function enableEncryption(password, names, remember) {
  if (vaultState.header || vaultState.error) throw new Error('The notes folder is already encrypted');
  vault.checkPassword(password);
  await checkBackupsFolder();
  const destDir = config.destination;
  if (!config.data.destination) await config.setDestination(destDir); // fix the default here, like a download
  const { header, folderKey } = await vault.createVault(password, names);
  await vault.writeVault(destDir, header);
  vaultState = { header, folderKey, fileKey: vault.subkeys(folderKey).files, error: null };
  await rememberKey(remember === true);
  await useFolderKey(folderKey); // starts encrypting
  broadcast();
}

async function disableEncryption(password) {
  const { header } = vaultState;
  if (!header) throw new Error('The notes folder isn’t encrypted');
  const folderKey = await vault.unlockVault(header, password);
  await checkBackupsFolder();
  vaultState.header = { ...header, status: 'decrypting' };
  await vault.writeVault(config.destination, vaultState.header);
  vaultState.folderKey = folderKey;
  vaultState.fileKey = vault.subkeys(folderKey).files;
  resumeConversion();
  broadcast();
}

// ---------------------------------------------------------------------------
// App lock: a passcode (and Touch ID) between the window and the notes. See src/applock.js.

const lockThrottle = new applock.Throttle();
const IDLE_CHECK_MS = 15000;
let idleTimer = null;

// Asked once (at startup): the window's state is sent often.
let touchIdAvailable = null;
const canTouchId = () => {
  if (touchIdAvailable === null && app.isReady()) {
    try {
      touchIdAvailable = IS_MAC && systemPreferences.canPromptTouchID();
    } catch {
      touchIdAvailable = false;
    }
  }
  return Boolean(touchIdAvailable);
};
const lockEnabled = () => Boolean(config?.lock.passcode);

function lockApp(reason) {
  if (!lockEnabled() || state.locked) return;
  state.locked = true;
  pngExport = null;
  console.log(`Locked (${reason})`);
  broadcast();
}

function unlockApp() {
  state.locked = false;
  lockThrottle.succeeded();
  broadcast();
}

/** Locks after the computer has been idle for the minutes set in Settings. */
function startIdleChecks() {
  clearInterval(idleTimer);
  idleTimer = setInterval(() => {
    const minutes = config?.lock.idleMinutes;
    if (lockEnabled() && !state.locked && minutes > 0 && powerMonitor.getSystemIdleTime() >= minutes * 60) lockApp('idle');
  }, IDLE_CHECK_MS);
}

function lockOnSleep() {
  if (config?.lock.onSleep) lockApp('computer locked or asleep');
}

async function checkLockPasscode(passcode) {
  const wait = lockThrottle.wait();
  if (wait) return { error: `Too many wrong tries. Try again in ${Math.ceil(wait / 1000)} seconds.`, wait };
  if (await applock.verifyPasscode(passcode, config.lock.passcode)) return null;
  lockThrottle.failed();
  return { error: 'Wrong passcode.', wait: lockThrottle.wait() };
}

// ---------------------------------------------------------------------------
// Windows

// The system title bar is hidden. On macOS the traffic lights sit over the top of the sidebar
// (app.css keeps that strip clear); elsewhere the window buttons are drawn over the top-right
// corner of the page, in the page's own colours (app.css pads the page headers for them).
const IS_MAC = process.platform === 'darwin';
const OVERLAY_HEIGHT = 44; // = --overlay-height in app.css

// The palette in use: the chosen theme, in light or dark (nativeTheme follows the System /
// Light / Dark setting through themeSource).
function palette() {
  const theme = themeById(config?.appearance.theme);
  return nativeTheme.shouldUseDarkColors ? theme.dark : theme.light;
}
const pageBackground = () => palette().background;

function overlayColors() {
  const p = palette();
  return { color: p.background, symbolColor: p.foreground, height: OVERLAY_HEIGHT };
}

/** Repaints what the main process draws (window background, window buttons) in the theme. */
function applyWindowTheme() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setBackgroundColor(pageBackground());
  if (!IS_MAC) mainWindow.setTitleBarOverlay(overlayColors());
}

function windowChrome() {
  const backgroundColor = pageBackground(); // no flash of another colour while loading
  if (IS_MAC) return { backgroundColor, titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 16 } };
  return { backgroundColor, titleBarStyle: 'hidden', titleBarOverlay: overlayColors() };
}

// Keep the window in step with light/dark mode (the system's, or the setting's).
nativeTheme.on('updated', applyWindowTheme);

const securePreferences = () => ({
  preload: PRELOAD,
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
});

function lockDown(win) {
  // Local pages only: no navigation, no popups.
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

const WINDOW_SAVE_DELAY_MS = 800; // after the last move or resize
let windowSaveTimer = null;

/** Notes where the window is, for the next start (Settings → Appearance → Window). */
function noteWindowState() {
  if (!config?.rememberWindow || !mainWindow || mainWindow.isDestroyed()) return false;
  const fullScreen = mainWindow.isFullScreen();
  // macOS has no maximized state, only a window zoomed to a size: that size is what to keep.
  const maximized = !IS_MAC && mainWindow.isMaximized();
  const bounds = IS_MAC && !fullScreen ? mainWindow.getBounds() : mainWindow.getNormalBounds();
  config.windowState = { ...bounds, maximized, fullScreen };
  return true;
}

/** Saved shortly after each change too, in case the app never gets to close its window. */
function saveWindowStateSoon() {
  clearTimeout(windowSaveTimer);
  windowSaveTimer = setTimeout(() => {
    if (noteWindowState()) config.save().catch((err) => console.error('Could not save the window position', err));
  }, WINDOW_SAVE_DELAY_MS);
}

function saveWindowStateNow() {
  clearTimeout(windowSaveTimer);
  try {
    if (noteWindowState()) config.saveNow();
  } catch (err) {
    console.error('Could not save the window position', err);
  }
}

function createMainWindow() {
  const saved = config.rememberWindow ? config.windowState : null;
  const main = screen.getPrimaryDisplay();
  const displays = [main, ...screen.getAllDisplays().filter((d) => d.id !== main.id)];
  const bounds = windowBounds(saved, displays.map((d) => d.workArea));
  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    title: 'FlosForge ArEm Buddy',
    icon: APP_ICON, // Linux/Windows window icon (macOS uses the bundle's .icns)
    show: false,
    ...windowChrome(),
    webPreferences: securePreferences(),
  });
  lockDown(mainWindow);
  // Windows sizes a new window by the main screen's scale: set it again now it's on its own.
  if (!IS_MAC && bounds.x !== undefined) mainWindow.setBounds(bounds);
  mainWindow.once('ready-to-show', () => {
    if (saved?.maximized) mainWindow.maximize();
    mainWindow.show();
    if (saved?.fullScreen) mainWindow.setFullScreen(true);
    for (const change of ['resize', 'move', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) {
      mainWindow.on(change, saveWindowStateSoon);
    }
  });
  mainWindow.on('close', saveWindowStateNow);
  mainWindow.on('close', confirmCloseDuringDownload);
  mainWindow.on('closed', () => {
    mainWindow = null;
    clearTimeout(statusTimer);
    scheduleSync(); // stops it: nothing runs without the window
  });
  mainWindow.loadFile(path.join(RENDERER_DIR, 'app.html')).catch(() => {});
  startStatusChecks();
}

/** Closing mid-download interrupts the tablet's export, which can leave it busy for minutes. */
function confirmCloseDuringDownload(event) {
  if (quitConfirmed) return;
  const waiting = annotatedUploads.filter((u) => u.status === 'waiting');
  if (!state.job && waiting.length) {
    event.preventDefault();
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      buttons: ['Keep Open', 'Quit Anyway'],
      defaultId: 0,
      cancelId: 0,
      message: waiting.length === 1 ? `“${waiting[0].name}” hasn’t been uploaded yet.` : `${waiting.length} annotated PDFs haven’t been uploaded yet.`,
      detail: 'They upload as soon as the tablet is connected. Quitting now discards them, apart from any copy you kept on this computer.',
    });
    if (choice === 1) {
      quitConfirmed = true;
      app.quit();
    }
    return;
  }
  // Encrypting or decrypting picks up where it left off next time: no need to ask.
  if (!state.job || ['encrypt', 'decrypt'].includes(state.job.kind)) return;
  event.preventDefault();
  if (state.job.kind === 'move-backups') {
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      buttons: ['Keep Open', 'Quit Anyway'],
      defaultId: 0,
      cancelId: 0,
      message: 'The .rmdoc backups are still being moved.',
      detail: 'Quitting now leaves the rest in the old folder. The next download saves new copies in the new one.',
    });
    if (choice === 1) {
      quitConfirmed = true;
      app.quit();
    }
    return;
  }
  const choice = dialog.showMessageBoxSync(mainWindow, {
    type: 'warning',
    buttons: ['Keep Downloading', 'Quit Anyway'],
    defaultId: 0,
    cancelId: 0,
    message: 'A download is in progress.',
    detail:
      'Quitting now interrupts the tablet while it exports a PDF; it may stay unresponsive for a few minutes. ' +
      'To stop cleanly, click Stop and wait for the current notebook to finish.',
  });
  if (choice === 1) {
    quitConfirmed = true;
    jobAbort?.abort(new SyncCancelledError());
    readAbort?.abort(new SyncCancelledError());
    app.quit();
  }
}

async function openDestination() {
  const exists = await fsp.stat(config.destination).then((s) => s.isDirectory(), () => false);
  if (!exists) return { error: `${displayPath(config.destination)} doesn’t exist yet. It’s made by the first download.` };
  const error = await shell.openPath(config.destination);
  return error ? { error } : {};
}

async function chooseDestination(parentWindow) {
  if (state.job) return { error: 'Wait for the download to finish.' };
  const { canceled, filePaths } = await dialog.showOpenDialog(parentWindow, {
    title: 'Choose where to save the PDFs',
    defaultPath: config.destination,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (canceled || !filePaths[0]) return {};
  if (state.job) return { error: 'Wait for the current job to finish.' };
  const before = { ...vaultState };
  await config.setDestination(filePaths[0]);
  // Encryption moves along: a folder that isn't encrypted yet gets the same password.
  let carried = false;
  if (before.header?.status === 'ready' && before.folderKey) {
    const existing = await vault.readVault(filePaths[0]).catch(() => 'unreadable');
    if (existing === null) {
      await vault.writeVault(filePaths[0], { ...before.header, status: 'encrypting' });
      carried = true;
    }
  }
  const sameVault = carried || (before.header && (await vault.readVault(filePaths[0]).catch(() => null))?.id === before.header.id);
  await loadVault({ keepKey: sameVault ? before.folderKey : null });
  broadcast();
  return { encrypted: Boolean(vaultState.header), carried };
}

/**
 * Changes where .rmdoc backups go: 'beside' (next to the PDFs), 'subfolder' (_backups in the
 * save-to folder) or 'choose' (asks for a folder). The ones already saved move there.
 */
async function changeBackupsFolder(choice, parentWindow) {
  const busy = () => (state.job ? { error: 'Wait for the current job to finish.' } : null);
  if (busy()) return busy();
  let folder = null;
  if (choice === 'subfolder') {
    folder = BACKUPS_DIR;
  } else if (choice === 'choose') {
    const { canceled, filePaths } = await dialog.showOpenDialog(parentWindow, {
      title: 'Choose where to save the .rmdoc backups',
      buttonLabel: 'Choose',
      defaultPath: backupsSnapshot().path,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (canceled || !filePaths[0]) return {};
    if (busy()) return busy();
    const { dir, prefix } = backupLocation(config.destination, filePaths[0]);
    if (prefix.split('/')[0].toLowerCase() === VERSIONS_DIR) return { error: `${VERSIONS_DIR} is for older versions. Choose another folder.` };
    folder = dir ?? (prefix.slice(0, -1) || null);
  } else if (choice !== 'beside') {
    throw new Error('Unknown choice');
  }
  if (folder === config.backupsFolder) return {};

  const { header, folderKey, error } = vaultState;
  if (error || (header && !folderKey)) return { error: notesBlocked() };
  // An encryption that couldn't finish, perhaps for want of the old folder: nothing can be
  // moved now, but another folder lets it finish.
  if (header && header.status !== 'ready') {
    await config.setBackupsFolder(folder);
    broadcast();
  } else {
    await launch(() => runMoveBackupsJob(folder));
  }
  return {};
}

/** Saves the setting, then moves the backups. One job, so no download can start in between. */
async function runMoveBackupsJob(folder) {
  const from = notesStore();
  setJob({ kind: 'move-backups', phase: 'converting', current: 0, total: 0, name: null, stopping: false });
  let result = { kind: 'move-backups', destination: null };
  try {
    await markingGone;
    await config.setBackupsFolder(folder);
    result = { ...result, destination: backupsSnapshot().path };
    const { total, moved, failed } = await moveBackups({ from, to: notesStore(), onProgress: (p) => setJob({ ...state.job, ...p }) });
    if (!total) return; // no backups yet: nothing to report
    console.log('Backups moved', { total, moved, failed: failed.length });
    const summary = { total, downloaded: moved, unchanged: 0, failed: failed.map((f) => ({ id: f.name, ...f })), stopped: false };
    state.lastResult = { ...result, ok: true, summary, at: Date.now() };
  } catch (err) {
    console.error('Could not move the backups', err);
    state.lastResult = { ...result, ok: false, error: describeError(err), summary: null, at: Date.now() };
  } finally {
    setJob(null);
  }
}

/** Switches to a new tablet address and re-checks the connection there. */
function applyTabletAddress(address) {
  if (address === tabletAddress) return;
  tabletAddress = address;
  client.setBaseUrl(address);
  autoDownloadArmed = true;
  tabletThumbs = { supported: null, misses: 0 };
  console.log(`Tablet address set to ${address}`);
  state.status = 'checking';
  broadcast();
  checkStatus();
}

// ---------------------------------------------------------------------------
// IPC (from the app's own pages only)

// While the app is locked, only these answer.
const OPEN_WHILE_LOCKED = new Set(['state:get', 'themes:list', 'lock:unlock', 'lock:touchid', 'lock:forgot']);
// These read or write notes on this computer: not while the encrypted notes folder is locked.
const NEEDS_NOTES = new Set([
  'local:library',
  'download:start',
  'notes:local',
  'thumbs:save',
  'thumbs:fetch',
  'thumbs:tablet',
  'note:open',
  'note:read',
  'note:external',
  'note:details',
  'note:reveal',
  'text:save',
  'text:search',
  'tags:list',
  'combine:start',
]);

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    const url = event.senderFrame?.url ?? '';
    if (!url.startsWith(RENDERER_URL)) throw new Error(`Blocked IPC "${channel}" from ${url || 'unknown sender'}`);
    if (state.locked && !OPEN_WHILE_LOCKED.has(channel)) return { error: 'FlosForge ArEm Buddy is locked.', locked: true };
    const blocked = NEEDS_NOTES.has(channel) && notesBlocked();
    if (blocked) return { error: blocked, vaultLocked: true };
    try {
      return await fn(event, ...args);
    } catch (err) {
      return { error: describeError(err) };
    }
  });
}

function registerIpc() {
  handle('state:get', () => snapshot());
  handle('connection:check', async () => ({ status: await checkStatus() }));

  // cached: what a sync just listed, if it's of this tablet (else it's listed now).
  handle('tablet:library', async (_event, cached) => {
    if (cached === true && latestLibrary?.address === tabletAddress) return { library: latestLibrary.library };
    try {
      const library = await client.library();
      rememberLibrary(library);
      recordTabletNotes(library); // in the background; the window needn't wait
      return { library };
    } catch (err) {
      checkStatus();
      return { error: describeError(err) };
    }
  });

  // The notes saved in the save-to folder, for browsing them while no tablet is connected.
  handle('local:library', async () => ({ library: await localLibrary(notesStore()) }));

  handle('download:start', async (_event, request) => {
    const clean = parseDownloadRequest(request);
    await yieldSync();
    if (state.job) return { error: 'A download is already running.' };
    if (state.reading) return { error: 'Wait for the note you opened to finish exporting.' };
    if (state.status !== 'ok') return { error: 'The tablet is not connected.' };
    launch(() => runDownload({ ...clean, skipUnchanged: config.skipUnchanged })); // progress arrives via 'state'
    return { started: true };
  });

  handle('notes:local', async (_event, docs) => {
    if (!Array.isArray(docs) || docs.length > 20000) throw new Error('Bad notes');
    const clean = docs
      .filter((d) => isNoteId(d?.id) && typeof d.name === 'string' && typeof d.modified === 'string')
      .map((d) => ({ id: d.id, name: d.name, modified: d.modified }));
    return { notes: await localNotes(clean) };
  });

  handle('thumbs:save', async (_event, doc, image, pages) => {
    const valid = isNoteId(doc?.id) && typeof doc.modified === 'string' && typeof doc.name === 'string';
    if (!valid || !(image instanceof Uint8Array) || image.length > 5_000_000) throw new Error('Bad thumbnail');
    return saveThumbnail(doc, image, Number.isInteger(pages) && pages > 0 ? pages : null);
  });

  handle('note:open', async (_event, doc) => {
    const valid = isNoteId(doc?.id) && typeof doc.name === 'string' && doc.name.length < 1000;
    if (!valid) throw new Error('Bad note');
    await yieldSync();
    if (state.job) return { error: 'Wait for the download to finish.' };
    const clean = { id: doc.id, name: doc.name, modified: typeof doc.modified === 'string' ? doc.modified : null };
    return state.status === 'ok' ? openNote(clean) : openNoteOffline(clean);
  });

  handle('note:cancel', () => {
    readAbort?.abort(new SyncCancelledError());
    return {};
  });

  // The reader renders the PDF itself (pdf.js), so it needs the bytes.
  handle('note:read', async (_event, file) => {
    if (!readablePaths.has(file)) throw new Error('Unknown file');
    return { bytes: new Uint8Array(await readNoteBytes(file)) };
  });

  // The reader's Details: where the note and its backup are saved here.
  handle('note:details', async (_event, id) => {
    if (!isNoteId(id)) throw new Error('Bad note');
    const { pdf, backup, savedAt } = await savedDetails(notesStore(), id);
    const shown = (saved) => saved && { path: displayPath(saved.file), size: saved.size };
    return { pdf: shown(pdf), backup: shown(backup), savedAt };
  });

  handle('note:reveal', async (_event, id, which) => {
    if (!isNoteId(id) || !['pdf', 'backup'].includes(which)) throw new Error('Bad note');
    const saved = (await savedDetails(notesStore(), id))[which];
    if (!saved) return { error: 'That file isn’t there any more.' };
    shell.showItemInFolder(saved.file);
    return {};
  });

  // An encrypted note opens as a decrypted copy in the temp folder, deleted when the app quits.
  handle('note:external', async (_event, file) => {
    if (!readablePaths.has(file)) throw new Error('Unknown file');
    let target = file;
    if (await vault.isSealedFile(file)) {
      const key = cacheKey();
      if (!key) throw new VaultLockedError();
      const name = sanitizeFileName(String(readablePaths.get(file) ?? 'Note').replace(/\.pdf$/i, '')) || 'Note';
      await fsp.mkdir(openTempDir(), { recursive: true });
      target = path.join(openTempDir(), `${name}.pdf`);
      await vault.openFile(key, file, target);
    }
    const error = await shell.openPath(target);
    return error ? { error } : {};
  });

  handle('themes:list', () => ({ themes: THEMES, groups: GROUPS }));

  handle('welcome:done', async () => {
    config.data.welcomed = true;
    await config.save();
    broadcast();
    return {};
  });

  handle('open:link', (_event, name) => {
    if (!Object.hasOwn(LINKS, name)) throw new Error('Unknown link');
    shell.openExternal(LINKS[name]).catch(() => {});
    return {};
  });

  // LICENSE and THIRD_PARTY_NOTICES.md ship with the app: next to main.js (inside the archive),
  // or in the app's resources folder (electron-builder puts the notices there). They're copied
  // out to a temporary file the system viewer can open.
  handle('open:licenses', async () => {
    const out = path.join(app.getPath('temp'), 'FlosForge ArEm Buddy licenses.md');
    const read = async (name) => {
      for (const dir of [__dirname, process.resourcesPath]) {
        const text = await fsp.readFile(path.join(dir, name), 'utf8').catch(() => null);
        if (text !== null) return text;
      }
      throw new Error(`${name} is missing from this copy of the app`);
    };
    const [license, notices] = await Promise.all(['LICENSE', 'THIRD_PARTY_NOTICES.md'].map(read));
    await fsp.writeFile(out, `# FlosForge ArEm Buddy\n\n\`\`\`\n${license}\`\`\`\n\n${notices}`);
    const error = await shell.openPath(out);
    return error ? { error } : {};
  });

  // Chromium's (and Electron's other components') licenses: next to the app on Windows and
  // Linux, in Resources on macOS (scripts/after-pack.cjs), in node_modules when run from source.
  handle('open:chromium-licenses', async () => {
    const candidates = [
      path.join(process.resourcesPath, 'LICENSES.chromium.html'),
      path.join(path.dirname(process.execPath), 'LICENSES.chromium.html'),
      path.join(__dirname, 'node_modules', 'electron', 'dist', 'LICENSES.chromium.html'),
    ];
    for (const file of candidates) {
      if (await fsp.stat(file).catch(() => null)) {
        const error = await shell.openPath(file);
        return error ? { error } : {};
      }
    }
    return { error: 'The Chromium license file is missing from this copy of the app' };
  });

  handle('appearance:set', async (_event, change) => {
    const appearance = await config.setAppearance(change ?? {});
    nativeTheme.themeSource = appearance.mode; // the page's prefers-color-scheme follows
    applyWindowTheme();
    broadcast();
    return { appearance };
  });

  handle('settings:skip-unchanged', async (_event, value) => {
    await config.setSkipUnchanged(value === true);
    broadcast();
    return {};
  });

  handle('settings:flag', async (_event, name, value) => {
    if (!FLAGS.includes(name)) throw new Error('Unknown setting');
    await config.setFlag(name, value === true);
    if (name === 'autoSync') scheduleSync(SYNC_FIRST_DELAY_MS);
    if (name === 'rememberWindow') {
      if (!config.rememberWindow) config.windowState = null;
      else noteWindowState();
      await config.save();
    }
    broadcast();
    return {};
  });

  handle('settings:sync-minutes', async (_event, minutes) => {
    await config.setAutoSyncMinutes(Number(minutes));
    scheduleSync();
    broadcast();
    return {};
  });

  // ---- Encryption of the notes folder

  handle('vault:enable', async (_event, password, names, remember) => {
    await yieldSync();
    if (state.job) return { error: 'Wait for the current job to finish.' };
    await enableEncryption(password, names, remember);
    return { started: true };
  });

  handle('vault:unlock', async (_event, password, remember) => {
    const { header, folderKey } = vaultState;
    if (!header) return {};
    const key = await vault.unlockVault(header, password);
    if (!folderKey) await useFolderKey(key);
    if (remember === true || remember === false) await rememberKey(remember);
    broadcast();
    return {};
  });

  handle('vault:disable', async (_event, password) => {
    await yieldSync();
    if (state.job) return { error: 'Wait for the current job to finish.' };
    await disableEncryption(password);
    return { started: true };
  });

  handle('vault:change-password', async (_event, current, next) => {
    const { header } = vaultState;
    if (!header) throw new Error('The notes folder isn’t encrypted');
    const folderKey = await vault.unlockVault(header, current);
    vaultState.header = await vault.rewrapVault(vaultState.header, folderKey, next);
    await vault.writeVault(config.destination, vaultState.header);
    broadcast();
    return {};
  });

  // Remember the key on this computer (system keychain), or forget it.
  handle('vault:remember', async (_event, remember) => {
    if (!vaultState.folderKey) throw new VaultLockedError();
    await rememberKey(remember === true);
    broadcast();
    return {};
  });

  handle('vault:retry', async () => {
    await yieldSync();
    if (state.job) return { error: 'Wait for the current job to finish.' };
    if (vaultState.error) await loadVault();
    resumeConversion();
    broadcast();
    return {};
  });

  // ---- App lock

  handle('lock:unlock', async (_event, passcode) => {
    if (!state.locked) return {};
    const failed = await checkLockPasscode(passcode);
    if (failed) return failed;
    unlockApp();
    return {};
  });

  handle('lock:touchid', async () => {
    if (!state.locked) return {};
    if (!config.lock.touchId || !canTouchId()) return { error: 'Touch ID isn’t available.' };
    try {
      await systemPreferences.promptTouchID('unlock FlosForge ArEm Buddy');
    } catch {
      return { cancelled: true };
    }
    unlockApp();
    return {};
  });

  // Forgot the passcode: the notes folder's encryption password removes the lock (and unlocks
  // the folder). Without encryption, the lock is removed by editing config.json.
  handle('lock:forgot', async (_event, password) => {
    const { header, folderKey } = vaultState;
    if (!header) return { error: 'no-vault', configFile: config.file };
    const wait = lockThrottle.wait();
    if (wait) return { error: `Too many wrong tries. Try again in ${Math.ceil(wait / 1000)} seconds.` };
    let key;
    try {
      key = await vault.unlockVault(header, password);
    } catch (err) {
      lockThrottle.failed();
      throw err;
    }
    await config.setLock({ passcode: null });
    if (!folderKey) await useFolderKey(key);
    unlockApp();
    return { removed: true };
  });

  handle('lock:set', async (_event, passcode, current) => {
    if (config.lock.passcode) {
      const failed = await checkLockPasscode(current);
      if (failed) return failed;
    }
    await config.setLock({ passcode: await applock.hashPasscode(passcode) });
    broadcast();
    return {};
  });

  handle('lock:disable', async (_event, passcode) => {
    const failed = await checkLockPasscode(passcode);
    if (failed) return failed;
    await config.setLock({ passcode: null });
    broadcast();
    return {};
  });

  handle('lock:settings', async (_event, change) => {
    const clean = {};
    if (typeof change?.touchId === 'boolean') clean.touchId = change.touchId && canTouchId();
    if (typeof change?.onSleep === 'boolean') clean.onSleep = change.onSleep;
    if (change && 'idleMinutes' in change) clean.idleMinutes = Number(change.idleMinutes);
    if (clean.touchId) {
      // Check it works (and that it's the user) before relying on it.
      try {
        await systemPreferences.promptTouchID('use Touch ID to unlock FlosForge ArEm Buddy');
      } catch {
        return { cancelled: true };
      }
    }
    await config.setLock(clean);
    broadcast();
    return {};
  });

  handle('lock:now', () => {
    lockApp('locked from the window');
    return {};
  });

  handle('tablets:save', async (_event, name, address) => {
    await config.saveTablet(name, address);
    broadcast();
    return {};
  });

  handle('tablets:remove', async (_event, address) => {
    await config.removeTablet(String(address));
    broadcast();
    return {};
  });

  handle('tablets:use', async (_event, address) => {
    await yieldSync();
    if (state.job) return { error: 'Wait for the download to finish.' };
    if (!config.tablets.some((t) => t.address === address)) throw new Error('Unknown tablet');
    applyTabletAddress(await config.setTabletAddress(address));
    return {};
  });

  handle('tablet:log', async (event) => {
    await yieldSync();
    return saveTabletLog(BrowserWindow.fromWebContents(event.sender));
  });

  handle('thumbs:tablet', (_event, docs) => {
    if (state.status !== 'ok') return { thumbs: {}, failed: [], paused: true };
    const clean = (Array.isArray(docs) ? docs : [])
      .slice(0, 24)
      .filter((d) => isNoteId(d?.id) && typeof d.modified === 'string')
      .map((d) => ({ id: d.id, modified: d.modified }));
    return fetchTabletThumbnails(clean);
  });

  handle('text:save', async (_event, doc, text) => {
    if (!isNoteId(doc?.id) || typeof doc.modified !== 'string' || typeof text !== 'string') throw new Error('Bad text');
    await textIndex.save({ id: doc.id, modified: doc.modified }, text);
    return {};
  });

  handle('text:search', async (_event, query) => ({ hits: await textIndex.search(String(query ?? '').slice(0, 500)) }));

  // Tags put on notebooks and pages on the tablet, from the .rmdoc backups.
  handle('tags:list', () => tagIndex.list(notesStore()));

  handle('combine:start', async (event, docs) => {
    await yieldSync();
    const blocked = uploadBlocked();
    if (blocked) return { error: blocked };
    const clean = (Array.isArray(docs) ? docs : [])
      .filter((d) => isNoteId(d?.id) && typeof d.name === 'string' && d.name.length < 1000 && typeof d.modified === 'string')
      .map((d) => ({ id: d.id, name: d.name, modified: d.modified }));
    if (clean.length < 2) return { error: 'Select at least two notes to combine.' };
    const today = new Date().toISOString().slice(0, 10);
    // Not into an encrypted notes folder: the combined PDF isn't encrypted.
    const folder = !vaultState.header && (await fsp.stat(config.destination).then((s) => s.isDirectory(), () => false));
    const { canceled, filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
      title: `Combine ${clean.length} notes into one PDF`,
      buttonLabel: 'Combine',
      defaultPath: path.join(folder ? config.destination : app.getPath('downloads'), `Combined notes ${today}.pdf`),
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (canceled || !filePath) return {};
    if (state.job) return { error: 'Wait for the current job to finish.' };
    launch(() => runCombineJob(clean, filePath.toLowerCase().endsWith('.pdf') ? filePath : `${filePath}.pdf`)); // progress arrives via 'state'
    return { started: true };
  });

  let lastAnnotatedCopy = null; // for "Show in folder"
  // The reader's annotations: written into a copy of the PDF, which is uploaded to the tablet
  // (the USB web interface can add documents, not replace them) and/or saved where the user picks.
  handle('annotate:save', async (event, request) => {
    const file = request?.file;
    if (!readablePaths.has(file)) throw new Error('Unknown file');
    const name = sanitizeFileName(String(request.name ?? '').replace(/\.pdf$/i, '').slice(0, 1000));
    const upload = request.upload === true;
    const keepCopy = request.keepCopy === true;
    if (!upload && !keepCopy) return { error: 'Choose where to save the annotated PDF.' };
    const folder = parseFolder(request.folder);
    const pages = parseAnnotations(request.pages);

    let copyPath = null;
    if (keepCopy) {
      // Not into an encrypted notes folder: this PDF isn't encrypted.
      const here = !vaultState.header && (await fsp.stat(config.destination).then((s) => s.isDirectory(), () => false));
      const { canceled, filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
        title: 'Keep a copy of the annotated PDF',
        buttonLabel: 'Save',
        defaultPath: path.join(here ? config.destination : app.getPath('downloads'), `${name}.pdf`),
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (canceled || !filePath) return { cancelled: true };
      copyPath = filePath.toLowerCase().endsWith('.pdf') ? filePath : `${filePath}.pdf`;
    }

    let bytes;
    try {
      bytes = await annotatePdf(await readNoteBytes(file), pages, { title: name });
    } catch (err) {
      return { error: `Couldn’t write the annotations: ${describeError(err)}` };
    }
    if (copyPath) {
      const tmp = path.join(path.dirname(copyPath), `.${path.basename(copyPath)}.part`);
      try {
        await fsp.writeFile(tmp, bytes);
        await fsp.rename(tmp, copyPath);
      } catch (err) {
        await fsp.rm(tmp, { force: true }).catch(() => {});
        return { error: `Couldn’t save the copy: ${describeError(err)}` };
      }
    }
    // Kept for the tablet even when only a local copy was asked for, so it can still be sent
    // later. The tablet names a document after its file.
    const token = crypto.randomUUID();
    const dir = path.join(openTempDir(), 'annotated', token);
    await fsp.mkdir(dir, { recursive: true });
    const out = path.join(dir, `${name}.pdf`);
    await fsp.writeFile(out, bytes);
    const entry = { token, file: out, name, folder, status: 'local', error: null };
    annotatedUploads.push(entry);
    if (copyPath) lastAnnotatedCopy = copyPath;
    if (upload) {
      await yieldSync(); // a background sync gives way
      queueAnnotatedUpload(entry); // now, or as soon as the tablet is connected and free
    } else {
      broadcast();
    }
    return { token, copy: copyPath && displayPath(copyPath) };
  });

  // "Upload to tablet" in the annotation bar: a copy saved only here, or one that failed.
  handle('annotate:upload', async (_event, token) => {
    const entry = annotatedUploads.find((u) => u.token === token);
    if (!entry) throw new Error('Unknown annotated PDF');
    if (!['local', 'failed'].includes(entry.status)) return {};
    await yieldSync();
    queueAnnotatedUpload(entry);
    return {};
  });

  handle('annotate:show', () => {
    if (lastAnnotatedCopy) shell.showItemInFolder(lastAnnotatedCopy);
    return {};
  });

  handle('export:png-folder', (event, name) => {
    if (typeof name !== 'string' || name.length > 1000) throw new Error('Bad name');
    return choosePngFolder(BrowserWindow.fromWebContents(event.sender), name);
  });

  handle('export:png-page', (_event, token, page, total, bytes) => {
    const valid = Number.isInteger(page) && Number.isInteger(total) && page >= 1 && page <= total && total <= 10000;
    if (!valid || !(bytes instanceof Uint8Array) || bytes.length > 100_000_000) throw new Error('Bad page');
    return writePngPage(token, page, total, bytes);
  });

  handle('export:png-show', (_event, token) => {
    if (pngExport?.token === token && pngExport.first) shell.showItemInFolder(pngExport.first);
    return {};
  });

  // "Open folder" / "Show file" on the result strip.
  handle('result:show', () => {
    const result = state.lastResult;
    if (result?.kind === 'combine' && result.ok) shell.showItemInFolder(result.file);
    else return openDestination();
    return {};
  });

  handle('thumbs:fetch', async (_event, docs) => {
    await yieldSync();
    if (state.job) return { error: 'Wait for the download to finish.' };
    if (state.reading) return { error: 'Wait for the note you opened to finish exporting.' };
    if (state.status !== 'ok') return { error: 'The tablet is not connected.' };
    const clean = (Array.isArray(docs) ? docs : [])
      .filter((d) => isNoteId(d?.id) && typeof d.name === 'string' && d.name.length < 1000 && typeof d.modified === 'string')
      .map((d) => ({ id: d.id, name: d.name, modified: d.modified }));
    if (!clean.length) return { error: 'Nothing selected' };
    launch(() => runThumbnailJob(clean)); // progress arrives via 'state'
    return { started: true };
  });

  // Pick files with the system dialog, then upload them into `folder`.
  handle('upload:choose', async (event, folderInput) => {
    const folder = parseFolder(folderInput);
    await yieldSync();
    const blocked = uploadBlocked();
    if (blocked) return { error: blocked };
    const { canceled, filePaths } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
      title: `Upload to ${folder.name}`,
      buttonLabel: 'Upload',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'PDF, EPUB or reMarkable document', extensions: Object.keys(UPLOAD_TYPES) }],
    });
    if (canceled || !filePaths.length) return {};
    const blockedNow = uploadBlocked(); // something may have started while the picker was open
    if (blockedNow) return { error: blockedNow };
    const { files, rejected } = await uploadable(filePaths);
    if (files.length) launch(() => runUploadJob(files, folder));
    return { started: files.length > 0, rejected };
  });

  // Files dropped on the window (their paths come from the preload's webUtils).
  handle('upload:files', async (_event, paths, folderInput) => {
    const folder = parseFolder(folderInput);
    await yieldSync();
    const blocked = uploadBlocked();
    if (blocked) return { error: blocked };
    const { files, rejected } = await uploadable(paths);
    if (files.length) launch(() => runUploadJob(files, folder));
    return { started: files.length > 0, rejected };
  });

  handle('download:stop', () => {
    if (!state.job) return {};
    stopRequested = true;
    setJob({ ...state.job, stopping: true });
    return {};
  });

  handle('address:test', async (_event, input) => {
    const address = normalizeAddress(input);
    const probe = new RemarkableClient({ baseUrl: address, probeTimeoutMs: 3000, listTimeoutMs: 8000 });
    const status = await probe.probe();
    if (status !== 'ok') return { address, status, problem: probe.lastProblem };
    try {
      await probe.listFolder(null);
      return { address, status, found: true };
    } catch (err) {
      return { address, status, found: false, detail: describeError(err) };
    }
  });

  handle('address:save', async (_event, input) => {
    await yieldSync();
    if (state.job) return { error: 'Wait for the download to finish.' };
    applyTabletAddress(await config.setTabletAddress(input));
    return { state: snapshot() };
  });

  handle('address:reset', async () => {
    await yieldSync();
    if (state.job) return { error: 'Wait for the download to finish.' };
    applyTabletAddress(await config.resetTabletAddress());
    return { state: snapshot() };
  });

  handle('destination:choose', async (event) => {
    await yieldSync();
    return chooseDestination(BrowserWindow.fromWebContents(event.sender));
  });
  handle('destination:open', () => openDestination());
  handle('backups:folder', async (event, choice) => {
    await yieldSync();
    return changeBackupsFolder(choice, BrowserWindow.fromWebContents(event.sender));
  });
}

// ---------------------------------------------------------------------------
// App lifecycle

// Encrypted thumbnails are served to the window through arem-cache:// (see serveCache).
protocol.registerSchemesAsPrivileged([{ scheme: CACHE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

/** Deletes decrypted copies made for "Open in PDF app", and downloads not yet encrypted. */
function removeDecryptedTemps() {
  for (const dir of [openTempDir(), vaultTempDir()]) {
    try {
      require('node:fs').rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      console.error('Could not remove', dir, err);
    }
  }
}

if (!app.requestSingleInstanceLock()) {
  console.log('FlosForge ArEm Buddy is already running; switching to its window.');
  app.quit();
} else {
  app.whenReady().then(async () => {
    // A packaged app shows its .icns in the Dock; `npm start` would show Electron's.
    if (IS_MAC && !app.isPackaged) app.dock?.setIcon(DOCK_ICON);
    app.setAboutPanelOptions({
      applicationName: 'FlosForge ArEm Buddy',
      applicationVersion: APP_VERSION,
      copyright: 'Copyright © 2026 Dimitrios T. (FlosForge.eu)',
      credits: `${ABOUT.tagline}\n\n${ABOUT.trademark}`,
      iconPath: APP_ICON, // Linux/Windows; macOS uses the app icon
    });
    console.log(`FlosForge ArEm Buddy ${APP_VERSION} on ${process.platform} ${process.getSystemVersion?.() ?? ''}, Electron ${process.versions.electron}, tablet address ${process.env.RM_HOST || '(saved)'}`);
    config = await new Config(app.getPath('userData')).load();
    textIndex = new TextIndex(path.join(app.getPath('userData'), 'text'));
    tagIndex = new TagIndex(path.join(app.getPath('userData'), 'tags'));
    nativeTheme.themeSource = config.appearance.mode;
    // RM_HOST (e.g. a mock tablet, see test/mock-tablet.js) overrides the saved address for
    // this session only; saving an address in Settings replaces it.
    tabletAddress = process.env.RM_HOST ? normalizeAddress(process.env.RM_HOST) : config.tabletAddress;
    client.setBaseUrl(tabletAddress);

    removeDecryptedTemps();
    protocol.handle(CACHE_SCHEME, serveCache);
    await loadVault();
    state.locked = lockEnabled();
    powerMonitor.on('lock-screen', lockOnSleep);
    powerMonitor.on('suspend', lockOnSleep);
    startIdleChecks();

    // No View > Zoom: ⌘+ / ⌘− / ⌘0 belong to the reader. macOS still needs Edit for copy/paste.
    Menu.setApplicationMenu(
      IS_MAC
        ? Menu.buildFromTemplate([
            { role: 'appMenu' },
            { role: 'editMenu' },
            { label: 'View', submenu: [{ role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }])] },
            { role: 'windowMenu' },
          ])
        : null
    );
    registerIpc();
    createMainWindow();
  });

  app.on('second-instance', () => {
    if (!mainWindow) return createMainWindow();
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  // macOS: clicking the Dock icon with no window open.
  app.on('activate', () => {
    if (!mainWindow && config) createMainWindow();
  });

  // Nothing runs without the window: closing it quits.
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', removeDecryptedTemps);
}
