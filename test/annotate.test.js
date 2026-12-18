'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { PDFDocument, PDFName, PDFRawStream } = require('pdf-lib');
const { parseAnnotations, annotatePdf, svgPath } = require('../src/annotate');

async function blankPdf(pages = 2) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([400, 500]);
  return doc.save();
}

/** Page n's content, decompressed, as text. */
function pageContent(doc, n) {
  const contents = doc.getPage(n - 1).node.Contents();
  const refs = contents.asArray ? contents.asArray() : [contents];
  return refs
    .map((ref) => doc.context.lookup(ref))
    .map((stream) => {
      const bytes = stream instanceof PDFRawStream ? stream.contents : stream.getContents();
      try {
        return zlib.inflateSync(bytes).toString('latin1');
      } catch {
        return Buffer.from(bytes).toString('latin1');
      }
    })
    .join('\n');
}

// A 1×1 PNG.
const PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64'));

describe('parseAnnotations', () => {
  test('keeps what it knows, with defaults', () => {
    const [page] = parseAnnotations([{ n: 1, paths: [{ points: [[1, 2]], color: [0, 0, 0], width: 2, extra: 'dropped' }] }]);
    assert.deepEqual(page.paths[0], { points: [[1, 2]], closed: false, smooth: false, color: [0, 0, 0], width: 2, opacity: 1, highlight: false });
    assert.deepEqual(page.texts, []);
    assert.deepEqual(page.notes, []);
  });

  test('refuses bad input', () => {
    const bad = [
      null,
      [{ n: 0 }],
      [{ n: 1.5 }],
      [{ n: 1, paths: [{ points: [], color: [0, 0, 0], width: 1 }] }],
      [{ n: 1, paths: [{ points: [[0, NaN]], color: [0, 0, 0], width: 1 }] }],
      [{ n: 1, paths: [{ points: [[0, 0]], color: [0, 0, 2], width: 1 }] }],
      [{ n: 1, paths: [{ points: [[0, 0]], color: [0, 0, 0], width: 0 }] }],
      [{ n: 1, texts: [{ lines: [{ text: 'a', x: 0, y: 0 }], size: 12, color: [0, 0, 0], rotate: 45, rect: [0, 0, 1, 1] }] }],
      [{ n: 1, texts: [{ lines: [{ text: 'a', x: 0, y: 0 }], size: 12, color: [0, 0, 0], rect: [0, 0, 1, 1], png: 'not bytes' }] }],
      [{ n: 1, notes: [{ x: 0, y: 0, text: '   ', color: [1, 1, 0] }] }],
      [{ n: 1, notes: 'x' }],
    ];
    for (const pages of bad) assert.throws(() => parseAnnotations(pages), undefined, JSON.stringify(pages));
  });
});

describe('svgPath', () => {
  test('flips y, smooths through midpoints, closes shapes', () => {
    assert.equal(svgPath([[0, 10], [5, 20]], {}), 'M 0 -10 L 5 -20');
    assert.equal(svgPath([[0, 0], [10, 0], [10, 10]], { closed: true }), 'M 0 0 L 10 0 L 10 -10 Z');
    assert.match(svgPath([[0, 0], [10, 0], [10, 10]], { smooth: true }), /^M 0 0 L 5 0 Q 10 0 10 -5 L 10 -10$/);
    assert.match(svgPath([[3, 4]], {}), /^M 3 -4 L 3\.01 -4$/); // a dot
  });
});

describe('annotatePdf', () => {
  test('draws ink and text into the page, and comments as Text annotations', async () => {
    const pages = parseAnnotations([
      {
        n: 1,
        paths: [
          { points: [[10, 10], [50, 60], [90, 20]], smooth: true, color: [0, 0, 1], width: 2 },
          { points: [[10, 100], [200, 100]], color: [1, 0.9, 0.2], width: 14, opacity: 0.5, highlight: true },
        ],
        texts: [{ lines: [{ text: 'Hello', x: 20, y: 300 }, { text: 'there', x: 20, y: 286 }], size: 12, color: [0.8, 0, 0], rect: [20, 280, 40, 30] }],
        notes: [{ x: 300, y: 450, text: 'Check the sources', color: [1, 0.85, 0.3] }],
      },
    ]);
    const out = await PDFDocument.load(await annotatePdf(await blankPdf(), pages, { title: 'Paper (annotated)' }));
    assert.equal(out.getPageCount(), 2);
    assert.equal(out.getTitle(), 'Paper (annotated)');
    const content = pageContent(out, 1);
    assert.match(content, /\(Hello\) Tj|<48656C6C6F> Tj/); // the text, in the page
    assert.match(content, / [cv]\n/); // the smooth stroke's curves
    assert.match(content, /\/GS-\d+ gs/); // the highlight's transparency
    const annots = out.getPage(0).node.Annots();
    assert.equal(annots.size(), 1);
    const comment = out.context.lookup(annots.get(0));
    assert.equal(comment.get(PDFName.of('Subtype')).toString(), '/Text');
    assert.equal(comment.get(PDFName.of('Contents')).decodeText(), 'Check the sources');
    assert.ok(comment.get(PDFName.of('AP')), 'has its own icon');
    assert.equal(out.getPage(1).node.Annots(), undefined, 'page 2 untouched');
  });

  test('text the built-in font lacks goes in as the picture, or fails without one', async () => {
    const text = { lines: [{ text: 'Γειά σου 👋', x: 20, y: 300 }], size: 12, color: [0, 0, 0], rect: [20, 290, 60, 14] };
    const out = await PDFDocument.load(await annotatePdf(await blankPdf(1), parseAnnotations([{ n: 1, texts: [{ ...text, png: PNG }] }])));
    assert.match(pageContent(out, 1), /\/Image-\d+ Do/);
    await assert.rejects(annotatePdf(await blankPdf(1), parseAnnotations([{ n: 1, texts: [text] }])), /font lacks/);
  });

  test('a page the PDF doesn’t have is an error', async () => {
    await assert.rejects(annotatePdf(await blankPdf(1), parseAnnotations([{ n: 3, paths: [{ points: [[0, 0]], color: [0, 0, 0], width: 1 }] }])), /no page 3/);
  });
});
