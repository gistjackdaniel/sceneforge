import { describe, expect, it } from "vitest";
import { drawPoseSkeleton, OPENPOSE_BODY, OPENPOSE_HAND_JOINTS, openposeKeypoints, poseFrame, projectPoint } from "./poseKeypoints";

const K = [[100, 0, 50], [0, 100, 40], [0, 0, 1]];
const identity = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
const pixel = (image: Uint8Array, width: number, x: number, y: number) => Array.from(image.slice((y * width + x) * 3, (y * width + x) * 3 + 3));

describe("pose keypoints", () => {
  it("maps SOMA joints to OpenPose body and hand points, with the neck between the shoulders", () => {
    const joints: Record<string, [number, number, number]> = {
      RightArm: [-0.2, 1.4, 0], LeftArm: [0.2, 1.4, 0], RightHand: [-0.6, 1.0, 0],
      LeftHand: [0.6, 1.0, 0], LeftHandIndex2: [0.65, 0.95, 0], LeftHandIndexEnd: [0.7, 0.9, 0],
    };
    const points = openposeKeypoints((name) => joints[name]);
    expect(points.body[OPENPOSE_BODY.indexOf("neck")]).toEqual([0, 1.4, 0]);
    expect(points.body[OPENPOSE_BODY.indexOf("right_wrist")]).toEqual([-0.6, 1.0, 0]);
    expect(points.body[OPENPOSE_BODY.indexOf("nose")]).toBeUndefined();
    expect(points.left[0]).toEqual([0.6, 1.0, 0]);
    expect(points.left[OPENPOSE_HAND_JOINTS.left.indexOf("LeftHandIndexEnd")]).toEqual([0.7, 0.9, 0]);
    expect(OPENPOSE_HAND_JOINTS.left).toHaveLength(21);
  });

  it("puts the nose in front of the eyes and the ears beside the head", () => {
    const joints: Record<string, [number, number, number]> = {
      Head: [0, 1.6, 0], HeadEnd: [0, 1.8, 0], RightEye: [-0.03, 1.65, 0.08], LeftEye: [0.03, 1.65, 0.08],
    };
    const { body } = openposeKeypoints((name) => joints[name]);
    const nose = body[OPENPOSE_BODY.indexOf("nose")]!;
    expect(nose[2]).toBeGreaterThan(0.08);
    expect(nose[1]).toBeLessThan(1.65);
    expect(body[OPENPOSE_BODY.indexOf("left_ear")]![0]).toBeCloseTo(0.07);
    expect(body[OPENPOSE_BODY.indexOf("right_ear")]![0]).toBeCloseTo(-0.07);
  });

  it("projects through OpenCV intrinsics and drops points behind the camera", () => {
    expect(projectPoint([0, 0, 2], K, identity)).toEqual([50, 40, 2]);
    expect(projectPoint([0.2, -0.4, 2], K, identity)).toEqual([60, 20, 2]);
    expect(projectPoint([0, 0, -1], K, identity)).toBeUndefined();
    const movedBack = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, -3], [0, 0, 0, 1]];
    expect(projectPoint([0, 0, 0], K, movedBack)).toEqual([50, 40, 3]);
  });

  it("draws limbs at 60% color and keypoints at full color on black", () => {
    const body = new Array(18).fill(undefined);
    body[1] = [10, 20];
    body[2] = [40, 20];
    const image = drawPoseSkeleton(60, 40, [{ body, left: [], right: [] }]);
    expect(pixel(image, 60, 25, 20)).toEqual([153, 0, 0]);
    expect(pixel(image, 60, 10, 20)).toEqual([255, 85, 0]);
    expect(pixel(image, 60, 25, 30)).toEqual([0, 0, 0]);
    expect(Array.from(drawPoseSkeleton(8, 8, [])).every((value) => value === 0)).toBe(true);
  });
});

describe("pose frame visibility", () => {
  const width = 100;
  const height = 80;
  const camera = { K, c2w: identity, depthFar: 100 };
  const fill = (value: (x: number, y: number) => [number, number, number]) => {
    const image = new Uint8Array(width * height * 3);
    for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) image.set(value(x, y), (y * width + x) * 3);
    return image;
  };
  // Depth 2 m everywhere: 2/100*255 = 5.1 -> R 5, G 0.1*255.
  const depth = fill(() => [5, 25, 128]);
  const actorColor = [200, 10, 10] as const;
  const otherColor = [10, 200, 10] as const;
  const instance = fill((x) => (x < 50 ? [...actorColor] : [...otherColor]));
  const actor = (wrist: [number, number, number]) => ({ persistentId: "a", color: actorColor, detail: "high" as const, joint: (name: string) => (name === "RightHand" ? wrist : undefined) });
  const wristIndex = OPENPOSE_BODY.indexOf("right_wrist");

  it("shows a joint on the actor's own surface and hides one behind another instance", () => {
    const own = poseFrame({ width, height, camera, depth, instance, actors: [actor([-0.2, 0, 2.05])] });
    expect(own.people[0].body[wristIndex]?.visible).toBe(true);
    expect(own.people[0].body[wristIndex]?.pixel[0]).toBeCloseTo(40.24, 1);
    const behind = poseFrame({ width, height, camera, depth, instance, actors: [actor([0.2, 0, 2.05])] });
    expect(behind.people[0].body[wristIndex]?.visible).toBe(false);
  });

  it("hides a joint far behind the actor's own surface", () => {
    const back = poseFrame({ width, height, camera, depth, instance, actors: [actor([-0.2, 0, 2.4])] });
    expect(back.people[0].body[wristIndex]?.visible).toBe(false);
    expect(Array.from(back.poseVisible).every((value) => value === 0)).toBe(true);
    expect(Array.from(back.pose).some((value) => value > 0)).toBe(true);
  });

  it("draws what the actor's detail locks and lists the joints of every actor", () => {
    // A wrist and a fingertip, 30 px apart, both on the actor's surface.
    const joints: Record<string, [number, number, number]> = { RightHand: [-0.6, 0, 2.05], RightHandIndexEnd: [-0.6, 0.6, 2.05] };
    const at = (detail: "low" | "mid" | "high") => poseFrame({ width, height, camera, depth, instance,
      actors: [{ persistentId: "a", color: actorColor, detail, joint: (name: string) => joints[name] }] });
    const lit = (image: Uint8Array, x: number, y: number) => pixel(image, width, x, y).some((value) => value > 0);
    const [low, mid, high] = [at("low"), at("mid"), at("high")];
    expect([lit(high.poseVisible, 20, 40), lit(high.poseVisible, 20, 69)]).toEqual([true, true]);
    expect([lit(mid.poseVisible, 20, 40), lit(mid.poseVisible, 20, 69)]).toEqual([true, false]);
    expect(Array.from(low.poseVisible).every((value) => value === 0)).toBe(true);
    expect(Array.from(low.pose).every((value) => value === 0)).toBe(true);
    expect(low.people).toEqual(high.people);
  });
});
