export const PHOTO_ACTOR_ENDPOINT = "/api/photo-avatar";
/** Converts a SOMA-rigged photo actor GLB to the SMPL-X zero pose. The model server proxy forwards it with the endpoint above. */
export const PHOTO_ACTOR_SMPLX_ENDPOINT = `${PHOTO_ACTOR_ENDPOINT}/smplx`;
export const PHOTO_ACTOR_MAX_IMAGE_BYTES = 12 * 1024 * 1024;
export const PHOTO_ACTOR_MAX_GLB_BYTES = 64 * 1024 * 1024;
export const PHOTO_ACTOR_IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp"] as const;
export type PhotoActorImageMime = typeof PHOTO_ACTOR_IMAGE_MIMES[number];

export const isPhotoActorImageMime = (value: string): value is PhotoActorImageMime =>
  PHOTO_ACTOR_IMAGE_MIMES.some((mime) => mime === value);

export const importedActorUri = (sha256: string): string => `actors/imported/${sha256}.glb`;

export const importedActorHash = (uri: string): string | undefined =>
  /^actors\/imported\/([a-f0-9]{64})\.glb$/.exec(uri)?.[1];

export type PhotoActorSkeleton = "soma" | "smplx" | "other";

/** The body skeleton of a photo actor GLB, from its skin's joint names. SOMA still stands in its photo pose. */
export const photoActorSkeleton = (glb: ArrayBuffer): PhotoActorSkeleton => {
  let names: Set<unknown>;
  try {
    const gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, new DataView(glb).getUint32(12, true))));
    names = new Set(gltf.skins?.[0]?.joints?.map((joint: number) => gltf.nodes?.[joint]?.name));
  } catch {
    return "other";
  }
  return names.has("left_collar") && names.has("pelvis") ? "smplx" : names.has("LeftShin") && names.has("HeadEnd") ? "soma" : "other";
};
