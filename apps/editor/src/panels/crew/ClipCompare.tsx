import { useEffect, useRef, useState, type RefObject } from "react";

/** The clip over its proxy on one clock, with a divider to drag between them. `at` moves both to a second. */
export const ClipCompare = ({ clip, proxy, video, at }: { clip: string; proxy: string; video: RefObject<HTMLVideoElement | null>; at?: { seconds: number } }) => {
  const under = useRef<HTMLVideoElement>(null);
  const [split, setSplit] = useState(50);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [length, setLength] = useState(0);
  const [missing, setMissing] = useState(false);
  useEffect(() => { setMissing(false); setTime(0); setPlaying(false); }, [clip]);
  // The proxy follows the clip: it has no sound and no clock of its own.
  useEffect(() => {
    let id = 0;
    const follow = () => {
      id = requestAnimationFrame(follow);
      const [top, bottom] = [video.current, under.current];
      if (!top) return;
      setTime(top.currentTime);
      if (!bottom || bottom.readyState < 1) return;
      if (Math.abs(bottom.currentTime - top.currentTime) > (top.paused ? 0.02 : 0.12)) bottom.currentTime = top.currentTime;
      if (top.paused !== bottom.paused) void (top.paused ? bottom.pause() : bottom.play().catch(() => undefined));
    };
    follow();
    return () => cancelAnimationFrame(id);
  }, [video, clip]);
  useEffect(() => {
    if (!at || !video.current) return;
    video.current.pause();
    video.current.currentTime = at.seconds;
  }, [at, video]);
  return <div className="crew-compare">
    <div className="crew-screen" style={{ "--crew-split": `${missing ? 0 : split}%` } as React.CSSProperties}>
      {!missing && <video ref={under} src={proxy} muted playsInline preload="auto" aria-label="프록시" onError={() => setMissing(true)} />}
      <video ref={video} className="crew-over" src={clip} playsInline preload="auto" aria-label="생성된 컷" onLoadedMetadata={(event) => setLength(event.currentTarget.duration)}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />
      {!missing && <><span className="crew-tag" data-side="left">프록시</span><span className="crew-tag" data-side="right">컷</span>
        <input type="range" className="crew-divider" min={0} max={100} value={split} aria-label="프록시와 컷 사이 경계" onChange={(event) => setSplit(event.target.valueAsNumber)} /></>}
    </div>
    <div className="crew-transport">
      <button type="button" onClick={() => { const top = video.current; if (top) void (top.paused ? top.play() : top.pause()); }}>{playing ? "멈춤" : "재생"}</button>
      <input type="range" min={0} max={length || 1} step={0.01} value={time} aria-label="컷의 시간" onChange={(event) => { if (video.current) video.current.currentTime = event.target.valueAsNumber; }} />
      <output>{time.toFixed(1)} / {length.toFixed(1)}초</output>
    </div>
    {missing && <p className="crew-quiet">이 컷의 프록시가 랩에 남아 있지 않아 컷만 보입니다.</p>}
  </div>;
};

/** Frames of a playing clip as JPEG data URLs, taken without moving the director's video. */
export const clipStills = async (uri: string, count = 3, width = 896): Promise<{ seconds: number; image: string }[]> => {
  const video = document.createElement("video");
  video.muted = true;
  video.preload = "auto";
  video.src = uri;
  const settled = (event: string) => new Promise<void>((resolve, reject) => {
    video.addEventListener(event, () => resolve(), { once: true });
    video.addEventListener("error", () => reject(new Error("컷을 읽지 못했습니다.")), { once: true });
  });
  await settled("loadeddata");
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = Math.round((width * video.videoHeight) / video.videoWidth);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("컷의 화면을 뜨지 못했습니다.");
  const stills = [];
  for (let index = 0; index < count; index += 1) {
    const seconds = Math.min(video.duration - 0.05, (video.duration * (index + 0.5)) / count);
    const sought = settled("seeked");
    video.currentTime = seconds;
    await sought;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    stills.push({ seconds, image: canvas.toDataURL("image/jpeg", 0.86) });
  }
  video.removeAttribute("src");
  video.load();
  return stills;
};
