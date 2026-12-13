import { createBlobStore, sha256Hex } from "./blobStore";

// Webcam recordings of performance takes, keyed by the SHA-256 of their bytes.
const store = createBlobStore("sceneforge-take-video", "video", {
  open: "웹캠 영상 저장소를 열 수 없습니다.",
  access: "웹캠 영상을 읽거나 저장할 수 없습니다.",
  missing: "이 브라우저에 이 take의 영상이 없습니다.",
});

export const takeVideoSha256 = sha256Hex;
export const writeTakeVideo = store.write;
export const readTakeVideo = store.read;
