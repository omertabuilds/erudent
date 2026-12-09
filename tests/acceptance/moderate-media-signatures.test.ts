import { describe, expect, test, vi } from "vitest";
import * as frames from "@/lib/media-frames";
import {
  handleModerateMedia,
  type FrameVerdict,
  type MediaDeps,
  type MediaReview,
} from "../../supabase/functions/moderate-media/handler";

const ME = "11111111-1111-4111-8111-111111111111";
const REVIEW = "33333333-3333-4333-8333-333333333333";
const NOW = 1_800_000_000_000;

const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le32 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const pngChunk = (type: string, data: number[]) => [...be32(data.length), ...ascii(type), ...data, 0, 0, 0, 0];
const IHDR = pngChunk("IHDR", [...be32(1), ...be32(1), 8, 6, 0, 0, 0]);
const png = (...extra: number[][]) =>
  new Uint8Array([...PNG_SIG, ...IHDR, ...extra.flat(), ...pngChunk("IDAT", [0x78, 0x9c, 0, 0]), ...pngChunk("IEND", [])]);

const webpChunk = (fourcc: string, data: number[]) => [
  ...ascii(fourcc),
  ...le32(data.length),
  ...data,
  ...(data.length % 2 ? [0] : []),
];
const webp = (...chunks: number[][]) => {
  const body = [...ascii("WEBP"), ...chunks.flat()];
  return new Uint8Array([...ascii("RIFF"), ...le32(body.length), ...body]);
};
const vp8x = (flags: number) => webpChunk("VP8X", [flags, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const vp8 = () => webpChunk("VP8 ", new Array(10).fill(0));
const anim = () => webpChunk("ANIM", [0, 0, 0, 0, 0, 0]);
const anmf = () => webpChunk("ANMF", new Array(16).fill(0));

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, ...ascii("JFIF"), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
const STATIC_PNG = png();
const APNG = png(pngChunk("acTL", [...be32(2), ...be32(0)]));
const STATIC_WEBP = webp(vp8());
const STATIC_WEBP_ALPHA = webp(vp8x(0x10), vp8());
const ANIM_WEBP = webp(vp8x(0x02), anim(), anmf());
const FLAG_ONLY_WEBP = webp(vp8x(0x02), vp8());
const CHUNKS_ONLY_WEBP = webp(vp8x(0x00), anim(), anmf());

function makeDeps(mime: string, bytes: Uint8Array, injectFrames = false) {
  const review: MediaReview = {
    id: REVIEW,
    user_id: ME,
    kind: "avatar",
    pending_path: `${ME}/avatar-1.bin`,
    mime,
    status: "pending",
  };
  const clean: FrameVerdict = { flagged: false, scores: { sexual: 0.01 } };
  const deps: MediaDeps & Record<string, unknown> = {
    getUserId: vi.fn(async (jwt: string) => (jwt === "good" ? ME : null)),
    loadReview: vi.fn(async (id: string) => (id === REVIEW ? review : null)),
    download: vi.fn(async () => bytes),
    moderate: vi.fn(async () => clean),
    publish: vi.fn(async () => {}),
    unpublish: vi.fn(async () => {}),
    finish: vi.fn(async () => ({ remove: [review.pending_path] })),
    removePending: vi.fn(async () => {}),
    sweep: vi.fn(async () => {}),
    pendingQueue: vi.fn(async () => []),
    previewUrl: vi.fn(async () => null),
    reviewSecret: null,
    now: () => NOW,
  };
  if (injectFrames) deps.frames = vi.fn(() => [{ mime: "image/png", base64: "AQID" }]);
  return deps;
}

const post = () =>
  new Request("http://x/moderate-media", {
    method: "POST",
    headers: { authorization: "Bearer good" },
    body: JSON.stringify({ review_id: REVIEW }),
  });

async function run(mime: string, bytes: Uint8Array, injectFrames = false) {
  const d = makeDeps(mime, bytes, injectFrames);
  const res = await handleModerateMedia(post(), d);
  return { d, res, body: await res.json() };
}

describe("moderate-media: signature check", () => {
  test.each([
    ["PNG declared as JPEG", STATIC_PNG, "image/jpeg"],
    ["JPEG declared as PNG", JPEG, "image/png"],
    ["WebP declared as PNG", STATIC_WEBP, "image/png"],
    ["PNG declared as WebP", STATIC_PNG, "image/webp"],
    ["garbage declared as WebP", new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), "image/webp"],
  ])("%s is rejected as signature_mismatch without asking the model", async (_n, bytes, mime) => {
    const { d, body } = await run(mime, bytes);
    expect(body).toEqual({ status: "rejected", reason: "signature_mismatch" });
    expect(d.moderate).not.toHaveBeenCalled();
    expect(d.publish).not.toHaveBeenCalled();
    expect(d.finish).toHaveBeenCalledWith(expect.objectContaining({ status: "rejected", reason: "signature_mismatch", by: "auto" }));
  });

  test("the check also applies when frames are injected", async () => {
    const { d, body } = await run("image/jpeg", STATIC_PNG, true);
    expect(body).toEqual({ status: "rejected", reason: "signature_mismatch" });
    expect(d.moderate).not.toHaveBeenCalled();
  });
});

describe("moderate-media: animated images", () => {
  test.each([
    ["APNG (acTL chunk)", APNG, "image/png"],
    ["animated WebP (VP8X flag + ANIM/ANMF)", ANIM_WEBP, "image/webp"],
    ["WebP with only the VP8X animation flag", FLAG_ONLY_WEBP, "image/webp"],
    ["WebP with ANIM/ANMF chunks but no flag", CHUNKS_ONLY_WEBP, "image/webp"],
  ])("%s is rejected as animated", async (_n, bytes, mime) => {
    const { d, body } = await run(mime, bytes);
    expect(body).toEqual({ status: "rejected", reason: "animated" });
    expect(d.moderate).not.toHaveBeenCalled();
    expect(d.publish).not.toHaveBeenCalled();
  });

  test("APNG is rejected even when frames are injected", async () => {
    const { d, body } = await run("image/png", APNG, true);
    expect(body).toEqual({ status: "rejected", reason: "animated" });
    expect(d.moderate).not.toHaveBeenCalled();
  });
});

describe("moderate-media: static images still pass", () => {
  test.each([
    ["static PNG", STATIC_PNG, "image/png", "png"],
    ["static WebP", STATIC_WEBP, "image/webp", "webp"],
    ["static WebP with alpha flag", STATIC_WEBP_ALPHA, "image/webp", "webp"],
    ["JPEG", JPEG, "image/jpeg", "jpg"],
  ])("%s is approved and checked by the model", async (_n, bytes, mime, ext) => {
    const { d, body } = await run(mime, bytes);
    expect(body).toEqual({ status: "approved", path: `${ME}/avatar-${NOW}.${ext}` });
    expect(d.moderate).toHaveBeenCalledTimes(1);
  });
});

describe("media-frames: assertStaticMedia", () => {
  test("is exported and throws MediaShapeError for animated or mismatched files only", () => {
    const assertStaticMedia = (frames as Record<string, unknown>).assertStaticMedia as
      | ((b: Uint8Array, m: string) => void)
      | undefined;
    expect(typeof assertStaticMedia).toBe("function");
    expect(() => assertStaticMedia!(APNG, "image/png")).toThrow(frames.MediaShapeError);
    expect(() => assertStaticMedia!(APNG, "image/png")).toThrow("animated");
    expect(() => assertStaticMedia!(STATIC_PNG, "image/jpeg")).toThrow("signature_mismatch");
    expect(() => assertStaticMedia!(STATIC_PNG, "image/png")).not.toThrow();
    expect(() => assertStaticMedia!(STATIC_WEBP, "image/webp")).not.toThrow();
    expect(() => assertStaticMedia!(JPEG, "image/jpeg")).not.toThrow();
  });
});
