import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";
import fontkit from "@pdf-lib/fontkit";
import {
  PDFDocument,
  type PDFPage,
  type PDFImage,
  concatTransformationMatrix,
  popGraphicsState,
  pushGraphicsState,
  rgb,
} from "pdf-lib";
import QRCode from "qrcode";
import sharp from "sharp";
import {
  ARABIC_FALLBACK,
  FONTS,
  LOGOS,
  PAGE,
  fillTokens,
  fitBox,
  gradientLine,
  type Design,
  type DesignElement,
  type FieldKey,
  type FontFamily,
  type LogoId,
  type TextElement,
} from "./design";
import { readMediaFile, type MediaBytes } from "@/lib/media/read";

// The certificate PDF (ADR 0033). Every element is drawn as vector paths in its own frame (origin at
// its top-left, rotated clockwise about it), exactly as the Konva studio places it. Text is laid out
// with fontkit (OpenType shaping, Arabic joining and mark positioning) and drawn as glyph outlines,
// so Arabic and English print sharp at any size and identically to the browser's own shaping; the
// line breaking and baseline follow Konva's Text rules.

const ASSETS = path.join(process.cwd(), "public", "certificates");

/**
 * The background image: a media library file (ADR 0043), or the template's own stored background
 * (read by the caller into input.background).
 */
async function backgroundImage(
  design: Design,
  input: RenderInput
): Promise<MediaBytes | null> {
  const bg = design.background;
  if (bg.imageAsset) return readMediaFile(bg.imageAsset.url);
  if (bg.imageKey && input.background)
    return { bytes: input.background.bytes, type: input.background.type };
  return null;
}

type FontkitFont = {
  unitsPerEm: number;
  ascent: number;
  descent: number;
  hasGlyphForCodePoint(cp: number): boolean;
  /** fontkit also takes script, language and direction (the bundled typings omit them). */
  layout(
    text: string,
    features?: undefined,
    script?: undefined,
    language?: undefined,
    direction?: "ltr" | "rtl"
  ): {
    glyphs: { path: { commands: { command: string; args: number[] }[] } }[];
    positions: { xAdvance: number; xOffset: number; yOffset: number }[];
  };
};
const fontCache = new Map<string, Promise<FontkitFont>>();
function loadFont(family: FontFamily, bold: boolean): Promise<FontkitFont> {
  const file = FONTS[family].files[bold ? "bold" : "regular"];
  let font = fontCache.get(file);
  if (!font) {
    font = readFile(path.join(ASSETS, "fonts", file)).then(
      (bytes) => fontkit.create(bytes) as unknown as FontkitFont
    );
    fontCache.set(file, font);
  }
  return font;
}
const logoCache = new Map<LogoId, Promise<Buffer>>();
const logoBytes = (id: LogoId) => {
  let bytes = logoCache.get(id);
  if (!bytes) {
    bytes = readFile(path.join(ASSETS, "logos", LOGOS[id].file));
    logoCache.set(id, bytes);
  }
  return bytes;
};

const hex = (value: string) => {
  const n = Number.parseInt(value.slice(1), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
};
const f = (n: number) => (Math.round(n * 100) / 100).toString();

// ------------------------------------------------------------------------------------------------
// Bidirectional text: a simplified Unicode bidi pass that is enough for certificates. Arabic letters
// are right-to-left, Latin letters and digits left-to-right; spaces and punctuation take the
// direction of the letters around them, or the paragraph's.
// ------------------------------------------------------------------------------------------------
const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/;
const DIGIT = /[0-9٠-٩۰-۹]/;
const LETTER = /\p{L}/u;
type Dir = "ltr" | "rtl";
function classify(ch: string): Dir | "n" {
  if (ARABIC.test(ch) && !DIGIT.test(ch)) return "rtl";
  if (DIGIT.test(ch) || LETTER.test(ch)) return "ltr";
  return "n";
}
export function bidiRuns(
  text: string,
  base: Dir
): { text: string; dir: Dir }[] {
  const chars = Array.from(text);
  const types = chars.map(classify);
  const resolved: Dir[] = types.map((t, i) => {
    if (t !== "n") return t;
    let before: Dir | null = null;
    for (let j = i - 1; j >= 0; j--)
      if (types[j] !== "n") {
        before = types[j] as Dir;
        break;
      }
    let after: Dir | null = null;
    for (let j = i + 1; j < types.length; j++)
      if (types[j] !== "n") {
        after = types[j] as Dir;
        break;
      }
    return before && before === after ? before : base;
  });
  const runs: { text: string; dir: Dir }[] = [];
  for (const [i, ch] of chars.entries()) {
    const last = runs.at(-1);
    if (last && last.dir === resolved[i]) last.text += ch;
    else runs.push({ text: ch, dir: resolved[i] });
  }
  return base === "rtl" ? runs.reverse() : runs;
}

type Shaped = {
  width: number;
  draw: (pen: number, baseline: number, out: string[]) => void;
};

async function shapeRun(
  run: { text: string; dir: Dir },
  el: TextElement
): Promise<Shaped> {
  const primary = await loadFont(el.fontFamily, el.bold);
  const needsArabic = ARABIC.test(run.text);
  const font =
    needsArabic && !FONTS[el.fontFamily].arabic
      ? await loadFont(ARABIC_FALLBACK, el.bold)
      : primary;
  const scale = el.fontSize / font.unitsPerEm;
  // The run's resolved direction, not the script's: Arabic-Indic digits are Arabic script but read
  // left to right.
  const laid = font.layout(run.text, undefined, undefined, undefined, run.dir);
  const spacing = run.dir === "ltr" ? el.letterSpacing : 0;
  const advances = laid.positions.map((p) => p.xAdvance * scale);
  const width =
    advances.reduce((a, b) => a + b, 0) +
    spacing * Math.max(0, laid.glyphs.length - 1);
  return {
    width,
    draw(pen, baseline, out) {
      let x = pen;
      for (const [i, glyph] of laid.glyphs.entries()) {
        const p = laid.positions[i];
        const ox = x + p.xOffset * scale;
        const oy = p.yOffset * scale;
        for (const c of glyph.path.commands) {
          const a = c.args;
          const X = (k: number) => f(ox + a[k] * scale);
          const Y = (k: number) => f(baseline - (a[k] * scale + oy));
          if (c.command === "moveTo") out.push(`M${X(0)} ${Y(1)}`);
          else if (c.command === "lineTo") out.push(`L${X(0)} ${Y(1)}`);
          else if (c.command === "quadraticCurveTo")
            out.push(`Q${X(0)} ${Y(1)} ${X(2)} ${Y(3)}`);
          else if (c.command === "bezierCurveTo")
            out.push(`C${X(0)} ${Y(1)} ${X(2)} ${Y(3)} ${X(4)} ${Y(5)}`);
          else if (c.command === "closePath") out.push("Z");
        }
        x += advances[i] + (i < laid.glyphs.length - 1 ? spacing : 0);
      }
    },
  };
}

async function measure(text: string, el: TextElement) {
  let width = 0;
  for (const run of bidiRuns(text, el.direction))
    width += (await shapeRun(run, el)).width;
  return width;
}

/** Konva's word wrap: the longest prefix that fits, backed off to the last space or dash. */
export async function wrapLines(
  text: string,
  el: TextElement
): Promise<string[]> {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let rest = paragraph;
    if ((await measure(rest, el)) <= el.width) {
      lines.push(rest);
      continue;
    }
    while (rest.length > 0) {
      const graphemes = Array.from(rest);
      let low = 0;
      let high = graphemes.length;
      let match = "";
      while (low < high) {
        const mid = (low + high) >>> 1;
        const candidate = graphemes.slice(0, mid + 1).join("");
        if ((await measure(candidate, el)) <= el.width) {
          low = mid + 1;
          match = candidate;
        } else high = mid;
      }
      if (!match) {
        // Not even one character fits: place one anyway so the text always advances.
        match = graphemes[0];
        low = 1;
      } else if (low < graphemes.length) {
        const next = graphemes[low];
        const wrapAt =
          next === " " || next === "-"
            ? match.length
            : Math.max(match.lastIndexOf(" "), match.lastIndexOf("-")) + 1;
        if (wrapAt > 0) {
          match = match.slice(0, wrapAt);
          low = Array.from(match).length;
        }
      }
      lines.push(match.trimEnd());
      rest = graphemes.slice(low).join("").trimStart();
      if (rest && (await measure(rest, el)) <= el.width) {
        lines.push(rest);
        rest = "";
      }
    }
  }
  return lines;
}

/** The glyph outlines of one text element, in its frame (y down), plus its height. */
export async function textPath(
  el: TextElement,
  values: Partial<Record<FieldKey, string>>
) {
  const text = fillTokens(el.text, values);
  const primary = await loadFont(el.fontFamily, el.bold);
  const em = el.fontSize / primary.unitsPerEm;
  const ascent = primary.ascent * em;
  const descent = Math.abs(primary.descent) * em;
  const lineHeight = el.lineHeight * el.fontSize;
  // Konva's first baseline: half the font's ascent minus descent below the middle of the line.
  let baseline = (ascent - descent) / 2 + lineHeight / 2;
  const out: string[] = [];
  const lines = await wrapLines(text, el);
  for (const line of lines) {
    const shaped = await Promise.all(
      bidiRuns(line, el.direction).map((run) => shapeRun(run, el))
    );
    const width = shaped.reduce((a, s) => a + s.width, 0);
    let pen =
      el.align === "right"
        ? el.width - width
        : el.align === "center"
          ? (el.width - width) / 2
          : 0;
    const start = pen;
    for (const s of shaped) {
      s.draw(pen, baseline, out);
      pen += s.width;
    }
    if (el.underline && width > 0) {
      const y = baseline + el.fontSize * 0.12;
      const t = Math.max(0.5, el.fontSize / 16);
      out.push(
        `M${f(start)} ${f(y)}L${f(start + width)} ${f(y)}L${f(start + width)} ${f(y + t)}L${f(start)} ${f(y + t)}Z`
      );
    }
    baseline += lineHeight;
  }
  return { path: out.join(""), height: lines.length * lineHeight };
}

// ------------------------------------------------------------------------------------------------
// Shapes (SVG path data in the element's frame, y down; drawSvgPath flips it into the PDF)
// ------------------------------------------------------------------------------------------------
const K = 0.5522847498;
function rectPath(w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  if (rr <= 0) return `M0 0H${f(w)}V${f(h)}H0Z`;
  const k = rr * K;
  return [
    `M${f(rr)} 0H${f(w - rr)}C${f(w - rr + k)} 0 ${f(w)} ${f(rr - k)} ${f(w)} ${f(rr)}`,
    `V${f(h - rr)}C${f(w)} ${f(h - rr + k)} ${f(w - rr + k)} ${f(h)} ${f(w - rr)} ${f(h)}`,
    `H${f(rr)}C${f(rr - k)} ${f(h)} 0 ${f(h - rr + k)} 0 ${f(h - rr)}`,
    `V${f(rr)}C0 ${f(rr - k)} ${f(rr - k)} 0 ${f(rr)} 0Z`,
  ].join("");
}
function ellipsePath(w: number, h: number) {
  const rx = w / 2;
  const ry = h / 2;
  const kx = rx * K;
  const ky = ry * K;
  return `M0 ${f(ry)}C0 ${f(ry - ky)} ${f(rx - kx)} 0 ${f(rx)} 0C${f(rx + kx)} 0 ${f(w)} ${f(ry - ky)} ${f(w)} ${f(ry)}C${f(w)} ${f(ry + ky)} ${f(rx + kx)} ${f(h)} ${f(rx)} ${f(h)}C${f(rx - kx)} ${f(h)} 0 ${f(ry + ky)} 0 ${f(ry)}Z`;
}
function polygonPath(points: number[], w: number, h: number, closed: boolean) {
  const out: string[] = [];
  for (let i = 0; i < points.length; i += 2)
    out.push(`${i ? "L" : "M"}${f(points[i] * w)} ${f(points[i + 1] * h)}`);
  return out.join("") + (closed ? "Z" : "");
}
function qrPath(url: string, size: number, margin: number) {
  const qr = QRCode.create(url, { errorCorrectionLevel: "M" });
  const n = qr.modules.size;
  const cell = size / (n + margin * 2);
  const out: string[] = [];
  for (let row = 0; row < n; row++) {
    let start = -1;
    for (let col = 0; col <= n; col++) {
      const dark = col < n && qr.modules.get(row, col);
      if (dark && start < 0) start = col;
      if (!dark && start >= 0) {
        const x = (start + margin) * cell;
        const y = (row + margin) * cell;
        out.push(
          `M${f(x)} ${f(y)}H${f((col + margin) * cell)}V${f(y + cell)}H${f(x)}Z`
        );
        start = -1;
      }
    }
  }
  return out.join("");
}

/** Places an element's frame: origin at its top-left on the page, rotated clockwise about it. */
function frame(
  page: PDFPage,
  el: { x: number; y: number; rotation: number },
  height: number,
  draw: () => void
) {
  const r = (-el.rotation * Math.PI) / 180;
  page.pushOperators(
    pushGraphicsState(),
    concatTransformationMatrix(
      Math.cos(r),
      Math.sin(r),
      -Math.sin(r),
      Math.cos(r),
      el.x,
      height - el.y
    )
  );
  draw();
  page.pushOperators(popGraphicsState());
}

export type RenderInput = {
  design: Design;
  values: Partial<Record<FieldKey, string>>;
  /** The public verification address the QR encodes; a sample address in previews. */
  qrUrl: string;
  background?: { bytes: Uint8Array; type: "image/png" | "image/jpeg" } | null;
  title: string;
  subject?: string;
  /** Fixed document dates keep a certificate's PDF identical on every download. */
  date?: Date;
};

export async function renderCertificatePdf(
  input: RenderInput
): Promise<Uint8Array> {
  const { design } = input;
  const { width: W, height: H } = PAGE[design.page.orientation];
  const doc = await PDFDocument.create({ updateMetadata: false });
  const date = input.date ?? new Date();
  doc.setTitle(input.title);
  doc.setAuthor("Engineering Society, Sultan Qaboos University");
  if (input.subject) doc.setSubject(input.subject);
  doc.setCreator("ESSQU Certificates");
  doc.setProducer("ESSQU Core");
  doc.setCreationDate(date);
  doc.setModificationDate(date);
  const page = doc.addPage([W, H]);
  const bg = design.background;
  page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: hex(bg.color) });
  if (bg.gradient) {
    const g = gradientLine(bg.gradient.angle, W * 2, H * 2);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W * 2}" height="${H * 2}"><defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="${g.x1}" y1="${g.y1}" x2="${g.x2}" y2="${g.y2}"><stop offset="0" stop-color="${bg.gradient.from}"/><stop offset="1" stop-color="${bg.gradient.to}"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/></svg>`;
    const png = await sharp(Buffer.from(svg)).png().toBuffer();
    page.drawImage(await doc.embedPng(png), {
      x: 0,
      y: 0,
      width: W,
      height: H,
    });
  }
  const backdrop = await backgroundImage(design, input);
  if (backdrop) {
    const image =
      backdrop.type === "image/png"
        ? await doc.embedPng(backdrop.bytes)
        : await doc.embedJpg(backdrop.bytes);
    const box = fitBox(bg.imageFit, image.width, image.height, W, H);
    page.drawImage(image, {
      x: box.x,
      y: H - box.y - box.height,
      width: box.width,
      height: box.height,
    });
  }
  const logos = new Map<string, PDFImage>();
  for (const el of design.elements) {
    if (el.hidden) continue;
    await drawElement(doc, page, el, H, input, logos);
  }
  return doc.save();
}

/**
 * The same certificate as SVG, built from the same paths: template thumbnails and tests rasterize
 * it with sharp. (The PDF remains the document people receive.)
 */
export async function renderCertificateSvg(
  input: RenderInput
): Promise<string> {
  const { design } = input;
  const { width: W, height: H } = PAGE[design.page.orientation];
  const bg = design.background;
  const parts: string[] = [
    `<rect width="${W}" height="${H}" fill="${bg.color}"/>`,
  ];
  const defs: string[] = [];
  if (bg.gradient) {
    const g = gradientLine(bg.gradient.angle, W, H);
    defs.push(
      `<linearGradient id="bg" gradientUnits="userSpaceOnUse" x1="${f(g.x1)}" y1="${f(g.y1)}" x2="${f(g.x2)}" y2="${f(g.y2)}"><stop offset="0" stop-color="${bg.gradient.from}"/><stop offset="1" stop-color="${bg.gradient.to}"/></linearGradient>`
    );
    parts.push(`<rect width="${W}" height="${H}" fill="url(#bg)"/>`);
  }
  const backdrop = await backgroundImage(design, input);
  if (backdrop) {
    const meta = await sharp(backdrop.bytes).metadata();
    const box = fitBox(bg.imageFit, meta.width ?? W, meta.height ?? H, W, H);
    parts.push(
      `<image href="data:${backdrop.type};base64,${Buffer.from(backdrop.bytes).toString("base64")}" x="${f(box.x)}" y="${f(box.y)}" width="${f(box.width)}" height="${f(box.height)}" preserveAspectRatio="none"/>`
    );
  }
  for (const el of design.elements) {
    if (el.hidden) continue;
    const g = (inner: string) =>
      parts.push(
        `<g transform="translate(${f(el.x)} ${f(el.y)}) rotate(${f(el.rotation)})" opacity="${el.opacity}">${inner}</g>`
      );
    const shape = (
      d: string,
      fill: string | null,
      stroke: string | null,
      sw: number,
      dash = false
    ) =>
      `<path d="${d}" fill="${fill ?? "none"}"${stroke && sw > 0 ? ` stroke="${stroke}" stroke-width="${sw}"${dash ? ` stroke-dasharray="${sw * 4} ${sw * 3}"` : ""}` : ""}/>`;
    if (el.type === "rect")
      g(
        shape(
          rectPath(el.width, el.height, el.cornerRadius),
          el.fill,
          el.stroke,
          el.strokeWidth,
          el.dash
        )
      );
    else if (el.type === "ellipse")
      g(
        shape(
          ellipsePath(el.width, el.height),
          el.fill,
          el.stroke,
          el.strokeWidth
        )
      );
    else if (el.type === "polygon")
      g(
        shape(
          polygonPath(el.points, el.width, el.height, el.closed),
          el.closed ? el.fill : null,
          el.stroke,
          el.strokeWidth
        )
      );
    else if (el.type === "line")
      g(
        shape(`M0 0L${f(el.width)} 0`, null, el.stroke, el.strokeWidth, el.dash)
      );
    else if (el.type === "image")
      g(
        `<image href="data:image/png;base64,${(await logoBytes(el.src)).toString("base64")}" width="${f(el.width)}" height="${f(el.height)}" preserveAspectRatio="none"/>`
      );
    else if (el.type === "media") {
      const file = await readMediaFile(el.asset.url);
      g(
        `<image href="data:${file.type};base64,${Buffer.from(file.bytes).toString("base64")}" width="${f(el.width)}" height="${f(el.height)}" preserveAspectRatio="none"/>`
      );
    } else if (el.type === "qr")
      g(
        (el.background
          ? shape(`M0 0H${f(el.size)}V${f(el.size)}H0Z`, el.background, null, 0)
          : "") + shape(qrPath(input.qrUrl, el.size, 2), el.fill, null, 0)
      );
    else if (el.type === "text") {
      const { path: d } = await textPath(el, input.values);
      if (d) g(shape(d, el.fill, null, 0));
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><defs>${defs.join("")}</defs>${parts.join("")}</svg>`;
}

/** A PNG thumbnail of a certificate (template lists, issuance previews). */
export async function renderCertificatePng(input: RenderInput, width = 600) {
  return sharp(Buffer.from(await renderCertificateSvg(input)), {
    density: 72 * (width / PAGE[input.design.page.orientation].width),
  })
    .resize({ width })
    .png()
    .toBuffer();
}

async function drawElement(
  doc: PDFDocument,
  page: PDFPage,
  el: DesignElement,
  H: number,
  input: RenderInput,
  logos: Map<string, PDFImage>
) {
  const o = el.opacity;
  const paint = (
    d: string,
    fill: string | null,
    stroke: string | null,
    strokeWidth: number,
    dash = false
  ) =>
    page.drawSvgPath(d, {
      x: 0,
      y: 0,
      ...(fill ? { color: hex(fill), opacity: o } : {}),
      ...(stroke && strokeWidth > 0
        ? {
            borderColor: hex(stroke),
            borderWidth: strokeWidth,
            borderOpacity: o,
            ...(dash
              ? { borderDashArray: [strokeWidth * 4, strokeWidth * 3] }
              : {}),
          }
        : {}),
    });
  switch (el.type) {
    case "rect":
      return frame(page, el, H, () =>
        paint(
          rectPath(el.width, el.height, el.cornerRadius),
          el.fill,
          el.stroke,
          el.strokeWidth,
          el.dash
        )
      );
    case "ellipse":
      return frame(page, el, H, () =>
        paint(
          ellipsePath(el.width, el.height),
          el.fill,
          el.stroke,
          el.strokeWidth
        )
      );
    case "polygon":
      return frame(page, el, H, () =>
        paint(
          polygonPath(el.points, el.width, el.height, el.closed),
          el.closed ? el.fill : null,
          el.stroke,
          el.strokeWidth
        )
      );
    case "line":
      return frame(page, el, H, () =>
        paint(`M0 0L${f(el.width)} 0`, null, el.stroke, el.strokeWidth, el.dash)
      );
    case "image": {
      let image = logos.get(el.src);
      if (!image) {
        image = await doc.embedPng(await logoBytes(el.src));
        logos.set(el.src, image);
      }
      const img = image;
      return frame(page, el, H, () =>
        page.drawImage(img, {
          x: 0,
          y: -el.height,
          width: el.width,
          height: el.height,
          opacity: o,
        })
      );
    }
    case "media": {
      // A media library image (ADR 0043); a file that cannot be read fails the render, to retry.
      const key = `media:${el.asset.url}`;
      let image = logos.get(key);
      if (!image) {
        const file = await readMediaFile(el.asset.url);
        image =
          file.type === "image/png"
            ? await doc.embedPng(file.bytes)
            : await doc.embedJpg(file.bytes);
        logos.set(key, image);
      }
      const img = image;
      return frame(page, el, H, () =>
        page.drawImage(img, {
          x: 0,
          y: -el.height,
          width: el.width,
          height: el.height,
          opacity: o,
        })
      );
    }
    case "qr": {
      const modules = qrPath(input.qrUrl, el.size, 2);
      return frame(page, el, H, () => {
        if (el.background)
          paint(`M0 0H${f(el.size)}V${f(el.size)}H0Z`, el.background, null, 0);
        paint(modules, el.fill, null, 0);
      });
    }
    case "text": {
      const { path: d } = await textPath(el, input.values);
      if (!d) return;
      return frame(page, el, H, () => paint(d, el.fill, null, 0));
    }
  }
}
