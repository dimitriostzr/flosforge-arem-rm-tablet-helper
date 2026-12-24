'use strict';

// Tags put on notebooks and pages on the tablet. The USB web interface doesn't list them, but a
// notebook's .rmdoc has them, so they're read from the .rmdoc backups saved on this computer.
//
// An .rmdoc is a zip; its "<id>.content" (JSON) has
//   tags: [{ name }]              on the whole notebook
//   pageTags: [{ name, pageId }]  on one page
//   cPages.pages: [{ id, deleted? }], or pages: [id] in older ones: the order of the pages
// Tags are read-only here: nothing over USB can change them on the tablet.

const fsp = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');

const MAX_CONTENT = 20_000_000; // bytes, unpacked: far over any real .content
const MAX_RMDOC = 500_000_000; // bytes: larger backups are left out rather than read into memory
const MAX_NAME = 200;
const READ_AT_ONCE = 3;

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_ENTRY = 0x04034b50;

/** The content of the first file in the zip `bytes` whose name passes `wanted`; null if there's none. */
function readZipFile(bytes, wanted) {
  // The end record is last, before a comment of up to 64 KB.
  let end = bytes.length - 22;
  const lowest = Math.max(0, end - 0xffff);
  while (end >= lowest && bytes.readUInt32LE(end) !== END_OF_DIRECTORY) end--;
  if (end < lowest) throw new Error('Not a zip');
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    if (bytes.readUInt32LE(at) !== DIRECTORY_ENTRY) throw new Error('Damaged zip');
    const method = bytes.readUInt16LE(at + 10);
    const packed = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLength);
    if (wanted(name)) {
      if (bytes.readUInt32LE(local) !== LOCAL_ENTRY) throw new Error('Damaged zip');
      const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
      if (start + packed > bytes.length) throw new Error('Damaged zip');
      const data = bytes.subarray(start, start + packed);
      if (method === 0) return data;
      if (method === 8) return zlib.inflateRawSync(data, { maxOutputLength: MAX_CONTENT });
      throw new Error(`Unknown zip method ${method}`);
    }
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  return null;
}

const nameOf = (tag) => (typeof tag?.name === 'string' ? tag.name.normalize('NFC').trim().slice(0, MAX_NAME) : '');
const listOf = (value) => (Array.isArray(value) ? value : []);

/** The tags in a notebook's .content: { tags: [name], pages: [[page number, [name]]] }. */
function tagsInContent(content) {
  const tags = [...new Set(listOf(content?.tags).map(nameOf).filter(Boolean))];
  const ids = Array.isArray(content?.cPages?.pages)
    ? content.cPages.pages.filter((p) => !p?.deleted?.value).map((p) => p?.id)
    : listOf(content?.pages);
  const pageNumber = new Map(ids.map((id, i) => [id, i + 1]));
  const pages = new Map();
  for (const tag of listOf(content?.pageTags)) {
    const page = pageNumber.get(tag?.pageId);
    const name = nameOf(tag);
    if (page === undefined || !name) continue; // the page was deleted
    pages.set(page, (pages.get(page) ?? new Set()).add(name));
  }
  return { tags, pages: [...pages].sort((a, b) => a[0] - b[0]).map(([page, names]) => [page, [...names]]) };
}

/** The tags in an .rmdoc file. Throws if it can't be read as one. */
function readTags(rmdoc) {
  const content = readZipFile(rmdoc, (name) => /^[^/]+\.content$/.test(name));
  if (!content) throw new Error('No .content in the .rmdoc');
  return tagsInContent(JSON.parse(content.toString('utf8')));
}

const PLAIN = { suffix: '.json', encode: (bytes) => bytes, decode: (bytes) => bytes }; // as in textindex.js

/**
 * The tags in all saved .rmdoc backups. What was read is kept in one file in `dir` (encrypted
 * with the notes folder, like the other caches), so only new and changed backups are opened.
 */
class TagIndex {
  constructor(dir, codec = PLAIN) {
    this.dir = dir;
    this.codec = codec;
    this.known = null; // id -> { version, tags, pages }, loaded on first use
    this.queue = Promise.resolve();
  }

  setCodec(codec) {
    this.codec = codec ?? PLAIN;
    this.known = null;
  }

  get #file() {
    return path.join(this.dir, `tags${this.codec.suffix}`);
  }

  async #load() {
    if (this.known) return this.known;
    const data = await fsp
      .readFile(this.#file)
      .then((bytes) => JSON.parse(this.codec.decode(bytes).toString('utf8')))
      .catch(() => null);
    const valid = ([, note]) => typeof note?.version === 'string' && Array.isArray(note.tags) && Array.isArray(note.pages);
    return new Map(Object.entries(data?.notes ?? {}).filter(valid));
  }

  async #save(known) {
    await fsp.mkdir(this.dir, { recursive: true });
    const tmp = `${this.#file}.tmp`;
    await fsp.writeFile(tmp, this.codec.encode(Buffer.from(JSON.stringify({ notes: Object.fromEntries(known) }))));
    await fsp.rename(tmp, this.#file);
  }

  /**
   * The tags of the notes saved in `store`: { backups: how many notes have a backup,
   * notes: { [id]: { modified, tags, pages } } }, only notes with tags. `modified` is the
   * version of the note the tags are from. One call at a time.
   */
  list(store) {
    const run = this.queue.then(() => this.#list(store));
    this.queue = run.catch(() => {});
    return run;
  }

  async #list(store) {
    const { codec } = this;
    const before = await this.#load();
    const { docs } = await store.loadManifest();
    const saved = Object.entries(docs).filter(([, entry]) => typeof entry?.rmdoc?.file === 'string');
    const known = new Map();
    let changed = false;
    const waiting = [...saved];
    const work = async () => {
      for (let next = waiting.shift(); next; next = waiting.shift()) {
        const [id, { rmdoc }] = next;
        const version = String(rmdoc.sha256 ?? `${rmdoc.size}@${rmdoc.modified}`);
        const earlier = before.get(id);
        if (earlier?.version === version) {
          known.set(id, earlier);
          continue;
        }
        if (rmdoc.size > MAX_RMDOC || !store.reachable(rmdoc.file)) continue;
        // Not there now (an unplugged drive): asked again next time.
        const bytes = await store.readFile(rmdoc.file).catch(() => null);
        if (!bytes) continue;
        let found = { tags: [], pages: [] };
        try {
          found = readTags(bytes);
        } catch (err) {
          console.warn(`No tags read from a backup: ${err.message}`); // remembered: the file won't change
        }
        known.set(id, { version, ...found });
        changed = true;
      }
    };
    await Promise.all(Array.from({ length: READ_AT_ONCE }, work));
    // The folder was locked, or changed to an encrypted one, meanwhile: this isn't for its cache.
    if (this.codec === codec) {
      this.known = known;
      if (changed || known.size !== before.size) await this.#save(known).catch((err) => console.warn(`Tags not cached: ${err.message}`));
    }
    const notes = {};
    for (const [id, { rmdoc }] of saved) {
      const note = known.get(id);
      if (note?.tags.length || note?.pages.length) notes[id] = { modified: rmdoc.modified ?? null, tags: note.tags, pages: note.pages };
    }
    return { backups: saved.length, notes };
  }
}

module.exports = { TagIndex, readTags, tagsInContent };
