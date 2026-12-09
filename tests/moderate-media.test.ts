import { describe, expect, test, vi } from "vitest";
import { GifWriter } from "omggif";
import { decode } from "fast-png";
import {
  assertStaticMedia,
  framesFor,
  gifFrames,
  MAX_SAMPLES,
  MediaShapeError,
  sampleIndexes,
  shrink,
  sniffType,
} from "@/lib/media-frames";
import {
  constantTimeEqual,
  handleModerateMedia,
  judge,
  ModerationUnavailable,
  type FrameVerdict,
  type MediaDeps,
  type MediaReview,
} from "../supabase/functions/moderate-media/handler";

// The moderate-media Edge Function's logic, with fake storage, database and model.

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const REVIEW = "33333333-3333-4333-8333-333333333333";
const NOW = 1_800_000_000_000;
const SECRET = "a-long-review-secret";

/** A w×h GIF with `n` frames; frame i is filled with palette color i % 4. */
function makeGif(n: number, w = 8, h = 6) {
  const buf = new Uint8Array(1024 + n * w * h * 2);
  const palette = [0x000000, 0xff0000, 0x00ff00, 0x0000ff];
  const gw = new GifWriter(buf, w, h, { palette, loop: 0 });
  for (let i = 0; i < n; i++) gw.addFrame(0, 0, w, h, new Array(w * h).fill(i % 4), { delay: 10 });
  return buf.subarray(0, gw.end());
}

describe("frame sampling", () => {
  test("short GIFs: every frame; long ones: first, last and evenly spaced", () => {
    expect(sampleIndexes(0)).toEqual([]);
    expect(sampleIndexes(3)).toEqual([0, 1, 2]);
    const s = sampleIndexes(1000);
    expect(s).toHaveLength(MAX_SAMPLES);
    expect(s[0]).toBe(0);
    expect(s.at(-1)).toBe(999);
    expect([...s].sort((a, b) => a - b)).toEqual(s);
  });

  test("decodes sampled GIF frames to opaque PNGs, colors intact", () => {
    const { frames, count } = gifFrames(makeGif(3));
    expect(count).toBe(3);
    expect(frames).toHaveLength(3);
    const px = (i: number) => {
      const png = decode(Buffer.from(frames[i].base64, "base64"));
      return [png.width, png.height, ...Array.from(png.data.slice(0, 4))];
    };
    expect(px(0)).toEqual([8, 6, 0, 0, 0, 255]);
    expect(px(1)).toEqual([8, 6, 255, 0, 0, 255]);
    expect(px(2)).toEqual([8, 6, 0, 255, 0, 255]);
  });

  test("caps a long GIF at MAX_SAMPLES frames", () => {
    expect(gifFrames(makeGif(40)).frames).toHaveLength(MAX_SAMPLES);
  });

  test("shrinks big frames to fit 512 on the longest side", () => {
    const out = shrink(new Uint8Array(1024 * 256 * 4), 1024, 256);
    expect([out.width, out.height]).toEqual([512, 128]);
  });

  test("refuses files that aren't what they claim", () => {
    expect(() => framesFor(new TextEncoder().encode("not a gif at all"), "image/gif")).toThrow(MediaShapeError);
    expect(() => framesFor(new Uint8Array(), "image/png")).toThrow(MediaShapeError);
    expect(() => framesFor(new Uint8Array([1, 2, 3]), "image/svg+xml")).toThrow(MediaShapeError);
  });

  test("stills go to the model as they are", () => {
    expect(framesFor(new Uint8Array([1, 2, 3]), "image/webp")).toEqual([{ mime: "image/webp", base64: "AQID" }]);
  });
});

describe("judge", () => {
  const v = (scores: Record<string, number>, flagged = false): FrameVerdict => ({ flagged, scores });

  test("clean frames pass", () => {
    expect(judge([v({ sexual: 0.01, violence: 0.1 }), v({ sexual: 0.02 })])).toEqual({
      reason: null,
      scores: { sexual: 0.02, violence: 0.1 },
    });
  });

  test("one bad frame fails the whole GIF, named by the worst category", () => {
    expect(judge([v({ sexual: 0.01 }), v({ sexual: 0.4, violence: 0.55 })]).reason).toBe("sexual");
    expect(judge([v({ "violence/graphic": 0.3 })]).reason).toBe("violence/graphic");
  });

  test("stricter than the model's own flag for a 13+ site", () => {
    expect(judge([v({ sexual: 0.16 }, false)]).reason).toBe("sexual");
    expect(judge([v({ "sexual/minors": 0.02 })]).reason).toBe("sexual/minors");
  });

  test("a flag fails even under every line", () => {
    expect(judge([v({ sexual: 0.01 }, true)]).reason).toBe("flagged");
  });
});

function makeDeps(patch: Partial<MediaReview> = {}, verdicts: FrameVerdict[] = [{ flagged: false, scores: { sexual: 0.01 } }]) {
  const review: MediaReview = {
    id: REVIEW,
    user_id: ME,
    kind: "avatar",
    pending_path: `${ME}/avatar-1.gif`,
    mime: "image/gif",
    status: "pending",
    ...patch,
  };
  let call = 0;
  return {
    getUserId: vi.fn<MediaDeps["getUserId"]>(async (jwt) => (jwt === "good" ? ME : jwt === "other" ? OTHER : null)),
    loadReview: vi.fn<MediaDeps["loadReview"]>(async (id) => (id === REVIEW ? review : null)),
    download: vi.fn<MediaDeps["download"]>(async () => makeGif(3)),
    moderate: vi.fn<MediaDeps["moderate"]>(async () => verdicts[Math.min(call++, verdicts.length - 1)]),
    publish: vi.fn<MediaDeps["publish"]>(async () => {}),
    unpublish: vi.fn<MediaDeps["unpublish"]>(async () => {}),
    finish: vi.fn<MediaDeps["finish"]>(async () => ({ remove: [review.pending_path] })),
    removePending: vi.fn<MediaDeps["removePending"]>(async () => {}),
    sweep: vi.fn<MediaDeps["sweep"]>(async () => {}),
    pendingQueue: vi.fn<MediaDeps["pendingQueue"]>(async () => [{ id: REVIEW, pending_path: review.pending_path }]),
    previewUrl: vi.fn<MediaDeps["previewUrl"]>(async (p) => `https://signed.test/${p}`),
    reviewSecret: SECRET as string | null,
    now: () => NOW,
  };
}

const post = (body: unknown, headers: Record<string, string> = { authorization: "Bearer good" }) =>
  new Request("http://x/moderate-media", { method: "POST", headers, body: JSON.stringify(body) });

describe("player check", () => {
  test("a clean GIF is copied public, the review approved, pending files removed, the folder swept", async () => {
    const d = makeDeps();
    const res = await handleModerateMedia(post({ review_id: REVIEW }), d);
    expect(res.status).toBe(200);
    const path = `${ME}/avatar-${NOW}.gif`;
    expect(await res.json()).toEqual({ status: "approved", path });
    expect(d.moderate).toHaveBeenCalledTimes(3); // every frame
    expect(d.publish).toHaveBeenCalledWith("avatar", path, expect.any(Uint8Array), "image/gif");
    expect(d.finish).toHaveBeenCalledWith(expect.objectContaining({ id: REVIEW, status: "approved", publicPath: path, by: "auto" }));
    expect(d.removePending).toHaveBeenCalledWith([`${ME}/avatar-1.gif`]);
    expect(d.sweep).toHaveBeenCalledWith("avatar", ME, path);
  });

  test("a bad frame anywhere rejects it: nothing is published", async () => {
    const d = makeDeps({ kind: "banner", pending_path: `${ME}/banner-1.gif` }, [
      { flagged: false, scores: { sexual: 0.01 } },
      { flagged: true, scores: { sexual: 0.9 } },
    ]);
    const res = await handleModerateMedia(post({ review_id: REVIEW }), d);
    expect(await res.json()).toEqual({ status: "rejected", reason: "sexual" });
    expect(d.publish).not.toHaveBeenCalled();
    expect(d.finish).toHaveBeenCalledWith(expect.objectContaining({ status: "rejected", publicPath: null, reason: "sexual" }));
    expect(d.removePending).toHaveBeenCalled();
  });

  test("an unreadable file is rejected without asking the model", async () => {
    const d = makeDeps();
    d.download.mockResolvedValue(new TextEncoder().encode("GIF89a but broken"));
    const res = await handleModerateMedia(post({ review_id: REVIEW }), d);
    expect((await res.json()).status).toBe("rejected");
    expect(d.moderate).not.toHaveBeenCalled();
  });

  test("when the model can't run, the upload waits for a person", async () => {
    const d = makeDeps();
    d.moderate.mockRejectedValue(new ModerationUnavailable("no_key"));
    const res = await handleModerateMedia(post({ review_id: REVIEW }), d);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ status: "pending" });
    expect(d.finish).not.toHaveBeenCalled();
    expect(d.publish).not.toHaveBeenCalled();
  });

  test("replaced while checking: the copy comes back down", async () => {
    const d = makeDeps();
    d.finish.mockRejectedValue(new Error("review_not_pending"));
    const res = await handleModerateMedia(post({ review_id: REVIEW }), d);
    expect(res.status).toBe(409);
    expect(d.unpublish).toHaveBeenCalledWith("avatar", `${ME}/avatar-${NOW}.gif`);
    expect(d.sweep).not.toHaveBeenCalled();
  });

  test("only the uploader, signed in, and only pending reviews", async () => {
    expect((await handleModerateMedia(post({ review_id: REVIEW }, {}), makeDeps())).status).toBe(401);
    expect((await handleModerateMedia(post({ review_id: REVIEW }, { authorization: "Bearer other" }), makeDeps())).status).toBe(404);
    const done = await handleModerateMedia(post({ review_id: REVIEW }), makeDeps({ status: "approved" }));
    expect(done.status).toBe(409);
    expect(await done.json()).toEqual({ status: "approved" });
  });

  test("bad requests", async () => {
    const d = makeDeps();
    expect((await handleModerateMedia(post({ review_id: "nope" }), d)).status).toBe(400);
    expect((await handleModerateMedia(new Request("http://x", { method: "GET" }), d)).status).toBe(405);
    expect((await handleModerateMedia(new Request("http://x", { method: "POST", body: "{" }), d)).status).toBe(400);
  });
});

// Tiny byte fixtures: only the headers and chunks the signature/animation check reads.
const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le32 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];

/** A PNG: signature, IHDR, any extra chunks, IDAT, IEND (CRCs zeroed). */
function makePng(...extra: [string, number[]][]) {
  const chunk = (type: string, data: number[]) => [...be32(data.length), ...ascii(type), ...data, 0, 0, 0, 0];
  const chunks = [["IHDR", [...be32(1), ...be32(1), 8, 6, 0, 0, 0]], ...extra, ["IDAT", [0x78, 0x9c, 0, 0]], ["IEND", []]] as [string, number[]][];
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunks.flatMap(([t, d]) => chunk(t, d))]);
}

/** A RIFF/WebP file from [fourcc, data] chunks, each padded to an even length. */
function makeWebp(...chunks: [string, number[]][]) {
  const body = [...ascii("WEBP"), ...chunks.flatMap(([c, d]) => [...ascii(c), ...le32(d.length), ...d, ...(d.length % 2 ? [0] : [])])];
  return new Uint8Array([...ascii("RIFF"), ...le32(body.length), ...body]);
}

const VP8X = (flags: number): [string, number[]] => ["VP8X", [flags, 0, 0, 0, 0, 0, 0, 0, 0, 0]];
const VP8: [string, number[]] = ["VP8 ", new Array(10).fill(0)];
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, ...ascii("JFIF"), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);

describe("signature and animation check", () => {
  const still = (mime: string, bytes: Uint8Array) => {
    const d = makeDeps({ mime, pending_path: `${ME}/avatar-1.bin` });
    d.download.mockResolvedValue(bytes);
    return d;
  };

  test("PNG bytes declared as JPEG are rejected as signature_mismatch", async () => {
    const d = still("image/jpeg", makePng());
    const res = await handleModerateMedia(post({ review_id: REVIEW }), d);
    expect(await res.json()).toEqual({ status: "rejected", reason: "signature_mismatch" });
    expect(d.moderate).not.toHaveBeenCalled();
    expect(d.publish).not.toHaveBeenCalled();
  });

  test("APNG (acTL chunk) is rejected as animated without asking the model", async () => {
    const d = still("image/png", makePng(["acTL", [...be32(2), ...be32(0)]]));
    const res = await handleModerateMedia(post({ review_id: REVIEW }), d);
    expect(await res.json()).toEqual({ status: "rejected", reason: "animated" });
    expect(d.moderate).not.toHaveBeenCalled();
  });

  test("animated WebP (VP8X flag + ANIM/ANMF) is rejected as animated", async () => {
    const d = still("image/webp", makeWebp(VP8X(0x02), ["ANIM", [0, 0, 0, 0, 0, 0]], ["ANMF", new Array(16).fill(0)]));
    const res = await handleModerateMedia(post({ review_id: REVIEW }), d);
    expect(await res.json()).toEqual({ status: "rejected", reason: "animated" });
    expect(d.moderate).not.toHaveBeenCalled();
  });

  test.each([
    ["static PNG", "image/png", makePng(), "png"],
    ["static WebP with alpha flag", "image/webp", makeWebp(VP8X(0x10), VP8), "webp"],
    ["JPEG", "image/jpeg", JPEG, "jpg"],
  ])("%s still passes and goes to the model", async (_n, mime, bytes, ext) => {
    const d = still(mime, bytes);
    const res = await handleModerateMedia(post({ review_id: REVIEW }), d);
    expect(await res.json()).toEqual({ status: "approved", path: `${ME}/avatar-${NOW}.${ext}` });
    expect(d.moderate).toHaveBeenCalledTimes(1);
  });

  test("malformed chunk lengths never hang or read out of range", () => {
    const huge = makePng();
    huge.set([0xff, 0xff, 0xff, 0xff], 8); // IHDR length 4 GB
    expect(() => assertStaticMedia(huge, "image/png")).not.toThrow();
    const cut = makeWebp(VP8X(0x10)).subarray(0, 18);
    expect(() => assertStaticMedia(cut, "image/webp")).not.toThrow();
    expect(sniffType(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(sniffType(makeGif(1))).toBe("image/gif");
  });
});

describe("reviewers", () => {
  const staff = { "x-review-secret": SECRET };

  test("list the queue with preview links", async () => {
    const res = await handleModerateMedia(post({ list: true }, staff), makeDeps());
    expect(await res.json()).toEqual({
      reviews: [{ id: REVIEW, pending_path: `${ME}/avatar-1.gif`, preview: `https://signed.test/${ME}/avatar-1.gif` }],
    });
  });

  test("approve or reject by hand", async () => {
    const d = makeDeps();
    const ok = await handleModerateMedia(post({ review_id: REVIEW, decision: "approve" }, staff), d);
    expect((await ok.json()).status).toBe("approved");
    expect(d.moderate).not.toHaveBeenCalled();
    expect(d.finish).toHaveBeenCalledWith(expect.objectContaining({ status: "approved", by: "staff" }));

    const d2 = makeDeps();
    const no = await handleModerateMedia(post({ review_id: REVIEW, decision: "reject", reason: "spam" }, staff), d2);
    expect(await no.json()).toEqual({ status: "rejected", reason: "spam" });
    expect(d2.publish).not.toHaveBeenCalled();
  });

  test("a wrong or unset secret is refused", async () => {
    expect((await handleModerateMedia(post({ list: true }, { "x-review-secret": "wrong" }), makeDeps())).status).toBe(403);
    const unset = { ...makeDeps(), reviewSecret: null };
    expect((await handleModerateMedia(post({ list: true }, staff), unset)).status).toBe(403);
    const short = { ...makeDeps(), reviewSecret: "short" };
    expect((await handleModerateMedia(post({ list: true }, { "x-review-secret": "short" }), short)).status).toBe(403);
  });

  test("the correct secret is accepted", async () => {
    expect((await handleModerateMedia(post({ list: true }, staff), makeDeps())).status).toBe(200);
  });

  test("a wrong secret of the same length is refused", async () => {
    const wrong = SECRET.slice(0, -1) + "X";
    expect((await handleModerateMedia(post({ list: true }, { "x-review-secret": wrong }), makeDeps())).status).toBe(403);
  });

  test("wrong-length secrets are refused", async () => {
    for (const s of [SECRET.slice(0, 8), SECRET + "x", ""]) {
      expect((await handleModerateMedia(post({ list: true }, { "x-review-secret": s }), makeDeps())).status).toBe(403);
    }
  });

  test("constantTimeEqual compares exact bytes", () => {
    expect(constantTimeEqual(SECRET, SECRET)).toBe(true);
    expect(constantTimeEqual("", "")).toBe(true);
    expect(constantTimeEqual(SECRET, SECRET.slice(0, -1) + "X")).toBe(false);
    expect(constantTimeEqual(SECRET.slice(0, 8), SECRET)).toBe(false);
    expect(constantTimeEqual(SECRET, SECRET + "x")).toBe(false);
    expect(constantTimeEqual("", SECRET)).toBe(false);
    expect(constantTimeEqual(SECRET, "")).toBe(false);
    expect(constantTimeEqual("café", "café")).toBe(false);
  });
});
