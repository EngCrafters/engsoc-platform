// The studio's sidebar (ADR 0033): every item builds ordinary design elements at a point, so the
// editor and the PDF need nothing special for frames, decorations or signature blocks.
import {
  LOGOS,
  POLYGONS,
  PAGE,
  newId,
  type DesignElement,
  type FieldKey,
  type LogoId,
  type Orientation,
  type PolygonPreset,
  type TextElement,
} from "./design";

export type PaletteItem = {
  id: string;
  label: string;
  /** What it looks like in the sidebar. */
  preview:
    | {
        kind: "shape";
        polygon?: PolygonPreset;
        shape?: "rect" | "ellipse" | "line" | "rounded";
      }
    | { kind: "frame" }
    | {
        kind: "text";
        sample: string;
        font: string;
        size: number;
        bold?: boolean;
      }
    | { kind: "logo"; src: LogoId }
    | { kind: "field"; key: FieldKey };
  /** The elements it adds, centred on (x, y) unless it spans the page. */
  build: (x: number, y: number, orientation: Orientation) => DesignElement[];
};
export type PaletteGroup = { id: string; label: string; items: PaletteItem[] };

const GOLD = "#b8860b";
const NAVY = "#1f2937";
const BLUE = "#1f4ac2";
const base = { rotation: 0, opacity: 1 };

const text = (
  o: Partial<TextElement> & Pick<TextElement, "text">,
  x: number,
  y: number,
  width = 360
): TextElement => ({
  id: newId(),
  type: "text",
  ...base,
  x: x - width / 2,
  y,
  width,
  fontFamily: "Inter",
  fontSize: 16,
  bold: false,
  underline: false,
  fill: NAVY,
  align: "center",
  lineHeight: 1.25,
  letterSpacing: 0,
  direction: "ltr",
  ...o,
});
const rect = (
  x: number,
  y: number,
  width: number,
  height: number,
  o: Partial<Extract<DesignElement, { type: "rect" }>> = {}
): DesignElement => ({
  id: newId(),
  type: "rect",
  ...base,
  x,
  y,
  width,
  height,
  fill: null,
  stroke: null,
  strokeWidth: 0,
  cornerRadius: 0,
  dash: false,
  ...o,
});
const polygon = (
  preset: PolygonPreset,
  x: number,
  y: number,
  width: number,
  height: number,
  o: Partial<Extract<DesignElement, { type: "polygon" }>> = {}
): DesignElement => ({
  id: newId(),
  type: "polygon",
  ...base,
  name: POLYGONS[preset].label,
  x,
  y,
  width,
  height,
  points: [...POLYGONS[preset].points],
  closed: POLYGONS[preset].closed,
  fill: POLYGONS[preset].closed ? GOLD : null,
  stroke: POLYGONS[preset].closed ? null : GOLD,
  strokeWidth: POLYGONS[preset].closed ? 0 : 2,
  ...o,
});
const page = (o: Orientation) => PAGE[o];

const shape = (
  id: string,
  label: string,
  preview: PaletteItem["preview"],
  build: PaletteItem["build"]
): PaletteItem => ({ id, label, preview, build });

export const PALETTE: PaletteGroup[] = [
  {
    id: "shapes",
    label: "Shapes",
    items: [
      shape("rect", "Rectangle", { kind: "shape", shape: "rect" }, (x, y) => [
        rect(x - 60, y - 40, 120, 80, { name: "Rectangle", fill: "#dbe4ff" }),
      ]),
      shape(
        "rounded",
        "Rounded rectangle",
        { kind: "shape", shape: "rounded" },
        (x, y) => [
          rect(x - 60, y - 40, 120, 80, {
            name: "Rounded rectangle",
            fill: "#dbe4ff",
            cornerRadius: 14,
          }),
        ]
      ),
      shape(
        "ellipse",
        "Circle",
        { kind: "shape", shape: "ellipse" },
        (x, y) => [
          {
            id: newId(),
            type: "ellipse",
            ...base,
            name: "Circle",
            x: x - 40,
            y: y - 40,
            width: 80,
            height: 80,
            fill: "#dbe4ff",
            stroke: null,
            strokeWidth: 0,
          },
        ]
      ),
      shape("line", "Line", { kind: "shape", shape: "line" }, (x, y) => [
        {
          id: newId(),
          type: "line",
          ...base,
          name: "Line",
          x: x - 100,
          y,
          width: 200,
          stroke: NAVY,
          strokeWidth: 1.5,
          dash: false,
        },
      ]),
      shape(
        "dashed",
        "Dashed line",
        { kind: "shape", shape: "line" },
        (x, y) => [
          {
            id: newId(),
            type: "line",
            ...base,
            name: "Dashed line",
            x: x - 100,
            y,
            width: 200,
            stroke: NAVY,
            strokeWidth: 1,
            dash: true,
          },
        ]
      ),
      ...(
        [
          "triangle",
          "diamond",
          "pentagon",
          "hexagon",
          "octagon",
          "arrow",
          "chevron",
        ] as const
      ).map((p) =>
        shape(p, POLYGONS[p].label, { kind: "shape", polygon: p }, (x, y) => [
          polygon(p, x - 40, y - 40, 80, 80, { fill: "#dbe4ff" }),
        ])
      ),
    ],
  },
  {
    id: "frames",
    label: "Frames and borders",
    items: [
      shape("frame-simple", "Simple frame", { kind: "frame" }, (_x, _y, o) => [
        rect(20, 20, page(o).width - 40, page(o).height - 40, {
          name: "Frame",
          stroke: NAVY,
          strokeWidth: 2,
        }),
      ]),
      shape(
        "frame-double",
        "Double-line border",
        { kind: "frame" },
        (_x, _y, o) => [
          rect(18, 18, page(o).width - 36, page(o).height - 36, {
            name: "Outer border",
            stroke: GOLD,
            strokeWidth: 3,
          }),
          rect(28, 28, page(o).width - 56, page(o).height - 56, {
            name: "Inner border",
            stroke: GOLD,
            strokeWidth: 0.75,
          }),
        ]
      ),
      shape(
        "frame-rounded",
        "Rounded border",
        { kind: "frame" },
        (_x, _y, o) => [
          rect(22, 22, page(o).width - 44, page(o).height - 44, {
            name: "Rounded border",
            stroke: BLUE,
            strokeWidth: 2.5,
            cornerRadius: 18,
          }),
        ]
      ),
      shape(
        "frame-geometric",
        "Geometric border",
        { kind: "frame" },
        (_x, _y, o) => {
          const { width: W, height: H } = page(o);
          const corner = (cx: number, cy: number) =>
            polygon("diamond", cx - 14, cy - 14, 28, 28, {
              name: "Corner",
              fill: GOLD,
            });
          return [
            rect(24, 24, W - 48, H - 48, {
              name: "Geometric border",
              stroke: GOLD,
              strokeWidth: 1.5,
            }),
            corner(24, 24),
            corner(W - 24, 24),
            corner(24, H - 24),
            corner(W - 24, H - 24),
          ];
        }
      ),
      shape(
        "frame-corners",
        "Corner brackets",
        { kind: "frame" },
        (_x, _y, o) => {
          const { width: W, height: H } = page(o);
          const s = 60;
          const bracket = (
            x: number,
            y: number,
            flipX: boolean,
            flipY: boolean
          ): DesignElement => ({
            id: newId(),
            type: "polygon",
            ...base,
            name: "Corner bracket",
            x,
            y,
            width: s,
            height: s,
            points: flipX
              ? flipY
                ? [0, 1, 1, 1, 1, 0]
                : [0, 0, 1, 0, 1, 1]
              : flipY
                ? [1, 1, 0, 1, 0, 0]
                : [1, 0, 0, 0, 0, 1],
            closed: false,
            fill: null,
            stroke: GOLD,
            strokeWidth: 3,
          });
          return [
            bracket(24, 24, false, false),
            bracket(W - 24 - s, 24, true, false),
            bracket(24, H - 24 - s, false, true),
            bracket(W - 24 - s, H - 24 - s, true, true),
          ];
        }
      ),
      shape("frame-band", "Side band", { kind: "frame" }, (_x, _y, o) => [
        rect(0, 0, 70, page(o).height, { name: "Side band", fill: BLUE }),
      ]),
    ],
  },
  {
    id: "text",
    label: "Text",
    items: [
      shape(
        "heading",
        "Heading",
        {
          kind: "text",
          sample: "Certificate",
          font: "Playfair Display",
          size: 22,
          bold: true,
        },
        (x, y) => [
          text(
            {
              text: "Certificate of Appreciation",
              fontFamily: "Playfair Display",
              fontSize: 32,
              bold: true,
            },
            x,
            y - 20,
            520
          ),
        ]
      ),
      shape(
        "subheading",
        "Subheading",
        { kind: "text", sample: "Presented to", font: "Inter", size: 14 },
        (x, y) => [
          text(
            {
              text: "This certificate is presented to",
              fontSize: 14,
              fill: "#4b5563",
            },
            x,
            y - 10,
            420
          ),
        ]
      ),
      shape(
        "paragraph",
        "Paragraph",
        { kind: "text", sample: "In recognition…", font: "Inter", size: 12 },
        (x, y) => [
          text(
            {
              text: "In recognition of an outstanding contribution to the Engineering Society.",
              fontSize: 13,
              lineHeight: 1.5,
              fill: "#374151",
            },
            x,
            y - 20,
            460
          ),
        ]
      ),
      shape(
        "name",
        "Recipient name",
        { kind: "text", sample: "Amal", font: "Great Vibes", size: 22 },
        (x, y) => [
          text(
            {
              text: "{{recipientName}}",
              fontFamily: "Great Vibes",
              fontSize: 44,
              fill: "#8b6508",
            },
            x,
            y - 28,
            520
          ),
        ]
      ),
      shape(
        "arabic-heading",
        "Arabic heading",
        {
          kind: "text",
          sample: "شهادة تقدير",
          font: "Amiri",
          size: 20,
          bold: true,
        },
        (x, y) => [
          text(
            {
              text: "شهادة تقدير",
              fontFamily: "Amiri",
              fontSize: 32,
              bold: true,
              direction: "rtl",
            },
            x,
            y - 22,
            460
          ),
        ]
      ),
      shape(
        "arabic-paragraph",
        "Arabic paragraph",
        { kind: "text", sample: "تقديرًا لجهودكم", font: "Cairo", size: 13 },
        (x, y) => [
          text(
            {
              text: "تقديرًا لجهودكم المتميزة في الجمعية الهندسية",
              fontFamily: "Cairo",
              fontSize: 15,
              direction: "rtl",
              fill: "#374151",
            },
            x,
            y - 12,
            460
          ),
        ]
      ),
      shape(
        "date",
        "Date",
        { kind: "text", sample: "24 Nov 2026", font: "Inter", size: 12 },
        (x, y) => [
          text(
            { text: "{{issueDate}}", fontSize: 12, fill: "#4b5563" },
            x,
            y - 8,
            220
          ),
        ]
      ),
      shape(
        "signature",
        "Signature block",
        {
          kind: "text",
          sample: "Signature",
          font: "Inter",
          size: 12,
          bold: true,
        },
        (x, y) => [
          {
            id: newId(),
            type: "line",
            ...base,
            name: "Signature line",
            x: x - 100,
            y: y - 6,
            width: 200,
            stroke: NAVY,
            strokeWidth: 0.75,
            dash: false,
          },
          text(
            { text: "{{signatoryName}}", fontSize: 11, bold: true },
            x,
            y + 2,
            240
          ),
          text(
            { text: "{{signatoryTitle}}", fontSize: 9, fill: "#6b7280" },
            x,
            y + 18,
            240
          ),
        ]
      ),
      shape(
        "number",
        "Certificate number",
        { kind: "text", sample: "ES-26-0142", font: "Inter", size: 10 },
        (x, y) => [
          text(
            { text: "No. {{certificateNumber}}", fontSize: 9, fill: "#6b7280" },
            x,
            y - 6,
            220
          ),
        ]
      ),
    ],
  },
  {
    id: "logos",
    label: "Logos",
    items: (Object.keys(LOGOS) as LogoId[]).map((src) =>
      shape(src, LOGOS[src].label, { kind: "logo", src }, (x, y) => {
        const height =
          src === "college-of-engineering-emblem"
            ? 70
            : src.startsWith("squ-college")
              ? 70
              : 80;
        const width = height * LOGOS[src].ratio;
        return [
          {
            id: newId(),
            type: "image",
            ...base,
            name: LOGOS[src].label,
            src,
            x: x - width / 2,
            y: y - height / 2,
            width,
            height,
          },
        ];
      })
    ),
  },
  {
    id: "decorations",
    label: "Decorations",
    items: [
      shape("star", "Star", { kind: "shape", polygon: "star" }, (x, y) => [
        polygon("star", x - 24, y - 24, 48, 48),
      ]),
      shape(
        "sparkle",
        "Sparkle",
        { kind: "shape", polygon: "sparkle" },
        (x, y) => [polygon("sparkle", x - 20, y - 20, 40, 40)]
      ),
      shape("seal", "Seal", { kind: "shape", polygon: "seal" }, (x, y) => [
        polygon("seal", x - 55, y - 55, 110, 110, { name: "Seal" }),
        {
          id: newId(),
          type: "ellipse",
          ...base,
          name: "Seal ring",
          x: x - 40,
          y: y - 40,
          width: 80,
          height: 80,
          fill: null,
          stroke: "#fff8e1",
          strokeWidth: 2,
        },
        text(
          {
            text: "EXCELLENCE",
            fontSize: 9,
            bold: true,
            fill: "#fff8e1",
            letterSpacing: 1,
          },
          x,
          y - 6,
          80
        ),
      ]),
      shape(
        "ribbon",
        "Ribbon",
        { kind: "shape", polygon: "ribbon" },
        (x, y) => [
          polygon("ribbon", x - 160, y - 18, 320, 36, {
            name: "Ribbon",
            fill: "#b91c1c",
          }),
          text(
            { text: "Certificate", fontSize: 14, bold: true, fill: "#ffffff" },
            x,
            y - 9,
            240
          ),
        ]
      ),
      shape(
        "banner-tails",
        "Banner tails",
        { kind: "shape", polygon: "banner" },
        (x, y) => [
          polygon("banner", x - 50, y - 10, 30, 70, {
            name: "Banner tail",
            fill: "#b91c1c",
          }),
          polygon("banner", x + 20, y - 10, 30, 70, {
            name: "Banner tail",
            fill: "#b91c1c",
          }),
        ]
      ),
      shape(
        "zigzag",
        "Zigzag rule",
        { kind: "shape", polygon: "zigzag" },
        (x, y) => [
          polygon("zigzag", x - 120, y - 6, 240, 12, { strokeWidth: 1.5 }),
        ]
      ),
      shape("wave", "Wave rule", { kind: "shape", polygon: "wave" }, (x, y) => [
        polygon("wave", x - 120, y - 8, 240, 16, { strokeWidth: 1.5 }),
      ]),
      shape("dots", "Dot row", { kind: "shape", shape: "ellipse" }, (x, y) =>
        Array.from({ length: 7 }, (_, i): DesignElement => ({
          id: newId(),
          type: "ellipse",
          ...base,
          name: "Dot",
          x: x - 66 + i * 20,
          y: y - 3,
          width: 6,
          height: 6,
          fill: GOLD,
          stroke: null,
          strokeWidth: 0,
        }))
      ),
      shape(
        "qr",
        "Verification QR",
        { kind: "field", key: "certificateNumber" },
        (x, y) => [
          {
            id: newId(),
            type: "qr",
            ...base,
            name: "Verification QR",
            x: x - 40,
            y: y - 40,
            size: 80,
            fill: NAVY,
            background: "#ffffff",
          },
        ]
      ),
    ],
  },
];

/** The field palette: each adds a text element showing one field. */
export function fieldItem(key: FieldKey, label: string): PaletteItem {
  const rtl = key.endsWith("Ar");
  return shape(`field-${key}`, label, { kind: "field", key }, (x, y) => [
    text(
      {
        text: `{{${key}}}`,
        fontFamily:
          key === "recipientName"
            ? "Playfair Display"
            : rtl
              ? "Cairo"
              : "Inter",
        fontSize: key === "recipientName" ? 30 : 14,
        bold: key === "recipientName",
        direction: rtl ? "rtl" : "ltr",
      },
      x,
      y - 12,
      key === "recipientName" ? 460 : 320
    ),
  ]);
}
