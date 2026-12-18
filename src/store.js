'use strict';

// Where the notes go in the save-to folder. Everything sync.js saves goes through a store,
// addressed by relative paths such as "Work/Sketches.pdf":
//
//   PlainStore      the path itself (the default)
//   EncryptedStore  encrypted with the folder key (see vault.js); with names 'visible' at
//                   "Work/Sketches.pdf.arem", with names 'hidden' at "<hmac of the path>.arem"
//                   at the top of the folder. Content is downloaded to a temp file outside the
//                   folder and encrypted into it, so no unencrypted copy is ever written there
//                   (the folder is often synced to Google Drive).
//
// The manifest (what was downloaded, from which note) is encrypted too; with hidden names it's
// the only way back from a file to its note, so the previous one is kept as a backup.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');

const vault = require('./vault');

// Lives in the destination folder so the sync state moves with the PDFs.
const MANIFEST_NAME = '.remarkable-sync.json';
const SEALED_MANIFEST = '.remarkable-sync.arem';
const SEALED_MANIFEST_BACKUP = '.remarkable-sync.backup.arem';
const TEMP_SUFFIX = '.rmsync.part';
// Copies that a newer version replaced (with "Keep older versions" on), in the same folders.
const VERSIONS_DIR = '_versions';

const emptyManifest = () => ({ version: 2, docs: {} });
const validManifest = (data) => data?.version === 2 && typeof data.docs === 'object' && data.docs !== null;

async function removeQuietly(file) {
  await fsp.rm(file, { force: true }).catch(() => {});
}

async function fileSize(file) {
  try {
    return (await fsp.stat(file)).size;
  } catch {
    return -1;
  }
}

async function hashFile(file) {
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest('hex');
}

const key = (relPath) => relPath.toLowerCase(); // APFS is case-insensitive by default

/** The absolute path of relPath under destDir; throws if it would end up outside destDir. */
function absolute(destDir, relPath) {
  const root = path.resolve(destDir);
  const file = path.resolve(root, ...String(relPath).split('/'));
  if (file === root || !file.startsWith(root + path.sep)) throw new Error(`Not a path inside the save-to folder: ${relPath}`);
  return file;
}

const LOCKED_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

/**
 * Renames tmp over file (an atomic overwrite). On Windows that fails while another app has the
 * file open, or Google Drive is uploading it: retry briefly, then fail just this notebook (an
 * error without a code, so the run goes on) instead of stopping the whole download.
 */
async function replaceFile(tmp, file) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fsp.rename(tmp, file);
    } catch (err) {
      if (!LOCKED_CODES.has(err.code) || !((await fileSize(file)) >= 0)) throw err;
      if (attempt === 4) throw new Error(`${path.basename(file)} is open in another app, or locked; close it and download again`);
      await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
    }
  }
}

/** The temp file next to `file` that a download or conversion writes first. */
const tempNextTo = (file) => path.join(path.dirname(file), `.${path.basename(file)}${TEMP_SUFFIX}`);

/** Removes `dir` and then its parents while they're empty, up to (not including) root. */
async function removeEmptyDirs(dir, root) {
  const top = path.resolve(root);
  for (let d = path.resolve(dir); d !== top && d.startsWith(top + path.sep); d = path.dirname(d)) {
    if (!(await fsp.rmdir(d).then(() => true, () => false))) return;
  }
}

class PlainStore {
  constructor(destDir) {
    this.destDir = destDir;
    this.encrypted = false;
  }

  /** Where relPath is on disk. */
  physical(relPath) {
    return absolute(this.destDir, relPath);
  }

  /** Where a download for finalPath (a physical path) is written before commit(). */
  tempFor(finalPath) {
    return tempNextTo(finalPath);
  }

  /** The content's size in bytes, or -1 if it isn't there. */
  size(relPath) {
    return fileSize(this.physical(relPath));
  }

  /** SHA-256 of the content. */
  hash(relPath) {
    return hashFile(this.physical(relPath));
  }

  /** Moves a finished download (tmp, from tempFor) into place at relPath. */
  commit(tmp, relPath) {
    return replaceFile(tmp, this.physical(relPath));
  }

  /** Remembers a copy put into _versions (see keepOldVersion). */
  addedVersion() {}

  async hasManifest() {
    return (await fileSize(path.join(this.destDir, MANIFEST_NAME))) >= 0;
  }

  async loadManifest() {
    try {
      const data = JSON.parse(await fsp.readFile(path.join(this.destDir, MANIFEST_NAME), 'utf8'));
      if (validManifest(data)) return data;
    } catch {
      // Missing or corrupt: start fresh. Worst case is re-downloading everything once.
    }
    return emptyManifest();
  }

  async saveManifest(manifest) {
    const file = path.join(this.destDir, MANIFEST_NAME);
    const tmp = `${file}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(manifest, null, 2));
    await fsp.rename(tmp, file);
  }

  async removeManifest() {
    await removeQuietly(path.join(this.destDir, MANIFEST_NAME));
  }

  /** The content of relPath. */
  readFile(relPath) {
    return fsp.readFile(this.physical(relPath));
  }
}

class EncryptedStore extends PlainStore {
  /**
   * folderKey: from vault.js. names: 'hidden' | 'visible'. tempDir: a folder outside destDir
   * (the app's own data folder) where downloads land before they're encrypted.
   */
  constructor(destDir, { folderKey, names, tempDir }) {
    super(destDir);
    if (!vault.NAME_MODES.includes(names)) throw new Error('Bad name mode');
    this.encrypted = true;
    this.names = names;
    this.tempDir = tempDir;
    const keys = vault.subkeys(folderKey);
    this.fileKey = keys.files;
    this.nameKey = keys.names;
    this.versionsAdded = new Set();
  }

  physical(relPath) {
    if (this.names === 'visible') return absolute(this.destDir, `${relPath}${vault.SUFFIX}`);
    absolute(this.destDir, relPath); // same checks as visible names
    const name = crypto.createHmac('sha256', this.nameKey).update(key(relPath)).digest('hex').slice(0, 40);
    return path.join(this.destDir, `${name}${vault.SUFFIX}`);
  }

  tempFor(finalPath) {
    return path.join(this.tempDir, `${crypto.randomUUID()}${TEMP_SUFFIX}`);
  }

  async size(relPath) {
    const size = await fileSize(this.physical(relPath));
    return size < 0 ? -1 : Math.max(0, size - vault.OVERHEAD);
  }

  hash(relPath) {
    return vault.hashSealedFile(this.fileKey, this.physical(relPath));
  }

  async commit(tmp, relPath) {
    const file = this.physical(relPath);
    const sealed = tempNextTo(file);
    try {
      await vault.sealFile(this.fileKey, tmp, sealed);
      await replaceFile(sealed, file);
    } catch (err) {
      await removeQuietly(sealed);
      throw err;
    } finally {
      await removeQuietly(tmp);
    }
  }

  addedVersion(relPath) {
    this.versionsAdded.add(relPath);
  }

  async hasManifest() {
    return (await fileSize(path.join(this.destDir, SEALED_MANIFEST))) >= 0;
  }

  /**
   * Only a missing manifest counts as empty: one that doesn't decrypt is an error, or the next
   * save would replace it with an empty one (with hidden names, that loses every name).
   */
  async loadManifest() {
    const read = async (name) => {
      const bytes = await fsp.readFile(path.join(this.destDir, name));
      const data = JSON.parse(vault.open(this.fileKey, bytes).toString('utf8'));
      if (!validManifest(data)) throw new vault.VaultError('The list of saved notes is damaged');
      return data;
    };
    try {
      return await read(SEALED_MANIFEST);
    } catch (err) {
      if (err.code === 'ENOENT' && !(await fileSize(path.join(this.destDir, SEALED_MANIFEST_BACKUP)) >= 0)) return emptyManifest();
      // A crash mid-save, or damage: the previous version is the best there is.
      return read(SEALED_MANIFEST_BACKUP).catch(() => {
        throw err.code === 'ENOENT' ? err : new vault.VaultError('The list of saved notes in the encrypted folder could not be decrypted');
      });
    }
  }

  async saveManifest(manifest) {
    if (this.versionsAdded.size) {
      manifest.versions = [...new Set([...(manifest.versions ?? []), ...this.versionsAdded])];
      this.versionsAdded.clear();
    }
    const file = path.join(this.destDir, SEALED_MANIFEST);
    const tmp = `${file}.tmp`;
    await fsp.writeFile(tmp, vault.seal(this.fileKey, Buffer.from(JSON.stringify(manifest))));
    if ((await fileSize(file)) >= 0) await fsp.copyFile(file, path.join(this.destDir, SEALED_MANIFEST_BACKUP)).catch(() => {});
    await fsp.rename(tmp, file);
  }

  async removeManifest() {
    await removeQuietly(path.join(this.destDir, SEALED_MANIFEST));
    await removeQuietly(path.join(this.destDir, SEALED_MANIFEST_BACKUP));
  }

  async readFile(relPath) {
    return vault.open(this.fileKey, await fsp.readFile(this.physical(relPath)));
  }
}

/** Copies in _versions of an unencrypted folder: relative paths. */
async function plainVersions(destDir) {
  const root = path.join(destDir, VERSIONS_DIR);
  const entries = await fsp.readdir(root, { recursive: true }).catch(() => []);
  const files = [];
  for (const entry of entries) {
    const rel = `${VERSIONS_DIR}/${entry.split(path.sep).join('/')}`;
    if (rel.endsWith(TEMP_SUFFIX) || rel.endsWith(vault.SUFFIX)) continue;
    if ((await fsp.stat(path.join(root, entry)).catch(() => null))?.isFile()) files.push(rel);
  }
  return files;
}

/**
 * Re-writes every file the manifest knows (PDFs, .rmdoc backups, older versions) from one store
 * into the other: plain -> encrypted to encrypt the folder, encrypted -> plain to decrypt it.
 * Files nobody downloaded are left alone. Safe to run again after an interruption: the old
 * copy is only removed once the new one is in place, and the old manifest last of all.
 * Resolves to { total, converted, failed: [{ name, error }] }; with failures, the old manifest
 * stays, so a later run finishes the job.
 */
async function convertFolder({ from, to, onProgress = () => {} }) {
  if (from.encrypted === to.encrypted) throw new Error('Nothing to convert');
  // Until the old manifest is removed, it's the one that's up to date.
  const manifest = (await from.hasManifest()) ? await from.loadManifest() : await to.loadManifest();
  const versions = new Set(manifest.versions ?? []);
  if (!from.encrypted) for (const rel of await plainVersions(from.destDir)) versions.add(rel);

  const files = new Map();
  for (const entry of Object.values(manifest.docs)) {
    for (const file of [entry?.file, entry?.rmdoc?.file]) if (typeof file === 'string') files.set(key(file), file);
  }
  for (const file of versions) files.set(key(file), file);

  const summary = { total: files.size, converted: 0, failed: [] };
  for (const [index, rel] of [...files.values()].entries()) {
    onProgress({ current: index + 1, total: files.size, name: path.posix.basename(rel) });
    try {
      if (await convertFile(from, to, rel)) summary.converted += 1;
    } catch (err) {
      if (['ENOSPC', 'EROFS', 'EDQUOT'].includes(err.code)) throw Object.assign(err, { summary });
      summary.failed.push({ name: rel, error: err.message });
    }
  }
  if (summary.failed.length) return summary;

  const next = { ...manifest };
  if (to.encrypted) next.versions = [...versions];
  else delete next.versions;
  await to.saveManifest(next);
  await from.removeManifest();
  return summary;
}

/** One file from one store to the other. Resolves to true if it was converted now. */
async function convertFile(from, to, rel) {
  const src = from.physical(rel);
  const dst = to.physical(rel);
  if ((await fileSize(src)) < 0) return false; // done already, or deleted by the user
  await fsp.mkdir(path.dirname(dst), { recursive: true });
  const tmp = tempNextTo(dst);
  try {
    if (to.encrypted) await vault.sealFile(to.fileKey, src, tmp);
    else await vault.openFile(from.fileKey, src, tmp);
    await replaceFile(tmp, dst);
  } catch (err) {
    await removeQuietly(tmp);
    throw err;
  }
  await fsp.rm(src, { force: true });
  await removeEmptyDirs(path.dirname(src), from.destDir);
  return true;
}

module.exports = {
  PlainStore,
  EncryptedStore,
  convertFolder,
  absolute,
  fileSize,
  hashFile,
  key,
  removeQuietly,
  removeEmptyDirs,
  replaceFile,
  tempNextTo,
  MANIFEST_NAME,
  SEALED_MANIFEST,
  TEMP_SUFFIX,
  VERSIONS_DIR,
};
