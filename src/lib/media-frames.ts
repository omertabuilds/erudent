import { GifReader } from "omggif";
import { encode } from "fast-png";

/**
 * Turns an uploaded picture or banner into the images a moderation model looks at.
 * A still goes as it is. A GIF is sampled: the first frame plus evenly spaced ones up to
 * MAX_SAMPLES, each drawn onto a running canvas (so partial frames show over what came
 * before), shrunk to fit MAX_SIDE and encoded as PNG. Used by the moderate-media Edge
 * Function (Deno) and the tests (Node).
 */

export const STILL_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const MEDIA_TYPES = [...STILL_TYPES, "image/gif"] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

/** Frames sent per GIF. Every one is checked, so more samples = fewer gaps to hide in. */
export const MAX_SAMPLES = 16;
/** Longest side of a sampled frame, after shrinking. */
export const MAX_SIDE = 512;
/** Larger GIFs are refused, not checked: decoding them costs too much. */
export const MAX_GIF_SIDE = 2048;
export const MAX_GIF_FRAMES = 2000;

export type FrameImage = { mime: string; base64: string };

/** Thrown for a file that isn't what it says, or is too big to check. The upload is rejected. */
export class MediaShapeError extends Error {}

/** Which frames to sample: always the first and last, the rest evenly spaced. Sorted, no repeats. */
export function sampleIndexes(frames: number, max = MAX_SAMPLES): number[] {
  if (frames <= 0) return [];
  if (frames <= max) return Array.from({ length: frames }, (_, i) => i);
  const out = new Set<number>();
  for (let i = 0; i < max; i++) out.add(Math.round((i * (frames - 1)) / (max - 1)));
  return [...out].sort((a, b) => a - b);
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(s);
}

/** Nearest-neighbour shrink of RGBA pixels so the longest side is at most `max`. */
export function shrink(rgba: Uint8Array, w: number, h: number, max = MAX_SIDE) {
  const k = Math.min(1, max / Math.max(w, h));
  if (k === 1) return { data: rgba, width: w, height: h };
  const width = Math.max(1, Math.round(w * k));
  const height = Math.max(1, Math.round(h * k));
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(h - 1, Math.floor(y / k));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(w - 1, Math.floor(x / k));
      out.set(rgba.subarray((sy * w + sx) * 4, (sy * w + sx) * 4 + 4), (y * width + x) * 4);
    }
  }
  return { data: out, width, height };
}

function isGif(bytes: Uint8Array) {
  return bytes.length > 6 && String.fromCharCode(...bytes.subarray(0, 6)).startsWith("GIF8");
}

/** Sampled frames of a GIF as PNG, plus how many frames it has. */
export function gifFrames(bytes: Uint8Array, max = MAX_SAMPLES): { frames: FrameImage[]; count: number } {
  if (!isGif(bytes)) throw new MediaShapeError("not_a_gif");
  let reader: GifReader;
  try {
    reader = new GifReader(bytes);
  } catch {
    throw new MediaShapeError("unreadable");
  }
  const { width, height } = reader;
  const count = reader.numFrames();
  if (!width || !height || width > MAX_GIF_SIDE || height > MAX_GIF_SIDE) throw new MediaShapeError("too_large");
  if (count < 1 || count > MAX_GIF_FRAMES) throw new MediaShapeError("too_many_frames");

  const canvas = new Uint8Array(width * height * 4);
  const frames: FrameImage[] = [];
  for (const i of sampleIndexes(count, max)) {
    try {
      reader.decodeAndBlitFrameRGBA(i, canvas);
    } catch {
      throw new MediaShapeError("unreadable");
    }
    // Transparent pixels (nothing drawn yet) go black, so the model sees an opaque image.
    const opaque = canvas.slice();
    for (let p = 3; p < opaque.length; p += 4) if (opaque[p] === 0) opaque[p - 3] = opaque[p - 2] = opaque[p - 1] = 0;
    for (let p = 3; p < opaque.length; p += 4) opaque[p] = 255;
    const small = shrink(opaque, width, height);
    frames.push({ mime: "image/png", base64: toBase64(encode({ ...small, channels: 4, depth: 8 })) });
  }
  return { frames, count };
}

/** What the model sees for one upload. */
export function framesFor(bytes: Uint8Array, mime: string): FrameImage[] {
  if (mime === "image/gif") return gifFrames(bytes).frames;
  if ((STILL_TYPES as readonly string[]).includes(mime)) {
    if (bytes.length === 0) throw new MediaShapeError("unreadable");
    return [{ mime, base64: toBase64(bytes) }];
  }
  throw new MediaShapeError("wrong_type");
}
