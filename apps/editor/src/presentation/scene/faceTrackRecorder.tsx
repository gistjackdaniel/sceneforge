import { useEffect, useRef, useState, type RefObject } from "react";
import { faceTrackFromFrames } from "../../domain/performance/faceTrack";
import type { PosedSubject, ShotCommand, ShotId } from "../../domain/shot/types";
import type { LiveFaceFrame } from "./faceRig";

interface FaceTrackRecorderProps {
  shotId: ShotId;
  actor: PosedSubject;
  shotFps: number;
  frame: number;
  liveFace: RefObject<LiveFaceFrame | null>;
  onCommand: (command: ShotCommand) => void;
}

/** Records the webcam expression into the actor's face track, one sample at each shot frame that plays while recording. */
export const FaceTrackRecorder = ({ shotId, actor, shotFps, frame, liveFace, onCommand }: FaceTrackRecorderProps) => {
  const [recording, setRecording] = useState(false);
  const [notice, setNotice] = useState("");
  const recorded = useRef(new Map<number, Readonly<Record<string, number>>>());

  const finish = () => {
    setRecording(false);
    const face = faceTrackFromFrames(recorded.current, shotFps);
    if (!face) {
      setNotice("저장된 표정이 없습니다. 웹캠 표정을 켜고 재생하는 동안 녹화하세요.");
      return;
    }
    onCommand({ type: "REPLACE_SUBJECT", shotId, subject: { ...actor, face } });
    setNotice(`표정 ${(face.samples.length / shotFps).toFixed(1)}초를 저장했습니다.`);
  };

  // One pass of the playhead: playback that wraps to an earlier frame ends the take.
  useEffect(() => {
    if (!recording) return;
    const frames = [...recorded.current.keys()];
    if (frames.length > 0 && frame < frames[frames.length - 1]) {
      finish();
      return;
    }
    const live = liveFace.current;
    if (live?.subjectId === actor.id && Object.keys(live.weights).length > 0) recorded.current.set(frame, { ...live.weights });
  }, [recording, frame]);

  const toggle = () => {
    if (recording) {
      finish();
      return;
    }
    recorded.current = new Map();
    setNotice("재생하면 웹캠 표정이 프레임마다 저장됩니다. 끝까지 가거나 멈추면 저장합니다.");
    setRecording(true);
  };

  const clear = () => {
    const { face: _removed, ...rest } = actor;
    onCommand({ type: "REPLACE_SUBJECT", shotId, subject: rest });
    setNotice("표정 트랙을 지웠습니다.");
  };

  return (
    <div className="interaction-face-track">
      <button type="button" aria-pressed={recording} disabled={actor.locked} onClick={toggle}>
        {recording ? "표정 녹화 멈추기" : "표정 녹화"}
      </button>
      {actor.face && !recording && <button type="button" disabled={actor.locked} onClick={clear}>표정 트랙 지우기</button>}
      <span role="status">{notice || (actor.face ? `표정 트랙 ${(actor.face.samples.length / actor.face.fps).toFixed(1)}초` : "")}</span>
    </div>
  );
};
