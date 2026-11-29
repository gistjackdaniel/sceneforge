import { describe, expect, it } from "vitest";
import {
  editorSessionViewSchema,
  heldTakeSchema,
  mobilePairProgressSchema,
  phoneStatusSchema,
  takeReceiptSchema,
  takeUploadSchema,
} from "./mobileCaptureProtocol";

const session = {
  framework: "webxr",
  frames: [{ timestampNs: 0, trackingState: "tracked", pose: { kind: "matrix", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.5, 0, 1] } }],
};
const slate = { shotId: "clip-1", shotName: "Classroom", takeNumber: 3, focalLengthMm: 28 };
const takeId = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("phone session protocol", () => {
  it("accepts a phone take with its slate and declared audio", () => {
    const upload = takeUploadSchema.parse({ takeId, slate, session, audio: { mime: "audio/webm;codecs=opus", preRollMs: 3_050, durationMs: 7_100 } });
    expect(upload.slate.takeNumber).toBe(3);
    expect(upload.audio?.preRollMs).toBe(3_050);
  });

  it("rejects a phone take without a slate, a bad id, or non-audio bytes", () => {
    expect(takeUploadSchema.safeParse({ takeId, session }).success).toBe(false);
    expect(takeUploadSchema.safeParse({ takeId: "../pair", slate, session }).success).toBe(false);
    expect(takeUploadSchema.safeParse({ takeId, slate, session, audio: { mime: "text/html", preRollMs: 0, durationMs: 1 } }).success).toBe(false);
  });

  it("lets the server hold a legacy iOS take without a slate", () => {
    expect(heldTakeSchema.parse({ takeId: "a".repeat(32), session }).slate).toBeUndefined();
  });

  it("has exactly two receipt states, and received is one of them", () => {
    expect(takeReceiptSchema.parse({ takeId, state: "received" }).state).toBe("received");
    expect(takeReceiptSchema.safeParse({ takeId, state: "sent" }).success).toBe(false);
  });

  it("reads the phone status the editor shows in its chip", () => {
    const status = phoneStatusSchema.parse({ state: "rolling", tracking: "limited", pose: { position: [0, 1.5, 0], quaternion: [0, 0, 0, 1] }, sentAt: 1 });
    expect(status.state).toBe("rolling");
    expect(phoneStatusSchema.safeParse({ state: "recording", tracking: "normal", sentAt: 1 }).success).toBe(false);
    expect(editorSessionViewSchema.parse({ phone: { ...status, ageMs: 40 }, relay: "up", pending: [takeId], received: [] }).pending).toEqual([takeId]);
  });

  it("tells linking progress, the pair, and a failure apart", () => {
    expect(mobilePairProgressSchema.parse({ stage: "publish" })).toEqual({ stage: "publish" });
    expect(mobilePairProgressSchema.parse({ error: "Cloudflare closed the HTTPS connection." })).toHaveProperty("error");
    const pair = { code: "a".repeat(32), editorKey: "b".repeat(32), settings: { fps: 30, durationFrames: 120 }, transport: "usb" };
    expect(mobilePairProgressSchema.parse({ pair })).toEqual({ pair });
  });
});
