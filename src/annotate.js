'use strict';

// Writes the reader's annotations into a PDF with pdf-lib. Ink, highlights, shapes and text
// boxes become part of the page content (flattened), so every PDF app shows them, the tablet
// included. Comments become PDF Text annotations ("sticky notes") with an icon of their own,
// which PDF apps show and open; the tablet may only show the icon, or nothing.
//
// Coordinates arrive in PDF user space (the renderer converts with pdf.js), so rotated and
// cropped pages need nothing special here, except text, which is turned to stay upright.

const MAX_PAGES = 10000;
const MAX_ITEMS = 20000; // per page
const MAX_POINTS = 100000; // per path
const MAX_TEXT = 20000; // characters per text box or comment
const MAX_PNG = 20_000_000;

const finite = (n, lo = -1e6, hi = 1e6) => typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi;
const point = (p) => Array.isArray(p) && p.length === 2 && finite(p[0]) && finite(p[1]);
const colour = (c) => Array.isArray(c) && c.length === 3 && c.every((v) => finite(v, 0, 1));
const text = (s) => typeof s === 'string' && s.length <= MAX_TEXT;

/**
 * Checks what the page sent. pages: [{ n, paths, texts, notes }] where
 *   paths: [{ points: [[x, y]...], closed, smooth, color: [r, g, b] (0–1), width, opacity, highlight }]
 *   texts: [{ lines: [{ text, x, y }] (baselines), size, color, rotate, rect: [x, y, w, h], png?: Uint8Array }]
 *   notes: [{ x, y, text, color }] (the icon's top-left corner)
 * Returns a clean copy, or throws.
 */
function parseAnnotations(pages) {
  if (!Array.isArray(pages) || pages.length > MAX_PAGES) throw new Error('Bad annotations');
  return pages.map((page) => {
    if (!Number.isInteger(page?.n) || page.n < 1 || page.n > MAX_PAGES) throw new Error('Bad page');
    const list = (items, check) => {
      if (items === undefined) return [];
      if (!Array.isArray(items) || items.length > MAX_ITEMS || !items.every(check)) throw new Error(`Bad annotation on page ${page.n}`);
      return items;
    };
    return {
      n: page.n,
      paths: list(
        page.paths,
        (p) =>
          Array.isArray(p?.points) &&
          p.points.length >= 1 &&
          p.points.length <= MAX_POINTS &&
          p.points.every(point) &&
          colour(p.color) &&
          finite(p.width, 0.05, 500) &&
          finite(p.opacity ?? 1, 0, 1)
      ).map((p) => ({ points: p.points, closed: p.closed === true, smooth: p.smooth === true, color: p.color, width: p.width, opacity: p.opacity ?? 1, highlight: p.highlight === true })),
      texts: list(
        page.texts,
        (t) =>
          Array.isArray(t?.lines) &&
          t.lines.length <= 2000 &&
          t.lines.every((l) => text(l?.text) && finite(l.x) && finite(l.y)) &&
          finite(t.size, 1, 400) &&
          colour(t.color) &&
          [0, 90, 180, 270].includes(t.rotate ?? 0) &&
          Array.isArray(t.rect) &&
          t.rect.length === 4 &&
          t.rect.every((v) => finite(v)) &&
          (t.png === undefined || (t.png instanceof Uint8Array && t.png.length <= MAX_PNG))
      ),
      notes: list(page.notes, (c) => finite(c?.x) && finite(c.y) && text(c.text) && c.text.trim() !== '' && colour(c.color)),
    };
  });
}

/** An SVG path through the points, y flipped (pdf-lib draws SVG paths y-down). Smooth: through the midpoints. */
function svgPath(points, { closed, smooth }) {
  const f = (n) => Number(n.toFixed(2));
  const at = ([x, y]) => `${f(x)} ${f(-y)}`;
  if (points.length === 1) {
    // A dot: a tiny segment, which the round cap turns into a disc.
    const [x, y] = points[0];
    return `M ${at([x, y])} L ${at([x + 0.01, y])}`;
  }
  if (!smooth || points.length < 3) return `M ${points.map(at).join(' L ')}${closed ? ' Z' : ''}`;
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  let d = `M ${at(points[0])} L ${at(mid(points[0], points[1]))}`;
  for (let i = 1; i < points.length - 1; i++) d += ` Q ${at(points[i])} ${at(mid(points[i], points[i + 1]))}`;
  return `${d} L ${at(points[points.length - 1])}${closed ? ' Z' : ''}`;
}

const NOTE_SIZE = 20; // pt: the comment icon

/** The comment icon: a note with a folded corner and three lines, in the comment's colour. */
function noteAppearance(lib, doc, color) {
  const { pushGraphicsState, popGraphicsState, setFillingRgbColor, setStrokingRgbColor, setLineWidth, moveTo, lineTo, closePath, fillAndStroke, stroke } = lib;
  const s = NOTE_SIZE;
  const ops = [
    pushGraphicsState(),
    setFillingRgbColor(...color),
    setStrokingRgbColor(0.25, 0.22, 0.1),
    setLineWidth(0.8),
    moveTo(1, 1),
    lineTo(s - 1, 1),
    lineTo(s - 1, s - 6),
    lineTo(s - 6, s - 1),
    lineTo(1, s - 1),
    closePath(),
    fillAndStroke(),
    moveTo(4.5, 13),
    lineTo(13, 13),
    moveTo(4.5, 9.5),
    lineTo(15.5, 9.5),
    moveTo(4.5, 6),
    lineTo(15.5, 6),
    stroke(),
    popGraphicsState(),
  ];
  const stream = doc.context.formXObject(ops, { BBox: [0, 0, s, s], Matrix: [1, 0, 0, 1, 0, 0] });
  return doc.context.register(stream);
}

/**
 * Returns the PDF (bytes) with `pages` (from parseAnnotations) written in. `title` names it.
 * Text boxes use Helvetica when it has every character, else the picture the page sent.
 */
async function annotatePdf(bytes, pages, { title } = {}) {
  let lib;
  try {
    lib = require('pdf-lib');
  } catch {
    throw new Error('Annotating PDFs needs pdf-lib: run npm install');
  }
  const { PDFDocument, StandardFonts, rgb, degrees, LineCapStyle, LineJoinStyle, BlendMode, pushGraphicsState, popGraphicsState, setLineJoin, PDFName, PDFHexString, PDFString } = lib;
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const docPages = doc.getPages();
  let font = null;

  for (const page of pages) {
    const target = docPages[page.n - 1];
    if (!target) throw new Error(`The PDF has no page ${page.n}`);

    // Highlights first, under the ink, as on screen.
    const paths = [...page.paths.filter((p) => p.highlight), ...page.paths.filter((p) => !p.highlight)];
    for (const p of paths) {
      target.pushOperators(pushGraphicsState(), setLineJoin(LineJoinStyle.Round));
      target.drawSvgPath(svgPath(p.points, p), {
        x: 0,
        y: 0,
        borderColor: rgb(...p.color),
        borderWidth: p.width,
        borderOpacity: p.opacity,
        borderLineCap: LineCapStyle.Round,
        ...(p.highlight ? { blendMode: BlendMode.Multiply } : {}),
      });
      target.pushOperators(popGraphicsState());
    }

    for (const t of page.texts) {
      if (!t.lines.some((l) => l.text.trim())) continue;
      font ??= await doc.embedFont(StandardFonts.Helvetica);
      let encodable = true;
      try {
        for (const line of t.lines) font.encodeText(line.text);
      } catch {
        encodable = false; // characters Helvetica (WinAnsi) doesn't have: Greek, Cyrillic, CJK, emoji…
      }
      if (encodable) {
        for (const line of t.lines) {
          if (line.text) target.drawText(line.text, { x: line.x, y: line.y, size: t.size, font, color: rgb(...t.color), rotate: degrees(t.rotate ?? 0) });
        }
      } else if (t.png) {
        const image = await doc.embedPng(t.png);
        const [x, y, width, height] = t.rect;
        target.drawImage(image, { x, y, width, height });
      } else {
        throw new Error('A text box has characters the PDF font lacks');
      }
    }

    for (const c of page.notes) {
      const s = NOTE_SIZE;
      const annot = doc.context.obj({
        Type: 'Annot',
        Subtype: 'Text',
        Rect: [c.x, c.y - s, c.x + s, c.y],
        Contents: PDFHexString.fromText(c.text),
        T: PDFHexString.fromText('FlosForge ArEm Buddy'),
        M: PDFString.fromDate(new Date()),
        Name: 'Comment',
        C: c.color,
        F: 4 + 8 + 16, // print, no zoom, no rotate
        Open: false,
      });
      annot.set(PDFName.of('AP'), doc.context.obj({ N: noteAppearance(lib, doc, c.color) }));
      target.node.addAnnot(doc.context.register(annot));
    }
  }

  if (title) doc.setTitle(title);
  doc.setModificationDate(new Date());
  doc.setProducer('FlosForge ArEm Buddy');
  return doc.save();
}

module.exports = { parseAnnotations, annotatePdf, svgPath, NOTE_SIZE };
