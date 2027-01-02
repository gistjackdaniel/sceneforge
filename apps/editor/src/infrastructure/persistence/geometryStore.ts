import { createBlobStore, sha256Hex } from "./blobStore";

const store = createBlobStore("sceneforge-shot-worlds", "geometry", {
  open: "로컬 3D 에셋 저장소를 열 수 없습니다.",
  access: "로컬 3D 에셋을 읽거나 저장할 수 없습니다.",
  missing: "이 브라우저에 해당 GLB 파일이 없습니다.",
});

export const geometrySha256 = sha256Hex;
export const writeGeometry = store.write;
export const readGeometry = store.read;
