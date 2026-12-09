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

function asciiAt(bytes: Uint8Array, at: number, s: string) {
  if (at + s.length > bytes.length) return false;
  for (let i = 0; i < s.length; i++) if (bytes[at + i] !== s.charCodeAt(i)) return false;
  return true;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The type a file's magic bytes say it is, or null if it's none we accept. */
export function sniffType(bytes: Uint8Array): MediaType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && PNG_SIG.every((b, i) => bytes[i] === b)) return "image/png";
  if (asciiAt(bytes, 0, "GIF87a") || asciiAt(bytes, 0, "GIF89a")) return "image/gif";
  if (asciiAt(bytes, 0, "RIFF") && asciiAt(bytes, 8, "WEBP")) return "image/webp";
  return null;
}

/** True if a PNG has an acTL chunk (APNG) before its image data. Truncated chunks end the walk. */
function isAnimatedPng(bytes: Uint8Array) {
  let at = 8;
  while (at + 8 <= bytes.length) {
    const len = ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
    if (asciiAt(bytes, at + 4, "acTL")) return true;
    if (asciiAt(bytes, at + 4, "IDAT") || asciiAt(bytes, at + 4, "IEND")) return false;
    at += 12 + len; // length + type + data + CRC: always moves forward
  }
  return false;
}

/** True if a WebP sets the VP8X animation flag or has ANIM/ANMF chunks. Truncated chunks end the walk. */
function isAnimatedWebp(bytes: Uint8Array) {
  let at = 12;
  while (at + 8 <= bytes.length) {
    const size = (bytes[at + 4] | (bytes[at + 5] << 8) | (bytes[at + 6] << 16) | (bytes[at + 7] << 24)) >>> 0;
    if (asciiAt(bytes, at, "ANIM") || asciiAt(bytes, at, "ANMF")) return true;
    if (asciiAt(bytes, at, "VP8X") && at + 8 < bytes.length && size > 0 && (bytes[at + 8] & 0x02) !== 0) return true;
    at += 8 + size + (size % 2); // fourcc + size + data, padded to even: always moves forward
  }
  return false;
}

/**
 * Throws MediaShapeError("signature_mismatch") if the bytes aren't the declared type, and
 * MediaShapeError("animated") for APNG or animated WebP (GIFs are sampled by gifFrames instead).
 * Unknown types and empty files are left to framesFor.
 */
export function assertStaticMedia(bytes: Uint8Array, mime: string): void {
  if (!(MEDIA_TYPES as readonly string[]).includes(mime) || bytes.length === 0) return;
  if (sniffType(bytes) !== mime) throw new MediaShapeError("signature_mismatch");
  if (mime === "image/png" && isAnimatedPng(bytes)) throw new MediaShapeError("animated");
  if (mime === "image/webp" && isAnimatedWebp(bytes)) throw new MediaShapeError("animated");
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
