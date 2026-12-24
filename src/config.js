'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { DEFAULT_BASE_URL, normalizeAddress } = require('./remarkable');
const { DARK_PAGES, DEFAULT_THEME_ID, MODES, themeById } = require('./themes');
const { parseWindowState } = require('./windowstate');

const FOLDER_NAME = 'reMarkable_PDFs';
const FLAGS = ['rmdocBackups', 'keepVersions', 'autoDownload', 'autoSync', 'rememberWindow'];
// "Keep in sync while connected": how often, in minutes.
const SYNC_MINUTES = [1, 2, 5, 10, 15, 30, 60];
const DEFAULT_SYNC_MINUTES = 5;
// App lock: lock after this many idle minutes (0: never).
const LOCK_MINUTES = [0, 1, 5, 15, 30, 60];
const DEFAULT_LOCK_MINUTES = 5;
const MAX_TABLETS = 20;
const MAX_TABLET_NAME = 60;

/**
 * reMarkable_PDFs inside Google Drive's My Drive when Google Drive for desktop is installed, so
 * the PDFs are backed up: ~/Google Drive/My Drive (older versions), the GoogleDrive-<account>
 * folder under ~/Library/CloudStorage (current macOS versions), ~/My Drive (Windows, mirroring)
 * or G:\My Drive (Windows, streaming). Otherwise ~/Documents/reMarkable_PDFs.
 */
function defaultDestination(home = os.homedir(), platform = process.platform) {
  const myDrives = [path.join(home, 'Google Drive', 'My Drive'), path.join(home, 'My Drive')];
  try {
    const cloudStorage = path.join(home, 'Library', 'CloudStorage');
    for (const entry of fs.readdirSync(cloudStorage)) {
      if (entry.startsWith('GoogleDrive-')) myDrives.push(path.join(cloudStorage, entry, 'My Drive'));
    }
  } catch {
    // No CloudStorage folder (not macOS, or no cloud drives).
  }
  if (platform === 'win32') myDrives.push('G:\\My Drive');
  const myDrive = myDrives.find((dir) => fs.existsSync(dir));
  return path.join(myDrive ?? path.join(home, 'Documents'), FOLDER_NAME);
}

class Config {
  constructor(dir) {
    this.file = path.join(dir, 'config.json');
    this.data = {};
  }

  async load() {
    try {
      this.data = JSON.parse(await fsp.readFile(this.file, 'utf8')) ?? {};
    } catch {
      this.data = {};
    }
    return this;
  }

  get destination() {
    return this.data.destination || defaultDestination();
  }

  get tabletAddress() {
    return this.data.tabletAddress || DEFAULT_BASE_URL;
  }

  get isDefaultTabletAddress() {
    return !this.data.tabletAddress;
  }

  /** Validates and stores the address; returns the normalised form. Throws on bad input. */
  async setTabletAddress(input) {
    const address = normalizeAddress(input);
    if (address === DEFAULT_BASE_URL) delete this.data.tabletAddress;
    else this.data.tabletAddress = address;
    await this.save();
    return address;
  }

  async resetTabletAddress() {
    delete this.data.tabletAddress;
    await this.save();
    return DEFAULT_BASE_URL;
  }

  /** { mode: 'system' | 'light' | 'dark', theme: theme id, darkPages: 'notebooks' | 'all' | 'off' } */
  get appearance() {
    const saved = this.data.appearance ?? {};
    const mode = MODES.includes(saved.mode) ? saved.mode : 'system';
    const darkPages = DARK_PAGES.includes(saved.darkPages) ? saved.darkPages : 'notebooks';
    return { mode, theme: themeById(saved.theme ?? DEFAULT_THEME_ID).id, darkPages };
  }

  async setAppearance({ mode, theme, darkPages } = {}) {
    const next = { ...this.appearance };
    if (MODES.includes(mode)) next.mode = mode;
    if (typeof theme === 'string') next.theme = themeById(theme).id;
    if (DARK_PAGES.includes(darkPages)) next.darkPages = darkPages;
    this.data.appearance = next;
    await this.save();
    return next;
  }

  /** Skip notebooks whose modified date matches the last download (default on). */
  get skipUnchanged() {
    return this.data.skipUnchanged !== false;
  }

  async setSkipUnchanged(value) {
    this.data.skipUnchanged = Boolean(value);
    await this.save();
  }

  /** Also save each notebook as .rmdoc (default off). */
  get rmdocBackups() {
    return this.data.rmdocBackups === true;
  }

  /**
   * Where the .rmdoc backups go: null (next to the PDFs, the default), a folder relative to the
   * save-to folder, or the absolute path of one elsewhere. See backupLocation in store.js.
   */
  get backupsFolder() {
    return typeof this.data.backupsFolder === 'string' && this.data.backupsFolder ? this.data.backupsFolder : null;
  }

  async setBackupsFolder(folder) {
    if (folder) this.data.backupsFolder = String(folder);
    else delete this.data.backupsFolder;
    await this.save();
  }

  /** Move a PDF (or .rmdoc) that a newer version replaces into _versions (default off). */
  get keepVersions() {
    return this.data.keepVersions === true;
  }

  /** Download everything when the tablet connects while the window is open (default off). */
  get autoDownload() {
    return this.data.autoDownload === true;
  }

  /**
   * While the tablet is connected and the window is open, reload the list of notes every few
   * minutes and download the ones that are new or changed (default off).
   */
  get autoSync() {
    return this.data.autoSync === true;
  }

  /** Open the window where it was last time, at the same size (default on). */
  get rememberWindow() {
    return this.data.rememberWindow !== false;
  }

  /** Where the window was: { x, y, width, height, maximized, fullScreen }, or null. */
  get windowState() {
    return parseWindowState(this.data.windowState);
  }

  /** Not saved to disk yet: follow with save() or saveNow(). null forgets it. */
  set windowState(state) {
    if (state) this.data.windowState = state;
    else delete this.data.windowState;
  }

  get autoSyncMinutes() {
    return SYNC_MINUTES.includes(this.data.autoSyncMinutes) ? this.data.autoSyncMinutes : DEFAULT_SYNC_MINUTES;
  }

  async setAutoSyncMinutes(minutes) {
    if (!SYNC_MINUTES.includes(minutes)) throw new Error('Unknown interval');
    this.data.autoSyncMinutes = minutes;
    await this.save();
  }

  /**
   * The app lock: { passcode: { salt, hash, N } | null (no lock), touchId, idleMinutes, onSleep }.
   * See applock.js for the passcode.
   */
  get lock() {
    const lock = this.data.lock ?? {};
    const p = lock.passcode;
    const passcode = typeof p?.salt === 'string' && typeof p.hash === 'string' && Number.isInteger(p.N) ? p : null;
    return {
      passcode,
      touchId: lock.touchId === true,
      idleMinutes: LOCK_MINUTES.includes(lock.idleMinutes) ? lock.idleMinutes : DEFAULT_LOCK_MINUTES,
      onSleep: lock.onSleep !== false,
    };
  }

  async setLock(change) {
    const next = { ...this.lock };
    if ('passcode' in change) next.passcode = change.passcode;
    if (typeof change.touchId === 'boolean') next.touchId = change.touchId;
    if (typeof change.onSleep === 'boolean') next.onSleep = change.onSleep;
    if ('idleMinutes' in change) {
      if (!LOCK_MINUTES.includes(change.idleMinutes)) throw new Error('Unknown time');
      next.idleMinutes = change.idleMinutes;
    }
    if (!next.passcode) next.touchId = false;
    this.data.lock = next;
    await this.save();
    return next;
  }

  /**
   * An encrypted folder's key remembered on this computer ("Remember on this computer"), as the
   * system keychain protected it (Electron safeStorage, base64), by vault id.
   */
  rememberedKey(vaultId) {
    const value = this.data.rememberedKeys?.[vaultId];
    return typeof value === 'string' ? value : null;
  }

  async setRememberedKey(vaultId, value) {
    const keys = { ...(this.data.rememberedKeys ?? {}) };
    if (value) keys[vaultId] = value;
    else delete keys[vaultId];
    this.data.rememberedKeys = keys;
    await this.save();
  }

  /** Sets one of the on/off settings above. */
  async setFlag(name, value) {
    if (!FLAGS.includes(name)) throw new Error(`Unknown setting ${name}`);
    this.data[name] = Boolean(value);
    await this.save();
  }

  /** Tablets saved under a name: [{ name, address }]. */
  get tablets() {
    return Array.isArray(this.data.tablets)
      ? this.data.tablets.filter((t) => typeof t?.name === 'string' && typeof t.address === 'string')
      : [];
  }

  /** Saves `address` under `name`, replacing an entry with the same address. Returns the list. */
  async saveTablet(name, input) {
    const label = String(name ?? '').trim().slice(0, MAX_TABLET_NAME);
    if (!label) throw new Error('Give the tablet a name');
    const address = normalizeAddress(input);
    const others = this.tablets.filter((t) => t.address !== address);
    if (others.length >= MAX_TABLETS) throw new Error(`Up to ${MAX_TABLETS} tablets can be saved`);
    this.data.tablets = [...others, { name: label, address }];
    await this.save();
    return this.tablets;
  }

  async removeTablet(address) {
    this.data.tablets = this.tablets.filter((t) => t.address !== address);
    await this.save();
    return this.tablets;
  }

  async setDestination(dir) {
    this.data.destination = dir;
    await this.save();
  }

  /** One save at a time: two at once would share the temp file and could leave it empty. */
  save() {
    const write = async () => {
      await fsp.mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      await fsp.writeFile(tmp, JSON.stringify(this.data, null, 2));
      await fsp.rename(tmp, this.file);
    };
    this.saving = (this.saving ?? Promise.resolve()).then(write, write);
    return this.saving;
  }

  /** Saves before returning, for when the app is about to quit and wouldn't wait for save(). */
  saveNow() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.quit.tmp`; // not save()'s: one may be under way
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { Config, defaultDestination, FLAGS, SYNC_MINUTES, LOCK_MINUTES };
