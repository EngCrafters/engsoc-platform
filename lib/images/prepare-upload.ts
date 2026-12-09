// In the browser only (ADR 0044). Photos straight from a phone (up to 10 MB) can be chosen, but a
// request to Core carries at most 4 MB on Vercel, and the dashboard's forms 4 MB. A larger photo is
// therefore drawn smaller here before it is sent; it never decides anything: Core still checks,
// crops and optimizes whatever arrives. What the person chose (its pixels and bytes) is kept for
// the "before → after" report.

import type { ImageFacts } from "./profiles";

/** Sent as it is up to this size; larger photos are drawn smaller first. */
export const SEND_LIMIT = 3.5 * 1024 * 1024;

export type PreparedUpload = {
  file: File;
  /** The photo as chosen; null when the browser could not read it (Core will say why). */
  source: ImageFacts | null;
};

/**
 * The file to send for a photo whose stored image is at most `longest` pixels on its longest side,
 * or null when it is too large to send and the browser cannot read it to make it smaller.
 */
export async function prepareUpload(
  file: File,
  longest: number
): Promise<PreparedUpload | null> {
  let bitmap: ImageBitmap;
  try {
    // Drawn upright, as the photo is seen (EXIF orientation applied).
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return file.size <= SEND_LIMIT ? { file, source: null } : null;
  }
  const source = {
    width: bitmap.width,
    height: bitmap.height,
    bytes: file.size,
  };
  try {
    if (file.size <= SEND_LIMIT) return { file, source };
    let scale = Math.min(1, longest / Math.max(bitmap.width, bitmap.height));
    const alpha = hasTransparency(bitmap);
    for (let attempt = 0; attempt < 4; attempt++) {
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = draw(bitmap, width, height);
      const blob = await encode(canvas, alpha);
      if (blob && blob.size <= SEND_LIMIT) {
        const type = blob.type || (alpha ? "image/png" : "image/jpeg");
        const name = file.name.replace(/\.[^.]*$/, "") || "image";
        return {
          file: new File([blob], `${name}.${type.split("/")[1]}`, { type }),
          source,
        };
      }
      scale *= 0.8;
    }
    return null;
  } finally {
    bitmap.close();
  }
}

/** Halving steps first, so a large reduction stays smooth instead of grainy. */
function draw(
  image: CanvasImageSource & { width: number; height: number },
  width: number,
  height: number
) {
  let current: CanvasImageSource & { width: number; height: number } = image;
  while (current.width / 2 >= width * 1.5) {
    current = paint(
      current,
      Math.round(current.width / 2),
      Math.round(current.height / 2)
    );
  }
  return paint(current, width, height);
}

function paint(image: CanvasImageSource, width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d")!;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, width, height);
  return canvas;
}

function encode(
  canvas: HTMLCanvasElement,
  alpha: boolean
): Promise<Blob | null> {
  return new Promise((resolve) =>
    canvas.toBlob(resolve, alpha ? "image/png" : "image/jpeg", 0.92)
  );
}

/** Whether any pixel is see-through, judged from a small copy. */
function hasTransparency(bitmap: ImageBitmap) {
  const small = paint(bitmap, 48, 48);
  const data = small.getContext("2d")!.getImageData(0, 0, 48, 48).data;
  for (let i = 3; i < data.length; i += 4) if (data[i]! < 255) return true;
  return false;
}
