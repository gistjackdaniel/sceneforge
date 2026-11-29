import { useEffect, useRef, useState } from "react";
import type { TakeAudio } from "../../domain/shot/types";
import { readTakeAudio } from "../../infrastructure/persistence/takeAudioStore";

/** Playback drifts this far from the shot clock before it is moved back. */
const DRIFT_S = 0.15;

/** A take's scratch audio in step with playback: shot frame f is `preRollMs + f / fps` into the recording. */
export function TakeAudioPlayer({ audio, playing, frame, fps }: { audio: TakeAudio | undefined; playing: boolean; frame: number; fps: number | undefined }) {
  const player = useRef<HTMLAudioElement>(null);
  const [url, setUrl] = useState<string>();
  const hash = audio?.hash;
  const mime = audio?.mime;

  useEffect(() => {
    if (!hash || !mime) return;
    let objectUrl: string | undefined;
    let current = true;
    readTakeAudio(hash).then((bytes) => {
      if (!current) return;
      objectUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
      setUrl(objectUrl);
    }).catch(() => undefined);
    return () => {
      current = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setUrl(undefined);
    };
  }, [hash, mime]);

  const at = audio && fps ? (audio.preRollMs + frame / fps * 1000) / 1000 : 0;
  useEffect(() => {
    const element = player.current;
    if (!element || !url) return;
    if (!playing) return void element.pause();
    if (Math.abs(element.currentTime - at) > DRIFT_S) element.currentTime = at;
    if (element.paused) void element.play().catch(() => undefined);
  }, [playing, url, at]);

  return url ? <audio ref={player} src={url} preload="auto" aria-label="Take audio" /> : null;
}
