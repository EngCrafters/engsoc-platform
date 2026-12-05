"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type Konva from "konva";
import {
  Ellipse,
  Group,
  Image as KImage,
  Layer,
  Line,
  Rect,
  Shape,
  Stage,
  Text,
  Transformer,
} from "react-konva";
import QRCode from "qrcode";
import {
  LOGOS,
  PAGE,
  cssFontFamily,
  fillTokens,
  fitBox,
  gradientLine,
  type Design,
  type DesignElement,
  type FieldKey,
  type LogoId,
} from "@/lib/certificates/design";
import { droppedImage } from "@/components/admin/media/media-picker";
import { MEDIA_DRAG_TYPE, type PickedImage } from "@/lib/media/types";

// The studio canvas (ADR 0033). Every element is a node at its top-left origin, rotated clockwise
// about it, exactly as lib/certificates/render.ts draws the PDF. Dragging snaps to the page's edges
// and centre and to other elements; the transformer resizes and rotates the selection.

const SNAP = 6;
type Guide = { orientation: "V" | "H"; at: number };

function useHtmlImage(src: string | null) {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  useEffect(() => {
    if (!src) return;
    const img = new window.Image();
    img.crossOrigin = "anonymous";
    img.onload = () => setImage(img);
    img.src = src;
    return () => {
      img.onload = null;
    };
  }, [src]);
  return src ? image : null;
}

function Logo({
  src,
  ...props
}: { src: LogoId } & Omit<Konva.ImageConfig, "image">) {
  const image = useHtmlImage(`/certificates/logos/${LOGOS[src].file}`);
  return <KImage {...props} image={image ?? undefined} />;
}

/** A media library image (ADR 0043), loaded from its public URL. */
function MediaImage({
  url,
  ...props
}: { url: string } & Omit<Konva.ImageConfig, "image">) {
  const image = useHtmlImage(url);
  return <KImage {...props} image={image ?? undefined} />;
}

function QrModules({
  size,
  fill,
  url,
}: {
  size: number;
  fill: string;
  url: string;
}) {
  const modules = useMemo(
    () => QRCode.create(url, { errorCorrectionLevel: "M" }).modules,
    [url]
  );
  return (
    <Shape
      listening={false}
      sceneFunc={(ctx) => {
        const n = modules.size;
        const cell = size / (n + 4);
        ctx.beginPath();
        for (let r = 0; r < n; r++)
          for (let c = 0; c < n; c++)
            if (modules.get(r, c))
              ctx.rect((c + 2) * cell, (r + 2) * cell, cell + 0.2, cell + 0.2);
        ctx.fillStyle = fill;
        ctx.fill();
      }}
    />
  );
}

export type CanvasProps = {
  design: Design;
  values: Partial<Record<FieldKey, string>>;
  showTokens: boolean;
  zoom: number;
  selectedId: string | null;
  backgroundUrl: string | null;
  fontsVersion: number;
  qrUrl: string;
  readOnly: boolean;
  onSelect: (id: string | null) => void;
  onChange: (id: string, patch: Partial<DesignElement>) => void;
  onDropItem: (itemId: string, x: number, y: number) => void;
  /** An image dragged from the media library (ADR 0043). */
  onDropImage?: (image: PickedImage, x: number, y: number) => void;
};

export function StudioCanvas(props: CanvasProps) {
  const { design, zoom, selectedId, readOnly } = props;
  const { width: W, height: H } = PAGE[design.page.orientation];
  const stageRef = useRef<Konva.Stage>(null);
  const layerRef = useRef<Konva.Layer>(null);
  const trRef = useRef<Konva.Transformer>(null);
  const [guides, setGuides] = useState<Guide[]>([]);
  const background = useHtmlImage(props.backgroundUrl);
  const selected = design.elements.find((e) => e.id === selectedId) ?? null;

  useEffect(() => {
    const tr = trRef.current;
    const layer = layerRef.current;
    if (!tr || !layer) return;
    const node =
      selected && !selected.locked && !readOnly
        ? layer.findOne(`#${selected.id}`)
        : null;
    tr.nodes(node ? [node] : []);
    tr.getLayer()?.batchDraw();
  }, [selected, readOnly, design]);

  const snap = (node: Konva.Node) => {
    const layer = layerRef.current;
    if (!layer) return;
    const box = node.getClientRect({ relativeTo: layer });
    const vertical = [0, W / 2, W];
    const horizontal = [0, H / 2, H];
    for (const e of design.elements) {
      if (e.id === node.id() || e.hidden) continue;
      const other = layer.findOne(`#${e.id}`);
      if (!other) continue;
      const r = other.getClientRect({ relativeTo: layer });
      vertical.push(r.x, r.x + r.width / 2, r.x + r.width);
      horizontal.push(r.y, r.y + r.height / 2, r.y + r.height);
    }
    const threshold = SNAP / zoom;
    const best = (edges: number[], targets: number[]) => {
      let found: { diff: number; at: number } | null = null;
      for (const edge of edges)
        for (const t of targets) {
          const diff = t - edge;
          if (
            Math.abs(diff) <= threshold &&
            (!found || Math.abs(diff) < Math.abs(found.diff))
          )
            found = { diff, at: t };
        }
      return found;
    };
    const v = best([box.x, box.x + box.width / 2, box.x + box.width], vertical);
    const h = best(
      [box.y, box.y + box.height / 2, box.y + box.height],
      horizontal
    );
    if (v) node.x(node.x() + v.diff);
    if (h) node.y(node.y() + h.diff);
    setGuides([
      ...(v ? [{ orientation: "V" as const, at: v.at }] : []),
      ...(h ? [{ orientation: "H" as const, at: h.at }] : []),
    ]);
  };

  const common = (e: DesignElement) => ({
    id: e.id,
    name: "element",
    x: e.x,
    y: e.y,
    rotation: e.rotation,
    opacity: e.opacity,
    draggable: !readOnly && !e.locked,
    onMouseDown: () => props.onSelect(e.id),
    onTap: () => props.onSelect(e.id),
    onDragMove: (ev: Konva.KonvaEventObject<DragEvent>) => snap(ev.target),
    onDragEnd: (ev: Konva.KonvaEventObject<DragEvent>) => {
      setGuides([]);
      props.onChange(e.id, {
        x: Math.round(ev.target.x() * 10) / 10,
        y: Math.round(ev.target.y() * 10) / 10,
      });
    },
    onTransformEnd: (ev: Konva.KonvaEventObject<Event>) => {
      const node = ev.target;
      const sx = node.scaleX();
      const sy = node.scaleY();
      node.scaleX(1);
      node.scaleY(1);
      const patch: Record<string, number> = {
        x: node.x(),
        y: node.y(),
        rotation: Math.round(node.rotation() * 10) / 10,
      };
      if (e.type === "text") {
        patch.width = Math.max(10, e.width * sx);
        if (Math.abs(sy - 1) > 0.001)
          patch.fontSize = Math.max(4, Math.round(e.fontSize * sy * 10) / 10);
      } else if (e.type === "line") patch.width = Math.max(1, e.width * sx);
      else if (e.type === "qr")
        patch.size = Math.max(24, e.size * Math.max(sx, sy));
      else {
        patch.width = Math.max(1, e.width * sx);
        patch.height = Math.max(1, e.height * sy);
      }
      props.onChange(e.id, patch as Partial<DesignElement>);
    },
  });

  const dash = (on: boolean, w: number) => (on ? [w * 4, w * 3] : undefined);
  const nodes = design.elements.map((e) => {
    if (e.hidden) return null;
    const c = common(e);
    switch (e.type) {
      case "rect":
        return (
          <Rect
            key={e.id}
            {...c}
            width={e.width}
            height={e.height}
            fill={e.fill ?? undefined}
            stroke={e.stroke ?? undefined}
            strokeWidth={e.stroke ? e.strokeWidth : 0}
            cornerRadius={e.cornerRadius}
            dash={dash(e.dash, e.strokeWidth)}
            hitStrokeWidth={Math.max(8, e.strokeWidth)}
            fillEnabled={Boolean(e.fill)}
          />
        );
      case "ellipse":
        return (
          <Group key={e.id} {...c}>
            <Rect width={e.width} height={e.height} fill="transparent" />
            <Ellipse
              x={e.width / 2}
              y={e.height / 2}
              radiusX={e.width / 2}
              radiusY={e.height / 2}
              fill={e.fill ?? undefined}
              stroke={e.stroke ?? undefined}
              strokeWidth={e.stroke ? e.strokeWidth : 0}
            />
          </Group>
        );
      case "polygon":
        return (
          <Group key={e.id} {...c}>
            <Rect width={e.width} height={e.height} fill="transparent" />
            <Line
              points={e.points.map((p, i) => p * (i % 2 ? e.height : e.width))}
              closed={e.closed}
              fill={e.closed ? (e.fill ?? undefined) : undefined}
              stroke={e.stroke ?? undefined}
              strokeWidth={e.stroke ? e.strokeWidth : 0}
              lineJoin="miter"
            />
          </Group>
        );
      case "line":
        return (
          <Group key={e.id} {...c}>
            <Line
              points={[0, 0, e.width, 0]}
              stroke={e.stroke}
              strokeWidth={e.strokeWidth}
              dash={dash(e.dash, e.strokeWidth)}
              hitStrokeWidth={12}
            />
          </Group>
        );
      case "text":
        return (
          <Text
            key={`${e.id}-${props.fontsVersion}`}
            {...c}
            width={e.width}
            text={props.showTokens ? e.text : fillTokens(e.text, props.values)}
            fontFamily={cssFontFamily(e.fontFamily)}
            fontSize={e.fontSize}
            fontStyle={e.bold ? "bold" : "normal"}
            textDecoration={e.underline ? "underline" : ""}
            fill={e.fill}
            align={e.align}
            lineHeight={e.lineHeight}
            letterSpacing={e.direction === "rtl" ? 0 : e.letterSpacing}
            direction={e.direction}
            wrap="word"
          />
        );
      case "image":
        return (
          <Logo
            key={e.id}
            {...c}
            src={e.src}
            width={e.width}
            height={e.height}
          />
        );
      case "media":
        return (
          <MediaImage
            key={e.id}
            {...c}
            url={e.asset.url}
            width={e.width}
            height={e.height}
          />
        );
      case "qr":
        return (
          <Group key={e.id} {...c}>
            <Rect
              width={e.size}
              height={e.size}
              fill={e.background ?? "transparent"}
            />
            <QrModules size={e.size} fill={e.fill} url={props.qrUrl} />
          </Group>
        );
    }
  });

  const bg = design.background;
  const line = bg.gradient ? gradientLine(bg.gradient.angle, W, H) : null;
  const box = background
    ? fitBox(bg.imageFit, background.width, background.height, W, H)
    : null;
  const kind = selected?.type;
  return (
    <div
      onDragOver={(ev) => {
        if (
          !readOnly &&
          (ev.dataTransfer.types.includes("application/x-certificate-item") ||
            ev.dataTransfer.types.includes(MEDIA_DRAG_TYPE))
        )
          ev.preventDefault();
      }}
      onDrop={(ev) => {
        const stage = stageRef.current;
        if (!stage || readOnly) return;
        const image = droppedImage(ev);
        const item = ev.dataTransfer.getData("application/x-certificate-item");
        if (!image && !item) return;
        ev.preventDefault();
        stage.setPointersPositions(ev.nativeEvent);
        const p = stage.getPointerPosition();
        if (!p) return;
        if (image) props.onDropImage?.(image, p.x / zoom, p.y / zoom);
        else props.onDropItem(item, p.x / zoom, p.y / zoom);
      }}
      className="inline-block shadow-md"
    >
      <Stage
        ref={stageRef}
        width={W * zoom}
        height={H * zoom}
        scaleX={zoom}
        scaleY={zoom}
        onMouseDown={(ev) => {
          if (ev.target === ev.target.getStage() || ev.target.name() === "page")
            props.onSelect(null);
        }}
      >
        <Layer listening={false}>
          <Rect name="page" width={W} height={H} fill={bg.color} />
          {line && bg.gradient ? (
            <Rect
              width={W}
              height={H}
              fillLinearGradientStartPoint={{ x: line.x1, y: line.y1 }}
              fillLinearGradientEndPoint={{ x: line.x2, y: line.y2 }}
              fillLinearGradientColorStops={[
                0,
                bg.gradient.from,
                1,
                bg.gradient.to,
              ]}
            />
          ) : null}
          {background && box && (bg.imageKey || bg.imageAsset) ? (
            <KImage
              image={background}
              x={box.x}
              y={box.y}
              width={box.width}
              height={box.height}
            />
          ) : null}
        </Layer>
        <Layer ref={layerRef}>
          <Rect name="page" width={W} height={H} fill="transparent" />
          {nodes}
          {guides.map((g, i) => (
            <Line
              key={i}
              listening={false}
              points={
                g.orientation === "V" ? [g.at, 0, g.at, H] : [0, g.at, W, g.at]
              }
              stroke="#e11d48"
              strokeWidth={1 / zoom}
              dash={[4 / zoom, 4 / zoom]}
            />
          ))}
          <Transformer
            ref={trRef}
            rotateEnabled
            rotationSnaps={[0, 45, 90, 135, 180, 225, 270, 315]}
            keepRatio={kind === "image" || kind === "media" || kind === "qr"}
            enabledAnchors={
              kind === "line"
                ? ["middle-left", "middle-right"]
                : kind === "image" || kind === "media" || kind === "qr"
                  ? ["top-left", "top-right", "bottom-left", "bottom-right"]
                  : kind === "text"
                    ? [
                        "middle-left",
                        "middle-right",
                        "top-left",
                        "top-right",
                        "bottom-left",
                        "bottom-right",
                      ]
                    : undefined
            }
            anchorSize={8}
            borderStroke="#2563eb"
            anchorStroke="#2563eb"
            boundBoxFunc={(oldBox, newBox) =>
              Math.abs(newBox.width) < 5 || Math.abs(newBox.height) < 2
                ? oldBox
                : newBox
            }
          />
        </Layer>
      </Stage>
    </div>
  );
}
