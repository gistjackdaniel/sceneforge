import { useEffect, useState } from "react";
import type { DomainCommand } from "../../application/commands";
import { reviseSubjectAsset } from "../../domain/shot";
import type { PosedSubject, ShotId } from "../../domain/shot/types";
import {
  PHOTO_ACTOR_MAX_GLB_BYTES, PHOTO_ACTOR_SMPLX_ENDPOINT, importedActorHash, photoActorSkeleton, type PhotoActorSkeleton,
} from "../../domain/worlds/photoActor";
import { readGeometry } from "../../infrastructure/persistence/geometryStore";

const skeletonNotes: Record<PhotoActorSkeleton, string> = {
  soma: "사진 자세 · Kimodo SOMA 골격",
  smplx: "SMPL-X 표준 포즈 · 22관절",
  other: "SOMA 골격으로 리깅된 사진 액터만 변환할 수 있습니다.",
};

async function requestSmplx(avatar: ArrayBuffer, signal: AbortSignal): Promise<ArrayBuffer> {
  const response = await fetch(PHOTO_ACTOR_SMPLX_ENDPOINT, { method: "POST", headers: { "Content-Type": "model/gltf-binary" }, body: avatar, signal });
  if (!response.ok) {
    const failure = await response.json().catch(() => null) as { error?: unknown } | null;
    throw new Error(typeof failure?.error === "string" ? failure.error : "SMPL-X 변환 요청을 완료할 수 없습니다.");
  }
  if (response.headers.get("Content-Type") !== "model/gltf-binary" || Number(response.headers.get("Content-Length")) > PHOTO_ACTOR_MAX_GLB_BYTES) {
    throw new Error("변환 서버가 유효한 GLB를 보내지 않았습니다.");
  }
  return response.arrayBuffer();
}

const download = (bytes: ArrayBuffer, name: string) => {
  const uri = URL.createObjectURL(new Blob([bytes], { type: "model/gltf-binary" }));
  const link = document.createElement("a");
  link.download = name;
  link.href = uri;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(uri), 1000);
};

interface SmplxPoseControlProps {
  actor: PosedSubject;
  shotId: ShotId;
  disabled: boolean;
  run: (message: string, work: (signal: AbortSignal) => Promise<void>) => Promise<void>;
  onCommand: (command: DomainCommand) => void;
}

/** Re-rig a photo actor in the SMPL-X zero pose as a new revision of its asset, so Undo returns the photo pose. */
export const SmplxPoseControl = ({ actor, shotId, disabled, run, onCommand }: SmplxPoseControlProps) => {
  const hash = importedActorHash(actor.uri);
  const [skeleton, setSkeleton] = useState<PhotoActorSkeleton>();
  useEffect(() => {
    let current = true;
    setSkeleton(undefined);
    if (hash) {
      void readGeometry(hash).then(photoActorSkeleton, (): PhotoActorSkeleton => "other").then((value) => { if (current) setSkeleton(value); });
    }
    return () => { current = false; };
  }, [hash]);
  if (!hash) return null;

  const convert = () => void run("SMPL-X 표준 포즈로 변환하는 중", async (signal) => {
    const converted = await requestSmplx(await readGeometry(hash), signal);
    const { importPhotoActor } = await import("../../application/services/importPhotoActor");
    const { uri } = await importPhotoActor(converted, actor.name, signal);
    signal.throwIfAborted();
    onCommand({ type: "SHOT", command: { type: "REPLACE_SUBJECT", shotId, subject: reviseSubjectAsset(actor, uri) } });
  });
  const save = () => void readGeometry(hash).then((bytes) => download(bytes, `${actor.name}-smplx.glb`));

  return <>
    <div className="production-row">
      <button type="button" disabled={disabled || skeleton !== "soma"} onClick={convert}>SMPL-X 표준 포즈로 변환</button>
      {skeleton === "smplx" && <button type="button" onClick={save}>GLB 내려받기</button>}
    </div>
    {skeleton && <small>{skeletonNotes[skeleton]}</small>}
  </>;
};
