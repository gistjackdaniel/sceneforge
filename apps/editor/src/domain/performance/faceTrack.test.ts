import { describe, expect, it } from "vitest";
import { faceTrackFromFrames, faceTrackSchema, sampleFaceTrack, type FaceTrack } from "./faceTrack";

const smile: FaceTrack = { fps: 2, startFrame: 16, channels: ["mouthSmileLeft", "jawOpen"], samples: [[0, 0], [1, 0.5], [0, 0]] };

describe("face track", () => {
  it("interpolates the weights between samples on the shot clock", () => {
    expect(sampleFaceTrack(smile, 16, 16)).toEqual({ mouthSmileLeft: 0, jawOpen: 0 });
    expect(sampleFaceTrack(smile, 20, 16)).toEqual({ mouthSmileLeft: 0.5, jawOpen: 0.25 });
    expect(sampleFaceTrack(smile, 24, 16)).toEqual({ mouthSmileLeft: 1, jawOpen: 0.5 });
    expect(sampleFaceTrack(smile, 32, 16)).toEqual({ mouthSmileLeft: 0, jawOpen: 0 });
  });

  it("gives nothing outside the recorded span, so the actor keeps its rest face", () => {
    expect(sampleFaceTrack(smile, 15, 16)).toBeUndefined();
    expect(sampleFaceTrack(smile, 33, 16)).toBeUndefined();
  });

  it("refuses rows that do not match the channels and weights outside 0 to 1", () => {
    expect(faceTrackSchema.safeParse({ ...smile, samples: [[0]] }).success).toBe(false);
    expect(faceTrackSchema.safeParse({ ...smile, samples: [[1.5, 0]] }).success).toBe(false);
    expect(faceTrackSchema.safeParse(smile).success).toBe(true);
  });

  it("turns webcam weights recorded at shot frames into a track that plays them back at those frames", () => {
    const track = faceTrackFromFrames(new Map<number, Record<string, number>>([[12, { jawOpen: 0.5 }], [10, { mouthSmileLeft: 0.8 }], [14, { jawOpen: 1.4 }]]), 16);
    expect(track).toEqual({ fps: 16, startFrame: 10, channels: ["jawOpen", "mouthSmileLeft"],
      samples: [[0, 0.8], [0, 0.8], [0.5, 0], [0.5, 0], [1, 0]] });
    if (!track) throw new Error("No track.");
    expect(faceTrackSchema.safeParse(track).success).toBe(true);
    expect(sampleFaceTrack(track, 12, 16)).toEqual({ jawOpen: 0.5, mouthSmileLeft: 0 });
    expect(faceTrackFromFrames(new Map(), 16)).toBeUndefined();
  });
});
