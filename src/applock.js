'use strict';

// The app lock's passcode: only a salted scrypt hash of it is stored (in config.json).
//
// The lock is a privacy screen for the window, not encryption: whoever can read this computer's
// files can read an unencrypted notes folder without the app. Encrypting the notes folder
// (vault.js) is what protects the notes themselves.

const crypto = require('node:crypto');

const MIN_PASSCODE = 4;
const N = 2 ** 15; // fast enough to check on every unlock, slow enough to make guessing costly

function checkPasscode(passcode) {
  if (typeof passcode !== 'string' || [...passcode].length < MIN_PASSCODE) throw new Error(`Use at least ${MIN_PASSCODE} characters`);
  if (passcode.length > 256) throw new Error('That passcode is too long');
}

function derive(passcode, salt, n) {
  return new Promise((resolve, reject) =>
    crypto.scrypt(String(passcode).normalize('NFC'), salt, 32, { N: n, r: 8, p: 1, maxmem: 256 * n * 8 }, (err, key) => (err ? reject(err) : resolve(key)))
  );
}

/** { salt, hash, N } to store for this passcode. */
async function hashPasscode(passcode) {
  checkPasscode(passcode);
  const salt = crypto.randomBytes(16);
  return { salt: salt.toString('base64'), hash: (await derive(passcode, salt, N)).toString('base64'), N };
}

/** True if `passcode` matches the stored record. */
async function verifyPasscode(passcode, record) {
  if (typeof passcode !== 'string' || !passcode || !record) return false;
  if (!(Number.isInteger(record.N) && record.N >= 2 ** 12 && record.N <= 2 ** 18)) return false;
  const expected = Buffer.from(record.hash, 'base64');
  const actual = await derive(passcode, Buffer.from(record.salt, 'base64'), record.N);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

/**
 * Slows down guessing: after `free` wrong tries in a row, each further one makes the next wait
 * twice as long (from `baseMs`, up to `maxMs`). A right one resets it.
 */
class Throttle {
  constructor({ free = 5, baseMs = 30000, maxMs = 15 * 60000, now = () => Date.now() } = {}) {
    Object.assign(this, { free, baseMs, maxMs, now, failures: 0, until: 0 });
  }

  /** Milliseconds until the next try is allowed (0: now). */
  wait() {
    return Math.max(0, this.until - this.now());
  }

  failed() {
    this.failures += 1;
    const over = this.failures - this.free;
    if (over >= 0) this.until = this.now() + Math.min(this.maxMs, this.baseMs * 2 ** over);
  }

  succeeded() {
    this.failures = 0;
    this.until = 0;
  }
}

module.exports = { hashPasscode, verifyPasscode, checkPasscode, Throttle, MIN_PASSCODE };
