import { describe, expect, it } from "vitest";
import { photoActorSkeleton } from "./photoActor";

const glb = (names: string[]) => {
  const json = new TextEncoder().encode(JSON.stringify({ nodes: names.map((name) => ({ name })), skins: [{ joints: names.map((_, index) => index) }] }));
  const padded = new Uint8Array(Math.ceil(json.length / 4) * 4).fill(0x20);
  padded.set(json);
  const bytes = new Uint8Array(20 + padded.length);
  const header = new DataView(bytes.buffer);
  header.setUint32(0, 0x46546c67, true);
  header.setUint32(4, 2, true);
  header.setUint32(8, bytes.length, true);
  header.setUint32(12, padded.length, true);
  header.setUint32(16, 0x4e4f534a, true);
  bytes.set(padded, 20);
  return bytes.buffer;
};

describe("photo actor skeletons", () => {
  it("tells a SOMA photo rig, an SMPL-X rig, and anything else apart", () => {
    expect(photoActorSkeleton(glb(["Hips", "Chest", "LeftShin", "Head", "HeadEnd"]))).toBe("soma");
    expect(photoActorSkeleton(glb(["pelvis", "spine3", "left_collar", "left_shoulder"]))).toBe("smplx");
    expect(photoActorSkeleton(glb(["mixamorig:Hips", "mixamorig:LeftLeg", "mixamorig:HeadTop_End"]))).toBe("other");
    expect(photoActorSkeleton(new Uint8Array(8).buffer)).toBe("other");
  });
});
