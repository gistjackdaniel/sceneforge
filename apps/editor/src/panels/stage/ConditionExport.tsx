import { useCallback, useEffect, useRef, useState } from "react";
import { addTarFile } from "../../application/services/shotPassArchive";
import {
  CONDITION_CHANNELS, CONDITION_ENCODING, CONDITION_SPECS, conditionFrameSchedule, conditionSize, instanceColor, type ConditionSpecId,
} from "../../domain/render/conditionPasses";
import { proxyDetail } from "../../domain/render/conditionBody";
import { OPENPOSE_BODY, OPENPOSE_HAND_JOINTS } from "../../domain/render/poseKeypoints";
import { actorDirection, type ActorStage } from "../../domain/performance/compose";
import { actorPerformanceAt } from "../../domain/performance/take";
import { generateHash, resolveCameraTakeFrames, selectedTake } from "../../domain/shot";
import { takeHandheld } from "../../domain/shot/handheld";
import type { OpenConditionCapture } from "./StageViewport";

const nextPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

const png = async (rgb: Uint8Array, width: number, height: number): Promise<Uint8Array<ArrayBuffer>> => {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Couldn't encode condition frames.");
  const image = context.createImageData(width, height);
  for (let source = 0, target = 0; source < rgb.length; source += 3, target += 4) {
    image.data[target] = rgb[source];
    image.data[target + 1] = rgb[source + 1];
    image.data[target + 2] = rgb[source + 2];
    image.data[target + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  return new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
};

/**
 * Steps the shot one model frame at a time and renders the condition channels from the live viewport.
 * `seek` sets a fractional shot-local time the panel evaluates instead of the playhead; `undefined` hands back to the playhead.
 * `busy` must make the panel evaluate pose keys, so props move with the time. `stage` is what the panel composes its
 * actors from, so each person's direction is the one its pose was composed under.
 */
export function useConditionExport({ stage, aspect, capture, seek }: {
  stage: ActorStage | undefined;
  aspect: number;
  capture: { current: OpenConditionCapture | null };
  seek: (time: number | undefined) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [specId, setSpecId] = useState<ConditionSpecId>("wan2.2-fun-5b-camera");
  const cancelled = useRef(false);
  useEffect(() => {
    cancelled.current = false;
    return () => { cancelled.current = true; };
  }, []);

  const run = useCallback(async () => {
    const open = capture.current;
    if (!stage || !open) return;
    const { shot } = stage;
    const take = selectedTake(shot);
    if (!take) return;
    const spec = CONDITION_SPECS[specId];
    const size = conditionSize(spec, aspect);
    let times: number[];
    try {
      times = conditionFrameSchedule(spec, shot.time);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "This shot doesn't fit the video model.");
      return;
    }
    const cameraTruth = resolveCameraTakeFrames(take, shot, { frames: times, imageSize: [size.width, size.height] });
    // The layer the take moves as: a phone take saved without one carries its own hand (RECORDED_HAND).
    const layer = takeHandheld(take);
    const intent = layer && resolveCameraTakeFrames({ ...take, handheld: layer }, shot, { frames: times, imageSize: [size.width, size.height], layers: "intent" });
    const actorOf = (persistentId: string) => {
      const subject = shot.subjects.find((item) => item.id === persistentId);
      return subject?.kind === "human" ? subject : undefined;
    };
    setBusy(true);
    // The capture names each instance by its subject id.
    const session = open({ ...size, detail: (persistentId) => proxyDetail(shot.subjects.find((item) => item.id === persistentId)) });
    try {
      const parts: BlobPart[] = [];
      const cameras = [];
      for (const [index, time] of times.entries()) {
        setNotice(`Rendering condition frame ${index + 1} of ${times.length}…`);
        seek(time);
        const { fx, fy, cx, cy } = cameraTruth[index].intrinsics;
        let rendered = session.frame(time, { fx, fy, cx, cy });
        for (let attempt = 0; !rendered && attempt < 120; attempt += 1) {
          await nextPaint();
          if (cancelled.current) return;
          rendered = session.frame(time, { fx, fy, cx, cy });
        }
        if (!rendered) throw new Error(`The viewport did not reach shot frame ${time.toFixed(2)}.`);
        cameras.push({ index, shotFrame: time, seconds: time / shot.time.fps, ...rendered.camera,
          ...(intent ? { intent_c2w: intent[index].c2w.map((row) => [...row]) } : {}),
          people: rendered.people.map((person) => {
            const actor = actorOf(person.persistentId);
            return { ...person, face: actor && actorPerformanceAt(actor, time, shot.time.fps).face, ...(actor ? { direction: actorDirection(stage, actor, time) } : {}) };
          }) });
        for (const channel of CONDITION_CHANNELS) {
          addTarFile(parts, `${channel}/${String(index).padStart(4, "0")}.png`, [await png(rendered.channels[channel], size.width, size.height)]);
        }
      }
      const json = (name: string, value: unknown) => addTarFile(parts, name, [new TextEncoder().encode(JSON.stringify(value))]);
      json("manifest.json", {
        formatVersion: 2,
        geometry: "stage-meshes",
        spec: specId,
        shotId: shot.id,
        generateHash: generateHash(shot),
        ...size,
        fps: spec.fps,
        shotFps: shot.time.fps,
        shotDurationFrames: shot.time.durationFrames,
        channels: CONDITION_ENCODING,
        bounds: session.bounds,
        instances: session.instances.map((instance, index) => ({ ...instance, index: index + 1, color: instanceColor(index + 1) })),
        cameraConvention: "opencv_c2w",
        ...(layer ? { camera_handheld: layer } : {}),
        body: {
          detail: "instances[].detail of an actor. high: the actor's mesh. mid: a capsule mannequin on the rig's joints, without fingers. low: that mannequin standing with the arms down, moved only by the actor's root path and heading. Faces are neutral at every detail.",
          people: "cameras[].people holds the rig's joints at every detail, also the ones the detail leaves to the video model. `visible` is tested against the body the bundle shows.",
        },
        pose: {
          format: "openpose-coco18-hands21",
          body: OPENPOSE_BODY,
          leftHand: OPENPOSE_HAND_JOINTS.left,
          rightHand: OPENPOSE_HAND_JOINTS.right,
          keypoint: "{ world: [x, y, z] meters, pixel: [u, v], depth: camera z meters, visible } or null when the rig lacks the joint or it is behind the camera",
          face: "people[].face: ARKit blendshape weights of the actor's face track at the frame, absent outside the track",
        },
        cameras,
      });
      json("scene.json", shot);
      parts.push(new Uint8Array(1024));
      const url = URL.createObjectURL(new Blob(parts, { type: "application/x-tar" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `${shot.id}-${specId}-conditions.tar`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setNotice(`Condition bundle downloaded · ${spec.label} · ${times.length} frames at ${size.width}×${size.height}, ${spec.fps} fps.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Couldn't export the condition bundle.");
    } finally {
      session.dispose();
      seek(undefined);
      setBusy(false);
    }
  }, [stage, aspect, capture, seek, specId]);

  return { busy, notice, run, specId, setSpecId };
}
