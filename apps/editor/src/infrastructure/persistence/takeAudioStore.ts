import { createBlobStore, sha256Hex } from "./blobStore";

// Scratch audio of camera takes, keyed by the SHA-256 of its bytes.
const store = createBlobStore("sceneforge-take-audio", "audio", {
  open: "Couldn't open the take audio store in this browser.",
  access: "Couldn't read or save take audio in this browser.",
  missing: "This browser doesn't have the audio for this take.",
});

export const takeAudioSha256 = sha256Hex;
export const writeTakeAudio = store.write;
export const readTakeAudio = store.read;
