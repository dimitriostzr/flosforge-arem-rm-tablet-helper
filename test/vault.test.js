'use strict';

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');

const vault = require('../src/vault');
const { PlainStore, EncryptedStore, convertFolder, MANIFEST_NAME, SEALED_MANIFEST, TEMP_SUFFIX } = require('../src/store');
const { syncAll, exportDocuments, fetchPdf, savedCopies, savedFile, localLibrary, moveBackups } = require('../src/sync');
const { RemarkableClient } = require('../src/remarkable');
const { createMockTablet, fakePdf, fakeRmdoc } = require('./mock-tablet');

const FAST = { probeTimeoutMs: 300, listTimeoutMs: 1000, responseTimeoutMs: 1000, stallTimeoutMs: 300 };
const { tmpDir } = require('./tmp');
const allFiles = async (dir) =>
  (await fsp.readdir(dir, { recursive: true }).catch(() => []))
    .map((f) => f.split(path.sep).join('/'))
    .sort();
const filesOnly = async (dir) => {
  const out = [];
  for (const f of await allFiles(dir)) if ((await fsp.stat(path.join(dir, f))).isFile()) out.push(f);
  return out;
};

describe('vault: buffers and files', () => {
  const key = crypto.randomBytes(32);

  test('seal/open round-trips, and tampering or a wrong key is caught', () => {
    const plain = Buffer.from('Meeting notes: the secret plan');
    const sealed = vault.seal(key, plain);
    assert.ok(vault.isSealed(sealed));
    assert.equal(sealed.length, plain.length + vault.OVERHEAD);
    assert.ok(!sealed.includes(Buffer.from('secret')), 'no plaintext in the output');
    assert.deepEqual(vault.open(key, sealed), plain);
    assert.notDeepEqual(vault.seal(key, plain), sealed, 'a fresh IV each time');

    const tampered = Buffer.from(sealed);
    tampered[25] ^= 1;
    assert.throws(() => vault.open(key, tampered), { name: 'VaultError' });
    assert.throws(() => vault.open(crypto.randomBytes(32), sealed), { name: 'VaultError' });
    assert.throws(() => vault.open(key, Buffer.from('%PDF-1.4 hello world, not encrypted at all')), /Not an encrypted file/);
  });

  test('files are encrypted and decrypted as streams, empty ones too', async () => {
    const dir = await tmpDir();
    const big = crypto.randomBytes(3 * 1024 * 1024 + 17);
    for (const [name, content] of [['big', big], ['empty', Buffer.alloc(0)]]) {
      const src = path.join(dir, `${name}.pdf`);
      await fsp.writeFile(src, content);
      await vault.sealFile(key, src, `${src}.arem`);
      assert.ok(await vault.isSealedFile(`${src}.arem`));
      assert.equal((await fsp.stat(`${src}.arem`)).size, content.length + vault.OVERHEAD);
      assert.equal(await vault.hashSealedFile(key, `${src}.arem`), crypto.createHash('sha256').update(content).digest('hex'));
      await vault.openFile(key, `${src}.arem`, `${src}.out`);
      assert.deepEqual(await fsp.readFile(`${src}.out`), content);
      assert.deepEqual(vault.open(key, await fsp.readFile(`${src}.arem`)), content);
    }
    assert.ok(!(await vault.isSealedFile(path.join(dir, 'big.pdf'))));

    // A damaged file fails, and leaves no half-written output behind.
    const damaged = path.join(dir, 'big.pdf.arem');
    const bytes = await fsp.readFile(damaged);
    bytes[bytes.length - 100] ^= 1;
    await fsp.writeFile(damaged, bytes);
    await assert.rejects(vault.openFile(key, damaged, path.join(dir, 'damaged.out')), { name: 'VaultError' });
    await assert.rejects(fsp.stat(path.join(dir, 'damaged.out')), { code: 'ENOENT' });
  });
});

describe('vault: password and header', () => {
  test('the password unlocks the folder key; a wrong one does not; changing it keeps the key', async () => {
    const dir = await tmpDir();
    assert.equal(await vault.readVault(dir), null, 'no header: not encrypted');
    await assert.rejects(vault.createVault('short', 'hidden'), /at least 8/);
    await assert.rejects(vault.createVault('long enough', 'sideways'), /hide the names/);

    const { header, folderKey } = await vault.createVault('correct horse', 'hidden');
    assert.equal(header.status, 'encrypting');
    assert.ok(!JSON.stringify(header).includes(folderKey.toString('base64')), 'the key is never stored in the clear');
    await vault.writeVault(dir, header);
    const read = await vault.readVault(dir);
    assert.deepEqual(read, header);
    assert.deepEqual(await vault.unlockVault(read, 'correct horse'), folderKey);
    await assert.rejects(vault.unlockVault(read, 'Correct horse'), /Wrong password/);

    const changed = await vault.rewrapVault(header, folderKey, 'battery staple');
    assert.equal(changed.id, header.id);
    assert.deepEqual(await vault.unlockVault(changed, 'battery staple'), folderKey);
    await assert.rejects(vault.unlockVault(changed, 'correct horse'), /Wrong password/);
  });

  test('a damaged header is an error, never "not encrypted"; absurd scrypt settings are refused', async () => {
    const dir = await tmpDir();
    await fsp.writeFile(path.join(dir, vault.VAULT_FILE), '{"format":');
    await assert.rejects(vault.readVault(dir), /damaged/);
    const { header } = await vault.createVault('correct horse', 'visible');
    await assert.rejects(vault.unlockVault({ ...header, kdf: { ...header.kdf, N: 2 ** 30 } }, 'correct horse'), /not valid/);
  });
});

describe('encrypted downloads against a mock tablet', () => {
  let tablet;
  let client;
  let dest;
  let tempDir;
  const folderKey = crypto.randomBytes(32);
  const docs = () => [
    { ID: 'folder-1', VissibleName: 'Work', Type: 'CollectionType' },
    { ID: 'id-0001', VissibleName: 'Secret plan', ModifiedClient: '2026-01-01T00:00:00Z' },
    { ID: 'id-0002', VissibleName: 'Ideas', ModifiedClient: '2026-01-02T00:00:00Z', Parent: 'folder-1' },
  ];
  const doc = (id) => tablet.docs.find((d) => d.ID === id);
  const store = (names) => new EncryptedStore(dest, { folderKey, names, tempDir });

  beforeEach(async () => {
    tablet = createMockTablet({ docs: docs(), busyDelayMs: 50 });
    client = new RemarkableClient({ baseUrl: await tablet.start(), ...FAST });
    const root = await tmpDir();
    dest = path.join(root, 'reMarkable_PDFs');
    tempDir = path.join(root, 'app-data', 'vault-tmp');
  });
  afterEach(async () => tablet?.server.listening && tablet.stop());

  test('visible names: folders and names stay, every file is encrypted, nothing unencrypted is left', async () => {
    const enc = store('visible');
    const summary = await syncAll({ client, store: enc });
    assert.equal(summary.downloaded, 2);
    assert.deepEqual(await filesOnly(dest), [SEALED_MANIFEST, '.remarkable-sync.backup.arem', 'Secret plan.pdf.arem', 'Work/Ideas.pdf.arem']);
    assert.deepEqual(await filesOnly(tempDir), [], 'temp files are cleaned up');
    for (const f of await filesOnly(dest)) {
      const bytes = await fsp.readFile(path.join(dest, f));
      assert.ok(vault.isSealed(bytes), `${f} is encrypted`);
      assert.ok(!bytes.includes(Buffer.from('%PDF')) && !bytes.includes(Buffer.from('Secret plan')), `${f} leaks nothing`);
    }
    assert.deepEqual(await enc.readFile('Secret plan.pdf'), fakePdf('Secret plan'));

    // Unchanged notes are skipped without downloading, like unencrypted ones.
    tablet.requests.length = 0;
    const again = await syncAll({ client, store: enc });
    assert.equal(again.unchanged, 2);
    assert.deepEqual(tablet.requests.filter((r) => r.startsWith('/download/')), []);

    // And all the readers see the notes, with paths to the encrypted files.
    const found = await savedCopies(enc, [{ id: 'id-0001', modified: '2026-01-01T00:00:00Z' }]);
    assert.equal(found.get('id-0001'), path.join(dest, 'Secret plan.pdf.arem'));
    assert.equal((await savedFile(enc, 'id-0002')).file, path.join(dest, 'Work', 'Ideas.pdf.arem'));
    const lib = await localLibrary(enc);
    assert.deepEqual(lib.docs.map((d) => d.name).sort(), ['Ideas', 'Secret plan']);
  });

  test('hidden names: only meaningless names; renames, edits and older versions still work', async () => {
    const enc = store('hidden');
    await syncAll({ client, store: enc, keepVersions: true });
    const names = await filesOnly(dest);
    assert.equal(names.filter((f) => /^[0-9a-f]{40}\.arem$/.test(f)).length, 2);
    for (const f of names) assert.match(f, /^([0-9a-f]{40}|\.remarkable-sync(\.backup)?)\.arem$/);

    doc('id-0001').ModifiedClient = '2026-02-01T00:00:00Z';
    doc('id-0001').body = fakePdf('Secret plan', 2);
    doc('id-0002').VissibleName = 'Better ideas';
    await syncAll({ client, store: enc, keepVersions: true });

    assert.deepEqual(await enc.readFile('Secret plan.pdf'), fakePdf('Secret plan', 2));
    assert.deepEqual(await enc.readFile('Work/Better ideas.pdf'), fakePdf('Better ideas'));
    assert.equal(await enc.size('Work/Ideas.pdf'), -1, 'the old name is gone');
    const manifest = await enc.loadManifest();
    // The edited note's and the renamed note's previous copies, recorded so they can be found again.
    assert.equal(manifest.versions.length, 2);
    const old = await Promise.all(manifest.versions.map((v) => enc.readFile(v)));
    assert.ok(old.some((b) => b.equals(fakePdf('Secret plan'))));
    assert.ok(old.some((b) => b.equals(fakePdf('Ideas'))));
    for (const f of await filesOnly(dest)) assert.match(f, /^([0-9a-f]{40}|\.remarkable-sync(\.backup)?)\.arem$/);
  });

  test('a manifest that does not decrypt is an error, not an empty folder', async () => {
    await syncAll({ client, store: store('hidden') });
    const wrong = new EncryptedStore(dest, { folderKey: crypto.randomBytes(32), names: 'hidden', tempDir });
    await assert.rejects(wrong.loadManifest(), { name: 'VaultError' });
    await assert.rejects(exportDocuments({ client, store: wrong, docs: [{ id: 'id-0001', name: 'x', folders: [] }] }), { name: 'VaultError' });
    assert.equal((await store('hidden').loadManifest()).docs['id-0001'].name, 'Secret plan', 'untouched');
  });

  test('the backup manifest is used when the manifest is damaged', async () => {
    const enc = store('visible');
    await syncAll({ client, store: enc });
    await syncAll({ client, store: enc }); // makes a backup
    await fsp.writeFile(path.join(dest, SEALED_MANIFEST), 'garbage');
    assert.equal(Object.keys((await enc.loadManifest()).docs).length, 2);
  });

  test('fetchPdf() can save the reader copy encrypted', async () => {
    const file = path.join(dest, 'previews', 'note.pdf.arem');
    await fetchPdf({ client, id: 'id-0001', filePath: file, seal: { fileKey: folderKey, tempDir } });
    assert.deepEqual(vault.open(folderKey, await fsp.readFile(file)), fakePdf('Secret plan'));
    assert.deepEqual(await filesOnly(tempDir), []);
  });

  for (const names of ['hidden', 'visible']) {
    test(`convertFolder(): unencrypted -> ${names} -> unencrypted gives back the same files`, async () => {
      const plain = new PlainStore(dest);
      await syncAll({ client, destDir: dest, keepVersions: true });
      doc('id-0001').ModifiedClient = '2026-02-01T00:00:00Z';
      doc('id-0001').body = fakePdf('Secret plan', 2);
      await syncAll({ client, destDir: dest, keepVersions: true });
      await fsp.writeFile(path.join(dest, 'mine.txt'), 'not ours'); // the user's own file
      const before = await filesOnly(dest);
      const contents = Object.fromEntries(await Promise.all(before.map(async (f) => [f, await fsp.readFile(path.join(dest, f))])));
      assert.equal(before.filter((f) => f.startsWith('_versions/')).length, 1);

      const enc = store(names);
      const progress = [];
      const encrypted = await convertFolder({ from: plain, to: enc, onProgress: (p) => progress.push(p) });
      assert.deepEqual(encrypted, { total: 3, converted: 3, failed: [] });
      assert.equal(progress.length, 3);
      const after = await filesOnly(dest);
      assert.ok(!after.some((f) => f.endsWith('.pdf') || f === MANIFEST_NAME), `no unencrypted notes left: ${after}`);
      assert.ok(after.includes('mine.txt'), "the user's own files are left alone");
      if (names === 'hidden') assert.ok(!after.some((f) => f.includes('/')), 'no folders left');
      assert.equal((await localLibrary(enc)).docs.length, 2);

      // Running it again (as after an interruption) is harmless.
      assert.deepEqual(await convertFolder({ from: plain, to: enc }), { total: 3, converted: 0, failed: [] });

      const decrypted = await convertFolder({ from: enc, to: plain });
      assert.deepEqual(decrypted, { total: 3, converted: 3, failed: [] });
      assert.deepEqual(await filesOnly(dest), before);
      for (const f of before) if (f !== MANIFEST_NAME) assert.deepEqual(await fsp.readFile(path.join(dest, f)), contents[f], f);
      const manifest = JSON.parse(await fsp.readFile(path.join(dest, MANIFEST_NAME), 'utf8'));
      assert.equal(manifest.versions, undefined);
      assert.equal((await syncAll({ client, destDir: dest })).unchanged, 2, 'downloads carry on where they were');
    });
  }

  for (const names of ['hidden', 'visible']) {
    test(`a backups folder outside the save-to folder is encrypted, moved and decrypted along (${names} names)`, async () => {
      const [one, two] = ['one', 'two'].map((d) => path.join(path.dirname(dest), d));
      for (const dir of [one, two]) await fsp.mkdir(dir);
      await fsp.writeFile(path.join(one, 'mine.rmdoc'), 'not ours');
      const plain = (backupsFolder) => new PlainStore(dest, { backupsFolder });
      const enc = (backupsFolder) => new EncryptedStore(dest, { folderKey, names, tempDir, backupsFolder });
      const options = { client, rmdoc: true, keepVersions: true };
      await syncAll({ ...options, store: plain(one) });
      Object.assign(doc('id-0001'), { ModifiedClient: '2026-02-01T00:00:00Z', rmdoc: fakeRmdoc('Secret plan', 2) });
      await syncAll({ ...options, store: plain(one) });
      const before = await filesOnly(one);
      assert.equal(before.length, 4); // two backups, an older version, and mine.rmdoc

      await fsp.rename(one, `${one}-unplugged`);
      await assert.rejects(convertFolder({ from: plain(one), to: enc(one) }), /isn’t there/);
      assert.ok(await plain(one).hasManifest(), 'nothing was touched');
      await fsp.rename(`${one}-unplugged`, one);

      const sealed = async (dir) => {
        for (const f of await filesOnly(dir)) {
          if (f === 'mine.rmdoc') continue;
          assert.ok(vault.isSealed(await fsp.readFile(path.join(dir, f))), `${f} is encrypted`);
          if (names === 'hidden') assert.match(f, /^[0-9a-f]{40}\.arem$/);
        }
      };
      assert.deepEqual((await convertFolder({ from: plain(one), to: enc(one) })).failed, []);
      await sealed(one);
      assert.equal((await filesOnly(one)).length, 4);

      assert.deepEqual(await moveBackups({ from: enc(one), to: enc(two) }), { total: 3, moved: 3, failed: [] });
      assert.deepEqual(await filesOnly(one), ['mine.rmdoc']);
      await sealed(two);
      tablet.requests.length = 0;
      await syncAll({ ...options, store: enc(two) });
      assert.deepEqual(tablet.requests.filter((r) => r.startsWith('/download/')), []);
      doc('id-0002').ModifiedClient = '2026-02-02T00:00:00Z';
      doc('id-0002').rmdoc = fakeRmdoc('Ideas', 2);
      await syncAll({ ...options, store: enc(two) }); // a new one lands encrypted too
      await sealed(two);

      assert.deepEqual((await convertFolder({ from: enc(two), to: plain(two) })).failed, []);
      const files = await filesOnly(two);
      assert.equal(files.length, 4);
      assert.ok(!files.some((f) => f.endsWith('.arem')), files.join(', '));
      assert.deepEqual(await fsp.readFile(path.join(two, 'Work', 'Ideas.rmdoc')), fakeRmdoc('Ideas', 2));
      assert.equal(await fsp.readFile(path.join(one, 'mine.rmdoc'), 'utf8'), 'not ours');
    });
  }

  test('convertFolder() leaves the old manifest when a file fails, so it can be finished later', async () => {
    const plain = new PlainStore(dest);
    await syncAll({ client, destDir: dest });
    const enc = store('visible');
    const blocker = path.join(dest, 'Work', 'Ideas.pdf.arem');
    await fsp.mkdir(path.join(blocker, `.Ideas.pdf.arem${TEMP_SUFFIX}`), { recursive: true }); // a folder where the file must go
    const first = await convertFolder({ from: plain, to: enc });
    assert.equal(first.failed.length, 1);
    assert.ok(await plain.hasManifest(), 'not finished: the unencrypted manifest stays');
    await fsp.rm(blocker, { recursive: true });
    const second = await convertFolder({ from: plain, to: enc });
    assert.deepEqual(second, { total: 2, converted: 1, failed: [] });
    assert.ok(!(await plain.hasManifest()));
    assert.deepEqual(await enc.readFile('Work/Ideas.pdf'), fakePdf('Ideas'));
  });
});

describe('app lock passcode', () => {
  const { hashPasscode, verifyPasscode, Throttle } = require('../src/applock');

  test('only a hash is stored, and only the right passcode matches', async () => {
    await assert.rejects(hashPasscode('123'), /at least 4/);
    const record = await hashPasscode('2468');
    assert.ok(!JSON.stringify(record).includes('2468'));
    assert.equal(await verifyPasscode('2468', record), true);
    assert.equal(await verifyPasscode('2469', record), false);
    assert.equal(await verifyPasscode('', record), false);
    assert.equal(await verifyPasscode('2468', { ...record, N: 2 ** 30 }), false, 'absurd settings are refused');
  });

  test('throttle: free tries, then waits that double, reset by a right one', () => {
    let now = 0;
    const t = new Throttle({ free: 2, baseMs: 1000, maxMs: 3000, now: () => now });
    t.failed();
    assert.equal(t.wait(), 0);
    t.failed();
    assert.equal(t.wait(), 1000);
    now = 1000;
    t.failed();
    assert.equal(t.wait(), 2000);
    t.failed();
    assert.equal(t.wait(), 3000, 'capped');
    t.succeeded();
    assert.equal(t.wait(), 0);
  });
});

describe('config: sync, lock and remembered keys', () => {
  const { Config } = require('../src/config');

  test('defaults, persistence, and bad values refused', async () => {
    const dir = await tmpDir();
    const config = await new Config(dir).load();
    assert.equal(config.autoSync, false);
    assert.equal(config.autoSyncMinutes, 5);
    assert.equal(config.backupsFolder, null);
    await config.setBackupsFolder('_backups');
    assert.equal((await new Config(dir).load()).backupsFolder, '_backups');
    await config.setBackupsFolder(null);
    assert.equal((await new Config(dir).load()).backupsFolder, null);
    assert.deepEqual(config.lock, { passcode: null, touchId: false, idleMinutes: 5, onSleep: true });
    await config.setFlag('autoSync', true);
    await config.setAutoSyncMinutes(15);
    await assert.rejects(config.setAutoSyncMinutes(7));
    await config.setLock({ touchId: true }); // no passcode: Touch ID can't be on
    assert.equal(config.lock.touchId, false);
    const passcode = { salt: 'c2FsdA==', hash: 'aGFzaA==', N: 32768 };
    await config.setLock({ passcode, touchId: true, idleMinutes: 0, onSleep: false });
    await config.setRememberedKey('vault-1', 'sealed');

    const again = await new Config(dir).load();
    assert.equal(again.autoSync, true);
    assert.equal(again.autoSyncMinutes, 15);
    assert.deepEqual(again.lock, { passcode, touchId: true, idleMinutes: 0, onSleep: false });
    assert.equal(again.rememberedKey('vault-1'), 'sealed');
    await again.setRememberedKey('vault-1', null);
    assert.equal(again.rememberedKey('vault-1'), null);
    await again.setLock({ passcode: null });
    assert.deepEqual(again.lock, { passcode: null, touchId: false, idleMinutes: 0, onSleep: false });
  });
});

describe('TextIndex, encrypted', () => {
  const { TextIndex } = require('../src/textindex');

  test('entries are stored encrypted and still found', async () => {
    const dir = await tmpDir();
    const key = crypto.randomBytes(32);
    const codec = { suffix: '.arem', encode: (b) => vault.seal(key, b), decode: (b) => vault.open(key, b) };
    const index = new TextIndex(dir, codec);
    await index.save({ id: 'a', modified: 'm1' }, 'The quarterly budget review');
    const [file] = await fsp.readdir(dir);
    assert.match(file, /\.arem$/);
    assert.ok(!(await fsp.readFile(path.join(dir, file))).includes(Buffer.from('budget')));
    assert.ok(await index.has({ id: 'a', modified: 'm1' }));
    assert.deepEqual(Object.keys(await new TextIndex(dir, codec).search('budget')), ['a']);
    assert.deepEqual(await new TextIndex(dir).search('budget'), {}, 'not readable as plain entries');
  });
});
