'use strict';

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');

const { TagIndex, readTags, tagsInContent } = require('../src/tags');
const { PlainStore } = require('../src/store');
const vault = require('../src/vault');
const { RemarkableClient } = require('../src/remarkable');
const { syncAll } = require('../src/sync');
const { createMockTablet, fakeRmdoc, rmdocWith } = require('./mock-tablet');
const { tmpDir } = require('./tmp');

const tag = (name, pageId) => ({ name, timestamp: 1, ...(pageId ? { pageId } : {}) });
const CONTENT = {
  tags: [tag('Work')],
  pageTags: [tag('Maths', 'c'), tag('Idea', 'a'), tag('To do', 'c'), tag('Lost', 'gone')],
  cPages: { pages: [{ id: 'a' }, { id: 'gone', deleted: { value: 1 } }, { id: 'b' }, { id: 'c', deleted: { value: 0 } }] },
};

describe('Tags in an .rmdoc', () => {
  test('notebook tags, and page tags by page number, without deleted pages', () => {
    assert.deepEqual(readTags(rmdocWith(CONTENT)), { tags: ['Work'], pages: [[1, ['Idea']], [3, ['Maths', 'To do']]] });
  });

  test('older notebooks list their pages differently', () => {
    const content = { pages: ['a', 'b'], pageTags: [tag('Idea', 'b')] };
    assert.deepEqual(tagsInContent(content), { tags: [], pages: [[2, ['Idea']]] });
  });

  test('no tags, or odd ones', () => {
    for (const content of [{}, null, { tags: null, pageTags: 'x' }, { tags: [null, {}, { name: 4 }, { name: '  ' }] }]) {
      assert.deepEqual(tagsInContent(content), { tags: [], pages: [] });
    }
    assert.deepEqual(tagsInContent({ tags: [tag('a'), tag('a')] }).tags, ['a']);
  });

  test('a file that is not a readable .rmdoc throws instead of returning something', () => {
    const good = rmdocWith(CONTENT);
    for (const bad of [Buffer.alloc(0), Buffer.from('PK'), fakeRmdoc('x'), good.subarray(0, good.length - 30), good.subarray(20)]) {
      assert.throws(() => readTags(bad));
    }
  });
});

describe('The tags of the saved notes', () => {
  let tablet, dest, cache, client;
  const docs = () => [
    { ID: 'id-0001', VissibleName: 'Tagged', ModifiedClient: '2026-01-01T00:00:00Z', rmdoc: rmdocWith(CONTENT) },
    { ID: 'id-0002', VissibleName: 'Plain', ModifiedClient: '2026-01-01T00:00:00Z', rmdoc: rmdocWith({ pages: ['a'] }) },
    { ID: 'id-0003', VissibleName: 'Damaged', ModifiedClient: '2026-01-01T00:00:00Z', rmdoc: fakeRmdoc('Damaged') },
  ];
  const EXPECTED = { modified: '2026-01-01T00:00:00Z', tags: ['Work'], pages: [[1, ['Idea']], [3, ['Maths', 'To do']]] };

  beforeEach(async () => {
    dest = tmpDir();
    cache = path.join(dest, '.cache');
    tablet = createMockTablet({ docs: docs() });
    client = new RemarkableClient({ baseUrl: await tablet.start() });
  });
  afterEach(async () => {
    if (tablet.server.listening) await tablet.stop();
  });

  /** A store that counts the backups opened. */
  const counting = () => {
    const store = new PlainStore(dest);
    const read = store.readFile.bind(store);
    store.opened = 0;
    store.readFile = (file) => (store.opened++, read(file));
    return store;
  };

  test('come from the backups, which are only opened when they are new', async () => {
    await syncAll({ client, destDir: dest, rmdoc: true });
    const first = counting();
    assert.deepEqual(await new TagIndex(cache).list(first), { backups: 3, notes: { 'id-0001': EXPECTED } });
    assert.equal(first.opened, 3);
    const again = counting();
    const tags = new TagIndex(cache); // as after a restart
    assert.deepEqual((await tags.list(again)).notes, { 'id-0001': EXPECTED });
    assert.equal(again.opened, 0, 'the damaged one is remembered too');

    // Tagging a note on the tablet changes it, so the next download brings its new tags.
    Object.assign(tablet.docs.find((d) => d.ID === 'id-0002'), {
      ModifiedClient: '2026-02-01T00:00:00Z',
      rmdoc: rmdocWith({ pages: ['a'], tags: [tag('New')] }),
    });
    await syncAll({ client, destDir: dest, rmdoc: true });
    assert.deepEqual((await tags.list(again)).notes['id-0002'], { modified: '2026-02-01T00:00:00Z', tags: ['New'], pages: [] });
    assert.equal(again.opened, 1);
  });

  test('without backups there are none, and nothing goes wrong', async () => {
    await syncAll({ client, destDir: dest });
    assert.deepEqual(await new TagIndex(cache).list(new PlainStore(dest)), { backups: 0, notes: {} });
    assert.deepEqual(await new TagIndex(cache).list(new PlainStore(path.join(dest, 'nothing'))), { backups: 0, notes: {} });
  });

  test('a backup that is missing now is asked for again later', async () => {
    await syncAll({ client, destDir: dest, rmdoc: true });
    const file = path.join(dest, 'Tagged.rmdoc');
    await fsp.rename(file, `${file}.away`);
    const tags = new TagIndex(cache);
    assert.deepEqual((await tags.list(new PlainStore(dest))).notes, {});
    await fsp.rename(`${file}.away`, file);
    assert.deepEqual((await tags.list(new PlainStore(dest))).notes, { 'id-0001': EXPECTED });
  });

  test('with encrypted notes, the tags are kept encrypted as well', async () => {
    await syncAll({ client, destDir: dest, rmdoc: true });
    const key = crypto.randomBytes(32);
    const codec = { suffix: vault.SUFFIX, encode: (b) => vault.seal(key, b), decode: (b) => vault.open(key, b) };
    const tags = new TagIndex(cache);
    tags.setCodec(codec);
    await tags.list(new PlainStore(dest));
    const files = await fsp.readdir(cache);
    assert.deepEqual(files, [`tags${vault.SUFFIX}`]);
    assert.ok(!(await fsp.readFile(path.join(cache, files[0]))).includes('Maths'));
    const store = counting();
    assert.deepEqual((await new TagIndex(cache, codec).list(store)).notes, { 'id-0001': EXPECTED });
    assert.equal(store.opened, 0);
  });
});
