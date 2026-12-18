'use strict';

// Encryption for the notes folder (and the app's caches of note content).
//
// A random 256-bit key (the folder key) encrypts every file with AES-256-GCM. The folder key
// is itself encrypted with a key derived from the user's password (scrypt), and kept in
// .arem-vault.json inside the folder, so the folder can be opened on any computer that has
// the app and the password. There is no other copy and no recovery: a forgotten password
// means the notes can't be decrypted.
//
// An encrypted file: "AREM" 0x01 0x00 | 12-byte IV | ciphertext | 16-byte GCM tag.

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');

const MAGIC = Buffer.from([0x41, 0x52, 0x45, 0x4d, 0x01, 0x00]); // "AREM" v1
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + IV_BYTES;
const OVERHEAD = HEADER_BYTES + TAG_BYTES; // bytes an encrypted file has on top of its content
const SUFFIX = '.arem';

const VAULT_FILE = '.arem-vault.json';
const VAULT_FORMAT = 'flosforge-arem-vault';
const NAME_MODES = ['hidden', 'visible'];
const MIN_PASSWORD = 8;
// ~0.5 s and 128 MB on a recent laptop: slow enough to make guessing expensive.
const SCRYPT = { N: 2 ** 17, r: 8, p: 1 };

class VaultError extends Error {
  constructor(message) {
    super(message);
    this.name = 'VaultError';
  }
}

// ---------------------------------------------------------------------------
// Keys

function scrypt(password, salt, { N, r, p }) {
  // A header from elsewhere must not be able to make us allocate gigabytes.
  if (!(Number.isInteger(N) && N >= 2 ** 14 && N <= 2 ** 20 && (N & (N - 1)) === 0 && r >= 1 && r <= 16 && p >= 1 && p <= 4)) {
    return Promise.reject(new VaultError('The encryption settings in this folder are not valid'));
  }
  return new Promise((resolve, reject) =>
    crypto.scrypt(String(password).normalize('NFC'), salt, 32, { N, r, p, maxmem: 256 * N * r }, (err, key) => (err ? reject(err) : resolve(key)))
  );
}

/** The keys used for file contents and for file names, from the folder key. */
function subkeys(folderKey) {
  const derive = (info) => Buffer.from(crypto.hkdfSync('sha256', folderKey, Buffer.alloc(0), info, 32));
  return { files: derive('arem files v1'), names: derive('arem names v1') };
}

function checkPassword(password) {
  if (typeof password !== 'string' || [...password].length < MIN_PASSWORD) {
    throw new VaultError(`Use at least ${MIN_PASSWORD} characters`);
  }
  if (password.length > 1024) throw new VaultError('That password is too long');
}

// ---------------------------------------------------------------------------
// Buffers

const isSealed = (bytes) => bytes.length >= OVERHEAD && bytes.subarray(0, MAGIC.length).equals(MAGIC);

function seal(key, plain) {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  return Buffer.concat([MAGIC, iv, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

function open(key, data) {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
  if (!isSealed(bytes)) throw new VaultError('Not an encrypted file');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(MAGIC.length, HEADER_BYTES));
  decipher.setAuthTag(bytes.subarray(bytes.length - TAG_BYTES));
  try {
    return Buffer.concat([decipher.update(bytes.subarray(HEADER_BYTES, bytes.length - TAG_BYTES)), decipher.final()]);
  } catch {
    throw new VaultError('The file could not be decrypted (wrong key, or the file is damaged)');
  }
}

// ---------------------------------------------------------------------------
// Files (streamed: notebooks can be hundreds of megabytes)

/** Encrypts the file at src into dst. */
async function sealFile(key, src, dst) {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  await pipeline(
    fs.createReadStream(src),
    async function* (source) {
      yield Buffer.concat([MAGIC, iv]);
      for await (const chunk of source) yield cipher.update(chunk);
      yield cipher.final();
      yield cipher.getAuthTag();
    },
    fs.createWriteStream(dst)
  );
}

/** Decrypts the file at src into `sink` (a writable stream). Rejects on a wrong key or damage. */
async function openFileInto(key, src, sink) {
  const handle = await fsp.open(src, 'r');
  let header;
  let tag;
  let size;
  try {
    size = (await handle.stat()).size;
    if (size < OVERHEAD) throw new VaultError('Not an encrypted file');
    header = Buffer.alloc(HEADER_BYTES);
    tag = Buffer.alloc(TAG_BYTES);
    await handle.read(header, 0, HEADER_BYTES, 0);
    await handle.read(tag, 0, TAG_BYTES, size - TAG_BYTES);
  } finally {
    await handle.close();
  }
  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw new VaultError('Not an encrypted file');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, header.subarray(MAGIC.length));
  decipher.setAuthTag(tag);
  const body = size > OVERHEAD ? fs.createReadStream(src, { start: HEADER_BYTES, end: size - TAG_BYTES - 1 }) : [];
  await pipeline(
    body,
    async function* (source) {
      for await (const chunk of source) yield decipher.update(chunk);
      try {
        yield decipher.final();
      } catch {
        throw new VaultError('The file could not be decrypted (wrong key, or the file is damaged)');
      }
    },
    sink
  );
}

async function openFile(key, src, dst) {
  try {
    await openFileInto(key, src, fs.createWriteStream(dst));
  } catch (err) {
    await fsp.rm(dst, { force: true }).catch(() => {});
    throw err;
  }
}

/** SHA-256 (hex) of an encrypted file's content. */
async function hashSealedFile(key, src) {
  const hash = crypto.createHash('sha256');
  await openFileInto(key, src, hash);
  return hash.digest('hex');
}

/** True if the file starts like one this module encrypted. */
async function isSealedFile(file) {
  const handle = await fsp.open(file, 'r').catch(() => null);
  if (!handle) return false;
  try {
    const head = Buffer.alloc(MAGIC.length);
    const { bytesRead } = await handle.read(head, 0, MAGIC.length, 0);
    return bytesRead === MAGIC.length && head.equals(MAGIC);
  } finally {
    await handle.close();
  }
}

// ---------------------------------------------------------------------------
// The vault header (.arem-vault.json in the notes folder)

/**
 * A new header for `password`, and the new folder key. `names`: 'hidden' (files get
 * meaningless names) or 'visible' (folders and names stay, contents are encrypted).
 */
async function createVault(password, names) {
  checkPassword(password);
  if (!NAME_MODES.includes(names)) throw new VaultError('Choose whether to hide the names');
  const folderKey = crypto.randomBytes(32);
  const header = {
    format: VAULT_FORMAT,
    version: 1,
    id: crypto.randomUUID(),
    names,
    status: 'encrypting', // 'encrypting' | 'ready' | 'decrypting'
    created: new Date().toISOString(),
    ...(await wrapKey(folderKey, password)),
  };
  return { header, folderKey };
}

async function wrapKey(folderKey, password) {
  const salt = crypto.randomBytes(16);
  const kek = await scrypt(password, salt, SCRYPT);
  return { kdf: { name: 'scrypt', ...SCRYPT, salt: salt.toString('base64') }, key: seal(kek, folderKey).toString('base64') };
}

/** The folder key, if `password` is right. Rejects with VaultError('Wrong password') if not. */
async function unlockVault(header, password) {
  if (typeof password !== 'string' || !password) throw new VaultError('Enter the password');
  const { kdf } = header;
  const kek = await scrypt(password, Buffer.from(kdf.salt, 'base64'), kdf);
  let folderKey;
  try {
    folderKey = open(kek, Buffer.from(header.key, 'base64'));
  } catch {
    throw new VaultError('Wrong password');
  }
  if (folderKey.length !== 32) throw new VaultError('The encryption key in this folder is damaged');
  return folderKey;
}

/** The header with the folder key wrapped under a new password (the files are unchanged). */
async function rewrapVault(header, folderKey, newPassword) {
  checkPassword(newPassword);
  return { ...header, ...(await wrapKey(folderKey, newPassword)), passwordChanged: new Date().toISOString() };
}

function validHeader(data) {
  return (
    data?.format === VAULT_FORMAT &&
    data.version === 1 &&
    typeof data.id === 'string' &&
    NAME_MODES.includes(data.names) &&
    ['encrypting', 'ready', 'decrypting'].includes(data.status) &&
    data.kdf?.name === 'scrypt' &&
    typeof data.kdf.salt === 'string' &&
    typeof data.key === 'string'
  );
}

/**
 * The folder's vault header, or null if the folder isn't encrypted. Rejects if the header is
 * there but unreadable: the folder must then never be treated as unencrypted.
 */
async function readVault(dir) {
  let text;
  try {
    text = await fsp.readFile(path.join(dir, VAULT_FILE), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  if (!validHeader(data)) throw new VaultError(`${VAULT_FILE} in the notes folder is damaged`);
  return data;
}

async function writeVault(dir, header) {
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, VAULT_FILE);
  const tmp = `${file}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(header, null, 2));
  await fsp.rename(tmp, file);
}

async function removeVault(dir) {
  await fsp.rm(path.join(dir, VAULT_FILE), { force: true });
}

module.exports = {
  VaultError,
  OVERHEAD,
  SUFFIX,
  VAULT_FILE,
  MIN_PASSWORD,
  NAME_MODES,
  subkeys,
  seal,
  open,
  isSealed,
  sealFile,
  openFile,
  hashSealedFile,
  isSealedFile,
  checkPassword,
  createVault,
  unlockVault,
  rewrapVault,
  readVault,
  writeVault,
  removeVault,
};
